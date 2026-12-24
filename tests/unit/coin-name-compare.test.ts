/**
 * coin-name-compare.test.ts — the tools that compare exchanges join by asset, never by text (OPS-COIN-NAMES-W3, CH3).
 *
 * The world is the recorded day. Every exchange knows its contracts by their keys and refuses any other text; its funding
 * feed calls them what the real feeds do: the text of a direct call, not the key. Each number comes from the contract it
 * belongs to, so a leg, a price or a candle of another contract shows.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const NOW = Date.parse('2026-12-23T18:20:00Z');
const HOUR = 3_600_000;

interface Listed { exchange: string; symbol: string; key: string; call: string; rate: number; price: number }
const world = vi.hoisted(() => ({
  /** `exchange|key` → the contract. */
  contracts: new Map<string, Listed>(),
  feeds: new Map<string, Listed[]>(),
  /** Rows Hyperliquid's feed still has for coins it has delisted. */
  delisted: [] as FundingData[],
  /** Whose feed was asked for. */
  feedsAsked: [] as string[],
  /** `exchange|text` the fakes were asked with. */
  asked: [] as string[],
  venueString: {
    HL: 'HlPerp', BINANCE: 'BinPerp', BYBIT: 'BybitPerp', GATE: 'GatePerp', KUCOIN: 'KuCoinPerp', ASTER: 'AsterPerp', OKX: 'OKXPerp', BITGET: 'BitgetPerp',
  } as Record<string, string>,
  /** Whose own list is read. */
  listRead: (_exchange: string): boolean => false,
}));

vi.mock('../../src/lib/exchange-adapter.js', async (orig) => {
  const adapter = (exchange: string) => {
    const contractOf = (coin: string): Listed => {
      world.asked.push(`${exchange}|${coin}`);
      const contract = world.contracts.get(`${exchange}|${coin}`);
      if (!contract) throw new Error(`${exchange} has no contract ${coin}`);
      return contract;
    };
    return {
      getName: () => exchange,
      getPredictedFundings: async () => (world.feedsAsked.push(exchange), world.feeds.get(exchange) ?? []).map(({ call, rate }): FundingData => ({
        coin: call,
        venues: [
          { venue: world.venueString[exchange], fundingRate: rate, nextFundingTime: Date.now() + 3_600_000, intervalHours: 8 },
          // Hyperliquid's feed carries copies of two others, which only the regime tool reads.
          ...(exchange === 'HL' ? ['BinPerp', 'BybitPerp'].map((venue) => ({ venue, fundingRate: rate / 2, nextFundingTime: Date.now() + 3_600_000, intervalHours: 8 })) : []),
        ],
      })).concat(exchange === 'HL' ? world.delisted : []),
      getAssetContext: async (coin: string) => {
        const { rate, price } = contractOf(coin);
        return { coin, funding: rate, fundingAnnualized: rate * 1095, openInterest: 1e6, prevDayPx: price, volume24h: 5e7, oraclePx: price, markPx: price };
      },
      getFundingHistory: async (coin: string, start: number) => {
        const { rate } = contractOf(coin);
        return Array.from({ length: 24 }, (_, i) => ({ time: start + i * 3_600_000, fundingRate: rate }));
      },
      getCandles: async (coin: string, interval: string, start: number, _dex?: string, end = Date.now()) => {
        const { price } = contractOf(coin);
        const step = { '1m': 1, '5m': 5, '15m': 15, '1h': 60, '4h': 240, '1d': 1440 }[interval]! * 60_000;
        const bars = [];
        for (let time = Math.ceil(start / step) * step; time <= end; time += step) {
          const close = price * (1 + 0.01 * Math.sin(time / step / 7));
          bars.push({ time, open: close, high: close * 1.001, low: close * 0.999, close, volume: 1000 });
        }
        return bars;
      },
    };
  };
  return { ...(await orig<object>()), getAdapter: (exchange = 'BINANCE') => adapter(exchange) };
});
vi.mock('../../src/lib/exchange-universe.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/exchange-universe.js')>();
  return {
    ...real,
    fetchVenueUniverse: async (exchange: string) => [...world.contracts.values()].filter((c) => c.exchange === exchange)
      .map(({ key, price }) => ({ coin: key, notionalOI_usd: 1e9, volume24h_usd: 1e9, markPx: price, bidPx: price * 0.9999, askPx: price * 1.0001 })),
    lastVenueList: (exchange: string) => (exchange !== 'HL' && world.listRead(exchange)
      ? { readAt: Date.now() - 1000, pages: [new Map((listed(exchange)).map(({ symbol }) => [symbol, open(exchange, symbol)]))] }
      : null),
  };
  function listed(exchange: string): Listed[] { return [...world.contracts.values()].filter((c) => c.exchange === exchange); }
  /** One open contract as each exchange lists it. */
  function open(exchange: string, symbol: string): Record<string, unknown> {
    const status: Record<string, object> = {
      BINANCE: { status: 'TRADING' }, ASTER: { status: 'TRADING' }, BYBIT: { status: 'Trading' }, OKX: { state: 'live' }, BITGET: { symbolStatus: 'normal' },
      BINGX: { status: 1 }, GATE: { in_delisting: false, status: 'trading' }, HTX: { contract_status: 1 }, KUCOIN: { status: 'Open' }, MEXC: { state: 0 },
      PHEMEX: { status: 'Listed' }, WHITEBIT: { tradesEnabled: true, delistedAt: null }, XT: { openSwitch: true, offTime: null }, WEEX: {},
    };
    return { symbol, ...status[exchange] };
  }
});
vi.mock('../../src/lib/adapters/hyperliquid.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/adapters/hyperliquid.js')>();
  return {
    ...real,
    readHlMarketListing: () => (world.listRead('HL')
      ? {
        loadedAt: Date.now() - 1000, ambiguous: new Map(), names: new Map(), unnamed: [], unread: [],
        markets: new Map([...world.contracts.values()].filter((c) => c.exchange === 'HL').map((c) => [c.key, { market: c.symbol, delisted: false }])),
      }
      : real.readHlMarketListing()),
  };
});

import { _clearAssetClassCache, _loadVenueRecordsForTest } from '../../src/lib/asset-class-detection.js';
import { _setCarryScoresForTest, carryKey } from '../../src/lib/carry-rank-reader.js';
import { PROMOTED_VENUE_IDS } from '../../src/lib/capabilities.js';
import { verdictLeaf, verdictRecordFromRow } from '../../src/lib/call-ledger.js';
import type { CheckRowLedgerSource } from '../../src/lib/call-ledger.js';
import { _useCoinNamesForTest, coinNames } from '../../src/lib/coin-name-edge.js';
import type { CoinNames } from '../../src/lib/coin-name-edge.js';
import type { StoredName } from '../../src/lib/coin-name-store.js';
import { nameContracts } from '../../src/lib/coin-names.js';
import type { ContractFacts } from '../../src/lib/coin-names.js';
import type { TradFiSymbolUnsupportedOnVenueError } from '../../src/lib/errors.js';
import { FUNDING_VENUE_META } from '../../src/lib/funding-venues.js';
import { closeDb } from '../../src/lib/performance-db.js';
import { toPreTradeCheckLogRow } from '../../src/lib/pre-trade-check-log.js';
import { _clearTradFiFundingCache, fetchTradFiFundingByVenue } from '../../src/lib/tradfi-funding.js';
import { assertListed } from '../../src/lib/venue-listing.js';
import { _resetVenueMarketStateCaches, getMergedFundingSnapshot } from '../../src/lib/venue-market-state.js';
import { contractKey, INSERT_OUTCOME_SQL, runLabeler, WORKLIST_SQL } from '../../src/scripts/pre-trade-outcome-labeler.js';
import { getMarketRegime } from '../../src/tools/get-market-regime.js';
import { DEFAULT_PRE_TRADE_CHECK_DEPS, runPreTradeCheck } from '../../src/tools/pre-trade-check.js';
import type { PreTradeCheckDeps, PreTradeCheckResponse } from '../../src/tools/pre-trade-check.js';
import { _resetScanFundingArbCaches, scanFundingArb } from '../../src/tools/scan-funding-arb.js';
import type { ExchangeId, FundingArbOpportunity, FundingData, LicenseInfo, MarketRegimeResult } from '../../src/types.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const fixture = <T>(name: string): T =>
  JSON.parse(gunzipSync(readFileSync(path.join(ROOT, 'tests/fixtures/coin-names', `${name}.json.gz`))).toString('utf8')) as T;

/** The names of the recorded day, as the job stores them. */
function recordedNames(): StoredName[] {
  const contracts = fixture<ContractFacts[]>('contracts');
  const packed = fixture<{ hour: number; closes: Record<string, [number, number, (number | null)[]]> }>('closes');
  const closes = Object.fromEntries(Object.entries(packed.closes).map(([id, [start, first, steps]]) => {
    let level = 100_000;
    const from = packed.hour - 72 + start;
    const later = steps.flatMap((step, i) => (step === null ? [] : [[from + i + 1, ((level += step) * first) / 100_000]]));
    return [id, Object.fromEntries([[from, first], ...later]) as Record<string, number>];
  }));
  const facts = new Map(contracts.map((c) => [`${c.exchange}|${c.symbol}`, c]));
  return nameContracts({ hour: packed.hour, contracts, closes }).rows.map((row) => {
    const { base, display, assetClass } = facts.get(`${row.exchange}|${row.symbol}`)!;
    // The recording is older than the job's rule for these two: what their feeds say is the key.
    const call = row.exchange === 'ASTER' || row.exchange === 'HL' ? row.key : row.call;
    return { ...row, call, base, display, assetClass, namedHour: row.name === null ? null : packed.hour, leftHour: null };
  });
}

const hash = (text: string): number => [...text].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);
/** Its contract as the fake exchange has it. One price per asset, times what one contract holds. */
const asListed = ({ exchange, symbol, key, call, asset, unit }: StoredName): Listed => ({
  exchange, symbol, key, call,
  rate: ((hash(`${exchange}|${symbol}`) % 2000) - 1000) / 100_000,
  price: (10 + (hash(asset) % 990)) * unit * (1 + (hash(symbol) % 10) / 10_000),
});
function list(rows: readonly StoredName[]): void {
  world.contracts.clear();
  world.feeds.clear();
  for (const row of rows) {
    const contract = asListed(row);
    // Two contracts under one key: the adapter asks for the first of them.
    if (!world.contracts.has(`${row.exchange}|${row.key}`)) world.contracts.set(`${row.exchange}|${row.key}`, contract);
    world.feeds.set(row.exchange, [...(world.feeds.get(row.exchange) ?? []), contract]);
  }
}

const LICENSE = { tier: 'internal', key: null, outcome: 'RESOLVED' } as LicenseInfo;
const FUNDING = Object.values(FUNDING_VENUE_META).map((m) => m.exchangeId);
const FIVE: ExchangeId[] = ['HL', 'BINANCE', 'BYBIT', 'OKX', 'BITGET'];
const home = mkdtempSync(path.join(os.tmpdir(), 'coin-name-compare-'));

let DAY: StoredName[];
beforeAll(() => {
  process.env.PERFORMANCE_DB_PATH = path.join(home, 'performance.db');
  DAY = recordedNames();
});
afterAll(() => {
  closeDb();
  delete process.env.PERFORMANCE_DB_PATH;
  rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  list(DAY);
  world.asked.length = 0;
  world.delisted = [];
  world.feedsAsked.length = 0;
  world.listRead = () => false;
});
afterEach(() => {
  _useCoinNamesForTest(null);
  _resetScanFundingArbCaches();
  _resetVenueMarketStateCaches();
  _clearTradFiFundingCache();
  _clearAssetClassCache();
  _setCarryScoresForTest(undefined);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Runs one call with these names, or switched off. */
async function withNames<T>(rows: readonly StoredName[] | null, call: () => T | Promise<T>): Promise<T> {
  vi.stubEnv('COIN_NAMES', rows ? 'on' : 'off');
  _useCoinNamesForTest(rows);
  return call();
}

const rowOf = (exchange: string, symbol: string): StoredName => DAY.find((r) => r.exchange === exchange && r.symbol === symbol)!;
const rateOf = (row: StoredName): number => asListed(row).rate;
/** The asset's contracts there; by its first contract, because nine names stand on two assets. */
const contractsOf = (asset: string, exchanges: readonly string[]): StoredName[] => {
  const its = DAY.filter((r) => r.asset === asset && exchanges.includes(r.exchange));
  expect(its.length, asset).toBeGreaterThan(1);
  return its;
};
/** A contract that its own key doesn't reach counts as nameless (rule 6). */
const CATERPILLAR_ON_BINANCE = 'CATUSDT';
const reached = (r: StoredName): boolean => !(r.exchange === 'BINANCE' && r.symbol === CATERPILLAR_ON_BINANCE);
/** What Binance's feed calls two of its contracts. */
const readable = (r: StoredName): boolean => !(r.exchange === 'BINANCE' && r.call === 'CAT');

/** A row of its own asset; `more` changes it. */
const row = (exchange: ExchangeId, symbol: string, key: string, name: string | null, more: Partial<StoredName> = {}): StoredName => ({
  exchange, symbol, key, call: key, name, asset: `${exchange}:${symbol}`, assetName: name, unit: 1, kind: 'stock', linked: false,
  misses: 0, listed: [], former: [], base: key, display: [], assetClass: null, namedHour: 1, leftHour: null, ...more,
});

// ── AC 3.1 ──

describe('scan_funding_arb joins by asset (AC 3.1)', () => {
  const scan = (): Promise<FundingArbOpportunity[]> =>
    scanFundingArb({ minSpreadBps: 0, limit: 10_000, license: LICENSE }).then((r) => r.opportunities);
  /** `rates` as the scan shows them. */
  const legsOf = (rows: readonly StoredName[]): Record<string, number> =>
    Object.fromEntries(rows.map((r) => [world.venueString[r.exchange], rateOf(r)]));

  it('one asset under two texts is one row, each leg with its own numbers', async () => {
    const before = (await withNames(null, scan)).filter((o) => /^(1000|K)?PEPE$/.test(o.coin));
    _resetScanFundingArbCaches();
    const after = await withNames(DAY, scan);

    // Today the text decides: the coin stands in parts, or a leg is missing.
    expect(before.some((o) => Object.keys(o.rates).length === FUNDING.length)).toBe(false);
    for (const [name, asset] of [['PEPE', 'BINANCE:1000PEPEUSDT'], ['GOLD', 'BINANCE:XAUUSDT'], ['QNT', 'BINANCE:QNTUSDT']]) {
      const rows = after.filter((o) => o.coin === name);
      expect(rows.map((o) => o.rates), name).toEqual([legsOf(contractsOf(asset, FUNDING))]);
    }
  });

  it('two assets under one text never join', async () => {
    const after = await withNames(DAY, scan);
    const coin = contractsOf('BINANCE:1000CATUSDT', FUNDING).filter(readable);
    const stock = contractsOf('BINANCE:CATUSDT', FUNDING).filter(readable);
    // Under the text CAT, one exchange's feed means the coin and another's the maker of diggers.
    expect(new Set([...coin, ...stock].filter((r) => r.call === 'CAT').map((r) => r.asset)).size).toBe(2);
    expect(after.filter((o) => o.coin === 'CAT').map((o) => o.rates)).toEqual([legsOf(coin)]);
    expect(after.filter((o) => o.coin === 'CATSTOCK').map((o) => o.rates)).toEqual([legsOf(stock)]);
  });

  it('holds for every asset of the day: its legs are its own, no contract without a name is in, and none is missing', async () => {
    const after = await withNames(DAY, scan);
    const assets = new Map<string, StoredName[]>();
    for (const r of DAY) if (r.name !== null && FUNDING.includes(r.exchange as ExchangeId) && readable(r)) assets.set(r.asset, [...(assets.get(r.asset) ?? []), r]);
    const expected = [...assets.values()].filter((rows) => rows.length > 1 && new Set(rows.map(rateOf)).size > 1);
    const spelled = (coin: string, rates: Record<string, number>): string => `${coin} ${JSON.stringify(Object.entries(rates).sort())}`;
    expect(after.map((o) => spelled(o.coin, o.rates)).sort()).toEqual(expected.map((rows) => spelled(rows[0].assetName!, legsOf(rows))).sort());
    expect(after.length).toBeGreaterThan(500);
  });

  it("asks for a leg's liquidity by its own key and for the history by Hyperliquid's", async () => {
    // On this one exchange the contract is too thin.
    const universe = await import('../../src/lib/exchange-universe.js');
    const all = universe.fetchVenueUniverse;
    vi.spyOn(universe, 'fetchVenueUniverse').mockImplementation(async (exchange) => (await all(exchange))
      .map((a) => (exchange === 'BINANCE' && a.coin === '1000PEPE' ? { ...a, notionalOI_usd: 1000, volume24h_usd: 1000 } : a)));
    const pepe = (await withNames(DAY, scan)).filter((o) => o.coin === 'PEPE');
    expect(pepe).toHaveLength(1);
    expect(Object.keys(pepe[0].rates)).not.toContain('BinPerp');
    expect(Object.keys(pepe[0].rates)).toContain('HlPerp');
    expect(world.asked).toContain('HL|KPEPE');
    expect(world.asked.filter((a) => a === 'HL|PEPE' || a === 'HL|1000PEPE')).toEqual([]);
    expect(pepe[0].conviction.sample_hours).toBe(24);
    // The coin has no contract on Hyperliquid, where its name is the key of a stock.
    expect(world.contracts.get('HL|QNT')!.symbol).toBe('xyz:QNT');
    const history = (await scan()).filter((o) => o.coin === 'QNT').map((o) => o.conviction.sample_hours);
    expect(history).toEqual([0]);
  });

  it("orders by the score each leg has under its exchange's own key, and tells two assets of one name apart", async () => {
    vi.stubEnv('CARRY_RANKER_SOURCE', 'postgres');
    vi.stubEnv('CARRY_RANKER_ENABLED', 'true');
    vi.stubEnv('CARRY_RANKER_VENUES', 'BINANCE,GATE');
    const scored = (...keys: string[]) =>
      _setCarryScoresForTest({ byVenueSymbol: new Map(keys.map((key) => [key, 1])), artifactVersion: 't', scoredCount: keys.length });
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    for (const [key, name] of [['1000PEPE', 'PEPE'], ['XAU', 'GOLD']]) {
      scored(carryKey('BINANCE', key));
      expect((await withNames(DAY, scan))[0].coin, key).toBe(name);
    }
    // Two assets with one name: whichever has the score comes first, and the log counts them as two.
    const twins = ['BINANCE:TWINUSDT', 'GATE:TWIN_USDT'].flatMap((asset, i) => (i === 0 ? ['BINANCE', 'BYBIT'] : ['GATE', 'OKX'])
      .map((exchange) => row(exchange as ExchangeId, { GATE: 'TWIN_USDT', OKX: 'TWIN-USDT-SWAP' }[exchange] ?? 'TWINUSDT', 'TWIN', 'TWIN', { asset })));
    list(twins);
    for (const exchange of ['BINANCE', 'GATE']) {
      _resetScanFundingArbCaches();
      scored(carryKey(exchange, 'TWIN'));
      log.mockClear();
      const both = await withNames(twins, scan);
      expect(both.map((o) => o.coin)).toEqual(['TWIN', 'TWIN']);
      expect(Object.keys(both[0].rates), exchange).toContain(world.venueString[exchange]);
      expect(log.mock.calls.flat().join()).toMatch(/"n":2,"n_scored":1/);
    }
  });

  it("takes the leg from the asset's own contract where an exchange has two", async () => {
    const asset = 'BINANCE:FOOUSDT';
    const foo = [
      row('BYBIT', '10000FOOUSDT', '10000FOO', '10000FOO', { asset, assetName: 'FOO', unit: 10_000 }), row('BINANCE', 'FOOUSDT', 'FOO', 'FOO', { asset }),
      row('BYBIT', '1000FOOUSDT', '1000FOO', '1000FOO', { asset, assetName: 'FOO', unit: 1000 }),
    ];
    list(foo);
    const [only, ...more] = await withNames(foo, scan);
    expect(more).toEqual([]);
    expect(only.rates).toEqual({ BinPerp: rateOf(foo[1]), BybitPerp: rateOf(foo[2]) });
  });

  it('a feed is asked once, whatever the names say', async () => {
    const snapshot = await withNames(DAY, async () => getMergedFundingSnapshot(new Set(), await coinNames()));
    expect(snapshot.failedVenues.size).toBe(0);
    const pepe = [...snapshot.byCoin.values()].find((rows) => rows.some((r) => (r as { key?: string }).key === '1000PEPE' && r.venue === 'BinPerp'))!;
    expect(pepe.map((r) => r.venue).sort()).toEqual(FUNDING.map((e) => world.venueString[e]).sort());
    expect(world.asked).toEqual([]);
  });
});

// ── AC 3.2 ──

const regime = (exchange: ExchangeId, coin: string): Promise<MarketRegimeResult> => getMarketRegime({ coin, exchange, timeframe: '1h', license: LICENSE });
/** What `getAssetContext` was asked with, per exchange: the candles go to one exchange only. */
const fundingAsked = (exchange: ExchangeId): string[] => world.asked.filter((a) => a.startsWith(`${exchange}|`)).map((a) => a.split('|')[1]);

describe('get_market_regime compares by asset (AC 3.2)', () => {
  it.each<[string, string, ExchangeId, string]>([
    ['WTI oil', 'BINANCE:CLUSDT', 'BINGX', 'CL'],
    ['WTI oil', 'BINANCE:CLUSDT', 'BINANCE', 'CL'],
    ['gold', 'BINANCE:XAUUSDT', 'OKX', 'GOLD'],
    ['Quantinuum', 'BINANCE:QNTXUSDT', 'BITGET', 'QNTX'],
  ])('%s: each exchange is asked by its key (%s from %s)', async (_what, asset, from, typed) => {
    const names = await withNames(DAY, () => coinNames());
    const contract = names.find(from, typed);
    const venues = await fetchTradFiFundingByVenue(contract.key, names.assetOf(from, contract.key)!);
    const its = contractsOf(asset, FIVE);
    expect(Object.fromEntries(venues.map((v) => [v.venue, v.rate]))).toEqual(Object.fromEntries(its.map((r) => [r.exchange, rateOf(r)])));
    expect(Object.fromEntries(venues.map((v) => [v.venue, v.venueSymbol]))).toEqual(Object.fromEntries(its.map((r) => [r.exchange, r.symbol])));
    for (const r of its) expect(fundingAsked(r.exchange as ExchangeId), r.exchange).toEqual([r.key]);
  });

  it('oil and a stock carry the other exchanges’ funding where only the usual name leads to them', async () => {
    _loadVenueRecordsForTest({ BINGX: [['NCCO1OILWTI2USD-USDT', 'NCCO'], ['NCSKTSLA2USD-USDT', 'NCSK']], MEXC: [['TESLA_USDT', 'usstocks']] });
    for (const [asset, exchange, typed] of [['BINANCE:CLUSDT', 'BINGX', 'CL'], ['BINANCE:TSLAUSDT', 'MEXC', 'TSLA'], ['BINANCE:TSLAUSDT', 'BINGX', 'TSLA']] as const) {
      const { coin, metrics } = await withNames(DAY, () => regime(exchange, typed));
      expect(coin).toBe(typed);
      expect(Object.fromEntries(Object.entries(metrics.funding_by_venue ?? {}).map(([venue, v]) => [venue, v.rate])), `${typed} on ${exchange}`)
        .toEqual(Object.fromEntries(contractsOf(asset, FIVE).map((r) => [r.exchange, rateOf(r)])));
    }
  });

  it('a lot of 1,000 passes the price check, and a price that is off still fails it', async () => {
    const asset = 'BINANCE:OILUSDT';
    const oil = [
      row('BINANCE', 'OILUSDT', 'OIL', 'OIL', { asset, assetName: 'OIL' }),
      row('BYBIT', '1000OILUSDT', '1000OIL', '1000OIL', { asset, assetName: 'OIL', unit: 1000 }),
      row('OKX', 'BRENTISH-USDT-SWAP', 'BRENTISH', 'OIL', { asset, assetName: 'OIL' }),
    ];
    list(oil);
    const asked = async () => {
      const names = await withNames(oil, () => coinNames());
      return (await fetchTradFiFundingByVenue('OIL', names.assetOf('BINANCE', 'OIL')!)).map((v) => v.venue);
    };
    expect(await asked()).toEqual(['BINANCE', 'BYBIT', 'OKX']);
    _clearTradFiFundingCache();
    world.contracts.get('BYBIT|1000OIL')!.price /= 1000;
    expect(await asked()).toEqual(['BINANCE', 'OKX']);
  });

  it('one asset is fetched once, whichever exchange and name it is asked by', async () => {
    const names = await withNames(DAY, () => coinNames());
    for (const [from, typed] of [['OKX', 'GOLD'], ['HL', 'XAU'], ['BINGX', 'GOLD']] as const) {
      const { key } = names.find(from, typed);
      await fetchTradFiFundingByVenue(key, names.assetOf(from, key)!);
    }
    for (const exchange of FIVE) expect(fundingAsked(exchange), exchange).toHaveLength(1);
  });

  it("finds a coin in Hyperliquid's feed by its key there, and never a stock under the coin's name", async () => {
    const pepe = rowOf('HL', 'kPEPE');
    for (const [exchange, typed] of [['BINANCE', 'PEPE'], ['OKX', 'PEPE'], ['HL', 'PEPE'], ['BYBIT', '1000PEPE']] as const) {
      const result = await withNames(DAY, () => regime(exchange, typed));
      expect(result.metrics.funding_by_venue?.HL?.rate, exchange).toBe(rateOf(pepe));
    }
    // Quant has no contract there; the market HL calls QNT is a stock's.
    const quant = await withNames(DAY, () => regime('OKX', 'QNT'));
    expect(quant.coin).toBe('QNT');
    expect(quant.metrics.funding_by_venue).toBeUndefined();
    expect(quant.metrics.funding_divergence_note).toBe('Insufficient cross-venue data');
    expect((await withNames(null, () => regime('BYBIT', 'QNT'))).metrics.funding_by_venue?.HL?.rate).toBe(rateOf(rowOf('HL', 'xyz:QNT')));
  });

  it('a contract without a name is compared with nothing', async () => {
    const nameless = DAY.find((r) => r.name === null)!;
    const names = await withNames(DAY, () => coinNames());
    expect(names.assetOf(nameless.exchange as ExchangeId, nameless.key)).toBeNull();
    expect(nameless.exchange).toBe('BINGX');
    for (const tag of ['', 'NCSK']) { // as a coin, and as a stock
      _loadVenueRecordsForTest({ BINGX: [[nameless.symbol, tag]] });
      const { metrics } = await withNames(DAY, () => regime('BINGX', nameless.key));
      expect(metrics.funding_by_venue).toBeUndefined();
      expect(metrics.funding_divergence_note).toMatch(/^Insufficient cross-venue data/);
    }
    expect(world.asked.filter((a) => !a.startsWith('BINGX|'))).toEqual([]);
  });

  describe("a coin Hyperliquid has delisted keeps Binance's and Bybit's own rates (AC 3.5)", () => {
    type Rate = [rate: number, hours?: number];
    /** A row as the feed has it: its own rate of a closed market is 0, a copy without a contract is 0 and has no interval. */
    const fedRow = (coin: string, { bin, bybit, hl = [0, 1] }: { bin?: Rate; bybit?: Rate; hl?: Rate }): FundingData => ({
      coin,
      venues: ([['BinPerp', bin], ['HlPerp', hl], ['BybitPerp', bybit]] as const).flatMap(([venue, of]) =>
        (of ? [{ venue, fundingRate: of[0], nextFundingTime: NOW + HOUR, ...(of[1] ? { intervalHours: of[1] } : {}) }] : [])),
    });
    const shown = ([rate, hours = 8]: Rate) => ({ rate, interval_min: hours * 60, rate_8h_equiv: expect.closeTo((rate * 8) / hours, 12) });
    const ON_BINANCE: Rate = [-0.0002684, 4];
    const ON_BYBIT: Rate = [-0.00006308, 1];
    const funding = async (rows: readonly StoredName[] | null, exchange: ExchangeId, typed: string) => {
      const { metrics } = await withNames(rows, () => regime(exchange, typed));
      return { by: metrics.funding_by_venue, note: metrics.funding_divergence_note, sentiment: metrics.cross_venue_funding_sentiment };
    };
    const BOTH = 'HL funding data not available';
    const TOO_FEW = 'Insufficient cross-venue data';

    it('both list it: their rates and intervals, wherever it is asked, and none of Hyperliquid’s', async () => {
      world.delisted = [fedRow('ARK', { bin: ON_BINANCE, bybit: ON_BYBIT })];
      const left = row('HL', 'ARK', 'ARK', 'ARK', { asset: rowOf('BINANCE', 'ARKUSDT').asset, kind: 'coin', leftHour: 2 });
      for (const rows of [DAY, [...DAY, left]]) { // gone before the first run, and since
        for (const exchange of ['BINANCE', 'BYBIT', 'GATE'] as const) {
          world.asked.length = world.feedsAsked.length = 0;
          expect(await funding(rows, exchange, 'ARK'), exchange)
            .toEqual({ by: { BINANCE: shown(ON_BINANCE), BYBIT: shown(ON_BYBIT) }, note: BOTH, sentiment: 'NEUTRAL' });
          expect([world.feedsAsked, world.asked], exchange).toEqual([['HL'], [`${exchange}|ARK`]]);
        }
      }
    });

    it('one of the two lists it: that one alone, whatever the row says for the other', async () => {
      world.delisted = [fedRow('LISTA', { bin: [0.00005, 4], bybit: [0] }), fedRow('APEX', { bin: [0], bybit: [0.00005, 4] })];
      for (const [typed, exchange, holder] of [['LISTA', 'BINANCE', 'BINANCE'], ['LISTA', 'GATE', 'BINANCE'], ['APEX', 'BYBIT', 'BYBIT'], ['APEX', 'BINGX', 'BYBIT']] as const) {
        expect(await funding(DAY, exchange, typed), `${typed} on ${exchange}`).toEqual({ by: { [holder]: shown([0.00005, 4]) }, note: TOO_FEW, sentiment: 'NEUTRAL' });
      }
    });

    it('each rate comes from the row that carries its own exchange’s key', async () => {
      expect([rowOf('BINANCE', 'BEAMXUSDT').key, rowOf('BYBIT', 'BEAMUSDT').key]).toEqual(['BEAMX', 'BEAM']);
      expect(rowOf('BYBIT', 'BEAMUSDT').asset).toBe(rowOf('BINANCE', 'BEAMXUSDT').asset);
      world.delisted = [fedRow('BEAM', { bin: [0.007, 8], bybit: ON_BYBIT }), fedRow('BEAMX', { bin: ON_BINANCE, bybit: [0.009, 8] })];
      for (const exchange of ['BINANCE', 'BYBIT', 'GATE'] as const) {
        expect((await funding(DAY, exchange, 'BEAMX')).by, exchange).toEqual({ BINANCE: shown(ON_BINANCE), BYBIT: shown(ON_BYBIT) });
      }
    });

    it('a row that is another asset’s listed contract gives nothing', async () => {
      const names = await withNames(DAY, () => coinNames());
      for (const coin of ['QNT', 'BB', 'CVX']) {
        const contract = names.find('BINANCE', coin);
        expect(names.assetOf('BINANCE', contract.key)!.on('HL')).toBeNull();
        expect(names.assetOf('HL', contract.key)!.name).not.toBe(coin);
        for (const exchange of ['BINANCE', 'BYBIT', 'GATE'] as const) {
          expect(await funding(DAY, exchange, coin), `${coin} on ${exchange}`).toEqual({ by: undefined, note: TOO_FEW, sentiment: 'NEUTRAL' });
        }
      }
    });

    it('a coin Hyperliquid lists has its own row there or none', async () => {
      const pepe = rowOf('HL', 'kPEPE');
      const its = rateOf(pepe);
      world.delisted = [fedRow('1000PEPE', { bin: ON_BINANCE, bybit: ON_BYBIT })];
      expect((await funding(DAY, 'BINANCE', 'PEPE')).by).toEqual({ HL: shown([its, 8]), BINANCE: shown([its / 2, 8]), BYBIT: shown([its / 2, 8]) });
      world.feeds.set('HL', world.feeds.get('HL')!.filter((c) => c.symbol !== pepe.symbol));
      expect(await funding(DAY, 'BINANCE', 'PEPE')).toEqual({ by: undefined, note: TOO_FEW, sentiment: 'NEUTRAL' });
    });

    it('a contract without a name has none, though the feed has a row under its text', async () => {
      const nameless = DAY.find((r) => r.name === null)!;
      _loadVenueRecordsForTest({ [nameless.exchange]: [[nameless.symbol, '']] });
      world.delisted = [fedRow(nameless.key, { bin: ON_BINANCE, bybit: ON_BYBIT })];
      expect(await funding(DAY, nameless.exchange as ExchangeId, nameless.key)).toEqual({ by: undefined, note: TOO_FEW, sentiment: 'NEUTRAL' });
    });

    it('switched off, the row of the text is shown as it stands, its 0 included', async () => {
      world.delisted = [fedRow('ARK', { bin: ON_BINANCE, bybit: ON_BYBIT })];
      const { by, note } = await funding(null, 'GATE', 'ARK');
      expect(by).toEqual({ HL: shown([0, 1]), BINANCE: shown(ON_BINANCE), BYBIT: shown(ON_BYBIT) });
      expect(note).toMatch(/^HL funding 0\.7 bps\/hr above Binance\/Bybit avg/);
    });
  });
});

// ── AC 3.3 ──

describe('pre_trade_check compares one asset (AC 3.3)', () => {
  interface Read { snapshots: string[]; tiers: string[]; classes: string[] }
  let read: Read;
  const deps = (): PreTradeCheckDeps => ({
    ...DEFAULT_PRE_TRADE_CHECK_DEPS,
    retiredVenues: async () => new Set(),
    sampledRegimeVenues: async () => ['BINANCE', 'BYBIT', 'OKX', 'BITGET'],
    latestServableGeneration: async (exchange, timeframe) => ({
      exchange, timeframe, bar_close_ms: NOW - HOUR / 2, disposition: 'COMPLETE', universe_n: 1, written_n: 1, too_new_n: 0, window_stale_n: 0, coverage: 1,
      tick_at: NOW - HOUR / 2, finished_at: NOW - HOUR / 2,
    }) as never,
    readGenerationRow: async (exchange, _timeframe, bar, coin) => {
      read.snapshots.push(`${exchange}|${coin}`);
      return world.contracts.has(`${exchange}|${coin}`)
        ? { exchange, timeframe: '4h', bar_close_ms: bar, coin, regime: 'RANGING', confidence: hash(world.contracts.get(`${exchange}|${coin}`)!.symbol) % 100, volatility_ratio: 0.01 } as never
        : null;
    },
    resolveAssetClass: async (coin, exchange) => { read.classes.push(`${exchange}|${coin}`); return 'CRYPTO' as never; },
    venueStatus: async () => 'promoted' as never,
    marginTierAt: async (exchange, coin) => { read.tiers.push(`${exchange}|${coin}`); return { rate: 0.004, basis: 'public_tier_table' } as never; },
    ruleProfile: async () => null,
  });
  let calls = 0;
  const check = async (coin: string, exchanges?: string[]) =>
    runPreTradeCheck({ coin, side: 'long', sizeUsd: 1000, holdHours: 8, timeframe: '4h', leverage: 3, ...(exchanges ? { exchanges } : {}) },
      { tier: 'free', key: `av_names_${++calls}`, outcome: 'RESOLVED' } as LicenseInfo, deps());
  const served = async (coin: string, exchanges?: string[]): Promise<PreTradeCheckResponse> => {
    const outcome = await check(coin, exchanges);
    if (outcome.kind !== 'ok') throw new Error(JSON.stringify(outcome.payload));
    return outcome.response;
  };
  beforeEach(() => { read = { snapshots: [], tiers: [], classes: [] }; });

  it.each<[string, string, string]>([
    ['PEPE', 'PEPE', 'BINANCE:1000PEPEUSDT'], ['1000PEPE', 'PEPE', 'BINANCE:1000PEPEUSDT'], ['GOLD', 'GOLD', 'BINANCE:XAUUSDT'], ['XAU', 'GOLD', 'BINANCE:XAUUSDT'],
    ['QNT', 'QNT', 'BINANCE:QNTUSDT'], ['QNTX', 'QNTX', 'BINANCE:QNTXUSDT'], ['CATSTOCK', 'CATSTOCK', 'BINANCE:CATUSDT'],
  ])('%s: every look-up goes by the key of its exchange, the answer says %s', async (typed, name, asset) => {
    const answer = await withNames(DAY, () => served(typed));
    const its = new Map(contractsOf(asset, FUNDING).filter(reached).map((r) => [r.exchange, r]));
    expect(answer.coin).toBe(name);
    expect(answer.venues.length).toBeGreaterThan(3);
    for (const v of answer.venues) {
      const contract = its.get(v.exchange);
      expect([v.exchange, v.listed], v.exchange).toEqual([v.exchange, contract !== undefined]);
      const feed = contract && readable(contract) ? rateOf(contract) : null;
      expect([v.exchange, v.funding_rate]).toEqual([v.exchange, feed]);
    }
    const keys = new Set([...its.values()].map((r) => `${r.exchange}|${r.key}`));
    for (const asked of [...read.snapshots, ...read.tiers, ...read.classes]) expect(keys).toContain(asked);
    expect(read.tiers.length).toBeGreaterThan(1);
    expect(read.classes).toHaveLength(1);
    expect(answer.regime?.confidence).toBe(hash(its.get(answer.regime!.source_exchange)!.symbol) % 100);
  });

  it("leaves out an exchange's contract without a name, though its text is the asset's name", async () => {
    const asset = 'BINANCE:FOOUSDT';
    const foo = [
      row('BINANCE', 'FOOUSDT', 'FOO', 'FOO', { asset, assetName: 'FOO' }), row('OKX', 'FOO-USDT-SWAP', 'FOO', 'FOO', { asset, assetName: 'FOO' }),
      row('BYBIT', 'FOOUSDT', 'FOO', null, { assetName: null }),
    ];
    list([...foo, row('BITGET', 'FOOUSDT', 'FOO', 'FOO')]); // on BITGET within the hour: no run has seen it yet
    const answer = await withNames(foo, () => served('FOO', ['BINANCE', 'OKX', 'BYBIT', 'BITGET']));
    expect(Object.fromEntries(answer.venues.map((v) => [v.exchange, v.listed]))).toEqual({ BINANCE: true, OKX: true, BYBIT: false, BITGET: false });
  });

  it('asks text that no contract goes by everywhere as it was typed', async () => {
    list([...DAY, row('BINANCE', 'NEWSUSDT', 'NEWS', 'NEWS'), row('OKX', 'NEWS-USDT-SWAP', 'NEWS', 'NEWS')]); // both listed it within the hour
    const [before, after] = [await withNames(null, () => served('NEWS')), await withNames(DAY, () => served('NEWS'))];
    expect(after.venues).toEqual(before.venues);
    expect(after.venues.filter((v) => v.listed).map((v) => v.exchange).sort()).toEqual(['BINANCE', 'OKX']);
  });

  it('a coin nobody lists is refused with the text it was asked by', async () => {
    for (const rows of [null, DAY]) {
      const outcome = await withNames(rows, () => check('NOSUCHCOIN'));
      expect(outcome).toMatchObject({ kind: 'refused', status: 404, payload: { code: 'coin_not_listed', coin: 'NOSUCHCOIN' } });
    }
    // One that others list is refused by its usual name.
    const oil = [row('BINGX', 'NCCO1OIL-USDT', 'NCCO1OIL', 'OIL')];
    const refused = await withNames(oil, () => check('NCCO1OIL', ['BINANCE']));
    expect(refused).toMatchObject({ kind: 'refused', payload: { code: 'coin_not_listed', coin: 'OIL', message: expect.stringMatching(/^OIL is not listed/) } });
  });

  it("a stored check's hash recomputes equal", async () => {
    vi.stubEnv('ALGOVAULT_IP_HASH_KEY', 'ab'.repeat(32));
    for (const typed of ['1000PEPE', 'XAU', 'QNTX']) {
      const response = await withNames(DAY, () => served(typed));
      const stored = toPreTradeCheckLogRow({ response, facts: { refMidPx: 1 }, channel: 'http', licenseKey: 'av_x', payerWallet: null } as never);
      expect(stored.coin).toBe(response.coin);
      expect(response.ledger?.leaf).toMatch(/^0x[0-9a-f]{64}$/);
      expect(verdictLeaf(verdictRecordFromRow(stored as unknown as CheckRowLedgerSource))).toBe(response.ledger!.leaf);
    }
  });

  describe('the labeler', () => {
    const SINCE = Date.parse('2026-12-20T00:00:00Z') / 1000;
    const [BEFORE, AFTER] = [SINCE * 1000 - HOUR, SINCE * 1000 + HOUR];
    /** Labels one stored check and returns the price its candles started at, or why there is none. */
    async function labeled(coin: string, venue: ExchangeId, checkedAt: number): Promise<{ price: number | null; asked: string[]; counts: Record<string, number> }> {
      let price: number | null = null;
      const asked: string[] = [];
      const query = async (sql: string, params?: unknown[]): Promise<unknown[]> => {
        if (sql === WORKLIST_SQL) {
          return [{ id: '1', checked_at: new Date(checkedAt), coin, side: 'long', hold_hours: 1, leverage: null, stop_pct: null, target_pct: null, decision_venue: venue, liq_distance_pct: null }];
        }
        if (sql === INSERT_OUTCOME_SQL) { price = Number(params![4]); return [{ check_id: '1' }]; }
        return [];
      };
      const result = await runLabeler({
        query: query as never,
        candles: async (exchange, text, _tf, from, to, step) => {
          asked.push(`${exchange}|${text}`);
          const contract = world.contracts.get(`${exchange}|${text}`);
          if (!contract) throw new Error('no such contract');
          return Array.from({ length: (to - from) / step + 1 }, (_, i) => ({ time: from + i * step, open: contract.price, high: contract.price, low: contract.price, close: contract.price, volume: 1 }));
        },
        stepMs: () => 60_000,
        stop: () => false,
        keyOf: (exchange, text, at) => contractKey(exchange, text, at, SINCE),
      }, { nowMs: checkedAt + 4 * HOUR, maxChecks: 10, deadlineMs: NOW + HOUR, clock: () => NOW });
      return { price, asked, counts: { ...result.counts } };
    }

    it.each<[string, ExchangeId, string]>([
      ['QNT', 'OKX', 'QUANT-USDT-SWAP'], ['QNTX', 'OKX', 'QNT-USDT-SWAP'], ['QNTX', 'BITGET', 'QNTSTOCKUSDT'], ['PEPE', 'BINANCE', '1000PEPEUSDT'], ['GOLD', 'BYBIT', 'XAUUSDT'],
      ['CATSTOCK', 'BITGET', 'CATUSDT'], ['CAT', 'BITGET', '1000CATUSDT'],
    ])("reads %s on %s from %s for a check that holds the usual name", async (coin, venue, symbol) => {
      const { key } = rowOf(venue, symbol);
      expect(await withNames(DAY, () => labeled(coin, venue, AFTER))).toMatchObject({ price: asListed(rowOf(venue, symbol)).price, asked: [`${venue}|${key}`] });
    });

    it('reads a check from before the switch by the text it was asked by, which was the key', async () => {
      for (const [venue, symbol] of [['OKX', 'QNT-USDT-SWAP'], ['BINANCE', 'QNTUSDT'], ['BYBIT', '1000PEPEUSDT'], ['BITGET', 'CATUSDT']] as const) {
        const { key } = rowOf(venue, symbol);
        for (const rows of [DAY, null]) {
          expect(await withNames(rows, () => labeled(key, venue, BEFORE))).toMatchObject({ price: asListed(rowOf(venue, symbol)).price, asked: [`${venue}|${key}`] });
        }
      }
    });

    it('puts a check with a usual name off while there are no names to read, instead of reading another contract', async () => {
      const { price, asked, counts } = await withNames(null, () => labeled('QNT', 'OKX', AFTER));
      expect([price, asked, counts.deferred_fetch]).toEqual([null, [], 1]);
    });
  });
});

// ── AC 3.4 ──

describe('the stock refusal goes by asset (AC 3.4)', () => {
  const refusal = (coin: string, exchange: ExchangeId, names: CoinNames): TradFiSymbolUnsupportedOnVenueError | null => {
    try {
      assertListed(names.find(exchange, coin).key, exchange, names);
      return null;
    } catch (err) {
      return err as TradFiSymbolUnsupportedOnVenueError;
    }
  };
  /** The public exchanges that trade the asset, in the public order. */
  const tradedOn = (asset: string): string[] =>
    PROMOTED_VENUE_IDS.filter((exchange) => contractsOf(asset, PROMOTED_VENUE_IDS).filter(reached).some((r) => r.exchange === exchange));
  let day: CoinNames;
  beforeEach(async () => {
    world.listRead = () => true;
    day = await withNames(DAY, () => coinNames());
  });

  it('lists every exchange that trades the asset, whatever it calls it', async () => {
    const [asset, name] = ['OKX:US100-USDT-SWAP', 'NAS100'];
    const traded = tradedOn(asset);
    const calledIt = new Set(contractsOf(asset, traded).map((r) => r.key));
    expect(calledIt.size).toBeGreaterThan(4);
    const without = PROMOTED_VENUE_IDS.filter((exchange) => !traded.includes(exchange));
    expect(without.length).toBeGreaterThan(3);
    for (const exchange of without) {
      // By its usual name, or by the text one exchange has for it.
      for (const typed of [name, 'US100', 'NDX100']) {
        const err = refusal(typed, exchange, day);
        expect(err?.message, `${exchange} ${typed}`).toBe(`${name} is not listed on ${exchange} as of 2026-12-23. Supported venues for ${name}: ${traded.join(', ')}.`);
        expect(err?.suggestedVenues).toEqual(traded);
      }
    }
  });

  it('reaches the caller of a tool', async () => {
    const exchange = PROMOTED_VENUE_IDS.find((e) => !tradedOn('BINANCE:CATUSDT').includes(e) && e !== 'BINANCE')!;
    const err = await withNames(DAY, () => regime(exchange, 'CATSTOCK').then(() => null, (e: TradFiSymbolUnsupportedOnVenueError) => e));
    expect([err?.code, err?.coin, err?.suggestedVenues]).toEqual(['TRADFI_SYMBOL_UNSUPPORTED_ON_VENUE', 'CATSTOCK', tradedOn('BINANCE:CATUSDT')]);
  });

  it('never refuses a coin, a contract the exchange has, or one its own list still shows', async () => {
    const coins = DAY.filter((r) => r.kind === 'coin' && r.assetName !== null);
    const missing = coins.filter((r) => r.exchange === 'BINANCE' && !DAY.some((o) => o.asset === r.asset && o.exchange === 'HL')).slice(0, 50);
    expect(missing).toHaveLength(50);
    for (const r of missing) expect(refusal(r.assetName!, 'HL', day), r.assetName!).toBeNull();
    for (const [exchange, typed] of [['BINGX', 'TSLA'], ['MEXC', 'TSLA'], ['OKX', 'NAS100'], ['OKX', 'GOLD']] as const) {
      expect(refusal(typed, exchange, day), `${exchange} ${typed}`).toBeNull();
    }
    // Listed since the last run: no name yet, but the exchange's own list has it.
    const anHourAgo = await withNames(DAY.filter((r) => !(r.exchange === 'BYBIT' && r.key === 'TSLA')), () => coinNames());
    expect(refusal('TSLA', 'BYBIT', anHourAgo)).toBeNull();
    // Without that list there is no proof, and the call goes through.
    world.listRead = (exchange) => exchange !== 'HL';
    expect(refusal('CATSTOCK', 'HL', day)).toBeNull();
  });

  it('names no exchange without a contract, also while the other lists are unread', () => {
    world.listRead = (exchange) => exchange === 'HL';
    expect(refusal('CATSTOCK', 'HL', day)?.suggestedVenues).toEqual(tradedOn('BINANCE:CATUSDT'));
  });
});
