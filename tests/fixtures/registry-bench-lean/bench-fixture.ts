// AOE-LEAN-BENCH-W1 — a bench run for tests/unit/registry-bench-lean.test.ts.
//
// The same construction as tests/unit/condition-registry.test.ts `benchFixture` (T4's registered panel, pairs, skeleton
// pass and read output, all synthetic), widened so the lean pass has something to batch: THREE coins (so a 3-shard
// pass gives every shard a coin) and several cells T4 read per hold, σ and plain brackets mixed in one hold (the sim's
// coin context is built per batch, with σ only when the batch holds a σ bracket). No real price, no outcome, no figure.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { BRACKET_MENU } from '../../../src/scripts/expectancy/brackets.js';
import type { CoinData } from '../../../src/scripts/expectancy/bench/bench-archive.js';
import { beginPass, registrationShaOf, sha256Hex, type Exec } from '../../../src/scripts/expectancy/bench/bench-pass.js';
import { SIDES, skeletonDir, skeletonLines, skeletonOfCoin, skeletonSha, type CoinSkeleton } from '../../../src/scripts/expectancy/bench/bench-read.js';
import { CORPUS_FROM_MS, RHO_WINDOW, type Registered } from '../../../src/scripts/expectancy/bench/bench-spec.js';
import { CEILING_REGISTERED, type CeilingRegistered } from '../../../src/scripts/expectancy/ceiling/ceiling-spec.js';
import { panelFileOf, pairsFileOf } from '../../../src/scripts/expectancy/ceiling/ceiling-pass.js';
import { runBenchShard, type BenchDeps } from '../../../src/scripts/expectancy/registry/registry-bench.js';
import { syntheticCoin } from '../expectancy-ceiling/synthetic-coin.js';

export const FX_FROM = Date.UTC(2023, 9, 1), FX_END = Date.UTC(2024, 2, 1);
export const COINS = ['AAA', 'BBB', 'CCC'];
const SEEDS: Record<string, number> = { AAA: 1, BBB: 2, CCC: 3 };
export const FX_OPTS = { m: 2, seed: 'REG-FX', B: 100, minNEff: 1, minDays: 20, slip: 0.05 };

/** Cells T4 read: five at 4 h (σ brackets S5 and X2 among them), two at 8 h, one at 24 h. */
export const READ = ['1h|long|S2@4h', '1h|long|S5@4h', '1h|short|S1@4h', '1h|short|X1@4h', '1h|short|X2@4h', '1h|long|S5@8h', '1h|short|S2@8h', '1h|short|S2@24h'];
export const INDET = '1h|long|S2@0.5h';
const EVERY_1H = BRACKET_MENU.flatMap((b) => SIDES.map((s) => `1h|${s}|${b.id}`));
export const UNDER = EVERY_1H.filter((k) => !READ.includes(k) && k !== INDET).sort();

const DATA = new Map<string, CoinData>(), SKS = new Map<string, CoinSkeleton>();
export const coinOf = (coin: string): CoinData => {
  if (!DATA.has(coin)) DATA.set(coin, syntheticCoin({ coin, seed: SEEDS[coin], fromMs: FX_FROM, toMs: FX_END, venue: 'BINANCE' }));
  return DATA.get(coin)!;
};
export const skOf = (coin: string): CoinSkeleton => {
  if (!SKS.has(coin)) SKS.set(coin, skeletonOfCoin(coinOf(coin), ['1h']));
  return SKS.get(coin)!;
};

const HEAD = 'c'.repeat(40);
const gitAt: Exec = (_cmd, args) => {
  if (args.includes('rev-parse')) return `${HEAD}\n`;
  if (args.includes('merge-base')) return '';
  if (args.includes('status')) return '';
  throw new Error(`unexpected git ${args.join(' ')}`);
};
const shaF = (f: string): string => sha256Hex(readFileSync(f));

export interface LeanFx {
  root: string; run: string; jobs: number; lines: string[]; deps: BenchDeps;
  /** Every shard run, in order: mode and hold. */
  shardRuns: Array<{ mode: string; hold: number }>;
}
/** A fresh run dir with T4's skeleton pass done, its read output in the cache, and deps whose shards run in process. */
export function leanFixture(jobs: number, parentDir: string): LeanFx {
  const root = mkdtempSync(join(parentDir, 'lean-fx-')), cache = join(root, 'cache'), run = join(root, 'run');
  mkdirSync(cache, { recursive: true });
  writeFileSync(panelFileOf(cache, 'BINANCE'), `${COINS.join('\n')}\n`);
  writeFileSync(pairsFileOf(cache, 'BINANCE'), COINS.map((c) => `${c}|1h|4\n`).join(''));
  const rho = join(cache, 'rho.json');
  const spot = { from: new Date(RHO_WINDOW.fromMs).toISOString(), to: new Date(RHO_WINDOW.endMs).toISOString(), source: 'Binance spot 1m, COIN+USDT', fundingR: 0 };
  writeFileSync(rho, JSON.stringify({ window: spot, K: 4, rho: {} }));
  const R: Registered = {
    path: 'audits/fixture.md', m: FX_OPTS.m, seed: FX_OPTS.seed, B: FX_OPTS.B, minNEff: FX_OPTS.minNEff, minDays: FX_OPTS.minDays, rhoK: 4,
    windows: { corpusFromMs: CORPUS_FROM_MS, tDiagEndMs: FX_END, rhoFromMs: RHO_WINDOW.fromMs, rhoEndMs: RHO_WINDOW.endMs },
    slippagePct: { BINANCE: FX_OPTS.slip }, skeletonSha: skeletonSha(skeletonLines(COINS.map(skOf))), deltaR: 0.1,
    underpowered: UNDER, rhoSha256: shaF(rho),
    inputs: { BINANCE: { panel: shaF(panelFileOf(cache, 'BINANCE')), pairs: shaF(pairsFileOf(cache, 'BINANCE')) } },
  };
  const regSha = registrationShaOf(R);
  const rows = [...READ.map((cell) => ({ cell, status: 'FAIL' })), { cell: INDET, status: 'INDETERMINATE', reason: 'fixture: not identifiable' }, ...UNDER.map((cell) => ({ cell, status: 'UNDERPOWERED' }))];
  writeFileSync(join(cache, 't4-BINANCE.json'), JSON.stringify({ venue: 'BINANCE', stamp: { registrationSha: regSha }, rows }));
  const CR: CeilingRegistered = { ...CEILING_REGISTERED, t4RegistrationSha: regSha, t4Reads: { BINANCE: { file: 't4-BINANCE.json', sha256: shaF(join(cache, 't4-BINANCE.json')) } } };
  const b = beginPass({ pass: 'skeleton', venue: 'BINANCE', run, jobs, repo: '/repo', exec: gitAt, argv: [], panelFile: panelFileOf(cache, 'BINANCE'), pairsFile: pairsFileOf(cache, 'BINANCE'), R, dir: skeletonDir(run) });
  if (b.refuse !== null) throw new Error(`fixture: ${b.refuse}`);
  for (const c of COINS) writeFileSync(join(skeletonDir(run), `${c}.json`), JSON.stringify(skOf(c)));
  const lines: string[] = [], shardRuns: LeanFx['shardRuns'] = [];
  const deps: BenchDeps = {
    exec: gitAt, log: (l) => lines.push(l), repo: '/repo', cacheRoot: cache, R, CR,
    runShards: async (mode, args, n) => {
      shardRuns.push({ mode, hold: Number(args[args.indexOf('--hold') + 1]) });
      for (let i = 0; i < n; i++) runBenchShard(mode, [...args, '--shard', String(i), '--of', String(n)], deps);
    },
    loadCoin: (_venue, coin) => coinOf(coin),
  };
  return { root, run, jobs, lines, deps, shardRuns };
}
export const benchArgv = (fx: LeanFx): string[] => ['--jobs', String(fx.jobs), '--run', fx.run, '--venue', 'BINANCE'];

/** Every file under `dir`, by path relative to it, with its sha256 — the byte-parity instrument. */
export function treeShas(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string): void => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p)] = shaF(p);
    }
  };
  walk(dir);
  return out;
}
export const mkTmp = (prefix: string): string => mkdtempSync(join(tmpdir(), prefix));
