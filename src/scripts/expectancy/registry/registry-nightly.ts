// expectancy/registry/registry-nightly.ts — AOE-CONDITION-NIGHTLY-W1 (T12): the live nightly, incremental and bounded.
//
// The same run as registry-live.ts `liveRun` (T6's landed oracle) — the same rows, eras, seals, windows, maturity,
// power gate, trades and score rows, through the same functions — except that nothing stored is derived twice:
//   rows     streamed in served order (created_at, id): eras one row at a time (registry-score.ts `eraStepper`), only
//            the calls kept, compactly.
//   pass 1   only the calls with no stored FACT (nightly-store.ts) for a (traded side, hold): new calls, and pending
//            ones whose archive may have landed. A matured call's facts — every bracket of that hold, its drop or its
//            stopPct, no outcome — are stored; a pending or unpublished one stays factless and is asked again.
//   power    per window from the stored facts, in pass 1's order (coins sorted, served order within a coin): the
//            power gate never reloads an archive. One window per task, in the pool (below).
//   pass 2   only the RECORDS a powered window needs and the store lacks: the call's own record, and the random
//            arm's draws past the ones stored (a stratum's stream is prefix stable). Written per coin.
//   score    one group (traded side and bracket) at a time, each condition's newest powered window read back from the
//            store (nightly-tasks.ts `windowOf`, the one reader) in the oracle's insertion order, then registry-live.ts
//            `windowTradesOf` and `windowScoreOf` — the oracle's own code. One window per task, in the pool.
// The pool (nightly-pool.ts; ruling Q6 → A): power and score run in W worker processes, each under its own heap cap,
// one window per task; each result is matched to its window, never to the order tasks finish, so the rows do not
// depend on it. A worker that dies fails the night: one INDETERMINATE line, exit 3, nothing written by the score step.
// One coin's archive in memory at a time (pass 1, pass 2), one group's packed records (score); pass 1's and the power
// gate's maps are released before pass 2, and what pass 2 must write waits in a packed worklist (nightly-worklist.ts;
// ruling Q8 → B), so the main process carries no object high-water mark into the score phase. Loads ask the oracle's end
// (registry-live.ts: the coin's last call day + a day + the longest hold, at most now) from the earliest day with work.
// Unchanged: the seals, the 62-day unpublished bound, a failed load scoring none of that coin's conditions (no row),
// insert-only, and CONDITION_SCORER_VERDICT's truth table (registry-live.ts `liveTokenOf`); the tail adds new_records,
// read_back, bybit_requests and fetched_bytes.
import { toBybitSymbol } from '../../../lib/adapters/bybit.js';
import { symbolOf, type CoinData } from '../bench/bench-archive.js';
import { stratumKey } from '../bench/bench-random.js';
import { barriersAt, coinCtx, decisionMinutes, isCall, type CoinSkeleton } from '../bench/bench-read.js';
import type { Decision } from '../bench/bench-score.js';
import { DAY_MS, MIN_MS, type Registered } from '../bench/bench-spec.js';
import { bracketById } from '../brackets.js';
import type { TradeSide } from '../expectancy.js';
import type { IoCounters } from './nightly-archive.js';
import { WorkerFailure, inlinePool, type NightlyPool } from './nightly-pool.js';
import { bracketsOfHold, encodeFacts, factOf, type FactsKey, type GroupKey, type NightlyStore, type Part, type RawPart, type Rec, type DrawRec } from './nightly-store.js';
import { powerTaskOf, scoreTaskOf, type ScoreOut } from './nightly-tasks.js';
import { Worklist } from './nightly-worklist.js';
import {
  LOOKBACK_MS, MAX_HOLD_MS, UNPUBLISHED_AFTER_MS, liveTokenOf, parentsFirst, scoreBaseOf, sealedReasonOf, writesOf,
  type ArchiveSource, type LiveCounts, type LiveRow, type Loaded, type Rho, type ScoreRow, type TradeRow, type WritePlan, type Written,
} from './registry-live.js';
import { eraStepper } from './registry-score.js';
import { LIVE_FROM_MS, LIVE_VENUES, admits, sealOf, tradedSide, type Condition, type Seal } from './registry-spec.js';
import { drawsOf, dropOf, recOf, type PathSource } from './registry-trades.js';

export interface NightlyDeps {
  nowMs: number;
  /** The emitted arm of `signals` from LIVE_FROM, in pages, in served order (created_at, id). */
  rows: AsyncIterable<readonly LiveRow[]>;
  conditions: readonly Condition[];
  archive: ArchiveSource;
  /** The network seams under `archive` (nightly-archive.ts), when there are any: the prefetch, the loads' floor, counts. */
  io: { setFloor(ms: number): void; prefetch(work: ReadonlyArray<{ venue: string; coin: string; fromMs: number; wantEndMs: number; sym: string }>): Promise<void>; counters: IoCounters } | null;
  rho: Rho | null;
  R: Registered;
  /** Read always; written with facts and records (a dry run hands an overlay: nightly-store.ts `overlayStore`). */
  store: NightlyStore;
  /** The score rows and conditions (registry-db.ts `writePlan`); null: a dry run. */
  write: ((p: WritePlan) => Promise<Written>) | null;
  log: (line: string) => void;
  sealOf?: typeof sealOf;
  /** 'all': every powered window is read back into its plan item's trades, as the oracle's plan carries them (the
   *  parity fixtures, and a reader of whole windows); default 'none': only the newest windows are read, to score. */
  trades?: 'none' | 'all';
  /** Where power and score run, owned by the caller (condition-scorer.ts: `processPool(NIGHTLY_WORKERS)`); default:
   *  this process, one task at a time (nightly-pool.ts `inlinePool`). */
  pool?: NightlyPool;
}
export interface NightlyCounts extends LiveCounts { newFacts: number; newRecords: number; readBack: number }
export interface NightlyResult { code: number; line: string; counts: NightlyCounts; plan: WritePlan }

export interface NightlyCall { ix: number; id: number; ms: number; day: number; venue: string; coin: string; ck: string; tf: string; side: TradeSide; confidence: number; regime: string | null; era: string }
interface Win {
  era: string | null; newest: boolean; calls: NightlyCall[];
  status: 'UNDERPOWERED' | 'POWERED' | 'INDETERMINATE'; reason: string; multiple: number | null; pending: number; drops: Record<string, number>;
}
interface Work { cond: Condition; seal: Seal | null; windows: Win[]; error: string | null; fk: string; coins: Set<string> }

const dayOf = (ms: number): number => Math.floor(ms / DAY_MS) * DAY_MS;
/** Pass 2's write batch, in records (a call's or a draw's): ~45 MB of decoded records at most. */
const FLUSH_RECORDS = 400_000;
const byCoinOf = (calls: readonly NightlyCall[]): Array<[string, NightlyCall[]]> => {
  const m = new Map<string, NightlyCall[]>();
  for (const c of calls) { const a = m.get(c.ck); if (a) a.push(c); else m.set(c.ck, [c]); }
  return [...m.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
};
const factsKeyOf = (c: Condition): FactsKey => ({ venue: c.scope.venue, tf: c.scope.tf, side: tradedSide(c), holdMin: Math.round(c.bracket.holdH * 60) });
const fkOf = (k: FactsKey): string => `${k.venue}|${k.tf}|${k.side}|${k.holdMin}`;
const groupOf = (c: Condition): GroupKey => ({ venue: c.scope.venue, tf: c.scope.tf, side: tradedSide(c), bracket: c.bracket.id });
const gkOf = (g: GroupKey): string => `${g.venue}|${g.tf}|${g.side}|${g.bracket}`;
const recFrom = (r: readonly number[]): Rec => ({ kind: r[1], stopPct: r[2], markPct: r[3], fundingPct: r[4], exitOffMin: (r[7] - r[5]) / MIN_MS });

export async function nightlyRun(d: NightlyDeps): Promise<NightlyResult> {
  const seal = d.sealOf ?? sealOf;
  const runId = `live-${new Date(d.nowMs).toISOString().slice(0, 10)}`;
  const plan: WritePlan = { runId, conditions: [], items: [] };
  const counts: NightlyCounts = {
    READ: 0, UNDERPOWERED: 0, SEALED: 0, INDETERMINATE: 0, pending: 0, scoreRows: 0, tradeRows: 0, written: null, noSource: {}, errored: 0, errors: [],
    newFacts: 0, newRecords: 0, readBack: 0,
  };
  const tail = (): string => `new_records=${counts.newRecords} read_back=${counts.readBack} bybit_requests=${d.io?.counters.bybitRequests ?? 0} fetched_bytes=${d.io?.counters.fetchedBytes ?? 0}`;
  const done = (line: string, code: number): NightlyResult => { d.log(line); return { code, line, counts, plan }; };
  const refuse = (why: string): NightlyResult => { plan.items = []; plan.conditions = []; return done(`CONDITION_SCORER_VERDICT=INDETERMINATE — ${why}; ${tail()} run=${runId}`, 3); };

  // 1–2. rows (streamed), eras, calls
  const intern = new Map<string, string>(), I = (s: string): string => { const x = intern.get(s); if (x !== undefined) return x; intern.set(s, s); return s; };
  const step = eraStepper(), calls: NightlyCall[] = [];
  let badSignal: string | null = null, prev: [number, number] = [-Infinity, -Infinity];
  for await (const page of d.rows) {
    for (const r of page) {
      if (!Number.isInteger(r.createdAt) || r.createdAt <= 0 || r.createdAt >= 1e11) return refuse(`signals.created_at ${r.createdAt} on row ${r.id} is not epoch seconds`);
      if (r.createdAt < prev[0] || (r.createdAt === prev[0] && r.id <= prev[1])) return refuse(`row ${r.id} is out of served order (created_at, id): the eras need them in order`);
      prev = [r.createdAt, r.id];
      const era = step(r);
      if (r.createdAt * 1000 < LIVE_FROM_MS) continue;
      if (!isCall({ signal: r.signal, confidence: r.confidence } as Decision)) continue;
      if (r.signal !== 'BUY' && r.signal !== 'SELL') { badSignal ??= `signal ${JSON.stringify(r.signal)} on row ${r.id} is none of BUY, SELL, HOLD`; continue; }
      if (!LIVE_VENUES.includes(r.exchange)) { counts.noSource[r.exchange] = (counts.noSource[r.exchange] ?? 0) + 1; continue; }
      const ms = r.createdAt * 1000, venue = I(r.exchange), coin = I(r.coin);
      calls.push({ ix: calls.length, id: r.id, ms, day: dayOf(ms), venue, coin, ck: I(`${venue}|${coin}`), tf: I(r.timeframe), side: r.signal === 'BUY' ? 'long' : 'short', confidence: r.confidence, regime: r.regime === null ? null : I(r.regime), era: I(era) });
    }
  }
  if (badSignal !== null) return refuse(badSignal);

  // 3. seals, then 5. windows (one call list per scope and admission rule, shared by the conditions that have it)
  const byScope = new Map<string, NightlyCall[]>();
  for (const c of calls) { const k = `${c.venue}|${c.tf}|${c.side}`; const a = byScope.get(k); if (a) a.push(c); else byScope.set(k, [c]); }
  const shared = new Map<string, Array<{ era: string | null; newest: boolean; calls: NightlyCall[] }>>();
  const work: Work[] = d.conditions.map((cond) => {
    const s = seal(cond, { nowMs: d.nowMs, lastRowMs: d.nowMs, lastOutcomeMs: d.nowMs });
    const base = { cond, error: null, fk: fkOf(factsKeyOf(cond)), coins: new Set<string>() };
    if (s !== null) return { ...base, seal: s, windows: [] };
    const scopeKey = `${cond.scope.venue}|${cond.scope.tf}|${cond.scope.servedSide}`, sk = `${scopeKey}|${cond.dials.floor}|${cond.dials.regime}`;
    let wins = shared.get(sk);
    if (wins === undefined) {
      const scope = byScope.get(scopeKey) ?? [], last = scope.length > 0 ? scope[scope.length - 1] : null, newestEra = last === null ? null : last.era;
      const byEra = new Map<string, NightlyCall[]>();
      for (const c of scope) {
        if (!admits(cond, { side: c.side, confidence: c.confidence, regime: c.regime })) continue;
        const a = byEra.get(c.era);
        if (a) a.push(c); else byEra.set(c.era, [c]);
      }
      wins = [...byEra.entries()].filter(([era]) => era !== newestEra).map(([era, cs]) => ({ era: era as string | null, newest: false, calls: cs }));
      wins.push({ era: newestEra, newest: true, calls: newestEra === null ? [] : byEra.get(newestEra) ?? [] });
      shared.set(sk, wins);
    }
    const windows: Win[] = wins.map((w) => ({ ...w, status: 'UNDERPOWERED', reason: '', multiple: null, pending: 0, drops: {} }));
    for (const w of windows) for (const c of w.calls) base.coins.add(c.ck);
    return { ...base, seal: null, windows };
  });
  const open = work.filter((w) => w.seal === null);
  if (open.length > 0 && d.rho === null) return refuse('the registered ρ̂ file is required to gate power (--rho FILE, its sha256 = REGISTERED.rhoSha256)');

  // The oracle's load end per coin: its last call day (any open window) + a day + the longest hold, at most now.
  const wantEnd = Math.floor(d.nowMs / MIN_MS) * MIN_MS, coinTo = new Map<string, number>();
  for (const w of open) for (const win of w.windows) for (const c of win.calls) coinTo.set(c.ck, Math.max(coinTo.get(c.ck) ?? -Infinity, c.day + DAY_MS));
  const endOf = (ck: string): number => Math.min(wantEnd, coinTo.get(ck)! + MAX_HOLD_MS);
  const loadOf = async (ck: string, from: number): Promise<Loaded> => {
    const [venue, coin] = ck.split('|');
    d.io?.setFloor(dayOf(from) - DAY_MS);
    try { return await d.archive.load(venue, coin, from, endOf(ck)); } catch (e) { return { cd: null, availEndMs: -Infinity, why: '', failed: e instanceof Error ? e.message : String(e) }; }
  };
  const ctxOf = (cd: CoinData) => coinCtx(cd, { venue: cd.venue, coin: cd.coin, t0Ms: cd.grid.span.t0Ms, tfs: {} } as CoinSkeleton, true);
  const symOf = (ck: string): string => { const [venue, coin] = ck.split('|'); return venue === 'BYBIT' ? toBybitSymbol(coin) : symbolOf(coin); };

  // Facts keys and the open conditions under each, sorted.
  const keys = new Map<string, { k: FactsKey; ws: Work[] }>();
  for (const w of open) { const e = keys.get(w.fk) ?? { k: factsKeyOf(w.cond), ws: [] }; e.ws.push(w); keys.set(w.fk, e); }
  const keyList = [...keys.entries()].sort(([a], [b]) => (a < b ? -1 : 1));

  // 6. pass 1: the calls with no stored facts, per coin
  const status = new Map<string, 'pending' | 'unpublished'>();
  const todo = new Map<string, Array<{ c: NightlyCall; fk: string; k: FactsKey }>>();
  for (const [fk, { k, ws }] of keyList) {
    const have = await d.store.facts(k), seen = new Set<number>();
    for (const w of ws) for (const win of w.windows) for (const c of win.calls) {
      if (have.has(c.id) || seen.has(c.id)) continue;
      seen.add(c.id);
      const a = todo.get(c.ck);
      if (a) a.push({ c, fk, k }); else todo.set(c.ck, [{ c, fk, k }]);
    }
  }
  const pass1End = new Map<string, number>(), fresh = new Map<string, Array<{ callId: number; facts: Uint8Array }>>();
  const errorCoin = (ck: string, why: string, only?: (w: Work) => boolean): void => { for (const w of open) if (w.coins.has(ck) && (only?.(w) ?? true)) w.error ??= why; };
  const fromOf = (days: Iterable<number>): number => { let m = Infinity; for (const x of days) m = Math.min(m, x); return m - LOOKBACK_MS; };
  const todoCoins = [...todo.keys()].sort();
  if (d.io !== null && todoCoins.length > 0) await d.io.prefetch(todoCoins.map((ck) => ({ venue: ck.split('|')[0], coin: ck.split('|')[1], fromMs: fromOf(todo.get(ck)!.map((x) => x.c.day)), wantEndMs: endOf(ck), sym: symOf(ck) })));
  for (const ck of todoCoins) {
    const items = todo.get(ck)!, got = await loadOf(ck, fromOf(items.map((x) => x.c.day)));
    if (got.failed !== undefined) { errorCoin(ck, `${ck}: archive load failed — ${got.failed}`); continue; }
    const end = got.cd === null ? -Infinity : got.availEndMs;
    pass1End.set(ck, end);
    const ctx = got.cd === null ? null : ctxOf(got.cd);
    const src: PathSource | null = ctx === null ? null : { c: ctx, coinIdx: 0, endMs: end, pool: () => new Int32Array(0) };
    for (const { c, fk, k } of items) {
      const needEnd = c.day + DAY_MS + k.holdMin * MIN_MS;
      if (src === null || needEnd > end) { status.set(`${fk}|${c.id}`, d.nowMs - needEnd > UNPUBLISHED_AFTER_MS ? 'unpublished' : 'pending'); continue; }
      const m = Math.floor((c.ms - src.c.cd.grid.span.t0Ms) / MIN_MS);
      const facts = bracketsOfHold(k.holdMin / 60).map((br) => { const drop = dropOf(src, br, m, k.side); return { drop, stopPct: drop === null ? barriersAt(src.c, br, m)!.stopPct : NaN }; });
      const a = fresh.get(fk) ?? [];
      a.push({ callId: c.id, facts: encodeFacts(facts) });
      fresh.set(fk, a);
    }
  }
  for (const [fk, rows] of fresh) { counts.newFacts += await d.store.putFacts(keys.get(fk)!.k, runId, rows); }
  todo.clear();
  fresh.clear();

  // 7–9 run in the pool; a worker that dies fails the whole night (no score row is written, one INDETERMINATE line).
  const pool = d.pool ?? inlinePool();
  try {
    if (keyList.length > 0) await pool.init({ R: d.R, rho: d.rho });
    return await scoreNight();
  } catch (e) {
    if (e instanceof WorkerFailure) return refuse(`a worker process failed, so nothing is written — ${e.message}`);
    throw e;
  }

  async function scoreNight(): Promise<NightlyResult> {

    // 7. power, per facts key, one window per task — then what each powered window needs that the store lacks. The next
    // key's facts are read and its power tasks queued while this key's needs are worked out.
    const missing = new Worklist();
    const poweredCoins = new Map<Work, Set<string>>();
    const eligibleOf = (have: Map<number, Uint8Array>, fk: string, bi: number, win: Pick<Win, 'calls'>, tally: Pick<Win, 'pending' | 'drops'> | null): Array<[string, NightlyCall[]]> => {
      const out: Array<[string, NightlyCall[]]> = [];
      for (const [ck, cs] of byCoinOf(win.calls)) {
        const ok: NightlyCall[] = [];
        for (const c of cs) {
          const f = have.get(c.id);
          if (f === undefined) {
            const s = status.get(`${fk}|${c.id}`);
            if (tally !== null && s === 'unpublished') tally.drops.unpublished = (tally.drops.unpublished ?? 0) + 1;
            else if (tally !== null && s === 'pending') tally.pending++;
            continue;
          }
          const x = factOf(f, bi);
          if (x.drop !== null) { if (tally !== null) tally.drops[x.drop] = (tally.drops[x.drop] ?? 0) + 1; continue; }
          ok.push(c);
        }
        if (ok.length > 0) out.push([ck, ok]);
      }
      return out;
    };
    const biOf = (c: Condition): number => bracketsOfHold(c.bracket.holdH).findIndex((b) => b.id === c.bracket.id);
    const quiet = <T>(p: Promise<T>): Promise<T> => { p.catch(() => undefined); return p; };
    const powerOfKey = async (fk: string, ws: readonly Work[]): Promise<{ have: Map<number, Uint8Array>; els: Map<Win, Array<[string, NightlyCall[]]>>; done: Promise<unknown> }> => {
      const have = await d.store.facts(keys.get(fk)!.k), els = new Map<Win, Array<[string, NightlyCall[]]>>(), jobs: Array<Promise<void>> = [];
      for (const w of ws) {
        const bi = biOf(w.cond);
        for (const win of w.windows) {
          const el = eligibleOf(have, fk, bi, win, win);
          const entries: Array<[number, number, string]> = [];
          for (const [, cs] of el) for (const c of cs) entries.push([Math.floor(c.ms / DAY_MS), factOf(have.get(c.id)!, bi).stopPct, c.coin]);
          els.set(win, el);
          jobs.push(pool.run(powerTaskOf(w.cond, entries)).then((p) => { Object.assign(win, p); }));
        }
      }
      return { have, els, done: quiet(Promise.all(jobs)) };
    };
    let ahead = keyList.length > 0 ? quiet(powerOfKey(keyList[0][0], keyList[0][1].ws)) : null;
    for (let ki = 0; ki < keyList.length; ki++) {
      const [, { ws }] = keyList[ki];
      const { els, done } = await ahead!;
      ahead = ki + 1 < keyList.length ? quiet(powerOfKey(keyList[ki + 1][0], keyList[ki + 1][1].ws)) : null;
      await done;
      const needs = new Map<string, Map<string, { g: GroupKey; dayMs: number; ck: string; calls: Map<number, NightlyCall>; draws: number; conds: Set<number> }>>();
      for (const w of ws) {
        for (const win of w.windows) {
          const el = els.get(win)!;
          if (win.status !== 'POWERED' || w.error !== null) continue;
          const g = groupOf(w.cond), gk = gkOf(g), ci = work.indexOf(w);
          const pc = poweredCoins.get(w) ?? new Set<string>();
          const ng = needs.get(gk) ?? new Map();
          for (const [ck, cs] of el) {
            pc.add(ck);
            const perDay = new Map<number, NightlyCall[]>();
            for (const c of cs) { const a = perDay.get(c.day); if (a) a.push(c); else perDay.set(c.day, [c]); }
            for (const [day, dcs] of perDay) {
              const e = ng.get(`${ck}|${day}`) ?? { g, dayMs: day, ck, calls: new Map<number, NightlyCall>(), draws: 0, conds: new Set<number>() };
              for (const c of dcs) e.calls.set(c.id, c);
              e.draws = Math.max(e.draws, d.R.m * dcs.length);
              e.conds.add(ci);
              ng.set(`${ck}|${day}`, e);
            }
          }
          poweredCoins.set(w, pc);
          needs.set(gk, ng);
        }
      }
      for (const [gk, ng] of needs) {
        const g = [...ng.values()][0].g;
        const stock = new Map<string, { ids: Set<number>; drawsTo: number; part: number }>();
        for (const s of await d.store.stock(g)) {
          const k = `${g.venue}|${s.coin}|${s.dayMs}`, e = stock.get(k) ?? { ids: new Set<number>(), drawsTo: 0, part: -1 };
          for (const id of s.callIds) e.ids.add(id);
          e.drawsTo = Math.max(e.drawsTo, s.drawsTo);
          e.part = Math.max(e.part, s.part);
          stock.set(k, e);
        }
        for (const [k, e] of ng) {
          const st = stock.get(k) ?? { ids: new Set<number>(), drawsTo: 0, part: -1 };
          const lack = [...e.calls.values()].filter((c) => !st.ids.has(c.id)).sort((a, b) => a.ms - b.ms || a.id - b.id);
          if (lack.length === 0 && e.draws <= st.drawsTo) continue;
          missing.add(e.ck, e.g, gk, e.dayMs, lack.map((c) => c.ix), st.drawsTo, Math.max(st.drawsTo, e.draws), st.part + 1, [...e.conds]);
        }
      }
    }
    status.clear();

    // 8. pass 2: per coin, only the missing records. Written in batches sorted by group, so one group's rows of a night
    // sit together on disk and the score's read of a group touches few pages (a record is final once computed, so a
    // batch's boundary changes nothing stored).
    const out = new Map<string, { g: GroupKey; parts: Part[] }>();
    let buffered = 0;
    const flush = async (): Promise<void> => {
      for (const [, { g, parts }] of [...out.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
        await d.store.putParts(g, parts);
        for (const p of parts) counts.newRecords += p.calls.length + p.draws.length;
      }
      out.clear();
      buffered = 0;
    };
    for (const ck of missing.coins()) {
      const ms = missing.take(ck).filter((x) => x.conds.some((ci) => work[ci].error === null));
      if (ms.length === 0) continue;
      const got = await loadOf(ck, fromOf(ms.map((x) => x.dayMs)));
      const end1 = pass1End.get(ck);
      if (got.failed !== undefined || got.cd === null || (end1 !== undefined && got.availEndMs < end1)) {
        const why = `${ck}: ${got.failed !== undefined ? `archive load failed in pass 2 — ${got.failed}` : `the archive holds less in pass 2 than in pass 1 (${got.why || 'shrank'})`}`;
        for (const w of open) if (w.error === null && poweredCoins.get(w)?.has(ck)) w.error = why;
        continue;
      }
      const cd = got.cd, ctx = ctxOf(cd), t0 = cd.grid.span.t0Ms, endMs = end1 ?? got.availEndMs;
      const src: PathSource = { c: ctx, coinIdx: 0, endMs, pool: () => new Int32Array(0) };
      const byGroup = new Map<string, { g: GroupKey; parts: Part[] }>();
      for (const x of ms) {
        if (!x.conds.some((ci) => work[ci].error === null)) continue;
        const br = bracketById(x.g.bracket)!, side = x.g.side, tf = x.g.tf, coin = cd.coin;
        try {
          // Every work item, its calls' records or only its draws, needs the stratum's whole hold inside this archive
          // (review-1 finding 2): past its end the draws' eligibility changes, and a stored part is never rewritten.
          const need = x.dayMs + DAY_MS + br.holdH * 3_600_000;
          // endMs is −Infinity when pass 1's load held no data (review-2 finding 2): the message names it as such.
          if (need > endMs) throw new Error(`${ck}: the stratum of ${new Date(x.dayMs).toISOString().slice(0, 10)} (${x.gk}) needs the archive to ${new Date(need).toISOString()}; pass 2's ends at ${Number.isFinite(endMs) ? new Date(endMs).toISOString() : String(endMs)}`);
          const callRecs: Rec[] = [];
          for (const ix of x.calls) {
            const c = calls[ix], mm = Math.floor((c.ms - t0) / MIN_MS);
            if (c.day + DAY_MS + br.holdH * 3_600_000 > endMs || dropOf(src, br, mm, side) !== null) throw new Error(`${ck}: a call eligible in pass 1 dropped in pass 2`);
            callRecs.push(recFrom(recOf(src, br, side, tf, 0, mm)));
          }
          const drawRecs: DrawRec[] = [];
          if (x.drawsTo > x.drawsFrom) {
            if (x.drawsTo % d.R.m !== 0) throw new Error(`${ck}: ${x.drawsTo} draws is no multiple of m = ${d.R.m}`);
            const key = stratumKey(x.dayMs, cd.venue, coin, side);
            const pool = Int32Array.from(decisionMinutes(cd, tf, x.dayMs, x.dayMs + DAY_MS));
            const draws = drawsOf(src, br, side, tf, [{ key, nCell: x.drawsTo / d.R.m, pool }], { m: d.R.m, seed: d.R.seed }).get(key)!;
            for (let j = x.drawsFrom; j < x.drawsTo; j++) {
              const r = recOf(src, br, side, tf, 1, draws[j]);
              drawRecs.push({ minuteOfDay: (r[5] - x.dayMs) / MIN_MS, ...recFrom(r) });
            }
          }
          const e = byGroup.get(x.gk) ?? { g: x.g, parts: [] };
          e.parts.push({ coin, dayMs: x.dayMs, part: x.part, runId, callIds: x.calls.map((ix) => calls[ix].id), calls: callRecs, drawsFrom: x.drawsFrom, draws: drawRecs });
          byGroup.set(x.gk, e);
        } catch (err) {
          const why = err instanceof Error ? err.message : String(err);
          for (const ci of x.conds) work[ci].error ??= why;
        }
      }
      for (const [gk, { g, parts }] of byGroup) {
        const e = out.get(gk) ?? { g, parts: [] };
        for (const p of parts) { e.parts.push(p); buffered += p.calls.length + p.draws.length; }
        out.set(gk, e);
      }
      if (buffered >= FLUSH_RECORDS) await flush();
    }
    await flush();

    // 9. score rows: one group's packed records at a time, each newest powered window (every powered window with trades
    // 'all') read back and scored in the pool, one window per task carrying only its window's strata. At most W + 1
    // tasks are in flight; each result is kept by its window, and the rows are assembled in the windows' own order.
    const scores = new Map<Work, ScoreRow>(), tradeRowsBy = new Map<Work, number>(), tradesBy = new Map<Work, TradeRow[]>();
    const outs = new Map<Win, ScoreOut>();
    const at = { runId, nowMs: d.nowMs, R: d.R };
    const inFlight = new Set<Promise<void>>();
    let failed: { e: unknown } | null = null;
    const submit = async (job: Promise<void>): Promise<void> => {
      const p: Promise<void> = job.then(() => { inFlight.delete(p); }, (e: unknown) => { inFlight.delete(p); failed ??= { e }; });
      inFlight.add(p);
      while (failed === null && inFlight.size > pool.size) await Promise.race(inFlight);
      if (failed !== null) throw failed.e;
    };
    for (const [fk, { ws }] of keyList) {
      const live = ws.filter((w) => w.error === null);
      if (live.length === 0) continue;
      const have = await d.store.facts(keys.get(fk)!.k);
      const byGroup = new Map<string, Work[]>();
      for (const w of live) { const gk = gkOf(groupOf(w.cond)); const a = byGroup.get(gk); if (a) a.push(w); else byGroup.set(gk, [w]); }
      for (const [, gws] of [...byGroup.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
        let raw: RawPart[] | null = null;
        for (const w of gws) {
          const bi = biOf(w.cond);
          for (const win of w.windows) {
            if (win.status !== 'POWERED') {
              if (win.newest) scores.set(w, scoreBaseOf(w.cond, win.status === 'INDETERMINATE' ? 'INDETERMINATE' : 'UNDERPOWERED', win.reason, win, null, at));
              continue;
            }
            const el = eligibleOf(have, fk, bi, win, null).flatMap(([, cs]) => cs);
            tradeRowsBy.set(w, (tradeRowsBy.get(w) ?? 0) + (d.R.m + 1) * el.length);
            if (!win.newest && d.trades !== 'all') continue;
            raw ??= await d.store.rawParts(groupOf(w.cond));
            const strata = new Set(el.map((c) => `${c.coin}|${c.day}`));
            const task = scoreTaskOf({
              cond: w.cond, era: win.era as string, runId, withRows: d.trades === 'all', base: win.newest ? scoreBaseOf(w.cond, 'READ', '', win, null, at) : null,
              parts: raw.filter((p) => strata.has(`${p.coin}|${p.dayMs}`)),
            }, el);
            await submit(pool.run(task).then((o) => { outs.set(win, o); }));
          }
        }
      }
    }
    while (inFlight.size > 0 && failed === null) await Promise.race(inFlight);
    if (failed !== null) throw (failed as { e: unknown }).e;
    for (const w of work) for (const win of w.windows) {
      const o = outs.get(win);
      if (o === undefined) continue;
      if (!o.ok) { w.error = o.error; continue; }
      counts.readBack += o.readBack;
      if (d.trades === 'all') { const a = tradesBy.get(w) ?? []; for (const x of o.rows) a.push(x); tradesBy.set(w, a); }
      if (win.newest && o.score !== null) scores.set(w, o.score);
    }

    for (const w of work) {
      if (w.seal !== null) { plan.items.push({ score: scoreBaseOf(w.cond, 'SEALED', sealedReasonOf(w.seal), null, w.seal, at), trades: [] }); continue; }
      if (w.error !== null) { counts.errored++; counts.errors.push(w.error); continue; }
      plan.items.push({ score: scores.get(w)!, trades: tradesBy.get(w) ?? [] });
      counts.tradeRows += tradeRowsBy.get(w) ?? 0;
    }
    for (const it of plan.items) { counts[it.score.status]++; counts.pending += it.score.pending; }
    counts.scoreRows = plan.items.length;
    if (writesOf(plan.items, counts.errored)) {
      plan.conditions = parentsFirst(d.conditions);
      if (d.write !== null) {
        try { const wr = await d.write(plan); counts.written = { ...wr, trades: counts.newRecords }; } catch (e) { return refuse(`the write failed: ${e instanceof Error ? e.message : String(e)}`); }
      }
    }
    const tok = liveTokenOf(counts, d.write === null);
    return done(`${tok.line} ${tail()} run=${runId}`, tok.code);
  }
}
