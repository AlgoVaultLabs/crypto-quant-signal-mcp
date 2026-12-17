// expectancy/loop/loop-db.ts — AOE-LIVE-LOOP-W1: what the loop reads of the registry, and its one insert-only ledger.
//
// In: 060's aoe_conditions and aoe_condition_scores, and migration 063's aoe_loop_records. Out: aoe_loop_records only. A
// cycle is ONE INSERT with no ON CONFLICT: the gate's records of the round, then its CYCLE record. The primary key
// (gate, round, seq) makes a second writer of the same round fail as a whole, so a crash or a race leaves all of a round
// or nothing; 063's triggers refuse the rest. The record is stored as the exact JSON text it was written as.
import type { GateRecord } from '../gate/gate-round.js';
import { readChallengers, type Db } from '../registry/registry-db.js';
import type { ScoreRow } from '../registry/registry-live.js';
import type { Condition } from '../registry/registry-spec.js';
import type { CycleRecord } from './loop-spec.js';

export type LoopRecord = GateRecord | CycleRecord;
/** One aoe_loop_records row, camelCase; `record` parsed. */
export interface LoopRow { gate: string; round: number; seq: number; source: 'gate' | 'loop'; kind: string; runId: string; timeMs: number; record: LoopRecord }

export interface LoopStore {
  /** Every record written under this gate, in (round, seq) order. */
  ledger(gate: string): Promise<LoopRow[]>;
  newestRun(): Promise<{ runId: string; scoredAtMs: number } | null>;
  scores(runId: string): Promise<ScoreRow[]>;
  /** The challengers, each rebuilt from its dials (registry-db.ts `readChallengers`). */
  challengers(): Promise<Condition[]>;
  /** Every registered condition's first_run_id, by id. */
  firstRuns(): Promise<Map<string, string>>;
  /** One whole cycle, or a throw with none of it stored. */
  append(rows: readonly LoopRow[]): Promise<void>;
}

const COLS = ['gate', 'round', 'seq', 'source', 'kind', 'run_id', 'time_ms', 'record'] as const;
const num = (x: unknown): number | null => (x === null || x === undefined ? null : Number(x));
const str = (x: unknown): string | null => (x === null || x === undefined ? null : String(x));

/** A stored score row, as registry-db.ts `writePlan` wrote it. */
const scoreRowOf = (r: Record<string, unknown>): ScoreRow => ({
  conditionId: String(r.condition_id), runId: String(r.run_id), scoredAtMs: Number(r.scored_at_ms), status: r.status as ScoreRow['status'], verdict: str(r.verdict), reason: String(r.reason),
  era: str(r.era), n: num(r.n), nEff: num(r.n_eff), days: num(r.days), e: num(r.e), lbE: num(r.lb_e), ubE: num(r.ub_e), eRandom: num(r.e_random), deltaE: num(r.delta_e),
  lbDeltaE: num(r.lb_delta_e), ubDeltaE: num(r.ub_delta_e), maxLosingStreak: num(r.max_losing_streak), maxDrawdownR: num(r.max_drawdown_r), powerMultiple: num(r.power_multiple),
  pending: Number(r.pending), sealed: str(r.sealed) as ScoreRow['sealed'], drops: String(r.drops), costBasis: String(r.cost_basis),
});

export function pgLoopStore(db: Db): LoopStore {
  return {
    async ledger(gate) {
      const rows = await db.query<Record<string, unknown>>(`SELECT ${COLS.join(', ')} FROM aoe_loop_records WHERE gate = $1 ORDER BY round, seq`, [gate]);
      return rows.map((r) => ({
        gate: String(r.gate), round: Number(r.round), seq: Number(r.seq), source: r.source as LoopRow['source'], kind: String(r.kind), runId: String(r.run_id), timeMs: Number(r.time_ms),
        record: JSON.parse(String(r.record)) as LoopRecord,
      }));
    },
    async newestRun() {
      const [r] = await db.query<Record<string, unknown>>('SELECT run_id, scored_at_ms FROM aoe_condition_scores ORDER BY scored_at_ms DESC, run_id DESC LIMIT 1', []);
      return r === undefined ? null : { runId: String(r.run_id), scoredAtMs: Number(r.scored_at_ms) };
    },
    async scores(runId) {
      return (await db.query<Record<string, unknown>>('SELECT * FROM aoe_condition_scores WHERE run_id = $1 ORDER BY condition_id', [runId])).map(scoreRowOf);
    },
    challengers: () => readChallengers(db),
    async firstRuns() {
      const rows = await db.query<Record<string, unknown>>('SELECT condition_id, first_run_id FROM aoe_conditions', []);
      return new Map(rows.map((r) => [String(r.condition_id), String(r.first_run_id)] as const));
    },
    async append(rows) {
      const values = rows.map((_, i) => `(${COLS.map((__, j) => `$${i * COLS.length + j + 1}`).join(', ')})`).join(', ');
      const got = await db.query(`INSERT INTO aoe_loop_records (${COLS.join(', ')}) VALUES ${values} RETURNING 1 AS ok`,
        rows.flatMap((r) => [r.gate, r.round, r.seq, r.source, r.kind, r.runId, r.timeMs, JSON.stringify(r.record)]));
      if (got.length !== rows.length) throw new Error(`aoe_loop_records took ${got.length} of ${rows.length} rows`);
    },
  };
}
