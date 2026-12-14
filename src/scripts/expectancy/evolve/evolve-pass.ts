// expectancy/evolve/evolve-pass.ts — AOE-CONDITION-EVOLVE-W1: one round on the BINANCE bench (aoe-1).
//
// Inputs, each by its bytes, before anything is simulated (the first refusal wins, INDETERMINATE):
//   HEAD       a landed, unedited checkout (bench-pass.ts `readPreflight`);
//   frame      T16's rebound registry read `bench-BINANCE.json`, sha256 EVOLVE_REGISTERED.frameRead;
//   panel      the cache's BINANCE panel, sha256 REGISTERED.inputs;
//   skeleton   T16's rebound skeleton: its sha (bench-pass.ts `skeletonShaRefusal`, the rebound f69cc1b1…) and its
//              per-coin files' sha, which must be the one the frame's own stamp names.
// Then, coin by coin, for every gate cell (evolve-frame.ts `cellIncumbentOf`): the serving incumbent and every
// queueable one-dial challenger of it (fade, the four other floors) through the registry's one trades function
// (registry-trades.ts `conditionRecsOfCoin`), records to one file per condition, exactly the bench's sim; for the
// incumbent also its window for the diagnoser — each arm-0 call's net R (expectancy.ts `netE` of its one trade), its
// confidence, its served regime label and its component mask (ceiling-inputs.ts `servedAt`, `componentMask`, the
// served pass re-run at the call and refused when it is not the skeleton's call), each draw's net R in draw order.
// Then every incumbent's eval row (registry-lean.ts `leanEval`) must equal the frame's row for it, field for field,
// before anything is ranked; any mismatch → INDETERMINATE, nothing queued. Then each challenger's eval row, its arm-0
// E and its parent's E over its UTC days, and the round (evolve-round.ts). Nothing after T_DIAG_END is read.
// Outputs under `out` (a fresh dir): round.json (the record, figures included: it goes to the vault, never the repo)
// and queue.json (figure-free: the frame map and the queue). Both are byte-equal across runs at one HEAD.
// Memory (review-1 F1; the projection is in the vault evidence): run under node --expose-gc (evolve-run.ts refuses a
// round without it) and the registration's heap cap. One coin's skeleton is held at a time (each file re-read in the
// loop and checked against its sha from the up-front check); the windows are kept as data only once the loop ends; a
// record file is read whole only by leanEval, arm 0 is streamed (`arm0Of`), and each file is dropped once scored; a
// parent's arm-0 Trades are built after its challengers' evals, never beside them.
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson, readPreflight, registrationShaOf, settingsOf, sha256Hex, skeletonFilesSha, skeletonShaRefusal, type Exec } from '../bench/bench-pass.js';
import { SIDES, coinCtx, dayPool, skeletonDir, skeletonLines, skeletonSha, type CoinSkeleton } from '../bench/bench-read.js';
import { stratumKey } from '../bench/bench-random.js';
import { T_DIAG_END_MS, type Registered } from '../bench/bench-spec.js';
import { tfBars, type TfBars } from '../bench/bench-window.js';
import type { CoinData } from '../bench/bench-archive.js';
import { componentMask, servedAt } from '../ceiling/ceiling-inputs.js';
import { bootSeedOf, panelFileOf, versusOptsOf } from '../ceiling/ceiling-pass.js';
import { REGIME_SLOT } from '../ceiling/ceiling-spec.js';
import { netE, type Trade } from '../expectancy.js';
import { cellOf, costBasisOf, tradedSide, type Condition } from '../registry/registry-spec.js';
import { XREC, conditionRecsOfCoin, tradesOfRecs, type CoinRecs, type RegistryCall } from '../registry/registry-trades.js';
import { REC_BYTES, armOrder, leanEval } from '../registry/registry-lean.js';
import type { DiagData } from './evolve-diag.js';
import { cellIncumbentOf, type FrameRow, type GateCell } from './evolve-frame.js';
import { evolveRound, evolveTokenOf, proposalsOf, type PreScore, type RoundCellIn, type RoundResult } from './evolve-round.js';
import { WAVE, type EvolveRegistered } from './evolve-spec.js';

const DAY_MS = 86_400_000;

export interface PassDeps {
  exec: Exec; repo: string; R: Registered | null; E: EvolveRegistered; cacheRoot: string;
  loadCoin: (venue: string, coin: string) => CoinData | null;
  log: (line: string) => void;
  nowMs: number;
  /** The round (evolve-round.ts `evolveRound`); a test seam. */
  round?: typeof evolveRound;
}
export interface PassOpts { round: number; frame: string; skeletonRun: string; out: string; pending: readonly string[] }

/** The net R of one trade through T1's one derivation (expectancy.ts `netE`); NaN when it is not scored (`both`).
 *  A trade T1 would refuse (unbracketed, unpriced, non-finite) throws: the window would not be the bench's. */
export function netOne(t: Trade): number {
  const x = netE([t]);
  if (x.n === 1 && Number.isFinite(x.e)) return x.e;
  if (x.n === 0 && x.counts.both === 1) return NaN;
  throw new Error(`evolve: a ${t.coin} ${t.side} trade at ${new Date(t.entryMs).toISOString()} is not scorable (${JSON.stringify(x.counts)})`);
}

/** A cell's diagnoser window, built coin by coin from the incumbent's records. */
export class WindowBuilder {
  readonly data: DiagData;
  private readonly sid = new Map<string, number>();
  constructor(readonly inc: Condition, m: number) {
    this.data = { calls: { stratum: [], v: [], conf: [], label: [], mask: [] }, strata: { key: [], day: [], random: [] }, m, lastMs: -Infinity, lastRowMs: -Infinity };
  }
  private stratum(key: string): number {
    let s = this.sid.get(key);
    if (s === undefined) {
      s = this.data.strata.key.length;
      this.sid.set(key, s);
      this.data.strata.key.push(key);
      this.data.strata.day.push((JSON.parse(key) as [number])[0]);
      this.data.strata.random.push([]);
    }
    return s;
  }
  /** One coin's records of the incumbent (`r`, from `conditionRecsOfCoin`), with each call's confidence and its
   *  served label and component mask (`at`: by grid minute). */
  add(r: CoinRecs, coins: readonly string[], slippagePct: number, at: (m: number) => { conf: number; label: number; mask: number }): void {
    const recs = Float64Array.from(r.recs), side = tradedSide(this.inc), d = this.data;
    for (let i = 0; i < recs.length; i += XREC) { d.lastMs = Math.max(d.lastMs, recs[i + 7]); if (recs[i] === 0) d.lastRowMs = Math.max(d.lastRowMs, recs[i + 5]); }
    const a0 = tradesOfRecs(recs, 0, this.inc, coins, slippagePct), a1 = tradesOfRecs(recs, 1, this.inc, coins, slippagePct);
    a0.trades.forEach((t, k) => {
      const key = r.keys[a0.at[k]], m = Number(key.slice(key.lastIndexOf('|') + 1));
      const x = at(m);
      d.calls.stratum.push(this.stratum(stratumKey(t.entryMs, t.venue, t.coin, side)));
      d.calls.v.push(netOne(t)); d.calls.conf.push(x.conf); d.calls.label.push(x.label); d.calls.mask.push(x.mask);
    });
    a1.trades.forEach((t, k) => {
      const key = r.keys[a1.at[k]], cut = key.lastIndexOf('#');
      const s = this.stratum(key.slice(0, cut)), j = Number(key.slice(cut + 1)), draws = d.strata.random[s];
      if (j !== draws.length) throw new Error(`evolve: draw ${key} out of order (${draws.length} before it)`);
      draws.push(netOne(t));
    });
  }
}

/** The registry bench's row of a condition (registry-bench.ts `benchPass`'s merge), from its eval and its drops. */
export function benchRowOf(c: Condition, admitted: number, e: { records: number } & Record<string, unknown>, drops: Record<string, number>, slippagePct: number): Record<string, unknown> {
  const { records, ...score } = e;
  return {
    conditionId: c.id, cell: cellOf(c), origin: c.origin, parentId: c.parentId, ...c.scope, ...c.dials, admitted, records,
    ...score, status: String(score.status), drops: Object.fromEntries(Object.entries(drops).sort(([a], [z]) => (a < z ? -1 : 1))), costBasis: costBasisOf(slippagePct),
  };
}

/** The first field on which `mine` (as written to JSON) differs from the frame's row; null when they are equal. */
export function parityRefusal(mine: Record<string, unknown>, frame: Record<string, unknown> | undefined): string | null {
  if (frame === undefined) return `${String(mine.conditionId)}: no row in the frame`;
  const a = JSON.parse(JSON.stringify(mine)) as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(a), ...Object.keys(frame)])].sort();
  for (const k of keys) {
    if (!(k in a)) return `${String(mine.conditionId)}: field ${k} is in the frame's row only`;
    if (!(k in frame)) return `${String(mine.conditionId)}: field ${k} is in this eval only`;
    if (canonicalJson(a[k]) !== canonicalJson(frame[k])) return `${String(mine.conditionId)}: field ${k} is ${canonicalJson(a[k])}, the frame's is ${canonicalJson(frame[k])}`;
  }
  return null;
}

/** `fn` over the record file `file`, `chunkRecs` records at a time (one chunk buffer, reused). */
function eachChunk(file: string, chunkRecs: number, fn: (chunk: Float64Array, k: number) => void): void {
  const size = fs.statSync(file).size;
  if (size % REC_BYTES !== 0) throw new Error(`evolve: ${file} holds ${size} bytes, not whole records of ${REC_BYTES}`);
  const n = size / REC_BYTES, chunk = new Float64Array(chunkRecs * XREC), u8 = new Uint8Array(chunk.buffer);
  const fd = fs.openSync(file, 'r');
  try {
    for (let at = 0; at < n; at += chunkRecs) {
      const k = Math.min(chunkRecs, n - at), want = k * REC_BYTES;
      for (let got = 0; got < want;) {
        const r = fs.readSync(fd, u8, got, want - got, at * REC_BYTES + got);
        if (r === 0) throw new Error(`evolve: ${file} ended early`);
        got += r;
      }
      fn(chunk, k);
    }
  } finally { fs.closeSync(fd); }
}

/** A condition's arm-0 Trades in canonical order (registry-lean.ts `armOrder`), from its record file, streamed: only
 *  arm 0 is ever held (counted in one pass, gathered in a second; `held` is how many records were); `lastMs` is the
 *  latest exit over both arms. */
export function arm0Of(file: string, c: Condition, coins: readonly string[], slippagePct: number, chunkRecs = 1 << 16): { trades: Trade[]; lastMs: number; held: number } {
  if (!fs.existsSync(file)) return { trades: [], lastMs: -Infinity, held: 0 };
  let n0 = 0, lastMs = -Infinity;
  eachChunk(file, chunkRecs, (ch, k) => { for (let i = 0; i < k * XREC; i += XREC) { if (ch[i] === 0) n0++; if (ch[i + 7] > lastMs) lastMs = ch[i + 7]; } });
  const recs = new Float64Array(n0 * XREC);
  let j = 0;
  eachChunk(file, chunkRecs, (ch, k) => { for (let i = 0; i < k * XREC; i += XREC) if (ch[i] === 0) { recs.set(ch.subarray(i, i + XREC), j); j += XREC; } });
  const o = armOrder(recs, 0), g = new Float64Array(o.length * XREC);
  o.forEach((i, at) => g.set(recs.subarray(i * XREC, i * XREC + XREC), at * XREC));
  return { trades: tradesOfRecs(g, 0, c, coins, slippagePct).trades, lastMs, held: recs.length / XREC };
}
const dayOf = (ms: number): number => Math.floor(ms / DAY_MS);

/** The round. Returns its exit code and, when RECORDED, its result. */
export function evolvePass(o: PassOpts, d: PassDeps): { code: number; result?: RoundResult } {
  const ind = (why: string): { code: number } => { const t = evolveTokenOf({ verdict: 'INDETERMINATE', reason: why, round: o.round, cells: [], queue: [] }); d.log(t.line); return { code: t.code }; };
  const E = d.E, venue = E.fitVenue;
  const pre = readPreflight(d.repo, d.exec);
  if (pre.refuse !== null) return ind(pre.refuse);
  if (d.R === null) return ind('no registration (bench-spec.ts REGISTERED is null)');
  const R = d.R;
  const st = settingsOf('read', venue, [], R);
  if (st.refuse !== null) return ind(st.refuse);
  const s = st.settings!;

  // the frame, by its bytes
  if (!fs.existsSync(o.frame)) return ind(`frame ${o.frame}: no such file`);
  const fbuf = fs.readFileSync(o.frame), fsha = sha256Hex(fbuf);
  if (fsha !== E.frameRead.sha256) return ind(`frame ${o.frame}: sha256 ${fsha} ≠ registered ${E.frameRead.sha256} (${E.frameRead.file})`);
  const frame = JSON.parse(fbuf.toString('utf8')) as { venue?: string; stamp?: { inputs?: Record<string, string> }; rows?: Array<FrameRow & Record<string, unknown>> };
  if (frame.venue !== venue || !Array.isArray(frame.rows)) return ind(`frame ${o.frame}: not a ${venue} registry read`);
  const fc = cellIncumbentOf(frame.rows, venue);
  if (fc.refuse !== null) return ind(fc.refuse);
  const cells = fc.cells;
  const frameRow = new Map(frame.rows.map((r) => [r.conditionId, r as Record<string, unknown>]));

  // the panel and the skeleton, by their bytes
  const panelFile = panelFileOf(d.cacheRoot, venue);
  if (!fs.existsSync(panelFile)) return ind(`panel ${panelFile}: no such file`);
  const pbuf = fs.readFileSync(panelFile), psha = sha256Hex(pbuf);
  if (psha !== R.inputs[venue]?.panel) return ind(`panel ${panelFile}: sha256 ${psha} ≠ registered ${R.inputs[venue]?.panel}`);
  const coins = pbuf.toString('utf8').split('\n').map((l) => l.split('|')[0].trim()).filter(Boolean);
  const sk = skeletonCheck(o.skeletonRun, coins);
  if (sk.missing.length > 0) return ind(`skeleton ${o.skeletonRun}: ${sk.missing.length} panel coin(s) have no per-coin file (first: ${sk.missing.slice(0, 3).join(', ')})`);
  const skr = skeletonShaRefusal(venue, sk.sha, coins.length, R);
  if (skr !== null) return ind(skr);
  const filesSha = skeletonFilesSha(o.skeletonRun, coins);
  if (filesSha !== frame.stamp?.inputs?.skeleton) return ind(`skeleton ${o.skeletonRun}: its per-coin files hash to ${filesSha}, not the skeleton the frame's stamp names (${String(frame.stamp?.inputs?.skeleton)})`);

  // the out dir: fresh
  if (fs.existsSync(o.out) && fs.readdirSync(o.out).length > 0) return ind(`out ${o.out}: not empty (a round writes into a fresh dir)`);
  const work = path.join(o.out, 'work');
  fs.mkdirSync(work, { recursive: true });

  try {
    return runRound(o, d, { s, R, cells, coins, fileSha: sk.fileSha, frameRow, work, stamp: { head: pre.head, frame: fsha, skeleton: filesSha, panel: psha } });
  } catch (e) {
    return ind(`a thrown error: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** The skeleton's sha over every panel coin's file, each parsed and dropped in turn, and each file's own sha. */
function skeletonCheck(run: string, coins: readonly string[]): { missing: string[]; sha: string; fileSha: Map<string, string> } {
  const missing: string[] = [], lines: string[] = [], fileSha = new Map<string, string>();
  for (const c of coins) {
    const f = path.join(skeletonDir(run), `${c}.json`);
    if (!fs.existsSync(f)) { missing.push(c); continue; }
    const buf = fs.readFileSync(f);
    fileSha.set(c, sha256Hex(buf));
    for (const l of skeletonLines([JSON.parse(buf.toString('utf8')) as CoinSkeleton])) lines.push(l);
  }
  return { missing, sha: missing.length > 0 ? '' : skeletonSha(lines.sort()), fileSha };
}

/** One coin's skeleton, read again in the loop: its bytes must be the ones checked before the pass began. */
function coinSkeleton(run: string, coin: string, want: string | undefined): CoinSkeleton {
  const buf = fs.readFileSync(path.join(skeletonDir(run), `${coin}.json`)), got = sha256Hex(buf);
  if (got !== want) throw new Error(`skeleton ${coin}.json: sha256 ${got} ≠ ${String(want)} at its check`);
  return JSON.parse(buf.toString('utf8')) as CoinSkeleton;
}

interface Ctx {
  s: NonNullable<ReturnType<typeof settingsOf>['settings']>; R: Registered; cells: GateCell[]; coins: string[]; fileSha: Map<string, string>;
  frameRow: Map<string, Record<string, unknown>>; work: string; stamp: Record<string, string>;
}

function runRound(o: PassOpts, d: PassDeps, x: Ctx): { code: number; result?: RoundResult } {
  const ind = (why: string): { code: number } => { const t = evolveTokenOf({ verdict: 'INDETERMINATE', reason: why, round: o.round, cells: [], queue: [] }); d.log(t.line); return { code: t.code }; };
  const { s, cells, coins, work } = x, venue = d.E.fitVenue;
  const planOf = new Map(cells.map((c) => [c.incumbent.id, [c.incumbent, ...proposalsOf(c.incumbent, 'side').queueable.map((p) => p.c), ...proposalsOf(c.incumbent, 'input').queueable.map((p) => p.c)]]));
  const admitted = new Map<string, number>(), drops = new Map<string, Record<string, number>>();
  const windows = new Map(cells.map((c) => [c.incumbent.id, new WindowBuilder(c.incumbent, s.m)]));
  const fileOf = (c: Condition): string => path.join(work, `${c.id}.bin`);

  coins.forEach((coin, ci) => {
    const sk = coinSkeleton(o.skeletonRun, coin, x.fileSha.get(coin));
    const mine = cells.filter((c) => (sk.tfs[c.tf]?.calls.length ?? 0) > 0);
    if (mine.length === 0) return;
    const cd = d.loadCoin(venue, coin);
    if (cd === null) throw new Error(`no ${venue} data for ${coin}`);
    const ctx = coinCtx(cd, sk, mine.some((c) => planOf.get(c.incumbent.id)!.some((k) => k.bracket.sigma)));
    for (const cell of mine) {
      const t = sk.tfs[cell.tf], refused = new Set(t.refused);
      const conf = new Map(t.calls.map(([m, , cf]) => [m, cf]));
      const calls: RegistryCall[] = t.calls.map(([m, si, cf]) => ({ key: `${coin}|${m}`, m, side: SIDES[si], confidence: cf, regime: null }));
      const src = { c: ctx, coinIdx: ci, endMs: T_DIAG_END_MS, pool: (tf: string, m: number) => dayPool(ctx, tf, m, refused) };
      let tb: TfBars | null = null;
      const want = cell.servedSide === 'long' ? 'BUY' : 'SELL';
      const at = (m: number): { conf: number; label: number; mask: number } => {
        tb ??= tfBars(cd.grid, cell.tf);
        const a = servedAt(cd, tb, m), cf = conf.get(m)!;
        if (a === null || a.p.rule.served.signal !== want || a.p.rule.served.confidence !== cf) {
          throw new Error(`the served pass at ${coin} ${cell.tf} minute ${m} is ${a === null ? 'refused' : `${a.p.rule.served.signal}/${a.p.rule.served.confidence}`}, the skeleton's call is ${want}/${cf}`);
        }
        return { conf: cf, label: a.slots[REGIME_SLOT], mask: componentMask(a.p, cell.tf) };
      };
      for (const c of planOf.get(cell.incumbent.id)!) {
        const r = conditionRecsOfCoin(c, calls, src, { m: s.m, seed: s.seed });
        admitted.set(c.id, (admitted.get(c.id) ?? 0) + r.admitted);
        const dr = drops.get(c.id) ?? {};
        for (const [k, v] of Object.entries(r.drops)) dr[k] = (dr[k] ?? 0) + (v ?? 0);
        drops.set(c.id, dr);
        if (r.recs.length > 0) fs.appendFileSync(fileOf(c), Buffer.from(Float64Array.from(r.recs).buffer));
        if (c === cell.incumbent) windows.get(c.id)!.add(r, coins, s.slippagePct, at);
      }
    }
  });

  // the windows as data only: each builder (and its stratum map) is unreachable from here
  const windowOf = new Map([...windows].map(([id, w]) => [id, w.data]));
  windows.clear();
  const opts = versusOptsOf(s), scratch = path.join(work, 'random.scratch');
  const drop = (c: Condition): void => fs.rmSync(fileOf(c), { force: true });
  const evalOf = (c: Condition): { records: number } & Record<string, unknown> => {
    const f = fileOf(c);
    const e = leanEval(fs.existsSync(f) ? [f] : [], c, coins, s.slippagePct, opts, scratch) as unknown as { records: number } & Record<string, unknown>;
    const dropped = Object.values(drops.get(c.id) ?? {}).reduce((n, v) => n + v, 0);
    if (e.records + dropped !== (admitted.get(c.id) ?? 0)) throw new Error(`coverage: ${c.id} accounts for ${e.records} records + ${dropped} drops of ${admitted.get(c.id) ?? 0} admitted calls`);
    return e;
  };
  // parity, every frame incumbent, before anything is ranked
  for (const cell of cells) {
    const c = cell.incumbent;
    const why = parityRefusal(benchRowOf(c, admitted.get(c.id) ?? 0, evalOf(c), drops.get(c.id) ?? {}, s.slippagePct), x.frameRow.get(c.id));
    if (why !== null) return ind(`parity with T16's read: ${why}`);
  }
  // the challengers' pre-scores, cell by cell: each challenger's eval and arm 0, its file dropped; then the parent's
  // arm 0 for the same-days comparison, its file dropped
  const roundCells: RoundCellIn[] = cells.map((cell) => {
    const parent = cell.incumbent;
    const pre = planOf.get(parent.id)!.slice(1).map((c) => {
      const e = evalOf(c), a = arm0Of(fileOf(c), c, coins, s.slippagePct);
      drop(c);
      let firstDay: number | null = null, lastDay: number | null = null;
      for (const t of a.trades) { const day = dayOf(t.entryMs); if (firstDay === null || day < firstDay) firstDay = day; if (lastDay === null || day > lastDay) lastDay = day; }
      return {
        conditionId: c.id, status: String(e.status), reason: String(e.reason), lbDeltaE: Number(e.lbDeltaE), deltaE: Number(e.deltaE), e: Number(e.e), records: e.records,
        armE: netE(a.trades).e, firstDay, lastDay, lastMs: a.lastMs === -Infinity ? 0 : a.lastMs,
      };
    });
    const pa = arm0Of(fileOf(parent), parent, coins, s.slippagePct).trades;
    drop(parent);
    const prescores: PreScore[] = pre.map((p) => {
      const inRange = p.firstDay === null ? [] : pa.filter((t) => dayOf(t.entryMs) >= p.firstDay! && dayOf(t.entryMs) <= p.lastDay!);
      return { ...p, parentE: netE(inRange).e };
    });
    return { cell, data: windowOf.get(parent.id)!, prescores };
  });
  const result = (d.round ?? evolveRound)({ round: o.round, nowMs: d.nowMs, cells: roundCells, pending: o.pending }, { E: d.E, diag: { B: s.B, seed: bootSeedOf(s.seed), minNEff: s.minNEff, minDays: s.minDays } });
  const tok = evolveTokenOf(result);
  if (result.verdict === 'RECORDED') {
    const frameMap = cells.map((c) => ({ venue: c.venue, tf: c.tf, servedSide: c.servedSide, bracket: c.bracket, incumbentId: c.incumbent.id }));
    fs.writeFileSync(path.join(o.out, 'queue.json'), `${canonicalJson({ wave: WAVE, round: result.round, runId: result.runId, frame: frameMap, queue: result.queue })}\n`);
    fs.writeFileSync(path.join(o.out, 'round.json'), `${canonicalJson({ wave: WAVE, stamp: { ...x.stamp, registrationSha: registrationShaOf(x.R), evolve: sha256Hex(canonicalJson(d.E)) }, token: tok.line, result })}\n`);
  }
  d.log(tok.line);
  return { code: tok.code, result };
}
