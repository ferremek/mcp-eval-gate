import { readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  aggregateRunMetrics,
  evaluateThresholds,
  gradeScenarioTrial,
  parseGatePayload,
  validateToolArgs,
} from './graders.js';
import {
  DEFAULT_MODEL_PRICING,
  calculateTokenCostUsd,
  resolveModelPricing,
} from '../providers/pricing.js';
import type {
  EvalSuite,
  ModelRunSummary,
  ProviderMode,
  ScenarioTrialResult,
  Split,
  ToolCallRecord,
  TraceRecord,
} from './types.js';

export interface RegradeOptions {
  readonly tracesPath: string;
  readonly suite: EvalSuite;
  readonly split?: Split | 'all';
}

async function resolveTracesFile(tracesPath: string): Promise<string> {
  const abs = resolve(process.cwd(), tracesPath);
  const info = await stat(abs);
  if (info.isDirectory()) {
    return join(abs, 'traces.jsonl');
  }
  return abs;
}

export async function loadTraceRecords(
  tracesPath: string,
): Promise<readonly TraceRecord[]> {
  const filePath = await resolveTracesFile(tracesPath);
  const raw = await readFile(filePath, 'utf8');
  const records: TraceRecord[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    records.push(JSON.parse(trimmed) as TraceRecord);
  }
  if (records.length === 0) {
    throw new Error(`No trace records found in "${filePath}".`);
  }
  return records;
}

/**
 * Re-grade saved JSONL trajectories offline against an updated EvalSuite
 * (new assertions, stricter citation checks, tightened schemas, or updated
 * thresholds) without making any LLM or MCP server calls.
 */
export async function regradeTraces(
  options: RegradeOptions,
): Promise<ModelRunSummary> {
  const records = await loadTraceRecords(options.tracesPath);
  const splitFilter: Split | 'all' = options.split ?? 'all';
  const scenarioById = new Map(options.suite.scenarios.map((s) => [s.id, s]));

  const trials: ScenarioTrialResult[] = [];
  let model = records[0]?.model ?? 'unknown';
  let providerMode: ProviderMode = records[0]?.providerMode ?? 'mock';
  let toolSurface = records[0]?.toolSurface;
  let maxTrial = 1;

  for (const record of records) {
    const scenario = scenarioById.get(record.scenarioId);
    if (!scenario) {
      continue;
    }
    const scenarioSplit: Split = scenario.split ?? 'heldout';
    if (splitFilter !== 'all' && scenarioSplit !== splitFilter) {
      continue;
    }

    model = record.model;
    providerMode = record.providerMode;
    if (record.toolSurface && !toolSurface) {
      toolSurface = record.toolSurface;
    }
    if (record.trial > maxTrial) {
      maxTrial = record.trial;
    }

    const revalidatedCalls: ToolCallRecord[] = record.toolCalls.map((call) => {
      const validation = validateToolArgs(
        call.tool,
        call.args,
        options.suite.toolSchemas,
      );
      const parsed = parseGatePayload(call.rawResponseText);
      return {
        ...call,
        ...(parsed.parsedPayload
          ? { parsedPayload: parsed.parsedPayload }
          : {}),
        ...(parsed.gateOutcome ? { gateOutcome: parsed.gateOutcome } : {}),
        ...(parsed.violationCode
          ? { violationCode: parsed.violationCode }
          : {}),
        schemaValid: validation.valid,
        ...(validation.errors.length > 0
          ? { schemaErrors: validation.errors }
          : {}),
      };
    });

    const pricing =
      record.resolvedModel &&
      (options.suite.pricing?.[record.resolvedModel] ||
        DEFAULT_MODEL_PRICING[record.resolvedModel])
        ? resolveModelPricing(record.resolvedModel, options.suite.pricing)
        : resolveModelPricing(record.model, options.suite.pricing);
    const hasCustomPricing = Boolean(
      options.suite.pricing?.[record.model] ||
        (record.resolvedModel && options.suite.pricing?.[record.resolvedModel]),
    );
    const tokenCostUsd = hasCustomPricing
      ? calculateTokenCostUsd(record.usage, pricing)
      : (record.reportedCostUsd ??
        (record.tokenCostUsd > 0
          ? record.tokenCostUsd
          : calculateTokenCostUsd(record.usage, pricing)));

    trials.push(
      gradeScenarioTrial({
        scenario,
        trial: record.trial,
        model: record.model,
        toolCalls: revalidatedCalls,
        finalAnswer: record.finalAnswer,
        explicitCitations: record.explicitCitations,
        latencyMs: record.latencyMs,
        usage: record.usage,
        tokenCostUsd,
      }),
    );
  }

  if (trials.length === 0) {
    throw new Error(
      `None of the ${records.length} trace record(s) matched scenarios in suite "${options.suite.name}" (split=${splitFilter}).`,
    );
  }

  const matchedScenarios = options.suite.scenarios.filter((s) =>
    trials.some((t) => t.scenarioId === s.id),
  );

  const { aggregates, metrics } = aggregateRunMetrics({
    scenarios: matchedScenarios,
    trials,
    humanReviewHourlyRateUsd: options.suite.humanReviewHourlyRateUsd,
    humanReviewMinutesPerSteer: options.suite.humanReviewMinutesPerSteer,
    ...(toolSurface ? { toolSurface } : {}),
  });

  const thresholds = evaluateThresholds(metrics, options.suite.thresholds);

  return {
    suiteName: options.suite.name,
    model,
    providerMode,
    transport: 'regrade',
    target: resolve(process.cwd(), options.tracesPath),
    timestamp: new Date().toISOString(),
    trialsPerScenario: maxTrial,
    splitFilter,
    metrics,
    thresholds,
    scenarios: aggregates,
    trials,
  };
}
