/**
 * tests/unit/exchange-universe-fetchers.test.ts — OPS-SCAN-UNIVERSE-EXPAND-W1.
 *
 * The rich universe fetchers for the newly-promoted venues, via the public dispatch
 * (getExchangeTopAssetsWithVolume / fetchVenueUniverse). Pins: real-OI computation (GATE),
 * volume-PROXY labeling (ASTER oiIsProxy + 1000× override), OI_PROXY_VENUES membership, and the
 * fail-soft-on-unknown-venue contract (a non-promoted / unknown ExchangeId → [], never throws).
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { _resetBinanceAdapterCaches } from '../../src/lib/adapters/binance.js';
import { PROMOTED_VENUE_IDS } from '../../src/lib/capabilities.js';
import {
  getExchangeTopAssetsWithVolume, fetchVenueUniverse, OI_PROXY_VENUES,
} from '../../src/lib/exchange-universe.js';

function resp(json: unknown): Response {
  return { ok: true, status: 200, json: async () => json } as Response;
}

afterEach(() => vi.restoreAllMocks());

describe('exchange-universe — rich fetchers for the newly-promoted venues', () => {
  it('GATE: real OI = total_size × quanto_multiplier × mark_price, sorted OI-desc, USDT-only', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(resp([
      { contract: 'BTC_USDT', total_size: '1000', quanto_multiplier: '0.0001', mark_price: '60000', volume_24h_quote: '5', change_percentage: '-1.5', funding_rate: '0.0001' },
      { contract: 'ETH_USDT', total_size: '1000', quanto_multiplier: '0.001', mark_price: '3000', volume_24h_quote: '9', change_percentage: '2.0', funding_rate: '-0.0002' },
      { contract: 'SOL_USDC', total_size: '9', quanto_multiplier: '1', mark_price: '1', volume_24h_quote: '1' }, // non-USDT → excluded
    ])).mockResolvedValueOnce(resp([ // OPS-ALARM-SINGLE-DERIVATION-W1 CH2: the admission status, fetched second
      { name: 'BTC_USDT', in_delisting: false, status: 'trading' },
      { name: 'ETH_USDT', in_delisting: false, status: 'trading' },
    ]));
    const assets = await getExchangeTopAssetsWithVolume('GATE', 5);
    expect(assets.map((a) => a.coin)).toEqual(['BTC', 'ETH']); // BTC 1000×0.0001×60000=6000 > ETH 1000×0.001×3000=3000
    expect(assets[0].notionalOI_usd).toBe(6000);
    expect(assets[0].changePct24h).toBe(-1.5); // Gate change_percentage is already a %
    expect(assets.every((a) => a.oiIsProxy === undefined)).toBe(true); // REAL OI, not a proxy
    expect(assets.some((a) => a.coin === 'SOL')).toBe(false);
  });

  it('ASTER: volume PROXY (oiIsProxy=true, notionalOI = quoteVolume) + 1000× meme override', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(resp([
      { symbol: 'BTCUSDT', quoteVolume: '1000', priceChangePercent: '1.2' },
      { symbol: '1000PEPEUSDT', quoteVolume: '5000', priceChangePercent: '-3.4' },
      { symbol: 'ETHUSDC', quoteVolume: '9999' }, // non-USDT → excluded
    ])).mockResolvedValueOnce(resp({ symbols: [ // OPS-ALARM-SINGLE-DERIVATION-W1 CH2: admission status
      { symbol: 'BTCUSDT', status: 'TRADING' },
      { symbol: '1000PEPEUSDT', status: 'TRADING' },
    ] }));
    const assets = await fetchVenueUniverse('ASTER');
    expect(assets.map((a) => a.coin)).toEqual(['PEPE', 'BTC']); // volume-desc; 1000PEPE → PEPE
    expect(assets[0].oiIsProxy).toBe(true);
    expect(assets[0].notionalOI_usd).toBe(5000); // ranks by the quoteVolume proxy
    expect(assets[0].changePct24h).toBe(-3.4);
  });

  it('PHEMEX: the lots of PEPE and SHIB carry the coin\'s name, and nothing else is renamed', async () => {
    const listed = ['u1000PEPEUSDT', 'u1000SHIBUSDT', 'u1000BONKUSDT', 'XAUUSDT', 'BTCUSDT'];
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(resp({
      result: listed.map((symbol, i) => ({ symbol, openInterestRv: String(9 - i), markPriceRp: '1', turnoverRv: '1', openRp: '1', closeRp: '1', fundingRateRr: '0' })),
    })).mockResolvedValueOnce(resp({ data: { perpProductsV2: listed.map((symbol) => ({ symbol, status: 'Listed' })) } }));
    expect((await fetchVenueUniverse('PHEMEX')).map((a) => a.coin)).toEqual(['PEPE', 'SHIB', 'U1000BONK', 'XAU', 'BTC']);
  });

  it('fail-soft: a non-promoted / unknown venue returns [] (never throws)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // WEEX gained a fetcher with OPS-WEEX-PROMOTE-W1, so the fail-soft case now uses the two
    // venues that genuinely have none: EDGEX and BITMART, both RETIRED.
    await expect(getExchangeTopAssetsWithVolume('EDGEX', 5)).resolves.toEqual([]);
    await expect(fetchVenueUniverse('BITMART' as never)).resolves.toEqual([]);
  });

  it('OI_PROXY_VENUES = the volume-proxy venues (Binance / Aster / BingX / XT / WEEX)', () => {
    expect(OI_PROXY_VENUES.has('ASTER')).toBe(true);
    expect(OI_PROXY_VENUES.has('BINGX')).toBe(true);
    expect(OI_PROXY_VENUES.has('BINANCE')).toBe(true);
    // OPS-WEEX-PROMOTE-W1: WEEX ranks on quoteVolume — its openInterest endpoint is per-symbol
    // only AND its unit does not reconcile ($10.9B vs $1.09M on contractVal), so a labelled
    // proxy is the honest option and an uninterpretable magnitude is a Factuality hazard.
    expect(OI_PROXY_VENUES.has('WEEX')).toBe(true);
    expect(OI_PROXY_VENUES.has('GATE')).toBe(false);
  });
});

describe('lastPx (OPS-COIN-NAMES-W2): what an exchange last traded at, for the coin names alone', () => {
  const { answers } = JSON.parse(
    readFileSync(path.resolve(__dirname, '../fixtures/coin-names/lists.json'), 'utf8'),
  ) as { answers: Record<string, unknown> };

  /** The recorded day; an exchange with a separate open-interest page is given one that says 1 for each contract. */
  function recordedDay(): void {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      const ticks = (page: string): Record<string, unknown>[] => Object.values(answers[page] as object).find(Array.isArray) as never;
      if (url.includes('/public/open-interest')) {
        return Response.json({ code: '0', data: ticks('okx.com/api/v5/market/tickers').map(({ instId }) => ({ instId, oiCcy: '1', oi: '1' })) });
      }
      if (url.includes('/swap_open_interest')) {
        return Response.json({ data: ticks('hbdm.com/linear-swap-ex/market/detail/batch_merged').map(({ contract_code }) => ({ contract_code, amount: 1, value: 1 })) });
      }
      const page = Object.keys(answers).find((address) => url.includes(address));
      if (!page) throw new Error(`not recorded: ${url}`);
      return Response.json(answers[page]);
    });
  }

  it('is kept where no mark price is read, and stands in for no other field', async () => {
    recordedDay();
    _resetBinanceAdapterCaches();
    const btc: Record<string, unknown> = {};
    for (const exchange of PROMOTED_VENUE_IDS) {
      if (exchange === 'HL') continue; // its rows come with a mark price from its adapter's own page
      const { markPx, lastPx } = (await fetchVenueUniverse(exchange)).find((a) => a.coin === 'BTC')!;
      btc[exchange] = { mark: markPx !== undefined, lastPx };
    }
    expect(btc).toEqual({
      BINANCE: { mark: false, lastPx: 47073.8 },
      ASTER: { mark: false, lastPx: 47079.1 },
      OKX: { mark: false, lastPx: 47067 },
      HTX: { mark: false, lastPx: 47068.3 },
      BINGX: { mark: false, lastPx: 47073.3 },
      WHITEBIT: { mark: false, lastPx: 47074.6 },
      ...Object.fromEntries(['BYBIT', 'BITGET', 'GATE', 'MEXC', 'KUCOIN', 'PHEMEX', 'XT', 'WEEX'].map((v) => [v, { mark: true, lastPx: undefined }])),
    });
  });
});
