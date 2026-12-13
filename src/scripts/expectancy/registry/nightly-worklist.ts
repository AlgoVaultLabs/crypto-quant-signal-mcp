// expectancy/registry/nightly-worklist.ts — AOE-CONDITION-NIGHTLY-W1 (T12), ruling Q8 → B: pass 2's worklist, packed.
//
// From the power gate until pass 2 reaches a coin, the main process holds, per coin, every (group, UTC day) whose
// records a powered window needs and the store lacks: the calls lacking a record, how far the stratum's draws must
// reach, the part to write, and the conditions that need it. On a month turn that is about a million entries; held as
// objects it was the main process's high-water mark, which the process keeps through the score phase. Here each
// coin's entries are one Int32 run — [group, day, drawsFrom, drawsTo, part, nCalls, …calls, nConds, …conds] — handed
// back once, in the order they were added. Calls and conditions are indices into the caller's own arrays.
import { DAY_MS } from '../bench/bench-spec.js';
import type { GroupKey } from './nightly-store.js';

export interface WorkItem { g: GroupKey; gk: string; dayMs: number; calls: number[]; drawsFrom: number; drawsTo: number; part: number; conds: number[] }

const int32 = (x: number, what: string): number => {
  if (!Number.isInteger(x) || x < -(2 ** 31) || x >= 2 ** 31) throw new Error(`the pass-2 worklist: ${what} ${x} is no Int32`);
  return x;
};

class Run {
  a = new Int32Array(64);
  n = 0;
  push(x: number): void {
    if (this.n === this.a.length) { const b = new Int32Array(this.a.length * 2); b.set(this.a); this.a = b; }
    this.a[this.n++] = x;
  }
}

export class Worklist {
  private readonly runs = new Map<string, Run>();
  private readonly groups: Array<{ g: GroupKey; gk: string }> = [];
  private readonly groupIx = new Map<string, number>();

  add(ck: string, g: GroupKey, gk: string, dayMs: number, calls: readonly number[], drawsFrom: number, drawsTo: number, part: number, conds: readonly number[]): void {
    if (dayMs % DAY_MS !== 0) throw new Error(`the pass-2 worklist: ${dayMs} is no UTC day`);
    const head = [int32(dayMs / DAY_MS, 'day'), int32(drawsFrom, 'drawsFrom'), int32(drawsTo, 'drawsTo'), int32(part, 'part')];
    for (const c of calls) int32(c, 'call');
    for (const c of conds) int32(c, 'condition');
    let gi = this.groupIx.get(gk);
    if (gi === undefined) { gi = this.groups.length; this.groups.push({ g, gk }); this.groupIx.set(gk, gi); }
    let r = this.runs.get(ck);
    if (r === undefined) { r = new Run(); this.runs.set(ck, r); }
    r.push(gi);
    for (const x of head) r.push(x);
    r.push(calls.length); for (const c of calls) r.push(c);
    r.push(conds.length); for (const c of conds) r.push(c);
  }

  /** The coins with entries, sorted. */
  coins(): string[] { return [...this.runs.keys()].sort(); }

  /** A coin's entries in the order they were added; the coin is then forgotten. */
  take(ck: string): WorkItem[] {
    const r = this.runs.get(ck);
    if (r === undefined) return [];
    this.runs.delete(ck);
    const out: WorkItem[] = [], a = r.a;
    for (let i = 0; i < r.n;) {
      const { g, gk } = this.groups[a[i]], dayMs = a[i + 1] * DAY_MS, drawsFrom = a[i + 2], drawsTo = a[i + 3], part = a[i + 4];
      const nCalls = a[i + 5], calls = Array.from(a.subarray(i + 6, i + 6 + nCalls));
      const nConds = a[i + 6 + nCalls], conds = Array.from(a.subarray(i + 7 + nCalls, i + 7 + nCalls + nConds));
      out.push({ g, gk, dayMs, calls, drawsFrom, drawsTo, part, conds });
      i += 7 + nCalls + nConds;
    }
    return out;
  }

  /** The bytes the runs hold, slack included. */
  bytes(): number { let n = 0; for (const r of this.runs.values()) n += r.a.byteLength; return n; }
}
