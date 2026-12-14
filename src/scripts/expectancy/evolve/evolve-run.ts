// expectancy/evolve/evolve-run.ts — AOE-CONDITION-EVOLVE-W1: the round's one command (aoe-1, never the laptop).
//
//   node --expose-gc --max-old-space-size=CAP --import tsx src/scripts/expectancy/evolve/evolve-run.ts round --round N --frame FILE --skeleton-run DIR --out DIR [--pending ID,ID]
//       (CAP: the registration's §1, from the memory projection; a round without --expose-gc refuses, INDETERMINATE, exit 3,
//        as bench-pass.ts `leanEvalRefusal` refuses the lean eval: its memory fit counts on its collections)
//       FILE: T16's rebound registry read (bench-BINANCE.json, sha256 EVOLVE_REGISTERED.frameRead); DIR: T16's run, whose
//       skeleton/ is read, never written; --out: a fresh dir for round.json and queue.json. The bench cache root is
//       EXPECTANCY_BENCH_CACHE (bench-archive.ts `cacheRoot`), as every bench pass reads it.
//   node --import tsx src/scripts/expectancy/evolve/evolve-run.ts self-test
// One EVOLVE_ROUND_VERDICT=RECORDED|INDETERMINATE line (exit 0 | 3); the self-test one EVOLVE_SELFTEST=PASS|FAIL line.
// Every study setting comes from bench-spec.ts REGISTERED and evolve-spec.ts EVOLVE_REGISTERED; arguments are
// operational only.
import path from 'node:path';
import { cacheRoot } from '../bench/bench-archive.js';
import { execGit } from '../bench/bench-pass.js';
import { loadCorpusCoin } from '../bench/bench-read.js';
import { REGISTERED, applyServedFlags } from '../bench/bench-spec.js';
import { argOf } from '../ceiling/ceiling-pass.js';
import { evolvePass } from './evolve-pass.js';
import { evolveSelfTest } from './evolve-self-test.js';
import { EVOLVE_REGISTERED, TOKEN } from './evolve-spec.js';

const REPO = path.resolve(__dirname, '..', '..', '..', '..');

/** The command: `args` without the node and script paths; `gc` is node's (globalThis.gc under --expose-gc). */
export function main(args: readonly string[], log: (line: string) => void = (l) => console.log(l), gc: unknown = (globalThis as { gc?: unknown }).gc): number {
  const mode = args[0], argv = args.slice(1);
  if (mode === 'self-test') {
    const t = evolveSelfTest();
    for (const l of t.lines) log(l);
    log(`EVOLVE_SELFTEST=${t.ok ? 'PASS' : 'FAIL'}`);
    return t.ok ? 0 : 1;
  }
  if (mode !== 'round') { log(`${TOKEN}=INDETERMINATE — mode ${String(mode)}: round | self-test`); return 3; }
  if (typeof gc !== 'function') {
    log(`${TOKEN}=INDETERMINATE — a round needs node --expose-gc (NODE_OPTIONS or the node command line): the lean eval's memory fit counts on its collections (bench-pass.ts leanEvalRefusal)`);
    return 3;
  }
  const round = Number(argOf('--round', argv)), frame = argOf('--frame', argv), skeletonRun = argOf('--skeleton-run', argv), out = argOf('--out', argv);
  if (!Number.isInteger(round) || !frame || !skeletonRun || !out) { log(`${TOKEN}=INDETERMINATE — --round N, --frame FILE, --skeleton-run DIR and --out DIR are required`); return 3; }
  const pending = (argOf('--pending', argv) ?? '').split(',').filter(Boolean);
  applyServedFlags();
  return evolvePass({ round, frame, skeletonRun, out, pending }, {
    exec: execGit, repo: REPO, R: REGISTERED, E: EVOLVE_REGISTERED, cacheRoot: cacheRoot(), nowMs: Date.now(), log,
    loadCoin: (venue, coin) => { if (venue !== 'BINANCE') throw new Error(`no source for ${venue}: the generator reads the BINANCE bench only`); return loadCorpusCoin(coin); },
  }).code;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
