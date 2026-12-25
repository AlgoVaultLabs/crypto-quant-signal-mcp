/**
 * asset-class-totality.ts — the asset-class engine's census, and the daily check of what our lists make a customer see
 * (OPS-ASSET-CLASS-TOTALITY-W1, W4).
 *
 *   node dist/scripts/asset-class-totality.js --census [--out <path>]
 *   node dist/scripts/asset-class-totality.js --check
 *
 * Both read every ACTIVE exchange live (`getActivePromotedVenueIds`: a retired one is skipped, never counted as a failed
 * read) through the code that serves customers, so they can only describe what serving does.
 *
 *  --census  writes the raw class records (`[native, tag]` per contract) to `tests/fixtures/asset-class-census.json`, the
 *            offline lists the engine's tests run on. A failed read writes nothing.
 *  --check   adds the listing gate, the names the scan hands out, HL's markets without a name, and the public totals'
 *            tiers. `ops/monitoring/tier-misclassification-canary.sh` runs it daily in the app container.
 *
 * What it says, a line each, the verdict last (`ASSET_CLASS_TOTALITY_VERDICT=PASS|FAIL|INDETERMINATE`, exit 0/1/3; gate on
 * the token, never on the code):
 *
 *   FAIL <kind> key=<key> … sees="…" decide="…"   A finding: what a customer sees, and what a person has to decide.
 *       refused     the gate turns away contracts the exchange trades
 *       unreached   a trading contract's own name leads to another contract, or to none (`scan-name-reach.ts`)
 *       stock-name  a new HL coin claims the name a stock answers to; the stock keeps it, the coin needs a name
 *       no-name     another HL market that trades without a name
 *       label       a label nobody can read, or one the other exchanges' lists contradict
 *       lost        a stock whose own name no longer gets its class
 *       collision   two contracts of one exchange under one name
 *       tier        a tier in the public totals that contradicts the class
 *   UNREAD <exchange> reason="…"   A list that failed, is empty or stayed partial. PUBLIC_TOTALS: the public totals; ALL:
 *                                  nothing could be judged.
 *   OPEN label key=<key> … waits_for=…   A label that only a missing list could settle.
 *   label …                        A label that settled itself: news, not a finding.
 *
 * Any finding is FAIL, whatever else is unread; without one, anything unread is INDETERMINATE. A key names one finding
 * from day to day and fits the pager's pattern; the check itself remembers nothing. A contract that does not trade is
 * never a finding, and a finding never asks for a row in a table: a label's meaning is a decision, not an entry.
 */
import { createHash } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { listHlMarkets, type HlMarketListing, readHlMarketListing } from '../lib/adapters/hyperliquid.js';
import {
  assetClassIn,
  buildAssetClassSnapshot,
  collectVenueRecords,
  FIELD_VENUES,
  getTradFiClass,
  oneSided,
  refineForms,
  venueNativeName,
  warmAssetClasses,
  type AssetClassAnswer,
  type AssetClassSnapshot,
  type SettledLabel,
  type VenueFlag,
  type VenueRecord,
} from '../lib/asset-class-detection.js';
import type { FieldVenue } from '../lib/market-sessions-constants.js';
import { isExcused, unreachedContracts, type UnreachedContract } from '../lib/scan-name-reach.js';
import { runAsBatch } from '../lib/upstream-weight-budget.js';
import { runScript } from '../lib/script-lifecycle.js';
import { listingCensus, type ListingCensus } from '../lib/venue-listing.js';
import type { ExchangeId } from '../types.js';

export const VERDICT_TOKEN = 'ASSET_CLASS_TOTALITY_VERDICT';
export type TotalityVerdict = 'PASS' | 'FAIL' | 'INDETERMINATE';
const EXIT: Record<TotalityVerdict, number> = { PASS: 0, FAIL: 1, INDETERMINATE: 3 };

export const DEFAULT_CENSUS_PATH = path.resolve(__dirname, '..', '..', 'tests', 'fixtures', 'asset-class-census.json');
const PERFORMANCE_PUBLIC_URL = 'https://algovault.com/api/performance-public';

/** `coins`: the names its calls were recorded under, where that is not only the row's own. A class goes by those. */
export interface TierView { tier?: number; count?: number; coins?: string[] }
/** The slice of `/api/performance-public` the tier check reads. */
export interface PerformancePublicTiers {
  byAsset?: Record<string, TierView>;
  byExchange?: Record<string, { byAsset?: Record<string, TierView> }>;
}
export interface TotalityResult { verdict: TotalityVerdict; lines: string[] }

/** What a check reads besides the class lists. */
export interface ListingRead {
  /** Exchange (or PUBLIC_TOTALS) and why it could not be read. */
  unread: ReadonlyArray<readonly [string, string]>;
  refused: ListingCensus['refusedWhileTrading'];
  unreached: readonly UnreachedContract[];
  /** null when HL's listing could not be read. */
  hl: Pick<HlMarketListing, 'unnamed' | 'markets'> | null;
}

// ── Findings ──

const FINDINGS_PER_EXCHANGE = 20;
/** The pager takes 128 characters; the canary may add `@7d`. */
const KEY_LENGTH = 125;

/** `<kind>:<part>:…`, every character the pager would not take written as its UTF-8 bytes (`+20`). */
export function findingKey(kind: string, ...parts: string[]): string {
  const key = [kind, ...parts].join(':').replace(/[^A-Za-z0-9._:|/-]/gu, (c) =>
    [...Buffer.from(c)].map((byte) => `+${byte.toString(16).toUpperCase().padStart(2, '0')}`).join(''));
  if (key.length <= KEY_LENGTH) return key;
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 8);
  return `${key.slice(0, KEY_LENGTH - hash.length - 1)}.${hash}`;
}

interface Finding {
  kind: 'refused' | 'unreached' | 'stock-name' | 'no-name' | 'label' | 'lost' | 'collision' | 'tier';
  /** The exchange it is on; `ALL` for one that holds on every exchange. */
  on: string;
  /** Its key after the kind. */
  key: string[];
  /** The figures behind it: `n=3 by=vote`. */
  facts: string;
  sees: string;
  decide: string;
}

const quoted = (text: string): string => `"${text.replace(/"/g, "'").replace(/[\u0000-\u001f\u007f]+/g, ' ')}"`;
const named = (xs: readonly string[], n = 6): string => xs.slice(0, n).join(', ') + (xs.length > n ? ` and ${xs.length - n} more` : '');
const plural = (xs: readonly unknown[], one: string, more: string): string => (xs.length === 1 ? one : more);

/** One line per finding; more than 20 of a kind on one exchange have one cause, so they are one finding. */
function findingLines(findings: readonly Finding[]): string[] {
  const groups = new Map<string, Finding[]>();
  for (const f of findings) groups.set(`${f.kind} ${f.on}`, [...(groups.get(`${f.kind} ${f.on}`) ?? []), f]);
  const line = (f: Finding, key: string) => `FAIL ${f.kind} key=${key} ${f.facts} sees=${quoted(f.sees)} decide=${quoted(f.decide)}`;
  return [...groups.values()].flatMap((group) => {
    const [first] = group;
    if (group.length <= FINDINGS_PER_EXCHANGE) return group.map((f) => line(f, findingKey(f.kind, ...f.key)));
    return [line({ ...first, facts: `n=${group.length}`, sees: `${group.length} like this one: ${first.sees}` }, findingKey(first.kind, first.on))];
  });
}

const sideOf = (cls: AssetClassAnswer): VenueFlag | null => (cls === null || cls === 'UNKNOWN' ? null : cls === 'CRYPTO' ? 'CRYPTO' : 'TRADFI');
const SIDE: Record<VenueFlag, string> = { CRYPTO: 'crypto', TRADFI: 'TradFi' };
const OTHER: Record<VenueFlag, VenueFlag> = { CRYPTO: 'TRADFI', TRADFI: 'CRYPTO' };

/** The gate, the names and HL's markets without one. */
function listingFindings({ refused, unreached, hl }: ListingRead): Finding[] {
  const out: Finding[] = [];
  for (const exchange of new Set(refused.map((r) => r.exchange))) {
    const here = refused.filter((r) => r.exchange === exchange);
    const coins = named(here.map((r) => r.coin));
    out.push({
      kind: 'refused', on: exchange, key: [exchange], facts: `n=${here.length} contracts=${here.slice(0, 6).map((r) => r.contract).join(',')}`,
      sees: `calls for ${coins} on ${exchange} are refused as not listed, though ${exchange} trades ${plural(here, 'it', 'them')}`,
      decide: `is our listing gate wrong about ${coins}, or the list it reads from ${exchange}?`,
    });
  }
  for (const u of unreached) {
    out.push({
      kind: 'unreached', on: u.exchange, key: [u.exchange, u.contract], facts: `name=${JSON.stringify(u.name)}`,
      sees: u.answers === null
        ? `${u.name} on ${u.exchange} finds no market, though ${u.contract} trades`
        : `${u.name} on ${u.exchange} is answered from ${u.answers}, not from ${u.contract}`,
      decide: `which name ${u.contract} should answer to on ${u.exchange}`,
    });
  }
  for (const u of hl?.unnamed ?? []) {
    if (u.delisted || u.reason === 'age_unread') continue;
    const facts = `name=${JSON.stringify(u.name)} why=${u.reason}`;
    const holder = hl?.markets.get(u.name)?.market;
    out.push(u.reason === 'younger_standard' ? {
      kind: 'stock-name', on: 'HL', key: ['HL', u.market], facts,
      sees: `${u.name} on HL answers for ${holder ?? 'a stock'}, which had the name first; the newer coin ${u.market} can't be asked for`,
      decide: `under which name HL's coin ${u.market} is served; the stock keeps ${u.name}`,
    } : {
      kind: 'no-name', on: 'HL', key: ['HL', u.market], facts,
      sees: `${u.market} trades on HL, but no name leads to it${holder ? `: ${u.name} answers for ${holder}` : ''}`,
      decide: `under which name ${u.market} is served`,
    });
  }
  return out;
}

/** How the other exchanges list a coin under labels that a row or a word settled: by its exact name, else by the first
 *  of its other forms that one lists as TradFi. The rule the engine votes by, for a single coin. */
function othersOn(snap: AssetClassSnapshot, votes: ReadonlySet<string>, venue: FieldVenue, bare: string): Record<VenueFlag, number> {
  const count = (name: string): Record<VenueFlag, number> => {
    const n = { CRYPTO: 0, TRADFI: 0 };
    for (const [other, records] of snap.byBare) {
      const r = other === venue ? undefined : records.get(name);
      if (r?.flag && votes.has(`${other} ${r.tag}`)) n[r.flag]++;
    }
    return n;
  };
  const exact = count(bare);
  if (exact.CRYPTO + exact.TRADFI > 0) return exact;
  for (const form of refineForms(bare)) {
    const { TRADFI } = count(form);
    if (TRADFI > 0) return { CRYPTO: 0, TRADFI };
  }
  return exact;
}

/**
 * What is wrong with the labels, and which ones only a missing class list could settle. With lists missing a finding must
 * hold even if they spoke for the label: on each of its coins that nobody at hand lists, or once each on a single coin.
 */
function labelFindings(snap: AssetClassSnapshot): { findings: Finding[]; open: SettledLabel[] } {
  const { labels, failed: missing } = snap.ledger;
  const votes = new Set(labels.filter((l) => l.by === 'row' || l.by === 'word').map((l) => `${l.venue} ${l.label}`));
  const findings: Finding[] = [];
  const open: SettledLabel[] = [];
  for (const l of labels) {
    const n = l.natives.length;
    const records = l.natives.map((native) => snap.byNative.get(l.venue)!.get(native)!);
    const is = `${l.venue}'s label ${l.label === '' ? '(empty)' : l.label}`;
    const add = (sees: string, decide: string) => findings.push({
      kind: 'label', on: l.venue, key: [l.venue, l.label], sees, decide,
      facts: `tag=${JSON.stringify(l.label)} class=${l.cls ?? 'none'} by=${l.by} n=${n} found=${l.found} for=${l.for} against=${l.against}`,
    });

    if (l.cls === null) {
      if (missing.length > 0 && !(oneSided(l.against, l.found) && 2 * l.against > n)) { open.push(l); continue; }
      const unknown = records.filter((r) => r.cls === 'UNKNOWN').map((r) => r.bare);
      const rest = n - unknown.length;
      add(unknown.length === 0
        ? `each coin on ${l.venue} with this label reads what most other exchanges list it as; one that only ${l.venue} lists would have no type`
        : `${named(unknown)} on ${l.venue} ${plural(unknown, 'has', 'have')} no known type, so a call carries no session note`
          + (rest > 0 ? `; the other ${rest} with this label read what most other exchanges list them as` : ''),
      `what ${is} means: crypto, or which kind of stock, commodity or currency`);
      continue;
    }

    const side = sideOf(l.cls)!;
    const answered = `answered as ${SIDE[side]}${side === 'TRADFI' ? ` (${l.cls})` : ''}`;
    const others = records.map((r) => ({ r, by: othersOn(snap, votes, l.venue, r.bare) }));
    if (l.by === 'row') {
      if (!oneSided(l.against, l.found)) continue;
      if (missing.length > 0 && !oneSided(l.against, n)) { open.push(l); continue; }
      const coins = others.filter(({ by }) => (side === 'CRYPTO' ? by.TRADFI > 0 && by.TRADFI >= by.CRYPTO : by.CRYPTO > by.TRADFI)).map(({ r }) => r.bare);
      add(`${named(coins)} on ${l.venue} ${plural(coins, 'is', 'are')} ${answered}; other exchanges list ${l.against} of ${l.found} as ${SIDE[OTHER[side]]}`,
        `what ${is} means now`);
      continue;
    }
    // Settled by a word, a vote or an earlier one: right for most of its coins, so each is held against the others.
    const against = others.filter(({ r, by }) => oneSided(by[OTHER[side]], by.CRYPTO + by.TRADFI) && sideOf(assetClassIn(snap, r.bare, l.venue)) === side);
    if (against.length === 0) continue;
    const sure = against.filter(({ by }) => oneSided(by[OTHER[side]], by.CRYPTO + by.TRADFI + missing.length));
    if (sure.length === 0) { open.push(l); continue; }
    const coins = named(sure.map(({ r }) => r.bare));
    const [{ by }] = sure;
    add(`${coins} on ${l.venue} ${plural(sure, 'is', 'are')} ${answered}; ${sure.length === 1
      ? `${by[OTHER[side]]} of ${by.CRYPTO + by.TRADFI} other exchanges list it` : 'the other exchanges list them'} as ${SIDE[OTHER[side]]}`,
    `what ${coins} on ${l.venue} ${plural(sure, 'is', 'are')}, and whether ${is} holds for ${plural(sure, 'it', 'them')}`);
  }
  return { findings, open };
}

function classFindings({ ledger: { lost, collisions }, byNative }: AssetClassSnapshot): Finding[] {
  const bareOf = (x: (typeof lost)[number]) => byNative.get(x.venue as FieldVenue)?.get(x.native)?.bare ?? x.native;
  const out: Finding[] = lost.map((x) => ({
    kind: 'lost', on: x.venue, key: [x.venue, x.native], facts: `expected=${x.expected} got=${x.got ?? 'none'}`,
    sees: `${bareOf(x)} on ${x.venue} is answered as ${x.got ?? 'nothing we know'}, though ${x.native} is ${x.expected}`,
    decide: `which name ${x.native} should answer to on ${x.venue}`,
  }));
  const shared = new Map<string, { venue: string; bare: string; natives: Set<string> }>();
  for (const { venue, bare, natives } of collisions) {
    const s = shared.get(`${venue} ${bare}`) ?? { venue, bare, natives: new Set<string>() };
    for (const native of natives) s.natives.add(native);
    shared.set(`${venue} ${bare}`, s);
  }
  for (const { venue, bare, natives } of shared.values()) {
    out.push({
      kind: 'collision', on: venue, key: [venue, bare], facts: `contracts=${[...natives].join(',')}`,
      sees: `${bare} on ${venue} could mean ${[...natives].join(' or ')}`,
      decide: `which of them keeps the name ${bare} on ${venue}`,
    });
  }
  return out;
}

/** The public totals' tiers against the class: a stock counted as a coin, and a coin counted as a stock everywhere. */
function tierFindings(snap: AssetClassSnapshot, perf: PerformancePublicTiers): Finding[] {
  const out: Finding[] = [];
  const byExchange = perf.byExchange ?? {};
  /** While a class list is missing, only what the exchange itself lists: another one's word may be on the missing list. */
  const classOf = (coin: string, on: string): AssetClassAnswer => {
    const cls = assetClassIn(snap, coin, on as ExchangeId);
    if (snap.ledger.failed.length === 0) return cls;
    const native = venueNativeName(on as ExchangeId, coin);
    const own = snap.own.get(on as FieldVenue);
    const record = native === null ? own?.byBare.get(coin) : own?.byNative.get(native);
    return record?.flag ? cls : null;
  };
  for (const [on, { byAsset }] of Object.entries(byExchange)) {
    for (const [asset, { tier, count, coins = [asset] }] of Object.entries(byAsset ?? {})) {
      if (tier !== 2 && tier !== 4) continue;
      for (const coin of coins) {
        const cls = classOf(coin, on);
        if (sideOf(cls) !== 'TRADFI') continue;
        out.push({
          kind: 'tier', on, key: [on, coin], facts: `tier=${tier} class=${cls} calls=${count ?? 0}`,
          sees: `${coin} on ${on} counts as a coin (tier ${tier}) in the public totals, though our calls there answer ${cls}`,
          decide: `is ${coin} on ${on} ${cls}, or a coin of that name?`,
        });
      }
    }
  }
  for (const [coin, { tier, count }] of Object.entries(perf.byAsset ?? {})) {
    if (tier !== 3) continue;
    const on = Object.keys(byExchange).filter((exchange) => byExchange[exchange].byAsset?.[coin]);
    const isCoin = (exchange: string) => (byExchange[exchange].byAsset![coin].coins ?? [coin]).every((c) => classOf(c, exchange) === 'CRYPTO');
    if (on.length === 0 || !on.every(isCoin)) continue;
    out.push({
      kind: 'tier', on: 'ALL', key: [coin, 'crypto'], facts: `tier=3 class=CRYPTO calls=${count ?? 0}`,
      sees: `${coin} counts as TradFi (tier 3) in the public totals, though our calls on ${named(on)} answer crypto`,
      decide: `is ${coin} a coin, or the stock of that name?`,
    });
  }
  return out;
}

/**
 * Pure: what one day's lists say. `perf`: the public totals' tiers, `null` when they could not be read, `'skip'` for the
 * census, which also has no `read`.
 */
export function evaluateTotality(snap: AssetClassSnapshot, perf: PerformancePublicTiers | null | 'skip', read?: ListingRead): TotalityResult {
  const L = snap.ledger;
  const lines: string[] = [];
  for (const [v, x] of Object.entries(L.venues)) {
    lines.push(`venue=${v} tradfi=${x.tradfi} crypto=${x.crypto} lost=${x.lost} collisions=${x.collisions} shadowed=${x.shadowed} denied=${x.denied}`);
  }
  lines.push(`conflicts=${L.conflicts.length} (informational: the own record / first venue is kept)`);

  const unread = new Map<string, Set<string>>();
  const miss = (what: string, why: string) => unread.set(what, (unread.get(what) ?? new Set()).add(why));
  for (const [what, why] of read?.unread ?? []) miss(what, why);
  for (const venue of L.failed) miss(venue, 'its class list failed or is empty');
  const ageless = (read?.hl?.unnamed ?? []).filter((u) => !u.delisted && u.reason === 'age_unread').map((u) => u.market);
  if (ageless.length > 0) miss('HL', `the age of ${named(ageless)} is unread`);
  const tiers = perf === 'skip' || perf === null || !Object.keys(perf.byAsset ?? {}).length || !Object.keys(perf.byExchange ?? {}).length ? null : perf;
  if (perf !== 'skip' && !tiers) miss('PUBLIC_TOTALS', perf === null ? 'could not be read' : 'they hold no totals per exchange');
  if (Object.keys(L.venues).length === 0) {
    unread.clear();
    miss('ALL', "no exchange's class list was read");
  }

  const reach = (read?.unreached ?? []).filter((u) => !isExcused(u, snap.probedAt));
  if (read) {
    const unnamed = (read.hl?.unnamed ?? []).filter((u) => !u.delisted).length;
    lines.push(`listing refused=${read.refused.length} unreached=${reach.length} excused=${read.unreached.length - reach.length} unnamed=${unnamed}`);
  }
  const { findings, open } = labelFindings(snap);
  for (const l of L.labels) {
    if (l.by === 'row' || l.by === 'none') continue;
    lines.push(`label venue=${l.venue} tag=${JSON.stringify(l.label)} class=${l.cls} level=${l.level} by=${l.by} n=${l.natives.length} found=${l.found} for=${l.for} against=${l.against}`);
  }
  const waiting = open.map((l) => findingKey('label', l.venue, l.label));
  open.forEach((l, i) => lines.push(`OPEN label key=${waiting[i]} venue=${l.venue} tag=${JSON.stringify(l.label)} by=${l.by} n=${l.natives.length} waits_for=${L.failed.join(',')}`));
  for (const [what, why] of unread) lines.push(`UNREAD ${what} reason=${quoted([...why].join('; '))}`);

  const fails = findingLines([
    ...(read ? listingFindings({ ...read, unreached: reach }) : []), ...findings, ...classFindings(snap), ...(tiers ? tierFindings(snap, tiers) : []),
  ]);
  const verdict: TotalityVerdict = fails.length > 0 ? 'FAIL' : unread.size > 0 ? 'INDETERMINATE' : 'PASS';
  if (verdict === 'INDETERMINATE') lines.push(`INDETERMINATE unread=${[...unread.keys()].join(',')} open_labels=${waiting.join(',') || 'none'}`);
  lines.push(...fails, `${VERDICT_TOKEN}=${verdict}`);
  return { verdict, lines };
}

/** Census fixture body: one `[native, tag]` per line, natives sorted, so a refresh diffs cleanly. */
export function renderCensus(records: Partial<Record<FieldVenue, readonly VenueRecord[]>>, skipped: readonly string[], generatedAt: string): string {
  const venues = FIELD_VENUES.filter((v) => records[v]).map((v) => {
    const rows = [...records[v]!].sort((a, b) => (a.native < b.native ? -1 : a.native > b.native ? 1 : 0));
    return `    ${JSON.stringify(v)}: [\n${rows.map((r) => `      ${JSON.stringify([r.native, r.tag])}`).join(',\n')}\n    ]`;
  });
  return `{\n  "generated_at": ${JSON.stringify(generatedAt)},\n  "generator": "node dist/scripts/asset-class-totality.js --census",\n` +
    `  "skipped_retired": ${JSON.stringify(skipped)},\n  "venues": {\n${venues.join(',\n')}\n  }\n}\n`;
}

async function collectActive(): Promise<{ records: Partial<Record<FieldVenue, VenueRecord[]>>; failed: FieldVenue[]; skipped: FieldVenue[]; active: ExchangeId[] }> {
  // Dynamic: venue-store pulls the DB layer, which the pure evaluator above must not.
  const { getActivePromotedVenueIds } = await import('../lib/venue-store.js');
  const active: ExchangeId[] = await getActivePromotedVenueIds();
  const skipped = FIELD_VENUES.filter((v) => !active.includes(v));
  const { records, failed } = await collectVenueRecords(new Set(skipped));
  return { records, failed, skipped, active };
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Asks the gate and the scan's names about every exchange, each through the lists that serving reads. */
async function readListings(snap: AssetClassSnapshot, active: readonly ExchangeId[], hlFailed: string | null): Promise<ListingRead> {
  const unread: Array<[string, string]> = hlFailed === null ? [] : [['HL', hlFailed]];
  const unreached: UnreachedContract[] = [];
  await warmAssetClasses(); // the gate's own classes
  await Promise.all(active.map(async (exchange) => {
    if (exchange === 'HL' && hlFailed !== null) return;
    try {
      const names = await unreachedContracts(exchange);
      unreached.push(...names.unreached);
      if (names.trading === 0) unread.push([exchange, 'the scan hands out no contract that trades']);
    } catch (e) {
      unread.push([exchange, messageOf(e)]);
    }
  }));

  const census = listingCensus();
  for (const exchange of census.unread) {
    if (active.includes(exchange) && !unread.some(([what]) => what === exchange)) unread.push([exchange, 'its list is too old']);
  }
  for (const { exchange, trading } of census.read) {
    if (trading === 0) unread.push([exchange, 'no contract on its list trades']);
    // The gate lets everything through that it has no class for, so without the classes "0 refused" would say nothing.
    const stocks = [...(snap.byBare.get(exchange) ?? [])].filter(([, r]) => r.flag === 'TRADFI' && sideOf(assetClassIn(snap, r.bare, exchange)) === 'TRADFI');
    const classless = stocks.filter(([bare]) => getTradFiClass(bare, exchange) === null).length;
    if (classless > 0) unread.push([exchange, `the gate read no class for ${classless} of its TradFi coins`]);
  }
  const order = (exchange: string) => active.indexOf(exchange as ExchangeId);
  return {
    unread: unread.sort(([a], [b]) => order(a) - order(b)),
    refused: census.refusedWhileTrading,
    unreached: unreached.sort((a, b) => order(a.exchange) - order(b.exchange)),
    hl: hlFailed === null ? readHlMarketListing() : null,
  };
}

async function fetchPerformancePublic(): Promise<PerformancePublicTiers> {
  const res = await fetch(PERFORMANCE_PUBLIC_URL, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as PerformancePublicTiers;
}

/** Nothing was judged: the reason, and the verdict that says so. */
const nothingRead = (reason: string): TotalityResult =>
  ({ verdict: 'INDETERMINATE', lines: [`UNREAD ALL reason=${quoted(reason)}`, 'INDETERMINATE unread=ALL open_labels=none', `${VERDICT_TOKEN}=INDETERMINATE`] });

export async function runTotality(argv: readonly string[]): Promise<TotalityResult> {
  const mode = argv.includes('--census') ? 'census' : argv.includes('--check') ? 'check' : null;
  if (!mode) return nothingRead('usage: asset-class-totality --census [--out <path>] | --check');
  // HL's listing first: it names the markets that the class list and the gate both speak of.
  const hlFailed = mode === 'check' ? await listHlMarkets().then(() => null, messageOf) : null;
  const { records, failed, skipped, active } = await collectActive();
  const snap = buildAssetClassSnapshot(records, failed);
  const head = `mode=${mode} skipped_retired=${skipped.join(',') || 'none'}`;
  if (mode === 'census') {
    const r = evaluateTotality(snap, 'skip');
    if (failed.length === 0) {
      const outIdx = argv.indexOf('--out');
      const out = outIdx >= 0 && argv[outIdx + 1] ? path.resolve(argv[outIdx + 1]) : DEFAULT_CENSUS_PATH;
      const tmp = `${out}.tmp-${process.pid}`;
      writeFileSync(tmp, renderCensus(records, skipped, new Date().toISOString()));
      renameSync(tmp, out); // never truncate the tracked fixture in place
      return { verdict: r.verdict, lines: [head, `census written: ${out}`, ...r.lines] };
    }
    return { verdict: r.verdict, lines: [head, 'census NOT written (a venue fetch failed)', ...r.lines] };
  }
  const read = await readListings(snap, active, hlFailed);
  const totals = await fetchPerformancePublic().then(
    (perf) => ({ perf, unread: [] }),
    (e: unknown) => ({ perf: 'skip' as const, unread: [['PUBLIC_TOTALS', messageOf(e)] as const] }),
  );
  const r = evaluateTotality(snap, totals.perf, { ...read, unread: [...read.unread, ...totals.unread] });
  return { verdict: r.verdict, lines: [head, ...r.lines] };
}

if (require.main === module) {
  void runScript('asset-class-totality', async () => {
    let r: TotalityResult;
    try {
      r = await runAsBatch(() => runTotality(process.argv.slice(2)), 'asset-class-totality');
    } catch (e) {
      r = nothingRead(`unexpected error: ${messageOf(e)}`);
    }
    for (const line of r.lines) console.log(line);
    return EXIT[r.verdict];
  });
}
