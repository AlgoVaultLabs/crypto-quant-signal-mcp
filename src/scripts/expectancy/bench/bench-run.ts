// expectancy/bench/bench-run.ts — AOE-EXPECTANCY-BENCH-W1: the bench's one command.
//
//   npx tsx src/scripts/expectancy/bench/bench-run.ts throughput --coin BTC --month 2024-03
//   npx tsx src/scripts/expectancy/bench/bench-run.ts parity --n 20 --seed S --out FILE
//   npx tsx src/scripts/expectancy/bench/bench-run.ts agreement --rows FILE --out FILE
//   npx tsx src/scripts/expectancy/bench/bench-run.ts skeleton --jobs N [--run DIR]                 (CH2, no outcome)
//   npx tsx src/scripts/expectancy/bench/bench-run.ts rho --jobs N --out FILE
//                                                    (CH2: ρ̂ on random entries, Binance spot 1 m of 2019; no call scored)
//   npx tsx src/scripts/expectancy/bench/bench-run.ts cells --jobs N [--run DIR]   (CH2: power per cell → <run>/cells.json)
//   npx tsx src/scripts/expectancy/bench/bench-run.ts read --jobs N [--run DIR] --out FILE          (CH3, the read)
//                                  [--sweep-records]   (each hold's record files removed once evaluated; default off)
//                                  [--lean-eval]       (each cell's random arm held out of the heap; needs node --expose-gc)
//   A check venue adds `--venue BYBIT` (its REST cache: `fetch-bybit --jobs N`; its panel and pairs files are
//   `panel-BYBIT.txt`, `pairs-BYBIT.txt`) and runs skeleton, cells and read in ONE run dir: the read takes that run's
//   own cells pass. OKX and BITGET have no source that reaches the corpus window (R0).
//
// AOE-EXPECTANCY-BENCH-W1-R2: every study setting comes from bench-spec.ts REGISTERED (bench-pass.ts `settingsOf`);
// a pass takes operational arguments only and refuses a setting given as one, by name. Every pass checks every input
// it consumes in one place (bench-pass.ts `beginPass`, `PASS_INPUTS`): the registered panel and pairs, the registered
// ρ̂, and a stamped pass output against the stamp it recomputes. It refuses on a dirty tracked tree, then opens its
// pass dir under {jobs, stamp} (bench-pass.ts `openPass`): shard outputs are reused only under the same manifest,
// never wiped; a mismatch is INDETERMINATE. Every output a pass writes carries its stamp.
// Every shard re-derives its pass dir's stamp from its own context before it reads anything (bench-pass.ts
// `beginShard`); a shard that refuses exits non-zero and its parent reports INDETERMINATE (`runShardsChecked`).
// Every mode sets the served flags by name first (bench-spec.ts `applyServedFlags`). Archives come from the cache
// (bench-archive.ts `cacheRoot`); outputs go where --out says, never into the repository (the caller names a vault or
// cache path). The served (coin, tf) set is the R0 probe's `pairs.txt` in the cache root (`coin|tf|n`, signals stamps).
import fs from 'node:fs';
import path from 'node:path';
import { rngFor } from '../../regime-diag/rng.js';
import { cacheRoot, loadCoin, loadSpotCoin, type CoinData } from './bench-archive.js';
import { compareInputs, digestOf, restInputsAt, type ParityField, type ParityRecord } from './bench-parity.js';
import { scoreDecision } from './bench-score.js';
import { applyServedFlags, dayGrid, gridOf, DAY_MS, MIN_MS, REGISTERED, RHO_WINDOW, T_DIAG_END_MS, VENUE } from './bench-spec.js';
import {
  bracketsOfHold, cellEntriesOfCoin, coinCtx, decisionMinutes, isCall, loadCorpusCoin, readOfCoin, readSkeleton, runDir, runShards,
  servedPairs, shardOf, skeletonLines, skeletonOfCoin, skeletonSha, SIDES, writeJson, type CellEntries, type CoinSkeleton,
} from './bench-read.js';
import { cellsPowerOf, entriesOf, iccOf } from './bench-power.js';
import type { TradeSide } from '../expectancy.js';
import { HOLDS_H } from '../../regime-diag/diag-spec.js';
import { netE } from '../expectancy.js';
import { beginPass, beginShard, cellsFileOf, execGit, leanEvalRefusal, PASS_DIR, readPass, readPreflight, readShardCoins, runShardsChecked, settingsOf, shardsDone, type PassName, type Shard } from './bench-pass.js';
import { inputsAt, sigma1hAt, tfBars, type TfBars } from './bench-window.js';
import { BRACKET_MENU } from '../brackets.js';
import { aggregate } from '../../regime-diag/archive.js';
import { BYBIT, fetchBybitCoin, loadBybitCoin } from './bench-bybit.js';
import { FUNDING_ADJUST } from '../../../lib/scorer-input-codes.js';
import { barriersOf, eligibility, pathIndex, simulateEntry, spansBoth, toTrade } from './bench-sim.js';

export const arg = (k: string, argv: readonly string[] = process.argv): string | undefined => { const i = argv.indexOf(k); return i > 0 ? argv[i + 1] : undefined; };
/** The venue a pass reads: BINANCE (the fit, from the archive) unless --venue names a check venue with a source. */
const venueOf = (): string => arg('--venue') ?? VENUE;
/** What a parent hands its shards besides the run and hold: the venue (bench-pass.ts `SHARD_ARGS`). */
const venueArgs = (): string[] => (arg('--venue') ? ['--venue', arg('--venue')!] : []);
/** A pass's own arguments, after the mode: operational only (bench-pass.ts `settingsOf`). */
const argvOf = (): string[] => process.argv.slice(3);
const without = (argv: readonly string[], k: string): string[] => { const i = argv.indexOf(k); return i < 0 ? [...argv] : [...argv.slice(0, i), ...argv.slice(i + 2)]; };
/** AOE-BINANCE-REBIND-W1 A4: read mode's one switch, valueless and off by default — each hold's record files are
 *  removed once that hold is evaluated (bench-pass.ts `ReadOpts.sweepRecords`). */
export const SWEEP_RECORDS = '--sweep-records';
/** The switch taken out of the read's arguments before anything sees them, so the read's settings, stamp and shards
 *  are the same with it or without. A value form (`--sweep-records=1`, or a word after it) stays in: `settingsOf` refuses it. */
export const sweepRecordsOf = (argv: readonly string[]): { sweepRecords: boolean; argv: string[] } =>
  ({ sweepRecords: argv.includes(SWEEP_RECORDS), argv: argv.filter((a) => a !== SWEEP_RECORDS) });
/** AOE-BINANCE-REBIND-W1 A7: read mode's lean eval, valueless and off by default (bench-pass.ts `ReadOpts.leanEval`):
 *  each cell's random arm is held out of the heap. Needs node --expose-gc; the read refuses at start without it. */
export const LEAN_EVAL = '--lean-eval';
/** The lean switch taken out of the read's arguments the same way (`sweepRecordsOf`). */
export const leanEvalOf = (argv: readonly string[]): { leanEval: boolean; argv: string[] } =>
  ({ leanEval: argv.includes(LEAN_EVAL), argv: argv.filter((a) => a !== LEAN_EVAL) });
const venueFile = (base: string): string => path.join(cacheRoot(), venueOf() === VENUE ? `${base}.txt` : `${base}-${venueOf()}.txt`);
const runOf = (): string => runDir(arg('--run') ?? (venueOf() === VENUE ? undefined : path.join(cacheRoot(), `run-${venueOf()}`)));
/** One coin's corpus series on the pass's venue: the Binance archive, or a check venue's REST cache (R0). */
const corpusCoin = (coin: string): CoinData | null => {
  const v = venueOf();
  if (v === VENUE) return loadCorpusCoin(coin);
  if (v === BYBIT) return loadBybitCoin(coin, T_DIAG_END_MS);
  throw new Error(`no source for ${v} (R0: its REST funding and open-interest history do not reach the corpus window)`);
};
const pairsFile = (): string => venueFile('pairs');
const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const panelFileOf = (): string => venueFile('panel');
/** The registered ρ̂ (made before the registration on the fit venue's spot archive; bound by REGISTERED.rhoSha256). */
const rhoFileOf = (): string => path.join(cacheRoot(), 'run', 'rho.json');
/** Every input a pass consumes, checked in one place, then its pass dir (bench-pass.ts `beginPass`). */
const begin = (pass: PassName, dir: string, jobs: number, argv: readonly string[] = argvOf()) =>
  beginPass({ pass, venue: venueOf(), run: runOf(), jobs, repo: REPO, exec: execGit, argv, panelFile: panelFileOf(), pairsFile: pairsFile(), rhoFile: rhoFileOf(), R: REGISTERED, dir });
/** A shard's start (bench-pass.ts `beginShard`): its pass dir's stamp re-derived from its own context. A refusal prints
 *  its reason on stderr and exits non-zero; the parent maps that to INDETERMINATE (`runShardsChecked`). */
const enterShard = (pass: PassName): Shard => {
  const b = beginShard({ pass, venue: venueOf(), run: runOf(), of: Number(arg('--of')), repo: REPO, exec: execGit, argv: argvOf(), panelFile: panelFileOf(), pairsFile: pairsFile(), rhoFile: rhoFileOf(), R: REGISTERED });
  if (b.refuse !== null) { console.error(`SHARD_REFUSED — ${pass} shard ${arg('--shard')}: ${b.refuse}`); throw new Error(`${pass} shard refused: ${b.refuse}`); }
  return b.shard!;
};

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
async function skeleton(argv: readonly string[] = argvOf()): Promise<number> {
  const ind = (why: string): number => { console.log(`EXPECTANCY_BENCH_SKELETON_VERDICT=INDETERMINATE — ${why}`); return 3; };
  const st = settingsOf('skeleton', venueOf(), argv, REGISTERED);
  if (st.refuse !== null) return ind(st.refuse);
  const run = runOf(), jobs = Number(arg('--jobs') ?? '10');
  const bp = begin('skeleton', PASS_DIR.skeleton(run, st.settings!), jobs, argv);
  if (bp.refuse !== null) return ind(bp.refuse);
  const sr = await runShardsChecked(runShards, 'skeleton-shard', ['--run', run, ...venueArgs()], jobs);
  if (sr !== null) return ind(sr);
  const sks = bp.coins.map((c) => readSkeleton(run, c)).filter((x): x is CoinSkeleton => x !== null);
  const lines = skeletonLines(sks);
  const sha = skeletonSha(lines);
  const byTf: Record<string, { decisions: number; refused: number; long: number; short: number; coins: number }> = {};
  for (const sk of sks) for (const [tf, t] of Object.entries(sk.tfs)) {
    const r = (byTf[tf] ??= { decisions: 0, refused: 0, long: 0, short: 0, coins: 0 });
    r.decisions += t.decisions; r.refused += t.refused.length; r.coins++;
    for (const [, s] of t.calls) r[SIDES[s]]++;
  }
  writeJson(path.join(run, 'skeleton.json'), { stamp: bp.stamp, sha256: sha, strata: lines.length, coins: sks.length, byTf });
  fs.writeFileSync(path.join(run, 'skeleton-lines.txt'), `# stamp ${JSON.stringify(bp.stamp)}\n${lines.join('\n')}\n`);
  console.log(`EXPECTANCY_BENCH_SKELETON_VERDICT=PASS — sha256=${sha} strata=${lines.length} coins=${sks.length} byTf=${JSON.stringify(byTf)}`);
  return 0;
}
function skeletonShard(): number {
  const sh = enterShard('skeleton');
  const run = runOf(), i = Number(arg('--shard')), n = Number(arg('--of'));
  const pairs = servedPairs(pairsFile());
  for (const coin of shardOf(sh.coins, i, n)) {
    const f = path.join(PASS_DIR.skeleton(run, sh.settings), `${coin}.json`);
    if (fs.existsSync(f)) continue;
    const cd = corpusCoin(coin);
    const sk: CoinSkeleton = cd === null ? { coin, t0Ms: 0, tfs: {} } : skeletonOfCoin(cd, pairs.get(coin) ?? []);
    writeJson(f, sk);
  }
  return 0;
}

// ── CH2: ρ̂, the within-day correlation of random-entry R, before the corpus ───────────────────────────────────────
// Lead ruling 2026-12-04T20:23: ρ̂ is measured on the Binance SPOT 1 m archive (bench-spec RHO_WINDOW): entries from
// 2019-01-01T00:00Z, every hold ending by 2020-01-01T00:00Z, on the panel coins with a COIN+USDT spot pair then. Spot
// has no funding: no funding term (fundingR = 0). No call is scored, no corpus outcome is read, and no hold ends after
// T_DIAG_END. K random entries per (coin, UTC day, bracket, side), seeded; costs are the BINANCE taker row + slippage.
function rhoShard(): number {
  const sh = enterShard('rho'), s = sh.settings;
  const run = runOf(), i = Number(arg('--shard')), n = Number(arg('--of')), hold = Number(arg('--hold'));
  const seed = s.seed, slip = s.slippagePct, K = s.rhoK;
  const brs = bracketsOfHold(hold);
  const out: Record<string, number[]> = {};
  const end = RHO_WINDOW.endMs;
  for (const coin of shardOf(sh.coins, i, n)) {
    const cd = loadSpotCoin(coin, RHO_WINDOW.fromMs, end);
    if (cd === null) continue;
    const g = cd.grid, t0 = g.span.t0Ms, px = pathIndex(g), h1 = brs.some((b) => b.sigma) ? aggregate(g, 60) : null;
    // The grid starts at the coin's first spot month in the window; days before it hold no bar to draw.
    for (let day = Math.max(RHO_WINDOW.fromMs, t0); day < end; day += DAY_MS) {
      const m0 = Math.floor((day - t0) / MIN_MS);
      for (const br of brs) for (const side of SIDES) {
        const key = `${side}|${br.id}`, rnd = rngFor(`${seed}|rho|${coin}|${day}|${br.id}|${side}`), acc = (out[key] ??= []);
        for (let k = 0; k < K; k++) {
          for (let tries = 0; tries < 30; tries++) {
            const m = m0 + Math.floor(rnd() * 1440);
            if (m < 1 || m >= g.span.n) continue;
            const b = barriersOf(br, br.sigma && h1 ? sigma1hAt(g, h1, m, coin) : null);
            if (b === null || eligibility(px, null, m, side, b, end) !== null) continue;
            const r = simulateEntry(px, null, m, side, b, end);
            if (typeof r === 'string') continue;
            const e = netE([toTrade(r, br, VENUE, coin, side, slip, t0 + m * MIN_MS)]);
            if (e.n === 1 && Number.isFinite(e.e)) acc.push(day / DAY_MS, e.e);
            break;
          }
        }
      }
    }
  }
  writeJson(path.join(PASS_DIR.rho(run, s), String(hold), `${i}.json`), out);
  return 0;
}
async function rhoPass(): Promise<number> {
  const ind = (why: string): number => { console.log(`EXPECTANCY_BENCH_RHO_VERDICT=INDETERMINATE — ${why}`); return 3; };
  const st = settingsOf('rho', venueOf(), argvOf(), REGISTERED);
  if (st.refuse !== null) return ind(st.refuse);
  const s = st.settings!, run = runOf(), jobs = Number(arg('--jobs') ?? '10'), out = arg('--out');
  const seed = s.seed, slip = s.slippagePct, K = s.rhoK, B = s.B;
  if (!out) return ind('--out FILE is required');
  const bp = begin('rho', PASS_DIR.rho(run, s), jobs);
  if (bp.refuse !== null) return ind(bp.refuse);
  const per = new Map<string, Map<number, number[]>>();
  for (const hold of HOLDS_H) {
    const dir = path.join(PASS_DIR.rho(run, s), String(hold));
    if (!shardsDone(dir, jobs, (i) => `${i}.json`)) { const sr = await runShardsChecked(runShards, 'rho-shard', ['--run', run, '--hold', String(hold), ...venueArgs()], jobs); if (sr !== null) return ind(sr); }
    for (let i = 0; i < jobs; i++) {
      for (const [key, a] of Object.entries(JSON.parse(fs.readFileSync(path.join(dir, `${i}.json`), 'utf8')) as Record<string, number[]>)) {
        const byDay = per.get(key) ?? new Map<number, number[]>();
        for (let j = 0; j < a.length; j += 2) { const d = byDay.get(a[j]) ?? []; d.push(a[j + 1]); byDay.set(a[j], d); }
        per.set(key, byDay);
      }
    }
  }
  const res: Record<string, { rho: number; upper: number; days: number; n: number }> = {};
  for (const key of [...per.keys()].sort()) {
    const byDay = per.get(key)!;
    // Within a day the values are put in one fixed order (sorted), so the estimate does not depend on shard order.
    const groups = [...byDay.keys()].sort((a, b) => a - b).map((d) => Float64Array.from(byDay.get(d)!.sort((x, y) => x - y)));
    res[key] = iccOf(groups, B, `${seed}|${key}`);
  }
  writeJson(out, { stamp: bp.stamp, window: { from: new Date(RHO_WINDOW.fromMs).toISOString(), to: new Date(RHO_WINDOW.endMs).toISOString(), source: 'Binance spot 1m, COIN+USDT', fundingR: 0 }, K, B, seed, slippagePct: slip, rho: res });
  const ups = Object.values(res).map((r) => r.upper);
  console.log(`EXPECTANCY_BENCH_RHO_VERDICT=${ups.length > 0 && ups.every(Number.isFinite) ? 'PASS' : 'INDETERMINATE'} — keys=${ups.length}`);
  return ups.length > 0 && ups.every(Number.isFinite) ? 0 : 3;
}

// ── CH2: cells (eligible entries, strata, stops, the both bound), m and power (no outcome) ───────────────────────
function cellsShard(): number {
  const sh = enterShard('cells'), slip = sh.settings.slippagePct;
  const run = runOf(), i = Number(arg('--shard')), n = Number(arg('--of')), hold = Number(arg('--hold'));
  const brs = bracketsOfHold(hold);
  const out: CellEntries[] = [];
  for (const coin of shardOf(sh.coins, i, n)) {
    const sk = readSkeleton(run, coin);
    if (sk === null || Object.keys(sk.tfs).length === 0) continue;
    const cd = corpusCoin(coin)!;
    const c = coinCtx(cd, sk, brs.some((b) => b.sigma));
    for (const tf of Object.keys(sk.tfs)) out.push(...cellEntriesOfCoin(c, tf, brs, slip));
  }
  writeJson(path.join(PASS_DIR.cells(run, sh.settings), String(hold), `${i}.json`), out);
  return 0;
}
async function cells(): Promise<number> {
  const ind = (why: string): number => { console.log(`EXPECTANCY_BENCH_CELLS_VERDICT=INDETERMINATE — ${why}`); return 3; };
  const st = settingsOf('cells', venueOf(), argvOf(), REGISTERED);
  if (st.refuse !== null) return ind(st.refuse);
  const s = st.settings!, run = runOf(), jobs = Number(arg('--jobs') ?? '10'), slip = s.slippagePct;
  const bp = begin('cells', PASS_DIR.cells(run, s), jobs);
  if (bp.refuse !== null) return ind(bp.refuse);
  // The registered ρ̂ (beginPass checked its window, source and sha): each cell takes its side|bracket upper bound.
  const rhoMap = (JSON.parse(fs.readFileSync(rhoFileOf(), 'utf8')) as { rho: Record<string, { upper: number }> }).rho;
  type Merged = { tf: string; side: TradeSide; bracket: string; venue: string; strata: Array<readonly [number, string, number]>; cSum: number; stopSum: number; drops: Partial<Record<string, number>>; spans: number };
  const merged = new Map<string, Merged>();
  for (const hold of HOLDS_H) {
    const dir = path.join(PASS_DIR.cells(run, s), String(hold));
    if (!shardsDone(dir, jobs, (i) => `${i}.json`)) { const sr = await runShardsChecked(runShards, 'cells-shard', ['--run', run, '--hold', String(hold), ...venueArgs()], jobs); if (sr !== null) return ind(sr); }
    for (let i = 0; i < jobs; i++) {
      for (const ce of JSON.parse(fs.readFileSync(path.join(dir, `${i}.json`), 'utf8')) as CellEntries[]) {
        const k = `${ce.sk.tf}|${ce.sk.side}|${ce.sk.bracket}`;
        const g = merged.get(k) ?? { tf: ce.sk.tf, side: ce.sk.side, bracket: ce.sk.bracket, venue: ce.sk.venue, strata: [], cSum: 0, stopSum: 0, drops: {}, spans: 0 };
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
  // One m: REGISTERED.m sizes every venue's power, as it sizes the read (bench-power.ts `cellsPowerOf`).
  const { m, mSkeleton, expected, rows } = cellsPowerOf(all, q, { ...s, rhoOf: (c) => rhoMap[`${c.side}|${c.bracket}`]?.upper ?? NaN });
  const qTable = Object.fromEntries([...span.entries()].sort().map(([b, x]) => [b, { spans: x[0], entries: x[1], q: x[1] > 0 ? x[0] / x[1] : 0 }]));
  writeJson(cellsFileOf(run), { stamp: bp.stamp, m, mSkeleton, expectedEmpty: expected, minDays: s.minDays, rho: rhoFileOf(), slippagePct: slip, B: s.B, seed: s.seed, deltaR: s.deltaR, qTable, cells: rows });
  const under = rows.filter((r) => r.underpowered).length;
  console.log(`EXPECTANCY_BENCH_CELLS_VERDICT=PASS — cells=${rows.length} m=${m} m_skeleton=${mSkeleton} expected_empty=${expected.toExponential(3)} underpowered=${under} → ${cellsFileOf(run)}`);
  return 0;
}

// ── CH3: the read ────────────────────────────────────────────────────────────────────────────────────────────────
function readShard(): number {
  // Its coins, m, seed and not-read cells come from beginShard: re-derived and checked against the read's stamp.
  const sh = enterShard('read');
  const run = runOf(), i = Number(arg('--shard')), n = Number(arg('--of')), hold = Number(arg('--hold'));
  const brs = bracketsOfHold(hold);
  const dir = path.join(PASS_DIR.read(run, sh.settings), String(hold));
  fs.mkdirSync(dir, { recursive: true });
  // A shard starts clean (its own files only) and appends coin by coin, so it holds one coin's records at a time.
  for (const f of fs.readdirSync(dir)) if (f.endsWith(`.${i}.bin`) || f === `drops.${i}.json`) fs.rmSync(path.join(dir, f));
  const drops = readShardCoins({ ...sh, shard: i, of: n, brackets: brs }, {
    skeletonOf: (coin) => readSkeleton(run, coin),
    ctxOf: (coin, sk) => coinCtx(corpusCoin(coin)!, sk, brs.some((b) => b.sigma)),
    readOfCoin,
    emit: (k, recs) => fs.appendFileSync(path.join(dir, `${k.replace(/[|@]/g, '_')}.${i}.bin`), Buffer.from(Float64Array.from(recs).buffer)),
  });
  writeJson(path.join(dir, `drops.${i}.json`), Object.fromEntries(drops));
  return 0;
}
async function read(): Promise<number> {
  const sw = sweepRecordsOf(argvOf()), { leanEval, argv } = leanEvalOf(sw.argv), sweepRecords = sw.sweepRecords;
  const R = REGISTERED, out = arg('--out');
  const ind = (why: string): number => { console.log(`EXPECTANCY_BENCH_VERDICT=INDETERMINATE — ${why}`); return 3; };
  // A7: the lean eval without its collections refuses first, before the skeleton pass it would otherwise wait behind.
  const lean = leanEvalRefusal(leanEval);
  if (lean !== null) return ind(lean);
  // Arguments first: a study setting given as one is refused by name before anything is checked or opened.
  const st = settingsOf('read', venueOf(), argv, R);
  if (st.refuse !== null) return ind(st.refuse);
  if (!out) return ind('--out FILE is required');
  const pre = readPreflight(REPO);
  if (pre.refuse !== null) return ind(pre.refuse);
  // The skeleton pass of this run (its own stamp); the read then recomputes its sha from the per-coin files.
  if ((await skeleton(without(argv, '--out'))) !== 0) return ind('the skeleton pass refused (its line above)');
  return readPass(
    { R: R!, repo: REPO, run: runOf(), jobs: Number(arg('--jobs') ?? '10'), venue: venueOf(), panelFile: panelFileOf(), argv, shardArgs: venueArgs(), out, sweepRecords, leanEval },
    { exec: execGit, runShards, log: (l) => console.log(l) },
  );
}

/** BYBIT's REST cache for its panel (`panel-BYBIT.txt`), 2020-01 through the T_DIAG_END month, `--jobs` coins at once. */
async function fetchBybit(): Promise<number> {
  const coins = fs.readFileSync(arg('--panel') ?? path.join(cacheRoot(), 'panel-BYBIT.txt'), 'utf8').split('\n').map((l) => l.split('|')[0].trim()).filter(Boolean);
  const jobs = Number(arg('--jobs') ?? '6'), to = Date.UTC(2026, 9, 1);
  let next = 0, failed = 0;
  const worker = async (): Promise<void> => {
    while (next < coins.length) {
      const coin = coins[next++];
      try { console.log(`${coin} ${JSON.stringify(await fetchBybitCoin(coin, Date.UTC(2020, 0, 1), to))}`); } catch (e) { failed++; console.log(`${coin} FAILED ${e instanceof Error ? e.message : e}`); }
    }
  };
  await Promise.all(Array.from({ length: jobs }, worker));
  console.log(`EXPECTANCY_BENCH_BYBIT_FETCH_VERDICT=${failed === 0 ? 'PASS' : 'FAIL'} — coins=${coins.length} failed=${failed}`);
  return failed === 0 ? 0 : 1;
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
  if (mode === 'fetch-bybit') return fetchBybit();
  if (mode === 'rho') return rhoPass();
  if (mode === 'rho-shard') return rhoShard();
  if (mode === 'read') return read();
  if (mode === 'read-shard') return readShard();
  console.log(`EXPECTANCY_BENCH_VERDICT=INDETERMINATE — unknown mode ${mode ?? '(none)'}`);
  return 3;
}

// process.exitCode, never process.exit(): a queued pipe write would lose the token (tests/unit/verdict-exit-path.test.ts).
if (require.main === module) main().then((c) => { process.exitCode = c; }, (e) => { console.log(`EXPECTANCY_BENCH_VERDICT=INDETERMINATE — ${e instanceof Error ? e.stack : String(e)}`); process.exitCode = 3; });
