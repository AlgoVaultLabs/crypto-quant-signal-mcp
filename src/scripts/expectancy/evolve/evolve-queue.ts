// expectancy/evolve/evolve-queue.ts — AOE-CONDITION-EVOLVE-W1 CH3: a recorded round's queue into aoe_conditions.
//
// Runs INSIDE the app container, at the landed SHA, as the app's role:
//   node dist/scripts/expectancy/evolve/evolve-queue.js --round N [--dry-run]
// The queue is code (evolve-rounds.ts, committed figure-free from the round's queue.json); no file is carried by hand.
// Each queued challenger's parent incumbent is written first (registry-spec.ts `incumbentOf`, as T12's nightly builds
// it), then the challengers, in ONE registry-db.ts `writePlan` call (INSERT … ON CONFLICT DO NOTHING), every row's
// first_run_id the round's run id. Then the checks, each with its own line:
//   rows      the rows with this first_run_id are exactly the queued challengers and their distinct parents;
//   rebuild   registry-db.ts `readChallengers` rebuilds each queued challenger from its dials (its hash check);
//   rerun     the same writePlan again writes 0 rows.
// One EVOLVE_QUEUE_VERDICT=QUEUED|INDETERMINATE line (exit 0 | 3). --dry-run prints the plan and opens no database.
// Undo (owner, before any nightly has scored them): in one transaction assert current_database(), disable
// aoe_conditions_insert_only, DELETE … WHERE first_run_id = the round's run id, re-enable it.
import { dbQuery, isPgBackend } from '../../../lib/performance-db.js';
import { runScript } from '../../../lib/script-lifecycle.js';
import { argOf } from '../ceiling/ceiling-pass.js';
import { dialsDiffering } from '../gate/gate-round.js';
import { readChallengers, writePlan, type Db } from '../registry/registry-db.js';
import type { WritePlan } from '../registry/registry-live.js';
import { conditionOf, incumbentOf, type Condition } from '../registry/registry-spec.js';
import type { QueuedRow } from './evolve-round.js';
import { ROUND_QUEUES } from './evolve-rounds.js';
import { roundRunIdOf } from './evolve-spec.js';

const TOKEN = 'EVOLVE_QUEUE_VERDICT';

/** A recorded round's figure-free output: the frame map (one incumbent per gate cell) and the queue. */
export interface RoundQueue {
  round: number; runId: string;
  frame: ReadonlyArray<{ venue: string; tf: string; servedSide: 'long' | 'short'; bracket: string; incumbentId: string }>;
  queue: readonly QueuedRow[];
}

/** The write plan of a round's queue: its distinct parents (queue order), then its challengers; each id rebuilt. */
export function queuePlanOf(q: RoundQueue): { refuse: string | null; plan?: WritePlan; parents?: Condition[]; challengers?: Condition[] } {
  const no = (refuse: string): { refuse: string } => ({ refuse });
  if (q.runId !== roundRunIdOf(q.round)) return no(`round ${q.round}: run id ${q.runId} is not ${roundRunIdOf(q.round)}`);
  const frame = new Map(q.frame.map((f) => [`${f.venue}|${f.tf}|${f.servedSide}`, f]));
  const parents: Condition[] = [], challengers: Condition[] = [];
  for (const r of q.queue) {
    const f = frame.get(`${r.venue}|${r.tf}|${r.servedSide}`);
    if (!f || f.bracket !== r.bracket || f.incumbentId !== r.parentId) return no(`${r.conditionId}: its parent ${r.parentId} is not the frame incumbent of ${r.venue}|${r.tf}|${r.servedSide}`);
    const p = incumbentOf(r.venue, r.tf, r.servedSide, r.bracket);
    if (p.id !== r.parentId) return no(`${r.conditionId}: the incumbent of ${r.tf}|${r.servedSide}|${r.bracket} hashes to ${p.id}, not ${r.parentId}`);
    const c = conditionOf(p.scope, { ...p.dials, sideRule: r.sideRule as Condition['dials']['sideRule'], regime: r.regime, floor: r.floor }, 'challenger', p.id);
    if (c.id !== r.conditionId) return no(`${r.conditionId}: its dials hash to ${c.id}`);
    const diff = dialsDiffering(c, p);
    if (diff.length !== 1 || diff[0] !== r.dial) return no(`${r.conditionId}: ${diff.length} dial(s) from its parent (${diff.join(', ')}), not exactly ${r.dial}`);
    if (challengers.some((x) => x.id === c.id)) return no(`${c.id} queued twice`);
    if (!parents.some((x) => x.id === p.id)) parents.push(p);
    challengers.push(c);
  }
  return { refuse: null, plan: { runId: q.runId, conditions: [...parents, ...challengers], items: [] }, parents, challengers };
}

/** The insert and its three checks; every line is positive per-check output. */
export async function queueInsert(db: Db, q: RoundQueue, log: (l: string) => void): Promise<number> {
  const ind = (why: string): number => { log(`${TOKEN}=INDETERMINATE — ${why}`); return 3; };
  const qp = queuePlanOf(q);
  if (qp.refuse !== null) return ind(qp.refuse);
  if (qp.challengers!.length === 0) return ind(`round ${q.round} queued nothing: no row to insert`);
  const w = await writePlan(db, qp.plan!);
  log(`insert: ${w.conditions} row(s) written of ${qp.plan!.conditions.length} (${qp.parents!.length} parent(s), then ${qp.challengers!.length} challenger(s)); trades ${w.trades}, scores ${w.scores}`);
  const rows = await db.query<{ condition_id: string; origin: string; parent_id: string | null }>(
    'SELECT condition_id, origin, parent_id FROM aoe_conditions WHERE first_run_id = $1 ORDER BY condition_id', [q.runId]);
  const want = [...qp.parents!.map((p) => `${p.id}|incumbent|`), ...qp.challengers!.map((c) => `${c.id}|challenger|${c.parentId}`)].sort();
  const have = rows.map((r) => `${r.condition_id}|${r.origin}|${r.parent_id ?? ''}`).sort();
  if (have.join('\n') !== want.join('\n')) return ind(`rows: first_run_id ${q.runId} holds ${have.length} row(s), not exactly the ${want.length} queued (challengers and their parents)`);
  log(`check rows: PASS — first_run_id ${q.runId} holds exactly ${qp.challengers!.length} challenger(s) and ${qp.parents!.length} parent incumbent(s)`);
  const rebuilt = new Set((await readChallengers(db)).map((c) => c.id));
  const lost = qp.challengers!.filter((c) => !rebuilt.has(c.id));
  if (lost.length > 0) return ind(`rebuild: readChallengers does not return ${lost.map((c) => c.id).join(', ')}`);
  log(`check rebuild: PASS — readChallengers rebuilds all ${qp.challengers!.length} from their dials (hash check)`);
  const again = await writePlan(db, qp.plan!);
  if (again.conditions !== 0) return ind(`rerun: the same plan wrote ${again.conditions} row(s), not 0`);
  log('check rerun: PASS — the same plan again writes 0 rows');
  log(`${TOKEN}=QUEUED — round=${q.round} run=${q.runId} challengers=${qp.challengers!.length} parents=${qp.parents!.length} inserted=${w.conditions}`);
  return 0;
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  try {
    const round = Number(argOf('--round', argv));
    const q = ROUND_QUEUES.find((x) => x.round === round);
    if (!q) { console.log(`${TOKEN}=INDETERMINATE — --round ${String(argOf('--round', argv))}: no recorded round of that number in evolve-rounds.ts`); return 3; }
    if (argv.includes('--dry-run')) {
      const qp = queuePlanOf(q);
      if (qp.refuse !== null) { console.log(`${TOKEN}=INDETERMINATE — ${qp.refuse}`); return 3; }
      for (const c of qp.plan!.conditions) console.log(`plan: ${c.origin} ${c.id} ${c.scope.tf}|${c.scope.servedSide}|${c.bracket.id} ${c.dials.sideRule} floor ${c.dials.floor}${c.parentId ? ` parent ${c.parentId}` : ''}`);
      console.log(`${TOKEN}=INDETERMINATE — --dry-run: nothing written (${qp.plan!.conditions.length} row(s) planned)`);
      return 3;
    }
    if (!isPgBackend()) { console.log(`${TOKEN}=INDETERMINATE — DATABASE_URL is required`); return 3; }
    const db: Db = { query: (sql, params) => dbQuery(sql, [...params]) };
    return await queueInsert(db, q, (l) => console.log(l));
  } catch (e) {
    console.log(`${TOKEN}=INDETERMINATE — a thrown error: ${e instanceof Error ? e.message : String(e)}`);
    return 3;
  }
}

if (require.main === module) void runScript('evolve-queue', main);
