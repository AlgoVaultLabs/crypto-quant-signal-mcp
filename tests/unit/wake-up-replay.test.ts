/**
 * WAKE-UP-W1: the replay (src/lib/wake-up/replay.ts) against a look-by-look walk of the same candles, and the script
 * that measures how often each rule wakes (src/scripts/wake-up-replay.ts) over a small synthetic archive.
 * Every candle here is generated. No test reaches a network.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Candle } from '../../src/types.js';
import * as levels from '../../src/lib/wake-up/levels.js';
import { replayWake, type WakeSeries } from '../../src/lib/wake-up/replay.js';
import { evaluateWake, newWakeMemory, parseWakeForm, type WakeForm, type WakeMemory, type WakeUp } from '../../src/lib/wake-up/rules.js';
import { fileName, localPath, symbolOf, type Kind } from '../../src/scripts/expectancy/bench/bench-archive.js';
import { sha256 } from '../../src/scripts/regime-diag/archive.js';
import { MEASURED, STUDY, main, type ReplayDeps, type Study } from '../../src/scripts/wake-up-replay.js';
import { zipSingle } from '../fixtures/regime-diag/synth-study.js';
import { DAY, FOUR, HOUR, MIN, grouped, settled, walk } from '../fixtures/wake-up/builders.js';

vi.mock('../../src/lib/wake-up/levels.js', async (original) => {
  const real = await original<typeof levels>();
  return { ...real, readZones: vi.fn(real.readZones), readBands: vi.fn(real.readBands), readSwings: vi.fn(real.readSwings) };
});
beforeEach(() => { vi.clearAllMocks(); });

const M5 = 5 * MIN;
const form = (rule: string, more: Record<string, unknown> = {}): WakeForm => {
  const f = parseWakeForm({ rule, coin: 'SOL', exchange: 'BINANCE', ...more });
  if (!f.ok) throw new Error(`${f.field} ${f.reason}`);
  return f.form;
};

// Twelve synthetic days of 5m candles from a UTC midnight, and the charts built from them.
const T0 = Date.UTC(2026, 2, 1);
const m5 = walk(7, T0, M5, 12 * 288, { vol: 0.003 });
const h1 = grouped(m5, 12);
const h4 = grouped(m5, 48);
// Settlements that wander a little, with a spike every so often, one or two settlements long.
const spiky = (n: number, every: number): number[] => Array.from({ length: n }, (_, i) => (i % every < 1 + (Math.floor(i / every) % 2) ? 4e-4 : 1e-4 + (i % 7) * 2e-6));
const rates = spiky(120, 23);
const settlements = settled(T0 + 40 * DAY, 8, rates);
const seriesOf = (f: WakeForm): WakeSeries => ({
  candles: m5, chart: f.level_chart === '1h' ? h1 : h4, tick: 0.01, settlements,
});
const FROM = T0 + 5 * DAY;
const TO = T0 + 12 * DAY;
const REPLAYED = ['key_level_broken', 'new_high_low', 'bollinger', 'candle_at_level'] as const;
const windowOf = (rule: string): [number, number] => (rule === 'funding_spike' ? [T0 + 15 * DAY, T0 + 40 * DAY] : [FROM, TO]);

/** The same walk written the long way: everything read again at every close from candles cut by hand. */
function byHand(f: WakeForm): { wakes: WakeUp[]; limited: WakeUp[] } {
  let memory = newWakeMemory();
  const out = { wakes: [] as WakeUp[], limited: [] as WakeUp[] };
  const chartMs = levels.CHART_MS[f.level_chart as '1h' | '4h'];
  const chart = f.level_chart === '1h' ? h1 : h4;
  for (let at = FROM + M5; at <= TO; at += M5) {
    const known = chart.filter((c) => c.time + chartMs < at);
    const a = evaluateWake(f, memory, {
      at,
      candles: levels.readCandles(m5.filter((c) => c.time + M5 <= at).slice(-30), M5),
      zones: levels.readZones(known, chartMs, 0.01),
      swings: levels.readSwings(known, chartMs),
      bands: levels.readBands(known, chartMs),
    });
    memory = a.memory;
    if (a.result === 'wake') out.wakes.push(a.wake);
    if (a.result === 'limited') out.limited.push(a.wake);
  }
  return out;
}

describe('replayWake walks every close and hands each to the evaluator', () => {
  it.each(REPLAYED)('%s: the same wake-ups as reading everything again at every close', (rule) => {
    const f = form(rule);
    const r = replayWake(f, seriesOf(f), FROM, TO);
    const hand = byHand(f);
    expect(r.wakes).toEqual(hand.wakes);
    expect(r.limited).toEqual(hand.limited);
    expect(r.unread).toEqual([]);
    expect(r.looks).toBe((TO - FROM) / M5);
    expect(r.wakes.length).toBeGreaterThan(2);
    expect(r.wakes.every((w) => w.at > FROM && w.at <= TO)).toBe(true);
  }, 60_000);

  it('works levels out once per chart candle', () => {
    for (const [rule, reader, chartMs] of [['key_level_broken', levels.readZones, 4 * HOUR], ['bollinger', levels.readBands, HOUR], ['new_high_low', levels.readSwings, HOUR]] as const) {
      const f = form(rule);
      replayWake(f, seriesOf(f), FROM, TO);
      expect(reader).toHaveBeenCalledTimes((TO - FROM) / chartMs);
    }
  });

  it('reads no more of the chart than a level is drawn from', () => {
    const long = walk(3, T0 - 1200 * 4 * HOUR, 4 * HOUR, 1200 + 72);
    const f = form('key_level_broken');
    replayWake(f, { ...seriesOf(f), chart: long }, TO - DAY, TO);
    for (const [chart] of vi.mocked(levels.readZones).mock.calls) expect(chart).toHaveLength(levels.CHART_BARS);
  });

  it('funding_spike is looked at once per settlement, and a fixed rate needs no long past', () => {
    const [from, to] = windowOf('funding_spike');
    const r = replayWake(form('funding_spike'), { settlements }, from, to);
    expect(r.looks).toBe(25 * 3);
    expect(r.unread).toEqual([]);
    expect(r.wakes.length).toBeGreaterThan(1);
    // A settlement stamped late still counts at its hour.
    const late = settlements.map((s) => ({ ...s, time: s.time + 17 }));
    expect(replayWake(form('funding_spike'), { settlements: late }, from, to)).toEqual(r);
    const fixed = form('funding_spike', { params: { rate_per_hour: 1e-5 } });
    const two = settled(T0 + DAY, 8, [1e-5, 1e-5, 1e-4]);
    expect(replayWake(fixed, { settlements: two }, T0 + DAY - 1, T0 + DAY).wakes.map((w) => w.at)).toEqual([T0 + DAY]);
  });

  it('funding_spike over 30 days averages all 30, although the settlements go back further', () => {
    const f = form('funding_spike', { params: { days: 30 } });
    const at = T0 + 40 * DAY;
    const low = settled(at, 8, [...Array<number>(60).fill(9e-3), ...Array<number>(91).fill(1e-4), 1.9e-4]);
    expect(replayWake(f, { settlements: low }, at - 1, at).wakes).toEqual([]);
    const spike = [...low.slice(0, -1), { time: at, fundingRate: 2e-4 }];
    expect(replayWake(f, { settlements: spike }, at - 1, at).wakes).toHaveLength(1);
  });

  it('price wakes once and is off for the rest of the series', () => {
    const start = m5[5 * 288 - 1].close;
    const r = replayWake(form('price', { params: { set_price: start, percent: 1 } }), { candles: m5 }, FROM, TO);
    expect(r.wakes).toHaveLength(1);
    expect(r.limited).toEqual([]);
    expect(r.memory.off).toBe(true);
    expect(r.looks).toBe((TO - FROM) / M5);
  });

  it('without the limit every limited one is a wake-up', () => {
    for (const rule of REPLAYED) {
      const f = form(rule);
      const some = replayWake(f, seriesOf(f), FROM, TO);
      const all = replayWake({ ...f, limit_hours: 0 }, seriesOf(f), FROM, TO);
      expect(all.limited).toEqual([]);
      expect(all.wakes).toEqual([...some.wakes, ...some.limited].sort((a, b) => a.at - b.at));
    }
  });
});

describe('a stop and a restart change nothing (AC 2.4)', () => {
  const cuts = (from: number, to: number, step: number): number[] => {
    // 49 spread over the window on uneven closes, and one on a close a 5m, a 1h and a 4h candle share.
    const n = Math.floor((to - from) / step);
    const spread = Array.from({ length: 49 }, (_, i) => from + Math.floor(((i + 0.37) * n) / 49) * step);
    return [...spread, FROM + 2 * DAY + 4 * HOUR];
  };
  it.each([...REPLAYED, 'price', 'funding_spike'] as const)('%s: 50 cuts, the memory stored as JSON', (rule) => {
    const f = form(rule, rule === 'price' ? { params: { set_price: m5[0].close, percent: 3 } } : {});
    const series = seriesOf(f);
    const [from, to] = windowOf(rule);
    const whole = replayWake(f, series, from, to);
    expect(whole.wakes.length).toBeGreaterThan(0);
    const at = rule === 'funding_spike' ? [...cuts(from, to, HOUR).slice(0, 49), from + 8 * HOUR * 30] : cuts(from, to, M5);
    expect(new Set(at).size).toBe(50);
    expect(at.some((t) => t % (4 * HOUR) === 0)).toBe(true);
    for (const cut of at) {
      const first = replayWake(f, series, from, cut);
      const stored = JSON.parse(JSON.stringify(first.memory)) as WakeMemory;
      const second = replayWake(f, series, cut, to, stored);
      expect([...first.wakes, ...second.wakes]).toEqual(whole.wakes);
      expect([...first.limited, ...second.limited]).toEqual(whole.limited);
      expect(second.memory).toEqual(whole.memory);
      expect(first.looks + second.looks).toBe(whole.looks);
    }
  }, 120_000);
});

describe('nothing after a close can change what was decided at it (AC 2.5)', () => {
  const cutAt = (cs: readonly Candle[], stepMs: number, t: number): Candle[] => cs.filter((c) => c.time + stepMs <= t);
  it.each(REPLAYED)('%s: the series cut after t, and the series with another future', (rule) => {
    const f = form(rule);
    const s = seriesOf(f);
    const chartMs = levels.CHART_MS[f.level_chart as '1h' | '4h'];
    const whole = replayWake(f, s, FROM, TO);
    for (const t of [FROM + DAY + M5, FROM + 2 * DAY + 4 * HOUR, FROM + 3 * DAY + 7 * HOUR + 35 * MIN, TO - HOUR]) {
      const upTo = { wakes: whole.wakes.filter((w) => w.at <= t), limited: whole.limited.filter((w) => w.at <= t), unread: [] };
      const cut = { ...s, candles: cutAt(m5, M5, t), chart: cutAt(s.chart as Candle[], chartMs, t) };
      expect(replayWake(f, cut, FROM, t)).toMatchObject(upTo);
      const wild = (cs: readonly Candle[], stepMs: number): Candle[] =>
        cs.map((c) => (c.time + stepMs <= t ? c : { ...c, open: c.open * 3, high: c.high * 9, low: c.low / 9, close: c.close * 5 }));
      expect(replayWake(f, { ...s, candles: wild(m5, M5), chart: wild(s.chart as Candle[], chartMs) }, FROM, t)).toMatchObject(upTo);
    }
  }, 60_000);

  it('funding_spike: a later settlement changes nothing', () => {
    const [from] = windowOf('funding_spike');
    const t = from + 9 * DAY;
    const r = replayWake(form('funding_spike'), { settlements }, from, t);
    expect(replayWake(form('funding_spike'), { settlements: settlements.filter((s) => s.time <= t) }, from, t)).toEqual(r);
    expect(replayWake(form('funding_spike'), { settlements: settlements.map((s) => (s.time <= t ? s : { ...s, fundingRate: 9 })) }, from, t)).toEqual(r);
  });
});

describe('what is missing from a series is unread, never a quiet stretch', () => {
  const f = form('key_level_broken');
  it('a missing candle: the close itself, and every close that reads it', () => {
    const gone = FROM + DAY;
    const r = replayWake(f, { ...seriesOf(f), candles: m5.filter((c) => c.time !== gone) }, FROM, TO);
    expect(r.looks).toBe((TO - FROM) / M5);
    expect(r.unread[0]).toEqual({ at: gone + M5, input: 'candles', why: 'stale' });
    expect(r.unread).toHaveLength(21);
    expect(r.unread.slice(1).every((u) => u.why === 'gap')).toBe(true);
  });
  it('a missing chart candle', () => {
    const r = replayWake(f, { ...seriesOf(f), chart: h4.filter((c) => c.time !== FROM + DAY) }, FROM, TO);
    expect(r.unread[0]).toEqual({ at: FROM + DAY + 4 * HOUR + M5, input: 'zones', why: 'stale' });
    expect(r.unread.at(-1)).toEqual({ at: TO, input: 'zones', why: 'gap' });
  });
  it('a series that ends early, no series at all, and a rule that needs a trade call', () => {
    const early = replayWake(f, { ...seriesOf(f), candles: m5.slice(0, -3) }, FROM, TO);
    expect(early.unread.map((u) => [u.at, u.why])).toEqual([[TO - 2 * M5, 'stale'], [TO - M5, 'stale'], [TO, 'stale']]);
    const none = replayWake(f, {}, FROM, TO);
    expect(none.unread).toHaveLength(none.looks);
    expect(none.unread[0]).toEqual({ at: FROM + M5, input: 'candles', why: 'missing' });
    const call = replayWake(form('trade_call'), { candles: h1 }, FROM, TO);
    expect(call.looks).toBe((TO - FROM) / HOUR);
    expect(call.unread).toHaveLength(call.looks);
  });
  it('a missing settlement, settlements that stop early, and none at all', () => {
    const [from, to] = windowOf('funding_spike');
    const spike = form('funding_spike');
    const gone = from + 2 * DAY;
    const holed = replayWake(spike, { settlements: settlements.filter((s) => s.time !== gone) }, from, to);
    expect(holed.unread[0]).toEqual({ at: gone + 8 * HOUR, input: 'funding', why: 'gap' });
    const early = replayWake(spike, { settlements: settlements.filter((s) => s.time <= to - 2 * DAY) }, from, to);
    expect(early.unread).toEqual([{ at: to - 2 * DAY + 8 * HOUR, input: 'funding', why: 'stale' }]);
    for (const s of [{}, { settlements: [] }, { settlements: settlements.filter((x) => x.time > to) }]) {
      expect(replayWake(spike, s, from, to).unread).toEqual([{ at: from + 8 * HOUR, input: 'funding', why: 'missing' }]);
    }
  });
});

// ── The script ──────────────────────────────────────────────────────────────────────────────────

const tmp = mkdtempSync(path.join(os.tmpdir(), 'wake-up-replay-'));
afterAll(() => { rmSync(tmp, { recursive: true, force: true }); });

const ymd = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const HISTORY = Date.UTC(2026, 0, 25);
const SMALL: Study = {
  coins: ['BTC', 'SOL'],
  candles: { historyFrom: HISTORY, from: Date.UTC(2026, 1, 3), to: Date.UTC(2026, 1, 9) },
  funding: { historyFrom: Date.UTC(2025, 11, 1), from: Date.UTC(2026, 0, 1), to: Date.UTC(2026, 1, 1) },
};
const CSV_HEADER = 'open_time,open,high,low,close,volume,close_time';

/** An archive in `root` as the venue publishes it: January and December as monthly files, February as daily ones. */
function archive(name: string, tweak: (sym: string, kind: Kind, period: string, rows: string[]) => string[] | null = (_s, _k, _p, rows) => rows): string {
  const root = path.join(tmp, name);
  SMALL.coins.forEach((coin, k) => {
    const sym = symbolOf(coin);
    const put = (kind: Kind, period: string, header: string, rows: string[]): void => {
      const kept = tweak(sym, kind, period, rows);
      if (kept === null) return;
      const file = localPath(root, kind, sym, period);
      mkdirSync(path.dirname(file), { recursive: true });
      const zip = zipSingle(fileName(kind, sym, period).replace('.zip', '.csv'), Buffer.from(`${header}\n${kept.join('\n')}\n`));
      writeFileSync(file, zip);
      writeFileSync(`${file}.CHECKSUM`, `${sha256(zip)}  ${path.basename(file)}\n`);
    };
    const minutes = minutesOf(k);
    const byDay = new Map<string, string[]>();
    for (const c of minutes) {
      const day = ymd(c.time);
      if (!byDay.has(day)) byDay.set(day, []);
      byDay.get(day)!.push([c.time, c.open, c.high, c.low, c.close, c.volume, c.time + MIN - 1].join(','));
    }
    put('klines-1m', '2026-01', CSV_HEADER, [...byDay].filter(([d]) => d < '2026-02').flatMap(([, r]) => r));
    for (const [day, rows] of byDay) put('klines-1m-daily', day, CSV_HEADER, rows);
    const paid = spiky(62 * 3, 23 + k).map((rate, i) => ({ time: SMALL.funding.historyFrom + i * 8 * HOUR, rate }));
    for (const month of ['2025-12', '2026-01']) {
      put('funding', month, 'calc_time,funding_interval_hours,last_funding_rate', paid.filter((c) => ymd(c.time).startsWith(month)).map((c) => `${c.time + 3},8,${c.rate.toFixed(8)}`));
    }
  });
  return root;
}

interface Ran { code: number; out: string[]; verdict: string; result: { rates: Array<{ rule: string; per: string; with_limit: number; without_limit: number }>; unread: number } }
/** What is in the folder is there; what is not was never published. */
const inFolder = (root: string): ReplayDeps['fetchFile'] => async (kind, sym, period) => (existsSync(localPath(root, kind, sym, period)) ? 'cached' : 'absent');
async function run(root: string, argv: string[] = [], more: Partial<ReplayDeps> = {}): Promise<Ran> {
  const out: string[] = [];
  const code = await main({
    study: SMALL, root, argv, log: (l) => out.push(l),
    fetchFile: inFolder(root),
    readTick: async () => 0.01,
    readOther: async () => { throw new Error('not asked for'); },
    ...more,
  });
  const json = out.find((l) => l.startsWith('WAKE_REPLAY_RESULT_JSON='));
  return { code, out, verdict: out.at(-1) as string, result: json ? JSON.parse(json.slice('WAKE_REPLAY_RESULT_JSON='.length)) : { rates: [], unread: -1 } };
}
const minutesOf = (k: number): Candle[] => walk(21 + k, HISTORY, MIN, (SMALL.candles.to - HISTORY) / MIN, { vol: 0.0012 });
/** One synthetic coin's wake-ups, counted from its candles without the script. */
const counted = (rule: string, k: number, from: number, to: number): number => {
  const f = form(rule);
  const m = minutesOf(k);
  return replayWake(f, { candles: grouped(m, 5), chart: grouped(m, f.level_chart === '1h' ? 60 : 240), tick: 0.01 }, from, to).wakes.length;
};
const COUNT_TO = Date.UTC(2026, 1, 8, 14);
/** A targets file that says exactly what a run measured, but for `edit`. */
function targetsFrom(r: Ran, name: string, edit: (t: { rates: any[]; counts: any[] }) => unknown = (t) => t): string {
  const wakes = counted('candle_at_level', 1, COUNT_TO - 3 * DAY, COUNT_TO);
  expect(wakes).toBeGreaterThan(0);
  const file = path.join(tmp, `${name}.json`);
  const text = edit({
    rates: r.result.rates.map(({ rule, per, with_limit, without_limit }) => ({ rule, per, with_limit, ...(per === 'day' ? { without_limit } : {}), lowest: with_limit, highest: with_limit })),
    counts: [{ rule: 'candle_at_level', coin: 'SOL', days: 3, to: '2026-02-08T14:00:00Z', wakes }],
  });
  writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text));
  return file;
}

describe('wake-up-replay: rates from archives, compared with a targets file', () => {
  const clean = archive('clean');
  const INDETERMINATE = 'WAKE_REPLAY_VERDICT=INDETERMINATE';

  it('measures §3\'s coins and windows, and only rules that wake again and again from public data', () => {
    expect(STUDY.coins).toEqual(['BTC', 'ETH', 'SOL', 'XRP', 'DOGE']);
    expect([STUDY.candles.from, STUDY.candles.to].map((t) => new Date(t).toISOString())).toEqual(['2026-06-30T00:00:00.000Z', '2026-12-27T00:00:00.000Z']);
    expect([STUDY.funding.from, STUDY.funding.to].map((t) => new Date(t).toISOString())).toEqual(['2026-01-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z']);
    expect(MEASURED).toEqual(['key_level_broken', 'new_high_low', 'bollinger', 'candle_at_level', 'funding_spike']);
  });

  it('no targets: the rates and INDETERMINATE, and the same bytes again', async () => {
    const a = await run(clean);
    expect([a.verdict, a.code]).toEqual([INDETERMINATE, 3]);
    expect(a.result.unread).toBe(0);
    expect(a.result.rates.map((r) => r.rule)).toEqual(MEASURED);
    for (const r of a.result.rates) {
      expect(r.with_limit).toBeGreaterThan(0);
      expect(r.without_limit).toBeGreaterThanOrEqual(r.with_limit);
    }
    const b = await run(clean);
    expect(b.out.join('\n')).toBe(a.out.join('\n'));
  }, 120_000);

  it('a rate is the mean over the coins of wake-ups ÷ days, counted by the replay itself', async () => {
    const r = await run(clean);
    for (const rule of ['bollinger', 'candle_at_level']) {
      const counts = SMALL.coins.map((_, k) => counted(rule, k, SMALL.candles.from, SMALL.candles.to));
      expect(r.result.rates.find((x) => x.rule === rule)!.with_limit).toBeCloseTo((counts[0] + counts[1]) / 2 / 6, 9);
    }
  }, 120_000);

  it('targets met: PASS. One moved by 6%: FAIL. By 4%: PASS (AC 2.7)', async () => {
    const r = await run(clean);
    const exact = await run(clean, ['--targets', targetsFrom(r, 'exact')]);
    expect([exact.verdict, exact.code]).toEqual(['WAKE_REPLAY_VERDICT=PASS', 0]);
    const moved: Array<[string, (t: any) => void, string]> = [
      ...MEASURED.map((rule, i): [string, (t: any) => void, string] => [`${rule} with the limit`, (t) => { t.rates[i].with_limit *= 1.06; }, 'FAIL']),
      ['a rate without the limit', (t) => { t.rates[2].without_limit /= 1.06; }, 'FAIL'],
      ['a count', (t) => { t.counts[0].wakes *= 1.06; }, 'FAIL'],
      ['4% up', (t) => { for (const x of t.rates) x.with_limit *= 1.04; }, 'PASS'],
      ['4% down', (t) => { for (const x of t.rates) x.with_limit *= 0.96; }, 'PASS'],
      ['the lowest and highest coin, which are only reported', (t) => { for (const x of t.rates) { x.lowest *= 3; x.highest *= 3; } }, 'PASS'],
    ];
    for (const [what, move, want] of moved) {
      const file = targetsFrom(r, 'moved', (t) => { move(t); return t; });
      expect([what, (await run(clean, ['--targets', file])).verdict]).toEqual([what, `WAKE_REPLAY_VERDICT=${want}`]);
    }
  }, 300_000);

  it('a targets file that cannot be used, or leaves one out, is INDETERMINATE and never PASS', async () => {
    const r = await run(clean);
    const bad: Array<[string, (t: any) => unknown]> = [
      ['not JSON', () => '{'],
      ['null', () => 'null'],
      ['no counts', (t) => ({ rates: t.rates })],
      ['an empty list of counts', (t) => ({ ...t, counts: [] })],
      ['a rule left out', (t) => ({ ...t, rates: t.rates.slice(1) })],
      ['a rule left out and a stranger in its place', (t) => ({ ...t, rates: [...t.rates.slice(1), { ...t.rates[1], rule: 'price' }] })],
      ['a rule twice', (t) => ({ ...t, rates: [...t.rates, t.rates[0]] })],
      ['a rule nobody measures', (t) => ({ ...t, rates: [...t.rates, { ...t.rates[0], rule: 'price' }] })],
      ['no rate without the limit', (t) => { delete t.rates[0].without_limit; return t; }],
      ['a rate of zero', (t) => { t.rates[0].with_limit = 0; return t; }],
      ['a coin nobody measures', (t) => { t.counts[0].coin = 'ETH'; return t; }],
    ];
    for (const [what, edit] of bad) {
      const out = await run(clean, ['--targets', targetsFrom(r, 'bad', edit)]);
      expect([what, out.verdict, out.code]).toEqual([what, INDETERMINATE, 3]);
    }
    for (const argv of [['--targets'], ['--targets', path.join(tmp, 'nowhere.json')]]) expect((await run(clean, argv)).verdict).toBe(INDETERMINATE);
    // A count whose days go back before the candles do cannot be counted.
    const early = targetsFrom(r, 'early', (t) => { t.counts[0].to = '2026-01-27T00:00:00Z'; return t; });
    expect((await run(clean, ['--targets', early])).out.some((l) => /cannot verify: \d+ looks unread/.test(l))).toBe(true);
  }, 300_000);

  it('a planted gap, a missing month, a broken checksum, a failed download, no tick: INDETERMINATE against targets it meets (AC 2.6)', async () => {
    const targets = ['--targets', targetsFrom(await run(clean), 'exact')];
    const gapAt = Date.UTC(2026, 1, 6, 9, 30);
    const isSol = (sym: string): boolean => sym === symbolOf('SOL');
    const roots: Array<[string, string, RegExp]> = [
      ['gap', archive('gap', (sym, _k, _p, rows) => (isSol(sym) ? rows.filter((l) => !l.startsWith(`${gapAt},`)) : rows)), /: 1 minutes are in no file, the first at 2026-02-06T09:30/],
      ['month', archive('month', (sym, kind, period, rows) => (isSol(sym) && (period === '2026-01' ? kind === 'klines-1m' : period < '2026-02') ? null : rows)), /: 10080 minutes are in no file/],
      ['funding', archive('funding', (sym, kind, period, rows) => (isSol(sym) && kind === 'funding' && period === '2026-01' ? null : rows)), /no funding file for 2026-01/],
      ['settlement', archive('settlement', (sym, kind, _p, rows) => (isSol(sym) && kind === 'funding' ? rows.filter((l) => !l.startsWith(String(Date.UTC(2026, 0, 9, 8) + 3))) : rows)), /: \d+ looks unread/],
      ['row', archive('row', (sym, kind, _p, rows) => (isSol(sym) && kind === 'funding' ? rows.map((l, i) => (i === 4 ? l.replace(/[^,]*$/, 'n/a') : l)) : rows)), /: 2 funding rows cannot be read/],
    ];
    const swapped = archive('checksum');
    const file = localPath(swapped, 'klines-1m', symbolOf('SOL'), '2026-01');
    writeFileSync(`${file}.CHECKSUM`, `${'0'.repeat(64)}  ${path.basename(file)}\n`);
    roots.push(['checksum', swapped, /2026-01\.zip: differs from its CHECKSUM/]);
    for (const [what, root, why] of roots) {
      const r = await run(root, targets);
      expect([what, r.verdict, r.code]).toEqual([what, INDETERMINATE, 3]);
      expect(r.out.filter((l) => l.startsWith('cannot verify:')).join('\n')).toMatch(why);
    }
    const failed = await run(clean, targets, { fetchFile: async (kind, sym, period) => (period === '2026-02-05' ? 'failed' : inFolder(clean)(kind, sym, period)) });
    expect(failed.out.join('\n')).toMatch(/2026-02-05\.zip: download failed/);
    expect(failed.verdict).toBe(INDETERMINATE);
    expect((await run(clean, targets, { readTick: async () => null })).verdict).toBe(INDETERMINATE);
  }, 300_000);

  it('a day its monthly file lacks is taken from the daily one', async () => {
    const r = await run(clean);
    const patched = await run(archive('patched', (_s, kind, _p, rows) => (kind === 'klines-1m' ? rows.filter((l) => ymd(Number(l.split(',')[0])) !== '2026-01-28') : rows)));
    expect(patched.out).toEqual(r.out);
  }, 120_000);

  it('the other exchanges are reported beside Binance and never move the verdict', async () => {
    // Windows short enough for the small archive are the whole of it here; what is not there says "not read".
    const r = await run(clean);
    const file = targetsFrom(r, 'exact');
    const reads: string[] = [];
    const others = await run(clean, ['--targets', file, '--others'], {
      readOther: async (exchange, coin) => {
        reads.push(`${exchange} ${coin}`);
        if (exchange === 'OKX') throw new Error('the venue is down');
        return { bars: {}, settlements: [], tick: null };
      },
    });
    expect(others.verdict).toBe('WAKE_REPLAY_VERDICT=PASS');
    expect(reads).toEqual(['BYBIT BTC', 'BYBIT SOL', 'OKX BTC', 'BITGET BTC', 'BITGET SOL']);
    expect(others.out.filter((l) => /^ {2}(BYBIT|BITGET) .*: not read \(\d+ looks unread\)$/.test(l))).toHaveLength(2 * MEASURED.length);
    expect(others.out).toContain('  OKX: not read (the venue is down)');
  }, 120_000);

  it('a level chart that opens too late on another exchange is a short history, never a rate', async () => {
    const from = SMALL.candles.to - 30 * DAY;
    const hours = walk(31, from - 4000 * HOUR, HOUR, 4000 + 30 * 24);
    // The level charts open exactly 1,000 candles before the window.
    const whole = { '5m': walk(32, from - DAY, M5, 31 * 288), '1h': hours.slice(3000), '4h': grouped(hours, 4) };
    const okx = async (bars: Partial<Record<keyof typeof whole, Candle[]>>): Promise<Record<string, string>> => {
      const { out } = await run(clean, ['--others'], {
        study: { ...SMALL, coins: ['BTC'] },
        readOther: async (exchange) => {
          if (exchange !== 'OKX') throw new Error('not asked for');
          return { bars, settlements: settled(SMALL.funding.to, 8, spiky(45 * 3, 5)), tick: 0.01 };
        },
      });
      return Object.fromEntries(out.filter((l) => l.startsWith('  OKX ')).map((l) => l.slice(6).split(/ a (?:day|month): /)));
    };
    const rates = await okx(whole);
    expect(Object.keys(rates)).toEqual([...MEASURED]);
    for (const shown of Object.values(rates)) expect(shown).toMatch(/^\d+\.\d{3} · without the limit \d+\.\d{3} · BTC \d+\.\d{3}$/);
    const short = 'short history (BTC)';
    expect(await okx({ ...whole, '4h': whole['4h'].slice(1) })).toEqual({ ...rates, key_level_broken: short, candle_at_level: short });
    expect(await okx({ ...whole, '1h': whole['1h'].slice(1) })).toEqual({ ...rates, new_high_low: short, bollinger: short });
    // One that opens inside the window has unread looks too. No chart at all is not read.
    expect(await okx({ ...whole, '4h': whole['4h'].slice(1100), '1h': [] })).toMatchObject({ key_level_broken: short, bollinger: 'not read (8640 looks unread)' });
  }, 120_000);
});
