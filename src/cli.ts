import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { diffModelRuns } from './eval/graders.js';
import { loginOAuthMcp } from './eval/oauth.js';
import { regradeTraces } from './eval/regrade.js';
import {
  compareModels,
  inspectServer,
  runSuite,
  writeRunArtifacts,
  type ServerOverrideOptions,
} from './eval/runner.js';
import type { EvalSuite, ModelRunSummary, Split } from './eval/types.js';
import { renderRunHtmlReport } from './html-report.js';
import {
  formatComparisonMarkdown,
  formatComparisonReport,
  formatInspectReport,
  formatRunMarkdown,
  formatRunReport,
} from './report.js';

const VERSION = '0.1.0';

interface ParsedCliArgs {
  readonly command: string | undefined;
  readonly flags: ReadonlyMap<string, string | boolean>;
}

function parseArgs(argv: readonly string[]): ParsedCliArgs {
  const command = argv[0] && !argv[0].startsWith('-') ? argv[0] : undefined;
  const startIdx = command ? 1 : 0;
  const flags = new Map<string, string | boolean>();

  for (let i = startIdx; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;
    if (arg === '-h' || arg === '--help') {
      flags.set('help', true);
      continue;
    }
    if (arg === '-v' || arg === '--version') {
      flags.set('version', true);
      continue;
    }
    if (arg.startsWith('--')) {
      const stripped = arg.slice(2);
      const eqIdx = stripped.indexOf('=');
      if (eqIdx !== -1) {
        flags.set(stripped.slice(0, eqIdx), stripped.slice(eqIdx + 1));
      } else {
        const next = argv[i + 1];
        if (next && !next.startsWith('-')) {
          flags.set(stripped, next);
          i += 1;
        } else {
          flags.set(stripped, true);
        }
      }
    }
  }

  return { command, flags };
}

function getStringFlag(
  flags: ReadonlyMap<string, string | boolean>,
  name: string,
): string | undefined {
  const val = flags.get(name);
  return typeof val === 'string' ? val : undefined;
}

function getBooleanFlag(
  flags: ReadonlyMap<string, string | boolean>,
  name: string,
): boolean {
  return flags.get(name) === true;
}

function printHelp(): void {
  const text = `mcp-eval-gate v${VERSION}
Deterministic action gates, holdout evals, and model-swap benchmarks for MCP servers.

Usage:
  mcp-eval-gate run --suite <path> [options]
  mcp-eval-gate compare --suite <path> --models <baseline,candidate> [options]
  mcp-eval-gate regrade --traces <dir-or-jsonl> --suite <path> [options]
  mcp-eval-gate inspect [--suite <path> | --upstream <url>] [options]
  mcp-eval-gate login --upstream <url> [--token-file <path>] [options]

Commands:
  run       Run a holdout eval suite against a stdio or Streamable HTTP MCP server.
            Exits non-zero if thresholds fail or baseline regressions occur.
  compare   Run two models against the exact same MCP server and suite,
            printing a side-by-side diff table and regressions caught.
  regrade   Re-evaluate saved traces.jsonl offline against updated graders or thresholds
            with zero LLM or MCP calls.
  inspect   Connect to a stdio or Streamable HTTP MCP server and audit tool list
            context-window token overhead per tool.
  login     Authenticate against a remote OAuth 2.1 MCP server using PKCE S256
            + Dynamic Client Registration via browser loopback callback.

Options:
  --suite <path>            Path to eval suite module (.ts or .js)
  --traces <path>           Directory or traces.jsonl file for "regrade"
  --model <name>            Model ID or local subscription CLI ("claude", "codex", "agy",
                            or "<cli>:<model>", e.g. "claude:sonnet", "codex:o4-mini")
  --models <m1,m2>          Comma-separated baseline,candidate models or CLIs for "compare"
                            (e.g. "claude,codex" or "claude,agy"; default in --mock:
                            claude-sonnet-4-eu,small-open-model-v1)
  --mock                    Use deterministic replay trajectories against the real MCP server
  --timeout <sec>           Per-trial timeout in seconds for local CLI agents (default: 180)
  --upstream <url>          Override target MCP server with a Streamable HTTP URL
  --token-file <path>       JSON file with access_token/token (or raw bearer token) for HTTP MCP
  --allow-remote            Permit non-loopback HTTP MCP URLs (disabled by default for safety)
  --split <dev|heldout|all> Filter scenarios by split (default: all)
  --trials <n>              Trials per scenario for pass^k reliability (default: 1)
  --baseline <path>         Path to previous summary.json for regression diffing
  --out <dir>               Write summary.json, traces.jsonl, and report.html to directory
  --html <path>             Write self-contained interactive HTML report to file
  --markdown                Output GitHub PR Markdown table instead of ANSI terminal table
  --no-open                 Print the OAuth login URL instead of launching the browser
  --fail-on-regression      Exit non-zero in "compare" if regressions or threshold failures occur
  -h, --help                Show help
  -v, --version             Show version
`;
  process.stdout.write(text);
}

function isEvalSuite(value: unknown): value is EvalSuite {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<EvalSuite>;
  return (
    typeof candidate.name === 'string' &&
    typeof candidate.server === 'object' &&
    candidate.server !== null &&
    Array.isArray(candidate.scenarios)
  );
}

async function loadSuite(suitePath: string): Promise<EvalSuite> {
  const absPath = resolve(process.cwd(), suitePath);
  const mod = (await import(pathToFileURL(absPath).href)) as Record<
    string,
    unknown
  >;
  const candidate = mod.default ?? mod.suite ?? mod.evalSuite;
  if (!isEvalSuite(candidate)) {
    throw new Error(
      `Suite module "${suitePath}" must export an EvalSuite as default, "suite", or "evalSuite".`,
    );
  }
  return candidate;
}

function parseSplit(raw: string | undefined): Split | 'all' {
  if (!raw || raw === 'all') return 'all';
  if (raw === 'dev' || raw === 'heldout') return raw;
  throw new Error(
    `Invalid --split "${raw}". Expected "dev", "heldout", or "all".`,
  );
}

function parseTrials(raw: string | undefined): number {
  if (!raw) return 1;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) {
    throw new Error(`Invalid --trials "${raw}". Expected a positive integer.`);
  }
  return n;
}

function extractServerOverride(
  flags: ReadonlyMap<string, string | boolean>,
): ServerOverrideOptions | undefined {
  const upstreamUrl = getStringFlag(flags, 'upstream');
  const tokenFile = getStringFlag(flags, 'token-file');
  const allowRemote = getBooleanFlag(flags, 'allow-remote');
  if (!upstreamUrl && !tokenFile && !allowRemote) {
    return undefined;
  }
  return {
    ...(upstreamUrl ? { upstreamUrl } : {}),
    ...(tokenFile ? { tokenFile } : {}),
    ...(allowRemote ? { allowRemote: true } : {}),
  };
}

export async function runCli(argv: readonly string[]): Promise<number> {
  const { command, flags } = parseArgs(argv);

  if (getBooleanFlag(flags, 'version')) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }

  if (getBooleanFlag(flags, 'help') || !command) {
    printHelp();
    return 0;
  }

  const serverOverride = extractServerOverride(flags);

  if (command === 'login') {
    const upstreamUrl = getStringFlag(flags, 'upstream');
    if (!upstreamUrl) {
      process.stderr.write('Error: "login" requires --upstream <url>.\n');
      return 2;
    }
    const tokenFile = getStringFlag(flags, 'token-file');
    const noOpen = getBooleanFlag(flags, 'no-open');
    const timeoutRaw = getStringFlag(flags, 'timeout');
    const timeoutSeconds = timeoutRaw ? parseTrials(timeoutRaw) : 180;

    const result = await loginOAuthMcp({
      upstreamUrl,
      ...(tokenFile ? { tokenFile } : {}),
      openBrowser: !noOpen,
      timeoutSeconds,
      onAuthorizeUrl: (url) => {
        process.stdout.write(
          `Opening browser for MCP OAuth consent...\nIf it does not open automatically, visit:\n${url}\n`,
        );
      },
    });
    process.stdout.write(
      `Saved OAuth token (mode 0600) to ${result.tokenFile}\nResource: ${result.resource}\n`,
    );
    return 0;
  }

  if (command === 'inspect') {
    const suitePath = getStringFlag(flags, 'suite');
    const upstreamUrl = getStringFlag(flags, 'upstream');
    if (!suitePath && !upstreamUrl) {
      process.stderr.write(
        'Error: "inspect" requires either --suite <path> or --upstream <url>.\n',
      );
      return 2;
    }

    const serverConfig = suitePath
      ? (await loadSuite(suitePath)).server
      : {
          transport: 'http' as const,
          url: upstreamUrl!,
        };

    const info = await inspectServer(serverConfig, serverOverride);
    process.stdout.write(`${formatInspectReport(info)}\n`);
    return 0;
  }

  const suitePath = getStringFlag(flags, 'suite');
  if (!suitePath) {
    process.stderr.write('Error: --suite <path> is required.\n');
    return 2;
  }

  const suite = await loadSuite(suitePath);
  const mock = getBooleanFlag(flags, 'mock');
  const markdown = getBooleanFlag(flags, 'markdown');
  const split = parseSplit(getStringFlag(flags, 'split'));
  const trials = parseTrials(getStringFlag(flags, 'trials'));
  const timeoutRaw = getStringFlag(flags, 'timeout');
  const cliTimeoutSeconds = timeoutRaw
    ? parseTrials(timeoutRaw)
    : undefined;
  const outDir = getStringFlag(flags, 'out');
  const htmlPath = getStringFlag(flags, 'html');

  if (command === 'regrade') {
    const tracesPath = getStringFlag(flags, 'traces');
    if (!tracesPath) {
      process.stderr.write('Error: --traces <dir-or-jsonl> is required for regrade.\n');
      return 2;
    }

    const baselinePath = getStringFlag(flags, 'baseline');
    let baselineSummary: ModelRunSummary | undefined;
    if (baselinePath) {
      const raw = await readFile(resolve(process.cwd(), baselinePath), 'utf8');
      baselineSummary = JSON.parse(raw) as ModelRunSummary;
    }

    const summary = await regradeTraces({
      tracesPath,
      suite,
      split,
    });

    if (outDir) {
      await writeRunArtifacts(outDir, summary, {
        ...(baselineSummary ? { baseline: baselineSummary } : {}),
      });
    }
    if (htmlPath) {
      await mkdir(dirname(resolve(process.cwd(), htmlPath)), {
        recursive: true,
      });
      await writeFile(
        resolve(process.cwd(), htmlPath),
        renderRunHtmlReport(summary, {
          ...(baselineSummary ? { baseline: baselineSummary } : {}),
        }),
        'utf8',
      );
    }

    const output = markdown
      ? formatRunMarkdown(summary)
      : formatRunReport(summary, {
          ...(baselineSummary ? { baseline: baselineSummary } : {}),
        });
    process.stdout.write(`${output}\n`);

    const hasBaselineRegressions = baselineSummary
      ? diffModelRuns(baselineSummary, summary).regressions.length > 0
      : false;
    return summary.thresholds.passed && !hasBaselineRegressions ? 0 : 1;
  }

  if (command === 'run') {
    const model = getStringFlag(flags, 'model') ?? 'claude-sonnet-4-eu';
    const baselinePath = getStringFlag(flags, 'baseline');
    let baselineSummary: ModelRunSummary | undefined;
    if (baselinePath) {
      const raw = await readFile(resolve(process.cwd(), baselinePath), 'utf8');
      baselineSummary = JSON.parse(raw) as ModelRunSummary;
    }

    const summary = await runSuite({
      suite,
      model,
      mock,
      split,
      trials,
      ...(cliTimeoutSeconds !== undefined ? { cliTimeoutSeconds } : {}),
      ...(outDir ? { outDir } : {}),
      ...(htmlPath ? { htmlPath } : {}),
      ...(serverOverride ? { serverOverride } : {}),
    });

    const output = markdown
      ? formatRunMarkdown(summary)
      : formatRunReport(summary, {
          ...(baselineSummary ? { baseline: baselineSummary } : {}),
        });
    process.stdout.write(`${output}\n`);

    const hasBaselineRegressions = baselineSummary
      ? diffModelRuns(baselineSummary, summary).regressions.length > 0
      : false;

    return summary.thresholds.passed && !hasBaselineRegressions ? 0 : 1;
  }

  if (command === 'compare') {
    const modelsRaw =
      getStringFlag(flags, 'models') ??
      (mock ? 'claude-sonnet-4-eu,small-open-model-v1' : undefined);
    if (!modelsRaw) {
      process.stderr.write(
        'Error: --models <baseline,candidate> is required for compare.\n',
      );
      return 2;
    }
    const parts = modelsRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const baselineModel = parts[0];
    const candidateModel = parts[1];
    if (!baselineModel || !candidateModel || parts.length !== 2) {
      process.stderr.write(
        'Error: --models must specify exactly two comma-separated model names.\n',
      );
      return 2;
    }

    const report = await compareModels({
      suite,
      baselineModel,
      candidateModel,
      mock,
      split,
      trials,
      ...(cliTimeoutSeconds !== undefined ? { cliTimeoutSeconds } : {}),
      ...(outDir ? { outDir } : {}),
      ...(htmlPath ? { htmlPath } : {}),
      ...(serverOverride ? { serverOverride } : {}),
    });

    const output = markdown
      ? formatComparisonMarkdown(report)
      : formatComparisonReport(report);
    process.stdout.write(`${output}\n`);

    const failOnRegression = getBooleanFlag(flags, 'fail-on-regression');
    if (
      failOnRegression &&
      (report.regressions.length > 0 || !report.candidate.thresholds.passed)
    ) {
      return 1;
    }
    return 0;
  }

  process.stderr.write(`Error: Unknown command "${command}".\n`);
  printHelp();
  return 2;
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith('cli.ts') ||
    process.argv[1].endsWith('cli.js') ||
    process.argv[1].endsWith('mcp-eval-gate'));

if (isDirectExecution) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Error: ${message}\n`);
      process.exitCode = 1;
    });
}
