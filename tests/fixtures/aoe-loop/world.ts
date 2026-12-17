// AOE-LIVE-LOOP-W1 (T10) — the two fixture worlds of tests/unit/aoe-loop.test.ts. Synthetic only: no real price, no
// outcome, nothing here is a figure.
//
//   replay   T12's nightly world (tests/fixtures/condition-registry/nightly-world.ts) in a Postgres: `signals`, 060, 062
//            and 063. The REAL nightly writes one night, then the loop runs 22 h 45 min later over what it stored. Two
//            BINANCE gate cells (5m long with a queued floor challenger, 5m short) and their BYBIT check cells.
//   life     T7's fixture cell (gate-self-test.ts FX_INC) under a scripted nightly, week by week, until its one
//            challenger has been promoted, kept, demoted, cooled down, judged again and retired.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { registrationShaOf, sha256Hex } from '../../../src/scripts/expectancy/bench/bench-pass.js';
import { DAY_MS, RHO_WINDOW, type Registered } from '../../../src/scripts/expectancy/bench/bench-spec.js';
import type { RoundQueue } from '../../../src/scripts/expectancy/evolve/evolve-queue.js';
import { GATE_REGISTERED, type GateRegistered } from '../../../src/scripts/expectancy/gate/gate-spec.js';
import type { ArmSpec } from '../../../src/scripts/expectancy/gate/gate-self-test.js';
import { tradesFor } from '../../../src/scripts/expectancy/gate/gate-self-test.js';
import { pgLoopStore, type LoopStore } from '../../../src/scripts/expectancy/loop/loop-db.js';
import type { LoopIo } from '../../../src/scripts/expectancy/loop/loop-run.js';
import { fxSpreadRows } from '../../../src/scripts/expectancy/loop/loop-self-test.js';
import { nightlyIo } from '../../../src/scripts/expectancy/registry/nightly-archive.js';
import { pgStore } from '../../../src/scripts/expectancy/registry/nightly-store.js';
import { liveArchiveSource } from '../../../src/scripts/expectancy/registry/registry-archive.js';
import { liveRowPages, writePlan, type Db } from '../../../src/scripts/expectancy/registry/registry-db.js';
import { liveRun, type LiveRow, type TradeRow, type WritePlan } from '../../../src/scripts/expectancy/registry/registry-live.js';
import { nightlyRun, type NightlyResult } from '../../../src/scripts/expectancy/registry/registry-nightly.js';
import { FLOORS, conditionOf, incumbentOf, type Condition } from '../../../src/scripts/expectancy/registry/registry-spec.js';
import { C, NIGHTS, R as R12, RHO, binanceAt, bybitMonthAt, bybitRestAt, fakeClock, pagesOf, rowsAt, worldRows } from '../condition-registry/nightly-world.js';

export const ROOT = join(__dirname, '..', '..', '..');
export const migration = (f: string): string => readFileSync(join(ROOT, 'migrations', f), 'utf8');
export const HOUR = 3_600_000;

const dirs: string[] = [];
export const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
export const cleanTmp = (): void => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); };
export const fileOf = (text: string): string => { const f = join(tmp('t10-rho-'), 'rho.json'); writeFileSync(f, text); return f; };

// ── the store ───────────────────────────────────────────────────────────────────────────────────────────────────────
export const dbOf = (pg: PGlite): Db => ({ query: async <T>(sql: string, params: readonly unknown[]) => (await pg.query(sql, [...params])).rows as T[] });
export async function loopPg(): Promise<PGlite> {
  const pg = await PGlite.create();
  await pg.exec('CREATE TABLE signals (id BIGINT PRIMARY KEY, created_at BIGINT NOT NULL, coin TEXT NOT NULL, signal TEXT NOT NULL, confidence INTEGER NOT NULL, timeframe TEXT NOT NULL, exchange TEXT NOT NULL, regime TEXT, rule_config_id TEXT, verdict_rule_version SMALLINT)');
  for (const f of ['060_aoe_condition_registry.sql', '062_aoe_condition_nightly.sql', '063_aoe_loop_records.sql']) await pg.exec(migration(f));
  return pg;
}
export async function putSignals(pg: PGlite, rows: readonly LiveRow[]): Promise<void> {
  for (const r of rows) {
    await pg.query('INSERT INTO signals (id, created_at, coin, signal, confidence, timeframe, exchange, regime, rule_config_id, verdict_rule_version) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)',
      [r.id, r.createdAt, r.coin, r.signal, r.confidence, r.timeframe, r.exchange, r.regime, r.ruleConfigId, r.verdictRuleVersion]);
  }
}
/** Breaks an insert-only table on purpose, as no role of the app can: its row trigger off for one statement. */
export async function tamper(pg: PGlite, table: string, sql: string): Promise<void> {
  await pg.exec(`ALTER TABLE ${table} DISABLE TRIGGER ${table}_insert_only; ${sql}; ALTER TABLE ${table} ENABLE TRIGGER ${table}_insert_only;`);
}
export const countOf = async (pg: PGlite, table = 'aoe_loop_records'): Promise<number> => Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);
/** The loop's I/O over one Postgres, as loop-run.ts opens it. */
export const ioOf = (pg: PGlite, spreads: LoopIo['spreads'], store: LoopStore = pgLoopStore(dbOf(pg))): LoopIo => ({
  store, records: pgStore(dbOf(pg)), rows: (fromS) => liveRowPages(dbOf(pg), fromS, 50), spreads, close: async () => undefined,
});

// ── the replay world ────────────────────────────────────────────────────────────────────────────────────────────────
export const NIGHT = NIGHTS[3];
export const LOOP_AT = NIGHT + 22.75 * HOUR;
export const RHO_TEXT = `${JSON.stringify({ rho: RHO, window: { from: new Date(RHO_WINDOW.fromMs).toISOString(), to: new Date(RHO_WINDOW.endMs).toISOString(), source: 'Binance spot: fixture, not a read' } })}\n`;
export const R: Registered = { ...R12, rhoSha256: sha256Hex(RHO_TEXT) };
export const G: GateRegistered = { ...GATE_REGISTERED, t4RegistrationSha: registrationShaOf(R) };
export const cShort = incumbentOf('BYBIT', '5m', 'short', 'S2@0.5h');
/** One dial from the served BINANCE long incumbent: a higher confidence floor. */
export const aFloor = conditionOf(C.aLong.scope, { ...C.aLong.dials, floor: FLOORS[1] }, 'challenger', C.aLong.id);
export const REPLAY_CONDITIONS: Condition[] = [C.aLong, C.bShort, C.cLong, cShort, aFloor];
export const FRAME: RoundQueue = {
  round: 1, runId: 'evolve-r0001', queue: [],
  frame: [C.aLong, C.bShort].map((c) => ({ venue: c.scope.venue, tf: c.scope.tf, servedSide: c.scope.servedSide, bracket: c.bracket.id, incumbentId: c.id })),
};
export const spreadRows = fxSpreadRows(5, [['BINANCE', 'AAA'], ['BINANCE', 'BBB'], ['BYBIT', 'CCC']]);
/** The night's rows, and one call under a NEW rule_config_id made after the nightly's clock: read, it would open an era. */
export const REPLAY_ROWS: LiveRow[] = (() => {
  const rows = worldRows(), last = rows.reduce((n, r) => Math.max(n, r.id), 0);
  const base = rows.find((r) => r.coin === 'AAA' && r.signal === 'BUY')!;
  return [...rows, { ...base, id: last + 1, createdAt: Math.floor((NIGHT + 2 * HOUR) / 1000), ruleConfigId: 'cfgLater' }].sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
})();

/** The real nightly at NIGHT, writing to Postgres as condition-scorer.ts does. */
export async function storeNight(pg: PGlite): Promise<NightlyResult> {
  const db = dbOf(pg), root = tmp('t10-n-'), clock = fakeClock(NIGHT);
  const io = nightlyIo(root, { clock, getJson: bybitRestAt(clock, { nightMs: NIGHT }), fetchOne: binanceAt(NIGHT, {}) }), archive = liveArchiveSource(root, 0, io);
  try {
    return await nightlyRun({ nowMs: NIGHT, rows: pagesOf(rowsAt(REPLAY_ROWS, NIGHT)), conditions: REPLAY_CONDITIONS, archive, io, rho: RHO, R, store: pgStore(db), write: (p) => writePlan(db, p), log: () => undefined });
  } finally { await archive.close(); }
}
/** T6's oracle over the same rows at the same clock: every trade of every powered window, re-derived from the archive. */
export async function oraclePlan(conditions: readonly Condition[]): Promise<WritePlan> {
  const archive = liveArchiveSource(tmp('t10-o-'), NIGHT, { fetchOne: binanceAt(NIGHT, {}), fetchBybitMonth: bybitMonthAt(NIGHT, {}) });
  const write = async (p: WritePlan): Promise<{ conditions: number; trades: number; scores: number }> => ({ conditions: 0, trades: 0, scores: p.items.length });
  try {
    return (await liveRun({ nowMs: NIGHT, source: 'db', rows: rowsAt(REPLAY_ROWS, NIGHT), conditions, archive, rho: RHO, R, write, log: () => undefined })).plan;
  } finally { await archive.close(); }
}

// ── the life ────────────────────────────────────────────────────────────────────────────────────────────────────────
/** The fixture day of each round: weekly, with one longer wait after the cool-down so a fresh window can fill. */
export const LIFE_DAYS = [12, 24, 31, 38, 45, 52, 59, 66, 73, 115, 122, 129, 136, 143];
/** The fade's whole life in phases: flat against its random arm, a winning week, a fair week, a losing week, flat. */
const PHASES: ArmSpec[] = [
  { fromDay: 0, days: 24, perDay: 10, p: 0.5, pRandom: 0.5, salt: 21 },
  { fromDay: 24, days: 6, perDay: 10, p: 1, pRandom: 0.33, salt: 22 },
  { fromDay: 30, days: 8, perDay: 10, p: 0.62, pRandom: 0.33, salt: 23 },
  { fromDay: 38, days: 7, perDay: 10, p: 0, pRandom: 0.33, salt: 24 },
  { fromDay: 45, days: 100, perDay: 10, p: 0.5, pRandom: 0.5, salt: 25 },
];
export const fadeTrades = (c: Condition): TradeRow[] => PHASES.flatMap((p) => tradesFor(c, p));
export const dayOfMs = (ms: number): number => Math.floor(ms / DAY_MS);
