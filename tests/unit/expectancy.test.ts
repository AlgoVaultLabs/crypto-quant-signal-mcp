// tests/unit/expectancy.test.ts — AOE-EXPECTANCY-CORE-W1 (ARC-AOE-AUTOTUNE T1).
//
// Known answers on synthetic inputs only (no figure from any read enters this public repo):
//   c at 0.5 / 1 / 2 % stops at the Binance taker fee = 0.20R / 0.10R / 0.05R;
//   p* = (1 + c) / (1 + k) for k = 0.5, 1, 1.5, 2, 3 at c = 0, 0.05, 0.20;
//   a seeded driftless walk with barriers (+k·s, −s) gives E_random within its interval of −c.
// Each registered mutation (drop c · swap k · admit `both` · drop the day cluster · drop fundingR) turns one named
// test below red; the wave's status entry lists them.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { VENUE_FEE_ROWS } from '../../src/lib/venue-fees.js';
import { ALPHA } from '../../src/scripts/regime-diag/diag-spec.js';
import { mulberry32 } from '../../src/scripts/regime-diag/rng.js';
import {
  costR, netE, pStarOf, tradeR, versusBaseline, type Trade, type TradeOutcome,
} from '../../src/scripts/expectancy/expectancy.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2025, 0, 6);

/** The registered bracket each k of these tests trades: a σ bracket where one exists (each trade carries its own stop %). */
const BRACKET_OF_K: Record<number, string> = { 0.5: 'S9@24h', 1: 'S7@24h', 1.5: 'S1@24h', 2: 'S5@24h', 3: 'X2@24h' };
/** A Binance taker trade at a 1 % stop (c = 0.10R) on its k's bracket, no slippage, no funding, unless overridden. */
function trade(o: Partial<Trade> & Pick<TradeOutcome, 'kind'>): Trade {
  const k = o.k ?? 2;
  return { stopPct: 1, markPct: null, k, bracket: BRACKET_OF_K[k] ?? 'S5@24h', venue: 'BINANCE', tier: 'taker', slippagePct: 0, fundingR: 0, entryMs: T0, ...o };
}
const many = (n: number, o: Partial<Trade> & Pick<TradeOutcome, 'kind'>): Trade[] => Array.from({ length: n }, (_, i) => trade({ entryMs: T0 + i * 60_000, ...o }));
const OPTS = { minNEff: 10, B: 2000, seed: 20261204 } as const;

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
    for (const [stop, c] of [[2, 0.05], [0.5, 0.2]] as const) {
      for (const k of [0.5, 1, 1.5, 2, 3]) {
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
      random.push(trade({ kind: 'target', k: 1, entryMs: T0 + d * DAY + 7 }), trade({ kind: 'stop', k: 1, entryMs: T0 + d * DAY + 11 }));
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

    it('opts.minNEff, B or seed missing or not finite: there is no default', () => {
      for (const opts of [
        { B: 2000, seed: 1 }, { ...OPTS, minNEff: NaN }, { ...OPTS, minNEff: Infinity }, { ...OPTS, B: 0 }, { ...OPTS, B: 1.5 }, { ...OPTS, seed: NaN }, { minNEff: 10, B: 2000 },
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
      expect(v.reason).toMatch(/1 cell day\(s\) have no random entry/);
    });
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
