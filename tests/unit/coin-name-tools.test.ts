/**
 * coin-name-tools.test.ts — the tools that ask one exchange, the scans and the digest (OPS-COIN-NAMES-W3, CH2).
 *
 * Every exchange here is a fake that knows its contracts of the recorded day by their keys and refuses any other text,
 * so a usual name that reaches an adapter fails the call. Its numbers come from the exchange's own symbol: two contracts
 * never answer alike.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const NOW = Date.parse('2026-12-23T18:20:00Z');
/**
 * AC 2.3 reads back every stored row, so this file's database is its own: SQLite, on the Postgres lane too, where all
 * test files share one. Unset before the imports, because the table texts choose their engine as they load.
 */
const sharedDatabase = vi.hoisted(() => {
  const url = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  return url;
});
const world = vi.hoisted(() => ({
  /** `exchange|key` → symbol. */
  symbols: new Map<string, string>(),
  /** `exchange|text` the fakes were asked with. */
  asked: new Set<string>(),
  universe: [] as string[],
  hashed: [] as { coin: string }[],
}));

vi.mock('../../src/lib/exchange-adapter.js', async (orig) => {
  const hash = (text: string): number => [...text].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);
  const adapter = (exchange: string) => {
    const symbolOf = (coin: string): string => {
      world.asked.add(`${exchange}|${coin}`);
      const symbol = world.symbols.get(`${exchange}|${coin}`);
      if (!symbol) throw new Error(`${exchange} has no contract ${coin}`);
      return symbol;
    };
    const price = (symbol: string, slot: number): number => {
      const h = hash(`${exchange}|${symbol}`);
      const drift = ((h % 7) - 3) / 400;
      return (10 + (h % 90)) * (1 + 0.02 * Math.sin(slot / (5 + (h % 5)))) * Math.exp(drift * ((slot % 1000) / 10));
    };
    return {
      getName: () => exchange,
      getCandles: async (coin: string, interval: string, start: number, _dex?: string, end = Date.now()) => {
        const symbol = symbolOf(coin);
        const step = { '5m': 5, '1h': 60, '4h': 240, '1d': 1440 }[interval]! * 60_000;
        const bars = [];
        for (let time = Math.ceil(start / step) * step; time <= end; time += step) {
          const [open, close] = [price(symbol, time / step - 1), price(symbol, time / step)];
          bars.push({ time, open, close, high: Math.max(open, close) * 1.002, low: Math.min(open, close) * 0.998, volume: 1000 + (hash(`${symbol}${time}`) % 900) });
        }
        return bars;
      },
      getAssetContext: async (coin: string) => {
        const symbol = symbolOf(coin);
        const funding = ((hash(`${symbol}:f`) % 200) - 100) / 100_000;
        const px = price(symbol, Math.floor(Date.now() / 3_600_000));
        return { coin, funding, fundingAnnualized: funding * 1095, openInterest: 1e6, prevDayPx: px * 0.99, volume24h: 5e7, oraclePx: px, markPx: px };
      },
      getPredictedFundings: async () => [],
      getFundingHistory: async (coin: string) => { symbolOf(coin); return []; },
      getCurrentPrice: async (coin: string) => price(symbolOf(coin), Math.floor(Date.now() / 3_600_000)),
      getPriceTick: async (coin: string) => { symbolOf(coin); return 0.001; },
    };
  };
  return { ...(await orig<object>()), getAdapter: (exchange = 'BINANCE') => adapter(exchange) };
});
vi.mock('../../src/lib/oi-ranking.js', async (orig) => ({ ...(await orig<object>()), getTopAssetsByOI: async () => [] }));
vi.mock('../../src/lib/exchange-universe.js', async (orig) => ({
  ...(await orig<object>()),
  getExchangeTopAssetsWithVolume: async (_exchange: string, n: number) =>
    world.universe.slice(0, n).map((coin, i) => ({ coin, notionalOI_usd: 1e9 - i * 1e6, volume24h_usd: 1e8 })),
}));
vi.mock('../../src/lib/merkle.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/merkle.js')>();
  return { ...real, hashSignal: (signal: Parameters<typeof real.hashSignal>[0]) => { world.hashed.push(signal); return real.hashSignal(signal); } };
});

import { _clearLiquidCoinsByExchangeCache, _setLiquidCoinsForTest } from '../../src/lib/asset-tiers.js';
import { _useCoinNamesForTest } from '../../src/lib/coin-name-edge.js';
import type { StoredName } from '../../src/lib/coin-name-store.js';
import { nameContracts } from '../../src/lib/coin-names.js';
import type { ContractFacts } from '../../src/lib/coin-names.js';
import { _clearCache, _setSnapshotForTest, getClosestTradeable, getTryNext } from '../../src/lib/cross-asset-grid.js';
import { scanMarketRegimes } from '../../src/lib/market-regime-scanner.js';
import type { RegimeScannerDeps, ScanMarketRegimesParams } from '../../src/lib/market-regime-scanner.js';
import { closeDb, dbQuery } from '../../src/lib/performance-db.js';
import { renderScanDigestLine } from '../../src/lib/scan-digest.js';
import { _clearScanCaches, _setScanScorerForTest, scanTradeCalls } from '../../src/lib/trade-call-scanner.js';
import { getMarketRegime } from '../../src/tools/get-market-regime.js';
import { DEFAULT_SR_ZONES_DEPS, runGetSrZones } from '../../src/tools/get-sr-zones.js';
import type { SrZonesDeps } from '../../src/tools/get-sr-zones.js';
import { routeTradeCall } from '../../src/tools/trade-call-router.js';
import type { ExchangeId, LicenseInfo } from '../../src/types.js';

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
    return { ...row, base, display, assetClass, namedHour: row.name === null ? null : packed.hour, leftHour: null };
  });
}

const LICENSE = { tier: 'internal', key: null, outcome: 'RESOLVED' } as LicenseInfo;
const home = mkdtempSync(path.join(os.tmpdir(), 'coin-name-tools-'));

const PROMOTED: ExchangeId[] = ['HL', 'BINANCE', 'BYBIT', 'OKX', 'BITGET'];

let DAY: StoredName[];
beforeAll(() => {
  process.env.PERFORMANCE_DB_PATH = path.join(home, 'performance.db');
  DAY = recordedNames();
  for (const { exchange, key, symbol } of DAY) world.symbols.set(`${exchange}|${key}`, symbol);
});
afterAll(() => {
  closeDb();
  delete process.env.PERFORMANCE_DB_PATH;
  if (sharedDatabase !== undefined) process.env.DATABASE_URL = sharedDatabase;
  rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  _setSnapshotForTest([], NOW);
  // The liquidity gate of get_trade_call goes by key too: every contract passes it under its own.
  for (const exchange of PROMOTED) _setLiquidCoinsForTest(exchange, DAY.filter((r) => r.exchange === exchange).map((r) => r.key));
  world.asked.clear();
  world.hashed.length = 0;
});
afterEach(() => {
  _useCoinNamesForTest(null);
  _clearScanCaches();
  _setScanScorerForTest(null);
  _clearCache();
  _clearLiquidCoinsByExchangeCache();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** Runs one call with the names of the recorded day, or switched off. */
async function withNames<T>(on: boolean, call: () => Promise<T>): Promise<T> {
  vi.stubEnv('COIN_NAMES', on ? 'on' : 'off');
  _useCoinNamesForTest(on ? DAY : null);
  return call();
}

const rowOf = (exchange: string, symbol: string): StoredName => DAY.find((r) => r.exchange === exchange && r.symbol === symbol)!;

const word = (text: string): RegExp => new RegExp(`(?<![A-Za-z0-9])${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'g');
/** The answer as text without `venue_symbol`, the one field that keeps the exchange's own symbol. */
const said = (answer: unknown): string => JSON.stringify(answer, (field, value: unknown) => (field === 'venue_symbol' ? undefined : value));

/**
 * What each contract is asked with: its usual name, the name we gave it before, and any other text people type for it.
 * `QNTX` on OKX, `ONSTOCK` on BYBIT and `CATSTOCK` on BITGET hold keys (`QNT`, `ON`, `CAT`) that mean another asset when
 * typed; `QNT`, `ON` and `CAT` next to them are the coins they mean.
 */
const ASKED: [exchange: ExchangeId, symbol: string, texts: string[]][] = [
  ['BINGX', 'NCCO1OILWTI2USD-USDT', ['CL', 'cl', 'NCCO1OILWTI2USD']],
  ['BINGX', 'NCSKTSLA2USD-USDT', ['TSLA', 'NCSKTSLA2USD']],
  ['MEXC', 'TESLA_USDT', ['TSLA', 'TESLA']],
  ['BINANCE', 'XAUUSDT', ['GOLD', 'XAU']],
  ['BINANCE', '1000CATUSDT', ['1000CAT', 'CAT']],
  ['OKX', 'QUANT-USDT-SWAP', ['QNT', 'QUANT']],
  ['OKX', 'QNT-USDT-SWAP', ['QNTX']],
  ['BYBIT', 'OROCHIUSDT', ['ON', 'OROCHI']],
  ['BYBIT', 'ONUSDT', ['ONSTOCK']],
  ['BITGET', 'CATUSDT', ['CATSTOCK']],
  ['HL', 'kPEPE', ['1000PEPE', 'PEPE', 'KPEPE']],
];
const ON_ZONES = new Set<string>(['BINANCE', 'BYBIT', 'OKX', 'BITGET']);

const zoneDeps = (): SrZonesDeps => ({ ...DEFAULT_SR_ZONES_DEPS, cache: new Map(), failures: new Map() });
/** The tools that ask one exchange, without the fields that compare exchanges (tests/unit/coin-name-compare.test.ts). */
const TOOLS: Record<string, (exchange: ExchangeId, coin: string) => Promise<unknown>> = {
  get_trade_call: async (exchange, coin) =>
    (await routeTradeCall({ coin, exchange, timeframe: '1h', license: LICENSE })).result,
  get_market_regime: async (exchange, coin) => {
    const { metrics, ...rest } = await getMarketRegime({ coin, exchange, timeframe: '1h', license: LICENSE });
    const { cross_venue_funding_sentiment: _s, funding_divergence_note: _n, funding_by_venue: _v, ...own } = metrics;
    return { ...rest, metrics: own };
  },
  get_support_resistance_zones: async (exchange, coin) => {
    const outcome = await runGetSrZones({ coin, venue: exchange, timeframes: ['1h'] }, LICENSE, zoneDeps());
    return outcome.kind === 'ok' ? outcome.response : outcome.payload;
  },
};

describe.each(Object.entries(TOOLS))('%s', (tool, call) => {
  const asked = ASKED.filter(([exchange]) => tool !== 'get_support_resistance_zones' || ON_ZONES.has(exchange))
    .flatMap(([exchange, symbol, texts]) => texts.map((text) => [exchange, text, symbol] as const));

  it.each(asked)('%s %s: the right contract under its usual name, with its own numbers (AC 2.1, 2.2)', async (exchange, text, symbol) => {
    const { key, name } = rowOf(exchange, symbol);
    const before = await withNames(false, () => call(exchange, key)) as { coin: string; reasoning?: string };
    world.asked.clear();
    const after = await withNames(true, () => call(exchange, text)) as { coin: string; reasoning?: string };

    expect(before.coin).toBe(key);
    expect(after.coin).toBe(name);
    expect([...world.asked].filter((a) => a.startsWith(`${exchange}|`))).toEqual([`${exchange}|${key}`]);
    // The same answer but for the name: every number, verdict and class. The reasoning is cut to a length, so it may say
    // one factor more when the name is shorter.
    const { reasoning: was, ...numbersBefore } = before;
    const { reasoning: is, ...numbersAfter } = after;
    expect(said(numbersAfter)).toBe(said(numbersBefore).replace(word(key), name!));
    expect(word(name!).test(is ?? '')).toBe(word(key).test(was ?? ''));
    for (const code of [key, symbol]) if (code !== name) expect(said(after)).not.toMatch(word(code));
  });
});

describe('what a call answers when it fails', () => {
  it.each(Object.entries(TOOLS).slice(0, 2))('%s names the contract by its usual name', async (_tool, call) => {
    world.symbols.delete('BINGX|NCCO1OILWTI2USD');
    try {
      const failed = await withNames(true, () => call('BINGX', 'CL').then(() => null, (err: Error) => err));
      expect(failed?.message).toBe('BINGX has no contract CL');
    } finally {
      world.symbols.set('BINGX|NCCO1OILWTI2USD', 'NCCO1OILWTI2USD-USDT');
    }
  });

  it('a coin the exchange does not list answers as before', async () => {
    for (const call of Object.values(TOOLS).slice(0, 2)) {
      const ask = () => call('BINGX', 'NOSUCHCOIN').then(() => null, (err: Error) => err.message);
      expect(await withNames(false, ask)).toBe('BINGX has no contract NOSUCHCOIN');
      expect(await withNames(true, ask)).toBe('BINGX has no contract NOSUCHCOIN');
    }
  });

  it('an illiquid meme coin is refused under its usual name', async () => {
    _setLiquidCoinsForTest('HL', ['BTC']);
    const failed = await withNames(true, () => TOOLS.get_trade_call('HL', 'PEPE').then(() => null, (err: Error) => err));
    expect(failed?.message).toMatch(/^Signal generation unavailable for 1000PEPE on HL: /);
    expect(failed?.message).not.toMatch(word('KPEPE'));
  });
});

describe('what a call stores (AC 2.3)', () => {
  it('rows, hash inputs and cache keys hold the key', async () => {
    for (const [exchange, , texts] of ASKED) await withNames(true, () => TOOLS.get_trade_call(exchange, texts[0]));
    await new Promise((resolve) => setTimeout(resolve, 50)); // the captures write in a microtask
    const keys = new Set(ASKED.map(([exchange, symbol]) => rowOf(exchange, symbol).key));
    const tables = await dbQuery<{ name: string }>("SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name = 'coin'");
    const stored: Record<string, string[]> = {};
    for (const { name } of tables) {
      const rows = await dbQuery<{ coin: string }>(`SELECT DISTINCT coin FROM "${name}"`);
      if (rows.length > 0) stored[name] = rows.map((r) => r.coin).filter((coin) => !keys.has(coin));
    }
    expect(Object.keys(stored)).toEqual(expect.arrayContaining(['signals', 'funding_history', 'hold_counts']));
    expect(Object.values(stored).flat()).toEqual([]);
    expect(world.hashed.length).toBeGreaterThan(0);
    expect(world.hashed.filter(({ coin }) => !keys.has(coin))).toEqual([]);

    const deps = zoneDeps();
    await withNames(true, () => runGetSrZones({ coin: 'GOLD', venue: 'BINANCE', timeframes: ['1h'] }, LICENSE, deps));
    expect([...deps.cache.keys()]).toEqual(['BINANCE:XAU:1h']);
  });
});

describe('the cells beside an answer', () => {
  const cell = (coin: string, confidence: number) =>
    ({ coin, timeframe: '1h', signal: 'BUY', confidence, exchange: 'BINANCE', regime: 'TRENDING_UP' }) as never;

  it('are shown by name and told apart by key', async () => {
    _setSnapshotForTest([cell('XAU', 90), cell('BTC', 80)], NOW);
    await withNames(true, async () => {
      expect((await getTryNext({ coin: 'BTC', timeframe: '1h' })).map((c) => c.coin)).toEqual(['GOLD']);
      expect((await getTryNext({ coin: 'XAU', timeframe: '1h' })).map((c) => c.coin)).toEqual(['BTC']);
      expect((await getClosestTradeable({ coin: 'BTC', timeframe: '1h' }))?.coin).toBe('GOLD');
      const answer = await TOOLS.get_trade_call('BINANCE', 'GOLD') as { also_see: { coin: string }[] };
      expect(answer.also_see.map((c) => c.coin)).toEqual(['BTC']);
    });
  });
});

describe('the scans (AC 2.4)', () => {
  const scan = (exchange: ExchangeId, more = {}) =>
    scanTradeCalls({ exchange: exchange as never, timeframe: '1h', includeHolds: true, limit: 100, ...more });
  const nameless = (exchange: string): string => DAY.find((r) => r.exchange === exchange && r.name === null)!.key;

  it('scan_trade_calls names every row and leaves out what has no name', async () => {
    // Rule 5: a contract the rule left nameless, and one listed within the hour. Rule 6: Binance's Caterpillar. On OKX
    // the coin's name is the stock's key.
    for (const [exchange, keys, names] of [
      ['BINGX', ['NCCO1OILWTI2USD', nameless('BINGX'), 'BTC', 'LISTEDNOW'], ['CL', 'BTC']],
      ['BINANCE', ['XAU', 'CAT', '1000CAT'], ['GOLD', '1000CAT']],
      ['OKX', ['QUANT', 'QNT'], ['QNT', 'QNTX']],
    ] as const) {
      world.universe = [...keys];
      const plain = await withNames(true, () => scan(exchange));
      expect(plain.calls.map((c) => c.coin).sort()).toEqual([...names].sort());
      expect(plain.scanned).toBe(names.length);
      expect(plain.errors).toBe(0);
    }
  });

  it('keeps the numbers of each contract', async () => {
    world.universe = ['NCCO1OILWTI2USD', 'NCSKTSLA2USD', 'BTC'];
    const before = await withNames(false, () => scan('BINGX', { includeReasoning: true }));
    _clearScanCaches();
    const after = await withNames(true, () => scan('BINGX', { includeReasoning: true }));
    expect(said(after)).toBe(said(before).replace(word('NCCO1OILWTI2USD'), 'CL').replace(word('NCSKTSLA2USD'), 'TSLA'));
  });

  it('a digest line reads the usual name', async () => {
    world.universe = ['NCCO1OILWTI2USD'];
    _setScanScorerForTest(async (coin, timeframe) => ({
      coin, timeframe, call: 'BUY', confidence: 60, regime: 'TRENDING_UP', price: 71.49, reasoning: 'Trending regime, upward bias.',
    }));
    const { calls } = await withNames(true, () => scan('BINGX', { includeReasoning: true }));
    expect(renderScanDigestLine(calls[0] as never)).toMatch(/CL — BUY @ \$71\.49/);
    expect(renderScanDigestLine(calls[0] as never)).not.toContain('NCCO');
  });

  const regimes = (rows: string[], params: Partial<ScanMarketRegimesParams> = {}) => {
    const hour = 3_600_000;
    const bar = Math.floor(NOW / hour) * hour;
    const deps = {
      latestServableGeneration: async () => ({
        exchange: 'BINANCE', timeframe: '1h', bar_close_ms: bar, disposition: 'COMPLETE', universe_n: rows.length, written_n: rows.length,
        too_new_n: 0, window_stale_n: 0, coverage: 1, tick_at: bar, finished_at: bar,
      }),
      readGenerationRows: async () => rows.map((coin) => ({
        exchange: 'BINANCE', timeframe: '1h', bar_close_ms: bar, coin, regime: 'RANGING', confidence: 50, trend_strength: 'WEAK', adx: 12,
        adx_slope: 0, volatility_ratio: 1, price_structure: 'MIXED', asset_class: 'CRYPTO', underlying_session_at_compute: 'ALWAYS_OPEN',
        regime_since_ms: null, rule_version: 1, computed_at: bar,
      })),
      getRankedUniverse: async () => rows.map((coin, i) => ({ coin, value: 100 - i, volume24h: 100 - i })),
      applyLiquidityFloor: async (_exchange: string, coins: string[]) => coins,
      now: () => NOW,
    } as unknown as RegimeScannerDeps;
    return scanMarketRegimes({ exchange: 'BINANCE', timeframe: '1h', limit: 100, ...params }, deps)
      .then((outcome) => { if (outcome.status !== 'ok') throw new Error(outcome.status); return outcome.result; });
  };

  it('scan_market_regimes names every row, keeps its order and leaves out what has no name', async () => {
    const rows = ['XAU', 'CAT', 'BTC', '1000CAT', 'LISTEDNOW'];
    const answer = await withNames(true, () => regimes(rows));
    expect(answer.regimes.map((r) => r.coin)).toEqual(['1000CAT', 'BTC', 'GOLD']); // by key: 1000CAT, BTC, XAU
    expect(answer.matched).toBe(3);
    const ranked = await withNames(true, () => regimes(rows, { rankBy: 'volume', sortBy: 'rank' }));
    expect(ranked.regimes.map((r) => r.coin)).toEqual(['GOLD', 'BTC', '1000CAT']);
  });

  it('scan_market_regimes finds the coins it is asked for and lists the rest as typed', async () => {
    const rows = ['XAU', 'CAT', 'BTC', '1000CAT', 'LISTEDNOW'];
    const answer = await withNames(true, () => regimes(rows, { coins: ['gold', 'XAU', 'CAT', 'nosuch', 'LISTEDNOW'] }));
    expect(answer.regimes.map((r) => r.coin)).toEqual(['1000CAT', 'LISTEDNOW', 'GOLD']);
    expect(answer.not_found).toEqual(['NOSUCH']);
  });
});
