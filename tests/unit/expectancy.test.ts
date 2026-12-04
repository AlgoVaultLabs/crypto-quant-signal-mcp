// tests/unit/expectancy.test.ts — AOE-EXPECTANCY-CORE-W1 (ARC-AOE-AUTOTUNE T1).
//
// Known answers on synthetic inputs only (no figure from any read enters this public repo):
//   c at 0.5 / 1 / 2 % stops at the Binance taker fee = 0.20R / 0.10R / 0.05R;
//   p* = (1 + c) / (1 + k) for k = 0.5, 1, 1.5, 2, 3 at c = 0, 0.05, 0.20;
//   a seeded driftless walk with barriers (+k·s, −s) gives E_random within its interval of −c.
// Each registered mutation (drop c · swap k · admit `both` · drop the day cluster · drop fundingR) turns one named
// test below red; the wave's status entry lists them.
//
// AOE-EXPECTANCY-CORE-W1-R2 adds the rest of the baseline contract, each rule with its own test and mutation:
//   §4c the random column is STRATUM-weighted after the `both` drops (review 3's probe B reads FAIL with ΔE = 0), and
//       a stratum the cell scored in but the random arm did not has no null;
//   §4d the bounds are at diag-spec.ts ALPHA (a design whose 2.5 % and 5 % bounds straddle 0);
//   §4e two required floors, n_eff in trades and minDays in UTC days, never below dwr-cluster-edge.ts
//       CLUSTER_EDGE_CONTRACT.minClusters (review 3's probe A at D = 2 reads INDETERMINATE, under-clustered).
// The false-PASS rate at the break-even boundary is tests/unit/expectancy-null-calibration.test.ts.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { VENUE_FEE_ROWS } from '../../src/lib/venue-fees.js';
import { CLUSTER_EDGE_CONTRACT } from '../../src/scripts/dwr-cluster-edge.js';
import { ALPHA } from '../../src/scripts/regime-diag/diag-spec.js';
import { mulberry32 } from '../../src/scripts/regime-diag/rng.js';
import {
  costR, netE, pStarOf, tradeR, versusBaseline, type Trade, type TradeOutcome,
} from '../../src/scripts/expectancy/expectancy.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2025, 0, 6);
/** The estate's one cluster floor: a declared minDays may raise it, never lower it. */
const MIN_DAYS = CLUSTER_EDGE_CONTRACT.minClusters;

/** The registered bracket each k of these tests trades: a σ bracket where one exists (each trade carries its own stop %). */
const BRACKET_OF_K: Record<number, string> = { 0.5: 'S9@24h', 1: 'S7@24h', 1.5: 'S1@24h', 2: 'S5@24h', 3: 'X2@24h' };
/** A long BTC Binance taker trade at a 1 % stop (c = 0.10R) on its k's bracket, no slippage, no funding, unless overridden. */
function trade(o: Partial<Trade> & Pick<TradeOutcome, 'kind'>): Trade {
  const k = o.k ?? 2;
  return {
    stopPct: 1, markPct: null, k, bracket: BRACKET_OF_K[k] ?? 'S5@24h', venue: 'BINANCE', coin: 'BTC', side: 'long', tier: 'taker',
    slippagePct: 0, fundingR: 0, entryMs: T0, ...o,
  };
}
const many = (n: number, o: Partial<Trade> & Pick<TradeOutcome, 'kind'>): Trade[] => Array.from({ length: n }, (_, i) => trade({ entryMs: T0 + i * 60_000, ...o }));
const OPTS = { minNEff: 10, minDays: MIN_DAYS, B: 2000, seed: 20261204 } as const;

describe('costR — the round-trip fee in R (venue-fees.ts rows; no default fee)', () => {
  it('Binance taker: 0.20R / 0.10R / 0.05R at 0.5 / 1 / 2 % stops', () => {
    expect(costR('BINANCE', 0.5, 'taker', 0)).toBeCloseTo(0.2, 12);
    expect(costR('BINANCE', 1, 'taker', 0)).toBeCloseTo(0.1, 12);
    expect(costR('BINANCE', 2, 'taker', 0)).toBeCloseTo(0.05, 12);
  });

  it('every venue row prices both tiers from its own per-side fee, twice over the round trip', () => {
    expect(VENUE_FEE_ROWS.length).toBeGreaterThan(0);
    for (const r of VENUE_FEE_ROWS) {
      expect(costR(r.exchange, 1, 'taker', 0), `${r.exchange} taker`).toBeCloseTo(2 * r.takerPct, 12);
      expect(costR(r.exchange, 1, 'maker', 0), `${r.exchange} maker`).toBeCloseTo(2 * r.makerPct, 12);
      expect(costR(r.exchange, 4, 'taker', 0), `${r.exchange} taker at 4 %`).toBeCloseTo((2 * r.takerPct) / 4, 12);
    }
  });

  it('a declared slippage adds to the round trip before the division by the stop', () => {
    expect(costR('BINANCE', 1, 'taker', 0.02)).toBeCloseTo(0.12, 12);
    expect(costR('BINANCE', 0.5, 'maker', 0.06)).toBeCloseTo(0.2, 12);
  });

  it('a venue with no fee row is unpriced (null), never priced at a default', () => {
    for (const v of ['KRAKEN', 'binance', '', 'HYPERLIQUID']) expect(costR(v, 1, 'taker', 0), v).toBeNull();
    expect(costR('BINANCE', 1, 'vip' as never, 0)).toBeNull();
  });

  it('a stop that is not a positive finite %, or a slippage that is not a finite % ≥ 0, is NaN', () => {
    for (const s of [0, -1, NaN, Infinity]) expect(costR('BINANCE', s, 'taker', 0), String(s)).toBeNaN();
    for (const x of [-0.01, NaN, Infinity, undefined as unknown as number]) expect(costR('BINANCE', 1, 'taker', x), String(x)).toBeNaN();
  });
});

describe('tradeR — R of one trade', () => {
  it('target pays +k and stop −1 (k applied to the target side only)', () => {
    expect(tradeR({ kind: 'target', stopPct: 1, markPct: null }, 2)).toBe(2);
    expect(tradeR({ kind: 'stop', stopPct: 1, markPct: null }, 2)).toBe(-1);
    expect(tradeR({ kind: 'target', stopPct: 0.5, markPct: null }, 0.5)).toBe(0.5);
    expect(tradeR({ kind: 'stop', stopPct: 0.5, markPct: null }, 3)).toBe(-1);
  });

  it('timeout is the mark-to-market return ÷ the stop %', () => {
    expect(tradeR({ kind: 'timeout', stopPct: 1, markPct: 0.4 }, 2)).toBeCloseTo(0.4, 12);
    expect(tradeR({ kind: 'timeout', stopPct: 0.5, markPct: -0.25 }, 2)).toBeCloseTo(-0.5, 12);
    expect(tradeR({ kind: 'timeout', stopPct: 1, markPct: null }, 2)).toBeNaN();
  });

  it('both (target and stop in one bar) has no R: null', () => {
    expect(tradeR({ kind: 'both', stopPct: 1, markPct: null }, 2)).toBeNull();
  });
});

describe('p* — the break-even target rate (1 + c) / (1 + k)', () => {
  it('at k = 0.5, 1, 1.5, 2, 3 and c = 0, 0.05, 0.20', () => {
    const want: Record<string, [number, number, number]> = {
      '0.5': [2 / 3, 0.7, 0.8], '1': [0.5, 0.525, 0.6], '1.5': [0.4, 0.42, 0.48], '2': [1 / 3, 0.35, 0.4], '3': [0.25, 0.2625, 0.3],
    };
    for (const [k, row] of Object.entries(want)) {
      [0, 0.05, 0.2].forEach((c, i) => expect(pStarOf(c, Number(k)), `k ${k}, c ${c}`).toBeCloseTo(row[i], 12));
    }
  });

  it('netE reports the same p* from its own mean cost (2 % and 0.5 % stops at the Binance taker fee)', () => {
    // k = 1.5 is S1 alone, a fixed 0.5 % stop: the menu has no k = 1.5 bracket at a 2 % stop, so it is read at 0.5 % only.
    for (const [stop, c, ks] of [[2, 0.05, [0.5, 1, 2, 3]], [0.5, 0.2, [0.5, 1, 1.5, 2, 3]]] as const) {
      for (const k of ks) {
        const r = netE([trade({ kind: 'target', k, stopPct: stop }), trade({ kind: 'stop', k, stopPct: stop })]);
        expect(r.cMean).toBeCloseTo(c, 12);
        expect(r.pStar, `k ${k}, stop ${stop}`).toBeCloseTo(pStarOf(c, k), 12);
      }
    }
  });
});

describe('netE — E = mean(R − fundingR − c)', () => {
  it('known answer: 3 targets, 5 stops, 1 timeout, 1 both at k = 2, c = 0.10, funding 0.02', () => {
    const ts = [
      ...many(3, { kind: 'target', fundingR: 0.02 }),
      ...many(5, { kind: 'stop', fundingR: 0.02 }),
      trade({ kind: 'timeout', markPct: 0.4, fundingR: 0.02 }),
      trade({ kind: 'both', fundingR: 0.02 }),
    ];
    const r = netE(ts);
    // (3·2 − 5 + 0.4 − 9·0.02 − 9·0.10) / 9
    expect(r.e).toBeCloseTo((6 - 5 + 0.4 - 0.18 - 0.9) / 9, 12);
    expect(r).toMatchObject({ n: 9, k: 2, counts: { target: 3, stop: 5, timeout: 1, both: 1, unpriced: 0, nonFinite: 0, unbracketed: 0 } });
    expect(r.p).toBeCloseTo(3 / 8, 12);
    expect(r.cMean).toBeCloseTo(0.1, 12);
    expect(r.pStar).toBeCloseTo(1.1 / 3, 12);
  });

  it('c is subtracted per trade: a σ bracket gives each trade its own stop %, so its own c', () => {
    const ts = [trade({ kind: 'target', stopPct: 0.5 }), trade({ kind: 'stop', stopPct: 2 }), trade({ kind: 'stop', stopPct: 1 })];
    const r = netE(ts);
    expect(r.cMean).toBeCloseTo((0.2 + 0.05 + 0.1) / 3, 12);
    expect(r.e).toBeCloseTo((2 - 0.2 + (-1 - 0.05) + (-1 - 0.1)) / 3, 12);
    expect(r.pStar).toBeCloseTo((1 + r.cMean) / 3, 12);
  });

  it('fundingR enters E per trade and by side: paid is subtracted, received adds', () => {
    const r = netE([trade({ kind: 'target', fundingR: 0.05 }), trade({ kind: 'stop', fundingR: -0.03 })]);
    expect(r.e).toBeCloseTo((2 - 0.05 - 0.1 + (-1 + 0.03 - 0.1)) / 2, 12);
  });

  it('both is dropped from every term and counted — it never scores as a target, a stop or a zero', () => {
    const base = [trade({ kind: 'target' }), trade({ kind: 'stop' }), trade({ kind: 'stop' })];
    const r0 = netE(base);
    const r1 = netE([...base, trade({ kind: 'both' }), trade({ kind: 'both' })]);
    expect(r1.counts.both).toBe(2);
    expect(r1.n).toBe(3);
    expect(r1.e).toBe(r0.e);
    expect(r1.p).toBe(r0.p);
    expect(r1.cMean).toBe(r0.cMean);
  });

  it('an unpriced venue or a non-finite input poisons E (NaN) and is counted; it is never skipped', () => {
    const ok = [trade({ kind: 'target' }), trade({ kind: 'stop' })];
    const unpriced = netE([...ok, trade({ kind: 'stop', venue: 'KRAKEN' })]);
    expect(unpriced.counts.unpriced).toBe(1);
    expect(unpriced.e).toBeNaN();
    for (const bad of [{ fundingR: NaN }, { fundingR: Infinity }, { entryMs: NaN }, { slippagePct: -1 }, { stopPct: 0 }]) {
      const r = netE([...ok, trade({ kind: 'target', ...bad })]);
      expect(r.counts.nonFinite, JSON.stringify(bad)).toBe(1);
      expect(r.e, JSON.stringify(bad)).toBeNaN();
    }
    expect(netE([]).e).toBeNaN();
    expect(netE([]).n).toBe(0);
  });

  it('a `both` still carries every field: a non-finite input or an unpriced venue on it poisons E, it is not dropped quietly', () => {
    const ok = [trade({ kind: 'target' }), trade({ kind: 'stop' })];
    expect(netE([...ok, trade({ kind: 'both' })]).counts).toMatchObject({ both: 1, nonFinite: 0, unpriced: 0 });
    // Non-finite inputs, and finite ones that price no round trip (a negative slippage, a zero σ stop).
    for (const bad of [{ fundingR: NaN }, { fundingR: -Infinity }, { entryMs: NaN }, { slippagePct: Infinity }, { markPct: NaN }, { slippagePct: -1 }, { stopPct: 0 }]) {
      const r = netE([...ok, trade({ kind: 'both', ...bad })]);
      expect(r.counts.nonFinite, JSON.stringify(bad)).toBe(1);
      expect(r.counts.both, JSON.stringify(bad)).toBe(0);
      expect(r.e, JSON.stringify(bad)).toBeNaN();
    }
    const unpriced = netE([...ok, trade({ kind: 'both', venue: 'KRAKEN' })]);
    expect(unpriced.counts.unpriced).toBe(1);
    expect(unpriced.e).toBeNaN();
  });

  it('a timeout without a mark has no R: it is non-finite, poisons E, and refuses the reading', () => {
    const ok = [trade({ kind: 'target' }), trade({ kind: 'stop' })];
    const r = netE([...ok, trade({ kind: 'timeout', markPct: null })]);
    expect(r.counts.nonFinite).toBe(1);
    expect(r.counts.timeout).toBe(0);
    expect(r.e).toBeNaN();
    const cell = walkArm(31, 30, 4, 2), random = walkArm(32, 30, 4, 2);
    const v = versusBaseline([...cell, trade({ kind: 'timeout', markPct: null })], [...random, trade({ kind: 'stop' })], OPTS);
    expect(v.verdict).toBe('INDETERMINATE');
    expect(v.reason).toMatch(/cell: 1 trade\(s\) with a non-finite input/);
  });

  it('k is the trades\' one k; mixed k has no p*', () => {
    const r = netE([trade({ kind: 'target', k: 2 }), trade({ kind: 'stop', k: 3 })]);
    expect(r.k).toBeNaN();
    expect(r.pStar).toBeNaN();
  });

  it('a trade whose bracket id does not resolve, or whose k is not its bracket\'s k, poisons E and is counted', () => {
    const ok = [trade({ kind: 'target' }), trade({ kind: 'stop' })];
    for (const bad of [{ bracket: 'S2@12h' }, { bracket: '' }, { bracket: undefined as unknown as string }, { k: 3, bracket: 'S5@24h' }, { k: NaN }, { bracket: 'S8@24h' }]) {
      const r = netE([...ok, trade({ kind: 'target', ...bad })]);
      expect(r.counts.unbracketed, JSON.stringify(bad)).toBe(1);
      expect(r.e, JSON.stringify(bad)).toBeNaN();
    }
    // A `both` is dropped from E, but its bracket is still the arm's: a bad one is counted all the same.
    expect(netE([...ok, trade({ kind: 'both', bracket: 'S2@12h' })]).counts.unbracketed).toBe(1);
  });

  it('a fixed-% bracket fixes the stop: a trade at another stop % is unbracketed; a σ bracket\'s stop stays per trade', () => {
    for (const [label, t, bad] of [
      ['S2@24h at its 1 % stop', trade({ kind: 'target', bracket: 'S2@24h', stopPct: 1 }), 0],
      ['S2@24h at 0.25 %', trade({ kind: 'target', bracket: 'S2@24h', stopPct: 0.25 }), 1],
      ['S1@24h (k 1.5) at its 0.5 % stop', trade({ kind: 'stop', k: 1.5, stopPct: 0.5 }), 0],
      ['S1@24h (k 1.5) at 1 %', trade({ kind: 'stop', k: 1.5, stopPct: 1 }), 1],
      ['X1@72h at its 1 % stop', trade({ kind: 'timeout', k: 3, bracket: 'X1@72h', stopPct: 1, markPct: 0.3 }), 0],
      ['X1@72h at 2 %', trade({ kind: 'timeout', k: 3, bracket: 'X1@72h', stopPct: 2, markPct: 0.3 }), 1],
      ['a σ bracket (S5@24h) at 0.25 %', trade({ kind: 'target', bracket: 'S5@24h', stopPct: 0.25 }), 0],
      ['a σ bracket (X2@24h) at 3.7 %', trade({ kind: 'stop', k: 3, stopPct: 3.7 }), 0],
    ] as Array<[string, Trade, number]>) {
      const r = netE([t]);
      expect(r.counts.unbracketed, label).toBe(bad);
      expect(Number.isNaN(r.e), label).toBe(bad === 1);
    }
  });
});

/** A simple symmetric walk from 0 to +k·s (target) or −s (stop), in whole steps: P(target first) = 1/(1 + k). */
function walk(rnd: () => number, kSteps: number, sSteps: number): 'target' | 'stop' {
  let x = 0;
  for (;;) {
    x += rnd() < 0.5 ? 1 : -1;
    if (x >= kSteps * sSteps) return 'target';
    if (x <= -sSteps) return 'stop';
  }
}
function walkArm(seed: number, days: number, perDay: number, k: number): Trade[] {
  const rnd = mulberry32(seed);
  const out: Trade[] = [];
  for (let d = 0; d < days; d++) for (let i = 0; i < perDay; i++) out.push(trade({ kind: walk(rnd, k, 10), k, entryMs: T0 + d * DAY + i * 60_000 }));
  return out;
}

describe('versusBaseline — E, E_random, ΔE and their lower bounds, clustered by the UTC day of entry', () => {
  it('a seeded driftless walk with barriers (+k·s, −s): E_random lies within its interval of −c, and nothing passes', () => {
    const k = 2, c = 0.1;
    const cell = walkArm(20261204, 100, 20, k);
    const random = walkArm(20261205, 100, 20, k);
    const v = versusBaseline(cell, random, OPTS);
    expect(v.alpha).toBe(ALPHA);
    expect(v.lbRandom).toBeLessThanOrEqual(-c);
    expect(v.ubRandom).toBeGreaterThanOrEqual(-c);
    expect(v.lbDeltaE).toBeLessThanOrEqual(0);
    expect(v.ubDeltaE).toBeGreaterThanOrEqual(0);
    expect(v.verdict).toBe('FAIL');
    expect(v.random.p).toBeGreaterThan(0.3);
    expect(v.random.p).toBeLessThan(0.37);
  });

  it('a clearly positive cell against its random baseline: PASS, with LB(E) > 0 and LB(ΔE) > 0', () => {
    const cell: Trade[] = [];
    const random: Trade[] = [];
    for (let d = 0; d < 60; d++) {
      const wins = d % 2 ? 7 : 8;
      for (let i = 0; i < 10; i++) cell.push(trade({ kind: i < wins ? 'target' : 'stop', k: 1, entryMs: T0 + d * DAY + i * 60_000 }));
      for (let i = 0; i < 20; i++) random.push(trade({ kind: i % 2 ? 'target' : 'stop', k: 1, entryMs: T0 + d * DAY + i * 30_000 }));
    }
    const v = versusBaseline(cell, random, OPTS);
    expect(v.verdict).toBe('PASS');
    expect(v.lbE).toBeGreaterThan(0);
    expect(v.lbDeltaE).toBeGreaterThan(0);
    expect(v.e).toBeCloseTo(0.75 * 2 - 1 - 0.1, 12);
    expect(v.eRandom).toBeCloseTo(-0.1, 12);
    expect(v.deltaE).toBeCloseTo(v.e - v.eRandom, 12);
    expect(v.lbE).toBeLessThanOrEqual(v.e);
    expect(v.ubE).toBeGreaterThanOrEqual(v.e);
    expect(v.n).toBe(600);
    expect(v.days).toBe(60);
  });

  it('the independence unit is the UTC day: a day-correlated cell cannot pass on its trade count', () => {
    // 30 days × 50 trades; every trade of a day shares the day's outcome. Pooled by trade the LB would clear 0;
    // clustered by day there are 30 independent observations, n_eff = 30, and the LB does not.
    const cell: Trade[] = [];
    const random: Trade[] = [];
    for (let d = 0; d < 30; d++) {
      const kind = d % 5 < 3 ? 'target' : 'stop';
      for (let i = 0; i < 50; i++) cell.push(trade({ kind, k: 1, stopPct: 1, entryMs: T0 + d * DAY + i * 60_000 }));
      for (let i = 0; i < 50; i++) random.push(trade({ kind: i % 2 ? 'target' : 'stop', k: 1, entryMs: T0 + d * DAY + i * 60_000 + 7 }));
    }
    const v = versusBaseline(cell, random, OPTS);
    expect(v.n).toBe(1500);
    expect(v.days).toBe(30);
    expect(v.nEff).toBeCloseTo(30, 6);
    expect(v.e).toBeCloseTo(0.2 - 0.1, 12);
    expect(v.lbE).toBeLessThan(0);
    expect(v.lbDeltaE).toBeLessThan(0);
    expect(v.verdict).toBe('FAIL');
  });

  it('E_random is the random arm\'s E on the cell\'s day mix: equal to netE(random) when the draw is day-proportional', () => {
    const cell: Trade[] = [];
    const random: Trade[] = [];
    for (let d = 0; d < 25; d++) {
      const nCell = 1 + (d % 4);
      for (let i = 0; i < nCell; i++) {
        cell.push(trade({ kind: i % 2 ? 'stop' : 'target', entryMs: T0 + d * DAY + i }));
        for (let j = 0; j < 3; j++) random.push(trade({ kind: (d + i + j) % 3 === 0 ? 'target' : 'stop', entryMs: T0 + d * DAY + 1000 + i * 10 + j }));
      }
    }
    const v = versusBaseline(cell, random, OPTS);
    expect(v.eRandom).toBeCloseTo(netE(random).e, 12);
    expect(v.e).toBeCloseTo(netE(cell).e, 12);
    expect(v.nRandom).toBe(random.length);
  });

  it('is deterministic for one seed, and the bounds bracket the point', () => {
    const cell = walkArm(7, 40, 8, 1);
    const random = walkArm(8, 40, 8, 1);
    const a = versusBaseline(cell, random, OPTS);
    const b = versusBaseline(cell, random, OPTS);
    expect(a).toEqual(b);
    expect(a.lbE).toBeLessThanOrEqual(a.e);
    expect(a.ubE).toBeGreaterThanOrEqual(a.e);
    expect(a.lbDeltaE).toBeLessThanOrEqual(a.deltaE);
    expect(a.ubDeltaE).toBeGreaterThanOrEqual(a.deltaE);
  });

  describe('INDETERMINATE — could not read, never a pass and never a fail', () => {
    const cell = walkArm(11, 30, 10, 2);
    const random = walkArm(12, 30, 10, 2);

    it('n_eff below opts.minNEff', () => {
      const v = versusBaseline(cell, random, { ...OPTS, minNEff: 10_000 });
      expect(v.verdict).toBe('INDETERMINATE');
      expect(v.reason).toMatch(/n_eff .* below the floor 10000/);
      expect(Number.isFinite(v.lbE)).toBe(true);
    });

    it('opts.minNEff, minDays, B or seed missing or not finite: there is no default', () => {
      for (const opts of [
        { minDays: MIN_DAYS, B: 2000, seed: 1 }, { ...OPTS, minNEff: NaN }, { ...OPTS, minNEff: Infinity }, { ...OPTS, B: 0 }, { ...OPTS, B: 1.5 }, { ...OPTS, seed: NaN }, { minNEff: 10, minDays: MIN_DAYS, B: 2000 },
        // R2 §4e: the day floor is required, a whole number of UTC days, and never below the estate's cluster floor.
        { minNEff: 10, B: 2000, seed: 1 }, { ...OPTS, minDays: undefined }, { ...OPTS, minDays: MIN_DAYS - 1 }, { ...OPTS, minDays: 2 }, { ...OPTS, minDays: 0 },
        { ...OPTS, minDays: -MIN_DAYS }, { ...OPTS, minDays: NaN }, { ...OPTS, minDays: Infinity }, { ...OPTS, minDays: MIN_DAYS + 0.5 }, { ...OPTS, minDays: String(MIN_DAYS) },
      ]) {
        const v = versusBaseline(cell, random, opts as never);
        expect(v.verdict, JSON.stringify(opts)).toBe('INDETERMINATE');
        expect(v.reason, JSON.stringify(opts)).toMatch(/^opts\./);
      }
    });

    it('any NaN / ±Infinity input, or an unpriced venue, in either arm', () => {
      for (const [label, c, r] of [
        ['cell funding NaN', [...cell, trade({ kind: 'stop', fundingR: NaN })], random],
        ['random funding Infinity', cell, [...random, trade({ kind: 'stop', fundingR: -Infinity })]],
        ['cell mark NaN', [...cell, trade({ kind: 'timeout', markPct: NaN })], random],
        ['cell unpriced venue', [...cell, trade({ kind: 'stop', venue: 'KRAKEN' })], random],
      ] as Array<[string, Trade[], Trade[]]>) {
        const v = versusBaseline(c, r, OPTS);
        expect(v.verdict, label).toBe('INDETERMINATE');
        expect(v.reason, label).toMatch(/non-finite|unpriced/);
      }
    });

    it('a random arm on another bracket, a mixed-k arm, or a different tier → INDETERMINATE (same bracket, same tier)', () => {
      // The arms read cleanly against each other on one bracket and one tier, so each refusal below is the match key's.
      expect(versusBaseline(cell, random, OPTS).verdict).not.toBe('INDETERMINATE');
      const on = (ts: Trade[], o: Partial<Trade>): Trade[] => ts.map((t) => ({ ...t, ...o }));
      for (const [label, c, r, why] of [
        // k = 2 on all three: matching k is not a bracket match.
        ['random on S2@24h, cell on S5@24h', cell, on(random, { bracket: 'S2@24h' }), /bracket/],
        ['random on S5@4h', cell, on(random, { bracket: 'S5@4h' }), /bracket/],
        ['random on another k (X2@24h, k = 3)', cell, on(random, { bracket: 'X2@24h', k: 3 }), /bracket/],
        ['a mixed-k cell: one trade on X2@24h', [...cell, trade({ kind: 'target', k: 3 })], random, /bracket/],
        ['a mixed-k cell: one trade\'s k is not its bracket\'s', [...cell, trade({ kind: 'target', k: 3, bracket: 'S5@24h' })], random, /bracket/],
        ['a random `both` on another bracket', cell, [...random, trade({ kind: 'both', bracket: 'S2@24h' })], /bracket/],
        ['both arms on an id the menu does not hold', on(cell, { bracket: 'S5@12h' }), on(random, { bracket: 'S5@12h' }), /bracket/],
        ['random at the maker tier', cell, on(random, { tier: 'maker' }), /tier/],
        ['one cell trade at the maker tier', [...cell, trade({ kind: 'stop', tier: 'maker' })], random, /tier/],
      ] as Array<[string, Trade[], Trade[], RegExp]>) {
        const v = versusBaseline(c, r, OPTS);
        expect(v.verdict, label).toBe('INDETERMINATE');
        expect(v.reason, label).toMatch(why);
      }
    });

    it('a cell that would PASS against a random arm on another bracket is refused, not passed', () => {
      // k = 3 cell at 2 targets in 6 against a k = 1 random arm at 3 in 6: compared, it would clear both bounds.
      const c3: Trade[] = [], r1: Trade[] = [];
      for (let d = 0; d < 40; d++) {
        for (let i = 0; i < 6; i++) c3.push(trade({ kind: i < 2 ? 'target' : 'stop', k: 3, entryMs: T0 + d * DAY + i * 60_000 }));
        for (let i = 0; i < 6; i++) r1.push(trade({ kind: i < 3 ? 'target' : 'stop', k: 1, entryMs: T0 + d * DAY + i * 60_000 }));
      }
      const v = versusBaseline(c3, r1, OPTS);
      expect(v.verdict).toBe('INDETERMINATE');
      expect(v.reason).toMatch(/X2@24h.*S7@24h|S7@24h.*X2@24h/);
    });

    it('an empty arm, or a cell day with no random entry (the baseline is not matched on entry day)', () => {
      expect(versusBaseline([], random, OPTS).verdict).toBe('INDETERMINATE');
      expect(versusBaseline(cell, [], OPTS).verdict).toBe('INDETERMINATE');
      const late = trade({ kind: 'target', entryMs: T0 + 400 * DAY });
      const v = versusBaseline([...cell, late], random, OPTS);
      expect(v.verdict).toBe('INDETERMINATE');
      expect(v.reason).toMatch(/1 stratum\(s\) .* in one arm only/);
      // Entries match stratum for stratum, but every random entry of one day touched both barriers: that day has no null.
      // (R2 §4c: the null is per stratum; this day is one stratum, so the refusal names one stratum.)
      const day0 = (t: Trade): boolean => Math.floor(t.entryMs / DAY) === Math.floor(T0 / DAY);
      const w = versusBaseline(cell, random.map((t) => (day0(t) ? { ...t, kind: 'both' as const } : t)), OPTS);
      expect(w.verdict).toBe('INDETERMINATE');
      expect(w.reason).toMatch(/no null in 1 stratum\(s\)/);
    });

    it('a fixed-% bracket at another stop in either arm → INDETERMINATE (identical outcomes cannot PASS on a stop)', () => {
      // Both arms S2@24h (k = 2, a 1 % stop), identical outcomes: 4 targets in 6 and 2 in 6 on alternate days.
      const arm = (stopPct: number): Trade[] => {
        const out: Trade[] = [];
        for (let d = 0; d < 40; d++) {
          for (let i = 0; i < 6; i++) out.push(trade({ kind: i < (d % 2 ? 2 : 4) ? 'target' : 'stop', bracket: 'S2@24h', stopPct, entryMs: T0 + d * DAY + i * 60_000 }));
        }
        return out;
      };
      const same = versusBaseline(arm(1), arm(1), OPTS);
      expect(same.verdict).toBe('FAIL');
      expect(same.deltaE).toBeCloseTo(0, 12);
      for (const [label, c, r] of [['random at 0.25 %', arm(1), arm(0.25)], ['cell at 2 %', arm(2), arm(1)]] as Array<[string, Trade[], Trade[]]>) {
        const v = versusBaseline(c, r, OPTS);
        expect(v.verdict, label).toBe('INDETERMINATE');
        expect(v.reason, label).toMatch(/bracket/);
      }
    });

    describe('the random arm is stratum-proportional: one whole m ≥ 1 per (UTC day, venue, coin, side)', () => {
      /** Each trade of `ts` repeated m times inside its own stratum (the same day, venue, coin and side). */
      const times = (ts: Trade[], m: number): Trade[] => ts.flatMap((t) => Array.from({ length: m }, (_, j) => ({ ...t, entryMs: t.entryMs + 1 + j })));
      const mixed: Trade[] = [];
      for (let d = 0; d < 30; d++) {
        for (let i = 0; i < 8; i++) {
          mixed.push(trade({
            kind: (d + i) % 3 === 0 ? 'target' : 'stop', entryMs: T0 + d * DAY + i * 60_000,
            venue: i % 2 ? 'BITGET' : 'BINANCE', coin: i % 4 < 2 ? 'BTC' : 'ETH', side: i % 3 ? 'long' : 'short',
          }));
        }
      }

      it('a multi-venue, multi-coin, two-sided cell reads against its m-fold draw, and the comparator\'s own delta is zero', () => {
        for (const m of [1, 2, 3]) {
          const v = versusBaseline(mixed, times(mixed, m), OPTS);
          expect(v.verdict, `m ${m}`).not.toBe('INDETERMINATE');
          expect(v.m, `m ${m}`).toBe(m);
          expect(v.deltaE, `m ${m}`).toBeCloseTo(0, 12);
          expect(v.eRandom, `m ${m}`).toBeCloseTo(netE(mixed).e, 12);
        }
      });

      it('a BINANCE cell against a BITGET random arm, a coin or a side mismatch → INDETERMINATE', () => {
        const on = (ts: Trade[], o: Partial<Trade>): Trade[] => ts.map((t) => ({ ...t, ...o }));
        const c = on(mixed, { venue: 'BINANCE' });
        for (const [label, r] of [
          ['random on BITGET', on(c, { venue: 'BITGET' })],
          ['random on ETH only', on(c, { coin: 'ETH' })],
          ['random short only', on(c, { side: 'short' })],
          ['random with the sides swapped', c.map((t) => ({ ...t, side: t.side === 'long' ? 'short' as const : 'long' as const }))],
        ] as Array<[string, Trade[]]>) {
          const v = versusBaseline(c, r, OPTS);
          expect(v.verdict, label).toBe('INDETERMINATE');
          expect(v.reason, label).toMatch(/stratum/);
        }
      });

      it('a missing stratum, an extra one, or a stratum in one arm only → INDETERMINATE', () => {
        const r2 = times(mixed, 2);
        const drop = (ts: Trade[], f: (t: Trade) => boolean): Trade[] => ts.filter((t) => !f(t));
        const ethShortDay3 = (t: Trade): boolean => t.coin === 'ETH' && t.side === 'short' && Math.floor(t.entryMs / DAY) === Math.floor(T0 / DAY) + 3;
        expect(mixed.some(ethShortDay3)).toBe(true);
        for (const [label, c, r] of [
          ['random lacks one stratum', mixed, drop(r2, ethShortDay3)],
          ['cell lacks one stratum', drop(mixed, ethShortDay3), r2],
          ['random has a day the cell has not', mixed, [...r2, trade({ kind: 'stop', entryMs: T0 + 90 * DAY }), trade({ kind: 'stop', entryMs: T0 + 90 * DAY + 1 })]],
        ] as Array<[string, Trade[], Trade[]]>) {
          const v = versusBaseline(c, r, OPTS);
          expect(v.verdict, label).toBe('INDETERMINATE');
          expect(v.reason, label).toMatch(/one arm only/);
        }
      });

      it('a non-whole, uneven or sub-unit multiple → INDETERMINATE', () => {
        const half = mixed.filter((_, i) => i % 2 === 0);
        const evenDay = (t: Trade): boolean => Math.floor(t.entryMs / DAY) % 2 === 0;
        for (const [label, c, r] of [
          ['m = 1.5', times(half, 2), times(half, 3)],
          ['m = 2 on even days, 3 on odd', mixed, [...times(mixed.filter(evenDay), 2), ...times(mixed.filter((t) => !evenDay(t)), 3)]],
          ['m = 1 in one stratum, 2 in the rest', mixed, [...times(mixed.slice(0, 1), 1), ...times(mixed.slice(1), 2)]],
          ['m = 1/2', times(mixed, 2), mixed],
        ] as Array<[string, Trade[], Trade[]]>) {
          const v = versusBaseline(c, r, OPTS);
          expect(v.verdict, label).toBe('INDETERMINATE');
          expect(v.reason, label).toMatch(/not stratum-proportional/);
        }
      });

      it('a trade without a stratum key, or a declared slippage that differs inside a stratum → INDETERMINATE', () => {
        for (const [label, c, r, why] of [
          ['a cell trade with no coin', [...mixed.slice(1), { ...mixed[0], coin: '' }], mixed, /stratum key/],
          ['a random trade with side BUY', mixed, [...mixed.slice(1), { ...mixed[0], side: 'BUY' as never }], /stratum key/],
          ['the random arm at another slippage', mixed, mixed.map((t) => ({ ...t, slippagePct: 0.05 })), /slippage/],
        ] as Array<[string, Trade[], Trade[], RegExp]>) {
          const v = versusBaseline(c, r, OPTS);
          expect(v.verdict, label).toBe('INDETERMINATE');
          expect(v.reason, label).toMatch(why);
        }
        // A slippage declared per venue, alike in both arms, is a declaration, not a mismatch.
        const perVenue = mixed.map((t) => ({ ...t, slippagePct: t.venue === 'BITGET' ? 0.04 : 0.02 }));
        expect(versusBaseline(perVenue, times(perVenue, 2), OPTS).verdict).not.toBe('INDETERMINATE');
      });
    });
  });
});

// ── AOE-EXPECTANCY-CORE-W1-R2: the rest of the baseline contract ────────────────────────────────────────────────

/** `n` entries of one stratum on day `d` on S2@24h at its 1 % stop (net R +1.9 / −1.1 at the Binance taker fee):
 *  `targets` targets, then `boths` boths, the rest stops. A long BTC Binance taker entry unless overridden. */
function entries(d: number, n: number, targets: number, o: Partial<Trade> = {}, boths = 0): Trade[] {
  return Array.from({ length: n }, (_, i) => trade({
    kind: i < targets ? 'target' : i < targets + boths ? 'both' : 'stop', bracket: 'S2@24h', stopPct: 1,
    entryMs: T0 + d * DAY + i * 1000, ...o,
  }));
}
/** Each trade of `ts` repeated m times inside its own stratum (the same day, venue, coin and side). */
const mFold = (ts: readonly Trade[], m: number): Trade[] => ts.flatMap((t) => Array.from({ length: m }, (_, j) => ({ ...t, entryMs: t.entryMs + 1 + j })));
/** 30 days of a two-venue, two-coin, two-sided cell with some `both` entries: every stratum of it scores. */
function mixedWithBoth(): Trade[] {
  const out: Trade[] = [];
  for (let d = 0; d < 30; d++) {
    for (let i = 0; i < 12; i++) {
      out.push(trade({
        kind: i % 6 === 5 ? 'both' : (d + i) % 3 === 0 ? 'target' : i % 4 === 1 ? 'timeout' : 'stop', markPct: i % 4 === 1 ? ((d % 5) - 2) / 10 : null,
        bracket: 'S2@24h', stopPct: 1, entryMs: T0 + d * DAY + i * 60_000,
        venue: i % 2 ? 'BITGET' : 'BINANCE', coin: i % 4 < 2 ? 'BTC' : 'ETH', side: i % 3 ? 'long' : 'short',
        fundingR: ((i % 5) - 2) / 100, slippagePct: i % 2 ? 0.03 : 0.01,
      }));
    }
  }
  return out;
}

describe('R2 §4c — the random column is stratum-weighted after the drops', () => {
  /** One stratum of mixedWithBoth: day 3, BINANCE, ETH, short (its one entry is a target). */
  const oneStratum = (t: Trade): boolean =>
    t.venue === 'BINANCE' && t.coin === 'ETH' && t.side === 'short' && Math.floor(t.entryMs / DAY) === Math.floor(T0 / DAY) + 3;

  it('review 3\'s probe B: the cell\'s losing side mostly `both`, identical outcomes wherever both arms score → FAIL with ΔE = 0', () => {
    // 40 days, m = 1. BTC long: 6 entries, the same targets in both arms. BTC short: the cell's are 1 stop and 5 `both`,
    // the random arm's 6 stops. Day-weighted, the random mean mixes in five more shorts than the cell scores and the
    // cell "beats" it; stratum-weighted, the null carries the cell's own scored mix and the comparator's delta is 0.
    const cell: Trade[] = [], random: Trade[] = [];
    for (let d = 0; d < 40; d++) {
      const wins = d % 2 ? 5 : 6;
      cell.push(...entries(d, 6, wins), ...entries(d, 6, 0, { side: 'short' }, 5));
      random.push(...entries(d, 6, wins), ...entries(d, 6, 0, { side: 'short' }));
    }
    const v = versusBaseline(cell, random, OPTS);
    expect(v.m).toBe(1);
    expect(v.lbE).toBeGreaterThan(0);
    expect(v.deltaE).toBe(0);
    expect(v.eRandom).toBe(v.e);
    expect(v.lbDeltaE).toBe(0);
    expect(v.verdict).toBe('FAIL');
  });

  it('on any stratum-proportional draw with identical per-stratum outcomes, ΔE = 0 exactly — `both` drops included, in any order', () => {
    const cell = mixedWithBoth();
    expect(cell.some((t) => t.kind === 'both')).toBe(true);
    for (const m of [1, 2, 3, 5]) {
      for (const [label, random] of [['in order', mFold(cell, m)], ['reversed', mFold(cell, m).reverse()]] as Array<[string, Trade[]]>) {
        const v = versusBaseline(cell, random, OPTS);
        expect(v.m, `m ${m} ${label}`).toBe(m);
        expect(v.deltaE, `m ${m} ${label}`).toBe(0);
        expect(v.eRandom, `m ${m} ${label}`).toBe(v.e);
        expect(v.lbDeltaE, `m ${m} ${label}`).toBe(0);
        expect(v.ubDeltaE, `m ${m} ${label}`).toBe(0);
        expect(v.verdict, `m ${m} ${label}`).toBe('FAIL');
      }
    }
    // Values whose running sum is not n × their mean in floating point (1 stop and 3 timeouts at a 0.3 % mark:
    // −0.5000000000000002 summed, −0.5000000000000001 projected): the cell's column must be the same projection.
    const adversarial: Trade[] = [];
    for (let d = 0; d < 25; d++) {
      adversarial.push(...entries(d, 1, 0), ...entries(d, 3, 0, { kind: 'timeout', markPct: 0.3 }), ...entries(d, 2, 1 + (d % 2), { side: 'short' }, 1));
    }
    for (const m of [1, 2, 3]) {
      const v = versusBaseline(adversarial, mFold(adversarial, m), OPTS);
      expect(v.verdict, `adversarial m ${m}`).not.toBe('INDETERMINATE');
      expect(v.deltaE, `adversarial m ${m}`).toBe(0);
      expect(v.lbDeltaE, `adversarial m ${m}`).toBe(0);
    }
  });

  it('known answer: each day\'s null is Σ_s n_cell_scored(s) × the random arm\'s scored mean in s, not the random day mean', () => {
    // Per day: cell BTC long 3 entries (3 targets), BTC short 2 entries (1 `both`, 1 stop): E = (5.7 − 1.1) ÷ 4 = 1.15;
    // random m = 2: long 6 (2 targets, 4 stops: mean −0.1), short 4 (4 targets: mean +1.9).
    // Stratum-weighted: (3 × −0.1 + 1 × 1.9) ÷ 4 = 0.4. The day-weighted mean would be (−0.6 + 7.6) ÷ 10 = 0.7.
    const cell: Trade[] = [], random: Trade[] = [];
    for (let d = 0; d < MIN_DAYS; d++) {
      cell.push(...entries(d, 3, 3), ...entries(d, 2, 0, { side: 'short' }, 1));
      random.push(...entries(d, 6, 2), ...entries(d, 4, 4, { side: 'short' }));
    }
    const v = versusBaseline(cell, random, OPTS);
    expect(v.verdict).not.toBe('INDETERMINATE');
    expect(v.m).toBe(2);
    expect(v.eRandom).toBeCloseTo(0.4, 12);
    expect(v.e).toBeCloseTo((3 * 1.9 - 1.1) / 4, 12);
    expect(v.deltaE).toBeCloseTo(v.e - 0.4, 12);
  });

  it('a stratum the cell scored in but where every random entry touched both barriers has no null → INDETERMINATE', () => {
    // The day keeps its other strata, so a per-day null would still read; the stratum's own null is what is missing.
    const cell = mixedWithBoth();
    expect(cell.filter(oneStratum).some((t) => t.kind !== 'both')).toBe(true);
    expect(cell.some((t) => !oneStratum(t) && Math.floor(t.entryMs / DAY) === Math.floor(T0 / DAY) + 3)).toBe(true);
    const random = mFold(cell, 2).map((t) => (oneStratum(t) ? { ...t, kind: 'both' as const } : t));
    const v = versusBaseline(cell, random, OPTS);
    expect(v.verdict).toBe('INDETERMINATE');
    expect(v.reason).toMatch(/no null in 1 stratum\(s\)/);
  });

  it('a stratum whose cell entries all touched both barriers weighs nothing: the reading is the one without it', () => {
    const base = mixedWithBoth();
    const cell = base.map((t) => (oneStratum(t) ? { ...t, kind: 'both' as const } : t));
    const random = mFold(base, 2).map((t) => (oneStratum(t) ? { ...t, kind: 'stop' as const, markPct: null } : t));
    const v = versusBaseline(cell, random, OPTS);
    const without = versusBaseline(cell.filter((t) => !oneStratum(t)), random.filter((t) => !oneStratum(t)), OPTS);
    expect(v.verdict).not.toBe('INDETERMINATE');
    expect(v.eRandom).toBe(without.eRandom);
    expect(v.e).toBe(without.e);
    expect(v.deltaE).toBe(0);
  });
});

describe('R2 §4d — the bounds are one-sided at diag-spec.ts ALPHA', () => {
  it('a design whose 2.5 % and 5 % bounds straddle 0 reads at ALPHA: LB(E) is the K = 5 replicate, and FAIL', () => {
    // 20 days of 20 entries on X1@24h (k = 3, a 1 % stop: net +2.9 / −1.1). 18 days at 7 targets (day mean 0.30), 2 days
    // all stops (−1.1). A replicate holding the bad days K times has E = 0.30 − 1.4·K/20; K ~ Bin(20, 0.1) puts
    // P(K ≥ 5) = 4.3 % and P(K ≥ 6) = 1.1 %, so the 2.5 % bound is the K = 5 replicate, E = −0.05, while a 5 % bound
    // would be the K = 4 one, E = +0.02, and PASS. The random arm is all stops, so ΔE clears 0 either way.
    const cell: Trade[] = [], random: Trade[] = [];
    for (let d = 0; d < 20; d++) {
      cell.push(...entries(d, 20, d < 2 ? 0 : 7, { bracket: 'X1@24h', k: 3 }));
      random.push(...entries(d, 20, 0, { bracket: 'X1@24h', k: 3 }));
    }
    const v = versusBaseline(cell, random, { ...OPTS, B: 20_000 });
    expect(ALPHA).toBe(0.025);
    expect(v.alpha).toBe(ALPHA);
    expect(v.e).toBeCloseTo(0.3 - (1.4 * 2) / 20, 12);
    expect(v.lbE).toBeCloseTo(-0.05, 12);
    expect(v.lbDeltaE).toBeGreaterThan(0);
    expect(v.verdict).toBe('FAIL');
  });
});

describe('R2 §4e — two floors, n_eff in trades and minDays in UTC days, both declared', () => {
  /** Review 3's probe A: 300 entries a day, 120 targets in the cell and 100 in the random arm, every day alike. */
  function probeA(D: number): [Trade[], Trade[]] {
    const cell: Trade[] = [], random: Trade[] = [];
    for (let d = 0; d < D; d++) { cell.push(...entries(d, 300, 120)); random.push(...entries(d, 300, 100)); }
    return [cell, random];
  }

  it('review 3\'s probe A at D = 2 (and 3, 5, minClusters − 1) → INDETERMINATE, under-clustered — though its bounds clear 0', () => {
    for (const D of [2, 3, 5, MIN_DAYS - 1]) {
      const v = versusBaseline(...probeA(D), OPTS);
      expect(v.verdict, `D ${D}`).toBe('INDETERMINATE');
      expect(v.reason, `D ${D}`).toMatch(/under-clustered/);
      expect(v.days, `D ${D}`).toBe(D);
      expect(v.nEff, `D ${D}`).toBeGreaterThanOrEqual(OPTS.minNEff);
      expect(v.lbE, `D ${D}`).toBeGreaterThan(0);
      expect(v.lbDeltaE, `D ${D}`).toBeGreaterThan(0);
    }
  });

  it('the same probe at D = minClusters reads, and PASSes: the day floor is what refused it', () => {
    const v = versusBaseline(...probeA(MIN_DAYS), OPTS);
    expect(v.days).toBe(MIN_DAYS);
    expect(v.verdict).toBe('PASS');
    expect(v.e).toBeCloseTo(0.1, 12);
    expect(v.eRandom).toBeCloseTo(-0.1, 12);
  });

  it('a declared minDays above the estate floor binds: 25 days declared, 20 read → under-clustered; 25 read → PASS', () => {
    const opts = { ...OPTS, minDays: MIN_DAYS + 5 };
    const short = versusBaseline(...probeA(MIN_DAYS), opts);
    expect(short.verdict).toBe('INDETERMINATE');
    expect(short.reason).toMatch(/under-clustered: 20 UTC day\(s\) < 25/);
    expect(versusBaseline(...probeA(MIN_DAYS + 5), opts).verdict).toBe('PASS');
  });

  it('the day floor counts the cell\'s SCORED days: a day whose cell entries all touched both barriers is no cluster', () => {
    const [cell, random] = probeA(MIN_DAYS);
    const lastDay = Math.floor(T0 / DAY) + MIN_DAYS - 1;
    const v = versusBaseline(cell.map((t) => (Math.floor(t.entryMs / DAY) === lastDay ? { ...t, kind: 'both' as const } : t)), random, OPTS);
    expect(v.days).toBe(MIN_DAYS - 1);
    expect(v.verdict).toBe('INDETERMINATE');
    expect(v.reason).toMatch(/under-clustered/);
  });
});

describe('purity — no I/O, no clock, no environment in the module\'s own code', () => {
  // Budget declared: the block names process modules in its patterns, which scripts/check-test-budget.mjs reads as a spawn.
  it('neither source file reads the clock, the environment, a file or a process', { timeout: 10_000 }, () => {
    for (const f of ['expectancy.ts', 'brackets.ts']) {
      const src = readFileSync(join(__dirname, '..', '..', 'src', 'scripts', 'expectancy', f), 'utf8').replace(/^\s*\/\/.*$/gm, '');
      for (const bad of [/process\./, /Date\.now/, /new Date/, /Math\.random/, /performance\.now/, /from 'node:/, /from '(fs|child_process|os|path)'/, /require\(/]) {
        expect(bad.test(src), `${f} matches ${bad}`).toBe(false);
      }
    }
  });
});
