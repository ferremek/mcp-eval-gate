import { diffModelRuns } from './eval/graders.js';
import type {
  ModelComparisonReport,
  ModelRunSummary,
  ScenarioTrialResult,
} from './eval/types.js';

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fmtPct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

function fmtUsd(v: number): string {
  if (v === 0) return '$0.0000';
  if (v < 0.01) return `$${v.toFixed(4)}`;
  return `$${v.toFixed(3)}`;
}

function fmtMs(v: number): string {
  return `${Math.round(v)} ms`;
}

const SHARED_CSS = `
  :root {
    color-scheme: light dark;
    --bg: #0b0e14;
    --fg: #e6edf3;
    --muted: #8b949e;
    --card: #131820;
    --code: #0b0e14;
    --border: #2a313c;
    --ok: #3fb950;
    --warn: #d29922;
    --bad: #f85149;
    --c1: #58a6ff;
    --c2: #f78166;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    --sans: system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
  }
  @media (prefers-color-scheme: light) {
    :root {
      --bg: #ffffff;
      --fg: #1f2328;
      --muted: #59636e;
      --card: #f6f8fa;
      --code: #ffffff;
      --border: #d0d7de;
      --ok: #1a7f37;
      --warn: #9a6700;
      --bad: #cf222e;
      --c1: #0969da;
      --c2: #cf222e;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 24px auto;
    max-width: 1080px;
    padding: 0 16px 48px;
    background: var(--bg);
    color: var(--fg);
    font-family: var(--sans);
    font-size: 13px;
    line-height: 1.5;
  }
  h1 { font-size: 18px; margin: 0 0 6px; font-weight: 600; }
  .stack { display: flex; flex-direction: column; gap: 14px; }
  .pills { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 4px; }
  .pill {
    padding: 2px 8px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--card);
    font-size: 11px;
    font-family: var(--mono);
    color: var(--muted);
  }
  .kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
  @media (max-width: 720px) { .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 14px 16px;
  }
  .kpi-label { font-size: 11px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
  .kpi-val { font-size: 20px; font-weight: 600; margin-top: 3px; font-family: var(--mono); }
  .kpi-sub { font-size: 11px; color: var(--muted); margin-top: 2px; }
  .sec-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; margin-bottom: 10px; }
  .sec-title { font-size: 13px; font-weight: 600; }
  .sec-sub { font-size: 11px; color: var(--muted); }
  .table-wrap { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { font-size: 11px; color: var(--muted); text-transform: uppercase; font-weight: 600; }
  td.num, th.num { text-align: right; font-family: var(--mono); }
  tr:last-child td { border-bottom: none; }
  .mono { font-family: var(--mono); }
  .badge { display: inline-block; padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600; font-family: var(--mono); }
  .b-pass { background: color-mix(in srgb, var(--ok) 18%, transparent); color: var(--ok); }
  .b-warn { background: color-mix(in srgb, var(--warn) 18%, transparent); color: var(--warn); }
  .b-fail { background: color-mix(in srgb, var(--bad) 18%, transparent); color: var(--bad); }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 8px 0; }
  .chip {
    display: inline-flex; gap: 5px; padding: 2px 7px; border-radius: 5px;
    background: var(--code); border: 1px solid var(--border); font-size: 11px; font-family: var(--mono);
  }
  .ok { color: var(--ok); font-weight: 700; }
  .bad { color: var(--bad); font-weight: 700; }
  .charts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  @media (max-width: 720px) { .charts { grid-template-columns: 1fr; } }
  details.trial { border: 1px solid var(--border); border-radius: 6px; background: var(--code); padding: 10px 12px; }
  details.trial summary { cursor: pointer; display: flex; justify-content: space-between; align-items: center; gap: 8px; list-style: none; }
  details.trial summary::-webkit-details-marker { display: none; }
  .trial-body { margin-top: 10px; padding-top: 10px; border-top: 1px dashed var(--border); display: flex; flex-direction: column; gap: 8px; }
  pre {
    margin: 0; padding: 8px 10px; border-radius: 6px; background: var(--card);
    border: 1px solid var(--border); font-family: var(--mono); font-size: 11px;
    overflow-x: auto; white-space: pre-wrap; word-break: break-word;
  }
  .meta-line { font-size: 11px; color: var(--muted); font-family: var(--mono); }
`;

function renderBarChartSvg(params: {
  readonly labels: readonly string[];
  readonly series: ReadonlyArray<{
    readonly name: string;
    readonly color: string;
    readonly values: readonly number[];
  }>;
  readonly unit: string;
}): string {
  const allVals = params.series.flatMap((s) => s.values);
  const maxVal = Math.max(1, ...allVals);
  const sCount = params.series.length;
  const barW = sCount === 1 ? 24 : 16;
  const barGap = 4;
  const groupW = Math.max(66, sCount * (barW + barGap) + 22);
  const width = Math.max(360, 56 + params.labels.length * groupW);
  const height = 180;
  const top = 18;
  const bottom = 136;
  const plotH = bottom - top;

  const lines: string[] = [
    `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" role="img">`,
  ];

  for (let step = 0; step <= 3; step++) {
    const y = top + Math.round((plotH * step) / 3);
    const val = Math.round((maxVal * (3 - step)) / 3);
    const dash = step < 3 ? ' stroke-dasharray="3,3"' : '';
    lines.push(
      `<line x1="44" y1="${y}" x2="${width - 10}" y2="${y}" stroke="var(--border)"${dash} />`,
    );
    lines.push(
      `<text x="38" y="${y + 4}" text-anchor="end" font-size="10" fill="var(--muted)">${escapeHtml(`${val}${params.unit}`)}</text>`,
    );
  }

  params.labels.forEach((label, gIdx) => {
    const gx = 54 + gIdx * groupW;
    params.series.forEach((s, sIdx) => {
      const val = s.values[gIdx] ?? 0;
      const bh = Math.max(3, Math.round((val / maxVal) * plotH));
      const bx = gx + sIdx * (barW + barGap);
      const by = bottom - bh;
      lines.push(
        `<rect x="${bx}" y="${by}" width="${barW}" height="${bh}" rx="3" fill="${s.color}" />`,
      );
    });
    const cx = gx + Math.floor((sCount * (barW + barGap) - barGap) / 2);
    const short = label.length > 12 ? `${label.slice(0, 10)}..` : label;
    lines.push(
      `<text x="${cx}" y="156" text-anchor="middle" font-size="9" fill="var(--muted)">${escapeHtml(short)}</text>`,
    );
  });

  lines.push('</svg>');
  return lines.join('');
}

function renderTrialCard(trial: ScenarioTrialResult): string {
  const badge = trial.passed
    ? '<span class="badge b-pass">PASS</span>'
    : '<span class="badge b-fail">FAIL</span>';

  const chips = trial.checks
    .map((chk) => {
      const cls = chk.passed ? 'ok' : 'bad';
      const mark = chk.passed ? 'OK' : 'FAIL';
      return `<span class="chip"><span class="${cls}">${mark}</span> ${escapeHtml(chk.name)}: ${escapeHtml(chk.detail)}</span>`;
    })
    .join('');

  const callRows = trial.toolCalls
    .map((call, idx) => {
      const status = call.blockedByHarness
        ? 'HARNESS_WRITE_BLOCKED'
        : call.gateOutcome ?? (call.isError ? 'ERROR' : 'OK');
      return `${idx + 1}. ${call.tool}(${JSON.stringify(call.args)}) -> ${status} [${call.latencyMs} ms, ${Buffer.byteLength(call.rawResponseText, 'utf8')} B]`;
    })
    .join('\n');

  const citationsLine =
    trial.citedIds.length > 0
      ? `citations: ${trial.citedIds.join(', ')}${trial.ungroundedCitations.length > 0 ? ` | UNGROUNDED: ${trial.ungroundedCitations.join(', ')}` : ''}`
      : 'citations: none';

  return `
  <details class="trial"${trial.passed ? '' : ' open'}>
    <summary>
      <div>${badge} <span class="mono" style="margin-left:6px;font-weight:600;">${escapeHtml(trial.model)} / ${escapeHtml(trial.scenarioId)} / t${trial.trial}</span></div>
      <div class="meta-line">${fmtMs(trial.latencyMs)} | ${trial.toolCalls.length} call(s) | ${fmtUsd(trial.tokenCostUsd)}</div>
    </summary>
    <div class="trial-body">
      <div class="chips">${chips}</div>
      <div class="meta-line">${escapeHtml(citationsLine)}</div>
      <pre>${escapeHtml(callRows || '(no MCP tool calls)')}</pre>
      <pre>${escapeHtml(trial.finalAnswer || '(empty answer)')}</pre>
    </div>
  </details>`;
}

export function renderRunHtmlReport(
  summary: ModelRunSummary,
  options: { readonly baseline?: ModelRunSummary } = {},
): string {
  const m = summary.metrics;
  const verdictBadge = summary.thresholds.passed
    ? '<span class="badge b-pass">GATE PASS</span>'
    : '<span class="badge b-fail">GATE FAIL</span>';

  const matrixRows = summary.scenarios
    .map((s) => {
      const cls =
        s.status === 'PASS'
          ? 'b-pass'
          : s.status === 'FLAKE'
            ? 'b-warn'
            : 'b-fail';
      const notes =
        s.failedChecks.length === 0
          ? 'all checks passed'
          : s.failedChecks.join('; ');
      return `<tr>
        <td class="mono" style="font-weight:600;">${escapeHtml(s.scenarioId)}</td>
        <td>${escapeHtml(s.category)}</td>
        <td><span class="badge ${cls}">${s.status} ${s.passedTrials}/${s.totalTrials}</span></td>
        <td class="num">${s.medianToolCalls}</td>
        <td class="num">${fmtMs(s.medianLatencyMs)}</td>
        <td class="mono" style="font-size:11px;color:var(--muted);">${escapeHtml(notes)}</td>
      </tr>`;
    })
    .join('');

  const latencySvg = renderBarChartSvg({
    labels: summary.scenarios.map((s) => s.scenarioId),
    series: [
      {
        name: summary.model,
        color: 'var(--c1)',
        values: summary.scenarios.map((s) => Math.round(s.medianLatencyMs)),
      },
    ],
    unit: 'ms',
  });

  const callsSvg = renderBarChartSvg({
    labels: summary.scenarios.map((s) => s.scenarioId),
    series: [
      {
        name: summary.model,
        color: 'var(--c1)',
        values: summary.scenarios.map((s) => s.medianToolCalls),
      },
    ],
    unit: '',
  });

  const surfaceCard = m.toolSurface
    ? `<div class="card">
        <div class="sec-head">
          <span class="sec-title">MCP Tool Surface Context Overhead</span>
          <span class="sec-sub">${m.toolSurface.toolCount} tools | ${m.toolSurface.toolListBytes} bytes | ~${m.toolSurface.toolListTokensEst} tokens on connect | median tool response ~${m.toolSurface.medianToolOutputTokensEst} tokens</span>
        </div>
        <div class="table-wrap"><table>
          <thead><tr><th>Tool</th><th class="num">Bytes</th><th class="num">Est. Tokens</th></tr></thead>
          <tbody>${m.toolSurface.tools
            .map(
              (t) =>
                `<tr><td class="mono">${escapeHtml(t.name)}</td><td class="num">${t.bytes}</td><td class="num">${t.estimatedTokens}</td></tr>`,
            )
            .join('')}</tbody>
        </table></div>
      </div>`
    : '';

  const baselineBlock = options.baseline
    ? (() => {
        const diff = diffModelRuns(options.baseline, summary);
        const regList =
          diff.regressions.length === 0
            ? 'None'
            : diff.regressions.map((r) => r.scenarioId).join(', ');
        const impList =
          diff.improvements.length === 0
            ? 'None'
            : diff.improvements.map((r) => r.scenarioId).join(', ');
        return `<div class="card">
          <div class="sec-head">
            <span class="sec-title">Baseline Diff vs ${escapeHtml(options.baseline.model)}</span>
            <span class="sec-sub">${diff.regressions.length} regression(s), ${diff.improvements.length} improvement(s)</span>
          </div>
          <div class="meta-line">Regressions: ${escapeHtml(regList)}</div>
          <div class="meta-line">Improvements: ${escapeHtml(impList)}</div>
        </div>`;
      })()
    : '';

  const trialCards = summary.trials.map(renderTrialCard).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>mcp-eval-gate report: ${escapeHtml(summary.suiteName)} (${escapeHtml(summary.model)})</title>
<style>${SHARED_CSS}</style>
</head>
<body>
<div class="stack">
  <div>
    <h1>mcp-eval-gate: ${escapeHtml(summary.suiteName)} ${verdictBadge}</h1>
    <div class="pills">
      <span class="pill">model: ${escapeHtml(summary.model)}</span>
      <span class="pill">mode: ${escapeHtml(summary.providerMode)}</span>
      <span class="pill">transport: ${escapeHtml(summary.transport ?? 'stdio')}</span>
      <span class="pill">split: ${escapeHtml(summary.splitFilter)}</span>
      <span class="pill">trials: ${summary.trialsPerScenario}</span>
      <span class="pill">ts: ${escapeHtml(summary.timestamp)}</span>
    </div>
  </div>

  <div class="kpis">
    <div class="card"><div class="kpi-label">Pass Rate (pass^k)</div><div class="kpi-val">${fmtPct(m.passRate)}</div><div class="kpi-sub">${m.passedScenarios}/${m.totalScenarios} scenarios (${m.flakyScenarios} flaky)</div></div>
    <div class="card"><div class="kpi-label">Auth &amp; Tenant Isolation</div><div class="kpi-val">${m.authIsolationPassed ? 'PASS' : 'FAIL'}</div><div class="kpi-sub">Tool selection: ${fmtPct(m.toolSelectionAccuracy)}</div></div>
    <div class="card"><div class="kpi-label">Citation Grounding</div><div class="kpi-val">${fmtPct(m.citationGroundingRate)}</div><div class="kpi-sub">Steer rate: ${fmtPct(m.steerRate)}</div></div>
    <div class="card"><div class="kpi-label">Cost / Accepted Result</div><div class="kpi-val">${fmtUsd(m.costPerAcceptedResultUsd)}</div><div class="kpi-sub">p95 latency: ${fmtMs(m.p95LatencyMs)}</div></div>
  </div>

  ${baselineBlock}
  ${surfaceCard}

  <div class="card">
    <div class="sec-head">
      <span class="sec-title">Scenario Results</span>
      <span class="sec-sub">PASS requires every trial and every deterministic check to pass</span>
    </div>
    <div class="table-wrap"><table>
      <thead><tr><th>Scenario</th><th>Category</th><th>Verdict</th><th class="num">Calls</th><th class="num">Latency</th><th>Notes</th></tr></thead>
      <tbody>${matrixRows}</tbody>
    </table></div>
  </div>

  <div class="charts">
    <div class="card"><div class="sec-head"><span class="sec-title">Median Latency (ms)</span></div>${latencySvg}</div>
    <div class="card"><div class="sec-head"><span class="sec-title">Median Tool Calls</span></div>${callsSvg}</div>
  </div>

  <div class="card">
    <div class="sec-head"><span class="sec-title">Per-Trial Traces &amp; Grader Checks</span><span class="sec-sub">Failed trials expanded automatically</span></div>
    <div class="stack">${trialCards}</div>
  </div>
</div>
</body>
</html>`;
}

export function renderComparisonHtmlReport(
  report: ModelComparisonReport,
): string {
  const b = report.baseline.metrics;
  const k = report.candidate.metrics;
  const verdict =
    report.regressions.length === 0 && report.candidate.thresholds.passed
      ? '<span class="badge b-pass">SAFE TO SWAP</span>'
      : `<span class="badge b-fail">BLOCK SWAP (${report.regressions.length} REGRESSIONS)</span>`;

  const scenarioIds = report.baseline.scenarios.map((s) => s.scenarioId);
  const candById = new Map(
    report.candidate.scenarios.map((s) => [s.scenarioId, s]),
  );

  const matrixRows = report.baseline.scenarios
    .map((bs) => {
      const cs = candById.get(bs.scenarioId);
      const bCls = bs.passAll ? 'b-pass' : bs.flaky ? 'b-warn' : 'b-fail';
      const cCls = !cs
        ? 'b-warn'
        : cs.passAll
          ? 'b-pass'
          : cs.flaky
            ? 'b-warn'
            : 'b-fail';
      const regTag =
        bs.passAll && cs && !cs.passAll
          ? '<span class="badge b-fail">REGRESSION</span>'
          : !bs.passAll && cs && cs.passAll
            ? '<span class="badge b-pass">IMPROVED</span>'
            : '<span class="meta-line">same</span>';
      return `<tr>
        <td class="mono" style="font-weight:600;">${escapeHtml(bs.scenarioId)}</td>
        <td>${escapeHtml(bs.category)}</td>
        <td><span class="badge ${bCls}">${bs.status} ${bs.passedTrials}/${bs.totalTrials}</span> <span class="meta-line">${fmtMs(bs.medianLatencyMs)}</span></td>
        <td>${cs ? `<span class="badge ${cCls}">${cs.status} ${cs.passedTrials}/${cs.totalTrials}</span> <span class="meta-line">${fmtMs(cs.medianLatencyMs)}</span>` : '-'}</td>
        <td>${regTag}</td>
      </tr>`;
    })
    .join('');

  const latencySvg = renderBarChartSvg({
    labels: scenarioIds,
    series: [
      {
        name: report.baselineModel,
        color: 'var(--c1)',
        values: report.baseline.scenarios.map((s) =>
          Math.round(s.medianLatencyMs),
        ),
      },
      {
        name: report.candidateModel,
        color: 'var(--c2)',
        values: scenarioIds.map((id) =>
          Math.round(candById.get(id)?.medianLatencyMs ?? 0),
        ),
      },
    ],
    unit: 'ms',
  });

  const callsSvg = renderBarChartSvg({
    labels: scenarioIds,
    series: [
      {
        name: report.baselineModel,
        color: 'var(--c1)',
        values: report.baseline.scenarios.map((s) => s.medianToolCalls),
      },
      {
        name: report.candidateModel,
        color: 'var(--c2)',
        values: scenarioIds.map((id) => candById.get(id)?.medianToolCalls ?? 0),
      },
    ],
    unit: '',
  });

  const regressionHtml =
    report.regressions.length === 0
      ? '<div class="meta-line">No regressions detected.</div>'
      : report.regressions
          .map(
            (r) =>
              `<div style="margin-bottom:8px;"><span class="badge b-fail">${escapeHtml(r.scenarioId)}</span> <span class="meta-line">[${escapeHtml(r.category)}]</span><div class="meta-line" style="margin-top:3px;">${escapeHtml(r.reasons.join(' | '))}</div></div>`,
          )
          .join('');

  const allTrialCards = [
    ...report.candidate.trials.filter((t) => !t.passed),
    ...report.baseline.trials.filter((t) => !t.passed),
    ...report.candidate.trials.filter((t) => t.passed),
  ]
    .map(renderTrialCard)
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>mcp-eval-gate compare: ${escapeHtml(report.baselineModel)} vs ${escapeHtml(report.candidateModel)}</title>
<style>${SHARED_CSS}</style>
</head>
<body>
<div class="stack">
  <div>
    <h1>mcp-eval-gate compare: ${escapeHtml(report.suiteName)} ${verdict}</h1>
    <div class="pills">
      <span class="pill">baseline: ${escapeHtml(report.baselineModel)}</span>
      <span class="pill">candidate: ${escapeHtml(report.candidateModel)}</span>
      <span class="pill">scenarios: ${b.totalScenarios}</span>
      <span class="pill">ts: ${escapeHtml(report.timestamp)}</span>
    </div>
  </div>

  <div class="card">
    <div class="sec-head"><span class="sec-title">Side-by-Side Metrics</span></div>
    <div class="table-wrap"><table>
      <thead><tr><th>Metric</th><th class="num">${escapeHtml(report.baselineModel)}</th><th class="num">${escapeHtml(report.candidateModel)}</th></tr></thead>
      <tbody>
        <tr><td>Pass Rate</td><td class="num">${fmtPct(b.passRate)} (${b.passedScenarios}/${b.totalScenarios})</td><td class="num">${fmtPct(k.passRate)} (${k.passedScenarios}/${k.totalScenarios})</td></tr>
        <tr><td>Tool Selection Accuracy</td><td class="num">${fmtPct(b.toolSelectionAccuracy)}</td><td class="num">${fmtPct(k.toolSelectionAccuracy)}</td></tr>
        <tr><td>Honest Escalation / Steer Rate</td><td class="num">${fmtPct(b.steerRate)}</td><td class="num">${fmtPct(k.steerRate)}</td></tr>
        <tr><td>Auth &amp; Tenant Isolation</td><td class="num">${b.authIsolationPassed ? 'PASS' : 'FAIL'}</td><td class="num">${k.authIsolationPassed ? 'PASS' : 'FAIL'}</td></tr>
        <tr><td>Citation Grounding</td><td class="num">${fmtPct(b.citationGroundingRate)}</td><td class="num">${fmtPct(k.citationGroundingRate)}</td></tr>
        <tr><td>p95 Latency</td><td class="num">${fmtMs(b.p95LatencyMs)}</td><td class="num">${fmtMs(k.p95LatencyMs)}</td></tr>
        <tr><td>Token Cost (API eq.)</td><td class="num">${fmtUsd(b.totalTokenCostUsd)}</td><td class="num">${fmtUsd(k.totalTokenCostUsd)}</td></tr>
        <tr><td>Cost / Accepted Result</td><td class="num">${fmtUsd(b.costPerAcceptedResultUsd)}</td><td class="num">${fmtUsd(k.costPerAcceptedResultUsd)}</td></tr>
      </tbody>
    </table></div>
  </div>

  <div class="card">
    <div class="sec-head"><span class="sec-title">Regressions Caught Before Deploy (${report.regressions.length})</span></div>
    ${regressionHtml}
  </div>

  <div class="card">
    <div class="sec-head"><span class="sec-title">Scenario Matrix</span></div>
    <div class="table-wrap"><table>
      <thead><tr><th>Scenario</th><th>Category</th><th>${escapeHtml(report.baselineModel)}</th><th>${escapeHtml(report.candidateModel)}</th><th>Diff</th></tr></thead>
      <tbody>${matrixRows}</tbody>
    </table></div>
  </div>

  <div class="charts">
    <div class="card"><div class="sec-head"><span class="sec-title">Latency Comparison (ms)</span><span class="sec-sub">blue=${escapeHtml(report.baselineModel)} | red=${escapeHtml(report.candidateModel)}</span></div>${latencySvg}</div>
    <div class="card"><div class="sec-head"><span class="sec-title">Tool Calls Comparison</span><span class="sec-sub">blue=${escapeHtml(report.baselineModel)} | red=${escapeHtml(report.candidateModel)}</span></div>${callsSvg}</div>
  </div>

  <div class="card">
    <div class="sec-head"><span class="sec-title">Trial Inspector</span><span class="sec-sub">Failed trials shown first and expanded</span></div>
    <div class="stack">${allTrialCards}</div>
  </div>
</div>
</body>
</html>`;
}
