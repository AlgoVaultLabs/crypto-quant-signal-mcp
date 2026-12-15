/**
 * aoe-router.ts — AOE-ROUTER-W1 (ARC-AOE-AUTOTUNE T9): the promotion gate's winner, served per cell.
 *
 * `applyRoute` runs once per call, right after `resolveVerdictRule`, and returns the one value every projection reads.
 * In a routed cell, a call the route's condition admits serves the registry's fade of the base verdict: the opposite
 * side at the same |raw| and confidence, through the rule registry's own flip. Every other call is returned as it came.
 *
 * ── THE SWITCH ───────────────────────────────────────────────────────────────────────────────
 * Routes serve only while `AOE_ROUTER_SERVE` is exactly '1'. `VERDICT_RULE_FORCE_M=1` turns them off too. Both are read
 * per call, so a change needs a recreated container and nothing else.
 *
 * ── A ROUTE THAT MAY NOT SERVE IS REFUSED, NEVER THROWN ──────────────────────────────────────
 * Routable now: a cell of the gate's fit venue, and a condition that differs from the cell's incumbent in exactly
 * `sideRule: 'fade'`. Anything else is refused, with two routes on one cell among them: CI goes red on it
 * (tests/unit/aoe-router.test.ts), and at runtime it logs one CRITICAL line per process and its cell serves the current
 * rule, as a committed H does. A floor winner stays refused until a store ships for the calls a route holds: written to
 * `hold_decisions` such a call would be mislabelled, and the scorer would stop seeing it.
 *
 * ── THE STAMP, AND THE ONE DECODER ───────────────────────────────────────────────────────────
 * A routed call's `signals` row stores the served side and `rule_config_id` = its base id +
 * `.aoe.<venue>.<timeframe>.<base side>.<condition id>`, so a routed configuration is its own partition;
 * `verdict_rule_version` stays the base rule's. `baseCallOf` turns such a row back into the call the current rule would
 * have served. Every registry reader goes through it: without it a routed winner would be scored against a flipped copy
 * of itself. Its `signal_scorer_inputs` row stores that call as it is (`base`), so it needs no decoder.
 *
 * ── A LEAF, KEPT LIGHT ───────────────────────────────────────────────────────────────────────
 * This module is on the path of every served call. It does not import registry-spec.ts, which loads the research
 * modules and closes an import cycle through get-trade-call.ts. It keeps its own copy of the condition id's hash, the
 * fit venue and the timeframes instead, and the same test holds each of them to its source.
 */
import { createHash } from 'node:crypto';
import { extname, join } from 'node:path';
import { bracketById, bracketId } from '../scripts/expectancy/brackets.js';
import { AOE_ROUTES, type AoeRoute } from './aoe-route-assignment.js';
import { TIMEFRAMES } from './capabilities.js';
import { MIN_TRACKABLE_CONFIDENCE } from './published-population.js';
import { fadeOf, killSwitchActive, type VerdictRuleResolution } from './verdict-rule-registry.js';

export const AOE_ROUTER_ENV = 'AOE_ROUTER_SERVE';

/** gate-spec.ts GATE_REGISTERED.fitVenue: the one venue whose cells the gate promotes on. */
const FIT_VENUE = 'BINANCE';
/** registry-spec.ts REGISTRY_VERSION. */
const REGISTRY_VERSION = 'aoe-condition-registry/1';

export interface RouterOptions {
  /** Absent ⇒ the committed `AOE_ROUTES`. */
  routes?: readonly AoeRoute[];
  /** Absent ⇒ `process.env`, read per call. */
  env?: NodeJS.ProcessEnv;
}

let testOverride: RouterOptions | null = null;

/** Test seam: the options an option-less call uses. Production never sets it; explicit options still win over it. */
export function _setRouterOverrideForTest(o: RouterOptions | null): void {
  testOverride = o;
}

function resolved(opts?: RouterOptions): Required<RouterOptions> {
  const o = { ...(testOverride ?? {}), ...(opts ?? {}) };
  return { routes: o.routes ?? AOE_ROUTES, env: o.env ?? process.env };
}

// ── which routes may serve ───────────────────────────────────────────────────────────────────────

/** registry-spec.ts `conditionIdOf` for the route's cell and dials, under `sideRule`. */
function conditionIdOf(r: AoeRoute, sideRule: 'follow' | 'fade'): string {
  const d = r.dials;
  const canonical = JSON.stringify([
    ['venue', r.venue], ['tf', r.timeframe], ['servedSide', r.servedSide], ['sideRule', sideRule],
    ['shape', d.shape], ['holdH', d.holdH], ['regime', d.regime], ['floor', d.floor],
  ]);
  return createHash('sha256').update(`${canonical}\n${REGISTRY_VERSION}`).digest('hex');
}

const cellKeyOf = (c: { venue: string; timeframe: string; servedSide: string }): string => `${c?.venue}|${c?.timeframe}|${c?.servedSide}`;

function refusalOf(r: AoeRoute, routes: readonly AoeRoute[]): string | null {
  const d = r.dials;
  if (r.venue !== FIT_VENUE) return `venue ${r.venue} is not the gate's fit venue ${FIT_VENUE}`;
  if (d.floor !== MIN_TRACKABLE_CONFIDENCE) return `a floor dial (${d.floor}): no store has shipped for the calls a route holds`;
  if (d.regime !== 'any') return `a regime dial (${d.regime})`;
  if (d.sideRule !== 'fade') return `its side rule is ${d.sideRule}, not fade`;
  const known = (TIMEFRAMES as readonly string[]).includes(r.timeframe) && (r.servedSide === 'long' || r.servedSide === 'short')
    && bracketById(bracketId(d.shape, d.holdH)) !== null && conditionIdOf(r, 'fade') === r.conditionId;
  if (!known) return 'an unknown condition id: the registry has no condition of this cell with these dials and this id';
  if (conditionIdOf(r, 'follow') !== r.incumbentId) return 'a shape or hold dial: the incumbent it names does not have its bracket';
  if (routes.filter((o) => cellKeyOf(o) === cellKeyOf(r)).length !== 1) return 'two routes on one cell';
  return null;
}

/** Why each route of a list may not serve, in list order; null for one that may. The one rule: CI, the server and
 *  route-propose.ts all ask here. */
export function routeRefusals(routes: readonly AoeRoute[]): Array<string | null> {
  return routes.map((r) => {
    try { return refusalOf(r, routes); } catch (e) { return `malformed: ${e instanceof Error ? e.message : String(e)}`; }
  });
}

const switchedOn = (env: NodeJS.ProcessEnv): boolean => env[AOE_ROUTER_ENV] === '1' && !killSwitchActive(env);

const NONE: ReadonlyMap<string, AoeRoute> = new Map();
const judged = new WeakMap<readonly AoeRoute[], ReadonlyMap<string, AoeRoute>>();

/** The routes that serve now, by cell: none while a switch is off. A list is judged once per process, so a refused
 *  route is one CRITICAL line however many calls follow. */
function liveRoutes({ routes, env }: Required<RouterOptions>): ReadonlyMap<string, AoeRoute> {
  if (!switchedOn(env)) return NONE;
  const hit = judged.get(routes);
  if (hit) return hit;
  const live = new Map<string, AoeRoute>();
  for (const [i, why] of routeRefusals(routes).entries()) {
    const r = routes[i];
    if (why === null) { live.set(cellKeyOf(r), r); continue; }
    console.error(
      `[aoe-router] CRITICAL: route ${i + 1} of ${routes.length} (${cellKeyOf(r)} → ${r?.conditionId}) REFUSED — ${why}. Its cell ` +
      'serves the current rule. Operator action: remove the entry from src/lib/aoe-route-assignment.ts.',
    );
  }
  judged.set(routes, live);
  return live;
}

// ── the stamp ────────────────────────────────────────────────────────────────────────────────────

const MARK = '.aoe.';
const ROUTED_ID = /^([0-9a-f]{64})\.aoe\.[A-Z0-9]+\.\d+[mhd]\.(long|short)\.[0-9a-f]{64}$/;

/** What a route appends to the base config id. Never empty, and no bare id holds its marker. */
export const routeSuffixOf = (r: AoeRoute): string => `${MARK}${r.venue}.${r.timeframe}.${r.servedSide}.${r.conditionId}`;

/** The two columns of a stored row a route changes. */
interface StoredCall { signal: string; ruleConfigId: string | null }

/**
 * The base call of a stored row: the side the current rule served, and its bare config id. A row without a suffix is
 * returned as it is. A suffix this cannot read, or a stored side its route never serves, THROWS: the readers are batch
 * scorers, and a row scored on a guess would be scored on the wrong side.
 */
export function baseCallOf(row: StoredCall): StoredCall {
  if (row.ruleConfigId === null || !row.ruleConfigId.includes(MARK)) return row;
  const m = ROUTED_ID.exec(row.ruleConfigId);
  const [base, served] = m?.[2] === 'long' ? ['BUY', 'SELL'] : ['SELL', 'BUY'];
  if (m === null || row.signal !== served) throw new Error(`aoe-router: not a routed row: signal ${JSON.stringify(row.signal)}, rule_config_id ${JSON.stringify(row.ruleConfigId)}`);
  return { signal: base, ruleConfigId: m[1] };
}

// ── serving ──────────────────────────────────────────────────────────────────────────────────────

export interface RoutedResolution extends VerdictRuleResolution {
  /** The rule's own call, before any route: what the scorer capture stores. The gates that measure the rule read it
   *  there, and would take a live route for a switched rule if that row held the served side. */
  base: VerdictRuleResolution;
  /** What the response discloses: 'F' when the served side is the opposite of the engine's reading, 'H' when the rule
   *  held the call, undefined when the call is the reading itself. */
  disclosed: 'F' | 'H' | undefined;
}

/** The call as served: its route's fade when a live route admits it, else the rule's own resolution. */
export function applyRoute(cell: { venue: string; timeframe: string }, rule: VerdictRuleResolution, opts?: RouterOptions): RoutedResolution {
  const { signal, confidence } = rule.served;
  const servedSide = signal === 'BUY' ? 'long' : signal === 'SELL' ? 'short' : 'none';
  const route = liveRoutes(resolved(opts)).get(cellKeyOf({ ...cell, servedSide }));
  const routed = route !== undefined && confidence >= route.dials.floor;
  const served = routed ? fadeOf(rule.served) : rule.served;
  return {
    ...rule,
    base: rule,
    served,
    stamp: routed ? { ...rule.stamp, ruleConfigId: rule.stamp.ruleConfigId + routeSuffixOf(route) } : rule.stamp,
    disclosed: served.signal === rule.capture.verdictM ? undefined : rule.variant === 'H' ? 'H' : 'F',
  };
}

/**
 * The registry condition that serves a cell now: its live route's, else its incumbent. The switches are read from the
 * environment of the process that asks, so a caller outside the server must run under the server's.
 */
export function servingIdOf(cell: { venue: string; timeframe: string; servedSide: 'long' | 'short'; incumbentId: string }, opts?: RouterOptions): string {
  return liveRoutes(resolved(opts)).get(cellKeyOf(cell))?.conditionId ?? cell.incumbentId;
}

// ── startup ──────────────────────────────────────────────────────────────────────────────────────

/** Whether the router serves, and how many routes are live. Never an env value. */
export function routerStartupLine(opts?: RouterOptions): string {
  const o = resolved(opts), n = liveRoutes(o).size;
  return `[aoe-router] startup: ${switchedOn(o.env) ? 'on' : 'off'}, serves ${n === 0 ? 'no route (0 live)' : `${n} live route${n === 1 ? '' : 's'}`}`;
}

// Logged once, by the server alone: its entry point is the index beside this folder. On stderr, for under the stdio
// transport stdout is the protocol. A script that imports this module logs nothing.
if (require.main?.filename === join(__dirname, '..', `index${extname(__filename)}`)) console.error(routerStartupLine());
