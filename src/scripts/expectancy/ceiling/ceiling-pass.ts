// expectancy/ceiling/ceiling-pass.ts — AOE-EXPECTANCY-CEILING-W1: the ceiling's passes, inside T4-R2's contract.
//
// Every stage stands on T4's read pass of the same run (bench-pass.ts `beginPass('read')` in the parent, `beginShard`
// in every shard): the registered panel, the skeleton recomputed from its per-coin files at HEAD (on BINANCE its sha
// against REGISTERED's), the cells not read, a clean tracked tree. On top, ONE ceiling stamp per stage: T4's read stamp
// plus `ceiling` = sha256(canonicalJson(CEILING_REGISTERED)), the stage, T4's read output (its sha256, pinned by
// CEILING_REGISTERED) and the stage's plan (the cells it reads and, after the fit, the frozen conditions). A refusal
// anywhere reads INDETERMINATE (exit 3). Nothing is written before every input passed; a stage dir under another stamp
// is refused and left as it is.
//
//   fit      BINANCE, entries before the split: per cell, every condition of the family under SERVED and NO_LAG, the
//            cut points, the chosen condition — frozen into the held-out plan.
//   heldout  BINANCE, entries from the split whose hold and every look-ahead bar end by T_DIAG_END: CEILING, the frozen
//            SERVED and NO_LAG conditions, the component map.
//   check    the verdict per cell; for each cell whose SERVED key wins, the frozen condition on BYBIT's held-out block
//            (a stage of its own in <run>/check-BYBIT, on T4's skeleton and cells passes of that run).
// Each stage: an inputs pass (per coin, the block's calls and their vectors), then per hold a sim pass (per coin, T4's
// `readOfCoin` on the block's calls) and an eval pass (per cell), then the merge. Every pass shards over child processes
// and writes under its stage dir; the merge reads them in a fixed order, so a rerun is byte-equal.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  beginPass, beginShard, canonicalJson, openPass, readPreflight, registrationShaOf, settingsOf, sha256Hex, shardsDone, stampDiff,
  MANIFEST, PASS_DIR, type Exec, type Settings, type Stamp,
} from '../bench/bench-pass.js';
import { REC, SIDES, bracketsOfHold, coinCtx, readOfCoin, readSkeleton, writeJson, type CoinSkeleton } from '../bench/bench-read.js';
import { MIN_MS, VENUE, rebindOf, type Rebind, type Registered } from '../bench/bench-spec.js';
import { tfBars } from '../bench/bench-window.js';
import type { CoinData } from '../bench/bench-archive.js';
import type { Drop } from '../bench/bench-sim.js';
import { bracketById } from '../brackets.js';
import type { TradeSide, VersusOpts } from '../expectancy.js';
import { HOLDS_H } from '../../regime-diag/diag-spec.js';
import { FAMILY, SLOT_LOOKBACKS, VEC, conditionName, maxLookAheadMs, shiftBars, slotOf, type CeilingRegistered, type FamilyKey } from './ceiling-spec.js';
import { callVector, ceilingKeep } from './ceiling-inputs.js';
import {
  XREC, cellDataOf, checkOf, fitCell, heldoutCell, readFrozen, tokenOf, verdictName, verdictOf,
  type FinalRow, type FitRow, type Frozen, type HeldoutRow, type Reading,
} from './ceiling-read.js';
import { intervalMsFor } from '../../../lib/candle-guard.js';

export type Stage = 'fit' | 'heldout' | 'check';
export interface CeilingDeps {
  exec: Exec;
  log: (line: string) => void;
  /** Runs `<mode> …args --shard i --of jobs` for every shard; rejects when one fails or refuses. */
  runShards: (mode: string, args: readonly string[], jobs: number) => Promise<void>;
  /** The checkout whose HEAD every stamp names. */
  repo: string;
  /** T4's cache root: the R0 panel and pairs files, and T4's read outputs. */
  cacheRoot: string;
  loadCoin: (venue: string, coin: string) => CoinData | null;
  R: Registered | null;
  CR: CeilingRegistered;
  /** bench-read.ts `readOfCoin`, injected in tests. */
  readOfCoin?: typeof readOfCoin;
}

// ── paths ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export const panelFileOf = (root: string, venue: string): string => path.join(root, venue === VENUE ? 'panel.txt' : `panel-${venue}.txt`);
export const pairsFileOf = (root: string, venue: string): string => path.join(root, venue === VENUE ? 'pairs.txt' : `pairs-${venue}.txt`);
export const stageDir = (run: string, stage: Stage): string => path.join(run, `ceiling-${stage}`);
/** A check venue's T4 run inside the ceiling run: its skeleton and cells passes, and its check stage. */
export const checkRunOf = (run: string, venue: string): string => path.join(run, `check-${venue}`);
export const outFileOf = (run: string, stage: Stage): string => path.join(stageDir(run, stage), `${stage}.json`);
const cellFile = (cell: string): string => cell.replace(/[|@]/g, '_');
const readJson = <T>(f: string): T => JSON.parse(fs.readFileSync(f, 'utf8')) as T;
const shaFile = (f: string): string => sha256Hex(fs.readFileSync(f));
/** T4's bootstrap seed: the uint32 of sha256(`<seed>|boot`), as bench-pass.ts `readPass` derives it. */
export const bootSeedOf = (seed: string): number => parseInt(crypto.createHash('sha256').update(`${seed}|boot`).digest('hex').slice(0, 8), 16);
export const versusOptsOf = (s: Settings): VersusOpts => ({ minNEff: s.minNEff, minDays: s.minDays, B: s.B, seed: bootSeedOf(s.seed) });

// ── T4's read output: which cells T4 read (design item 1) ─────────────────────────────────────────────────────────
export interface T4Cells { venue: string; file: string; sha: string; read: string[]; underpowered: string[]; indeterminate: Array<{ cell: string; reason: string }> }
/** T4's read output pin for `venue`: CEILING_REGISTERED.t4Reads — except the fit venue under BINANCE_REBIND
 *  (AOE-BINANCE-REBIND-W1), whose pin is the rebind's read: refused while that is null, never the superseded pin. */
export function t4ReadPinOf(venue: string, d: Pick<CeilingDeps, 'CR' | 'R'>, rebind: Rebind | null = rebindOf(d.R)): { refuse: string | null; pin?: { file: string; sha256: string } } {
  const rb = venue === VENUE ? rebind : null;
  if (rb !== null) {
    if (rb.read === null) return { refuse: `T4 read: ${venue} is pending its rebind (${rb.path}: BINANCE_REBIND.read is null) — the superseded ${d.CR.t4Reads[venue]?.file ?? 'read'} is never read` };
    return { refuse: null, pin: rb.read };
  }
  const pin = d.CR.t4Reads[venue];
  return pin ? { refuse: null, pin } : { refuse: `T4 read: no pinned read output for ${venue}` };
}
/** T4's read output for `venue`, by its pinned sha256 (`t4ReadPinOf`): the cells read (PASS or FAIL), UNDERPOWERED,
 *  INDETERMINATE (with T4's cause). On the fit venue its UNDERPOWERED list must be REGISTERED's, both ways; under the
 *  rebind, the read must name the rebound skeleton. */
export function t4CellsOf(venue: string, d: Pick<CeilingDeps, 'CR' | 'R' | 'cacheRoot'>, rebind: Rebind | null = rebindOf(d.R)): { refuse: string | null; cells?: T4Cells } {
  const p = t4ReadPinOf(venue, d, rebind);
  if (p.refuse !== null) return { refuse: p.refuse };
  const pin = p.pin!, rb = venue === VENUE ? rebind : null;
  const file = path.join(d.cacheRoot, pin.file);
  if (!fs.existsSync(file)) return { refuse: `T4 read ${file}: no such file` };
  const buf = fs.readFileSync(file), sha = sha256Hex(buf);
  if (sha !== pin.sha256) return { refuse: `T4 read ${file}: sha256 ${sha} ≠ pinned ${pin.sha256}` };
  const j = JSON.parse(buf.toString('utf8')) as { venue?: string; stamp?: { registrationSha?: string }; skeletonSha?: string; rows?: Array<{ cell: string; status: string; reason?: string }> };
  if (j.venue !== venue) return { refuse: `T4 read ${file}: venue ${j.venue} ≠ ${venue}` };
  if (j.stamp?.registrationSha !== d.CR.t4RegistrationSha) return { refuse: `T4 read ${file}: registrationSha ${j.stamp?.registrationSha} ≠ ${d.CR.t4RegistrationSha}` };
  if (rb !== null && j.skeletonSha !== rb.skeletonSha) return { refuse: `T4 read ${file}: skeleton ${j.skeletonSha} ≠ rebound ${rb.skeletonSha} (${rb.path})` };
  const rows = j.rows ?? [];
  const read = rows.filter((r) => r.status === 'PASS' || r.status === 'FAIL').map((r) => r.cell).sort();
  const underpowered = rows.filter((r) => r.status === 'UNDERPOWERED').map((r) => r.cell).sort();
  const indeterminate = rows.filter((r) => r.status === 'INDETERMINATE').map((r) => ({ cell: r.cell, reason: r.reason ?? '' })).sort((a, b) => (a.cell < b.cell ? -1 : 1));
  if (read.length + underpowered.length + indeterminate.length !== rows.length) return { refuse: `T4 read ${file}: a row with a status that is none of PASS, FAIL, UNDERPOWERED, INDETERMINATE` };
  if (venue === d.CR.fitVenue) {
    const reg = new Set(d.R?.underpowered ?? []);
    const mine = new Set(underpowered);
    const off = [...reg].filter((k) => !mine.has(k)).concat(underpowered.filter((k) => !reg.has(k)));
    if (off.length > 0) return { refuse: `T4 read ${file}: its UNDERPOWERED cells differ from REGISTERED.underpowered on ${off.length} (first: ${off.slice(0, 3).join(', ')})` };
    const bad = read.filter((k) => reg.has(k));
    if (bad.length > 0) return { refuse: `T4 read ${file}: ${bad.length} read cell(s) are REGISTERED UNDERPOWERED (first: ${bad[0]})` };
  }
  return { refuse: null, cells: { venue, file, sha, read, underpowered, indeterminate } };
}

// ── the stamp ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** A stage's stamp: T4's read stamp of the run, plus the ceiling's registration, the stage, T4's read output, the plan. */
export function ceilingStampOf(t4: Stamp, stage: Stage, t4readSha: string, planSha: string, CR: CeilingRegistered): Stamp {
  return { ...t4, inputs: { ...t4.inputs, ceiling: sha256Hex(canonicalJson(CR)), stage, t4read: t4readSha, plan: planSha } };
}
/** CEILING_REGISTERED binds T4's REGISTERED: the live REGISTERED must hash to the registrationSha it names. */
export function bindRefusal(R: Registered | null, CR: CeilingRegistered): string | null {
  if (R === null) return 'no T4 registration (bench-spec.ts REGISTERED is null)';
  const sha = registrationShaOf(R);
  return sha === CR.t4RegistrationSha ? null : `T4's REGISTERED hashes to ${sha}, not ${CR.t4RegistrationSha} (CEILING_REGISTERED.t4RegistrationSha)`;
}

// ── the plan ───────────────────────────────────────────────────────────────────────────────────────────────────────
export interface Plan {
  wave: string; stage: Stage; venue: string;
  /** 'fit' (entries before the split) or 'heldout' (from it, every look-ahead bar by T_DIAG_END). */
  block: 'fit' | 'heldout';
  splitMs: number; endMs: number;
  cells: string[];
  /** Per cell, the frozen conditions (held-out and check). */
  frozen: Record<string, Partial<Record<FamilyKey, Frozen>>>;
  /** The upstream outputs the plan was frozen from, by sha256. */
  upstream: Record<string, string>;
}
/** Whether a call at `tMs` of `tf` is in the plan's block, and if it was excluded for a look-ahead past endMs. */
export function blockOf(plan: Pick<Plan, 'block' | 'splitMs' | 'endMs'>, tf: string, tMs: number): 'in' | 'out' | 'excluded' {
  if (plan.block === 'fit') return tMs < plan.splitMs ? 'in' : 'out';
  if (tMs < plan.splitMs) return 'out';
  return tMs + maxLookAheadMs(tf) > plan.endMs ? 'excluded' : 'in';
}

// ── the parent of a stage ──────────────────────────────────────────────────────────────────────────────────────────
interface StageCtx { stage: Stage; venue: string; run: string; jobs: number; argv: readonly string[]; plan: Plan }
interface StageDone { refuse: string | null; t4?: Stamp; stamp?: Stamp; settings?: Settings; rows?: Array<Record<string, unknown>>; coins?: string[] }

const venueArgs = (venue: string): string[] => ['--venue', venue];
/** Opens a stage over T4's read pass of `run`, runs its passes and merges them. */
async function runStage(c: StageCtx, d: CeilingDeps): Promise<StageDone> {
  const no = (refuse: string): StageDone => ({ refuse });
  const R = d.R as Registered;
  const t4c = t4CellsOf(c.venue, d);
  if (t4c.refuse !== null) return no(t4c.refuse);
  const st = settingsOf('read', c.venue, c.argv, R);
  if (st.refuse !== null) return no(st.refuse);
  const b = beginPass({ pass: 'read', venue: c.venue, run: c.run, jobs: c.jobs, repo: d.repo, exec: d.exec, argv: c.argv, panelFile: panelFileOf(d.cacheRoot, c.venue), pairsFile: pairsFileOf(d.cacheRoot, c.venue), R, dir: PASS_DIR.read(c.run, st.settings!) });
  if (b.refuse !== null) return no(b.refuse);
  const under = b.under!;
  const notReadCells = c.plan.cells.filter((k) => under.has(k));
  if (notReadCells.length > 0) return no(`plan: ${notReadCells.length} cell(s) T4 did not read on ${c.venue} (first: ${notReadCells[0]})`);
  const planText = `${canonicalJson(c.plan)}\n`;
  const stamp = ceilingStampOf(b.stamp!, c.stage, t4c.cells!.sha, sha256Hex(planText), d.CR);
  const dir = stageDir(c.run, c.stage);
  const op = openPass(dir, { jobs: c.jobs, stamp });
  if (op.refuse !== null) return no(op.refuse);
  const planFile = path.join(dir, 'plan.json');
  if (!fs.existsSync(planFile)) fs.writeFileSync(planFile, planText);
  else if (fs.readFileSync(planFile, 'utf8') !== planText) return no(`${planFile}: differs from the plan its manifest names`);

  const args = ['--run', c.run, ...venueArgs(c.venue)];
  const fail = async (mode: string, extra: string[] = []): Promise<string | null> => {
    try { await d.runShards(`${c.stage}-${mode}-shard`, [...args, ...extra], c.jobs); return null; } catch (e) { return `${c.stage} ${mode}: ${e instanceof Error ? e.message : String(e)} — a shard refused or failed`; }
  };
  const doneName = (i: number): string => `done.${i}.json`;
  const inputsDir = path.join(dir, 'inputs');
  if (!shardsDone(inputsDir, c.jobs, doneName)) { const r = await fail('inputs'); if (r) return no(r); }
  if (!shardsDone(inputsDir, c.jobs, doneName)) return no(`${inputsDir}: an inputs shard wrote no completion file`);
  const holds = HOLDS_H.filter((h) => c.plan.cells.some((k) => bracketById(k.split('|')[2])?.holdH === h));
  for (const hold of holds) {
    const hd = path.join(dir, String(hold));
    if (!shardsDone(path.join(hd, 'eval'), c.jobs, doneName)) {
      if (!shardsDone(path.join(hd, 'sim'), c.jobs, (i) => `stats.${i}.json`)) { const r = await fail('sim', ['--hold', String(hold)]); if (r) return no(r); }
      const r = await fail('eval', ['--hold', String(hold)]);
      if (r) return no(r);
    }
    if (!shardsDone(path.join(hd, 'eval'), c.jobs, doneName)) return no(`${hd}: an eval shard wrote no completion file`);
    // The hold's call records have been read: they are swept, as T4's read swept its records hold by hold.
    const sim = path.join(hd, 'sim');
    if (fs.existsSync(sim)) for (const f of fs.readdirSync(sim)) if (f.endsWith('.bin')) fs.rmSync(path.join(sim, f));
  }
  // ── merge: coverage per cell, then the rows in plan order ──
  const blockCalls = new Map<string, number>(), excluded = new Map<string, number>();
  for (let i = 0; i < c.jobs; i++) {
    const m = readJson<{ coins: Record<string, Record<string, { block: number[]; excluded: number[] }>> }>(path.join(inputsDir, doneName(i)));
    for (const tfs of Object.values(m.coins)) for (const [tf, x] of Object.entries(tfs)) SIDES.forEach((side, si) => {
      const k = `${tf}|${side}`;
      blockCalls.set(k, (blockCalls.get(k) ?? 0) + x.block[si]);
      excluded.set(k, (excluded.get(k) ?? 0) + x.excluded[si]);
    });
  }
  const rows: Array<Record<string, unknown>> = [];
  for (const cell of c.plan.cells) {
    const hold = bracketById(cell.split('|')[2])!.holdH, hd = path.join(dir, String(hold));
    const drops: Partial<Record<Drop, number>> = {};
    for (let i = 0; i < c.jobs; i++) {
      const s = readJson<Record<string, Partial<Record<Drop, number>>>>(path.join(hd, 'sim', `stats.${i}.json`));
      for (const [x, v] of Object.entries(s[cell] ?? {})) drops[x as Drop] = (drops[x as Drop] ?? 0) + (v ?? 0);
    }
    const e = readJson<{ n: number }>(path.join(hd, 'eval', `${cellFile(cell)}.json`));
    const [tf, side] = cell.split('|');
    const want = blockCalls.get(`${tf}|${side}`) ?? 0;
    const dropped = Object.values(drops).reduce((n, v) => n + (v ?? 0), 0);
    if (e.n + dropped !== want) return no(`coverage: ${cell} accounts for ${e.n} call records + ${dropped} drops of ${want} block calls`);
    // Drop names in one order, whatever shard met them first: a rerun on another shard count is byte-equal.
    const sortedDrops = Object.fromEntries(Object.entries(drops).sort(([a], [z]) => (a < z ? -1 : 1)));
    rows.push({ cell, blockCalls: want, excludedLookAhead: excluded.get(`${tf}|${side}`) ?? 0, drops: sortedDrops, ...e });
  }
  return { refuse: null, t4: b.stamp!, stamp, settings: st.settings!, rows, coins: b.coins };
}

// ── the stages ─────────────────────────────────────────────────────────────────────────────────────────────────────
export interface StageOpts { run: string; jobs: number; argv: readonly string[] }
const ind = (d: CeilingDeps, stage: string, why: string): number => { d.log(`EXPECTANCY_CEILING_VERDICT=INDETERMINATE — ${stage}: ${why}`); return 3; };
function preflight(d: CeilingDeps): string | null {
  const bind = bindRefusal(d.R, d.CR);
  if (bind !== null) return bind;
  return readPreflight(d.repo, d.exec).refuse;
}
const basePlan = (d: CeilingDeps, stage: Stage, venue: string, block: Plan['block'], cells: string[]): Plan => ({
  wave: 'AOE-EXPECTANCY-CEILING-W1', stage, venue, block, splitMs: d.CR.splitMs, endMs: (d.R as Registered).windows.tDiagEndMs, cells: [...cells].sort(), frozen: {}, upstream: {},
});

/** An earlier stage's output, its stamp re-derived from the run as it stands: T4's read stamp (beginPass's), the
 *  ceiling registration, T4's read output and the stage's plan file. */
function stageOutput<T>(run: string, stage: Stage, t4: Stamp, t4readSha: string, CR: CeilingRegistered): { refuse: string | null; out?: T & { stamp: Stamp }; sha?: string; plan?: Plan } {
  const f = outFileOf(run, stage), pf = path.join(stageDir(run, stage), 'plan.json');
  if (!fs.existsSync(f) || !fs.existsSync(pf)) return { refuse: `${f}: no ${stage} output in this run — the ${stage} stage runs first` };
  const want = ceilingStampOf(t4, stage, t4readSha, shaFile(pf), CR);
  const out = readJson<T & { stamp: Stamp }>(f);
  const diff = stampDiff(out.stamp, want);
  if (diff.length > 0) return { refuse: `${f}: stamp differs on ${diff.join(', ')}` };
  return { refuse: null, out, sha: shaFile(f), plan: readJson<Plan>(pf) };
}

export async function fitStage(o: StageOpts, d: CeilingDeps): Promise<number> {
  const pre = preflight(d);
  if (pre !== null) return ind(d, 'fit', pre);
  const venue = d.CR.fitVenue;
  const t4c = t4CellsOf(venue, d);
  if (t4c.refuse !== null) return ind(d, 'fit', t4c.refuse);
  const r = await runStage({ stage: 'fit', venue, run: o.run, jobs: o.jobs, argv: o.argv, plan: basePlan(d, 'fit', venue, 'fit', t4c.cells!.read) }, d);
  if (r.refuse !== null) return ind(d, 'fit', r.refuse);
  writeJson(outFileOf(o.run, 'fit'), { wave: 'AOE-EXPECTANCY-CEILING-W1', stage: 'fit', venue, stamp: r.stamp, rows: r.rows });
  const chosen = (key: FamilyKey): number => r.rows!.filter((x) => (x.fit as FitRow).keys[key].chosen !== null).length;
  d.log(`EXPECTANCY_CEILING_VERDICT=READ — fit ${venue} cells=${r.rows!.length} chosen SERVED=${chosen('SERVED')} NO_LAG=${chosen('NO_LAG')} → ${outFileOf(o.run, 'fit')}`);
  return r.rows!.length > 0 ? 0 : 3;
}

export async function heldoutStage(o: StageOpts, d: CeilingDeps): Promise<number> {
  const pre = preflight(d);
  if (pre !== null) return ind(d, 'heldout', pre);
  const venue = d.CR.fitVenue;
  const t4c = t4CellsOf(venue, d);
  if (t4c.refuse !== null) return ind(d, 'heldout', t4c.refuse);
  // T4's read stamp at HEAD, through the same check every stage takes, before the fit output is read.
  const st = settingsOf('read', venue, o.argv, d.R);
  if (st.refuse !== null) return ind(d, 'heldout', st.refuse);
  const b = beginPass({ pass: 'read', venue, run: o.run, jobs: o.jobs, repo: d.repo, exec: d.exec, argv: o.argv, panelFile: panelFileOf(d.cacheRoot, venue), pairsFile: pairsFileOf(d.cacheRoot, venue), R: d.R, dir: PASS_DIR.read(o.run, st.settings!) });
  if (b.refuse !== null) return ind(d, 'heldout', b.refuse);
  const fit = stageOutput<{ rows: Array<{ cell: string; fit: FitRow }> }>(o.run, 'fit', b.stamp!, t4c.cells!.sha, d.CR);
  if (fit.refuse !== null) return ind(d, 'heldout', fit.refuse);
  const plan = basePlan(d, 'heldout', venue, 'heldout', t4c.cells!.read);
  const byCell = new Map(fit.out!.rows.map((x) => [x.cell, x.fit] as const));
  for (const cell of plan.cells) {
    const f = byCell.get(cell);
    if (!f) return ind(d, 'heldout', `fit output has no row for ${cell}`);
    plan.frozen[cell] = { SERVED: { cond: f.keys.SERVED.chosen, cuts: f.keys.SERVED.cuts }, NO_LAG: { cond: f.keys.NO_LAG.chosen, cuts: f.keys.NO_LAG.cuts } };
  }
  plan.upstream = { fit: fit.sha! };
  const r = await runStage({ stage: 'heldout', venue, run: o.run, jobs: o.jobs, argv: o.argv, plan }, d);
  if (r.refuse !== null) return ind(d, 'heldout', r.refuse);
  writeJson(outFileOf(o.run, 'heldout'), { wave: 'AOE-EXPECTANCY-CEILING-W1', stage: 'heldout', venue, stamp: r.stamp, rows: r.rows });
  const wins = r.rows!.filter((x) => (x.heldout as HeldoutRow).keys.SERVED.reading.state === 'wins').length;
  d.log(`EXPECTANCY_CEILING_VERDICT=READ — heldout ${venue} cells=${r.rows!.length} SERVED wins=${wins} (each needs its ${d.CR.checkVenue} check) → ${outFileOf(o.run, 'heldout')}`);
  return r.rows!.length > 0 ? 0 : 3;
}

/** The NO_LAG choice's look-ahead in minutes: its slot's shift × the timeframe's interval (0 for the unconditioned
 *  cell or an input with no lookback). */
export function noLagShiftMinOf(cond: number | null, tf: string): number {
  if (cond === null) return 0;
  const slot = slotOf(FAMILY[cond]);
  if (slot === null) return 0;
  return (shiftBars(SLOT_LOOKBACKS[slot], tf) * (intervalMsFor(tf) ?? NaN)) / MIN_MS;
}

export async function checkStage(o: StageOpts, d: CeilingDeps): Promise<number> {
  const pre = preflight(d);
  if (pre !== null) return ind(d, 'check', pre);
  const venue = d.CR.fitVenue, cv = d.CR.checkVenue;
  const t4c = t4CellsOf(venue, d);
  if (t4c.refuse !== null) return ind(d, 'check', t4c.refuse);
  const st = settingsOf('read', venue, o.argv, d.R);
  if (st.refuse !== null) return ind(d, 'check', st.refuse);
  const b = beginPass({ pass: 'read', venue, run: o.run, jobs: o.jobs, repo: d.repo, exec: d.exec, argv: o.argv, panelFile: panelFileOf(d.cacheRoot, venue), pairsFile: pairsFileOf(d.cacheRoot, venue), R: d.R, dir: PASS_DIR.read(o.run, st.settings!) });
  if (b.refuse !== null) return ind(d, 'check', b.refuse);
  const ho = stageOutput<{ rows: Array<{ cell: string; heldout: HeldoutRow }> }>(o.run, 'heldout', b.stamp!, t4c.cells!.sha, d.CR);
  if (ho.refuse !== null) return ind(d, 'check', ho.refuse);
  const hplan = ho.plan!;
  const need = ho.out!.rows.filter((x) => x.heldout.keys.SERVED.reading.state === 'wins').map((x) => x.cell);
  // The check (design item 8): each SERVED win read once on the check venue's held-out block, if T4 read that cell there.
  const checks = new Map<string, Reading | null>(), checkMissing = new Map<string, number>();
  let checkUpstream: Record<string, string> = {};
  if (need.length > 0) {
    const ct = t4CellsOf(cv, d);
    if (ct.refuse !== null) return ind(d, 'check', `${cv}: ${ct.refuse}`);
    const readThere = new Set(ct.cells!.read);
    for (const k of need) if (!readThere.has(k)) checks.set(k, null);
    const cells = need.filter((k) => readThere.has(k));
    if (cells.length > 0) {
      const crun = checkRunOf(o.run, cv);
      const plan = basePlan(d, 'check', cv, 'heldout', cells);
      for (const k of plan.cells) plan.frozen[k] = { SERVED: hplan.frozen[k].SERVED };
      plan.upstream = { heldout: ho.sha!, fit: hplan.upstream.fit };
      const r = await runStage({ stage: 'check', venue: cv, run: crun, jobs: o.jobs, argv: o.argv, plan }, d);
      if (r.refuse !== null) return ind(d, 'check', `${cv}: ${r.refuse}`);
      writeJson(outFileOf(crun, 'check'), { wave: 'AOE-EXPECTANCY-CEILING-W1', stage: 'check', venue: cv, stamp: r.stamp, rows: r.rows });
      for (const x of r.rows!) { checks.set(x.cell as string, (x.check as Reading)); checkMissing.set(x.cell as string, x.checkMissing as number); }
      checkUpstream = { [`check-${cv}`]: shaFile(outFileOf(crun, 'check')) };
    }
  }
  // ── the verdict per cell (design item 7) ──
  const final: Array<FinalRow & Record<string, unknown>> = [];
  for (const x of ho.out!.rows) {
    const h = x.heldout, tf = x.cell.split('|')[0], br = bracketById(x.cell.split('|')[2])!;
    const noLagShiftMin = noLagShiftMinOf(hplan.frozen[x.cell].NO_LAG!.cond, tf), holdMin = br.holdH * 60;
    const served = h.keys.SERVED.reading.state;
    const chk = served === 'wins' ? checkOf(checks.has(x.cell) ? checks.get(x.cell)! : null) : { met: false as const, cause: 'no BYBIT cell' as const };
    if (served === 'wins' && !checks.has(x.cell)) return ind(d, 'check', `${x.cell}: its SERVED key wins and it has no check reading`);
    const v = verdictOf({ ceiling: h.keys.CEILING.reading.state, served, noLag: h.keys.NO_LAG.reading.state, check: chk, noLagShiftMin, holdMin });
    final.push({
      cell: x.cell, verdict: v, keyVerdicts: { CEILING: h.keys.CEILING.reading.verdict, NO_LAG: h.keys.NO_LAG.reading.verdict, SERVED: h.keys.SERVED.reading.verdict },
      check: served === 'wins' ? (checks.get(x.cell) ?? null) : undefined, checkMissing: checkMissing.get(x.cell), noLagShiftMin, holdMin, name: verdictName(v),
    });
  }
  const plan = basePlan(d, 'check', venue, 'heldout', t4c.cells!.read);
  plan.upstream = { heldout: ho.sha!, fit: hplan.upstream.fit, ...checkUpstream };
  const planText = `${canonicalJson(plan)}\n`;
  const dir = stageDir(o.run, 'check');
  const stamp = ceilingStampOf(b.stamp!, 'check', t4c.cells!.sha, sha256Hex(planText), d.CR);
  const op = openPass(dir, { jobs: o.jobs, stamp });
  if (op.refuse !== null) return ind(d, 'check', op.refuse);
  fs.writeFileSync(path.join(dir, 'plan.json'), planText);
  const tok = tokenOf(final, venue);
  writeJson(outFileOf(o.run, 'check'), {
    wave: 'AOE-EXPECTANCY-CEILING-W1', stage: 'check', venue, stamp, token: tok.line,
    notRead: { UNDERPOWERED: t4c.cells!.underpowered, INDETERMINATE: t4c.cells!.indeterminate },
    noSource: d.CR.noSourceVenues.map((v) => ({ venue: v, status: 'INDETERMINATE', reason: 'R0: no source reaches the corpus window (T4)' })),
    rows: final,
  });
  d.log(tok.line);
  return tok.code;
}

// ── the shards ─────────────────────────────────────────────────────────────────────────────────────────────────────
export const argOf = (k: string, argv: readonly string[]): string | undefined => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
/** A shard's start: T4's `beginShard` on its run, then its stage manifest re-derived from the shard's own context. */
function enterShard(stage: Stage, argv: readonly string[], d: CeilingDeps): { s: Settings; coins: string[]; plan: Plan; dir: string; run: string; venue: string; i: number; of: number } {
  const run = argOf('--run', argv)!, venue = argOf('--venue', argv) ?? VENUE, i = Number(argOf('--shard', argv)), of = Number(argOf('--of', argv));
  const bind = bindRefusal(d.R, d.CR);
  if (bind !== null) throw new Error(`shard refused: ${bind}`);
  const R = d.R as Registered;
  const st = settingsOf('read', venue, [], R);
  if (st.refuse !== null) throw new Error(`shard refused: ${st.refuse}`);
  const b = beginShard({ pass: 'read', venue, run, of, repo: d.repo, exec: d.exec, argv, panelFile: panelFileOf(d.cacheRoot, venue), pairsFile: pairsFileOf(d.cacheRoot, venue), R, dir: PASS_DIR.read(run, st.settings!) });
  if (b.refuse !== null) throw new Error(`shard refused: ${b.refuse}`);
  const dir = stageDir(run, stage);
  const t4 = readJson<{ stamp: Stamp }>(path.join(PASS_DIR.read(run, st.settings!), MANIFEST)).stamp;
  const t4c = t4CellsOf(venue, d);
  if (t4c.refuse !== null) throw new Error(`shard refused: ${t4c.refuse}`);
  const mf = path.join(dir, MANIFEST), pf = path.join(dir, 'plan.json');
  if (!fs.existsSync(mf) || !fs.existsSync(pf)) throw new Error(`shard refused: ${dir} holds no stage manifest and plan — a shard runs only in a stage its parent opened`);
  const have = readJson<{ jobs: number; stamp: Stamp }>(mf);
  if (have.jobs !== of) throw new Error(`shard refused: ${mf} jobs ${have.jobs} ≠ ${of}`);
  const diff = stampDiff(have.stamp, ceilingStampOf(t4, stage, t4c.cells!.sha, shaFile(pf), d.CR));
  if (diff.length > 0) throw new Error(`shard refused: ${mf} stamp differs on ${diff.join(', ')}`);
  const plan = readJson<Plan>(pf);
  const notRead = plan.cells.filter((k) => b.shard!.notRead(k));
  if (notRead.length > 0) throw new Error(`shard refused: the plan names ${notRead.length} cell(s) T4 did not read (first: ${notRead[0]})`);
  return { s: b.shard!.settings, coins: b.shard!.coins, plan, dir, run, venue, i, of };
}

/** The inputs pass: per coin of the shard, per timeframe with a planned cell, the block's calls and their vectors. */
function inputsShard(stage: Stage, argv: readonly string[], d: CeilingDeps): void {
  const x = enterShard(stage, argv, d);
  const dir = path.join(x.dir, 'inputs');
  fs.mkdirSync(dir, { recursive: true });
  const tfsPlanned = new Set(x.plan.cells.map((k) => k.split('|')[0]));
  const meta: Record<string, Record<string, { block: number[]; excluded: number[] }>> = {};
  x.coins.forEach((coin, ci) => {
    if (ci % x.of !== x.i) return;
    const sk = readSkeleton(x.run, coin);
    if (sk === null) return;
    const tfs = Object.keys(sk.tfs).filter((tf) => tfsPlanned.has(tf)).sort();
    if (tfs.length === 0) return;
    let cd: CoinData | null = null;
    for (const tf of tfs) {
      const calls = sk.tfs[tf].calls;
      const counts = { block: [0, 0], excluded: [0, 0] };
      const rows: number[] = [];
      let tb = null as ReturnType<typeof tfBars> | null;
      const memo = new Map<number, number[] | null>();
      for (const call of calls) {
        const where = blockOf(x.plan, tf, sk.t0Ms + call[0] * MIN_MS);
        if (where === 'out') continue;
        if (where === 'excluded') { counts.excluded[call[1]]++; continue; }
        counts.block[call[1]]++;
        cd ??= d.loadCoin(x.venue, coin);
        if (cd === null) throw new Error(`inputs: no ${x.venue} data for ${coin}`);
        tb ??= tfBars(cd.grid, tf);
        rows.push(call[0], call[1], call[2], ...callVector(cd, tb, call, x.plan.endMs, memo));
      }
      (meta[coin] ??= {})[tf] = counts;
      fs.writeFileSync(path.join(dir, `${coin}.${tf}.bin`), Buffer.from(Float64Array.from(rows).buffer));
    }
  });
  writeJson(path.join(dir, `done.${x.i}.json`), { coins: meta });
}
/** A coin's vectors at one timeframe, by grid minute. */
function inputsOf(dir: string, coin: string, tf: string): Map<number, Float64Array> {
  const f = path.join(dir, 'inputs', `${coin}.${tf}.bin`);
  const out = new Map<number, Float64Array>();
  if (!fs.existsSync(f)) return out;
  const b = fs.readFileSync(f), a = new Float64Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const W = 3 + VEC;
  for (let i = 0; i < a.length; i += W) out.set(a[i], a.subarray(i + 3, i + W));
  return out;
}

/** The sim pass of one hold: per coin, per planned cell of the hold, T4's records on the block's calls, with each
 *  call record's CEILING flag and vector beside it. Never a `readOfCoin` for a cell the plan does not name. */
function simShard(stage: Stage, argv: readonly string[], d: CeilingDeps): void {
  const x = enterShard(stage, argv, d);
  const hold = Number(argOf('--hold', argv));
  const brs = bracketsOfHold(hold);
  const dir = path.join(x.dir, String(hold), 'sim');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) if (f.endsWith(`.${x.i}.cell.bin`) || f.endsWith(`.${x.i}.cellx.bin`) || f.endsWith(`.${x.i}.rand.bin`) || f === `stats.${x.i}.json`) fs.rmSync(path.join(dir, f));
  const planned = new Set(x.plan.cells);
  const read = d.readOfCoin ?? readOfCoin;
  const stats: Record<string, Partial<Record<Drop, number>>> = {};
  x.coins.forEach((coin, ci) => {
    if (ci % x.of !== x.i) return;
    const sk = readSkeleton(x.run, coin);
    if (sk === null) return;
    const tfs = Object.keys(sk.tfs).filter((tf) => brs.some((br) => SIDES.some((s) => planned.has(`${tf}|${s}|${br.id}`)))).sort();
    if (tfs.length === 0) return;
    const vecs = new Map(tfs.map((tf) => [tf, inputsOf(x.dir, coin, tf)] as const));
    // The block's skeleton: each timeframe's calls that the inputs pass kept (its refusals unchanged, for the pools).
    const blockSk: CoinSkeleton = { ...sk, tfs: Object.fromEntries(tfs.map((tf) => [tf, { ...sk.tfs[tf], calls: sk.tfs[tf].calls.filter((c) => vecs.get(tf)!.has(c[0])) }])) };
    if (tfs.every((tf) => blockSk.tfs[tf].calls.length === 0)) return;
    const cd = d.loadCoin(x.venue, coin);
    if (cd === null) throw new Error(`sim: no ${x.venue} data for ${coin}`);
    const c = coinCtx(cd, blockSk, brs.some((b) => b.sigma));
    for (const tf of tfs) for (const br of brs) for (const side of SIDES) {
      const k = `${tf}|${side}|${br.id}`;
      if (!planned.has(k)) continue;
      const r = read(c, ci, tf, br, side as TradeSide, x.s.m, x.s.seed);
      const dd = (stats[k] ??= {});
      for (const [y, v] of Object.entries(r.drops)) dd[y as Drop] = (dd[y as Drop] ?? 0) + (v ?? 0);
      if (r.recs.length === 0) continue;
      const cellRecs: number[] = [], cellx: number[] = [], rand: number[] = [];
      for (let j = 0; j < r.recs.length; j += REC) {
        const row = r.recs.slice(j, j + REC);
        if (row[0] === 1) { rand.push(...row); continue; }
        const mm = (row[5] - cd.grid.span.t0Ms) / MIN_MS;
        const v = vecs.get(tf)!.get(mm);
        if (v === undefined) throw new Error(`sim: ${coin} ${k} minute ${mm} has no vector`);
        cellRecs.push(...row);
        cellx.push(ceilingKeep(cd.grid, mm, br.holdH * 60, side as TradeSide) ? 1 : 0, ...v);
      }
      const base = path.join(dir, `${cellFile(k)}.${x.i}`);
      fs.appendFileSync(`${base}.cell.bin`, Buffer.from(Float64Array.from(cellRecs).buffer));
      fs.appendFileSync(`${base}.cellx.bin`, Buffer.from(Float64Array.from(cellx).buffer));
      fs.appendFileSync(`${base}.rand.bin`, Buffer.from(Float64Array.from(rand).buffer));
    }
  });
  writeJson(path.join(dir, `stats.${x.i}.json`), stats);
}

/** One cell's records across the shards, in canonical order: coin runs ascending by panel index (each coin lives in
 *  one shard, its records contiguous), so the order does not depend on the shard count. */
function mergedOf(dir: string, cell: string, of: number): { cell: Float64Array; cellx: Float64Array; rand: Float64Array } {
  const load = (f: string): Float64Array => { if (!fs.existsSync(f)) return new Float64Array(0); const b = fs.readFileSync(f); return new Float64Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
  const runs = (a: Float64Array): Array<[number, number, number]> => {
    const out: Array<[number, number, number]> = [];
    for (let i = 0; i < a.length; i += REC) { const c = a[i + 6]; if (out.length === 0 || out[out.length - 1][0] !== c) out.push([c, i / REC, i / REC + 1]); else out[out.length - 1][2] = i / REC + 1; }
    return out;
  };
  const parts = Array.from({ length: of }, (_, i) => { const base = path.join(dir, `${cellFile(cell)}.${i}`); return { cell: load(`${base}.cell.bin`), cellx: load(`${base}.cellx.bin`), rand: load(`${base}.rand.bin`) }; });
  const cRuns = parts.flatMap((p, s) => runs(p.cell).map((r) => [...r, s] as const)).sort((a, b) => a[0] - b[0]);
  const rRuns = parts.flatMap((p, s) => runs(p.rand).map((r) => [...r, s] as const)).sort((a, b) => a[0] - b[0]);
  const coinsC = cRuns.map((r) => r[0]);
  if (new Set(coinsC).size !== coinsC.length) throw new Error(`merge: ${cell} has a coin in two runs`);
  const nC = cRuns.reduce((n, r) => n + r[2] - r[1], 0), nR = rRuns.reduce((n, r) => n + r[2] - r[1], 0);
  const cellOut = new Float64Array(nC * REC), xOut = new Float64Array(nC * XREC), rOut = new Float64Array(nR * REC);
  let at = 0;
  for (const [, a, z, s] of cRuns) { cellOut.set(parts[s].cell.subarray(a * REC, z * REC), at * REC); xOut.set(parts[s].cellx.subarray(a * XREC, z * XREC), at * XREC); at += z - a; }
  at = 0;
  for (const [, a, z, s] of rRuns) { rOut.set(parts[s].rand.subarray(a * REC, z * REC), at * REC); at += z - a; }
  return { cell: cellOut, cellx: xOut, rand: rOut };
}

/** The eval pass of one hold: per planned cell of this shard, its data, then the stage's readings. */
function evalShard(stage: Stage, argv: readonly string[], d: CeilingDeps): void {
  const x = enterShard(stage, argv, d);
  const hold = Number(argOf('--hold', argv));
  const hd = path.join(x.dir, String(hold));
  const out = path.join(hd, 'eval');
  fs.mkdirSync(out, { recursive: true });
  const order = (k: string): string => sha256Hex(k);
  const mine = x.plan.cells.filter((k) => bracketById(k.split('|')[2])!.holdH === hold).sort((a, b) => (order(a) < order(b) ? -1 : 1)).filter((_, j) => j % x.of === x.i);
  const opts = versusOptsOf(x.s);
  for (const cell of mine) {
    const [, side, bid] = cell.split('|');
    const recs = mergedOf(path.join(hd, 'sim'), cell, x.of);
    const cd = cellDataOf({ ...recs, br: bracketById(bid)!, coins: x.coins, side: side as TradeSide, slippagePct: x.s.slippagePct, venue: x.venue, m: x.s.m });
    let row: Record<string, unknown>;
    if (stage === 'fit') row = { n: cd.n, fit: fitCell(cd, opts) };
    else if (stage === 'heldout') {
      const fz = x.plan.frozen[cell];
      const fit = { n: 0, keys: { SERVED: { cuts: fz.SERVED!.cuts, missing: [], readings: [], chosen: fz.SERVED!.cond }, NO_LAG: { cuts: fz.NO_LAG!.cuts, missing: [], readings: [], chosen: fz.NO_LAG!.cond } } } as FitRow;
      row = { n: cd.n, heldout: heldoutCell(cd, fit, opts) };
    } else {
      const fr = readFrozen(cd, 'SERVED', x.plan.frozen[cell].SERVED!, opts);
      row = { n: cd.n, check: fr.reading, checkMissing: fr.missing, cond: x.plan.frozen[cell].SERVED!.cond === null ? 'none' : conditionName(FAMILY[x.plan.frozen[cell].SERVED!.cond!]) };
    }
    writeJson(path.join(out, `${cellFile(cell)}.json`), row);
  }
  writeJson(path.join(out, `done.${x.i}.json`), { cells: mine.length });
}

/** A shard mode `<stage>-<inputs|sim|eval>-shard`; throws on a refusal (the parent reads INDETERMINATE). */
export function runShardMode(mode: string, argv: readonly string[], d: CeilingDeps): void {
  const m = /^(fit|heldout|check)-(inputs|sim|eval)-shard$/.exec(mode);
  if (!m) throw new Error(`unknown shard mode ${mode}`);
  const stage = m[1] as Stage;
  if (m[2] === 'inputs') inputsShard(stage, argv, d);
  else if (m[2] === 'sim') simShard(stage, argv, d);
  else evalShard(stage, argv, d);
}
