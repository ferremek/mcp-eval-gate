import { randomBytes } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { McpToolDefinition, ToolInvoker } from './types.js';

export interface McpRecordingBridge {
  readonly url: string;
  readonly bearerToken: string;
  close(): Promise<void>;
}

export interface StartMcpRecordingBridgeOptions {
  readonly tools: readonly McpToolDefinition[];
  readonly instructions?: string;
  readonly callTool: ToolInvoker;
}

/**
 * Exposes the active trial's upstream MCP server (whether stdio or Streamable HTTP)
 * over an ephemeral loopback Streamable HTTP endpoint authenticated with a per-trial
 * bearer token. Local subscription CLIs (claude, codex, agy) connect here so every
 * tool call flows through the harness write guard, auth metadata injection, and
 * deterministic trace recorder.
 */
export async function startMcpRecordingBridge(
  options: StartMcpRecordingBridgeOptions,
): Promise<McpRecordingBridge> {
  const bearerToken = `eval_bridge_${randomBytes(18).toString('hex')}`;

  const httpServer: HttpServer = createServer(
    async (req: IncomingMessage, res: ServerResponse) => {
      if (req.headers.authorization !== `Bearer ${bearerToken}`) {
        res.statusCode = 401;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }

      const mcpServer = new Server(
        { name: 'mcp-eval-gate-bridge', version: '0.1.0' },
        {
          capabilities: { tools: {} },
          ...(options.instructions ? { instructions: options.instructions } : {}),
        },
      );

      mcpServer.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: options.tools.map((tool) => ({
          name: tool.name,
          ...(tool.description ? { description: tool.description } : {}),
          inputSchema: tool.inputSchema,
          ...(tool.annotations ? { annotations: tool.annotations } : {}),
        })),
      }));

      mcpServer.setRequestHandler(CallToolRequestSchema, async (request) => {
        const rawArgs = request.params.arguments;
        const args: Record<string, unknown> =
          typeof rawArgs === 'object' &&
          rawArgs !== null &&
          !Array.isArray(rawArgs)
            ? (rawArgs as Record<string, unknown>)
            : {};

        const record = await options.callTool(request.params.name, args);
        return {
          isError: record.isError,
          content: [
            {
              type: 'text' as const,
              text: record.rawResponseText,
            },
          ],
        };
      });

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });

      res.on('close', () => {
        void transport.close();
        void mcpServer.close();
      });

      try {
        await mcpServer.connect(transport);
        await transport.handleRequest(req, res);
      } catch (err) {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.setHeader('content-type', 'application/json');
          res.end(
            JSON.stringify({
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      }
    },
  );

  await new Promise<void>((resolveListen, rejectListen) => {
    httpServer.once('error', rejectListen);
    httpServer.listen(0, '127.0.0.1', () => resolveListen());
  });

  const addr = httpServer.address() as AddressInfo;
  const url = `http://127.0.0.1:${addr.port}/mcp`;

  return {
    url,
    bearerToken,
    async close(): Promise<void> {
      await new Promise<void>((resolveClose) => {
        httpServer.close(() => resolveClose());
      });
    },
  };
}
