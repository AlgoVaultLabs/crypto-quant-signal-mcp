/**
 * coin-name-facts.test.ts — what the 15 exchanges say about their contracts, once an hour (OPS-COIN-NAMES-W2 CH1).
 *
 * THE LISTS ARE RECORDED. `lists.json` is cut out of the exchanges' answers of 2026-12-23, the day behind
 * `contracts.json.gz`, so the facts read here can be held against the rows the naming rule was tested on (W1).
 * Every exchange is stubbed at the one transport (`upstreamFetch`).
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;

const { net } = vi.hoisted(() => ({
  net: {
    answer: (_url: string, _body: Row): unknown => undefined,
    /** Host → the request classes it was read in. */
    readAs: new Map<string, Set<string>>(),
    classOf: (_coin: string, _exchange: string): unknown => null,
  },
}));

vi.mock('../../src/lib/adapters/_upstream-fetch.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/adapters/_upstream-fetch.js')>()),
  upstreamFetch: vi.fn(async (_cfg: unknown, { url, body }: { url: string; body?: string }) => {
    const { host } = new URL(url);
    net.readAs.set(host, (net.readAs.get(host) ?? new Set()).add(currentWeightClass()));
    return net.answer(url, JSON.parse(body ?? '{}') as Row);
  }),
}));
vi.mock('../../src/lib/asset-class-detection.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/asset-class-detection.js')>()),
  assetClassIn: (_lists: unknown, coin: string, exchange: string) => net.classOf(coin, exchange),
}));

import { _resetHyperliquidMetaCache } from '../../src/lib/adapters/hyperliquid.js';
import { _setDetectorsForTest, FIELD_VENUES, venueRecord } from '../../src/lib/asset-class-detection.js';
import { PROMOTED_VENUE_IDS } from '../../src/lib/capabilities.js';
import { collectFacts, withinReadLimit } from '../../src/lib/coin-name-facts.js';
import type { KnownContract } from '../../src/lib/coin-name-facts.js';
import { nameContracts } from '../../src/lib/coin-names.js';
import type { ContractFacts } from '../../src/lib/coin-names.js';
import { _resetAdmissionStatusCacheForTest } from '../../src/lib/exchange-universe.js';
import { currentWeightClass } from '../../src/lib/upstream-weight-budget.js';
import { getVenueBudget } from '../../src/lib/venue-budget-registry.js';

const FIXTURES = path.resolve(import.meta.dirname, '../fixtures/coin-names');
const RECORDED = JSON.parse(readFileSync(path.join(FIXTURES, 'lists.json'), 'utf8')) as {
  answers: Record<string, Row | Row[]>;
  hyperliquid: Record<'main' | 'xyz', [{ universe: Row[] }, Row[]]>;
};
const idOf = (c: { exchange: string; symbol: string }): string => `${c.exchange}|${c.symbol}`;

/**
 * The rows W1 tested the rule on, with the 17 calls and names that OPS-VENUE-NAME-REACH-W1 has changed since, and
 * without the class of Binance's Caterpillar, which can't be asked by its name.
 */
const W1 = new Map((JSON.parse(gunzipSync(readFileSync(path.join(FIXTURES, 'contracts.json.gz'))).toString('utf8')) as ContractFacts[])
  .map((c): [string, ContractFacts] => {
    if (c.exchange === 'HL') return [idOf(c), { ...c, call: c.call.toUpperCase() }];
    if (idOf(c) === 'BINANCE|CATUSDT') return [idOf(c), { ...c, assetClass: null }];
    if (c.exchange === 'ASTER' && c.call.startsWith('1000')) return [idOf(c), { ...c, call: c.key }];
    if (c.exchange === 'PHEMEX' && c.base.startsWith('u1000')) {
      const coin = c.base.slice('u1000'.length);
      return [idOf(c), { ...c, key: coin, call: coin }];
    }
    return [idOf(c), c];
  }));

const LIST_OF_BYBIT = 'bybit.com/v5/market/instruments-info?category=linear&limit=1000';
const PRE_MARKET = '&status=PreLaunch';
const TICKERS_OF_BYBIT = 'bybit.com/v5/market/tickers';
const rowsOf = (payload: unknown): Row[] => (payload as { result: { list: Row[] } }).result.list;

/** The recorded day, to change per test, the addresses that fail, and the exchanges whose list of classes does. */
let day: typeof RECORDED;
let down: string[];
let noClassesFrom: string[];
/** What was read by the time each exchange was asked for its classes. */
let readBefore: Map<string, string[]>;
let classesReadAs: Set<string>;

function answer(url: string, body: Row): unknown {
  const address = url.includes('hyperliquid') ? `hyperliquid.xyz ${String(body.type)} ${String(body.dex ?? 'main')}` : url;
  if (down.some((part) => address.includes(part))) throw new Error('it is down');
  if (url.includes('hyperliquid')) return body.type === 'metaAndAssetCtxs' ? day.hyperliquid[body.dex === 'xyz' ? 'xyz' : 'main'] : [];
  if (url.includes('/public/open-interest')) {
    const { data } = day.answers['okx.com/api/v5/market/tickers'] as { data: Row[] };
    return { code: '0', data: data.map(({ instId }) => ({ instId, oiCcy: '1', oi: '1' })) };
  }
  if (url.includes('/swap_open_interest')) {
    const { ticks } = day.answers['hbdm.com/linear-swap-ex/market/detail/batch_merged'] as { ticks: Row[] };
    return { status: 'ok', data: ticks.map(({ contract_code }) => ({ contract_code, amount: 1, value: 1 })) };
  }
  if (url.endsWith(PRE_MARKET)) return day.answers[PRE_MARKET];
  const page = Object.keys(day.answers).find((part) => url.includes(part));
  if (!page) throw new Error(`not recorded: ${url}`);
  return day.answers[page];
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  day = structuredClone(RECORDED);
  day.answers[PRE_MARKET] = { retCode: 0, result: { category: 'linear', list: [], nextPageCursor: '' } };
  down = [];
  net.answer = answer;
  net.readAs.clear();
  const classes = new Map([...W1.values()].map((c) => [`${c.exchange}|${c.key}`, c.assetClass]));
  classes.set('BINANCE|CAT', 'CRYPTO'); // what the engine says: it asks Binance about 1000CATUSDT, the coin
  net.classOf = (coin, exchange) => classes.get(`${exchange}|${coin}`) ?? null;
  // The two exchanges we don't promote give no list on the server either.
  noClassesFrom = FIELD_VENUES.filter((v) => !(PROMOTED_VENUE_IDS as readonly string[]).includes(v));
  readBefore = new Map();
  classesReadAs = new Set();
  _setDetectorsForTest(Object.fromEntries(FIELD_VENUES.map((v) => [v, async () => {
    readBefore.set(v, [...net.readAs.keys()]);
    classesReadAs.add(currentWeightClass());
    if (noClassesFrom.includes(v)) throw new Error('it is down');
    return [venueRecord(v, 'NVDAUSDT', v === 'BINANCE' ? 'EQUITY' : '')];
  }])));
  _resetAdmissionStatusCacheForTest();
  _resetHyperliquidMetaCache();
});
afterEach(() => {
  _setDetectorsForTest(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const on = (contracts: readonly ContractFacts[], exchange: string): ContractFacts[] => contracts.filter((c) => c.exchange === exchange);
/** The same contracts as the table holds them an hour later: no price, all still listed. */
const remembered = (contracts: readonly ContractFacts[]): KnownContract[] =>
  contracts.map(({ price: _price, ...known }) => ({ ...known, listed: true }));

describe('collectFacts — the recorded day', () => {
  it('gives each contract as W1 tested the rule on it, field by field, and all 15 exchanges a list and prices', async () => {
    const { contracts, lists, prices } = await collectFacts([]);
    expect(contracts.map(idOf).filter((id) => !W1.has(id))).toEqual([]);
    for (const c of contracts) expect(c).toEqual(W1.get(idOf(c)));
    expect([...lists].sort()).toEqual([...PROMOTED_VENUE_IDS].sort());
    expect([...prices].sort()).toEqual([...PROMOTED_VENUE_IDS].sort());
  });

  it('counts what trades or is paused, and leaves out delisted, not started, dated and other-currency contracts', async () => {
    const { contracts } = await collectFacts([]);
    expect(Object.fromEntries(PROMOTED_VENUE_IDS.map((v) => [v, on(contracts, v).map((c) => c.symbol)]))).toEqual({
      HL: ['BTC', 'ETH', 'kPEPE', 'STX', 'xyz:STX', 'xyz:XYZ100', 'xyz:NVDA'],
      BINANCE: ['BTCUSDT', '1000PEPEUSDT', 'CATUSDT', '1000CATUSDT', 'NVDAUSDT'],
      ASTER: ['BTCUSDT', '1000PEPEUSDT', 'PAXGUSDT', 'XAUUSDT', '哈基米USDT'],
      BYBIT: ['BTCUSDT', 'XAUUSDT', 'AMDSTOCKUSDT'],
      OKX: ['BTC-USDT-SWAP', 'XAU-USDT-SWAP', 'NVDA-USDT-SWAP'],
      BITGET: ['BTCUSDT', 'XAUUSDT', '哈基米USDT'],
      BINGX: ['BTC-USDT', 'NCCOGOLD2USD-USDT', 'NCCONICKEL2USD-USDT', 'XAUT-USDT'],
      GATE: ['BTC_USDT', 'XAU_USDT', 'NVDA_USDT'],
      HTX: ['BTC-USDT', 'XAU-USDT', 'NVDA-USDT'],
      KUCOIN: ['XBTUSDTM', 'HAJIMIUSDTM', 'XAUTUSDTM'],
      MEXC: ['BTC_USDT', 'XAUT_USDT', 'USOIL_USDT', 'AMDSTOCK_USDT'],
      PHEMEX: ['BTCUSDT', 'u1000PEPEUSDT', 'u1000SHIBUSDT', 'XAUUSDT'],
      WHITEBIT: ['BTC_PERP', 'XAU_PERP'],
      XT: ['btc_usdt', 'eth_usdt'],
      WEEX: ['BTCUSDT', 'XAGUSDT', 'NVDAUSDT', 'SAFEMOONSOLUSDT'],
    });
  });

  it('a contract on two pages of a list is one entry and keeps its name', async () => {
    const once = (await collectFacts([])).contracts;
    rowsOf(day.answers[PRE_MARKET]).push(rowsOf(day.answers[LIST_OF_BYBIT])[0]);
    _resetAdmissionStatusCacheForTest();
    const twice = (await collectFacts([])).contracts;
    const names = (contracts: ContractFacts[]) => nameContracts({ hour: 0, contracts, closes: {} }).rows.map((r) => `${idOf(r)} ${r.name}`);
    expect(names(twice)).toEqual(names(once));
    expect(twice).toEqual(once);
  });

  // Bybit's pre-market contracts stand on its list's second address alone. The scan offers them, so they need a name.
  const preMarket = (symbol: string, status = 'PreLaunch'): Row => ({ symbol, status, contractType: 'LinearPerpetual', underlyingTicker: '', displayName: symbol });
  const priceOnBybit = (symbol: string, markPrice: string): void => {
    rowsOf(day.answers[TICKERS_OF_BYBIT]).push({ symbol, markPrice, lastPrice: markPrice, bid1Price: markPrice, ask1Price: markPrice, openInterest: '1', turnover24h: '1' });
  };

  it('takes Bybit\'s pre-market contracts, with their price, and they get a name', async () => {
    rowsOf(day.answers[PRE_MARKET]).push(preMarket('OURAUSDT'));
    priceOnBybit('OURAUSDT', '41.5');
    const { contracts } = await collectFacts([]);
    expect(contracts.find((c) => idOf(c) === 'BYBIT|OURAUSDT'))
      .toEqual({ exchange: 'BYBIT', symbol: 'OURAUSDT', base: 'OURA', key: 'OURA', call: 'OURA', display: ['OURA'], price: 41.5, assetClass: null });
    expect(nameContracts({ hour: 0, contracts, closes: {} }).rows.find((r) => idOf(r) === 'BYBIT|OURAUSDT')?.name).toBe('OURA');
  });

  it('a pre-market contract that has just opened stands on both pages and is one entry', async () => {
    rowsOf(day.answers[PRE_MARKET]).push(preMarket('OURAUSDT'));
    rowsOf(day.answers[LIST_OF_BYBIT]).push(preMarket('OURAUSDT', 'Trading'));
    priceOnBybit('OURAUSDT', '41.5');
    expect(on((await collectFacts([])).contracts, 'BYBIT').map((c) => c.symbol)).toEqual(['BTCUSDT', 'XAUUSDT', 'AMDSTOCKUSDT', 'OURAUSDT']);
  });

  it('from the second address it takes nothing else that is off, and from the main one no pre-market contract', async () => {
    rowsOf(day.answers[PRE_MARKET]).push(preMarket('OURAUSDT'), preMarket('AAAUSDT', 'Closed'), preMarket('BBBUSDT', 'Delivering'), preMarket('CCCUSDT', 'Paused'));
    rowsOf(day.answers[LIST_OF_BYBIT]).push(preMarket('DDDUSDT')); // the scan reads the main one's status and leaves it out
    for (const symbol of ['OURAUSDT', 'AAAUSDT', 'BBBUSDT', 'CCCUSDT', 'DDDUSDT']) priceOnBybit(symbol, '41.5');
    expect(on((await collectFacts([])).contracts, 'BYBIT').map((c) => c.symbol)).toEqual(['BTCUSDT', 'XAUUSDT', 'AMDSTOCKUSDT', 'OURAUSDT']);
  });

  it('they change no other exchange\'s contracts', async () => {
    const others = (contracts: ContractFacts[]): ContractFacts[] => contracts.filter((c) => c.exchange !== 'BYBIT');
    const before = (await collectFacts([])).contracts;
    rowsOf(day.answers[PRE_MARKET]).push(preMarket('OURAUSDT'));
    priceOnBybit('OURAUSDT', '41.5');
    _resetAdmissionStatusCacheForTest();
    const after = (await collectFacts([])).contracts;
    expect(on(after, 'BYBIT')).toHaveLength(on(before, 'BYBIT').length + 1);
    expect(others(after)).toEqual(others(before));
    expect(new Set(others(after).map((c) => c.exchange)).size).toBe(14);
  });

  it('reads Hyperliquid as a customer would, and the other exchanges as batch work', async () => {
    await collectFacts([]);
    const { 'api.hyperliquid.xyz': hyperliquid, ...others } = Object.fromEntries(net.readAs);
    expect(hyperliquid).toEqual(new Set(['interactive']));
    expect(new Set(Object.values(others).flatMap((classes) => [...classes]))).toEqual(new Set(['batch']));
    expect(classesReadAs).toEqual(new Set(['batch']));
  });
});

describe('collectFacts — the price', () => {
  it('is the mark price, else the middle of bid and ask, else the last trade, else none', async () => {
    const [btc, xau, amd] = ['BTCUSDT', 'XAUUSDT', 'AMDSTOCKUSDT']
      .map((symbol) => rowsOf(day.answers[TICKERS_OF_BYBIT]).find((r) => r.symbol === symbol)!);
    Object.assign(btc, { markPrice: '10', bid1Price: '20', ask1Price: '22', lastPrice: '30' });
    Object.assign(xau, { markPrice: '', bid1Price: '20', ask1Price: '22', lastPrice: '30' });
    Object.assign(amd, { markPrice: '', bid1Price: '20', ask1Price: '', lastPrice: '30' });
    const okx = (day.answers['okx.com/api/v5/market/tickers'] as { data: Row[] }).data;
    Object.assign(okx.find((r) => r.instId === 'BTC-USDT-SWAP')!, { bidPx: '20', askPx: '22', last: '30' });
    Object.assign(okx.find((r) => r.instId === 'XAU-USDT-SWAP')!, { bidPx: '20', askPx: '', last: '30' });
    const { contracts } = await collectFacts([]);
    expect(on(contracts, 'BYBIT').map((c) => c.price)).toEqual([10, 21, null]); // Bybit's rows keep no last trade
    expect(on(contracts, 'OKX').map((c) => c.price).slice(0, 2)).toEqual([21, 30]);
  });

  it('is nobody\'s when two contracts of one exchange go by the same name', async () => {
    const { symbols } = day.answers['fapi.asterdex.com/fapi/v1/exchangeInfo'] as { symbols: Row[] };
    symbols.push({ symbol: 'PEPEUSDT', status: 'TRADING', contractType: 'PERPETUAL', name: '' });
    (day.answers['fapi.asterdex.com/fapi/v1/ticker/24hr'] as Row[]).push({ symbol: 'PEPEUSDT', lastPrice: '0.0000038', quoteVolume: '1', openPrice: '1' });
    const pepe = on((await collectFacts([])).contracts, 'ASTER').filter((c) => c.key === 'PEPE');
    expect(pepe.map((c) => [c.symbol, c.price])).toEqual([['1000PEPEUSDT', null], ['PEPEUSDT', null]]);
  });
});

describe('collectFacts — the classes', () => {
  it('are read once the lists are, because only then Hyperliquid\'s shared names are settled', async () => {
    const { classes } = await collectFacts([]);
    expect([...classes].sort()).toEqual([...PROMOTED_VENUE_IDS].sort());
    expect([...readBefore.values()].map((hosts) => hosts.length)).toEqual(FIELD_VENUES.map(() => net.readAs.size));
  });

  it('one promoted exchange\'s list missing: a contract the table knows keeps its class, a new one gets what the others say', async () => {
    const known = remembered((await collectFacts([])).contracts);
    const newcomer = known.pop()!;
    const classed = (contracts: readonly { exchange: string; symbol: string; assetClass: unknown }[]) =>
      Object.fromEntries(contracts.map((c) => [idOf(c), c.assetClass]));
    net.classOf = () => 'INDEX'; // what is said without that list is said about any exchange's contracts
    for (const missing of PROMOTED_VENUE_IDS) {
      noClassesFrom = [missing];
      const { contracts, classes, failures } = await collectFacts(known);
      expect(PROMOTED_VENUE_IDS.filter((v) => !classes.has(v))).toEqual([missing]);
      expect(failures.get(missing)).toBe('classes: no list');
      expect(classed(contracts)).toEqual({
        ...classed(known.map((c) => ({ ...c, assetClass: c.assetClass ?? 'INDEX' }))), 'BINANCE|CATUSDT': null, [idOf(newcomer)]: 'INDEX',
      });
    }
  });

  it('all lists there: the class of now wins over the table\'s', async () => {
    const known = remembered((await collectFacts([])).contracts);
    net.classOf = () => 'INDEX';
    const { contracts } = await collectFacts(known);
    expect(new Set(contracts.filter((c) => idOf(c) !== 'BINANCE|CATUSDT').map((c) => c.assetClass))).toEqual(new Set(['INDEX']));
  });

  it('what a missing list said the last time still counts, and one that never answers takes no other with it', async () => {
    const { classLists } = await collectFacts([]);
    expect(classLists.named.get('BINANCE')).toEqual([{ bare: 'NVDA', cls: 'EQUITY' }]);
    vi.useFakeTimers();
    _setDetectorsForTest(Object.fromEntries(FIELD_VENUES.map((v) => [v, () => (v === 'BINANCE'
      ? new Promise<never>(() => {})
      : Promise.resolve([venueRecord(v, 'NVDAUSDT', '')]))])));
    const work = collectFacts([], classLists);
    await vi.advanceTimersByTimeAsync(330_000);
    const later = await work;
    expect(PROMOTED_VENUE_IDS.filter((v) => !later.classes.has(v))).toEqual(['BINANCE']);
    expect(later.classLists.named.get('BINANCE')).toEqual(classLists.named.get('BINANCE'));
  });
});

describe('how long a read may take', () => {
  it('is longer than our own request budget lets it wait, on every exchange', async () => {
    const waits = PROMOTED_VENUE_IDS.map((venue) => (getVenueBudget(venue)!.budget as unknown as { maxBatchWaitMs: number }).maxBatchWaitMs);
    expect(new Set(waits)).toEqual(new Set([300_000]));
    vi.useFakeTimers();
    let ended = 'not yet';
    void withinReadLimit(new Promise(() => {})).catch((err: Error) => { ended = err.message; });
    await vi.advanceTimersByTimeAsync(329_999);
    expect(ended).toBe('not yet');
    await vi.advanceTimersByTimeAsync(1);
    expect(ended).toBe('no answer in 330 s');
  });

  it('a list, a price page and a list of classes that take 200 seconds count', async () => {
    vi.useFakeTimers();
    const later = <T>(value: () => T): Promise<T> => new Promise((resolve) => { setTimeout(() => resolve(value()), 200_000); });
    const slow = ['api.bitget.com/api/v2/mix/market/contracts', 'whitebit.com/api/v4/public/futures'];
    net.answer = (url, body) => (slow.some((part) => url.includes(part)) ? later(() => answer(url, body)) : answer(url, body));
    _setDetectorsForTest(Object.fromEntries(FIELD_VENUES.map((v) => {
      const list = () => [venueRecord(v, 'NVDAUSDT', '')];
      return [v, async () => (v === 'OKX' ? later(list) : list())];
    })));
    const work = collectFacts([]);
    await vi.advanceTimersByTimeAsync(600_000);
    const { contracts, lists, prices, classes, failures } = await work;
    expect(Object.fromEntries(failures)).toEqual({});
    expect([lists.size, prices.size, classes.size]).toEqual([15, 15, 15]);
    expect(on(contracts, 'BITGET').length).toBeGreaterThan(0);
  });
});

describe('collectFacts — what can\'t be read now', () => {
  it('a list: the exchange\'s contracts come from the table, at the prices it gives now', async () => {
    const known = remembered((await collectFacts([])).contracts);
    known.push({ ...known.find((c) => c.exchange === 'GATE')!, symbol: 'GONE_USDT', base: 'GONE', key: 'GONE', call: 'GONE', listed: false });
    const before = (await collectFacts([])).contracts;
    down = ['gateio.ws/api/v4/futures/usdt/contracts', 'metaAndAssetCtxs xyz'];
    _resetAdmissionStatusCacheForTest();
    _resetHyperliquidMetaCache();
    const { contracts, lists, prices, failures } = await collectFacts(known);
    expect(on(contracts, 'GATE')).toEqual(on(before, 'GATE'));
    // HL answers in two halves. Without one of them there is no list, and the other half's prices still count.
    expect(on(contracts, 'HL')).toEqual(on(before, 'HL').map((c) => (c.symbol.startsWith('xyz:') ? { ...c, price: null } : c)));
    expect(PROMOTED_VENUE_IDS.filter((v) => !lists.has(v))).toEqual(['HL', 'GATE']);
    expect(PROMOTED_VENUE_IDS.filter((v) => !prices.has(v))).toEqual(['HL']);
    expect([...failures.keys()].sort()).toEqual(['GATE', 'HL']);
    expect(failures.get('GATE')).toContain('it is down');
  });

  it('a list without a contract is none: an exchange under maintenance pauses all of its contracts at once', async () => {
    const before = (await collectFacts([])).contracts;
    for (const market of day.answers['whitebit.com/api/v4/public/markets'] as Row[]) market.tradesEnabled = false;
    _resetAdmissionStatusCacheForTest();
    const { contracts, lists, failures } = await collectFacts(remembered(before));
    expect(on(contracts, 'WHITEBIT').map(idOf)).toEqual(on(before, 'WHITEBIT').map(idOf));
    expect(lists.has('WHITEBIT')).toBe(false);
    expect(failures.get('WHITEBIT')).toBe('list: it lists nothing');
  });

  it('a price page: the exchange keeps its list and has no price, never an old one', async () => {
    const before = (await collectFacts([])).contracts;
    down = ['whitebit.com/api/v4/public/futures'];
    _resetAdmissionStatusCacheForTest();
    const { contracts, lists, prices } = await collectFacts(remembered(before));
    expect(on(contracts, 'WHITEBIT')).toEqual(on(before, 'WHITEBIT').map((c) => ({ ...c, price: null })));
    expect(lists.has('WHITEBIT')).toBe(true);
    expect(PROMOTED_VENUE_IDS.filter((v) => !prices.has(v))).toEqual(['WHITEBIT']);
  });

  it('a page that answers without a single price gives none', async () => {
    (day.answers['whitebit.com/api/v4/public/futures'] as { result: Row[] }).result = [];
    expect((await collectFacts([])).prices.has('WHITEBIT')).toBe(false);
  });

  it('a class: null and UNKNOWN take the one the table has, from a contract that has left too', async () => {
    const known = remembered((await collectFacts([])).contracts).map((c) => ({ ...c, listed: false }));
    const live = net.classOf;
    net.classOf = (coin, exchange) => (coin !== 'BTC' ? live(coin, exchange) : exchange === 'OKX' ? 'UNKNOWN' : null);
    const btc = async (table: KnownContract[]) => Object.fromEntries((await collectFacts(table)).contracts
      .filter((c) => c.key === 'BTC' && ['OKX', 'HTX'].includes(c.exchange)).map((c) => [c.exchange, c.assetClass]));
    expect(await btc(known)).toEqual({ OKX: 'CRYPTO', HTX: 'CRYPTO' });
    expect(await btc(known.map((c) => ({ ...c, assetClass: 'UNKNOWN' })))).toEqual({ OKX: 'UNKNOWN', HTX: null });
    expect(await btc([])).toEqual({ OKX: 'UNKNOWN', HTX: null });
  });

  it('an old list is no list, and an exchange that never answers holds nobody up for more than 330 seconds a read', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-23T12:00:00Z') });
    const known = remembered((await collectFacts([])).contracts);
    vi.setSystemTime(Date.now() + 60 * 60_000);
    net.answer = (url, body) => (url.includes('mexc.com') ? new Promise(() => {}) : answer(url, body));
    down = ['api.bitget.com/api/v2/mix/market/contracts', 'hyperliquid.xyz'];
    const work = collectFacts(known);
    await vi.advanceTimersByTimeAsync(2 * 330_000);
    const { contracts, lists, prices } = await work;
    expect(PROMOTED_VENUE_IDS.filter((v) => !lists.has(v))).toEqual(['HL', 'BITGET', 'MEXC']);
    expect(PROMOTED_VENUE_IDS.filter((v) => !prices.has(v))).toEqual(['HL', 'MEXC']);
    expect(contracts).toHaveLength(known.length);
  });
});
