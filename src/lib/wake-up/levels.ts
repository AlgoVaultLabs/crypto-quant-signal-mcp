/**
 * levels.ts — WAKE-UP-W1. What the Wake-Up rules read, worked out from closed candles and settled funding: the
 * nearest zones, the last swing high and low, the Bollinger bands, the candle shapes, and funding per hour.
 *
 * Every read answers `{ ok: true, asOf, … }` or `{ ok: false, why }`. `asOf` is the close of the last candle (or the
 * hour of the last settlement) it used, so the evaluator can tell a fresh read from a stale or a future one. Input
 * that is missing, too short or has a hole says so; it never turns into a level.
 *
 * It knows no form and judges nothing: whether a close is beyond a level is rules.ts's to say.
 *
 * PURE: candles and settlements in, no clock. Callers pass CLOSED candles only, ascending by open time.
 */
import type { Candle } from '../../types.js';
import { bollingerBands } from '../indicators.js';
import { SR_ZONES_PARAMS } from '../sr-zones/params.js';
import { priceLevelStep } from '../sr-zones/rounding.js';
import { serveSrZonesFrame } from '../sr-zones/served.js';
import { computeSrZones } from '../sr-zones/zones.js';

const MIN = 60_000;
const HOUR = 60 * MIN;

/** The candles and charts on offer, each with its length. All of them open on a UTC multiple of that length. */
export const CHART_MS = Object.freeze({
  '1m': MIN, '3m': 3 * MIN, '5m': 5 * MIN, '15m': 15 * MIN, '30m': 30 * MIN,
  '1h': HOUR, '2h': 2 * HOUR, '4h': 4 * HOUR, '8h': 8 * HOUR, '12h': 12 * HOUR, '1d': 24 * HOUR,
});
export type Chart = keyof typeof CHART_MS;

/** The most closed chart candles a level is read from; what `get_support_resistance_zones` reads. */
export const CHART_BARS = SR_ZONES_PARAMS.historyBars;
/** A swing is the extreme of this many candles on each side of it. */
const SWING_SIDE = 3;
const BAND_CLOSES = 20;
const BAND_WIDTH = 2;
/** A judged candle's volume is compared with this many candles before it. */
const VOLUME_BARS = 20;
/** How many candles one look reads: the judged one and those before it. */
export const CANDLE_BARS = VOLUME_BARS + 1;
/** The fewest settlements an average may rest on. */
const FUNDING_MIN = 14;
/** The longest wait between two settlements on the exchanges on offer, in hours. */
export const FUNDING_MAX_HOURS = 8;

export type Unreadable = 'missing' | 'too_short' | 'gap' | 'bad_value' | 'no_movement';
export type Read<T> = ({ ok: true; asOf: number } & T) | { ok: false; why: Unreadable };

const no = (why: Unreadable): { ok: false; why: Unreadable } => ({ ok: false, why });

/**
 * a ≥ b, where a value exactly at the threshold counts: sums and products of decimals land a hair beside it, and the
 * hair is not a fact about the market. Prices against served levels need no such care: both are exact decimals.
 */
export function atLeast(a: number, b: number): boolean {
  return a >= b - 1e-9 * Math.max(Math.abs(a), Math.abs(b));
}

/**
 * The close of the newest chart candle that was already known when the candle closing at `at` was still open. A chart
 * candle that closes at the same instant is not: its levels are drawn around the very price being judged, so a break
 * in its last minutes would vanish. Its levels hold from the next close on.
 */
export function lastChartClose(at: number, chartMs: number): number {
  return Math.floor((at - 1) / chartMs) * chartMs;
}

const real = (c: Candle): boolean =>
  [c.open, c.high, c.low, c.close].every((x) => Number.isFinite(x) && x > 0)
  && c.high >= Math.max(c.open, c.close) && c.low <= Math.min(c.open, c.close)
  && Number.isFinite(c.volume) && c.volume >= 0;

/** The last `take` candles (fewer when fewer exist, but at least `need`), in one unbroken run of real candles. */
function tail(candles: readonly Candle[], stepMs: number, need: number, take: number): { ok: true; cs: Candle[]; asOf: number } | { ok: false; why: Unreadable } {
  if (candles.length === 0) return no('missing');
  if (candles.length < need) return no('too_short');
  const cs = candles.slice(-take);
  for (let i = 0; i < cs.length; i++) {
    if (!real(cs[i])) return no('bad_value');
    if (i > 0 && cs[i].time - cs[i - 1].time !== stepMs) return no('gap');
  }
  return { ok: true, cs, asOf: cs[cs.length - 1].time + stepMs };
}

export type CandleRead = Read<{
  candle: Candle;
  previous: Candle;
  /** The candle's volume ÷ the mean of the 20 before it; null when those 20 never traded. */
  volume_vs_20: number | null;
}>;

/** The judged candle and the one before it. */
export function readCandles(candles: readonly Candle[], stepMs: number): CandleRead {
  const t = tail(candles, stepMs, CANDLE_BARS, CANDLE_BARS);
  if (!t.ok) return t;
  const candle = t.cs[VOLUME_BARS];
  const mean = t.cs.slice(0, VOLUME_BARS).reduce((a, c) => a + c.volume, 0) / VOLUME_BARS;
  return {
    ok: true, asOf: t.asOf, candle, previous: t.cs[VOLUME_BARS - 1],
    volume_vs_20: mean > 0 ? Math.round((candle.volume / mean) * 100) / 100 : null,
  };
}

/** A zone as a rule uses it. */
export interface ZoneLevel {
  /** The side and the computed far edge at 5 significant digits: the same zone keeps its name when it is redrawn. */
  id: string;
  /** The edges `get_support_resistance_zones` serves. */
  low: number;
  high: number;
  tests_30: number;
  /** Open time of the newest candle that formed it. */
  newest: number;
}
export type ZonesRead = Read<{ resistance: ZoneLevel | null; support: ZoneLevel | null }>;

/** The nearest zone on each side, as `get_support_resistance_zones` serves them, priced at the last chart close. */
export function readZones(chart: readonly Candle[], stepMs: number, tick: number | null): ZonesRead {
  const t = tail(chart, stepMs, SR_ZONES_PARAMS.minClosedBars, CHART_BARS);
  if (!t.ok) return t;
  const price = t.cs[t.cs.length - 1].close;
  const zones = computeSrZones(t.cs, t.cs.length - 1, price);
  if (!zones.ok) return no('no_movement'); // the only refusal left: the window is long enough
  const served = serveSrZonesFrame(zones.frame, price, priceLevelStep(price, tick));
  const nearest = (side: 'resistance' | 'support'): ZoneLevel | null => {
    const z = zones.frame[side][0];
    if (!z) return null;
    const s = served[side][0];
    const far = side === 'resistance' ? z.high : z.low;
    return { id: `${side}:${far.toPrecision(5)}`, low: s.low, high: s.high, tests_30: s.tests_30, newest: Date.parse(z.formed_to) };
  };
  return { ok: true, asOf: t.asOf, resistance: nearest('resistance'), support: nearest('support') };
}

/** A confirmed swing: its price and the open time of its candle, which is its name. */
export interface Swing {
  price: number;
  at: number;
}
export type SwingsRead = Read<{ high: Swing; low: Swing }>;

/** The newest swing high and swing low whose 3 following candles have closed. Ties are nobody's extreme. */
export function readSwings(chart: readonly Candle[], stepMs: number): SwingsRead {
  if (chart.length === 0) return no('missing');
  const cs = chart.slice(-CHART_BARS);
  let high: Swing | null = null;
  let low: Swing | null = null;
  // Back from the newest candle only as far as both swings need, so a hole behind them costs nothing.
  for (let i = cs.length - 1; i >= 0 && !(high && low); i--) {
    if (!real(cs[i])) return no('bad_value');
    if (i < cs.length - 1 && cs[i + 1].time - cs[i].time !== stepMs) return no('gap');
    const mid = i + SWING_SIDE; // its left side is complete once candle i is read
    if (mid + SWING_SIDE > cs.length - 1) continue;
    const others = [...cs.slice(i, mid), ...cs.slice(mid + 1, mid + SWING_SIDE + 1)];
    if (!high && others.every((c) => c.high < cs[mid].high)) high = { price: cs[mid].high, at: cs[mid].time };
    if (!low && others.every((c) => c.low > cs[mid].low)) low = { price: cs[mid].low, at: cs[mid].time };
  }
  if (!high || !low) return no('too_short');
  return { ok: true, asOf: cs[cs.length - 1].time + stepMs, high, low };
}

export type BandsRead = Read<{ upper: number; lower: number }>;

/** The Bollinger bands of the last 20 chart closes. */
export function readBands(chart: readonly Candle[], stepMs: number): BandsRead {
  const t = tail(chart, stepMs, BAND_CLOSES, BAND_CLOSES);
  if (!t.ok) return t;
  const b = bollingerBands(t.cs.map((c) => c.close), BAND_CLOSES, BAND_WIDTH);
  return b === null ? no('too_short') : { ok: true, asOf: t.asOf, upper: b.upper, lower: b.lower };
}

export interface CandleShapes {
  bullish: 'bullish_engulfing' | 'hammer' | null;
  bearish: 'bearish_engulfing' | 'shooting_star' | null;
}

/** The reversal shapes a candle forms with the one before it. */
export function candleShapes(previous: Candle, c: Candle): CandleShapes {
  const body = Math.abs(c.close - c.open);
  const before = Math.abs(previous.close - previous.open);
  const range = c.high - c.low;
  const upper = c.high - Math.max(c.open, c.close);
  const lower = Math.min(c.open, c.close) - c.low;
  const engulfs = !atLeast(before, body)
    && Math.max(c.open, c.close) >= Math.max(previous.open, previous.close)
    && Math.min(c.open, c.close) <= Math.min(previous.open, previous.close);
  const pin = (long: number, short: number): boolean =>
    range > 0 && atLeast(long, 2 * body) && atLeast(long, 0.55 * range) && atLeast(0.25 * range, short);
  const rose = c.close > c.open;
  const fell = c.close < c.open;
  return {
    bullish: engulfs && rose && previous.close < previous.open ? 'bullish_engulfing' : pin(lower, upper) ? 'hammer' : null,
    bearish: engulfs && fell && previous.close > previous.open ? 'bearish_engulfing' : pin(upper, lower) ? 'shooting_star' : null,
  };
}

/** One settled funding rate as an exchange reports it: a fraction for the whole wait since the settlement before. */
export interface Settlement {
  time: number;
  fundingRate: number;
}
/** A settled rate per hour, at the hour it settled. */
export interface HourlyRate {
  at: number;
  rate: number;
}
export type FundingRead = Read<{ rates: HourlyRate[] }>;

/** The hour a settlement belongs to. Exchanges stamp some of them milliseconds late. */
export const hourOf = (ms: number): number => Math.round(ms / HOUR) * HOUR;

/**
 * Settled rates per hour, ascending. Each is divided by the hours since the settlement before it, so the oldest only
 * dates the next one. A wait that no exchange on offer has, or that is longer than the waits around it, is a missing
 * settlement: dividing by it would halve a rate. At the newest settlement a longer wait can also be the exchange
 * slowing down; the next settlement tells the two apart, and until then it is a gap.
 */
export function readFunding(settlements: readonly Settlement[]): FundingRead {
  if (settlements.length === 0) return no('missing');
  if (settlements.length < 2) return no('too_short');
  const at = settlements.map((s) => hourOf(s.time));
  const hours = at.slice(1).map((t, i) => (t - at[i]) / HOUR);
  if (settlements.some((s) => !Number.isFinite(s.fundingRate) || !Number.isFinite(s.time)) || hours.some((h) => h < 1)) return no('bad_value');
  for (let i = 0; i < hours.length; i++) {
    if (hours[i] > FUNDING_MAX_HOURS) return no('gap');
    if (i > 0 && hours[i] > hours[i - 1] && (i === hours.length - 1 || hours[i + 1] < hours[i])) return no('gap');
  }
  return { ok: true, asOf: at[at.length - 1], rates: hours.map((h, i) => ({ at: at[i + 1], rate: settlements[i + 1].fundingRate / h })) };
}

/**
 * The average of the rates settled in the `days` before rate `i`, that rate left out; null with fewer than 14. It can
 * only average what it is given: pass the whole span, or the average is of less.
 */
export function averageBefore(rates: readonly HourlyRate[], i: number, days: number): number | null {
  const from = rates[i].at - days * 24 * HOUR;
  const past = rates.slice(0, i).filter((r) => r.at >= from);
  return past.length < FUNDING_MIN ? null : past.reduce((a, r) => a + r.rate, 0) / past.length;
}
