/**
 * coin-name-assets.test.ts — the public record with one row per asset (OPS-COIN-NAMES-PROOF-W1 CH2).
 *
 * Calls recorded under several names join when they were about one asset. Only rows of the asset list join: every total, and
 * the tier a call counts at, stays as recorded. The numbers are the public record of 2026-12-23, `/api/performance-public`:
 * 1,860,847 calls under 3,039 recorded names. A count of the same record without our code finds the same 2,051 assets.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => {
  delete process.env.DATABASE_URL;
  process.env.PERFORMANCE_DB_PATH = ':memory:';
  return { lastRunAt: vi.fn<() => Promise<number | null>>(), loadNames: vi.fn<() => Promise<unknown[]>>() };
});
vi.mock('../../src/lib/coin-name-store.js', () => store);
/** The recorded count was made before the list was checked against prices: with the 26 names that didn't pass, and
 *  `BIANRENSHENG` where production says `BNLIFE`. The day's lists lack 61 stocks that production has a row of. */
vi.mock('../../src/lib/old-coin-names.js', async (original) => {
  const real = await original<typeof import('../../src/lib/old-coin-names.js')>();
  const dropped = ['ADM', 'AFRM', 'APO', 'BNTX', 'CHYM', 'DOCU', 'DTE', 'ENPH', 'EXPE', 'FIG', 'FTAI', 'GPN', 'GRAB', 'HAL', 'HBM',
    'HUBS', 'IBIDEN', 'MTZ', 'MXL', 'QXO', 'RCL', 'RRC', 'SCCO', 'TECK', 'UMC', 'WPM'];
  const names = new Map([...real.OLD_COIN_NAMES, ...dropped.map((name) => [`MEXC ${name}STOCK`, name] as const), ['HTX 币安人生', 'BIANRENSHENG']]);
  const stocks = {
    XT: 'ABBV ADI ADVANTEST AEHR AMGN AMKR ASX BA BKNG BMNR CGNX COP CRDO ETN EWZS FISV FTNT GE GGLL GLW HLT HPE INFQ ISRG IWM ' +
      'JIO JNJ KORU LMT LUNR MEDIATEK MELI MPWR MSTU NU OKTA OUST PBR PEP PG RDW SHEIN SMIC SOXX SSPC TLT TSEM TWLO UMC USDEX ' +
      'USO VOO VRT XIAOMI XLV XP',
    BYBIT: 'DANGOTE MOONSHOT OPENAI OURA POLYMARKET',
  };
  const kinds = Object.entries(stocks).flatMap(([exchange, texts]) => texts.split(' ').map((text) => [`${exchange} ${text}`, 'stock'] as const));
  return { OLD_COIN_NAMES: names, OLD_KINDS: new Map([...real.OLD_KINDS, ...kinds]) };
});

import { _clearAssetClassCache, _loadVenueRecordsForTest, buildAssetClassSnapshot, venueNativeName, venueRecord } from '../../src/lib/asset-class-detection.js';
import { getAssetCount } from '../../src/lib/capabilities.js';
import { _useCoinNamesForTest, coinNames } from '../../src/lib/coin-name-edge.js';
import type { CoinNames } from '../../src/lib/coin-name-edge.js';
import type { StoredName } from '../../src/lib/coin-name-store.js';
import { nameContracts } from '../../src/lib/coin-names.js';
import type { ContractFacts } from '../../src/lib/coin-names.js';
import { OLD_KINDS } from '../../src/lib/old-coin-names.js';
import type { FieldVenue } from '../../src/lib/market-sessions-constants.js';
import {
  _clearPerformanceStatsCache, _computeStatsOracle, aggregateRowsInJs, canonicalizeForCompare, dbRun, getPerformanceStatsAsync, recordSignal, rollupStats,
} from '../../src/lib/performance-db.js';
import type { StatGroupRow } from '../../src/lib/performance-db.js';
import { formatPublicPerformance } from '../../src/lib/public-performance-formatter.js';
import { initVenuesTable } from '../../src/lib/venue-store.js';
import { evaluateTotality } from '../../src/scripts/asset-class-totality.js';
import type { ExchangeId, PerformanceStats, SignalRecord } from '../../src/types.js';
import { productionShapedGroups } from '../fixtures/perf-stats-groups.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const json = <T>(file: string): T => JSON.parse(readFileSync(path.join(ROOT, file), 'utf8')) as T;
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
  return nameContracts({ hour: packed.hour, contracts, closes }).rows
    .map((r) => ({ ...r, base: r.key, display: [], assetClass: null, namedHour: packed.hour, leftHour: null }));
}

/** A row under the symbol its exchange's adapter asks for. */
const row = (exchange: ExchangeId, key: string, name: string, assetName = name): StoredName => {
  const symbol = venueNativeName(exchange, key) ?? key;
  return {
    exchange, symbol, key, call: key, name, asset: assetName, assetName, unit: 1, kind: 'coin', linked: false,
    misses: 0, listed: [], former: [], base: key, display: [], assetClass: null, namedHour: 1, leftHour: null,
  };
};
const view = async (...rows: StoredName[]): Promise<CoinNames> => {
  _useCoinNamesForTest(rows);
  return coinNames();
};

/** One group of calls, as the database counts them: `won` of the `scored` were right, the newest was made `at`. */
const calls = (exchange: string, coin: string, cnt: number, more: { signal?: 'BUY' | 'HOLD'; scored?: number; won?: number; at?: number } = {}): StatGroupRow => {
  const { signal = 'BUY', scored = signal === 'HOLD' ? 0 : cnt, won = 0, at = 1 } = more;
  return { exchange, coin, timeframe: '1h', signal, cnt, pfe_eval: scored, pfe_win: won, evaluated_n: scored, max_ca: 1_780_000_000 + at, max_id: at };
};
const statsOf = (groups: StatGroupRow[], names: CoinNames | null): PerformanceStats =>
  rollupStats(groups, { min_created_at: 1_780_000_000, max_created_at: 1_780_086_400, total: groups.length }, null, [], null, names);

/** Production on 2026-12-25: two exchanges list CME Group, and both once listed a coin CME. */
const CME_LISTED = [['MEXC', 'CMESTOCK'], ['BINGX', 'NCSKCME2USD']].map(([exchange, key]) => ({ ...row(exchange as ExchangeId, key, 'CME'), kind: 'stock' }));
const CME_CALLS = [calls('MEXC', 'CMESTOCK', 113), calls('BINGX', 'NCSKCME2USD', 15), calls('MEXC', 'CME', 13), calls('BINGX', 'CME', 16)];

const CENSUS = json<{ venues: Partial<Record<FieldVenue, Array<[string, string]>>> }>('tests/fixtures/asset-class-census.json').venues;
const CODE = /^NC(CO|SK|SI|FX)/;
const add = (rows: Record<string, { count: number }>): number => Object.values(rows).reduce((sum, { count }) => sum + count, 0);

let DAY: StoredName[];
/** The recorded calls per exchange and name; the tests give each group its win rate back as nearly as whole calls allow. */
let RECORD: StatGroupRow[];
beforeAll(() => {
  DAY = recordedNames();
  type Row = { count: number; pfeWinRate: number | null };
  const record = fixture<{ byAsset: Record<string, Row>; byExchange: Record<string, { byAsset: Record<string, Row> }> }>('performance-public');
  const group = (exchange: string, coin: string, count: number, { pfeWinRate }: Row, at: number) =>
    calls(exchange, coin, count, { won: Math.round(count * (pfeWinRate ?? 0)), at });
  RECORD = Object.entries(record.byExchange)
    .flatMap(([exchange, { byAsset }]) => Object.entries(byAsset).map(([coin, r], i) => group(exchange, coin, r.count, r, 9_000 - i)));
  const seen = new Map<string, number>();
  for (const { coin, cnt } of RECORD) seen.set(coin, (seen.get(coin) ?? 0) + cnt);
  // Calls on an exchange the answer doesn't list: BitMart or EdgeX. The job names no contract of theirs, the old kinds say whose stock it was.
  for (const [coin, r] of Object.entries(record.byAsset)) {
    const rest = r.count - (seen.get(coin) ?? 0);
    const kind = OLD_KINDS.get(`BITMART ${coin}`) ?? 'coin';
    if (rest > 0) RECORD.push(group(kind === 'coin' ? 'EDGEX' : 'BITMART', coin, rest, r, 0));
  }
});
beforeEach(() => {
  vi.stubEnv('COIN_NAMES', 'on');
  _loadVenueRecordsForTest(CENSUS);
});
afterEach(() => {
  _useCoinNamesForTest(null);
  _clearAssetClassCache();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the public record of the recorded day', () => {
  it('is 2,051 assets instead of 3,039 recorded names, with every call and without a code (AC 2.1)', async () => {
    const { byAsset, joined } = statsOf(RECORD, await view(...DAY));
    expect([Object.keys(byAsset).length, add(byAsset)]).toEqual([3_039, 1_860_847]);
    expect([Object.keys(joined!.byAsset).length, add(joined!.byAsset)]).toEqual([2_051, 1_860_847]);
    const shown = [joined!.byAsset, ...Object.values(joined!.byExchange)].flatMap((rows) => Object.keys(rows));
    expect([...shown, ...Object.values(joined!.byTier).flat()].filter((name) => CODE.test(name))).toEqual([]);

    const { PEPE, TSLA, CAT, CATSTOCK } = joined!.byAsset;
    expect(PEPE).toMatchObject({ count: 16_989, coins: ['PEPE', '1000PEPE'] });
    expect(TSLA.count).toBe(5_672);
    // `CAT` was recorded for the coin and for Caterpillar.
    expect(CAT).toMatchObject({ count: 265, tier: 4, coins: ['10000CAT', 'CAT', '1000CAT'] });
    expect(CATSTOCK).toMatchObject({ count: 678, tier: 3, coins: ['CAT', 'CATSTOCK', 'NCSKCAT2USD'] });
  });

  it('is byte for byte the answer from before a text could be unknown (OPS-COIN-NAMES-W7)', async () => {
    const answer = JSON.stringify(statsOf(RECORD, await view(...DAY)));
    expect(createHash('sha256').update(answer).digest('hex')).toBe('533d3c86dadb9ed261824333c82115058138b3099661fc25265f4d3ee85c914a');
  });
});

describe('a row of the asset list', () => {
  it('counts the calls of all its names, and the wins among them: no mean of rates (AC 2.4)', async () => {
    const names = await view(row('BINANCE', '1000PEPE', '1000PEPE', 'PEPE'), row('OKX', 'PEPE', 'PEPE'));
    const { joined } = statsOf([
      calls('BINANCE', '1000PEPE', 2, { scored: 1, won: 1 }), calls('OKX', 'PEPE', 4, { scored: 3, won: 1 }), calls('OKX', 'PEPE', 1, { signal: 'HOLD' }),
    ], names);
    expect(joined!.byAsset).toEqual({ PEPE: { count: 7, tier: 4, pfeWinRate: 2 / 4, coins: ['PEPE', '1000PEPE'] } });
    expect(joined!.byExchange).toEqual({
      BINANCE: { PEPE: { count: 2, tier: 4, pfeWinRate: 1, coins: ['1000PEPE'] } },
      OKX: { PEPE: { count: 5, tier: 4, pfeWinRate: 1 / 3 } },
    });
  });

  it('gives the recorded names, most calls first, a draw by text, and none when there is only its own', async () => {
    const names = await view(...['XB', 'XA', 'XC', 'X'].map((key) => row('OKX', key, key, 'X')), row('OKX', 'BTC', 'BTC'), row('OKX', 'NCSKY2USD', 'Y'));
    const { joined } = statsOf([
      ...['XB', 'XA', 'X'].map((coin) => calls('OKX', coin, 2)), calls('OKX', 'XC', 1), calls('OKX', 'XC', 2, { signal: 'HOLD' }),
      calls('OKX', 'BTC', 1), calls('OKX', 'NCSKY2USD', 1),
    ], names);
    expect(Object.fromEntries(Object.entries(joined!.byAsset).map(([name, { coins }]) => [name, coins])))
      .toEqual({ X: ['XC', 'X', 'XA', 'XB'], BTC: undefined, Y: ['NCSKY2USD'] });
    expect(joined!.byAsset.BTC).not.toHaveProperty('coins');
  });

  it('is one asset, so a name recorded for two is in both rows', async () => {
    const names = await view(row('BITGET', 'CAT', 'CATSTOCK'), row('KUCOIN', 'CAT', 'CAT'));
    const { byAsset, joined } = statsOf([calls('BITGET', 'CAT', 3), calls('KUCOIN', 'CAT', 1)], names);
    expect(add(byAsset)).toBe(4);
    expect(joined!.byAsset).toMatchObject({ CATSTOCK: { count: 3, coins: ['CAT'] }, CAT: { count: 1 } });
  });

  it('never holds a coin that is gone together with the stock that is called so today', async () => {
    const { joined } = statsOf(CME_CALLS, await view(...CME_LISTED));
    const [CME, CMECOIN] = [{ tier: 3, pfeWinRate: 0 }, { tier: 4, pfeWinRate: 0, coins: ['CME'] }];
    expect(joined!.byAsset).toEqual({ CME: { ...CME, count: 128, coins: ['CMESTOCK', 'NCSKCME2USD'] }, CMECOIN: { ...CMECOIN, count: 29 } });
    expect(joined!.byExchange).toEqual({
      MEXC: { CME: { ...CME, count: 113, coins: ['CMESTOCK'] }, CMECOIN: { ...CMECOIN, count: 13 } },
      BINGX: { CME: { ...CME, count: 15, coins: ['NCSKCME2USD'] }, CMECOIN: { ...CMECOIN, count: 16 } },
    });
    expect(joined!.byTier).toEqual({ tier1: [], tier2: [], tier3: ['CME'], tier4: ['CMECOIN'] });
  });

  it('has the tier that most of its calls count at, and at a draw the lower one', async () => {
    // Apple is a stock on OKX. Nobody lists FOO, so it counts as a small coin.
    const names = await view(row('OKX', 'AAPL', 'AAPL'), row('OKX', 'FOO', 'FOO', 'AAPL'), row('XT', 'FOO', 'FOO', 'AAPL'));
    const tiers = (...foo: StatGroupRow[]) => {
      const { joined } = statsOf([calls('OKX', 'AAPL', 3), ...foo], names);
      return [joined!.byAsset.AAPL.tier, joined!.byExchange.OKX.AAPL.tier];
    };
    expect(tiers(calls('XT', 'FOO', 3))).toEqual([3, 3]);
    expect(tiers(calls('XT', 'FOO', 4))).toEqual([4, 3]);
    expect(tiers(calls('OKX', 'FOO', 3))).toEqual([3, 3]);
    expect(tiers(calls('OKX', 'FOO', 4))).toEqual([4, 4]);
    // BB is a stock on OKX and a coin on Binance.
    expect(statsOf([calls('OKX', 'BB', 3), calls('BINANCE', 'BB', 4)], names).joined!.byAsset.BB.tier).toBe(4);
  });

  it('stands where its newest call puts it, and a tier lists each asset once, sorted, that a call counts there for', async () => {
    const names = await view(row('BINANCE', '1000PEPE', '1000PEPE', 'PEPE'), row('OKX', 'PEPE', 'PEPE'), row('OKX', 'AAPL', 'AAPL'), row('OKX', 'FOO', 'FOO', 'AAPL'));
    const { byTier, joined } = statsOf([
      calls('OKX', 'PEPE', 1, { at: 1 }), calls('OKX', 'WIF', 1, { at: 2 }), calls('OKX', 'AAPL', 1, { at: 3 }), calls('OKX', 'FOO', 1, { at: 4 }),
      calls('BINANCE', '1000PEPE', 1, { at: 5 }), calls('OKX', 'WAIT', 1, { signal: 'HOLD', at: 6 }),
    ], names);
    expect(Object.keys(joined!.byAsset)).toEqual(['WAIT', 'PEPE', 'AAPL', 'WIF']);
    expect(Object.keys(joined!.byExchange.OKX)).toEqual(['WAIT', 'AAPL', 'WIF', 'PEPE']);
    expect(byTier.tier4.assets).toEqual(['1000PEPE', 'FOO', 'PEPE', 'WIF']);
    expect(joined!.byTier).toEqual({ tier1: [], tier2: [], tier3: ['AAPL'], tier4: ['AAPL', 'PEPE', 'WIF'] });
  });
});

describe('nothing else moves', () => {
  /** 2,000 recorded calls of 2026-06-07. */
  const CALLS = json<{ rows: SignalRecord[] }>('audits/perfstats-fixture-2026-06-07.json').rows;
  const both = (rows: SignalRecord[], names: CoinNames | null): [PerformanceStats, PerformanceStats] => {
    const { groups, period } = aggregateRowsInJs(rows);
    return [_computeStatsOracle(rows, null, null, names), rollupStats(groups, period, null, rows.slice(0, 20), null, names)];
  };
  const everywhere = { venues: new Set(CALLS.map((r) => r.exchange!)), revealedShadowTimeframes: new Set(['1m', '3m']), degraded: false };

  it('the two builders agree, with names and without (AC 2.2)', async () => {
    for (const names of [await view(...DAY), null]) {
      const [scanned, rolled] = both(CALLS, names).map(({ recentSignals: _, ...rest }) => canonicalizeForCompare(rest));
      expect(rolled).toEqual(scanned);
    }
    const [{ byAsset, joined }] = both(CALLS, await view(...DAY));
    expect([Object.keys(byAsset).length, Object.keys(joined!.byAsset).length]).toEqual([162, 155]);
  });

  it('a call below the published confidence is in no row', async () => {
    const [low, ...rest] = CALLS;
    const [{ totalCalls, joined }] = both([{ ...low, confidence: 40 }, ...rest], await view(...DAY));
    expect([totalCalls, add(joined!.byAsset)]).toEqual([1_999, 1_999]);
  });

  it('every total stays, and the rows add up to the same calls (AC 2.3)', async () => {
    const totals = (stats: PerformanceStats) => {
      const { byAsset, byExchange, byTier, recentSignals, ...rest } = formatPublicPerformance(stats, everywhere);
      return {
        ...rest, calls: add(byAsset!), recent: recentSignals.map(({ name: _, ...call }) => call),
        byTier: Object.entries(byTier).map(([tier, { assets: _, ...t }]) => [tier, t]),
        byExchange: Object.entries(byExchange!).map(([exchange, { byAsset: rows, ...e }]) => [exchange, e, add(rows)]),
      };
    };
    const names = await view(...DAY);
    for (const stats of [(n: CoinNames | null) => both(CALLS, n)[0], (n: CoinNames | null) => statsOf(RECORD, n)]) {
      expect(totals(stats(names))).toEqual(totals(stats(null)));
    }
  });

  it('switched off, the answer is the one without names, byte for byte (AC 2.5)', async () => {
    vi.stubEnv('COIN_NAMES', 'off');
    const off = await view(...DAY);
    expect(off.on).toBe(false);
    for (const [i, stats] of both(CALLS, off).entries()) {
      expect(JSON.stringify(stats)).toBe(JSON.stringify(both(CALLS, null)[i]));
      expect(JSON.stringify(stats)).not.toMatch(/"(joined|coins|name)":(?!"(Blue Chip|Major Alts|TradFi|Meme & Micro)")/);
    }
  });
});

describe('the work', () => {
  it('grows with the groups, not with the names (AC 2.2)', () => {
    // Every two coins are one asset.
    const names = { on: true, stored: (_: string, coin: string) => ({ name: coin, asset: coin.length > 2 ? coin.slice(0, -1) : coin }) } as unknown as CoinNames;
    const readsPerGroup = (coins: number): number => {
      let reads = 0;
      const { groups, period } = productionShapedGroups({ coins, target: 8_000 });
      const counted = groups.map((g) => new Proxy(g, {
        get: (of, key) => {
          if (key === 'coin' || key === 'exchange') reads++;
          return Reflect.get(of, key);
        },
      }));
      rollupStats(counted, period, null, [], null, names);
      return reads / groups.length;
    };
    const [few, many] = [readsPerGroup(100), readsPerGroup(400)];
    expect(Math.max(few, many)).toBeLessThan(50);
    expect(many / few).toBeLessThan(1.25);
  });
});

describe('who reads the joined rows', () => {
  it('the public answer under its keys of today, and the asset count; the recorded rows stay beside them', async () => {
    const stamp = { verdictRuleVersion: 2 as const, ruleConfigId: 'test' };
    for (const [coin, exchange] of [['1000PEPE', 'BINANCE'], ['PEPE', 'OKX'], ['BTC', 'OKX']]) recordSignal(coin, 'BUY', 70, '1h', 1, coin, exchange, null, stamp);
    await initVenuesTable();
    for (const exchange of ['BINANCE', 'OKX']) {
      dbRun('INSERT INTO venues (exchange_id, status, asset_count, min_buy_sell_sample, integrated_at, notes) VALUES (?, ?, ?, ?, ?, ?)',
        exchange, 'promoted', 1, 10, new Date().toISOString(), null);
    }
    const answer = async () => {
      _clearPerformanceStatsCache();
      const stats = await getPerformanceStatsAsync();
      const { byAsset, byExchange, byTier } = formatPublicPerformance(stats, everywhereListed);
      return { recorded: Object.keys(stats.byAsset).sort(), byAsset, onBinance: byExchange!.BINANCE.byAsset, tier4: byTier.tier4.assets };
    };
    const everywhereListed = { venues: new Set(['BINANCE', 'OKX']), revealedShadowTimeframes: new Set<string>(), degraded: false };

    await view(row('BINANCE', '1000PEPE', '1000PEPE', 'PEPE'), row('OKX', 'PEPE', 'PEPE'));
    const on = await answer();
    expect(on.recorded).toEqual(['1000PEPE', 'BTC', 'PEPE']);
    expect(on.byAsset).toEqual({
      PEPE: { count: 2, tier: 4, pfeWinRate: null, coins: ['1000PEPE', 'PEPE'] }, BTC: { count: 1, tier: 1, pfeWinRate: null },
    });
    expect(on.onBinance).toEqual({ PEPE: { count: 1, tier: 4, pfeWinRate: null, coins: ['1000PEPE'] } });
    expect(on.tier4).toEqual(['PEPE']);
    expect(await getAssetCount()).toBe(2);

    vi.stubEnv('COIN_NAMES', 'off');
    const off = await answer();
    expect(Object.keys(off.byAsset!).sort()).toEqual(['1000PEPE', 'BTC', 'PEPE']);
    expect(JSON.stringify(off)).not.toContain('coins');
  });

  it('a snapshot made right after a start waits for the names, however late they come (OPS-COIN-NAMES-W6)', async () => {
    const stamp = { verdictRuleVersion: 2 as const, ruleConfigId: 'test' };
    // The calls of the test above, and one more of that asset.
    recordSignal('1000PEPE', 'BUY', 70, '1h', 1, 'late', 'BINANCE', null, stamp);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('COIN_NAMES', 'on');
    _useCoinNamesForTest(null);
    _clearPerformanceStatsCache();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.now() });
    store.lastRunAt.mockImplementation(() => new Promise((resolve) => { setTimeout(() => resolve(1), 3_000); }));
    store.loadNames.mockResolvedValue([row('BINANCE', '1000PEPE', '1000PEPE', 'PEPE'), row('OKX', 'PEPE', 'PEPE'), row('OKX', 'BTC', 'BTC')]);
    const snapshot = getPerformanceStatsAsync();
    await vi.advanceTimersByTimeAsync(3_100);
    const { byAsset, joined } = await snapshot;
    expect(Object.keys(byAsset).sort()).toEqual(['1000PEPE', 'BTC', 'PEPE']);
    expect(Object.entries(joined!.byAsset).map(([name, { count }]) => [name, count]).sort()).toEqual([['BTC', 1], ['PEPE', 3]]);
    expect(await getAssetCount()).toBe(2);
  });

  it('production counts in the database, which no test here does, and the names reach that way too', () => {
    const source = readFileSync(path.join(ROOT, 'src/lib/performance-db.ts'), 'utf8');
    const [build] = /async function computePerformanceStatsAsync[\s\S]*?\n}\n/.exec(source)!;
    expect(build.match(/= (rollup|compute)Stats\(.*, names\);/g)).toHaveLength(2);
  });

  describe('the daily class check asks for the recorded names (AC 2.6)', () => {
    const SNAP = buildAssetClassSnapshot(Object.fromEntries(Object.entries(CENSUS)
      .map(([venue, listed]) => [venue, listed.map(([native, tag]) => venueRecord(venue as FieldVenue, native, tag))])));
    type Rows = Record<string, { tier: number; count: number; coins?: string[] }>;
    const findings = (byExchange: Record<string, Rows>, byAsset = Object.assign({}, ...Object.values(byExchange)) as Rows): string[] => {
      const { verdict, lines } = evaluateTotality(SNAP, { byAsset, byExchange: Object.fromEntries(Object.entries(byExchange).map(([e, rows]) => [e, { byAsset: rows }])) });
      const failed = lines.filter((line) => line.startsWith('FAIL ')).map((line) => line.split(' ')[2]);
      expect(verdict).toBe(failed.length > 0 ? 'FAIL' : 'PASS');
      return failed;
    };

    it('and passes on the joined rows of the recorded day', async () => {
      const { joined } = statsOf(RECORD, await view(...DAY));
      expect(findings(joined!.byExchange, joined!.byAsset)).toEqual([]);
    });

    it('and on the rows of a coin and a stock of one name, but not on one row for both', async () => {
      const { joined } = statsOf(CME_CALLS, await view(...CME_LISTED));
      expect(findings(joined!.byExchange, joined!.byAsset)).toEqual([]);
      expect(findings({ BINGX: { CME: { tier: 4, count: 31, coins: ['CME', 'NCSKCME2USD'] } } })).toEqual(['key=tier:BINGX:NCSKCME2USD']);
    });

    it('so it judges the names in `coins`, not the one that is shown', () => {
      // BB is a stock on OKX and a coin on Binance; Tencent a stock on Binance.
      expect(findings({ OKX: { BB: { tier: 4, count: 3 } } })).toEqual(['key=tier:OKX:BB']);
      expect(findings({ OKX: { BB: { tier: 4, count: 3, coins: ['PEPE'] } } })).toEqual([]);
      expect(findings({ BINANCE: { PEPE: { tier: 4, count: 9, coins: ['1000PEPE', 'TENCENT'] } } })).toEqual(['key=tier:BINANCE:TENCENT']);
      expect(findings({ BINANCE: { STOCK: { tier: 3, count: 9, coins: ['BB', 'CVX'] } } })).toEqual(['key=tier:STOCK:crypto']);
      expect(findings({ BINANCE: { STOCK: { tier: 3, count: 9, coins: ['BB', 'TENCENT'] } } })).toEqual([]);
    });
  });
});
