// expectancy/registry/nightly-pool.ts — AOE-CONDITION-NIGHTLY-W1 (T12): where the nightly's tasks run (ruling Q6 → A).
//
//   processPool  W child processes (nightly-worker.ts), each under `--max-old-space-size=WORKER_HEAP_MB` and handed one
//                task at a time. A child that exits while the pool is open (a crash, an out-of-heap abort, a kill)
//                fails every task in flight and every later one with WorkerFailure: the night then writes nothing
//                (registry-nightly.ts). Children start on the first `init`, so a sealed night forks none.
//   inlinePool   the same tasks in this process (a dry run's default, the fixtures). `delay` holds each result back
//                for a while of its own, so a test can make tasks finish in any order.
// A task's result is matched to its task, never to its place in the order the tasks finish.
import { fork, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import v8 from 'node:v8';
import { runTask, type NightlyTask, type PowerOut, type PowerTask, type ScoreOut, type ScoreTask, type TaskInit } from './nightly-tasks.js';

/** Worker processes per night (ruling Q6 → A: W = 2). */
export const NIGHTLY_WORKERS = 2;
/** Every worker's V8 heap cap, in MB: the scorer's own cap (ops/cron/condition-scorer.sh SCORER_HEAP_MB). */
export const WORKER_HEAP_MB = 1024;

/** A worker process ended while the pool was open: the night must fail, not continue without it. */
export class WorkerFailure extends Error {
  constructor(message: string) { super(message); this.name = 'WorkerFailure'; }
}
export interface WorkerStats { pid: number; maxRssKb: number; heapPeakMb: number; heapLimitMb: number; execArgv: string[] }
export interface NightlyPool {
  readonly size: number;
  /** Hand every worker the night's registration and ρ̂ (starts the workers on first use). */
  init(i: TaskInit): Promise<void>;
  run(t: PowerTask): Promise<PowerOut>;
  run(t: ScoreTask): Promise<ScoreOut>;
  /** Each worker's own peaks (ru_maxrss; heap sampled after every task) and its V8 heap limit. */
  stats(): Promise<WorkerStats[]>;
  close(): Promise<void>;
}

export function inlinePool(o: { size?: number; delay?: (seq: number) => number } = {}): NightlyPool {
  let init: TaskInit | null = null, seq = 0;
  const run = (t: NightlyTask): Promise<PowerOut | ScoreOut> => new Promise((resolve, reject) => {
    const n = seq++;
    let out: PowerOut | ScoreOut;
    try {
      if (init === null) throw new Error('the pool was not initialised');
      out = runTask(t, init);
    } catch (e) { reject(e); return; }
    const ms = o.delay?.(n) ?? -1;
    if (ms < 0) resolve(out); else setTimeout(() => resolve(out), ms);
  });
  return {
    size: o.size ?? 1,
    async init(i) { init = i; },
    run: run as NightlyPool['run'],
    async stats() { return []; },
    async close() { init = null; },
  };
}

type Msg = { kind: 'ready' } | { kind: 'done'; seq: number; out?: PowerOut | ScoreOut; error?: string } | { kind: 'stats'; stats: WorkerStats };
interface Job { seq: number; task: NightlyTask; resolve: (x: PowerOut | ScoreOut) => void; reject: (e: unknown) => void }
interface Slot { child: ChildProcess; job: Job | null; ready: Promise<void> }

/** The worker entry beside this file, and the flags it runs under (TypeScript through tsx when this file is .ts). */
export function workerCommand(heapMb = WORKER_HEAP_MB): { entry: string; execArgv: string[] } {
  const ext = path.extname(__filename);
  return { entry: path.join(__dirname, `nightly-worker${ext}`), execArgv: [...(ext === '.ts' ? ['--import', 'tsx'] : []), `--max-old-space-size=${heapMb}`] };
}

export function processPool(size: number = NIGHTLY_WORKERS, o: { heapMb?: number } = {}): NightlyPool {
  if (!Number.isInteger(size) || size < 1) throw new Error(`processPool: ${size} workers`);
  const { entry, execArgv } = workerCommand(o.heapMb);
  let slots: Slot[] | null = null, failure: WorkerFailure | null = null, closing = false, seq = 0;
  const queue: Job[] = [];
  const fail = (why: string): void => {
    if (failure !== null || closing) return;
    failure = new WorkerFailure(why);
    for (const s of slots ?? []) { if (s.job !== null) { s.job.reject(failure); s.job = null; } }
    for (const j of queue.splice(0)) j.reject(failure);
    for (const s of slots ?? []) s.child.kill('SIGKILL');
  };
  const pump = (): void => {
    if (slots === null || failure !== null) return;
    for (const s of slots) {
      if (s.job !== null || queue.length === 0) continue;
      const j = queue.shift()!;
      s.job = j;
      s.child.send({ kind: 'task', seq: j.seq, task: j.task });
    }
  };
  const start = (): Slot[] => Array.from({ length: size }, () => {
    const child = fork(entry, [], { execArgv, serialization: 'advanced', stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    const slot: Slot = { child, job: null, ready: Promise.resolve() };
    child.on('exit', (code, signal) => fail(`worker ${child.pid ?? '?'} exited (code ${code ?? 'none'}, signal ${signal ?? 'none'})${slot.job !== null ? ' during a task' : ''}`));
    child.on('error', (e) => fail(`worker ${child.pid ?? '?'}: ${e.message}`));
    child.on('message', (m: Msg) => {
      if (m.kind !== 'done' || slot.job === null || slot.job.seq !== m.seq) return;
      const j = slot.job;
      slot.job = null;
      if (m.error !== undefined) j.reject(new Error(m.error)); else j.resolve(m.out!);
      pump();
    });
    return slot;
  });
  const ask = <T>(s: Slot, msg: object, want: Msg['kind'], pick: (m: Msg) => T): Promise<T> => new Promise((resolve, reject) => {
    if (failure !== null) { reject(failure); return; }
    const onMsg = (m: Msg): void => { if (m.kind === want) { s.child.off('message', onMsg); s.child.off('exit', onExit); resolve(pick(m)); } };
    const onExit = (): void => { s.child.off('message', onMsg); reject(failure ?? new WorkerFailure(`worker ${s.child.pid ?? '?'} exited`)); };
    s.child.on('message', onMsg);
    s.child.once('exit', onExit);
    s.child.send(msg);
  });
  const run = (task: NightlyTask): Promise<PowerOut | ScoreOut> => new Promise((resolve, reject) => {
    if (failure !== null) { reject(failure); return; }
    if (slots === null) { reject(new Error('the pool was not initialised')); return; }
    queue.push({ seq: seq++, task, resolve, reject });
    pump();
  });
  return {
    size,
    async init(i) {
      if (failure !== null) throw failure;
      slots ??= start();
      await Promise.all(slots.map((s) => ask(s, { kind: 'init', init: i }, 'ready', () => undefined)));
    },
    run: run as NightlyPool['run'],
    async stats() { return slots === null ? [] : Promise.all(slots.map((s) => ask(s, { kind: 'stats' }, 'stats', (m) => (m as { stats: WorkerStats }).stats))); },
    async close() {
      closing = true;
      for (const s of slots ?? []) if (s.child.exitCode === null && s.child.signalCode === null) { s.child.disconnect(); }
      await Promise.all((slots ?? []).map((s) => (s.child.exitCode !== null || s.child.signalCode !== null ? undefined : new Promise<void>((r) => s.child.once('exit', () => r())))));
      slots = null;
    },
  };
}

/** The worker side of the protocol (nightly-worker.ts calls it with its own process). */
export function serveWorker(proc: NodeJS.Process): void {
  let init: TaskInit | null = null, heapPeak = 0;
  const note = (): void => { heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed); };
  proc.on('message', (m: { kind: string; seq?: number; init?: TaskInit; task?: NightlyTask }) => {
    if (m.kind === 'init') { init = m.init!; proc.send!({ kind: 'ready' }); return; }
    if (m.kind === 'stats') {
      proc.send!({ kind: 'stats', stats: { pid: proc.pid, maxRssKb: proc.resourceUsage().maxRSS, heapPeakMb: Math.round(heapPeak / 1048576), heapLimitMb: Math.round(v8.getHeapStatistics().heap_size_limit / 1048576), execArgv: proc.execArgv } });
      return;
    }
    if (m.kind === 'task') {
      try {
        if (init === null) throw new Error('a task before init');
        const out = runTask(m.task!, init);
        note();
        proc.send!({ kind: 'done', seq: m.seq, out });
      } catch (e) { note(); proc.send!({ kind: 'done', seq: m.seq, error: e instanceof Error ? e.message : String(e) }); }
    }
  });
  proc.on('disconnect', () => proc.exit(0));
}
