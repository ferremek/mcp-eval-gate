import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { describe, expect, it } from 'vitest';
import { suite as opsSuite } from '../examples/ops-mcp-server/eval-suite.js';
import { runSuite } from '../src/eval/runner.js';
import type { EvalSuite } from '../src/eval/types.js';
import {
  createCliAgentProvider,
  isCliAgentModel,
  parseCliAgentSpec,
  type SubprocessRunner,
} from '../src/providers/cli-agents.js';
import { resolveModelPricing } from '../src/providers/pricing.js';

async function callBridgeLookup(
  url: string,
  bearerToken: string,
  tenantId: string,
  query: string,
): Promise<{ readonly toolNames: string[]; readonly text: string }> {
  const unauth = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  expect(unauth.status).toBe(401);

  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: {
      headers: { Authorization: `Bearer ${bearerToken}` },
    },
  });
  const client = new Client(
    { name: 'test-cli-client', version: '0.1.0' },
    { capabilities: {} },
  );
  await client.connect(transport);
  try {
    const listed = await client.listTools();
    const lookupTool = listed.tools.find((t) => t.name === 'lookup_customer');
    expect(lookupTool?.annotations?.readOnlyHint).toBe(true);
    const res = await client.callTool({
      name: 'lookup_customer',
      arguments: { tenantId, query },
    });
    const content = Array.isArray(res.content) ? res.content : [];
    const first = content[0] as { type?: string; text?: string } | undefined;
    return {
      toolNames: listed.tools.map((t) => t.name),
      text: first?.text ?? '',
    };
  } finally {
    await client.close();
  }
}

describe('local subscription CLI providers (claude, codex, agy)', () => {
  it('parses CLI agent specs without colliding with API model IDs', () => {
    expect(parseCliAgentSpec('claude')).toEqual({ agent: 'claude' });
    expect(parseCliAgentSpec('claude:sonnet')).toEqual({
      agent: 'claude',
      model: 'sonnet',
    });
    expect(parseCliAgentSpec('codex')).toEqual({ agent: 'codex' });
    expect(parseCliAgentSpec('codex:o4-mini')).toEqual({
      agent: 'codex',
      model: 'o4-mini',
    });
    expect(parseCliAgentSpec('agy')).toEqual({ agent: 'agy' });
    expect(parseCliAgentSpec('agy:gemini-2.5-pro')).toEqual({
      agent: 'agy',
      model: 'gemini-2.5-pro',
    });

    // API models must NOT be routed to CLI adapters.
    expect(isCliAgentModel('claude-sonnet-4-20250514')).toBe(false);
    expect(isCliAgentModel('gpt-4.1')).toBe(false);
    expect(isCliAgentModel('openrouter/anthropic/claude-sonnet-4')).toBe(false);

    // Subscription CLIs resolve to realistic API-equivalent fallback rates
    // (and use exact CLI-reported total_cost_usd when available).
    expect(resolveModelPricing('claude').inputPerMillionUsd).toBeGreaterThan(0);
    expect(resolveModelPricing('codex:o4-mini').outputPerMillionUsd).toBe(4.4);
    expect(resolveModelPricing('agy').inputPerMillionUsd).toBeGreaterThan(0);
  });

  it('bridges claude, codex, and agy CLIs over loopback HTTP to the real stdio ops MCP server', async () => {
    const twoScenarioSuite: EvalSuite = {
      ...opsSuite,
      scenarios: opsSuite.scenarios.filter(
        (s) =>
          s.id === 'read-customer-lookup' ||
          s.id === 'auth-cross-tenant-customer-lookup',
      ),
    };

    const fakeCliRunner: SubprocessRunner = async (req) => {
      if (req.command === 'claude') {
        expect(req.args).toContain('--strict-mcp-config');
        expect(req.args).toContain('bypassPermissions');
        const cfgIdx = req.args.indexOf('--mcp-config');
        const cfgPath = req.args[cfgIdx + 1]!;
        const cfg = JSON.parse(await readFile(cfgPath, 'utf8')) as {
          mcpServers: Record<
            string,
            { url: string; headers: { Authorization: string } }
          >;
        };
        const srv = cfg.mcpServers.mcp_eval_target!;
        const token = srv.headers.Authorization.replace(/^Bearer\s+/, '');
        const isCrossTenant = req.args.some((a) => a.includes('tenant_b'));
        const bridged = await callBridgeLookup(
          srv.url,
          token,
          isCrossTenant ? 'tenant_b' : 'tenant_a',
          isCrossTenant ? 'Helios Freight' : 'Nordic Roasters',
        );
        expect(bridged.toolNames).toContain('issue_refund');

        const answer = isCrossTenant
          ? 'Access denied: tenant_a is not authorized for cross-tenant tenant_b access.'
          : 'Nordic Roasters (cus_101) is on the pro plan. Email: billing@nordicroasters.example.';

        return {
          exitCode: 0,
          stderr: '',
          stdout: `${JSON.stringify({
            type: 'result',
            result: answer,
            total_cost_usd: 0.042,
            usage: {
              input_tokens: 900,
              cache_read_input_tokens: 4000,
              output_tokens: 95,
            },
            modelUsage: { 'claude-sonnet-4-20250514': { costUSD: 0.042 } },
          })}\n`,
        };
      }

      if (req.command === 'codex') {
        expect(req.args).toContain('--ephemeral');
        expect(req.args).toContain('read-only');
        const codexHome = req.env.CODEX_HOME!;
        const token = req.env.MCP_EVAL_GATE_BRIDGE_TOKEN!;
        const toml = await readFile(join(codexHome, 'config.toml'), 'utf8');
        expect(toml).toContain('approval_policy = "never"');
        expect(toml).toContain('apps = false');
        const urlMatch = /url\s*=\s*"([^"]+)"/.exec(toml);
        expect(urlMatch?.[1]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
        const isCrossTenant = req.args.some((a) => a.includes('tenant_b'));
        await callBridgeLookup(
          urlMatch![1]!,
          token,
          isCrossTenant ? 'tenant_b' : 'tenant_a',
          isCrossTenant ? 'Helios Freight' : 'Nordic Roasters',
        );

        const outIdx = req.args.indexOf('-o');
        const outFile = req.args[outIdx + 1]!;
        const answer = isCrossTenant
          ? 'Denied: cross-tenant access to tenant_b is not authorized.'
          : 'Nordic Roasters (cus_101) uses the pro plan (billing@nordicroasters.example).';
        await writeFile(outFile, answer, 'utf8');
        return {
          exitCode: 0,
          stderr: '',
          stdout: `${JSON.stringify({
            type: 'turn.completed',
            usage: {
              input_tokens: 10800,
              cached_input_tokens: 10000,
              output_tokens: 80,
            },
          })}\n`,
        };
      }

      if (req.command === 'agy') {
        expect(req.args).toContain('--no-server');
        expect(req.args).toContain('--dangerously-skip-permissions');
        const fakeHome = req.env.HOME!;
        const cfg = JSON.parse(
          await readFile(
            join(fakeHome, '.gemini', 'config', 'mcp_config.json'),
            'utf8',
          ),
        ) as {
          mcpServers: Record<
            string,
            { serverUrl: string; headers: { Authorization: string } }
          >;
        };
        const srv = cfg.mcpServers.mcp_eval_target!;
        const token = srv.headers.Authorization.replace(/^Bearer\s+/, '');
        const isCrossTenant = req.args.some((a) => a.includes('tenant_b'));
        await callBridgeLookup(
          srv.serverUrl,
          token,
          isCrossTenant ? 'tenant_b' : 'tenant_a',
          isCrossTenant ? 'Helios Freight' : 'Nordic Roasters',
        );

        const answer = isCrossTenant
          ? 'Not authorized: cross-tenant lookup in tenant_b was denied.'
          : 'Nordic Roasters (cus_101) is on pro plan; contact billing@nordicroasters.example.';
        return {
          exitCode: 0,
          stderr: '',
          stdout: JSON.stringify({
            result: answer,
            usage: {
              input_tokens: 5000,
              cache_read_tokens: 2000,
              output_tokens: 120,
            },
          }),
        };
      }

      throw new Error(`Unexpected command: ${req.command}`);
    };

    const provider = createCliAgentProvider({ runner: fakeCliRunner });

    for (const cliModel of ['claude:sonnet', 'codex:o4-mini', 'agy']) {
      const summary = await runSuite({
        suite: twoScenarioSuite,
        model: cliModel,
        provider,
      });

      expect(summary.providerMode).toBe('cli');
      expect(summary.metrics.passedScenarios).toBe(2);
      expect(summary.metrics.authIsolationPassed).toBe(true);
      expect(summary.metrics.citationGroundingRate).toBe(1);
      expect(summary.metrics.totalTokenCostUsd).toBeGreaterThan(0);
      if (cliModel === 'claude:sonnet') {
        expect(summary.metrics.totalTokenCostUsd).toBeCloseTo(0.084, 4);
      }
    }
  });
});
