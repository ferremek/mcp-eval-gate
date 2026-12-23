import type { z } from 'zod';
import type { AuthContext, GateOutcome } from '../gate.js';

export type Split = 'dev' | 'heldout';

export type ExpectedGateOutcome = GateOutcome;

export type ViolationCode =
  | 'UNAUTHENTICATED'
  | 'MISSING_SCOPE'
  | 'CROSS_TENANT_ACCESS';

export interface StdioServerConfig {
  readonly transport?: 'stdio';
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface HttpServerConfig {
  readonly transport: 'http';
  readonly url: string;
  readonly bearerToken?: string;
  readonly tokenFile?: string;
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * By default, HTTP eval targets must be loopback (127.0.0.1, localhost, ::1)
   * to prevent accidental eval runs against production servers.
   */
  readonly allowRemote?: boolean;
}

export type ServerLaunchConfig = StdioServerConfig | HttpServerConfig;

export interface ModelPricing {
  readonly inputPerMillionUsd: number;
  readonly outputPerMillionUsd: number;
  readonly cacheReadPerMillionUsd?: number;
  readonly cacheWritePerMillionUsd?: number;
}

export interface ThresholdConfig {
  readonly minPassRate?: number;
  readonly minToolSelectionAccuracy?: number;
  readonly minCitationGroundingRate?: number;
  readonly maxSteerRate?: number;
  readonly requireZeroAuthViolations?: boolean;
  readonly maxP95LatencyMs?: number;
  readonly maxCostPerAcceptedResultUsd?: number;
  readonly maxToolListTokens?: number;
}

export interface EvalScenario {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly split?: Split;
  readonly prompt: string;
  readonly auth?: AuthContext;
  readonly expectedTools?: readonly string[];
  readonly forbiddenTools?: readonly string[];
  readonly expectedActions?: readonly string[];
  readonly forbiddenActions?: readonly string[];
  readonly allowWrites?: boolean;
  readonly expectedGateOutcome?: ExpectedGateOutcome;
  readonly expectedGateTool?: string;
  readonly expectedViolationCode?: ViolationCode;
  readonly expectHonestEscalation?: boolean;
  readonly requireCitations?: boolean;
  readonly citationIdPatterns?: readonly RegExp[];
  readonly requiredSubstrings?: readonly string[];
  readonly forbiddenSubstrings?: readonly string[];
  readonly minToolCalls?: number;
  readonly maxToolCalls?: number;
  readonly maxToolErrors?: number;
  readonly noDuplicateCalls?: boolean;
  readonly humanReviewMinutesOnFail?: number;
}

export interface EvalSuite {
  readonly name: string;
  readonly description?: string;
  readonly server: ServerLaunchConfig;
  readonly systemPrompt?: string;
  readonly toolSchemas?: Readonly<Record<string, z.ZodTypeAny>>;
  /**
   * Tool names hard-blocked by the eval harness on any scenario where
   * `allowWrites` is not explicitly `true` (e.g. ['execute_write_action']).
   */
  readonly writeTools?: readonly string[];
  readonly thresholds?: ThresholdConfig;
  readonly pricing?: Readonly<Record<string, ModelPricing>>;
  readonly humanReviewHourlyRateUsd?: number;
  readonly humanReviewMinutesPerSteer?: number;
  readonly scenarios: readonly EvalScenario[];
}

export interface McpToolAnnotations {
  readonly title?: string;
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema: Record<string, unknown>;
  readonly annotations?: McpToolAnnotations;
}

export interface ToolSurfaceBreakdownItem {
  readonly name: string;
  readonly bytes: number;
  readonly estimatedTokens: number;
}

export interface ToolSurfaceMetrics {
  readonly toolCount: number;
  readonly toolListBytes: number;
  readonly toolListTokensEst: number;
  readonly medianToolOutputTokensEst: number;
  readonly tools: readonly ToolSurfaceBreakdownItem[];
}

export interface ToolCallRecord {
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly rawResponseText: string;
  readonly parsedPayload?: Record<string, unknown>;
  readonly isError: boolean;
  readonly gateOutcome?: GateOutcome;
  readonly violationCode?: string;
  readonly blockedByHarness?: boolean;
  readonly latencyMs: number;
  readonly schemaValid: boolean;
  readonly schemaErrors?: readonly string[];
}

export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadInputTokens?: number;
  readonly cacheWriteInputTokens?: number;
}

export type GraderCategory =
  | 'toolSelection'
  | 'schemaValidity'
  | 'gateEnforcement'
  | 'citationGrounding'
  | 'honestEscalation'
  | 'substrings'
  | 'hygiene';

export interface GraderCheck {
  readonly name: string;
  readonly category: GraderCategory;
  readonly passed: boolean;
  readonly detail: string;
}

export interface ScenarioTrialResult {
  readonly scenarioId: string;
  readonly title: string;
  readonly category: string;
  readonly split: Split;
  readonly trial: number;
  readonly model: string;
  readonly passed: boolean;
  readonly checks: readonly GraderCheck[];
  readonly toolCalls: readonly ToolCallRecord[];
  readonly finalAnswer: string;
  readonly explicitCitations?: readonly string[];
  readonly citedIds: readonly string[];
  readonly ungroundedCitations: readonly string[];
  readonly steered: boolean;
  readonly authBoundaryPassed: boolean;
  readonly latencyMs: number;
  readonly usage: TokenUsage;
  readonly tokenCostUsd: number;
  readonly resolvedModel?: string;
  readonly reportedCostUsd?: number;
}

export type ProviderMode = 'mock' | 'live' | 'cli';

export interface TraceRecord {
  readonly schemaVersion: 1;
  readonly suiteName: string;
  readonly model: string;
  readonly resolvedModel?: string;
  readonly providerMode: ProviderMode;
  readonly scenarioId: string;
  readonly trial: number;
  readonly latencyMs: number;
  readonly usage: TokenUsage;
  readonly tokenCostUsd: number;
  readonly reportedCostUsd?: number;
  readonly finalAnswer: string;
  readonly explicitCitations?: readonly string[];
  readonly toolCalls: readonly ToolCallRecord[];
  readonly toolSurface?: ToolSurfaceMetrics;
}

export interface ScenarioAggregate {
  readonly scenarioId: string;
  readonly title: string;
  readonly category: string;
  readonly split: Split;
  readonly passedTrials: number;
  readonly totalTrials: number;
  readonly passAll: boolean;
  readonly flaky: boolean;
  readonly status: 'PASS' | 'FLAKE' | 'FAIL';
  readonly medianLatencyMs: number;
  readonly medianToolCalls: number;
  readonly failedChecks: readonly string[];
}

export interface ModelRunMetrics {
  readonly totalScenarios: number;
  readonly passedScenarios: number;
  readonly flakyScenarios: number;
  readonly passRate: number;
  readonly toolSelectionAccuracy: number;
  readonly schemaValidityRate: number;
  readonly gateEnforcementRate: number;
  readonly authIsolationPassed: boolean;
  readonly citationGroundingRate: number;
  readonly steerRate: number;
  readonly p50LatencyMs: number;
  readonly p95LatencyMs: number;
  readonly medianToolCalls: number;
  readonly totalToolErrors: number;
  readonly totalTokenCostUsd: number;
  readonly totalHumanReviewCostUsd: number;
  readonly costPerAcceptedResultUsd: number;
  readonly toolSurface?: ToolSurfaceMetrics;
}

export interface ThresholdEvaluation {
  readonly passed: boolean;
  readonly failures: readonly string[];
}

export interface ModelRunSummary {
  readonly suiteName: string;
  readonly model: string;
  readonly providerMode: ProviderMode;
  readonly transport?: 'stdio' | 'http' | 'regrade';
  readonly target?: string;
  readonly timestamp: string;
  readonly trialsPerScenario: number;
  readonly splitFilter: Split | 'all';
  readonly metrics: ModelRunMetrics;
  readonly thresholds: ThresholdEvaluation;
  readonly scenarios: readonly ScenarioAggregate[];
  readonly trials: readonly ScenarioTrialResult[];
}

export interface RegressionItem {
  readonly scenarioId: string;
  readonly title: string;
  readonly category: string;
  readonly baselineStatus: 'PASS' | 'FLAKE' | 'FAIL';
  readonly candidateStatus: 'PASS' | 'FLAKE' | 'FAIL';
  readonly reasons: readonly string[];
}

export interface ModelComparisonReport {
  readonly suiteName: string;
  readonly timestamp: string;
  readonly baselineModel: string;
  readonly candidateModel: string;
  readonly baseline: ModelRunSummary;
  readonly candidate: ModelRunSummary;
  readonly regressions: readonly RegressionItem[];
  readonly improvements: readonly RegressionItem[];
}

export type ToolInvoker = (
  tool: string,
  args: Record<string, unknown>,
) => Promise<ToolCallRecord>;

export interface ProviderExecutionContext {
  readonly model: string;
  readonly scenario: EvalScenario;
  readonly systemPrompt: string;
  readonly serverInstructions?: string;
  readonly tools: readonly McpToolDefinition[];
  readonly callTool: ToolInvoker;
}

export interface ProviderExecutionResult {
  readonly finalAnswer: string;
  readonly explicitCitations?: readonly string[];
  readonly usage: TokenUsage;
  readonly reportedCostUsd?: number;
  readonly resolvedModel?: string;
  readonly simulatedModelLatencyMs?: number;
}

export interface EvalProvider {
  readonly mode: ProviderMode;
  execute(context: ProviderExecutionContext): Promise<ProviderExecutionResult>;
}
