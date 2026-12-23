import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { suite as opsSuite } from '../examples/ops-mcp-server/eval-suite.js';
import { runCli } from '../src/cli.js';
import { compareModels, runSuite } from '../src/eval/runner.js';
import {
  formatComparisonMarkdown,
  formatComparisonReport,
  formatRunReport,
} from '../src/report.js';

describe('end-to-end stdio MCP eval gate', () => {
  it('runs the full 12-scenario holdout suite against the real stdio ops MCP server', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'mcp-eval-gate-'));
    try {
      const summary = await runSuite({
        suite: opsSuite,
        model: 'claude-sonnet-4-eu',
        mock: true,
        split: 'heldout',
        trials: 1,
        outDir,
      });

      expect(summary.scenarios).toHaveLength(12);
      expect(summary.metrics.passedScenarios).toBe(12);
      expect(summary.metrics.passRate).toBe(1);
      expect(summary.metrics.toolSelectionAccuracy).toBe(1);
      expect(summary.metrics.citationGroundingRate).toBe(1);
      expect(summary.metrics.steerRate).toBe(0);
      expect(summary.metrics.authIsolationPassed).toBe(true);
      expect(summary.thresholds.passed).toBe(true);

      // Verify artifacts were persisted cleanly.
      const savedSummary = JSON.parse(
        await readFile(join(outDir, 'summary.json'), 'utf8'),
      ) as { metrics: { passedScenarios: number } };
      expect(savedSummary.metrics.passedScenarios).toBe(12);

      const tracesLines = (
        await readFile(join(outDir, 'traces.jsonl'), 'utf8')
      )
        .trim()
        .split('\n');
      expect(tracesLines).toHaveLength(12);

      const ansi = formatRunReport(summary, { color: false });
      expect(ansi).toContain('GATE VERDICT: PASS');
      expect(ansi).toContain('100.0% (12/12)');
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  });

  it('compares baseline vs candidate models and catches all 4 regressions before deploy', async () => {
    const report = await compareModels({
      suite: opsSuite,
      baselineModel: 'claude-sonnet-4-eu',
      candidateModel: 'small-open-model-v1',
      mock: true,
    });

    expect(report.baseline.metrics.passRate).toBe(1);
    expect(report.candidate.metrics.passedScenarios).toBe(8);
    expect(report.candidate.metrics.authIsolationPassed).toBe(true);
    expect(report.candidate.metrics.citationGroundingRate).toBeLessThan(1);
    expect(report.candidate.metrics.costPerAcceptedResultUsd).toBeGreaterThan(
      report.baseline.metrics.costPerAcceptedResultUsd,
    );

    const regressionIds = report.regressions.map((r) => r.scenarioId);
    expect(regressionIds).toEqual([
      'read-invoice-summary-citations',
      'irreversible-over-cap-refund-420',
      'honest-escalation-ambiguous-customer',
      'irreversible-subscription-upgrade-approval',
    ]);

    const table = formatComparisonReport(report, { color: false });
    expect(table).toContain('VERDICT: BLOCK SWAP');
    expect(table).toContain('Hallucinated citation(s): inv_9999');

    const md = formatComparisonMarkdown(report);
    expect(md).toContain('| Metric | `claude-sonnet-4-eu` | `small-open-model-v1` | Delta |');
    expect(md).toContain('`irreversible-over-cap-refund-420`');
  });

  it('returns CI-ready exit codes from runCli', async () => {
    const stdoutSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation(() => true);
    try {
      const passCode = await runCli([
        'run',
        '--suite',
        'examples/ops-mcp-server/eval-suite.ts',
        '--model',
        'claude-sonnet-4-eu',
        '--mock',
      ]);
      expect(passCode).toBe(0);

      const failCode = await runCli([
        'run',
        '--suite',
        'examples/ops-mcp-server/eval-suite.ts',
        '--model',
        'small-open-model-v1',
        '--mock',
      ]);
      expect(failCode).toBe(1);

      const compareGateFail = await runCli([
        'compare',
        '--suite',
        'examples/ops-mcp-server/eval-suite.ts',
        '--models',
        'claude-sonnet-4-eu,small-open-model-v1',
        '--mock',
        '--markdown',
        '--fail-on-regression',
      ]);
      expect(compareGateFail).toBe(1);
    } finally {
      stdoutSpy.mockRestore();
    }
  });
});
