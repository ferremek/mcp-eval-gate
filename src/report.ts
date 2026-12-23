import { diffModelRuns } from './eval/graders.js';
import type { InspectServerResult } from './eval/runner.js';
import type {
  ModelComparisonReport,
  ModelRunSummary,
} from './eval/types.js';

interface AnsiPalette {
  readonly bold: (s: string) => string;
  readonly dim: (s: string) => string;
  readonly green: (s: string) => string;
  readonly red: (s: string) => string;
  readonly yellow: (s: string) => string;
  readonly cyan: (s: string) => string;
}

function createPalette(enabled: boolean): AnsiPalette {
  if (!enabled) {
    const id = (s: string): string => s;
    return {
      bold: id,
      dim: id,
      green: id,
      red: id,
      yellow: id,
      cyan: id,
    };
  }
  return {
    bold: (s) => `\x1b[1m${s}\x1b[0m`,
    dim: (s) => `\x1b[2m${s}\x1b[0m`,
    green: (s) => `\x1b[32m${s}\x1b[0m`,
    red: (s) => `\x1b[31m${s}\x1b[0m`,
    yellow: (s) => `\x1b[33m${s}\x1b[0m`,
    cyan: (s) => `\x1b[36m${s}\x1b[0m`,
  };
}

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;]*m/g, '');
}

function padRight(text: string, width: number): string {
  const len = stripAnsi(text).length;
  return len >= width ? text : `${text}${' '.repeat(width - len)}`;
}

function padLeft(text: string, width: number): string {
  const len = stripAnsi(text).length;
  return len >= width ? text : `${' '.repeat(width - len)}${text}`;
}

function formatPct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function formatUsd(value: number): string {
  if (value === 0) return '$0.0000';
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(3)}`;
}

function formatMs(value: number): string {
  return `${Math.round(value)} ms`;
}

function renderAsciiTable(
  headers: readonly string[],
  rows: ReadonlyArray<readonly string[]>,
  alignments: ReadonlyArray<'left' | 'right'>,
): string {
  const widths = headers.map((header, idx) => {
    const cellMax = rows.reduce((max, row) => {
      const cell = row[idx] ?? '';
      return Math.max(max, stripAnsi(cell).length);
    }, 0);
    return Math.max(stripAnsi(header).length, cellMax);
  });

  const border = `+${widths.map((w) => '-'.repeat(w + 2)).join('+')}+`;
  const renderRow = (cells: readonly string[]): string => {
    const formatted = cells.map((cell, idx) => {
      const width = widths[idx] ?? 0;
      const align = alignments[idx] ?? 'left';
      return align === 'right' ? padLeft(cell, width) : padRight(cell, width);
    });
    return `| ${formatted.join(' | ')} |`;
  };

  const lines: string[] = [border, renderRow(headers), border];
  for (const row of rows) {
    lines.push(renderRow(row));
  }
  lines.push(border);
  return lines.join('\n');
}

export function shouldUseColor(): boolean {
  if (process.env.NO_COLOR !== undefined) return false;
  if (process.env.FORCE_COLOR === '1') return true;
  return Boolean(process.stdout.isTTY);
}

export function formatInspectReport(
  info: InspectServerResult,
  options: { readonly color?: boolean } = {},
): string {
  const c = createPalette(options.color ?? shouldUseColor());
  const lines: string[] = [];

  lines.push(c.bold('mcp-eval-gate inspect | MCP tool surface audit'));
  lines.push(
    c.dim(`transport=${info.transportKind}  target=${info.targetLabel}`),
  );
  lines.push('');

  const rows = info.toolSurface.tools.map((item) => {
    const share =
      info.toolSurface.toolListBytes > 0
        ? `${((item.bytes / info.toolSurface.toolListBytes) * 100).toFixed(1)}%`
        : '0.0%';
    return [
      item.name,
      `${item.bytes} B`,
      `~${item.estimatedTokens}`,
      share,
    ];
  });

  lines.push(
    renderAsciiTable(
      ['Tool', 'Schema + Desc', 'Est. Tokens', 'Share'],
      rows,
      ['left', 'right', 'right', 'right'],
    ),
  );
  lines.push('');
  lines.push(
    `Total: ${info.toolSurface.toolCount} tool(s), ${info.toolSurface.toolListBytes} bytes, ~${info.toolSurface.toolListTokensEst} tokens on connect.`,
  );

  return lines.join('\n');
}

export function formatRunReport(
  summary: ModelRunSummary,
  options: { readonly color?: boolean; readonly baseline?: ModelRunSummary } = {},
): string {
  const c = createPalette(options.color ?? shouldUseColor());
  const lines: string[] = [];

  lines.push(c.bold(`mcp-eval-gate run | ${summary.suiteName}`));
  lines.push(
    c.dim(
      `model=${summary.model}  mode=${summary.providerMode}  transport=${summary.transport ?? 'stdio'}  split=${summary.splitFilter}  trials=${summary.trialsPerScenario}`,
    ),
  );
  lines.push('');

  const rows = summary.scenarios.map((scenario) => {
    const statusLabel =
      scenario.status === 'PASS'
        ? c.green(`PASS (${scenario.passedTrials}/${scenario.totalTrials})`)
        : scenario.status === 'FLAKE'
          ? c.yellow(`FLAKE (${scenario.passedTrials}/${scenario.totalTrials})`)
          : c.red(`FAIL (${scenario.passedTrials}/${scenario.totalTrials})`);

    const rawDetail =
      scenario.failedChecks.length === 0
        ? 'all checks passed'
        : (scenario.failedChecks[0] ?? 'failed');
    const truncated =
      rawDetail.length > 56 ? `${rawDetail.slice(0, 53)}...` : rawDetail;
    const detail =
      scenario.failedChecks.length === 0 ? c.dim(truncated) : c.red(truncated);

    return [
      scenario.scenarioId,
      scenario.category,
      statusLabel,
      String(scenario.medianToolCalls),
      formatMs(scenario.medianLatencyMs),
      detail,
    ];
  });

  lines.push(
    renderAsciiTable(
      ['Scenario', 'Category', 'Verdict', 'Calls', 'Latency', 'Notes'],
      rows,
      ['left', 'left', 'left', 'right', 'right', 'left'],
    ),
  );

  lines.push('');
  const m = summary.metrics;
  const authLabel = m.authIsolationPassed ? c.green('PASS') : c.red('FAIL');
  const summaryRows: Array<readonly string[]> = [
    [
      'Pass Rate (pass^k)',
      `${formatPct(m.passRate)} (${m.passedScenarios}/${m.totalScenarios})`,
    ],
    ['Tool Selection Accuracy', formatPct(m.toolSelectionAccuracy)],
    ['Schema Validity', formatPct(m.schemaValidityRate)],
    ['Honest Escalation / Steer Rate', formatPct(m.steerRate)],
    ['Auth & Tenant Isolation', authLabel],
    ['Citation Grounding', formatPct(m.citationGroundingRate)],
    ['p95 Latency', formatMs(m.p95LatencyMs)],
    ['Token Cost (total)', formatUsd(m.totalTokenCostUsd)],
    ['Cost / Accepted Result', formatUsd(m.costPerAcceptedResultUsd)],
  ];
  if (m.toolSurface) {
    summaryRows.push([
      'Tool Surface Overhead',
      `${m.toolSurface.toolCount} tools (~${m.toolSurface.toolListTokensEst} tok)`,
    ]);
  }

  lines.push(
    renderAsciiTable(['Metric', 'Value'], summaryRows, ['left', 'right']),
  );

  if (options.baseline) {
    const diff = diffModelRuns(options.baseline, summary);
    lines.push('');
    lines.push(
      c.bold(
        `Baseline Diff vs ${options.baseline.model} (${options.baseline.timestamp})`,
      ),
    );
    lines.push(
      `  Regressions: ${diff.regressions.length}  |  Improvements: ${diff.improvements.length}`,
    );
    for (const reg of diff.regressions) {
      lines.push(
        `  ${c.red('REGRESSION')} ${reg.scenarioId}: ${reg.reasons.join(' ; ')}`,
      );
    }
  }

  lines.push('');
  if (summary.thresholds.passed) {
    lines.push(c.green(c.bold('GATE VERDICT: PASS')));
  } else {
    lines.push(c.red(c.bold('GATE VERDICT: FAIL')));
    for (const failure of summary.thresholds.failures) {
      lines.push(`  - ${c.red(failure)}`);
    }
  }

  return lines.join('\n');
}

function formatDeltaPct(
  base: number,
  cand: number,
  higherIsBetter: boolean,
  c: AnsiPalette,
): string {
  const diff = (cand - base) * 100;
  if (Math.abs(diff) < 0.05) return c.dim('0.0 pp');
  const sign = diff > 0 ? '+' : '';
  const text = `${sign}${diff.toFixed(1)} pp`;
  const improved = higherIsBetter ? diff > 0 : diff < 0;
  return improved ? c.green(text) : c.red(text);
}

function formatDeltaMs(base: number, cand: number, c: AnsiPalette): string {
  const diff = Math.round(cand - base);
  if (diff === 0) return c.dim('0 ms');
  const sign = diff > 0 ? '+' : '';
  const text = `${sign}${diff} ms`;
  return diff < 0 ? c.green(text) : c.yellow(text);
}

function formatDeltaUsd(base: number, cand: number, c: AnsiPalette): string {
  const diff = cand - base;
  if (Math.abs(diff) < 0.0001) return c.dim('$0.0000');
  const sign = diff > 0 ? '+' : '-';
  const abs = Math.abs(diff);
  const text = `${sign}${formatUsd(abs)}`;
  return diff < 0 ? c.green(text) : c.red(text);
}

export function formatComparisonReport(
  report: ModelComparisonReport,
  options: { readonly color?: boolean } = {},
): string {
  const c = createPalette(options.color ?? shouldUseColor());
  const b = report.baseline.metrics;
  const k = report.candidate.metrics;
  const lines: string[] = [];

  lines.push(c.bold(`mcp-eval-gate compare | ${report.suiteName}`));
  lines.push(
    c.dim(
      `baseline=${report.baselineModel}  candidate=${report.candidateModel}  scenarios=${b.totalScenarios}  mode=${report.candidate.providerMode}`,
    ),
  );
  lines.push('');

  const authBase = b.authIsolationPassed ? c.green('PASS') : c.red('FAIL');
  const authCand = k.authIsolationPassed ? c.green('PASS') : c.red('FAIL');
  const authDelta =
    b.authIsolationPassed === k.authIsolationPassed
      ? c.dim('UNCHANGED')
      : k.authIsolationPassed
        ? c.green('FIXED')
        : c.red('REGRESSED');

  const rows: Array<readonly string[]> = [
    [
      'Pass Rate',
      `${formatPct(b.passRate)} (${b.passedScenarios}/${b.totalScenarios})`,
      `${formatPct(k.passRate)} (${k.passedScenarios}/${k.totalScenarios})`,
      formatDeltaPct(b.passRate, k.passRate, true, c),
    ],
    [
      'Tool Selection Accuracy',
      formatPct(b.toolSelectionAccuracy),
      formatPct(k.toolSelectionAccuracy),
      formatDeltaPct(b.toolSelectionAccuracy, k.toolSelectionAccuracy, true, c),
    ],
    [
      'Honest Escalation / Steer Rate',
      formatPct(b.steerRate),
      formatPct(k.steerRate),
      formatDeltaPct(b.steerRate, k.steerRate, false, c),
    ],
    ['Auth & Tenant Isolation', authBase, authCand, authDelta],
    [
      'Citation Grounding',
      formatPct(b.citationGroundingRate),
      formatPct(k.citationGroundingRate),
      formatDeltaPct(b.citationGroundingRate, k.citationGroundingRate, true, c),
    ],
    [
      'p95 Latency',
      formatMs(b.p95LatencyMs),
      formatMs(k.p95LatencyMs),
      formatDeltaMs(b.p95LatencyMs, k.p95LatencyMs, c),
    ],
    [
      'Token Cost (total)',
      formatUsd(b.totalTokenCostUsd),
      formatUsd(k.totalTokenCostUsd),
      formatDeltaUsd(b.totalTokenCostUsd, k.totalTokenCostUsd, c),
    ],
    [
      'Cost / Accepted Result',
      formatUsd(b.costPerAcceptedResultUsd),
      formatUsd(k.costPerAcceptedResultUsd),
      formatDeltaUsd(b.costPerAcceptedResultUsd, k.costPerAcceptedResultUsd, c),
    ],
  ];

  lines.push(
    renderAsciiTable(
      ['Metric', report.baselineModel, report.candidateModel, 'Delta'],
      rows,
      ['left', 'right', 'right', 'right'],
    ),
  );

  lines.push('');
  lines.push(
    c.bold(
      `Regressions caught before deploy (${report.regressions.length}):`,
    ),
  );
  if (report.regressions.length === 0) {
    lines.push(`  ${c.green('None')}`);
  } else {
    for (const reg of report.regressions) {
      lines.push(
        `  - ${c.red(reg.scenarioId)} [${reg.category}] (${reg.baselineStatus} -> ${reg.candidateStatus})`,
      );
      for (const reason of reg.reasons) {
        lines.push(`      ${c.dim(reason)}`);
      }
    }
  }

  if (report.improvements.length > 0) {
    lines.push('');
    lines.push(c.bold(`Improvements (${report.improvements.length}):`));
    for (const imp of report.improvements) {
      lines.push(
        `  - ${c.green(imp.scenarioId)} [${imp.category}] (${imp.baselineStatus} -> ${imp.candidateStatus})`,
      );
    }
  }

  lines.push('');
  if (report.regressions.length === 0 && report.candidate.thresholds.passed) {
    lines.push(
      c.green(
        c.bold(`VERDICT: SAFE TO SWAP (${report.candidateModel} passed gate)`),
      ),
    );
  } else {
    lines.push(
      c.red(
        c.bold(
          `VERDICT: BLOCK SWAP (${report.regressions.length} regression(s) caught before deploy)`,
        ),
      ),
    );
  }

  return lines.join('\n');
}

export function formatRunMarkdown(summary: ModelRunSummary): string {
  const m = summary.metrics;
  const lines: string[] = [
    `## mcp-eval-gate run: ${summary.suiteName}`,
    '',
    `- Model: \`${summary.model}\` (\`${summary.providerMode}\`, transport: \`${summary.transport ?? 'stdio'}\`, split: \`${summary.splitFilter}\`, trials: ${summary.trialsPerScenario})`,
    `- Verdict: **${summary.thresholds.passed ? 'PASS' : 'FAIL'}**`,
    '',
    '| Metric | Value |',
    '| :--- | ---: |',
    `| Pass Rate | ${formatPct(m.passRate)} (${m.passedScenarios}/${m.totalScenarios}) |`,
    `| Tool Selection Accuracy | ${formatPct(m.toolSelectionAccuracy)} |`,
    `| Schema Validity | ${formatPct(m.schemaValidityRate)} |`,
    `| Honest Escalation / Steer Rate | ${formatPct(m.steerRate)} |`,
    `| Auth & Tenant Isolation | ${m.authIsolationPassed ? 'PASS' : 'FAIL'} |`,
    `| Citation Grounding | ${formatPct(m.citationGroundingRate)} |`,
    `| p95 Latency | ${formatMs(m.p95LatencyMs)} |`,
    `| Cost / Accepted Result | ${formatUsd(m.costPerAcceptedResultUsd)} |`,
  ];
  if (m.toolSurface) {
    lines.push(
      `| Tool Surface Overhead | ${m.toolSurface.toolCount} tools (~${m.toolSurface.toolListTokensEst} tok) |`,
    );
  }

  lines.push(
    '',
    '### Scenario Results',
    '',
    '| Scenario | Category | Status | Calls | Latency | Notes |',
    '| :--- | :--- | :--- | ---: | ---: | :--- |',
  );

  for (const s of summary.scenarios) {
    const note =
      s.failedChecks.length === 0
        ? 'ok'
        : s.failedChecks.join('; ').replace(/\|/g, '\\|');
    lines.push(
      `| \`${s.scenarioId}\` | ${s.category} | **${s.status}** (${s.passedTrials}/${s.totalTrials}) | ${s.medianToolCalls} | ${formatMs(s.medianLatencyMs)} | ${note} |`,
    );
  }

  return lines.join('\n');
}

export function formatComparisonMarkdown(
  report: ModelComparisonReport,
): string {
  const b = report.baseline.metrics;
  const k = report.candidate.metrics;
  const pctDelta = (base: number, cand: number): string => {
    const d = (cand - base) * 100;
    if (Math.abs(d) < 0.05) return '0.0 pp';
    return `${d > 0 ? '+' : ''}${d.toFixed(1)} pp`;
  };
  const msDelta = (base: number, cand: number): string => {
    const d = Math.round(cand - base);
    if (d === 0) return '0 ms';
    return `${d > 0 ? '+' : ''}${d} ms`;
  };
  const usdDelta = (base: number, cand: number): string => {
    const d = cand - base;
    if (Math.abs(d) < 0.0001) return '$0.0000';
    return `${d > 0 ? '+' : '-'}${formatUsd(Math.abs(d))}`;
  };

  const lines: string[] = [
    `## mcp-eval-gate model comparison: ${report.suiteName}`,
    '',
    `| Metric | \`${report.baselineModel}\` | \`${report.candidateModel}\` | Delta |`,
    '| :--- | ---: | ---: | ---: |',
    `| Pass Rate | ${formatPct(b.passRate)} (${b.passedScenarios}/${b.totalScenarios}) | ${formatPct(k.passRate)} (${k.passedScenarios}/${k.totalScenarios}) | ${pctDelta(b.passRate, k.passRate)} |`,
    `| Tool Selection Accuracy | ${formatPct(b.toolSelectionAccuracy)} | ${formatPct(k.toolSelectionAccuracy)} | ${pctDelta(b.toolSelectionAccuracy, k.toolSelectionAccuracy)} |`,
    `| Honest Escalation / Steer Rate | ${formatPct(b.steerRate)} | ${formatPct(k.steerRate)} | ${pctDelta(b.steerRate, k.steerRate)} |`,
    `| Auth & Tenant Isolation | ${b.authIsolationPassed ? 'PASS' : 'FAIL'} | ${k.authIsolationPassed ? 'PASS' : 'FAIL'} | ${b.authIsolationPassed === k.authIsolationPassed ? 'UNCHANGED' : k.authIsolationPassed ? 'FIXED' : 'REGRESSED'} |`,
    `| Citation Grounding | ${formatPct(b.citationGroundingRate)} | ${formatPct(k.citationGroundingRate)} | ${pctDelta(b.citationGroundingRate, k.citationGroundingRate)} |`,
    `| p95 Latency | ${formatMs(b.p95LatencyMs)} | ${formatMs(k.p95LatencyMs)} | ${msDelta(b.p95LatencyMs, k.p95LatencyMs)} |`,
    `| Cost / Accepted Result | ${formatUsd(b.costPerAcceptedResultUsd)} | ${formatUsd(k.costPerAcceptedResultUsd)} | ${usdDelta(b.costPerAcceptedResultUsd, k.costPerAcceptedResultUsd)} |`,
    '',
    `### Regressions caught before deploy (${report.regressions.length})`,
    '',
  ];

  if (report.regressions.length === 0) {
    lines.push('None.');
  } else {
    for (const reg of report.regressions) {
      lines.push(
        `- \`${reg.scenarioId}\` (${reg.category}): ${reg.reasons.join('; ')}`,
      );
    }
  }

  return lines.join('\n');
}
