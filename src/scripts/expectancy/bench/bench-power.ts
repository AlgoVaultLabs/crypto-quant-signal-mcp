// expectancy/bench/bench-power.ts — AOE-EXPECTANCY-BENCH-W1 CH2: m and the power of each cell, from the realized
// skeleton alone (no outcome).
//
//   m        the smallest whole m ≥ 1 at which the expected count of strata with cell entries and no scored random
//            entry, Σ_cells Σ_s q_b^(m · n(s)), is below `threshold` (0.01). q_b is the bracket's `both` rate, or its
//            directionless upper bound (bench-sim.ts `spansBoth`) when no pre-2020 archive serves the rate.
//   power    the null simulated on the cell's realized strata and stops, through expectancy.ts `versusBaseline`'s own
//            bootstrap: each entry's R is the break-even bracket's mean and variance (target w.p. p* = (1 + c̄)/(1 + k)),
//            with a within-UTC-day correlation ρ̂ drawn independently per arm (no cancellation credited to the pairing),
//            carried as a timeout at markPct = R × stop. SE = (UB − LB of ΔE) ÷ (2 z), z the one-sided ALPHA quantile.
//            The powerAt multiple is 2.80 · SE ÷ δ; above 1 the cell is UNDERPOWERED and not read.
import { bracketById, kOf } from '../brackets.js';
import { costR, pStarOf, versusBaseline, type Trade, type TradeSide } from '../expectancy.js';
import { ALPHA } from '../../regime-diag/diag-spec.js';
import { rngFor } from '../../regime-diag/rng.js';
import { identifiable, DAY_MS, VENUE } from './bench-spec.js';

/** One cell of the realized skeleton, by stratum (UTC day, coin): [day, coin, eligible entries], with the summed cost
 *  c in R (expectancy.ts `costR` per entry) and the summed stop % of its entries. Calls only, no outcome. */
export interface CellSkeleton {
  tf: string; side: TradeSide; bracket: string; venue: string;
  strata: ReadonlyArray<readonly [number, string, number]>;
  cSum: number; stopSum: number;
}

/** The cell skeleton of eligible entries [UTC day, stop %, coin]; strata in (day, coin) order. */
export function cellSkeletonOf(tf: string, side: TradeSide, bracket: string, entries: Iterable<readonly [number, number, string]>, slippagePct: number, venue: string = VENUE): CellSkeleton {
  const m = new Map<string, [number, string, number]>();
  let cSum = 0, stopSum = 0;
  for (const [d, stop, coin] of entries) {
    const k = `${d}|${coin}`;
    const g = m.get(k) ?? [d, coin, 0];
    g[2]++;
    m.set(k, g);
    cSum += costR(venue, stop, 'taker', slippagePct) ?? NaN;
    stopSum += stop;
  }
  const strata = [...m.values()].sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return { tf, side, bracket, venue, strata, cSum, stopSum };
}
export const entriesOf = (c: CellSkeleton): number => c.strata.reduce((s, x) => s + x[2], 0);

/** Σ over cells and their strata of q^(m · n(s)). */
export function expectedEmpty(cells: readonly CellSkeleton[], q: (bracket: string) => number, m: number): number {
  let s = 0;
  for (const c of cells) { const qb = q(c.bracket); if (qb <= 0) continue; for (const [, , n] of c.strata) s += qb ** (m * n); }
  return s;
}

export function mOf(cells: readonly CellSkeleton[], q: (bracket: string) => number, threshold = 0.01, maxM = 64): { m: number; expected: number } {
  for (let m = 1; m <= maxM; m++) { const e = expectedEmpty(cells, q, m); if (e < threshold) return { m, expected: e }; }
  throw new Error(`mOf: no m ≤ ${maxM} brings the expected empty strata below ${threshold}`);
}

/** The one-sided ALPHA normal quantile (Acklam's rational approximation; |error| < 1.2e-9). */
export function zOf(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const q = Math.min(p, 1 - p);
  let x: number;
  if (q < 0.02425) {
    const r = Math.sqrt(-2 * Math.log(q));
    x = (((((c[0] * r + c[1]) * r + c[2]) * r + c[3]) * r + c[4]) * r + c[5]) / ((((d[0] * r + d[1]) * r + d[2]) * r + d[3]) * r + 1);
  } else {
    const r = q - 0.5, s = r * r;
    x = ((((((a[0] * s + a[1]) * s + a[2]) * s + a[3]) * s + a[4]) * s + a[5]) * r) / (((((b[0] * s + b[1]) * s + b[2]) * s + b[3]) * s + b[4]) * s + 1);
  }
  return p > 0.5 ? -x : x;
}

export interface PowerOpts { m: number; rho: number; B: number; seed: string; slippagePct: number; minDays: number; deltaR: number }
export interface Power { n: number; strata: number; days: number; cMean: number; pStar: number; se: number; multiple: number; reason: string }

export function powerOf(c: CellSkeleton, o: PowerOpts): Power {
  const br = bracketById(c.bracket);
  if (br === null) throw new Error(`powerOf: unknown bracket ${c.bracket}`);
  const k = kOf(br);
  const n = entriesOf(c);
  const days = new Set(c.strata.map((s) => s[0])).size;
  const base = { n, strata: c.strata.length, days, cMean: NaN, pStar: NaN, se: NaN, multiple: Infinity };
  if (n === 0) return { ...base, reason: 'no eligible entry' };
  const cMean = c.cSum / n, pStar = pStarOf(cMean, k);
  // Each simulated entry's net R is sd · (√ρ · day effect + √(1 − ρ) · own noise): its gross R is its own cost plus
  // that, so the stop it carries cancels. A fixed-% bracket carries its stop; a σ bracket its cell's mean stop.
  const stop = br.sigma ? c.stopSum / n : br.stop;
  const c0 = costR(c.venue, stop, 'taker', o.slippagePct)!;
  const sd = (k + 1) * Math.sqrt(Math.max(0, pStar * (1 - pStar)));
  const rnd = rngFor(`${o.seed}|power|${c.tf}|${c.side}|${c.bracket}`);
  const gauss = (): number => { let u = 0; while (u === 0) u = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); };
  const sr = Math.sqrt(o.rho), se1 = Math.sqrt(1 - o.rho);
  const cell: Trade[] = [], random: Trade[] = [];
  let day = NaN, f0 = 0, f1 = 0;
  for (const [d, coin, ns] of c.strata) {
    if (d !== day) { day = d; f0 = gauss(); f1 = gauss(); }
    const trade = (f: number): Trade => ({ kind: 'timeout', stopPct: stop, markPct: (c0 + sd * (sr * f + se1 * gauss())) * stop, bracket: br.id, k, venue: c.venue, coin, side: c.side, tier: 'taker', slippagePct: o.slippagePct, fundingR: 0, entryMs: d * DAY_MS + 1 });
    for (let j = 0; j < ns; j++) cell.push(trade(f0));
    for (let j = 0; j < o.m * ns; j++) random.push(trade(f1));
  }
  const v = versusBaseline(cell, random, { minNEff: 0, minDays: o.minDays, B: o.B, seed: rngFor(`${o.seed}|power-boot|${c.tf}|${c.side}|${c.bracket}`)() * 0xffffffff >>> 0 });
  if (!Number.isFinite(v.lbDeltaE) || !Number.isFinite(v.ubDeltaE)) return { ...base, cMean, pStar, reason: v.reason || 'no bound' };
  const se = (v.ubDeltaE - v.lbDeltaE) / (2 * zOf(1 - ALPHA));
  return { ...base, cMean, pStar, se, multiple: (2.8 * se) / o.deltaR, reason: days < o.minDays ? `under-clustered: ${days} day(s)` : '' };
}

/**
 * ρ̂: the within-UTC-day (intraclass) correlation of net R, by the one-way ANOVA estimator over day groups, and the
 * upper 97.5 % bound from a seeded bootstrap of the days (`B` resamples; the bound is floored at 0). §5 sizes power at
 * that bound. Groups are the days' net R values; a day with one value adds no within-day pair but counts as a day.
 */
export function iccOf(groups: readonly Float64Array[], B: number, seed: string): { rho: number; upper: number; days: number; n: number } {
  const D = groups.length;
  if (D < 2) throw new Error(`iccOf: ${D} day(s); at least 2 days are needed`);
  const est = (gs: readonly Float64Array[]): number => {
    let N = 0, S = 0, Q = 0, sq = 0, ss = 0;
    for (const g of gs) { let s = 0; for (const x of g) s += x; N += g.length; S += s; Q += g.length * g.length; sq += (s * s) / g.length; for (const x of g) ss += x * x; }
    const d = gs.length;
    if (N - d < 1) throw new Error('iccOf: no within-day pair (every day holds one value)');
    const ssb = sq - (S * S) / N, ssw = ss - sq;
    const msb = ssb / (d - 1), msw = ssw / (N - d), n0 = (N - Q / N) / (d - 1);
    const den = msb + (n0 - 1) * msw;
    return den === 0 ? 0 : (msb - msw) / den;
  };
  const rho = est(groups);
  const rnd = rngFor(`${seed}|icc`);
  const rs: number[] = [];
  for (let b = 0; b < B; b++) {
    const pick: Float64Array[] = [];
    for (let i = 0; i < D; i++) pick.push(groups[Math.floor(rnd() * D)]);
    try { rs.push(est(pick)); } catch { /* a resample of single-value days holds no pair: skipped */ }
  }
  rs.sort((x, y) => x - y);
  const q = rs.length > 0 ? rs[Math.min(rs.length - 1, Math.ceil(0.975 * rs.length) - 1)] : NaN;
  return { rho, upper: Math.min(1, Math.max(0, q)), days: D, n: groups.reduce((s, g) => s + g.length, 0) };
}

// ── AOE-EXPECTANCY-BENCH-W1-R2: one m ──────────────────────────────────────────────────────────────────────────────
/**
 * The cells pass's power table at the registered m (`o.m`, REGISTERED.m): every venue's power and its read use one m.
 * `mSkeleton` is the m this skeleton alone would give (`mOf`), reported beside it, never used; `expected` is the
 * expected count of empty strata at `o.m`.
 */
export function cellsPowerOf(
  all: ReadonlyArray<CellSkeleton & { drops: Partial<Record<string, number>> }>,
  q: (bracket: string) => number,
  o: Omit<PowerOpts, 'rho'> & { rhoOf: (c: CellSkeleton) => number },
): { m: number; mSkeleton: number | null; expected: number; rows: Array<{ cell: string; identifiable: boolean; rho: number; n: number; strata: number; days: number; cMean: number; pStar: number; se: number; multiple: number; underpowered: boolean; drops: Partial<Record<string, number>>; reason: string }> } {
  let mSkeleton: number | null;
  try { mSkeleton = mOf(all, q).m; } catch { mSkeleton = null; }
  const rows = all.map((c) => {
    const rho = o.rhoOf(c);
    const p = powerOf(c, { m: o.m, rho, B: o.B, seed: o.seed, slippagePct: o.slippagePct, minDays: o.minDays, deltaR: o.deltaR });
    return { cell: `${c.tf}|${c.side}|${c.bracket}`, identifiable: identifiable(c.tf), rho, n: p.n, strata: p.strata, days: p.days, cMean: p.cMean, pStar: p.pStar, se: p.se, multiple: p.multiple, underpowered: !(p.multiple <= 1), drops: c.drops, reason: p.reason };
  });
  return { m: o.m, mSkeleton, expected: expectedEmpty(all, q, o.m), rows };
}
