// expectancy/registry/registry-score.ts — AOE-CONDITION-REGISTRY-W1: the score row (design item 3) and the eras.
//
// A score row reads one window of one condition: n, n_eff, days; E with its one-sided 97.5 % LB and UB; E_random;
// ΔE with its LB and UB — all T1's `versusBaseline`, clustered by UTC day — plus the path: the longest run of losing
// trades and the deepest drawdown, in R at unit size, over the trades in (exit, entry, coin) order. Every R is NET
// (T1's `netE` of the one trade: R − funding − cost); a trade with net R < 0 extends a losing run; a `both` has no R
// and neither extends nor breaks one. A timeframe that decides once per UTC day (1d) is NOT_IDENTIFIABLE, as T4 reads
// it: INDETERMINATE, E alone.
//
// The eras (T2's rule, manifest decision 2026-12-04T12:06:37): an era is a maximal contiguous run of one
// rule_config_id in served order — `signals` by (created_at, id), every cell — so a revert to an earlier config opens
// a NEW era; rows with no config keep the pre-registry partition, split by verdict_rule_version. A window never pools
// two eras.
import { identifiable } from '../bench/bench-spec.js';
import { netE, versusBaseline, type NetE, type Trade, type VersusOpts } from '../expectancy.js';

export interface PathStats { maxLosingStreak: number; maxDrawdownR: number }

/** The losing streak and drawdown of a window's trades, in (exit, entry, coin) order. */
export function pathStatsOf(trades: readonly Trade[], exits: readonly number[]): PathStats {
  if (exits.length !== trades.length) throw new Error(`pathStatsOf: ${exits.length} exits for ${trades.length} trades`);
  const idx = trades.map((_, i) => i).sort((a, b) =>
    exits[a] - exits[b] || trades[a].entryMs - trades[b].entryMs || (trades[a].coin < trades[b].coin ? -1 : trades[a].coin > trades[b].coin ? 1 : 0));
  let run = 0, maxRun = 0, cum = 0, peak = 0, dd = 0;
  for (const i of idx) {
    const r = netE([trades[i]]).e;
    if (!Number.isFinite(r)) continue;
    cum += r;
    if (r < 0) { run++; if (run > maxRun) maxRun = run; } else run = 0;
    if (cum > peak) peak = cum;
    if (peak - cum > dd) dd = peak - cum;
  }
  return { maxLosingStreak: maxRun, maxDrawdownR: dd };
}

export interface Score extends PathStats {
  status: 'READ' | 'INDETERMINATE';
  verdict: 'PASS' | 'FAIL' | 'INDETERMINATE';
  reason: string;
  n: number; nEff: number | null; days: number; nRandom: number;
  e: number; lbE: number; ubE: number; eRandom: number; deltaE: number; lbDeltaE: number; ubDeltaE: number;
  p: number; k: number; pStar: number; cMean: number; counts: NetE['counts'];
}

/** One window's score: `versusBaseline` of the cell against its random arm, and the cell's path. */
export function scoreOf(cell: readonly Trade[], exits: readonly number[], random: readonly Trade[], tf: string, opts: VersusOpts): Score {
  const ne = netE(cell), path = pathStatsOf(cell, exits);
  const nums = { p: ne.p, k: ne.k, pStar: ne.pStar, cMean: ne.cMean, counts: ne.counts };
  if (!identifiable(tf)) {
    return {
      status: 'INDETERMINATE', verdict: 'INDETERMINATE',
      reason: `NOT_IDENTIFIABLE — ${tf} decides once per UTC day, so every random entry is the cell's own entry and ΔE ≡ 0 by construction`,
      n: ne.n, nEff: null, days: new Set(cell.map((t) => Math.floor(t.entryMs / 86_400_000))).size, nRandom: netE(random).n,
      e: ne.e, lbE: NaN, ubE: NaN, eRandom: NaN, deltaE: NaN, lbDeltaE: NaN, ubDeltaE: NaN, ...nums, ...path,
    };
  }
  const v = versusBaseline(cell, random, opts);
  return {
    status: v.verdict === 'PASS' || v.verdict === 'FAIL' ? 'READ' : 'INDETERMINATE', verdict: v.verdict, reason: v.reason,
    n: v.n, nEff: v.nEff, days: v.days, nRandom: v.nRandom,
    e: v.e, lbE: v.lbE, ubE: v.ubE, eRandom: v.eRandom, deltaE: v.deltaE, lbDeltaE: v.lbDeltaE, ubDeltaE: v.ubDeltaE,
    ...nums, ...path,
  };
}

export interface EraRow { id: number; createdAt: number; ruleConfigId: string | null; verdictRuleVersion: number | null }
/** Each row's era: `e<ordinal>:<rule_config_id>` in served order; `pre-registry:v<version>` for a row with no config. */
export function erasOf(rows: readonly EraRow[]): Map<number, string> {
  const sorted = [...rows].sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
  const out = new Map<number, string>();
  const step = eraStepper();
  for (const r of sorted) out.set(r.id, step(r));
  return out;
}

/** erasOf's rule one row at a time, the rows fed in served order (created_at, id): the incremental scorer streams them
 *  (AOE-CONDITION-NIGHTLY-W1). verdict_rule_version is a row stamp, never an era of its own under a rule_config_id. */
export function eraStepper(): (r: EraRow) => string {
  let ordinal = 0, current: string | null = null;
  return (r) => {
    if (r.ruleConfigId === null) return `pre-registry:v${r.verdictRuleVersion ?? 'null'}`;
    if (r.ruleConfigId !== current) { ordinal++; current = r.ruleConfigId; }
    return `e${ordinal}:${current}`;
  };
}
