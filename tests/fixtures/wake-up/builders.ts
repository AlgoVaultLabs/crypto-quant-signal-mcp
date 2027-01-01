/**
 * WAKE-UP-W1 test builders: synthetic candles, settlements and level reads. Nothing here is measured market data.
 */
import type { Candle } from '../../../src/types.js';
import type { Settlement } from '../../../src/lib/wake-up/levels.js';

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
/** 04:00 UTC on a synthetic day: a 5m, a 15m, a 1h and a 4h candle all close here. */
export const FOUR = Date.UTC(2026, 2, 10, 4);

/** A candle from its body; high and low default to the body's edges. */
export const bar = (time: number, open: number, close: number, more: Partial<Candle> = {}): Candle =>
  ({ time, open, close, high: Math.max(open, close), low: Math.min(open, close), volume: 10, ...more });

/** `n` flat candles at `price` whose last one closes at `at`, then `last` merged over the final candle. */
export function closedAt(at: number, stepMs: number, price: number, last: Partial<Candle> = {}, n = 21, previous: Partial<Candle> = {}): Candle[] {
  const out = Array.from({ length: n }, (_, i) => bar(at - (n - i) * stepMs, price, price));
  const fit = (c: Candle, over: Partial<Candle>): Candle => {
    const m = { ...c, ...over };
    return { ...m, high: over.high ?? Math.max(m.open, m.close), low: over.low ?? Math.min(m.open, m.close) };
  };
  if (n > 1) out[n - 2] = fit(out[n - 2], previous);
  out[n - 1] = fit(out[n - 1], last);
  return out;
}

/** A seeded random walk (mulberry32): `n` contiguous candles from `t0`, prices on `tick`. */
export function walk(seed: number, t0: number, stepMs: number, n: number, opts: { start?: number; tick?: number; vol?: number } = {}): Candle[] {
  const { start = 100, tick = 0.01, vol = 0.004 } = opts;
  let s = seed >>> 0;
  const rnd = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const decimals = Math.max(0, Math.round(-Math.log10(tick)));
  const snap = (x: number): number => Number((Math.max(1, Math.round(x / tick)) * tick).toFixed(decimals));
  const out: Candle[] = [];
  let price = start;
  for (let i = 0; i < n; i++) {
    const open = snap(price);
    price = price * (1 + (rnd() + rnd() + rnd() - 1.5) * vol * 2);
    const close = snap(price);
    out.push({
      time: t0 + i * stepMs, open, close,
      high: snap(Math.max(open, close) * (1 + rnd() * vol)),
      low: snap(Math.min(open, close) * (1 - rnd() * vol)),
      volume: 5 + Math.floor(rnd() * 100),
    });
  }
  return out;
}

/** Candles of `k` steps built from contiguous finer ones that start on a multiple of the coarser step. */
export function grouped(fine: readonly Candle[], k: number): Candle[] {
  const out: Candle[] = [];
  for (let i = 0; i + k <= fine.length; i += k) {
    const g = fine.slice(i, i + k);
    out.push({
      time: g[0].time, open: g[0].open, close: g[k - 1].close,
      high: Math.max(...g.map((c) => c.high)), low: Math.min(...g.map((c) => c.low)),
      volume: g.reduce((a, c) => a + c.volume, 0),
    });
  }
  return out;
}

/** Settlements every `everyH` hours ending at `at`: the rates given, oldest first. */
export const settled = (at: number, everyH: number, rates: readonly number[]): Settlement[] =>
  rates.map((fundingRate, i) => ({ time: at - (rates.length - 1 - i) * everyH * HOUR, fundingRate }));
