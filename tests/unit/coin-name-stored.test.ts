/**
 * coin-name-stored.test.ts — what a stored call was about: its contract's usual name and its asset's
 * (OPS-COIN-NAMES-PROOF-W1 CH1).
 *
 * The recorded day is W1's fixture, named as the hourly job names it. The stored calls are the public record of that day,
 * `/api/performance-public` as it answered on 2026-12-23: 1,860,847 calls under 3,039 recorded names.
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

import {
  _clearAssetClassCache, _loadVenueRecordsForTest, _setDetectorsForTest, venueNativeName, venueRecord, warmAssetClasses,
} from '../../src/lib/asset-class-detection.js';
import { _useCoinNamesForTest, coinNames } from '../../src/lib/coin-name-edge.js';
import type { CoinNames } from '../../src/lib/coin-name-edge.js';
import type { StoredName } from '../../src/lib/coin-name-store.js';
import { nameContracts } from '../../src/lib/coin-names.js';
import type { ContractFacts } from '../../src/lib/coin-names.js';
import { COIN_RE } from '../../src/lib/coin-identity.js';
import type { FieldVenue } from '../../src/lib/market-sessions-constants.js';
import { OLD_COIN_NAMES, OLD_KINDS } from '../../src/lib/old-coin-names.js';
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
  return nameContracts({ hour: packed.hour, contracts, closes }).rows
    .map((r) => ({ ...r, base: r.key, display: [], assetClass: null, namedHour: packed.hour, leftHour: null }));
}

/** A row of its own asset under the symbol its exchange's adapter asks for; `more` changes it. */
const row = (exchange: ExchangeId, key: string, name: string | null, more: Partial<StoredName> = {}): StoredName => {
  const symbol = more.symbol ?? venueNativeName(exchange, key) ?? key;
  return {
    exchange, symbol, key, call: key, name, asset: `${exchange}:${symbol}`, assetName: name, unit: 1, kind: 'stock', linked: false,
    misses: 0, listed: [], former: [], base: key, display: [], assetClass: null, namedHour: 1, leftHour: null, ...more,
  };
};
const view = async (...rows: StoredName[]): Promise<CoinNames> => {
  _useCoinNamesForTest(rows);
  return coinNames();
};
/** [the contract's name, the asset's]. */
const told = (names: CoinNames, exchange: ExchangeId, coin: string): string[] => {
  const { name, asset } = names.stored(exchange, coin);
  return [name, asset];
};

const CODE = /^NC(CO|SK|SI|FX)/;
/** What each exchange says its contracts are, as recorded: `BB` is a stock on OKX, a coin on Binance. */
const { venues: CENSUS } = JSON.parse(readFileSync(path.join(ROOT, 'tests/fixtures/asset-class-census.json'), 'utf8'));

let DAY: StoredName[];
beforeAll(() => { DAY = recordedNames(); });
beforeEach(() => {
  vi.stubEnv('COIN_NAMES', 'on');
  store.lastRunAt.mockReset();
  store.loadNames.mockReset();
});
afterEach(() => {
  _useCoinNamesForTest(null);
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the public record of the recorded day', () => {
  it('gives every recorded name a usual one, and shows no code (AC 1.1)', async () => {
    const record = fixture<{
      byAsset: Record<string, { count: number }>;
      byExchange: Record<string, { byAsset: Record<string, { count: number }> }>;
    }>('performance-public');
    const listed = Object.entries(record.byExchange)
      .flatMap(([exchange, { byAsset }]) => Object.entries(byAsset).map(([coin, { count }]) => ({ exchange, coin, count })));
    // Calls on an exchange the answer doesn't list. EdgeX is one, and the job names none of its contracts.
    const onListed = new Map<string, number>();
    for (const { coin, count } of listed) onListed.set(coin, (onListed.get(coin) ?? 0) + count);
    const elsewhere = Object.entries(record.byAsset)
      .filter(([coin, { count }]) => count > (onListed.get(coin) ?? 0)).map(([coin]) => ({ exchange: 'EDGEX', coin }));
    expect([listed.length, elsewhere.length]).toEqual([11_140, 225]);

    const names = await view(...DAY);
    const answers = [...listed, ...elsewhere].map(({ exchange, coin }) => {
      const { name, asset } = names.stored(exchange as ExchangeId, coin);
      return { exchange, coin, name, asset };
    });
    expect(answers.filter(({ name, asset }) => !name || !asset)).toEqual([]);
    expect(answers.filter(({ name, asset }) => CODE.test(name) || CODE.test(asset))).toEqual([]);
    // Two coins were recorded in Chinese and never listed under a name in our letters.
    const unreadable = answers.filter(({ name, asset }) => !COIN_RE.test(name) || !COIN_RE.test(asset));
    expect(unreadable.map(({ exchange, coin }) => `${exchange} ${coin}`).sort()).toEqual(['GATE 牛逼', 'GATE 草根文化', 'XT 牛逼']);
  });

  it('knows oil by a code, the coin CAT from Caterpillar, and a stock whose contract has no name of its own (AC 1.2)', async () => {
    const names = await view(...DAY);
    expect(told(names, 'BINGX', 'NCCO1OILWTI2USD')).toEqual(['CL', 'CL']);
    expect(told(names, 'BINANCE', 'CAT')).toEqual(['1000CAT', 'CAT']);
    expect(told(names, 'BITGET', 'CAT')).toEqual(['CATSTOCK', 'CATSTOCK']);
    expect(told(names, 'BINGX', 'NCSKSTXX2USD')).toEqual(['STXX', 'STXX']);
  });
});

describe('where the name comes from, in this order', () => {
  it('first the contract its adapter asks for, listed or not', async () => {
    const stock = row('BINANCE', 'CAT', 'CATSTOCK', { symbol: 'CATUSDT' });
    const coin = row('BINANCE', '1000CAT', '1000CAT', { assetName: 'CAT', unit: 1000, kind: 'coin' });
    expect(coin.symbol).toBe('1000CATUSDT');
    expect(told(await view(stock, coin), 'BINANCE', 'CAT')).toEqual(['1000CAT', 'CAT']);
    expect(told(await view(stock, { ...coin, leftHour: 9 }), 'BINANCE', 'CAT')).toEqual(['1000CAT', 'CAT']);
  });

  it("then the row with that key, but not one that its key doesn't reach", async () => {
    // Hyperliquid's list decides which contract a key means, so its adapter gives no symbol.
    const names = await view(row('HL', 'STX', 'STXSTOCK', { symbol: 'xyz:STX' }), row('BINANCE', 'CAT', 'CATSTOCK', { symbol: 'CATUSDT' }));
    expect(told(names, 'HL', 'STX')).toEqual(['STXSTOCK', 'STXSTOCK']);
    expect(told(names, 'BINANCE', 'CAT')).toEqual(['CAT', 'CAT']);
  });

  it('a contract that left its exchange still names its key (AC 1.3)', async () => {
    const names = await view(
      row('HL', 'OLD', '1000OLDCO', { symbol: 'xyz:OLD', assetName: 'OLDCO', leftHour: 9 }), row('BINGX', 'NCSKGONE2USD', 'GONE', { leftHour: 9 }),
    );
    expect(names.assetOf('HL', 'OLD')).toBeNull();
    expect(told(names, 'HL', 'OLD')).toEqual(['1000OLDCO', 'OLDCO']);
    expect(told(names, 'BINGX', 'NCSKGONE2USD')).toEqual(['GONE', 'GONE']);
  });

  it('prefers the listed contract when one that left had the same key', async () => {
    const names = await view(row('HL', 'ABC', 'ABCSTOCK', { symbol: 'xyz:ABC', leftHour: 9 }), row('HL', 'ABC', 'ABC', { symbol: 'flx:ABC' }));
    expect(told(names, 'HL', 'ABC')).toEqual(['ABC', 'ABC']);
  });

  it('then the list of contracts that were gone before the first run, and a row wins over it', async () => {
    expect(OLD_COIN_NAMES.get('BINGX NCSKLMT2USD')).toBe('LMT');
    expect(told(await view(row('HL', 'BTC', 'BTC')), 'BINGX', 'NCSKLMT2USD')).toEqual(['LMT', 'LMT']);
    expect(told(await view(row('BINGX', 'NCSKLMT2USD', 'LOCKHEED')), 'BINGX', 'NCSKLMT2USD')).toEqual(['LOCKHEED', 'LOCKHEED']);
    // Its list is its own: the same text elsewhere stays.
    expect(told(await view(row('HL', 'BTC', 'BTC')), 'GATE', 'NCSKLMT2USD')).toEqual(['NCSKLMT2USD', 'NCSKLMT2USD']);
  });

  it('else the recorded text, whatever it is', async () => {
    const names = await view(row('HL', 'BTC', 'BTC', { kind: 'coin' }));
    expect(told(names, 'EDGEX', 'NOSUCH')).toEqual(['NOSUCH', 'NOSUCH']);
    expect(told(names, 'HTX', 'constructor')).toEqual(['constructor', 'constructor']);
    expect(told(names, 'NOSUCHPLACE' as ExchangeId, 'BTC')).toEqual(['BTC', 'BTC']);
  });

  it("a contract without a name of its own gives its asset's, and one whose asset has none the recorded text", async () => {
    const names = await view(row('BINGX', 'NCSKSTXX2USD', null, { assetName: 'STXX' }), row('WEEX', 'NEWCO', null));
    expect(told(names, 'BINGX', 'NCSKSTXX2USD')).toEqual(['STXX', 'STXX']);
    expect(told(names, 'WEEX', 'NEWCO')).toEqual(['NEWCO', 'NEWCO']);
  });
});

describe('the asset of a call without a row', () => {
  const pepe = row('BYBIT', '1000PEPE', '1000PEPE', { assetName: 'PEPE', unit: 1000, kind: 'coin' });

  it('is the one that has this text as a contract\'s name, listed or not', async () => {
    expect(told(await view(pepe), 'EDGEX', '1000PEPE')).toEqual(['1000PEPE', 'PEPE']);
    expect(told(await view({ ...pepe, leftHour: 9 }), 'EDGEX', '1000PEPE')).toEqual(['1000PEPE', 'PEPE']);
  });

  it('is found by the old name for a contract of the old list', async () => {
    const names = await view(row('KUCOIN', 'LMT', 'LMT', { assetName: 'LOCKHEED' }));
    expect(told(names, 'BINGX', 'NCSKLMT2USD')).toEqual(['LMT', 'LOCKHEED']);
  });

  it("is the text when two assets have it as a contract's name, however many contracts, or none", async () => {
    const other = row('XT', '1000PEPE', '1000PEPE', { assetName: 'PEPECASH', kind: 'coin' });
    const third = row('GATE', '1000PEPE', '1000PEPE', { assetName: 'PEPE', kind: 'coin' });
    for (const rows of [[pepe, other], [other, pepe], [pepe, other, third]]) {
      expect(told(await view(...rows), 'EDGEX', '1000PEPE')).toEqual(['1000PEPE', '1000PEPE']);
    }
    expect(told(await view(pepe, third), 'EDGEX', '1000PEPE')).toEqual(['1000PEPE', 'PEPE']); // two contracts of one asset
    expect(told(await view(pepe), 'EDGEX', '10000PEPE')).toEqual(['10000PEPE', '10000PEPE']);
  });
});

describe('a call never joins a listed asset of the other side: a coin here, a stock, commodity or currency there', () => {
  afterEach(() => _clearAssetClassCache());
  const coin = (exchange: ExchangeId, key: string, name: string | null, more: Partial<StoredName> = {}): StoredName =>
    row(exchange, key, name, { kind: 'coin', ...more });

  it('a coin that is gone has a name of its own beside the stock that is called so today', async () => {
    // On 2026-12-25 two exchanges list CME Group, and both once listed a coin CME.
    const names = await view(row('MEXC', 'CMESTOCK', 'CME'), row('BINGX', 'NCSKCME2USD', 'CME'));
    expect([told(names, 'MEXC', 'CME'), told(names, 'BINGX', 'CME')]).toEqual([['CMECOIN', 'CMECOIN'], ['CMECOIN', 'CMECOIN']]);
    expect([told(names, 'MEXC', 'CMESTOCK'), told(names, 'BINGX', 'NCSKCME2USD')]).toEqual([['CME', 'CME'], ['CME', 'CME']]);
  });

  it("and beside a stock that is listed under the coin's word later, though every exchange's list then says stock", async () => {
    // The coin AMP is gone from all three.
    _loadVenueRecordsForTest({ ...CENSUS, BINANCE: [...CENSUS.BINANCE, ['AMPUSDT', 'EQUITY']] });
    const names = await view(row('BINANCE', 'AMP', 'AMP'));
    for (const exchange of ['BINGX', 'MEXC', 'XT'] as const) expect(told(names, exchange, 'AMP')).toEqual(['AMPCOIN', 'AMPCOIN']);
  });

  it('so has a stock, a commodity or a currency that is gone beside a coin, by the closed list', async () => {
    _loadVenueRecordsForTest(CENSUS);
    const names = await view(
      ...['RGTI', 'OIL', 'GBP', 'TSLA'].map((key) => coin('GATE', key, key)), coin('BINANCE', '1000WBD', '1000WBD', { assetName: 'WBD', unit: 1000 }),
    );
    expect(told(names, 'KUCOIN', 'RGTI')).toEqual(['RGTISTOCK', 'RGTISTOCK']);
    expect(told(names, 'XT', 'OIL')).toEqual(['OILCOMMODITY', 'OILCOMMODITY']);
    expect(told(names, 'BITMART', 'GBP')).toEqual(['GBPFX', 'GBPFX']);
    expect(told(names, 'XT', 'TSLAX')).toEqual(['TSLASTOCK', 'TSLASTOCK']); // one of the old names
    expect(told(names, 'BITGET', 'WBD')).toEqual(['WBDSTOCK', 'WBDSTOCK']); // the coin is traded in lots of 1,000 only
    expect(told(names, 'EDGEX', 'RGTI')).toEqual(['RGTI', 'RGTI']); // not on the list, so nobody knows
  });

  it('a text that nobody recorded before the rows stays as it is, also beside a stock of its name (OPS-COIN-NAMES-W7)', async () => {
    const names = await view(row('BINANCE', 'TSLA', 'TSLA'), row('MEXC', 'CMESTOCK', 'CME'));
    // Two exchanges the job doesn't name, one the code doesn't know yet, and one whose contract is newer than the last run.
    for (const exchange of ['BITMART', 'EDGEX', 'NOSUCHPLACE', 'KUCOIN'] as ExchangeId[]) {
      expect([exchange, ...told(names, exchange, 'TSLA')]).toEqual([exchange, 'TSLA', 'TSLA']);
    }
    expect(told(names, 'MEXC', 'CME')).toEqual(['CMECOIN', 'CMECOIN']); // recorded, and a coin's
    expect(told(names, 'KUCOIN', 'CME')).toEqual(['CME', 'CME']); // recorded elsewhere only
  });

  it('so has a contract that left, by what it was itself; its lot stays in its name', async () => {
    const names = await view(
      row('BITGET', 'CAT', 'CAT'), coin('BINANCE', '1000CAT', '1000CAT', { assetName: 'CAT', unit: 1000, leftHour: 9 }),
      coin('GATE', 'BB', 'BB'), row('BINANCE', 'BB', 'BB', { leftHour: 9 }),
    );
    expect(told(names, 'BINANCE', 'CAT')).toEqual(['1000CATCOIN', 'CATCOIN']);
    expect(told(names, 'BINANCE', 'BB')).toEqual(['BBSTOCK', 'BBSTOCK']);
  });

  it.each<[string, StoredName[], string, string]>([
    ['an asset of its own side', [coin('GATE', 'PEPE', 'PEPE')], 'PEPE', 'PEPE'],
    ['an asset of its own side, though one of the other has the name too', [coin('GATE', 'CME', 'CME'), row('WEEX', 'CME', 'CME')], 'CME', 'CME'],
    ['an asset nobody knows the kind of', [row('GATE', 'CME', 'CME', { kind: '?' })], 'CME', 'CME'],
    ['a contract that left and nobody knew the kind of', [row('GATE', 'CME', 'CME'), row('MEXC', 'CME', 'CME', { kind: '?', leftHour: 9 })], 'CME', 'CME'],
    ['a contract of the old list beside its own asset', [row('GATE', 'GLXY', 'GLXY')], 'GLXYSTOCK', 'GLXY'],
    ['a listed contract without a name', [row('GATE', 'CME', 'CME'), coin('MEXC', 'CME', null)], 'CME', 'CME'],
    ['an asset that nobody lists any more', [row('GATE', 'CME', 'CME', { leftHour: 9 })], 'CME', 'CME'],
  ])('as before: %s', async (_what, rows, recorded, name) => {
    expect(told(await view(...rows), 'MEXC', recorded)).toEqual([name, name]);
  });

  // FLEX had left Bitget by 2026-12-25, and RGTI KuCoin. Of these calls only CME's were about something else than what is listed.
  type Read = { down?: readonly string[]; dropped?: string };
  it.each<[string, Read[]]>([
    ['a start with every list', [{}]],
    ["a start without Bitget's", [{ down: ['BITGET'] }]],
    ["a start without Hyperliquid's", [{ down: ['HL'] }]],
    ['a start without any', [{ down: Object.keys(CENSUS) }]],
    ["an hour later without Bitget's", [{}, { down: ['BITGET'] }]],
    ["an hour later without Hyperliquid's", [{}, { down: ['HL'] }]],
    ['an hour later, when Bitget lists RGTI no more', [{}, { dropped: 'BITGET RGTIUSDT' }]],
  ])('whatever the exchanges say of their contracts: %s', async (_what, reads) => {
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    let now: Read = {};
    _setDetectorsForTest(Object.fromEntries(Object.entries<[string, string][]>(CENSUS).map(([venue, list]) => [venue, async () => {
      if (now.down?.includes(venue)) throw new Error('down');
      const gone = ['BITGET FLEXUSDT', 'KUCOIN RGTIUSDTM', now.dropped];
      return list.filter(([symbol]) => !gone.includes(`${venue} ${symbol}`)).map(([symbol, tag]) => venueRecord(venue as FieldVenue, symbol, tag));
    }])));
    const start = Date.now();
    for (const [hour, read] of reads.entries()) {
      vi.spyOn(Date, 'now').mockReturnValue(start + hour * 61 * 60_000);
      now = read;
      await warmAssetClasses();
    }
    const names = await view(
      row('BINGX', 'NCSKFLEX2USD', 'FLEX'), row('GATE', 'FLEX', 'FLEX'), row('BINGX', 'NCSKRGTI2USD', 'RGTI'),
      row('BITGET', 'RGTI', 'RGTI', { leftHour: now.dropped ? 9 : null }),
      coin('HL', 'PURR', 'PURR'), row('BINGX', 'NCSKCME2USD', 'CME'), row('MEXC', 'CMESTOCK', 'CME'),
    );
    const calls: [ExchangeId, string][] = [['BITGET', 'FLEX'], ['KUCOIN', 'RGTI'], ['BINGX', 'PURR'], ['BINGX', 'CME'], ['MEXC', 'CME']];
    expect(calls.map(([exchange, recorded]) => names.stored(exchange, recorded).asset)).toEqual(['FLEX', 'RGTI', 'PURR', 'CMECOIN', 'CMECOIN']);
  });
});

describe('without names a call is what it was recorded as (AC 1.4)', () => {
  const asRecorded = async (): Promise<void> => {
    const names = await coinNames();
    expect(names.on).toBe(false);
    expect(told(names, 'BINGX', 'NCCO1OILWTI2USD')).toEqual(['NCCO1OILWTI2USD', 'NCCO1OILWTI2USD']);
    expect(told(names, 'BINGX', 'NCSKLMT2USD')).toEqual(['NCSKLMT2USD', 'NCSKLMT2USD']); // the old list counts for nothing
    expect(told(names, 'BINANCE', 'CAT')).toEqual(['CAT', 'CAT']);
  };

  it('COIN_NAMES=off reads nothing', async () => {
    vi.stubEnv('COIN_NAMES', 'off');
    await asRecorded();
    expect([store.lastRunAt, store.loadNames].map((read) => read.mock.calls.length)).toEqual([0, 0]);
  });

  it.each<[string, () => void]>([
    ['no table', () => store.lastRunAt.mockRejectedValue(new Error('no such table: coin_name_runs'))],
    ['no finished run', () => store.lastRunAt.mockResolvedValue(null)],
    ['no rows', () => { store.lastRunAt.mockResolvedValue(1); store.loadNames.mockResolvedValue([]); }],
    ['a failed read', () => { store.lastRunAt.mockResolvedValue(1); store.loadNames.mockRejectedValue(new Error('gone away')); }],
  ])('%s', async (_what, arrange) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    arrange();
    await asRecorded();
  });
});

describe('the contracts that were gone before the first run', () => {
  const entries = [...OLD_COIN_NAMES].map(([id, name]) => {
    const [exchange, recorded] = id.split(' ');
    return { exchange, recorded, name };
  });

  it('are 170, and never more: since the first run a contract that leaves keeps its row', () => {
    expect(entries).toHaveLength(170);
  });

  it('have a name we could have given today: readable, and no code', () => {
    expect(entries.filter(({ name }) => !COIN_RE.test(name) || CODE.test(name))).toEqual([]);
    expect(entries.filter(({ recorded, name }) => recorded === name)).toEqual([]);
  });

  it('have no contract on the recorded day, except one that left hours later', async () => {
    const symbols = new Set(DAY.map((r) => `${r.exchange} ${r.symbol}`));
    const keys = new Set(DAY.map((r) => `${r.exchange} ${r.key}`));
    const listed = entries.filter(({ exchange, recorded }) =>
      keys.has(`${exchange} ${recorded}`) || symbols.has(`${exchange} ${venueNativeName(exchange as ExchangeId, recorded)}`));
    expect(listed.map(({ recorded }) => recorded)).toEqual(['NCSKIRE2USD']);
  });
});

describe('what the texts of before the first run were that have no row', () => {
  const texts = [...OLD_KINDS].map(([id, kind]) => ({ id, exchange: id.split(' ')[0], recorded: id.split(' ')[1], kind }));

  it('1,435 were a coin and 338 were none, and never more', () => {
    const of = (kind: string) => texts.filter((text) => text.kind === kind).length;
    expect([texts.length, of('coin'), of('stock'), of('commodity'), of('currency')]).toEqual([1_773, 1_435, 318, 17, 3]);
  });

  it('BingX says it in its code', () => {
    const CLASS: Record<string, string> = { NCCO: 'commodity', NCSI: 'stock', NCSK: 'stock' };
    expect(texts.filter(({ exchange, recorded, kind }) => exchange === 'BINGX' && (CLASS[recorded.slice(0, 4)] ?? 'coin') !== kind)).toEqual([]);
  });

  it('each old name has its kind, and all but nine were no coin', () => {
    expect([...OLD_COIN_NAMES.keys()].filter((id) => !OLD_KINDS.has(id))).toEqual([]);
    expect([...OLD_COIN_NAMES.keys()].filter((id) => OLD_KINDS.get(id) === 'coin')).toEqual([
      'GATE 哈基米', 'GATE 我踏马来了', 'HTX 哈基米', 'HTX 币安人生', 'HTX 我踏马来了', 'MEXC RON', 'PHEMEX BEAM', 'PHEMEX LUNA2', 'PHEMEX RON',
    ]);
  });
});
