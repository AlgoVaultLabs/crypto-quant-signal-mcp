// expectancy/registry/nightly-tasks.ts — AOE-CONDITION-NIGHTLY-W1 (T12): the nightly's two CPU-bound steps, one
// window per task, as data in and data out, so a worker process (nightly-pool.ts) runs them exactly as the main one
// would (ruling Q6 → A, 2026-12-13):
//   power  registry-live.ts `windowPowerOf` (T4's `powerOf`) on one window's entries [UTC day, stopPct, coin];
//   score  the one reader (`windowOf`) over the window's stored records, then registry-live.ts `windowScoreOf`.
// Both are the oracle's own functions; a task only carries their inputs. Every number crosses a process boundary by
// structured clone (Node's 'advanced' IPC serialization), so it arrives bit for bit; the records travel packed.
import { stratumKey } from '../bench/bench-random.js';
import { DAY_MS, MIN_MS, type Registered } from '../bench/bench-spec.js';
import { decodePart, type DrawRec, type Part, type RawPart, type Rec } from './nightly-store.js';
import { windowPowerOf, windowScoreOf, windowTradesOf, type Rho, type ScoreRow, type TradeRow } from './registry-live.js';
import { tradedSide, type Condition } from './registry-spec.js';

/** What the one reader needs of a call: its signal id, its time, and its coin (`ck` = `venue|coin`). */
export interface ReaderCall { id: number; ms: number; coin: string; ck: string }

const dayOf = (ms: number): number => Math.floor(ms / DAY_MS) * DAY_MS;
const byCoinOf = <T extends { ck: string }>(calls: readonly T[]): Array<[string, T[]]> => {
  const m = new Map<string, T[]>();
  for (const c of calls) { const a = m.get(c.ck); if (a) a.push(c); else m.set(c.ck, [c]); }
  return [...m.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
};

/**
 * THE ONE READER: a powered window's trades, rebuilt from the store's records in the order the oracle's pass 2 inserts
 * them (coins sorted; per coin the calls in served order, then each stratum's draws 0..m·n−1, strata by day), then
 * registry-live.ts `windowTradesOf` — the oracle's sort and trade rows. `calls`: the window's eligible matured calls.
 * Throws when the store lacks a record the window needs: a stored window is read back whole or not at all.
 */
export function windowOf(parts: readonly Part[], cond: Condition, calls: readonly ReaderCall[], era: string, R: Pick<Registered, 'm' | 'slippagePct'>, runId: string, withRows = true): ReturnType<typeof windowTradesOf> & { readBack: number } {
  const index = new Map<string, { calls: Map<number, Rec>; draws: DrawRec[] }>();
  for (const p of parts) {
    const k = `${p.coin}|${p.dayMs}`;
    const e = index.get(k) ?? { calls: new Map<number, Rec>(), draws: [] };
    p.callIds.forEach((id, i) => e.calls.set(id, p.calls[i]));
    p.draws.forEach((r, j) => { e.draws[p.drawsFrom + j] = r; });
    index.set(k, e);
  }
  const side = tradedSide(cond), venue = cond.scope.venue;
  const groups = byCoinOf(calls), coins = groups.map(([, cs]) => cs[0].coin);
  const recs: number[] = [], keys: string[] = [];
  groups.forEach(([, cs], coinIdx) => {
    const coin = cs[0].coin, days = new Map<number, number>();
    for (const c of cs) {
      const day = dayOf(c.ms), r = index.get(`${coin}|${day}`)?.calls.get(c.id);
      if (r === undefined) throw new Error(`the store holds no record of call ${c.id} (${venue} ${coin}) for ${cond.id}`);
      const t = Math.floor(c.ms / MIN_MS) * MIN_MS;
      recs.push(0, r.kind, r.stopPct, r.markPct, r.fundingPct, t, coinIdx, t + r.exitOffMin * MIN_MS);
      keys.push(String(c.id));
      days.set(day, (days.get(day) ?? 0) + 1);
    }
    for (const [day, n] of days) {
      const key = stratumKey(day, venue, coin, side), draws = index.get(`${coin}|${day}`)!.draws;
      for (let j = 0; j < R.m * n; j++) {
        const r = draws[j];
        if (r === undefined) throw new Error(`the store holds ${draws.length} draw(s) of stratum ${key}; ${cond.id} needs ${R.m * n}`);
        const t = day + r.minuteOfDay * MIN_MS;
        recs.push(1, r.kind, r.stopPct, r.markPct, r.fundingPct, t, coinIdx, t + r.exitOffMin * MIN_MS);
        keys.push(`${era}|${key}#${j}`);
      }
    }
  });
  return { ...windowTradesOf(recs, keys, cond, coins, R.slippagePct[venue] as number, era, runId, withRows), readBack: keys.length };
}

/** A window's coins once, and per entry an index into them (a few bytes an entry across the process boundary). */
interface Coins { coins: string[]; coinIdx: Int32Array }
const coinsOf = (n: number, coinAt: (i: number) => string): Coins => {
  const at = new Map<string, number>(), coins: string[] = [], coinIdx = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const c = coinAt(i);
    let k = at.get(c);
    if (k === undefined) { k = coins.length; coins.push(c); at.set(c, k); }
    coinIdx[i] = k;
  }
  return { coins, coinIdx };
};

export interface PowerTask extends Coins { kind: 'power'; cond: Condition; day: Float64Array; stopPct: Float64Array }
export interface ScoreTask extends Coins {
  kind: 'score'; cond: Condition; era: string; runId: string; withRows: boolean;
  /** The newest window's score-row base (registry-live.ts `scoreBaseOf`); null: an older era, read for its trades only. */
  base: ScoreRow | null;
  /** The window's eligible matured calls, in pass 1's order. */
  ids: Float64Array; ms: Float64Array;
  /** The stored parts of the window's (coin, day) strata only, packed. */
  parts: RawPart[];
}
export type NightlyTask = PowerTask | ScoreTask;
export type PowerOut = ReturnType<typeof windowPowerOf>;
/** A score task's result; `ok: false` is the window's own failure (a record the store lacks), never the night's. */
export type ScoreOut = { ok: true; readBack: number; score: ScoreRow | null; rows: TradeRow[] } | { ok: false; error: string };
export interface TaskInit { R: Registered; rho: Rho | null }

export function powerTaskOf(cond: Condition, entries: ReadonlyArray<readonly [number, number, string]>): PowerTask {
  const day = new Float64Array(entries.length), stopPct = new Float64Array(entries.length);
  entries.forEach(([d, s], i) => { day[i] = d; stopPct[i] = s; });
  return { kind: 'power', cond, day, stopPct, ...coinsOf(entries.length, (i) => entries[i][2]) };
}
export function scoreTaskOf(o: Omit<ScoreTask, 'kind' | 'ids' | 'ms' | 'coins' | 'coinIdx'>, calls: ReadonlyArray<{ id: number; ms: number; coin: string }>): ScoreTask {
  const ids = new Float64Array(calls.length), ms = new Float64Array(calls.length);
  calls.forEach((c, i) => { ids[i] = c.id; ms[i] = c.ms; });
  return { kind: 'score', ...o, ids, ms, ...coinsOf(calls.length, (i) => calls[i].coin) };
}

/** Run one task. A power task's error is the night's (it throws); a score task's is its window's (`ok: false`). */
export function runTask(t: PowerTask, init: TaskInit): PowerOut;
export function runTask(t: ScoreTask, init: TaskInit): ScoreOut;
export function runTask(t: NightlyTask, init: TaskInit): PowerOut | ScoreOut;
export function runTask(t: NightlyTask, init: TaskInit): PowerOut | ScoreOut {
  if (t.kind === 'power') {
    if (init.rho === null) throw new Error('a power task needs the registered ρ̂');
    const entries: Array<[number, number, string]> = [];
    for (let i = 0; i < t.day.length; i++) entries.push([t.day[i], t.stopPct[i], t.coins[t.coinIdx[i]]]);
    return windowPowerOf(t.cond, entries, init.R, init.rho);
  }
  try {
    const venue = t.cond.scope.venue, calls: ReaderCall[] = [];
    for (let i = 0; i < t.ids.length; i++) { const coin = t.coins[t.coinIdx[i]]; calls.push({ id: t.ids[i], ms: t.ms[i], coin, ck: `${venue}|${coin}` }); }
    const w = windowOf(t.parts.map(decodePart), t.cond, calls, t.era, init.R, t.runId, t.withRows);
    return { ok: true, readBack: w.readBack, score: t.base === null ? null : windowScoreOf(t.base, t.cond, w, init.R), rows: t.withRows ? w.rows : [] };
  } catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
}
