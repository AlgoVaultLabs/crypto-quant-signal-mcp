/**
 * WAKE-UP-W2: `getFundingHistory` on Binance, Bybit, OKX and Bitget returns the whole window, and a strict read throws
 * instead of passing a failed read off as a short history. No test reaches a network.
 *
 * tests/fixtures/funding-history/*.json hold the exchanges' answers, whole, recorded on 2027-01-02, each under the
 * request it answered. PIPPIN is the month to 2026-01-15: no coin on Binance or Bybit had settled hourly for the 31
 * days before the recording. Its Binance request was sent with an `endTime`, left out here, so that the answer stops
 * where it did then. None had on Bitget either, which answers from now backwards only: BARD went from 4 hours to 1
 * inside its window, and 31 hourly days come from `serve` below.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BinanceAdapter } from '../../src/lib/adapters/binance.js';
import { BitgetAdapter } from '../../src/lib/adapters/bitget.js';
import { BybitAdapter } from '../../src/lib/adapters/bybit.js';
import { OKXAdapter } from '../../src/lib/adapters/okx.js';

const transport = vi.hoisted(() => ({ calls: 0, answer: (_url: URL, _call: number): unknown => undefined }));
vi.mock('../../src/lib/adapters/_upstream-fetch.js', async (original) => ({
  ...(await original<typeof import('../../src/lib/adapters/_upstream-fetch.js')>()),
  upstreamFetch: async (_config: unknown, request: { url: string }) => transport.answer(new URL(request.url), ++transport.calls),
}));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2027, 0, 2, 1, 30);

/** A settlement as the exchanges send it: a time and a rate in words. */
type Sent = { time: number; rate: unknown };
const IDS = ['BINANCE', 'BYBIT', 'OKX', 'BITGET'] as const;
type Id = (typeof IDS)[number];

interface Exchange {
  adapter: BinanceAdapter | BybitAdapter | OKXAdapter | BitgetAdapter;
  name: string;
  /** The most rows a page holds, and the most one read takes. */
  rows: number;
  most: number;
  /** The settlements in an answer, and an answer around settlements. */
  sent: (body: any) => Sent[];
  body: (rows: Sent[]) => unknown;
  /** Which of `all`, ascending, the exchange answers with (read live on 2027-01-02). */
  page: (all: Sent[], q: (name: string) => number) => Sent[];
}
const EXCHANGES: Record<Id, Exchange> = {
  BINANCE: {
    adapter: new BinanceAdapter(), name: 'Binance', rows: 1000, most: 1000,
    sent: (body) => body.map((r: any) => ({ time: r.fundingTime, rate: r.fundingRate })),
    body: (rows) => rows.map((r) => ({ symbol: 'BTCUSDT', fundingTime: r.time, fundingRate: r.rate, markPrice: '1', rateType: 'Regular' })),
    page: (all, q) => all.filter((r) => r.time >= q('startTime')).slice(0, q('limit')),
  },
  BYBIT: {
    adapter: new BybitAdapter(), name: 'Bybit', rows: 200, most: 3000,
    sent: (body) => body.result.list.map((r: any) => ({ time: Number(r.fundingRateTimestamp), rate: r.fundingRate })),
    body: (rows) => ({ retCode: 0, retMsg: 'OK', result: { category: 'linear', list: rows.map((r) => ({ symbol: 'BTCUSDT', fundingRate: r.rate, fundingRateTimestamp: String(r.time) })) } }),
    page: (all, q) => all.filter((r) => r.time >= q('startTime') && r.time <= q('endTime')).reverse().slice(0, q('limit')),
  },
  OKX: {
    adapter: new OKXAdapter(), name: 'OKX', rows: 100, most: 3000,
    sent: (body) => body.data.map((r: any) => ({ time: Number(r.fundingTime), rate: r.fundingRate })),
    body: (rows) => ({ code: '0', msg: '', data: rows.map((r) => ({ instId: 'BTC-USDT-SWAP', fundingRate: r.rate, fundingTime: String(r.time) })) }),
    page: (all, q) => all.filter((r) => r.time > q('before')).slice(0, q('limit')).reverse(),
  },
  BITGET: {
    adapter: new BitgetAdapter(), name: 'Bitget', rows: 100, most: 3000,
    sent: (body) => body.data.map((r: any) => ({ time: Number(r.fundingTime), rate: r.fundingRate })),
    body: (rows) => ({ code: '00000', msg: 'success', data: rows.map((r) => ({ symbol: 'BTCUSDT', fundingRate: r.rate, fundingTime: String(r.time) })) }),
    page: (all, q) => [...all].reverse().slice((q('pageNo') - 1) * q('pageSize'), q('pageNo') * q('pageSize')),
  },
};

/** The exchange's answer to a request, out of everything it holds. Bybit refuses a `startTime` alone. */
function serve(id: Id, all: Sent[]): (url: URL) => unknown {
  return ({ searchParams: p }) => {
    if (id === 'BYBIT' && !p.has('endTime')) return { retCode: 10001, retMsg: 'params error: Time Is Invalid', result: { category: '', list: [] } };
    return EXCHANGES[id].body(EXCHANGES[id].page(all, (name) => Number(p.get(name))));
  };
}
/** The last `n` hourly settlements, ascending. Every rate is its own, so a row under the wrong time shows. */
const hourly = (n: number): Sent[] => Array.from({ length: n }, (_, i) => ({ time: NOW - 30 * 60_000 - (n - 1 - i) * HOUR, rate: ((i + 1) / 1e6).toFixed(6) }));
const read = (rows: Sent[]): Array<{ time: number; fundingRate: number }> => rows.map((r) => ({ time: r.time, fundingRate: Number(r.rate) }));
const funding = (id: Id, startTime: number, strict?: boolean) =>
  EXCHANGES[id].adapter.getFundingHistory('BTC', startTime, ...(strict === undefined ? [] : [{ strict }]));

let now = NOW;
beforeEach(() => {
  now = NOW;
  transport.calls = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  // The pauses between OKX's requests.
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((done: () => void) => { done(); return 0; }) as never);
});
afterEach(() => { vi.restoreAllMocks(); });

describe('recorded pages: every settlement of 31 days once, in order', () => {
  interface Recorded { coin: string; every_hours: number | null; clock: number; pages: Array<{ request: string; body: unknown }> }
  const words = (url: URL): string => `${url.pathname}?${[...url.searchParams].map(([k, v]) => `${k}=${v}`).sort().join('&')}`;

  for (const id of IDS) {
    const { reads } = JSON.parse(readFileSync(path.join(__dirname, `../fixtures/funding-history/${id.toLowerCase()}.json`), 'utf8')) as { reads: Recorded[] };
    it.each(reads.map((r) => ({ ...r, wait: r.every_hours ?? '4, then 1' })))(`${id} $coin, every $wait hours`, async ({ coin, every_hours, clock, pages }) => {
      now = clock;
      const from = clock - 31 * DAY;
      const recorded = new Map(pages.map((p) => [words(new URL(p.request, 'https://exchange.test')), p.body]));
      const asked: string[] = [];
      transport.answer = (url) => {
        asked.push(words(url));
        if (!recorded.has(words(url))) throw new Error(`not recorded: ${words(url)}`);
        return recorded.get(words(url));
      };
      const all = pages.flatMap((p) => EXCHANGES[id].sent(p.body)).filter((r) => r.time >= from);
      const want = read([...new Map(all.map((r) => [r.time, r])).values()].sort((a, b) => a.time - b.time));
      const waits = new Set(want.slice(1).map((r, i) => Math.round((r.time - want[i].time) / HOUR)));
      if (every_hours === null) expect([...waits].sort()).toEqual([1, 4]);
      else expect([want.length, [...waits]]).toEqual([(31 * 24) / every_hours, [every_hours]]);

      expect(await EXCHANGES[id].adapter.getFundingHistory(coin, from, { strict: true })).toEqual(want);
      expect(asked).toEqual([...recorded.keys()]);
      expect(await EXCHANGES[id].adapter.getFundingHistory(coin, from)).toEqual(want);
    });
  }
});

describe.each(IDS)('%s', (id) => {
  const { name, rows, most, body } = EXCHANGES[id];
  const since = NOW - 31 * DAY;

  it('31 days of hourly settlements, out of a longer history', async () => {
    const all = hourly(900);
    transport.answer = serve(id, all);
    const want = read(all.slice(-744));
    expect(await funding(id, since, true)).toEqual(want);
    expect(transport.calls).toBe(Math.ceil(744 / rows));
    expect(await funding(id, since)).toEqual(want);
  });

  if (id !== 'BINANCE') it('a window that ends with a page, and one that holds a settlement more', async () => {
    const all = hourly(900);
    transport.answer = serve(id, all);
    for (const n of [rows, rows + 1]) expect(await funding(id, NOW - n * HOUR, true)).toEqual(read(all.slice(-n)));
  });

  it('a page that fails: a strict read throws and says why, any other keeps what it has', async () => {
    const down = new Error('the line is down');
    // Binance answers the whole window at once, so its only page is the one that fails.
    const failing = id === 'BINANCE' ? 1 : 2;
    const served = serve(id, hourly(744));
    transport.answer = (url, call) => { if (call === failing) throw down; return served(url); };
    const thrown = await funding(id, since, true).catch((e: unknown) => e);
    expect(thrown).toMatchObject({ message: `${name} funding history of BTC: the line is down`, cause: down });
    transport.calls = 0;
    const first = { BINANCE: [], BYBIT: hourly(744).slice(-200), OKX: hourly(744).slice(0, 100), BITGET: hourly(744).slice(-100) }[id];
    expect(await funding(id, since)).toEqual(read(first));
    expect(transport.calls).toBe(failing);
    transport.answer = () => { throw down; };
    expect(await funding(id, since)).toEqual([]);
    expect(await funding(id, since, false)).toEqual([]);
  });

  it('more settlements than a read takes: a strict read throws, any other returns one unbroken run that holds 31 hourly days', async () => {
    const all = hourly(5000);
    transport.answer = serve(id, all);
    const from = all[0].time - 1;
    await expect(funding(id, from, true)).rejects.toThrow(`${name} funding history of BTC: cut off after ${most} settlements`);
    const got = await funding(id, from);
    expect(got.length).toBeGreaterThanOrEqual(744);
    const at = all.findIndex((r) => r.time === got[0].time);
    expect(got).toEqual(read(all.slice(at, at + got.length)));
  });

  it('a young coin: a strict read returns its short history, and none at all, without throwing', async () => {
    transport.answer = serve(id, hourly(5));
    expect(await funding(id, since, true)).toEqual(read(hourly(5)));
    transport.answer = serve(id, []);
    expect(await funding(id, since, true)).toEqual([]);
    expect(await funding(id, since)).toEqual([]);
  });

  it('a settlement without a rate or a time, and an answer without a list, fail a strict read', async () => {
    const all = hourly(5);
    for (const bad of [{ ...all[2], rate: '' }, { ...all[2], time: Number.NaN }]) {
      transport.answer = () => body([...all.slice(0, 2), bad, ...all.slice(3)]);
      await expect(funding(id, since, true)).rejects.toThrow(`${name} funding history of BTC: a settlement without a time or a rate`);
      expect(await funding(id, since)).toEqual(read([...all.slice(0, 2), ...all.slice(3)]));
    }
    transport.answer = () => ({ BINANCE: null, BYBIT: { retCode: 0, result: {} }, OKX: { code: '0' }, BITGET: { code: '00000', data: null } }[id]);
    await expect(funding(id, since, true)).rejects.toThrow(`${name} funding history of BTC: an answer without a list`);
    expect(await funding(id, since)).toEqual([]);
  });
});

it('Bitget: a settlement that lands between two pages moves the rows by one, and none comes twice', async () => {
  const all = hourly(300);
  const [before, after] = [serve('BITGET', all.slice(0, -1)), serve('BITGET', all)];
  transport.answer = (url, call) => (call === 1 ? before(url) : after(url));
  expect(await funding('BITGET', NOW - 10 * DAY, true)).toEqual(read(all.slice(-240, -1)));
});

it('Binance: the extra row a stock dividend adds a second after a settlement is not a settlement', async () => {
  const [first, second] = hourly(2);
  const body = EXCHANGES.BINANCE.body([first, { time: first.time + 1002, rate: '-0.11567000' }, second]) as Array<{ rateType: string }>;
  body[1].rateType = 'Special';
  transport.answer = () => body;
  expect(await funding('BINANCE', NOW - DAY, true)).toEqual(read([first, second]));
});
