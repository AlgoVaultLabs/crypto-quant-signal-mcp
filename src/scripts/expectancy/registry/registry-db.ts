// expectancy/registry/registry-db.ts — AOE-CONDITION-REGISTRY-W1: the live read's rows in, the registry's rows out.
//
// In: the emitted arm of `signals` from T3's capture start, the columns the live read needs and nothing else — no
// stored outcome is ever selected (R comes only from the path). Out: migrations/060's three tables, INSERT only:
// every statement is `INSERT … ON CONFLICT DO NOTHING RETURNING 1`, so a rerun of a stored run writes nothing and the
// count of rows written is exact. 060's triggers refuse the rest on the database side too.
import { baseCallOf } from '../../../lib/aoe-router.js';
import { REGISTRY_VERSION, canonicalDials, conditionOf, type Condition, type Origin, type SideRule } from './registry-spec.js';
import type { LiveRow, ScoreRow, TradeRow, WritePlan, Written } from './registry-live.js';

export interface Db { query<T = Record<string, unknown>>(sql: string, params: readonly unknown[]): Promise<T[]> }

/** The live read's columns of `signals`, in served order; $1 = the first created_at (epoch seconds) read. */
export const LIVE_ROWS_SQL = 'SELECT id, created_at, coin, signal, confidence, timeframe, exchange, regime, rule_config_id, verdict_rule_version FROM signals WHERE created_at >= $1 ORDER BY created_at, id';

/** One row as the scorer reads it: its BASE call. A row an AOE route served carries the route in its config id, and is
 *  turned back here into the side and id the current rule would have served (aoe-router.ts `baseCallOf`). */
const liveRowOf = (r: Record<string, unknown>): LiveRow => ({
  id: Number(r.id), createdAt: Number(r.created_at), coin: String(r.coin), confidence: Number(r.confidence),
  timeframe: String(r.timeframe), exchange: String(r.exchange), regime: r.regime === null || r.regime === undefined ? null : String(r.regime),
  ...baseCallOf({ signal: String(r.signal), ruleConfigId: r.rule_config_id === null || r.rule_config_id === undefined ? null : String(r.rule_config_id) }),
  verdictRuleVersion: r.verdict_rule_version === null || r.verdict_rule_version === undefined ? null : Number(r.verdict_rule_version),
});

export async function readLiveRows(db: Db, fromS: number): Promise<LiveRow[]> {
  const rows = await db.query<Record<string, unknown>>(LIVE_ROWS_SQL, [fromS]);
  return rows.map(liveRowOf);
}

/** LIVE_ROWS_SQL's rows, served order, in pages through ONE server-side cursor inside a READ ONLY transaction: one scan
 *  and one sort, and the client holds a page at a time — so the incremental scorer (registry-nightly.ts) streams a year
 *  of rows without holding them (AOE-CONDITION-NIGHTLY-W1). `db` must be ONE connection (a pool would lose the cursor
 *  between statements; that throws, it never reads short). The transaction ends before the first page is used. */
export async function* liveRowPages(db: Db, fromS: number, page = 50_000): AsyncIterable<LiveRow[]> {
  if (!Number.isSafeInteger(fromS) || !Number.isSafeInteger(page) || page <= 0) throw new Error(`liveRowPages: bad bounds ${fromS} ${page}`);
  await db.query('BEGIN READ ONLY', []);
  let open = true;
  try {
    await db.query(`DECLARE aoe_live_rows NO SCROLL CURSOR FOR ${LIVE_ROWS_SQL.replace('$1', String(fromS))}`, []);
    for (;;) {
      const rows = (await db.query<Record<string, unknown>>(`FETCH FORWARD ${page} FROM aoe_live_rows`, [])).map(liveRowOf);
      if (rows.length < page) { await db.query('COMMIT', []); open = false; }
      if (rows.length > 0) yield rows;
      if (!open) return;
    }
  } finally {
    if (open) await db.query('ROLLBACK', []);
  }
}

/** The challengers T8 inserted, each rebuilt from its dials; a row whose dials do not hash to its id is refused. */
export async function readChallengers(db: Db): Promise<Condition[]> {
  const rows = await db.query<Record<string, unknown>>(
    "SELECT condition_id, venue, timeframe, served_side, side_rule, bracket, regime_filter, confidence_floor, origin, parent_id FROM aoe_conditions WHERE origin = 'challenger' ORDER BY condition_id", []);
  return rows.map((r) => {
    const [shape, hold] = String(r.bracket).split('@');
    const c = conditionOf(
      { venue: String(r.venue), tf: String(r.timeframe), servedSide: r.served_side as 'long' | 'short' },
      { sideRule: r.side_rule as SideRule, shape, holdH: Number(hold.replace(/h$/, '')), regime: String(r.regime_filter), floor: Number(r.confidence_floor) },
      r.origin as Origin, r.parent_id === null ? null : String(r.parent_id),
    );
    if (c.id !== r.condition_id) throw new Error(`aoe_conditions ${String(r.condition_id)}: its dials hash to ${c.id}`);
    return c;
  });
}

const CONDITION_COLS = ['condition_id', 'registry_version', 'dials', 'venue', 'timeframe', 'served_side', 'side_rule', 'bracket', 'regime_filter', 'confidence_floor', 'origin', 'parent_id', 'first_run_id'] as const;
const TRADE_COLS = ['condition_id', 'arm', 'call_key', 'era', 'run_id', 'coin', 'entry_ms', 'exit_ms', 'kind', 'stop_pct', 'mark_pct', 'funding_pct', 'net_r'] as const;
const SCORE_COLS = [
  'condition_id', 'run_id', 'scored_at_ms', 'status', 'verdict', 'reason', 'era', 'n', 'n_eff', 'days', 'e', 'lb_e', 'ub_e', 'e_random', 'delta_e', 'lb_delta_e', 'ub_delta_e',
  'max_losing_streak', 'max_drawdown_r', 'power_multiple', 'pending', 'sealed', 'drops', 'cost_basis',
] as const;
const TRADE_BATCH = 500;

/** One multi-row INSERT … ON CONFLICT DO NOTHING; returns the rows it inserted. */
async function insert(db: Db, table: string, cols: readonly string[], rows: ReadonlyArray<readonly unknown[]>): Promise<number> {
  if (rows.length === 0) return 0;
  const values = rows.map((r, i) => `(${r.map((_, j) => `$${i * cols.length + j + 1}`).join(', ')})`).join(', ');
  const got = await db.query(`INSERT INTO ${table} (${cols.join(', ')}) VALUES ${values} ON CONFLICT DO NOTHING RETURNING 1 AS ok`, rows.flat());
  return got.length;
}

const conditionRow = (c: Condition, runId: string): unknown[] =>
  [c.id, REGISTRY_VERSION, canonicalDials(c.scope, c.dials), c.scope.venue, c.scope.tf, c.scope.servedSide, c.dials.sideRule, c.bracket.id, c.dials.regime, c.dials.floor, c.origin, c.parentId, runId];
const tradeRow = (t: TradeRow): unknown[] =>
  [t.conditionId, t.arm, t.callKey, t.era, t.runId, t.coin, t.entryMs, t.exitMs, t.kind, t.stopPct, t.markPct, t.fundingPct, t.netR];
const scoreRow = (s: ScoreRow): unknown[] => [
  s.conditionId, s.runId, s.scoredAtMs, s.status, s.verdict, s.reason, s.era, s.n, s.nEff, s.days, s.e, s.lbE, s.ubE, s.eRandom, s.deltaE, s.lbDeltaE, s.ubDeltaE,
  s.maxLosingStreak, s.maxDrawdownR, s.powerMultiple, s.pending, s.sealed, s.drops, s.costBasis,
];

/** Writes a plan: the registry rows (parents first), then per item its trades, then its score row. */
export async function writePlan(db: Db, p: WritePlan): Promise<Written> {
  const out: Written = { conditions: 0, trades: 0, scores: 0 };
  for (const c of p.conditions) out.conditions += await insert(db, 'aoe_conditions', CONDITION_COLS, [conditionRow(c, p.runId)]);
  for (const it of p.items) {
    for (let i = 0; i < it.trades.length; i += TRADE_BATCH) out.trades += await insert(db, 'aoe_condition_trades', TRADE_COLS, it.trades.slice(i, i + TRADE_BATCH).map(tradeRow));
    out.scores += await insert(db, 'aoe_condition_scores', SCORE_COLS, [scoreRow(it.score)]);
  }
  return out;
}
