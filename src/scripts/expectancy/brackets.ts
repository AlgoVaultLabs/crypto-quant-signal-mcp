// expectancy/brackets.ts — AOE-EXPECTANCY-CORE-W1 (ARC-AOE-AUTOTUNE T1): the registered bracket menu, frozen.
//
// get_trade_call returns no stop and no target, so the expectancy of a call exists only per bracket. A bracket is
// one exit rule: a shape (stop, target — in percent of entry, or in multiples of σ_H, the 1 h sigma scaled to the
// hold, exactly as regime-diag/labeler.ts prices them) at one registered hold. A σ_H stop has no size without its
// hold, so every shape enters the menu at every hold, and a bracket id names both: `S2@24h`, `X2@0.5h`.
//
// THE MENU, AND WHERE EACH PART COMES FROM.
//   - The regime menu: regime-diag/diag-spec.ts `SHAPES` × `HOLDS_H`, IMPORTED. diag-spec.ts is pinned by
//     ARC-REGIME-ACCURACY's owed reads, so it is never copied (a copy drifts) and never edited (a byte refuses
//     that arc's read). Its order is the menu's order.
//   - Two registered extras at k = 3, the R:R the regime menu lacks: X1 1 % / 3 %, X2 1σ_H / 3σ_H. Each extra
//     enters at every hold, like the shapes it extends.
// tests/unit/expectancy-brackets-parity.test.ts holds the menu to exactly that. Every expectancy study names the
// subset it reads (PROCEDURE §4f, `BRACKET_MENU:`), and an id this menu does not hold resolves to null, never to a
// default or a neighbour.
import { HOLDS_H, SHAPES, type Shape } from '../regime-diag/diag-spec.js';

/** The two registered extras at k = 3, in the units SHAPES uses (percent, or σ_H multiples when `sigma`). */
export const EXTRA_SHAPES: readonly Shape[] = Object.freeze([
  Object.freeze({ id: 'X1', stop: 1, target: 3, sigma: false }),
  Object.freeze({ id: 'X2', stop: 1, target: 3, sigma: true }),
]);

/** One registered exit rule: a shape at a hold. Stop and target in percent, or in σ_H multiples when `sigma`. */
export interface Bracket {
  readonly id: string;
  readonly shape: string;
  readonly stop: number;
  readonly target: number;
  readonly sigma: boolean;
  readonly holdH: number;
}

/** The id of a shape at a hold: `<shape>@<hold>h`. */
export const bracketId = (shape: string, holdH: number): string => `${shape}@${holdH}h`;

/** The menu: every shape of SHAPES, then each extra, at every hold of HOLDS_H, in registered order. Frozen. */
export const BRACKET_MENU: readonly Bracket[] = Object.freeze(
  [...SHAPES, ...EXTRA_SHAPES].flatMap((s) =>
    HOLDS_H.map((h): Bracket => Object.freeze({ id: bracketId(s.id, h), shape: s.id, stop: s.stop, target: s.target, sigma: s.sigma, holdH: h }))),
);

/** The bracket a registered id names, or null: there is no default bracket. */
export const bracketById = (id: unknown): Bracket | null => (typeof id === 'string' ? BRACKET_MENU.find((b) => b.id === id) ?? null : null);

/** The R:R of a bracket or shape: target ÷ stop (both in one unit, so σ_H cancels). */
export const kOf = (b: Pick<Shape, 'stop' | 'target'>): number => b.target / b.stop;
