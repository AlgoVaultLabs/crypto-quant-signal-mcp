/**
 * venue-listing.test.ts — OPS-ASSET-CLASS-TOTALITY-W2 CH2 and CH3.
 *
 * WHY THIS EXISTS. A table typed in on 2026-06-04 decided which exchange lists which stock. On 2026-12-22 it refused
 * 700 pairs that the exchanges' own lists showed as open. The answer now comes from those lists (`venue-listing.ts`),
 * so a customer is refused only when a fresh list says the coin isn't there and another exchange trades it.
 *
 * What is pinned, with every exchange stubbed at the one transport (`upstreamFetch`):
 *   AC 2.1  each row of the gate's table, each exchange's own "delisted" status, a Bybit cursor and a failed refresh;
 *   AC 2.2  a list read that never answers delays no call;
 *   and what keeps the lists there: what counts as a whole list, the server's refresh, the refresh a call starts where
 *   no server runs one, and the census that would show the gate refusing a contract that trades;
 *   AC 3.5  the pairs this gate opens on four exchanges wait for a dated moment before our own seeding takes them up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Row = Record<string, unknown>;
type HlBody = { type?: string; dex?: string };

const { net } = vi.hoisted(() => {
  const state = {
    /** Address → what the exchange answers: a payload, a throw, or a promise that never settles. */
    at: new Map<string, () => unknown>(),
    asked: [] as string[],
    /** Host → the request classes it was read in. */
    readAs: new Map<string, Set<string>>(),
    /** How long an answer takes, and the most exchanges that were ever being read at the same time. */
    delayMs: 0,
    busy: [] as string[],
    mostBusy: 0,
    hl: { standard: [] as string[], xyz: [] as string[], delisted: new Set<string>(), fails: false },
    reset(): void {
      state.at.clear();
      state.asked = [];
      state.readAs.clear();
      state.delayMs = 0;
      state.busy = [];
      state.mostBusy = 0;
      state.hl = { standard: ['BTC'], xyz: ['xyz:GOLD'], delisted: new Set(), fails: false };
    },
    hyperliquid(body: HlBody): unknown {
      if (state.hl.fails) throw new Error('HL is down');
      if (body.type === 'fundingHistory') return []; // no record, so a shared name stays unsettled
      if (body.type !== 'metaAndAssetCtxs') throw new Error(`venue-listing: HL request not modelled (${body.type})`);
      const names = body.dex === 'xyz' ? state.hl.xyz : state.hl.standard;
      return [
        { universe: names.map((name) => ({ name, ...(state.hl.delisted.has(name) ? { isDelisted: true } : {}) })) },
        names.map(() => ({ funding: '0', openInterest: '1', prevDayPx: '1', dayNtlVlm: '1', oraclePx: '1', markPx: '1' })),
      ];
    },
    async answer(url: string, body?: string): Promise<unknown> {
      state.asked.push(url);
      const host = new URL(url).host;
      state.busy.push(host);
      state.mostBusy = Math.max(state.mostBusy, new Set(state.busy).size);
      try {
        if (state.delayMs > 0) await new Promise((r) => setTimeout(r, state.delayMs));
        if (host === 'api.hyperliquid.xyz') return state.hyperliquid(JSON.parse(body ?? '{}') as HlBody);
        const answer = state.at.get(url);
        if (!answer) throw new Error(`venue-listing: address not modelled (${url})`);
        return await answer();
      } finally {
        state.busy.splice(state.busy.indexOf(host), 1);
      }
    },
  };
  state.reset();
  return { net: state };
});

vi.mock('../../src/lib/adapters/_upstream-fetch.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/adapters/_upstream-fetch.js')>()),
  upstreamFetch: vi.fn(async (_cfg: unknown, req: { url: string; body?: string }) => {
    const { host } = new URL(req.url);
    net.readAs.set(host, (net.readAs.get(host) ?? new Set()).add(currentWeightClass()));
    return net.answer(req.url, req.body);
  }),
}));

// The seeding test alone uses these four: it asks which coins the seeder calls, not what a call returns or stores.
vi.mock('../../src/tools/get-trade-call.js', () => ({ getTradeSignal: vi.fn() }));
vi.mock('../../src/lib/performance-db.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/performance-db.js')>()),
  hasRecentSignalAsync: vi.fn(async () => false),
  bulkWarmFundingCache: vi.fn(async () => {}),
}));
vi.mock('../../src/lib/seed-heartbeats.js', () => ({ recordSeedHeartbeat: vi.fn(async () => {}) }));
vi.mock('../../src/lib/venue-store.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/venue-store.js')>()),
  stampSeedingStarted: vi.fn(async () => {}),
}));

import { _resetHyperliquidMetaCache, listHlMarkets } from '../../src/lib/adapters/hyperliquid.js';
import { _clearAssetClassCache, _loadVenueRecordsForTest, venueNativeName } from '../../src/lib/asset-class-detection.js';
import { PROMOTED_VENUE_IDS } from '../../src/lib/capabilities.js';
import { TradFiSymbolUnsupportedOnVenueError } from '../../src/lib/errors.js';
import {
  _resetAdmissionStatusCacheForTest, lastVenueList, refreshVenueList, venueStatus,
} from '../../src/lib/exchange-universe.js';
import { gateList } from '../../src/lib/universe-admission.js';
import { currentWeightClass } from '../../src/lib/upstream-weight-budget.js';
import {
  _resetVenueListingForTest, assertListed, listingCensus, readListing, startVenueListingWarmer,
} from '../../src/lib/venue-listing.js';
import { UNIVERSE_FETCHERS, runVenueSeed } from '../../src/scripts/seed-signals.js';
import { getTradeSignal } from '../../src/tools/get-trade-call.js';
import type { ExchangeId } from '../../src/types.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const TTL = 600_000;
const NOW = Date.parse('2026-12-22T10:00:00Z');
const PAST = Date.parse('2026-12-01T00:00:00Z');
const NEVER = (): Promise<never> => new Promise<never>(() => {});

/** Each exchange's list as it is served: its address, its envelope, one open contract, and its own tags for a class. */
type Served = { url: string; wrap: (rows: Row[]) => unknown; open: (contract: string) => Row; stock: string; crypto?: string };
const plain = (rows: Row[]): unknown => rows;
const underData = (rows: Row[]): unknown => ({ data: rows });
const underSymbols = (rows: Row[]): unknown => ({ symbols: rows });
const SERVED: Record<Exclude<(typeof PROMOTED_VENUE_IDS)[number], 'HL'>, Served> = {
  BINANCE: { url: 'https://fapi.binance.com/fapi/v1/exchangeInfo', wrap: underSymbols, open: (symbol) => ({ symbol, status: 'TRADING' }), stock: 'EQUITY', crypto: 'PERPETUAL' },
  BYBIT: { url: 'https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000', wrap: (list) => ({ result: { list, nextPageCursor: '' } }), open: (symbol) => ({ symbol, status: 'Trading' }), stock: 'stock', crypto: '' },
  OKX: { url: 'https://www.okx.com/api/v5/public/instruments?instType=SWAP', wrap: underData, open: (instId) => ({ instId, state: 'live' }), stock: '3', crypto: '1' },
  BITGET: { url: 'https://api.bitget.com/api/v2/mix/market/contracts?productType=USDT-FUTURES', wrap: underData, open: (symbol) => ({ symbol, symbolStatus: 'normal' }), stock: 'isRwa', crypto: '' },
  ASTER: { url: 'https://fapi.asterdex.com/fapi/v1/exchangeInfo', wrap: underSymbols, open: (symbol) => ({ symbol, status: 'TRADING' }), stock: 'STOCK', crypto: '' },
  BINGX: { url: 'https://open-api.bingx.com/openApi/swap/v2/quote/contracts', wrap: underData, open: (symbol) => ({ symbol, status: 1 }), stock: 'NCSK', crypto: '' },
  GATE: { url: 'https://api.gateio.ws/api/v4/futures/usdt/contracts', wrap: plain, open: (name) => ({ name, in_delisting: false, status: 'trading' }), stock: 'stocks', crypto: '' },
  HTX: { url: 'https://api.hbdm.com/linear-swap-api/v1/swap_contract_info', wrap: underData, open: (contract_code) => ({ contract_code, contract_status: 1 }), stock: 'stocks' },
  KUCOIN: { url: 'https://api-futures.kucoin.com/api/v1/contracts/active', wrap: underData, open: (symbol) => ({ symbol, status: 'Open' }), stock: 'US.STOCK', crypto: 'CRYPTO' },
  MEXC: { url: 'https://contract.mexc.com/api/v1/contract/detail', wrap: underData, open: (symbol) => ({ symbol, state: 0 }), stock: 'usstocks', crypto: '' },
  PHEMEX: { url: 'https://api.phemex.com/public/products', wrap: (perpProductsV2) => ({ data: { perpProductsV2 } }), open: (symbol) => ({ symbol, status: 'Listed' }), stock: 'Stocks' },
  WHITEBIT: { url: 'https://whitebit.com/api/v4/public/markets', wrap: plain, open: (name) => ({ name, tradesEnabled: true, delistedAt: null }), stock: 'isTradFiFutures', crypto: '' },
  XT: { url: 'https://fapi.xt.com/future/market/v1/public/symbol/list', wrap: (result) => ({ result }), open: (symbol) => ({ symbol, openSwitch: true, offTime: null }), stock: 'STOCK' },
  WEEX: { url: 'https://api-contract.weex.com/capi/v3/market/exchangeInfo', wrap: underSymbols, open: (symbol) => ({ symbol }), stock: 'Stocks' },
};
const BYBIT_PRELAUNCH = `${SERVED.BYBIT.url}&status=PreLaunch`;
/** Bybit's own answer with `limit=500` on 2026-12-23, 945 contracts on two pages, cut to both ends of each page. The
 *  cursor comes percent-encoded and goes back encoded once more. */
const BYBIT_CURSOR = 'first%3D0GUSDT%26last%3DMARAUSDT';
const BYBIT_PAGE_2 = `${SERVED.BYBIT.url}&cursor=first%253D0GUSDT%2526last%253DMARAUSDT`;
const bybitPage = (symbols: string[], nextPageCursor = '', status = 'Trading') =>
  ({ retCode: 0, retMsg: 'OK', result: { category: 'linear', list: symbols.map((symbol) => ({ symbol, status })), nextPageCursor } });
const bybitFirstPage = () => bybitPage(['0GUSDT', 'MARAUSDT'], BYBIT_CURSOR);
type Listed = keyof typeof SERVED;
const LISTED = Object.keys(SERVED) as Listed[];

const nameOn = (exchange: Listed, coin: string): string => venueNativeName(exchange, coin)!;
const rowOn = (exchange: Listed, coin: string, change: Row = {}): Row => ({ ...SERVED[exchange].open(nameOn(exchange, coin)), ...change });
/** `exchange` answers with BTC and these rows. */
function serve(exchange: Listed, ...rows: Row[]): void {
  net.at.set(SERVED[exchange].url, () => SERVED[exchange].wrap([rowOn(exchange, 'BTC'), ...rows]));
}
/** Every exchange lists BTC; the named ones trade these stocks too, and class them as stocks. */
function world(stocks: Partial<Record<Listed, string[]>>): void {
  for (const exchange of LISTED) serve(exchange, ...(stocks[exchange] ?? []).map((coin) => rowOn(exchange, coin)));
  net.at.set(BYBIT_PRELAUNCH, () => SERVED.BYBIT.wrap([]));
  _loadVenueRecordsForTest(Object.fromEntries(LISTED.map((exchange) => [exchange, [
    ...(SERVED[exchange].crypto === undefined ? [] : [[nameOn(exchange, 'BTC'), SERVED[exchange].crypto] as const]),
    ...(stocks[exchange] ?? []).map((coin) => [nameOn(exchange, coin), SERVED[exchange].stock] as const),
  ]])));
}
async function read(...exchanges: ExchangeId[]): Promise<void> {
  for (const e of exchanges.length > 0 ? exchanges : PROMOTED_VENUE_IDS) await (e === 'HL' ? listHlMarkets() : refreshVenueList(e));
}
/** What the gate throws, or null when the call goes through. */
function refusal(coin: string, exchange: ExchangeId): TradFiSymbolUnsupportedOnVenueError | null {
  try {
    assertListed(coin, exchange);
    return null;
  } catch (e) {
    expect(e).toBeInstanceOf(TradFiSymbolUnsupportedOnVenueError);
    return e as TradFiSymbolUnsupportedOnVenueError;
  }
}
const askedFor = (exchange: Listed): number => net.asked.filter((u) => u === SERVED[exchange].url).length;

let warn: ReturnType<typeof vi.spyOn>;
let log: ReturnType<typeof vi.spyOn>;
const warned = (): string[] => warn.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[venue-listing]'));
const logged = (): string[] => log.mock.calls.map((c) => String(c[0])).filter((l) => l.startsWith('[venue-listing]'));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  log = vi.spyOn(console, 'log').mockImplementation(() => {});
  net.reset();
  _resetVenueListingForTest();
  _resetAdmissionStatusCacheForTest();
  _resetHyperliquidMetaCache();
  world({});
});
afterEach(() => {
  _resetVenueListingForTest();
  _clearAssetClassCache();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('AC 2.1 — each row of the gate\'s table', () => {
  it('no list we may rely on (never read): the call goes through', async () => {
    world({ BINANCE: ['RIVN'] });
    await read('BINANCE');
    expect(readListing('RIVN', 'KUCOIN')).toEqual({ state: 'unknown' });
    expect(refusal('RIVN', 'KUCOIN')).toBeNull();
  });

  it('a list older than its validity: the call goes through, and is refused again once it is read', async () => {
    world({ BINANCE: ['RIVN'] });
    await read();
    vi.setSystemTime(NOW + TTL - 1);
    expect(refusal('RIVN', 'KUCOIN')).not.toBeNull();
    vi.setSystemTime(NOW + TTL);
    expect(readListing('RIVN', 'KUCOIN')).toEqual({ state: 'unknown' });
    expect(refusal('RIVN', 'KUCOIN')).toBeNull();
    await read();
    expect(refusal('RIVN', 'KUCOIN')).not.toBeNull();
  });

  it('an incomplete list (Bybit names a next page): the call goes through', async () => {
    world({ BINANCE: ['RIVN'] });
    net.at.set(SERVED.BYBIT.url, () => ({ result: { list: [rowOn('BYBIT', 'BTC')], nextPageCursor: 'page-2' } }));
    await expect(refreshVenueList('BYBIT')).rejects.toThrow(/BYBIT/);
    await read('BINANCE');
    expect(refusal('RIVN', 'BYBIT')).toBeNull();
    serve('BYBIT');
    await read('BYBIT');
    expect(refusal('RIVN', 'BYBIT')?.suggestedVenues).toEqual(['BINANCE']);
  });

  it('listed and trading: the call goes through', async () => {
    world({ BINANCE: ['RIVN'], KUCOIN: ['RIVN'] });
    await read();
    expect(readListing('RIVN', 'KUCOIN')).toEqual({ state: 'trading', readAt: NOW });
    expect(refusal('RIVN', 'KUCOIN')).toBeNull();
  });

  it('absent while others trade it: today\'s refusal, naming the exchanges that trade it now and the list\'s read day', async () => {
    vi.setSystemTime(Date.parse('2026-12-21T23:58:00Z'));
    world({ GATE: ['RIVN'], BINANCE: ['RIVN'], OKX: ['RIVN'], BITGET: ['RIVN'] });
    // On a list, but not trading: neither is an answer to "where can I trade it".
    serve('OKX', rowOn('OKX', 'RIVN', { state: 'suspend' }));
    serve('BITGET', rowOn('BITGET', 'RIVN', { symbolStatus: 'something new' }));
    await read();
    vi.setSystemTime(Date.parse('2026-12-22T00:03:00Z'));
    const e = refusal('RIVN', 'KUCOIN');
    expect(e).toMatchObject({ coin: 'RIVN', requestedExchange: 'KUCOIN', suggestedVenues: ['BINANCE', 'GATE'], probedAt: '2026-12-21' });
    expect(e?.message).toBe('RIVN is not listed on KUCOIN as of 2026-12-21. Supported venues for RIVN: BINANCE, GATE.');
  });

  it('the day in a refusal is that of the refusing exchange\'s own list, not of the lists it suggests', async () => {
    world({ BINANCE: ['RIVN'] });
    vi.setSystemTime(Date.parse('2026-12-21T23:58:00Z'));
    await read('KUCOIN');
    vi.setSystemTime(Date.parse('2026-12-22T00:03:00Z'));
    await read('BINANCE');
    expect(refusal('RIVN', 'KUCOIN')).toMatchObject({ suggestedVenues: ['BINANCE'], probedAt: '2026-12-21' });
  });

  it('absent, and no other exchange trades it now: the call goes through', async () => {
    world({ BINANCE: ['RIVN'], OKX: ['RIVN'] });
    serve('BINANCE', rowOn('BINANCE', 'RIVN', { status: 'PENDING_TRADING' }));
    serve('OKX', rowOn('OKX', 'RIVN', { state: 'expired' }));
    await read();
    expect(readListing('RIVN', 'KUCOIN').state).toBe('absent');
    expect(refusal('RIVN', 'KUCOIN')).toBeNull();
  });

  it('a coin that is no stock here goes through, and no list is looked at', () => {
    vi.stubEnv('VITEST', ''); // as in production: a TradFi call that meets an unread list starts a read
    // On GATE `SPX` is a coin; on OKX the same letters are an index. GATE's own record decides for GATE.
    _loadVenueRecordsForTest({ GATE: [['SPX_USDT', '']], OKX: [['SPX-USDT-SWAP', '3']] });
    for (const [coin, exchange] of [['BTC', 'KUCOIN'], ['NOSUCHCOIN', 'BYBIT'], ['SPX', 'GATE']] as const) {
      expect(refusal(coin, exchange)).toBeNull();
    }
    expect(net.asked).toEqual([]);
  });

  it('a coin another exchange lists as crypto is never suggested there', async () => {
    world({ BINANCE: ['RIVN'] });
    serve('GATE', rowOn('GATE', 'RIVN'));
    // KuCoin's class record outlives the listing it came from, so there the coin is still a stock.
    _loadVenueRecordsForTest({ BINANCE: [['RIVNUSDT', 'EQUITY']], GATE: [['RIVN_USDT', '']], KUCOIN: [['RIVNUSDTM', 'US.STOCK']] });
    await read();
    expect(readListing('RIVN', 'GATE').state).toBe('trading');
    expect(refusal('RIVN', 'KUCOIN')?.suggestedVenues).toEqual(['BINANCE']);
  });

  const other = (exchange: Listed): Listed => (exchange === 'BINANCE' ? 'OKX' : 'BINANCE');
  const GONE: Array<[Listed, Row]> = [
    ['BINANCE', { status: 'SETTLING' }], ['BINANCE', { status: 'DELIVERED' }], ['ASTER', { status: 'SETTLING' }],
    ['BYBIT', { status: 'Closed' }], ['OKX', { state: 'expired' }], ['GATE', { status: 'delisted' }],
    ['HTX', { contract_status: 0 }], ['HTX', { contract_status: 8 }], ['KUCOIN', { status: 'Settled' }],
    ['MEXC', { state: 2 }], ['PHEMEX', { status: 'Delisted' }], ['XT', { openSwitch: false, offTime: PAST }],
  ];
  it.each(GONE)('%s says %j: delisted, so refused like an absent coin', async (exchange, change) => {
    world({ [other(exchange)]: ['RIVN'] });
    serve(exchange, rowOn(exchange, 'RIVN', change));
    await read();
    expect(readListing('RIVN', exchange)).toEqual({ state: 'absent', readAt: NOW });
    expect(refusal('RIVN', exchange)?.suggestedVenues).toEqual([other(exchange)]);
  });

  const STILL_LISTED: Array<[Listed, Row]> = [
    ['BINANCE', { status: 'PENDING_TRADING' }], ['BINANCE', { status: 'A_NEW_STATUS' }], ['ASTER', { status: 'PRE_SETTLE' }],
    ['BYBIT', { status: 'Delivering' }], ['OKX', { state: 'suspend' }], ['OKX', { state: 'preopen' }],
    ['BITGET', { symbolStatus: 'off' }], ['BITGET', { symbolStatus: 'maintain' }], ['BINGX', { status: 25 }],
    ['BINGX', { status: 0 }], ['GATE', { status: 'delisting' }], ['GATE', { in_delisting: true }],
    ['HTX', { contract_status: 3 }], ['KUCOIN', { status: 'Paused' }], ['MEXC', { state: 4 }], ['PHEMEX', { status: undefined }],
    ['WHITEBIT', { tradesEnabled: false }], ['WHITEBIT', { delistedAt: PAST }], ['XT', { openSwitch: false }],
    ['XT', { offTime: PAST }],
  ];
  it.each(STILL_LISTED)('%s says %j: still listed, so the call goes through and nobody is sent there', async (exchange, change) => {
    world({ [other(exchange)]: ['RIVN'] });
    serve(exchange, rowOn(exchange, 'RIVN', change));
    await read();
    expect(readListing('RIVN', exchange)).toEqual({ state: 'listed', readAt: NOW });
    expect(refusal('RIVN', exchange)).toBeNull();
    const third = LISTED.find((e) => e !== exchange && e !== other(exchange))!;
    expect(refusal('RIVN', third)?.suggestedVenues).toEqual([other(exchange)]);
  });

  it('WEEX publishes no status: a contract on its list trades, one that isn\'t is absent', async () => {
    world({ WEEX: ['RIVN'], BINANCE: ['AAPL'] });
    await read();
    expect(readListing('RIVN', 'WEEX').state).toBe('trading');
    expect(refusal('RIVN', 'KUCOIN')?.suggestedVenues).toEqual(['WEEX']);
    expect(refusal('AAPL', 'WEEX')?.suggestedVenues).toEqual(['BINANCE']);
  });

  it('every exchange is asked by its own name for the contract', async () => {
    const gold: Record<Listed, string> = {
      BINANCE: 'XAUUSDT', BYBIT: 'XAUUSDT', OKX: 'XAU-USDT-SWAP', BITGET: 'XAUUSDT', ASTER: 'GOLDUSDT', BINGX: 'XAUT-USDT', GATE: 'XAU_USDT',
      HTX: 'XAU-USDT', KUCOIN: 'XAUTUSDTM', MEXC: 'XAUT_USDT', PHEMEX: 'XAUUSDT', WHITEBIT: 'XAU_PERP', XT: 'gold_usdt', WEEX: 'GOLDUSDT',
    };
    const platinum = { XT: 'xpt_usdt', WEEX: 'XPTUSDT' }; // these two call gold as we do, and platinum by their own name
    for (const exchange of LISTED) serve(exchange, SERVED[exchange].open(gold[exchange]));
    for (const exchange of ['XT', 'WEEX'] as const) serve(exchange, ...[gold, platinum].map((names) => SERVED[exchange].open(names[exchange])));
    await read();
    for (const exchange of PROMOTED_VENUE_IDS) expect([exchange, readListing('GOLD', exchange).state]).toEqual([exchange, 'trading']);
    for (const exchange of ['XT', 'WEEX'] as const) expect([exchange, readListing('PLATINUM', exchange).state]).toEqual([exchange, 'trading']);
  });

  it('an error of our own never refuses a call: it goes through and is logged', async () => {
    world({ BINANCE: ['RIVN'] });
    await read();
    expect(refusal('RIVN', 'KUCOIN')).not.toBeNull();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => { throw new Error('a bug of ours'); });
    expect(refusal('RIVN\n', 'KUCOIN')).toBeNull();
    clock.mockRestore();
    expect(warned()).toEqual([expect.stringMatching(/a bug of ours.*goes through/)]);
    expect(warned()[0]).not.toContain('\n'); // a caller's name can't start a log line of its own
  });
});

describe('Hyperliquid answers from its own listing', () => {
  it('trading, flagged as delisted, absent, and a name two live markets still share', async () => {
    net.hl.xyz = ['xyz:GOLD', 'xyz:RIVN', 'xyz:HIMS', 'xyz:RDDT'];
    net.hl.standard = ['BTC', ...Array<string>(216).fill(''), 'RDDT']; // a coin HL listed after its first stocks
    net.hl.delisted = new Set(['xyz:HIMS']); // HL sets this flag on a stock it has listed but not started, too: no proof
    world({ BINANCE: ['RIVN', 'HIMS', 'AAPL', 'RDDT'] });
    expect(readListing('RIVN', 'HL')).toEqual({ state: 'unknown' });
    await read();
    const states = ['RIVN', 'HIMS', 'AAPL', 'RDDT'].map((coin) => readListing(coin, 'HL').state);
    expect(states).toEqual(['trading', 'listed', 'absent', 'unknown']);
    expect(refusal('RIVN', 'HL')).toBeNull();
    expect(refusal('HIMS', 'HL')).toBeNull();
    expect(refusal('HIMS', 'KUCOIN')?.suggestedVenues).toEqual(['BINANCE']); // nor does HL trade it
    expect(refusal('AAPL', 'HL')?.suggestedVenues).toEqual(['BINANCE']);
    expect(refusal('RDDT', 'HL')).toBeNull();
    expect(refusal('RIVN', 'KUCOIN')?.suggestedVenues).toEqual(['HL', 'BINANCE']);
  });

  it('is held to the same validity as every other list', async () => {
    world({ BINANCE: ['AAPL'] });
    await read();
    expect(refusal('AAPL', 'HL')).not.toBeNull();
    vi.setSystemTime(NOW + TTL);
    await read('BINANCE');
    expect(refusal('AAPL', 'HL')).toBeNull();
  });
});

describe('the lists themselves', () => {
  it('every exchange the tools serve has one, at the address that exchange serves it', () => {
    expect(LISTED.map((e) => [e, gateList(e)?.urls])).toEqual(LISTED.map((e) => [
      e, e === 'BYBIT' ? [SERVED.BYBIT.url, BYBIT_PRELAUNCH] : [SERVED[e].url],
    ]));
    expect(PROMOTED_VENUE_IDS.filter((e) => gateList(e) === null)).toEqual(['HL']); // its adapter keeps it
  });

  it('a failed refresh keeps the last good list and the time it was read', async () => {
    world({ BINANCE: ['RIVN'] });
    await read();
    vi.setSystemTime(NOW + 0.9 * TTL);
    for (const broken of [() => { throw new Error('503'); }, () => ({ code: 'oops' }), () => SERVED.KUCOIN.wrap([])]) {
      net.at.set(SERVED.KUCOIN.url, broken);
      await expect(refreshVenueList('KUCOIN')).rejects.toThrow();
      expect(lastVenueList('KUCOIN')?.readAt).toBe(NOW);
      expect(refusal('RIVN', 'KUCOIN')?.suggestedVenues).toEqual(['BINANCE']);
    }
  });

  it('is read again from 80 % of its validity on, and not before', async () => {
    await read('GATE');
    vi.setSystemTime(NOW + 0.8 * TTL - 1);
    await read('GATE');
    expect(askedFor('GATE')).toBe(1);
    vi.setSystemTime(NOW + 0.8 * TTL);
    await read('GATE');
    expect(askedFor('GATE')).toBe(2);
    expect(lastVenueList('GATE')?.readAt).toBe(NOW + 0.8 * TTL);
  });

  it('Bybit keeps its pre-market contracts out of the main list: they are listed, not absent', async () => {
    world({ BINANCE: ['RIVN'] });
    net.at.set(BYBIT_PRELAUNCH, () => SERVED.BYBIT.wrap([rowOn('BYBIT', 'RIVN', { status: 'PreLaunch' })]));
    await read();
    expect(readListing('RIVN', 'BYBIT').state).toBe('listed');
    expect(refusal('RIVN', 'BYBIT')).toBeNull();
    // Read first, so a contract that opens between the two reads is on one of them.
    expect(net.asked.filter((u) => u.startsWith(SERVED.BYBIT.url))).toEqual([BYBIT_PRELAUNCH, SERVED.BYBIT.url]);
  });

  it('half of Bybit\'s two lists is no list: the call goes through', async () => {
    world({ BINANCE: ['RIVN'] });
    net.at.set(BYBIT_PRELAUNCH, () => { throw new Error('504'); });
    await read('BINANCE');
    await expect(refreshVenueList('BYBIT')).rejects.toThrow('504');
    expect(refusal('RIVN', 'BYBIT')).toBeNull();
  });

  it('Bybit\'s list goes on past its first page: the contracts of every page are on it, and the pre-market ones', async () => {
    net.at.set(SERVED.BYBIT.url, bybitFirstPage);
    net.at.set(BYBIT_PAGE_2, () => bybitPage(['MARSCOINUSDT', 'ZSUSDT']));
    net.at.set(BYBIT_PRELAUNCH, () => bybitPage(['OPENAIUSDT'], 'more', 'PreLaunch')); // one page today; if it grows, the same way
    net.at.set(`${BYBIT_PRELAUNCH}&cursor=more`, () => bybitPage(['BPUSDT'], '', 'PreLaunch'));
    await read('BYBIT');
    expect(['0G', 'MARA', 'MARSCOIN', 'ZS', 'OPENAI', 'BP', 'RIVN'].map((coin) => readListing(coin, 'BYBIT').state))
      .toEqual(['trading', 'trading', 'trading', 'trading', 'listed', 'listed', 'absent']);
    expect(net.asked).toEqual([BYBIT_PRELAUNCH, `${BYBIT_PRELAUNCH}&cursor=more`, SERVED.BYBIT.url, BYBIT_PAGE_2]);
  });

  it.each<[string, () => unknown, number]>([
    ['fails', () => { throw new Error('504'); }, 2],
    ['is refused inside the answer', () => ({ ...bybitPage([]), retCode: 10001, retMsg: 'params error: cursor is invalid' }), 2],
    ['names itself as the next one', () => bybitPage(['MARSCOINUSDT', 'ZSUSDT'], BYBIT_CURSOR), 4],
  ])('Bybit\'s second page %s: part of a list, so the last good one stays', async (_what, secondPage, known) => {
    world({ BINANCE: ['RIVN'] });
    await read('BINANCE', 'BYBIT');
    vi.setSystemTime(NOW + 0.8 * TTL);
    net.at.set(SERVED.BYBIT.url, bybitFirstPage);
    net.at.set(BYBIT_PAGE_2, secondPage);
    await expect(refreshVenueList('BYBIT')).rejects.toThrow('BYBIT answered with part of its list');
    expect(net.asked.filter((url) => url === BYBIT_PAGE_2)).toHaveLength(1);
    expect(await venueStatus('BYBIT', undefined)).toMatchObject({ state: 'ok', map: { size: known } }); // admission takes what it got
    expect(lastVenueList('BYBIT')?.readAt).toBe(NOW);
    expect(refusal('RIVN', 'BYBIT')?.suggestedVenues).toEqual(['BINANCE']);
  });

  it('ten pages are a whole list, and an eleventh is never asked for', async () => {
    const page = (n: number): string => (n === 1 ? SERVED.BYBIT.url : `${SERVED.BYBIT.url}&cursor=${n}`);
    const servePages = (count: number): void => {
      for (let n = 1; n <= count; n++) net.at.set(page(n), () => bybitPage([`COIN${n}USDT`], n < count ? String(n + 1) : ''));
    };
    servePages(10);
    await read('BYBIT');
    expect(readListing('COIN10', 'BYBIT').state).toBe('trading');
    vi.setSystemTime(NOW + 0.8 * TTL);
    servePages(11);
    await expect(refreshVenueList('BYBIT')).rejects.toThrow('BYBIT answered with part of its list');
    expect(net.asked).toContain(page(10));
    expect(net.asked).not.toContain(page(11));
  });

  it('a list that fits on one page costs one request, and is as old as that request', async () => {
    const [bybit, okx] = [SERVED.BYBIT, SERVED.OKX];
    net.at.set(okx.url, () => {
      vi.setSystemTime(NOW + 5_000); // it took five seconds to answer
      return okx.wrap([rowOn('OKX', 'BTC')]);
    });
    await read('OKX');
    expect(lastVenueList('OKX')?.readAt).toBe(NOW);
    await read(...LISTED);
    expect([...net.asked].sort()).toEqual([...LISTED.map((e) => SERVED[e].url), BYBIT_PRELAUNCH].sort());
    expect(net.asked.filter((url) => url.startsWith(bybit.url))).toEqual([BYBIT_PRELAUNCH, bybit.url]);
  });

  it('what admission reads counts only as a whole list, and for Bybit only with the other half', async () => {
    world({ BINANCE: ['RIVN'] });
    await read('BINANCE');
    await venueStatus('BYBIT', undefined); // the main list alone
    expect(refusal('RIVN', 'BYBIT')).toBeNull();
    world({ BINANCE: ['RIVN'], BYBIT: ['RIVN'] });
    await read('BYBIT');
    vi.setSystemTime(NOW + 0.8 * TTL);
    await read('BYBIT');
    vi.setSystemTime(NOW + TTL);
    net.at.set(SERVED.BYBIT.url, () => ({ result: { list: [rowOn('BYBIT', 'BTC')], nextPageCursor: 'page-2' } }));
    const asked = askedFor('BYBIT');
    expect((await venueStatus('BYBIT', undefined)).map?.size).toBe(1); // admission takes what it got, as before
    expect(askedFor('BYBIT')).toBe(asked + 1);
    expect(readListing('RIVN', 'BYBIT').state).toBe('trading');
  });

  it('Bybit\'s two lists are renewed together: a contract that opened in between is on one of them', async () => {
    world({ BINANCE: ['RIVN'] });
    net.at.set(BYBIT_PRELAUNCH, () => SERVED.BYBIT.wrap([rowOn('BYBIT', 'RIVN', { status: 'PreLaunch' })]));
    await read();
    vi.setSystemTime(NOW + 0.5 * TTL);
    await venueStatus('BYBIT', undefined); // admission reads the main list alone; then RIVN opens
    net.at.set(BYBIT_PRELAUNCH, () => SERVED.BYBIT.wrap([]));
    net.at.set(SERVED.BYBIT.url, () => { throw new Error('504'); });
    vi.setSystemTime(NOW + 0.8 * TTL);
    await expect(refreshVenueList('BYBIT')).rejects.toThrow('504');
    expect(readListing('RIVN', 'BYBIT').state).toBe('listed'); // the pair we had stands, both of it
    serve('BYBIT', rowOn('BYBIT', 'RIVN'));
    await refreshVenueList('BYBIT');
    expect(readListing('RIVN', 'BYBIT').state).toBe('trading');
  });

  it('admission\'s own status read fills the list too, and its answer for an inline source is unchanged', async () => {
    expect((await venueStatus('GATE', undefined)).state).toBe('ok');
    expect(lastVenueList('GATE')?.readAt).toBe(NOW);
    await read('GATE');
    expect(askedFor('GATE')).toBe(1);
    await read('KUCOIN');
    expect(await venueStatus('KUCOIN', undefined)).toEqual({ map: null, state: 'unavailable' });
    expect(askedFor('KUCOIN')).toBe(1);
  });

  it('an exchange without a list does not compile', { timeout: 120_000 }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'venue-list-'));
    try {
      const source = fs.readFileSync(path.join(ROOT, 'src/lib/universe-admission.ts'), 'utf8').replace(/from '\.\.\/types\.js'/g, "from './types.js'");
      const union = /export type ExchangeId =[^;]+;/.exec(fs.readFileSync(path.join(ROOT, 'src/types.ts'), 'utf8'))?.[0];
      expect(union).toBeTruthy();
      fs.writeFileSync(path.join(dir, 'types.ts'), `${union}\n`);
      const without = (exchange: string, field: string): string => {
        const block = new RegExp(`\\n  ${exchange}: \\{\\n[\\s\\S]*?\\n  \\},\\n`).exec(source)![0];
        const cut = block.replace(new RegExp(`\\n    ${field}: [^\\n]+`), '');
        expect(cut, `${exchange} declares ${field}`).not.toBe(block);
        return source.replace(block, () => cut);
      };
      const files: Record<string, string> = {
        whole: source, HL: without('HL', 'list'), WEEX: without('WEEX', 'gateUrl'), KUCOIN: without('KUCOIN', 'gateUrl'),
        MEXC: without('MEXC', 'gateUrl'), GATE: without('GATE', 'isDelisted'),
      };
      for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, `${name}.ts`), text);
      const tsc = spawnSync(path.join(ROOT, 'node_modules/.bin/tsc'), [
        '--noEmit', '--strict', '--target', 'ES2022', '--module', 'Node16', '--moduleResolution', 'Node16',
        ...Object.keys(files).map((name) => path.join(dir, `${name}.ts`)),
      ], { cwd: dir, encoding: 'utf8' });
      const failing = new Set([...tsc.stdout.matchAll(/(\w+)\.ts\(\d+,\d+\): error/g)].map((m) => m[1]));
      expect([...failing].sort()).toEqual(['GATE', 'HL', 'KUCOIN', 'MEXC', 'WEEX']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('AC 2.2 — no call waits for a list', () => {
  it('a read that never answers delays nothing: the call goes through at once', () => {
    vi.stubEnv('VITEST', '');
    world({ BINANCE: ['RIVN'] });
    for (const exchange of LISTED) net.at.set(SERVED[exchange].url, NEVER);
    const before = vi.getTimerCount();
    expect(assertListed('RIVN', 'KUCOIN')).toBeUndefined(); // synchronous: there is nothing to await
    expect(net.asked).toEqual([SERVED.KUCOIN.url]);
    expect(vi.getTimerCount()).toBeGreaterThan(before); // the read runs behind the call, on its own limit
  });

  it('without a server the call that meets an unread list starts the read, and later calls use it', async () => {
    vi.stubEnv('VITEST', '');
    world({ BINANCE: ['RIVN'] });
    expect(refusal('RIVN', 'KUCOIN')).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    expect([askedFor('KUCOIN'), askedFor('BINANCE')]).toEqual([1, 0]); // KUCOIN decides whether anyone else is asked
    expect(refusal('RIVN', 'KUCOIN')).toBeNull(); // absent, but nobody else's list is read yet
    await vi.advanceTimersByTimeAsync(0);
    expect(askedFor('BINANCE')).toBe(1);
    expect(refusal('RIVN', 'KUCOIN')?.suggestedVenues).toEqual(['BINANCE']);
    expect(askedFor('KUCOIN')).toBe(1);
    expect(log).not.toHaveBeenCalled(); // stdout is the protocol there
  });

  it('a list that can\'t be read is asked for once a minute, however many calls meet it', async () => {
    vi.stubEnv('VITEST', '');
    world({ BINANCE: ['RIVN'] });
    net.at.set(SERVED.KUCOIN.url, () => { throw new Error('503'); });
    for (let second = 0; second < 60; second++) {
      expect(refusal('RIVN', 'KUCOIN')).toBeNull();
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(askedFor('KUCOIN')).toBe(1);
    expect(refusal('RIVN', 'KUCOIN')).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    expect(askedFor('KUCOIN')).toBe(2);
  });

  it('a short script starts no read, since its coins come from the exchange\'s own list, and neither does a test', async () => {
    expect(refusal('GOLD', 'KUCOIN')).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    expect(net.asked).toEqual([]);
    vi.stubEnv('VITEST', '');
    const entry = process.argv[1];
    process.argv[1] = '/app/dist/scripts/seed-signals.js';
    try {
      expect(refusal('GOLD', 'KUCOIN')).toBeNull();
      await vi.advanceTimersByTimeAsync(0);
      expect(net.asked).toEqual([]);
    } finally {
      process.argv[1] = entry;
    }
    expect(refusal('GOLD', 'KUCOIN')).toBeNull();
    await vi.advanceTimersByTimeAsync(0);
    expect(net.asked).toEqual([SERVED.KUCOIN.url]);
  });
});

describe('the server keeps the lists fresh', () => {
  const MINUTE = 60_000;

  it.each(['legacy', 'enforce'])('reads every list at start and again at 80 %% of its validity (UNIVERSE_ADMISSION_MODE=%s)', async (mode) => {
    vi.stubEnv('UNIVERSE_ADMISSION_MODE', mode);
    startVenueListingWarmer();
    await vi.advanceTimersByTimeAsync(0);
    const once = net.asked.length;
    expect(LISTED.map(askedFor)).toEqual(LISTED.map(() => 1));
    expect(listingCensus().unread).toEqual([]);
    await vi.advanceTimersByTimeAsync(7 * MINUTE);
    expect(net.asked).toHaveLength(once);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(LISTED.map(askedFor)).toEqual(LISTED.map(() => 2));
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(listingCensus().unread).toEqual([]);
  });

  it('one exchange at a time, and no tick joins a round that still runs', async () => {
    net.delayMs = 7_000; // a round takes longer than a tick
    startVenueListingWarmer();
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    expect(net.mostBusy).toBe(1);
    expect(LISTED.map(askedFor)).toEqual(LISTED.map(() => 1));
  });

  it('starts once, and never keeps the process alive', async () => {
    const interval = vi.spyOn(globalThis, 'setInterval');
    startVenueListingWarmer();
    const timers = vi.getTimerCount();
    startVenueListingWarmer();
    expect(vi.getTimerCount()).toBe(timers);
    await vi.advanceTimersByTimeAsync(0);
    expect(LISTED.map(askedFor)).toEqual(LISTED.map(() => 1));
    expect(interval).toHaveBeenCalledTimes(1);
    expect(interval.mock.results[0].value.hasRef()).toBe(false);
  });

  it('reads Hyperliquid in the customers\' request class, because their own calls join that read, and the others behind them', async () => {
    startVenueListingWarmer();
    await vi.advanceTimersByTimeAsync(0);
    const { 'api.hyperliquid.xyz': hl, ...others } = Object.fromEntries(net.readAs);
    expect(hl).toEqual(new Set(['interactive']));
    expect(Object.values(others)).toEqual(LISTED.map(() => new Set(['batch'])));
  });

  it('one exchange that fails or hangs costs only its own list, and is reported once until it answers', async () => {
    world({ BINANCE: ['RIVN'] });
    const answer = net.at.get(SERVED.OKX.url)!;
    net.at.set(SERVED.OKX.url, () => { throw new Error('503 from OKX'); });
    net.at.set(SERVED.HTX.url, NEVER);
    startVenueListingWarmer();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(listingCensus().unread).toEqual(['OKX', 'HTX']);
    expect(refusal('RIVN', 'WEEX')?.suggestedVenues).toEqual(['BINANCE']); // WEEX comes last in the round
    expect(warned().filter((l) => l.includes('OKX') && l.includes('503 from OKX'))).toHaveLength(1);
    expect(warned().filter((l) => l.includes('HTX'))).toHaveLength(1);
    net.at.set(SERVED.OKX.url, answer);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(listingCensus().unread).toEqual(['HTX']);
    expect(warned().filter((l) => l.includes('OKX') && l.includes('again'))).toHaveLength(1);
  });

  it('an HL listing it could not renew counts as unread once it is too old', async () => {
    startVenueListingWarmer();
    await vi.advanceTimersByTimeAsync(0);
    net.hl.fails = true;
    await vi.advanceTimersByTimeAsync(11 * MINUTE);
    expect(listingCensus().unread).toEqual(['HL']);
    expect(warned().filter((l) => l.includes('HL:'))).toHaveLength(1);
  });

  it('a call never starts a read of its own while the server refreshes', async () => {
    vi.stubEnv('VITEST', '');
    world({ BINANCE: ['RIVN'] });
    net.at.set(SERVED.KUCOIN.url, () => { throw new Error('503'); });
    startVenueListingWarmer();
    await vi.advanceTimersByTimeAsync(1_000);
    const asked = net.asked.length;
    expect(refusal('RIVN', 'KUCOIN')).toBeNull();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(net.asked).toHaveLength(asked);
  });

  it('is started by the HTTP server alone, once it listens', () => {
    const callers = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') && /(?<!function )\bstartVenueListingWarmer\(/.test(fs.readFileSync(path.join(ROOT, 'src', f), 'utf8')));
    expect(callers).toEqual(['index.ts']);
    const index = fs.readFileSync(path.join(ROOT, 'src/index.ts'), 'utf8');
    expect(index.match(/\bstartVenueListingWarmer\(\)/g)).toHaveLength(1);
    expect(index.indexOf('startVenueListingWarmer()')).toBeGreaterThan(index.indexOf('app.listen('));
    expect(index.indexOf('startVenueListingWarmer()')).toBeGreaterThan(index.indexOf('startPerfStatsWarmer()'));
  });
});

describe('the census: is any contract refused that its exchange trades?', () => {
  it('counts every contract on every list, and none is refused under its own name', async () => {
    world({ BINANCE: ['RIVN', 'AAPL'], KUCOIN: ['RIVN'] });
    serve('GATE', rowOn('GATE', 'RIVN', { status: 'delisted' }));
    await read();
    const census = listingCensus();
    expect(census.unread).toEqual([]);
    expect(census.refusedWhileTrading).toEqual([]);
    expect(census.read).toHaveLength(PROMOTED_VENUE_IDS.length);
    expect(census.read.find((r) => r.exchange === 'HL')).toEqual({ exchange: 'HL', readAt: NOW, contracts: 2, trading: 2, tradfi: 1 });
    expect(census.read.find((r) => r.exchange === 'BINANCE')).toEqual({ exchange: 'BINANCE', readAt: NOW, contracts: 3, trading: 3, tradfi: 2 });
    expect(census.read.find((r) => r.exchange === 'GATE')).toMatchObject({ contracts: 2, trading: 1, tradfi: 0 });
  });

  it('finds a trading contract the gate would refuse', async () => {
    // KuCoin's name for GOLD is XAUTUSDTM. Were it to list GOLDUSDTM instead, asking for GOLD there would be refused.
    world({ BINANCE: ['GOLD'] });
    serve('KUCOIN', SERVED.KUCOIN.open('GOLDUSDTM'));
    await read();
    expect(refusal('GOLD', 'KUCOIN')).not.toBeNull();
    expect(listingCensus().refusedWhileTrading).toEqual([{ exchange: 'KUCOIN', coin: 'GOLD', contract: 'GOLDUSDTM' }]);
  });

  it('the server logs it after the first round, then once an hour, and only a line that says something new', async () => {
    startVenueListingWarmer();
    await vi.advanceTimersByTimeAsync(59 * 60_000);
    expect(logged()).toHaveLength(1);
    expect(logged()[0]).toContain('15 of 15 lists read: 16 contracts, 16 trading, 1 of them TradFi; 0 trading contracts refused');
    // The first round can run before the asset classes are in. The next line has the counts right.
    world({ BINANCE: ['RIVN'] });
    await vi.advanceTimersByTimeAsync(120 * 60_000);
    expect(logged()).toHaveLength(2);
    expect(logged()[1]).toContain('17 contracts, 17 trading, 2 of them TradFi; 0 trading contracts refused');
    serve('KUCOIN', SERVED.KUCOIN.open('GOLDUSDTM'));
    await vi.advanceTimersByTimeAsync(180 * 60_000);
    expect(logged()).toHaveLength(2);
    expect(warned().filter((l) => l.includes('1 trading contract refused: KUCOIN GOLD (GOLDUSDTM)'))).toHaveLength(1);
  });
});

describe('AC 3.5 — our own seeding of the pairs the gate opens waits', () => {
  const UNTIL = Date.parse('2027-01-10T10:00:00Z'); // the registered test on these four exchanges counts rows up to here
  /** Every pair the typed table refused there although the exchange lists it (2026-12-22). None has a row yet. */
  const OPENED: Partial<Record<ExchangeId, string>> = {
    BINANCE: 'RIVN HIMS DKNG URNM XLE BX',
    BYBIT: 'NFLX COST HIMS USAR BX XLE RIVN NATGAS DKNG URNM',
    OKX: 'SOFTBANK KIOXIA HYUNDAI XLE JP225 RIVN URNM BX DKNG KR200',
    BITGET: 'SP500 KIOXIA JP225 SOFTBANK BX URNM DXY KR200 DKNG RIVN',
  };
  /** The coins the seeder asks for when it is given `coins` at `at`. */
  async function seededAt(at: number, exchange: ExchangeId, coins: string[], lane: 'restricted' | 'universe' = 'restricted'): Promise<string[]> {
    vi.setSystemTime(at);
    vi.mocked(getTradeSignal).mockReset();
    vi.mocked(getTradeSignal).mockResolvedValue({ call: 'HOLD', confidence: 50, price: 1 } as Awaited<ReturnType<typeof getTradeSignal>>);
    vi.spyOn(UNIVERSE_FETCHERS, exchange).mockResolvedValue(coins);
    const run = runVenueSeed(exchange, { timeframe: '1h', top: 0, idempotencyWindow: 0, restrictedCoins: lane === 'restricted' ? coins : null });
    await vi.runAllTimersAsync();
    const asked = vi.mocked(getTradeSignal).mock.calls.map(([input]) => input.coin);
    expect(await run).toMatchObject({ failed: false, errors: 0, seeded: asked.length });
    return asked;
  }
  const heldLines = (): string[] => log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes(' held until '));

  it.each(Object.entries(OPENED) as [ExchangeId, string][])('%s: not one of them before the date, all of them from it on', async (exchange, list) => {
    const coins = ['BTC', ...list.split(' '), 'TSLA'];
    expect(await seededAt(NOW, exchange, coins)).toEqual(['BTC', 'TSLA']);
    expect(await seededAt(UNTIL - 60_000, exchange, coins, 'universe')).toEqual(['BTC', 'TSLA']);
    expect(await seededAt(UNTIL, exchange, coins)).toEqual(coins);
    expect(await seededAt(UNTIL, exchange, coins, 'universe')).toEqual(coins);
  });

  it('a pair is held, not a coin: RIVN is seeded on GATE, HYUNDAI on BINANCE and NFLX on OKX', async () => {
    expect(await seededAt(NOW, 'GATE', ['RIVN', 'HYUNDAI', 'NFLX'])).toEqual(['RIVN', 'HYUNDAI', 'NFLX']);
    expect(await seededAt(NOW, 'BINANCE', ['HYUNDAI', 'NFLX'])).toEqual(['HYUNDAI', 'NFLX']);
    expect(await seededAt(NOW, 'OKX', ['NFLX'])).toEqual(['NFLX']);
  });

  it('the run\'s log names what it held, and says nothing when it held nothing', async () => {
    await seededAt(NOW, 'BINANCE', ['BTC', 'RIVN', 'XLE']);
    expect(heldLines()).toHaveLength(1);
    expect(heldLines()[0]).toContain('[BINANCE] 2 pairs held until 2027-01-10T10:00:00.000Z: RIVN, XLE');
    log.mockClear();
    await seededAt(NOW, 'BINANCE', ['BTC', 'TSLA']);
    await seededAt(UNTIL, 'BINANCE', ['BTC', 'RIVN', 'XLE']);
    expect(heldLines()).toEqual([]);
  });
});
