import { spawn } from 'node:child_process';

interface CheckStep {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
}

const STEPS: readonly CheckStep[] = [
  {
    name: 'typecheck',
    command: 'npm',
    args: ['run', 'typecheck'],
  },
  {
    name: 'test',
    command: 'npm',
    args: ['test'],
  },
  {
    name: 'build',
    command: 'npm',
    args: ['run', 'build'],
  },
  {
    name: 'eval-gate (mock stdio MCP)',
    command: 'npx',
    args: [
      'tsx',
      'src/cli.ts',
      'run',
      '--suite',
      'examples/ops-mcp-server/eval-suite.ts',
      '--model',
      'claude-sonnet-4-eu',
      '--mock',
      '--out',
      '.eval-out/check',
    ],
  },
];

function runSilent(step: CheckStep): Promise<{
  readonly ok: boolean;
  readonly durationSec: string;
  readonly output: string;
}> {
  return new Promise((resolvePromise) => {
    const startNs = process.hrtime.bigint();
    const child = spawn(step.command, [...step.args], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk));

    child.on('close', (code) => {
      const elapsedSec =
        Number(process.hrtime.bigint() - startNs) / 1_000_000_000;
      resolvePromise({
        ok: code === 0,
        durationSec: elapsedSec.toFixed(2),
        output: Buffer.concat(chunks).toString('utf8'),
      });
    });

    child.on('error', (err) => {
      const elapsedSec =
        Number(process.hrtime.bigint() - startNs) / 1_000_000_000;
      resolvePromise({
        ok: false,
        durationSec: elapsedSec.toFixed(2),
        output: err.message,
      });
    });
  });
}

async function main(): Promise<number> {
  for (const step of STEPS) {
    const result = await runSilent(step);
    if (result.ok) {
      process.stdout.write(`[PASS] ${step.name} (${result.durationSec}s)\n`);
    } else {
      process.stderr.write(`[FAIL] ${step.name} (${result.durationSec}s)\n`);
      process.stderr.write(`${result.output.trim()}\n`);
      return 1;
    }
  }
  process.stdout.write(
    'All checks passed. Artifacts written to .eval-out/check/{summary.json,traces.jsonl,report.html}\n',
  );
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[FAIL] check runner crashed: ${msg}\n`);
    process.exitCode = 1;
  });
