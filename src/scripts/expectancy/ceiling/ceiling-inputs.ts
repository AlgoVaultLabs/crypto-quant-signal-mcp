// expectancy/ceiling/ceiling-inputs.ts — AOE-EXPECTANCY-CEILING-W1: a call's inputs under the SERVED and NO_LAG keys,
// the scorer components that decide it, and CEILING's hindsight flag.
//
// SERVED (T4 §4.1): the inputs as the served path built them at t — bench-window.ts `inputsAt` (the archives at t),
// the served pass on them, and T3's one derivation of the raw inputs (scorer-input-codes.ts `deriveRawDecisionInputs`).
// `servedPassOf` is bench-score.ts `scoreDecision`'s composition, kept whole so its locals (the emitted pass, the gates,
// the M and v1 verdicts, the resolved rule) can be read: it imports every served function scoreDecision imports, in the
// same order, and tests/unit/expectancy-ceiling.test.ts holds its Decision to scoreDecision's, field for field. At run
// time every call is also held to the skeleton's own record of it (side and confidence), so a drift refuses the shard.
// NO_LAG: the same served input evaluated at bar t + ⌊L/2⌋ of the call's timeframe (ceiling-spec.ts `shiftBars`), where
// the served path at that bar reads bars up to it — the window centred on the call. Never past `endMs` (T_DIAG_END).
import {
  BUY_BASE_THRESHOLD, R4_THRESHOLDS, SELL_THRESHOLD_GATED, computeIndicatorScores, deriveVerdict,
  type IndicatorScores, type VerdictGateInputs, type VerdictOutcome, type VerdictScoreInputs,
} from '../../../tools/get-trade-call.js';
import { splitCandleWindow } from '../../../lib/candle-window.js';
import { getCandleBasis } from '../../../lib/candle-basis-flag.js';
import { assessBookLiveness, getBookLivenessMode } from '../../../lib/book-liveness.js';
import { livePriceOf } from '../../../lib/live-price.js';
import { servedCandleStepMs } from '../../../lib/tf-support.js';
import { intervalMsFor } from '../../../lib/candle-guard.js';
import { getThresholdForTF } from '../../../lib/pertf-thresholds.js';
import { getOiScoreSource } from '../../../lib/oiscore-source-flag.js';
import { resolveVerdictRule, type VerdictRuleResolution } from '../../../lib/verdict-rule-registry.js';
import { deriveRawDecisionInputs, HURST_ADJUST, type RawDecisionInputs } from '../../../lib/scorer-input-codes.js';
import { DEFAULT_OI_WINDOW_MS, OI_BUCKET_MS, oiDeltaFromSnapshots } from '../../../lib/oi-snapshots.js';
import { MIN_TRACKABLE_CONFIDENCE } from '../../../lib/published-population.js';
import type { Grid } from '../../regime-diag/archive.js';
import type { TradeSide } from '../expectancy.js';
import { lastAtOrBefore, type CoinData } from '../bench/bench-archive.js';
import type { Decision } from '../bench/bench-score.js';
import { MIN_MS, SERVED_REQUIRED_CANDLES, VENUE } from '../bench/bench-spec.js';
import { OI_MAX_AGE_MS, inputsAt, type DecisionInputs, type TfBars } from '../bench/bench-window.js';
import {
  COMPONENTS, INPUTS, REGIME_LABELS, SLOT_LOOKBACKS, VEC, VEC_COMP, VEC_NO_LAG, VEC_SERVED, inputValue, shiftBars,
  type ComponentId,
} from './ceiling-spec.js';

/** The served pass at one decision, with the locals the ceiling reads. */
export interface ServedPass {
  scores: IndicatorScores;
  basis: 'live' | 'closed';
  price: number;
  priceChange: number;
  bookLive: boolean | null;
  gates: VerdictGateInputs;
  parts: VerdictScoreInputs;
  m: VerdictOutcome;
  v1: VerdictOutcome;
  rule: VerdictRuleResolution;
}

/** bench-score.ts `scoreDecision`'s composition, returning its locals; null where the served path refuses. */
export function servedPassOf(d: DecisionInputs): ServedPass | null {
  if (getOiScoreSource() === 'oi') throw new Error('ceiling: OISCORE_SOURCE=oi needs the OI-delta store, which has no archive');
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
  const parts: VerdictScoreInputs = { rsiScore: s.rsiScore, emaScore: s.emaScore, fundingScore: s.fundingScore, oiScore: s.oiScore, volumeScore: s.volumeScore };
  const m = deriveVerdict(parts, gates);
  const v1 = deriveVerdict({ ...parts, rsiScore: s.rsiScorePre }, gates);
  const rule = resolveVerdictRule({ timeframe: d.timeframe, regime: s.regime, m, v1 });
  return { scores: s, basis: s === closedScores ? 'closed' : 'live', price, priceChange, bookLive: bl ? bl.live : null, gates, parts, m, v1, rule };
}

/** The Decision scoreDecision returns, projected from the pass (the parity test's comparand). */
export function decisionOf(p: ServedPass): Decision {
  const s = p.scores;
  return {
    signal: p.rule.served.signal, confidence: p.rule.served.confidence, price: p.price, regime: s.regime, rawScore: p.rule.served.rawScore,
    basis: p.basis, bookLive: p.bookLive, ruleConfigId: p.rule.stamp.ruleConfigId, variant: p.rule.variant,
    parts: { rsi: s.rsiScore, ema: s.emaScore, funding: s.fundingScore, oi: s.oiScore, volume: s.volumeScore },
    priceChange: p.priceChange, hurst: s.hurstVal, squeeze: s.squeezeActive,
    deltas: { funding: p.m.fundingDelta, hurst: p.m.hurstDelta, squeeze: p.m.squeezeDelta },
    codes: { funding: p.m.fundingAdjustCode, hurst: p.m.hurstAdjustCode, squeeze: p.m.squeezeAdjustCode },
  };
}

/**
 * The OI change the served store would hand the scorer at t, on the archive: oi-snapshots.ts `oiDeltaFromSnapshots`
 * (the served function) over the archive's open-interest rows (contracts) from the store's fetch bound — the 24 h
 * window plus two buckets, as computeOiDelta asks the store — to t. Null when there is no open interest at t
 * (bench-window.ts `inputsAt`'s rule) or no row spans the window.
 */
export function oiChangeAt(cd: CoinData, tMs: number): number | null {
  const i = lastAtOrBefore(cd.oi.ms, tMs);
  if (i < 0 || tMs - cd.oi.ms[i] > OI_MAX_AGE_MS || !(cd.oi.oi[i] > 0)) return null;
  const from = tMs - DEFAULT_OI_WINDOW_MS - 2 * OI_BUCKET_MS;
  const j0 = lastAtOrBefore(cd.oi.ms, from - 1) + 1;
  const snaps: Array<{ ts: number; oi: number }> = [];
  for (let k = j0; k <= i; k++) snaps.push({ ts: cd.oi.ms[k], oi: cd.oi.oi[k] });
  return oiDeltaFromSnapshots(snaps, DEFAULT_OI_WINDOW_MS, tMs)?.oi_change_pct ?? null;
}

/** The raw inputs at grid minute m, as the served path would capture them (T3's one derivation). */
export function rawOf(p: ServedPass, d: DecisionInputs, oiPct: number | null): RawDecisionInputs {
  return deriveRawDecisionInputs({
    scores: p.scores, candleBasis: p.basis,
    fundingRateAnnualized: d.fundingRateAnnualized, fundingZ: d.fundingZScore, fundingZLookupFailed: false,
    openInterest: d.openInterest, oiChangePctContracts: d.openInterest > 0 ? oiPct : null, oiLookupFailed: false,
    prevDayPx: d.prevDayPx, priceChange: p.priceChange, ruleConfigId: p.rule.stamp.ruleConfigId,
  });
}
/** A call's slots from its raw inputs: the six continuous inputs (NaN = missing, ceiling-spec.ts `inputValue`), then
 *  the regime label's index. */
export function slotsOf(raw: RawDecisionInputs, regime: string): number[] {
  const label = REGIME_LABELS.indexOf(regime as (typeof REGIME_LABELS)[number]);
  return [...INPUTS.map((i) => inputValue(i, raw) ?? NaN), label < 0 ? NaN : label];
}

/** The served pass and the slots at grid minute m; null where the served path refuses. */
export function servedAt(cd: CoinData, tb: TfBars, m: number): { p: ServedPass; d: DecisionInputs; slots: number[] } | null {
  const d = inputsAt(cd, tb, m);
  const p = servedPassOf(d);
  if (p === null) return null;
  const oiPct = d.openInterest > 0 ? oiChangeAt(cd, d.nowMs) : null;
  return { p, d, slots: slotsOf(rawOf(p, d, oiPct), p.scores.regime) };
}

/**
 * The components that decide a call (design item 10): each neutralized in turn, the M and v1 verdicts re-derived and
 * the rule re-resolved; the bit is set when the result is no longer the same call (the served side at confidence ≥
 * MIN_TRACKABLE_CONFIDENCE). Bit i is COMPONENTS[i].
 */
export function componentMask(p: ServedPass, timeframe: string): number {
  const call = p.rule.served;
  const P = p.parts, pre = p.scores.rsiScorePre, G = p.gates;
  const resolve = (parts: VerdictScoreInputs, v1Rsi: number, gates: VerdictGateInputs): VerdictRuleResolution =>
    resolveVerdictRule({ timeframe, regime: p.scores.regime, m: deriveVerdict(parts, gates), v1: deriveVerdict({ ...parts, rsiScore: v1Rsi }, gates) });
  const differs = (r: VerdictRuleResolution): boolean => !(r.served.signal === call.signal && r.served.confidence >= MIN_TRACKABLE_CONFIDENCE);
  const hurst = p.m.hurstAdjustCode;
  const decides: Record<ComponentId, () => boolean> = {
    rsiScore: () => differs(resolve({ ...P, rsiScore: 0 }, 0, G)),
    emaScore: () => differs(resolve({ ...P, emaScore: 0 }, pre, G)),
    fundingScore: () => differs(resolve({ ...P, fundingScore: 0 }, pre, G)),
    oiScore: () => differs(resolve({ ...P, oiScore: 0 }, pre, G)),
    volumeScore: () => differs(resolve({ ...P, volumeScore: 0 }, pre, G)),
    trendNegation: () => P.rsiScore !== pre && differs(resolve({ ...P, rsiScore: pre }, pre, G)),
    fundingDelta: () => differs(resolve(P, pre, { ...G, fundingZScore: null, fundingRateAnnualized: 0 })),
    hurstMeanReverting: () => hurst === HURST_ADJUST.MEAN_REVERTING && differs(resolve(P, pre, { ...G, hurstVal: null })),
    hurstTrending: () => hurst === HURST_ADJUST.TRENDING && differs(resolve(P, pre, { ...G, hurstVal: null })),
    squeezeDelta: () => G.squeezeActive && differs(resolve(P, pre, { ...G, squeezeActive: false })),
    fadeF: () => p.rule.variant === 'F',
  };
  let mask = 0;
  COMPONENTS.forEach((c, bit) => { if (decides[c.id]()) mask |= 1 << bit; });
  return mask;
}

/** CEILING's flag (design item 3): the close at entry + hold strictly on the call's side of the entry price (the last
 *  1 m close before t, bench-sim.ts `entryPrice`). */
export function ceilingKeep(g: Grid, m: number, holdMin: number, side: TradeSide): boolean {
  const entry = g.C[m - 1], close = g.C[m + holdMin - 1];
  return side === 'long' ? close > entry : close < entry;
}

/**
 * One call's vector (ceiling-spec.ts VEC layout): its SERVED slots at t, its NO_LAG slots — each at bar t + shift of
 * its lookback, the served pass there, NaN where the served path refuses — and its component mask. Throws when the
 * served pass at t is not the skeleton's call (a drift from the bench), and when any NO_LAG bar lies past `endMs`.
 */
export function callVector(cd: CoinData, tb: TfBars, call: readonly [number, 0 | 1, number], endMs: number, memo: Map<number, number[] | null> = new Map()): Float64Array {
  const [m, si, conf] = call;
  const at = servedAt(cd, tb, m);
  memo.set(m, at === null ? null : at.slots);
  const want = si === 0 ? 'BUY' : 'SELL';
  if (at === null || at.p.rule.served.signal !== want || at.p.rule.served.confidence !== conf) {
    throw new Error(`ceiling: the served pass at ${cd.coin} ${tb.tf} minute ${m} is ${at === null ? 'refused' : `${at.p.rule.served.signal}/${at.p.rule.served.confidence}`}, the skeleton's call is ${want}/${conf}`);
  }
  const v = new Float64Array(VEC);
  at.slots.forEach((x, k) => { v[VEC_SERVED + k] = x; });
  SLOT_LOOKBACKS.forEach((lb, k) => {
    const shift = shiftBars(lb, tb.tf);
    if (shift === 0) { v[VEC_NO_LAG + k] = at.slots[k]; return; }
    const mm = m + shift * tb.min;
    const tt = cd.grid.span.t0Ms + mm * MIN_MS;
    if (tt > endMs) throw new Error(`ceiling: NO_LAG bar ${new Date(tt).toISOString()} of ${cd.coin} ${tb.tf} is past ${new Date(endMs).toISOString()}`);
    let r = memo.get(mm);
    if (r === undefined) { const x = servedAt(cd, tb, mm); r = x === null ? null : x.slots; memo.set(mm, r); }
    v[VEC_NO_LAG + k] = r === null ? NaN : r[k];
  });
  v[VEC_COMP] = componentMask(at.p, tb.tf);
  return v;
}
