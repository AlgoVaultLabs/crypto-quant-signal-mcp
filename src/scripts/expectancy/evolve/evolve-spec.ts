// expectancy/evolve/evolve-spec.ts — AOE-CONDITION-EVOLVE-W1 (ARC-AOE-AUTOTUNE T8): the diagnoser's and the
// generator's registered constants.
//
// PURE: no I/O, no clock. Every constant a round decides on lives in ONE object, EVOLVE_REGISTERED, set in the same
// commit as its registration (audits/aoe-condition-evolve-preregistration-2026-12-15.md) and pinned to it by
// tests/unit/condition-evolve.test.ts. T4's settings (B, seed, m, the floors, the slippage) are not restated: a round
// takes them from bench-spec.ts `REGISTERED`, and T7's cap and fit venue from gate-spec.ts `GATE_REGISTERED`.
//
// Nothing here is an outcome, a research figure or a vault figure: the frame read is named by its file and sha256 only.
import { T_DIAG_END_MS } from '../bench/bench-spec.js';
import { GATE_REGISTERED } from '../gate/gate-spec.js';

export const WAVE = 'AOE-CONDITION-EVOLVE-W1';
export const TOKEN = 'EVOLVE_ROUND_VERDICT';

export interface EvolveRegistered {
  /** The registration file, repo-relative. */
  readonly path: string;
  /** The one-sided level of the state test, of FAILING's bound and of every reading family (Holm within a family). */
  readonly alpha: number;
  /** DEGRADING's late part: the last `degradeDays` UTC days of the window, ending on the window's last UTC day. */
  readonly degradeDays: number;
  /** The bench window's last instant of price (T4's T_DIAG_END): the generator reads nothing after it. */
  readonly windowEndMs: number;
  /** The venue the generator proposes on (T7's fit venue). */
  readonly fitVenue: string;
  /** At most this many challengers queued a round (T7's maxChallengers). */
  readonly maxQueued: number;
  /** The reading families, each a Holm family of at most this many tests: a split with no arm-0 record on one side is
   *  UNDEFINED, not a test, and leaves its family (review-1 F2); an UNREADABLE test stays in it. */
  readonly families: Readonly<{ side: number; input: number; regime: number }>;
  /** T16's rebound registry bench output (`bench-BINANCE.json` of the BINANCE-reg run), under the bench cache root:
   *  the frame's input, read by its bytes. */
  readonly frameRead: Readonly<{ file: string; sha256: string }>;
}

export const EVOLVE_REGISTERED: EvolveRegistered = Object.freeze({
  path: 'audits/aoe-condition-evolve-preregistration-2026-12-15.md',
  alpha: 0.05,
  degradeDays: 182,
  windowEndMs: T_DIAG_END_MS,
  fitVenue: GATE_REGISTERED.fitVenue,
  maxQueued: GATE_REGISTERED.maxChallengers,
  families: Object.freeze({ side: 1, input: 4, regime: 4 }),
  frameRead: Object.freeze({ file: 'BINANCE-reg-1/registry-bench/bench-BINANCE.json', sha256: '8ac83abd7da05c8996d8f1718f78a686bc5c3e149bf1d7244c300bea9f767b9c' }),
});

/** The attribution order: the first reading that holds names the dial. */
export const ATTRIBUTION_ORDER = Object.freeze(['side', 'input', 'regime', 'bracket'] as const);
export type ReadingName = (typeof ATTRIBUTION_ORDER)[number];

/** A round's run id, zero-padded so a later round sorts after an earlier one (T7 orders its queue by first_run_id). */
export function roundRunIdOf(round: number): string {
  if (!(Number.isInteger(round) && round >= 1 && round <= 9999)) throw new Error(`roundRunIdOf: round ${round} is not a whole number in 1..9999`);
  return `evolve-r${String(round).padStart(4, '0')}`;
}
