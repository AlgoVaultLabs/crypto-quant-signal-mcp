// AOE-ROUTER-W1 — the fixture calls of tests/unit/aoe-router*.test.ts: real `getTradeSignal` runs over synthetic
// candles, with every output a route could touch captured whole (the response and the three persist arms' rows).
//
// SYNTHETIC INPUTS ONLY: seeded random walks, no production row, no outcome. The clock is frozen (`freezeClock`), so
// a call's bytes are a function of (call, rule) alone and can be compared whole, timestamps and signal hash included.
//
// COVERAGE. `SHAPES` holds one walk per class the scorer can reach: each regime it labels (TRENDING_UP, TRENDING_DOWN,
// RANGING; VOLATILE comes from get_market_regime's own core, never from this scorer) × BUY, SELL, HOLD × decisive or
// not × the band (45–51) or the recorded population (≥ 52). BINANCE, the only venue a route may name, runs every shape
// on every timeframe; every other venue runs a rotation of them on every timeframe it serves.
//
// The test file that imports this mocks the adapter, the performance DB and the three capture seams (vi.mock there
// reaches the imports here). `golden.json` holds each call's digest, recorded from AOE-ROUTER-W1's BASE.
import { createHash } from 'node:crypto';
import { vi } from 'vitest';
import { getTradeSignal } from '../../../src/tools/get-trade-call.js';
import { getAdapter } from '../../../src/lib/exchange-adapter.js';
import * as perfDb from '../../../src/lib/performance-db.js';
import { recordScorerInputCapture } from '../../../src/lib/scorer-input-capture.js';
import { recordBandSignalCapture } from '../../../src/lib/band-signal-capture.js';
import { recordHoldDecision } from '../../../src/lib/hold-decision-capture.js';
import { _resetCallTrackersForTest, resetLicenseCache } from '../../../src/lib/license.js';
import { intervalMsFor } from '../../../src/lib/candle-guard.js';
import { SERVED_VENUES, servedTimeframes } from '../../../src/lib/tf-support.js';
import { _setSnapshotForTest, _clearCache, _setScorerOverride } from '../../../src/lib/cross-asset-grid.js';
import type { AssetContext, Candle, ExchangeAdapter, ExchangeId, LicenseInfo, SignalVerdict } from '../../../src/types.js';

/** The frozen instant of every fixture call: 42 s into a minute, so every timeframe has a forming bar. */
export const NOW_MS = Date.parse('2026-12-15T03:07:42.000Z');
/** Unmetered, every coin and timeframe allowed: these fixtures are about the verdict, not the meter. */
const LICENSE: LicenseInfo = { tier: 'x402', key: null };
/** Closed bars per call; one forming bar follows them, as production's window holds it. */
const CLOSED_BARS = 120;

export type Band = 'recorded' | 'band' | 'none';
/** One walk and the class rule M gives it (the engine's own reading, before any variant or route). */
export interface Shape {
  id: string; seed: number; drift: number; noise: number; fundingAnnualized: number;
  regime: 'TRENDING_UP' | 'TRENDING_DOWN' | 'RANGING'; m: SignalVerdict; band: Band; decisive: boolean;
}
export const SHAPES: readonly Shape[] = [
  { id: 'up-buy-decisive', seed: 1, drift: 0.012, noise: 0.002, fundingAnnualized: 0, regime: 'TRENDING_UP', m: 'BUY', band: 'recorded', decisive: true },
  { id: 'down-sell-decisive', seed: 60, drift: 0.003, noise: 0.06, fundingAnnualized: 9.5, regime: 'TRENDING_DOWN', m: 'SELL', band: 'recorded', decisive: true },
  { id: 'range-sell', seed: 21, drift: 0.003, noise: 0.06, fundingAnnualized: 9.5, regime: 'RANGING', m: 'SELL', band: 'recorded', decisive: false },
  { id: 'range-buy', seed: 47, drift: 0.003, noise: 0.03, fundingAnnualized: -5, regime: 'RANGING', m: 'BUY', band: 'recorded', decisive: false },
  { id: 'up-buy-decisive-band', seed: 4, drift: 0.012, noise: 0.002, fundingAnnualized: 0, regime: 'TRENDING_UP', m: 'BUY', band: 'band', decisive: true },
  { id: 'down-sell', seed: 56, drift: 0, noise: 0.012, fundingAnnualized: 9.5, regime: 'TRENDING_DOWN', m: 'SELL', band: 'recorded', decisive: false },
  { id: 'up-buy', seed: 47, drift: 0.012, noise: 0.06, fundingAnnualized: -5, regime: 'TRENDING_UP', m: 'BUY', band: 'recorded', decisive: false },
  { id: 'down-hold', seed: 25, drift: 0.006, noise: 0.06, fundingAnnualized: 0, regime: 'TRENDING_DOWN', m: 'HOLD', band: 'none', decisive: false },
  { id: 'down-buy', seed: 33, drift: 0.003, noise: 0.06, fundingAnnualized: -5, regime: 'TRENDING_DOWN', m: 'BUY', band: 'recorded', decisive: false },
  { id: 'up-sell', seed: 46, drift: 0, noise: 0.012, fundingAnnualized: 9.5, regime: 'TRENDING_UP', m: 'SELL', band: 'recorded', decisive: false },
  { id: 'range-hold', seed: 47, drift: 0.003, noise: 0.03, fundingAnnualized: 0, regime: 'RANGING', m: 'HOLD', band: 'none', decisive: false },
  { id: 'range-buy-band', seed: 27, drift: 0, noise: 0.002, fundingAnnualized: 0, regime: 'RANGING', m: 'BUY', band: 'band', decisive: false },
  { id: 'up-hold', seed: 14, drift: 0.012, noise: 0.002, fundingAnnualized: 0, regime: 'TRENDING_UP', m: 'HOLD', band: 'none', decisive: false },
  { id: 'down-buy-band', seed: 9, drift: 0, noise: 0.012, fundingAnnualized: -5, regime: 'TRENDING_DOWN', m: 'BUY', band: 'band', decisive: false },
  { id: 'up-buy-band', seed: 25, drift: 0.012, noise: 0.06, fundingAnnualized: -5, regime: 'TRENDING_UP', m: 'BUY', band: 'band', decisive: false },
];

export interface FixtureCall { id: string; venue: ExchangeId; timeframe: string; shape: Shape }
/** How many shapes a venue other than BINANCE runs per timeframe; the rotation reaches every shape on every such venue. */
const ROTATION = 3;
export const CALLS: readonly FixtureCall[] = SERVED_VENUES.flatMap((venue, v) =>
  servedTimeframes(venue).flatMap((timeframe, t) => {
    const shapes = venue === 'BINANCE' ? SHAPES : Array.from({ length: ROTATION }, (_, k) => SHAPES[(v + t * ROTATION + k) % SHAPES.length]);
    return shapes.map((shape): FixtureCall => ({ id: `${venue}|${timeframe}|${shape.id}`, venue, timeframe, shape }));
  }));

/** Deterministic LCG walk: CLOSED_BARS closed bars, then the forming bar that holds NOW_MS at the last close. */
function candlesOf(s: Shape, timeframe: string): Candle[] {
  const step = intervalMsFor(timeframe)!;
  const forming = Math.floor(NOW_MS / step) * step;
  let x = (s.seed * 977) >>> 0;
  const rnd = (): number => { x = (Math.imul(x, 1_664_525) + 1_013_904_223) >>> 0; return x / 2 ** 32; };
  let p = 100;
  const out: Candle[] = Array.from({ length: CLOSED_BARS }, (_, i) => {
    if (i > 0) p = p * (1 + s.drift + (rnd() - 0.5) * s.noise);
    const volume = 1_000 * (0.3 + rnd() * 1.6);
    return { time: forming - (CLOSED_BARS - i) * step, open: p, high: p * 1.004, low: p * 0.996, close: p, volume };
  });
  out.push({ time: forming, open: p, high: p, low: p, close: p, volume: 1 });
  return out;
}

function adapterOf(c: FixtureCall): ExchangeAdapter {
  const candles = candlesOf(c.shape, c.timeframe);
  const last = candles[candles.length - 1].close;
  const ctx: AssetContext = {
    coin: 'BTC', funding: c.shape.fundingAnnualized / 1095, fundingAnnualized: c.shape.fundingAnnualized, openInterest: 5_000_000,
    prevDayPx: last / (1 + c.shape.drift * 6), volume24h: 125_000_000, oraclePx: last, markPx: last,
    // PHEMEX and ASTER are priced from their ticker (live-price.ts TICKER_PRICED_VENUES); no other venue reads it.
    lastTrade: { price: last, atMs: NOW_MS },
  };
  // Plain functions, not vi.fn(): clearAllMocks walks every mock ever made, and a full pass makes hundreds of adapters.
  return {
    getName: () => 'FixtureExchange',
    getCandles: async () => candles,
    getAssetContext: async () => ctx,
    getPredictedFundings: async () => [],
    getCurrentPrice: async () => last,
  } as unknown as ExchangeAdapter;
}

export function freezeClock(): void {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW_MS });
}

/** One call's whole output. `envelope` is `_algovault`, kept apart: its values name the package version and its tools. */
export interface CallOutput {
  response: Record<string, unknown>;
  envelope: Record<string, unknown>;
  recordSignal: unknown[][];
  scorerInputs: Record<string, unknown>[];
  band: Record<string, unknown>[];
  holdDecision: Record<string, unknown>[];
  holdCount: unknown[][];
}
/** Who asks. The scanner and the grid ask with `internal` and no licence; every other caller brings a licence. */
export type Caller = { license: LicenseInfo } | { internal: true };
/** Through JSON, so a comparison is over the bytes a caller receives and a row stores. */
const bytes = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export async function runCall(c: FixtureCall, who: Caller = { license: LICENSE }): Promise<CallOutput> {
  vi.clearAllMocks();
  resetLicenseCache();
  _resetCallTrackersForTest(); // every call is its caller's first, so a metered tier's envelope compares too
  _clearCache();
  _setScorerOverride(null);
  _setSnapshotForTest([]);
  vi.mocked(getAdapter).mockReturnValue(adapterOf(c));
  const z = c.shape.fundingAnnualized === 0 ? null : c.shape.fundingAnnualized > 0 ? 2.7 : -1.8;
  vi.mocked(perfDb.getFundingZScore).mockResolvedValue(z);
  const r = bytes(await getTradeSignal({ coin: 'BTC', timeframe: c.timeframe, exchange: c.venue, ...who })) as unknown as Record<string, unknown>;
  const { _algovault: envelope, ...response } = r;
  return {
    response, envelope: envelope as Record<string, unknown>,
    recordSignal: vi.mocked(perfDb.recordSignal).mock.calls.map((a) => bytes([...a])),
    scorerInputs: vi.mocked(recordScorerInputCapture).mock.calls.map((a) => bytes(a[0]) as unknown as Record<string, unknown>),
    band: vi.mocked(recordBandSignalCapture).mock.calls.map((a) => bytes(a[0]) as unknown as Record<string, unknown>),
    holdDecision: vi.mocked(recordHoldDecision).mock.calls.map((a) => bytes(a[0]) as unknown as Record<string, unknown>),
    holdCount: vi.mocked(perfDb.recordHoldCount).mock.calls.map((a) => bytes([...a])),
  };
}

/** 9 significant digits for a non-integer: a last-digit difference in Math.log between two machines is not a change. */
const rounded = (_k: string, v: unknown): unknown => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(9)) : v);
/** A call's output as 16 hex digits of sha256, the envelope reduced to its key names (its values move with every release). */
export const digestOf = (o: CallOutput): string =>
  createHash('sha256').update(JSON.stringify({ ...o, envelope: Object.keys(o.envelope).sort() }, rounded)).digest('hex').slice(0, 16);
