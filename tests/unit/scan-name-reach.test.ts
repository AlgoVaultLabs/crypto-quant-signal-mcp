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
 *     and the ones that don't yet are listed one by one in `NOT_YET`;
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

import { venueNativeName } from '../../src/lib/asset-class-detection.js';
import { _resetHyperliquidMetaCache, resolveHlMarket } from '../../src/lib/adapters/hyperliquid.js';
import {
  _resetAdmissionStatusCacheForTest,
  fetchVenueUniverse,
  getLastAdmission,
  lastVenueList,
  refreshVenueList,
} from '../../src/lib/exchange-universe.js';
import { ADMISSION_SOURCES, gateList } from '../../src/lib/universe-admission.js';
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

/**
 * Contracts that trade and that no name reaches yet, with who puts that right and by when. An entry that is no longer
 * needed fails the test. A date that has passed does not: no clock is read, so it can't turn another change's land red.
 *
 * Binance's `CATUSDT` is Caterpillar, a stock since 2026-07, while CAT there means the memecoin's `1000CATUSDT`, listed in
 * 2024. The stock needs a name of its own in `adapters/binance.ts`; its entry goes with that change.
 */
const NOT_YET: Partial<Record<ExchangeId, { contracts: string[]; owner: string; since: string; until: string }>> = {
  BINANCE: { contracts: ['CATUSDT'], owner: 'ARC-LISTING-TRUTH T1', since: '2026-12-23', until: '2027-02-01' },
};

const EXCHANGES = (Object.keys(ADMISSION_SOURCES) as ExchangeId[]).filter((e) => ADMISSION_SOURCES[e].kind !== 'retired');

interface HandedOut { contract: string; name: string }
/** What the scan hands out on an exchange, and which of its contracts trade, both read by the code the scan runs. */
async function scan(exchange: ExchangeId): Promise<{ handedOut: HandedOut[]; trades: (contract: string) => boolean }> {
  await fetchVenueUniverse(exchange);
  const handedOut = getLastAdmission(exchange, 'sot')!.decisions
    .filter((d) => d.decision.admit)
    .map((d) => ({ contract: d.symbol, name: d.coin! }));
  if (exchange === 'HL') return { handedOut, trades: (market) => !hlDelisted.has(market) };
  await refreshVenueList(exchange);
  const { isTradeable } = gateList(exchange)!;
  const listed = new Map(lastVenueList(exchange)!.pages.flatMap((page) => [...page]));
  return { handedOut, trades: (contract) => listed.has(contract) && isTradeable(listed.get(contract)!, Date.now()) === true };
}

type WayBack = (exchange: ExchangeId, name: string) => Promise<string | null> | string | null;
const wayBack: WayBack = async (exchange, name) =>
  exchange === 'HL' ? (await resolveHlMarket(name))?.market ?? null : venueNativeName(exchange, name);

/** The trading contracts whose own name does not lead back to them. */
async function lost(exchange: ExchangeId, back: WayBack): Promise<string[]> {
  const { handedOut, trades } = await scan(exchange);
  const out: string[] = [];
  for (const { contract, name } of handedOut) {
    if (trades(contract) && (await back(exchange, name)) !== contract) out.push(contract);
  }
  return out.sort();
}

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
    const { handedOut, trades } = await scan(exchange);
    expect(handedOut.filter((h) => trades(h.contract)).length).toBeGreaterThan(100); // the smallest, Phemex, had 133
    expect(await lost(exchange, wayBack)).toEqual(NOT_YET[exchange]?.contracts ?? []);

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
});
