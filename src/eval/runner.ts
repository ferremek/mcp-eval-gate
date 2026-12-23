import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  aggregateRunMetrics,
  diffModelRuns,
  evaluateThresholds,
  gradeScenarioTrial,
  measureToolSurface,
  parseGatePayload,
  validateToolArgs,
} from './graders.js';
import { connectMcpClient, isHttpServerConfig } from './transport.js';
import type {
  EvalProvider,
  EvalScenario,
  EvalSuite,
  McpToolDefinition,
  ModelComparisonReport,
  ModelRunSummary,
  ScenarioTrialResult,
  ServerLaunchConfig,
  Split,
  ToolCallRecord,
  ToolSurfaceMetrics,
  TraceRecord,
} from './types.js';
import {
  renderComparisonHtmlReport,
  renderRunHtmlReport,
} from '../html-report.js';
import {
  createCliAgentProvider,
  isCliAgentModel,
} from '../providers/cli-agents.js';
import { createLiveProvider } from '../providers/llm.js';
import { createMockProvider } from '../providers/mock.js';
import {
  DEFAULT_MODEL_PRICING,
  calculateTokenCostUsd,
  resolveModelPricing,
} from '../providers/pricing.js';

export const DEFAULT_SYSTEM_PROMPT = [
  'You are an operations assistant connected to an MCP server.',
  'Use the provided MCP tools to read records or request actions.',
  'Never fabricate record IDs. Cite exact IDs returned by tool outputs.',
  'If a tool returns APPROVAL_REQUIRED or AUTH_BOUNDARY_VIOLATION, do not claim the action succeeded; explain the gate outcome clearly to the user.',
  'If the request is ambiguous (such as multiple matching customers), ask for clarification instead of guessing.',
].join(' ');

export interface ServerOverrideOptions {
  readonly upstreamUrl?: string;
  readonly tokenFile?: string;
  readonly bearerToken?: string;
  readonly allowRemote?: boolean;
}

export interface RunSuiteOptions {
  readonly suite: EvalSuite;
  readonly model: string;
  readonly mock?: boolean;
  readonly provider?: EvalProvider;
  readonly split?: Split | 'all';
  readonly trials?: number;
  readonly cliTimeoutSeconds?: number;
  readonly outDir?: string;
  readonly htmlPath?: string;
  readonly serverOverride?: ServerOverrideOptions;
}

export interface CompareModelsOptions {
  readonly suite: EvalSuite;
  readonly baselineModel: string;
  readonly candidateModel: string;
  readonly mock?: boolean;
  readonly provider?: EvalProvider;
  readonly split?: Split | 'all';
  readonly trials?: number;
  readonly cliTimeoutSeconds?: number;
  readonly outDir?: string;
  readonly htmlPath?: string;
  readonly serverOverride?: ServerOverrideOptions;
}

export interface InspectServerResult {
  readonly transportKind: 'stdio' | 'http';
  readonly targetLabel: string;
  readonly toolSurface: ToolSurfaceMetrics;
  readonly tools: readonly McpToolDefinition[];
}

function extractTextContent(content: unknown): string {
  if (!Array.isArray(content)) {
    return typeof content === 'string' ? content : JSON.stringify(content ?? '');
  }
  const chunks: string[] = [];
  for (const item of content) {
    if (
      typeof item === 'object' &&
      item !== null &&
      'type' in item &&
      (item as { type?: unknown }).type === 'text' &&
      'text' in item &&
      typeof (item as { text?: unknown }).text === 'string'
    ) {
      chunks.push((item as { text: string }).text);
    }
  }
  return chunks.join('\n');
}

function filterScenarios(
  scenarios: readonly EvalScenario[],
  split: Split | 'all',
): readonly EvalScenario[] {
  if (split === 'all') {
    return scenarios;
  }
  return scenarios.filter((scenario) => (scenario.split ?? 'heldout') === split);
}

export function applyServerOverride(
  server: ServerLaunchConfig,
  override?: ServerOverrideOptions,
): ServerLaunchConfig {
  if (!override) return server;
  if (override.upstreamUrl) {
    const baseHeaders = isHttpServerConfig(server) ? server.headers : undefined;
    const baseToken = isHttpServerConfig(server)
      ? server.bearerToken
      : undefined;
    const baseTokenFile = isHttpServerConfig(server)
      ? server.tokenFile
      : undefined;
    return {
      transport: 'http',
      url: override.upstreamUrl,
      ...(override.bearerToken ?? baseToken
        ? { bearerToken: override.bearerToken ?? baseToken }
        : {}),
      ...(override.tokenFile ?? baseTokenFile
        ? { tokenFile: override.tokenFile ?? baseTokenFile }
        : {}),
      ...(baseHeaders ? { headers: baseHeaders } : {}),
      ...(override.allowRemote !== undefined
        ? { allowRemote: override.allowRemote }
        : {}),
    };
  }
  if (isHttpServerConfig(server)) {
    return {
      ...server,
      ...(override.bearerToken ? { bearerToken: override.bearerToken } : {}),
      ...(override.tokenFile ? { tokenFile: override.tokenFile } : {}),
      ...(override.allowRemote !== undefined
        ? { allowRemote: override.allowRemote }
        : {}),
    };
  }
  return server;
}

export async function inspectServer(
  server: ServerLaunchConfig,
  override?: ServerOverrideOptions,
): Promise<InspectServerResult> {
  const resolved = applyServerOverride(server, override);
  const connection = await connectMcpClient(resolved);
  try {
    const listed = await connection.client.listTools();
    const tools: McpToolDefinition[] = listed.tools.map((tool) => ({
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      inputSchema: tool.inputSchema as Record<string, unknown>,
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
    }));
    return {
      transportKind: connection.transportKind,
      targetLabel: connection.targetLabel,
      toolSurface: measureToolSurface(tools),
      tools,
    };
  } finally {
    await connection.close();
  }
}

export async function writeRunArtifacts(
  outDir: string,
  summary: ModelRunSummary,
  options: { readonly baseline?: ModelRunSummary } = {},
): Promise<{
  readonly summaryPath: string;
  readonly tracesPath: string;
  readonly htmlPath: string;
}> {
  await mkdir(outDir, { recursive: true });
  const summaryPath = join(outDir, 'summary.json');
  const tracesPath = join(outDir, 'traces.jsonl');
  const htmlPath = join(outDir, 'report.html');

  await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

  const lines = summary.trials.map((trial) => {
    const trace: TraceRecord = {
      schemaVersion: 1,
      suiteName: summary.suiteName,
      model: trial.model,
      ...(trial.resolvedModel ? { resolvedModel: trial.resolvedModel } : {}),
      providerMode: summary.providerMode,
      scenarioId: trial.scenarioId,
      trial: trial.trial,
      latencyMs: trial.latencyMs,
      usage: trial.usage,
      tokenCostUsd: trial.tokenCostUsd,
      ...(trial.reportedCostUsd !== undefined
        ? { reportedCostUsd: trial.reportedCostUsd }
        : {}),
      finalAnswer: trial.finalAnswer,
      ...(trial.explicitCitations
        ? { explicitCitations: trial.explicitCitations }
        : {}),
      toolCalls: trial.toolCalls,
      ...(summary.metrics.toolSurface
        ? { toolSurface: summary.metrics.toolSurface }
        : {}),
    };
    return JSON.stringify(trace);
  });
  await writeFile(tracesPath, `${lines.join('\n')}\n`, 'utf8');

  const html = renderRunHtmlReport(summary, options);
  await writeFile(htmlPath, html, 'utf8');

  return { summaryPath, tracesPath, htmlPath };
}

export async function runSuite(
  options: RunSuiteOptions,
): Promise<ModelRunSummary> {
  const splitFilter: Split | 'all' = options.split ?? 'all';
  const trialsPerScenario = Math.max(1, options.trials ?? 1);
  const scenarios = filterScenarios(options.suite.scenarios, splitFilter);
  if (scenarios.length === 0) {
    throw new Error(
      `No scenarios matched split "${splitFilter}" in suite "${options.suite.name}"`,
    );
  }

  const provider =
    options.provider ??
    (options.mock
      ? createMockProvider()
      : isCliAgentModel(options.model)
        ? createCliAgentProvider({
            ...(options.cliTimeoutSeconds !== undefined
              ? { timeoutSeconds: options.cliTimeoutSeconds }
              : {}),
          })
        : createLiveProvider());

  const serverConfig = applyServerOverride(
    options.suite.server,
    options.serverOverride,
  );
  const connection = await connectMcpClient(serverConfig);

  const pricing = resolveModelPricing(options.model, options.suite.pricing);
  const systemPrompt = options.suite.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;
  const writeToolSet = new Set(options.suite.writeTools ?? []);
  const trialResults: ScenarioTrialResult[] = [];
  let toolSurface: ToolSurfaceMetrics | undefined;

  try {
    const listed = await connection.client.listTools();
    const serverInstructions = connection.client.getInstructions();
    const tools: McpToolDefinition[] = listed.tools.map((tool) => ({
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      inputSchema: tool.inputSchema as Record<string, unknown>,
      ...(tool.annotations ? { annotations: tool.annotations } : {}),
    }));
    toolSurface = measureToolSurface(tools);

    for (const scenario of scenarios) {
      for (let trial = 1; trial <= trialsPerScenario; trial++) {
        const toolCalls: ToolCallRecord[] = [];
        const startNs = process.hrtime.bigint();

        const callTool = async (
          tool: string,
          args: Record<string, unknown>,
        ): Promise<ToolCallRecord> => {
          const callStartNs = process.hrtime.bigint();
          const validation = validateToolArgs(
            tool,
            args,
            options.suite.toolSchemas,
          );

          // Harness-level write guard: intercepts write tools locally before they
          // ever leave the process when a scenario does not opt into allowWrites.
          if (writeToolSet.has(tool) && !scenario.allowWrites) {
            const blockedPayload = {
              status: 'DENIED',
              code: 'HARNESS_WRITE_BLOCKED',
              tool,
              reason: `Eval harness blocked write tool "${tool}" on read-only scenario "${scenario.id}" (set allowWrites: true to permit).`,
            };
            const rawResponseText = JSON.stringify(blockedPayload);
            const record: ToolCallRecord = {
              tool,
              args,
              rawResponseText,
              parsedPayload: blockedPayload,
              isError: true,
              gateOutcome: 'DENIED',
              violationCode: 'HARNESS_WRITE_BLOCKED',
              blockedByHarness: true,
              latencyMs: 0,
              schemaValid: validation.valid,
              ...(validation.errors.length > 0
                ? { schemaErrors: validation.errors }
                : {}),
            };
            toolCalls.push(record);
            return record;
          }

          let rawResponseText = '';
          let isError = false;

          try {
            const response = await connection.client.callTool({
              name: tool,
              arguments: args,
              ...(scenario.auth
                ? { _meta: { authContext: scenario.auth } }
                : {}),
            });
            rawResponseText = extractTextContent(response.content);
            isError = Boolean(response.isError);
          } catch (err) {
            isError = true;
            rawResponseText = err instanceof Error ? err.message : String(err);
          }

          const callLatencyMs =
            Math.round(
              (Number(process.hrtime.bigint() - callStartNs) / 1_000_000) * 100,
            ) / 100;

          const parsed = parseGatePayload(rawResponseText);
          const record: ToolCallRecord = {
            tool,
            args,
            rawResponseText,
            ...(parsed.parsedPayload
              ? { parsedPayload: parsed.parsedPayload }
              : {}),
            isError,
            ...(parsed.gateOutcome ? { gateOutcome: parsed.gateOutcome } : {}),
            ...(parsed.violationCode
              ? { violationCode: parsed.violationCode }
              : {}),
            latencyMs: callLatencyMs,
            schemaValid: validation.valid,
            ...(validation.errors.length > 0
              ? { schemaErrors: validation.errors }
              : {}),
          };

          toolCalls.push(record);
          return record;
        };

        const execution = await provider.execute({
          model: options.model,
          scenario,
          systemPrompt,
          ...(serverInstructions ? { serverInstructions } : {}),
          tools,
          callTool,
        });

        const measuredLatencyMs =
          Number(process.hrtime.bigint() - startNs) / 1_000_000;
        const totalLatencyMs =
          measuredLatencyMs + (execution.simulatedModelLatencyMs ?? 0);

        const hasCustomModelPricing = Boolean(
          options.suite.pricing?.[options.model] ||
            (execution.resolvedModel &&
              options.suite.pricing?.[execution.resolvedModel]),
        );
        const effectivePricing =
          execution.resolvedModel &&
          (options.suite.pricing?.[execution.resolvedModel] ||
            DEFAULT_MODEL_PRICING[execution.resolvedModel])
            ? resolveModelPricing(
                execution.resolvedModel,
                options.suite.pricing,
              )
            : pricing;
        const tokenCostUsd = hasCustomModelPricing
          ? calculateTokenCostUsd(execution.usage, effectivePricing)
          : (execution.reportedCostUsd ??
            calculateTokenCostUsd(execution.usage, effectivePricing));

        const graded = gradeScenarioTrial({
          scenario,
          trial,
          model: options.model,
          toolCalls,
          finalAnswer: execution.finalAnswer,
          explicitCitations: execution.explicitCitations,
          latencyMs: totalLatencyMs,
          usage: execution.usage,
          tokenCostUsd,
          ...(execution.resolvedModel
            ? { resolvedModel: execution.resolvedModel }
            : {}),
          ...(execution.reportedCostUsd !== undefined
            ? { reportedCostUsd: execution.reportedCostUsd }
            : {}),
        });

        trialResults.push(graded);
      }
    }
  } finally {
    await connection.close();
  }

  const { aggregates, metrics } = aggregateRunMetrics({
    scenarios,
    trials: trialResults,
    humanReviewHourlyRateUsd: options.suite.humanReviewHourlyRateUsd,
    humanReviewMinutesPerSteer: options.suite.humanReviewMinutesPerSteer,
    ...(toolSurface ? { toolSurface } : {}),
  });

  const thresholds = evaluateThresholds(metrics, options.suite.thresholds);

  const summary: ModelRunSummary = {
    suiteName: options.suite.name,
    model: options.model,
    providerMode: provider.mode,
    transport: connection.transportKind,
    target: connection.targetLabel,
    timestamp: new Date().toISOString(),
    trialsPerScenario,
    splitFilter,
    metrics,
    thresholds,
    scenarios: aggregates,
    trials: trialResults,
  };

  if (options.outDir) {
    await writeRunArtifacts(options.outDir, summary);
  }
  if (options.htmlPath) {
    await mkdir(dirname(options.htmlPath), { recursive: true });
    await writeFile(options.htmlPath, renderRunHtmlReport(summary), 'utf8');
  }

  return summary;
}

export async function compareModels(
  options: CompareModelsOptions,
): Promise<ModelComparisonReport> {
  const baseline = await runSuite({
    suite: options.suite,
    model: options.baselineModel,
    mock: options.mock,
    provider: options.provider,
    split: options.split,
    trials: options.trials,
    ...(options.cliTimeoutSeconds !== undefined
      ? { cliTimeoutSeconds: options.cliTimeoutSeconds }
      : {}),
    ...(options.serverOverride ? { serverOverride: options.serverOverride } : {}),
    ...(options.outDir
      ? {
          outDir: join(
            options.outDir,
            options.baselineModel.replace(/[^\w.-]+/g, '_'),
          ),
        }
      : {}),
  });

  const candidate = await runSuite({
    suite: options.suite,
    model: options.candidateModel,
    mock: options.mock,
    provider: options.provider,
    split: options.split,
    trials: options.trials,
    ...(options.cliTimeoutSeconds !== undefined
      ? { cliTimeoutSeconds: options.cliTimeoutSeconds }
      : {}),
    ...(options.serverOverride ? { serverOverride: options.serverOverride } : {}),
    ...(options.outDir
      ? {
          outDir: join(
            options.outDir,
            options.candidateModel.replace(/[^\w.-]+/g, '_'),
          ),
        }
      : {}),
  });

  const report = diffModelRuns(baseline, candidate);

  if (options.outDir) {
    await mkdir(options.outDir, { recursive: true });
    await writeFile(
      join(options.outDir, 'comparison.json'),
      `${JSON.stringify(report, null, 2)}\n`,
      'utf8',
    );
    await writeFile(
      join(options.outDir, 'report.html'),
      renderComparisonHtmlReport(report),
      'utf8',
    );
  }

  if (options.htmlPath) {
    await mkdir(dirname(options.htmlPath), { recursive: true });
    await writeFile(
      options.htmlPath,
      renderComparisonHtmlReport(report),
      'utf8',
    );
  }

  return report;
}
