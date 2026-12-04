// tests/unit/expectancy-null-calibration.test.ts — AOE-EXPECTANCY-CORE-W1-R2 (ARC-AOE-AUTOTUNE T1).
//
// The false-PASS rate of versusBaseline at the break-even boundary, at the estate's cluster floor. Synthetic and seeded:
// no figure from any read enters this public repo.
//
// THE BOUNDARY. One bracket (S2@24h: k = 2, a fixed 1 % stop), Binance taker, no slippage, no funding, so c = 0.10R.
// The cell's target rate is the break-even p* = (1 + c) ÷ (1 + k), so its true E is 0 after fees; the random arm's is
// 1 ÷ (1 + k), a driftless walk's, so its E is −c. ΔE is truly +c > 0, so a PASS needs LB(E) > 0: every PASS here is
// false, and its rate is the test's size at one-sided ALPHA (nominal 2.5 %). Two strata a day (BTC long, ETH short),
// the random arm drawn on the same strata (m = 1), D = CLUSTER_EDGE_CONTRACT.minClusters UTC days.
//
// Review 3 measured the size WITHOUT a day floor: 18 % at D = 2, 7 % at D = 3, 2.7 % at D = 20. R2's floor refuses
// D < minClusters, so the only sizes left to read are at D ≥ minClusters, and this test bounds the lowest of them.
//
// Budget: pure computation, no process, no file; measured ~1–2 s locally, declared 60 s for a slower CI runner.
import { describe, expect, it } from 'vitest';
import { CLUSTER_EDGE_CONTRACT } from '../../src/scripts/dwr-cluster-edge.js';
import { ALPHA } from '../../src/scripts/regime-diag/diag-spec.js';
import { mulberry32 } from '../../src/scripts/regime-diag/rng.js';
import { costR, versusBaseline, type Trade, type Versus } from '../../src/scripts/expectancy/expectancy.js';

const DAY = 86_400_000;
const T0 = Date.UTC(2025, 0, 6);
const D = CLUSTER_EDGE_CONTRACT.minClusters;
const REPS = 300;
/** Entries per stratum per day: two strata a day, 50 entries a day per arm. */
const PER_STRATUM = 25;
const K = 2;
const C = costR('BINANCE', 1, 'taker', 0) as number;
/** The break-even target rate: E = p·k − (1 − p) − c = 0. */
const P_CELL = (1 + C) / (1 + K);
/** A driftless walk's target rate at barriers (+k·s, −s). */
const P_RANDOM = 1 / (1 + K);
const STRATA: ReadonlyArray<Pick<Trade, 'coin' | 'side'>> = [{ coin: 'BTC', side: 'long' }, { coin: 'ETH', side: 'short' }];
const SEED = 20261204;
const OPTS = { minNEff: 50, minDays: D, B: 400 } as const;

/** One arm: `days` UTC days × STRATA × PER_STRATUM entries on S2@24h, each a target with probability `p`, else a stop. */
function arm(rnd: () => number, days: number, p: number): Trade[] {
  const out: Trade[] = [];
  for (let d = 0; d < days; d++) {
    for (const s of STRATA) {
      for (let i = 0; i < PER_STRATUM; i++) {
        out.push({
          kind: rnd() < p ? 'target' : 'stop', stopPct: 1, markPct: null, bracket: 'S2@24h', k: K,
          venue: 'BINANCE', coin: s.coin, side: s.side, tier: 'taker', slippagePct: 0, fundingR: 0,
          entryMs: T0 + d * DAY + i * 60_000,
        });
      }
    }
  }
  return out;
}

interface Tally { pass: number; fail: number; indeterminate: number; reasons: Set<string>; meanE: number; ms: number }

/** `reps` seeded replicates of a cell at target rate `pCell` against its random arm on the same strata. */
function run(reps: number, days: number, pCell: number, seed: number): Tally {
  const t0 = performance.now();
  const rnd = mulberry32(seed);
  const tally: Tally = { pass: 0, fail: 0, indeterminate: 0, reasons: new Set(), meanE: 0, ms: 0 };
  for (let r = 0; r < reps; r++) {
    const cell = arm(rnd, days, pCell);
    const random = arm(rnd, days, P_RANDOM);
    const v: Versus = versusBaseline(cell, random, { ...OPTS, seed: (seed + 7919 * (r + 1)) >>> 0 });
    if (v.verdict === 'PASS') tally.pass++;
    else if (v.verdict === 'FAIL') tally.fail++;
    else { tally.indeterminate++; tally.reasons.add(v.reason.replace(/\d+(\.\d+)?/g, '#')); }
    tally.meanE += v.e / reps;
  }
  tally.ms = performance.now() - t0;
  return tally;
}

describe('versusBaseline null calibration — break-even cell, random arm on the same strata, D = minClusters', () => {
  it('the construction is the boundary: p* at k = 2 and c = 0.10, so the cell\'s true E is 0 and the random arm\'s is −c', () => {
    expect(D).toBe(20);
    expect(ALPHA).toBe(0.025);
    expect(C).toBeCloseTo(0.1, 12);
    expect(P_CELL * K - (1 - P_CELL) - C).toBeCloseTo(0, 12);
    expect(P_RANDOM * K - (1 - P_RANDOM) - C).toBeCloseTo(-C, 12);
  });

  it(`false-PASS rate ≤ 5 % over ${REPS} seeded replicates at D = minClusters, every replicate read`, { timeout: 60_000 }, () => {
    const t = run(REPS, D, P_CELL, SEED);
    const rate = t.pass / REPS;
    // The record: the size, the replicate count and the runtime, beside the nominal α.
    // eslint-disable-next-line no-console
    console.log(`EXPECTANCY_NULL_CALIBRATION: false-PASS ${t.pass}/${REPS} = ${(100 * rate).toFixed(2)} % at D = ${D} UTC days, `
      + `${2 * PER_STRATUM} entries/day/arm, B = ${OPTS.B}, one-sided α = ${ALPHA} · FAIL ${t.fail} · INDETERMINATE ${t.indeterminate} · `
      + `mean E ${t.meanE.toFixed(4)} · runtime ${Math.round(t.ms)} ms`);
    // Vacuity guard where the corpus is CONSTRUCTED: a low false-PASS rate means nothing if the replicates were refused.
    expect(t.indeterminate, [...t.reasons].join(' | ')).toBe(0);
    expect(t.pass + t.fail).toBe(REPS);
    // The draws sit on the boundary: the mean E over replicates is 0 within ~4 standard errors (SE ≈ 0.0026R).
    expect(Math.abs(t.meanE)).toBeLessThan(0.01);
    expect(rate).toBeLessThanOrEqual(0.05);
  });

  it('the harness can PASS: a cell clearly above break-even (target rate 1/2, E = +0.40R) passes in ≥ 90 % of replicates', { timeout: 60_000 }, () => {
    const t = run(50, D, 0.5, SEED + 1);
    expect(t.indeterminate).toBe(0);
    expect(t.pass / 50).toBeGreaterThanOrEqual(0.9);
  });

  it('below the floor nothing reads: at D = 2 every replicate is INDETERMINATE, under-clustered', { timeout: 60_000 }, () => {
    const rnd = mulberry32(SEED + 2);
    for (let r = 0; r < 20; r++) {
      const v = versusBaseline(arm(rnd, 2, P_CELL), arm(rnd, 2, P_RANDOM), { ...OPTS, seed: r + 1 });
      expect(v.verdict, `replicate ${r}`).toBe('INDETERMINATE');
      expect(v.reason, `replicate ${r}`).toMatch(/under-clustered/);
    }
  });
});
