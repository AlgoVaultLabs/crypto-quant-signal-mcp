/**
 * TradFi funding interpretation (TRADIFI-SIGNAL-HARDENING-W1, R4).
 *
 * Pure mapping from an underlying AssetClass to the funding annotation our
 * tools surface. The numeric funding rate is correct already; what was missing
 * is INTERPRETATION:
 *  - PREMARKET (pre-IPO) funding is administratively FIXED (+0.005%/8h on
 *    Binance) until the IPO transition — it is NOT a market-sentiment signal,
 *    so we override `funding_state` to a dedicated FIXED_PREIPO bucket.
 *  - Every other TradFi family's perp funding has a 0% interest component
 *    (vs crypto's 0.01%/day) and is structurally near-zero; small absolute
 *    values are normal and should not be read as crowd pressure.
 *  - CRYPTO / UNKNOWN: no annotation (existing crypto thresholds untouched).
 * Both are read from the taxonomy's family + funding traits (OPS-ASSET-CLASS-TOTALITY-W1).
 */
import type { AssetClass } from './market-sessions-constants.js';
import { FUNDING_NOTE_PREIPO, FUNDING_NOTE_TRADFI, assetClassTraits } from './market-sessions-constants.js';
import type { FundingState } from './indicator-buckets.js';
import type { ExchangeId, CrossVenueFundingSentiment } from '../types.js';
import { getAdapter } from './exchange-adapter.js';
import { getAssetClass } from './asset-class-detection.js';
import { readListing } from './venue-listing.js';
import type { Asset, Contract } from './coin-name-edge.js';
import { toBinanceSymbol } from './adapters/binance.js';
import { toBybitSymbol } from './adapters/bybit.js';
import { toBitgetSymbol } from './adapters/bitget.js';
import { readHlMarketListing } from './adapters/hyperliquid.js';

export interface FundingAnnotation {
  /** When set, REPLACES the z-score-bucketed funding_state (PREMARKET → FIXED_PREIPO). */
  fundingStateOverride: FundingState | null;
  /** One-liner appended to `indicators.funding_note`; null = omit the field. */
  fundingNote: string | null;
}

/**
 * Resolve the funding annotation for an asset class. `'UNKNOWN'` (resolver
 * could not classify) is treated like CRYPTO: no annotation.
 */
export function tradfiFundingAnnotation(assetClass: AssetClass | 'UNKNOWN'): FundingAnnotation {
  const traits = assetClassTraits(assetClass);
  if (!traits || traits.family === 'CRYPTO') return { fundingStateOverride: null, fundingNote: null };
  if (traits.funding === 'FIXED_PREIPO') return { fundingStateOverride: 'FIXED_PREIPO', fundingNote: FUNDING_NOTE_PREIPO };
  return { fundingStateOverride: null, fundingNote: FUNDING_NOTE_TRADFI };
}

// ════════════════════════════════════════════════════════════════════════════
// Cross-venue TradFi funding aggregation (OPS-TRADFI-XVENUE-FUNDING-W1, R2)
// ════════════════════════════════════════════════════════════════════════════

/**
 * Date the funding-fetch behavior + the calibrated band were last probed live.
 * Which exchanges are asked is read from their own lists, so it has no date.
 */
export const TRADFI_FUNDING_PROBED_AT = '2026-06-04';

/**
 * Divergence-significance band (8h-equivalent funding spread) above which the
 * cross-venue rates are considered to disagree directionally. MEASURED: p90 of
 * the 30d cross-venue spread distribution over 10 liquid TradFi symbols × 4 CEX
 * venues (902 samples) — see `audits/OPS-TRADFI-XVENUE-FUNDING-W1-funding-matrix.md`.
 * // TODO: revisit by 2026-09-01 (re-pull once more venues accrue >=30d + HL xyz history wired)
 * // SEC-26 (OPS-AUDIT-REMEDIATION-LOW-W1, 2026-08-02): re-dated after 45d overdue. The band still
 * // rests on the original 902-sample study; the re-pull is blocked on venue history that has not
 * // accrued. Owner: OPS-TRADFI-BAND-REPULL-W{NEXT}; registered in the revisit ledger.
 */
export const TRADFI_DIVERGENCE_BAND_8H = 0.001; // 10 bps / 8h

/** The 5 promoted venues — v1 aggregates these only (shadow venues out of scope). */
const PROMOTED_VENUES: ReadonlyArray<ExchangeId> = ['HL', 'BINANCE', 'BYBIT', 'OKX', 'BITGET'];

/**
 * Per-venue funding settlement interval (minutes). HL pays hourly (1/8 of the
 * computed 8h rate); the 4 CEX settle every 8h for TradFi perps (live-verified
 * 2026-06-04). Bybit is per-symbol via instruments-info but is 480 for every
 * probed TradFi symbol today (documented caveat — read live in a future refinement).
 */
const VENUE_INTERVAL_MINUTES: Record<string, number> = {
  HL: 60, BINANCE: 480, BYBIT: 480, OKX: 480, BITGET: 480,
};

export interface VenueFunding {
  venue: ExchangeId;
  /** Venue-native symbol the rate was read for (e.g. TSLAUSDT / TSLA-USDT-SWAP / xyz:TSLA). */
  venueSymbol: string;
  /** Raw per-period funding rate as returned by the venue. */
  rate: number;
  /** Settlement interval in minutes (HL 60, CEX 480). */
  intervalMinutes: number;
  /** Rate normalized to an 8-hour-equivalent so venues are directly comparable. */
  rate8hEquiv: number;
  /** Unix ms when fetched. */
  fetchedAt: number;
}

/** Normalize a per-period funding rate to its 8h-equivalent (HL 60→×8, CEX 480→×1). */
export function normalizeTo8h(rate: number, intervalMinutes: number): number {
  if (!Number.isFinite(rate) || !Number.isFinite(intervalMinutes) || intervalMinutes <= 0) return 0;
  return rate * (480 / intervalMinutes);
}

/**
 * Price fingerprint (the semantic-fingerprint LAW, runtime guard): is `price`
 * within `factor`× of the cross-venue `median`? Rejects SPX6900-class symbol
 * misidentification (a venue silently listing a different asset under the same
 * canonical name). Pure + exported for unit testing.
 */
export function priceFingerprintPass(price: number, median: number, factor = 2): boolean {
  if (!(price > 0) || !(median > 0)) return false;
  return price <= factor * median && price >= median / factor;
}

/** Venue-native symbol for a coin no contract is known of (audit/debug label). */
function venueNativeSymbol(coin: string, venue: ExchangeId): string {
  switch (venue) {
    case 'BINANCE': return toBinanceSymbol(coin);
    case 'BYBIT':   return toBybitSymbol(coin);
    case 'BITGET':  return toBitgetSymbol(coin);
    case 'OKX':     return `${coin}-USDT-SWAP`;
    case 'HL':      return readHlMarketListing()?.markets.get(coin)?.market ?? coin;
    default:        return coin;
  }
}

// ── Module-level TTL cache (cache-seam trio per CLAUDE.md singleton rule) ──
const FUNDING_CACHE_TTL_MS = 10 * 60 * 1000; // 10 min
interface FundingCacheEntry { data: VenueFunding[]; fetchedAt: number; }
const fundingByVenueCache = new Map<string, FundingCacheEntry>();

/**
 * Fetch the per-venue funding rates for a TradFi coin across the 5 promoted
 * venues, asking each one that trades it now or whose list can't be relied on
 * (missing or old), except where a token has that name; the price check guards
 * the rest. Reuses each adapter's existing `getAssetContext`
 * integration (HL resolves its own market) — the generator-level reuse, so new venues /
 * listings inherit for free. Per-venue FAIL-SOFT (a venue error → that venue is
 * omitted, debug-logged); NEVER throws. 10-min TTL cached per coin; fan-out is
 * parallel so wall-clock ≈ the slowest venue, not the sum.
 *
 * With `asset` (OPS-COIN-NAMES-W3) each venue is asked by the key of the asset's contract there, one without such a
 * contract isn't asked, prices are compared per unit, and the cache goes by those contracts, so whichever name or venue
 * a caller came by shares one fetch. Without it, every venue is asked by `coin`.
 */
export async function fetchTradFiFundingByVenue(coin: string, asset?: Pick<Asset, 'on'>): Promise<VenueFunding[]> {
  const typed = coin.toUpperCase();
  const contracts = PROMOTED_VENUES.flatMap((venue): Array<Pick<Contract, 'exchange' | 'key' | 'symbol' | 'unit'>> => {
    if (!asset) return [{ exchange: venue, key: typed, symbol: null, unit: 1 }];
    const contract = asset.on(venue);
    return contract?.named ? [contract] : [];
  });
  const cacheKey = asset ? contracts.map(({ exchange, key }) => `${exchange}|${key}`).join(' ') : typed;
  const cached = fundingByVenueCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < FUNDING_CACHE_TTL_MS) {
    return cached.data;
  }

  const asked = contracts.filter(({ exchange, key }) => {
    if (getAssetClass(key, exchange) === 'CRYPTO') return false;
    const { state } = readListing(key, exchange);
    return state === 'trading' || state === 'unknown';
  });
  const settled = await Promise.all(
    asked.map(async ({ exchange: venue, key, symbol, unit }): Promise<(VenueFunding & { price: number }) | null> => {
      try {
        const ctx = await getAdapter(venue).getAssetContext(key);
        const rate = Number.isFinite(ctx.funding) ? ctx.funding : 0;
        const intervalMinutes = VENUE_INTERVAL_MINUTES[venue] ?? 480;
        return {
          venue,
          venueSymbol: symbol ?? venueNativeSymbol(key, venue),
          rate,
          intervalMinutes,
          rate8hEquiv: normalizeTo8h(rate, intervalMinutes),
          fetchedAt: Date.now(),
          price: (Number.isFinite(ctx.markPx) ? ctx.markPx : (Number.isFinite(ctx.oraclePx) ? ctx.oraclePx : 0)) / unit,
        };
      } catch (e) {
        console.debug(`[tradfi-funding] ${venue} ${key} funding fetch failed (omitted):`, e instanceof Error ? e.message : e);
        return null;
      }
    }),
  );

  const present = settled.filter((x): x is VenueFunding & { price: number } => x !== null);
  // Runtime price-fingerprint guard (SPX6900 LAW): drop any venue whose price is
  // off-magnitude vs the cross-venue median → future symbol-misID protection.
  // (OPS-BITGET-TICKER-SYMBOL-FILTER-W1, 2026-06-04: the Bitget price exemption
  // was REMOVED — its adapter now reads the singular /ticker endpoint and serves
  // the correct per-symbol price, so Bitget rejoins the fingerprint like every
  // other venue.)
  const refPrices = present.filter(p => p.price > 0).map(p => p.price).sort((a, b) => a - b);
  const median = refPrices.length ? refPrices[Math.floor(refPrices.length / 2)] : null;
  const kept = present.filter((p) => {
    if (median === null || !(p.price > 0)) return true; // no reference price → cannot fingerprint → keep
    if (priceFingerprintPass(p.price, median)) return true;
    console.debug(`[tradfi-funding] ${p.venue} ${p.venueSymbol} price ${p.price} failed fingerprint vs median ${median} — dropped`);
    return false;
  });

  const data: VenueFunding[] = kept.map(({ price: _price, ...vf }) => vf);
  fundingByVenueCache.set(cacheKey, { data, fetchedAt: Date.now() });
  return data;
}

/** Test-only: clear the funding-by-venue cache (full reset). Never call in production. */
export function _clearTradFiFundingCache(): void {
  fundingByVenueCache.clear();
}

/** Test-only read-only inspector: cached coin keys + their entry sizes. */
export function _getTradFiFundingCacheState(): { size: number; coins: string[] } {
  return { size: fundingByVenueCache.size, coins: [...fundingByVenueCache.keys()] };
}

/**
 * Cross-venue funding sentiment for TradFi symbols (pure). Maps the 8h-normalized
 * per-venue rates onto the EXISTING 3-value enum using the R1-calibrated band.
 * Quorum: <2 venues → "Insufficient cross-venue data" verbatim.
 */
export function computeTradFiFundingSentiment(
  coin: string,
  venueFunding: VenueFunding[],
  weekendClosed: boolean,
): { sentiment: CrossVenueFundingSentiment; divergenceNote: string } {
  if (venueFunding.length < 2) {
    return { sentiment: 'NEUTRAL', divergenceNote: 'Insufficient cross-venue data' };
  }
  const rates = venueFunding.map(v => v.rate8hEquiv);
  const mean = rates.reduce((a, b) => a + b, 0) / rates.length;
  const spread = Math.max(...rates) - Math.min(...rates);
  const divergent = spread > TRADFI_DIVERGENCE_BAND_8H;

  let sentiment: CrossVenueFundingSentiment = 'NEUTRAL';
  if (divergent && mean > 0) sentiment = 'BULLISH_BIAS';      // net longs paying across venues
  else if (divergent && mean < 0) sentiment = 'BEARISH_BIAS'; // net shorts paying across venues

  const pct = (r: number) => `${r > 0 ? '+' : ''}${(r * 100).toFixed(4)}%`;
  const perVenue = venueFunding.map(v => `${v.venue} ${pct(v.rate8hEquiv)}`).join(' / ');
  const verdict = divergent
    ? `divergent (spread ${(spread * 100).toFixed(4)}% > ${(TRADFI_DIVERGENCE_BAND_8H * 100).toFixed(4)}% band) → net ${mean >= 0 ? 'positive' : 'negative'} funding`
    : 'divergence within normal band';
  const weekendSuffix = weekendClosed ? ' (weekend funding premium is structural on frozen-index venues)' : '';
  return { sentiment, divergenceNote: `${coin} 8h-funding: ${perVenue} — ${verdict}${weekendSuffix}` };
}

/** Build the additive `funding_by_venue` map from per-venue TradFi funding (R4). */
export function buildFundingByVenue(
  venueFunding: VenueFunding[],
): Record<string, { rate: number; interval_min: number; rate_8h_equiv: number }> | undefined {
  if (venueFunding.length === 0) return undefined;
  const out: Record<string, { rate: number; interval_min: number; rate_8h_equiv: number }> = {};
  for (const v of venueFunding) {
    out[v.venue] = { rate: v.rate, interval_min: v.intervalMinutes, rate_8h_equiv: v.rate8hEquiv };
  }
  return out;
}
