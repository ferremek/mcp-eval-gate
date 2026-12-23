# Security Policy

## Supported Versions

Security fixes are applied to the latest `0.x` release on `main`.

## Security Design Notes

- **Approval tokens (`src/gate.ts`)**: HMAC-SHA256 tokens verified with `crypto.timingSafeEqual`, bound to `(tool, tenantId, canonicalArgsHash, exp)`. Always store `approvalSecret` in server-side secret management, never in client config or git.
- **OAuth token storage (`src/eval/oauth.ts`)**: `mcp-eval-gate login` writes token JSON files with `0600` permissions. Never commit `.eval-out/` or token files.
- **Loopback safety (`src/eval/transport.ts`)**: Automated HTTP evals refuse non-loopback targets unless `--allow-remote` or `allowRemote: true` is passed explicitly.
- **Harness write guard (`src/eval/runner.ts`)**: Tools listed in `suite.writeTools` are intercepted locally before reaching the upstream MCP server on any scenario where `allowWrites` is not `true`.

## Reporting a Vulnerability

Please report security issues privately rather than opening a public issue:
email `ferremek@gmail.com` or use GitHub private vulnerability reporting on `github.com/ferremek/mcp-eval-gate`.
