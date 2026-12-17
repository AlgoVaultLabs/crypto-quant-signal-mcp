import { describe, it, expect, vi, afterEach } from 'vitest';

// AOE-OKX-LABEL-REPAIR-W1 CH1: the candle at each OKX page start.
//
// THE DEFECT. OKX's recent candle endpoint (`/market/candles?before=X`) answers with the bars opening strictly
// AFTER X. The directional labeler's pager starts every page but the first on the candle grid, so on a page the
// adapter serves from that endpoint (a start inside the newest 100 bars) the candle opening exactly at the start was
// never returned. One missing candle is a hole in the window or in its history, and `-v2` refuses both: no row.
//
// The sibling suite (lrw-race-window-v2.test.ts) models an OKX page as including its start, so it cannot see this.
// Here the REAL OKX adapter answers through the synthetic venue, which is proven page for page against live captures
// (adapter-history-synthetic-fidelity.test.ts), and the REAL `processGroup` drives it. Only the DB, the transport and
// the clock are replaced.

type Sig = { id: number; created_at: number; price_at_signal: number; signal: 'BUY' | 'SELL'; pfe_return_pct: number; mae_return_pct: number };

const env = vi.hoisted(() => ({
  signals: [] as Array<Record<string, unknown>>,
  inserted: [] as unknown[][],
  urls: [] as string[], // every request the OKX adapter made, in order
}));
vi.mock('../../src/lib/performance-db.js', () => ({
  dbExec: () => undefined,
  dbQuery: async (sql: string, params: unknown[] = []) => {
    if (sql.includes('FROM signals') && sql.includes('WHERE exchange = $1 AND coin = $2 AND timeframe = $3')) return env.signals;
    if (sql.includes('SELECT signal_id, barrier_spec FROM directional_labels')) return [];
    if (sql.includes('INSERT INTO directional_labels')) {
      const cols = (sql.match(/\(([^)]*)\)\s*VALUES/) ?? ['', ''])[1].split(',').length;
      const rows: unknown[][] = [];
      for (let i = 0; i < params.length; i += cols) rows.push(params.slice(i, i + cols));
      env.inserted.push(...rows);
      return rows.map((r) => ({ signal_id: r[0] }));
    }
    throw new Error(`unexpected SQL in the OKX page-start suite: ${sql.slice(0, 80)}`);
  },
}));
vi.mock('../../src/lib/adapters/_upstream-fetch.js', async (orig) => {
  const { SyntheticVenue } = await import('../harness/adapter-history-synthetic.js');
  const venue = new SyntheticVenue('OKX', () => Date.now(), () => ({ listingMs: Date.UTC(2019, 0, 1) }));
  return {
    ...(await orig<typeof import('../../src/lib/adapters/_upstream-fetch.js')>()),
    upstreamFetch: async (_cfg: unknown, req: { url: string }) => {
      env.urls.push(req.url);
      return venue.answer(req.url);
    },
  };
});

import { processGroup, parseCli, INSERT_COLUMNS, servedStepMs } from '../../src/scripts/backfill-directional-labels.js';
import { getAdapter } from '../../src/lib/exchange-adapter.js';
import { RECENT_PAGE_CAP, servedIntervalMs } from '../../src/lib/adapters/okx.js';
import { SERVED_VENUES } from '../../src/lib/tf-support.js';
import { BARRIER_SPECS, BARRIER_SPECS_V2, EVAL_CANDLES, SIGMA_TARGET_WINDOWS, TF_MS } from '../../src/scripts/directional-labeler.js';
import type { Candle, ExchangeId } from '../../src/types.js';

const H = 3_600_000;
const D = 24 * H;
/** Each run gets its own, later stretch of time: the adapter's request throttle never sees the clock step back. */
let epoch = 497_000 * H - (497_000 * H) % D;
const nextEpoch = () => (epoch += 150 * D);
const BUFFER = 2; // the labeler pads each range by two candles
const col = (n: (typeof INSERT_COLUMNS)[number]) => INSERT_COLUMNS.indexOf(n);
const V1 = new Set<string>(BARRIER_SPECS.map((s) => s.spec));
const V2 = new Set<string>(BARRIER_SPECS_V2.map((s) => s.spec));
/** OKX opens its 12h candle at 04:00 / 16:00 UTC and its daily candle at 16:00 UTC; every other one on the epoch. */
const PHASE: Record<string, number> = { '12h': 4 * H, '1d': 16 * H };
const OKX_TIMEFRAMES = Object.keys(EVAL_CANDLES).filter((tf) => servedIntervalMs(tf) !== null);

const slotAtOrAfter = (t: number, step: number, phase: number) => Math.ceil((t - phase) / step) * step + phase;
const sig = (id: number, entryMs: number): Sig => ({
  id, created_at: Math.floor(entryMs / 1000), price_at_signal: 100, signal: 'BUY', pfe_return_pct: 5, mae_return_pct: -5,
});

interface Page { start: number; end: number | undefined; times: number[]; recentOnly: boolean }
/** Runs one group on a faked clock and records every page the pager asked the venue's adapter for. */
async function run(venue: ExchangeId, timeframe: string, sigs: Sig[], nowMs: number, stub?: (start: number) => Candle[]) {
  env.signals = sigs as unknown as Array<Record<string, unknown>>;
  env.inserted = [];
  env.urls = [];
  const pages: Page[] = [];
  const adapter = getAdapter(venue);
  const real = adapter.getCandles.bind(adapter);
  const spy = vi.spyOn(adapter, 'getCandles').mockImplementation(async (coin, tf, start, dex, end, opts) => {
    const from = env.urls.length;
    const page = stub ? stub(start) : await real(coin, tf, start, dex, end, opts);
    pages.push({ start, end, times: page.map((c) => c.time), recentOnly: !env.urls.slice(from).some((u) => u.includes('/history-candles')) });
    return page;
  });
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date(nowMs));
  try {
    let settled = false;
    const done = processGroup(parseCli([]), { exchange: venue, coin: 'BTC', timeframe }).finally(() => { settled = true; });
    while (!settled) await vi.advanceTimersByTimeAsync(50);
    await done;
  } finally {
    vi.useRealTimers();
    spy.mockRestore();
  }
  const specsOf = (id: number, family: Set<string>) =>
    env.inserted.filter((r) => r[col('signal_id')] === id && family.has(String(r[col('barrier_spec')])));
  return { pages, specsOf };
}
/** The open times missing between the first and the last candle in hand, up to `end`. */
function holes(pages: Page[], step: number, end: number): number[] {
  const have = new Set(pages.flatMap((p) => p.times).filter((t) => t <= end));
  const out: number[] = [];
  for (let t = Math.min(...have); t < Math.max(...have); t += step) if (!have.has(t)) out.push(t);
  return out;
}

afterEach(() => { vi.useRealTimers(); });

describe('OKX: the candle opening exactly at a page start is fetched', () => {
  it('covers every timeframe OKX serves from 3m to 1d', () => {
    expect(OKX_TIMEFRAMES).toEqual(['3m', '5m', '15m', '30m', '1h', '2h', '4h', '12h', '1d']);
    for (const tf of OKX_TIMEFRAMES) expect(servedStepMs('OKX', tf)).toBe(TF_MS[tf]);
  });

  it.each(OKX_TIMEFRAMES)('%s: the last page starts on the grid inside the newest page, and the group still gets its -v2 rows', async (tf) => {
    const step = TF_MS[tf];
    const W = EVAL_CANDLES[tf];
    const phase = PHASE[tf] ?? 0;
    const T = nextEpoch();
    // the first entry is off the grid, as every created_at is; the second, three candles later, extends the cache
    const entry = slotAtOrAfter(T, step, phase) + Math.floor(step / 3 / 1000) * 1000;
    const second = entry + 3 * step;
    const now = second + (W + 3) * step;
    const { pages, specsOf } = await run('OKX', tf, [sig(1, entry), sig(2, second)], now);

    // the premise, or the test proves nothing: the first row's range ends on a page that starts on the venue's grid,
    // no further back than the recent page reaches, answered by the recent endpoint alone
    const firstEnd = entry + (W + BUFFER) * step;
    const last = pages.filter((p) => p.end === firstEnd).at(-1)!;
    const boundary = slotAtOrAfter(last.start, step, phase);
    const newest = slotAtOrAfter(now, step, phase) - step;
    expect(boundary - last.start).toBeLessThanOrEqual(1);
    expect((newest - boundary) / step).toBeLessThan(RECENT_PAGE_CAP);
    expect(last.recentOnly).toBe(true);
    expect(pages.some((p) => p.end !== firstEnd)).toBe(true); // the second row extended the cache

    // soft: at the defect all of these fail together, and the report says so
    expect.soft(last.times, 'the candle opening at the page start').toContain(boundary);
    expect.soft(holes(pages, step, second + (W + BUFFER) * step), 'holes').toEqual([]);
    for (const id of [1, 2]) {
      expect.soft(specsOf(id, V1), `-v1 rows of ${id}`).toHaveLength(BARRIER_SPECS.length);
      expect.soft(specsOf(id, V2), `-v2 rows of ${id}`).toHaveLength(BARRIER_SPECS_V2.length);
    }
  });

  it('an extension alone: the first row is whole, the second starts its page at the next candle and keeps it', async () => {
    const tf = '1h';
    const W = EVAL_CANDLES[tf];
    const entry = nextEpoch() + 17_000;
    const second = entry + 30 * H;
    const { pages, specsOf } = await run('OKX', tf, [sig(1, entry), sig(2, second)], second + (W + 63) * H);
    const ext = pages.filter((p) => p.end === second + (W + BUFFER) * H);
    const before = pages.filter((p) => p.end !== second + (W + BUFFER) * H);
    expect(before.every((p) => !p.recentOnly)).toBe(true); // the first row reads the history endpoint throughout
    expect(ext[0].recentOnly).toBe(true);
    expect(specsOf(1, V2)).toHaveLength(BARRIER_SPECS_V2.length);
    expect.soft(ext[0].times, 'the candle opening at the extension start').toContain(slotAtOrAfter(ext[0].start, H, 0));
    expect.soft(specsOf(2, V2), '-v2 rows of the extending row').toHaveLength(BARRIER_SPECS_V2.length);
  });
});

// The adapter takes a recent page that begins up to five bars after the start it was asked for. A page start just past
// the recent page's reach therefore came back without its first one to four candles, and 1 ms changes nothing there.
describe('OKX: a page start just past the recent page is whole too', () => {
  const ages = Array.from({ length: 9 }, (_, i) => RECENT_PAGE_CAP - 3 + i); // bars between the start and the newest bar
  it.each(['3m', '1h', '1d'].flatMap((tf) => ages.map((age) => [tf, age] as const)))('%s, %i bars back', async (tf, age) => {
    const step = TF_MS[tf];
    const W = EVAL_CANDLES[tf];
    const phase = PHASE[tf] ?? 0;
    const entry = slotAtOrAfter(nextEpoch(), step, phase) + Math.floor(step / 3 / 1000) * 1000;
    // full history pages run from the range start, so the last page starts a whole number of pages after it: "now" is
    // placed so that this start is exactly `age` bars behind the newest bar
    const first = slotAtOrAfter(entry - (SIGMA_TARGET_WINDOWS * W + BUFFER) * step, step, phase);
    const bars = Math.floor((entry + (W + BUFFER) * step - first) / step);
    const boundary = first + Math.floor(bars / RECENT_PAGE_CAP) * RECENT_PAGE_CAP * step;
    const { pages, specsOf } = await run('OKX', tf, [sig(1, entry)], boundary + age * step + 1000);
    expect(pages.some((p) => slotAtOrAfter(p.start, step, phase) === boundary)).toBe(true); // the premise
    expect.soft(holes(pages, step, entry + (W + BUFFER) * step), 'holes').toEqual([]);
    expect.soft(specsOf(1, V2), '-v2 rows').toHaveLength(BARRIER_SPECS_V2.length);
  });

  it('asks again only for a start the recent page missed: one more page, from five candles earlier', async () => {
    const tf = '1h';
    const W = EVAL_CANDLES[tf];
    const entry = nextEpoch() + 17_000;
    const first = slotAtOrAfter(entry - (SIGMA_TARGET_WINDOWS * W + BUFFER) * H, H, 0);
    const boundary = first + 4 * RECENT_PAGE_CAP * H;
    const missed = await run('OKX', tf, [sig(1, entry)], boundary + 102 * H + 1000);
    expect(missed.pages.map((p) => p.start).slice(4, 6)).toEqual([boundary - 1, boundary - 5 * H - 1]);
    expect(missed.pages[5].times[0]).toBe(boundary - 5 * H);
    const entry2 = nextEpoch() + 17_000; // the same group with its last page inside the reach: no second ask
    const first2 = slotAtOrAfter(entry2 - (SIGMA_TARGET_WINDOWS * W + BUFFER) * H, H, 0);
    const inside = await run('OKX', tf, [sig(1, entry2)], first2 + 4 * RECENT_PAGE_CAP * H + 95 * H + 1000);
    expect(inside.pages).toHaveLength(5);
  });
});

describe('every other venue: the page requests do not move', () => {
  it.each(SERVED_VENUES.filter((v) => v !== 'OKX'))('%s: the first page asks from the range start, every later one from the last candle plus one step', async (venue) => {
    const tf = '1h';
    const W = EVAL_CANDLES[tf];
    const step = servedStepMs(venue, tf);
    const entry = nextEpoch() + 17_000;
    const CAP = 100;
    const candle = (t: number): Candle => ({ time: t, open: 100, high: 100.05, low: 99.95, close: 100, volume: 1 });
    const { pages } = await run(venue as ExchangeId, tf, [sig(1, entry)], entry + 30 * D, (start) => {
      const first = slotAtOrAfter(start, step, 0);
      return Array.from({ length: CAP }, (_, i) => candle(first + i * step)); // a start-anchored page that includes its start
    });
    expect(pages.length).toBeGreaterThan(2);
    expect(pages[0].start).toBe(entry - (SIGMA_TARGET_WINDOWS * W + BUFFER) * Math.max(TF_MS[tf], step));
    for (let i = 1; i < pages.length; i++) expect(pages[i].start).toBe(pages[i - 1].times.at(-1)! + step);
  });
});
