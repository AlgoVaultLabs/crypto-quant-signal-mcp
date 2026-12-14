// AOE-CONDITION-NIGHTLY-W1 (T12) — the fixture world the incremental scorer and its oracle (registry-live.ts liveRun)
// are run against, night by night. Synthetic only: no real price, no outcome, nothing here is a figure.
//
// Three coins (BINANCE AAA long calls and BBB short calls in December 2026, BYBIT CCC long calls 15 Jan – 12 Feb 2027),
// each a seeded 1 m path fixed in ABSOLUTE time, so any load window reads the same minutes. The venues publish as the
// real ones do: a Binance daily file six hours after its day, a Binance funding month two days after it ends (or late,
// for one case), Bybit bars and settlements live. Both runs read the same world through their own seams: the oracle
// through T6's `liveArchiveSource` io, the incremental scorer through nightly-archive.ts (a fake Bybit REST and clock).
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CoinData } from '../../../src/scripts/expectancy/bench/bench-archive.js';
import { localPath } from '../../../src/scripts/expectancy/bench/bench-archive.js';
import type { Registered } from '../../../src/scripts/expectancy/bench/bench-spec.js';
import type { Clock, GetJson } from '../../../src/scripts/expectancy/registry/nightly-archive.js';
import type { ArchiveIo } from '../../../src/scripts/expectancy/registry/registry-archive.js';
import type { LiveRow } from '../../../src/scripts/expectancy/registry/registry-live.js';
import { FLOORS, conditionOf, incumbentOf } from '../../../src/scripts/expectancy/registry/registry-spec.js';
import { syntheticCoin } from '../expectancy-ceiling/synthetic-coin.js';
import { DAY, HOUR, MIN, gridInstants } from './fixtures.js';

export const ORIGIN = Date.UTC(2026, 10, 15), END = Date.UTC(2027, 1, 20);
/** The nights: 10:15Z on 10–13 February 2027 (after the date seal; December's calls are > 62 days old by then). */
export const NIGHTS = [0, 1, 2, 3].map((k) => Date.UTC(2027, 1, 10 + k, 10, 15));
const SYM: Record<string, string> = { AAA: 'AAAUSDT', BBB: 'BBBUSDT', CCC: 'CCCUSDT' };
const COIN_OF_SYM: Record<string, string> = Object.fromEntries(Object.entries(SYM).map(([c, s]) => [s, c]));
export const COINS: Record<string, CoinData> = {
  AAA: syntheticCoin({ coin: 'AAA', seed: 71, fromMs: ORIGIN, toMs: END, venue: 'BINANCE' }),
  BBB: syntheticCoin({ coin: 'BBB', seed: 72, fromMs: ORIGIN, toMs: END, venue: 'BINANCE' }),
  CCC: syntheticCoin({ coin: 'CCC', seed: 73, fromMs: ORIGIN, toMs: END, venue: 'BYBIT' }),
};

export const R: Registered = {
  path: 'audits/fixture.md', m: 2, seed: 'T12-NIGHTLY-FX', B: 60, minNEff: 1, minDays: 20, rhoK: 1,
  windows: { corpusFromMs: 0, tDiagEndMs: 0, rhoFromMs: 0, rhoEndMs: 0 },
  slippagePct: { BINANCE: 0.05, BYBIT: 0.05 }, skeletonSha: '', deltaR: 50, underpowered: [], rhoSha256: '', inputs: {},
};
export const RHO = Object.fromEntries(['S2@0.5h', 'S2@4h', 'S2@72h'].flatMap((b) => ['long', 'short'].map((s) => [`${s}|${b}`, { upper: 0 }])));

export const C = {
  aLong: incumbentOf('BINANCE', '5m', 'long', 'S2@0.5h'),
  aLong4h: incumbentOf('BINANCE', '5m', 'long', 'S2@4h'),
  bShort: incumbentOf('BINANCE', '5m', 'short', 'S2@0.5h'),
  cLong: incumbentOf('BYBIT', '5m', 'long', 'S2@0.5h'),
  cLong72: incumbentOf('BYBIT', '5m', 'long', 'S2@72h'),
};
const cl = C.cLong;
/** A challenger sharing the BYBIT incumbent's group (same traded side and bracket) with a higher floor; and a regime
 *  filter, sealed until 2027-06-16. */
export const CH = {
  cFloor: conditionOf(cl.scope, { ...cl.dials, floor: FLOORS[2] }, 'challenger', cl.id),
  aRegime: conditionOf(C.aLong.scope, { ...C.aLong.dials, regime: 'TRENDING_UP' }, 'challenger', C.aLong.id),
};
export const CONDITIONS = [C.aLong, C.aLong4h, C.bShort, C.cLong, C.cLong72, CH.cFloor, CH.aRegime];

export interface WorldOpts { era?: boolean; lateMonth?: boolean; fail?: { coin: string; nightMs: number }; /** Bybit's REST publishes a settlement this long after it. */ fundingLateMs?: number }
/** The emitted arm. verdict_rule_version alternates 2 and 3 on CCC under one rule_config_id (a row stamp, one era);
 *  `era`: from 2027-02-08T12:00Z the rows carry a new rule_config_id. */
export function worldRows(o: WorldOpts = {}): LiveRow[] {
  const cfg = (t: number): string => (o.era && t >= Date.UTC(2027, 1, 8, 12) ? 'cfgB' : 'cfgA');
  const out: LiveRow[] = [];
  let id = 1;
  const put = (ts: readonly number[], f: (t: number, i: number) => Omit<LiveRow, 'id' | 'createdAt' | 'ruleConfigId'>): void => {
    ts.forEach((t, i) => out.push({ id: id++, createdAt: Math.floor(t / 1000), ruleConfigId: cfg(t), ...f(t, i) }));
  };
  put(gridInstants(Date.UTC(2026, 11, 6), Date.UTC(2026, 11, 29), 240, 7), (_t, i) => ({ coin: 'AAA', signal: 'BUY', confidence: 55 + (i % 4) * 5, timeframe: '5m', exchange: 'BINANCE', regime: i % 2 ? 'TRENDING_UP' : 'RANGING', verdictRuleVersion: 2 }));
  put(gridInstants(Date.UTC(2026, 11, 8), Date.UTC(2026, 11, 10), 480, 17), () => ({ coin: 'BBB', signal: 'SELL', confidence: 70, timeframe: '5m', exchange: 'BINANCE', regime: null, verdictRuleVersion: 2 }));
  put(gridInstants(Date.UTC(2026, 11, 7), Date.UTC(2026, 11, 8), 240, 11), () => ({ coin: 'AAA', signal: 'HOLD', confidence: 60, timeframe: '5m', exchange: 'BINANCE', regime: null, verdictRuleVersion: 2 }));
  put(gridInstants(Date.UTC(2027, 0, 15), Date.UTC(2027, 1, 13), 180, 4), (_t, i) => ({ coin: 'CCC', signal: 'BUY', confidence: 55 + (i % 5) * 4, timeframe: '5m', exchange: 'BYBIT', regime: null, verdictRuleVersion: 2 + (i % 2) }));
  put(gridInstants(Date.UTC(2027, 1, 2), Date.UTC(2027, 1, 3), 360, 9), () => ({ coin: 'CCC', signal: 'BUY', confidence: 60, timeframe: '1h', exchange: 'OKX', regime: null, verdictRuleVersion: 2 }));
  return out.sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
}
/** The rows a night sees (created by then), in pages of `page` rows. */
export const rowsAt = (rows: readonly LiveRow[], nowMs: number): LiveRow[] => rows.filter((r) => r.createdAt * 1000 <= nowMs);
export async function* pagesOf(rows: readonly LiveRow[], page = 17): AsyncIterable<readonly LiveRow[]> { for (let i = 0; i < rows.length; i += page) yield rows.slice(i, i + page); }

const zipOf = (name: string, data: Buffer): Buffer => {
  const n = Buffer.from(name);
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(n.length, 28);
  const eo = Buffer.alloc(22);
  eo.writeUInt32LE(0x06054b50, 0); eo.writeUInt16LE(1, 8); eo.writeUInt16LE(1, 10); eo.writeUInt32LE(46 + n.length, 12); eo.writeUInt32LE(30 + n.length + data.length, 16);
  return Buffer.concat([lh, n, data, cd, n, eo]);
};
const nextMonth = (ms: number): number => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); };
const failing = (o: WorldOpts, coin: string, nightMs: number): boolean => o.fail !== undefined && o.fail.coin === coin && o.fail.nightMs === nightMs;

/** Binance's archive as one night sees it (bench-fetch.ts `fetchOne`'s contract), counting what it is asked. */
export function binanceAt(nightMs: number, o: WorldOpts, asked: string[] = []): ArchiveIo['fetchOne'] {
  return (async (root: string, kind: string, sym: string, period: string) => {
    const coin = COIN_OF_SYM[sym], cd = COINS[coin];
    if (cd === undefined || cd.venue !== 'BINANCE') return 'absent';
    const f = localPath(root, kind as never, sym, period);
    if (existsSync(f)) return 'cached';
    asked.push(`${kind}|${sym}|${period}`);
    if (failing(o, coin, nightMs)) return 'failed';
    if (kind === 'klines-1m-daily') {
      const d0 = Date.parse(`${period}T00:00:00Z`);
      if (d0 < ORIGIN || d0 + DAY > END || d0 + DAY + 6 * HOUR > nightMs) return 'absent';
      const rows: string[] = [];
      for (let t = d0; t < d0 + DAY; t += MIN) { const i = (t - ORIGIN) / MIN; rows.push(`${t},${cd.grid.O[i]},${cd.grid.H[i]},${cd.grid.L[i]},${cd.grid.C[i]},${cd.grid.V[i]}`); }
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, zipOf('k.csv', Buffer.from(`open_time,open,high,low,close,volume\n${rows.join('\n')}\n`)));
      writeFileSync(`${f}.CHECKSUM`, 'x');
      return 'fetched';
    }
    if (kind === 'funding') {
      const m0 = Date.parse(`${period}-01T00:00:00Z`), m1 = nextMonth(m0);
      const late = o.lateMonth === true && m0 === Date.UTC(2026, 11, 1);
      if (m0 < ORIGIN - 31 * DAY || (late ? nightMs < NIGHTS[1] : m1 + 2 * DAY > nightMs)) return 'absent';
      const rows: string[] = [];
      for (let k = 0; k < cd.funding.ms.length; k++) if (cd.funding.ms[k] >= m0 && cd.funding.ms[k] < m1) rows.push(`${cd.funding.ms[k]},8,${cd.funding.rate[k]}`);
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, zipOf('f.csv', Buffer.from(`calc_time,funding_interval_hours,last_funding_rate\n${rows.join('\n')}\n`)));
      writeFileSync(`${f}.CHECKSUM`, 'x');
      return 'fetched';
    }
    return 'absent';
  }) as ArchiveIo['fetchOne'];
}

const klineRow = (cd: CoinData, t: number): string[] => { const i = (t - ORIGIN) / MIN; return [String(t), String(cd.grid.O[i]), String(cd.grid.H[i]), String(cd.grid.L[i]), String(cd.grid.C[i]), String(cd.grid.V[i])]; };
/** The oracle's Bybit month (bench-bybit.ts `fetchBybitMonth`'s rows): every bar to the current one, settled funding. */
export function bybitMonthAt(nightMs: number, o: WorldOpts): ArchiveIo['fetchBybitMonth'] {
  return async (kind, sym, mm) => {
    const coin = COIN_OF_SYM[sym], cd = COINS[coin];
    if (failing(o, coin, nightMs)) throw new Error(`bybit 503 after 6 retries: ${sym}`);
    if (cd === undefined || cd.venue !== 'BYBIT') return [];
    const out: string[][] = [], hi = Math.min(nextMonth(mm), Math.floor(nightMs / MIN) * MIN + MIN, END);
    if (kind === 'kline') for (let t = Math.max(mm, ORIGIN); t < hi; t += MIN) out.push(klineRow(cd, t));
    if (kind === 'funding') for (let k = 0; k < cd.funding.ms.length; k++) { const t = cd.funding.ms[k]; if (t >= mm && t < nextMonth(mm) && t <= nightMs) out.push([String(t), String(cd.funding.rate[k])]); }
    return out;
  };
}

/** A fake clock: `sleep` advances it. */
export function fakeClock(nowMs: number): Clock & { set(ms: number): void; slept: number } {
  const c = { t: nowMs, slept: 0, now: () => c.t, sleep: async (ms: number) => { c.t += ms; c.slept += ms; }, set: (ms: number) => { c.t = ms; } };
  return c;
}
/** Bybit's public REST over the same world, to the clock's minute: kline pages newest first, funding history. */
export function bybitRestAt(clock: Clock, o: WorldOpts & { nightMs: number }, asked: string[] = []): GetJson {
  return async (url) => {
    const u = new URL(url), q = (k: string): number => Number(u.searchParams.get(k));
    const sym = u.searchParams.get('symbol')!, coin = COIN_OF_SYM[sym], cd = COINS[coin];
    asked.push(`${u.pathname}|${sym}|${u.searchParams.get('start') ?? u.searchParams.get('startTime')}|${u.searchParams.get('end') ?? u.searchParams.get('endTime')}`);
    if (failing(o, coin, o.nightMs)) return { status: 503, text: '' };
    const now = clock.now(), list: unknown[] = [];
    if (cd !== undefined && u.pathname === '/v5/market/kline') {
      const top = Math.min(q('end'), Math.floor(now / MIN) * MIN, END - MIN);
      for (let t = Math.floor(top / MIN) * MIN; t >= Math.max(q('start'), ORIGIN) && list.length < q('limit'); t -= MIN) list.push([...klineRow(cd, t), '0']);
    } else if (cd !== undefined && u.pathname === '/v5/market/funding/history') {
      for (let k = cd.funding.ms.length - 1; k >= 0 && list.length < q('limit'); k--) {
        const t = cd.funding.ms[k];
        if (t >= q('startTime') && t <= q('endTime') && t + (o.fundingLateMs ?? 0) <= now) list.push({ symbol: sym, fundingRate: String(cd.funding.rate[k]), fundingRateTimestamp: String(t) });
      }
    }
    return { status: 200, text: JSON.stringify({ retCode: 0, retMsg: 'OK', result: { list } }) };
  };
}
