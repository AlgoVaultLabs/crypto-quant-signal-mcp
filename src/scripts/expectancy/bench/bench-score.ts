// expectancy/bench/bench-score.ts — AOE-EXPECTANCY-BENCH-W1: the served call on given inputs.
//
// The verdict comes from the served functions, imported, in the order src/tools/get-trade-call.ts `getTradeSignal`
// calls them: splitCandleWindow → the candle floor → assessBookLiveness → livePriceOf → computeIndicatorScores (the
// basis the served getCandleBasis selects) → getThresholdForTF over the served fallbacks → deriveVerdict (the M
// verdict and the v1 counterfactual) → resolveVerdictRule. Nothing is re-derived here: the flags are read by the served
// readers from process.env (bench-spec.ts `applyServedFlags` sets them by name), and the composition itself is held to
// the served path by tests/unit/expectancy-bench-parity.test.ts (getTradeSignal on mocked inputs, case for case) and to
// the golden fixture by tests/unit/expectancy-bench.test.ts (AC1.2).
//
// What the served path does that this does not: I/O around the call (quota, tier gates, recording, captures) and the
// OI-delta shadow, which can only move the verdict when OISCORE_SOURCE=oi; the bench refuses to score under that flag
// rather than score without the input.
import {
  BUY_BASE_THRESHOLD, R4_THRESHOLDS, SELL_THRESHOLD_GATED, computeIndicatorScores, deriveVerdict,
  type IndicatorScores, type VerdictGateInputs,
} from '../../../tools/get-trade-call.js';
import { splitCandleWindow } from '../../../lib/candle-window.js';
import { getCandleBasis } from '../../../lib/candle-basis-flag.js';
import { assessBookLiveness, getBookLivenessMode } from '../../../lib/book-liveness.js';
import { livePriceOf } from '../../../lib/live-price.js';
import { servedCandleStepMs } from '../../../lib/tf-support.js';
import { intervalMsFor } from '../../../lib/candle-guard.js';
import { getThresholdForTF } from '../../../lib/pertf-thresholds.js';
import { getOiScoreSource } from '../../../lib/oiscore-source-flag.js';
import { resolveVerdictRule } from '../../../lib/verdict-rule-registry.js';
import type { SignalVerdict } from '../../../types.js';
import { SERVED_REQUIRED_CANDLES, VENUE } from './bench-spec.js';
import type { DecisionInputs } from './bench-window.js';

/** The served call at one decision: what the envelope and the recording gate read. */
export interface Decision {
  signal: SignalVerdict;
  confidence: number;
  price: number;
  regime: string;
  rawScore: number;
  basis: 'live' | 'closed';
  bookLive: boolean | null;
  ruleConfigId: string;
  variant: string;
  /** Read off the served pass, for attribution (AC1.4): the five scores, the pre-adjustment sum, the 24 h change. */
  parts: { rsi: number; ema: number; funding: number; oi: number; volume: number };
  raw0: number;
  priceChange: number;
  hurst: number | null;
  squeeze: boolean;
  /** The M verdict's adjustment stages (deriveVerdict), as signal_scorer_inputs records them: each delta and its code,
   *  for attribution (AC1.4). */
  deltas: { funding: number; hurst: number; squeeze: number };
  codes: { funding: number; hurst: number; squeeze: number };
}

/** The served call on `d`, or null where the served path refuses it (fewer emitted candles than its floor). */
export function scoreDecision(d: DecisionInputs): Decision | null {
  if (getOiScoreSource() === 'oi') throw new Error('bench-score: OISCORE_SOURCE=oi needs the OI-delta store, which has no archive');
  const intervalMs = intervalMsFor(d.timeframe) ?? 3_600_000;
  const candles = d.candles;
  const candleBasis = getCandleBasis();
  const w = splitCandleWindow(candles, intervalMs, d.nowMs);
  const emitted = candleBasis === 'closed' ? w.closed : candles;
  if (emitted.length < SERVED_REQUIRED_CANDLES) return null;
  const mode = getBookLivenessMode();
  const bl = mode === 'off' ? null : assessBookLiveness(candles);
  const price = livePriceOf({ coin: d.coin, timeframe: d.timeframe, candles, servedStepMs: servedCandleStepMs(d.venue ?? VENUE, d.timeframe) }, { lastTrade: undefined }, d.venue ?? VENUE, d.nowMs);
  const priceChange = d.prevDayPx > 0 ? (price - d.prevDayPx) / d.prevDayPx : 0;
  const inputs = { fundingRateAnnualized: d.fundingRateAnnualized, priceChange, openInterest: d.openInterest, trendMode: true };
  let closedScores: IndicatorScores | null = null;
  if (candleBasis === 'closed') {
    try { closedScores = w.closed.length < SERVED_REQUIRED_CANDLES ? null : computeIndicatorScores({ candles: w.closed, ...inputs }); } catch { closedScores = null; }
  }
  const s = candleBasis === 'closed' && closedScores ? closedScores : computeIndicatorScores({ candles, ...inputs });
  const gates: VerdictGateInputs = {
    fundingZScore: d.fundingZScore, fundingRateAnnualized: d.fundingRateAnnualized,
    hurstVal: s.hurstVal, squeezeActive: s.squeezeActive,
    r4Thresholds: R4_THRESHOLDS,
    buyThreshold: getThresholdForTF(d.timeframe, 'buy', BUY_BASE_THRESHOLD),
    sellThreshold: getThresholdForTF(d.timeframe, 'sell', SELL_THRESHOLD_GATED),
    bookLive: mode === 'enforce' ? (bl?.live ?? true) : undefined,
  };
  const parts = { rsiScore: s.rsiScore, emaScore: s.emaScore, fundingScore: s.fundingScore, oiScore: s.oiScore, volumeScore: s.volumeScore };
  const m = deriveVerdict(parts, gates);
  const v1 = deriveVerdict({ ...parts, rsiScore: s.rsiScorePre }, gates);
  const rule = resolveVerdictRule({ timeframe: d.timeframe, regime: s.regime, m, v1 });
  return {
    signal: rule.served.signal, confidence: rule.served.confidence, price, regime: s.regime, rawScore: rule.served.rawScore,
    basis: s === closedScores ? 'closed' : 'live', bookLive: bl ? bl.live : null,
    ruleConfigId: rule.stamp.ruleConfigId, variant: rule.variant,
    parts: { rsi: s.rsiScore, ema: s.emaScore, funding: s.fundingScore, oi: s.oiScore, volume: s.volumeScore },
    raw0: m.raw0, priceChange, hurst: s.hurstVal, squeeze: s.squeezeActive,
    deltas: { funding: m.fundingDelta, hurst: m.hurstDelta, squeeze: m.squeezeDelta },
    codes: { funding: m.fundingAdjustCode, hurst: m.hurstAdjustCode, squeeze: m.squeezeAdjustCode },
  };
}
