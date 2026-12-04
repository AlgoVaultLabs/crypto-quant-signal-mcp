// expectancy/bench/bench-sim.ts — AOE-EXPECTANCY-BENCH-W1: one trade of a call on one bracket, by first passage on
// the 1 m archive (the task's "Trade").
//
//   entry    t's price: the last 1 m close before t, the price the served call quotes (livePriceOf on the bar in
//            progress). No 1 m close at t − 1 → dropped, `no_entry_price`.
//   path     the 1 m bars of [t, t + hold). A missing minute → dropped, `path_gap` (never read as flat).
//   outcome  the first bar whose high or low reaches a barrier: target · stop · both (one bar reaches both) · and,
//            when none does by the hold's last bar, timeout, marked at that bar's close.
//   barriers fixed: stop and target in % of entry. σ: the multiple × σ_1h × √hold × 100, exactly as
//            regime-diag/labeler.ts prices them; no σ at t → dropped, `no_sigma`.
//   funding  every settlement c with t < c < exit pays (+) or receives (−) its rate for the side: the long pays a
//            positive rate. Exit is the end of the bar that decided (a settlement at that bar's open is held), or
//            t + hold on a timeout. A hole in the funding archive inside the hold → dropped, `funding_gap`.
//            fundingR = that % ÷ the trade's stop %.
//   cut      an entry whose hold ends after `endMs` (T_DIAG_END) is not in the corpus: `after_t_diag_end`.
// Every drop is counted by name by the caller; none is filled.
import type { Grid } from '../../regime-diag/archive.js';
import type { Bracket } from '../brackets.js';
import { kOf } from '../brackets.js';
import type { OutcomeKind, Trade, TradeSide } from '../expectancy.js';
import { lastAtOrBefore, type FundingSeries } from './bench-archive.js';
import { MIN_MS } from './bench-spec.js';

export const BLOCK = 32;
export const FUNDING_MAX_GAP_MS = 8 * 3_600_000 + MIN_MS;
export type Drop = 'after_t_diag_end' | 'path_gap' | 'no_entry_price' | 'funding_gap' | 'no_sigma';
export const DROPS: readonly Drop[] = ['after_t_diag_end', 'path_gap', 'no_entry_price', 'funding_gap', 'no_sigma'];

/** The 1 m grid with per-block extremes, so a quiet stretch of the path is skipped 32 minutes at a time. */
export interface PathIndex { g: Grid; bHi: Float64Array; bLo: Float64Array }
export function pathIndex(g: Grid): PathIndex {
  const nb = Math.ceil(g.span.n / BLOCK);
  const bHi = new Float64Array(nb).fill(-Infinity), bLo = new Float64Array(nb).fill(Infinity);
  for (let i = 0; i < g.span.n; i++) {
    if (!g.has[i]) continue;
    const b = (i / BLOCK) | 0;
    if (g.H[i] > bHi[b]) bHi[b] = g.H[i];
    if (g.L[i] < bLo[b]) bLo[b] = g.L[i];
  }
  return { g, bHi, bLo };
}

export interface Barriers { stopPct: number; targetPct: number; holdMin: number }
/** A bracket's barriers at an entry: σ brackets need σ_1h (null → no barrier). */
export function barriersOf(br: Bracket, sigma1h: number | null): Barriers | null {
  const holdMin = br.holdH * 60;
  if (!br.sigma) return { stopPct: br.stop, targetPct: br.target, holdMin };
  if (sigma1h === null || !(Number.isFinite(sigma1h) && sigma1h > 0)) return null;
  const sigmaHoldPct = sigma1h * Math.sqrt(br.holdH) * 100;
  return { stopPct: br.stop * sigmaHoldPct, targetPct: br.target * sigmaHoldPct, holdMin };
}

export const entryPrice = (g: Grid, m: number): number | null => (m >= 1 && m - 1 < g.span.n && g.has[m - 1] ? g.C[m - 1] : null);

/** Funding paid over (fromMs, toMs) for the side, % of notional (+ paid); null when the archive has a hole there. */
export function fundingPaidPct(f: FundingSeries, side: TradeSide, fromMs: number, toMs: number): number | null {
  const i0 = lastAtOrBefore(f.ms, fromMs);
  if (i0 < 0 || fromMs - f.ms[i0] > FUNDING_MAX_GAP_MS) return null;
  let s = 0, j = i0 + 1;
  for (; j < f.ms.length && f.ms[j] < toMs; j++) {
    if (f.ms[j] - f.ms[j - 1] > FUNDING_MAX_GAP_MS) return null;
    s += f.rate[j];
  }
  if (j < f.ms.length ? f.ms[j] - f.ms[j - 1] > FUNDING_MAX_GAP_MS : toMs - f.ms[j - 1] > FUNDING_MAX_GAP_MS) return null;
  return (side === 'long' ? 1 : -1) * s * 100;
}

export interface SimResult { kind: OutcomeKind; markPct: number | null; exitIdx: number; fundingPct: number; stopPct: number }

/**
 * Whether an entry at grid minute m can be traded on these barriers, from data availability alone (no outcome is
 * read): the hold ends by `endMs`, the entry has a price, the path has every minute, and the funding archive covers
 * the whole hold (`f` null = no funding term). Null when it can; else the drop's name.
 */
export function eligibility(px: PathIndex, f: FundingSeries | null, m: number, side: TradeSide, b: Barriers, endMs: number): Drop | null {
  const g = px.g;
  const t = g.span.t0Ms + m * MIN_MS;
  if (t + b.holdMin * MIN_MS > endMs) return 'after_t_diag_end';
  if (entryPrice(g, m) === null) return 'no_entry_price';
  const end = m + b.holdMin;
  if (end > g.span.n || g.miss[end] !== g.miss[m]) return 'path_gap';
  if (f !== null && fundingPaidPct(f, side, t, t + b.holdMin * MIN_MS) === null) return 'funding_gap';
  return null;
}

/** One entry at grid minute m. `f` null = no funding term (declared where no funding archive exists). */
export function simulateEntry(px: PathIndex, f: FundingSeries | null, m: number, side: TradeSide, b: Barriers, endMs: number): SimResult | Drop {
  const drop = eligibility(px, f, m, side, b, endMs);
  if (drop !== null) return drop;
  const g = px.g;
  const t = g.span.t0Ms + m * MIN_MS;
  const entry = g.C[m - 1];
  const end = m + b.holdMin;
  const long = side === 'long';
  const tgt = long ? entry * (1 + b.targetPct / 100) : entry * (1 - b.targetPct / 100);
  const stp = long ? entry * (1 - b.stopPct / 100) : entry * (1 + b.stopPct / 100);
  const hiLvl = long ? tgt : stp, loLvl = long ? stp : tgt;
  let kind: OutcomeKind = 'timeout', exitIdx = end - 1;
  for (let i = m; i < end;) {
    if ((i & (BLOCK - 1)) === 0 && i + BLOCK <= end) {
      const k = i / BLOCK;
      if (px.bHi[k] < hiLvl && px.bLo[k] > loLvl) { i += BLOCK; continue; }
    }
    const up = g.H[i] >= hiLvl, dn = g.L[i] <= loLvl;
    if (up || dn) {
      kind = up && dn ? 'both' : (up === long ? 'target' : 'stop');
      exitIdx = i;
      break;
    }
    i++;
  }
  const markPct = kind === 'timeout' ? (long ? 1 : -1) * ((g.C[end - 1] - entry) / entry) * 100 : null;
  const exitMs = kind === 'timeout' ? t + b.holdMin * MIN_MS : g.span.t0Ms + (exitIdx + 1) * MIN_MS;
  const fundingPct = f === null ? 0 : fundingPaidPct(f, side, t, exitMs);
  if (fundingPct === null) return 'funding_gap';
  return { kind, markPct, exitIdx, fundingPct, stopPct: b.stopPct };
}

/**
 * The directionless upper bound on a `both` at an entry (CH2's m, when no pre-2020 archive serves the rate). With a =
 * min(stop, target) and b = max(stop, target) in % of the entry, every side's first passage falls between τ_a, the
 * first bar whose high or low reaches a distance a from the entry, and τ_b, the first that reaches b (or the hold's last
 * bar). A `both` needs its deciding bar to span stop + target, (H − L) ≥ (stop + target) % of the entry. So the bound is
 * whether any bar of [τ_a, τ_b] spans it. It reads ranges and symmetric distances only — the same for long and short,
 * never a side or a barrier crossing. A bound over the whole hold is useless for a tight bracket on a long hold (it
 * nears 1); this window is the tightest that holds for both sides. Needs an eligible entry.
 */
export function spansBoth(px: PathIndex, m: number, b: Barriers): boolean {
  const g = px.g;
  const e = g.C[m - 1];
  const a = Math.min(b.stopPct, b.targetPct) / 100, z = Math.max(b.stopPct, b.targetPct) / 100;
  const aHi = e * (1 + a), aLo = e * (1 - a), zHi = e * (1 + z), zLo = e * (1 - z);
  const need = ((b.stopPct + b.targetPct) / 100) * e;
  const end = m + b.holdMin;
  let i = m;
  for (; i < end;) {
    if ((i & (BLOCK - 1)) === 0 && i + BLOCK <= end) {
      const k = i / BLOCK;
      if (px.bHi[k] < aHi && px.bLo[k] > aLo) { i += BLOCK; continue; }
    }
    if (g.H[i] >= aHi || g.L[i] <= aLo) break;
    i++;
  }
  for (; i < end; i++) {
    if (g.H[i] - g.L[i] >= need) return true;
    if (g.H[i] >= zHi || g.L[i] <= zLo) return false;
  }
  return false;
}

/** The T1 Trade of a simulated entry. Fee tier: taker (FEE_TIER). */
export function toTrade(r: SimResult, br: Bracket, venue: string, coin: string, side: TradeSide, slippagePct: number, entryMs: number): Trade {
  return {
    kind: r.kind, stopPct: r.stopPct, markPct: r.markPct, bracket: br.id, k: kOf(br), venue, coin, side, tier: 'taker',
    slippagePct, fundingR: r.fundingPct / r.stopPct, entryMs,
  };
}
