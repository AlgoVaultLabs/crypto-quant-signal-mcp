// expectancy/bench/bench-pass.ts — AOE-EXPECTANCY-BENCH-W1 (review-1 F1–F3): what a pass may reuse, and the read.
//
// Every pass dir (skeleton, ρ̂, cells, read) carries ONE manifest {jobs, head, panelSha, registration}, written by
// `openPass` before any shard runs. A shard output is reused only under the same manifest; a different one, or a
// non-empty dir with none, is refused INDETERMINATE and left exactly as it is (never wiped). The read also refuses
// unless HEAD is an ancestor of origin/main and the tracked tree is clean (F2), recomputes the skeleton sha from the
// per-coin files its shards consume, and per read cell accounts for every skeleton call (call records + drops).
// A cells pass takes only the spot-window ρ̂ file, and once registered only the registered one (F3).
//
// review-2 F1, the class at the generator: every pass output another pass consumes — the R0 panel and pairs files,
// the per-coin skeleton files, the ρ̂ output, a check venue's cells output — is checked in ONE place, `beginPass`,
// against what each pass declares in `PASS_INPUTS`, before the pass dir is opened. Raw archive caches keep their own
// checks (CHECKSUM at fetch; path-keyed reads).
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { netE, versusBaseline } from '../expectancy.js';
import { ALPHA, HOLDS_H } from '../../regime-diag/diag-spec.js';
import { CLUSTER_EDGE_CONTRACT } from '../../dwr-cluster-edge.js';
import { bracketsOfHold, readSkeleton, skeletonDir, skeletonLines, skeletonSha, sortRecords, tradesOf, writeJson, SIDES, type CoinSkeleton } from './bench-read.js';
import { BRACKET_MENU } from '../brackets.js';
import { identifiable, RHO_WINDOW, VENUE, type Registered } from './bench-spec.js';

/** Runs a command and returns its stdout; throws on a non-zero exit. Injected in tests. */
export type Exec = (cmd: string, args: readonly string[]) => string;
export const execGit: Exec = (cmd, args) => execFileSync(cmd, [...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
export const sha256Hex = (b: Buffer | string): string => crypto.createHash('sha256').update(b).digest('hex');
/** The panel a pass partitions (`coin index % jobs`), as one hash. */
export const panelSha = (coins: readonly string[]): string => sha256Hex(`${coins.join('\n')}\n`);
export const headOf = (repo: string, exec: Exec = execGit): string => exec('git', ['-C', repo, 'rev-parse', 'HEAD']).trim();

/** What a pass dir's shard outputs were built with. */
export interface PassManifest { jobs: number; head: string; panelSha: string; registration: string | null }
export const MANIFEST = 'manifest.json';
const KEYS: ReadonlyArray<keyof PassManifest> = ['jobs', 'head', 'panelSha', 'registration'];
/**
 * Opens a pass dir. Absent or empty: the manifest is written and the pass runs fresh. The same manifest: its shard
 * outputs are reused. Otherwise a refusal naming the reason; the dir and its files are left as they are.
 */
export function openPass(dir: string, want: PassManifest): { refuse: string | null } {
  const f = path.join(dir, MANIFEST);
  if (!fs.existsSync(dir) || fs.readdirSync(dir).length === 0) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(f, `${JSON.stringify(want)}\n`);
    return { refuse: null };
  }
  if (!fs.existsSync(f)) return { refuse: `${dir} holds shard outputs and no pass manifest: not reused, not wiped` };
  const have = JSON.parse(fs.readFileSync(f, 'utf8')) as Partial<PassManifest>;
  const diff = KEYS.filter((k) => have[k] !== want[k]);
  if (diff.length === 0) return { refuse: null };
  return { refuse: `${dir}: pass manifest differs on ${diff.map((k) => `${k} ${JSON.stringify(have[k])} ≠ ${JSON.stringify(want[k])}`).join(', ')}: not reused, not wiped` };
}
/** True when every shard of a pass wrote its completion file. */
export const shardsDone = (dir: string, jobs: number, name: (i: number) => string): boolean =>
  Array.from({ length: jobs }, (_, i) => fs.existsSync(path.join(dir, name(i)))).every(Boolean);

/** F2: the read runs only on a landed, unedited checkout. */
export function readPreflight(repo: string, exec: Exec = execGit): { head: string; refuse: string | null } {
  let head: string;
  try { head = headOf(repo, exec); } catch { return { head: '', refuse: 'git rev-parse HEAD failed' }; }
  try { exec('git', ['-C', repo, 'merge-base', '--is-ancestor', head, 'origin/main']); } catch { return { head, refuse: `HEAD ${head} is not an ancestor of origin/main` }; }
  let st: string;
  try { st = exec('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=no']); } catch { return { head, refuse: 'git status failed' }; }
  if (st.trim() !== '') return { head, refuse: `the working tree has tracked changes (git status --porcelain --untracked-files=no: ${st.trim().split('\n').length} path(s))` };
  return { head, refuse: null };
}

/**
 * F3: the ρ̂ a cells pass takes. A file must hold RHO_WINDOW and the spot source; once registered, it must be the
 * registered file (its sha256). A bare number (one ρ for every cell) is taken only before the registration.
 */
export function rhoArgRefusal(rhoArg: string, R: { rhoSha256: string } | null): string | null {
  if (rhoArg === '' || !fs.existsSync(rhoArg)) return R === null ? null : `--rho ${rhoArg || '(none)'}: the registered ρ̂ file is required once registered`;
  const buf = fs.readFileSync(rhoArg);
  const w = ((JSON.parse(buf.toString('utf8')) as { window?: { from?: string; to?: string; source?: string } }).window ?? {});
  const from = new Date(RHO_WINDOW.fromMs).toISOString(), to = new Date(RHO_WINDOW.endMs).toISOString();
  if (w.from !== from || w.to !== to) return `--rho ${rhoArg}: window ${w.from} → ${w.to} is not RHO_WINDOW (${from} → ${to})`;
  if (typeof w.source !== 'string' || !/^Binance spot\b/.test(w.source)) return `--rho ${rhoArg}: source ${JSON.stringify(w.source)} is not the Binance spot archive`;
  const sha = sha256Hex(buf);
  if (R !== null && sha !== R.rhoSha256) return `--rho ${rhoArg}: sha256 ${sha} ≠ registered ${R.rhoSha256}`;
  return null;
}

// ── review-2 F1: what every pass consumes, checked in one place ───────────────────────────────────────────────────
/** The pass outputs (and R0 files) each pass consumes. `beginPass` checks exactly these, in this order. */
export const PASS_INPUTS = Object.freeze({
  skeleton: Object.freeze(['panel', 'pairs']),
  rho: Object.freeze(['panel']),
  cells: Object.freeze(['panel', 'skeleton', 'rho']),
  read: Object.freeze(['panel', 'skeleton', 'cells']),
});
export type PassName = keyof typeof PASS_INPUTS;
export interface PassCtx {
  pass: PassName; venue: string; run: string; jobs: number; head: string;
  panelFile: string; pairsFile: string; rhoArg?: string; cellsFile?: string;
  R: Registered | null;
  /** The pass dir `openPass` opens once every input passed. */
  dir: string;
}
export interface Begun { refuse: string | null; coins: string[]; sks?: CoinSkeleton[]; skeletonSha?: string; under?: Set<string>; manifest?: PassManifest }
/** The provenance a cells pass writes into its output, and the one a read requires of a check venue's cells input. */
export interface CellsProvenance { venue: string; skeletonSha: string; head: string; registration: string | null }
export const cellsProvenance = (c: { venue: string; head: string; R: Registered | null }, sha: string): CellsProvenance =>
  ({ venue: c.venue, skeletonSha: sha, head: c.head, registration: c.R?.path ?? null });

/** An R0 file (panel, pairs): its sha256 must be the one registered for the venue. Before the registration, none is. */
function pinned(kind: 'panel' | 'pairs', file: string, venue: string, R: Registered | null): { refuse: string | null; text: string } {
  if (!fs.existsSync(file)) return { refuse: `${kind} ${file}: no such file`, text: '' };
  const buf = fs.readFileSync(file);
  if (R !== null) {
    const pin = R.inputs[venue];
    if (!pin) return { refuse: `${kind}: no registered ${kind} for ${venue}`, text: '' };
    const sha = sha256Hex(buf);
    if (sha !== pin[kind]) return { refuse: `${kind} ${file}: sha256 ${sha} ≠ registered ${pin[kind]}`, text: '' };
  }
  return { refuse: null, text: buf.toString('utf8') };
}

/** Checks every input `PASS_INPUTS[c.pass]` names, then opens the pass dir. The first refusal wins; nothing is written before. */
export function beginPass(c: PassCtx): Begun {
  const need = new Set<string>(PASS_INPUTS[c.pass]);
  const no = (refuse: string): Begun => ({ refuse, coins: [] });
  const panel = pinned('panel', c.panelFile, c.venue, c.R);
  if (panel.refuse !== null) return no(panel.refuse);
  const coins = panel.text.split('\n').map((l) => l.split('|')[0].trim()).filter(Boolean);
  if (coins.length === 0) return no(`panel ${c.panelFile}: no coin`);
  if (need.has('pairs')) { const p = pinned('pairs', c.pairsFile, c.venue, c.R); if (p.refuse !== null) return no(p.refuse); }
  const out: Begun = { refuse: null, coins };
  if (need.has('skeleton')) {
    const got = coins.map((coin) => readSkeleton(c.run, coin));
    const missing = coins.filter((_, i) => got[i] === null);
    if (missing.length > 0) return no(`skeleton: ${missing.length} panel coin(s) have no per-coin file under ${skeletonDir(c.run)} (first: ${missing.slice(0, 3).join(', ')})`);
    const sks = got as CoinSkeleton[];
    const other = sks.find((x) => x.venue !== undefined && x.venue !== c.venue);
    if (other) return no(`skeleton: ${other.coin}'s per-coin file is venue ${other.venue}, not ${c.venue}`);
    if (sks.every((x) => Object.values(x.tfs).every((t) => t.calls.length === 0))) return no('skeleton: empty — no call in any per-coin file');
    const sha = skeletonSha(skeletonLines(sks));
    if (c.R !== null && c.venue === VENUE && sha !== c.R.skeletonSha) return no(`skeleton sha256 ${sha} (recomputed from ${sks.length} per-coin files) ≠ registered ${c.R.skeletonSha}`);
    out.sks = sks; out.skeletonSha = sha;
  }
  if (need.has('rho')) { const r = rhoArgRefusal(c.rhoArg ?? '', c.R); if (r !== null) return no(r); }
  if (need.has('cells')) {
    if (c.venue === VENUE) {
      if (c.R === null) return no('cells: the fit venue reads REGISTERED.underpowered, and nothing is registered');
      out.under = new Set(c.R.underpowered);
    } else {
      const f = c.cellsFile;
      if (!f) return no('cells: a check venue reads its own cells pass (--cells FILE)');
      if (!fs.existsSync(f)) return no(`cells ${f}: no such file`);
      const j = JSON.parse(fs.readFileSync(f, 'utf8')) as { provenance?: Partial<CellsProvenance>; cells?: Array<{ cell: string; underpowered?: boolean }> };
      if (!j.provenance) return no(`cells ${f}: no provenance (not a cells pass of this run)`);
      const want = cellsProvenance(c, out.skeletonSha ?? '');
      const diff = (Object.keys(want) as Array<keyof CellsProvenance>).filter((k) => j.provenance![k] !== want[k]);
      if (diff.length > 0) return no(`cells ${f}: provenance differs on ${diff.map((k) => `${k} ${JSON.stringify(j.provenance![k])} ≠ ${JSON.stringify(want[k])}`).join(', ')}`);
      const listed = new Map((j.cells ?? []).map((x) => [x.cell, x.underpowered] as const));
      const tfs = [...new Set((out.sks ?? []).flatMap((x) => Object.keys(x.tfs)))].sort();
      const readable = tfs.flatMap((tf) => BRACKET_MENU.flatMap((b) => SIDES.map((side) => `${tf}|${side}|${b.id}`)));
      const missing = readable.filter((k) => !listed.has(k));
      if (missing.length > 0) return no(`cells ${f}: ${missing.length} cell(s) the read would read are not listed (first: ${missing.slice(0, 3).join(', ')})`);
      out.under = new Set(readable.filter((k) => listed.get(k) !== false));
    }
  }
  const manifest: PassManifest = { jobs: c.jobs, head: c.head, panelSha: panelSha(coins), registration: c.R?.path ?? null };
  const op = openPass(c.dir, manifest);
  if (op.refuse !== null) return no(op.refuse);
  out.manifest = manifest;
  return out;
}
/** The cells a read shard skips: BINANCE's registered UNDERPOWERED list; on a check venue every cell its cells pass did
 *  not clear (`underpowered: false`), listed or not. The read's parent has already checked that input (beginPass). */
export function notReadOf(R: Registered, venue: string, cellsFile: string | undefined): (cell: string) => boolean {
  if (venue === VENUE) { const u = new Set(R.underpowered); return (k) => u.has(k); }
  const listed = new Map(((JSON.parse(fs.readFileSync(cellsFile ?? '', 'utf8')) as { cells?: Array<{ cell: string; underpowered?: boolean }> }).cells ?? []).map((x) => [x.cell, x.underpowered] as const));
  return (k) => listed.get(k) !== false;
}

// ── CH3: the read ────────────────────────────────────────────────────────────────────────────────────────────────
export interface ReadOpts {
  R: Registered; repo: string; run: string; jobs: number; venue: string;
  /** The R0 panel file (registered sha) and, on a check venue, its own cells pass output. */
  panelFile: string; cellsFile?: string;
  /** Extra arguments every read shard gets (panel, venue, cells). */
  shardArgs: readonly string[];
  out: string;
}
export interface ReadDeps { exec: Exec; runShards: (mode: string, args: readonly string[], jobs: number) => Promise<void>; log: (line: string) => void }
export async function readPass(o: ReadOpts, d: ReadDeps): Promise<number> {
  const { R, run, jobs, venue } = o;
  const ind = (why: string): number => { d.log(`EXPECTANCY_BENCH_VERDICT=INDETERMINATE — ${why}`); return 3; };
  const pre = readPreflight(o.repo, d.exec);
  if (pre.refuse !== null) return ind(pre.refuse);
  const slip = R.slippagePct[venue];
  if (!Number.isFinite(slip)) return ind(`no declared slippage for ${venue}`);
  // Every input through one check: the registered panel, the per-coin skeleton (its sha recomputed, never a cached
  // figure), the cells not read (registered on BINANCE; a check venue's own cells pass), then the pass manifest.
  const b = beginPass({ pass: 'read', venue, run, jobs, head: pre.head, panelFile: o.panelFile, pairsFile: '', cellsFile: o.cellsFile, R, dir: path.join(run, 'read') });
  if (b.refuse !== null) return ind(b.refuse);
  const coins = b.coins, sks = b.sks!, skSha = b.skeletonSha!, under = b.under!, manifest = b.manifest!;
  const tfs = [...new Set(sks.flatMap((s) => Object.keys(s.tfs)))].sort();
  // Σ skeleton calls per (tf, side) over the panel: what every read cell of that (tf, side) must account for.
  const calls = new Map<string, number>();
  for (const s of sks) for (const [tf, t] of Object.entries(s.tfs)) for (const [, si] of t.calls) { const k = `${tf}|${SIDES[si]}`; calls.set(k, (calls.get(k) ?? 0) + 1); }
  const minDays = CLUSTER_EDGE_CONTRACT.minClusters;
  const rows: Array<Record<string, unknown>> = [];
  const seedU32 = parseInt(crypto.createHash('sha256').update(`${R.seed}|boot`).digest('hex').slice(0, 8), 16);
  for (const hold of HOLDS_H) {
    const dir = path.join(run, 'read', String(hold));
    if (!shardsDone(dir, jobs, (i) => `drops.${i}.json`)) await d.runShards('read-shard', ['--run', run, '--hold', String(hold), ...o.shardArgs], jobs);
    if (!shardsDone(dir, jobs, (i) => `drops.${i}.json`)) return ind(`${dir}: a read shard wrote no completion file`);
    const drops = Array.from({ length: jobs }, (_, i) => JSON.parse(fs.readFileSync(path.join(dir, `drops.${i}.json`), 'utf8')) as Record<string, Record<string, number>>);
    for (const tf of tfs) for (const br of bracketsOfHold(hold)) for (const side of SIDES) {
      const k = `${tf}|${side}|${br.id}`;
      if (under.has(k)) { rows.push({ cell: k, status: 'UNDERPOWERED' }); continue; }
      const parts: Float64Array[] = [];
      for (let i = 0; i < jobs; i++) { const f = path.join(dir, `${k.replace(/[|@]/g, '_')}.${i}.bin`); if (fs.existsSync(f)) { const b = fs.readFileSync(f); parts.push(new Float64Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength))); } }
      const all = new Float64Array(parts.reduce((s, p) => s + p.length, 0));
      let at = 0; for (const p of parts) { all.set(p, at); at += p.length; }
      const recs = sortRecords(all);
      const cell = tradesOf(recs, 0, br, coins, side, slip, venue), random = tradesOf(recs, 1, br, coins, side, slip, venue);
      const dd: Record<string, number> = {}; for (const x of drops) for (const [y, v] of Object.entries(x[k] ?? {})) dd[y] = (dd[y] ?? 0) + v;
      const dropped = Object.values(dd).reduce((s, v) => s + v, 0), want = calls.get(`${tf}|${side}`) ?? 0;
      if (cell.length + dropped !== want) return ind(`coverage: ${k} accounts for ${cell.length} call records + ${dropped} drops of ${want} skeleton calls`);
      const ne = netE(cell);
      if (!identifiable(tf)) {
        rows.push({ cell: k, status: 'INDETERMINATE', reason: `NOT_IDENTIFIABLE — ${tf} decides once per UTC day, so every random entry is the cell's own entry and ΔE ≡ 0 by construction`, n: ne.n, e: ne.e, p: ne.p, k: ne.k, pStar: ne.pStar, cMean: ne.cMean, counts: ne.counts, drops: dd });
        continue;
      }
      const v = versusBaseline(cell, random, { minNEff: R.minNEff, minDays, B: R.B, seed: seedU32 });
      rows.push({ cell: k, status: v.verdict, reason: v.reason, n: v.n, nEff: v.nEff, days: v.days, e: v.e, eRandom: v.eRandom, deltaE: v.deltaE, lbE: v.lbE, lbDeltaE: v.lbDeltaE, p: ne.p, k: ne.k, pStar: ne.pStar, cMean: ne.cMean, counts: ne.counts, drops: dd });
    }
  }
  const readCells = rows.filter((r) => r.status === 'PASS' || r.status === 'FAIL').length;
  const counts = { read: readCells, UNDERPOWERED: rows.filter((r) => r.status === 'UNDERPOWERED').length, INDETERMINATE: rows.filter((r) => r.status === 'INDETERMINATE').length, PASS: rows.filter((r) => r.status === 'PASS').length };
  writeJson(o.out, { wave: 'AOE-EXPECTANCY-BENCH-W1', venue, registration: R.path, head: pre.head, skeletonSha: skSha, manifest, K: readCells, Kalpha: readCells * ALPHA, alpha: ALPHA, counts, rows });
  d.log(`EXPECTANCY_BENCH_VERDICT=READ — ${venue} ${JSON.stringify(counts)} K=${readCells} K·α=${(readCells * ALPHA).toFixed(2)}`);
  return 0;
}
