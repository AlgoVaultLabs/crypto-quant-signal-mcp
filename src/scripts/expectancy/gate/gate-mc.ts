// expectancy/gate/gate-mc.ts — AOE-CONDITION-GATE-W1: a promoted condition's OWN payoff model and its path quantiles
// (rule 6; research-1 §5 and §6).
//
// PURE: no I/O, no clock. The model (p, k, c) is registered from the promotion window at promotion: p the target rate
// of its decided trades (targets ÷ (targets + stops)), k its bracket's R:R, c its mean round-trip cost in R. A model
// trade is a target w.p. p, worth k − c, else a stop, worth −1 − c (net R, as T1 scores it). The quantile of the
// longest losing run and of the deepest drawdown of n model trades comes from `runs` seeded runs, both measured exactly
// as registry-score.ts `pathStatsOf` measures a live window: a trade with net R < 0 extends the run, the drawdown is
// the peak-to-trough fall of cumulative net R from 0 at unit size. Never "N losses": the bar is the condition's own.
import { percentileNearestRank } from '../../dwr-cluster-edge.js';
import { rngFor } from '../../regime-diag/rng.js';

export interface PayoffModel { readonly p: number; readonly k: number; readonly c: number }

/** The model's own quantile `q` of the longest losing run and of the max drawdown (net R) over `n` trades. */
export function pathQuantiles(model: PayoffModel, n: number, o: { runs: number; seed: string; q: number }): { streak: number; drawdownR: number } {
  const { p, k, c } = model;
  if (![p, k, c].every(Number.isFinite) || p < 0 || p > 1 || k <= 0) throw new Error(`pathQuantiles: model (p ${p}, k ${k}, c ${c}) is not a payoff model`);
  if (!(Number.isInteger(n) && n >= 1)) throw new Error(`pathQuantiles: n ${n} is not a whole number ≥ 1`);
  if (!(Number.isInteger(o.runs) && o.runs >= 1)) throw new Error(`pathQuantiles: runs ${o.runs} is not a whole number ≥ 1`);
  const win = k - c, loss = -1 - c;
  const rnd = rngFor(`${o.seed}|path|${p}|${k}|${c}|${n}`);
  const streaks: number[] = new Array(o.runs), dds: number[] = new Array(o.runs);
  for (let r = 0; r < o.runs; r++) {
    let run = 0, maxRun = 0, cum = 0, peak = 0, dd = 0;
    for (let i = 0; i < n; i++) {
      const x = rnd() < p ? win : loss;
      cum += x;
      if (x < 0) { run++; if (run > maxRun) maxRun = run; } else run = 0;
      if (cum > peak) peak = cum;
      if (peak - cum > dd) dd = peak - cum;
    }
    streaks[r] = maxRun;
    dds[r] = dd;
  }
  return { streak: percentileNearestRank(streaks, o.q)!, drawdownR: percentileNearestRank(dds, o.q)! };
}
