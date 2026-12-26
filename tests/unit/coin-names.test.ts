/**
 * coin-names.test.ts — src/lib/coin-names.ts gives the reference rule's answers (OPS-COIN-NAMES-W1).
 *
 * THE ANSWERS ARE RECORDED, NOT TYPED. The reference (`rule.py`, vault `audits/ARC-COIN-NAMES/`) wrote them:
 *   contracts, closes   15 exchanges on 2026-12-23: 10,845 contracts, and 72 hours of closes for 5,664 of them
 *   expected            what the reference makes of that day, and of the same day with every BingX name hidden
 *   cases               119 small worlds of one to three runs that reach every bound from both sides
 *   day2                the same exchanges 14 hours later, while BingX's US stocks have prices: 10,908 contracts
 * A red test means the rule changed. To change it on purpose, change the reference, record again, then the module.
 * The repair of a poor name (OPS-COIN-NAMES-W6) isn't in the reference: REPAIRED holds the two answers it changes.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';
import { NameBook, nameContracts } from '../../src/lib/coin-names.js';
import type { ContractFacts, Found, NameRow, NamingResult } from '../../src/lib/coin-names.js';
import type { ExchangeId } from '../../src/types.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const fixture = <T>(name: string): T =>
  JSON.parse(gunzipSync(readFileSync(path.join(ROOT, 'tests/fixtures/coin-names', `${name}.json.gz`))).toString('utf8')) as T;

// ── The recorded day ──

type Closes = Record<string, Record<string, number>>;
type ExpectedRow = Pick<NameRow, 'exchange' | 'symbol' | 'name' | 'asset' | 'assetName' | 'unit' | 'kind' | 'linked'>;

/** `[first hour, first close, [step, …]]`, hours counted from 72 before `hour`; each step is in 1/100,000 of the first close. */
type PackedCloses = [number, number, (number | null)[]];

function unpackCloses([start, first, steps]: PackedCloses, from: number): Record<string, number> {
  const closes: Record<string, number> = { [from + start]: first };
  let level = 100_000;
  steps.forEach((step, i) => {
    if (step === null) return; // no candle in that hour
    level += step;
    closes[from + start + i + 1] = (level * first) / 100_000;
  });
  return closes;
}

const CONTRACTS = fixture<ContractFacts[]>('contracts');
const PACKED = fixture<{ hour: number; closes: Record<string, PackedCloses> }>('closes');
const EXPECTED = fixture<{ run: ExpectedRow[]; hidden: Record<string, string>; questions: number; needed: number }>('expected');
const HOUR = PACKED.hour;
const CLOSES: Closes = Object.fromEntries(
  Object.entries(PACKED.closes).map(([contract, packed]) => [contract, unpackCloses(packed, HOUR - 72)]),
);

const nameDay = (contracts: ContractFacts[], more: { closes?: Closes; given?: NameRow[] } = {}): NamingResult =>
  nameContracts({ hour: HOUR, contracts, closes: CLOSES, ...more });

const recordedFields = ({ exchange, symbol, name, asset, assetName, unit, kind, linked }: NameRow): ExpectedRow =>
  ({ exchange, symbol, name, asset, assetName, unit, kind, linked });

/** The first few rows that differ: a diff of 10,845 rows helps nobody. */
function differences<T>(got: readonly T[], want: readonly T[]): unknown[] {
  const out: unknown[] = got.length === want.length ? [] : [`${got.length} rows, not ${want.length}`];
  for (let i = 0; i < want.length && out.length < 5; i++) {
    if (JSON.stringify(got[i]) !== JSON.stringify(want[i])) out.push({ got: got[i], want: want[i] });
  }
  return out;
}

/** A shuffle that is the same on every run (mulberry32). */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let state = seed;
  for (let i = out.length - 1; i > 0; i--) {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const j = Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

describe('the recorded day: 15 exchanges, 10,845 contracts', () => {
  let day: NamingResult;
  let book: NameBook;
  beforeAll(() => {
    day = nameDay(CONTRACTS);
    book = new NameBook(day.rows);
  });
  const find = (exchange: string, text: string): Found => book.find(exchange as ExchangeId, text);
  const symbolOf = (exchange: string, text: string): string | null => find(exchange, text).row?.symbol ?? null;

  it('gives every contract the recorded name, asset, unit and kind (AC1)', () => {
    expect(EXPECTED.run).toHaveLength(10_845);
    expect(differences(day.rows.map(recordedFields), EXPECTED.run)).toEqual([]);
  });

  it('asks 297 questions about price and needs the closes of 731 contracts for them (AC1)', () => {
    expect([EXPECTED.questions, EXPECTED.needed]).toEqual([297, 731]);
    expect(day.needed).toHaveLength(731);
    expect(day.unread).toBe(0);
    // Questions are chosen before any close is read, so a run without closes leaves each of them unread.
    const unread = nameDay(CONTRACTS, { closes: {} });
    expect(unread.unread).toBe(297);
    expect(unread.needed).toEqual(day.needed);
  });

  it('moves no name when it runs again with its own rows (AC1)', () => {
    const again = nameDay(CONTRACTS, { given: day.rows });
    expect(differences(again.rows, day.rows)).toEqual([]);
  });

  it('puts BingX contracts with their assets by price alone when every BingX name is hidden (AC2)', () => {
    const hidden = nameDay(CONTRACTS.map((contract) => contract.exchange === 'BINGX'
      ? { ...contract, display: [], base: 'NCSKHIDDEN2USD', call: 'NCSKHIDDEN2USD' }
      : contract));
    const assets = hidden.rows.filter((row) => row.exchange === 'BINGX').map((row) => [row.symbol, row.asset]);
    expect(assets).toHaveLength(1_294);
    expect(Object.fromEntries(assets)).toEqual(EXPECTED.hidden);
  });

  it('does not depend on the order of its input (AC3)', () => {
    expect(differences(nameDay([...CONTRACTS].reverse()).rows, day.rows), 'reversed').toEqual([]);
    expect(differences(nameDay(shuffled(CONTRACTS, 20261223)).rows, day.rows), 'shuffled').toEqual([]);
  });

  it('shows no BingX code, and no name twice (AC5)', () => {
    const named = day.rows.filter((row) => row.name !== null);
    expect(named.filter((row) => /^NC(SK|SI|CO|FX)[A-Z0-9]*$|^NC[A-Z]{2}[A-Z0-9]+2[A-Z]{3,4}$/.test(row.name!))).toEqual([]);
    expect(named.filter((row) => row.name!.length > 20)).toEqual([]);
    expect(new Set(named.map((row) => `${row.exchange}|${row.name}`)).size, 'one contract per name and exchange').toBe(named.length);
    const coins = new Set(named.filter((row) => row.kind === 'coin').map((row) => row.name));
    expect(named.filter((row) => row.kind !== 'coin' && coins.has(row.name)), 'on a coin and on another asset').toEqual([]);
  });

  it('finds every named contract by its name and by the name of its asset (AC5)', () => {
    const named = day.rows.filter((row) => row.name !== null);
    expect(named.length).toBeGreaterThan(10_000);
    expect(named.filter((row) => find(row.exchange, row.name!).row !== row), 'by name').toEqual([]);
    expect(named.filter((row) => find(row.exchange, row.assetName!).row?.asset !== row.asset), 'by asset').toEqual([]);
    expect(named.filter((row) => book.nameOf(row.exchange as ExchangeId, row.key) !== row.name), 'key to name').toEqual([]);
  });

  it('finds CL on BingX and TSLA on MEXC, and NOSUCH nowhere (AC5)', () => {
    expect(symbolOf('BINGX', 'CL')).toBe('NCCO1OILWTI2USD-USDT');
    expect(symbolOf('MEXC', 'TSLA')).toBe('TESLA_USDT');
    expect(find('BINANCE', 'NOSUCH')).toEqual({ row: null, exchanges: [] });
  });
});

// ── The small worlds ──

/** Exchange, symbol, base, key, call, display, price, class. */
type PackedContract = [string, string, string, string, string, string[], number | null, string | null];
/** Exchange, symbol, name, asset, assetName, unit, kind, linked, misses, former, listed. */
type PackedRow = [string, string, string | null, string, string | null, number, string, boolean, number, string[], string[]];
/** `[scale, first, last]`: that contract's hours of the recorded day, times scale; a fourth names another contract to take
 *  them from. A list of 74 is the closes themselves, for the hours from 73 before the run to its own. */
type WorldCloses = [number, number, number, string?] | (number | null)[];
/** Exchange, text, then the symbol and how it was found, or null and the exchanges that have the asset. */
type LookUp = [string, string, string | null, string | string[]];

interface Step {
  hour: number;
  contracts: PackedContract[];
  closes: Record<string, WorldCloses>;
  rows: PackedRow[];
  needed: string[];
  unread: number;
  log: string[][];
  find: LookUp[];
}

const WORLDS = fixture<{ seed: number | string; steps: Step[] }[]>('cases');

const unpackContract = ([exchange, symbol, base, key, call, display, price, assetClass]: PackedContract): ContractFacts =>
  ({ exchange, symbol, base, key, call, display, price, assetClass }) as ContractFacts;

const packRow = (r: NameRow): PackedRow =>
  [r.exchange, r.symbol, r.name, r.asset, r.assetName, r.unit, r.kind, r.linked, r.misses, r.former, r.listed];

function worldCloses(step: Step): Closes {
  const out: Closes = {};
  for (const [contract, packed] of Object.entries(step.closes)) {
    if (packed.length === 74) {
      out[contract] = Object.fromEntries(
        (packed as (number | null)[]).flatMap((close, i) => (close === null ? [] : [[step.hour - 73 + i, close]])),
      );
      continue;
    }
    const [scale, first, last, source = contract] = packed as [number, number, number, string?];
    if (!CLOSES[source]) continue;
    out[contract] = Object.fromEntries(
      Object.entries(CLOSES[source]).flatMap(([hour, close]) => {
        const at = Number(hour) - (HOUR - 72);
        return at < first || at > last ? [] : [[Number(hour) + step.hour - HOUR, close * scale]];
      }),
    );
  }
  return out;
}

/** Nothing the rule is given may change under it: a write to a frozen object throws. */
function frozen<T>(value: T): T {
  if (typeof value === 'object' && value !== null) Object.values(Object.freeze(value)).forEach(frozen);
  return value;
}

function lookUp(book: NameBook, [exchange, text]: LookUp): LookUp {
  const found = book.find(exchange as ExchangeId, text);
  return found.row ? [exchange, text, found.row.symbol, found.how] : [exchange, text, null, found.exchanges];
}

/**
 * The second run of two worlds, as the repair of OPS-COIN-NAMES-W6 answers it: a contract's own symbol wins the name over
 * the one that held it, and five lists win over two. The reference stops before that rule, so its answers aren't used.
 */
const REPAIRED: Record<string, Pick<Step, 'rows' | 'log' | 'find'>> = {
  'who had the name keeps it': {
    rows: [
      ['BINANCE', 'AAAUSDT', 'AAA', 'BINANCE:AAAUSDT', 'AAA', 1, 'coin', false, 0, [], ['AAA']],
      ['BINANCE', 'ZAAUSDT', 'ZAA', 'BINANCE:AAAUSDT', 'AAA', 1, 'coin', false, 0, ['AAA'], ['AAA', 'ZAA']],
      ['GATE', 'AAAUSDT', 'AAA', 'BINANCE:AAAUSDT', 'AAA', 1, 'coin', false, 0, [], ['AAA']],
    ],
    log: [],
    find: [['BINANCE', 'AAA', 'AAAUSDT', 'name'], ['BINANCE', 'ZAA', 'ZAAUSDT', 'name']],
  },
  'held against listed': {
    rows: [
      ['BINANCE', 'AAAUSDT', 'BBB', 'BINANCE:AAAUSDT', 'BBB', 1, 'stock', true, 0, ['AAA'], ['AAA']],
      ['BINGX', 'BBB-USDT', 'BBB', 'BINANCE:AAAUSDT', 'BBB', 1, 'stock', false, 0, ['AAA'], ['BBB', 'AAA']],
      ['HTX', 'BBBUSDT', 'BBB', 'BINANCE:AAAUSDT', 'BBB', 1, 'stock', false, 0, [], ['BBB']],
      ['MEXC', 'BBBUSDT', 'BBB', 'BINANCE:AAAUSDT', 'BBB', 1, 'stock', false, 0, [], ['BBB']],
      ['WEEX', 'BBBUSDT', 'BBB', 'BINANCE:AAAUSDT', 'BBB', 1, 'stock', false, 0, [], ['BBB']],
      ['XT', 'BBBUSDT', 'BBB', 'BINANCE:AAAUSDT', 'BBB', 1, 'stock', false, 0, [], ['BBB']],
    ],
    log: [['settled', 'AAA', 'BBB']],
    find: [['BINANCE', 'AAA', 'AAAUSDT', 'old name'], ['BINGX', 'AAA', 'BBB-USDT', 'old name'], ['XT', 'BBB', 'BBBUSDT', 'name']],
  },
};

describe('119 small worlds, each run fed the rows of the run before (AC4)', () => {
  it('has them all', () => {
    expect([WORLDS.length, WORLDS.flatMap((world) => world.steps).length]).toEqual([119, 201]);
  });

  it.each(WORLDS.map((world) => [String(world.seed), world.steps] as const))('%s', (seed, steps) => {
    let given: NameRow[] | undefined;
    steps.forEach((recorded, n) => {
      const step = n === 1 && REPAIRED[seed] ? { ...recorded, ...REPAIRED[seed] } : recorded;
      const got = nameContracts(frozen({
        hour: step.hour, contracts: step.contracts.map(unpackContract), closes: worldCloses(step), given,
      }));
      const book = new NameBook(got.rows);
      const run = `run ${n + 1}`;
      expect(got.rows.map(packRow), `${run}: rows`).toEqual(step.rows);
      expect(got.needed.map((pair) => pair.join('|')), `${run}: needed`).toEqual(step.needed);
      expect(got.unread, `${run}: unread`).toBe(step.unread);
      expect(got.log, `${run}: log`).toEqual(step.log);
      expect(step.find.map((asked) => lookUp(book, asked)), `${run}: look-ups`).toEqual(step.find);
      given = got.rows;
    });
  });
});

// ── A poor name gives way (OPS-COIN-NAMES-W6) ──

/** The names our 50 most-called assets carry, as Mr.1 approved them on 2026-12-24. No repair may move one. */
const APPROVED = new Set(('CL BZ SKHYNIX GOLD SPCX SOXL PEPE 1000PEPE SNDK SILVER XAUT MU SKHY PUMP FIL LIT NVDA ANT KORU SP500 DRAM TRUMP GOOGL '
  + 'BTC ZEC SOL ETH HYPE XRP DOGE NEAR BNB SUI ADA LINK WLD UNI LTC ENA AAVE TAO AVAX TRX BCH LAB ARB XLM BTW ONDO INJ PAXG').split(' '));

/** `EXCHANGE|symbol before>after` of the contracts both runs have. */
function moved(before: readonly NameRow[], after: readonly NameRow[]): string[] {
  const names = new Map(before.map((row) => [`${row.exchange}|${row.symbol}`, row.name]));
  return after.flatMap((row) => {
    const old = names.get(`${row.exchange}|${row.symbol}`);
    return old === undefined || old === row.name ? [] : [`${row.exchange}|${row.symbol} ${old}>${row.name}`];
  });
}

describe('two recorded days, one after the other (OPS-COIN-NAMES-W6, AC 1.1)', () => {
  const second = fixture<{ hour: number; contracts: ContractFacts[]; closes: Closes }>('day2');
  const runSecond = (given?: NameRow[]): NamingResult => nameContracts({ ...second, given });
  let day1: NamingResult;
  let day2: NamingResult;
  beforeAll(() => {
    day1 = nameDay(CONTRACTS);
    day2 = runSecond(day1.rows);
  });

  it('move 26 names: each poor one to the one most exchanges use, and none of the approved', () => {
    const moves = moved(day1.rows, day2.rows);
    expect(moves).toHaveLength(26);
    expect(moves.filter((move) => move.endsWith('>GM'))).toEqual(['BINGX|NCSKGM2USD-USDT GMUS>GM', 'MEXC|GMSTOCK_USDT GMSTOCK>GM']);
    expect(moves.filter((move) => move.startsWith('XT|'))).toEqual(['XT|metax_usdt META>METAX']);
    expect(day2.log.filter(([what]) => what === 'settled').map(([, held, fresh]) => `${held}>${fresh}`).sort())
      .toEqual(['ABTSTOCK>ABT', 'CMESTOCK>CME', 'DEEPSEEKSTOCK>DEEPSEEK', 'EMRSTOCK>EMR', 'GMSTOCK>GM', 'MSISTOCK>MSI']);
    expect(moves.filter((move) => move.split(' ')[1].split('>').some((name) => APPROVED.has(name)))).toEqual([]);
  });

  it('move none when a day comes again, or runs twice', () => {
    expect(moved(day2.rows, runSecond(day2.rows).rows), 'day 1, day 2, day 2').toEqual([]);
    expect(moved(day1.rows, nameDay(CONTRACTS, { given: day1.rows }).rows), 'day 1 twice').toEqual([]);
    const fresh = runSecond();
    expect(moved(fresh.rows, runSecond(fresh.rows).rows), 'day 2 twice').toEqual([]);
  });

  it("keep every key, and every old name's way back", () => {
    const listed = new Map(second.contracts.map((contract) => [`${contract.exchange}|${contract.symbol}`, contract.key]));
    expect(day2.rows.filter((row) => row.key !== listed.get(`${row.exchange}|${row.symbol}`))).toEqual([]);
    const book = new NameBook(day2.rows);
    for (const move of moved(day1.rows, day2.rows)) {
      const [contract, names] = move.split(' ');
      const [exchange, symbol] = contract.split('|');
      const old = names.split('>')[0];
      if (old === 'null') continue;
      const { row } = book.find(exchange as ExchangeId, old);
      const now = day2.rows.find((r) => r.exchange === exchange && r.symbol === symbol)!;
      expect(row?.asset, move).toBe(now.asset);
    }
  });
});

describe('a held name gives way (OPS-COIN-NAMES-W6, AC 1.2)', () => {
  const stock = (exchange: string, base: string, more: Partial<ContractFacts> = {}): ContractFacts =>
    ({ exchange, symbol: `${base}USDT`, base, key: base, call: base, display: [], price: 100, assetClass: 'EQUITY', ...more }) as ContractFacts;
  /** One run after the other, each given the rows of the last. */
  const runs = (...hours: ContractFacts[][]): NamingResult[] => {
    const out: NamingResult[] = [];
    // The table keeps the row of a contract that left, so the next run is given it too.
    const table = new Map<string, NameRow>();
    hours.forEach((contracts, i) => {
      const result = nameContracts(frozen({ hour: HOUR + i, contracts, closes: {}, given: [...table.values()] }));
      for (const row of result.rows) table.set(`${row.exchange}|${row.symbol}`, row);
      out.push(result);
    });
    return out;
  };
  const nameOn = (result: NamingResult, exchange: string, symbol: string): string | null | undefined =>
    result.rows.find((row) => row.exchange === exchange && row.symbol === symbol)?.name;

  it('to the same one with a better ending: none, then STOCK or X, then US or USD', () => {
    const alone = stock('MEXC', 'XYZSTOCK');
    const [first, then] = runs([alone], [alone, stock('GATE', 'XYZ')]);
    expect(nameOn(first, 'MEXC', 'XYZSTOCKUSDT')).toBe('XYZSTOCK');
    expect(nameOn(then, 'MEXC', 'XYZSTOCKUSDT')).toBe('XYZ');
    expect(nameOn(then, 'GATE', 'XYZUSDT')).toBe('XYZ');
    expect(then.log).toEqual([['settled', 'XYZSTOCK', 'XYZ']]);

    const us = stock('BINGX', 'XYZUS');
    const [, better] = runs([us], [us, stock('MEXC', 'XYZSTOCK'), stock('GATE', 'XYZSTOCK')]);
    expect(better.log).toEqual([['settled', 'XYZUS', 'XYZSTOCK']]);
    expect(nameOn(better, 'BINGX', 'XYZUSUSDT')).toBe('XYZSTOCK');
  });

  it('never to a worse ending, nor between STOCK and X, however they take turns', () => {
    const plain = stock('BINANCE', 'XYZ');
    const [, worse] = runs([plain], [plain, stock('MEXC', 'XYZSTOCK'), stock('GATE', 'XYZSTOCK')]);
    expect(nameOn(worse, 'BINANCE', 'XYZUSDT')).toBe('XYZ');

    // Two of one kind each hour, so a first run would name it after them.
    const held = stock('MEXC', 'XYZSTOCK');
    const byX = [held, stock('GATE', 'XYZX'), stock('WEEX', 'XYZX')];
    const byStock = [held, stock('GATE', 'XYZX'), stock('KUCOIN', 'XYZSTOCK')];
    const turns = runs([held], byX, byStock, byX, byStock);
    expect(turns.map((run) => nameOn(run, 'MEXC', 'XYZSTOCKUSDT'))).toEqual(Array(5).fill('XYZSTOCK'));
    expect(turns.flatMap((run) => run.log.filter(([what]) => what === 'settled'))).toEqual([]);
  });

  describe('to another name that at least three lists carry, and over twice as many as the held one', () => {
    /** BingX calls it AAA today and BBB in the next hour. */
    const code = (display: string): ContractFacts =>
      stock('BINGX', 'NCSKAAAA2USD', { symbol: 'NCSKAAAA2USD-USDT', display: [display] });
    const named = (base: string, exchanges: string[]): ContractFacts[] => exchanges.map((exchange) => stock(exchange, base));

    it('two lists are too few, three do', () => {
      expect(nameOn(runs([code('AAA')], [code('BBB'), ...named('BBB', ['GATE'])])[1], 'BINGX', 'NCSKAAAA2USD-USDT')).toBe('AAA');
      expect(nameOn(runs([code('AAA')], [code('BBB'), ...named('BBB', ['GATE', 'OKX'])])[1], 'BINGX', 'NCSKAAAA2USD-USDT')).toBe('BBB');
    });

    it('twice as many are too few, one more does', () => {
      /** Two lists carry the held AAA; OKX's carries both, so the two names meet in one asset. */
      const both = stock('OKX', 'AAA', { display: ['BBB'] });
      const held = [stock('MEXC', 'AAA'), both];
      const four = runs(held, [...held, ...named('BBB', ['GATE', 'WEEX', 'HTX'])])[1];
      expect(new Set(four.rows.map((row) => row.asset)).size, 'one asset').toBe(1);
      expect(nameOn(four, 'MEXC', 'AAAUSDT')).toBe('AAA');
      const joined = [...held, ...named('BBB', ['GATE', 'WEEX', 'HTX', 'XT'])];
      const [, five, again] = runs(held, joined, joined);
      expect(nameOn(five, 'MEXC', 'AAAUSDT')).toBe('BBB');
      expect(five.log).toEqual([['settled', 'AAA', 'BBB']]);
      expect(moved(five.rows, again.rows), 'and there it stays').toEqual([]);
    });
  });

  describe('never to a name another asset has or had', () => {
    const poor = stock('MEXC', 'XYZSTOCK');
    const plain = ['GATE', 'WEEX', 'HTX'].map((exchange) => stock(exchange, 'XYZ'));
    const other = stock('BINANCE', 'XYZ', { price: 500 });

    it('has: two shares, one ticker', () => {
      const [, then] = runs([poor, other], [poor, other, ...plain]);
      expect(nameOn(then, 'BINANCE', 'XYZUSDT')).toBe('XYZ');
      expect(nameOn(then, 'MEXC', 'XYZSTOCKUSDT')).toBe('XYZSTOCK');
    });

    it('had: its contract is off the list', () => {
      const [, then] = runs([poor, other], [poor, ...plain]);
      expect(nameOn(then, 'MEXC', 'XYZSTOCKUSDT')).toBe('XYZSTOCK');
    });

    it('had: it goes by another one today', () => {
      const [first] = runs([poor, stock('BINANCE', 'QQQQ', { price: 500 })]);
      const given = first.rows.map((row) => (row.exchange === 'BINANCE' ? { ...row, former: ['XYZ'] } : row));
      const then = nameContracts({ hour: HOUR + 1, contracts: [poor, stock('BINANCE', 'QQQQ', { price: 500 }), ...plain], closes: {}, given });
      expect(nameOn(then, 'MEXC', 'XYZSTOCKUSDT')).toBe('XYZSTOCK');
    });

    it('gets in the same run: of two that would take it, one does', () => {
      const poorToo = stock('BINGX', 'XYZUS', { price: 500 });
      const [, then] = runs([poor, poorToo], [poor, poorToo, stock('GATE', 'XYZ'), stock('WEEX', 'XYZ', { price: 500 })]);
      expect(then.log.filter(([what]) => what === 'settled')).toHaveLength(1);
      const names = new Set(then.rows.map((row) => `${row.assetName} ${row.asset}`));
      expect([...names].filter((name) => name.startsWith('XYZ '))).toHaveLength(1);
    });
  });

  it("of two contracts of one asset on one exchange, the one whose own symbol is the name gets it (XT's META and METAX)", () => {
    const meta = [stock('BINANCE', 'META'), stock('BYBIT', 'META')];
    const metax = stock('XT', 'METAX', { symbol: 'metax_usdt' });
    const own = stock('XT', 'META', { symbol: 'meta_usdt' });
    const [first, then] = runs([...meta, metax], [...meta, metax, own]);
    expect(nameOn(first, 'XT', 'metax_usdt')).toBe('META');
    expect(nameOn(then, 'XT', 'meta_usdt')).toBe('META');
    expect(nameOn(then, 'XT', 'metax_usdt')).toBe('METAX');
  });

  describe('on its own exchange only to the asset\'s own symbol', () => {
    const listed = (exchange: string, symbol: string, base: string, more: Partial<ContractFacts>): ContractFacts => stock(exchange, base, { symbol, ...more });
    const holderOf = (result: NamingResult, exchange: string, name: string): string | undefined =>
      new NameBook(result.rows).find(exchange as ExchangeId, name).row?.symbol;

    /** The coin Quant: OKX lists it as QUANT and shows QNT. */
    const COIN = { assetClass: 'CRYPTO' } as const;
    const quant = [listed('BINANCE', 'QNTUSDT', 'QNT', COIN), listed('GATE', 'QNT_USDT', 'QNT', COIN), listed('OKX', 'QUANT-USDT-SWAP', 'QUANT', { ...COIN, display: ['QNT'] })];

    it.each([['reads as a coin in its first hour', 'CRYPTO'], ['has no class in its first hour', null], ['is known as one at once', 'EQUITY']] as const)(
      'a new share with a coin\'s ticker, which %s', (_what, assetClass) => {
        const share = (now: ContractFacts['assetClass']): ContractFacts => listed('OKX', 'QNT-USDT-SWAP', 'QNT', { price: 7, assetClass: now });
        const hours = runs(quant, [...quant, share(assetClass)], [...quant, share('EQUITY')]);
        expect(hours.map((hour) => nameOn(hour, 'OKX', 'QUANT-USDT-SWAP'))).toEqual(['QNT', 'QNT', 'QNT']);
        expect(hours.map((hour) => holderOf(hour, 'OKX', 'QNT'))).toEqual(Array(3).fill('QUANT-USDT-SWAP'));
      });

    /** XT lists the share as AAPLX and shows AAPL. */
    const apple = [stock('BINANCE', 'AAPL'), stock('GATE', 'AAPL'), listed('XT', 'aaplx_usdt', 'AAPLX', { display: ['AAPL'] })];
    const own = (more: Partial<ContractFacts>): ContractFacts => listed('XT', 'aapl_usdt', 'AAPL', more);

    it('a new share with a share\'s ticker, at another price', () => {
      const hours = runs(apple, [...apple, own({ price: 3 })], [...apple, own({ price: 3 })]);
      expect(hours.map((hour) => holderOf(hour, 'XT', 'AAPL'))).toEqual(Array(3).fill('aaplx_usdt'));
    });

    it('another asset at the same price', () => {
      const metal = [listed('BINANCE', 'XYZUSDT', 'XYZ', { assetClass: 'COMMODITY' }), listed('XT', 'xyzc_usdt', 'XYZC', { assetClass: 'COMMODITY', display: ['XYZ'] })];
      const [, then] = runs(metal, [...metal, listed('XT', 'xyz_usdt', 'XYZ', {})]);
      expect(then.rows.find((row) => row.symbol === 'xyz_usdt')).toMatchObject({ asset: 'XT:xyz_usdt', assetName: 'XYZ' });
      expect(holderOf(then, 'XT', 'XYZ')).toBe('xyzc_usdt');
    });

    it.each([
      ['3 % off passes it on', { price: 103 }, 'aapl_usdt'], ['over 3 % does not', { price: 103.1 }, 'aaplx_usdt'], ['no price does not', { price: null }, 'aaplx_usdt'],
    ])('one asset, whose own symbol is the name: %s', (_what, more, holder) => {
      const [, then] = runs(apple, [...apple, own(more)]);
      expect(new Set(then.rows.map((row) => row.asset)).size, 'one asset').toBe(1);
      expect(holderOf(then, 'XT', 'AAPL')).toBe(holder);
    });

    it('one asset, but its own symbol is not the name', () => {
      const [, then] = runs(apple, [...apple, listed('XT', 'aapl.x_usdt', 'AAPL.X', { display: ['AAPL'] })]);
      expect(holderOf(then, 'XT', 'AAPL')).toBe('aaplx_usdt');
    });

    it('one asset, and both symbols are the name', () => {
      const usdt = listed('GATE', 'ETH_USDT', 'ETH', COIN);
      const hours = runs([usdt], [usdt, listed('GATE', 'ETH_USDC', 'ETH', COIN)]);
      expect(hours.map((hour) => holderOf(hour, 'GATE', 'ETH'))).toEqual(['ETH_USDT', 'ETH_USDT']);
    });

    it('two that both had it, the first of them back on the list: never by the order of the list', () => {
      /** The ruled order: its own symbol, then a price, then the symbol by letter. */
      const had = (...contracts: ContractFacts[]): (string | undefined)[] => {
        const given = contracts.flatMap((contract) => nameContracts({ hour: HOUR, contracts: [contract], closes: {} }).rows).map((row) => ({ ...row, name: 'AAPL', assetName: 'AAPL' }));
        return [contracts, [...contracts].reverse()].map((list) => holderOf(nameContracts(frozen({ hour: HOUR + 1, contracts: list, closes: {}, given })), 'XT', 'AAPL'));
      };
      const share = (base: string, more: Partial<ContractFacts> = {}): ContractFacts => listed('XT', `${base.toLowerCase()}_usdt`, base, { display: ['AAPL'], ...more });
      expect(had(share('AAPLB'), own({ price: 3 })), 'its own symbol, though another asset').toEqual(['aapl_usdt', 'aapl_usdt']);
      expect(had(share('AAPLA', { price: null }), share('AAPLB')), 'a price').toEqual(['aaplb_usdt', 'aaplb_usdt']);
      expect(had(share('AAPLB'), share('AAPLA')), 'the first by letter').toEqual(['aapla_usdt', 'aapla_usdt']);
      expect(had(stock('GATE', 'AAPL'), share('AAPLB'), share('AAPLA', { price: 3 })), 'though the other asset comes first').toEqual(['aapla_usdt', 'aapla_usdt']);
    });
  });
});

describe('a new code on BingX (arc, T5)', () => {
  const contract = (exchange: string, symbol: string, base: string, display: string[] = []): ContractFacts =>
    ({ exchange, symbol, base, key: base, call: base, display, price: 100, assetClass: 'EQUITY' }) as ContractFacts;
  const others = [contract('GATE', 'AAA_USDT', 'AAA'), contract('OKX', 'AAA-USDT-SWAP', 'AAA')];
  const coded = (...display: string[]): ContractFacts => contract('BINGX', 'NCSKQQQQ2USD-USDT', 'NCSKQQQQ2USD', display);
  /** The same hourly closes for all, over the last `hours` hours before the run. */
  const closesOf = (hour: number, hours: number): Closes => {
    const one = Object.fromEntries(Array.from({ length: hours }, (_, i) => [hour - 1 - i, 100 + 3 * Math.sin((hour - i) * 1.7)]));
    return { 'BINGX|NCSKQQQQ2USD-USDT': one, 'GATE|AAA_USDT': one, 'OKX|AAA-USDT-SWAP': one };
  };
  const after = (given: NameRow[], hour: number, contracts: ContractFacts[], closes: Closes = {}): NameRow[] =>
    nameContracts({ hour, contracts, closes, given }).rows;
  const nameOfCode = (rows: readonly NameRow[]): string | null => rows.find((row) => row.exchange === 'BINGX')!.name;
  const before = nameContracts({ hour: HOUR, contracts: others, closes: {} }).rows;

  it('has no name while its exchange shows none, and gets it the hour its list has it', () => {
    const first = after(before, HOUR + 1, [...others, coded()]);
    expect(nameOfCode(first)).toBeNull();
    expect(nameOfCode(after(first, HOUR + 2, [...others, coded('AAA')]))).toBe('AAA');
  });

  it("goes by its exchange's display name until 40 of 72 hours of price prove which asset it is", () => {
    const first = after(before, HOUR + 1, [...others, coded('Quux')]);
    expect(nameOfCode(first)).toBe('QUUX');
    const early = after(first, HOUR + 39, [...others, coded('Quux')], closesOf(HOUR + 39, 39));
    expect(nameOfCode(early)).toBe('QUUX');
    const proven = after(early, HOUR + 41, [...others, coded('Quux')], closesOf(HOUR + 41, 41));
    expect(nameOfCode(proven)).toBe('AAA');
    expect(proven.find((row) => row.exchange === 'BINGX')).toMatchObject({ linked: true, former: ['QUUX'] });
  });
});

// ── What the reference can't answer: it stops at an exchange outside its order ──

describe('an exchange the order does not name', () => {
  const btc = (exchange: ExchangeId, symbol = 'BTCUSDT'): ContractFacts =>
    ({ exchange, symbol, base: 'BTC', key: 'BTC', call: 'BTC', display: [], price: 47_000, assetClass: 'CRYPTO' });
  const assetsOf = (contracts: ContractFacts[]) => new Set(nameContracts({ hour: HOUR, contracts, closes: {} }).rows.map((row) => row.asset));

  it('comes after the others, by name', () => {
    expect(assetsOf([btc('BITMART'), btc('EDGEX'), btc('BINGX')])).toEqual(new Set(['BINGX:BTCUSDT']));
    expect(assetsOf([btc('EDGEX'), btc('BITMART')])).toEqual(new Set(['BITMART:BTCUSDT']));
  });

  it('sorts symbols by code point, where UTF-16 would put an emoji before a full-width letter', () => {
    const { rows } = nameContracts({ hour: HOUR, contracts: [btc('EDGEX', '\u{1F600}'), btc('EDGEX', '\uFF21'), btc('EDGEX', 'a'), btc('EDGEX', 'B')], closes: {} });
    expect(rows.map((row) => row.symbol)).toEqual(['B', 'a', '\uFF21', '\u{1F600}']);
  });
});

// ── The type: only the look-up makes a CoinName ──

describe('CoinName (AC6)', () => {
  /** What tsc says about a file of these lines in src/. */
  const diagnose = (...lines: string[]): number[] => {
    const code = ["import type { CoinName, NameBook } from './lib/coin-names.js';", ...lines].join('\n');
    const probe = path.join(ROOT, 'src', '__coin_name_probe__.ts');
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.Node16, moduleResolution: ts.ModuleResolutionKind.Node16,
      strict: true, noEmit: true, skipLibCheck: true, types: ['node'], resolveJsonModule: true, esModuleInterop: true,
    };
    const host = ts.createCompilerHost(options);
    const disk = { getSourceFile: host.getSourceFile, fileExists: host.fileExists, readFile: host.readFile };
    host.getSourceFile = (file, language, ...rest) =>
      file === probe ? ts.createSourceFile(file, code, language) : disk.getSourceFile.call(host, file, language, ...rest);
    host.fileExists = (file) => file === probe || disk.fileExists.call(host, file);
    host.readFile = (file) => (file === probe ? code : disk.readFile.call(host, file));
    const program = ts.createProgram([probe], options, host);
    return program.getSemanticDiagnostics(program.getSourceFile(probe)).map((diagnostic) => diagnostic.code);
  };

  it("takes nameOf's answer", () => {
    expect(diagnose('declare const book: NameBook;', "export const name: CoinName | null = book.nameOf('BINGX', 'CL');")).toEqual([]);
  }, 60_000);

  it('refuses a raw string', () => {
    expect(diagnose("export const name: CoinName = 'NCCO1OILWTI2USD';")).toEqual([2322]);
    expect(diagnose('declare const symbol: string;', 'export const name: CoinName = symbol;')).toEqual([2322]);
  }, 60_000);
});
