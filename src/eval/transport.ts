import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  refreshOAuthTokenFile,
  type SavedOAuthTokenFile,
} from './oauth.js';
import type {
  HttpServerConfig,
  ServerLaunchConfig,
  StdioServerConfig,
} from './types.js';

export interface ConnectedMcpClient {
  readonly client: Client;
  readonly transportKind: 'stdio' | 'http';
  readonly targetLabel: string;
  close(): Promise<void>;
}

export function isHttpServerConfig(
  config: ServerLaunchConfig,
): config is HttpServerConfig {
  return config.transport === 'http';
}

export function isLoopbackUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost')) {
    return true;
  }

  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    return host.startsWith('127.');
  }
  if (ipVersion === 6) {
    return host === '::1' || host === '0:0:0:0:0:0:0:1';
  }
  return false;
}

export async function loadBearerToken(
  config: HttpServerConfig,
): Promise<string | undefined> {
  if (config.bearerToken && config.bearerToken.trim().length > 0) {
    return config.bearerToken.trim();
  }

  if (config.tokenFile) {
    const absPath = resolve(process.cwd(), config.tokenFile);
    const raw = await readFile(absPath, 'utf8');
    const trimmed = raw.trim();
    if (trimmed.startsWith('{')) {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const expiresAt =
        typeof parsed.expires_at === 'string'
          ? Date.parse(parsed.expires_at)
          : Number.NaN;
      const isExpiringSoon =
        Number.isFinite(expiresAt) && expiresAt <= Date.now() + 60_000;

      if (
        isExpiringSoon &&
        typeof parsed.refresh_token === 'string' &&
        typeof parsed.token_endpoint === 'string' &&
        typeof parsed.client_id === 'string'
      ) {
        const refreshed = await refreshOAuthTokenFile(
          absPath,
          parsed as unknown as SavedOAuthTokenFile,
        );
        return refreshed.access_token;
      }

      const candidate =
        parsed.access_token ?? parsed.token ?? parsed.bearer_token;
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return candidate.trim();
      }
      throw new Error(
        `Token file "${config.tokenFile}" JSON must contain "access_token", "token", or "bearer_token".`,
      );
    }
    if (trimmed.length > 0) {
      return trimmed;
    }
    throw new Error(`Token file "${config.tokenFile}" is empty.`);
  }

  const fromEnv = process.env.MCP_BEARER_TOKEN;
  if (fromEnv && fromEnv.trim().length > 0) {
    return fromEnv.trim();
  }

  return undefined;
}

function buildServerEnv(
  extraEnv?: Readonly<Record<string, string>>,
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  if (extraEnv) {
    for (const [key, value] of Object.entries(extraEnv)) {
      merged[key] = value;
    }
  }
  return merged;
}

async function connectStdio(
  config: StdioServerConfig,
): Promise<ConnectedMcpClient> {
  const transport = new StdioClientTransport({
    command: config.command,
    args: config.args ? [...config.args] : [],
    ...(config.cwd ? { cwd: config.cwd } : {}),
    env: buildServerEnv(config.env),
    stderr: 'pipe',
  });

  const stderrChunks: string[] = [];
  if (transport.stderr) {
    transport.stderr.on('data', (chunk: Buffer | string) => {
      stderrChunks.push(chunk.toString());
    });
  }

  const client = new Client(
    { name: 'mcp-eval-gate', version: '0.1.0' },
    { capabilities: {} },
  );

  try {
    await client.connect(transport);
  } catch (err) {
    const stderrText = stderrChunks.join('').trim();
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to connect to stdio MCP server (${config.command}): ${detail}${stderrText ? `\nServer stderr:\n${stderrText}` : ''}`,
    );
  }

  return {
    client,
    transportKind: 'stdio',
    targetLabel: [config.command, ...(config.args ?? [])].join(' '),
    async close() {
      await client.close();
    },
  };
}

async function connectHttp(
  config: HttpServerConfig,
): Promise<ConnectedMcpClient> {
  if (!config.allowRemote && !isLoopbackUrl(config.url)) {
    throw new Error(
      `Refusing to run automated evals against non-loopback HTTP MCP server "${config.url}". Point to a local/staging loopback server or set allowRemote: true / --allow-remote explicitly.`,
    );
  }

  const headers: Record<string, string> = {
    ...(config.headers ?? {}),
  };

  const token = await loadBearerToken(config);
  if (token && !headers.Authorization && !headers.authorization) {
    headers.Authorization = `Bearer ${token}`;
  }

  const transport = new StreamableHTTPClientTransport(new URL(config.url), {
    requestInit: { headers },
  });

  const client = new Client(
    { name: 'mcp-eval-gate', version: '0.1.0' },
    { capabilities: {} },
  );

  try {
    await client.connect(transport);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `Failed to connect to Streamable HTTP MCP server (${config.url}): ${detail}`,
    );
  }

  return {
    client,
    transportKind: 'http',
    targetLabel: config.url,
    async close() {
      await client.close();
    },
  };
}

export async function connectMcpClient(
  config: ServerLaunchConfig,
): Promise<ConnectedMcpClient> {
  if (isHttpServerConfig(config)) {
    return connectHttp(config);
  }
  return connectStdio(config);
}
