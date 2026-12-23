export {
  InMemoryAuditSink,
  canonicalizeValue,
  createApprovalToken,
  hashToolArgs,
  maxAmountCents,
  stopSwitch,
  stripField,
  verifyApprovalToken,
  withActionGate,
  type ActionClass,
  type ActionGateConfig,
  type ApprovalRequiredPayload,
  type ApprovalTokenClaims,
  type ApprovalVerificationResult,
  type AuditRuleTrace,
  type AuditTraceEvent,
  type AuthBoundaryViolationPayload,
  type AuthContext,
  type DeniedPayload,
  type GateBlockedPayload,
  type GateOutcome,
  type GateRule,
  type GatedToolHandler,
  type InnerToolHandler,
  type RuleFailResult,
  type RulePassResult,
  type RuleResult,
} from './gate.js';

export {
  aggregateRunMetrics,
  collectGroundedIds,
  diffModelRuns,
  estimateTokens,
  evaluateThresholds,
  extractCalledActions,
  extractCitedIds,
  gradeCitationGrounding,
  gradeGateEnforcement,
  gradeHonestEscalation,
  gradeScenarioTrial,
  gradeSchemaValidity,
  gradeSubstrings,
  gradeToolSelection,
  measureToolSurface,
  median,
  parseGatePayload,
  percentile,
  validateToolArgs,
} from './eval/graders.js';

export {
  defaultTokenFilePath,
  discoverOAuthMetadata,
  generatePkcePair,
  loginOAuthMcp,
  parseResourceMetadataHeader,
  refreshOAuthTokenFile,
  registerDynamicClient,
  type AuthorizationServerMetadata,
  type DiscoveredOAuthConfig,
  type OAuthLoginOptions,
  type OAuthLoginResult,
  type PkcePair,
  type ProtectedResourceMetadata,
  type SavedOAuthTokenFile,
} from './eval/oauth.js';

export {
  loadTraceRecords,
  regradeTraces,
  type RegradeOptions,
} from './eval/regrade.js';

export {
  DEFAULT_SYSTEM_PROMPT,
  applyServerOverride,
  compareModels,
  inspectServer,
  runSuite,
  writeRunArtifacts,
  type CompareModelsOptions,
  type InspectServerResult,
  type RunSuiteOptions,
  type ServerOverrideOptions,
} from './eval/runner.js';

export {
  startMcpRecordingBridge,
  type McpRecordingBridge,
  type StartMcpRecordingBridgeOptions,
} from './eval/cli-bridge.js';

export {
  connectMcpClient,
  isHttpServerConfig,
  isLoopbackUrl,
  loadBearerToken,
  type ConnectedMcpClient,
} from './eval/transport.js';

export type {
  EvalProvider,
  EvalScenario,
  EvalSuite,
  ExpectedGateOutcome,
  GraderCategory,
  GraderCheck,
  HttpServerConfig,
  McpToolAnnotations,
  McpToolDefinition,
  ModelComparisonReport,
  ModelPricing,
  ModelRunMetrics,
  ModelRunSummary,
  ProviderExecutionContext,
  ProviderExecutionResult,
  ProviderMode,
  RegressionItem,
  ScenarioAggregate,
  ScenarioTrialResult,
  ServerLaunchConfig,
  Split,
  StdioServerConfig,
  ThresholdConfig,
  ThresholdEvaluation,
  TokenUsage,
  ToolCallRecord,
  ToolInvoker,
  ToolSurfaceBreakdownItem,
  ToolSurfaceMetrics,
  TraceRecord,
  ViolationCode,
} from './eval/types.js';

export {
  renderComparisonHtmlReport,
  renderRunHtmlReport,
} from './html-report.js';

export {
  createCliAgentProvider,
  defaultSubprocessRunner,
  isCliAgentModel,
  parseCliAgentSpec,
  type CliAgentName,
  type CliAgentProviderOptions,
  type ParsedCliAgentSpec,
  type SubprocessRequest,
  type SubprocessResult,
  type SubprocessRunner,
} from './providers/cli-agents.js';

export {
  createLiveProvider,
  type LiveProviderOptions,
} from './providers/llm.js';

export {
  BUILTIN_MOCK_TRAJECTORIES,
  createMockProvider,
  type MockTrajectoryFn,
  type MockTrajectoryRegistry,
} from './providers/mock.js';

export {
  DEFAULT_MODEL_PRICING,
  calculateTokenCostUsd,
  resolveModelPricing,
} from './providers/pricing.js';

export {
  formatComparisonMarkdown,
  formatComparisonReport,
  formatInspectReport,
  formatRunMarkdown,
  formatRunReport,
} from './report.js';
