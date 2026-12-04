/**
 * scorer-input-codes.ts — OPS-SCORER-INPUT-PERSISTENCE-W1 R1/R3.
 *
 * The branch codes that make each adjustment stage's NET DELTA recoverable back to the branch
 * that produced it, plus the tolerance the arithmetic-identity gate judges on.
 *
 * A PURE-DATA LEAF, deliberately. `get-trade-call.ts` (the producer), the capture writers, the
 * identity test and the monitoring canary all project from THIS file; a second copy of any
 * constant here is a second definition of what a captured row means. It imports nothing, so
 * every one of those consumers can reach it without a cycle (the same reason
 * `published-population.ts` exists).
 *
 * ── WHY CODES EXIST AT ALL: THE INJECTIVITY TEST ─────────────────────────────────────────────
 *
 * A branch code is REQUIRED wherever the stage's net delta is NOT INJECTIVE onto its branch set
 * — i.e. wherever two different branches, or two different branch COMBINATIONS, can produce the
 * same net number. Where the delta alone identifies the branch, a code would be a second
 * derivation of something already recoverable, and is not added.
 *
 * The test was run for all three stages on 2026-08-31 against the live ladder. ALL THREE FAIL,
 * each for a different reason, and the reasons are recorded here because a future reader must be
 * able to see the test was performed rather than assume it:
 *
 *   FUNDING — FAILS. Two distinct branches emit the SAME net +10: the z-present contrarian bonus
 *     (`fundingZScore < -1.5`) and the z-null raw fallback (`fundingRateAnnualized < -4.38`).
 *     The net number cannot say which fired, and they are different claims about the market.
 *     A second, subtler case: because `sellSofteningZ` (-2.0) is BELOW the contrarian gate
 *     (-1.5), any z satisfying the softening branch ALSO satisfies the contrarian one — so when
 *     softening flips `rawScore` from negative to positive, BOTH fire and the net is +30, a value
 *     no single branch produces. The combination is reachable, so the branch set is not the set
 *     of single branches.
 *
 *   HURST — FAILS, and this one is the most valuable of the three. `hurstVal === null` (the
 *     indicator could not be evaluated) and `0.45 <= hurstVal <= 0.55` (evaluated, neutral) BOTH
 *     emit net 0. That is the exact "measured-neutral vs not-measured" ambiguity
 *     `verdict-factors.ts` already names for `rsiScore`, and it matters here more than there:
 *     Hurst is dead on 5 of 8 venues per EDGE-SCORING-LADDER-REDESIGN-W1 §1.5, so WHETHER it
 *     fired is itself a per-venue finding — and a bare 0 destroys it. The signed magnitude does
 *     separate the two LIVE branches (|25| ⇒ mean-reverting, |10| ⇒ trending), so the code's
 *     whole job is separating null from neutral.
 *
 *   SQUEEZE — FAILS. `squeezeActive === false` and `squeezeActive === true && |rawScore| <= 10`
 *     both emit net 0. The second is a squeeze that was DETECTED and then gated out by the
 *     magnitude guard — a different fact about the market from no squeeze at all.
 *
 * Storage cost of all three codes: ZERO. Five `SMALLINT` buckets occupy 10 bytes and must pad to
 * 16 for the following `DOUBLE PRECISION` run; three more `SMALLINT`s fill that padding exactly.
 * Measured as a property of Postgres alignment, not assumed.
 */

/**
 * FUNDING — a BITMASK, because the branches compose (see the +30 case above). A bitmask is the
 * only shape that can express "these two fired, in this order"; an enum would have to enumerate
 * combinations and would silently truncate the first unanticipated one.
 *
 * Bit 5 is not a branch — it records WHICH BRANCH SET was in play. Without it, a code of 0 cannot
 * say whether the z-score path ran and matched nothing, or the raw fallback ran and matched
 * nothing. That is the same null-vs-neutral defect the Hurst code exists for, one stage over.
 */
export const FUNDING_ADJUST = {
  /** `fundingZScore > buyPenaltyZ (2.5)` on a positive score ⇒ -20. Crowded longs. */
  BUY_PENALTY_Z: 1 << 0,
  /** `fundingZScore < sellSofteningZ (-2.0)` on a negative score ⇒ +20. Crowded shorts. */
  SELL_SOFTENING_Z: 1 << 1,
  /** `fundingZScore < -1.5` on a positive score ⇒ +10. Contrarian bullish. */
  CONTRARIAN_BONUS_Z: 1 << 2,
  /** z-null fallback: `fundingRateAnnualized > 4.38` on a negative score ⇒ +15. */
  SELL_SOFTENING_RAW: 1 << 3,
  /** z-null fallback: `fundingRateAnnualized < -4.38` on a positive score ⇒ +10. */
  CONTRARIAN_BONUS_RAW: 1 << 4,
  /** NOT a branch: set whenever `fundingZScore === null`, i.e. the raw-fallback set was in play. */
  Z_NULL_PATH: 1 << 5,
} as const;

/**
 * HURST — an ENUM, because the branches are mutually exclusive by construction (one `if/else if`
 * over disjoint ranges of a single scalar). A bitmask here would advertise a composition that
 * cannot happen.
 */
export const HURST_ADJUST = {
  /** `hurstVal === null` — NOT EVALUATED. Distinct from NEUTRAL; see the header. */
  NOT_EVALUATED: 0,
  /** `0.45 <= hurstVal <= 0.55` — evaluated, no adjustment. */
  NEUTRAL: 1,
  /** `hurstVal < 0.45` — mean-reverting/choppy ⇒ magnitude reduced by 25. */
  MEAN_REVERTING: 2,
  /** `hurstVal > 0.55` — trending/persistent ⇒ magnitude increased by 10. */
  TRENDING: 3,
} as const;

/** SQUEEZE — an ENUM for the same reason as Hurst; the three states are mutually exclusive. */
export const SQUEEZE_ADJUST = {
  /** No squeeze detected. */
  INACTIVE: 0,
  /** Squeeze DETECTED but `|rawScore| <= 10`, so the magnitude guard suppressed it. Net 0. */
  ACTIVE_GATED: 1,
  /** Squeeze detected and applied ⇒ magnitude increased by 12. */
  ACTIVE_APPLIED: 2,
} as const;

/**
 * The arithmetic-identity tolerance, in raw-score points.
 *
 * Every bucket ladder value times its weight is an INTEGER (rsi {30,24,12,0,…}, ema {10,0,…},
 * funding {20,10,0,…}, oi {9,3,0,…}, volume {20,16,10,2,-6,-14}), and every adjustment is an
 * integer, so both identities are exact in real arithmetic. They are evaluated in IEEE-754
 * doubles, where `0.30`, `0.15` and `0.20` are not exactly representable — so the residual is
 * bounded by a few ULPs of a value under ~130, i.e. ~1e-14, never zero-by-construction.
 *
 * 1e-9 is therefore ~5 orders of magnitude above the achievable residual and ~9 below the
 * smallest real defect (a wrong bucket moves the sum by >= 2). The gate additionally REPORTS the
 * maximum observed residual, so a drift from ~1e-14 toward the bound is visible long before it
 * trips — a tolerance without a reported residual is a number nobody can ever re-derive.
 */
export const IDENTITY_TOLERANCE = 1e-9;

/**
 * THE PARTS, as one shape — the single definition all three capture arms write and the identity
 * gate reads. A type rather than three parallel field lists: the arms must stay column-for-column
 * identical or the gate cannot UNION them and judge one shape, and three hand-maintained lists
 * would drift on the first arm somebody edits alone.
 *
 * Every field here is READ OFF `deriveVerdict`'s own locals. Nothing in this estate may recompute
 * a part from the others — a second computation is a second instrument, and the value of the
 * corpus is precisely that these are the numbers the engine used.
 */
export interface ScorerParts {
  /** The five indicator bucket values, from the SELECTED basis (`emittedScores`). */
  rsiScore: number;
  emaScore: number;
  fundingScore: number;
  /**
   * ⚠ THE oiScore THAT THE LIVE VERDICT USED, which is not always `oiScorePrice`.
   * `OISCORE_SOURCE=oi` swaps in the contracts-basis shadow score, and capturing the price-basis
   * value while the verdict came from the OI-basis one would produce a row whose parts do not sum
   * to its own total — the identity gate would (correctly) fail it. Default is 'price'; the flip
   * wave is SCAN-OISCORE-FLIP-W1.
   */
  oiScore: number;
  volumeScore: number;
  /** `SUM(bucket_i * WEIGHTS_i)`, before any adjustment. */
  raw0: number;
  /** Stage deltas, in application order. Hurst and squeeze read the sign at their own stage. */
  fundingDelta: number;
  hurstDelta: number;
  squeezeDelta: number;
  /** The post-adjustment score the threshold comparison actually read. */
  rawFinal: number;
  /** Branch codes — see the injectivity test in this file's header. */
  fundingAdjustCode: number;
  hurstAdjustCode: number;
  squeezeAdjustCode: number;
}

/**
 * Project a `deriveVerdict` outcome onto the persisted shape, pairing it with the bucket values
 * that produced it.
 *
 * THE ONE PLACE the two halves are joined. `deriveVerdict` returns the deltas and codes but not
 * the buckets (it receives them and does not echo them back), while the call site holds the
 * buckets. Doing the join here rather than at each of the three capture sites means a future
 * fourth arm cannot pair them differently — and, specifically, cannot pair the price-basis
 * `oiScore` with an OI-basis verdict.
 *
 * Structurally typed on both arguments so it needs no import from `get-trade-call.ts`, which
 * imports THIS module — the leaf discipline that keeps the cycle from forming.
 */
export function toScorerParts(
  buckets: { rsiScore: number; emaScore: number; fundingScore: number; oiScore: number; volumeScore: number },
  outcome: {
    raw0: number; fundingDelta: number; hurstDelta: number; squeezeDelta: number; rawScore: number;
    fundingAdjustCode: number; hurstAdjustCode: number; squeezeAdjustCode: number;
  },
): ScorerParts {
  return {
    rsiScore: buckets.rsiScore,
    emaScore: buckets.emaScore,
    fundingScore: buckets.fundingScore,
    oiScore: buckets.oiScore,
    volumeScore: buckets.volumeScore,
    raw0: outcome.raw0,
    fundingDelta: outcome.fundingDelta,
    hurstDelta: outcome.hurstDelta,
    squeezeDelta: outcome.squeezeDelta,
    rawFinal: outcome.rawScore,
    fundingAdjustCode: outcome.fundingAdjustCode,
    hurstAdjustCode: outcome.hurstAdjustCode,
    squeezeAdjustCode: outcome.squeezeAdjustCode,
  };
}

/**
 * ── AOE-RAW-INPUT-CAPTURE-W1 — THE RAW DECISION INPUTS, beside the parts ─────────────────────
 *
 * `ScorerParts` stores the score BUCKETS. A condition on a VALUE ("RSI above 72", "funding above
 * 0.01%/h", "Hurst below 0.45") cannot be replayed from a bucket, so every served call also stores
 * the values the scorer read, raw, on all three arms. Everything here is read off locals the
 * scorer already computed for this call; nothing is re-fetched and nothing is recomputed.
 *
 * A field whose input did not exist at decision time is NULL **with** a reason code in
 * `raw_missing`. A NULL without a code is a CAPTURE DEFECT — the one thing
 * `ops/monitoring/raw-input-capture-canary.py` pages on. So the code is part of the value, and the
 * derivation below is the only place either is decided.
 *
 * `raw_missing` is `''` (never NULL) on a row where nothing was missing. NULL `raw_missing` means
 * the row predates this capture, or was written with the kill switch off.
 */

/** The reason a raw field is NULL. Closed vocabulary; the canary reads `<column>=<code>` pairs. */
export const RAW_MISSING = {
  /** Fewer bars than the indicator's own floor (`RAW_MIN_BARS`). */
  INSUFFICIENT_BARS: 'insufficient_bars',
  /** The indicator ran on a full window and returned nothing (e.g. a degenerate Hurst regression). */
  NOT_COMPUTABLE: 'not_computable',
  /** The last close was not a positive price, so a ÷price normalisation has no denominator. */
  NO_PRICE: 'no_price',
  /** The value was NaN or ±Infinity. Never stored as a number. */
  NON_FINITE: 'non_finite',
  /** Funding z: fewer stored funding samples than its floor (`getFundingZScore` → null). */
  INSUFFICIENT_HISTORY: 'insufficient_history',
  /** The store behind a lookup threw; the scorer ran without the value. */
  LOOKUP_FAILED: 'lookup_failed',
  /** The venue reported no open interest, so the scorer never read an OI change. */
  NO_OPEN_INTEREST: 'no_open_interest',
  /** No OI snapshot old enough to diff against yet (`computeOiDelta` → null while warming). */
  NO_PRIOR_SNAPSHOT: 'no_prior_snapshot',
  /** The venue gave no prior-day price, so there is no 24h change to read. */
  NO_PREV_DAY_PRICE: 'no_prev_day_price',
  /** Zero average volume on the window, so the volume ratio has no denominator. */
  NO_VOLUME: 'no_volume',
} as const;
export type RawMissingCode = (typeof RAW_MISSING)[keyof typeof RAW_MISSING];

/**
 * The nullable raw columns, in the CANONICAL order `raw_missing` lists them. Column names, because
 * the code's key is the column it explains. `rsi_value` / `funding_z` / `rule_config_id` already
 * exist on the emitted arm (migration 046) and are added to the other two under the same names, so
 * the three arms stay column-for-column comparable.
 */
export const RAW_NULLABLE_COLUMNS = [
  'rsi_value',
  'ema_spread_frac',
  'funding_per_hour',
  'funding_z',
  'oi_change_pct_contracts',
  'price_change_frac',
  'volume_ratio',
  'hurst_value',
  'sigma_atrp',
] as const;
export type RawNullableColumn = (typeof RAW_NULLABLE_COLUMNS)[number];

/**
 * Every column the canary judges: the nine nullable ones, then four that are never NULL on a
 * captured row (a NULL there has no admissible code, so it is always a defect). `regime` is the
 * arms' pre-existing column — the same label the response serves.
 */
export const RAW_JUDGED_COLUMNS = [
  ...RAW_NULLABLE_COLUMNS,
  'squeeze_flag',
  'candle_basis',
  'regime',
  'rule_config_id',
] as const;

/**
 * The bar floors the `insufficient_bars` code cites, restated from the PINNED `indicators.ts`
 * (import only, so they cannot be exported from there) and pinned against it by
 * `tests/unit/raw-decision-inputs.test.ts`.
 *
 * `atrp` is 21, not ATR(14)'s own 15: the scorer reads ATRP inside the regime pass, which returns
 * before computing it when EMA(21) is not yet defined. The floor is where the scorer READ it.
 */
export const RAW_MIN_BARS = { rsi: 15, emaSlow: 21, atrp: 21, hurst: 100 } as const;

/** Funding per hour = the annualized rate the scorer read ÷ this. */
export const FUNDING_HOURS_PER_YEAR = 8760;

/**
 * One served call's raw decision-time inputs, as the scorer read them. REQUIRED on every capture
 * payload, like `parts`: capture is forward-only, so a dropped field is data that never existed.
 *
 * Units: `emaSpreadFrac` and `sigmaAtrp` are fractions of the scoring window's last close;
 * `priceChangeFrac` is the fraction the price-basis OI score reads; `oiChangePctContracts` is the
 * PERCENT `oiScoreFromOiDelta` reads (contracts basis); `fundingPerHour` is a rate per hour.
 */
export interface RawDecisionInputs {
  rsiValue: number | null;
  emaSpreadFrac: number | null;
  fundingPerHour: number | null;
  fundingZ: number | null;
  oiChangePctContracts: number | null;
  priceChangeFrac: number | null;
  volumeRatio: number | null;
  hurstValue: number | null;
  squeezeFlag: boolean;
  sigmaAtrp: number | null;
  /** The basis the EMITTED scores came from — `closed` can fall back to `live` on a fault. */
  candleBasis: 'live' | 'closed';
  ruleConfigId: string;
  /** Canonical `<column>=<code>` pairs joined by `,`; `''` when nothing is missing. */
  rawMissing: string;
}

/**
 * What the call site already holds. Structurally typed (no import from `get-trade-call.ts`, which
 * imports this module), so the leaf stays a leaf.
 */
export interface RawInputSources {
  /** The SELECTED basis's indicator pass (`emittedScores`). */
  scores: {
    rsiVal: number | null;
    ema9Last: number | null;
    ema21Last: number | null;
    volumeRatio: number | null;
    hurstVal: number | null;
    squeezeActive: boolean;
    atrp: number | null;
    lastClose: number;
    barCount: number;
  };
  candleBasis: 'live' | 'closed';
  fundingRateAnnualized: number;
  fundingZ: number | null;
  /** True when `getFundingZScore` THREW (as opposed to returning null below its sample floor). */
  fundingZLookupFailed: boolean;
  openInterest: number;
  oiChangePctContracts: number | null;
  /** True when the OI store THREW (as opposed to returning null while warming). */
  oiLookupFailed: boolean;
  prevDayPx: number;
  priceChange: number;
  ruleConfigId: string;
}

/**
 * THE ONE DERIVATION of a call's raw inputs and their missing-codes. Pure; called once per served
 * call, after the verdict rule is resolved, and projected unchanged into all three arms.
 */
export function deriveRawDecisionInputs(s: RawInputSources): RawDecisionInputs {
  const missing = new Map<RawNullableColumn, RawMissingCode>();
  const keep = (col: RawNullableColumn, v: number | null, absent: RawMissingCode): number | null => {
    if (v === null) {
      missing.set(col, absent);
      return null;
    }
    if (!Number.isFinite(v)) {
      missing.set(col, RAW_MISSING.NON_FINITE);
      return null;
    }
    return v;
  };
  const bars = s.scores.barCount;
  const price = s.scores.lastClose;
  const hasPrice = price > 0;
  const barsOr = (floor: number, otherwise: RawMissingCode): RawMissingCode =>
    bars < floor ? RAW_MISSING.INSUFFICIENT_BARS : otherwise;

  const rsiValue = keep('rsi_value', s.scores.rsiVal, barsOr(RAW_MIN_BARS.rsi, RAW_MISSING.NOT_COMPUTABLE));

  const { ema9Last, ema21Last } = s.scores;
  const emaSpreadFrac =
    ema9Last === null || ema21Last === null
      ? keep('ema_spread_frac', null, barsOr(RAW_MIN_BARS.emaSlow, RAW_MISSING.NOT_COMPUTABLE))
      : !hasPrice
        ? keep('ema_spread_frac', null, RAW_MISSING.NO_PRICE)
        : keep('ema_spread_frac', (ema9Last - ema21Last) / price, RAW_MISSING.NOT_COMPUTABLE);

  const fundingPerHour = keep(
    'funding_per_hour', s.fundingRateAnnualized / FUNDING_HOURS_PER_YEAR, RAW_MISSING.NON_FINITE,
  );

  const fundingZ = keep(
    'funding_z', s.fundingZ,
    s.fundingZLookupFailed ? RAW_MISSING.LOOKUP_FAILED : RAW_MISSING.INSUFFICIENT_HISTORY,
  );

  // Same guard the scorer applies before it ever asks the OI store (`openInterest > 0`).
  const oiChangePctContracts = !(s.openInterest > 0)
    ? keep('oi_change_pct_contracts', null, RAW_MISSING.NO_OPEN_INTEREST)
    : keep(
      'oi_change_pct_contracts', s.oiChangePctContracts,
      s.oiLookupFailed ? RAW_MISSING.LOOKUP_FAILED : RAW_MISSING.NO_PRIOR_SNAPSHOT,
    );

  // The scorer substitutes 0 when there is no prior-day price; that 0 is a fallback, not a reading.
  const priceChangeFrac = !(s.prevDayPx > 0)
    ? keep('price_change_frac', null, RAW_MISSING.NO_PREV_DAY_PRICE)
    : keep('price_change_frac', s.priceChange, RAW_MISSING.NOT_COMPUTABLE);

  const volumeRatio = keep('volume_ratio', s.scores.volumeRatio, RAW_MISSING.NO_VOLUME);

  const hurstValue = keep('hurst_value', s.scores.hurstVal, barsOr(RAW_MIN_BARS.hurst, RAW_MISSING.NOT_COMPUTABLE));

  const sigmaAtrp = keep(
    'sigma_atrp', s.scores.atrp,
    barsOr(RAW_MIN_BARS.atrp, hasPrice ? RAW_MISSING.NOT_COMPUTABLE : RAW_MISSING.NO_PRICE),
  );

  return {
    rsiValue,
    emaSpreadFrac,
    fundingPerHour,
    fundingZ,
    oiChangePctContracts,
    priceChangeFrac,
    volumeRatio,
    hurstValue,
    squeezeFlag: s.scores.squeezeActive === true,
    sigmaAtrp,
    candleBasis: s.candleBasis,
    ruleConfigId: s.ruleConfigId,
    rawMissing: RAW_NULLABLE_COLUMNS.filter((c) => missing.has(c)).map((c) => `${c}=${missing.get(c)}`).join(','),
  };
}

/**
 * ONE kill switch, all three arms. `SCORER_INPUT_CAPTURE_ENABLED=0` (or `=false`) stops capture
 * everywhere with no rebuild and no deploy; anything else — including unset — is ON, because
 * capture is this wave's deliverable and is forward-only.
 *
 * It lives in this LEAF rather than beside the emitted arm's writer for a structural reason:
 * `scorer-input-capture.ts` imports `hold-decision-capture.ts` for `resolveCaptureArm`, so the
 * two column-arms could not import the predicate back from it without forming a cycle. A leaf
 * every consumer can reach is the same shape `published-population.ts` took for
 * `MIN_TRACKABLE_CONFIDENCE`, and for the same reason.
 *
 * ONE flag rather than three: what an operator wants to stop is "the new write on the serving
 * path" — a single concern with three sites. Three flags would mean an incident is resolved only
 * by remembering all of them, and a partly-disabled capture yields arms covering different time
 * ranges, which is worse than either extreme.
 */
export function scorerCaptureEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = String(env.SCORER_INPUT_CAPTURE_ENABLED ?? '').trim().toLowerCase();
  return v !== '0' && v !== 'false';
}
