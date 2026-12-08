// expectancy/registry/registry-run.ts — AOE-CONDITION-REGISTRY-W1: the bench replay's one command (Mac).
//
//   npx tsx src/scripts/expectancy/bench/bench-run.ts skeleton --jobs N --run RUN [--venue BYBIT]   (T4's skeleton, at HEAD)
//   npx tsx src/scripts/expectancy/bench/bench-run.ts cells --jobs N --run RUN --venue BYBIT         (a check venue only)
//   npx tsx src/scripts/expectancy/registry/registry-run.ts bench --jobs N --run RUN [--venue BYBIT] [--batch-mb N]
//                    (--batch-mb: AOE-LEAN-BENCH-W1's lean pass — batches of ≤ N MB projected sim records, the lean eval;
//                     every output byte-identical to the default pass's; needs node --expose-gc)
//   npx tsx src/scripts/expectancy/registry/registry-run.ts render --run-BINANCE RUN --run-BYBIT RUN --out FILE
//   npx tsx src/scripts/expectancy/registry/registry-run.ts self-test
// Every study setting comes from bench-spec.ts REGISTERED (bound by CEILING_REGISTERED.t4RegistrationSha); arguments
// are operational only. `bench` prints one CONDITION_REGISTRY_VERDICT=READ|INDETERMINATE line (exit 0 only on READ with
// a condition read, else 3); `render` one CONDITION_REGISTRY_RENDER_VERDICT=PASS|FAIL|INDETERMINATE (FAIL: a parity
// mismatch with T4's read). RUN is a path under ~/.cache/algovault/condition-registry/; --out a vault path.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { cacheRoot } from '../bench/bench-archive.js';
import { loadBybitCoin } from '../bench/bench-bybit.js';
import { execGit } from '../bench/bench-pass.js';
import { loadCorpusCoin } from '../bench/bench-read.js';
import { REGISTERED, T_DIAG_END_MS, applyServedFlags } from '../bench/bench-spec.js';
import { argOf } from '../ceiling/ceiling-pass.js';
import { CEILING_REGISTERED } from '../ceiling/ceiling-spec.js';
import { BENCH_SHARD_MODES, benchPass, benchSelfTest, runBenchShard, type BenchDeps } from './registry-bench.js';
import { renderResults } from './registry-render.js';

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
/** Runs this CLI once per shard (`<mode> …args --shard i --of n`), all at once; rejects on a failed shard. */
async function runShards(mode: string, args: readonly string[], jobs: number): Promise<void> {
  const run = (i: number): Promise<void> => new Promise((res, rej) => {
    const p = spawn(process.execPath, [...process.execArgv, __filename, mode, ...args, '--shard', String(i), '--of', String(jobs)], { stdio: ['ignore', 'ignore', 'inherit'] });
    p.on('exit', (c) => (c === 0 ? res() : rej(new Error(`${mode} shard ${i} exited ${c}`))));
  });
  await Promise.all(Array.from({ length: jobs }, (_, i) => run(i)));
}
const deps = (): BenchDeps => ({
  exec: execGit, log: (l) => console.log(l), runShards, repo: REPO, cacheRoot: cacheRoot(), R: REGISTERED, CR: CEILING_REGISTERED,
  loadCoin: (venue, coin) => {
    if (venue === 'BINANCE') return loadCorpusCoin(coin);
    if (venue === 'BYBIT') return loadBybitCoin(coin, T_DIAG_END_MS);
    throw new Error(`no source for ${venue} (T4 R0)`);
  },
});

async function main(): Promise<number> {
  applyServedFlags();
  const mode = process.argv[2], argv = process.argv.slice(3);
  if (mode === 'self-test') {
    const t = benchSelfTest();
    for (const l of t.lines) console.log(l);
    console.log(`CONDITION_REGISTRY_SELFTEST=${t.ok ? 'PASS' : 'FAIL'}`);
    return t.ok ? 0 : 1;
  }
  if (mode === 'render') {
    const out = argOf('--out', argv);
    const runs = ['BINANCE', 'BYBIT'].map((venue) => ({ venue, run: argOf(`--run-${venue}`, argv) })).filter((x): x is { venue: string; run: string } => typeof x.run === 'string');
    if (!out || runs.length === 0) { console.log('CONDITION_REGISTRY_RENDER_VERDICT=INDETERMINATE — --out FILE and at least one --run-<VENUE> RUN are required'); return 3; }
    const r = renderResults(runs, { cacheRoot: cacheRoot(), CR: CEILING_REGISTERED });
    if (r.refuse !== null) { console.log(`CONDITION_REGISTRY_RENDER_VERDICT=INDETERMINATE — ${r.refuse}`); return 3; }
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, r.md!);
    const bad = r.mismatches!.length;
    console.log(`CONDITION_REGISTRY_RENDER_VERDICT=${bad === 0 ? 'PASS' : 'FAIL'} — cells=${r.cells} parity_mismatches=${bad} → ${out}`);
    return bad === 0 ? 0 : 1;
  }
  if (mode !== undefined && BENCH_SHARD_MODES.includes(mode)) { runBenchShard(mode, argv, deps()); return 0; }
  if (mode === 'bench') {
    const run = argOf('--run', argv);
    if (!run) { console.log('CONDITION_REGISTRY_VERDICT=INDETERMINATE — --run DIR is required'); return 3; }
    // AOE-LEAN-BENCH-W1: `--batch-mb N` selects the lean pass (registry-bench.ts). It is this CLI's operational flag
    // (every output byte-identical at any value), so it is taken here and never reaches T4's settings check.
    const i = argv.indexOf('--batch-mb');
    const batchMb = i < 0 ? undefined : /^\d+(\.\d+)?$/.test(argv[i + 1] ?? '') ? Number(argv[i + 1]) : NaN;
    const rest = i < 0 ? argv : [...argv.slice(0, i), ...argv.slice(i + 2)];
    // The lean eval's memory fit counts on its collections (registry-lean.ts `releaseHeap`). Shards inherit this
    // process's execArgv and NODE_OPTIONS, so a parent with gc exposed gives every shard gc.
    if (batchMb !== undefined && typeof (globalThis as { gc?: unknown }).gc !== 'function') {
      console.log(`CONDITION_REGISTRY_VERDICT=INDETERMINATE — ${argOf('--venue', rest) ?? 'BINANCE'}: --batch-mb needs node --expose-gc (NODE_OPTIONS or the node command line): the lean eval's memory fit counts on its collections`);
      return 3;
    }
    return benchPass({ venue: argOf('--venue', rest) ?? 'BINANCE', run, jobs: Number(argOf('--jobs', rest) ?? '10'), argv: rest, batchMb }, deps());
  }
  console.log(`CONDITION_REGISTRY_VERDICT=INDETERMINATE — unknown mode ${mode ?? '(none)'}`);
  return 3;
}

// process.exitCode, never process.exit(): a queued pipe write would lose the token (tests/unit/verdict-exit-path.test.ts).
if (require.main === module) main().then((c) => { process.exitCode = c; }, (e) => { console.error(e instanceof Error ? e.stack : String(e)); console.log(`CONDITION_REGISTRY_VERDICT=INDETERMINATE — ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 3; });
