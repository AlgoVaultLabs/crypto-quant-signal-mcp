// expectancy/lean-heap.ts — AOE-LEAN-BENCH-W1's two heap primitives, moved here unchanged (AOE-BINANCE-REBIND-W1 A7).
//
// `iterateOnly` and `releaseHeap` were written in registry/registry-lean.ts (T14). T4's read (bench/bench-pass.ts,
// `--lean-eval`) needs them too, but registry-lean.ts reaches bench-pass.ts (registry-trades.ts → registry-spec.ts →
// bench-pass.ts `sha256Hex`), so importing it there would close a cycle. They live in this leaf instead, which imports
// no value, and registry-lean.ts re-exports them unchanged: one definition, two callers.
import type { Trade } from './expectancy.js';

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
