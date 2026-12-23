# Contributing

Thank you for contributing to `mcp-eval-gate`.

## Local Setup

```bash
npm install
npm run hooks:install
npm run check
```

`npm run check` runs the exact verification gate used by `.githooks/pre-push` and CI: TypeScript typecheck (`strict: true`), all Vitest suites (including `tests/architecture.test.ts`), `tsup` ESM/CJS/CLI build, and the mock stdio MCP eval gate.

## Guidelines

- Read `ARCHITECTURE.md` before changing module boundaries.
- Keep runtime dependencies minimal. `tests/architecture.test.ts` enforces the exact allow-list in `package.json`.
- Zero explicit `any`, zero fixed `setTimeout`/`sleep` waits in tests, zero emojis, and zero em/en dashes.
- When fixing a bug, add a deterministic regression test in `tests/`.
- Keep `src/gate.ts` decoupled from `src/eval/`, `src/providers/`, and CLI modules.
