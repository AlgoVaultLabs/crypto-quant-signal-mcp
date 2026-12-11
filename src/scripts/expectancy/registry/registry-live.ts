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
//               its UTC day plus its hold has ended inside the archive, and dropped by name (`unpublished`) once that
//               has stayed unpublished for UNPUBLISHED_AFTER_MS; a matured call is eligible or dropped by name (data
//               availability only). No outcome is read. A load that FAILED (network, checksum, any status but 404) is
//               not an absence: every condition whose window needs that coin is not scored this run — no row, the
//               failure named in the token — so a rerun the same day can still score it (the store is insert-only).
//   7. power    per window, bench-power.ts `powerOf` on that skeleton (calls and days) with T4's registered m, δ, ρ̂
//               (upper, by traded side and bracket), B, seed and day floor: a multiple > 1, or fewer scored days than
//               the floor, is UNDERPOWERED — and NOTHING about it is simulated.
//   8. pass 2   per coin again, the one trades function (registry-trades.ts) on the powered windows only: the call's
//               trade keyed by its signal id, the random arm keyed by era, stratum and draw.
//   9. score    the newest window's score row (registry-score.ts `scoreOf`); every powered window's trades stored.
// The random arm is every decision minute of the call's UTC day (LIVE_RANDOM_BASIS, CORRECTION 3), named in every row.
// Tokens: CONDITION_SCORER_VERDICT=WROTE (exit 0: at least one score row written and no condition left unscored by a
// failure) | SEALED | INDETERMINATE (exit 3).
import { MIN_TRACKABLE_CONFIDENCE } from '../../../lib/published-population.js';
import { HISTORY_MIN, HOLDS_H } from '../../regime-diag/diag-spec.js';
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
/** The longest hold of the menu (BRACKET_MENU is SHAPES × HOLDS_H): how far past its last call a coin's archive is read. */
export const MAX_HOLD_MS = Math.max(...HOLDS_H) * 3_600_000;
/**
 * How long a call may wait for the archive its day and hold need before it is dropped by name (`unpublished`) instead
 * of staying pending. Longer than the venues' publication lag, monthly funding included: data.binance.vision publishes
 * a month's funding file only after the month ends, so a path that ends on a month's first day waits that whole month
 * plus the publication delay. The delay has not been constant: measured 2026-12-05, November's file landed on
 * 1 December (a daily 1 m file, the next day), but the review-2 probe of the BTCUSDT and ETHUSDT fundingRate files
 * found the 2025-01 to 2025-06 months landing on the 16th or 17th of the following month (31 days + 16 ≈ 47 days for a
 * path that ends on 1 January). Two months clears that older schedule with two weeks to spare. Bybit is read live,
 * with no lag.
 */
export const UNPUBLISHED_AFTER_MS = 62 * DAY_MS;
/** CORRECTION 3, printed in every live score row: how the live random arm differs from T4 §4.3's. */
const LIVE_RANDOM_BASIS = (tf: string): string =>
  ` · random arm: every ${tf} decision minute of the call's UTC day (live; T4 §4.3 also leaves out the skeleton's refused minutes, which the live read cannot rebuild: the archive carries no open interest)`;
type LiveDrop = Drop | 'unpublished';

/** One row of the emitted arm, as the live reader maps it. createdAt: epoch seconds. */
export interface LiveRow {
  id: number; createdAt: number; coin: string; signal: string; confidence: number; timeframe: string; exchange: string;
  regime: string | null; ruleConfigId: string | null; verdictRuleVersion: number | null;
}
/** A coin's path as an archive holds it: the series (null: nothing published), and the end of its coverage — the start
 *  of the venue's trailing unpublished run. `failed`: the venue could not be READ (a network error, a checksum
 *  mismatch, any status but 404) — never an absence, never a shorter coverage. */
export interface Loaded { cd: CoinData | null; availEndMs: number; why: string; failed?: string }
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
  /** Conditions NOT scored this run (a failed archive load): no row was stored for them, each failure named. */
  errored: number; errors: string[];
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
  pending: number; drops: Partial<Record<LiveDrop, number>>; entries: Array<[number, number, string]>;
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
export function parentsFirst(conds: readonly Condition[]): Condition[] {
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

// ── the steps one derivation shares (AOE-CONDITION-NIGHTLY-W1: liveRun and the incremental scorer, registry-nightly.ts,
//    call these and nothing else; the oracle's bytes are the incremental scorer's bytes by construction) ────────────────
/** Step 7 for one window: power from its calls and days only (entries `[UTC day, stopPct, coin]`, in pass-1 order). */
export function windowPowerOf(cond: Condition, entries: Iterable<readonly [number, number, string]>, R: Registered, rho: Rho): { status: 'UNDERPOWERED' | 'POWERED' | 'INDETERMINATE'; reason: string; multiple: number | null } {
  const side = tradedSide(cond), venue = cond.scope.venue, slip = R.slippagePct[venue], rhoKey = `${side}|${cond.bracket.id}`;
  if (typeof slip !== 'number') return { status: 'INDETERMINATE', reason: `no registered slippage for ${venue}`, multiple: null };
  const r = rho[rhoKey]?.upper;
  if (typeof r !== 'number' || !Number.isFinite(r)) return { status: 'INDETERMINATE', reason: `ρ̂ holds no ${rhoKey}`, multiple: null };
  const p = powerOf(cellSkeletonOf(cond.scope.tf, side, cond.bracket.id, entries, slip, venue), { m: R.m, rho: r, B: R.B, seed: R.seed, slippagePct: slip, minDays: R.minDays, deltaR: R.deltaR });
  const multiple = fin(p.multiple);
  if (!(p.multiple <= 1)) return { status: 'UNDERPOWERED', reason: `power multiple ${Number.isFinite(p.multiple) ? p.multiple.toFixed(3) : String(p.multiple)} > 1${p.reason ? ` (${p.reason})` : ''}`, multiple };
  if (p.days < R.minDays) return { status: 'UNDERPOWERED', reason: `under the day floor: ${p.days} UTC day(s) < ${R.minDays} (REGISTERED.minDays)`, multiple };
  return { status: 'POWERED', reason: '', multiple };
}

/** A score row's fields before any score: the window's era, power multiple, pending count and drops (sorted by name). */
export function scoreBaseOf(
  cond: Condition, status: LiveStatus, reason: string,
  win: { era: string | null; multiple: number | null; pending: number; drops: Partial<Record<string, number>> } | null,
  sealed: Seal | null, at: { runId: string; nowMs: number; R: Registered },
): ScoreRow {
  return {
    conditionId: cond.id, runId: at.runId, scoredAtMs: at.nowMs, status, verdict: null, reason, era: win?.era ?? null,
    n: null, nEff: null, days: null, e: null, lbE: null, ubE: null, eRandom: null, deltaE: null, lbDeltaE: null, ubDeltaE: null,
    maxLosingStreak: null, maxDrawdownR: null, powerMultiple: win?.multiple ?? null, pending: win?.pending ?? 0, sealed,
    drops: JSON.stringify(Object.fromEntries(Object.entries(win?.drops ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)))),
    costBasis: `${costBasisOf(at.R.slippagePct[cond.scope.venue] ?? NaN)}${LIVE_RANDOM_BASIS(cond.scope.tf)}`,
  };
}

/** A sealed condition's reason. */
export const sealedReasonOf = (seal: Seal): string =>
  `sealed (${seal}) until ${seal === 'date' ? new Date(LIVE_SEAL_UNTIL_MS).toISOString() : new Date(REGIME_SEAL_UNTIL_MS).toISOString()}`;

export interface WindowTrades { cell: ReturnType<typeof tradesOfRecs>; random: ReturnType<typeof tradesOfRecs>; rows: TradeRow[] }
/** A powered window's records (XREC numbers each, in pass-2 insertion order, with their keys) as the store's trade rows:
 *  sorted once (registry-trades.ts `sortRecs`), each arm's trades, the call's arm first. */
export function windowTradesOf(recs: ArrayLike<number>, keys: readonly string[], cond: Condition, coins: readonly string[], slip: number, era: string, runId: string, withRows = true): WindowTrades {
  const sorted = sortRecs(Float64Array.from(recs), keys);
  const cell = tradesOfRecs(sorted.recs, 0, cond, coins, slip), random = tradesOfRecs(sorted.recs, 1, cond, coins, slip);
  const rows: TradeRow[] = [];
  if (withRows) for (const [arm, t] of [[0, cell], [1, random]] as const) {
    t.trades.forEach((tr, j) => {
      const i = t.at[j];
      rows.push({
        conditionId: cond.id, arm, callKey: sorted.keys[i], era, runId, coin: tr.coin, entryMs: tr.entryMs, exitMs: t.exits[j],
        kind: tr.kind, stopPct: tr.stopPct, markPct: tr.markPct, fundingPct: sorted.recs[i * XREC + 4], netR: fin(netE([tr]).e),
      });
    });
  }
  return { cell, random, rows };
}

/** The newest powered window's score row: `base` (scoreBaseOf) with the window's score (registry-score.ts `scoreOf`). */
export function windowScoreOf(base: ScoreRow, cond: Condition, t: Pick<WindowTrades, 'cell' | 'random'>, R: Registered): ScoreRow {
  const sc = scoreOf(t.cell.trades, t.cell.exits, t.random.trades, cond.scope.tf, { minNEff: R.minNEff, minDays: R.minDays, B: R.B, seed: bootSeedOf(R.seed) });
  return {
    ...base, status: sc.status, reason: sc.reason, verdict: sc.verdict,
    n: sc.n, nEff: fin(sc.nEff), days: sc.days, e: fin(sc.e), lbE: fin(sc.lbE), ubE: fin(sc.ubE), eRandom: fin(sc.eRandom), deltaE: fin(sc.deltaE),
    lbDeltaE: fin(sc.lbDeltaE), ubDeltaE: fin(sc.ubDeltaE), maxLosingStreak: sc.maxLosingStreak, maxDrawdownR: fin(sc.maxDrawdownR),
  };
}

/** Whether a run writes: never when every row is SEALED, nor when every open condition failed (the SEALED rows alone
 *  would record a run that read nothing). */
export function writesOf(items: ReadonlyArray<{ score: ScoreRow }>, errored: number): boolean {
  const sealedAll = items.length > 0 && items.every((it) => it.score.status === 'SEALED') && errored === 0;
  return !sealedAll && (errored === 0 || items.some((it) => it.score.status !== 'SEALED'));
}

export async function liveRun(d: LiveDeps): Promise<LiveResult> {
  const seal = d.sealOf ?? sealOf;
  const runId = `live-${new Date(d.nowMs).toISOString().slice(0, 10)}`;
  const plan: WritePlan = { runId, conditions: [], items: [] };
  const counts: LiveCounts = { READ: 0, UNDERPOWERED: 0, SEALED: 0, INDETERMINATE: 0, pending: 0, scoreRows: 0, tradeRows: 0, written: null, noSource: {}, errored: 0, errors: [] };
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
  /** One archive load; a throw is a failure, never an absence. */
  const loadOf = async (venue: string, coin: string, from: number, to: number): Promise<Loaded> => {
    try { return await d.archive.load(venue, coin, from, to); } catch (e) { return { cd: null, availEndMs: -Infinity, why: '', failed: e instanceof Error ? e.message : String(e) }; }
  };
  const ctxOf = (cd: CoinData, needSigma: boolean) => coinCtx(cd, { venue: cd.venue, coin: cd.coin, t0Ms: cd.grid.span.t0Ms, tfs: {} } as CoinSkeleton, needSigma);
  for (const k of [...need.keys()].sort()) {
    const g = need.get(k)!;
    const [from, to] = window(g);
    const got = await loadOf(g.venue, g.coin, from, to);
    if (got.failed !== undefined) {
      for (const w of open) if (w.windows.some((win) => win.byCoin.has(k))) w.error ??= `${k}: archive load failed — ${got.failed}`;
      continue;
    }
    const end = got.cd === null ? -Infinity : got.availEndMs;
    avail.set(k, end);
    const ctx = got.cd === null ? null : ctxOf(got.cd, true);
    const src: PathSource | null = ctx === null ? null : { c: ctx, coinIdx: 0, endMs: end, pool: () => new Int32Array(0) };
    for (const w of open) for (const win of w.windows) for (const c of win.byCoin.get(k) ?? []) {
      const needEnd = dayOf(c.ms) + DAY_MS + holdMsOf(w.cond);
      if (src === null || needEnd > end) {
        if (d.nowMs - needEnd > UNPUBLISHED_AFTER_MS) win.drops.unpublished = (win.drops.unpublished ?? 0) + 1;
        else win.pending++;
        continue;
      }
      const m = Math.floor((c.ms - src.c.cd.grid.span.t0Ms) / MIN_MS);
      const drop = dropOf(src, w.cond.bracket, m, tradedSide(w.cond));
      if (drop !== null) { win.drops[drop] = (win.drops[drop] ?? 0) + 1; continue; }
      win.entries.push([Math.floor(c.ms / DAY_MS), barriersAt(src.c, w.cond.bracket, m)!.stopPct, c.row.coin]);
      const mm = win.matured.get(k);
      if (mm) mm.push(c); else win.matured.set(k, [c]);
    }
  }

  // 7. power, per window — calls and days only
  for (const w of open) for (const win of w.windows) Object.assign(win, windowPowerOf(w.cond, win.entries, d.R, d.rho!));

  // 8. pass 2: powered windows only
  const powered = (k: string) => open.flatMap((w) => w.windows.filter((win) => win.status === 'POWERED' && win.matured.has(k)).map((win) => ({ w, win })));
  for (const k of [...need.keys()].sort()) {
    const todo = powered(k).filter(({ w }) => w.error === null);
    if (todo.length === 0) continue;
    const g = need.get(k)!;
    const [from, to] = window(g);
    const got = await loadOf(g.venue, g.coin, from, to);
    const end = avail.get(k)!;
    if (got.failed !== undefined || got.cd === null || got.availEndMs < end) {
      for (const { w } of todo) w.error ??= `${k}: ${got.failed !== undefined ? `archive load failed in pass 2 — ${got.failed}` : `the archive holds less in pass 2 than in pass 1 (${got.why || 'shrank'})`}`;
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
  const base = (cond: Condition, status: LiveStatus, reason: string, win: Win | null, sealed: Seal | null): ScoreRow =>
    scoreBaseOf(cond, status, reason, win, sealed, { runId, nowMs: d.nowMs, R: d.R });
  for (const w of work) {
    const cond = w.cond;
    if (w.seal !== null) { plan.items.push({ score: base(cond, 'SEALED', sealedReasonOf(w.seal), null, w.seal), trades: [] }); continue; }
    if (w.error !== null) { counts.errored++; counts.errors.push(w.error); continue; }
    const slip = d.R.slippagePct[cond.scope.venue] as number;
    const coins = coinsOf.get(cond.scope.venue) ?? [];
    const trades: TradeRow[] = [];
    let score: ScoreRow | null = null;
    for (const win of w.windows) {
      if (win.status !== 'POWERED') {
        if (win.newest) score = base(cond, win.status === 'INDETERMINATE' ? 'INDETERMINATE' : 'UNDERPOWERED', win.reason, win, null);
        continue;
      }
      const t = windowTradesOf(win.recs, win.keys, cond, coins, slip, win.era as string, runId);
      for (const x of t.rows) trades.push(x);
      if (!win.newest) continue;
      score = windowScoreOf(base(cond, 'READ', '', win, null), cond, t, d.R);
    }
    plan.items.push({ score: score!, trades });
  }
  for (const it of plan.items) { counts[it.score.status]++; counts.pending += it.score.pending; counts.tradeRows += it.trades.length; }
  counts.scoreRows = plan.items.length;
  if (writesOf(plan.items, counts.errored)) {
    plan.conditions = parentsFirst(d.conditions);
    if (d.write !== null) {
      try { counts.written = await d.write(plan); } catch (e) { return refuse(`the write failed: ${e instanceof Error ? e.message : String(e)}`); }
    }
  }
  const tok = liveTokenOf(counts, d.write === null);
  return done(`${tok.line} run=${runId}`, tok.code);
}

/** CONDITION_SCORER_VERDICT: WROTE (exit 0) only with at least one score row written and no condition left unscored
 *  by a failure; SEALED when every condition is sealed; otherwise INDETERMINATE (exit 3) — a dry run included, which
 *  never claims WROTE, and a run with a failed archive load, whatever else it wrote. */
export function liveTokenOf(c: LiveCounts, dryRun: boolean): { line: string; code: number } {
  const noSource = Object.entries(c.noSource).sort(([a], [b]) => (a < b ? -1 : 1)).map(([v, n]) => `${v}:${n}`).join(',') || 'none';
  const tail = `READ=${c.READ} UNDERPOWERED=${c.UNDERPOWERED} SEALED=${c.SEALED} INDETERMINATE=${c.INDETERMINATE} pending=${c.pending} score_rows=${c.scoreRows} trade_rows=${c.tradeRows}`
    + ` written=${c.written === null ? 'none' : `conditions:${c.written.conditions},trades:${c.written.trades},scores:${c.written.scores}`} no_source=${noSource}`;
  if ((c.errored ?? 0) > 0) return { line: `CONDITION_SCORER_VERDICT=INDETERMINATE — ${c.errored} condition(s) not scored: ${c.errors[0]}; nothing stored for them (a rerun today scores them); ${tail}`, code: 3 };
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
  const c = (o: Partial<LiveCounts>): LiveCounts => ({ READ: 0, UNDERPOWERED: 0, SEALED: 0, INDETERMINATE: 0, pending: 0, scoreRows: 0, tradeRows: 0, written: null, noSource: {}, errored: 0, errors: [], ...o });
  const t = (o: Partial<LiveCounts>, dry = false) => tokenOf(c(o), dry);
  check('WROTE, exit 0, with a score row written', /^CONDITION_SCORER_VERDICT=WROTE — /.test(t({ READ: 1, scoreRows: 1, written: { conditions: 1, trades: 2, scores: 1 } }).line) && t({ READ: 1, scoreRows: 1, written: { conditions: 1, trades: 2, scores: 1 } }).code === 0);
  check('SEALED, exit 3, when every condition is sealed', /^CONDITION_SCORER_VERDICT=SEALED — /.test(t({ SEALED: 2, scoreRows: 2 }).line) && t({ SEALED: 2, scoreRows: 2 }).code === 3);
  check('INDETERMINATE, exit 3, when 0 score rows were written', t({ READ: 1, scoreRows: 1, written: { conditions: 0, trades: 0, scores: 0 } }).code === 3);
  check('INDETERMINATE, exit 3, on a dry run', /dry run/.test(t({ READ: 1, scoreRows: 1 }, true).line) && t({ READ: 1, scoreRows: 1 }, true).code === 3);
  check('INDETERMINATE, exit 3, with no condition', t({}).code === 3);
  check('INDETERMINATE, exit 3, when a condition went unscored on a failed load, whatever was written', t({ READ: 1, scoreRows: 1, written: { conditions: 1, trades: 2, scores: 1 }, errored: 1, errors: ['x'] }).code === 3);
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
