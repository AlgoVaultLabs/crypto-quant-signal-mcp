// expectancy/registry/registry-live.ts — AOE-CONDITION-REGISTRY-W1: the live read (design item 5), in the app container.
//
// One run, in this order; nothing is written until the end, and only by the injected writer (registry-db.ts):
//   1. rows     the emitted arm of `signals` (registry-db.ts `LIVE_ROWS_SQL`: no outcome column is named), created_at in
//               epoch SECONDS (refused otherwise). Eras over every row (registry-score.ts `erasOf`, T2's rule).
//   2. calls    bench-read.ts `isCall`'s rule (BUY/SELL at confidence ≥ MIN_TRACKABLE_CONFIDENCE); BINANCE and BYBIT
//               only — every other venue's calls are counted by name, INDETERMINATE (no archive source, T4 R0).
//   3. seals    per condition, registry-spec.ts `sealOf` from the clock: a sealed condition gets a SEALED row and no
//               archive is read for it. When every condition is sealed the run ends SEALED and writes nothing.
//   4. ρ̂        the power gate needs T4's registered ρ̂ (its sha checked by the caller): without it, INDETERMINATE.
//   5. windows  a condition's window is its admitted calls in the era of its cell's newest row; its other eras are
//               windows of their own (stored, never pooled, never scored).
//   6. pass 1   per coin, the archive up to the last instant it holds (`ArchiveSource.load`): a call is PENDING until
//               its UTC day plus its hold has ended inside the archive; a matured call is eligible or dropped by name
//               (data availability only). No outcome is read.
//   7. power    per window, bench-power.ts `powerOf` on that skeleton (calls and days) with T4's registered m, δ, ρ̂
//               (upper, by traded side and bracket), B, seed and day floor: a multiple > 1, or fewer scored days than
//               the floor, is UNDERPOWERED — and NOTHING about it is simulated.
//   8. pass 2   per coin again, the one trades function (registry-trades.ts) on the powered windows only: the call's
//               trade keyed by its signal id, the random arm keyed by era, stratum and draw.
//   9. score    the newest window's score row (registry-score.ts `scoreOf`); every powered window's trades stored.
// Tokens: CONDITION_SCORER_VERDICT=WROTE (exit 0, at least one score row written) | SEALED | INDETERMINATE (exit 3).
import { MIN_TRACKABLE_CONFIDENCE } from '../../../lib/published-population.js';
import { HISTORY_MIN } from '../../regime-diag/diag-spec.js';
import type { CoinData } from '../bench/bench-archive.js';
import { cellSkeletonOf, powerOf } from '../bench/bench-power.js';
import { barriersAt, coinCtx, decisionMinutes, isCall, type CoinSkeleton } from '../bench/bench-read.js';
import type { Decision } from '../bench/bench-score.js';
import type { Drop } from '../bench/bench-sim.js';
import { DAY_MS, MIN_MS, type Registered } from '../bench/bench-spec.js';
import { bootSeedOf } from '../ceiling/ceiling-pass.js';
import { netE, type TradeSide } from '../expectancy.js';
import {
  LIVE_FROM_MS, LIVE_SEAL_UNTIL_MS, LIVE_VENUES, REGIME_SEAL_UNTIL_MS, admits, cellOf, conditionOf, costBasisOf, incumbentOf, sealOf, tradedSide,
  type Condition, type Seal,
} from './registry-spec.js';
import { XREC, conditionRecsOfCoin, dropOf, sortRecs, tradesOfRecs, type PathSource, type RegistryCall } from './registry-trades.js';
import { erasOf, scoreOf } from './registry-score.js';

/** σ_1h needs the 1 h window behind an entry (regime-diag HISTORY_MIN): the archive starts that many days, plus one, early. */
export const LOOKBACK_MS = (Math.ceil(HISTORY_MIN / 1440) + 1) * DAY_MS;
const MAX_HOLD_MS = 72 * 3_600_000;

/** One row of the emitted arm, as the live reader maps it. createdAt: epoch seconds. */
export interface LiveRow {
  id: number; createdAt: number; coin: string; signal: string; confidence: number; timeframe: string; exchange: string;
  regime: string | null; ruleConfigId: string | null; verdictRuleVersion: number | null;
}
/** A coin's path as an archive holds it: the series (null: none), and the end of its contiguous coverage. */
export interface Loaded { cd: CoinData | null; availEndMs: number; why: string }
export interface ArchiveSource { load(venue: string, coin: string, fromMs: number, wantEndMs: number): Promise<Loaded> }

export interface TradeRow {
  conditionId: string; arm: 0 | 1; callKey: string; era: string; runId: string; coin: string; entryMs: number; exitMs: number;
  kind: string; stopPct: number; markPct: number | null; fundingPct: number; netR: number | null;
}
export type LiveStatus = 'READ' | 'UNDERPOWERED' | 'SEALED' | 'INDETERMINATE';
export interface ScoreRow {
  conditionId: string; runId: string; scoredAtMs: number; status: LiveStatus; verdict: string | null; reason: string; era: string | null;
  n: number | null; nEff: number | null; days: number | null; e: number | null; lbE: number | null; ubE: number | null;
  eRandom: number | null; deltaE: number | null; lbDeltaE: number | null; ubDeltaE: number | null;
  maxLosingStreak: number | null; maxDrawdownR: number | null; powerMultiple: number | null; pending: number;
  sealed: Seal | null; drops: string; costBasis: string;
}
export interface WritePlan { runId: string; conditions: Condition[]; items: Array<{ score: ScoreRow; trades: TradeRow[] }> }
export interface Written { conditions: number; trades: number; scores: number }
export type Rho = Readonly<Record<string, { upper: number }>>;

export interface LiveDeps {
  nowMs: number;
  /** 'db': the emitted arm from LIVE_FROM_MS, sealed by the clock; 'file': a calls file (the dress rehearsal), sealed
   *  by its own rows' dates. */
  source: 'db' | 'file';
  rows: readonly LiveRow[];
  conditions: readonly Condition[];
  archive: ArchiveSource;
  rho: Rho | null;
  R: Registered;
  /** Null: a dry run — nothing written, never WROTE. */
  write: ((p: WritePlan) => Promise<Written>) | null;
  log: (line: string) => void;
  /** The seal function (registry-spec.ts `sealOf`); a seam for the self-test's mutant only. */
  sealOf?: typeof sealOf;
}
export interface LiveCounts {
  READ: number; UNDERPOWERED: number; SEALED: number; INDETERMINATE: number; pending: number;
  scoreRows: number; tradeRows: number; written: Written | null; noSource: Record<string, number>;
}
export interface LiveResult { code: number; line: string; counts: LiveCounts; plan: WritePlan }

const fin = (x: number | null | undefined): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const dayOf = (ms: number): number => Math.floor(ms / DAY_MS) * DAY_MS;
const holdMsOf = (c: Condition): number => c.bracket.holdH * 3_600_000;

interface Call { row: LiveRow; ms: number; side: TradeSide; era: string }
interface Win {
  era: string | null; newest: boolean;
  /** The window's admitted calls by `venue|coin`, in served order. */
  byCoin: Map<string, Call[]>;
  pending: number; drops: Partial<Record<Drop, number>>; entries: Array<[number, number, string]>;
  /** The matured, eligible calls by `venue|coin` (pass 1), the only ones pass 2 may simulate. */
  matured: Map<string, Call[]>;
  status: 'UNDERPOWERED' | 'POWERED' | 'INDETERMINATE'; reason: string; multiple: number | null;
  recs: number[]; keys: string[];
}
interface Work { cond: Condition; seal: Seal | null; windows: Win[]; error: string | null }

/** Every live incumbent: each bench venue × decision timeframe × side × bracket, the served rule of its cell. */
export function liveIncumbents(tfs: readonly string[], brackets: readonly string[]): Condition[] {
  const out: Condition[] = [];
  for (const venue of LIVE_VENUES) for (const tf of tfs) for (const side of ['long', 'short'] as const) for (const b of brackets) out.push(incumbentOf(venue, tf, side, b));
  return out;
}

/** Parents before their children, then by id: the order the registry rows are inserted in. */
function parentsFirst(conds: readonly Condition[]): Condition[] {
  const byId = new Map(conds.map((c) => [c.id, c] as const)), depth = new Map<string, number>();
  const d = (c: Condition, seen: Set<string>): number => {
    if (depth.has(c.id)) return depth.get(c.id)!;
    if (seen.has(c.id)) throw new Error(`condition ${c.id}: a parent cycle`);
    seen.add(c.id);
    const p = c.parentId === null ? null : byId.get(c.parentId) ?? null;
    const v = p === null ? 0 : d(p, seen) + 1;
    depth.set(c.id, v);
    return v;
  };
  return [...conds].sort((a, b) => d(a, new Set()) - d(b, new Set()) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export async function liveRun(d: LiveDeps): Promise<LiveResult> {
  const seal = d.sealOf ?? sealOf;
  const runId = `live-${new Date(d.nowMs).toISOString().slice(0, 10)}`;
  const plan: WritePlan = { runId, conditions: [], items: [] };
  const counts: LiveCounts = { READ: 0, UNDERPOWERED: 0, SEALED: 0, INDETERMINATE: 0, pending: 0, scoreRows: 0, tradeRows: 0, written: null, noSource: {} };
  const done = (line: string, code: number): LiveResult => { d.log(line); return { code, line, counts, plan }; };
  const refuse = (why: string): LiveResult => { plan.items = []; plan.conditions = []; return done(`CONDITION_SCORER_VERDICT=INDETERMINATE — ${why}`, 3); };

  // 1–2. rows, eras, calls
  const bad = d.rows.find((r) => !Number.isInteger(r.createdAt) || r.createdAt <= 0 || r.createdAt >= 1e11);
  if (bad) return refuse(`signals.created_at ${bad.createdAt} on row ${bad.id} is not epoch seconds`);
  const eras = erasOf(d.rows);
  const calls: Call[] = [];
  for (const r of [...d.rows].sort((a, b) => a.createdAt - b.createdAt || a.id - b.id)) {
    if (d.source === 'db' && r.createdAt * 1000 < LIVE_FROM_MS) continue;
    if (!isCall({ signal: r.signal, confidence: r.confidence } as Decision)) continue;
    if (r.signal !== 'BUY' && r.signal !== 'SELL') return refuse(`signal ${JSON.stringify(r.signal)} on row ${r.id} is none of BUY, SELL, HOLD`);
    if (!LIVE_VENUES.includes(r.exchange)) { counts.noSource[r.exchange] = (counts.noSource[r.exchange] ?? 0) + 1; continue; }
    calls.push({ row: r, ms: r.createdAt * 1000, side: r.signal === 'BUY' ? 'long' : 'short', era: eras.get(r.id)! });
  }

  // 3. seals, then 5. windows
  const coinKey = (venue: string, coin: string): string => `${venue}|${coin}`;
  const byScope = new Map<string, Call[]>();
  for (const c of calls) { const k = `${c.row.exchange}|${c.row.timeframe}|${c.side}`; const a = byScope.get(k); if (a) a.push(c); else byScope.set(k, [c]); }
  const work: Work[] = d.conditions.map((cond) => {
    const scope = byScope.get(`${cond.scope.venue}|${cond.scope.tf}|${cond.scope.servedSide}`) ?? [];
    const last = scope.length > 0 ? scope[scope.length - 1] : null;
    const w = d.source === 'db'
      ? { nowMs: d.nowMs, lastRowMs: d.nowMs, lastOutcomeMs: d.nowMs }
      : { nowMs: d.nowMs, lastRowMs: last === null ? -Infinity : last.ms, lastOutcomeMs: last === null ? -Infinity : Math.max(...scope.map((c) => dayOf(c.ms) + DAY_MS + holdMsOf(cond))) };
    const s = seal(cond, w);
    if (s !== null) return { cond, seal: s, windows: [], error: null };
    const newestEra = last === null ? null : last.era;
    const byEra = new Map<string, Call[]>();
    for (const c of scope) {
      if (!admits(cond, { side: c.side, confidence: c.row.confidence, regime: c.row.regime })) continue;
      const a = byEra.get(c.era);
      if (a) a.push(c); else byEra.set(c.era, [c]);
    }
    const win = (era: string | null, cs: Call[]): Win => {
      const byCoin = new Map<string, Call[]>();
      for (const c of cs) { const k = coinKey(c.row.exchange, c.row.coin); const a = byCoin.get(k); if (a) a.push(c); else byCoin.set(k, [c]); }
      return { era, newest: era === newestEra, byCoin, pending: 0, drops: {}, entries: [], matured: new Map(), status: 'UNDERPOWERED', reason: '', multiple: null, recs: [], keys: [] };
    };
    const windows = [...byEra.entries()].filter(([era]) => era !== newestEra).map(([era, cs]) => win(era, cs));
    windows.push(win(newestEra, newestEra === null ? [] : byEra.get(newestEra) ?? []));
    return { cond, seal: null, windows, error: null };
  });
  const open = work.filter((w) => w.seal === null);
  if (open.length > 0 && d.rho === null) return refuse('the registered ρ̂ file is required to gate power (--rho FILE, its sha256 = REGISTERED.rhoSha256)');

  // 6. pass 1: per coin, maturity and eligibility — no outcome
  const need = new Map<string, { venue: string; coin: string; from: number; to: number }>();
  for (const w of open) for (const win of w.windows) for (const [k, cs] of win.byCoin) {
    const g = need.get(k) ?? { venue: cs[0].row.exchange, coin: cs[0].row.coin, from: Infinity, to: -Infinity };
    for (const c of cs) { g.from = Math.min(g.from, dayOf(c.ms)); g.to = Math.max(g.to, dayOf(c.ms) + DAY_MS); }
    need.set(k, g);
  }
  const coinsOf = new Map<string, string[]>();
  for (const g of need.values()) { const a = coinsOf.get(g.venue); if (a) a.push(g.coin); else coinsOf.set(g.venue, [g.coin]); }
  for (const v of coinsOf.values()) v.sort();
  const wantEnd = Math.floor(d.nowMs / MIN_MS) * MIN_MS;
  const window = (g: { from: number; to: number }): [number, number] => [g.from - LOOKBACK_MS, Math.min(wantEnd, g.to + MAX_HOLD_MS)];
  const avail = new Map<string, number>();
  const ctxOf = (cd: CoinData, needSigma: boolean) => coinCtx(cd, { venue: cd.venue, coin: cd.coin, t0Ms: cd.grid.span.t0Ms, tfs: {} } as CoinSkeleton, needSigma);
  for (const k of [...need.keys()].sort()) {
    const g = need.get(k)!;
    const [from, to] = window(g);
    let got: Loaded;
    try { got = await d.archive.load(g.venue, g.coin, from, to); } catch (e) { got = { cd: null, availEndMs: -Infinity, why: e instanceof Error ? e.message : String(e) }; }
    const end = got.cd === null ? -Infinity : got.availEndMs;
    avail.set(k, end);
    const ctx = got.cd === null ? null : ctxOf(got.cd, true);
    const src: PathSource | null = ctx === null ? null : { c: ctx, coinIdx: 0, endMs: end, pool: () => new Int32Array(0) };
    for (const w of open) for (const win of w.windows) for (const c of win.byCoin.get(k) ?? []) {
      if (src === null || dayOf(c.ms) + DAY_MS + holdMsOf(w.cond) > end) { win.pending++; continue; }
      const m = Math.floor((c.ms - src.c.cd.grid.span.t0Ms) / MIN_MS);
      const drop = dropOf(src, w.cond.bracket, m, tradedSide(w.cond));
      if (drop !== null) { win.drops[drop] = (win.drops[drop] ?? 0) + 1; continue; }
      win.entries.push([Math.floor(c.ms / DAY_MS), barriersAt(src.c, w.cond.bracket, m)!.stopPct, c.row.coin]);
      const mm = win.matured.get(k);
      if (mm) mm.push(c); else win.matured.set(k, [c]);
    }
  }

  // 7. power, per window — calls and days only
  for (const w of open) {
    const side = tradedSide(w.cond), venue = w.cond.scope.venue, slip = d.R.slippagePct[venue], rhoKey = `${side}|${w.cond.bracket.id}`;
    for (const win of w.windows) {
      if (typeof slip !== 'number') { win.status = 'INDETERMINATE'; win.reason = `no registered slippage for ${venue}`; continue; }
      const rho = d.rho![rhoKey]?.upper;
      if (typeof rho !== 'number' || !Number.isFinite(rho)) { win.status = 'INDETERMINATE'; win.reason = `ρ̂ holds no ${rhoKey}`; continue; }
      const p = powerOf(cellSkeletonOf(w.cond.scope.tf, side, w.cond.bracket.id, win.entries, slip, venue), { m: d.R.m, rho, B: d.R.B, seed: d.R.seed, slippagePct: slip, minDays: d.R.minDays, deltaR: d.R.deltaR });
      win.multiple = fin(p.multiple);
      if (!(p.multiple <= 1)) { win.status = 'UNDERPOWERED'; win.reason = `power multiple ${Number.isFinite(p.multiple) ? p.multiple.toFixed(3) : String(p.multiple)} > 1${p.reason ? ` (${p.reason})` : ''}`; continue; }
      if (p.days < d.R.minDays) { win.status = 'UNDERPOWERED'; win.reason = `under the day floor: ${p.days} UTC day(s) < ${d.R.minDays} (REGISTERED.minDays)`; continue; }
      win.status = 'POWERED';
    }
  }

  // 8. pass 2: powered windows only
  const powered = (k: string) => open.flatMap((w) => w.windows.filter((win) => win.status === 'POWERED' && win.matured.has(k)).map((win) => ({ w, win })));
  for (const k of [...need.keys()].sort()) {
    const todo = powered(k);
    if (todo.length === 0) continue;
    const g = need.get(k)!;
    const [from, to] = window(g);
    let got: Loaded;
    try { got = await d.archive.load(g.venue, g.coin, from, to); } catch (e) { got = { cd: null, availEndMs: -Infinity, why: e instanceof Error ? e.message : String(e) }; }
    const end = avail.get(k)!;
    if (got.cd === null || got.availEndMs < end) {
      for (const { w } of todo) w.error ??= `${k}: the archive holds less in pass 2 than in pass 1 (${got.why || 'shrank'})`;
      continue;
    }
    const cd = got.cd, ctx = ctxOf(cd, true), t0 = cd.grid.span.t0Ms;
    const coinIdx = coinsOf.get(g.venue)!.indexOf(g.coin);
    const src: PathSource = { c: ctx, coinIdx, endMs: end, pool: (tf, m) => { const day = dayOf(t0 + m * MIN_MS); return Int32Array.from(decisionMinutes(cd, tf, day, day + DAY_MS)); } };
    for (const { w, win } of todo) {
      if (w.error !== null) continue;
      const mine: RegistryCall[] = win.matured.get(k)!
        .map((c) => ({ key: String(c.row.id), m: Math.floor((c.ms - t0) / MIN_MS), side: c.side, confidence: c.row.confidence, regime: c.row.regime }));
      try {
        const r = conditionRecsOfCoin(w.cond, mine, src, { m: d.R.m, seed: d.R.seed, randomKeyPrefix: `${win.era}|` });
        if (Object.values(r.drops).some((v) => (v ?? 0) > 0)) throw new Error(`${k}: a call eligible in pass 1 dropped in pass 2`);
        for (const x of r.recs) win.recs.push(x);
        for (const x of r.keys) win.keys.push(x);
      } catch (e) { w.error = e instanceof Error ? e.message : String(e); }
    }
  }

  // 9. score rows and trade rows, in condition order
  const base = (cond: Condition, status: LiveStatus, reason: string, win: Win | null, sealed: Seal | null): ScoreRow => ({
    conditionId: cond.id, runId, scoredAtMs: d.nowMs, status, verdict: null, reason, era: win?.era ?? null,
    n: null, nEff: null, days: null, e: null, lbE: null, ubE: null, eRandom: null, deltaE: null, lbDeltaE: null, ubDeltaE: null,
    maxLosingStreak: null, maxDrawdownR: null, powerMultiple: win?.multiple ?? null, pending: win?.pending ?? 0, sealed,
    drops: JSON.stringify(Object.fromEntries(Object.entries(win?.drops ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)))),
    costBasis: costBasisOf(d.R.slippagePct[cond.scope.venue] ?? NaN),
  });
  for (const w of work) {
    const cond = w.cond;
    if (w.seal !== null) {
      const until = w.seal === 'date' ? new Date(LIVE_SEAL_UNTIL_MS).toISOString() : new Date(REGIME_SEAL_UNTIL_MS).toISOString();
      plan.items.push({ score: base(cond, 'SEALED', `sealed (${w.seal}) until ${until}`, null, w.seal), trades: [] });
      continue;
    }
    const newest = w.windows.find((x) => x.newest)!;
    if (w.error !== null) { plan.items.push({ score: base(cond, 'INDETERMINATE', w.error, newest, null), trades: [] }); continue; }
    const slip = d.R.slippagePct[cond.scope.venue] as number;
    const coins = coinsOf.get(cond.scope.venue) ?? [];
    const trades: TradeRow[] = [];
    let score: ScoreRow | null = null;
    for (const win of w.windows) {
      if (win.status !== 'POWERED') {
        if (win.newest) score = base(cond, win.status === 'INDETERMINATE' ? 'INDETERMINATE' : 'UNDERPOWERED', win.reason, win, null);
        continue;
      }
      const sorted = sortRecs(Float64Array.from(win.recs), win.keys);
      const cell = tradesOfRecs(sorted.recs, 0, cond, coins, slip), random = tradesOfRecs(sorted.recs, 1, cond, coins, slip);
      for (const [arm, t] of [[0, cell], [1, random]] as const) {
        t.trades.forEach((tr, j) => {
          const i = t.at[j];
          trades.push({
            conditionId: cond.id, arm, callKey: sorted.keys[i], era: win.era as string, runId, coin: tr.coin, entryMs: tr.entryMs, exitMs: t.exits[j],
            kind: tr.kind, stopPct: tr.stopPct, markPct: tr.markPct, fundingPct: sorted.recs[i * XREC + 4], netR: fin(netE([tr]).e),
          });
        });
      }
      if (!win.newest) continue;
      const sc = scoreOf(cell.trades, cell.exits, random.trades, cond.scope.tf, { minNEff: d.R.minNEff, minDays: d.R.minDays, B: d.R.B, seed: bootSeedOf(d.R.seed) });
      score = {
        ...base(cond, sc.status, sc.reason, win, null), verdict: sc.verdict,
        n: sc.n, nEff: fin(sc.nEff), days: sc.days, e: fin(sc.e), lbE: fin(sc.lbE), ubE: fin(sc.ubE), eRandom: fin(sc.eRandom), deltaE: fin(sc.deltaE),
        lbDeltaE: fin(sc.lbDeltaE), ubDeltaE: fin(sc.ubDeltaE), maxLosingStreak: sc.maxLosingStreak, maxDrawdownR: fin(sc.maxDrawdownR),
      };
    }
    plan.items.push({ score: score!, trades });
  }
  for (const it of plan.items) { counts[it.score.status]++; counts.pending += it.score.pending; counts.tradeRows += it.trades.length; }
  counts.scoreRows = plan.items.length;
  const sealedAll = counts.scoreRows > 0 && counts.SEALED === counts.scoreRows;
  if (!sealedAll) {
    plan.conditions = parentsFirst(d.conditions);
    if (d.write !== null) {
      try { counts.written = await d.write(plan); } catch (e) { return refuse(`the write failed: ${e instanceof Error ? e.message : String(e)}`); }
    }
  }
  const tok = liveTokenOf(counts, d.write === null);
  return done(`${tok.line} run=${runId}`, tok.code);
}

/** CONDITION_SCORER_VERDICT: WROTE (exit 0) only with at least one score row written; SEALED when every condition is
 *  sealed; otherwise INDETERMINATE (exit 3) — a dry run included, which never claims WROTE. */
export function liveTokenOf(c: LiveCounts, dryRun: boolean): { line: string; code: number } {
  const noSource = Object.entries(c.noSource).sort(([a], [b]) => (a < b ? -1 : 1)).map(([v, n]) => `${v}:${n}`).join(',') || 'none';
  const tail = `READ=${c.READ} UNDERPOWERED=${c.UNDERPOWERED} SEALED=${c.SEALED} INDETERMINATE=${c.INDETERMINATE} pending=${c.pending} score_rows=${c.scoreRows} trade_rows=${c.tradeRows}`
    + ` written=${c.written === null ? 'none' : `conditions:${c.written.conditions},trades:${c.written.trades},scores:${c.written.scores}`} no_source=${noSource}`;
  if (c.scoreRows === 0) return { line: `CONDITION_SCORER_VERDICT=INDETERMINATE — no condition to score; ${tail}`, code: 3 };
  if (c.SEALED === c.scoreRows) return { line: `CONDITION_SCORER_VERDICT=SEALED — every condition sealed, nothing read or written; ${tail}`, code: 3 };
  if (dryRun) return { line: `CONDITION_SCORER_VERDICT=INDETERMINATE — dry run: nothing written; ${tail}`, code: 3 };
  if (c.written === null || c.written.scores < 1) return { line: `CONDITION_SCORER_VERDICT=INDETERMINATE — 0 score rows written (a rerun of a stored run writes none); ${tail}`, code: 3 };
  return { line: `CONDITION_SCORER_VERDICT=WROTE — ${tail}`, code: 0 };
}

// ── the self-test ──────────────────────────────────────────────────────────────────────────────────────────────────
/** Two ways: the token's truth table, and the date seal through a whole run (no archive, no writer may be touched).
 *  Each has a seam a mutant breaks. */
export async function liveSelfTest(seams: { tokenOf?: typeof liveTokenOf; sealOf?: typeof sealOf } = {}): Promise<{ ok: boolean; lines: string[] }> {
  const tokenOf = seams.tokenOf ?? liveTokenOf;
  const lines: string[] = [];
  const check = (name: string, ok: boolean): void => { lines.push(`${ok ? 'ok' : 'FAIL'} ${name}`); };
  const c = (o: Partial<LiveCounts>): LiveCounts => ({ READ: 0, UNDERPOWERED: 0, SEALED: 0, INDETERMINATE: 0, pending: 0, scoreRows: 0, tradeRows: 0, written: null, noSource: {}, ...o });
  const t = (o: Partial<LiveCounts>, dry = false) => tokenOf(c(o), dry);
  check('WROTE, exit 0, with a score row written', /^CONDITION_SCORER_VERDICT=WROTE — /.test(t({ READ: 1, scoreRows: 1, written: { conditions: 1, trades: 2, scores: 1 } }).line) && t({ READ: 1, scoreRows: 1, written: { conditions: 1, trades: 2, scores: 1 } }).code === 0);
  check('SEALED, exit 3, when every condition is sealed', /^CONDITION_SCORER_VERDICT=SEALED — /.test(t({ SEALED: 2, scoreRows: 2 }).line) && t({ SEALED: 2, scoreRows: 2 }).code === 3);
  check('INDETERMINATE, exit 3, when 0 score rows were written', t({ READ: 1, scoreRows: 1, written: { conditions: 0, trades: 0, scores: 0 } }).code === 3);
  check('INDETERMINATE, exit 3, on a dry run', /dry run/.test(t({ READ: 1, scoreRows: 1 }, true).line) && t({ READ: 1, scoreRows: 1 }, true).code === 3);
  check('INDETERMINATE, exit 3, with no condition', t({}).code === 3);
  const touched: string[] = [];
  const cond = incumbentOf('BINANCE', '1h', 'long', 'S2@4h');
  const r = await liveRun({
    nowMs: LIVE_SEAL_UNTIL_MS - MIN_MS, source: 'db', conditions: [cond], rho: null,
    rows: [{ id: 1, createdAt: Math.floor(LIVE_FROM_MS / 1000) + 3600, coin: 'BTC', signal: 'BUY', confidence: 70, timeframe: '1h', exchange: 'BINANCE', regime: null, ruleConfigId: 'x', verdictRuleVersion: 2 }],
    archive: { load: async () => { touched.push('archive'); return { cd: null, availEndMs: 0, why: 'self-test' }; } },
    R: { path: '', m: 1, seed: 's', B: 1, minNEff: 0, minDays: 20, slippagePct: { BINANCE: 0 }, skeletonSha: '', deltaR: 0.1, underpowered: [], rhoSha256: '', inputs: {}, rhoK: 1, windows: { corpusFromMs: 0, tDiagEndMs: 0, rhoFromMs: 0, rhoEndMs: 0 } },
    write: async () => { touched.push('write'); return { conditions: 0, trades: 0, scores: 0 }; }, log: () => undefined, sealOf: seams.sealOf,
  });
  check(`a live run before ${new Date(LIVE_SEAL_UNTIL_MS).toISOString()} is SEALED and touches neither archive nor store`, /^CONDITION_SCORER_VERDICT=SEALED — /.test(r.line) && r.code === 3 && touched.length === 0);
  check('a condition dial row round-trips', conditionOf(cond.scope, cond.dials).id === cond.id && cellOf(cond) === '1h|long|S2@4h');
  check('the trackable floor is the incumbent floor', cond.dials.floor === MIN_TRACKABLE_CONFIDENCE);
  return { ok: lines.every((l) => l.startsWith('ok')), lines };
}
