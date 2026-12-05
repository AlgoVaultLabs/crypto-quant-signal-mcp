// expectancy/registry/registry-bench.ts — AOE-CONDITION-REGISTRY-W1: the bench replay (design item 4), on the Mac.
//
// The registry's conditions over T4's bench, inside T4-R2's contract (bench-pass.ts): the parent stands on T4's read
// pass of the run — `beginPass('read')`: the registered panel, the skeleton recomputed at HEAD (on BINANCE its sha
// against REGISTERED's), the cells not read, a clean tracked tree — and adds ONE registry stamp: T4's read stamp plus
// REGISTRY_VERSION, T4's read output (its sha256, pinned by CEILING_REGISTERED.t4Reads, read through ceiling-pass.ts
// `t4CellsOf`) and the plan. Every shard re-derives that stamp from its own context (`beginShard`) and refuses on a
// difference. A refusal anywhere reads INDETERMINATE (exit 3); nothing is written before every input passed.
//
// The plan: only cells T4 read (PASS or FAIL), BINANCE and BYBIT, incumbents here (T8's challengers later) — a cell T4
// listed UNDERPOWERED or INDETERMINATE is named in the output, never simulated; a regime-filter condition is refused
// (the skeleton carries no label). Per hold: a sim pass (per coin, the one trades function on the skeleton's calls,
// endMs = T_DIAG_END_MS: no price after it) and an eval pass (per condition, the score row), then the merge with a
// coverage check (records + drops = admitted calls). Outputs only under the run dir (the caller names a path under
// ~/.cache/algovault/condition-registry/); figures go to the vault by `render`, never to the repository.
import fs from 'node:fs';
import path from 'node:path';
import {
  beginPass, beginShard, canonicalJson, openPass, readPreflight, settingsOf, sha256Hex, shardsDone, stampDiff,
  MANIFEST, PASS_DIR, type Exec, type Settings, type Stamp,
} from '../bench/bench-pass.js';
import { SIDES, coinCtx, dayPool, readSkeleton, writeJson, type CoinSkeleton } from '../bench/bench-read.js';
import { T_DIAG_END_MS, type Registered } from '../bench/bench-spec.js';
import type { CoinData } from '../bench/bench-archive.js';
import type { Drop } from '../bench/bench-sim.js';
import { HOLDS_H } from '../../regime-diag/diag-spec.js';
import { argOf, bindRefusal, panelFileOf, pairsFileOf, t4CellsOf, versusOptsOf } from '../ceiling/ceiling-pass.js';
import type { CeilingRegistered } from '../ceiling/ceiling-spec.js';
import { REGISTRY_VERSION, WAVE, cellOf, conditionOf, costBasisOf, incumbentOf, type Condition } from './registry-spec.js';
import { XREC, conditionRecsOfCoin, sortRecs, tradesOfRecs, type RegistryCall } from './registry-trades.js';
import { scoreOf } from './registry-score.js';

export interface BenchDeps {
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
}

export const benchDirOf = (run: string): string => path.join(run, 'registry-bench');
export const benchOutOf = (run: string, venue: string): string => path.join(benchDirOf(run), `bench-${venue}.json`);
const readJson = <T>(f: string): T => JSON.parse(fs.readFileSync(f, 'utf8')) as T;
const shaFile = (f: string): string => sha256Hex(fs.readFileSync(f));
const doneName = (i: number): string => `done.${i}.json`;

// ── the plan ───────────────────────────────────────────────────────────────────────────────────────────────────────
/** The incumbent of every cell T4 read on `venue`, in cell order. */
export const benchPlanOf = (venue: string, read: readonly string[]): Condition[] =>
  [...read].sort().map((k) => { const [tf, side, bid] = k.split('|'); return incumbentOf(venue, tf, side as 'long' | 'short', bid); });

/** Why a bench plan may not run, by its first offending condition; null when every condition is on a cell T4 read. */
export function benchPlanRefusal(plan: readonly Condition[], t4: { read: readonly string[] }, notRead: ReadonlySet<string> | ((cell: string) => boolean)): string | null {
  const read = new Set(t4.read);
  const skip = typeof notRead === 'function' ? notRead : (k: string) => notRead.has(k);
  for (const c of plan) {
    if (c.dials.regime !== 'any') return `plan: ${c.id} filters on regime ${c.dials.regime} — the bench skeleton carries no served label`;
    const k = cellOf(c);
    if (!read.has(k) || skip(k)) return `plan: ${c.id} lives in ${k}, a cell T4 did not read (UNDERPOWERED, INDETERMINATE or absent): named, never simulated`;
  }
  return null;
}
const planText = (venue: string, plan: readonly Condition[]): string =>
  `${canonicalJson({ wave: WAVE, registry: REGISTRY_VERSION, venue, conditions: plan.map((c) => ({ ...c.scope, ...c.dials, origin: c.origin, parentId: c.parentId })) })}\n`;
const planOfText = (text: string): Condition[] =>
  (JSON.parse(text) as { conditions: Array<Record<string, unknown>> }).conditions.map((x) => conditionOf(
    { venue: String(x.venue), tf: String(x.tf), servedSide: x.servedSide as 'long' | 'short' },
    { sideRule: x.sideRule as 'follow' | 'fade', shape: String(x.shape), holdH: Number(x.holdH), regime: String(x.regime), floor: Number(x.floor) },
    x.origin as 'incumbent' | 'challenger', (x.parentId as string | null) ?? null,
  ));
/** The registry stamp: T4's read stamp of the run, plus the registry version, T4's read output and the plan. */
const benchStampOf = (t4: Stamp, t4readSha: string, planSha: string): Stamp => ({ ...t4, inputs: { ...t4.inputs, registry: REGISTRY_VERSION, t4read: t4readSha, plan: planSha } });

// ── the parent ─────────────────────────────────────────────────────────────────────────────────────────────────────
export interface BenchOpts { venue: string; run: string; jobs: number; argv: readonly string[] }
type Row = Record<string, unknown> & { status: string };

export async function benchPass(o: BenchOpts, d: BenchDeps): Promise<number> {
  const ind = (why: string): number => { d.log(`CONDITION_REGISTRY_VERDICT=INDETERMINATE — ${o.venue}: ${why}`); return 3; };
  const bind = bindRefusal(d.R, d.CR);
  if (bind !== null) return ind(bind);
  const R = d.R as Registered;
  const pre = readPreflight(d.repo, d.exec);
  if (pre.refuse !== null) return ind(pre.refuse);
  const t4c = t4CellsOf(o.venue, d);
  if (t4c.refuse !== null) return ind(t4c.refuse);
  const t4 = t4c.cells!;
  const st = settingsOf('read', o.venue, o.argv, R);
  if (st.refuse !== null) return ind(st.refuse);
  const b = beginPass({ pass: 'read', venue: o.venue, run: o.run, jobs: o.jobs, repo: d.repo, exec: d.exec, argv: o.argv, panelFile: panelFileOf(d.cacheRoot, o.venue), pairsFile: pairsFileOf(d.cacheRoot, o.venue), R, dir: PASS_DIR.read(o.run, st.settings!) });
  if (b.refuse !== null) return ind(b.refuse);
  const s = b.settings!;
  const plan = benchPlanOf(o.venue, t4.read);
  const pr = benchPlanRefusal(plan, t4, b.under!);
  if (pr !== null) return ind(pr);
  const text = planText(o.venue, plan);
  const stamp = benchStampOf(b.stamp!, t4.sha, sha256Hex(text));
  const dir = benchDirOf(o.run);
  const op = openPass(dir, { jobs: o.jobs, stamp });
  if (op.refuse !== null) return ind(op.refuse);
  const pf = path.join(dir, 'plan.json');
  if (!fs.existsSync(pf)) fs.writeFileSync(pf, text);
  else if (fs.readFileSync(pf, 'utf8') !== text) return ind(`${pf}: differs from the plan its manifest names`);

  const args = ['--run', o.run, '--venue', o.venue];
  const shards = async (mode: string, hold: number): Promise<string | null> => {
    try { await d.runShards(mode, [...args, '--hold', String(hold)], o.jobs); return null; } catch (e) { return `${mode}: ${e instanceof Error ? e.message : String(e)} — a shard refused or failed`; }
  };
  for (const hold of HOLDS_H.filter((h) => plan.some((c) => c.bracket.holdH === h))) {
    const hd = path.join(dir, String(hold));
    if (!shardsDone(path.join(hd, 'eval'), o.jobs, doneName)) {
      if (!shardsDone(path.join(hd, 'sim'), o.jobs, (i) => `stats.${i}.json`)) { const r = await shards('bench-sim-shard', hold); if (r) return ind(r); }
      const r = await shards('bench-eval-shard', hold);
      if (r) return ind(r);
    }
    if (!shardsDone(path.join(hd, 'eval'), o.jobs, doneName)) return ind(`${hd}: an eval shard wrote no completion file`);
    // The hold's records have been read: swept, as T4's read swept its records hold by hold.
    const sim = path.join(hd, 'sim');
    if (fs.existsSync(sim)) for (const f of fs.readdirSync(sim)) if (f.endsWith('.bin')) fs.rmSync(path.join(sim, f));
  }
  // ── merge: coverage per condition, then the rows in plan order ──
  const rows: Row[] = [];
  for (const c of plan) {
    const hd = path.join(dir, String(c.bracket.holdH));
    const drops: Partial<Record<Drop, number>> = {};
    for (let i = 0; i < o.jobs; i++) {
      const x = readJson<Record<string, Partial<Record<Drop, number>>>>(path.join(hd, 'sim', `stats.${i}.json`));
      for (const [k, v] of Object.entries(x[c.id] ?? {})) drops[k as Drop] = (drops[k as Drop] ?? 0) + (v ?? 0);
    }
    const e = readJson<Record<string, unknown> & { records: number }>(path.join(hd, 'eval', `${c.id}.json`));
    const admitted = admittedOf(c, b.sks!);
    const dropped = Object.values(drops).reduce((n, v) => n + (v ?? 0), 0);
    if (e.records + dropped !== admitted) return ind(`coverage: ${cellOf(c)} accounts for ${e.records} call records + ${dropped} drops of ${admitted} admitted skeleton calls`);
    const { records: _r, ...score } = e;
    rows.push({
      conditionId: c.id, cell: cellOf(c), origin: c.origin, parentId: c.parentId, ...c.scope, ...c.dials, admitted, records: e.records,
      ...score, status: String(score.status), drops: Object.fromEntries(Object.entries(drops).sort(([a], [z]) => (a < z ? -1 : 1))), costBasis: costBasisOf(s.slippagePct),
    });
  }
  const tok = benchTokenOf(rows, o.venue);
  writeJson(benchOutOf(o.run, o.venue), {
    wave: WAVE, registry: REGISTRY_VERSION, venue: o.venue, stamp, t4read: { file: path.basename(t4.file), sha256: t4.sha },
    notRead: { UNDERPOWERED: t4.underpowered, INDETERMINATE: t4.indeterminate }, rows,
  });
  d.log(tok.line);
  return tok.code;
}
/** The skeleton calls a condition admits (served side, floor; the bench has no label, so regime must be `any`). */
function admittedOf(c: Condition, sks: readonly CoinSkeleton[]): number {
  const si = SIDES.indexOf(c.scope.servedSide);
  let n = 0;
  for (const sk of sks) for (const [, s, conf] of sk.tfs[c.scope.tf]?.calls ?? []) if (s === si && conf >= c.dials.floor) n++;
  return n;
}

/** CONDITION_REGISTRY_VERDICT: READ (exit 0) only when at least one condition was read; else INDETERMINATE (exit 3). */
export function benchTokenOf(rows: ReadonlyArray<{ status: string }>, venue: string): { line: string; code: number } {
  const read = rows.filter((r) => r.status === 'READ').length, ind = rows.length - read;
  if (read === 0) return { line: `CONDITION_REGISTRY_VERDICT=INDETERMINATE — ${venue}: no condition read (conditions=${rows.length} indeterminate=${ind})`, code: 3 };
  return { line: `CONDITION_REGISTRY_VERDICT=READ — ${venue} conditions=${rows.length} read=${read} indeterminate=${ind}`, code: 0 };
}

// ── the shards ─────────────────────────────────────────────────────────────────────────────────────────────────────
interface Entered { s: Settings; coins: string[]; plan: Condition[]; dir: string; run: string; venue: string; i: number; of: number }
/** A shard's start: T4's `beginShard` on its run, then the registry stamp re-derived from the shard's own context. */
function enterShard(argv: readonly string[], d: BenchDeps): Entered {
  const run = argOf('--run', argv)!, venue = argOf('--venue', argv) ?? 'BINANCE', i = Number(argOf('--shard', argv)), of = Number(argOf('--of', argv));
  const no = (why: string): never => { throw new Error(`shard refused: ${why}`); };
  const bind = bindRefusal(d.R, d.CR);
  if (bind !== null) no(bind);
  const R = d.R as Registered;
  const st = settingsOf('read', venue, [], R);
  if (st.refuse !== null) no(st.refuse);
  const b = beginShard({ pass: 'read', venue, run, of, repo: d.repo, exec: d.exec, argv, panelFile: panelFileOf(d.cacheRoot, venue), pairsFile: pairsFileOf(d.cacheRoot, venue), R, dir: PASS_DIR.read(run, st.settings!) });
  if (b.refuse !== null) no(b.refuse);
  const t4c = t4CellsOf(venue, d);
  if (t4c.refuse !== null) no(t4c.refuse);
  const dir = benchDirOf(run), mf = path.join(dir, MANIFEST), pf = path.join(dir, 'plan.json');
  if (!fs.existsSync(mf) || !fs.existsSync(pf)) no(`${dir} holds no manifest and plan — a shard runs only in a pass its parent opened`);
  const have = readJson<{ jobs: number; stamp: Stamp }>(mf);
  if (have.jobs !== of) no(`${mf} jobs ${have.jobs} ≠ ${of}`);
  const t4 = readJson<{ stamp: Stamp }>(path.join(PASS_DIR.read(run, st.settings!), MANIFEST)).stamp;
  const text = fs.readFileSync(pf, 'utf8');
  let plan: Condition[] = [];
  try { plan = planOfText(text); } catch (e) { no(`${pf}: ${e instanceof Error ? e.message : String(e)}`); }
  const pr = benchPlanRefusal(plan, t4c.cells!, b.shard!.notRead);
  if (pr !== null) no(pr);
  const diff = stampDiff(have.stamp, benchStampOf(t4, t4c.cells!.sha, sha256Hex(text)));
  if (diff.length > 0) no(`${mf} stamp differs on ${diff.join(', ')}`);
  return { s: b.shard!.settings, coins: b.shard!.coins, plan, dir, run, venue, i, of };
}

/** The sim pass of one hold: per coin of the shard, per planned condition of the hold, the one trades function on the
 *  skeleton's calls (no price after T_DIAG_END), records appended per condition and shard, drops per condition. */
function simShard(argv: readonly string[], d: BenchDeps): void {
  const x = enterShard(argv, d);
  const hold = Number(argOf('--hold', argv));
  const conds = x.plan.filter((c) => c.bracket.holdH === hold);
  const dir = path.join(x.dir, String(hold), 'sim');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) if (f.endsWith(`.${x.i}.bin`) || f === `stats.${x.i}.json`) fs.rmSync(path.join(dir, f));
  const stats: Record<string, Partial<Record<Drop, number>>> = {};
  for (const c of conds) stats[c.id] = {};
  x.coins.forEach((coin, ci) => {
    if (ci % x.of !== x.i) return;
    const sk = readSkeleton(x.run, coin);
    if (sk === null) return;
    const mine = conds.filter((c) => (sk.tfs[c.scope.tf]?.calls.length ?? 0) > 0);
    if (mine.length === 0) return;
    const cd = d.loadCoin(x.venue, coin);
    if (cd === null) throw new Error(`sim: no ${x.venue} data for ${coin}`);
    const ctx = coinCtx(cd, sk, mine.some((c) => c.bracket.sigma));
    for (const c of mine) {
      const t = sk.tfs[c.scope.tf];
      const calls: RegistryCall[] = t.calls.map(([m, s, conf]) => ({ key: `${coin}|${m}`, m, side: SIDES[s], confidence: conf, regime: null }));
      const refused = new Set(t.refused);
      const r = conditionRecsOfCoin(c, calls, { c: ctx, coinIdx: ci, endMs: T_DIAG_END_MS, pool: (tf, m) => dayPool(ctx, tf, m, refused) }, { m: x.s.m, seed: x.s.seed });
      for (const [k, v] of Object.entries(r.drops)) stats[c.id][k as Drop] = (stats[c.id][k as Drop] ?? 0) + (v ?? 0);
      if (r.recs.length > 0) fs.appendFileSync(path.join(dir, `${c.id}.${x.i}.bin`), Buffer.from(Float64Array.from(r.recs).buffer));
    }
  });
  writeJson(path.join(dir, `stats.${x.i}.json`), stats);
}

/** The eval pass of one hold: per planned condition of this shard, its records across the shards in canonical order,
 *  then its score row. */
function evalShard(argv: readonly string[], d: BenchDeps): void {
  const x = enterShard(argv, d);
  const hold = Number(argOf('--hold', argv));
  const hd = path.join(x.dir, String(hold)), out = path.join(hd, 'eval');
  fs.mkdirSync(out, { recursive: true });
  const mine = x.plan.filter((c) => c.bracket.holdH === hold).sort((a, b) => (a.id < b.id ? -1 : 1)).filter((_, j) => j % x.of === x.i);
  const opts = versusOptsOf(x.s);
  for (const c of mine) {
    const parts: Float64Array[] = [];
    for (let i = 0; i < x.of; i++) {
      const f = path.join(hd, 'sim', `${c.id}.${i}.bin`);
      if (!fs.existsSync(f)) continue;
      const bb = fs.readFileSync(f);
      parts.push(new Float64Array(bb.buffer.slice(bb.byteOffset, bb.byteOffset + bb.byteLength)));
    }
    const all = new Float64Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { all.set(p, at); at += p.length; }
    if (all.length % XREC !== 0) throw new Error(`eval: ${c.id} holds ${all.length} values, not whole records`);
    const { recs } = sortRecs(all, []);
    const cell = tradesOfRecs(recs, 0, c, x.coins, x.s.slippagePct), random = tradesOfRecs(recs, 1, c, x.coins, x.s.slippagePct);
    writeJson(path.join(out, `${c.id}.json`), { records: cell.trades.length, ...scoreOf(cell.trades, cell.exits, random.trades, c.scope.tf, opts) });
  }
  writeJson(path.join(out, doneName(x.i)), { conditions: mine.length });
}

/** A bench shard mode; throws on a refusal (the parent reads INDETERMINATE). */
export function runBenchShard(mode: string, argv: readonly string[], d: BenchDeps): void {
  if (mode === 'bench-sim-shard') simShard(argv, d);
  else if (mode === 'bench-eval-shard') evalShard(argv, d);
  else throw new Error(`unknown shard mode ${mode}`);
}

// ── the self-test ──────────────────────────────────────────────────────────────────────────────────────────────────
/** Two ways: the token's truth table and the plan's refusal, each with a seam a mutant breaks. */
export function benchSelfTest(seams: { tokenOf?: typeof benchTokenOf; planRefusal?: typeof benchPlanRefusal } = {}): { ok: boolean; lines: string[] } {
  const tokenOf = seams.tokenOf ?? benchTokenOf, refusal = seams.planRefusal ?? benchPlanRefusal;
  const lines: string[] = [];
  const check = (name: string, ok: boolean): void => { lines.push(`${ok ? 'ok' : 'FAIL'} ${name}`); };
  const tok = (rows: Array<{ status: string }>) => tokenOf(rows, 'SELFTEST');
  check('READ, exit 0, with one condition read', /^CONDITION_REGISTRY_VERDICT=READ — /.test(tok([{ status: 'READ' }]).line) && tok([{ status: 'READ' }]).code === 0);
  check('INDETERMINATE, exit 3, with no condition', /^CONDITION_REGISTRY_VERDICT=INDETERMINATE — /.test(tok([]).line) && tok([]).code === 3);
  check('INDETERMINATE, exit 3, when every condition is INDETERMINATE', tok([{ status: 'INDETERMINATE' }, { status: 'INDETERMINATE' }]).code === 3);
  const inc = incumbentOf('BINANCE', '1h', 'long', 'S2@4h'), off = incumbentOf('BINANCE', '1h', 'long', 'S2@72h');
  check('a plan on a cell T4 read runs', refusal([inc], { read: [cellOf(inc)] }, new Set()) === null);
  check('a plan naming a cell T4 did not read is refused', refusal([inc, off], { read: [cellOf(inc)] }, new Set([cellOf(off)])) !== null);
  check('a cell T4 read but the registration lists UNDERPOWERED is refused', refusal([inc], { read: [cellOf(inc)] }, new Set([cellOf(inc)])) !== null);
  return { ok: lines.every((l) => l.startsWith('ok')), lines };
}
