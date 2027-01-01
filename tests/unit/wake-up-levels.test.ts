/**
 * WAKE-UP-W1 CH1 — levels.ts: candles and settlements in, what the rules read out.
 */
import { describe, expect, it } from 'vitest';
import type { Candle } from '../../src/types.js';
import { bollingerBands } from '../../src/lib/indicators.js';
import { intervalMsFor } from '../../src/lib/candle-guard.js';
import { computeSrZones } from '../../src/lib/sr-zones/zones.js';
import { serveSrZonesFrame } from '../../src/lib/sr-zones/served.js';
import { priceLevelStep } from '../../src/lib/sr-zones/rounding.js';
import {
  CHART_BARS, CHART_MS, atLeast, averageBefore, candleShapes, lastChartClose, readBands, readCandles, readFunding, readSwings, readZones,
} from '../../src/lib/wake-up/levels.js';
import { DAY, FOUR, HOUR, MIN, bar, closedAt, settled, walk } from '../fixtures/wake-up/builders.js';

const H4 = 4 * HOUR;
const T0 = Date.UTC(2026, 0, 1);
const without = (cs: readonly Candle[], i: number): Candle[] => cs.filter((_, k) => k !== i);
/** The read, or the reason it gave, for short assertions. */
const why = (r: { ok: boolean; why?: string }): string => (r.ok ? 'ok' : r.why!);

describe('time: which chart candle a close is judged by', () => {
  it('a chart candle closing at the same instant is not known yet; from the next close on it is', () => {
    expect(lastChartClose(FOUR, H4)).toBe(FOUR - H4);
    expect(lastChartClose(FOUR + 5 * MIN, H4)).toBe(FOUR);
    expect(lastChartClose(FOUR, HOUR)).toBe(FOUR - HOUR);
    expect(lastChartClose(FOUR - 5 * MIN, H4)).toBe(FOUR - H4);
    expect(lastChartClose(Date.UTC(2026, 2, 11), DAY)).toBe(Date.UTC(2026, 2, 10));
  });

  it('every chart step is the one the rest of the server uses', () => {
    for (const [tf, ms] of Object.entries(CHART_MS)) expect(ms, tf).toBe(intervalMsFor(tf));
  });
});

describe('atLeast: a value exactly at a threshold counts, whatever float noise says', () => {
  it('reaches at the edge and not one step below', () => {
    const noisy = Array.from({ length: 14 }, () => 0.0001).reduce((a, b) => a + b, 0) / 14;
    expect(2 * noisy).not.toBe(0.0002);
    expect(atLeast(0.0002, 2 * noisy)).toBe(true);
    expect(atLeast(0.000199, 2 * noisy)).toBe(false);
    expect(atLeast(5, 5)).toBe(true);
    expect(atLeast(4.999999, 5)).toBe(false);
  });
});

describe('readCandles', () => {
  it('gives the judged candle, the one before, and its volume against the 20 before it', () => {
    const cs = closedAt(FOUR, 5 * MIN, 100, { volume: 90 });
    const r = readCandles(cs, 5 * MIN);
    expect(r).toMatchObject({ ok: true, asOf: FOUR, candle: cs[20], previous: cs[19], volume_vs_20: 9 });
  });

  it('20 candles are too short; one missing inside the last 21 is a gap; one missing before them is not read', () => {
    expect(why(readCandles([], 5 * MIN))).toBe('missing');
    expect(why(readCandles(closedAt(FOUR, 5 * MIN, 100, {}, 20), 5 * MIN))).toBe('too_short');
    const long = closedAt(FOUR, 5 * MIN, 100, {}, 40);
    expect(why(readCandles(without(long, 30), 5 * MIN))).toBe('gap');
    expect(why(readCandles(without(long, 10), 5 * MIN))).toBe('ok');
  });

  it('a candle with no real numbers is refused, never read as a price', () => {
    for (const over of [{ close: NaN }, { high: Infinity }, { low: 0 }, { volume: -1 }, { high: 99, low: 98 }] as Array<Partial<Candle>>) {
      const cs = closedAt(FOUR, 5 * MIN, 100);
      cs[20] = { ...cs[20], ...over };
      expect(why(readCandles(cs, 5 * MIN)), JSON.stringify(over)).toBe('bad_value');
    }
  });

  it('20 candles without a trade leave the comparison empty, not infinite', () => {
    const cs = closedAt(FOUR, 5 * MIN, 100).map((c, i) => ({ ...c, volume: i === 20 ? 5 : 0 }));
    expect(readCandles(cs, 5 * MIN)).toMatchObject({ ok: true, volume_vs_20: null });
  });
});

describe('readZones: the zones as get_support_resistance_zones serves them', () => {
  const chart = walk(7, T0, H4, 1300);

  it('reads the last 1,000 closed candles, prices at the last close, rounds as the tool does, keeps the far edge as the name', () => {
    const r = readZones(chart, H4, 0.01);
    if (!r.ok) throw new Error(r.why);
    const window = chart.slice(-CHART_BARS);
    expect(CHART_BARS).toBe(1000);
    const price = window[window.length - 1].close;
    const c = computeSrZones(window, window.length - 1, price);
    if (!c.ok) throw new Error(c.reason);
    const served = serveSrZonesFrame(c.frame, price, priceLevelStep(price, 0.01));
    expect(r.asOf).toBe(chart[1299].time + H4);
    expect(r.resistance).toEqual({
      id: `resistance:${c.frame.resistance[0].high.toPrecision(5)}`,
      low: served.resistance[0].low, high: served.resistance[0].high, tests_30: served.resistance[0].tests_30,
      newest: Date.parse(c.frame.resistance[0].formed_to),
    });
    expect(r.support).toEqual({
      id: `support:${c.frame.support[0].low.toPrecision(5)}`,
      low: served.support[0].low, high: served.support[0].high, tests_30: served.support[0].tests_30,
      newest: Date.parse(c.frame.support[0].formed_to),
    });
    // Rounded outward: the served edges hold the computed ones.
    expect(r.resistance!.high).toBeGreaterThanOrEqual(c.frame.resistance[0].high);
    expect(r.support!.low).toBeLessThanOrEqual(c.frame.support[0].low);
  });

  it('a candle older than the 1,000 changes nothing', () => {
    expect(readZones(chart.slice(-1000), H4, 0.01)).toEqual(readZones(chart, H4, 0.01));
  });

  it('a side without a zone is null, and the read still stands', () => {
    // Falling all the way: every turning point is above the price, so nothing supports it.
    const falling = Array.from({ length: 60 }, (_, i) => bar(T0 + i * H4, 200 - 2 * i, 198 - 2 * i, { high: 201 - 2 * i - (i % 7 === 3 ? -2 : 0), low: 197.5 - 2 * i }));
    const r = readZones(falling, H4, 0.01);
    expect(r).toMatchObject({ ok: true, support: null });
  });

  it('missing, 20 candles, a gap, no movement: each says which', () => {
    expect(why(readZones([], H4, 0.01))).toBe('missing');
    expect(why(readZones(chart.slice(0, 20), H4, 0.01))).toBe('too_short');
    expect(why(readZones(chart.slice(0, 21), H4, 0.01))).toBe('ok');
    expect(why(readZones(without(chart, 700), H4, 0.01))).toBe('gap');
    expect(why(readZones(without(chart, 100), H4, 0.01))).toBe('ok'); // before the 1,000
    expect(why(readZones(Array.from({ length: 50 }, (_, i) => bar(T0 + i * H4, 100, 100)), H4, 0.01))).toBe('no_movement');
  });
});

describe('readSwings: the extreme of 7 candles, counted once the 3 after it have closed', () => {
  // A hill, then a valley, on 1h candles: highs peak at index 5, lows bottom at index 11.
  const mid = [10, 11, 12, 13, 14, 15, 14, 13, 12, 11, 10, 9, 10, 11, 12];
  const hill = mid.map((p, i) => bar(T0 + i * HOUR, p, p, { high: p + 0.5, low: p - 0.5 }));

  it('confirms 3 candles later, not 2', () => {
    const at = (n: number) => readSwings(hill.slice(0, n), HOUR);
    expect(at(15)).toEqual({ ok: true, asOf: T0 + 15 * HOUR, high: { price: 15.5, at: T0 + 5 * HOUR }, low: { price: 8.5, at: T0 + 11 * HOUR } });
    expect(why(at(14))).toBe('too_short'); // the low has only 2 candles after it: no low is known yet
  });

  it('a tie inside the 7 is nobody\'s extreme', () => {
    const tied = hill.map((c, i) => (i === 7 ? { ...c, high: 15.5 } : c));
    const r = readSwings([...tied, ...hill.map((c) => ({ ...c, time: c.time + 15 * HOUR }))], HOUR);
    expect(r).toMatchObject({ ok: true, high: { at: T0 + 20 * HOUR } });
    expect(why(readSwings(tied, HOUR))).toBe('too_short');
  });

  it('takes the newest of two swings', () => {
    const two = [...hill, ...hill.map((c) => ({ ...c, time: c.time + 15 * HOUR }))];
    expect(readSwings(two, HOUR)).toMatchObject({ ok: true, high: { at: T0 + 20 * HOUR }, low: { at: T0 + 26 * HOUR } });
  });

  it('missing, too short, and a gap between the swing and now', () => {
    expect(why(readSwings([], HOUR))).toBe('missing');
    expect(why(readSwings(hill.slice(0, 6), HOUR))).toBe('too_short');
    expect(why(readSwings(without(hill, 9), HOUR))).toBe('gap');
  });
});

describe('readBands: 20 closes, 2 population standard deviations', () => {
  const chart = walk(3, T0, HOUR, 30);
  it('reads the last 20 closes', () => {
    const b = bollingerBands(chart.slice(-20).map((c) => c.close))!;
    expect(readBands(chart, HOUR)).toEqual({ ok: true, asOf: T0 + 30 * HOUR, upper: b.upper, lower: b.lower });
    const closes = chart.slice(-20).map((c) => c.close);
    const mean = closes.reduce((a, x) => a + x, 0) / 20;
    const sd = Math.sqrt(closes.reduce((a, x) => a + (x - mean) ** 2, 0) / 20);
    expect(b.upper).toBeCloseTo(mean + 2 * sd, 10);
  });
  it('missing, 19 candles, a gap', () => {
    expect(why(readBands([], HOUR))).toBe('missing');
    expect(why(readBands(chart.slice(-19), HOUR))).toBe('too_short');
    expect(why(readBands(without(chart, 20), HOUR))).toBe('gap');
  });
});

describe('candleShapes: each ratio at its edge, both mirrors', () => {
  const A = T0;
  const B = T0 + 5 * MIN;
  const before = (open: number, close: number): Candle => bar(A, open, close);
  const shapes = (prev: Candle, cur: Candle) => candleShapes(prev, cur);
  /** The same candle upside down around 100. */
  const flip = (c: Candle): Candle => ({ ...c, open: 200 - c.open, close: 200 - c.close, high: 200 - c.low, low: 200 - c.high });
  const both = (prev: Candle, cur: Candle) => ({ up: shapes(prev, cur).bullish, down: shapes(flip(prev), flip(cur)).bearish });

  it('engulfing: covers the body before it and is larger', () => {
    // Before: 101 → 100, a body of 1.
    const p = before(101, 100);
    expect(both(p, bar(B, 100, 101.1))).toEqual({ up: 'bullish_engulfing', down: 'bearish_engulfing' });
    expect(both(p, bar(B, 100, 101))).toEqual({ up: null, down: null }); // the same size is not larger
    expect(both(p, bar(B, 100.1, 101.3))).toEqual({ up: null, down: null }); // larger, but misses the bottom edge
    expect(both(p, bar(B, 99.5, 100.9))).toEqual({ up: null, down: null }); // larger, but misses the top edge
    expect(both(before(100, 101), bar(B, 99.9, 101.2))).toEqual({ up: null, down: null }); // the same colour
    expect(both(before(100, 100), bar(B, 99.9, 101.2))).toEqual({ up: null, down: null }); // no body, no colour
  });

  const flat = before(100, 100);
  it('hammer and shooting star: the long wick is 2 times the body', () => {
    // Range 10; lower wick 6; body 3 or 3.1; upper wick 1 or 0.9.
    expect(both(flat, { ...bar(B, 96, 99), low: 90, high: 100 })).toEqual({ up: 'hammer', down: 'shooting_star' });
    expect(both(flat, { ...bar(B, 96, 99.1), low: 90, high: 100 })).toEqual({ up: null, down: null });
  });

  it('the long wick is 55% of the range', () => {
    expect(both(flat, { ...bar(B, 95.5, 98), low: 90, high: 100 })).toEqual({ up: 'hammer', down: 'shooting_star' }); // 5.5 of 10
    expect(both(flat, { ...bar(B, 95.4, 98), low: 90, high: 100 })).toEqual({ up: null, down: null });
  });

  it('the other wick is at most 25% of the range', () => {
    expect(both(flat, { ...bar(B, 97, 97.5), low: 90, high: 100 })).toEqual({ up: 'hammer', down: 'shooting_star' }); // 2.5 of 10
    expect(both(flat, { ...bar(B, 97, 97.4), low: 90, high: 100 })).toEqual({ up: null, down: null });
  });

  it('a candle with no range has no shape', () => {
    expect(shapes(flat, bar(B, 100, 100))).toEqual({ bullish: null, bearish: null });
  });
});

describe('readFunding: per hour, settled, and only when the hours are known', () => {
  it('divides by the hours since the settlement before; the oldest one only dates the next', () => {
    const r = readFunding([...settled(FOUR, 4, [0.0008, 0.0004]), { time: FOUR + HOUR, fundingRate: 0.0002 }]);
    expect(r).toEqual({ ok: true, asOf: FOUR + HOUR, rates: [{ at: FOUR, rate: 0.0001 }, { at: FOUR + HOUR, rate: 0.0002 }] });
  });

  it('a settlement stamped some milliseconds late still belongs to its hour', () => {
    const late = settled(FOUR, 8, [0.0008, 0.0008, 0.0008]).map((s, i) => ({ ...s, time: s.time + i * 13 }));
    expect(readFunding(late)).toEqual(readFunding(settled(FOUR, 8, [0.0008, 0.0008, 0.0008])));
  });

  it('missing, one settlement, a hole longer than any exchange waits, a lone longer wait, out of order, no number', () => {
    const many = settled(FOUR, 8, Array.from({ length: 10 }, () => 0.0001));
    const fourly = settled(FOUR, 4, Array.from({ length: 10 }, () => 0.0001));
    expect(why(readFunding([]))).toBe('missing');
    expect(why(readFunding(many.slice(0, 1)))).toBe('too_short');
    expect(why(readFunding(many.filter((_, i) => i !== 4)))).toBe('gap'); // 16 hours
    expect(why(readFunding(fourly.filter((_, i) => i !== 4)))).toBe('gap'); // one 8 between 4s
    const faster = [...settled(FOUR - 4 * HOUR, 8, [0.0001, 0.0001, 0.0001]), ...settled(FOUR + 4 * HOUR, 4, [0.0001, 0.0001])];
    expect(why(readFunding(faster))).toBe('ok'); // the exchange went from 8 hours to 4
    const slower = [...settled(FOUR, 4, [0.0001, 0.0001, 0.0001]), { time: FOUR + 8 * HOUR, fundingRate: 0.0002 }];
    expect(why(readFunding(slower))).toBe('gap'); // a hole or a change: the next settlement says which
    expect(why(readFunding([...slower, { time: FOUR + 16 * HOUR, fundingRate: 0.0002 }]))).toBe('ok');
    expect(why(readFunding([many[1], many[0]]))).toBe('bad_value');
    expect(why(readFunding([many[0], { ...many[1], fundingRate: NaN }]))).toBe('bad_value');
  });

  it('the average leaves out the current one, takes the one exactly that many days back, and needs 14', () => {
    const rate = (i: number): number => (i === 0 ? 0.8 : 0.008 * i);
    const r = readFunding(settled(FOUR, 8, Array.from({ length: 24 }, (_, i) => rate(i))));
    if (!r.ok) throw new Error(r.why);
    const last = r.rates.length - 1; // 23 rates: 22 before the last
    const mean = (from: number): number => r.rates.slice(from, last).reduce((a, x) => a + x.rate, 0) / (last - from);
    expect(averageBefore(r.rates, last, 7)).toBeCloseTo(mean(last - 21), 12); // 7 days of 8 hours = 21 settlements
    expect(averageBefore(r.rates, last, 30)).toBeCloseTo(mean(0), 12);
    expect(averageBefore(r.rates, last, 3)).toBeNull(); // 9 settlements in 3 days
    expect(averageBefore(r.rates, 14, 7)).not.toBeNull();
    expect(averageBefore(r.rates, 13, 7)).toBeNull();
  });
});
