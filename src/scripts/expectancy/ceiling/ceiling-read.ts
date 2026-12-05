// expectancy/ceiling/ceiling-read.ts — AOE-EXPECTANCY-CEILING-W1: the readings, the selection, the verdict (pure).
//
// PURE: no I/O. One cell's trades (T4's records, built by bench-read.ts `tradesOf`, the one constructor) arrive with the
// ceiling's per-call vector beside each call record. Every reading is T1's `versusBaseline` on a subset of the cell and
// the subset's own random arm: per stratum, the first m · n_sub(s) accepted draws of the stratum's registered stream
// (T4 §4.3). bench-random.ts `drawRandom` draws each stratum's entries one by one from its own stream, so a stratum's
// first m · n_sub(s) draws are exactly what drawing for n_sub(s) calls would have drawn: the subset's arm is a prefix
// of the cell's, and the module's per-stratum match holds by construction.
import { versusBaseline, type Trade, type TradeSide, type Versus, type VersusOpts } from '../expectancy.js';
import type { Bracket } from '../brackets.js';
import { REC, tradesOf } from '../bench/bench-read.js';
import { DAY_MS } from '../bench/bench-spec.js';
import { ALPHA } from '../../regime-diag/diag-spec.js';
import {
  COMPONENTS, FAMILY, INPUTS, N_SLOTS, REGIME_SLOT, VEC, VEC_COMP, conditionName, slotOf, vecBase,
  type ComponentId, type Condition, type FamilyKey, type Key,
} from './ceiling-spec.js';

// ── a reading (design item 6) ──────────────────────────────────────────────────────────────────────────────────────
export type State = 'wins' | 'fails' | 'too_little';
export interface Reading {
  state: State;
  /** Why: the claim met, the powered negative, or what kept it from a reading. */
  reason: string;
  /** T1's verdict on the subset: PASS, FAIL, or INDETERMINATE (below a floor, or unreadable). */
  verdict: Versus['verdict'];
  e: number | null; lbE: number | null; ubE: number | null;
  deltaE: number | null; lbDeltaE: number | null; ubDeltaE: number | null;
  n: number; nEff: number | null; days: number;
}
const num = (x: number): number | null => (Number.isFinite(x) ? x : null);
/**
 * wins = LB(E) > 0 and LB(ΔE) > 0 at both floors (T1's PASS). fails = a powered negative: read at both floors, and the
 * one-sided (1 − α) upper bound of E, or of ΔE, below 0. Anything else — below a floor, unreadable, or an interval that
 * straddles 0 — is too little data, with its reason.
 */
export function readingOf(v: Versus): Reading {
  const base = {
    verdict: v.verdict, e: num(v.e), lbE: num(v.lbE), ubE: num(v.ubE), deltaE: num(v.deltaE), lbDeltaE: num(v.lbDeltaE), ubDeltaE: num(v.ubDeltaE),
    n: v.n, nEff: v.nEff, days: v.days,
  };
  if (v.verdict === 'PASS') return { ...base, state: 'wins', reason: v.reason };
  if (v.verdict === 'FAIL' && (v.ubE < 0 || v.ubDeltaE < 0)) {
    const which = [v.ubE < 0 ? 'UB(E)' : '', v.ubDeltaE < 0 ? 'UB(ΔE)' : ''].filter(Boolean).join(' and ');
    return { ...base, state: 'fails', reason: `powered negative: ${which} < 0` };
  }
  if (v.verdict === 'FAIL') return { ...base, state: 'too_little', reason: 'read at the floors, and no bound decides: LB not both > 0, UB(E) and UB(ΔE) not < 0' };
  return { ...base, state: 'too_little', reason: v.reason };
}
/** A reading that never reached versusBaseline. */
export const noReading = (reason: string, n = 0): Reading => ({
  state: 'too_little', reason, verdict: 'INDETERMINATE', e: null, lbE: null, ubE: null, deltaE: null, lbDeltaE: null, ubDeltaE: null, n, nEff: null, days: 0,
});

// ── the cut points (design item 4) ─────────────────────────────────────────────────────────────────────────────────
export type Cuts = [number, number];
/** Tercile cut points of the given non-missing values: the nearest-rank ⌈n/3⌉-th and ⌈2n/3⌉-th smallest. Null when
 *  there is no value. */
export function cutPointsOf(values: readonly number[]): Cuts | null {
  const xs = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (xs.length === 0) return null;
  return [xs[Math.ceil(xs.length / 3) - 1], xs[Math.ceil((2 * xs.length) / 3) - 1]];
}
/** Tercile 1: x ≤ c1 · 2: c1 < x ≤ c2 · 3: x > c2. Null for a missing value (NaN), which no tercile holds. */
export function tercileOf(x: number, cuts: Cuts): 1 | 2 | 3 | null {
  if (!Number.isFinite(x)) return null;
  return x <= cuts[0] ? 1 : x <= cuts[1] ? 2 : 3;
}

// ── one cell's data ────────────────────────────────────────────────────────────────────────────────────────────────
/** The extra columns the ceiling keeps beside each T4 cell record: the CEILING flag, then the call's vector. */
export const XREC = 1 + VEC;
export interface CellData {
  n: number;
  cell: Trade[];
  random: Trade[];
  /** Per cell row: its stratum's index. Strata are (coin, UTC day) of the cell's side, in record order. */
  stratum: Int32Array;
  /** Per stratum: the cell's rows in it, and its run of random rows [rStart, rStart + rLen) in draw order. */
  nCell: Int32Array; rStart: Int32Array; rLen: Int32Array;
  /** Per cell row: CEILING's flag (1 keep), the call's vector (VEC per row). */
  keep: Uint8Array;
  vec: Float64Array;
  m: number;
}

/**
 * One cell's data from its records in canonical order: per coin (ascending panel index) the cell's call records in
 * call order, and its random records stratum by stratum in draw order (bench-read.ts `readOfCoin`'s order within a
 * coin). Throws unless every stratum's random run is one contiguous run of exactly m × its cell rows.
 */
export function cellDataOf(o: {
  cell: Float64Array; cellx: Float64Array; rand: Float64Array; br: Bracket; coins: readonly string[]; side: TradeSide; slippagePct: number; venue: string; m: number;
}): CellData {
  const n = o.cell.length / REC;
  if (!Number.isInteger(n) || o.cellx.length !== n * XREC || o.rand.length % REC !== 0) throw new Error('cellDataOf: record lengths do not align');
  const cell = tradesOf(o.cell, 0, o.br, o.coins, o.side, o.slippagePct, o.venue);
  const random = tradesOf(o.rand, 1, o.br, o.coins, o.side, o.slippagePct, o.venue);
  if (cell.length !== n || random.length !== o.rand.length / REC) throw new Error('cellDataOf: a record carries the wrong arm');
  const keyOf = (rec: Float64Array, i: number): string => `${rec[i * REC + 6]}|${Math.floor(rec[i * REC + 5] / DAY_MS)}`;
  const index = new Map<string, number>();
  const stratum = new Int32Array(n);
  const counts: number[] = [];
  for (let i = 0; i < n; i++) {
    const k = keyOf(o.cell, i);
    let s = index.get(k);
    if (s === undefined) { s = counts.length; index.set(k, s); counts.push(0); }
    stratum[i] = s; counts[s]++;
  }
  const S = counts.length, rStart = new Int32Array(S).fill(-1), rLen = new Int32Array(S);
  let prev = -1;
  for (let i = 0; i < random.length; i++) {
    const s = index.get(keyOf(o.rand, i));
    if (s === undefined) throw new Error('cellDataOf: a random record in a stratum with no cell record');
    if (s !== prev) {
      if (rStart[s] !== -1) throw new Error('cellDataOf: a stratum\'s random records are not one contiguous run');
      rStart[s] = i; prev = s;
    }
    rLen[s]++;
  }
  for (let s = 0; s < S; s++) if (rLen[s] !== o.m * counts[s]) throw new Error(`cellDataOf: stratum ${s} holds ${rLen[s]} random records for ${counts[s]} cell records (m = ${o.m})`);
  const keep = new Uint8Array(n), vec = new Float64Array(n * VEC);
  for (let i = 0; i < n; i++) {
    keep[i] = o.cellx[i * XREC] === 1 ? 1 : 0;
    vec.set(o.cellx.subarray(i * XREC + 1, i * XREC + XREC), i * VEC);
  }
  return { n, cell, random, stratum, nCell: Int32Array.from(counts), rStart, rLen, keep, vec, m: o.m };
}

/** The subset's two arms: its cell rows, and per stratum the first m · n_sub(s) random rows (a prefix of the
 *  stratum's draws). A stratum the subset leaves empty leaves both arms. */
export function armsOf(cd: CellData, mask: Uint8Array): { cell: Trade[]; random: Trade[] } {
  const nSub = new Int32Array(cd.nCell.length);
  const cell: Trade[] = [];
  for (let i = 0; i < cd.n; i++) if (mask[i]) { cell.push(cd.cell[i]); nSub[cd.stratum[i]]++; }
  const random: Trade[] = [];
  for (let s = 0; s < nSub.length; s++) {
    const take = cd.m * nSub[s];
    for (let k = 0; k < take; k++) random.push(cd.random[cd.rStart[s] + k]);
  }
  return { cell, random };
}

/** A condition's rows on a key's slots: the mask, and how many calls it excluded for a missing input. */
export function conditionMask(cd: CellData, c: Condition, key: FamilyKey, cuts: ReadonlyArray<Cuts | null>): { mask: Uint8Array; missing: number } {
  const mask = new Uint8Array(cd.n);
  const slot = slotOf(c), base = vecBase(key);
  let missing = 0;
  for (let i = 0; i < cd.n; i++) {
    if (slot === null) { mask[i] = 1; continue; }
    const x = cd.vec[i * VEC + base + slot];
    if (!Number.isFinite(x)) { missing++; continue; }
    if (c.kind === 'regime') mask[i] = x === c.label ? 1 : 0;
    else if (c.kind === 'tercile') { const k = cuts[c.slot]; mask[i] = k !== null && tercileOf(x, k) === c.j ? 1 : 0; }
  }
  return { mask, missing };
}

export const readSubset = (cd: CellData, mask: Uint8Array, opts: VersusOpts): Reading => {
  const a = armsOf(cd, mask);
  if (a.cell.length === 0) return noReading('no call in the subset');
  return readingOf(versusBaseline(a.cell, a.random, opts));
};

// ── fit: cut points, every condition, the selection (design items 4–5) ─────────────────────────────────────────────
export interface FitKey {
  /** Per continuous slot, the tercile cut points from the cell's fit-block calls under this key (null: no value). */
  cuts: Array<Cuts | null>;
  /** Per slot, the calls missing that input under this key (excluded from conditions on it). */
  missing: number[];
  readings: Array<{ cond: string; reading: Reading }>;
  /** The chosen condition's index in FAMILY, or null when none met the floors. */
  chosen: number | null;
}
export interface FitRow { n: number; keys: Record<FamilyKey, FitKey> }

/** The selection: the highest LB(E) among the conditions read at both floors (T1's verdict PASS or FAIL); ties break
 *  by family order. Null when none was read at the floors. */
export function selectCondition(readings: ReadonlyArray<{ reading: Reading }>): number | null {
  let best: number | null = null;
  readings.forEach((r, i) => {
    if (r.reading.verdict === 'INDETERMINATE' || r.reading.lbE === null) return;
    if (best === null || r.reading.lbE > (readings[best].reading.lbE as number)) best = i;
  });
  return best;
}

const FAMILY_KEYS: readonly FamilyKey[] = ['NO_LAG', 'SERVED'];
/** Per slot, the calls missing that input under `key` (design item 4: excluded from conditions on it, counted). */
export const missingOf = (cd: CellData, key: FamilyKey): number[] => {
  const base = vecBase(key);
  return Array.from({ length: N_SLOTS }, (_, slot) => { let k = 0; for (let i = 0; i < cd.n; i++) if (!Number.isFinite(cd.vec[i * VEC + base + slot])) k++; return k; });
};
/** The fit block of one cell: per family key, the cut points (this cell's fit-block calls, this key), every
 *  condition's reading, and the chosen condition. Reads nothing but the fit block it is given. */
export function fitCell(cd: CellData, opts: VersusOpts): FitRow {
  const all = readSubset(cd, new Uint8Array(cd.n).fill(1), opts);
  const keys = {} as Record<FamilyKey, FitKey>;
  for (const key of FAMILY_KEYS) {
    const base = vecBase(key);
    const cuts = INPUTS.map((_, slot) => {
      const xs: number[] = [];
      for (let i = 0; i < cd.n; i++) { const x = cd.vec[i * VEC + base + slot]; if (Number.isFinite(x)) xs.push(x); }
      return cutPointsOf(xs);
    });
    const missing = missingOf(cd, key);
    const readings = FAMILY.map((c) => ({ cond: conditionName(c), reading: c.kind === 'all' ? all : readSubset(cd, conditionMask(cd, c, key, cuts).mask, opts) }));
    keys[key] = { cuts, missing, readings, chosen: selectCondition(readings) };
  }
  return { n: cd.n, keys };
}

// ── held-out: the frozen conditions, CEILING, the component map (design items 3, 6, 10) ────────────────────────────
export interface Frozen { cond: number | null; cuts: Array<Cuts | null> }
export const frozenOf = (f: FitRow, key: FamilyKey): Frozen => ({ cond: f.keys[key].chosen, cuts: f.keys[key].cuts });
/** A frozen condition on a held-out (or check) block: the fit's condition, with the fit's cut points; and the calls
 *  it excluded for a missing input in its slot (0 for the unconditioned cell, or when nothing was selected). */
export function readFrozen(cd: CellData, key: FamilyKey, fz: Frozen, opts: VersusOpts): { reading: Reading; missing: number } {
  if (fz.cond === null) return { reading: noReading('no condition met the floors on the fit block: nothing was selected'), missing: 0 };
  const cm = conditionMask(cd, FAMILY[fz.cond], key, fz.cuts);
  return { reading: readSubset(cd, cm.mask, opts), missing: cm.missing };
}
export interface HeldoutRow {
  n: number;
  /** Per key: the frozen condition, its reading, and the calls it excluded for a missing input (CEILING reads none). */
  keys: Record<Key, { cond: string; reading: Reading; missing: number }>;
  /** Per family key and slot, the held-out calls missing that input (design item 4, counted per slot). */
  missing: Record<FamilyKey, number[]>;
  components: Array<{ id: ComponentId; reading: Reading }>;
}
export function heldoutCell(cd: CellData, fit: FitRow, opts: VersusOpts): HeldoutRow {
  const keys = {} as HeldoutRow['keys'];
  keys.CEILING = { cond: 'close at entry + hold on the call\'s side', reading: readSubset(cd, cd.keep, opts), missing: 0 };
  const missing = {} as Record<FamilyKey, number[]>;
  for (const key of FAMILY_KEYS) {
    const fz = frozenOf(fit, key);
    keys[key] = { cond: fz.cond === null ? 'none' : conditionName(FAMILY[fz.cond]), ...readFrozen(cd, key, fz, opts) };
    missing[key] = missingOf(cd, key);
  }
  const components = COMPONENTS.map((c, bit) => {
    const mask = new Uint8Array(cd.n);
    for (let i = 0; i < cd.n; i++) mask[i] = (cd.vec[i * VEC + VEC_COMP] & (1 << bit)) !== 0 ? 1 : 0;
    return { id: c.id as ComponentId, reading: readSubset(cd, mask, opts) };
  });
  return { n: cd.n, keys, missing, components };
}

// ── the verdict (design item 7): a pure function, first matching row wins ─────────────────────────────────────────
export type CheckCause = 'no BYBIT cell' | 'fails' | 'too little data';
export type Check = { met: true } | { met: false; cause: CheckCause };
export interface VerdictIn {
  ceiling: State; served: State; noLag: State;
  /** The check venue's reading of the frozen SERVED condition; read only when SERVED wins. */
  check: Check;
  /** The NO_LAG choice's look-ahead, in minutes, and the bracket's hold. */
  noLagShiftMin: number; holdMin: number;
}
export type Verdict = 'NO_ROOM' | 'ROOM' | 'INPUTS' | 'LAG' | 'UNREPLICATED' | 'TOO_LITTLE_DATA';
export interface VerdictOut { verdict: Verdict; cause: string | null; flag: string | null }
type Row = readonly [string, (x: VerdictIn) => boolean, (x: VerdictIn) => VerdictOut];
const out = (verdict: Verdict, cause: string | null = null, flag: string | null = null): VerdictOut => ({ verdict, cause, flag });
/** The table, in the registration's order. Each row applies only where every row above it did not. */
export const VERDICT_ROWS: readonly Row[] = Object.freeze([
  ['CEILING fails', (x) => x.ceiling === 'fails', () => out('NO_ROOM')],
  ['CEILING too little', (x) => x.ceiling === 'too_little', () => out('TOO_LITTLE_DATA', 'ceiling')],
  ['SERVED wins, check wins', (x) => x.served === 'wins' && x.check.met, () => out('ROOM')],
  ['SERVED wins, check not met', (x) => x.served === 'wins', (x) => out('UNREPLICATED', x.check.met ? null : x.check.cause)],
  ['NO_LAG fails', (x) => x.noLag === 'fails', () => out('INPUTS')],
  ['NO_LAG too little', (x) => x.noLag === 'too_little', () => out('TOO_LITTLE_DATA', 'no_lag')],
  ['NO_LAG wins, SERVED fails', (x) => x.served === 'fails', (x) => out('LAG', null, x.noLagShiftMin > 0 ? 'look-ahead within hold' : null)],
  ['NO_LAG wins, SERVED too little', () => true, () => out('TOO_LITTLE_DATA', 'served')],
] as Row[]);
export function verdictOf(x: VerdictIn): VerdictOut {
  for (const [, applies, f] of VERDICT_ROWS) if (applies(x)) return f(x);
  throw new Error('verdictOf: no row applies');
}
export const verdictName = (v: VerdictOut): string => (v.cause === null ? v.verdict : `${v.verdict}(${v.cause})`);

/** The check reading of a cell (design item 8): met when the check venue's frozen SERVED reading wins. */
export function checkOf(read: Reading | null): Check {
  if (read === null) return { met: false, cause: 'no BYBIT cell' };
  if (read.state === 'wins') return { met: true };
  return { met: false, cause: read.state === 'fails' ? 'fails' : 'too little data' };
}

// ── the token (design item 12) ─────────────────────────────────────────────────────────────────────────────────────
export interface FinalRow { cell: string; verdict: VerdictOut; keyVerdicts: Record<Key, Versus['verdict']> }
/** K per key: the cells whose key was read at both floors (T1's PASS or FAIL). */
export function kOf(rows: readonly FinalRow[]): Record<Key, number> {
  const k = { CEILING: 0, NO_LAG: 0, SERVED: 0 } as Record<Key, number>;
  for (const r of rows) for (const key of Object.keys(k) as Key[]) if (r.keyVerdicts[key] !== 'INDETERMINATE') k[key]++;
  return k;
}
/** READ with exit 0 only when at least one cell carries a verdict; anything else is INDETERMINATE, exit 3. */
export function tokenOf(rows: readonly FinalRow[], venue: string): { line: string; code: number } {
  if (rows.length === 0) return { line: `EXPECTANCY_CEILING_VERDICT=INDETERMINATE — ${venue}: no cell carries a verdict (a vacuous read)`, code: 3 };
  const counts: Record<string, number> = {};
  for (const r of rows) { const k = verdictName(r.verdict); counts[k] = (counts[k] ?? 0) + 1; }
  const K = kOf(rows);
  const ka = Object.fromEntries(Object.entries(K).map(([k, v]) => [k, +(v * ALPHA).toFixed(2)]));
  const sorted = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
  return { line: `EXPECTANCY_CEILING_VERDICT=READ — ${venue} cells=${rows.length} ${JSON.stringify(sorted)} K=${JSON.stringify(K)} K·α=${JSON.stringify(ka)} α=${ALPHA}`, code: 0 };
}

/** The two-way self-test: a non-vacuous tally reads READ (exit 0), a vacuous one INDETERMINATE (exit 3), and two
 *  fixed rows of the table read their registered verdict. Every line names what it checked. */
export function selfTest(): { ok: boolean; lines: string[] } {
  const kv = { CEILING: 'FAIL', NO_LAG: 'FAIL', SERVED: 'FAIL' } as Record<Key, Versus['verdict']>;
  const lines: string[] = [];
  const check = (name: string, ok: boolean): void => { lines.push(`${ok ? 'ok' : 'FAILED'} — ${name}`); };
  const one = tokenOf([{ cell: 'x', verdict: out('NO_ROOM'), keyVerdicts: kv }], 'SELF');
  check('one cell with a verdict → READ, exit 0', one.code === 0 && one.line.startsWith('EXPECTANCY_CEILING_VERDICT=READ'));
  const none = tokenOf([], 'SELF');
  check('no cell → INDETERMINATE, exit 3', none.code === 3 && none.line.startsWith('EXPECTANCY_CEILING_VERDICT=INDETERMINATE'));
  const base: VerdictIn = { ceiling: 'wins', served: 'fails', noLag: 'wins', check: { met: false, cause: 'no BYBIT cell' }, noLagShiftMin: 30, holdMin: 240 };
  check('CEILING fails → NO_ROOM', verdictName(verdictOf({ ...base, ceiling: 'fails' })) === 'NO_ROOM');
  check('NO_LAG wins, SERVED fails → LAG flagged', verdictOf(base).verdict === 'LAG' && verdictOf(base).flag === 'look-ahead within hold');
  return { ok: lines.every((l) => l.startsWith('ok')), lines };
}
