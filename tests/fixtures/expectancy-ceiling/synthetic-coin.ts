// AOE-EXPECTANCY-CEILING-W1 — synthetic coins for the ceiling's fixture runs (tests/unit/expectancy-ceiling.test.ts).
//
// A seeded 1 m path of trending and ranging stretches, 8-hourly funding settlements (every seventh one exactly 0, the
// value the served path stores when the venue gave no rate) and 5-minutely open interest from three days in (so the
// first days carry no OI: a missing input). Built as bench-archive.ts `CoinData`, the shape the bench loads, so the
// served scorer reads it exactly as it reads the archive. No real price, no outcome: nothing here is a figure.
import { emptyGrid, finishGrid } from '../../../src/scripts/regime-diag/archive.js';
import type { CoinData } from '../../../src/scripts/expectancy/bench/bench-archive.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** A small seeded uniform [0, 1) stream (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SyntheticOpts {
  coin: string;
  seed: number;
  /** The grid's first minute and its end (exclusive), epoch ms on whole minutes. */
  fromMs: number;
  toMs: number;
  venue?: string;
  px0?: number;
}

/** One synthetic coin over [fromMs, toMs). */
export function syntheticCoin(o: SyntheticOpts): CoinData {
  const r = rng(o.seed);
  const n = Math.floor((o.toMs - o.fromMs) / MIN);
  const g = emptyGrid({ t0Ms: o.fromMs, n });
  const drift = new Float64Array(n);
  let px = o.px0 ?? 100, i = 0;
  while (i < n) {
    // A stretch of 6–72 h: up, down, or flat, with its own noise.
    const len = Math.floor((6 + r() * 66) * 60);
    const u = r();
    const d = u < 0.35 ? 4e-5 + r() * 6e-5 : u < 0.7 ? -(4e-5 + r() * 6e-5) : 0;
    const vol = 4e-4 + r() * 8e-4;
    for (let k = 0; k < len && i < n; k++, i++) {
      const ret = d + vol * (r() + r() + r() - 1.5) * 2;
      const open = px, close = px * Math.exp(ret);
      const hi = Math.max(open, close) * (1 + r() * vol), lo = Math.min(open, close) * (1 - r() * vol);
      g.O[i] = open; g.H[i] = hi; g.L[i] = lo; g.C[i] = close; g.V[i] = 50 + r() * 100 + (d !== 0 ? 60 : 0);
      g.has[i] = 1;
      drift[i] = d;
      px = close;
    }
  }
  finishGrid(g);
  const fms: number[] = [], frate: number[] = [];
  let s = 0;
  for (let t = Math.ceil(o.fromMs / (8 * HOUR)) * 8 * HOUR; t < o.toMs; t += 8 * HOUR, s++) {
    const m = Math.min(n - 1, Math.floor((t - o.fromMs) / MIN));
    fms.push(t);
    frate.push(s % 7 === 3 ? 0 : Math.sign(drift[m]) * 1e-4 + (r() - 0.5) * 3e-4);
  }
  const oms: number[] = [], ois: number[] = [];
  let oi = 1e6;
  for (let t = o.fromMs + 3 * DAY; t < o.toMs; t += 5 * MIN) {
    const m = Math.floor((t - o.fromMs) / MIN);
    oi *= Math.exp(Math.sign(drift[m]) * 2e-4 + (r() - 0.5) * 3e-3);
    oms.push(t);
    ois.push(oi);
  }
  return {
    venue: o.venue ?? 'BINANCE', coin: o.coin, sym: `${o.coin}USDT`, endMs: o.toMs, grid: g,
    funding: { ms: Float64Array.from(fms), rate: Float64Array.from(frate), rejected: 0 },
    oi: { ms: Float64Array.from(oms), oi: Float64Array.from(ois), rejected: 0 },
    files: { klines: 0, funding: 0, metrics: 0 },
  };
}
