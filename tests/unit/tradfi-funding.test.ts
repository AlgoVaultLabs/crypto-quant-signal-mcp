/**
 * Unit tests for the TradFi funding interpretation helper
 * (TRADIFI-SIGNAL-HARDENING-W1, R4/R7), and for which exchanges the cross-venue read asks
 * (OPS-ASSET-CLASS-TOTALITY-W2 CH3).
 */
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

vi.mock('../../src/lib/exchange-adapter.js', () => ({ getAdapter: vi.fn() }));
vi.mock('../../src/lib/venue-listing.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/venue-listing.js')>()),
  readListing: vi.fn(),
}));

import { _clearAssetClassCache, _loadVenueRecordsForTest, getAssetClass } from '../../src/lib/asset-class-detection.js';
import { getAdapter } from '../../src/lib/exchange-adapter.js';
import { _clearTradFiFundingCache, fetchTradFiFundingByVenue, tradfiFundingAnnotation } from '../../src/lib/tradfi-funding.js';
import {
  FUNDING_NOTE_PREIPO,
  FUNDING_NOTE_TRADFI,
} from '../../src/lib/market-sessions-constants.js';
import { readListing, type Listing } from '../../src/lib/venue-listing.js';
import type { ExchangeId } from '../../src/types.js';

describe('tradfiFundingAnnotation', () => {
  it('PREMARKET → FIXED_PREIPO override + pre-IPO note', () => {
    const a = tradfiFundingAnnotation('PREMARKET');
    expect(a.fundingStateOverride).toBe('FIXED_PREIPO');
    expect(a.fundingNote).toBe(FUNDING_NOTE_PREIPO);
    expect(a.fundingNote).toMatch(/fixed/i);
    expect(a.fundingNote).toMatch(/not a sentiment signal/i);
  });

  it.each(['EQUITY', 'KR_EQUITY', 'COMMODITY'] as const)(
    '%s → no state override, structural-near-zero note',
    (cls) => {
      const a = tradfiFundingAnnotation(cls);
      expect(a.fundingStateOverride).toBeNull();
      expect(a.fundingNote).toBe(FUNDING_NOTE_TRADFI);
      expect(a.fundingNote).toMatch(/0% interest component/i);
    },
  );

  it.each(['CRYPTO', 'UNKNOWN'] as const)('%s → no annotation', (cls) => {
    const a = tradfiFundingAnnotation(cls);
    expect(a.fundingStateOverride).toBeNull();
    expect(a.fundingNote).toBeNull();
  });
});

describe('fetchTradFiFundingByVenue — who is asked', () => {
  type State = Listing['state'];
  let asked: ExchangeId[];
  /** Every exchange answers with the same price, so the price check drops nobody. */
  async function askedWhen(states: Partial<Record<ExchangeId, State>>, coin = 'RIVN'): Promise<ExchangeId[]> {
    vi.mocked(readListing).mockImplementation((_coin, exchange) => {
      const state = states[exchange]!;
      return state === 'unknown' ? { state } : { state, readAt: 0 };
    });
    const rows = await fetchTradFiFundingByVenue(coin);
    expect(rows.map((r) => r.venue)).toEqual(asked); // whoever is asked is in the answer
    return asked;
  }
  const all = (state: State): Record<string, State> => Object.fromEntries(FIVE.map((e) => [e, state]));
  const FIVE: ExchangeId[] = ['HL', 'BINANCE', 'BYBIT', 'OKX', 'BITGET'];

  beforeEach(() => {
    asked = [];
    _clearAssetClassCache();
    _clearTradFiFundingCache();
    vi.mocked(getAdapter).mockImplementation((exchange) => ({
      getAssetContext: async () => { asked.push(exchange!); return { funding: 0.0001, markPx: 100, oraclePx: 100 }; },
    }) as unknown as ReturnType<typeof getAdapter>);
  });
  afterEach(() => { _clearAssetClassCache(); _clearTradFiFundingCache(); });

  it('the exchanges that trade the stock now, and those whose list we can\'t rely on; not one that paused or dropped it', async () => {
    _loadVenueRecordsForTest({ BINANCE: [['RIVNUSDT', 'EQUITY']] });
    expect(await askedWhen({ HL: 'trading', BINANCE: 'trading', BYBIT: 'unknown', OKX: 'listed', BITGET: 'absent' }))
      .toEqual(['HL', 'BINANCE', 'BYBIT']);
  });

  it.each(['trading', 'unknown'] as const)('never an exchange where a token has that name (its list says %s)', async (state) => {
    _loadVenueRecordsForTest({ BINANCE: [['RIVNUSDT', 'EQUITY']], OKX: [['RIVN-USDT-SWAP', '1']], BYBIT: [['RIVNUSDT', 'stock']], BITGET: [['RIVNUSDT', 'isRwa']], HL: [['xyz:RIVN', 'xyz']] });
    expect(await askedWhen(all(state))).toEqual(['HL', 'BINANCE', 'BYBIT', 'BITGET']);
  });

  it.each(['trading', 'unknown'] as const)('an exchange where the coin may be either is asked: doubt is no token (its list says %s)', async (state) => {
    _loadVenueRecordsForTest({ OKX: [['AAA-USDT-SWAP', '7']], BINANCE: [['AAAUSDT', 'EQUITY']], BYBIT: [['AAAUSDT', '']] }); // nobody knows what OKX's 7 means
    expect(getAssetClass('AAA', 'OKX')).toBe('UNKNOWN');
    expect(await askedWhen(all(state), 'AAA')).toEqual(['BINANCE', 'OKX']);
  });

  it.each(['trading', 'unknown'] as const)('nothing classes the coin yet, as in a process that has just started: all five (their lists say %s)', async (state) => {
    expect(await askedWhen(all(state))).toEqual(FIVE);
  });
});
