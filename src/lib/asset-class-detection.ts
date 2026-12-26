/**
 * asset-class-detection.ts — THE asset-class engine: the single source of truth for
 * "what asset class is (coin, venue)?".
 *
 * OPS-TIER-CLASSIFIER-XVENUE-W1 built it as the ONE derivation both
 * `asset-tiers.ts::classifyAsset` (tier display) and `underlying-type.ts::resolveAssetClass`
 * (session/funding) project from (Single-Derivation-Rule). It lives in its own low-level module,
 * below both of them: never import asset-tiers / underlying-type / tradfi-funding / venue-listing
 * here. The adapters are below this module and import none of them.
 *
 * OPS-ASSET-CLASS-TOTALITY-W1 — every perp gets its class from its own venue's record:
 *  - RECORDS. Each field venue's detector returns one `{native, bare, flag, tag}` per listed
 *    instrument — crypto ones too, because a venue's own "this is crypto" is evidence.
 *  - ONE RULE FOR LABELS (OPS-ASSET-CLASS-TOTALITY-W3). `settleLabels` says what an exchange's label
 *    means: its row in `VENUE_TAG_CLASS` (market-sessions-constants), else its word, checked against the
 *    other exchanges' lists, else their vote, else nothing: a coin under an undecided label is what most
 *    other exchanges list it as, else its static name's class, else `'UNKNOWN'`, which claims nothing (no
 *    session note, no Tier 3). A new label needs no code, and it keeps its meaning while a list behind that
 *    is missing.
 *  - REFINEMENT. A level-1/0 tag (Bybit `stock`, Bitget `isRwa`) borrows the most specific level-2
 *    class another venue gives the same underlying — exact bare first, then `recordForms`. Refinement
 *    only ever picks a CLASS; it never decides TradFi vs crypto. The classes a list named stay until it can
 *    be read again.
 *  - EXACT-FIRST. A coin on a field venue resolves through that venue's OWN record, reached by the
 *    adapter's own forward mapper (`to<Venue>Symbol`) — the instrument the adapter actually trades,
 *    so a ticker clash (Binance `CAT` = `1000CATUSDT`, not Caterpillar's `CATUSDT`; BingX `CVX` vs
 *    `NCSKCVX2USD`) cannot collide. A coin with no own record falls to the cross-venue union, where a
 *    field venue's EXACT crypto listing beats any TradFi one; only then may its de-tokenized query
 *    form decide TradFi (TSLAX → TSLA, ratified Q3). Storage-side form expansion is retired.
 *  - EVERY VENUE DECODES ITSELF (OPS-TIER-CLASSIFIER-DECODE-W2). The tag table, the keying and the
 *    detectors are keyed by every `ExchangeId`: tsc refuses a venue without its own detector, so no
 *    venue is read only through the union (XT, HTX and Phemex each sent TradFi books to the CRYPTO
 *    floor that way). The union remains the fallback for instruments a venue leaves without a record.
 *  - LEDGER. Every snapshot carries `ledger`: `labels` (each label, its class and what settled it),
 *    `conflicts`, `lost`, `collisions` and the failed venues. `src/scripts/asset-class-totality.ts` builds its
 *    own snapshot from a live read of the active venues and turns that ledger into the daily canary's verdict.
 *
 * Degradation (unchanged): live snapshot → kept (stale) snapshot → STATIC_ASSET_CLASS_MAP floor.
 * Per-venue fail-open: one venue down never blocks classification. The read path is SYNC over the
 * pre-warmed snapshot so `classifyAsset` stays sync across its performance-db call-sites.
 *
 * TEST SEAMS: `_clearAssetClassCache()` · `_setDetectorsForTest(partial)` ·
 * `_loadVenueRecordsForTest(records)` · `_warmForTest()` · `_getAssetClassState()` ·
 * `_getAssetClassLedgerForTest()`. Real network is
 * never hit under vitest unless detectors are injected.
 */
import type { ExchangeId } from '../types.js';
import {
  STATIC_ASSET_CLASS_MAP,
  VENUE_TAG_CLASS,
  TAG_PATTERNS,
  ASSET_CLASSES,
  ASSET_CLASS_TAXONOMY,
  type AssetClass,
  type FieldVenue,
  type TagClass,
  type TagLevel,
} from './market-sessions-constants.js';
import { upstreamFetch, VENUE_FETCH_CONFIGS } from './adapters/_upstream-fetch.js';
import { toBinanceSymbol } from './adapters/binance.js';
import { toGateSymbol } from './adapters/gateio.js';
import { toMexcSymbol } from './adapters/mexc.js';
import { toBitgetSymbol } from './adapters/bitget.js';
import { toBybitSymbol } from './adapters/bybit.js';
import { toWhitebitSymbol } from './adapters/whitebit.js';
import { toBitmartSymbol } from './adapters/bitmart.js';
import { toBingxSymbol } from './adapters/bingx.js';
import { toOKXInstId } from './adapters/okx.js';
import { toXtSymbol } from './adapters/xt.js';
import { toHtxSymbol } from './adapters/htx.js';
import { toPhemexSymbol } from './adapters/phemex.js';
import { toAsterSymbol } from './adapters/aster.js';
import { toKucoinSymbol } from './adapters/kucoin.js';
import { toWeexSymbol } from './adapters/weex.js';
import { fetchHlMarketListing, hlClaimedName, readHlMarketListing } from './adapters/hyperliquid.js';
import { readListPages } from './universe-admission.js';

/**
 * Crypto tickers that collide with (or resemble) TradFi symbols — never Tier 3, whatever a venue
 * tags them. SPX (the SPX6900 memecoin, ≠ SP500 the index) needs no row: every field venue lists it
 * as crypto, and exact crypto evidence wins.
 */
const CRYPTO_DENYLIST: ReadonlySet<string> = new Set([
  // Ticker-collision crypto (spec C2 + the ...X majors the deToken guard also covers).
  'TNSR', 'Q', 'FIO', 'IDOL', 'ASTEROID', 'DYDX', 'APEX',
  'AVAX', 'FLUX', 'IMX', 'GMX',
  // Stablecoins — crypto, NEVER FX. A venue's forex tag must not tier USDC/USDT as
  // TradFi (C3 canary caught `USDC -> FX` live, 2026-06-21).
  'USDC', 'USDT', 'USDE', 'DAI', 'FDUSD', 'TUSD', 'USDD', 'PYUSD', 'USDP', 'GUSD', 'USDS', 'USD1', 'EURC', 'EURT',
  // Crypto tokens pegged to a commodity (gold) — crypto, NOT a commodity perp; the real
  // metal tickers (XAU/XAG/XPT/XPD) are unaffected (C3 canary caught XAUT/PAXG -> COMMODITY).
  'XAUT', 'PAXG',
  // Allora (0.50 USDT; Binance and MEXC list it as crypto), not Allstate: WEEX files ALLUSDT under
  // Indices (OPS-TIER-CLASSIFIER-DECODE-W2, 2026-11-12), and no venue lists an Allstate ALL.
  'ALL',
]);

// ── Symbol forms ──

/**
 * Drop a tokenization marker to recover the underlying ticker: a trailing `STOCK`
 * (MEXC `SNDKSTOCK`/Bybit `AMDSTOCK`→`AMD`) or a trailing single `X` on a ≥4-char
 * base (`AAPLX`→`AAPL`, `MSTRX`→`MSTR`). The ≥4-char guard is deliberate: it leaves
 * the crypto majors that legitimately end in `X` intact (`DYDX`/`AVAX`/`FLUX`/`IMX`/
 * `GMX` all have <4 chars before the `X`), so a tokenized stock de-tokenizes but a
 * crypto coin does not.
 */
export function deToken(sym: string): string {
  let x = sym.replace(/STOCK$/, '');
  if (/^[A-Z0-9]{4,}X$/.test(x)) x = x.slice(0, -1);
  return x;
}

/**
 * REFINE_FORMS — the other spellings a bare may carry for the same underlying: de-token
 * (STOCK / X), the BingX NC wrapper (`NCSKTSLA2USD`→`TSLA`), Bitget's HKD line
 * (`TENCENTHKD`→`TENCENT`) and a USD pair leg (`JP225USD`→`JP225`). Used to pick a CLASS during
 * refinement (through `recordForms`), and — only for a coin with no own record and no exact crypto
 * listing anywhere — as the query-side TradFi decision (ratified Q3).
 */
export function refineForms(bare: string): string[] {
  const out: string[] = [];
  const add = (f: string | undefined): void => { if (f && f !== bare && !out.includes(f)) out.push(f); };
  add(deToken(bare));
  const nc = bare.match(/^NC(?:SK|SI|CO|FX)(.+?)2USD$/)?.[1];
  add(nc ?? bare.match(/^([A-Z0-9]{3,})USD$/)?.[1]); // a wrapper's own `2USD` is not a USD leg
  add(bare.match(/^([A-Z0-9]{2,})HKD$/)?.[1]);
  return out;
}

/** The forms of a LISTED contract: BingX's stock wrapper opens in any currency (`NCSKSOFTBANK2JPY`→`SOFTBANK`). A name
 *  without a record keeps `refineForms`: opened, `NCSKTAIYOYUDEN2JPY`'s past calls would change tier. */
function recordForms(bare: string): string[] {
  const stock = bare.match(/^NCSK(.+?)2[A-Z]{3}$/)?.[1];
  return stock ? [stock] : refineForms(bare);
}

// ── Records ──

export type VenueFlag = 'TRADFI' | 'CRYPTO';

/** One listed instrument, as its own venue records it. */
export interface VenueRecord {
  /** The venue's own instrument id (`TSLAUSDT`, `TSLA-USDT-SWAP`, `NCSKTSLA2USD-USDT`, `xyz:TSLA`). */
  native: string;
  /** `native` minus the venue's quote suffix / dex prefix — nothing else is stripped (`NCSKTSLA2USD`, `EURUSD`). */
  bare: string;
  /** What the tag's row in `VENUE_TAG_CLASS` says; null when it has none (`settleLabels` decides then). */
  flag: VenueFlag | null;
  /** The venue's own discriminator value (`HK_EQUITY`, `stocks`, `3`, `isRwa`, ``); of several labels, the one that counts. */
  tag: string;
  /** Every label of the contract, where the venue gives several (MEXC, XT, HTX, Aster). */
  labels?: readonly string[];
}

/** A field venue's detector: every listed USDT perp it publishes. Throws on a failed fetch. Hyperliquid's adds to `unnamed`
 *  the contracts it leaves out because they have no name yet. */
export type VenueDetector = (unnamed?: string[]) => Promise<VenueRecord[]>;

interface VenueKeying {
  /** native → bare: strip the venue's quote suffix / dex prefix ONCE (the exchange-universe derivation). */
  bare: (native: string) => string;
  /** coin → the native instrument the venue's ADAPTER trades for it. Absent ⇒ the bare IS the coin. */
  native?: (coin: string) => string;
}

const VENUE_KEYING: Readonly<Record<FieldVenue, VenueKeying>> = {
  BINANCE: { bare: (s) => s.replace(/USDT$/, ''), native: toBinanceSymbol },
  GATE: { bare: (s) => s.replace(/_USDT$/, ''), native: toGateSymbol },
  MEXC: { bare: (s) => s.replace(/_USDT$/, ''), native: toMexcSymbol },
  BITGET: { bare: (s) => s.replace(/USDT$/, ''), native: toBitgetSymbol },
  BYBIT: { bare: (s) => s.replace(/USDT$/, ''), native: toBybitSymbol },
  WHITEBIT: { bare: (s) => s.replace(/_PERP$/, ''), native: toWhitebitSymbol },
  EDGEX: { bare: (s) => s.replace(/USD$/, '') },
  BITMART: { bare: (s) => s.replace(/USDT$/, ''), native: toBitmartSymbol },
  BINGX: { bare: (s) => s.replace(/-USDT$/, ''), native: toBingxSymbol },
  HL: { bare: hlClaimedName }, // the detector's records carry the name HL's listing serves instead (`STXSTOCK`)
  OKX: { bare: (s) => s.replace(/-USDT-SWAP$/, ''), native: toOKXInstId },
  XT: { bare: (s) => s.replace(/_usdt$/, ''), native: toXtSymbol },
  HTX: { bare: (s) => s.replace(/-USDT$/, ''), native: toHtxSymbol },
  PHEMEX: { bare: (s) => s.replace(/USDT$/, ''), native: toPhemexSymbol },
  ASTER: { bare: (s) => s.replace(/USDT$/, ''), native: toAsterSymbol },
  KUCOIN: { bare: (s) => s.replace(/USDTM$/, ''), native: toKucoinSymbol },
  WEEX: { bare: (s) => s.replace(/USDT$/, ''), native: toWeexSymbol },
};

/** The field venues, in tag-table order — also the union's tie-break order. */
export const FIELD_VENUES: readonly FieldVenue[] = Object.keys(VENUE_TAG_CLASS) as FieldVenue[];

/**
 * Every `ExchangeId` is a field venue: tsc refuses one without a tag table, a keying and a detector
 * (rank 1 — OPS-TIER-CLASSIFIER-DECODE-W2 retired `UNION_VENUES`, the list of venues read only through
 * the cross-venue union). Three venues on that list sent TradFi books to the CRYPTO floor although each
 * published the class itself (XT, HTX and Phemex: OPS-ASSET-CLASS-{XT,HTX,PHEMEX}-DECODE-W1), and the
 * last three published one too (Aster `underlyingSubType`, KuCoin `assetClass`, WEEX `underlyingType`).
 */
type Undecoded = Exclude<ExchangeId, FieldVenue>;
const _everyVenueDecoded: [Undecoded] extends [never] ? true : Undecoded = true;
const _fieldVenuesAreExchanges: readonly ExchangeId[] = FIELD_VENUES;
void _everyVenueDecoded; void _fieldVenuesAreExchanges;

/** The exchange's own name for the coin's contract, or null where the coin's name alone doesn't give it (HL: its
 *  listing decides, see `resolveHlMarket`). The way back is `venueRecord(…).bare`. */
export function venueNativeName(venue: ExchangeId, coin: string): string | null {
  return VENUE_KEYING[venue].native?.(coin) ?? null;
}

export function isFieldVenue(v: string): v is FieldVenue {
  return Object.prototype.hasOwnProperty.call(VENUE_TAG_CLASS, v);
}

/** Build a record. `labels`: all of them, where the venue gives several. */
export function venueRecord(venue: FieldVenue, native: string, tag: string, labels?: readonly string[]): VenueRecord {
  const row = labelRow(VENUE_TAG_CLASS, venue, tag);
  return {
    native,
    bare: VENUE_KEYING[venue].bare(native).toUpperCase(),
    flag: row ? sideOf(row.cls) : null,
    tag,
    ...(labels && { labels }),
  };
}

/** The record of a contract that carries several labels; `none` is its tag when no row and no word is among them. */
function labelledRecord(venue: FieldVenue, native: string, labels: readonly string[], none: string): VenueRecord {
  return venueRecord(venue, native, countingLabel(venue, labels, VENUE_TAG_CLASS)?.label ?? none, labels);
}

// ── What a label means ──

/** venue → label → what it says: `VENUE_TAG_CLASS`, or that table with rows left out. */
export type LabelRows = Readonly<Record<FieldVenue, Readonly<Record<string, TagClass | 'CRYPTO'>>>>;

const familyOf = (c: AssetClass) => ASSET_CLASS_TAXONOMY[c].family;
const sideOf = (c: AssetClass): VenueFlag => (c === 'CRYPTO' ? 'CRYPTO' : 'TRADFI');
const CRYPTO_LISTING: TagClass = { cls: 'CRYPTO', level: 2 };

function labelRow(rows: LabelRows, venue: FieldVenue, label: string): TagClass | undefined {
  if (!Object.prototype.hasOwnProperty.call(rows[venue], label)) return undefined;
  const row = rows[venue][label];
  return row === 'CRYPTO' ? CRYPTO_LISTING : row;
}

interface LabelWord extends TagClass { country: boolean }

/** What a label's own word says (`TAG_PATTERNS`), or null when it has none. */
function labelWord(label: string): LabelWord | null {
  for (const { re, cls, level } of TAG_PATTERNS) {
    const m = label.match(re);
    if (!m) continue;
    if (cls !== 'BY_COUNTRY') return { cls, level, country: false };
    const country = m[1].toUpperCase();
    return { cls: country === 'US' ? 'EQUITY' : ASSET_CLASSES.find((c) => c === `${country}_EQUITY`) ?? 'INTL_EQUITY', level, country: true };
  }
  return null;
}

/**
 * Which of a contract's labels counts: the first row it carries. Two kinds of word beat a row that says less: a
 * country beats a stock row without a market (`gbstocks` beside `stock`), and any word but a pre-market one beats
 * MEXC's `tradfi`, which only says "not crypto"; the class then stays open. (MEXC puts `preipo` on contracts whose
 * funding moves, DEEPSEEK's too, and our pre-IPO note calls it fixed.) Other words beside a row tell us nothing:
 * `aipowerenergy` sits on US stocks. Without a row, the word that says most; without a word, null.
 */
function countingLabel(venue: FieldVenue, labels: readonly string[], rows: LabelRows): { label: string; classOpen: boolean } | null {
  const words = labels.filter((l) => !labelRow(rows, venue, l)).sort().flatMap((label) => {
    const word = labelWord(label);
    return word ? [{ label, ...word }] : [];
  });
  const says = (most: typeof words, classOpen: boolean) => most.length > 0
    ? { label: most.reduce((a, b) => (a.level >= b.level ? a : b)).label, classOpen } : null;
  const first = Object.keys(rows[venue]).find((l) => l !== '' && labels.includes(l));
  if (first === undefined) return says(words, false);
  const row = labelRow(rows, venue, first)!;
  const country = words.find((w) => w.country);
  if (country && row.level < 2 && familyOf(row.cls) === 'EQUITY') return { label: country.label, classOpen: false };
  const generic = venue === 'MEXC' && first === 'tradfi';
  return (generic ? says(words.filter((w) => w.cls !== 'PREMARKET'), true) : null) ?? { label: first, classOpen: false };
}

interface Listing extends TagClass { native: string }
/** bare → venue → how it lists that name. */
type Listings = Map<string, Map<FieldVenue, Listing>>;

function addListing(to: Listings, venue: FieldVenue, { native, bare }: VenueRecord, cls: AssetClass, level: TagLevel): void {
  const by = to.get(bare) ?? new Map<FieldVenue, Listing>();
  to.set(bare, by);
  const prior = by.get(venue);
  if (!prior || native < prior.native) by.set(venue, { native, cls, level }); // of two contracts under one name, always the same one
}

/** How the other venues list a coin: by its exact name, else by the first of its other forms that one lists as TradFi. */
function listedElsewhere(listings: Listings, venue: FieldVenue, bare: string): { crypto: number; tradfi: Listing[] } {
  const others = (name: string) => [...(listings.get(name) ?? [])].filter(([v]) => v !== venue).map(([, l]) => l);
  const exact = others(bare);
  const tradfi = exact.filter((l) => l.cls !== 'CRYPTO');
  if (exact.length > 0) return { crypto: exact.length - tradfi.length, tradfi };
  for (const form of recordForms(bare)) {
    const found = others(form).filter((l) => l.cls !== 'CRYPTO');
    if (found.length > 0) return { crypto: 0, tradfi: found };
  }
  return { crypto: 0, tradfi: [] };
}

/** The commonest class, a tie A–Z: never by the order of the lists. */
function commonest(classes: readonly AssetClass[]): AssetClass | null {
  const n = new Map<AssetClass, number>();
  for (const c of classes) n.set(c, (n.get(c) ?? 0) + 1);
  return [...n].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : 1))[0]?.[0] ?? null;
}
/** The class the others' labels name for a coin: those that name class and market. */
const namedClass = (tradfi: readonly Listing[]) => commonest(tradfi.filter((l) => l.level === 2).map((l) => l.cls));
const coinClass = (tradfi: readonly Listing[]) => namedClass(tradfi) ?? commonest(tradfi.map((l) => l.cls));

/** What the other venues say about a label's coins. A coin that as many list as crypto as list it as TradFi is TradFi. */
interface Evidence {
  /** Coins that another venue lists. */
  found: number;
  crypto: number;
  tradfi: number;
  /** The class of each TradFi coin, and of those whose class some label names. */
  classes: AssetClass[];
  named: AssetClass[];
}

function evidenceFor(listings: Listings, venue: FieldVenue, contracts: readonly VenueRecord[]): Evidence {
  const e: Evidence = { found: 0, crypto: 0, tradfi: 0, classes: [], named: [] };
  for (const { bare } of contracts) {
    const { crypto, tradfi } = listedElsewhere(listings, venue, bare);
    if (crypto + tradfi.length === 0) continue;
    e.found++;
    if (crypto > tradfi.length) { e.crypto++; continue; }
    e.tradfi++;
    e.classes.push(coinClass(tradfi)!);
    const named = namedClass(tradfi);
    if (named) e.named.push(named);
  }
  return e;
}

/** At least 3 coins, and 90 % of them. */
export const oneSided = (n: number, of: number) => of >= 3 && n / of >= 0.9;

/**
 * A word stands unless the lists speak against it: more of its coins are crypto elsewhere, a pre-market label has
 * no coin that another venue lists as TradFi (tokens are called pre-market too), or the others name another class
 * for its coins. That last one overrules only words that name a class and a market we don't know as a country's:
 * the commonest class they name, left open; an unknown country stays INTL_EQUITY, but each coin may read its own.
 */
function judgeWord(word: LabelWord, e: Evidence): TagClass | null {
  if (e.crypto > e.tradfi || (word.cls === 'PREMARKET' && e.tradfi === 0)) return null;
  const others = e.named.filter((c) => c !== word.cls);
  const knownMarket = word.country && word.cls !== 'INTL_EQUITY';
  if (word.level < 2 || knownMarket || !oneSided(others.length, e.named.length)) return { cls: word.cls, level: word.level };
  return { cls: word.country ? word.cls : commonest(others)!, level: 0 };
}

/** A label without a word is what the others list its coins as, or undecided. */
function judgeVote(e: Evidence): TagClass | null {
  if (oneSided(e.crypto, e.found)) return CRYPTO_LISTING;
  return oneSided(e.tradfi, e.found) ? { cls: commonest(e.classes)!, level: 0 } : null;
}

/** One venue's label and what it means. */
export interface SettledLabel {
  venue: FieldVenue;
  label: string;
  /** null = undecided. */
  cls: AssetClass | null;
  level: TagLevel;
  /** `held`: an earlier word or vote, kept while a list it was decided on is missing. */
  by: 'row' | 'word' | 'vote' | 'held' | 'none';
  natives: string[];
  /** Its coins that other venues list: all, those on its side of crypto / TradFi, those on the other (undecided: TradFi, crypto). */
  found: number;
  for: number;
  against: number;
}

/** Is this venue's list at hand? An empty one is a read that failed: every venue lists something. */
const hasList = (records: Partial<Record<FieldVenue, readonly VenueRecord[]>>, venue: FieldVenue) => (records[venue]?.length ?? 0) > 0;

/** What a word or a vote decided, and the venues whose lists were at hand. */
interface LabelDecision extends TagClass { venue: FieldVenue; lists: readonly FieldVenue[] }
/** `<venue> <label>` → its decision. Each build hands them to the next, in memory only. */
export type LabelDecisions = ReadonlyMap<string, LabelDecision>;

/**
 * What every label means — one rule for all venues, in no order of venues or contracts. A row wins. Words are
 * judged all at once, against the rows and each other's words; then each label without one is voted on by the
 * rows and the words that stood. A label that a vote settled never votes: two unknown labels can't prove each other.
 *
 * `prior`: what the last build decided. A word or a vote is kept while a list it was decided on is missing and the
 * coins still found don't speak against it, so a failed fetch changes no label's answer. With all of those lists at
 * hand it is judged afresh.
 */
export function settleLabels(
  records: Partial<Record<FieldVenue, readonly VenueRecord[]>>,
  rows: LabelRows = VENUE_TAG_CLASS,
  prior: LabelDecisions = new Map(),
): { labels: SettledLabel[]; of: ReadonlyMap<VenueRecord, { label: SettledLabel; level: TagLevel; votes: boolean }>; decisions: LabelDecisions } {
  interface Group { venue: FieldVenue; label: string; row?: TagClass; word: LabelWord | null; contracts: VenueRecord[] }
  const groups: Group[] = [];
  const classOpen = new Set<VenueRecord>();
  for (const venue of FIELD_VENUES) {
    const byLabel = new Map<string, Group>();
    const seen = new Set<string>();
    for (const r of records[venue] ?? []) {
      if (seen.has(r.native)) continue; // a venue listing the same instrument twice
      seen.add(r.native);
      const counts = r.labels ? countingLabel(venue, r.labels, rows) : null;
      const label = counts?.label ?? r.tag;
      if (counts?.classOpen) classOpen.add(r);
      let g = byLabel.get(label);
      if (!g) {
        const row = labelRow(rows, venue, label);
        g = { venue, label, row, word: row ? null : labelWord(label), contracts: [] };
        byLabel.set(label, g);
        groups.push(g);
      }
      g.contracts.push(r);
    }
  }
  const listingsBy = (says: (g: Group) => TagClass | null | undefined): Listings => {
    const listings: Listings = new Map();
    for (const g of groups) {
      const said = says(g);
      if (said) for (const r of g.contracts) addListing(listings, g.venue, r, said.cls, classOpen.has(r) ? 0 : said.level);
    }
    return listings;
  };

  const here = FIELD_VENUES.filter((v) => hasList(records, v));
  const decisions = new Map([...prior].filter(([, d]) => !here.includes(d.venue))); // its own list is missing: kept for its return
  const answers = new Map<Group, { e: Evidence; by: SettledLabel['by']; says: TagClass | null }>();
  const decide = (g: Group, by: 'word' | 'vote', e: Evidence, now: TagClass | null): void => {
    const key = `${g.venue} ${g.label}`;
    const had = prior.get(key);
    const against = had?.cls === 'CRYPTO' ? e.tradfi > e.crypto : e.crypto > e.tradfi;
    const held = had !== undefined && !against && had.lists.some((v) => !here.includes(v));
    const says: LabelDecision | null = held ? had : now && { venue: g.venue, cls: now.cls, level: now.level, lists: here };
    if (says) decisions.set(key, says);
    answers.set(g, { e, by: held ? 'held' : says ? by : 'none', says });
  };
  const claims = listingsBy((g) => g.row ?? g.word);
  for (const g of groups) {
    if (!g.word) continue;
    const e = evidenceFor(claims, g.venue, g.contracts);
    decide(g, 'word', e, judgeWord(g.word, e));
  }
  const voters = listingsBy((g) => g.row ?? answers.get(g)?.says); // taken before the votes: a vote never votes
  for (const g of groups) {
    if (g.row || g.word) continue;
    const e = evidenceFor(voters, g.venue, g.contracts);
    decide(g, 'vote', e, judgeVote(e));
  }

  const labels: SettledLabel[] = [];
  const of = new Map<VenueRecord, { label: SettledLabel; level: TagLevel; votes: boolean }>();
  for (const g of groups) {
    const { e, by, says } = answers.get(g) ?? { e: evidenceFor(voters, g.venue, g.contracts), by: 'row' as const, says: g.row! };
    const label: SettledLabel = {
      venue: g.venue,
      label: g.label,
      cls: says?.cls ?? null,
      level: says?.level ?? 0,
      by,
      natives: g.contracts.map((r) => r.native),
      found: e.found,
      ...(says?.cls === 'CRYPTO' ? { for: e.crypto, against: e.tradfi } : { for: e.tradfi, against: e.crypto }),
    };
    labels.push(label);
    for (const r of g.contracts) of.set(r, { label, level: classOpen.has(r) ? 0 : label.level, votes: !!(g.row ?? g.word) });
  }
  return { labels, of, decisions };
}

// ── Detectors (one per field venue; each reads the venue's own per-instrument field) ──

function fetchVenue<T>(venue: ExchangeId, url: string): Promise<T> {
  return upstreamFetch<T>(VENUE_FETCH_CONFIGS[venue], { url });
}

/** Phemex's crypto listing subtypes — no record: the union keeps deciding them, as on XT and HTX. */
const PHEMEX_CRYPTO_SUBTYPES: ReadonlySet<string> = new Set(['Normal', 'Pilot']);

const DETECTORS: Readonly<Record<FieldVenue, VenueDetector>> = {
  // Binance — contractType PERPETUAL (crypto) vs TRADIFI_PERPETUAL + underlyingType.
  BINANCE: async () => {
    const j = await fetchVenue<{ symbols?: Array<{ symbol?: string; contractType?: string; underlyingType?: string | null }> }>(
      'BINANCE', 'https://fapi.binance.com/fapi/v1/exchangeInfo');
    const out: VenueRecord[] = [];
    for (const s of j.symbols ?? []) {
      if (!s.symbol?.endsWith('USDT')) continue;
      if (s.contractType === 'PERPETUAL') out.push(venueRecord('BINANCE', s.symbol, 'PERPETUAL'));
      else if (s.contractType === 'TRADIFI_PERPETUAL') out.push(venueRecord('BINANCE', s.symbol, s.underlyingType ?? ''));
    }
    return out;
  },
  // Gate — contract_type ('' = crypto; stocks/indices/commodities/metals/forex).
  GATE: async () => {
    const arr = await fetchVenue<Array<{ name?: string; contract_type?: string }>>(
      'GATE', 'https://api.gateio.ws/api/v4/futures/usdt/contracts');
    return (arr ?? []).filter((c) => c.name?.endsWith('_USDT')).map((c) => venueRecord('GATE', c.name!, c.contract_type ?? ''));
  },
  // MEXC — typeLabel 2 or a tradfi zone marks TradFi; of its zones, `countingLabel` picks the tag.
  MEXC: async () => {
    const j = await fetchVenue<{ data?: Array<{ symbol?: string; typeLabel?: number | string; conceptPlate?: string[] }> }>(
      'MEXC', 'https://contract.mexc.com/api/v1/contract/detail');
    const out: VenueRecord[] = [];
    for (const c of j.data ?? []) {
      if (!c.symbol?.endsWith('_USDT')) continue;
      const zones = (c.conceptPlate ?? []).map((z) => z.toLowerCase().replace(/^mc-trade-zone-/, ''));
      const tradfi = String(c.typeLabel) === '2' || zones.includes('tradfi');
      out.push(tradfi ? labelledRecord('MEXC', c.symbol, zones, `zones:${zones.join(',')}`) : venueRecord('MEXC', c.symbol, ''));
    }
    return out;
  },
  // Bitget — isRwa === "YES" (binary; the class comes from refinement).
  BITGET: async () => {
    const j = await fetchVenue<{ data?: Array<{ symbol?: string; isRwa?: string }> }>(
      'BITGET', 'https://api.bitget.com/api/v2/mix/market/contracts?productType=usdt-futures');
    return (j.data ?? []).filter((c) => c.symbol?.endsWith('USDT')).map((c) => venueRecord('BITGET', c.symbol!, c.isRwa === 'YES' ? 'isRwa' : ''));
  },
  // Bybit — symbolType ('' / innovation = crypto; stock/ETF/commodity/forex); USDT perps. The answer comes in pages,
  // read by the rule admission and the gate use; one that ends before its last page is a failed fetch.
  BYBIT: async () => {
    type Instruments = { result?: { list?: Array<{ symbol?: string; symbolType?: string; contractType?: string; quoteCoin?: string }> } };
    const { payloads, cut } = await readListPages('BYBIT', (url) => fetchVenue<Instruments>('BYBIT', url));
    if (cut !== null) throw new Error(`Bybit answered with part of its list (${cut})`);
    const out: VenueRecord[] = [];
    for (const c of payloads.flatMap((j) => j.result?.list ?? [])) {
      if (c.contractType !== 'LinearPerpetual' || c.quoteCoin !== 'USDT' || !c.symbol) continue;
      out.push(venueRecord('BYBIT', c.symbol, c.symbolType ?? ''));
    }
    return out;
  },
  // WhiteBit — isTradFiFutures on the `_PERP` markets.
  WHITEBIT: async () => {
    const arr = await fetchVenue<Array<{ name?: string; isTradFiFutures?: boolean }>>(
      'WHITEBIT', 'https://whitebit.com/api/v4/public/markets');
    return (arr ?? []).filter((c) => c.name?.endsWith('_PERP'))
      .map((c) => venueRecord('WHITEBIT', c.name!, c.isTradFiFutures === true ? 'isTradFiFutures' : ''));
  },
  // EdgeX — isStock on data.contractList[] (retired venue; fails open).
  EDGEX: async () => {
    const j = await fetchVenue<{ data?: { contractList?: Array<{ contractName?: string; isStock?: boolean }> } }>(
      'EDGEX', 'https://pro.edgex.exchange/api/v1/public/meta/getMetaData');
    return (j.data?.contractList ?? []).filter((c) => c.contractName)
      .map((c) => venueRecord('EDGEX', c.contractName!, c.isStock === true ? 'isStock' : ''));
  },
  // BitMart — a non-empty tradfi_info object (retired venue; fails open).
  BITMART: async () => {
    const j = await fetchVenue<{ data?: { symbols?: Array<{ symbol?: string; tradfi_info?: unknown }> } }>(
      'BITMART', 'https://api-cloud-v2.bitmart.com/contract/public/details');
    return (j.data?.symbols ?? []).filter((c) => c.symbol?.endsWith('USDT'))
      .map((c) => venueRecord('BITMART', c.symbol!, c.tradfi_info ? 'tradfi_info' : ''));
  },
  // BingX — no field; the NC?? wrapper prefix is the venue's own TradFi marker.
  BINGX: async () => {
    const j = await fetchVenue<{ data?: Array<{ symbol?: string }> }>(
      'BINGX', 'https://open-api.bingx.com/openApi/swap/v2/quote/contracts');
    return (j.data ?? []).filter((c) => c.symbol?.endsWith('-USDT'))
      .map((c) => venueRecord('BINGX', c.symbol!, c.symbol!.match(/^(NC[A-Z]{2})/)?.[1] ?? ''));
  },
  // HL — the main dex is crypto; the xyz builder dex is TradFi. ONE `allPerpMetas` call (the sampler's
  // ≤ 1 HL call per run) returns every dex's universe, and the adapter names each market in it: one name,
  // one contract. Only the adapter's dexes (main, xyz) are records; a contract without a name is none, and goes to `left`.
  HL: async (left = []) => {
    const { markets, unnamed } = await fetchHlMarketListing();
    left.push(...unnamed.map((u) => u.market));
    return [...markets].filter(([, m]) => !m.delisted)
      .map(([name, m]) => ({ ...venueRecord('HL', m.market, m.dex === 'standard' ? 'main' : m.dex), bare: name.toUpperCase() }));
  },
  // OKX — instCategory (1 crypto · 3 stocks · 4 commodities) + ruleType pre_market; USDT-margined swaps.
  OKX: async () => {
    const j = await fetchVenue<{ data?: Array<{ instId?: string; instCategory?: string; ruleType?: string }> }>(
      'OKX', 'https://www.okx.com/api/v5/public/instruments?instType=SWAP');
    return (j.data ?? []).filter((c) => c.instId?.endsWith('-USDT-SWAP'))
      .map((c) => venueRecord('OKX', c.instId!, c.ruleType === 'pre_market' ? 'pre_market' : (c.instCategory ?? '')));
  },
  // XT — `tags` on the USDT perpetuals; `countingLabel` picks one. An UNTAGGED contract is NOT crypto
  // evidence: XT leaves some stocks untagged (2026-11-12: CLSK, MURATA, SOFTBANK, ZHIPU, GOPRO sat
  // untagged in its stock plates), so it yields no record and the union keeps deciding it.
  XT: async () => {
    const j = await fetchVenue<{ result?: Array<{ symbol?: string; contractType?: string; quoteCoin?: string; tags?: string[] | null }> }>(
      'XT', 'https://fapi.xt.com/future/market/v1/public/symbol/list');
    const out: VenueRecord[] = [];
    for (const c of j.result ?? []) {
      if (c.contractType !== 'PERPETUAL' || c.quoteCoin !== 'usdt' || !c.symbol?.endsWith('_usdt')) continue;
      const tags = (c.tags ?? []).filter((t) => typeof t === 'string' && t !== '');
      if (tags.length === 0) continue;
      out.push(labelledRecord('XT', c.symbol, tags, tags.join('+')));
    }
    return out;
  },
  // HTX — its class words, case-folded across `tradfi_labels` and `labels`; `countingLabel` picks one.
  // `labels` mixes the class with marketing words and carries `globalindex` on BTC, so a contract needs a
  // row, the word `tradfi` or a `tradfi_labels` value to be a record; `tradfi` alone is itself the tag
  // (2026-12-22: OKTA, JD, CGNX and five more). Any other contract is NOT crypto evidence: HTX leaves FX
  // pairs and some stocks unlabeled (2026-11-12: EURUSD, USDJPY, GBPUSD, USDBRL, CMCSA, SNPS), so it yields
  // no record and the union keeps deciding it.
  HTX: async () => {
    const j = await fetchVenue<{ data?: Array<{ contract_code?: string; business_type?: string; labels?: string[] | null; tradfi_labels?: string[] | null }> }>(
      'HTX', 'https://api.hbdm.com/linear-swap-api/v1/swap_contract_info');
    const words = (xs: string[] | null | undefined): string[] =>
      (xs ?? []).filter((t) => typeof t === 'string' && t !== '').map((t) => t.toLowerCase());
    const out: VenueRecord[] = [];
    for (const c of j.data ?? []) {
      if (c.business_type !== 'swap' || !c.contract_code?.endsWith('-USDT')) continue;
      const tradfi = words(c.tradfi_labels);
      const labels = [...new Set([...tradfi, ...words(c.labels)])];
      const none = labels.includes('tradfi') ? 'tradfi' : tradfi.join('+');
      if (none === '' && !labels.some((l) => labelRow(VENUE_TAG_CLASS, 'HTX', l))) continue;
      out.push(labelledRecord('HTX', c.contract_code, labels, none));
    }
    return out;
  },
  // Phemex — `perpProductSubType` on the USDT perpetuals (Normal · Pilot · TradFi · PreMarket): the tag
  // is a TradFi contract's `perpProductSubGroup` (`TradFi` when it has none), else the subtype. Normal
  // and Pilot are Phemex's crypto listings and yield no record (the union keeps deciding them); any
  // other subtype is a tag for `settleLabels`, never dropped. Delisted contracts stay: Phemex keeps them in
  // this list and the track record keeps their books (2026-11-12: CATX). A list in which no contract carries
  // a subtype is a schema change, not an empty venue: it throws, so Phemex lands in `failed` instead of
  // silently classing nothing.
  PHEMEX: async () => {
    const j = await fetchVenue<{ data?: { perpProductsV2?: Array<{ symbol?: string; quoteCurrency?: string; perpProductSubType?: string | null; perpProductSubGroup?: string | null }> } }>(
      'PHEMEX', 'https://api.phemex.com/public/products');
    const out: VenueRecord[] = [];
    let typed = 0;
    for (const c of j.data?.perpProductsV2 ?? []) {
      if (c.quoteCurrency !== 'USDT' || !c.symbol?.endsWith('USDT')) continue;
      const sub = typeof c.perpProductSubType === 'string' ? c.perpProductSubType : '';
      if (sub === '') continue;
      typed++;
      if (PHEMEX_CRYPTO_SUBTYPES.has(sub)) continue;
      out.push(venueRecord('PHEMEX', c.symbol, sub === 'TradFi' ? (c.perpProductSubGroup || 'TradFi') : sub));
    }
    if (typed === 0) throw new Error('Phemex products: no USDT perpetual carries perpProductSubType');
    return out;
  },
  // Aster — `symbolType` 1 marks TradFi and `underlyingSubType` names the class, beside category words:
  // `countingLabel` picks one. symbolType 0 is crypto evidence (tag ''): Aster's RTX is a 0.22 USDT token,
  // not Gate's Raytheon (2026-11-12). Any other symbolType is a tag of its own, `symbolType:N`, for
  // `settleLabels`. A list in which no contract carries a symbolType throws (schema change).
  ASTER: async () => {
    const j = await fetchVenue<{ symbols?: Array<{ symbol?: string; contractType?: string; quoteAsset?: string; symbolType?: number | string | null; underlyingSubType?: string[] | null }> }>(
      'ASTER', 'https://fapi.asterdex.com/fapi/v1/exchangeInfo');
    const out: VenueRecord[] = [];
    let typed = 0;
    for (const s of j.symbols ?? []) {
      if (s.contractType !== 'PERPETUAL' || s.quoteAsset !== 'USDT' || !s.symbol?.endsWith('USDT')) continue;
      if (s.symbolType === undefined || s.symbolType === null) continue;
      typed++;
      const type = String(s.symbolType);
      if (type === '0') { out.push(venueRecord('ASTER', s.symbol, '')); continue; }
      const words = (s.underlyingSubType ?? []).filter((w) => typeof w === 'string' && w !== '');
      out.push(type === '1' ? labelledRecord('ASTER', s.symbol, words, words.join('+') || 'symbolType:1') : venueRecord('ASTER', s.symbol, `symbolType:${type}`));
    }
    if (typed === 0) throw new Error('Aster exchangeInfo: no USDT perpetual carries symbolType');
    return out;
  },
  // KuCoin — `assetClass` on the USDT-margined perpetuals: the tag is PRE_MARKET for a pre-market stock,
  // else the stock's `subMarketType`, else the asset class (CRYPTO is crypto evidence). A list in which no
  // contract carries an assetClass throws (schema change).
  KUCOIN: async () => {
    const j = await fetchVenue<{ data?: Array<{ symbol?: string; type?: string; quoteCurrency?: string; assetClass?: string | null; subMarketType?: string | null; marketStage?: string | null }> }>(
      'KUCOIN', 'https://api-futures.kucoin.com/api/v1/contracts/active');
    const out: VenueRecord[] = [];
    let typed = 0;
    for (const c of j.data ?? []) {
      if (c.type !== 'FFWCSX' || c.quoteCurrency !== 'USDT' || !c.symbol?.endsWith('USDTM')) continue;
      const cls = typeof c.assetClass === 'string' ? c.assetClass : '';
      if (cls === '') continue;
      typed++;
      const tag = cls !== 'STOCK' ? cls : c.marketStage === 'PRE_MARKET' ? 'PRE_MARKET' : (c.subMarketType || 'STOCK');
      out.push(venueRecord('KUCOIN', c.symbol, tag));
    }
    if (typed === 0) throw new Error('KuCoin contracts: no USDT perpetual carries assetClass');
    return out;
  },
  // WEEX — `contractType` TRADIFI_PERPETUAL marks TradFi and `underlyingType` names the class. A PERPETUAL
  // contract is NOT crypto evidence: WEEX lists JP225 (the Nikkei) as one (2026-11-12), so it yields no
  // record and the union decides it. A list in which no contract carries a contractType throws (schema change).
  WEEX: async () => {
    const j = await fetchVenue<{ symbols?: Array<{ symbol?: string; contractType?: string | null; underlyingType?: string | null }> }>(
      'WEEX', 'https://api-contract.weex.com/capi/v3/market/exchangeInfo');
    const out: VenueRecord[] = [];
    let typed = 0;
    for (const s of j.symbols ?? []) {
      if (!s.symbol?.endsWith('USDT') || typeof s.contractType !== 'string' || s.contractType === '') continue;
      typed++;
      if (s.contractType !== 'TRADIFI_PERPETUAL') continue;
      out.push(venueRecord('WEEX', s.symbol, s.underlyingType || 'TRADIFI_PERPETUAL'));
    }
    if (typed === 0) throw new Error('WEEX exchangeInfo: no USDT contract carries contractType');
    return out;
  },
};

// ── Snapshot ──

interface ResolvedRecord extends VenueRecord {
  venue: FieldVenue;
  /** CRYPTO or the refined TradFi class. Under an undecided label (`flag` null): what the other venues list the
   *  coin as, else its static name's class, else `'UNKNOWN'`. */
  cls: AssetClass | 'UNKNOWN';
  /** The level of the venue's OWN tag (refinement never raises it). */
  level: TagLevel;
}
type DecidedRecord = ResolvedRecord & { cls: AssetClass };

/** What the engine answers: a class, `'UNKNOWN'` (listed, but nothing says what it is), or null (nobody lists it). */
export type AssetClassAnswer = AssetClass | 'UNKNOWN' | null;

export interface VenueLedger {
  tradfi: number;
  crypto: number;
  /** TradFi instruments whose own coin does NOT resolve to their class — must be 0. */
  lost: number;
  /** Bares two listed instruments share on one venue — must be 0. */
  collisions: number;
  /** TradFi instruments no coin can reach: the adapter maps their bare to another instrument (Binance CATUSDT ← 1000CAT). */
  shadowed: number;
  /** TradFi-tagged instruments the crypto deny-list overrides (stablecoins, gold tokens). */
  denied: number;
}

export interface AssetClassLedger {
  probedAt: number;
  /** Field venues without a list this build: the fetch failed, or it came back empty. */
  failed: ExchangeId[];
  /** Every label: what it means, what settled it, and what the other venues' lists say about its coins. */
  labels: SettledLabel[];
  /** Venues disagreeing about one underlying (the own record / first venue kept). */
  conflicts: Array<{ key: string; kind: 'level2' | 'refine' | 'crypto-vs-tradfi'; classes: Array<{ venue: ExchangeId; cls: AssetClass }> }>;
  lost: Array<{ venue: ExchangeId; native: string; expected: AssetClass; got: AssetClassAnswer }>;
  collisions: Array<{ venue: ExchangeId; bare: string; natives: string[] }>;
  venues: Partial<Record<ExchangeId, VenueLedger>>;
}

/** One venue's records, by instrument id (for a venue with a forward mapper) and by bare. */
interface OwnRecords { byNative: ReadonlyMap<string, ResolvedRecord>; byBare: ReadonlyMap<string, ResolvedRecord> }

export interface AssetClassSnapshot {
  /** venue → own instrument id → record. Today's lists only. */
  byNative: Map<FieldVenue, Map<string, ResolvedRecord>>;
  /** venue → bare → record (collision check). Today's lists only. */
  byBare: Map<FieldVenue, Map<string, ResolvedRecord>>;
  /** venue → the records its own coins are looked up in: today's, or while its list is missing the last ones read. */
  own: ReadonlyMap<FieldVenue, OwnRecords>;
  /** Bares some field venue lists as crypto. */
  exactCrypto: Set<string>;
  /** Bare → class of the first venue (tag-table order) listing it as TradFi. */
  exactTradFi: Map<string, AssetClass>;
  /** Bares listed under a label nobody can read, for which nothing else names a class. */
  undecided: Set<string>;
  /** What the labels' words and votes decided, for the next build. */
  decisions: LabelDecisions;
  /** Per venue, the coins whose class and market its labels name, for the next build: a missing list's are its last. */
  named: ReadonlyMap<FieldVenue, ReadonlyArray<{ bare: string; cls: AssetClass }>>;
  ledger: AssetClassLedger;
  probedAt: number;
}

const SNAPSHOT_TTL_MS = 60 * 60 * 1000; // 1h refresh cadence
let snapshot: AssetClassSnapshot | null = null;
let warmInflight: Promise<void> | null = null;
let detectorOverride: Partial<Record<FieldVenue, VenueDetector>> | null = null;

/** When the live snapshot was last (re)built. `null` until the first warm. */
export function assetClassProbedAt(): number | null {
  return snapshot?.probedAt ?? null;
}

function staticSeed(keys: readonly string[]): AssetClass | null {
  for (const k of keys) {
    if (!Object.prototype.hasOwnProperty.call(STATIC_ASSET_CLASS_MAP, k)) continue;
    const s = STATIC_ASSET_CLASS_MAP[k];
    if (s !== 'CRYPTO') return s;
  }
  return null;
}

/** Majority class among hits; a tie goes to the first hit (tag-table venue order). */
function pickClass(hits: ReadonlyArray<{ venue: FieldVenue; cls: AssetClass }>): AssetClass {
  const n = new Map<AssetClass, number>();
  for (const h of hits) n.set(h.cls, (n.get(h.cls) ?? 0) + 1);
  let best = hits[0].cls;
  for (const h of hits) if ((n.get(h.cls) ?? 0) > (n.get(best) ?? 0)) best = h.cls;
  return best;
}

/**
 * Pure: per-venue records → snapshot (label → class, refinement, union, ledger). `failed` names the
 * field venues whose fetch failed; they list nothing. `rows`: see `settleLabels`. `last`: the build before this
 * one; what a missing list said there about a label or a coin's class still holds, and its own coins keep their class.
 */
export function buildAssetClassSnapshot(
  records: Partial<Record<FieldVenue, readonly VenueRecord[]>>,
  failed: readonly ExchangeId[] = [],
  probedAt: number = Date.now(),
  rows: LabelRows = VENUE_TAG_CLASS,
  last: AssetClassSnapshot | null = null,
): AssetClassSnapshot {
  const ledger: AssetClassLedger = { probedAt, failed: [...failed], labels: [], conflicts: [], lost: [], collisions: [], venues: {} };
  const byNative = new Map<FieldVenue, Map<string, ResolvedRecord>>();
  const byBare = new Map<FieldVenue, Map<string, ResolvedRecord>>();
  const all: DecidedRecord[] = [];
  const undecided: ResolvedRecord[] = [];
  const voters: DecidedRecord[] = []; // under a label that its row or its word settled

  // 1. Label → class.
  const settled = settleLabels(records, rows, last?.decisions);
  ledger.labels = settled.labels;
  for (const venue of FIELD_VENUES) {
    const recs = records[venue];
    if (!recs) continue;
    const nat = new Map<string, ResolvedRecord>();
    const bar = new Map<string, ResolvedRecord>();
    const vl: VenueLedger = { tradfi: 0, crypto: 0, lost: 0, collisions: 0, shadowed: 0, denied: 0 };
    for (const r of recs) {
      if (nat.has(r.native)) continue; // a venue listing the same instrument twice
      const { label: { label: tag, cls }, level, votes } = settled.of.get(r)!;
      let rr: ResolvedRecord;
      if (cls === null) {
        rr = { ...r, venue, flag: null, tag, cls: 'UNKNOWN', level };
        undecided.push(rr);
      } else {
        const decided: DecidedRecord = { ...r, venue, flag: sideOf(cls), tag, cls, level };
        vl[cls === 'CRYPTO' ? 'crypto' : 'tradfi']++;
        all.push(decided);
        if (votes) voters.push(decided);
        rr = decided;
      }
      nat.set(r.native, rr);
      const prior = bar.get(r.bare);
      if (prior) {
        vl.collisions++;
        ledger.collisions.push({ venue, bare: r.bare, natives: [prior.native, r.native] });
      } else {
        bar.set(r.bare, rr);
      }
    }
    byNative.set(venue, nat);
    byBare.set(venue, bar);
    ledger.venues[venue] = vl;
  }

  // 2. Refinement — every level-2 TradFi class indexed under its bare and its forms. A missing list still names the
  //    classes it named last; what is listed, and what conflicts, only today's lists say.
  const named = new Map<FieldVenue, ReadonlyArray<{ bare: string; cls: AssetClass }>>();
  const level2 = new Map<string, Array<{ venue: FieldVenue; cls: AssetClass }>>();
  for (const venue of FIELD_VENUES) {
    const names = hasList(records, venue) ? all.filter((r) => r.venue === venue && r.flag === 'TRADFI' && r.level === 2) : last?.named.get(venue) ?? [];
    named.set(venue, names.map(({ bare, cls }) => ({ bare, cls })));
    for (const { bare, cls } of names) for (const k of [bare, ...recordForms(bare)]) level2.set(k, [...(level2.get(k) ?? []), { venue, cls }]);
  }
  const today = (hits: ReadonlyArray<{ venue: FieldVenue; cls: AssetClass }>) => hits.filter((h) => hasList(records, h.venue));
  const conflictKeys = new Set<string>();
  const conflict = (key: string, kind: AssetClassLedger['conflicts'][number]['kind'], classes: Array<{ venue: ExchangeId; cls: AssetClass }>) => {
    if (conflictKeys.has(`${kind}:${key}`)) return;
    conflictKeys.add(`${kind}:${key}`);
    ledger.conflicts.push({ key, kind, classes });
  };
  for (const r of all) {
    if (r.flag !== 'TRADFI') continue;
    if (r.level === 2) {
      const others = today(level2.get(r.bare) ?? []).filter((h) => h.venue !== r.venue && h.cls !== r.cls);
      if (others.length > 0) conflict(r.bare, 'level2', [{ venue: r.venue, cls: r.cls }, ...others]); // own wins
      continue;
    }
    const family = r.level === 1 ? familyOf(r.cls) : null;
    const keys = [r.bare, ...recordForms(r.bare)];
    let refined: AssetClass | null = null;
    for (const k of keys) {
      const hits = (level2.get(k) ?? []).filter((h) => h.venue !== r.venue && (family === null || familyOf(h.cls) === family));
      if (hits.length === 0) continue;
      refined = pickClass(hits);
      if (new Set(today(hits).map((h) => h.cls)).size > 1) conflict(k, 'refine', today(hits));
      break;
    }
    if (refined === null) {
      const seed = staticSeed(keys);
      if (seed && (family === null || familyOf(seed) === family)) refined = seed;
    }
    if (refined !== null) r.cls = refined;
  }
  // A contract under an undecided label is what most other venues list its coin as, counted as in the vote.
  const listings: Listings = new Map();
  if (undecided.length > 0) for (const r of voters) addListing(listings, r.venue, r, r.cls, r.level);
  for (const r of undecided) {
    const { crypto, tradfi } = listedElsewhere(listings, r.venue, r.bare);
    if (crypto > tradfi.length) r.cls = 'CRYPTO';
    else if (tradfi.length > crypto) r.cls = coinClass(tradfi)!;
    else r.cls = staticSeed([r.bare, ...recordForms(r.bare).filter((f) => !isDenied(f))]) ?? 'UNKNOWN';
  }

  // A venue's own coins. An hour without its list must not move the ones that nobody else lists to another tier.
  const own = new Map<FieldVenue, OwnRecords>();
  for (const venue of FIELD_VENUES) {
    const records = byNative.get(venue)?.size ? { byNative: byNative.get(venue)!, byBare: byBare.get(venue)! } : last?.own.get(venue);
    if (records) own.set(venue, records);
  }

  // 3. The cross-venue union (no-own-record lookups).
  const exactCrypto = new Set<string>();
  const exactTradFi = new Map<string, AssetClass>();
  for (const r of all) {
    if (r.flag === 'CRYPTO') exactCrypto.add(r.bare);
    else if (!exactTradFi.has(r.bare)) exactTradFi.set(r.bare, r.cls);
  }
  for (const r of all) {
    if (r.flag === 'TRADFI' && exactCrypto.has(r.bare)) {
      conflict(r.bare, 'crypto-vs-tradfi', all.filter((x) => x.bare === r.bare).map((x) => ({ venue: x.venue, cls: x.cls })));
    }
  }

  const snap: AssetClassSnapshot = {
    byNative, byBare, own, exactCrypto, exactTradFi,
    undecided: new Set(undecided.filter((r) => r.cls === 'UNKNOWN').map((r) => r.bare)),
    decisions: settled.decisions, named, ledger, probedAt,
  };

  // 4. Lost — every reachable TradFi instrument must resolve, through its own coin, to its class.
  for (const r of all) {
    if (r.flag !== 'TRADFI') continue;
    const vl = ledger.venues[r.venue]!;
    if (isDenied(r.bare)) { vl.denied++; continue; }
    const toNative = VENUE_KEYING[r.venue].native;
    if (toNative && toNative(r.bare) !== r.native) { vl.shadowed++; continue; }
    const got = classifyIn(snap, r.bare, r.venue);
    if (got !== r.cls) {
      vl.lost++;
      ledger.lost.push({ venue: r.venue, native: r.native, expected: r.cls, got });
    }
  }
  return snap;
}

/** The deny-list names exact crypto tickers; a form of one (Binance's own EQUITY `USDEX`) is not denied. */
function isDenied(sym: string): boolean {
  return CRYPTO_DENYLIST.has(sym);
}

function ownRecord(s: AssetClassSnapshot, venue: ExchangeId, sym: string): ResolvedRecord | undefined {
  if (!isFieldVenue(venue)) return undefined;
  const toNative = VENUE_KEYING[venue].native;
  const own = s.own.get(venue);
  return toNative ? own?.byNative.get(toNative(sym)) : own?.byBare.get(sym);
}

function classifyIn(s: AssetClassSnapshot, sym: string, venue?: ExchangeId): AssetClassAnswer {
  if (isDenied(sym)) return 'CRYPTO';
  const own = venue ? ownRecord(s, venue, sym) : undefined;
  if (own) return own.cls;                       // the venue's own record decides
  if (s.exactCrypto.has(sym)) return 'CRYPTO';   // exact crypto evidence anywhere beats any TradFi
  const forms = refineForms(sym).filter((f) => !isDenied(f));
  for (const k of [sym, ...forms]) {             // exact TradFi, then the query-side form (Q3)
    const c = s.exactTradFi.get(k);
    if (c) return c;
  }
  const seed = staticSeed([sym, ...forms]);
  if (seed) return seed;
  return [sym, ...forms].some((k) => s.undecided.has(k)) ? 'UNKNOWN' : null; // listed, but nobody can say what it is
}

/**
 * HL contracts the snapshot was built without because they had no name yet, and the listing that last led to a new read.
 * Only `warmAssetClasses` sets them, with the snapshot: the hourly naming job reads the same records, and what its read
 * left out says nothing about ours.
 */
let hlUnnamed: readonly string[] = [];
let hlReadAgainFor = 0;

/** Does HL's listing name one of them now? True once per listing: the read it leads to may leave the same ones out. */
function hlNamedSince(): boolean {
  const listing = readHlMarketListing();
  if (!listing || listing.loadedAt === hlReadAgainFor || !hlUnnamed.some((market) => listing.names.has(market))) return false;
  hlReadAgainFor = listing.loadedAt;
  return true;
}

/**
 * Warm the asset-class snapshot (async). Called from `asset-tiers.ts::warmTierCaches` at boot and
 * on the 1h cadence. Per-venue fail-open; a build that found nothing keeps the prior (stale)
 * snapshot. NEVER hits the network under vitest unless detectors are injected.
 *
 * Whichever warmer runs first at boot, HL's shared names may not be settled yet. A snapshot without
 * them is taken once more when they are, behind the callers: the one in hand answers until then.
 */
export async function warmAssetClasses(): Promise<void> {
  const fresh = snapshot !== null && Date.now() - snapshot.probedAt < SNAPSHOT_TTL_MS;
  if (!detectorOverride && process.env.VITEST) return;
  if (fresh && !hlNamedSince()) return;
  warmInflight ??= (async () => {
    try {
      const { records, failed, unnamed } = await collectVenueRecords();
      const next = buildAssetClassSnapshot(records, failed, Date.now(), VENUE_TAG_CLASS, snapshot);
      if (next.exactTradFi.size > 0 || next.exactCrypto.size > 0 || !snapshot) {
        snapshot = next;
        if (records.HL) hlUnnamed = unnamed; // else it still has HL's last records
      }
    } catch (e) {
      console.warn(`[asset-class] warm failed (keeping prior snapshot): ${e instanceof Error ? e.message : e}`);
    } finally {
      warmInflight = null;
    }
  })();
  return fresh ? undefined : warmInflight;
}

/**
 * Fetch every field venue's records (in parallel), skipping `skip` (retired venues). A venue whose fetch
 * throws or finds no contract is listed in `failed` and contributes nothing — never blocks the others.
 * `unnamed`: HL's contracts that have no name yet, and so no record.
 */
export async function collectVenueRecords(
  skip: ReadonlySet<string> = new Set(),
): Promise<{ records: Partial<Record<FieldVenue, VenueRecord[]>>; failed: FieldVenue[]; unnamed: string[] }> {
  const detectors: Partial<Record<FieldVenue, VenueDetector>> = detectorOverride ?? DETECTORS;
  const venues = FIELD_VENUES.filter((v) => detectors[v] && !skip.has(v));
  const unnamed: string[] = [];
  const results = await Promise.allSettled(venues.map((v) => detectors[v]!(unnamed)));
  const records: Partial<Record<FieldVenue, VenueRecord[]>> = {};
  const failed: FieldVenue[] = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled' && r.value.length > 0) records[venues[i]] = r.value;
    else {
      const why = r.status === 'fulfilled' ? 'it lists nothing' : r.reason instanceof Error ? r.reason.message : r.reason;
      failed.push(venues[i]);
      console.debug(`[asset-class] ${venues[i]} detector failed (fail-open): ${why}`);
    }
  });
  return { records, failed, unnamed };
}

/**
 * SYNC: the AssetClass of a coin on a venue — `'CRYPTO'` when there is crypto evidence (the
 * venue's own record, an exact crypto listing elsewhere, the deny-list), a TradFi class when there
 * is TradFi evidence, `'UNKNOWN'` when it is listed only under labels nobody can read, `null` when nobody
 * lists it. Reads the pre-warmed snapshot (cold ⇒ the STATIC seed floor). Never throws. With no venue, only
 * the cross-venue union applies.
 */
export function getAssetClass(coin: string, venue?: ExchangeId): AssetClassAnswer {
  const sym = String(coin).toUpperCase().trim();
  if (!snapshot) return isDenied(sym) ? 'CRYPTO' : staticSeed([sym, ...refineForms(sym).filter((f) => !isDenied(f))]);
  return classifyIn(snapshot, sym, venue);
}

/** Pure: `getAssetClass` against a GIVEN snapshot — the census/check path (serving reads the warm one). */
export function assetClassIn(snap: AssetClassSnapshot, coin: string, venue?: ExchangeId): AssetClassAnswer {
  return classifyIn(snap, String(coin).toUpperCase().trim(), venue);
}

/** SYNC: the TradFi class of a coin on a venue, or null when it is crypto / unknown (`classifyAsset`'s read). */
export function getTradFiClass(coin: string, venue?: ExchangeId): AssetClass | null {
  const c = getAssetClass(coin, venue);
  return c === null || c === 'CRYPTO' || c === 'UNKNOWN' ? null : c;
}

// ── Test seams (never call in production) ──

/** Test-only: the serving snapshot's ledger, or null before the first warm. */
export function _getAssetClassLedgerForTest(): AssetClassLedger | null {
  return snapshot?.ledger ?? null;
}

/** Test-only: build the snapshot NOW from the active detectors, bypassing the env + TTL guards. */
export async function _warmForTest(): Promise<void> {
  const { records, failed } = await collectVenueRecords();
  snapshot = buildAssetClassSnapshot(records, failed, Date.now(), VENUE_TAG_CLASS, snapshot);
}

/** Full reset: snapshot + inflight + detector overrides. */
export function _clearAssetClassCache(): void {
  hlUnnamed = [];
  hlReadAgainFor = 0;
  snapshot = null;
  warmInflight = null;
  detectorOverride = null;
}

/** A venue's live detector, so that a test can inject one venue's and no other's. */
export function _detectorForTest(venue: FieldVenue): VenueDetector {
  return DETECTORS[venue];
}

/** Inject per-venue detectors (or `null` to restore the live registry); drops the current snapshot. */
export function _setDetectorsForTest(partial: Partial<Record<FieldVenue, VenueDetector>> | null): void {
  detectorOverride = partial;
  snapshot = null;
}

/**
 * Test-only: install venue records as `[native, tag]` pairs — synchronously as the snapshot, and as
 * the detectors a later warm would read.
 */
export function _loadVenueRecordsForTest(pairs: Partial<Record<FieldVenue, ReadonlyArray<readonly [string, string]>>>): void {
  const records: Partial<Record<FieldVenue, VenueRecord[]>> = {};
  for (const v of Object.keys(pairs) as FieldVenue[]) records[v] = pairs[v]!.map(([n, t]) => venueRecord(v, n, t));
  detectorOverride = Object.fromEntries(Object.entries(records).map(([v, r]) => [v, async () => r])) as Partial<Record<FieldVenue, VenueDetector>>;
  snapshot = buildAssetClassSnapshot(records);
}

/** Read-only inspector: snapshot presence, age, union sizes, venues. */
export function _getAssetClassState(): { warm: boolean; ageMs: number | null; unionSize: number; venues: number } {
  return {
    warm: snapshot !== null,
    ageMs: snapshot ? Date.now() - snapshot.probedAt : null,
    unionSize: snapshot ? snapshot.exactTradFi.size : 0,
    venues: snapshot?.byNative.size ?? 0,
  };
}
