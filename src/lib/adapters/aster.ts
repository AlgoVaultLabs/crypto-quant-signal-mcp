/**
 * Aster adapter — implements ExchangeAdapter for Aster DEX USDT-M perpetuals.
 *
 * Aster (`fapi.asterdex.com`) is a BNB-Chain-based perp DEX whose REST API is
 * a near-verbatim Binance Futures API clone (same paths, same response shapes,
 * same query-param conventions). 410 listed perps as of PILOT-ADAPTERS-W1
 * Plan-Mode probe (2026-05-16). Status: shadow.
 *
 * Differences from Binance adapter pattern:
 *   - Its 1000× listings (`1000PEPEUSDT`) go by the coin's plain name, both ways,
 *     through the pairs in `coin-overrides.ts`, as the scan names them.
 *   - No `TRADFI_ALIASES`: its stocks, metals and commodities go by Aster's own
 *     tickers (XAU, not GOLD).
 *   - Rate-limit headers not surfaced; conservative single-retry pattern.
 *
 * Base URL: https://fapi.asterdex.com
 * Auth: public REST, no auth needed.
 */
import type {
  ExchangeAdapter,
  Candle,
  AssetContext,
  FundingData,
  DexType,
} from '../../types.js';
import { upstreamFetch, VENUE_FETCH_CONFIGS, safeUpstreamNum } from './_upstream-fetch.js';
import { makeServedIntervalMs } from '../served-interval.js';
import { reconstructPrevDayOpen } from './_prev-day-open.js';
import { resolveVenueInterval } from './_interval.js';
import { lotOfCoin, normalizeBinanceCoin } from '../coin-overrides.js';

const BASE_URL = 'https://fapi.asterdex.com';
const MAX_RETRIES = 1;

// Map AlgoVault intervals to Aster kline intervals (Binance-compatible)
const INTERVAL_MAP: Record<string, string> = {
  '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m',
  '30m': '30m', '1h': '1h', '2h': '2h', '4h': '4h',
  '8h': '8h', '12h': '12h', '1d': '1d',
};

/** OPS-SEED-UNSUPPORTED-TF-SKIP-W1: finest base-candle ms Aster fetches for `tf` (Binance-clone; fully native). */
export const servedIntervalMs = makeServedIntervalMs(INTERVAL_MAP);

export function toAsterSymbol(coin: string): string {
  return lotOfCoin(coin) + 'USDT';
}

export function fromAsterSymbol(symbol: string): string {
  return normalizeBinanceCoin(symbol.replace(/USDT$/, ''));
}

async function asterGet<T>(path: string, params?: Record<string, string | number>, retries = MAX_RETRIES): Promise<T> {
  // OPS-ADAPTER-RATELIMIT-UNIFY-W1: URL-build unchanged; fetch/retry/ban via upstreamFetch.
  const url = new URL(path, BASE_URL);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, String(v));
    }
  }
  return upstreamFetch<T>({ ...VENUE_FETCH_CONFIGS.ASTER, transientRetries: retries }, { url: url.toString() });
}

// ── Response types (mirror Binance shapes verbatim) ──

interface AsterPremiumIndex {
  symbol: string;
  markPrice: string;
  lastFundingRate: string;
  nextFundingTime: number;
}

interface AsterOpenInterest {
  openInterest: string;
}

/**
 * SEC-11 (OPS-AUDIT-REMEDIATION-MEDIUM-W1 / Ch3): this interface DECLARED
 * `prevClosePrice`, a field Aster's live 24hr ticker does not return.
 *
 * LIVE PROBE (read-only, 2026-07-30) — the full key set is:
 *   symbol, priceChange, priceChangePercent, weightedAvgPrice, lastPrice, lastQty,
 *   openPrice, highPrice, lowPrice, volume, quoteVolume, openTime, closeTime,
 *   firstId, lastId, count
 * `prevClosePrice` is ABSENT (it is a Binance SPOT-only field), so
 * `safeUpstreamNum(undefined) ?? 0` silently produced prevDayPx = 0 — not null, so
 * nothing logged, no fallback fired, and the venue looked healthy in every readiness
 * report while its 15%-weight momentum term scored a constant 0 for a PROMOTED venue.
 *
 * `priceChangePercent` is a percent-NUMBER, not a fraction (live-verified: lastPrice
 * 64031.2, openPrice 64351.5, priceChangePercent "-0.498", and (last-open)/open =
 * -0.4977%). Callers must divide by 100 — per the CLAUDE.md per-venue-divergence LAW,
 * never assume cross-venue uniformity.
 */
interface AsterTicker24hr {
  symbol: string;
  volume: string;
  quoteVolume: string;
  lastPrice: string;
  /** 24h-rolling open — the field that actually exists (Binance-futures semantics). */
  openPrice: string;
  highPrice: string;
  lowPrice: string;
  /** Percent-NUMBER (e.g. "-0.498" = −0.498%), NOT a fraction. */
  priceChangePercent: string;
  /** Epoch ms of the LAST TRADE (measured 2026-10-23: == the /fapi/v1/trades last trade's time). */
  closeTime: number;
}

export class AsterAdapter implements ExchangeAdapter {
  getName(): string {
    return 'Aster';
  }

  async getCandles(coin: string, interval: string, startTime: number, _dex?: DexType): Promise<Candle[]> {
    const symbol = toAsterSymbol(coin);
    const asterInterval = resolveVenueInterval(INTERVAL_MAP, interval, 'ASTER');

    const raw = await asterGet<(string | number)[][]>('/fapi/v1/klines', {
      symbol,
      interval: asterInterval,
      startTime,
      limit: 200,
    });

    // SV-04: default-deny — drop any candle with a non-finite OHLCV field
    // rather than emit a NaN/wrong-but-finite price into the signal engine.
    return raw.flatMap(c => {
      const open = safeUpstreamNum(c[1]);
      const high = safeUpstreamNum(c[2]);
      const low = safeUpstreamNum(c[3]);
      const close = safeUpstreamNum(c[4]);
      const volume = safeUpstreamNum(c[5]);
      if (open === null || high === null || low === null || close === null || volume === null) return [];
      return [{ open, high, low, close, volume, time: c[0] as number }];
    });
  }

  async getAssetContext(coin: string, _dex?: DexType): Promise<AssetContext> {
    const symbol = toAsterSymbol(coin);

    const [premiumIndex, oi, ticker] = await Promise.all([
      asterGet<AsterPremiumIndex>('/fapi/v1/premiumIndex', { symbol }),
      asterGet<AsterOpenInterest>('/fapi/v1/openInterest', { symbol }),
      asterGet<AsterTicker24hr>('/fapi/v1/ticker/24hr', { symbol }),
    ]);

    // Aster funding is per-8h period (Binance-compatible); annualize × 1095.
    // SV-04: default-deny — invalid markPrice throws (3-tier fallback fires);
    // non-price fields fall back to a safe neutral 0 (never propagate garbage).
    const fundingRaw = safeUpstreamNum(premiumIndex.lastFundingRate) ?? 0;
    const markPx = safeUpstreamNum(premiumIndex.markPrice);
    if (markPx === null) throw new Error('Aster getAssetContext: invalid markPrice');
    // OPS-SERVED-CANDLE-TRUTH-W1 Q11: ASTER is a declared SNAPSHOT_KLINE venue (src/lib/live-price.ts) — /fapi/v1/klines
    // is a snapshot refreshed every ~70–90 s — so its live price is this ticker's last price (measured 2026-10-23 ==
    // the /fapi/v1/trades last trade; closeTime == that trade's time). Absent when lastPrice does not parse to a
    // positive number: livePriceOf then refuses, never a snapshot close.
    const lastPx = safeUpstreamNum(ticker.lastPrice);
    const lastAtMs = Number(ticker.closeTime);
    return {
      coin,
      funding: fundingRaw,
      fundingAnnualized: fundingRaw * 1095,
      openInterest: safeUpstreamNum(oi.openInterest) ?? 0,
      // SEC-11: `openPrice` is the field Aster actually returns. Fall back through the
      // shared reconstruction (24h-change → hi/lo midpoint → last) rather than 0, which
      // is a WRONG number that silently zeroes the 15%-weight momentum term.
      // priceChangePercent is a percent-NUMBER here, so /100 to get the fraction.
      prevDayPx: safeUpstreamNum(ticker.openPrice)
        ?? reconstructPrevDayOpen(
          safeUpstreamNum(ticker.lastPrice) ?? 0,
          (safeUpstreamNum(ticker.priceChangePercent) ?? NaN) / 100,
          safeUpstreamNum(ticker.highPrice) ?? undefined,
          safeUpstreamNum(ticker.lowPrice) ?? undefined,
        ),
      volume24h: safeUpstreamNum(ticker.quoteVolume) ?? 0,
      oraclePx: markPx,
      markPx,
      ...(lastPx !== null && lastPx > 0 ? { lastTrade: { price: lastPx, atMs: lastAtMs } } : {}),
    };
  }

  async getPredictedFundings(): Promise<FundingData[]> {
    const raw = await asterGet<AsterPremiumIndex[]>('/fapi/v1/premiumIndex');
    return raw
      .filter(entry => entry.symbol.endsWith('USDT'))
      .map(entry => ({
        coin: fromAsterSymbol(entry.symbol),
        venues: [{
          venue: 'AsterPerp',
          fundingRate: safeUpstreamNum(entry.lastFundingRate) ?? 0,
          nextFundingTime: entry.nextFundingTime || 0,
        }],
      }));
  }

  async getFundingHistory(coin: string, startTime: number): Promise<{ time: number; fundingRate: number }[]> {
    try {
      const symbol = toAsterSymbol(coin);
      const raw = await asterGet<Array<{ fundingTime: number; fundingRate: string }>>('/fapi/v1/fundingRate', {
        symbol,
        startTime,
        limit: 1000,
      });
      return (raw || [])
        .map(r => ({ time: r.fundingTime, fundingRate: safeUpstreamNum(r.fundingRate) }))
        .filter((r): r is { time: number; fundingRate: number } => r.fundingRate !== null);
    } catch {
      return [];
    }
  }

  async getCurrentPrice(coin: string, _dex?: DexType): Promise<number | null> {
    try {
      const symbol = toAsterSymbol(coin);
      const data = await asterGet<AsterPremiumIndex>('/fapi/v1/premiumIndex', { symbol });
      return safeUpstreamNum(data.markPrice);
    } catch {
      return null;
    }
  }
}
