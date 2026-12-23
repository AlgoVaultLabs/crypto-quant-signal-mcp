/**
 * tests/unit/oi-snapshot-sampler-keys.test.ts — AOE-SPREAD-COVERAGE-W1 (AC3)
 *
 * The sampler joins a venue's universe to its structural gaps map BY COIN KEY and stores that key as
 * `symbol`. The two keys come from two modules: `exchange-universe.ts` (the pool) and
 * `structural-sources.ts` (the gaps map). Measured 2026-12-09: BINANCE's universe keys `1000PEPEUSDT`
 * as `1000PEPE` while the gaps map keyed it `PEPE`, so 1000PEPE sat in the pool for 672/672 hours
 * with mark, index, basis and spread all NULL; and `CATUSDT` + `1000CATUSDT` both folded onto `CAT`.
 *
 * Both fetchers run for real here over ONE stubbed upstream, so a change to either side's key
 * function — the universe's or the gaps map's — fails this file:
 *   - every universe coin of BINANCE, ASTER and PHEMEX is a key of that venue's gaps map, and vice versa;
 *   - an overridden coin's row carries its OWN contract's mark/index/bid/ask;
 *   - its stored symbol stays the universe key (BINANCE `1000PEPE`, ASTER and PHEMEX `PEPE`).
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { upstreamFetch, fetchCurrentOiUsd, recordOiSnapshots, getActivePromotedVenueIds } = vi.hoisted(() => ({
  upstreamFetch: vi.fn(),
  fetchCurrentOiUsd: vi.fn(),
  recordOiSnapshots: vi.fn(),
  getActivePromotedVenueIds: vi.fn(),
}));

vi.mock('../../src/lib/adapters/_upstream-fetch.js', async (orig) => {
  const actual = await orig<typeof import('../../src/lib/adapters/_upstream-fetch.js')>();
  return { ...actual, upstreamFetch };
});
vi.mock('../../src/lib/oi-sources.js', () => ({ fetchCurrentOiUsd }));
vi.mock('../../src/lib/oi-snapshots.js', async (orig) => {
  const actual = await orig<typeof import('../../src/lib/oi-snapshots.js')>();
  return { ...actual, recordOiSnapshots, pruneOiSnapshots: vi.fn() };
});
vi.mock('../../src/lib/venue-store.js', async (orig) => {
  const actual = await orig<typeof import('../../src/lib/venue-store.js')>();
  return { ...actual, getActivePromotedVenueIds };
});

import { fetchVenueUniverse } from '../../src/lib/exchange-universe.js';
import { fetchStructuralGaps } from '../../src/lib/structural-sources.js';
import { runOiSnapshotSampler } from '../../src/scripts/oi-snapshot-sampler.js';
import type { OiSnapshotInput } from '../../src/lib/oi-snapshots.js';

const BUCKET = 1_784_628_000_000;

/** One venue's USDT perps: [symbol, quoteVolume (ranks the pool), mark, index, bid, ask]. */
type Perp = [string, number, number, number, number, number];
const BINANCE_PERPS: Perp[] = [
  ['BTCUSDT', 9e9, 66200.1, 66229.3, 66200.0, 66200.2],
  ['1000PEPEUSDT', 8e9, 0.0102, 0.0101, 0.01019, 0.01021],
  ['CATUSDT', 7e9, 0.11, 0.1, 0.109, 0.111],
  ['1000CATUSDT', 6e9, 0.0042, 0.0041, 0.0041, 0.0043],
  ['1000LUNCUSDT', 5e9, 0.061, 0.06, 0.0609, 0.0611],
];
const ASTER_PERPS: Perp[] = [
  ['BTCUSDT', 9e8, 66201.0, 66228.0, 66199.0, 66203.0],
  ['1000PEPEUSDT', 8e8, 0.0103, 0.0102, 0.0102, 0.0104],
  ['1000SHIBUSDT', 7e8, 0.0141, 0.014, 0.01405, 0.01415],
];
const PHEMEX_PERPS: Perp[] = [
  ['BTCUSDT', 9e8, 66202.0, 66230.0, 66201.0, 66204.0],
  ['u1000PEPEUSDT', 8e8, 0.0104, 0.0103, 0.01035, 0.01045],
  ['u1000SHIBUSDT', 7e8, 0.0142, 0.0141, 0.01415, 0.01425],
];

/** Phemex's three answers: the ticker the universe reads, the contract list, and the book. */
function phemex(path: string): unknown {
  switch (path) {
    case '/md/v2/ticker/24hr/all':
      return { result: PHEMEX_PERPS.map(([symbol, qv, mark, index]) => ({
        symbol, turnoverRv: String(qv), openInterestRv: String(qv / mark), markPriceRp: String(mark), indexPriceRp: String(index),
        openRp: String(mark), closeRp: String(mark), fundingRateRr: '0.0001',
      })) };
    case '/public/products':
      return { data: { perpProductsV2: PHEMEX_PERPS.map(([symbol]) => ({ symbol, status: 'Listed' })) } };
    case '/md/v3/ticker/24hr/all':
      return { result: PHEMEX_PERPS.map(([symbol, , , , bid, ask]) => ({ symbol, bidRp: String(bid), askRp: String(ask) })) };
    default:
      throw new Error(`unmocked path: ${path}`);
  }
}

/** Route the fapi-shaped endpoints both Binance-family venues share, per host, and Phemex's own. */
function arm(): void {
  const hosts: Record<string, Perp[]> = { 'fapi.binance.com': BINANCE_PERPS, 'fapi.asterdex.com': ASTER_PERPS };
  upstreamFetch.mockImplementation(async (_cfg: unknown, req: { url: string }) => {
    const u = new URL(req.url);
    if (u.host === 'api.phemex.com') return phemex(u.pathname);
    const perps = hosts[u.host];
    if (!perps) throw new Error(`unmocked host: ${req.url}`);
    switch (u.pathname) {
      case '/fapi/v1/ticker/24hr':
        return perps.map(([symbol, qv, mark]) => ({ symbol, quoteVolume: String(qv), lastPrice: String(mark), openPrice: String(mark) }));
      case '/fapi/v1/exchangeInfo':
        return { symbols: perps.map(([symbol]) => ({ symbol, status: 'TRADING', contractType: 'PERPETUAL' })) };
      case '/fapi/v1/premiumIndex':
        return perps.map(([symbol, , mark, index]) => ({ symbol, markPrice: String(mark), indexPrice: String(index) }));
      case '/fapi/v1/ticker/bookTicker':
        return perps.map(([symbol, , , , bid, ask]) => ({ symbol, bidPrice: String(bid), askPrice: String(ask) }));
      default:
        throw new Error(`unmocked path: ${req.url}`);
    }
  });
}

beforeEach(() => {
  upstreamFetch.mockReset();
  fetchCurrentOiUsd.mockReset();
  fetchCurrentOiUsd.mockResolvedValue([]);
  recordOiSnapshots.mockReset();
  recordOiSnapshots.mockResolvedValue(0);
  getActivePromotedVenueIds.mockReset();
  arm();
});

describe('the pool and the gaps map share one key per venue that sells a coin by the thousand', () => {
  it.each(['BINANCE', 'ASTER', 'PHEMEX'] as const)('%s: universe keys == gaps-map keys', async (venue) => {
    const universe = (await fetchVenueUniverse(venue)).map((a) => a.coin);
    const gaps = await fetchStructuralGaps(venue);
    expect(universe.length).toBeGreaterThan(0);
    expect(new Set(universe)).toEqual(new Set(gaps.keys()));
    expect(universe.length).toBe(gaps.size); // no two contracts folded onto one key
  });
});

describe('oi-snapshot-sampler — an overridden coin gets its own structural fields (AC3)', () => {
  const rowsOf = (venue: string): Map<string, OiSnapshotInput> => {
    const call = recordOiSnapshots.mock.calls.find((c) => c[0] === venue);
    if (!call) throw new Error(`no rows for ${venue}`);
    return new Map((call[1] as OiSnapshotInput[]).map((r) => [r.symbol, r]));
  };
  const fields = (p: Perp) => ({ mark: p[2], index: p[3], bid: p[4], ask: p[5] });

  it('BINANCE: 1000PEPE, CAT, 1000CAT and 1000LUNC each carry their own contract, under the universe key', async () => {
    getActivePromotedVenueIds.mockResolvedValue(['BINANCE']);
    await runOiSnapshotSampler(BUCKET);
    const rows = rowsOf('BINANCE');
    expect([...rows.keys()].sort()).toEqual(['1000CAT', '1000LUNC', '1000PEPE', 'BTC', 'CAT']);
    for (const p of BINANCE_PERPS) {
      expect(rows.get(p[0].replace(/USDT$/, '')), p[0]).toMatchObject(fields(p));
    }
  });

  it('ASTER: the universe stores 1000PEPE as PEPE and the row carries 1000PEPEUSDT\'s fields (unchanged)', async () => {
    getActivePromotedVenueIds.mockResolvedValue(['ASTER']);
    await runOiSnapshotSampler(BUCKET);
    const rows = rowsOf('ASTER');
    expect([...rows.keys()].sort()).toEqual(['BTC', 'PEPE', 'SHIB']);
    expect(rows.get('PEPE')).toMatchObject(fields(ASTER_PERPS[1]));
    expect(rows.get('SHIB')).toMatchObject(fields(ASTER_PERPS[2]));
  });

  it('PHEMEX: u1000PEPEUSDT and u1000SHIBUSDT are stored as PEPE and SHIB, each with its own fields', async () => {
    getActivePromotedVenueIds.mockResolvedValue(['PHEMEX']);
    await runOiSnapshotSampler(BUCKET);
    const rows = rowsOf('PHEMEX');
    expect([...rows.keys()].sort()).toEqual(['BTC', 'PEPE', 'SHIB']);
    expect(rows.get('PEPE')).toMatchObject(fields(PHEMEX_PERPS[1]));
    expect(rows.get('SHIB')).toMatchObject(fields(PHEMEX_PERPS[2]));
  });
});
