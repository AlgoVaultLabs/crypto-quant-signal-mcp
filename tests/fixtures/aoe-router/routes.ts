// AOE-ROUTER-W1 — routes for the router's tests, every id taken from the registry itself (registry-spec.ts), never from
// the router's own copy of the hash. No figure: ids, dials and round numbers only.
import { MIN_TRACKABLE_CONFIDENCE } from '../../../src/lib/published-population.js';
import type { AoeRoute } from '../../../src/lib/aoe-route-assignment.js';
import { BRACKET_MENU } from '../../../src/scripts/expectancy/brackets.js';
import { conditionIdOf, conditionOf, incumbentOf, type Dials, type Scope } from '../../../src/scripts/expectancy/registry/registry-spec.js';

export type Side = 'long' | 'short';
export const ROUND = { round: 3, timeMs: Date.parse('2027-02-08T10:15:00Z') } as const;
export const BRACKET = 'S2@4h';
export const FLOOR = MIN_TRACKABLE_CONFIDENCE;

/** The route of the condition `dials` away from the cell's incumbent (its bracket `S2@4h`); `fade` alone is routable. */
export function routeOf(venue: string, timeframe: string, servedSide: Side, dials: Partial<Dials> = { sideRule: 'fade' }, bracket = BRACKET): AoeRoute {
  const inc = incumbentOf(venue, timeframe, servedSide, bracket);
  const c = conditionOf(inc.scope, { ...inc.dials, ...dials }, 'challenger', inc.id);
  return { venue, timeframe, servedSide, conditionId: c.id, incumbentId: inc.id, dials: c.dials, promotedBy: ROUND };
}

/** The route AC1.2 names: the fade of BINANCE 2h short. */
export const R2H = routeOf('BINANCE', '2h', 'short');

/** R2H with parts the registry does not have, under the ids those parts hash to: only a check of the part refuses it. */
export function offMenu(p: { venue?: string; timeframe?: string; servedSide?: string; shape?: string; holdH?: number; floor?: number }): AoeRoute {
  const cell = { venue: p.venue ?? 'BINANCE', timeframe: p.timeframe ?? R2H.timeframe, servedSide: (p.servedSide ?? R2H.servedSide) as Side };
  const dials = { sideRule: 'fade' as const, shape: p.shape ?? R2H.dials.shape, holdH: p.holdH ?? R2H.dials.holdH, regime: 'any', floor: p.floor ?? FLOOR };
  const scope: Scope = { venue: cell.venue, tf: cell.timeframe, servedSide: cell.servedSide };
  return { ...cell, conditionId: conditionIdOf(scope, dials), incumbentId: conditionIdOf(scope, { ...dials, sideRule: 'follow' }), dials, promotedBy: ROUND };
}

/** A route on every BINANCE cell: if the switch leaked, some fixture call would move. */
export const EVERY_CELL: readonly AoeRoute[] = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d']
  .flatMap((tf) => (['long', 'short'] as const).map((s) => routeOf('BINANCE', tf, s)));

/** Each refusal of Design 1, with the words its reason must carry. Every entry is well-formed but for what it names. */
export const REFUSED: ReadonlyArray<{ label: string; routes: readonly AoeRoute[]; reason: RegExp }> = [
  { label: 'another venue', routes: [routeOf('BYBIT', '2h', 'short')], reason: /venue BYBIT/ },
  { label: 'a venue with no archive source', routes: [routeOf('OKX', '2h', 'short')], reason: /venue OKX/ },
  { label: 'the fit venue in lower case', routes: [offMenu({ venue: 'binance' })], reason: /venue binance/ },
  { label: 'a floor dial', routes: [routeOf('BINANCE', '2h', 'short', { floor: FLOOR + 5 })], reason: /floor/ },
  { label: 'a floor under the trackable one', routes: [offMenu({ floor: FLOOR - 5 })], reason: /floor/ },
  { label: 'a fade with a floor dial', routes: [routeOf('BINANCE', '2h', 'short', { sideRule: 'fade', floor: FLOOR + 5 })], reason: /floor/ },
  { label: 'a regime dial', routes: [routeOf('BINANCE', '2h', 'short', { sideRule: 'fade', regime: 'RANGING' })], reason: /regime/ },
  { label: 'a shape dial', routes: [routeOf('BINANCE', '2h', 'short', { sideRule: 'fade', shape: 'S3' })], reason: /shape or hold/ },
  { label: 'a hold dial', routes: [routeOf('BINANCE', '2h', 'short', { sideRule: 'fade', holdH: 8 })], reason: /shape or hold/ },
  { label: 'the incumbent itself', routes: [routeOf('BINANCE', '2h', 'short', {})], reason: /follow/ },
  { label: 'an unknown condition id', routes: [{ ...R2H, conditionId: 'f'.repeat(64) }], reason: /unknown condition id/ },
  { label: 'a timeframe off the menu', routes: [offMenu({ timeframe: '6h' })], reason: /unknown condition id/ },
  { label: 'a side that is none', routes: [offMenu({ servedSide: 'none' })], reason: /unknown condition id/ },
  { label: 'a shape off the menu', routes: [offMenu({ shape: 'S10' })], reason: /unknown condition id/ },
  { label: 'a hold off the menu', routes: [offMenu({ holdH: 5 })], reason: /unknown condition id/ },
  { label: "another cell's condition id", routes: [{ ...R2H, conditionId: routeOf('BINANCE', '2h', 'long').conditionId }], reason: /unknown condition id/ },
  { label: 'an unknown incumbent id', routes: [{ ...R2H, incumbentId: 'f'.repeat(64) }], reason: /shape or hold/ },
  { label: 'two routes on one cell', routes: [R2H, routeOf('BINANCE', '2h', 'short', { sideRule: 'fade' }, 'S2@8h')], reason: /two routes/ },
  { label: 'the same route twice', routes: [R2H, R2H], reason: /two routes/ },
];

/** Every routable route of one timeframe list: BINANCE × both sides × every menu bracket. */
export const everyRoutable = (tfs: readonly string[]): AoeRoute[] =>
  tfs.flatMap((tf) => (['long', 'short'] as const).flatMap((s) => BRACKET_MENU.map((b) => routeOf('BINANCE', tf, s, { sideRule: 'fade' }, b.id))));
