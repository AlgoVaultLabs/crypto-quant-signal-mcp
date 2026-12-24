/**
 * coin-name-job.test.ts — the hourly run, from the facts to the record (OPS-COIN-NAMES-W2 CH2, CH3).
 *
 * THE DAY IS RECORDED: the contracts and closes of 2026-12-23, 04:00Z, that W1 tested the rule on. BingX pauses its US
 * stocks at that hour, and no first run starts from such a list, so `DAY` has the prices BingX gave them at 18:37Z. The
 * exchanges are stubbed where the job meets them (`collectFacts`, `getAdapter`), the clock stands still between two
 * steps, and the rule and the database are the real ones, SQLite here and Postgres in its own lane.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContractFacts, NamingInput, NamingResult } from '../../src/lib/coin-names.js';

const { db, rule, net } = vi.hoisted(() => {
  if (!process.env.DATABASE_URL) process.env.PERFORMANCE_DB_PATH = ':memory:';
  return {
    db: { schemas: 0, blocks: 0, diesAt: Infinity, recordFails: false, isDown: false, own: (sql: string) => sql.replaceAll('coin_name', 'coin_name_job_test') },
    rule: { results: [] as NamingResult[], fails: false, sees: (_input: NamingInput): void => {} },
    net: {
      collect: (): unknown => undefined,
      candles: async (_exchange: string, _key: string): Promise<unknown[]> => [],
      asked: [] as { exchange: string; key: string; from: number; interval: string; as: string }[],
      pauses: [] as number[],
    },
  };
});
// Table names of our own, because on Postgres the test files share one database.
vi.mock('../../src/lib/performance-db.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/performance-db.js')>();
  return {
    ...real,
    dbExec: (sql: string) => {
      if (sql.includes('CREATE TABLE')) db.schemas++;
      real.dbExec(db.own(sql));
    },
    dbQuery: async (sql: string, params?: unknown[]) => {
      const dies = db.isDown || (/INSERT INTO coin_names /.test(sql) && ++db.blocks >= db.diesAt)
        || (/INSERT INTO coin_name_runs/.test(sql) && db.recordFails);
      if (dies) throw new Error('the connection is gone');
      return real.dbQuery(db.own(sql), params);
    },
  };
});
vi.mock('../../src/lib/coin-names.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/coin-names.js')>();
  return {
    ...real,
    nameContracts: (input: NamingInput) => {
      if (rule.fails) throw new Error('the rule is broken');
      rule.sees(input);
      rule.results.push(real.nameContracts(input));
      return rule.results.at(-1)!;
    },
  };
});
vi.mock('../../src/lib/coin-name-facts.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/coin-name-facts.js')>()),
  collectFacts: vi.fn(async (known: readonly KnownContract[]) => {
    net.collect();
    return factsOf(known);
  }),
}));
vi.mock('../../src/lib/exchange-adapter.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/exchange-adapter.js')>()),
  getAdapter: (exchange: string) => ({
    getCandles: async (key: string, interval: string, from: number) => {
      net.asked.push({ exchange, key, from, interval, as: currentWeightClass() });
      return net.candles(exchange, key);
    },
  }),
}));
vi.setConfig({ testTimeout: 60_000 }); // the whole day goes through the rule and the database, on a slow runner too
vi.mock('node:timers/promises', () => ({ setTimeout: async (ms: number) => { net.pauses.push(ms); } }));

import { upstreamFetch, VENUE_FETCH_CONFIGS } from '../../src/lib/adapters/_upstream-fetch.js';
import { PROMOTED_VENUE_IDS } from '../../src/lib/capabilities.js';
import type { PromotedVenueId } from '../../src/lib/capabilities.js';
import { collectFacts } from '../../src/lib/coin-name-facts.js';
import type { CollectedFacts, KnownContract } from '../../src/lib/coin-name-facts.js';
import { _resetCoinNameJobForTest, _tickCoinNameJobForTest, startCoinNameJob } from '../../src/lib/coin-name-job.js';
import { createCoinNameTables, loadNames } from '../../src/lib/coin-name-store.js';
import type { StoredName } from '../../src/lib/coin-name-store.js';
import { StaleUpstreamWindowError, UpstreamRateLimitError, VenueMarketClosedError, VenueSymbolRefusedError } from '../../src/lib/errors.js';
import { dbExec, dbQuery } from '../../src/lib/performance-db.js';
import { currentWeightClass, WeightBudgetSkipError } from '../../src/lib/upstream-weight-budget.js';

const fixture = <T>(name: string): T =>
  JSON.parse(gunzipSync(readFileSync(path.resolve(import.meta.dirname, '../fixtures/coin-names', `${name}.json.gz`))).toString('utf8')) as T;
const NIGHT = fixture<ContractFacts[]>('contracts');
const { bingxPricesOf20261223T1837Z: BY_DAY } = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../fixtures/coin-names/lists.json'), 'utf8'),
) as { bingxPricesOf20261223T1837Z: Record<string, number> };
const DAY = NIGHT.map((c) => (c.exchange === 'BINGX' && c.price === null ? { ...c, price: BY_DAY[c.symbol] ?? null } : c));
const W1_NAMES = fixture<{ run: { exchange: string; symbol: string; name: string | null }[] }>('expected').run;
const { hour: HOUR, closes: PACKED } = fixture<{ hour: number; closes: Record<string, [number, number, (number | null)[]]> }>('closes');

const HOUR_MS = 3_600_000;
const START = HOUR * HOUR_MS + 10 * 60_000;
const idOf = (row: { exchange: string; symbol: string }): string => `${row.exchange}|${row.symbol}`;
const SYMBOL_OF = new Map(DAY.map((c) => [`${c.exchange}|${c.key}`, c.symbol]));

/** The candles of the recorded 72 hours, and one of the running hour that must not count. */
function recordedCandles(exchange: string, key: string): { time: number; close: number }[] {
  const packed = PACKED[`${exchange}|${SYMBOL_OF.get(`${exchange}|${key}`)}`];
  if (!packed) return [];
  const [start, first, steps] = packed;
  let level = 100_000;
  const closes = [first, ...steps.map((step) => (step === null ? null : ((level += step) * first) / 100_000))];
  return [
    ...closes.flatMap((close, i) => (close === null ? [] : [{ time: (HOUR - 72 + start + i) * HOUR_MS, close }])),
    { time: Date.now(), close: 999 },
  ];
}

/** What the rule makes of the day with every recorded close. The recording has 807 of the 1,068 that this day asks for:
 *  W1's day didn't need the others, most of them of the stocks that BingX had paused. */
const { rows: EXPECTED, unread: WITHOUT_CLOSES } = (await vi.importActual<typeof import('../../src/lib/coin-names.js')>('../../src/lib/coin-names.js'))
  .nameContracts({
    hour: HOUR,
    contracts: DAY,
    closes: Object.fromEntries(DAY.map((c) => [idOf(c), Object.fromEntries(
      recordedCandles(c.exchange, c.key).slice(0, -1).map(({ time, close }) => [time / HOUR_MS, close]),
    )])),
  });

// ── The world, to change per test ──

let contracts: ContractFacts[];
/** The exchanges that give no list, no prices, no classes. */
let without: Record<'lists' | 'prices' | 'classes', PromotedVenueId[]>;
let said: string[];

/** What `collectFacts` makes of the world: a missing list comes from the table, a missing price is none. */
function factsOf(known: readonly KnownContract[]): CollectedFacts {
  const read = (what: keyof typeof without): Set<PromotedVenueId> => new Set(PROMOTED_VENUE_IDS.filter((v) => !without[what].includes(v)));
  const [lists, prices, classes] = [read('lists'), read('prices'), read('classes')];
  const fromTable = known.filter((c) => c.listed && !lists.has(c.exchange as PromotedVenueId))
    .map(({ listed: _listed, ...contract }): ContractFacts => ({ ...contract, price: null }));
  return {
    contracts: [...contracts.filter((c) => lists.has(c.exchange as PromotedVenueId)), ...fromTable]
      .map((c) => (prices.has(c.exchange as PromotedVenueId) ? c : { ...c, price: null })),
    lists, prices, classes, classLists: {} as CollectedFacts['classLists'],
    failures: new Map((['classes', 'prices', 'lists'] as const).flatMap((what) => without[what].map((v) => [v, `${what}: it is down`] as const))),
  };
}

/** What WEEX's candles answered for TWDELTA on 2026-12-23, a contract it lists with a price; the text is our reader's. */
const http400 = await (async () => {
  vi.stubGlobal('fetch', async () => new Response('{"code":-1142,"msg":"Parameter \'symbol\' is invalid."}', { status: 400 }));
  const err = await upstreamFetch({ ...VENUE_FETCH_CONFIGS.WEEX, transientRetries: 0 }, { url: 'https://weex.test/' }).catch((e: unknown) => e);
  vi.unstubAllGlobals();
  return err as Error;
})();

const at = (ms: number): void => { vi.setSystemTime(ms); };
const tick = (): Promise<void> => _tickCoinNameJobForTest();
/** One run at the given number of hours after the first. SQLite never waits, so 76 runs in a row would keep the worker
 *  from answering vitest for a minute on a loaded machine, and that fails the whole suite. */
async function runAt(hours: number): Promise<void> {
  at(START + hours * HOUR_MS);
  await tick();
  await new Promise((resolve) => setImmediate(resolve));
}
const records = (): Promise<Record<string, unknown>[]> => dbQuery('SELECT * FROM coin_name_runs ORDER BY hour');
const lastRecord = async (): Promise<Record<string, unknown>> => (await records()).at(-1)!;
const names = (rows: readonly StoredName[]): Record<string, string | null> => Object.fromEntries(rows.map((row) => [idOf(row), row.name]));
/** The first few that differ: a diff of 10,845 rows helps nobody. */
function moved(now: Record<string, unknown>, before: Record<string, unknown>): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((id) => now[id] !== before[id])
    .slice(0, 5).map((id) => `${id}: ${String(before[id])} → ${String(now[id])}`);
}

const dropTables = (): void => dbExec('DROP TABLE IF EXISTS coin_names; DROP TABLE IF EXISTS coin_name_runs');
afterAll(dropTables);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  at(START);
  dropTables();
  createCoinNameTables();
  Object.assign(db, { schemas: 0, blocks: 0, diesAt: Infinity, recordFails: false, isDown: false });
  Object.assign(rule, { results: [], fails: false, sees: () => {} });
  Object.assign(net, { collect: () => {}, candles: async (exchange: string, key: string) => recordedCandles(exchange, key), asked: [], pauses: [] });
  contracts = DAY;
  without = { lists: [], prices: [], classes: [] };
  said = [];
  // Only the job's own lines: on Postgres the database says what it migrates, at a moment of its own.
  for (const method of ['log', 'warn'] as const) {
    vi.spyOn(console, method).mockImplementation((line: string) => { if (line.startsWith('[coin-names]')) said.push(line); });
  }
  vi.mocked(collectFacts).mockClear();
  _resetCoinNameJobForTest();
});
afterEach(() => {
  _resetCoinNameJobForTest();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Everything a run stored, compared field by field without a 10,845-row diff. */
const fieldsOf = (rows: readonly object[]): Record<string, string> => Object.fromEntries(rows.map((row) =>
  [idOf(row as StoredName), JSON.stringify(Object.entries(row).sort(([a], [b]) => (a < b ? -1 : 1)))]));
const EXPECTED_NAMES = Object.fromEntries(EXPECTED.map((row) => [idOf(row), row.name]));

describe('the recorded day', () => {
  it('has W1\'s names, and better ones for the stocks BingX had paused', () => {
    const w1 = new Map(W1_NAMES.map((row) => [idOf(row), row.name]));
    const other = EXPECTED.filter((row) => row.name !== w1.get(idOf(row))).map((row) => `${w1.get(idOf(row))} → ${row.name}`);
    expect(other).toHaveLength(22);
    expect(other).toEqual(expect.arrayContaining(['GMUS → GM', 'GMSTOCK → GM', 'RTXUS → RTXSTOCK']));
    expect(other.filter((change) => !/^\w+(US|STOCK) → /.test(change))).toEqual([]);
  });
});

describe('a run', () => {
  it('stores what the rule gave, field by field, and records it', async () => {
    await tick();
    const { rows, log } = rule.results.at(-1)!;
    const facts = new Map(DAY.map((c) => [idOf(c), c]));
    const expected = rows.map((row) => {
      const { base, display, assetClass } = facts.get(idOf(row))!;
      return { ...row, base, display, assetClass, namedHour: row.name === null ? null : HOUR, leftHour: null };
    });
    const stored = await loadNames();
    expect(stored).toHaveLength(10_845);
    expect(moved(fieldsOf(stored), fieldsOf(expected))).toEqual([]);
    expect(moved(names(stored), EXPECTED_NAMES), 'the recorded names of the day').toEqual([]);

    const { rule_ms, ran_at, ...record } = await lastRecord();
    expect(record).toEqual({
      hour: HOUR, contracts: 10_845, assets: new Set(EXPECTED.map((row) => row.asset)).size, nameless: 3,
      changed: 0, added: 10_845, gone: 0, unread: WITHOUT_CLOSES, closes_read: 807, from_table: '[]', log: JSON.stringify(log),
    });
    expect(new Date(ran_at as string).getTime()).toBe(START);
    expect(rule_ms).toBeGreaterThan(0);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/^\[coin-names\] 10845 contracts, \d+ assets, 3 without a name; 0 renamed, 10845 new, 0 gone; 807 closes read, 162 questions unread; 10845 rows written, rule \d+ ms$/);
  });

  it('an hour later, with the same facts: not one row written, one more record', async () => {
    await runAt(0);
    db.blocks = 0;
    await runAt(1);
    expect(db.blocks).toBe(0);
    const [first, second, ...more] = await records();
    expect(more).toEqual([]);
    expect([first.added, second.added, second.changed, second.gone, second.closes_read]).toEqual([10_845, 0, 0, 0, 0]);
  });

  it('is due an hour after the last record, whatever restarts in between', async () => {
    await runAt(0);
    for (const [minutes, runs] of [[10, 1], [59, 1], [60, 2], [61, 2], [119, 2], [120, 3]]) {
      _resetCoinNameJobForTest();
      await runAt(minutes / 60);
      expect([minutes, (await records()).length, vi.mocked(collectFacts).mock.calls.length]).toEqual([minutes, runs, runs]);
    }
  });

  it('a contract that leaves keeps its row and name, stands alone, and has the same name when it returns', async () => {
    await runAt(0);
    const before = await loadNames();
    const left = new Set(DAY.filter((c) => c.exchange === 'BYBIT' && c.symbol > 'B').map(idOf));
    contracts = DAY.filter((c) => !left.has(idOf(c)));
    await runAt(1);
    expect((await lastRecord()).gone).toBe(left.size);
    without.lists = ['BYBIT']; // what the table stands in with is what was listed last
    await runAt(2);
    without.lists = [];
    expect(await lastRecord()).toMatchObject({ gone: 0, added: 0, contracts: 10_845 - left.size });
    const away = await loadNames();
    expect(moved(names(away), names(before))).toEqual([]);
    expect(away.filter((row) => row.leftHour !== null).map(idOf).sort()).toEqual([...left].sort());
    for (const row of away) if (left.has(idOf(row))) expect([row.leftHour, row.asset]).toEqual([HOUR + 1, `BYBIT:${row.symbol}`]);

    contracts = DAY;
    await runAt(3);
    expect((await lastRecord()).added).toBe(left.size);
    expect(moved(fieldsOf(await loadNames()), fieldsOf(before))).toEqual([]);
  });

  it('each exchange dark for four runs, then back: no name moves, and its contracts come from the table', async () => {
    await runAt(0);
    const before = names(await loadNames());
    let hours = 0;
    for (const venue of PROMOTED_VENUE_IDS) {
      without = { lists: [venue], prices: [venue], classes: [] };
      for (let run = 0; run < 4; run++) await runAt(++hours);
      expect(JSON.parse((await lastRecord()).from_table as string)).toEqual([venue]);
      expect((await lastRecord()).contracts).toBe(10_845);
      expect(moved(names(await loadNames()), before), `${venue} dark`).toEqual([]);
      without = { lists: [], prices: [], classes: [] };
      await runAt(++hours);
      expect(moved(names(await loadNames()), before), `${venue} back`).toEqual([]);
    }
    expect((await records())).toHaveLength(1 + 15 * 5);
    expect(said.filter((line) => line.includes('from our table'))).toHaveLength(15);
    expect(said.filter((line) => line.includes('from its own list again'))).toHaveLength(15);
    expect(said.find((line) => line.includes('KUCOIN'))).toContain('lists: it is down');
  }, 180_000);

  it('goes on without some exchanges, but not without any list or any class', async () => {
    await runAt(0);
    for (const what of ['lists', 'classes'] as const) {
      without = { lists: [], prices: [], classes: [], [what]: [...PROMOTED_VENUE_IDS] };
      await runAt(1);
      expect(await records()).toHaveLength(1);
      expect(said.at(-1)).toContain(`no exchange gave its ${what === 'lists' ? 'list' : 'classes'}`);
    }
    const [hl, ...others] = PROMOTED_VENUE_IDS;
    without = { lists: [...others], prices: [...PROMOTED_VENUE_IDS], classes: [hl] };
    await runAt(1);
    expect(await records()).toHaveLength(2);
  });
});

describe('the first store', () => {
  it.each(['lists', 'prices', 'classes'] as const)('waits while one exchange gives no %s, looks every ten minutes, and says so once an hour', async (what) => {
    without[what] = ['XT'];
    for (let minute = 0; minute <= 60; minute++) await runAt(minute / 60);
    expect(await loadNames()).toEqual([]);
    expect(await records()).toEqual([]);
    expect(net.asked).toEqual([]);
    expect(vi.mocked(collectFacts)).toHaveBeenCalledTimes(7);
    expect(said).toHaveLength(2);
    expect(said[0]).toMatch(new RegExp(`missing: XT \\(${what}: it is down\\)$`));
    without[what] = [];
    await runAt(69 / 60);
    expect(await records()).toEqual([]);
    await runAt(70 / 60);
    expect(await records()).toHaveLength(1);
  });

  it('waits while BingX pauses its US stocks, looks every ten minutes, and says how many once an hour', async () => {
    contracts = NIGHT;
    for (let minute = 0; minute <= 60; minute++) await runAt(minute / 60);
    expect(await loadNames()).toEqual([]);
    expect(await records()).toEqual([]);
    expect(net.asked).toEqual([]);
    expect(vi.mocked(collectFacts)).toHaveBeenCalledTimes(7);
    expect(said).toEqual(Array(2).fill(
      '[coin-names] the first names wait for all 15 exchanges, still missing: BINGX (385 of 1,294 contracts without a price)',
    ));
    contracts = DAY;
    await runAt(70 / 60);
    expect(moved(names(await loadNames()), EXPECTED_NAMES)).toEqual([]);
    contracts = NIGHT; // a later run doesn't wait for them
    await runAt(130 / 60);
    expect(await records()).toHaveLength(2);
    expect(moved(names(await loadNames()), EXPECTED_NAMES)).toEqual([]);
  });

  it.each([[5, 1], [6, 0]])('with %i of 100 contracts of one exchange without a price: %i runs', async (unpriced, runs) => {
    const hundred = DAY.filter((c) => c.exchange === 'PHEMEX').slice(0, 100);
    contracts = [...DAY.filter((c) => c.exchange !== 'PHEMEX'), ...hundred.map((c, i) => (i < unpriced ? { ...c, price: null } : c))];
    await tick();
    expect(await records()).toHaveLength(runs);
    if (runs === 0) expect(said).toEqual([expect.stringContaining('missing: PHEMEX (6 of 100 contracts without a price)')]);
  });

  it('that dies in its third block starts over after a restart, and gives the names of an unbroken one', async () => {
    db.diesAt = 3;
    await runAt(0);
    const half = await loadNames();
    expect(half.length).toBeGreaterThan(500);
    expect(half.length).toBeLessThan(10_845);
    expect(await records()).toEqual([]);

    db.diesAt = Infinity;
    _resetCoinNameJobForTest();
    await tick();
    expect(rule.results.at(-1)!.rows).toHaveLength(10_845);
    expect(moved(names(await loadNames()), EXPECTED_NAMES)).toEqual([]);
    expect((await lastRecord()).added).toBe(10_845);
  });

  it('takes no name from an unfinished one', async () => {
    db.diesAt = 3;
    await runAt(0);
    const wrong = (await loadNames()).find((row) => row.name !== null)!;
    await dbQuery('UPDATE coin_names SET name = ? WHERE exchange = ? AND symbol = ? RETURNING symbol', ['WRONG', wrong.exchange, wrong.symbol]);
    db.diesAt = Infinity;
    _resetCoinNameJobForTest();
    await tick();
    expect(moved(names(await loadNames()), EXPECTED_NAMES)).toEqual([]);
  });
});

describe('a later store that dies between two blocks', () => {
  it('leaves no asset with two names, and the next tick finishes it as if it hadn\'t', async () => {
    // Most of BINANCE goes. Its contracts gave the assets their ids, so thousands of rows change.
    const leaves = (c: ContractFacts): boolean => c.exchange === 'BINANCE' && c.symbol > 'B';
    const run = async (diesAt: number): Promise<StoredName[]> => {
      dropTables();
      _resetCoinNameJobForTest();
      contracts = DAY;
      Object.assign(db, { blocks: 0, diesAt: Infinity });
      await runAt(0);
      contracts = DAY.filter((c) => !leaves(c));
      Object.assign(db, { blocks: 0, diesAt });
      await runAt(1);
      return loadNames();
    };
    const unbroken = await run(Infinity);
    const blocks = db.blocks;
    expect(blocks).toBeGreaterThan(10);
    for (const diesAt of [2, 7, blocks]) {
      const half = await run(diesAt);
      const called = new Map<string, Set<string | null>>();
      for (const { asset, assetName } of half) called.set(asset, (called.get(asset) ?? new Set()).add(assetName));
      expect([...called].filter(([, all]) => all.size > 1)).toEqual([]);
      expect(await records()).toHaveLength(1);
      db.diesAt = Infinity;
      await runAt(1 + 1 / 60);
      expect(await records()).toHaveLength(2);
      expect(moved(fieldsOf(await loadNames()), fieldsOf(unbroken))).toEqual([]);
    }
  });

  it('counts a price miss once, however often the hour is tried', async () => {
    await runAt(0);
    const linked = new Set((await loadNames()).filter((row) => row.linked && row.exchange === 'BINGX').map(idOf));
    contracts = DAY.map((c) => (linked.has(idOf(c)) ? { ...c, price: c.price! * 1.1 } : c));
    const misses = async (): Promise<number[]> => (await loadNames()).map((row) => row.misses).filter((n) => n > 0);
    db.recordFails = true; // the names are stored, the run isn't
    for (const minutes of [60, 61, 62]) await runAt(minutes / 60);
    expect(await records()).toHaveLength(1);
    const once = await misses();
    expect(once.length).toBeGreaterThan(10);
    expect(new Set(once)).toEqual(new Set([1]));
    db.recordFails = false;
    await runAt(63 / 60);
    expect(await records()).toHaveLength(2);
    expect(await misses()).toEqual(once);
    await runAt(123 / 60);
    expect(await misses()).toEqual(once.map(() => 2));
  });
});

describe('the closes', () => {
  const askedOf = (exchange: string): string[] => net.asked.filter((ask) => ask.exchange === exchange).map((ask) => ask.key);

  it('are the 78 closed hours before this one, asked one by one as batch work, with a pause', async () => {
    await tick();
    expect(new Set(net.asked.map(({ interval, from, as }) => `${interval} ${HOUR - from / HOUR_MS} ${as}`))).toEqual(new Set(['1h 78 batch']));
    const count = (exchange: string): number => askedOf(exchange).length;
    expect(net.pauses.filter((ms) => ms === 5_000)).toHaveLength(count('WEEX') - 1);
    expect(net.pauses.filter((ms) => ms === 400)).toHaveLength(net.asked.length - count('WEEX') - 14);
    expect(net.pauses).toHaveLength(net.asked.length - 15);
  });

  it('leave out the running hour, and an hour without a price', async () => {
    const seen: NamingInput['closes'][] = [];
    net.candles = async () => [
      { time: (HOUR - 2) * HOUR_MS, close: 5 }, { time: (HOUR - 1) * HOUR_MS, close: NaN }, { time: HOUR * HOUR_MS, close: 7 },
    ];
    rule.sees = ({ closes }) => { seen.push(closes); };
    await tick();
    expect(new Set(Object.values(seen.at(-1)!).map((closes) => JSON.stringify(closes)))).toEqual(new Set([`{"${HOUR - 2}":5}`]));
  });

  it('aren\'t asked of a contract without a price, nor of one whose key reaches another contract', async () => {
    await runAt(0);
    expect(askedOf('BINGX')).toHaveLength(191);
    contracts = DAY.map((c) => (c.exchange === 'BINGX' ? { ...c, price: null } : c));
    await runAt(24);
    expect(askedOf('BINGX')).toHaveLength(191);
    expect(rule.results[0].needed).toContainEqual(['BINANCE', 'CATUSDT']);
    expect(askedOf('BINANCE')).not.toContain('CAT');
    expect(askedOf('BINANCE').length).toBeGreaterThan(51);
  });

  it('are read again after a day, and kept when that fails', async () => {
    await runAt(0);
    const first = net.asked.length;
    for (const hours of [1, 23]) await runAt(hours);
    expect(net.asked).toHaveLength(first);
    const { unread } = await lastRecord();
    net.candles = async () => { throw new Error('it is down'); };
    let withCloses = 0;
    rule.sees = ({ closes }) => { withCloses = Object.values(closes).filter((hours) => Object.keys(hours).length > 0).length; };
    await runAt(24);
    const exchanges = new Set(rule.results.at(-1)!.needed.map(([exchange]) => exchange));
    expect(exchanges.size).toBeGreaterThan(10);
    expect(net.asked).toHaveLength(first + exchanges.size); // one contract an exchange, and no more
    expect(await lastRecord()).toMatchObject({ closes_read: 0, unread });
    await runAt(25);
    expect(withCloses).toBe(807);
  });

  it.each([
    ['a 429', () => new UpstreamRateLimitError('X', 'hot', null)],
    ['our own budget', () => new WeightBudgetSkipError('X', 1)],
    ['any failure we can\'t place', () => new Error('code 510: too frequent')],
  ])('%s on the second contract ends the exchange\'s reads for this run, and the next one asks the others first', async (_, refusal) => {
    const asks = new Map<string, number>();
    let gave = 0;
    net.candles = async (exchange, key) => {
      asks.set(exchange, (asks.get(exchange) ?? 0) + 1);
      if (asks.get(exchange) === 2) throw refusal();
      const candles = recordedCandles(exchange, key);
      if (candles.length > 0) gave++;
      return candles;
    };
    await runAt(0);
    expect(gave).toBeGreaterThan(10);
    expect([...asks.values()]).toEqual(Array(15).fill(2));
    const { unread } = rule.results.at(-1)!;
    expect(unread).toBeGreaterThan(0);
    expect(await lastRecord()).toMatchObject({ unread, closes_read: gave });
    expect(said.at(-1)).toContain(`${unread} questions unread`);
    for (const exchange of PROMOTED_VENUE_IDS) expect(said.at(-1)).toContain(`${exchange} (reads ended: ${refusal().message})`);
    const [read, refused] = askedOf('ASTER');

    const firstRuns = rule.results.length;
    await runAt(1);
    const later = askedOf('ASTER').slice(2);
    expect(later).toHaveLength(17);
    expect(later).not.toContain(read);
    expect(later.at(-1)).toBe(refused);
    const keyOf = new Map(DAY.map((c) => [idOf(c), c.key]));
    const notAsked = rule.results[firstRuns].needed.filter(([on, symbol]) => !askedOf(on).includes(keyOf.get(`${on}|${symbol}`)!));
    expect(notAsked).toEqual([['BINANCE', 'CATUSDT']]); // its key reaches another contract
    expect(moved(names(await loadNames()), EXPECTED_NAMES)).toEqual([]);
  });

  describe('of an exchange that takes its time', () => {
    beforeEach(() => {
      vi.useRealTimers();
      // The database's pool has set timers of its own by now, and must still be able to clear them.
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: START, shouldClearNativeTimers: true });
    });

    it('count after 200 seconds; one that never comes ends its exchange for this run, and no other', async () => {
      net.candles = async (exchange, key) => {
        if (exchange === 'ASTER' && askedOf('ASTER').length === 1) await vi.advanceTimersByTimeAsync(200_000);
        if (exchange === 'ASTER' && askedOf('ASTER').length === 2) {
          await vi.advanceTimersByTimeAsync(330_000);
          return new Promise<never>(() => {});
        }
        return recordedCandles(exchange, key);
      };
      await runAt(0);
      expect(askedOf('ASTER')).toHaveLength(2);
      expect(askedOf('BINGX')).toHaveLength(191);
      expect(await records()).toHaveLength(1);
      expect(said.at(-1)!.match(/\w+ \(reads ended.*?\)/g)).toEqual(['ASTER (reads ended: no answer in 330 s)']);
    });

    it('stop 45 minutes into the run; it is stored, and the next one asks for the rest', async () => {
      net.collect = () => { vi.setSystemTime(Date.now() + 10 * 60_000); };
      net.candles = async (exchange, key) => {
        if (exchange === 'WEEX') await vi.advanceTimersByTimeAsync(100_000);
        return recordedCandles(exchange, key);
      };
      await runAt(0);
      const first = askedOf('WEEX');
      expect(first).toHaveLength(21); // 10 minutes for the facts, then one every 100 seconds
      expect(askedOf('BINGX')).toHaveLength(191);
      const { unread } = await lastRecord();
      expect(unread).toBeGreaterThan(WITHOUT_CLOSES);
      expect(said.at(-1)).toContain(`${unread} questions unread`);
      expect(said.at(-1)!.match(/\w+ \(reads ended.*?\)/g)).toEqual(['WEEX (reads ended: the run\'s 45 minutes are over)']);

      net.candles = async (exchange, key) => recordedCandles(exchange, key);
      await runAt(1);
      const later = askedOf('WEEX').slice(21);
      expect(later.filter((key) => first.includes(key))).toEqual([]);
      const { needed } = rule.results.at(-1)!;
      const open = needed.filter(([on]) => on === 'WEEX').map(([on, symbol]) => DAY.find((c) => c.exchange === on && c.symbol === symbol)!.key);
      expect(open.length).toBeGreaterThan(21);
      expect(open.filter((key) => !askedOf('WEEX').includes(key))).toEqual([]);
      expect(moved(names(await loadNames()), EXPECTED_NAMES)).toEqual([]);
    });
  });

  it.each([
    ['closed', () => new VenueMarketClosedError({ venue: 'X', coin: 'X', symbol: 'X', source: 'in_band' } as never)],
    ['refused', () => new VenueSymbolRefusedError('X', 1, 'no such symbol')],
    ['old candles', () => Object.create(StaleUpstreamWindowError.prototype) as Error],
    ['HTTP 400', () => http400],
    ['no candle at all', () => null],
  ])('an exchange\'s answer about one contract (%s) ends nothing, and isn\'t asked for again that day', async (_, answer) => {
    net.candles = async () => {
      const err = answer();
      if (err) throw err;
      return [];
    };
    await runAt(0);
    expect(askedOf('ASTER')).toHaveLength(18);
    const asked = net.asked.length;
    expect((await lastRecord()).closes_read).toBe(0);
    await runAt(23);
    expect(net.asked).toHaveLength(asked);
    await runAt(24);
    expect(askedOf('ASTER')).toHaveLength(2 * 18);
  });
});

describe('the minute timer', () => {
  it.each([
    ['the exchanges', (broken: boolean) => { net.collect = () => { if (broken) throw new Error('it broke'); }; }, 'it broke'],
    ['the rule', (broken: boolean) => { rule.fails = broken; }, 'the rule is broken'],
    ['the database', (broken: boolean) => { db.isDown = broken; }, 'the connection is gone'],
  ])('survives a failure of %s, says so once, and tries again', async (_, breaks, why) => {
    breaks(true);
    for (const minutes of [0, 1, 2]) await expect(runAt(minutes / 60)).resolves.toBeUndefined();
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(why);
    breaks(false);
    expect(await records()).toEqual([]);
    await runAt(3 / 60);
    expect(await records()).toHaveLength(1);
    breaks(true);
    await runAt(2);
    expect(said.filter((line) => line.includes(why))).toHaveLength(2);
    breaks(false);
    await runAt(2 + 1 / 60); // a later run that is due doesn't wait either
    expect(await records()).toHaveLength(2);
  });

  it('makes the tables until the database has answered once, and again after a failure', async () => {
    const schemas = async (...minutes: number[]): Promise<number> => {
      const before = db.schemas;
      for (const minute of minutes) await runAt(minute / 60);
      return db.schemas - before;
    };
    db.isDown = true;
    expect(await schemas(0, 1)).toBe(2);
    db.isDown = false;
    expect(await schemas(...Array.from({ length: 61 }, (_, i) => 2 + i))).toBe(1);
    expect(await records()).toHaveLength(2);
    db.isDown = true;
    expect(await schemas(63)).toBe(0);
    db.isDown = false;
    expect(await schemas(64, 65)).toBe(1);
  });

  it('never has two runs at once', async () => {
    await Promise.all([tick(), tick(), tick()]);
    expect(vi.mocked(collectFacts)).toHaveBeenCalledTimes(1);
    expect(await records()).toHaveLength(1);
  });

  it('starts once, a minute apart, lets the process end, and never starts in a test', () => {
    const timer = { unref: vi.fn() };
    const started = vi.spyOn(globalThis, 'setInterval').mockReturnValue(timer as never);
    vi.spyOn(globalThis, 'clearInterval').mockReturnValue(undefined);
    startCoinNameJob();
    expect(started).not.toHaveBeenCalled();
    vi.stubEnv('VITEST', '');
    startCoinNameJob();
    startCoinNameJob();
    expect(started).toHaveBeenCalledTimes(1);
    expect(started.mock.calls[0][1]).toBe(60_000);
    expect(timer.unref).toHaveBeenCalledTimes(1);
  });
});
