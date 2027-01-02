/**
 * Bitget adapter — implements ExchangeAdapter for Bitget USDT-M Futures.
 * Base URL: https://api.bitget.com
 * All requests are public GET, no auth needed.
 * Rate limit: 20-50 req/sec.
 */
import type {
  ExchangeAdapter,
  Candle,
  AssetContext,
  FundingData,
  DexType,
  CandleReadOptions,
  FundingReadOptions,
} from '../../types.js';
import { upstreamFetch, VENUE_FETCH_CONFIGS, safeUpstreamNum } from './_upstream-fetch.js';
import { makeServedIntervalMs } from '../served-interval.js';
import { assembleServingWindow, historyPageEnd, withHistoryMeta, type HistoryBranch } from './_history-plan.js';
import { SERVING_MAX_PAGES } from '../serving-windows.js';
import { resolveVenueInterval } from './_interval.js';
import { coalescedCache } from '../coalesced-cache.js';
import type { MarginTierTable } from '../venue-margin-tiers.js';

const BASE_URL = 'https://api.bitget.com';
const MAX_RETRIES = 1;

// AlgoVault-canonical → Bitget-native base symbol for TradFi assets where Bitget's
// listing uses a different ticker (e.g. GOLD trades as XAUUSDT on Bitget, not GOLDUSDT).
// Derived from live Bitget contracts probe (TRADFI-SYMBOL-ALIAS-W1, 2026-05-15).
// Symmetric reverse-map applied in fromBitgetSymbol.
const TRADFI_ALIASES: Record<string, string> = {
  GOLD: 'XAU',
  SILVER: 'XAG',
  PLATINUM: 'XPT',
  PALLADIUM: 'XPD',
};

export function toBitgetSymbol(coin: string): string {
  const mapped = TRADFI_ALIASES[coin] || coin;
  return mapped + 'USDT';
}

export function fromBitgetSymbol(symbol: string): string {
  const base = symbol.replace(/USDT$/, '');
  for (const [canon, native] of Object.entries(TRADFI_ALIASES)) {
    if (native === base) return canon;
  }
  return base;
}

// Map our intervals to Bitget granularity values
// Bitget uses: 1m,3m,5m,15m,30m,1H,4H,6H,12H,1D,1W,1M
const INTERVAL_MAP: Record<string, string> = {
  '1m': '1m', '3m': '3m', '5m': '5m', '15m': '15m',
  '30m': '30m', '1h': '1H', '2h': '1H', '4h': '4H',
  '8h': '6H', '12h': '12H', '1d': '1D',
};

/** OPS-SEED-UNSUPPORTED-TF-SKIP-W1: finest base-candle ms Bitget fetches for `tf`. 2h→1H/8h→6H are FINER (faithful). */
export const servedIntervalMs = makeServedIntervalMs(INTERVAL_MAP);

/**
 * SR-ZONES-W3 R6: Bitget opens `12H` at 04:00/16:00 UTC and `1D` at 16:00 UTC (Hong Kong time; measured live
 * 2026-11-20), and serves a UTC-anchored twin of each, same step. A read passing `{ utcBars: true }`
 * (get_support_resistance_zones only) asks for the twin on every request it makes; INTERVAL_MAP and every other read
 * are unchanged.
 */
const UTC_GRANULARITY: Readonly<Record<string, string>> = { '12H': '12Hutc', '1D': '1Dutc' };

/** Page caps, named once: the request AND the contract/canary read these (never a third literal). The history
 *  endpoint refuses limit > 200 (code 40053, measured from two vantages 2026-09-29). */
export const RECENT_PAGE_CAP = 200;
export const HISTORY_PAGE_CAP = 200;

/**
 * OPS-SERVED-CANDLE-TRUTH-W1 CH1: `/market/candles` returns bars that open in [slot(startTime), startTime + 90 d) and
 * no later, measured from two vantages (fixtures MODEL-PROBES.json; R0 I4: `startTime = now − 100 d` 1D → 90 bars,
 * the newest 10.76 d old). A serving window longer than this ends early, so its head is completed by forward pages.
 */
export const RECENT_WINDOW_MS = 90 * 86_400_000;

/** The most served bars ONE serving request can hold on `tf` (null: Bitget does not map it). Suite S, the differential
 *  and the SERVING_MAX_PAGES derivation read this, never a literal. */
export function servingReachBars(tf: string): number | null {
  const s = servedIntervalMs(tf);
  return s == null ? null : Math.min(RECENT_PAGE_CAP, Math.floor(RECENT_WINDOW_MS / s));
}

/**
 * SR-ZONES-W3 §0.3: the candles ONE `getCandles(start, end)` call returns contiguously on `tf` (a history read, `end`
 * set): servingReachBars(tf). Both candle endpoints answer at most 90 days per request (R0 P1, 2026-11-20:
 * `/market/history-candles` 1D → 90 bars, 12H → 180, 4H → 200 at either endTime probed), so a page spans
 * min(HISTORY_PAGE_CAP, 90 d / s) served bars. On 15m–4h the call goes to the history endpoint, `[start, start + 200·s)`,
 * two requests; on 12h/1d the recent endpoint answers `(start, start + 90 d]`, one request: the start bar is excluded
 * and the held oldest bar comes back, so each page moves one bar less and consecutive pages still tile with no hole.
 * Measured over a 1001-bar BTC walk on every exact SR timeframe: 0 holes; 200 asked on 12h/1d left a 19 / 109-bar hole.
 * Null where Bitget does not map `tf`.
 */
export function historyPageBars(tf: string): number | null {
  return servingReachBars(tf);
}

// ── SR-ZONES-W3: the price tick per contract (pricePlace + priceEndStep), behind get_sr_zones's served zone edges ──
// One /api/v2/mix/market/contracts?productType=USDT-FUTURES read (890 contracts, R0 P2 2026-11-20) answers every coin
// for 24 h, with Binance's contract (binance.ts): a failed read, or one where no contract carries a usable tick,
// answers "no tick" (an empty map) for exactly 60 s and is then read again, and get_sr_zones rounds to the
// significant-figure step. Each failed read logs one line; none while the memo answers. The tick is
// priceEndStep × 10^−pricePlace (BTCUSDT pricePlace 1, priceEndStep 1 → 0.1; every live OHLC a multiple, R0 P2).
const PRICE_TICK_TTL_MS = 24 * 3_600_000;
const PRICE_TICK_FAILURE_TTL_MS = 60_000;
/** pricePlace is a count of decimals: a whole number this size or less. */
const MAX_PRICE_PLACE = 18;

/** The contract's tick from its two fields, or null when either is not a usable whole number. */
function bitgetTick(pricePlace: unknown, priceEndStep: unknown): number | null {
  if (typeof pricePlace !== 'string' || !/^\d{1,2}$/.test(pricePlace)) return null;
  if (typeof priceEndStep !== 'string' || !/^[1-9]\d{0,8}$/.test(priceEndStep)) return null;
  const place = Number(pricePlace);
  if (place > MAX_PRICE_PLACE) return null;
  return Number(priceEndStep) / 10 ** place;
}

const priceTickCache = coalescedCache<ReadonlyMap<string, number>>({
  load: async () => {
    try {
      const rows = await bitgetGet<unknown>('/api/v2/mix/market/contracts', { productType: 'USDT-FUTURES' });
      if (!Array.isArray(rows)) throw new Error('Bitget /api/v2/mix/market/contracts: no data array');
      const bySymbol = new Map<string, number>();
      for (const c of rows as Array<{ symbol?: unknown; pricePlace?: unknown; priceEndStep?: unknown }>) {
        const tick = bitgetTick(c?.pricePlace, c?.priceEndStep);
        if (typeof c?.symbol === 'string' && tick !== null && tick > 0) bySymbol.set(c.symbol, tick);
      }
      if (bySymbol.size === 0) throw new Error('Bitget /api/v2/mix/market/contracts: no contract carries a usable tick');
      return bySymbol;
    } catch (err) {
      console.warn(
        `[Bitget] price-tick read failed (${err instanceof Error ? err.message : String(err)}); ` +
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

// REQUESTED bar duration in ms — the recent-branch ROUTING guard's unit only (byte-identical to the pre-wave
// guard). History page spans use the SERVED step (servedIntervalMs), never this table.
const BAR_MS: Record<string, number> = {
  '1m': 60_000, '3m': 180_000, '5m': 300_000, '15m': 900_000,
  '30m': 1_800_000, '1h': 3_600_000, '2h': 7_200_000, '4h': 14_400_000,
  '8h': 28_800_000, '12h': 43_200_000, '1d': 86_400_000,
};

// SV-04: returns null for a candle whose OHLC does not parse strictly, so callers
// drop it rather than emit a NaN/wrong-but-finite price into the signal engine.
function mapBitgetCandle(c: string[]): Candle | null {
  const open = safeUpstreamNum(c[1]);
  const high = safeUpstreamNum(c[2]);
  const low = safeUpstreamNum(c[3]);
  const close = safeUpstreamNum(c[4]);
  if (open === null || high === null || low === null || close === null) return null;
  return {
    time: parseInt(c[0]),
    open, high, low, close,
    volume: parseFloat(c[5]),
  };
}

// ── Bitget response wrapper ──

interface BitgetResponse<T> {
  code: string;
  msg: string;
  data: T;
}

// ── Bitget response types ──

interface BitgetTicker {
  symbol: string;
  lastPr: string;
  markPrice: string;
  open24h: string;
  high24h: string;
  low24h: string;
  baseVolume: string;
  quoteVolume: string;
  fundingRate: string;
  nextFundingTime: string;
}

interface BitgetOpenInterest {
  openInterestList: Array<{ symbol: string; size: string }>;
  ts: string;
}

interface BitgetFundingRate {
  symbol: string;
  fundingRate: string;
  /** Hours, as a string ('8' / '4' / '1'). */
  fundingRateInterval?: string;
  /** The next settlement, epoch ms as a string. */
  nextUpdate?: string;
}

interface BitgetFundingHistoryEntry {
  symbol: string;
  fundingRate: string;
  fundingTime: string;
}

/** One position tier: `startUnit` / `endUnit` in USDT, `keepMarginRate` a fraction. */
interface BitgetPositionTier {
  symbol: string;
  level: string;
  startUnit: string;
  endUnit: string;
  keepMarginRate: string;
}



/** The most rows a funding-history page holds, and the most pages one read takes: 125 days of hourly settlements. */
const FUNDING_PAGE_ROWS = 100;
const FUNDING_MAX_PAGES = 30;

async function bitgetGet<T>(path: string, params?: Record<string, string | number>, retries = MAX_RETRIES): Promise<T> {
  // OPS-ADAPTER-RATELIMIT-UNIFY-W1: URL-build + '00000' code-envelope check unchanged;
  // fetch/retry/ban via upstreamFetch — incl. Bitget body-code throttles
  // 45001/40725/40808 (banBodyCodes), now typed + no-retry (were generic + retried).
  const url = new URL(path, BASE_URL);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, String(v));
    }
  }
  const body = await upstreamFetch<BitgetResponse<T>>({ ...VENUE_FETCH_CONFIGS.BITGET, transientRetries: retries }, { url: url.toString() });
  if (body.code !== '00000') {
    throw new Error(`Bitget API error ${body.code}: ${body.msg}`);
  }
  return body.data;
}

export class BitgetAdapter implements ExchangeAdapter {
  getName(): string {
    return 'Bitget';
  }

  /**
   * OPS-ADAPTER-HISTORY-ANCHOR-W1 CH2. Two branches, chosen by the data:
   *   R — the recent page (`/market/candles`), accepted by the routing guard below. Its request, its guard and
   *       its bars are BYTE-IDENTICAL to the pre-wave code (serving reads this branch); only `meta` is added.
   *   F — the history fallback (`/market/history-candles`). Its page is now anchored on the SERVED step: a page of
   *       HISTORY_PAGE_CAP served candles ends at `startTime + HISTORY_PAGE_CAP × servedStepMs`. The pre-wave code
   *       used the REQUESTED step, so on 2h (served 1H) and 8h (served 6H) the page ended past the window and
   *       left a 200-slot / 400-hour front gap (C1).
   * Every return carries a non-enumerable `meta` (`historyMetaOf(page)`, src/lib/adapters/_history-plan.ts):
   * front gap, holes, head gap, out-of-range bars against [startTime, endTime ?? now], and `substitutedNewest`
   * when the history page held nothing and the recent page is returned instead (OAH-Q5: reported, bars unchanged).
   * `endTime` only bounds the accounting window; it never changes the request or the bars.
   *
   * OPS-SERVED-CANDLE-TRUTH-W1 CH1, SERVING reads only (no `endTime`): a window the recent page cannot hold goes to the
   * serving assembler (`branch: 'A'`). Past the endpoint's 90-day reach (RECENT_WINDOW_MS) it gets forward pages on the
   * same endpoint; past one full page it gets backward pages on the history endpoint. A window inside the reach makes
   * no extra request and returns the R page unchanged. The `endTime` path is byte-identical (R0 P9 differential).
   *
   * OPS-SERVED-CANDLE-TRUTH-W1 CH3a: a serving read never reaches F. A young listing's recent page (completed forward
   * when clipped) is its window, `branch: 'A'`; F, the closed-only history endpoint, is a history-read branch and
   * stamps `headClosedOnly`, which the getAdapter seam refuses on a serving read.
   */
  async getCandles(coin: string, interval: string, startTime: number, _dex?: DexType, endTime?: number, opts?: CandleReadOptions): Promise<Candle[]> {
    const symbol = toBitgetSymbol(coin);
    const mapped = resolveVenueInterval(INTERVAL_MAP, interval, 'BITGET');
    const granularity = opts?.utcBars === true && Object.hasOwn(UTC_GRANULARITY, mapped) ? UTC_GRANULARITY[mapped] : mapped;
    // REQUESTED step: the routing guard's unit only (kept byte-identical — it decides which branch serving reads).
    const barMs = BAR_MS[interval]; // every mapped timeframe is a key (an unmapped one was refused above)
    // SERVED step: the module-local leaf (never tf-support — see _history-plan.ts). Every page span uses it.
    const servedStepMs = servedIntervalMs(interval) ?? barMs;
    // headClosedOnly: the F page is `/market/history-candles`, which serves CLOSED bars only (CH3a census 2026-10-23:
    // a young listing read through it ended one bar before the venue's forming bar on 1h…1d). Every other page's head
    // comes from `/market/candles`, which carries the forming bar.
    const meta = (branch: HistoryBranch, substitutedNewest: boolean) =>
      ({ servedStepMs, from: startTime, to: endTime, nowMs: Date.now(), branch, substitutedNewest, headClosedOnly: branch === 'F' });

    // Recent path (live/indicator use): `/market/candles` returns ASCENDING
    // [ts, open, high, low, close, baseVol, quoteVol]; no reverse needed.
    const data = await bitgetGet<string[][]>('/api/v2/mix/market/candles', {
      productType: 'USDT-FUTURES',
      symbol,
      granularity,
      startTime,
      limit: RECENT_PAGE_CAP,
    });
    const recentRows = data || [];
    const candles = recentRows.flatMap(c => mapBitgetCandle(c) ?? []);
    const routedRecent = candles.length > 0 && candles[0].time <= startTime + 5 * barMs;

    // A SERVING read the recent page does not cover goes to the serving assembler:
    //   - head: a window running past the endpoint's 90-day reach got bars up to startTime + 90 d only (BITGET 1d@100
    //     ended ~10 days before now), so page FORWARD from the newest held bar (`startTime = newest + step`; measured
    //     R0 I4: the remaining 10 bars, the forming one included);
    //   - front: a FULL page the routing guard rejected means a window longer than one page, so page BACKWARD on
    //     `/market/history-candles` from the oldest held bar (`endTime` = its open: strictly older closed bars).
    // OPS-SERVED-CANDLE-TRUTH-W1 CH3a: a serving read NEVER answers from `/market/history-candles`. That endpoint holds
    // closed bars only, so a young listing (younger than the window: the routing guard rejects its page) routed there
    // was served one bar short of the venue's forming bar and priced at the previous close. Its recent page already
    // holds every bar the venue has from the listing on, so it is the answer, completed forward when it is clipped. A
    // listing younger than the clipped page's end has no bar in it: one recent page anchored where that page ended (the
    // request the forward walk makes) is its first page. History pages only ever fill the FRONT.
    if (endTime === undefined) {
      const clipped = startTime + RECENT_WINDOW_MS <= Date.now();
      const full = recentRows.length >= (servingReachBars(interval) ?? RECENT_PAGE_CAP);
      const recentFrom = async (fromOpenMs: number) => {
        const rows = (await bitgetGet<string[][]>('/api/v2/mix/market/candles', {
          productType: 'USDT-FUTURES',
          symbol,
          granularity,
          startTime: fromOpenMs,
          limit: RECENT_PAGE_CAP,
        })) || [];
        return { bars: rows.flatMap(c => mapBitgetCandle(c) ?? []), exhausted: rows.length === 0 };
      };
      const first = !routedRecent && candles.length === 0 && clipped
        ? (await recentFrom(startTime + RECENT_WINDOW_MS)).bars
        : candles;
      if (!routedRecent && first.length === 0) return withHistoryMeta(first, meta('A', false));
      if (!routedRecent || clipped) {
        const { bars, pages } = await assembleServingWindow({
          first,
          servedStepMs,
          from: startTime,
          nowMs: Date.now(),
          maxPages: SERVING_MAX_PAGES,
          forward: clipped ? async (newestOpenMs) => recentFrom(newestOpenMs + servedStepMs) : undefined,
          backward: !routedRecent && full
            ? async (oldestOpenMs) => {
              const rows = (await bitgetGet<string[][]>('/api/v2/mix/market/history-candles', {
                productType: 'USDT-FUTURES',
                symbol,
                granularity,
                endTime: oldestOpenMs,
                limit: HISTORY_PAGE_CAP,
              })) || [];
              return { bars: rows.flatMap(c => mapBitgetCandle(c) ?? []).filter(c => c.time >= startTime), exhausted: rows.length < HISTORY_PAGE_CAP };
            }
            : undefined,
        });
        if (pages > 1 || !routedRecent) return withHistoryMeta(bars, meta('A', false));
      }
    }

    // `/market/candles` only holds the recent window, so a HISTORICAL startTime yields the newest
    // bars instead of bars AT startTime (the labeler then filters them all → noKlines). Detect the
    // gap — the oldest returned bar should sit at ~startTime — and fall back to history-candles.
    // Recent requests satisfy the guard here and return the live path verbatim.
    if (routedRecent) {
      return withHistoryMeta(candles, meta('R', false));
    }

    // Historical fallback: `/market/history-candles` returns bars whose candle CLOSES at or before `endTime`,
    // ascending. Anchor the page on the served grid so it starts at `startTime` (C1). SR-ZONES-W3 R8 + R9 #1: the
    // endpoint answers at most 90 days of bars ending at `endTime` (1D 90, 12H 180, 4H 200; R0 P1), so the page
    // [startTime, startTime + HISTORY_PAGE_CAP served bars) is walked FORWARD in reach-sized requests ending at
    // start + min(k·reach, HISTORY_PAGE_CAP) bars, and their union is the answer: 1D 3 requests, 12H 2, 15m–4H (and the
    // 1H/6H substitutes) 1, byte-identical to the single page before. One page anchored at start + 200 bars left a
    // 12H/1D front uncovered; one reach-sized page answered empty when it lay wholly before a listing, so a caller
    // stepping 200 bars skipped the listing's first bars (R9 #1: ASTER 1D from L-150d, 12H from L-95d).
    const reach = historyPageBars(interval) ?? HISTORY_PAGE_CAP;
    const byOpen = new Map<number, Candle>();
    for (let bars = Math.min(reach, HISTORY_PAGE_CAP); ; bars = Math.min(bars + reach, HISTORY_PAGE_CAP)) {
      const hist = await bitgetGet<string[][]>('/api/v2/mix/market/history-candles', {
        productType: 'USDT-FUTURES',
        symbol,
        granularity,
        endTime: historyPageEnd({ servedStepMs, from: startTime, pageCap: bars }),
        limit: HISTORY_PAGE_CAP,
      });
      for (const c of (hist || []).flatMap(row => mapBitgetCandle(row) ?? [])) if (c.time >= startTime) byOpen.set(c.time, c);
      if (bars >= HISTORY_PAGE_CAP) break;
    }
    const histAsc = [...byOpen.values()].sort((a, b) => a.time - b.time);
    return histAsc.length > 0
      ? withHistoryMeta(histAsc, meta('F', false))
      : withHistoryMeta(candles, meta('F', candles.length > 0));
  }

  async getAssetContext(coin: string, _dex?: DexType): Promise<AssetContext> {
    const symbol = toBitgetSymbol(coin);

    // Parallel fetch: ticker + open interest + current funding rate.
    // OPS-BITGET-TICKER-SYMBOL-FILTER-W1 (2026-06-04): use the SINGULAR
    // /api/v2/mix/market/ticker — the PLURAL /tickers IGNORES `symbol` and
    // returns all ~595 contracts, so `[0]` was YGGUSDT for every coin (wrong
    // price/volume/prevDayPx). The singular endpoint honors `symbol`.
    const [tickersData, oiData, fundingData] = await Promise.all([
      bitgetGet<BitgetTicker[]>('/api/v2/mix/market/ticker', {
        productType: 'USDT-FUTURES',
        symbol,
      }),
      // Note: open-interest returns an OBJECT, not an array
      bitgetGet<BitgetOpenInterest>('/api/v2/mix/market/open-interest', {
        productType: 'USDT-FUTURES',
        symbol,
      }),
      bitgetGet<BitgetFundingRate[]>('/api/v2/mix/market/current-fund-rate', {
        productType: 'USDT-FUTURES',
        symbol,
      }),
    ]);

    const ticker = tickersData[0];
    // Default-deny on drift: never silently use a mismatched row (guards against
    // the endpoint changing behavior again).
    if (!ticker || ticker.symbol !== symbol) {
      throw new Error(`BITGET_TICKER_SYMBOL_MISMATCH: requested ${symbol}, got ${ticker?.symbol ?? 'none'} from /api/v2/mix/market/ticker`);
    }
    const fundingRate = fundingData[0]?.fundingRate || '0';
    const oiEntry = oiData.openInterestList?.[0];

    // R2: Bitget funding is per-8h period → annualized = raw × 1095 (8h periods/year)
    // SV-04: default-deny — an invalid markPrice throws (the 3-tier fallback fires)
    // rather than scoring a wrong-but-finite price; non-price fields fall back to a
    // safe neutral 0. Same contract as the aster adapter.
    const fundingRaw = safeUpstreamNum(fundingRate) ?? 0;
    const markPx = safeUpstreamNum(ticker.markPrice);
    if (markPx === null) throw new Error('Bitget getAssetContext: invalid markPrice');
    return {
      coin,
      funding: fundingRaw,
      fundingAnnualized: fundingRaw * 1095,
      openInterest: safeUpstreamNum(oiEntry?.size) ?? 0,
      prevDayPx: safeUpstreamNum(ticker.open24h) ?? 0,
      volume24h: parseFloat(ticker.quoteVolume || '0'),
      oraclePx: markPx,
      markPx,
    };
  }

  async getPredictedFundings(): Promise<FundingData[]> {
    // DECISION-CALL-V1-W1 R3: Bitget joins the funding set. The `tickers` source carried no next
    // funding time (why Bitget was excluded); `current-fund-rate` publishes the rate, the contract's
    // `fundingRateInterval` and `nextUpdate` for the whole USDT book in one call (measured
    // 2026-10-27). Present-but-unreadable interval → NaN (row self-skips); unreadable rate → dropped.
    const data = await bitgetGet<BitgetFundingRate[]>('/api/v2/mix/market/current-fund-rate', {
      productType: 'USDT-FUTURES',
    });

    const out: FundingData[] = [];
    for (const entry of data || []) {
      if (!entry.symbol.endsWith('USDT')) continue;
      const fundingRate = safeUpstreamNum(entry.fundingRate);
      if (fundingRate === null) continue;
      out.push({
        coin: fromBitgetSymbol(entry.symbol),
        venues: [{
          venue: 'BitgetPerp',
          fundingRate,
          nextFundingTime: parseInt(entry.nextUpdate || '0'),
          ...(entry.fundingRateInterval !== undefined
            ? { intervalHours: safeUpstreamNum(entry.fundingRateInterval) ?? NaN }
            : {}),
        }],
      });
    }
    return out;
  }

  /**
   * Settled funding rates from `startTime` on, ascending. Bitget takes no time: it sends the newest rows first, by page
   * number, and keeps 90 days (measured 2027-01-02). One that is cut short holds the newest settlements. A settlement
   * that lands between two pages moves every row by one, so a row can come twice and none is skipped.
   */
  async getFundingHistory(coin: string, startTime: number, opts?: FundingReadOptions): Promise<{ time: number; fundingRate: number }[]> {
    const byTime = new Map<number, number>();
    try {
      const symbol = toBitgetSymbol(coin);
      for (let page = 1, oldest = Infinity; oldest > startTime; page++) {
        if (page > FUNDING_MAX_PAGES) throw new Error(`cut off after ${FUNDING_MAX_PAGES * FUNDING_PAGE_ROWS} settlements`);
        const rows = await bitgetGet<BitgetFundingHistoryEntry[]>('/api/v2/mix/market/history-fund-rate', {
          productType: 'USDT-FUTURES',
          symbol,
          pageSize: FUNDING_PAGE_ROWS,
          pageNo: page,
        });
        if (!Array.isArray(rows)) throw new Error('an answer without a list');
        for (const r of rows) {
          const time = parseInt(r.fundingTime);
          const fundingRate = safeUpstreamNum(r.fundingRate);
          if (time < oldest) oldest = time;
          if (time < startTime) continue;
          if (fundingRate !== null && Number.isFinite(time)) byTime.set(time, fundingRate);
          else if (opts?.strict) throw new Error('a settlement without a time or a rate');
        }
        if (rows.length < FUNDING_PAGE_ROWS) break;
      }
    } catch (err) {
      if (opts?.strict) throw new Error(`Bitget funding history of ${coin}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
    }
    return [...byTime.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([time, fundingRate]) => ({ time, fundingRate }));
  }

  async getCurrentPrice(coin: string, _dex?: DexType): Promise<number | null> {
    try {
      const symbol = toBitgetSymbol(coin);
      // OPS-BITGET-TICKER-SYMBOL-FILTER-W1: singular /ticker (the plural ignores
      // `symbol` → `[0]`=YGGUSDT). Default-deny on a mismatched row.
      const data = await bitgetGet<BitgetTicker[]>('/api/v2/mix/market/ticker', {
        productType: 'USDT-FUTURES',
        symbol,
      });
      const ticker = data[0];
      if (!ticker || ticker.symbol !== symbol) {
        throw new Error(`BITGET_TICKER_SYMBOL_MISMATCH: requested ${symbol}, got ${ticker?.symbol ?? 'none'}`);
      }
      return safeUpstreamNum(ticker.markPrice);
    } catch {
      return null;
    }
  }

  /**
   * DECISION-CALL-V2-W1: the coin's maintenance tiers, for `venue-margin-tiers.ts`. Bands are in USDT
   * (`endUnit` is each band's upper edge, `keepMarginRate` its rate). Every row is identity-checked: a
   * symbol the venue did not echo is refused, never priced.
   */
  async getMarginTiers(coin: string): Promise<MarginTierTable> {
    const symbol = toBitgetSymbol(coin);
    const rows = await bitgetGet<BitgetPositionTier[]>('/api/v2/mix/market/query-position-lever', { symbol, productType: 'USDT-FUTURES' });
    if (!Array.isArray(rows) || rows.some((r) => r.symbol !== symbol)) throw new Error(`BITGET_TIER_SYMBOL_MISMATCH: requested ${symbol}`);
    return {
      unit: 'usd',
      contractValue: null,
      bands: rows
        .map((r) => ({ upTo: safeUpstreamNum(r.endUnit) ?? NaN, rate: safeUpstreamNum(r.keepMarginRate) ?? NaN }))
        .sort((a, b) => a.upTo - b.upTo),
    };
  }

  /** SR-ZONES-W3: the coin's contract tick, from the shared 24 h contracts read; null when unknown or unread. */
  async getPriceTick(coin: string): Promise<number | null> {
    try {
      const ticks = await priceTickCache.get('all');
      return ticks.get(toBitgetSymbol(coin)) ?? null;
    } catch {
      return null;
    }
  }
}
