/**
 * OPS-PAGE-TRUTH-W1 — check D of the trend gate judges the gaps of its last day, not of all time.
 *
 * On 2026-12-14 the database was down from the evening until 02:30Z. Check D took the largest gap
 * since 2026-08-31, so that one outage would have failed every daily run from then on.
 *
 * The real `main()` runs here, with its real SQL, against sqlite: only the clock, the way to
 * Postgres and the Telegram wrapper are replaced.
 *
 * SPAWN BUDGET DECLARED: each case starts one python3.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const GATE = path.resolve(__dirname, '../../ops/monitoring/trend-mode-readout-gate.py');
const CONTRACT = path.resolve(__dirname, '../../audits/SIGNAL-TREND-MODE-ENABLE-W1-trigger-contract.md');

const s = (iso: string) => Date.parse(iso) / 1000;
const GAP_S = 22_546;
const ENDED = s('2026-12-15T02:30:00Z');
const BEGAN = ENDED - GAP_S; // 2026-12-14T20:14:14Z

const HARNESS = `
import datetime, importlib.util, json, sqlite3, sys
gate_path, rows_path, now = sys.argv[1], sys.argv[2], int(sys.argv[3])
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("gate", gate_path)
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)

class Clock(datetime.datetime):
    @classmethod
    def now(cls, tz=None):
        return cls.fromtimestamp(now, tz)
gate.datetime = Clock

db = sqlite3.connect(":memory:")
db.create_function("to_timestamp", 1, lambda t: t)
db.create_function("to_char", 2, lambda t, f: datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime("%Y-%m-%d"))
db.execute("CREATE TABLE signals (created_at INTEGER, verdict_rule_version INTEGER, regime_rule_version INTEGER,"
           " exchange TEXT, signal TEXT, regime TEXT, timeframe TEXT, outcome_return_pct REAL)")
db.executemany("INSERT INTO signals VALUES (?, ?, 3, ?, 'BUY', 'TRENDING_UP', ?, 0.5)", json.load(open(rows_path)))
gate.psql = lambda sql: [["" if v is None else str(v) for v in r] for r in db.execute(sql)]
sys.exit(gate.main([]))
`;

type Row = [createdAt: number, rule: number, exchange: string, timeframe: string];

/** Both arms emit every 10 minutes, one row in ten on 1d. `silent(t)` drops a registry row. */
function rows(until: number, silent: (t: number) => boolean): Row[] {
  const out: Row[] = [];
  const arm = (from: number, to: number, rule: (i: number) => number, drop: (t: number) => boolean) => {
    for (let t = from, i = 0; t <= to; t += 600, i++) {
      if (!drop(t)) out.push([t, rule(i), ['BINANCE', 'OKX', 'BYBIT'][i % 3], i % 10 === 0 ? '1d' : '15m']);
    }
  };
  // The frozen arm's own largest gap is 20 minutes, months before the window: the limit is 2,400 s.
  arm(s('2026-08-20T00:00:00Z'), s('2026-08-30T23:50:00Z'), () => 1, (t) => t === s('2026-08-25T12:00:00Z'));
  arm(s('2026-11-20T00:00:00Z'), until, (i) => 2 + (i % 2), silent);
  return out;
}

function run(now: string, silent: (t: number) => boolean, extra: Row[] = []) {
  const dir = mkdtempSync(path.join(tmpdir(), 'trend-gap-'));
  const file = (name: string, body: string, mode = 0o644) => {
    const p = path.join(dir, name);
    writeFileSync(p, body, { mode });
    return p;
  };
  const paged = path.join(dir, 'paged');
  const wrapper = file('wrapper', `#!/bin/sh\necho "== $*" >> "${dir}/calls"\n[ "$1" = --clear ] || cat > "${paged}"\n`, 0o755);
  const all = [...rows(s(now), silent), ...extra].filter(([t]) => t <= s(now));
  const r = spawnSync('python3', [file('harness.py', HARNESS), GATE, file('rows.json', JSON.stringify(all)), String(s(now))], {
    encoding: 'utf8',
    env: { ...process.env, TMRG_WRAPPER: wrapper },
  });
  const lines = r.stdout.trim().split('\n');
  return {
    stderr: r.stderr,
    status: r.status,
    verdict: lines.at(-1),
    d: lines.find((l) => l.includes('D_emission_gap')) ?? '',
    page: existsSync(paged) ? readFileSync(paged, 'utf8') : '',
    calls: existsSync(path.join(dir, 'calls')) ? readFileSync(path.join(dir, 'calls'), 'utf8') : '',
  };
}

/** The outage, with its two edges as real rows. */
const inOutage = (t: number) => t > BEGAN && t < ENDED;
const EDGES: Row[] = [[BEGAN, 2, 'OKX', '15m'], [ENDED, 2, 'OKX', '15m']];
const outageRun = (now: string) => run(now, inOutage, EDGES);

describe('check D — a gap counts for the day it ended in', { timeout: 120_000 }, () => {
  it('the first run after the outage fails, and says when the gap was', () => {
    const r = outageRun('2026-12-15T07:19:00Z');
    expect(r.stderr).toBe('');
    expect(r.verdict).toBe('TREND_MODE_READOUT_VERDICT=FAIL');
    expect(r.d).toContain('FAIL');
    expect(r.d).toContain('22546s');
    expect(r.page).toContain('from 2026-12-14T20:14:14Z to 2026-12-15T02:30:00Z');
  });

  it('its page calls it an outage and offers no rule change', () => {
    const { page } = outageRun('2026-12-15T07:19:00Z');
    expect(page).toContain('A gap here is a gap in every venue at once. That is an outage, not a rule');
    expect(page).not.toContain('VERDICT_RULE_FORCE_M');
    expect(page).not.toMatch(/rule v1|TREND_MODE=|rollback|fade/i);
  });

  it('the run of the next day passes and clears the alert', () => {
    const r = outageRun('2026-12-16T07:19:00Z');
    expect(r.d).toContain('PASS');
    expect(r.verdict).toBe('TREND_MODE_READOUT_VERDICT=PASS');
    expect(r.page).toBe('');
    expect(r.calls).toContain('--clear TREND_MODE_TRIGGER_BREACH');
  });

  it('the window is 26 hours: a late daily run leaves no hour unjudged', () => {
    expect(outageRun('2026-12-16T04:29:00Z').d).toContain('FAIL'); // ended 25 h 59 min ago
    expect(outageRun('2026-12-16T04:31:00Z').d).toContain('PASS'); // 26 h 1 min
  });

  it('a gap that began before the window is measured whole', () => {
    // 25 h after it ended, the window opens inside the outage: one hour of it lies in the window.
    expect(outageRun('2026-12-16T03:30:00Z').d).toContain('22546s');
  });

  it('a limit breach of a few minutes still fails: the limit did not move', () => {
    const at = s('2026-12-15T12:00:00Z');
    const r = run('2026-12-16T07:19:00Z', (t) => t > at && t < at + 3_000);
    expect(r.d).toContain('FAIL');
    expect(r.d).toContain('3000s vs limit 2400s (2.0x v1 max 1200s)');
  });

  it('no registry row in the window is not a pass', () => {
    const r = run('2026-12-16T07:19:00Z', (t) => t > s('2026-12-15T04:00:00Z'));
    expect(r.d).toContain('INDETERMINATE');
    expect(r.d).toContain('no registry signal in the last 26 h');
    expect(r.verdict).toBe('TREND_MODE_READOUT_VERDICT=INDETERMINATE');
    expect(r.status).toBe(3);
  });

  it('the contract declares the same window', () => {
    const row = readFileSync(CONTRACT, 'utf8').split('\n').find((l) => l.startsWith('| **D** |')) ?? '';
    expect(row).toContain('| 26 h |');
    expect(readFileSync(GATE, 'utf8')).toMatch(/^GAP_WINDOW_H = 26\b/m);
  });
});
