// AOE-EXPECTANCY-BENCH-W1 CH1 — the bench's own contract on synthetic numbers.
//   AC1.1 import identity · AC1.2 the golden fixture through the bench's entry point · the input windows ·
//   AC1.5 simulator known answers · AC1.6 the random arm, stratum-proportional by construction, seeded.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const state = vi.hoisted(() => ({ perturb: false }));
vi.mock('../../src/tools/get-trade-call.js', async (orig) => {
  const m = await orig<typeof import('../../src/tools/get-trade-call.js')>();
  return {
    ...m,
    computeIndicatorScores: (i: Parameters<typeof m.computeIndicatorScores>[0]) => {
      const s = m.computeIndicatorScores(i);
      return state.perturb ? { ...s, rsiScore: 100, emaScore: 100, fundingScore: 80, oiScore: 60, volumeScore: 100, rsiScorePre: 100 } : s;
    },
  };
});

import { emptyGrid, finishGrid, type Grid } from '../../src/scripts/regime-diag/archive.js';
import { bracketById, kOf } from '../../src/scripts/expectancy/brackets.js';
import { versusBaseline, type Trade } from '../../src/scripts/expectancy/expectancy.js';
import { scoreDecision } from '../../src/scripts/expectancy/bench/bench-score.js';
import { candlesAt, formingBar, inputsAt, tfBars, FUNDING_ANNUALIZATION, type DecisionInputs } from '../../src/scripts/expectancy/bench/bench-window.js';
import { barriersOf, entryPrice, fundingPaidPct, pathIndex, simulateEntry, toTrade } from '../../src/scripts/expectancy/bench/bench-sim.js';
import { drawRandom, stratumKey } from '../../src/scripts/expectancy/bench/bench-random.js';
import { applyServedFlags, dayGrid, gridOf, SERVED_FLAGS } from '../../src/scripts/expectancy/bench/bench-spec.js';
import type { CoinData, FundingSeries } from '../../src/scripts/expectancy/bench/bench-archive.js';
import { GOLDEN_NOW_MS, GOLDEN_COIN, GOLDEN_TIMEFRAME, goldenCandles, goldenAssetContext } from '../fixtures/candle-basis-golden-inputs.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const MIN = 60_000;
const DAY = 86_400_000;
const T0 = Date.UTC(2021, 0, 1);
const FLAG_KEYS = Object.keys(SERVED_FLAGS);

/** A synthetic 1 m grid: `n` minutes from T0, every bar flat at `px` with volume 1 unless `fill` says otherwise. */
function grid(n: number, px = 100, fill?: (i: number) => [number, number, number, number, number] | null): Grid {
  const g = emptyGrid({ t0Ms: T0, n });
  for (let i = 0; i < n; i++) {
    const r = fill ? fill(i) : [px, px, px, px, 1] as [number, number, number, number, number];
    if (r === null) continue;
    [g.O[i], g.H[i], g.L[i], g.C[i], g.V[i]] = r;
    g.has[i] = 1;
  }
  return finishGrid(g);
}
const series = (pts: Array<[number, number]>): FundingSeries => ({ ms: Float64Array.from(pts.map((p) => p[0])), rate: Float64Array.from(pts.map((p) => p[1])), rejected: 0 });

describe('AC1.2 — the golden fixture through the bench entry point equals the served path byte for byte', () => {
  let prior: Record<string, string | undefined>;
  beforeEach(() => { prior = applyServedFlags(process.env, Object.fromEntries(FLAG_KEYS.map((k) => [k, null]))); state.perturb = false; });
  afterEach(() => { applyServedFlags(process.env, prior as Record<string, string | null>); state.perturb = false; });

  const goldenInputs = (): DecisionInputs => {
    const ctx = goldenAssetContext();
    return {
      coin: GOLDEN_COIN, timeframe: GOLDEN_TIMEFRAME, nowMs: GOLDEN_NOW_MS, candles: goldenCandles(),
      fundingRate: ctx.funding, fundingRateAnnualized: ctx.fundingAnnualized, openInterest: ctx.openInterest, prevDayPx: ctx.prevDayPx,
      fundingZScore: null,
    };
  };

  it('every case of get-trade-call-golden-preclosedbar.json: call, confidence, price, regime', () => {
    const raw = JSON.parse(readFileSync(join(HERE, '..', 'fixtures', 'get-trade-call-golden-preclosedbar.json'), 'utf8'));
    const cases = Array.isArray(raw) ? raw : [raw];
    expect(cases.length).toBeGreaterThan(0);
    for (const golden of cases) {
      const d = scoreDecision(goldenInputs());
      expect(d).not.toBeNull();
      const bench = JSON.stringify({ call: d!.signal, confidence: d!.confidence, price: d!.price, regime: d!.regime });
      const served = JSON.stringify({ call: golden.call, confidence: golden.confidence, price: golden.price, regime: golden.regime });
      expect(bench).toBe(served);
    }
  });

  it('AC1.1 — a test double that perturbs computeIndicatorScores changes the bench output (a copy would not)', () => {
    const before = scoreDecision(goldenInputs());
    state.perturb = true;
    const after = scoreDecision(goldenInputs());
    expect(after).not.toBeNull();
    expect(JSON.stringify(after)).not.toBe(JSON.stringify(before));
    expect(after!.signal).toBe('BUY');
  });
});

describe('the input window at decision time t (R0 rows)', () => {
  it('candles: bars with open in [t − 100·I, t], the bar in progress built from the 1 m bars before t', () => {
    const g = grid(3 * 1440, 100, (i) => [100 + i, 101 + i, 99 + i, 100.5 + i, 2]);
    const tb = tfBars(g, '1h');
    const m = 2 * 1440 + 5; // day 2, 00:05
    const cs = candlesAt(g, tb, m);
    expect(cs.length).toBe(49);
    expect(cs[cs.length - 1].time).toBe(T0 + 2 * DAY);
    expect(cs[cs.length - 1]).toEqual({ open: 100 + 2880, high: 101 + 2884, low: 99 + 2880, close: 100.5 + 2884, volume: 10, time: T0 + 2 * DAY });
    expect(cs[0].time).toBe(T0);
    const big = grid(10 * 1440, 100);
    const w = candlesAt(big, tfBars(big, '1h'), 9 * 1440 + 5);
    expect(w.length).toBe(100);
    expect(w[0].time).toBe(T0 + 9 * DAY - 99 * 3_600_000);
  });

  it('on a bar boundary the window is the 99 bars before it: the REST call lands seconds after the minute (startTime = t + δ − 100·I)', () => {
    const big = grid(10 * 1440, 100);
    const b = candlesAt(big, tfBars(big, '1h'), 9 * 1440); // 00:00, a 1h boundary: no 1 m bar of the new hour has closed
    expect(b.length).toBe(99);
    expect(b[0].time).toBe(T0 + 9 * DAY - 99 * 3_600_000);
    expect(b[b.length - 1].time).toBe(T0 + 9 * DAY - 3_600_000);
    const one = candlesAt(big, tfBars(big, '1m'), 9 * 1440 + 7); // 1m: every minute is a boundary
    expect(one.length).toBe(99);
    expect(one[0].time).toBe(T0 + (9 * 1440 + 7 - 99) * MIN);
  });

  it('a bar with no 1 m row is absent; the bar in progress with no closed 1 m bar is absent', () => {
    const g = grid(3 * 1440, 100, (i) => (i >= 60 && i < 120 ? null : [100, 100, 100, 100, 1]));
    const cs = candlesAt(g, tfBars(g, '1h'), 2 * 1440 + 5);
    expect(cs.some((c) => c.time === T0 + 3_600_000)).toBe(false);
    expect(formingBar(g, 60, 2 * 1440)).toBeNull();
  });

  it('funding = last settlement within 8 h (else 0), annualized ×1095; OI = last metrics row within 1 h (else 0); prevDayPx = 1 m open at t − 24 h (else 0)', () => {
    const g = grid(3 * 1440, 100, (i) => [100 + i, 100 + i, 100 + i, 100 + i, 1]);
    const t = T0 + 2 * DAY + 5 * MIN;
    const cd: CoinData = {
      coin: 'BTC', sym: 'BTCUSDT', endMs: T0 + 3 * DAY, grid: g,
      funding: series([[T0 + 2 * DAY - 8 * 3_600_000, 0.0003], [T0 + 2 * DAY, 0.0001]]),
      oi: { ms: Float64Array.from([t - 30 * MIN]), oi: Float64Array.from([1234]), rejected: 0 },
      files: { klines: 0, funding: 0, metrics: 0 },
    };
    const d = inputsAt(cd, tfBars(g, '1h'), 2 * 1440 + 5);
    expect(d.nowMs).toBe(t);
    expect(d.fundingRate).toBe(0.0001);
    expect(d.fundingRateAnnualized).toBe(0.0001 * FUNDING_ANNUALIZATION);
    expect(d.openInterest).toBe(1234);
    expect(d.prevDayPx).toBe(100 + 1440 + 5);
    expect(d.fundingZScore).toBeNull();
    const stale = inputsAt({ ...cd, funding: series([[t - 9 * 3_600_000, 0.0002]]), oi: { ms: Float64Array.from([t - 2 * 3_600_000]), oi: Float64Array.from([5]), rejected: 0 } }, tfBars(g, '1h'), 2 * 1440 + 5);
    expect(stale.fundingRate).toBe(0);
    expect(stale.openInterest).toBe(0);
    const early = inputsAt(cd, tfBars(g, '1h'), 1000);
    expect(early.prevDayPx).toBe(0);
  });

  it('the decision grid is the promoted seed lane: 1h at :05, 3m at 1,4,…, 1d at 00:05', () => {
    expect(dayGrid(gridOf('1h')!).slice(0, 2)).toEqual([5, 65]);
    expect(dayGrid(gridOf('3m')!).length).toBe(480);
    expect(dayGrid(gridOf('1d')!)).toEqual([5]);
  });
});

describe('AC1.5 — simulator known answers on synthetic paths', () => {
  const S2 = bracketById('S2@4h')!;
  const flatThen = (moves: Record<number, [number, number, number, number]>) =>
    grid(2 * 1440, 100, (i) => { const r = moves[i]; return r ? [r[0], r[1], r[2], r[3], 1] : [100, 100, 100, 100, 1]; });
  const m = 600;
  const end = T0 + 10 * DAY;
  const fixed = barriersOf(S2, null)!;

  it(`target · stop · both · timeout (mark), long and short (bracket ${S2.id}: stop ${S2.stop} %, target ${S2.target} %)`, () => {
    const up = flatThen({ [m + 10]: [100, 100 + S2.target + 0.01, 100, 100] });
    const down = flatThen({ [m + 10]: [100, 100, 100 - S2.target - 0.01, 100] });
    const both = flatThen({ [m + 10]: [100, 100 + S2.target + 0.01, 100 - S2.target - 0.01, 100] });
    const drift = flatThen({ [m + fixed.holdMin - 1]: [100, 100.3, 100, 100.3] });
    const run = (g: Grid, side: 'long' | 'short') => simulateEntry(pathIndex(g), null, m, side, fixed, end);
    expect(run(up, 'long')).toMatchObject({ kind: 'target', exitIdx: m + 10 });
    expect(run(up, 'short')).toMatchObject({ kind: 'stop', exitIdx: m + 10 });
    expect(run(down, 'long')).toMatchObject({ kind: 'stop' });
    expect(run(down, 'short')).toMatchObject({ kind: 'target' });
    expect(run(both, 'long')).toMatchObject({ kind: 'both' });
    expect(run(both, 'short')).toMatchObject({ kind: 'both' });
    const tl = run(drift, 'long'), ts = run(drift, 'short');
    expect(tl).toMatchObject({ kind: 'timeout' });
    expect(typeof tl === 'object' && tl.markPct).toBeCloseTo(0.3, 10);
    expect(typeof ts === 'object' && ts.markPct).toBeCloseTo(-0.3, 10);
  });

  it('the hold boundary: a touch on the hold\'s last bar counts; one bar later is a timeout', () => {
    const last = flatThen({ [m + fixed.holdMin - 1]: [100, 100 + S2.target + 0.01, 100, 100] });
    const after = flatThen({ [m + fixed.holdMin]: [100, 100 + S2.target + 0.01, 100, 100] });
    expect(simulateEntry(pathIndex(last), null, m, 'long', fixed, end)).toMatchObject({ kind: 'target' });
    expect(simulateEntry(pathIndex(after), null, m, 'long', fixed, end)).toMatchObject({ kind: 'timeout' });
  });

  it('the T_DIAG_END cut: a hold ending after it is not in the corpus; one ending on it is', () => {
    const g = flatThen({});
    const t = T0 + m * MIN;
    expect(simulateEntry(pathIndex(g), null, m, 'long', fixed, t + fixed.holdMin * MIN - MIN)).toBe('after_t_diag_end');
    expect(simulateEntry(pathIndex(g), null, m, 'long', fixed, t + fixed.holdMin * MIN)).toMatchObject({ kind: 'timeout' });
  });

  it('a missing minute on the path drops the entry (path_gap); no entry price drops it (no_entry_price)', () => {
    const gap = grid(2 * 1440, 100, (i) => (i === m + 7 ? null : [100, 100, 100, 100, 1]));
    expect(simulateEntry(pathIndex(gap), null, m, 'long', fixed, end)).toBe('path_gap');
    const noPx = grid(2 * 1440, 100, (i) => (i === m - 1 ? null : [100, 100, 100, 100, 1]));
    expect(entryPrice(noPx, m)).toBeNull();
    expect(simulateEntry(pathIndex(noPx), null, m, 'long', fixed, end)).toBe('no_entry_price');
  });

  it('fundingR by side: a positive rate is paid by the long (+) and received by the short (−); settlements in (t, exit)', () => {
    const g = flatThen({});
    const t = T0 + m * MIN;
    const f = series([[t, 0.01], [t + 60 * MIN, 0.0002], [t + 2 * 60 * MIN, -0.0001], [t + fixed.holdMin * MIN, 0.05]]);
    const pct = 0.0001 * 100;
    expect(fundingPaidPct(f, 'long', t, t + fixed.holdMin * MIN)).toBeCloseTo(pct, 12);
    expect(fundingPaidPct(f, 'short', t, t + fixed.holdMin * MIN)).toBeCloseTo(-pct, 12);
    const long = simulateEntry(pathIndex(g), f, m, 'long', fixed, end);
    const short = simulateEntry(pathIndex(g), f, m, 'short', fixed, end);
    if (typeof long === 'string' || typeof short === 'string') throw new Error('dropped');
    const tl = toTrade(long, S2, 'BINANCE', 'BTC', 'long', 0.02, t), tsh = toTrade(short, S2, 'BINANCE', 'BTC', 'short', 0.02, t);
    expect(tl.fundingR).toBeCloseTo(pct / S2.stop, 12);
    expect(tsh.fundingR).toBeCloseTo(-pct / S2.stop, 12);
    expect(tl.k).toBe(kOf(S2));
    expect(tl.stopPct).toBe(S2.stop);
    const hit = flatThen({ [m + 60]: [100, 100 + S2.target + 0.01, 100, 100] });
    const early = simulateEntry(pathIndex(hit), f, m, 'long', fixed, end);
    expect(early).toMatchObject({ kind: 'target', exitIdx: m + 60 });
    expect(typeof early === 'object' && early.fundingPct).toBeCloseTo(0.0002 * 100, 12);
  });

  it('a funding archive with a hole inside the hold drops the entry (funding_gap)', () => {
    const t = T0 + m * MIN;
    const f = series([[t - 60 * MIN, 0.0001], [t + fixed.holdMin * MIN + 9 * 3_600_000, 0.0001]]);
    expect(simulateEntry(pathIndex(flatThen({})), f, m, 'long', fixed, end)).toBe('funding_gap');
  });

  it('a σ bracket prices its barriers from σ_1h × √hold (labeler.ts); no σ, no barrier', () => {
    const X2 = bracketById('X2@4h')!;
    const b = barriersOf(X2, 0.005)!;
    expect(b.stopPct).toBeCloseTo(X2.stop * 0.005 * Math.sqrt(4) * 100, 12);
    expect(b.targetPct).toBeCloseTo(X2.target * 0.005 * Math.sqrt(4) * 100, 12);
    expect(barriersOf(X2, null)).toBeNull();
  });
});

describe('AC1.6 — the random arm: stratum-proportional by construction, seeded, reproducible', () => {
  const S2 = bracketById('S2@0.5h')!;
  const b = barriersOf(S2, null)!;
  const days = 25;
  const g = grid(days * 1440 + 2000, 100, (i) => {
    const w = Math.sin(i / 7) * 0.8 + Math.sin(i / 131) * 1.7;
    const c = 100 + w;
    return [c, c + 0.4 + ((i * 13) % 7) / 10, c - 0.4 - ((i * 11) % 5) / 10, c, 1];
  });
  const px = pathIndex(g);
  const grid1h = dayGrid(gridOf('1h')!);

  function study(m: number, seed: string) {
    const cell: Trade[] = [], random: Trade[] = [];
    const strata: Array<{ key: string; nCell: number; pool: Int32Array; side: 'long' | 'short'; coin: string }> = [];
    for (let d = 0; d < days; d++) {
      for (const [coin, side] of [['BTC', 'long'], ['ETH', 'short']] as const) {
        const calls = grid1h.filter((x, j) => (d + j + (side === 'long' ? 0 : 1)) % 5 === 0).map((x) => d * 1440 + x);
        if (calls.length === 0) continue;
        for (const mm of calls) {
          const r = simulateEntry(px, null, mm, side, b, T0 + days * DAY + DAY);
          if (typeof r === 'string') throw new Error(r);
          cell.push(toTrade(r, S2, 'BINANCE', coin, side, 0.02, T0 + mm * MIN));
        }
        strata.push({ key: stratumKey(T0 + d * DAY, 'BINANCE', coin, side), nCell: calls.length, pool: Int32Array.from(grid1h.map((x) => d * 1440 + x)), side, coin });
      }
    }
    const draws = drawRandom(strata, m, seed);
    for (const s of strata) {
      for (const mm of draws.get(s.key)!) {
        const r = simulateEntry(px, null, mm, s.side, b, T0 + days * DAY + DAY);
        if (typeof r === 'string') throw new Error(r);
        random.push(toTrade(r, S2, 'BINANCE', s.coin, s.side, 0.02, T0 + mm * MIN));
      }
    }
    return { cell, random, strata, draws };
  }

  it('n_random(s) = m · n_cell(s) in every stratum, every draw inside its stratum\'s pool; versusBaseline reads (no stratum refusal)', () => {
    for (const m of [1, 3]) {
      const { cell, random, strata, draws } = study(m, `bench-test|${m}`);
      for (const s of strata) {
        const got = draws.get(s.key)!;
        expect(got.length).toBe(m * s.nCell);
        const pool = new Set(s.pool);
        expect([...got].every((x) => pool.has(x))).toBe(true);
      }
      const v = versusBaseline(cell, random, { minNEff: 0, minDays: 20, B: 200, seed: 7 });
      expect(v.m).toBe(m);
      expect(v.reason).not.toMatch(/stratum|proportional|one arm/);
      expect(['PASS', 'FAIL']).toContain(v.verdict);
    }
  });

  it('the same seed draws the same arm; another seed draws another', () => {
    const a = study(2, 'seed-a'), a2 = study(2, 'seed-a'), c = study(2, 'seed-c');
    const flat = (x: ReturnType<typeof study>) => JSON.stringify([...x.draws.entries()].map(([k, v]) => [k, [...v]]));
    expect(flat(a2)).toBe(flat(a));
    expect(flat(c)).not.toBe(flat(a));
  });

  it('refuses a non-whole m, an empty pool, or a stratum with no cell entry', () => {
    const pool = Int32Array.from([1, 2, 3]);
    expect(() => drawRandom([{ key: 'k', nCell: 1, pool }], 1.5, 's')).toThrow(/m/);
    expect(() => drawRandom([{ key: 'k', nCell: 1, pool: new Int32Array(0) }], 1, 's')).toThrow(/pool/);
    expect(() => drawRandom([{ key: 'k', nCell: 0, pool }], 1, 's')).toThrow(/n_cell/);
  });
});

describe('AC1.6 — eligibility narrows the pool without reading an outcome', () => {
  it('draws only eligible members, from the same seeded stream; an all-ineligible pool throws', () => {
    const pool = Int32Array.from([10, 11, 12, 13, 14, 15]);
    const d = drawRandom([{ key: 's', nCell: 5, pool }], 2, 'seed', (x) => x % 2 === 0).get('s')!;
    expect(d.length).toBe(10);
    expect([...d].every((x) => x % 2 === 0)).toBe(true);
    expect([...drawRandom([{ key: 's', nCell: 5, pool }], 2, 'seed', (x) => x % 2 === 0).get('s')!]).toEqual([...d]);
    expect(() => drawRandom([{ key: 's', nCell: 1, pool }], 1, 'seed', () => false)).toThrow(/eligible/);
  });
});

import { cellSkeletonOf, entriesOf, expectedEmpty, mOf, powerOf, zOf, type CellSkeleton } from '../../src/scripts/expectancy/bench/bench-power.js';

describe('CH2 machinery on synthetic skeletons — m and the powerAt multiple', () => {
  const cellOf = (n: number, days: number, bracket = 'S2@4h'): CellSkeleton =>
    cellSkeletonOf('1h', 'long', bracket, Array.from({ length: n }, (_, i) => [18000 + (i % days), 1, i % 3 === 0 ? 'BTC' : 'ETH'] as const), 0.02);
  it('m is the smallest whole m with Σ q^(m·n(s)) < 0.01', () => {
    const cells: CellSkeleton[] = [cellSkeletonOf('1h', 'long', 'S2@4h', Array.from({ length: 100 }, (_, i) => [18000 + (i % 50), 1, i < 50 ? 'BTC' : 'ETH'] as const), 0.02)];
    expect(cells[0].strata.length).toBe(100);
    expect(entriesOf(cells[0])).toBe(100);
    // 50 days × 2 coins = 100 strata of 1 entry each; q = 0.2 → 100 · 0.2^m < 0.01 ⇔ m ≥ 6 (m = 5 gives 0.032)
    expect(expectedEmpty(cells, () => 0.2, 5)).toBeCloseTo(0.032, 12);
    expect(mOf(cells, () => 0.2).m).toBe(6);
    expect(mOf(cells, () => 0).m).toBe(1);
  });
  it('zOf is the normal quantile', () => {
    expect(zOf(0.975)).toBeCloseTo(1.959964, 5);
    expect(zOf(0.5)).toBeCloseTo(0, 9);
  });
  it('the powerAt multiple falls as the cell grows, and rises with ρ', () => {
    const o = { m: 2, rho: 0, B: 400, seed: 't', slippagePct: 0.02, minDays: 20, deltaR: 0.1 };
    const small = powerOf(cellOf(400, 40), o), big = powerOf(cellOf(8000, 40), o), corr = powerOf(cellOf(8000, 40), { ...o, rho: 0.2 });
    expect(small.multiple).toBeGreaterThan(big.multiple);
    expect(corr.multiple).toBeGreaterThan(big.multiple);
    expect(big.pStar).toBeCloseTo((1 + big.cMean) / 3, 12);
    const again = powerOf(cellOf(400, 40), o);
    expect(again.se).toBe(small.se);
  });
});
