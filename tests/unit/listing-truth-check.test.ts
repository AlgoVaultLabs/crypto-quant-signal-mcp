/**
 * OPS-ASSET-CLASS-TOTALITY-W4 — what the daily listing check says about one day's lists.
 *  1. every finding: when it is one, its key, what a customer sees and what there is to decide;
 *  2. a list that isn't there: which findings stay, and what is left open;
 *  3. a whole run over recorded lists (`scan-name-lists.json` of 2026-12-22, `asset-class-census.json` for the classes).
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const { transport } = vi.hoisted(() => ({
  transport: { answer: (url: string, _body?: string): unknown => { throw new Error(`no answer set for ${url}`); } },
}));

vi.mock('../../src/lib/adapters/_upstream-fetch.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/adapters/_upstream-fetch.js')>()),
  upstreamFetch: vi.fn(async (_cfg: unknown, req: { url: string; body?: string }) => transport.answer(req.url, req.body)),
}));
vi.mock('../../src/lib/venue-store.js', async () => ({
  getActivePromotedVenueIds: vi.fn(async () => (await import('../../src/lib/capabilities.js')).PROMOTED_VENUE_IDS),
}));
vi.mock('../../src/lib/venue-listing.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/venue-listing.js')>();
  return { ...real, listingCensus: vi.fn(real.listingCensus) };
});

import {
  buildAssetClassSnapshot, collectVenueRecords, venueRecord, _clearAssetClassCache, _detectorForTest, _setDetectorsForTest,
  type VenueDetector, type VenueRecord,
} from '../../src/lib/asset-class-detection.js';
import { _resetHyperliquidMetaCache, type HlMarketListing, type HlUnnamedMarket } from '../../src/lib/adapters/hyperliquid.js';
import { PROMOTED_VENUE_IDS } from '../../src/lib/capabilities.js';
import { _resetAdmissionStatusCacheForTest } from '../../src/lib/exchange-universe.js';
import type { FieldVenue } from '../../src/lib/market-sessions-constants.js';
import { findingKey } from '../../src/lib/finding-key.js';
import { listingCensus } from '../../src/lib/venue-listing.js';
import { getActivePromotedVenueIds } from '../../src/lib/venue-store.js';
import {
  evaluateTotality, runTotality,
  type ListingRead, type PerformancePublicTiers, type TotalityResult,
} from '../../src/scripts/asset-class-totality.js';

const fixture = (name: string) => JSON.parse(fs.readFileSync(path.resolve(__dirname, '../fixtures', name), 'utf8'));

type Pairs = Array<[string, string]>;
type Census = Partial<Record<FieldVenue, Pairs>>;
const CENSUS = fixture('asset-class-census.json').venues as Census;

/** The census with contracts added (or relabelled, where it has them) or a label renamed, less the exchanges whose list is missing. */
function census({ plus = {}, rename, gone = [] }: { plus?: Census; rename?: [FieldVenue, string, string]; gone?: FieldVenue[] } = {}): Partial<Record<FieldVenue, VenueRecord[]>> {
  return Object.fromEntries((Object.keys(CENSUS) as FieldVenue[]).filter((v) => !gone.includes(v)).map((v) => [v,
    [...new Map([...CENSUS[v]!, ...(plus[v] ?? [])])].map(([native, tag]) => venueRecord(v, native, rename?.[0] === v && rename[1] === tag ? rename[2] : tag))]));
}
const snapOf = (over: Parameters<typeof census>[0] = {}) => buildAssetClassSnapshot(census(over), over.gone);

/** What a run reads besides the class lists: nothing wrong, unless said otherwise. */
const listing = (over: Partial<ListingRead> = {}): ListingRead => ({ unread: [], refused: [], unreached: [], hl: null, ...over });
const judge = (over: Parameters<typeof census>[0] = {}, read: Partial<ListingRead> = {}, tiers: PerformancePublicTiers | null | 'skip' = 'skip') =>
  evaluateTotality(snapOf(over), tiers, listing(read));

const starting = (r: TotalityResult, start: string) => r.lines.filter((l) => l.startsWith(start));
const findings = (r: TotalityResult) => starting(r, 'FAIL ');
const keys = (r: TotalityResult) => findings(r).map((l) => l.match(/ key=(\S+)/)![1]);
/** The pager's own pattern (`send_telegram.sh`), less the canary's `@7d`. */
const KEY = /^[A-Za-z0-9][A-Za-z0-9._:|/@+-]{0,124}$/;
/** A finding a person can act on: a key the pager takes, what a customer sees, what to decide, and no row to add. */
function expectFinding(line: string, parts: { key: string; sees: RegExp; decide: RegExp }) {
  const m = line.match(/^FAIL (\S+) key=(\S+) .*?sees="([^"]+)" decide="([^"]+)"$/);
  expect(m, line).not.toBeNull();
  expect(m![2]).toBe(parts.key);
  expect(m![2]).toMatch(KEY);
  expect(m![1]).toBe(m![2].split(':')[0]);
  expect(m![3]).toMatch(parts.sees);
  expect(m![4]).toMatch(parts.decide);
  expect(`${m![3]} ${m![4]}`).not.toMatch(/VENUE_TAG_CLASS|\badd\b|\brow\b/i);
}
function only(r: TotalityResult, parts: Parameters<typeof expectFinding>[1]) {
  expect(r.verdict).toBe('FAIL');
  expect(findings(r)).toHaveLength(1);
  expectFinding(findings(r)[0], parts);
}

const tiers = (byExchange: Record<string, Record<string, number>>): PerformancePublicTiers => ({
  byAsset: Object.fromEntries(Object.values(byExchange).flatMap((e) => Object.entries(e).map(([c, tier]) => [c, { tier, count: 5 }]))),
  byExchange: Object.fromEntries(Object.entries(byExchange).map(([ex, e]) => [ex, { byAsset: Object.fromEntries(Object.entries(e).map(([c, tier]) => [c, { tier, count: 5 }])) }])),
});

const okx = (label: string, coins: string): Census => ({ OKX: coins.split(' ').map((c) => [`${c}-USDT-SWAP`, label]) });

describe('a finding, one planted case per kind', () => {
  it('nothing planted: PASS, no finding', () => {
    const r = judge();
    expect(r.verdict).toBe('PASS');
    expect(findings(r)).toEqual([]);
    expect(starting(r, 'UNREAD ')).toEqual([]);
    expect(r.lines.at(-1)).toBe('ASSET_CLASS_TOTALITY_VERDICT=PASS');
  });

  it('refused: the gate turns away contracts the exchange trades, one finding per exchange', () => {
    const r = judge({}, { refused: [
      { exchange: 'MEXC', coin: 'AAPL', contract: 'AAPL_USDT' }, { exchange: 'MEXC', coin: 'TSLA', contract: 'TSLA_USDT' },
      { exchange: 'XT', coin: 'TSLA', contract: 'tsla_usdt' },
    ] });
    expect(keys(r)).toEqual(['refused:MEXC', 'refused:XT']);
    expectFinding(findings(r)[0], { key: 'refused:MEXC', sees: /AAPL, TSLA on MEXC .* refused/, decide: /gate/ });
    expect(findings(r)[0]).toContain(' n=2 ');
    expect(r.lines).toContain('listing refused=3 unreached=0 excused=0 unnamed=0');
  });

  it('unreached: the name leads to another contract, or to none', () => {
    const r = judge({}, { unreached: [
      { exchange: 'BINANCE', contract: 'CVXUSDT', name: 'CVX', answers: '1000CVXUSDT' },
      { exchange: 'ASTER', contract: '1000PEPEUSDT', name: 'PEPE', answers: null },
    ] });
    expect(keys(r)).toEqual(['unreached:BINANCE:CVXUSDT', 'unreached:ASTER:1000PEPEUSDT']);
    expectFinding(findings(r)[0], { key: 'unreached:BINANCE:CVXUSDT', sees: /CVX on BINANCE is answered from 1000CVXUSDT, not from CVXUSDT/, decide: /name/ });
    expectFinding(findings(r)[1], { key: 'unreached:ASTER:1000PEPEUSDT', sees: /PEPE on ASTER finds no market, though 1000PEPEUSDT trades/, decide: /name/ });
  });

  it('unreached: more than 20 on one exchange are one finding, 20 are not', () => {
    const many = (n: number) => judge({}, { unreached: Array.from({ length: n }, (_, i) => ({ exchange: 'XT' as const, contract: `c${i}_usdt`, name: `C${i}`, answers: null })) });
    expect(keys(many(20))).toHaveLength(20);
    only(many(21), { key: 'unreached:XT', sees: /^21 like this one: C0 on XT/, decide: /name/ });
  });

  it('unreached: an entry of NOT_YET is no finding through its last day, and one after it', () => {
    const cat = { unreached: [{ exchange: 'BINANCE' as const, contract: 'CATUSDT', name: 'CAT', answers: '1000CATUSDT' }] };
    const on = (day: string) => evaluateTotality(buildAssetClassSnapshot(census(), [], Date.parse(day)), 'skip', listing(cat));
    expect(on('2027-02-01T12:00:00Z').verdict).toBe('PASS');
    expect(on('2027-02-01T12:00:00Z').lines).toContain('listing refused=0 unreached=0 excused=1 unnamed=0');
    expect(keys(on('2027-02-02T00:00:00Z'))).toEqual(['unreached:BINANCE:CATUSDT']);
  });

  /** HL's `STX` answers for `xyz:STX`, and `market` has no name for `reason`. */
  const hl = (market: string, reason: HlUnnamedMarket['reason'], delisted = false): ListingRead['hl'] => ({
    unnamed: [{ market, dex: market.includes(':') ? 'xyz' : 'standard', delisted, name: 'STX', reason }],
    markets: new Map([['STX', { market: 'xyz:STX', dex: 'xyz', delisted: false }]]),
  }) as unknown as HlMarketListing;

  it('stock-name: a new coin claims the name a stock answers to; the stock keeps it', () => {
    only(judge({}, { hl: hl('STX', 'younger_standard') }), {
      key: 'stock-name:HL:STX', sees: /STX on HL answers for xyz:STX.*the newer coin STX can't be asked for/, decide: /name .*coin/,
    });
  });

  it.each(['same_age', 'stock_name_taken'] as const)('no-name: another HL market without a name (%s)', (reason) => {
    only(judge({}, { hl: hl('xyz:STX', reason) }), { key: 'no-name:HL:xyz:STX', sees: /xyz:STX trades on HL, but no name leads to it/, decide: /name/ });
  });

  it('an HL market that no longer trades is no finding, whatever its name', () => {
    for (const reason of ['younger_standard', 'same_age', 'stock_name_taken', 'age_unread'] as const) {
      expect(judge({}, { hl: hl('STX', reason, true) }).verdict).toBe('PASS');
    }
  });

  it('label, undecided: the finding names the coins without a type and asks what the label means', () => {
    only(judge({ plus: okx('7', 'FOO BAR') }), { key: 'label:OKX:7', sees: /FOO, BAR on OKX .*no known type/, decide: /OKX's label 7 .*crypto/ });
  });

  it('label, undecided: the onboarding runbook names the line as it is printed', () => {
    const [line] = findings(judge({ plus: okx('7', 'FOO') }));
    const [printed, by] = [line.match(/^FAIL label key=\S+/)![0], line.match(/ (by=\w+)/)![1]];
    const runbook = fs.readFileSync(path.resolve(__dirname, '../../docs/RUNBOOK-VENUE-SHADOW-ONBOARDING.md'), 'utf8');
    expect(runbook).toContain(`\`${printed.replace(':OKX:7', ':<EXCHANGE>:<label>')}\``);
    expect(runbook).toContain(`\`${by}\``);
    expect(runbook).not.toContain('label-undecided');
  });

  it('label, undecided: its coins read what the other exchanges say, and the finding says so', () => {
    const r = judge({ plus: okx('7', 'NVDA AAPL SOLV') });
    only(r, { key: 'label:OKX:7', sees: /each coin on OKX with this label reads what most other exchanges list it as/, decide: /label 7/ });
  });

  // AC 1.5
  it('label, settled by a vote and wrong for one coin: the finding names that coin', () => {
    const r = judge({ plus: okx('7', 'NVDA ARB SUI SEI TIA INJ APT FIL ICP OP') });
    only(r, { key: 'label:OKX:7', sees: /^NVDA on OKX is answered as crypto; \d+ of \d+ other exchanges list it as TradFi$/, decide: /NVDA on OKX/ });
    expect(findings(r)[0]).toContain(' by=vote ');
  });

  it('label, settled by its word and wrong for one coin: the other way round too', () => {
    const r = judge({ plus: { BYBIT: [['AAPLUSDT', 'usstocks'], ['TSLAUSDT', 'usstocks'], ['ETCUSDT', 'usstocks']] } });
    const line = findings(r).find((l) => l.includes('label:BYBIT:usstocks'))!;
    expectFinding(line, { key: 'label:BYBIT:usstocks', sees: /^ETC on BYBIT is answered as TradFi \(EQUITY\); \d+ of \d+ other exchanges list it as crypto$/, decide: /ETC on BYBIT/ });
    expect(line).toContain(' by=word ');
  });

  it('label, settled by a vote: a coin in another spelling is held against the plain one, unless one lists the same spelling', () => {
    const plus = okx('7', 'AAPLHKD ARB SUI SEI TIA INJ APT FIL ICP OP');
    only(judge({ plus }), { key: 'label:OKX:7', sees: /^AAPLHKD on OKX is answered as crypto; \d+ of \d+ other exchanges list it as TradFi$/, decide: /AAPLHKD on OKX/ });
    expect(judge({ plus: { ...plus, BYBIT: [['AAPLHKDUSDT', '']] } }).verdict).toBe('PASS');
  });

  it('label, settled by its word: a coin that is answered as crypto all the same is not wrong', () => {
    const word = (coin: string) => judge({ plus: { BYBIT: [['AAPLUSDT', 'usstocks'], ['TSLAUSDT', 'usstocks'], [`${coin}USDT`, 'usstocks']] } });
    expect(keys(word('ETC'))).toContain('label:BYBIT:usstocks');
    expect(keys(word('AVAX'))).not.toContain('label:BYBIT:usstocks'); // on the deny-list: crypto, whatever a list says
  });

  it('label: what another exchange’s label only voted is no word against a coin', () => {
    const stocks = 'NVDA AAPL TSLA AMZN META MSFT GOOGL'.split(' ');
    const zz: Census = { HTX: [], KUCOIN: [], WHITEBIT: [] };
    const end = { HTX: '-USDT', KUCOIN: 'USDTM', WHITEBIT: '_PERP' } as const;
    const withLabel = (label: string) => Object.fromEntries((Object.keys(zz) as Array<keyof typeof end>)
      .map((v) => [v, [...stocks, 'QQ1'].map((c) => [`${c}${end[v]}`, label])])) as Census;
    const coins = okx('7', 'QQ1 ARB SUI SEI TIA INJ APT FIL ICP OP');
    const voted = judge({ plus: { ...withLabel('zz'), ...coins } });
    expect(voted.lines.filter((l) => /^label venue=(HTX|KUCOIN|WHITEBIT) tag="zz" class=EQUITY .* by=vote /.test(l))).toHaveLength(3);
    expect(keys(voted)).toEqual([]);
    // The same three with a word of their own: now they count.
    expect(keys(judge({ plus: { ...withLabel('usstocks'), ...coins } }))).toEqual(['label:OKX:7']);
  });

  it('label, settled by its row and contradicted from 3 coins and 90 % of them', () => {
    const TEN = ['AAA', 'BBB', 'CCC', 'DDD', 'EEE', 'FFF', 'GGG', 'HHH', 'III', 'JJJ'];
    // Three exchanges say crypto. With two, Gate's own listing would make it a tie for each of them, and a tie is TradFi.
    const gate = (crypto: number, stocks = 0) => {
      const coins = TEN.slice(0, crypto);
      const rest = TEN.slice(crypto, crypto + stocks);
      const of = (v: FieldVenue, end: string, label: string, xs: string[]) => xs.map((c) => venueRecord(v, `${c}${end}`, label));
      return evaluateTotality(buildAssetClassSnapshot({
        GATE: of('GATE', '_USDT', 'stocks', [...coins, ...rest]), OKX: of('OKX', '-USDT-SWAP', '1', coins),
        BINANCE: of('BINANCE', 'USDT', 'PERPETUAL', coins), BYBIT: [...of('BYBIT', 'USDT', '', coins), ...of('BYBIT', 'USDT', 'stock', rest)],
      }), 'skip', listing());
    };
    only(gate(3), { key: 'label:GATE:stocks', sees: /AAA, BBB, CCC on GATE are answered as TradFi \(EQUITY\); other exchanges list 3 of 3 as crypto/, decide: /GATE's label stocks/ });
    expect(gate(2).verdict).toBe('PASS');
    expect(gate(9, 1).verdict).toBe('FAIL');
    expect(gate(8, 2).verdict).toBe('PASS');
  });

  it('a label that settled itself is news, not a finding', () => {
    const r = judge({ plus: { BINANCE: [['TSMCUSDT', 'TW_EQUITY']] } }); // a finding every day until 2026-12-22
    expect(r.verdict).toBe('PASS');
    expect(starting(r, 'label ')).toEqual(['label venue=BINANCE tag="TW_EQUITY" class=INTL_EQUITY level=2 by=word n=1 found=1 for=1 against=0']);
  });

  it('lost and collision, as before', () => {
    const r = judge({ plus: { HL: [['xyz:BTC', 'xyz']] } });
    expect(keys(r)).toEqual(['lost:HL:xyz:BTC', 'collision:HL:BTC']);
    expectFinding(findings(r)[0], { key: 'lost:HL:xyz:BTC', sees: /BTC on HL is answered as CRYPTO, though xyz:BTC is/, decide: /xyz:BTC/ });
    expectFinding(findings(r)[1], { key: 'collision:HL:BTC', sees: /BTC on HL could mean BTC or xyz:BTC/, decide: /name/ });
  });

  it('tier, both ways', () => {
    only(judge({}, {}, tiers({ BINANCE: { TENCENT: 4 } })), {
      key: 'tier:BINANCE:TENCENT', sees: /TENCENT on BINANCE counts as a coin \(tier 4\) .*HK_EQUITY/, decide: /TENCENT/,
    });
    only(judge({}, {}, tiers({ BINANCE: { CVX: 3 }, BYBIT: { CVX: 3 } })), {
      key: 'tier:CVX:crypto', sees: /CVX counts as TradFi \(tier 3\) .*BINANCE, BYBIT/, decide: /CVX/,
    });
    const coins = tiers({ BINANCE: Object.fromEntries('CVX ARB SUI SEI TIA INJ APT FIL ICP OP ETC BTC ETH SOL XRP ADA DOGE LTC LINK UNI AAVE'.split(' ').map((c) => [c, 3])) });
    only(judge({}, {}, coins), { key: 'tier:ALL', sees: /^21 like this one: CVX counts as TradFi/, decide: /CVX/ });
    // Tier 3 where one exchange lists it as a stock is not crypto everywhere (BB: a stock on OKX).
    expect(judge({}, {}, tiers({ BINANCE: { BB: 3 }, OKX: { BB: 3 } })).verdict).toBe('PASS');
  });

  it('a coin nobody can type is no tier finding: its label is the finding', () => {
    for (const tier of [2, 3, 4]) expect(keys(judge({ plus: okx('7', 'FOO') }, {}, tiers({ OKX: { FOO: tier } }))), `tier ${tier}`).toEqual(['label:OKX:7']);
  });
});

describe('a finding’s key', () => {
  it.each([
    ['7', 'label:OKX:7'], ['Pre Market', 'label:OKX:Pre+20Market'], ['a,b', 'label:OKX:a+2Cb'], ['美股', 'label:OKX:+E7+BE+8E+E8+82+A1'],
    ['x@7d', 'label:OKX:x+407d'], ['a+b', 'label:OKX:a+2Bb'], ['', 'label:OKX:'], ['zones:tradfi', 'label:OKX:zones:tradfi'],
  ])('of the label %j is %s', (label, key) => {
    expect(findingKey('label', 'OKX', label)).toBe(key);
    expect(key).toMatch(KEY);
  });

  it('is cut to what the pager takes, and two long ones stay two', () => {
    const [a, b] = ['a', 'b'].map((end) => findingKey('label', 'OKX', '股'.repeat(80) + end));
    for (const key of [a, b]) expect(key).toMatch(KEY);
    expect(a).not.toBe(b);
  });
});

describe('a list that is not there', () => {
  it('one line per exchange with every reason; no finding: INDETERMINATE that names them', () => {
    const r = judge({ gone: ['GATE'] }, { unread: [['XT', 'fetch failed'], ['XT', 'no contract "trades"\nat all']] });
    expect(r.verdict).toBe('INDETERMINATE');
    expect(starting(r, 'UNREAD ')).toEqual([
      'UNREAD XT reason="fetch failed; no contract \'trades\' at all"',
      'UNREAD GATE reason="its class list failed or is empty"',
    ]);
    expect(starting(r, 'INDETERMINATE ')).toEqual(['INDETERMINATE unread=XT,GATE open_labels=none']);
    expect(r.lines.at(-1)).toBe('ASSET_CLASS_TOTALITY_VERDICT=INDETERMINATE');
  });

  it('findings on the others stay: FAIL', () => {
    const r = judge({ gone: ['GATE'] }, { refused: [{ exchange: 'MEXC', coin: 'AAPL', contract: 'AAPL_USDT' }] });
    expect(r.verdict).toBe('FAIL');
    expect(keys(r)).toEqual(['refused:MEXC']);
    expect(starting(r, 'UNREAD ')).toHaveLength(1);
  });

  it('an HL market whose age is unread leaves HL unread', () => {
    const r = judge({}, { hl: { unnamed: [{ market: 'xyz:NEW', dex: 'xyz', delisted: false, name: 'NEW', reason: 'age_unread' }], markets: new Map() } as unknown as HlMarketListing });
    expect(r.verdict).toBe('INDETERMINATE');
    expect(starting(r, 'UNREAD ')).toEqual(['UNREAD HL reason="the age of xyz:NEW is unread"']);
  });

  it('the public totals: unread when they don’t answer or hold nothing; no class list at all: ALL', () => {
    expect(starting(judge({}, {}, null), 'UNREAD ')).toEqual(['UNREAD PUBLIC_TOTALS reason="could not be read"']);
    expect(starting(judge({}, {}, { byAsset: {}, byExchange: {} }), 'UNREAD ')).toEqual(['UNREAD PUBLIC_TOTALS reason="they hold no totals per exchange"']);
    const none = evaluateTotality(buildAssetClassSnapshot({}), 'skip', listing());
    expect([none.verdict, ...starting(none, 'UNREAD ')]).toEqual(['INDETERMINATE', 'UNREAD ALL reason="no exchange\'s class list was read"']);
  });

  // AC 1.4
  it('an undecided label that a missing list could settle is left open and named', () => {
    const r = judge({ plus: okx('5', 'EURUSD'), gone: ['GATE'] });
    expect(r.verdict).toBe('INDETERMINATE');
    expect(starting(r, 'OPEN ')).toEqual(['OPEN label key=label:OKX:5 venue=OKX tag="5" by=none n=1 waits_for=GATE']);
    expect(starting(r, 'INDETERMINATE ')).toEqual(['INDETERMINATE unread=GATE open_labels=label:OKX:5']);
    expect(judge({ plus: okx('5', 'EURUSD') }).verdict).toBe('FAIL');
  });

  // AC 1.3
  it('a label that the lists at hand already speak against is a finding all the same', () => {
    const r = judge({ rename: ['BYBIT', 'innovation', 'ETF_ZONE'], gone: ['WHITEBIT'] });
    expect(r.verdict).toBe('FAIL');
    expect(keys(r)).toEqual(['label:BYBIT:ETF_ZONE']);
    expect(starting(r, 'OPEN ')).toEqual([]);
  });

  it('a row that the lists at hand speak against waits only while its other coins could speak for it', () => {
    const gate = (alone: number, failed: FieldVenue[]) => {
      const coins = ['AAA', 'BBB', 'CCC'];
      const of = (v: FieldVenue, end: string, label: string, xs = coins) => xs.map((c) => venueRecord(v, `${c}${end}`, label));
      return evaluateTotality(buildAssetClassSnapshot({
        GATE: of('GATE', '_USDT', 'stocks', [...coins, ...['QQ1', 'QQ2'].slice(0, alone)]),
        OKX: of('OKX', '-USDT-SWAP', '1'), BINANCE: of('BINANCE', 'USDT', 'PERPETUAL'), BYBIT: of('BYBIT', 'USDT', ''),
      }, failed), 'skip', listing());
    };
    expect(keys(gate(0, ['XT']))).toEqual(['label:GATE:stocks']);
    expect(keys(gate(2, []))).toEqual(['label:GATE:stocks']);
    const waits = gate(2, ['XT']);
    expect(waits.verdict).toBe('INDETERMINATE');
    expect(starting(waits, 'OPEN ')).toEqual(['OPEN label key=label:GATE:stocks venue=GATE tag="stocks" by=row n=5 waits_for=XT']);
  });

  it('but not while most of its coins could still turn out to be what its word says', () => {
    const coins = 'ARB SUI SEI TIA'.split(' ');
    const nobodyElse = Array.from({ length: 5 }, (_, i) => `QQ${i}`);
    const plus = okx('ETF_ZONE', [...coins, ...nobodyElse].join(' '));
    expect(keys(judge({ plus }))).toEqual(['label:OKX:ETF_ZONE']);
    expect(judge({ plus, gone: ['GATE'] }).verdict).toBe('INDETERMINATE');
  });

  it('a coin is contradicted only if the missing lists could not change that', () => {
    const plus = okx('7', 'NVDA ARB SUI SEI TIA INJ APT FIL ICP OP');
    expect(keys(judge({ plus, gone: ['GATE'] }))).toEqual(['label:OKX:7']);
    const most = (Object.keys(CENSUS) as FieldVenue[]).filter((v) => !['OKX', 'BINANCE', 'BYBIT', 'BITGET', 'MEXC'].includes(v));
    const r = judge({ plus, gone: most });
    expect(r.verdict).toBe('INDETERMINATE');
    expect(starting(r, 'OPEN ')).toEqual([expect.stringMatching(/^OPEN label key=label:OKX:7 .* by=vote n=10 waits_for=/)]);
  });

  it('a tier is judged on the exchange’s own word alone', () => {
    // TENCENT is Binance's own HK_EQUITY; BB on ASTER is only known from the others.
    expect(keys(judge({ gone: ['GATE'] }, {}, tiers({ BINANCE: { TENCENT: 4 } })))).toEqual(['tier:BINANCE:TENCENT']);
    const borrowed = tiers({ BITMART: { TENCENT: 4 } });
    expect(keys(judge({}, {}, borrowed))).toEqual(['tier:BITMART:TENCENT']);
    expect(judge({ gone: ['GATE'] }, {}, borrowed).verdict).toBe('INDETERMINATE');
    const everywhere = tiers({ BINANCE: { CVX: 3 }, BITMART: { CVX: 3 } });
    expect(keys(judge({}, {}, everywhere))).toEqual(['tier:CVX:crypto']);
    expect(judge({ gone: ['GATE'] }, {}, everywhere).verdict).toBe('INDETERMINATE');
  });
});

// ── A whole run ──

type Fields = Record<string, unknown>;
interface RecordedList { url: string; at?: string; name: string; base?: string; with?: Fields; groups: [Fields, string, string[]][] }
const recorded = fixture('scan-name-lists.json') as { readAt: number; lists: RecordedList[]; hyperliquid: Record<'standard' | 'xyz' | 'delisted', string[]> };
const words = (lines: string[]): string[] => lines.flatMap((l) => l.split(' '));

/** The exchange's own answer, put together again from its cut (as in `scan-name-reach.test.ts`). */
function payloadOf(list: RecordedList): unknown {
  const rows = list.groups.flatMap(([fields, end, names]) =>
    words(names).map((n) => ({ [list.name]: n + end, ...(list.base && { [list.base]: n }), ...fields })));
  const body = (list.at?.split('.') ?? []).reduceRight<unknown>((inner, key) => ({ [key]: inner }), rows);
  return list.with ? { ...list.with, ...(body as Fields) } : body;
}
const hlDelisted = new Set(words(recorded.hyperliquid.delisted));
const hlUniverse = (dex: 'standard' | 'xyz') => words(recorded.hyperliquid[dex]).map((name) => ({ name, ...(hlDelisted.has(name) && { isDelisted: true }) }));
function hyperliquid(rawBody?: string): unknown {
  const body = JSON.parse(rawBody ?? '{}') as { type?: string; dex?: string };
  if (body.type === 'allPerpMetas') return [{ universe: hlUniverse('standard') }, { universe: hlUniverse('xyz') }];
  if (body.type !== 'metaAndAssetCtxs') throw new Error(`Hyperliquid's ${body.type} is not recorded`);
  const universe = hlUniverse(body.dex === 'xyz' ? 'xyz' : 'standard');
  return [{ universe }, universe.map((m) => ({ openInterest: m.isDelisted ? '0.0' : '1.0', markPx: '1.0' }))];
}

describe('a whole run over recorded lists', () => {
  const answers = new Map(recorded.lists.map((l) => [l.url, l]));
  const recordedAnswer = (url: string, body?: string): unknown => {
    if (url === 'https://api.hyperliquid.xyz/info') return hyperliquid(body);
    const list = answers.get(url);
    if (!list) throw new Error(`not recorded: ${url}`);
    return payloadOf(list);
  };
  /** The classes of the census, with the labels that were findings until 2026-12-22; HL's through its real detector. */
  const RECORDS = census({ plus: { BINANCE: [['TSMCUSDT', 'TW_EQUITY']], XT: [['spy_usdt', 'ETF'], ['qqq_usdt', 'ETF']] } });
  const detectors = (over: Partial<Record<FieldVenue, VenueDetector>> = {}) => _setDetectorsForTest({
    ...Object.fromEntries(Object.entries(RECORDS).map(([v, r]) => [v, async () => r])), HL: _detectorForTest('HL'), ...over,
  } as Partial<Record<FieldVenue, VenueDetector>>);
  const publicTotals = tiers({ BINANCE: { BTC: 1, TENCENT: 3 }, OKX: { AAPL: 3 } });
  const check = () => runTotality(['--check']);

  beforeAll(() => {
    vi.useFakeTimers({ now: recorded.readAt, toFake: ['Date'] });
    for (const m of ['log', 'warn', 'debug'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  });
  beforeEach(() => {
    _resetAdmissionStatusCacheForTest();
    _resetHyperliquidMetaCache();
    _clearAssetClassCache();
    transport.answer = recordedAnswer;
    detectors();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(publicTotals))));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(listingCensus).mockClear();
  });
  afterAll(() => {
    _clearAssetClassCache();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // AC 1.1 and 1.2: the four findings of 2026-12-21 were xyz:STX on HL (lost, colliding), TW_EQUITY and XT's ETF.
  it('finds nothing: 15 exchanges read, the labels of 2026-12-21 settle themselves', async () => {
    const r = await check();
    expect(findings(r)).toEqual([]);
    expect(starting(r, 'UNREAD ')).toEqual([]);
    expect(r.verdict).toBe('PASS');
    expect(starting(r, 'listing ')).toEqual(['listing refused=0 unreached=0 excused=1 unnamed=0']);
    expect(starting(r, 'label ').map((l) => l.match(/venue=(\S+) tag=(\S+)/)!.slice(1).join(' '))).toEqual(['BINANCE "TW_EQUITY"', 'XT "ETF"']);
    expect(words(recorded.hyperliquid.xyz)).toContain('xyz:STX');
  });

  it('judges the gate over every list and the names over every exchange', async () => {
    vi.mocked(listingCensus).mockImplementationOnce(() => ({
      read: PROMOTED_VENUE_IDS.map((exchange) => ({ exchange, readAt: 0, contracts: 9, trading: 9, tradfi: 9 })), unread: [],
      refusedWhileTrading: [{ exchange: 'GATE', coin: 'AAPL', contract: 'AAPL_USDT' }],
    }));
    transport.answer = (url, body) => {
      const answer = recordedAnswer(url, body);
      if (!url.endsWith('/contracts/active')) return answer;
      const rows = (answer as { data: Fields[] }).data;
      return { ...(answer as Fields), data: [...rows, { ...rows.find((x) => x.symbol === 'ETHUSDTM')!, symbol: 'ETH2USDTM' }] };
    };
    expect(keys(await check())).toEqual(['refused:GATE', 'unreached:KUCOIN:ETH2USDTM']);
  });

  /** A finding on another exchange, which has to stay whatever happens to one list. */
  const planted = async () => census({ plus: { BINANCE: [['TSMCUSDT', 'TW_EQUITY'], ['TSMC2USDT', '9']] } }).BINANCE!;

  // AC 1.6
  it.each([
    ['throws', () => { throw new Error('HTTP 503'); }, /="HTTP 503"$/],
    ['is empty', () => ({ code: '0', data: [] }), /part of its list/],
    ['has no contract that trades', (whole: Fields) => ({ ...whole, data: (whole.data as Fields[]).map((c) => ({ ...c, state: 'suspend' })) }),
      /="the scan hands out no contract that trades; no contract on its list trades"$/],
  ])('the gate’s list of one exchange %s: unread, and the findings elsewhere stay', async (_what, answer, reason) => {
    transport.answer = (url, body) => (url.includes('okx.com') && url.includes('instruments') ? answer(recordedAnswer(url, body) as Fields) : recordedAnswer(url, body));
    const quiet = await check();
    expect(quiet.verdict).toBe('INDETERMINATE');
    expect(starting(quiet, 'UNREAD ')).toEqual([expect.stringMatching(/^UNREAD OKX reason="/)]);
    expect(starting(quiet, 'UNREAD ')[0]).toMatch(reason);
    detectors({ BINANCE: planted });
    _resetAdmissionStatusCacheForTest();
    const r = await check();
    expect([r.verdict, ...keys(r)]).toEqual(['FAIL', 'label:BINANCE:9']);
    expect(starting(r, 'UNREAD ')).toHaveLength(1);
  });

  it('the gate’s list stays partial: unread, with where it was cut', async () => {
    transport.answer = (url, body) => {
      if (url.includes('api.bybit.com') && url.includes('instruments-info') && !url.includes('PreLaunch')) {
        const whole = recordedAnswer('https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000') as { result: Fields };
        return { ...whole, result: { ...whole.result, nextPageCursor: 'same' } };
      }
      return recordedAnswer(url, body);
    };
    const r = await check();
    expect(r.verdict).toBe('INDETERMINATE');
    expect(starting(r, 'UNREAD ')).toEqual([expect.stringMatching(/^UNREAD BYBIT reason=".*part of its list/)]);
  });

  it.each([
    ['throws', async () => { throw new Error('down'); }],
    ['is empty', async () => []],
  ])('the class list of one exchange %s: unread', async (_what, detector) => {
    detectors({ GATE: detector as VenueDetector });
    const r = await check();
    expect(r.verdict).toBe('INDETERMINATE');
    expect(starting(r, 'UNREAD ')).toEqual(['UNREAD GATE reason="its class list failed or is empty"']);
  });

  it('the gate judged with other classes than the check read: unread', async () => {
    let reads = 0; // the check's own read, and the one for the gate; the second one fails
    detectors({ BINGX: async () => { if (++reads === 2) throw new Error('down'); return RECORDS.BINGX!; } });
    const r = await check();
    expect(reads).toBe(2);
    expect(r.verdict).toBe('INDETERMINATE');
    expect(starting(r, 'UNREAD ')).toEqual([expect.stringMatching(/^UNREAD BINGX reason="the gate read no class for \d+ of its TradFi coins"$/)]);
  });

  it('the gate no longer holds a list the check read: unread', async () => {
    vi.mocked(listingCensus).mockImplementationOnce(() => ({ read: [], unread: ['GATE'], refusedWhileTrading: [] }));
    expect(starting(await check(), 'UNREAD ')).toEqual(['UNREAD GATE reason="its list is too old"']);
  });

  it('a retired exchange is neither read nor missed', async () => {
    vi.mocked(getActivePromotedVenueIds).mockResolvedValueOnce(PROMOTED_VENUE_IDS.filter((e) => e !== 'PHEMEX'));
    transport.answer = (url, body) => { if (url.includes('phemex')) throw new Error('gone'); return recordedAnswer(url, body); };
    const r = await check();
    expect([r.verdict, ...starting(r, 'UNREAD ')]).toEqual(['PASS']);
    expect(r.lines[0]).toMatch(/skipped_retired=(\S+,)?PHEMEX/);
  });

  it('HL doesn’t answer: unread, and every other exchange is judged', async () => {
    transport.answer = (url, body) => { if (url.includes('hyperliquid')) throw new Error('HTTP 502'); return recordedAnswer(url, body); };
    const r = await check();
    expect(r.verdict).toBe('INDETERMINATE');
    expect(starting(r, 'UNREAD ')).toEqual([expect.stringMatching(/^UNREAD HL reason=".*502/)]);
  });

  it('the public totals answer with an error: unread, with its status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 502 })));
    expect(starting(await check(), 'UNREAD ')).toEqual(['UNREAD PUBLIC_TOTALS reason="HTTP 502"']);
  });

  it('reads each class list for itself, as the census does', async () => {
    expect(Object.keys((await collectVenueRecords()).records).sort()).toEqual([...PROMOTED_VENUE_IDS].sort());
  });
});
