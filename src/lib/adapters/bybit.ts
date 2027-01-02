/**
 * Bybit adapter — implements ExchangeAdapter for Bybit USDT Linear Perpetuals.
 * Base URL: https://api.bybit.com
 * All requests are public GET, no auth needed.
 * Rate limit: 50 req/sec.
 */
import type {
  ExchangeAdapter,
  Candle,
  AssetContext,
  FundingData,
  FundingReadOptions,
  DexType,
} from '../../types.js';
import { upstreamFetch, VENUE_FETCH_CONFIGS, safeUpstreamNum } from './_upstream-fetch.js';
import { makeServedIntervalMs } from '../served-interval.js';
import { resolveVenueInterval } from './_interval.js';
import { coalescedCache } from '../coalesced-cache.js';
import { VenueSymbolRefusedError } from '../errors.js';
import type { MarginTierTable } from '../venue-margin-tiers.js';

const BASE_URL = 'https://api.bybit.com';
const MAX_RETRIES = 1;

// AlgoVault-canonical → Bybit-native base symbol for TradFi assets where Bybit's
// listing uses a different ticker (e.g. GOLD trades as XAUUSDT on Bybit, not GOLDUSDT).
// Derived from live Bybit instruments-info probe (TRADFI-SYMBOL-ALIAS-W1, 2026-05-15).
// Symmetric reverse-map applied in fromBybitSymbol.
const TRADFI_ALIASES: Record<string, string> = {
  GOLD: 'XAU',
  SILVER: 'XAG',
};

export function toBybitSymbol(coin: string): string {
  const mapped = TRADFI_ALIASES[coin] || coin;
  return mapped + 'USDT';
}

export function fromBybitSymbol(symbol: string): string {
  const base = symbol.replace(/USDT$/, '');
  for (const [canon, native] of Object.entries(TRADFI_ALIASES)) {
    if (native === base) return canon;
  }
  return base;
}

// Map our intervals to Bybit kline intervals. No 8h: Bybit answers retCode 0 with an EMPTY list for interval 480
// (tests/fixtures/adapter-history R/D captures; declared UNSERVABLE until OPS-SERVED-CANDLE-TRUTH-W1 CH2), so the
// venue does not serve it and getCandles refuses it (resolveVenueInterval) instead of returning [].
const INTERVAL_MAP: Record<string, string> = {
  '1m': '1', '3m': '3', '5m': '5', '15m': '15',
  '30m': '30', '1h': '60', '2h': '120', '4h': '240',
  '12h': '720', '1d': 'D',
};

/** OPS-SEED-UNSUPPORTED-TF-SKIP-W1: finest base-candle ms Bybit fetches for `tf` (bare number = minutes, D = 1d; native). */
export const servedIntervalMs = makeServedIntervalMs(INTERVAL_MAP);

/** The `limit` every kline request asks (getCandles). Bybit answers it with candles from `start` on. */
const KLINE_PAGE_LIMIT = 200;

/**
 * SR-ZONES-W3 §0.3: the candles ONE `getCandles(start, end)` call returns contiguously on `tf`: KLINE_PAGE_LIMIT from
 * `start` on, ascending (the request sends `start` only, so `end` bounds nothing). Measured on every mapped SR
 * timeframe, BTC, 2026-11-20 (R0 P1): 200 per call, 0 holes over a 1001-bar walk; a page asked 300 bars back came back
 * 200 from `start`, leaving a 100-bar hole. Null where Bybit does not map `tf`.
 */
export function historyPageBars(tf: string): number | null {
  return servedIntervalMs(tf) == null ? null : KLINE_PAGE_LIMIT;
}

// ── SR-ZONES-W3: the price tick per symbol (priceFilter.tickSize), behind get_sr_zones's served zone edges ──
// One /v5/market/instruments-info?category=linear read (limit 1000, nextPageCursor followed; 936 rows on one page,
// R0 P2 2026-11-20) answers every coin for 24 h, with Binance's contract (binance.ts): a failed read, or one where no
// symbol carries a usable tick, answers "no tick" (an empty map) for exactly 60 s and is then read again, and
// get_sr_zones rounds to the significant-figure step. Each failed read logs one line; none while the memo answers.
const PRICE_TICK_TTL_MS = 24 * 3_600_000;
const PRICE_TICK_FAILURE_TTL_MS = 60_000;
/** Pages one tick read follows at most (a cursor that never ends stops here, keeping what it read). */
const PRICE_TICK_MAX_PAGES = 6;

const priceTickCache = coalescedCache<ReadonlyMap<string, number>>({
  load: async () => {
    try {
      const bySymbol = new Map<string, number>();
      let cursor = '';
      for (let page = 0; page < PRICE_TICK_MAX_PAGES; page++) {
        const r = await bybitGet<{ list?: unknown; nextPageCursor?: unknown }>(
          '/v5/market/instruments-info',
          cursor ? { category: 'linear', limit: 1000, cursor } : { category: 'linear', limit: 1000 },
        );
        if (!Array.isArray(r?.list)) throw new Error('Bybit /v5/market/instruments-info: no list array');
        for (const s of r.list as Array<{ symbol?: unknown; priceFilter?: { tickSize?: unknown } | null }>) {
          const tick = safeUpstreamNum(s?.priceFilter?.tickSize);
          if (typeof s?.symbol === 'string' && tick !== null && tick > 0) bySymbol.set(s.symbol, tick);
        }
        cursor = typeof r.nextPageCursor === 'string' ? r.nextPageCursor : '';
        if (cursor === '' || r.list.length === 0) break;
      }
      if (bySymbol.size === 0) throw new Error('Bybit /v5/market/instruments-info: no symbol carries a priceFilter tick');
      return bySymbol;
    } catch (err) {
      console.warn(
        `[Bybit] price-tick read failed (${err instanceof Error ? err.message : String(err)}); ` +
          'get_sr_zones rounds to the significant-figure step until the read is retried in 60 s',
      );
      throw err;
    }
  },
  ttlMs: PRICE_TICK_TTL_MS,
  negativeTtlMs: PRICE_TICK_FAILURE_TTL_MS,
  jitterPct: 0,
  fallback: () => new Map(),
});

// ── Bybit response wrapper ──

interface BybitResponse<T> {
  retCode: number;
  retMsg: string;
  result: T;
}

// ── Bybit response types ──

interface BybitTicker {
  symbol: string;
  lastPrice: string;
  markPrice: string;
  fundingRate: string;
  nextFundingTime: string;
  /** Hours, as a string ('8' / '4' / '1'); empty on dated futures (measured 2026-10-30). */
  fundingIntervalHour?: string;
  volume24h: string;
  turnover24h: string;
  prevPrice24h: string;
}

interface BybitOpenInterestEntry {
  openInterest: string;
  timestamp: string;
}

interface BybitFundingHistoryEntry {
  symbol: string;
  fundingRate: string;
  fundingRateTimestamp: string;
}

/** One risk-limit tier: `riskLimitValue` (USDT) is the band's upper edge, `maintenanceMargin` a fraction. */
interface BybitRiskLimit {
  id: number;
  symbol: string;
  riskLimitValue: string;
  maintenanceMargin: string;
}

/** The most rows a funding-history page holds, and the most pages one read takes: 125 days of hourly settlements. */
const FUNDING_PAGE_ROWS = 200;
const FUNDING_MAX_PAGES = 15;

async function bybitGet<T>(path: string, params?: Record<string, string | number>, retries = MAX_RETRIES): Promise<T> {
  // OPS-ADAPTER-RATELIMIT-UNIFY-W1: URL-build + retCode envelope check unchanged;
  // fetch/retry/ban via upstreamFetch — incl. Bybit's public-IP **403 "access too
  // frequent"** ban (banStatuses [403,418,429]), previously a generic retried Error.
  const url = new URL(path, BASE_URL);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, String(v));
    }
  }
  const body = await upstreamFetch<BybitResponse<T>>({ ...VENUE_FETCH_CONFIGS.BYBIT, transientRetries: retries }, { url: url.toString() });
  if (body.retCode !== 0) {
    const text = `Bybit API error ${body.retCode}: ${body.retMsg}`;
    // SR-ZONES-W3 R9 #2: an unlisted symbol (retCode 10001 "params error: Symbol Is Invalid", measured live 2026-11-20)
    // is typed, with the same text; every other code stays a plain Error.
    if (body.retCode === 10001 && /Symbol Is Invalid/.test(String(body.retMsg))) throw new VenueSymbolRefusedError('BYBIT', 10001, text);
    throw new Error(text);
  }
  return body.result;
}

export class BybitAdapter implements ExchangeAdapter {
  getName(): string {
    return 'Bybit';
  }

  async getCandles(coin: string, interval: string, startTime: number, _dex?: DexType): Promise<Candle[]> {
    const symbol = toBybitSymbol(coin);
    const bybitInterval = resolveVenueInterval(INTERVAL_MAP, interval, 'BYBIT');

    const data = await bybitGet<{ list: string[][] }>('/v5/market/kline', {
      category: 'linear',
      symbol,
      interval: bybitInterval,
      start: startTime,
      limit: KLINE_PAGE_LIMIT,
    });

    // CRITICAL: Bybit returns candles in DESCENDING order (newest first). Reverse.
    const reversed = (data.list || []).slice().reverse();

    // SV-04: drop a candle whose OHLC does not parse strictly rather than emit a
    // NaN/wrong-but-finite price into the signal engine.
    return reversed.flatMap(c => {
      const open = safeUpstreamNum(c[1]);
      const high = safeUpstreamNum(c[2]);
      const low = safeUpstreamNum(c[3]);
      const close = safeUpstreamNum(c[4]);
      if (open === null || high === null || low === null || close === null) return [];
      return [{
        time: parseInt(c[0]),
        open, high, low, close,
        volume: parseFloat(c[5]),
      }];
    });
  }

  async getAssetContext(coin: string, _dex?: DexType): Promise<AssetContext> {
    const symbol = toBybitSymbol(coin);

    // Parallel fetch: ticker (single symbol) + open interest
    const [tickerData, oiData] = await Promise.all([
      bybitGet<{ list: BybitTicker[] }>('/v5/market/tickers', {
        category: 'linear',
        symbol,
      }),
      bybitGet<{ list: BybitOpenInterestEntry[] }>('/v5/market/open-interest', {
        category: 'linear',
        symbol,
        intervalTime: '5min',
        limit: 1,
      }),
    ]);

    const ticker = tickerData.list?.[0];
    // OPS-MCP-DEFENSE-IN-DEPTH-W1 R3 — row-identity assert (List-endpoint
    // single-entity-read rule; Bitget precedent bitget.ts:166): a symbol-filtered
    // list can silently ignore its filter and return a wrong-but-plausible [0] row.
    if (!ticker || ticker.symbol !== symbol) {
      throw new Error(`BYBIT_TICKER_SYMBOL_MISMATCH: requested ${symbol}, got ${ticker?.symbol ?? 'none'} from /v5/market/tickers`);
    }
    const oi = oiData.list[0];

    // R2: Bybit funding is per-8h period → annualized = raw × 1095 (8h periods/year)
    // SV-04: default-deny — an invalid markPrice throws (the 3-tier fallback fires)
    // rather than scoring a wrong-but-finite price; non-price fields fall back to a
    // safe neutral 0. Same contract as the aster adapter.
    const fundingRaw = safeUpstreamNum(ticker.fundingRate) ?? 0;
    const markPx = safeUpstreamNum(ticker.markPrice);
    if (markPx === null) throw new Error('Bybit getAssetContext: invalid markPrice');
    return {
      coin,
      funding: fundingRaw,
      fundingAnnualized: fundingRaw * 1095,
      openInterest: safeUpstreamNum(oi.openInterest) ?? 0,
      prevDayPx: safeUpstreamNum(ticker.prevPrice24h) ?? 0,
      volume24h: parseFloat(ticker.turnover24h || '0'),
      oraclePx: markPx,
      markPx,
    };
  }

  async getPredictedFundings(): Promise<FundingData[]> {
    // Fetch all linear tickers
    const data = await bybitGet<{ list: BybitTicker[] }>('/v5/market/tickers', {
      category: 'linear',
    });

    // DECISION-CALL-V1-W1 R3: the BybitPerp source for the arb (no longer HL's aggregate copy, 68%
    // of Bybit's top 100). Each row carries its contract's `fundingIntervalHour` (present but
    // unreadable → NaN, so the row self-skips downstream); an unreadable rate drops the row, a 0 stays.
    const out: FundingData[] = [];
    for (const entry of data.list || []) {
      if (!entry.symbol.endsWith('USDT')) continue;
      const fundingRate = safeUpstreamNum(entry.fundingRate);
      if (fundingRate === null) continue;
      out.push({
        coin: fromBybitSymbol(entry.symbol),
        venues: [{
          venue: 'BybitPerp',
          fundingRate,
          nextFundingTime: parseInt(entry.nextFundingTime || '0'),
          ...(entry.fundingIntervalHour !== undefined
            ? { intervalHours: safeUpstreamNum(entry.fundingIntervalHour) ?? NaN }
            : {}),
        }],
      });
    }
    return out;
  }

  /**
   * Settled funding rates from `startTime` on, ascending. Bybit refuses a `startTime` without an `endTime` and sends the
   * newest rows first, so the read goes back by `endTime`. One that is cut short holds the newest settlements.
   */
  async getFundingHistory(coin: string, startTime: number, opts?: FundingReadOptions): Promise<{ time: number; fundingRate: number }[]> {
    const byTime = new Map<number, number>();
    try {
      const symbol = toBybitSymbol(coin);
      let endTime = Date.now();
      for (let page = 1; endTime >= startTime; page++) {
        if (page > FUNDING_MAX_PAGES) throw new Error(`cut off after ${FUNDING_MAX_PAGES * FUNDING_PAGE_ROWS} settlements`);
        const { list } = await bybitGet<{ list: BybitFundingHistoryEntry[] }>('/v5/market/funding/history', {
          category: 'linear',
          symbol,
          startTime,
          endTime,
          limit: FUNDING_PAGE_ROWS,
        });
        if (!Array.isArray(list)) throw new Error('an answer without a list');
        let oldest = endTime + 1;
        for (const r of list) {
          const time = parseInt(r.fundingRateTimestamp);
          const fundingRate = safeUpstreamNum(r.fundingRate);
          if (time < oldest) oldest = time;
          if (fundingRate !== null && Number.isFinite(time)) byTime.set(time, fundingRate);
          else if (opts?.strict) throw new Error('a settlement without a time or a rate');
        }
        if (list.length < FUNDING_PAGE_ROWS) break;
        endTime = oldest - 1;
      }
    } catch (err) {
      if (opts?.strict) throw new Error(`Bybit funding history of ${coin}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    return [...byTime.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([time, fundingRate]) => ({ time, fundingRate }));
  }

  async getCurrentPrice(coin: string, _dex?: DexType): Promise<number | null> {
    try {
      const symbol = toBybitSymbol(coin);
      const data = await bybitGet<{ list: BybitTicker[] }>('/v5/market/tickers', {
        category: 'linear',
        symbol,
      });
      const ticker = data.list?.[0];
      // OPS-MCP-DEFENSE-IN-DEPTH-W1 R3 — same row-identity assert; the throw is
      // caught below → null (fail-soft preserved, wrong-symbol price can't leak).
      if (!ticker || ticker.symbol !== symbol) {
        throw new Error(`BYBIT_TICKER_SYMBOL_MISMATCH: requested ${symbol}, got ${ticker?.symbol ?? 'none'} from /v5/market/tickers`);
      }
      return safeUpstreamNum(ticker.markPrice);
    } catch {
      return null;
    }
  }

  /**
   * DECISION-CALL-V2-W1: the coin's risk-limit tiers, for `venue-margin-tiers.ts`. One request: with a
   * `symbol` the venue answers every tier on one page (35 for BTCUSDT, measured 2026-11-01). Every row is
   * identity-checked: a symbol the venue did not echo is refused, never priced.
   */
  async getMarginTiers(coin: string): Promise<MarginTierTable> {
    const symbol = toBybitSymbol(coin);
    const data = await bybitGet<{ list: BybitRiskLimit[] }>('/v5/market/risk-limit', { category: 'linear', symbol });
    const rows = data.list ?? [];
    if (rows.some((r) => r.symbol !== symbol)) throw new Error(`BYBIT_TIER_SYMBOL_MISMATCH: requested ${symbol}`);
    return {
      unit: 'usd',
      contractValue: null,
      bands: rows
        .map((r) => ({ upTo: safeUpstreamNum(r.riskLimitValue) ?? NaN, rate: safeUpstreamNum(r.maintenanceMargin) ?? NaN }))
        .sort((a, b) => a.upTo - b.upTo),
    };
  }

  /** SR-ZONES-W3: the coin's priceFilter tick, from the shared 24 h instruments-info read; null when unknown or unread. */
  async getPriceTick(coin: string): Promise<number | null> {
    try {
      const ticks = await priceTickCache.get('all');
      return ticks.get(toBybitSymbol(coin)) ?? null;
    } catch {
      return null;
    }
  }
}
