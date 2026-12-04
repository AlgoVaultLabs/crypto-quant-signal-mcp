// expectancy/bench/bench-archive.ts — AOE-EXPECTANCY-BENCH-W1: where the bench's Binance archives live, and how a
// coin's three series (1 m klines, settled funding, 5-min open interest) are read from them. ρ̂'s source, the spot 1 m
// archive of 2019 (bench-spec `RHO_WINDOW`), is read by `loadSpotCoin`: klines only, symbol COIN+USDT.
//
// The 1 m reader is regime-diag/archive.ts (pinned, import only): `emptyGrid` / `putCsv` / `finishGrid` / `unzipSingle`.
// The archive symbol is the served one, src/lib/adapters/binance.ts `toBinanceSymbol` (pinned, import only), so a
// 1000-prefixed or TradFi-aliased coin reads the bars the served path reads. The cache sits OUTSIDE the repository
// (`EXPECTANCY_BENCH_CACHE`, default ~/.cache/algovault/expectancy-bench): no archive and no figure enters the tree.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emptyGrid, finishGrid, putCsv, unzipSingle, type Grid } from '../../regime-diag/archive.js';
import { toBinanceSymbol } from '../../../lib/adapters/binance.js';
import { DAY_MS, MIN_MS, VENUE } from './bench-spec.js';

export const ORIGIN = 'https://data.binance.vision';
export type Kind = 'klines-1m' | 'klines-1m-daily' | 'funding' | 'metrics' | 'spot-klines-1m';

export const symbolOf = (coin: string): string => toBinanceSymbol(coin);
/** The spot pair a coin had: COIN+USDT as the venue listed it (no futures 1000-prefix or alias). */
export const spotSymbolOf = (coin: string): string => `${coin}USDT`;
export const cacheRoot = (env: NodeJS.ProcessEnv = process.env): string =>
  env.EXPECTANCY_BENCH_CACHE && env.EXPECTANCY_BENCH_CACHE !== '' ? env.EXPECTANCY_BENCH_CACHE : path.join(os.homedir(), '.cache', 'algovault', 'expectancy-bench');

/** The archive file name of a symbol's period (`YYYY-MM` monthly, `YYYY-MM-DD` daily). */
export function fileName(kind: Kind, sym: string, period: string): string {
  if (kind === 'klines-1m' || kind === 'klines-1m-daily' || kind === 'spot-klines-1m') return `${sym}-1m-${period}.zip`;
  if (kind === 'funding') return `${sym}-fundingRate-${period}.zip`;
  return `${sym}-metrics-${period}.zip`;
}

/** The venue URL of a symbol's period archive. Its CHECKSUM is this URL + `.CHECKSUM`. */
export function urlOf(kind: Kind, sym: string, period: string, origin: string = ORIGIN): string {
  const f = fileName(kind, sym, period);
  if (kind === 'klines-1m') return `${origin}/data/futures/um/monthly/klines/${sym}/1m/${f}`;
  if (kind === 'klines-1m-daily') return `${origin}/data/futures/um/daily/klines/${sym}/1m/${f}`;
  if (kind === 'spot-klines-1m') return `${origin}/data/spot/monthly/klines/${sym}/1m/${f}`;
  if (kind === 'funding') return `${origin}/data/futures/um/monthly/fundingRate/${sym}/${f}`;
  return `${origin}/data/futures/um/daily/metrics/${sym}/${f}`;
}

export const localPath = (root: string, kind: Kind, sym: string, period: string): string => path.join(root, kind, sym, fileName(kind, sym, period));

export const ymdOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
/** UTC midnight of a `YYYY-MM` or `YYYY-MM-DD` period's first day. */
export const periodStartMs = (p: string): number => Date.parse(`${p.length === 7 ? `${p}-01` : p}T00:00:00Z`);
/** The periods (`YYYY-MM` or `YYYY-MM-DD`) of the archives a symbol has in the cache for `kind`, ascending. */
export function cachedPeriods(root: string, kind: Kind, sym: string): string[] {
  const dir = path.join(root, kind, sym);
  if (!fs.existsSync(dir)) return [];
  const pre = fileName(kind, sym, '').replace(/\.zip$/, '');
  return fs.readdirSync(dir).filter((f) => f.startsWith(pre) && f.endsWith('.zip')).map((f) => f.slice(pre.length, -4)).sort();
}

const SIGNED = /^-?\d+(\.\d+)?(e-?\d+)?$/i;

/** A settled-funding series: calc instants (ms, ascending, unique) and the rate settled at each. */
export interface FundingSeries { ms: Float64Array; rate: Float64Array; rejected: number }
/** `calc_time,funding_interval_hours,last_funding_rate` rows into one series. A duplicate instant keeps the last row. */
export function parseFunding(texts: readonly string[]): FundingSeries {
  const m = new Map<number, number>();
  let rejected = 0;
  for (const text of texts) {
    for (const ln of text.split('\n')) {
      const f = ln.trimEnd().split(',');
      if (f.length < 3 || f[0] === 'calc_time' || f[0] === '') continue;
      if (!/^\d+$/.test(f[0]) || !SIGNED.test(f[2])) { rejected++; continue; }
      let ts = Number(f[0]);
      if (ts > 1e14) ts = Math.floor(ts / 1000);
      m.set(ts, Number(f[2]));
    }
  }
  const keys = [...m.keys()].sort((a, b) => a - b);
  return { ms: Float64Array.from(keys), rate: Float64Array.from(keys.map((k) => m.get(k)!)), rejected };
}

/** A 5-min open-interest series from the daily `metrics` files: instants (ms) and `sum_open_interest` (contracts). */
export interface OiSeries { ms: Float64Array; oi: Float64Array; rejected: number }
/**
 * A `metrics` row stamped c is read as available from c + 5 min. Measured in R0 against the venue's REST history
 * (`/futures/data/openInterestHist`, 24 sampled instants of 2026-11): the file stamps a snapshot 5 min before REST does
 * on the days before 2026-11-15 (BTCUSDT 2026-11-11: the file's 03:00 row = REST's 03:05 row) and on the same instant
 * after it. Read at its own stamp, the older convention looks 5 min ahead; read 5 min late, the newer one reads the
 * previous snapshot. The bench takes the side that never reads a snapshot taken after t. The served scorer reads only
 * openInterest > 0, so neither side moves a verdict.
 */
export const METRICS_STAMP_LAG_MS = 300_000;
export function parseMetrics(texts: readonly string[]): OiSeries {
  const m = new Map<number, number>();
  let rejected = 0;
  for (const text of texts) {
    for (const ln of text.split('\n')) {
      const f = ln.trimEnd().split(',');
      if (f.length < 3 || f[0] === 'create_time' || f[0] === '') continue;
      const ts = Date.parse(`${f[0].replace(' ', 'T')}Z`);
      if (!Number.isFinite(ts) || !SIGNED.test(f[2])) { rejected++; continue; }
      m.set(ts + METRICS_STAMP_LAG_MS, Number(f[2]));
    }
  }
  const keys = [...m.keys()].sort((a, b) => a - b);
  return { ms: Float64Array.from(keys), oi: Float64Array.from(keys.map((k) => m.get(k)!)), rejected };
}

/** Index of the last element of ascending `xs` that is ≤ x, or −1. */
export function lastAtOrBefore(xs: Float64Array, x: number): number {
  let lo = 0, hi = xs.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= x) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** One coin's archive series, up to (not including) `endMs`. The grid's origin is its first archive's UTC midnight. */
export interface CoinData {
  /** The venue whose series these are: BINANCE from the archive, a check venue from its REST loader. */
  venue: string;
  coin: string; sym: string; endMs: number;
  grid: Grid;
  funding: FundingSeries;
  oi: OiSeries;
  files: { klines: number; funding: number; metrics: number };
}

const readZipText = (file: string): string => unzipSingle(fs.readFileSync(file)).toString('latin1');


/** The 1 m grid of `files` from `t0Ms` to `endMs`, parsed once and kept beside the archives (`grid/<sym>-<key>.bin`). */
function cachedGrid(root: string, sym: string, key: string, files: readonly string[], t0Ms: number, endMs: number): Grid {
  const bin = path.join(root, 'grid', `${sym}-${key}.bin`);
  const n = Math.floor((endMs - t0Ms) / MIN_MS);
  let grid: Grid;
  if (fs.existsSync(bin)) {
    const buf = fs.readFileSync(bin);
    grid = emptyGrid({ t0Ms, n });
    const f64 = (k: number): Float64Array => new Float64Array(buf.buffer.slice(buf.byteOffset + k * n * 8, buf.byteOffset + (k + 1) * n * 8));
    grid.O = f64(0); grid.H = f64(1); grid.L = f64(2); grid.C = f64(3); grid.V = f64(4);
    grid.has = new Uint8Array(buf.buffer.slice(buf.byteOffset + 5 * n * 8, buf.byteOffset + 5 * n * 8 + n));
    grid.counts = JSON.parse(buf.subarray(5 * n * 8 + n).toString('utf8'));
    finishGrid(grid);
  } else {
    grid = emptyGrid({ t0Ms, n });
    for (const f of files) { grid.counts.months++; putCsv(grid, readZipText(f)); }
    finishGrid(grid);
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    const tmp = `${bin}.tmp-${process.pid}`;
    const fd = fs.openSync(tmp, 'w');
    for (const a of [grid.O, grid.H, grid.L, grid.C, grid.V]) fs.writeSync(fd, Buffer.from(a.buffer, a.byteOffset, a.byteLength));
    fs.writeSync(fd, Buffer.from(grid.has.buffer, grid.has.byteOffset, grid.has.byteLength));
    fs.writeSync(fd, Buffer.from(JSON.stringify(grid.counts), 'utf8'));
    fs.closeSync(fd);
    fs.renameSync(tmp, bin);
  }
  return grid;
}

/**
 * Reads a coin's cached archives into a CoinData ending at `endMs`. 1 m bars come from the monthly archives, and from
 * the daily ones for days no monthly archive of the cache covers (2019-12-31, the venue's first). Null when the cache
 * holds no 1 m archive for the coin before `endMs`. The parsed grid is kept beside the archives (`grid/`), keyed by
 * the sha256 of the archive list and `endMs`, so a rerun reads the same bytes without re-parsing them.
 */
export function loadCoin(coin: string, endMs: number, root: string = cacheRoot()): CoinData | null {
  const sym = symbolOf(coin);
  const monthly = cachedPeriods(root, 'klines-1m', sym).filter((p) => periodStartMs(p) < endMs);
  const covered = new Set(monthly);
  const daily = cachedPeriods(root, 'klines-1m-daily', sym).filter((p) => periodStartMs(p) < endMs && !covered.has(p.slice(0, 7)));
  const all = [...monthly.map((p) => localPath(root, 'klines-1m', sym, p)), ...daily.map((p) => localPath(root, 'klines-1m-daily', sym, p))];
  if (all.length === 0) return null;
  const fund = cachedPeriods(root, 'funding', sym).filter((p) => periodStartMs(p) < endMs);
  const met = cachedPeriods(root, 'metrics', sym).filter((p) => periodStartMs(p) < endMs);
  const t0Ms = Math.min(...[...monthly, ...daily].map(periodStartMs));
  const key = crypto.createHash('sha256').update(JSON.stringify([endMs, all.map((f) => path.basename(f))])).digest('hex').slice(0, 16);
  const grid = cachedGrid(root, sym, key, all, t0Ms, endMs);
  return {
    venue: VENUE, coin, sym, endMs, grid,
    funding: parseFunding(fund.map((p) => readZipText(localPath(root, 'funding', sym, p)))),
    oi: parseMetrics(met.map((p) => readZipText(localPath(root, 'metrics', sym, p)))),
    files: { klines: all.length, funding: fund.length, metrics: met.length },
  };
}

/**
 * ρ̂'s source: a coin's cached SPOT 1 m months whose first day lies in [fromMs, endMs), read into a CoinData ending
 * at `endMs` (venue BINANCE_SPOT). Spot has no funding and no open interest: both series are empty, and the ρ̂ pass
 * simulates with no funding term (fundingR = 0). Null when the cache holds no spot month of the coin in the window.
 */
export function loadSpotCoin(coin: string, fromMs: number, endMs: number, root: string = cacheRoot()): CoinData | null {
  const sym = spotSymbolOf(coin);
  const months = cachedPeriods(root, 'spot-klines-1m', sym).filter((p) => periodStartMs(p) >= fromMs && periodStartMs(p) < endMs);
  if (months.length === 0) return null;
  const files = months.map((p) => localPath(root, 'spot-klines-1m', sym, p));
  const key = crypto.createHash('sha256').update(JSON.stringify(['spot', endMs, months])).digest('hex').slice(0, 16);
  const grid = cachedGrid(root, `spot-${sym}`, key, files, periodStartMs(months[0]), endMs);
  const none = { ms: new Float64Array(0), rejected: 0 };
  return {
    venue: 'BINANCE_SPOT', coin, sym, endMs, grid,
    funding: { ...none, rate: new Float64Array(0) }, oi: { ...none, oi: new Float64Array(0) },
    files: { klines: files.length, funding: 0, metrics: 0 },
  };
}
