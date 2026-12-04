// AOE-EXPECTANCY-BENCH-W1 (review-1 F1–F3, review-2 F1) and -R2 (the provenance contract) — what a pass may consume,
// what it may reuse, and the read's refusals (synthetic panel, no archive).
//   W1: pass manifests; per-cell coverage; the skeleton sha recomputed from the per-coin files; a clean tracked tree for
//   the read; the ρ̂ file is the spot window's and the registered one; every consumed input through `beginPass`.
//   R2: (1) one source for settings · (2) one stamp {pass, venue, head, registrationSha, inputs} · (3) a clean tree for
//   every pass · (4) the read shard's skip, tested · (5) the class test over every (pass × consumed artifact × field).
import { describe, it, expect, afterEach } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import {
  beginPass, beginShard, BINDING, canonicalJson, cellsFileOf, INPUT_FILE, MANIFEST, notReadOf, openPass, OPERATIONAL_ARGS, PASS_DIR, PASS_INPUTS,
  readPass, readPreflight, readShardCoins, registrationShaOf, repoPathRefusal, rhoArgRefusal, settingsOf, SETTING_ARGS, sha256Hex, SHARD_ARGS, skeletonFilesSha,
  STAMP_FIELDS, stampOf, type Begun, type Exec, type InputName, type PassCtx, type PassManifest, type PassName, type ShardCtx, type Stamp,
} from '../../src/scripts/expectancy/bench/bench-pass.js';
import { cellSkeletonOf, cellsPowerOf, mOf, powerOf } from '../../src/scripts/expectancy/bench/bench-power.js';
import { bracketsOfHold, skeletonDir, skeletonLines, skeletonSha, SIDES, type CoinSkeleton } from '../../src/scripts/expectancy/bench/bench-read.js';
import { CORPUS_FROM_MS, REGISTERED, RHO_WINDOW, T_DIAG_END_MS, type Registered } from '../../src/scripts/expectancy/bench/bench-spec.js';
import { BRACKET_MENU } from '../../src/scripts/expectancy/brackets.js';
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
function fixture(o: { venue?: string; head?: string; jobs?: number; calls?: number; skeletons?: number } = {}): Fx {
  const venue = o.venue ?? 'BINANCE', head = o.head ?? 'h1', jobs = o.jobs ?? 3;
  const run = tmp('bench-fx-');
  const panel = join(run, 'panel.txt'), pairs = join(run, 'pairs.txt'), rho = join(run, 'rho.json');
  writeFileSync(panel, `${COINS.join('\n')}\n`);
  writeFileSync(pairs, COINS.map((c) => `${c}|1h|4\n`).join(''));
  writeFileSync(rho, JSON.stringify({ window: SPOT, K: 4, rho: {} }));
  const sks: CoinSkeleton[] = COINS.map((coin, ci) => ({ venue, coin, t0Ms: T0, tfs: { '1h': { decisions: 100, refused: [], calls: callsOf(ci).slice(0, o.calls ?? 4) } } }));
  const R: Registered = {
    path: 'audits/x.md', m: 2, seed: 'T', B: 50, minNEff: 1, minDays: 20, rhoK: 4,
    windows: { corpusFromMs: CORPUS_FROM_MS, tDiagEndMs: T_DIAG_END_MS, rhoFromMs: RHO_WINDOW.fromMs, rhoEndMs: RHO_WINDOW.endMs },
    slippagePct: { BINANCE: 0.05, BYBIT: 0.05 }, skeletonSha: venue === 'BINANCE' ? skeletonSha(skeletonLines(sks)) : 'r'.repeat(64), deltaR: 0.1,
    underpowered: EVERY_1H.filter((k) => k !== CELL), rhoSha256: sha(rho), inputs: { [venue]: { panel: sha(panel), pairs: sha(pairs) } },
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
  for (const hold of HOLDS_H) {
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
}
const go = async (fx: Fx, o: { jobs?: number; exec?: Exec; argv?: string[] } = {}): Promise<{ code: number; last: string }> => {
  const lines: string[] = [];
  const code = await readPass({ R: fx.R, repo: '/repo', run: fx.run, jobs: o.jobs ?? fx.jobs, venue: fx.venue, panelFile: fx.panel, argv: o.argv ?? [], shardArgs: [], out: join(fx.run, 'out.json') },
    { exec: o.exec ?? gitAt(fx.head), runShards: async () => { throw new Error('no shard may run here'); }, log: (l) => lines.push(l) });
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
  const cli = (args: string[], cache: string): string =>
    spawnSync(join(ROOT, 'node_modules', '.bin', 'tsx'), [join(ROOT, 'src/scripts/expectancy/bench/bench-run.ts'), ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, EXPECTANCY_BENCH_CACHE: cache } }).stdout.trim().split('\n').pop() ?? '';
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
});

describe('R2 review-3 F2 — no bench output resolves under the repository (repoPathRefusal)', () => {
  const ROOT = realpathSync(join(__dirname, '..', '..'));
  it('refuses a path whose realpath (or the realpath of its nearest existing parent) is under the repository; not one outside it', () => {
    const out = tmp('bench-repo-');
    symlinkSync(ROOT, join(out, 'link'));
    const under: Array<[string, string]> = [
      ['the repository root', ROOT],
      ['an existing file', join(ROOT, 'package.json')],
      ['a new file at the root', join(ROOT, '.bench-repo-probe.json')],
      ['a new path under an existing directory', join(ROOT, 'audits', 'no-such-dir', 'x.json')],
      ['a relative path', relative(process.cwd(), join(ROOT, 'audits', 'x.json')) || '.'],
      ['a new path through a symlink outside the repository', join(out, 'link', 'no-such-dir', 'x.json')],
      ['an existing directory through that symlink', join(out, 'link', 'audits')],
    ];
    for (const [why, p] of under) expect(repoPathRefusal('--out', p, ROOT), why).toMatch(/^--out .+ resolves under the repository /);
    expect(repoPathRefusal('--run', join(ROOT, 'x'), join(out, 'link')), 'the repository named through a symlink').toMatch(/^--run /);
    const outside: Array<[string, string]> = [
      ['a temporary directory', join(out, 'run')],
      ['a sibling whose name starts with the root name', `${ROOT}-sibling/x.json`],
      ['the parent of the repository', dirname(ROOT)],
    ];
    for (const [why, p] of outside) expect(repoPathRefusal('--out', p, ROOT), why).toBeNull();
  });
  it('review-4 F1 — a path resolves physically, as realpath(3) does; a path that cannot be resolved is refused (fail closed)', () => {
    const out = tmp('bench-repo-phys-');
    symlinkSync(join(ROOT, 'audits'), join(out, 'sub'));
    symlinkSync(join(ROOT, 'audits', 'no-such-r4c.json'), join(out, 'dl.json'));
    symlinkSync(join(out, 'nowhere', 'x.json'), join(out, 'dlo.json'));
    symlinkSync(join(out, 'loop2'), join(out, 'loop1'));
    symlinkSync(join(out, 'loop1'), join(out, 'loop2'));
    writeFileSync(join(out, 'f.txt'), '');
    // One letter's case flipped in the root's last component: the same directory on a case-insensitive volume only.
    const variant = ROOT.replace(/[a-zA-Z](?=[^/]*$)/, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
    const ci = variant !== ROOT && existsSync(variant);
    // [label, path, repo, refused?] — paths are strings, never path.join: `..` must reach the resolver as written.
    const rows: Array<[string, string, string, boolean]> = [
      ['a symlink to a repository subdirectory, then ..', `${out}/sub/../r4a.json`, ROOT, true],
      [`the repository path with one letter case changed (case-insensitive volume: ${ci})`, `${variant}/audits/r4b.json`, ROOT, ci],
      [`the repository argument with one letter case changed (case-insensitive volume: ${ci})`, `${ROOT}/audits/r4b.json`, variant, ci],
      ['a dangling symlink whose target is under the repository', `${out}/dl.json`, ROOT, true],
      ['a name inside the repository that starts with ..', `${ROOT}/..x/o.json`, ROOT, true],
      ['a symlink to a repository subdirectory, then ../.. (the parent of the repository)', `${out}/sub/../../r4.json`, ROOT, false],
      ['a dangling symlink whose target is outside', `${out}/dlo.json`, ROOT, false],
    ];
    const wrong = rows.filter(([, p, repo, want]) => (repoPathRefusal('--out', p, repo) !== null) !== want).map(([why]) => why);
    expect(wrong).toEqual([]);
    for (const [why, p, repo, want] of rows) if (want) expect(repoPathRefusal('--out', p, repo), why).toMatch(/^--out .+ resolves under the repository /);
    const closed: Array<[string, string]> = [
      ['a symlink loop', `${out}/loop1/x.json`],
      ['a regular file used as a directory', `${out}/f.txt/x.json`],
    ];
    const open = closed.filter(([, p]) => !/^--out .+ could not be resolved/.test(repoPathRefusal('--out', p, ROOT) ?? '')).map(([why]) => why);
    expect(open).toEqual([]);
  });

  const cli = (args: string[], cache: string): Promise<{ code: number | null; out: string; err: string }> => new Promise((res) => {
    const p = spawn(join(ROOT, 'node_modules', '.bin', 'tsx'), [join(ROOT, 'src/scripts/expectancy/bench/bench-run.ts'), ...args], { cwd: ROOT, env: { ...process.env, EXPECTANCY_BENCH_CACHE: cache } });
    let out = '', err = '';
    p.stdout.on('data', (b) => { out += String(b); });
    p.stderr.on('data', (b) => { err += String(b); });
    p.on('close', (code) => res({ code, out: out.trim(), err }));
  });
  /** At most `n` at once: each case is one tsx process. */
  const pooled = async <T, R>(xs: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> => {
    const rs: R[] = new Array(xs.length);
    let next = 0;
    await Promise.all(Array.from({ length: n }, async () => { while (next < xs.length) { const i = next++; rs[i] = await f(xs[i]); } }));
    return rs;
  };
  it('every --out and --run (its default included) of every pass is refused under the repository by the token of its mode, naming the flag, exit 3; outside it is not', { timeout: 180_000 }, async () => {
    const cache = tmp('bench-cli-repo-'), run = join(cache, 'run');
    writeFileSync(join(cache, 'panel.txt'), 'AAA\n');
    writeFileSync(join(cache, 'pairs.txt'), '');
    writeFileSync(join(cache, 'rows.txt'), '');
    const probe = join(ROOT, '.bench-repo-refusal-probe'), uOut = join(probe, 'o.json'), uRun = join(probe, 'run'), uCache = join(probe, 'cache');
    const tok = (t: string): string => `EXPECTANCY_BENCH_${t}VERDICT=INDETERMINATE — `;
    // [label, args, cache, the refusal's first words]
    const refused: Array<[string, string[], string, string]> = [
      ['parity --out', ['parity', '--coins', 'AAA', '--out', uOut], cache, `${tok('PARITY_')}--out ${uOut} resolves under the repository `],
      ['agreement --out', ['agreement', '--rows', join(cache, 'rows.txt'), '--out', uOut], cache, `${tok('AGREEMENT_')}--out ${uOut} resolves under the repository `],
      ['rho --out', ['rho', '--run', run, '--jobs', '2', '--out', uOut], cache, `${tok('RHO_')}--out ${uOut} resolves under the repository `],
      ['rho --run', ['rho', '--run', uRun, '--jobs', '2', '--out', join(cache, 'r.json')], cache, `${tok('RHO_')}--run ${uRun} resolves under the repository `],
      ['rho default --run', ['rho', '--jobs', '2', '--out', join(cache, 'r.json')], uCache, `${tok('RHO_')}--run (default) ${join(uCache, 'run')} resolves under the repository `],
      ['read --out', ['read', '--run', run, '--jobs', '2', '--out', uOut], cache, `${tok('')}--out ${uOut} resolves under the repository `],
      ['read --run', ['read', '--run', uRun, '--jobs', '2', '--out', join(cache, 'o.json')], cache, `${tok('')}--run ${uRun} resolves under the repository `],
      ['read default --run', ['read', '--jobs', '2', '--out', join(cache, 'o.json')], uCache, `${tok('')}--run (default) ${join(uCache, 'run')} resolves under the repository `],
      ['skeleton --run', ['skeleton', '--run', uRun, '--jobs', '2'], cache, `${tok('SKELETON_')}--run ${uRun} resolves under the repository `],
      ['skeleton default --run', ['skeleton', '--jobs', '2'], uCache, `${tok('SKELETON_')}--run (default) ${join(uCache, 'run')} resolves under the repository `],
      ['cells --run', ['cells', '--run', uRun, '--jobs', '2'], cache, `${tok('CELLS_')}--run ${uRun} resolves under the repository `],
      ['cells default --run', ['cells', '--jobs', '2'], uCache, `${tok('CELLS_')}--run (default) ${join(uCache, 'run')} resolves under the repository `],
      ['cells default --run, check venue', ['cells', '--venue', 'BYBIT', '--jobs', '2'], uCache, `${tok('CELLS_')}--run (default) ${join(uCache, 'run-BYBIT')} resolves under the repository `],
    ];
    const shards = (['skeleton', 'rho', 'cells', 'read'] as const).map((p): [string, string[], string] =>
      [`${p}-shard --run`, [`${p}-shard`, '--run', uRun, '--shard', '0', '--of', '1', '--hold', String(HOLDS_H[0])], `SHARD_REFUSED — ${p} shard 0: --run ${uRun} resolves under the repository `]);
    const notRefused: Array<[string, string[], string, string]> = [
      ['parity --out outside: written', ['parity', '--coins', 'AAA', '--out', join(cache, 'p.json')], tok('PARITY_'), join(cache, 'p.json')],
      ['agreement --out outside: written', ['agreement', '--rows', join(cache, 'rows.txt'), '--out', join(cache, 'a.json')], tok('AGREEMENT_'), join(cache, 'a.json')],
      ['rho outside', ['rho', '--run', run, '--jobs', '2', '--out', join(cache, 'r.json')], tok('RHO_'), ''],
      ['read outside', ['read', '--run', run, '--jobs', '2', '--out', join(cache, 'o.json')], tok(''), ''],
      ['skeleton outside', ['skeleton', '--run', run, '--jobs', '2'], tok('SKELETON_'), ''],
      ['cells outside', ['cells', '--run', run, '--jobs', '2'], tok('CELLS_'), ''],
    ];
    const [r1, r2, r3] = await Promise.all([
      pooled(refused, 4, ([, a, c]) => cli(a, c)),
      pooled(shards, 2, ([, a]) => cli(a, cache)),
      pooled(notRefused, 2, ([, a]) => cli(a, cache)),
    ]);
    refused.forEach(([label, , , want], i) => {
      expect(r1[i].out.split('\n').pop()!.slice(0, want.length), label).toBe(want);
      expect(r1[i].code, label).toBe(3);
    });
    shards.forEach(([label, , want], i) => {
      expect(r2[i].err, label).toContain(want);
      expect(r2[i].code, label).not.toBe(0);
    });
    notRefused.forEach(([label, , token, written], i) => {
      expect(r3[i].out, label).not.toContain('resolves under the repository');
      expect(r3[i].out.split('\n').pop()!.startsWith(token), label).toBe(true);
      if (written) expect(existsSync(written), label).toBe(true);
    });
    expect(existsSync(probe)).toBe(false);
  });
});
