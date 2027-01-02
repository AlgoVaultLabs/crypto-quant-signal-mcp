/**
 * Binance adapter — implements ExchangeAdapter for Binance USDT-M Futures.
 * Base URL: https://fapi.binance.com
 * All requests are public GET, no auth needed.
 * Rate limit: 2,400 req/min per IP.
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

const BASE_URL = 'https://fapi.binance.com';
const MAX_RETRIES = 1;

// ── OPS-BINANCE-RATELIMITER-W1: fapi request → documented IP weight ──
// Binance USD-M Futures REST weights (per binance-docs fapi/v1, re-verified
// 2026-06-05). Single-symbol info requests are weight 1; the all-symbol
// (no `symbol` param) variants are the expensive ones. klines weight scales
// with `limit` (≤100→1, ≤500→2, ≤1000→5, else 10). Unknown paths default to a
// conservative 5 — never under-count (under-counting lets the IP burst past
// 2400 → 418 ban, the exact failure this budget prevents).
export function weightForBinance(path: string, params?: Record<string, string | number>): number {
  const hasSymbol = params?.symbol !== undefined;
  if (path.includes('/ticker/24hr')) return hasSymbol ? 1 : 40;
  if (path.includes('/premiumIndex')) return hasSymbol ? 1 : 10;
  if (path.includes('/ticker/price')) return hasSymbol ? 1 : 2;
  if (path.includes('/klines')) {
    const limit = Number(params?.limit ?? 100);
    if (limit <= 100) return 1;
    if (limit <= 500) return 2;
    if (limit <= 1000) return 5;
    return 10;
  }
  if (path.includes('/openInterest')) return 1;
  if (path.includes('/fundingRate')) return 1;
  if (path.includes('/ping') || path.includes('/time')) return 1;
  return 5; // conservative default — never under-count
}

// OPS-BINANCE-POLITE-DELAY-W1 (2026-05-22): per-coin getAssetContext used to
// issue 3 separate per-symbol calls (premiumIndex@symbol + openInterest@symbol
// + ticker/24hr@symbol = 3 weight per coin); plus seed-signals.fetchBinanceCoins
// and exchange-universe.fetchBinance each issued their own full-universe
// ticker/24hr fetch (weight 40 each, redundant). At top-50 5m fires this drove
// per-fire weight to ~290 (universe 40 + 3×50 per-coin + 50×2 klines); at top-
// 100 15m fires ~540. Cron burst-stacking at minute :02 (5m+1h) / :07 (5m+30m)
// pushed peak per-minute weight to 1835-1846 / 2400 cap (76-77%) on
// 2026-05-22T13:13:58 — 37 in-adapter "Rate limit warning" hits in a 1.7-second
// concurrent-fire burst. This in-process coalescing collapses three patterns:
//   (a) full-universe ticker/24hr fetched by N callers → 1 backend fetch / 60s
//       (consumers: fetchBinanceCoins, exchange-universe.fetchBinance,
//       getAssetContext per-coin ticker24hr@symbol replaced by cache lookup);
//   (b) bulk premiumIndex (weight 10 for all 746 perps) fetched by N callers
//       → 1 backend fetch / 60s (consumers: getAssetContext per-coin
//       premiumIndex@symbol replaced by cache lookup, getPredictedFundings).
// openInterest has NO bulk endpoint (confirmed via Binance docs) — stays per
// symbol at weight 1. Cross-process coalescing (separate cron-fire node
// processes) is out of scope; deferred to OPS-BINANCE-RATELIMITER-W2 if R4
// verification gates do not clear. Pattern mirrors OPS-HL-RATELIMIT-W1's
// metaAndAssetCtxs coalescer at hyperliquid.ts:34-67.
const TICKER24HR_TTL_MS = 60_000;
const PREMIUM_INDEX_TTL_MS = 60_000;

interface Ticker24hrCacheEntry {
  value: BinanceTicker24hr[];
  ts: number;
}
interface PremiumIndexCacheEntry {
  value: BinancePremiumIndex[];
  ts: number;
}

// DECISION-CALL-V1-W1 R3: the per-contract funding interval. `/fapi/v1/fundingInfo` lists the
// symbols whose funding parameters were adjusted, each with its `fundingIntervalHours`; a symbol
// ABSENT from it funds on Binance's default 8 h. Measured 2026-10-27: 820 rows, 465 at 4 h — so
// the declared 8 h the arb used for every BinPerp leg was wrong on most of the book. The list
// changes on listings, not by the minute → one call per hour, stale-ok. A COLD failure (nothing
// stale to serve) throws: the feed is then a failed feed, never a guessed interval.
const FUNDING_INFO_TTL_MS = 3_600_000;
const FUNDING_INFO_NEGATIVE_TTL_MS = 300_000;
const BINANCE_DEFAULT_FUNDING_INTERVAL_HOURS = 8;

interface BinanceFundingInfo {
  symbol: string;
  fundingIntervalHours?: number | string;
}

const fundingInfoCache = coalescedCache<Map<string, number>>({
  load: async () => {
    const rows = await binGet<BinanceFundingInfo[]>('/fapi/v1/fundingInfo');
    if (!Array.isArray(rows)) throw new Error('Binance /fapi/v1/fundingInfo: expected an array');
    const bySymbol = new Map<string, number>();
    for (const r of rows) {
      if (typeof r?.symbol !== 'string' || r.fundingIntervalHours === undefined) continue;
      // Present but unreadable → NaN: the row self-skips downstream rather than inheriting 8 h.
      bySymbol.set(r.symbol, safeUpstreamNum(r.fundingIntervalHours) ?? NaN);
    }
    return bySymbol;
  },
  ttlMs: FUNDING_INFO_TTL_MS,
  staleOk: true,
  negativeTtlMs: FUNDING_INFO_NEGATIVE_TTL_MS,
});

// ── SR-ZONES-W2: the price tick per symbol (PRICE_FILTER.tickSize), behind get_sr_zones's served zone edges ──
// One /fapi/v1/exchangeInfo read answers every coin for 24 h (all symbols, ~1.2 MB; weight 1, measured 2026-11-16 —
// weightForBinance's default 5 over-counts it, never under). A failed read, or one where no symbol carries a usable
// tick, answers "no tick" (an empty map) for exactly 60 s and is then read again; get_sr_zones then rounds to the
// significant-figure step (AC1.4). A failed read is never answered from an older one. Each failed read logs one line
// (R7 #4); the 60 s memo suppresses the next read, so that is one line per window and none while the memo answers.
const PRICE_TICK_TTL_MS = 24 * 3_600_000;
const PRICE_TICK_FAILURE_TTL_MS = 60_000;

interface BinanceExchangeInfo {
  symbols?: unknown;
}

const priceTickCache = coalescedCache<ReadonlyMap<string, number>>({
  load: async () => {
    try {
      const info = await binGet<BinanceExchangeInfo>('/fapi/v1/exchangeInfo');
      if (!Array.isArray(info?.symbols)) throw new Error('Binance /fapi/v1/exchangeInfo: no symbols array');
      const bySymbol = new Map<string, number>();
      for (const s of info.symbols as Array<{ symbol?: unknown; filters?: unknown }>) {
        const filters = Array.isArray(s?.filters) ? (s.filters as Array<{ filterType?: unknown; tickSize?: unknown }>) : [];
        const tick = safeUpstreamNum(filters.find((f) => f?.filterType === 'PRICE_FILTER')?.tickSize);
        if (typeof s?.symbol === 'string' && tick !== null && tick > 0) bySymbol.set(s.symbol, tick);
      }
      if (bySymbol.size === 0) throw new Error('Binance /fapi/v1/exchangeInfo: no symbol carries a PRICE_FILTER tick');
      return bySymbol;
    } catch (err) {
      console.warn(
        `[Binance] price-tick read failed (${err instanceof Error ? err.message : String(err)}); ` +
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

let ticker24hrCache: Ticker24hrCacheEntry | null = null;
let ticker24hrInflight: Promise<BinanceTicker24hr[]> | null = null;
let premiumIndexCache: PremiumIndexCacheEntry | null = null;
let premiumIndexInflight: Promise<BinancePremiumIndex[]> | null = null;

// Map our intervals to Binance kline intervals
const INTERVAL_MAP: Record<string, string> = {
  '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m',
  '30m': '30m', '1h': '1h', '2h': '2h', '4h': '4h',
  '8h': '8h', '12h': '12h', '1d': '1d',
};

/** OPS-SEED-UNSUPPORTED-TF-SKIP-W1: finest base-candle ms Binance fetches for `tf` (fully native). */
export const servedIntervalMs = makeServedIntervalMs(INTERVAL_MAP);

/** The `limit` every kline request asks (getCandles). Binance answers it with candles from `startTime` on. */
const KLINE_PAGE_LIMIT = 200;

/**
 * SR-ZONES-W3 §0.3: the candles ONE `getCandles(start, end)` call returns contiguously on `tf`: KLINE_PAGE_LIMIT from
 * `startTime` on, ascending (`endTime` is never sent). Measured on every SR timeframe, BTC, 2026-11-20 (R0 P1): 200
 * per call, 0 holes over a 1001-bar walk; a page asked 300 bars back came back 200 from `startTime`, leaving a 100-bar
 * hole. Null where Binance does not map `tf`.
 */
export function historyPageBars(tf: string): number | null {
  return servedIntervalMs(tf) == null ? null : KLINE_PAGE_LIMIT;
}

// Some Binance symbols use 1000-prefix for low-price coins
const SYMBOL_OVERRIDES: Record<string, string> = {
  'PEPE': '1000PEPE',
  'SHIB': '1000SHIB',
  'FLOKI': '1000FLOKI',
  'BONK': '1000BONK',
  'LUNC': '1000LUNC',
  'XEC': '1000XEC',
  'SATS': '1000SATS',
  'RATS': '1000RATS',
  'CAT': '1000CAT',
  'CHEEMS': '1000CHEEMS',
  'WHINE': '1000WHINE',
  'APU': '1000APU',
  'X': '1000X',
  'MOGCOIN': '1000MOGCOIN',
};

// AlgoVault-canonical → Binance-native base symbol for TradFi assets where Binance's
// listing uses a different ticker (e.g. GOLD trades as XAUUSDT on Binance, not GOLDUSDT).
// Derived from live Binance exchangeInfo probe (TRADFI-SYMBOL-ALIAS-W1, 2026-05-15).
// IMPORTANT: SP500 → SPX was NOT included even though SPXUSDT exists — Binance's
// SPXUSDT is the SPX6900 memecoin (~$0.40), NOT the S&P 500 index (~$7400 on HL).
// SP500 stays HL-only via venue-coverage.ts. SPX (the memecoin) is a direct match
// on all CEXs and HL standard perps; no alias needed.
const TRADFI_ALIASES: Record<string, string> = {
  GOLD: 'XAU',
  SILVER: 'XAG',
  PLATINUM: 'XPT',
  PALLADIUM: 'XPD',
};

export function toBinanceSymbol(coin: string): string {
  // Resolution order: TRADFI alias wins over meme-coin 1000-prefix override
  // (they don't actually overlap, but the order documents the intent).
  const mapped = TRADFI_ALIASES[coin] || SYMBOL_OVERRIDES[coin] || coin;
  return mapped + 'USDT';
}

// Reverse map: Binance symbol back to our coin name
export function fromBinanceSymbol(symbol: string): string {
  const base = symbol.replace(/USDT$/, '');
  for (const [canon, native] of Object.entries(TRADFI_ALIASES)) {
    if (native === base) return canon;
  }
  for (const [ourCoin, binName] of Object.entries(SYMBOL_OVERRIDES)) {
    if (binName === base) return ourCoin;
  }
  return base;
}

/**
 * OPS-BINANCE-POLITE-DELAY-W1 (2026-05-22): coalesced full-universe
 * ticker/24hr (weight 40). Returns ALL USDT-perp 24hr stats. Cached
 * for 60s in-process, with inflight-promise dedup. Consumers should
 * read per-symbol fields via `.find(t => t.symbol === ...)`.
 *
 * Mirrors OPS-HL-RATELIMIT-W1's getMetaAndAssetCtxsCoalesced shape.
 */
export async function getTicker24hrFullCoalesced(): Promise<BinanceTicker24hr[]> {
  if (ticker24hrCache && Date.now() - ticker24hrCache.ts < TICKER24HR_TTL_MS) {
    return ticker24hrCache.value;
  }
  if (ticker24hrInflight) {
    return ticker24hrInflight;
  }
  const promise = binGet<BinanceTicker24hr[]>('/fapi/v1/ticker/24hr')
    .then((value) => {
      ticker24hrCache = { value, ts: Date.now() };
      ticker24hrInflight = null;
      return value;
    })
    .catch((err) => {
      ticker24hrInflight = null;
      throw err;
    });
  ticker24hrInflight = promise;
  return promise;
}

/**
 * OPS-BINANCE-POLITE-DELAY-W1 (2026-05-22): coalesced bulk premiumIndex
 * (weight 10 for all ~750 perps, vs weight 1 × N for per-symbol). Cached
 * for 60s in-process, with inflight-promise dedup. Consumers should read
 * per-symbol fields via `.find(t => t.symbol === ...)`.
 */
export async function getPremiumIndexBulkCoalesced(): Promise<BinancePremiumIndex[]> {
  if (premiumIndexCache && Date.now() - premiumIndexCache.ts < PREMIUM_INDEX_TTL_MS) {
    return premiumIndexCache.value;
  }
  if (premiumIndexInflight) {
    return premiumIndexInflight;
  }
  const promise = binGet<BinancePremiumIndex[]>('/fapi/v1/premiumIndex')
    .then((value) => {
      premiumIndexCache = { value, ts: Date.now() };
      premiumIndexInflight = null;
      return value;
    })
    .catch((err) => {
      premiumIndexInflight = null;
      throw err;
    });
  premiumIndexInflight = promise;
  return promise;
}

/**
 * Test-only reset of the adapter's coalescing caches. Production code MUST
 * NOT call this — used by unit tests to isolate cases.
 */
export function _resetBinanceAdapterCaches(): void {
  ticker24hrCache = null;
  ticker24hrInflight = null;
  premiumIndexCache = null;
  premiumIndexInflight = null;
  fundingInfoCache._clear();
  priceTickCache._clear();
}

/** The most rows `/fapi/v1/fundingRate` answers with. */
const FUNDING_ROWS = 1000;

async function binGet<T>(path: string, params?: Record<string, string | number>, retries = MAX_RETRIES): Promise<T> {
  // OPS-ADAPTER-RATELIMIT-UNIFY-W1: URL-build + venue weight (weightForBinance) unchanged;
  // the cross-process budget acquire (via the registry), 418/429→typed-no-retry, and the
  // X-MBX-USED-WEIGHT forensic warn (cfg.onResponse) all move into the shared upstreamFetch.
  // Behavior byte-identical (OPS-BINANCE-RATELIMITER-W1 budget + 418 handling preserved).
  const url = new URL(path, BASE_URL);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, String(v));
    }
  }
  return upstreamFetch<T>(
    { ...VENUE_FETCH_CONFIGS.BINANCE, transientRetries: retries },
    { url: url.toString(), weightHint: weightForBinance(path, params) },
  );
}

// ── Response types from Binance ──

interface BinancePremiumIndex {
  symbol: string;
  markPrice: string;
  lastFundingRate: string;
  nextFundingTime: number;
}

interface BinanceOpenInterest {
  openInterest: string;
}

interface BinanceTicker24hr {
  symbol: string;
  volume: string;
  quoteVolume: string;
  lastPrice: string;
  prevClosePrice: string;
  // OPS-TRADE-CALL-CLUSTER-W1 CH3: Binance Futures /fapi/v1/ticker/24hr does NOT
  // populate prevClosePrice for futures (spot-only field); openPrice IS present
  // and represents the 24h-rolling open. Use openPrice for prevDayPx mapping to
  // get a non-zero priceChange / oi_change_pct in the verdict output.
  openPrice: string;
}

export class BinanceAdapter implements ExchangeAdapter {
  getName(): string {
    return 'Binance';
  }

  async getCandles(coin: string, interval: string, startTime: number, _dex?: DexType): Promise<Candle[]> {
    const symbol = toBinanceSymbol(coin);
    const binanceInterval = resolveVenueInterval(INTERVAL_MAP, interval, 'BINANCE');

    // Use regular klines for real trading volume
    const raw = await binGet<(string | number)[][]>('/fapi/v1/klines', {
      symbol,
      interval: binanceInterval,
      startTime,
      limit: KLINE_PAGE_LIMIT,
    });

    // SV-04: drop a candle whose OHLC does not parse strictly rather than emit a
    // NaN/wrong-but-finite price into the signal engine (`parseFloat('12abc')` → 12).
    return raw.flatMap(c => {
      const open = safeUpstreamNum(c[1]);
      const high = safeUpstreamNum(c[2]);
      const low = safeUpstreamNum(c[3]);
      const close = safeUpstreamNum(c[4]);
      if (open === null || high === null || low === null || close === null) return [];
      return [{
        open, high, low, close,
        volume: parseFloat(String(c[5])),
        time: c[0] as number,
      }];
    });
  }

  async getAssetContext(coin: string, _dex?: DexType): Promise<AssetContext> {
    const symbol = toBinanceSymbol(coin);

    // OPS-BINANCE-POLITE-DELAY-W1 (2026-05-22): premiumIndex + ticker/24hr served
    // from in-process coalesced bulk caches (60s TTL each); openInterest stays
    // per-symbol — Binance has no bulk OI endpoint. Reduces per-coin weight from
    // 3 (3 per-symbol calls: premiumIndex@symbol + openInterest@symbol +
    // ticker24hr@symbol) to 1 (openInterest only) once the per-fire bulk
    // fetches are warm. Net per-50-coin fire: 290 weight → 200 (-31%).
    const [premiumIndexBulk, ticker24hrBulk, oi] = await Promise.all([
      getPremiumIndexBulkCoalesced(),
      getTicker24hrFullCoalesced(),
      binGet<BinanceOpenInterest>('/fapi/v1/openInterest', { symbol }),
    ]);

    const premiumIndex = premiumIndexBulk.find(p => p.symbol === symbol);
    const ticker = ticker24hrBulk.find(t => t.symbol === symbol);

    if (!premiumIndex) {
      throw new Error(`Binance premiumIndex not found for symbol ${symbol}`);
    }
    if (!ticker) {
      throw new Error(`Binance ticker24hr not found for symbol ${symbol}`);
    }

    // R2: Binance funding is per-8h period → annualized = raw × 1095 (8h periods/year)
    // SV-04: default-deny — an invalid markPrice throws (the 3-tier fallback fires)
    // rather than scoring a wrong-but-finite price; non-price fields fall back to a
    // safe neutral 0. Same contract as the aster adapter.
    const fundingRaw = safeUpstreamNum(premiumIndex.lastFundingRate) ?? 0;
    const markPx = safeUpstreamNum(premiumIndex.markPrice);
    if (markPx === null) throw new Error('Binance getAssetContext: invalid markPrice');
    return {
      coin,
      funding: fundingRaw,
      fundingAnnualized: fundingRaw * 1095,
      openInterest: safeUpstreamNum(oi.openInterest) ?? 0,
      // OPS-TRADE-CALL-CLUSTER-W1 CH3 (OPS-BOT-NO-TRADE-CALLS-AUDIT-W1 surfaced
      // indicators.oi_change_pct: 0 on every BINANCE probe; Plan-Mode #1 root-cause
      // = Path (a)): Binance Futures `prevClosePrice` field is undefined on
      // /fapi/v1/ticker/24hr (spot-only); falls through to '0' default → 0.
      // `openPrice` IS present + is the 24h-rolling open; using it yields a
      // non-zero priceChange / oi_change_pct matching the API's priceChangePercent
      // field exactly. BYBIT/OKX/BITGET adapters use their own per-venue 24h-prev
      // fields that already work correctly (BYBIT uses prevPrice24h).
      prevDayPx: safeUpstreamNum(ticker.openPrice) ?? safeUpstreamNum(ticker.prevClosePrice) ?? 0,
      volume24h: parseFloat(ticker.quoteVolume || '0'),
      oraclePx: markPx,
      markPx,
    };
  }

  async getPredictedFundings(): Promise<FundingData[]> {
    // OPS-BINANCE-POLITE-DELAY-W1 (2026-05-22): served from in-process coalesced
    // bulk premiumIndex cache (60s TTL). Saves weight 10 per `scan_funding_arb`
    // tool invocation when called within 60s of any other premiumIndex consumer
    // (esp. concurrent getAssetContext callers from the seed loop).
    // DECISION-CALL-V1-W1 R3: this is now the BinPerp source for the arb (no longer HL's aggregate
    // copy, which covered 41% of Binance's top 100) — each row carries its contract's interval, and
    // a rate `safeUpstreamNum` cannot read drops the row instead of becoming 0 (a real 0 stays).
    const [raw, intervals] = await Promise.all([getPremiumIndexBulkCoalesced(), fundingInfoCache.get('all')]);

    const out: FundingData[] = [];
    for (const entry of raw) {
      if (!entry.symbol.endsWith('USDT')) continue;
      const fundingRate = safeUpstreamNum(entry.lastFundingRate);
      if (fundingRate === null) continue;
      out.push({
        coin: fromBinanceSymbol(entry.symbol),
        venues: [{
          venue: 'BinPerp',
          fundingRate,
          nextFundingTime: entry.nextFundingTime || 0,
          intervalHours: intervals.get(entry.symbol) ?? BINANCE_DEFAULT_FUNDING_INTERVAL_HOURS,
        }],
      });
    }
    return out;
  }

  /**
   * Fetch historical Binance funding rates.
   * Endpoint: /fapi/v1/fundingRate (max 1000 records, oldest first: 41 days of hourly settlements)
   */
  async getFundingHistory(coin: string, startTime: number, opts?: FundingReadOptions): Promise<{ time: number; fundingRate: number }[]> {
    const out: { time: number; fundingRate: number }[] = [];
    try {
      const symbol = toBinanceSymbol(coin);
      const raw = await binGet<Array<{ fundingTime: number; fundingRate: string; rateType?: string }>>('/fapi/v1/fundingRate', {
        symbol,
        startTime,
        limit: FUNDING_ROWS,
      });
      if (!Array.isArray(raw)) throw new Error('an answer without a list');
      for (const r of raw) {
        // What a stock perpetual pays for a dividend, a second after the settlement (measured 2027-01-02).
        if (r.rateType === 'Special') continue;
        const fundingRate = safeUpstreamNum(r.fundingRate);
        if (fundingRate !== null && Number.isFinite(r.fundingTime)) out.push({ time: r.fundingTime, fundingRate });
        else if (opts?.strict) throw new Error('a settlement without a time or a rate');
      }
      if (raw.length >= FUNDING_ROWS) throw new Error(`cut off after ${FUNDING_ROWS} settlements`);
    } catch (err) {
      if (opts?.strict) throw new Error(`Binance funding history of ${coin}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    return out;
  }

  async getCurrentPrice(coin: string, _dex?: DexType): Promise<number | null> {
    try {
      const symbol = toBinanceSymbol(coin);
      const data = await binGet<BinancePremiumIndex>('/fapi/v1/premiumIndex', { symbol });
      return safeUpstreamNum(data.markPrice);
    } catch {
      return null;
    }
  }

  /** SR-ZONES-W2: the coin's PRICE_FILTER tick, from the shared 24 h exchangeInfo read; null when unknown or unread. */
  async getPriceTick(coin: string): Promise<number | null> {
    try {
      const ticks = await priceTickCache.get('all');
      return ticks.get(toBinanceSymbol(coin)) ?? null;
    } catch {
      return null;
    }
  }
}
