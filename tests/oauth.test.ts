import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  generatePkcePair,
  loginOAuthMcp,
  parseResourceMetadataHeader,
  refreshOAuthTokenFile,
  type SavedOAuthTokenFile,
} from '../src/eval/oauth.js';

describe('MCP OAuth 2.1 PKCE + Dynamic Client Registration login', () => {
  let server: ReturnType<typeof createServer>;
  let origin = '';
  let capturedChallenge = '';
  let capturedRedirect = '';
  let issuedClientId = '';

  beforeAll(async () => {
    server = createServer(
      async (req: IncomingMessage, res: ServerResponse) => {
        const url = new URL(req.url ?? '/', origin || 'http://127.0.0.1');

        if (req.method === 'POST' && url.pathname === '/mcp/demo-org') {
          res.statusCode = 401;
          res.setHeader(
            'www-authenticate',
            `Bearer realm="mcp", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp/demo-org"`,
          );
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ message: 'Auth required' }));
          return;
        }

        if (
          req.method === 'GET' &&
          url.pathname === '/.well-known/oauth-protected-resource/mcp/demo-org'
        ) {
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify({
              resource: `${origin}/mcp/demo-org`,
              authorization_servers: [origin],
              scopes_supported: ['mcp:use', 'organization:9'],
            }),
          );
          return;
        }

        if (
          req.method === 'GET' &&
          url.pathname === '/.well-known/oauth-authorization-server'
        ) {
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify({
              issuer: origin,
              authorization_endpoint: `${origin}/oauth/authorize`,
              token_endpoint: `${origin}/oauth/token`,
              registration_endpoint: `${origin}/oauth/register`,
              code_challenge_methods_supported: ['S256'],
            }),
          );
          return;
        }

        if (req.method === 'POST' && url.pathname === '/oauth/register') {
          const chunks: Buffer[] = [];
          for await (const chunk of req) {
            chunks.push(chunk as Buffer);
          }
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            redirect_uris: string[];
          };
          capturedRedirect = body.redirect_uris[0] ?? '';
          issuedClientId = 'dcr_client_test_123';
          res.statusCode = 201;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ client_id: issuedClientId }));
          return;
        }

        if (req.method === 'POST' && url.pathname === '/oauth/token') {
          const chunks: Buffer[] = [];
          for await (const chunk of req) {
            chunks.push(chunk as Buffer);
          }
          const params = new URLSearchParams(
            Buffer.concat(chunks).toString('utf8'),
          );
          const grantType = params.get('grant_type');
          if (grantType === 'refresh_token') {
            if (
              params.get('client_id') !== issuedClientId ||
              params.get('refresh_token') !== 'oauth_live_refresh_token_abc'
            ) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: 'invalid_grant' }));
              return;
            }
            res.setHeader('content-type', 'application/json');
            res.end(
              JSON.stringify({
                access_token: 'oauth_refreshed_access_token_999',
                refresh_token: 'oauth_rotated_refresh_token_999',
                token_type: 'Bearer',
                expires_in: 3600,
              }),
            );
            return;
          }

          const verifier = params.get('code_verifier') ?? '';
          const computedChallenge = createHash('sha256')
            .update(verifier)
            .digest('base64url');

          if (
            params.get('client_id') !== issuedClientId ||
            params.get('code') !== 'auth_code_ok' ||
            computedChallenge !== capturedChallenge
          ) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: 'invalid_grant' }));
            return;
          }

          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify({
              access_token: 'oauth_live_access_token_xyz',
              refresh_token: 'oauth_live_refresh_token_abc',
              token_type: 'Bearer',
              expires_in: 3600,
              scope: 'mcp:use organization:9',
            }),
          );
          return;
        }

        res.statusCode = 404;
        res.end('not found');
      },
    );

    await new Promise<void>((resolveListen) => {
      server.listen(0, '127.0.0.1', () => resolveListen());
    });
    const addr = server.address() as AddressInfo;
    origin = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolveClose) => {
      server.close(() => resolveClose());
    });
  });

  it('generates S256 PKCE pairs and parses WWW-Authenticate resource_metadata', () => {
    const pair = generatePkcePair();
    expect(pair.method).toBe('S256');
    expect(
      createHash('sha256').update(pair.codeVerifier).digest('base64url'),
    ).toBe(pair.codeChallenge);

    expect(
      parseResourceMetadataHeader(
        'Bearer realm="mcp", resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp/demo"',
      ),
    ).toBe(
      'https://mcp.example.com/.well-known/oauth-protected-resource/mcp/demo',
    );
  });

  it('completes discovery, DCR, PKCE loopback callback, token exchange, and 0600 file persistence', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mcp-oauth-'));
    const tokenFile = join(dir, 'token.json');

    try {
      const result = await loginOAuthMcp({
        upstreamUrl: `${origin}/mcp/demo-org`,
        tokenFile,
        openBrowser: false,
        onAuthorizeUrl: async (authorizeUrl) => {
          const parsed = new URL(authorizeUrl);
          expect(parsed.origin).toBe(origin);
          expect(parsed.pathname).toBe('/oauth/authorize');
          expect(parsed.searchParams.get('client_id')).toBe(issuedClientId);
          expect(parsed.searchParams.get('code_challenge_method')).toBe('S256');
          expect(parsed.searchParams.get('scope')).toBe(
            'mcp:use organization:9',
          );
          expect(parsed.searchParams.get('resource')).toBe(
            `${origin}/mcp/demo-org`,
          );
          capturedChallenge = parsed.searchParams.get('code_challenge') ?? '';
          const state = parsed.searchParams.get('state') ?? '';
          const cbUrl = new URL(capturedRedirect);
          cbUrl.searchParams.set('code', 'auth_code_ok');
          cbUrl.searchParams.set('state', state);
          const cbRes = await fetch(cbUrl.toString());
          expect(cbRes.status).toBe(200);
        },
      });

      expect(result.tokenFile).toBe(tokenFile);
      expect(result.clientId).toBe(issuedClientId);
      expect(result.scope).toBe('mcp:use organization:9');

      const saved = JSON.parse(
        await readFile(tokenFile, 'utf8'),
      ) as SavedOAuthTokenFile;
      expect(saved.access_token).toBe('oauth_live_access_token_xyz');
      expect(saved.refresh_token).toBe('oauth_live_refresh_token_abc');

      const fileStat = await stat(tokenFile);
      expect(fileStat.mode & 0o777).toBe(0o600);

      const refreshed = await refreshOAuthTokenFile(tokenFile, saved);
      expect(refreshed.access_token).toBe('oauth_refreshed_access_token_999');
      expect(refreshed.refresh_token).toBe('oauth_rotated_refresh_token_999');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
