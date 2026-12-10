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

import { iccOf } from '../../src/scripts/expectancy/bench/bench-power.js';

describe('CH2 ρ̂ — the within-UTC-day correlation of random-entry R and its upper 97.5 % bound', () => {
  it('identical values within each day read ρ = 1; a day-free design reads ρ ≤ 0 and an upper bound near 0', () => {
    const same = Array.from({ length: 30 }, (_, d) => Float64Array.from([d, d, d, d, d]));
    expect(iccOf(same, 200, 'icc').rho).toBe(1);
    expect(iccOf(same, 200, 'icc').upper).toBe(1);
    const flat = Array.from({ length: 30 }, () => Float64Array.from([-1, 1, -1, 1]));
    const f = iccOf(flat, 200, 'icc');
    expect(f.rho).toBeCloseTo(-1 / 3, 12); // MSB = 0 → −1/(n0 − 1), n0 = 4
    expect(f.upper).toBe(0);
  });
  it('is seeded: the same seed gives the same bound; fewer than 2 days or no within-day pair refuses', () => {
    const g = Array.from({ length: 40 }, (_, d) => Float64Array.from([d % 3, (d * 7) % 5, (d * 11) % 4]));
    expect(iccOf(g, 300, 's').upper).toBe(iccOf(g, 300, 's').upper);
    expect(() => iccOf([Float64Array.from([1, 2])], 10, 's')).toThrow(/days/);
    expect(() => iccOf([Float64Array.from([1]), Float64Array.from([2])], 10, 's')).toThrow(/within-day/);
  });
});

import { identifiable } from '../../src/scripts/expectancy/bench/bench-spec.js';

describe('CH2 identifiability of ΔE per timeframe', () => {
  it('1d decides once per UTC day (the random arm is the cell itself): not identifiable; 12h and finer are', () => {
    expect(identifiable('1d')).toBe(false);
    for (const tf of ['12h', '8h', '4h', '2h', '1h', '30m', '15m', '5m', '3m', '1m']) expect(identifiable(tf)).toBe(true);
    expect(identifiable('2d')).toBe(false);
  });
});

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { bybitPath, fetchBybitMonth, loadBybitCoin } from '../../src/scripts/expectancy/bench/bench-bybit.js';

describe('CH2 check venue BYBIT — the REST source, paged backward and cached as the archive CoinData', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('pages a month backward by end: rows ascending, deduplicated, inside the month; stops at the month start', async () => {
    const month = Date.UTC(2021, 5, 1), next = Date.UTC(2021, 6, 1);
    const ends: number[] = [];
    // Full pages of 200 back across the month start (hourly stamps from the month end to 5 h before its start).
    const stamps = Array.from({ length: 800 }, (_, i) => next - 1 - i * 3_600_000).filter((t) => t >= month - 5 * 3_600_000);
    vi.stubGlobal('fetch', async (url: string) => {
      const end = Number(new URL(url).searchParams.get('endTime'));
      ends.push(end);
      const page = stamps.filter((t) => t <= end).slice(0, 200).map((t) => ({ fundingRateTimestamp: String(t), fundingRate: '0.0001' }));
      return { status: 200, json: async () => ({ retCode: 0, retMsg: 'OK', result: { list: page } }) };
    });
    const rows = await fetchBybitMonth('funding', 'BTCUSDT', month);
    const ts = rows.map((r) => Number(r[0]));
    expect(ts.every((t) => t >= month && t < next)).toBe(true);
    expect(ts).toEqual([...new Set(ts)].sort((a, b) => a - b));
    expect(ts.length).toBe(stamps.filter((t) => t >= month).length);
    for (let i = 1; i < ends.length; i++) expect(ends[i]).toBeLessThan(ends[i - 1]);
  });

  it('retries a transient venue error (retCode 10006 rate limit, 10016 service error); refuses any other retCode', async () => {
    vi.useFakeTimers();
    try {
      const codes = [10016, 10006, 0];
      vi.stubGlobal('fetch', async () => { const c = codes.shift()!; return { status: 200, json: async () => ({ retCode: c, retMsg: c ? 'err' : 'OK', result: { list: [] } }) }; });
      const p = fetchBybitMonth('oi', 'BTCUSDT', Date.UTC(2021, 5, 1));
      await vi.runAllTimersAsync();
      await expect(p).resolves.toEqual([]);
      expect(codes).toEqual([]);
      vi.stubGlobal('fetch', async () => ({ status: 200, json: async () => ({ retCode: 10001, retMsg: 'params error', result: { list: [] } }) }));
      await expect(fetchBybitMonth('oi', 'BTCUSDT', Date.UTC(2021, 5, 1))).rejects.toThrow(/retCode 10001/);
    } finally { vi.useRealTimers(); }
  });

  it('loads the cache as CoinData: venue BYBIT, the grid from the first kline month, series sorted, rows at or after end rejected', () => {
    const root = mkdtempSync(join(tmpdir(), 'bench-bybit-'));
    try {
      const m0 = Date.UTC(2021, 0, 1), end = Date.UTC(2021, 1, 1);
      const put = (kind: 'kline' | 'funding' | 'oi', rows: string[][]): void => {
        const f = bybitPath(root, kind, 'BTCUSDT', m0);
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, JSON.stringify(rows));
      };
      put('kline', [0, 1, 2].map((i) => [String(m0 + i * MIN), '100', '101', '99', '100', '5']));
      put('funding', [[String(m0 + 8 * 3_600_000), '0.0002'], [String(m0), '0.0001'], [String(end), '0.9']]);
      put('oi', [[String(m0), '10']]);
      const cd = loadBybitCoin('BTC', end, root)!;
      expect(cd.venue).toBe('BYBIT');
      expect(cd.grid.span.t0Ms).toBe(m0);
      expect(cd.grid.span.n).toBe((end - m0) / MIN);
      expect([cd.grid.first, cd.grid.last]).toEqual([0, 2]);
      expect(Array.from(cd.funding.ms)).toEqual([m0, m0 + 8 * 3_600_000]);
      expect(Array.from(cd.funding.rate)).toEqual([0.0001, 0.0002]);
      expect(cd.funding.rejected).toBe(1);
      expect(Array.from(cd.oi.oi)).toEqual([10]);
      expect(loadBybitCoin('ETH', end, root)).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

import { REGISTERED, DECISION_GRID, CORPUS_FROM_MS } from '../../src/scripts/expectancy/bench/bench-spec.js';
import { BRACKET_MENU } from '../../src/scripts/expectancy/brackets.js';
import { CLUSTER_EDGE_CONTRACT } from '../../src/scripts/dwr-cluster-edge.js';

describe('CH2 the registration and bench-spec REGISTERED carry the same numbers', () => {
  const R = REGISTERED;
  const md = R ? readFileSync(join(HERE, '..', '..', R.path), 'utf8') : '';
  const line = (key: string): string => (new RegExp(`^${key}:(.*)$`, 'm').exec(md)?.[1] ?? '').replace(/`/g, '').trim();
  /** The rows of the first table after a heading matching `re`, as trimmed cells. */
  const table = (re: RegExp): string[][] => {
    const m = re.exec(md);
    if (!m) return [];
    const after = md.slice(m.index + m[0].length);
    const end = after.search(/^#{1,6}\s/m);
    const lines = (end === -1 ? after : after.slice(0, end)).split('\n').map((l) => l.trim()).filter((l) => l.startsWith('|'));
    return lines.slice(2).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
  };

  it('is set, and its file exists', () => {
    expect(R).not.toBeNull();
    expect(md.length).toBeGreaterThan(0);
  });
  it('BASELINE m and seed, the bracket menu and the skeleton sha are the registered ones', () => {
    const base = line('BASELINE');
    expect(Number(/(?:^|[\s·])m:\s*(\d+)/.exec(base)?.[1])).toBe(R!.m);
    expect(/(?:^|[\s·])seed:\s*([^\s·,;|]+)/.exec(base)?.[1]).toBe(R!.seed);
    expect(line('BRACKET_MENU').split(/[\s,]+/).filter(Boolean)).toEqual(BRACKET_MENU.map((b) => b.id));
    expect(R!.skeletonSha).toMatch(/^[0-9a-f]{64}$/);
    expect(md).toContain(`\`${R!.skeletonSha}\``);
  });
  it('the decision grid table is bench-spec DECISION_GRID, row for row', () => {
    const rows = table(/^- \*\*The decision-time grid\*\*.*$/m).map(([tf, c, o]) => ({ tf, cadenceMin: Number(c), offsetMin: Number(o) }));
    expect(rows).toEqual(DECISION_GRID.map((g) => ({ ...g })));
  });
  it('the UNDERPOWERED table is REGISTERED.underpowered, cell for cell', () => {
    const cells = table(/^### UNDERPOWERED cells.*$/m).flatMap(([tf, side, brs]) => brs.split(/[\s,]+/).filter(Boolean).map((b) => `${tf}|${side}|${b}`));
    expect([...cells].sort()).toEqual([...R!.underpowered].sort());
    expect(new Set(cells).size).toBe(cells.length);
  });
  it('the §5 floors and the slippage are the registered ones', () => {
    expect(md).toMatch(new RegExp(`\\*\\*minNEff\\*\\* = ${R!.minNEff} trades`));
    expect(md).toMatch(new RegExp(`\\*\\*B\\*\\* = ${R!.B} day resamples`));
    expect(md).toMatch(new RegExp(`\\*\\*δ\\*\\* = ${R!.deltaR.toFixed(2)}R`));
    for (const v of ['BINANCE', 'BYBIT', 'OKX', 'BITGET']) expect(R!.slippagePct[v]).toBe(0.05);
    expect(md).toContain('**0.05 % of notional over the round trip** on every venue');
  });
  // AOE-EXPECTANCY-BENCH-W1-R2 contract item 1: every study setting a pass takes comes from REGISTERED — ρ̂'s draws K,
  // the day floor and the windows join it, each the number the registration already names (none moves).
  it('R2: REGISTERED carries ρ̂\'s K, the day floor and the windows, each the one the registration names', () => {
    expect(md).toContain(`, ${R!.rhoK} per (coin, UTC day, bracket, side),`);
    expect(R!.minDays).toBe(CLUSTER_EDGE_CONTRACT.minClusters);
    expect(md).toMatch(new RegExp(`\\*\\*minDays\\*\\* = \`CLUSTER_EDGE_CONTRACT\\.minClusters\`.*imported \\(${R!.minDays}\\)`));
    expect(R!.windows).toEqual({ corpusFromMs: CORPUS_FROM_MS, tDiagEndMs: T_DIAG_END_MS, rhoFromMs: RHO_WINDOW.fromMs, rhoEndMs: RHO_WINDOW.endMs });
    expect(md).toContain(`**Entries** from ${new Date(R!.windows.corpusFromMs).toISOString().slice(0, 16)}Z`);
    expect(md).toContain(`T_DIAG_END = ${new Date(R!.windows.tDiagEndMs).toISOString().slice(0, 16)}Z`);
  });
  it('§5 and §8.1 name the ρ̂ window: Binance spot 1 m, 2019-01-01 → 2020-01-01, fundingR = 0', () => {
    const from = new Date(RHO_WINDOW.fromMs).toISOString().slice(0, 16), to = new Date(RHO_WINDOW.endMs).toISOString().slice(0, 16);
    const rho = /^- \*\*ρ\.\*\*.*$/m.exec(md)?.[0] ?? '';
    const dev1 = /^## 8\. Deviations[^\n]*\n+(1\. [^\n]*)$/m.exec(md)?.[1] ?? '';
    for (const body of [rho, dev1]) {
      expect(body).toContain('spot');
      expect(body).toContain(`${from}Z`);
      expect(body).toContain(`${to}Z`);
    }
    expect(rho).toContain('fundingR = 0');
  });
  // AOE-EXPECTANCY-BENCH-W1-R2: §1 lists the refusals as bench-pass.ts has them — the one source of settings (each
  // REGISTERED field a setting argument would have set), the operational arguments, the stamp, the pass manifest and
  // the clean tree; none of W1's retired arguments or manifest keys.
  it('R2: §1 lists the refusals as the code has them', () => {
    const s1 = /^## 1\. Ordering[^\n]*\n([\s\S]*?)^## 2\./m.exec(md)?.[1] ?? '';
    expect(s1).toContain('`bench-pass.ts settingsOf`');
    for (const f of new Set(Object.values(SETTING_ARGS).map((v) => /REGISTERED\.(\w+)/.exec(v)![1]))) expect(s1, f).toContain(`\`${f}\``);
    for (const a of new Set(Object.values(OPERATIONAL_ARGS).flat())) expect(s1, a).toContain(`\`${a}\``);
    expect(s1).toContain(`{${STAMP_FIELDS.join(', ')}}`);
    expect(s1).toContain('manifest {jobs, stamp}');
    expect(s1).toContain('`git status --porcelain --untracked-files=no`');
    for (const gone of ['--panel', '--cells', 'panel sha']) expect(s1, gone).not.toContain(gone);
  });
});

import { OPERATIONAL_ARGS, SETTING_ARGS, STAMP_FIELDS } from '../../src/scripts/expectancy/bench/bench-pass.js';
import { RHO_WINDOW, T_DIAG_END_MS } from '../../src/scripts/expectancy/bench/bench-spec.js';
import { loadSpotCoin, spotSymbolOf, urlOf, localPath } from '../../src/scripts/expectancy/bench/bench-archive.js';
import { zipSingle } from '../fixtures/regime-diag/synth-study.js';

describe('CH2 ρ̂ source — Binance spot 1 m before the corpus (lead ruling 2026-12-04T20:23)', () => {
  it('the window is 2019-01-01T00:00Z → 2020-01-01T00:00Z: every hold ends before the corpus and before T_DIAG_END', () => {
    expect(RHO_WINDOW.fromMs).toBe(Date.UTC(2019, 0, 1));
    expect(RHO_WINDOW.endMs).toBe(Date.UTC(2020, 0, 1));
    expect(RHO_WINDOW.endMs).toBeLessThanOrEqual(T_DIAG_END_MS);
  });
  it('the spot symbol is COIN+USDT (no futures alias) and its archive is spot/monthly/klines/<SYM>/1m', () => {
    expect(spotSymbolOf('BTC')).toBe('BTCUSDT');
    expect(spotSymbolOf('PEPE')).toBe('PEPEUSDT');
    expect(urlOf('spot-klines-1m', 'ADAUSDT', '2019-01')).toBe('https://data.binance.vision/data/spot/monthly/klines/ADAUSDT/1m/ADAUSDT-1m-2019-01.zip');
  });
  it('loads the window\'s spot months only: grid from the first month in the window, no funding, no OI, rows at or after end rejected', () => {
    const root = mkdtempSync(join(tmpdir(), 'bench-spot-'));
    try {
      const put = (period: string, rows: number[]): void => {
        const f = localPath(root, 'spot-klines-1m', 'BTCUSDT', period);
        mkdirSync(dirname(f), { recursive: true });
        const csv = rows.map((t) => `${t},100,101,99,100,5,${t + MIN - 1},500,10,2,200,0`).join('\n');
        writeFileSync(f, zipSingle(`BTCUSDT-1m-${period}.csv`, Buffer.from(csv)));
      };
      const feb = Date.UTC(2019, 1, 1), mar = Date.UTC(2019, 2, 1);
      put('2018-12', [Date.UTC(2018, 11, 31, 23, 59)]);
      put('2019-02', [feb, feb + MIN, feb + 2 * MIN]);
      put('2019-03', [mar]);
      const cd = loadSpotCoin('BTC', RHO_WINDOW.fromMs, mar, root)!;
      expect(cd.venue).toBe('BINANCE_SPOT');
      expect(cd.sym).toBe('BTCUSDT');
      expect(cd.grid.span.t0Ms).toBe(feb);
      expect(cd.grid.span.n).toBe((mar - feb) / MIN);
      expect([cd.grid.first, cd.grid.last]).toEqual([0, 2]);
      expect([cd.funding.ms.length, cd.oi.ms.length]).toEqual([0, 0]);
      expect(cd.files).toEqual({ klines: 1, funding: 0, metrics: 0 });
      expect(loadSpotCoin('BTC', RHO_WINDOW.fromMs, mar, root)!.grid.C[1]).toBe(100);
      expect(loadSpotCoin('ETH', RHO_WINDOW.fromMs, mar, root)).toBeNull();
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

import { spansBoth } from '../../src/scripts/expectancy/bench/bench-sim.js';

describe('CH2 the directionless both bound — a spanning bar between the first touches of the nearer and farther distance', () => {
  // S1: stop 0.5 %, target 0.75 %: a = 0.5, b = 0.75, a spanning bar needs (H − L) ≥ 1.25 % of the entry (100).
  const b = barriersOf(bracketById('S1@4h')!, null)!;
  const m = 600;
  const path = (moves: Record<number, [number, number]>) =>
    pathIndex(grid(2 * 1440, 100, (i) => { const r = moves[i]; return r ? [100, r[0], r[1], 100, 1] : [100, 100, 100, 100, 1]; }));

  it('the first bar to reach the nearer distance spans stop + target: counted, the same up or down', () => {
    expect(spansBoth(path({ [m + 5]: [101, 99.7] }), m, b)).toBe(true);
    expect(spansBoth(path({ [m + 5]: [100.3, 99] }), m, b)).toBe(true);
  });
  it('a spanning bar after the farther distance was first reached is not counted (the trade had already exited)', () => {
    // bar m+3 reaches 0.8 % up (≥ b), spanning 0.8 % only; bar m+20 spans 2 %.
    expect(spansBoth(path({ [m + 3]: [100.8, 100], [m + 20]: [101, 99] }), m, b)).toBe(false);
    expect(spansBoth(path({ [m + 3]: [100, 99.2], [m + 20]: [101, 99] }), m, b)).toBe(false);
  });
  it('between the two first touches a spanning bar is counted; nothing reaches the nearer distance → not counted', () => {
    // bar m+3 reaches 0.6 % (≥ a, < b); bar m+9 spans 1.4 %.
    expect(spansBoth(path({ [m + 3]: [100.6, 100], [m + 9]: [100.7, 99.3] }), m, b)).toBe(true);
    expect(spansBoth(path({ [m + 3]: [100.4, 99.6] }), m, b)).toBe(false);
  });
  it('only the hold is read: a spanning bar after the hold is not counted', () => {
    expect(spansBoth(path({ [m + b.holdMin]: [101, 99] }), m, b)).toBe(false);
    expect(spansBoth(path({ [m + b.holdMin - 1]: [101, 99] }), m, b)).toBe(true);
  });
});

describe('CH2 the both bound is a bound: every simulated both, long or short, is counted (synthetic paths)', () => {
  it('on a seeded random walk with heavy bars, both ⇒ spansBoth for every bracket shape and side; and it is not vacuous', () => {
    let s = 7;
    const rnd = (): number => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
    let p = 100;
    const g = grid(3 * 1440, 100, () => {
      const o = p, c = o * (1 + (rnd() - 0.5) * 0.006 + (rnd() < 0.01 ? (rnd() - 0.5) * 0.06 : 0));
      const hi = Math.max(o, c) * (1 + rnd() * 0.004 * (rnd() < 0.05 ? 5 : 1)), lo = Math.min(o, c) * (1 - rnd() * 0.004 * (rnd() < 0.05 ? 5 : 1));
      p = c;
      return [o, hi, lo, c, 1];
    });
    const px = pathIndex(g);
    let boths = 0, counted = 0, n = 0;
    for (const id of ['S1@4h', 'S2@4h', 'S6@24h', 'S8@8h', 'X1@4h']) {
      const b = barriersOf(bracketById(id)!, null)!;
      for (let m = 1; m + b.holdMin < g.span.n; m += 7) {
        const bound = spansBoth(px, m, b);
        n++; if (bound) counted++;
        for (const side of ['long', 'short'] as const) {
          const r = simulateEntry(px, null, m, side, b, T0 + 30 * DAY);
          if (typeof r !== 'string' && r.kind === 'both') { boths++; expect(bound).toBe(true); }
        }
      }
    }
    expect(boths).toBeGreaterThan(0);
    expect(counted).toBeLessThan(n);
  });
});

// ══ AOE-BINANCE-REBIND-W1 (deviation 2026-12-10): BINANCE rebound to the 2026-12-08 snapshot ═══════════════════════
import { BINANCE_REBIND, rebindOf } from '../../src/scripts/expectancy/bench/bench-spec.js';
import { registrationShaOf } from '../../src/scripts/expectancy/bench/bench-pass.js';

describe('AOE-BINANCE-REBIND-W1 — BINANCE_REBIND beside a byte-unchanged REGISTERED', () => {
  const SUPERSEDED = '95f9a755ac9bf7800fab701546e769bb7be1b26f4ad8fc4c019dd2b788a6f12c';
  const REBOUND = 'f69cc1b1038a9e953f84132f543dbd89932b29b39b617a1c8a3fe40d2be0a95c';
  const md = readFileSync(join(HERE, '..', '..', BINANCE_REBIND.path), 'utf8');
  it('REGISTERED is unchanged: its skeleton sha is the superseded one, and its registrationSha the one T5 and T7 bind', () => {
    expect(REGISTERED!.skeletonSha).toBe(SUPERSEDED);
    expect(registrationShaOf(REGISTERED!)).toBe('58877a4939fd220f0e4ce80d29d2790ae288671ad49c7c098eb3cda6cccb1157');
  });
  it('BINANCE_REBIND is pinned and frozen, and rebinds only the registration whose skeleton sha it supersedes', () => {
    // L2: BINANCE's read on the rebound skeleton (CH3's read-r3; its two runs byte-equal), pinned by file and sha256
    expect(BINANCE_REBIND).toEqual({ path: 'audits/aoe-expectancy-bench-deviation-2026-12-10.md', supersedes: SUPERSEDED, skeletonSha: REBOUND, read: { file: 'read-r3-BINANCE-20261210.json', sha256: '5020817030bb3a94df0163f53b095aecb7d6c4be5581e800b644e083cd2e5daf' } });
    expect(Object.isFrozen(BINANCE_REBIND)).toBe(true);
    expect(Object.isFrozen(BINANCE_REBIND.read)).toBe(true);
    expect(rebindOf(REGISTERED)).toBe(BINANCE_REBIND);
    expect(rebindOf({ skeletonSha: REBOUND })).toBeNull();
    expect(rebindOf({ skeletonSha: 'a'.repeat(64) })).toBeNull();
    expect(rebindOf(null)).toBeNull();
  });
  it('the deviation record states the rebound skeleton, and the read (pending, or its file and sha256), exactly as the code pins them', () => {
    expect(md).toMatch(new RegExp(`^REBIND_SKELETON: \`${BINANCE_REBIND.skeletonSha}\` supersedes \`${BINANCE_REBIND.supersedes}\`$`, 'm'));
    const read = /^REBIND_READ: (.*)$/m.exec(md)?.[1] ?? '';
    if (BINANCE_REBIND.read === null) expect(read).toMatch(/^pending\b/);
    else expect(read).toBe(`\`${BINANCE_REBIND.read.file}\` \`${BINANCE_REBIND.read.sha256}\``);
  });
  it('the record discloses read-r3 as seen, never a test input, and carries a one-row support table', () => {
    expect(md).toMatch(/^\| `read-r3`: .* \| seen — not a test input \|$/m);
    const at = md.search(/^## Support stress-test$/m);
    expect(at).toBeGreaterThanOrEqual(0);
    const rows = md.slice(at).split('\n').filter((l) => l.startsWith('|')).slice(2).map((l) => l.split('|').slice(1, -1));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveLength(4);
    expect(rows[0][3]).toMatch(/0 → UNDEFINED, not passed/);
  });
});
