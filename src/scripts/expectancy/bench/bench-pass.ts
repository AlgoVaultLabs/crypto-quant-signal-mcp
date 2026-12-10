// expectancy/bench/bench-pass.ts — AOE-EXPECTANCY-BENCH-W1 / -R2: what a pass may consume, what it may reuse, and the read.
//
// AOE-EXPECTANCY-BENCH-W1-R2 — the provenance contract, built once at the generator (CLAUDE.md, build + runtime: the 4th
// fix of one class builds the gate). W1 listed, review by review, the keys a consumer checks; each review found one
// missing. R2 replaces the lists with:
//   1. ONE SOURCE FOR SETTINGS — `settingsOf`: once REGISTERED is set every study setting (m, seed, B, slippage per
//      venue, δ, the floors, ρ̂'s K, the windows, the ρ̂ file) comes from it. A setting given as an argument is refused
//      by name; the CLI keeps operational arguments only (`OPERATIONAL_ARGS`, `SHARD_ARGS` for a parent's shards).
//   2. ONE STAMP — every artifact a pass writes carries `stamp` = {pass, venue, head, registrationSha, inputs}:
//      registrationSha = sha256(canonicalJson(REGISTERED)) binds every setting at once (and one added later, with no
//      code change); inputs = one sha256 per `PASS_INPUTS` row, of the bytes the pass consumed. A consumer recomputes
//      the stamp it expects from its own context and refuses on any field that differs (`stampDiff`, by name).
//      Artifacts made before the registration (ρ̂; BINANCE's skeleton sha and not-read cells) stay bound by their
//      REGISTERED sha (`BINDING`): nothing is re-stamped after the fact.
//   3. A CLEAN TREE FOR EVERY PASS — `beginPass` refuses on a tracked change, so a stamp's head names the code that ran.
//   4. THE SKIP, TESTABLE — `readShardCoins` is the read shard's loop with `readOfCoin` injected.
//   Review-1 (ruling 2026-12-04T23:13:08): a shard is a consumer too — a fresh process that loads the code and re-reads
//   its inputs when it spawns, hours after its parent's check. `beginShard` re-derives, from the shard's own context,
//   the stamp of its pass dir (HEAD, registration, every input's sha256) on a clean tree and refuses on any difference;
//   the parent maps a shard's refusal to INDETERMINATE (`runShardsChecked`).
// Every pass dir carries ONE manifest {jobs, stamp}, written by `openPass` only once every input passed; a shard output
// is reused only under the same manifest; a different one, or a non-empty dir with none, is refused INDETERMINATE and
// left exactly as it is (never wiped). Raw archive caches keep their own checks (CHECKSUM at fetch; path-keyed reads).
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { netE, versusBaseline, type Trade, type TradeSide } from '../expectancy.js';
import { iterateOnly, releaseHeap } from '../lean-heap.js';
import { ALPHA, HOLDS_H } from '../../regime-diag/diag-spec.js';
import { bracketsOfHold, readSkeleton, skeletonDir, skeletonLines, skeletonSha, sortRecordsInPlace, tradesOf, writeJson, REC, SIDES, type CoinSkeleton } from './bench-read.js';
import { BRACKET_MENU, type Bracket } from '../brackets.js';
import { identifiable, rebindOf, RHO_WINDOW, VENUE, type Registered } from './bench-spec.js';

/** Runs a command and returns its stdout; throws on a non-zero exit. Injected in tests. */
export type Exec = (cmd: string, args: readonly string[]) => string;
export const execGit: Exec = (cmd, args) => execFileSync(cmd, [...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
export const sha256Hex = (b: Buffer | string): string => crypto.createHash('sha256').update(b).digest('hex');
export const headOf = (repo: string, exec: Exec = execGit): string => exec('git', ['-C', repo, 'rev-parse', 'HEAD']).trim();

// ── what every pass consumes ──────────────────────────────────────────────────────────────────────────────────────
/** The pass outputs (and R0 files) each pass consumes. `beginPass` checks exactly these, in this order, and the stamp
 *  carries one sha256 per row. */
export const PASS_INPUTS = Object.freeze({
  skeleton: Object.freeze(['panel', 'pairs'] as const),
  rho: Object.freeze(['panel'] as const),
  cells: Object.freeze(['panel', 'skeleton', 'rho'] as const),
  read: Object.freeze(['panel', 'skeleton', 'cells'] as const),
});
export type PassName = keyof typeof PASS_INPUTS;
export type InputName = (typeof PASS_INPUTS)[PassName][number];
/**
 * What binds each input on a venue: 'file' — its bytes, against the sha256 REGISTERED pins (an R0 file, or ρ̂ made
 * before the registration); a pass name — that pass's stamp, recomputed by the consumer; 'registration' — REGISTERED
 * itself (BINANCE's not-read cells are its `underpowered` list, so a change is a change of registrationSha).
 */
export const BINDING: Readonly<Record<InputName, (venue: string) => PassName | 'file' | 'registration'>> = Object.freeze({
  panel: () => 'file',
  pairs: () => 'file',
  rho: () => 'file',
  skeleton: () => 'skeleton',
  cells: (venue: string) => (venue === VENUE ? 'registration' : 'cells'),
});
/** A check venue's cells pass output, in its own run dir: the one a read of that run takes. */
export const cellsFileOf = (run: string): string => path.join(run, 'cells.json');
export const MANIFEST = 'manifest.json';
/** The file holding each input (a stamped input: the file holding its stamp). */
export const INPUT_FILE: Readonly<Record<InputName, (c: { run: string; panelFile: string; pairsFile: string; rhoFile?: string }) => string>> = Object.freeze({
  panel: (c: { panelFile: string }) => c.panelFile,
  pairs: (c: { pairsFile: string }) => c.pairsFile,
  rho: (c: { rhoFile?: string }) => c.rhoFile ?? '',
  skeleton: (c: { run: string }) => path.join(skeletonDir(c.run), MANIFEST),
  cells: (c: { run: string }) => cellsFileOf(c.run),
});
/** The skeleton a pass consumed, as one hash: each panel coin's per-coin file, by its bytes, in panel order. */
export const skeletonFilesSha = (run: string, coins: readonly string[]): string =>
  sha256Hex(coins.map((c) => `${c}\t${sha256Hex(fs.readFileSync(path.join(skeletonDir(run), `${c}.json`)))}\n`).join(''));
const coinsOf = (panel: Buffer): string[] => panel.toString('utf8').split('\n').map((l) => l.split('|')[0].trim()).filter(Boolean);

// ── 1. one source for settings ────────────────────────────────────────────────────────────────────────────────────
/** Every study setting a pass takes, all from REGISTERED. */
export interface Settings { m: number; seed: string; B: number; slippagePct: number; deltaR: number; minNEff: number; minDays: number; rhoK: number; windows: Registered['windows'] }
/** The arguments a pass takes: operational only. `--out` where the pass writes a result outside its run dir. */
export const OPERATIONAL_ARGS: Readonly<Record<PassName, readonly string[]>> = Object.freeze({
  skeleton: Object.freeze(['--jobs', '--run', '--venue']),
  rho: Object.freeze(['--jobs', '--run', '--venue', '--out']),
  cells: Object.freeze(['--jobs', '--run', '--venue']),
  read: Object.freeze(['--jobs', '--run', '--venue', '--out']),
});
/** What a parent hands its shards (bench-read.ts `runShards`, the hold loop); only a shard takes them. */
export const SHARD_ARGS: readonly string[] = Object.freeze(['--shard', '--of', '--hold']);
/** The study settings W1's CLI took as arguments, each named by the REGISTERED field it now comes from. */
export const SETTING_ARGS: Readonly<Record<string, string>> = Object.freeze({
  '--m': 'REGISTERED.m',
  '--seed': 'REGISTERED.seed',
  '--B': 'REGISTERED.B',
  '--slippage': 'REGISTERED.slippagePct',
  '--delta': 'REGISTERED.deltaR',
  '--min-neff': 'REGISTERED.minNEff',
  '--min-days': 'REGISTERED.minDays',
  '--k': 'REGISTERED.rhoK',
  '--rho': 'REGISTERED.rhoSha256, the registered ρ̂ file',
  '--from': 'REGISTERED.windows',
  '--to': 'REGISTERED.windows',
});
/**
 * A pass's settings: every one from REGISTERED, and its arguments operational only. A study setting given as an
 * argument is refused by name, as is anything not operational. ρ̂ is measured on the fit venue's spot archive with
 * the fit venue's fee row (registration §5), so its slippage is the fit venue's.
 */
export function settingsOf(pass: PassName, venue: string, argv: readonly string[], R: Registered | null, shard = false): { settings: Settings | null; refuse: string | null } {
  const no = (refuse: string): { settings: null; refuse: string } => ({ settings: null, refuse });
  if (R === null) return no('no registration (bench-spec.ts REGISTERED is null): every pass takes its study settings from REGISTERED');
  const ok = new Set([...OPERATIONAL_ARGS[pass], ...(shard ? SHARD_ARGS : [])]);
  const named = `operational: ${[...ok].join(' ')}`;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], name = a.split('=')[0];
    if (Object.prototype.hasOwnProperty.call(SETTING_ARGS, name)) return no(`${name}: a study setting (${SETTING_ARGS[name]}) — once registered it comes from REGISTERED, never from an argument`);
    if (!name.startsWith('--')) return no(`${a}: not an operational argument of ${pass} (a bare value; ${named})`);
    if (!ok.has(name)) return no(`${name}: not an operational argument of ${pass} (${named})`);
    if (a !== name) return no(`${a}: write ${name} VALUE`);
    if (i + 1 >= argv.length) return no(`${name}: no value`);
    i++;
  }
  const sv = pass === 'rho' ? VENUE : venue;
  const slippagePct = R.slippagePct[sv];
  if (typeof slippagePct !== 'number' || !Number.isFinite(slippagePct)) return no(`no registered slippage for ${sv}`);
  return { settings: { m: R.m, seed: R.seed, B: R.B, slippagePct, deltaR: R.deltaR, minNEff: R.minNEff, minDays: R.minDays, rhoK: R.rhoK, windows: R.windows }, refuse: null };
}

/** The ρ̂ pass's window tag (the spot window, bench-spec RHO_WINDOW). */
const RHO_TAG = `spot-${new Date(RHO_WINDOW.fromMs).toISOString().slice(0, 10)}-${new Date(RHO_WINDOW.endMs).toISOString().slice(0, 10)}`;
/** Where each pass keeps its dir in a run: the parent opens it there, and its shards find it there. */
export const PASS_DIR: Readonly<Record<PassName, (run: string, s: Settings) => string>> = Object.freeze({
  skeleton: (run: string) => skeletonDir(run),
  rho: (run: string, s: Settings) => path.join(run, 'rho', RHO_TAG, `${s.seed}-${s.slippagePct}-${s.rhoK}`),
  cells: (run: string, s: Settings) => path.join(run, 'cells', `slip-${s.slippagePct}`),
  read: (run: string) => path.join(run, 'read'),
});

// ── 2. one stamp ──────────────────────────────────────────────────────────────────────────────────────────────────
/** What decided an artifact: the pass, its venue, the code, the registration (every setting), and every input. */
export interface Stamp { pass: PassName; venue: string; head: string; registrationSha: string; inputs: Record<string, string> }
// Record<keyof Stamp, true>: a field added to Stamp and not here (or here and not in Stamp) does not compile.
const FIELD: Record<keyof Stamp, true> = { pass: true, venue: true, head: true, registrationSha: true, inputs: true };
export const STAMP_FIELDS: ReadonlyArray<keyof Stamp> = Object.freeze(Object.keys(FIELD) as Array<keyof Stamp>);
/** JSON with every object's keys sorted, at every depth: one byte string per value, whatever the key order. */
export function canonicalJson(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  if (x !== null && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(x) ?? 'null';
}
export const registrationShaOf = (R: Registered): string => sha256Hex(canonicalJson(R));
export const stampOf = (pass: PassName, c: { venue: string; head: string; R: Registered }, inputs: Record<string, string>): Stamp =>
  ({ pass, venue: c.venue, head: c.head, registrationSha: registrationShaOf(c.R), inputs });
/** Every field (and input) on which `have` differs from `want`, as `field have ≠ want`; empty when equal. */
export function stampDiff(have: unknown, want: Stamp): string[] {
  if (have === null || typeof have !== 'object' || Array.isArray(have)) return [`stamp ${JSON.stringify(have)} ≠ ${JSON.stringify(want)}`];
  const h = have as Record<string, unknown>, w = want as unknown as Record<string, unknown>, out: string[] = [];
  const show = (v: unknown): string => JSON.stringify(v) ?? 'undefined';
  for (const f of [...new Set([...STAMP_FIELDS, ...Object.keys(h)])]) {
    if (f !== 'inputs') { if (h[f] !== w[f]) out.push(`${f} ${show(h[f])} ≠ ${show(w[f])}`); continue; }
    const hi = (h.inputs !== null && typeof h.inputs === 'object' ? h.inputs : {}) as Record<string, unknown>;
    for (const k of [...new Set([...Object.keys(want.inputs), ...Object.keys(hi)])].sort()) if (hi[k] !== want.inputs[k]) out.push(`inputs.${k} ${show(hi[k])} ≠ ${show(want.inputs[k])}`);
  }
  return out;
}

/** What a pass dir's shard outputs were built with. */
export interface PassManifest { jobs: number; stamp: Stamp }
/**
 * Opens a pass dir. Absent or empty: the manifest is written and the pass runs fresh. The same manifest: its shard
 * outputs are reused. Otherwise a refusal naming every field that differs; the dir and its files are left as they are.
 */
export function openPass(dir: string, want: PassManifest): { refuse: string | null } {
  const f = path.join(dir, MANIFEST);
  if (!fs.existsSync(dir) || fs.readdirSync(dir).length === 0) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(f, `${JSON.stringify(want)}\n`);
    return { refuse: null };
  }
  if (!fs.existsSync(f)) return { refuse: `${dir} holds shard outputs and no pass manifest: not reused, not wiped` };
  const have = JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>;
  const diff: string[] = [];
  for (const k of Object.keys(have)) if (k !== 'jobs' && k !== 'stamp') diff.push(`${k} ${JSON.stringify(have[k])} ≠ undefined`);
  if (have.jobs !== want.jobs) diff.push(`jobs ${JSON.stringify(have.jobs)} ≠ ${want.jobs}`);
  diff.push(...stampDiff(have.stamp, want.stamp));
  if (diff.length === 0) return { refuse: null };
  return { refuse: `${dir}: pass manifest differs on ${diff.join(', ')}: not reused, not wiped` };
}
/** True when every shard of a pass wrote its completion file. */
export const shardsDone = (dir: string, jobs: number, name: (i: number) => string): boolean =>
  Array.from({ length: jobs }, (_, i) => fs.existsSync(path.join(dir, name(i)))).every(Boolean);

// ── 3. a clean tree ───────────────────────────────────────────────────────────────────────────────────────────────
function treeRefusal(repo: string, exec: Exec): string | null {
  let st: string;
  try { st = exec('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=no']); } catch { return 'git status failed'; }
  if (st.trim() === '') return null;
  return `the working tree has tracked changes (git status --porcelain --untracked-files=no: ${st.trim().split('\n').length} path(s)): a stamp's head would not name the code that ran`;
}
/** W1 F2: the read runs only on a landed, unedited checkout. */
export function readPreflight(repo: string, exec: Exec = execGit): { head: string; refuse: string | null } {
  let head: string;
  try { head = headOf(repo, exec); } catch { return { head: '', refuse: 'git rev-parse HEAD failed' }; }
  try { exec('git', ['-C', repo, 'merge-base', '--is-ancestor', head, 'origin/main']); } catch { return { head, refuse: `HEAD ${head} is not an ancestor of origin/main` }; }
  const t = treeRefusal(repo, exec);
  return { head, refuse: t };
}

/**
 * W1 F3: the ρ̂ file a cells pass takes. It must hold RHO_WINDOW and the spot source; once registered, it must be the
 * registered file (its sha256). Before the registration a bare number (one ρ for every cell) was taken.
 */
export function rhoArgRefusal(rhoArg: string, R: { rhoSha256: string } | null): string | null {
  if (rhoArg === '' || !fs.existsSync(rhoArg)) return R === null ? null : `ρ̂ file ${rhoArg || '(none)'}: the registered ρ̂ file is required once registered`;
  const buf = fs.readFileSync(rhoArg);
  const w = ((JSON.parse(buf.toString('utf8')) as { window?: { from?: string; to?: string; source?: string } }).window ?? {});
  const from = new Date(RHO_WINDOW.fromMs).toISOString(), to = new Date(RHO_WINDOW.endMs).toISOString();
  if (w.from !== from || w.to !== to) return `ρ̂ file ${rhoArg}: window ${w.from} → ${w.to} is not RHO_WINDOW (${from} → ${to})`;
  if (typeof w.source !== 'string' || !/^Binance spot\b/.test(w.source)) return `ρ̂ file ${rhoArg}: source ${JSON.stringify(w.source)} is not the Binance spot archive`;
  const sha = sha256Hex(buf);
  if (R !== null && sha !== R.rhoSha256) return `ρ̂ file ${rhoArg}: sha256 ${sha} ≠ registered ${R.rhoSha256}`;
  return null;
}

// ── beginPass: every input through one check, then the stamp, then the pass dir ───────────────────────────────────
export interface PassCtx {
  pass: PassName; venue: string; run: string; jobs: number;
  /** The checkout whose HEAD the stamp names, and the git seam. */
  repo: string; exec: Exec;
  /** The pass's own arguments: operational only (`settingsOf`). */
  argv: readonly string[];
  panelFile: string; pairsFile: string;
  /** The registered ρ̂ file (a cells pass's input). */
  rhoFile?: string;
  R: Registered | null;
  /** The pass dir `openPass` opens once every input passed. */
  dir: string;
}
export interface Begun { refuse: string | null; coins: string[]; settings?: Settings; sks?: CoinSkeleton[]; skeletonSha?: string; under?: Set<string>; stamp?: Stamp }

/** A 'file' input: its bytes' sha256 must be the one REGISTERED pins. */
function pinnedFile(kind: 'panel' | 'pairs', file: string, venue: string, R: Registered): { refuse: string | null; buf: Buffer; sha: string } {
  const none = Buffer.alloc(0);
  const pin = R.inputs[venue];
  if (!pin) return { refuse: `${kind}: no registered ${kind} for ${venue}`, buf: none, sha: '' };
  if (!fs.existsSync(file)) return { refuse: `${kind} ${file}: no such file`, buf: none, sha: '' };
  const buf = fs.readFileSync(file), sha = sha256Hex(buf);
  if (sha !== pin[kind]) return { refuse: `${kind} ${file}: sha256 ${sha} ≠ registered ${pin[kind]}`, buf: none, sha };
  return { refuse: null, buf, sha };
}
/** A stamped input: the stamp in `file` must equal `want`, field for field. */
function stampRefusal(input: InputName, file: string, j: { stamp?: unknown } | null, want: Stamp): string | null {
  if (j === null) return `${input} ${file}: no stamp (no such file)`;
  if (j.stamp === undefined) return `${input} ${file}: no stamp (not written by a pass under the R2 contract)`;
  const d = stampDiff(j.stamp, want);
  return d.length === 0 ? null : `${input} ${file}: stamp differs on ${d.join(', ')}`;
}
const jsonOf = (f: string): { stamp?: unknown } | null => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) as { stamp?: unknown } : null);
/**
 * The fit venue's skeleton sha, recomputed from `n` per-coin files, against the one its registration binds: REGISTERED's
 * own, or under BINANCE_REBIND (AOE-BINANCE-REBIND-W1) the rebound one — and the superseded sha refused by name. A check
 * venue's skeleton is bound by its stamp alone.
 */
export function skeletonShaRefusal(venue: string, sha: string, n: number, R: Registered): string | null {
  if (venue !== VENUE) return null;
  const at = `skeleton sha256 ${sha} (recomputed from ${n} per-coin files)`, rb = rebindOf(R);
  if (rb === null) return sha === R.skeletonSha ? null : `${at} ≠ registered ${R.skeletonSha}`;
  if (sha === rb.supersedes) return `${at} is the registered skeleton ${rb.path} supersedes: refused — ${venue} reads the rebound ${rb.skeletonSha}`;
  return sha === rb.skeletonSha ? null : `${at} ≠ rebound ${rb.skeletonSha} (${rb.path}; the registered ${R.skeletonSha} is superseded)`;
}

/**
 * Settings, then HEAD, then every input `PASS_INPUTS[c.pass]` names (a stamped input against the stamp this pass
 * recomputes for its producer), then a clean tracked tree, then the pass dir under {jobs, stamp}. The first refusal
 * wins; nothing is written before.
 */
export function beginPass(c: PassCtx): Begun {
  const no = (refuse: string): Begun => ({ refuse, coins: [] });
  const st = settingsOf(c.pass, c.venue, c.argv, c.R);
  if (st.refuse !== null) return no(st.refuse);
  const R = c.R as Registered;
  let head: string;
  try { head = headOf(c.repo, c.exec); } catch { return no('git rev-parse HEAD failed'); }
  const need = new Set<InputName>(PASS_INPUTS[c.pass]);
  const inputs: Partial<Record<InputName, string>> = {};
  // What this pass records for an input it consumed; for one it did not (a producer's own input), the registered sha.
  const shaOf = (k: InputName): string => inputs[k] ?? (k === 'rho' ? R.rhoSha256 : k === 'panel' || k === 'pairs' ? R.inputs[c.venue]?.[k] ?? '' : '');
  const expected = (producer: PassName): Stamp =>
    stampOf(producer, { venue: c.venue, head, R }, Object.fromEntries(PASS_INPUTS[producer].map((k) => [k, shaOf(k)])));

  const panel = pinnedFile('panel', c.panelFile, c.venue, R);
  if (panel.refuse !== null) return no(panel.refuse);
  inputs.panel = panel.sha;
  const coins = coinsOf(panel.buf);
  if (coins.length === 0) return no(`panel ${c.panelFile}: no coin`);
  const out: Begun = { refuse: null, coins, settings: st.settings! };
  if (need.has('pairs')) {
    const p = pinnedFile('pairs', c.pairsFile, c.venue, R);
    if (p.refuse !== null) return no(p.refuse);
    inputs.pairs = p.sha;
  }
  if (need.has('skeleton')) {
    const got = coins.map((coin) => readSkeleton(c.run, coin));
    const missing = coins.filter((_, i) => got[i] === null);
    if (missing.length > 0) return no(`skeleton: ${missing.length} panel coin(s) have no per-coin file under ${skeletonDir(c.run)} (first: ${missing.slice(0, 3).join(', ')})`);
    const sks = got as CoinSkeleton[];
    const other = sks.find((x) => x.venue !== undefined && x.venue !== c.venue);
    if (other) return no(`skeleton: ${other.coin}'s per-coin file is venue ${other.venue}, not ${c.venue}`);
    if (sks.every((x) => Object.values(x.tfs).every((t) => t.calls.length === 0))) return no('skeleton: empty — no call in any per-coin file');
    const sha = skeletonSha(skeletonLines(sks));
    const skr = skeletonShaRefusal(c.venue, sha, sks.length, R);
    if (skr !== null) return no(skr);
    const f = INPUT_FILE.skeleton(c);
    const r = stampRefusal('skeleton', f, jsonOf(f), expected('skeleton'));
    if (r !== null) return no(r);
    inputs.skeleton = skeletonFilesSha(c.run, coins);
    out.sks = sks; out.skeletonSha = sha;
  }
  if (need.has('rho')) {
    const r = rhoArgRefusal(c.rhoFile ?? '', R);
    if (r !== null) return no(`rho: ${r}`);
    inputs.rho = sha256Hex(fs.readFileSync(c.rhoFile!));
  }
  if (need.has('cells')) {
    if (BINDING.cells(c.venue) === 'registration') {
      inputs.cells = sha256Hex(canonicalJson(R.underpowered));
      out.under = new Set(R.underpowered);
    } else {
      const f = cellsFileOf(c.run);
      if (!fs.existsSync(f)) return no(`cells: a check venue reads its own cells pass (${f}, written by \`cells --venue ${c.venue} --run ${c.run}\`): no such file`);
      const buf = fs.readFileSync(f);
      const j = JSON.parse(buf.toString('utf8')) as { stamp?: unknown; cells?: Array<{ cell: string; underpowered?: boolean }> };
      const r = stampRefusal('cells', f, j, expected('cells'));
      if (r !== null) return no(r);
      const listed = new Map((j.cells ?? []).map((x) => [x.cell, x.underpowered] as const));
      const tfs = [...new Set((out.sks ?? []).flatMap((x) => Object.keys(x.tfs)))].sort();
      const readable = tfs.flatMap((tf) => BRACKET_MENU.flatMap((b) => SIDES.map((side) => `${tf}|${side}|${b.id}`)));
      const missing = readable.filter((k) => !listed.has(k));
      if (missing.length > 0) return no(`cells ${f}: ${missing.length} cell(s) the read would read are not listed (first: ${missing.slice(0, 3).join(', ')})`);
      inputs.cells = sha256Hex(buf);
      out.under = new Set(readable.filter((k) => listed.get(k) !== false));
    }
  }
  const t = treeRefusal(c.repo, c.exec);
  if (t !== null) return no(t);
  const stamp = stampOf(c.pass, { venue: c.venue, head, R }, Object.fromEntries(PASS_INPUTS[c.pass].map((k) => [k, inputs[k]!])));
  const op = openPass(c.dir, { jobs: c.jobs, stamp });
  if (op.refuse !== null) return no(op.refuse);
  out.stamp = stamp;
  return out;
}
/** The cells a read skips: BINANCE's registered UNDERPOWERED list; on a check venue every cell its cells pass did not
 *  clear (`underpowered: false`), listed or not — from its cells file, or the bytes of it a shard has hashed. */
export function notReadOf(R: Registered, venue: string, cells: string | Buffer | undefined): (cell: string) => boolean {
  if (BINDING.cells(venue) === 'registration') { const u = new Set(R.underpowered); return (k) => u.has(k); }
  const buf = Buffer.isBuffer(cells) ? cells : fs.readFileSync(cells ?? '');
  const listed = new Map(((JSON.parse(buf.toString('utf8')) as { cells?: Array<{ cell: string; underpowered?: boolean }> }).cells ?? []).map((x) => [x.cell, x.underpowered] as const));
  return (k) => listed.get(k) !== false;
}

// ── review-1: a shard inside the contract ─────────────────────────────────────────────────────────────────────────
export interface ShardCtx {
  pass: PassName; venue: string; run: string;
  /** The shard count its parent ran (`--of`): the pass manifest's jobs. */
  of: number;
  repo: string; exec: Exec;
  /** The shard's own arguments: operational and shard arguments only. */
  argv: readonly string[];
  panelFile: string; pairsFile: string; rhoFile?: string;
  R: Registered | null;
  /** The pass dir; absent → where its parent opens it (`PASS_DIR`). */
  dir?: string;
}
/** What a shard reads with: the panel coins, REGISTERED's settings, and (a read shard) the cells it must not read. */
export interface Shard { coins: string[]; settings: Settings; m: number; seed: string; notRead: (cell: string) => boolean }
/**
 * A shard's start: its settings (REGISTERED only), HEAD, a clean tracked tree, then the stamp of its pass dir re-derived
 * from the shard's own context — every `PASS_INPUTS` input hashed from the bytes the shard reads — and compared with the
 * manifest its parent wrote, field by field, with `jobs` against `--of`. A read shard's not-read cells come from the
 * very bytes it hashed. Any difference refuses, naming the field.
 */
export function beginShard(c: ShardCtx): { refuse: string | null; shard?: Shard } {
  const no = (refuse: string): { refuse: string } => ({ refuse });
  const st = settingsOf(c.pass, c.venue, c.argv, c.R, true);
  if (st.refuse !== null) return no(st.refuse);
  const R = c.R as Registered, s = st.settings!;
  let head: string;
  try { head = headOf(c.repo, c.exec); } catch { return no('git rev-parse HEAD failed'); }
  const t = treeRefusal(c.repo, c.exec);
  if (t !== null) return no(t);
  const dir = c.dir ?? PASS_DIR[c.pass](c.run, s), f = path.join(dir, MANIFEST);
  if (!fs.existsSync(f)) return no(`${dir}: no pass manifest — a shard runs only in a pass dir its parent opened`);
  const have = JSON.parse(fs.readFileSync(f, 'utf8')) as { jobs?: unknown; stamp?: unknown };
  if (have.jobs !== c.of) return no(`${f}: pass manifest differs on jobs ${JSON.stringify(have.jobs)} ≠ ${c.of} (--of)`);
  const inputs: Record<string, string> = {};
  let coins: string[] = [], notRead: (cell: string) => boolean = () => false;
  for (const k of PASS_INPUTS[c.pass]) {
    try {
      if (k === 'panel') { const buf = fs.readFileSync(c.panelFile); coins = coinsOf(buf); inputs.panel = sha256Hex(buf); }
      else if (k === 'skeleton') inputs.skeleton = skeletonFilesSha(c.run, coins);
      else if (k === 'cells') {
        const buf = BINDING.cells(c.venue) === 'registration' ? null : fs.readFileSync(cellsFileOf(c.run));
        inputs.cells = buf === null ? sha256Hex(canonicalJson(R.underpowered)) : sha256Hex(buf);
        notRead = notReadOf(R, c.venue, buf ?? undefined);
      } else inputs[k] = sha256Hex(fs.readFileSync(INPUT_FILE[k](c)));
    } catch (e) { return no(`${k}: unreadable in the shard's context (${e instanceof Error ? e.message : String(e)})`); }
  }
  const d = stampDiff(have.stamp, stampOf(c.pass, { venue: c.venue, head, R }, inputs));
  if (d.length > 0) return no(`${f}: stamp differs on ${d.join(', ')} — the shard's own context is not the one its parent checked`);
  return { refuse: null, shard: { coins, settings: s, m: s.m, seed: s.seed, notRead } };
}
/** Runs a pass's shards; a shard that refuses or fails (non-zero exit) is the parent's refusal, never a throw. */
export async function runShardsChecked(run: ReadDeps['runShards'], mode: string, args: readonly string[], jobs: number): Promise<string | null> {
  try { await run(mode, args, jobs); return null; } catch (e) { return `${mode}: ${e instanceof Error ? e.message : String(e)} — a shard refused or failed (its reason is on stderr)`; }
}

// ── 4. the read shard's loop ──────────────────────────────────────────────────────────────────────────────────────
/**
 * One read shard: per coin of the shard (`coin index % of === shard`) with a skeleton, per (tf, bracket, side), the
 * cell's call records and drops — and NEVER a `readOfCoin` call for a cell `notRead` marks. Returns the drops per cell.
 */
export function readShardCoins<C, B extends { id: string }>(
  o: { coins: readonly string[]; shard: number; of: number; brackets: readonly B[]; notRead: (cell: string) => boolean; m: number; seed: string },
  d: {
    skeletonOf: (coin: string) => CoinSkeleton | null;
    ctxOf: (coin: string, sk: CoinSkeleton) => C;
    readOfCoin: (c: C, coinIdx: number, tf: string, br: B, side: TradeSide, m: number, seed: string) => { recs: number[]; drops: Partial<Record<string, number>> };
    emit: (cell: string, recs: number[]) => void;
  },
): Map<string, Record<string, number>> {
  const drops = new Map<string, Record<string, number>>();
  o.coins.forEach((coin, ci) => {
    if (ci % o.of !== o.shard) return;
    const sk = d.skeletonOf(coin);
    if (sk === null || Object.keys(sk.tfs).length === 0) return;
    const c = d.ctxOf(coin, sk);
    for (const tf of Object.keys(sk.tfs)) for (const br of o.brackets) for (const side of SIDES) {
      const k = `${tf}|${side}|${br.id}`;
      if (o.notRead(k)) continue;
      const r = d.readOfCoin(c, ci, tf, br, side, o.m, o.seed);
      if (r.recs.length > 0) d.emit(k, r.recs);
      const dd = drops.get(k) ?? {};
      for (const [x, v] of Object.entries(r.drops)) dd[x] = (dd[x] ?? 0) + (v ?? 0);
      drops.set(k, dd);
    }
  });
  return drops;
}

// ── CH3: the read ────────────────────────────────────────────────────────────────────────────────────────────────
export interface ReadOpts {
  R: Registered; repo: string; run: string; jobs: number; venue: string;
  /** The R0 panel file (registered sha). A check venue's cells input is its run's own (`cellsFileOf`). */
  panelFile: string;
  /** The read's own arguments: operational only. */
  argv: readonly string[];
  /** Extra arguments every read shard gets (the venue). */
  shardArgs: readonly string[];
  out: string;
  /** AOE-BINANCE-REBIND-W1 A2 — off by default. When true, each hold's shard outputs are deleted as soon as that hold's
   *  evaluation completes: its completion files first (the hold then reads as not done, so a rerun recomputes it), then
   *  the record files the evaluation read. The output is byte-identical either way. */
  sweepRecords?: boolean;
  /** AOE-BINANCE-REBIND-W1 A7 — off by default (`--lean-eval`). When true, each cell's random arm never sits in the heap
   *  as Trades: `withLeanArms`. Needs node --expose-gc (`leanEvalRefusal`). The output is byte-identical either way. */
  leanEval?: boolean;
  /** Records per chunk of the lean eval's random arm (default LEAN_CHUNK; any value gives the same Trades in the same
   *  order — tests shrink it). */
  leanChunkRecs?: number;
}
export interface ReadDeps { exec: Exec; runShards: (mode: string, args: readonly string[], jobs: number) => Promise<void>; log: (line: string) => void }
/** AOE-BINANCE-REBIND-W1 A4: a cell's shard files, in the order given (shard order), read straight into ONE array —
 *  no per-file buffer kept, no concatenated copy. The bytes, and so the input order the sort sees, are the old path's. */
export function readRecords(files: readonly string[]): Float64Array {
  const sizes = files.map((f) => fs.statSync(f).size);
  sizes.forEach((b, j) => { if (b % 8 !== 0) throw new RangeError(`${files[j]}: ${b} B is not whole Float64 values`); });
  const recs = new Float64Array(sizes.reduce((n, b) => n + b, 0) / 8), u8 = new Uint8Array(recs.buffer);
  let at = 0;
  files.forEach((f, j) => {
    const fd = fs.openSync(f, 'r');
    try {
      for (let got = 0; got < sizes[j];) {
        const r = fs.readSync(fd, u8, at + got, sizes[j] - got, got);
        if (r === 0) throw new Error(`${f}: ended at ${got} of ${sizes[j]} B`);
        got += r;
      }
    } finally { fs.closeSync(fd); }
    at += sizes[j];
  });
  return recs;
}

// ── A7: the lean eval — T14's iterate-only random arm (registry/registry-lean.ts), on T4's records ───────────────────
/** Records per chunk when the lean eval's random arm is written to and rebuilt from its scratch file. */
export const LEAN_CHUNK = 1 << 16;
/** The suffix of a cell's random-arm scratch file in its hold dir (`<cell>.random-scratch`). */
export const LEAN_SCRATCH = '.random-scratch';
/** The lean eval's start check, for the CLI and readPass alike: its memory fit counts on its collections (`releaseHeap`),
 *  which are a silent no-op without node --expose-gc — so it refuses rather than run unfitted. */
export const leanEvalRefusal = (leanEval: boolean | undefined): string | null =>
  leanEval === true && typeof (globalThis as { gc?: unknown }).gc !== 'function'
    ? '--lean-eval needs node --expose-gc (NODE_OPTIONS or the node command line): the lean eval\'s memory fit counts on its collections'
    : null;
/** `length` bytes of `fd` from `position` into `into` at `at`; a short file throws. */
function readAt(fd: number, into: Uint8Array, at: number, length: number, position: number, file: string): void {
  for (let got = 0; got < length;) {
    const r = fs.readSync(fd, into, at + got, length - got, position + got);
    if (r === 0) throw new Error(`${file}: ended at ${position + got} of ${position + length} B`);
    got += r;
  }
}
/** What `tradesOf` needs besides the records: one cell's bracket, the panel's coins, the side, slippage and venue. */
export interface ArmArgs { br: Bracket; coins: readonly string[]; side: TradeSide; slippagePct: number; venue: string }
/** The cell arm as `tradesOf` builds it, and the arm-1 records — in the canonical order `sortRecordsInPlace` leaves
 *  them, which is the order `tradesOf(recs, 1, …)` reads them in — written to `scratch` chunk by chunk. The record
 *  array is local: unreachable once this returns. */
function splitToScratch(files: readonly string[], scratch: string, a: ArmArgs, chunkRecs: number): { cell: Trade[]; nRandom: number } {
  const recs = sortRecordsInPlace(readRecords(files));
  const cell = tradesOf(recs, 0, a.br, a.coins, a.side, a.slippagePct, a.venue);
  const fd = fs.openSync(scratch, 'w');
  let nRandom = 0;
  try {
    const out = new Float64Array(chunkRecs * REC), u8 = new Uint8Array(out.buffer);
    let k = 0;
    const flush = (): void => {
      for (let put = 0; put < k * REC * 8;) put += fs.writeSync(fd, u8, put, k * REC * 8 - put);
      k = 0;
    };
    for (let i = 0; i < recs.length; i += REC) {
      if (recs[i] !== 1) continue;
      out.set(recs.subarray(i, i + REC), k * REC);
      k++; nRandom++;
      if (k === chunkRecs) flush();
    }
    flush();
  } finally { fs.closeSync(fd); }
  return { cell, nRandom };
}
/** The random arm's Trades from `scratch`, `chunkRecs` records at a time, through `tradesOf` (which reads record by
 *  record, so any chunking gives the same Trades in the same order). */
function* scratchTrades(scratch: string, n: number, a: ArmArgs, chunkRecs: number): Generator<Trade> {
  const fd = fs.openSync(scratch, 'r');
  try {
    const chunk = new Float64Array(chunkRecs * REC), u8 = new Uint8Array(chunk.buffer);
    for (let at = 0; at < n; at += chunkRecs) {
      const k = Math.min(chunkRecs, n - at);
      readAt(fd, u8, 0, k * REC * 8, at * REC * 8, scratch);
      yield* tradesOf(k === chunkRecs ? chunk : chunk.subarray(0, k * REC), 1, a.br, a.coins, a.side, a.slippagePct, a.venue);
    }
  } finally { fs.closeSync(fd); }
}
/**
 * One cell's two arms for `body`, the random one held out of the heap (A7, T14's design): the cell arm as an array;
 * the random arm as lean-heap.ts `iterateOnly` — each `for … of` rebuilds it from the scratch file, any other read
 * throws (expectancy.ts `versusBaseline` reads it by iteration only, `score` and `strataMultiple`). A collection before
 * the records are read (between cells) and one once the record array is dropped keep the off-heap and heap peaks
 * apart (`releaseHeap`). The scratch file is removed when the cell ends: on a return, a refusal or a throw.
 */
export function withLeanArms<T>(files: readonly string[], scratch: string, a: ArmArgs, chunkRecs: number, body: (cell: Trade[], random: readonly Trade[]) => T): T {
  if (!(Number.isInteger(chunkRecs) && chunkRecs > 0)) throw new Error(`lean eval: chunkRecs ${chunkRecs} is not a positive integer`);
  try {
    releaseHeap();
    const { cell, nRandom } = splitToScratch(files, scratch, a, chunkRecs);
    releaseHeap();
    return body(cell, iterateOnly(() => scratchTrades(scratch, nRandom, a, chunkRecs)));
  } finally { fs.rmSync(scratch, { force: true }); }
}

export async function readPass(o: ReadOpts, d: ReadDeps): Promise<number> {
  const { R, run, jobs, venue } = o;
  const ind = (why: string): number => { d.log(`EXPECTANCY_BENCH_VERDICT=INDETERMINATE — ${why}`); return 3; };
  const lean = leanEvalRefusal(o.leanEval);
  if (lean !== null) return ind(lean);
  const st = settingsOf('read', venue, o.argv, R);
  if (st.refuse !== null) return ind(st.refuse);
  const pre = readPreflight(o.repo, d.exec);
  if (pre.refuse !== null) return ind(pre.refuse);
  // Every input through one check: the registered panel, the per-coin skeleton (its sha recomputed, never a cached
  // figure; its stamp), the cells not read (registered on BINANCE; a check venue's own cells pass, by its stamp), then
  // the pass manifest.
  const b = beginPass({ pass: 'read', venue, run, jobs, repo: o.repo, exec: d.exec, argv: o.argv, panelFile: o.panelFile, pairsFile: '', R, dir: PASS_DIR.read(run, st.settings!) });
  if (b.refuse !== null) return ind(b.refuse);
  const s = b.settings!, coins = b.coins, sks = b.sks!, skSha = b.skeletonSha!, under = b.under!, stamp = b.stamp!;
  const tfs = [...new Set(sks.flatMap((x) => Object.keys(x.tfs)))].sort();
  // Σ skeleton calls per (tf, side) over the panel: what every read cell of that (tf, side) must account for.
  const calls = new Map<string, number>();
  for (const x of sks) for (const [tf, t] of Object.entries(x.tfs)) for (const [, si] of t.calls) { const k = `${tf}|${SIDES[si]}`; calls.set(k, (calls.get(k) ?? 0) + 1); }
  const rows: Array<Record<string, unknown>> = [];
  const seedU32 = parseInt(crypto.createHash('sha256').update(`${s.seed}|boot`).digest('hex').slice(0, 8), 16);
  for (const hold of HOLDS_H) {
    const dir = path.join(PASS_DIR.read(run, s), String(hold));
    // R1: a killed read (SIGKILL: no `finally`) can leave a cell's scratch file behind. A scratch is never an input —
    // each cell writes its own — so under --lean-eval the hold dir is cleared of them before its shards and first cell.
    if (o.leanEval === true && fs.existsSync(dir)) for (const f of fs.readdirSync(dir)) if (f.endsWith(LEAN_SCRATCH)) fs.rmSync(path.join(dir, f), { force: true });
    if (!shardsDone(dir, jobs, (i) => `drops.${i}.json`)) {
      const r = await runShardsChecked(d.runShards, 'read-shard', ['--run', run, '--hold', String(hold), ...o.shardArgs], jobs);
      if (r !== null) return ind(r);
    }
    if (!shardsDone(dir, jobs, (i) => `drops.${i}.json`)) return ind(`${dir}: a read shard wrote no completion file`);
    const drops = Array.from({ length: jobs }, (_, i) => JSON.parse(fs.readFileSync(path.join(dir, `drops.${i}.json`), 'utf8')) as Record<string, Record<string, number>>);
    const read: string[] = [];
    for (const tf of tfs) for (const br of bracketsOfHold(hold)) for (const side of SIDES) {
      const k = `${tf}|${side}|${br.id}`;
      if (under.has(k)) { rows.push({ cell: k, status: 'UNDERPOWERED' }); continue; }
      const files = Array.from({ length: jobs }, (_, i) => path.join(dir, `${k.replace(/[|@]/g, '_')}.${i}.bin`)).filter((f) => fs.existsSync(f));
      read.push(...files);
      // One body for both paths (A7): the default keeps both arms as arrays from the one sorted record array; the lean
      // eval holds the random arm out of the heap (`withLeanArms`). Same Trades, same order, the same row.
      const evalCell = (cell: Trade[], random: readonly Trade[]): string | null => {
        const dd: Record<string, number> = {}; for (const x of drops) for (const [y, v] of Object.entries(x[k] ?? {})) dd[y] = (dd[y] ?? 0) + v;
        const dropped = Object.values(dd).reduce((n, v) => n + v, 0), want = calls.get(`${tf}|${side}`) ?? 0;
        if (cell.length + dropped !== want) return `coverage: ${k} accounts for ${cell.length} call records + ${dropped} drops of ${want} skeleton calls`;
        const ne = netE(cell);
        if (!identifiable(tf)) {
          rows.push({ cell: k, status: 'INDETERMINATE', reason: `NOT_IDENTIFIABLE — ${tf} decides once per UTC day, so every random entry is the cell's own entry and ΔE ≡ 0 by construction`, n: ne.n, e: ne.e, p: ne.p, k: ne.k, pStar: ne.pStar, cMean: ne.cMean, counts: ne.counts, drops: dd });
          return null;
        }
        const v = versusBaseline(cell, random, { minNEff: s.minNEff, minDays: s.minDays, B: s.B, seed: seedU32 });
        rows.push({ cell: k, status: v.verdict, reason: v.reason, n: v.n, nEff: v.nEff, days: v.days, e: v.e, eRandom: v.eRandom, deltaE: v.deltaE, lbE: v.lbE, lbDeltaE: v.lbDeltaE, p: ne.p, k: ne.k, pStar: ne.pStar, cMean: ne.cMean, counts: ne.counts, drops: dd });
        return null;
      };
      const eager = (): string | null => {
        const recs = sortRecordsInPlace(readRecords(files));
        return evalCell(tradesOf(recs, 0, br, coins, side, s.slippagePct, venue), tradesOf(recs, 1, br, coins, side, s.slippagePct, venue));
      };
      const refusal = o.leanEval === true
        ? withLeanArms(files, path.join(dir, `${k.replace(/[|@]/g, '_')}${LEAN_SCRATCH}`), { br, coins, side, slippagePct: s.slippagePct, venue }, o.leanChunkRecs ?? LEAN_CHUNK, evalCell)
        : eager();
      if (refusal !== null) return ind(refusal);
    }
    // A2: every cell of this hold is evaluated (a refusal above returned first and left the hold as it is). Its
    // completion files go first, so a hold swept part-way still reads as not done; then the records just read.
    if (o.sweepRecords === true) {
      for (let i = 0; i < jobs; i++) fs.rmSync(path.join(dir, `drops.${i}.json`), { force: true });
      for (const f of read) fs.rmSync(f);
    }
  }
  const readCells = rows.filter((r) => r.status === 'PASS' || r.status === 'FAIL').length;
  const counts = { read: readCells, UNDERPOWERED: rows.filter((r) => r.status === 'UNDERPOWERED').length, INDETERMINATE: rows.filter((r) => r.status === 'INDETERMINATE').length, PASS: rows.filter((r) => r.status === 'PASS').length };
  writeJson(o.out, { wave: 'AOE-EXPECTANCY-BENCH-W1', venue, registration: R.path, stamp, skeletonSha: skSha, K: readCells, Kalpha: readCells * ALPHA, alpha: ALPHA, counts, rows });
  d.log(`EXPECTANCY_BENCH_VERDICT=READ — ${venue} ${JSON.stringify(counts)} K=${readCells} K·α=${(readCells * ALPHA).toFixed(2)}`);
  return 0;
}
