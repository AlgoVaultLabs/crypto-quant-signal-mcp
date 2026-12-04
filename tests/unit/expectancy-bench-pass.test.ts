// AOE-EXPECTANCY-BENCH-W1 review-1 F1–F3 — what a pass may reuse, and the read's refusals (synthetic panel, no archive).
//   F1 pass manifests {jobs, HEAD, panel sha, REGISTERED.path}; per-cell coverage; the skeleton sha recomputed from the
//   per-coin files · F2 a clean tracked tree · F3 the ρ̂ file is the spot window's, and the registered one.
import { describe, it, expect, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beginPass, cellsProvenance, MANIFEST, notReadOf, openPass, panelSha, PASS_INPUTS, readPass, readPreflight, rhoArgRefusal, sha256Hex, type Exec, type PassCtx, type PassManifest } from '../../src/scripts/expectancy/bench/bench-pass.js';
import { skeletonLines, skeletonSha, type CoinSkeleton } from '../../src/scripts/expectancy/bench/bench-read.js';
import { REGISTERED, RHO_WINDOW, type Registered } from '../../src/scripts/expectancy/bench/bench-spec.js';
import { BRACKET_MENU } from '../../src/scripts/expectancy/brackets.js';
import { HOLDS_H } from '../../src/scripts/regime-diag/diag-spec.js';

const MIN = 60_000;
const dirs: string[] = [];
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

/** A git stand-in: HEAD, ancestry of origin/main, and the tracked tree's status. */
const gitAt = (head: string, o: { ancestor?: boolean; dirty?: boolean } = {}): Exec => (_cmd, args) => {
  if (args.includes('rev-parse')) return `${head}\n`;
  if (args.includes('merge-base')) { if (o.ancestor === false) throw new Error('exit 1'); return ''; }
  if (args.includes('status')) return o.dirty ? ' M src/scripts/expectancy/bench/bench-spec.ts\n' : '';
  throw new Error(`unexpected git ${args.join(' ')}`);
};

describe('F1 the pass manifest — reuse only on a match, never a wipe', () => {
  const want: PassManifest = { jobs: 3, head: 'a'.repeat(40), panelSha: 'p'.repeat(64), registration: 'audits/x.md' };
  it('an absent or empty pass dir gets the manifest and runs fresh', () => {
    const d = join(tmp('pass-'), 'read');
    expect(openPass(d, want).refuse).toBeNull();
    expect(JSON.parse(readFileSync(join(d, MANIFEST), 'utf8'))).toEqual(want);
  });
  it('the same manifest reuses the dir', () => {
    const d = join(tmp('pass-'), 'read');
    openPass(d, want);
    writeFileSync(join(d, 'x'), '1');
    expect(openPass(d, { ...want }).refuse).toBeNull();
  });
  it('a different jobs, HEAD, panel or registration refuses, and leaves every file in place', () => {
    for (const k of ['jobs', 'head', 'panelSha', 'registration'] as const) {
      const d = join(tmp('pass-'), 'read');
      openPass(d, want);
      writeFileSync(join(d, 'drops.0.json'), '{}');
      const other = { ...want, [k]: k === 'jobs' ? 2 : 'z' } as PassManifest;
      expect(openPass(d, other).refuse).toMatch(new RegExp(`manifest differs on ${k}`));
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
  const coins = ['AAA', 'BBB', 'CCC'];
  const cell = '1h|long|S2@4h', file = '1h_long_S2_4h';
  const t0 = Date.UTC(2021, 0, 1);
  const callsOf = (ci: number): Array<[number, 0 | 1, number]> => Array.from({ length: 4 }, (_, j) => [j * 1440 * 7 + ci * 60, 0, 70]);
  const every1h = BRACKET_MENU.flatMap((b) => ['long', 'short'].map((s) => `1h|${s}|${b.id}`));
  /** A read pass completed at `jobs` under HEAD `head` on `venue`: per coin 4 long calls at 1h, the first dropped, three
   *  simulated. Every 1h cell but `cell` is UNDERPOWERED: on BINANCE by REGISTERED, on a check venue by its cells file. */
  function synth(jobs: number, head: string, venue = 'BINANCE'): { run: string; R: Registered; sks: CoinSkeleton[]; panel: string; cells: string } {
    const run = tmp('bench-read-');
    const panel = join(run, 'panel.txt');
    writeFileSync(panel, `${coins.join('\n')}\n`);
    const sks: CoinSkeleton[] = coins.map((coin, ci) => ({ venue, coin, t0Ms: t0, tfs: { '1h': { decisions: 100, refused: [], calls: callsOf(ci) } } }));
    mkdirSync(join(run, 'skeleton'), { recursive: true });
    for (const sk of sks) writeFileSync(join(run, 'skeleton', `${sk.coin}.json`), JSON.stringify(sk));
    const sha = skeletonSha(skeletonLines(sks)), pin = { panel: sha256Hex(readFileSync(panel)), pairs: 'q'.repeat(64) };
    const R = { path: 'audits/x.md', m: 1, seed: 'T', B: 50, minNEff: 1, slippagePct: { BINANCE: 0.05, BYBIT: 0.05 }, skeletonSha: venue === 'BINANCE' ? sha : 'r'.repeat(64), deltaR: 0.1,
      underpowered: every1h.filter((k) => k !== cell), rhoSha256: 'f'.repeat(64), inputs: { BINANCE: pin, BYBIT: pin } } as Registered;
    const cells = join(run, 'cells.json');
    writeFileSync(cells, JSON.stringify({ provenance: { venue, skeletonSha: sha, head, registration: R.path }, cells: every1h.map((k) => ({ cell: k, underpowered: k !== cell })) }));
    mkdirSync(join(run, 'read'), { recursive: true });
    writeFileSync(join(run, 'read', MANIFEST), JSON.stringify({ jobs, head, panelSha: panelSha(coins), registration: R.path }));
    for (const hold of HOLDS_H) {
      const dir = join(run, 'read', String(hold));
      mkdirSync(dir, { recursive: true });
      for (let i = 0; i < jobs; i++) {
        const mine = coins.map((_, ci) => ci).filter((ci) => ci % jobs === i);
        const drops = hold === 4 && mine.length > 0 ? { [cell]: { no_entry_price: mine.length } } : {};
        writeFileSync(join(dir, `drops.${i}.json`), JSON.stringify(drops));
        if (hold !== 4 || mine.length === 0) continue;
        const recs: number[] = [];
        for (const ci of mine) for (const [m] of callsOf(ci).slice(1)) for (const arm of [0, 1]) recs.push(arm, 0, 1, Number.NaN, 0, t0 + (m + arm) * MIN, ci);
        writeFileSync(join(dir, `${file}.${i}.bin`), Buffer.from(Float64Array.from(recs).buffer));
      }
    }
    return { run, R, sks, panel, cells };
  }
  const go = async (run: string, R: Registered, jobs: number, exec: Exec, venue = 'BINANCE', cellsFile?: string): Promise<{ code: number; last: string }> => {
    const lines: string[] = [];
    const code = await readPass({ R, repo: '/repo', run, jobs, venue, panelFile: join(run, 'panel.txt'), cellsFile, shardArgs: [], out: join(run, 'out.json') },
      { exec, runShards: async () => { throw new Error('no shard may run here'); }, log: (l) => lines.push(l) });
    return { code, last: lines[lines.length - 1] ?? '' };
  };

  it('a complete pass at jobs=3, read at jobs=3 under the same HEAD → READ', async () => {
    const { run, R } = synth(3, 'h1');
    const r = await go(run, R, 3, gitAt('h1'));
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=READ/);
    expect(r.code).toBe(0);
    const out = JSON.parse(readFileSync(join(run, 'out.json'), 'utf8'));
    expect(out.skeletonSha).toBe(R.skeletonSha);
    expect(out.rows.find((x: { cell: string }) => x.cell === cell).n).toBe(9);
  });
  it('a pass completed at jobs=3, read at jobs=2 → INDETERMINATE (manifest jobs), nothing wiped', async () => {
    const { run, R } = synth(3, 'h1');
    const r = await go(run, R, 2, gitAt('h1'));
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — .*manifest differs on jobs/);
    expect(r.code).toBe(3);
    expect(existsSync(join(run, 'read', '4', 'drops.2.json'))).toBe(true);
  });
  it('the manifest HEAD differs from the checkout HEAD → INDETERMINATE', async () => {
    const { run, R } = synth(3, 'h1');
    const r = await go(run, R, 3, gitAt('h2'));
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — .*manifest differs on head/);
  });
  it('shard outputs with no manifest → INDETERMINATE, not wiped', async () => {
    const { run, R } = synth(3, 'h1');
    rmSync(join(run, 'read', MANIFEST));
    const r = await go(run, R, 3, gitAt('h1'));
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — .*no pass manifest/);
    expect(existsSync(join(run, 'read', '4', `${file}.0.bin`))).toBe(true);
  });
  it('a read cell whose call records + drops miss a skeleton call → INDETERMINATE (coverage)', async () => {
    const { run, R } = synth(3, 'h1');
    const f = join(run, 'read', '4', `${file}.1.bin`);
    const b = readFileSync(f);
    writeFileSync(f, b.subarray(0, b.length - 2 * 7 * 8));
    const r = await go(run, R, 3, gitAt('h1'));
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — coverage: 1h\|long\|S2@4h/);
  });
  it('the skeleton sha is recomputed from the per-coin files, never read from skeleton.json', async () => {
    const { run, R, sks } = synth(3, 'h1');
    writeFileSync(join(run, 'skeleton.json'), JSON.stringify({ sha256: R.skeletonSha }));
    const sk = { ...sks[0], tfs: { '1h': { ...sks[0].tfs['1h'], calls: [...sks[0].tfs['1h'].calls, [50_000, 1, 70]] } } };
    writeFileSync(join(run, 'skeleton', 'AAA.json'), JSON.stringify(sk));
    const r = await go(run, R, 3, gitAt('h1'));
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — skeleton sha256 /);
  });
  it('F2: a tracked change in the checkout → INDETERMINATE, before any pass dir is opened', async () => {
    const { run, R } = synth(3, 'h1');
    const r = await go(run, R, 3, gitAt('h1', { dirty: true }));
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — the working tree has tracked changes/);
    expect(readPreflight('/repo', gitAt('h1', { dirty: true })).refuse).toMatch(/tracked changes/);
    expect(readPreflight('/repo', gitAt('h1')).refuse).toBeNull();
  });
  it('HEAD not an ancestor of origin/main → INDETERMINATE', async () => {
    const { run, R } = synth(3, 'h1');
    const r = await go(run, R, 3, gitAt('h1', { ancestor: false }));
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — HEAD h1 is not an ancestor of origin\/main/);
  });

  // review-2 F1: a check venue reads only the cells its OWN cells pass cleared.
  it('check venue: its own cells pass (venue, skeleton sha, HEAD, registration; every read cell listed) → READ', async () => {
    const { run, R, cells } = synth(3, 'h1', 'BYBIT');
    const r = await go(run, R, 3, gitAt('h1'), 'BYBIT', cells);
    expect(r.last).toMatch(/^EXPECTANCY_BENCH_VERDICT=READ — BYBIT/);
  });
  it('check venue: a cells input that names another venue → INDETERMINATE', async () => {
    const { run, R, cells } = synth(3, 'h1', 'BYBIT');
    const j = JSON.parse(readFileSync(cells, 'utf8')); j.provenance.venue = 'BINANCE'; writeFileSync(cells, JSON.stringify(j));
    expect((await go(run, R, 3, gitAt('h1'), 'BYBIT', cells)).last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — cells .*venue "BINANCE" ≠ "BYBIT"/);
  });
  it('check venue: a cells input with another skeleton sha → INDETERMINATE', async () => {
    const { run, R, cells } = synth(3, 'h1', 'BYBIT');
    const j = JSON.parse(readFileSync(cells, 'utf8')); j.provenance.skeletonSha = 'd'.repeat(64); writeFileSync(cells, JSON.stringify(j));
    expect((await go(run, R, 3, gitAt('h1'), 'BYBIT', cells)).last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — cells .*skeletonSha/);
  });
  it('check venue: a cells input from another HEAD, or with no provenance (the Binance cells.json) → INDETERMINATE', async () => {
    const { run, R, cells } = synth(3, 'h1', 'BYBIT');
    const j = JSON.parse(readFileSync(cells, 'utf8'));
    writeFileSync(cells, JSON.stringify({ ...j, provenance: { ...j.provenance, head: 'h0' } }));
    expect((await go(run, R, 3, gitAt('h1'), 'BYBIT', cells)).last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — cells .*head/);
    writeFileSync(cells, JSON.stringify({ cells: j.cells }));
    expect((await go(run, R, 3, gitAt('h1'), 'BYBIT', cells)).last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — cells .*no provenance/);
  });
  it('check venue: a cells input that omits a cell the read would read → INDETERMINATE (never read as powered)', async () => {
    const { run, R, cells } = synth(3, 'h1', 'BYBIT');
    const j = JSON.parse(readFileSync(cells, 'utf8'));
    j.cells = j.cells.filter((c: { cell: string }) => c.cell !== '1h|short|S1@0.5h'); writeFileSync(cells, JSON.stringify(j));
    expect((await go(run, R, 3, gitAt('h1'), 'BYBIT', cells)).last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — cells .*not listed.*1h\|short\|S1@0\.5h/);
  });
  it('check venue with no --cells input → INDETERMINATE', async () => {
    const { run, R } = synth(3, 'h1', 'BYBIT');
    expect((await go(run, R, 3, gitAt('h1'), 'BYBIT')).last).toMatch(/^EXPECTANCY_BENCH_VERDICT=INDETERMINATE — cells: a check venue reads its own cells pass/);
  });
});

describe('review-2 F1 the generator — every consumed pass output through one check (PASS_INPUTS, beginPass)', () => {
  const coins = ['AAA', 'BBB'];
  const setup = (o: { skeletons?: number; calls?: number } = {}): { run: string; panel: string; pairs: string; R: Registered } => {
    const run = tmp('bench-begin-'), panel = join(run, 'panel.txt'), pairs = join(run, 'pairs.txt');
    writeFileSync(panel, `${coins.join('\n')}\n`); writeFileSync(pairs, 'AAA|1h|3\n');
    mkdirSync(join(run, 'skeleton'), { recursive: true });
    coins.slice(0, o.skeletons ?? coins.length).forEach((coin) => writeFileSync(join(run, 'skeleton', `${coin}.json`), JSON.stringify({ venue: 'BYBIT', coin, t0Ms: 0, tfs: { '1h': { decisions: 5, refused: [], calls: Array.from({ length: o.calls ?? 2 }, (_, j) => [j * 60, 0, 70]) } } })));
    const R = { path: 'audits/x.md', inputs: { BYBIT: { panel: sha256Hex(readFileSync(panel)), pairs: sha256Hex(readFileSync(pairs)) } }, rhoSha256: 'f'.repeat(64), skeletonSha: 'r'.repeat(64), underpowered: [] } as unknown as Registered;
    return { run, panel, pairs, R };
  };
  const ctx = (s: ReturnType<typeof setup>, pass: keyof typeof PASS_INPUTS, extra: Partial<PassCtx> = {}): PassCtx =>
    ({ pass, venue: 'BYBIT', run: s.run, jobs: 2, head: 'h1', panelFile: s.panel, pairsFile: s.pairs, R: s.R, dir: join(s.run, pass), ...extra });
  it('PASS_INPUTS names every consumed input: the panel everywhere, pairs for the skeleton, the skeleton and ρ̂ for cells, the skeleton and cells for the read', () => {
    expect(PASS_INPUTS).toEqual({ skeleton: ['panel', 'pairs'], rho: ['panel'], cells: ['panel', 'skeleton', 'rho'], read: ['panel', 'skeleton', 'cells'] });
  });
  it('(a) cells on a panel with no skeleton files → INDETERMINATE, and no manifest is written', () => {
    const s = setup({ skeletons: 0 });
    expect(beginPass(ctx(s, 'cells', { rhoArg: '0.1' })).refuse).toMatch(/^skeleton: 2 panel coin\(s\) have no per-coin file/);
    expect(existsSync(join(s.run, 'cells', MANIFEST))).toBe(false);
  });
  it('cells on a skeleton missing a panel coin, or with no call at all → INDETERMINATE', () => {
    expect(beginPass(ctx(setup({ skeletons: 1 }), 'cells', { rhoArg: '0.1' })).refuse).toMatch(/^skeleton: 1 panel coin\(s\) have no per-coin file .*BBB/);
    expect(beginPass(ctx(setup({ calls: 0 }), 'cells', { rhoArg: '0.1' })).refuse).toMatch(/^skeleton: empty — no call/);
  });
  it('a skeleton file of another venue → INDETERMINATE', () => {
    const s = setup();
    expect(beginPass(ctx(s, 'cells', { rhoArg: '0.1', venue: 'BINANCE', R: { ...s.R, inputs: { BINANCE: (s.R as unknown as { inputs: { BYBIT: unknown } }).inputs.BYBIT } } as unknown as Registered })).refuse).toMatch(/^skeleton: .*venue BYBIT/);
  });
  it('the panel and pairs files must be the registered ones; a venue with none registered is refused', () => {
    const s = setup();
    writeFileSync(s.panel, 'AAA\nBBB\nCCC\n');
    expect(beginPass(ctx(s, 'rho')).refuse).toMatch(/^panel .*sha256 .* ≠ registered/);
    expect(beginPass(ctx(setup(), 'rho', { venue: 'OKX' })).refuse).toMatch(/^panel: no registered panel for OKX/);
    const t = setup(); writeFileSync(t.pairs, 'AAA|4h|1\n');
    expect(beginPass(ctx(t, 'skeleton')).refuse).toMatch(/^pairs .*sha256 .* ≠ registered/);
  });
  it('the cells pass routes its ρ̂ through the same check', () => {
    const s = setup();
    expect(beginPass(ctx(s, 'cells', { rhoArg: '0.1' })).refuse).toMatch(/the registered ρ̂ file is required/);
  });
  it('valid inputs, then the pass dir: shard outputs without a manifest are refused; a fresh dir gets one', () => {
    const s = setup(), dir = join(s.run, 'rho-pass');
    mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, '0.json'), '[]');
    expect(beginPass(ctx(s, 'rho', { dir })).refuse).toMatch(/no pass manifest/);
    const fresh = beginPass(ctx(s, 'rho', { dir: join(s.run, 'rho-fresh') }));
    expect(fresh.refuse).toBeNull();
    expect(fresh.coins).toEqual(coins);
    expect(JSON.parse(readFileSync(join(s.run, 'rho-fresh', MANIFEST), 'utf8'))).toEqual({ jobs: 2, head: 'h1', panelSha: panelSha(coins), registration: 'audits/x.md' });
  });
  it('the provenance a cells pass writes is the one a read accepts', () => {
    const s = setup(), cells = join(s.run, 'cells.json');
    const sks = coins.map((coin) => JSON.parse(readFileSync(join(s.run, 'skeleton', `${coin}.json`), 'utf8')) as CoinSkeleton);
    const prov = cellsProvenance({ venue: 'BYBIT', head: 'h1', R: s.R }, skeletonSha(skeletonLines(sks)));
    expect(prov).toEqual({ venue: 'BYBIT', skeletonSha: skeletonSha(skeletonLines(sks)), head: 'h1', registration: 'audits/x.md' });
    const all = BRACKET_MENU.flatMap((br) => ['long', 'short'].map((side) => `1h|${side}|${br.id}`));
    writeFileSync(cells, JSON.stringify({ provenance: prov, cells: all.map((cell) => (cell.endsWith('S1@0.5h') ? { cell } : { cell, underpowered: false })) }));
    const b = beginPass(ctx(s, 'read', { cellsFile: cells, dir: join(s.run, 'read') }));
    expect(b.refuse).toBeNull();
    // A listed cell with no `underpowered: false` is not cleared: it is not read.
    expect([...b.under!].sort()).toEqual(['1h|long|S1@0.5h', '1h|short|S1@0.5h']);
    expect(notReadOf(s.R, 'BYBIT', cells)('1h|long|S1@0.5h')).toBe(true);
    expect(notReadOf(s.R, 'BYBIT', cells)('1h|long|S2@4h')).toBe(false);
    expect(notReadOf(s.R, 'BYBIT', cells)('4h|long|S2@4h')).toBe(true);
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
    const { f, sha } = put(spot);
    expect(rhoArgRefusal(f, { rhoSha256: 'e'.repeat(64) })).toMatch(/sha256 .* ≠ registered/);
    expect(rhoArgRefusal(f, { rhoSha256: sha })).toBeNull();
    expect(rhoArgRefusal(f, null)).toBeNull();
    expect(rhoArgRefusal('0.05', { rhoSha256: sha })).toMatch(/registered ρ̂ file is required/);
    expect(rhoArgRefusal('0.05', null)).toBeNull();
  });
  it('REGISTERED pins the R0 panel and pairs files per venue, and the registration names each', () => {
    const md = readFileSync(join(__dirname, '..', '..', REGISTERED!.path), 'utf8');
    expect(Object.keys(REGISTERED!.inputs).sort()).toEqual(['BINANCE', 'BYBIT']);
    for (const v of Object.values(REGISTERED!.inputs)) for (const sha of [v.panel, v.pairs]) { expect(sha).toMatch(/^[0-9a-f]{64}$/); expect(md).toContain(`\`${sha}\``); }
  });
  it('REGISTERED carries the registered ρ̂ output\'s sha256, and the registration names it', () => {
    expect(REGISTERED!.rhoSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(join(__dirname, '..', '..', REGISTERED!.path), 'utf8')).toContain(`\`${REGISTERED!.rhoSha256}\``);
  });
});

describe('F1 the CLI passes open their dir through beginPass (skeleton, rho, cells)', () => {
  const ROOT = join(__dirname, '..', '..');
  const cli = (args: string[], cache: string): string =>
    spawnSync(join(ROOT, 'node_modules', '.bin', 'tsx'), [join(ROOT, 'src/scripts/expectancy/bench/bench-run.ts'), ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, EXPECTANCY_BENCH_CACHE: cache } }).stdout.trim().split('\n').pop() ?? '';
  it('an unregistered panel is refused INDETERMINATE by each pass before its pass dir is opened', { timeout: 120_000 }, () => {
    const cache = tmp('bench-cli-'), run = join(cache, 'run'), panel = join(cache, 'panel.txt');
    writeFileSync(panel, 'AAA\n');
    const common = ['--run', run, '--jobs', '2', '--panel', panel];
    expect(cli(['skeleton', ...common], cache)).toMatch(/^EXPECTANCY_BENCH_SKELETON_VERDICT=INDETERMINATE — panel .*≠ registered/);
    expect(cli(['rho', ...common, '--seed', 'S', '--slippage', '0.05', '--k', '4', '--out', join(cache, 'r.json')], cache)).toMatch(/^EXPECTANCY_BENCH_RHO_VERDICT=INDETERMINATE — panel .*≠ registered/);
    expect(cli(['cells', ...common, '--rho', '0.1', '--seed', 'S', '--slippage', '0.05', '--out', join(cache, 'c.json')], cache)).toMatch(/^EXPECTANCY_BENCH_CELLS_VERDICT=INDETERMINATE — panel .*≠ registered/);
    expect(existsSync(run)).toBe(false);
  });
});
