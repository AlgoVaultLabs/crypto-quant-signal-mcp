// expectancy/expectancy.ts — AOE-EXPECTANCY-CORE-W1 (ARC-AOE-AUTOTUNE T1): net expectancy in R, after fees, beside the
// same-bracket random-entry baseline. Every read of the arc computes E through this one module (single derivation).
//
// PURE: no I/O, no clock, no environment. Every input is an argument and nothing has a default: the fee tier, the
// slippage, the funding term, the n_eff floor, the day floor, the resample count and the seed are declared by the
// caller (the registration's FEE_TIER: and BASELINE:, audits/PREREGISTRATION-PROCEDURE.md §4f), or the reading is
// refused.
//
//   R    the stop distance. Target first → +k · stop first → −1 · neither by the hold end → the side-signed
//        mark-to-market return ÷ the stop %. Target and stop in one bar (`both`) has no R: dropped and counted, as
//        regime-diag/labeler.ts does (`both_touch`).
//   c    the round trip in R: (2 × the per-side fee % + the declared slippage %) ÷ the trade's own stop % — a σ
//        bracket gives every trade its own stop, so its own c. The fee is src/lib/venue-fees.ts's row for the venue
//        (taker: `takerFeeBps`; maker: the row's `makerPct`). A venue without a row is UNPRICED (null), never priced
//        at a default; a trade on it poisons its arm's E rather than leaving it.
//   E    mean(R − fundingR − c) over the scored trades. fundingR is per trade and by side (+ paid, − received).
//   p*   (1 + c̄) ÷ (1 + k), the break-even target rate of a fixed-k bracket; p is targets ÷ (targets + stops).
//
// THE CLAIM A CELL PROVES (versusBaseline): LB(E) > 0 AND LB(ΔE) > 0, ΔE = E − E_random, one-sided at diag-spec.ts
// `ALPHA`, clustered by the UTC day of entry. Three states: PASS · FAIL · INDETERMINATE (under either declared floor,
// or any NaN / ±Infinity / unpriced input, or a baseline that is not matched on bracket, fee tier and stratum).
//
// TWO FLOORS, BOTH DECLARED, NEITHER WITH A DEFAULT (AOE-EXPECTANCY-CORE-W1-R2). `minNEff` is in TRADES: ADS-1's
// design-effect count, which equals n whenever the day ICC is ≤ 0, so on its own it cannot stop a reading on two or
// three days, where a nearest-rank bound of a D-cluster bootstrap is the worst day's mean. `minDays` is in CLUSTERS,
// the cell's scored UTC days, and may not be declared below dwr-cluster-edge.ts `CLUSTER_EDGE_CONTRACT.minClusters`,
// the estate's one cluster floor (PROCEDURE §5: state the cluster floor, never a row floor); fewer days than it is
// INDETERMINATE, under-clustered. Measured without it on synthetic draws (AOE-EXPECTANCY-CORE-W1 review 3), a
// break-even cell read PASS 18 % of the time at 2 days against a nominal 2.5 %. The size AT the floor is measured by
// tests/unit/expectancy-null-calibration.test.ts.
//
// THE CLUSTERED STATISTIC (R0). The paired day-cluster bootstrap of regime-challenge/paired-stats.ts: `pairedStat`
// (θ = cell − random, both arms re-evaluated on the same resample) under regime-diag/engine.ts `bootstrap` (whole
// clusters resampled with replacement), the construction paired-stats.ts's own A5 ratio uses. paired-stats.ts reads
// its bounds and effective clusters through the python bridge (regime-diag/prims.ts, a subprocess); this module may
// do no I/O, so the bound is the estate's `ci_lower` / `ci_upper` (src/scripts/cluster-perm-stats.py, nearest
// rank) through its exact TS port `ciLowerNearestRank` (dwr-cluster-edge.ts), and n_eff is ADS-1's day-clustered
// design-effect count — n ÷ (1 + (m* − 1)·max(ρ, 0)) — through ads1/core.ts `iccAnova`, `mStar`, `kishNEff`
// (ports of cluster-perm-stats.py). src/scripts/edge-stats.ts holds no clustered statistic (Wilson, PT, BH and
// Bonferroni are row-level), so it is not used. No interval is implemented here.
//
// THE COMPARATOR'S OWN DELTA IS ZERO BY CONSTRUCTION. A cross-population delta is about the thing under test only
// when nothing but the entry differs between the arms, so versusBaseline reads only when every declared input matches:
//   - THE BRACKET AND THE TIER. Every trade names its bracket id; the id resolves through brackets.ts `bracketById`,
//     the trade's k must be `kOf` of that bracket, and a fixed-% bracket (every bracket but a σ one) fixes the stop,
//     so the trade's stop % must be the bracket's; otherwise the trade is UNBRACKETED and poisons its arm, as an
//     unpriced one does. Both arms together carry exactly one bracket id and one fee tier. k alone is no match:
//     S2@24h, S2@4h and S5@24h all have k = 2. A σ bracket's stop is each trade's own multiple of σ_H.
//   - THE STRATUM. A stratum is (UTC day of entry, venue, coin, side). The random arm is STRATUM-PROPORTIONAL: one
//     whole m ≥ 1 with n_random(s) = m · n_cell(s) in every stratum s, counted over entries (a `both` is an entry),
//     and no stratum in one arm only. The entries are then mix-matched in day, venue, coin and side, fees included,
//     and a multi-venue study stays legal. The declared slippage is one value per stratum across both arms.
//   - THE NULL IS STRATUM-WEIGHTED, AFTER THE DROPS. `both` entries drop out of the two arms unevenly, so matched
//     entries do not make matched scored mixes. Each UTC day's null is Σ_s n_cell_scored(s) × the random arm's scored
//     mean in s, over the day's strata: the null carries the cell's own scored mix, never the random arm's. A stratum
//     the cell scored in but the random arm did not has no null, and the reading is INDETERMINATE. The cell's column
//     is the same projection of its own scored means, and each mean is a function of the stratum's distribution alone
//     (`distributionMean`), so a random arm with the cell's per-stratum outcomes, in any order and any multiple m, gives
//     ΔE = 0 exactly, replicate by replicate: not a 1e-17 residue that a "> 0" bound would read as an edge.
import { bracketById, kOf } from './brackets.js';
import { VENUE_FEE_ROWS, takerFeeBps } from '../../lib/venue-fees.js';
import { iccAnova, kishNEff, mStar } from '../ads1/core.js';
import { CLUSTER_EDGE_CONTRACT, ciLowerNearestRank } from '../dwr-cluster-edge.js';
import { pairedStat } from '../regime-challenge/paired-stats.js';
import { ALPHA } from '../regime-diag/diag-spec.js';
import { bootstrap, type Acc, type Ctx, type Stat } from '../regime-diag/engine.js';
import { mulberry32 } from '../regime-diag/rng.js';

export type FeeTier = 'taker' | 'maker';
export type OutcomeKind = 'target' | 'stop' | 'timeout' | 'both';

/** How one trade ended, in the trade's own stop units. */
export interface TradeOutcome {
  readonly kind: OutcomeKind;
  /** The trade's stop distance, % of entry (a σ bracket's is its own multiple of σ_H). */
  readonly stopPct: number;
  /** Side-signed mark-to-market return at the hold end, % of entry. Read only for `timeout`. */
  readonly markPct: number | null;
}

export type TradeSide = 'long' | 'short';

/** One scored trade of a cell or of its random baseline. No field has a default. */
export interface Trade extends TradeOutcome {
  /** The registered bracket the trade exits on (brackets.ts `BRACKET_MENU` id, e.g. `S2@24h`). A fixed-% bracket's
   *  trade carries the bracket's own stop as `stopPct`. */
  readonly bracket: string;
  /** The bracket's R:R, target ÷ stop: must equal brackets.ts `kOf(bracketById(bracket))`. */
  readonly k: number;
  /** The venue whose fee row prices the round trip (venue-fees.ts `exchange`). A stratum key. */
  readonly venue: string;
  /** The traded coin. A stratum key. */
  readonly coin: string;
  /** The side of the entry. A stratum key. */
  readonly side: TradeSide;
  readonly tier: FeeTier;
  /** Declared slippage and spread, % of notional over the whole round trip: one value per stratum across both arms. */
  readonly slippagePct: number;
  /** Funding over the hold, in R, by side: + paid, − received. */
  readonly fundingR: number;
  /** Entry instant, epoch ms. Its UTC day is the independence unit and a stratum key. */
  readonly entryMs: number;
}

const DAY_MS = 86_400_000;
/** The cluster of a trade: the UTC day of its entry. */
const utcDay = (ms: number): number => Math.floor(ms / DAY_MS);

/** The per-side fee of a venue at a tier, % of notional, or null when the venue (or tier) has no row. */
function sideFeePct(venue: string, tier: FeeTier): number | null {
  if (tier === 'taker') {
    const bps = takerFeeBps(venue);
    return bps === null ? null : bps / 100;
  }
  if (tier === 'maker') return VENUE_FEE_ROWS.find((r) => r.exchange === venue)?.makerPct ?? null;
  return null;
}

/**
 * c = round-trip fee % ÷ stop %: (2 × the per-side fee + `slippagePct`) ÷ `stopPct`. Null for a venue with no fee
 * row (never a default fee); NaN for a stop that is not a positive finite % or a slippage that is not a finite % ≥ 0.
 */
export function costR(venue: string, stopPct: number, tier: FeeTier, slippagePct: number): number | null {
  const fee = sideFeePct(venue, tier);
  if (fee === null) return null;
  if (!(Number.isFinite(stopPct) && stopPct > 0) || !(Number.isFinite(slippagePct) && slippagePct >= 0)) return NaN;
  return (2 * fee + slippagePct) / stopPct;
}

/** R of one trade: target → +k · stop → −1 · timeout → markPct ÷ stopPct · both → null (the caller drops and counts it). */
export function tradeR(o: TradeOutcome, k: number): number | null {
  if (o.kind === 'target') return k;
  if (o.kind === 'stop') return -1;
  if (o.kind === 'timeout') return o.markPct === null ? NaN : o.markPct / o.stopPct;
  if (o.kind === 'both') return null;
  return NaN;
}

/** The break-even target rate of a fixed-k bracket at mean cost c̄: (1 + c̄) ÷ (1 + k). */
export const pStarOf = (cMean: number, k: number): number => (1 + cMean) / (1 + k);

export interface NetE {
  /** Scored trades: every trade but `both`, unbracketed, unpriced and non-finite ones. */
  n: number;
  /** mean(R − fundingR − c). NaN with no scored trade, or when any trade is unbracketed, unpriced or non-finite. */
  e: number;
  /** targets ÷ (targets + stops); NaN when nothing decided. */
  p: number;
  /** The trades' one k; NaN when they differ or none scored. */
  k: number;
  pStar: number;
  cMean: number;
  /** `unbracketed`: the bracket id does not resolve, the trade's k is not that bracket's k, or a fixed-% bracket's
   *  trade is at another stop %. */
  counts: { target: number; stop: number; timeout: number; both: number; unpriced: number; nonFinite: number; unbracketed: number };
}

interface Scored {
  v: number[]; day: number[];
  /** Per scored trade: its stratum (stratumOf), null when a key is missing — versusBaseline refuses those first. */
  stratum: Array<string | null>;
  counts: NetE['counts']; cSum: number; k: number; brackets: Set<string>; tiers: Set<string>;
}

/** Every numeric input of a trade is finite; `markPct` may be null (it is read only for a timeout). */
const finiteInputs = (t: Trade): boolean =>
  [t.stopPct, t.slippagePct, t.fundingR, t.entryMs].every((x) => Number.isFinite(x)) && (t.markPct === null || Number.isFinite(t.markPct));

/**
 * The one per-trade derivation netE and versusBaseline share: the net R of each scored trade, its UTC day and its
 * stratum. A `both` still carries every field: it is checked for its bracket, its inputs and its fee row before it
 * is dropped, so a non-finite or unpriced `both` poisons its arm rather than leaving it quietly.
 */
function score(trades: readonly Trade[]): Scored {
  const v: number[] = [], day: number[] = [], stratum: Array<string | null> = [];
  const counts = { target: 0, stop: 0, timeout: 0, both: 0, unpriced: 0, nonFinite: 0, unbracketed: 0 };
  const brackets = new Set<string>(), tiers = new Set<string>();
  let cSum = 0, k = NaN;
  for (const t of trades) {
    brackets.add(String(t.bracket)); tiers.add(String(t.tier));
    const br = bracketById(t.bracket);
    if (br === null || t.k !== kOf(br) || (!br.sigma && t.stopPct !== br.stop)) { counts.unbracketed++; continue; }
    if (!finiteInputs(t)) { counts.nonFinite++; continue; }
    const c = costR(t.venue, t.stopPct, t.tier, t.slippagePct);
    if (c === null) { counts.unpriced++; continue; }
    if (!Number.isFinite(c)) { counts.nonFinite++; continue; }
    const r = tradeR(t, t.k);
    if (r === null) { counts.both++; continue; }
    const net = r - t.fundingR - c;
    if (!Number.isFinite(net)) { counts.nonFinite++; continue; }
    if (t.kind === 'target' || t.kind === 'stop' || t.kind === 'timeout') counts[t.kind]++;
    k = v.length === 0 ? t.k : k === t.k ? k : NaN;
    v.push(net); day.push(utcDay(t.entryMs)); stratum.push(stratumOf(t)); cSum += c;
  }
  return { v, day, stratum, counts, cSum, k, brackets, tiers };
}

const read = (s: Scored): NetE => {
  const n = s.v.length;
  const clean = n > 0 && s.counts.unpriced === 0 && s.counts.nonFinite === 0 && s.counts.unbracketed === 0;
  const decided = s.counts.target + s.counts.stop;
  const cMean = n > 0 ? s.cSum / n : NaN;
  return {
    n,
    e: clean ? s.v.reduce((a, x) => a + x, 0) / n : NaN,
    p: decided > 0 ? s.counts.target / decided : NaN,
    k: s.k, pStar: pStarOf(cMean, s.k), cMean, counts: s.counts,
  };
};

/** Net expectancy in R of one arm. `both` is dropped and counted; an unbracketed, unpriced or non-finite trade poisons E. */
export const netE = (trades: readonly Trade[]): NetE => read(score(trades));

/** ADS-1's day-clustered n_eff of an arm's net R: n ÷ (1 + (m* − 1)·max(ρ, 0)); null when ρ is undefined and m* > 1. */
function nEffOf(v: readonly number[], day: readonly number[]): number | null {
  const keys = day.map(String);
  const sizes = [...keys.reduce((m, d) => m.set(d, (m.get(d) ?? 0) + 1), new Map<string, number>()).values()];
  const rho = iccAnova([...v], keys);
  if (rho === null) return mStar(sizes) === 1 ? v.length : null;
  return kishNEff(v.length, sizes, rho);
}

const SIDES: ReadonlySet<unknown> = new Set<TradeSide>(['long', 'short']);
/** The stratum of an entry: UTC day, venue, coin, side; null when any part is missing. */
function stratumOf(t: Trade): string | null {
  const d = utcDay(t.entryMs);
  const named = (x: unknown): boolean => typeof x === 'string' && x !== '';
  if (!Number.isFinite(d) || !named(t.venue) || !named(t.coin) || !SIDES.has(t.side)) return null;
  return JSON.stringify([d, t.venue, t.coin, t.side]);
}

/** The random arm's one whole multiple m of the cell, stratum for stratum, or the reason there is none. */
function strataMultiple(cell: readonly Trade[], random: readonly Trade[]): { m: number } | { reason: string } {
  const n = new Map<string, [number, number]>(), slip = new Map<string, Set<number>>();
  let unkeyed = 0;
  for (const [arm, ts] of [[0, cell], [1, random]] as const) {
    for (const t of ts) {
      const s = stratumOf(t);
      if (s === null) { unkeyed++; continue; }
      const c = n.get(s) ?? [0, 0];
      c[arm]++;
      n.set(s, c);
      slip.set(s, (slip.get(s) ?? new Set<number>()).add(t.slippagePct));
    }
  }
  if (unkeyed > 0) return { reason: `${unkeyed} trade(s) without a stratum key (UTC day, venue, coin, side long | short)` };
  const oneArm = [...n.values()].filter(([c, r]) => c === 0 || r === 0).length;
  if (oneArm > 0) return { reason: `the baseline is not stratum-matched: ${oneArm} stratum(s) (UTC day, venue, coin, side) in one arm only` };
  const slipped = [...slip.values()].filter((x) => x.size > 1).length;
  if (slipped > 0) return { reason: `the declared slippage differs inside ${slipped} stratum(s): one value per stratum across both arms` };
  const ms = new Set([...n.values()].map(([c, r]) => r / c));
  const m = [...ms][0];
  if (ms.size !== 1 || !Number.isInteger(m) || m < 1) {
    const shown = [...ms].slice(0, 4).map((x) => +x.toFixed(4)).join(', ');
    return { reason: `the random arm is not stratum-proportional: n_random ÷ n_cell is ${shown}${ms.size > 4 ? ', …' : ''} across strata, not one whole m ≥ 1` };
  }
  return { m };
}

/**
 * The mean of `xs` as Σ over its distinct values v, ascending, of v × (count(v) ÷ n). It is a function of the
 * DISTRIBUTION of xs alone, bit for bit: the order of xs does not enter, and repeating every value m times leaves
 * each count ÷ n the same rational, so the same double. Two arms with one distribution in a stratum carry one mean
 * exactly — the property the stratum-weighted null's "ΔE = 0 exactly" rests on.
 */
function distributionMean(xs: readonly number[]): number {
  const count = new Map<number, number>();
  for (const x of xs) count.set(x, (count.get(x) ?? 0) + 1);
  let s = 0;
  for (const x of [...count.keys()].sort((p, q) => p - q)) s += x * (count.get(x)! / xs.length);
  return s;
}

/** The estate's one cluster floor (dwr-cluster-edge.ts): a declared minDays may raise it, never lower it. */
const MIN_CLUSTERS = CLUSTER_EDGE_CONTRACT.minClusters;

export interface VersusOpts {
  /** The cell's n_eff floor, in TRADES: ADS-1's design-effect count (the registration's §5 floor). No default. */
  readonly minNEff: number;
  /** The cell's floor in CLUSTERS: its scored UTC days. A whole number ≥ CLUSTER_EDGE_CONTRACT.minClusters. No default. */
  readonly minDays: number;
  /** Bootstrap resamples of the UTC days. No default. */
  readonly B: number;
  /** Bootstrap seed, a uint32. No default. */
  readonly seed: number;
  /** The one-sided level of every bound, in (0, 0.5). Optional: omitted, it is diag-spec.ts `ALPHA` (0.025) and every
   *  output is byte-identical to a call without it. AOE-CONDITION-GATE-W1 (T7) passes its look's Holm-adjusted α. */
  readonly alpha?: number;
}

export type ExpectancyVerdict = 'PASS' | 'FAIL' | 'INDETERMINATE';

export interface Versus {
  verdict: ExpectancyVerdict;
  reason: string;
  alpha: number;
  e: number; eRandom: number; deltaE: number;
  /** One-sided bounds at `alpha`: each [lb, ub] pair is a (1 − 2α) interval. */
  lbE: number; ubE: number; lbRandom: number; ubRandom: number; lbDeltaE: number; ubDeltaE: number;
  /** The cell's scored trades, its n_eff, the random arm's scored trades, and the cell's scored UTC days (clusters).
   *  `e` is the bootstrap's point, the stratum projection of the cell's scored means: netE(cell).e up to rounding. */
  n: number; nEff: number | null; nRandom: number; days: number;
  /** The random arm's entries per cell entry in every stratum; NaN until the strata match. */
  m: number;
  B: number;
  cell: NetE; random: NetE;
}

const isUint32 = (x: unknown): boolean => Number.isInteger(x) && (x as number) >= 0 && (x as number) <= 0xffffffff;
const lower = (xs: number[], alpha: number): number => ciLowerNearestRank(xs, alpha) ?? NaN;
const upper = (xs: number[], alpha: number): number => { const lo = ciLowerNearestRank(xs.map((x) => -x), alpha); return lo === null ? NaN : -lo; };
/** A mean over two columns of a cluster sum vector: Σ value ÷ Σ weight. */
const meanOf = (id: string): Stat => ({
  id, m: 2, names: ['mean'], seq: new Uint8Array(0), add: () => false,
  evaluate(t, off, out, o) { out[o] = t[off + 1] > 0 ? t[off] / t[off + 1] : NaN; },
});

/**
 * E, E_random and ΔE = E − E_random of a cell against its same-bracket random-entry baseline, with one-sided bounds
 * at `opts.alpha` (default `ALPHA`) from the paired bootstrap of the cell's UTC days, and n_eff beside n. E_random is
 * the stratum-weighted null. PASS needs LB(E) > 0 and LB(ΔE) > 0, at or above both floors; INDETERMINATE is "could
 * not read", never a pass and never a fail. The replicates do not depend on alpha: only the bounds' rank does.
 */
export function versusBaseline(cell: readonly Trade[], random: readonly Trade[], opts: VersusOpts): Versus {
  const a = score(cell), b = score(random);
  const alpha = opts?.alpha === undefined ? ALPHA : opts.alpha;
  const out: Versus = {
    verdict: 'INDETERMINATE', reason: '', alpha: ALPHA,
    e: NaN, eRandom: NaN, deltaE: NaN, lbE: NaN, ubE: NaN, lbRandom: NaN, ubRandom: NaN, lbDeltaE: NaN, ubDeltaE: NaN,
    n: a.v.length, nEff: null, nRandom: b.v.length, days: 0, m: NaN, B: 0, cell: read(a), random: read(b),
  };
  const refuse = (reason: string): Versus => ({ ...out, verdict: 'INDETERMINATE', reason });

  if (!(typeof opts?.minNEff === 'number' && Number.isFinite(opts.minNEff) && opts.minNEff >= 0)) return refuse('opts.minNEff must be a finite number ≥ 0 (no default)');
  if (!(Number.isInteger(opts.minDays) && opts.minDays >= MIN_CLUSTERS)) {
    return refuse(`opts.minDays must be a whole number of UTC days ≥ ${MIN_CLUSTERS}, dwr-cluster-edge.ts CLUSTER_EDGE_CONTRACT.minClusters (no default)`);
  }
  if (!(Number.isInteger(opts.B) && opts.B >= 1)) return refuse('opts.B must be a whole number ≥ 1 (no default)');
  if (!isUint32(opts.seed)) return refuse('opts.seed must be a uint32 (no default)');
  if (!(typeof alpha === 'number' && alpha > 0 && alpha < 0.5)) return refuse('opts.alpha must be a number in (0, 0.5) when given (omitted: ALPHA)');
  out.alpha = alpha;
  for (const [arm, s] of [['cell', a], ['random', b]] as const) {
    if (s.counts.nonFinite > 0) return refuse(`${arm}: ${s.counts.nonFinite} trade(s) with a non-finite input`);
    if (s.counts.unpriced > 0) return refuse(`${arm}: ${s.counts.unpriced} trade(s) on an unpriced venue (no fee row in venue-fees.ts)`);
    if (s.counts.unbracketed > 0) return refuse(`${arm}: ${s.counts.unbracketed} trade(s) whose bracket id bracketById does not resolve, whose k is not that bracket's kOf, or whose stop % is not its fixed-% bracket's`);
    if (s.v.length === 0) return refuse(`${arm}: no scored trade`);
  }
  const ids = new Set([...a.brackets, ...b.brackets]);
  if (ids.size !== 1) return refuse(`the baseline is not same-bracket: the arms carry ${ids.size} bracket ids (${[...ids].join(', ')})`);
  const tiers = new Set([...a.tiers, ...b.tiers]);
  if (tiers.size !== 1) return refuse(`the baseline is not same-tier: the arms carry ${tiers.size} fee tiers (${[...tiers].join(', ')})`);
  const strata = strataMultiple(cell, random);
  if ('reason' in strata) return refuse(strata.reason);
  out.m = strata.m;

  // The scored net R of each arm, by stratum. A stratum the cell scored in needs the random arm's scored mean there.
  const byStratum = (s: Scored): Map<string, { day: number; v: number[] }> => {
    const m = new Map<string, { day: number; v: number[] }>();
    s.v.forEach((x, i) => {
      const key = s.stratum[i] as string;
      const g = m.get(key) ?? { day: s.day[i], v: [] };
      g.v.push(x);
      m.set(key, g);
    });
    return m;
  };
  const cs = byStratum(a), rs = byStratum(b);
  const noNull = [...cs.keys()].filter((s) => !rs.has(s)).length;
  if (noNull > 0) return refuse(`the baseline has no null in ${noNull} stratum(s) (UTC day, venue, coin, side): the cell scored there and every random entry touched both barriers`);

  // Per UTC day of the cell, over its scored strata in one fixed order: Σ_s n_cell(s) × the cell's mean in s, Σ n_cell,
  // Σ_s n_cell(s) × the random arm's mean in s, Σ n_cell. Both columns are one projection, so equal per-stratum
  // distributions give bit-identical columns.
  const perDay = new Map<number, Float64Array>();
  for (const s of [...cs.keys()].sort()) {
    const c = cs.get(s)!, n = c.v.length;
    const g = perDay.get(c.day) ?? new Float64Array(4);
    g[0] += n * distributionMean(c.v); g[1] += n; g[2] += n * distributionMean(rs.get(s)!.v); g[3] += n;
    perDay.set(c.day, g);
  }
  const days = [...perDay.keys()].sort((x, y) => x - y);
  const D = days.length;
  const sums = new Float64Array(D * 4), cw = new Float64Array(D), tot = new Float64Array(4);
  days.forEach((d, i) => {
    const g = perDay.get(d)!;
    sums.set(g, i * 4);
    cw[i] = g[1];
    for (let j = 0; j < 4; j++) tot[j] += g[j];
  });
  const stat = pairedStat('expectancy.deltaE', meanOf('cell'), meanOf('random'), true);
  const point = new Float64Array(3);
  stat.evaluate(tot, 0, point, 0);
  const ctx: Ctx = { nCl: D, clOf: new Int32Array(0), strata: new Int32Array(D), nStrata: 1, w: new Float64Array(0) };
  const acc: Acc = { sums, cw, rows: a.v.length, clusters: D, tot, point };
  const reps = bootstrap(ctx, stat, acc, opts.B, mulberry32(opts.seed));
  const col = (j: number): number[] => Array.from({ length: opts.B }, (_, r) => reps[r * 3 + j]);
  const [dE, eA, eR] = [col(0), col(1), col(2)];

  const nEff = nEffOf(a.v, a.day);
  const read2: Versus = {
    ...out, e: point[1], eRandom: point[2], deltaE: point[0],
    lbE: lower(eA, alpha), ubE: upper(eA, alpha), lbRandom: lower(eR, alpha), ubRandom: upper(eR, alpha), lbDeltaE: lower(dE, alpha), ubDeltaE: upper(dE, alpha),
    nEff, days: D, B: opts.B,
  };
  if (![dE, eA, eR].every((xs) => xs.every(Number.isFinite))) return { ...read2, reason: 'a bootstrap replicate is undefined' };
  if (D < opts.minDays) {
    return { ...read2, reason: `under-clustered: ${D} UTC day(s) < ${opts.minDays} required (opts.minDays; the estate floor is CLUSTER_EDGE_CONTRACT.minClusters = ${MIN_CLUSTERS})` };
  }
  if (nEff === null) return { ...read2, reason: 'n_eff is undefined: the ICC of the cell\'s net R by UTC day is undefined' };
  if (nEff < opts.minNEff) return { ...read2, reason: `n_eff ${nEff.toFixed(1)} of n ${a.v.length} is below the floor ${opts.minNEff}` };
  const pass = read2.lbE > 0 && read2.lbDeltaE > 0;
  return {
    ...read2, verdict: pass ? 'PASS' : 'FAIL',
    reason: pass ? 'LB(E) > 0 and LB(ΔE) > 0' : `LB(E) ${read2.lbE.toFixed(4)} and LB(ΔE) ${read2.lbDeltaE.toFixed(4)}: not both above 0`,
  };
}
