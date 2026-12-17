// expectancy/loop/loop-spec.ts — AOE-LIVE-LOOP-W1 (ARC-AOE-AUTOTUNE T10): the weekly loop's own settings, and the shape
// of the record a cycle leaves.
//
// PURE: no I/O, no clock. Nothing here decides a challenger: every rule, constant and statistic of a decision is T4's
// (bench-spec.ts REGISTERED), T7's (gate-spec.ts GATE_REGISTERED) or T8's (evolve-spec.ts EVOLVE_REGISTERED), read where
// it is used. These are the loop's timings only.
import type { ScoreRow } from '../registry/registry-live.js';

const HOUR_MS = 3_600_000;

export const LOOP_RULES = Object.freeze({
  /** A round is due once the last recorded one is this old: a week less four hours, so a daily line keeps its weekday. */
  roundEveryMs: 164 * HOUR_MS,
  /** The oldest nightly run a round may score from. */
  maxRunAgeMs: 36 * HOUR_MS,
  /** The oldest raw_input_capture result a cycle may count on. */
  maxCaptureAgeMs: 26 * HOUR_MS,
});

/** One cell's diagnosis: a projection of its serving condition's stored score row (Design 6). No statistic of its own. */
export interface CellDiagnosis {
  cell: string;
  /** What the gate serves there after the round, and what the server answers for the cell (aoe-router.ts `servingIdOf`). */
  gateServes: string; serverServes: string;
  state: 'NOT_READ' | 'FAILING' | 'STABLE';
  /** The stored row's status; NO_ROW when the run holds none for the serving condition. */
  status: ScoreRow['status'] | 'NO_ROW';
  multiple: number | null; reason: string; days: number | null;
  /** FAILING only: which part of the payoff the row blames. */
  payoff: 'side' | 'bracket and fees' | null;
  /** T8's DEGRADING needs its late part and T4's day floor before it; until the window holds them it is not readable. */
  degrading: 'NOT_READABLE' | 'READABLE';
}

/** `live`: the challengers the next round may queue. `changed`: the gate cells that no longer serve their frame incumbent. */
export interface Challenge { state: 'UNCHANGED' | 'DUE' | 'EMPTY'; live: string[]; changed: Array<{ cell: string; conditionId: string }> }
/** A challenger in aoe_conditions that this round did not queue, and why. */
export interface Unqueued { conditionId: string; cell: string; why: string }
export interface CountInput { name: 'nightly' | 'spread' | 'capture'; green: boolean; why: string }

/** What one recorded cycle leaves beside the gate's own records (Design 9). */
export interface CycleRecord {
  kind: 'CYCLE'; gate: string; round: number; timeMs: number;
  runs: { loop: string; nightly: string };
  /** Every step's own token line, verbatim. */
  steps: { score: string; spread: string; gate: string; diagnose: string; challenge: string; route: string };
  cells: CellDiagnosis[];
  challenge: Challenge;
  unqueued: Unqueued[];
  route: string[];
  counts: boolean; inputs: CountInput[];
  /** What a human must act on, as alert keys: PROMOTE, DEMOTE, DUE, EMPTY, PROPOSED (Design 9's aoe_loop_action). */
  actions: string[];
}
