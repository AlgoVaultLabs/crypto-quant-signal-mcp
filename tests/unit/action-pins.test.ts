/**
 * OPS-AUDIT-REMEDIATION-HIGH-W3-CI (SEC-38 · ED-01) — scripts/check-action-pins.mjs.
 *
 * A 40-hex pin covers the action, not what the action runs. The gate refuses every `uses:` that is
 * not a committed ./ action, a first-party actions/* action, or a reviewed allowlisted SHA pin.
 * This file proves both directions (AC 1.3), that its self-test can fail (a broken matcher turns it
 * RED), the CLI's token and exit code on each verdict, PASS on this tree, FAIL on the a33cafb3
 * shape, and that deploy.yml runs it fail-closed inside the lane window.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import yaml from 'js-yaml';
import {
  classify,
  evaluate,
  exitCodeFor,
  extractUses,
  loadTree,
  parseAllowlist,
  selfTest,
  selfTestCases,
  virtualTree,
} from '../../scripts/check-action-pins.mjs';

const ROOT = process.cwd();
const GATE = join(ROOT, 'scripts', 'check-action-pins.mjs');
const SHA = '0ff4204d59e8e51228ff73bce53f80d53301dee2';
const WF = (steps: string) => ({ '.github/workflows/w.yml': `on: push\njobs:\n  j:\n    runs-on: ubuntu-latest\n    steps:\n${steps}` });
const quiet = () => {};

function cli(args: string[]) {
  const r = spawnSync(process.execPath, [GATE, ...args], { encoding: 'utf8', timeout: 30_000 });
  const lines = r.stdout.trim().split('\n');
  return { status: r.status, last: lines[lines.length - 1], stdout: r.stdout };
}

describe('AC 1.3 — the four named cases', () => {
  it('appleboy/ssh-action@v1 (a moving tag) → FAIL', () => {
    expect(evaluate(virtualTree(WF('      - uses: appleboy/ssh-action@v1\n'))).verdict).toBe('FAIL');
  });
  it(`unlisted appleboy/ssh-action@${SHA.slice(0, 7)}… → FAIL: a SHA pin alone is not enough`, () => {
    const r = evaluate(virtualTree(WF(`      - uses: appleboy/ssh-action@${SHA} # v1.2.5\n`)));
    expect(r.verdict).toBe('FAIL');
    expect(r.refused.join('\n')).toMatch(/UNLISTED_PIN/);
  });
  it('actions/checkout@v4 → PASS', () => {
    expect(evaluate(virtualTree(WF('      - uses: actions/checkout@v4\n'))).verdict).toBe('PASS');
  });
  it('./.github/actions/ssh-exec, committed → PASS', () => {
    const tree = virtualTree({
      ...WF('      - uses: ./.github/actions/ssh-exec\n'),
      '.github/actions/ssh-exec/action.yml': 'runs:\n  using: composite\n  steps:\n    - run: "true"\n      shell: bash\n',
    });
    expect(evaluate(tree).verdict).toBe('PASS');
  });
});

describe('the self-test is two-way and can fail', () => {
  it('passes on the real matcher, with every verdict direction in its table', () => {
    expect(selfTest({ log: quiet })).toBe(true);
    const wants = new Set(selfTestCases().map((c: { want: string }) => c.want));
    expect([...wants].sort()).toEqual(['FAIL', 'INDETERMINATE', 'PASS']);
  });

  it('a matcher that accepts everything turns it RED', () => {
    expect(selfTest({ classify: () => ({ ok: true, kind: 'FIRST_PARTY' }), log: quiet })).toBe(false);
  });

  it('a matcher that refuses everything turns it RED', () => {
    expect(selfTest({ classify: () => ({ ok: false, kind: 'MALFORMED', why: 'x' }), log: quiet })).toBe(false);
  });

  it('a matcher that forgets the allowlist (any 40-hex pin passes) turns it RED', () => {
    const lax = (v: string, ctx: Parameters<typeof classify>[1]) =>
      /@[0-9a-f]{40}$/i.test(v) ? { ok: true, kind: 'ALLOWLISTED' } : classify(v, ctx);
    expect(selfTest({ classify: lax, log: quiet })).toBe(false);
  });

  it('an extractor that sees nothing turns it RED', () => {
    expect(selfTest({ extract: () => ({ uses: [], problems: [] }), log: quiet })).toBe(false);
  });

  it('an extractor that reads run: | text as steps turns it RED', () => {
    const naive = (t: string) => ({
      uses: [...String(t).matchAll(/uses:\s*["']?([^\s"'#]+)/g)].map((m, i) => ({ line: i + 1, value: m[1] })),
      problems: [],
    });
    expect(selfTest({ extract: naive, log: quiet })).toBe(false);
  });
});

describe('the reader', () => {
  it('finds uses in steps, job-level reusable workflows and quoted values, with line numbers', () => {
    const t = [
      'jobs:', //                                        1
      '  a:', //                                         2
      '    uses: org/repo/.github/workflows/x.yml@main', // 3
      '  b:', //                                         4
      '    steps:', //                                   5
      "      - uses: 'actions/checkout@v4' # pin", //     6
      '      - name: x', //                              7
      '        uses: "./local"', //                      8
    ].join('\n');
    expect(extractUses(t)).toEqual({
      uses: [
        { line: 3, value: 'org/repo/.github/workflows/x.yml@main' },
        { line: 6, value: 'actions/checkout@v4' },
        { line: 8, value: './local' },
      ],
      problems: [],
    });
  });

  it('skips block-scalar text, including a heredoc body with tabs, and resumes after it', () => {
    const t = ['steps:', '  - run: |', '      uses: evil/x@v1', '      \tcat <<-EOF', '  - uses: actions/setup-node@v4'].join('\n');
    expect(extractUses(t)).toEqual({ uses: [{ line: 5, value: 'actions/setup-node@v4' }], problems: [] });
  });

  it('reports what it cannot read instead of guessing', () => {
    expect(extractUses('steps:\n  - { uses: x/y@v1 }\n').problems).toHaveLength(1);
    expect(extractUses('steps:\n  - uses:\n      x/y@v1\n').problems).toHaveLength(1);
    expect(extractUses('steps:\n  - uses: &a x/y@v1\n').problems).toHaveLength(1);
    expect(extractUses('steps:\n  - uses: "x/y@v1\\n"\n').problems).toHaveLength(1);
  });
});

describe('the allowlist', () => {
  it('this repo\'s allowlist parses, every entry is valid, and every entry is in use', () => {
    const al = parseAllowlist(readFileSync(join(ROOT, 'ops/ci/action-pin-allowlist.json'), 'utf8'));
    expect(al.ok).toBe(true);
    if (!al.ok) return;
    expect(al.invalid).toEqual([]);
    expect(al.allow.size).toBeGreaterThan(0);
    const r = evaluate(loadTree(ROOT));
    expect(r.notes, 'a stale entry would allow a pin nobody re-reviews').toEqual([]);
  });

  it('an entry without a reviewed note or date allows nothing', () => {
    const uses = `appleboy/ssh-action@${SHA}`;
    const noNote = parseAllowlist(JSON.stringify({ entries: [{ uses, note: 'ok', reviewed: '2026-12-02' }] }));
    const noDate = parseAllowlist(JSON.stringify({ entries: [{ uses, note: 'x'.repeat(60) }] }));
    for (const al of [noNote, noDate]) {
      expect(al.ok).toBe(true);
      if (al.ok) expect(al.allow.size).toBe(0);
    }
  });

  it('a tag is never allowlistable', () => {
    const al = parseAllowlist(JSON.stringify({ entries: [{ uses: 'appleboy/ssh-action@v1', note: 'x'.repeat(60), reviewed: '2026-12-02' }] }));
    expect(al.ok && al.allow.size).toBe(0);
  });
});

describe('the tree on disk', () => {
  it('PASS on this repo, having actually read uses: lines', () => {
    const r = evaluate(loadTree(ROOT));
    expect(r.unknown).toEqual([]);
    expect(r.refused).toEqual([]);
    expect(r.verdict).toBe('PASS');
    expect(r.total).toBeGreaterThan(10);
  });

  it('FAIL on the a33cafb3 shape: the two pinned appleboy steps put back, today\'s allowlist kept', { timeout: 30_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'action-pins-a33-'));
    try {
      cpSync(join(ROOT, '.github'), join(dir, '.github'), { recursive: true });
      mkdirSync(join(dir, 'ops', 'ci'), { recursive: true });
      cpSync(join(ROOT, 'ops/ci/action-pin-allowlist.json'), join(dir, 'ops/ci/action-pin-allowlist.json'));
      const wf = join(dir, '.github/workflows/deploy.yml');
      const text = readFileSync(wf, 'utf8');
      const reverted = text.replaceAll('uses: ./.github/actions/ssh-exec', `uses: appleboy/ssh-action@${SHA} # v1.2.5`);
      expect(reverted).not.toBe(text);
      writeFileSync(wf, reverted);
      const r = evaluate(loadTree(dir));
      expect(r.verdict).toBe('FAIL');
      expect(r.refused).toHaveLength(2);
      for (const l of r.refused) expect(l).toMatch(/deploy\.yml:\d+ uses: appleboy\/ssh-action@0ff4204\S+ — UNLISTED_PIN/);
      const c = cli(['--root', dir]);
      expect(c.last).toBe('ACTION_PIN_VERDICT=FAIL');
      expect(c.status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a ./ action that is not committed is refused (someone else\'s checkout dropped into the workspace)', { timeout: 30_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'action-pins-local-'));
    try {
      mkdirSync(join(dir, '.github/workflows'), { recursive: true });
      writeFileSync(
        join(dir, '.github/workflows/w.yml'),
        'on: push\njobs:\n  j:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          repository: someone/else\n      - uses: ./tools/deploy\n',
      );
      const r = evaluate(loadTree(dir));
      expect(r.verdict).toBe('FAIL');
      expect(r.refused.join('\n')).toMatch(/LOCAL_MISSING/);
      expect(r.refused.join('\n')).not.toMatch(/checkout/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a third-party uses inside a committed local action is found and refused', { timeout: 30_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'action-pins-nested-'));
    try {
      mkdirSync(join(dir, '.github/workflows'), { recursive: true });
      mkdirSync(join(dir, 'tools/wrap'), { recursive: true });
      writeFileSync(join(dir, '.github/workflows/w.yml'), 'on: push\njobs:\n  j:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: ./tools/wrap\n');
      writeFileSync(join(dir, 'tools/wrap/action.yml'), 'runs:\n  using: composite\n  steps:\n    - uses: appleboy/ssh-action@v1\n');
      const r = evaluate(loadTree(dir));
      expect(r.verdict).toBe('FAIL');
      expect(r.refused.join('\n')).toMatch(/tools\/wrap\/action\.yml:4 uses: appleboy\/ssh-action@v1 — MUTABLE_REF/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the CLI: one terminal token, exit 0/1/3', () => {
  it('--self-test prints ACTION_PIN_SELFTEST=PASS and exits 0', { timeout: 30_000 }, () => {
    const c = cli(['--self-test']);
    expect(c.last).toBe('ACTION_PIN_SELFTEST=PASS');
    expect(c.status).toBe(0);
  });

  it('this repo: ACTION_PIN_VERDICT=PASS, exit 0', { timeout: 30_000 }, () => {
    const c = cli([]);
    expect(c.last).toBe('ACTION_PIN_VERDICT=PASS');
    expect(c.status).toBe(0);
  });

  it('an empty tree is INDETERMINATE, exit 3 — a scan that saw nothing is not clean', { timeout: 30_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'action-pins-empty-'));
    try {
      const c = cli(['--root', dir]);
      expect(c.last).toBe('ACTION_PIN_VERDICT=INDETERMINATE');
      expect(c.status).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('maps each verdict to its exit code', () => {
    expect([exitCodeFor('PASS'), exitCodeFor('FAIL'), exitCodeFor('INDETERMINATE')]).toEqual([0, 1, 3]);
  });
});

describe('deploy.yml runs the gate fail-closed inside the lane window', () => {
  type Step = { name?: string; id?: string; run?: string; shell?: string; env?: unknown };
  const steps = (yaml.load(readFileSync(join(ROOT, '.github/workflows/deploy.yml'), 'utf8')) as {
    jobs: { deploy: { steps: Step[] } };
  }).jobs.deploy.steps;
  const gi = steps.findIndex((s) => s.name === 'Action pin gate (fail-closed)');

  it('sits between lane_open and lane_close, before Deploy via SSH, with no shell: or env:', () => {
    const open = steps.findIndex((s) => s.id === 'lane_open');
    const close = steps.findIndex((s) => s.id === 'lane_close');
    expect(gi).toBeGreaterThan(open);
    expect(gi).toBeLessThan(close);
    expect(steps.findIndex((s) => s.name === 'Deploy via SSH')).toBeGreaterThan(gi);
    expect('shell' in steps[gi]).toBe(false);
    expect('env' in steps[gi]).toBe(false);
  });

  it('gates on both tokens, never on an exit code alone', () => {
    const run = String(steps[gi].run);
    expect(run).toContain('node scripts/check-action-pins.mjs --self-test');
    expect(run).toMatch(/grep -qx 'ACTION_PIN_SELFTEST=PASS'/);
    expect(run).toMatch(/test "\$V" = "ACTION_PIN_VERDICT=PASS"/);
  });
});
