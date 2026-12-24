/**
 * coin-name-facts.ts — what the 15 exchanges say about their contracts right now: the input of the naming rule
 * (`coin-names.ts`), collected once an hour by `coin-name-job.ts` (OPS-COIN-NAMES-W2).
 *
 * NOTHING NEW IS ASKED. Every list, price and class comes through the reader the rest of the server uses, so a contract
 * is here exactly when the scan and the listing gate know it. No address is fetched from this file, and nothing is named.
 *
 * WHAT CAN'T BE READ comes from the last run's table: a whole exchange when its list is missing, a class when nobody
 * could tell it this hour. A price never does. An old price would fail the rule's checks for a contract that is fine, and
 * a missing one is no miss.
 *
 * THE CLASSES are read here once more, with the engine's own functions, because the ones the server keeps don't say which
 * exchange's list they lack, and a class told without a list can be a wrong one: replayed on 2026-12-23's day, a first run
 * without one of the lists gives up to 12 other names, a later one without Hyperliquid's or OKX's moves 25 for good.
 */
import { fromAsterSymbol } from './adapters/aster.js';
import { fromBinanceSymbol } from './adapters/binance.js';
import { fromBingxSymbol } from './adapters/bingx.js';
import { fromBitgetSymbol } from './adapters/bitget.js';
import { fromBybitSymbol } from './adapters/bybit.js';
import { fromGateSymbol } from './adapters/gateio.js';
import { fromHtxSymbol } from './adapters/htx.js';
import { HL_MARKET_TTL_MS, hlInfoPost, listHlMarkets } from './adapters/hyperliquid.js';
import { fromKucoinSymbol } from './adapters/kucoin.js';
import { fromMexcSymbol } from './adapters/mexc.js';
import { fromOKXInstId } from './adapters/okx.js';
import { fromPhemexSymbol, phemexScanName } from './adapters/phemex.js';
import { fromWeexSymbol } from './adapters/weex.js';
import { fromWhitebitSymbol } from './adapters/whitebit.js';
import { fromXtSymbol } from './adapters/xt.js';
import { assetClassIn, buildAssetClassSnapshot, collectVenueRecords, FIELD_VENUES, venueNativeName, venueRecord } from './asset-class-detection.js';
import type { AssetClassSnapshot } from './asset-class-detection.js';
import { processScopedTag } from './caller-tags.js';
import { PROMOTED_VENUE_IDS } from './capabilities.js';
import type { PromotedVenueId } from './capabilities.js';
import type { ContractFacts } from './coin-names.js';
import { fetchVenueUniverse, kucoinScanName, lastVenueList, refreshVenueList } from './exchange-universe.js';
import { gateList, readRefusalOf } from './universe-admission.js';
import type { StatusFields } from './universe-admission.js';
import { runAsBatch, runAsInteractive } from './upstream-weight-budget.js';

/** A contract as the table remembers it. `listed` is false once it has left its exchange's list. */
export type KnownContract = Omit<ContractFacts, 'price'> & { listed: boolean };

export interface CollectedFacts {
  /** One per exchange and symbol. */
  contracts: ContractFacts[];
  /** The exchanges whose list was read. The others' contracts come from the table. */
  lists: ReadonlySet<PromotedVenueId>;
  /** The exchanges whose prices were read. The others' contracts have none. */
  prices: ReadonlySet<PromotedVenueId>;
  /** The exchanges whose list of classes was read. Without one of them, a contract the table knows keeps its class. */
  classes: ReadonlySet<PromotedVenueId>;
  /** For the next run: what a missing list said the last time still counts. */
  classLists: AssetClassSnapshot;
  /** Why the rest is missing, by exchange. */
  failures: ReadonlyMap<PromotedVenueId, string>;
}

type Listed = Omit<ContractFacts, 'price' | 'assetClass'>;
/** Hyperliquid's list is its adapter's, names included; the other fourteen declare theirs in `ADMISSION_SOURCES`. */
type ListedVenue = Exclude<PromotedVenueId, 'HL'>;

/** The name a direct call uses on each exchange. */
const CALL_NAME: Readonly<Record<ListedVenue, (symbol: string) => string>> = {
  BINANCE: fromBinanceSymbol, BYBIT: fromBybitSymbol, OKX: fromOKXInstId, BITGET: fromBitgetSymbol, ASTER: fromAsterSymbol,
  BINGX: fromBingxSymbol, GATE: fromGateSymbol, HTX: fromHtxSymbol, KUCOIN: fromKucoinSymbol, MEXC: fromMexcSymbol,
  PHEMEX: fromPhemexSymbol, WHITEBIT: fromWhitebitSymbol, XT: fromXtSymbol, WEEX: fromWeexSymbol,
};

/** Where an exchange's list shows a name beside the symbol. Two of these are pairs, so the settlement currency goes. */
const SHOWN_IN: Partial<Record<ListedVenue, readonly string[]>> = {
  ASTER: ['name'], BINGX: ['displayName'], BYBIT: ['underlyingTicker', 'displayName'], KUCOIN: ['displayBaseCurrency'],
  MEXC: ['baseCoinName'], PHEMEX: ['displaySymbol'], WEEX: ['displaySymbol'],
};
const shownNames = (venue: ListedVenue, fields: StatusFields): string[] => (SHOWN_IN[venue] ?? [])
  .map((field) => fields[field])
  .filter((shown): shown is string => typeof shown === 'string')
  .map((shown) => shown.replace(/(-| \/ )?USDT$/, ''))
  .filter((shown) => shown !== '');

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** How long one read may take. As batch work it can wait minutes for request budget, and the budget gives up after 300 s
 *  itself. This ends an answer that never comes: the transport's own timeout ends when the headers arrive. */
const READ_LIMIT_MS = 330_000;

export async function withinReadLimit<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${READ_LIMIT_MS / 1000} s`)), READ_LIMIT_MS);
    timer.unref();
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

// ── The lists ──

/** The contract as the scan names it, or null for one that settles in something else than the scan's currency. */
function listed(venue: ListedVenue, symbol: string, fields: StatusFields): Listed | null {
  const { bare } = venueRecord(venue, symbol, '');
  if (bare === '' || bare.length === symbol.length) return null; // no suffix to cut
  const base = venue === 'KUCOIN' ? kucoinScanName(bare) : symbol.slice(0, bare.length);
  const key = venue === 'ASTER' ? fromAsterSymbol(symbol) : venue === 'PHEMEX' ? phemexScanName(symbol) : base.toUpperCase();
  return { exchange: venue, symbol, base, key, call: CALL_NAME[venue](symbol), display: shownNames(venue, fields) };
}

/** Bybit's contracts that trade before their market opens (7 on 2026-12-24) stand on its list's second address alone. The
 *  scan's admission reads the main one, so it never sees their status and offers them: they need a name like the rest. */
const isPreMarket = (venue: ListedVenue, { status }: StatusFields): boolean => venue === 'BYBIT' && status === 'PreLaunch';

async function readList(venue: ListedVenue): Promise<Listed[]> {
  const list = gateList(venue)!;
  let why = 'it answered from an old list';
  await refreshVenueList(venue).catch((err: unknown) => { why = messageOf(err); });
  const last = lastVenueList(venue);
  if (!last || Date.now() - last.readAt >= list.cacheTtlMs) throw new Error(why);
  const paused = readRefusalOf(venue)?.statuses ?? [];
  const now = Date.now();
  // A contract can stand on two pages of a list (Bybit's pre-market one, the hour it opens). The rule would take the
  // pair for two contracts with one name, and leave one without.
  const contracts = new Map<string, Listed>();
  const [main] = last.pages;
  for (const page of last.pages) {
    for (const [symbol, fields] of page) {
      if (contracts.has(symbol)) continue;
      const offered = list.isTradeable(fields, now) === true || paused.some((status) => status === fields.status)
        || (page !== main && isPreMarket(venue, fields));
      if (!offered) continue;
      const contract = listed(venue, symbol, fields);
      if (contract) contracts.set(symbol, contract);
    }
  }
  if (contracts.size === 0) throw new Error('it lists nothing');
  return [...contracts.values()];
}

async function readHlList(): Promise<Listed[]> {
  const { loadedAt, names, markets } = await listHlMarkets();
  if (Date.now() - loadedAt >= HL_MARKET_TTL_MS) throw new Error('it answered from an old list');
  return [...names]
    .filter(([, name]) => markets.get(name)?.delisted === false)
    .map(([symbol, name]) => ({ exchange: 'HL', symbol, base: name, key: name, call: name, display: [] }));
}

// ── The prices ──

/** By `key`, on Hyperliquid by symbol. */
type Prices = Map<string, number | null>;

const middle = (bid: number | undefined, ask: number | undefined): number | undefined => (bid && ask ? (bid + ask) / 2 : undefined);

async function readPrices(venue: ListedVenue): Promise<Prices> {
  const prices: Prices = new Map();
  for (const { coin, markPx, bidPx, askPx, lastPx } of await fetchVenueUniverse(venue)) {
    // A row says its name, not its symbol. Two rows with one name are a lot and its coin: we can't tell whose price it is.
    prices.set(coin, prices.has(coin) ? null : markPx ?? middle(bidPx, askPx) ?? lastPx ?? null);
  }
  return prices;
}

type HlPage = [{ universe: { name: string }[] }, { markPx?: string | null; impactPxs?: (string | null)[] | null }[]];

/** Straight from HL's own pages, because its universe leaves out every market without open interest. */
async function readHlPrices(dex: { dex?: string }, prices: Prices): Promise<void> {
  const [{ universe }, markets] = await hlInfoPost<HlPage>({ type: 'metaAndAssetCtxs', ...dex });
  const positive = (value: unknown): number | undefined => (Number(value) > 0 ? Number(value) : undefined);
  universe.forEach(({ name }, i) => {
    const [bid, ask] = markets[i]?.impactPxs ?? [];
    prices.set(name, positive(markets[i]?.markPx) ?? middle(positive(bid), positive(ask)) ?? null);
  });
}

// ── The classes ──

/** Asked by its key, Binance's Caterpillar (`CATUSDT`) answers as the coin `1000CATUSDT`: whatever comes back is no
 *  answer about this contract. */
export function answersToItsKey({ exchange, symbol, key }: Pick<ContractFacts, 'exchange' | 'symbol' | 'key'>): boolean {
  const asked = venueNativeName(exchange, key);
  return asked === null || asked === symbol;
}

/** One exchange at a time, so that one that hangs takes no other with it. */
async function readClassLists(last: AssetClassSnapshot | null): Promise<AssetClassSnapshot> {
  const read = await Promise.all(FIELD_VENUES.map(async (venue) =>
    withinReadLimit(collectVenueRecords(new Set(FIELD_VENUES.filter((other) => other !== venue))))
      .catch(() => ({ records: {}, failed: [venue] }))));
  return buildAssetClassSnapshot(
    Object.assign({}, ...read.map(({ records }) => records)),
    read.flatMap(({ failed }) => failed),
    Date.now(), undefined, last,
  );
}

// ── One hour's facts ──

interface VenueFacts { list: Listed[] | null; prices: Prices; priced: boolean; failures: string[] }

async function readVenue(venue: PromotedVenueId): Promise<VenueFacts> {
  const facts: VenueFacts = { list: null, prices: new Map(), priced: true, failures: [] };
  const attempt = async (what: string, read: () => Promise<void>): Promise<boolean> => {
    try {
      await withinReadLimit(read());
      return true;
    } catch (err) {
      facts.failures.push(`${what}: ${messageOf(err)}`);
      return false;
    }
  };
  await attempt('list', async () => { facts.list = await (venue === 'HL' ? readHlList() : readList(venue)); });
  if (venue === 'HL') {
    for (const dex of [{}, { dex: 'xyz' }]) facts.priced = await attempt('prices', () => readHlPrices(dex, facts.prices)) && facts.priced;
  } else {
    facts.priced = await attempt('prices', async () => { facts.prices = await readPrices(venue); });
  }
  if (facts.priced && ![...facts.prices.values()].some((price) => price !== null)) {
    facts.priced = false;
    facts.failures.push('prices: it answered without one');
  }
  return facts;
}

/**
 * Reads all 15 exchanges side by side, so that their prices are of one moment. Never rejects. `lastClassLists` is what
 * the run before this one read.
 */
export async function collectFacts(known: readonly KnownContract[], lastClassLists: AssetClassSnapshot | null = null): Promise<CollectedFacts> {
  const read = await Promise.all(PROMOTED_VENUE_IDS.map(async (venue) => ({
    venue,
    // HL's load is the one a customer's own HL call joins, so it must not queue behind batch work for request budget.
    ...await (venue === 'HL'
      ? runAsInteractive(() => readVenue(venue), processScopedTag('coin_names'))
      : runAsBatch(() => readVenue(venue), processScopedTag('coin_names'))),
  })));

  // After the lists: Hyperliquid's names its contracts only once their shared names are settled.
  const classLists = await runAsBatch(() => readClassLists(lastClassLists), processScopedTag('coin_names'));
  const classes = new Set(PROMOTED_VENUE_IDS.filter((venue) => !classLists.ledger.failed.includes(venue)));

  const remembered = new Map(known.map((contract) => [`${contract.exchange}|${contract.symbol}`, contract]));
  const isClass = (answer: ContractFacts['assetClass']): boolean => answer !== null && answer !== 'UNKNOWN';
  const classOf = (contract: Listed): ContractFacts['assetClass'] => {
    const now = answersToItsKey(contract) ? assetClassIn(classLists, contract.key, contract.exchange) : null;
    const before = remembered.get(`${contract.exchange}|${contract.symbol}`)?.assetClass ?? null;
    return isClass(before) && (!isClass(now) || classes.size < PROMOTED_VENUE_IDS.length) ? before : now;
  };
  const contracts = read.flatMap(({ venue, list, prices }) =>
    (list ?? known.filter((contract) => contract.exchange === venue && contract.listed))
      .map(({ exchange, symbol, base, key, call, display }): ContractFacts => ({
        exchange, symbol, base, key, call, display,
        price: prices.get(venue === 'HL' ? symbol : key) ?? null,
        assetClass: classOf({ exchange, symbol, base, key, call, display }),
      })));
  return {
    contracts,
    lists: new Set(read.filter(({ list }) => list !== null).map(({ venue }) => venue)),
    prices: new Set(read.filter(({ priced }) => priced).map(({ venue }) => venue)),
    classes,
    classLists,
    failures: new Map(read
      .map(({ venue, failures }): [PromotedVenueId, string[]] => [venue, classes.has(venue) ? failures : [...failures, 'classes: no list']])
      .filter(([, failures]) => failures.length > 0)
      .map(([venue, failures]) => [venue, failures.join('; ')])),
  };
}
