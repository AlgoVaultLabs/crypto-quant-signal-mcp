// expectancy/spread/spread-table.ts — AOE-SPREAD-TABLE-W1 (ARC-AOE-AUTOTUNE T15): the promotion gate's spread table.
//
// spreadTableOf(samples, { fromMs, toMs }) → the round's SpreadTable (gate-round.ts, T7 ruling Q2) is PURE: no DB, no
// clock, no network, and the same samples in any order give byte-identical output. Its one input is the hourly
// top-of-book spread oi-snapshot-sampler already stores, permanently, for each venue's sampled perps:
// structural_snapshots.spread_bps = (ask − bid) ÷ mid × 10⁴ (oi-snapshots.ts `spreadBps`). Its only DB caller is
// spread-table-run.ts: one SELECT of venue, symbol, ts and spread_bps. No outcome column is read.
//
// THE METHOD (registered in the wave's spec, § Method, before any spread figure was read; frozen as SPREAD_REGISTERED and
// pinned by tests/unit/spread-table.test.ts — a change is a dated amendment, made before any round uses it):
//   M1  roundTripPct = mean(spread_bps) ÷ 100 over a (venue, coin)'s samples in the window. A round trip pays half the
//       spread in and half out: the full spread once. The mean sums each key's samples in ts order.
//   M2  the window is half-open, [fromMs, toMs), on whole hours; the CLI's is [to − 28 d, to), `to` on the hour and no
//       later than the round's time.
//   M3  a row needs ≥ max(24, ⌈0.5 × the window's hours⌉) samples. Short of that the key goes under `belowFloor` with its
//       count (0 when every hour it was read carried a NULL spread) and gets no row, so the gate reads INDETERMINATE
//       (spread) for it. No cost is assumed.
//   M4  a row that is not a sample is skipped and counted by reason: a venue or symbol that is not a non-empty string, a
//       ts that is not a whole hour in epoch ms, a spread_bps that is neither NULL nor a finite number. A NULL spread_bps
//       (a retro-basis row, an hour the venue exposed no quote) is not a sample; it is counted apart.
//   M5  a (venue, symbol, ts) read twice is a duplicate. oi_snapshots' key is that triple, so a duplicate means the read is
//       not the table it claims to be: the build is FAIL (spreadVerdictOf), never a mean over doubled hours.
//   M6  a key whose mean is below 0 (a crossed book is real microstructure, so single samples ≤ 0 are kept) cannot be a
//       cost: it is listed under `refused` and gets no row, so the gate reads INDETERMINATE (spread) for it.
// Keys are registry-live.ts `coinKey`'s, `${venue}|${coin}`, the coin being the stored symbol: the R0 probe found no
// naming gap between the sampler's symbols and the served coins (the sampler applies the served path's normalizer).
// Tokens (spreadVerdictOf): SPREAD_TABLE_VERDICT=OK (exit 0) | FAIL (1) | INDETERMINATE (3).
import { DAY_MS } from '../bench/bench-spec.js';
import type { SpreadRow, SpreadTable } from '../gate/gate-round.js';

export const TOKEN = 'SPREAD_TABLE_VERDICT';

/** The registered method. Frozen; tests/unit/spread-table.test.ts pins every field. */
export interface SpreadRules {
  instrument: string;
  /** The CLI's window length: [to − windowMs, to). */
  windowMs: number;
  /** The sampler's hour bucket (oi-snapshots.ts OI_BUCKET_MS; the test pins the equality). */
  hourMs: number;
  /** The floor's absolute term. */
  minSamples: number;
  /** The floor's share-of-the-window's-hours term. */
  minShare: number;
  /** spread_bps → round-trip %. */
  bpsPerPct: number;
}
export const SPREAD_REGISTERED: Readonly<SpreadRules> = Object.freeze({
  instrument: 'structural_snapshots.spread_bps · oi-snapshot-sampler hourly best bid/ask · mean of hourly samples · round trip = bps ÷ 100',
  windowMs: 28 * DAY_MS,
  hourMs: 3_600_000,
  minSamples: 24,
  minShare: 0.5,
  bpsPerPct: 100,
});

/** One row of the read, as the DB hands it over (ts may arrive as an int8 string). */
export interface SpreadSample { venue: unknown; symbol: unknown; ts: unknown; spreadBps: unknown }
export interface SpreadWindow { fromMs: number; toMs: number }
export interface BelowFloor { venue: string; coin: string; samples: number }
export interface Refused { venue: string; coin: string; samples: number; why: string }
export const BAD_REASONS = Object.freeze(['venue', 'symbol', 'ts', 'spread'] as const);
export type BadReason = (typeof BAD_REASONS)[number];
export interface SpreadCounts {
  /** Rows handed in. */
  read: number;
  /** Rows that became samples (in the window, a finite spread_bps). */
  samples: number;
  /** In-window rows with a NULL spread_bps. */
  nulls: number;
  /** Well-formed rows outside [fromMs, toMs). */
  outside: number;
  /** Rows skipped as not samples, by reason. */
  bad: Record<BadReason, number>;
}
export interface SpreadBuild {
  table: SpreadTable;
  floor: number;
  belowFloor: BelowFloor[];
  refused: Refused[];
  counts: SpreadCounts;
  /** Each (venue, symbol, ts) read more than once, as `venue|symbol|ts`, sorted. Non-empty → FAIL. */
  duplicates: string[];
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const named = (x: unknown): x is string => typeof x === 'string' && x !== '';
const INT_RE = /^\d+$/;
const DEC_RE = /^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

/** A whole, non-negative epoch-ms from a number or an int8 string; null otherwise. */
function msOf(x: unknown): number | null {
  const n = typeof x === 'number' ? x : typeof x === 'string' && INT_RE.test(x) ? Number(x) : NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}
/** A spread_bps: null (NULL), a finite number, or undefined (not a number at all). Strings must be strict decimals. */
function bpsOf(x: unknown): number | null | undefined {
  if (x === null || x === undefined) return null;
  const n = typeof x === 'number' ? x : typeof x === 'string' && DEC_RE.test(x) ? Number(x) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

/** Why a window cannot be read, or null: whole hours in epoch ms, fromMs < toMs. */
export function windowRefusal(w: SpreadWindow, rules: SpreadRules = SPREAD_REGISTERED): string | null {
  if (w === null || typeof w !== 'object') return 'the window is not an object';
  const { fromMs, toMs } = w;
  if (!Number.isSafeInteger(fromMs) || !Number.isSafeInteger(toMs) || fromMs < 0) return `the window [${String(fromMs)}, ${String(toMs)}) is not epoch ms`;
  if (fromMs % rules.hourMs !== 0 || toMs % rules.hourMs !== 0) return `the window [${fromMs}, ${toMs}) is not on whole hours`;
  if (!(fromMs < toMs)) return `the window [${fromMs}, ${toMs}) is empty (fromMs ≥ toMs)`;
  return null;
}

/** M3: the samples a row needs over `w`. */
export function floorOf(w: SpreadWindow, rules: SpreadRules = SPREAD_REGISTERED): number {
  const hours = (w.toMs - w.fromMs) / rules.hourMs;
  return Math.max(rules.minSamples, Math.ceil(rules.minShare * hours));
}

/**
 * M1–M6: the table over `samples` in `w`. Throws a RangeError on a window `windowRefusal` refuses (the CLI refuses it
 * first, as bad arguments). `rules` is a seam for the self-test's mutants only; the CLI never reaches it.
 */
export function spreadTableOf(samples: readonly SpreadSample[], w: SpreadWindow, rules: SpreadRules = SPREAD_REGISTERED): SpreadBuild {
  const why = windowRefusal(w, rules);
  if (why !== null) throw new RangeError(why);
  const counts: SpreadCounts = { read: samples.length, samples: 0, nulls: 0, outside: 0, bad: { venue: 0, symbol: 0, ts: 0, spread: 0 } };
  const seen = new Set<string>(), dup = new Set<string>();
  /** key → [ts, bps] of its samples; a key read only with NULL spreads has an empty list. */
  const byKey = new Map<string, { venue: string; coin: string; pts: Array<[number, number]> }>();
  for (const s of samples) {
    if (!named(s?.venue)) { counts.bad.venue++; continue; }
    if (!named(s.symbol)) { counts.bad.symbol++; continue; }
    const ts = msOf(s.ts);
    if (ts === null || ts % rules.hourMs !== 0) { counts.bad.ts++; continue; }
    if (!(ts >= w.fromMs && ts < w.toMs)) { counts.outside++; continue; }
    const triple = `${s.venue}|${s.symbol}|${ts}`;
    if (seen.has(triple)) { dup.add(triple); continue; }
    seen.add(triple);
    const bps = bpsOf(s.spreadBps);
    if (bps === undefined) { counts.bad.spread++; continue; }
    const k = `${s.venue}|${s.symbol}`;
    let e = byKey.get(k);
    if (!e) { e = { venue: s.venue, coin: s.symbol, pts: [] }; byKey.set(k, e); }
    if (bps === null) { counts.nulls++; continue; }
    e.pts.push([ts, bps]);
    counts.samples++;
  }
  const floor = floorOf(w, rules);
  const rows: SpreadRow[] = [], belowFloor: BelowFloor[] = [], refused: Refused[] = [];
  for (const k of [...byKey.keys()].sort(cmp)) {
    const { venue, coin, pts } = byKey.get(k)!;
    if (pts.length < floor) { belowFloor.push({ venue, coin, samples: pts.length }); continue; }
    pts.sort((a, b) => a[0] - b[0]);
    let sum = 0;
    for (const [, bps] of pts) sum += bps;
    const mean = sum / pts.length;
    if (!(Number.isFinite(mean) && mean >= 0)) { refused.push({ venue, coin, samples: pts.length, why: `mean spread_bps ${mean} is not a cost ≥ 0` }); continue; }
    rows.push({ venue, coin, roundTripPct: mean / rules.bpsPerPct });
  }
  return {
    table: { instrument: rules.instrument, window: { fromMs: w.fromMs, toMs: w.toMs }, rows },
    floor, belowFloor, refused, counts, duplicates: [...dup].sort(cmp),
  };
}

export type SpreadVerdict = 'OK' | 'FAIL' | 'INDETERMINATE';
export interface SpreadToken { verdict: SpreadVerdict; code: number; line: string; cases: string[] }
const CODE: Record<SpreadVerdict, number> = { OK: 0, FAIL: 1, INDETERMINATE: 3 };
const iso = (ms: number): string => new Date(ms).toISOString();

/**
 * The token for a build and the `--coins` keys (`venue|coin`) the caller needs. FAIL: a duplicate. INDETERMINATE, each
 * case named: an empty window, no row at all, a key under the floor, refused, or absent. OK: at least one row,
 * including every key asked for.
 */
export function spreadVerdictOf(b: SpreadBuild, coins: readonly string[] = []): SpreadToken {
  const tok = (verdict: SpreadVerdict, detail: string, cases: string[] = []): SpreadToken =>
    ({ verdict, code: CODE[verdict], line: `${TOKEN}=${verdict} — ${detail}`, cases });
  const win = `[${iso(b.table.window.fromMs)}, ${iso(b.table.window.toMs)})`;
  if (b.duplicates.length > 0) {
    return tok('FAIL', `${b.duplicates.length} (venue, symbol, ts) read more than once (first: ${b.duplicates[0]}): the read is not oi_snapshots' keyed table; nothing written`);
  }
  const cases: string[] = [];
  if (b.counts.samples === 0) cases.push(`the window ${win} is empty: no non-NULL spread_bps sample`);
  else if (b.table.rows.length === 0) cases.push(`no (venue, coin) reaches the floor of ${b.floor} samples in ${win}`);
  const rowKeys = new Set(b.table.rows.map((r) => `${r.venue}|${r.coin}`));
  const below = new Map<string, number>(b.belowFloor.map((r) => [`${r.venue}|${r.coin}`, r.samples]));
  const refused = new Map<string, string>(b.refused.map((r) => [`${r.venue}|${r.coin}`, r.why]));
  const under: string[] = [], refusedKeys: string[] = [], absent: string[] = [];
  for (const k of [...new Set(coins)].sort(cmp)) {
    if (rowKeys.has(k)) continue;
    if (below.has(k)) under.push(`${k} (${below.get(k)})`);
    else if (refused.has(k)) refusedKeys.push(`${k} (${refused.get(k)})`);
    else absent.push(k);
  }
  if (under.length > 0) cases.push(`${under.length} under the floor of ${b.floor} samples: ${under.join(', ')}`);
  if (refusedKeys.length > 0) cases.push(`${refusedKeys.length} refused: ${refusedKeys.join(', ')}`);
  if (absent.length > 0) cases.push(`${absent.length} absent (no row read in the window): ${absent.join(', ')}`);
  if (cases.length > 0) return tok('INDETERMINATE', `${cases.join('; ')}; nothing written`, cases);
  const venues = new Set(b.table.rows.map((r) => r.venue)).size;
  return tok('OK', `${b.table.rows.length} rows over ${venues} venues, ${coins.length === 0 ? 'no --coins asked' : `every one of ${new Set(coins).size} --coins keys has a row`}; ${b.belowFloor.length} under the floor of ${b.floor}, ${b.refused.length} refused; window ${win}`);
}

// ── the self-test ──────────────────────────────────────────────────────────────────────────────────────────────────
// Every number here is MADE UP (fixture spreads of whole bps on a fixture window); none comes from any read.
const FX_TO = Date.UTC(2027, 0, 1);
/** `n` hourly samples of `bps`, the newest at the window's last hour. */
const fxHours = (venue: string, symbol: string, n: number, bps: number | null, toMs: number, hourMs: number): SpreadSample[] =>
  Array.from({ length: n }, (_, i) => ({ venue, symbol, ts: toMs - (i + 1) * hourMs, spreadBps: bps }));

/**
 * Two ways: builds on fixture samples that must give a row, must stay under the floor, must skip, and must FAIL; and the
 * token's truth table. Each way has a seam a mutant breaks (tests/unit/spread-table.test.ts proves both can fail).
 */
export function spreadSelfTest(seams: { rules?: SpreadRules; verdictOf?: typeof spreadVerdictOf } = {}): { ok: boolean; lines: string[] } {
  const R = SPREAD_REGISTERED, rules = seams.rules ?? R, verdictOf = seams.verdictOf ?? spreadVerdictOf;
  const lines: string[] = [];
  const check = (name: string, ok: boolean): void => { lines.push(`${ok ? 'ok' : 'FAIL'} ${name}`); };
  const w = { fromMs: FX_TO - R.windowMs, toMs: FX_TO }, floor = floorOf(w, R), H = R.hourMs;
  const build = (s: SpreadSample[]): SpreadBuild => spreadTableOf(s, w, rules);
  const row = (b: SpreadBuild, k: string): SpreadRow | undefined => b.table.rows.find((r) => `${r.venue}|${r.coin}` === k);

  const full = build([...fxHours('VX', 'AAA', 672, 4, FX_TO, H), ...fxHours('VX', 'BBB', floor, 6, FX_TO, H)]);
  check('a key sampled every hour gets a row of mean bps ÷ 100, and the token is OK for it', row(full, 'VX|AAA')?.roundTripPct === 0.04 && verdictOf(full, ['VX|AAA']).code === 0);
  check('a key at exactly the floor gets a row', row(full, 'VX|BBB')?.roundTripPct === 0.06);
  const short = build([...fxHours('VX', 'AAA', 672, 4, FX_TO, H), ...fxHours('VX', 'CCC', floor - 1, 6, FX_TO, H)]);
  check(`a key one sample under the floor (${floor - 1} < ${floor}) gets no row and is listed with its count`, row(short, 'VX|CCC') === undefined && short.belowFloor.some((b) => b.coin === 'CCC' && b.samples === floor - 1));
  check('a --coins key under the floor is INDETERMINATE, exit 3', verdictOf(short, ['VX|CCC']).code === 3);
  check('a --coins key never read is INDETERMINATE, exit 3', verdictOf(full, ['VX|ZZZ']).code === 3);
  const mixed = build([...fxHours('VX', 'AAA', 672, 4, FX_TO, H), { venue: 'VX', symbol: 'AAA', ts: FX_TO, spreadBps: 400 },
    { venue: 'VX', symbol: 'AAA', ts: FX_TO - 1, spreadBps: 400 }, { venue: '', symbol: 'AAA', ts: FX_TO - H, spreadBps: 400 },
    { venue: 'VX', symbol: 'DDD', ts: FX_TO - H, spreadBps: 'x' }, ...fxHours('VX', 'EEE', 3, null, FX_TO, H)]);
  check('rows at toMs, off the hour, unnamed or not a number are skipped and counted; a NULL spread is no sample', row(mixed, 'VX|AAA')?.roundTripPct === 0.04
    && mixed.counts.outside === 1 && mixed.counts.bad.ts === 1 && mixed.counts.bad.venue === 1 && mixed.counts.bad.spread === 1 && mixed.counts.nulls === 3
    && mixed.belowFloor.some((b) => b.coin === 'EEE' && b.samples === 0));
  const dup = build([...fxHours('VX', 'AAA', 672, 4, FX_TO, H), { venue: 'VX', symbol: 'AAA', ts: FX_TO - H, spreadBps: 4 }]);
  check('a (venue, symbol, ts) read twice is FAIL, exit 1', dup.duplicates.length === 1 && verdictOf(dup, []).code === 1);
  check('an empty window is INDETERMINATE, exit 3', verdictOf(build([]), []).code === 3);
  check('a window with samples but no row is INDETERMINATE, exit 3', verdictOf(build(fxHours('VX', 'CCC', 1, 4, FX_TO, H)), []).code === 3);
  check('the token is the last word: OK names its rows', verdictOf(full, []).line.startsWith(`${TOKEN}=OK — 2 rows`));
  return { ok: lines.every((l) => l.startsWith('ok')), lines };
}
