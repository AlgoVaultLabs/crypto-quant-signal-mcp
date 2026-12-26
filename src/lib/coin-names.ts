/**
 * coin-names.ts — one asset, one name: the usual name of every contract on every exchange, and the way back from any
 * known name to the contract (OPS-COIN-NAMES-W1).
 *
 * WHY. A name used to be whatever was left after cutting a suffix off the exchange's symbol, in 61 places, with 88 typed
 * aliases on top. So customers read `NCCO1OILWTI2USD`, BingX's internal code for the oil we call `CL` on nine other
 * exchanges. No coin and no alias is typed in here: a new listing, a renamed code or a stock that shares a coin's name
 * goes through the same rule as the rest.
 *
 * PURE. The caller brings the lists, prices, hourly closes and last hour's rows; the answer depends on nothing else,
 * the order of the lists included. `coin-name-job.ts` feeds it once an hour, and `coin-name-edge.ts` answers from its rows.
 *
 * THE RULE, once an hour over all contracts:
 *
 * 0. What a contract may be called. Its display names on the exchange's list (a ticker in brackets first), then the base
 *    of its symbol; each also without STOCK, X or US at the end, the endings exchanges add to a stock.
 *    - A lot (`1000PEPE`, `kPEPE`) is taken off to compare and put back into the name, because the price is for the lot.
 *      Only coins trade in lots: `RUSSELL1000` is an index.
 *    - A name has at most 20 characters, the most our tools accept. A display name without a letter is a number, not a
 *      name (`000660`).
 *    - A BingX code is never a name. It is known by its shape, so a new family of codes is caught too.
 * 1. By name. The candidate that most other exchanges list for the same kind of asset, at a price per unit within 3 %.
 *    That leaves room for two prices read moments apart, and keeps out another asset under the same ticker. Coin, stock,
 *    commodity and currency must agree, and an unknown kind agrees with all: MEXC's `CLSTOCK` is Colgate, not oil.
 *    - Nobody at that price? In a thin or closed market the last price is old, so a contract's own listed name counts up
 *      to 25 % off. Without a price, a name it was given before stands, and so does what the last run told apart: two
 *      assets can have one name (`JPY` is dollars per yen on one exchange, yen per dollar on another).
 *    - Groups that end up with one name, one kind and prices within 25 % are one asset.
 * 2. By price, for assets whose names don't meet. Asked only when both or neither are coins, no exchange lists both, and
 *    two of their prices are within 0.5 %, because one asset has one price and a question costs a read of closes. They
 *    are one asset when their hourly closes agree over the last 72 hours:
 *    - at least 40 hours in common, so a new or halted market waits;
 *    - both prices moved in at least 24 of them, because two flat lines always agree;
 *    - median gap at most 0.3 %, and 95 % of the gaps at most 1 %, which forgives a few bad candles;
 *    - correlation of the hourly moves at least 0.75, because two prices can be close without moving together.
 *    By chance 2 of 14,196 pairs of coins pass all of that. When assets that fit trade side by side on one exchange they
 *    can't all be one (two gold tokens both follow gold): a tie, and nothing is decided.
 * 3. The asset's name. The one most exchanges already hold, so names don't flap; then the one most exchanges' direct calls
 *    use; then most lists; then one without STOCK, X, US or USD at the end; then the first by letter.
 *    - A coin and another asset want one name: whoever has it keeps it, on the first run the coin. The other adds what it
 *      is, as in `TSLACOIN` or `CATSTOCK`.
 *    - A held name gives way to the one a first run would give today when that is the same name with a better ending
 *      (none, then STOCK or X, then US or USD), or when at least three lists carry it and more than twice as many as the
 *      held one. Never to a name another asset has or had. A stock first seen while its market is closed would otherwise
 *      keep `XYZSTOCK` after three others list `XYZ`.
 *    - On one exchange a name belongs to one contract, and whoever has it keeps it: a new contract with that symbol can
 *      be another asset. It passes on only to a contract of the same asset, at a price within 3 %, whose own symbol is
 *      the name. A name nobody has goes to the contract whose symbol it is, else to one with a price. The others keep
 *      their own symbol. A code without a name stays without one.
 * 4. A link made by price alone is checked again every hour, because a wrong name gives a call on another asset. It ends at
 *    the third check in a row more than 3 % off, so one bad price doesn't end it, and at once beyond 25 % or when step 1
 *    finds the contract another name.
 *    - A missing price is no miss, and a name no other exchange lists any more stays.
 *    - A thin market lags. While its own listed name ties it, within 25 %, to a contract that passed step 1, that is no
 *      miss either.
 */
import type { ExchangeId } from '../types.js';
import type { AssetClassAnswer } from './asset-class-detection.js';

// ── What goes in and out ──

/** What an exchange says about one contract. One entry per exchange and symbol. */
export interface ContractFacts {
  exchange: ExchangeId;
  /** Its symbol on that exchange. */
  symbol: string;
  /** That symbol without the settlement suffix. */
  base: string;
  /** The name our stored calls carry. It never changes: the on-chain hash covers it. */
  key: string;
  /** The name a direct call uses today. */
  call: string;
  /** The display names on the exchange's list. */
  display: readonly string[];
  price: number | null;
  assetClass: AssetClassAnswer;
}

/** One contract's name, as stored: everything `NameBook` needs, and what the next run is given. */
export interface NameRow {
  exchange: string;
  symbol: string;
  key: string;
  call: string;
  /** Null: no readable name, so it stays out of scans and digests. */
  name: string | null;
  /** The first contract of its asset, `EXCHANGE:symbol`. Holds within one run; across runs an asset is its `assetName`. */
  asset: string;
  assetName: string | null;
  /** 1000 for a contract on 1,000 coins. */
  unit: number;
  /** coin, stock, commodity, currency, or ? */
  kind: string;
  /** Its own list and symbol don't carry the name: only its price does, so the link is checked every hour. */
  linked: boolean;
  /** Checks in a row that found the price off. */
  misses: number;
  /** What its exchange calls it, lots taken off. */
  listed: string[];
  /** Names it had before. They keep working. */
  former: string[];
}

export interface NamingInput {
  /** The running hour, in hours since 1970. The 72 closed hours before it are read. */
  hour: number;
  contracts: readonly ContractFacts[];
  /** Hourly closes by `EXCHANGE|symbol`, then by hour. */
  closes: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** The rows of the last run. */
  given?: readonly NameRow[];
}

export interface NamingResult {
  /** One per contract, by exchange, then symbol. */
  rows: NameRow[];
  /** `[exchange, symbol]` of the contracts whose closes decide an open question. */
  needed: [string, string][];
  /** Open questions without closes. */
  unread: number;
  /** What happened, in order: `dropped` a link, `joined` by price, a `tie`, a name `settled` on a better one, a `shared` name. */
  log: string[][];
}

// ── The bounds; the reasons are in the header ──

const LONGEST_NAME = 20;
const SAME_PRICE = 1.03;
const OWN_NAME_PRICE = 1.25;
const NEAR_PRICE = 0.005;
const MISSES_TO_DROP = 3;
const FIT = { window: 72, hours: 40, moved: 24, medianGap: 0.003, gap95: 0.01, correlation: 0.75 };
/** Contracts a side whose closes are compared: a few, so that one without closes doesn't leave the question open. */
const PRICED_PER_SIDE = 5;

/** BingX's four code families, and any new one that ends in 2 and a currency. */
const BINGX_CODE = /^NC(SK|SI|CO|FX)[A-Z0-9]*$|^NC[A-Z]{2}[A-Z0-9]+2[A-Z]{3,4}$/;
/** A key that is never a name as it stands: such a code, or longer than a name can be. */
export const isCodeKey = (key: string): boolean => key.length > LONGEST_NAME || BINGX_CODE.test(key);

/** How exchanges write a lot. The longer number comes first, so that 10000 isn't read as 1000. */
const LOTS: readonly (readonly [RegExp, number])[] = [
  [/^1000000(?=[A-Z])/, 1_000_000],
  [/^1M(?=[A-Z]{3})/, 1_000_000],
  [/^100000(?=[A-Z])/, 100_000],
  [/^10000(?=[A-Z])/, 10_000],
  [/^U?1000(?=[A-Z])/, 1_000],
  [/(?<=[A-Z])1000000$/, 1_000_000],
  [/(?<=[A-Z])10000$/, 10_000],
  [/(?<=[A-Z])1000$/, 1_000],
];

/** Whose contract speaks for an asset first. An exchange that isn't here comes after these, by name. */
const EXCHANGE_ORDER: readonly string[] = [
  'BINANCE', 'BYBIT', 'OKX', 'BITGET', 'GATE', 'MEXC', 'HL', 'KUCOIN', 'HTX', 'ASTER', 'WEEX', 'XT', 'PHEMEX', 'WHITEBIT', 'BINGX',
] satisfies ExchangeId[];

export type Kind = 'coin' | 'stock' | 'commodity' | 'currency' | '?';

/** What an asset adds to its name when another kind of asset keeps it. */
export const KIND_ENDING: Record<Kind, string | null> = { coin: 'COIN', stock: 'STOCK', commodity: 'COMMODITY', currency: 'FX', '?': null };

// ── Order: the same everywhere, by code point ──

type SortKey = readonly (string | number | boolean)[];

/** UTF-16 writes a character above U+FFFF as two surrogates, which sort before U+E000. As a code point it comes after. */
const codePointRank = (unit: number): number => (unit >= 0xd800 && unit <= 0xdfff ? unit + 0x2800 : unit);

function compareText(a: string, b: string): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x !== y) return codePointRank(x) - codePointRank(y);
  }
  return a.length - b.length;
}

/** Field by field; false before true. */
function compareKeys(a: SortKey, b: SortKey): number {
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    const order = typeof x === 'string' && typeof y === 'string' ? compareText(x, y) : Number(x) - Number(y);
    if (order !== 0) return order;
  }
  return 0;
}

function sortedBy<T>(items: Iterable<T>, keyOf: (item: T) => SortKey): T[] {
  return Array.from(items, (item) => ({ item, key: keyOf(item) }))
    .sort((a, b) => compareKeys(a.key, b.key))
    .map(({ item }) => item);
}

const firstBy = <T>(items: Iterable<T>, keyOf: (item: T) => SortKey): T | undefined => sortedBy(items, keyOf)[0];

function exchangeRank(exchange: string): number {
  const rank = EXCHANGE_ORDER.indexOf(exchange);
  return rank === -1 ? EXCHANGE_ORDER.length : rank;
}

// ── Small helpers ──

const at = (exchange: string, text: string): string => `${exchange}|${text}`;

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function addTo<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  const set = map.get(key);
  if (set) set.add(value);
  else map.set(key, new Set([value]));
}

function countOne<K>(map: Map<K, number>, key: K): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function setOnce<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (!map.has(key)) map.set(key, value);
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

function median(sorted: readonly number[]): number {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const ascending = (values: Iterable<number>): number[] => [...values].sort((a, b) => a - b);

/** Both prices known, and the higher at most `ratio` times the lower. */
const within = (a: number | null, b: number | null, ratio: number): boolean =>
  Boolean(a && b && Math.max(a, b) / Math.min(a, b) <= ratio);

/** Contracts or assets that turned out to be one, under the smallest index among them. */
class Groups {
  private readonly parent: number[];

  constructor(size: number) {
    this.parent = Array.from({ length: size }, (_, i) => i);
  }

  rootOf(index: number): number {
    let i = index;
    while (this.parent[i] !== i) {
      this.parent[i] = this.parent[this.parent[i]];
      i = this.parent[i];
    }
    return i;
  }

  join(a: number, b: number): void {
    const x = this.rootOf(a);
    const y = this.rootOf(b);
    this.parent[Math.max(x, y)] = Math.min(x, y);
  }

  /** Members by root. */
  sizes(): number[] {
    const sizes = this.parent.map(() => 0);
    this.parent.forEach((_, i) => { sizes[this.rootOf(i)] += 1; });
    return sizes;
  }
}

// ── Step 0: reading names ──

/** A name and its lot: `1000PEPE` is 1,000 PEPE. */
interface Label {
  readonly unit: number;
  readonly name: string;
}

const typedText = (text: string): string => text.trim().toUpperCase();

/** Letters and digits only. A text that isn't ASCII gives '': a Chinese name has no spelling our tools accept. */
const plainName = (text: string): string => (/[\u0080-\uffff]/.test(text) ? '' : text.toUpperCase().replace(/[^A-Z0-9]/g, ''));

const labelText = ({ unit, name }: Label): string => (unit === 1 ? name : `${unit}${name}`);

const sameLabel = (a: Label | null, b: Label | null): boolean =>
  a !== null && b !== null && a.unit === b.unit && a.name === b.name;

function uniqueLabels(labels: readonly Label[]): Label[] {
  const seen = new Map<string, Label>();
  for (const label of labels) setOnce(seen, `${label.unit}|${label.name}`, label);
  return [...seen.values()];
}

export function kindOf(assetClass: AssetClassAnswer): Kind {
  if (!assetClass || assetClass === 'UNKNOWN') return '?';
  if (assetClass === 'CRYPTO') return 'coin';
  if (assetClass === 'COMMODITY') return 'commodity';
  if (assetClass === 'FX') return 'currency';
  return 'stock';
}

/** Takes the lot off a name. */
function readLabel(name: string, kind: Kind = '?', contract?: Pick<ContractFacts, 'exchange' | 'symbol'>): Label {
  if (kind !== 'coin' && kind !== '?') return { unit: 1, name };
  // Hyperliquid writes 1,000 as a small k (kPEPE), which upper case hides. HL's KAITO is no lot.
  if (contract?.exchange === 'HL' && name.startsWith('K') && /^k[A-Z]/.test(contract.symbol.split(':').at(-1) ?? '')) {
    return { unit: 1_000, name: name.slice(1) };
  }
  for (const [lot, unit] of LOTS) {
    if (lot.test(name)) return { unit, name: name.replace(lot, '') };
  }
  return { unit: 1, name };
}

/** `GOLD(XAU)` gives XAU, then GOLD. */
function namesInDisplay(display: string): string[] {
  const ticker = /\(([A-Za-z0-9.]+)\)/.exec(display)?.[1];
  return [...(ticker ? [ticker] : []), display.replace(/\([^\n]*?\)/g, '')]
    .map(plainName)
    .filter((name) => /[A-Z]/.test(name) && name.length <= LONGEST_NAME);
}

/** The labels that end in `ending`, without it. Under four characters the ending is the name: AAX isn't AA. */
const withoutEnding = (labels: readonly Label[], ending: string): Label[] =>
  labels
    .filter(({ name }) => name.endsWith(ending) && name.length >= 4)
    .map(({ unit, name }) => ({ unit, name: name.slice(0, -ending.length) }));

/** One contract during a run. */
interface Contract {
  /** Its place in the run's order. */
  readonly index: number;
  readonly facts: ContractFacts;
  readonly kind: Kind;
  /** The base of its symbol, as a name. */
  readonly base: string;
  /** That base is a BingX code. */
  readonly isCode: boolean;
  readonly previous: NameRow | undefined;
  /** What its exchange calls it, display names first. */
  readonly listed: readonly Label[];
  /** Every name its exchange's list and symbol can be read as. */
  readonly ownNames: ReadonlySet<string>;
  /** What step 1 looks for elsewhere, the name it has first. */
  readonly candidates: readonly Label[];
  /** What it may be called when nobody confirms a candidate. A linked name isn't its own. */
  readonly fallbacks: readonly Label[];
  /** The name the last run gave it. */
  held: Label | null;
  linked: boolean;
  misses: number;
  /** confirmed: another exchange carries its name at the same price. settled: placed any other way. */
  state: 'open' | 'confirmed' | 'settled';
  label: Label | null;
}

function readListed(facts: ContractFacts, kind: Kind, base: string, isCode: boolean): Label[] {
  const names = facts.display.flatMap(namesInDisplay);
  if (base && !isCode && base.length <= LONGEST_NAME) names.push(base);
  return uniqueLabels(names.flatMap((name) => {
    const label = readLabel(name, kind, facts);
    return label.name.endsWith('STOCK') && label.name.length > 5
      ? [label, { unit: label.unit, name: label.name.slice(0, -5) }]
      : [label];
  }));
}

function readContract(facts: ContractFacts, index: number, previous: NameRow | undefined): Contract {
  const kind = kindOf(facts.assetClass);
  const base = plainName(facts.base);
  const isCode = facts.exchange === 'BINGX' && BINGX_CODE.test(base);
  const listed = readListed(facts, kind, base, isCode);
  const readings = [...listed, ...withoutEnding(listed, 'X'), ...withoutEnding(listed, 'US')];
  const held = previous?.name ? readLabel(previous.name, kind, facts) : null;
  const heldFirst = held ? [held] : [];
  const linked = Boolean(held && previous?.linked);
  return {
    index, facts, kind, base, isCode, previous, listed, held, linked,
    ownNames: new Set([...readings.map(({ name }) => name), base]),
    candidates: uniqueLabels([...heldFirst, ...readings]),
    fallbacks: linked ? listed : uniqueLabels([...heldFirst, ...listed]),
    misses: held && previous ? previous.misses : 0,
    state: 'open',
    label: null,
  };
}

/** Sorts the contracts once, so that the order of the input can't matter. */
function readContracts(facts: readonly ContractFacts[], given: readonly NameRow[]): Contract[] {
  const previous = new Map(given.map((row) => [at(row.exchange, row.symbol), row]));
  return sortedBy(facts, ({ exchange, symbol }) => [exchangeRank(exchange), exchange, symbol])
    .map((contract, index) => readContract(contract, index, previous.get(at(contract.exchange, contract.symbol))));
}

const pricePerUnit = ({ facts }: Contract, unit: number): number | null => (facts.price ? facts.price / unit : null);

/** The price of one unit of the asset, under the name the contract was placed with. */
const unitPrice = (contract: Contract): number | null => pricePerUnit(contract, contract.label?.unit ?? 1);

const unitPrices = (contracts: readonly Contract[]): number[] => contracts.map(unitPrice).filter((price) => price !== null);

const sameKind = (a: Kind, b: Kind): boolean => a === b || a === '?' || b === '?';

/** Both coins, or neither. */
export const sameSide = (a: Kind, b: Kind): boolean => (a === 'coin') === (b === 'coin') || a === '?' || b === '?';

// ── Steps 1 and 4: by name ──

/** Whether another contract that carries the name counts, by the two prices per unit. */
type PriceTest = (mine: number | null, theirs: number | null, other: Contract, name: string, contract: Contract) => boolean;

const priceWithin = (ratio: number): PriceTest => (mine, theirs) => within(mine, theirs, ratio);
const bothPriced: PriceTest = (mine, theirs) => mine !== null && theirs !== null;
const toldApart = ({ previous: a }: Contract, { previous: b }: Contract): boolean => Boolean(a && b && a.asset !== b.asset);
/** One of the two has no price, and the last run neither told them apart nor gave the other contract a different name. */
const priceMissing: PriceTest = (mine, theirs, other, name, contract) =>
  !bothPriced(mine, theirs, other, name, contract) && !toldApart(contract, other) && (!other.held || other.held.name === name);

const exchangesOf = (contracts: readonly Contract[]): Set<string> => new Set(contracts.map(({ facts }) => facts.exchange));

/** Puts every contract into a group with the contracts of other exchanges that share its name. */
class NameStep {
  /** Who may be called what. Fixed for the step, so that the order in which links are dropped can't change it. */
  private readonly carriers = new Map<string, { contract: Contract; unit: number }[]>();
  /** Members by group once every candidate is checked; links and thin markets don't count. */
  private groupSizes: number[] = [];

  constructor(private readonly contracts: readonly Contract[], private readonly groups: Groups, private readonly log: string[][]) {
    for (const contract of contracts) {
      const labels = contract.linked && contract.held ? [...contract.fallbacks, contract.held] : contract.fallbacks;
      for (const { unit, name } of labels) pushTo(this.carriers, name, { contract, unit });
    }
  }

  run(): void {
    for (const contract of this.contracts) this.confirm(contract);
    this.groupSizes = this.groups.sizes();
    for (const contract of this.contracts) {
      if (contract.linked) this.recheckLink(contract);
      if (contract.state === 'open') this.settleByOwnName(contract);
    }
  }

  private carriersOf(contract: Contract, label: Label, priceTest: PriceTest): Contract[] {
    const mine = pricePerUnit(contract, label.unit);
    // A link made by price has already crossed the exchanges' own classes, so for it a coin only has to stay a coin.
    const alike = contract.linked && sameLabel(label, contract.held) ? sameSide : sameKind;
    return (this.carriers.get(label.name) ?? [])
      .filter(({ contract: other, unit }) => other.facts.exchange !== contract.facts.exchange
        && alike(contract.kind, other.kind)
        && priceTest(mine, pricePerUnit(other, unit), other, label.name, contract))
      .map(({ contract: other }) => other);
  }

  /** The candidate most other exchanges carry at the same price. */
  private confirm(contract: Contract): void {
    let most = 0;
    let best: { label: Label; carriers: Contract[] } | null = null;
    for (const label of contract.candidates) {
      const carriers = this.carriersOf(contract, label, priceWithin(SAME_PRICE));
      const exchanges = exchangesOf(carriers).size;
      if (exchanges > most) {
        most = exchanges;
        best = { label, carriers };
      }
    }
    if (!best) return;
    contract.state = 'confirmed';
    contract.label = best.label;
    for (const carrier of best.carriers) this.groups.join(contract.index, carrier.index);
  }

  /** Joins the largest group that carries the name; of two as large, the one that comes first. */
  private settle(contract: Contract, label: Label, carriers: readonly Contract[]): void {
    const [group] = ascending(new Set(carriers.map(({ index }) => this.groups.rootOf(index))))
      .sort((a, b) => this.groupSizes[b] - this.groupSizes[a]);
    contract.state = 'settled';
    contract.label = label;
    this.groups.join(contract.index, group);
  }

  /** Step 4: does the price still carry a link that only the price made? */
  private recheckLink(contract: Contract): void {
    const { held } = contract;
    if (!held) return;
    if (contract.state === 'confirmed' && sameLabel(contract.label, held)) {
      contract.misses = 0;
      return;
    }
    const unpriced = this.carriersOf(contract, held, priceMissing);
    if (unpriced.length > 0) return this.settle(contract, held, unpriced); // nothing to check against: no miss
    if (contract.state === 'open') {
      if (this.carriersOf(contract, held, bothPriced).length === 0) { // no price to check it against: it stays
        contract.state = 'settled';
        contract.label = held;
        return;
      }
      const passed = this.confirmedThroughOwnName(contract, held);
      if (passed.length > 0) {
        contract.misses = 0;
        return this.settle(contract, held, passed);
      }
    }
    this.countMiss(contract, held);
  }

  /** For a thin market: the contracts that its own listed names reach, and that passed step 1 under the name it holds. */
  private confirmedThroughOwnName(contract: Contract, held: Label): Contract[] {
    return contract.listed
      .flatMap((label) => this.carriersOf(contract, label, priceWithin(OWN_NAME_PRICE)))
      .filter((other) => other.state === 'confirmed' && other.label?.name === held.name);
  }

  private countMiss(contract: Contract, held: Label): void {
    contract.misses += 1;
    const close = this.carriersOf(contract, held, priceWithin(OWN_NAME_PRICE));
    if (contract.state === 'open' && close.length > 0 && contract.misses < MISSES_TO_DROP) {
      return this.settle(contract, held, close);
    }
    contract.linked = false;
    contract.held = null;
    contract.misses = 0;
    this.log.push(['dropped', contract.facts.exchange, contract.facts.symbol, held.name]);
  }

  /** Nobody confirmed a candidate: a thin or closed market, or an asset only this exchange has. */
  private settleByOwnName(contract: Contract): void {
    const { price } = contract.facts;
    // Without a price nothing speaks against the name it was given.
    const labels = contract.held && !price ? contract.fallbacks.slice(0, 1) : contract.fallbacks;
    for (const label of labels) {
      const carriers = this.carriersOf(contract, label, price ? priceWithin(OWN_NAME_PRICE) : priceMissing);
      if (carriers.length > 0) return this.settle(contract, label, carriers);
    }
    contract.state = 'settled';
    contract.label = contract.fallbacks[0] ?? null;
  }
}

// ── Assets, and step 3: the name most exchanges use ──

/** One asset: contracts that turned out to be the same thing. */
interface Asset {
  /** The index of its first contract. */
  readonly id: number;
  readonly contracts: readonly Contract[];
  readonly kind: Kind;
  /** The median of its contracts' prices per unit. */
  readonly price: number | null;
  readonly exchanges: ReadonlySet<string>;
  /** The names its contracts were given before, and on which exchanges. */
  readonly heldOn: ReadonlyMap<string, ReadonlySet<string>>;
  name: string | null;
}

/** What most of the contracts are. */
function commonKind(contracts: readonly Contract[]): Kind {
  const counts = new Map<Kind, number>();
  for (const { kind } of contracts) if (kind !== '?') countOne(counts, kind);
  return firstBy(counts, ([kind, count]) => [-count, kind])?.[0] ?? '?';
}

/** The name a direct call uses, unless that is a code. */
function calledName({ facts, kind, label }: Contract): string | null {
  const name = plainName(facts.call);
  return name && !BINGX_CODE.test(name) ? readLabel(name, kind, facts).name : label?.name ?? null;
}

function usualName(contracts: readonly Contract[], heldOn: Asset['heldOn']): string | null {
  const calledOn = new Map<string, Set<string>>();
  const lists = new Map<string, number>();
  for (const contract of contracts) {
    const called = calledName(contract);
    if (called) addTo(calledOn, called, contract.facts.exchange);
    if (contract.label?.name) countOne(lists, contract.label.name);
  }
  const names = heldOn.size > 0 ? heldOn.keys() : calledOn.keys();
  return firstBy(names, (name) => [
    -(heldOn.get(name)?.size ?? 0),
    -(calledOn.get(name)?.size ?? 0),
    -(lists.get(name) ?? 0),
    /(STOCK|X|US|USD)$/.test(name),
    name,
  ]) ?? null;
}

function readAsset(id: number, contracts: readonly Contract[]): Asset {
  const heldOn = new Map<string, Set<string>>();
  for (const { held, facts } of contracts) if (held) addTo(heldOn, held.name, facts.exchange);
  const prices = unitPrices(contracts);
  return {
    id, contracts, heldOn,
    kind: commonKind(contracts),
    price: prices.length > 0 ? median(ascending(prices)) : null,
    exchanges: exchangesOf(contracts),
    name: usualName(contracts, heldOn),
  };
}

/** The groups as they are now, by the order of their first contract. */
function assetsOf(contracts: readonly Contract[], groups: Groups): Asset[] {
  const members = new Map<number, Contract[]>();
  for (const contract of contracts) pushTo(members, groups.rootOf(contract.index), contract);
  return [...members].map(([id, group]) => readAsset(id, group));
}

function byName(assets: readonly Asset[]): Map<string, Asset[]> {
  const named = new Map<string, Asset[]>();
  for (const asset of assets) if (asset.name) pushTo(named, asset.name, asset);
  return named;
}

/** Joins groups of one name, one kind and one price. A join can change a name, so again until nothing joins. */
function joinSameNames(contracts: readonly Contract[], groups: Groups): void {
  let joined: boolean;
  do {
    joined = false;
    for (const namesakes of byName(assetsOf(contracts, groups)).values()) {
      const [largest, ...others] = sortedBy(namesakes, ({ exchanges, id }) => [-exchanges.size, id]);
      for (const other of others) {
        if (!sameKind(largest.kind, other.kind) || !within(largest.price, other.price, OWN_NAME_PRICE)) continue;
        groups.join(largest.id, other.id);
        joined = true;
      }
    }
  } while (joined);
}

// ── Step 2: by price ──

/** Closes per unit, by hour. */
type Series = ReadonlyMap<number, number>;

const pricedContracts = (asset: Asset): Contract[] => asset.contracts.filter(({ facts }) => facts.price).slice(0, PRICED_PER_SIDE);

/** An asset's middle price, and each of its prices that stands apart from it. */
function pricesOf(asset: Asset): Set<number> {
  if (asset.price === null) return new Set();
  const apart = unitPrices(asset.contracts).filter((price) => !within(price, asset.price, 1 + NEAR_PRICE));
  return new Set([asset.price, ...apart]);
}

/** The pairs of assets at one price that could be one: both coins or neither, and no exchange that lists both. */
function pairsToAsk(assets: readonly Asset[]): [Asset, Asset][] {
  const prices = sortedBy(
    assets.flatMap((asset) => Array.from(pricesOf(asset), (price) => ({ price, asset }))),
    ({ price, asset }) => [price, asset.id],
  );
  const pairs = new Map<string, [Asset, Asset]>();
  prices.forEach(({ price, asset }, i) => {
    for (let j = i + 1; j < prices.length && prices[j].price / price - 1 <= NEAR_PRICE; j++) {
      const other = prices[j].asset;
      if (other === asset || !sameSide(asset.kind, other.kind)) continue;
      if ([...asset.exchanges].some((exchange) => other.exchanges.has(exchange))) continue;
      const pair: [Asset, Asset] = asset.id < other.id ? [asset, other] : [other, asset];
      pairs.set(`${pair[0].id}|${pair[1].id}`, pair);
    }
  });
  return sortedBy(pairs.values(), ([a, b]) => [a.id, b.id]);
}

function correlation(x: readonly number[], y: readonly number[]): number | null {
  const meanX = sum(x) / x.length;
  const meanY = sum(y) / y.length;
  const spreadX = sum(x.map((value) => (value - meanX) * (value - meanX)));
  const spreadY = sum(y.map((value) => (value - meanY) * (value - meanY)));
  if (spreadX <= 0 || spreadY <= 0) return null;
  return sum(x.map((value, i) => (value - meanX) * (y[i] - meanY))) / Math.sqrt(spreadX * spreadY);
}

interface Fit {
  fits: boolean;
  correlation: number | null;
}

/** Do two contracts track one thing? Reads the closed hours before `hour`. */
function compareSeries(x: Series, y: Series, hour: number): Fit {
  const hours = ascending(x.keys()).filter((h) => y.has(h) && h >= hour - FIT.window && h < hour);
  if (hours.length < 3) return { fits: false, correlation: null };
  const pairs = hours.map((h) => [x.get(h)!, y.get(h)!] as const);
  const gaps = ascending(pairs.map(([a, b]) => Math.abs(a / b - 1)));
  const movesX: number[] = [];
  const movesY: number[] = [];
  for (let i = 1; i < hours.length; i++) {
    if (hours[i] - hours[i - 1] !== 1) continue; // a missing candle: this would be two hours' move
    movesX.push(pairs[i][0] / pairs[i - 1][0] - 1);
    movesY.push(pairs[i][1] / pairs[i - 1][1] - 1);
  }
  const moved = movesX.filter((move, i) => move !== 0 && movesY[i] !== 0).length;
  const together = movesX.length > 2 ? correlation(movesX, movesY) : null;
  return {
    correlation: together,
    fits: hours.length >= FIT.hours
      && moved >= FIT.moved
      && median(gaps) <= FIT.medianGap
      && gaps[Math.min(gaps.length - 1, Math.floor(0.95 * gaps.length))] <= FIT.gap95
      && together !== null && together >= FIT.correlation,
  };
}

/** A fit beats none; then the higher correlation. */
const isBetter = (a: Fit, b: Fit): boolean =>
  a.fits === b.fits ? (a.correlation ?? -2) > (b.correlation ?? -2) : a.fits;

/** The closes per unit of each contract, read once. */
function seriesReader(closes: NamingInput['closes']): (contract: Contract) => Series {
  const read = new Map<number, Series>();
  return (contract) => {
    let series = read.get(contract.index);
    if (!series) {
      const { facts, label } = contract;
      series = new Map(Object.entries(closes[at(facts.exchange, facts.symbol)] ?? {})
        .filter(([, close]) => close > 0)
        .map(([hour, close]) => [Number(hour), close / (label?.unit ?? 1)]));
      read.set(contract.index, series);
    }
    return series;
  };
}

/** The best fit between the priced contracts of two assets, or null when no closes are there yet. */
function bestFit(a: Asset, b: Asset, seriesOf: (contract: Contract) => Series, hour: number): Fit | null {
  const read = (asset: Asset): Series[] => pricedContracts(asset).map(seriesOf).filter((series) => series.size > 0);
  let best: Fit | null = null;
  for (const x of read(a)) {
    for (const y of read(b)) {
      const fit = compareSeries(x, y, hour);
      if (!best || isBetter(fit, best)) best = fit;
    }
  }
  return best;
}

/** Joins the assets whose prices say they are one. */
function joinByPrice(
  contracts: readonly Contract[], groups: Groups, { hour, closes }: NamingInput, log: string[][],
): Pick<NamingResult, 'needed' | 'unread'> {
  const pairs = pairsToAsk(assetsOf(contracts, groups));
  const seriesOf = seriesReader(closes);
  const fitting = new Groups(contracts.length);
  const fitted = new Map<number, Asset>();
  let unread = 0;
  for (const [a, b] of pairs) {
    const fit = bestFit(a, b, seriesOf, hour);
    if (!fit) unread += 1;
    if (!fit?.fits) continue;
    fitting.join(a.id, b.id);
    fitted.set(a.id, a).set(b.id, b);
  }

  const clusters = new Map<number, Asset[]>();
  for (const asset of fitted.values()) pushTo(clusters, fitting.rootOf(asset.id), asset);
  for (const cluster of clusters.values()) {
    const [first, ...others] = sortedBy(cluster, ({ id }) => [id]);
    const exchanges = cluster.flatMap((asset) => [...asset.exchanges]);
    const sideBySide = new Set(exchanges).size < exchanges.length;
    log.push([sideBySide ? 'tie' : 'joined', ...[first, ...others].map(({ name, contracts: [{ facts }] }) => name || facts.symbol)]);
    if (!sideBySide) for (const other of others) groups.join(first.id, other.id);
  }

  const asked = new Set(pairs.flat().flatMap(pricedContracts));
  const needed = sortedBy(asked, ({ facts }) => [facts.exchange, facts.symbol])
    .map(({ facts }): [string, string] => [facts.exchange, facts.symbol]);
  return { needed, unread };
}

// ── Step 3: one name, one asset, one contract ──

/** A coin and another asset under one name: one keeps it, the other adds what it is. */
function separateKinds(assets: readonly Asset[], log: string[][]): void {
  for (const [name, namesakes] of byName(assets)) {
    const coins = namesakes.filter(({ kind }) => kind === 'coin');
    const rest = namesakes.filter(({ kind }) => kind !== 'coin');
    if (coins.length === 0 || rest.length === 0) continue;
    const had = (asset: Asset): boolean => asset.heldOn.has(name);
    for (const asset of rest.some(had) && !coins.some(had) ? coins : rest) {
      const ending = KIND_ENDING[asset.kind];
      if (ending && !name.endsWith(ending)) asset.name = name + ending;
      log.push(['shared', name, asset.kind, asset.name ?? '']);
    }
  }
}

// ── A poor name gives way ──

const ENDING = /(STOCK|X|US|USD)$/;
const withoutItsEnding = (name: string): string => name.replace(ENDING, '');
/** No ending reads best, then STOCK or X, then US or USD. */
const endingRank = (name: string): number => (withoutItsEnding(name) === name ? 0 : /(STOCK|X)$/.test(name) ? 1 : 2);
const readsBetter = (fresh: string, held: string): boolean =>
  withoutItsEnding(held) === fresh
  || (withoutItsEnding(held) === withoutItsEnding(fresh) && endingRank(fresh) < endingRank(held));
/** On how many exchanges a list carries the name. */
const carriersOf = (contracts: readonly Contract[], name: string): number =>
  exchangesOf(contracts.filter(({ listed }) => listed.some((label) => label.name === name))).size;

/** Every asset that has or had a name, the unlisted ones included. */
function holdersOf(assets: readonly Asset[], given: readonly NameRow[]): Map<string, Set<string>> {
  const holders = new Map<string, Set<string>>();
  const idOf = new Map(assets.flatMap(({ id, contracts }) => contracts.map(({ facts }) => [at(facts.exchange, facts.symbol), String(id)])));
  for (const row of given) {
    for (const name of [row.assetName, ...row.former]) if (name) addTo(holders, name, idOf.get(at(row.exchange, row.symbol)) ?? row.asset);
  }
  for (const { id, name } of assets) if (name) addTo(holders, name, String(id));
  return holders;
}

/** A name stays, so one given while a single exchange listed the asset would stay for good. The bounds are in the header. */
function settleNames(assets: readonly Asset[], given: readonly NameRow[], log: string[][]): void {
  const holders = holdersOf(assets, given);
  const first = assets.map((asset) => ({ ...asset, heldOn: new Map(), name: usualName(asset.contracts, new Map()) }));
  separateKinds(first, []);
  assets.forEach((asset, index) => {
    const { id, name, contracts, heldOn } = asset;
    const fresh = first[index].name;
    if (!name || !fresh || fresh === name || heldOn.size === 0) return;
    if ([...(holders.get(fresh) ?? [])].some((holder) => holder !== String(id))) return;
    const carry = carriersOf(contracts, usualName(contracts, new Map()) ?? fresh);
    if (!readsBetter(fresh, name) && !(carry >= 3 && carry > 2 * carriersOf(contracts, name))) return;
    log.push(['settled', name, fresh]);
    asset.name = fresh;
    addTo(holders, fresh, String(id)); // two may want it in one hour
  });
}

/** Each contract's name on its exchange. */
function nameEachContract(contracts: readonly Contract[], assets: readonly Asset[]): Map<Contract, string> {
  const names = new Map<Contract, string>();
  const taken = new Set<string>();
  const give = (contract: Contract, name: string): void => {
    names.set(contract, name);
    taken.add(at(contract.facts.exchange, name));
  };

  const claims = new Map<string, { name: string; claimants: Contract[] }>();
  const assetOf = new Map<Contract, Asset>();
  for (const asset of assets) {
    if (!asset.name) continue;
    for (const contract of asset.contracts) {
      assetOf.set(contract, asset);
      const name = labelText({ unit: contract.label?.unit ?? 1, name: asset.name });
      if (name.length > LONGEST_NAME) continue;
      const place = at(contract.facts.exchange, name);
      setOnce(claims, place, { name, claimants: [] });
      claims.get(place)!.claimants.push(contract);
    }
  }
  for (const { name, claimants } of claims.values()) {
    const first = (some: readonly Contract[]) => firstBy(some, ({ base, facts }) => [base !== name, !facts.price, facts.symbol]);
    const holder = first(claimants.filter(({ previous }) => previous?.name === name));
    const heir = holder && holder.base !== name && first(claimants.filter((contract) => contract.base === name
      && assetOf.get(contract) === assetOf.get(holder) && within(unitPrice(contract), unitPrice(holder), SAME_PRICE)));
    const winner = heir || holder || first(claimants);
    if (winner) give(winner, name);
  }

  for (const contract of contracts) {
    const { base, isCode, facts } = contract;
    if (names.has(contract) || isCode || !base || base.length > LONGEST_NAME || taken.has(at(facts.exchange, base))) continue;
    give(contract, base);
  }
  return names;
}

function toRow(contract: Contract, asset: Asset, name: string | null): NameRow {
  const { facts, previous, kind, ownNames } = contract;
  const carried = name ? readLabel(name, kind, facts).name : '';
  const isOwn = ownNames.has(carried) || ownNames.has(carried.replace(/(STOCK|COIN|COMMODITY|FX)$/, ''));
  const first = asset.contracts[0].facts;
  const former = (previous?.former ?? []).filter((old) => old !== name);
  if (previous?.name && previous.name !== name) former.push(previous.name);
  return {
    exchange: facts.exchange,
    symbol: facts.symbol,
    key: facts.key,
    call: facts.call,
    name,
    asset: `${first.exchange}:${first.symbol}`,
    assetName: asset.name,
    unit: contract.label?.unit ?? 1,
    kind: asset.kind,
    linked: carried !== '' && !isOwn,
    misses: contract.misses,
    listed: contract.listed.map((label) => label.name),
    former,
  };
}

/** The name of every contract, by the rule in the header. */
export function nameContracts(input: NamingInput): NamingResult {
  const log: string[][] = [];
  const contracts = readContracts(input.contracts, input.given ?? []);
  const groups = new Groups(contracts.length);
  new NameStep(contracts, groups, log).run();
  joinSameNames(contracts, groups);
  const { needed, unread } = joinByPrice(contracts, groups, input, log);

  const assets = assetsOf(contracts, groups);
  settleNames(assets, input.given ?? [], log);
  separateKinds(assets, log);
  const names = nameEachContract(contracts, assets);
  const rows = assets.flatMap((asset) => asset.contracts.map((contract) => toRow(contract, asset, names.get(contract) ?? null)));
  return { rows: sortedBy(rows, ({ exchange, symbol }) => [exchange, symbol]), needed, unread, log };
}

// ── The look-up ──

declare const COIN_NAME: unique symbol;
/**
 * A name a customer may read. Only `NameBook.nameOf`, the door around it (`coin-name-edge.ts`) and `asCoinName` make
 * one, so an exchange's raw symbol doesn't compile where a `CoinName` is asked for. An `any` slips every brand.
 */
export type CoinName = string & { readonly [COIN_NAME]: true };

/** Text that is shown as a name though no look-up gave it: a contract without one, or a name read back from an answer of
 *  our own. */
export const asCoinName = (text: string): CoinName => text as CoinName;

export type Found =
  | { row: NameRow; how: 'name' | 'asset' | 'old name' | "another exchange's name" }
  /** Not on this exchange. `exchanges` have the asset; none when nobody knows the name. */
  | { row: null; exchanges: string[] };

/** The look-up over one run's rows: what a caller typed to that exchange's contract, and a stored key to the usual name. */
export class NameBook {
  private readonly bySymbol = new Map<string, NameRow>();
  private readonly byKey = new Map<string, NameRow>();
  private readonly byContractName = new Map<string, NameRow>();
  /** The symbol behind a name we sent before: a key, a direct call's name, a former name. */
  private readonly byOldName = new Map<string, string>();
  /** Asset to exchange to its contract there: of two, the one with the asset's name, else the smaller unit. */
  private readonly byAsset = new Map<string, Map<string, NameRow>>();
  private readonly assetsByName = new Map<string, Set<string>>();
  /** Every other name any exchange has used for an asset. */
  private readonly assetsByAlias = new Map<string, Set<string>>();

  constructor(rows: readonly NameRow[]) {
    for (const row of rows) this.bySymbol.set(at(row.exchange, row.symbol), row);
    const inOrder = sortedBy(rows, ({ unit, name, assetName, exchange, symbol }) =>
      [!name || name !== assetName, unit, name === null, exchangeRank(exchange), exchange, symbol]);
    for (const row of inOrder) this.add(row);
  }

  private add(row: NameRow): void {
    const { exchange, asset } = row;
    const key = typedText(row.key);
    setOnce(this.byAsset, asset, new Map());
    setOnce(this.byAsset.get(asset)!, exchange, row);
    this.byKey.set(at(exchange, key), row);
    if (row.name) this.byContractName.set(at(exchange, row.name), row);
    if (row.assetName) addTo(this.assetsByName, row.assetName, asset);
    const sentBefore = [key, typedText(row.call), ...row.former];
    for (const name of sentBefore) setOnce(this.byOldName, at(exchange, name), row.symbol);
    for (const name of [...sentBefore, ...row.listed]) addTo(this.assetsByAlias, name, asset);
  }

  /** The contract our stored calls know as `key`. */
  rowOf(exchange: ExchangeId, key: string): NameRow | undefined {
    return this.byKey.get(at(exchange, typedText(key)));
  }

  /** Its usual name. */
  nameOf(exchange: ExchangeId, key: string): CoinName | null {
    return (this.rowOf(exchange, key)?.name ?? null) as CoinName | null;
  }

  /** An asset's contract on each exchange that has one. */
  contractsOf(asset: string): ReadonlyMap<string, NameRow> {
    return this.byAsset.get(asset) ?? new Map<string, NameRow>();
  }

  /** The contract a caller means on `exchange`: the usual name wins over an old one, and that over another exchange's. */
  find(exchange: ExchangeId, text: string): Found {
    const typed = typedText(text);
    const plain = plainName(text);
    const named = this.byContractName.get(at(exchange, plain));
    if (named) return { row: named, how: 'name' };

    const assets = this.assetsNamed(text);
    for (const asset of assets) {
      const row = this.byAsset.get(asset)?.get(exchange);
      if (row) return { row, how: 'asset' };
    }

    const symbol = this.byOldName.get(at(exchange, typed)) || this.byOldName.get(at(exchange, plain));
    const old = symbol ? this.bySymbol.get(at(exchange, symbol)) : undefined;
    if (old) return { row: old, how: 'old name' };

    const aliased = [...(this.assetsByAlias.get(typed) ?? this.assetsByAlias.get(plain) ?? [])];
    const only = aliased.length === 1 ? this.byAsset.get(aliased[0])?.get(exchange) : undefined; // of two assets, neither is meant
    if (only) return { row: only, how: "another exchange's name" };

    const holders = (assets.length > 0 ? assets : aliased).flatMap((asset) => [...(this.byAsset.get(asset)?.keys() ?? [])]);
    return { row: null, exchanges: sortedBy(new Set(holders), (holder) => [holder]) };
  }

  /** The assets of that usual name, with or without a lot: 1000PEPE asks for PEPE. */
  assetsNamed(text: string): string[] {
    const plain = plainName(text);
    if (!plain) return [];
    return [...(this.assetsByName.get(plain) ?? this.assetsByName.get(readLabel(plain).name) ?? [])];
  }
}
