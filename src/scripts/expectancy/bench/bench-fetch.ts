// expectancy/bench/bench-fetch.ts — AOE-EXPECTANCY-BENCH-W1: fills the bench's archive cache from data.binance.vision.
//
//   npx tsx src/scripts/expectancy/bench/bench-fetch.ts --coins FILE [--to-month YYYY-MM] [--concurrency N]
//   npx tsx src/scripts/expectancy/bench/bench-fetch.ts --coins FILE --spot 2019-01..2019-12 [--concurrency N]
//
// FILE: one coin per line (`COIN` or `COIN|n`). For each coin's served symbol: the monthly 1 m klines and the monthly
// funding archives from 2020-01 to --to-month, the daily 1 m klines of 2019-09..12 when the coin traded before 2020
// (the pre-2020 window), and the daily `metrics` files from the later of 2020-09-01 (the venue's first) and the coin's
// first month. Every file is verified against its CHECKSUM (sha256) before it is written (atomically); a 404 is
// recorded in `absent.txt` and never requested again. A file another study already cached (same name, verified) is
// hard-linked, not fetched. `--spot A..B` fetches only the SPOT monthly 1 m klines of months A..B for each coin's
// COIN+USDT pair (ρ̂'s source, bench-spec `RHO_WINDOW`); a pair the venue did not list then is a 404, recorded absent.
// Token: EXPECTANCY_BENCH_FETCH_VERDICT=PASS | INDETERMINATE — <reason>, exit 0 | 3.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cacheRoot, fileName, localPath, periodStartMs, spotSymbolOf, symbolOf, urlOf, ymdOf, type Kind } from './bench-archive.js';
import { DAY_MS } from './bench-spec.js';

const sha256 = (b: Buffer): string => crypto.createHash('sha256').update(b).digest('hex');

/** The months `first … last` (`YYYY-MM`), ascending. */
export function monthRange(first: string, last: string): string[] {
  const out: string[] = [];
  let [y, m] = first.split('-').map(Number);
  const [ly, lm] = last.split('-').map(Number);
  while (y < ly || (y === ly && m <= lm)) { out.push(`${y}-${String(m).padStart(2, '0')}`); if (++m > 12) { m = 1; y++; } }
  return out;
}
/** The days `first … last` (`YYYY-MM-DD`), ascending. */
export function dayRange(first: string, last: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${first}T00:00:00Z`); t <= Date.parse(`${last}T00:00:00Z`); t += DAY_MS) out.push(ymdOf(t));
  return out;
}

/** Other studies' 1 m caches: a verified file of the same name there is hard-linked instead of fetched. */
const REUSE_DIRS = ['regime-challenge-r3/archives/1m-2024-25', 'odds-calibration-study', 'regime-diag/archives']
  .map((d) => path.join(os.homedir(), '.cache', 'algovault', d));

type Got = 'cached' | 'linked' | 'fetched' | 'absent' | 'failed';

async function get(url: string): Promise<{ status: number; body: Buffer | null }> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetch(url);
      if (r.status === 404) return { status: 404, body: null };
      if (r.ok) return { status: r.status, body: Buffer.from(await r.arrayBuffer()) };
      if (r.status !== 429 && r.status < 500) return { status: r.status, body: null };
    } catch { /* retried below */ }
    await new Promise((res) => setTimeout(res, 1000 * 2 ** attempt));
  }
  return { status: 0, body: null };
}

const checksumOf = (text: string): string | null => /^([0-9a-f]{64})\s/.exec(text.trim() + ' ')?.[1] ?? null;

export async function fetchOne(root: string, kind: Kind, sym: string, period: string, absent: Set<string>, absentLog: fs.WriteStream): Promise<Got> {
  const dest = localPath(root, kind, sym, period);
  if (fs.existsSync(dest)) return 'cached';
  const url = urlOf(kind, sym, period);
  if (absent.has(url)) return 'absent';
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (kind === 'klines-1m') {
    for (const d of REUSE_DIRS) {
      const src = path.join(d, fileName(kind, sym, period));
      if (fs.existsSync(src) && fs.existsSync(`${src}.CHECKSUM`)) {
        const want = checksumOf(fs.readFileSync(`${src}.CHECKSUM`, 'utf8'));
        if (want !== null && sha256(fs.readFileSync(src)) === want) {
          try { fs.linkSync(src, dest); } catch { fs.copyFileSync(src, dest); }
          fs.writeFileSync(`${dest}.CHECKSUM`, fs.readFileSync(`${src}.CHECKSUM`));
          return 'linked';
        }
      }
    }
  }
  const z = await get(url);
  if (z.status === 404) { absent.add(url); absentLog.write(`${url}\n`); return 'absent'; }
  if (z.body === null) return 'failed';
  const c = await get(`${url}.CHECKSUM`);
  const want = c.body ? checksumOf(c.body.toString('utf8')) : null;
  if (want === null || sha256(z.body) !== want) return 'failed';
  const tmp = `${dest}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, z.body);
  fs.renameSync(tmp, dest);
  fs.writeFileSync(`${dest}.CHECKSUM`, c.body!);
  return 'fetched';
}

/** Runs `jobs` with at most `n` in flight. */
async function pool<T>(jobs: Array<() => Promise<T>>, n: number): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, async () => {
    while (next < jobs.length) { const i = next++; out[i] = await jobs[i](); }
  }));
  return out;
}

async function main(): Promise<number> {
  const arg = (k: string): string | undefined => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  const coinsFile = arg('--coins');
  if (!coinsFile) { console.log('EXPECTANCY_BENCH_FETCH_VERDICT=INDETERMINATE — --coins FILE is required'); return 3; }
  const toMonth = arg('--to-month') ?? '2026-09';
  const conc = Number(arg('--concurrency') ?? '24');
  const root = cacheRoot();
  fs.mkdirSync(root, { recursive: true });
  const absentFile = path.join(root, 'absent.txt');
  const absent = new Set(fs.existsSync(absentFile) ? fs.readFileSync(absentFile, 'utf8').split('\n').filter(Boolean) : []);
  const absentLog = fs.createWriteStream(absentFile, { flags: 'a' });
  const coins = fs.readFileSync(coinsFile, 'utf8').split('\n').map((l) => l.split('|')[0].trim()).filter(Boolean);
  const tally: Record<Got, number> = { cached: 0, linked: 0, fetched: 0, absent: 0, failed: 0 };
  const failed: string[] = [];
  const months = monthRange('2020-01', toMonth);
  const lastDay = ymdOf(Date.UTC(Number(toMonth.slice(0, 4)), Number(toMonth.slice(5, 7)), 1) - DAY_MS);
  const run = async (kind: Kind, sym: string, periods: string[]): Promise<Got[]> => {
    const got = await pool(periods.map((p) => () => fetchOne(root, kind, sym, p, absent, absentLog)), conc);
    got.forEach((g, i) => { tally[g]++; if (g === 'failed') failed.push(urlOf(kind, sym, periods[i])); });
    return got;
  };
  const spot = arg('--spot');
  for (const coin of spot ? coins : []) {
    const [a, b] = spot!.split('..');
    const got = await run('spot-klines-1m', spotSymbolOf(coin), monthRange(a, b));
    console.log(`${coin} ${spotSymbolOf(coin)}: spot months ${got.filter((g) => g !== 'absent').length} · ${JSON.stringify(tally)}`);
  }
  for (const coin of spot ? [] : coins) {
    const sym = symbolOf(coin);
    const got = await run('klines-1m', sym, months);
    const firstIdx = got.findIndex((g) => g !== 'absent');
    if (firstIdx < 0) { console.log(`${coin} ${sym}: no monthly 1m archive 2020-01..${toMonth}`); continue; }
    const first = months[firstIdx];
    await run('funding', sym, months.slice(firstIdx));
    if (first === '2020-01') await run('klines-1m-daily', sym, dayRange('2019-09-01', '2019-12-31'));
    const metricsFrom = Math.max(Date.UTC(2020, 8, 1), periodStartMs(first));
    await run('metrics', sym, dayRange(ymdOf(metricsFrom), lastDay));
    console.log(`${coin} ${sym}: first ${first} · ${JSON.stringify(tally)}`);
  }
  absentLog.end();
  if (failed.length > 0) {
    fs.writeFileSync(path.join(root, 'failed.txt'), `${failed.join('\n')}\n`);
    console.log(`EXPECTANCY_BENCH_FETCH_VERDICT=INDETERMINATE — ${failed.length} file(s) failed (listed in ${path.join(root, 'failed.txt')}); rerun to retry`);
    return 3;
  }
  console.log(`EXPECTANCY_BENCH_FETCH_VERDICT=PASS — ${JSON.stringify(tally)}`);
  return 0;
}

// process.exitCode, never process.exit(): a queued pipe write would lose the token (tests/unit/verdict-exit-path.test.ts).
if (require.main === module) main().then((c) => { process.exitCode = c; }, (e) => { console.log(`EXPECTANCY_BENCH_FETCH_VERDICT=INDETERMINATE — ${e instanceof Error ? e.message : String(e)}`); process.exitCode = 3; });
