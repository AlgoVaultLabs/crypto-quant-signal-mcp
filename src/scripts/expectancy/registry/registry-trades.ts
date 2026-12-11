// expectancy/registry/registry-trades.ts — AOE-CONDITION-REGISTRY-W1: the ONE trades function (design item 2).
//
// (condition, calls, path source) → would-be trades, through T4's sim and T1's cost, imported, never copied:
//   admitted   a call enters when the condition admits it (registry-spec.ts `admits`: served side, floor, regime);
//   barriers   bench-read.ts `barriersAt` (bench-sim.ts `barriersOf`, σ from `sigmaAt` for a σ bracket);
//   dropped    bench-sim.ts `eligibility` on data availability only (no outcome read), counted by its name — a dropped
//              call is never a trade, so it can never be scored as 0;
//   simulated  bench-sim.ts `simulateEntry` on the TRADED side (fade: the opposite side, at the same entry);
//   random     bench-random.ts `drawRandom`, T4 §4.3's stream: seed `<seed>|<tf>|<bracket>`, one stream per stratum
//              (UTC day, venue, coin, traded side), m · n_sub draws — the first m · n_sub of the stream the incumbent
//              draws from, since a stream's draws do not depend on how many are taken;
//   trades     bench-sim.ts `toTrade` (taker tier, T4's slippage), the one constructor T1 scores.
// On the bench (endMs = T_DIAG_END_MS, pool = bench-read.ts `dayPool` over the skeleton's refusals) the incumbent of a
// cell gives T4's `readOfCoin` records, record for record (tests/unit/condition-registry.test.ts holds the parity).
// Each record carries T4's 7 fields (bench-read.ts REC) plus the exit instant, which the drawdown order reads.
import type { Bracket } from '../brackets.js';
import type { Trade, TradeSide } from '../expectancy.js';
import { KINDS, REC, barriersAt, type CoinCtx } from '../bench/bench-read.js';
import { drawRandom, stratumKey } from '../bench/bench-random.js';
import { eligibility, simulateEntry, toTrade, type Drop } from '../bench/bench-sim.js';
import { MIN_MS } from '../bench/bench-spec.js';
import { admits, tradedSide, type Condition } from './registry-spec.js';

/** One record: T4's REC fields (arm, kind, stop %, mark %, funding %, entry ms, coin index), then the exit ms. */
export const XREC = REC + 1;

/** One served call of a coin: its grid minute, served side, confidence and served regime label; `key` names it. */
export interface RegistryCall { key: string; m: number; side: TradeSide; confidence: number; regime: string | null }
/** Where a coin's path comes from: its context, its panel index, the last instant of price the read may use, and the
 *  random arm's pool for the UTC day of a grid minute. */
export interface PathSource { c: CoinCtx; coinIdx: number; endMs: number; pool: (tf: string, m: number) => Int32Array }
export interface CoinRecs { recs: number[]; keys: string[]; drops: Partial<Record<Drop, number>>; admitted: number }

/** Why an entry at grid minute m cannot be traded, from data availability alone; null when it can. */
export function dropOf(src: PathSource, br: Bracket, m: number, side: TradeSide): Drop | null {
  const b = barriersAt(src.c, br, m);
  if (b === null) return 'no_sigma';
  return eligibility(src.c.px, src.c.cd.funding, m, side, b, src.endMs);
}

/** One eligible entry's record (XREC numbers: arm, kind, stopPct, markPct (NaN = none), fundingPct, entry ms, coinIdx,
 *  exit ms) — the one simulation every arm, the oracle and the incremental scorer share (AOE-CONDITION-NIGHTLY-W1). */
export function recOf(src: PathSource, br: Bracket, side: TradeSide, tf: string, arm: number, mm: number): number[] {
  const c = src.c, t0 = c.cd.grid.span.t0Ms;
  const b = barriersAt(c, br, mm)!;
  const r = simulateEntry(c.px, c.cd.funding, mm, side, b, src.endMs);
  if (typeof r === 'string') throw new Error(`registry: an eligible entry dropped (${r}) at ${c.cd.coin} ${tf} ${mm}`);
  const t = t0 + mm * MIN_MS;
  const exitMs = r.kind === 'timeout' ? t + b.holdMin * MIN_MS : t0 + (r.exitIdx + 1) * MIN_MS;
  return [arm, KINDS.indexOf(r.kind), r.stopPct, r.markPct ?? NaN, r.fundingPct, t, src.coinIdx, exitMs];
}

/** The random arm's draws of these strata (bench-random.ts `drawRandom`, its stream seeded by tf and bracket): prefix
 *  stable, so a stratum's first k·m draws are the same whatever larger count is asked. */
export function drawsOf(src: PathSource, br: Bracket, side: TradeSide, tf: string, strata: ReadonlyArray<{ key: string; nCell: number; pool: Int32Array }>, o: { m: number; seed: string }): Map<string, Int32Array> {
  return drawRandom(strata, o.m, `${o.seed}|${tf}|${br.id}`, (x) => dropOf(src, br, x, side) === null);
}

/**
 * A coin's records for one condition: every admitted, eligible call (arm 0, keyed by the call's key), then its random
 * arm (arm 1, keyed `<randomKeyPrefix><stratum>#<j>`), stratum by stratum in the order the calls first met them.
 */
export function conditionRecsOfCoin(cond: Condition, calls: readonly RegistryCall[], src: PathSource, o: { m: number; seed: string; randomKeyPrefix?: string }): CoinRecs {
  const side = tradedSide(cond), br = cond.bracket, tf = cond.scope.tf, c = src.c, t0 = c.cd.grid.span.t0Ms;
  const recs: number[] = [], keys: string[] = [], drops: Partial<Record<Drop, number>> = {};
  let admitted = 0;
  const put = (arm: number, mm: number, key: string): void => {
    for (const x of recOf(src, br, side, tf, arm, mm)) recs.push(x);
    keys.push(key);
  };
  const byDay = new Map<string, { n: number; any: number }>();
  for (const call of calls) {
    if (!admits(cond, call)) continue;
    admitted++;
    const drop = dropOf(src, br, call.m, side);
    if (drop !== null) { drops[drop] = (drops[drop] ?? 0) + 1; continue; }
    put(0, call.m, call.key);
    const key = stratumKey(t0 + call.m * MIN_MS, c.cd.venue, c.cd.coin, side);
    const g = byDay.get(key) ?? { n: 0, any: call.m };
    g.n++;
    byDay.set(key, g);
  }
  const strata = [...byDay.entries()].map(([key, g]) => ({ key, nCell: g.n, pool: src.pool(tf, g.any) }));
  const draws = drawsOf(src, br, side, tf, strata, o);
  for (const s of strata) draws.get(s.key)!.forEach((x, j) => put(1, x, `${o.randomKeyPrefix ?? ''}${s.key}#${j}`));
  return { recs, keys, drops, admitted };
}

/** Records in T4's canonical order (bench-read.ts `sortRecords`: entry, coin, arm, kind, stop, mark, funding; NaN
 *  last), then the exit instant; each key moves with its record. */
export function sortRecs(recs: Float64Array, keys: readonly string[]): { recs: Float64Array; keys: string[] } {
  const n = recs.length / XREC;
  if (keys.length !== n && keys.length !== 0) throw new Error(`sortRecs: ${keys.length} keys for ${n} records`);
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => {
    for (const k of [5, 6, 0, 1, 2, 3, 4, 7]) { const x = recs[a * XREC + k], y = recs[b * XREC + k]; if (x !== y) return Number.isNaN(x) ? 1 : Number.isNaN(y) ? -1 : x - y; }
    return 0;
  });
  const out = new Float64Array(recs.length);
  idx.forEach((i, j) => out.set(recs.subarray(i * XREC, i * XREC + XREC), j * XREC));
  return { recs: out, keys: keys.length === 0 ? [] : idx.map((i) => keys[i]) };
}

/** The T1 trades of one arm, each by bench-sim.ts `toTrade`, with its exit instant and its record's index. */
export function tradesOfRecs(recs: Float64Array, arm: number, cond: Condition, coins: readonly string[], slippagePct: number): { trades: Trade[]; exits: number[]; at: number[] } {
  const side = tradedSide(cond), trades: Trade[] = [], exits: number[] = [], at: number[] = [];
  for (let i = 0; i < recs.length; i += XREC) {
    if (recs[i] !== arm) continue;
    const r = { kind: KINDS[recs[i + 1]], stopPct: recs[i + 2], markPct: Number.isNaN(recs[i + 3]) ? null : recs[i + 3], fundingPct: recs[i + 4], exitIdx: -1 };
    trades.push(toTrade(r, cond.bracket, cond.scope.venue, coins[recs[i + 6]], side, slippagePct, recs[i + 5]));
    exits.push(recs[i + 7]);
    at.push(i / XREC);
  }
  return { trades, exits, at };
}
