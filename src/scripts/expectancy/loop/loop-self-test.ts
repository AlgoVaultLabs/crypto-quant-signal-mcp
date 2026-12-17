// expectancy/loop/loop-self-test.ts — AOE-LIVE-LOOP-W1: the loop's synthetic world and its two-way self-test.
//
// Every number here is MADE UP: T7's fixture registration and trades (gate-self-test.ts FX_*, `tradesFor`) under a
// nightly run that scored them, in memory. Hermetic: no database, no network, and only files of its own in a temp
// directory. Nothing here is reachable from the CLI's arguments but --self-test itself.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registrationShaOf, sha256Hex } from '../bench/bench-pass.js';
import { DAY_MS, type Registered } from '../bench/bench-spec.js';
import type { RoundQueue } from '../evolve/evolve-queue.js';
import { FX_DAY0, FX_G, FX_INC, FX_R, FX_RHO, challengerOf, tradesFor, type ArmSpec } from '../gate/gate-self-test.js';
import type { GateRegistered } from '../gate/gate-spec.js';
import { memoryStore } from '../registry/nightly-store.js';
import { scoreBaseOf, type ScoreRow, type TradeRow } from '../registry/registry-live.js';
import type { NightlyDeps, NightlyResult } from '../registry/registry-nightly.js';
import { incumbentOf, type Condition } from '../registry/registry-spec.js';
import type { LoopRow, LoopStore } from './loop-db.js';
import type { LoopDeps, LoopResult } from './loop-run.js';

const HOUR_MS = 3_600_000;
/** T7's fixture ρ̂ under the one source name `rhoArgRefusal` takes, and the pair bound to it. */
export const LOOP_RHO = FX_RHO.replace('"source":"fixture', '"source":"Binance spot: fixture');
export const LOOP_R: Registered = Object.freeze({ ...FX_R, rhoSha256: sha256Hex(LOOP_RHO) });
export const LOOP_G: GateRegistered = Object.freeze({ ...FX_G, t4RegistrationSha: registrationShaOf(LOOP_R) });
/** The fixture frame: one gate cell, FX_INC's; its check cell is the same cell on BYBIT. */
export const FX_FRAME: RoundQueue = {
  round: 1, runId: 'evolve-r0001', queue: [],
  frame: [{ venue: FX_INC.scope.venue, tf: FX_INC.scope.tf, servedSide: FX_INC.scope.servedSide, bracket: FX_INC.bracket.id, incumbentId: FX_INC.id }],
};
export const FX_CHECK = incumbentOf('BYBIT', FX_INC.scope.tf, FX_INC.scope.servedSide, FX_INC.bracket.id);
/** The fixture challenger: the cell's fade. */
export const FX_FADE = challengerOf(FX_INC, { sideRule: 'fade' });
/** The loop's clock on fixture day `day`, 09:00Z; the nightly it scores from ran 22 h 45 min before. */
export const fxNow = (day: number): number => FX_DAY0 + day * DAY_MS + 9 * HOUR_MS;

/** A nightly run of the fixture: the score rows it stored, and each condition's whole window. */
export interface FxRun { runId: string; scoredAtMs: number; scores: ScoreRow[]; trades: Map<string, TradeRow[]> }
/** The run before `nowMs` over `specs`: a READ row per condition with trades (its bounds made up), UNDERPOWERED without. */
export function fxRun(nowMs: number, specs: ReadonlyArray<readonly [Condition, ArmSpec | null, Partial<ScoreRow>?]>): FxRun {
  const scoredAtMs = nowMs - 22.75 * HOUR_MS, runId = `live-${new Date(scoredAtMs).toISOString().slice(0, 10)}`, trades = new Map<string, TradeRow[]>();
  const scores = specs.map(([c, spec, over]): ScoreRow => {
    const mine = spec === null ? [] : tradesFor(c, spec).filter((t) => t.exitMs <= scoredAtMs), calls = mine.filter((t) => t.arm === 0);
    trades.set(c.id, mine);
    const base = scoreBaseOf(c, calls.length > 0 ? 'READ' : 'UNDERPOWERED', calls.length > 0 ? '' : 'power multiple 2.000 > 1', { era: spec?.era ?? 'e1:fx', multiple: calls.length > 0 ? 0.5 : 2, pending: 0, drops: {} }, null, { runId, nowMs: scoredAtMs, R: LOOP_R });
    const read: Partial<ScoreRow> = calls.length > 0 ? { verdict: 'FAIL', n: calls.length, nEff: calls.length, days: new Set(calls.map((t) => Math.floor(t.entryMs / DAY_MS))).size, e: 0.1, lbE: -0.1, ubE: 0.3, eRandom: 0, deltaE: 0.1, lbDeltaE: -0.1, ubDeltaE: 0.3, maxLosingStreak: 4, maxDrawdownR: 5 } : {};
    return { ...base, ...read, ...over };
  });
  return { runId, scoredAtMs, scores, trades };
}
/** A nightly that replays `run` as it was stored: `nightlyRun`'s seam, for a world whose windows are scripted. */
export const fxNightly = (run: FxRun) => async (d: NightlyDeps): Promise<NightlyResult> => {
  const items = d.conditions.flatMap((c) => { const s = run.scores.find((x) => x.conditionId === c.id); return s === undefined ? [] : [{ score: { ...s }, trades: run.trades.get(c.id)! }]; });
  const counts = { READ: 0, UNDERPOWERED: 0, SEALED: 0, INDETERMINATE: 0, pending: 0, scoreRows: items.length, tradeRows: 0, written: null, noSource: {}, errored: 0, errors: [], newFacts: 0, newRecords: 0, readBack: 0 };
  return { code: 3, line: 'CONDITION_SCORER_VERDICT=INDETERMINATE — dry run: nothing written', counts, plan: { runId: run.runId, conditions: [], items } };
};
/** structural_snapshots rows at `bps` for every hour the spread window asks for. */
export const fxSpreadRows = (bps: number, keys: ReadonlyArray<readonly [string, string]> = [['BINANCE', 'AAA'], ['BYBIT', 'AAA']]) => async (_sql: string, params: readonly unknown[]): Promise<Array<Record<string, unknown>>> => {
  const [from, to] = params as [number, number], out: Array<Record<string, unknown>> = [];
  for (let ts = from; ts < to; ts += HOUR_MS) for (const [venue, symbol] of keys) out.push({ venue, symbol, ts, spread_bps: bps });
  return out;
};

/** The registry and the ledger in memory; `append` refuses a stored key, as 063's primary key does. */
export function memoryLoopStore(conditions: readonly Condition[], run: () => FxRun | null): LoopStore & { rows: LoopRow[] } {
  const rows: LoopRow[] = [], key = (r: LoopRow): string => `${r.gate}|${r.round}|${r.seq}`;
  return {
    rows,
    ledger: async (gate) => rows.filter((r) => r.gate === gate),
    newestRun: async () => run(),
    scores: async () => run()?.scores ?? [],
    challengers: async () => conditions.filter((c) => c.origin === 'challenger'),
    firstRuns: async () => new Map(conditions.map((c) => [c.id, 'evolve-r0001'] as const)),
    append: async (add) => { if (add.some((a) => rows.some((r) => key(r) === key(a)))) throw new Error('duplicate key (gate, round, seq)'); rows.push(...add); },
  };
}

type Seams = { run: (d: LoopDeps) => Promise<LoopResult>; tokenOf: (v: 'RECORDED' | 'SKIPPED' | 'SEALED' | 'INDETERMINATE', detail: string) => { line: string; code: number } };
/** Two ways: the token's truth table, and whole cycles in memory that must record, must skip, must stay sealed and must
 *  refuse. `run` and `tokenOf` are the loop's own; a mutant of either must turn it red. */
export async function loopSelfTest(o: Seams): Promise<{ ok: boolean; lines: string[] }> {
  const lines: string[] = [];
  const check = (name: string, ok: boolean): void => { lines.push(`${ok ? 'ok' : 'FAIL'} ${name}`); };
  check('only RECORDED exits 0', o.tokenOf('RECORDED', 'x').code === 0 && (['SKIPPED', 'SEALED', 'INDETERMINATE'] as const).every((v) => o.tokenOf(v, 'x').code === 3 && o.tokenOf(v, 'x').line === `AOE_LOOP_VERDICT=${v} — x`));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aoe-loop-selftest-'));
  try {
    const rhoFile = path.join(dir, 'rho.json'), now = fxNow(31), conds = [FX_INC, FX_CHECK, FX_FADE];
    fs.writeFileSync(rhoFile, LOOP_RHO);
    const window = { fromDay: 0, days: 30, perDay: 10 };
    const run = fxRun(now, [[FX_INC, { ...window, p: 0.4, pRandom: 0.33, salt: 1 }], [FX_CHECK, null], [FX_FADE, { ...window, p: 0.62, pRandom: 0.33, salt: 2 }]]);
    const store = memoryLoopStore(conds, () => run), log: string[] = [], opened: string[] = [];
    const deps = (over: Partial<LoopDeps> = {}, st: LoopStore = store): LoopDeps => ({
      nowMs: now, R: LOOP_R, G: LOOP_G, frame: FX_FRAME, rhoFile, capture: `PASS@${new Date(now - 12 * HOUR_MS).toISOString()}`, routes: [], env: {},
      open: async () => { opened.push('open'); return { store: st, records: memoryStore(), rows: async function* () { /* the scripted nightly reads none */ }, spreads: fxSpreadRows(5), close: async () => undefined }; },
      log: (l) => { log.push(l); }, nightly: fxNightly(run), ...over,
    });
    const sealed = await o.run(deps({ nowMs: LOOP_G.liveSealUntilMs - 1 }));
    check('a run before the seal lifts is SEALED and opens nothing', /^AOE_LOOP_VERDICT=SEALED — /.test(sealed.line) && sealed.code === 3 && opened.length === 0);
    const unrecorded = await o.run(deps({}, { ...store, append: async () => { throw new Error('refused'); } }));
    check('a failed insert is INDETERMINATE, and what the round decided is never printed', /^AOE_LOOP_VERDICT=INDETERMINATE — the insert failed/.test(unrecorded.line) && unrecorded.code === 3 && !log.some((l) => /CONDITION_GATE_VERDICT=|PROMOTE/.test(l)) && store.rows.length === 0);
    const altered = await o.run(deps({ nightly: fxNightly({ ...run, scores: run.scores.map((s) => ({ ...s, reason: 'altered' })) }) }));
    check('a replay that differs from the stored row is INDETERMINATE and writes nothing', /replays differently .* in reason/.test(altered.line) && altered.code === 3 && store.rows.length === 0);
    const first = await o.run(deps());
    check('a due round with a clearing challenger is RECORDED: its PROMOTE, its CYCLE, a DUE challenge', first.code === 0 && first.record?.counts === true && first.record.challenge.state === 'DUE' && store.rows.some((r) => r.kind === 'PROMOTE') && store.rows.filter((r) => r.kind === 'CYCLE').length === 1);
    const stored = store.rows.length, again = await o.run(deps({ nowMs: now + 24 * HOUR_MS }));
    check('the next day is SKIPPED, naming the recorded round', /^AOE_LOOP_VERDICT=SKIPPED — round 1 /.test(again.line) && store.rows.length === stored);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  return { ok: lines.every((l) => l.startsWith('ok')), lines };
}
