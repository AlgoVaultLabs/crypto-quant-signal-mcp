// AOE-LEAN-BENCH-W1 CH1 — the lean bench (registry-bench.ts `batchMb`, registry-lean.ts `leanEval`).
//
// The contract: every file the lean pass leaves under <run>/registry-bench/ is byte-identical (sha256 per file, same
// file list) to the default pass's (35f6922b) at the same shard count, at every batch size; the lean pass's own state
// is gone once it finishes; a killed pass resumes to the same bytes; a resume under another partition is refused.
// Mutation proofs (each turns this file red): a dropped batch, a reordered record, a skipped shard file — recorded in
// the vault evidence (audits/AOE-LEAN-BENCH-W1-evidence.md), not here.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Trade } from '../../src/scripts/expectancy/expectancy.js';
import { SIDES, coinCtx, dayPool } from '../../src/scripts/expectancy/bench/bench-read.js';
import { T_DIAG_END_MS } from '../../src/scripts/expectancy/bench/bench-spec.js';
import { bootSeedOf } from '../../src/scripts/expectancy/ceiling/ceiling-pass.js';
import { incumbentOf, type Condition } from '../../src/scripts/expectancy/registry/registry-spec.js';
import { XREC, conditionRecsOfCoin, sortRecs, tradesOfRecs, type RegistryCall } from '../../src/scripts/expectancy/registry/registry-trades.js';
import { scoreOf } from '../../src/scripts/expectancy/registry/registry-score.js';
import { benchPass, type BenchDeps } from '../../src/scripts/expectancy/registry/registry-bench.js';
import { REC_BYTES, armOrder, iterateOnly, leanEval, readRecs } from '../../src/scripts/expectancy/registry/registry-lean.js';
import { COINS, FX_OPTS, READ, benchArgv, coinOf, leanFixture, mkTmp, skOf, treeShas, type LeanFx } from '../fixtures/registry-bench-lean/bench-fixture.js';

const ROOT = join(__dirname, '..', '..');
const TMP = mkTmp('registry-bench-lean-');
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const OPTS = { minNEff: FX_OPTS.minNEff, minDays: FX_OPTS.minDays, B: FX_OPTS.B, seed: bootSeedOf(FX_OPTS.seed) };
const condOf = (cell: string): Condition => { const [tf, side, bid] = cell.split('|'); return incumbentOf('BINANCE', tf, side as Trade['side'], bid); };
/** The lean pass's projected sim bytes of one cell's condition (registry-bench.ts `boundOf`), from the fixture's skeleton. */
const boundOf = (cell: string): number => {
  const c = condOf(cell), si = SIDES.indexOf(c.scope.servedSide);
  let n = 0;
  for (const coin of COINS) for (const [, s, conf] of skOf(coin).tfs[c.scope.tf].calls) if (s === si && conf >= c.dials.floor) n++;
  return n * (1 + FX_OPTS.m) * REC_BYTES;
};
const AT_4H = READ.filter((k) => k.endsWith('@4h'));
/** A budget that holds about two of the 4 h hold's conditions: the hold splits into more than one batch and fewer than five. */
const MEDIUM_MB = (2 * Math.max(...AT_4H.map(boundOf))) / 1e6;
const BATCHES_MB = [0, MEDIUM_MB, 1e6];

const run = (fx: LeanFx, batchMb?: number, deps: BenchDeps = fx.deps): Promise<number> =>
  benchPass({ venue: 'BINANCE', run: fx.run, jobs: fx.jobs, argv: benchArgv(fx), batchMb }, deps);
const benchTree = (fx: LeanFx): Record<string, string> => treeShas(join(fx.run, 'registry-bench'));
const leanRuns = (fx: LeanFx, hold: number): number => fx.shardRuns.filter((r) => r.mode === 'bench-lean-sim-shard' && r.hold === hold).length;
/** Deps whose `nth` shard run is killed: before it runs (`after` false) or once it has run (`after` true). */
const killedAt = (fx: LeanFx, nth: number, after = false): BenchDeps => {
  let calls = 0;
  return {
    ...fx.deps,
    runShards: async (mode, args, n) => {
      calls++;
      if (calls === nth && !after) throw new Error('killed');
      await fx.deps.runShards(mode, args, n);
      if (calls === nth && after) throw new Error('killed');
    },
  };
};

const REF = new Map<number, { fx: LeanFx; tree: Record<string, string> }>();
beforeAll(async () => {
  for (const jobs of [2, 3]) {
    const fx = leanFixture(jobs, TMP);
    expect(await run(fx)).toBe(0);
    REF.set(jobs, { fx, tree: benchTree(fx) });
  }
}, 600_000);

describe('AC: the lean pass is byte-identical to the default pass (sha256 per output file)', () => {
  for (const jobs of [2, 3]) {
    for (const batchMb of BATCHES_MB) {
      it(`${jobs} shards, --batch-mb ${batchMb === MEDIUM_MB ? 'medium' : batchMb}: the same files, the same bytes, the same verdict line; no lean state left`, async () => {
        const ref = REF.get(jobs)!;
        const fx = leanFixture(jobs, TMP);
        expect(await run(fx, batchMb)).toBe(0);
        const tree = benchTree(fx);
        expect(Object.keys(tree).length).toBeGreaterThan(READ.length);
        expect(Object.keys(tree)).toEqual(Object.keys(ref.tree));
        for (const f of Object.keys(ref.tree)) expect([f, tree[f]]).toEqual([f, ref.tree[f]]);
        expect(fx.lines[fx.lines.length - 1]).toBe(ref.fx.lines[ref.fx.lines.length - 1]);
        expect(readdirSync(fx.run).sort()).toEqual(readdirSync(ref.fx.run).sort());
        expect(existsSync(join(fx.run, 'registry-lean'))).toBe(false);
        // The batching is real: --batch-mb 0 runs each condition of the 4 h hold alone, the medium budget splits the
        // hold, a large one runs it whole.
        const n4 = leanRuns(fx, 4);
        if (batchMb === 0) expect(n4).toBe(AT_4H.length);
        else if (batchMb === MEDIUM_MB) { expect(n4).toBeGreaterThan(1); expect(n4).toBeLessThan(AT_4H.length); }
        else expect(n4).toBe(1);
      }, 300_000);
    }
  }

  it('the default pass is untouched: no --batch-mb spawns only the default shard modes', () => {
    expect(new Set(REF.get(2)!.fx.shardRuns.map((r) => r.mode))).toEqual(new Set(['bench-sim-shard', 'bench-eval-shard']));
  });
});

describe('a killed lean pass resumes to the same bytes; another partition is refused', () => {
  it('killed before a batch\'s eval, then after it, then resumed with a leftover record file: byte-identical', async () => {
    const fx = leanFixture(2, TMP);
    // Hold 4 h at the medium budget: sim b0, eval b0, sim b1, eval b1 … — killed at eval b1 before it runs.
    expect(await run(fx, MEDIUM_MB, killedAt(fx, 4))).toBe(3);
    expect(fx.lines[fx.lines.length - 1]).toMatch(/^CONDITION_REGISTRY_VERDICT=INDETERMINATE — BINANCE: bench-lean-eval-shard: killed/);
    expect(existsSync(join(fx.run, 'registry-lean', '4', 'partition.json'))).toBe(true);
    // Resumed: batch 1's sim is not rerun; killed once its eval has run, before its completion mark.
    expect(await run(fx, MEDIUM_MB, killedAt(fx, 1, true))).toBe(3);
    // A record file of a finished batch left behind (a kill between its mark and its sweep) goes with a later sweep.
    const sim = join(fx.run, 'registry-bench', '4', 'sim');
    writeFileSync(join(sim, `${condOf(AT_4H[0]).id}.0.bin`), Buffer.alloc(REC_BYTES));
    expect(await run(fx, MEDIUM_MB)).toBe(0);
    const ref = REF.get(2)!;
    expect(benchTree(fx)).toEqual(ref.tree);
    expect(existsSync(join(fx.run, 'registry-lean'))).toBe(false);
  }, 300_000);

  it('a resume under another --batch-mb is refused (INDETERMINATE, exit 3) and leaves the lean state; the same one resumes', async () => {
    const fx = leanFixture(2, TMP);
    expect(await run(fx, MEDIUM_MB, killedAt(fx, 3))).toBe(3);
    const pf = join(fx.run, 'registry-lean', '4', 'partition.json');
    expect(existsSync(pf)).toBe(true);
    expect(await run(fx, 0)).toBe(3);
    expect(fx.lines[fx.lines.length - 1]).toMatch(/^CONDITION_REGISTRY_VERDICT=INDETERMINATE — BINANCE: .*partition\.json: hold 4 was batched under another --batch-mb/);
    expect(existsSync(pf)).toBe(true);
    expect(await run(fx, MEDIUM_MB)).toBe(0);
    expect(benchTree(fx)).toEqual(REF.get(2)!.tree);
  }, 300_000);

  it('--batch-mb must be a number ≥ 0: refused before anything is written', async () => {
    for (const bad of [NaN, -1, Infinity]) {
      const fx = leanFixture(2, TMP);
      expect(await run(fx, bad)).toBe(3);
      expect(fx.lines[fx.lines.length - 1]).toMatch(/^CONDITION_REGISTRY_VERDICT=INDETERMINATE — BINANCE: --batch-mb .*: the lean pass's batch budget is a number of MB ≥ 0$/);
      expect(existsSync(join(fx.run, 'registry-bench'))).toBe(false);
    }
  });
});

// ── the lean eval, condition by condition, against the default eval's composition ─────────────────────────────────
/** One condition's sim records, written per shard as the sim pass writes them (coin index % of === shard). */
function simFiles(cond: Condition, of: number, dir: string): string[] {
  mkdirSync(dir, { recursive: true });
  const per: number[][] = Array.from({ length: of }, () => []);
  COINS.forEach((coin, ci) => {
    const sk = skOf(coin), c = coinCtx(coinOf(coin), sk, cond.bracket.sigma);
    const calls: RegistryCall[] = sk.tfs[cond.scope.tf].calls.map(([m, s, conf]) => ({ key: `${coin}|${m}`, m, side: SIDES[s], confidence: conf, regime: null }));
    const r = conditionRecsOfCoin(cond, calls, { c, coinIdx: ci, endMs: T_DIAG_END_MS, pool: (t, m) => dayPool(c, t, m, new Set(sk.tfs[t].refused)) }, { m: FX_OPTS.m, seed: FX_OPTS.seed });
    for (const x of r.recs) per[ci % of].push(x);
  });
  const files: string[] = [];
  per.forEach((recs, i) => {
    if (recs.length === 0) return;
    const f = join(dir, `${cond.id}.${i}.bin`);
    writeFileSync(f, Buffer.from(Float64Array.from(recs).buffer));
    files.push(f);
  });
  return files;
}
/** registry-bench.ts `evalShard`'s row (35f6922b): the parts concatenated in shard order, `sortRecs`, both arms. */
function defaultRow(files: readonly string[], cond: Condition): string {
  const all = readRecs(files);
  const { recs } = sortRecs(all, []);
  const cell = tradesOfRecs(recs, 0, cond, COINS, FX_OPTS.slip), random = tradesOfRecs(recs, 1, cond, COINS, FX_OPTS.slip);
  return JSON.stringify({ records: cell.trades.length, ...scoreOf(cell.trades, cell.exits, random.trades, cond.scope.tf, OPTS) });
}

describe('leanEval equals the default eval, condition by condition', () => {
  for (const cell of READ) {
    it(`${cell}: the same row at chunk sizes 1, 7 and the default; and on a 1d scope (not identifiable)`, () => {
      const cond = condOf(cell), dir = join(TMP, `eval-${cond.id}`);
      const files = simFiles(cond, 3, dir);
      expect(files.length).toBeGreaterThan(1);
      const want = defaultRow(files, cond);
      expect(JSON.parse(want).records).toBeGreaterThan(0);
      for (const chunk of [1, 7, undefined]) {
        const scratch = join(dir, `scratch-${chunk ?? 'default'}`);
        expect(JSON.stringify(leanEval(files, cond, COINS, FX_OPTS.slip, OPTS, scratch, chunk))).toBe(want);
        expect(existsSync(scratch)).toBe(false);
      }
      const day: Condition = { ...cond, scope: { ...cond.scope, tf: '1d' } };
      const want1d = defaultRow(files, day);
      expect(JSON.parse(want1d).status).toBe('INDETERMINATE');
      expect(JSON.stringify(leanEval(files, day, COINS, FX_OPTS.slip, OPTS, join(dir, 'scratch-1d'), 5))).toBe(want1d);
    }, 120_000);
  }

  it('a condition with no records: the same row as the default eval', () => {
    const cond = condOf(READ[0]);
    expect(JSON.stringify(leanEval([], cond, COINS, FX_OPTS.slip, OPTS, join(TMP, 'scratch-empty')))).toBe(defaultRow([], cond));
  });
});

describe('the pieces: readRecs, armOrder, iterateOnly', () => {
  it('armOrder is sortRecs\'s order on each arm, on shuffled input with exact duplicates and NaN marks', () => {
    const cond = condOf('1h|short|X2@4h');
    const recs = readRecs(simFiles(cond, 2, join(TMP, 'order')));
    const n = recs.length / XREC;
    // A seeded shuffle, then every 5th record duplicated exactly (the random arm can draw one minute twice).
    let s = 7;
    const perm = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) { s = (s * 1103515245 + 12345) % 2147483648; const j = s % (i + 1); [perm[i], perm[j]] = [perm[j], perm[i]]; }
    const order = [...perm, ...perm.filter((i) => i % 5 === 0)];
    const shuffled = new Float64Array(order.length * XREC);
    order.forEach((i, j) => shuffled.set(recs.subarray(i * XREC, i * XREC + XREC), j * XREC));
    expect([...shuffled].some((x) => Number.isNaN(x))).toBe(true);
    const sorted = sortRecs(shuffled, []).recs;
    for (const arm of [0, 1]) {
      const want: number[] = [];
      for (let i = 0; i < sorted.length; i += XREC) if (sorted[i] === arm) want.push(...sorted.subarray(i, i + XREC));
      const got: number[] = [];
      for (const i of armOrder(shuffled, arm)) got.push(...shuffled.subarray(i * XREC, i * XREC + XREC));
      expect(got.length).toBeGreaterThan(0);
      expect(got).toEqual(want);
    }
  });

  it('readRecs refuses a file that does not hold whole records', () => {
    const f = join(TMP, 'partial.bin');
    writeFileSync(f, Buffer.alloc(REC_BYTES + 8));
    expect(() => readRecs([f])).toThrow(/not whole records/);
  });

  it('the random arm can only be iterated — each pass afresh; any other read throws', () => {
    const items = [{ coin: 'AAA' }, { coin: 'BBB' }] as unknown as Trade[];
    let passes = 0;
    const arm = iterateOnly(() => { passes++; return items[Symbol.iterator](); });
    expect([...arm]).toEqual(items);
    expect([...arm]).toEqual(items);
    expect(passes).toBe(2);
    expect(() => arm.length).toThrow(/iteration only/);
    expect(() => arm[0]).toThrow(/iteration only/);
    expect(() => arm.map((t) => t)).toThrow(/iteration only/);
    expect(() => 0 in arm).toThrow(/iteration only/);
    expect(() => Object.keys(arm)).toThrow(/iteration only/);
    expect(() => { (arm as Trade[])[0] = items[0]; }).toThrow(/iteration only/);
  });

  it('leanEval refuses a chunk size that is not a positive integer', () => {
    const cond = condOf(READ[0]);
    for (const bad of [0, -1, 1.5]) expect(() => leanEval([], cond, COINS, FX_OPTS.slip, OPTS, join(TMP, 'scratch-bad'), bad)).toThrow(/chunkRecs/);
  });
});

describe('registry-run.ts bench --batch-mb', () => {
  it('a --batch-mb that is not a number reaches the bench as one INDETERMINATE line, exit 3', { timeout: 120_000 }, () => {
    const tsx = join(ROOT, 'node_modules', '.bin', 'tsx');
    const out = spawnSync(tsx, [join(ROOT, 'src', 'scripts', 'expectancy', 'registry', 'registry-run.ts'), 'bench', '--run', join(TMP, 'cli-run'), '--batch-mb', 'lots'], { cwd: ROOT, encoding: 'utf8' });
    expect(out.stdout).toMatch(/^CONDITION_REGISTRY_VERDICT=INDETERMINATE — BINANCE: --batch-mb NaN: the lean pass's batch budget is a number of MB ≥ 0$/m);
    expect(out.status).toBe(3);
    expect(existsSync(join(TMP, 'cli-run'))).toBe(false);
  });
});
