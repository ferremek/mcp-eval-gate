import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export interface ProtectedResourceMetadata {
  readonly resource?: string;
  readonly authorization_servers?: readonly string[];
  readonly scopes_supported?: readonly string[];
}

export interface AuthorizationServerMetadata {
  readonly issuer?: string;
  readonly authorization_endpoint: string;
  readonly token_endpoint: string;
  readonly registration_endpoint?: string;
  readonly scopes_supported?: readonly string[];
  readonly code_challenge_methods_supported?: readonly string[];
}

export interface DiscoveredOAuthConfig {
  readonly resource: string;
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly registrationEndpoint?: string;
  readonly scopes: readonly string[];
}

export interface PkcePair {
  readonly codeVerifier: string;
  readonly codeChallenge: string;
  readonly method: 'S256';
}

export interface SavedOAuthTokenFile {
  readonly access_token: string;
  readonly token_type: string;
  readonly refresh_token?: string;
  readonly expires_at?: string;
  readonly scope?: string;
  readonly resource: string;
  readonly client_id: string;
  readonly token_endpoint: string;
  readonly obtained_at: string;
}

export interface OAuthLoginOptions {
  readonly upstreamUrl: string;
  readonly tokenFile?: string;
  readonly clientName?: string;
  readonly clientId?: string;
  readonly scopes?: readonly string[];
  readonly openBrowser?: boolean;
  readonly timeoutSeconds?: number;
  readonly onAuthorizeUrl?: (url: string) => void | Promise<void>;
}

export interface OAuthLoginResult {
  readonly tokenFile: string;
  readonly resource: string;
  readonly clientId: string;
  readonly scope?: string;
  readonly expiresAt?: string;
}

export function generatePkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256')
    .update(codeVerifier)
    .digest('base64url');
  return {
    codeVerifier,
    codeChallenge,
    method: 'S256',
  };
}

export function defaultTokenFilePath(upstreamUrl: string): string {
  const parsed = new URL(upstreamUrl);
  const slug = `${parsed.hostname}${parsed.pathname}`
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return join(
    homedir(),
    '.config',
    'mcp-eval-gate',
    'tokens',
    `${slug || 'mcp'}.json`,
  );
}

export function parseResourceMetadataHeader(
  wwwAuthenticate: string | null,
): string | undefined {
  if (!wwwAuthenticate) return undefined;
  const match = /resource_metadata="([^"]+)"/i.exec(wwwAuthenticate);
  return match?.[1];
}

export async function discoverOAuthMetadata(
  upstreamUrl: string,
): Promise<DiscoveredOAuthConfig> {
  const target = new URL(upstreamUrl);

  let protectedMetaUrl: string | undefined;
  try {
    const probe = await fetch(upstreamUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'mcp-eval-gate', version: '0.1.0' },
        },
      }),
    });
    protectedMetaUrl = parseResourceMetadataHeader(
      probe.headers.get('www-authenticate'),
    );
  } catch {
    // Fall through to well-known paths.
  }

  let prm: ProtectedResourceMetadata | undefined;
  const prmCandidates = [
    ...(protectedMetaUrl ? [protectedMetaUrl] : []),
    `${target.origin}/.well-known/oauth-protected-resource${target.pathname}`,
    `${target.origin}/.well-known/oauth-protected-resource`,
  ];

  for (const candidate of prmCandidates) {
    try {
      const res = await fetch(candidate, {
        headers: { accept: 'application/json' },
      });
      if (res.ok) {
        prm = (await res.json()) as ProtectedResourceMetadata;
        break;
      }
    } catch {
      // Try next well-known URL.
    }
  }

  const issuerBase = (prm?.authorization_servers?.[0] ?? target.origin).replace(
    /\/$/,
    '',
  );

  const asMetaRes = await fetch(
    `${issuerBase}/.well-known/oauth-authorization-server`,
    {
      headers: { accept: 'application/json' },
    },
  );
  if (!asMetaRes.ok) {
    throw new Error(
      `Failed to fetch OAuth authorization server metadata from ${issuerBase}/.well-known/oauth-authorization-server (HTTP ${asMetaRes.status})`,
    );
  }

  const asMeta = (await asMetaRes.json()) as AuthorizationServerMetadata;
  if (!asMeta.authorization_endpoint || !asMeta.token_endpoint) {
    throw new Error(
      'OAuth authorization server metadata is missing authorization_endpoint or token_endpoint.',
    );
  }

  const scopes =
    prm?.scopes_supported && prm.scopes_supported.length > 0
      ? prm.scopes_supported
      : asMeta.scopes_supported ?? [];

  return {
    resource: prm?.resource ?? upstreamUrl,
    issuer: asMeta.issuer ?? issuerBase,
    authorizationEndpoint: asMeta.authorization_endpoint,
    tokenEndpoint: asMeta.token_endpoint,
    ...(asMeta.registration_endpoint
      ? { registrationEndpoint: asMeta.registration_endpoint }
      : {}),
    scopes,
  };
}

export async function registerDynamicClient(params: {
  readonly registrationEndpoint: string;
  readonly redirectUri: string;
  readonly clientName: string;
}): Promise<{ readonly clientId: string; readonly clientSecret?: string }> {
  const response = await fetch(params.registrationEndpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify({
      client_name: params.clientName,
      redirect_uris: [params.redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `Dynamic client registration failed (${response.status}): ${body.slice(0, 300)}`,
    );
  }

  const data = (await response.json()) as {
    readonly client_id?: string;
    readonly client_secret?: string;
  };
  if (!data.client_id) {
    throw new Error('Dynamic client registration response missing client_id.');
  }

  return {
    clientId: data.client_id,
    ...(data.client_secret ? { clientSecret: data.client_secret } : {}),
  };
}

function launchSystemBrowser(url: string): void {
  const platform = process.platform;
  const cmd =
    platform === 'darwin'
      ? 'open'
      : platform === 'win32'
        ? 'cmd'
        : 'xdg-open';
  const args = platform === 'win32' ? ['/c', 'start', '', url] : [url];

  const child = spawn(cmd, args, {
    stdio: 'ignore',
    detached: true,
  });
  child.unref();
}

export async function loginOAuthMcp(
  options: OAuthLoginOptions,
): Promise<OAuthLoginResult> {
  const discovered = await discoverOAuthMetadata(options.upstreamUrl);
  const pkce = generatePkcePair();
  const state = randomBytes(24).toString('base64url');
  const timeoutMs = (options.timeoutSeconds ?? 180) * 1000;

  let resolveCode: (code: string) => void;
  let rejectCode: (err: Error) => void;
  const codePromise = new Promise<string>((res, rej) => {
    resolveCode = res;
    rejectCode = rej;
  });

  const callbackServer: HttpServer = createServer(
    (req: IncomingMessage, res: ServerResponse) => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (reqUrl.pathname !== '/callback') {
        res.statusCode = 404;
        res.end('Not found');
        return;
      }

      const errorParam = reqUrl.searchParams.get('error');
      const errorDesc = reqUrl.searchParams.get('error_description');
      if (errorParam) {
        res.statusCode = 400;
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end(
          '<!doctype html><html><body><h2>Authorization denied</h2><p>You may close this tab.</p></body></html>',
        );
        rejectCode(
          new Error(
            `OAuth authorization failed: ${errorParam}${errorDesc ? ` (${errorDesc})` : ''}`,
          ),
        );
        return;
      }

      const returnedState = reqUrl.searchParams.get('state');
      const code = reqUrl.searchParams.get('code');
      if (returnedState !== state) {
        res.statusCode = 400;
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end(
          '<!doctype html><html><body><h2>Invalid OAuth state</h2><p>You may close this tab.</p></body></html>',
        );
        rejectCode(new Error('OAuth state mismatch on loopback callback.'));
        return;
      }

      if (!code) {
        res.statusCode = 400;
        res.setHeader('content-type', 'text/html; charset=utf-8');
        res.end(
          '<!doctype html><html><body><h2>Missing authorization code</h2></body></html>',
        );
        rejectCode(new Error('OAuth callback did not contain a code parameter.'));
        return;
      }

      res.statusCode = 200;
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(
        '<!doctype html><html><body style="font-family:system-ui,sans-serif;max-width:480px;margin:64px auto;text-align:center;"><h2>mcp-eval-gate authorized</h2><p>Token captured locally. You may close this browser tab.</p></body></html>',
      );
      resolveCode(code);
    },
  );

  await new Promise<void>((resolveListen, rejectListen) => {
    callbackServer.once('error', rejectListen);
    callbackServer.listen(0, '127.0.0.1', () => resolveListen());
  });

  const addr = callbackServer.address() as AddressInfo;
  const redirectUri = `http://127.0.0.1:${addr.port}/callback`;

  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    let clientId = options.clientId;
    let clientSecret: string | undefined;

    if (!clientId) {
      if (!discovered.registrationEndpoint) {
        throw new Error(
          'Authorization server does not advertise a registration_endpoint and no --client-id was provided.',
        );
      }
      const registered = await registerDynamicClient({
        registrationEndpoint: discovered.registrationEndpoint,
        redirectUri,
        clientName: options.clientName ?? 'mcp-eval-gate',
      });
      clientId = registered.clientId;
      clientSecret = registered.clientSecret;
    }

    const scopes =
      options.scopes && options.scopes.length > 0
        ? options.scopes
        : discovered.scopes;

    const authUrl = new URL(discovered.authorizationEndpoint);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('code_challenge', pkce.codeChallenge);
    authUrl.searchParams.set('code_challenge_method', pkce.method);
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('resource', discovered.resource);
    if (scopes.length > 0) {
      authUrl.searchParams.set('scope', scopes.join(' '));
    }

    const authorizeUrlStr = authUrl.toString();
    if (options.onAuthorizeUrl) {
      await options.onAuthorizeUrl(authorizeUrlStr);
    }
    if (options.openBrowser !== false) {
      launchSystemBrowser(authorizeUrlStr);
    }

    const timeoutPromise = new Promise<never>((_res, rej) => {
      timer = setTimeout(() => {
        rej(
          new Error(
            `OAuth login timed out after ${Math.round(timeoutMs / 1000)}s waiting for browser approval.`,
          ),
        );
      }, timeoutMs);
    });

    const code = await Promise.race([codePromise, timeoutPromise]);

    const tokenForm = new URLSearchParams();
    tokenForm.set('grant_type', 'authorization_code');
    tokenForm.set('code', code);
    tokenForm.set('redirect_uri', redirectUri);
    tokenForm.set('client_id', clientId);
    tokenForm.set('code_verifier', pkce.codeVerifier);
    tokenForm.set('resource', discovered.resource);
    if (clientSecret) {
      tokenForm.set('client_secret', clientSecret);
    }

    const tokenRes = await fetch(discovered.tokenEndpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: tokenForm.toString(),
    });

    if (!tokenRes.ok) {
      const body = await tokenRes.text();
      throw new Error(
        `OAuth token exchange failed (${tokenRes.status}): ${body.slice(0, 300)}`,
      );
    }

    const tokenData = (await tokenRes.json()) as {
      readonly access_token?: string;
      readonly token_type?: string;
      readonly refresh_token?: string;
      readonly expires_in?: number;
      readonly scope?: string;
    };

    if (!tokenData.access_token) {
      throw new Error('OAuth token response missing access_token.');
    }

    const expiresAt =
      typeof tokenData.expires_in === 'number'
        ? new Date(Date.now() + tokenData.expires_in * 1000).toISOString()
        : undefined;

    const targetPath = options.tokenFile
      ? resolve(process.cwd(), options.tokenFile)
      : defaultTokenFilePath(options.upstreamUrl);

    const payload: SavedOAuthTokenFile = {
      access_token: tokenData.access_token,
      token_type: tokenData.token_type ?? 'Bearer',
      ...(tokenData.refresh_token
        ? { refresh_token: tokenData.refresh_token }
        : {}),
      ...(expiresAt ? { expires_at: expiresAt } : {}),
      ...(tokenData.scope ? { scope: tokenData.scope } : {}),
      resource: discovered.resource,
      client_id: clientId,
      token_endpoint: discovered.tokenEndpoint,
      obtained_at: new Date().toISOString(),
    };

    await mkdir(dirname(targetPath), { recursive: true });
    await writeFile(targetPath, `${JSON.stringify(payload, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await chmod(targetPath, 0o600);

    return {
      tokenFile: targetPath,
      resource: discovered.resource,
      clientId,
      ...(payload.scope ? { scope: payload.scope } : {}),
      ...(expiresAt ? { expiresAt } : {}),
    };
  } finally {
    if (timer) clearTimeout(timer);
    await new Promise<void>((resolveClose) => {
      callbackServer.close(() => resolveClose());
    });
  }
}

export async function refreshOAuthTokenFile(
  tokenFilePath: string,
  current: SavedOAuthTokenFile,
): Promise<SavedOAuthTokenFile> {
  if (!current.refresh_token || !current.token_endpoint || !current.client_id) {
    throw new Error(
      `OAuth token in "${tokenFilePath}" has expired and cannot be refreshed automatically. Run "mcp-eval-gate login" again.`,
    );
  }

  const form = new URLSearchParams();
  form.set('grant_type', 'refresh_token');
  form.set('refresh_token', current.refresh_token);
  form.set('client_id', current.client_id);
  if (current.resource) {
    form.set('resource', current.resource);
  }
  if (current.scope) {
    form.set('scope', current.scope);
  }

  const res = await fetch(current.token_endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: form.toString(),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(
      `OAuth token refresh failed (${res.status}): ${body.slice(0, 300)}. Run "mcp-eval-gate login" again.`,
    );
  }

  const data = (await res.json()) as {
    readonly access_token?: string;
    readonly token_type?: string;
    readonly refresh_token?: string;
    readonly expires_in?: number;
    readonly scope?: string;
  };

  if (!data.access_token) {
    throw new Error('OAuth refresh response missing access_token.');
  }

  const expiresAt =
    typeof data.expires_in === 'number'
      ? new Date(Date.now() + data.expires_in * 1000).toISOString()
      : undefined;

  const updated: SavedOAuthTokenFile = {
    access_token: data.access_token,
    token_type: data.token_type ?? current.token_type ?? 'Bearer',
    ...(data.refresh_token ?? current.refresh_token
      ? { refresh_token: data.refresh_token ?? current.refresh_token }
      : {}),
    ...(expiresAt ? { expires_at: expiresAt } : {}),
    ...(data.scope ?? current.scope
      ? { scope: data.scope ?? current.scope }
      : {}),
    resource: current.resource,
    client_id: current.client_id,
    token_endpoint: current.token_endpoint,
    obtained_at: new Date().toISOString(),
  };

  await writeFile(tokenFilePath, `${JSON.stringify(updated, null, 2)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });
  await chmod(tokenFilePath, 0o600);
  return updated;
}
