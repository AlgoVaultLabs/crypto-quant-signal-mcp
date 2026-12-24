/**
 * get-sr-zones.ts — SR-ZONES-W1 CH2. The get_sr_zones handler: perpetual candles from the requested venue → the zone
 * formula (src/lib/sr-zones) → the §0 response. Facts only; MCP only; dispatched by the tool-call pipeline.
 *
 * Venues (SR-ZONES-W3). `venue` is one of SR_ZONES_VENUES (BINANCE, the default, BYBIT, OKX, BITGET), and the formula
 * and SR_ZONES_PARAMS are the same on every one (R2: no per-venue tuning). Venue facts stay per venue:
 *   - timeframes (srZonesPlan): an SR timeframe the venue's adapter serves at exactly the requested step
 *     (isTimeframeServedExactly, src/lib/tf-support.ts) is read natively; any other is BUILT from the venue's largest
 *     native timeframe that divides it (R5: Bybit and OKX 8h from 2×4h, Bitget 2h from 2×1h and 8h from 2×4h; buckets on
 *     UTC multiples of the step, src/lib/sr-zones/build-bars.ts). Both are derived from the adapters' served-interval
 *     maps, never listed; an adapter's substituted interval (Bitget 2h→1H, 8h→6H) is never read. A timeframe with no
 *     native divisor is refused as unserved `timeframe` before any request;
 *   - UTC bars (R6): every read asks the adapter for UTC-anchored bars (SR_CANDLE_READ; OKX and Bitget 12h/1d otherwise
 *     open on Hong Kong time), and a read holding a bar off the UTC multiples of its step is refused as unserved
 *     `timeframe`, never served (OffUtcCandleError);
 *   - history page span: the bars one adapter getCandles(start, end) call returns contiguously, declared once by the
 *     adapter (`historyPageBars`, R0 P1) for the timeframe read, and MAX_PAGES follows it;
 *   - tick: the adapter's own getPriceTick.
 * A later venue is one adapter declaration and one enum entry; tsc refuses SR_VENUE_PAGE_BARS without its row.
 *
 * Order — every refusal is unbilled:
 *   1. Quota wall: checkQuota → buildScanQuotaWall (429), the envelope scan_trade_calls and scan_market_regimes render.
 *   2. Per requested timeframe (deduplicated, request order): the candle window from the per-bar cache, else from
 *      the venue (see fetchWindow). A timeframe that cannot be served goes to `unserved` with its reason and is not
 *      billed.
 *   3. No timeframe served → refused (`no_timeframe_served`), 0 units.
 *   4. trackCall(license, served timeframes) → `_algovault` with buildScanQuotaState.
 *
 * Price. `price` is the close of the newest candle in the freshest window used (the forming candle when the venue
 * serves it), and `timestamp` (unix seconds) is when that window's newest page was read. The candle history is cached
 * per venue × coin × timeframe until that timeframe's next candle close (R5 Q3). Inside that candle a read less than
 * 60 s old is served as is (no venue request); an older one first re-reads the newest page (one getCandles call, the
 * trade_call 100-candle window) and merges it over the cached tail, so the price stays live. A failed re-read serves
 * the cached window with its older timestamp, never as unserved. The full history is never re-read inside a candle.
 *
 * Failures (R7 #2, #4). A window with no candles is never cached. A failed full read (an unknown coin, a throttled or
 * empty read) is remembered for 20 to 30 s (jittered), and a repeat call inside that time gets the same `unserved`
 * reason with no venue request. History pages read in the batch weight class (see fetchWindow).
 *
 * Load-timeout (R8). A call waits at most 10 s for a full read; past that, the timeframe is `unserved` for that call
 * (unbilled, not remembered as a failure) while the read finishes in the background, single-flight, and caches its
 * window (or has its failure remembered) for the next call. See boundedWait.
 *
 * Served edges (SR-ZONES-W2 §0.1–§0.2 as R7 #3 amends it). Every zone's low and high are rounded outward to one step
 * per call, from the response's price and the venue's price tick (src/lib/sr-zones/rounding.ts), once, where the
 * response is built (src/lib/sr-zones/served.ts). The served zone is the zone: distance_pct, the price_inside_zone flag
 * and the summary's range, "inside" and distance read the served edges. Selection, order, side, state, broke_at,
 * touches, no_zone_above / no_zone_below stay on the computed zone exactly as T1; overlaps are judged on the served
 * edges (SR-ZONES-W3 §0.5). The tick is the venue's own (getPriceTick: one instrument-list read shared by every coin
 * for 24 h, batch class); a failed, unknown or slower-than-2-s tick read serves the call with the significant-figure
 * step. A served zone is an allow-list of fields (served.ts): formed_from and formed_to stay internal, and the response
 * carries no `order` (Mr.1, R7).
 */
import type { Candle, CandleReadOptions, ExchangeId, LicenseInfo, QuotaState } from '../types.js';
import { getAdapter } from '../lib/exchange-adapter.js';
import { assembleServingWindow } from '../lib/adapters/_history-plan.js';
import { historyPageBars as binanceHistoryPageBars } from '../lib/adapters/binance.js';
import { historyPageBars as bybitHistoryPageBars } from '../lib/adapters/bybit.js';
import { historyPageBars as okxHistoryPageBars } from '../lib/adapters/okx.js';
import { historyPageBars as bitgetHistoryPageBars } from '../lib/adapters/bitget.js';
import { isTimeframeServedExactly } from '../lib/tf-support.js';
import { SR_ZONES_TIMEFRAMES, SR_ZONES_VENUES } from '../lib/tool-param-schema.js';
import { TIMEFRAMES } from '../lib/capabilities.js';
import { coinNames } from '../lib/coin-name-edge.js';
import { asCoinName, type CoinName } from '../lib/coin-names.js';
import { intervalMsFor } from '../lib/candle-guard.js';
import { TRADE_CALL_CANDLE_COUNT } from '../lib/serving-windows.js';
import { StaleUpstreamWindowError, TimeframeUnservedError, UpstreamRateLimitError, VenueMarketClosedError, VenueSymbolRefusedError } from '../lib/errors.js';
import { runAsBatch, WeightBudgetSkipError } from '../lib/upstream-weight-budget.js';
import { processScopedTag } from '../lib/caller-tags.js';
import { checkQuota, trackCall, getRequestSessionId } from '../lib/license.js';
import { referralCodeForKey } from '../lib/referral-store.js';
import { buildScanQuotaWall, buildScanQuotaState, type ScanQuotaWallBody } from '../lib/scan-shared.js';
import { withAuthState } from '../lib/tier-warning.js';
import { PKG_VERSION } from '../lib/pkg-version.js';
import { SR_ZONES_PARAMS } from '../lib/sr-zones/params.js';
import { computeSrZones, attachSrZoneOverlaps, type SrZoneFlag, type SrZonesFrame } from '../lib/sr-zones/zones.js';
import { buildSrZonesSummary } from '../lib/sr-zones/summary.js';
import { priceLevelStep } from '../lib/sr-zones/rounding.js';
import { serveSrZonesFrame, type SrServedZone } from '../lib/sr-zones/served.js';
import { buildBars } from '../lib/sr-zones/build-bars.js';

/** The served tool name (SR-ZONES-W2 R8: renamed from get_sr_zones, no alias); the module names stay. */
const GET_SR_ZONES_TOOL = 'get_support_resistance_zones' as const;

/** A venue the tool serves: the schema enum's values (src/lib/tool-param-schema.ts). */
export type SrZonesVenue = (typeof SR_ZONES_VENUES)[number];
/** The venue a call that names none is served from (the enum's first value; byte-identical to T1/T2). */
const DEFAULT_VENUE: SrZonesVenue = 'BINANCE';

/**
 * §0.3: each venue's history page span — the candles ONE adapter getCandles(start, end) call returns contiguously on a
 * timeframe — declared once by its adapter (R0 P1, 2026-11-20). Exhaustive over the enum: a venue added to
 * SR_ZONES_VENUES without its adapter's declaration fails tsc.
 */
const SR_VENUE_PAGE_BARS: Record<SrZonesVenue, (tf: string) => number | null> = {
  BINANCE: binanceHistoryPageBars,
  BYBIT: bybitHistoryPageBars,
  OKX: okxHistoryPageBars,
  BITGET: bitgetHistoryPageBars,
};

/** Candles a full window holds: H closed candles and the forming one. */
const WINDOW_BARS = SR_ZONES_PARAMS.historyBars + 1;
/** The head page, then enough history pages of the venue's span to reach `bars` read bars, plus one page of slack. */
const maxPagesFor = (pageBars: number, bars: number): number => 1 + Math.ceil((bars - TRADE_CALL_CANDLE_COUNT) / pageBars) + 1;
/** R6: the candle read option every get_support_resistance_zones read passes, and no other tool does — UTC-anchored bars. */
const SR_CANDLE_READ: CandleReadOptions = Object.freeze({ utcBars: true });
/**
 * The batch class under `get_sr_zones` for history pages (fetchWindow) and the contiguity read (readSrZonesWindow): one
 * class-setting site for both. processScopedTag, not a literal: the handler is reachable from several entrypoints.
 */
const inSrBatch = <T>(read: () => Promise<T>): Promise<T> => runAsBatch(read, processScopedTag('get_sr_zones'));
/** Windows held at once (~100 KB each); past this the oldest read is dropped first. */
const MAX_CACHED_WINDOWS = 256;
/** A cached window whose newest page is at least this old re-reads that page before it is served (R5 Q3). */
const HEAD_REFRESH_MS = 60_000;
/** A failed full read answers repeat calls for this long plus up to half again (jitter), with no venue request (R7 #2). */
const FAILED_READ_TTL_MS = 20_000;
/** Failed reads remembered at once (the key holds a caller-chosen coin); past this the oldest is dropped first. */
const MAX_FAILED_READS = 1024;
/** A call waits this long for a full read; past it the timeframe is unserved for that call and the read goes on (R8). */
const FULL_READ_TIMEOUT_MS = 10_000;
/** A call waits this long for the venue tick once its windows are in; past it the step is sig and the read goes on. */
const PRICE_TICK_WAIT_MS = 2_000;

export interface GetSrZonesParams {
  coin: string;
  timeframes: string[];
  venue?: string;
}

export interface SrZonesTimeframeResult {
  timeframe: string;
  summary: string;
  volume_vs_20: number | null;
  flags: SrZoneFlag[];
  support: SrServedZone[];
  resistance: SrServedZone[];
}

export interface SrZonesUnserved {
  timeframe: string;
  reason: string;
}

interface SrZonesIdentity {
  tool: typeof GET_SR_ZONES_TOOL;
  version: string;
  session_id: string | null;
}

export interface GetSrZonesResponse {
  coin: CoinName;
  venue: SrZonesVenue;
  price: number;
  results: SrZonesTimeframeResult[];
  unserved: SrZonesUnserved[];
  timestamp: number;
  _algovault: SrZonesIdentity & { quota: QuotaState };
}

export type GetSrZonesRefusal =
  | (ScanQuotaWallBody & { _algovault: SrZonesIdentity })
  | {
      error: 'no_timeframe_served';
      code: 'no_timeframe_served';
      coin: CoinName;
      /** The requested venue (one of SR_ZONES_VENUES on every channel: the schema enum validates it first). */
      venue: string;
      message: string;
      unserved: SrZonesUnserved[];
      suggested_action: string;
      _algovault: SrZonesIdentity;
    };

/** The handler's outcome. `status` is the HTTP-equivalent status of a refusal, for the pipeline. */
export type GetSrZonesOutcome =
  | { kind: 'ok'; response: GetSrZonesResponse }
  | { kind: 'refused'; payload: GetSrZonesRefusal; status: number };

/**
 * A cached candle window: every candle read (closed and forming), when its newest page was read, and when its history
 * stops being valid (the timeframe's next candle close after the full read).
 */
export interface SrZonesWindow {
  candles: Candle[];
  readAtMs: number;
  validUntilMs: number;
}

/** What the handler reads besides the formula — a seam, so tests count venue requests and own the cache. */
export interface SrZonesDeps {
  /** One candle read on `venue` (the trailing argument, SR-ZONES-W3); `endTime` set = a history page. */
  getCandles: (coin: string, timeframe: string, startTime: number, endTime: number | undefined, venue: SrZonesVenue) => Promise<Candle[]>;
  nowMs: () => number;
  /** venue × coin × timeframe → window, valid until the timeframe's next candle close. */
  cache: Map<string, SrZonesWindow>;
  /** venue × coin × timeframe → what the last full read threw, and until when that answers instead of a new read. */
  failures: Map<string, { error: unknown; untilMs: number }>;
  /** SR-ZONES-W2: the venue's price tick for the coin, null when unknown; the step falls back to sig without it. */
  getPriceTick: (coin: string, venue: SrZonesVenue) => Promise<number | null>;
}

export const DEFAULT_SR_ZONES_DEPS: SrZonesDeps = {
  getCandles: (coin, timeframe, startTime, endTime, venue) =>
    getAdapter(venue).getCandles(coin, timeframe, startTime, undefined, endTime, SR_CANDLE_READ),
  nowMs: () => Date.now(),
  cache: new Map(),
  failures: new Map(),
  // One instrument-list read serves every coin of a venue for 24 h; it reads in the batch class, like the history
  // pages, so a cold read never spends the interactive reserve. processScopedTag, not a literal: 3 entrypoints.
  getPriceTick: (coin, venue) =>
    runAsBatch(async () => (await getAdapter(venue).getPriceTick?.(coin)) ?? null, processScopedTag('get_sr_zones')),
};

/** The venue a call names, or null when it names one the tool does not serve. */
function srZonesVenueOf(requested: string | undefined): SrZonesVenue | null {
  if (requested === undefined) return DEFAULT_VENUE;
  return (SR_ZONES_VENUES as readonly string[]).includes(requested) ? (requested as SrZonesVenue) : null;
}

/** How a venue serves one timeframe: the native timeframe read, its step, and the native bars per served bar (1: native). */
export interface SrTimeframePlan {
  readTf: string;
  readStepMs: number;
  k: number;
}

/**
 * §0.2 + R5: `timeframe` read natively where the venue's adapter serves it at exactly that step, else built from the
 * largest product timeframe the adapter serves exactly whose step divides it. Null: no native divisor (refused).
 * Derived from the adapter's own map through isTimeframeServedExactly, so a substituted interval is never chosen.
 */
export function srZonesPlan(venue: SrZonesVenue, timeframe: string): SrTimeframePlan | null {
  const stepMs = intervalMsFor(timeframe);
  if (stepMs === null) return null;
  if (isTimeframeServedExactly(venue as ExchangeId, timeframe)) return { readTf: timeframe, readStepMs: stepMs, k: 1 };
  let best: SrTimeframePlan | null = null;
  for (const tf of TIMEFRAMES) {
    const s = intervalMsFor(tf);
    if (s === null || s >= stepMs || stepMs % s !== 0 || !isTimeframeServedExactly(venue as ExchangeId, tf)) continue;
    if (best === null || s > best.readStepMs) best = { readTf: tf, readStepMs: s, k: stepMs / s };
  }
  return best;
}

/** The SR timeframes `venue` serves (native or built, §0.2 + R5), in schema order. */
export function srZonesTimeframes(venue: SrZonesVenue): string[] {
  return SR_ZONES_TIMEFRAMES.filter((tf) => srZonesPlan(venue, tf) !== null);
}

/** Concurrent reads of one key share one read: `<key>#full` for the whole window, `<key>#head` for the newest page. */
const inflight = new WeakMap<Map<string, SrZonesWindow>, Map<string, Promise<SrZonesWindow>>>();

/** A full read that came back with no candles at all: there is nothing to serve, so nothing is cached (R7 #4). */
class EmptyCandleWindowError extends Error {
  constructor(venue: SrZonesVenue) {
    super(`${venue} returned no candles`);
    this.name = 'EmptyCandleWindowError';
  }
}

/**
 * R6: a read held a bar that does not open on a UTC multiple of its step (a venue serving that bar on another clock,
 * such as OKX's and Bitget's default 12H/1D on Hong Kong time). Never served, never built from: the timeframe is
 * unserved `timeframe`, as for a bar size the venue does not serve.
 */
class OffUtcCandleError extends Error {
  constructor(venue: SrZonesVenue, timeframe: string) {
    super(`${venue} served ${timeframe} bars that do not open on UTC multiples of the step`);
    this.name = 'OffUtcCandleError';
  }
}

/** The bars of one read, refused (OffUtcCandleError) when any opens off the UTC multiples of `stepMs`. */
function onUtcGrid(bars: Candle[], stepMs: number, venue: SrZonesVenue, timeframe: string): Candle[] {
  if (bars.some((c) => c.time % stepMs !== 0)) throw new OffUtcCandleError(venue, timeframe);
  return bars;
}

/** This call stopped waiting for a full read that is still running. Not a failure: nothing is remembered (R8). */
class FullReadTimeoutError extends Error {
  constructor(venue: SrZonesVenue) {
    super(`${venue} full read still running after ${FULL_READ_TIMEOUT_MS} ms`);
    this.name = 'FullReadTimeoutError';
  }
}

/**
 * A call's wait on a shared full read, bounded at FULL_READ_TIMEOUT_MS (R8; the build-and-runtime load-timeout, not a
 * throw-only fallback, which never fires while the batch lane WAITS for capacity). Past the bound this call throws
 * FullReadTimeoutError and the read goes on in the background, still single-flight: it caches its window, or its
 * failure is remembered (R7 #2), for the next call. The timer resolves (it never rejects) and is cleared when the read
 * wins; a rejection of the read after the bound is handled, because Promise.race subscribed to it.
 */
async function boundedWait(read: Promise<SrZonesWindow>, venue: SrZonesVenue): Promise<SrZonesWindow> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), FULL_READ_TIMEOUT_MS);
  });
  try {
    const first = await Promise.race([read, bound]);
    if (first === null) throw new FullReadTimeoutError(venue);
    return first;
  } finally {
    clearTimeout(timer);
  }
}

const ident = (): SrZonesIdentity => ({ tool: GET_SR_ZONES_TOOL, version: PKG_VERSION, session_id: getRequestSessionId() ?? null });

/** The tick read, which never rejects: a failed, throwing or unusable read is "no tick". */
function readPriceTick(deps: SrZonesDeps, coin: string, venue: SrZonesVenue): Promise<number | null> {
  return Promise.resolve()
    .then(() => deps.getPriceTick(coin, venue))
    .then(
      (t) => (typeof t === 'number' && Number.isFinite(t) && t > 0 ? t : null),
      () => null,
    );
}

/** The tick, waited for at most PRICE_TICK_WAIT_MS; a read still running then answers null and goes on (shared cache). */
async function tickWithin(read: Promise<number | null>): Promise<number | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), PRICE_TICK_WAIT_MS);
  });
  try {
    return await Promise.race([read, bound]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One timeframe's window, newest WINDOW_BARS candles, ascending. It reads `plan.readTf` (the timeframe itself, or for a
 * built timeframe its native divisor, R5) and every page read must open on the UTC multiples of its step (onUtcGrid,
 * R6). The head page is a serving read (no endTime) of the trade_call@100 window src/lib/serving-windows.ts already
 * declares on every timeframe, so the getAdapter seam checks its head and contract-suite S tests this exact read on
 * every venue. Older candles come from history pages (endTime set) stepping back `pageBars` candles at a time — the span
 * the venue's adapter declares one call returns contiguously (§0.3, SR_VENUE_PAGE_BARS; R0 P1 measured 0 holes over 1001
 * bars on every venue × timeframe, and over the 2002 constituents of every built pair) — assembled by the shared
 * serving-window assembler. A built window reads from the open of its oldest bucket (WINDOW_BARS buckets back) and is
 * then built (buildBars: a closed bucket missing a constituent is left out, the forming one built from what was read). The page facts are the assembler's alone (§0.3, one judge): it pages back
 * while its accounting (accountPage) finds a front gap against the window start, and drops the direction once a page
 * adds no older candle. A page that comes back short of its span is therefore not the listing start (a venue gap
 * inside it; BITGET 12h/1d pages also leave out their start candle, which the next page returns); only the listing
 * start ends the walk (R9 #2), which with the venue's MAX_PAGES costs a young listing one extra request at most. A
 * read with no candles at all throws, so it is never cached.
 *
 * Weight classes (R7 #2): the head page reads in the caller's class (interactive for an MCP call). Every history page
 * reads in the batch class under `get_sr_zones`, so it spends only the venue capacity the interactive reserve leaves
 * and never get_trade_call's share. A history page the budget or the venue throttles fails the whole window.
 */
async function fetchWindow(
  deps: SrZonesDeps,
  venue: SrZonesVenue,
  coin: string,
  timeframe: string,
  stepMs: number,
  plan: SrTimeframePlan,
  pageBars: number,
): Promise<SrZonesWindow> {
  const now = deps.nowMs();
  const { readTf, readStepMs: s } = plan;
  const first = onUtcGrid(await deps.getCandles(coin, readTf, now - TRADE_CALL_CANDLE_COUNT * s, undefined, venue), s, venue, timeframe);
  const from = plan.k === 1 ? now - WINDOW_BARS * stepMs : Math.floor(now / stepMs) * stepMs - (WINDOW_BARS - 1) * stepMs;
  const { bars } = await assembleServingWindow({
    first,
    servedStepMs: s,
    from,
    nowMs: now,
    maxPages: maxPagesFor(pageBars, Math.ceil((now - from) / s)),
    backward: async (oldestOpenMs) => {
      const page = await inSrBatch(() => deps.getCandles(coin, readTf, oldestOpenMs - pageBars * s, oldestOpenMs - 1, venue));
      // Not `exhausted` on shortness: the assembler's own no-progress stop ends the walk when nothing older came back.
      return { bars: onUtcGrid(page, s, venue, timeframe).filter((c) => c.time < oldestOpenMs), exhausted: false };
    },
  });
  const candles = plan.k === 1 ? bars : buildBars(bars, s, stepMs, now);
  if (candles.length === 0) throw new EmptyCandleWindowError(venue);
  return { candles: candles.slice(-WINDOW_BARS), readAtMs: now, validUntilMs: (Math.floor(now / stepMs) + 1) * stepMs };
}

/**
 * The newest page — the same serving read fetchWindow starts with, built the same way for a built timeframe — merged
 * over a cached window's tail. The history and its validity are kept; only `readAtMs` moves. A page that does not reach
 * back to the cached tail would leave a hole, so it is not merged and the cached window stands.
 */
async function refreshHead(
  deps: SrZonesDeps,
  venue: SrZonesVenue,
  coin: string,
  timeframe: string,
  stepMs: number,
  plan: SrTimeframePlan,
  cached: SrZonesWindow,
): Promise<SrZonesWindow> {
  const now = deps.nowMs();
  const { readTf, readStepMs: s } = plan;
  const page = onUtcGrid(await deps.getCandles(coin, readTf, now - TRADE_CALL_CANDLE_COUNT * s, undefined, venue), s, venue, timeframe);
  const head = plan.k === 1 ? page : buildBars(page, s, stepMs, now);
  const tail = cached.candles[cached.candles.length - 1];
  if (head.length === 0 || tail === undefined || head[0].time > tail.time) return cached;
  const kept = cached.candles.filter((c) => c.time < head[0].time);
  return { candles: [...kept, ...head].slice(-WINDOW_BARS), readAtMs: now, validUntilMs: cached.validUntilMs };
}

/**
 * SR-ZONES-W3 AC2.1: one timeframe's window read exactly as a call reads it (fetchWindow: the plan, the venue's page
 * span, the UTC guard, the build), with no cache, no memo and no billing, in the batch class — for the contiguity check
 * (src/scripts/sr-zones-contiguity.ts). Throws what the read throws; a timeframe the venue cannot serve throws first.
 */
export async function readSrZonesWindow(
  venue: SrZonesVenue,
  coin: string,
  timeframe: string,
  deps: SrZonesDeps = DEFAULT_SR_ZONES_DEPS,
): Promise<{ window: SrZonesWindow; plan: SrTimeframePlan; stepMs: number }> {
  const stepMs = intervalMsFor(timeframe);
  const plan = srZonesPlan(venue, timeframe);
  const pageBars = plan === null ? null : SR_VENUE_PAGE_BARS[venue](plan.readTf);
  if (stepMs === null || plan === null || pageBars === null || !(pageBars > 0)) throw new Error(reasonOf('timeframe', venue));
  const window = await inSrBatch(() => fetchWindow(deps, venue, coin, timeframe, stepMs, plan, pageBars));
  return { window, plan, stepMs };
}

/** One read per flight key at a time; later callers share the running promise. */
function shared(deps: SrZonesDeps, flightKey: string, start: () => Promise<SrZonesWindow>): Promise<SrZonesWindow> {
  let pending = inflight.get(deps.cache);
  if (!pending) {
    pending = new Map();
    inflight.set(deps.cache, pending);
  }
  const running = pending.get(flightKey);
  if (running) return running;
  const read = start().finally(() => pending!.delete(flightKey));
  pending.set(flightKey, read);
  return read;
}

async function windowFor(
  deps: SrZonesDeps,
  venue: SrZonesVenue,
  coin: string,
  timeframe: string,
  stepMs: number,
  plan: SrTimeframePlan,
  pageBars: number,
): Promise<SrZonesWindow> {
  const key = `${venue}:${coin}:${timeframe}`;
  const now = deps.nowMs();
  const hit = deps.cache.get(key);
  // A cached window with no candles has no tail to merge a newer page over, so it goes to a full read (R7 #4).
  if (hit && hit.candles.length > 0 && now < hit.validUntilMs) {
    if (now - hit.readAtMs < HEAD_REFRESH_MS) return hit;
    return shared(deps, `${key}#head`, () =>
      refreshHead(deps, venue, coin, timeframe, stepMs, plan, hit).then(
        (w) => {
          // Store it only over the window it was merged from: a full read that landed meanwhile is newer.
          if (w !== hit && deps.cache.get(key) === hit) {
            deps.cache.delete(key);
            deps.cache.set(key, w);
          }
          return w;
        },
        () => hit, // a failed re-read serves the cached window with its older timestamp
      ),
    );
  }
  // A full read that failed moments ago answers again with the same failure, and no venue request (R7 #2).
  const failed = deps.failures.get(key);
  if (failed && now < failed.untilMs) throw failed.error;
  // The store and the failure record live inside the shared read, so they happen whether or not a caller still waits.
  return boundedWait(shared(deps, `${key}#full`, () =>
    fetchWindow(deps, venue, coin, timeframe, stepMs, plan, pageBars).then(
      (w) => {
        for (const [k, v] of deps.cache) if (v.validUntilMs <= w.readAtMs) deps.cache.delete(k);
        deps.cache.delete(key);
        deps.cache.set(key, w);
        // Map order is insertion order, so the first key is the oldest read.
        while (deps.cache.size > MAX_CACHED_WINDOWS) deps.cache.delete(deps.cache.keys().next().value as string);
        return w;
      },
      (err: unknown) => {
        const at = deps.nowMs();
        for (const [k, v] of deps.failures) if (v.untilMs <= at) deps.failures.delete(k);
        deps.failures.delete(key);
        // Jittered, so failures that land together are not all read again in the same instant.
        deps.failures.set(key, { error: err, untilMs: at + FAILED_READ_TTL_MS * (1 + Math.random() / 2) });
        while (deps.failures.size > MAX_FAILED_READS) deps.failures.delete(deps.failures.keys().next().value as string);
        throw err;
      },
    ),
  ), venue);
}

/**
 * Every reason a read failure gives (unservedReason), one template each — {venue}, {coin} and {n} are filled in — and
 * whether it is transient: the condition clears on its own, so a later call can be served (the refusal is then a 503).
 * R7 #2: a refusal's reasons are classified by isTransientSrUnservedReason over this same table, in two places — the
 * handler's refusal status below, and the post-deploy docs-samples gate (scripts/check-docs-samples-live.mjs, P10) on
 * a live refusal. One list and one predicate, never a hand copy. A reason from the zone formula (computeSrZones) is
 * not in it, and is not transient.
 */
export const SR_UNSERVED_REASONS = {
  timeframe: { template: '{venue} does not serve this timeframe', transient: false },
  marketClosed: { template: '{venue} has the {coin} market closed', transient: false },
  staleWindow: { template: '{venue} served a candle window that ends {n} closed candles before now', transient: true },
  rateLimited: { template: '{venue} is rate-limiting requests', transient: true },
  budgetSkipped: { template: '{venue} candle history was skipped: the shared request budget was full', transient: true },
  emptyWindow: { template: '{venue} returned no candles for this timeframe', transient: true },
  loadTimeout: { template: '{venue} candle history did not load within {n} s; the read continues in the background', transient: true },
  refused400: { template: '{venue} refused the candle request for {coin} (HTTP 400)', transient: false },
  refusedCode: { template: '{venue} refused the candle request for {coin} (error {n})', transient: false },
  requestFailed: { template: '{venue} candle request failed', transient: true },
} as const satisfies Record<string, { template: string; transient: boolean }>;

type SrUnservedKind = keyof typeof SR_UNSERVED_REASONS;

/** One reason from its template. Replacer functions, so a `$` in a caller's coin is never read as a pattern. */
function reasonOf(kind: SrUnservedKind, venue: string, fill: { coin?: string; n?: number } = {}): string {
  return SR_UNSERVED_REASONS[kind].template
    .replace('{venue}', () => venue)
    .replace('{coin}', () => fill.coin ?? '')
    .replace('{n}', () => String(fill.n ?? ''));
}

const PLACEHOLDER_PATTERN = new Map([['{venue}', '[A-Z]+'], ['{coin}', '\\S+'], ['{n}', '\\d+']]);
const escapeRegExp = (x: string): string => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A template as a whole-string pattern: the literal text exact, each placeholder one token. */
const TRANSIENT_REASON_PATTERNS: readonly RegExp[] = Object.values(SR_UNSERVED_REASONS)
  .filter((r) => r.transient)
  .map((r) => new RegExp(`^${r.template.split(/(\{venue\}|\{coin\}|\{n\})/).map((part) => PLACEHOLDER_PATTERN.get(part) ?? escapeRegExp(part)).join('')}$`));

/** True when `reason` is one of the transient reasons above, whole; false for any other text (R7 #2). */
export function isTransientSrUnservedReason(reason: string): boolean {
  return TRANSIENT_REASON_PATTERNS.some((re) => re.test(reason));
}

/** Why a timeframe was not served, from what its read threw. */
function unservedReason(err: unknown, venue: SrZonesVenue, coin: string): string {
  if (err instanceof TimeframeUnservedError || err instanceof OffUtcCandleError) return reasonOf('timeframe', venue);
  if (err instanceof VenueMarketClosedError) return reasonOf('marketClosed', venue, { coin });
  if (err instanceof StaleUpstreamWindowError) return reasonOf('staleWindow', venue, { n: err.headGapBars });
  if (err instanceof UpstreamRateLimitError) return reasonOf('rateLimited', venue);
  if (err instanceof WeightBudgetSkipError) return reasonOf('budgetSkipped', venue);
  if (err instanceof EmptyCandleWindowError) return reasonOf('emptyWindow', venue);
  if (err instanceof FullReadTimeoutError) return reasonOf('loadTimeout', venue, { n: FULL_READ_TIMEOUT_MS / 1000 });
  // R9 #2: Bybit and OKX refuse an unlisted coin in band (HTTP 200 and a body code), typed by the adapter.
  if (err instanceof VenueSymbolRefusedError) return reasonOf('refusedCode', venue, { coin, n: err.venueCode });
  const message = err instanceof Error ? err.message : String(err);
  if (/\bAPI 400\b/.test(message)) return reasonOf('refused400', venue, { coin });
  return reasonOf('requestFailed', venue);
}

/**
 * get_sr_zones: support and resistance zones for one coin on one venue's perpetuals (BINANCE unless the call names
 * another of SR_ZONES_VENUES), for one to three timeframes.
 */
export async function runGetSrZones(
  params: GetSrZonesParams,
  license: LicenseInfo,
  deps: SrZonesDeps = DEFAULT_SR_ZONES_DEPS,
): Promise<GetSrZonesOutcome> {
  const typed = params.coin.trim().toUpperCase();
  const timeframes = [...new Set(params.timeframes)];
  // Both channels validate `venue` against SR_ZONES_VENUES first; a venue outside it is served nothing, never another.
  const venue = srZonesVenueOf(params.venue);
  const venueLabel = venue ?? String(params.venue);
  // OPS-COIN-NAMES-W3: reads and the window cache take the contract's key; everything the caller reads says its name.
  // The clock below is read in the caller's own turn, so names at hand aren't awaited.
  const names = coinNames();
  const contract = venue === null ? null : (names instanceof Promise ? await names : names).find(venue, typed);
  const key = contract?.key ?? typed;
  const coin = contract?.name ?? asCoinName(typed);

  // 1. Quota wall.
  const entry = checkQuota(license);
  if (!entry.allowed) {
    return {
      kind: 'refused',
      status: 429,
      payload: {
        ...buildScanQuotaWall(GET_SR_ZONES_TOOL, entry, license, referralCodeForKey(license.key)),
        _algovault: withAuthState(ident(), license),
      },
    };
  }

  // The venue tick behind the step, read alongside the windows (it is cached for 24 h; see tickWithin).
  const tickRead = venue === null ? Promise.resolve(null) : readPriceTick(deps, key, venue);
  const servable = venue === null ? [] : srZonesTimeframes(venue);

  // 2. Windows, one per timeframe; each failure stays with its timeframe. A timeframe the venue can neither read nor
  //    build (§0.2, R5: no native divisor) is refused here, before any request.
  const unserved: SrZonesUnserved[] = [];
  let transient = false;
  const windows: Array<{ timeframe: string; stepMs: number; window: SrZonesWindow }> = [];
  for (const timeframe of timeframes) {
    const stepMs = intervalMsFor(timeframe);
    const plan = venue === null || !servable.includes(timeframe) ? null : srZonesPlan(venue, timeframe);
    const pageBars = venue === null || plan === null ? null : SR_VENUE_PAGE_BARS[venue](plan.readTf);
    if (venue === null || stepMs === null || plan === null || pageBars === null || !(pageBars > 0)) {
      unserved.push({ timeframe, reason: reasonOf('timeframe', venueLabel) });
      continue;
    }
    try {
      windows.push({ timeframe, stepMs, window: await windowFor(deps, venue, key, timeframe, stepMs, plan, pageBars) });
    } catch (err) {
      const reason = unservedReason(err, venue, coin);
      // The status reads the reason through the predicate the docs-samples gate uses: a 503 exactly when it says transient.
      transient ||= isTransientSrUnservedReason(reason);
      unserved.push({ timeframe, reason });
    }
  }

  // The response price: the newest candle of the freshest window that holds one.
  const freshest = windows
    .filter((w) => w.window.candles.length > 0)
    .reduce<SrZonesWindow | null>((a, w) => (a === null || w.window.readAtMs > a.readAtMs ? w.window : a), null);
  const price = freshest?.candles[freshest.candles.length - 1]?.close;

  const frames: Array<{ timeframe: string } & SrZonesFrame> = [];
  if (freshest && price !== undefined) {
    for (const { timeframe, stepMs, window } of windows) {
      const closed = window.candles.filter((c) => c.time + stepMs <= window.readAtMs);
      const computed = computeSrZones(closed, closed.length - 1, price);
      if (!computed.ok) {
        unserved.push({ timeframe, reason: computed.reason });
        continue;
      }
      frames.push({ timeframe, ...computed.frame });
    }
  }
  unserved.sort((a, b) => timeframes.indexOf(a.timeframe) - timeframes.indexOf(b.timeframe));

  // 3. Nothing served → refused, unbilled.
  if (frames.length === 0 || freshest === null || price === undefined || venue === null) {
    return {
      kind: 'refused',
      status: transient ? 503 : 422,
      payload: {
        error: 'no_timeframe_served',
        code: 'no_timeframe_served',
        coin,
        venue: venueLabel,
        message: `No requested timeframe could be served for ${coin} on ${venueLabel} perpetuals.`,
        unserved,
        suggested_action: `Check the coin symbol (e.g. BTC or ETH), or ask for a longer-listed coin or a shorter timeframe; nothing was charged.`,
        _algovault: withAuthState(ident(), license),
      },
    };
  }

  // 4. The served frames: edges rounded outward once, one step for the call, from the response's price and the venue
  //    tick (§0.1); the distance, the inside flag and the summary read those served edges (R7 #3), and so do the
  //    overlaps (SR-ZONES-W3 §0.5: two zones are listed as overlapping when their SERVED ranges meet). Bill and answer.
  const step = priceLevelStep(price, await tickWithin(tickRead));
  const served = attachSrZoneOverlaps(frames.map((f) => ({ timeframe: f.timeframe, ...serveSrZonesFrame(f, price, step) })));
  const results: SrZonesTimeframeResult[] = served.map((f) => ({
    timeframe: f.timeframe,
    summary: buildSrZonesSummary(coin, f.timeframe, price, f),
    volume_vs_20: f.volume_vs_20,
    flags: f.flags,
    support: f.support,
    resistance: f.resistance,
  }));
  const tracked = trackCall(license, results.length);
  return {
    kind: 'ok',
    response: {
      coin,
      venue,
      price,
      results,
      unserved,
      timestamp: Math.floor(freshest.readAtMs / 1000),
      _algovault: withAuthState(
        {
          tool: GET_SR_ZONES_TOOL,
          version: PKG_VERSION,
          quota: buildScanQuotaState(tracked, license),
          session_id: getRequestSessionId() ?? null,
        },
        license,
      ),
    },
  };
}
