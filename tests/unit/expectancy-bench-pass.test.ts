// AOE-EXPECTANCY-BENCH-W1 (review-1 F1–F3, review-2 F1) and -R2 (the provenance contract) — what a pass may consume,
// what it may reuse, and the read's refusals (synthetic panel, no archive).
//   W1: pass manifests; per-cell coverage; the skeleton sha recomputed from the per-coin files; a clean tracked tree for
//   the read; the ρ̂ file is the spot window's and the registered one; every consumed input through `beginPass`.
//   R2: (1) one source for settings · (2) one stamp {pass, venue, head, registrationSha, inputs} · (3) a clean tree for
//   every pass · (4) the read shard's skip, tested · (5) the class test over every (pass × consumed artifact × field).
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  beginPass, beginShard, BINDING, canonicalJson, cellsFileOf, INPUT_FILE, MANIFEST, notReadOf, openPass, OPERATIONAL_ARGS, PASS_DIR, PASS_INPUTS,
  readPass, readPreflight, readShardCoins, registrationShaOf, rhoArgRefusal, settingsOf, SETTING_ARGS, sha256Hex, SHARD_ARGS, skeletonFilesSha,
  LEAN_CHUNK, leanEvalRefusal, skeletonShaRefusal, STAMP_FIELDS, stampOf, withLeanArms, type Begun, type Exec, type InputName, type PassCtx, type PassManifest, type PassName, type ReadDeps,
  type ShardCtx, type Stamp,
} from '../../src/scripts/expectancy/bench/bench-pass.js';
import { cellSkeletonOf, cellsPowerOf, mOf, powerOf } from '../../src/scripts/expectancy/bench/bench-power.js';
import { bracketsOfHold, REC, skeletonDir, skeletonLines, skeletonSha, sortRecords, sortRecordsInPlace, SIDES, tradesOf, type CoinSkeleton } from '../../src/scripts/expectancy/bench/bench-read.js';
import { BINANCE_REBIND, CORPUS_FROM_MS, REGISTERED, RHO_WINDOW, T_DIAG_END_MS, type Registered } from '../../src/scripts/expectancy/bench/bench-spec.js';
import { LEAN_EVAL, leanEvalOf, SWEEP_RECORDS, sweepRecordsOf } from '../../src/scripts/expectancy/bench/bench-run.js';
import { BRACKET_MENU, bracketById } from '../../src/scripts/expectancy/brackets.js';
import { HOLDS_H } from '../../src/scripts/regime-diag/diag-spec.js';

const MIN = 60_000;
const PASSES = Object.keys(PASS_INPUTS) as PassName[];
const dirs: string[] = [];
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });
const sha = (f: string): string => sha256Hex(readFileSync(f));

/** A git stand-in: HEAD, ancestry of origin/main, and the tracked tree's status. Every call is recorded. */
const gitAt = (head: string, o: { ancestor?: boolean; dirty?: boolean; noHead?: boolean; calls?: string[][] } = {}): Exec => (_cmd, args) => {
  o.calls?.push([...args]);
  if (args.includes('rev-parse')) { if (o.noHead) throw new Error('exit 128'); return `${head}\n`; }
  if (args.includes('merge-base')) { if (o.ancestor === false) throw new Error('exit 1'); return ''; }
  if (args.includes('status')) return o.dirty ? ' M src/scripts/expectancy/bench/bench-spec.ts\n' : '';
  throw new Error(`unexpected git ${args.join(' ')}`);
};

// ── the fixture: a run dir built the way the passes build it ──────────────────────────────────────────────────────────
const COINS = ['AAA', 'BBB', 'CCC'];
const T0 = Date.UTC(2021, 0, 1);
const CELL = '1h|long|S2@4h', CELL_FILE = '1h_long_S2_4h';
const EVERY_1H = BRACKET_MENU.flatMap((b) => SIDES.map((s) => `1h|${s}|${b.id}`));
const SPOT = { from: new Date(RHO_WINDOW.fromMs).toISOString(), to: new Date(RHO_WINDOW.endMs).toISOString(), source: 'Binance spot 1m, COIN+USDT', fundingR: 0 };
/** Per coin up to 4 long calls at 1h, a week apart. */
const callsOf = (ci: number): Array<[number, 0 | 1, number]> => Array.from({ length: 4 }, (_, j) => [j * 1440 * 7 + ci * 60, 0, 70]);

interface Fx { run: string; venue: string; head: string; jobs: number; panel: string; pairs: string; rho: string; R: Registered; sks: CoinSkeleton[]; ctx: (pass: PassName, extra?: Partial<PassCtx>) => PassCtx }
const must = (b: Begun): Begun => { if (b.refuse !== null) throw new Error(`fixture: ${b.refuse}`); return b; };
/**
 * A run dir on one venue: the R0 panel and pairs, the registered ρ̂ (made before the registration: bound by its sha,
 * never stamped), the skeleton pass (its dir opened by beginPass, then its per-coin files), and on a check venue the
 * cells pass (its output carries the stamp beginPass returned). Every 1h cell but CELL is not read.
 */
function fixture(o: { venue?: string; head?: string; jobs?: number; calls?: number; skeletons?: number; m?: number; read?: readonly string[] } = {}): Fx {
  const venue = o.venue ?? 'BINANCE', head = o.head ?? 'h1', jobs = o.jobs ?? 3;
  const run = tmp('bench-fx-');
  const panel = join(run, 'panel.txt'), pairs = join(run, 'pairs.txt'), rho = join(run, 'rho.json');
  writeFileSync(panel, `${COINS.join('\n')}\n`);
  writeFileSync(pairs, COINS.map((c) => `${c}|1h|4\n`).join(''));
  writeFileSync(rho, JSON.stringify({ window: SPOT, K: 4, rho: {} }));
  const sks: CoinSkeleton[] = COINS.map((coin, ci) => ({ venue, coin, t0Ms: T0, tfs: { '1h': { decisions: 100, refused: [], calls: callsOf(ci).slice(0, o.calls ?? 4) } } }));
  const R: Registered = {
    path: 'audits/x.md', m: o.m ?? 2, seed: 'T', B: 50, minNEff: 1, minDays: 20, rhoK: 4,
    windows: { corpusFromMs: CORPUS_FROM_MS, tDiagEndMs: T_DIAG_END_MS, rhoFromMs: RHO_WINDOW.fromMs, rhoEndMs: RHO_WINDOW.endMs },
    slippagePct: { BINANCE: 0.05, BYBIT: 0.05 }, skeletonSha: venue === 'BINANCE' ? skeletonSha(skeletonLines(sks)) : 'r'.repeat(64), deltaR: 0.1,
    underpowered: EVERY_1H.filter((k) => !(o.read ?? [CELL]).includes(k)), rhoSha256: sha(rho), inputs: { [venue]: { panel: sha(panel), pairs: sha(pairs) } },
  };
  const ctx = (pass: PassName, extra: Partial<PassCtx> = {}): PassCtx => ({
    pass, venue, run, jobs, repo: '/repo', exec: gitAt(head), argv: [], panelFile: panel, pairsFile: pairs, rhoFile: rho, R,
    dir: pass === 'skeleton' ? skeletonDir(run) : join(run, `${pass}-pass`), ...extra,
  });
  must(beginPass(ctx('skeleton')));
  const made = sks.slice(0, o.skeletons ?? sks.length);
  for (const sk of made) writeFileSync(join(skeletonDir(run), `${sk.coin}.json`), JSON.stringify(sk));
  if (venue !== 'BINANCE' && made.length === sks.length && (o.calls ?? 4) > 0) {
    const b = must(beginPass(ctx('cells')));
    writeFileSync(cellsFileOf(run), JSON.stringify({ stamp: b.stamp, cells: EVERY_1H.map((k) => ({ cell: k, underpowered: k !== CELL })) }));
  }
  return { run, venue, head, jobs, panel, pairs, rho, R, sks, ctx };
}
/** A read pass completed at `jobs`: its dir opened by beginPass, then per hold its shard outputs — CELL's call records
 *  (each coin's first call dropped, three simulated, each with one random entry) and the drops. */
function readDone(fx: Fx, jobs = fx.jobs): void {
  must(beginPass(fx.ctx('read', { jobs, dir: join(fx.run, 'read') })));
  for (const hold of HOLDS_H) writeHold(fx, hold, jobs);
}
/** One hold's read shard outputs, as the shards write them: CELL's call records at hold 4, and every shard's drops. */
function writeHold(fx: Fx, hold: number, jobs = fx.jobs): void {
  const dir = join(fx.run, 'read', String(hold));
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < jobs; i++) {
    const mine = COINS.map((_, ci) => ci).filter((ci) => ci % jobs === i);
    writeFileSync(join(dir, `drops.${i}.json`), JSON.stringify(hold === 4 && mine.length > 0 ? { [CELL]: { no_entry_price: mine.length } } : {}));
    if (hold !== 4 || mine.length === 0) continue;
    const recs: number[] = [];
    for (const ci of mine) for (const [m] of callsOf(ci).slice(1)) for (const arm of [0, 1]) recs.push(arm, 0, 1, Number.NaN, 0, T0 + (m + arm) * MIN, ci);
    writeFileSync(join(dir, `${CELL_FILE}.${i}.bin`), Buffer.from(Float64Array.from(recs).buffer));
  }
}
const go = async (fx: Fx, o: { jobs?: number; exec?: Exec; argv?: string[]; sweepRecords?: boolean; leanEval?: boolean; leanChunkRecs?: number; runShards?: ReadDeps['runShards'] } = {}): Promise<{ code: number; last: string }> => {
  const lines: string[] = [];
  const code = await readPass({ R: fx.R, repo: '/repo', run: fx.run, jobs: o.jobs ?? fx.jobs, venue: fx.venue, panelFile: fx.panel, argv: o.argv ?? [], shardArgs: [], out: join(fx.run, 'out.json'), ...(o.sweepRecords === undefined ? {} : { sweepRecords: o.sweepRecords }), ...(o.leanEval === undefined ? {} : { leanEval: o.leanEval }), ...(o.leanChunkRecs === undefined ? {} : { leanChunkRecs: o.leanChunkRecs }) },
    { exec: o.exec ?? gitAt(fx.head), runShards: o.runShards ?? (async () => { throw new Error('no shard may run here'); }), log: (l) => lines.push(l) });
  return { code, last: lines[lines.length - 1] ?? '' };
};
const editJson = (f: string, edit: (j: Record<string, any>) => void): void => { const j = JSON.parse(readFileSync(f, 'utf8')); edit(j); writeFileSync(f, JSON.stringify(j)); };

// ══ W1, corrected to the R2 contract where it renames a field ══════════════════════════════════════════════════════
describe('F1 the pass manifest {jobs, stamp} — reuse only on a match, never a wipe', () => {
  const stamp: Stamp = { pass: 'read', venue: 'BINANCE', head: 'a'.repeat(40), registrationSha: 'r'.repeat(64), inputs: { panel: 'p'.repeat(64), skeleton: 's'.repeat(64), cells: 'c'.repeat(64) } };
  const want: PassManifest = { jobs: 3, stamp };
  it('an absent or empty pass dir gets the manifest and runs fresh', () => {
    const d = join(tmp('pass-'), 'read');
    expect(openPass(d, want).refuse).toBeNull();
    expect(JSON.parse(readFileSync(join(d, MANIFEST), 'utf8'))).toEqual(want);
  });
  it('the same manifest reuses the dir', () => {
    const d = join(tmp('pass-'), 'read');
    openPass(d, want);
    writeFileSync(join(d, 'x'), '1');
    expect(openPass(d, JSON.parse(JSON.stringify(want))).refuse).toBeNull();
  });
  it('a different jobs or stamp field (pass, venue, HEAD, registration, an input) refuses naming it, and leaves every file in place', () => {
    const others: Array<[string, PassManifest]> = [
      ['jobs', { ...want, jobs: 2 }],
      ...STAMP_FIELDS.filter((f) => f !== 'inputs').map((f): [string, PassManifest] => [f, { ...want, stamp: { ...stamp, [f]: `${stamp[f]}~` } }]),
      ...Object.keys(stamp.inputs).map((k): [string, PassManifest] => [`inputs.${k}`, { ...want, stamp: { ...stamp, inputs: { ...stamp.inputs, [k]: 'z' } } }]),
    ];
    for (const [k, other] of others) {
      const d = join(tmp('pass-'), 'read');
      openPass(d, want);
      writeFileSync(join(d, 'drops.0.json'), '{}');
      expect(openPass(d, other).refuse).toMatch(new RegExp(`manifest differs on ${k.replace('.', '\\.')}\\b`));
      expect(existsSync(join(d, 'drops.0.json'))).toBe(true);
      expect(JSON.parse(readFileSync(join(d, MANIFEST), 'utf8'))).toEqual(want);
    }
  });
  it('a non-empty pass dir with no manifest refuses, and is not wiped', () => {
    const d = join(tmp('pass-'), 'cells');
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, '0.json'), '[]');
    expect(openPass(d, want).refuse).toMatch(/no pass manifest/);
    expect(existsSync(join(d, '0.json'))).toBe(true);
    expect(existsSync(join(d, MANIFEST))).toBe(false);
  });
});

describe('F1 + F2 the read on a synthetic panel — READ only on a complete, current, matching pass', () => {
  it('a complete pass at jobs=3, read at jobs=3 under the same HEAD → READ, its result stamped', async () => {
    const fx = fixture(); readDone(fx);
    const r = await go(fx);
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=READ/);
    expect(r.code).toBe(0);
    const out = JSON.parse(readFileSync(join(fx.run, 'out.json'), 'utf8'));
    expect(out.skeletonSha).toBe(fx.R.skeletonSha);
    expect(out.rows.find((x: { cell: string }) => x.cell === CELL).n).toBe(9);
    expect(out.stamp).toEqual(JSON.parse(readFileSync(join(fx.run, 'read', MANIFEST), 'utf8')).stamp);
  });
  it('a pass completed at jobs=3, read at jobs=2 → INDETERMINATE (manifest jobs), nothing wiped', async () => {
    const fx = fixture(); readDone(fx);
    const r = await go(fx, { jobs: 2 });
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — .*manifest differs on jobs/);
    expect(r.code).toBe(3);
    expect(existsSync(join(fx.run, 'read', '4', 'drops.2.json'))).toBe(true);
  });
  it('the checkout HEAD differs from the HEAD the run was made at → INDETERMINATE, naming head', async () => {
    const fx = fixture(); readDone(fx);
    const r = await go(fx, { exec: gitAt('h2') });
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — skeleton .*stamp differs on head "h1" ≠ "h2"/);
  });
  it('shard outputs with no manifest → INDETERMINATE, not wiped', async () => {
    const fx = fixture(); readDone(fx);
    rmSync(join(fx.run, 'read', MANIFEST));
    const r = await go(fx);
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — .*no pass manifest/);
    expect(existsSync(join(fx.run, 'read', '4', `${CELL_FILE}.0.bin`))).toBe(true);
  });
  it('a read cell whose call records + drops miss a skeleton call → INDETERMINATE (coverage)', async () => {
    const fx = fixture(); readDone(fx);
    const f = join(fx.run, 'read', '4', `${CELL_FILE}.1.bin`);
    const b = readFileSync(f);
    writeFileSync(f, b.subarray(0, b.length - 2 * 7 * 8));
    const r = await go(fx);
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — coverage: 1h\|long\|S2@4h/);
  });
  it('the skeleton sha is recomputed from the per-coin files, never read from skeleton.json', async () => {
    const fx = fixture(); readDone(fx);
    writeFileSync(join(fx.run, 'skeleton.json'), JSON.stringify({ sha256: fx.R.skeletonSha }));
    const sk = { ...fx.sks[0], tfs: { '1h': { ...fx.sks[0].tfs['1h'], calls: [...fx.sks[0].tfs['1h'].calls, [50_000, 1, 70]] } } };
    writeFileSync(join(skeletonDir(fx.run), 'AAA.json'), JSON.stringify(sk));
    const r = await go(fx);
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — skeleton sha256 /);
  });
  it('F2: a tracked change in the checkout → INDETERMINATE, before any pass dir is opened', async () => {
    const fx = fixture(); readDone(fx);
    const r = await go(fx, { exec: gitAt('h1', { dirty: true }) });
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — the working tree has tracked changes/);
    expect(readPreflight('/repo', gitAt('h1', { dirty: true })).refuse).toMatch(/tracked changes/);
    expect(readPreflight('/repo', gitAt('h1')).refuse).toBeNull();
  });
  it('HEAD not an ancestor of origin/main → INDETERMINATE', async () => {
    const fx = fixture(); readDone(fx);
    const r = await go(fx, { exec: gitAt('h1', { ancestor: false }) });
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — HEAD h1 is not an ancestor of origin\/main/);
  });

  // review-2 F1: a check venue reads only the cells its OWN cells pass cleared — now through that pass's stamp.
  it('check venue: its own cells pass (stamp equal; every read cell listed) → READ', async () => {
    const fx = fixture({ venue: 'BYBIT' }); readDone(fx);
    expect((await go(fx)).last).toMatch(/^EXPECTANCY_BENCH_VERDICT=READ — BYBIT/);
  });
  it('check venue: a cells input stamped for another venue → INDETERMINATE', async () => {
    const fx = fixture({ venue: 'BYBIT' }); readDone(fx);
    editJson(cellsFileOf(fx.run), (j) => { j.stamp.venue = 'BINANCE'; });
    expect((await go(fx)).last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — cells .*venue "BINANCE" ≠ "BYBIT"/);
  });
  it('check venue: a cells input stamped on another skeleton → INDETERMINATE', async () => {
    const fx = fixture({ venue: 'BYBIT' }); readDone(fx);
    editJson(cellsFileOf(fx.run), (j) => { j.stamp.inputs.skeleton = 'd'.repeat(64); });
    expect((await go(fx)).last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — cells .*inputs\.skeleton/);
  });
  it('check venue: a cells input from another HEAD, or with no stamp (the Binance cells.json) → INDETERMINATE', async () => {
    const fx = fixture({ venue: 'BYBIT' }); readDone(fx);
    const j = JSON.parse(readFileSync(cellsFileOf(fx.run), 'utf8'));
    writeFileSync(cellsFileOf(fx.run), JSON.stringify({ ...j, stamp: { ...j.stamp, head: 'h0' } }));
    expect((await go(fx)).last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — cells .*head/);
    writeFileSync(cellsFileOf(fx.run), JSON.stringify({ cells: j.cells }));
    expect((await go(fx)).last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — cells .*no stamp/);
  });
  it('check venue: a cells input that omits a cell the read would read → INDETERMINATE (never read as powered)', async () => {
    const fx = fixture({ venue: 'BYBIT' }); readDone(fx);
    // One listing dropped; the stamp (its inputs: panel, skeleton, ρ̂) still matches, so the listing check is what refuses.
    editJson(cellsFileOf(fx.run), (j) => { j.cells = j.cells.filter((c: { cell: string }) => c.cell !== '1h|short|S1@0.5h'); });
    expect((await go(fx)).last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — cells .*not listed.*1h\|short\|S1@0\.5h/);
  });
  it('check venue with no cells pass in its run → INDETERMINATE', async () => {
    const fx = fixture({ venue: 'BYBIT' }); readDone(fx);
    rmSync(cellsFileOf(fx.run));
    expect((await go(fx)).last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — cells: a check venue reads its own cells pass/);
  });
});

describe('review-2 F1 the generator — every consumed pass output through one check (PASS_INPUTS, beginPass)', () => {
  it('PASS_INPUTS names every consumed input: the panel everywhere, pairs for the skeleton, the skeleton and ρ̂ for cells, the skeleton and cells for the read', () => {
    expect(PASS_INPUTS).toEqual({ skeleton: ['panel', 'pairs'], rho: ['panel'], cells: ['panel', 'skeleton', 'rho'], read: ['panel', 'skeleton', 'cells'] });
  });
  it('(a) cells on a panel with no skeleton files → INDETERMINATE, and no manifest is written', () => {
    const fx = fixture({ venue: 'BYBIT', skeletons: 0 });
    expect(beginPass(fx.ctx('cells')).refuse).toMatch(/^skeleton: 3 panel coin\(s\) have no per-coin file/);
    expect(existsSync(join(fx.run, 'cells-pass', MANIFEST))).toBe(false);
  });
  it('cells on a skeleton missing a panel coin, or with no call at all → INDETERMINATE', () => {
    expect(beginPass(fixture({ venue: 'BYBIT', skeletons: 2 }).ctx('cells')).refuse).toMatch(/^skeleton: 1 panel coin\(s\) have no per-coin file .*CCC/);
    expect(beginPass(fixture({ venue: 'BYBIT', calls: 0 }).ctx('cells')).refuse).toMatch(/^skeleton: empty — no call/);
  });
  it('a skeleton file of another venue → INDETERMINATE', () => {
    const fx = fixture({ venue: 'BYBIT' });
    const R = { ...fx.R, inputs: { BINANCE: fx.R.inputs.BYBIT } };
    expect(beginPass(fx.ctx('cells', { venue: 'BINANCE', R })).refuse).toMatch(/^skeleton: .*venue BYBIT/);
  });
  it('the panel and pairs files must be the registered ones; a venue with none registered is refused', () => {
    const fx = fixture({ venue: 'BYBIT' });
    writeFileSync(fx.panel, 'AAA\nBBB\nCCC\nDDD\n');
    expect(beginPass(fx.ctx('rho')).refuse).toMatch(/^panel .*sha256 .* ≠ registered/);
    const gx = fixture({ venue: 'BYBIT' });
    expect(beginPass(gx.ctx('rho', { venue: 'OKX', R: { ...gx.R, slippagePct: { ...gx.R.slippagePct, OKX: 0.05 } } })).refuse).toMatch(/^panel: no registered panel for OKX/);
    const hx = fixture({ venue: 'BYBIT' });
    writeFileSync(hx.pairs, 'AAA|4h|1\n');
    expect(beginPass(hx.ctx('skeleton', { dir: join(hx.run, 'skeleton-2') })).refuse).toMatch(/^pairs .*sha256 .* ≠ registered/);
  });
  it('the cells pass routes its ρ̂ through the same check', () => {
    const fx = fixture({ venue: 'BYBIT' });
    expect(beginPass(fx.ctx('cells', { rhoFile: '0.1' })).refuse).toMatch(/^rho: .*the registered ρ̂ file is required/);
  });
  it('valid inputs, then the pass dir: shard outputs without a manifest are refused; a fresh dir gets {jobs, stamp}', () => {
    const fx = fixture({ venue: 'BYBIT' }), dir = join(fx.run, 'rho-old');
    mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, '0.json'), '[]');
    expect(beginPass(fx.ctx('rho', { dir })).refuse).toMatch(/no pass manifest/);
    const fresh = beginPass(fx.ctx('rho', { dir: join(fx.run, 'rho-fresh') }));
    expect(fresh.refuse).toBeNull();
    expect(fresh.coins).toEqual(COINS);
    expect(JSON.parse(readFileSync(join(fx.run, 'rho-fresh', MANIFEST), 'utf8'))).toEqual({
      jobs: 3, stamp: { pass: 'rho', venue: 'BYBIT', head: 'h1', registrationSha: registrationShaOf(fx.R), inputs: { panel: sha(fx.panel) } },
    });
  });
  it('the stamp a cells pass writes is the one a read accepts; a cell its cells pass did not clear is not read', () => {
    const fx = fixture({ venue: 'BYBIT' });
    // S1@0.5h listed without `underpowered: false` is not cleared; every other cell is cleared.
    editJson(cellsFileOf(fx.run), (j) => { j.cells = EVERY_1H.map((cell) => (cell.endsWith('S1@0.5h') ? { cell } : { cell, underpowered: false })); });
    const b = beginPass(fx.ctx('read'));
    expect(b.refuse).toBeNull();
    expect([...b.under!].sort()).toEqual(['1h|long|S1@0.5h', '1h|short|S1@0.5h']);
    const notRead = notReadOf(fx.R, 'BYBIT', cellsFileOf(fx.run));
    expect(notRead('1h|long|S1@0.5h')).toBe(true);
    expect(notRead('1h|long|S2@4h')).toBe(false);
    expect(notRead('4h|long|S2@4h')).toBe(true);
  });
});

describe('F3 the ρ̂ a cells pass takes — the spot window, the spot source, the registered file', () => {
  const iso = (ms: number): string => new Date(ms).toISOString();
  const put = (w: Record<string, unknown>): { f: string; sha: string } => {
    const f = join(tmp('rho-'), 'rho.json');
    writeFileSync(f, JSON.stringify({ window: w, K: 4, rho: {} }));
    return { f, sha: sha256Hex(readFileSync(f)) };
  };
  const spot = { from: iso(RHO_WINDOW.fromMs), to: iso(RHO_WINDOW.endMs), source: 'Binance spot 1m, COIN+USDT', fundingR: 0 };
  it('the set-aside post-T_DIAG_END window is refused', () => {
    const { f } = put({ from: '2026-09-27T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z' });
    expect(rhoArgRefusal(f, null)).toMatch(/window .* is not RHO_WINDOW/);
  });
  it('the right window from a source other than spot is refused', () => {
    const { f } = put({ ...spot, source: 'Binance USDⓈ-M 1m' });
    expect(rhoArgRefusal(f, null)).toMatch(/source .* is not the Binance spot archive/);
  });
  it('once registered, only the registered file (its sha256) is taken; a bare number is refused', () => {
    const { f, sha: s } = put(spot);
    expect(rhoArgRefusal(f, { rhoSha256: 'e'.repeat(64) })).toMatch(/sha256 .* ≠ registered/);
    expect(rhoArgRefusal(f, { rhoSha256: s })).toBeNull();
    expect(rhoArgRefusal(f, null)).toBeNull();
    expect(rhoArgRefusal('0.05', { rhoSha256: s })).toMatch(/registered ρ̂ file is required/);
    expect(rhoArgRefusal('0.05', null)).toBeNull();
  });
  it('REGISTERED pins the R0 panel and pairs files per venue, and the registration names each', () => {
    const md = readFileSync(join(__dirname, '..', '..', REGISTERED!.path), 'utf8');
    expect(Object.keys(REGISTERED!.inputs).sort()).toEqual(['BINANCE', 'BYBIT']);
    for (const v of Object.values(REGISTERED!.inputs)) for (const s of [v.panel, v.pairs]) { expect(s).toMatch(/^[0-9a-f]{64}$/); expect(md).toContain(`\`${s}\``); }
  });
  it('REGISTERED carries the registered ρ̂ output\'s sha256, and the registration names it', () => {
    expect(REGISTERED!.rhoSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(join(__dirname, '..', '..', REGISTERED!.path), 'utf8')).toContain(`\`${REGISTERED!.rhoSha256}\``);
  });
});

// ══ R2 — the provenance contract ═══════════════════════════════════════════════════════════════════════════════════
describe('R2 item 1 — one source for settings: once registered, REGISTERED only; the CLI keeps operational arguments', () => {
  const R = REGISTERED!;
  it('settingsOf takes every setting from REGISTERED: m, seed, B, slippage per venue, δ, the floors, ρ̂\'s K, the windows', () => {
    for (const venue of ['BINANCE', 'BYBIT']) for (const pass of PASSES) {
      const s = settingsOf(pass, venue, [], R);
      expect(s.refuse).toBeNull();
      // ρ̂ is measured on the fit venue's spot archive with its fee row (registration §5): its slippage is the fit venue's.
      expect(s.settings).toEqual({ m: R.m, seed: R.seed, B: R.B, slippagePct: R.slippagePct[pass === 'rho' ? 'BINANCE' : venue], deltaR: R.deltaR, minNEff: R.minNEff, minDays: R.minDays, rhoK: R.rhoK, windows: R.windows });
    }
    // REGISTERED's venues share one slippage; a registration where they differ tells the fit venue's row from the venue's.
    const odd = { ...R, slippagePct: { ...R.slippagePct, BYBIT: 0.07 } };
    expect(settingsOf('rho', 'BYBIT', [], odd).settings!.slippagePct).toBe(R.slippagePct.BINANCE);
    for (const pass of ['skeleton', 'cells', 'read'] as const) expect(settingsOf(pass, 'BYBIT', [], odd).settings!.slippagePct).toBe(0.07);
  });
  it('a study setting given as an argument once registered → INDETERMINATE naming it, for every pass, before anything is opened', () => {
    const named = Object.entries(SETTING_ARGS);
    expect(named.map(([f]) => f)).toEqual(expect.arrayContaining(['--m', '--seed', '--B', '--slippage', '--delta', '--min-neff', '--min-days', '--k', '--rho']));
    for (const pass of PASSES) for (const [flag, setting] of named) {
      const fx = fixture({ venue: 'BYBIT' });
      const ctx = fx.ctx(pass, { argv: ['--jobs', '3', flag, '1'], dir: join(fx.run, `arg-${pass}`) });
      const r = beginPass(ctx).refuse;
      expect(r).toContain(`${flag}: a study setting (${setting})`);
      expect(existsSync(ctx.dir)).toBe(false);
    }
  });
  it('only --jobs, --run, --venue (and --out where a pass writes a result) pass; anything else is refused by name', () => {
    expect([...new Set(Object.values(OPERATIONAL_ARGS).flat())].sort()).toEqual(['--jobs', '--out', '--run', '--venue']);
    for (const pass of PASSES) {
      expect(settingsOf(pass, 'BYBIT', OPERATIONAL_ARGS[pass].flatMap((a) => [a, 'v']), R).refuse).toBeNull();
      expect(settingsOf(pass, 'BYBIT', ['--foo', '1'], R).refuse).toMatch(/^--foo: not an operational argument/);
      expect(settingsOf(pass, 'BYBIT', ['stray'], R).refuse).toMatch(/stray/);
      // a shard also takes what its parent hands it, and only a shard does
      const shard = SHARD_ARGS.flatMap((a) => [a, '0']);
      expect(settingsOf(pass, 'BYBIT', shard, R).refuse).toMatch(/not an operational argument/);
      expect(settingsOf(pass, 'BYBIT', shard, R, true).refuse).toBeNull();
    }
    expect(settingsOf('cells', 'BYBIT', ['--out', 'x'], R).refuse).toMatch(/^--out: not an operational argument of cells/);
  });
  it('the read refuses a study setting given as an argument by name, before its preflight', async () => {
    const fx = fixture(); readDone(fx);
    const r = await go(fx, { argv: ['--jobs', '3', '--seed', 'S'], exec: gitAt('h1', { ancestor: false }) });
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — --seed: a study setting \(REGISTERED\.seed\)/);
    expect(r.code).toBe(3);
  });
  it('no registration, or no registered slippage for the venue → refused (no pass takes a setting from anywhere else)', () => {
    expect(settingsOf('cells', 'BYBIT', [], null).refuse).toMatch(/no registration/);
    expect(settingsOf('cells', 'OKX', [], { ...R, slippagePct: { BINANCE: 0.05 } }).refuse).toMatch(/no registered slippage for OKX/);
  });
  it('one m: a check venue\'s cells power is sized at REGISTERED.m, whatever m its own skeleton would give', () => {
    const s = settingsOf('cells', 'BYBIT', [], R).settings!;
    const cells = ['S2@4h', 'S3@8h'].map((b) => ({ ...cellSkeletonOf('1h', 'long', b, Array.from({ length: 60 }, (_, i) => [18000 + (i % 30), 1, i % 2 ? 'AAA' : 'BBB'] as const), s.slippagePct, 'BYBIT'), drops: {} }));
    const q = (): number => 0;
    expect(mOf(cells, q).m).toBe(1);
    expect(R.m).not.toBe(1);
    const out = cellsPowerOf(cells, q, { ...s, rhoOf: () => 0.05 });
    expect(out.m).toBe(R.m);
    expect(out.mSkeleton).toBe(1);
    cells.forEach((c, i) => {
      const at = (m: number): number => powerOf(c, { m, rho: 0.05, B: s.B, seed: s.seed, slippagePct: s.slippagePct, minDays: s.minDays, deltaR: s.deltaR }).multiple;
      expect(out.rows[i].multiple).toBe(at(R.m));
      expect(out.rows[i].multiple).not.toBe(at(1));
      expect(out.rows[i].underpowered).toBe(!(at(R.m) <= 1));
    });
  });
});

describe('R2 item 2 — one stamp: {pass, venue, head, registrationSha, inputs}', () => {
  const R = REGISTERED!;
  it('registrationSha is the sha256 of the canonical REGISTERED: key order does not move it', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[2,{"x":2,"y":1}]},"b":1}');
    expect(registrationShaOf(R)).toBe(sha256Hex(canonicalJson(R)));
    const reversed = Object.fromEntries(Object.entries(R).reverse()) as unknown as Registered;
    expect(registrationShaOf(reversed)).toBe(registrationShaOf(R));
  });
  it('a change to any REGISTERED key moves it, and so does a key added later (bound with no code change)', () => {
    const base = registrationShaOf(R);
    for (const k of Object.keys(R)) expect(registrationShaOf({ ...R, [k]: { changed: (R as unknown as Record<string, unknown>)[k] } } as unknown as Registered), k).not.toBe(base);
    expect(registrationShaOf({ ...R, slippagePct: { ...R.slippagePct, BYBIT: 0.06 } })).not.toBe(base);
    expect(registrationShaOf({ ...R, addedLater: 1 } as Registered)).not.toBe(base);
  });
  it('every pass stamps its dir: exactly the stamp fields, its venue and HEAD, the registration\'s sha, one sha256 per PASS_INPUTS row of the bytes it consumed', () => {
    for (const venue of ['BINANCE', 'BYBIT']) for (const pass of PASSES) {
      const fx = fixture({ venue, head: 'h7' });
      const ctx = fx.ctx(pass, { dir: join(fx.run, `stamp-${pass}`) });
      const b = beginPass(ctx);
      expect(b.refuse).toBeNull();
      const m = JSON.parse(readFileSync(join(ctx.dir, MANIFEST), 'utf8')) as PassManifest;
      expect(m).toEqual({ jobs: fx.jobs, stamp: b.stamp });
      expect(Object.keys(m.stamp).sort()).toEqual([...STAMP_FIELDS].sort());
      expect([m.stamp.pass, m.stamp.venue, m.stamp.head, m.stamp.registrationSha]).toEqual([pass, venue, 'h7', registrationShaOf(fx.R)]);
      const files = sha256Hex(COINS.map((c) => `${c}\t${sha(join(skeletonDir(fx.run), `${c}.json`))}\n`).join(''));
      const consumed: Record<InputName, string> = {
        panel: sha(fx.panel), pairs: sha(fx.pairs), rho: sha(fx.rho), skeleton: files,
        cells: venue === 'BINANCE' ? sha256Hex(canonicalJson(fx.R.underpowered)) : sha(cellsFileOf(fx.run)),
      };
      expect(m.stamp.inputs).toEqual(Object.fromEntries(PASS_INPUTS[pass].map((k) => [k, consumed[k]])));
      expect(skeletonFilesSha(fx.run, COINS)).toBe(files);
    }
  });
  it('stampOf builds exactly STAMP_FIELDS', () => {
    expect(Object.keys(stampOf('rho', { venue: 'BYBIT', head: 'h', R }, { panel: 'p' })).sort()).toEqual([...STAMP_FIELDS].sort());
  });
  it('an artifact made before the registration stays bound by its REGISTERED sha: the cells pass takes the registered ρ̂, never a stamped one', () => {
    const fx = fixture({ venue: 'BYBIT' });
    expect(beginPass(fx.ctx('cells', { dir: join(fx.run, 'c1') })).refuse).toBeNull();
    const stamped = join(fx.run, 'rho-stamped.json');
    writeFileSync(stamped, JSON.stringify({ stamp: stampOf('rho', { venue: 'BYBIT', head: 'h1', R: fx.R }, { panel: sha(fx.panel) }), window: SPOT, K: 4, rho: {} }));
    expect(beginPass(fx.ctx('cells', { rhoFile: stamped, dir: join(fx.run, 'c2') })).refuse).toMatch(/^rho: .*≠ registered/);
  });
});

describe('R2 item 3 — a clean tracked tree for every pass, so the stamp\'s head names the code that ran', () => {
  for (const pass of PASSES) {
    it(`${pass}: a tracked change → INDETERMINATE through the exec seam, and nothing is opened`, () => {
      const fx = fixture({ venue: 'BYBIT' });
      const calls: string[][] = [];
      const ctx = fx.ctx(pass, { exec: gitAt('h1', { dirty: true, calls }), dir: join(fx.run, `dirty-${pass}`) });
      expect(beginPass(ctx).refuse).toMatch(/^the working tree has tracked changes/);
      expect(calls).toContainEqual(['-C', '/repo', 'status', '--porcelain', '--untracked-files=no']);
      expect(existsSync(ctx.dir)).toBe(false);
      expect(beginPass({ ...ctx, exec: gitAt('h1') }).refuse).toBeNull();
    });
  }
  it('an unreadable HEAD refuses', () => {
    const fx = fixture({ venue: 'BYBIT' });
    expect(beginPass(fx.ctx('rho', { exec: gitAt('h1', { noHead: true }), dir: join(fx.run, 'nohead') })).refuse).toMatch(/git rev-parse HEAD failed/);
  });
});

describe('R2 item 4 — the read shard never calls readOfCoin for a cell notRead marks', () => {
  const brs = bracketsOfHold(4);
  const shardCoins = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE'];
  const skOf = (coin: string): CoinSkeleton | null => (coin === 'DDD' ? null : { venue: 'X', coin, t0Ms: T0, tfs: { '1h': { decisions: 9, refused: [], calls: [[60, 0, 70], [120, 1, 70]] }, '4h': { decisions: 3, refused: [], calls: [[240, 1, 70]] } } });
  const runShard = (notRead: (cell: string) => boolean, m: number, seed: string): { seen: string[]; emitted: string[] } => {
    const seen: string[] = [], emitted: string[] = [];
    readShardCoins({ coins: shardCoins, shard: 1, of: 2, brackets: brs, notRead, m, seed }, {
      skeletonOf: skOf,
      ctxOf: (coin) => ({ coin }),
      readOfCoin: (c, ci, tf, br, side, mm, s) => { seen.push(`${c.coin}#${ci}|${tf}|${side}|${br.id}|m=${mm}|${s}`); return { recs: [0, 0, 1, 0, 0, 0, ci], drops: {} }; },
      emit: (cell) => emitted.push(cell),
    });
    return { seen, emitted };
  };
  /** Every (coin of shard 1 of 2 with a skeleton) × (tf × side × bracket) the shard may read. */
  const expected = (notRead: (cell: string) => boolean, m: number, seed: string): string[] =>
    [['BBB', 1]].flatMap(([coin, ci]) => ['1h', '4h'].flatMap((tf) => brs.flatMap((br) => SIDES.filter((side) => !notRead(`${tf}|${side}|${br.id}`)).map((side) => `${coin}#${ci}|${tf}|${side}|${br.id}|m=${m}|${seed}`))));
  it('BINANCE: no cell of REGISTERED.underpowered reaches readOfCoin; every other cell does, once per coin of the shard, at REGISTERED.m', () => {
    const R = REGISTERED!, s = settingsOf('read', 'BINANCE', [], R).settings!;
    const notRead = notReadOf(R, 'BINANCE', undefined);
    const cells = ['1h', '4h'].flatMap((tf) => brs.flatMap((br) => SIDES.map((side) => `${tf}|${side}|${br.id}`)));
    expect(cells.filter(notRead).length).toBeGreaterThan(0);
    expect(cells.filter((k) => !notRead(k)).length).toBeGreaterThan(0);
    const { seen } = runShard(notRead, s.m, s.seed);
    expect(seen.filter((x) => notRead(x.split('|').slice(1, 4).join('|')))).toEqual([]);
    expect(seen.sort()).toEqual(expected(notRead, R.m, R.seed).sort());
  });
  it('a check venue: no cell its cells pass did not clear (underpowered, listed without false, unlisted) reaches readOfCoin', () => {
    const run = tmp('shard-cv-'), f = cellsFileOf(run);
    const cleared = ['1h|long|S1@4h', '1h|short|S2@4h', '4h|short|S3@4h'];
    writeFileSync(f, JSON.stringify({ cells: [
      ...cleared.map((cell) => ({ cell, underpowered: false })),
      { cell: '1h|long|S2@4h', underpowered: true }, { cell: '4h|long|S1@4h' },
    ] }));
    const notRead = notReadOf(REGISTERED!, 'BYBIT', f);
    const { seen } = runShard(notRead, 9, 'S');
    expect(seen.map((x) => x.split('|').slice(1, 4).join('|')).sort()).toEqual([...cleared].sort());
    expect(seen.sort()).toEqual(expected(notRead, 9, 'S').sort());
  });
});

describe('R2 item 5 — the class: every (pass × consumed artifact × stamp field) that differs → INDETERMINATE naming it', () => {
  type Case = { venue: string; pass: PassName; input: InputName | 'self'; field: string };
  /** Built from PASS_INPUTS, BINDING and STAMP_FIELDS: a new input or stamp field is walked with no new test. */
  const cases: Case[] = [];
  for (const venue of ['BINANCE', 'BYBIT']) for (const pass of PASSES) {
    for (const input of [...PASS_INPUTS[pass], 'self'] as Array<InputName | 'self'>) {
      const by = input === 'self' ? pass : BINDING[input](venue);
      if (by === 'file') { cases.push({ venue, pass, input, field: 'sha256' }); continue; }
      if (by === 'registration') { cases.push({ venue, pass, input, field: 'registrationSha' }); continue; }
      for (const f of STAMP_FIELDS) {
        if (f === 'inputs') for (const k of [...PASS_INPUTS[by], 'extra']) cases.push({ venue, pass, input, field: `inputs.${k}` });
        else cases.push({ venue, pass, input, field: f });
      }
      if (input === 'self') cases.push({ venue, pass, input, field: 'jobs' });
    }
  }
  it('the walk covers every pass, every consumed input and every stamp field', () => {
    for (const pass of PASSES) for (const input of PASS_INPUTS[pass]) expect(cases.some((c) => c.pass === pass && c.input === input)).toBe(true);
    for (const f of STAMP_FIELDS) expect(cases.some((c) => c.field === f || c.field.startsWith(`${f}.`))).toBe(true);
    expect(cases.length).toBeGreaterThan(100);
  });
  for (const c of cases) {
    it(`${c.venue} · ${c.pass} ← ${c.input} · ${c.field}`, () => {
      const fx = fixture({ venue: c.venue });
      const ctx = fx.ctx(c.pass);
      // Valid first: the pass begins (and on `self` leaves a shard output under its manifest).
      expect(beginPass(ctx).refuse).toBeNull();
      writeFileSync(join(ctx.dir, 'shard.0.json'), '{}');
      if (c.field === 'sha256') {
        appendFileSync(INPUT_FILE[c.input as InputName](ctx), ' ');
        expect(beginPass(ctx).refuse).toMatch(new RegExp(`^${c.input}\\b.*≠ registered`));
        return;
      }
      if (c.input !== 'self' && BINDING[c.input](c.venue) === 'registration') {
        // REGISTERED itself is the input (the fit venue's not-read list): a change is a change of registration.
        const R = { ...fx.R, underpowered: fx.R.underpowered.slice(1) };
        expect(beginPass({ ...ctx, R }).refuse).toMatch(/stamp differs on registrationSha/);
        return;
      }
      const file = c.input === 'self' ? join(ctx.dir, MANIFEST) : INPUT_FILE[c.input](ctx);
      editJson(file, (j) => {
        if (c.field === 'jobs') j.jobs += 1;
        else if (c.field.startsWith('inputs.')) j.stamp.inputs[c.field.slice('inputs.'.length)] = 'x'.repeat(64);
        else if (c.field === 'pass') j.stamp.pass = j.stamp.pass === 'cells' ? 'read' : 'cells';
        else j.stamp[c.field] = `${j.stamp[c.field]}~`;
      });
      const r = beginPass(ctx).refuse;
      expect(r).toMatch(c.input === 'self' ? /pass manifest differs on / : new RegExp(`^${c.input}\\b.*stamp differs on `));
      expect(r).toMatch(new RegExp(`differs on (.*, )?${c.field.replace('.', '\\.')}\\b`));
    });
  }
});

// ══ R2 review-1 (LOW, ruling 2026-12-04T23:13:08) — the shards inside the contract ═════════════════════════════════
describe('R2 review-1 — a shard re-derives its pass\'s stamp from its own context (beginShard)', () => {
  const shardCtx = (fx: Fx, pass: PassName, dir: string | undefined, extra: Partial<ShardCtx> = {}): ShardCtx => ({
    pass, venue: fx.venue, run: fx.run, of: fx.jobs, repo: '/repo', exec: gitAt(fx.head),
    argv: ['--run', fx.run, '--hold', '4', '--shard', '0', '--of', String(fx.jobs)],
    panelFile: fx.panel, pairsFile: fx.pairs, rhoFile: fx.rho, R: fx.R, dir, ...extra,
  });
  /** The parent's check, then its pass dir: what a shard of that pass starts from. */
  const opened = (fx: Fx, pass: PassName): string => { const dir = join(fx.run, `${pass}-shard`); must(beginPass(fx.ctx(pass, { dir }))); return dir; };

  it('BINANCE read: REGISTERED\'s m and seed, the panel coins, and REGISTERED.underpowered not read', () => {
    const fx = fixture(), dir = opened(fx, 'read');
    const b = beginShard(shardCtx(fx, 'read', dir));
    expect(b.refuse).toBeNull();
    const sh = b.shard!;
    expect(fx.R.m).not.toBe(1);
    expect([sh.coins, sh.m, sh.seed]).toEqual([COINS, fx.R.m, fx.R.seed]);
    for (const k of EVERY_1H) expect(sh.notRead(k), k).toBe(fx.R.underpowered.includes(k));
  });
  it('a check venue\'s read: not read = every cell its own cells pass did not clear, never the fit venue\'s list', () => {
    const fx = fixture({ venue: 'BYBIT' });
    const cleared = [CELL, '1h|short|S1@0.5h'];
    editJson(cellsFileOf(fx.run), (j) => { j.cells = EVERY_1H.map((cell) => ({ cell, underpowered: !cleared.includes(cell) })); });
    const dir = opened(fx, 'read');
    const sh = beginShard(shardCtx(fx, 'read', dir)).shard!;
    expect(fx.R.underpowered).toContain('1h|short|S1@0.5h');
    for (const k of EVERY_1H) expect(sh.notRead(k), k).toBe(!cleared.includes(k));
    expect(sh.notRead('4h|long|S2@4h')).toBe(true);
    expect([sh.m, sh.seed]).toEqual([fx.R.m, fx.R.seed]);
  });
  it('a cells.json edited after the parent\'s check → refused, naming inputs.cells', () => {
    const fx = fixture({ venue: 'BYBIT' }), dir = opened(fx, 'read');
    editJson(cellsFileOf(fx.run), (j) => { j.cells = j.cells.map((c: { cell: string }) => ({ cell: c.cell, underpowered: false })); });
    expect(beginShard(shardCtx(fx, 'read', dir)).refuse).toMatch(/stamp differs on (.*, )?inputs\.cells\b/);
  });
  // Generated from PASS_INPUTS and BINDING: every input of every pass, changed after the parent's check.
  for (const venue of ['BINANCE', 'BYBIT']) for (const pass of PASSES) for (const k of PASS_INPUTS[pass]) {
    it(`${venue} · ${pass} shard ← ${k} changed after the parent's check → refused, naming it`, () => {
      const fx = fixture({ venue }), dir = opened(fx, pass);
      expect(beginShard(shardCtx(fx, pass, dir)).refuse).toBeNull();
      if (BINDING[k](venue) === 'registration') {
        const R = { ...fx.R, underpowered: fx.R.underpowered.slice(1) };
        expect(beginShard(shardCtx(fx, pass, dir, { R })).refuse).toMatch(/stamp differs on (.*, )?registrationSha\b/);
        return;
      }
      appendFileSync(k === 'skeleton' ? join(skeletonDir(fx.run), 'AAA.json') : INPUT_FILE[k](fx.ctx(pass)), ' ');
      expect(beginShard(shardCtx(fx, pass, dir)).refuse).toMatch(new RegExp(`stamp differs on (.*, )?inputs\\.${k}\\b`));
    });
  }
  it('HEAD moved, a tracked change, another --of, no manifest, or a setting argument → refused, naming it', () => {
    const fx = fixture({ venue: 'BYBIT' }), dir = opened(fx, 'cells');
    expect(beginShard(shardCtx(fx, 'cells', dir, { exec: gitAt('h2') })).refuse).toMatch(/stamp differs on head "h1" ≠ "h2"/);
    expect(beginShard(shardCtx(fx, 'cells', dir, { exec: gitAt('h1', { dirty: true }) })).refuse).toMatch(/^the working tree has tracked changes/);
    expect(beginShard(shardCtx(fx, 'cells', dir, { of: 2 })).refuse).toMatch(/differs on jobs 3 ≠ 2/);
    expect(beginShard(shardCtx(fx, 'cells', join(fx.run, 'nowhere'))).refuse).toMatch(/no pass manifest/);
    expect(beginShard(shardCtx(fx, 'cells', dir, { argv: ['--seed', 'S'] })).refuse).toMatch(/^--seed: a study setting/);
  });
  it('with no dir given, a shard finds its pass dir where its parent opened it (PASS_DIR)', () => {
    const fx = fixture({ venue: 'BYBIT' });
    for (const pass of PASSES) {
      const s = settingsOf(pass, 'BYBIT', [], fx.R).settings!;
      if (pass !== 'skeleton') must(beginPass(fx.ctx(pass, { dir: PASS_DIR[pass](fx.run, s) })));
      expect(beginShard(shardCtx(fx, pass, undefined)).refuse, pass).toBeNull();
    }
    expect(PASS_DIR.skeleton(fx.run, settingsOf('skeleton', 'BYBIT', [], fx.R).settings!)).toBe(skeletonDir(fx.run));
    expect(PASS_DIR.read(fx.run, settingsOf('read', 'BYBIT', [], fx.R).settings!)).toBe(join(fx.run, 'read'));
  });
  it('the parent maps a shard\'s refusal (non-zero exit) to INDETERMINATE, and writes no result', async () => {
    const fx = fixture(), lines: string[] = [];
    const code = await readPass({ R: fx.R, repo: '/repo', run: fx.run, jobs: fx.jobs, venue: fx.venue, panelFile: fx.panel, argv: [], shardArgs: [], out: join(fx.run, 'out.json') },
      { exec: gitAt(fx.head), runShards: async (mode) => { throw new Error(`${mode} shard 1 exited 3`); }, log: (l) => lines.push(l) });
    expect(code).toBe(3);
    expect(lines[lines.length - 1]).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — read-shard: .*exited 3/);
    expect(existsSync(join(fx.run, 'out.json'))).toBe(false);
  });
});

describe('the CLI passes: once registered, operational arguments only, every input through beginPass', () => {
  const ROOT = join(__dirname, '..', '..');
  const cli = (args: string[], cache: string, env: Record<string, string> = {}): string =>
    spawnSync(join(ROOT, 'node_modules', '.bin', 'tsx'), [join(ROOT, 'src/scripts/expectancy/bench/bench-run.ts'), ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, EXPECTANCY_BENCH_CACHE: cache, ...env } }).stdout.trim().split('\n').pop() ?? '';
  it('a study setting as an argument is refused naming it; an unregistered panel is refused by each pass before its pass dir is opened', { timeout: 120_000 }, () => {
    const cache = tmp('bench-cli-'), run = join(cache, 'run');
    writeFileSync(join(cache, 'panel.txt'), 'AAA\n');
    const common = ['--run', run, '--jobs', '2'];
    expect(cli(['cells', ...common, '--seed', 'S'], cache)).toMatch(/^EXPECTANCY_BENCH_CELLS_VERDICT=INDETERMINATE — --seed: a study setting \(REGISTERED\.seed\)/);
    expect(cli(['rho', ...common, '--k', '4', '--out', join(cache, 'r.json')], cache)).toMatch(/^EXPECTANCY_BENCH_RHO_VERDICT=INDETERMINATE — --k: a study setting \(REGISTERED\.rhoK\)/);
    expect(cli(['read', ...common, '--slippage', '0.05', '--out', join(cache, 'o.json')], cache)).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — --slippage: a study setting \(REGISTERED\.slippagePct\)/);
    expect(cli(['skeleton', ...common], cache)).toMatch(/^EXPECTANCY_BENCH_SKELETON_VERDICT=INDETERMINATE — panel .*≠ registered/);
    expect(cli(['rho', ...common, '--out', join(cache, 'r.json')], cache)).toMatch(/^EXPECTANCY_BENCH_RHO_VERDICT=INDETERMINATE — panel .*≠ registered/);
    expect(cli(['cells', ...common], cache)).toMatch(/^EXPECTANCY_BENCH_CELLS_VERDICT=INDETERMINATE — panel .*≠ registered/);
    expect(existsSync(run)).toBe(false);
  });
  it('A4 read takes --sweep-records, valueless and off by default: it passes the argument check; a value on it is refused by name', { timeout: 120_000 }, () => {
    const cache = tmp('bench-cli-'), run = join(cache, 'run'), out = join(cache, 'o.json');
    writeFileSync(join(cache, 'panel.txt'), 'AAA\n');
    const common = ['--run', run, '--jobs', '2'];
    const past = cli(['read', ...common, SWEEP_RECORDS, '--out', out], cache);
    expect(past).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — /);
    expect(past).not.toMatch(/sweep-records|not an operational argument|a bare value|no value/);
    expect(cli(['read', ...common, `${SWEEP_RECORDS}=1`, '--out', out], cache)).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — --sweep-records: not an operational argument of read/);
    expect(cli(['read', ...common, SWEEP_RECORDS, 'true', '--out', out], cache)).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — true: not an operational argument of read \(a bare value/);
    expect(existsSync(run)).toBe(false);
  });
  it('A7 read takes --lean-eval: without node --expose-gc it refuses first; with gc it passes the argument check', { timeout: 120_000 }, () => {
    const cache = tmp('bench-cli-'), run = join(cache, 'run'), out = join(cache, 'o.json');
    writeFileSync(join(cache, 'panel.txt'), 'AAA\n');
    const common = ['--run', run, '--jobs', '2'];
    expect(cli(['read', ...common, LEAN_EVAL, '--slippage', '0.05', '--out', out], cache)).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — --lean-eval needs node --expose-gc /);
    const withGc = cli(['read', ...common, LEAN_EVAL, SWEEP_RECORDS, '--out', out], cache, { NODE_OPTIONS: '--expose-gc' });
    expect(withGc).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — /);
    expect(withGc).not.toMatch(/expose-gc|lean-eval|sweep-records|not an operational argument|a bare value|no value/);
    expect(cli(['read', ...common, `${LEAN_EVAL}=1`, '--out', out], cache, { NODE_OPTIONS: '--expose-gc' })).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — --lean-eval: not an operational argument of read/);
    expect(existsSync(run)).toBe(false);
  });
});

describe('A4 sweepRecordsOf: the switch comes out of the read\'s arguments before anything sees them', () => {
  it('present → on, and every copy of it removed; absent → off and the arguments as they were; a value form stays in', () => {
    expect(SWEEP_RECORDS).toBe('--sweep-records');
    expect(sweepRecordsOf(['--jobs', '10', '--sweep-records', '--out', 'o.json'])).toEqual({ sweepRecords: true, argv: ['--jobs', '10', '--out', 'o.json'] });
    expect(sweepRecordsOf(['--sweep-records', '--jobs', '10', '--sweep-records'])).toEqual({ sweepRecords: true, argv: ['--jobs', '10'] });
    expect(sweepRecordsOf(['--jobs', '10', '--out', 'o.json'])).toEqual({ sweepRecords: false, argv: ['--jobs', '10', '--out', 'o.json'] });
    expect(sweepRecordsOf(['--sweep-records=1'])).toEqual({ sweepRecords: false, argv: ['--sweep-records=1'] });
  });
});

// ══ AOE-BINANCE-REBIND-W1 (deviation 2026-12-10) ═══════════════════════════════════════════════════════════════════
describe('A1 BINANCE\'s skeleton check takes BINANCE_REBIND: the rebound sha, never the superseded one', () => {
  const SUPERSEDED = BINANCE_REBIND.supersedes, REBOUND = BINANCE_REBIND.skeletonSha;
  it('under REGISTERED, BINANCE accepts the rebound sha and refuses the superseded one by name; a check venue is not checked', () => {
    expect(skeletonShaRefusal('BINANCE', REBOUND, 256, REGISTERED!)).toBeNull();
    expect(skeletonShaRefusal('BINANCE', SUPERSEDED, 256, REGISTERED!)).toMatch(new RegExp(`^skeleton sha256 ${SUPERSEDED} \\(recomputed from 256 per-coin files\\) is the registered skeleton ${BINANCE_REBIND.path} supersedes: refused`));
    expect(skeletonShaRefusal('BINANCE', 'a'.repeat(64), 256, REGISTERED!)).toMatch(new RegExp(`≠ rebound ${REBOUND} \\(${BINANCE_REBIND.path}`));
    expect(skeletonShaRefusal('BYBIT', SUPERSEDED, 256, REGISTERED!)).toBeNull();
  });
  it('a registration the rebind does not name keeps its own sha (a fixture\'s), both ways', () => {
    const fx = fixture();
    expect(skeletonShaRefusal('BINANCE', fx.R.skeletonSha, 3, fx.R)).toBeNull();
    expect(skeletonShaRefusal('BINANCE', REBOUND, 3, fx.R)).toMatch(/≠ registered /);
  });
  it('beginPass routes BINANCE\'s skeleton through it: a registration naming the superseded sha refuses a skeleton that is not the rebound one', () => {
    const fx = fixture();
    const R = { ...fx.R, skeletonSha: SUPERSEDED };
    expect(beginPass(fx.ctx('read', { R })).refuse).toMatch(new RegExp(`^skeleton sha256 ${fx.R.skeletonSha} \\(recomputed from 3 per-coin files\\) ≠ rebound ${REBOUND}`));
    expect(existsSync(join(fx.run, 'read-pass'))).toBe(false);
  });
});

describe('A2 the read sweeps each hold\'s shard outputs once that hold is evaluated — opt-in, the output unchanged', () => {
  const holdFiles = (fx: Fx, hold: number): string[] => { const d = join(fx.run, 'read', String(hold)); return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.bin') || /^drops\.\d+\.json$/.test(f)).sort() : []; };
  it('off by default: the output is byte-identical with the flag on and off, and only the flag deletes', async () => {
    const fx = fixture(); readDone(fx);
    const out = join(fx.run, 'out.json');
    expect((await go(fx)).code).toBe(0);
    const off = readFileSync(out);
    expect(holdFiles(fx, 4)).toEqual([`${CELL_FILE}.0.bin`, `${CELL_FILE}.1.bin`, `${CELL_FILE}.2.bin`, 'drops.0.json', 'drops.1.json', 'drops.2.json']);
    expect((await go(fx, { sweepRecords: false })).code).toBe(0);
    expect(holdFiles(fx, 4)).toHaveLength(6);
    rmSync(out);
    expect((await go(fx, { sweepRecords: true })).code).toBe(0);
    expect(readFileSync(out).equals(off)).toBe(true);
    for (const hold of HOLDS_H) expect(holdFiles(fx, hold)).toEqual([]);
    expect(existsSync(join(fx.run, 'read', MANIFEST))).toBe(true);
  });
  it('hold h\'s files are gone before hold h+1\'s shards run; a rerun recomputes every hold, byte-identical', async () => {
    const fx = fixture(), out = join(fx.run, 'out.json');
    const seen: Array<{ hold: number; earlier: string[] }> = [];
    const runShards: ReadDeps['runShards'] = async (mode, args) => {
      expect(mode).toBe('read-shard');
      const hold = Number(args[args.indexOf('--hold') + 1]);
      seen.push({ hold, earlier: HOLDS_H.slice(0, HOLDS_H.indexOf(hold)).flatMap((h) => holdFiles(fx, h)) });
      writeHold(fx, hold);
    };
    expect((await go(fx, { sweepRecords: true, runShards })).code).toBe(0);
    const first = readFileSync(out);
    expect(seen.map((x) => x.hold)).toEqual([...HOLDS_H]);
    for (const x of seen) expect(x.earlier).toEqual([]);
    for (const hold of HOLDS_H) expect(holdFiles(fx, hold)).toEqual([]);
    seen.length = 0;
    expect((await go(fx, { sweepRecords: true, runShards })).code).toBe(0);
    expect(seen.map((x) => x.hold)).toEqual([...HOLDS_H]);
    expect(readFileSync(out).equals(first)).toBe(true);
  });
  it('a missing record file fails closed on the coverage check, with the flag on or off — and the hold is left as it is', async () => {
    for (const sweepRecords of [false, true]) {
      const fx = fixture(); readDone(fx);
      rmSync(join(fx.run, 'read', '4', `${CELL_FILE}.1.bin`));
      const r = await go(fx, { sweepRecords });
      expect(r.code).toBe(3);
      expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — coverage: 1h\|long\|S2@4h accounts for 6 call records \+ 3 drops of 12 skeleton calls/);
      expect(existsSync(join(fx.run, 'out.json'))).toBe(false);
      expect(holdFiles(fx, 4)).toEqual([`${CELL_FILE}.0.bin`, `${CELL_FILE}.2.bin`, 'drops.0.json', 'drops.1.json', 'drops.2.json']);
    }
  });
});

/** Hold 4's CELL records, written in reverse: varied kinds and marks on the cell arm (the bracket's stop); on the
 *  random arm m = 3 entries per call at one instant with the same kind and stop, NaN marks and different funding —
 *  the tie the comparator answers 1 both ways. The row values are order-invariant by construction (expectancy.ts
 *  `distributionMean`), so these bytes pin what the eval reads; the order itself is pinned by the applier tests. */
const writeRich = (fx: Fx): void => {
  const dir = join(fx.run, 'read', '4');
  for (let i = 0; i < fx.jobs; i++) {
    const recs: number[][] = [];
    callsOf(i).slice(1).forEach(([m], j) => {
      const fc = 0.0123456789 * (j + 1) + 0.0017 * i;
      recs.push([0, j % 3, 1, j % 3 === 2 ? 0.123456789 * (j + 1) : Number.NaN, fc, T0 + m * MIN, i]);
      for (const f of [0.0071234567, 0.0031415926, 0.0011235813].map((x) => x * (j + 1) + 0.0001 * i)) recs.push([1, j % 2, 1, Number.NaN, f, T0 + (m + 1) * MIN, i]);
    });
    writeFileSync(join(dir, `${CELL_FILE}.${i}.bin`), Buffer.from(Float64Array.from(recs.reverse().flat()).buffer));
  }
};
describe('A4 one derivation of the record order: the copy applier and the in-place one, and the one-copy eval', () => {
  /** sortRecords as shipped before A4, verbatim: the reference the copy applier stays byte-equal to. */
  function sortRecordsBefore(recs: Float64Array): Float64Array {
    const n = recs.length / REC;
    const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => {
      for (const k of [5, 6, 0, 1, 2, 3, 4]) { const x = recs[a * REC + k], y = recs[b * REC + k]; if (x !== y) return Number.isNaN(x) ? 1 : Number.isNaN(y) ? -1 : x - y; }
      return 0;
    });
    const out = new Float64Array(recs.length);
    idx.forEach((i, j) => out.set(recs.subarray(i * REC, i * REC + REC), j * REC));
    return out;
  }
  /** Records on few key values — equal leading keys and NaN marks are common — from a fixed LCG. */
  const recsOf = (n: number, seed: number): Float64Array => {
    let st = seed >>> 0;
    const u = (): number => { st = (Math.imul(st, 1664525) + 1013904223) >>> 0; return st / 2 ** 32; };
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(u() < 0.5 ? 0 : 1, Math.floor(u() * 4), u() < 0.5 ? 1 : 2, u() < 0.6 ? Number.NaN : 0.5, Math.round(u() * 1000) / 1000, T0 + Math.floor(u() * 3) * MIN, Math.floor(u() * 2));
    return Float64Array.from(out);
  };
  const bytes = (x: Float64Array): Buffer => Buffer.from(x.buffer, x.byteOffset, x.byteLength);
  const CASES: Array<[number, number]> = [[0, 1], [1, 2], [7, 3], [400, 4], [2000, 5]];
  /** Same instant, coin, arm, kind and stop; both marks NaN; fundings differ: the comparator answers 1 both ways. */
  const TIE = Float64Array.from([1, 0, 1, Number.NaN, 0.3, T0, 0, 1, 0, 1, Number.NaN, 0.1, T0, 0, 1, 0, 1, Number.NaN, 0.2, T0, 0, 0, 0, 1, Number.NaN, 0.4, T0, 0]);
  it('the copy applier is byte-equal to the shipped sortRecords, and leaves its input as it was', () => {
    for (const x of [...CASES.map(([n, seed]) => recsOf(n, seed)), TIE]) {
      const before = Float64Array.from(x);
      expect(bytes(sortRecords(x)).equals(bytes(sortRecordsBefore(x)))).toBe(true);
      expect(bytes(x).equals(bytes(before))).toBe(true);
    }
  });
  it('the in-place applier gives the copy\'s bytes in the same array — equal leading keys and NaN marks included', () => {
    for (const x of [...CASES.map(([n, seed]) => recsOf(n, seed)), TIE]) {
      const want = sortRecords(x), y = Float64Array.from(x);
      expect(sortRecordsInPlace(y)).toBe(y);
      expect(bytes(y).equals(bytes(want))).toBe(true);
    }
  });
  it('the read\'s output is byte-identical to the pre-A4 eval\'s (sha256 pinned from it), with the sweep off and on', async () => {
    for (const sweepRecords of [false, true]) {
      const fx = fixture({ m: 3 }); readDone(fx); writeRich(fx);
      expect((await go(fx, { sweepRecords })).code).toBe(0);
      expect(sha(join(fx.run, 'out.json'))).toBe(PRE_A4_OUT_SHA);
    }
  });
});
/** sha256 of the rich fixture's read output under the eval as shipped before A4 (bench-pass.ts at 3f30b320), measured there. */
const PRE_A4_OUT_SHA = '6ed398c401fd298dd63458de6b1ed986dfe7372fcc0aa88589f52386ad66b855';

describe('A7 the lean eval (--lean-eval): the random arm iterate-only from a scratch file, the output byte-unchanged', () => {
  const CELL2 = '1h|long|X1@4h', CELL2_FILE = '1h_long_X1_4h', READ2 = [CELL, CELL2] as const;
  /** A second read cell at hold 4, as writeRich writes CELL (its own fundings), and its drops beside CELL's. */
  const writeRich2 = (fx: Fx): void => {
    const dir = join(fx.run, 'read', '4');
    for (let i = 0; i < fx.jobs; i++) {
      const recs: number[][] = [];
      callsOf(i).slice(1).forEach(([m], j) => {
        recs.push([0, (j + 1) % 3, 1, (j + 1) % 3 === 2 ? 0.0987654321 * (j + 1) : Number.NaN, 0.0234567891 * (j + 1) + 0.0013 * i, T0 + m * MIN, i]);
        for (const f of [0.0052, 0.0041, 0.0033].map((x) => x * (j + 1) + 0.0002 * i)) recs.push([1, (j + 1) % 2, 1, Number.NaN, f, T0 + (m + 1) * MIN, i]);
      });
      writeFileSync(join(dir, `${CELL2_FILE}.${i}.bin`), Buffer.from(Float64Array.from(recs.flat()).buffer));
      editJson(join(dir, `drops.${i}.json`), (d) => { if (d[CELL] !== undefined) d[CELL2] = { ...d[CELL] }; });
    }
  };
  const armOneOf = (fx: Fx, file: string): number => {
    let n = 0;
    for (let i = 0; i < fx.jobs; i++) { const f = join(fx.run, 'read', '4', `${file}.${i}.bin`); if (!existsSync(f)) continue; const r = f64Of(f); for (let x = 0; x < r.length; x += REC) if (r[x] === 1) n++; }
    return n;
  };
  const f64Of = (f: string): Float64Array => { const bb = readFileSync(f); return new Float64Array(bb.buffer.slice(bb.byteOffset, bb.byteOffset + bb.byteLength)); };
  const scratchIn = (run: string): string[] => HOLDS_H.flatMap((h) => { const d = join(run, 'read', String(h)); return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.random-scratch')).map((f) => `${h}/${f}`) : []; });
  type Gc = { gc?: (o?: unknown) => void };
  /** `globalThis.gc` as a spy for the length of `fn` (each call: its options and the scratch files present then). */
  async function withGc<T>(run: string | null, fn: (calls: Array<{ o: unknown; scratch: string[] }>) => Promise<T>): Promise<T> {
    const g = globalThis as Gc, had = Object.prototype.hasOwnProperty.call(g, 'gc'), was = g.gc;
    const calls: Array<{ o: unknown; scratch: string[] }> = [];
    g.gc = (o?: unknown) => { calls.push({ o, scratch: run === null ? [] : scratchIn(run) }); };
    try { return await fn(calls); } finally { if (had) g.gc = was; else delete g.gc; }
  }
  async function withoutGc<T>(fn: () => Promise<T>): Promise<T> {
    const g = globalThis as Gc, had = Object.prototype.hasOwnProperty.call(g, 'gc'), was = g.gc;
    delete g.gc;
    try { return await fn(); } finally { if (had) g.gc = was; }
  }
  const LAST_RESORT = { type: 'major', execution: 'sync', flavor: 'last-resort' };

  it('lean on and off give byte-identical output — two read cells, a chunk boundary inside each, any chunk size, sweep on or off', async () => {
    for (const sweepRecords of [false, true]) {
      const base = fixture({ m: 3, read: READ2 }); readDone(base); writeRich(base); writeRich2(base);
      expect([armOneOf(base, CELL_FILE), armOneOf(base, CELL2_FILE)]).toEqual([27, 27]);
      const off = await withGc(null, async (calls) => { const r = await go(base, { sweepRecords }); expect(calls).toHaveLength(0); return r; });
      expect(off.code).toBe(0);
      const want = sha(join(base.run, 'out.json'));
      for (const leanChunkRecs of [1, 2, 5, 27, LEAN_CHUNK]) {
        const fx = fixture({ m: 3, read: READ2 }); readDone(fx); writeRich(fx); writeRich2(fx);
        await withGc(fx.run, async (calls) => {
          expect((await go(fx, { sweepRecords, leanEval: true, leanChunkRecs })).code).toBe(0);
          expect(calls.map((c) => c.o)).toEqual([LAST_RESORT, LAST_RESORT, LAST_RESORT, LAST_RESORT]);
        });
        expect(sha(join(fx.run, 'out.json')), `chunk ${leanChunkRecs} sweep ${sweepRecords}`).toBe(want);
      }
    }
    // and on the A4 fixture, the bytes the eval gave before A4
    const one = fixture({ m: 3 }); readDone(one); writeRich(one);
    await withGc(one.run, async () => { expect((await go(one, { leanEval: true, leanChunkRecs: 2 })).code).toBe(0); });
    expect(sha(join(one.run, 'out.json'))).toBe(PRE_A4_OUT_SHA);
  });

  it('one scratch file per cell, in the hold dir: there while versusBaseline reads it, gone when the cell ends', async () => {
    const fx = fixture({ m: 3, read: READ2 }); readDone(fx); writeRich(fx); writeRich2(fx);
    await withGc(fx.run, async (calls) => {
      expect((await go(fx, { leanEval: true, leanChunkRecs: 4 })).code).toBe(0);
      // per cell: before its records are read (none left from the cell before), then before versusBaseline (its own)
      expect(calls.map((c) => c.scratch)).toEqual([[], [`4/${CELL_FILE}.random-scratch`], [], [`4/${CELL2_FILE}.random-scratch`]]);
    });
    expect(scratchIn(fx.run)).toEqual([]);
    // a cell refused on coverage (a record file missing) leaves none either
    const miss = fixture({ m: 3, read: READ2 }); readDone(miss); writeRich(miss); writeRich2(miss);
    rmSync(join(miss.run, 'read', '4', `${CELL2_FILE}.1.bin`));
    await withGc(miss.run, async () => {
      const r = await go(miss, { leanEval: true, leanChunkRecs: 4 });
      expect([r.code, r.last]).toEqual([3, expect.stringMatching(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — coverage: 1h\|long\|X1@4h accounts for 6 call records \+ 3 drops of 12/)]);
    });
    expect(scratchIn(miss.run)).toEqual([]);
  });

  it('R1: a scratch file left by a killed read (no `finally`) is removed before the hold\'s first cell; the default path leaves it', async () => {
    const STALE = ['0.5/1h_long_S1_0.5h.random-scratch', `4/${CELL_FILE}.random-scratch`, '4/1h_short_S9_4h.random-scratch', '72/x.random-scratch'];
    const seed = (run: string): void => { for (const f of STALE) writeFileSync(join(run, 'read', f), 'stale scratch from a SIGKILL'); };
    const fx = fixture({ m: 3, read: READ2 }); readDone(fx); writeRich(fx); writeRich2(fx); seed(fx.run);
    expect(scratchIn(fx.run)).toEqual(STALE);
    await withGc(fx.run, async (calls) => {
      expect((await go(fx, { leanEval: true, leanChunkRecs: 4 })).code).toBe(0);
      // hold 4's first cell already finds its hold dir clear (0.5 cleared before it); 72's is cleared before its own cells
      expect(calls.map((c) => c.scratch)).toEqual([['72/x.random-scratch'], [`4/${CELL_FILE}.random-scratch`, '72/x.random-scratch'], ['72/x.random-scratch'], [`4/${CELL2_FILE}.random-scratch`, '72/x.random-scratch']]);
    });
    expect(scratchIn(fx.run)).toEqual([]);
    const want = sha(join(fx.run, 'out.json'));
    // the output is the clean run's
    const clean = fixture({ m: 3, read: READ2 }); readDone(clean); writeRich(clean); writeRich2(clean);
    await withGc(clean.run, async () => { expect((await go(clean, { leanEval: true, leanChunkRecs: 4 })).code).toBe(0); });
    expect(sha(join(clean.run, 'out.json'))).toBe(want);
    // the default path (no --lean-eval) writes no scratch and removes none: unchanged
    const off = fixture({ m: 3, read: READ2 }); readDone(off); writeRich(off); writeRich2(off); seed(off.run);
    expect((await go(off)).code).toBe(0);
    expect(scratchIn(off.run)).toEqual(STALE);
    expect(sha(join(off.run, 'out.json'))).toBe(want);
  });

  it('withLeanArms: the cell arm as tradesOf builds it, the random arm by iteration only and chunk-exact; the scratch file removed on a return and on a throw', async () => {
    const fx = fixture({ m: 3 }); readDone(fx); writeRich(fx);
    const dir = join(fx.run, 'read', '4'), files = [0, 1, 2].map((i) => join(dir, `${CELL_FILE}.${i}.bin`)), scratch = join(dir, 'x.random-scratch');
    const br = bracketById('S2@4h')!, coins = ['AAA', 'BBB', 'CCC'], a = { br, coins, side: 'long' as const, slippagePct: 0.05, venue: 'BINANCE' };
    const recs = sortRecords(Float64Array.from(files.flatMap((f) => [...f64Of(f)])));
    const wantCell = JSON.stringify(tradesOf(recs, 0, br, coins, 'long', 0.05)), wantRandom = JSON.stringify(tradesOf(recs, 1, br, coins, 'long', 0.05));
    await withGc(null, async (calls) => {
      for (const chunk of [1, 2, 4, 26, 27, 28, LEAN_CHUNK]) {
        const got = withLeanArms(files, scratch, a, chunk, (cell, random) => {
          expect(existsSync(scratch)).toBe(true);
          expect(() => random.length).toThrow(/read by iteration only/);
          expect(() => random[0]).toThrow(/read by iteration only/);
          return [JSON.stringify(cell), JSON.stringify([...random]), JSON.stringify([...random])];
        });
        expect(got, `chunk ${chunk}`).toEqual([wantCell, wantRandom, wantRandom]);
        expect(existsSync(scratch)).toBe(false);
      }
      expect(() => withLeanArms(files, scratch, a, 2, () => { throw new Error('boom'); })).toThrow('boom');
      expect(existsSync(scratch)).toBe(false);
      writeFileSync(join(dir, 'odd.bin'), Buffer.alloc(12));
      expect(() => withLeanArms([...files, join(dir, 'odd.bin')], scratch, a, 2, () => 0)).toThrow(/12 B is not whole Float64 values/);
      expect(existsSync(scratch)).toBe(false);
      expect(() => withLeanArms(files, scratch, a, 0, () => 0)).toThrow(/chunkRecs 0 is not a positive integer/);
      expect(calls.length).toBeGreaterThan(0);
    });
  });

  it('without node --expose-gc it refuses at start, before any input is checked or any shard runs; the default path needs no gc', async () => {
    const msg = /^--lean-eval needs node --expose-gc \(NODE_OPTIONS or the node command line\): the lean eval's memory fit counts on its collections$/;
    await withoutGc(async () => {
      expect(leanEvalRefusal(true)).toMatch(msg);
      expect(leanEvalRefusal(false)).toBeNull();
      expect(leanEvalRefusal(undefined)).toBeNull();
      const fx = fixture({ m: 3 }); // no read pass opened, no shard outputs: a run past the check would need shards
      let ran = 0;
      const r = await go(fx, { leanEval: true, runShards: async () => { ran++; } });
      expect([r.code, r.last, ran, existsSync(join(fx.run, 'read')), existsSync(join(fx.run, 'out.json'))]).toEqual([3, expect.stringMatching(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — --lean-eval needs node --expose-gc /), 0, false, false]);
      const ok = fixture({ m: 3 }); readDone(ok); writeRich(ok);
      expect((await go(ok)).code).toBe(0);
    });
    await withGc(null, async () => { expect(leanEvalRefusal(true)).toBeNull(); });
  });

  it('leanEvalOf: the switch comes out of the read\'s arguments before anything sees them', () => {
    expect(LEAN_EVAL).toBe('--lean-eval');
    expect(leanEvalOf(['--jobs', '10', '--lean-eval', '--out', 'o.json', '--lean-eval'])).toEqual({ leanEval: true, argv: ['--jobs', '10', '--out', 'o.json'] });
    expect(leanEvalOf(['--jobs', '10'])).toEqual({ leanEval: false, argv: ['--jobs', '10'] });
    expect(leanEvalOf(['--lean-eval=1'])).toEqual({ leanEval: false, argv: ['--lean-eval=1'] });
  });
});
