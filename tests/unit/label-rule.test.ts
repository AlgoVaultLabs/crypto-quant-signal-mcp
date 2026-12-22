/**
 * OPS-ASSET-CLASS-TOTALITY-W3 — one rule says what an exchange's label means: its row in `VENUE_TAG_CLASS`,
 * else its word (checked against the other exchanges' lists), else their vote, else nothing is claimed.
 *  1. the rule, step by step, over a few listings written here;
 *  2. a new or renamed label on the live census (`asset-class-census.json`), lists in any order;
 *  3. the census with rows hidden and with lists missing;
 *  4. several labels on one contract, through the real detectors.
 */
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('../../src/lib/adapters/_upstream-fetch.js', () => ({
  VENUE_FETCH_CONFIGS: new Proxy({} as Record<string, unknown>, {
    get: () => ({ venueName: 'test', exchangeId: 'TEST', banStatuses: [], timeoutMs: 1, transientRetries: 0 }),
  }),
  upstreamFetch: vi.fn(),
  safeUpstreamNum: (v: unknown) => (typeof v === 'number' ? v : Number(v)),
}));

import {
  assetClassIn,
  buildAssetClassSnapshot,
  refineForms,
  settleLabels,
  venueRecord,
  _clearAssetClassCache,
  _detectorForTest,
  type AssetClassSnapshot,
  type LabelRows,
  type VenueRecord,
} from '../../src/lib/asset-class-detection.js';
import { VENUE_TAG_CLASS, type FieldVenue } from '../../src/lib/market-sessions-constants.js';
import { upstreamFetch } from '../../src/lib/adapters/_upstream-fetch.js';

type Records = Partial<Record<FieldVenue, VenueRecord[]>>;

const NATIVE: Partial<Record<FieldVenue, (coin: string) => string>> = {
  BINANCE: (c) => `${c}USDT`, GATE: (c) => `${c}_USDT`, MEXC: (c) => `${c}_USDT`, BITGET: (c) => `${c}USDT`,
  BYBIT: (c) => `${c}USDT`, OKX: (c) => `${c}-USDT-SWAP`, KUCOIN: (c) => `${c}USDTM`, WEEX: (c) => `${c}USDT`,
};

/** `{ GATE: { stocks: 'TSLA AAPL' } }` → the records of those listings. */
function listed(lists: Partial<Record<FieldVenue, Record<string, string>>>): Records {
  const out: Records = {};
  for (const [v, labels] of Object.entries(lists) as Array<[FieldVenue, Record<string, string>]>) {
    out[v] = Object.entries(labels).flatMap(([label, coins]) => coins.split(' ').map((c) => venueRecord(v, NATIVE[v]!(c), label)));
  }
  return out;
}

/** `{ 'GATE stocks': 'EQUITY/1 row' }`: every label, its class and level, and what settled it. */
function answers(records: Records, rows?: LabelRows): Record<string, string> {
  return Object.fromEntries(settleLabels(records, rows).labels.map((l) => [`${l.venue} ${l.label}`, l.cls === null ? l.by : `${l.cls}/${l.level} ${l.by}`]));
}
const answer = (lists: Parameters<typeof listed>[0], label: string) => answers(listed(lists))[label];
const reads = (lists: Parameters<typeof listed>[0], coin: string, venue: FieldVenue) => assetClassIn(buildAssetClassSnapshot(listed(lists)), coin, venue);

const TEN = 'AAA BBB CCC DDD EEE FFF GGG HHH III JJJ';

describe('a label’s word', () => {
  // On Bitget, whose table has none of these. Gate lists the coin as some stock, which overrules no word.
  const word = (label: string) => answer({ BITGET: { [label]: 'AAA' }, GATE: { stocks: 'AAA' } }, `BITGET ${label}`);

  it.each([
    // A country in front of equity / equities / stock / stocks: ours, or a market we have no class for.
    ['US.STOCK', 'EQUITY/2'], ['us_equities', 'EQUITY/2'], ['usstocks', 'EQUITY/2'],
    ['KR_EQUITY', 'KR_EQUITY/2'], ['hkstocks', 'HK_EQUITY/2'], ['cn stocks', 'CN_EQUITY/2'],
    ['TW_EQUITY', 'INTL_EQUITY/2'], ['JP.STOCK', 'INTL_EQUITY/2'], ['gb-equities', 'INTL_EQUITY/2'], ['deequity', 'INTL_EQUITY/2'],
    ['Indices', 'INDEX/0'], ['indicators', 'INDEX/0'], ['globalindex', 'INDEX/0'],
    ['preipo', 'PREMARKET/2'], ['pre_market', 'PREMARKET/2'], ['pre-launch', 'PREMARKET/2'], ['Pre-M', 'PREMARKET/2'], ['PREM', 'PREMARKET/2'],
    ['Commodities', 'COMMODITY/2'], ['metalsfutures', 'COMMODITY/2'], ['aipowerenergy', 'COMMODITY/2'],
    ['FOREX', 'FX/2'], ['fx', 'FX/2'],
    ['ETF_ZONE', 'EQUITY/1'],
    ['equities_v2', 'EQUITY/0'], ['Stocks', 'EQUITY/0'], ['xStocks', 'EQUITY/0'],
    // The first pattern that matches is the word.
    ['stockindex', 'INDEX/0'], ['preipostocks', 'PREMARKET/2'], ['metalstocks', 'COMMODITY/2'], ['forexetf', 'FX/2'], ['etfstocks', 'EQUITY/1'],
  ])('%s says %s', (label, says) => expect(word(label)).toBe(`${says} word`));

  it.each(['adventure', '7', 'isRwa2', 'symbolType:2', 'Bonds', 'FXPERP', 'premium', 'constructor'])('%s has none', (label) => {
    expect(word(label)).toBe('none');
  });

  it('stands on coins nobody else lists, and on a tie; more crypto than TradFi elsewhere leaves it undecided', () => {
    expect(answer({ BITGET: { equities: 'AAA BBB' } }, 'BITGET equities')).toBe('EQUITY/0 word');
    expect(answer({ BITGET: { equities: 'AAA BBB' }, OKX: { 1: 'AAA', 3: 'BBB' } }, 'BITGET equities')).toBe('EQUITY/0 word');
    expect(answer({ BITGET: { equities: 'AAA BBB CCC' }, OKX: { 1: 'AAA BBB', 3: 'CCC' } }, 'BITGET equities')).toBe('none');
    expect(answer({ BITGET: { equities: 'AAA' }, OKX: { 1: 'AAA' } }, 'BITGET equities')).toBe('none');
  });

  it('pre-market needs one coin that another exchange lists as TradFi: tokens are called pre-market too', () => {
    expect(answer({ OKX: { pre_launch: 'AAA BBB CCC' } }, 'OKX pre_launch')).toBe('none');
    expect(answer({ OKX: { pre_launch: 'AAA BBB CCC' }, GATE: { stocks: 'CCC' } }, 'OKX pre_launch')).toBe('PREMARKET/2 word');
    expect(answer({ OKX: { pre_launch: 'AAA BBB CCC' }, GATE: { '': 'CCC' } }, 'OKX pre_launch')).toBe('none');
  });

  describe('is overruled by the classes other exchanges name for its coins', () => {
    it('≥ 3 such coins and ≥ 90 % on another class: the commonest of them, at level 0', () => {
      const energy = (binance: Record<string, string>, coins = TEN) => answer({ BITGET: { energy: coins }, BINANCE: binance }, 'BITGET energy');
      expect(energy({ EQUITY: 'AAA BBB' })).toBe('COMMODITY/2 word');
      expect(energy({ EQUITY: 'AAA BBB CCC' })).toBe('EQUITY/0 word');
      expect(energy({ EQUITY: 'AAA BBB CCC DDD EEE FFF GGG HHH III', COMMODITY: 'JJJ' })).toBe('EQUITY/0 word');
      expect(energy({ EQUITY: 'AAA BBB CCC DDD EEE FFF GGG HHH', COMMODITY: 'III JJJ' })).toBe('COMMODITY/2 word');
      expect(energy({ EQUITY: 'AAA BBB CCC', HK_EQUITY: 'DDD EEE', KR_EQUITY: 'FFF' })).toBe('EQUITY/0 word'); // together 6 of 6
      expect(energy({ EQUITY: 'AAA BBB', HK_EQUITY: 'CCC DDD EEE' })).toBe('HK_EQUITY/0 word');
      expect(energy({ KR_EQUITY: 'AAA BBB', HK_EQUITY: 'CCC DDD' })).toBe('HK_EQUITY/0 word'); // a tie: A–Z, not the first listed
    });

    it('a label that names no class and market of its own is no such evidence', () => {
      expect(answer({ BITGET: { energy: 'AAA BBB CCC' }, GATE: { stocks: 'AAA BBB CCC' } }, 'BITGET energy')).toBe('COMMODITY/2 word');
    });

    it('a coin counts once, with the class most exchanges name for it', () => {
      const lists = { BITGET: { energy: 'AAA BBB CCC' }, BINANCE: { EQUITY: 'AAA BBB CCC' }, MEXC: { usstocks: 'AAA BBB CCC' }, OKX: { 4: 'AAA BBB CCC' } };
      expect(answer(lists, 'BITGET energy')).toBe('EQUITY/0 word');
    });

    it('a country we have no class for stays INTL_EQUITY, at level 0: a coin reads its own market where one is named', () => {
      const lists = { WEEX: { AI_STOCK: 'AAA BBB CCC DDD' }, BINANCE: { EQUITY: 'AAA BBB', HK_EQUITY: 'CCC' } };
      expect(answer(lists, 'WEEX AI_STOCK')).toBe('INTL_EQUITY/0 word');
      expect(['AAA', 'BBB', 'CCC', 'DDD'].map((c) => reads(lists, c, 'WEEX'))).toEqual(['EQUITY', 'EQUITY', 'HK_EQUITY', 'INTL_EQUITY']);
    });

    it('never: US and the countries with a class of their own, and words below level 2', () => {
      expect(answer({ WEEX: { US_STOCK: 'AAA BBB CCC' }, BINANCE: { HK_EQUITY: 'AAA BBB CCC' } }, 'WEEX US_STOCK')).toBe('EQUITY/2 word');
      expect(answer({ WEEX: { KR_STOCK: 'AAA BBB CCC' }, BINANCE: { EQUITY: 'AAA BBB CCC' } }, 'WEEX KR_STOCK')).toBe('KR_EQUITY/2 word');
      expect(answer({ BITGET: { Indices: 'AAA BBB CCC' }, BINANCE: { EQUITY: 'AAA BBB CCC' } }, 'BITGET Indices')).toBe('INDEX/0 word');
    });
  });
});

describe('the other exchanges’ vote on a label without a word', () => {
  const zone = (lists: Parameters<typeof listed>[0], coins = TEN) => answer({ BITGET: { zone9: coins }, ...lists }, 'BITGET zone9');

  it('≥ 3 coins seen elsewhere', () => {
    expect(zone({ GATE: { '': 'AAA BBB' } })).toBe('none');
    expect(zone({ GATE: { '': 'AAA BBB CCC' } })).toBe('CRYPTO/2 vote'); // the 7 unseen ones have no say
    expect(zone({ GATE: { stocks: 'AAA BBB' } })).toBe('none');
    expect(zone({ GATE: { stocks: 'AAA BBB CCC' } })).toBe('EQUITY/0 vote');
  });

  it('≥ 90 % of them on one side', () => {
    expect(zone({ GATE: { '': 'AAA BBB CCC DDD EEE FFF GGG HHH III', stocks: 'JJJ' } })).toBe('CRYPTO/2 vote');
    expect(zone({ GATE: { '': 'AAA BBB CCC DDD EEE FFF GGG HHH', stocks: 'III JJJ' } })).toBe('none');
    expect(zone({ GATE: { stocks: 'AAA BBB CCC DDD EEE FFF GGG HHH III', '': 'JJJ' } })).toBe('EQUITY/0 vote');
    expect(zone({ GATE: { stocks: 'AAA BBB CCC DDD EEE FFF GGG HHH', '': 'III JJJ' } })).toBe('none');
  });

  it('a coin is crypto when more exchanges list it as crypto than as TradFi, else TradFi', () => {
    expect(zone({ GATE: { '': 'AAA BBB CCC' }, OKX: { 3: 'AAA BBB CCC' } })).toBe('EQUITY/0 vote');
    expect(zone({ GATE: { '': 'AAA BBB CCC' }, OKX: { 3: 'AAA BBB CCC' }, BYBIT: { '': 'AAA BBB CCC' } })).toBe('CRYPTO/2 vote');
  });

  it('a coin is looked up by its exact name; only one that nobody lists, by its other forms, and against TradFi alone', () => {
    const tokenized = 'AAAAX BBBBX CCCCX';
    expect(zone({ GATE: { stocks: 'AAAA BBBB CCCC' } }, tokenized)).toBe('EQUITY/0 vote');
    expect(zone({ GATE: { stocks: 'AAAA BBBB CCCC' }, OKX: { 1: tokenized } }, tokenized)).toBe('CRYPTO/2 vote');
    expect(zone({ GATE: { '': 'AAAA BBBB CCCC' } }, tokenized)).toBe('none');
    expect(zone({ GATE: { '': 'AAAA BBBB CCCC' }, OKX: { 1: 'AAAA BBBB CCCC' }, BYBIT: { stock: 'AAAA BBBB CCCC' } }, tokenized)).toBe('EQUITY/0 vote');
  });

  it('two contracts of one exchange under one name are one listing, the same one in any order', () => {
    const two = [venueRecord('GATE', 'AAA_USDT', 'stocks'), venueRecord('GATE', 'aaa_USDT', '')];
    for (const GATE of [two, [...two].reverse()]) {
      const snap = buildAssetClassSnapshot({ GATE, OKX: [venueRecord('OKX', 'AAA-USDT-SWAP', '7')] });
      expect(assetClassIn(snap, 'AAA', 'OKX')).toBe('EQUITY');
    }
  });

  it('the class is the commonest one its TradFi coins have; each coin still reads its own', () => {
    const lists = { BITGET: { zone9: 'AAA BBB CCC DDD' }, GATE: { stocks: 'AAA BBB CCC' }, OKX: { 3: 'AAA BBB CCC' }, BINANCE: { KR_EQUITY: 'AAA BBB', HK_EQUITY: 'CCC' } };
    expect(answer(lists, 'BITGET zone9')).toBe('KR_EQUITY/0 vote'); // a named market speaks before two that only say `stocks`
    expect(['AAA', 'BBB', 'CCC', 'DDD'].map((c) => reads(lists, c, 'BITGET'))).toEqual(['KR_EQUITY', 'KR_EQUITY', 'HK_EQUITY', 'KR_EQUITY']);
  });
});

describe('what is heard, and when', () => {
  it('a row beats every word and vote', () => {
    const lists = { BITGET: { isRwa: TEN }, WEEX: { Stocks: TEN }, GATE: { '': TEN }, OKX: { 1: TEN } };
    expect(answer(lists, 'BITGET isRwa')).toBe('EQUITY/0 row');
    expect(answer(lists, 'WEEX Stocks')).toBe('EQUITY/0 row');
    expect(answers(listed(lists), { ...VENUE_TAG_CLASS, WEEX: {}, BITGET: {} })).toMatchObject({ 'BITGET isRwa': 'CRYPTO/2 vote', 'WEEX Stocks': 'none' });
  });

  it('words are judged all at once, against the rows and against each other', () => {
    const a = answers(listed({ GATE: { metalzone: 'AAA BBB CCC' }, OKX: { forex2: 'AAA BBB CCC' } }));
    expect(a).toEqual({ 'GATE metalzone': 'FX/0 word', 'OKX forex2': 'COMMODITY/0 word' });
  });

  it('then the labels without one, by the rows and the words that stood', () => {
    expect(answers(listed({ BINANCE: { zone9: 'AAA BBB CCC' }, GATE: { equities_v2: 'AAA BBB CCC' } }))).toEqual({ 'BINANCE zone9': 'EQUITY/0 vote', 'GATE equities_v2': 'EQUITY/0 word' });
    // Gate's word is undecided (Bybit and OKX list its coins as crypto): it has no say.
    const lists = { BINANCE: { zone9: 'AAA BBB CCC DDD EEE FFF' }, GATE: { equities_v2: 'AAA BBB CCC DDD EEE FFF' }, BYBIT: { '': 'AAA BBB CCC DDD' }, OKX: { 1: 'AAA BBB CCC DDD' } };
    expect(answers(listed(lists))).toMatchObject({ 'GATE equities_v2': 'none', 'BINANCE zone9': 'CRYPTO/2 vote' });
  });

  it('a label settled by a vote never votes', () => {
    const a = answers(listed({ GATE: { stocks: 'AAA BBB CCC' }, BITGET: { zone9: 'AAA BBB CCC DDD EEE FFF' }, OKX: { 7: 'DDD EEE FFF' } }));
    expect(a).toEqual({ 'GATE stocks': 'EQUITY/1 row', 'BITGET zone9': 'EQUITY/0 vote', 'OKX 7': 'none' });
  });

  it('two unknown labels over the same unseen coins settle nothing', () => {
    expect(answers(listed({ BITGET: { zone9: 'AAA BBB CCC' }, OKX: { 7: 'AAA BBB CCC' } }))).toEqual({ 'BITGET zone9': 'none', 'OKX 7': 'none' });
  });
});

describe('a coin under an undecided label', () => {
  // OKX `7` is undecided here: half its coins are crypto elsewhere, half are stocks.
  const lists = {
    OKX: { 7: 'AAA BBB CCC DDD EEE FFF TSLA' },
    GATE: { '': 'AAA BBB CCC EEE', stocks: 'DDD' },
    BYBIT: { '': 'AAA', stock: 'BBB DDD' },
    BINANCE: { PERPETUAL: 'BBB', HK_EQUITY: 'DDD CCC' },
  };

  it('is what most other exchanges say it is', () => {
    expect(answer(lists, 'OKX 7')).toBe('none');
    expect(['AAA', 'BBB', 'DDD', 'EEE'].map((c) => reads(lists, c, 'OKX'))).toEqual(['CRYPTO', 'CRYPTO', 'HK_EQUITY', 'CRYPTO']);
  });

  it('on a tie, or unseen: its static name, else no class', () => {
    expect(['CCC', 'FFF', 'TSLA'].map((c) => reads(lists, c, 'OKX'))).toEqual([null, null, 'EQUITY']);
  });

  it('takes the refined class: Gate only says SAMSUNG is a stock', () => {
    const l = { OKX: { 7: 'SAMSUNG AAA' }, GATE: { stocks: 'SAMSUNG' } };
    expect(answer(l, 'OKX 7')).toBe('none');
    expect(reads(l, 'SAMSUNG', 'OKX')).toBe('KR_EQUITY');
  });

  it('is counted as in the vote: a label that a vote settled has no say, a form of the name has', () => {
    const l = { GATE: { stocks: 'AAA BBB CCC EEEE' }, BITGET: { zone9: 'AAA BBB CCC DDD' }, OKX: { 7: 'DDD EEEEX' } };
    expect(answers(listed(l))).toMatchObject({ 'BITGET zone9': 'EQUITY/0 vote', 'OKX 7': 'none' });
    expect(['DDD', 'EEEEX'].map((c) => reads(l, c, 'OKX'))).toEqual([null, 'EQUITY']);
  });

  it('says nothing for other exchanges', () => {
    const l = { OKX: { 7: 'AAA' }, GATE: { stocks: 'BBB' } };
    const snap = buildAssetClassSnapshot(listed(l));
    expect(snap.exactCrypto.has('AAA') || snap.exactTradFi.has('AAA')).toBe(false);
  });
});

// ── The live census ──

const HERE = dirname(fileURLToPath(import.meta.url));
const CENSUS = (JSON.parse(readFileSync(join(HERE, '..', 'fixtures', 'asset-class-census.json'), 'utf8')) as {
  venues: Partial<Record<FieldVenue, Array<[string, string]>>>;
}).venues;
const VENUES = Object.keys(CENSUS) as FieldVenue[];

/** The census's records; `label` rewrites a contract's label. */
function census(label: (venue: FieldVenue, tag: string, i: number) => string = (_v, t) => t, extra: Partial<Record<FieldVenue, Array<[string, string]>>> = {}): Records {
  const out: Records = {};
  for (const v of VENUES) {
    const n = new Map<string, number>(); // the i-th contract under its label
    out[v] = [...CENSUS[v]!, ...(extra[v] ?? [])].map(([native, tag]) => {
      const i = n.get(tag) ?? 0;
      n.set(tag, i + 1);
      return venueRecord(v, native, label(v, tag, i));
    });
  }
  return out;
}
const renamed = (venue: FieldVenue, from: string, to: string) => census((v, t) => (v === venue && t === from ? to : t));

/** A seeded generator (mulberry32): a failing order can be run again. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffled<T>(xs: readonly T[], random: () => number): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
const inAnyOrder = (r: Records, random: () => number): Records =>
  Object.fromEntries(shuffled(Object.keys(r) as FieldVenue[], random).map((v) => [v, shuffled(r[v]!, random)]));

/** `EXCHANGE native` → the class its record reads. */
function classes(snap: AssetClassSnapshot): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const [v, m] of snap.byNative) for (const [native, r] of m) out.set(`${v} ${native}`, r.cls);
  return out;
}
const BASE = classes(buildAssetClassSnapshot(census()));

describe('a new or renamed label on the live census', () => {
  /** The label's answer and its coins' classes, asserted equal for three shuffles of exchanges and contracts. */
  function settle(records: Records, venue: FieldVenue, label: string): { says: string; found: number; read: Record<string, number> } {
    const once = (r: Records) => {
      const l = settleLabels(r).labels.find((x) => x.venue === venue && x.label === label)!;
      const snap = buildAssetClassSnapshot(r);
      const read: Record<string, number> = {};
      for (const native of l.natives) {
        const c = String(snap.byNative.get(venue)!.get(native)!.cls);
        read[c] = (read[c] ?? 0) + 1;
      }
      return { out: { says: l.cls === null ? l.by : `${l.cls}/${l.level} ${l.by}`, found: l.found, read }, all: classes(snap) };
    };
    const first = once(records);
    for (const seed of [1, 2, 3]) {
      const again = once(inAnyOrder(records, seeded(seed)));
      expect(again.out, `order ${seed}`).toEqual(first.out);
      expect([...first.all].filter(([k, c]) => again.all.get(k) !== c), `order ${seed}`).toEqual([]);
    }
    return first.out;
  }
  const row = (venue: FieldVenue, tag: string) => CENSUS[venue]!.filter(([, t]) => t === tag);

  it('Bybit renames `innovation`: crypto, by the vote', () => {
    const r = settle(renamed('BYBIT', 'innovation', 'adventure'), 'BYBIT', 'adventure');
    expect(r.says).toBe('CRYPTO/2 vote');
    expect(r.read).toEqual({ CRYPTO: row('BYBIT', 'innovation').length });
  });

  it('Bybit calls it `ETF_ZONE`: undecided, and each coin is what the others list it as', () => {
    const r = settle(renamed('BYBIT', 'innovation', 'ETF_ZONE'), 'BYBIT', 'ETF_ZONE');
    expect(r.says).toBe('none');
    expect(r.read).toEqual({ CRYPTO: r.found, null: row('BYBIT', 'innovation').length - r.found });
    expect(r.found).toBeGreaterThan(100);
  });

  it('a Bybit label that is half crypto, half stocks: undecided, and each coin is what the others list it as', () => {
    const r = settle(census((v, t, i) => (v === 'BYBIT' && (t === 'innovation' || t === 'stock') && i < 30 ? 'mixed_zone' : t)), 'BYBIT', 'mixed_zone');
    expect(r.says).toBe('none');
    const snap = buildAssetClassSnapshot(census((v, t, i) => (v === 'BYBIT' && (t === 'innovation' || t === 'stock') && i < 30 ? 'mixed_zone' : t)));
    for (const [tag, crypto] of [['innovation', true], ['stock', false]] as const) {
      for (const [native] of row('BYBIT', tag).slice(0, 30)) {
        const c = snap.byNative.get('BYBIT')!.get(native)!.cls;
        expect(c === null || (c === 'CRYPTO') === crypto, `${native} ${c}`).toBe(true);
      }
    }
  });

  it('OKX renumbers its stocks: EQUITY by the vote, each coin with the class it had', () => {
    const records = renamed('OKX', '3', '7');
    expect(settle(records, 'OKX', '7').says).toBe('EQUITY/0 vote');
    const now = classes(buildAssetClassSnapshot(records));
    expect(row('OKX', '3').filter(([n]) => (now.get(`OKX ${n}`) === 'CRYPTO') !== (BASE.get(`OKX ${n}`) === 'CRYPTO'))).toEqual([]);
  });

  it('Gate renames `stocks` to `equities_v2`: EQUITY by its word', () => {
    expect(settle(renamed('GATE', 'stocks', 'equities_v2'), 'GATE', 'equities_v2').says).toBe('EQUITY/0 word');
  });

  it('OKX opens `pre_launch` with three coins nobody else lists: undecided, no class', () => {
    const extra: Array<[string, string]> = ['ZZQA', 'ZZQB', 'ZZQC'].map((c) => [`${c}-USDT-SWAP`, 'pre_launch']);
    expect(settle(census(undefined, { OKX: extra }), 'OKX', 'pre_launch')).toEqual({ says: 'none', found: 0, read: { null: 3 } });
  });

  it.each([
    ['KUCOIN', 'US.STOCK', 'AI_STOCK'],
    ['GATE', 'stocks', 'isStock'],
  ] as const)('%s renames %s to %s, which looks like a country: no US hours for a coin that nobody labels US', (venue, from, to) => {
    const records = renamed(venue, from, to);
    expect(settle(records, venue, to).says).toBe('INTL_EQUITY/0 word');
    const snap = buildAssetClassSnapshot(records);
    const names = (bare: string) => [bare, ...refineForms(bare)];
    const us = new Set<string>(); // the coins some other exchange labels a US stock
    for (const [v, tag] of [['BINANCE', 'EQUITY'], ['MEXC', 'usstocks'], ['KUCOIN', 'US.STOCK']] as const) {
      if (v !== venue) for (const [n] of row(v, tag)) for (const name of names(venueRecord(v, n, tag).bare)) us.add(name);
    }
    const read = row(venue, from).map(([n]) => snap.byNative.get(venue)!.get(n)!);
    expect(read.filter((r) => r.cls === 'EQUITY').length).toBeGreaterThan(100);
    expect(read.filter((r) => r.cls === 'EQUITY' && !names(r.bare).some((n) => us.has(n))).map((r) => r.bare)).toEqual([]);
    expect(read.some((r) => r.cls === 'INTL_EQUITY')).toBe(true);
  });

  it('KuCoin lists a London stock nobody else has: INTL_EQUITY', () => {
    const r = settle(census(undefined, { KUCOIN: [['ZZQAUSDTM', 'GB.STOCK']] }), 'KUCOIN', 'GB.STOCK');
    expect(r).toEqual({ says: 'INTL_EQUITY/2 word', found: 0, read: { INTL_EQUITY: 1 } });
  });

  it('two exchanges open unknown labels over the same three unseen coins: both undecided', () => {
    const extra = { OKX: ['ZZQA', 'ZZQB', 'ZZQC'].map((c): [string, string] => [`${c}-USDT-SWAP`, '9']), WEEX: ['ZZQA', 'ZZQB', 'ZZQC'].map((c): [string, string] => [`${c}USDT`, 'Novel']) };
    expect(settle(census(undefined, extra), 'OKX', '9')).toEqual({ says: 'none', found: 0, read: { null: 3 } });
    expect(settle(census(undefined, extra), 'WEEX', 'Novel')).toEqual({ says: 'none', found: 0, read: { null: 3 } });
  });
});

describe('the live census with rows hidden and lists missing', () => {
  const records = census();
  const LABELS = VENUES.flatMap((v) => [...new Set(CENSUS[v]!.map(([, t]) => t))].map((label) => ({ venue: v, label })));
  const without = (venue: FieldVenue, label?: string): LabelRows => {
    const rest: Record<string, LabelRows[FieldVenue][string]> = { ...VENUE_TAG_CLASS[venue] };
    if (label === undefined) return { ...VENUE_TAG_CLASS, [venue]: {} };
    delete rest[label];
    return { ...VENUE_TAG_CLASS, [venue]: rest };
  };
  /** Contracts that read crypto one way and TradFi the other. */
  const crossed = (snap: AssetClassSnapshot) =>
    [...classes(snap)].filter(([k, c]) => c !== null && (c === 'CRYPTO') !== (BASE.get(k) === 'CRYPTO')).map(([k, c]) => `${k} ${BASE.get(k)} -> ${c}`);

  it('every label of the census has a row, so the rule alone moves nothing', () => {
    expect(settleLabels(records).labels.filter((l) => l.by !== 'row')).toEqual([]);
    expect(LABELS.length).toBeGreaterThan(70);
  });

  it('any one row hidden: no contract crosses between crypto and TradFi, at most 2 labels stay undecided', { timeout: 60_000 }, () => {
    const undecided: string[] = [];
    for (const { venue, label } of LABELS) {
      const snap = buildAssetClassSnapshot(records, [], 0, without(venue, label));
      expect(crossed(snap), `${venue} "${label}"`).toEqual([]);
      const l = settleLabels(records, without(venue, label)).labels.find((x) => x.venue === venue && x.label === label)!;
      expect(l.by, `${venue} "${label}"`).not.toBe('row');
      if (l.cls === null) undecided.push(`${venue} "${label}"`);
    }
    expect(undecided.length, undecided.join(', ')).toBeLessThanOrEqual(2);
  });

  it('any one exchange’s whole table hidden: the same', { timeout: 60_000 }, () => {
    for (const venue of VENUES) {
      const snap = buildAssetClassSnapshot(records, [], 0, without(venue));
      expect(crossed(snap), venue).toEqual([]);
      expect(settleLabels(records, without(venue)).labels.filter((l) => l.cls === null).length, venue).toBeLessThanOrEqual(2);
    }
  });

  it.each([3, 6, 9])('a row hidden with %i other lists missing: none of its contracts lands on the wrong side', { timeout: 60_000 }, (n) => {
    const random = seeded(n);
    for (const { venue, label } of LABELS) {
      const missing = new Set(shuffled(VENUES.filter((v) => v !== venue), random).slice(0, n));
      const some = Object.fromEntries(VENUES.filter((v) => !missing.has(v)).map((v) => [v, records[v]!])) as Records;
      const snap = buildAssetClassSnapshot(some, [...missing], 0, without(venue, label));
      const own = new Set(CENSUS[venue]!.filter(([, t]) => t === label).map(([native]) => `${venue} ${native}`));
      expect(crossed(snap).filter((x) => own.has(x.split(' ').slice(0, 2).join(' '))), `${venue} "${label}" without ${[...missing].join(' ')}`).toEqual([]);
    }
  });
});

describe('several labels on one contract: which one counts', () => {
  beforeEach(() => {
    _clearAssetClassCache();
    (upstreamFetch as unknown as Mock).mockReset();
  });

  /** One contract through the exchange's real detector → its label, and the class it reads beside `others`. */
  async function one(venue: 'MEXC' | 'XT' | 'HTX' | 'ASTER', payload: unknown, others: Parameters<typeof listed>[0] = {}): Promise<string> {
    (upstreamFetch as unknown as Mock).mockResolvedValue(payload);
    const recs = await _detectorForTest(venue)();
    if (recs.length === 0) return 'no record';
    const all = { ...listed(others), [venue]: recs };
    const r = buildAssetClassSnapshot(all).byNative.get(venue)!.get(recs[0].native)!;
    return `${r.tag}: ${r.cls}`;
  }

  describe('MEXC zones', () => {
    const mexc = (zones: string[], others?: Parameters<typeof listed>[0], typeLabel = 2) =>
      one('MEXC', { data: [{ symbol: 'VOD_USDT', typeLabel, conceptPlate: zones.map((z) => `mc-trade-zone-${z}`) }] }, others);

    it('a country word beats a stock row that names no market, not one that does', async () => {
      expect(await mexc(['tradfi', 'gbstocks'])).toBe('gbstocks: INTL_EQUITY');
      expect(await mexc(['stock', 'tradfi', 'gbstocks'])).toBe('gbstocks: INTL_EQUITY');
      expect(await mexc(['etf', 'tradfi', 'gbstocks'])).toBe('gbstocks: INTL_EQUITY');
      expect(await mexc(['gbstocks', 'usstocks', 'stock', 'tradfi'])).toBe('usstocks: EQUITY');
      expect(await mexc(['gbstocks', 'metals', 'tradfi'])).toBe('metals: COMMODITY');
      expect(await mexc(['stock', 'tradfi', 'gbstocks'], { BINANCE: { EQUITY: 'VOD' } })).toBe('gbstocks: INTL_EQUITY'); // its own word, at level 2
    });

    it('other words beside a row are ignored', async () => {
      expect(await mexc(['aipowerenergy', 'stock', 'tradfi'])).toBe('stock: EQUITY');
      expect(await mexc(['preipo', 'usstocks', 'stock', 'tradfi'])).toBe('usstocks: EQUITY');
    });

    it('any word beats the generic `tradfi`, but leaves the class open', async () => {
      expect(await mexc(['aipowerenergy', 'tradfi'])).toBe('aipowerenergy: COMMODITY');
      expect(await mexc(['aipowerenergy', 'tradfi'], { BINANCE: { EQUITY: 'VOD' } })).toBe('aipowerenergy: EQUITY');
      expect(await mexc(['aipowerenergy'], { BINANCE: { EQUITY: 'VOD' } })).toBe('aipowerenergy: COMMODITY'); // alone it is the label
      expect(await mexc(['tradfi'])).toBe('tradfi: EQUITY');
      // MEXC's `preipo` stays behind it (DEEPSEEKSTOCK): the funding there moves, and our pre-IPO note calls it fixed.
      expect(await mexc(['0fees', 'preipo', 'tradfi'], { WEEX: { 'Pre-IPO': 'VOD' } })).toBe('tradfi: PREMARKET'); // refined, as any `tradfi`
      expect(await mexc(['0fees', 'preipo', 'tradfi'])).toBe('tradfi: EQUITY');
      expect(await mexc(['preipo', 'metalzone', 'tradfi'])).toBe('metalzone: COMMODITY');
    });

    it('without a row the word that says most; without a word all of them together', async () => {
      expect(await mexc(['allstocks', 'metalzone', 'etfzone'])).toBe('metalzone: COMMODITY');
      expect(await mexc(['allstocks', 'etfzone'])).toBe('etfzone: EQUITY');
      expect(await mexc(['metalzone', 'gbstocks'])).toBe('gbstocks: INTL_EQUITY'); // of two that say as much, A–Z
      expect(await mexc(['gbstocks', 'metalzone'])).toBe('gbstocks: INTL_EQUITY');
      expect(await mexc(['hot', 'new'])).toBe('zones:hot,new: null');
      expect(await mexc([])).toBe('zones:: null');
      expect(await mexc(['hot', 'new'], undefined, 1)).toBe(': CRYPTO');
    });
  });

  it('XT tags', async () => {
    const xt = (tags: string[] | null, others?: Parameters<typeof listed>[0]) =>
      one('XT', { result: [{ symbol: 'vod_usdt', contractType: 'PERPETUAL', quoteCoin: 'usdt', tags }] }, others);
    expect(await xt(['STOCK', 'Pre-M'])).toBe('Pre-M: PREMARKET');
    expect(await xt(['STOCK', 'NEW'])).toBe('STOCK: EQUITY');
    expect(await xt(['STOCK', 'JP_STOCK'])).toBe('JP_STOCK: INTL_EQUITY');
    expect(await xt(['INDEX', 'JP_STOCK'])).toBe('INDEX: INDEX'); // a country beats a stock row, not an index row
    expect(await xt(['ETF'])).toBe('ETF: EQUITY');
    expect(await xt(['NEWWORD'])).toBe('NEWWORD: null');
    expect(await xt(['NEWWORD', 'HOT'])).toBe('NEWWORD+HOT: null');
    expect(await xt([])).toBe('no record');
    expect(await xt(null)).toBe('no record');
  });

  it('HTX labels: a contract needs `tradfi` or a row, since its other words sit on coins too', async () => {
    const htx = (labels: string[], tradfi: string[] = [], others?: Parameters<typeof listed>[0]) =>
      one('HTX', { data: [{ contract_code: 'VOD-USDT', business_type: 'swap', labels, tradfi_labels: tradfi }] }, others);
    expect(await htx(['common', 'globalindex'])).toBe('no record');
    expect(await htx(['common', 'tradfi', 'globalindex'])).toBe('globalindex: INDEX');
    expect(await htx(['common', 'stock', 'tradfi'])).toBe('stock: EQUITY');
    expect(await htx(['stock'])).toBe('stock: EQUITY');
    expect(await htx(['tradfi', 'gbstocks', 'stock'])).toBe('gbstocks: INTL_EQUITY');
    expect(await htx(['tradfi'])).toBe('tradfi: null');
    expect(await htx(['hot', 'tradfi', 'new'], [], { GATE: { stocks: 'VOD' } })).toBe('tradfi: EQUITY');
    expect(await htx([], ['Bonds'])).toBe('bonds: null');
    expect(await htx(['common'])).toBe('no record');
  });

  it('Aster sub-types', async () => {
    const aster = (symbolType: number, words: string[]) =>
      one('ASTER', { symbols: [{ symbol: 'VODUSDT', contractType: 'PERPETUAL', quoteAsset: 'USDT', symbolType, underlyingSubType: words }] });
    expect(await aster(1, ['STOCK', 'Semiconductor'])).toBe('STOCK: EQUITY');
    expect(await aster(1, ['STOCK', 'pre-launch'])).toBe('pre-launch: PREMARKET');
    expect(await aster(1, ['STOCK', 'JP_STOCK'])).toBe('JP_STOCK: INTL_EQUITY');
    expect(await aster(1, ['Semiconductor'])).toBe('Semiconductor: null');
    expect(await aster(1, [])).toBe('symbolType:1: null');
    expect(await aster(2, ['STOCK'])).toBe('symbolType:2: null');
    expect(await aster(0, ['pre-launch'])).toBe(': CRYPTO');
  });
});
