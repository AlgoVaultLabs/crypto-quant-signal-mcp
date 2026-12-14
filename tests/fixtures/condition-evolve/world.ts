// AOE-CONDITION-EVOLVE-W1 — a fixture bench world for tests/unit/condition-evolve.test.ts.
//
// Two synthetic coins (tests/fixtures/expectancy-ceiling/synthetic-coin.ts), their 1h skeleton through the served path
// (bench-read.ts `skeletonOfCoin`), a fixture T4 registration bound to that skeleton and panel, and T6's registry bench
// run on them (registry-bench.ts `benchPass`, the very pass T16 ran on aoe-1): its bench-BINANCE.json is the fixture
// frame. Then evolve-pass.ts runs against the same world, as the round runs against T16's. No real price, no outcome,
// no figure from any read.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CoinData } from '../../../src/scripts/expectancy/bench/bench-archive.js';
import { beginPass, registrationShaOf, sha256Hex, type Exec } from '../../../src/scripts/expectancy/bench/bench-pass.js';
import { skeletonDir, skeletonLines, skeletonOfCoin, skeletonSha, type CoinSkeleton } from '../../../src/scripts/expectancy/bench/bench-read.js';
import { CORPUS_FROM_MS, RHO_WINDOW, type Registered } from '../../../src/scripts/expectancy/bench/bench-spec.js';
import { CEILING_REGISTERED, type CeilingRegistered } from '../../../src/scripts/expectancy/ceiling/ceiling-spec.js';
import { panelFileOf, pairsFileOf } from '../../../src/scripts/expectancy/ceiling/ceiling-pass.js';
import { BRACKET_MENU } from '../../../src/scripts/expectancy/brackets.js';
import { benchOutOf, benchPass, runBenchShard, type BenchDeps } from '../../../src/scripts/expectancy/registry/registry-bench.js';
import { EVOLVE_REGISTERED, type EvolveRegistered } from '../../../src/scripts/expectancy/evolve/evolve-spec.js';
import type { PassDeps } from '../../../src/scripts/expectancy/evolve/evolve-pass.js';
import { syntheticCoin } from '../expectancy-ceiling/synthetic-coin.js';

export const FX_FROM = Date.UTC(2023, 9, 1), FX_END = Date.UTC(2024, 2, 1);
export const COINS = ['AAA', 'BBB'];
const SEEDS: Record<string, number> = { AAA: 1, BBB: 2 };
export const FX = { m: 2, seed: 'EVOLVE-FX', B: 100, minNEff: 1, minDays: 20, slip: 0.05 };
const DATA = new Map<string, CoinData>(), SKS = new Map<string, CoinSkeleton>();
export const coinOf = (coin: string): CoinData => {
  if (!DATA.has(coin)) DATA.set(coin, syntheticCoin({ coin, seed: SEEDS[coin], fromMs: FX_FROM, toMs: FX_END, venue: 'BINANCE' }));
  return DATA.get(coin)!;
};
export const skOf = (coin: string): CoinSkeleton => {
  if (!SKS.has(coin)) SKS.set(coin, skeletonOfCoin(coinOf(coin), ['1h']));
  return SKS.get(coin)!;
};

export const HEAD = 'e'.repeat(40);
/** A git seam at `head`: HEAD an ancestor of origin/main (unless `notLanded`), a clean tree. */
export const gitAt = (head: string, notLanded = false): Exec => (_cmd, args) => {
  if (args.includes('rev-parse')) return `${head}\n`;
  if (args.includes('merge-base')) { if (notLanded) throw new Error('not an ancestor'); return ''; }
  if (args.includes('status')) return '';
  throw new Error(`unexpected git ${args.join(' ')}`);
};

const EVERY_1H = BRACKET_MENU.flatMap((b) => ['long', 'short'].map((s) => `1h|${s}|${b.id}`));
/** The cells the fixture T4 read: two long brackets (the frame picks one) and one short. */
export const READ = ['1h|long|S2@4h', '1h|long|S5@8h', '1h|short|S2@24h'];
const SPOT = { from: new Date(RHO_WINDOW.fromMs).toISOString(), to: new Date(RHO_WINDOW.endMs).toISOString(), source: 'Binance spot 1m, COIN+USDT', fundingR: 0 };
const shaF = (f: string): string => sha256Hex(readFileSync(f));

export interface World { root: string; cache: string; run: string; frame: string; R: Registered; E: EvolveRegistered; lines: string[]; dirs: string[] }

/** The world, with T6's registry bench already run on it: `frame` is its bench-BINANCE.json. */
export async function world(read: readonly string[] = READ): Promise<World> {
  const root = mkdtempSync(join(tmpdir(), 'evolve-fx-')), cache = join(root, 'cache'), run = join(root, 'run');
  mkdirSync(cache, { recursive: true });
  writeFileSync(panelFileOf(cache, 'BINANCE'), `${COINS.join('\n')}\n`);
  writeFileSync(pairsFileOf(cache, 'BINANCE'), COINS.map((c) => `${c}|1h|4\n`).join(''));
  const rho = join(cache, 'rho.json');
  writeFileSync(rho, JSON.stringify({ window: SPOT, K: 4, rho: {} }));
  const R: Registered = {
    path: 'audits/fixture.md', m: FX.m, seed: FX.seed, B: FX.B, minNEff: FX.minNEff, minDays: FX.minDays, rhoK: 4,
    windows: { corpusFromMs: CORPUS_FROM_MS, tDiagEndMs: FX_END, rhoFromMs: RHO_WINDOW.fromMs, rhoEndMs: RHO_WINDOW.endMs },
    slippagePct: { BINANCE: FX.slip }, skeletonSha: skeletonSha(skeletonLines(COINS.map(skOf))), deltaR: 0.1,
    underpowered: EVERY_1H.filter((k) => !read.includes(k)).sort(), rhoSha256: shaF(rho),
    inputs: { BINANCE: { panel: shaF(panelFileOf(cache, 'BINANCE')), pairs: shaF(pairsFileOf(cache, 'BINANCE')) } },
  };
  const regSha = registrationShaOf(R);
  writeFileSync(join(cache, 't4-BINANCE.json'), JSON.stringify({ venue: 'BINANCE', stamp: { registrationSha: regSha }, rows: [...read.map((cell) => ({ cell, status: 'FAIL' })), ...EVERY_1H.filter((k) => !read.includes(k)).sort().map((cell) => ({ cell, status: 'UNDERPOWERED' }))] }));
  const CR: CeilingRegistered = { ...CEILING_REGISTERED, t4RegistrationSha: regSha, t4Reads: { BINANCE: { file: 't4-BINANCE.json', sha256: shaF(join(cache, 't4-BINANCE.json')) } } };
  const b = beginPass({ pass: 'skeleton', venue: 'BINANCE', run, jobs: 1, repo: '/repo', exec: gitAt(HEAD), argv: [], panelFile: panelFileOf(cache, 'BINANCE'), pairsFile: pairsFileOf(cache, 'BINANCE'), R, dir: skeletonDir(run) });
  if (b.refuse !== null) throw new Error(`fixture: ${b.refuse}`);
  for (const c of COINS) writeFileSync(join(skeletonDir(run), `${c}.json`), JSON.stringify(skOf(c)));
  const lines: string[] = [];
  const deps: BenchDeps = {
    exec: gitAt(HEAD), log: (l) => lines.push(l), repo: '/repo', cacheRoot: cache, R, CR,
    runShards: async (mode, args, n) => { for (let i = 0; i < n; i++) runBenchShard(mode, [...args, '--shard', String(i), '--of', String(n)], deps); },
    loadCoin: (_venue, coin) => coinOf(coin),
  };
  const code = await benchPass({ venue: 'BINANCE', run, jobs: 1, argv: ['--jobs', '1', '--run', run, '--venue', 'BINANCE'] }, deps);
  if (code !== 0) throw new Error(`fixture: the registry bench exited ${code}: ${lines.join(' | ')}`);
  const frame = benchOutOf(run, 'BINANCE');
  const E: EvolveRegistered = { ...EVOLVE_REGISTERED, windowEndMs: FX_END, degradeDays: 60, frameRead: { file: 'bench-BINANCE.json', sha256: shaF(frame) } };
  return { root, cache, run, frame, R, E, lines, dirs: [root] };
}

/** evolve-pass.ts's deps on the world. */
export const passDeps = (w: World, o: Partial<PassDeps> = {}): PassDeps & { lines: string[] } => {
  const lines: string[] = [];
  return {
    exec: gitAt(HEAD), repo: '/repo', R: w.R, E: w.E, cacheRoot: w.cache, nowMs: Date.UTC(2026, 11, 15), loadCoin: (_v, coin) => coinOf(coin),
    log: (l) => lines.push(l), lines, ...o,
  };
};

export const cleanup = (w: World | undefined): void => { for (const d of w?.dirs ?? []) rmSync(d, { recursive: true, force: true }); };
