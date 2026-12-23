import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(process.cwd());

// Bidirectional ratchet: fail if AGENTS.md grows above the cap, OR if it drops
// below the cap by more than the tolerance without lowering the cap here.
const AGENTS_MD_LINE_CAP = 42;
const AGENTS_MD_MIN_LINES = 35;

// Exact allow-list for runtime dependencies in package.json.
const ALLOWED_RUNTIME_DEPS = ['@modelcontextprotocol/sdk', 'zod'];

function collectFiles(roots: readonly string[]): string[] {
  const result: string[] = [];
  const walk = (target: string): void => {
    const abs = resolve(REPO_ROOT, target);
    if (!existsSync(abs)) return;
    const st = statSync(abs);
    if (st.isDirectory()) {
      for (const entry of readdirSync(abs)) {
        walk(join(target, entry));
      }
    } else {
      result.push(target);
    }
  };
  for (const root of roots) {
    walk(root);
  }
  return result;
}

describe('architecture invariants and harness ratchets', () => {
  it('keeps src/gate.ts isolated from eval, provider, report, and CLI modules', () => {
    const gateSource = readFileSync(resolve(REPO_ROOT, 'src/gate.ts'), 'utf8');
    const forbiddenImports = [
      /from\s+['"]\.\/eval\//,
      /from\s+['"]\.\/providers\//,
      /from\s+['"]\.\/report/,
      /from\s+['"]\.\/html-report/,
      /from\s+['"]\.\/cli/,
    ];
    for (const pattern of forbiddenImports) {
      expect(gateSource).not.toMatch(pattern);
    }
  });

  it('enforces exact runtime dependency allow-list in package.json', () => {
    const pkg = JSON.parse(
      readFileSync(resolve(REPO_ROOT, 'package.json'), 'utf8'),
    ) as { dependencies?: Record<string, string> };
    const actualDeps = Object.keys(pkg.dependencies ?? {}).sort();
    expect(actualDeps).toEqual([...ALLOWED_RUNTIME_DEPS].sort());
  });

  it('enforces zero explicit any, zero emojis, and zero em/en dashes across the repo', () => {
    const files = collectFiles([
      'src',
      'examples',
      'tests',
      'scripts',
      '.github',
      '.githooks',
      'README.md',
      'AGENTS.md',
      'CLAUDE.md',
      'ARCHITECTURE.md',
      'CONTRIBUTING.md',
      'SECURITY.md',
      'LICENSE',
      'package.json',
      'tsconfig.json',
      'tsup.config.ts',
      'vitest.config.ts',
    ]);

    const violations: string[] = [];
    for (const rel of files) {
      const text = readFileSync(resolve(REPO_ROOT, rel), 'utf8');
      if (/[\u2014\u2013]/.test(text)) {
        violations.push(`${rel}: contains em/en dash`);
      }
      if (/\p{Extended_Pictographic}/u.test(text)) {
        violations.push(`${rel}: contains emoji`);
      }
      if (
        rel.endsWith('.ts') &&
        rel !== 'tests/architecture.test.ts' &&
        /\b(?::\s*any\b|as\s+any\b|<any>)/.test(text)
      ) {
        violations.push(`${rel}: contains explicit any`);
      }
    }

    expect(violations).toEqual([]);
  });

  it('ratchets AGENTS.md line count in both directions', () => {
    const content = readFileSync(resolve(REPO_ROOT, 'AGENTS.md'), 'utf8');
    const lineCount = content.trimEnd().split('\n').length;

    expect(
      lineCount,
      `AGENTS.md has ${lineCount} lines (cap=${AGENTS_MD_LINE_CAP}). Trim prose or move details to docs/.`,
    ).toBeLessThanOrEqual(AGENTS_MD_LINE_CAP);

    expect(
      lineCount,
      `AGENTS.md shrunk to ${lineCount} lines (< min=${AGENTS_MD_MIN_LINES}). Lower AGENTS_MD_LINE_CAP in tests/architecture.test.ts to lock in the reduction.`,
    ).toBeGreaterThanOrEqual(AGENTS_MD_MIN_LINES);
  });

  it('bans fixed setTimeout/sleep waits inside tests/', () => {
    const testFiles = collectFiles(['tests']).filter(
      (f) => f !== 'tests/architecture.test.ts',
    );
    const offenders: string[] = [];
    for (const rel of testFiles) {
      const text = readFileSync(resolve(REPO_ROOT, rel), 'utf8');
      if (/\bsetTimeout\s*\(|\bsleep\s*\(/.test(text)) {
        offenders.push(rel);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('keeps pre-push hook and CI aligned on the shared npm run check runner', () => {
    const hookPath = resolve(REPO_ROOT, '.githooks/pre-push');
    const ciPath = resolve(REPO_ROOT, '.github/workflows/ci.yml');
    expect(existsSync(hookPath)).toBe(true);
    expect(existsSync(ciPath)).toBe(true);

    const hookBody = readFileSync(hookPath, 'utf8');
    const ciBody = readFileSync(ciPath, 'utf8');
    expect(hookBody).toContain('npm run check');
    expect(ciBody).toContain('npm run check');

    // Enforce that the local git hook is actually installed (skip inside CI).
    if (!process.env.CI) {
      const hooksPath = execFileSync(
        'git',
        ['config', '--get', 'core.hooksPath'],
        { cwd: REPO_ROOT, encoding: 'utf8' },
      ).trim();
      expect(
        hooksPath,
        'Local git hook not installed. Run: npm run hooks:install',
      ).toBe('.githooks');
    }
  });

  it('keeps ARCHITECTURE.md codemap in sync with all src/ modules', () => {
    const archDoc = readFileSync(resolve(REPO_ROOT, 'ARCHITECTURE.md'), 'utf8');
    const srcFiles = collectFiles(['src']).filter(
      (rel) => rel.endsWith('.ts') && rel !== 'src/index.ts',
    );
    const undocumented = srcFiles.filter((rel) => {
      const basename = rel.split('/').pop() ?? rel;
      return !archDoc.includes(basename);
    });
    expect(
      undocumented,
      `Update ARCHITECTURE.md codemap to document: ${undocumented.join(', ')}`,
    ).toEqual([]);
  });

  it('keeps README.md and CLI help in sync for all CLI subcommands', () => {
    const readme = readFileSync(resolve(REPO_ROOT, 'README.md'), 'utf8');
    const cliSource = readFileSync(resolve(REPO_ROOT, 'src/cli.ts'), 'utf8');
    const commands = ['run', 'compare', 'regrade', 'inspect', 'login'];
    for (const cmd of commands) {
      expect(readme).toContain(`\`${cmd}\``);
      expect(cliSource).toContain(`command === '${cmd}'`);
    }
  });
});
