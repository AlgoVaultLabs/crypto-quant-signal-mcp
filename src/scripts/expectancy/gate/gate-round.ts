// expectancy/gate/gate-round.ts — AOE-CONDITION-GATE-W1 (ARC-AOE-AUTOTUNE T7): one round of the promotion gate.
//
// gateRound(input) → { decisions, ledger } is PURE: no DB, no clock, no network; the round's index and time are inputs.
// It writes NEW ledger records only and never changes a prior one. The same input gives byte-identical output, and so
// does any permutation of its arrays: every array is put in a canonical order before it is read.
//
// THE RULES (registered in audits/aoe-condition-gate-preregistration-2026-12-06.md; every constant in gate-spec.ts
// GATE_REGISTERED, every T4 setting through bench-spec.ts REGISTERED, bound by sha):
//   R1  one dial, at most maxChallengers a round: a challenger differs from its parent in exactly one key of
//       registry-spec.ts DIAL_ORDER, inside its cell, else REFUSED (dials). The queue (every cell's challengers) is
//       ordered by first_run_id then condition_id; the first maxChallengers are judged, the rest DEFERRED by name.
//       A retired, cooling-down or serving condition_id is REFUSED (re-queue).
//   R2  power before a look: the window's multiple (z(1 − α_look) + z(power)) · SE ÷ δ ≤ 1, SE from T4's `powerOf`
//       on the window's calls and days (no outcome), and T4's floors (days, n_eff); else UNDERPOWERED, no look, no α.
//       A cell that decides once per UTC day (1d, bench-spec.ts `identifiable`) is INDETERMINATE; a window spanning
//       more than one era is INDETERMINATE (pooled).
//   R3  α budget: alphaTotal one-sided per challenger over at most maxLooks powered looks, alphaTotal ÷ maxLooks each,
//       counted over the condition's whole ledger; the maxLooks-th look without a promotion RETIRES it.
//   R4  Holm within the round, step-down over the round's powered challenger looks, each at its α_look.
//   R5  the promotion test at the Holm-adjusted α, T1's `versusBaseline(…, { alpha })` on the window against its
//       random arm (T6 stores it sized to the subset, T4 §4.3): PROMOTE needs LB(E) > 0, LB(ΔE) > 0 and a point E
//       above the serving condition's over the same UTC days; a powered negative (UB(E) < 0 or UB(ΔE) < 0) is
//       FAILED_LOOK; anything else NO_DECISION. Both spend the look.
//   R6  demotion of a PROMOTED serving condition only (never an incumbent), payoff-aware: (a) its post-promotion
//       longest losing run or max drawdown (net R) passes the mcQuantile of its own model (p, k, c), registered at
//       promotion (gate-mc.ts), or (b) its post-promotion window is a powered negative at α_look. Never "N losses".
//       The cell returns to its incumbent.
//   R7  a demoted condition stays out coolDownRounds rounds; on re-entry its window starts on the UTC day after both
//       the last cool-down round and its demotion window, so no trade that informed the demotion is reused.
//   R8  every cell gets one CELL record a round, naming what serves and why nothing was promoted when nothing was.
//   Fit venue (PREREGISTRATION-PROCEDURE §4e; ruling Q1 of 2026-12-06): the gate looks, promotes and demotes on
//       GATE_REGISTERED.fitVenue (BINANCE) cells only. Every other venue's cell gets one CHECK_VENUE record a round, and
//       its queued challengers are REFUSED (fit venue): no look, no α, and no slot of the round's maxChallengers.
//   Cost (ruling Q2: the arc ruling of 2026-12-04T20:23): every E the promotion test compares (the challenger's two
//       arms and the serving condition's comparison E) is charged max(REGISTERED.slippagePct, the coin's measured
//       round-trip spread) per trade, from the round's spread table, which names its instrument and window. A coin
//       missing from the table makes the look INDETERMINATE (spread): no look, no α, never a promotion. Power (R2), the
//       payoff model and the demotion checks (R6) stay on T4's registered cost basis, the basis of the stored net R.
// The live start (refused for the whole round): no trade entered on a UTC day before registry-spec.ts LIVE_FROM_MS's.
// Seals (refused for the whole round): no live trade (exit after T_DIAG_END) before GATE_REGISTERED.liveSealUntilMs;
// no regime-filter trade on rows from registry-spec.ts REGIME_ROWS_FROM_MS before REGIME_SEAL_UNTIL_MS.
// A round that cannot be read (a binding, ρ̂, shape, seal or ledger refusal) writes nothing and is INDETERMINATE.
import { bracketById, kOf } from '../brackets.js';
import { netE, versusBaseline, type Trade, type Versus } from '../expectancy.js';
import { canonicalJson, sha256Hex } from '../bench/bench-pass.js';
import { cellSkeletonOf, powerOf, zOf } from '../bench/bench-power.js';
import { KINDS } from '../bench/bench-read.js';
import { toTrade } from '../bench/bench-sim.js';
import { DAY_MS, REGISTERED, T_DIAG_END_MS, identifiable, type Registered } from '../bench/bench-spec.js';
import { bootSeedOf } from '../ceiling/ceiling-pass.js';
import {
  DIAL_ORDER, LIVE_FROM_MS, REGIME_ROWS_FROM_MS, REGIME_SEAL_UNTIL_MS, conditionOf, tradedSide, type Condition, type Origin, type SideRule,
} from '../registry/registry-spec.js';
import { pathStatsOf } from '../registry/registry-score.js';
import type { ScoreRow, TradeRow } from '../registry/registry-live.js';
import { pathQuantiles, type PayoffModel } from './gate-mc.js';
import { GATE_REGISTERED, TOKEN, alphaLookOf, gateBindRefusal, gateShaOf, type GateRegistered } from './gate-spec.js';

// ── the input ───────────────────────────────────────────────────────────────────────────────────────────────────
/** One aoe_conditions row (migrations/060), camelCase. */
export interface ConditionIn {
  conditionId: string; venue: string; timeframe: string; servedSide: 'long' | 'short'; sideRule: SideRule; bracket: string;
  regimeFilter: string; confidenceFloor: number; origin: Origin; parentId: string | null; firstRunId: string;
}
/** One cell (venue, timeframe, served side): its incumbent, what serves it now, and T8's queued challengers. */
export interface CellIn { venue: string; timeframe: string; servedSide: 'long' | 'short'; incumbentId: string; servingId: string; challengerIds: string[] }
/** One (venue, coin)'s measured round-trip spread, % of notional: the unit of REGISTERED.slippagePct. */
export interface SpreadRow { venue: string; coin: string; roundTripPct: number }
/** The round's spread table (ruling Q2), naming the instrument that measured it and its window. T15 produces it. */
export interface SpreadTable { instrument: string; window: { fromMs: number; toMs: number }; rows: SpreadRow[] }
/** A condition's score fields, as T6's score row has them. */
export type ScoreIn = Pick<ScoreRow, 'conditionId' | 'era' | 'n' | 'nEff' | 'days' | 'maxLosingStreak' | 'maxDrawdownR'>;
export interface GateInput {
  round: number;
  timeMs: number;
  /** The exact text of T4's registered ρ̂ file: its sha256 must be REGISTERED.rhoSha256. */
  rho: string;
  conditions: ConditionIn[];
  cells: CellIn[];
  /** Forward-window trades, both arms, in T6's row shape. T10's loop reads them from migration 062's records through
   *  T12's reader (registry-nightly.ts, `trades: 'all'`), not from aoe_condition_trades. */
  trades: TradeRow[];
  scores: ScoreIn[];
  /** The gate's own prior records. */
  ledger: GateRecord[];
  /** Measured round-trip spreads per (venue, coin): what the promotion test charges above the registered slippage. */
  spreads: SpreadTable;
}

// ── the ledger ──────────────────────────────────────────────────────────────────────────────────────────────────
export const DECISION_KINDS = Object.freeze([
  'PROMOTE', 'FAILED_LOOK', 'NO_DECISION', 'UNDERPOWERED', 'INDETERMINATE', 'REFUSED', 'DEFERRED', 'RETIRED', 'DEMOTE', 'KEEP',
] as const);
export type DecisionKind = (typeof DECISION_KINDS)[number];
/** The decisions that take a powered look and spend its α. */
const LOOK_KINDS: ReadonlySet<string> = new Set<DecisionKind>(['PROMOTE', 'FAILED_LOOK', 'NO_DECISION']);
export type Counts = Record<DecisionKind, number>;

export interface Serving { origin: Origin; conditionId: string }
/** A window's bounds: its arm-0 entries' first and last UTC day and instants, and both arms' sizes and eras. */
export interface WindowBounds { fromDay: number | null; toDay: number | null; fromMs: number | null; toMs: number | null; n: number; nRandom: number; eras: string[] }
export interface PathCheck { n: number; maxLosingStreak: number; maxDrawdownR: number; quantile: number; runs: number; streakQ: number; drawdownQ: number }
interface RecordBase { gate: string; round: number; timeMs: number }
export interface DecisionRecord extends RecordBase {
  kind: DecisionKind; rule: string; cause: string | null; cell: string; conditionId: string; parentId: string | null;
  /** This record's look (1-based) when it took one; the condition's looks after it. */
  look: number | null; looks: number;
  alphaLook: number; alphaTested: number | null; multiple: number | null; se: number | null;
  window: WindowBounds | null; nEff: number | null; days: number | null;
  e: number | null; eRandom: number | null; deltaE: number | null; lbE: number | null; ubE: number | null; lbDeltaE: number | null; ubDeltaE: number | null;
  servingId: string | null; servingE: number | null;
  /** A spread-checked look: the round-trip % each coin of its window and of the serving comparison was charged. */
  chargedPct: Record<string, number> | null;
  /** PROMOTE: the model registered from its window. DEMOTE / KEEP: the model the path was judged against. */
  model: PayoffModel | null;
  path: PathCheck | null;
  score: ScoreIn | null;
  reason: string;
}
export interface CellRecord extends RecordBase {
  kind: 'CELL'; cell: string; incumbentId: string; servingBefore: Serving; servingAfter: Serving;
  promoted: string | null; demoted: string | null; outcome: 'PROMOTED' | 'NO_CHALLENGER' | 'NONE_CLEARED' | 'CHECK_VENUE'; counts: Counts; why: string;
}
export interface HolmStep { k: number; alpha: number; tested: string[]; passed: string[] }
export interface RoundRecord extends RecordBase {
  kind: 'ROUND'; t4: string; rhoSha256: string; cells: number; counts: Counts; fitVenue: string;
  spreads: { instrument: string; window: { fromMs: number; toMs: number }; rows: number };
  alphaTotal: number; maxLooks: number; alphaLook: number; holm: HolmStep[];
  looks: Array<{ conditionId: string; look: number; alphaTested: number }>; alphaSpent: number;
}
export type GateRecord = DecisionRecord | CellRecord | RoundRecord;

export interface GateResult {
  verdict: 'DECIDED' | 'INDETERMINATE';
  /** Why the round wrote nothing (INDETERMINATE); '' when DECIDED. */
  reason: string;
  /** This round's decisions, one per judged, deferred, retired, demoted or kept condition. */
  decisions: DecisionRecord[];
  /** The NEW records to append, in order: per cell its decisions then its CELL record, then the ROUND record. */
  ledger: GateRecord[];
}
export interface GateDeps { R: Registered | null; G: GateRegistered }

// ── small pure helpers ──────────────────────────────────────────────────────────────────────────────────────────
const fin = (x: number | null | undefined): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const dayOf = (ms: number): number => Math.floor(ms / DAY_MS);
/** The first UTC day a trade may be entered on: the day of registry-spec.ts LIVE_FROM_MS (T3's capture start), the first
 *  row the store can hold. By day, not by instant: T6's arm-1 random entries on that day can precede the instant. An
 *  earlier trade is seen data (T4's corpus, T6's bench replay), never a gate input (review-3 F3). */
const LIVE_DAY = dayOf(LIVE_FROM_MS);
const isoDay = (day: number): string => new Date(day * DAY_MS).toISOString().split('T')[0];
/** An instant a Date can hold (ECMAScript time values: |ms| ≤ 8.64e15). Outside it an entry/exit is malformed, so the
 *  live-start reason's isoDay never throws (review-4). */
const isInstant = (ms: number): boolean => Number.isInteger(ms) && Math.abs(ms) <= 8.64e15;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const named = (x: unknown): x is string => typeof x === 'string' && x !== '';
/** One key element: finite numbers first, in numeric order; anything else after, by its string form. */
const keyCmp = (a: unknown, b: unknown): number => {
  const na = typeof a === 'number' && Number.isFinite(a), nb = typeof b === 'number' && Number.isFinite(b);
  return na && nb ? (a as number) - (b as number) : na ? -1 : nb ? 1 : cmp(String(a), String(b));
};
/**
 * An input array in canonical order: by `key`, ties broken by the element's canonical JSON (total on JSON input). Every
 * validation loop walks this order, so a refusal names the same element whatever the input's array order (R9;
 * review-1 F2). The JSON is computed only for a tie.
 */
function canonical<T>(xs: readonly T[], key: (x: T) => readonly unknown[]): T[] {
  const keyed = xs.map((x) => ({ x, k: key(x), j: null as string | null }));
  const json = (e: { x: T; j: string | null }): string => { if (e.j === null) e.j = canonicalJson(e.x); return e.j; };
  keyed.sort((a, b) => {
    for (let i = 0; i < Math.max(a.k.length, b.k.length); i++) { const c = keyCmp(a.k[i], b.k[i]); if (c !== 0) return c; }
    return cmp(json(a), json(b));
  });
  return keyed.map((e) => e.x);
}
export const cellKeyOf = (venue: string, tf: string, side: string): string => `${venue}|${tf}|${side}`;
const zeroCounts = (): Counts => Object.fromEntries(DECISION_KINDS.map((k) => [k, 0])) as Counts;
const minOf = (xs: readonly number[]): number | null => (xs.length ? xs.reduce((a, b) => (b < a ? b : a)) : null);
const maxOf = (xs: readonly number[]): number | null => (xs.length ? xs.reduce((a, b) => (b > a ? b : a)) : null);
const fmt = (x: number | null): string => (x === null || !Number.isFinite(x) ? 'n/a' : (+x.toFixed(4)).toString());

/** The DIAL_ORDER keys on which two conditions differ, in DIAL_ORDER. */
export function dialsDiffering(a: Condition, b: Condition): string[] {
  const v = (c: Condition): Record<string, unknown> => ({
    venue: c.scope.venue, tf: c.scope.tf, servedSide: c.scope.servedSide, sideRule: c.dials.sideRule, shape: c.dials.shape, holdH: c.dials.holdH, regime: c.dials.regime, floor: c.dials.floor,
  });
  const va = v(a), vb = v(b);
  return DIAL_ORDER.filter((k) => va[k] !== vb[k]);
}

/**
 * Holm's step-down over the round's powered looks, each at its α_look: test every remaining look at α_look ÷ K'
 * (K' looks remaining); stop when none passes, else remove the passed and repeat. This equals the sorted-p form
 * without a p-value: each look's final α is the level it was last tested at.
 */
export function holmSteps(ids: readonly string[], alphaLook: number, passesAt: (id: string, alpha: number) => boolean): { steps: HolmStep[]; finalAlpha: Map<string, number>; passed: Set<string> } {
  let remaining = [...ids].sort(cmp);
  const steps: HolmStep[] = [], finalAlpha = new Map<string, number>(), passed = new Set<string>();
  while (remaining.length > 0) {
    const alpha = alphaLook / remaining.length;
    const now = remaining.filter((id) => passesAt(id, alpha));
    for (const id of remaining) finalAlpha.set(id, alpha);
    steps.push({ k: remaining.length, alpha, tested: remaining, passed: now });
    if (now.length === 0) break;
    for (const id of now) passed.add(id);
    remaining = remaining.filter((id) => !passed.has(id));
  }
  return { steps, finalAlpha, passed };
}

/** The power multiple of a window at α: (z(1 − α) + z(power)) · SE ÷ δ, SE from T4's `powerOf` on its calls and days. */
export function lookMultiple(cond: Condition, a0: readonly TradeRow[], o: { R: Registered; G: GateRegistered; slippagePct: number; rho: number; alpha: number }): { se: number; multiple: number; days: number } {
  const entries = a0.map((t) => [dayOf(t.entryMs), t.stopPct, t.coin] as const);
  const sk = cellSkeletonOf(cond.scope.tf, tradedSide(cond), cond.bracket.id, entries, o.slippagePct, cond.scope.venue);
  const p = powerOf(sk, { m: o.R.m, rho: o.rho, B: o.R.B, seed: o.R.seed, slippagePct: o.slippagePct, minDays: o.R.minDays, deltaR: o.R.deltaR });
  const multiple = Number.isFinite(p.se) ? ((zOf(1 - o.alpha) + zOf(o.G.power)) * p.se) / o.R.deltaR : Infinity;
  return { se: p.se, multiple, days: p.days };
}

/** A stored trade as T1 scores it: bench-sim.ts `toTrade` on the condition's bracket, venue and traded side, at the
 *  round-trip slippage `slipOf` charges its coin. */
const t1Of = (cond: Condition, slipOf: (coin: string) => number) => (r: TradeRow): Trade =>
  toTrade({ kind: r.kind as Trade['kind'], stopPct: r.stopPct, markPct: r.markPct, fundingPct: r.fundingPct, exitIdx: -1 }, cond.bracket, cond.scope.venue, r.coin, tradedSide(cond), slipOf(r.coin), r.entryMs);

/** Canonical trade order: arm, entry, coin, call key (call keys are unique per condition and arm). */
const tradeOrder = (a: TradeRow, b: TradeRow): number => a.arm - b.arm || a.entryMs - b.entryMs || cmp(a.coin, b.coin) || cmp(a.callKey, b.callKey);

interface Win { a0: TradeRow[]; a1: TradeRow[]; bounds: WindowBounds }
function windowOf(rows: readonly TradeRow[], fromDay: number): Win {
  const kept = rows.filter((t) => dayOf(t.entryMs) >= fromDay);
  const a0 = kept.filter((t) => t.arm === 0), a1 = kept.filter((t) => t.arm === 1);
  const d0 = a0.map((t) => dayOf(t.entryMs));
  const bounds: WindowBounds = {
    fromDay: minOf(d0), toDay: maxOf(d0), fromMs: minOf(a0.map((t) => t.entryMs)), toMs: maxOf(a0.map((t) => t.exitMs)),
    n: a0.length, nRandom: a1.length, eras: [...new Set(kept.map((t) => t.era))].sort(cmp),
  };
  return { a0, a1, bounds };
}

// ── the round ───────────────────────────────────────────────────────────────────────────────────────────────────
export function gateRound(input: GateInput, deps: GateDeps = { R: REGISTERED, G: GATE_REGISTERED }): GateResult {
  const refuse = (reason: string): GateResult => ({ verdict: 'INDETERMINATE', reason, decisions: [], ledger: [] });
  const bind = gateBindRefusal(deps.R, deps.G);
  if (bind !== null) return refuse(bind);
  const R = deps.R as Registered, G = deps.G, gate = gateShaOf(G), alphaLook = alphaLookOf(G);

  // 1. shape
  if (input === null || typeof input !== 'object') return refuse('the input is not an object');
  if (!(Number.isInteger(input.round) && input.round >= 1)) return refuse(`round ${String(input.round)} is not a whole number ≥ 1`);
  if (!(Number.isInteger(input.timeMs) && input.timeMs > 0)) return refuse(`timeMs ${String(input.timeMs)} is not an epoch-ms instant`);
  for (const k of ['conditions', 'cells', 'trades', 'scores', 'ledger'] as const) if (!Array.isArray(input[k])) return refuse(`${k} is not an array`);
  if (typeof input.rho !== 'string') return refuse('rho is not the ρ̂ file\'s text');
  const roundNo = input.round, now = input.timeMs;

  // 2. ρ̂, by its registered sha
  const rhoSha = sha256Hex(input.rho);
  if (rhoSha !== R.rhoSha256) return refuse(`ρ̂: sha256 ${rhoSha} ≠ REGISTERED.rhoSha256 ${R.rhoSha256}`);
  let rho: Record<string, { upper?: unknown }>;
  try { rho = (JSON.parse(input.rho) as { rho: Record<string, { upper?: unknown }> }).rho; } catch { return refuse('ρ̂: the registered file does not parse'); }
  if (rho === null || typeof rho !== 'object') return refuse('ρ̂: the registered file holds no rho table');

  // 2b. the spread table (ruling Q2): its instrument and its measurement window named, one row per (venue, coin)
  const sp = input.spreads;
  if (sp === null || typeof sp !== 'object') return refuse('spreads: no spread table (ruling Q2: a measured round-trip spread % per (venue, coin), naming its instrument and window)');
  if (!named(sp.instrument)) return refuse('spreads: the table names no instrument');
  const spw = sp.window;
  if (spw === null || typeof spw !== 'object' || !Number.isInteger(spw.fromMs) || !Number.isInteger(spw.toMs) || !(spw.fromMs < spw.toMs)) {
    return refuse('spreads: the table names no measurement window (fromMs < toMs, epoch ms)');
  }
  if (spw.toMs > now) return refuse('spreads: the measurement window ends after the round time');
  if (!Array.isArray(sp.rows)) return refuse('spreads: rows is not an array');
  const spread = new Map<string, number>();
  for (const row of canonical(sp.rows, (r) => [r?.venue, r?.coin])) {
    if (!named(row?.venue) || !named(row?.coin)) return refuse('spreads: a row names no venue or coin');
    const k = `${row.venue}|${row.coin}`;
    if (!(typeof row.roundTripPct === 'number' && Number.isFinite(row.roundTripPct) && row.roundTripPct >= 0)) return refuse(`spreads: ${k}: roundTripPct ${String(row.roundTripPct)} is not a finite % ≥ 0`);
    if (spread.has(k)) return refuse(`spreads: ${k} twice`);
    spread.set(k, row.roundTripPct);
  }

  // 3. conditions: each rebuilt from its dials; its id must be theirs
  const conds = new Map<string, { c: Condition; firstRunId: string }>();
  for (const x of canonical(input.conditions, (x) => [x?.conditionId])) {
    const br = bracketById(x?.bracket);
    if (br === null) return refuse(`condition ${String(x?.conditionId)}: bracket ${JSON.stringify(x?.bracket)} is not a BRACKET_MENU id`);
    if (x.origin !== 'incumbent' && x.origin !== 'challenger') return refuse(`condition ${x.conditionId}: origin ${JSON.stringify(x.origin)}`);
    let c: Condition;
    try {
      c = conditionOf({ venue: x.venue, tf: x.timeframe, servedSide: x.servedSide }, { sideRule: x.sideRule, shape: br.shape, holdH: br.holdH, regime: x.regimeFilter, floor: x.confidenceFloor }, x.origin, x.parentId ?? null);
    } catch (e) { return refuse(`condition ${x.conditionId}: ${e instanceof Error ? e.message : String(e)}`); }
    if (c.id !== x.conditionId) return refuse(`condition ${x.conditionId}: its dials hash to ${c.id}`);
    if (!named(x.firstRunId)) return refuse(`condition ${x.conditionId}: no first_run_id`);
    if (conds.has(c.id)) return refuse(`condition ${c.id} twice`);
    conds.set(c.id, { c, firstRunId: x.firstRunId });
  }
  const condOf = (id: string): Condition => conds.get(id)!.c;

  // 4. cells
  const cells = canonical(input.cells, (c) => [cellKeyOf(c?.venue, c?.timeframe, c?.servedSide)]);
  if (cells.length === 0) return refuse('no cell to judge: the input names no cell');
  const cellKeys = new Set<string>(), queuedIn = new Map<string, string>(), checkQueued = new Map<string, string>();
  for (const cell of cells) {
    const key = cellKeyOf(cell.venue, cell.timeframe, cell.servedSide);
    if (cellKeys.has(key)) return refuse(`cell ${key} twice`);
    cellKeys.add(key);
    const inCell = (c: Condition): boolean => cellKeyOf(c.scope.venue, c.scope.tf, c.scope.servedSide) === key;
    const inc = conds.get(cell.incumbentId)?.c, srv = conds.get(cell.servingId)?.c;
    if (!inc || inc.origin !== 'incumbent' || !inCell(inc)) return refuse(`cell ${key}: incumbent ${cell.incumbentId} is not an incumbent of this cell in the input`);
    if (!srv || !inCell(srv)) return refuse(`cell ${key}: serving ${cell.servingId} is not a condition of this cell in the input`);
    if (srv.origin === 'incumbent' && srv.id !== inc.id) return refuse(`cell ${key}: serving incumbent ${srv.id} is not the cell's incumbent ${inc.id}`);
    if (!Array.isArray(cell.challengerIds)) return refuse(`cell ${key}: challengerIds is not an array`);
    for (const id of canonical(cell.challengerIds, (x) => [x])) {
      const ch = conds.get(id)?.c;
      if (!ch || ch.origin !== 'challenger') return refuse(`cell ${key}: challenger ${String(id)} is not a challenger in the input`);
      if (!conds.has(ch.parentId as string)) return refuse(`cell ${key}: challenger ${id}'s parent ${ch.parentId} is not in the input`);
      if (queuedIn.has(id) || checkQueued.has(id)) return refuse(`challenger ${id} is queued twice (${queuedIn.get(id) ?? checkQueued.get(id)}, ${key})`);
      (cell.venue === G.fitVenue ? queuedIn : checkQueued).set(id, key);
    }
  }
  if (!cells.some((c) => c.venue === G.fitVenue)) return refuse(`no ${G.fitVenue} cell to judge: the gate looks, promotes and demotes on ${G.fitVenue} cells only (fit venue, PREREGISTRATION-PROCEDURE §4e)`);

  // 5. trades and scores
  const byCond = new Map<string, TradeRow[]>(), seenTrade = new Set<string>();
  for (const t of canonical(input.trades, (t) => [t?.conditionId, t?.arm, t?.callKey])) {
    const c = conds.get(t?.conditionId)?.c;
    if (!c) return refuse(`a trade of condition ${String(t?.conditionId)}, which is not in the input`);
    const id = `${t.conditionId}|${t.arm}|${t.callKey}`;
    const bad = (t.arm !== 0 && t.arm !== 1) ? 'arm' : !named(t.callKey) ? 'call_key' : !named(t.era) ? 'era' : !named(t.coin) ? 'coin'
      : !KINDS.includes(t.kind as Trade['kind']) ? 'kind' : !(Number.isFinite(t.stopPct) && t.stopPct > 0) ? 'stop_pct' : !Number.isFinite(t.fundingPct) ? 'funding_pct'
        : !(t.markPct === null || Number.isFinite(t.markPct)) ? 'mark_pct' : !(isInstant(t.entryMs) && isInstant(t.exitMs) && t.entryMs <= t.exitMs) ? 'entry/exit'
          : dayOf(t.entryMs) < LIVE_DAY ? `entry on UTC day ${isoDay(dayOf(t.entryMs))}, before ${isoDay(LIVE_DAY)}, the live start's day (registry-spec.ts LIVE_FROM_MS): seen data is never a gate input`
            : t.exitMs > now ? 'exit after the round time' : null;
    if (bad !== null) return refuse(`trade ${id}: ${bad}`);
    if (seenTrade.has(id)) return refuse(`trade ${id} twice`);
    seenTrade.add(id);
    const a = byCond.get(c.id);
    if (a) a.push(t); else byCond.set(c.id, [t]);
  }
  for (const a of byCond.values()) a.sort(tradeOrder);
  const tradesOf = (id: string): TradeRow[] => byCond.get(id) ?? [];
  if (now < G.liveSealUntilMs && input.trades.some((t) => t.exitMs > T_DIAG_END_MS)) {
    return refuse(`sealed (date): a live trade (exit after T_DIAG_END) before ${new Date(G.liveSealUntilMs).toISOString()}, when T12's nightly writes the first live window`);
  }
  if (now < REGIME_SEAL_UNTIL_MS && input.trades.some((t) => condOf(t.conditionId).dials.regime !== 'any' && t.entryMs >= REGIME_ROWS_FROM_MS)) {
    return refuse(`sealed (regime): a regime-filter trade on a row from ${new Date(REGIME_ROWS_FROM_MS).toISOString()} before ${new Date(REGIME_SEAL_UNTIL_MS).toISOString()}`);
  }
  const scores = new Map<string, ScoreIn>();
  for (const s of canonical(input.scores, (s) => [s?.conditionId])) {
    if (!conds.has(s?.conditionId)) return refuse(`a score row of condition ${String(s?.conditionId)}, which is not in the input`);
    if (scores.has(s.conditionId)) return refuse(`score row of ${s.conditionId} twice`);
    scores.set(s.conditionId, { conditionId: s.conditionId, era: s.era ?? null, n: s.n ?? null, nEff: s.nEff ?? null, days: s.days ?? null, maxLosingStreak: s.maxLosingStreak ?? null, maxDrawdownR: s.maxDrawdownR ?? null });
  }

  // 6. the prior ledger: this gate's, rounds 1 … L, then this round is L + 1
  const ledgerIn = canonical(input.ledger, (r) => { const o = r as unknown as Record<string, unknown> | null; return [o?.round, o?.kind, o?.cell ?? o?.conditionId]; });
  const roundTime = new Map<number, number>();
  for (const r of ledgerIn) {
    if (r?.gate !== gate) return refuse(`a ledger record (round ${String(r?.round)}) was written under gate ${String(r?.gate)}, not this GATE_REGISTERED (${gate})`);
    if (!(Number.isInteger(r.round) && r.round >= 1)) return refuse(`a ledger record has round ${String(r.round)}`);
    if (r.kind !== 'ROUND' && r.kind !== 'CELL' && !(DECISION_KINDS as readonly string[]).includes(r.kind)) return refuse(`a ledger record has kind ${JSON.stringify(r.kind)}`);
    if (r.kind === 'ROUND') {
      if (roundTime.has(r.round)) return refuse(`ledger: round ${r.round} twice`);
      roundTime.set(r.round, r.timeMs);
    }
  }
  const L = roundTime.size;
  for (let i = 1; i <= L; i++) {
    if (!roundTime.has(i)) return refuse(`ledger: rounds are not 1 … ${L} (round ${i} missing)`);
    if (i > 1 && !(roundTime.get(i)! > roundTime.get(i - 1)!)) return refuse(`ledger: round ${i}'s time is not after round ${i - 1}'s`);
  }
  if (ledgerIn.some((r) => r.round > L)) return refuse(`ledger: a record of a round after ${L} has no ROUND record`);
  if (roundNo !== L + 1) return refuse(`round ${roundNo} is not the ledger's next round ${L + 1}`);
  if (L > 0 && !(now > roundTime.get(L)!)) return refuse(`timeMs is not after round ${L}'s`);

  const looksOf = new Map<string, number>(), retiredAt = new Map<string, number>();
  const demotions = new Map<string, Array<{ round: number; toDay: number }>>();
  const promotion = new Map<string, DecisionRecord>(), servingAt = new Map<string, { round: number; serving: Serving }>();
  const cellRounds = new Set<string>();
  for (const r of ledgerIn) {
    if (r.kind === 'ROUND') continue;
    if (r.kind === 'CELL') {
      const k = `${r.round}|${r.cell}`;
      if (cellRounds.has(k)) return refuse(`ledger: cell ${r.cell} has two records in round ${r.round}`);
      cellRounds.add(k);
      const cur = servingAt.get(r.cell);
      if (!cur || r.round > cur.round) servingAt.set(r.cell, { round: r.round, serving: r.servingAfter });
      continue;
    }
    if (LOOK_KINDS.has(r.kind) && r.look !== null) looksOf.set(r.conditionId, (looksOf.get(r.conditionId) ?? 0) + 1);
    if (r.kind === 'RETIRED') retiredAt.set(r.conditionId, Math.min(retiredAt.get(r.conditionId) ?? Infinity, r.round));
    if (r.kind === 'DEMOTE') {
      const a = demotions.get(r.conditionId) ?? [];
      a.push({ round: r.round, toDay: r.window?.toDay ?? dayOf(r.timeMs) });
      demotions.set(r.conditionId, a);
    }
    if (r.kind === 'PROMOTE') {
      const cur = promotion.get(r.conditionId);
      if (cur && cur.round === r.round) return refuse(`ledger: ${r.conditionId} promoted twice in round ${r.round}`);
      if (!cur || r.round > cur.round) promotion.set(r.conditionId, r);
    }
  }

  // 7. what serves each cell now, checked against the ledger. A cell the ledger shows a promoted challenger serving
  //    must be in the round: left out, R6 would never watch it (review-1 F1). Every such cell is named, in key order.
  const omitted = [...servingAt].filter(([k, v]) => v.serving?.origin === 'challenger' && !cellKeys.has(k)).map(([k]) => k).sort(cmp);
  if (omitted.length > 0) return refuse(`cell(s) ${omitted.join(', ')}: a promoted challenger serves there and the round omits it; R6 judges every promoted condition every round`);
  const servingNow = new Map<string, Condition>();
  for (const cell of cells) {
    const key = cellKeyOf(cell.venue, cell.timeframe, cell.servedSide);
    const prior = servingAt.get(key)?.serving;
    const want = prior && prior.origin === 'challenger' ? prior.conditionId : cell.incumbentId;
    if (cell.servingId !== want) return refuse(`cell ${key}: the input serves ${cell.servingId}, the gate's ledger ${want}`);
    const srv = condOf(cell.servingId);
    if (srv.origin === 'challenger' && !promotion.has(srv.id)) return refuse(`cell ${key}: ${srv.id} serves with no PROMOTE record`);
    servingNow.set(key, srv);
  }

  // ── decisions ────────────────────────────────────────────────────────────────────────────────────────────────
  const base = { gate, round: roundNo, timeMs: now };
  const blank = (kind: DecisionKind, rule: string, cause: string | null, cell: string, c: Condition, reason: string): DecisionRecord => ({
    ...base, kind, rule, cause, cell, conditionId: c.id, parentId: c.parentId, look: null, looks: looksOf.get(c.id) ?? 0,
    alphaLook, alphaTested: null, multiple: null, se: null, window: null, nEff: null, days: null,
    e: null, eRandom: null, deltaE: null, lbE: null, ubE: null, lbDeltaE: null, ubDeltaE: null,
    servingId: null, servingE: null, chargedPct: null, model: null, path: null, score: scores.get(c.id) ?? null, reason,
  });
  const vOpts = { minNEff: R.minNEff, minDays: R.minDays, B: R.B, seed: bootSeedOf(R.seed) };
  const withV = (d: DecisionRecord, v: Versus, alpha: number): DecisionRecord => ({
    ...d, alphaTested: alpha, nEff: fin(v.nEff), days: v.days, e: fin(v.e), eRandom: fin(v.eRandom), deltaE: fin(v.deltaE),
    lbE: fin(v.lbE), ubE: fin(v.ubE), lbDeltaE: fin(v.lbDeltaE), ubDeltaE: fin(v.ubDeltaE),
  });
  /** A window's read: power at α_look, then T4's floors through versusBaseline; null bounds mean no look. */
  type Read = { status: 'POWERED' } | { status: 'UNDERPOWERED' | 'INDETERMINATE'; cause: string; reason: string };
  const readWindow = (c: Condition, w: Win, slip: number, rhoU: number, at: (alpha: number) => Versus, d: { multiple: number; se: number }): Read => {
    const pw = lookMultiple(c, w.a0, { R, G, slippagePct: slip, rho: rhoU, alpha: alphaLook });
    d.multiple = pw.multiple; d.se = pw.se;
    if (!(pw.multiple <= 1)) return { status: 'UNDERPOWERED', cause: 'power', reason: `power multiple ${fmt(pw.multiple)} > 1 at α_look ${fmt(alphaLook)}` };
    if (pw.days < R.minDays) return { status: 'UNDERPOWERED', cause: 'floor', reason: `under the day floor: ${pw.days} UTC day(s) < ${R.minDays} (REGISTERED.minDays)` };
    const v = at(alphaLook);
    if (v.B === 0) return { status: 'INDETERMINATE', cause: 'unreadable', reason: v.reason };
    if (v.days < R.minDays) return { status: 'UNDERPOWERED', cause: 'floor', reason: `under the day floor: ${v.days} scored UTC day(s) < ${R.minDays}` };
    if (v.nEff === null) return { status: 'INDETERMINATE', cause: 'unreadable', reason: v.reason };
    if (v.nEff < R.minNEff) return { status: 'UNDERPOWERED', cause: 'floor', reason: `n_eff ${fmt(v.nEff)} < ${R.minNEff} (REGISTERED.minNEff)` };
    if ((v.verdict !== 'PASS' && v.verdict !== 'FAIL') || ![v.lbE, v.ubE, v.lbDeltaE, v.ubDeltaE].every(Number.isFinite)) return { status: 'INDETERMINATE', cause: 'unreadable', reason: v.reason || 'a bound is undefined' };
    return { status: 'POWERED' };
  };
  /** versusBaseline of a window at α, memoized per α (the replicates are α-free, so every α reads one bootstrap). */
  const versusAt = (c: Condition, w: Win, slipOf: (coin: string) => number) => {
    const memo = new Map<number, Versus>();
    const cellT = w.a0.map(t1Of(c, slipOf)), randT = w.a1.map(t1Of(c, slipOf));
    return (alpha: number): Versus => {
      let v = memo.get(alpha);
      if (!v) { v = versusBaseline(cellT, randT, { ...vOpts, alpha }); memo.set(alpha, v); }
      return v;
    };
  };
  const rhoOf = (c: Condition): number | null => { const u = rho[`${tradedSide(c)}|${c.bracket.id}`]?.upper; return typeof u === 'number' && Number.isFinite(u) ? u : null; };

  const decisions = new Map<string, DecisionRecord[]>();
  const put = (cell: string, d: DecisionRecord): void => { const a = decisions.get(cell); if (a) a.push(d); else decisions.set(cell, [d]); };
  const demotedNow = new Map<string, DecisionRecord>();

  // R6: demotion of a promoted serving condition (never an incumbent). Only a fit-venue cell can hold one: the gate
  // promotes nowhere else, and step 7 refuses a serving condition its ledger did not promote.
  for (const cell of cells) {
    const key = cellKeyOf(cell.venue, cell.timeframe, cell.servedSide), srv = servingNow.get(key)!;
    if (srv.origin !== 'challenger') continue;
    const promo = promotion.get(srv.id)!, model = promo.model as PayoffModel;
    const w = windowOf(tradesOf(srv.id), dayOf(promo.timeMs) + 1);
    let d: DecisionRecord = { ...blank('KEEP', 'R6', null, key, srv, ''), window: w.bounds, model, servingId: srv.id };
    const slip = R.slippagePct[srv.scope.venue];
    if (typeof slip !== 'number') { put(key, { ...d, cause: 'unreadable', reason: `no registered slippage for ${srv.scope.venue}: the demotion checks could not run` }); continue; }
    const cellT = w.a0.map(t1Of(srv, () => slip));
    const ps = pathStatsOf(cellT, w.a0.map((t) => t.exitMs));
    const nLive = cellT.filter((t) => Number.isFinite(netE([t]).e)).length;
    let byPath = false, byLook = false;
    const why: string[] = [];
    if (nLive >= 1) {
      const q = pathQuantiles(model, nLive, { runs: G.mcRuns, seed: G.mcSeed, q: G.mcQuantile });
      d = { ...d, path: { n: nLive, maxLosingStreak: ps.maxLosingStreak, maxDrawdownR: ps.maxDrawdownR, quantile: G.mcQuantile, runs: G.mcRuns, streakQ: q.streak, drawdownQ: q.drawdownR } };
      byPath = ps.maxLosingStreak > q.streak || ps.maxDrawdownR > q.drawdownR;
      why.push(`(a) losing run ${ps.maxLosingStreak} vs its model's p${G.mcQuantile * 100} ${q.streak}, drawdown ${fmt(ps.maxDrawdownR)}R vs ${fmt(q.drawdownR)}R over ${nLive} trade(s)`);
    } else why.push('(a) no post-promotion trade');
    const rhoU = rhoOf(srv);
    if (w.bounds.eras.length > 1) why.push(`(b) not read: the post-promotion window spans ${w.bounds.eras.length} eras (pooled)`);
    else if (rhoU === null) why.push(`(b) not read: ρ̂ holds no ${tradedSide(srv)}|${srv.bracket.id}`);
    else if (w.a0.length === 0) why.push('(b) not read: no post-promotion trade');
    else {
      const pd = { multiple: NaN, se: NaN };
      const at = versusAt(srv, w, () => slip);
      const r = readWindow(srv, w, slip, rhoU, at, pd);
      d = { ...d, multiple: fin(pd.multiple), se: fin(pd.se) };
      if (r.status === 'POWERED') {
        const v = at(alphaLook);
        d = withV(d, v, alphaLook);
        byLook = v.ubE < 0 || v.ubDeltaE < 0;
        why.push(`(b) UB(E) ${fmt(v.ubE)}, UB(ΔE) ${fmt(v.ubDeltaE)} at α_look ${fmt(alphaLook)}${byLook ? ': a powered negative' : ''}`);
      } else why.push(`(b) not read: ${r.reason}`);
    }
    if (byPath || byLook) {
      const rule = byPath && byLook ? 'R6a+R6b' : byPath ? 'R6a' : 'R6b';
      const dem: DecisionRecord = { ...d, kind: 'DEMOTE', rule, reason: `demoted (${rule}); the incumbent serves again — ${why.join('; ')}` };
      put(key, dem);
      demotedNow.set(srv.id, dem);
      servingNow.set(key, condOf(cell.incumbentId));
      const a = demotions.get(srv.id) ?? [];
      a.push({ round: roundNo, toDay: w.bounds.toDay ?? dayOf(now) });
      demotions.set(srv.id, a);
    } else put(key, { ...d, reason: `kept — ${why.join('; ')}` });
  }

  // R1: the queue — every cell's challengers by first_run_id, then condition_id; the first maxChallengers are judged
  const queue = [...queuedIn.keys()].sort((a, b) => cmp(conds.get(a)!.firstRunId, conds.get(b)!.firstRunId) || cmp(a, b));
  const judged = queue.slice(0, G.maxChallengers), deferred = queue.slice(G.maxChallengers);
  const servingIds = new Set([...servingNow.values()].filter((c) => c.origin === 'challenger').map((c) => c.id));
  interface Look { c: Condition; key: string; w: Win; slip: number; charged: (coin: string) => number; sw: TradeRow[]; at: (alpha: number) => Versus; d: DecisionRecord }
  const looks: Look[] = [];
  for (const id of judged) {
    const c = condOf(id), key = queuedIn.get(id)!, parent = condOf(c.parentId as string);
    const scoped = cellKeyOf(c.scope.venue, c.scope.tf, c.scope.servedSide) === key;
    const diff = dialsDiffering(c, parent);
    const d0 = blank('REFUSED', 'R1', 'dials', key, c, '');
    if (!scoped || cellKeyOf(parent.scope.venue, parent.scope.tf, parent.scope.servedSide) !== key) { put(key, { ...d0, reason: `not in its cell ${key}: a challenger and its parent live in the cell they are queued in` }); continue; }
    if (diff.length !== 1) { put(key, { ...d0, reason: `${diff.length} dials differ from its parent ${parent.id} (${diff.join(', ') || 'none'}); exactly one of DIAL_ORDER may` }); continue; }
    const rq = (reason: string): DecisionRecord => ({ ...d0, cause: 're-queue', reason });
    if (retiredAt.has(id)) { put(key, rq(`retired in round ${retiredAt.get(id)}`)); continue; }
    const lastDemote = Math.max(-Infinity, ...(demotions.get(id) ?? []).map((x) => x.round));
    if (roundNo <= lastDemote + G.coolDownRounds) { put(key, { ...rq(`cooling down: demoted in round ${lastDemote}, out through round ${lastDemote + G.coolDownRounds}`), rule: 'R7' }); continue; }
    if (servingIds.has(id)) { put(key, rq('it serves a cell now')); continue; }
    const prior = looksOf.get(id) ?? 0;
    if (prior >= G.maxLooks) { put(key, { ...blank('RETIRED', 'R3', 'budget', key, c, `its ${prior} powered look(s) spent α ${G.alphaTotal}; no look is left`) }); continue; }
    if (!identifiable(c.scope.tf)) { put(key, blank('INDETERMINATE', 'R2', 'not_identifiable', key, c, `NOT_IDENTIFIABLE — ${c.scope.tf} decides once per UTC day, so ΔE ≡ 0 by construction; never promoted`)); continue; }
    const fresh = Math.max(-Infinity, ...(demotions.get(id) ?? []).map((x) => Math.max(dayOf(roundTime.get(x.round + G.coolDownRounds)!) + 1, x.toDay + 1)));
    const w = windowOf(tradesOf(id), fresh);
    const dw = { ...d0, window: w.bounds };
    const sc = scores.get(id);
    if (w.bounds.eras.length > 1 || (sc && sc.era !== null && w.bounds.eras.length === 1 && sc.era !== w.bounds.eras[0])) {
      put(key, { ...dw, kind: 'INDETERMINATE', rule: 'R2', cause: 'pooled', reason: `INDETERMINATE (pooled): the window spans eras ${[...new Set([...w.bounds.eras, ...(sc?.era ? [sc.era] : [])])].sort(cmp).join(', ')}` }); continue;
    }
    if (!sc) { put(key, { ...dw, kind: 'INDETERMINATE', rule: 'R2', cause: 'no_score', reason: 'no score row for it in the input' }); continue; }
    const slip = R.slippagePct[c.scope.venue];
    if (typeof slip !== 'number') { put(key, { ...dw, kind: 'INDETERMINATE', rule: 'R2', cause: 'unreadable', reason: `no registered slippage for ${c.scope.venue}` }); continue; }
    const rhoU = rhoOf(c);
    if (rhoU === null) { put(key, { ...dw, kind: 'INDETERMINATE', rule: 'R2', cause: 'unreadable', reason: `ρ̂ holds no ${tradedSide(c)}|${c.bracket.id}` }); continue; }
    // Ruling Q2: every coin the promotion test would charge (both arms, and the serving comparison over the same UTC
    // days) has a measured spread, or the look is INDETERMINATE (spread) before any α is spent.
    const srvNow = servingNow.get(key)!, venue = c.scope.venue;
    const sw = tradesOf(srvNow.id).filter((t) => t.arm === 0 && w.bounds.fromDay !== null && dayOf(t.entryMs) >= w.bounds.fromDay && dayOf(t.entryMs) <= (w.bounds.toDay as number));
    const coins = [...new Set([...w.a0, ...w.a1, ...sw].map((t) => t.coin))].sort(cmp);
    const missing = coins.filter((coin) => !spread.has(`${venue}|${coin}`));
    if (missing.length > 0) {
      put(key, { ...dw, kind: 'INDETERMINATE', rule: 'R5', cause: 'spread', reason: `INDETERMINATE (spread): no measured spread for ${missing.map((coin) => `${venue}|${coin}`).join(', ')} in the table (${sp.instrument}); never promoted` });
      continue;
    }
    const charged = (coin: string): number => Math.max(slip, spread.get(`${venue}|${coin}`) as number);
    const chargedPct = Object.fromEntries(coins.map((coin) => [coin, charged(coin)]));
    const pd = { multiple: NaN, se: NaN };
    const at = versusAt(c, w, charged);
    const r = readWindow(c, w, slip, rhoU, at, pd);
    const dr = { ...dw, multiple: fin(pd.multiple), se: fin(pd.se), chargedPct };
    if (r.status !== 'POWERED') { put(key, { ...dr, kind: r.status, rule: 'R2', cause: r.cause, reason: r.reason }); continue; }
    looks.push({ c, key, w, slip, charged, sw, at, d: dr });
  }
  const byQueue = (a: string, b: string): number => cmp(conds.get(a)!.firstRunId, conds.get(b)!.firstRunId) || cmp(a, b);
  const checkList = [...checkQueued.keys()].sort(byQueue);
  for (const id of checkList) {
    const c = condOf(id), key = checkQueued.get(id)!;
    put(key, blank('REFUSED', 'R1', 'fit_venue', key, c, `a ${c.scope.venue} cell is a check venue: the gate looks, promotes and demotes on ${G.fitVenue} cells only (PREREGISTRATION-PROCEDURE §4e); no look, no α`));
  }
  for (const id of deferred) put(queuedIn.get(id)!, blank('DEFERRED', 'R1', 'cap', queuedIn.get(id)!, condOf(id), `the round judges ${G.maxChallengers} challengers (first_run_id, condition_id); deferred to a later round`));

  // R4 + R5: Holm over the powered looks, then each look's decision at its Holm-adjusted α
  const pass = (v: Versus): boolean => v.verdict === 'PASS' && v.lbE > 0 && v.lbDeltaE > 0;
  const byId = new Map(looks.map((l) => [l.c.id, l] as const));
  const holm = holmSteps([...byId.keys()], alphaLook, (id, alpha) => pass(byId.get(id)!.at(alpha)));
  const lookLog: RoundRecord['looks'] = [];
  const candidates = new Map<string, Array<{ l: Look; d: DecisionRecord; e: number }>>();
  const settled: Array<{ l: Look; d: DecisionRecord }> = [];
  for (const id of [...byId.keys()].sort(cmp)) {
    const l = byId.get(id)!, alpha = holm.finalAlpha.get(id)!, v = l.at(alpha);
    const look = (looksOf.get(id) ?? 0) + 1;
    lookLog.push({ conditionId: id, look, alphaTested: alpha });
    let d: DecisionRecord = { ...withV(l.d, v, alpha), look, looks: look, rule: 'R5', cause: null };
    if (pass(v)) {
      const srv = servingNow.get(l.key)!;
      const ce = netE(l.w.a0.map(t1Of(l.c, l.charged)));
      const sEras = new Set(l.sw.map((t) => t.era));
      const se = sEras.size > 1 ? NaN : netE(l.sw.map(t1Of(srv, l.charged))).e;
      d = { ...d, servingId: srv.id, servingE: fin(se) };
      // The model is registered on T4's cost basis, the basis of the stored net R the demotion path is read on.
      const reg = netE(l.w.a0.map(t1Of(l.c, () => l.slip)));
      const model: PayoffModel = { p: reg.p, k: kOf(l.c.bracket), c: reg.cMean };
      if (!Number.isFinite(se)) { settled.push({ l, d: { ...d, kind: 'NO_DECISION', reason: `the serving condition's point E over the same days is undefined (${sEras.size > 1 ? 'pooled eras' : 'no scored trade'}); no promotion` } }); continue; }
      if (!(ce.e > se)) { settled.push({ l, d: { ...d, kind: 'NO_DECISION', reason: `LB(E) and LB(ΔE) > 0, but its point E ${fmt(ce.e)} is not above the serving condition's ${fmt(se)}: the serving condition keeps the cell` } }); continue; }
      if (!Number.isFinite(model.p) || !Number.isFinite(model.c)) { settled.push({ l, d: { ...d, kind: 'NO_DECISION', reason: 'no payoff model can be registered (no decided trade)' } }); continue; }
      const a = candidates.get(l.key) ?? [];
      a.push({ l, d: { ...d, model }, e: ce.e });
      candidates.set(l.key, a);
      continue;
    }
    const negative = v.ubE < 0 || v.ubDeltaE < 0;
    settled.push({ l, d: { ...d, kind: negative ? 'FAILED_LOOK' : 'NO_DECISION', reason: negative ? `a powered negative: UB(E) ${fmt(v.ubE)}, UB(ΔE) ${fmt(v.ubDeltaE)} at α ${fmt(alpha)}` : `LB(E) ${fmt(v.lbE)}, LB(ΔE) ${fmt(v.lbDeltaE)} at α ${fmt(alpha)}: not both above 0` } });
  }
  const promotedIn = new Map<string, DecisionRecord>();
  for (const [key, cs] of [...candidates.entries()].sort(([a], [b]) => cmp(a, b))) {
    cs.sort((x, y) => y.e - x.e || cmp(x.l.c.id, y.l.c.id));
    const [win, ...rest] = cs;
    const p: DecisionRecord = { ...win.d, kind: 'PROMOTE', reason: `LB(E) ${fmt(win.d.lbE)} > 0, LB(ΔE) ${fmt(win.d.lbDeltaE)} > 0 at α ${fmt(win.d.alphaTested)}, point E ${fmt(win.e)} > the serving condition's ${fmt(win.d.servingE)}; model (p ${fmt(win.d.model!.p)}, k ${fmt(win.d.model!.k)}, c ${fmt(win.d.model!.c)}) registered` };
    promotedIn.set(key, p);
    settled.push({ l: win.l, d: p });
    for (const r of rest) settled.push({ l: r.l, d: { ...r.d, kind: 'NO_DECISION', model: null, reason: `cleared, but the cell promotes ${win.l.c.id}, whose point E ${fmt(win.e)} is higher` } });
  }
  for (const s of settled) {
    put(s.l.key, s.d);
    if (s.d.kind !== 'PROMOTE' && s.d.look === G.maxLooks) put(s.l.key, { ...s.d, kind: 'RETIRED', rule: 'R3', cause: 'budget', reason: `${G.maxLooks} powered looks without a promotion: α ${G.alphaTotal} spent` });
  }

  // R8: one CELL record per cell, then the ROUND record
  const ledger: GateRecord[] = [], all: DecisionRecord[] = [], roundCounts = zeroCounts();
  const kindOrder = (k: DecisionKind): number => DECISION_KINDS.indexOf(k);
  const qIndex = new Map([...queue, ...checkList].map((id, i) => [id, i] as const));
  for (const cell of cells) {
    const key = cellKeyOf(cell.venue, cell.timeframe, cell.servedSide);
    const ds = (decisions.get(key) ?? []).sort((a, b) => {
      const sa = a.kind === 'DEMOTE' || a.kind === 'KEEP' ? -1 : qIndex.get(a.conditionId)!, sb = b.kind === 'DEMOTE' || b.kind === 'KEEP' ? -1 : qIndex.get(b.conditionId)!;
      return sa - sb || (a.kind === 'RETIRED' ? 1 : 0) - (b.kind === 'RETIRED' ? 1 : 0) || kindOrder(a.kind) - kindOrder(b.kind);
    });
    const counts = zeroCounts();
    for (const d of ds) { counts[d.kind]++; roundCounts[d.kind]++; }
    const before: Serving = { origin: condOf(cell.servingId).origin, conditionId: cell.servingId };
    const promoted = promotedIn.get(key) ?? null;
    const after = promoted ? condOf(promoted.conditionId) : servingNow.get(key)!;
    const servingAfter: Serving = { origin: after.origin, conditionId: after.id };
    const demoted = ds.find((d) => d.kind === 'DEMOTE')?.conditionId ?? null;
    const ch = ds.filter((d) => d.kind !== 'DEMOTE' && d.kind !== 'KEEP');
    const outcome: CellRecord['outcome'] = cell.venue !== G.fitVenue ? 'CHECK_VENUE' : promoted ? 'PROMOTED' : cell.challengerIds.length === 0 ? 'NO_CHALLENGER' : 'NONE_CLEARED';
    const serves = servingAfter.origin === 'incumbent' ? `the incumbent ${servingAfter.conditionId} is still serving` : `${servingAfter.conditionId} (promoted) is still serving`;
    const tally = DECISION_KINDS.filter((k) => k !== 'DEMOTE' && k !== 'KEEP' && ch.some((d) => d.kind === k)).map((k) => `${k} ${ch.filter((d) => d.kind === k).length}`).join(', ');
    const dem = demoted ? `demoted ${demoted} (${ds.find((d) => d.kind === 'DEMOTE')!.rule}); ` : '';
    const why = outcome === 'CHECK_VENUE' ? `check venue (§4e): the gate looks, promotes and demotes on ${G.fitVenue} cells only; ${ch.length ? `${ch.length} challenger(s) REFUSED (fit venue)` : 'no challenger'}; ${serves}`
      : outcome === 'PROMOTED' ? `${dem}promoted ${promoted!.conditionId} over ${(promoted!.servingId)}`
      : outcome === 'NO_CHALLENGER' ? `${dem}none cleared: no challenger; ${serves}`
        : `${dem}none cleared: every challenger ${tally}; ${serves}`;
    ledger.push(...ds);
    all.push(...ds);
    ledger.push({ ...base, kind: 'CELL', cell: key, incumbentId: cell.incumbentId, servingBefore: before, servingAfter, promoted: promoted?.conditionId ?? null, demoted, outcome, counts, why });
  }
  ledger.push({
    ...base, kind: 'ROUND', t4: G.t4RegistrationSha, rhoSha256: rhoSha, cells: cells.length, counts: roundCounts, fitVenue: G.fitVenue,
    spreads: { instrument: sp.instrument, window: { fromMs: spw.fromMs, toMs: spw.toMs }, rows: spread.size },
    alphaTotal: G.alphaTotal, maxLooks: G.maxLooks, alphaLook, holm: holm.steps, looks: lookLog, alphaSpent: lookLog.length * alphaLook,
  });
  return { verdict: 'DECIDED', reason: '', decisions: all, ledger };
}

// ── the token ───────────────────────────────────────────────────────────────────────────────────────────────────
/** CONDITION_GATE_VERDICT=DECIDED (exit 0) only when the round judged at least one fit-venue cell; otherwise INDETERMINATE
 *  (exit 3), and nothing is recorded. The line carries every decision kind's count and the round's α ledger. */
export function gateTokenOf(r: GateResult): { line: string; code: number } {
  const round = r.ledger.find((x): x is RoundRecord => x.kind === 'ROUND');
  const cellRecs = r.ledger.filter((x): x is CellRecord => x.kind === 'CELL');
  const cells = cellRecs.filter((x) => x.outcome !== 'CHECK_VENUE').length, checks = cellRecs.length - cells;
  if (r.verdict !== 'DECIDED' || round === undefined || cells < 1) return { line: `${TOKEN}=INDETERMINATE — ${r.reason || 'no cell judged'}; nothing recorded`, code: 3 };
  const counts = DECISION_KINDS.map((k) => `${k}=${round.counts[k]}`).join(' ');
  const holm = round.holm.map((s) => `K${s.k}@${+s.alpha.toFixed(6)}:${s.passed.length}/${s.tested.length}`).join(',') || 'none';
  return { line: `${TOKEN}=DECIDED — round=${round.round} cells=${cells} check_cells=${checks} ${counts} looks=${round.looks.length} alpha_look=${+round.alphaLook.toFixed(6)} alpha_spent=${+round.alphaSpent.toFixed(6)} holm=${holm}`, code: 0 };
}
