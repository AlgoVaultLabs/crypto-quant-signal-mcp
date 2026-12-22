/**
 * TRADFI-SYMBOL-ALIAS-W1 canary suite (v1.11.1).
 *
 * Locks the alias-resolution invariants for TIER_3 (TradFi) symbols across all
 * 4 CEX adapters + the forbidden-phrase canary (carries over from
 * CHANGE-DEFAULT-EXCHANGE-W1's "no HL-only TradFi" rule).
 *
 * Refresh procedure if the alias tests start failing on a future CEX listing change:
 *   1. Re-run the Plan-Mode coverage probe per
 *      `audits/TRADFI-SYMBOL-ALIAS-W1-endpoint-truth.md` §2.
 *   2. Update the adapter's `TRADFI_ALIASES` map.
 *
 * Which exchange lists a coin is not typed in here or anywhere else: OPS-ASSET-CLASS-TOTALITY-W2 CH3 took the table
 * out, and both tools ask the exchange's own list (`venue-listing.ts`). Its rules are pinned in
 * `venue-listing.test.ts`; the tools' side of it is pinned below.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Address → what that exchange answers. Everything else is refused, so nothing reaches the network. */
const { net } = vi.hoisted(() => ({ net: new Map<string, (body: string) => unknown>() }));
vi.mock('../../src/lib/adapters/_upstream-fetch.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/adapters/_upstream-fetch.js')>()),
  upstreamFetch: vi.fn(async (_cfg: unknown, req: { url: string; body?: string }) => {
    const answer = net.get(req.url);
    if (!answer) throw new Error(`tradfi-symbol-alias: address not modelled (${req.url})`);
    return answer(req.body ?? '');
  }),
}));
vi.mock('../../src/lib/exchange-adapter.js', () => ({ getAdapter: vi.fn() }));
vi.mock('../../src/lib/performance-db.js', () => ({
  recordSignal: vi.fn(), recordFunding: vi.fn(), recordHoldCount: vi.fn(), getFundingZScore: vi.fn().mockResolvedValue(null),
  getDb: vi.fn(), isShortLivedScript: () => false, dbQuery: vi.fn().mockResolvedValue([]), dbExec: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../src/lib/license.js', async (orig) => {
  const m = await orig<typeof import('../../src/lib/license.js')>();
  return { ...m, trackCall: vi.fn(m.trackCall) };
});

import { toBinanceSymbol, fromBinanceSymbol } from '../../src/lib/adapters/binance.js';
import { _resetHyperliquidMetaCache, listHlMarkets } from '../../src/lib/adapters/hyperliquid.js';
import { toBybitSymbol, fromBybitSymbol } from '../../src/lib/adapters/bybit.js';
import { toBitgetSymbol, fromBitgetSymbol } from '../../src/lib/adapters/bitget.js';
import { toOKXInstId, fromOKXInstId } from '../../src/lib/adapters/okx.js';
import { _clearAssetClassCache, _loadVenueRecordsForTest } from '../../src/lib/asset-class-detection.js';
import { _clearCache, _setScorerOverride, _setSnapshotForTest } from '../../src/lib/cross-asset-grid.js';
import { TradFiSymbolUnsupportedOnVenueError } from '../../src/lib/errors.js';
import { getAdapter } from '../../src/lib/exchange-adapter.js';
import { _resetAdmissionStatusCacheForTest, refreshVenueList } from '../../src/lib/exchange-universe.js';
import { resetLicenseCache, trackCall } from '../../src/lib/license.js';
import { _clearTradFiFundingCache } from '../../src/lib/tradfi-funding.js';
import { _resetVenueListingForTest } from '../../src/lib/venue-listing.js';
import { getMarketRegime } from '../../src/tools/get-market-regime.js';
import { getTradeSignal } from '../../src/tools/get-trade-call.js';
import type { ExchangeId } from '../../src/types.js';

const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = join(dirname(__filename), '..', '..');

describe('TRADFI_ALIASES — forward resolution (canonical → CEX-native)', () => {
  it('Binance: GOLD → XAUUSDT', () => {
    expect(toBinanceSymbol('GOLD')).toBe('XAUUSDT');
  });
  it('Binance: SILVER → XAGUSDT', () => {
    expect(toBinanceSymbol('SILVER')).toBe('XAGUSDT');
  });
  it('Binance: PLATINUM → XPTUSDT', () => {
    expect(toBinanceSymbol('PLATINUM')).toBe('XPTUSDT');
  });
  it('Binance: PALLADIUM → XPDUSDT', () => {
    expect(toBinanceSymbol('PALLADIUM')).toBe('XPDUSDT');
  });
  it('Binance: BTC → BTCUSDT (crypto-major path unchanged — no alias)', () => {
    expect(toBinanceSymbol('BTC')).toBe('BTCUSDT');
  });
  it('Binance: PEPE → 1000PEPEUSDT (meme-coin 1000-prefix path unchanged)', () => {
    expect(toBinanceSymbol('PEPE')).toBe('1000PEPEUSDT');
  });

  it('Bybit: GOLD → XAUUSDT', () => {
    expect(toBybitSymbol('GOLD')).toBe('XAUUSDT');
  });
  it('Bybit: SILVER → XAGUSDT', () => {
    expect(toBybitSymbol('SILVER')).toBe('XAGUSDT');
  });
  it('Bybit: ETH → ETHUSDT (crypto-major path unchanged)', () => {
    expect(toBybitSymbol('ETH')).toBe('ETHUSDT');
  });

  it('Bitget: GOLD → XAUUSDT', () => {
    expect(toBitgetSymbol('GOLD')).toBe('XAUUSDT');
  });
  it('Bitget: PLATINUM → XPTUSDT', () => {
    expect(toBitgetSymbol('PLATINUM')).toBe('XPTUSDT');
  });
  it('Bitget: SOL → SOLUSDT (crypto-major path unchanged)', () => {
    expect(toBitgetSymbol('SOL')).toBe('SOLUSDT');
  });

  it('OKX: GOLD → XAU-USDT-SWAP', () => {
    expect(toOKXInstId('GOLD')).toBe('XAU-USDT-SWAP');
  });
  it('OKX: COPPER → XCU-USDT-SWAP', () => {
    expect(toOKXInstId('COPPER')).toBe('XCU-USDT-SWAP');
  });
  it('OKX: NATGAS → NG-USDT-SWAP', () => {
    expect(toOKXInstId('NATGAS')).toBe('NG-USDT-SWAP');
  });
  it('OKX: BTC → BTC-USDT-SWAP (crypto-major path unchanged)', () => {
    expect(toOKXInstId('BTC')).toBe('BTC-USDT-SWAP');
  });
});

describe('TRADFI_ALIASES — reverse resolution (CEX-native → canonical)', () => {
  it('Binance: XAUUSDT → GOLD', () => {
    expect(fromBinanceSymbol('XAUUSDT')).toBe('GOLD');
  });
  it('Binance: XAGUSDT → SILVER', () => {
    expect(fromBinanceSymbol('XAGUSDT')).toBe('SILVER');
  });
  it('Binance: 1000PEPEUSDT → PEPE (meme-coin reverse path unchanged)', () => {
    expect(fromBinanceSymbol('1000PEPEUSDT')).toBe('PEPE');
  });
  it('Binance: BTCUSDT → BTC (crypto-major reverse path unchanged)', () => {
    expect(fromBinanceSymbol('BTCUSDT')).toBe('BTC');
  });

  it('Bybit: XAUUSDT → GOLD', () => {
    expect(fromBybitSymbol('XAUUSDT')).toBe('GOLD');
  });
  it('Bitget: XPDUSDT → PALLADIUM', () => {
    expect(fromBitgetSymbol('XPDUSDT')).toBe('PALLADIUM');
  });
  it('OKX: XAU-USDT-SWAP → GOLD', () => {
    expect(fromOKXInstId('XAU-USDT-SWAP')).toBe('GOLD');
  });
  it('OKX: XCU-USDT-SWAP → COPPER', () => {
    expect(fromOKXInstId('XCU-USDT-SWAP')).toBe('COPPER');
  });
  it('OKX: BTC-USDT-SWAP → BTC (crypto-major path unchanged)', () => {
    expect(fromOKXInstId('BTC-USDT-SWAP')).toBe('BTC');
  });
});

/** Three exchanges' own lists: contract names as they serve them, and the tag each files the contract under. */
const LISTS = {
  BINANCE: { url: 'https://fapi.binance.com/fapi/v1/exchangeInfo',
    wrap: (names: string[]) => ({ symbols: names.map((symbol) => ({ symbol, status: 'TRADING' })) }) },
  GATE: { url: 'https://api.gateio.ws/api/v4/futures/usdt/contracts',
    wrap: (names: string[]) => names.map((name) => ({ name, status: 'trading', in_delisting: false })) },
  KUCOIN: { url: 'https://api-futures.kucoin.com/api/v1/contracts/active',
    wrap: (names: string[]) => ({ data: names.map((symbol) => ({ symbol, status: 'Open' })) }) },
};
type Listed = keyof typeof LISTS;
/** RIVN and AAPL are stocks; STX and QNT are tokens here, and stocks of the same name trade elsewhere. */
const RECORDS: Record<Listed, [contract: string, tag: string][]> = {
  BINANCE: [['BTCUSDT', 'PERPETUAL'], ['RIVNUSDT', 'EQUITY'], ['STXUSDT', 'EQUITY'], ['QNTUSDT', 'EQUITY']],
  GATE: [['BTC_USDT', ''], ['AAPL_USDT', 'stocks'], ['RIVN_USDT', 'stocks'], ['STX_USDT', '']],
  KUCOIN: [['XBTUSDTM', 'CRYPTO'], ['QNTUSDTM', 'CRYPTO']],
};
const LISTS_READ_AT = Date.parse('2026-12-22T10:00:00Z');
const VALID_FOR = 600_000;

const TOOLS: { tool: string; ask: (coin: string, exchange: ExchangeId) => Promise<unknown>; chargedWhenRefused: number }[] = [
  { tool: 'get_trade_call', ask: (coin, exchange) => getTradeSignal({ coin, exchange, timeframe: '1h' }), chargedWhenRefused: 0 },
  { tool: 'get_market_regime', ask: (coin, exchange) => getMarketRegime({ coin, exchange, timeframe: '1h' }), chargedWhenRefused: 1 },
];

/** A market with data, so a call that gets past the gate is answered. */
function stubAdapter(): ReturnType<typeof getAdapter> {
  const bars = Array.from({ length: 120 }, (_, i) => {
    const close = 100 + Math.sin(i * 0.4) * 4;
    return { open: close - 0.5, high: close + 1, low: close - 1, close, volume: 1000, time: Date.now() - (120 - i) * 3_600_000 };
  });
  const context = { coin: 'X', funding: 0.0001, fundingAnnualized: 0.1, openInterest: 1e6, prevDayPx: 99, volume24h: 1e8, oraclePx: 100, markPx: 100 };
  return {
    getName: () => 'stub', getCandles: async () => bars, getAssetContext: async () => context, getCurrentPrice: async () => 100,
    getPredictedFundings: async () => [], getFundingHistory: async () => [],
  } as unknown as ReturnType<typeof getAdapter>;
}

describe.each(TOOLS)('$tool answers for what the exchange trades (OPS-ASSET-CLASS-TOTALITY-W2 CH3)', ({ ask, chargedWhenRefused }) => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: LISTS_READ_AT });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.CQS_API_KEY = 'test-key';
    resetLicenseCache();
    _clearCache();
    _setScorerOverride(null);
    _setSnapshotForTest([]);
    vi.mocked(trackCall).mockClear();
    vi.mocked(getAdapter).mockReset();
    vi.mocked(getAdapter).mockReturnValue(stubAdapter());
    _resetVenueListingForTest();
    _resetAdmissionStatusCacheForTest();
    _loadVenueRecordsForTest(RECORDS);
    for (const exchange of Object.keys(LISTS) as Listed[]) {
      net.set(LISTS[exchange].url, () => LISTS[exchange].wrap(RECORDS[exchange].map(([contract]) => contract)));
      await refreshVenueList(exchange);
    }
  });
  afterEach(() => {
    net.clear();
    _resetVenueListingForTest();
    _resetAdmissionStatusCacheForTest();
    _clearAssetClassCache();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each([
    ['RIVN', 'BINANCE'], // the typed table had RIVN on Hyperliquid only
    ['AAPL', 'GATE'], // and AAPL on nine exchanges, GATE not among them
    ['STX', 'GATE'], // the token: BINANCE's STX is a stock
    ['QNT', 'KUCOIN'],
  ] as [string, ExchangeId][])('%s trades on %s: the call is answered and charged once', async (coin, exchange) => {
    await expect(ask(coin, exchange)).resolves.toMatchObject({ coin });
    expect(vi.mocked(getAdapter).mock.calls.map(([e]) => e)).toContain(exchange);
    expect(trackCall).toHaveBeenCalledTimes(1);
  });

  it('a stock the exchange does not list is refused before anything is asked, naming who trades it now and the day of the list', async () => {
    const e = await ask('RIVN', 'KUCOIN').then(() => null, (err: unknown) => err);
    expect(e).toBeInstanceOf(TradFiSymbolUnsupportedOnVenueError);
    expect(e).toMatchObject({
      coin: 'RIVN', requestedExchange: 'KUCOIN', suggestedVenues: ['BINANCE', 'GATE'], probedAt: '2026-12-22',
      message: 'RIVN is not listed on KUCOIN as of 2026-12-22. Supported venues for RIVN: BINANCE, GATE.',
    });
    expect(getAdapter).not.toHaveBeenCalled();
    expect(trackCall).toHaveBeenCalledTimes(chargedWhenRefused);
  });

  it('a list that is too old, or could not be read, refuses nobody', async () => {
    vi.setSystemTime(LISTS_READ_AT + VALID_FOR);
    await expect(ask('RIVN', 'KUCOIN')).resolves.toMatchObject({ coin: 'RIVN' });
    await refreshVenueList('BINANCE');
    net.set(LISTS.KUCOIN.url, () => { throw new Error('KuCoin is down'); });
    await expect(refreshVenueList('KUCOIN')).rejects.toThrow('KuCoin is down');
    await expect(ask('RIVN', 'KUCOIN')).resolves.toMatchObject({ coin: 'RIVN' });
  });

  it('a token missing from the exchange\'s list goes through: the exchange itself answers for it', async () => {
    _loadVenueRecordsForTest({ ...RECORDS, BINANCE: [...RECORDS.BINANCE, ['PEPE2USDT', 'PERPETUAL']] });
    await expect(ask('PEPE2', 'KUCOIN')).resolves.toMatchObject({ coin: 'PEPE2' });
  });
});

describe('get_market_regime — a contract of Hyperliquid\'s stock dex that nothing classes', () => {
  const reset = (): void => { net.clear(); _resetHyperliquidMetaCache(); _clearAssetClassCache(); _clearTradFiFundingCache(); };
  beforeEach(() => { reset(); vi.mocked(getAdapter).mockReset(); vi.mocked(getAdapter).mockImplementation(() => stubAdapter()); });
  afterEach(reset);

  it('its funding is compared across the exchanges that may trade it, as a stock\'s is; a coin\'s is not', async () => {
    net.set('https://api.hyperliquid.xyz/info', (body) => {
      const universe = (JSON.parse(body) as { dex?: string }).dex === 'xyz' ? [{ name: 'xyz:XYZ100' }] : [{ name: 'SPX' }];
      return [{ universe }, universe.map(() => ({ openInterest: '1', markPx: '1' }))];
    });
    await listHlMarkets();
    const venuesOf = async (coin: string): Promise<string[]> =>
      Object.keys((await getMarketRegime({ coin, exchange: 'HL', timeframe: '1h' })).metrics.funding_by_venue ?? {});
    expect((await venuesOf('XYZ100')).sort()).toEqual(['BINANCE', 'BITGET', 'BYBIT', 'HL', 'OKX']);
    expect(await venuesOf('SPX')).toEqual([]);
  });
});

describe('Forbidden-phrase canary — no HL-only TradFi claim (carries from CHANGE-DEFAULT-EXCHANGE-W1)', () => {
  const SURFACES = [
    'README.md',
    'landing/index.html',
    'landing/docs.html',
    'landing/integrations.html',
    'landing/verify.html',
    'landing/skills.html',
    'landing/llms.txt',
    'landing/llms-full.txt',
    'src/index.ts',
    'src/lib/asset-tiers.ts',
    'src/lib/welcome-page.ts',
    'src/lib/venue-listing.ts',
    'src/tools/get-trade-call.ts',
    'src/tools/get-market-regime.ts',
  ];
  const FORBIDDEN = [
    /TradFi assets[^.]*are HL-only/i,
    /TradFi[^.]*Hyperliquid-only/i,
    /\bHL-only\s+TradFi\b/i,
  ];

  it('no public-surface file ships the "HL-only TradFi" claim', () => {
    const violations: string[] = [];
    for (const f of SURFACES) {
      const abs = join(REPO_ROOT, f);
      if (!existsSync(abs)) continue;
      const txt = readFileSync(abs, 'utf8');
      for (const re of FORBIDDEN) {
        if (re.test(txt)) violations.push(`${f}: matches ${re}`);
      }
    }
    expect(violations, violations.join('\n')).toEqual([]);
  });
});

describe('Version coherence', () => {
  it('package.json version is in 1.x major (TRADFI alias maps persist across all 1.x patches/minors)', () => {
    // Originally pinned 1.11.1 (TRADFI-SYMBOL-ALIAS-W1 shipped at that version);
    // widened to 1.x major after PILOT-ADAPTERS-W1 bumped to 1.12.0. The TradFi
    // alias invariants persist across releases; locking the test to a single
    // patch creates churn at every wave.
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
    expect(pkg.version).toMatch(/^1\.\d+\.\d+$/);
  });
});
