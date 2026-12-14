// expectancy/registry/nightly-archive.ts — AOE-CONDITION-NIGHTLY-W1 (T12): the incremental scorer's network seams, under
// T6's loader (registry-archive.ts `liveArchiveSource`, unchanged: it still builds every grid the scorer reads).
//
//   BINANCE  bench-fetch.ts `fetchOne`, wrapped: a published day or month is cached by path and never fetched again
//            (fetchOne's own rule); a 404 is remembered for the run, so the prefetch and the loader ask once; requests
//            and bytes are counted. The prefetch asks for a run's days up to PREFETCH_JOBS at a time.
//   BYBIT    the venue's public REST, paged backward exactly as bench-bybit.ts `fetchBybitMonth` pages a month (pinned
//            row for row by the fixtures), over a RANGE: closed 1 m bars and settled funding are cached per UTC day
//            under `<root>/bybit-days/`, a day's file recording how far it is complete, so the current month is fetched
//            only for the range not yet cached (P9) and a complete day never again. A bar counts as complete 2 min after
//            it closes; funding up to max(8 h + 1 min, interval) before the clock (`fundingCachedTo`). Every
//            request — retries included — first takes a token from ONE bucket that paces it at ≤ 20 % of the venue's
//            published per-IP limit.
// The loader is handed `nowMs = 0`, so it caches no Bybit month of its own: this file owns that cache.
import fs from 'node:fs';
import path from 'node:path';
import { localPath, type Kind as BinanceKind } from '../bench/bench-archive.js';
import { BYBIT_ORIGIN } from '../bench/bench-bybit.js';
import { fetchOne } from '../bench/bench-fetch.js';
import { FUNDING_MAX_GAP_MS } from '../bench/bench-sim.js';
import { DAY_MS, MIN_MS } from '../bench/bench-spec.js';
import type { ArchiveIo } from './registry-archive.js';

/**
 * Bybit's published HTTP limit, fetched 2026-12-11 from https://bybit-exchange.github.io/docs/v5/rate-limit:
 * "600 requests within a 5-second window per IP" (403 "access too frequent" past it; wait ≥ 10 minutes). Paced at
 * 20 %: a bucket of BURST tokens refilled at RATE_PER_S holds any 5 s window to BURST + 5 · RATE_PER_S = 120 requests.
 */
export const BYBIT_LIMIT = Object.freeze({ requests: 600, windowS: 5, share: 0.2, ratePerS: 20, burst: 20, url: 'https://bybit-exchange.github.io/docs/v5/rate-limit', fetched: '2026-12-11' });
const PREFETCH_JOBS = 8;
const KLINE_PAGE = 1000, FUND_PAGE = 200;
/** A bar is cached only this long after it closed: the venue may publish the last one late. */
const SETTLE_GRACE_MS = 2 * MIN_MS;
/**
 * The funding cache edge at `at` — a time, never a settlement: `at − max(FUNDING_MAX_GAP_MS, interval)`, where
 * interval is the gap between the two newest settlements known at `at` (a day while fewer than two are known). A
 * settlement may be published late (review-1 finding 1), and the interval known at `at` may be shorter than the one
 * the venue just switched to (review-3 finding 1: 1 h → 8 h), so the edge trails the clock by at least the longest
 * settlement gap the bench accepts (bench-sim.ts, 8 h + 1 min). A day that ends at or before the edge is complete and
 * never fetched again — a past month's last day included, when the month is fetched alone (review-2 finding 1).
 */
function fundingCachedTo(settlements: readonly number[], at: number): number {
  const known = settlements.filter((t) => t <= at).sort((a, b) => a - b);
  const interval = known.length >= 2 ? known[known.length - 1] - known[known.length - 2] : DAY_MS;
  return at - Math.max(FUNDING_MAX_GAP_MS, interval);
}

export interface Clock { now(): number; sleep(ms: number): Promise<void> }
export const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

/** One bucket for every Bybit request: `take` resolves when a token is free, on the injected clock. */
export function tokenBucket(o: { ratePerS: number; burst: number; clock: Clock }): { take(): Promise<void>; taken: () => number } {
  let tokens = o.burst, at = o.clock.now(), taken = 0, chain: Promise<void> = Promise.resolve();
  const one = async (): Promise<void> => {
    for (;;) {
      const now = o.clock.now();
      tokens = Math.min(o.burst, tokens + ((now - at) / 1000) * o.ratePerS);
      at = now;
      if (tokens >= 1) { tokens -= 1; taken++; return; }
      await o.clock.sleep(Math.ceil(((1 - tokens) / o.ratePerS) * 1000));
    }
  };
  // Serialised: two waiters never spend one token.
  return { take: () => (chain = chain.then(one)), taken: () => taken };
}

export interface IoCounters { bybitRequests: number; binanceRequests: number; fetchedBytes: number }
type Json = { retCode: number; retMsg: string; result: { list: unknown[]; nextPageCursor?: string } };
export type GetJson = (url: string) => Promise<{ status: number; text: string }>;
const httpGet: GetJson = async (url) => { const r = await fetch(url, { headers: { accept: 'application/json' } }); return { status: r.status, text: await r.text() }; };

const nextMonth = (ms: number): number => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); };
const ymd = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export interface NightlyIo extends ArchiveIo {
  counters: IoCounters;
  /** The earliest instant the next loads need (the loader asks for whole months; the days before this are skipped). */
  setFloor(ms: number): void;
  /** Fetch a run's archive ahead of its loads, the Binance days PREFETCH_JOBS at a time, the Bybit ones paced. */
  prefetch(work: ReadonlyArray<{ venue: string; coin: string; fromMs: number; wantEndMs: number; sym: string }>): Promise<void>;
}

export function nightlyIo(root: string, o: { clock?: Clock; getJson?: GetJson; fetchOne?: typeof fetchOne; bucket?: ReturnType<typeof tokenBucket> } = {}): NightlyIo {
  const clock = o.clock ?? realClock, get = o.getJson ?? httpGet, inner = o.fetchOne ?? fetchOne;
  const bucket = o.bucket ?? tokenBucket({ ratePerS: BYBIT_LIMIT.ratePerS, burst: BYBIT_LIMIT.burst, clock });
  const counters: IoCounters = { bybitRequests: 0, binanceRequests: 0, fetchedBytes: 0 };
  const gone = new Set<string>();
  let floorMs = -Infinity;

  // ── Binance ──
  const binance: typeof fetchOne = async (r, kind, sym, period, absent, log) => {
    const key = `${kind}|${sym}|${period}`;
    if (gone.has(key)) return 'absent';
    const dest = localPath(r, kind, sym, period), had = fs.existsSync(dest);
    const got = await inner(r, kind, sym, period, absent, log);
    if (got === 'fetched' && !had) {
      counters.binanceRequests += 2;
      for (const f of [dest, `${dest}.CHECKSUM`]) if (fs.existsSync(f)) counters.fetchedBytes += fs.statSync(f).size;
    } else if (got === 'absent') { counters.binanceRequests += 1; gone.add(key); } else if (got === 'failed') counters.binanceRequests += 1;
    return got;
  };

  // ── Bybit ──
  async function getJson(url: string): Promise<Json['result']> {
    for (let attempt = 0; ; attempt++) {
      await bucket.take();
      counters.bybitRequests++;
      let r: { status: number; text: string };
      // A request that never got an answer (a reset, a closed keep-alive socket) is retried like a 5xx: one blip must
      // not cost the night every condition of that coin.
      try { r = await get(url); } catch (e) {
        if (attempt >= 6) throw new Error(`bybit request failed after ${attempt} retries: ${e instanceof Error ? e.message : String(e)}: ${url}`);
        await clock.sleep(1000 * 2 ** attempt);
        continue;
      }
      counters.fetchedBytes += Buffer.byteLength(r.text);
      if (r.status === 429 || r.status === 403 || r.status >= 500) {
        if (attempt >= 6) throw new Error(`bybit ${r.status} after ${attempt} retries: ${url}`);
        await clock.sleep(r.status === 403 ? 600_000 : 1000 * 2 ** attempt);
        continue;
      }
      const j = JSON.parse(r.text) as Json;
      if ((j.retCode === 10006 || j.retCode === 10016) && attempt < 6) { await clock.sleep(1000 * 2 ** attempt); continue; }
      if (j.retCode !== 0) throw new Error(`bybit retCode ${j.retCode} ${j.retMsg}: ${url}`);
      return j.result;
    }
  }
  /** bench-bybit.ts `fetchBybitMonth`'s paging over [lo, hi] (inclusive): pages backward from hi. */
  async function pagedRange(kind: 'kline' | 'funding', sym: string, lo: number, hi: number): Promise<string[][]> {
    const rows = new Map<number, string[]>();
    let end = hi;
    for (;;) {
      const q = kind === 'kline'
        ? `/v5/market/kline?category=linear&symbol=${sym}&interval=1&start=${lo}&end=${end}&limit=${KLINE_PAGE}`
        : `/v5/market/funding/history?category=linear&symbol=${sym}&startTime=${lo}&endTime=${end}&limit=${FUND_PAGE}`;
      const res = await getJson(`${BYBIT_ORIGIN}${q}`);
      const page = (res.list ?? []).map((x): string[] => kind === 'kline'
        ? (x as string[]).slice(0, 6)
        : [(x as { fundingRateTimestamp: string }).fundingRateTimestamp, (x as { fundingRate: string }).fundingRate]);
      if (page.length === 0) break;
      let oldest = Infinity;
      for (const p of page) { const t = Number(p[0]); if (t >= lo && t <= hi) rows.set(t, p); if (t < oldest) oldest = t; }
      if (oldest <= lo || page.length < (kind === 'kline' ? KLINE_PAGE : FUND_PAGE)) break;
      end = oldest - 1;
    }
    return [...rows.keys()].sort((a, b) => a - b).map((t) => rows.get(t)!);
  }
  interface DayFile { upTo: number; rows: string[][] }
  const dayPath = (kind: string, sym: string, day: number): string => path.join(root, 'bybit-days', kind, sym, `${ymd(day)}.json`);
  const readDay = (f: string, day: number): DayFile => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) as DayFile : { upTo: day, rows: [] });
  /** The rows of [fromMs, toMs) — cached days read, the rest fetched in contiguous ranges, then cached up to the closed edge. */
  async function bybitRange(kind: 'kline' | 'funding', sym: string, fromMs: number, toMs: number): Promise<string[][]> {
    const d0 = Math.floor(fromMs / DAY_MS) * DAY_MS, days: Array<{ day: number; f: string; file: DayFile }> = [];
    for (let day = d0; day < toMs; day += DAY_MS) { const f = dayPath(kind, sym, day); days.push({ day, f, file: readDay(f, day) }); }
    const fresh = new Map<number, string[]>();
    let i = 0;
    while (i < days.length) {
      if (days[i].file.upTo >= Math.min(days[i].day + DAY_MS, toMs)) { i++; continue; }
      let j = i;
      while (j + 1 < days.length && days[j + 1].file.upTo === days[j + 1].day) j++;
      const lo = days[i].file.upTo, hi = Math.min(days[j].day + DAY_MS, toMs) - 1, at = clock.now();
      for (const r of await pagedRange(kind, sym, lo, hi)) fresh.set(Number(r[0]), r);
      const closed = kind === 'kline'
        ? Math.floor((at - SETTLE_GRACE_MS) / MIN_MS) * MIN_MS
        : fundingCachedTo([...days.flatMap((x) => x.file.rows.map((r) => Number(r[0]))), ...fresh.keys()], at);
      for (let k = i; k <= j; k++) {
        const { day, f, file } = days[k];
        const upTo = Math.min(day + DAY_MS, closed, hi + 1);
        if (upTo <= file.upTo) continue;
        const rows = new Map(file.rows.map((r) => [Number(r[0]), r] as const));
        for (const [t, r] of fresh) if (t >= day && t < upTo) rows.set(t, r);
        const next: DayFile = { upTo, rows: [...rows.keys()].sort((a, b) => a - b).map((t) => rows.get(t)!) };
        fs.mkdirSync(path.dirname(f), { recursive: true });
        const tmp = `${f}.tmp-${process.pid}`;
        fs.writeFileSync(tmp, JSON.stringify(next));
        fs.renameSync(tmp, f);
        days[k].file = next;
      }
      i = j + 1;
    }
    const out = new Map<number, string[]>();
    for (const { file } of days) for (const r of file.rows) out.set(Number(r[0]), r);
    for (const [t, r] of fresh) out.set(t, r);
    return [...out.keys()].filter((t) => t >= fromMs && t < toMs).sort((a, b) => a - b).map((t) => out.get(t)!);
  }
  const fetchBybitMonth: ArchiveIo['fetchBybitMonth'] = async (kind, sym, mm) => {
    if (kind !== 'kline' && kind !== 'funding') throw new Error(`nightly io: no Bybit ${kind}`);
    const from = Math.max(mm, Math.floor(floorMs / DAY_MS) * DAY_MS), to = Math.min(nextMonth(mm), Math.floor(clock.now() / MIN_MS) * MIN_MS);
    return from >= to ? [] : bybitRange(kind, sym, from, to);
  };

  async function pool(tasks: ReadonlyArray<() => Promise<unknown>>, jobs: number): Promise<void> {
    let next = 0;
    const one = async (): Promise<void> => { while (next < tasks.length) { const t = tasks[next++]; try { await t(); } catch { /* the loader asks again and fails by name */ } } };
    await Promise.all(Array.from({ length: Math.min(jobs, tasks.length) }, one));
  }

  return {
    counters,
    setFloor: (ms) => { floorMs = ms; },
    fetchOne: binance,
    fetchBybitMonth,
    async prefetch(work) {
      const absent = new Set<string>();
      const log = fs.createWriteStream(path.join(root, 'live-absent.log'), { flags: 'a' });
      const bn: Array<() => Promise<unknown>> = [], by: Array<() => Promise<unknown>> = [];
      for (const w of work) {
        const t0 = Math.floor(w.fromMs / DAY_MS) * DAY_MS;
        if (w.venue === 'BINANCE') {
          for (let d = t0; d < w.wantEndMs; d += DAY_MS) bn.push(() => binance(root, 'klines-1m-daily' as BinanceKind, w.sym, ymd(d), absent, log));
          for (let m = Date.UTC(new Date(t0 - DAY_MS).getUTCFullYear(), new Date(t0 - DAY_MS).getUTCMonth(), 1); m < w.wantEndMs; m = nextMonth(m)) {
            bn.push(() => binance(root, 'funding' as BinanceKind, w.sym, ymd(m).slice(0, 7), absent, log));
          }
        } else if (w.venue === 'BYBIT') {
          const to = Math.min(w.wantEndMs, Math.floor(clock.now() / MIN_MS) * MIN_MS);
          by.push(() => bybitRange('kline', w.sym, t0 - DAY_MS, to));
          by.push(() => bybitRange('funding', w.sym, t0 - DAY_MS, to));
        }
      }
      try { await Promise.all([pool(bn, PREFETCH_JOBS), pool(by, PREFETCH_JOBS)]); } finally { await new Promise<void>((r) => log.end(() => r())); }
    },
  };
}
