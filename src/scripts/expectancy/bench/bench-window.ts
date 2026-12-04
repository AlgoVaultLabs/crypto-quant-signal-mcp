// expectancy/bench/bench-window.ts — AOE-EXPECTANCY-BENCH-W1: the served call's inputs at decision time t, built from
// the archives (the task's "Inputs"; the per-field truth table is R0 in the vault evidence).
//
//   candles      the bars a REST call during minute t returns: open in (t − 100·I, t] (TRADE_CALL_CANDLE_COUNT, imported),
//                aligned to the venue's UTC bar grid, each aggregated from the 1 m archive (archive.ts `aggregate`),
//                the bar in progress built from the 1 m bars that closed before t. A bar with no 1 m row is absent (the
//                venue serves no kline for a minute it did not trade). The basis (closed | live) is the served
//                scorer's choice, made in bench-score.ts by the served `splitCandleWindow`.
//   funding      the last settled rate at or before t (the monthly fundingRate archive), annualized by the pinned
//                adapter's factor (FUNDING_ANNUALIZATION, pinned to the adapter by the parity test). The live path reads
//                the venue's running estimate (premiumIndex.lastFundingRate), which has no archive: named in R0.
//   openInterest the daily `metrics` file's sum_open_interest at the last 5-min row in [t − 1 h, t] (PROCEDURE §4e).
//   prevDayPx    the 1 m open at t − 24 h (the 24 h ticker's open); the current price is the last 1 m close (the bar in
//                progress, through the served `livePriceOf`).
//   fundingZ     null: the served z reads the server's own funding_history table, which has no archive.
// An input with no archive at t takes the value the served path uses when the venue omits it: 0 for funding, open
// interest and prevDayPx (src/lib/adapters/binance.ts `?? 0`), null for the funding z (a failed lookup).
import type { Candle, ExchangeId } from '../../../types.js';
import { TRADE_CALL_CANDLE_COUNT } from '../../../lib/serving-windows.js';
import { intervalMsFor } from '../../../lib/candle-guard.js';
import { sigma1hFromVolatilityRatio } from '../../../lib/pre-trade-calc.js';
import { aggregate, type Bars, type Grid } from '../../regime-diag/archive.js';
import { TFS } from '../../regime-diag/diag-spec.js';
import { servable, served } from '../../regime-diag/replay.js';
import { lastAtOrBefore, type CoinData } from './bench-archive.js';
import { MIN_MS } from './bench-spec.js';

/** Binance's annualization of a funding rate (getAssetContext: `fundingAnnualized: fundingRaw * 1095`). The adapter
 *  exposes no function for it; tests/unit/expectancy-bench-parity.test.ts drives the pinned adapter and holds this
 *  value to its output, so a change there reds the bench. */
export const FUNDING_ANNUALIZATION = 1095;
/** The longest funding interval the venue uses: an older last settlement means the archive misses t's period. */
export const FUNDING_MAX_AGE_MS = 8 * 3_600_000;
/** How old the last metrics row may be and still be the open interest at t. */
export const OI_MAX_AGE_MS = 3_600_000;
export const DAY_MIN = 1440;

/** The inputs of one served call, as bench-score.ts `scoreDecision` takes them. */
export interface DecisionInputs {
  /** The venue the call is served on (its candle step and live-price rule are the served ones for that venue). */
  venue?: ExchangeId;
  coin: string;
  timeframe: string;
  nowMs: number;
  /** Ascending; the bar in progress (if any) last. */
  candles: Candle[];
  fundingRate: number;
  fundingRateAnnualized: number;
  openInterest: number;
  prevDayPx: number;
  fundingZScore: number | null;
}

/** One timeframe's bars of a coin, aggregated once; `candle[j]` is bar j as a Candle, null when no 1 m row. */
export interface TfBars { tf: string; min: number; bars: Bars; candle: Array<Candle | null> }

export function tfBars(g: Grid, tf: string): TfBars {
  const iv = intervalMsFor(tf);
  if (iv === null || iv % MIN_MS !== 0) throw new Error(`tfBars: no interval for ${tf}`);
  const min = iv / MIN_MS;
  const bars = aggregate(g, min);
  const candle: Array<Candle | null> = new Array(bars.nb);
  for (let j = 0; j < bars.nb; j++) {
    candle[j] = bars.cnt[j] > 0
      ? { open: bars.O[j], high: bars.H[j], low: bars.L[j], close: bars.C[j], volume: bars.V[j], time: g.span.t0Ms + j * min * MIN_MS }
      : null;
  }
  return { tf, min, bars, candle };
}

/** The bar in progress at grid minute m: the 1 m rows of [bar open, m). Null when it holds none. */
export function formingBar(g: Grid, min: number, m: number): Candle | null {
  const k = Math.floor(m / min);
  let o = NaN, h = -Infinity, l = Infinity, c = NaN, v = 0, cnt = 0;
  for (let i = k * min; i < m; i++) {
    if (!g.has[i]) continue;
    if (cnt === 0) o = g.O[i];
    if (g.H[i] > h) h = g.H[i];
    if (g.L[i] < l) l = g.L[i];
    c = g.C[i]; v += g.V[i]; cnt++;
  }
  return cnt === 0 ? null : { open: o, high: h, low: l, close: c, volume: v, time: g.span.t0Ms + k * min * MIN_MS };
}

/** The candles a REST call during grid minute m returns: it lands δ seconds after the minute (0 < δ < 60 s), so its
 *  startTime t + δ − 100·I admits bars with open in (t − 100·I, t]: the 99 bars before the bar in progress, then that
 *  bar, built from the 1 m bars that closed before t. On a bar boundary that bar holds no closed 1 m bar and is
 *  absent, as the live call's seconds-old bar is to the archive (the minute of δ has not closed). */
export function candlesAt(g: Grid, tb: TfBars, m: number): Candle[] {
  const { min } = tb;
  const k = Math.floor(m / min);
  const j0 = Math.max(0, k - (TRADE_CALL_CANDLE_COUNT - 1));
  const out: Candle[] = [];
  for (let j = j0; j < k && j < tb.bars.nb; j++) { const c = tb.candle[j]; if (c) out.push(c); }
  const f = formingBar(g, min, m);
  if (f) out.push(f);
  return out;
}

/** The decision inputs at grid minute m of a coin, for timeframe tb. */
export function inputsAt(cd: CoinData, tb: TfBars, m: number): DecisionInputs {
  const g = cd.grid;
  const t = g.span.t0Ms + m * MIN_MS;
  const fi = lastAtOrBefore(cd.funding.ms, t);
  const fundingRate = fi >= 0 && t - cd.funding.ms[fi] <= FUNDING_MAX_AGE_MS ? cd.funding.rate[fi] : 0;
  const oi = lastAtOrBefore(cd.oi.ms, t);
  const openInterest = oi >= 0 && t - cd.oi.ms[oi] <= OI_MAX_AGE_MS ? cd.oi.oi[oi] : 0;
  const d = m - DAY_MIN;
  const prevDayPx = d >= 0 && g.has[d] ? g.O[d] : 0;
  return {
    venue: cd.venue as ExchangeId, coin: cd.coin, timeframe: tb.tf, nowMs: t,
    candles: candlesAt(g, tb, m),
    fundingRate, fundingRateAnnualized: fundingRate * FUNDING_ANNUALIZATION,
    openInterest, prevDayPx, fundingZScore: null,
  };
}

/** σ_1h at grid minute m, as regime-diag prices a σ bracket (labeler.ts): the served 1 h market-regime volatilityRatio
 *  ÷ ATR_RANGE_PER_SIGMA (pre-trade-calc.ts). Null when the 1 h window is broken or the core refuses. */
export function sigma1hAt(g: Grid, h1: Bars, m: number, coin: string): number | null {
  const tf = TFS[0];
  if (tf.key !== '1h' || !servable(g, tf, m)) return null;
  try { return sigma1hFromVolatilityRatio(served(g, h1, tf, m, coin).vol); } catch { return null; }
}
