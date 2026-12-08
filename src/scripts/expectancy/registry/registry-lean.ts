// expectancy/registry/registry-lean.ts — AOE-LEAN-BENCH-W1: one condition's eval inside aoe-1's 3,500 MiB container.
//
// registry-bench.ts `evalShard` (35f6922b) holds a condition's records three times as Float64 (the shard parts, their
// concatenation, the sorted copy) and then one T1 Trade object per record, both arms at once. At the largest
// condition T13 projects (~14.06 M records, m = 9: ~1.4 M cell and ~12.65 M random) that is 2.70 GB off-heap before
// ~2.5 GB of Trade objects. This module computes the same score row from the same inputs, in the same order:
//   readRecs     the shard files read straight into ONE buffer, in shard order (no parts, no concatenated copy);
//   armOrder     per arm, an index sort on a Uint32Array in registry-trades.ts `sortRecs`'s order (entry, coin, arm,
//                kind, stop, mark, funding, exit; NaN last), ties in input order — exactly what the stable sort of the
//                whole array gives each arm (see the note at `cmpRecs`; the tie property it needs is asserted);
//   leanEval     the cell arm's Trades as an array (scoreOf indexes it); the random arm's sorted records written to a
//                scratch file and the buffer dropped, then the random arm handed to scoreOf as an ITERATE-ONLY arm that
//                rebuilds its Trades chunk by chunk from that file, through the one constructor (registry-trades.ts
//                `tradesOfRecs`). scoreOf (registry-score.ts, imported, unchanged) reads the random arm only by
//                `for … of` (expectancy.ts `score`, `strataMultiple`, `netE`); any other read of it throws, so a later
//                change there is a loud refusal, never a silently different score.
// Under node --expose-gc, a full collection before the record buffer and another before scoreOf keep the eval's
// off-heap peak and its heap peak apart (`releaseHeap`). The score is scoreOf's, called once per condition; nothing
// here re-derives E or a bound.
import fs from 'node:fs';
import type { Trade, VersusOpts } from '../expectancy.js';
import type { Condition } from './registry-spec.js';
import { XREC, tradesOfRecs } from './registry-trades.js';
import { scoreOf, type Score } from './registry-score.js';

/** Bytes per record on disk (XREC Float64 values). */
export const REC_BYTES = XREC * 8;
/** Records per chunk when the random arm is written to and rebuilt from its scratch file (leanEval's default). */
const CHUNK = 1 << 16;

function readFully(fd: number, into: Uint8Array, at: number, length: number, position: number, file: string): void {
  for (let off = 0; off < length;) {
    const n = fs.readSync(fd, into, at + off, Math.min(length - off, 1 << 30), position + off);
    if (n === 0) throw new Error(`registry-lean: ${file} ended ${length - off} bytes early`);
    off += n;
  }
}

/** Every shard file of a condition, in the order given, read straight into one buffer. Each file must hold whole
 *  records (the sim pass appends whole records only). */
export function readRecs(files: readonly string[]): Float64Array {
  const sizes = files.map((f) => fs.statSync(f).size);
  sizes.forEach((s, i) => { if (s % REC_BYTES !== 0) throw new Error(`registry-lean: ${files[i]} holds ${s} bytes, not whole records of ${REC_BYTES}`); });
  const recs = new Float64Array(sizes.reduce((n, s) => n + s, 0) / 8);
  const u8 = new Uint8Array(recs.buffer);
  let at = 0;
  files.forEach((f, i) => {
    const fd = fs.openSync(f, 'r');
    try { readFully(fd, u8, at, sizes[i], 0, f); } finally { fs.closeSync(fd); }
    at += sizes[i];
  });
  return recs;
}

/** The key order of registry-trades.ts `sortRecs`. */
const KEYS = [5, 6, 0, 1, 2, 3, 4, 7] as const;
/**
 * `sortRecs`'s comparison of records a and b (record indices), then input order. Two NaNs compare equal here, where
 * `sortRecs` returns 1 both ways. The two orders agree because, within one arm of one condition, records that tie on
 * (entry, coin) are identical in every field (one coin, side and bracket, simulated deterministically), so their
 * order cannot change a byte. `armOrder` asserts that property on every input (`tieRefusal`); it is not taken on
 * trust from registry-trades.ts.
 */
function cmpRecs(recs: Float64Array, a: number, b: number): number {
  for (const k of KEYS) {
    const x = recs[a * XREC + k], y = recs[b * XREC + k];
    if (x === y) continue;
    const xn = Number.isNaN(x), yn = Number.isNaN(y);
    if (xn && yn) continue;
    if (xn) return 1;
    if (yn) return -1;
    return x - y;
  }
  return a - b;
}

const same = (x: number, y: number): boolean => x === y || (Number.isNaN(x) && Number.isNaN(y));
/** In one pass over the sorted order: the first two adjacent records that tie on (entry, coin) but differ in another
 *  field, named; null when every such tie is an exact duplicate. A tied group is contiguous (entry and coin lead the
 *  key order), so adjacent equality covers the whole group. */
function tieRefusal(recs: Float64Array, idx: Uint32Array, arm: number): string | null {
  for (let j = 1; j < idx.length; j++) {
    const a = idx[j - 1] * XREC, b = idx[j] * XREC;
    if (recs[a + 5] !== recs[b + 5] || recs[a + 6] !== recs[b + 6]) continue;
    for (let k = 0; k < XREC; k++) {
      if (!same(recs[a + k], recs[b + k])) return `records ${idx[j - 1]} and ${idx[j]} of arm ${arm} tie on entry ${recs[a + 5]} and coin ${recs[a + 6]} but differ in field ${k} (${recs[a + k]} vs ${recs[b + k]}) — sortRecs's order of them is not determined, so the lean order cannot be shown equal to it`;
    }
  }
  return null;
}

/** The records of one arm, as record indices, in canonical order; throws when a tie on (entry, coin) is not an exact
 *  duplicate (the property `cmpRecs` relies on). */
export function armOrder(recs: Float64Array, arm: number): Uint32Array {
  let n = 0;
  for (let i = 0; i < recs.length; i += XREC) if (recs[i] === arm) n++;
  const idx = new Uint32Array(n);
  for (let i = 0, j = 0; i < recs.length; i += XREC) if (recs[i] === arm) idx[j++] = i / XREC;
  idx.sort((a, b) => cmpRecs(recs, a, b));
  const tie = tieRefusal(recs, idx, arm);
  if (tie !== null) throw new Error(`registry-lean: ${tie}`);
  return idx;
}

/** The records `order` names, from `at` for `n` records, gathered into `out`. */
function gather(recs: Float64Array, order: Uint32Array, at: number, n: number, out: Float64Array): Float64Array {
  for (let j = 0; j < n; j++) { const i = order[at + j]; out.set(recs.subarray(i * XREC, i * XREC + XREC), j * XREC); }
  return out;
}

/** An arm scoreOf may only iterate: each `for … of` calls `make` for a fresh pass; any other read throws by name. */
export function iterateOnly(make: () => Iterator<Trade>): readonly Trade[] {
  const refuse = (what: string): never => { throw new Error(`registry-lean: the random arm is read by iteration only — ${what}`); };
  return new Proxy([] as Trade[], {
    get: (_t, p) => (p === Symbol.iterator ? () => make() : refuse(`read .${String(p)}`)),
    has: (_t, p) => refuse(`asked for .${String(p)}`),
    ownKeys: () => refuse('asked for its keys'),
    getOwnPropertyDescriptor: (_t, p) => refuse(`asked for .${String(p)}'s descriptor`),
    set: (_t, p) => refuse(`set .${String(p)}`),
  });
}

/** The arm-1 Trades of a scratch file of `n` sorted records, chunk by chunk, through `tradesOfRecs`. */
function* fileTrades(file: string, n: number, cond: Condition, coins: readonly string[], slippagePct: number, chunkRecs: number): Generator<Trade> {
  const fd = fs.openSync(file, 'r');
  try {
    const chunk = new Float64Array(chunkRecs * XREC), u8 = new Uint8Array(chunk.buffer);
    for (let at = 0; at < n; at += chunkRecs) {
      const k = Math.min(chunkRecs, n - at);
      readFully(fd, u8, 0, k * REC_BYTES, at * REC_BYTES, file);
      yield* tradesOfRecs(k === chunkRecs ? chunk : chunk.subarray(0, k * XREC), 1, cond, coins, slippagePct).trades;
    }
  } finally { fs.closeSync(fd); }
}

/** The cell arm in canonical order (Trades and exits, as `tradesOfRecs` builds them), and the random arm's sorted
 *  records written to `scratch`. The record buffer stays local, so it is unreachable once this returns. */
function splitArms(files: readonly string[], cond: Condition, coins: readonly string[], slippagePct: number, scratch: string, chunkRecs: number): { trades: Trade[]; exits: number[]; nRandom: number } {
  const recs = readRecs(files);
  const o0 = armOrder(recs, 0), o1 = armOrder(recs, 1);
  if (o0.length + o1.length !== recs.length / XREC) throw new Error(`registry-lean: ${recs.length / XREC - o0.length - o1.length} record(s) on an arm that is neither 0 nor 1`);
  const cell = tradesOfRecs(gather(recs, o0, 0, o0.length, new Float64Array(o0.length * XREC)), 0, cond, coins, slippagePct);
  const fd = fs.openSync(scratch, 'w');
  try {
    const out = new Float64Array(chunkRecs * XREC);
    for (let at = 0; at < o1.length; at += chunkRecs) {
      const k = Math.min(chunkRecs, o1.length - at);
      gather(recs, o1, at, k, out);
      fs.writeSync(fd, new Uint8Array(out.buffer, 0, k * REC_BYTES));
    }
  } finally { fs.closeSync(fd); }
  return { trades: cell.trades, exits: cell.exits, nRandom: o1.length };
}

/**
 * A full collection, when node runs with --expose-gc (registry-run.ts requires it for --batch-mb); a no-op otherwise.
 * It keeps the eval's two memory phases apart (AOE-LEAN-BENCH-W1 R1): the record buffer (off-heap, 64 B a record) is
 * allocated only once the previous condition's heap is collected, and scoreOf's heap (the score arrays of the random
 * arm) grows only once the record buffer is released. registry-bench.ts's lean parent calls it once it has dropped the
 * parsed skeleton, before its shards. Collections free memory; they change no value.
 * It asks for V8's LAST-RESORT collection: a plain gc() leaves the freed pages in V8's page pool, resident (measured on
 * aoe-1, node 24: the parent's heap 181 MiB after it, its RSS still 1,800 MiB; after the last-resort one, 215 MiB).
 */
export const releaseHeap = (): void => { (globalThis as { gc?: (o: object) => void }).gc?.({ type: 'major', execution: 'sync', flavor: 'last-resort' }); };

/** One condition's eval row — `{ records, ...scoreOf(...) }`, as registry-bench.ts `evalShard` writes it — from its
 *  shard files in shard order. `scratch` is a file path outside the bench's output tree; it is removed on return.
 *  `chunkRecs` sizes the random arm's chunks (any value gives the same Trades in the same order; tests shrink it). */
export function leanEval(files: readonly string[], cond: Condition, coins: readonly string[], slippagePct: number, opts: VersusOpts, scratch: string, chunkRecs = CHUNK): { records: number } & Score {
  if (!(Number.isInteger(chunkRecs) && chunkRecs > 0)) throw new Error(`registry-lean: chunkRecs ${chunkRecs} is not a positive integer`);
  try {
    releaseHeap();
    const { trades, exits, nRandom } = splitArms(files, cond, coins, slippagePct, scratch, chunkRecs);
    releaseHeap();
    const random = iterateOnly(() => fileTrades(scratch, nRandom, cond, coins, slippagePct, chunkRecs));
    return { records: trades.length, ...scoreOf(trades, exits, random, cond.scope.tf, opts) };
  } finally { fs.rmSync(scratch, { force: true }); }
}
