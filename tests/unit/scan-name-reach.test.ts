/**
 * scan-name-reach.test.ts — OPS-VENUE-NAME-REACH-W1 CH2.
 *
 * WHY THIS EXISTS. The scan turns a contract into a coin's name, and every read turns the name back into a contract. The
 * two directions lived in different files and nothing held one against the other, so on 2026-12-22 our own scan handed
 * out 17 names that led nowhere: six on Hyperliquid (KPEPE for `kPEPE`), nine on Aster (PEPE for `1000PEPEUSDT`) and two
 * on Phemex (U1000PEPE for `u1000PEPEUSDT`). A customer who asked for one was told that the exchange has no such market.
 *
 * Here the real fetchers run over what every exchange listed that day, stubbed at the ONE transport (`upstreamFetch`):
 *   - every name handed out for a contract that trades leads back to that contract, through the exchange's own converter,
 *     and the ones that don't yet are listed one by one in the module's `NOT_YET`;
 *   - no two contracts of an exchange are handed out under one name.
 * An exchange that joins the scan without a recorded list is red: the stub answers for recorded addresses only.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

type Fields = Record<string, unknown>;
interface RecordedList {
  url: string;
  at?: string;
  name: string;
  base?: string;
  with?: Fields;
  groups: [fields: Fields, end: string, names: string[]][];
}
interface Recorded {
  readAt: number;
  lists: RecordedList[];
  hyperliquid: { standard: string[]; xyz: string[]; delisted: string[] };
}

const { transport } = vi.hoisted(() => ({
  transport: { answer: (url: string, _body?: string): unknown => { throw new Error(`no answer set for ${url}`); } },
}));

vi.mock('../../src/lib/adapters/_upstream-fetch.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/adapters/_upstream-fetch.js')>()),
  upstreamFetch: vi.fn(async (_cfg: unknown, req: { url: string; body?: string }) => transport.answer(req.url, req.body)),
}));

import { _resetHyperliquidMetaCache } from '../../src/lib/adapters/hyperliquid.js';
import { _resetAdmissionStatusCacheForTest } from '../../src/lib/exchange-universe.js';
import { isExcused, NOT_YET, scanNames, unreachedContracts, type WayBack } from '../../src/lib/scan-name-reach.js';
import { ADMISSION_SOURCES } from '../../src/lib/universe-admission.js';
import type { ExchangeId } from '../../src/types.js';

const recorded = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../fixtures/scan-name-lists.json'), 'utf8'),
) as Recorded;
const words = (lines: string[]): string[] => lines.flatMap((l) => l.split(' '));

/** The exchange's own answer, put together again from its cut. */
function payloadOf(list: RecordedList): unknown {
  const rows = list.groups.flatMap(([fields, end, names]) =>
    words(names).map((n) => ({ [list.name]: n + end, ...(list.base && { [list.base]: n }), ...fields })));
  const body = (list.at?.split('.') ?? []).reduceRight<unknown>((inner, key) => ({ [key]: inner }), rows);
  return list.with ? { ...list.with, ...(body as Fields) } : body;
}

const hlDelisted = new Set(words(recorded.hyperliquid.delisted));
function hyperliquid(rawBody?: string): unknown {
  const body = JSON.parse(rawBody ?? '{}') as { type?: string; dex?: string };
  if (body.type !== 'metaAndAssetCtxs') throw new Error(`Hyperliquid's ${body.type} is not recorded`);
  const markets = words(recorded.hyperliquid[body.dex === 'xyz' ? 'xyz' : 'standard']);
  return [
    { universe: markets.map((name) => ({ name, ...(hlDelisted.has(name) && { isDelisted: true }) })) },
    markets.map((name) => ({ openInterest: hlDelisted.has(name) ? '0.0' : '1.0', markPx: '1.0' })),
  ];
}

const EXCHANGES = (Object.keys(ADMISSION_SOURCES) as ExchangeId[]).filter((e) => ADMISSION_SOURCES[e].kind !== 'retired');

const lost = async (exchange: ExchangeId, back?: WayBack): Promise<string[]> =>
  (await unreachedContracts(exchange, back)).unreached.map((u) => u.contract);

beforeAll(() => {
  const answers = new Map(recorded.lists.map((l) => [l.url, l]));
  transport.answer = (url, body) => {
    if (url === 'https://api.hyperliquid.xyz/info') return hyperliquid(body);
    const list = answers.get(url);
    if (!list) throw new Error(`not recorded: ${url}`);
    return payloadOf(list);
  };
  vi.useFakeTimers({ now: recorded.readAt, toFake: ['Date'] });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
beforeEach(() => {
  _resetAdmissionStatusCacheForTest();
  _resetHyperliquidMetaCache();
});
afterAll(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a name the scan hands out reaches its contract', () => {
  it.each(EXCHANGES)('%s: every contract that trades is reached by its own name, and shares it with no other', async (exchange) => {
    const { trading, unreached } = await unreachedContracts(exchange);
    expect(trading).toBeGreaterThan(100); // the smallest, Phemex, had 133
    expect(unreached.map((u) => u.contract)).toEqual(NOT_YET[exchange]?.contracts ?? []);

    const { handedOut } = await scanNames(exchange);
    const contracts = new Map<string, string[]>();
    for (const { contract, name } of handedOut) contracts.set(name, [...(contracts.get(name) ?? []), contract]);
    expect([...contracts].filter(([, sharing]) => sharing.length > 1)).toEqual([]);
  });

  it('would have found the 17 names of that day: on the ways back they were lost on, it does', async () => {
    const asWritten: WayBack = (exchange, name) => (exchange === 'HL' ? name : `${name}USDT`);
    expect(await lost('HL', asWritten)).toEqual(['kBONK', 'kFLOKI', 'kLUNC', 'kNEIRO', 'kPEPE', 'kSHIB']);
    expect(await lost('ASTER', asWritten)).toEqual([
      '1000BONKUSDT', '1000CATUSDT', '1000CHEEMSUSDT', '1000FLOKIUSDT', '1000LUNCUSDT', '1000PEPEUSDT', '1000RATSUSDT',
      '1000SHIBUSDT', '1000XECUSDT',
    ]);
    expect(await lost('PHEMEX', asWritten)).toEqual(['u1000PEPEUSDT', 'u1000SHIBUSDT']);
  });

  it('says what the name answers from instead, or that it finds no market', async () => {
    expect((await unreachedContracts('BINANCE')).unreached).toEqual([
      { exchange: 'BINANCE', contract: 'CATUSDT', name: 'CAT', answers: '1000CATUSDT' },
    ]);
    const { unreached } = await unreachedContracts('PHEMEX', (_exchange, name) => `${name}USDT`);
    expect(unreached.map((u) => u.answers)).toEqual([null, null]);
  });

  it('a contract that no longer trades is neither reported nor given as the answer', async () => {
    const xt = await scanNames('XT');
    const trading = xt.handedOut.filter((h) => xt.trades(h.contract));
    expect(xt.handedOut.length - trading.length).toBeGreaterThan(80); // 89 that day
    const { unreached } = await unreachedContracts('XT', () => null);
    expect(unreached.map((u) => u.contract)).toEqual(trading.map((h) => h.contract).sort());

    const { trades } = await scanNames('HL');
    expect([trades('BTC'), trades([...hlDelisted][0])]).toEqual([true, false]);
    expect((await unreachedContracts('HL', () => [...hlDelisted][0])).unreached.every((u) => u.answers === null)).toBe(true);
  });

  it('two contracts that trade under one name: the one the name does not lead to is reported', async () => {
    const recordedAnswer = transport.answer;
    transport.answer = (url, body) => {
      const answer = recordedAnswer(url, body);
      if (!url.endsWith('/contracts/active')) return answer;
      const rows = (answer as { data: Fields[] }).data;
      const eth = rows.find((r) => r.symbol === 'ETHUSDTM')!;
      return { ...(answer as Fields), data: [...rows, { ...eth, symbol: 'ETH2USDTM' }] };
    };
    try {
      expect((await unreachedContracts('KUCOIN')).unreached).toEqual([
        { exchange: 'KUCOIN', contract: 'ETH2USDTM', name: 'ETH', answers: 'ETHUSDTM' },
      ]);
    } finally {
      transport.answer = recordedAnswer;
    }
  });
});

describe('an entry of NOT_YET', () => {
  const cat = { exchange: 'BINANCE', contract: 'CATUSDT' } as const;
  it('excuses its own contract, through its last day and no longer', () => {
    expect(isExcused(cat, Date.parse('2027-02-01T23:59:59Z'))).toBe(true);
    expect(isExcused(cat, Date.parse('2027-02-02T00:00:00Z'))).toBe(false);
    expect(isExcused({ ...cat, contract: 'DOGUSDT' }, Date.parse('2027-01-01T00:00:00Z'))).toBe(false);
    expect(isExcused({ ...cat, exchange: 'ASTER' }, Date.parse('2027-01-01T00:00:00Z'))).toBe(false);
  });
  it('names who puts it right', () => {
    for (const entry of Object.values(NOT_YET)) expect(entry).toMatchObject({ owner: expect.stringMatching(/\S/), until: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) });
  });
});
