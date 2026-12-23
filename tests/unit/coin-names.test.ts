/**
 * coin-names.test.ts — src/lib/coin-names.ts gives the reference rule's answers (OPS-COIN-NAMES-W1).
 *
 * THE ANSWERS ARE RECORDED, NOT TYPED. The reference (`rule.py`, vault `audits/ARC-COIN-NAMES/`) wrote them:
 *   contracts, closes   15 exchanges on 2026-12-23: 10,845 contracts, and 72 hours of closes for 5,664 of them
 *   expected            what the reference makes of that day, and of the same day with every BingX name hidden
 *   cases               115 small worlds of one to three runs that reach every bound from both sides
 * A red test means the rule changed. To change it on purpose, change the reference, record again, then the module.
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

describe('115 small worlds, each run fed the rows of the run before (AC4)', () => {
  it('has them all', () => {
    expect([WORLDS.length, WORLDS.flatMap((world) => world.steps).length]).toEqual([115, 190]);
  });

  it.each(WORLDS.map((world) => [String(world.seed), world.steps] as const))('%s', (_seed, steps) => {
    let given: NameRow[] | undefined;
    steps.forEach((step, n) => {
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
