/**
 * coin-name-check: does a code go out, and does every contract answer to its name? (OPS-COIN-NAMES-W6 CH3)
 *
 * The daily run is `ops/cron/coin-name-check.sh`. By hand it writes nothing either:
 *
 *   echo '{"last":null,"bot":null}' | docker exec -i <app container> node /app/dist/scripts/coin-name-check.js --check
 *
 *   --check      stdin: `last`, the record of the last run or null, and `bot`, the bot's log lines of a day or null
 *   --self-test  prove on planted days that each fault is found, and that a clean day has none. No network, no table
 *
 * `COIN_NAME_CHECK_RECORD=` holds the record. Gate on the last line, `COIN_NAME_CHECK_VERDICT=`:
 *   PASS           exit 0   everything was read, and none of the four counts is above 0
 *   FAIL           exit 1   a code went out, a name leads nowhere or to another asset, or two contracts have one name
 *   INDETERMINATE  exit 3   no fault, but a source gave no answer; `unread` names it
 * A contract without a name, one that is paused and one that has a new name are news, never a FAIL. But when more than 1
 * in 10 of an exchange's trading contracts have no name, its names count as unread: the table has lost them.
 *
 * IT DOESN'T ASK THE RULE WHETHER THE RULE IS RIGHT. What a code looks like is said here once more, and which asset a
 * contract is on is held against the prices of the hour, which no name can change.
 *
 * WHAT WASN'T READ IS NOT 0. A silent source is asked twice more. What the last record knew about it stays in this one,
 * or its page would come a second time.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { PROMOTED_VENUE_IDS } from '../lib/capabilities.js';
import type { PromotedVenueId } from '../lib/capabilities.js';
import { COIN_NAMES_SINCE, coinNames } from '../lib/coin-name-edge.js';
import type { CoinNames } from '../lib/coin-name-edge.js';
import { collectFacts, withinReadLimit } from '../lib/coin-name-facts.js';
import type { CollectedFacts } from '../lib/coin-name-facts.js';
import { lastRunAt, loadNames } from '../lib/coin-name-store.js';
import type { StoredName } from '../lib/coin-name-store.js';
import type { ContractFacts } from '../lib/coin-names.js';
import { findingKey } from '../lib/finding-key.js';
import { dbQuery } from '../lib/performance-db.js';
import { isExcused, scanNames, wayBack } from '../lib/scan-name-reach.js';
import type { WayBack } from '../lib/scan-name-reach.js';
import { runScript } from '../lib/script-lifecycle.js';

const EXIT = { PASS: 0, FAIL: 1, INDETERMINATE: 3 } as const;
type Verdict = keyof typeof EXIT;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const LONGEST_NAME = 20;
const CODE = /^NC[A-Z0-9]{7,}|2(USD[TC]?|EUR|GBP|JPY)$|[_:/ a-z]/;
/** Is this text an exchange's code and no name? `raw`: the listed contracts' symbols that aren't their keys. */
export const isCode = (text: string, raw: ReadonlySet<string>): boolean => text.length > LONGEST_NAME || CODE.test(text) || raw.has(text);

// ── What one check reads ──

/** One exchange, as far as it answered. */
interface Venue {
  contracts: readonly ContractFacts[] | null;
  /** Does it trade the contract now, by its own status? */
  trades: ((symbol: string) => boolean) | null;
  priced: boolean;
  /** The symbol of a trading contract to the one its usual name leads to; null when that is none. */
  leads: Map<string, string | null>;
}

/** The texts one channel sent: how many things were looked at, and whether some of its texts are not here. */
interface Sent { texts: string[]; of: number; more?: boolean }

interface Reading {
  at: number;
  table: { rows: readonly StoredName[]; ranAt: number } | null;
  /** Do our answers carry the names of the table? */
  inUse: boolean;
  venues: ReadonlyMap<PromotedVenueId, Venue>;
  webhooks: Sent | null;
  bot: Sent | null;
  page: Sent | null;
}

// ── What it says ──

const FAULTS = ['codes_sent', 'out_of_reach', 'wrong_asset', 'twice'] as const;
type Count = (typeof FAULTS)[number] | 'excused' | 'paused' | 'renamed';
type Lists = Record<Exclude<Count, 'paused'>, string[]>;

/** What the next run needs of this one. A contract is `EXCHANGE|symbol`. */
interface Kept {
  /** Contracts that trade without a usual name, and the day that was first seen. */
  nameless: Array<[string, string]>;
  /** Contracts whose price is off their asset's, by how many percent. */
  off: Array<[string, number]>;
  /** What a person must act on. The pager sends a key once. */
  actions: Array<{ key: string; say: string }>;
}

export interface CheckRecord extends Kept, Record<Count, number> {
  v: 1;
  at: string;
  verdict: Verdict;
  unread: string[];
  /** What each count is out of. */
  of: Record<'listed' | 'trading' | 'named' | 'reached' | 'compared' | 'webhooks' | 'bot' | 'page', number>;
  found: Lists;
  /** How many entries of a list are left out here, for the size. */
  cut: Record<string, number>;
}

const PAGED_AFTER_DAYS = 7;
const OLDEST_RUN_MS = 3 * HOUR;
/** The part of an exchange's trading contracts that can be without a name as news. On a usual day it is 1 in 900. */
const MOST_NAMELESS = 0.1;
/** A price further off than this is another asset's. The widest ever seen on the right one was 23 %. */
const FURTHEST_OFF = 0.25;
const FEWEST_OTHERS = 3;

const idOf = ({ exchange, symbol }: Pick<StoredName, 'exchange' | 'symbol'>): string => `${exchange}|${symbol}`;
const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const median = (numbers: readonly number[]): number => {
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const grouped = <T>(items: readonly T[], by: (item: T) => string): Map<string, T[]> => {
  const groups = new Map<string, T[]>();
  for (const item of items) groups.set(by(item), [...(groups.get(by(item)) ?? []), item]);
  return groups;
};

/** The record of what was read. `last`: the record before it. */
export function judge(read: Reading, last: Partial<Kept> | null): CheckRecord {
  const found: Lists = { codes_sent: [], out_of_reach: [], wrong_asset: [], twice: [], excused: [], renamed: [] };
  const unread: string[] = [];
  const today = dayOf(read.at);

  const rows = (read.table?.rows ?? []).filter((row) => row.leftHour === null);
  const rowOf = new Map(rows.map((row) => [idOf(row), row]));
  if (!read.table) unread.push('names');
  else if (read.at - read.table.ranAt > OLDEST_RUN_MS) unread.push('last naming run');
  if (read.table && !read.inUse) unread.push('names in use');

  const listed = new Map<string, ContractFacts>();
  const trading = new Map<string, ContractFacts>();
  let paused = 0;
  /** Contracts that the exchange's own list, read now, no longer has. */
  const isGone = (id: string): boolean => !listed.has(id) && Boolean(read.venues.get(id.split('|')[0] as PromotedVenueId)?.contracts);
  for (const [exchange, { contracts, trades, priced }] of read.venues) {
    const now = (trades && contracts?.filter(({ symbol }) => trades(symbol))) ?? [];
    for (const contract of contracts ?? []) listed.set(idOf(contract), contract);
    for (const contract of now) trading.set(idOf(contract), contract);
    if (trades && contracts) paused += contracts.length - now.length;
    if (!contracts) unread.push(`${exchange} list`);
    else if (now.length === 0) unread.push(`${exchange} status`);
    if (contracts && !priced) unread.push(`${exchange} prices`);
    if (read.table && now.filter((contract) => !rowOf.get(idOf(contract))?.name).length / now.length > MOST_NAMELESS) unread.push(`${exchange} names`);
  }

  // A code, wherever a name goes out.
  const raw = new Set([...rows, ...listed.values()].flatMap(({ symbol, key }) => (symbol === key ? [] : [symbol])));
  const named = [...trading.keys()].flatMap((id) => rowOf.get(id)?.name ? [rowOf.get(id)!] : []);
  for (const row of named) if (isCode(row.name!, raw)) found.codes_sent.push(`name of ${idOf(row)}: ${row.name}`);
  for (const [channel, sent] of Object.entries({ webhooks: read.webhooks, bot: read.bot, 'public page': read.page })) {
    if (!sent || sent.more) unread.push(channel);
    for (const text of new Set(sent?.texts)) if (isCode(text, raw)) found.codes_sent.push(`${channel}: ${text}`);
  }

  // Two contracts of one exchange under one name.
  const twins = [...grouped(rows.filter(({ name }) => name !== null), ({ exchange, name }) => `${exchange}|${name}`)].filter(([, two]) => two.length > 1);
  for (const [id, two] of twins) found.twice.push(`${id}: ${two.map(({ symbol }) => symbol).join(', ')}`);

  // Where the usual name leads, typed on its exchange.
  const wrong = new Map<string, string>();
  let reached = 0;
  for (const row of read.inUse ? named : []) {
    const { exchange, symbol, name } = row;
    const lead = read.venues.get(exchange as PromotedVenueId)!.leads.get(symbol);
    if (lead === undefined) continue;
    reached++;
    const to = lead === null ? undefined : listed.get(`${exchange}|${lead}`);
    if (lead === symbol || (to && rowOf.get(idOf(to))?.name === name)) continue; // its twin is counted above
    if (isExcused({ exchange: exchange as PromotedVenueId, contract: symbol }, read.at)) found.excused.push(`${idOf(row)} ${name}`);
    else if (to) wrong.set(idOf(row), `${name} leads to ${lead}`);
    else found.out_of_reach.push(`${idOf(row)} ${name}`);
  }
  if (read.inUse && reached < named.length) unread.push('way back');

  // Which asset it is on, by its price.
  const priced = [...listed].flatMap(([id, { price }]) => {
    const row = rowOf.get(id);
    return row && price && !isExcused({ exchange: row.exchange as PromotedVenueId, contract: row.symbol }, read.at)
      ? [{ id, name: row.name, asset: row.asset, each: price / row.unit }] : [];
  });
  const compared = new Set<string>();
  const off = new Map<string, number>();
  const offBefore = new Map(last?.off);
  for (const same of grouped(priced, ({ asset }) => asset).values()) {
    if (same.length <= FEWEST_OTHERS) continue;
    for (const { id, name, each } of same) {
      const by = each / median(same.filter((other) => other.id !== id).map((other) => other.each)) - 1;
      compared.add(id);
      if (Math.abs(by) <= FURTHEST_OFF) continue;
      off.set(id, Math.round(by * 100));
      if (offBefore.has(id) && !wrong.has(id)) wrong.set(id, `${name} is ${off.get(id)} % off`);
    }
  }
  for (const [id, by] of offBefore) if (!compared.has(id) && !isGone(id)) off.set(id, by);
  found.wrong_asset = [...wrong].map(([id, why]) => `${id} ${why}`);

  // No usual name.
  const nameless = new Map<string, string>();
  const before = new Map(last?.nameless);
  if (read.table) for (const id of trading.keys()) if (!rowOf.get(id)?.name) nameless.set(id, today);
  for (const [id, since] of before) if (!rowOf.get(id)?.name && !isGone(id)) nameless.set(id, since);

  const nowHour = Math.floor(read.at / HOUR);
  found.renamed = rows.filter((row) => row.name && row.former.length > 0 && row.namedHour !== null && row.namedHour >= nowHour - 24)
    .map((row) => `${idOf(row)} ${row.former.at(-1)} > ${row.name}`);

  const oldestFirst = [...nameless].sort(([a, since], [b, then]) => (since === then ? (a < b ? -1 : 1) : since < then ? -1 : 1));
  const actions = oldestFirst
    .filter(([, since]) => Date.parse(today) - Date.parse(since) >= PAGED_AFTER_DAYS * DAY)
    .map(([id, since]) => ({ key: findingKey('nameless', id), say: sayNameless(id, since) }));
  if (read.table) actions.push(...twins.map(([id, two]) => ({ key: findingKey('twice', id), say: sayTwice(id, two) })));
  else actions.push(...(last?.actions ?? []).filter(({ key }) => key.startsWith('twice:')));

  const counts = {
    codes_sent: found.codes_sent.length, out_of_reach: found.out_of_reach.length, wrong_asset: found.wrong_asset.length,
    twice: found.twice.length, excused: found.excused.length, paused, renamed: found.renamed.length,
  };
  return {
    v: 1, at: new Date(read.at).toISOString(),
    verdict: FAULTS.some((fault) => counts[fault] > 0) ? 'FAIL' : unread.length > 0 ? 'INDETERMINATE' : 'PASS',
    unread, ...counts,
    of: {
      listed: listed.size, trading: trading.size, named: named.length, reached, compared: compared.size,
      webhooks: read.webhooks?.of ?? 0, bot: read.bot?.of ?? 0, page: read.page?.of ?? 0,
    },
    nameless: oldestFirst, off: [...off].sort(([, a], [, b]) => Math.abs(b) - Math.abs(a)), actions, found, cut: {},
  };
}

const RULE = 'the naming rule (src/lib/coin-names.ts)';
function sayNameless(id: string, since: string): string {
  const [exchange, symbol] = id.split('|');
  return `${exchange} ${symbol} trades and has had no usual name since ${since}, so scans and digests leave it out. `
    + `Look up on ${exchange} what it is, then ask Claude Code to teach ${RULE} to tell it.`;
}
function sayTwice(id: string, two: readonly StoredName[]): string {
  const [exchange, name] = id.split('|');
  return `${exchange} has ${two.length} contracts under the one name ${name}: ${two.map(({ symbol }) => symbol).join(' and ')}. `
    + `Who types it gets only one of them. Ask Claude Code why ${RULE} gave it twice, and to part them.`;
}

// ── The record as a line ──

/** The shared log takes lines up to 8,192 bytes and puts its own words around the record. */
const MOST_BYTES = 7_900;
/** JSON in plain ASCII, as every file it goes into holds it: a Chinese character is six bytes there. */
const ascii = (value: unknown): string =>
  JSON.stringify(value).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** The record in at most 7,900 bytes. The longest list gives up its last entry first; `cut` counts them. */
function fitted(record: CheckRecord): CheckRecord {
  const { nameless, off, actions, found } = structuredClone(record);
  const lists = Object.entries({ nameless, off, actions, ...found }) as Array<[string, unknown[]]>;
  const sizes = new Map(lists.map(([name, list]) => [name, list.map((entry) => ascii(entry).length + 1)]));
  const sizeOf = (name: string): number => sizes.get(name)!.reduce((sum, size) => sum + size, 0);
  const total = new Map(lists.map(([name]) => [name, sizeOf(name)]));
  const cut: Record<string, number> = {};
  const short = { ...record, nameless, off, actions, found, cut };
  let size = ascii(short).length;
  while (size > MOST_BYTES) {
    const [name, list] = lists.reduce((a, b) => (total.get(b[0])! > total.get(a[0])! ? b : a));
    if (list.length === 0) break;
    list.pop();
    const gone = sizes.get(name)!.pop()!;
    total.set(name, total.get(name)! - gone);
    cut[name] = (cut[name] ?? 0) + 1;
    size = size - gone > MOST_BYTES ? size - gone : ascii(short).length;
  }
  return short;
}

/** Every count with what it is out of. */
function* report(r: CheckRecord): Generator<string> {
  const { of } = r;
  yield `codes_sent ${r.codes_sent} in ${of.named} usual names, ${of.webhooks} webhook events, ${of.bot} log lines of the bot, ${of.page} names on the public page`;
  yield `out_of_reach ${r.out_of_reach} and excused ${r.excused} of ${of.reached} names typed on their exchange`;
  yield `wrong_asset ${r.wrong_asset} of ${of.compared} prices held against others, off today or not read again ${r.off.length}`;
  yield `twice ${r.twice} in ${of.listed} listed contracts`;
  yield `news: nameless ${r.nameless.length} of ${of.trading} trading, paused ${r.paused} of ${of.listed} listed, renamed ${r.renamed} in a day`;
  for (const [what, entries] of Object.entries(r.found)) for (const entry of entries.slice(0, 50)) yield `${what} · ${entry}`;
  for (const [id, since] of r.nameless.slice(0, 50)) yield `nameless · ${id} since ${since}`;
  for (const [id, by] of r.off.slice(0, 50)) yield `off · ${id} by ${by} %`;
  for (const { key, say } of r.actions.slice(0, 50)) yield `act · ${key} · ${say}`;
  if (r.unread.length > 0) yield `unread: ${r.unread.join(', ')}`;
}

// ── The reading ──

const PAGE_URL = 'https://algovault.com/api/performance-public';
const LOOKS = 3;
const BETWEEN_LOOKS_MS = 3 * MINUTE;
/** The script ends itself after 15 minutes. By then the record must be out. */
const READ_UNTIL_MS = 14 * MINUTE;

/** What the tests put their own in for. */
export interface Outside {
  stdin: () => string;
  sleep: (ms: number) => Promise<void>;
  facts: () => Promise<CollectedFacts>;
  trades: (exchange: PromotedVenueId) => Promise<(symbol: string) => boolean>;
  back: WayBack;
}
const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });
const OUTSIDE: Outside = {
  stdin: () => readFileSync(0, 'utf8'),
  sleep,
  facts: () => collectFacts([]),
  trades: async (exchange) => (await scanNames(exchange)).trades,
  back: wayBack,
};

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const log = (text: string): void => console.log(`[coin-name-check] ${text}`);

/** The names a queued event carries: a call's, or those of a digest's calls. */
async function readWebhooks(now: number): Promise<Sent> {
  const since = Math.max(Math.floor((now - DAY) / 1000), COIN_NAMES_SINCE ?? 0);
  const events = await dbQuery<{ event_data: string }>('SELECT event_data FROM webhook_deliveries WHERE created_at >= ?', [since]);
  const texts = events.flatMap(({ event_data }) => {
    const { name, coin, calls = [] } = JSON.parse(event_data) as { name?: string; coin?: string; calls?: Array<{ coin: string }> };
    return [name ?? coin, ...calls.map((call) => call.coin)].filter((text): text is string => typeof text === 'string');
  });
  return { texts, of: events.length };
}

interface PublicPage {
  byAsset: object;
  byExchange: Record<string, { byAsset: object }>;
  byTier: Record<string, { assets: string[] }>;
  recentSignals: Array<{ name: string }>;
}
async function readPage(): Promise<Sent> {
  const answer = await fetch(PAGE_URL, { signal: AbortSignal.timeout(20_000) });
  if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
  const { byAsset, byExchange, byTier, recentSignals } = await answer.json() as PublicPage;
  const parts = [
    Object.keys(byAsset), Object.values(byExchange).flatMap((exchange) => Object.keys(exchange.byAsset)),
    Object.values(byTier).flatMap((tier) => tier.assets), recentSignals.map(({ name }) => name),
  ];
  const texts = parts.flat();
  if (parts.slice(0, 3).some((part) => part.length === 0) || texts.some((text) => typeof text !== 'string')) throw new Error('it has another shape');
  return { texts, of: texts.length };
}

/** The texts the bot showed without a name, from its own log lines. */
function readBot(lines: readonly string[] | null | undefined): Sent | null {
  if (!lines?.length) return null;
  try {
    const shown = lines.map((line) => JSON.parse(line.slice(line.indexOf('{'))) as { unnamed: string[]; unnamed_more: number });
    return { texts: shown.flatMap(({ unnamed }) => [...unnamed]), of: lines.length, more: shown.some((line) => line.unnamed_more !== 0) };
  } catch (err) {
    log(`the bot's log: ${messageOf(err)}`);
    return null;
  }
}

/** The view our answers are made with, or null without names. After a look that brought nothing it looks again behind
 *  its callers, so the answer takes a moment. */
async function namesInUse(): Promise<CoinNames | null> {
  for (let i = 0; i < 5; i++) {
    const view = await coinNames();
    if (view.on) return view;
    await sleep(400);
  }
  return null;
}

/** Reads everything, asks what gave no answer twice more, and ends in time whatever hangs. */
async function readAll(bot: readonly string[] | null | undefined, outside: Outside): Promise<Reading> {
  const until = Date.now() + READ_UNTIL_MS;
  const venues = new Map(PROMOTED_VENUE_IDS.map((id): [PromotedVenueId, Venue] => [id, { contracts: null, trades: null, priced: false, leads: new Map() }]));
  const read: Reading = { at: 0, table: null, inUse: false, venues, webhooks: null, bot: readBot(bot), page: null };
  const isRead = ({ contracts, trades, priced }: Venue): boolean => contracts !== null && trades !== null && priced;

  const sources: Record<string, { done: () => boolean; ask: () => Promise<void> }> = {
    names: {
      done: () => read.table !== null,
      ask: async () => {
        const [rows, ranAt] = [await loadNames(), await lastRunAt()];
        if (rows.length === 0 || ranAt === null) throw new Error('no naming run is finished');
        read.table = { rows, ranAt };
      },
    },
    webhooks: { done: () => read.webhooks !== null, ask: async () => { read.webhooks = await readWebhooks(Date.now()); } },
    'public page': { done: () => read.page !== null, ask: async () => { read.page = await readPage(); } },
    exchanges: {
      done: () => [...venues.values()].every(isRead),
      ask: async () => {
        if ([...venues.values()].some(({ contracts, priced }) => !contracts || !priced)) {
          const { contracts, lists, prices, failures } = await outside.facts();
          for (const [exchange, why] of failures) log(`${exchange}: ${why}`);
          for (const [exchange, venue] of venues) {
            if (!lists.has(exchange) || (venue.contracts && !prices.has(exchange))) continue;
            if (!venue.priced) Object.assign(venue, { contracts: contracts.filter((c) => c.exchange === exchange), priced: prices.has(exchange) });
          }
        }
        await Promise.all([...venues].filter(([, { trades }]) => !trades).map(async ([exchange, venue]) => {
          venue.trades = await withinReadLimit(outside.trades(exchange)).catch((err: unknown) => { log(`${exchange} status: ${messageOf(err)}`); return null; });
        }));
      },
    },
  };

  for (let look = 1; look <= LOOKS; look++) {
    const started = Date.now();
    const asked = Object.entries(sources).filter(([, { done }]) => !done());
    if (asked.length === 0) break;
    if (look > 1) log(`look ${look} at ${asked.map(([name]) => name).join(', ')}`);
    let timer: NodeJS.Timeout | undefined;
    const timeUp = new Promise<void>((resolve) => { timer = setTimeout(resolve, until - started); });
    await Promise.race([timeUp, Promise.all(asked.map(([name, { ask }]) => ask().catch((err: unknown) => log(`${name}: ${messageOf(err)}`))))]);
    clearTimeout(timer);
    const took = Date.now() - started;
    const again = look < LOOKS && Object.values(sources).some(({ done }) => !done());
    if (!again || Date.now() + BETWEEN_LOOKS_MS + took > until) break;
    await outside.sleep(BETWEEN_LOOKS_MS);
  }

  // What a look that hangs may still bring stays out of what is judged.
  const inTime: Reading = { ...read, venues: new Map([...venues].map(([id, venue]) => [id, { ...venue }])) };
  const names = inTime.table && await namesInUse();
  if (inTime.table && names) await followNames(inTime.table.rows, names, inTime.venues, outside.back);
  return { ...inTime, inUse: names !== null, at: Date.now() };
}

/** Types the usual name of every trading contract on its exchange, and notes the contract that a call would read. */
async function followNames(rows: readonly StoredName[], names: CoinNames, venues: ReadonlyMap<PromotedVenueId, Venue>, back: WayBack): Promise<void> {
  for (const { exchange, symbol, name, leftHour } of rows) {
    const venue = venues.get(exchange as PromotedVenueId);
    if (name === null || leftHour !== null || !venue?.trades?.(symbol)) continue;
    try {
      const { key } = names.find(exchange as PromotedVenueId, name);
      venue.leads.set(symbol, await back(exchange as PromotedVenueId, key));
    } catch (err) {
      log(`${exchange} ${name}: ${messageOf(err)}`);
    }
  }
}

// ── The self-test ──

const COINS = ['ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE', 'TEN'];
/** A day on which every exchange lists ten coins, and all is well. */
function cleanDay(): Reading {
  const at = Date.UTC(2026, 0, 9, 16);
  const contracts = PROMOTED_VENUE_IDS.flatMap((exchange) => COINS.map((key): ContractFacts =>
    ({ exchange, symbol: `${key}-X`, base: key, key, call: key, display: [], price: 100, assetClass: null })));
  const venues = new Map(PROMOTED_VENUE_IDS.map((id): [PromotedVenueId, Venue] => [id, {
    contracts: contracts.filter(({ exchange }) => exchange === id), trades: () => true, priced: true, leads: new Map(COINS.map((key) => [`${key}-X`, `${key}-X`])),
  }]));
  const rows = contracts.map((c): StoredName => ({
    ...c, name: c.key, asset: c.key, assetName: c.key, unit: 1, kind: 'coin', linked: false, misses: 0, listed: [], former: [], namedHour: 1, leftHour: null,
  }));
  return {
    at, table: { rows, ranAt: at - HOUR }, inUse: true, venues,
    webhooks: { texts: ['ONE'], of: 1 }, bot: { texts: [], of: 1 }, page: { texts: ['ONE', 'TWO'], of: 2 },
  };
}

interface Planted { want: string; plant: (day: Reading) => void; last?: Partial<Kept> }
const [PLACE] = PROMOTED_VENUE_IDS;
const rowThere = (day: Reading, coin = 'TWO'): StoredName => day.table!.rows.find(({ exchange, key }) => exchange === PLACE && key === coin)! as StoredName;
const venueThere = (day: Reading): Venue => day.venues.get(PLACE)!;
const priceThere = (price: number) => (day: Reading): void => {
  const venue = venueThere(day);
  venue.contracts = venue.contracts!.map((c) => (c.key === 'TWO' ? { ...c, price } : c));
};
const THERE = `${PLACE}|TWO-X`;
const MADE_UP_CODE = 'NCSKONE2USD';

/** Each fault alone, and each day that is none. */
const PLANTED: readonly Planted[] = [
  { want: 'FAIL codes_sent=1', plant: (day) => { rowThere(day).name = MADE_UP_CODE; } },
  { want: 'FAIL codes_sent=1', plant: (day) => { day.webhooks!.texts.push(MADE_UP_CODE); } },
  { want: 'FAIL codes_sent=1', plant: (day) => { day.bot!.texts.push('ONE-X'); } },
  { want: 'FAIL codes_sent=1', plant: (day) => { day.page!.texts.push('one'); } },
  { want: 'FAIL out_of_reach=1', plant: (day) => { venueThere(day).leads.set('TWO-X', null); } },
  { want: 'FAIL wrong_asset=1', plant: (day) => { venueThere(day).leads.set('TWO-X', 'ONE-X'); } },
  { want: 'FAIL wrong_asset=1', plant: priceThere(130), last: { off: [[THERE, 30]] } },
  { want: `FAIL twice=1 twice:${PLACE}|ONE`, plant: (day) => { rowThere(day).name = 'ONE'; } },
  { want: `PASS nameless:${THERE}`, plant: (day) => { rowThere(day).name = null; }, last: { nameless: [[THERE, '2026-01-02']] } },
  { want: 'INDETERMINATE names', plant: (day) => { day.table = null; } },
  { want: 'INDETERMINATE last naming run', plant: (day) => { day.table!.ranAt -= 3 * HOUR; } },
  { want: 'INDETERMINATE names in use', plant: (day) => { day.inUse = false; } },
  { want: `INDETERMINATE ${PLACE} names`, plant: (day) => { for (const coin of ['ONE', 'TWO']) rowThere(day, coin).name = null; } },
  { want: 'INDETERMINATE way back', plant: (day) => { venueThere(day).leads.delete('TWO-X'); } },
  { want: `INDETERMINATE ${PLACE} list`, plant: (day) => { venueThere(day).contracts = null; } },
  { want: `INDETERMINATE ${PLACE} status`, plant: (day) => { venueThere(day).trades = null; } },
  { want: `INDETERMINATE ${PLACE} prices`, plant: (day) => { venueThere(day).priced = false; } },
  { want: 'INDETERMINATE webhooks', plant: (day) => { day.webhooks = null; } },
  { want: 'INDETERMINATE bot', plant: (day) => { day.bot = null; } },
  { want: 'INDETERMINATE public page', plant: (day) => { day.page = null; } },
  { want: 'PASS', plant: () => {} },
  { want: 'PASS', plant: priceThere(130) },
  { want: 'PASS', plant: priceThere(125), last: { off: [[THERE, 30]] } },
  { want: 'PASS', plant: (day) => { rowThere(day).name = null; }, last: { nameless: [[THERE, '2026-01-03']] } },
  { want: 'PASS', plant: (day) => { venueThere(day).trades = (symbol) => symbol !== 'TWO-X'; } },
];
/** As many days as were judged when this was written. Fewer prove less than the word PASS says. */
const FEWEST = { fault: 20, clean: 5 };

/** What a judge got wrong on the planted days; nothing when it is right. */
export function selfTest(judged: typeof judge = judge, days: readonly Planted[] = PLANTED): string[] {
  const wrong = days.flatMap(({ want, plant, last = {} }) => {
    const day = cleanDay();
    plant(day);
    const r = judged(day, last);
    const counts = FAULTS.filter((fault) => r[fault] > 0).map((fault) => `${fault}=${r[fault]}`);
    const said = [r.verdict, ...counts, ...r.actions.map(({ key }) => key), ...r.unread].join(' ');
    return said === want ? [] : [`planted ${want}, it said ${said}`];
  });
  const clean = days.filter(({ want }) => want === 'PASS').length;
  if (clean < FEWEST.clean || days.length - clean < FEWEST.fault) wrong.push(`${days.length - clean} faults and ${clean} clean days are under the floor`);
  return wrong;
}

// ── The run ──

/** Resolves to the exit code, and never rejects: a throw would exit 1, which says FAIL. */
export async function main(argv: string[] = process.argv.slice(2), outside: Outside = OUTSIDE, judged = judge): Promise<number> {
  let verdict: Verdict = 'INDETERMINATE';
  try {
    const { values: flags } = parseArgs({ args: argv, options: { check: { type: 'boolean' }, 'self-test': { type: 'boolean' } } });
    if (flags['self-test']) {
      const wrong = selfTest(judged);
      for (const line of wrong) log(line);
      log(`${PLANTED.filter(({ want }) => want !== 'PASS').length} faults planted, ${PLANTED.filter(({ want }) => want === 'PASS').length} clean days`);
      verdict = wrong.length === 0 ? 'PASS' : 'FAIL';
      console.log(`COIN_NAME_CHECK_SELF_TEST_VERDICT=${verdict}`);
      return EXIT[verdict];
    }
    if (!flags.check) throw new Error('say --check or --self-test');
    const { last, bot } = JSON.parse(outside.stdin()) as { last?: Partial<Kept> | null; bot?: string[] | null };
    const record = judged(await readAll(bot, outside), last ?? null);
    for (const line of report(record)) log(line);
    console.log(`COIN_NAME_CHECK_RECORD=${ascii(fitted(record))}`);
    verdict = record.verdict;
  } catch (err) {
    log(messageOf(err));
  }
  console.log(`COIN_NAME_CHECK_VERDICT=${verdict}`);
  return EXIT[verdict];
}

if (require.main === module) {
  void runScript('coin-name-check', () => main(), { watchdogMs: 15 * MINUTE });
}
