// expectancy/ceiling/ceiling-run.ts — AOE-EXPECTANCY-CEILING-W1: the ceiling's one command.
//
//   npx tsx src/scripts/expectancy/bench/bench-run.ts skeleton --jobs N --run RUN        (T4's skeleton pass, at HEAD)
//   npx tsx src/scripts/expectancy/ceiling/ceiling-run.ts fit --jobs N --run RUN         (BINANCE, the fit block)
//   npx tsx src/scripts/expectancy/ceiling/ceiling-run.ts heldout --jobs N --run RUN     (BINANCE, the held-out block)
//   npx tsx src/scripts/expectancy/ceiling/ceiling-run.ts check --jobs N --run RUN       (the verdict; BYBIT for SERVED wins)
//   npx tsx src/scripts/expectancy/ceiling/ceiling-run.ts render --run RUN --out FILE    (the readout, to the vault)
//   npx tsx src/scripts/expectancy/ceiling/ceiling-run.ts self-test
// When the held-out stage reports a SERVED win, the check stage reads BYBIT on T4's passes of RUN/check-BYBIT
// (`bench-run.ts skeleton --venue BYBIT --run RUN/check-BYBIT`, then `cells` the same) before it runs.
// Every study setting comes from bench-spec.ts REGISTERED (bound by ceiling-spec.ts CEILING_REGISTERED); arguments are
// operational only (bench-pass.ts `settingsOf`). Every stage prints one `EXPECTANCY_CEILING_VERDICT=READ|INDETERMINATE`
// line; exit 0 only on READ with at least one cell, else 3. Outputs go under RUN (the caller names a path under
// ~/.cache/algovault/expectancy-ceiling/) and, for render, where --out says (a vault path) — never the repository.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { execGit } from '../bench/bench-pass.js';
import { cacheRoot } from '../bench/bench-archive.js';
import { loadBybitCoin } from '../bench/bench-bybit.js';
import { loadCorpusCoin } from '../bench/bench-read.js';
import { REGISTERED, T_DIAG_END_MS, VENUE, applyServedFlags } from '../bench/bench-spec.js';
import { CEILING_REGISTERED } from './ceiling-spec.js';
import { argOf, checkStage, fitStage, heldoutStage, runShardMode, type CeilingDeps } from './ceiling-pass.js';
import { selfTest } from './ceiling-read.js';
import { renderResults } from './ceiling-render.js';

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
/** Runs this CLI once per shard (`<mode> …args --shard i --of n`), at most `jobs` alive; rejects on a failed shard. */
async function runShards(mode: string, args: readonly string[], jobs: number): Promise<void> {
  const run = (i: number): Promise<void> => new Promise((res, rej) => {
    const p = spawn(process.execPath, [...process.execArgv, __filename, mode, ...args, '--shard', String(i), '--of', String(jobs)], { stdio: ['ignore', 'ignore', 'inherit'] });
    p.on('exit', (c) => (c === 0 ? res() : rej(new Error(`${mode} shard ${i} exited ${c}`))));
  });
  await Promise.all(Array.from({ length: jobs }, (_, i) => run(i)));
}
const deps = (): CeilingDeps => ({
  exec: execGit, log: (l) => console.log(l), runShards, repo: REPO, cacheRoot: cacheRoot(), R: REGISTERED, CR: CEILING_REGISTERED,
  loadCoin: (venue, coin) => {
    if (venue === VENUE) return loadCorpusCoin(coin);
    if (venue === 'BYBIT') return loadBybitCoin(coin, T_DIAG_END_MS);
    throw new Error(`no source for ${venue} (T4 R0)`);
  },
});

async function main(): Promise<number> {
  applyServedFlags();
  const mode = process.argv[2], argv = process.argv.slice(3);
  if (mode === 'self-test') {
    const t = selfTest();
    for (const l of t.lines) console.log(l);
    console.log(`EXPECTANCY_CEILING_SELFTEST=${t.ok ? 'PASS' : 'FAIL'}`);
    return t.ok ? 0 : 1;
  }
  if (mode === 'render') {
    const run = argOf('--run', argv), out = argOf('--out', argv);
    if (!run || !out) { console.log('EXPECTANCY_CEILING_RENDER_VERDICT=INDETERMINATE — --run DIR and --out FILE are required'); return 3; }
    const r = renderResults(run);
    if (r.refuse !== null) { console.log(`EXPECTANCY_CEILING_RENDER_VERDICT=INDETERMINATE — ${r.refuse}`); return 3; }
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, r.md!);
    console.log(`EXPECTANCY_CEILING_RENDER_VERDICT=PASS — ${out}`);
    return 0;
  }
  if (mode !== undefined && mode.endsWith('-shard')) { runShardMode(mode, argv, deps()); return 0; }
  const run = argOf('--run', argv);
  if (!run) { console.log('EXPECTANCY_CEILING_VERDICT=INDETERMINATE — --run DIR is required'); return 3; }
  const o = { run, jobs: Number(argOf('--jobs', argv) ?? '10'), argv };
  if (mode === 'fit') return fitStage(o, deps());
  if (mode === 'heldout') return heldoutStage(o, deps());
  if (mode === 'check') return checkStage(o, deps());
  console.log(`EXPECTANCY_CEILING_VERDICT=INDETERMINATE — unknown mode ${mode ?? '(none)'}`);
  return 3;
}

// process.exitCode, never process.exit(): a queued pipe write would lose the token (tests/unit/verdict-exit-path.test.ts).
if (require.main === module) main().then((c) => { process.exitCode = c; }, (e) => { console.error(e instanceof Error ? e.stack : String(e)); console.log(`EXPECTANCY_CEILING_VERDICT=INDETERMINATE — ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 3; });
