// expectancy/registry/registry-spec.ts — AOE-CONDITION-REGISTRY-W1 (ARC-AOE-AUTOTUNE T6): what a condition is.
//
// A condition is ONE versioned row: a cell scope (venue, timeframe, served side) and five dials —
//   side rule      follow | fade: fade trades the opposite side at the same entry (HOLD is never a call);
//   bracket, hold  a BRACKET_MENU pair, resolved through bracketById (a pair the menu lacks is refused by name);
//   regime filter  any | one of REGIME_LABELS (ceiling-spec.ts), on the served label at decision time;
//   floor          MIN_TRACKABLE_CONFIDENCE + 5k, k = 0..4: fixed menu values, never fit.
// condition_id = sha256(the canonical dial JSON in DIAL_ORDER, then REGISTRY_VERSION): equal tuples have equal ids
// whatever the key order they arrived in; origin and parent are row attributes, not identity. An incumbent is the
// served rule of one cell (follow, the cell's bracket, any regime, the trackable floor); a challenger (T8) names its
// parent. This menu is T8's dial menu.
//
// The seals of the live read (design item 5) are refused HERE, in code, from the clock and the window's own dates:
//   'date'    no outcome after T_DIAG_END before 2027-01-17T10:00Z, the 17 Jan seal (ads1/spec.ts SEAL_LIFT; ruling
//             2026-12-20). The arc reads from the lift, after B-DIR v3 FULL has run; AOE-ADS1-FORWARD-READ-W1 reads the
//             same holdout later (2027-01-24) and its registration §13 discloses this earlier reader;
//   'regime'  no regime-filter condition on rows dated ≥ 2026-11-01 before 2027-06-16T00:00Z (regime report §5.3).
import { bracketById, bracketId, type Bracket } from '../brackets.js';
import type { TradeSide } from '../expectancy.js';
import { MIN_TRACKABLE_CONFIDENCE } from '../../../lib/published-population.js';
import { sha256Hex } from '../bench/bench-pass.js';
import { T_DIAG_END_MS, gridOf } from '../bench/bench-spec.js';
import { REGIME_LABELS } from '../ceiling/ceiling-spec.js';

export const WAVE = 'AOE-CONDITION-REGISTRY-W1';
/** Bumped only when what a dial MEANS changes: every id moves with it. */
export const REGISTRY_VERSION = 'aoe-condition-registry/1';

export const SIDE_RULES = Object.freeze(['follow', 'fade'] as const);
export type SideRule = (typeof SIDE_RULES)[number];
export const FLOORS: readonly number[] = Object.freeze([0, 1, 2, 3, 4].map((k) => MIN_TRACKABLE_CONFIDENCE + 5 * k));
export const REGIME_FILTERS: readonly string[] = Object.freeze(['any', ...REGIME_LABELS]);
/** The venues the bench replays (T4 R0 sources); the live read takes calls from these only. */
export const LIVE_VENUES: readonly string[] = Object.freeze(['BINANCE', 'BYBIT']);
/** Venues with no archive source (T4 R0): INDETERMINATE by name, never read. */
export const NO_SOURCE_VENUES: readonly string[] = Object.freeze(['OKX', 'BITGET']);
const VENUES = new Set([...LIVE_VENUES, ...NO_SOURCE_VENUES]);

/** T3's capture start: the first emitted row the live read takes. */
export const LIVE_FROM_MS = Date.parse('2026-12-05T03:10:03Z');
/** The date seal: no outcome after T_DIAG_END is read before this instant, SEAL_LIFT (AOE-LIVE-SEAL-LIFT-W1). The arc's
 *  one live seal: gate-spec.ts GATE_REGISTERED.liveSealUntilMs imports it, and ops/cron/aoe-loop.sh SEAL_END states it
 *  (tests/unit/live-seal-one-instant.test.ts holds the three equal). */
export const LIVE_SEAL_UNTIL_MS = Date.parse('2027-01-17T10:00:00Z');
/** The regime seal: a regime-filter condition on rows dated from REGIME_ROWS_FROM_MS is not read before REGIME_SEAL_UNTIL_MS. */
export const REGIME_ROWS_FROM_MS = Date.parse('2026-11-01T00:00:00Z');
export const REGIME_SEAL_UNTIL_MS = Date.parse('2027-06-16T00:00:00Z');

export interface Scope { venue: string; tf: string; servedSide: TradeSide }
export interface Dials { sideRule: SideRule; shape: string; holdH: number; regime: string; floor: number }
export type Origin = 'incumbent' | 'challenger';
export interface Condition { id: string; scope: Scope; dials: Dials; bracket: Bracket; origin: Origin; parentId: string | null }

/** The one key order of the canonical dial JSON. */
export const DIAL_ORDER = Object.freeze(['venue', 'tf', 'servedSide', 'sideRule', 'shape', 'holdH', 'regime', 'floor'] as const);
type DialKey = (typeof DIAL_ORDER)[number];

/** The canonical dial JSON: [key, value] pairs in DIAL_ORDER, so no object's key order can reach the id. */
export function canonicalDials(s: Scope, d: Dials): string {
  const all: Record<DialKey, unknown> = { venue: s.venue, tf: s.tf, servedSide: s.servedSide, sideRule: d.sideRule, shape: d.shape, holdH: d.holdH, regime: d.regime, floor: d.floor };
  return JSON.stringify(DIAL_ORDER.map((k) => [k, all[k]]));
}
export const conditionIdOf = (s: Scope, d: Dials): string => sha256Hex(`${canonicalDials(s, d)}\n${REGISTRY_VERSION}`);

/** Why a (scope, dials) tuple is not a condition, by name; null when it is one. */
export function dialRefusal(s: Scope, d: Dials): string | null {
  if (!VENUES.has(s.venue)) return `venue ${JSON.stringify(s.venue)} is not a bench venue (${[...VENUES].join(', ')})`;
  if (gridOf(s.tf) === null) return `timeframe ${JSON.stringify(s.tf)} has no decision grid (bench-spec.ts DECISION_GRID)`;
  if (s.servedSide !== 'long' && s.servedSide !== 'short') return `served side ${JSON.stringify(s.servedSide)} is neither long nor short`;
  if (!(SIDE_RULES as readonly string[]).includes(d.sideRule)) return `side rule ${JSON.stringify(d.sideRule)} is not one of ${SIDE_RULES.join(', ')}`;
  if (typeof d.shape !== 'string' || typeof d.holdH !== 'number' || !Number.isFinite(d.holdH)) return `bracket: shape ${JSON.stringify(d.shape)} and hold ${JSON.stringify(d.holdH)} must be a string and a number`;
  if (bracketById(bracketId(d.shape, d.holdH)) === null) return `bracket ${bracketId(d.shape, d.holdH)} is not a BRACKET_MENU pair`;
  if (!REGIME_FILTERS.includes(d.regime)) return `regime filter ${JSON.stringify(d.regime)} is not one of ${REGIME_FILTERS.join(', ')}`;
  if (!FLOORS.includes(d.floor)) return `confidence floor ${JSON.stringify(d.floor)} is not one of ${FLOORS.join(', ')}`;
  return null;
}

/** A condition, or a throw naming why it is refused. A challenger names its parent; an incumbent has none. */
export function conditionOf(s: Scope, d: Dials, origin: Origin = 'incumbent', parentId: string | null = null): Condition {
  const why = dialRefusal(s, d);
  if (why !== null) throw new Error(`condition refused: ${why}`);
  if ((origin === 'challenger') !== (parentId !== null)) throw new Error(`condition refused: a challenger names its parent and an incumbent has none (origin ${origin}, parent ${parentId})`);
  const scope: Scope = { venue: s.venue, tf: s.tf, servedSide: s.servedSide };
  const dials: Dials = { sideRule: d.sideRule, shape: d.shape, holdH: d.holdH, regime: d.regime, floor: d.floor };
  return { id: conditionIdOf(scope, dials), scope, dials, bracket: bracketById(bracketId(d.shape, d.holdH))!, origin, parentId };
}

/** The served rule of one cell: follow, the cell's bracket, any regime, the trackable floor. */
export function incumbentOf(venue: string, tf: string, servedSide: TradeSide, bracket: string): Condition {
  const br = bracketById(bracket);
  if (br === null) throw new Error(`condition refused: bracket ${bracket} is not a BRACKET_MENU pair`);
  return conditionOf({ venue, tf, servedSide }, { sideRule: 'follow', shape: br.shape, holdH: br.holdH, regime: 'any', floor: MIN_TRACKABLE_CONFIDENCE });
}

/** The T4 cell a condition lives in: `tf|served side|bracket`. */
export const cellOf = (c: Condition): string => `${c.scope.tf}|${c.scope.servedSide}|${c.bracket.id}`;
/** The side the condition trades: the served side, or its opposite under fade. */
export const tradedSide = (c: Condition): TradeSide => (c.dials.sideRule === 'fade' ? (c.scope.servedSide === 'long' ? 'short' : 'long') : c.scope.servedSide);

/** Whether a served call enters the condition: its served side, at or above the floor, its label under the filter. */
export function admits(c: Condition, call: { side: TradeSide; confidence: number; regime: string | null }): boolean {
  return call.side === c.scope.servedSide && call.confidence >= c.dials.floor && (c.dials.regime === 'any' || call.regime === c.dials.regime);
}

export type Seal = 'date' | 'regime';
/**
 * The seal a read of this condition would cross, or null. `lastOutcomeMs`: the latest instant of price the read would
 * need; `lastRowMs`: the latest served row it would condition on. The live read passes the clock for both, so its whole
 * window is sealed until the dates.
 */
export function sealOf(c: Condition, w: { nowMs: number; lastRowMs: number; lastOutcomeMs: number }): Seal | null {
  if (w.nowMs < LIVE_SEAL_UNTIL_MS && w.lastOutcomeMs > T_DIAG_END_MS) return 'date';
  if (c.dials.regime !== 'any' && w.nowMs < REGIME_SEAL_UNTIL_MS && w.lastRowMs >= REGIME_ROWS_FROM_MS) return 'regime';
  return null;
}

/** The cost basis printed beside every E: taker fee plus T4's registered slippage, with T4's spread caveat (§4.4). */
export const costBasisOf = (slippagePct: number): string =>
  `taker fee (venue-fees.ts) + ${slippagePct} % round-trip slippage (bench-spec.ts REGISTERED) — T4 §4.4 spread caveat: one registered slippage, not each coin's measured spread; a coin whose live spread exceeds it has a lower E than shown`;
