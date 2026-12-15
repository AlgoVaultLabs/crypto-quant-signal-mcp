/**
 * aoe-route-assignment.ts — AOE-ROUTER-W1 (ARC-AOE-AUTOTUNE T9): THE COMMITTED ROUTES. Pure data, zero imports.
 *
 * One entry per routed cell. A cell is (venue, timeframe, base side), the base side being the side the current rule
 * serves; its route names the one registry condition that serves the cell instead, and the gate round that promoted it.
 *
 * A switch is a commit to THIS file, after Mr.1 approves it: `src/scripts/expectancy/route/route-propose.ts` prints the
 * entry from the gate's records and writes nothing. An entry that may not serve (aoe-router.ts `routeRefusals`) turns
 * tests/unit/aoe-router.test.ts red; if one ever reached prod, its cell would serve the current rule. No entry serves
 * while `AOE_ROUTER_SERVE` is not '1'.
 *
 * ROLLBACK: unset `AOE_ROUTER_SERVE` (every route at once), or revert the entry's commit.
 */
export interface AoeRoute {
  readonly venue: string;
  readonly timeframe: string;
  readonly servedSide: 'long' | 'short';
  /** The condition that serves the cell, and the cell's incumbent it replaced: registry-spec.ts condition ids. */
  readonly conditionId: string;
  readonly incumbentId: string;
  /** The dials `conditionId` hashes, so the entry says what it serves and an id that is not theirs is refused. */
  readonly dials: { readonly sideRule: string; readonly shape: string; readonly holdH: number; readonly regime: string; readonly floor: number };
  /** The gate round that promoted it (gate-round.ts CELL record). */
  readonly promotedBy: { readonly round: number; readonly timeMs: number };
}

export const AOE_ROUTES: readonly AoeRoute[] = Object.freeze([]);
