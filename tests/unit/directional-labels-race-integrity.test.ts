/**
 * EDGE-LABELER-RACE-WINDOW-V2-W1 CH4 (ruling Q-A = A) — THE SEAL AS A GATE. Every row the nightly writes lies inside
 * the B-DIR v3 FULL sealed holdout, where only cardinalities may be read. So the race-integrity canary's SQL may name
 * four columns of `directional_labels` — signal_id, barrier_spec, computed_at, race_gap_candles — and no other column
 * of any table. This test reads the statements the canary actually builds (`--print-sql`) and checks them against the
 * table's real column list (derived from the DDL the labeler applies, never retyped). It also runs the canary's own
 * hermetic self-test, so a regression in its verdict logic fails here, in CI, before any install.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DIRECTIONAL_LABELS_DDL_PG } from '../../src/scripts/directional-labeler.js';
import { NIGHT, NIGHT_ROWS, NIGHTLY_START, SINGLE, nightLog, type NightRun } from '../fixtures/labeler-night-2026-12-23.js';

const CANARY = 'ops/monitoring/directional-labels-race-integrity.py';
const ALLOWED = ['signal_id', 'barrier_spec', 'computed_at', 'race_gap_candles'];
const NAMED_FORBIDDEN = ['label', 'ret_at_expiry_pct', 'barrier_pct', 'ambiguous_candle', 'low_vol_history'];

/** PURE. The column names of `CREATE TABLE … directional_labels (…)` plus every `ADD COLUMN` after it. */
function ddlColumns(ddl: string): string[] {
  const body = (ddl.match(/CREATE TABLE IF NOT EXISTS directional_labels \(([\s\S]*?)\n\s*\);/) ?? ['', ''])[1];
  const cols = body.split('\n').map((l) => l.trim()).filter((l) => /^[a-z_]+\s/.test(l) && !/^(PRIMARY|UNIQUE|CONSTRAINT|CHECK)\b/i.test(l))
    .map((l) => l.split(/\s+/)[0]);
  for (const m of ddl.matchAll(/ADD COLUMN IF NOT EXISTS ([a-z_]+)/g)) cols.push(m[1]);
  return [...new Set(cols)];
}
/** PURE. The tables a statement reads (FROM / JOIN targets; a `FROM fn(` is a function, not a table). */
function tablesOf(sql: string): string[] {
  return [...sql.matchAll(/\b(?:FROM|JOIN)\s+([a-z_][a-z0-9_]*)\b(?!\s*\()/gi)].map((m) => m[1].toLowerCase());
}
function canary(args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync('python3', ['-B', CANARY, ...args], { encoding: 'utf8', timeout: 60_000 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

describe('the race-integrity canary reads cardinalities only — the seal (EDGE-LABELER-RACE-WINDOW-V2-W1 CH4)', { timeout: 60_000 }, () => {
  const cols = ddlColumns(DIRECTIONAL_LABELS_DDL_PG);

  it('the instrument sees the whole table: the DDL yields the four allowed columns AND the label columns', () => {
    for (const c of [...ALLOWED, ...NAMED_FORBIDDEN]) expect({ c, present: cols.includes(c) }).toEqual({ c, present: true });
  });

  it('every statement the canary builds names only the four columns, of one table, and no SELECT *', () => {
    const r = canary(['--print-sql']);
    expect(r.status).toBe(0);
    const texts = JSON.parse(r.stdout) as Record<string, string>;
    expect(Object.keys(texts).sort()).toEqual(['m_signals', 'v1_gap_sample', 'v1_rows', 'v2_freshness', 'v2_gap_nonzero', 'v2_rows_by_spec']);
    for (const [name, sql] of Object.entries(texts)) {
      const named = cols.filter((c) => new RegExp(`\\b${c}\\b`).test(sql));
      expect({ name, outside: named.filter((c) => !ALLOWED.includes(c)) }).toEqual({ name, outside: [] });
      expect({ name, forbidden: NAMED_FORBIDDEN.filter((c) => new RegExp(`\\b${c}\\b`).test(sql)) }).toEqual({ name, forbidden: [] });
      expect({ name, tables: [...new Set(tablesOf(sql))] }).toEqual({ name, tables: ['directional_labels'] });
      expect(sql).not.toMatch(/\bSELECT\s+\*/i);
    }
  });

  it('the allow-list check itself can fail (a label column and a second table are caught)', () => {
    const sql = 'SELECT signal_id, label FROM directional_labels d JOIN signals s ON s.id = d.signal_id';
    expect(cols.filter((c) => new RegExp(`\\b${c}\\b`).test(sql)).filter((c) => !ALLOWED.includes(c))).toEqual(['label']);
    expect(tablesOf(sql)).toEqual(['directional_labels', 'signals']);
    expect(tablesOf('SELECT extract(epoch FROM max(computed_at)) FROM directional_labels')).toEqual(['directional_labels']);
  });

  it("the canary's own self-test passes: every verdict proven both ways, its SQL and parsers asserted directly", () => {
    const r = canary(['--self-test']);
    expect(r.stdout).toMatch(/^RACE_INTEGRITY_SELFTEST: PASS \(\d+ checks\)$/m);
    expect(r.stdout).not.toMatch(/SELF-TEST: FAIL/);
    expect(r.status).toBe(0);
  });
});

/**
 * The canary end to end on a replayed night: its real `main`, with `psql`, `docker` and `pgrep` answered by stubs. The
 * psql stub derives every count from the run windows inside the SQL it is sent, so a query bounded by the wrong run
 * gets the wrong rows — the defect of 2026-12-23, when the canary said PASS on 210 of 66,847 rows.
 */
const PSQL_STUB = `import json, os, re, sys
sql = sys.stdin.read()
runs = json.load(open(os.environ['STUB_RUNS']))
at = re.findall(r"'(20[^']*Z)'", sql)
if 'max(computed_at)' in sql:
    print(int(__import__('time').time()) - 3600); sys.exit(0)
lo, hi = at[0], at[1]
inside = [r for r in runs if lo <= r['start'] and r['rowsEnd'] <= hi]
v1, v2 = sum(r['v1'] for r in inside), sum(r['v2'] for r in inside)
if 'NOT EXISTS' in sql: print(inside[0]['m'] if len(inside) == 1 else 999999)
elif 'IS DISTINCT FROM 0' in sql: print(sum(r.get('gap', 0) for r in inside))
elif 'GROUP BY barrier_spec' in sql:
    for t in ('0.5', '1.0', '2.0'):
        if v2: print('tau%s-floor0.30-v2|%d' % (t, v2 // 3))
elif 'LIMIT' in sql: print('900001|0|0')
else: print(v1)
`;
const DOCKER_STUB = `#!/bin/sh
echo 'LRW_V2_FRESHNESS_SPEC tau1.0-floor0.30-v2'
echo 'LRW_GAP_RECOUNT {"id":900001,"gap":0}'
`;
type Stub = NightRun & { gap?: number };
interface Replay { verdict: string; status: number | null; env: any; stdout: string; state: any }

function replay(nights: Stub[][], opts: { tail?: string; alive?: boolean } = {}): Replay {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'race-night-'));
  try {
    const at = (n: string) => path.join(dir, n);
    fs.writeFileSync(at('log'), nightLog(...nights) + (opts.tail ?? ''));
    fs.writeFileSync(at('runs.json'), JSON.stringify(nights.flat().map((r) => ({ ...r, rowsEnd: r.end ?? r.start }))));
    fs.writeFileSync(at('psql.py'), PSQL_STUB);
    fs.writeFileSync(at('docker'), DOCKER_STUB, { mode: 0o755 });
    fs.writeFileSync(at('pgrep'), opts.alive ? "#!/bin/sh\necho '7 node backfill-directional-labels.js'\n" : '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const r = spawnSync('python3', ['-B', CANARY], {
      encoding: 'utf8', timeout: 60_000,
      env: {
        ...process.env, PATH: `${dir}:${process.env.PATH}`, STUB_RUNS: at('runs.json'), RI_LOG: at('log'), RI_STATE: at('state.json'),
        RI_PSQL_CMD: `python3 ${at('psql.py')}`, RI_TG_WRAPPER: '/usr/bin/true', CANARY_RESULT_LOG_PATH: at('results.jsonl'),
      },
    });
    const stdout = r.stdout ?? '';
    const line = stdout.split('\n').find((l) => l.startsWith('[detector-envelope] '));
    return {
      stdout, status: r.status, env: line ? JSON.parse(line.slice('[detector-envelope] '.length)) : null,
      verdict: stdout.match(/^DIRECTIONAL_LABELS_RACE_INTEGRITY_VERDICT=(\w+)$/m)?.[1] ?? 'no-token',
      state: JSON.parse(fs.readFileSync(at('state.json'), 'utf8')),
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
/** Rows per τ are a third of the family, so the replay's per-spec counts sum back to the family. */
const whole = (rs: Stub[]) => rs.reduce((n, r) => n + r.v1 + r.v2, 0);

describe('the canary judges the whole night, not the last run in the log (OPS-LABEL-RACE-WHOLE-NIGHT-W1)', { timeout: 60_000 }, () => {
  it('2026-12-23: 210 of 66,847 rows earn no PASS, and the share is recorded', () => {
    expect(whole(NIGHT)).toBe(NIGHT_ROWS);
    const r = replay([SINGLE, NIGHT]);
    expect({ verdict: r.verdict, status: r.status }).toEqual({ verdict: 'INDETERMINATE', status: 3 });
    expect({ id: r.env.run_id, outcome: r.env.run_outcome, window: r.env.observation_window }).toEqual({
      id: 'dwr-2026-12-23T02:32:09.271Z', outcome: 'stopped',
      window: { from: '2026-12-23T02:32:09.271Z', to: '2026-12-23T06:00:36.869Z' },
    });
    expect(r.env.evidence).toMatchObject({
      night_runs: 4, night_runs_covered: 1, night_rows: NIGHT_ROWS, night_rows_covered: 210, night_rows_covered_pct: 0.31,
    });
    // the stopped runs did write a DONE line, so their own identity is measured and shown, never counted as covered
    expect(r.env.evidence.night_residuals).toBe('0,0,0,0');
  });

  it('a night with one complete run gives the verdict it gave before', () => {
    const r = replay([NIGHT, SINGLE]);
    expect({ verdict: r.verdict, status: r.status, id: r.env.run_id, outcome: r.env.run_outcome }).toEqual({
      verdict: 'PASS', status: 0, id: 'dwr-2026-12-22T02:32:12.557Z', outcome: 'global-budget',
    });
    expect(r.env.evidence).toMatchObject({ m_signals: 413, r_signals: 415, v1CutUnwritable: 2, residual: 0, night_rows_covered_pct: 100 });
    expect(replay([[{ ...SINGLE[0], m: 414 }]]).verdict).toBe('FAIL');
    expect(replay([[{ ...SINGLE[0], gap: 1 }]]).verdict).toBe('FAIL');
  });

  it('two complete runs in one night are both covered: PASS', () => {
    const r = replay([[{ ...NIGHT[0], outcome: 'global-budget' }, NIGHT[3]]]);
    expect(r.verdict).toBe('PASS');
    expect(r.env.evidence).toMatchObject({ night_runs: 2, night_runs_covered: 2, night_rows_covered_pct: 100 });
  });

  it('a defect in an earlier run of the night is a FAIL once a complete run stands behind the verdict', () => {
    const complete = { ...NIGHT[0], outcome: 'global-budget' };
    expect(replay([[{ ...complete, m: 90 }, NIGHT[3]]]).verdict).toBe('FAIL');
    const gap = replay([[{ ...NIGHT[0], gap: 1 }, NIGHT[3]]]);
    expect({ verdict: gap.verdict, outcome: gap.env.run_outcome }).toEqual({ verdict: 'FAIL', outcome: 'global-budget' });
    // no complete run at all: the envelope contract allows no conclusion
    expect(replay([[{ ...NIGHT[0], gap: 1 }]]).verdict).toBe('INDETERMINATE');
  });

  it('a run killed before its DONE line leaves its rows uncovered', () => {
    const killed = { ...NIGHT[0], end: null };
    const r = replay([[killed, NIGHT[3]]]);
    expect({ verdict: r.verdict, outcome: r.env.run_outcome }).toEqual({ verdict: 'INDETERMINATE', outcome: 'unknown' });
    expect(r.env.evidence).toMatchObject({ night_rows: 33170, night_rows_covered: 210, night_rows_covered_pct: 0.63 });
    expect(replay([[NIGHT[3], { ...killed, start: '2026-12-23T06:10:00.000Z' }]]).verdict).toBe('INDETERMINATE');
    expect(replay([[killed]], { alive: true }).stdout).toContain('labeler-still-running');
  });

  it('a nightly that started and never reached the labeler is INDETERMINATE, not last night again', () => {
    const r = replay([SINGLE], { tail: `${NIGHTLY_START}\n` });
    expect(r.verdict).toBe('INDETERMINATE');
    expect(r.stdout).toContain('no-labeler-run-since-the-nightly-started');
  });

  it('paging counts the night once, under the id of its first run', () => {
    expect(replay([SINGLE, NIGHT]).state.counter_runs).toEqual(['dwr-2026-12-23T02:32:09.271Z']);
  });
});
