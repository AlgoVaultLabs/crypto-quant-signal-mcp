/**
 * venue-listing.ts — does this exchange trade this coin now? One answer, from the exchange's own contract list
 * (OPS-ASSET-CLASS-TOTALITY-W2).
 *
 * WHY. A table typed in by hand on 2026-06-04 used to say which exchange lists which stock. Six months later it refused
 * 700 pairs that the exchanges' own lists showed as open (measured 2026-12-22, 15 exchanges). Nobody has to keep this
 * one up to date: a new listing is on the exchange's list, and so is a delisting.
 *
 * THE RULE (`refusalOf`): a call is refused only on proof. The coin is a stock, metal, index or currency on this
 * exchange, this exchange's list was read within its validity and doesn't have it (or calls it delisted), and another
 * exchange trades it now. In every other case, a missing or old list and an error of ours included, the call goes
 * through and the exchange answers for itself.
 *
 * BY ASSET, WHERE THE NAMES TABLE KNOWS IT (`refusalByAsset`, OPS-COIN-NAMES-W3). One stock goes by several texts, and
 * one text means a stock here and a coin there. So a caller's names say what the coin is and what each exchange calls
 * it; the lists still give the proof, and the exchanges are named only from there.
 *
 * NOTHING WAITS. The gate reads memory only. The HTTP server refreshes the lists on a timer
 * (`startVenueListingWarmer`). A local stdio process has none: there, a call that meets an unread list starts the read
 * behind itself and goes through.
 *
 * WHERE THE LISTS ARE DECLARED: `ADMISSION_SOURCES` (universe-admission.ts), which doesn't compile for an exchange
 * without one. Hyperliquid's list is its adapter's, because the same list decides its names.
 */
import type { ExchangeId } from '../types.js';
import { HL_MARKET_TTL_MS, listHlMarkets, readHlMarketListing } from './adapters/hyperliquid.js';
import { getTradFiClass, venueNativeName, venueRecord } from './asset-class-detection.js';
import { processScopedTag } from './caller-tags.js';
import { PROMOTED_VENUE_IDS } from './capabilities.js';
import type { CoinNames } from './coin-name-edge.js';
import { TradFiSymbolUnsupportedOnVenueError } from './errors.js';
import { lastVenueList, refreshVenueList } from './exchange-universe.js';
import { isShortLivedScript } from './runtime.js';
import { gateList } from './universe-admission.js';
import { runAsBatch, runAsInteractive } from './upstream-weight-budget.js';

/** `listed` = on the list but not trading now: paused, a closed session, not started, or a status we can't read.
 *  `absent` = not on it, or delisted. `unknown` = no list we may rely on. */
export type Listing =
  | { state: 'unknown' }
  | { state: 'trading' | 'listed' | 'absent'; readAt: number };

const UNKNOWN: Listing = { state: 'unknown' };

/** When the list we hold was read, or null when we hold none or it is past its validity. */
function freshSince(exchange: ExchangeId): number | null {
  const [readAt, ttlMs] = exchange === 'HL'
    ? [readHlMarketListing()?.loadedAt, HL_MARKET_TTL_MS]
    : [lastVenueList(exchange)?.readAt, gateList(exchange)?.cacheTtlMs];
  return readAt !== undefined && ttlMs !== undefined && Date.now() - readAt < ttlMs ? readAt : null;
}

/** What `exchange`'s list says about `coin`. Synchronous, from memory. */
export function readListing(coin: string, exchange: ExchangeId): Listing {
  const readAt = freshSince(exchange);
  if (readAt === null) return UNKNOWN;
  if (exchange === 'HL') {
    const hl = readHlMarketListing();
    if (!hl || hl.ambiguous.has(coin)) return UNKNOWN; // two markets still claim the name: the adapter decides
    const market = hl.markets.get(coin);
    // HL has one flag for "delisted" and "not started yet", so it proves neither: xyz:ADVANTEST carried it until the
    // hour it started (2026-12-22).
    return { state: !market ? 'absent' : market.delisted ? 'listed' : 'trading', readAt };
  }
  const list = gateList(exchange);
  const contract = venueNativeName(exchange, coin);
  if (!list || contract === null) return UNKNOWN;
  const now = Date.now();
  const fields = lastVenueList(exchange)?.pages.find((page) => page.has(contract))?.get(contract);
  if (!fields || list.isDelisted(fields, now)) return { state: 'absent', readAt };
  return { state: list.isTradeable(fields, now) === true ? 'trading' : 'listed', readAt };
}

interface Refusal { coin: string; venues: ExchangeId[]; readAt: number }

/** `readListing`, noting an exchange whose list it had to do without. */
function listingOn(coin: string, exchange: ExchangeId, unread: Set<ExchangeId>): Listing {
  const listing = readListing(coin, exchange);
  if (listing.state === 'unknown') unread.add(exchange);
  return listing;
}

/** THE decision, for the gate and the census alike. Collects the exchanges whose list it had to do without. */
function refusalOf(coin: string, exchange: ExchangeId, unread: Set<ExchangeId>): Refusal | null {
  if (getTradFiClass(coin, exchange) === null) return null;
  const here = listingOn(coin, exchange, unread);
  if (here.state !== 'absent') return null;
  const venues = PROMOTED_VENUE_IDS.filter((venue) =>
    getTradFiClass(coin, venue) !== null && listingOn(coin, venue, unread).state === 'trading');
  return venues.length > 0 ? { coin, venues, readAt: here.readAt } : null;
}

/** The same decision for an asset the names table knows; any other is decided by its text. `coin` is the contract's key
 *  here, or what the caller typed when no contract of this exchange goes by it. An exchange whose list isn't read counts
 *  as trading what the table, an hour old at most, says it lists. */
function refusalByAsset(coin: string, exchange: ExchangeId, unread: Set<ExchangeId>, names: CoinNames): Refusal | null {
  const its = names.assetOf(exchange, coin);
  const asset = its ?? names.asset(coin, PROMOTED_VENUE_IDS);
  if (asset.kind === null || asset.kind === '?') return refusalOf(coin, exchange, unread);
  if (asset.kind === 'coin') return null;
  const here = listingOn(its ? coin : asset.on(exchange)?.key ?? coin, exchange, unread);
  if (here.state !== 'absent') return null;
  const venues = PROMOTED_VENUE_IDS.filter((venue) => {
    const contract = asset.on(venue);
    if (venue === exchange || !contract?.symbol) return false;
    const { state } = listingOn(contract.key, venue, unread);
    return state === 'trading' || state === 'unknown';
  });
  return venues.length > 0 ? { coin: asset.name, venues, readAt: here.readAt } : null;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Refuses a coin this exchange doesn't trade, naming the exchanges that do; otherwise returns, at once. */
export function assertListed(coin: string, exchange: ExchangeId, names?: CoinNames): void {
  let refusal: Refusal | null = null;
  try {
    const unread = new Set<ExchangeId>();
    refusal = names ? refusalByAsset(coin, exchange, unread, names) : refusalOf(coin, exchange, unread);
    readBehindTheCall(unread);
  } catch (err) {
    console.warn(`[venue-listing] ${exchange} ${JSON.stringify(coin)}: check failed (${messageOf(err)}), the call goes through`);
  }
  if (refusal) {
    const readDay = new Date(refusal.readAt).toISOString().slice(0, 10);
    throw new TradFiSymbolUnsupportedOnVenueError(refusal.coin, exchange, refusal.venues, readDay);
  }
}

// ── Reading the lists, always in the background ─────────────────────────────

const TICK_MS = 60_000;
/** How long the queue waits for one exchange. The transport's own timeout ends when the headers arrive. */
const READ_LIMIT_MS = 30_000;
const CENSUS_EVERY_MS = 60 * 60_000;

interface Reader {
  timer: NodeJS.Timeout | null;
  queue: Set<ExchangeId>;
  running: boolean;
  /** When a call last started a read of this exchange's list. */
  askedAt: Map<ExchangeId, number>;
  /** What is being reported as failing, so one outage is one line. */
  failing: Map<ExchangeId, string>;
  censusAt: number;
  censusLine: string;
}
const newReader = (): Reader => ({
  timer: null, queue: new Set(), running: false, askedAt: new Map(), failing: new Map(), censusAt: -Infinity, censusLine: '',
});
let reader = newReader();

async function withinLimit(work: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${READ_LIMIT_MS / 1000} s`)), READ_LIMIT_MS);
    timer.unref();
  });
  try {
    await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** Renews one exchange's list if it is due. Never throws: a failure is reported once, until the list is read again. */
async function renew(exchange: ExchangeId, r: Reader): Promise<void> {
  try {
    // HL's load is the one a customer's own HL call joins, so it must not queue behind batch work for request budget.
    await withinLimit(exchange === 'HL'
      ? runAsInteractive(() => listHlMarkets(), processScopedTag('venue_listing'))
      : runAsBatch(() => refreshVenueList(exchange), processScopedTag('venue_listing')));
    if (freshSince(exchange) === null) throw new Error('it answered from an old list');
    if (r.failing.delete(exchange)) console.warn(`[venue-listing] ${exchange}: list read again`);
  } catch (err) {
    const why = messageOf(err);
    if (r.failing.get(exchange) === why) return;
    r.failing.set(exchange, why);
    console.warn(`[venue-listing] ${exchange}: list not read (${why}); once the last one is too old, its stocks go through unchecked`);
  }
}

/** One exchange at a time. A walk over a Set also reaches what is added while it runs, so one walk is enough. */
async function renewQueued(r: Reader): Promise<void> {
  if (r.running) return;
  r.running = true;
  for (const exchange of r.queue) {
    r.queue.delete(exchange);
    await renew(exchange, r);
  }
  r.running = false;
  // The server only: a stdio process speaks its protocol on stdout.
  if (!r.timer || Date.now() - r.censusAt < CENSUS_EVERY_MS) return;
  r.censusAt = Date.now();
  try {
    reportCensus(r);
  } catch (err) {
    console.warn(`[venue-listing] census failed: ${messageOf(err)}`);
  }
}

function enqueue(exchanges: Iterable<ExchangeId>): void {
  for (const exchange of exchanges) reader.queue.add(exchange);
  void renewQueued(reader);
}

/** HTTP server only: reads every list now, then renews each from 80 % of its validity on. Runs whatever
 *  UNIVERSE_ADMISSION_MODE says, because the gate doesn't depend on admission. Starting it twice changes nothing. */
export function startVenueListingWarmer(): void {
  if (reader.timer) return;
  reader.timer = setInterval(() => enqueue(PROMOTED_VENUE_IDS), TICK_MS);
  reader.timer.unref();
  enqueue(PROMOTED_VENUE_IDS);
}

/** Where no server renews the lists: starts a read of the ones a call did without, once a minute each, and returns. A
 *  short script starts none (a seeder's coins come from its exchange's own list), and neither does a test. */
function readBehindTheCall(unread: ReadonlySet<ExchangeId>): void {
  if (unread.size === 0 || reader.timer || process.env.VITEST || isShortLivedScript(process.argv[1])) return;
  const now = Date.now();
  const due = [...unread].filter((exchange) => now - (reader.askedAt.get(exchange) ?? -Infinity) >= TICK_MS);
  for (const exchange of due) reader.askedAt.set(exchange, now);
  enqueue(due);
}

// ── The census ──────────────────────────────────────────────────────────────

export interface ListingCensus {
  read: Array<{ exchange: ExchangeId; readAt: number; contracts: number; trading: number; tradfi: number }>;
  unread: ExchangeId[];
  /** Contracts an exchange trades and the gate would refuse under their own name. Any entry is a fault in the gate. */
  refusedWhileTrading: Array<{ exchange: ExchangeId; coin: string; contract: string }>;
}

function* contractsOn(exchange: ExchangeId): Generator<{ contract: string; coin: string; trading: boolean }> {
  if (exchange === 'HL') {
    for (const [coin, row] of readHlMarketListing()?.markets ?? []) yield { contract: row.market, coin, trading: !row.delisted };
    return;
  }
  const now = Date.now();
  for (const page of lastVenueList(exchange)?.pages ?? []) {
    for (const [contract, fields] of page) {
      yield { contract, coin: venueRecord(exchange, contract, '').bare, trading: gateList(exchange)?.isTradeable(fields, now) === true };
    }
  }
}

/** Asks the gate about every contract on every list we may rely on, each under its own name on its own exchange. */
export function listingCensus(): ListingCensus {
  const census: ListingCensus = { read: [], unread: [], refusedWhileTrading: [] };
  for (const exchange of PROMOTED_VENUE_IDS) {
    const readAt = freshSince(exchange);
    if (readAt === null) {
      census.unread.push(exchange);
      continue;
    }
    const row = { exchange, readAt, contracts: 0, trading: 0, tradfi: 0 };
    for (const { contract, coin, trading } of contractsOn(exchange)) {
      row.contracts++;
      if (!trading) continue;
      row.trading++;
      if (getTradFiClass(coin, exchange) !== null) row.tradfi++;
      if (refusalOf(coin, exchange, new Set())) census.refusedWhileTrading.push({ exchange, coin, contract });
    }
    census.read.push(row);
  }
  return census;
}

/** The server's own proof: a line after its first round, then once an hour if the line says something new. */
function reportCensus(r: Reader): void {
  const { read, unread, refusedWhileTrading: refused } = listingCensus();
  const sum = (key: 'contracts' | 'trading' | 'tradfi'): number => read.reduce((n, row) => n + row[key], 0);
  const line = `[venue-listing] ${read.length} of ${PROMOTED_VENUE_IDS.length} lists read${unread.length > 0 ? ` (not ${unread.join(' ')})` : ''}: `
    + `${sum('contracts')} contracts, ${sum('trading')} trading, ${sum('tradfi')} of them TradFi; `
    + `${refused.length} trading contract${refused.length === 1 ? '' : 's'} refused`
    + (refused.length === 0 ? '' : `: ${refused.slice(0, 20).map((x) => `${x.exchange} ${x.coin} (${x.contract})`).join(', ')}`);
  if (line === r.censusLine) return;
  r.censusLine = line;
  if (refused.length === 0) console.log(line);
  else console.warn(line);
}

/** Test seam: stops the timer and forgets the queue, the failures and the last census. */
export function _resetVenueListingForTest(): void {
  if (reader.timer) clearInterval(reader.timer);
  reader = newReader();
}
