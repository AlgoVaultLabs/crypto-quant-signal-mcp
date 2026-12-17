// expectancy/loop/loop-run.ts — AOE-LIVE-LOOP-W1 (ARC-AOE-AUTOTUNE T10): the weekly loop, one command.
//
// Runs INSIDE the app container, from ops/cron/aoe-loop.sh:
//   --rho FILE           T4's registered ρ̂ file (bench-pass.ts `rhoArgRefusal`: its window, source and sha256)
//   --capture V@T        the newest raw_input_capture result on the host, `PASS|FAIL|INDETERMINATE@<ISO-8601Z>`
//   --self-test          hermetic, two-way (AOE_LOOP_SELFTEST=PASS|FAIL)
// There is no dry run: a decision printed and not recorded would be a look nobody registered.
//
// score → gate → diagnose → challenge → route, each step a landed function called here and copied nowhere:
//   score      a REPLAY of the newest nightly run, never a second derivation: registry-nightly.ts `nightlyRun` at that
//              run's own clock, over the rows created by then, on an overlay of its store, with an archive that loads
//              nothing. Each replayed score row must equal the stored one (loop-cells.ts `scoreDiff`).
//   gate       gate-round.ts `gateRound`, in this process, on the replayed windows, spread-table-run.ts `spreadRun`'s
//              table and the gate's own records out of aoe_loop_records. The round's time is this run's clock.
//   diagnose   each cell's stored score row, projected (loop-cells.ts `diagnoseOf`).
//   challenge  whether T8's round would say anything new (`challengeOf`); it is never run from here.
//   route      route-propose.ts `proposeRun` over the whole ledger. It prints; every switch is Mr.1's.
// Then ONE insert stores the round's records and the CYCLE record (loop-db.ts). What the gate decided, and every step
// after it, is printed only once that insert has succeeded, so nothing is ever shown that was not recorded.
//
// Each step prints its own token. Last comes exactly one AOE_LOOP_VERDICT line:
//   RECORDED       the cycle is stored (exit 0)
//   SKIPPED        the last recorded round is younger than loop-spec.ts `roundEveryMs` (exit 3)
//   SEALED         before GATE_REGISTERED.liveSealUntilMs, by the clock, before anything is read (exit 3)
//   INDETERMINATE  anything else, a thrown error included; nothing is written (exit 3)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AoeRoute } from '../../../lib/aoe-route-assignment.js';
import { buildPoolConfig, dbQuery, isPgBackend } from '../../../lib/performance-db.js';
import { runScript } from '../../../lib/script-lifecycle.js';
import { rhoArgRefusal } from '../bench/bench-pass.js';
import { REGISTERED, type Registered } from '../bench/bench-spec.js';
import { argOf } from '../ceiling/ceiling-pass.js';
import type { RoundQueue } from '../evolve/evolve-queue.js';
import { ROUND_QUEUES } from '../evolve/evolve-rounds.js';
import { gateRound, gateTokenOf, type GateRecord, type SpreadTable } from '../gate/gate-round.js';
import { GATE_REGISTERED, gateShaOf, type GateRegistered } from '../gate/gate-spec.js';
import { overlayStore, pgStore, type NightlyStore } from '../registry/nightly-store.js';
import { liveRowPages, type Db } from '../registry/registry-db.js';
import type { ArchiveSource, LiveRow, Rho, ScoreRow, WritePlan } from '../registry/registry-live.js';
import { nightlyRun } from '../registry/registry-nightly.js';
import { LIVE_FROM_MS, type Condition } from '../registry/registry-spec.js';
import { proposeRoutes, proposeRun, type Proposal } from '../route/route-propose.js';
import { spreadRun, type RunDeps as SpreadDeps } from '../spread/spread-table-run.js';
import {
  actionsOf, captureInputOf, cellsOf, challengeOf, countsOf, diagnoseOf, gateInputOf, holdOut, ledgerStateOf, nightlyInputOf, queuePlanOf, replaySetOf, scoreDiff, shortId,
} from './loop-cells.js';
import { pgLoopStore, type LoopRow, type LoopStore } from './loop-db.js';
import { loopSelfTest } from './loop-self-test.js';
import { LOOP_RULES, type CountInput, type CycleRecord } from './loop-spec.js';

const TOKEN = 'AOE_LOOP_VERDICT';
type Verdict = 'RECORDED' | 'SKIPPED' | 'SEALED' | 'INDETERMINATE';
/** The one verdict line and its exit code: 0 only on RECORDED. */
export const loopTokenOf = (verdict: Verdict, detail: string): { line: string; code: number } => ({ line: `${TOKEN}=${verdict} — ${detail.replace(/\s*\n\s*/g, ' ')}`, code: verdict === 'RECORDED' ? 0 : 3 });

/** What a run reads and writes, opened only once the seal, the arguments and ρ̂ have passed. */
export interface LoopIo {
  store: LoopStore;
  /** Migration 062's facts and records. Read only: the replay writes to an overlay. */
  records: NightlyStore;
  /** The emitted arm of `signals` from `fromS` (epoch seconds), in served order. */
  rows: (fromS: number) => AsyncIterable<readonly LiveRow[]>;
  spreads: SpreadDeps['query'];
  close(): Promise<void>;
}
export interface LoopDeps {
  nowMs: number; R: Registered | null; G: GateRegistered;
  /** The newest recorded T8 round: its frame names the gate cells. */
  frame: RoundQueue;
  rhoFile: string; capture: string;
  open: () => Promise<LoopIo>;
  log: (line: string) => void;
  /** Seams for the fixtures; the CLI sets none. */
  routes?: readonly AoeRoute[]; env?: NodeJS.ProcessEnv; nightly?: typeof nightlyRun; gate?: typeof gateRound;
}
export interface LoopResult { code: number; line: string; record: CycleRecord | null }

const iso = (ms: number): string => new Date(ms).toISOString();
const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const NOTHING: ArchiveSource = { load: async () => ({ cd: null, availEndMs: -Infinity, why: 'the replay loads nothing' }) };

/** The rows created by `nowMs`, and no page past the first later one (they come in served order). */
async function* createdBy(pages: AsyncIterable<readonly LiveRow[]>, nowMs: number): AsyncIterable<readonly LiveRow[]> {
  for await (const page of pages) {
    const keep = page.filter((r) => r.createdAt * 1000 <= nowMs);
    if (keep.length > 0) yield keep;
    if (keep.length < page.length) return;
  }
}

/** The replay of a stored run over `conditions`, compared with it row for row; a refusal names the first difference. */
async function replay(d: LoopDeps, io: LoopIo, run: { runId: string; scoredAtMs: number }, conditions: readonly Condition[], stored: ReadonlyMap<string, ScoreRow>, rho: Rho): Promise<{ refuse: string } | { items: WritePlan['items']; readBack: number }> {
  if (conditions.length === 0) return { items: [], readBack: 0 };
  const r = await (d.nightly ?? nightlyRun)({
    nowMs: run.scoredAtMs, rows: createdBy(io.rows(Math.floor(LIVE_FROM_MS / 1000)), run.scoredAtMs), conditions, archive: NOTHING, io: null, rho, R: d.R as Registered,
    store: overlayStore(io.records), write: null, trades: 'all', log: (l) => d.log(`[aoe-loop] replay: ${l}`),
  });
  const items = new Map(r.plan.items.map((it) => [it.score.conditionId, it] as const));
  for (const c of conditions) {
    const was = stored.get(c.id), now = items.get(c.id);
    if (was === undefined) return { refuse: `${run.runId} holds no score row for ${shortId(c.id)}` };
    if (now === undefined) return { refuse: `${shortId(c.id)} did not replay: ${r.counts.errors[0] ?? r.line}` };
    const diff = scoreDiff(was, now.score);
    if (diff.length > 0) return { refuse: `${shortId(c.id)} replays differently from its stored row in ${diff.join(', ')}` };
  }
  return { items: r.plan.items, readBack: r.counts.readBack };
}

/** The measured spreads of the 28 days up to the last full hour, through the landed run; null unless its token is OK. */
async function spreadsOf(d: LoopDeps, io: LoopIo): Promise<{ table: SpreadTable | null; token: string }> {
  let token = '', text = '';
  const code = await spreadRun(['--out', '(memory)'], { nowMs: d.nowMs, query: io.spreads, log: (l) => { d.log(l); token = l; }, writeFile: (_p, t) => { text = t; } });
  return { table: code === 0 && text !== '' ? (JSON.parse(text) as { spreads: SpreadTable }).spreads : null, token };
}

/** The route step: route-propose.ts over the gate's whole ledger, through the file it takes. */
function routeOf(d: LoopDeps, ledger: readonly GateRecord[], log: (l: string) => void): Proposal | null {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aoe-loop-'));
  try {
    const file = path.join(dir, 'ledger.json');
    let proposal: Proposal | null = null;
    fs.writeFileSync(file, JSON.stringify({ ledger }), { mode: 0o600 });
    const code = proposeRun(['--gate-out', file], { committed: d.routes, G: d.G, log, propose: (...a) => (proposal = proposeRoutes(...a)) });
    return code === 0 ? proposal : null;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

export async function loopRun(d: LoopDeps): Promise<LoopResult> {
  const end = (verdict: Verdict, detail: string, record: CycleRecord | null = null): LoopResult => {
    const t = loopTokenOf(verdict, detail);
    d.log(t.line);
    return { ...t, record };
  };
  if (d.nowMs < d.G.liveSealUntilMs) return end('SEALED', `no live window is read before ${iso(d.G.liveSealUntilMs)}; nothing read or written`);
  let io: LoopIo | null = null;
  try {
    if (d.R === null) return end('INDETERMINATE', 'no registration (bench-spec.ts REGISTERED is null)');
    const why = rhoArgRefusal(d.rhoFile, d.R);
    if (why !== null) return end('INDETERMINATE', why);
    const rho = fs.readFileSync(d.rhoFile, 'utf8');
    io = await d.open();
    const c = await cycleOf(d, d.R, io, rho);
    if ('verdict' in c) return end(c.verdict, c.detail);
    try { await io.store.append(c.rows); } catch (e) {
      return end('INDETERMINATE', `the insert failed, so round ${c.record.round} is not recorded and what it decided is not shown: ${said(e)}`);
    }
    for (const l of c.held) d.log(l);
    const { record } = c, red = record.inputs.filter((i) => !i.green);
    d.log(`AOE_LOOP_LAST_RECORDED=${iso(record.timeMs)}`);
    d.log(`AOE_LOOP_ACTIONS=${record.actions.join(' ') || 'none'}`);
    return end('RECORDED', `round=${record.round} counts=${record.counts} challenge=${record.challenge.state} route=${/^ROUTE_PROPOSE_VERDICT=(\w+)/.exec(record.steps.route)?.[1] ?? 'none'} actions=${record.actions.length} run=${record.runs.nightly} red=${red.map((i) => `${i.name} (${i.why})`).join('; ') || 'none'}`, record);
  } catch (e) {
    return end('INDETERMINATE', `a thrown error: ${said(e)}; nothing written`);
  } finally {
    await io?.close().catch(() => undefined);
  }
}

type Cycle = { verdict: Verdict; detail: string } | { rows: LoopRow[]; record: CycleRecord; held: string[] };
/** One cycle up to its insert: the rows to store, and the lines held back until they are. */
async function cycleOf(d: LoopDeps, R: Registered, io: LoopIo, rho: string): Promise<Cycle> {
  const no = (detail: string): Cycle => ({ verdict: 'INDETERMINATE', detail: `${detail}; nothing written` });
  const { G, nowMs } = d, gate = gateShaOf(G);

  // when
  const ledger = (await io.store.ledger(gate)).filter((r) => r.source === 'gate').map((r) => r.record as GateRecord);
  const state = ledgerStateOf(ledger, G), round = state.rounds + 1;
  d.log(`AOE_LOOP_LAST_RECORDED=${state.lastMs === null ? 'none' : iso(state.lastMs)}`);
  if (state.lastMs !== null && nowMs - state.lastMs < LOOP_RULES.roundEveryMs) {
    return { verdict: 'SKIPPED', detail: `round ${state.rounds} was recorded at ${iso(state.lastMs)}; round ${round} is due from ${iso(state.lastMs + LOOP_RULES.roundEveryMs)}` };
  }

  // score
  const run = await io.store.newestRun();
  if (run === null) return no('no nightly run is stored (aoe_condition_scores is empty)');
  const age = nowMs - run.scoredAtMs;
  if (!(age >= 0 && age <= LOOP_RULES.maxRunAgeMs)) return no(`the newest nightly run ${run.runId} was scored at ${iso(run.scoredAtMs)}, not within the last ${LOOP_RULES.maxRunAgeMs / 3_600_000} h`);
  const stored = new Map((await io.store.scores(run.runId)).map((s) => [s.conditionId, s] as const));
  const challengers = await io.store.challengers(), firstRun = await io.store.firstRuns(), cells = cellsOf(d.frame, G);
  const queued = queuePlanOf(cells, challengers, state, round), wanted = replaySetOf(queued);
  const back = await replay(d, io, run, wanted, stored, (JSON.parse(rho) as { rho: Rho }).rho);
  const score = 'refuse' in back ? `AOE_LOOP_SCORE_VERDICT=INDETERMINATE — ${back.refuse}`
    : wanted.length === 0 ? `AOE_LOOP_SCORE_VERDICT=NOTHING_QUEUED — no challenger is queued and none serves, so ${run.runId} was not replayed`
      : `AOE_LOOP_SCORE_VERDICT=REPLAYED — ${run.runId}: ${wanted.length} condition(s), each equal to its stored row; read_back=${back.readBack}`;
  d.log(score);
  if ('refuse' in back) return no(back.refuse);

  // the gate's input
  const plan = holdOut(queued, stored);
  for (const u of plan.unqueued) d.log(`[aoe-loop] not queued: ${u.cell} ${shortId(u.conditionId)} — ${u.why}`);
  const spread = await spreadsOf(d, io);
  if (spread.table === null) return no(`no spread table: ${spread.token}`);
  const result = (d.gate ?? gateRound)(gateInputOf({ round, timeMs: nowMs, rho, plan, items: back.items, firstRun, spreads: spread.table, ledger }), { R, G });
  const token = gateTokenOf(result);
  if (token.code !== 0) { d.log(token.line); return no(`the gate refused round ${round}: ${result.reason}`); }

  // From here on every line may show what the gate decided: it is held back until the round is stored.
  const held: string[] = [token.line], hold = (l: string): void => { held.push(l); };
  for (const x of result.decisions) hold(`[aoe-loop] ${x.kind} ${x.cell} ${shortId(x.conditionId)} (${x.rule}${x.cause === null ? '' : ` ${x.cause}`})`);
  const whole = [...ledger, ...result.ledger], after = ledgerStateOf(whole, G), router = { routes: d.routes, env: d.env };
  const diagnoses = cells.map((c) => { const id = after.serving.get(c.key)!.conditionId; return diagnoseOf(c, id, stored.get(id), R, router); });
  for (const x of diagnoses) hold(`[aoe-loop] ${x.cell}: ${x.state}${x.payoff === null ? '' : ` (${x.payoff})`}${x.state === 'NOT_READ' ? ` (${x.status})` : ''} · gate serves ${shortId(x.gateServes)} · server serves ${shortId(x.serverServes)}`);
  const tally = (s: string): number => diagnoses.filter((x) => x.state === s).length;
  const diagnose = `AOE_LOOP_DIAGNOSE_VERDICT=DIAGNOSED — ${diagnoses.length} cells: FAILING ${tally('FAILING')}, STABLE ${tally('STABLE')}, NOT_READ ${tally('NOT_READ')}; DEGRADING is NOT_READABLE on ${diagnoses.filter((x) => x.degrading === 'NOT_READABLE').length}`;
  hold(diagnose);
  const challenge = challengeOf(cells, challengers, after);
  const asked = `AOE_LOOP_CHALLENGE_VERDICT=${challenge.state} — ${challenge.live.length} live challenger(s)${challenge.changed.map((c) => `; ${c.cell} now serves ${shortId(c.conditionId)}`).join('')}`;
  hold(asked);
  const route: string[] = [];
  const proposal = routeOf(d, whole, (l) => { route.push(l); hold(l); });

  const inputs: CountInput[] = [nightlyInputOf(run.runId, firstRun.keys(), stored), { name: 'spread', green: /^SPREAD_TABLE_VERDICT=OK\b/.test(spread.token), why: spread.token }, captureInputOf(d.capture, nowMs)];
  const runs = { loop: `loop-${iso(nowMs).slice(0, 10)}`, nightly: run.runId };
  const record: CycleRecord = {
    kind: 'CYCLE', gate, round, timeMs: nowMs, runs, steps: { score, spread: spread.token, gate: token.line, diagnose, challenge: asked, route: route[route.length - 1] },
    cells: diagnoses, challenge, unqueued: plan.unqueued, route: route.slice(0, -1), counts: countsOf(inputs), inputs, actions: actionsOf(result.ledger, challenge, proposal),
  };
  const row = (source: LoopRow['source'], r: GateRecord | CycleRecord, seq: number): LoopRow => ({ gate, round, seq, source, kind: r.kind, runId: runs.loop, timeMs: nowMs, record: r });
  return { rows: [...result.ledger.map((r, i) => row('gate', r, i)), row('loop', record, result.ledger.length)], record, held };
}

// ── the CLI ─────────────────────────────────────────────────────────────────────────────────────────────────────────
async function openStore(): Promise<LoopIo> {
  if (!isPgBackend()) throw new Error('DATABASE_URL is required: the registry and the ledger are in Postgres');
  const db: Db = { query: (sql, params) => dbQuery(sql, [...params]) };
  // The rows stream through one cursor, so on one connection of their own (registry-db.ts `liveRowPages`).
  const { Client } = await import('pg');
  const conn = new Client(buildPoolConfig(process.env.DATABASE_URL as string));
  await conn.connect();
  return {
    store: pgLoopStore(db), records: pgStore(db), spreads: (sql, params) => dbQuery<Record<string, unknown>>(sql, [...params]),
    rows: (fromS) => liveRowPages({ query: async (sql, params) => (await conn.query(sql, [...params])).rows }, fromS),
    close: () => conn.end(),
  };
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2), log = (l: string): void => console.log(l);
  if (argv.length === 1 && argv[0] === '--self-test') {
    const t = await loopSelfTest({ run: loopRun, tokenOf: loopTokenOf });
    for (const l of t.lines) log(l);
    log(`AOE_LOOP_SELFTEST=${t.ok ? 'PASS' : 'FAIL'}`);
    return t.ok ? 0 : 1;
  }
  const known = ['--rho', '--capture'], bad = argv.find((a, i) => (i % 2 === 0 ? !known.includes(a) : a.startsWith('--')));
  if (bad !== undefined || argv.length % 2 !== 0) {
    const t = loopTokenOf('INDETERMINATE', `bad arguments ${JSON.stringify(argv)} (${known.join(' V, ')} V | --self-test)`);
    log(t.line);
    return t.code;
  }
  const frame = ROUND_QUEUES.reduce((a, b) => (b.round > a.round ? b : a));
  return (await loopRun({ nowMs: Date.now(), R: REGISTERED, G: GATE_REGISTERED, frame, rhoFile: argOf('--rho', argv) ?? '', capture: argOf('--capture', argv) ?? '', open: openStore, log })).code;
}

if (require.main === module) void runScript('aoe-loop', main);
