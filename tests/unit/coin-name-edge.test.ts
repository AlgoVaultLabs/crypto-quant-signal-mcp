/**
 * coin-name-edge.test.ts — the door between typed text, an exchange's key and the usual name (OPS-COIN-NAMES-W3).
 *
 * The recorded day is W1's fixture: 15 exchanges on 2026-12-23, 10,845 contracts. The names are what `nameContracts`
 * makes of it, as the hourly job stores them.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({
  lastRunAt: vi.fn<() => Promise<number | null>>(),
  loadNames: vi.fn<() => Promise<unknown[]>>(),
}));
vi.mock('../../src/lib/coin-name-store.js', () => store);
/** What the exchange lists, for the scans. */
const listed = vi.hoisted(() => ({ keys: [] as string[] }));
vi.mock('../../src/lib/exchange-universe.js', async (orig) => ({
  ...(await orig<object>()),
  getExchangeTopAssetsWithVolume: async (_exchange: string, n: number) =>
    listed.keys.slice(0, n).map((coin, i) => ({ coin, notionalOI_usd: 1e9 - i * 1e6, volume24h_usd: 1e8 })),
}));

import { venueNativeName } from '../../src/lib/asset-class-detection.js';
import { _useCoinNamesForTest, answering, coinNames, coinNamesOnceRead, COIN_NAMES_SINCE } from '../../src/lib/coin-name-edge.js';
import type { CoinNames, Contract } from '../../src/lib/coin-name-edge.js';
import type { StoredName } from '../../src/lib/coin-name-store.js';
import { asCoinName, nameContracts } from '../../src/lib/coin-names.js';
import type { ContractFacts, NameRow } from '../../src/lib/coin-names.js';
import {
  InsufficientCandlesError, StaleUpstreamWindowError, TierLimitReachedError, TimeframeUnservedError,
  TradFiSymbolUnsupportedOnVenueError, UpstreamRateLimitError, VenueMarketClosedError, VenueSymbolRefusedError,
} from '../../src/lib/errors.js';
import { scanMarketRegimes } from '../../src/lib/market-regime-scanner.js';
import type { RegimeScannerDeps } from '../../src/lib/market-regime-scanner.js';
import { _clearScanCaches, _setScanScorerForTest, scanTradeCalls } from '../../src/lib/trade-call-scanner.js';
import type { ExchangeId } from '../../src/types.js';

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

/** A row of its own asset; `more` changes it. */
const row = (exchange: ExchangeId, symbol: string, key: string, name: string | null, more: Partial<StoredName> = {}): StoredName => ({
  exchange, symbol, key, call: key, name, asset: `${exchange}:${symbol}`, assetName: name, unit: 1, kind: 'stock', linked: false,
  misses: 0, listed: [], former: [], base: key, display: [], assetClass: null, namedHour: 1, leftHour: null, ...more,
});

const symbolKey = (contract: Contract | null): unknown => contract && [contract.symbol, contract.key, contract.name];

let DAY: StoredName[];
beforeAll(() => { DAY = recordedNames(); });
beforeEach(() => {
  vi.stubEnv('COIN_NAMES', 'on');
  store.lastRunAt.mockReset();
  store.loadNames.mockReset();
});
afterEach(() => {
  _useCoinNamesForTest(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the recorded day', () => {
  let names: CoinNames;
  beforeEach(async () => {
    _useCoinNamesForTest(DAY);
    names = await coinNames();
  });

  it('finds every named contract by its name, and its key gives its own symbol back (AC 1.1)', () => {
    const named = DAY.filter((r) => r.name !== null);
    expect(named.length).toBeGreaterThan(10_000);
    const missed = named.filter((r) => {
      const exchange = r.exchange as ExchangeId;
      const found = names.find(exchange, r.name!);
      const asked = venueNativeName(exchange, found.key);
      return found.symbol !== r.symbol || found.key !== r.key || found.name !== r.name || !found.named
        || (asked !== null && asked !== r.symbol) || names.nameOf(exchange, r.key) !== r.name;
    }).map((r) => `${r.exchange} ${r.symbol} ${r.name}`);
    console.log(`[AC 1.1] ${named.length} named contracts, not reached: ${missed.join(', ')}`);
    // The adapter turns the key CAT into the coin's 1000CATUSDT, so Caterpillar counts as nameless (rule 6).
    expect(missed).toEqual(['BINANCE CATUSDT CATSTOCK']);
  });

  it("keeps the meme coin's contract away from Caterpillar's name (rule 6)", () => {
    expect(symbolKey(names.find('BINANCE', 'CAT'))).toEqual(['1000CATUSDT', '1000CAT', '1000CAT']);
    const stock = names.find('BINANCE', 'CATSTOCK');
    expect([stock.symbol, stock.key, stock.named]).toEqual([null, 'CATSTOCK', false]);
    expect(names.nameOf('BINANCE', 'CAT')).toBeNull();
    expect(names.asset('CATSTOCK', ['BINANCE', 'BYBIT'])!.exchanges).not.toContain('BINANCE');
  });

  it('answers an old name with the usual one (AC 1.2)', () => {
    expect(names.find('HL', 'JPY').name).toBe('USDJPY');
    expect(names.find('BINGX', 'NCCO1OILWTI2USD').name).toBe('CL');
    expect(names.find('BINGX', 'CL').key).toBe('NCCO1OILWTI2USD');
  });

  it('takes a key for a key, though the same text typed means another asset there (rule 2)', () => {
    const keys: [ExchangeId, string][] = [['BINANCE', 'CAT'], ['BITGET', 'CAT'], ['BYBIT', 'ON'], ['OKX', 'QNT']];
    for (const [exchange, key] of keys) {
      const own = DAY.find((r) => r.exchange === exchange && r.key === key)!;
      expect(names.find(exchange, key).symbol, `${exchange} ${key} typed`).not.toBe(own.symbol);
      const contract = names.contract(exchange, key);
      if (exchange === 'BINANCE') expect(contract.named).toBe(false);
      else expect(symbolKey(contract), `${exchange} ${key} as a key`).toEqual([own.symbol, key, own.name]);
    }
    // A direct call for GOLD reached the gold token on these two. Typed, it now means gold.
    for (const exchange of ['BINGX', 'MEXC'] as const) {
      const token = DAY.find((r) => r.exchange === exchange && r.call === 'GOLD')!;
      expect([token.key, names.nameOf(exchange, token.key), names.find(exchange, 'GOLD').name]).toEqual(['XAUT', 'XAUT', 'GOLD']);
      expect(names.find(exchange, 'GOLD').symbol).not.toBe(token.symbol);
    }
  });

  it('asks a contract without a name by its key, with one log line', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const nameless = DAY.filter((r) => r.name === null);
    expect(nameless).toHaveLength(3);
    for (const r of nameless) {
      const exchange = r.exchange as ExchangeId;
      expect(names.nameOf(exchange, r.key)).toBeNull();
      expect(names.contract(exchange, r.key)).toMatchObject({ symbol: r.symbol, key: r.key, name: r.key, named: false });
      expect(names.assetOf(exchange, r.key)).toBeNull();
    }
    expect(warn).not.toHaveBeenCalled();
    names.find('BINGX', 'NCSKSTXX2USD');
    names.find('BINGX', 'NCSKSTXX2USD');
    names.find('BINGX', 'NOSUCH');
    expect(warn.mock.calls.map(([line]) => line)).toEqual([
      '[coin-names] BINGX "NCSKSTXX2USD" has no usual name, answered as asked',
      '[coin-names] BINGX "NOSUCH" has no usual name, answered as asked',
    ]);
  });

  it('leaves text nobody knows as it was typed', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(names.find('BINANCE', 'NOSUCH')).toEqual({ exchange: 'BINANCE', key: 'NOSUCH', symbol: null, unit: 1, name: 'NOSUCH', named: false });
    const nobody = names.asset('NOSUCH', ['HL', 'OKX']);
    expect([nobody.name, nobody.kind, nobody.exchanges, nobody.on('OKX')!.key]).toEqual(['NOSUCH', null, [], 'NOSUCH']);
  });

  describe('one asset for tools that compare', () => {
    it('gives each exchange its own key and unit', () => {
      const oil = names.asset('CL', ['BINGX', 'HL', 'MEXC']);
      expect(oil.name).toBe('CL');
      expect(oil.kind).toBe('commodity');
      for (const exchange of oil.exchanges) {
        const contract = oil.on(exchange)!;
        expect(DAY.find((r) => r.exchange === exchange && r.symbol === contract.symbol)!.asset).toBe(oil.id);
      }
      expect(oil.on('BINGX')!.key).toBe('NCCO1OILWTI2USD');
      const pepe = names.asset('PEPE', ['BYBIT', 'HL', 'OKX']);
      expect([pepe.on('BYBIT')!.unit, pepe.on('OKX')!.unit]).toEqual([1000, 1]);
      expect(names.asset('1000PEPE', ['OKX']).id).toBe(pepe.id);
    });

    it('is the same asset, whichever way it is reached', () => {
      const named = DAY.filter((r) => r.name !== null && !(r.exchange === 'BINANCE' && r.key === 'CAT'));
      const wrong = named.filter((r) => names.assetOf(r.exchange as ExchangeId, r.key)?.id !== r.asset);
      expect(wrong).toEqual([]);
      const other = named.filter((r) => names.asset(r.name!, [r.exchange as ExchangeId]).id !== r.asset).map((r) => `${r.exchange} ${r.name}`);
      console.log(`[asset] by its contract's name on its own exchange, another asset: ${other.join(', ') || 'none'}`);
      expect(other).toEqual([]);
    });

    it('is the one more of the asked exchanges list when a name stands on two assets', () => {
      const holders = new Map<string, Map<string, Set<string>>>();
      for (const r of DAY) {
        if (!r.assetName) continue;
        const assets = holders.get(r.assetName) ?? new Map<string, Set<string>>();
        holders.set(r.assetName, assets.set(r.asset, (assets.get(r.asset) ?? new Set<string>()).add(r.exchange)));
      }
      const twice = [...holders].filter(([, assets]) => assets.size > 1);
      expect(twice.map(([name]) => name).sort()).toEqual(['ANTA', 'GLD', 'H100', 'HK50', 'JD', 'KR200', 'NEX', 'OPENAI', 'SLV']);
      for (const [name, assets] of twice) {
        const [big, small] = [...assets].sort((a, b) => b[1].size - a[1].size);
        const everywhere = [...new Set([...small[1], ...big[1]])] as ExchangeId[];
        if (big[1].size > small[1].size) expect(names.asset(name, everywhere).id, name).toBe(big[0]);
        const onlyThere = [...small[1]].filter((exchange) => !big[1].has(exchange)) as ExchangeId[];
        if (onlyThere.length > 0) expect(names.asset(name, onlyThere).id, `${name} on ${onlyThere}`).toBe(small[0]);
        // One exchange each: the caller's first.
        const [a, b] = [onlyThere[0], [...big[1]].find((exchange) => !small[1].has(exchange)) as ExchangeId];
        if (!a || !b) continue;
        expect([names.asset(name, [a, b]).id, names.asset(name, [b, a]).id], `${name} ${a} ${b}`).toEqual([small[0], big[0]]);
      }
    });

    it("takes the contract with the asset's name when one exchange has two, else the smaller unit", () => {
      const two = new Map<string, StoredName[]>();
      for (const r of DAY) two.set(`${r.exchange}|${r.asset}`, [...(two.get(`${r.exchange}|${r.asset}`) ?? []), r]);
      const pairs = [...two.values()].filter((rows) => rows.length > 1);
      expect(pairs).toHaveLength(7);
      for (const rows of pairs) {
        const chosen = names.asset(rows[0].assetName!, [rows[0].exchange as ExchangeId]).on(rows[0].exchange as ExchangeId)!;
        const want = rows.find((r) => r.name === r.assetName) ?? [...rows].sort((a, b) => a.unit - b.unit)[0];
        expect(chosen.symbol).toBe(want.symbol);
      }
    });

    it("never gives a coin another asset's contract", () => {
      // GOLD typed on KuCoin reaches the gold token, by its old name; the asset GOLD has no contract there.
      expect(names.find('KUCOIN', 'GOLD').name).toBe('XAUT');
      const gold = names.asset('GOLD', ['KUCOIN', 'BINANCE']);
      expect([gold.on('KUCOIN'), gold.on('BINANCE')!.name]).toEqual([null, 'GOLD']);
    });
  });
});

describe('small books', () => {
  const view = async (...rows: StoredName[]): Promise<CoinNames> => {
    _useCoinNamesForTest(rows);
    return coinNames();
  };
  const own = (exchange: ExchangeId, base: string, name: string | null, more: Partial<StoredName> = {}): StoredName =>
    row(exchange, venueNativeName(exchange, base) ?? base, base, name, more);

  it("knows a contract that left its exchange by its key only (scope: unlisted ones turn a key into its name)", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const names = await view(own('BINGX', 'OLDCO', 'NEWCO', { leftHour: 9 }), own('BINGX', 'BTC', 'BTC', { kind: 'coin' }));
    expect(names.nameOf('BINGX', 'OLDCO')).toBe('NEWCO');
    expect(names.find('BINGX', 'NEWCO')).toMatchObject({ key: 'NEWCO', symbol: null, named: false });
    expect(names.asset('NEWCO', ['BINGX']).exchanges).toEqual([]);
    expect(names.assetOf('BINGX', 'OLDCO')).toBeNull();
  });

  it('prefers the listed contract when one that left had the same key (Hyperliquid: two of its markets)', async () => {
    const names = await view(row('HL', 'xyz:ABC', 'ABC', 'ABCSTOCK', { leftHour: 9 }), row('HL', 'flx:ABC', 'ABC', 'ABC'));
    expect(symbolKey(names.contract('HL', 'ABC'))).toEqual(['flx:ABC', 'ABC', 'ABC']);
  });

  it("reads a funding feed's text as the text of a direct call, which is not always the key", async () => {
    const gold = row('BINANCE', 'XAUUSDT', 'XAU', 'GOLD', { call: 'GOLD' });
    const coin = row('BINANCE', '1000CATUSDT', '1000CAT', '1000CAT', { call: 'CAT', unit: 1000, kind: 'coin' });
    const stock = row('BINANCE', 'CATUSDT', 'CAT', 'CATSTOCK');
    const names = await view(gold, coin, stock, row('OKX', 'GOLD-USDT-SWAP', 'GOLD', 'GOLDCORP'));
    expect(symbolKey(names.fed('BINANCE', 'GOLD'))).toEqual(['XAUUSDT', 'XAU', 'GOLD']);
    // Its feed says CAT for both, and nothing tells the two rows apart: neither, though a typed CAT means the coin.
    expect(names.fed('BINANCE', 'CAT')).toBeNull();
    expect(names.fed('BINANCE', 'NEWS')).toMatchObject({ key: 'NEWS', symbol: null, named: false });
    // One of the two left: its text means the other again.
    expect(symbolKey((await view(gold, coin, { ...stock, leftHour: 9 })).fed('BINANCE', 'CAT'))).toEqual(['1000CATUSDT', '1000CAT', '1000CAT']);
  });

  it('finds the asset through another exchange when none of the asked ones lists it', async () => {
    const names = await view(own('MEXC', 'TESLA', 'TSLA', { asset: 'A' }), own('BYBIT', 'TSLA', 'TSLA', { asset: 'A' }));
    const tesla = names.asset('TESLA', ['WHITEBIT']);
    expect([tesla.id, tesla.name, [...tesla.exchanges].sort()]).toEqual(['A', 'TSLA', ['BYBIT', 'MEXC']]);
    // WhiteBIT may have listed it within the hour: it is asked by the typed text, as today.
    expect(tesla.on('WHITEBIT')).toMatchObject({ key: 'TESLA', symbol: null, name: 'TSLA', named: false });
  });
});

describe('switched off, and without names (AC 1.3)', () => {
  /** `code`: the name of a key shaped like a code. Off it is its own; without names it has none (OPS-COIN-NAMES-W6). */
  const asToday = async (code: string | null = null): Promise<void> => {
    const names = await coinNames();
    expect(names.find('BINGX', 'CL')).toEqual({ exchange: 'BINGX', key: 'CL', symbol: null, unit: 1, name: 'CL', named: true });
    expect(names.contract('BINGX', 'NCCO1OILWTI2USD').name).toBe('NCCO1OILWTI2USD');
    expect(names.fed('BINANCE', 'CAT')).toMatchObject({ key: 'CAT', name: 'CAT' });
    expect(names.nameOf('BINGX', 'NCCO1OILWTI2USD')).toBe(code);
    expect(names.assetOf('BINGX', 'NCCO1OILWTI2USD')).toMatchObject({ id: 'NCCO1OILWTI2USD', name: 'NCCO1OILWTI2USD' });
    const asset = names.asset('CL', ['BINGX', 'HL']);
    expect([asset.id, asset.name, asset.kind, asset.on('BINGX')!.key, asset.on('HL')!.key]).toEqual(['CL', 'CL', null, 'CL', 'CL']);
  };
  const lines = () => vi.spyOn(console, 'warn').mockImplementation(() => undefined);

  it('COIN_NAMES=off reads nothing and answers as before', async () => {
    vi.stubEnv('COIN_NAMES', 'off');
    const warn = lines();
    await asToday('NCCO1OILWTI2USD');
    expect([store.lastRunAt, store.loadNames, warn].map((fn) => fn.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it.each([[undefined], ['yes'], ['on']])('COIN_NAMES=%s answers with the usual name', async (value) => {
    vi.stubEnv('COIN_NAMES', value);
    store.lastRunAt.mockResolvedValue(1);
    store.loadNames.mockResolvedValue([row('BINGX', 'NCCO1OILWTI2USD-USDT', 'NCCO1OILWTI2USD', 'CL')]);
    const names = await coinNames();
    expect([names.nameOf('BINGX', 'NCCO1OILWTI2USD'), names.find('BINGX', 'CL').key]).toEqual(['CL', 'NCCO1OILWTI2USD']);
  });

  it('the switch and its date go together: a row from before the date holds the text of its time', async () => {
    vi.stubEnv('COIN_NAMES', undefined);
    lines();
    store.lastRunAt.mockResolvedValue(null);
    await coinNames();
    const on = store.lastRunAt.mock.calls.length > 0;
    expect(COIN_NAMES_SINCE !== null).toBe(on);
  });

  it.each<[string, () => void]>([
    ['no table', () => store.lastRunAt.mockRejectedValue(new Error('no such table: coin_name_runs'))],
    ['no finished run', () => store.lastRunAt.mockResolvedValue(null)],
    ['no rows', () => { store.lastRunAt.mockResolvedValue(1); store.loadNames.mockResolvedValue([]); }],
    ['a failed read', () => { store.lastRunAt.mockResolvedValue(1); store.loadNames.mockRejectedValue(new Error('gone away')); }],
  ])("%s: today's text and one log line", async (_what, arrange) => {
    vi.useFakeTimers();
    arrange();
    const warn = lines();
    await asToday();
    await vi.advanceTimersByTimeAsync(61_000);
    await asToday();
    await vi.advanceTimersByTimeAsync(10);
    expect(store.lastRunAt).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('waits at most two seconds for a hanging read, and only after a start', async () => {
    vi.useFakeTimers();
    store.lastRunAt.mockReturnValue(new Promise(() => undefined));
    const warn = lines();
    let answered = 0;
    void coinNames().then(() => { answered += 1; });
    await vi.advanceTimersByTimeAsync(1_000);
    void coinNames().then(() => { answered += 1; }); // the same wait, not two more seconds
    await vi.advanceTimersByTimeAsync(990);
    expect(answered).toBe(0);
    await vi.advanceTimersByTimeAsync(20);
    expect(answered).toBe(2);
    expect(warn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300_000);
    await asToday(); // no timer moves here: it did not wait
  });
});

describe('on, but no names read since the start (OPS-COIN-NAMES-W6, AC 2.1)', () => {
  const HOUR = 3_600_000;
  let off: CoinNames;
  let unread: CoinNames;
  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('COIN_NAMES', 'off');
    off = await coinNames();
    vi.stubEnv('COIN_NAMES', 'on');
    store.lastRunAt.mockRejectedValue(new Error('timeout exceeded when trying to connect'));
    unread = await coinNames();
  });
  afterEach(() => {
    _setScanScorerForTest(null);
    _clearScanCaches();
  });
  /** One answer as data; an asset's contracts are asked for. */
  const said = (names: CoinNames, exchange: ExchangeId, text: string): unknown => {
    const asset = names.asset(text, [exchange, 'HL']);
    const its = names.assetOf(exchange, text);
    return [names.find(exchange, text), names.means(exchange, text, text), names.fed(exchange, text), names.stored(exchange, text),
      asset, asset.on(exchange), asset.on('HL'), its, its?.on(exchange)].map((part) => JSON.stringify(part));
  };

  it('a key shaped like a code has no name; every other contract of the day keeps its text', () => {
    const codes = DAY.filter((r) => unread.nameOf(r.exchange as ExchangeId, r.key) === null);
    expect(codes.length).toBeGreaterThan(700);
    expect(new Set(codes.map((r) => r.exchange))).toEqual(new Set(['BINGX']));
    expect(codes.filter((r) => !/^NC(SK|SI|CO|FX)/.test(r.key))).toEqual([]);
    expect(DAY.filter((r) => /^NC[A-Z]{2}.*2(USD|EUR|GBP|JPY)$/.test(r.key) && !codes.includes(r))).toEqual([]);
    for (const { exchange, key } of codes) {
      expect(unread.contract(exchange as ExchangeId, key)).toEqual({ ...off.contract(exchange as ExchangeId, key), named: false });
    }
    const rest = DAY.filter((r) => !codes.includes(r));
    expect(rest.length).toBeGreaterThan(10_000);
    const moved = rest.filter(({ exchange, key }) => {
      const of = (names: CoinNames): string => JSON.stringify([names.nameOf(exchange as ExchangeId, key), names.contract(exchange as ExchangeId, key)]);
      return of(unread) !== of(off) || unread.nameOf(exchange as ExchangeId, key) !== key;
    });
    expect(moved).toEqual([]);
  });

  it('a family of codes BingX has not used yet, and a key longer than any name', () => {
    expect(['NCZZFUEL2EUR', 'NCSK005930KSC2KRW', 'X'.repeat(21)].map((key) => unread.nameOf('BINGX', key))).toEqual([null, null, null]);
    expect(['NCLH', 'NCNO', '4', 'X'.repeat(20)].map((key) => unread.nameOf('BYBIT', key))).toEqual(['NCLH', 'NCNO', '4', 'X'.repeat(20)]);
  });

  it('whatever is typed, stored or fed answers as before the switch', () => {
    expect([unread.on, off.tables()]).toEqual([false, '{"on":false}']);
    const moved = DAY.flatMap((r) => [r.key, r.call, ...(r.name ? [r.name] : [])].map((text) => [r.exchange as ExchangeId, text] as const))
      .filter(([exchange, text]) => String(said(unread, exchange, text)) !== String(said(off, exchange, text)));
    expect(moved).toEqual([]);
  });

  it('has no table for the bot, which would take one that says off for the truth', () => {
    expect(unread.tables()).toBeNull();
  });

  const KEYS = ['NCCO1OILWTI2USD', 'BTC', 'NCSKTSLA2USD', 'ETH'];
  const scan = async (names: 'on' | 'off'): Promise<{ coins: string[]; scanned: number }> => {
    vi.stubEnv('COIN_NAMES', names);
    listed.keys = KEYS;
    _setScanScorerForTest(async (coin, timeframe) => ({ coin, timeframe, call: 'BUY', confidence: 60, regime: 'TRENDING_UP', price: 1, reasoning: '' }));
    const { calls, scanned } = await scanTradeCalls({ exchange: 'BINGX', timeframe: '1h', limit: 100 });
    _clearScanCaches();
    return { coins: calls.map(({ coin }) => coin as string).sort(), scanned };
  };
  const regimes = async (names: 'on' | 'off', coins?: string[]): Promise<string[]> => {
    vi.stubEnv('COIN_NAMES', names);
    const now = Date.parse('2026-12-26T10:20:00Z');
    const bar = Math.floor(now / HOUR) * HOUR;
    const deps = {
      latestServableGeneration: async () => ({
        exchange: 'BINGX', timeframe: '1h', bar_close_ms: bar, disposition: 'COMPLETE', universe_n: KEYS.length, written_n: KEYS.length,
        too_new_n: 0, window_stale_n: 0, coverage: 1, tick_at: bar, finished_at: bar,
      }),
      readGenerationRows: async () => KEYS.map((coin) => ({
        exchange: 'BINGX', timeframe: '1h', bar_close_ms: bar, coin, regime: 'RANGING', confidence: 50, trend_strength: 'WEAK', adx: 12,
        adx_slope: 0, volatility_ratio: 1, price_structure: 'MIXED', asset_class: 'CRYPTO', underlying_session_at_compute: 'ALWAYS_OPEN',
        regime_since_ms: null, rule_version: 1, computed_at: bar,
      })),
      now: () => now,
    } as unknown as RegimeScannerDeps;
    const outcome = await scanMarketRegimes({ exchange: 'BINGX' as never, timeframe: '1h', limit: 100, coins }, deps);
    if (outcome.status !== 'ok') throw new Error(outcome.status);
    return outcome.result.regimes.map(({ coin }) => coin as string).sort();
  };

  it('a scan and its digest show no code; switched off they show what they did', async () => {
    expect(await scan('on')).toEqual({ coins: ['BTC', 'ETH'], scanned: 2 });
    expect(await scan('off')).toEqual({ coins: [...KEYS].sort(), scanned: 4 });
    expect(await regimes('on')).toEqual(['BTC', 'ETH']);
    expect(await regimes('off')).toEqual([...KEYS].sort());
  });

  it('a code somebody asks a scan for is still answered', async () => {
    for (const names of ['on', 'off'] as const) expect(await regimes(names, ['NCCO1OILWTI2USD', 'ETH'])).toEqual(['ETH', 'NCCO1OILWTI2USD']);
  });

  it('is over with the first run that is read', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 61_000);
    store.lastRunAt.mockResolvedValue(1);
    store.loadNames.mockResolvedValue([row('BINGX', 'NCCO1OILWTI2USD-USDT', 'NCCO1OILWTI2USD', 'CL')]);
    await coinNames();
    await vi.advanceTimersByTimeAsync(0);
    expect((await coinNames()).nameOf('BINGX', 'NCCO1OILWTI2USD')).toBe('CL');
    expect(unread.nameOf('BINGX', 'NCCO1OILWTI2USD')).toBeNull(); // a call that has begun keeps its view
  });
});

describe('for work that nobody waits for (OPS-COIN-NAMES-W6)', () => {
  const OIL = 'NCCO1OILWTI2USD';
  const oil = (name: string): StoredName[] => [row('BINGX', `${OIL}-USDT`, OIL, name)];
  /** A read that answers after `ms`. */
  const slow = <T>(ms: number, answer: () => T) => (): Promise<T> =>
    new Promise((resolve, reject) => { setTimeout(() => { try { resolve(answer()); } catch (err) { reject(err as Error); } }, ms); });
  /** What a promise brought so far: its view's name of the code. */
  const brought = (promise: Promise<CoinNames>): { name?: string | null } => {
    const out: { name?: string | null } = {};
    void promise.then((names) => { out.name = names.nameOf('BINGX', OIL); });
    return out;
  };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('the names come when the first look is over, however long it takes; who gives an answer waits two seconds', async () => {
    store.lastRunAt.mockImplementation(slow(130_000, () => 1));
    store.loadNames.mockImplementation(slow(130_000, () => oil('CL')));
    const work = brought(coinNamesOnceRead()); // it starts the look itself
    const answer = brought(coinNames() as Promise<CoinNames>);
    await vi.advanceTimersByTimeAsync(2_000);
    expect([work, answer]).toEqual([{}, { name: null }]);
    await vi.advanceTimersByTimeAsync(56_000);
    const later = brought(coinNamesOnceRead());
    await vi.advanceTimersByTimeAsync(201_900);
    expect([work, later]).toEqual([{}, {}]);
    await vi.advanceTimersByTimeAsync(100);
    expect([work, later]).toEqual([{ name: 'CL' }, { name: 'CL' }]);
    expect(store.lastRunAt).toHaveBeenCalledTimes(1);
  });

  it('a first look that brings nothing gives the view without names, and nobody waits for the next', async () => {
    store.lastRunAt.mockImplementation(slow(130_000, () => { throw new Error('statement timeout'); }));
    const work = brought(coinNamesOnceRead());
    await vi.advanceTimersByTimeAsync(129_900);
    expect(work).toEqual({});
    await vi.advanceTimersByTimeAsync(100);
    expect(work).toEqual({ name: null });
    const next = await coinNamesOnceRead(); // the second look has begun, and no timer moves here
    expect([next.on, next.nameOf('BINGX', OIL), next.nameOf('BINGX', 'BTC')]).toEqual([false, null, 'BTC']);
    expect(store.lastRunAt).toHaveBeenCalledTimes(2);
  });

  it('names at hand come at once, and a newer run is looked for as ever', async () => {
    store.lastRunAt.mockResolvedValue(1);
    store.loadNames.mockResolvedValue(oil('CL'));
    expect((await coinNames()).nameOf('BINGX', OIL)).toBe('CL');
    store.lastRunAt.mockImplementation(slow(130_000, () => 2));
    store.loadNames.mockResolvedValue(oil('WTI'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await coinNamesOnceRead()).nameOf('BINGX', OIL)).toBe('CL');
    await vi.advanceTimersByTimeAsync(130_000);
    expect((await coinNamesOnceRead()).nameOf('BINGX', OIL)).toBe('WTI');
  });

  it('switched off it reads nothing', async () => {
    vi.stubEnv('COIN_NAMES', 'off');
    const names = await coinNamesOnceRead();
    expect([names.on, names.nameOf('BINGX', OIL), store.lastRunAt.mock.calls.length]).toEqual([false, OIL, 0]);
  });
});

describe('a newer run (AC 1.3)', () => {
  const btc = (name: string): StoredName[] => [row('HL', 'BTC', 'BTC', name, { kind: 'coin' })];

  it('is looked for at most once a minute, in the background, and no call changes its names midway', async () => {
    vi.useFakeTimers();
    store.lastRunAt.mockResolvedValue(1);
    store.loadNames.mockResolvedValue(btc('ONE'));
    const first = await coinNames();
    expect(first.nameOf('HL', 'BTC')).toBe('ONE');
    store.lastRunAt.mockResolvedValue(2);
    store.loadNames.mockResolvedValue(btc('TWO'));
    await vi.advanceTimersByTimeAsync(59_000);
    expect((await coinNames()).nameOf('HL', 'BTC')).toBe('ONE');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.lastRunAt).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    const during = await coinNames(); // looks, but doesn't wait
    expect(during.nameOf('HL', 'BTC')).toBe('ONE');
    await vi.advanceTimersByTimeAsync(0);
    expect((await coinNames()).nameOf('HL', 'BTC')).toBe('TWO');
    expect([first.nameOf('HL', 'BTC'), during.nameOf('HL', 'BTC')]).toEqual(['ONE', 'ONE']);
    expect(store.lastRunAt).toHaveBeenCalledTimes(2);
  });

  it('reads the names again only for a newer run', async () => {
    vi.useFakeTimers();
    store.lastRunAt.mockResolvedValue(1);
    store.loadNames.mockResolvedValue(btc('ONE'));
    await coinNames();
    await vi.advanceTimersByTimeAsync(60_000);
    await coinNames();
    await vi.advanceTimersByTimeAsync(0);
    expect([store.lastRunAt.mock.calls.length, store.loadNames.mock.calls.length]).toEqual([2, 1]);
  });

  it('keeps the last names when a later read fails, and a late answer never replaces a newer one', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    store.lastRunAt.mockResolvedValue(1);
    store.loadNames.mockResolvedValue(btc('ONE'));
    await coinNames();

    let late: (rows: StoredName[]) => void = () => undefined;
    store.lastRunAt.mockResolvedValue(2);
    store.loadNames.mockReturnValueOnce(new Promise((resolve) => { late = resolve; }));
    await vi.advanceTimersByTimeAsync(60_000);
    await coinNames();
    await vi.advanceTimersByTimeAsync(60_000);
    store.lastRunAt.mockResolvedValue(3);
    store.loadNames.mockResolvedValue(btc('THREE'));
    await coinNames();
    await vi.advanceTimersByTimeAsync(0);
    late(btc('TWO'));
    await vi.advanceTimersByTimeAsync(0);
    expect((await coinNames()).nameOf('HL', 'BTC')).toBe('THREE');

    store.lastRunAt.mockRejectedValue(new Error('gone away'));
    await vi.advanceTimersByTimeAsync(60_000);
    await coinNames();
    await vi.advanceTimersByTimeAsync(0);
    expect((await coinNames()).nameOf('HL', 'BTC')).toBe('THREE');
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('errors leave with the usual name (AC 1.4)', () => {
  const [exchange, timeframe] = ['BINGX', '1h'];
  const key = 'NCCO1OILWTI2USD';
  const symbol = `${key}-USDT`;
  let oil: Contract;
  beforeEach(async () => {
    _useCoinNamesForTest(DAY);
    oil = (await coinNames()).find('BINGX', 'CL');
  });
  const leaves = async (err: unknown): Promise<unknown> => answering([oil], () => Promise.reject(err)).then(() => 'no error', (left: unknown) => left);

  const classes: [string, () => Error][] = [
    ['InsufficientCandlesError', () => new InsufficientCandlesError({ coin: key, exchange, timeframe, candlesAvailable: 3, candlesRequired: 50, suggestedTimeframes: ['5m'], suggestedAction: 'wait' })],
    ['StaleUpstreamWindowError', () => new StaleUpstreamWindowError({ coin: key, exchange, timeframe, newestBarAt: 0, headGapBars: 9, headStaleBars: 2 })],
    ['VenueMarketClosedError', () => new VenueMarketClosedError({ venue: exchange, coin: key, symbol, source: 'status', venueCode: 25, venueMessage: null })],
    ['TradFiSymbolUnsupportedOnVenueError', () => new TradFiSymbolUnsupportedOnVenueError(key, exchange, ['HL'], '2026-12-23')],
    ['VenueSymbolRefusedError', () => new VenueSymbolRefusedError('BYBIT', 10001, `Bybit: ${symbol} is invalid`)],
    ['Error', () => new Error(`BingX: kline returned non-OK envelope (code=109425 msg=${symbol} not exist), key ${key}.`)],
  ];
  it.each(classes)('%s: class and fields kept, no code left', async (_name, make) => {
    const err = make();
    const before = JSON.stringify([err.message, err.stack, Object.getOwnPropertyDescriptors(err)]);
    const left = await leaves(err) as Error & { coin?: string };
    expect(left).not.toBe(err);
    expect(left).toBeInstanceOf(Object.getPrototypeOf(err).constructor);
    expect(left.message).not.toContain(key);
    expect(left.message).toMatch(/\bCL\b/);
    expect(left.stack).toContain(left.message);
    if ('coin' in err) expect(left.coin).toBe('CL');
    const { message: _m, stack: _s, coin: _c, ...fields } = Object.getOwnPropertyDescriptors(err) as Record<string, PropertyDescriptor>;
    const { message: _m2, stack: _s2, coin: _c2, ...kept } = Object.getOwnPropertyDescriptors(left) as Record<string, PropertyDescriptor>;
    expect(kept).toEqual(fields);
    expect(JSON.stringify([err.message, err.stack, Object.getOwnPropertyDescriptors(err)]), 'the original').toBe(before);
  });

  it('says the usual name on each side of a text, and leaves other words alone', async () => {
    const say = async (text: string): Promise<string> => (await leaves(new Error(text)) as Error).message;
    expect(await say(`${key} on BINGX, ${symbol}: X${key}`)).toBe(`CL on BINGX, CL: X${key}`);
    expect(await say(`${key}`)).toBe('CL');
  });

  it('gives an error the exchange adapter keeps the same way twice, and never changes it', async () => {
    const kept = new VenueMarketClosedError({ venue: exchange, coin: key, symbol, source: 'status', venueCode: 25, venueMessage: null });
    const message = kept.message;
    const [first, second] = [await leaves(kept), await leaves(kept)] as Error[];
    expect([first.message, kept.message, kept.coin]).toEqual([second.message, message, key]);
  });

  it('lets an error without the code, and anything that is no error, through untouched', async () => {
    const untouched = [
      new TierLimitReachedError({ currentUsage: 1, monthlyLimit: 1, tier: 'free', suggestedUpgradeUrl: 'https://example.com' } as never),
      new TimeframeUnservedError({ exchange, timeframe, servedTimeframes: [] }),
      new UpstreamRateLimitError('BingX', 7),
      'text',
      undefined,
    ];
    for (const err of untouched) expect(await leaves(err)).toBe(err);
  });

  it('gives the answer when nothing fails', async () => {
    expect(await answering([oil], async () => 7)).toBe(7);
  });

  it('asked by its own name, a contract without one keeps its text', async () => {
    const bare = (await coinNames()).contract('BINGX', 'NCSKSTXX2USD');
    const err = new Error(`${bare.symbol} not exist`);
    await expect(answering([bare], () => Promise.reject(err))).rejects.toBe(err);
  });
});

describe('text as a name', () => {
  it('is the same text', () => {
    const read: NameRow['name'] = asCoinName('CL');
    expect(read).toBe('CL');
  });
});
