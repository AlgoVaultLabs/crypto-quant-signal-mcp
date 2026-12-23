/**
 * Hyperliquid adapter — implements ExchangeAdapter for the HL public API.
 * Base URL: https://api.hyperliquid.xyz/info
 * All requests are POST, no auth needed for read endpoints.
 */
import type {
  ExchangeAdapter,
  Candle,
  AssetContext,
  FundingData,
  HLCandle,
  HLMetaAndAssetCtxs,
  HLPredictedFunding,
  DexType,
} from '../../types.js';
import { UpstreamRateLimitError } from '../errors.js';
import { type WeightClass, WeightBudgetSkipError } from '../upstream-weight-budget.js';
import { upstreamFetch, VENUE_FETCH_CONFIGS, safeUpstreamNum } from './_upstream-fetch.js';
import { coalescedCache } from '../coalesced-cache.js';
import type { TradePrint } from '../live-price.js';
import { makeServedIntervalMs } from '../served-interval.js';
import { resolveVenueInterval } from './_interval.js';

const BASE_URL = 'https://api.hyperliquid.xyz/info';
const MAX_RETRIES = 1;

// ── OPS-HL-RATELIMITER-W2: HL `/info` request → rate-limit weight ──
// Source (re-verified 2026-06-04): HL docs "rate-limits-and-user-limits":
//   • "All other documented info requests have weight 20."
//   • candleSnapshot: additional +1 weight per 60 items returned.
//   • fundingHistory class: additional +1 weight per 20 items returned.
//   • weight 2: l2Book, allMids, clearinghouseState, orderStatus,
//     spotClearinghouseState, exchangeStatus.
// `weightHint` is the expected item count (passed by getCandles /
// getFundingHistory). Unknown types default to 20 — never under-count.
const WEIGHT_2_TYPES = new Set([
  'l2Book',
  'allMids',
  'clearinghouseState',
  'orderStatus',
  'spotClearinghouseState',
  'exchangeStatus',
]);
// Conservative fallback when a caller omits weightHint. Real candle/funding
// callers always pass one; this only guards a future caller that forgets.
const DEFAULT_ITEM_HINT = 500;

export function weightFor(body: Record<string, unknown>, weightHint?: number): number {
  const type = typeof body?.type === 'string' ? (body.type as string) : '';
  if (WEIGHT_2_TYPES.has(type)) return 2;
  if (type === 'candleSnapshot') {
    return 20 + Math.ceil((weightHint ?? DEFAULT_ITEM_HINT) / 60);
  }
  if (type === 'fundingHistory') {
    return 20 + Math.ceil((weightHint ?? DEFAULT_ITEM_HINT) / 20);
  }
  return 20; // metaAndAssetCtxs, predictedFundings, and unknown → never under-count
}

// HL candle intervals → ms, for deriving the candleSnapshot weightHint from the
// requested [startTime, now] window (HL returns ~one item per interval bucket).
const INTERVAL_MS: Record<string, number> = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '2h': 7_200_000,
  '4h': 14_400_000,
  '8h': 28_800_000,
  '12h': 43_200_000,
  '1d': 86_400_000,
  '3d': 259_200_000,
  '1w': 604_800_000,
  '1M': 2_592_000_000,
};

/** OPS-SEED-UNSUPPORTED-TF-SKIP-W1: finest base-candle ms HL fetches for `tf` (INTERVAL_MS is already ms). Fully native. */
export const servedIntervalMs = makeServedIntervalMs(INTERVAL_MS, 'ms');

export function expectedCandleItems(
  interval: string,
  startTime: number,
  endTime?: number,
): number | undefined {
  const ms = INTERVAL_MS[interval];
  if (!ms) return undefined; // unknown interval → weightFor falls back to its conservative default
  // OPS-HL-SEED-LOAD-W1: bound by endTime when given (outcome backfill window),
  // else assume to-now. Matches HL's "+1 weight per 60 items RETURNED".
  const upper = endTime ?? Date.now();
  return Math.max(1, Math.ceil((upper - startTime) / ms));
}

/**
 * Budgeted entry point for EVERY HL `/info` POST — the single chokepoint
 * (OPS-HL-RATELIMITER-W2). Reserves the request's weight against the shared
 * cross-process HL weight ledger BEFORE hitting the network, then delegates to
 * the raw fetch. `cls` defaults to the AsyncLocalStorage weight class
 * (`interactive` unless inside `runAsBatch`). Exported so the non-adapter HL
 * callers (seed universe discovery, oi-ranking, exchange-universe, monitor)
 * route through the SAME budget — making "every HL caller is throttled" structural.
 *   - interactive: throws `UpstreamRateLimitError` if over ceiling (→ structured 429).
 *   - batch: waits for the window to roll, else throws `WeightBudgetSkipError`
 *     (caller logs a skip and the next idempotent fire retries).
 */
export async function hlInfoPost<T>(
  body: Record<string, unknown>,
  opts?: { cls?: WeightClass; weightHint?: number },
): Promise<T> {
  // OPS-ADAPTER-RATELIMIT-UNIFY-W1: HL weight (weightFor) + class resolution unchanged;
  // budget acquire (via the registry, passed as weightHint) + 429→typed-no-retry move
  // into the shared upstreamFetch. The in-process metaAndAssetCtxs coalescing (above)
  // is unchanged — it still collapses concurrent callers to one hlInfoPost.
  return upstreamFetch<T>(VENUE_FETCH_CONFIGS.HL, {
    url: BASE_URL,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    weightHint: weightFor(body, opts?.weightHint),
    cls: opts?.cls,
  });
}

// OPS-HL-RATELIMIT-W1 (2026-05-22): per-coin getAssetContext used to issue
// N redundant `metaAndAssetCtxs` fetches per seed fire — each returning the
// same ~230-perp universe payload. At ~weight 20 per call, a 20-coin top-20
// 3m fire burned ~400 weight on identical responses; the 15m HL top-100 fire
// (~230 coins with TradFi) burned ~4600 weight on identical responses. Burst
// stacking across overlapping 1m/3m/5m/15m HL crons pushed peak load to
// ~10x the documented 1200 weight/min/IP budget, triggering intermittent 429
// storms (worst observed fire: 0 seeded, 20 errors at 2026-05-22T06:24 UTC).
// This in-process coalescing cache (60s TTL, dex-keyed) collapses N concurrent
// or near-sequential `metaAndAssetCtxs` callers within ONE node process to a
// single backend fetch. Cross-process coalescing (separate cron-fire node
// processes) is out of scope and deferred to OPS-HL-RATELIMITER-W2.
const META_TTL_MS = 60_000;

function metaCacheKey(dex: DexType): string {
  return dex === 'xyz' ? 'xyz' : 'standard';
}

// OPS-HL-CACHE-STAMPEDE-GENERATOR-W1 C2: the single-flight + 60s-TTL coalescing that
// lived in the metaCache/metaInflight maps now routes through the shared
// `coalescedCache` primitive. BYTE-EQUIVALENT: single-flight per dex key, 60s TTL,
// throw-on-error (staleOk=false, negativeTtlMs=0 → no stale-serve, no negative memo —
// meta already can't stampede thanks to its single-flight), budget `acquire` called
// exactly once per real fetch (inside hlInfoPost, unchanged).
const metaCacheImpl = coalescedCache<unknown>({
  load: (key) => {
    const body: Record<string, unknown> = { type: 'metaAndAssetCtxs' };
    if (key === 'xyz') body.dex = 'xyz';
    return hlInfoPost<unknown>(body);
  },
  ttlMs: META_TTL_MS,
  staleOk: false,
  negativeTtlMs: 0,
});

function getMetaAndAssetCtxsCoalesced<T>(dex: DexType): Promise<T> {
  return metaCacheImpl.get(metaCacheKey(dex)) as Promise<T>;
}

/**
 * Test-only reset of the adapter's metaAndAssetCtxs coalescing cache — and of the market listing DERIVED from
 * it, so a case never resolves against the previous case's universe.
 * Production code MUST NOT call this — used by unit tests to isolate cases.
 */
export function _resetHyperliquidMetaCache(): void {
  metaCacheImpl._clear();
  universeCache._clear();
  lastUniverseLoadError = null;
  startHourCache._clear();
  starts.clear();
  startHourErrors.clear();
  named = null;
  lastUnnamedReported = '';
}

// ── OPS-CANDLE-REQUEST-OWNER-DERIVATION-W1 CH1: the adapter names the Hyperliquid market ──
//
// Every per-coin HL request names a MARKET, and the market is Hyperliquid's to own: a HIP-3 perp on dex `xyz` is
// `xyz:<coin>`, a standard perp is `<coin>`, and HL answers the wrong one with HTTP 500 (measured 2026-10-18:
// `xyz:SPCX` 200 / `SPCX` 500). Until this wave twelve call sites chose the market themselves — four from the static
// seed behind `getDexForCoin` (which missed 75 of HL's 136 xyz markets), five not at all — so every
// process that had not happened to load HL's live list asked for the standard market, and ~2.7k published signals
// on 8 xyz coins went unfilled for five months. The resolver below is the ONE derivation: callers name the coin, the
// adapter names the market from HL's own `meta`, and a coin HL lists nowhere gets no request.
//
// Properties, each pinned in tests/unit/hl-market-resolution.test.ts:
//   - SOURCE: HL's own universes (`metaAndAssetCtxs`, standard + dex xyz), read through the coalesced meta cache
//     above, so a server that is already reading meta every 60 s pays nothing extra. A future HIP-3 dex is one entry
//     in HL_MARKET_DEXES. A request carries the name HL lists, verbatim and case-sensitive (`kPEPE` is served, `KPEPE`
//     is HTTP 500), however the caller spells the coin. Delisted markets stay listed — HL still serves their candles
//     (MATIC 1d, 200).
//   - FRESHNESS: single-flight, re-read once it is 8 min old, so a caller that asks every minute never holds one past
//     HL_MARKET_TTL_MS; on a failed re-read the last listing is served for ≤ 24 h.
//   - FAIL-CLOSED: no listing ever loaded (or the last one > 24 h old) and a failed load → a typed error and NO
//     request — never a default market. Our own rate limiting keeps its type (WeightBudgetSkipError /
//     UpstreamRateLimitError), because every consumer already treats it as "not the row's fault, retry"; anything
//     else becomes HlMarketUnavailableError. A failed load is memoised for ~30 s so a script iterating thousands of
//     rows cannot stampede HL with listing reads. A payload with no universe is a FAILED load, never "nothing listed".
//   - ONE NAME, ONE CONTRACT (OPS-ASSET-CLASS-TOTALITY-W2 CH1). HL lists `STX` twice: the coin, and since 2026-12-09
//     a stock on dex xyz. `buildHlMarketListing` alone turns a market into a name, and every reader takes it from there:
//       · a market claims its wire name in upper case, without the dex prefix: `kPEPE` is KPEPE, as the scan calls it;
//       · a name one market claims is that market's, delisted or not (its past rows mean that contract);
//       · a name two markets claim stays with the one that started first;
//       · a younger xyz market is served as `<NAME>STOCK`, unless a market already claims that; a younger standard
//         market gets no name. Whatever is left without one is reported in `unnamed`, with the reason, and never served;
//       · until it is known which did, neither is served (HlMarketAmbiguousError). Never a guess.
//     Which started first: a coin HL listed before its stock dexes went live is older than any stock, and of two such
//     coins the one listed first is; nothing is read for them. For a later coin it is the older first funding record,
//     which HL writes at every full hour from the start on.
//     The first bar can't tell: 6 of the 18 coins HL listed since then have bars from 33 to 999 days before their start,
//     without a trade in them. No record is an answer too (HL has an HTTP 500 for a market it doesn't know), once HL says
//     it twice: a market that trades has its first record coming at the next full hour, so the one in service keeps the
//     name from the other's first minute; a market HL flags `isDelisted` has not started, and is the youngest: dex xyz
//     lists stocks ahead under that flag, xyz:IBIDEN for 168 days (all measured 2026-12-22). "Not started" counts only
//     while HL flags the market: once it trades its start is open again, or of two that started in one hour the one read
//     first would keep the name. A first funding record never changes, so it is read once per process, and for shared
//     names only.
//     A LOOK (OPS-VENUE-NAME-REACH-W1 CH1). A market seen not started, or missing from the last list of its dex, started
//     after that moment. So a rival whose own first record is older keeps the name while HL does not answer for the
//     newcomer: without it one newcomer left both names refused for as long as HL's record reads failed. HL's record
//     decides as soon as it is read, and no caller waits for that. A list that failed is no look, and one that came
//     half-filled makes nobody new (`HL_LIST_GROWTH_MAX`); two that may have started in one hour are refused as before,
//     and a restart forgets every look.
const HL_MARKET_DEXES: readonly DexType[] = ['standard', 'xyz'];
/** How long a listing may be relied on as HL's current one. */
export const HL_MARKET_TTL_MS = 10 * 60_000;
const HL_MARKET_REFRESH_MS = 0.8 * HL_MARKET_TTL_MS;
const HL_MARKET_MAX_STALE_MS = 24 * 3_600_000;
const HL_MARKET_NEGATIVE_TTL_MS = 30_000;
const HL_MARKET_LISTING_KEY = 'all';
/**
 * How many coins HL listed before its stock dexes went live on 2025-10-13. A coin's position in HL's list is its asset
 * id, so it never moves: the last coin before that day is MET (position 216, 2025-10-10), the next is MEGA (2025-10-22).
 */
const HL_COINS_BEFORE_STOCKS = 217;
/**
 * A list that is longer than the last one by more than this shows that the last one came half-filled, so nobody in it
 * counts as new. Too small a number only refuses a shared name until HL answers for the newcomer; too large a one gives
 * the name to the wrong market.
 */
const HL_LIST_GROWTH_MAX = 20;
/** The records one `fundingHistory` answer holds, oldest first. */
const HL_FUNDING_PAGE = 500;
const HOUR_MS = 3_600_000;
/** How long after a full hour its record may still be missing: HL writes it some seconds later. */
const HL_RECORD_LAG_MS = 60_000;

/** HL lists the coin in none of its perp universes, so no request is sent. */
export class HlMarketNotListedError extends Error {
  readonly code = 'HL_MARKET_NOT_LISTED' as const;
  readonly coin: string;
  constructor(coin: string) {
    super(`${coin} not found on Hyperliquid`);
    this.coin = coin;
    Object.setPrototypeOf(this, HlMarketNotListedError.prototype);
  }
}

/** HL's market listing could not be loaded and none ≤ 24 h old exists: the market is unknown, so nothing is requested. */
export class HlMarketUnavailableError extends Error {
  readonly code = 'HL_MARKET_UNAVAILABLE' as const;
  constructor(cause: unknown, staleSinceMs: number | null = null) {
    const why = cause instanceof Error ? cause.message : cause == null ? 'no listing loaded' : String(cause);
    const age = staleSinceMs === null ? '' : `; last listing loaded ${new Date(staleSinceMs).toISOString()}`;
    super(`Hyperliquid market listing unavailable (${why})${age}`, { cause });
    Object.setPrototypeOf(this, HlMarketUnavailableError.prototype);
  }
}

/** Two HL markets claim the name and their ages are not both known, or are equal; the resolver refuses to pick. */
export class HlMarketAmbiguousError extends Error {
  readonly code = 'HL_MARKET_AMBIGUOUS' as const;
  readonly coin: string;
  constructor(coin: string) {
    super(`${coin} is listed in more than one Hyperliquid universe; refusing to choose a market`);
    this.coin = coin;
    Object.setPrototypeOf(this, HlMarketAmbiguousError.prototype);
  }
}

/** A coin resolved to the market HL lists it under: `market` is the wire name a request carries. */
export interface HlMarket {
  coin: string;
  market: string;
  dex: DexType;
}

/** One HL perp market: the wire name its requests carry, and its dex. */
export interface HlMarketRow {
  market: string;
  dex: DexType;
  /** HL's `isDelisted`: it does not trade. It is closed, or HL has listed it and not started it yet. */
  delisted: boolean;
}
/** A market served under no name, the name it claims, and why it does not get it. */
export interface HlUnnamedMarket extends HlMarketRow {
  name: string;
  reason: 'age_unread' | 'same_age' | 'stock_name_taken' | 'younger_standard';
}
/** HL's markets by name: one name, one contract. */
export interface HlMarketListing {
  /** When HL was read for it. */
  loadedAt: number;
  /** name → the one market it means. */
  markets: ReadonlyMap<string, HlMarketRow>;
  /** market → the name it is served under. */
  names: ReadonlyMap<string, string>;
  /** Refused name → the markets whose ages would settle it (the shared name, and the STOCK name at stake). */
  ambiguous: ReadonlyMap<string, readonly HlMarketRow[]>;
  unnamed: readonly HlUnnamedMarket[];
  /** The markets whose first record is still to be read: those of a refused name, and a newcomer a look keeps off one. */
  unread: readonly HlMarketRow[];
}
/** What HL lists per dex, before any market has a name. `position` is the market's place in HL's own list. */
type HlUniverseRow = { name: string; delisted: boolean; position: number };
type HlUniverse = { dex: DexType; markets: readonly HlUniverseRow[] };
interface HlUniverses {
  loadedAt: number;
  /** `length`: the entries of HL's list, those that cannot be read too. */
  byDex: readonly (HlUniverse & { length: number })[];
}
/**
 * The hours between which a market's first funding record falls: one hour once HL has said it, an open end while it has
 * not. `notStarted`: HL has no record of it, which holds for as long as HL flags the market.
 */
interface HlStart { from: number; to: number; notStarted?: boolean }
const UNREAD: HlStart = { from: 1, to: Infinity };
const NOT_STARTED: HlStart = { from: Infinity, to: Infinity };

/** The name a market claims: its wire name without the dex prefix, in upper case. The one place that takes a prefix off. */
export function hlClaimedName(market: string): string {
  const name = market.toUpperCase();
  const dex = HL_MARKET_DEXES.find((d) => name.startsWith(`${d.toUpperCase()}:`));
  return dex === undefined ? name : name.slice(dex.length + 1);
}

/** Pure: HL's per-dex universes + what is known of the markets' starts → one name per market, by the rules above. */
export function buildHlMarketListing(
  universes: readonly HlUniverse[],
  loadedAt: number,
  starts: ReadonlyMap<string, HlStart>,
): HlMarketListing {
  // A request carries the wire name and nothing else, so one wire name is one market however often it is listed.
  const rows = new Map<string, HlMarketRow>();
  const beforeStocks = new Map<string, number>(); // a coin from before the stock dexes → its place in HL's list
  for (const { dex, markets: listed } of universes) {
    for (const m of listed) {
      if (!rows.has(m.name)) rows.set(m.name, { market: m.name, dex, delisted: m.delisted });
      if (dex === 'standard' && m.position < HL_COINS_BEFORE_STOCKS && !beforeStocks.has(m.name)) beforeStocks.set(m.name, m.position);
    }
  }
  const claims = new Map<string, HlMarketRow[]>();
  for (const row of rows.values()) {
    const name = hlClaimedName(row.market);
    claims.set(name, [...(claims.get(name) ?? []), row]);
  }

  /** A coin from before the stock dexes started before any hour HL has a record of, in the order of HL's list. */
  const startOf = (r: HlMarketRow): HlStart => {
    const place = beforeStocks.get(r.market);
    if (place !== undefined) return { from: place - HL_COINS_BEFORE_STOCKS, to: place - HL_COINS_BEFORE_STOCKS };
    const start = starts.get(r.market) ?? UNREAD;
    return start.notStarted && r.delisted ? NOT_STARTED : start;
  };

  const markets = new Map<string, HlMarketRow>();
  const names = new Map<string, string>();
  const ambiguous = new Map<string, readonly HlMarketRow[]>();
  const unnamed: HlUnnamedMarket[] = [];
  const unread: HlMarketRow[] = [];
  const give = (name: string, row: HlMarketRow): void => {
    markets.set(name, row);
    names.set(row.market, name);
  };
  /** Gives `name` to the one of `rivals` that started before all the others, or refuses it. */
  const settle = (name: string, rivals: readonly HlMarketRow[]): HlMarketRow | undefined => {
    const holder = rivals.find((r) => rivals.every((o) => o === r || startOf(r).to < startOf(o).from));
    const open = rivals.filter((r) => r !== holder && startOf(r).to === Infinity && startOf(r).from < Infinity);
    if (holder) {
      give(name, holder);
      if (startOf(holder).to > 0) unread.push(...open); // a look alone keeps the name: these starts are still to be read
      return holder;
    }
    for (const r of rivals) unnamed.push({ ...r, name: hlClaimedName(r.market), reason: open.length > 0 ? 'age_unread' : 'same_age' });
    ambiguous.set(name, rivals);
    unread.push(...rivals);
    return undefined;
  };
  for (const [name, rivals] of claims) {
    const stockName = `${name}STOCK`;
    const holder = settle(name, rivals);
    if (!holder) {
      if (!claims.has(stockName)) ambiguous.set(stockName, rivals);
      continue;
    }
    const stocks: HlMarketRow[] = [];
    for (const r of rivals) {
      if (r === holder) continue;
      if (r.dex === 'standard') unnamed.push({ ...r, name, reason: 'younger_standard' });
      else if (claims.has(stockName)) unnamed.push({ ...r, name, reason: 'stock_name_taken' });
      else stocks.push(r);
    }
    if (stocks.length === 0) continue;
    const stock = settle(stockName, stocks); // two stocks whose names differ in case alone: the same rule
    if (stock) for (const r of stocks) if (r !== stock) unnamed.push({ ...r, name, reason: 'stock_name_taken' });
  }
  return { loadedAt, markets, names, ambiguous, unnamed, unread };
}

/** The well-formed rows of one HL `universe` array. */
function universeRows(universe: unknown): HlUniverseRow[] {
  return (Array.isArray(universe) ? (universe as Array<{ name?: unknown; isDelisted?: unknown } | null>) : [])
    .flatMap((a, position) => (typeof a?.name === 'string' && a.name !== '' ? [{ name: a.name, delisted: a.isDelisted === true, position }] : []));
}

let lastUniverseLoadError: unknown = null;

/**
 * What a list that was just read says about starts: who is new in it, and who still has not started. HL only adds at the
 * end of a list, so a market beyond the end of the last one was not in it, unless that one came half-filled. Every
 * market seen is kept, so one that a short list leaves out for a while is no newcomer later.
 */
function noteLook(before: HlUniverses | null, now: HlUniverses): void {
  for (const { dex, markets, length } of now.byDex) {
    const last = before?.byDex.find((u) => u.dex === dex)?.length ?? Infinity;
    const end = length - last > HL_LIST_GROWTH_MAX ? Infinity : last;
    for (const m of markets) {
      const known = starts.get(m.name);
      if (!known) {
        starts.set(m.name, { from: before && m.position >= end ? recordAfter(before.loadedAt) : 1, to: Infinity });
      } else if (known.notStarted) {
        starts.set(m.name, m.delisted ? { ...known, from: recordAfter(now.loadedAt) } : { from: known.from, to: Infinity });
      }
    }
  }
}

async function loadHlUniverses(): Promise<HlUniverses> {
  const before = universeCache._getState(HL_MARKET_LISTING_KEY)?.value ?? null; // the last look
  try {
    const byDex = await Promise.all(
      HL_MARKET_DEXES.map(async (dex) => {
        const raw = await getMetaAndAssetCtxsCoalesced<[HLMetaAndAssetCtxs['meta'], unknown] | null>(dex);
        const universe: unknown = Array.isArray(raw) ? raw[0]?.universe : undefined;
        const markets = universeRows(universe);
        if (markets.length === 0) throw new Error(`Hyperliquid metaAndAssetCtxs(${dex}) returned no universe`);
        return { dex, markets, length: (universe as unknown[]).length };
      }),
    );
    lastUniverseLoadError = null;
    // The meta cache may answer from up to 60 s ago; the listing is as old as the older read behind it.
    const readAt = HL_MARKET_DEXES.map((dex) => metaCacheImpl._getState(metaCacheKey(dex))?.ts || Date.now());
    const universes: HlUniverses = { byDex, loadedAt: Math.min(...readAt) };
    noteLook(before, universes);
    return universes;
  } catch (err) {
    lastUniverseLoadError = err;
    throw err;
  }
}

/** `null` is the negative-memo cell a failed load leaves behind; the failure itself is in lastUniverseLoadError. */
const universeCache = coalescedCache<HlUniverses | null>({
  load: () => loadHlUniverses(),
  ttlMs: HL_MARKET_REFRESH_MS,
  staleOk: true,
  fallback: () => null,
  negativeTtlMs: HL_MARKET_NEGATIVE_TTL_MS,
});

const isOwnLimiter = (err: unknown): err is Error => err instanceof WeightBudgetSkipError || err instanceof UpstreamRateLimitError;

function marketUnavailable(staleSinceMs: number | null): Error {
  const cause = lastUniverseLoadError;
  return isOwnLimiter(cause) ? cause : new HlMarketUnavailableError(cause, staleSinceMs);
}

async function hlUniverses(): Promise<HlUniverses> {
  const u = await universeCache.get(HL_MARKET_LISTING_KEY);
  if (u === null) throw marketUnavailable(null);
  if (Date.now() - u.loadedAt > HL_MARKET_MAX_STALE_MS) throw marketUnavailable(u.loadedAt);
  return u;
}

let named: { universes: HlUniverses; listing: HlMarketListing } | null = null;

/** Market → what is known of its first funding record, from HL's answer (`readStartHours`) or from a look (`noteLook`). */
const starts = new Map<string, HlStart>();
/** The first full hour whose record may go to a market that had none, or had not started, at `ms`. */
const recordAfter = (ms: number): number => Math.floor((ms - HL_RECORD_LAG_MS) / HOUR_MS) + 1;
/** What the last failed read said, by `startHourKey` like the answers. */
const startHourErrors = new Map<string, unknown>();
/** How a market is asked for its first record depends on HL's flag, so the flag is part of the key. */
const startHourKey = (r: HlMarketRow): string => JSON.stringify([r.market, r.delisted]);
/** HL has no funding record of the market, as of `askedAt`: the moment it was asked for the second time. */
class NoRecordYet extends Error {
  constructor(readonly askedAt: number) {
    super('Hyperliquid has no funding record of this market');
  }
}

async function fundingTimes(market: string, startTime: number, atMost: number): Promise<number[]> {
  const records = await hlInfoPost<Array<{ time?: number } | null> | null>(
    { type: 'fundingHistory', coin: market, startTime },
    { weightHint: atMost },
  );
  if (!Array.isArray(records)) throw new Error(`Hyperliquid fundingHistory(${market}) returned no list`);
  return records.map((r) => Number(r?.time));
}

const startHourCache = coalescedCache<number | null>({
  load: async (key) => {
    const [market, delisted] = JSON.parse(key) as [market: string, delisted: boolean];
    try {
      const times = await fundingTimes(market, 0, HL_FUNDING_PAGE);
      if (times.length === 0) {
        const askedAt = Date.now();
        // A market HL flags is asked from time 0 again: a closed one still gets hourly records, but HL's docs promise none.
        const again = delisted ? fundingTimes(market, 0, HL_FUNDING_PAGE) : fundingTimes(market, askedAt - 3 * HOUR_MS, 3);
        if ((await again).length === 0) throw new NoRecordYet(askedAt);
      }
      const hour = Math.floor(Math.min(...times) / HOUR_MS); // a record is stamped some milliseconds past its hour
      if (!(hour > 0) || hour === Infinity) throw new Error(`Hyperliquid fundingHistory(${market}) returned no first record`);
      return hour;
    } catch (err) {
      startHourErrors.set(key, err);
      throw err;
    }
  },
  ttlMs: Infinity,
  staleOk: false,
  fallback: () => null,
  negativeTtlMs: HL_MARKET_NEGATIVE_TTL_MS,
});

/**
 * Have the first records of `rows` read, of all the markets that claim a name at once. Never throws: a market that cannot
 * be read keeps the look that was had of it, and nothing else. Without a record, a market that does not trade has not
 * started, and one that trades has its first one coming at the next full hour. That hour is counted once for all of them,
 * from the start of this call or the oldest "no record" it uses: one is kept for up to 36 s, and HL may have written the
 * record since. In the first minute of an hour the record of that hour may still be coming, so the start stays open by one.
 */
async function readStartHours(rows: readonly HlMarketRow[]): Promise<void> {
  const calledAt = Date.now();
  const read = await Promise.all(rows.map((r) => startHourCache.get(startHourKey(r))));
  const why = rows.map((r, i) => (read[i] === null ? startHourErrors.get(startHourKey(r)) : null));
  const asOf = Math.min(calledAt, ...why.flatMap((e) => (e instanceof NoRecordYet ? [e.askedAt] : [])));
  rows.forEach((r, i) => {
    const hour = read[i];
    const noRecord = why[i] instanceof NoRecordYet;
    const was = starts.get(r.market) ?? UNREAD;
    const from = noRecord ? recordAfter(asOf) : was.from;
    const now: HlStart = hour !== null ? { from: hour, to: hour }
      : !noRecord ? { from, to: Infinity }
        : r.delisted ? { from, to: Infinity, notStarted: true }
          : { from, to: Math.floor(calledAt / HOUR_MS) + 1 };
    if (now.from === was.from && now.to === was.to && now.notStarted === was.notStarted) return;
    starts.set(r.market, now);
    named = null; // the names follow from the starts
  });
}

/** The names as they stand: a function of the last universes and of what is known of the starts, derived once per change. */
function nameHlMarkets(universes: HlUniverses): HlMarketListing {
  if (named === null || named.universes !== universes) {
    named = { universes, listing: buildHlMarketListing(universes.byDex, universes.loadedAt, starts) };
  }
  return named.listing;
}

let lastUnnamedReported = '';

/** One log line whenever the set of markets served under no name changes. */
function reportUnnamed(listing: HlMarketListing): void {
  const line = listing.unnamed.map((u) => `${u.market} (${u.reason})`).join(', ');
  if (line !== lastUnnamedReported && line !== '') console.warn(`[hl-market] served under no name: ${line}`);
  lastUnnamedReported = line;
}

/**
 * HL's markets by name, with the ages its shared names need. Rejects like `resolveHlMarket` when no listing
 * ≤ 24 h old can be had; an age that cannot be read only leaves its own names out.
 */
export async function listHlMarkets(): Promise<HlMarketListing> {
  const universes = await hlUniverses();
  await readStartHours(nameHlMarkets(universes).unread);
  const listing = nameHlMarkets(universes);
  reportUnnamed(listing);
  return listing;
}

/** The last listing this process loaded, however old: from memory, no request, no wait. Null before the first load. */
export function readHlMarketListing(): HlMarketListing | null {
  const universes = universeCache._getState(HL_MARKET_LISTING_KEY)?.value;
  return universes ? nameHlMarkets(universes) : null;
}

/**
 * The same names from ONE request, for the asset-class warm: every seeder process runs it (2,879 a day, up to 7 in a
 * minute) and the regime sampler is held to one HL call per run, so it never starts an age read (weight 45 each).
 * A shared name this process has not settled yet has no name here; the warm's evidence from other exchanges covers it.
 */
export async function fetchHlMarketListing(): Promise<HlMarketListing> {
  const metas = await hlInfoPost<Array<{ universe?: unknown } | null> | null>({ type: 'allPerpMetas' });
  const rows = (Array.isArray(metas) ? metas : []).flatMap((m) => universeRows(m?.universe));
  const byDex = HL_MARKET_DEXES.map((dex) => {
    const markets = rows.filter((r) => (dex === 'standard' ? !r.name.includes(':') : r.name.startsWith(`${dex}:`)));
    if (markets.length === 0) throw new Error(`Hyperliquid allPerpMetas returned no ${dex} universe`);
    return { dex, markets };
  });
  return buildHlMarketListing(byDex, Date.now(), starts);
}

/**
 * The market HL lists `coin` under, however the caller spells it, or null when no HL market carries that name. Throws
 * HlMarketUnavailableError (or our own rate-limit error) when no listing ≤ 24 h old can be had, and HlMarketAmbiguousError
 * for a shared name whose ages cannot be read or are equal. Every per-coin request in this adapter goes through here.
 */
export async function resolveHlMarket(coin: string): Promise<HlMarket | null> {
  const name = coin.toUpperCase();
  const universes = await hlUniverses();
  const rivals = nameHlMarkets(universes).ambiguous.get(name);
  if (rivals) await readStartHours(rivals);
  const listing = nameHlMarkets(universes);
  if (rivals && listing.ambiguous.has(name)) {
    const unread = rivals.filter((r) => (starts.get(r.market) ?? UNREAD).to === Infinity).map((r) => startHourErrors.get(startHourKey(r)));
    throw unread.find(isOwnLimiter) ?? new HlMarketAmbiguousError(coin);
  }
  const m = listing.markets.get(name);
  return m ? { coin, market: m.market, dex: m.dex } : null;
}

// ── OPS-HL-INTERACTIVE-STARVATION-W1 CH2: the same treatment for `predictedFundings` ──
//
// WHY THIS IS THE LEVER, measured rather than preferred. `get_market_regime` calls
// `getPredictedFundings()` on EVERY invocation at EVERY venue (`get-market-regime.ts:311-313`),
// and it was the ONE HL call in that path still going direct to `hlInfoPost` while its neighbour
// `metaAndAssetCtxs` had been coalesced since OPS-HL-RATELIMIT-W1. At weight 20 (`weightFor`:
// "metaAndAssetCtxs, predictedFundings, and unknown → never under-count") that is 20 of the ~41
// weight a default 4h/HL regime call spends — roughly HALF, on a payload identical for every
// caller.
//
// THE ALTERNATIVE WAS MEASURED AND REJECTED. Raising the interactive reserve cannot fix this:
// HL_WEIGHT_CEILING is 1150 against HL's documented 1200/min/IP, so only 50 wt/min is
// unallocated — reserve 450→500 is +11%, taking ~10.9 calls/min to ~12, against bursts measured
// at up to 106 throws in a SINGLE minute (2026-08-16). Taking the rest from batch is forbidden:
// batch is compliant, 0 breaches in 222 closed windows. Coalescing REDUCES DEMAND rather than
// reallocating a fixed budget, which is why it wins even where a reserve bump would fit.
//
// OUTPUT IDENTITY IS STRUCTURAL, NOT MERELY ASSERTED. `predictedFundings` takes NO parameters and
// returns the whole perp universe, so every caller already receives the same payload — there is no
// per-caller dimension that could be baked into a cached cell (the hazard the "value varying along
// a dimension absent from the cache key" rule names). Funding also moves far slower than the mark
// prices the 60 s meta TTL already covers, so this TTL is strictly safer than one already ratified
// in this same file.
//
// The RAW payload is cached and mapped per caller, deliberately: caching the mapped array would
// hand ONE array object to N callers, and a shared mutable result buys nothing here. Mapping ~230
// entries in-process is free next to a 20-weight network call.
//
// Same knobs as meta, for the same reasons. `staleOk: false` + `negativeTtlMs: 0` mean a refusal is
// NOT memoised, so the next call retries instead of inheriting a 60 s-old failure. Serving a stale
// funding payload through an upstream refusal would serve the customer better, but it CHANGES the
// response in the degraded case — out of scope for a chapter whose gate is output identity.
// Recorded as a follow-on candidate rather than silently taken.
const PREDICTED_FUNDINGS_TTL_MS = 60_000;

// `predictedFundings` accepts no arguments, so there is exactly ONE cell. The key is a constant
// rather than a dex or coin — inventing a dimension the endpoint does not have would fragment the
// cache and quietly restore the per-caller fetch this exists to remove.
const PREDICTED_FUNDINGS_KEY = 'all';

const predictedFundingsCacheImpl = coalescedCache<HLPredictedFunding[]>({
  load: () => hlInfoPost<HLPredictedFunding[]>({ type: 'predictedFundings' }),
  ttlMs: PREDICTED_FUNDINGS_TTL_MS,
  staleOk: false,
  negativeTtlMs: 0,
});

/**
 * Test-only reset of the adapter's predictedFundings coalescing cache.
 * Production code MUST NOT call this — used by unit tests to isolate cases.
 */
export function _resetHyperliquidPredictedFundingsCache(): void {
  predictedFundingsCacheImpl._clear();
}

// OPS-ADAPTER-RATELIMIT-UNIFY-W1: the raw `hlPost` POST/retry/429 loop was retired —
// hlInfoPost now routes through the shared `upstreamFetch` (VENUE_FETCH_CONFIGS.HL).

/** One `recentTrades` row (live-verified 2026-10-24: coin, side, px, sz, time ms, hash, tid, users). */
interface HLRecentTrade { px: string; time: number }

/**
 * OPS-SERVED-CANDLE-TRUTH-W1 CH3a-R2 (Cowork Q14): the market's most recent trades, `{type:'recentTrades'}` (weight 20,
 * weightFor's default; HL answers the newest 10). Read ONLY by the contiguity canary, on a trade-gated short head, so
 * live-price.ts formingHeadVerdict can tell a bar that has not traded yet from a missing one. Never on a served path.
 * The market is resolved like every per-coin request here; a coin HL lists nowhere answers [].
 */
export async function getHlRecentTrades(coin: string): Promise<TradePrint[]> {
  const market = await resolveHlMarket(coin);
  if (market === null) return [];
  const raw = await hlInfoPost<HLRecentTrade[]>({ type: 'recentTrades', coin: market.market });
  return (Array.isArray(raw) ? raw : []).flatMap((t) => {
    const price = safeUpstreamNum(t.px);
    return price === null || !Number.isFinite(t.time) ? [] : [{ price, atMs: t.time }];
  });
}

export class HyperliquidAdapter implements ExchangeAdapter {
  getName(): string {
    return 'Hyperliquid';
  }

  // `_dex` (here and below) is part of the shared ExchangeAdapter signature and is IGNORED: the market is HL's to
  // name, resolved per request by resolveHlMarket (OPS-CANDLE-REQUEST-OWNER-DERIVATION-W1). No caller chooses it.
  async getCandles(coin: string, interval: string, startTime: number, _dex?: DexType, endTime?: number): Promise<Candle[]> {
    // HL's token IS the timeframe, so the lookup only refuses one HL does not serve — before the market listing read.
    resolveVenueInterval(INTERVAL_MS, interval, 'HL');
    const market = await resolveHlMarket(coin);
    if (market === null) return []; // HL lists the coin nowhere: no request, an empty series
    // OPS-HL-SEED-LOAD-W1: bound the fetch with endTime when given. Outcome
    // backfill needs only [signalTime, signalTime+(evalCount+buffer)·candleMs];
    // without endTime HL returns [startTime, now] (~5000 candles → weight ~104).
    // HL candleSnapshot honors req.endTime (live-verified: 11 candles bounded vs 101 to-now).
    const req: Record<string, unknown> = { coin: market.market, interval, startTime };
    if (endTime !== undefined) req.endTime = endTime;
    const raw = await hlInfoPost<HLCandle[]>(
      { type: 'candleSnapshot', req },
      { weightHint: expectedCandleItems(interval, startTime, endTime) },
    );
    // SV-04: drop a candle whose OHLC does not parse strictly rather than emit a
    // NaN/wrong-but-finite price into the signal engine.
    return (raw || []).flatMap(c => {
      const open = safeUpstreamNum(c.o);
      const high = safeUpstreamNum(c.h);
      const low = safeUpstreamNum(c.l);
      const close = safeUpstreamNum(c.c);
      if (open === null || high === null || low === null || close === null) return [];
      return [{
        open, high, low, close,
        volume: parseFloat(c.v),
        time: c.t,
      }];
    });
  }

  async getAssetContext(coin: string, _dex?: DexType): Promise<AssetContext> {
    const market = await resolveHlMarket(coin);
    if (market === null) throw new HlMarketNotListedError(coin);
    // OPS-HL-RATELIMIT-W1: route through the in-process coalescing cache so
    // N per-coin callers within a seed fire share one backend fetch (60s TTL).
    const raw = await getMetaAndAssetCtxsCoalesced<
      [HLMetaAndAssetCtxs['meta'], HLMetaAndAssetCtxs['assetCtxs']]
    >(market.dex);
    const meta = raw[0];
    const ctxs = raw[1];
    // The resolved market is HL's own universe name (an xyz name carries its 'xyz:' prefix).
    const idx = meta.universe.findIndex(a => a.name === market.market);
    if (idx === -1) throw new HlMarketNotListedError(coin); // delisted from the payload since the listing was read
    const ctx = ctxs[idx];
    // R2: HL funding is per-1h period → annualized = raw × 8760 (1h periods/year)
    // SV-04: default-deny — an invalid markPx throws (the 3-tier fallback fires)
    // rather than scoring a wrong-but-finite price; non-price fields fall back to a
    // safe neutral 0. Same contract as the aster adapter.
    const fundingRaw = safeUpstreamNum(ctx.funding) ?? 0;
    const markPx = safeUpstreamNum(ctx.markPx);
    if (markPx === null) throw new Error('Hyperliquid getAssetContext: invalid markPx');
    return {
      coin,
      funding: fundingRaw,
      fundingAnnualized: fundingRaw * 8760,
      openInterest: safeUpstreamNum(ctx.openInterest) ?? 0,
      prevDayPx: safeUpstreamNum(ctx.prevDayPx) ?? 0,
      volume24h: parseFloat(ctx.dayNtlVlm || '0'),
      oraclePx: safeUpstreamNum(ctx.oraclePx) ?? markPx,
      markPx,
    };
  }

  async getPredictedFundings(): Promise<FundingData[]> {
    // OPS-HL-INTERACTIVE-STARVATION-W1 CH2: route through the in-process coalescing cache so a
    // burst of concurrent `get_market_regime` callers shares ONE backend fetch (60s TTL) instead
    // of spending 20 weight each on the identical universe payload. The mapping below runs
    // per caller, so each receives its own array. See the block beside the cache for why
    // this is the lever and why a larger reserve is not.
    const raw = await predictedFundingsCacheImpl.get(PREDICTED_FUNDINGS_KEY);
    // HL's feed names markets. A row carries our name for one (`KPEPE`), as the scan does, and a market without a name
    // has no row. The names come from memory, so this asks HL nothing; a market the last listing doesn't know has the
    // name it claims, unless that is another's.
    const listing = readHlMarketListing();
    const nameOf = (market: string): string | undefined => {
      const claimed = hlClaimedName(market);
      return listing?.markets.has(claimed) || listing?.ambiguous.has(claimed) ? listing.names.get(market) : claimed;
    };
    return raw.map(entry => ({
      coin: nameOf(entry[0]),
      venues: (entry[1] || [])
        .filter(([, data]) => data != null && data.fundingRate != null)
        // Item 5: reject an unparseable rate instead of silently converting to 0.
        // DECISION-CALL-V1-W1 R4: carry the contract's `fundingIntervalHours` as `intervalHours` when
        // the entry publishes one (present but unreadable → NaN, so the row self-skips downstream);
        // absent → no key, and the reader falls back to the venue's declared cadence.
        .map(([venue, data]) => ({
          venue,
          fundingRate: safeUpstreamNum(data.fundingRate),
          nextFundingTime: data.nextFundingTime ?? 0,
          ...(data.fundingIntervalHours !== undefined
            ? { intervalHours: safeUpstreamNum(data.fundingIntervalHours) ?? NaN }
            : {}),
        }))
        .filter((v): v is FundingData['venues'][number] => v.fundingRate !== null),
    })).filter((f): f is FundingData => f.coin !== undefined);
  }

  /**
   * Fetch historical HL funding rates for conviction scoring.
   * Returns hourly funding records for the given coin.
   * HL endpoint: { type: 'fundingHistory', coin, startTime }
   */
  async getFundingHistory(coin: string, startTime: number): Promise<{ time: number; fundingRate: number }[]> {
    try {
      const market = await resolveHlMarket(coin);
      if (market === null) return []; // HL lists the coin nowhere: no request
      const raw = await hlInfoPost<{ time: number; coin: string; fundingRate: string; premium: string }[]>(
        { type: 'fundingHistory', coin: market.market, startTime },
        { weightHint: Math.max(1, Math.ceil((Date.now() - startTime) / 3_600_000)) },
      );
      return (raw || [])
        .map(r => ({ time: r.time, fundingRate: safeUpstreamNum(r.fundingRate) }))
        .filter((r): r is { time: number; fundingRate: number } => r.fundingRate !== null);
    } catch {
      return []; // Best-effort: return empty on failure
    }
  }

  async getCurrentPrice(coin: string, _dex?: DexType): Promise<number | null> {
    try {
      const ctx = await this.getAssetContext(coin);
      return ctx.oraclePx || ctx.markPx;
    } catch {
      return null;
    }
  }
}
