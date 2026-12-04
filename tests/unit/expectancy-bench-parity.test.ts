// AOE-EXPECTANCY-BENCH-W1 CH1 — the bench held to the served path.
//   (a) bench-score.ts `scoreDecision` equals `getTradeSignal` (call, confidence, price, regime, refusal) case for case
//       on seeded synthetic inputs, under the served flags and under none: the composition is the served one.
//   (b) the served candle floor (SERVED_REQUIRED_CANDLES) is getTradeSignal's: 29 refused, 30 scored.
//   (c) FUNDING_ANNUALIZATION is the pinned Binance adapter's factor (getAssetContext on a stubbed venue).
//   (d) AC1.3 — archive-built inputs equal REST-built inputs field for field on the recorded sample, every difference
//       named with its cause and the value the bench uses (tests/fixtures/expectancy-bench/rest-parity.json).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../../src/lib/exchange-adapter.js', () => ({ getAdapter: vi.fn() }));
vi.mock('../../src/lib/performance-db.js', () => ({
  recordSignal: vi.fn(),
  recordFunding: vi.fn(),
  recordHoldCount: vi.fn(),
  getFundingZScore: vi.fn().mockReturnValue(null),
  isShortLivedScript: () => false,
  dbQuery: vi.fn().mockResolvedValue([]),
  dbExec: vi.fn().mockResolvedValue(undefined),
}));
const venue = vi.hoisted(() => ({ rate: '1' }));
vi.mock('../../src/lib/adapters/_upstream-fetch.js', async (orig) => {
  const m = await orig<typeof import('../../src/lib/adapters/_upstream-fetch.js')>();
  return {
    ...m,
    upstreamFetch: vi.fn(async (_cfg: unknown, req: { url: string }) => {
      const u = new URL(req.url);
      if (u.pathname === '/fapi/v1/premiumIndex') return [{ symbol: 'BTCUSDT', markPrice: '100', lastFundingRate: venue.rate, nextFundingTime: 0 }];
      if (u.pathname === '/fapi/v1/ticker/24hr') return [{ symbol: 'BTCUSDT', volume: '1', quoteVolume: '1', lastPrice: '100', prevClosePrice: '99', openPrice: '98' }];
      if (u.pathname === '/fapi/v1/openInterest') return { openInterest: '5' };
      throw new Error(`unexpected ${u.pathname}`);
    }),
  };
});

import { getTradeSignal } from '../../src/tools/get-trade-call.js';
import { getAdapter } from '../../src/lib/exchange-adapter.js';
import { resetLicenseCache } from '../../src/lib/license.js';
import { _setSnapshotForTest, _clearCache, _setScorerOverride } from '../../src/lib/cross-asset-grid.js';
import { InsufficientCandlesError } from '../../src/lib/errors.js';
import { BinanceAdapter } from '../../src/lib/adapters/binance.js';
import { mulberry32 } from '../../src/scripts/regime-diag/rng.js';
import type { Candle, ExchangeAdapter } from '../../src/types.js';
import { scoreDecision } from '../../src/scripts/expectancy/bench/bench-score.js';
import { FUNDING_ANNUALIZATION, type DecisionInputs } from '../../src/scripts/expectancy/bench/bench-window.js';
import { applyServedFlags, SERVED_FLAGS, SERVED_REQUIRED_CANDLES } from '../../src/scripts/expectancy/bench/bench-spec.js';
import { compareInputs, type ParityRecord } from '../../src/scripts/expectancy/bench/bench-parity.js';
import { goldenAssetContext } from '../fixtures/candle-basis-golden-inputs.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const FLAG_KEYS = Object.keys(SERVED_FLAGS);
const UNSET = Object.fromEntries(FLAG_KEYS.map((k) => [k, null])) as Record<string, string | null>;
const IV: Record<string, number> = { '3m': 180_000, '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000 };

/** One seeded scenario: a candle window (the bar in progress last) and the asset context a REST call returns. */
function scenario(seed: number) {
  const r = mulberry32(seed);
  const tf = Object.keys(IV)[Math.floor(r() * 5)];
  const iv = IV[tf];
  const n = r() < 0.15 ? 28 + Math.floor(r() * 5) : 60 + Math.floor(r() * 41);
  const formingOpen = Date.UTC(2026, 6, 1) + Math.floor(r() * 1000) * iv;
  const nowMs = formingOpen + Math.floor(r() * (iv / 60_000 - 1) + 1) * 60_000;
  const vol = r() < 0.3 ? 0.8 : 0.01;
  const thin = r() < 0.25;
  let px = 100 * (1 + r());
  const candles: Candle[] = [];
  for (let i = 0; i < n; i++) {
    const drift = (r() - 0.5 + (seed % 3 - 1) * 0.15) * vol * px;
    const o = px; px = Math.max(0.01, px + drift);
    const hi = Math.max(o, px) * (1 + r() * vol * 0.5), lo = Math.min(o, px) * (1 - r() * vol * 0.5);
    candles.push({ open: o, high: hi, low: lo, close: px, volume: thin && r() < 0.7 ? 0 : 1000 * r(), time: formingOpen - (n - 1 - i) * iv });
  }
  const fr = [0.00001, -0.005, 0.009, -0.0001, 0.0004][Math.floor(r() * 5)];
  const ctx = { ...goldenAssetContext('BTC'), funding: fr, fundingAnnualized: fr * FUNDING_ANNUALIZATION, openInterest: r() < 0.2 ? 0 : 5e6, prevDayPx: r() < 0.1 ? 0 : px * (0.95 + r() * 0.1) };
  const d: DecisionInputs = { coin: 'BTC', timeframe: tf, nowMs, candles, fundingRate: ctx.funding, fundingRateAnnualized: ctx.fundingAnnualized, openInterest: ctx.openInterest, prevDayPx: ctx.prevDayPx, fundingZScore: null };
  return { d, ctx };
}

async function served(sc: ReturnType<typeof scenario>): Promise<{ call: string; confidence: number; price: number; regime: string } | 'refused'> {
  const a: ExchangeAdapter = {
    getName: () => 'MockExchange',
    getCandles: vi.fn().mockResolvedValue(sc.d.candles.map((c) => ({ ...c }))),
    getAssetContext: vi.fn().mockResolvedValue(sc.ctx),
    getPredictedFundings: vi.fn().mockResolvedValue([]),
    getFundingHistory: vi.fn().mockResolvedValue([]),
    getCurrentPrice: vi.fn().mockResolvedValue(sc.d.candles[sc.d.candles.length - 1].close),
  };
  vi.mocked(getAdapter).mockReturnValue(a);
  vi.setSystemTime(sc.d.nowMs);
  try {
    const r = await getTradeSignal({ coin: 'BTC', timeframe: sc.d.timeframe, exchange: 'BINANCE', internal: true });
    return { call: r.call, confidence: r.confidence, price: r.price, regime: r.regime as string };
  } catch (e) {
    if (e instanceof InsufficientCandlesError) return 'refused';
    throw e;
  }
}

describe('(a)+(b) scoreDecision equals getTradeSignal, case for case', () => {
  let prior: Record<string, string | undefined>;
  beforeEach(() => {
    prior = applyServedFlags(process.env, UNSET);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.clearAllMocks();
    resetLicenseCache();
    process.env.CQS_API_KEY = 'test-key';
    _clearCache(); _setScorerOverride(null); _setSnapshotForTest([]);
  });
  afterEach(() => {
    vi.useRealTimers();
    _clearCache(); _setScorerOverride(null);
    applyServedFlags(process.env, prior as Record<string, string | null>);
  });

  for (const [label, flags] of [['served flags', SERVED_FLAGS], ['no flags', UNSET]] as const) {
    it(`${label}: 120 seeded scenarios (call, confidence, price, regime; a refusal is a refusal)`, async () => {
      applyServedFlags(process.env, flags);
      const tally = { BUY: 0, SELL: 0, HOLD: 0, refused: 0 };
      for (let s = 1; s <= 120; s++) {
        const sc = scenario(s * 7919 + (label === 'no flags' ? 1 : 0));
        const want = await served(sc);
        const got = scoreDecision(sc.d);
        if (want === 'refused') { expect(got, `seed ${s}`).toBeNull(); tally.refused++; continue; }
        expect(got, `seed ${s}`).not.toBeNull();
        expect(JSON.stringify({ call: got!.signal, confidence: got!.confidence, price: got!.price, regime: got!.regime }), `seed ${s}`).toBe(JSON.stringify(want));
        tally[want.call as 'BUY' | 'SELL' | 'HOLD']++;
      }
      // the sample reaches every branch the comparison is about
      expect(tally.refused).toBeGreaterThan(0);
      expect(tally.HOLD).toBeGreaterThan(0);
      expect(tally.BUY + tally.SELL).toBeGreaterThan(0);
    }, 60_000);
  }

  it(`the candle floor: ${SERVED_REQUIRED_CANDLES - 1} closed bars refused, ${SERVED_REQUIRED_CANDLES} scored (closed basis)`, async () => {
    applyServedFlags(process.env, SERVED_FLAGS);
    for (const closed of [SERVED_REQUIRED_CANDLES - 1, SERVED_REQUIRED_CANDLES]) {
      const sc = scenario(4242);
      const iv = IV[sc.d.timeframe];
      const formingOpen = Math.floor(sc.d.nowMs / iv) * iv;
      const candles = Array.from({ length: closed + 1 }, (_, i) => ({ open: 100, high: 101 + (i % 3), low: 99, close: 100 + (i % 5) / 10, volume: 10, time: formingOpen - (closed - i) * iv }));
      const sc2 = { ...sc, d: { ...sc.d, candles } };
      const want = await served(sc2);
      const got = scoreDecision(sc2.d);
      if (closed < SERVED_REQUIRED_CANDLES) { expect(want).toBe('refused'); expect(got).toBeNull(); } else { expect(want).not.toBe('refused'); expect(got).not.toBeNull(); }
    }
  });
});

describe('(c) FUNDING_ANNUALIZATION is the pinned Binance adapter\'s factor', () => {
  it('getAssetContext on a stubbed venue: lastFundingRate 1 → fundingAnnualized = FUNDING_ANNUALIZATION', async () => {
    venue.rate = '1';
    const ctx = await new BinanceAdapter().getAssetContext('BTC');
    expect(ctx.funding).toBe(1);
    expect(ctx.fundingAnnualized).toBe(FUNDING_ANNUALIZATION);
    expect(ctx.prevDayPx).toBe(98);
  });
});

describe('(d) AC1.3 — archive-built inputs vs REST-built inputs on the recorded sample', () => {
  const load = (): { samples: ParityRecord[]; namedCauses: Record<string, string> } =>
    JSON.parse(readFileSync(join(HERE, '..', 'fixtures', 'expectancy-bench', 'rest-parity.json'), 'utf8'));
  it('≥ 20 sampled (coin, tf, t) from the last month', () => {
    const rec = load();
    expect(rec.samples.length).toBeGreaterThanOrEqual(20);
    expect(new Set(rec.samples.map((s) => `${s.coin}|${s.timeframe}|${s.nowMs}`)).size).toBe(rec.samples.length);
  });
  it('every field equal, or different with a named cause and the value the bench uses', () => {
    const rec = load();
    for (const s of rec.samples) {
      const diffs = compareInputs(s.archive, s.rest);
      for (const f of diffs) {
        expect(rec.namedCauses[f], `${s.coin} ${s.timeframe} ${s.nowMs}: ${f} differs without a named cause`).toBeTruthy();
        expect(s.benchUses[f], `${s.coin} ${s.timeframe} ${s.nowMs}: ${f} has no recorded bench value`).toBeDefined();
      }
      expect(diffs.sort()).toEqual([...s.differs].sort());
    }
  });
});
