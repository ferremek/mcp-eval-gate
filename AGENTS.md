# Agent Guide

## What

`mcp-eval-gate` is a strict TypeScript library and CLI for MCP servers with two runtime dependencies (`@modelcontextprotocol/sdk` and `zod`).

- `src/gate.ts`: server-side action gate middleware (`withActionGate`), HMAC approval tokens, and audit sink.
- `src/eval/`: dual-transport MCP client (`transport.ts`), deterministic graders (`graders.ts`), runner (`runner.ts`), offline regrader (`regrade.ts`), and types (`types.ts`).
- `src/providers/`: native `fetch` live loops (`llm.ts`), local `claude`/`codex`/`agy` subscription CLIs (`cli-agents.ts`), `--mock` replay (`mock.ts`), pricing (`pricing.ts`).
- `src/report.ts`, `src/html-report.ts`, `src/cli.ts`: ANSI, Markdown, self-contained HTML reports, and CLI entry point.
- `examples/`: working stdio ops MCP server (`ops-mcp-server/`) and Streamable HTTP suite template (`remote-http-mcp/`).
- `tests/`: Vitest unit, stdio E2E, Streamable HTTP + regrade, and architecture invariant tests.
- `scripts/check.ts`: single shared check runner used by `.githooks/pre-push` and CI.

## Why

- Authorization and approval boundaries belong inside the MCP server (`withActionGate`), never in prompt text.
- Eval verdicts are strict boolean `PASS`/`FAIL` with `pass^k` reliability, never 0-100 rubric scores.
- Token price is misleading; compare models by cost per accepted result, steer rate, citation grounding, and tool-surface token overhead.

## How

- Install: `npm install` and `npm run hooks:install`
- Shared verification gate (silent on pass, full output on failure): `npm run check`
- Targeted test run during development: `npx vitest run tests/<file>.test.ts`
- Quick mock model-swap diff: `npm run eval:compare`
- Tool-surface audit: `npx tsx src/cli.ts inspect --suite examples/ops-mcp-server/eval-suite.ts`
- Offline trace regrade: `npx tsx src/cli.ts regrade --traces <dir> --suite <path>`

## Before Changing Code

- Read `ARCHITECTURE.md` before changing module boundaries or adding dependencies.
- Turn recurring mistakes into mechanical checks in `tests/architecture.test.ts` or `scripts/check.ts` before adding prose here.
- Keep verification artifacts (`.eval-out/`) reviewable; CI uploads them on every run.
- After any rebase or before pushing, run `npm run check` cleanly.
