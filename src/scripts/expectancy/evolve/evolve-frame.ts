// expectancy/evolve/evolve-frame.ts — AOE-CONDITION-EVOLVE-W1 design item 1: the gate cells and their incumbents.
//
// T7's gate cell is (venue, timeframe, served side) with ONE incumbent; T6 seeds one incumbent per bracket. The rule
// that picks it (registered here, the single derivation T10 projects its round's cells from):
//   a cell's incumbent is its registry incumbent at the FRAME BRACKET — the bracket whose incumbent has the highest
//   bench LB(E) on T16's rebound read, READ score rows only; ties by point E, then BRACKET_MENU order;
//   a (timeframe, side) with no READ incumbent has no gate cell.
// PURE: the rows are an argument. The output is in DECISION_GRID order, long before short, whatever the rows' order.
import { BRACKET_MENU, bracketId } from '../brackets.js';
import { DECISION_GRID } from '../bench/bench-spec.js';
import { incumbentOf, type Condition } from '../registry/registry-spec.js';

/** The fields of a registry bench row (registry-bench.ts `benchPass`) the frame reads. */
export interface FrameRow {
  conditionId: string; venue: string; tf: string; servedSide: string; sideRule: string; shape: string; holdH: number;
  regime: string; floor: number; origin: string; status: string; e: number | null; lbE: number | null;
}
/** One gate cell: its scope, its frame bracket and the incumbent there. */
export interface GateCell { venue: string; tf: string; servedSide: 'long' | 'short'; bracket: string; incumbent: Condition }

const SIDE_ORDER = ['long', 'short'];
const menuIndex = (id: string): number => BRACKET_MENU.findIndex((b) => b.id === id);

/** The gate cells of `venue` and their incumbents, or the first refusal (a malformed READ row) by name. */
export function cellIncumbentOf(rows: readonly FrameRow[], venue: string): { cells: GateCell[]; refuse: string | null } {
  const best = new Map<string, { row: FrameRow; c: Condition; at: number }>();
  for (const row of rows) {
    if (row.venue !== venue || row.origin !== 'incumbent' || row.status !== 'READ') continue;
    const bid = bracketId(row.shape, row.holdH), at = menuIndex(bid);
    if (at < 0) return { cells: [], refuse: `frame: row ${row.conditionId} names bracket ${bid}, not a BRACKET_MENU pair` };
    if (row.servedSide !== 'long' && row.servedSide !== 'short') return { cells: [], refuse: `frame: row ${row.conditionId} names served side ${JSON.stringify(row.servedSide)}` };
    let c: Condition;
    try { c = incumbentOf(venue, row.tf, row.servedSide, bid); } catch (e) { return { cells: [], refuse: `frame: row ${row.conditionId}: ${e instanceof Error ? e.message : String(e)}` }; }
    if (c.id !== row.conditionId) return { cells: [], refuse: `frame: row ${row.conditionId} is not the incumbent of ${row.tf}|${row.servedSide}|${bid} (its id is ${c.id})` };
    if (typeof row.lbE !== 'number' || !Number.isFinite(row.lbE) || typeof row.e !== 'number' || !Number.isFinite(row.e)) {
      return { cells: [], refuse: `frame: READ row ${row.conditionId} carries no finite LB(E) and E` };
    }
    const k = `${row.tf}|${row.servedSide}`, cur = best.get(k);
    if (cur?.c.id === c.id) return { cells: [], refuse: `frame: row ${row.conditionId} twice` };
    const wins = cur === undefined || row.lbE > cur.row.lbE! || (row.lbE === cur.row.lbE && (row.e > cur.row.e! || (row.e === cur.row.e && at < cur.at)));
    if (wins) best.set(k, { row, c, at });
  }
  const cells: GateCell[] = [];
  for (const g of DECISION_GRID) for (const side of SIDE_ORDER) {
    const b = best.get(`${g.tf}|${side}`);
    if (b) cells.push({ venue, tf: g.tf, servedSide: side as 'long' | 'short', bracket: b.c.bracket.id, incumbent: b.c });
  }
  const unknown = [...best.keys()].filter((k) => !DECISION_GRID.some((g) => k.startsWith(`${g.tf}|`)));
  if (unknown.length > 0) return { cells: [], refuse: `frame: timeframe(s) with no decision grid: ${unknown.join(', ')}` };
  return { cells, refuse: null };
}
