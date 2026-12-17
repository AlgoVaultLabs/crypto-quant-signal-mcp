// expectancy/loop/loop-cells.ts — AOE-LIVE-LOOP-W1: the loop's projections. Cells, queue, gate input, diagnosis,
// challenge state, counts and page keys, each from what is stored.
//
// PURE: no I/O, no clock, and no statistic. A number here is either a stored score row's own or a count of records.
//   cells       the newest recorded T8 frame (evolve-rounds.ts) on the gate's fit venue, then the same (timeframe, side,
//               bracket) on every other live venue as check cells.
//   ledger      what the gate's own records say serves, is retired or cools down: the facts gateRound itself checks.
//   queue       a cell's challengers in aoe_conditions, less those the ledger shows retired, serving or cooling down. The
//               gate would refuse such a row by name, but only after it took one of the round's few slots.
//   replay set  each queued challenger, its cell's serving condition, every promoted condition; no other.
import { servingIdOf, type RouterOptions } from '../../../lib/aoe-router.js';
import type { Registered } from '../bench/bench-spec.js';
import type { RoundQueue } from '../evolve/evolve-queue.js';
import { EVOLVE_REGISTERED } from '../evolve/evolve-spec.js';
import { cellKeyOf, type GateInput, type GateRecord, type ScoreIn, type Serving, type SpreadTable } from '../gate/gate-round.js';
import { cellInOf, conditionInOf } from '../gate/gate-self-test.js';
import type { GateRegistered } from '../gate/gate-spec.js';
import type { ScoreRow, WritePlan } from '../registry/registry-live.js';
import { LIVE_VENUES, incumbentOf, type Condition } from '../registry/registry-spec.js';
import type { Proposal } from '../route/route-propose.js';
import { LOOP_RULES, type CellDiagnosis, type Challenge, type CountInput, type Unqueued } from './loop-spec.js';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const scopeKey = (c: Condition): string => cellKeyOf(c.scope.venue, c.scope.tf, c.scope.servedSide);
/** An id as a page and a log line show it. */
export const shortId = (id: string): string => id.slice(0, 12);

// ── the cells ───────────────────────────────────────────────────────────────────────────────────────────────────────
export interface LoopCell { key: string; incumbent: Condition; /** A gate cell (the fit venue's); otherwise a check cell. */ gate: boolean }
/** The frame's gate cells in frame order, then their check cells. Throws when a frame row is not its own incumbent. */
export function cellsOf(frame: RoundQueue, G: GateRegistered): LoopCell[] {
  const at = (venue: string): LoopCell[] => frame.frame.map((f) => {
    const incumbent = incumbentOf(venue, f.tf, f.servedSide, f.bracket);
    return { key: scopeKey(incumbent), incumbent, gate: venue === G.fitVenue };
  });
  const gates = at(G.fitVenue);
  frame.frame.forEach((f, i) => {
    const want = gates[i].incumbent.id;
    if (f.venue !== G.fitVenue || want !== f.incumbentId) throw new Error(`frame round ${frame.round}: ${f.venue}|${f.tf}|${f.servedSide} names ${f.incumbentId}, not the ${G.fitVenue} incumbent of ${f.bracket} (${want})`);
  });
  return [...gates, ...LIVE_VENUES.filter((v) => v !== G.fitVenue).flatMap(at)];
}

// ── the gate's ledger, as the next round finds it ─────────────────────────────────────────────────────────────────────
export interface LedgerState {
  /** Rounds recorded, and the last one's time (null: none). */
  rounds: number; lastMs: number | null;
  serving: Map<string, Serving>;
  retired: Map<string, number>;
  /** A demoted condition's last round out (T7's R7). */
  outThrough: Map<string, number>;
}
export function ledgerStateOf(ledger: readonly GateRecord[], G: GateRegistered): LedgerState {
  const s: LedgerState = { rounds: 0, lastMs: null, serving: new Map(), retired: new Map(), outThrough: new Map() };
  const servedAt = new Map<string, number>();
  for (const r of ledger) {
    if (r.kind === 'ROUND') {
      if (r.round > s.rounds) { s.rounds = r.round; s.lastMs = r.timeMs; }
    } else if (r.kind === 'CELL') {
      if (r.round > (servedAt.get(r.cell) ?? 0)) { servedAt.set(r.cell, r.round); s.serving.set(r.cell, r.servingAfter); }
    } else if (r.kind === 'RETIRED') {
      s.retired.set(r.conditionId, Math.min(s.retired.get(r.conditionId) ?? Infinity, r.round));
    } else if (r.kind === 'DEMOTE') {
      s.outThrough.set(r.conditionId, Math.max(s.outThrough.get(r.conditionId) ?? 0, r.round + G.coolDownRounds));
    }
  }
  return s;
}

/** Why a challenger may not be queued for `round`, or null: the one predicate of the queue and of the challenge state. */
export function outOf(id: string, s: LedgerState, round: number): string | null {
  if (s.retired.has(id)) return `retired in round ${s.retired.get(id)}`;
  for (const [cell, v] of s.serving) if (v.origin === 'challenger' && v.conditionId === id) return `it serves ${cell}`;
  if (round <= (s.outThrough.get(id) ?? 0)) return `cooling down through round ${s.outThrough.get(id)}`;
  return null;
}

// ── the queue ───────────────────────────────────────────────────────────────────────────────────────────────────────
export interface CellPlan extends LoopCell { serving: Condition; challengers: Condition[]; /** The queued challengers' own parents. */ parents: Condition[] }
export interface QueuePlan { cells: CellPlan[]; unqueued: Unqueued[] }

/** A challenger's parent: a stored challenger, or the incumbent it was bred from (T8 changes neither shape nor hold). */
function parentOf(c: Condition, byId: ReadonlyMap<string, Condition>): Condition | null {
  const inc = incumbentOf(c.scope.venue, c.scope.tf, c.scope.servedSide, c.bracket.id);
  return byId.get(c.parentId!) ?? (inc.id === c.parentId ? inc : null);
}

/** Each cell's serving condition (the ledger's last servingAfter, else the incumbent) and its queued challengers. */
export function queuePlanOf(cells: readonly LoopCell[], challengers: readonly Condition[], s: LedgerState, round: number): QueuePlan {
  const byId = new Map(challengers.map((c) => [c.id, c] as const)), keys = new Set(cells.map((c) => c.key));
  const unqueued: Unqueued[] = challengers.filter((c) => !keys.has(scopeKey(c))).map((c) => ({ conditionId: c.id, cell: scopeKey(c), why: 'no cell of the frame holds it' }));
  const plans = cells.map((cell): CellPlan => {
    const last = s.serving.get(cell.key);
    const serving = last?.origin === 'challenger' ? byId.get(last.conditionId) : cell.incumbent;
    if (serving === undefined) throw new Error(`cell ${cell.key}: the ledger serves ${last!.conditionId}, which aoe_conditions does not hold`);
    const queued: Condition[] = [], parents = new Map<string, Condition>();
    for (const c of challengers.filter((x) => scopeKey(x) === cell.key).sort((a, b) => cmp(a.id, b.id))) {
      const parent = parentOf(c, byId);
      const why = outOf(c.id, s, round) ?? (parent === null ? `its parent ${shortId(c.parentId!)} is neither a stored challenger nor its bracket's incumbent` : null);
      if (why !== null) { unqueued.push({ conditionId: c.id, cell: cell.key, why }); continue; }
      queued.push(c);
      parents.set(parent!.id, parent!);
    }
    return { ...cell, serving, challengers: queued, parents: [...parents.values()] };
  });
  return { cells: plans, unqueued };
}

/** Each queued challenger, its cell's serving condition and every promoted condition, once, by id. */
export function replaySetOf(p: QueuePlan): Condition[] {
  const out = new Map<string, Condition>();
  for (const c of p.cells) {
    if (c.challengers.length > 0 || c.serving.origin === 'challenger') out.set(c.serving.id, c.serving);
    for (const x of c.challengers) out.set(x.id, x);
  }
  return [...out.values()].sort((a, b) => cmp(a.id, b.id));
}

/** T7 §4.4: a promotion compares the challenger with its serving condition over the same days. Where the run holds no READ
 *  window of the serving condition, the challenger waits, named, and takes no slot. */
export function holdOut(p: QueuePlan, scores: ReadonlyMap<string, ScoreRow>): QueuePlan {
  const unqueued = [...p.unqueued];
  const cells = p.cells.map((c) => {
    const status = scores.get(c.serving.id)?.status;
    if (c.challengers.length === 0 || status === 'READ') return c;
    for (const x of c.challengers) unqueued.push({ conditionId: x.id, cell: c.key, why: `its serving condition ${shortId(c.serving.id)} has no READ window in this run (${status ?? 'no row'})` });
    return { ...c, challengers: [], parents: [] };
  });
  return { cells, unqueued };
}

// ── the replay ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** The fields on which a replayed score row differs from the stored one, `pending` aside: the nightly's cursor opens a
 *  moment after its clock, so its pending count may hold a call the replay, cut at that clock, does not. */
export function scoreDiff(stored: ScoreRow, replayed: ScoreRow): string[] {
  const a = stored as unknown as Record<string, unknown>, b = replayed as unknown as Record<string, unknown>;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => k !== 'pending' && !Object.is(a[k], b[k])).sort(cmp);
}

// ── the gate's input ────────────────────────────────────────────────────────────────────────────────────────────────
export interface InputParts {
  round: number; timeMs: number; rho: string; plan: QueuePlan; items: WritePlan['items'];
  /** Every aoe_conditions row's first_run_id. */
  firstRun: ReadonlyMap<string, string>;
  spreads: SpreadTable; ledger: GateRecord[];
}
const scoreInOf = (s: ScoreRow): ScoreIn => ({ conditionId: s.conditionId, era: s.era, n: s.n, nEff: s.nEff, days: s.days, maxLosingStreak: s.maxLosingStreak, maxDrawdownR: s.maxDrawdownR });
/** gateRound's input, in one order whatever order its parts came in, so equal parts give equal bytes. */
export function gateInputOf(p: InputParts): GateInput {
  const conds = new Map<string, Condition>(), judged = new Set(replaySetOf(p.plan).map((c) => c.id));
  for (const c of p.plan.cells) for (const x of [c.incumbent, c.serving, ...c.challengers, ...c.parents]) conds.set(x.id, x);
  const firstRunOf = (id: string): string => {
    const r = p.firstRun.get(id);
    if (r === undefined) throw new Error(`condition ${id} has no row in aoe_conditions`);
    return r;
  };
  const items = p.items.filter((it) => judged.has(it.score.conditionId)).sort((a, b) => cmp(a.score.conditionId, b.score.conditionId));
  return {
    round: p.round, timeMs: p.timeMs, rho: p.rho,
    conditions: [...conds.values()].sort((a, b) => cmp(a.id, b.id)).map((c) => conditionInOf(c, firstRunOf(c.id))),
    cells: p.plan.cells.map((c) => cellInOf(c.incumbent, c.serving.id, c.challengers.map((x) => x.id))),
    trades: items.flatMap((it) => it.trades), scores: items.map((it) => scoreInOf(it.score)), ledger: p.ledger, spreads: p.spreads,
  };
}

// ── diagnose ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** One cell from its serving condition's stored row. The bounds are the row's own, at T4's α. */
export function diagnoseOf(cell: LoopCell, servesId: string, row: ScoreRow | undefined, R: Registered, router: RouterOptions = {}): CellDiagnosis {
  const { venue, tf, servedSide } = cell.incumbent.scope, days = row?.days ?? null;
  const base = {
    cell: cell.key, gateServes: servesId, serverServes: servingIdOf({ venue, timeframe: tf, servedSide, incumbentId: cell.incumbent.id }, router),
    status: row?.status ?? ('NO_ROW' as const), multiple: row?.powerMultiple ?? null, reason: row?.reason ?? 'the run holds no score row for it', days, payoff: null,
    degrading: days !== null && days >= EVOLVE_REGISTERED.degradeDays + R.minDays ? ('READABLE' as const) : ('NOT_READABLE' as const),
  };
  // A READ row carries finite bounds (registry-score.ts); one without them is read as nothing, never as calm.
  if (row === undefined || row.status !== 'READ' || row.ubE === null || row.ubDeltaE === null) return { ...base, state: 'NOT_READ' };
  if (row.ubE < 0) return { ...base, state: 'FAILING', payoff: row.ubDeltaE < 0 ? 'side' : 'bracket and fees' };
  return { ...base, state: 'STABLE' };
}

// ── challenge ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** Whether T8's round would say anything new, from the ledger after the round: it is deterministic on a fixed bench, so
 *  only a new parent (a cell that no longer serves its frame incumbent) or an empty queue asks for another. */
export function challengeOf(cells: readonly LoopCell[], challengers: readonly Condition[], after: LedgerState): Challenge {
  const gates = cells.filter((c) => c.gate), keys = new Set(gates.map((c) => c.key));
  const changed = gates.flatMap((c) => {
    const conditionId = after.serving.get(c.key)?.conditionId ?? c.incumbent.id;
    return conditionId === c.incumbent.id ? [] : [{ cell: c.key, conditionId }];
  });
  const live = challengers.filter((c) => keys.has(scopeKey(c)) && outOf(c.id, after, after.rounds + 1) === null).map((c) => c.id).sort(cmp);
  return { state: changed.length > 0 ? 'DUE' : live.length === 0 ? 'EMPTY' : 'UNCHANGED', live, changed };
}

// ── the cycle's inputs and its page keys ────────────────────────────────────────────────────────────────────────────
/** The newest raw_input_capture result as the wrapper passes it, `VERDICT@ISO-8601Z`; green only on PASS inside the age. */
export function captureInputOf(raw: string, nowMs: number): CountInput {
  const m = /^(PASS|FAIL|INDETERMINATE)@(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)$/.exec(raw), at = m === null ? NaN : Date.parse(m[2]);
  const red = (why: string): CountInput => ({ name: 'capture', green: false, why });
  if (m === null || !Number.isFinite(at)) return red(raw === '' ? 'no raw_input_capture result was passed in' : `raw_input_capture result ${JSON.stringify(raw)} is not VERDICT@time`);
  if (m[1] !== 'PASS') return red(`raw_input_capture ${m[1]} at ${m[2]}`);
  if (!(nowMs - at >= 0 && nowMs - at <= LOOP_RULES.maxCaptureAgeMs)) return red(`raw_input_capture PASS at ${m[2]} is not within the last ${LOOP_RULES.maxCaptureAgeMs / 3_600_000} h`);
  return { name: 'capture', green: true, why: `raw_input_capture PASS at ${m[2]}` };
}
/** Green when the run scored every registered condition: one that failed leaves no row (registry-nightly.ts). */
export function nightlyInputOf(runId: string, registered: Iterable<string>, scores: ReadonlyMap<string, ScoreRow>): CountInput {
  const lack = [...registered].filter((id) => !scores.has(id)).sort(cmp);
  return { name: 'nightly', green: lack.length === 0, why: lack.length === 0 ? `${runId} scored every registered condition` : `${runId} left ${lack.length} registered condition(s) unscored (first: ${shortId(lack[0])})` };
}
export const countsOf = (inputs: readonly CountInput[]): boolean => inputs.length === 3 && inputs.every((i) => i.green);

/** The keys of what a human must act on, sorted: each names its cell and the condition. */
export function actionsOf(decided: readonly GateRecord[], challenge: Challenge, proposal: Proposal | null): string[] {
  const out: string[] = [];
  for (const r of decided) if (r.kind === 'PROMOTE' || r.kind === 'DEMOTE') out.push(`${r.kind}:${r.cell}:${shortId(r.conditionId)}`);
  if (challenge.state === 'DUE') for (const c of challenge.changed) out.push(`DUE:${c.cell}:${shortId(c.conditionId)}`);
  if (challenge.state === 'EMPTY') out.push('EMPTY');
  for (const c of proposal?.changes ?? []) out.push(`PROPOSED:${c.cell}:${shortId(c.to)}`);
  return [...new Set(out)].sort(cmp);
}
