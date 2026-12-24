/**
 * coin-name-job.ts — names the contracts of all 15 exchanges once an hour and keeps the names (OPS-COIN-NAMES-W2).
 *
 * A RUN: the facts of now → the rule → the hourly closes it asks for → the rule again → store → record.
 *
 * THE FIRST RUN DECIDES FOR GOOD, because a name once given stays. So it waits until every exchange gave its list, its
 * prices and its classes, and until none has more than 5 % of its contracts without a price: BingX pauses its US stocks
 * for hours (385 of 1,294 at 04:00Z on 2026-12-23, 10 at 18:37Z), and names nobody could confirm would stay. Later runs
 * do without what is missing: names and classes come from the table then. No run waits for all closes: a name given
 * without them comes right in the next run that has them (all but one coin's, replayed on 2026-12-23).
 *
 * AN HOUR LIES BETWEEN TWO RUNS, counted from when the last recorded one read its prices, whatever restarts in between:
 * the rule lets go of a contract at its third price miss in a row, and that must mean three hours, not three minutes.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { AssetClassSnapshot } from './asset-class-detection.js';
import { processScopedTag } from './caller-tags.js';
import { PROMOTED_VENUE_IDS } from './capabilities.js';
import type { PromotedVenueId } from './capabilities.js';
import { answersToItsKey, collectFacts, withinReadLimit } from './coin-name-facts.js';
import type { CollectedFacts, KnownContract } from './coin-name-facts.js';
import { createCoinNameTables, lastRunAt, loadNames, recordRun, storeNames } from './coin-name-store.js';
import type { StoredName } from './coin-name-store.js';
import { nameContracts } from './coin-names.js';
import type { ContractFacts, NamingResult } from './coin-names.js';
import { StaleUpstreamWindowError, VenueMarketClosedError, VenueSymbolRefusedError } from './errors.js';
import { getAdapter } from './exchange-adapter.js';
import { runAsBatch } from './upstream-weight-budget.js';

const TICK_MS = 60_000;
const HOUR_MS = 60 * 60_000;
/** The first run waits while an exchange has a larger share of its contracts without a price. */
const MAX_UNPRICED = 0.05;
/** What the first run waits for can take hours, and one look at all exchanges is 29 MB: every minute, 1.7 GB an hour. */
const WAITING_LOOK_MS = 10 * 60_000;

/** A contract's hourly closes, by hour since 1970. */
interface Reading {
  askedAt: number;
  /** False when the exchange didn't answer. Then `closes` are the ones it gave before. */
  answered: boolean;
  closes: Record<number, number>;
}

/** What one run leaves for the next. A restart forgets it, and the tables hold all that must last. */
interface Job {
  timer: NodeJS.Timeout | null;
  running: boolean;
  /** Whether the tables are there. On Postgres every query of the server waits behind a schema statement, so none goes
   *  out while the database answers. */
  hasTables: boolean;
  /** The table as the last recorded run left it. A run that dies while storing has changed the table already; the next
   *  attempt must not count its price misses again. */
  base: { recordedAt: number | null; names: StoredName[] } | null;
  classLists: AssetClassSnapshot | null;
  /** By `EXCHANGE|symbol`. */
  closes: Map<string, Reading>;
  /** The exchanges without a list, so one outage is one line. */
  dark: Set<PromotedVenueId>;
  /** When we last said what the first run waits for. */
  waitingSaidAt: number;
  /** Before this, a first run that waits doesn't look again. */
  looksAgainAt: number;
  /** What is being reported as failing. */
  failing: string | null;
}
const newJob = (): Job => ({
  timer: null, running: false, hasTables: false, base: null, classLists: null, closes: new Map(), dark: new Set(),
  waitingSaidAt: -Infinity, looksAgainAt: -Infinity, failing: null,
});
let job = newJob();

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const idOf = ({ exchange, symbol }: { exchange: string; symbol: string }): string => `${exchange}|${symbol}`;
const byId = <T extends { exchange: string; symbol: string }>(rows: readonly T[]): Map<string, T> => new Map(rows.map((row) => [idOf(row), row]));

// ── The closes ──

/** The rule compares the 72 hours before this one and asks for 40 of them. A reading a day old still has 48. */
const CLOSES_HOURS = 78;
const READ_AGAIN_MS = 24 * HOUR_MS;
/** An older reading has no hour left that the rule reads. */
const FORGET_MS = CLOSES_HOURS * HOUR_MS;
/** How far into a run closes are asked for. One slow exchange would hold up the names of all, and the next run. */
const CLOSES_UNTIL_MS = 45 * 60_000;
const PAUSE_MS = 400;
/** WEEX refuses candles that come faster than this (measured at 1.5 s on 2026-12-23). */
const LONGER_PAUSE_MS: Partial<Record<PromotedVenueId, number>> = { WEEX: 5_000 };

/**
 * What an exchange says about one contract. Any other failure is about the exchange. WEEX lists contracts whose candles
 * it answers with a plain HTTP 400 (TWDELTA on 2026-12-23); a limit has a status of its own (403, 418, 429).
 */
const isAnswer = (err: unknown): boolean =>
  err instanceof VenueMarketClosedError || err instanceof VenueSymbolRefusedError || err instanceof StaleUpstreamWindowError
  || /\bAPI 400\b/.test(messageOf(err));

/**
 * Asks one exchange for the closes of its contracts, one at a time. Customers share the exchange's limits, so the first
 * refusal ends it for this run, and so does any other failure: we can't tell every exchange's limit code from an outage.
 * From `until` on it asks nothing more. The next run goes on with the contracts that weren't asked. Returns how many it
 * gave, and what ended it.
 */
async function readFrom(
  exchange: PromotedVenueId, contracts: readonly ContractFacts[], hour: number, until: number, closes: Job['closes'],
): Promise<{ read: number; endedBy: string | null }> {
  const askedAt = (contract: ContractFacts): number => closes.get(idOf(contract))?.askedAt ?? 0;
  let read = 0;
  for (const [i, contract] of [...contracts].sort((a, b) => askedAt(a) - askedAt(b)).entries()) {
    if (Date.now() >= until) return { read, endedBy: `the run's ${CLOSES_UNTIL_MS / 60_000} minutes are over` };
    if (i > 0) await sleep(LONGER_PAUSE_MS[exchange] ?? PAUSE_MS);
    const reading: Reading = { askedAt: Date.now(), answered: true, closes: {} };
    try {
      const candles = await withinReadLimit(getAdapter(exchange).getCandles(contract.key, '1h', (hour - CLOSES_HOURS) * HOUR_MS));
      for (const { time, close } of candles) {
        const opened = Math.floor(time / HOUR_MS);
        if (opened < hour && close > 0) reading.closes[opened] = close;
      }
      if (candles.length > 0) read++;
    } catch (err) {
      if (!isAnswer(err)) {
        closes.set(idOf(contract), { ...reading, answered: false, closes: closes.get(idOf(contract))?.closes ?? {} });
        return { read, endedBy: messageOf(err) };
      }
    }
    closes.set(idOf(contract), reading);
  }
  return { read, endedBy: null };
}

/**
 * Reads what the rule needs and we don't have, from all exchanges side by side.
 * The rule needs none of a contract without a price. That one is paused, and BingX bans who keeps asking about it.
 */
async function readCloses(
  needed: NamingResult['needed'], contracts: ReadonlyMap<string, ContractFacts>, hour: number, until: number, closes: Job['closes'],
): Promise<{ closesRead: number; ended: string[] }> {
  const now = Date.now();
  for (const [id, { askedAt }] of closes) if (now - askedAt >= FORGET_MS) closes.delete(id);
  const due = needed.map(([exchange, symbol]) => contracts.get(idOf({ exchange, symbol }))!).filter((contract) => {
    const last = closes.get(idOf(contract));
    return answersToItsKey(contract) && !(last?.answered && now - last.askedAt < READ_AGAIN_MS);
  });
  const results = await Promise.all(PROMOTED_VENUE_IDS.map(async (exchange) => ({
    exchange,
    ...await runAsBatch(
      () => readFrom(exchange, due.filter((contract) => contract.exchange === exchange), hour, until, closes),
      processScopedTag('coin_names'),
    ),
  })));
  return {
    closesRead: results.reduce((sum, { read }) => sum + read, 0),
    ended: results.flatMap(({ exchange, endedBy }) => (endedBy === null ? [] : [`${exchange} (reads ended: ${endedBy})`])),
  };
}

// ── A run ──

const known = ({ exchange, symbol, base, key, call, display, assetClass, leftHour }: StoredName): KnownContract =>
  ({ exchange: exchange as PromotedVenueId, symbol, base, key, call, display, assetClass, listed: leftHour === null });

/** The rows to store: this hour's, and the ones of the contracts that have left since. */
function rowsToStore(
  rows: NamingResult['rows'], contracts: ReadonlyMap<string, ContractFacts>, given: ReadonlyMap<string, StoredName>,
  table: readonly StoredName[], hour: number,
): StoredName[] {
  const now = rows.map((row): StoredName => {
    const { base, display, assetClass } = contracts.get(idOf(row))!;
    const before = given.get(idOf(row));
    const namedHour = row.name === null ? null : before?.name === row.name ? before.namedHour : hour;
    return { ...row, base, display, assetClass, namedHour, leftHour: null };
  });
  // An asset's id is one run's. Out of the runs, a contract can keep none but its own.
  const gone = table.filter((row) => !contracts.has(idOf(row)))
    .map((row) => (row.leftHour === null ? { ...row, asset: `${row.exchange}:${row.symbol}`, leftHour: hour } : row));
  return [...now, ...gone];
}

const missingFrom = (read: ReadonlySet<PromotedVenueId>): PromotedVenueId[] => PROMOTED_VENUE_IDS.filter((venue) => !read.has(venue));
const told = (troubles: Iterable<[PromotedVenueId, string]>): string => [...troubles].map(([venue, why]) => `${venue} (${why})`).join(', ');

/** The exchanges that gave prices, but too few to start from, and how many contracts have none. */
function tooFewPrices({ contracts, prices }: CollectedFacts): [PromotedVenueId, string][] {
  return [...prices].flatMap((venue): [PromotedVenueId, string][] => {
    const all = contracts.filter((contract) => contract.exchange === venue);
    const unpriced = all.filter((contract) => contract.price === null);
    if (unpriced.length <= MAX_UNPRICED * all.length) return [];
    const [some, total] = [unpriced, all].map(({ length }) => length.toLocaleString('en-US'));
    return [[venue, `${some} of ${total} contracts without a price`]];
  });
}

/** One line when an exchange stops giving its list, and one when it is back. */
function reportDark({ lists, failures }: CollectedFacts, j: Job): void {
  for (const venue of PROMOTED_VENUE_IDS) {
    if (!lists.has(venue) && !j.dark.has(venue)) {
      j.dark.add(venue);
      console.warn(`[coin-names] ${venue}: its contracts come from our table until its list can be read again (${failures.get(venue)})`);
    } else if (lists.has(venue) && j.dark.delete(venue)) {
      console.warn(`[coin-names] ${venue}: its contracts come from its own list again`);
    }
  }
}

async function runIfDue(j: Job): Promise<void> {
  if (!j.hasTables) createCoinNameTables();
  const recordedAt = await lastRunAt();
  j.hasTables = true;
  const ranAt = Date.now();
  if (recordedAt === null ? ranAt < j.looksAgainAt : ranAt - recordedAt < HOUR_MS) return;

  const table = await loadNames();
  // Names without a record are an unfinished first store: no run stands behind them.
  if (j.base?.recordedAt !== recordedAt) j.base = { recordedAt, names: recordedAt === null ? [] : table };
  const { names } = j.base!;
  const given = byId(names);
  const facts = await collectFacts(names.map(known), j.classLists);
  j.classLists = facts.classLists;
  if (recordedAt === null) {
    const unpriced = tooFewPrices(facts);
    if (unpriced.length > 0 || [facts.lists, facts.prices, facts.classes].some((read) => missingFrom(read).length > 0)) {
      j.looksAgainAt = ranAt + WAITING_LOOK_MS;
      if (ranAt - j.waitingSaidAt >= HOUR_MS) {
        j.waitingSaidAt = ranAt;
        console.warn(`[coin-names] the first names wait for all ${PROMOTED_VENUE_IDS.length} exchanges, still missing: ${told([...facts.failures, ...unpriced])}`);
      }
      return;
    }
  }
  if (facts.lists.size === 0) throw new Error('no exchange gave its list');
  if (facts.classes.size === 0) throw new Error('no exchange gave its classes');
  reportDark(facts, j);

  const hour = Math.floor(ranAt / HOUR_MS);
  const contracts = byId(facts.contracts);
  let ruleMs = 0;
  const name = (): NamingResult => {
    const from = performance.now();
    const closes = Object.fromEntries([...j.closes].map(([id, reading]) => [id, reading.closes]));
    const result = nameContracts({ hour, contracts: facts.contracts, closes, given: names });
    ruleMs = Math.max(ruleMs, Math.round(performance.now() - from));
    return result;
  };
  let result = name();
  const { closesRead, ended } = await readCloses(result.needed, contracts, hour, ranAt + CLOSES_UNTIL_MS, j.closes);
  if (closesRead > 0) result = name();

  const { rows, unread, log } = result;
  const written = await storeNames(table, rowsToStore(rows, contracts, given, table, hour));
  const wasListed = (row: { exchange: string; symbol: string }): boolean => given.get(idOf(row))?.leftHour === null;
  const run = {
    ranAt, hour, contracts: rows.length, assets: new Set(rows.map((row) => row.asset)).size,
    nameless: rows.filter((row) => row.name === null).length,
    changed: rows.filter((row) => given.has(idOf(row)) && given.get(idOf(row))!.name !== row.name).length,
    added: rows.filter((row) => !wasListed(row)).length,
    gone: names.filter((row) => row.leftHour === null && !contracts.has(idOf(row))).length,
    unread, closesRead, fromTable: missingFrom(facts.lists), log, ruleMs,
  };
  await recordRun(run);
  const troubles = [...(facts.failures.size > 0 ? [`not read: ${told(facts.failures)}`] : []), ...ended];
  console.log(`[coin-names] ${run.contracts} contracts, ${run.assets} assets, ${run.nameless} without a name; `
    + `${run.changed} renamed, ${run.added} new, ${run.gone} gone; ${run.closesRead} closes read, ${run.unread} questions unread; `
    + `${written} rows written, rule ${run.ruleMs} ms${troubles.map((trouble) => `; ${trouble}`).join('')}`);
}

/** Never throws: a failure is reported once, until a tick gets through, and the next tick tries again. */
async function tick(j: Job): Promise<void> {
  if (j.running) return;
  j.running = true;
  try {
    await runIfDue(j);
    j.failing = null;
  } catch (err) {
    j.hasTables = false;
    const why = messageOf(err);
    if (why !== j.failing) console.warn(`[coin-names] no run (${why}); the names stay as they are, next try in a minute`);
    j.failing = why;
  } finally {
    j.running = false;
  }
}

/** HTTP server only: looks once a minute whether a run is due. Starting it twice changes nothing, and a test starts none. */
export function startCoinNameJob(): void {
  if (job.timer || process.env.VITEST) return;
  const j = job;
  j.timer = setInterval(() => void tick(j), TICK_MS);
  j.timer.unref();
}

/** Test seam: one look of the timer. */
export const _tickCoinNameJobForTest = (): Promise<void> => tick(job);

/** Test seam: what a restart does. */
export function _resetCoinNameJobForTest(): void {
  if (job.timer) clearInterval(job.timer);
  job = newJob();
}
