// expectancy/evolve/evolve-round.ts — AOE-CONDITION-EVOLVE-W1 design items 3–5: the generator, one round, the token.
//
// PURE: the gate cells (evolve-frame.ts), each with its serving condition's bench window and the bench pre-scores of
// the challengers its dials allow, → one round record and at most EVOLVE_REGISTERED.maxQueued queued challengers.
//   proposals  from the dial the diagnosis attributes, one dial from the cell's serving condition (gate R1):
//                sideRule → the other SIDE_RULES value; floor → each other FLOORS value — queueable;
//                regime, bracket → HELD with the reason, never queued, never pre-scored.
//   screen     the pre-score is READ (T4's floors met), and its bench point E (expectancy.ts `netE` of its arm-0
//              trades) is above the parent's over the same UTC days (the gate's R5 comparison), strictly.
//   rank       by the pre-score's LB(ΔE) (its own same-bracket random arm), ties by condition_id; at most one per
//              cell; the top maxQueued minus the challengers still pending in the gate's queue.
//   bench only a window or a pre-score that reads past EVOLVE_REGISTERED.windowEndMs refuses the round.
// EVOLVE_ROUND_VERDICT=RECORDED|INDETERMINATE (exit 0 | 3). RECORDED with 0 queued names why; one that names nothing
// is INDETERMINATE.
import { cellKeyOf, dialsDiffering } from '../gate/gate-round.js';
import { FLOORS, SIDE_RULES, conditionOf, type Condition, type Dials } from '../registry/registry-spec.js';
import { REGIME_LABELS } from '../ceiling/ceiling-spec.js';
import { diagnose, type DiagData, type DiagOpts, type Diagnosis } from './evolve-diag.js';
import type { GateCell } from './evolve-frame.js';
import { TOKEN, roundRunIdOf, type EvolveRegistered, type ReadingName } from './evolve-spec.js';

const DAY_MS = 86_400_000;

/** One challenger's bench pre-score: the registry's eval row (registry-lean.ts `leanEval`), its arm-0 E and day range,
 *  and its parent's E over that range. */
export interface PreScore {
  conditionId: string;
  status: string; reason: string; lbDeltaE: number; deltaE: number; e: number; records: number;
  /** netE(its arm-0 trades).e and netE(the parent's arm-0 trades entered on [firstDay, lastDay]).e. */
  armE: number; parentE: number;
  firstDay: number | null; lastDay: number | null;
  /** The latest instant its records read (the last exit). */
  lastMs: number;
}
export interface RoundCellIn { cell: GateCell; data: DiagData; prescores: PreScore[] }
export interface RoundIn { round: number; nowMs: number; cells: RoundCellIn[]; pending: readonly string[] }
/** T4's bootstrap and floors (B, boot seed, minNEff, minDays); the rest of the diagnoser's options are registered here. */
export interface RoundOpts { E: EvolveRegistered; diag: Pick<DiagOpts, 'B' | 'seed' | 'minNEff' | 'minDays'> }

export type Disposition = 'QUEUED' | 'SCREENED_OUT' | 'HELD';
export interface CandidateRecord { conditionId: string | null; dial: string; value: string | number | null; disposition: Disposition; reason: string; prescore: PreScore | null }
export interface CellRecord {
  venue: string; tf: string; servedSide: string; bracket: string; incumbentId: string;
  diagnosis: Diagnosis; candidates: CandidateRecord[];
}
export interface QueuedRow {
  conditionId: string; parentId: string; venue: string; tf: string; servedSide: 'long' | 'short'; bracket: string;
  dial: 'sideRule' | 'floor'; sideRule: string; regime: string; floor: number;
}
export interface RoundResult { verdict: 'RECORDED' | 'INDETERMINATE'; reason: string; round: number; runId: string; cells: CellRecord[]; queue: QueuedRow[] }

/** Why a regime or bracket challenger is never queued (design item 3). */
export const HELD_REASON: Readonly<Record<'regime' | 'bracket', string>> = Object.freeze({
  regime: 'HELD — regime: a regime filter is sealed until 2027-06-16, and the bench skeleton carries no served label',
  bracket: 'HELD — shape or hold: a winner would return a bracket to callers (an Extra gate)',
});

/** The queueable challengers and the held dials the attribution names, one dial from `parent`. */
export function proposalsOf(parent: Condition, attribution: ReadingName | null): { queueable: Array<{ c: Condition; dial: 'sideRule' | 'floor'; value: string | number }>; held: Array<{ dial: string; reason: string }> } {
  const one = (o: Partial<Dials>): Condition => conditionOf(parent.scope, { ...parent.dials, ...o }, 'challenger', parent.id);
  if (attribution === 'side') {
    return { queueable: SIDE_RULES.filter((s) => s !== parent.dials.sideRule).map((s) => ({ c: one({ sideRule: s }), dial: 'sideRule' as const, value: s })), held: [] };
  }
  if (attribution === 'input') {
    return { queueable: FLOORS.filter((f) => f !== parent.dials.floor).map((f) => ({ c: one({ floor: f }), dial: 'floor' as const, value: f })), held: [] };
  }
  if (attribution === 'regime') return { queueable: [], held: [{ dial: 'regime', reason: HELD_REASON.regime }] };
  if (attribution === 'bracket') return { queueable: [], held: [{ dial: 'shape, holdH', reason: HELD_REASON.bracket }] };
  return { queueable: [], held: [] };
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const named = (x: unknown): boolean => typeof x === 'string' && x !== '';

/** One round. Every refusal is the round's: INDETERMINATE, nothing queued. */
export function evolveRound(input: RoundIn, o: RoundOpts): RoundResult {
  const E = o.E;
  const runId = Number.isInteger(input?.round) && input.round >= 1 && input.round <= 9999 ? roundRunIdOf(input.round) : '';
  const refuse = (reason: string): RoundResult => ({ verdict: 'INDETERMINATE', reason, round: input?.round, runId, cells: [], queue: [] });
  if (runId === '') return refuse(`round ${String(input?.round)} is not a whole number in 1..9999`);
  if (!(Number.isInteger(input.nowMs) && input.nowMs > 0)) return refuse('nowMs is not an epoch-ms instant');
  if (!Array.isArray(input.cells) || !Array.isArray(input.pending)) return refuse('cells or pending is not an array');
  const pending = new Set(input.pending);
  if (pending.size > E.maxQueued) return refuse(`${pending.size} challengers pending, above the gate's ${E.maxQueued} a round`);

  // bench only, before anything is read
  for (const x of input.cells) {
    const late = [x.data.lastMs, ...x.prescores.map((p) => p.lastMs)].find((t) => !(Number.isFinite(t) && t <= E.windowEndMs));
    if (late !== undefined) return refuse(`a row reading ${Number.isFinite(late) ? new Date(late).toISOString() : String(late)} reached the generator: it reads bench history only (≤ ${new Date(E.windowEndMs).toISOString()})`);
  }
  const cells = [...input.cells].sort((a, b) => cmp(cellKeyOf(a.cell.venue, a.cell.tf, a.cell.servedSide), cellKeyOf(b.cell.venue, b.cell.tf, b.cell.servedSide)));
  const seen = new Set<string>();
  for (const x of cells) {
    const k = cellKeyOf(x.cell.venue, x.cell.tf, x.cell.servedSide);
    if (x.cell.venue !== E.fitVenue) return refuse(`cell ${k}: the generator proposes on ${E.fitVenue} cells only (the gate's fit venue)`);
    if (seen.has(k)) return refuse(`cell ${k} twice`);
    seen.add(k);
    if (x.cell.incumbent.origin !== 'incumbent' || cellKeyOf(x.cell.incumbent.scope.venue, x.cell.incumbent.scope.tf, x.cell.incumbent.scope.servedSide) !== k) {
      return refuse(`cell ${k}: its serving condition ${x.cell.incumbent.id} is not an incumbent of the cell`);
    }
  }

  const records: CellRecord[] = [];
  const best: Array<{ q: QueuedRow; lb: number; rec: CandidateRecord }> = [];
  for (const x of cells) {
    const parent = x.cell.incumbent;
    const dg = diagnose(parent, x.data, {
      ...o.diag, alpha: E.alpha, degradeDays: E.degradeDays, windowEndMs: E.windowEndMs, nowMs: input.nowMs,
      floors: FLOORS.filter((f) => f !== parent.dials.floor), labels: REGIME_LABELS,
    });
    if (dg.refuse !== null) return refuse(`cell ${cellKeyOf(x.cell.venue, x.cell.tf, x.cell.servedSide)}: ${dg.refuse}`);
    const prop = proposalsOf(parent, dg.state === 'DEGRADING' || dg.state === 'FAILING' ? dg.attribution : null);
    const byId = new Map<string, PreScore>();
    for (const p of x.prescores) {
      if (!named(p?.conditionId) || byId.has(p.conditionId)) return refuse(`cell ${x.cell.tf}|${x.cell.servedSide}: a pre-score names no condition, or one twice`);
      byId.set(p.conditionId, p);
    }
    const cands: CandidateRecord[] = prop.held.map((h) => ({ conditionId: null, dial: h.dial, value: null, disposition: 'HELD', reason: h.reason, prescore: null }));
    const passed: Array<{ q: QueuedRow; lb: number; rec: CandidateRecord }> = [];
    for (const { c, dial, value } of prop.queueable) {
      const diff = dialsDiffering(c, parent);
      if (c.origin !== 'challenger' || c.parentId !== parent.id || diff.length !== 1 || diff[0] !== dial) {
        return refuse(`proposal ${c.id}: ${diff.length} dial(s) (${diff.join(', ')}) from its parent ${parent.id}; a challenger differs in exactly the attributed dial`);
      }
      const p = byId.get(c.id);
      if (!p) return refuse(`proposal ${c.id} (${dial} ${value}) has no bench pre-score`);
      const rec: CandidateRecord = { conditionId: c.id, dial, value, disposition: 'SCREENED_OUT', reason: '', prescore: p };
      cands.push(rec);
      if (p.status !== 'READ') { rec.reason = `not READ on the bench (${p.reason}): T4's floors are not met`; continue; }
      if (!(Number.isFinite(p.armE) && Number.isFinite(p.parentE) && p.armE > p.parentE)) {
        rec.reason = `bench E ${p.armE} is not above its parent's ${p.parentE} over the same UTC days ${dayText(p.firstDay)}..${dayText(p.lastDay)} (the gate's R5 comparison)`;
        continue;
      }
      if (!Number.isFinite(p.lbDeltaE)) { rec.reason = 'no finite bench LB(E − E_random) to rank by'; continue; }
      if (pending.has(c.id)) { rec.reason = 'already pending in the gate\'s queue'; continue; }
      const q: QueuedRow = {
        conditionId: c.id, parentId: parent.id, venue: c.scope.venue, tf: c.scope.tf, servedSide: c.scope.servedSide, bracket: c.bracket.id,
        dial, sideRule: c.dials.sideRule, regime: c.dials.regime, floor: c.dials.floor,
      };
      passed.push({ q, lb: p.lbDeltaE, rec });
    }
    passed.sort(byRank);
    passed.slice(1).forEach((x2) => { x2.rec.reason = `ranked out in its cell: at most one challenger per cell (${passed[0].q.conditionId} ranks first by LB(ΔE), then condition_id)`; });
    if (passed.length > 0) best.push(passed[0]);
    records.push({ venue: x.cell.venue, tf: x.cell.tf, servedSide: x.cell.servedSide, bracket: x.cell.bracket, incumbentId: parent.id, diagnosis: dg, candidates: cands });
  }
  best.sort(byRank);
  const room = E.maxQueued - pending.size;
  const queued = best.slice(0, room);
  queued.forEach((x) => { x.rec.disposition = 'QUEUED'; x.rec.reason = `queued: rank ${queued.indexOf(x) + 1} by LB(ΔE), then condition_id`; });
  best.slice(room).forEach((x) => { x.rec.reason = `ranked out of the round: it queues at most ${E.maxQueued} minus ${pending.size} pending`; });
  const queue = queued.map((x) => x.q);
  return { verdict: 'RECORDED', reason: queue.length > 0 ? `${queue.length} queued` : emptyReason(records), round: input.round, runId, cells: records, queue };
}

const byRank = (a: { q: QueuedRow; lb: number }, b: { q: QueuedRow; lb: number }): number => (b.lb - a.lb) || cmp(a.q.conditionId, b.q.conditionId);
const dayText = (d: number | null): string => (d === null ? '—' : new Date(d * DAY_MS).toISOString().slice(0, 10));

/** Why a round queued nothing, from its records. */
function emptyReason(cells: readonly CellRecord[]): string {
  if (cells.length === 0) return 'no gate cell: the frame has no READ incumbent';
  const states = cells.map((c) => c.diagnosis.state);
  const acting = cells.filter((c) => c.diagnosis.state === 'DEGRADING' || c.diagnosis.state === 'FAILING');
  if (acting.length === 0) return `no cell is DEGRADING or FAILING (${[...new Set(states)].map((s) => `${s} ${states.filter((x) => x === s).length}`).join(', ')})`;
  const cands = acting.flatMap((c) => c.candidates);
  if (cands.length === 0) return `${acting.length} cell(s) DEGRADING or FAILING, and no reading holds in any of them`;
  if (cands.every((c) => c.disposition === 'HELD')) return `every attributed dial is HELD (${[...new Set(cands.map((c) => c.dial))].join(', ')})`;
  return `no candidate passed the screen (${cands.filter((c) => c.disposition === 'SCREENED_OUT').length} screened out, ${cands.filter((c) => c.disposition === 'HELD').length} held)`;
}

/** The token line and exit code. RECORDED with 0 queued must name why; one that names nothing is INDETERMINATE. */
export function evolveTokenOf(r: Pick<RoundResult, 'verdict' | 'reason' | 'round' | 'cells' | 'queue'>): { line: string; code: number } {
  if (r.verdict === 'RECORDED') {
    if (r.queue.length === 0 && !(typeof r.reason === 'string' && r.reason.trim() !== '')) {
      return { line: `${TOKEN}=INDETERMINATE — RECORDED with 0 queued names no reason`, code: 3 };
    }
    const tail = r.queue.length === 0 ? `: ${r.reason}` : ` (${r.queue.map((q) => `${q.tf}|${q.servedSide} ${q.dial}`).join(', ')})`;
    return { line: `${TOKEN}=RECORDED — round=${r.round} cells=${r.cells.length} queued=${r.queue.length}${tail}`, code: 0 };
  }
  return { line: `${TOKEN}=INDETERMINATE — ${r.reason || 'no reason given'}`, code: 3 };
}
