// expectancy/registry/nightly-tasks.ts — AOE-CONDITION-NIGHTLY-W1 (T12): the nightly's two CPU-bound steps, one
// window per task, as data in and data out, so a worker process (nightly-pool.ts) runs them exactly as the main one
// would (ruling Q6 → A, 2026-12-13):
//   power  registry-live.ts `windowPowerOf` (T4's `powerOf`) on one window's entries [UTC day, stopPct, coin];
//   score  the one reader (`windowOf`) over the window's stored records, then registry-live.ts `windowScoreOf`.
// Both are the oracle's own functions; a task only carries their inputs. Every number crosses a process boundary by
// structured clone (Node's 'advanced' IPC serialization), so it arrives bit for bit; the records travel packed.
import { stratumKey } from '../bench/bench-random.js';
import { DAY_MS, MIN_MS, type Registered } from '../bench/bench-spec.js';
import { CALL_W, DRAW_W, decodeIds, type RawPart } from './nightly-store.js';
import { windowPowerOf, windowScoreOf, windowTradesOf, type Rho, type ScoreRow, type TradeRow } from './registry-live.js';
import { tradedSide, type Condition } from './registry-spec.js';
import { XREC } from './registry-trades.js';

/** What the one reader needs of a call: its signal id, its time, and its coin (`ck` = `venue|coin`). */
export interface ReaderCall { id: number; ms: number; coin: string; ck: string }

const dayOf = (ms: number): number => Math.floor(ms / DAY_MS) * DAY_MS;
/** A call's place in the reader's index: part · PART_STRIDE + its index in the part. */
const PART_STRIDE = 2 ** 20;
const byCoinOf = <T extends { ck: string }>(calls: readonly T[]): Array<[string, T[]]> => {
  const m = new Map<string, T[]>();
  for (const c of calls) { const a = m.get(c.ck); if (a) a.push(c); else m.set(c.ck, [c]); }
  return [...m.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
};

/**
 * THE ONE READER: a powered window's trades, rebuilt from the store's packed records (nightly-store.ts, the layout as
 * stored: no record is decoded into an object) in the order the oracle's pass 2 inserts them (coins sorted; per coin
 * the calls in served order, then each stratum's draws 0..m·n−1, strata by day), then registry-live.ts
 * `windowTradesOf` — the oracle's sort and trade rows. `calls`: the window's eligible matured calls. A later part of a
 * stratum continues its draw stream (prefix stable); where two parts name one call or one draw, the later part's wins.
 * Throws when the store lacks a record the window needs: a stored window is read back whole or not at all.
 */
export function windowOf(parts: readonly RawPart[], cond: Condition, calls: readonly ReaderCall[], era: string, R: Pick<Registered, 'm' | 'slippagePct'>, runId: string, withRows = true): ReturnType<typeof windowTradesOf> & { readBack: number } {
  // Per (coin, day): each call id's place (part · 2^20 + its index; −1 when the part names the id but holds no record),
  // and the draw stream's runs [part, drawsFrom, count] in part order, with the stream's length as stored.
  const index = new Map<string, { calls: Map<number, number>; runs: number[]; length: number }>();
  const views: Array<{ calls: DataView; draws: DataView }> = [];
  parts.forEach((p, pi) => {
    const k = `${p.coin}|${p.dayMs}`;
    const e = index.get(k) ?? { calls: new Map<number, number>(), runs: [], length: 0 };
    const nCalls = Math.floor(p.calls.length / CALL_W), nDraws = Math.floor(p.draws.length / DRAW_W);
    decodeIds(p.callIds).forEach((id, i) => {
      if (i >= PART_STRIDE) throw new Error(`the reader: part ${p.coin} ${p.dayMs} #${p.part} names ${i + 1} calls`);
      e.calls.set(id, i < nCalls ? pi * PART_STRIDE + i : -1);
    });
    if (nDraws > 0) { e.runs.push(pi, p.drawsFrom, nDraws); e.length = Math.max(e.length, p.drawsFrom + nDraws); }
    views.push({ calls: new DataView(p.calls.buffer, p.calls.byteOffset, p.calls.byteLength), draws: new DataView(p.draws.buffer, p.draws.byteOffset, p.draws.byteLength) });
    index.set(k, e);
  });
  const side = tradedSide(cond), venue = cond.scope.venue;
  const groups = byCoinOf(calls), coins = groups.map(([, cs]) => cs[0].coin);
  const recs = new Float64Array(XREC * (R.m + 1) * calls.length), keys: string[] = [];
  let o = 0;
  const put = (arm: number, v: DataView, at: number, t: number, coinIdx: number): void => {
    recs[o] = arm; recs[o + 1] = v.getUint8(at); recs[o + 2] = v.getFloat64(at + 1, true); recs[o + 3] = v.getFloat64(at + 9, true);
    recs[o + 4] = v.getFloat64(at + 17, true); recs[o + 5] = t; recs[o + 6] = coinIdx; recs[o + 7] = t + v.getUint32(at + 25, true) * MIN_MS;
    o += XREC;
  };
  groups.forEach(([, cs], coinIdx) => {
    const coin = cs[0].coin, days = new Map<number, number>();
    for (const c of cs) {
      const day = dayOf(c.ms), at = index.get(`${coin}|${day}`)?.calls.get(c.id);
      if (at === undefined || at < 0) throw new Error(`the store holds no record of call ${c.id} (${venue} ${coin}) for ${cond.id}`);
      put(0, views[Math.floor(at / PART_STRIDE)].calls, (at % PART_STRIDE) * CALL_W, Math.floor(c.ms / MIN_MS) * MIN_MS, coinIdx);
      keys.push(String(c.id));
      days.set(day, (days.get(day) ?? 0) + 1);
    }
    for (const [day, n] of days) {
      const key = stratumKey(day, venue, coin, side), e = index.get(`${coin}|${day}`)!;
      for (let j = 0; j < R.m * n; j++) {
        let pi = -1, i = 0;
        for (let r = e.runs.length - 3; r >= 0; r -= 3) if (j >= e.runs[r + 1] && j < e.runs[r + 1] + e.runs[r + 2]) { pi = e.runs[r]; i = j - e.runs[r + 1]; break; }
        if (pi < 0) throw new Error(`the store holds ${e.length} draw(s) of stratum ${key}; ${cond.id} needs ${R.m * n}`);
        const v = views[pi].draws, at = i * DRAW_W;
        put(1, v, at + 2, day + v.getUint16(at, true) * MIN_MS, coinIdx);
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
    const w = windowOf(t.parts, t.cond, calls, t.era, init.R, t.runId, t.withRows);
    return { ok: true, readBack: w.readBack, score: t.base === null ? null : windowScoreOf(t.base, t.cond, w, init.R), rows: t.withRows ? w.rows : [] };
  } catch (err) { return { ok: false, error: err instanceof Error ? err.message : String(err) }; }
}
