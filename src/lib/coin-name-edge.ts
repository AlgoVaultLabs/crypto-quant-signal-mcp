/**
 * coin-name-edge.ts — the door between what customers read and what the code asks with (OPS-COIN-NAMES-W3).
 *
 * KEY INSIDE, NAME OUTSIDE. A contract's key is what an exchange adapter is asked with and what our rows and on-chain
 * hashes hold, for good. Its usual name is what a caller types and reads. A tool turns text into a key once, at its
 * entry, and a key into a `CoinName` in its answer.
 *
 * A KEY IS NEVER LOOKED UP AS TEXT. Typed `QNT` on OKX means the coin Quant, but the key `QNT` there is a stock's. So
 * `find` and `asset` take what somebody typed, `contract`, `nameOf` and `assetOf` take a key, and nothing takes both.
 *
 * ONE CALL, ONE VIEW. `coinNames()` hands out one finished run of the hourly job, and that view never changes. A tool
 * asks for it once and passes it on, so one answer can't mix two runs.
 *
 * WHAT HAS NO NAME answers under the text it is asked by, as before the names: a contract listed within the hour, the few
 * the rule leaves nameless, and one that its own key doesn't reach (BINANCE `CATUSDT` is Caterpillar, but the adapter
 * asks for the coin's `1000CATUSDT`: a usual name there would show the coin's price).
 *
 * A STORED CALL IS NAMED BY WHAT IT WAS ABOUT. Its key is asked for the way the adapter asked for the price then, so an
 * old call recorded as BINANCE `CAT` is the coin's. `stored` answers for every call we ever made, also about a contract
 * that is gone, and gives two names: a page about one call shows the contract's, a list of assets the asset's.
 *
 * A CALL NEVER JOINS A LISTED ASSET OF THE OTHER SIDE: a coin on one, a stock, commodity or currency on the other. The coin
 * `CME` is gone, and CME Group's stock is called so today. The coin's calls are `CMECOIN`, with the ending by which the
 * hourly job tells two assets of one name apart. What a call was about is data: its contract's row says it, or
 * `old-coin-names.ts` for a text that is older than the rows. An exchange's list of today can't: it forgets a contract that
 * leaves, and gives the word to the next one. A text that neither knows is a new contract's until the next hourly run, or one
 * of an exchange that the job doesn't name. Nobody knows what it is, so it stays as it is. The limit: a new coin that has a
 * listed stock's name stands in the stock's row until it has its own.
 *
 * WITHOUT NAMES EVERYTHING ANSWERS AS BEFORE: switched off, or no run of the job to read. In the second case a list leaves
 * out a contract whose key is an exchange's code until there is one: a slow database after a restart must not send codes.
 * This file reads the two tables, nothing else. It never asks an exchange and never writes.
 *
 * AN ANSWER WAITS TWO SECONDS FOR THE NAMES, WORK BESIDE IT AS LONG AS IT TAKES. What the webhook queue and the performance
 * snapshot make right after a start outlives the start, so they take their names from `coinNamesOnceRead`.
 *
 * THE TELEGRAM BOT HAS NO LOOK-UP OF ITS OWN. It stores the text of a direct call, as before the names, and reads the
 * usual name of a text, and the text behind a word, in the `tables` of one view.
 */
import type { ExchangeId } from '../types.js';
import { isFieldVenue, venueNativeName } from './asset-class-detection.js';
import { lastRunAt, loadNames } from './coin-name-store.js';
import type { StoredName } from './coin-name-store.js';
import { asCoinName, isCodeKey, KIND_ENDING, NameBook, sameSide } from './coin-names.js';
import type { CoinName, Kind, NameRow } from './coin-names.js';
import { OLD_COIN_NAMES, OLD_KINDS } from './old-coin-names.js';

// ── The switch ──

/** What counts unless the environment says `COIN_NAMES=on` or `off`. */
const SWITCH = 'on' as 'on' | 'off';

/** Since when our answers carry the usual name, in seconds since 1970; null while they don't. What we answered earlier, and
 *  so what was stored from an answer, holds the text of its time. */
export const COIN_NAMES_SINCE: number | null = 1798263600; // 2026-12-26T05:40:00Z

function switchedOn(): boolean {
  const said = process.env.COIN_NAMES;
  return (said === 'on' || said === 'off' ? said : SWITCH) === 'on';
}

// ── What a view answers ──

/** One contract, as the code asks for it and as a customer reads it. */
export interface Contract {
  exchange: ExchangeId;
  /** What the adapter is asked with and what our rows hold. */
  key: string;
  /** The exchange's symbol; null for text we know no contract of. */
  symbol: string | null;
  /** Units of the asset in one contract: 1000 for `1000PEPE`. */
  unit: number;
  name: CoinName;
  /** False when `name` is only the text it was asked by. A list leaves such a contract out. */
  named: boolean;
}

/** One asset, for the tools that compare exchanges. */
export interface Asset {
  /** The same for every contract of the asset within one view, and for nothing else. */
  id: string;
  name: CoinName;
  /** What it is (`coin`, `stock`, …); null when nobody knows it. */
  kind: string | null;
  /** The exchanges that list it. */
  exchanges: readonly ExchangeId[];
  /** Its contract there. An exchange without one is asked by the typed text, as before, unless that means another asset
   *  there: null. */
  on(exchange: ExchangeId): Contract | null;
}

/** What a stored call was about. */
export interface StoredCall {
  /** Its contract's usual name: `1000PEPE`. */
  name: CoinName;
  /** Its asset's: `PEPE`. */
  asset: CoinName;
}

export interface CoinNames {
  /** False in the view without names, where every text is its own name. */
  readonly on: boolean;
  /** The contract a caller means by what he typed. */
  find(exchange: ExchangeId, typed: string): Contract;
  /** Whether he means the contract behind this key. For a question asked per call and entry: it logs nothing. */
  means(exchange: ExchangeId, typed: string, key: string): boolean;
  /** The asset he means on several exchanges: whose usual name it is anywhere. Of two with one name, the one more of the
   *  `exchanges` list; at a draw, the first exchange's. Nobody's usual name: what `find` says, first exchange first. */
  asset(typed: string, exchanges: readonly ExchangeId[]): Asset;
  /** The contract behind a key. */
  contract(exchange: ExchangeId, key: string): Contract;
  /** The contract an adapter's funding feed means by its `coin`, which is the text of a direct call and not always the
   *  key; null when that text means two of the exchange's contracts. */
  fed(exchange: ExchangeId, coin: string): Contract | null;
  /** Its usual name, or null when it has none. */
  nameOf(exchange: ExchangeId, key: string): CoinName | null;
  /** Its asset, or null when it has no name or has left its exchange. */
  assetOf(exchange: ExchangeId, key: string): Asset | null;
  /** What a call recorded as `coin` was about. The recorded text where nobody knows more. */
  stored(exchange: ExchangeId, coin: string): StoredCall;
  /** What the Telegram bot reads instead of asking, as JSON: `{"on":false}`, or `NameTables`. Null while there is no run to
   *  read: that isn't off, and the bot has to keep what it read last. */
  tables(): string | null;
}

export interface NameTables {
  on: true;
  /** The hour of the run. */
  hour: string;
  /** The usual names of the listed contracts and of their assets, sorted. */
  list: string[];
  /** Exchange to a text of before the names to the name of the contract it reached then. Only where they differ. */
  names: Record<string, Record<string, string>>;
  /** Exchange to a word to the text a direct call reaches the contract by that the word means there. Only where they differ. */
  texts: Record<string, Record<string, string>>;
}

const asTyped = (exchange: ExchangeId, text: string, named: boolean, name = text): Contract =>
  ({ exchange, key: text, symbol: null, unit: 1, name: asCoinName(name), named });

/** The text itself, everywhere. */
const assetAsTyped = (text: string, named: boolean): Asset =>
  ({ id: text, name: asCoinName(text), kind: null, exchanges: [], on: (exchange) => asTyped(exchange, text, named) });

/** The view without names: every text is its own key, name and asset. */
const AS_BEFORE: CoinNames = {
  on: false,
  find: (exchange, typed) => asTyped(exchange, typed, true),
  means: (_exchange, typed, key) => typed === key,
  asset: (typed) => assetAsTyped(typed, true),
  contract: (exchange, key) => asTyped(exchange, key, true),
  fed: (exchange, coin) => asTyped(exchange, coin, true),
  nameOf: (_exchange, key) => asCoinName(key),
  assetOf: (_exchange, key) => assetAsTyped(key, true),
  stored: (_exchange, coin) => ({ name: asCoinName(coin), asset: asCoinName(coin) }),
  tables: () => '{"on":false}',
};

/** Switched on, but no run read since the start: as before, only that a key shaped like a code has no name, and that there
 *  is no table. */
const UNREAD: CoinNames = {
  ...AS_BEFORE,
  contract: (exchange, key) => asTyped(exchange, key, !isCodeKey(key)),
  nameOf: (_exchange, key) => (isCodeKey(key) ? null : asCoinName(key)),
  tables: () => null,
};

/** Whether its adapter, asked with the contract's key, asks its exchange for this contract. */
function answersToItsKey({ exchange, symbol, key }: StoredName): boolean {
  const asked = venueNativeName(exchange as ExchangeId, key);
  return asked === null || asked === symbol;
}

const contractOf = (row: NameRow): Contract => ({
  exchange: row.exchange as ExchangeId, key: row.key, symbol: row.symbol, unit: row.unit,
  name: asCoinName(row.name ?? row.key), named: row.name !== null,
});

/** How many texts without a name one view logs. */
const MOST_LOGGED = 1000;

const HOUR_MS = 3_600_000;
/** What the bot has stored is in capitals. */
const inCapitals = (text: string): string => text.trim().toUpperCase();

/** The names of one finished run. */
class RunNames implements CoinNames {
  readonly on = true;
  private readonly listed: NameBook;
  /** Contracts that left their exchange: old rows still carry their keys. */
  private readonly gone: NameBook;
  /** What the funding feeds call each listed contract; null when they call two of an exchange's by one text. */
  private readonly fedAs = new Map<string, StoredName | null>();
  /** Every contract by its symbol, listed or not, reached by its key or not. */
  private readonly bySymbol = new Map<string, StoredName>();
  /** A contract's name to its asset's; null when contracts of two assets have it. */
  private readonly assetNamed = new Map<string, string | null>();
  /** The listed contracts of the assets of a name. */
  private readonly contractsNamed = new Map<string, StoredName[]>();
  private readonly logged = new Set<string>();
  /** The rows of the two books. */
  private readonly here: readonly StoredName[];
  private readonly left: readonly StoredName[];
  private tablesText: string | undefined;

  /** `ranAt`: when the run read its prices, in ms since 1970. */
  constructor(rows: readonly StoredName[], private readonly ranAt: number) {
    const reached = rows.filter(answersToItsKey);
    this.here = reached.filter((row) => row.leftHour === null);
    this.left = reached.filter((row) => row.leftHour !== null);
    this.listed = new NameBook(this.here);
    this.gone = new NameBook(this.left);
    // Every contract counts here, reached by its key or not: a feed carries them all, and an old call can be about any.
    for (const row of rows) {
      const coin = `${row.exchange} ${row.call}`;
      if (row.leftHour === null) this.fedAs.set(coin, this.fedAs.has(coin) ? null : row);
      this.bySymbol.set(`${row.exchange} ${row.symbol}`, row);
      const asset = row.assetName ?? row.name;
      if (asset !== null && row.leftHour === null) this.contractsNamed.set(asset, [...this.contractsNamed.get(asset) ?? [], row]);
      if (row.name === null) continue;
      const known = this.assetNamed.get(row.name);
      this.assetNamed.set(row.name, known === undefined || known === asset ? asset : null);
    }
  }

  find(exchange: ExchangeId, typed: string): Contract {
    const { row } = this.listed.find(exchange, typed);
    if (!row?.name) this.logNameless(exchange, typed);
    return row ? contractOf(row) : asTyped(exchange, typed, false);
  }

  means(exchange: ExchangeId, typed: string, key: string): boolean {
    const { row } = this.listed.find(exchange, typed);
    return row ? row === this.listed.rowOf(exchange, key) : typed === key;
  }

  asset(typed: string, exchanges: readonly ExchangeId[]): Asset {
    const id = this.assetMeant(typed, exchanges);
    return id === undefined ? assetAsTyped(typed, false) : this.assetBy(id, typed);
  }

  contract(exchange: ExchangeId, key: string): Contract {
    const row = this.rowOf(exchange, key);
    return row ? contractOf(row) : asTyped(exchange, key, false);
  }

  fed(exchange: ExchangeId, coin: string): Contract | null {
    const row = this.fedAs.get(`${exchange} ${coin}`);
    return row ? contractOf(row) : row === null ? null : asTyped(exchange, coin, false);
  }

  nameOf(exchange: ExchangeId, key: string): CoinName | null {
    const { name, named } = this.contract(exchange, key);
    return named ? name : null;
  }

  assetOf(exchange: ExchangeId, key: string): Asset | null {
    const row = this.listed.rowOf(exchange, key);
    return row?.name ? this.assetBy(row.asset) : null;
  }

  stored(exchange: ExchangeId, coin: string): StoredCall {
    const asked = isFieldVenue(exchange) && venueNativeName(exchange, coin);
    const row = (asked && this.bySymbol.get(`${exchange} ${asked}`)) || this.rowOf(exchange, coin);
    if (row) {
      const asset = row.assetName ?? row.name ?? coin;
      return this.onItsSide(row.leftHour === null ? '?' : row.kind as Kind, row.name ?? asset, asset);
    }
    const text = `${exchange} ${coin}`;
    const name = OLD_COIN_NAMES.get(text) ?? coin;
    return this.onItsSide(OLD_KINDS.get(text) ?? '?', name, this.assetNamed.get(name) ?? name);
  }

  tables(): string {
    this.tablesText ??= JSON.stringify(this.makeTables());
    return this.tablesText;
  }

  private makeTables(): NameTables {
    // Two contracts can share a text of before the names. It is the one's that a direct call reached: by its key, else
    // by the text of the call. A name that a run of ours gave and a later one took back comes last.
    const owners = new Map<string, Map<string, StoredName>>();
    const claim = (rows: readonly StoredName[], textsOf: (row: StoredName) => readonly string[]): void => {
      for (const row of rows) {
        const old = owners.get(row.exchange) ?? new Map<string, StoredName>();
        owners.set(row.exchange, old);
        for (const text of textsOf(row).map(inCapitals)) if (!old.has(text)) old.set(text, row);
      }
    };
    for (const rows of [this.here, this.left]) {
      claim(rows, ({ key }) => [key]);
      claim(rows, ({ call }) => [call]);
    }
    claim([...this.here, ...this.left], ({ former }) => former);

    const usual = new Set(this.here.flatMap(({ name, assetName }) => (name ? [name, assetName ?? name] : [])));
    const words = new Set([...usual, ...[...owners.values()].flatMap((old) => [...old.keys()])]);
    const names: NameTables['names'] = {};
    const texts: NameTables['texts'] = {};
    for (const [exchange, old] of owners) {
      names[exchange] = Object.fromEntries([...old].flatMap(([text, { name }]) => (name && name !== text ? [[text, name]] : [])));
      texts[exchange] = Object.fromEntries([...words].flatMap((word) => {
        const { row } = this.listed.find(exchange as ExchangeId, word);
        const text = row?.name ? inCapitals(row.call) : word;
        return text === word ? [] : [[word, text]];
      }));
    }
    const hour = new Date(Math.floor(this.ranAt / HOUR_MS) * HOUR_MS).toISOString().replace('.000', '');
    return { on: true, hour, list: [...usual].sort(), names, texts };
  }

  /** These two names, or both with their ending when every listed asset of that name is of the other side. `?` stays: a
   *  contract that is listed itself, and one whose kind nobody knows. */
  private onItsSide(kind: Kind, name: string, asset: string): StoredCall {
    const listed = this.contractsNamed.get(asset) ?? [];
    const apart = listed.length > 0 && listed.every((row) => !sameSide(kind, row.kind as Kind));
    const ending = (apart && KIND_ENDING[kind]) || '';
    return { name: asCoinName(name + ending), asset: asCoinName(asset + ending) };
  }

  /** Both books hold the rows of `coin_names`. */
  private rowOf(exchange: ExchangeId, key: string): StoredName | undefined {
    return (this.listed.rowOf(exchange, key) ?? this.gone.rowOf(exchange, key)) as StoredName | undefined;
  }

  private assetMeant(typed: string, exchanges: readonly ExchangeId[]): string | undefined {
    const candidates = this.listed.assetsNamed(typed);
    if (candidates.length === 0) {
      const elsewhere = this.listed.find(exchanges[0], typed);
      const holders = elsewhere.row ? [] : elsewhere.exchanges as ExchangeId[];
      return this.firstFound(typed, [...exchanges, ...holders], () => true);
    }
    const listing = candidates.map((id) => exchanges.filter((exchange) => this.listed.contractsOf(id).has(exchange)).length);
    const most = candidates.filter((_, i) => listing[i] === Math.max(...listing));
    return most.length === 1 ? most[0] : this.firstFound(typed, exchanges, (id) => most.includes(id)) ?? most[0];
  }

  /** The asset the text means on the first of these exchanges that knows it. */
  private firstFound(typed: string, exchanges: readonly ExchangeId[], fits: (asset: string) => boolean): string | undefined {
    for (const exchange of exchanges) {
      const { row } = this.listed.find(exchange, typed);
      if (row && fits(row.asset)) return row.asset;
    }
    return undefined;
  }

  private assetBy(id: string, typed?: string): Asset {
    const contracts = this.listed.contractsOf(id);
    const [first] = contracts.values();
    const name = asCoinName(first.assetName ?? first.name ?? first.key);
    return {
      id, name, kind: first.kind, exchanges: [...contracts.keys()] as ExchangeId[],
      on: (exchange) => {
        const row = contracts.get(exchange);
        if (row) return contractOf(row);
        const meansAnother = typed === undefined || this.listed.find(exchange, typed).row !== null;
        return meansAnother ? null : asTyped(exchange, typed, false, name);
      },
    };
  }

  private logNameless(exchange: ExchangeId, typed: string): void {
    const asked = `${exchange} ${JSON.stringify(typed)}`;
    if (this.logged.has(asked) || this.logged.size >= MOST_LOGGED) return;
    this.logged.add(asked);
    console.warn(`[coin-names] ${asked} has no usual name, answered as asked`);
  }
}

// ── The view in use ──

/** The job stores one run an hour, some minutes into it. */
const LOOK_EVERY_MS = 60_000;
/** The first callers after a start wait this long for the names. Nobody waits later. */
const FIRST_WAIT_MS = 2_000;

interface State {
  names: CoinNames | null;
  /** When the run behind `names` read its prices. */
  ranAt: number;
  lookedAt: number;
  firstLook: Promise<void> | null;
  /** Over when the first look is, or its time is up. */
  firstWait: Promise<void> | null;
  /** Why the last look brought nothing; '' when it did. */
  trouble: string;
}
const atStart = (): State => ({ names: null, ranAt: -Infinity, lookedAt: -Infinity, firstLook: null, firstWait: null, trouble: '' });
let state = atStart();

function report(s: State, trouble: string): void {
  if (trouble === s.trouble) return;
  s.trouble = trouble;
  if (trouble) console.warn(`[coin-names] no names to read (${trouble}); ${s.names ? 'the last ones stay' : 'answers carry the text they were asked by'}`);
  else console.warn('[coin-names] names read again');
}

/** Takes over the names of a run newer than the one in use. Never throws. */
async function look(s: State): Promise<void> {
  try {
    const ranAt = await lastRunAt();
    if (ranAt === null) return report(s, 'no run is finished yet');
    if (ranAt > s.ranAt) {
      const rows = await loadNames();
      if (rows.length === 0) return report(s, 'coin_names is empty');
      if (ranAt > s.ranAt) { // an answer that took over a minute may come after a newer one
        s.names = new RunNames(rows, ranAt);
        s.ranAt = ranAt;
      }
    }
    report(s, '');
  } catch (err) {
    report(s, err instanceof Error ? err.message : String(err));
  }
}

function firstWait(s: State, looking: Promise<void>): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      report(s, `no answer within ${FIRST_WAIT_MS / 1000} s`);
      resolve();
    }, FIRST_WAIT_MS);
    timer.unref();
    void looking.then(() => { clearTimeout(timer); resolve(); });
  });
}

let testNames: CoinNames | null = null;
/** Test seam: these rows are the last run's, whatever the tables hold. `null` puts the module back as at a start. */
export function _useCoinNamesForTest(rows: readonly StoredName[] | null, ranAt = 0): void {
  testNames = rows && new RunNames(rows, ranAt);
  state = atStart();
}

/** The state in use. Starts a look when one is due. */
function current(): State {
  const s = state;
  if (Date.now() - s.lookedAt >= LOOK_EVERY_MS) {
    s.lookedAt = Date.now();
    const looking = look(s);
    s.firstLook ??= looking;
    s.firstWait ??= firstWait(s, looking);
  }
  return s;
}

/** The names to use for one call. Ask once, at the entry, and pass the answer on. Names at hand come without a promise. */
export function coinNames(): CoinNames | Promise<CoinNames> {
  if (!switchedOn()) return AS_BEFORE;
  if (testNames) return testNames;
  const s = current();
  return s.names ?? s.firstWait!.then(() => s.names ?? UNREAD);
}

/** The names for work that nobody waits for: a queued webhook, the performance snapshot. Right after a start they come when
 *  the first look is over, however long it takes: minutes, when the database hangs. So no answer to a caller may wait for
 *  this. (Who asks for the snapshot before the first one is made waits for its making, as before the names.) When that look
 *  brought nothing, it gives what `coinNames` gives. */
export async function coinNamesOnceRead(): Promise<CoinNames> {
  if (!switchedOn()) return AS_BEFORE;
  if (testNames) return testNames;
  const s = current();
  if (!s.names) await s.firstLook;
  return s.names ?? UNREAD;
}

// ── Errors ──

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Runs a tool's work. An error that names one of its contracts by symbol or key leaves as a copy of the same class and
 *  fields that says the usual name. The error itself stays as it is, because adapters keep some and throw them again. */
export async function answering<T>(contracts: readonly Contract[], work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    throw withUsualNames(err, contracts);
  }
}

function withUsualNames(err: unknown, contracts: readonly Contract[]): unknown {
  if (!(err instanceof Error)) return err;
  const names = new Map<string, string>();
  for (const { key, symbol, name, named } of contracts) {
    for (const text of [named && symbol, key]) if (text && text !== name && !names.has(text)) names.set(text, name);
  }
  if (names.size === 0) return err;
  const codes = [...names.keys()].sort((a, b) => b.length - a.length).map(escaped).join('|');
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${codes})(?![\\p{L}\\p{N}])`, 'gu');
  const say = (text: string): string => text.replace(pattern, (code) => names.get(code)!);

  const { message, stack } = err;
  const { coin } = err as { coin?: unknown };
  const said = { message: say(message), coin: typeof coin === 'string' ? say(coin) : coin };
  if (said.message === message && said.coin === coin) return err;
  const copy = Object.create(Object.getPrototypeOf(err), Object.getOwnPropertyDescriptors(err)) as Error;
  const set = (field: string, value: unknown, enumerable: boolean): void => {
    Object.defineProperty(copy, field, { value, enumerable, writable: true, configurable: true });
  };
  set('message', said.message, false);
  set('stack', stack?.replace(message, () => said.message), false);
  if (said.coin !== coin) set('coin', said.coin, true);
  return copy;
}
