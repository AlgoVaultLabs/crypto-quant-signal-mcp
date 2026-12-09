// tests/unit/spread-table.test.ts — AOE-SPREAD-TABLE-W1 (ARC-AOE-AUTOTUNE T15): the gate's spread table.
//
// Synthetic samples only: no spread figure from any read enters this public repo. Each rule of the registered method
// (spread-table.ts M1–M6, the token, the pin, the gate hand-off) has a test here that goes red when the rule is mutated;
// the vault evidence file records the mutation run.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { OI_BUCKET_MS, spreadBps } from '../../src/lib/oi-snapshots.js';
import { DAY_MS } from '../../src/scripts/expectancy/bench/bench-spec.js';
import { gateRound, type RoundRecord } from '../../src/scripts/expectancy/gate/gate-round.js';
import { FX_DAY0, FX_DEPS, fixtureRound } from '../../src/scripts/expectancy/gate/gate-self-test.js';
import {
  SPREAD_REGISTERED, TOKEN, floorOf, spreadSelfTest, spreadTableOf, spreadVerdictOf, windowRefusal, type SpreadSample,
} from '../../src/scripts/expectancy/spread/spread-table.js';
import { SPREAD_SQL, spreadRun, type RunDeps } from '../../src/scripts/expectancy/spread/spread-table-run.js';
import { HOUR, TO, hourly, pgRows, shuffled } from '../fixtures/spread-table/samples.js';

const ROOT = join(__dirname, '..', '..');
const W28 = { fromMs: TO - 28 * DAY_MS, toMs: TO };
const win = (hours: number, toMs = TO) => ({ fromMs: toMs - hours * HOUR, toMs });
const rowOf = (b: ReturnType<typeof spreadTableOf>, k: string) => b.table.rows.find((r) => `${r.venue}|${r.coin}` === k);

describe('SPREAD_REGISTERED is the registered method, frozen', () => {
  it('pins every field', () => {
    expect(SPREAD_REGISTERED).toEqual({
      instrument: 'structural_snapshots.spread_bps · oi-snapshot-sampler hourly best bid/ask · mean of hourly samples · round trip = bps ÷ 100',
      windowMs: 28 * 86_400_000,
      hourMs: 3_600_000,
      minSamples: 24,
      minShare: 0.5,
      bpsPerPct: 100,
    });
    expect(Object.isFrozen(SPREAD_REGISTERED)).toBe(true);
  });
  it('its hour is the sampler\'s bucket, and the built table names the registered instrument and its window', () => {
    expect(SPREAD_REGISTERED.hourMs).toBe(OI_BUCKET_MS);
    const b = spreadTableOf(hourly('BINANCE', 'BTC', 672, 3), W28);
    expect(b.table.instrument).toBe(SPREAD_REGISTERED.instrument);
    expect(b.table.window).toEqual(W28);
  });
});

describe('M1: roundTripPct = mean(spread_bps) ÷ 100', () => {
  it('a constant spread of 5 bps is a 0.05 % round trip', () => {
    expect(rowOf(spreadTableOf(hourly('BINANCE', 'BTC', 672, 5), W28), 'BINANCE|BTC')?.roundTripPct).toBe(0.05);
  });
  it('the mean of every sample, not one of them: 2, 4, 6, 12 bps → 6 bps → 0.06 %', () => {
    const b = spreadTableOf(hourly('BINANCE', 'ETH', 672, [2, 4, 6, 12]), W28);
    expect(rowOf(b, 'BINANCE|ETH')?.roundTripPct).toBe(0.06);
  });
  it('the full spread once: oi-snapshots.ts spreadBps of a bid and ask gives (ask − bid) ÷ mid × 100 %', () => {
    const bid = 99.95, ask = 100.05, bps = spreadBps(bid, ask) as number;
    const b = spreadTableOf(hourly('BINANCE', 'SOL', 672, bps), W28);
    expect(rowOf(b, 'BINANCE|SOL')?.roundTripPct).toBeCloseTo(((ask - bid) / ((ask + bid) / 2)) * 100, 12);
  });
  it('the same samples in any order give byte-identical output, rows in (venue, coin) order', () => {
    const s = [...hourly('BYBIT', 'BTC', 672, [1, 2, 3]), ...hourly('BINANCE', 'ETH', 672, [2.5, 7.25]), ...hourly('BINANCE', 'BTC', 400, 0.7)];
    const a = spreadTableOf(s, W28), b = spreadTableOf(shuffled(s), W28);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    expect(a.table.rows.map((r) => `${r.venue}|${r.coin}`)).toEqual(['BINANCE|BTC', 'BINANCE|ETH', 'BYBIT|BTC']);
  });
});

describe('M2: the window is half-open, [fromMs, toMs)', () => {
  it('a sample at fromMs is in; a sample at toMs is out, counted', () => {
    const w = win(24);
    const s: SpreadSample[] = [...hourly('BINANCE', 'BTC', 24, 4, w.toMs), { venue: 'BINANCE', symbol: 'BTC', ts: w.toMs, spreadBps: 400 }];
    const b = spreadTableOf(s, w);
    expect(s.some((x) => x.ts === w.fromMs)).toBe(true);
    expect(b.counts.samples).toBe(24);
    expect(b.counts.outside).toBe(1);
    expect(rowOf(b, 'BINANCE|BTC')?.roundTripPct).toBe(0.04);
  });
  it('a sample one hour before fromMs is out', () => {
    const w = win(24);
    const b = spreadTableOf(hourly('BINANCE', 'BTC', 25, 4, w.toMs), w);
    expect(b.counts.samples).toBe(24);
    expect(b.counts.outside).toBe(1);
  });
  it('a window off the hour, empty or reversed is refused (the CLI refuses it as bad arguments)', () => {
    expect(windowRefusal({ fromMs: TO - HOUR + 1, toMs: TO })).toMatch(/whole hours/);
    expect(windowRefusal({ fromMs: TO, toMs: TO })).toMatch(/empty/);
    expect(windowRefusal({ fromMs: TO, toMs: TO - HOUR })).toMatch(/empty/);
    expect(windowRefusal(W28)).toBeNull();
    expect(() => spreadTableOf([], { fromMs: TO, toMs: TO })).toThrow(RangeError);
  });
});

describe('M3: the floor, max(24, ⌈0.5 × window hours⌉)', () => {
  it('the 24 term binds under 48 hours, the share term over it, rounded up', () => {
    expect(floorOf(win(24))).toBe(24);
    expect(floorOf(win(47))).toBe(24);
    expect(floorOf(win(48))).toBe(24);
    expect(floorOf(win(49))).toBe(25);
    expect(floorOf(win(51))).toBe(26);
    expect(floorOf(win(100))).toBe(50);
    expect(floorOf(W28)).toBe(336);
  });
  it('24-hour window: 24 samples are a row, 23 are belowFloor with their count', () => {
    const w = win(24);
    const b = spreadTableOf([...hourly('BINANCE', 'AAA', 24, 4, w.toMs), ...hourly('BINANCE', 'BBB', 23, 4, w.toMs)], w);
    expect(rowOf(b, 'BINANCE|AAA')?.roundTripPct).toBe(0.04);
    expect(rowOf(b, 'BINANCE|BBB')).toBeUndefined();
    expect(b.belowFloor).toEqual([{ venue: 'BINANCE', coin: 'BBB', samples: 23 }]);
  });
  it('28-day window: 336 samples are a row, 335 are belowFloor, and the gate reads it as no row', () => {
    const b = spreadTableOf([...hourly('BINANCE', 'AAA', 336, 4), ...hourly('BINANCE', 'BBB', 335, 4)], W28);
    expect(b.floor).toBe(336);
    expect(rowOf(b, 'BINANCE|AAA')).toBeDefined();
    expect(b.belowFloor).toEqual([{ venue: 'BINANCE', coin: 'BBB', samples: 335 }]);
    expect(b.table.rows.some((r) => r.coin === 'BBB')).toBe(false);
  });
});

describe('M4: rows that are not samples are skipped and counted', () => {
  it('each reason is counted, the mean ignores them, NULL is counted apart, and a key read only as NULL is belowFloor with 0', () => {
    const w = win(24);
    const s: SpreadSample[] = [
      ...hourly('BINANCE', 'AAA', 24, 4, w.toMs),
      { venue: '', symbol: 'AAA', ts: w.toMs - HOUR, spreadBps: 900 },
      { venue: 'BINANCE', symbol: null, ts: w.toMs - HOUR, spreadBps: 900 },
      { venue: 'BINANCE', symbol: 'AAA', ts: w.toMs - HOUR + 1, spreadBps: 900 },
      { venue: 'BINANCE', symbol: 'AAA', ts: -HOUR, spreadBps: 900 },
      { venue: 'BINANCE', symbol: 'AAA', ts: '0x10', spreadBps: 900 },
      { venue: 'BINANCE', symbol: 'CCC', ts: w.toMs - HOUR, spreadBps: Number.NaN },
      { venue: 'BINANCE', symbol: 'CCC', ts: w.toMs - 2 * HOUR, spreadBps: Number.POSITIVE_INFINITY },
      { venue: 'BINANCE', symbol: 'CCC', ts: w.toMs - 3 * HOUR, spreadBps: '0x1' },
      ...hourly('BINANCE', 'DDD', 5, null, w.toMs),
    ];
    const b = spreadTableOf(s, w);
    expect(b.counts.bad).toEqual({ venue: 1, symbol: 1, ts: 3, spread: 3 });
    expect(b.counts.nulls).toBe(5);
    expect(b.counts.samples).toBe(24);
    expect(b.counts.read).toBe(s.length);
    expect(rowOf(b, 'BINANCE|AAA')?.roundTripPct).toBe(0.04);
    expect(b.belowFloor).toEqual([{ venue: 'BINANCE', coin: 'DDD', samples: 0 }]);
    expect(b.table.rows.some((r) => r.coin === 'CCC') || b.belowFloor.some((r) => r.coin === 'CCC')).toBe(false);
  });
  it('the driver\'s forms are read: an int8 string ts and a strict-decimal string spread', () => {
    const w = win(24);
    const s = hourly('BINANCE', 'AAA', 24, 4, w.toMs).map((x) => ({ ...x, ts: String(x.ts), spreadBps: '4.0' }));
    const b = spreadTableOf(s, w);
    expect(b.counts.samples).toBe(24);
    expect(rowOf(b, 'BINANCE|AAA')?.roundTripPct).toBe(0.04);
  });
});

describe('M5, M6 and the token', () => {
  it('a (venue, symbol, ts) read twice is FAIL, exit 1, whatever its spread', () => {
    const w = win(24);
    for (const dupBps of [4, null]) {
      const b = spreadTableOf([...hourly('BINANCE', 'AAA', 24, 4, w.toMs), { venue: 'BINANCE', symbol: 'AAA', ts: w.toMs - HOUR, spreadBps: dupBps }], w);
      expect(b.duplicates).toEqual([`BINANCE|AAA|${w.toMs - HOUR}`]);
      const t = spreadVerdictOf(b, ['BINANCE|AAA']);
      expect(t.verdict).toBe('FAIL');
      expect(t.code).toBe(1);
      expect(t.line).toMatch(new RegExp(`^${TOKEN}=FAIL — 1 \\(venue, symbol, ts\\) read more than once`));
    }
  });
  it('an empty window is INDETERMINATE, exit 3, named', () => {
    const t = spreadVerdictOf(spreadTableOf([], W28));
    expect([t.verdict, t.code]).toEqual(['INDETERMINATE', 3]);
    expect(t.cases[0]).toMatch(/is empty: no non-NULL spread_bps sample/);
    const nulls = spreadVerdictOf(spreadTableOf(hourly('BINANCE', 'AAA', 672, null), W28));
    expect(nulls.verdict).toBe('INDETERMINATE');
  });
  it('samples but no row is INDETERMINATE: the floor, named', () => {
    const t = spreadVerdictOf(spreadTableOf(hourly('BINANCE', 'AAA', 10, 4), W28));
    expect(t.verdict).toBe('INDETERMINATE');
    expect(t.cases).toEqual(['no (venue, coin) reaches the floor of 336 samples in [2027-01-04T00:00:00.000Z, 2027-02-01T00:00:00.000Z)']);
  });
  it('a negative mean is refused, no row; a single crossed-book sample is kept', () => {
    const w = win(24);
    const b = spreadTableOf([...hourly('BINANCE', 'NEG', 24, -1, w.toMs), ...hourly('BINANCE', 'MIX', 24, [-1, 5], w.toMs)], w);
    expect(b.refused).toEqual([{ venue: 'BINANCE', coin: 'NEG', samples: 24, why: 'mean spread_bps -1 is not a cost ≥ 0' }]);
    expect(rowOf(b, 'BINANCE|NEG')).toBeUndefined();
    expect(rowOf(b, 'BINANCE|MIX')?.roundTripPct).toBe(0.02);
    expect(spreadVerdictOf(b, ['BINANCE|NEG']).cases).toEqual(['1 refused: BINANCE|NEG (mean spread_bps -1 is not a cost ≥ 0)']);
  });
  it('OK needs a row for every --coins key; each missing key is named with its case', () => {
    const b = spreadTableOf([...hourly('BINANCE', 'AAA', 672, 4), ...hourly('BINANCE', 'BBB', 100, 4), ...hourly('BYBIT', 'AAA', 672, 4)], W28);
    const ok = spreadVerdictOf(b, ['BINANCE|AAA', 'BYBIT|AAA']);
    expect([ok.verdict, ok.code]).toEqual(['OK', 0]);
    expect(ok.line).toMatch(new RegExp(`^${TOKEN}=OK — 2 rows over 2 venues, every one of 2 --coins keys has a row`));
    const ind = spreadVerdictOf(b, ['BINANCE|AAA', 'BINANCE|BBB', 'BINANCE|ZZZ']);
    expect([ind.verdict, ind.code]).toEqual(['INDETERMINATE', 3]);
    expect(ind.cases).toEqual(['1 under the floor of 336 samples: BINANCE|BBB (100)', '1 absent (no row read in the window): BINANCE|ZZZ']);
    expect(spreadVerdictOf(b).verdict).toBe('OK');
  });
});

describe('the gate takes the built table (T7 gateRound on its self-test round)', () => {
  const built = (coins: Array<[string, string]>) =>
    spreadTableOf(coins.flatMap(([v, c]) => hourly(v, c, 672, 5, FX_DAY0)), { fromMs: FX_DAY0 - 28 * DAY_MS, toMs: FX_DAY0 });
  it('no `spreads:` refusal: the round is DECIDED, the challenger PROMOTED, and the ledger names the instrument and window', () => {
    const b = built([['BINANCE', 'AAA'], ['BYBIT', 'AAA']]);
    const r = gateRound({ ...fixtureRound(), spreads: b.table }, FX_DEPS);
    expect(r.reason ?? '').not.toMatch(/^spreads:/);
    expect(r.verdict).toBe('DECIDED');
    expect(r.decisions.filter((d) => d.kind === 'PROMOTE')).toHaveLength(1);
    const round = r.ledger.find((x) => x.kind === 'ROUND') as RoundRecord;
    expect(round.spreads).toEqual({ instrument: SPREAD_REGISTERED.instrument, window: { fromMs: FX_DAY0 - 28 * DAY_MS, toMs: FX_DAY0 }, rows: 2 });
  });
  it('a coin the table lacks is INDETERMINATE (spread) for the look, never a refused round', () => {
    const r = gateRound({ ...fixtureRound(), spreads: built([['BYBIT', 'AAA']]).table }, FX_DEPS);
    expect(r.verdict).toBe('DECIDED');
    expect(r.decisions.some((d) => d.kind === 'INDETERMINATE' && d.cause === 'spread')).toBe(true);
    expect(r.decisions.some((d) => d.kind === 'PROMOTE')).toBe(false);
  });
});

describe('the CLI (spread-table-run.ts)', () => {
  const NOW = TO + 17 * 60_000;
  const deps = (rows: Array<Record<string, unknown>> | Error | null, nowMs = NOW) => {
    const log: string[] = [], writes: Array<[string, string]> = [], calls: Array<[string, readonly unknown[]]> = [];
    const d: RunDeps = {
      nowMs, log: (l) => log.push(l), writeFile: (p, t) => writes.push([p, t]),
      query: rows === null ? null : async (sql, params) => { calls.push([sql, params]); if (rows instanceof Error) throw rows; return rows; },
    };
    return { d, log, writes, calls };
  };
  const full = pgRows([...hourly('BINANCE', 'AAA', 672, 4), ...hourly('BINANCE', 'BBB', 30, 4), ...hourly('BYBIT', 'AAA', 672, [2, 6])]);
  it('one SELECT of venue, symbol, ts and spread_bps over [now on the hour − 28 d, now on the hour), no outcome column', async () => {
    const x = deps(full);
    expect(await spreadRun([], x.d)).toBe(0);
    expect(SPREAD_SQL).toBe('SELECT venue, symbol, ts, spread_bps FROM structural_snapshots WHERE ts >= $1 AND ts < $2');
    expect(SPREAD_SQL).not.toMatch(/outcome/i);
    expect(x.calls).toEqual([[SPREAD_SQL, [TO - 28 * DAY_MS, TO]]]);
    expect(x.log[x.log.length - 1]).toMatch(new RegExp(`^${TOKEN}=OK — 2 rows over 2 venues, no --coins asked`));
  });
  it('OK writes --out (the table the gate takes as `spreads`), and the token is the last line', async () => {
    const x = deps(full);
    expect(await spreadRun(['--to', new Date(TO).toISOString(), '--coins', 'BINANCE|AAA,BYBIT|AAA', '--out', '/x/spreads.json'], x.d)).toBe(0);
    expect(x.writes).toHaveLength(1);
    const j = JSON.parse(x.writes[0][1]);
    expect(j.spreads).toEqual({ instrument: SPREAD_REGISTERED.instrument, window: { fromMs: TO - 28 * DAY_MS, toMs: TO }, rows: [
      { venue: 'BINANCE', coin: 'AAA', roundTripPct: 0.04 }, { venue: 'BYBIT', coin: 'AAA', roundTripPct: 0.04 }] });
    expect(j.belowFloor).toEqual([{ venue: 'BINANCE', coin: 'BBB', samples: 30 }]);
    expect(x.log[x.log.length - 1]).toMatch(new RegExp(`^${TOKEN}=OK`));
    expect(x.log.filter((l) => l.startsWith(`${TOKEN}=`))).toHaveLength(1);
  });
  it('a --coins key under the floor or absent is INDETERMINATE, exit 3, each named, and nothing is written', async () => {
    const x = deps(full);
    expect(await spreadRun(['--coins', 'BINANCE|AAA,BINANCE|BBB,BINANCE|ZZZ', '--out', '/x/s.json'], x.d)).toBe(3);
    expect(x.writes).toHaveLength(0);
    expect(x.log[x.log.length - 1]).toBe(`${TOKEN}=INDETERMINATE — 1 under the floor of 336 samples: BINANCE|BBB (30); 1 absent (no row read in the window): BINANCE|ZZZ; nothing written`);
  });
  it('a failed read is INDETERMINATE, exit 3: no store, a thrown query', async () => {
    const none = deps(null);
    expect(await spreadRun([], none.d)).toBe(3);
    expect(none.log[none.log.length - 1]).toMatch(/=INDETERMINATE — the read failed: no store/);
    const thrown = deps(new Error('connection refused'));
    expect(await spreadRun([], thrown.d)).toBe(3);
    expect(thrown.log[thrown.log.length - 1]).toMatch(/=INDETERMINATE — the read failed: connection refused/);
  });
  it('an empty window is INDETERMINATE; a duplicate key is FAIL', async () => {
    const empty = deps([]);
    expect(await spreadRun([], empty.d)).toBe(3);
    const dup = deps([...full, full[0]]);
    expect(await spreadRun(['--out', '/x/s.json'], dup.d)).toBe(1);
    expect(dup.writes).toHaveLength(0);
  });
  it('bad arguments are FAIL, exit 1, and never read the store', async () => {
    for (const argv of [
      ['--to', new Date(TO + 60_000).toISOString()], ['--to', String(TO + HOUR)], ['--to', 'yesterday'], ['--to', '0'],
      ['--coins', 'BTC'], ['--coins', 'BINANCE|AAA,'], ['--coins'], ['--out'], ['--venue', 'BINANCE'], ['--to', String(TO), '--to', String(TO)],
      ['--self-test', '--to', String(TO)],
    ]) {
      const x = deps(full);
      expect(await spreadRun(argv, x.d), argv.join(' ')).toBe(1);
      expect(x.calls).toHaveLength(0);
      expect(x.log[x.log.length - 1]).toMatch(new RegExp(`^${TOKEN}=FAIL — bad arguments: `));
    }
  });
  it('--to in epoch ms on an earlier hour moves the window', async () => {
    const x = deps(full);
    await spreadRun(['--to', String(TO - HOUR)], x.d);
    expect(x.calls[0][1]).toEqual([TO - HOUR - 28 * DAY_MS, TO - HOUR]);
  });
  it('an ISO --to with no zone designator is FAIL (it would read as host-local time); Z or ±hh:mm is that instant', async () => {
    for (const raw of ['2026-12-09T21:00:00', '2026-12-09T21:00:00.000', '2026-12-09T21:00']) {
      const x = deps(full);
      expect(await spreadRun(['--to', raw], x.d), raw).toBe(1);
      expect(x.calls).toHaveLength(0);
      expect(x.log[x.log.length - 1]).toMatch(new RegExp(`^${TOKEN}=FAIL — bad arguments: --to ${raw} `));
    }
    const at = Date.UTC(2026, 11, 9, 21);
    for (const [raw, ms] of [['2026-12-09T21:00:00Z', at], ['2026-12-10T05:00:00+08:00', at], ['2026-12-09T20:00:00-01:00', at]] as const) {
      const x = deps(full);
      await spreadRun(['--to', raw], x.d);
      expect(x.calls[0]?.[1], raw).toEqual([ms - 28 * DAY_MS, ms]);
    }
  });
});

describe('the self-test is hermetic and two-way', () => {
  it('passes as shipped', () => {
    const t = spreadSelfTest();
    expect(t.ok).toBe(true);
    expect(t.lines.every((l) => l.startsWith('ok '))).toBe(true);
  });
  it('fails without the floor check', () => {
    const t = spreadSelfTest({ rules: { ...SPREAD_REGISTERED, minSamples: 0, minShare: 0 } });
    expect(t.ok).toBe(false);
    expect(t.lines.filter((l) => l.startsWith('FAIL')).join('\n')).toMatch(/under the floor/);
  });
  it('fails when the token ignores what the build found', () => {
    const t = spreadSelfTest({ verdictOf: () => ({ verdict: 'OK', code: 0, line: `${TOKEN}=OK — x`, cases: [] }) });
    expect(t.ok).toBe(false);
  });
  it('the CLI: a failing self-test is FAIL, exit 1, naming the failed checks, and never reads the store', async () => {
    const log: string[] = [];
    let read = 0;
    const code = await spreadRun(['--self-test'], {
      nowMs: TO, log: (l) => log.push(l), writeFile: () => undefined, query: async () => { read++; return []; },
      selfTest: () => ({ ok: false, lines: ['ok one', 'FAIL two'] }),
    });
    expect(code).toBe(1);
    expect(read).toBe(0);
    expect(log.slice(-2)).toEqual(['SPREAD_TABLE_SELFTEST=FAIL', `${TOKEN}=FAIL — self-test: 1 of 2 checks fail (FAIL two)`]);
  });
  it('the CLI: --self-test prints SPREAD_TABLE_VERDICT=OK last, exit 0, with no store', { timeout: 120_000 }, () => {
    const tsx = join(ROOT, 'node_modules', '.bin', 'tsx'), cli = join(ROOT, 'src', 'scripts', 'expectancy', 'spread', 'spread-table-run.ts');
    const env = { ...process.env };
    delete env.DATABASE_URL;
    const r = spawnSync(tsx, [cli, '--self-test'], { cwd: ROOT, encoding: 'utf8', env });
    const lines = r.stdout.trim().split('\n');
    expect(r.status, r.stderr).toBe(0);
    expect(lines[lines.length - 2]).toBe('SPREAD_TABLE_SELFTEST=PASS');
    expect(lines[lines.length - 1]).toMatch(new RegExp(`^${TOKEN}=OK — self-test: (\\d+) of \\1 checks hold$`));
  });
});
