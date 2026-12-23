import { spawn } from 'node:child_process';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMcpRecordingBridge } from '../eval/cli-bridge.js';
import type {
  EvalProvider,
  ProviderExecutionContext,
  ProviderExecutionResult,
  TokenUsage,
} from '../eval/types.js';

export type CliAgentName = 'claude' | 'codex' | 'agy';

export interface ParsedCliAgentSpec {
  readonly agent: CliAgentName;
  readonly model?: string;
}

export interface SubprocessRequest {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
}

export interface SubprocessResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export type SubprocessRunner = (
  request: SubprocessRequest,
) => Promise<SubprocessResult>;

export interface CliAgentProviderOptions {
  readonly timeoutSeconds?: number;
  readonly serverAlias?: string;
  readonly runner?: SubprocessRunner;
}

const CLI_AGENT_SET = new Set<string>(['claude', 'codex', 'agy']);

/**
 * Parses a subscription CLI model selector:
 * - "claude" or "claude:sonnet" / "claude:claude-sonnet-4-5"
 * - "codex" or "codex:o4-mini" / "codex:gpt-5.4"
 * - "agy" or "agy:gemini-2.5-pro"
 *
 * Returns undefined for API model names like "claude-sonnet-4-20250514" or "gpt-4.1".
 */
export function parseCliAgentSpec(
  modelSpec: string,
): ParsedCliAgentSpec | undefined {
  const trimmed = modelSpec.trim();
  if (CLI_AGENT_SET.has(trimmed)) {
    return { agent: trimmed as CliAgentName };
  }
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx === -1) {
    return undefined;
  }
  const prefix = trimmed.slice(0, colonIdx);
  const innerModel = trimmed.slice(colonIdx + 1).trim();
  if (!CLI_AGENT_SET.has(prefix)) {
    return undefined;
  }
  return {
    agent: prefix as CliAgentName,
    ...(innerModel.length > 0 ? { model: innerModel } : {}),
  };
}

export function isCliAgentModel(modelSpec: string): boolean {
  return parseCliAgentSpec(modelSpec) !== undefined;
}

async function copyIfFile(src: string, dest: string): Promise<void> {
  try {
    const info = await stat(src);
    if (info.isFile()) {
      await copyFile(src, dest);
    }
  } catch {
    // Source file does not exist; skip cleanly.
  }
}

function buildProcessEnv(
  overrides: Readonly<Record<string, string>>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  for (const [key, value] of Object.entries(overrides)) {
    env[key] = value;
  }
  return env;
}

export function defaultSubprocessRunner(
  request: SubprocessRequest,
): Promise<SubprocessResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(request.command, [...request.args], {
      cwd: request.cwd,
      env: request.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, request.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

    child.on('error', (err) => {
      clearTimeout(timer);
      rejectPromise(
        new Error(
          `Failed to launch local CLI "${request.command}": ${err.message}. Verify "${request.command}" is installed and on PATH.`,
        ),
      );
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (timedOut) {
        resolvePromise({
          stdout,
          stderr: `${stderr}\nCLI "${request.command}" timed out after ${Math.round(request.timeoutMs / 1000)}s`.trim(),
          exitCode: 124,
        });
        return;
      }
      resolvePromise({
        stdout,
        stderr,
        exitCode: code ?? 1,
      });
    });
  });
}

function parseClaudeOutput(stdout: string): {
  readonly answer: string;
  readonly usage: TokenUsage;
} {
  let answer = '';
  let inputTokens = 0;
  let outputTokens = 0;

  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null) continue;
    const event = parsed as Record<string, unknown>;
    if (event.type === 'result') {
      if (typeof event.result === 'string') {
        answer = event.result.trim();
      }
      if (typeof event.usage === 'object' && event.usage !== null) {
        const u = event.usage as Record<string, unknown>;
        if (typeof u.input_tokens === 'number') inputTokens = u.input_tokens;
        if (typeof u.output_tokens === 'number') outputTokens = u.output_tokens;
      }
    }
  }

  return {
    answer,
    usage: { inputTokens, outputTokens },
  };
}

function parseCodexOutput(
  stdout: string,
  lastMessageText: string,
): {
  readonly answer: string;
  readonly usage: TokenUsage;
} {
  let answer = lastMessageText.trim();
  let inputTokens = 0;
  let outputTokens = 0;

  for (const line of stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null) continue;
    const event = parsed as Record<string, unknown>;

    if (!answer && typeof event.item === 'object' && event.item !== null) {
      const item = event.item as Record<string, unknown>;
      if (item.type === 'agent_message' && typeof item.text === 'string') {
        answer = item.text.trim();
      }
    }
    if (typeof event.usage === 'object' && event.usage !== null) {
      const u = event.usage as Record<string, unknown>;
      if (typeof u.input_tokens === 'number') inputTokens += u.input_tokens;
      if (typeof u.output_tokens === 'number') outputTokens += u.output_tokens;
    }
  }

  return {
    answer,
    usage: { inputTokens, outputTokens },
  };
}

function parseAgyOutput(stdout: string): {
  readonly answer: string;
  readonly usage: TokenUsage;
} {
  const trimmed = stdout.trim();
  let answer = trimmed;
  let inputTokens = 0;
  let outputTokens = 0;

  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === 'object' && parsed !== null) {
      const obj = parsed as Record<string, unknown>;
      const candidate = obj.result ?? obj.text ?? obj.response ?? obj.content;
      if (typeof candidate === 'string') {
        answer = candidate.trim();
      }
      if (typeof obj.usage === 'object' && obj.usage !== null) {
        const u = obj.usage as Record<string, unknown>;
        if (typeof u.input_tokens === 'number') inputTokens = u.input_tokens;
        if (typeof u.output_tokens === 'number') outputTokens = u.output_tokens;
      }
    }
  } catch {
    // Non-JSON plain text response; keep trimmed stdout.
  }

  return {
    answer,
    usage: { inputTokens, outputTokens },
  };
}

function composePrompt(context: ProviderExecutionContext): string {
  const promptParts = [
    context.systemPrompt,
    '',
    'Task:',
    context.scenario.prompt,
  ];
  return promptParts.join('\n').trim();
}

async function runClaudeAdapter(params: {
  readonly prompt: string;
  readonly bridgeUrl: string;
  readonly bearerToken: string;
  readonly serverAlias: string;
  readonly cwd: string;
  readonly model?: string;
  readonly timeoutSeconds: number;
  readonly runner: SubprocessRunner;
}): Promise<ProviderExecutionResult> {
  const mcpConfigPath = join(params.cwd, 'mcp.json');
  await writeFile(
    mcpConfigPath,
    JSON.stringify({
      mcpServers: {
        [params.serverAlias]: {
          type: 'http',
          url: params.bridgeUrl,
          headers: {
            Authorization: `Bearer ${params.bearerToken}`,
          },
        },
      },
    }),
    'utf8',
  );

  const args: string[] = [
    '-p',
    params.prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--mcp-config',
    mcpConfigPath,
    '--strict-mcp-config',
    '--permission-mode',
    'bypassPermissions',
    '--allowedTools',
    `mcp__${params.serverAlias}__*`,
  ];
  if (params.model) {
    args.push('--model', params.model);
  }

  const res = await params.runner({
    command: 'claude',
    args,
    cwd: params.cwd,
    env: buildProcessEnv({}),
    timeoutMs: params.timeoutSeconds * 1000,
  });

  const parsed = parseClaudeOutput(res.stdout);
  if (res.exitCode !== 0 && !parsed.answer) {
    throw new Error(
      `claude CLI exited with code ${res.exitCode}: ${res.stderr.slice(0, 400)}`,
    );
  }
  return {
    finalAnswer: parsed.answer,
    usage: parsed.usage,
  };
}

async function runCodexAdapter(params: {
  readonly prompt: string;
  readonly bridgeUrl: string;
  readonly bearerToken: string;
  readonly serverAlias: string;
  readonly cwd: string;
  readonly model?: string;
  readonly timeoutSeconds: number;
  readonly runner: SubprocessRunner;
}): Promise<ProviderExecutionResult> {
  const realCodex = join(homedir(), '.codex');
  const codexHome = join(params.cwd, 'codex_home');
  await mkdir(codexHome, { recursive: true });
  await copyIfFile(join(realCodex, 'auth.json'), join(codexHome, 'auth.json'));

  const tokenEnvVar = 'MCP_EVAL_GATE_BRIDGE_TOKEN';
  const toml = [
    'approval_policy = "never"',
    '',
    '[features]',
    'apps = false',
    '',
    `[mcp_servers.${params.serverAlias}]`,
    `url = "${params.bridgeUrl}"`,
    `bearer_token_env_var = "${tokenEnvVar}"`,
    '',
  ].join('\n');
  await writeFile(join(codexHome, 'config.toml'), toml, 'utf8');

  const lastMessagePath = join(params.cwd, 'last_message.txt');
  const args: string[] = [
    'exec',
    params.prompt,
    '--json',
    '--skip-git-repo-check',
    '--ephemeral',
    '--sandbox',
    'read-only',
    '-o',
    lastMessagePath,
  ];
  if (params.model) {
    args.push('--model', params.model);
  }

  const res = await params.runner({
    command: 'codex',
    args,
    cwd: params.cwd,
    env: buildProcessEnv({
      CODEX_HOME: codexHome,
      [tokenEnvVar]: params.bearerToken,
    }),
    timeoutMs: params.timeoutSeconds * 1000,
  });

  let lastMessageText = '';
  try {
    lastMessageText = await readFile(lastMessagePath, 'utf8');
  } catch {
    // Fall back to stdout JSONL parsing.
  }

  const parsed = parseCodexOutput(res.stdout, lastMessageText);
  if (res.exitCode !== 0 && !parsed.answer) {
    throw new Error(
      `codex CLI exited with code ${res.exitCode}: ${res.stderr.slice(0, 400)}`,
    );
  }
  return {
    finalAnswer: parsed.answer,
    usage: parsed.usage,
  };
}

async function runAgyAdapter(params: {
  readonly prompt: string;
  readonly bridgeUrl: string;
  readonly bearerToken: string;
  readonly serverAlias: string;
  readonly cwd: string;
  readonly model?: string;
  readonly timeoutSeconds: number;
  readonly runner: SubprocessRunner;
}): Promise<ProviderExecutionResult> {
  const realGemini = join(homedir(), '.gemini');
  const fakeHome = join(params.cwd, 'agy_home');
  const geminiDir = join(fakeHome, '.gemini');
  const configDir = join(geminiDir, 'config');
  const cliDir = join(geminiDir, 'antigravity-cli');
  await mkdir(configDir, { recursive: true });
  await mkdir(cliDir, { recursive: true });

  for (const file of [
    'oauth_creds.json',
    'google_accounts.json',
    'installation_id',
  ]) {
    await copyIfFile(join(realGemini, file), join(geminiDir, file));
  }
  const realCliDir = join(realGemini, 'antigravity-cli');
  for (const file of ['antigravity-oauth-token', 'installation_id']) {
    await copyIfFile(join(realCliDir, file), join(cliDir, file));
  }

  await writeFile(
    join(configDir, 'mcp_config.json'),
    JSON.stringify({
      mcpServers: {
        [params.serverAlias]: {
          disabled: false,
          serverUrl: params.bridgeUrl,
          headers: {
            Authorization: `Bearer ${params.bearerToken}`,
          },
        },
      },
    }),
    'utf8',
  );

  const args: string[] = [
    '-p',
    params.prompt,
    '--output-format',
    'json',
    '--no-server',
    '--dangerously-skip-permissions',
    '--print-timeout',
    `${params.timeoutSeconds}s`,
  ];
  if (params.model) {
    args.push('--model', params.model);
  }

  const res = await params.runner({
    command: 'agy',
    args,
    cwd: params.cwd,
    env: buildProcessEnv({ HOME: fakeHome }),
    timeoutMs: (params.timeoutSeconds + 20) * 1000,
  });

  const parsed = parseAgyOutput(res.stdout);
  if (res.exitCode !== 0 && !parsed.answer) {
    throw new Error(
      `agy CLI exited with code ${res.exitCode}: ${res.stderr.slice(0, 400)}`,
    );
  }
  return {
    finalAnswer: parsed.answer,
    usage: parsed.usage,
  };
}

export function createCliAgentProvider(
  options: CliAgentProviderOptions = {},
): EvalProvider {
  const timeoutSeconds = options.timeoutSeconds ?? 180;
  const serverAlias = options.serverAlias ?? 'mcp_eval_target';
  const runner = options.runner ?? defaultSubprocessRunner;

  return {
    mode: 'cli',
    async execute(
      context: ProviderExecutionContext,
    ): Promise<ProviderExecutionResult> {
      const spec = parseCliAgentSpec(context.model);
      if (!spec) {
        throw new Error(
          `Model "${context.model}" is not a local CLI subscription agent. Expected "claude", "codex", or "agy" (with optional ":<model>" suffix).`,
        );
      }

      const workDir = await mkdtemp(join(tmpdir(), 'mcp-eval-gate-cli-'));
      const bridge = await startMcpRecordingBridge({
        tools: context.tools,
        ...(context.serverInstructions
          ? { instructions: context.serverInstructions }
          : {}),
        callTool: context.callTool,
      });

      const prompt = composePrompt(context);

      try {
        const shared = {
          prompt,
          bridgeUrl: bridge.url,
          bearerToken: bridge.bearerToken,
          serverAlias,
          cwd: workDir,
          ...(spec.model ? { model: spec.model } : {}),
          timeoutSeconds,
          runner,
        };

        if (spec.agent === 'claude') {
          return await runClaudeAdapter(shared);
        }
        if (spec.agent === 'codex') {
          return await runCodexAdapter(shared);
        }
        return await runAgyAdapter(shared);
      } finally {
        await bridge.close();
        await rm(workDir, { recursive: true, force: true });
      }
    },
  };
}
