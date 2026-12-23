/**
 * hl-market-resolution.test.ts — OPS-CANDLE-REQUEST-OWNER-DERIVATION-W1 CH1.
 *
 * WHY THIS EXISTS. Every per-coin Hyperliquid request names a MARKET: a HIP-3 perp on dex `xyz` is `xyz:<coin>`, a
 * standard perp is `<coin>`, and HL answers the wrong one with HTTP 500 (measured 2026-10-18: `xyz:SPCX` 200,
 * `SPCX` 500). Twelve call sites used to choose the market themselves — four from the static seed behind
 * `getDexForCoin`, which only a WARMED process extends with HL's live list — so every fill and label script asked
 * for the standard market, and ~2.7k published signals on 8 xyz coins went unfilled for five months. The adapter
 * now names the market from HL's own listing (`resolveHlMarket`); callers name the coin.
 *
 * What is pinned, against HL's transport stubbed at the ONE chokepoint (`upstreamFetch`) in a COLD process —
 * `warmTierCaches` never runs here, which is exactly the state every script was in:
 *   AC1  the adapter names `xyz:SPCX` / `SPX` / `BTC` whatever `dex` a caller passes, through every per-coin
 *        method; a coin HL lists nowhere gets NO request; executed again through two call sites' own code
 *        (the directional labeler's page probe, the TradFi funding fan-out); and a census of EVERY call
 *        expression in src/ proves no caller hands the adapter a market.
 *   AC2  fail-closed: a listing that cannot be had is a typed error and no request — never a default market.
 *        Each assertion was broken deliberately (the four AC2 breaks + a site re-passing a market) and seen red.
 *
 * OPS-ASSET-CLASS-TOTALITY-W2 CH1 added the second half of the same derivation: HL lists `STX` twice (the coin, and a
 * stock on dex xyz since 2026-12-09), and one name must mean one contract. The naming rules and their readers
 * (the scan universe, the open-interest ranking, the seeder's coin list, the asset-class detector, the funding label)
 * are pinned at the end.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

type HlBody = { type?: string; dex?: string; coin?: string; startTime?: number; req?: { coin?: string; interval?: string; startTime?: number } };

const { hl } = vi.hoisted(() => {
  // Per-market context prices, so a context read from the WRONG universe is visible in the value.
  const PX: Record<string, string> = {
    BTC: '100000', SPX: '6000', kPEPE: '0.01', MATIC: '0.5', GOLD: '1', 'xyz:SPCX': '42', 'xyz:GOLD': '2400',
    STX: '0.6', 'xyz:STX': '900',
  };
  const FUNDING: Record<string, string> = { 'xyz:SPCX': '0.0005' };
  const state = {
    standard: [] as string[],
    xyz: [] as string[],
    delisted: new Set<string>(),
    /** Prices that differ from `PX`. Every market has 1,000 contracts open, so the price orders them by open interest. */
    price: {} as Record<string, string>,
    /** When set, every metaAndAssetCtxs read throws what it returns (HL refusing, or our own budget). */
    metaFailure: null as null | (() => Error),
    /** When a market's first funding was paid, or what HL answers instead to a request for its records since `from`. */
    firstFunding: {} as Record<string, number | ((from: number) => unknown)>,
    /** The markets in HL's `predictedFundings` answer. */
    fundings: [] as string[],
    /** How many hourly bars a candle answer holds. */
    bars: 3,
    requests: [] as HlBody[],
    /** What each of them reserves of the weight budget. */
    weights: [] as (number | undefined)[],
    reset(): void {
      state.standard = ['BTC', 'SPX', 'kPEPE', 'MATIC'];
      state.xyz = ['xyz:SPCX', 'xyz:GOLD'];
      state.delisted = new Set(['MATIC']);
      state.price = {};
      state.metaFailure = null;
      state.firstFunding = {};
      state.fundings = [];
      state.bars = 3;
      state.requests = [];
      state.weights = [];
    },
    of(type: string): HlBody[] { return state.requests.filter((b) => b.type === type); },
    /** The naming read, `fundingHistory` from time 0, told apart from a caller's funding. */
    isAgeRead(b: HlBody): boolean { return b.type === 'fundingHistory' && b.startTime === 0; },
    ageReads(): string[] { return state.requests.filter(state.isAgeRead).map((b) => b.coin ?? '<none>').sort(); },
    candleCoins(): string[] { return state.of('candleSnapshot').map((b) => b.req?.coin ?? '<none>'); },
    metaReads(dex: 'standard' | 'xyz'): number {
      return state.of('metaAndAssetCtxs').filter((b) => (b.dex === 'xyz' ? 'xyz' : 'standard') === dex).length;
    },
    answer(url: string, rawBody?: string, weight?: number): unknown {
      if (!url.includes('api.hyperliquid.xyz')) throw new Error(`hl-market-resolution: no venue but HL is modelled (${url})`);
      const body = JSON.parse(rawBody ?? '{}') as HlBody;
      state.requests.push(body);
      state.weights.push(weight);
      if (body.type === 'metaAndAssetCtxs') {
        if (state.metaFailure) throw state.metaFailure();
        const names = body.dex === 'xyz' ? state.xyz : state.standard;
        return [
          { universe: names.map((name) => ({ name, ...(state.delisted.has(name) ? { isDelisted: true } : {}) })) },
          names.map((name) => {
            const px = state.price[name] ?? PX[name] ?? '1';
            return { funding: FUNDING[name] ?? '0.0001', openInterest: '1000', prevDayPx: px, dayNtlVlm: '1000000', oraclePx: px, markPx: px };
          }),
        ];
      }
      if (body.type === 'allPerpMetas') { // every dex in one answer; the dexes this product does not trade come too
        if (state.metaFailure) throw state.metaFailure();
        return [state.standard, state.xyz, ['flx:NVDA']]
          .map((names) => ({ universe: names.map((name) => ({ name, ...(state.delisted.has(name) ? { isDelisted: true } : {}) })) }));
      }
      if (body.type === 'fundingHistory') {
        const first = state.firstFunding[body.coin ?? ''];
        if (typeof first === 'function') return first(body.startTime ?? 0);
        if (!state.isAgeRead(body)) return [{ time: 1, coin: body.coin, fundingRate: '0.0001', premium: '0' }];
        if (first === undefined) throw new Error('HL API 500: Internal Server Error');
        return Array.from({ length: 3 }, (_, i) => ({ time: first + i * 3_600_000, coin: body.coin, fundingRate: '0.0001', premium: '0' }));
      }
      if (body.type === 'candleSnapshot') {
        // Hourly bars ending at the slot of the request's end, as HL answers [startTime, endTime ?? now]. A
        // fixed past instant would read as a stale venue window to a SERVING read (no endTime), which the getAdapter
        // seam refuses (OPS-SERVED-CANDLE-TRUTH-W1 CH1); the labeler's probe below is one.
        const end = (body.req as { endTime?: number } | undefined)?.endTime ?? Date.now();
        const t0 = Math.floor(end / 3_600_000) * 3_600_000 - (state.bars - 1) * 3_600_000;
        return Array.from({ length: state.bars }, (_, i) => ({ t: t0 + i * 3_600_000, o: '1', h: '1', l: '1', c: '1', v: '1' }));
      }
      if (body.type === 'predictedFundings') {
        const venue = (fundingRate: string, hours: number) => ({ fundingRate, nextFundingTime: 1, fundingIntervalHours: hours });
        return state.fundings.map((name) => [name, [['HlPerp', venue('0.0000125', 1)], ['BinPerp', venue('0.0004', 8)], ['BybitPerp', null]]]);
      }
      throw new Error(`hl-market-resolution: unmodelled HL info type ${String(body.type)}`);
    },
  };
  return { hl: state };
});

vi.mock('../../src/lib/adapters/_upstream-fetch.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/adapters/_upstream-fetch.js')>()),
  upstreamFetch: vi.fn(async (_cfg: unknown, req: { url: string; body?: string; weightHint?: number }) => hl.answer(req.url, req.body, req.weightHint)),
}));

import {
  HyperliquidAdapter,
  HlMarketAmbiguousError,
  HlMarketNotListedError,
  HlMarketUnavailableError,
  buildHlMarketListing,
  fetchHlMarketListing,
  hlClaimedName,
  listHlMarkets,
  readHlMarketListing,
  resolveHlMarket,
  HL_MARKET_TTL_MS,
  _resetHyperliquidMetaCache,
  _resetHyperliquidPredictedFundingsCache,
} from '../../src/lib/adapters/hyperliquid.js';
import { _resetOiRankingCache, getTopAssetsByOI } from '../../src/lib/oi-ranking.js';
import { warmTierCaches } from '../../src/lib/asset-tiers.js';
import { WeightBudgetSkipError } from '../../src/lib/upstream-weight-budget.js';
import { UpstreamRateLimitError } from '../../src/lib/errors.js';
import { marketUnserved } from '../../src/scripts/backfill-directional-labels.js';
import { fetchTradFiFundingByVenue, _clearTradFiFundingCache } from '../../src/lib/tradfi-funding.js';
import { fetchVenueUniverse } from '../../src/lib/exchange-universe.js';
import { UNIVERSE_FETCHERS } from '../../src/scripts/seed-signals.js';
import { getMarketRegime } from '../../src/tools/get-market-regime.js';
import {
  buildAssetClassSnapshot,
  collectVenueRecords,
  FIELD_VENUES,
  getAssetClass,
  warmAssetClasses,
  _clearAssetClassCache,
  _detectorForTest,
  _setDetectorsForTest,
} from '../../src/lib/asset-class-detection.js';
import type { DexType } from '../../src/types.js';

const START = 1_780_000_000_000;
const END = START + 10 * 3_600_000;
const DEX_ARGS: (DexType | undefined)[] = [undefined, 'standard', 'xyz'];
/** The three coins the AC names, and the market HL lists each under. */
const PARITY: [coin: string, market: string][] = [['SPCX', 'xyz:SPCX'], ['SPX', 'SPX'], ['BTC', 'BTC']];

const adapter = new HyperliquidAdapter();

beforeEach(() => {
  hl.reset();
  _resetHyperliquidMetaCache();
  _resetHyperliquidPredictedFundingsCache();
  _clearTradFiFundingCache();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('AC1 — a COLD process names the market from HL\'s own listing', () => {
  it('the process is cold: HL\'s listing was never loaded', () => {
    // This is the state every fill and label script was in. The retired router answered `standard` for SPCX here.
    expect(readHlMarketListing()).toBeNull();
  });

  it('getCandles names xyz:SPCX / SPX / BTC whatever `dex` the caller passes', async () => {
    for (const [coin, market] of PARITY) {
      for (const dex of DEX_ARGS) {
        hl.requests = [];
        const candles = await adapter.getCandles(coin, '1h', START, dex, END);
        expect(hl.candleCoins(), `${coin} dex=${String(dex)}`).toEqual([market]);
        expect(candles.length).toBe(3);
      }
    }
  });

  it('getAssetContext and getCurrentPrice read the coin\'s context from its own universe, whatever `dex` is passed', async () => {
    const px: Record<string, number> = { SPCX: 42, SPX: 6000, BTC: 100000 };
    for (const [coin] of PARITY) {
      for (const dex of DEX_ARGS) {
        const ctx = await adapter.getAssetContext(coin, dex);
        expect(ctx.coin).toBe(coin);
        expect(ctx.markPx, `${coin} dex=${String(dex)}`).toBe(px[coin]);
        expect(await adapter.getCurrentPrice(coin, dex)).toBe(px[coin]);
      }
    }
  });

  it('getFundingHistory requests the resolved market', async () => {
    for (const [coin, market] of PARITY) {
      hl.requests = [];
      await adapter.getFundingHistory(coin, START);
      expect(hl.of('fundingHistory').map((b) => b.coin)).toEqual([market]);
    }
  });

  it('a coin HL lists in NEITHER universe gets no request — an empty series, or a typed error where a value is required', async () => {
    await adapter.getCandles('SPCX', '1h', START, undefined, END); // warm the listing so only per-coin requests remain
    hl.requests = [];
    expect(await adapter.getCandles('NOPE', '1h', START, undefined, END)).toEqual([]);
    expect(await adapter.getCandles('NOPE', '1h', START, 'xyz', END)).toEqual([]);
    await expect(adapter.getAssetContext('NOPE')).rejects.toBeInstanceOf(HlMarketNotListedError);
    await expect(adapter.getAssetContext('NOPE')).rejects.toThrow('NOPE not found on Hyperliquid');
    expect(await adapter.getCurrentPrice('NOPE')).toBeNull();
    expect(await adapter.getFundingHistory('NOPE', START)).toEqual([]);
    expect(hl.requests).toEqual([]);
  });

  it('a request carries HL\'s own spelling, however the coin is spelled; delisted markets stay listed', async () => {
    await adapter.getCandles('kPEPE', '1h', START, undefined, END);
    await adapter.getCandles('KPEPE', '1h', START, undefined, END); // HL answers `KPEPE` itself with HTTP 500 — never asked
    await adapter.getCandles('MATIC', '1d', START, undefined, END); // delisted, still served (MATIC 1d, 200)
    expect(hl.candleCoins()).toEqual(['kPEPE', 'kPEPE', 'MATIC']);
  });

  it('one listing serves every request: single-flight, ONE read per universe for a concurrent burst', async () => {
    const coins = ['SPCX', 'SPX', 'BTC', 'GOLD', 'kPEPE', 'NOPE'];
    await Promise.all(Array.from({ length: 30 }, (_, i) => adapter.getCandles(coins[i % coins.length], '1h', START, undefined, END)));
    expect(hl.metaReads('standard')).toBe(1);
    expect(hl.metaReads('xyz')).toBe(1);
    expect(hl.candleCoins().filter((c) => c === 'NOPE')).toEqual([]);
    expect(new Set(hl.candleCoins())).toEqual(new Set(['xyz:SPCX', 'SPX', 'BTC', 'xyz:GOLD', 'kPEPE']));
  });

  it('a new listing is picked up within the 10-min TTL — HL\'s listing, never a seed, decides', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    expect(await resolveHlMarket('NEWCO')).toBeNull();
    hl.xyz = [...hl.xyz, 'xyz:NEWCO'];
    vi.setSystemTime(START + 10 * 60_000 + 1);
    expect(await resolveHlMarket('NEWCO')).toEqual({ coin: 'NEWCO', market: 'xyz:NEWCO', dex: 'xyz' });
  });
});

describe('AC1 — every HL call site hands the adapter the coin, never a market', () => {
  it('executed through the directional labeler\'s own page probe (marketUnserved → getCandles)', async () => {
    expect(await marketUnserved('HL', 'SPCX', '1h')).toBe(false);
    expect(hl.candleCoins()).toEqual(['xyz:SPCX']);
    hl.requests = [];
    expect(await marketUnserved('HL', 'NOPE', '1h')).toBe(false);
    expect(hl.candleCoins()).toEqual([]); // no request for a market HL does not list
  });

  it('executed through the TradFi funding fan-out (fetchTradFiFundingByVenue → getAssetContext)', async () => {
    const rows = await fetchTradFiFundingByVenue('SPCX'); // the other venues are unmodelled here and fail soft
    const hlRow = rows.find((r) => r.venue === 'HL');
    expect(hlRow?.rate).toBe(0.0005); // the xyz:SPCX context — not a standard-universe miss
    expect(hl.of('candleSnapshot')).toEqual([]);
  });

  // ── the census: EVERY candle / context / price / funding call expression in src/, outside the adapters ──
  const SRC = path.resolve(__dirname, '../../src');
  const ADAPTERS = path.join(SRC, 'lib', 'adapters');
  function walk(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) return p === ADAPTERS ? [] : walk(p);
      return d.name.endsWith('.ts') ? [p] : [];
    });
  }
  /** Comments out, string and template contents kept (a URL's `//` is not a comment). */
  function stripComments(src: string): string {
    return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
      .split('\n').map((l) => l.replace(/(^|[^:'"`\\])\/\/.*$/, '$1')).join('\n');
  }
  /** Top-level arguments of the call whose opening paren is at index `open`. */
  function argsAt(src: string, open: number): string[] {
    const args: string[] = [];
    let depth = 0;
    let cur = '';
    for (let i = open; i < src.length; i++) {
      const ch = src[i];
      if ('([{'.includes(ch)) { depth++; if (depth === 1) continue; }
      if (')]}'.includes(ch)) { depth--; if (depth === 0) { if (cur.trim() !== '') args.push(cur.trim()); return args; } }
      if (ch === ',' && depth === 1) { args.push(cur.trim()); cur = ''; continue; }
      cur += ch;
    }
    throw new Error('unbalanced call');
  }
  interface Site { file: string; receiver: string; method: string; args: string[] }
  function census(): Site[] {
    const sites: Site[] = [];
    for (const file of walk(SRC)) {
      const src = stripComments(fs.readFileSync(file, 'utf8'));
      for (const m of src.matchAll(/\.(getCandles|getAssetContext|getCurrentPrice|getFundingHistory)\x28/g)) {
        const receiver = /([A-Za-z_$][\w$]*|\x29)\s*\??$/.exec(src.slice(0, m.index!))?.[1] ?? '';
        sites.push({ file: path.relative(path.resolve(SRC, '..'), file), receiver, method: m[1], args: argsAt(src, m.index! + m[0].length - 1) });
      }
    }
    return sites;
  }
  /** Injected seams that share a method NAME with the adapter but not its signature — each declared, each must
   *  still exist (a seam that vanished from this list's file is a stale exception, and fails the census). */
  const SEAMS: { file: string; receiver: string; method: string; why: string }[] = [
    { file: 'src/scripts/adapter-history-contiguity.ts', receiver: 'o', method: 'getCandles',
      why: '(venue, tf, from, to) test seam; its production binding is the adapter call `getCandles(COIN, tf, from, undefined, to)`, censused itself' },
    { file: 'src/tools/get-sr-zones.ts', receiver: 'deps', method: 'getCandles',
      why: '(coin, tf, start, end) SrZonesDeps seam; its production binding is the adapter call `getCandles(coin, timeframe, startTime, undefined, endTime)`, censused itself' },
  ];
  const isSeam = (s: Site): boolean => SEAMS.some((x) => x.file === s.file && x.receiver === s.receiver && x.method === s.method);
  /** The 0-based argument that used to carry a market, per method. */
  const MARKET_ARG: Record<string, number> = { getCandles: 3, getAssetContext: 1, getCurrentPrice: 1 };
  const passesMarket = (s: Site): boolean => {
    const i = MARKET_ARG[s.method];
    return !isSeam(s) && i !== undefined && s.args.length > i && s.args[i] !== 'undefined';
  };

  it('finds every known HL call site (the census is not vacuous)', () => {
    const sites = census();
    // K4 (12 sites in 11 files) + the R0.3 adds — each file must still be SEEN, or the census proves nothing.
    const KNOWN = [
      'src/scripts/backfill-outcomes.ts', 'src/resources/signal-performance.ts', 'src/lib/band-outcome-lane.ts',
      'src/scripts/backfill-directional-labels.ts', 'src/scripts/backfill-hold-decision-labels.ts',
      'src/scripts/frozen-window-attribution.ts', 'src/scripts/admission-verdict.ts', 'src/lib/rank-metrics.ts',
      'src/tools/get-trade-call.ts', 'src/tools/get-market-regime.ts', 'src/lib/tradfi-funding.ts',
      'src/tools/scan-funding-arb.ts', 'src/scripts/adapter-history-contiguity.ts',
    ];
    const seen = new Set(sites.map((s) => s.file));
    expect(KNOWN.filter((f) => !seen.has(f))).toEqual([]);
    expect(sites.length).toBeGreaterThanOrEqual(20); // measured 2026-10-18
    expect(SEAMS.filter((x) => !sites.some((s) => s.file === x.file && s.receiver === x.receiver && s.method === x.method))).toEqual([]);
  });

  it('no call site passes a market: the adapter alone names it', () => {
    const offenders = census().filter(passesMarket).map((s) => `${s.file} .${s.method}(${s.args.join(', ')})`);
    expect(offenders).toEqual([]);
  });

  it('no module re-derives the HL market or its name: getDexForCoin is gone, and only the adapter knows the `xyz:` prefix', () => {
    const hits: string[] = [];
    for (const file of walk(SRC)) {
      const rel = path.relative(path.resolve(SRC, '..'), file);
      const src = stripComments(fs.readFileSync(file, 'utf8'));
      if (/\bgetDexForCoin\b/.test(src)) hits.push(`${rel}: getDexForCoin`);
      // An object key (`xyz: {…}`, the tag table's) is followed by a space; a prefix never is.
      if (/\bxyz:(?!\s)/.test(src) && !file.startsWith(ADAPTERS)) hits.push(`${rel}: adds or strips the xyz: prefix`);
    }
    expect(hits).toEqual([]);
    expect(fs.existsSync(path.join(ADAPTERS, 'hyperliquid.ts'))).toBe(true);
  });

  it('the fill and label paths defer a listing outage like a budget skip — no attempt recorded, no failed row', () => {
    // Req 2: `backfill-outcomes.ts:196` and the labelers' own budget-skip paths. Every WeightBudgetSkipError
    // check in them is paired with HlMarketUnavailableError, so neither can drift without the other.
    for (const rel of ['src/scripts/backfill-outcomes.ts', 'src/scripts/backfill-directional-labels.ts', 'src/scripts/backfill-hold-decision-labels.ts']) {
      const src = stripComments(fs.readFileSync(path.resolve(SRC, '..', rel), 'utf8'));
      const budget = src.match(/err instanceof WeightBudgetSkipError/g)?.length ?? 0;
      const paired = src.match(/err instanceof WeightBudgetSkipError \|\| err instanceof HlMarketUnavailableError/g)?.length ?? 0;
      expect(budget, rel).toBeGreaterThan(0);
      expect(paired, rel).toBe(budget);
    }
  });
});

describe('AC2 — fail-closed: a listing that cannot be had is a typed error and NO request', () => {
  it('no listing ever loaded + HL refuses the read → HlMarketUnavailableError, never a default market', async () => {
    hl.metaFailure = () => new Error('HL API 500: Internal Server Error');
    for (const coin of ['SPCX', 'BTC']) {
      await expect(adapter.getCandles(coin, '1h', START, undefined, END)).rejects.toBeInstanceOf(HlMarketUnavailableError);
      await expect(adapter.getAssetContext(coin)).rejects.toBeInstanceOf(HlMarketUnavailableError);
    }
    await expect(resolveHlMarket('SPCX')).rejects.toThrow(/listing unavailable \x28HL API 500/);
    expect(hl.candleCoins()).toEqual([]);
  });

  it('our own rate limiting keeps its type — every consumer already defers it', async () => {
    hl.metaFailure = () => new WeightBudgetSkipError('Hyperliquid', 20);
    await expect(adapter.getCandles('SPCX', '1h', START, undefined, END)).rejects.toBeInstanceOf(WeightBudgetSkipError);
    _resetHyperliquidMetaCache();
    hl.metaFailure = () => new UpstreamRateLimitError('Hyperliquid', 5);
    await expect(adapter.getAssetContext('SPCX')).rejects.toBeInstanceOf(UpstreamRateLimitError);
    expect(hl.candleCoins()).toEqual([]);
  });

  it('a payload with no universe is a FAILED load, never "nothing listed"', async () => {
    hl.xyz = [];
    await expect(adapter.getCandles('BTC', '1h', START, undefined, END)).rejects.toBeInstanceOf(HlMarketUnavailableError);
    expect(hl.candleCoins()).toEqual([]);
  });

  it('a failed load is memoised ~30 s: a script iterating thousands of rows cannot stampede HL', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    hl.metaFailure = () => new Error('HL API 500: Internal Server Error');
    for (let i = 0; i < 50; i++) {
      await expect(adapter.getCandles('SPCX', '1h', START, undefined, END)).rejects.toBeInstanceOf(HlMarketUnavailableError);
    }
    expect(hl.metaReads('standard') + hl.metaReads('xyz')).toBeLessThanOrEqual(2); // ONE load attempt
    hl.metaFailure = null;
    vi.setSystemTime(START + 40_000); // past the jittered negative window → the next call re-reads, and recovers
    await adapter.getCandles('SPCX', '1h', START, undefined, END);
    expect(hl.candleCoins()).toEqual(['xyz:SPCX']);
  });

  it('stale-while-error: a listing ≤ 24 h old keeps serving through failed re-reads; older fails closed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    await adapter.getCandles('SPCX', '1h', START, undefined, END); // listing loaded at START
    hl.metaFailure = () => new Error('HL API 500: Internal Server Error');
    vi.setSystemTime(START + 11 * 60_000); // past the TTL: the re-read fails, the 11-min-old listing serves
    await adapter.getCandles('SPCX', '1h', START, undefined, END);
    vi.setSystemTime(START + 23 * 3_600_000);
    await adapter.getCandles('SPCX', '1h', START, undefined, END);
    expect(hl.candleCoins()).toEqual(['xyz:SPCX', 'xyz:SPCX', 'xyz:SPCX']);
    vi.setSystemTime(START + 24 * 3_600_000 + 60_000); // > 24 h: the market is no longer known
    await expect(adapter.getCandles('SPCX', '1h', START, undefined, END)).rejects.toBeInstanceOf(HlMarketUnavailableError);
    await expect(resolveHlMarket('SPCX')).rejects.toThrow(/last listing loaded/);
    expect(hl.candleCoins()).toHaveLength(3);
  });

  it('a name HL lists in two universes is refused while their ages cannot be read, never guessed', async () => {
    hl.standard = [...hl.standard, ...Array<string>(213).fill(''), 'GOLD']; // a new coin GOLD beside xyz:GOLD, and HL answers neither age
    await expect(adapter.getCandles('GOLD', '1h', START, undefined, END)).rejects.toBeInstanceOf(HlMarketAmbiguousError);
    expect(hl.candleCoins()).toEqual([]);
    // The rest of the listing is unaffected.
    await adapter.getCandles('SPCX', '1h', START, undefined, END);
    expect(hl.candleCoins()).toEqual(['xyz:SPCX']);
  });
});

describe('OPS-ASSET-CLASS-TOTALITY-W2 CH1 — one name means one contract on HL', () => {
  const at = (iso: string): number => Date.parse(`${iso}Z`);
  const list = (standard: string[], xyz: string[], firstFunding: typeof hl.firstFunding = {}): void => {
    hl.standard = [...hl.standard, ...standard];
    hl.xyz = [...hl.xyz, ...xyz];
    hl.firstFunding = { ...hl.firstFunding, ...firstFunding };
  };
  /** HL's list as long as it was when the stock dexes went live; one entry is unreadable, and still holds its place. */
  const fillTo = (length: number): void => {
    hl.standard = [...hl.standard, '', ...Array.from({ length: length - hl.standard.length - 1 }, (_, i) => `OLD${i}`)];
  };
  /** As HL has it: the coin since 2023, a stock of the same name since 2026-12-09. Nobody has to ask for either date. */
  const listStx = (): void => list(['STX'], ['xyz:STX']);
  /** `BB` was the stock's name for seven months when HL lists a coin called BB. */
  const listBb = (firstFunding: typeof hl.firstFunding = {}): void => {
    fillTo(217);
    list(['BB'], ['xyz:BB'], { BB: at('2026-12-20T09:00:00.031'), 'xyz:BB': at('2026-05-26T19:00:00.012'), ...firstFunding });
  };
  /** A coin HL listed after its first stocks, and a younger stock of its name: without their ages neither has a name. */
  const listLate = (): void => {
    fillTo(217);
    list(['LATE'], ['xyz:LATE'], { LATE: at('2026-01-22T15:00'), 'xyz:LATE': at('2026-12-01T15:00') });
  };
  const market = async (coin: string): Promise<string | null> => (await resolveHlMarket(coin))?.market ?? null;
  const unnamed = async (): Promise<string[]> => (await listHlMarkets()).unnamed.map((u) => `${u.market} ${u.reason}`);
  const refused = async (...coins: string[]): Promise<void> => {
    for (const coin of coins) await expect(resolveHlMarket(coin), coin).rejects.toBeInstanceOf(HlMarketAmbiguousError);
  };
  const noRecord = (): unknown => [];
  const hl500 = (): never => { throw new Error('HL API 500: Internal Server Error'); };
  /** HL answers a market's first look with nothing, and this when it is asked again. */
  const thenAgain = (answer: (from: number) => unknown) => {
    let looks = 0;
    return (from: number): unknown => (looks++ === 0 ? [] : answer(from));
  };
  const clock = (iso: string): void => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at(iso));
  };
  /** The first failed read of a test is kept for 24 s, every later one for 36 s: the two ends of the ~30 s memo. */
  const readAgainAfter24And36s = (): void => {
    vi.spyOn(Math, 'random').mockReturnValueOnce(0).mockReturnValue(1);
  };

  it('the older market keeps the name and the younger stock is <NAME>STOCK, in every per-coin request', async () => {
    listStx();
    expect(await resolveHlMarket('STX')).toEqual({ coin: 'STX', market: 'STX', dex: 'standard' });
    expect(await resolveHlMarket('STXSTOCK')).toEqual({ coin: 'STXSTOCK', market: 'xyz:STX', dex: 'xyz' });
    for (const coin of ['STX', 'STXSTOCK']) {
      await adapter.getCandles(coin, '1h', START, undefined, END);
      await adapter.getFundingHistory(coin, START);
    }
    expect(hl.candleCoins()).toEqual(['STX', 'xyz:STX']);
    expect(hl.of('fundingHistory').map((b) => b.coin)).toEqual(['STX', 'xyz:STX']);
    expect(await adapter.getCurrentPrice('STX')).toBe(0.6);
    expect(await adapter.getCurrentPrice('STXSTOCK')).toBe(900);
  });

  it('a coin HL listed before the stock dexes went live is older than any stock: it keeps its name and nothing is read for it', async () => {
    fillTo(216);
    list(['OLDCO', 'NEWCO'], ['xyz:OLDCO', 'xyz:NEWCO'], { NEWCO: at('2025-10-22T14:00'), 'xyz:NEWCO': at('2025-10-20T14:00') });
    hl.delisted.add('xyz:OLDCO'); // nothing about the stock can change that
    expect([await market('OLDCO'), await market('OLDCOSTOCK')]).toEqual(['OLDCO', 'xyz:OLDCO']); // position 216
    expect(hl.ageReads()).toEqual([]);
    expect([await market('NEWCO'), await market('NEWCOSTOCK')]).toEqual(['xyz:NEWCO', null]); // position 217
    expect(hl.ageReads()).toEqual(['NEWCO', 'xyz:NEWCO']);
  });

  it('a stock older than a new coin of its name keeps the name; the coin gets none, and says why', async () => {
    listBb();
    expect(await market('BB')).toBe('xyz:BB');
    expect(await market('BBSTOCK')).toBeNull();
    expect(hl.candleCoins()).toEqual([]); // a new coin's bars can go back years before its listing, so they decide nothing
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const l = await listHlMarkets();
    expect(l.unnamed).toEqual([{ market: 'BB', dex: 'standard', delisted: false, name: 'BB', reason: 'younger_standard' }]);
    expect(l.names.has('BB')).toBe(false);
    await listHlMarkets();
    expect(warn.mock.calls).toEqual([['[hl-market] served under no name: BB (younger_standard)']]); // once per change
    warn.mockRestore();
  });

  it.each([
    ['a standard market', ['STXSTOCK'], [], 'STXSTOCK'],
    ['another stock', [], ['xyz:STXSTOCK'], 'xyz:STXSTOCK'],
  ] as [string, string[], string[], string][])('a STOCK name %s already claims stays with it, delisted or not; the younger stock gets none', async (_who, std, xyz, owner) => {
    listStx();
    list(std, xyz);
    hl.delisted.add(owner);
    expect(await market('STX')).toBe('STX');
    expect(await market('STXSTOCK')).toBe(owner);
    expect((await listHlMarkets()).unnamed).toEqual([{ market: 'xyz:STX', dex: 'xyz', delisted: false, name: 'STX', reason: 'stock_name_taken' }]);
  });

  it('a delisted market keeps its claim: the older delisted coin keeps the name, a new stock of that name is STOCK', async () => {
    listLate();
    list([], ['xyz:MATIC']);
    hl.delisted.add('LATE'); // as MATIC is in the stub
    expect([await market('MATIC'), await market('MATICSTOCK')]).toEqual(['MATIC', 'xyz:MATIC']);
    expect([await market('LATE'), await market('LATESTOCK')]).toEqual(['LATE', 'xyz:LATE']);
  });

  it.each([
    ['a stock in service, a new coin', listBb, 'BB', { BB: 'xyz:BB', BBSTOCK: null }, ['BB younger_standard']],
    ['a late coin in service, a new stock', listLate, 'xyz:LATE', { LATE: 'LATE', LATESTOCK: 'xyz:LATE' }, []],
    ['a coin with its first record a minute ago, a new stock', () => listBb({ BB: at('2026-12-22T10:00:00.031') }), 'xyz:BB', { BB: 'BB', BBSTOCK: 'xyz:BB' }, []],
  ] as [string, () => void, string, Record<string, string | null>, string[]][])('the market in service keeps its name from the first minute of the other one, which has no funding record yet (%s)', async (_who, listed, newcomer, meaning, without) => {
    const names = async () => Object.fromEntries(await Promise.all(Object.keys(meaning).map(async (coin) => [coin, await market(coin)])));
    listed();
    hl.firstFunding[newcomer] = noRecord;
    clock('2026-12-22T10:01');
    expect([await names(), await unnamed()]).toEqual([meaning, without]);
    hl.firstFunding[newcomer] = at('2026-12-22T11:00:00.031'); // its first record
    const asked = hl.of('fundingHistory').length;
    clock('2026-12-22T11:01');
    expect([await names(), await unnamed()]).toEqual([meaning, without]);
    expect(hl.of('fundingHistory')).toHaveLength(asked); // settled: this process reads no age again
    _resetHyperliquidMetaCache();
    expect([await names(), await unnamed()]).toEqual([meaning, without]); // and one that starts now reads the same
  });

  it('two markets in their first hour are refused, whenever each was read', async () => {
    readAgainAfter24And36s();
    listBb({ BB: noRecord, 'xyz:BB': noRecord });
    clock('2026-12-22T10:00:35');
    await refused('BB', 'BBSTOCK');
    clock('2026-12-22T10:01:05');
    await refused('BB', 'BBSTOCK');
    expect(hl.ageReads()).toEqual(['BB', 'BB', 'xyz:BB']);
    expect(await unnamed()).toEqual(['BB same_age', 'xyz:BB same_age']);
  });

  /** "No record", asked before one minute past the hour and answered after it. */
  const noRecordAcrossTheMinute = () => new Promise((answer) => setImmediate(() => { clock('2026-12-22T10:01:00.2'); answer([]); }));

  it.each([['BB', 'xyz:BB'], ['xyz:BB', 'BB']])('two markets in their first hour are judged at one moment: %s is asked again just before one minute past the hour, %s just after', async (first, second) => {
    listBb({ [first]: noRecord, [second]: noRecordAcrossTheMinute });
    clock('2026-12-22T10:00:59.9');
    await refused('BB', 'BBSTOCK');
    expect(await unnamed()).toEqual(['BB same_age', 'xyz:BB same_age']);
  });

  it('that moment is never later than the call: a newcomer read across the minute is the younger one from the next call on', async () => {
    listBb({ BB: at('2026-12-22T10:00:00.031'), 'xyz:BB': noRecordAcrossTheMinute });
    clock('2026-12-22T10:00:59.9');
    await refused('BB');
    expect([await market('BB'), await market('BBSTOCK')]).toEqual(['BB', 'xyz:BB']);
  });

  it.each([
    ['HL has written one of them, and not the other yet', '2026-12-22T10:50', '2026-12-22T11:00:02', 2],
    ['"no record" of the other one was read before the hour', '2026-12-22T10:59:50', '2026-12-22T11:00:20', 1],
  ])('two markets that started in the same hour are refused while their first records come in, and after (%s)', async (_when, before, after, reads) => {
    readAgainAfter24And36s();
    listBb({ BB: noRecord, 'xyz:BB': noRecord });
    clock(before);
    await refused('BB', 'BBSTOCK');
    hl.firstFunding.BB = at('2026-12-22T11:00:00.031');
    clock(after);
    await refused('BB', 'BBSTOCK');
    expect(hl.ageReads().filter((m) => m === 'xyz:BB')).toHaveLength(reads);
    hl.firstFunding['xyz:BB'] = hl500;
    clock('2026-12-22T11:01:02');
    await refused('BB', 'BBSTOCK');
    expect(await unnamed()).toEqual(['BB age_unread', 'xyz:BB age_unread']);
    hl.firstFunding['xyz:BB'] = at('2026-12-22T11:00:00.031');
    clock('2026-12-22T11:01:42');
    await refused('BB', 'BBSTOCK');
    expect(await unnamed()).toEqual(['BB same_age', 'xyz:BB same_age']);
  });

  it.each([
    ['an answer kept for 36 s', noRecord, '2026-12-22T11:01:05'],
    ['one that was 40 s in coming, and then kept', thenAgain(() => { clock('2026-12-22T11:01:10'); return []; }), '2026-12-22T11:01:45'],
  ])('"no record" is as old as the look behind it: a market is not the younger one because HL wrote its first record late (%s)', async (_which, late, stillKept) => {
    vi.spyOn(Math, 'random').mockReturnValue(1); // a failed read is kept for 36 s
    listBb({ BB: at('2026-12-22T11:00:00.031'), 'xyz:BB': late }); // both started in the hour before 11:00
    clock('2026-12-22T11:00:30');
    await refused('BB', 'BBSTOCK');
    hl.firstFunding['xyz:BB'] = at('2026-12-22T11:00:00.007');
    clock(stillKept);
    await refused('BB', 'BBSTOCK');
    expect(hl.ageReads().filter((m) => m === 'xyz:BB')).toHaveLength(1);
    clock('2026-12-22T11:02');
    await refused('BB', 'BBSTOCK');
    expect(await unnamed()).toEqual(['BB same_age', 'xyz:BB same_age']); // now its record is read
  });

  it.each([
    ['a coin, and a stock HL lists ahead', 'xyz:BB', ['BB', 'xyz:BB']],
    ['a stock, and a coin that is not started', 'BB', ['xyz:BB', null]],
  ] as [string, string, (string | null)[]][])('a market in its first hour is older than one that has not started (%s)', async (_who, notStarted, meaning) => {
    listBb({ BB: noRecord, 'xyz:BB': noRecord });
    hl.delisted.add(notStarted);
    clock('2026-12-22T10:50');
    expect([await market('BB'), await market('BBSTOCK')]).toEqual(meaning);
    hl.delisted.delete(notStarted); // it starts an hour later, when the other one has its first record
    hl.firstFunding[notStarted === 'BB' ? 'xyz:BB' : 'BB'] = at('2026-12-22T11:00:00.031');
    clock('2026-12-22T11:50');
    expect([await market('BB'), await market('BBSTOCK')]).toEqual(meaning);
  });

  it.each([
    ['for the last 3 h when it trades', false, [[0, 45], [at('2026-12-22T07:50'), 21]]],
    ['from time 0 again when HL flags it: a closed market need not have a record of the last 3 h', true, [[0, 45], [0, 45]]],
  ])('a market without a record is asked a second time, %s; one with a record is asked once', async (_which, flagged, looks) => {
    listBb({ BB: noRecord });
    if (flagged) hl.delisted.add('BB');
    clock('2026-12-22T10:50');
    await market('BB');
    const asked = (coin: string) => hl.requests.flatMap((b, i) => (b.type === 'fundingHistory' && b.coin === coin ? [[b.startTime, hl.weights[i]]] : []));
    expect([asked('BB'), asked('xyz:BB')]).toEqual([looks, [[0, 45]]]);
  });

  it('"not started" holds as long as HL says so: once the flag is gone, a failed read is no age', async () => {
    listBb({ BB: noRecord, 'xyz:BB': noRecord });
    for (const m of ['BB', 'xyz:BB']) hl.delisted.add(m);
    clock('2026-12-22T08:50');
    await refused('BB', 'BBSTOCK');
    hl.delisted.clear(); // the stock started two hours before the coin, and HL does not answer for it
    hl.firstFunding['xyz:BB'] = hl500;
    clock('2026-12-22T11:50');
    await refused('BB', 'BBSTOCK');
    expect(await unnamed()).toEqual(['BB age_unread', 'xyz:BB age_unread']);
    hl.firstFunding['xyz:BB'] = at('2026-12-22T10:00:00.031');
    clock('2026-12-22T11:51');
    expect([await market('BB'), await market('BBSTOCK')]).toEqual(['xyz:BB', null]);
  });

  it.each([['BB', 'xyz:BB'], ['xyz:BB', 'BB']])('"not started" ends when HL lists the market as trading: of two that started in the same hour neither has the name, although %s alone had a record at first', async (written, late) => {
    listBb({ BB: noRecord, 'xyz:BB': noRecord });
    for (const m of [written, late]) hl.delisted.add(m);
    clock('2026-12-22T12:57:40');
    await refused('BB', 'BBSTOCK'); // the list is read, and in it neither has started
    hl.delisted.clear(); // both start a minute later
    hl.firstFunding[written] = at('2026-12-22T13:00:00.031');
    clock('2026-12-22T13:00:24');
    expect(await market('BB')).toBe(written); // by that list the other one has not started
    hl.firstFunding[late] = hl500;
    clock('2026-12-22T13:05:57'); // the list is read again: both trade
    await refused('BB', 'BBSTOCK');
    expect(await unnamed()).toEqual(['BB age_unread', 'xyz:BB age_unread']);
    hl.firstFunding[late] = at('2026-12-22T13:00:00.007');
    clock('2026-12-22T13:06:37');
    await refused('BB', 'BBSTOCK');
    expect(await unnamed()).toEqual(['BB same_age', 'xyz:BB same_age']);
  });

  it.each([['BB', 'xyz:BB'], ['xyz:BB', 'BB']])('a market has the name while it is the only one that trades, and loses it when the other one starts in the same hour (%s first)', async (first, second) => {
    listBb({ BB: noRecord, 'xyz:BB': noRecord });
    hl.delisted.add(second);
    clock('2026-12-22T12:50');
    expect(await market('BB')).toBe(first);
    hl.delisted.delete(second); // it starts at 12:55
    for (const m of [first, second]) hl.firstFunding[m] = at('2026-12-22T13:00:00.031');
    clock('2026-12-22T13:05');
    await refused('BB', 'BBSTOCK');
    expect(await unnamed()).toEqual(['BB same_age', 'xyz:BB same_age']);
  });

  it('a stock HL lists but has not started is younger than a coin that trades: the coin keeps its name, then and later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    listLate();
    hl.firstFunding['xyz:LATE'] = noRecord;
    hl.delisted.add('xyz:LATE'); // HL's flag for a market that does not trade, whether it is closed or not started yet
    expect([await market('LATE'), await market('LATESTOCK')]).toEqual(['LATE', 'xyz:LATE']);
    hl.delisted.delete('xyz:LATE'); // it starts
    vi.setSystemTime(START + 2 * HL_MARKET_TTL_MS);
    expect([await market('LATE'), await market('LATESTOCK')]).toEqual(['LATE', 'xyz:LATE']);
    expect(hl.ageReads()).toEqual(['LATE', 'xyz:LATE', 'xyz:LATE']); // the flagged stock twice, and no caller waits for its start
    await listHlMarkets();
    expect(hl.ageReads()).toEqual(['LATE', 'xyz:LATE', 'xyz:LATE', 'xyz:LATE']); // the listing reads it, now that it trades
    vi.setSystemTime(START + 4 * HL_MARKET_TTL_MS);
    await listHlMarkets();
    expect([await market('LATE'), await market('LATESTOCK')]).toEqual(['LATE', 'xyz:LATE']);
    expect(hl.ageReads()).toHaveLength(4); // none of them later
  });

  it('two markets that have not started are refused, and are read again until one has', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    listBb({ BB: noRecord, 'xyz:BB': noRecord });
    for (const m of ['BB', 'xyz:BB']) hl.delisted.add(m);
    await refused('BB', 'BBSTOCK');
    hl.firstFunding.BB = START;
    vi.setSystemTime(START + 40_000);
    expect([await market('BB'), await market('BBSTOCK')]).toEqual(['BB', 'xyz:BB']);
  });

  it.each([
    ['HL refuses the read', hl500],
    ['HL refuses the second look', thenAgain(hl500)],
    ['HL answers once that it has none, and has them all, older than 3 h', thenAgain((from) => (from === 0 ? [{ time: at('2026-05-26T19:00') }] : []))],
  ])('a failed read of a delisted stock is no proof that it never started: a new coin does not get its name (%s)', async (_why, answer) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    listBb({ 'xyz:BB': answer });
    hl.delisted.add('xyz:BB');
    await refused('BB', 'BBSTOCK');
    hl.firstFunding['xyz:BB'] = at('2026-05-26T19:00');
    vi.setSystemTime(START + 40_000);
    expect([await market('BB'), await market('BBSTOCK')]).toEqual(['xyz:BB', null]);
  });

  it.each([
    ['HL refuses the read', hl500],
    ['HL answers no records, and has one of the last 3 h when asked again', thenAgain(() => [{ time: START }])],
    ['HL answers no records, and refuses the second look', thenAgain(hl500)],
    ['HL answers no records, then null', thenAgain(() => null)],
    ['HL answers null', () => null],
    ['HL answers a record without a time', () => [{ fundingRate: '1' }]],
    ['HL answers a record at time 0', () => [{ time: 0 }]],
  ] as [string, (from: number) => unknown][])('an age that cannot be read refuses both names and nothing else, then is retried (%s)', async (_why, bad) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    listBb({ 'xyz:BB': bad });
    for (const coin of ['BB', 'BBSTOCK', 'BB']) {
      await expect(adapter.getCandles(coin, '1h', START, undefined, END)).rejects.toBeInstanceOf(HlMarketAmbiguousError);
    }
    expect(hl.candleCoins()).toEqual([]);
    expect(await market('SPCX')).toBe('xyz:SPCX');
    expect(await unnamed()).toEqual(['BB age_unread', 'xyz:BB age_unread']);
    expect(hl.ageReads()).toEqual(['BB', 'xyz:BB']); // one try each inside the ~30 s memo
    hl.firstFunding['xyz:BB'] = () => [{ time: at('2026-12-20T10:00') }]; // an hour after BB's first record, before its last
    vi.setSystemTime(START + 40_000);
    expect([await market('BB'), await market('BBSTOCK')]).toEqual(['BB', 'xyz:BB']);
    expect(hl.ageReads()).toEqual(['BB', 'xyz:BB', 'xyz:BB']); // the age already read is not read again
  });

  it.each([['standard', 'BBSTOCK'], ['xyz', 'xyz:BBSTOCK']])('a market HL itself calls BBSTOCK keeps answering while the two called BB are refused (dex %s)', async (dex, third) => {
    listBb({ BB: hl500 });
    list(...((dex === 'standard' ? [[third], []] : [[], [third]]) as [string[], string[]]));
    expect(await market('BBSTOCK')).toBe(third);
    expect(hl.ageReads()).toEqual([]); // no other market claims that name, so nothing is read for it
    await refused('BB');
    expect(await market('BBSTOCK')).toBe(third);
  });

  it('two markets listed within the same hour are refused: age decides, never the dex or the milliseconds of a record', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    listBb({ BB: at('2026-12-20T09:00:00.031'), 'xyz:BB': at('2026-12-20T09:00:00.007') });
    await refused('BB', 'BBSTOCK');
    vi.setSystemTime(START + 2 * HL_MARKET_TTL_MS);
    expect((await listHlMarkets()).unnamed.map((u) => u.reason)).toEqual(['same_age', 'same_age']);
    expect(hl.ageReads()).toEqual(['BB', 'xyz:BB']); // they stay refused, and are not read again for that
  });

  it.each([
    ['the read', () => { throw new WeightBudgetSkipError('Hyperliquid', 45); }],
    ['the second look', thenAgain(() => { throw new WeightBudgetSkipError('Hyperliquid', 21); })],
  ])('our own rate limiting of an age read keeps its type: the fill scripts wait on it instead of failing the row (%s)', async (_which, limited) => {
    listBb({ BB: limited });
    for (const coin of ['BB', 'BBSTOCK']) await expect(resolveHlMarket(coin)).rejects.toBeInstanceOf(WeightBudgetSkipError);
  });

  it('ages are read once per process, for shared names only, and never by a request for another coin', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    await listHlMarkets();
    expect(hl.ageReads()).toEqual([]); // nothing shared, nothing read
    _resetHyperliquidMetaCache();
    listBb();
    expect(await market('BTC')).toBe('BTC');
    expect(hl.ageReads()).toEqual([]);
    await Promise.all(Array.from({ length: 20 }, () => market('BB')));
    vi.setSystemTime(START + 2 * HL_MARKET_TTL_MS); // a new listing, the same ages, whether they trade or not
    hl.delisted.add('xyz:BB');
    await listHlMarkets();
    expect(await market('BB')).toBe('xyz:BB');
    expect(hl.metaReads('xyz')).toBe(3);
    expect(hl.ageReads()).toEqual(['BB', 'xyz:BB']);
  });

  it('a caller that asks every minute never holds a listing older than the time it may be relied on', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const tick = 61_000; // a timer never fires early
    for (let i = 0; i <= 40; i++) {
      vi.setSystemTime(START + i * tick);
      expect(Date.now() + tick - (await listHlMarkets()).loadedAt).toBeLessThanOrEqual(HL_MARKET_TTL_MS);
    }
    expect(hl.metaReads('xyz')).toBeLessThanOrEqual(6);
  });

  it('a listing is as old as the HL answer behind it, not as the moment it was put together', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    await listHlMarkets();
    vi.setSystemTime(START + 7.5 * 60_000);
    await adapter.getAssetContext('BTC'); // the standard universe is read here and coalesced for 60 s
    vi.setSystemTime(START + 8 * 60_000);
    expect((await listHlMarkets()).loadedAt).toBe(START + 7.5 * 60_000);
  });

  it('readHlMarketListing answers from memory: nothing before the first load, then each name\'s market, dex and state at the read\'s time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(START);
    expect(readHlMarketListing()).toBeNull();
    expect(hl.requests).toEqual([]);
    listStx();
    await listHlMarkets();
    const before = hl.requests.length;
    vi.setSystemTime(START + 60 * 60_000);
    const l = readHlMarketListing()!;
    expect(l.loadedAt).toBe(START);
    expect(l.markets.get('STXSTOCK')).toEqual({ market: 'xyz:STX', dex: 'xyz', delisted: false });
    expect(l.markets.get('MATIC')).toEqual({ market: 'MATIC', dex: 'standard', delisted: true });
    expect(hl.requests).toHaveLength(before);
  });

  it('buildHlMarketListing: the wire name is HL\'s verbatim, and a market listed twice is one market', () => {
    const live = (...names: string[]) => names.map((name, position) => ({ name, delisted: false, position }));
    const l = buildHlMarketListing([
      { dex: 'standard', markets: live('BTC', 'kPEPE', 'BTC') },
      { dex: 'xyz', markets: live('xyz:SPCX', 'BTC') },
    ], START, new Map());
    expect(Object.fromEntries(l.markets)).toEqual({
      BTC: { market: 'BTC', dex: 'standard', delisted: false },
      KPEPE: { market: 'kPEPE', dex: 'standard', delisted: false },
      SPCX: { market: 'xyz:SPCX', dex: 'xyz', delisted: false },
    });
    expect([[...l.ambiguous.keys()], l.unnamed]).toEqual([[], []]);
    expect(['xyz:STX', 'XYZ:STX', 'STX', 'kPEPE', 'flx:NVDA'].map(hlClaimedName)).toEqual(['STX', 'STX', 'STX', 'KPEPE', 'FLX:NVDA']);
  });

  describe('any spelling reaches the market (OPS-VENUE-NAME-REACH-W1 CH1)', () => {
    /** HL's markets with a small letter that trade. The scan, the seeder and every tool upper-case a coin. */
    const SMALL = ['kPEPE', 'kSHIB', 'kBONK', 'kLUNC', 'kFLOKI', 'kNEIRO'];

    it.each(SMALL)('%s: candles, funding history, context and price ask HL for it, however the coin is spelled', async (own) => {
      hl.standard = ['BTC', ...SMALL];
      hl.price = { [own]: '7' };
      for (const coin of [own, own.toUpperCase(), own.toLowerCase()]) {
        hl.requests = [];
        expect(await resolveHlMarket(coin)).toEqual({ coin, market: own, dex: 'standard' });
        await adapter.getCandles(coin, '1h', START, undefined, END);
        await adapter.getFundingHistory(coin, START);
        expect([hl.candleCoins(), hl.of('fundingHistory').map((b) => b.coin)]).toEqual([[own], [own]]);
        expect((await adapter.getAssetContext(coin)).markPx).toBe(7);
        expect(await adapter.getCurrentPrice(coin)).toBe(7);
      }
    });

    it.each([
      ['both before the stock dexes', () => { hl.standard = ['BTC', 'kPEPE', 'KPEPE']; }, 'kPEPE', 'KPEPE'],
      ['both before them, the other way round', () => { hl.standard = ['BTC', 'KPEPE', 'kPEPE']; }, 'KPEPE', 'kPEPE'],
      ['the second one after them', () => { fillTo(217); list(['KPEPE'], []); }, 'kPEPE', 'KPEPE'],
    ])('two coins that differ in case alone are two claims on one name: the one HL listed first has it, and nothing is read for that (%s)', async (_which, listed, holder, other) => {
      listed();
      for (const coin of ['KPEPE', 'kPEPE']) expect(await market(coin)).toBe(holder);
      expect(await market('KPEPESTOCK')).toBeNull();
      expect(await unnamed()).toEqual([`${other} younger_standard`]);
      expect(hl.ageReads()).toEqual([]);
    });

    it('of two later coins that differ in case alone the one with the older first record has the name', async () => {
      fillTo(217);
      list(['kNEW', 'KNEW'], [], { kNEW: at('2026-12-20T09:00:00.031'), KNEW: at('2026-12-19T09:00:00.031') });
      expect([await market('KNEW'), await unnamed()]).toEqual(['KNEW', ['kNEW younger_standard']]);
    });

    it('a stock is the STOCK of a coin whatever the case of either: xyz:kPEPE is KPEPESTOCK', async () => {
      list([], ['xyz:kPEPE']);
      expect([await market('KPEPE'), await market('KPEPESTOCK'), await market('kPEPEstock')]).toEqual(['kPEPE', 'xyz:kPEPE', 'xyz:kPEPE']);
    });

    it('two stocks that differ in case alone: the older one is the STOCK, the other has no name, and neither has while an age is unread', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(START);
      list(['FOO'], ['xyz:Foo', 'xyz:FOO'], { 'xyz:Foo': hl500, 'xyz:FOO': at('2026-02-01T15:00') });
      expect(await market('FOO')).toBe('FOO');
      await refused('FOOSTOCK');
      expect(await unnamed()).toEqual(['xyz:Foo age_unread', 'xyz:FOO age_unread']);
      hl.firstFunding['xyz:Foo'] = at('2026-03-01T15:00');
      vi.setSystemTime(START + 40_000);
      expect([await market('FOO'), await market('FOOSTOCK')]).toEqual(['FOO', 'xyz:FOO']);
      expect(await unnamed()).toEqual(['xyz:Foo stock_name_taken']);
    });

    it('HL\'s funding feed hands out our names, and no row for a market without one; the names cost no request', async () => {
      hl.fundings = ['BTC', 'kPEPE', 'BB'];
      const coins = async (): Promise<string[]> => (await adapter.getPredictedFundings()).map((f) => f.coin);
      expect(await coins()).toEqual(['BTC', 'KPEPE', 'BB']); // HL's listing isn't read yet: its own standard names, as in the scan
      expect(hl.requests).toEqual([{ type: 'predictedFundings' }]);
      for (const stock of [hl500, at('2026-05-26T19:00:00.012')]) { // BB is refused, then it is the stock
        _resetHyperliquidMetaCache();
        listBb({ 'xyz:BB': stock });
        await listHlMarkets();
        const asked = hl.requests.length;
        expect(await coins()).toEqual(['BTC', 'KPEPE']);
        expect(hl.requests).toHaveLength(asked);
      }
    });

    it('a coin HL listed after our last listing keeps its funding row, unless another market has its name', async () => {
      hl.fundings = ['BTC', 'kNEW', 'SPCX'];
      await listHlMarkets(); // xyz:SPCX is SPCX
      expect((await adapter.getPredictedFundings()).map((f) => f.coin)).toEqual(['BTC', 'KNEW']);
    });

    it('get_market_regime on KPEPE has its funding part, as on BTC', async () => {
      hl.fundings = ['BTC', 'kPEPE'];
      hl.bars = 168;
      _setDetectorsForTest({ HL: _detectorForTest('HL') });
      const funding = async (coin: string) => {
        const { metrics } = await getMarketRegime({ coin, timeframe: '1h', exchange: 'HL' });
        return [metrics.cross_venue_funding_sentiment, metrics.funding_divergence_note.replaceAll(coin, '<coin>'), metrics.funding_by_venue];
      };
      const btc = await funding('BTC');
      expect(btc[2]).toEqual({
        HL: { rate: 0.0000125, interval_min: 60, rate_8h_equiv: expect.closeTo(0.0001, 12) },
        BINANCE: { rate: 0.0004, interval_min: 480, rate_8h_equiv: expect.closeTo(0.0004, 12) },
      });
      expect(await funding('KPEPE')).toEqual(btc);
      expect(hl.candleCoins()).toEqual(['BTC', 'kPEPE']);
      _clearAssetClassCache();
    });

    it('the seeder asks for the six like for any other coin', async () => {
      hl.standard = ['BTC', ...SMALL];
      expect(await UNIVERSE_FETCHERS.HL!(0)).toEqual(expect.arrayContaining(['BTC', ...SMALL.map((own) => own.toUpperCase())]));
    });
  });

  describe('a newcomer takes no name from a market that traded before it (OPS-VENUE-NAME-REACH-W1 CH1)', () => {
    const bb = async (): Promise<(string | null)[]> => [await market('BB'), await market('BBSTOCK')];
    /** HL starts a market it had only listed, and does not answer for its first record. */
    const startUnread = (m: string): void => {
      hl.delisted.delete(m);
      hl.firstFunding[m] = hl500;
    };
    /** HL's list as it was before `fresh`; what it returns puts them back. */
    const before = (...fresh: string[]): (() => void) => {
      const now = [hl.standard, hl.xyz];
      [hl.standard, hl.xyz] = now.map((names) => names.filter((m) => !fresh.includes(m)));
      return () => { [hl.standard, hl.xyz] = now; };
    };

    it('a coin that trades keeps its name when a stock HL had listed ahead starts on it, while HL does not answer for the stock', async () => {
      listBb({ 'xyz:BB': noRecord });
      hl.delisted.add('xyz:BB');
      clock('2026-12-22T10:50');
      expect(await bb()).toEqual(['BB', 'xyz:BB']);
      startUnread('xyz:BB');
      clock('2026-12-22T11:50');
      expect(await bb()).toEqual(['BB', 'xyz:BB']);
      expect(await unnamed()).toEqual([]);
    });

    /** BB trades since `hour`; xyz:BB had no record when hour 101 was the next one to come. */
    const ruleAlone = (hour: number, flagged: boolean) => buildHlMarketListing([
      { dex: 'standard', markets: [{ name: 'BB', delisted: false, position: 300 }] },
      { dex: 'xyz', markets: [{ name: 'xyz:BB', delisted: flagged, position: 0 }] },
    ], START, new Map([['BB', { from: hour, to: hour }], ['xyz:BB', { from: 101, to: Infinity, notStarted: true }]]));

    it('the rule alone: BB trades since hour 100, xyz:BB was read as not started and is no longer flagged', () => {
      const l = ruleAlone(100, false);
      expect([...l.names]).toEqual([['BB', 'BB'], ['xyz:BB', 'BBSTOCK']]);
      expect([l.unnamed, [...l.ambiguous.keys()]]).toEqual([[], []]);
    });

    it.each([101, 102])('the rule alone: a stock no longer flagged may have started in the look\'s own hour or since, so BB from hour %i is refused', (hour) => {
      expect([[...ruleAlone(hour, false).names], [...ruleAlone(hour, false).ambiguous.keys()]]).toEqual([[], ['BB', 'BBSTOCK']]);
      expect([...ruleAlone(hour, true).names]).toEqual([['BB', 'BB'], ['xyz:BB', 'BBSTOCK']]); // still flagged: not started
    });

    it.each([
      ['a stock on the name of a coin', 'xyz:BB', ['BB', 'xyz:BB'], []],
      ['a coin on the name of a stock', 'BB', ['xyz:BB', null], ['BB younger_standard']],
    ] as [string, string, (string | null)[], string[]][])('a market that was not in the last list of its dex is the younger one from its first minute, whether HL answers for it or not (%s)', async (_who, fresh, meaning, without) => {
      listBb({ [fresh]: hl500 });
      const listed = before(fresh);
      clock('2026-12-22T10:50');
      await listHlMarkets();
      listed();
      clock('2026-12-22T11:50');
      expect([await bb(), await unnamed()]).toEqual([meaning, without]);
    });

    it.each([
      ['neither list was read', () => { hl.metaFailure = () => new Error('HL API 500: Internal Server Error'); }],
      ['the stocks\' was not', () => { hl.xyz = []; }],
    ])('a list that failed is no look: a market new since the last good one can be as old as that (%s)', async (_which, fail) => {
      listBb({ BB: at('2026-12-22T11:00:00.031'), 'xyz:BB': hl500 });
      const listed = before('BB', 'xyz:BB');
      clock('2026-12-22T10:50');
      await listHlMarkets();
      fail(); // both start before 11:00
      clock('2026-12-22T11:50');
      await listHlMarkets();
      hl.metaFailure = null;
      listed();
      clock('2026-12-22T12:05');
      await refused('BB', 'BBSTOCK');
      expect(await unnamed()).toEqual(['BB age_unread', 'xyz:BB age_unread']);
    });

    it('an entry of the last list that could not be read is no market that was missing from it', async () => {
      listBb({ 'xyz:BB': hl500 });
      const xyz = hl.xyz;
      hl.xyz = xyz.map((m) => (m === 'xyz:BB' ? '' : m));
      clock('2026-12-22T10:50');
      await listHlMarkets();
      hl.xyz = xyz;
      clock('2026-12-22T11:50');
      await refused('BB', 'BBSTOCK');
    });

    it('a market that was in an earlier list of this process is no newcomer when a shorter one comes in between', async () => {
      listBb({ 'xyz:BB': hl500 });
      clock('2026-12-22T09:50');
      await refused('BB');
      const listed = before('xyz:BB');
      clock('2026-12-22T10:50');
      expect(await bb()).toEqual(['BB', null]);
      listed();
      clock('2026-12-22T11:50');
      await refused('BB', 'BBSTOCK');
    });

    it.each([
      ['200 of the 231 coins, without the older BB', 'standard', 200, { BB: '2026-01-22T15:00', 'xyz:BB': '2026-05-26T19:00' }, 'BB', ['BB', 'xyz:BB']],
      ['80 of the 160 stocks, without the older xyz:BB', 'xyz', 80, { BB: '2026-12-20T09:00', 'xyz:BB': '2026-05-26T19:00' }, 'xyz:BB', ['xyz:BB', null]],
    ] as [string, 'standard' | 'xyz', number, Record<string, string>, string, (string | null)[]][])('a first list that came half-filled makes nobody a newcomer in the next one (%s)', async (_what, dex, first, starts, older, meaning) => {
      fillTo(230);
      list(['BB'], [...Array.from({ length: 157 }, (_, i) => `xyz:S${i}`), 'xyz:BB'], Object.fromEntries(Object.entries(starts).map(([m, iso]) => [m, at(iso)])));
      const whole = hl[dex];
      expect([hl.standard.length, hl.xyz.length, whole.at(-1)]).toEqual([231, 160, older]);
      hl.firstFunding[older] = hl500;
      hl[dex] = whole.slice(0, first);
      clock('2026-12-22T10:50');
      await listHlMarkets();
      hl[dex] = whole;
      clock('2026-12-22T11:50');
      await refused('BB', 'BBSTOCK');
      hl.firstFunding[older] = at(starts[older]);
      clock('2026-12-22T11:51');
      expect(await bb()).toEqual(meaning);
    });

    it.each([[20, false], [21, true]])('HL adds a few markets at a time: in a list that grew by %i, a newcomer whose start is unread takes the names along: %s', async (grown, refuses) => {
      const fresh = ['BB', ...Array.from({ length: grown - 1 }, (_, i) => `NEW${i}`)];
      listBb({ BB: hl500 });
      list(fresh.slice(1), []);
      const listed = before(...fresh);
      clock('2026-12-22T10:50');
      await listHlMarkets();
      listed();
      clock('2026-12-22T11:50');
      if (refuses) await refused('BB', 'BBSTOCK');
      else expect(await bb()).toEqual(['xyz:BB', null]);
    });

    it.each([['BB', 'xyz:BB'], ['xyz:BB', 'BB']])('two newcomers that start in one hour, read one after the other: neither has the name in between (%s first)', async (first, second) => {
      listBb({ [first]: noRecord, [second]: hl500 });
      const listed = before('BB', 'xyz:BB');
      clock('2026-12-22T13:10');
      await listHlMarkets();
      listed();
      clock('2026-12-22T13:20');
      await refused('BB', 'BBSTOCK');
      hl.firstFunding[first] = at('2026-12-22T14:00:00.031');
      clock('2026-12-22T14:05');
      await refused('BB', 'BBSTOCK');
      expect(await unnamed()).toEqual(['BB age_unread', 'xyz:BB age_unread']);
      hl.firstFunding[second] = at('2026-12-22T14:00:00.007');
      clock('2026-12-22T14:06');
      await refused('BB', 'BBSTOCK');
      expect(await unnamed()).toEqual(['BB same_age', 'xyz:BB same_age']);
    });

    it('a market that starts in the first minute of an hour has its record an hour later, like one that starts after it', async () => {
      listBb({ BB: noRecord, 'xyz:BB': noRecord }); // BB started at 13:00:10
      hl.delisted.add('xyz:BB');
      clock('2026-12-22T13:00:20');
      expect(await bb()).toEqual(['BB', 'xyz:BB']);
      clock('2026-12-22T13:08:30');
      expect(await bb()).toEqual(['BB', 'xyz:BB']); // by this list too the stock has not started
      startUnread('xyz:BB'); // it does at 13:24: both have the record of 14:00 as their first
      clock('2026-12-22T13:32:30');
      await refused('BB', 'BBSTOCK');
    });

    it('a new coin keeps the name of a stock HL listed ahead and starts later: the last list that flags the stock counts, not the first', async () => {
      listBb({ BB: noRecord, 'xyz:BB': noRecord });
      hl.delisted.add('xyz:BB');
      const listed = before('BB');
      clock('2026-12-22T09:00');
      await listHlMarkets();
      listed(); // BB starts at 09:35
      clock('2026-12-22T09:40');
      expect(await bb()).toEqual(['BB', 'xyz:BB']);
      hl.firstFunding.BB = at('2026-12-22T10:00:00.031');
      clock('2026-12-22T10:30');
      expect(await bb()).toEqual(['BB', 'xyz:BB']);
      startUnread('xyz:BB'); // at 11:15
      clock('2026-12-22T11:20');
      expect(await bb()).toEqual(['BB', 'xyz:BB']);
    });

    it('a stock seen trading has started: when HL flags it again it is closed, and no newcomer', async () => {
      listBb({ BB: noRecord, 'xyz:BB': noRecord });
      for (const m of ['BB', 'xyz:BB']) hl.delisted.add(m);
      clock('2026-12-22T10:50');
      await refused('BB', 'BBSTOCK'); // neither has started
      for (const m of ['BB', 'xyz:BB']) hl.delisted.delete(m); // both do at 11:20
      clock('2026-12-22T11:30');
      await market('BTC'); // a new list, and no start is read
      hl.delisted.add('xyz:BB'); // HL closes the stock
      clock('2026-12-22T12:30');
      await market('BTC');
      hl.firstFunding.BB = at('2026-12-22T12:00:00.031');
      hl.firstFunding['xyz:BB'] = hl500;
      await refused('BB', 'BBSTOCK');
    });

    it('a restart forgets the look: both names are refused until HL answers', async () => {
      listBb({ 'xyz:BB': noRecord });
      hl.delisted.add('xyz:BB');
      clock('2026-12-22T10:50');
      expect(await bb()).toEqual(['BB', 'xyz:BB']);
      startUnread('xyz:BB');
      _resetHyperliquidMetaCache();
      clock('2026-12-22T11:50');
      await refused('BB', 'BBSTOCK');
      hl.firstFunding['xyz:BB'] = at('2026-12-22T11:00:00.031');
      clock('2026-12-22T11:51');
      expect(await bb()).toEqual(['BB', 'xyz:BB']);
    });

    it('a name kept by a look costs its caller no request; the next listing asks for the start, and HL\'s record decides', async () => {
      listBb({ 'xyz:BB': noRecord });
      hl.delisted.add('xyz:BB');
      clock('2026-12-22T10:50');
      await bb();
      startUnread('xyz:BB');
      clock('2026-12-22T11:50');
      hl.requests = [];
      expect(await bb()).toEqual(['BB', 'xyz:BB']);
      expect(hl.ageReads()).toEqual([]);
      await listHlMarkets();
      expect(hl.ageReads()).toEqual(['xyz:BB']); // the coin's own start is known
      hl.firstFunding['xyz:BB'] = at('2026-05-26T19:00:00.012'); // it had traded, long before HL flagged it
      clock('2026-12-22T11:51');
      await listHlMarkets();
      expect([await bb(), await unnamed()]).toEqual([['xyz:BB', null], ['BB younger_standard']]);
    });
  });

  describe('its readers take the names from the listing', () => {
    const hlRecords = async () => (await collectVenueRecords(new Set(FIELD_VENUES.filter((v) => v !== 'HL')))).records.HL!;
    const bares = async (): Promise<string[]> => (await hlRecords()).map((r) => `${r.bare}=${r.native}`);

    it('the scan universe and the seeder give each contract its own name, and an unnamed one none', async () => {
      listStx();
      listBb();
      const scan = (await fetchVenueUniverse('HL')).map((a) => a.coin);
      expect(scan).toContain('STX');
      expect(scan).not.toContain('BB'); // the standard dex's BB is unnamed, and this universe is the standard dex
      expect(scan).toHaveLength(hl.standard.filter((name) => name !== '').length - 1);
      const seeds = await UNIVERSE_FETCHERS.HL!(0);
      expect(seeds).toEqual(expect.arrayContaining(['STX', 'STXSTOCK', 'BB']));
      expect(new Set(seeds).size).toBe(seeds.length); // BB once: the stock
    });

    it('the open-interest ranking leaves an unnamed contract out, and gives its place to the next one', async () => {
      listBb();
      hl.price = { BB: '90000' }; // second by open interest
      _resetOiRankingCache();
      const top2 = async (): Promise<string[]> => (await getTopAssetsByOI(2)).map((a) => a.coin);
      expect(await top2()).toEqual(['BTC', 'BB']); // HL's listing isn't read yet: its own standard names, as before
      await listHlMarkets();
      expect(await top2()).toEqual(['BTC', 'SPX']);
      _resetOiRankingCache();
    });

    it('the seeder tells a stock by its dex: the 20 largest are seeded, and SPX, a coin on HL, takes none of their places', async () => {
      hl.standard = ['BTC', 'SPX'];
      hl.xyz = Array.from({ length: 22 }, (_, i) => `xyz:S${i}`);
      hl.price = { SPX: '490.5', ...Object.fromEntries(hl.xyz.map((market, i) => [market, String(500 - i)])) };
      const stocks = Array.from({ length: 20 }, (_, i) => `S${i}`);
      expect(await UNIVERSE_FETCHERS.HL!(0)).toEqual(['BTC', ...stocks.slice(0, 10), 'SPX', ...stocks.slice(10)]);
      // Cut at 5: a stock below the cut is still seeded, and SPX below it is not, like any coin.
      expect(await UNIVERSE_FETCHERS.HL!(5)).toEqual(['BTC', ...stocks]);
    });

    it('the seeder leaves out a stock without a name: a younger BB whose BBSTOCK is taken is not seeded as BB', async () => {
      listBb({ BB: at('2026-01-22T15:00') });
      list([], ['xyz:BBSTOCK']);
      expect((await UNIVERSE_FETCHERS.HL!(0)).filter((coin) => coin.startsWith('BB')).sort()).toEqual(['BB', 'BBSTOCK']);
      expect(await unnamed()).toEqual(['xyz:BB stock_name_taken']);
    });

    it('without a listing the scan universe keeps HL\'s own standard names, as before', async () => {
      const own = [...hl.standard];
      hl.xyz = []; // no xyz universe → no listing
      expect((await fetchVenueUniverse('HL')).map((a) => a.coin).sort()).toEqual(own.map((n) => n.toUpperCase()).sort());
    });

    it('the asset-class detector: one HL request, no age read, a shared name left out until it is settled', async () => {
      const shared = async (): Promise<string[]> => (await bares()).filter((b) => /^(STX|BB)/.test(b));
      listStx();
      listBb();
      expect(await shared()).toEqual(['STX=STX', 'STXSTOCK=xyz:STX']);
      expect(hl.requests).toEqual([{ type: 'allPerpMetas' }]);
      await listHlMarkets(); // the server's warmer, or the HL seeder's own coin list, has read the ages
      expect(await shared()).toEqual(['STX=STX', 'STXSTOCK=xyz:STX', 'BB=xyz:BB']);
      const { ledger } = buildAssetClassSnapshot({ HL: await hlRecords() }, []);
      expect([ledger.collisions, ledger.lost]).toEqual([[], []]);
      expect((await fetchHlMarketListing()).names.get('xyz:BB')).toBe('BB');
    });

    it('classes read before a shared name was settled are read once more after it, and no caller waits for that', async () => {
      const reads = (): number => hl.of('allPerpMetas').length;
      const classes = (): unknown[] => [getAssetClass('LATE', 'HL'), getAssetClass('LATESTOCK', 'HL')];
      listLate();
      _setDetectorsForTest({ HL: _detectorForTest('HL') });
      await warmAssetClasses(); // at boot, whichever warmer comes first
      expect(classes()).toEqual([null, null]);
      await warmAssetClasses(); // nothing new to read
      expect(reads()).toBe(1);
      await listHlMarkets(); // the ages are read
      await warmAssetClasses();
      expect(classes()).toEqual([null, null]); // the caller had the classes in hand, not the new read
      await vi.waitFor(() => expect(classes()).toEqual(['CRYPTO', 'EQUITY']));
      await warmAssetClasses();
      expect(reads()).toBe(2);
      _clearAssetClassCache();
    });

    it('a stock HL listed after the names in hand were read costs one more read, not one per call', async () => {
      const reads = (): number => hl.of('allPerpMetas').length;
      const sixCalls = async (): Promise<void> => {
        for (let i = 0; i < 6; i++) { await warmAssetClasses(); await new Promise((r) => setTimeout(r, 0)); }
      };
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(START);
      listLate();
      hl.xyz = hl.xyz.slice(0, -1);
      await listHlMarkets(); // the coin alone has the name, for as long as this listing stands
      hl.xyz = [...hl.xyz, 'xyz:LATE'];
      _setDetectorsForTest({ HL: _detectorForTest('HL') });
      await sixCalls();
      expect(reads()).toBe(2);
      vi.setSystemTime(START + HL_MARKET_TTL_MS + 1_000);
      await listHlMarkets(); // the next listing settles both
      await sixCalls();
      expect(reads()).toBe(3);
      expect([getAssetClass('LATE', 'HL'), getAssetClass('LATESTOCK', 'HL')]).toEqual(['CRYPTO', 'EQUITY']);
      _clearAssetClassCache();
    });

    it('one read serves every caller, and none follows while every contract in it has its name', async () => {
      _setDetectorsForTest({ HL: _detectorForTest('HL') });
      await Promise.all([warmAssetClasses(), warmAssetClasses()]);
      await listHlMarkets();
      await warmAssetClasses();
      expect(hl.of('allPerpMetas')).toHaveLength(1);
      _clearAssetClassCache();
    });

    it('a script warms once and has every name: HL\'s names are settled before the classes are read', async () => {
      listLate();
      _setDetectorsForTest({ HL: _detectorForTest('HL') });
      await warmTierCaches();
      expect([getAssetClass('LATE', 'HL'), getAssetClass('LATESTOCK', 'HL')]).toEqual(['CRYPTO', 'EQUITY']);
      expect(hl.of('allPerpMetas')).toHaveLength(1);
      _clearAssetClassCache();
    });

    it('HL down when a script warms: the other exchanges\' classes are read all the same', async () => {
      hl.metaFailure = () => new Error('HL API 500: Internal Server Error');
      const binance = vi.fn(async () => []);
      _setDetectorsForTest({ BINANCE: binance });
      await warmTierCaches();
      expect(binance).toHaveBeenCalledTimes(1);
      _clearAssetClassCache();
    });

    it('the funding label names the contract behind the coin', async () => {
      listStx();
      await listHlMarkets();
      const rows = await fetchTradFiFundingByVenue('SPCX');
      expect(rows.find((r) => r.venue === 'HL')?.venueSymbol).toBe('xyz:SPCX');
    });
  });
});
