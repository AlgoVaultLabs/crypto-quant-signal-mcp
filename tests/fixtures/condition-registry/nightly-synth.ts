// AOE-CONDITION-NIGHTLY-W1 (T12) — the budget harness: a SYNTHETIC projected year for the incremental nightly scorer.
// Not a test: the instrument behind AC1.3, run on aoe-1 (never the laptop) with `node --import tsx`. Every figure it
// prints goes to the vault evidence, never the repository. Nothing here is a price or an outcome.
//
// The year: the measured world, read from the JSON file SYNTH_WORLD names (it lives in the vault evidence, never the
// repository: calls a year, the BINANCE + BYBIT tf/side mix per 30 days, coins per venue, filler rows a day, the row
// width), one rule_config_id (one window per scope: the largest), filler rows (HOLD, other venues) to the measured row rate, and
// 160 earlier days of filler only (the scan reads the whole table), every row padded to the measured row width.
// The nights: M = 2028-01-02T10:15Z, the night the venue publishes December's Binance funding month, so every
// December Binance call matures at once (the heaviest pass 2 of a month), and M−1, the night before (December's Binance
// calls all pending: the most Binance days a night loads).
//   signals FROM TO       COPY text of `signals` rows created in [FROM, TO] (epoch ms; FROM 0 = from the first row)
//   facts | records       COPY text of migration 062's rows as the nightly leaves them after night M−2: every matured
//                         call's facts, every powered window's records (all calls eligible; ρ̂ upper 0 below powers every
//                         window the data can power — the worst case), in the order the nights would have inserted them
//   venue DIR             the synthetic venues' files: Binance daily 1 m zips and monthly funding zips, Bybit 1 m bars and
//                         settlements per coin, over 2027-11-10 .. 2028-01-04
//   serve DIR PORT        the venues over HTTP, LATENCY_MS per request, publication by the caller's emulated clock (?at=)
//   night NOW CACHE PORT  one nightly run exactly as condition-scorer.ts wires it (one cursor connection for the rows, the
//                         pg pool config of performance-db.ts for the store and the score rows, NIGHTLY_WORKERS worker
//                         processes; SYNTH_WORKERS=0 runs the tasks in this process), its archive through
//                         nightly-archive.ts against `serve`, the emulated clock starting at NOW; prints the token and
//                         {wall, maxRSS, heap peak} of this process and of each worker
//   smoke                 a small world end to end on PGlite in one process (development check, not a measurement)
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { toBybitSymbol } from '../../../src/lib/adapters/bybit.js';
import { localPath, symbolOf, type CoinData } from '../../../src/scripts/expectancy/bench/bench-archive.js';
import { DECISION_GRID, REGISTERED } from '../../../src/scripts/expectancy/bench/bench-spec.js';
import { BRACKET_MENU } from '../../../src/scripts/expectancy/brackets.js';
import { nightlyIo, type Clock, type GetJson } from '../../../src/scripts/expectancy/registry/nightly-archive.js';
import { bracketsOfHold, encodeCalls, encodeDraws, encodeFacts, encodeIds, pgStore, type DrawRec, type Rec } from '../../../src/scripts/expectancy/registry/nightly-store.js';
import { liveArchiveSource } from '../../../src/scripts/expectancy/registry/registry-archive.js';
import { liveRowPages, writePlan, type Db } from '../../../src/scripts/expectancy/registry/registry-db.js';
import { liveIncumbents, type Rho } from '../../../src/scripts/expectancy/registry/registry-live.js';
import { nightlyRun } from '../../../src/scripts/expectancy/registry/registry-nightly.js';
import { NIGHTLY_WORKERS, inlinePool, processPool, type NightlyPool, type WorkerStats } from '../../../src/scripts/expectancy/registry/nightly-pool.js';
import { rng, syntheticCoin } from '../expectancy-ceiling/synthetic-coin.js';

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const num = (k: string, d: number): number => (process.env[k] === undefined ? d : Number(process.env[k]));
const SCALE = num('SYNTH_SCALE', 1), COINS_SCALE = num('SYNTH_COINS', 1), PRE_DAYS = num('SYNTH_PREDAYS', 160);
const LATENCY_MS = num('SYNTH_LATENCY_MS', 150);
export const M_NIGHT = Date.UTC(2028, 0, 2, 10, 15);
const S0 = M_NIGHT - (M_NIGHT % DAY) - 365 * DAY, PRE0 = S0 - PRE_DAYS * DAY;
const V0 = Date.UTC(2027, 10, 10), V1 = Date.UTC(2028, 0, 4);
const M = REGISTERED!.m;
const dayOf = (ms: number): number => Math.floor(ms / DAY) * DAY;
const ymd = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const nextMonth = (ms: number): number => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); };

const VENUES = ['BINANCE', 'BYBIT'] as const;
const OTHER = ['OKX', 'BITGET', 'HYPERLIQUID', 'GATE', 'MEXC', 'KUCOIN', 'BINGX', 'PHEMEX', 'WHITEBIT', 'ASTER', 'LIGHTER', 'COINBASE', 'KRAKEN'];
const REGIMES = ['TRENDING_UP', 'TRENDING_DOWN', 'RANGING', null];
const TFS = DECISION_GRID.map((g) => g.tf);
const HOLDS = [30, 240, 480, 1440, 4320];

/** The measured world. Every figure in it is a measurement, so it stays in the vault: this file only reads it. */
interface World { yearCalls: number; fillerPerDay: number; padBytes: number; rate30: Array<[string, string, number, number]>; total30: number; coins: Record<string, string[]> }
let world: World | null = null;
function W(): World {
  if (world !== null) return world;
  const file = process.env.SYNTH_WORLD;
  if (!file) throw new Error('SYNTH_WORLD must name the world JSON file (vault evidence); the repository carries no measured figure');
  const j = JSON.parse(fs.readFileSync(file, 'utf8')) as { yearCalls: unknown; fillerPerDay: unknown; padBytes: unknown; coins: Record<string, unknown>; rate30: unknown };
  const pos = (x: unknown, what: string): number => { if (typeof x !== 'number' || !Number.isFinite(x) || x <= 0) throw new Error(`${file}: ${what} must be a positive number`); return x; };
  if (!Array.isArray(j.rate30) || j.rate30.length === 0) throw new Error(`${file}: rate30 must be a non-empty array of [venue, tf, buy, sell]`);
  const rate30 = j.rate30.map((r: unknown, i: number): [string, string, number, number] => {
    if (!Array.isArray(r) || r.length !== 4 || !VENUES.includes(r[0]) || !TFS.includes(r[1])) throw new Error(`${file}: rate30[${i}] must be [BINANCE|BYBIT, a grid tf, buy, sell]`);
    return [r[0], r[1], pos(r[2], `rate30[${i}] buy`), pos(r[3], `rate30[${i}] sell`)];
  });
  const ids = (venue: 'BINANCE' | 'BYBIT', tag: string): string[] =>
    Array.from({ length: Math.max(1, Math.round(pos(j.coins?.[venue], `coins.${venue}`) * COINS_SCALE)) }, (_, i) => `${tag}${String(i).padStart(4, '0')}`);
  world = {
    yearCalls: pos(j.yearCalls, 'yearCalls'), fillerPerDay: pos(j.fillerPerDay, 'fillerPerDay'), padBytes: Math.round(pos(j.padBytes, 'padBytes')),
    rate30, total30: rate30.reduce((s, r) => s + r[2] + r[3], 0), coins: { BINANCE: ids('BINANCE', 'XB'), BYBIT: ids('BYBIT', 'XY') },
  };
  return world;
}

const poisson = (r: () => number, lam: number): number => {
  if (lam > 30) return Math.max(0, Math.round(lam + Math.sqrt(lam) * (r() + r() + r() + r() - 2) * Math.sqrt(3)));
  let k = 0, p = 1;
  const l = Math.exp(-lam);
  for (;;) { p *= r(); if (p <= l) return k; k++; }
};

interface Row { id: number; createdAt: number; coin: string; signal: string; confidence: number; timeframe: string; exchange: string; regime: string | null; vrv: number }
/** Every row, day by day in served order (created_at, id): ids are assigned in that order. */
function* days(toMs: number): Generator<Row[]> {
  let id = 0;
  for (let day = PRE0; day <= dayOf(toMs); day += DAY) {
    const r = rng(day / DAY), rows: Row[] = [], w = W();
    if (day >= S0) for (const [venue, tf, buy, sell] of w.rate30) for (const [signal, n30] of [['BUY', buy], ['SELL', sell]] as const) {
      const k = poisson(r, (n30 / w.total30) * (w.yearCalls / 365) * SCALE), cs = w.coins[venue];
      for (let i = 0; i < k; i++) rows.push({ id: 0, createdAt: Math.floor((day + r() * DAY) / 1000), coin: cs[Math.floor(r() * cs.length)], signal, confidence: 52 + Math.floor(r() * 44), timeframe: tf, exchange: venue, regime: REGIMES[Math.floor(r() * 4)], vrv: r() < 0.2 ? 3 : 2 });
    }
    for (let i = 0; i < w.fillerPerDay * SCALE; i++) {
      const other = r() < 0.5, venue = other ? OTHER[Math.floor(r() * OTHER.length)] : VENUES[Math.floor(r() * 2)];
      const cs = w.coins[other ? 'BINANCE' : venue];
      rows.push({ id: 0, createdAt: Math.floor((day + r() * DAY) / 1000), coin: cs[Math.floor(r() * cs.length)], signal: other ? (r() < 0.5 ? 'BUY' : 'SELL') : 'HOLD', confidence: 30 + Math.floor(r() * 60), timeframe: TFS[Math.floor(r() * TFS.length)], exchange: venue, regime: REGIMES[Math.floor(r() * 4)], vrv: 2 });
    }
    rows.sort((a, b) => a.createdAt - b.createdAt);
    for (const x of rows) x.id = ++id;
    yield rows.filter((x) => x.createdAt * 1000 <= toMs);
  }
}

class Out {
  private buf: string[] = []; private n = 0;
  constructor(private s: NodeJS.WritableStream) {}
  async put(line: string): Promise<void> { this.buf.push(line); this.n += line.length; if (this.n > 1 << 20) await this.flush(); }
  async flush(): Promise<void> { if (this.buf.length === 0) return; const ok = this.s.write(this.buf.join('')); this.buf = []; this.n = 0; if (!ok) await once(this.s, 'drain'); }
}
const hex = (b: Uint8Array): string => `\\\\x${Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('hex')}`;

async function signalsCopy(out: Out, fromMs: number, toMs: number): Promise<number> {
  const PAD = W().padBytes, padPool = crypto.randomBytes(PAD * 4).toString('base64');
  const r = rng(7);
  let n = 0;
  for (const rows of days(toMs)) for (const x of rows) {
    if (x.createdAt * 1000 < fromMs) continue;
    const at = Math.floor(r() * PAD * 2);
    await out.put(`${x.id}\t${x.createdAt}\t${x.coin}\t${x.signal}\t${x.confidence}\t${x.timeframe}\t${x.exchange}\t${x.regime ?? '\\N'}\tcfg-synth-1\t${x.vrv}\t${padPool.slice(at, at + PAD)}\n`);
    n++;
  }
  await out.flush();
  return n;
}

// ── what nights up to M−2 stored ──
const nights = (): number[] => { const a: number[] = []; for (let t = dayOf(S0) + 10 * HOUR + 15 * MIN; t <= M_NIGHT - 2 * DAY; t += DAY) a.push(t); return a; };
const fundingEndAt = (t: number): number => { let mm = Date.UTC(2026, 0, 1), end = mm; while (nextMonth(mm) + DAY + 6 * HOUR <= t) { end = nextMonth(mm); mm = nextMonth(mm); } return end; };
const availEnd = (venue: string, t: number): number => (venue === 'BINANCE' ? Math.min(dayOf(t - DAY - 6 * HOUR) + DAY, fundingEndAt(t)) : t - 5 * MIN);
interface Call { id: number; ms: number; coin: string }
function callsByScope(toMs: number): Map<string, Call[]> {
  const m = new Map<string, Call[]>();
  for (const rows of days(toMs)) for (const x of rows) {
    if (x.signal === 'HOLD' || x.confidence < 52 || (x.exchange !== 'BINANCE' && x.exchange !== 'BYBIT')) continue;
    const k = `${x.exchange}|${x.timeframe}|${x.signal === 'BUY' ? 'long' : 'short'}`;
    const a = m.get(k) ?? [];
    a.push({ id: x.id, ms: x.createdAt * 1000, coin: x.coin });
    m.set(k, a);
  }
  return m;
}
/** Index of the first night the (venue, day, hold) has matured by, or −1 if not by M−2. */
function matureAt(ns: readonly number[], venue: string, day: number, holdMin: number): number {
  const need = day + DAY + holdMin * MIN;
  for (let i = Math.max(0, Math.floor((need - ns[0]) / DAY) - 1); i < ns.length; i++) if (availEnd(venue, ns[i]) >= need) return i;
  return -1;
}
const runIdOf = (t: number): string => `live-${ymd(t)}`;

async function factsCopy(out: Out): Promise<number> {
  const ns = nights(), byScope = callsByScope(M_NIGHT - 2 * DAY), r = rng(11);
  const perNight = new Map<number, Array<[string, Call[]]>>();
  for (const [scope, calls] of [...byScope.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) for (const h of HOLDS) {
    const fk = `${scope}|${h}`, byNight = new Map<number, Call[]>();
    for (const c of calls) { const i = matureAt(ns, scope.split('|')[0], dayOf(c.ms), h); if (i < 0) continue; const a = byNight.get(i) ?? []; a.push(c); byNight.set(i, a); }
    for (const [i, cs] of byNight) { const a = perNight.get(i) ?? []; a.push([fk, cs]); perNight.set(i, a); }
  }
  let n = 0;
  for (let i = 0; i < ns.length; i++) for (const [fk, cs] of (perNight.get(i) ?? []).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const [venue, tf, side, h] = fk.split('|');
    for (const c of cs) {
      const facts = encodeFacts(bracketsOfHold(Number(h) / 60).map(() => ({ drop: null, stopPct: 0.3 + r() * 3 })));
      await out.put(`${venue}\t${tf}\t${side}\t${h}\t${c.id}\t${runIdOf(ns[i])}\t${hex(facts)}\n`);
      n++;
    }
  }
  await out.flush();
  return n;
}

async function recordsCopy(out: Out): Promise<number> {
  const ns = nights(), byScope = callsByScope(M_NIGHT - 2 * DAY), r = rng(13);
  const rec = (holdMin: number): Rec => ({ kind: Math.floor(r() * 4), stopPct: 0.3 + r() * 3, markPct: r() < 0.3 ? NaN : (r() - 0.5) * 4, fundingPct: (r() - 0.5) * 0.01, exitOffMin: 1 + Math.floor(r() * holdMin) });
  // per night: the groups sorted, each group's cells by coin then day (pass 2's flush order)
  const groups: Array<{ gk: string; venue: string; tf: string; side: string; bracket: string; holdMin: number; cells: Map<number, Array<{ coin: string; day: number; calls: Call[] }>> }> = [];
  for (const [scope, calls] of byScope) {
    const [venue, tf, side] = scope.split('|');
    const cellsOf = new Map<string, { coin: string; day: number; calls: Call[] }>();
    for (const c of calls) { const k = `${c.coin}|${dayOf(c.ms)}`; const e = cellsOf.get(k) ?? { coin: c.coin, day: dayOf(c.ms), calls: [] }; e.calls.push(c); cellsOf.set(k, e); }
    const cells = [...cellsOf.values()].sort((a, b) => (a.coin < b.coin ? -1 : a.coin > b.coin ? 1 : a.day - b.day));
    for (const h of HOLDS) {
      const byNight = new Map<number, Array<{ coin: string; day: number; calls: Call[] }>>();
      for (const cell of cells) { const i = matureAt(ns, venue, cell.day, h); if (i < 0) continue; const a = byNight.get(i) ?? []; a.push(cell); byNight.set(i, a); }
      for (const br of bracketsOfHold(h / 60)) groups.push({ gk: `${scope}|${br.id}`, venue, tf, side, bracket: br.id, holdMin: h, cells: byNight });
    }
  }
  groups.sort((a, b) => (a.gk < b.gk ? -1 : 1));
  let n = 0;
  for (let i = 0; i < ns.length; i++) for (const g of groups) for (const cell of g.cells.get(i) ?? []) {
    const calls = cell.calls.map(() => rec(g.holdMin));
    const draws: DrawRec[] = Array.from({ length: M * calls.length }, () => ({ minuteOfDay: Math.floor(r() * 1440), ...rec(g.holdMin) }));
    await out.put(`${g.venue}\t${g.tf}\t${g.side}\t${g.bracket}\t${cell.coin}\t${cell.day}\t0\t${runIdOf(ns[i])}\t${hex(encodeIds(cell.calls.map((c) => c.id)))}\t${hex(encodeCalls(calls))}\t0\t${draws.length}\t${hex(encodeDraws(draws))}\n`);
    n++;
  }
  await out.flush();
  return n;
}

// ── the venues ──
const zipOf = (name: string, data: Buffer): Buffer => {
  const n = Buffer.from(name), z = zlib.deflateRawSync(data), crc = zlib.crc32(data);
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(z.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(z.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(n.length, 28);
  const eo = Buffer.alloc(22);
  eo.writeUInt32LE(0x06054b50, 0); eo.writeUInt16LE(1, 8); eo.writeUInt16LE(1, 10); eo.writeUInt32LE(46 + n.length, 12); eo.writeUInt32LE(30 + n.length + z.length, 16);
  return Buffer.concat([lh, n, z, cd, n, eo]);
};
const coinData = (venue: string, coin: string, i: number): CoinData => syntheticCoin({ coin, seed: (venue === 'BINANCE' ? 1_000 : 5_000) + i, fromMs: V0, toMs: V1, venue });
function venueBuild(dir: string): void {
  W().coins.BINANCE.forEach((coin, i) => {
    const cd = coinData('BINANCE', coin, i), sym = symbolOf(coin), g = cd.grid;
    for (let d = V0; d < V1; d += DAY) {
      const rows: string[] = [];
      for (let t = d; t < d + DAY; t += MIN) { const k = (t - V0) / MIN; rows.push(`${t},${g.O[k]},${g.H[k]},${g.L[k]},${g.C[k]},${g.V[k]}`); }
      const f = path.join(dir, 'binance', 'klines-1m-daily', sym, `${ymd(d)}.zip`);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, zipOf(`${sym}-1m-${ymd(d)}.csv`, Buffer.from(`open_time,open,high,low,close,volume\n${rows.join('\n')}\n`)));
    }
    for (let mm = Date.UTC(2027, 10, 1); mm < V1; mm = nextMonth(mm)) {
      const rows: string[] = [];
      for (let k = 0; k < cd.funding.ms.length; k++) if (cd.funding.ms[k] >= mm && cd.funding.ms[k] < nextMonth(mm)) rows.push(`${cd.funding.ms[k]},8,${cd.funding.rate[k]}`);
      const f = path.join(dir, 'binance', 'funding', sym, `${ymd(mm).slice(0, 7)}.zip`);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, zipOf(`${sym}-fundingRate-${ymd(mm).slice(0, 7)}.csv`, Buffer.from(`calc_time,funding_interval_hours,last_funding_rate\n${rows.join('\n')}\n`)));
    }
  });
  W().coins.BYBIT.forEach((coin, i) => {
    const cd = coinData('BYBIT', coin, i), g = cd.grid, n = g.O.length;
    const k = new Float64Array(n * 5);
    for (let j = 0; j < n; j++) { k[j * 5] = g.O[j]; k[j * 5 + 1] = g.H[j]; k[j * 5 + 2] = g.L[j]; k[j * 5 + 3] = g.C[j]; k[j * 5 + 4] = g.V[j]; }
    const f = path.join(dir, 'bybit', toBybitSymbol(coin));
    fs.mkdirSync(f, { recursive: true });
    fs.writeFileSync(path.join(f, 'k.bin'), Buffer.from(k.buffer));
    fs.writeFileSync(path.join(f, 'f.json'), JSON.stringify([[...cd.funding.ms], [...cd.funding.rate]]));
  });
}
function serve(dir: string, port: number): http.Server {
  // Counters for the run that asks: Bybit requests by arrival time (the published limit is a 5 s window per IP), bytes.
  let hits: number[] = [], binance = 0, bytes = 0;
  const lru = new Map<string, { k: Float64Array; f: [number[], number[]] }>();
  const bybit = (sym: string): { k: Float64Array; f: [number[], number[]] } | null => {
    let e = lru.get(sym);
    if (e === undefined) {
      const d = path.join(dir, 'bybit', sym);
      if (!fs.existsSync(d)) return null;
      const b = fs.readFileSync(path.join(d, 'k.bin'));
      e = { k: new Float64Array(b.buffer, b.byteOffset, b.byteLength / 8), f: JSON.parse(fs.readFileSync(path.join(d, 'f.json'), 'utf8')) as [number[], number[]] };
      lru.set(sym, e);
      if (lru.size > 8) lru.delete(lru.keys().next().value as string);
    } else { lru.delete(sym); lru.set(sym, e); }
    return e;
  };
  const s = http.createServer((req, res) => { const arrived = Date.now(); setTimeout(() => {
    const u = new URL(req.url ?? '/', 'http://x'), at = Number(u.searchParams.get('at')), q = (k: string): number => Number(u.searchParams.get(k));
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts[0] === 'stats') {
      let max5s = 0;
      for (let i = 0, j = 0; i < hits.length; i++) { while (hits[i] - hits[j] >= 5_000) j++; max5s = Math.max(max5s, i - j + 1); }
      const body = JSON.stringify({ bybit: hits.length, max5s, binance, bytes });
      if (u.searchParams.get('reset') === '1') { hits = []; binance = 0; bytes = 0; }
      res.writeHead(200); res.end(body); return;
    }
    if (parts[0] === 'binance') {
      binance++;
      const [, kind, sym, period] = parts;
      const pub = kind === 'funding' ? nextMonth(Date.parse(`${period}-01T00:00:00Z`)) + DAY + 6 * HOUR : Date.parse(`${period}T00:00:00Z`) + DAY + 6 * HOUR;
      const f = path.join(dir, 'binance', kind, sym, `${period}.zip`);
      if (pub > at || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
      const b = fs.readFileSync(f);
      bytes += b.length;
      res.writeHead(200); res.end(b); return;
    }
    hits.push(arrived);
    const sym = u.searchParams.get('symbol') ?? '', e = bybit(sym), list: unknown[] = [];
    if (e !== null && u.pathname.endsWith('/kline')) {
      const n = e.k.length / 5, top = Math.min(q('end'), Math.floor(at / MIN) * MIN - MIN, V0 + (n - 1) * MIN);
      for (let t = Math.floor(top / MIN) * MIN; t >= Math.max(q('start'), V0) && list.length < q('limit'); t -= MIN) {
        const j = (t - V0) / MIN;
        list.push([String(t), String(e.k[j * 5]), String(e.k[j * 5 + 1]), String(e.k[j * 5 + 2]), String(e.k[j * 5 + 3]), String(e.k[j * 5 + 4]), '0']);
      }
    } else if (e !== null && u.pathname.endsWith('/funding/history')) {
      for (let j = e.f[0].length - 1; j >= 0 && list.length < q('limit'); j--) {
        const t = e.f[0][j];
        if (t >= q('startTime') && t <= q('endTime') && t <= at) list.push({ symbol: sym, fundingRate: String(e.f[1][j]), fundingRateTimestamp: String(t) });
      }
    }
    const body = JSON.stringify({ retCode: 0, retMsg: 'OK', result: { list } });
    bytes += Buffer.byteLength(body);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
  }, LATENCY_MS); });
  s.keepAliveTimeout = 120_000;
  s.listen(port, '127.0.0.1');
  return s;
}

// ── one night ──
export async function night(o: { nowMs: number; cache: string; port: number; db: Db; rowsDb: Db; log?: (l: string) => void; workers?: number }): Promise<{ line: string; code: number; wallS: number; maxRssKb: number; heapPeakMb: number; workers: WorkerStats[] }> {
  const t0 = Date.now(), base = o.nowMs;
  const clock: Clock = { now: () => base + (Date.now() - t0), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
  const getJson: GetJson = async (url) => {
    const r = await fetch(`${url.replace('https://api.bybit.com', `http://127.0.0.1:${o.port}/bybit`)}&at=${clock.now()}`);
    return { status: r.status, text: await r.text() };
  };
  const fetchOne = (async (root: string, kind: string, sym: string, period: string) => {
    const dest = localPath(root, kind as never, sym, period);
    if (fs.existsSync(dest)) return 'cached';
    const r = await fetch(`http://127.0.0.1:${o.port}/binance/${kind}/${sym}/${period}?at=${clock.now()}`);
    if (r.status === 404) return 'absent';
    if (!r.ok) return 'failed';
    const b = Buffer.from(await r.arrayBuffer());
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, b);
    fs.writeFileSync(`${dest}.CHECKSUM`, `${crypto.createHash('sha256').update(b).digest('hex')}  ${path.basename(dest)}\n`);
    return 'fetched';
  }) as unknown as typeof import('../../../src/scripts/expectancy/bench/bench-fetch.js').fetchOne;
  const io = nightlyIo(o.cache, { clock, getJson, fetchOne });
  const archive = liveArchiveSource(o.cache, 0, io);
  let store = pgStore(o.db);
  // SYNTH_TRACE=FILE: one line per store / archive / prefetch call — wall offset, the call's own ms, heap MB, detail —
  // so a night's wall and heap split by phase (pass 1, power, pass 2, read-back) without touching the scorer.
  const traceFile = process.env.SYNTH_TRACE;
  let traceLine: ((l: string) => void) | null = null;
  if (traceFile !== undefined) {
    const out = fs.createWriteStream(traceFile);
    traceLine = (l) => { out.write(l); };
    const T = <A extends unknown[], R>(name: string, f: (...a: A) => Promise<R>, detail: (a: A, r: R) => string) => async (...a: A): Promise<R> => {
      const s0 = Date.now(), r = await f(...a);
      out.write(`${s0 - t0}\t${name}\t${Date.now() - s0}\t${Math.round(process.memoryUsage().heapUsed / 2 ** 20)}\t${detail(a, r)}\n`);
      return r;
    };
    const st = store, gk = (g: { venue: string; tf: string; side: string; bracket: string }): string => `${g.venue}|${g.tf}|${g.side}|${g.bracket}`;
    store = {
      facts: T('facts', (k) => st.facts(k), ([k], r) => `${k.venue}|${k.tf}|${k.side}|${k.holdMin} n=${r.size}`),
      putFacts: T('putFacts', (k, run, rows) => st.putFacts(k, run, rows), ([k], r) => `${k.venue}|${k.tf}|${k.side}|${k.holdMin} n=${r}`),
      stock: T('stock', (g) => st.stock(g), ([g], r) => `${gk(g)} n=${r.length}`),
      parts: T('parts', (g) => st.parts(g), ([g], r) => `${gk(g)} n=${r.length}`),
      rawParts: T('rawParts', (g) => st.rawParts(g), ([g], r) => `${gk(g)} n=${r.length} bytes=${r.reduce((n, p) => n + p.callIds.length + p.calls.length + p.draws.length, 0)}`),
      putParts: T('putParts', (g, ps) => st.putParts(g, ps), ([g], r) => `${gk(g)} n=${r}`),
    };
    const pf = io.prefetch.bind(io), ld = archive.load.bind(archive);
    io.prefetch = T('prefetch', (w) => pf(w), ([w]) => `coins=${w.length}`);
    archive.load = T('load', (v: string, c: string, f: number, e: number) => ld(v, c, f, e), ([v, c]) => `${v}|${c}`);
  }
  const w = o.workers ?? NIGHTLY_WORKERS, wpool: NightlyPool = w > 0 ? processPool(w) : inlinePool();
  let pool = wpool;
  if (traceLine !== null) {
    const tl = traceLine, run = wpool.run.bind(wpool) as (t: { kind: string; day?: Float64Array; ids?: Float64Array; parts?: unknown[] }) => Promise<unknown>;
    pool = { ...wpool, init: wpool.init.bind(wpool), stats: wpool.stats.bind(wpool), close: wpool.close.bind(wpool), run: (async (t: { kind: string; day?: Float64Array; ids?: Float64Array; parts?: unknown[] }) => {
      const s0 = Date.now(), r = await run(t);
      tl(`${s0 - t0}\t${t.kind}\t${Date.now() - s0}\t${Math.round(process.memoryUsage().heapUsed / 2 ** 20)}\tn=${t.kind === 'power' ? t.day!.length : t.ids!.length}${t.kind === 'score' ? ` parts=${t.parts!.length}` : ''}\n`);
      return r;
    }) as NightlyPool['run'] };
  }
  let heapPeak = 0;
  const tick = setInterval(() => { heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed); }, 500);
  const rho: Rho = Object.fromEntries(BRACKET_MENU.flatMap((b) => ['long', 'short'].map((s) => [`${s}|${b.id}`, { upper: 0 }])));
  try {
    const r = await nightlyRun({
      nowMs: o.nowMs, rows: liveRowPages(o.rowsDb, Math.floor(S0 / 1000)), conditions: liveIncumbents(DECISION_GRID.map((g) => g.tf), BRACKET_MENU.map((b) => b.id)),
      archive, io, rho, R: REGISTERED!, trades: process.env.SYNTH_TRADES === 'all' ? 'all' : 'none', store, pool, write: async (p) => { const s0 = Date.now(), r = await writePlan(o.db, p); traceLine?.(`${s0 - t0}\twrite\t${Date.now() - s0}\t${Math.round(process.memoryUsage().heapUsed / 2 ** 20)}\tscores=${r.scores}\n`); return r; }, log: o.log ?? ((l) => console.log(l)),
    });
    const wallS = (Date.now() - t0) / 1000, workers = await wpool.stats().catch(() => []);
    return { line: r.line, code: r.code, wallS, maxRssKb: process.resourceUsage().maxRSS, heapPeakMb: Math.round(heapPeak / 2 ** 20), workers };
  } finally { clearInterval(tick); await wpool.close(); await archive.close(); }
}

const SIGNALS_DDL = `CREATE TABLE IF NOT EXISTS signals (id BIGINT PRIMARY KEY, created_at BIGINT NOT NULL, coin TEXT NOT NULL, signal TEXT NOT NULL,
  confidence INTEGER NOT NULL, timeframe TEXT NOT NULL, exchange TEXT NOT NULL, regime TEXT, rule_config_id TEXT, verdict_rule_version INTEGER, pad TEXT)`;
export const SYNTH = { M_NIGHT, S0, SIGNALS_DDL };

async function main(argv: string[]): Promise<void> {
  const out = new Out(process.stdout);
  const cmd = argv[0];
  if (cmd === 'signals') { const n = await signalsCopy(out, Number(argv[1]), Number(argv[2])); console.error(`SYNTH_SIGNALS rows=${n}`); return; }
  if (cmd === 'facts') { console.error(`SYNTH_FACTS rows=${await factsCopy(out)}`); return; }
  if (cmd === 'records') { console.error(`SYNTH_RECORDS rows=${await recordsCopy(out)}`); return; }
  if (cmd === 'venue') { venueBuild(argv[1]); console.error('SYNTH_VENUE done'); return; }
  if (cmd === 'serve') { serve(argv[1], Number(argv[2])); console.error(`SYNTH_SERVE port=${argv[2]} latency_ms=${LATENCY_MS}`); return; }
  if (cmd === 'night') {
    const pg = await import('pg'), { buildPoolConfig } = await import('../../../src/lib/performance-db.js');
    const url = process.env.DATABASE_URL as string, pool = new pg.default.Pool(buildPoolConfig(url)), client = new pg.default.Client(buildPoolConfig(url));
    await client.connect();
    const stats = async (reset: boolean): Promise<unknown> => (await fetch(`http://127.0.0.1:${argv[3]}/stats${reset ? '?reset=1' : ''}`)).json();
    await stats(true);
    try {
      const r = await night({ nowMs: Number(argv[1]), cache: argv[2], port: Number(argv[3]), db: { query: async (s, p) => (await pool.query(s, [...p])).rows }, rowsDb: { query: async (s, p) => (await client.query(s, [...p])).rows }, workers: num('SYNTH_WORKERS', NIGHTLY_WORKERS) });
      console.log(`SYNTH_NIGHT ${JSON.stringify({ code: r.code, wallS: r.wallS, maxRssKb: r.maxRssKb, heapPeakMb: r.heapPeakMb, workers: r.workers, venue: await stats(false) })}`);
    } finally { await client.end(); await pool.end(); }
    return;
  }
  if (cmd === 'size') {
    const pg = await import('pg'), pool = new pg.default.Pool({ connectionString: process.env.DATABASE_URL });
    try {
      for (const t of ['signals', 'aoe_condition_facts', 'aoe_condition_records', 'aoe_conditions', 'aoe_condition_scores', 'aoe_condition_trades']) {
        const r = (await pool.query(`SELECT count(*)::bigint AS n, pg_total_relation_size($1::regclass)::bigint AS total, pg_relation_size($1::regclass)::bigint AS heap, pg_indexes_size($1::regclass)::bigint AS idx FROM ${t}`, [t])).rows[0];
        console.log(`SYNTH_SIZE ${JSON.stringify({ table: t, ...r })}`);
      }
    } finally { await pool.end(); }
    return;
  }
  if (cmd === 'smoke') {
    const { PGlite } = await import('@electric-sql/pglite');
    const root = fs.mkdtempSync(path.join(tmpdir(), 't12-synth-')), venue = path.join(root, 'venue'), cache = path.join(root, 'cache');
    const pg = await PGlite.create();
    const repo = path.join(__dirname, '..', '..', '..');
    await pg.exec(fs.readFileSync(path.join(repo, 'migrations', '060_aoe_condition_registry.sql'), 'utf8'));
    await pg.exec(fs.readFileSync(path.join(repo, 'migrations', '062_aoe_condition_nightly.sql'), 'utf8'));
    await pg.exec(SIGNALS_DDL);
    const copy = async (table: string, gen: (o: Out) => Promise<number>): Promise<number> => {
      const chunks: string[] = [], sink = { write: (s: string) => { chunks.push(s); return true; } } as unknown as NodeJS.WritableStream;
      const n = await gen(new Out(sink));
      await pg.query(`COPY ${table} FROM '/dev/blob'`, [], { blob: new Blob([chunks.join('')]) });
      return n;
    };
    const db: Db = { query: async (s, p) => (await pg.query(s, [...p])).rows as never };
    console.log('signals', await copy('signals', (o) => signalsCopy(o, 0, M_NIGHT - DAY)));
    console.log('facts', await copy('aoe_condition_facts', factsCopy));
    console.log('records', await copy('aoe_condition_records', recordsCopy));
    venueBuild(venue);
    const srv = serve(venue, 47_123);
    try {
      const a = await night({ nowMs: M_NIGHT - DAY, cache, port: 47_123, db, rowsDb: db });
      console.log('night M-1', JSON.stringify(a));
      console.log('signals+', await copy('signals', (o) => signalsCopy(o, M_NIGHT - DAY + 1, M_NIGHT)));
      const b = await night({ nowMs: M_NIGHT, cache, port: 47_123, db, rowsDb: db });
      console.log('night M', JSON.stringify(b));
      const c = await night({ nowMs: M_NIGHT, cache, port: 47_123, db, rowsDb: db });
      console.log('night M again', JSON.stringify(c));
      // SYNTH_DUMP060=FILE (with SYNTH_TRADES=all): migration 060's per-row trades of this world, as COPY text, for the
      // per-row storage projection on a real postgres (budget.sh loads them into its scratch database).
      if (process.env.SYNTH_DUMP060 !== undefined) {
        const r = await pg.query(`COPY aoe_condition_trades TO '/dev/blob'`);
        fs.writeFileSync(process.env.SYNTH_DUMP060, Buffer.from(await (r.blob as Blob).arrayBuffer()));
        console.log('dump060', JSON.stringify((await pg.query(`SELECT count(*)::int AS n, pg_total_relation_size('aoe_condition_trades')::bigint AS b FROM aoe_condition_trades`)).rows[0]));
      }
    } finally { srv.close(); await pg.close(); fs.rmSync(root, { recursive: true, force: true }); }
  }
}
if (require.main === module) void main(process.argv.slice(2)).catch((e) => { console.error(e); process.exit(1); });
