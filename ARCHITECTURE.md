# Architecture

## Overview

`mcp-eval-gate` combines two complementary layers: a zero-framework server-side authorization middleware (`withActionGate`) for MCP tools, and an evaluation harness that connects to real stdio or Streamable HTTP MCP servers to grade deterministic correctness, safety boundaries, context overhead, and model-swap regressions.

## Codemap

### `src/gate.ts`
Server-side middleware (`withActionGate`), deterministic pre-check rules (`maxAmountCents`, `stopSwitch`), canonical argument hashing (`canonicalizeValue`, `hashToolArgs`), HMAC-SHA256 approval tokens (`createApprovalToken`, `verifyApprovalToken`), and `InMemoryAuditSink`. Completely self-contained so MCP servers can import it without pulling in eval harness logic.

### `src/eval/`
- `types.ts`: all shared contracts (`EvalSuite`, `EvalScenario`, `ServerLaunchConfig`, `ToolCallRecord`, `TraceRecord`, `ModelRunSummary`, `ModelComparisonReport`).
- `transport.ts`: connects MCP clients via `StdioClientTransport` or `StreamableHTTPClientTransport`, enforces `isLoopbackUrl` safety on HTTP targets, and loads Bearer tokens via `loadBearerToken`.
- `oauth.ts`: standards-compliant MCP OAuth 2.1 login (`loginOAuthMcp`) using RFC 9728 Protected Resource Metadata, RFC 8414 Authorization Server Metadata, RFC 7591 Dynamic Client Registration, and PKCE S256 loopback callbacks with `0600` token persistence.
- `cli-bridge.ts`: ephemeral loopback Streamable HTTP recording bridge (`startMcpRecordingBridge`) so local subscription CLIs (`claude`, `codex`, `agy`) can test either stdio or HTTP upstream MCP servers through the same write guard and trace recorder.
- `graders.ts`: pure deterministic graders (`gradeToolSelection`, `gradeSchemaValidity`, `gradeGateEnforcement`, `gradeCitationGrounding`, `gradeHonestEscalation`, `measureToolSurface`, `aggregateRunMetrics`, `evaluateThresholds`, `diffModelRuns`).
- `runner.ts`: orchestrates `runSuite`, `compareModels`, `inspectServer`, harness-level `writeTools` interception, and artifact persistence (`summary.json`, `traces.jsonl`, `report.html`).
- `regrade.ts`: loads saved `traces.jsonl` via `regradeTraces` and re-runs every grader offline with zero network or LLM calls.

### `src/providers/`
- `llm.ts`: multi-turn tool-use loops for Anthropic, OpenAI, and OpenRouter using Node's built-in `fetch`.
- `cli-agents.ts`: local subscription CLI adapters (`createCliAgentProvider`) for `claude`, `codex`, and `agy` using isolated temp homes and the loopback `cli-bridge.ts` recorder.
- `mock.ts`: deterministic replay trajectories (`createMockProvider`) that still invoke the real MCP server over JSON-RPC.
- `pricing.ts`: token pricing table and `calculateTokenCostUsd` (subscription CLIs incur $0 API token spend while still accounting for human review cost on failed/steered cases).

### `src/report.ts`, `src/html-report.ts`, `src/cli.ts`
Presentation and CLI entry points. `report.ts` renders aligned ANSI terminal tables and GitHub PR Markdown. `html-report.ts` renders zero-dependency self-contained dark/light HTML reports with inline SVG charts. `cli.ts` parses flags with zero CLI framework dependencies and maps verdicts to CI exit codes.

### `scripts/check.ts`
Shared backpressure check runner invoked by `.githooks/pre-push` and `.github/workflows/ci.yml`. Swallows passing stdout and dumps full logs only on failure.

## Invariants

All invariants below are enforced mechanically by `tests/architecture.test.ts`:

1. **Pure gate boundary**: `src/gate.ts` never imports from `src/eval/`, `src/providers/`, `src/report.ts`, `src/html-report.ts`, or `src/cli.ts`.
2. **Exact runtime dependency allow-list**: `package.json` `dependencies` may only contain `@modelcontextprotocol/sdk` and `zod`.
3. **Strict typing and copy hygiene**: zero explicit `any` in TypeScript files, zero emojis, and zero em/en dashes across source, tests, scripts, and docs.
4. **Bidirectional `AGENTS.md` size ratchet**: `AGENTS.md` line count must match its ratcheted cap; if lines are cut, the cap must be lowered in the same commit.
5. **No fixed sleeps in tests**: `tests/` must not contain `setTimeout` or `sleep` calls that mask flakiness.
6. **Hook and CI parity**: `.githooks/pre-push` and `.github/workflows/ci.yml` both invoke `npm run check`, and local git `core.hooksPath` points to `.githooks` (checked outside `CI`).
7. **Codemap & CLI feature-map freshness**: every module in `src/` (except `src/index.ts`) must be named in `ARCHITECTURE.md`, and every CLI subcommand (`run`, `compare`, `regrade`, `inspect`, `login`) must stay documented in `README.md`.

## Cross-Cutting Concerns

### Authentication & Tenant Isolation
Caller identity (`AuthContext`) is always resolved out-of-band (HTTP Bearer header / session, or MCP `_meta` in local stdio harnesses) and never trusted from model-controlled tool arguments.

### Audit Hygiene
`AuditTraceEvent` records metadata (`tool`, `actionClass`, `tenantId`, `outcome`, `ruleResults`, `latencyMs`) and omits raw tool arguments, response payloads, and tokens.

### Verification Artifacts
`run` and `compare` with `--out <dir>` write `summary.json`, `traces.jsonl`, and `report.html`. CI runs `npm run check` and uploads `.eval-out/check` on every run so traces and HTML reports are always inspectable in review.
