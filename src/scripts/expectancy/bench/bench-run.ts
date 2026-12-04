// expectancy/bench/bench-run.ts — AOE-EXPECTANCY-BENCH-W1: the bench's one command.
//
//   npx tsx src/scripts/expectancy/bench/bench-run.ts throughput --coin BTC --month 2024-03
//   npx tsx src/scripts/expectancy/bench/bench-run.ts parity --n 20 --seed S --out FILE
//   npx tsx src/scripts/expectancy/bench/bench-run.ts agreement --rows FILE --out FILE
//   npx tsx src/scripts/expectancy/bench/bench-run.ts skeleton --jobs N [--run DIR]                 (CH2, no outcome)
//   npx tsx src/scripts/expectancy/bench/bench-run.ts cells --jobs N --rho R [--run DIR] --out FILE (CH2, no outcome)
//   npx tsx src/scripts/expectancy/bench/bench-run.ts read --jobs N [--run DIR] --out FILE          (CH3, the read)
//
// Every mode sets the served flags by name first (bench-spec.ts `applyServedFlags`). Archives come from the cache
// (bench-archive.ts `cacheRoot`); outputs go where --out says, never into the repository (the caller names a vault or
// cache path). The served (coin, tf) set is the R0 probe's `pairs.txt` in the cache root (`coin|tf|n`, signals stamps).
import fs from 'node:fs';
import path from 'node:path';
import { rngFor } from '../../regime-diag/rng.js';
import { cacheRoot, loadCoin, type CoinData } from './bench-archive.js';
import { compareInputs, digestOf, restInputsAt, type ParityField, type ParityRecord } from './bench-parity.js';
import { scoreDecision } from './bench-score.js';
import { applyServedFlags, dayGrid, gridOf, DAY_MS, MIN_MS, REGISTERED, VENUE } from './bench-spec.js';
import {
  bracketsOfHold, cellEntriesOfCoin, coinCtx, decisionMinutes, isCall, loadCorpusCoin, readOfCoin, readSkeleton, runDir, runShards,
  servedPairs, shardOf, skeletonDir, skeletonLines, skeletonOfCoin, skeletonSha, sortRecords, SIDES, tradesOf, writeJson, type CellEntries, type CoinSkeleton,
} from './bench-read.js';
import { entriesOf, mOf, powerOf } from './bench-power.js';
import type { TradeSide } from '../expectancy.js';
import { ALPHA, HOLDS_H } from '../../regime-diag/diag-spec.js';
import { CLUSTER_EDGE_CONTRACT } from '../../dwr-cluster-edge.js';
import { netE, versusBaseline } from '../expectancy.js';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { inputsAt, sigma1hAt, tfBars, type TfBars } from './bench-window.js';
import { BRACKET_MENU } from '../brackets.js';
import { aggregate } from '../../regime-diag/archive.js';
import { FUNDING_ADJUST } from '../../../lib/scorer-input-codes.js';
import { barriersOf, eligibility, pathIndex, spansBoth } from './bench-sim.js';

export const arg = (k: string, argv: readonly string[] = process.argv): string | undefined => { const i = argv.indexOf(k); return i > 0 ? argv[i + 1] : undefined; };
const passPanel = (): string[] => (arg('--panel') ? ['--panel', arg('--panel')!] : []);
const pairsFile = (): string => path.join(cacheRoot(), 'pairs.txt');
const panelCoins = (): string[] => fs.readFileSync(arg('--panel') ?? path.join(cacheRoot(), 'panel.txt'), 'utf8').split('\n').map((l) => l.split('|')[0].trim()).filter(Boolean);

function throughput(): number {
  const coin = arg('--coin') ?? 'BTC', month = arg('--month') ?? '2024-03';
  const from = Date.parse(`${month}-01T00:00:00Z`);
  const to = Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1);
  const t0 = Date.now();
  const cd = loadCoin(coin, to);
  if (cd === null) { console.log(`EXPECTANCY_BENCH_VERDICT=INDETERMINATE — no archive for ${coin}`); return 3; }
  const tLoad = Date.now() - t0;
  const tfs = servedPairs(pairsFile()).get(coin) ?? [];
  const rows: string[] = [];
  let total = 0, totalMs = 0, totalCalls = 0, simMs = 0, sims = 0, sigmaMs = 0;
  const px = pathIndex(cd.grid), h1 = aggregate(cd.grid, 60);
  for (const tf of tfs) {
    const s = Date.now();
    const tb = tfBars(cd.grid, tf);
    const ms = decisionMinutes(cd, tf, from, to);
    let calls = 0, scored = 0;
    const callMs: Array<[number, 'long' | 'short']> = [];
    for (const m of ms) { const d = scoreDecision(inputsAt(cd, tb, m)); if (d) scored++; if (isCall(d)) { calls++; callMs.push([m, d.signal === 'BUY' ? 'long' : 'short']); } }
    const el = Date.now() - s;
    total += ms.length; totalMs += el; totalCalls += calls;
    const s2 = Date.now();
    const sig = callMs.map(([m]) => sigma1hAt(cd.grid, h1, m, coin));
    sigmaMs += Date.now() - s2;
    const s3 = Date.now();
    // availability and the both bound only: the throughput probe computes no outcome (PROCEDURE §1)
    callMs.forEach(([m, side], i) => { for (const br of BRACKET_MENU) { const b = barriersOf(br, sig[i]); if (b && eligibility(px, cd.funding, m, side, b, to + 4 * DAY_MS) === null) { spansBoth(px, m, b); sims++; } } });
    simMs += Date.now() - s3;
    rows.push(`${tf}\tdecisions=${ms.length}\tscored=${scored}\tcalls=${calls}\tms=${el}\tus/decision=${((el * 1000) / Math.max(1, ms.length)).toFixed(1)}`);
  }
  console.log(`SIM calls=${totalCalls} sims=${sims} sim_ms=${simMs} ns/sim=${((simMs * 1e6) / Math.max(1, sims)).toFixed(0)} sigma_ms=${sigmaMs} us/sigma=${((sigmaMs * 1000) / Math.max(1, totalCalls)).toFixed(1)}`);
  console.log(`coin=${coin} month=${month} load_ms=${tLoad} grid_minutes=${cd.grid.span.n} files=${JSON.stringify(cd.files)}`);
  for (const r of rows) console.log(r);
  console.log(`THROUGHPUT decisions=${total} score_ms=${totalMs} us/decision=${((totalMs * 1000) / Math.max(1, total)).toFixed(1)}`);
  return 0;
}

/** AC1.3: a seeded sample of (coin, tf, t) from the last whole month, archive-built vs REST-built, field for field. */
async function parity(): Promise<number> {
  const n = Number(arg('--n') ?? '20'), seed = arg('--seed') ?? 'AOE-EXPECTANCY-BENCH-W1|parity', out = arg('--out');
  const from = Date.parse(arg('--from') ?? '2026-11-01T00:00:00Z'), to = Date.parse(arg('--to') ?? '2026-12-01T00:00:00Z');
  const coins = (arg('--coins') ?? '').split(',').filter(Boolean);
  if (!out || coins.length === 0) { console.log('EXPECTANCY_BENCH_PARITY_VERDICT=INDETERMINATE — --out FILE and --coins A,B,… are required'); return 3; }
  const pairs = servedPairs(pairsFile());
  const rnd = rngFor(seed);
  const pool = coins.flatMap((c) => (pairs.get(c) ?? []).map((tf) => [c, tf] as const));
  const picks: Array<{ coin: string; tf: string; t: number }> = [];
  const seen = new Set<string>();
  while (picks.length < n && pool.length > 0) {
    const [coin, tf] = pool[Math.floor(rnd() * pool.length)];
    const offs = dayGrid(gridOf(tf)!);
    const day = from + Math.floor(rnd() * ((to - from) / DAY_MS)) * DAY_MS;
    const t = day + offs[Math.floor(rnd() * offs.length)] * MIN_MS;
    const k = `${coin}|${tf}|${t}`;
    if (seen.has(k)) continue;
    seen.add(k); picks.push({ coin, tf, t });
  }
  const samples: ParityRecord[] = [];
  const cache = new Map<string, CoinData>();
  const bars = new Map<string, TfBars>();
  let verdictDiffer = 0;
  for (const p of picks) {
    let cd = cache.get(p.coin);
    if (!cd) { const c = loadCoin(p.coin, to); if (!c) throw new Error(`no archive for ${p.coin}`); cache.clear(); bars.clear(); cache.set(p.coin, c); cd = c; }
    const bk = `${p.coin}|${p.tf}`;
    if (!bars.has(bk)) bars.set(bk, tfBars(cd.grid, p.tf));
    const m = (p.t - cd.grid.span.t0Ms) / MIN_MS;
    const ai = inputsAt(cd, bars.get(bk)!, m);
    const ri = await restInputsAt(p.coin, p.tf, p.t);
    const a = digestOf(ai), r = digestOf(ri);
    const differs = compareInputs(a, r);
    const benchUses: Partial<Record<ParityField, unknown>> = {};
    for (const f of differs) {
      benchUses[f] = f.startsWith('closedCandles') ? { count: a.closedCount, sha: a.closedOhlcSha } : f.startsWith('formingBar') ? a.forming : a[f as 'fundingRate'];
    }
    const da = scoreDecision(ai), dr = scoreDecision(ri);
    if (JSON.stringify([da?.signal, da?.confidence]) !== JSON.stringify([dr?.signal, dr?.confidence])) verdictDiffer++;
    samples.push({ coin: p.coin, timeframe: p.tf, nowMs: p.t, archive: a, rest: r, differs, benchUses });
    console.log(`${p.coin} ${p.tf} ${new Date(p.t).toISOString()} differs=[${differs.join(',')}] archive=${da?.signal}/${da?.confidence} rest=${dr?.signal}/${dr?.confidence}`);
  }
  const namedCauses: Record<string, string> = JSON.parse(arg('--causes-json') ?? '{}');
  fs.writeFileSync(out, `${JSON.stringify({ wave: 'AOE-EXPECTANCY-BENCH-W1', seed, from: new Date(from).toISOString(), to: new Date(to).toISOString(), recordedAt: new Date().toISOString(), namedCauses, samples }, null, 1)}\n`);
  const fields = new Map<string, number>();
  for (const s of samples) for (const f of s.differs) fields.set(f, (fields.get(f) ?? 0) + 1);
  console.log(`EXPECTANCY_BENCH_PARITY_VERDICT=${samples.length >= n ? 'PASS' : 'INDETERMINATE'} — samples=${samples.length} differing_fields=${JSON.stringify(Object.fromEntries(fields))} verdict_differs=${verdictDiffer}`);
  return samples.length >= n ? 0 : 3;
}

/** AC1.4: the bench against recorded live rows (verdict, confidence); every disagreement attributed to a named input. */
function agreement(): number {
  const rowsFile = arg('--rows'), out = arg('--out');
  if (!rowsFile || !out) { console.log('EXPECTANCY_BENCH_AGREEMENT_VERDICT=INDETERMINATE — --rows FILE and --out FILE are required'); return 3; }
  const cols = ['decided_at', 'coin', 'timeframe', 'signal', 'confidence', 'regime', 'rsi_score', 'ema_score', 'funding_score', 'oi_score', 'volume_score', 'raw0', 'funding_z', 'arm',
    'funding_delta', 'hurst_delta', 'squeeze_delta', 'funding_adjust_code', 'hurst_adjust_code', 'squeeze_adjust_code', 'rule_config_id'];
  const rows = fs.readFileSync(rowsFile, 'utf8').split('\n').filter(Boolean).map((l) => Object.fromEntries(l.split('|').map((v, i) => [cols[i], v])));
  const endMs = Date.parse(arg('--end') ?? '2026-12-01T00:00:00Z');
  const byCoin = new Map<string, typeof rows>();
  for (const r of rows) byCoin.set(r.coin, [...(byCoin.get(r.coin) ?? []), r]);
  const tally = { rows: rows.length, compared: 0, agree: 0, signalDiffers: 0, noArchive: 0, benchRefused: 0, sameConfigCompared: 0, sameConfigAgree: 0 };
  const cause = new Map<string, number>();
  const lines: string[] = [];
  for (const [coin, rs] of [...byCoin.entries()].sort()) {
    const cd = loadCoin(coin, endMs);
    if (cd === null) { tally.noArchive += rs.length; continue; }
    const bars = new Map<string, TfBars>();
    for (const r of rs) {
      const tf = r.timeframe;
      if (gridOf(tf) === null) { tally.noArchive++; continue; }
      if (!bars.has(tf)) bars.set(tf, tfBars(cd.grid, tf));
      const m = Math.floor((Number(r.decided_at) * 1000 - cd.grid.span.t0Ms) / MIN_MS);
      if (m < 1 || m >= cd.grid.span.n || !cd.grid.has[m - 1]) { tally.noArchive++; continue; }
      const d = scoreDecision(inputsAt(cd, bars.get(tf)!, m));
      if (d === null) { tally.benchRefused++; continue; }
      tally.compared++;
      const same = r.rule_config_id === d.ruleConfigId;
      if (same) tally.sameConfigCompared++;
      if (d.signal === r.signal && d.confidence === Number(r.confidence)) { tally.agree++; if (same) tally.sameConfigAgree++; continue; }
      // The first served stage that differs names the cause: the five scores (their inputs), then the M verdict's
      // adjustment stages in deriveVerdict's order (funding, hurst, squeeze), then the rule.
      const num = (x: string): number | null => (x === '' || x === undefined ? null : Number(x));
      const neq = (x: string, y: number): boolean => num(x) !== null && Math.abs((num(x) as number) - y) > 1e-9;
      const diff: string[] = [];
      if (neq(r.rsi_score, d.parts.rsi) || neq(r.ema_score, d.parts.ema)) diff.push('candles (rsi/ema score)');
      if (neq(r.volume_score, d.parts.volume)) diff.push('candles (volume score)');
      if (neq(r.funding_score, d.parts.funding)) diff.push('funding (settled rate vs the live running estimate)');
      if (neq(r.oi_score, d.parts.oi)) diff.push('openInterest / 24h change (oi score)');
      if (diff.length === 0 && neq(r.funding_delta, d.deltas.funding)) {
        const Z = FUNDING_ADJUST.BUY_PENALTY_Z | FUNDING_ADJUST.SELL_SOFTENING_Z | FUNDING_ADJUST.CONTRARIAN_BONUS_Z;
        diff.push((Number(r.funding_adjust_code) & Z) !== 0 || (d.codes.funding & FUNDING_ADJUST.Z_NULL_PATH) !== 0 ? 'fundingZ (no archive: null → the z-null path)' : 'funding adjustment (raw path: settled rate vs estimate)');
      }
      if (diff.length === 0 && neq(r.hurst_delta, d.deltas.hurst)) diff.push('candles (hurst adjustment)');
      if (diff.length === 0 && neq(r.squeeze_delta, d.deltas.squeeze)) diff.push('candles (squeeze adjustment)');
      if (diff.length === 0 && r.rule_config_id && r.rule_config_id !== d.ruleConfigId) diff.push('verdict-rule config (the row was served under an earlier registry config than the registration\'s)');
      if (diff.length === 0 && r.regime && r.regime !== d.regime) diff.push('candles (regime → verdict rule)');
      if (diff.length === 0) diff.push('unattributed: every recorded stage equal');
      if (d.signal !== r.signal) tally.signalDiffers++;
      const key = diff[0];
      cause.set(key, (cause.get(key) ?? 0) + 1);
      lines.push(`${r.decided_at}|${coin}|${tf}|${r.arm}|live=${r.signal}/${r.confidence}|bench=${d.signal}/${d.confidence}|${diff.join('; ')}`);
    }
  }
  const rate = tally.compared > 0 ? tally.agree / tally.compared : NaN;
  fs.writeFileSync(out, `${JSON.stringify({ tally, rate, causes: Object.fromEntries(cause), disagreements: lines }, null, 1)}\n`);
  console.log(`EXPECTANCY_BENCH_AGREEMENT_VERDICT=${tally.compared > 0 ? 'PASS' : 'INDETERMINATE'} — ${JSON.stringify(tally)} causes=${JSON.stringify(Object.fromEntries(cause))}`);
  return tally.compared > 0 ? 0 : 3;
}


// ── CH2: the skeleton (calls per stratum; no outcome) ────────────────────────────────────────────────────────────
async function skeleton(): Promise<number> {
  const run = runDir(arg('--run')), jobs = Number(arg('--jobs') ?? '10');
  await runShards('skeleton-shard', ['--run', run, ...passPanel()], jobs);
  const sks = panelCoins().map((c) => readSkeleton(run, c)).filter((x): x is CoinSkeleton => x !== null);
  const lines = skeletonLines(sks);
  const sha = skeletonSha(lines);
  const byTf: Record<string, { decisions: number; refused: number; long: number; short: number; coins: number }> = {};
  for (const sk of sks) for (const [tf, t] of Object.entries(sk.tfs)) {
    const r = (byTf[tf] ??= { decisions: 0, refused: 0, long: 0, short: 0, coins: 0 });
    r.decisions += t.decisions; r.refused += t.refused.length; r.coins++;
    for (const [, s] of t.calls) r[SIDES[s]]++;
  }
  writeJson(path.join(run, 'skeleton.json'), { sha256: sha, strata: lines.length, coins: sks.length, byTf });
  fs.writeFileSync(path.join(run, 'skeleton-lines.txt'), `${lines.join('\n')}\n`);
  console.log(`EXPECTANCY_BENCH_SKELETON_VERDICT=PASS — sha256=${sha} strata=${lines.length} coins=${sks.length} byTf=${JSON.stringify(byTf)}`);
  return 0;
}
function skeletonShard(): number {
  const run = runDir(arg('--run')), i = Number(arg('--shard')), n = Number(arg('--of'));
  const pairs = servedPairs(pairsFile());
  for (const coin of shardOf(panelCoins(), i, n)) {
    const f = path.join(skeletonDir(run), `${coin}.json`);
    if (fs.existsSync(f)) continue;
    const cd = loadCorpusCoin(coin);
    const sk: CoinSkeleton = cd === null ? { coin, t0Ms: 0, tfs: {} } : skeletonOfCoin(cd, pairs.get(coin) ?? []);
    writeJson(f, sk);
  }
  return 0;
}

// ── CH2: cells (eligible entries, strata, stops, the both bound), m and power (no outcome) ───────────────────────
function cellsShard(): number {
  const run = runDir(arg('--run')), i = Number(arg('--shard')), n = Number(arg('--of')), hold = Number(arg('--hold')), slip = Number(arg('--slippage'));
  const brs = bracketsOfHold(hold);
  const out: CellEntries[] = [];
  for (const coin of shardOf(panelCoins(), i, n)) {
    const sk = readSkeleton(run, coin);
    if (sk === null || Object.keys(sk.tfs).length === 0) continue;
    const cd = loadCorpusCoin(coin)!;
    const c = coinCtx(cd, sk, brs.some((b) => b.sigma));
    for (const tf of Object.keys(sk.tfs)) out.push(...cellEntriesOfCoin(c, tf, brs, slip));
  }
  writeJson(path.join(run, 'cells', `slip-${slip}`, String(hold), `${i}.json`), out);
  return 0;
}
async function cells(): Promise<number> {
  const run = runDir(arg('--run')), jobs = Number(arg('--jobs') ?? '10'), out = arg('--out');
  const rho = Number(arg('--rho') ?? 'NaN'), slip = Number(arg('--slippage') ?? 'NaN'), B = Number(arg('--B') ?? '2000'), seed = arg('--seed') ?? '';
  if (!out || !Number.isFinite(rho) || !Number.isFinite(slip) || seed === '') { console.log('EXPECTANCY_BENCH_CELLS_VERDICT=INDETERMINATE — --out, --rho, --slippage and --seed are required'); return 3; }
  type Merged = { tf: string; side: TradeSide; bracket: string; strata: Array<readonly [number, string, number]>; cSum: number; stopSum: number; drops: Partial<Record<string, number>>; spans: number };
  const merged = new Map<string, Merged>();
  for (const hold of HOLDS_H) {
    const dir = path.join(run, 'cells', `slip-${slip}`, String(hold));
    if (!shardsDone(dir, jobs, (i) => `${i}.json`)) await runShards('cells-shard', ['--run', run, '--hold', String(hold), '--slippage', String(slip), ...passPanel()], jobs);
    for (let i = 0; i < jobs; i++) {
      for (const ce of JSON.parse(fs.readFileSync(path.join(dir, `${i}.json`), 'utf8')) as CellEntries[]) {
        const k = `${ce.sk.tf}|${ce.sk.side}|${ce.sk.bracket}`;
        const g = merged.get(k) ?? { tf: ce.sk.tf, side: ce.sk.side, bracket: ce.sk.bracket, strata: [], cSum: 0, stopSum: 0, drops: {}, spans: 0 };
        for (const s of ce.sk.strata) g.strata.push(s);
        g.cSum += ce.sk.cSum; g.stopSum += ce.sk.stopSum; g.spans += ce.spans;
        for (const [d, v] of Object.entries(ce.drops)) g.drops[d] = (g.drops[d] ?? 0) + (v ?? 0);
        merged.set(k, g);
      }
    }
  }
  const all = [...merged.values()].sort((a, b) => (`${a.tf}|${a.side}|${a.bracket}` < `${b.tf}|${b.side}|${b.bracket}` ? -1 : 1));
  for (const c of all) c.strata.sort((x, y) => x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0));
  const span = new Map<string, [number, number]>();
  for (const c of all) { const s = span.get(c.bracket) ?? [0, 0]; s[0] += c.spans; s[1] += entriesOf(c); span.set(c.bracket, s); }
  const q = (b: string): number => { const s = span.get(b); return s && s[1] > 0 ? s[0] / s[1] : 0; };
  const { m, expected } = mOf(all, q);
  const minDays = CLUSTER_EDGE_CONTRACT.minClusters;
  const rows = all.map((c) => {
    const p = powerOf(c, { m, rho, B, seed, slippagePct: slip, minDays, deltaR: 0.1 });
    return { cell: `${c.tf}|${c.side}|${c.bracket}`, n: p.n, strata: p.strata, days: p.days, cMean: p.cMean, pStar: p.pStar, se: p.se, multiple: p.multiple, underpowered: !(p.multiple <= 1), drops: c.drops, reason: p.reason };
  });
  const qTable = Object.fromEntries([...span.entries()].sort().map(([b, s]) => [b, { spans: s[0], entries: s[1], q: s[1] > 0 ? s[0] / s[1] : 0 }]));
  writeJson(out, { m, expectedEmpty: expected, minDays, rho, slippagePct: slip, B, seed, qTable, cells: rows });
  const under = rows.filter((r) => r.underpowered).length;
  console.log(`EXPECTANCY_BENCH_CELLS_VERDICT=PASS — cells=${rows.length} m=${m} expected_empty=${expected.toExponential(3)} underpowered=${under}`);
  return 0;
}

// ── CH3: the read ────────────────────────────────────────────────────────────────────────────────────────────────
function readShard(): number {
  const R = REGISTERED;
  if (R === null) throw new Error('read-shard: no registration');
  const run = runDir(arg('--run')), i = Number(arg('--shard')), n = Number(arg('--of')), hold = Number(arg('--hold'));
  const brs = bracketsOfHold(hold), coins = panelCoins();
  const dir = path.join(run, 'read', String(hold));
  fs.mkdirSync(dir, { recursive: true });
  // A shard starts clean (its own files only) and appends coin by coin, so it holds one coin's records at a time.
  for (const f of fs.readdirSync(dir)) if (f.endsWith(`.${i}.bin`) || f === `drops.${i}.json`) fs.rmSync(path.join(dir, f));
  const drops = new Map<string, Record<string, number>>();
  coins.forEach((coin, ci) => {
    if (ci % n !== i) return;
    const sk = readSkeleton(run, coin);
    if (sk === null || Object.keys(sk.tfs).length === 0) return;
    const c = coinCtx(loadCorpusCoin(coin)!, sk, brs.some((b) => b.sigma));
    for (const tf of Object.keys(sk.tfs)) for (const br of brs) for (const side of SIDES) {
      const k = `${tf}|${side}|${br.id}`;
      if (R.underpowered.includes(k)) continue;
      const r = readOfCoin(c, ci, tf, br, side, R.m, R.seed);
      if (r.recs.length > 0) fs.appendFileSync(path.join(dir, `${k.replace(/[|@]/g, '_')}.${i}.bin`), Buffer.from(Float64Array.from(r.recs).buffer));
      const d = drops.get(k) ?? {}; for (const [x, v] of Object.entries(r.drops)) d[x] = (d[x] ?? 0) + (v ?? 0); drops.set(k, d);
    }
  });
  writeJson(path.join(dir, `drops.${i}.json`), Object.fromEntries(drops));
  return 0;
}
/** True when every shard of a pass wrote its completion file. */
const shardsDone = (dir: string, jobs: number, name: (i: number) => string): boolean => Array.from({ length: jobs }, (_, i) => fs.existsSync(path.join(dir, name(i)))).every(Boolean);
async function read(): Promise<number> {
  const R = REGISTERED, out = arg('--out');
  const ind = (why: string): number => { console.log(`EXPECTANCY_BENCH_VERDICT=INDETERMINATE — ${why}`); return 3; };
  if (R === null) return ind('no registration landed (bench-spec.ts REGISTERED is null)');
  if (!out) return ind('--out FILE is required');
  const repo = path.resolve(__dirname, '..', '..', '..', '..');
  const head = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  try { execFileSync('git', ['-C', repo, 'merge-base', '--is-ancestor', head, 'origin/main']); } catch { return ind(`HEAD ${head} is not an ancestor of origin/main`); }
  const run = runDir(arg('--run')), jobs = Number(arg('--jobs') ?? '10');
  if (!fs.existsSync(path.join(run, 'skeleton.json'))) await skeleton();
  const sk = JSON.parse(fs.readFileSync(path.join(run, 'skeleton.json'), 'utf8')) as { sha256: string; byTf: Record<string, unknown> };
  const tfs = Object.keys(sk.byTf).sort();
  if (sk.sha256 !== R.skeletonSha) return ind(`skeleton sha256 ${sk.sha256} ≠ registered ${R.skeletonSha}`);
  const coins = panelCoins(), minDays = CLUSTER_EDGE_CONTRACT.minClusters, slip = R.slippagePct[VENUE];
  const rows: Array<Record<string, unknown>> = [];
  const seedU32 = parseInt(crypto.createHash('sha256').update(`${R.seed}|boot`).digest('hex').slice(0, 8), 16);
  for (const hold of HOLDS_H) {
    const dir = path.join(run, 'read', String(hold));
    if (!shardsDone(dir, jobs, (i) => `drops.${i}.json`)) await runShards('read-shard', ['--run', run, '--hold', String(hold), ...passPanel()], jobs);
    const drops = Array.from({ length: jobs }, (_, i) => JSON.parse(fs.readFileSync(path.join(dir, `drops.${i}.json`), 'utf8')) as Record<string, Record<string, number>>);
    for (const tf of tfs) for (const br of bracketsOfHold(hold)) for (const side of SIDES) {
      const k = `${tf}|${side}|${br.id}`;
      if (R.underpowered.includes(k)) { rows.push({ cell: k, status: 'UNDERPOWERED' }); continue; }
      const parts: Float64Array[] = [];
      for (let i = 0; i < jobs; i++) { const f = path.join(dir, `${k.replace(/[|@]/g, '_')}.${i}.bin`); if (fs.existsSync(f)) { const b = fs.readFileSync(f); parts.push(new Float64Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))); } }
      const all = new Float64Array(parts.reduce((s, p) => s + p.length, 0));
      let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
      const recs = sortRecords(all);
      const cell = tradesOf(recs, 0, br, coins, side, slip), random = tradesOf(recs, 1, br, coins, side, slip);
      const d: Record<string, number> = {}; for (const x of drops) for (const [y, v] of Object.entries(x[k] ?? {})) d[y] = (d[y] ?? 0) + v;
      const v = versusBaseline(cell, random, { minNEff: R.minNEff, minDays, B: R.B, seed: seedU32 });
      const ne = netE(cell);
      rows.push({ cell: k, status: v.verdict, reason: v.reason, n: v.n, nEff: v.nEff, days: v.days, e: v.e, eRandom: v.eRandom, deltaE: v.deltaE, lbE: v.lbE, lbDeltaE: v.lbDeltaE, p: ne.p, k: ne.k, pStar: ne.pStar, cMean: ne.cMean, counts: ne.counts, drops: d });
    }
  }
  const readCells = rows.filter((r) => r.status === 'PASS' || r.status === 'FAIL').length;
  const counts = { read: readCells, UNDERPOWERED: rows.filter((r) => r.status === 'UNDERPOWERED').length, INDETERMINATE: rows.filter((r) => r.status === 'INDETERMINATE').length, PASS: rows.filter((r) => r.status === 'PASS').length };
  writeJson(out, { wave: 'AOE-EXPECTANCY-BENCH-W1', registration: R.path, head, skeletonSha: sk.sha256, K: readCells, Kalpha: readCells * ALPHA, alpha: ALPHA, counts, rows });
  console.log(`EXPECTANCY_BENCH_VERDICT=READ — BINANCE ${JSON.stringify(counts)} K=${readCells} K·α=${(readCells * ALPHA).toFixed(2)}`);
  return 0;
}

async function main(): Promise<number> {
  applyServedFlags();
  const mode = process.argv[2];
  if (mode === 'throughput') return throughput();
  if (mode === 'parity') return parity();
  if (mode === 'agreement') return agreement();
  if (mode === 'skeleton') return skeleton();
  if (mode === 'skeleton-shard') return skeletonShard();
  if (mode === 'cells') return cells();
  if (mode === 'cells-shard') return cellsShard();
  if (mode === 'read') return read();
  if (mode === 'read-shard') return readShard();
  console.log(`EXPECTANCY_BENCH_VERDICT=INDETERMINATE — unknown mode ${mode ?? '(none)'}`);
  return 3;
}

if (require.main === module) main().then((c) => process.exit(c), (e) => { console.log(`EXPECTANCY_BENCH_VERDICT=INDETERMINATE — ${e instanceof Error ? e.stack : String(e)}`); process.exit(3); });
