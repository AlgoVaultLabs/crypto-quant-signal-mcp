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
 * WITHOUT NAMES EVERYTHING ANSWERS AS BEFORE: switched off, or no run of the job to read. This file reads the two tables
 * and nothing else. It never asks an exchange and never writes.
 */
import type { ExchangeId } from '../types.js';
import { venueNativeName } from './asset-class-detection.js';
import { lastRunAt, loadNames } from './coin-name-store.js';
import type { StoredName } from './coin-name-store.js';
import { asCoinName, NameBook } from './coin-names.js';
import type { CoinName, NameRow } from './coin-names.js';

// ── The switch ──

/** What counts unless the environment says `COIN_NAMES=on` or `off`. */
const SWITCH = 'off' as 'on' | 'off';

/** Since when our answers carry the usual name, in seconds since 1970; null before. What we answered earlier, and so what
 *  was stored from an answer, holds the text of its time. */
export const COIN_NAMES_SINCE: number | null = null;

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

export interface CoinNames {
  /** The contract a caller means by what he typed. */
  find(exchange: ExchangeId, typed: string): Contract;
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
}

const asTyped = (exchange: ExchangeId, text: string, named: boolean, name = text): Contract =>
  ({ exchange, key: text, symbol: null, unit: 1, name: asCoinName(name), named });

/** The text itself, everywhere. */
const assetAsTyped = (text: string, named: boolean): Asset =>
  ({ id: text, name: asCoinName(text), kind: null, exchanges: [], on: (exchange) => asTyped(exchange, text, named) });

/** The view without names: every text is its own key, name and asset. */
const AS_BEFORE: CoinNames = {
  find: (exchange, typed) => asTyped(exchange, typed, true),
  asset: (typed) => assetAsTyped(typed, true),
  contract: (exchange, key) => asTyped(exchange, key, true),
  fed: (exchange, coin) => asTyped(exchange, coin, true),
  nameOf: (_exchange, key) => asCoinName(key),
  assetOf: (_exchange, key) => assetAsTyped(key, true),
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

/** The names of one finished run. */
class RunNames implements CoinNames {
  private readonly listed: NameBook;
  /** Contracts that left their exchange: old rows still carry their keys. */
  private readonly gone: NameBook;
  /** What the funding feeds call each listed contract; null when they call two of an exchange's by one text. */
  private readonly fedAs = new Map<string, StoredName | null>();
  private readonly logged = new Set<string>();

  constructor(rows: readonly StoredName[]) {
    const reached = rows.filter(answersToItsKey);
    this.listed = new NameBook(reached.filter((row) => row.leftHour === null));
    this.gone = new NameBook(reached.filter((row) => row.leftHour !== null));
    // Every contract counts here, reached by its key or not: a feed carries them all.
    for (const row of rows) {
      const coin = `${row.exchange} ${row.call}`;
      if (row.leftHour === null) this.fedAs.set(coin, this.fedAs.has(coin) ? null : row);
    }
  }

  find(exchange: ExchangeId, typed: string): Contract {
    const { row } = this.listed.find(exchange, typed);
    if (!row?.name) this.logNameless(exchange, typed);
    return row ? contractOf(row) : asTyped(exchange, typed, false);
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

  private rowOf(exchange: ExchangeId, key: string): NameRow | undefined {
    return this.listed.rowOf(exchange, key) ?? this.gone.rowOf(exchange, key);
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
  /** Over when the first look is, or its time is up. */
  firstLook: Promise<void> | null;
  /** Why the last look brought nothing; '' when it did. */
  trouble: string;
}
const atStart = (): State => ({ names: null, ranAt: -Infinity, lookedAt: -Infinity, firstLook: null, trouble: '' });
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
        s.names = new RunNames(rows);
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
export function _useCoinNamesForTest(rows: readonly StoredName[] | null): void {
  testNames = rows && new RunNames(rows);
  state = atStart();
}

/** The names to use for one call. Ask once, at the entry, and pass the answer on. Names at hand come without a promise. */
export function coinNames(): CoinNames | Promise<CoinNames> {
  if (!switchedOn()) return AS_BEFORE;
  if (testNames) return testNames;
  const s = state;
  if (Date.now() - s.lookedAt >= LOOK_EVERY_MS) {
    s.lookedAt = Date.now();
    const looking = look(s);
    s.firstLook ??= firstWait(s, looking);
  }
  return s.names ?? s.firstLook!.then(() => s.names ?? AS_BEFORE);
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
