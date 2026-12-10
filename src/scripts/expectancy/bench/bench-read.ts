// expectancy/bench/bench-read.ts — AOE-EXPECTANCY-BENCH-W1: the bench's passes over the panel.
//
//   skeleton   CH2: the served call at every decision time of every served (coin, tf), [CORPUS_FROM, T_DIAG_END):
//              calls (BUY/SELL at confidence ≥ MIN_TRACKABLE_CONFIDENCE) and refusals per coin, then the skeleton's
//              sha256 over calls per stratum. Reads no outcome.
//   cells      CH2: per (tf, side, bracket), the eligible cell entries (bench-sim.ts `eligibility`: data availability
//              only), their strata and their stops, and the directionless `both` bound (`spansBoth`). Reads no outcome.
//   read       CH3: per cell, the cell's trades and its random arm (bench-random.ts `drawRandom`), simulated, then
//              expectancy.ts `versusBaseline`. Behind the registration (bench-spec.ts `REGISTERED`).
// Each pass shards the coins over child processes (`--jobs`); a shard writes its own files under the run directory
// (outside the repository) and the parent merges them in a fixed order, so a rerun is byte-equal.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MIN_TRACKABLE_CONFIDENCE } from '../../../lib/published-population.js';
import { aggregate, type Bars } from '../../regime-diag/archive.js';
import { BRACKET_MENU, type Bracket } from '../brackets.js';
import type { OutcomeKind, Trade, TradeSide } from '../expectancy.js';
import { cacheRoot, loadCoin, type CoinData } from './bench-archive.js';
import { cellSkeletonOf, type CellSkeleton } from './bench-power.js';
import { drawRandom, stratumKey } from './bench-random.js';
import { scoreDecision, type Decision } from './bench-score.js';
import { barriersOf, eligibility, pathIndex, simulateEntry, spansBoth, toTrade, type Drop, type PathIndex } from './bench-sim.js';
import { CORPUS_FROM_MS, DAY_MS, MIN_MS, T_DIAG_END_MS, VENUE, dayGrid, gridOf } from './bench-spec.js';
import { inputsAt, sigma1hAt, tfBars } from './bench-window.js';

export const SIDES: readonly TradeSide[] = ['long', 'short'];
export const KINDS: readonly OutcomeKind[] = ['target', 'stop', 'timeout', 'both'];
export const isCall = (d: Decision | null): d is Decision => d !== null && d.signal !== 'HOLD' && d.confidence >= MIN_TRACKABLE_CONFIDENCE;

/** The served (coin, tf) set: `coin|tf|n` rows of the R0 probe (signals stamps, 90 days to T_DIAG_END). */
export function servedPairs(file: string): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const ln of fs.readFileSync(file, 'utf8').split('\n')) {
    const [coin, tf] = ln.split('|');
    if (!coin || !tf) continue;
    m.set(coin, [...(m.get(coin) ?? []), tf]);
  }
  return m;
}

/** Grid minutes of `tf` whose instant lies in [fromMs, toMs), on the coin's grid, ascending. */
export function decisionMinutes(cd: CoinData, tf: string, fromMs: number, toMs: number): number[] {
  const g = gridOf(tf);
  if (g === null) throw new Error(`no decision grid for ${tf}`);
  const t0 = cd.grid.span.t0Ms, offs = dayGrid(g), out: number[] = [];
  for (let day = Math.floor(Math.max(fromMs, t0) / DAY_MS) * DAY_MS; day < toMs; day += DAY_MS) {
    for (const o of offs) {
      const t = day + o * MIN_MS;
      if (t < fromMs || t >= toMs || t < t0) continue;
      const m = (t - t0) / MIN_MS;
      if (m < cd.grid.span.n) out.push(m);
    }
  }
  return out;
}

// ── the pool of child processes ─────────────────────────────────────────────────────────────────────────────────
/** Runs this CLI once per shard (`<mode> --shard i --of n …`) with at most `jobs` alive; rejects on a failed shard. */
export async function runShards(mode: string, args: readonly string[], jobs: number): Promise<void> {
  const cli = path.join(__dirname, 'bench-run.ts');
  const run = (i: number): Promise<void> => new Promise((res, rej) => {
    const p = spawn(process.execPath, [...process.execArgv, cli, mode, ...args, '--shard', String(i), '--of', String(jobs)], { stdio: ['ignore', 'ignore', 'inherit'] });
    p.on('exit', (c) => (c === 0 ? res() : rej(new Error(`${mode} shard ${i} exited ${c}`))));
  });
  await Promise.all(Array.from({ length: jobs }, (_, i) => run(i)));
}
export const shardOf = <T>(xs: readonly T[], i: number, n: number): T[] => xs.filter((_, k) => k % n === i);

// ── skeleton ────────────────────────────────────────────────────────────────────────────────────────────────────
export interface CoinSkeleton { venue?: string; coin: string; t0Ms: number; tfs: Record<string, { decisions: number; refused: number[]; calls: Array<[number, 0 | 1, number]> }> }

export function skeletonOfCoin(cd: CoinData, tfs: readonly string[]): CoinSkeleton {
  const out: CoinSkeleton = { venue: cd.venue, coin: cd.coin, t0Ms: cd.grid.span.t0Ms, tfs: {} };
  for (const tf of tfs) {
    const tb = tfBars(cd.grid, tf);
    const ms = decisionMinutes(cd, tf, CORPUS_FROM_MS, T_DIAG_END_MS);
    const refused: number[] = [], calls: Array<[number, 0 | 1, number]> = [];
    for (const m of ms) {
      const d = scoreDecision(inputsAt(cd, tb, m));
      if (d === null) refused.push(m);
      else if (isCall(d)) calls.push([m, d.signal === 'BUY' ? 0 : 1, d.confidence]);
    }
    out.tfs[tf] = { decisions: ms.length, refused, calls };
  }
  return out;
}

/** The skeleton's identity: sha256 over `tf|UTC day|venue|coin|side|calls`, sorted. Calls only, no outcome. */
export function skeletonLines(sks: readonly CoinSkeleton[]): string[] {
  const lines: string[] = [];
  for (const sk of sks) {
    for (const [tf, t] of Object.entries(sk.tfs)) {
      const per = new Map<string, number>();
      for (const [m, s] of t.calls) {
        const k = `${tf}|${Math.floor((sk.t0Ms + m * MIN_MS) / DAY_MS)}|${sk.venue ?? VENUE}|${sk.coin}|${SIDES[s]}`;
        per.set(k, (per.get(k) ?? 0) + 1);
      }
      for (const [k, n] of per) lines.push(`${k}|${n}`);
    }
  }
  return lines.sort();
}
export const skeletonSha = (lines: readonly string[]): string => crypto.createHash('sha256').update(`${lines.join('\n')}\n`).digest('hex');

export const skeletonDir = (run: string): string => path.join(run, 'skeleton');
export const readSkeleton = (run: string, coin: string): CoinSkeleton | null => {
  const f = path.join(skeletonDir(run), `${coin}.json`);
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null;
};

// ── per-entry context of one coin and timeframe ──────────────────────────────────────────────────────────────────
export interface CoinCtx { cd: CoinData; px: PathIndex; h1: Bars | null; sigma: Map<number, number | null>; sk: CoinSkeleton }
export function coinCtx(cd: CoinData, sk: CoinSkeleton, needSigma: boolean): CoinCtx {
  return { cd, px: pathIndex(cd.grid), h1: needSigma ? aggregate(cd.grid, 60) : null, sigma: new Map(), sk };
}
export function sigmaAt(c: CoinCtx, m: number): number | null {
  if (c.sigma.has(m)) return c.sigma.get(m)!;
  const s = c.h1 === null ? null : sigma1hAt(c.cd.grid, c.h1, m, c.cd.coin);
  c.sigma.set(m, s);
  return s;
}
export const barriersAt = (c: CoinCtx, br: Bracket, m: number) => barriersOf(br, br.sigma ? sigmaAt(c, m) : null);
/** Drop name or null, from data availability only. */
export function entryDrop(c: CoinCtx, br: Bracket, m: number, side: TradeSide): Drop | null {
  const b = barriersAt(c, br, m);
  if (b === null) return 'no_sigma';
  return eligibility(c.px, c.cd.funding, m, side, b, T_DIAG_END_MS);
}

/** The random arm's pool on the UTC day of grid minute m: that day's decision minutes the served call scored. */
export function dayPool(c: CoinCtx, tf: string, m: number, refused: ReadonlySet<number>): Int32Array {
  const t = c.cd.grid.span.t0Ms + m * MIN_MS;
  const day = Math.floor(t / DAY_MS) * DAY_MS;
  return Int32Array.from(decisionMinutes(c.cd, tf, Math.max(day, CORPUS_FROM_MS), Math.min(day + DAY_MS, T_DIAG_END_MS)).filter((x) => !refused.has(x)));
}

// ── cells (CH2: eligibility, strata, costs, the both bound) ──────────────────────────────────────────────────────
export interface CellEntries { sk: CellSkeleton; drops: Partial<Record<Drop, number>>; spans: number }

/** Per bracket and side of `tf`, a coin's eligible call entries as a cell skeleton (bench-power.ts `cellSkeletonOf`),
 *  its drops, and how many of them span stop + target in one 1 m bar. */
export function cellEntriesOfCoin(c: CoinCtx, tf: string, brackets: readonly Bracket[], slippagePct: number): CellEntries[] {
  const t = c.sk.tfs[tf];
  const out: CellEntries[] = [];
  for (const br of brackets) {
    for (const [si, side] of SIDES.entries()) {
      const drops: Partial<Record<Drop, number>> = {}, entries: Array<[number, number, string]> = [];
      let spans = 0;
      for (const [m, s] of t ? t.calls : []) {
        if (s !== si) continue;
        const drop = entryDrop(c, br, m, side);
        if (drop !== null) { drops[drop] = (drops[drop] ?? 0) + 1; continue; }
        const b = barriersAt(c, br, m)!;
        entries.push([Math.floor((c.cd.grid.span.t0Ms + m * MIN_MS) / DAY_MS), b.stopPct, c.cd.coin]);
        if (spansBoth(c.px, m, b)) spans++;
      }
      out.push({ sk: cellSkeletonOf(tf, side, br.id, entries, slippagePct, c.cd.venue), drops, spans });
    }
  }
  return out;
}

// ── read (CH3) ───────────────────────────────────────────────────────────────────────────────────────────────────
/** One simulated entry, as the shard file stores it: arm (0 cell, 1 random), kind, stop %, mark %, funding %, entry ms,
 *  the coin's index in the panel. */
export const REC = 7;
export function readOfCoin(c: CoinCtx, coinIdx: number, tf: string, br: Bracket, side: TradeSide, m: number, seed: string): { recs: number[]; drops: Partial<Record<Drop, number>> } {
  const t = c.sk.tfs[tf];
  const si = SIDES.indexOf(side);
  const recs: number[] = [], drops: Partial<Record<Drop, number>> = {};
  if (!t) return { recs, drops };
  const refused = new Set(t.refused);
  const byDay = new Map<string, { n: number; any: number }>();
  const put = (arm: number, mm: number): void => {
    const b = barriersAt(c, br, mm)!;
    const r = simulateEntry(c.px, c.cd.funding, mm, side, b, T_DIAG_END_MS);
    if (typeof r === 'string') throw new Error(`read: an eligible entry dropped (${r}) at ${c.cd.coin} ${tf} ${mm}`);
    recs.push(arm, KINDS.indexOf(r.kind), r.stopPct, r.markPct ?? NaN, r.fundingPct, c.cd.grid.span.t0Ms + mm * MIN_MS, coinIdx);
  };
  for (const [mm, s] of t.calls) {
    if (s !== si) continue;
    const drop = entryDrop(c, br, mm, side);
    if (drop !== null) { drops[drop] = (drops[drop] ?? 0) + 1; continue; }
    put(0, mm);
    const key = stratumKey(c.cd.grid.span.t0Ms + mm * MIN_MS, c.cd.venue, c.cd.coin, side);
    const g = byDay.get(key) ?? { n: 0, any: mm };
    g.n++;
    byDay.set(key, g);
  }
  const strata = [...byDay.entries()].map(([key, g]) => ({ key, nCell: g.n, pool: dayPool(c, tf, g.any, refused) }));
  const draws = drawRandom(strata, m, `${seed}|${tf}|${br.id}`, (x) => entryDrop(c, br, x, side) === null);
  for (const s of strata) for (const x of draws.get(s.key)!) put(1, x);
  return { recs, drops };
}

/** The records' canonical order (entry instant, coin, arm, then the rest), as the index of the record at each place. The
 *  ONE derivation of that order: both appliers below take it from here, so on the same input they agree by construction
 *  (where two records tie with NaN marks the comparator answers 1 both ways, and the input order decides). */
export function recordOrder(recs: Float64Array): number[] {
  const n = recs.length / REC;
  return Array.from({ length: n }, (_, i) => i).sort((a, b) => {
    for (const k of [5, 6, 0, 1, 2, 3, 4]) { const x = recs[a * REC + k], y = recs[b * REC + k]; if (x !== y) return Number.isNaN(x) ? 1 : Number.isNaN(y) ? -1 : x - y; }
    return 0;
  });
}
/** Records in one canonical order (`recordOrder`), as a new array, so a rerun on any shard count is byte-equal. */
export function sortRecords(recs: Float64Array): Float64Array {
  const idx = recordOrder(recs);
  const out = new Float64Array(recs.length);
  idx.forEach((i, j) => out.set(recs.subarray(i * REC, i * REC + REC), j * REC));
  return out;
}
/** AOE-BINANCE-REBIND-W1 A4: the same order applied in place — no second array of the records. Each cycle of the
 *  permutation is walked once, one record held aside. Returns `recs`. */
export function sortRecordsInPlace(recs: Float64Array): Float64Array {
  const idx = recordOrder(recs), done = new Uint8Array(idx.length), held = new Float64Array(REC);
  for (let start = 0; start < idx.length; start++) {
    if (done[start] === 1) continue;
    held.set(recs.subarray(start * REC, start * REC + REC));
    let j = start;
    for (;;) {
      done[j] = 1;
      const i = idx[j];
      if (i === start) { recs.set(held, j * REC); break; }
      recs.copyWithin(j * REC, i * REC, i * REC + REC);
      j = i;
    }
  }
  return recs;
}

/** The T1 trades of one arm from shard records, each built by bench-sim.ts `toTrade` (the one constructor). */
export function tradesOf(recs: Float64Array, arm: number, br: Bracket, coins: readonly string[], side: TradeSide, slippagePct: number, venue: string = VENUE): Trade[] {
  const out: Trade[] = [];
  for (let i = 0; i < recs.length; i += REC) {
    if (recs[i] !== arm) continue;
    const r = { kind: KINDS[recs[i + 1]], stopPct: recs[i + 2], markPct: Number.isNaN(recs[i + 3]) ? null : recs[i + 3], fundingPct: recs[i + 4], exitIdx: -1 };
    out.push(toTrade(r, br, venue, coins[recs[i + 6]], side, slippagePct, recs[i + 5]));
  }
  return out;
}

export const runDir = (arg?: string): string => arg ?? path.join(cacheRoot(), 'run');
export const bracketsOfHold = (holdH: number): Bracket[] => BRACKET_MENU.filter((b) => b.holdH === holdH);
export const writeJson = (file: string, x: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(x)}\n`);
  fs.renameSync(tmp, file);
};
export const loadCorpusCoin = (coin: string): CoinData | null => loadCoin(coin, T_DIAG_END_MS);
