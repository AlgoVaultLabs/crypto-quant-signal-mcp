// expectancy/registry/registry-archive.ts — AOE-CONDITION-REGISTRY-W1: the live read's paths (design item 5).
//
// The bench's own sources, imported, never copied:
//   BINANCE  data.binance.vision through bench-fetch.ts `fetchOne` (CHECKSUM-verified, cached by path): 1 m klines from
//            the DAILY archives, settled funding from the MONTHLY ones (the venue publishes no daily funding archive).
//            Every day (and month) of the window is asked for. One the venue has not published (404) BEFORE a later
//            published one is missing minutes, and the calls it touches are dropped by name downstream (no_sigma,
//            no_entry_price, path_gap, funding_gap); coverage ends only at the trailing unpublished run, so a call whose
//            day plus hold reaches past it stays PENDING (registry-live.ts bounds how long).
//   BYBIT    bench-bybit.ts `fetchBybitMonth` (the venue's public REST, paged backward): a complete UTC month is cached
//            under bench-bybit.ts `bybitPath`; the current month is fetched each run and never cached. Coverage ends at
//            the last 1 m bar, or one funding interval (bench-sim.ts FUNDING_MAX_GAP_MS) after the last settlement.
// A file that could not be READ — fetchOne's 'failed' (a network error, a checksum mismatch, any status but 404) or a
// Bybit throw — is never an absence: the load returns `failed`, and the live run scores none of that coin's conditions.
// Grids are regime-diag/archive.ts's (`emptyGrid`, `putCsv`, `putRow`, `finishGrid`, `unzipSingle`), as the bench reads.
// Everything is cached under the caller's directory (the container's writable cache), never the repository.
import fs from 'node:fs';
import path from 'node:path';
import { toBybitSymbol } from '../../../lib/adapters/bybit.js';
import { emptyGrid, finishGrid, putCsv, putRow, unzipSingle } from '../../regime-diag/archive.js';
import { localPath, parseFunding, symbolOf, ymdOf, type CoinData } from '../bench/bench-archive.js';
import { bybitPath, fetchBybitMonth } from '../bench/bench-bybit.js';
import { fetchOne } from '../bench/bench-fetch.js';
import { FUNDING_MAX_GAP_MS } from '../bench/bench-sim.js';
import { DAY_MS, MIN_MS } from '../bench/bench-spec.js';
import type { ArchiveSource, Loaded } from './registry-live.js';

/** The network seams (tests inject them): bench-fetch.ts `fetchOne` and bench-bybit.ts `fetchBybitMonth`. */
export interface ArchiveIo { fetchOne: typeof fetchOne; fetchBybitMonth: typeof fetchBybitMonth }

const monthStart = (ms: number): number => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };
const nextMonth = (ms: number): number => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); };
const none = { ms: new Float64Array(0), rejected: 0 };

/** The live read's archive source over `root`; `nowMs` decides which Bybit months are complete. Await `close()` when done:
 *  it resolves once the absent-file log is flushed and closed. */
export function liveArchiveSource(root: string, nowMs: number, io: ArchiveIo = { fetchOne, fetchBybitMonth }): ArchiveSource & { close(): Promise<void> } {
  fs.mkdirSync(root, { recursive: true });
  const absentLog = fs.createWriteStream(path.join(root, 'live-absent.log'), { flags: 'a' });
  const absent = new Set<string>();

  const failed = (why: string): Loaded => ({ cd: null, availEndMs: -Infinity, why: '', failed: why });

  async function binance(coin: string, fromMs: number, wantEndMs: number): Promise<Loaded> {
    const sym = symbolOf(coin), t0 = Math.floor(fromMs / DAY_MS) * DAY_MS;
    const days: string[] = [];
    let klinesEnd = t0;
    for (let d = t0; d < wantEndMs; d += DAY_MS) {
      const got = await io.fetchOne(root, 'klines-1m-daily', sym, ymdOf(d), absent, absentLog);
      if (got === 'failed') return failed(`${sym}: klines-1m-daily ${ymdOf(d)} could not be read (bench-fetch.ts fetchOne: failed)`);
      if (got === 'absent') continue;
      days.push(ymdOf(d));
      klinesEnd = d + DAY_MS;
    }
    const months: string[] = [];
    let fundingEnd = monthStart(t0 - DAY_MS);
    for (let mm = fundingEnd; mm < Math.min(klinesEnd, wantEndMs); mm = nextMonth(mm)) {
      const got = await io.fetchOne(root, 'funding', sym, ymdOf(mm).slice(0, 7), absent, absentLog);
      if (got === 'failed') return failed(`${sym}: funding ${ymdOf(mm).slice(0, 7)} could not be read (bench-fetch.ts fetchOne: failed)`);
      if (got === 'absent') continue;
      months.push(ymdOf(mm).slice(0, 7));
      fundingEnd = nextMonth(mm);
    }
    const end = Math.min(klinesEnd, fundingEnd, wantEndMs);
    if (days.length === 0 || months.length === 0 || end <= t0) return { cd: null, availEndMs: -Infinity, why: `${sym}: no daily 1 m archive and funding month from ${ymdOf(t0)}` };
    const grid = emptyGrid({ t0Ms: t0, n: Math.floor((end - t0) / MIN_MS) });
    for (const p of days) { if (Date.parse(`${p}T00:00:00Z`) >= end) break; grid.counts.months++; putCsv(grid, unzipSingle(fs.readFileSync(localPath(root, 'klines-1m-daily', sym, p))).toString('latin1')); }
    finishGrid(grid);
    const funding = parseFunding(months.map((p) => unzipSingle(fs.readFileSync(localPath(root, 'funding', sym, p))).toString('latin1')));
    const cd: CoinData = { venue: 'BINANCE', coin, sym, endMs: end, grid, funding, oi: { ...none, oi: new Float64Array(0) }, files: { klines: days.length, funding: months.length, metrics: 0 } };
    return { cd, availEndMs: end, why: '' };
  }

  async function bybitMonth(kind: 'kline' | 'funding', sym: string, mm: number): Promise<string[][]> {
    const f = bybitPath(root, kind, sym, mm);
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8')) as string[][];
    const rows = await io.fetchBybitMonth(kind, sym, mm);
    // A month is cached only once it is over (an hour of grace for the venue's last bars); the current one never is.
    if (nextMonth(mm) + 3_600_000 <= nowMs) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      const tmp = `${f}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(rows));
      fs.renameSync(tmp, f);
    }
    return rows;
  }

  async function bybit(coin: string, fromMs: number, wantEndMs: number): Promise<Loaded> {
    const sym = toBybitSymbol(coin), t0 = Math.floor(fromMs / DAY_MS) * DAY_MS;
    const grid = emptyGrid({ t0Ms: t0, n: Math.floor((wantEndMs - t0) / MIN_MS) });
    const fu = new Map<number, number>();
    for (let mm = monthStart(t0 - DAY_MS); mm < wantEndMs; mm = nextMonth(mm)) {
      if (mm >= monthStart(t0)) { grid.counts.months++; for (const r of await bybitMonth('kline', sym, mm)) putRow(grid, r); }
      for (const [t, v] of await bybitMonth('funding', sym, mm)) { const tt = Number(t), vv = Number(v); if (Number.isFinite(tt) && Number.isFinite(vv) && tt < wantEndMs) fu.set(tt, vv); }
    }
    finishGrid(grid);
    const keys = [...fu.keys()].sort((a, b) => a - b);
    const klinesEnd = grid.last < 0 ? t0 : t0 + (grid.last + 1) * MIN_MS;
    const fundingEnd = keys.length === 0 ? t0 : keys[keys.length - 1] + FUNDING_MAX_GAP_MS;
    const end = Math.floor(Math.min(klinesEnd, fundingEnd, wantEndMs) / MIN_MS) * MIN_MS;
    if (end <= t0) return { cd: null, availEndMs: -Infinity, why: `${sym}: no 1 m bar or settled funding from ${ymdOf(t0)}` };
    const cd: CoinData = {
      venue: 'BYBIT', coin, sym, endMs: end, grid,
      funding: { ms: Float64Array.from(keys), rate: Float64Array.from(keys.map((k) => fu.get(k)!)), rejected: 0 },
      oi: { ...none, oi: new Float64Array(0) }, files: { klines: grid.counts.months, funding: 0, metrics: 0 },
    };
    return { cd, availEndMs: end, why: '' };
  }

  return {
    async load(venue, coin, fromMs, wantEndMs) {
      try {
        if (venue === 'BINANCE') return await binance(coin, fromMs, wantEndMs);
        if (venue === 'BYBIT') return await bybit(coin, fromMs, wantEndMs);
      } catch (e) {
        return failed(`${venue} ${coin}: ${e instanceof Error ? e.message : String(e)}`);
      }
      return { cd: null, availEndMs: -Infinity, why: `no archive source for ${venue}` };
    },
    close: () => new Promise<void>((resolve, reject) => { absentLog.once('error', reject); absentLog.end(() => resolve()); }),
  };
}
