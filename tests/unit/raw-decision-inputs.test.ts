/**
 * raw-decision-inputs.test.ts — AOE-RAW-INPUT-CAPTURE-W1 CH1.
 *
 * Every served call stores its raw decision-time inputs on its row, on all three arms (emitted
 * `signal_scorer_inputs`, band `band_signals`, hold `hold_decisions`). A field whose input did not
 * exist at decision time is NULL WITH a reason code in `raw_missing`; a NULL without a code is a
 * capture defect, and that is what `ops/monitoring/raw-input-capture-canary.py` pages on.
 *
 *   AC1.1  each field equals the scorer's value on fixture candles (all three arms), computed here
 *          INDEPENDENTLY from `indicators.ts` (pinned, import only); a coded NULL for each missing case.
 *   AC1.2  served-output parity — the response is identical with capture on and off; with the kill
 *          switch off, no raw value is written. (The byte-identity proof against a pre-wave recording
 *          is `verdict-rule-registry-golden.test.ts`, which this wave does not re-record.)
 *   AC1.3  dropping a field from one arm turns a NAMED test red: the writer read-back below is one
 *          `it` per arm and one expectation per column, each labelled `<table>.<column>`.
 *   AC1.4  migration 059 up → down → up runs clean on a real Postgres (PGlite), on top of the
 *          migrations that created the three tables.
 *
 * SYNTHETIC INPUTS ONLY — the code repo is public; no production value is in this file.
 * SPAWN BUDGET: none required — nothing here spawns a process.
 */
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

vi.mock('../../src/lib/exchange-adapter.js', () => ({ getAdapter: vi.fn() }));
vi.mock('../../src/lib/performance-db.js', () => ({
  recordSignal: vi.fn(),
  recordFunding: vi.fn(),
  recordHoldCount: vi.fn(),
  getFundingZScore: vi.fn().mockResolvedValue(null),
  getDb: vi.fn(),
  isShortLivedScript: () => false,
  // The three capture writers, as the seams reach them through their lazy `import()`.
  recordScorerInputs: vi.fn(),
  recordHoldDecisionImpl: vi.fn(),
  recordBandSignal: vi.fn(),
}));
vi.mock('../../src/lib/oi-snapshots.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/oi-snapshots.js')>()),
  computeOiDelta: vi.fn().mockResolvedValue(null),
}));
vi.mock('../../src/lib/upstream-weight-budget.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/upstream-weight-budget.js')>()),
  currentCaller: () => 'get_trade_call',
}));
vi.mock('../../src/lib/scorer-input-capture.js', () => ({ recordScorerInputCapture: vi.fn() }));
vi.mock('../../src/lib/band-signal-capture.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/band-signal-capture.js')>()),
  recordBandSignalCapture: vi.fn(),
}));
vi.mock('../../src/lib/hold-decision-capture.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/hold-decision-capture.js')>()),
  recordHoldDecision: vi.fn(),
}));

import { getTradeSignal, computeIndicatorScores } from '../../src/tools/get-trade-call.js';
import { rsi, ema, atr, hurstExponent, detectSqueeze } from '../../src/lib/indicators.js';
import {
  deriveRawDecisionInputs,
  RAW_NULLABLE_COLUMNS,
  RAW_MISSING,
  RAW_MIN_BARS,
  FUNDING_HOURS_PER_YEAR,
  type RawDecisionInputs,
  type RawInputSources,
} from '../../src/lib/scorer-input-codes.js';
import { ruleConfigId } from '../../src/lib/verdict-rule-registry.js';
import { getAdapter } from '../../src/lib/exchange-adapter.js';
import * as perfDb from '../../src/lib/performance-db.js';
import { computeOiDelta } from '../../src/lib/oi-snapshots.js';
import { recordScorerInputCapture } from '../../src/lib/scorer-input-capture.js';
import { recordBandSignalCapture } from '../../src/lib/band-signal-capture.js';
import { recordHoldDecision } from '../../src/lib/hold-decision-capture.js';
import { resetLicenseCache } from '../../src/lib/license.js';
import { _setSnapshotForTest, _clearCache, _setScorerOverride } from '../../src/lib/cross-asset-grid.js';
import type { AssetContext, Candle, ExchangeAdapter, LicenseInfo } from '../../src/types.js';

const ROOT = path.resolve(__dirname, '../..');
const TF_MS: Record<string, number> = { '1h': 3_600_000, '4h': 14_400_000 };
const LICENSE: LicenseInfo = { tier: 'x402', key: null };
const ON_POSTGRES = !!process.env.DATABASE_URL;

/** Parse `raw_missing` (`col=code,col=code`) into a map. Restated here, not imported: a reader. */
function parseMissing(s: string): Map<string, string> {
  const m = new Map<string, string>();
  if (s === '') return m;
  for (const pair of s.split(',')) {
    const [k, v] = pair.split('=');
    m.set(k, v);
  }
  return m;
}

const NULLABLE_KEY: Record<(typeof RAW_NULLABLE_COLUMNS)[number], keyof RawDecisionInputs> = {
  rsi_value: 'rsiValue',
  ema_spread_frac: 'emaSpreadFrac',
  funding_per_hour: 'fundingPerHour',
  funding_z: 'fundingZ',
  oi_change_pct_contracts: 'oiChangePctContracts',
  price_change_frac: 'priceChangeFrac',
  volume_ratio: 'volumeRatio',
  hurst_value: 'hurstValue',
  sigma_atrp: 'sigmaAtrp',
};

/** THE INVARIANT the canary pages on, asserted on every derived value in this file. */
function expectEveryNullCoded(r: RawDecisionInputs, label: string): void {
  const codes = parseMissing(r.rawMissing);
  for (const col of RAW_NULLABLE_COLUMNS) {
    const v = r[NULLABLE_KEY[col]];
    if (v === null) expect(codes.has(col), `${label}: ${col} is NULL without a code`).toBe(true);
    else expect(codes.has(col), `${label}: ${col} carries a value AND a code`).toBe(false);
  }
  expect(typeof r.squeezeFlag, `${label}: squeeze_flag`).toBe('boolean');
  expect(['live', 'closed'], `${label}: candle_basis`).toContain(r.candleBasis);
  expect(r.ruleConfigId.length, `${label}: rule_config_id`).toBeGreaterThan(0);
}

// ── Fixtures ────────────────────────────────────────────────────────────────────────────────

function walk(seed: number, n: number, drift: number, noise: number, tf: string, volSpread = 1.6): Candle[] {
  let s = seed >>> 0;
  const rnd = () => { s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0; return s / 2 ** 32; };
  let p = 100;
  return Array.from({ length: n }, (_, i) => {
    if (i > 0) p = p * (1 + drift + (rnd() - 0.5) * noise);
    const volume = 1_000 * (0.3 + rnd() * volSpread);
    return { time: i * TF_MS[tf], open: p, high: p * 1.004, low: p * 0.996, close: p, volume };
  });
}

function shaped(n: number, pct: number, tf: string, lastVol: number): Candle[] {
  let p = 100;
  return Array.from({ length: n }, (_, i) => {
    if (i > 0) p = p * (1 + pct);
    return { time: i * TF_MS[tf], open: p, high: p * 1.004, low: p * 0.996, close: p, volume: i === n - 1 ? lastVol : 1_000 };
  });
}

type Lookup = number | null | 'throw';

interface Scenario {
  id: string;
  coin: string;
  timeframe: string;
  candles: Candle[];
  ctx: AssetContext;
  fundingZ: Lookup;
  oiPct: Lookup;
  basis: 'live' | 'closed';
}

function ctxFor(coin: string, candles: Candle[], prevMove: number | 'none', fundingAnnualized: number, openInterest = 5_000_000): AssetContext {
  const last = candles[candles.length - 1].close;
  return {
    coin,
    funding: fundingAnnualized / 1095,
    fundingAnnualized,
    openInterest,
    prevDayPx: prevMove === 'none' ? 0 : last / (1 + prevMove),
    volume24h: 125_000_000,
    oraclePx: last,
    markPx: last,
  } as AssetContext;
}

function scenarios(): Scenario[] {
  const out: Scenario[] = [];
  const RIP = shaped(140, 0.012, '4h', 2_600);
  out.push({ id: 'ripping-4h-highvol', coin: 'BTC', timeframe: '4h', candles: RIP, ctx: ctxFor('BTC', RIP, 0.05, 0), fundingZ: null, oiPct: 2.5, basis: 'closed' });
  const RIP_LOW = shaped(140, 0.012, '4h', 300);
  out.push({ id: 'ripping-4h-lowvol-band', coin: 'SOL', timeframe: '4h', candles: RIP_LOW, ctx: ctxFor('SOL', RIP_LOW, 0.05, 0), fundingZ: 1.1, oiPct: null, basis: 'closed' });
  const DUMP = shaped(140, -0.012, '4h', 300);
  out.push({ id: 'dumping-4h-zsoft', coin: 'SOL', timeframe: '4h', candles: DUMP, ctx: ctxFor('SOL', DUMP, -0.05, 0), fundingZ: -2.3, oiPct: 'throw', basis: 'live' });
  const FLAT = shaped(140, 0, '1h', 1_000);
  out.push({ id: 'flat-1h', coin: 'ETH', timeframe: '1h', candles: FLAT, ctx: ctxFor('ETH', FLAT, 0, 0), fundingZ: 'throw', oiPct: -1.25, basis: 'closed' });
  // Every bar at zero volume: the volume ratio's input does not exist.
  const DEAD = shaped(140, 0.012, '4h', 0).map((c) => ({ ...c, volume: 0 }));
  out.push({ id: 'deadbook-4h', coin: 'BTC', timeframe: '4h', candles: DEAD, ctx: ctxFor('BTC', DEAD, 0.05, 0), fundingZ: null, oiPct: 0.4, basis: 'closed' });
  // Under 100 bars (Hurst's window), no prior-day price, no open interest.
  const SHORT = walk(7_777, 60, 0.004, 0.02, '1h');
  out.push({ id: 'short-60bar-noprev-nooi', coin: 'ETH', timeframe: '1h', candles: SHORT, ctx: ctxFor('ETH', SHORT, 'none', 3, 0), fundingZ: null, oiPct: 9, basis: 'closed' });
  const drifts = [0.012, 0.005, 0, -0.005, -0.012];
  const lookups: Array<[Lookup, Lookup]> = [[null, 2.5], [2.7, null], [-1.8, 'throw'], ['throw', -3.3]];
  let k = 0;
  for (const seed of [11, 29]) {
    for (const drift of drifts) {
      for (const noise of [0.006, 0.03]) {
        for (const tf of ['1h', '4h']) {
          const [fz, oi] = lookups[k % lookups.length];
          const coin = ['BTC', 'ETH', 'SOL'][k % 3];
          const fAnn = [0, 9.5, -5][k % 3];
          const c = walk(seed * 1_000 + k, 120, drift, noise, tf);
          out.push({
            id: `walk-s${seed}-d${drift}-n${noise}-${tf}`, coin, timeframe: tf, candles: c,
            ctx: ctxFor(coin, c, drift * 6, fAnn), fundingZ: fz, oiPct: oi, basis: k % 5 === 0 ? 'live' : 'closed',
          });
          k++;
        }
      }
    }
  }
  return out;
}

function adapterFor(s: Scenario): ExchangeAdapter {
  return {
    getName: () => 'RawInputsExchange',
    getCandles: vi.fn().mockResolvedValue(s.candles.map((c) => ({ ...c }))),
    getAssetContext: vi.fn().mockResolvedValue({ ...s.ctx }),
    getPredictedFundings: vi.fn().mockResolvedValue([]),
    getCurrentPrice: vi.fn().mockResolvedValue(s.ctx.markPx),
  } as unknown as ExchangeAdapter;
}

/**
 * The scorer's value for every field, computed HERE from the pinned indicator functions on the
 * same candles — never by calling the code under test. Every fixture candle opens in 1970, so each
 * bar is closed and both bases score the same window; only the basis LABEL differs.
 */
function expectedRaw(s: Scenario): RawDecisionInputs {
  const closes = s.candles.map((c) => c.close);
  const highs = s.candles.map((c) => c.high);
  const lows = s.candles.map((c) => c.low);
  const n = closes.length;
  const lastClose = closes[n - 1];
  const missing: string[] = [];
  const keep = (col: string, v: number | null, absent: string): number | null => {
    if (v === null) { missing.push(`${col}=${absent}`); return null; }
    if (!Number.isFinite(v)) { missing.push(`${col}=non_finite`); return null; }
    return v;
  };
  const r = rsi(closes, 14);
  const e9 = ema(closes, 9);
  const e21 = ema(closes, 21);
  const spread = e9 && e21 ? (e9[n - 1] - e21[n - 1]) / lastClose : null;
  const avgVol = s.candles.reduce((a, c) => a + c.volume, 0) / n;
  const volRatio = avgVol > 0 ? s.candles[n - 1].volume / avgVol : null;
  const h = hurstExponent(closes);
  const atrVal = atr(highs, lows, closes, 14);
  const atrp = atrVal !== null && lastClose > 0 && e9 && e21 ? atrVal / lastClose : null;
  const currentPrice = lastClose; // a non-ticker-priced venue is priced at the last close
  const priceChange = s.ctx.prevDayPx > 0 ? (currentPrice - s.ctx.prevDayPx) / s.ctx.prevDayPx : null;
  const fz = s.fundingZ === 'throw' ? null : s.fundingZ;
  const oiAvailable = s.ctx.openInterest > 0;
  const oi = !oiAvailable || s.oiPct === 'throw' ? null : s.oiPct;
  const out = {
    rsiValue: keep('rsi_value', r, 'insufficient_bars'),
    emaSpreadFrac: keep('ema_spread_frac', spread, 'insufficient_bars'),
    fundingPerHour: keep('funding_per_hour', s.ctx.fundingAnnualized / 8760, 'non_finite'),
    fundingZ: keep('funding_z', fz, s.fundingZ === 'throw' ? 'lookup_failed' : 'insufficient_history'),
    oiChangePctContracts: keep('oi_change_pct_contracts', oi,
      !oiAvailable ? 'no_open_interest' : s.oiPct === 'throw' ? 'lookup_failed' : 'no_prior_snapshot'),
    priceChangeFrac: keep('price_change_frac', priceChange, 'no_prev_day_price'),
    volumeRatio: keep('volume_ratio', volRatio, 'no_volume'),
    hurstValue: keep('hurst_value', h, n < 100 ? 'insufficient_bars' : 'not_computable'),
    squeezeFlag: detectSqueeze(highs, lows, closes),
    sigmaAtrp: keep('sigma_atrp', atrp, 'insufficient_bars'),
    candleBasis: s.basis,
    ruleConfigId: ruleConfigId(),
    rawMissing: '',
  };
  out.rawMissing = missing.join(',');
  return out;
}

const omit = <T extends Record<string, unknown>>(o: T, keys: string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
const jsonClone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

interface Run {
  response: Record<string, unknown>;
  emitted: Array<Record<string, any>>;
  hold: Array<Record<string, any>>;
  band: Array<Record<string, any>>;
}

async function run(s: Scenario, env: Record<string, string | undefined> = {}): Promise<Run> {
  vi.clearAllMocks();
  resetLicenseCache();
  _clearCache();
  _setScorerOverride(null);
  _setSnapshotForTest([]);
  vi.mocked(getAdapter).mockReturnValue(adapterFor(s));
  if (s.fundingZ === 'throw') vi.mocked(perfDb.getFundingZScore).mockRejectedValue(new Error('fixture: z lookup down'));
  else vi.mocked(perfDb.getFundingZScore).mockResolvedValue(s.fundingZ);
  if (s.oiPct === 'throw') vi.mocked(computeOiDelta).mockRejectedValue(new Error('fixture: oi store down'));
  else vi.mocked(computeOiDelta).mockResolvedValue(s.oiPct === null ? null : { oi_change_pct: s.oiPct, oi_change_window: '24h' } as never);
  const all = { CANDLE_BASIS: s.basis, ...env };
  const prior: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(all)) {
    prior[k] = process.env[k];
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  try {
    const result = await getTradeSignal({ coin: s.coin, timeframe: s.timeframe, license: LICENSE });
    return {
      response: omit(jsonClone(result) as unknown as Record<string, unknown>, ['timestamp', '_algovault']),
      emitted: vi.mocked(recordScorerInputCapture).mock.calls.map((a) => a[0] as never),
      hold: vi.mocked(recordHoldDecision).mock.calls.map((a) => a[0] as never),
      band: vi.mocked(recordBandSignalCapture).mock.calls.map((a) => a[0] as never),
    };
  } finally {
    for (const [k, v] of Object.entries(prior)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

beforeEach(() => { process.env.CQS_API_KEY = 'test-key'; });

// ── AC1.1 (a): the derivation — a coded NULL for each missing case ─────────────────────────

const BASE: RawInputSources = {
  scores: {
    rsiVal: 61.5, ema9Last: 101.2, ema21Last: 100.4, volumeRatio: 1.7, hurstVal: 0.58,
    squeezeActive: true, atrp: 0.012, lastClose: 101, barCount: 100,
  },
  candleBasis: 'closed',
  fundingRateAnnualized: 8.76,
  fundingZ: -0.4,
  fundingZLookupFailed: false,
  openInterest: 5_000,
  oiChangePctContracts: 3.21,
  oiLookupFailed: false,
  prevDayPx: 95,
  priceChange: (101 - 95) / 95,
  ruleConfigId: 'c'.repeat(64),
};
const withScores = (p: Partial<RawInputSources['scores']>, top: Partial<RawInputSources> = {}): RawInputSources =>
  ({ ...BASE, ...top, scores: { ...BASE.scores, ...p } });

describe('AC1.1 — deriveRawDecisionInputs: values as the scorer read them, NULLs always coded', () => {
  it('all inputs present → every field carries the scorer value and raw_missing is empty', () => {
    const r = deriveRawDecisionInputs(BASE);
    expect(r).toEqual({
      rsiValue: 61.5,
      emaSpreadFrac: (101.2 - 100.4) / 101,
      fundingPerHour: 8.76 / 8760,
      fundingZ: -0.4,
      oiChangePctContracts: 3.21,
      priceChangeFrac: (101 - 95) / 95,
      volumeRatio: 1.7,
      hurstValue: 0.58,
      squeezeFlag: true,
      sigmaAtrp: 0.012,
      candleBasis: 'closed',
      ruleConfigId: 'c'.repeat(64),
      rawMissing: '',
    });
    expectEveryNullCoded(r, 'all-present');
  });

  it('funding per hour is the annualized rate ÷ 8,760 — a unit that travels across venues', () => {
    expect(FUNDING_HOURS_PER_YEAR).toBe(8760);
    expect(deriveRawDecisionInputs({ ...BASE, fundingRateAnnualized: 0 }).fundingPerHour).toBe(0);
  });

  const CASES: Array<[string, RawInputSources, string, string]> = [
    ['RSI below its 15-bar floor', withScores({ rsiVal: null, barCount: 14 }), 'rsi_value', RAW_MISSING.INSUFFICIENT_BARS],
    ['RSI null on a full window', withScores({ rsiVal: null }), 'rsi_value', RAW_MISSING.NOT_COMPUTABLE],
    ['EMA21 below its 21-bar floor', withScores({ ema9Last: null, ema21Last: null, barCount: 20 }), 'ema_spread_frac', RAW_MISSING.INSUFFICIENT_BARS],
    ['EMA spread with no usable price', withScores({ lastClose: 0 }), 'ema_spread_frac', RAW_MISSING.NO_PRICE],
    ['funding rate not finite', { ...BASE, fundingRateAnnualized: Number.NaN }, 'funding_per_hour', RAW_MISSING.NON_FINITE],
    ['funding z under its sample floor', { ...BASE, fundingZ: null }, 'funding_z', RAW_MISSING.INSUFFICIENT_HISTORY],
    ['funding z lookup threw', { ...BASE, fundingZ: null, fundingZLookupFailed: true }, 'funding_z', RAW_MISSING.LOOKUP_FAILED],
    ['no open interest on the venue', { ...BASE, openInterest: 0, oiChangePctContracts: null }, 'oi_change_pct_contracts', RAW_MISSING.NO_OPEN_INTEREST],
    ['no prior OI snapshot', { ...BASE, oiChangePctContracts: null }, 'oi_change_pct_contracts', RAW_MISSING.NO_PRIOR_SNAPSHOT],
    ['OI store threw', { ...BASE, oiChangePctContracts: null, oiLookupFailed: true }, 'oi_change_pct_contracts', RAW_MISSING.LOOKUP_FAILED],
    ['no prior-day price', { ...BASE, prevDayPx: 0, priceChange: 0 }, 'price_change_frac', RAW_MISSING.NO_PREV_DAY_PRICE],
    ['no volume on the window', withScores({ volumeRatio: null }), 'volume_ratio', RAW_MISSING.NO_VOLUME],
    ['Hurst under 100 bars', withScores({ hurstVal: null, barCount: 99 }), 'hurst_value', RAW_MISSING.INSUFFICIENT_BARS],
    ['Hurst degenerate on a full window', withScores({ hurstVal: null, barCount: 100 }), 'hurst_value', RAW_MISSING.NOT_COMPUTABLE],
    ['ATRP below its floor', withScores({ atrp: null, barCount: 20 }), 'sigma_atrp', RAW_MISSING.INSUFFICIENT_BARS],
    ['ATRP with no usable price', withScores({ atrp: null, lastClose: 0 }), 'sigma_atrp', RAW_MISSING.NO_PRICE],
    ['a non-finite indicator value', withScores({ hurstVal: Number.POSITIVE_INFINITY }), 'hurst_value', RAW_MISSING.NON_FINITE],
  ];

  it.each(CASES.map(([label, src, col, code]) => ({ label, src, col, code })))('$label → $col is NULL with code $code', ({ label: _label, src, col, code }) => {
    const r = deriveRawDecisionInputs(src);
    const key = NULLABLE_KEY[col as (typeof RAW_NULLABLE_COLUMNS)[number]];
    expect(r[key], `${col} value`).toBeNull();
    expect(parseMissing(r.rawMissing).get(col), `${col} code`).toBe(code);
    expectEveryNullCoded(r, _label);
  });

  it('raw_missing is canonical: one pair per NULL field, in RAW_NULLABLE_COLUMNS order', () => {
    const r = deriveRawDecisionInputs(withScores(
      { rsiVal: null, hurstVal: null, barCount: 14, ema9Last: null, ema21Last: null, atrp: null, volumeRatio: null },
      { fundingZ: null, oiChangePctContracts: null, openInterest: 0, prevDayPx: 0 },
    ));
    expect(r.rawMissing).toBe([
      'rsi_value=insufficient_bars', 'ema_spread_frac=insufficient_bars', 'funding_z=insufficient_history',
      'oi_change_pct_contracts=no_open_interest', 'price_change_frac=no_prev_day_price', 'volume_ratio=no_volume',
      'hurst_value=insufficient_bars', 'sigma_atrp=insufficient_bars',
    ].join(','));
    expectEveryNullCoded(r, 'all-missing');
  });

  it('the nullable column set is the nine raw fields, in raw_missing order', () => {
    // The four never-NULL columns (squeeze_flag, candle_basis, regime, rule_config_id) are the
    // canary's own judging policy, pinned in tests/unit/raw-input-capture-canary.test.ts.
    expect([...RAW_NULLABLE_COLUMNS]).toEqual([
      'rsi_value', 'ema_spread_frac', 'funding_per_hour', 'funding_z', 'oi_change_pct_contracts',
      'price_change_frac', 'volume_ratio', 'hurst_value', 'sigma_atrp',
    ]);
  });
});

// ── The bar floors restated in the leaf, pinned against the pinned indicator functions ─────

describe('AC1.1 — the bar floors the reason codes cite are the indicators\' own', () => {
  const c = walk(4_242, 130, 0.001, 0.03, '1h');
  const closes = (n: number) => c.slice(0, n).map((x) => x.close);
  const hl = (n: number) => [c.slice(0, n).map((x) => x.high), c.slice(0, n).map((x) => x.low)] as const;

  it(`Hurst needs ${RAW_MIN_BARS.hurst} bars`, () => {
    expect(RAW_MIN_BARS.hurst).toBe(100);
    expect(hurstExponent(closes(99))).toBeNull();
    expect(hurstExponent(closes(100))).not.toBeNull();
  });
  it(`RSI(14) needs ${RAW_MIN_BARS.rsi} bars`, () => {
    expect(rsi(closes(RAW_MIN_BARS.rsi - 1), 14)).toBeNull();
    expect(rsi(closes(RAW_MIN_BARS.rsi), 14)).not.toBeNull();
  });
  it(`EMA(21) needs ${RAW_MIN_BARS.emaSlow} bars, and the regime pass computes ATRP only after it`, () => {
    expect(ema(closes(RAW_MIN_BARS.emaSlow - 1), 21)).toBeNull();
    expect(ema(closes(RAW_MIN_BARS.emaSlow), 21)).not.toBeNull();
    const [h, l] = hl(15);
    expect(atr(h, l, closes(15), 14)).not.toBeNull(); // ATR alone would need only 15 …
    const scoresAt = (n: number) => computeIndicatorScores({
      candles: c.slice(0, n), fundingRateAnnualized: 0, priceChange: 0, openInterest: 0,
    });
    expect(scoresAt(RAW_MIN_BARS.atrp - 1).atrp).toBeNull(); // … but the scorer reads it after EMA21
    expect(scoresAt(RAW_MIN_BARS.atrp).atrp).not.toBeNull();
    expect(RAW_MIN_BARS.atrp).toBe(RAW_MIN_BARS.emaSlow);
  });
});

// ── AC1.1 (b) + AC1.2: through getTradeSignal, every arm, every field ──────────────────────

describe('AC1.1 — each arm\'s payload carries the scorer\'s own values (getTradeSignal, fixture candles)', () => {
  const ALL = scenarios();

  it('every captured payload on every arm equals the independently computed raw inputs', async () => {
    const hits = { emitted: 0, band: 0, hold: 0 };
    const codesSeen = new Set<string>();
    for (const s of ALL) {
      const r = await run(s);
      const want = expectedRaw(s);
      const payloads: Array<[keyof typeof hits, Record<string, any>]> = [
        ...r.emitted.map((p) => ['emitted', p] as [keyof typeof hits, Record<string, any>]),
        ...r.band.map((p) => ['band', p] as [keyof typeof hits, Record<string, any>]),
        ...r.hold.map((p) => ['hold', p] as [keyof typeof hits, Record<string, any>]),
      ];
      expect(payloads.length, `${s.id}: exactly one arm captured`).toBe(1);
      for (const [arm, p] of payloads) {
        hits[arm] += 1;
        expect(p.raw, `${s.id} (${arm}): raw`).toEqual(want);
        expectEveryNullCoded(p.raw, `${s.id} (${arm})`);
        expect(p.regime, `${s.id} (${arm}): regime is the served label`).toBe(r.response.regime);
        for (const code of parseMissing(p.raw.rawMissing).values()) codesSeen.add(code);
        if (arm === 'emitted') {
          // The emitted arm's pre-existing rsi_value / funding_z / rule_config_id project from the
          // SAME derivation — one value, never two.
          expect(p.capture.rsiValue, `${s.id}: capture.rsiValue`).toBe(p.raw.rsiValue);
          expect(p.capture.fundingZ, `${s.id}: capture.fundingZ`).toBe(p.raw.fundingZ);
          expect(p.stamp.ruleConfigId, `${s.id}: stamp.ruleConfigId`).toBe(p.raw.ruleConfigId);
        }
      }
    }
    // COVERAGE GUARD — a run that never reached an arm proves nothing about it.
    for (const [arm, n] of Object.entries(hits)) expect(n, `coverage: ${arm} (${JSON.stringify(hits)})`).toBeGreaterThan(0);
    for (const code of ['insufficient_bars', 'insufficient_history', 'lookup_failed', 'no_open_interest',
      'no_prior_snapshot', 'no_prev_day_price', 'no_volume']) {
      expect(codesSeen.has(code), `coverage: code ${code} reached end to end`).toBe(true);
    }
  }, 120_000);

  it('AC1.2 — the served response is identical with capture on and with the kill switch off', async () => {
    for (const s of ALL.slice(0, 8)) {
      const on = await run(s, { SCORER_INPUT_CAPTURE_ENABLED: undefined });
      const off = await run(s, { SCORER_INPUT_CAPTURE_ENABLED: '0' });
      expect(off.response, `${s.id}: response`).toEqual(on.response);
      const served = JSON.stringify(on.response);
      for (const col of [...RAW_NULLABLE_COLUMNS, 'squeeze_flag', 'candle_basis', 'regime', 'rule_config_id', 'raw_missing', 'rawMissing', 'sigmaAtrp', 'emaSpreadFrac']) {
        if (col === 'regime') continue; // the public label, served before this wave
        expect(served.includes(`"${col}"`), `${s.id}: ${col} must not be served`).toBe(false);
      }
    }
  }, 120_000);
});

// ── The seams carry `raw` to the writer, under the ONE kill switch ────────────────────────

describe('the three seams pass raw through to their writer', () => {
  const RAW = deriveRawDecisionInputs(BASE);
  const PARTS = {
    rsiScore: 40, emaScore: 0, fundingScore: 0, oiScore: 20, volumeScore: 10,
    raw0: 17, fundingDelta: 0, hurstDelta: 0, squeezeDelta: 0, rawFinal: 17,
    fundingAdjustCode: 0, hurstAdjustCode: 0, squeezeAdjustCode: 0,
  };
  const flush = () => new Promise((r) => setTimeout(r, 20));
  const ENV = ['SCORER_CAPTURE_TEST', 'HOLD_CAPTURE_TEST', 'BAND_CAPTURE_TEST', 'SCORER_INPUT_CAPTURE_ENABLED'] as const;
  const prior = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  afterAll(() => { for (const k of ENV) { if (prior[k] === undefined) delete process.env[k]; else process.env[k] = prior[k]; } });

  it('emitted, band and hold seams hand the writer the same raw object', async () => {
    process.env.SCORER_CAPTURE_TEST = '1';
    process.env.HOLD_CAPTURE_TEST = '1';
    process.env.BAND_CAPTURE_TEST = '1';
    delete process.env.SCORER_INPUT_CAPTURE_ENABLED;
    vi.clearAllMocks();
    const si = await vi.importActual<typeof import('../../src/lib/scorer-input-capture.js')>('../../src/lib/scorer-input-capture.js');
    const bs = await vi.importActual<typeof import('../../src/lib/band-signal-capture.js')>('../../src/lib/band-signal-capture.js');
    const hd = await vi.importActual<typeof import('../../src/lib/hold-decision-capture.js')>('../../src/lib/hold-decision-capture.js');
    const now = Math.floor(Date.now() / 1000);
    si.recordScorerInputCapture({
      decidedAt: now, signalHash: 'h', coin: 'BTC', signal: 'BUY', confidence: 60, timeframe: '1h', exchange: 'HL',
      regime: 'RANGING', isBotInternal: false, parts: PARTS,
      stamp: { verdictRuleVersion: 2, ruleConfigId: RAW.ruleConfigId },
      capture: { trendDecisive: false, v1Signal: 'BUY', v1RawFinal: 17, verdictM: 'BUY', verdictF: 'BUY', verdictH: 'BUY', rsiValue: RAW.rsiValue, rsiScorePre: 0, fundingZ: RAW.fundingZ },
      raw: RAW,
    });
    bs.recordBandSignalCapture({
      decidedAt: now, coin: 'BTC', signal: 'BUY', confidence: 47, timeframe: '1h', exchange: 'HL', regime: 'RANGING',
      priceAtSignal: 100, isBotInternal: false, parts: PARTS, verdictRuleVersion: 2, raw: RAW,
    });
    hd.recordHoldDecision({
      decidedAt: now, coin: 'BTC', timeframe: '1h', exchange: 'HL', regime: 'RANGING', wouldBeSide: 1, confidence: 30,
      priceAtDecision: 100, isBotInternal: false, suppressionReason: 'below_threshold', parts: PARTS, raw: RAW,
    });
    await flush();
    expect(vi.mocked(perfDb.recordScorerInputs).mock.calls[0]?.[0]?.raw, 'emitted seam').toBe(RAW);
    expect(vi.mocked(perfDb.recordHoldDecisionImpl).mock.calls[0]?.[0]?.raw, 'hold seam').toBe(RAW);
    const bandArgs = vi.mocked(perfDb.recordBandSignal).mock.calls[0] as unknown[] | undefined;
    expect(bandArgs?.[bandArgs.length - 1], 'band seam (trailing raw argument)').toBe(RAW);
  });

  it('kill switch off → the emitted seam does not reach its writer at all', async () => {
    process.env.SCORER_CAPTURE_TEST = '1';
    process.env.SCORER_INPUT_CAPTURE_ENABLED = '0';
    vi.clearAllMocks();
    const si = await vi.importActual<typeof import('../../src/lib/scorer-input-capture.js')>('../../src/lib/scorer-input-capture.js');
    si.recordScorerInputCapture({
      decidedAt: 1, signalHash: 'h', coin: 'BTC', signal: 'BUY', confidence: 60, timeframe: '1h', exchange: 'HL',
      regime: 'RANGING', isBotInternal: false, parts: PARTS,
      stamp: { verdictRuleVersion: 2, ruleConfigId: RAW.ruleConfigId },
      capture: { trendDecisive: false, v1Signal: 'BUY', v1RawFinal: 17, verdictM: 'BUY', verdictF: 'BUY', verdictH: 'BUY', rsiValue: null, rsiScorePre: 0, fundingZ: null },
      raw: RAW,
    });
    await flush();
    expect(vi.mocked(perfDb.recordScorerInputs)).not.toHaveBeenCalled();
  });
});

// ── AC1.3: the writers, read back column by column (SQLite fixture backend) ───────────────

const RAW_COLS = [
  'ema_spread_frac', 'funding_per_hour', 'oi_change_pct_contracts', 'price_change_frac', 'volume_ratio',
  'hurst_value', 'squeeze_flag', 'sigma_atrp', 'candle_basis', 'raw_missing', 'rsi_value', 'funding_z', 'rule_config_id',
] as const;

/** The row each writer must produce, as SQLite returns it (booleans are 0/1 there). */
function expectedRow(raw: RawDecisionInputs): Record<(typeof RAW_COLS)[number], unknown> {
  return {
    ema_spread_frac: raw.emaSpreadFrac,
    funding_per_hour: raw.fundingPerHour,
    oi_change_pct_contracts: raw.oiChangePctContracts,
    price_change_frac: raw.priceChangeFrac,
    volume_ratio: raw.volumeRatio,
    hurst_value: raw.hurstValue,
    squeeze_flag: raw.squeezeFlag ? 1 : 0,
    sigma_atrp: raw.sigmaAtrp,
    candle_basis: raw.candleBasis,
    raw_missing: raw.rawMissing,
    rsi_value: raw.rsiValue,
    funding_z: raw.fundingZ,
    rule_config_id: raw.ruleConfigId,
  };
}

describe.skipIf(ON_POSTGRES)('AC1.3 — every writer persists every raw column (named per arm and column)', () => {
  // Distinct values per field, so a transposed positional bind cannot pass by coincidence.
  const RAW_FULL = deriveRawDecisionInputs(BASE);
  const RAW_GAPS = deriveRawDecisionInputs(withScores(
    { hurstVal: null, barCount: 99, volumeRatio: null, squeezeActive: false },
    { fundingZ: null, oiChangePctContracts: null, prevDayPx: 0, candleBasis: 'live' },
  ));
  const PARTS = {
    rsiScore: 40, emaScore: 0, fundingScore: 0, oiScore: 20, volumeScore: 10,
    raw0: 17, fundingDelta: 0, hurstDelta: 0, squeezeDelta: 0, rawFinal: 17,
    fundingAdjustCode: 0, hurstAdjustCode: 0, squeezeAdjustCode: 0,
  };
  let real: typeof import('../../src/lib/performance-db.js');
  const priorKill = process.env.SCORER_INPUT_CAPTURE_ENABLED;
  const priorPath = process.env.PERFORMANCE_DB_PATH;
  // Its own DB file: never a developer's ~/.crypto-quant-signal DB, and no race with another
  // file's writes. The backend resolves the path lazily, at its first write below.
  beforeAll(() => {
    process.env.PERFORMANCE_DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cqs-raw-inputs-')), 'performance.db');
  });
  afterAll(() => {
    if (priorKill === undefined) delete process.env.SCORER_INPUT_CAPTURE_ENABLED; else process.env.SCORER_INPUT_CAPTURE_ENABLED = priorKill;
    try { real?.closeDb(); } catch { /* ignore */ }
    if (priorPath === undefined) delete process.env.PERFORMANCE_DB_PATH; else process.env.PERFORMANCE_DB_PATH = priorPath;
  });

  beforeEach(async () => {
    delete process.env.SCORER_INPUT_CAPTURE_ENABLED;
    real = await vi.importActual<typeof import('../../src/lib/performance-db.js')>('../../src/lib/performance-db.js');
  });

  const read = async (table: string, key: string, val: string) => (await real.dbQuery<Record<string, unknown>>(
    `SELECT ${RAW_COLS.join(', ')} FROM ${table} WHERE ${key} = ?`, [val],
  ));

  function expectRow(table: string, row: Record<string, unknown> | undefined, raw: RawDecisionInputs): void {
    expect(row, `${table}: the writer wrote no row`).toBeDefined();
    const want = expectedRow(raw);
    for (const col of RAW_COLS) expect(row![col], `${table}.${col}`).toEqual(want[col]);
  }

  it.each([['full', RAW_FULL], ['gaps', RAW_GAPS]] as const)('signal_scorer_inputs (emitted arm) — %s', async (tag, raw) => {
    const hash = `raw-ssi-${tag}`;
    real.recordScorerInputs({
      decidedAt: 1_790_000_000, signalHash: hash, coin: 'BTC', signal: 'BUY', confidence: 60, timeframe: '1h',
      exchange: 'HL', regime: 'RANGING', arm: 'request', isBotInternal: false, parts: PARTS,
      stamp: { verdictRuleVersion: 2, ruleConfigId: raw.ruleConfigId },
      capture: { trendDecisive: false, v1Signal: 'BUY', v1RawFinal: 17, verdictM: 'BUY', verdictF: 'BUY', verdictH: 'BUY', rsiValue: raw.rsiValue, rsiScorePre: 0, fundingZ: raw.fundingZ },
      raw,
    });
    expectRow('signal_scorer_inputs', (await read('signal_scorer_inputs', 'signal_hash', hash))[0], raw);
  });

  it.each([['full', RAW_FULL], ['gaps', RAW_GAPS]] as const)('band_signals (band arm) — %s', async (tag, raw) => {
    const coin = `RAWBAND_${tag}`;
    real.recordBandSignal(coin, 'BUY', 47, '1h', 100, 'HL', 'RANGING', 'request', false, PARTS, 2, raw);
    expectRow('band_signals', (await read('band_signals', 'coin', coin))[0], raw);
  });

  it.each([['full', RAW_FULL], ['gaps', RAW_GAPS]] as const)('hold_decisions (hold arm) — %s', async (tag, raw) => {
    const coin = `RAWHOLD_${tag}`;
    real.recordHoldDecisionImpl({
      decidedAt: 1_790_000_000, coin, timeframe: '1h', exchange: 'HL', regime: 'RANGING', wouldBeSide: 1,
      confidence: 30, priceAtDecision: 100, arm: 'request', isBotInternal: false, suppressionReason: 'below_threshold',
      parts: PARTS, raw,
    });
    expectRow('hold_decisions', (await read('hold_decisions', 'coin', coin))[0], raw);
  });

  it('AC1.2 — kill switch off: band and hold write the decision row but NO raw value', async () => {
    process.env.SCORER_INPUT_CAPTURE_ENABLED = '0';
    real.recordBandSignal('RAWBAND_OFF', 'BUY', 47, '1h', 100, 'HL', 'RANGING', 'request', false, PARTS, 2, RAW_FULL);
    real.recordHoldDecisionImpl({
      decidedAt: 1_790_000_000, coin: 'RAWHOLD_OFF', timeframe: '1h', exchange: 'HL', regime: 'RANGING', wouldBeSide: 1,
      confidence: 30, priceAtDecision: 100, arm: 'request', isBotInternal: false, suppressionReason: 'below_threshold',
      parts: PARTS, raw: RAW_FULL,
    });
    for (const [table, coin] of [['band_signals', 'RAWBAND_OFF'], ['hold_decisions', 'RAWHOLD_OFF']] as const) {
      const rows = await read(table, 'coin', coin);
      expect(rows.length, `${table}: the decision row itself is still written`).toBe(1);
      for (const col of RAW_COLS) expect(rows[0][col], `${table}.${col} with capture off`).toBeNull();
    }
  });
});

// ── AC1.4: migration 059 up → down → up on a real Postgres ─────────────────────────────────

describe('AC1.4 — migration 059 round-trips clean on Postgres (PGlite), over the migrations that built the tables', () => {
  const mig = (f: string) => fs.readFileSync(path.join(ROOT, 'migrations', f), 'utf8');
  const UP = mig('059_raw_decision_inputs.sql');
  const DOWN = mig('059_raw_decision_inputs.down.sql');
  const SHARED = ['ema_spread_frac', 'funding_per_hour', 'oi_change_pct_contracts', 'price_change_frac', 'volume_ratio',
    'hurst_value', 'squeeze_flag', 'sigma_atrp', 'candle_basis', 'raw_missing'];
  const SIBLING = ['rsi_value', 'funding_z', 'rule_config_id'];
  const TYPE: Record<string, string> = {
    ema_spread_frac: 'double precision', funding_per_hour: 'double precision', oi_change_pct_contracts: 'double precision',
    price_change_frac: 'double precision', volume_ratio: 'double precision', hurst_value: 'double precision',
    squeeze_flag: 'boolean', sigma_atrp: 'double precision', candle_basis: 'text', raw_missing: 'text',
    rsi_value: 'double precision', funding_z: 'double precision', rule_config_id: 'text',
  };

  it('up adds every column nullable with no default; down removes only them; up again is clean', async () => {
    const db = new PGlite();
    try {
      // The roles and parents the real migrations reference, then the real chain that built the tables.
      await db.exec(`CREATE ROLE algovault_app; CREATE ROLE algovault_autopilot; CREATE ROLE aoe_readonly;
        CREATE TABLE request_log (timestamp BIGINT, timeframe TEXT);
        CREATE TABLE signals (id SERIAL PRIMARY KEY);`);
      for (const f of ['032_hold_decision_capture.sql', '035_signal_band_capture.sql', '036_scorer_input_capture.sql', '046_verdict_rule_registry.sql']) {
        await db.exec(mig(f));
      }
      const cols = async (t: string) => (await db.query<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>(
        `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = $1`, [t],
      )).rows;
      const before = { hold: await cols('hold_decisions'), band: await cols('band_signals'), ssi: await cols('signal_scorer_inputs') };
      const want: Record<string, string[]> = {
        hold_decisions: [...SHARED, ...SIBLING],
        band_signals: [...SHARED, ...SIBLING],
        signal_scorer_inputs: SHARED, // rsi_value / funding_z / rule_config_id came with 046
      };

      for (const pass of ['up', 'up-again'] as const) {
        await db.exec(UP);
        for (const [t, list] of Object.entries(want)) {
          const got = new Map((await cols(t)).map((c) => [c.column_name, c]));
          for (const c of list) {
            expect(got.has(c), `${pass}: ${t}.${c} exists`).toBe(true);
            expect(got.get(c)!.data_type, `${pass}: ${t}.${c} type`).toBe(TYPE[c]);
            expect(got.get(c)!.is_nullable, `${pass}: ${t}.${c} nullable`).toBe('YES');
            expect(got.get(c)!.column_default, `${pass}: ${t}.${c} no default`).toBeNull();
          }
        }
        // The previously deployed INSERT shape still works across the ALTER.
        await db.exec(`INSERT INTO hold_decisions (decided_at, coin, timeframe, would_be_side, confidence, price_at_decision, arm, suppression_reason)
                       VALUES (1, 'X', '1h', 1, 30, 1.5, 'request', 'below_threshold')`);
        // And the new shape binds every type it declares.
        await db.query(
          `INSERT INTO band_signals (coin, signal, confidence, timeframe, price_at_signal, created_at, arm,
             ema_spread_frac, funding_per_hour, oi_change_pct_contracts, price_change_frac, volume_ratio, hurst_value,
             squeeze_flag, sigma_atrp, candle_basis, raw_missing, rsi_value, funding_z, rule_config_id)
           VALUES ('X', 'BUY', 47, '1h', 1.5, 1, 'request', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [0.01, 0.001, null, 0.02, 1.3, null, true, 0.012, 'closed', 'oi_change_pct_contracts=no_prior_snapshot,hurst_value=insufficient_bars', 55.5, null, 'c'.repeat(64)],
        );
        if (pass === 'up') {
          await db.exec(DOWN);
          const after = { hold: await cols('hold_decisions'), band: await cols('band_signals'), ssi: await cols('signal_scorer_inputs') };
          // The down removes exactly what the up added — 046's columns on the emitted arm survive it.
          expect(after.hold.map((c) => c.column_name).sort(), 'down: hold_decisions back to before').toEqual(before.hold.map((c) => c.column_name).sort());
          expect(after.band.map((c) => c.column_name).sort(), 'down: band_signals back to before').toEqual(before.band.map((c) => c.column_name).sort());
          expect(after.ssi.map((c) => c.column_name).sort(), 'down: signal_scorer_inputs back to before').toEqual(before.ssi.map((c) => c.column_name).sort());
        }
      }
    } finally {
      await db.close();
    }
  }, 60_000);
});
