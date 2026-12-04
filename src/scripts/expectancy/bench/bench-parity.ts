// expectancy/bench/bench-parity.ts — AOE-EXPECTANCY-BENCH-W1 AC1.3: the archive-built inputs at t against the inputs the
// venue's REST API returns for the same t, through the pinned Binance adapter (src/lib/adapters/binance.ts, import only).
//
// REST at a past t: the tf klines from t − 100·I (`getCandles`; bars that closed by t), the bar in progress rebuilt from
// the 1 m klines of [its open, t), the settled funding (`getFundingHistory`), the 1 m open at t − 24 h, and the open
// interest from `/futures/data/openInterestHist` (5 min), the venue's REST history PROCEDURE §4e names — the adapter has
// no method for it, so it is the one raw request here. The live path's running funding estimate
// (premiumIndex.lastFundingRate) and its rolling 24 h ticker open have no history on either side: R0 names them.
import crypto from 'node:crypto';
import type { Candle } from '../../../types.js';
import { BinanceAdapter, toBinanceSymbol } from '../../../lib/adapters/binance.js';
import { intervalMsFor } from '../../../lib/candle-guard.js';
import { TRADE_CALL_CANDLE_COUNT } from '../../../lib/serving-windows.js';
import { FUNDING_ANNUALIZATION, FUNDING_MAX_AGE_MS, OI_MAX_AGE_MS, type DecisionInputs } from './bench-window.js';

export const PARITY_FIELDS = ['closedCandles.ohlc', 'closedCandles.volume', 'formingBar.ohlc', 'formingBar.volume', 'fundingRate', 'fundingRateAnnualized', 'openInterest', 'prevDayPx', 'fundingZScore'] as const;
export type ParityField = (typeof PARITY_FIELDS)[number];

/** What a parity record keeps of one side's inputs: small, and enough to compare every field. */
export interface InputDigest {
  closedCount: number;
  /** sha256 of the closed bars' [time, open, high, low, close] in order: prices compared exactly. */
  closedOhlcSha: string;
  closedVolumes: number[];
  forming: Candle | null;
  fundingRate: number; fundingRateAnnualized: number; openInterest: number; prevDayPx: number; fundingZScore: number | null;
}

export interface ParityRecord {
  coin: string; timeframe: string; nowMs: number;
  archive: InputDigest; rest: InputDigest;
  differs: ParityField[];
  /** For each differing field, the value the bench uses (the archive side's). */
  benchUses: Partial<Record<ParityField, unknown>>;
}

/** Volumes are sums of 1 m decimals on the archive side: equal within this relative tolerance, prices exactly. */
export const VOLUME_REL_TOL = 1e-9;
const volEq = (a: number, b: number): boolean => a === b || Math.abs(a - b) <= VOLUME_REL_TOL * Math.max(Math.abs(a), Math.abs(b));

export function digestOf(d: DecisionInputs): InputDigest {
  const iv = intervalMsFor(d.timeframe) ?? 3_600_000;
  const closed = d.candles.filter((c) => c.time + iv <= d.nowMs);
  const last = d.candles[d.candles.length - 1];
  const forming = last && last.time + iv > d.nowMs ? { ...last } : null;
  return {
    closedCount: closed.length,
    closedOhlcSha: crypto.createHash('sha256').update(JSON.stringify(closed.map((c) => [c.time, c.open, c.high, c.low, c.close]))).digest('hex'),
    closedVolumes: closed.map((c) => c.volume),
    forming,
    fundingRate: d.fundingRate, fundingRateAnnualized: d.fundingRateAnnualized, openInterest: d.openInterest, prevDayPx: d.prevDayPx, fundingZScore: d.fundingZScore,
  };
}

/** The fields on which two digests differ (prices exact, volumes within VOLUME_REL_TOL). */
export function compareInputs(a: InputDigest, b: InputDigest): ParityField[] {
  const out: ParityField[] = [];
  if (a.closedCount !== b.closedCount || a.closedOhlcSha !== b.closedOhlcSha) out.push('closedCandles.ohlc');
  if (a.closedVolumes.length !== b.closedVolumes.length || a.closedVolumes.some((v, i) => !volEq(v, b.closedVolumes[i]))) out.push('closedCandles.volume');
  const fa = a.forming, fb = b.forming;
  if ((fa === null) !== (fb === null) || (fa && fb && (fa.time !== fb.time || fa.open !== fb.open || fa.high !== fb.high || fa.low !== fb.low || fa.close !== fb.close))) out.push('formingBar.ohlc');
  if (fa && fb && !volEq(fa.volume, fb.volume)) out.push('formingBar.volume');
  for (const k of ['fundingRate', 'fundingRateAnnualized', 'openInterest', 'prevDayPx', 'fundingZScore'] as const) if (a[k] !== b[k]) out.push(k);
  return out;
}

async function openInterestAt(coin: string, nowMs: number): Promise<number> {
  const u = new URL('https://fapi.binance.com/futures/data/openInterestHist');
  u.searchParams.set('symbol', toBinanceSymbol(coin));
  u.searchParams.set('period', '5m');
  u.searchParams.set('startTime', String(nowMs - OI_MAX_AGE_MS));
  u.searchParams.set('endTime', String(nowMs));
  u.searchParams.set('limit', '30');
  const r = await fetch(u);
  if (!r.ok) throw new Error(`openInterestHist ${r.status}`);
  const rows = (await r.json()) as Array<{ sumOpenInterest: string; timestamp: number }>;
  const ok = rows.filter((x) => x.timestamp <= nowMs).sort((x, y) => x.timestamp - y.timestamp);
  return ok.length === 0 ? 0 : Number(ok[ok.length - 1].sumOpenInterest);
}

/** The REST-built inputs at a past instant t (minute-aligned), through the pinned adapter. */
export async function restInputsAt(coin: string, timeframe: string, nowMs: number): Promise<DecisionInputs> {
  const a = new BinanceAdapter();
  const iv = intervalMsFor(timeframe);
  if (iv === null) throw new Error(`no interval for ${timeframe}`);
  const raw = await a.getCandles(coin, timeframe, nowMs - TRADE_CALL_CANDLE_COUNT * iv);
  // The live call lands seconds into minute nowMs, so its startTime excludes a bar opening exactly 100·I before it.
  const candles: Candle[] = raw.filter((c) => c.time > nowMs - TRADE_CALL_CANDLE_COUNT * iv && c.time + iv <= nowMs).sort((x, y) => x.time - y.time);
  const formingOpen = Math.floor(nowMs / iv) * iv;
  if (formingOpen < nowMs) {
    const ones = (await a.getCandles(coin, '1m', formingOpen)).filter((c) => c.time < nowMs).sort((x, y) => x.time - y.time);
    if (ones.length > 0) {
      candles.push({
        open: ones[0].open, high: Math.max(...ones.map((c) => c.high)), low: Math.min(...ones.map((c) => c.low)),
        close: ones[ones.length - 1].close, volume: ones.reduce((s, c) => s + c.volume, 0), time: formingOpen,
      });
    }
  }
  const fh = (await a.getFundingHistory(coin, nowMs - FUNDING_MAX_AGE_MS)).filter((f) => f.time <= nowMs).sort((x, y) => x.time - y.time);
  const fundingRate = fh.length > 0 && nowMs - fh[fh.length - 1].time <= FUNDING_MAX_AGE_MS ? fh[fh.length - 1].fundingRate : 0;
  const day = await a.getCandles(coin, '1m', nowMs - 86_400_000);
  const prevDayPx = day.length > 0 && day[0].time === nowMs - 86_400_000 ? day[0].open : 0;
  return {
    coin, timeframe, nowMs, candles, fundingRate, fundingRateAnnualized: fundingRate * FUNDING_ANNUALIZATION,
    openInterest: await openInterestAt(coin, nowMs), prevDayPx, fundingZScore: null,
  };
}
