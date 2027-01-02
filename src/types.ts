// P0 VERDICT-WITH-RECEIPTS-W1: the additive, allow-listed inline-proof block.
// Type-only import (erased at compile) — no runtime cycle with lib/receipts.ts.
import type { Receipts } from './lib/receipts.js';
// OPS-QUOTA-BINDING-METER-AND-CONVERSION-W1 CH1: the wall vocabulary is declared ONCE, in
// `quota-notice.ts`, and imported here rather than re-spelled. Type-only (erased at compile), so
// the mutual reference with that module — it imports `SuggestedX402` from this file — costs
// nothing at runtime, exactly like the `Receipts` import above. A second `'daily' | 'monthly'`
// union would silently split the funnel join that `meta.limit` feeds.
import type { QuotaWall } from './lib/quota-notice.js';
import type { CoinName } from './lib/coin-names.js';
export type { QuotaWall };

// ── Hyperliquid API Types ──

export interface HLCandle {
  t: number;   // open time (ms)
  T: number;   // close time (ms)
  s: string;   // symbol
  i: string;   // interval
  o: string;   // open
  c: string;   // close
  h: string;   // high
  l: string;   // low
  v: string;   // volume (base)
  n: number;   // number of trades
}

export interface HLAssetCtx {
  funding: string;
  openInterest: string;
  prevDayPx: string;
  dayNtlVlm: string;
  premium: string;
  oraclePx: string;
  markPx: string;
  midPx?: string;
  impactPxs?: string[];
}

export interface HLAssetMeta {
  name: string;
  szDecimals: number;
  maxLeverage: number;
  onlyIsolated?: boolean;
}

export interface HLMetaAndAssetCtxs {
  meta: { universe: HLAssetMeta[] };
  assetCtxs: HLAssetCtx[];
}

export type HLPredictedFunding = [
  string, // coin name
  // venue entries. `fundingIntervalHours` — the contract's funding period, published per venue entry
  // (passed through as `intervalHours` since DECISION-CALL-V1-W1 R4).
  [string, { fundingRate: string; nextFundingTime: number; fundingIntervalHours?: number }][]
];

// ── Indicator Types ──

export interface Candle {
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  time: number;
}

// ── Exchange Adapter Types ──

export type DexType = 'standard' | 'xyz';

export interface AssetContext {
  coin: string;
  /** Raw per-period funding rate as returned by the exchange (HL = 1h, CEX = 8h). Used for display/API output. */
  funding: number;
  /**
   * Annualized funding rate (raw × periods_per_year). Used by the scorer's funding threshold logic so
   * HL 1h and CEX 8h rates are directly comparable as "annualized % cost of carry".
   * HL: funding × 8760 (1h periods per year)
   * Binance/Bybit/OKX/Bitget: funding × 1095 (8h periods per year)
   * (R2 from generator audit 2026-04-14)
   */
  fundingAnnualized: number;
  openInterest: number;
  prevDayPx: number;
  volume24h: number;
  oraclePx: number;
  markPx: number;
  /**
   * OPS-SERVED-CANDLE-TRUTH-W1 CH3a / Q11: the ticker's last price and a time (epoch ms), from the response
   * getAssetContext already fetched. Set by the adapter of a declared ticker-priced venue (TICKER_PRICED_VENUES,
   * src/lib/live-price.ts); livePriceOf prices its calls from it. `atMs` is per kind: CLOSED_ONLY (PHEMEX) the
   * ticker snapshot's time; SNAPSHOT_KLINE (ASTER) the last trade's time. Absent for every other venue.
   */
  lastTrade?: { price: number; atMs: number };
}

export interface FundingData {
  coin: string;
  venues: {
    venue: string;
    fundingRate: number;
    nextFundingTime: number;
    /**
     * Funding period for THIS contract, in hours.
     *
     * OPS-AUDIT-REMEDIATION-HIGH-W1 (SEC-06). The engine read a single per-VENUE constant, which
     * is wrong wherever a venue mixes cadences: live-probed 2026-07-29, 39.5% of Gate's 860 USDT
     * contracts and 62.1% of KuCoin's 675 fund on 4h or 1h, not 8h. A 4h contract annualized as
     * 8h understates that leg ~2x (1h ~8x), and because only ONE leg is mis-scaled the spread's
     * sign — and therefore the chosen long/short legs — can invert on a paid, Merkle-anchored
     * surface.
     *
     * Optional because it is genuinely unpublished on some venues (Aster exposes only
     * nextFundingTime). ABSENT → the consumer falls back to the venue's DECLARED fixed cadence in
     * FUNDING_VENUE_META. PRESENT-BUT-INVALID (0 / NaN / negative) → that ROW self-skips rather
     * than inheriting a guess.
     */
    intervalHours?: number;
  }[];
}

/**
 * SR-ZONES-W3 R6: a candle read option only get_support_resistance_zones passes. `utcBars`: bars that open on UTC
 * multiples of their step — OKX and Bitget open 12H and 1D on Hong Kong time unless asked for their `12Hutc` / `1Dutc`
 * bars. An adapter whose bars already open on UTC ignores it; every other read omits it and is unchanged.
 */
export interface CandleReadOptions {
  utcBars?: boolean;
}

/**
 * WAKE-UP-W2: a funding read option. By default a read that fails answers with `[]` or the part it has, so a caller
 * cannot tell it from a coin with a short history. `strict`: a page that fails, and a window longer than the read may
 * take, throw an Error that names the exchange and the reason; a short or an empty history is still an answer.
 * Honoured by Binance, Bybit, OKX and Bitget. Every other adapter ignores it.
 */
export interface FundingReadOptions {
  strict?: boolean;
}

export interface ExchangeAdapter {
  // OPS-HL-SEED-LOAD-W1: optional trailing `endTime` bounds the fetch window
  // (outcome backfill needs only [signalTime, signalTime+(evalCount+buffer)·candleMs],
  // not [startTime, now]). Trailing-optional → the 16 narrower adapter impls
  // remain assignable with no signature change; only the HL adapter honors it.
  // SR-ZONES-W3 R6: optional trailing `opts` (CandleReadOptions), honoured by OKX and Bitget.
  getCandles(coin: string, interval: string, startTime: number, dex?: DexType, endTime?: number, opts?: CandleReadOptions): Promise<Candle[]>;
  getAssetContext(coin: string, dex?: DexType): Promise<AssetContext>;
  getPredictedFundings(): Promise<FundingData[]>;
  // WAKE-UP-W2: optional trailing `opts` (FundingReadOptions), honoured by Binance, Bybit, OKX and Bitget.
  getFundingHistory(coin: string, startTime: number, opts?: FundingReadOptions): Promise<{ time: number; fundingRate: number }[]>;
  getCurrentPrice(coin: string, dex?: DexType): Promise<number | null>;
  getName(): string;
  // SR-ZONES-W2: the venue's price tick for one coin's perpetual, null when unknown. Optional: only Binance
  // implements it (PRICE_FILTER.tickSize); get_sr_zones rounds served zone edges to a multiple of it.
  getPriceTick?(coin: string): Promise<number | null>;
}

// ── Exchange Types ──

export type ExchangeId = 'HL' | 'BINANCE' | 'BYBIT' | 'OKX' | 'BITGET' | 'ASTER' | 'EDGEX' | 'GATE' | 'MEXC' | 'KUCOIN' | 'PHEMEX' | 'BINGX' | 'HTX' | 'WEEX' | 'BITMART' | 'XT' | 'WHITEBIT';

// ── Venue lifecycle state machine (EXCHANGE-SHADOW-PROMOTE-W1 / C1) ──
// New exchange integrations default to 'shadow', auto-promote via daily cron
// when PFE WR ≥ 0.80 over `asset_count × 10` BUY/SELL signals (HOLDs excluded).
// 'retired' is terminal — used by Mr.1 manual_required Telegram alert path
// (day-30 second-miss). Source of truth: `venues` postgres table.
export type VenueStatus = 'shadow' | 'promoted' | 'retired';

export interface VenueRecord {
  exchange_id: string;
  status: VenueStatus;
  asset_count: number;
  min_buy_sell_sample: number;
  integrated_at: string;          // ISO 8601 (Postgres TIMESTAMPTZ serialized)
  promoted_at: string | null;
  retired_at: string | null;
  extension_count: number;        // 0, 1, or 2 (CHECK constraint on schema)
  last_eval_at: string | null;
  last_eval_pfe_wr: number | null;
  last_eval_buy_sell_count: number | null;
  // OPS-SHADOW-ALERT-HYGIENE-W1 (2026-06-01): nullable clock anchor. The
  // promotion clock derives from COALESCE(seeding_started_at, integrated_at).
  // NULL until OPS-SHADOW-PIPELINE-W1 (C3) stamps the first-signal timestamp.
  seeding_started_at: string | null;  // ISO 8601 | null (Postgres TIMESTAMPTZ)
  // OPS-VENUE-DAY30-DECISION-W1 (2026-08-03): the DECISION DEADLINE — when a
  // human decision is next due. The ONE field gating the day-30
  // `manual_required` alert. NULL = due now. Distinct from
  // `seeding_started_at`, which is the MEASUREMENT FLOOR and which an
  // extension must never touch.
  //
  // OPTIONAL by design, not an oversight: `rowToRecord` in venue-store always
  // populates it, so anything read from the DB carries a concrete
  // `string | null`. Making it REQUIRED would instead force an edit to all 22
  // `VenueRecord` object literals across 8 test files — including suites this
  // wave has no business touching. Consumers must therefore test it with
  // `!= null` (which covers `undefined`), never `!== null`.
  review_deadline_at?: string | null; // ISO 8601 | null (Postgres TIMESTAMPTZ)
  notes: string | null;
}

// ── Signal Types ──

export type SignalVerdict = 'BUY' | 'SELL' | 'HOLD';
export type EmaCrossDirection = 'BULLISH' | 'BEARISH' | 'NEUTRAL';
export type RegimeType = 'TRENDING_UP' | 'TRENDING_DOWN' | 'RANGING' | 'VOLATILE';
export type TrendStrength = 'STRONG' | 'MODERATE' | 'WEAK';
export type PriceStructure = 'HIGHER_HIGHS' | 'LOWER_LOWS' | 'MIXED';
export type CrossVenueFundingSentiment = 'BEARISH_BIAS' | 'NEUTRAL' | 'BULLISH_BIAS';

// ── v1.10.0 Output-sanitize bucket enums (re-exported from indicator-buckets.ts for centralization) ──
// Source-of-truth definitions live in src/lib/indicator-buckets.ts where the
// bucketing logic also lives. Re-exported here so consumers importing from
// './types.js' get a one-stop shop for the public response shape.
export type { TrendPersistence, FundingState, BreakoutPending } from './lib/indicator-buckets.js';

// ── _algovault Metadata ──

/**
 * Structured tier-warning surface populated by `withTierWarning()` when a
 * free-tier caller approaches the monthly quota. Added ACTIVATION-PAYWALL-W1.
 *
 * Semantics:
 *  - `level: 'soft'` fires at currentUsage / monthlyLimit >= 0.75 (default).
 *  - `level: 'hard'` fires at >= 0.90 (default). Hard ALWAYS displaces soft.
 *  - Field is OMITTED entirely when below the soft threshold, when tier is
 *    paid (starter/pro/enterprise/x402/internal), or when the caller is
 *    `is_bot_internal=true` (bot service has its own per-user quota).
 *  - At >=1.00 the request hits the `TIER_LIMIT_REACHED` structured error
 *    envelope at the checkQuota block path; this field is NOT present in
 *    that error path (the envelope itself carries the upgrade context).
 *
 * `suggested_upgrade_url` carries UTM tags so post-payment attribution flows
 * through Stripe `client_reference_id` + `metadata.utm_*` back to
 * `request_log` rows for per-channel conversion measurement.
 */
export interface TierWarning {
  level: 'soft' | 'hard';
  current_usage: number;
  monthly_limit: number;
  tier: LicenseTier;
  /** GROWTH-AGENT-SIGNIN-OAUTH-W4-R2 CH1: absent for a commerce-restricted client profile. */
  suggested_upgrade_url?: string;
  /**
   * OPS-QUOTA-BINDING-METER-AND-CONVERSION-W1 CH2 — WHICH meter triggered this warning.
   *
   * `current_usage` / `monthly_limit` keep their long-standing meaning (the MONTHLY pair) because
   * every existing consumer reads them that way. This field says which wall the `level` is
   * actually about, and `resets_at` below states that wall's own horizon. The two are not
   * interchangeable to a caller deciding whether to act: a daily wall clears at 00:00 UTC and
   * they return on their own; a monthly one does not.
   *
   * Spread-on-presence: a caller with NO daily meter gets a warning byte-identical to pre-wave.
   */
  meter?: QuotaWall;
  /** ISO instant the `meter` above rolls over. Present whenever `meter` is. */
  resets_at?: string;
  /**
   * FUNNEL-FIX-AGENT-X402-NUDGE-W1: on the HARD warning (approaching the wall), the additive
   * in-protocol x402 pay-per-call branch — a sibling to `suggested_upgrade_url` (the Stripe
   * path). Present only when `X402_NUDGE_ENABLED` is on, the level is `hard`, and a public
   * (non-HELD) x402 rail is live for the called tool; omitted otherwise.
   */
  suggested_x402?: SuggestedX402;
}

/**
 * FUNNEL-FIX-AGENT-X402-NUDGE-W1 — one in-protocol x402 pay-per-call rail an agent can
 * settle autonomously (no human signup) at the free-quota edge. Rail-agnostic: DERIVED from
 * the feature-registry `channels{}` SoT + the live rail-enable predicates; the price is the
 * one `TOOL_PRICING`/registry `basePriceUsd` SoT; the route is `/x402|/a2mcp/<the-called-tool>`.
 * Allow-listed, agent-relayable — no internal fields, never `outcome_*`.
 */
export interface X402Rail {
  /** Machine id of the rail (stable — agents may pattern-match). */
  rail: 'x402_bazaar' | 'okx_a2mcp';
  /** Human/agent-readable label, e.g. "CDP x402 Bazaar (Base/USDC)". */
  label: string;
  method: 'POST';
  /** The payable HTTP resource — POST here, get a 402, sign ERC-3009, resend with x-payment. */
  url: string;
  /** CAIP-2 chain id (Base `eip155:8453` / X Layer `eip155:196`). */
  network: string;
  /** Settlement asset ticker (USDC on Base / USDT0 on X Layer). */
  asset: 'USDC' | 'USDT0';
  /** Per-call price in USD — the one price SoT (registry `basePriceUsd`). */
  price_usd: number;
  /** x402 payment scheme (EIP-3009 exact). */
  scheme: 'exact';
}

/**
 * The additive, allow-listed `suggested_x402` sibling on the tier-limit envelope + the hard
 * `tier_warning`. Leads with the recommended rail (`primary`); other live rails in
 * `alternatives`. Present ONLY when a public (non-HELD) x402 rail is live for the called tool
 * AND `X402_NUDGE_ENABLED` is on; otherwise omitted (default-deny ⇒ envelope unchanged).
 */
export interface SuggestedX402 {
  /** The canonical tool the agent just called (whose payable route this offers). */
  tool: string;
  /** Agent-relayable one-liner (price interpolated from the SoT). */
  instructions: string;
  /** Recommended rail (Bazaar / Base-USDC preferred when >1 live). */
  primary: X402Rail;
  /** Other live rails (may be empty). */
  alternatives: X402Rail[];
}

export interface AlgoVaultMeta {
  version: string;
  tool: string;
  compatible_with: string[];
  upgrade_hint?: string;
  /**
   * The MCP `mcp-session-id` header extracted at request time, or `null` under
   * stdio transport (stdio has no per-request session). Surfaced in every tool
   * response envelope (v1.9.0, L3 activation patch) so clients can correlate
   * calls to the `agent_sessions` cohort table.
   */
  session_id?: string | null;
  /**
   * The CEX/DEX the request routed to. Added EXCHANGE-SHADOW-PROMOTE-W1 / C2
   * (2026-05-16) to close the CHANGE-DEFAULT-EXCHANGE-W1 AC3 spec drift —
   * agents need to know explicitly which venue served the call when the
   * default-routing layer auto-picks.
   */
  exchange?: ExchangeId;
  /**
   * Lifecycle status of the venue at request time. `'promoted'` for the
   * 5 production-grade venues (HL/BINANCE/BYBIT/OKX/BITGET); `'shadow'` for
   * new venues integrated under the SHADOW-PROMOTE state machine that have
   * not yet met the 80% PFE WR × asset_count×10 BUY/SELL gate. LLM agents
   * SHOULD pattern-match on `venue_status === 'shadow'` to surface
   * "experimental — not yet on public dashboard" caveats to the end-user.
   * Added EXCHANGE-SHADOW-PROMOTE-W1 / C2.
   */
  venue_status?: VenueStatus;
  /**
   * Structured tier-warning surface (ACTIVATION-PAYWALL-W1). See `TierWarning`.
   * Populated by `withTierWarning()` on free-tier callers approaching quota.
   * OMITTED entirely below the soft threshold or for paid/bot-internal tiers.
   */
  tier_warning?: TierWarning;
  /**
   * Live quota state on a SUCCESSFUL response (OPS-QUOTA-EXHAUSTION-NOTICE-W1, 2026-08-02).
   *
   * Before this wave a free caller got NO quota signal at all until 80% (`tier_warning`), so
   * a developer debugging an agent could not see the wall coming — the first and only signal
   * was total failure. This field is the advance warning: it rides every successful metered
   * response so usage is observable from call one.
   *
   * Key names match `scan_trade_calls`' long-shipped `_algovault.quota` (`used`/`total`/
   * `remaining`) rather than inventing a second vocabulary for the same fact.
   *
   * STRICTLY ADDITIVE — it does NOT alter the cutoff and does not weaken it. OMITTED for
   * unmetered tiers (`x402`/`internal`, whose quota is Infinity and has no JSON form) and for
   * bot-internal traffic. Absent the field, every existing consumer behaves identically.
   */
  quota?: QuotaState;
  /**
   * How the caller's credential resolved (AUTH-THREE-STATE-W1 CH2, 2026-08-18).
   *
   * THE WORKAROUND THIS RETIRES. A well-formed but non-existent key was served the free tier with
   * HTTP 200 and no signal of any kind, so the only honest advice we could give a paying customer
   * whose key had silently stopped working was "read `_algovault.quota.total`, and if it says 200
   * your key did not work". That is a defect wearing a workaround: it infers auth state from a
   * QUOTA number, which happens to correlate today and would stop correlating the moment the free
   * allowance changed. This field states the fact directly.
   *
   * Emitted on SERVED responses only (`ABSENT`, `MALFORMED`, `RESOLVED`) — a refused call returns
   * a JSON-RPC error and has no envelope at all. STRICTLY ADDITIVE: absent the field, every
   * existing consumer behaves identically.
   */
  auth?: AuthState;
}

/**
 * The self-describing auth block (AUTH-THREE-STATE-W1 CH2).
 *
 * Deliberately three members and no more. It answers "did my key work, and if not, why" and
 * nothing else — no key material, no customer id, no upstream detail. `outcome` is the SAME
 * vocabulary the resolver decided with (single derivation), so an agent can branch on it
 * programmatically instead of pattern-matching prose.
 */
export interface AuthState {
  /**
   * Normally one of the three SERVED outcomes — a refused call returns a JSON-RPC error and never
   * reaches an envelope. The two refusing outcomes are in the union anyway, and deliberately: with
   * `AUTH_STRICT_UNKNOWN=0` an `UNKNOWN` key IS served, and the honest thing for that response to
   * say is `UNKNOWN`. Narrowing the type would force the field to be omitted in exactly the
   * configuration where a customer most needs it, which is the silence this field exists to end.
   */
  outcome: 'ABSENT' | 'MALFORMED' | 'UNKNOWN' | 'INDETERMINATE' | 'RESOLVED' | 'TOKEN_INVALID';
  /**
   * Whether the caller presented a credential at all. This is the member that makes MALFORMED
   * actionable: `presented: true` with `tier: 'free'` says "you sent something, and it is not a key
   * we issued" — which for an unexpanded `${env:AV_API_KEY}` is the whole diagnosis.
   */
  presented: boolean;
  /** The tier actually served, so the caller can compare it against the one they are paying for. */
  tier: LicenseTier;
}

/**
 * Live quota state for the `_algovault` envelope (OPS-QUOTA-EXHAUSTION-NOTICE-W1).
 * `resets_at` is the ISO instant the meter rolls over — the ROLLING 30-day window anchored on
 * the caller's first call, not a calendar month.
 */
export interface QuotaState {
  used: number;
  total: number;
  remaining: number;
  resets_at: string;
  /**
   * OPS-QUOTA-BINDING-METER-AND-CONVERSION-W1 CH2 — the SECOND meter, and which of the two binds.
   *
   * The four fields above are the MONTHLY pair and are unchanged, byte-for-byte, for every caller.
   * These two are spread-on-presence, so a caller with no daily meter sees the pre-wave shape
   * exactly. Before this wave a 100/day caller read `remaining: 100` on the very envelope that
   * refused them, because the block described the meter that was NOT about to refuse.
   *
   * `binding` names the meter closest to refusing (`bindingMeter()` — the one derivation).
   */
  daily?: {
    used: number;
    total: number;
    remaining: number;
    /** Next 00:00 UTC — a fact every caller can be told in advance, unlike the rolling monthly anchor. */
    resets_at: string;
  };
  binding?: QuotaWall;
}

// ── OPS-QUOTA-BINDING-METER-AND-CONVERSION-W1 CH1: the binding meter ──

/**
 * One meter's live reading. `resetAtMs` is the instant THIS meter rolls over — a rolling 30-day
 * anchor for the monthly meter, the next 00:00 UTC for the daily one. They are not interchangeable
 * and are deliberately carried per-meter rather than once per caller.
 */
export interface MeterReading {
  used: number;
  limit: number;
  resetAtMs: number;
}

/**
 * Which meter is closest to refusing, and how close — the ONE derivation every activation surface
 * projects from (`bindingMeter()` in `lib/binding-meter.ts`).
 *
 * The free tier refuses on a rolling MONTHLY budget and a UTC-day DAILY pacing cap INDEPENDENTLY,
 * so "how much is left" has no single answer until you say which wall you mean. Before this wave
 * every pre-refusal surface assumed monthly, and a 100/day caller was told `remaining: 100` on the
 * same envelope that refused them.
 *
 * `monthly` / `daily` carry the underlying pairs alongside the binding one, so no consumer has to
 * re-derive the split and none can silently drop a meter. A meter that is not honestly metered
 * (non-finite or non-positive limit — an unmetered `x402`/`internal` tier) is `null` here, never 0.
 */
export interface BindingMeterState {
  /** The meter with the higher `used/limit`. Ties resolve to `monthly` — it does not clear at 00:00 UTC. */
  binding: QuotaWall;
  /** `used / limit` of the binding meter. May exceed 1 when a caller is over its wall. */
  ratio: number;
  used: number;
  limit: number;
  remaining: number;
  resetAtMs: number;
  monthly: MeterReading | null;
  daily: MeterReading | null;
}

// ── Cross-asset grid (v1.9.0 L2/L4 activation patch) ──

/**
 * A single cell in the pre-computed cross-asset / cross-timeframe signal grid,
 * exposed via `src/lib/cross-asset-grid.ts`. Used by `get_trade_signal` to
 * surface `closest_tradeable` (HOLD rescue, L2) and `try_next` (next-calls
 * hints, L4) as strictly-optional exploration surfaces — NOT recommendations.
 */
export interface GridCell {
  coin: CoinName;
  timeframe: string;
  signal: SignalVerdict;
  confidence: number;
  exchange: ExchangeId;
  regime: RegimeType;
}

/**
 * Trimmed cross-asset leaderboard cell.
 *
 * v1.10.0: introduced as `{coin, timeframe, confidence}` — strips
 * `signal` / `exchange` / `regime` so agents reading `also_see` had to issue
 * a fresh `get_trade_call` to act on the lead.
 *
 * v1.10.8 (BOT-ALERT-IMAGE-W1, 2026-05-08): re-added `exchange` to support
 * the bot's "See Also" surface, where end users want suggestions on the
 * SAME exchange they're already trading on (otherwise the suggestion is
 * unactionable for their account). Direction (`signal` BUY/SELL) is still
 * stripped — that's the actionability seam that drives the second
 * `get_trade_call`.
 */
export interface LeaderboardCell {
  coin: string;
  timeframe: string;
  confidence: number;
  exchange: ExchangeId;
}

export interface TradeCallResult {
  /** v1.10.0 trade-call verdict (BUY/SELL/HOLD). Replaces legacy `signal` field. */
  call: SignalVerdict;
  confidence: number;
  price: number;
  indicators: {
    /** Funding rate (per-period rate, not annualized). */
    funding_rate: number;
    /** 24-hour rolling average funding rate. */
    funding_24h_avg: number;
    /** v1.10.0 bucket: |funding-Z| → NORMAL / ELEVATED / EXTREME. */
    funding_state: import('./lib/indicator-buckets.js').FundingState;
    /**
     * REAL open-interest % change over `oi_change_window` (SCAN-RANKBY-W3:
     * computeOiDelta over the oi_snapshots store — NOT the old priceChange proxy).
     * OMITTED while the store is warming (< 2 snapshots spanning the window).
     */
    oi_change_pct?: number;
    /** The oi_change_pct window label, e.g. "24h". Present iff oi_change_pct is. */
    oi_change_window?: string;
    /** 24-hour spot volume in quote currency. */
    volume_24h: number;
    /** v1.10.0 bucket: Hurst exponent → LOW / MEDIUM / HIGH. */
    trend_persistence: import('./lib/indicator-buckets.js').TrendPersistence;
    /** v1.10.0 bucket: BB/Keltner squeeze → INACTIVE / IMMINENT (replaces boolean squeeze_active). */
    breakout_pending: import('./lib/indicator-buckets.js').BreakoutPending;
    /**
     * TRADIFI-SIGNAL-HARDENING-W1: underlying-market session state for the
     * coin's asset class (ALWAYS_OPEN for crypto). Lets agents discount regime
     * reads taken while the underlying cash market is closed.
     */
    underlying_session: import('./lib/market-sessions.js').UnderlyingSessionState;
    /**
     * TRADIFI-SIGNAL-HARDENING-W1: TradFi funding interpretation note. OMITTED
     * for CRYPTO / UNKNOWN (no annotation). Present for the equity classes
     * (EQUITY, KR/HK/CN/INTL_EQUITY), COMMODITY and PREMARKET.
     */
    funding_note?: string;
  };
  regime: RegimeType;
  reasoning: string;
  timestamp: number;
  coin: CoinName;
  timeframe: string;
  /**
   * HOLD rescue (v1.9.0 L2; trimmed shape v1.10.0). On a HOLD verdict, the
   * single highest-confidence non-HOLD cell from the cross-asset grid,
   * excluding the requested (coin, timeframe). v1.10.0 SHAPE CHANGE: trimmed
   * from GridCell → LeaderboardCell (`{coin, timeframe, confidence}` only;
   * direction requires another get_trade_call invocation). Omitted entirely
   * when the grid has no non-HOLD cell or when the current verdict is BUY/SELL.
   */
  closest_tradeable?: LeaderboardCell;
  /**
   * Cross-asset high-confidence leads (v1.10.0). Top-3 highest-confidence
   * non-HOLD cells from the cross-asset grid, trimmed to
   * `{coin, timeframe, confidence}` only. The trimmed shape is intentional:
   * agents reading `also_see` see "go look here" pointers; the direction
   * (BUY/SELL) requires another `get_trade_call` invocation. This drives
   * call volume per moat #3 (data flywheel).
   */
  also_see?: LeaderboardCell[];
  _algovault: AlgoVaultMeta;
  /**
   * P0 VERDICT-WITH-RECEIPTS-W1: inline-proof block — verdict + live conviction +
   * top factors + LIVE track record + verify link + disclaimer. Additive sibling
   * of `_algovault`; projected once via `formatReceipts()` (single-derivation).
   * OMITTED on internal grid-refresh results (those are trimmed to leaderboard
   * cells). The human-readable projection rides the tool TEXT output, not here.
   */
  _receipts?: Receipts;
}

/**
 * @deprecated since v1.10.0 — use `TradeCallResult`. Re-exported as a type
 * alias so existing imports (`import type { TradeSignalResult }`) continue to
 * resolve. Will be removed in v1.11.0 alongside the legacy `signal` / `try_next`
 * fields. The shape is identical.
 */
export type TradeSignalResult = TradeCallResult;

export interface FundingConviction {
  score: number;               // 0-100 composite
  label: 'LOW' | 'MEDIUM' | 'HIGH';
  direction_consistency: number; // % of last 24h with same sign
  magnitude_stability: number;   // inverse of coefficient of variation
  spread_persistence: number;    // % of last 24h where spread > threshold
  sample_hours: number;
}

export interface FundingUrgency {
  score: number;               // 0-100 exponential decay
  label: 'LOW' | 'MEDIUM' | 'HIGH';
  nextCollectionMin: number;   // minutes to nearest funding settlement
  effectiveVenue: string;      // which venue settles first
}

export interface FundingArbOpportunity {
  coin: CoinName;
  rates: Record<string, number>;
  bestArb: {
    longVenue: string;
    shortVenue: string;
    spreadBps: number;
    annualizedPct: number;
    direction: string;
    urgency: FundingUrgency;
    rankScore: number;         // composite: spread + urgency + conviction
  };
  conviction: FundingConviction;
  nextFundingTimes: Record<string, number>;
}

export interface FundingArbResult {
  opportunities: FundingArbOpportunity[];
  scannedPairs: number;
  timestamp: number;
  _algovault: AlgoVaultMeta;
}

export type AdxSlopeCategory = 'RISING' | 'FLAT' | 'FALLING';

export interface MarketRegimeResult {
  regime: RegimeType;
  confidence: number;
  metrics: {
    adx: number | null;
    adx_interpretation: string;
    adx_slope: number | null;
    adx_slope_interpretation: string;
    volatility_ratio: number;
    volatility_interpretation: string;
    price_structure: PriceStructure;
    pivot_quality: number;       // avg significance score of volume-weighted pivots (0-1)
    trend_strength: TrendStrength;
    cross_venue_funding_sentiment: CrossVenueFundingSentiment;
    funding_divergence_note: string;
    /**
     * TRADIFI-SIGNAL-HARDENING-W1: underlying-market session state for the
     * coin's asset class (ALWAYS_OPEN for crypto).
     */
    underlying_session: import('./lib/market-sessions.js').UnderlyingSessionState;
    /**
     * TRADIFI-SIGNAL-HARDENING-W1: session context. OMITTED for ALWAYS_OPEN /
     * OPEN_REGULAR / UNKNOWN; present when the underlying is in extended hours,
     * closed (weekend/holiday), or pre-IPO.
     */
    session_note?: string;
    /**
     * OPS-TRADFI-XVENUE-FUNDING-W1: per-venue funding map (venue → raw rate,
     * settlement interval, and 8h-equivalent). Populated for TradFi (5-venue
     * aggregation) and crypto (HL predicted-fundings) paths; OMITTED for
     * PREMARKET (fixed pre-IPO funding) and when no venue data is available.
     */
    funding_by_venue?: Record<string, { rate: number; interval_min: number; rate_8h_equiv: number }>;
  };
  suggestion: string;
  timestamp: number;
  coin: CoinName;
  timeframe: string;
  _algovault: AlgoVaultMeta;
}

// ── Performance Types ──

export interface SignalRecord {
  id?: number;
  coin: string;
  signal: SignalVerdict;
  confidence: number;
  timeframe: string;
  price_at_signal: number;
  // Legacy per-horizon columns (kept for backward compat, no longer written)
  price_after_15m: number | null;
  price_after_1h: number | null;
  price_after_4h: number | null;
  price_after_24h: number | null;
  return_pct_15m: number | null;
  return_pct_1h: number | null;
  return_pct_4h: number | null;
  return_pct_24h: number | null;
  // v1.3: unified outcome — evaluated at signal's own timeframe only
  outcome_price: number | null;
  outcome_return_pct: number | null;
  // v1.4: Peak Favorable / Maximum Adverse Excursion
  pfe_return_pct: number | null;
  mae_return_pct: number | null;
  pfe_price: number | null;
  mae_price: number | null;
  pfe_candles: number | null;
  // v1.4.1: 1-candle confirmation return
  return_1candle: number | null;
  created_at: number;
  // v1.6: exchange source for multi-venue backfill
  exchange?: string;
}

/** A row of the asset list. */
export interface AssetRow {
  count: number;
  tier: number;
  pfeWinRate: number | null;
  /** The names its calls were recorded under, most calls first. Absent when that is only the row's own. */
  coins?: string[];
}

export interface PerformanceStats {
  /** v1.10.0 canonical key. Was `totalSignals` pre-1.10. */
  totalCalls: number;
  period: { from: string; to: string };
  overall: {
    /** v1.10.0 canonical key. Was `overall.totalSignals` pre-1.10. */
    totalCalls: number;
    /** Win-rate-ELIGIBLE non-HOLD calls (`isPfeEligible`); the published denominator. */
    totalEvaluated: number;
    pfeWinRate: number | null;
    /**
     * Non-HOLD calls the evaluator has written a result for (`isEvaluatedRow`), eligible or not. INTERNAL: the public
     * formatter's allow-list never names it. REQUIRED so every producer must fill it (OPS-DIGEST-EVAL-COVERAGE-W1).
     */
    totalWithResult: number;
  };
  /** v1.10.0 canonical breakdown by trade-call type (BUY/SELL/HOLD). Was `bySignalType` pre-1.10. */
  byCallType: Record<string, { count: number; evaluated: number; pfeWinRate: number | null }>;
  byTimeframe: Record<string, { count: number; evaluated: number; pfeWinRate: number | null }>;
  byAsset: Record<string, AssetRow>;
  /** Per-exchange aggregates for dashboard filtering without client-side recomputation. */
  byExchange: Record<string, {
    exchange: string;
    count: number;
    evaluated: number;
    pfeWinRate: number | null;
    byTimeframe: Record<string, { count: number; evaluated: number; pfeWinRate: number | null }>;
    byTier: Record<string, { count: number; evaluated: number; pfeWinRate: number | null }>;
    byCallType: Record<string, { count: number; evaluated: number; pfeWinRate: number | null }>;
    byAsset: Record<string, AssetRow>;
  }>;
  byTier: Record<string, {
    tier: number;
    name: string;
    label: string;
    color: string;
    count: number;
    evaluated: number;
    pfeWinRate: number | null;
    assets: string[];
  }>;
  /** The asset lists again with one row per asset, under its usual name. Only while names are on. The lists above go by
   *  recorded name, for the code that looks recorded names up. */
  joined?: {
    byAsset: Record<string, AssetRow>;
    /** Per exchange. */
    byExchange: Record<string, Record<string, AssetRow>>;
    /** The assets of each tier. */
    byTier: Record<string, string[]>;
  };
  /**
   * PERFORMANCE-PUBLIC-SANITIZE-W1 (2026-05-15): public-shape contract per
   * `audits/performance-public-shape-snapshot-2026-05-14.json`. `.call`
   * (BUY/SELL/HOLD direction) and `.confidence` (0-100 score) DROPPED — they
   * are the paywalled MCP value. Sanitization happens at the data layer via
   * `formatPublicRecentSignal()` in src/lib/performance-db.ts; this interface
   * pins the output shape so consumers cannot rely on the legacy leakage.
   * For verifying a specific signal's direction + confidence, use the paid
   * /api/verify-signal endpoint (requires API key).
   */
  recentSignals: Array<{
    id: number;
    coin: string;
    /** The usual name of the contract it was recorded on, while names are on. */
    name?: CoinName;
    timeframe: string;
    tier: number;
    created_at: number;
    exchange: string;
  }>;
  methodology: Record<string, unknown>;
}

// ── License Types ──

// 'internal' added 2026-05-08 (BOT-W1 / D1-C). Used by the AlgoVault Telegram
// bot (algovault-bot) for server-internal calls — bypasses quota counters via
// the X-AlgoVault-Internal-Key header (gated on BOT_INTERNAL_BYPASS_ENABLED).
// Bot-side enforces user-level quota in its own SQLite; signal-MCP only sees
// the bypass and tags request_log.is_bot_internal so attribution is preserved.
export type LicenseTier = 'free' | 'starter' | 'pro' | 'enterprise' | 'x402' | 'internal';

export interface LicenseInfo {
  tier: LicenseTier;
  key: string | null;
  /**
   * OPS-ZERO-VS-UNKNOWN-W1 (ADDITIVE, optional — every existing construction stays valid).
   * True when the tier could NOT be determined (e.g. Stripe unreachable), as opposed to being
   * determined as free. Previously the two were the same value, so a transient upstream fault
   * silently demoted a paying customer into the anonymous free bucket and then refused them.
   * A consumer MUST NOT treat this as a tier decision; it means "ask again".
   */
  indeterminate?: true;
  /**
   * OPS-QUOTA-CLAIM-ALIAS-W1 CH1 (ADDITIVE, optional — every existing construction stays valid).
   * The `free:<ip_hash>` quota bucket this key ADOPTS. Set only on a claimed ephemeral key, and
   * only on the ASYNC resolution path; absent means "meter by `key`", which is the pre-wave
   * behaviour every existing free and paid key keeps byte-for-byte.
   *
   * It exists so `deriveTrackerKey` can stay LOOKUP-FREE. That function is synchronous and runs on
   * every metered call; making it consult the key store would put a cache miss on the hot path,
   * and a miss there would silently fall back to metering by `key` — a fresh allowance, which is
   * the exact hole this wave closes.
   */
  bucketKey?: string;
  /**
   * AUTH-THREE-STATE-W1 CH1 (ADDITIVE, optional — every existing construction stays valid).
   *
   * WHICH of the five credential realities produced this license. Before this wave, "no credential
   * presented", "an unknown free key", "a key Stripe says does not exist" and "a key we could not
   * ask about" were ALL `{tier:'free', key:null}` — one object for four facts, so no consumer could
   * tell them apart and none tried. `indeterminate` above was a partial, single-bit attempt at the
   * same distinction that nothing ever read; it is retained BESIDE this field rather than replaced,
   * because it is what `recordIndeterminate` and the OPS-ZERO-VS-UNKNOWN-W1 key-identity policy are
   * written against.
   *
   * Optional at the TYPE level only. Every path through `resolveLicense` stamps it; the optionality
   * exists so hand-constructed fixtures and any future rail still compile. Consumers MUST project
   * via `credentialOutcomeOf()` rather than reading this directly, so an unstamped license degrades
   * to a SERVING outcome and can never cause a refusal.
   *
   * The union is re-declared here rather than imported so `types.ts` stays free of any dependency
   * on `lib/`; `credential-outcome.ts` owns the canonical `CredentialOutcome`, and
   * `tests/credential-outcome.test.ts` pins the two to the same member set so they cannot drift.
   */
  outcome?: 'ABSENT' | 'MALFORMED' | 'UNKNOWN' | 'INDETERMINATE' | 'RESOLVED' | 'TOKEN_INVALID';
  /**
   * AUTH-THREE-STATE-W1 CH1 (ADDITIVE, optional). True only on `INDETERMINATE` — a retry can
   * succeed because the answer was never determined, as opposed to `UNKNOWN`, which is settled and
   * where retrying is pure waste.
   *
   * A PROJECTION of `outcome`, never an independent fact: `isRetryable(outcome)` is the single
   * derivation, and `tests/credential-outcome.test.ts` pins `retryable === isRetryable(outcome)`
   * across every outcome so the two cannot drift into contradiction.
   */
  retryable?: boolean;
  /**
   * GROWTH-AGENT-SIGNIN-STEPUP-W1-V2 R2.3 (ADDITIVE, optional — every existing construction stays
   * valid). The caller has NO email-bound identity: no credential (ABSENT), a credential that cannot
   * be one we issued (MALFORMED), or an `av_free_` key whose row has `email IS NULL` (ephemeral).
   * Such a caller meters against the ANONYMOUS allowance (`plans.ts` `effectiveKeylessMonthlyCalls`);
   * everyone else keeps their tier's allowance. The counter does not move — only the allowance
   * follows the caller (R-2).
   *
   * Stamped ONLY on the async resolution path, from the free-key row it already read (no second
   * lookup). The sync/stdio path never stamps it: a local `npx` operator keeps the tier allowance.
   * Spread-on-presence: absent means "not anonymous", and every non-anonymous license is
   * byte-identical to before.
   */
  anonymous?: true;
}

// ── x402 Types ──

export interface X402ToolPricing {
  // FEATURE-REGISTRY-SOT-W1 CH3: canonical key (additive). `get_trade_call` and its back-compat
  // alias `get_trade_signal` are the SAME feature; both price-resolve to $0.02 via the registry.
  get_trade_call: number;
  get_trade_signal: number;
  scan_funding_arb: number;
  get_market_regime: number;
}
