/**
 * coin-name-store.test.ts — the two tables of the coin names (OPS-COIN-NAMES-W2 CH2), on whichever database the suite
 * runs on: SQLite here, Postgres in its own lane.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { db } = vi.hoisted(() => {
  if (!process.env.DATABASE_URL) process.env.PERFORMANCE_DB_PATH = ':memory:';
  return { db: { written: [] as string[][], diesAt: Infinity, loses: 0, own: (sql: string) => sql.replaceAll('coin_name', 'coin_name_store_test') } };
});
/** The real database under table names of our own, because on Postgres the test files share one. It notes which symbols each INSERT names, and can die at one or give back a row too few. */
vi.mock('../../src/lib/performance-db.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/performance-db.js')>();
  return {
    ...real,
    dbExec: (sql: string) => real.dbExec(db.own(sql)),
    dbQuery: async (sql: string, params: unknown[] = []) => {
      if (!/INSERT INTO coin_names /.test(sql)) return real.dbQuery(db.own(sql), params);
      if (db.written.length + 1 >= db.diesAt) throw new Error('the connection is gone');
      db.written.push(params.filter((_, i) => i % 18 === 1) as string[]);
      return (await real.dbQuery(db.own(sql), params)).slice(db.loses);
    },
  };
});

import { _useCoinNamesForTest, coinNames } from '../../src/lib/coin-name-edge.js';
import { createCoinNameTables, lastRunAt, loadNames, recordRun, storeNames } from '../../src/lib/coin-name-store.js';
import type { RunRecord, StoredName } from '../../src/lib/coin-name-store.js';
import { dbExec, dbQuery } from '../../src/lib/performance-db.js';

const named = (exchange: string, symbol: string, more: Partial<StoredName> = {}): StoredName => ({
  exchange, symbol, base: symbol, key: symbol, call: symbol, display: [], assetClass: 'CRYPTO', name: symbol,
  asset: `${exchange}:${symbol}`, assetName: symbol, unit: 1, kind: 'coin', linked: true, misses: 0, listed: [symbol],
  former: [], namedHour: 499_444, leftHour: null, ...more,
});
const RUN: RunRecord = {
  ranAt: Date.UTC(2026, 11, 23, 20, 15, 30, 123), hour: 499_460, contracts: 10_845, assets: 7_000, nameless: 3, changed: 1, added: 2,
  gone: 4, unread: 128, closesRead: 297, fromTable: ['KUCOIN'], log: [['tie', 'A', 'B']], ruleMs: 180,
};
const inOrder = (rows: readonly StoredName[]): StoredName[] =>
  [...rows].sort((a, b) => (`${a.exchange}|${a.symbol}` < `${b.exchange}|${b.symbol}` ? -1 : 1));

const dropTables = (): void => dbExec('DROP TABLE IF EXISTS coin_names; DROP TABLE IF EXISTS coin_name_runs');
afterAll(dropTables);
beforeEach(() => {
  dropTables();
  createCoinNameTables();
  Object.assign(db, { written: [], diesAt: Infinity, loses: 0 });
});

describe('coin_names', () => {
  it('gives back what was stored, every field of it', async () => {
    const rows = inOrder([
      named('BINANCE', '1000CATUSDT', { unit: 1000, display: ['CAT', '猫'], listed: ['CAT', '1000CAT'], former: ['OLD'], misses: 2 }),
      named('ASTER', '哈基米USDT', { name: null, assetName: null, namedHour: null, assetClass: null, kind: 'other', linked: false }),
      named('PHEMEX', "it's?$1", { unit: 1e-7, assetClass: 'UNKNOWN', leftHour: 499_450 }),
    ]);
    expect(await storeNames([], rows)).toBe(3);
    expect(await loadNames()).toEqual(rows);
  });

  it('writes only the rows that differ, a moved asset id and a lost contract included', async () => {
    const before = inOrder(['A', 'B', 'C', 'D'].map((symbol) => named('OKX', symbol)));
    await storeNames([], before);
    db.written = [];
    expect(await storeNames(await loadNames(), structuredClone(before))).toBe(0);
    expect(db.written).toEqual([]);

    const after = structuredClone(before);
    after[0] = {
      exchange: 'OKX', symbol: 'A', base: 'A1', key: 'A2', call: 'A3', display: ['A4'], assetClass: null, name: 'A5', asset: 'GATE:A6',
      assetName: 'A7', unit: 1000, kind: 'stock', linked: false, misses: 2, listed: ['A8'], former: ['A'], namedHour: 499_445, leftHour: 499_446,
    };
    after[1].asset = 'BYBIT:B';
    after[2].leftHour = 499_445;
    expect(await storeNames(await loadNames(), after)).toBe(3);
    expect(db.written.flat().sort()).toEqual(['A', 'B', 'C']);
    expect(await loadNames()).toEqual(after);
  });

  it('keeps the row of a contract nobody hands over', async () => {
    const [stays, goes] = inOrder([named('OKX', 'A'), named('OKX', 'B')]);
    await storeNames([], [stays, goes]);
    await storeNames(await loadNames(), [{ ...stays, name: 'AA' }]);
    expect(await loadNames()).toEqual([{ ...stays, name: 'AA' }, goes]);
  });

  it('dies between any two blocks and leaves no asset half written, whether assets joined, split or got a new id', async () => {
    const VENUES = ['BINANCE', 'BITGET', 'BYBIT', 'GATE', 'KUCOIN', 'MEXC', 'OKX']; // seven rows an asset: no block ends with one by chance
    // 450 contracts on each exchange. In one of the two hours, two of them take some for the neighbour's asset.
    const world = (hour: number, assetOf: (i: number) => number): StoredName[] => inOrder(
      Array.from({ length: 450 }, (_, i) => VENUES.map((exchange, v) => {
        const asset = v < 2 ? assetOf(i) : i;
        return named(exchange, `S${i}`, { asset: `${VENUES[hour]}:${asset}`, name: `${asset} at ${hour}`, assetName: `${asset} at ${hour}` });
      })).flat());
    const joined = (i: number): number => (i % 3 === 1 ? i - 1 : i);
    const [apart, together] = [world(1, (i) => i), world(2, joined)];
    for (const [before, after] of [[apart, together], [together, apart]]) {
      for (let diesAt = 1; ; diesAt++) {
        dbExec('DROP TABLE IF EXISTS coin_names');
        createCoinNameTables();
        Object.assign(db, { written: [], diesAt: Infinity });
        await storeNames([], before);
        Object.assign(db, { written: [], diesAt });
        const died = await storeNames(await loadNames(), after).then(() => false, () => true);
        const isNew = new Map((await loadNames()).map((row) => [`${row.exchange}|${row.symbol}`, row.name!.endsWith(after[0].name!.slice(-4))]));
        for (const side of [before, after]) {
          const states = new Map<string, Set<boolean>>();
          for (const row of side) states.set(row.asset, (states.get(row.asset) ?? new Set()).add(isNew.get(`${row.exchange}|${row.symbol}`)!));
          expect([...states].filter(([, state]) => state.size > 1).map(([asset]) => asset), `block ${diesAt}`).toEqual([]);
        }
        if (!died) {
          expect(diesAt).toBeGreaterThan(5); // it did take several blocks
          expect(db.written.map((block) => block.length).every((size) => size < 600)).toBe(true);
          break;
        }
        expect([...isNew.values()].filter(Boolean)).toHaveLength(db.written.flat().length);
      }
    }
  }, 60_000);

  it('counts what the database took', async () => {
    db.loses = 1;
    await expect(storeNames([], [named('OKX', 'A'), named('OKX', 'B')])).rejects.toThrow('1 of 2 rows');
  });
});

describe('coin_name_runs', () => {
  it('says when the last run was, to the millisecond, and nothing before the first', async () => {
    expect(await lastRunAt()).toBeNull();
    await recordRun(RUN);
    await recordRun({ ...RUN, hour: RUN.hour - 1, ranAt: RUN.ranAt - 3_600_000 });
    expect(await lastRunAt()).toBe(RUN.ranAt);
  });

  it('keeps every number of the run, one row an hour', async () => {
    await recordRun(RUN);
    const [row] = await dbQuery<Record<string, unknown>>('SELECT * FROM coin_name_runs');
    expect({ ...row, ran_at: new Date(row.ran_at as string).getTime() }).toEqual({
      hour: 499_460, ran_at: RUN.ranAt, contracts: 10_845, assets: 7_000, nameless: 3, changed: 1, added: 2, gone: 4, unread: 128,
      closes_read: 297, from_table: '["KUCOIN"]', log: '[["tie","A","B"]]', rule_ms: 180,
    });
    await expect(recordRun(RUN)).rejects.toThrow();
  });
});

describe('what the tools read (OPS-COIN-NAMES-W3)', () => {
  it('is the last finished run, the contracts that left included, and nothing before one is recorded', async () => {
    vi.stubEnv('COIN_NAMES', 'on');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await storeNames([], [
      named('HL', 'xyz:CL', { key: 'CL', name: 'CLX', assetName: 'CLX', former: ['OILX'] }),
      named('HL', 'OLD', { name: 'GONE', assetName: 'GONE', leftHour: 499_450 }),
    ]);
    expect((await coinNames()).nameOf('HL', 'CL')).toBe('CL');
    _useCoinNamesForTest(null);
    await recordRun(RUN);
    const names = await coinNames();
    expect([names.nameOf('HL', 'CL'), names.find('HL', 'OILX').key, names.nameOf('HL', 'OLD')]).toEqual(['CLX', 'CL', 'GONE']);
    _useCoinNamesForTest(null);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
});
