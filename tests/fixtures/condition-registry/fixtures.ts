// AOE-CONDITION-REGISTRY-W1 — fixtures for tests/unit/condition-registry.test.ts.
//
// Two kinds of coin, both built as bench-archive.ts `CoinData` (the shape the bench and the live path read):
//   lineCoin   every 1 m bar moves by one fixed fraction, so a bracket's first passage is known in advance: a long on a
//              rising line reaches its target, a short its stop. Optional missing minutes make a `path_gap`.
//   the T5 synthetic coin (tests/fixtures/expectancy-ceiling/synthetic-coin.ts), imported where a served skeleton is needed.
// And live `signals` rows, as the live reader returns them. No real price, no outcome, no figure.
import { emptyGrid, finishGrid } from '../../../src/scripts/regime-diag/archive.js';
import type { CoinData } from '../../../src/scripts/expectancy/bench/bench-archive.js';

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

/** A coin over [fromMs, fromMs + days) whose every 1 m bar moves by `slopePerMin`; `gaps` are missing grid minutes.
 *  Funding settles every 8 h at `fundingRate` (default 1e-4). */
export function lineCoin(o: { coin: string; fromMs: number; days: number; slopePerMin: number; venue?: string; gaps?: readonly number[]; fundingRate?: number }): CoinData {
  const n = o.days * 1440;
  const g = emptyGrid({ t0Ms: o.fromMs, n });
  let px = 100;
  for (let i = 0; i < n; i++) {
    const open = px, close = px * (1 + o.slopePerMin);
    g.O[i] = open; g.C[i] = close; g.H[i] = Math.max(open, close); g.L[i] = Math.min(open, close); g.V[i] = 1; g.has[i] = 1;
    px = close;
  }
  for (const i of o.gaps ?? []) { g.has[i] = 0; g.O[i] = NaN; g.H[i] = NaN; g.L[i] = NaN; g.C[i] = NaN; }
  finishGrid(g);
  const fms: number[] = [], rate: number[] = [];
  for (let t = o.fromMs; t < o.fromMs + n * MIN; t += 8 * HOUR) { fms.push(t); rate.push(o.fundingRate ?? 1e-4); }
  return {
    venue: o.venue ?? 'BINANCE', coin: o.coin, sym: `${o.coin}USDT`, endMs: o.fromMs + n * MIN, grid: g,
    funding: { ms: Float64Array.from(fms), rate: Float64Array.from(rate), rejected: 0 },
    oi: { ms: new Float64Array(0), oi: new Float64Array(0), rejected: 0 },
    files: { klines: 0, funding: 0, metrics: 0 },
  };
}

/** One live `signals` row, as the live reader maps it. */
export interface FxRow {
  id: number; createdAt: number; coin: string; signal: string; confidence: number; timeframe: string; exchange: string;
  regime: string | null; ruleConfigId: string | null; verdictRuleVersion: number | null;
}

/** Rows at each grid instant of `instantsMs` (30 s into the minute, as a served call lands), ids from `id0`. */
export function rowsAt(instantsMs: readonly number[], o: Omit<FxRow, 'id' | 'createdAt'> & { id0: number; configAt?: (tMs: number) => string | null; regimeAt?: (tMs: number, i: number) => string | null }): FxRow[] {
  return instantsMs.map((t, i) => ({
    id: o.id0 + i, createdAt: Math.floor((t + 30_000) / 1000), coin: o.coin, signal: o.signal, confidence: o.confidence, timeframe: o.timeframe, exchange: o.exchange,
    regime: o.regimeAt ? o.regimeAt(t, i) : o.regime, ruleConfigId: o.configAt ? o.configAt(t) : o.ruleConfigId, verdictRuleVersion: o.verdictRuleVersion,
  }));
}

/** Every decision instant of a grid (`cadenceMin`, `offsetMin` after UTC midnight) over whole UTC days [fromMs, toMs). */
export function gridInstants(fromMs: number, toMs: number, cadenceMin: number, offsetMin: number): number[] {
  const out: number[] = [];
  for (let day = fromMs; day < toMs; day += DAY) for (let m = offsetMin; m < 1440; m += cadenceMin) out.push(day + m * MIN);
  return out;
}
