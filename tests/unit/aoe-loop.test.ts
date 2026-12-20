// tests/unit/aoe-loop.test.ts — AOE-LIVE-LOOP-W1 (ARC-AOE-AUTOTUNE T10): the weekly loop.
//
// Synthetic inputs only: no figure from any read enters this public repo. Each spec mutant of CH1 (AC1.4) turns at
// least one test here red; the vault evidence file records the mutation run.
//   AC1.1 replay    the real nightly writes a Postgres store, then the loop runs over it; its gate input is the one
//                   T6's oracle (`liveRun`) gives on the same rows.
//   AC1.2 a life    fourteen rounds over Postgres, each read back and decided as it would be from memory.
//   AC1.3 refusals  one verdict line each, and nothing written.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { AoeRoute } from '../../src/lib/aoe-route-assignment.js';
import { AOE_ROUTER_ENV, servingIdOf } from '../../src/lib/aoe-router.js';
import { DAY_MS, REGISTERED } from '../../src/scripts/expectancy/bench/bench-spec.js';
import { ROUND_QUEUES } from '../../src/scripts/expectancy/evolve/evolve-rounds.js';
import { gateRound, type DecisionRecord, type GateInput, type GateRecord } from '../../src/scripts/expectancy/gate/gate-round.js';
import { GATE_REGISTERED, gateShaOf } from '../../src/scripts/expectancy/gate/gate-spec.js';
import { FX_INC, challengerOf } from '../../src/scripts/expectancy/gate/gate-self-test.js';
import { actionsOf, captureInputOf, cellsOf, challengeOf, countsOf, diagnoseOf, holdOut, ledgerStateOf, nightlyInputOf, queuePlanOf, replaySetOf, scoreDiff } from '../../src/scripts/expectancy/loop/loop-cells.js';
import { pgLoopStore, type LoopRow, type LoopStore } from '../../src/scripts/expectancy/loop/loop-db.js';
import { loopRun, loopTokenOf, type LoopDeps, type LoopIo, type LoopResult } from '../../src/scripts/expectancy/loop/loop-run.js';
import {
  FX_CHECK, FX_FADE, FX_FRAME, LOOP_G, LOOP_R, LOOP_RHO, fxNightly, fxNow, fxRun, fxSpreadRows, loopSelfTest, memoryLoopStore, type FxRun,
} from '../../src/scripts/expectancy/loop/loop-self-test.js';
import { LOOP_RULES, type CycleRecord } from '../../src/scripts/expectancy/loop/loop-spec.js';
import { memoryStore } from '../../src/scripts/expectancy/registry/nightly-store.js';
import { writePlan } from '../../src/scripts/expectancy/registry/registry-db.js';
import type { ScoreRow } from '../../src/scripts/expectancy/registry/registry-live.js';
import { FLOORS, conditionOf, incumbentOf, type Condition } from '../../src/scripts/expectancy/registry/registry-spec.js';
import { C } from '../fixtures/condition-registry/nightly-world.js';
import {
  FRAME, G, HOUR, LIFE_DAYS, LOOP_AT, NIGHT, R, REPLAY_CONDITIONS, RHO_TEXT, ROOT, aFloor, cShort, cleanTmp, countOf, dbOf, fadeTrades, fileOf, ioOf, loopPg, migration, oraclePlan, putSignals, REPLAY_ROWS,
  spreadRows, storeNight, tamper,
} from '../fixtures/aoe-loop/world.js';

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 }); // Postgres in process and a real nightly: not a 5 s case
afterAll(cleanTmp);

const VERDICT = /^AOE_LOOP_VERDICT=/;
const PASS_AT = (nowMs: number): string => `PASS@${new Date(nowMs - 12 * HOUR).toISOString()}`;
const gateRecords = (rows: readonly LoopRow[], round?: number): GateRecord[] => rows.filter((r) => r.source === 'gate' && (round === undefined || r.round === round)).map((r) => r.record as GateRecord);
/** Runs the loop and returns what it printed and what it gave the gate. */
async function ran(d: Omit<LoopDeps, 'log'>): Promise<LoopResult & { log: string[]; input: GateInput | null }> {
  const log: string[] = [];
  let input: GateInput | null = null;
  const r = await loopRun({ ...d, log: (l) => { log.push(l); }, gate: (i, g) => { input = i; return (d.gate ?? gateRound)(i, g); } });
  expect(log.filter((l) => VERDICT.test(l)), 'exactly one verdict line, last').toEqual([log[log.length - 1]]);
  expect(log[log.length - 1]).toBe(r.line);
  expect(r.code).toBe(r.line.startsWith('AOE_LOOP_VERDICT=RECORDED — ') ? 0 : 3);
  return { ...r, log, input };
}

// ══ AC1.1: the replay ═══════════════════════════════════════════════════════════════════════════════════════════════
describe('AC1.1 the loop scores by replaying the newest nightly run', () => {
  let pg: PGlite, rhoFile: string;
  const deps = (over: Partial<LoopDeps> = {}): Omit<LoopDeps, 'log'> => ({ nowMs: LOOP_AT, R, G, frame: FRAME, rhoFile, capture: PASS_AT(LOOP_AT), open: async () => ioOf(pg, spreadRows), routes: [], env: {}, ...over });
  const stored = async (): Promise<ScoreRow[]> => pgLoopStore(dbOf(pg)).scores('live-2027-02-13');
  beforeAll(async () => {
    rhoFile = fileOf(RHO_TEXT);
    pg = await loopPg();
    await putSignals(pg, REPLAY_ROWS);
    const n = await storeNight(pg);
    expect(n.line).toMatch(/^CONDITION_SCORER_VERDICT=WROTE/);
  });
  afterAll(async () => { await pg.close(); });

  it('one stored field changed: INDETERMINATE, the field named, nothing written', async () => {
    const was = (await stored()).find((s) => s.conditionId === aFloor.id)!;
    await tamper(pg, 'aoe_condition_scores', `UPDATE aoe_condition_scores SET max_drawdown_r = max_drawdown_r + 1e-9 WHERE condition_id = '${aFloor.id}'`);
    const r = await ran(deps());
    expect(r.line).toBe(`AOE_LOOP_VERDICT=INDETERMINATE — ${aFloor.id.slice(0, 12)} replays differently from its stored row in maxDrawdownR; nothing written`);
    expect(r.input).toBeNull();
    expect(await countOf(pg)).toBe(0);
    await pg.query('SELECT 1');
    await tamper(pg, 'aoe_condition_scores', `UPDATE aoe_condition_scores SET max_drawdown_r = ${was.maxDrawdownR} WHERE condition_id = '${aFloor.id}'`);
    expect((await stored()).find((s) => s.conditionId === aFloor.id)).toEqual(was);
  });

  it('a record the store lacks: INDETERMINATE, nothing written, and no archive is asked for it', async () => {
    const [part] = (await pg.query<Record<string, unknown>>(`SELECT * FROM aoe_condition_records WHERE venue = 'BINANCE' AND traded_side = 'long' ORDER BY coin, day_ms, part LIMIT 1`)).rows;
    await tamper(pg, 'aoe_condition_records', `DELETE FROM aoe_condition_records WHERE venue = 'BINANCE' AND traded_side = 'long' AND coin = '${String(part.coin)}' AND day_ms = ${String(part.day_ms)} AND part = ${String(part.part)}`);
    const r = await ran(deps());
    expect(r.line).toMatch(/^AOE_LOOP_VERDICT=INDETERMINATE — [0-9a-f]{12} did not replay: .*the replay loads nothing/);
    expect(await countOf(pg)).toBe(0);
    const cols = Object.keys(part);
    await pg.query(`INSERT INTO aoe_condition_records (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map((k) => part[k]));
  });

  it('its gate input is byte-equal to the one built from T6\'s oracle plan on the same rows, and the cycle is stored whole', async () => {
    const before = { facts: await countOf(pg, 'aoe_condition_facts'), records: await countOf(pg, 'aoe_condition_records'), scores: await countOf(pg, 'aoe_condition_scores'), trades: await countOf(pg, 'aoe_condition_trades') };
    const r = await ran(deps());
    expect(r.line).toMatch(/^AOE_LOOP_VERDICT=RECORDED — round=1 counts=true challenge=UNCHANGED route=UNCHANGED actions=0 run=live-2027-02-13 .*red=none$/);
    const input = r.input!, by = (a: string, b: string): number => (a < b ? -1 : 1);

    // The oracle re-derives every trade from the archive; the conditions are the queued challenger and what its cell serves.
    const judged = [C.aLong, aFloor].sort((a, b) => by(a.id, b.id)), oracle = await oraclePlan(judged);
    const items = judged.map((c) => oracle.items.find((i) => i.score.conditionId === c.id)!);
    expect(items.every((i) => i.score.status === 'READ' && i.trades.length > 0)).toBe(true);
    const dials = (c: Condition) => ({ conditionId: c.id, venue: c.scope.venue, timeframe: c.scope.tf, servedSide: c.scope.servedSide, sideRule: c.dials.sideRule, bracket: c.bracket.id, regimeFilter: c.dials.regime, confidenceFloor: c.dials.floor, origin: c.origin, parentId: c.parentId, firstRunId: 'live-2027-02-13' });
    const cell = (c: Condition, ids: string[]) => ({ venue: c.scope.venue, timeframe: c.scope.tf, servedSide: c.scope.servedSide, incumbentId: c.id, servingId: c.id, challengerIds: ids });
    const want: GateInput = {
      round: 1, timeMs: LOOP_AT, rho: RHO_TEXT,
      conditions: [...REPLAY_CONDITIONS].sort((a, b) => by(a.id, b.id)).map(dials),
      cells: [cell(C.aLong, [aFloor.id]), cell(C.bShort, []), cell(C.cLong, []), cell(cShort, [])],
      trades: items.flatMap((i) => i.trades),
      scores: items.map(({ score: s }) => ({ conditionId: s.conditionId, era: s.era, n: s.n, nEff: s.nEff, days: s.days, maxLosingStreak: s.maxLosingStreak, maxDrawdownR: s.maxDrawdownR })),
      ledger: [],
      spreads: { instrument: input.spreads.instrument, window: { fromMs: LOOP_AT - 28 * DAY_MS, toMs: LOOP_AT }, rows: [['BINANCE', 'AAA'], ['BINANCE', 'BBB'], ['BYBIT', 'CCC']].map(([venue, coin]) => ({ venue, coin, roundTripPct: 0.05 })) },
    };
    expect(JSON.stringify(input)).toBe(JSON.stringify(want));

    // Stored: the gate's own ledger for that input, then one CYCLE record. Nothing else in the registry moved.
    const rows = await pgLoopStore(dbOf(pg)).ledger(gateShaOf(G));
    expect(JSON.stringify(gateRecords(rows))).toBe(JSON.stringify(gateRound(want, { R, G }).ledger));
    expect(rows.map((x) => [x.round, x.seq, x.source, x.kind, x.runId, x.timeMs])).toEqual(rows.map((x, i) => [1, i, i === rows.length - 1 ? 'loop' : 'gate', x.record.kind, 'loop-2027-02-14', LOOP_AT]));
    expect(rows[rows.length - 1].record).toEqual(r.record);
    expect(r.record).toMatchObject({ kind: 'CYCLE', gate: gateShaOf(G), round: 1, timeMs: LOOP_AT, runs: { loop: 'loop-2027-02-14', nightly: 'live-2027-02-13' }, counts: true, unqueued: [], actions: [] });
    expect({ facts: await countOf(pg, 'aoe_condition_facts'), records: await countOf(pg, 'aoe_condition_records'), scores: await countOf(pg, 'aoe_condition_scores'), trades: await countOf(pg, 'aoe_condition_trades') }).toEqual(before);

    // Every step printed its own token, in order, before the one verdict.
    const tokens = r.log.filter((l) => /^[A-Z_]+_VERDICT=/.test(l)).map((l) => l.split(' ')[0]);
    expect(tokens).toEqual(['AOE_LOOP_SCORE_VERDICT=REPLAYED', 'SPREAD_TABLE_VERDICT=OK', 'CONDITION_GATE_VERDICT=DECIDED', 'AOE_LOOP_DIAGNOSE_VERDICT=DIAGNOSED', 'AOE_LOOP_CHALLENGE_VERDICT=UNCHANGED', 'ROUTE_PROPOSE_VERDICT=UNCHANGED', 'AOE_LOOP_VERDICT=RECORDED']);
    expect(Object.values(r.record!.steps)).toEqual(r.log.filter((l) => /^[A-Z_]+_VERDICT=/.test(l)).slice(0, 6));
  });

  it('the day after, the same store is SKIPPED: the round is named, nothing is read past the ledger', async () => {
    const n = await countOf(pg), asked: string[] = [];
    const r = await ran(deps({ nowMs: LOOP_AT + 24 * HOUR, open: async () => { const io = ioOf(pg, spreadRows); return { ...io, store: { ...io.store, newestRun: async () => { asked.push('run'); return null; } } }; } }));
    expect(r.line).toBe('AOE_LOOP_VERDICT=SKIPPED — round 1 was recorded at 2027-02-14T09:00:00.000Z; round 2 is due from 2027-02-21T05:00:00.000Z');
    expect(r.log[0]).toBe('AOE_LOOP_LAST_RECORDED=2027-02-14T09:00:00.000Z');
    expect(asked).toEqual([]);
    expect(await countOf(pg)).toBe(n);
  });

  it('every field of a score row but `pending` is compared, whichever side lacks it', async () => {
    const s = (await stored()).find((x) => x.status === 'READ')!;
    expect(Object.keys(s)).toHaveLength(24);
    for (const k of Object.keys(s) as Array<keyof ScoreRow>) {
      const other = { ...s, [k]: typeof s[k] === 'number' ? (s[k] as number) + 1 : `${String(s[k])}x` };
      expect(scoreDiff(s, other), k).toEqual(k === 'pending' ? [] : [k]);
      const { [k]: _, ...lacks } = s;
      expect(scoreDiff(s, lacks as ScoreRow), k).toEqual(k === 'pending' ? [] : [k]);
      expect(scoreDiff(lacks as ScoreRow, s), k).toEqual(k === 'pending' ? [] : [k]);
    }
    expect(scoreDiff({ ...s, e: null }, { ...s, e: 0 })).toEqual(['e']);
  });
});

// ══ AC1.2: a life ═══════════════════════════════════════════════════════════════════════════════════════════════════
describe('AC1.2 a life on Postgres: each round reads the ledger back and decides as it would from memory', () => {
  const ID = FX_FADE.id, KEY = 'BINANCE|1h|long', all = fadeTrades(FX_FADE);
  /** The nightly's rows before `nowMs`: the incumbent, its check cell, and the fade on its whole life so far. */
  const nightBefore = (nowMs: number): FxRun => {
    const run = fxRun(nowMs, [[FX_INC, { fromDay: 0, days: 150, perDay: 10, p: 0.45, pRandom: 0.4, salt: 1 }], [FX_CHECK, null], [FX_FADE, { fromDay: 0, days: 1, perDay: 1, p: 1, pRandom: 1 }]]);
    run.trades.set(ID, all.filter((t) => t.exitMs <= run.scoredAtMs));
    return run;
  };
  const want = ['UNDERPOWERED', 'NO_DECISION', 'PROMOTE', 'KEEP', 'DEMOTE', null, null, null, null, 'NO_DECISION', 'NO_DECISION', 'NO_DECISION', 'NO_DECISION+RETIRED', null];

  it('no look, a look, a PROMOTE, a KEEP, a DEMOTE, a cool-down, a retirement', async () => {
    const pg = await loopPg(), db = dbOf(pg), rhoFile = fileOf(LOOP_RHO), memory: GateRecord[] = [], cycles: CycleRecord[] = [], seen: Array<string | null> = [];
    const asked: string[][] = [];
    for (const [i, day] of LIFE_DAYS.entries()) {
      const nowMs = fxNow(day), run = nightBefore(nowMs);
      await writePlan(db, { runId: run.runId, conditions: [FX_INC, FX_CHECK, FX_FADE], items: run.scores.map((score) => ({ score, trades: [] })) });
      const r = await ran({
        nowMs, R: LOOP_R, G: LOOP_G, frame: FX_FRAME, rhoFile, capture: PASS_AT(nowMs), routes: [], env: {}, open: async () => ioOf(pg, fxSpreadRows(5)),
        nightly: async (d) => { asked.push(d.conditions.map((c) => c.id)); expect(d.nowMs).toBe(run.scoredAtMs); expect(d.write).toBeNull(); expect(d.trades).toBe('all'); return fxNightly(run)(d); },
      });
      expect(r.code, `${r.line}\n${r.log.join('\n')}`).toBe(0);
      const decided = gateRound({ ...r.input!, ledger: memory }, { R: LOOP_R, G: LOOP_G });
      const rows = await pgLoopStore(db).ledger(gateShaOf(LOOP_G));
      expect(JSON.stringify(gateRecords(rows, i + 1)), `round ${i + 1}`).toBe(JSON.stringify(decided.ledger));
      memory.push(...decided.ledger);
      expect(JSON.stringify(gateRecords(rows))).toBe(JSON.stringify(memory));
      const mine = decided.ledger.filter((x): x is DecisionRecord => 'conditionId' in x && x.conditionId === ID).map((x) => x.kind);
      seen.push(mine.length === 0 ? null : mine.join('+'));
      cycles.push(r.record!);
    }
    expect(seen).toEqual(want);

    // The queue: out while it serves, through the cool-down and once retired, each time named; the serving id is the ledger's.
    const why = cycles.map((c) => c.unqueued.map((u) => u.why).join());
    expect(why).toEqual(['', '', '', `it serves ${KEY}`, `it serves ${KEY}`, ...Array.from({ length: 4 }, () => 'cooling down through round 9'), '', '', '', '', 'retired in round 13']);
    const pair = [FX_INC.id, ID].sort();
    expect(asked, 'the replay set: the queued challenger and what its cell serves, or the promoted one alone').toEqual([pair, pair, pair, [ID], [ID], pair, pair, pair, pair]);
    expect(cycles.map((c) => c.steps.score.split(' ')[0].split('=')[1])).toEqual(cycles.map((_, i) => ([5, 6, 7, 8, 13].includes(i) ? 'NOTHING_QUEUED' : 'REPLAYED')));
    const serves = cycles.map((c) => c.cells.find((x) => x.cell === KEY)!.gateServes);
    expect(serves).toEqual(cycles.map((_, i) => (i === 2 || i === 3 ? ID : FX_INC.id)));

    // The challenge and the page keys, round by round.
    const short = ID.slice(0, 12);
    expect(cycles.map((c) => c.challenge.state)).toEqual(['UNCHANGED', 'UNCHANGED', 'DUE', 'DUE', 'EMPTY', 'EMPTY', 'EMPTY', 'EMPTY', 'UNCHANGED', 'UNCHANGED', 'UNCHANGED', 'UNCHANGED', 'EMPTY', 'EMPTY']);
    expect(cycles[2].actions).toEqual([`DUE:${KEY}:${short}`, `PROMOTE:${KEY}:${short}`, `PROPOSED:${KEY}:${short}`]);
    expect(cycles[3].actions).toEqual([`DUE:${KEY}:${short}`, `PROPOSED:${KEY}:${short}`]);
    expect(cycles[4].actions).toEqual([`DEMOTE:${KEY}:${short}`, 'EMPTY']);
    expect(cycles[5].actions).toEqual(['EMPTY']);
    expect(cycles[9].actions).toEqual([]);
    expect(cycles[2].route.some((l) => l.startsWith('ROUTE {') && l.includes(ID))).toBe(true);

    // The day after, it is the last of the fourteen rounds that is named, and nothing is added.
    const lastMs = fxNow(LIFE_DAYS[LIFE_DAYS.length - 1]), stored = await countOf(pg, 'aoe_loop_records');
    const skipped = await ran({ nowMs: lastMs + 24 * HOUR, R: LOOP_R, G: LOOP_G, frame: FX_FRAME, rhoFile, capture: '', routes: [], env: {}, open: async () => ioOf(pg, fxSpreadRows(5)) });
    expect(skipped.line).toBe(`AOE_LOOP_VERDICT=SKIPPED — round 14 was recorded at ${new Date(lastMs).toISOString()}; round 15 is due from ${new Date(lastMs + 164 * HOUR).toISOString()}`);
    expect(await countOf(pg, 'aoe_loop_records')).toBe(stored);
    await pg.close();
  }, 120_000); // PGlite in process: not a 5 s case under the full suite (the land gate timed these out at 5.0 s and 6.5 s on 2026-12-20, and the boot-mirror case at 5.7 s on 2026-12-15)

  it('two writers at once: one whole round is stored, and the other run says it recorded nothing', async () => {
    const pg = await loopPg(), db = dbOf(pg), rhoFile = fileOf(LOOP_RHO), nowMs = fxNow(31), run = nightBefore(nowMs);
    await writePlan(db, { runId: run.runId, conditions: [FX_INC, FX_CHECK, FX_FADE], items: run.scores.map((score) => ({ score, trades: [] })) });
    // Both have decided before either inserts.
    let waiting = 0, go: () => void = () => undefined;
    const both = new Promise<void>((done) => { go = done; });
    const one = (at: number) => ran({
      nowMs: at, R: LOOP_R, G: LOOP_G, frame: FX_FRAME, rhoFile, capture: PASS_AT(at), routes: [], env: {}, nightly: fxNightly(run),
      open: async () => { const st = pgLoopStore(db); return ioOf(pg, fxSpreadRows(5), { ...st, append: async (rows) => { if (++waiting === 2) go(); await both; await st.append(rows); } }); },
    });
    const rs = await Promise.all([one(nowMs), one(nowMs + 1_000)]), lost = rs.find((r) => r.code === 3)!, won = rs.find((r) => r.code === 0)!;
    expect(rs.map((r) => r.code).sort()).toEqual([0, 3]);
    expect(lost.line).toMatch(/^AOE_LOOP_VERDICT=INDETERMINATE — the insert failed, so round 1 is not recorded and what it decided is not shown: /);
    expect(lost.log.join('\n')).not.toMatch(/PROMOTE|CONDITION_GATE_VERDICT|ROUTE_PROPOSE|AOE_LOOP_ACTIONS/);
    const rows = await pgLoopStore(db).ledger(gateShaOf(LOOP_G));
    expect(new Set(rows.map((r) => r.timeMs))).toEqual(new Set([won.record!.timeMs]));
    expect(rows.map((r) => r.seq)).toEqual(rows.map((_, i) => i));
    expect(rows.filter((r) => r.kind === 'CYCLE')).toHaveLength(1);
    expect(won.log.join('\n')).toMatch(/PROMOTE/);
    await pg.close();
  }, 120_000); // PGlite in process: not a 5 s case under the full suite (the land gate timed these out at 5.0 s and 6.5 s on 2026-12-20, and the boot-mirror case at 5.7 s on 2026-12-15)
});

// ══ AC1.3: refusals ═════════════════════════════════════════════════════════════════════════════════════════════════
describe('AC1.3 every refusal prints one verdict and writes nothing', () => {
  const now = fxNow(31), WIN = { fromDay: 0, days: 30, perDay: 10 }, conds = [FX_INC, FX_CHECK, FX_FADE];
  const night = (at = now, over: Partial<ScoreRow> = {}): FxRun => fxRun(at, [[FX_INC, { ...WIN, p: 0.4, pRandom: 0.33, salt: 1 }, over], [FX_CHECK, null], [FX_FADE, { ...WIN, p: 0.62, pRandom: 0.33, salt: 2 }]]);
  let rhoFile: string;
  beforeAll(() => { rhoFile = fileOf(LOOP_RHO); });
  interface W { deps: (over?: Partial<LoopDeps>, io?: Partial<LoopIo>, store?: Partial<LoopStore>) => Omit<LoopDeps, 'log'>; store: LoopStore & { rows: LoopRow[] }; opened: () => number; closed: () => number }
  const world = (run: FxRun | null = night()): W => {
    const store = memoryLoopStore(conds, () => run);
    let opened = 0, closed = 0;
    return {
      store, opened: () => opened, closed: () => closed,
      deps: (over = {}, io = {}, st = {}) => ({
        nowMs: now, R: LOOP_R, G: LOOP_G, frame: FX_FRAME, rhoFile, capture: PASS_AT(now), routes: [], env: {}, nightly: run === null ? undefined : fxNightly(run),
        open: async () => { opened++; return { store: { ...store, ...st }, records: memoryStore(), rows: async function* () { /* none */ }, spreads: fxSpreadRows(5), close: async () => { closed++; }, ...io }; }, ...over,
      }),
    };
  };

  it('SEALED by the clock to the millisecond, before ρ̂ or the store is opened', async () => {
    const w = world(), until = LOOP_G.liveSealUntilMs;
    expect(GATE_REGISTERED.liveSealUntilMs).toBe(Date.parse('2027-01-17T10:00:00Z'));
    const r = await ran(w.deps({ nowMs: until - 1, rhoFile: '/nonexistent', R: null }));
    expect(r.line).toBe('AOE_LOOP_VERDICT=SEALED — no live window is read before 2027-01-17T10:00:00.000Z; nothing read or written');
    expect(r.log).toEqual([r.line]);
    expect(w.opened()).toBe(0);
    expect((await ran(w.deps({ nowMs: until }))).line).not.toMatch(/SEALED/);
    expect(w.opened()).toBe(1);
  });

  it('the boundary pair, by the instant itself (AOE-LIVE-SEAL-LIFT-W1): SEALED at 2027-01-17T09:59:59.999Z, read at 10:00:00Z', async () => {
    const w = world();
    const before = await ran(w.deps({ nowMs: Date.parse('2027-01-17T09:59:59.999Z'), rhoFile: '/nonexistent', R: null }));
    expect(before.line).toBe('AOE_LOOP_VERDICT=SEALED — no live window is read before 2027-01-17T10:00:00.000Z; nothing read or written');
    expect(w.opened()).toBe(0);
    expect((await ran(w.deps({ nowMs: Date.parse('2027-01-17T10:00:00Z') }))).line).not.toMatch(/SEALED/);
    expect(w.opened()).toBe(1);
  });

  it('an unregistered or missing ρ̂, or no registration: refused before the store is opened', async () => {
    const w = world();
    expect((await ran(w.deps({ rhoFile: '' }))).line).toMatch(/INDETERMINATE — ρ̂ file \(none\): the registered ρ̂ file is required/);
    expect((await ran(w.deps({ rhoFile: fileOf(LOOP_RHO.replace('"upper":0', '"upper":0.1')) }))).line).toMatch(/INDETERMINATE — ρ̂ file .*: sha256 [0-9a-f]{64} ≠ registered/);
    expect((await ran(w.deps({ R: null }))).line).toMatch(/INDETERMINATE — no registration/);
    expect(w.opened()).toBe(0);
    expect(w.store.rows).toEqual([]);
  });

  it('no nightly run, one older than 36 h, one from the future', async () => {
    const none = world(null);
    expect((await ran(none.deps())).line).toMatch(/INDETERMINATE — no nightly run is stored/);
    const at = (age: number): FxRun => ({ ...night(), scoredAtMs: now - age });
    expect(LOOP_RULES.maxRunAgeMs).toBe(36 * HOUR);
    for (const [age, ok] of [[36 * HOUR, true], [36 * HOUR + 1, false], [0, true], [-1, false]] as const) {
      const w = world(at(age)), r = await ran(w.deps());
      expect(r.code === 0, `${age}: ${r.line}`).toBe(ok);
      if (!ok) expect(r.line).toMatch(/the newest nightly run live-\S+ was scored at \S+, not within the last 36 h; nothing written$/);
      expect(w.store.rows.length > 0).toBe(ok);
      expect(w.closed()).toBe(1);
    }
  });

  it('a round is due 164 h after the last recorded one, and not a millisecond before', async () => {
    expect(LOOP_RULES.roundEveryMs).toBe(164 * HOUR);
    const w = world();
    expect((await ran(w.deps())).code).toBe(0);
    const n = w.store.rows.length, next = now + 164 * HOUR;
    const early = await ran(w.deps({ nowMs: next - 1 }));
    expect(early.line).toBe(`AOE_LOOP_VERDICT=SKIPPED — round 1 was recorded at ${new Date(now).toISOString()}; round 2 is due from ${new Date(next).toISOString()}`);
    expect(w.store.rows).toHaveLength(n);
    // due: it goes on to the nightly, which is now a week old
    expect((await ran(w.deps({ nowMs: next }))).line).toMatch(/INDETERMINATE — the newest nightly run/);
    expect(w.store.rows).toHaveLength(n);
  });

  it('a failed or an empty spread read, named by its own token', async () => {
    const w = world();
    const failed = await ran(w.deps({}, { spreads: async () => { throw new Error('connection reset'); } }));
    expect(failed.line).toBe('AOE_LOOP_VERDICT=INDETERMINATE — no spread table: SPREAD_TABLE_VERDICT=INDETERMINATE — the read failed: connection reset; nothing written; nothing written');
    expect((await ran(w.deps({}, { spreads: async () => [] }))).line).toMatch(/INDETERMINATE — no spread table: SPREAD_TABLE_VERDICT=INDETERMINATE/);
    expect(failed.input).toBeNull();
    expect(w.store.rows).toEqual([]);
  });

  it('a coin without a spread blocks its own look, never the round', async () => {
    const w = world(), r = await ran(w.deps({}, { spreads: fxSpreadRows(5, [['BINANCE', 'ZZZ']]) }));
    expect(r.code).toBe(0);
    expect(gateRecords(w.store.rows).find((x) => x.kind === 'INDETERMINATE')).toMatchObject({ conditionId: FX_FADE.id, cause: 'spread' });
  });

  it('a failed insert, a failed read, a store that does not open, a gate that refuses, a frame that is not its incumbents\'', async () => {
    const w = world();
    const ins = await ran(w.deps({}, {}, { append: async () => { throw new Error('disk full'); } }));
    expect(ins.line).toBe('AOE_LOOP_VERDICT=INDETERMINATE — the insert failed, so round 1 is not recorded and what it decided is not shown: disk full');
    expect(ins.record).toBeNull();
    expect(ins.log.join('\n')).not.toMatch(/PROMOTE|CONDITION_GATE_VERDICT|AOE_LOOP_(DIAGNOSE|CHALLENGE)|ROUTE|AOE_LOOP_ACTIONS/);
    expect((await ran(w.deps({}, {}, { ledger: async () => { throw new Error('relation\n  missing'); } }))).line).toBe('AOE_LOOP_VERDICT=INDETERMINATE — a thrown error: relation missing; nothing written');
    expect((await ran(w.deps({ open: async () => { throw new Error('no store'); } }))).line).toMatch(/INDETERMINATE — a thrown error: no store; nothing written/);
    const refused = await ran(w.deps({ gate: () => ({ verdict: 'INDETERMINATE', reason: 'made up', decisions: [], ledger: [] }) }));
    expect(refused.line).toBe('AOE_LOOP_VERDICT=INDETERMINATE — the gate refused round 1: made up; nothing written');
    expect(refused.log).toContain('CONDITION_GATE_VERDICT=INDETERMINATE — made up; nothing recorded');
    expect((await ran(w.deps({ frame: { ...FX_FRAME, frame: [{ ...FX_FRAME.frame[0], bracket: 'S2@8h' }] } }))).line).toMatch(/INDETERMINATE — a thrown error: frame round 1: BINANCE\|1h\|long names [0-9a-f]+, not the BINANCE incumbent of S2@8h/);
    expect(w.store.rows).toEqual([]);
    expect(w.closed()).toBe(w.opened());
  });

  it('a wanted condition the run never scored', async () => {
    const run = night(), w = world({ ...run, scores: run.scores.filter((s) => s.conditionId !== FX_FADE.id) });
    expect((await ran(w.deps())).line).toMatch(new RegExp(`INDETERMINATE — ${run.runId} holds no score row for ${FX_FADE.id.slice(0, 12)}`));
    expect(w.store.rows).toEqual([]);
  });

  it('T7 §4.4: a challenger whose serving condition has no READ window stays out, named in the CYCLE record, and takes no slot', async () => {
    const run = fxRun(now, [[FX_INC, null], [FX_CHECK, null], [FX_FADE, { ...WIN, p: 0.62, pRandom: 0.33, salt: 2 }]]), w = world(run), r = await ran(w.deps());
    expect(r.code).toBe(0);
    expect(r.input!.cells[0].challengerIds).toEqual([]);
    expect(r.input!.trades).toEqual([]);
    expect(r.record!.unqueued).toEqual([{ conditionId: FX_FADE.id, cell: 'BINANCE|1h|long', why: `its serving condition ${FX_INC.id.slice(0, 12)} has no READ window in this run (UNDERPOWERED)` }]);
    expect(gateRecords(w.store.rows).map((x) => x.kind)).toEqual(['CELL', 'CELL', 'ROUND']);
    expect(r.record!.challenge.state).toBe('UNCHANGED');
  });

  it('counts is true on three green inputs, and a red one is named', async () => {
    const red = async (over: Partial<LoopDeps>, run?: FxRun): Promise<LoopResult> => { const r = await ran(world(run).deps(over)); expect(r.code).toBe(0); return r; };
    expect((await red({})).record!.counts).toBe(true);
    const capture = await red({ capture: `FAIL@${new Date(now).toISOString()}` });
    expect(capture.record!.counts).toBe(false);
    expect(capture.line).toMatch(/counts=false .*red=capture \(raw_input_capture FAIL at /);
    // the check cell's incumbent went unscored: its condition errored that night
    const run = night(), short = await red({}, { ...run, scores: run.scores.filter((s) => s.conditionId !== FX_CHECK.id) });
    expect(short.record!.counts).toBe(false);
    expect(short.record!.inputs.filter((i) => !i.green)).toEqual([{ name: 'nightly', green: false, why: `${run.runId} left 1 registered condition(s) unscored (first: ${FX_CHECK.id.slice(0, 12)})` }]);
    expect(short.record!.cells.find((c) => c.cell === 'BYBIT|1h|long')).toMatchObject({ state: 'NOT_READ', status: 'NO_ROW' });
  });

  it('the gate is told what the LEDGER serves, and the server\'s own answer stands beside it', async () => {
    const route: AoeRoute = { venue: 'BINANCE', timeframe: '1h', servedSide: 'long', conditionId: FX_FADE.id, incumbentId: FX_INC.id, dials: FX_FADE.dials, promotedBy: { round: 1, timeMs: 1 } };
    const on = { [AOE_ROUTER_ENV]: '1' } as NodeJS.ProcessEnv;
    expect(servingIdOf({ venue: 'BINANCE', timeframe: '1h', servedSide: 'long', incumbentId: FX_INC.id }, { routes: [route], env: on })).toBe(FX_FADE.id);
    const thin = night(), w = world({ ...thin, trades: new Map([...thin.trades].map(([k, v]) => [k, k === FX_FADE.id ? v.slice(0, 6) : v])) });
    const r = await ran(w.deps({ routes: [route], env: on }));
    expect(r.input!.cells[0].servingId).toBe(FX_INC.id);
    expect(r.record!.cells[0]).toMatchObject({ gateServes: FX_INC.id, serverServes: FX_FADE.id });
  });
});

// ══ Designs 4, 6, 7, 9: the projections ═════════════════════════════════════════════════════════════════════════════
describe('the projections', () => {
  const inc2h = incumbentOf('BINANCE', '2h', 'short', 'S2@4h');
  const row = (o: Partial<ScoreRow>): ScoreRow => ({ ...fxRun(fxNow(31), [[FX_INC, { fromDay: 0, days: 30, perDay: 1, p: 1, pRandom: 1 }]]).scores[0], ...o });
  const cells = cellsOf(FX_FRAME, LOOP_G);
  const cellRec = (round: number, after: Condition, cell = 'BINANCE|1h|long'): GateRecord => ({ kind: 'CELL', round, cell, servingAfter: { origin: after.origin, conditionId: after.id } }) as GateRecord;
  const rec = (kind: string, round: number, c: Condition = FX_FADE): GateRecord => ({ kind, round, cell: 'BINANCE|1h|long', conditionId: c.id, timeMs: round }) as GateRecord;
  const state = (...rs: GateRecord[]) => ledgerStateOf(rs, LOOP_G);

  it('the shipped frame: 20 BINANCE gate cells, then their 20 BYBIT check cells', () => {
    const frame = ROUND_QUEUES.reduce((a, b) => (b.round > a.round ? b : a)), all = cellsOf(frame, GATE_REGISTERED);
    expect(all).toHaveLength(40);
    expect(all.map((c) => c.gate)).toEqual([...Array(20).fill(true), ...Array(20).fill(false)]);
    for (const [i, c] of all.slice(20).entries()) {
      expect(c.incumbent.scope.venue).toBe('BYBIT');
      expect([c.incumbent.scope.tf, c.incumbent.scope.servedSide, c.incumbent.bracket.id]).toEqual([all[i].incumbent.scope.tf, all[i].incumbent.scope.servedSide, all[i].incumbent.bracket.id]);
    }
  });

  it('the queue: serving, retired and cooling challengers stay out; a demoted one returns after its last round out', () => {
    const at = (round: number, s = state()) => queuePlanOf(cells, [FX_FADE], s, round);
    expect(at(1).cells[0].challengers).toEqual([FX_FADE]);
    expect(at(1).cells[0].serving).toBe(cells[0].incumbent);
    const serving = at(4, state(cellRec(2, FX_INC), cellRec(3, FX_FADE)));
    expect(serving.cells[0]).toMatchObject({ serving: { id: FX_FADE.id }, challengers: [] });
    expect(replaySetOf(serving).map((c) => c.id)).toEqual([FX_FADE.id]);
    const demoted = state(rec('DEMOTE', 5), cellRec(5, FX_INC));
    expect([6, 9, 10].map((r) => at(r, demoted).cells[0].challengers.length)).toEqual([0, 0, 1]);
    expect(at(14, state(rec('RETIRED', 13))).unqueued).toEqual([{ conditionId: FX_FADE.id, cell: 'BINANCE|1h|long', why: 'retired in round 13' }]);
    expect(() => at(2, state(cellRec(1, challengerOf(FX_INC, { floor: FLOORS[2] }))))).toThrow(/the ledger serves [0-9a-f]+, which aoe_conditions does not hold/);
  });

  it('a challenger outside the frame, or of a parent nothing holds, is named and never queued', () => {
    const out = conditionOf(inc2h.scope, { ...inc2h.dials, sideRule: 'fade' }, 'challenger', inc2h.id);
    const orphan = conditionOf(FX_INC.scope, { ...FX_INC.dials, sideRule: 'fade' }, 'challenger', 'f'.repeat(64));
    const p = queuePlanOf(cells, [out, orphan], state(), 1);
    expect(p.cells.every((c) => c.challengers.length === 0)).toBe(true);
    expect(p.unqueued.map((u) => u.why)).toEqual(['no cell of the frame holds it', `its parent ${'f'.repeat(12)} is neither a stored challenger nor its bracket's incumbent`]);
    expect(holdOut(p, new Map()).unqueued).toEqual(p.unqueued);
  });

  it('diagnose: not READ names the row\'s status; UB(E) < 0 is FAILING, its side when UB(ΔE) < 0; otherwise STABLE', () => {
    const of = (o: Partial<ScoreRow> | null) => diagnoseOf(cells[0], FX_INC.id, o === null ? undefined : row(o), LOOP_R, { routes: [], env: {} });
    expect(of({ status: 'UNDERPOWERED', powerMultiple: 3.5, reason: 'why' })).toMatchObject({ state: 'NOT_READ', status: 'UNDERPOWERED', multiple: 3.5, reason: 'why', payoff: null });
    expect(of({ status: 'UNDERPOWERED', ubE: -1, ubDeltaE: -1 }).state).toBe('NOT_READ');
    expect(of(null)).toMatchObject({ state: 'NOT_READ', status: 'NO_ROW', multiple: null });
    expect(of({ ubE: -0.01, ubDeltaE: -0.01 })).toMatchObject({ state: 'FAILING', payoff: 'side' });
    expect(of({ ubE: -0.01, ubDeltaE: 0.01 })).toMatchObject({ state: 'FAILING', payoff: 'bracket and fees' });
    expect(of({ ubE: 0, ubDeltaE: -1 })).toMatchObject({ state: 'STABLE', payoff: null });
    expect(of({ ubE: null }).state).toBe('NOT_READ');
  });

  it('DEGRADING is NOT_READABLE until the window holds 202 UTC days: T8\'s 182 late days and T4\'s 20-day floor', () => {
    const at = (days: number | null) => diagnoseOf(cells[0], FX_INC.id, row({ days }), REGISTERED!, { routes: [], env: {} }).degrading;
    expect([at(null), at(201), at(202)]).toEqual(['NOT_READABLE', 'NOT_READABLE', 'READABLE']);
  });

  it('challenge: UNCHANGED, DUE after a promotion, EMPTY when nothing may be queued next round; a check cell never counts', () => {
    const round = (n: number): GateRecord => ({ kind: 'ROUND', round: n, timeMs: n }) as GateRecord;
    const of = (s: ReturnType<typeof state>, cs: Condition[] = [FX_FADE]) => challengeOf(cells, cs, s);
    expect(of(state(cellRec(1, FX_INC), round(1)))).toEqual({ state: 'UNCHANGED', live: [FX_FADE.id], changed: [] });
    expect(of(state(cellRec(1, FX_FADE), round(1)))).toEqual({ state: 'DUE', live: [], changed: [{ cell: 'BINANCE|1h|long', conditionId: FX_FADE.id }] });
    expect(of(state(round(1)), [])).toMatchObject({ state: 'EMPTY' });
    const check = conditionOf(FX_CHECK.scope, { ...FX_CHECK.dials, sideRule: 'fade' }, 'challenger', FX_CHECK.id);
    expect(of(state(round(1)), [check])).toMatchObject({ state: 'EMPTY', live: [] });
    expect([7, 8].map((n) => of(state(rec('DEMOTE', 4), cellRec(4, FX_INC), round(n))).state)).toEqual(['EMPTY', 'UNCHANGED']);
  });

  it('the capture input is green on a PASS no older than 26 h', () => {
    const now = fxNow(31), at = (v: string, age: number) => captureInputOf(`${v}@${new Date(now - age).toISOString()}`, now);
    expect([at('PASS', 0), at('PASS', 26 * HOUR), at('PASS', 26 * HOUR + 1), at('PASS', -1), at('FAIL', 0), at('INDETERMINATE', 0)].map((i) => i.green)).toEqual([true, true, false, false, false, false]);
    for (const raw of ['', 'PASS', 'PASS@', 'PASS@yesterday', 'pass@2027-08-01T00:00:00Z', 'PASS@2027-99-01T00:00:00Z']) expect(captureInputOf(raw, now).green, raw).toBe(false);
    const green = { name: 'x' as never, green: true, why: '' };
    expect([countsOf([green, green, green]), countsOf([green, green]), countsOf([green, { ...green, green: false }, green])]).toEqual([true, false, false]);
    expect(nightlyInputOf('r', ['a'], new Map()).green).toBe(false);
  });

  it('the page keys fit the alert wrapper and name cell and condition', () => {
    const keys = actionsOf([rec('PROMOTE', 1), rec('KEEP', 1), rec('DEMOTE', 1)], { state: 'EMPTY', live: [], changed: [] }, null);
    expect(keys).toEqual([`DEMOTE:BINANCE|1h|long:${FX_FADE.id.slice(0, 12)}`, 'EMPTY', `PROMOTE:BINANCE|1h|long:${FX_FADE.id.slice(0, 12)}`]);
    for (const k of keys) expect(k).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:|/@+-]{0,127}$/);
  });
});

// ══ the token, the self-test, the command ═══════════════════════════════════════════════════════════════════════════
describe('the command', () => {
  it('the self-test passes on the shipped loop and fails on a broken token and on a broken run', async () => {
    expect((await loopSelfTest({ run: loopRun, tokenOf: loopTokenOf })).ok).toBe(true);
    expect((await loopSelfTest({ run: loopRun, tokenOf: (v, d) => ({ ...loopTokenOf(v, d), code: 0 }) })).ok).toBe(false);
    expect((await loopSelfTest({ run: (d) => loopRun({ ...d, G: { ...d.G, liveSealUntilMs: 0 } }), tokenOf: loopTokenOf })).ok).toBe(false);
    expect((await loopSelfTest({ run: async (d) => loopRun({ ...d, gate: (i, g) => ({ ...gateRound(i, g), ledger: [] }) }), tokenOf: loopTokenOf })).ok).toBe(false);
  });

  it('the CLI: --self-test exits 0; bad arguments and --dry-run are INDETERMINATE, exit 3; no database is needed for either', { timeout: 120_000 }, () => {
    const tsx = join(ROOT, 'node_modules', '.bin', 'tsx'), cli = join(ROOT, 'src', 'scripts', 'expectancy', 'loop', 'loop-run.ts');
    const run = (...args: string[]) => { const r = spawnSync(tsx, [cli, ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, DATABASE_URL: '' } }); return { code: r.status, last: r.stdout.trim().split('\n').pop()!, verdicts: r.stdout.split('\n').filter((l) => VERDICT.test(l)).length }; };
    expect(run('--self-test')).toMatchObject({ code: 0, last: 'AOE_LOOP_SELFTEST=PASS', verdicts: 0 });
    for (const args of [['--dry-run'], ['--rho'], ['--rho', '--capture']]) expect(run(...args), args.join(' ')).toMatchObject({ code: 3, last: expect.stringMatching(/^AOE_LOOP_VERDICT=INDETERMINATE — bad arguments/), verdicts: 1 });
  });
});

// ══ migration 063 ═══════════════════════════════════════════════════════════════════════════════════════════════════
describe('migration 063: one insert-only table beside 060 and 062', () => {
  const row = (o: Partial<LoopRow> = {}): LoopRow => ({ gate: 'g', round: 1, seq: 0, source: 'gate', kind: 'ROUND', runId: 'loop-2027-08-01', timeMs: 1_800_000_000_123, record: { kind: 'ROUND', round: 1, e: 0.1 + 0.2, why: 'ρ̂ — “x”' } as never, ...o });

  it('applies up → down → up cleanly; owned by algovault_app with the aoe_readonly grant; UPDATE, DELETE, TRUNCATE refused', async () => {
    const pg = await PGlite.create(), UP = migration('063_aoe_loop_records.sql'), DOWN = migration('063_aoe_loop_records.down.sql');
    await pg.exec(UP); await pg.exec(DOWN);
    expect((await pg.query(`SELECT to_regclass('aoe_loop_records') AS r`)).rows[0]).toEqual({ r: null });
    await pg.exec('CREATE ROLE algovault_app NOLOGIN; CREATE ROLE aoe_readonly NOLOGIN');
    await pg.exec(UP); await pg.exec(UP);
    expect((await pg.query(`SELECT pg_get_userbyid(relowner) AS o FROM pg_class WHERE relname = 'aoe_loop_records'`)).rows).toEqual([{ o: 'algovault_app' }]);
    for (const [role, what, ok] of [['algovault_app', 'INSERT', true], ['aoe_readonly', 'SELECT', true], ['aoe_readonly', 'INSERT', false]] as const) {
      expect((await pg.query<{ ok: boolean }>(`SELECT has_table_privilege('${role}', 'aoe_loop_records', '${what}') AS ok`)).rows[0].ok, `${role} ${what}`).toBe(ok);
    }
    await pg.exec('SET ROLE algovault_app');
    const st = pgLoopStore(dbOf(pg));
    await st.append([row(), row({ seq: 1, source: 'loop', kind: 'CYCLE' })]);
    expect(await st.ledger('g')).toEqual([row(), row({ seq: 1, source: 'loop', kind: 'CYCLE' })]);
    for (const sql of ['UPDATE aoe_loop_records SET kind = kind', 'DELETE FROM aoe_loop_records', 'TRUNCATE aoe_loop_records']) await expect(pg.query(sql), sql).rejects.toThrow(/insert only/);
    await pg.exec('RESET ROLE');
    await pg.close();
  }, 120_000); // PGlite in process: not a 5 s case under the full suite (the land gate timed these out at 5.0 s and 6.5 s on 2026-12-20, and the boot-mirror case at 5.7 s on 2026-12-15)

  it('a cycle is one INSERT: a taken key, a bad row or a short write stores none of it; another gate\'s ledger is apart', async () => {
    const pg = await PGlite.create();
    await pg.exec(migration('063_aoe_loop_records.sql'));
    const st = pgLoopStore(dbOf(pg));
    await st.append([row()]);
    await expect(st.append([row({ seq: 1 }), row({ seq: 0 })])).rejects.toThrow(/duplicate key/);
    await expect(st.append([row({ round: 2 }), row({ round: 2, seq: 1, source: 'elsewhere' as never })])).rejects.toThrow(/source/);
    expect(await st.ledger('g')).toEqual([row()]);
    expect(await st.ledger('other')).toEqual([]);
    await expect(pgLoopStore({ query: async () => [] }).append([row()])).rejects.toThrow('aoe_loop_records took 0 of 1 rows');
    await pg.close();
  }, 120_000); // PGlite in process: not a 5 s case under the full suite (the land gate timed these out at 5.0 s and 6.5 s on 2026-12-20, and the boot-mirror case at 5.7 s on 2026-12-15)

  it('the boot mirror is 063\'s schema, run before the older migrations; 063 over it adds the triggers; no object of 060 or 062 is named', async () => {
    const src = readFileSync(join(ROOT, 'src', 'lib', 'performance-db.ts'), 'utf8'), m = /const CREATE_AOE_LOOP_RECORDS_SQL = `([\s\S]*?)`;/.exec(src), UP = migration('063_aoe_loop_records.sql');
    expect(m).not.toBeNull();
    expect(src).toMatch(/backend\.exec\(CREATE_AOE_LOOP_RECORDS_SQL\);/);
    const shape = async (pg: PGlite): Promise<unknown> => ({
      cols: (await pg.query(`SELECT ordinal_position, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'aoe_loop_records' ORDER BY 1`)).rows,
      cons: (await pg.query(`SELECT contype, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'aoe_loop_records'::regclass ORDER BY 1, 2`)).rows,
    });
    const viaMirror = await PGlite.create(), viaUp = await PGlite.create();
    await viaMirror.exec(m![1]); await viaUp.exec(UP);
    expect(await shape(viaMirror)).toEqual(await shape(viaUp));
    await viaMirror.exec(UP);
    expect((await viaMirror.query(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1`)).rows).toEqual([{ tgname: 'aoe_loop_records_insert_only' }, { tgname: 'aoe_loop_records_no_truncate' }]);
    await viaMirror.close(); await viaUp.close();
    for (const sql of [UP, migration('063_aoe_loop_records.down.sql')]) expect(sql).not.toMatch(/\b(ALTER|DROP|CREATE OR REPLACE)\s+(TABLE|FUNCTION|TRIGGER)\s+(IF\s+EXISTS\s+)?(aoe_condition|condition_)/i);
  }, 120_000); // PGlite in process: not a 5 s case under the full suite (the land gate timed these out at 5.0 s and 6.5 s on 2026-12-20, and the boot-mirror case at 5.7 s on 2026-12-15)

  it('the newest run is the latest scored one, whatever its name', async () => {
    const pg = await loopPg(), db = dbOf(pg);
    const put = (runId: string, scoredAtMs: number) => writePlan(db, { runId, conditions: [FX_INC], items: [{ score: { ...fxRun(fxNow(31), [[FX_INC, null]]).scores[0], runId, scoredAtMs }, trades: [] }] });
    expect(await pgLoopStore(db).newestRun()).toBeNull();
    await put('live-2027-12-31', NIGHT); await put('live-2027-01-01', NIGHT + 1);
    expect(await pgLoopStore(db).newestRun()).toEqual({ runId: 'live-2027-01-01', scoredAtMs: NIGHT + 1 });
    await pg.close();
  }, 120_000); // PGlite in process: not a 5 s case under the full suite (the land gate timed these out at 5.0 s and 6.5 s on 2026-12-20, and the boot-mirror case at 5.7 s on 2026-12-15)
});

// ══ the wrapper's seal (AOE-LIVE-SEAL-LIFT-W1) ══════════════════════════════════════════════════════════════════════
describe('ops/cron/aoe-loop.sh: the seal\'s end is where its 8-day stale clock starts (AOE_LOOP_NOW_S)', () => {
  // The wrapper judges no seal itself (the loop does, in the container); its clock is whole seconds, read only by
  // aoe_loop_stale, which counts from the later of the last RECORDED cycle and SEAL_END. With no cycle ever recorded,
  // the page's boundary is SEAL_END + 8 d: 2027-01-25T10:00:00Z.
  it('no cycle recorded: no page at 2027-01-25T09:59:59Z, a page at 10:00:00Z naming the seal\'s end 2027-01-17T10:00:00Z', { timeout: 120_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'aoe-loop-seal.'));
    try {
      mkdirSync(join(dir, 'bin'));
      const exe = (f: string, body: string): void => { writeFileSync(join(dir, f), `#!/usr/bin/env bash\n${body}\n`); chmodSync(join(dir, f), 0o755); };
      exe('bin/docker', 'exit 1'); // the container is down: the wrapper ends INDETERMINATE without the loop
      exe('send.sh', `{ echo "CALL $*"; case "$*" in --*) ;; *) cat;; esac; } >> "${join(dir, 'pages')}"`);
      const run = (iso: string) => {
        rmSync(join(dir, 'pages'), { force: true });
        const r = spawnSync('bash', [join(ROOT, 'ops/cron/aoe-loop.sh')], {
          encoding: 'utf8', env: {
            ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, AOE_LOOP_SEND: join(dir, 'send.sh'), AOE_LOOP_STATE: join(dir, 'state'),
            AOE_LOOP_NOW_S: String(Date.parse(iso) / 1000), AOE_LOOP_RESULT_LOG_DIR: join(ROOT, 'ops/monitoring'), CANARY_RESULT_LOG_PATH: join(dir, 'results.jsonl'),
          },
        });
        return { code: r.status, verdicts: r.stdout.split('\n').filter((l) => VERDICT.test(l)), pages: existsSync(join(dir, 'pages')) ? readFileSync(join(dir, 'pages'), 'utf8') : '' };
      };
      const before = run('2027-01-25T09:59:59Z'), at = run('2027-01-25T10:00:00Z');
      for (const r of [before, at]) expect([r.code, r.verdicts]).toEqual([3, [expect.stringMatching(/^AOE_LOOP_VERDICT=INDETERMINATE — container \S+ is not running$/)]]);
      expect(before.pages).toBe('');
      expect(at.pages).toContain('CALL aoe_loop_stale CRITICAL_PERSISTENT -');
      expect(at.pages).toContain('last RECORDED never, the seal ended 2027-01-17T10:00:00Z');
      expect(existsSync(join(dir, 'state'))).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
