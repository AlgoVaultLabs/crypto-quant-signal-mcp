/**
 * coin-names-api.test.ts — the tables of names the Telegram bot reads (OPS-COIN-NAMES-W4).
 *
 * The bot stores what a direct call was asked with before the names, shows usual names, and has no look-up rule of its
 * own. `stored` and `shown` below are all it does with the tables.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** One test stores runs of its own: SQLite, on the Postgres lane too. */
const sharedDatabase = vi.hoisted(() => {
  const url = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  return url;
});
const reads = vi.hoisted(() => ({ runs: 0, names: 0 }));
vi.mock('../../src/lib/coin-name-store.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/coin-name-store.js')>();
  return {
    ...real,
    lastRunAt: () => { reads.runs += 1; return real.lastRunAt(); },
    loadNames: () => { reads.names += 1; return real.loadNames(); },
  };
});

import { venueNativeName } from '../../src/lib/asset-class-detection.js';
import { _useCoinNamesForTest, coinNames } from '../../src/lib/coin-name-edge.js';
import { createCoinNameTables, recordRun, storeNames } from '../../src/lib/coin-name-store.js';
import type { StoredName } from '../../src/lib/coin-name-store.js';
import { registerCoinNamesRoutes } from '../../src/lib/coin-names-api.js';
import { NameBook, nameContracts } from '../../src/lib/coin-names.js';
import type { ContractFacts } from '../../src/lib/coin-names.js';
import { closeDb } from '../../src/lib/performance-db.js';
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

const KEY = 'a-key-of-this-test-only';
const RAN_AT = Date.parse('2026-12-23T04:07:11Z');
const home = mkdtempSync(path.join(os.tmpdir(), 'coin-names-api-'));

let DAY: StoredName[];
let server: http.Server;
beforeAll(async () => {
  process.env.PERFORMANCE_DB_PATH = path.join(home, 'performance.db');
  DAY = recordedNames();
  const app = express();
  registerCoinNamesRoutes(app);
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
});
afterAll(async () => {
  await new Promise((resolve) => { server.close(resolve); });
  closeDb();
  delete process.env.PERFORMANCE_DB_PATH;
  if (sharedDatabase !== undefined) process.env.DATABASE_URL = sharedDatabase;
  rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  vi.stubEnv('BOT_INTERNAL_BYPASS_ENABLED', 'true');
  vi.stubEnv('ALGOVAULT_INTERNAL_BYPASS_KEY', KEY);
  vi.stubEnv('COIN_NAMES', 'on');
  _useCoinNamesForTest(DAY, RAN_AT);
  Object.assign(reads, { runs: 0, names: 0 });
});
afterEach(() => {
  _useCoinNamesForTest(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

interface Answer { status: number; headers: http.IncomingHttpHeaders; text: string }
/** `fetch` adds a `no-cache` of its own to a conditional request, and no server answers that with a 304. */
const get = (headers: http.OutgoingHttpHeaders = { 'x-algovault-internal-key': KEY }): Promise<Answer> => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, path: '/api/bot/coin-names', headers }, (res) => {
    const chunks: Buffer[] = [];
    res.on('data', (chunk: Buffer) => chunks.push(chunk));
    res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
  }).on('error', reject);
});

interface Tables { on: true; hour: string; list: string[]; names: Record<string, Record<string, string>>; texts: Record<string, Record<string, string>> }
const tables = async (): Promise<Tables> => JSON.parse((await get()).text) as Tables;
const entries = (table: Record<string, Record<string, string>>): number =>
  Object.values(table).reduce((sum, of) => sum + Object.keys(of).length, 0);

// ── All the bot does ──
const stored = (t: Tables, word: string, exchange: string): string => t.texts[exchange]?.[word] ?? word;
const shown = (t: Tables, text: string, exchange: string): string =>
  t.names[exchange]?.[text] ?? t.names[exchange]?.[stored(t, text, exchange)] ?? stored(t, text, exchange);

/** A contract that isn't in the fixture. */
const made = (row: Partial<StoredName> & Pick<StoredName, 'key'>): StoredName => ({
  ...DAY[0], exchange: 'BYBIT', symbol: `${row.key}USDT`, call: row.key, former: [], listed: [], name: row.key, assetName: row.name ?? row.key,
  asset: `made ${row.key}`, kind: 'coin', unit: 1, base: row.key, display: null, assetClass: null, namedHour: 1, leftHour: null, ...row,
});

describe('GET /api/bot/coin-names: who may read it', () => {
  it.each<[string, () => http.OutgoingHttpHeaders, number, string]>([
    ['no key', () => ({}), 401, 'unauthorized'],
    ['a wrong key', () => ({ 'x-algovault-internal-key': `${KEY}x` }), 401, 'unauthorized'],
    ['the bypass is off', () => { vi.stubEnv('BOT_INTERNAL_BYPASS_ENABLED', 'false'); return { 'x-algovault-internal-key': KEY }; }, 403, 'bot_internal_bypass_disabled'],
    ['the server has no usable key', () => { vi.stubEnv('ALGOVAULT_INTERNAL_BYPASS_KEY', 'short'); return { 'x-algovault-internal-key': 'short' }; }, 403, 'bot_internal_bypass_misconfigured'],
  ])('%s', async (_who, arrange, status, error) => {
    _useCoinNamesForTest(null); // a look-up would now read the tables
    const answer = await get(arrange());
    expect([answer.status, JSON.parse(answer.text)]).toEqual([status, { error }]);
    expect(reads).toEqual({ runs: 0, names: 0 });
  });

  it('stands beside the other routes of the bot', () => {
    const index = readFileSync(path.join(ROOT, 'src/index.ts'), 'utf8');
    expect(index).toMatch(/\n {2}registerEntitlementRoutes\(app\);\n(?: {2}\/\/.*\n)* {2}registerCoinNamesRoutes\(app\);\n/);
  });
});

describe('without names', () => {
  it('switched off: says so and reads nothing', async () => {
    vi.stubEnv('COIN_NAMES', 'off');
    _useCoinNamesForTest(null);
    const { status, headers, text } = await get();
    expect([status, text, headers['cache-control']]).toEqual([200, '{"on":false}', 'no-store']);
    expect(reads).toEqual({ runs: 0, names: 0 });
  });

  it('switched on, but no run to read: no table, so the bot keeps the one it has (OPS-COIN-NAMES-W6)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    _useCoinNamesForTest(null); // this database has no tables yet
    const { status, headers, text } = await get();
    expect([status, JSON.parse(text), headers['cache-control']]).toEqual([503, { error: 'names_not_read_yet' }, 'no-store']);
    expect((await get({})).status).toBe(401); // without the key nobody learns it
  });
});

describe('the tables of the recorded day (AC5)', () => {
  it('every word on every exchange: its text, read back, is the contract the look-up gives', { timeout: 60_000 }, async () => {
    const t = await tables();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined); // `find` logs what has no name
    const names = await coinNames();
    const exchanges = [...new Set(DAY.map((row) => row.exchange))] as ExchangeId[];
    const words = new Set([...t.list, ...DAY.flatMap((row) => [row.key, row.call.toUpperCase()])]);
    const calls = new Map(DAY.map((row) => [`${row.exchange} ${row.symbol}`, row.call.toUpperCase()]));
    const wrong: unknown[] = [];
    let right = 0;
    for (const exchange of exchanges) {
      for (const word of words) {
        const meant = names.find(exchange, word);
        const text = stored(t, word, exchange);
        const expected = meant.named ? [calls.get(`${exchange} ${meant.symbol}`), meant.name] : [word, word];
        if (text !== expected[0] || shown(t, text, exchange) !== expected[1]) wrong.push([exchange, word, text, shown(t, text, exchange), expected]);
        else if (meant.named) right += 1;
      }
    }
    expect(wrong).toEqual([]);
    expect(right).toBeGreaterThan(19_000);
  });

  it('holds only what differs, and each usual name once, sorted', async () => {
    const t = await tables();
    expect(Object.keys(t)).toEqual(['on', 'hour', 'list', 'names', 'texts']);
    expect([t.on, t.hour]).toEqual([true, '2026-12-23T04:00:00Z']);
    expect(t.list).toEqual([...new Set(t.list)].sort());
    for (const table of [t.names, t.texts]) {
      for (const of of Object.values(table)) expect(Object.entries(of).filter(([from, to]) => from === to)).toEqual([]);
    }
    const reached = DAY.filter((row) => [null, row.symbol].includes(venueNativeName(row.exchange as ExchangeId, row.key)) && row.name !== null);
    expect(new Set(t.list)).toEqual(new Set(reached.flatMap((row) => [row.name, row.assetName])));
    // Two are assets that no contract is named after.
    expect(t.list.filter((name) => !reached.some((row) => row.name === name))).toEqual(['BABYDOGE', 'REKT']);
    expect([t.list.length, entries(t.names), entries(t.texts)]).toEqual([1762, 1474, 8404]);
  });

  it('a text stored before the switch keeps the contract it reached then', async () => {
    const t = await tables();
    const moved: [string, string, string, string][] = [
      ['BINGX', 'GOLD', 'XAUT', 'GOLD'], ['MEXC', 'GOLD', 'XAUT', 'GOLD'], ['BYBIT', 'ON', 'ONSTOCK', 'ON'],
      ['OKX', 'QNT', 'QNTX', 'QNT'], ['BITGET', 'CAT', 'CATSTOCK', '1000CAT'],
    ];
    for (const [exchange, text, then, now] of moved) {
      expect([exchange, text, shown(t, text, exchange)]).toEqual([exchange, text, then]);
      expect([exchange, text, shown(t, stored(t, text, exchange), exchange)]).toEqual([exchange, text, now]);
    }
  });

  it('a contract its own key does not reach is in no table, the one the key does reach is', async () => {
    const t = await tables();
    expect(shown(t, 'CAT', 'BINANCE')).toBe('1000CAT');
    expect(Object.values(t.names.BINANCE)).not.toContain('CATSTOCK');
  });
});

describe('contracts the recorded day does not hold', () => {
  const read = async (...rows: StoredName[]): Promise<Tables> => {
    _useCoinNamesForTest(rows, RAN_AT);
    return tables();
  };

  it('one that left its exchange keeps the name of its old texts, and is no word to type', async () => {
    const t = await read(made({ key: 'AA' }), made({ key: 'OLD1', name: 'OLDER', leftHour: 5 }));
    expect([t.list, t.names, t.texts]).toEqual([['AA'], { BYBIT: { OLD1: 'OLDER' } }, { BYBIT: {} }]);
  });

  it.each<[string, Parameters<typeof made>[0], Parameters<typeof made>[0]]>([
    ['one\'s key, the other\'s call', { key: 'SAME' }, { key: 'OTHER', call: 'SAME' }],
    ['one\'s key, the other\'s former name', { key: 'SAME' }, { key: 'OTHER', former: ['SAME'] }],
    ['one\'s call, the other\'s former name', { key: 'FIRST', call: 'SAME' }, { key: 'OTHER', former: ['SAME'] }],
    ['a listed one\'s call, the key of one that left', { key: 'FIRST', call: 'SAME' }, { key: 'SAME', leftHour: 5 }],
    ['the key of one that left, a listed one\'s former name', { key: 'SAME', leftHour: 5 }, { key: 'OTHER', former: ['SAME'] }],
  ])('two with one old text: %s', async (_what, first, second) => {
    const [a, b] = [made({ ...first, name: 'ALPHA' }), made({ ...second, name: 'BETA' })];
    for (const rows of [[a, b], [b, a]]) expect((await read(...rows)).names.BYBIT.SAME).toBe('ALPHA');
  });

  it('a nameless one is in no table', async () => {
    const t = await read(made({ key: 'CODE1', call: 'CODE', name: null, assetName: null }), made({ key: 'OTHER', name: 'BETA' }));
    expect([t.list, t.names, t.texts]).toEqual([['BETA'], { BYBIT: { OTHER: 'BETA' } }, { BYBIT: { BETA: 'OTHER' } }]);
  });
});

describe('one table a run', () => {
  it('built once, and an unchanged one answers 304', async () => {
    const find = vi.spyOn(NameBook.prototype, 'find');
    const first = await get();
    expect([first.status, first.headers['cache-control'], first.headers['content-type']])
      .toEqual([200, 'no-store', 'application/json; charset=utf-8']);
    const built = find.mock.calls.length;
    expect(built).toBeGreaterThan(0);
    const again = await get({ 'x-algovault-internal-key': KEY, 'if-none-match': first.headers.etag });
    expect([again.status, again.text, again.headers.etag]).toEqual([304, '', first.headers.etag]);
    expect((await get()).text).toBe(first.text);
    expect(find.mock.calls.length).toBe(built);
    // Without the key nobody learns whether the table changed.
    expect((await get({ 'if-none-match': first.headers.etag })).status).toBe(401);
  });

  it('a new run answers the old tag with a new table', async () => {
    _useCoinNamesForTest(null);
    vi.useFakeTimers({ toFake: ['Date'], now: RAN_AT + 60_000 });
    const run = (ranAt: number): Promise<unknown> => recordRun({
      ranAt, hour: Math.floor(ranAt / 3_600_000), contracts: 1, assets: 1, nameless: 0, changed: 0, added: 0, gone: 0, unread: 0,
      closesRead: 0, fromTable: [], log: [], ruleMs: 0,
    });
    createCoinNameTables();
    const before = [made({ key: 'QNT', name: 'QNTX' })];
    await storeNames([], before);
    await run(RAN_AT);
    const first = await get();
    expect(JSON.parse(first.text)).toEqual({ on: true, hour: '2026-12-23T04:00:00Z', list: ['QNTX'], names: { BYBIT: { QNT: 'QNTX' } }, texts: { BYBIT: { QNTX: 'QNT' } } });

    await storeNames(before, [made({ key: 'QNT', name: 'QNTSTOCK', former: ['QNTX'] })]);
    await run(RAN_AT + 3_600_000);
    vi.setSystemTime(RAN_AT + 3_660_000);
    const tag = { 'x-algovault-internal-key': KEY, 'if-none-match': first.headers.etag };
    await get(tag); // this read finds the new run, and may still answer with the old one
    await vi.waitFor(async () => expect((await get(tag)).status).toBe(200));
    const { hour, names } = await tables();
    expect([hour, names]).toEqual(['2026-12-23T05:00:00Z', { BYBIT: { QNT: 'QNTSTOCK', QNTX: 'QNTSTOCK' } }]);
  });
});
