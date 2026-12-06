// AOE-CONDITION-GATE-W1 — fixtures for tests/unit/condition-gate.test.ts.
//
// Rounds of the promotion gate built from the synthetic builders in src/scripts/expectancy/gate/gate-self-test.ts
// (a fixture T4 registration and its GATE_REGISTERED twin, a ρ̂ table of zeros, trades from a fixed hash). No real
// price, no outcome, no figure from any read. `richRound` is AC1.3's round: its ledger is pinned in
// rich-round.ledger.json, byte for byte, and must not move under a rerun or a permutation of its arrays.
import { DAY_MS } from '../../../src/scripts/expectancy/bench/bench-spec.js';
import { MIN_TRACKABLE_CONFIDENCE } from '../../../src/lib/published-population.js';
import { incumbentOf, type Condition } from '../../../src/scripts/expectancy/registry/registry-spec.js';
import type { CellIn, GateInput, GateRecord, ScoreIn, SpreadTable } from '../../../src/scripts/expectancy/gate/gate-round.js';
import type { TradeRow } from '../../../src/scripts/expectancy/registry/registry-live.js';
import { FX_DAY0, FX_INC, FX_RHO, cellInOf, challengerOf, conditionInOf, fxSpreads, tradesFor, type ArmSpec } from '../../../src/scripts/expectancy/gate/gate-self-test.js';

export const F = MIN_TRACKABLE_CONFIDENCE;
/** Arm specs: a window that clears (E and ΔE well above 0), a flat one (E > 0, ΔE ≈ 0), a negative one, a thin one. */
export const CLEAR: ArmSpec = { fromDay: 0, days: 30, perDay: 10, p: 0.62, pRandom: 0.33, salt: 2 };
export const FLAT: ArmSpec = { fromDay: 0, days: 30, perDay: 10, p: 0.62, pRandom: 0.62, salt: 3 };
export const NEG: ArmSpec = { fromDay: 0, days: 30, perDay: 10, p: 0.15, pRandom: 0.33, salt: 4 };
export const THIN: ArmSpec = { fromDay: 0, days: 20, perDay: 2, p: 0.62, pRandom: 0.33, salt: 5 };
/** The incumbent's own window: a point E a little above 0. */
export const INC_ARM: ArmSpec = { fromDay: 0, days: 30, perDay: 10, p: 0.4, pRandom: 0.33, salt: 1 };
/** Round r's time: day 31, then one day per round. */
export const timeOfRound = (r: number): number => FX_DAY0 + (30 + r) * DAY_MS;
export const dayIndex = (fxDay: number): number => Math.floor(FX_DAY0 / DAY_MS) + fxDay;

export const scoreOf = (c: Condition, era = 'e1:fx'): ScoreIn => ({ conditionId: c.id, era, n: null, nEff: null, days: null, maxLosingStreak: null, maxDrawdownR: null });

export interface RoundSpec {
  round?: number; timeMs?: number;
  conds: Array<[Condition, string]>;
  cells: CellIn[];
  trades: TradeRow[];
  scores?: ScoreIn[];
  ledger?: GateRecord[];
  spreads?: SpreadTable;
}
export const roundOf = (s: RoundSpec): GateInput => ({
  round: s.round ?? 1, timeMs: s.timeMs ?? timeOfRound(s.round ?? 1), rho: FX_RHO, spreads: s.spreads ?? fxSpreads(),
  conditions: s.conds.map(([c, run]) => conditionInOf(c, run)), cells: s.cells, trades: s.trades,
  scores: s.scores ?? s.conds.map(([c]) => scoreOf(c)), ledger: s.ledger ?? [],
});

/** AC1.3's round: three cells. A BINANCE one with four queued challengers (one clears, one is two dials away, one is
 *  thin, one is the fourth by first_run_id), a BINANCE one with none, and a BYBIT check-venue cell whose challenger is
 *  refused (fit venue). */
export function richRound(): GateInput {
  const incS = incumbentOf('BINANCE', '1h', 'short', 'S2@4h');
  const clr = challengerOf(FX_INC, { floor: F + 5 }), two = challengerOf(FX_INC, { floor: F + 10, sideRule: 'fade' });
  const thin = challengerOf(FX_INC, { holdH: 8 }), late = challengerOf(FX_INC, { floor: F + 20 });
  const incB = incumbentOf('BYBIT', '1h', 'long', 'S2@4h'), chB = challengerOf(incB, { floor: F + 5 });
  return roundOf({
    conds: [[FX_INC, 'run-0'], [incS, 'run-0'], [incB, 'run-0'], [clr, 'run-1'], [two, 'run-2'], [thin, 'run-3'], [late, 'run-9'], [chB, 'run-1']],
    cells: [cellInOf(FX_INC, FX_INC.id, [clr.id, two.id, thin.id, late.id]), cellInOf(incS, incS.id, []), cellInOf(incB, incB.id, [chB.id])],
    trades: [...tradesFor(FX_INC, INC_ARM), ...tradesFor(incS, { ...INC_ARM, salt: 11 }), ...tradesFor(incB, { ...INC_ARM, salt: 12 }), ...tradesFor(clr, CLEAR), ...tradesFor(thin, THIN), ...tradesFor(late, CLEAR), ...tradesFor(chB, CLEAR)],
  });
}

/** A seeded shuffle (Fisher–Yates on the fixture hash): a permutation other than the reversal. */
export function shuffled<T>(xs: readonly T[], seed: number): T[] {
  const a = [...xs];
  let s = seed >>> 0;
  for (let i = a.length - 1; i > 0; i--) {
    s = (Math.imul(s ^ (s >>> 15), 2_246_822_519) + 0x9e3779b9) >>> 0;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
export const shuffledRound = (i: GateInput, seed: number): GateInput => ({
  ...i, conditions: shuffled(i.conditions, seed), cells: shuffled(i.cells, seed + 1).map((c, k) => ({ ...c, challengerIds: shuffled(c.challengerIds, seed + 2 + k) })),
  trades: shuffled(i.trades, seed + 9), scores: shuffled(i.scores, seed + 10), ledger: shuffled(i.ledger, seed + 11),
});
