/**
 * coin-name-check.test.ts — the daily judge of the coin names (OPS-COIN-NAMES-W6 CH3).
 *
 * REAL: the script, the two tables of the names and the queue of webhooks in a SQLite of our own, the edge, the
 * exchanges' converters. STUBBED: what comes from outside: the exchanges' lists and prices, our public page, the wait.
 * Every fault is made in that world, never in the code under test.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { db, sharedDatabase } = vi.hoisted(() => {
  const url = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  process.env.PERFORMANCE_DB_PATH = ':memory:';
  return { sharedDatabase: url, db: { read: [] as string[], written: [] as string[], silent: '' } };
});
/** The real database. It notes every statement, and gives no answer about the table named in `silent`. */
vi.mock('../../src/lib/performance-db.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/performance-db.js')>();
  const noting = <A extends [string, ...unknown[]]>(run: (...args: A) => void) => (...args: A) => { db.written.push(args[0]); run(...args); };
  return {
    ...real,
    dbExec: noting(real.dbExec),
    dbRun: noting(real.dbRun),
    dbQuery: async (sql: string, params: unknown[] = []) => {
      (/^\s*SELECT/i.test(sql) ? db.read : db.written).push(sql);
      if (db.silent && sql.includes(db.silent)) throw new Error('the connection is gone');
      return real.dbQuery(sql, params);
    },
  };
});

import { venueNativeName } from '../../src/lib/asset-class-detection.js';
import { PROMOTED_VENUE_IDS } from '../../src/lib/capabilities.js';
import { _useCoinNamesForTest, COIN_NAMES_SINCE, coinNames } from '../../src/lib/coin-name-edge.js';
import type { CollectedFacts } from '../../src/lib/coin-name-facts.js';
import { createCoinNameTables, recordRun, storeNames } from '../../src/lib/coin-name-store.js';
import type { StoredName } from '../../src/lib/coin-name-store.js';
import { nameContracts } from '../../src/lib/coin-names.js';
import type { ContractFacts } from '../../src/lib/coin-names.js';
import { dbExec, dbQuery, dbRun } from '../../src/lib/performance-db.js';
import { NOT_YET, wayBack } from '../../src/lib/scan-name-reach.js';
import { isCode, judge, main, selfTest } from '../../src/scripts/coin-name-check.js';
import type { CheckRecord } from '../../src/scripts/coin-name-check.js';
import type { ExchangeId } from '../../src/types.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const fixture = <T>(name: string): T =>
  JSON.parse(gunzipSync(readFileSync(path.join(ROOT, 'tests/fixtures/coin-names', `${name}.json.gz`))).toString('utf8')) as T;

const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 28, 16, 24); // a Monday
const TODAY = '2026-12-28';
const daysAgo = (n: number): string => new Date(NOW - n * 24 * HOUR).toISOString().slice(0, 10);

// ── The planted world ──

type Exchange = (typeof PROMOTED_VENUE_IDS)[number];
interface Listed { exchange: Exchange; symbol: string; key: string; name: string | null; asset: string; price: number | null; unit: number; trades: boolean; row: boolean; more: Partial<StoredName> }

/** The exchange's own symbol of a coin. */
const symbolOf = (exchange: Exchange, coin: string): string => (exchange === 'HL' ? coin : venueNativeName(exchange, coin)!);
const contract = (exchange: Exchange, coin: string, more: Partial<Listed> = {}): Listed =>
  ({ exchange, symbol: symbolOf(exchange, coin), key: coin, name: coin, asset: coin, price: 100, unit: 1, trades: true, row: true, more: {}, ...more });

interface World {
  listed: Listed[];
  /** What was asked and gives no answer: `GATE list`, `GATE prices`, `GATE status`, `page`, a table's name. By the look it is silent up to. */
  silent: Record<string, number>;
  /** Exchanges whose first list has prices all the same: one of their two price lists answered. */
  half: Exchange[];
  page: { byAsset: object; byExchange: object; byTier: object; recentSignals: object[] } | null;
  last: unknown;
  bot: string[] | null;
  events: Array<{ data: object; at?: number }>;
  ranAt: number | null;
  /** `EXCHANGE|key` to the contract a call for it reads, where that isn't the converter's answer. */
  leads: Record<string, string>;
  /** `EXCHANGE|key` of the calls whose way back gives no answer. */
  lost: string[];
  now: number;
  /** Milliseconds an answer takes, by what was asked and the look: `lists 1`, `GATE status 1`, `HL|BTC`. Any entry puts the clock in our hands. */
  slow: Record<string, number>;
}
const NEVER = 24 * HOUR;

const botLine = (unnamed: string[], more = 0): string =>
  `2026-12-28 06:20:15,321 INFO algovault_bot.coin_names {"event": "coin_names_shown", "shown": 4, "unnamed": ${JSON.stringify(unnamed)}, "unnamed_more": ${more}}`;
const publicPage = (more: string[] = []) => ({
  byAsset: { BTC: {}, ETH: {} },
  byExchange: { GATE: { byAsset: { BTC: {} } }, HL: { byAsset: { ETH: {} } } },
  byTier: { tier1: { assets: ['BTC', 'ETH'] } },
  recentSignals: [...more, 'BTC'].map((name) => ({ name, coin: 'NCSKNOTASKED2USD' })),
});

/** Nine, so that one more without a name is 1 in 10. */
const COINS = ['BTC', 'ETH', 'SOL', 'XRP', 'ADA', 'LTC', 'BCH', 'LINK', 'AVAX'];
/** Fifteen exchanges that all list the nine coins, and nothing wrong. */
const wellWorld = (): World => ({
  listed: PROMOTED_VENUE_IDS.flatMap((exchange) => COINS.map((coin) => contract(exchange, coin))),
  silent: {}, half: [], page: publicPage(), last: null, bot: [botLine([]), `[2026-12-28 12:03:09] INFO algovault_bot.coin_names: {"shown": 3, "unnamed": [], "unnamed_more": 0}`],
  events: [{ data: { type: 'trade_call', coin: 'NCSKNVDA2USD', name: 'BTC' } }, { data: { type: 'scan_digest', calls: [{ coin: 'ETH' }] } }, { data: { type: 'scan_digest', calls: [] } }],
  ranAt: NOW - 44 * 60_000, leads: {}, lost: [], now: NOW, slow: {},
});

const rowOf = ({ exchange, symbol, key, name, asset, unit, more }: Listed): StoredName => ({
  exchange, symbol, key, call: key, name, asset: `HL:${asset}`, assetName: name && asset, unit, kind: 'coin', linked: false, misses: 0, listed: [],
  former: [], base: key, display: [], assetClass: null, namedHour: name && 1, leftHour: null, ...more,
});

let waits: number[];
interface Said { code: number; record: CheckRecord | null; lines: string[] }

async function check(planted: (w: World) => void = () => {}): Promise<Said> {
  const w = wellWorld();
  planted(w);
  db.silent = '';
  _useCoinNamesForTest(null); // each run is a process of its own
  for (const table of ['coin_names', 'coin_name_runs', 'webhook_deliveries']) dbExec(`DELETE FROM ${table}`);
  await storeNames([], w.listed.filter((c) => c.row).map(rowOf));
  if (w.ranAt !== null) await recordRun({ ranAt: w.ranAt, hour: 1, contracts: 1, assets: 1, nameless: 0, changed: 0, added: 0, gone: 0, unread: 0, closesRead: 0, fromTable: [], log: [], ruleMs: 0 });
  w.events.forEach(({ data, at = w.now - HOUR }, i) => dbRun(
    'INSERT INTO webhook_deliveries (subscription_id, event_id, event_type, event_data, created_at) VALUES (?, ?, ?, ?, ?)', 1, `e${i}`, 'x', JSON.stringify(data), Math.floor(at / 1000)));
  Object.assign(db, { read: [], written: [] });

  let look = 1;
  const isSilent = (what: string): boolean => (w.silent[what] ?? 0) >= look;
  const hush = (): void => { db.silent = ['coin_names', 'coin_name_runs', 'webhook_deliveries'].find(isSilent) ?? ''; };
  hush();
  const clock = Object.keys(w.slow).length > 0;
  if (clock) vi.useRealTimers().useFakeTimers({ now: w.now });
  vi.setSystemTime(w.now);
  const takes = async (what: string): Promise<void> => { if (w.slow[what]) await new Promise((resolve) => { setTimeout(resolve, w.slow[what]); }); };
  waits = [];
  vi.stubGlobal('fetch', async (url: string) => {
    if (String(url) !== 'https://algovault.com/api/performance-public') throw new Error(`asked ${url}`);
    return new Response(JSON.stringify(w.page), { status: isSilent('page') ? 503 : 200 });
  });
  const lines: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const run = main(['--check'], {
    stdin: () => JSON.stringify({ last: w.last, bot: w.bot }),
    sleep: async (ms) => { if (ms === 180_000) { waits.push(ms); look++; hush(); } vi.setSystemTime(Date.now() + ms); },
    facts: async (): Promise<CollectedFacts> => {
      const nth = look;
      await takes(`lists ${nth}`);
      const [lists, prices] = ['list', 'prices'].map((what) => new Set(PROMOTED_VENUE_IDS.filter((e) => !isSilent(`${e} ${what}`))));
      const contracts = w.listed.filter((c) => lists.has(c.exchange)).map((c): ContractFacts => ({
        exchange: c.exchange, symbol: c.symbol, base: c.key, key: c.key, call: c.key, display: [], price: prices.has(c.exchange) || (nth === 1 && w.half.includes(c.exchange)) ? c.price : null, assetClass: null,
      }));
      return { contracts, lists, prices, classes: new Set(), classLists: null as never, failures: new Map([['WEEX', 'classes: no list']]) };
    },
    trades: async (exchange) => {
      await takes(`${exchange} status ${look}`);
      if (isSilent(`${exchange} status`)) throw new Error('no answer');
      return (symbol) => w.listed.some((c) => c.exchange === exchange && c.symbol === symbol && c.trades);
    },
    back: async (exchange, name) => {
      await takes(`${exchange}|${name}`);
      if (w.lost.includes(`${exchange}|${name}`)) throw new Error('no answer');
      return w.leads[`${exchange}|${name}`] ?? (exchange === 'HL' ? name : wayBack(exchange, name));
    },
  });
  if (clock) await vi.advanceTimersByTimeAsync(15 * 60_000 - 1);
  const code = await run;
  const kept = lines.filter((line) => line.startsWith('COIN_NAME_CHECK_RECORD='));
  expect(kept.length).toBeLessThanOrEqual(1);
  return { code, lines, record: kept.length === 1 ? JSON.parse(kept[0].slice('COIN_NAME_CHECK_RECORD='.length)) as CheckRecord : null };
}

/** All a record says that a clean one doesn't: its verdict, the counts above 0, the page's keys and what is unread. */
function told({ code, record, lines }: Said): string {
  const r = record!;
  expect(lines.at(-1)).toBe(`COIN_NAME_CHECK_VERDICT=${r.verdict}`);
  expect(code).toBe({ PASS: 0, FAIL: 1, INDETERMINATE: 3 }[r.verdict]);
  const counts = (['codes_sent', 'out_of_reach', 'wrong_asset', 'twice', 'excused', 'paused', 'renamed'] as const).filter((k) => r[k] > 0).map((k) => `${k}=${r[k]}`);
  return [
    r.verdict, ...counts, ...r.nameless.map(([id, since]) => `nameless ${id} ${since}`), ...r.off.map(([id]) => `off ${id}`),
    ...r.actions.map((a) => `key ${a.key}`), ...r.unread.map((u) => `unread ${u}`),
  ].join(' · ');
}

const swap = (w: World, exchange: Exchange, coin: string, more: Partial<Listed>): void => {
  Object.assign(w.listed.find((c) => c.exchange === exchange && c.key === coin)!, more);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  vi.stubEnv('COIN_NAMES', 'on');
  createCoinNameTables();
});
afterEach(() => {
  _useCoinNamesForTest(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
afterAll(() => {
  delete process.env.PERFORMANCE_DB_PATH;
  if (sharedDatabase !== undefined) process.env.DATABASE_URL = sharedDatabase;
});

// ── AC 3.1 ──

describe('a code, on the recorded second day (AC 3.1)', () => {
  const day2 = fixture<{ hour: number; contracts: ContractFacts[]; closes: Record<string, Record<string, number>> }>('day2');
  const { rows } = nameContracts(day2);
  const raw = new Set(rows.flatMap(({ symbol, key }) => (symbol === key ? [] : [symbol])));

  it('finds none among the usual names', () => {
    const names = [...new Set(rows.flatMap(({ name, assetName }) => (name === null ? [] : [name, assetName ?? name])))];
    expect(names).toHaveLength(1_747); // 1,745 of contracts, and two assets whose name no contract has
    expect(names.filter((name) => isCode(name, raw))).toEqual([]);
  });

  it('finds none among the names of the public page', async () => {
    _useCoinNamesForTest(rows.map((r) => ({ ...r, base: r.key, display: [], assetClass: null, namedHour: day2.hour, leftHour: null })));
    const view = await coinNames();
    const { byExchange } = fixture<{ byExchange: Record<string, { byAsset: object }> }>('performance-public');
    const shown = new Set(Object.entries(byExchange).flatMap(([exchange, { byAsset }]) =>
      Object.keys(byAsset).flatMap((coin) => Object.values(view.stored(exchange as ExchangeId, coin)))));
    expect(shown.size).toBe(2_060); // the names of this day for every text on record, five that had none yet as they are; the page itself had 2,051 rows
    expect([...shown].filter((name) => isCode(name, raw))).toEqual([]);
  });

  it('catches every code of BINGX and every raw symbol', () => {
    const codes = rows.filter(({ exchange, key }) => exchange === 'BINGX' && /^NC(CO|SK|SI|FX)/.test(key)).map(({ key }) => key);
    expect(codes).toHaveLength(752);
    expect(codes.filter((code) => !isCode(code, new Set()))).toEqual([]);
    expect(raw.size).toBe(7_157);
    expect([...raw].filter((symbol) => !isCode(symbol, raw))).toEqual([]);
  });

  it.each([
    ['A'.repeat(20), false], ['A'.repeat(21), true], ['NCLD', false], ['NCLH', false], ['NC123456', false], ['NC1234567', true],
    ['4', false], ['牛逼', false], ['B-MONEY', false], ['CSOPSK2LHKD', false], ['WTI2USD', true], ['WTI2USDT', true], ['WTI2USDC', true],
    ['DAX2EUR', true], ['UKX2GBP', true], ['NKY2JPY', true], ['USD', false], ['2USDX', false], ['BTC_USDT', true], ['xyz:GOLD', true],
    ['BTC/USDT', true], ['GOLD (XAU)', true], ['kPEPE', true],
  ])('%s: %s', (text, code) => expect(isCode(text, new Set())).toBe(code));
});

// ── AC 3.2 ──

describe('a day without a fault', () => {
  it('passes, and prints each zero with its base', async () => {
    const said = await check();
    expect(told(said)).toBe('PASS');
    expect(waits).toEqual([]);
    const all = 15 * COINS.length;
    expect(said.record).toMatchObject({
      v: 1, at: '2026-12-28T16:24:00.000Z', codes_sent: 0, out_of_reach: 0, wrong_asset: 0, twice: 0, excused: 0, paused: 0, renamed: 0,
      of: { listed: all, trading: all, named: all, reached: all, compared: all, webhooks: 3, bot: 2, page: 7 },
    });
    expect(said.lines.join('\n')).toMatch(/codes_sent 0 .*135 .*3 .*2 .*7 /);
  });

  it('gives each count its own base', async () => {
    const said = await check((w) => {
      w.listed.push(contract('GATE', 'REST', { trades: false, price: null }), contract('OKX', 'NEW', { name: null, price: null }));
      for (const e of ['MEXC', 'BYBIT', 'XT'] as const) w.listed.push(contract(e, 'RARE')); // too few to hold their prices against each other
      w.lost = ['GATE|ETH'];
    });
    expect(told(said)).toBe(`INDETERMINATE · paused=1 · nameless OKX|NEW-USDT-SWAP ${TODAY} · unread way back`);
    expect(said.record!.of).toMatchObject({ listed: 140, trading: 139, named: 138, reached: 137, compared: 135 });
    const text = said.lines.join('\n');
    for (const line of [
      'codes_sent 0 in 138 usual names', 'excused 0 of 137 names typed', 'wrong_asset 0 of 135 prices', 'twice 0 in 140 listed', 'nameless 1 of 139 trading, paused 1 of 140 listed',
    ]) expect(text).toContain(line);
  });
});

describe('each fault alone gives its verdict, its count and its key, nothing else (AC 3.2)', () => {
  const CODE = 'NCSKAMD2USD';

  it.each<[string, (w: World) => void]>([
    ['(a) a usual name', (w) => { w.listed.push(contract('GATE', 'AMD', { name: CODE })); }],
    ['(b) a call', (w) => { w.events.push({ data: { coin: 'BTC', name: CODE } }); }],
    ['(b) a call without a name', (w) => { w.events.push({ data: { coin: CODE } }); }],
    ['(b) a digest', (w) => { w.events.push({ data: { calls: [{ coin: 'ETH' }, { coin: CODE }] } }); }],
    ['(c) a text the bot had no name for', (w) => { w.bot!.push(botLine(['BTC', CODE])); }],
    ['(d) the public page, by asset', (w) => { Object.assign(w.page!.byAsset, { [CODE]: {} }); }],
    ['(d) by exchange', (w) => { Object.assign(w.page!.byExchange, { BINGX: { byAsset: { [CODE]: {} } } }); }],
    ['(d) by tier', (w) => { Object.assign(w.page!.byTier, { tier4: { assets: [CODE] } }); }],
    ['(d) among the latest calls', (w) => { w.page = publicPage([CODE]); }],
  ])('a code in %s', async (_where, planted) => {
    const said = await check(planted);
    expect(told(said)).toBe('FAIL · codes_sent=1');
    expect(JSON.stringify(said.record!.found.codes_sent)).toContain(CODE);
  });

  it('a raw symbol of the lists is one, wherever it goes out', async () => {
    expect(told(await check((w) => { w.bot!.push(botLine(['BTCUSDT'])); }))).toBe('FAIL · codes_sent=1');
  });

  it('what was queued over a day ago, or before the names, is not today\'s', async () => {
    expect(told(await check((w) => { w.events.push({ data: { coin: CODE }, at: NOW - 25 * HOUR }); }))).toBe('PASS');
    const since = COIN_NAMES_SINCE! * 1000;
    const soonAfter = (at: number) => check((w) => { Object.assign(w, { now: since + 6 * HOUR, ranAt: since + 5 * HOUR }); w.events = [{ data: { coin: CODE }, at }]; });
    expect(told(await soonAfter(since - HOUR))).toBe('PASS');
    expect(told(await soonAfter(since + HOUR))).toBe('FAIL · codes_sent=1');
  });

  it('a name that leads nowhere', async () => {
    // Its symbol isn't the one its key asks for, so the edge knows no contract by its name.
    const said = await check((w) => { w.listed.push(contract('GATE', 'FOO', { symbol: 'FOONEW_USDT' })); });
    expect(told(said)).toBe('FAIL · out_of_reach=1');
    expect(said.record!.found.out_of_reach).toEqual(['GATE|FOONEW_USDT FOO']);
  });

  it('a name that leads nowhere, but is excused', async () => {
    const cat = (exchange: Exchange) => (w: World) => { w.listed.push(contract(exchange, 'CAT', { symbol: 'CATUSDT', name: 'CATSTOCK' })); };
    expect(told(await check(cat('BINANCE')))).toBe('PASS · excused=1');
    expect(told(await check(cat('ASTER')))).toBe('FAIL · out_of_reach=1');
    // Its price is the other CAT's, whose candles its calls read. That is excused with it.
    const off = await check((w) => {
      for (const e of ['GATE', 'OKX', 'HL'] as const) w.listed.push(contract(e, 'CATSTOCK'));
      w.listed.push(contract('BINANCE', 'CAT', { symbol: 'CATUSDT', name: 'CATSTOCK', asset: 'CATSTOCK', price: 1 }));
    });
    expect(told(off)).toBe('PASS · excused=1');
    // Through its last day, and no day longer.
    const lastDay = Date.parse(NOT_YET.BINANCE!.until);
    const on = (now: number) => check((w) => { cat('BINANCE')(w); w.events = []; Object.assign(w, { now, ranAt: now - HOUR }); });
    expect(told(await on(lastDay + 24 * HOUR - 1))).toBe('PASS · excused=1');
    expect(told(await on(lastDay + 24 * HOUR))).toBe('FAIL · out_of_reach=1');
  });

  it('a name that leads to another contract', async () => {
    const said = await check((w) => { w.leads['GATE|ETH'] = 'BTC_USDT'; });
    expect(told(said)).toBe('FAIL · wrong_asset=1');
    expect(said.record!.found.wrong_asset).toEqual(['GATE|ETH_USDT ETH leads to BTC_USDT']);
  });

  it('a price 30 % off: news today, a fault when it was off the last time too', async () => {
    const off = (w: World): void => swap(w, 'GATE', 'ETH', { price: 130 });
    const first = await check(off);
    expect(told(first)).toBe('PASS · off GATE|ETH_USDT');
    expect(first.record!.off).toEqual([['GATE|ETH_USDT', 30]]);
    const second = await check((w) => { off(w); w.last = first.record; });
    expect(told(second)).toBe('FAIL · wrong_asset=1 · off GATE|ETH_USDT');
    expect(second.record!.found.wrong_asset).toEqual(['GATE|ETH_USDT ETH is 30 % off']);
    expect(told(await check((w) => { w.last = first.record; }))).toBe('PASS');
  });

  it('holds a price against the unit, against three others at least, and never against another asset of its name', async () => {
    const price = (value: number | null, more: Partial<Listed> = {}) => (w: World): void => swap(w, 'GATE', 'ETH', { price: value, ...more });
    expect(told(await check(price(125)))).toBe('PASS');
    expect(told(await check(price(126)))).toBe('PASS · off GATE|ETH_USDT');
    expect(told(await check(price(74)))).toBe('PASS · off GATE|ETH_USDT');
    expect(told(await check(price(100_000, { unit: 1000 })))).toBe('PASS');
    expect(told(await check(price(100, { unit: 1000 })))).toBe('PASS · off GATE|ETH_USDT');
    expect(told(await check(price(700, { asset: 'ETHAN' })))).toBe('PASS');
    const listedOn = (n: number) => (w: World): void => {
      PROMOTED_VENUE_IDS.slice(0, n).forEach((e) => w.listed.push(contract(e, 'RARE', { price: e === 'HL' ? 200 : 100 })));
    };
    expect(told(await check(listedOn(3)))).toBe('PASS');
    expect(told(await check(listedOn(4)))).toBe('PASS · off HL|RARE');
  });

  it('two contracts of one exchange under one name', async () => {
    const said = await check((w) => { w.listed.push(contract('GATE', 'ETH2', { name: 'ETH', asset: 'ETH2' })); });
    expect(told(said)).toBe('FAIL · twice=1 · key twice:GATE|ETH');
    expect(said.record!.actions[0].say).toMatch(/GATE.*ETH.*ETH2_USDT and ETH_USDT.*Claude Code/);
    // One of the two that left its exchange is no second one.
    expect(told(await check((w) => { w.listed.push(contract('GATE', 'ETH2', { name: 'ETH', asset: 'ETH2', trades: false, more: { leftHour: 5 } })); }))).toBe('PASS · paused=1');
  });

  it('a contract without a name: news for six days, a page on the seventh, with the first day kept', async () => {
    const nameless = (since: string | null, more: Partial<Listed> = {}) => (w: World): void => {
      w.listed.push(contract('BINGX', 'NCSKSTXX2USD', { symbol: 'NCSKSTXX2USD-USDT', name: null, ...more }));
      if (since) w.last = { nameless: [['BINGX|NCSKSTXX2USD-USDT', since]], off: [], actions: [] };
    };
    expect(told(await check(nameless(null)))).toBe(`PASS · nameless BINGX|NCSKSTXX2USD-USDT ${TODAY}`);
    expect(told(await check(nameless(null, { row: false })))).toBe(`PASS · nameless BINGX|NCSKSTXX2USD-USDT ${TODAY}`);
    expect(told(await check(nameless(daysAgo(6))))).toBe(`PASS · nameless BINGX|NCSKSTXX2USD-USDT ${daysAgo(6)}`);
    const said = await check(nameless(daysAgo(7)));
    expect(told(said)).toBe(`PASS · nameless BINGX|NCSKSTXX2USD-USDT ${daysAgo(7)} · key nameless:BINGX|NCSKSTXX2USD-USDT`);
    expect(said.record!.actions[0].say).toMatch(/BINGX.*NCSKSTXX2USD-USDT.*Claude Code/);
    // Out of hours it doesn't trade. The count of days goes on, or Monday would page again.
    expect(told(await check(nameless(daysAgo(7), { trades: false, price: null })))).toBe(
      `PASS · paused=1 · nameless BINGX|NCSKSTXX2USD-USDT ${daysAgo(7)} · key nameless:BINGX|NCSKSTXX2USD-USDT`);
    expect(told(await check(nameless(null, { trades: false, price: null })))).toBe('PASS · paused=1');
    expect(told(await check(nameless(daysAgo(7), { name: 'STXX' })))).toBe('PASS');
  });

  it('forgets a contract that left its exchange', async () => {
    expect(told(await check((w) => {
      w.last = { nameless: [['GATE|GONE_USDT', daysAgo(9)]], off: [['GATE|GONE_USDT', 40]], actions: [{ key: 'nameless:GATE|GONE_USDT', say: 'x' }] };
    }))).toBe('PASS');
  });

  it('a pause and a new name are news', async () => {
    expect(told(await check((w) => swap(w, 'BINGX', 'ETH', { trades: false, price: null })))).toBe('PASS · paused=1');
    const hour = Math.floor(NOW / HOUR);
    const renamed = (more: Partial<StoredName>) => check((w) => swap(w, 'BINGX', 'ETH', { more }));
    const said = await renamed({ former: ['ETHER'], namedHour: hour - 24 });
    expect(told(said)).toBe('PASS · renamed=1');
    expect(said.record!.found.renamed).toEqual(['BINGX|ETH-USDT ETHER > ETH']);
    expect(told(await renamed({ former: ['ETHER'], namedHour: hour - 25 }))).toBe('PASS');
    expect(told(await renamed({ former: [], namedHour: hour }))).toBe('PASS');
  });
});

describe('a source that gives no answer (AC 3.2)', () => {
  const STATE = {
    nameless: [['GATE|A_USDT', '2026-12-20'], ['OKX|B-USDT-SWAP', '2026-12-26']], off: [['GATE|ETH_USDT', 30]],
    actions: [{ key: 'nameless:GATE|A_USDT', say: 'a' }, { key: 'twice:OKX|C', say: 'c' }],
  };
  const NAMELESS = ' · nameless GATE|A_USDT 2026-12-20 · nameless OKX|B-USDT-SWAP 2026-12-26';
  const KEY = ' · key nameless:GATE|A_USDT';
  /** Two without a name since a while. Of the last record, the price off and the name given twice are no longer true. */
  const goingOn = (w: World): void => {
    w.listed.push(contract('GATE', 'A', { name: null }), contract('OKX', 'B', { name: null }));
    w.last = STATE;
  };

  it('all read: the first days stay, and what is mended goes', async () => {
    expect(told(await check(goingOn))).toBe(`PASS${NAMELESS}${KEY}`);
  });

  it.each<[string, string, string]>([
    ['GATE list', 'GATE list', `${NAMELESS} · off GATE|ETH_USDT${KEY}`],
    ['GATE status', 'GATE status', `${NAMELESS}${KEY}`],
    ['GATE prices', 'GATE prices', `${NAMELESS} · off GATE|ETH_USDT${KEY}`],
    ['webhook_deliveries', 'webhooks', `${NAMELESS}${KEY}`],
    ['page', 'public page', `${NAMELESS}${KEY}`],
    ['coin_names', 'names', `${NAMELESS} · off GATE|ETH_USDT${KEY} · key twice:OKX|C`],
    ['coin_name_runs', 'names', `${NAMELESS} · off GATE|ETH_USDT${KEY} · key twice:OKX|C`],
  ])('%s: asked three times, then INDETERMINATE, and what the last record knew stays', async (source, unread, stays) => {
    const said = await check((w) => { goingOn(w); w.silent[source] = 3; });
    expect(waits).toEqual([180_000, 180_000]);
    expect(told(said)).toBe(`INDETERMINATE${stays} · unread ${unread}`);
  });

  it.each(['GATE list', 'GATE status', 'GATE prices', 'webhook_deliveries', 'page', 'coin_names', 'coin_name_runs'])('%s: answers at the third look', async (source) => {
    const said = await check((w) => { w.silent[source] = 2; });
    expect(waits).toEqual([180_000, 180_000]);
    expect(told(said)).toBe('PASS');
  });

  it('the bot\'s lines are asked for once', async () => {
    for (const bot of [null, [], [botLine([]).slice(0, -9)], [botLine(['X'], 3)]]) {
      expect(told(await check((w) => { w.bot = bot; }))).toBe('INDETERMINATE · unread bot');
    }
    expect(waits).toEqual([]);
  });

  it('rows without a finished naming run, and a finished run without rows', async () => {
    expect(told(await check((w) => { w.ranAt = null; }))).toBe('INDETERMINATE · unread names');
    expect(told(await check((w) => { for (const c of w.listed) c.row = false; }))).toBe('INDETERMINATE · unread names');
    expect(waits).toEqual([180_000, 180_000]);
  });

  it('one exchange has lost its names: over 1 in 10 of its trading contracts have none', async () => {
    const without = (exchange: Exchange, more: Partial<Listed>, ...coins: string[]) => (w: World): void => coins.forEach((coin) => swap(w, exchange, coin, more));
    const unread = async (planted: (w: World) => void): Promise<string[]> => {
      const { record } = await check(planted);
      expect(record!.verdict).toBe(record!.unread.length > 0 ? 'INDETERMINATE' : 'PASS');
      return record!.unread;
    };
    const tenth = (w: World): void => { w.listed.push(contract('GATE', 'NEW', { name: null })); };
    expect(await unread(tenth), '1 of 10 is news').toEqual([]);
    expect(await unread(without('GATE', { name: null }, 'ETH')), '1 of 9').toEqual(['GATE names']);
    expect(await unread(without('GATE', { row: false }, 'ETH')), 'no row').toEqual(['GATE names']);
    const besideARest = (w: World): void => { without('GATE', { name: null }, 'ETH')(w); w.listed.push(contract('GATE', 'REST', { trades: false })); };
    expect(await unread(besideARest), '1 of 9, and a tenth that rests').toEqual(['GATE names']);
    expect(await unread(without('GATE', { name: null, trades: false }, 'ETH')), 'it rests').toEqual([]);
    expect(await unread(without('XT', { row: false }, ...COINS)), 'no row of one exchange').toEqual(['XT names']);
    expect(await unread((w) => { w.listed.forEach((c, i) => { c.row = i % 2 === 0; }); }), 'every second row').toEqual(PROMOTED_VENUE_IDS.map((e) => `${e} names`));
    expect(told(await check((w) => { tenth(w); without('GATE', { row: false }, 'ETH')(w); w.silent.coin_names = 3; }))).toBe('INDETERMINATE · unread names');
  });

  it('a second look without prices takes away none of the first', async () => {
    const said = await check((w) => { w.half = ['HL']; w.silent['HL prices'] = 3; });
    expect(told(said)).toBe('INDETERMINATE · unread HL prices');
    expect(said.record!.of.compared).toBe(135);
  });

  it('a fault found all the same is a FAIL', async () => {
    expect(told(await check((w) => { w.bot = [botLine(['NCSKAMD2USD'], 3)]; }))).toBe('FAIL · codes_sent=1 · unread bot');
  });

  it('a naming run over three hours old, or the switch off', async () => {
    expect(told(await check((w) => { w.ranAt = NOW - 3 * HOUR; }))).toBe('PASS');
    expect(told(await check((w) => { w.ranAt = NOW - 3 * HOUR - 60_000; }))).toBe('INDETERMINATE · unread last naming run');
    vi.stubEnv('COIN_NAMES', 'off');
    expect(told(await check())).toBe('INDETERMINATE · unread names in use');
  });

  it('an exchange on which nothing trades was not read', async () => {
    expect(told(await check((w) => { for (const c of w.listed) if (c.exchange === 'XT') c.trades = false; }))).toBe('INDETERMINATE · paused=9 · unread XT status');
  });

  it('a public page of another shape was not read', async () => {
    expect(told(await check((w) => { w.page!.byAsset = {}; }))).toBe('INDETERMINATE · unread public page');
    expect(told(await check((w) => { w.page!.recentSignals = [{ coin: 'BTC' }]; }))).toBe('INDETERMINATE · unread public page');
  });

  it('gives a record in time when an exchange never answers', async () => {
    const said = await check((w) => { w.slow['lists 1'] = NEVER; });
    expect(told(said)).toBe(`INDETERMINATE · ${PROMOTED_VENUE_IDS.map((e) => `unread ${e} list`).join(' · ')}`);
    expect(said.record!.at).toBe('2026-12-28T16:38:00.000Z');
  });

  it('asks an exchange again whose status never came', async () => {
    expect(told(await check((w) => { w.slow['GATE status 1'] = NEVER; }))).toBe('PASS');
    expect(waits).toEqual([180_000]);
  });

  it('leaves out an answer that comes after the time is up', async () => {
    const said = await check((w) => {
      Object.assign(w.silent, { 'OKX prices': 1, 'GATE status': 1 });
      // The second look starts after 3 minutes. Its lists take 10, and GATE's status is a second late, while the first way back is still awaited.
      Object.assign(w.slow, { 'lists 2': 10 * 60_000, 'GATE status 2': 61_000, 'HL|BTC': 5_000 });
    });
    expect(told(said)).toBe('INDETERMINATE · unread GATE status');
    expect(said.record!.at).toBe('2026-12-28T16:38:05.000Z');
  });
});

describe('the record', () => {
  it('stays under its size, says what it cut, and keeps the oldest', async () => {
    const said = await check((w) => {
      const ids = Array.from({ length: 400 }, (_, i) => `哈基米${String(i).padStart(3, '0')}`);
      for (const id of ids) w.listed.push(contract('BITGET', id, { symbol: `${id}USDT`, name: null }));
      w.last = { nameless: ids.map((id, i) => [`BITGET|${id}USDT`, daysAgo(8 + (i % 3))]), off: [], actions: [] };
    });
    const line = said.lines.find((l) => l.startsWith('COIN_NAME_CHECK_RECORD='))!;
    expect(line).toMatch(/^[\x20-\x7e]+$/); // so its bytes are its characters, here and in the shared log
    expect(line.length - 'COIN_NAME_CHECK_RECORD='.length).toBeLessThanOrEqual(7_900);
    expect(line.length).toBeGreaterThan(7_000);
    const { nameless, actions, cut } = said.record!;
    expect(nameless.length + cut.nameless).toBe(400);
    expect(actions.length + cut.actions).toBe(400);
    expect(nameless.length).toBeGreaterThan(10);
    expect(actions.length).toBeGreaterThan(5);
    expect(new Set(nameless.map(([, since]) => since))).toEqual(new Set([daysAgo(10)]));
    expect(said.lines.join('\n')).toMatch(/nameless 400/);
  });

  it('no record without words it can read, and no other flag', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    const world = { stdin: () => 'nothing', sleep: async () => {}, facts: async () => { throw new Error('asked'); }, trades: async () => () => true, back: wayBack };
    for (const argv of [['--check'], [], ['--execute']]) expect(await main(argv, world)).toBe(3);
    expect(lines.filter((l) => l.includes('RECORD='))).toEqual([]);
    expect(lines.filter((l) => l === 'COIN_NAME_CHECK_VERDICT=INDETERMINATE')).toHaveLength(3);
  });
});

// ── AC 3.3, 3.4 ──

describe('the process (AC 3.2)', () => {
  it('ends itself after 15 minutes when nothing answers', { timeout: 60_000 }, () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'coin-name-check-'));
    try {
      // The 15 minutes pass in a moment, and no request gets an answer.
      writeFileSync(path.join(dir, 'world.cjs'), `const real = setTimeout;
globalThis.setTimeout = (run, ms, ...rest) => real(run, ms === 900_000 ? 1_000 : ms, ...rest);
globalThis.fetch = () => new Promise(() => {});\n`);
      const { DATABASE_URL: _shared, SCRIPT_WATCHDOG_MS: _other, ...env } = process.env;
      const { status, stderr } = spawnSync(path.join(ROOT, 'node_modules/.bin/tsx'), ['-r', path.join(dir, 'world.cjs'), path.join(ROOT, 'src/scripts/coin-name-check.ts'), '--check'], {
        encoding: 'utf8', input: '{"last":null,"bot":null}', timeout: 30_000, env: { ...env, PERFORMANCE_DB_PATH: ':memory:' },
      });
      expect(stderr).toContain('WATCHDOG label=coin-name-check exceeded 900000ms');
      expect(status).toBe(75);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('--self-test (AC 3.3)', () => {
  const run = async (): Promise<[number, string[]]> => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    return [await main(['--self-test']), lines];
  };

  it('passes with the judge as it is', async () => {
    const [code, lines] = await run();
    expect(lines.at(-1)).toBe('COIN_NAME_CHECK_SELF_TEST_VERDICT=PASS');
    expect(lines.join('\n')).toMatch(/20 faults planted, 5 clean days/);
    expect(code).toBe(0);
  });

  it('fails with another judge', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => { lines.push(line); });
    expect(await main(['--self-test'], undefined, (read, last) => ({ ...judge(read, last), twice: 0 }))).toBe(1);
    expect(lines.at(-1)).toBe('COIN_NAME_CHECK_SELF_TEST_VERDICT=FAIL');
    expect(lines[0]).toMatch(/planted FAIL twice=1/);
  });

  it.each<[string, (r: CheckRecord) => CheckRecord]>([
    ['says PASS to everything', (r) => ({ ...r, verdict: 'PASS' })],
    ['says FAIL to everything', (r) => ({ ...r, verdict: 'FAIL' })],
    ['pages nobody', (r) => ({ ...r, actions: [] })],
    ['counts no code', (r) => ({ ...r, codes_sent: 0 })],
    ['takes an unread source for read', (r) => ({ ...r, unread: [], verdict: r.verdict === 'INDETERMINATE' ? 'PASS' : r.verdict })],
  ])('fails a judge that %s', (_what, broken) => {
    expect(selfTest((read, last) => broken(judge(read, last))).length).toBeGreaterThan(0);
  });

  it('fails when no day was judged', () => {
    expect(selfTest(judge, [])).toEqual(['0 faults and 0 clean days are under the floor']);
  });
});

describe('it only reads (AC 3.4)', () => {
  it('writes no row and asks nothing but the lists, the tables and the page', async () => {
    const said = await check((w) => { w.listed.push(contract('GATE', 'ETH2', { name: 'ETH', asset: 'ETH2' })); });
    expect(said.record!.verdict).toBe('FAIL');
    expect(db.read.length).toBeGreaterThan(0);
    expect(db.written).toEqual([]);
    expect(await dbQuery('SELECT COUNT(*) AS n FROM coin_name_runs')).toEqual([{ n: 1 }]);
  });

  it('has no words to write or to call a tool with', () => {
    const script = readFileSync(path.join(ROOT, 'src/scripts/coin-name-check.ts'), 'utf8');
    expect(script).toMatch(/from '\.\.\/lib\/coin-name-store\.js'/);
    expect(script).not.toMatch(/INSERT|UPDATE |DELETE|dbRun|dbExec|storeNames|recordRun|writeFile|appendFile|\/mcp|src\/tools|\.\.\/tools|get_trade_call|recordSignal|enqueue/);
  });
});
