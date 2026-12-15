// expectancy/route/route-propose.ts — AOE-ROUTER-W1 (ARC-AOE-AUTOTUNE T9): the gate's records → the routes to commit.
//
// T10 runs this after each gate round. It READS one file and PRINTS; it writes nothing, and a switch stays a commit to
// src/lib/aoe-route-assignment.ts that Mr.1 approves:
//   --gate-out FILE   what `gate-run --out` wrote ({ decisions, ledger }), or the gate's whole ledger in that shape
//   --self-test       ROUTE_PROPOSE_SELFTEST=PASS|FAIL
//
// Output, one per line:
//   ROUTE {…}                    a proposed entry, as the line to commit (JSON, which is also TypeScript)
//   DIFF <cell>: <id> -> <id>    a cell whose entry differs from the committed one: what it serves now, and would serve
//   REFUSED <cell>: <id> — why   a condition the gate serves that may not be routed (aoe-router.ts `routeRefusals`)
//   PROOF --routes …             what ops/scripts/aoe-route-switch-proof.sh takes once these routes are live
// and last ROUTE_PROPOSE_VERDICT=PROPOSED|UNCHANGED (exit 0), or INDETERMINATE (exit 3) when the file is not this gate's
// record of every routed cell. Callers gate on the token.
//
// THE RULE. A cell's latest CELL record says what the gate serves there. When that is a challenger, the cell is proposed
// a route to it; when it may not be routed it is refused by name and the cell gets none, so the current rule serves it —
// also where an older route is committed, for the gate has stopped serving (and watching) that one.
import fs from 'node:fs';
import { AOE_ROUTES, type AoeRoute } from '../../../lib/aoe-route-assignment.js';
import { AOE_ROUTER_ENV, routeRefusals, routeSuffixOf, servingIdOf } from '../../../lib/aoe-router.js';
import { runScript } from '../../../lib/script-lifecycle.js';
import { BRACKET_MENU } from '../brackets.js';
import { argOf } from '../ceiling/ceiling-pass.js';
import { gateRound, type CellRecord } from '../gate/gate-round.js';
import { FX_DEPS, FX_G, FX_INC, challengerOf, fixtureRound } from '../gate/gate-self-test.js';
import { GATE_REGISTERED, gateShaOf, type GateRegistered } from '../gate/gate-spec.js';
import { FLOORS, REGIME_FILTERS, SIDE_RULES, conditionOf, type Dials, type Scope } from '../registry/registry-spec.js';

export const TOKEN = 'ROUTE_PROPOSE_VERDICT';

export interface Proposal {
  /** The assignment to commit, in cell order. */
  routes: AoeRoute[];
  /** The cells whose entry differs from the committed one, and what each serves before and after. */
  changes: Array<{ cell: string; from: string; to: string }>;
  refused: Array<{ cell: string; conditionId: string; reason: string }>;
}

/** The dials a condition id stands for in one cell, out of the registry's whole menu; null for an id it does not hold. */
function dialsOf(s: Scope, conditionId: string): Dials | null {
  for (const sideRule of SIDE_RULES) for (const b of BRACKET_MENU) for (const regime of REGIME_FILTERS) for (const floor of FLOORS) {
    const c = conditionOf(s, { sideRule, shape: b.shape, holdH: b.holdH, regime, floor });
    if (c.id === conditionId) return c.dials;
  }
  return null;
}

type Cell = Pick<AoeRoute, 'venue' | 'timeframe' | 'servedSide'>;
const keyOf = (c: Cell): string => `${c.venue}|${c.timeframe}|${c.servedSide}`;
const cellOf = (key: string): Cell => { const [venue, timeframe, side] = key.split('|'); return { venue, timeframe, servedSide: side as Cell['servedSide'] }; };
/** What makes two entries of one cell the same; the dials follow from the id. */
const entryOf = (r: AoeRoute | undefined): string => (r ? [r.conditionId, r.incumbentId, r.promotedBy.round, r.promotedBy.timeMs].join('|') : '');

/** The gate's CELL records by cell, in cell order, latest round first; throws naming what cannot be read as this gate's. */
function recordsOf(gateOut: unknown, G: GateRegistered): Map<string, CellRecord[]> {
  const ledger = (gateOut as { ledger?: unknown } | null)?.ledger;
  if (!Array.isArray(ledger)) throw new Error('the file holds no `ledger` array');
  const gate = gateShaOf(G), byCell = new Map<string, CellRecord[]>();
  for (const r of ledger as CellRecord[]) {
    if (r?.kind !== 'CELL') continue;
    if (!/^[^|]+\|[^|]+\|(long|short)$/.test(r.cell)) throw new Error(`a CELL record names no cell: ${JSON.stringify(r.cell)}`);
    if (r.gate !== gate) throw new Error(`cell ${r.cell}: recorded under gate ${r.gate}, not the registered ${gate}`);
    if (!Number.isInteger(r.round) || !Number.isFinite(r.timeMs)) throw new Error(`cell ${r.cell}: round ${JSON.stringify(r.round)} at ${JSON.stringify(r.timeMs)} is not a round`);
    if (typeof r.servingAfter?.conditionId !== 'string' || typeof r.incumbentId !== 'string') throw new Error(`cell ${r.cell}: round ${r.round} names no serving condition`);
    const rs = byCell.get(r.cell) ?? [];
    if (rs.some((x) => x.round === r.round)) throw new Error(`cell ${r.cell}: two records in round ${r.round}`);
    byCell.set(r.cell, [...rs, r].sort((a, b) => b.round - a.round));
  }
  if (byCell.size === 0) throw new Error('the ledger holds no CELL record');
  return new Map([...byCell].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The gate's records → the proposed assignment. Pure; throws when the records are not this gate's, or are missing or
 *  older than a committed route's: read as they are, they would take that route away. */
export function proposeRoutes(gateOut: unknown, committed: readonly AoeRoute[], G: GateRegistered = GATE_REGISTERED): Proposal {
  const byCell = recordsOf(gateOut, G), was = new Map(committed.map((r) => [keyOf(r), r]));
  for (const [cell, r] of was) {
    const at = byCell.get(cell)?.[0].round;
    if (at === undefined || at < r.promotedBy.round) throw new Error(`cell ${cell}: committed to round ${r.promotedBy.round}'s route, and the file's latest record of it is ${at === undefined ? 'missing' : `round ${at}`}`);
  }

  const refused: Proposal['refused'] = [], candidates: AoeRoute[] = [];
  for (const [key, records] of byCell) {
    const cell = cellOf(key), { servingAfter: { conditionId }, incumbentId } = records[0];
    if (conditionId === incumbentId) continue;
    const dials = dialsOf({ venue: cell.venue, tf: cell.timeframe, servedSide: cell.servedSide }, conditionId), old = was.get(key);
    const by = records.find((r) => r.promoted === conditionId) ?? (old?.conditionId === conditionId ? old.promotedBy : null);
    if (dials === null) refused.push({ cell: key, conditionId, reason: 'an unknown condition id: the registry has no such condition in this cell' });
    else if (by === null) refused.push({ cell: key, conditionId, reason: 'the file does not hold the round that promoted it: pass the whole ledger' });
    else candidates.push({ ...cell, conditionId, incumbentId, dials, promotedBy: { round: by.round, timeMs: by.timeMs } });
  }
  const why = routeRefusals(candidates), routes = candidates.filter((_, i) => why[i] === null);
  for (const [i, reason] of why.entries()) if (reason !== null) refused.push({ cell: keyOf(candidates[i]), conditionId: candidates[i].conditionId, reason });

  // What each list serves once the switch is on, as the router itself answers it.
  const env = { [AOE_ROUTER_ENV]: '1' } as NodeJS.ProcessEnv, next = new Map(routes.map((r) => [keyOf(r), r]));
  const changes = [...byCell].filter(([key]) => entryOf(was.get(key)) !== entryOf(next.get(key))).map(([key, [{ incumbentId }]]) => {
    const cell = { ...cellOf(key), incumbentId };
    return { cell: key, from: servingIdOf(cell, { routes: committed, env }), to: servingIdOf(cell, { routes, env }) };
  });
  return { routes, changes, refused: refused.sort((a, b) => (a.cell < b.cell ? -1 : 1)) };
}

const some = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;

/** One run: reads the file, prints, returns the exit code. The CLI passes no options, so it proposes under the
 *  registered gate against the committed list only; `propose` is the seam the self-test's own test breaks. */
export function proposeRun(argv: readonly string[], o: { committed?: readonly AoeRoute[]; G?: GateRegistered; log?: (line: string) => void; propose?: typeof proposeRoutes } = {}): number {
  const log = o.log ?? ((l: string): void => console.log(l)), propose = o.propose ?? proposeRoutes;
  if (argv.length === 1 && argv[0] === '--self-test') {
    const t = routeSelfTest(propose);
    for (const l of t.lines) log(l);
    log(`ROUTE_PROPOSE_SELFTEST=${t.ok ? 'PASS' : 'FAIL'}`);
    return t.ok ? 0 : 1;
  }
  try {
    const file = argOf('--gate-out', argv);
    if (argv.length !== 2 || !file) throw new Error(`usage: --gate-out FILE | --self-test (got ${argv.join(' ') || 'nothing'})`);
    const p = propose(JSON.parse(fs.readFileSync(file, 'utf8')), o.committed ?? AOE_ROUTES, o.G);
    for (const r of p.routes) log(`ROUTE ${JSON.stringify(r)}`);
    for (const c of p.changes) log(`DIFF ${c.cell}: ${c.from} -> ${c.to}`);
    for (const r of p.refused) log(`REFUSED ${r.cell}: ${r.conditionId} — ${r.reason}`);
    log(`PROOF --routes ${p.routes.map((r) => routeSuffixOf(r).replace(/^\.aoe\./, '')).join(',') || 'none'}`);
    log(`${TOKEN}=${p.changes.length > 0 ? 'PROPOSED' : 'UNCHANGED'} — ${some(p.routes.length, 'route')}, ${some(p.changes.length, 'change')}, ${some(p.refused.length, 'winner')} refused`);
    return 0;
  } catch (e) {
    log(`${TOKEN}=INDETERMINATE — ${e instanceof Error ? e.message.split('\n')[0] : String(e)}; nothing proposed`);
    return 3;
  }
}

/** Two ways, on the gate's own synthetic round: what must be proposed, what must be refused, what must not be read.
 *  `propose` is the seam a mutant breaks. */
export function routeSelfTest(propose: typeof proposeRoutes = proposeRoutes): { ok: boolean; lines: string[] } {
  const lines: string[] = [];
  const check = (name: string, ok: boolean): void => { lines.push(`${ok ? 'ok' : 'FAIL'} ${name}`); };
  const fade = challengerOf(FX_INC, { sideRule: 'fade' });
  const won = gateRound(fixtureRound({ challenger: fade }), FX_DEPS), floor = gateRound(fixtureRound(), FX_DEPS);
  const p = propose(won, [], FX_G), q = propose(floor, [], FX_G);
  check('a promoted fade is proposed for its cell', p.routes.length === 1 && p.routes[0].conditionId === fade.id && p.changes.length === 1 && p.refused.length === 0);
  check('the same round over its own proposal changes nothing', propose(won, p.routes, FX_G).changes.length === 0);
  check('a promoted floor is refused, by name, and gets no route', q.routes.length === 0 && q.refused.length === 1 && /floor/.test(q.refused[0].reason));
  let threw = false;
  try { propose(won, []); } catch { threw = true; }
  check("another gate's record is an error, never an empty proposal", threw);
  return { ok: lines.every((l) => l.startsWith('ok')), lines };
}

if (require.main === module) void runScript('route-propose', async () => proposeRun(process.argv.slice(2)));
