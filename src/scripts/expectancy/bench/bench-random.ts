// expectancy/bench/bench-random.ts — AOE-EXPECTANCY-BENCH-W1: the same-bracket random arm (the task's "Random arm").
//
// For each stratum s = (UTC day, venue, coin, side) of a cell, m · n_cell(s) entries drawn uniformly, with replacement,
// from the stratum's pool: the decision times of the same (coin, tf) grid that UTC day at which the served call scored
// and the bracket's entry is eligible (path, funding, σ, hold end). Eligibility reads data availability only, never an
// outcome, so no random entry drops after it is drawn and n_random(s) = m · n_cell(s) holds by construction (T1's
// stratum-proportional baseline, expectancy.ts `strataMultiple`). Each stratum draws from its own stream, seeded by
// sha256(`<seed>|<stratum key>`) (regime-diag/rng.ts `rngFor`): the arm does not depend on the order strata are visited.
import { rngFor } from '../../regime-diag/rng.js';
import { DAY_MS } from './bench-spec.js';

/** The stratum key T1 matches on: UTC day of entry, venue, coin, side (expectancy.ts `stratumOf`'s parts). */
export const stratumKey = (entryMs: number, venue: string, coin: string, side: string): string =>
  JSON.stringify([Math.floor(entryMs / DAY_MS), venue, coin, side]);

export interface StratumDraw { key: string; nCell: number; pool: Int32Array }

/**
 * m · n_cell(s) draws per stratum from its pool, in draw order. `eligible` narrows the pool lazily (rejection: a draw
 * outside it is redrawn from the same stream), which is a uniform draw from the eligible members. Throws on a
 * non-whole m, an empty pool, n_cell < 1, or a pool with no eligible member.
 */
export function drawRandom(strata: readonly StratumDraw[], m: number, seed: string, eligible: (x: number) => boolean = () => true): Map<string, Int32Array> {
  if (!(Number.isInteger(m) && m >= 1)) throw new Error(`drawRandom: m must be a whole number ≥ 1, got ${m}`);
  const out = new Map<string, Int32Array>();
  for (const s of strata) {
    if (!(Number.isInteger(s.nCell) && s.nCell >= 1)) throw new Error(`drawRandom: n_cell must be ≥ 1 in stratum ${s.key}`);
    if (s.pool.length === 0) throw new Error(`drawRandom: empty pool in stratum ${s.key}`);
    if (out.has(s.key)) throw new Error(`drawRandom: stratum ${s.key} twice`);
    const rnd = rngFor(`${seed}|${s.key}`);
    const d = new Int32Array(m * s.nCell);
    const no = new Set<number>();
    for (let i = 0; i < d.length;) {
      const x = s.pool[Math.floor(rnd() * s.pool.length)];
      if (no.has(x)) continue;
      if (!eligible(x)) {
        no.add(x);
        if (no.size >= new Set(s.pool).size) throw new Error(`drawRandom: no eligible member in the pool of stratum ${s.key}`);
        continue;
      }
      d[i++] = x;
    }
    out.set(s.key, d);
  }
  return out;
}
