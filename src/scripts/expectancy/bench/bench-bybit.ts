// expectancy/bench/bench-bybit.ts — AOE-EXPECTANCY-BENCH-W1: the BYBIT check venue's source, its public REST API
// (R0: the venue's REST is not a first-use host; 1m klines, settled funding and open interest each reach the corpus
// window there, measured at 2020-06-01, 2020-06-01 and 2021-06-01).
//
// The pinned BybitAdapter pages only forward from `start` without an `end`, which returns the newest bars (the
// recent-only paging trap), so this module pages the same endpoints backward by `end`, caches each UTC month as JSON
// rows outside the repository, and builds the same CoinData the Binance archive gives (regime-diag/archive.ts grid
// helpers, imported). Open interest is read at 1 h: the served scorer reads it only as `openInterest > 0`.
import fs from 'node:fs';
import path from 'node:path';
import { toBybitSymbol } from '../../../lib/adapters/bybit.js';
import { emptyGrid, finishGrid, putRow } from '../../regime-diag/archive.js';
import { cacheRoot, type CoinData } from './bench-archive.js';
import { MIN_MS } from './bench-spec.js';

export const BYBIT = 'BYBIT' as const;
export const BYBIT_ORIGIN = 'https://api.bybit.com';
const KLINE_PAGE = 1000, FUND_PAGE = 200, OI_PAGE = 200;

type Kind = 'kline' | 'funding' | 'oi';
const monthStart = (ms: number): number => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };
const nextMonth = (ms: number): number => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); };
const ym = (ms: number): string => new Date(ms).toISOString().slice(0, 7);
export const bybitPath = (root: string, kind: Kind, sym: string, monthMs: number): string => path.join(root, 'bybit', kind, sym, `${ym(monthMs)}.json`);

async function getJson(url: string): Promise<{ list: unknown[]; nextPageCursor?: string }> {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, { headers: { accept: 'application/json' } });
    if (r.status === 429 || r.status >= 500) {
      if (attempt >= 6) throw new Error(`bybit ${r.status} after ${attempt} retries: ${url}`);
      await new Promise((res) => setTimeout(res, 1000 * 2 ** attempt));
      continue;
    }
    const j = await r.json() as { retCode: number; retMsg: string; result: { list: unknown[]; nextPageCursor?: string } };
    // 10006: rate limit; 10016: the venue's transient service error (measured on a kline page in the panel fetch).
    if ((j.retCode === 10006 || j.retCode === 10016) && attempt < 6) { await new Promise((res) => setTimeout(res, 1000 * 2 ** attempt)); continue; }
    if (j.retCode !== 0) throw new Error(`bybit retCode ${j.retCode} ${j.retMsg}: ${url}`);
    return j.result;
  }
}

/** One UTC month of one series, paged backward from the month's end; rows ascending by time, deduplicated. */
export async function fetchBybitMonth(kind: Kind, sym: string, monthMs: number): Promise<string[][]> {
  const lo = monthMs, hi = nextMonth(monthMs) - 1, rows = new Map<number, string[]>();
  let end = hi;
  for (;;) {
    const q = kind === 'kline'
      ? `/v5/market/kline?category=linear&symbol=${sym}&interval=1&start=${lo}&end=${end}&limit=${KLINE_PAGE}`
      : kind === 'funding'
        ? `/v5/market/funding/history?category=linear&symbol=${sym}&startTime=${lo}&endTime=${end}&limit=${FUND_PAGE}`
        : `/v5/market/open-interest?category=linear&symbol=${sym}&intervalTime=1h&startTime=${lo}&endTime=${end}&limit=${OI_PAGE}`;
    const res = await getJson(`${BYBIT_ORIGIN}${q}`);
    const page = (res.list ?? []).map((x): string[] => kind === 'kline'
      ? (x as string[]).slice(0, 6)
      : kind === 'funding'
        ? [(x as { fundingRateTimestamp: string }).fundingRateTimestamp, (x as { fundingRate: string }).fundingRate]
        : [(x as { timestamp: string }).timestamp, (x as { openInterest: string }).openInterest]);
    if (page.length === 0) break;
    let oldest = Infinity;
    for (const p of page) { const t = Number(p[0]); if (t >= lo && t <= hi) rows.set(t, p); if (t < oldest) oldest = t; }
    if (oldest <= lo || page.length < (kind === 'kline' ? KLINE_PAGE : FUND_PAGE)) break;
    end = oldest - 1;
  }
  return [...rows.keys()].sort((a, b) => a - b).map((t) => rows.get(t)!);
}

/** Fetches and caches every month of [fromMs, toMs) for one coin (a cached month is kept); returns rows per kind. */
export async function fetchBybitCoin(coin: string, fromMs: number, toMs: number, root: string = cacheRoot()): Promise<Record<Kind, number>> {
  const sym = toBybitSymbol(coin);
  const got: Record<Kind, number> = { kline: 0, funding: 0, oi: 0 };
  for (let mm = monthStart(fromMs); mm < toMs; mm = nextMonth(mm)) {
    for (const kind of ['kline', 'funding', 'oi'] as const) {
      const f = bybitPath(root, kind, sym, mm);
      if (fs.existsSync(f)) continue;
      const rows = await fetchBybitMonth(kind, sym, mm);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      const tmp = `${f}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, JSON.stringify(rows));
      fs.renameSync(tmp, f);
      got[kind] += rows.length;
    }
  }
  return got;
}

/** One coin's cached BYBIT series as CoinData up to (not including) `endMs`; null when no kline month is cached. */
export function loadBybitCoin(coin: string, endMs: number, root: string = cacheRoot()): CoinData | null {
  const sym = toBybitSymbol(coin);
  const dir = (kind: Kind): string => path.join(root, 'bybit', kind, sym);
  const months = (kind: Kind): string[] => (fs.existsSync(dir(kind)) ? fs.readdirSync(dir(kind)).filter((f) => /^\d{4}-\d{2}\.json$/.test(f)).sort() : [])
    .filter((f) => Date.parse(`${f.slice(0, 7)}-01T00:00:00Z`) < endMs);
  const read = (kind: Kind, f: string): string[][] => JSON.parse(fs.readFileSync(path.join(dir(kind), f), 'utf8')) as string[][];
  const km = months('kline').filter((f) => read('kline', f).length > 0);
  if (km.length === 0) return null;
  const t0Ms = Date.parse(`${km[0].slice(0, 7)}-01T00:00:00Z`);
  const grid = emptyGrid({ t0Ms, n: Math.floor((endMs - t0Ms) / MIN_MS) });
  for (const f of km) { grid.counts.months++; for (const r of read('kline', f)) putRow(grid, r); }
  finishGrid(grid);
  const series = (kind: Kind): { ms: Float64Array; v: Float64Array; rejected: number } => {
    const m = new Map<number, number>();
    let rejected = 0;
    for (const f of months(kind)) for (const [t, v] of read(kind, f)) {
      const tt = Number(t), vv = Number(v);
      if (!Number.isFinite(tt) || !Number.isFinite(vv) || tt >= endMs) { rejected++; continue; }
      m.set(tt, vv);
    }
    const keys = [...m.keys()].sort((a, b) => a - b);
    return { ms: Float64Array.from(keys), v: Float64Array.from(keys.map((k) => m.get(k)!)), rejected };
  };
  const fu = series('funding'), oi = series('oi');
  return {
    venue: BYBIT, coin, sym, endMs, grid,
    funding: { ms: fu.ms, rate: fu.v, rejected: fu.rejected },
    oi: { ms: oi.ms, oi: oi.v, rejected: oi.rejected },
    files: { klines: km.length, funding: months('funding').length, metrics: months('oi').length },
  };
}
