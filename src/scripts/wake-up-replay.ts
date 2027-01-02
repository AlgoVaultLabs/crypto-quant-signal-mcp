/**
 * wake-up-replay.ts — WAKE-UP-W1. How often each Wake-Up rule wakes, measured on past candles by the same evaluator
 * that will run live (src/lib/wake-up/replay.ts), and compared with a targets file.
 *
 *   npx tsx src/scripts/wake-up-replay.ts                     the rates; nothing to compare with → INDETERMINATE
 *   npx tsx src/scripts/wake-up-replay.ts --targets FILE      the rates against FILE
 *   npx tsx src/scripts/wake-up-replay.ts … --others          also Bybit, OKX and Bitget beside Binance over the last
 *                                                             30 days of each window: a check of the settings, never a
 *                                                             fit. Reported only; the verdict does not read it.
 *
 * Coins and windows are the research's (`STUDY`). Candles are built from data.binance.vision's 1-minute archives:
 * monthly files, and the daily ones for a month that is not out yet or a day its monthly file lacks. Each file is held
 * against the CHECKSUM it was published with every time it is read. A candle with a minute missing is left out, so it
 * reads as a gap. Files and ticks stay in a cache outside the repository. Once they are there, the same run prints the
 * same bytes; a run that still has to ask an exchange also prints the weight budget's own log lines.
 *
 * The repository is public: FILE and everything this prints hold measured rates and belong in the private vault.
 *
 * Verdict: the last line is exactly `WAKE_REPLAY_VERDICT=PASS|FAIL|INDETERMINATE`, exit 0 / 1 / 3. Anything that could
 * not be read — a file, a checksum, a minute, a tick, one look in any window, the targets — is INDETERMINATE before it
 * is anything else. PASS: every target is there and every rate lies within `TOLERANCE` of it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getAdapter } from '../lib/exchange-adapter.js';
import { runScript } from '../lib/script-lifecycle.js';
import { runAsBatch } from '../lib/upstream-weight-budget.js';
import { CANDLE_BARS, CHART_BARS, CHART_MS, type Chart, type Settlement } from '../lib/wake-up/levels.js';
import { replayWake, type WakeReplay } from '../lib/wake-up/replay.js';
import { parseWakeForm, type WakeExchange, type WakeForm, type WakeRuleId } from '../lib/wake-up/rules.js';
import type { Candle } from '../types.js';
import { localPath, parseFunding, symbolOf, type FundingSeries, type Kind } from './expectancy/bench/bench-archive.js';
import { fetchBybitCoin, loadBybitCoin } from './expectancy/bench/bench-bybit.js';
import { dayRange, fetchOne, monthRange } from './expectancy/bench/bench-fetch.js';
import { aggregate, emptyGrid, finishGrid, noGap, putCsv, sha256, unzipSingle, type Grid } from './regime-diag/archive.js';

const MIN_MS = CHART_MS['1m'];
const DAY_MS = CHART_MS['1d'];

/** What is measured: coins, and for candles and settlements the window [from, to) and how far back the data goes. */
export interface Study {
  coins: readonly string[];
  candles: { historyFrom: number; from: number; to: number };
  funding: { historyFrom: number; from: number; to: number };
}
export const STUDY: Study = {
  coins: ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE'],
  candles: { historyFrom: Date.UTC(2025, 11, 1), from: Date.UTC(2026, 5, 30), to: Date.UTC(2026, 11, 27) },
  funding: { historyFrom: Date.UTC(2025, 11, 1), from: Date.UTC(2026, 0, 1), to: Date.UTC(2026, 11, 1) },
};
/** The rules with a rate: they wake again and again, and public candles and settlements are all they read. */
export const MEASURED: readonly WakeRuleId[] = ['key_level_broken', 'new_high_low', 'bollinger', 'candle_at_level', 'funding_spike'];
const TOLERANCE = 0.05;
const OTHERS: readonly WakeExchange[] = ['BYBIT', 'OKX', 'BITGET'];
const OTHERS_DAYS = 30;

/** One coin on one exchange. */
interface CoinData {
  bars: Partial<Record<Chart, Candle[]>>;
  settlements: Settlement[];
  tick: number | null;
}
type Window = { from: number; to: number };

export interface ReplayDeps {
  study: Study;
  /** The cache folder. */
  root: string;
  argv: readonly string[];
  log: (line: string) => void;
  /** Brings one archive file into the cache. */
  fetchFile: (kind: Kind, sym: string, period: string) => ReturnType<typeof fetchOne>;
  readTick: (exchange: WakeExchange, coin: string) => Promise<number | null>;
  /** The same coin on another exchange: everything the rules need for `candles` and `funding`. */
  readOther: (exchange: WakeExchange, coin: string, windows: { candles: Window; funding: Window }) => Promise<CoinData>;
}

const formOf = (rule: WakeRuleId, coin: string, exchange: WakeExchange, limit = true): WakeForm => {
  const f = parseWakeForm({ rule, coin, exchange, ...(limit ? {} : { limit_hours: 0 }) });
  if (!f.ok) throw new Error(`${rule}: ${f.field} ${f.reason}`);
  return f.form;
};
/** The candles and charts the measured rules read by default. */
const JUDGED: readonly Chart[] = [...new Set(MEASURED.flatMap((r) => formOf(r, 'BTC', 'BINANCE').candle ?? []))];
const LEVELS: readonly Chart[] = [...new Set(MEASURED.flatMap((r) => formOf(r, 'BTC', 'BINANCE').level_chart ?? []))];
const isFunding = (rule: WakeRuleId): boolean => rule === 'funding_spike';
const utc = (ms: number): string => new Date(ms).toISOString();

// ── Reading ─────────────────────────────────────────────────────────────────────────────────────

/** Candles of a 1-minute grid. One with a minute missing is left out. */
function candlesOf(g: Grid, chart: Chart): Candle[] {
  const min = CHART_MS[chart] / MIN_MS;
  const b = aggregate(g, min);
  const out: Candle[] = [];
  for (let k = 0; k < b.nb; k++) {
    if (b.cnt[k] === min) out.push({ time: g.span.t0Ms + k * CHART_MS[chart], open: b.O[k], high: b.H[k], low: b.L[k], close: b.C[k], volume: b.V[k] });
  }
  return out;
}
const allBars = (g: Grid): CoinData['bars'] => Object.fromEntries([...JUDGED, ...LEVELS].map((c) => [c, candlesOf(g, c)]));
const settlementsOf = (f: FundingSeries): Settlement[] => Array.from(f.ms, (time, i) => ({ time, fundingRate: f.rate[i] }));

/** One archive file's text, held against its CHECKSUM; null when the venue has none. What is wrong goes to `problems`. */
async function readFile(deps: ReplayDeps, problems: string[], kind: Kind, sym: string, period: string): Promise<string | null> {
  const got = await deps.fetchFile(kind, sym, period);
  if (got === 'absent') return null;
  const file = localPath(deps.root, kind, sym, period);
  const name = path.basename(file);
  if (got === 'failed') { problems.push(`${name}: download failed`); return null; }
  const zip = fs.readFileSync(file);
  if (fs.readFileSync(`${file}.CHECKSUM`, 'utf8').slice(0, 64) !== sha256(zip)) { problems.push(`${name}: differs from its CHECKSUM`); return null; }
  return unzipSingle(zip).toString('latin1');
}

/** A coin's 1-minute grid from the archives. */
async function readMinutes(deps: ReplayDeps, problems: string[], sym: string): Promise<Grid> {
  const { historyFrom, to } = deps.study.candles;
  const grid = emptyGrid({ t0Ms: historyFrom, n: (to - historyFrom) / MIN_MS });
  for (const month of monthRange(utc(historyFrom).slice(0, 7), utc(to - 1).slice(0, 7))) {
    const text = await readFile(deps, problems, 'klines-1m', sym, month);
    if (text !== null) putCsv(grid, text);
  }
  finishGrid(grid);
  for (const day of dayRange(utc(historyFrom).slice(0, 10), utc(to - 1).slice(0, 10))) {
    const i = (Date.parse(`${day}T00:00:00Z`) - historyFrom) / MIN_MS;
    if (noGap(grid, i, i + DAY_MS / MIN_MS)) continue;
    const text = await readFile(deps, problems, 'klines-1m-daily', sym, day);
    if (text !== null) putCsv(grid, text);
  }
  finishGrid(grid);
  const missing = grid.miss[grid.span.n];
  if (missing > 0) problems.push(`${sym}: ${missing} minutes are in no file, the first at ${utc(historyFrom + grid.has.indexOf(0) * MIN_MS)}`);
  return grid;
}

async function readFunding(deps: ReplayDeps, problems: string[], sym: string): Promise<Settlement[]> {
  const { historyFrom, to } = deps.study.funding;
  const texts: string[] = [];
  for (const month of monthRange(utc(historyFrom).slice(0, 7), utc(to - 1).slice(0, 7))) {
    const text = await readFile(deps, problems, 'funding', sym, month);
    if (text === null) problems.push(`${sym}: no funding file for ${month}`);
    else texts.push(text);
  }
  const f = parseFunding(texts);
  if (f.rejected > 0) problems.push(`${sym}: ${f.rejected} funding rows cannot be read`);
  return settlementsOf(f);
}

async function readBinance(deps: ReplayDeps, problems: string[], coin: string): Promise<CoinData> {
  const sym = symbolOf(coin);
  const grid = await readMinutes(deps, problems, sym);
  const settlements = await readFunding(deps, problems, sym);
  const tick = await deps.readTick('BINANCE', coin);
  if (tick === null) problems.push(`${sym}: no price tick`);
  return { bars: allBars(grid), settlements, tick };
}

// ── Measuring ───────────────────────────────────────────────────────────────────────────────────

/** Looks with their close in (from, to]; a settlement window keeps the one at `from` and leaves the one at `to`. */
function replay(rule: WakeRuleId, coin: string, exchange: WakeExchange, d: CoinData, w: Window, limit = true): WakeReplay {
  const form = formOf(rule, coin, exchange, limit);
  const edge = isFunding(rule) ? 1 : 0;
  return replayWake(form, {
    candles: d.bars[form.candle as Chart], chart: d.bars[form.level_chart as Chart], tick: d.tick, settlements: d.settlements,
  }, w.from - edge, w.to - edge);
}

interface Measured {
  rule: WakeRuleId;
  per: 'day' | 'month';
  /** Means over the coins. */
  with_limit: number;
  without_limit: number;
  /** With the limit. */
  coins: Array<{ coin: string; rate: number }>;
  unread: number;
}

function measure(rule: WakeRuleId, exchange: WakeExchange, data: ReadonlyMap<string, CoinData>, w: Window): Measured {
  const per = isFunding(rule) ? 'month' : 'day';
  const units = per === 'day' ? (w.to - w.from) / DAY_MS : monthRange(utc(w.from).slice(0, 7), utc(w.to - 1).slice(0, 7)).length;
  const runs = [...data].map(([coin, d]) => ({ coin, on: replay(rule, coin, exchange, d, w), off: replay(rule, coin, exchange, d, w, false) }));
  const mean = (xs: number[]): number => xs.reduce((a, x) => a + x, 0) / xs.length / units;
  return {
    rule, per,
    with_limit: mean(runs.map((r) => r.on.wakes.length)),
    without_limit: mean(runs.map((r) => r.off.wakes.length)),
    coins: runs.map((r) => ({ coin: r.coin, rate: r.on.wakes.length / units })),
    unread: runs.reduce((a, r) => a + r.on.unread.length, 0),
  };
}

// ── Targets ─────────────────────────────────────────────────────────────────────────────────────

interface Targets {
  rates: Array<{ rule: WakeRuleId; per: 'day' | 'month'; with_limit: number; without_limit?: number; lowest: number; highest: number }>;
  /** How often one coin's rule woke, with the limit, in the `days` up to `to`. */
  counts: Array<{ rule: WakeRuleId; coin: string; days: number; to: string; wakes: number }>;
}

/** The targets in a file, or why it cannot be used. One left out is a rate nobody checked, so all must be there. */
function readTargets(file: string, study: Study): Targets | string {
  let raw: Partial<Targets>;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Targets>; } catch (e) { return `cannot be read: ${(e as Error).message}`; }
  const { rates, counts } = raw ?? {};
  if (!Array.isArray(rates) || !Array.isArray(counts)) return 'has no `rates` or no `counts`';
  const positive = (...xs: unknown[]): boolean => xs.every((x) => typeof x === 'number' && Number.isFinite(x) && x > 0);
  for (const rule of MEASURED) {
    const t = rates.filter((r) => r?.rule === rule);
    if (t.length !== 1) return `has ${t.length} rates for ${rule}`;
    const wanted = isFunding(rule) ? [] : [t[0].without_limit];
    if (t[0].per !== (isFunding(rule) ? 'month' : 'day') || !positive(t[0].with_limit, t[0].lowest, t[0].highest, ...wanted)) return `has no usable rate for ${rule}`;
  }
  if (rates.length !== MEASURED.length) return 'has a rate for a rule that is not measured';
  if (counts.length === 0) return 'has no count';
  for (const c of counts) {
    if (!MEASURED.includes(c?.rule) || isFunding(c.rule) || !study.coins.includes(c.coin) || !positive(c.days, c.wakes) || !Number.isFinite(Date.parse(c.to))) return 'has a count that cannot be used';
  }
  return raw as Targets;
}

const near = (measured: number, target: number): boolean => Math.abs(measured / target - 1) <= TOLERANCE + 1e-9;

// ── The run ─────────────────────────────────────────────────────────────────────────────────────

const show = (x: number): string => x.toFixed(3);

export async function main(deps: ReplayDeps): Promise<number> {
  const { study, argv, log } = deps;
  const at = argv.indexOf('--targets');
  const targets = at < 0 ? 'no --targets' : argv[at + 1] === undefined ? '--targets needs a file' : readTargets(argv[at + 1], study);
  const problems: string[] = [];
  const data = new Map<string, CoinData>();
  for (const coin of study.coins) data.set(coin, await readBinance(deps, problems, coin));

  const windowOf = (rule: WakeRuleId): Window => (isFunding(rule) ? study.funding : study.candles);
  const rates = MEASURED.map((rule) => measure(rule, 'BINANCE', data, windowOf(rule)));
  let unread = rates.reduce((a, r) => a + r.unread, 0);
  let off = 0;
  const against = (measured: number, target: number): string => {
    const ok = near(measured, target);
    if (!ok) off++;
    return `${show(measured)} against ${target} (${((measured / target - 1) * 100).toFixed(1)}%) ${ok ? 'ok' : 'OFF'}`;
  };

  log(`Binance · candles ${utc(study.candles.from)} to ${utc(study.candles.to)} · settlements ${utc(study.funding.from)} to ${utc(study.funding.to)}`);
  for (const r of rates) {
    const t = typeof targets === 'string' ? undefined : targets.rates.find((x) => x.rule === r.rule);
    const order = [...r.coins].sort((a, b) => a.rate - b.rate);
    const [low, high] = [order[0], order[order.length - 1]];
    log(`${r.rule} a ${r.per}: ${t ? against(r.with_limit, t.with_limit) : show(r.with_limit)}`
      + ` · without the limit ${t?.without_limit !== undefined ? against(r.without_limit, t.without_limit) : show(r.without_limit)}`
      + ` · lowest ${show(low.rate)} ${low.coin}${t ? ` (${t.lowest})` : ''} · highest ${show(high.rate)} ${high.coin}${t ? ` (${t.highest})` : ''}`
      + ` · ${r.coins.map((c) => `${c.coin} ${show(c.rate)}`).join(' ')}`);
  }
  for (const c of typeof targets === 'string' ? [] : targets.counts) {
    const to = Date.parse(c.to);
    const r = replay(c.rule, c.coin, 'BINANCE', data.get(c.coin) as CoinData, { from: to - c.days * DAY_MS, to });
    unread += r.unread.length;
    log(`${c.rule} on ${c.coin}, ${c.days} days to ${utc(to)}: ${against(r.wakes.length, c.wakes)}`);
  }
  if (argv.includes('--others')) await compareOthers(deps, data);

  for (const p of problems) log(`cannot verify: ${p}`);
  if (unread > 0) log(`cannot verify: ${unread} looks unread`);
  if (typeof targets === 'string') log(`cannot verify: targets: ${targets}`);
  const verdict = problems.length > 0 || unread > 0 || typeof targets === 'string' ? 'INDETERMINATE' : off > 0 ? 'FAIL' : 'PASS';
  log(`WAKE_REPLAY_RESULT_JSON=${JSON.stringify({ rates, unread, off, problems: problems.length })}`);
  log(`WAKE_REPLAY_VERDICT=${verdict}`);
  return { PASS: 0, FAIL: 1, INDETERMINATE: 3 }[verdict];
}

/**
 * The coins whose level chart opens too late for the first look to read all the candles a level is read from. Levels
 * drawn from fewer are other levels, so their rate is not the setting's.
 */
function shortHistory(rule: WakeRuleId, data: ReadonlyMap<string, CoinData>, from: number): string[] {
  return [...data].filter(([coin, d]) => {
    const chart = formOf(rule, coin, 'BINANCE').level_chart;
    const opens = chart === null ? undefined : d.bars[chart]?.[0]?.time;
    return opens !== undefined && opens > from - CHART_BARS * CHART_MS[chart as Chart];
  }).map(([coin]) => coin);
}

/** The same coins and settings on the other exchanges, beside Binance over the same days. */
async function compareOthers(deps: ReplayDeps, binance: ReadonlyMap<string, CoinData>): Promise<void> {
  const last = (w: Window): Window => ({ from: w.to - OTHERS_DAYS * DAY_MS, to: w.to });
  const windows = { candles: last(deps.study.candles), funding: last(deps.study.funding) };
  const windowOf = (rule: WakeRuleId): Window => (isFunding(rule) ? windows.funding : windows.candles);
  deps.log(`The last ${OTHERS_DAYS} days of each window, a check and never a fit:`);
  const line = (exchange: WakeExchange, rule: WakeRuleId, data: ReadonlyMap<string, CoinData>): void => {
    const m = measure(rule, exchange, data, windowOf(rule));
    const short = shortHistory(rule, data, windows.candles.from);
    deps.log(`  ${exchange} ${rule} a ${m.per}: ${short.length > 0
      ? `short history (${short.join(', ')})`
      : m.unread > 0
        ? `not read (${m.unread} looks unread)`
        : `${show(m.with_limit)} · without the limit ${show(m.without_limit)} · ${m.coins.map((c) => `${c.coin} ${show(c.rate)}`).join(' ')}`}`);
  };
  for (const rule of MEASURED) line('BINANCE', rule, binance);
  for (const exchange of OTHERS) {
    try {
      const data = new Map<string, CoinData>();
      for (const coin of deps.study.coins) data.set(coin, await deps.readOther(exchange, coin, windows));
      for (const rule of MEASURED) line(exchange, rule, data);
    } catch (e) {
      deps.log(`  ${exchange}: not read (${e instanceof Error ? e.message : String(e)})`);
    }
  }
}

// ── The live reads ──────────────────────────────────────────────────────────────────────────────

/** Every candle that opens in [from, to), page by page. */
async function readCandles(exchange: WakeExchange, coin: string, chart: Chart, from: number, to: number): Promise<Candle[]> {
  const out: Candle[] = [];
  for (let next = from; next < to;) {
    const page = (await getAdapter(exchange).getCandles(coin, chart, next, undefined, to - 1, { utcBars: true })).filter((c) => c.time >= next && c.time < to);
    if (page.length === 0) break; // what is missing reads as unread
    out.push(...page.map(({ time, open, high, low, close, volume }) => ({ time, open, high, low, close, volume })));
    next = page[page.length - 1].time + CHART_MS[chart];
  }
  return out;
}

/** Ticks are read once and kept with the time of the read, so a later run judges by the same ones. */
function tickReader(root: string): ReplayDeps['readTick'] {
  const file = path.join(root, 'ticks.json');
  return async (exchange, coin) => {
    const saved = (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}) as Record<string, { tick: number; read_at: string }>;
    const key = `${exchange} ${coin}`;
    if (saved[key]) return saved[key].tick;
    const tick = await batch(async () => (await getAdapter(exchange).getPriceTick?.(coin)) ?? null);
    if (tick !== null) fs.writeFileSync(file, `${JSON.stringify({ ...saved, [key]: { tick, read_at: utc(Date.now()) } }, null, 1)}\n`);
    return tick;
  };
}

const batch = <T>(read: () => Promise<T>): Promise<T> => runAsBatch(read, 'wake-up-replay');

function liveDeps(): { deps: ReplayDeps; close: () => void } {
  const root = path.join(os.homedir(), '.cache', 'algovault', 'wake-up-replay');
  fs.mkdirSync(root, { recursive: true });
  // What a run found unpublished is asked for again by the next one: a monthly file appears days after its month.
  const absent = new Set<string>();
  const absentLog = fs.createWriteStream(path.join(root, 'absent.txt'));
  const readTick = tickReader(root);
  const deps: ReplayDeps = {
    study: STUDY, root, argv: process.argv, log: (line) => console.log(line), readTick,
    fetchFile: (kind, sym, period) => fetchOne(root, kind, sym, period, absent, absentLog),
    readOther: async (exchange, coin, { candles, funding }) => {
      const chartsFrom = candles.from - CHART_BARS * Math.max(...LEVELS.map((c) => CHART_MS[c]));
      const tick = await readTick(exchange, coin);
      if (exchange === 'BYBIT') {
        await fetchBybitCoin(coin, chartsFrom, candles.to, root);
        const d = loadBybitCoin(coin, candles.to, root);
        if (d === null) throw new Error(`no ${coin} candles`);
        return { bars: allBars(d.grid), settlements: settlementsOf(d.funding), tick };
      }
      return batch(async () => {
        const bars: CoinData['bars'] = {};
        for (const c of JUDGED) bars[c] = await readCandles(exchange, coin, c, candles.from - CANDLE_BARS * CHART_MS[c], candles.to);
        for (const c of LEVELS) bars[c] = await readCandles(exchange, coin, c, candles.from - CHART_BARS * CHART_MS[c], candles.to);
        // Far enough back for the first settlement's average and its own.
        const settled = await getAdapter(exchange).getFundingHistory(coin, funding.from - 10 * DAY_MS, { strict: true });
        return { bars, settlements: settled.map(({ time, fundingRate }) => ({ time, fundingRate })).sort((a, b) => a.time - b.time), tick };
      });
    },
  };
  return { deps, close: () => absentLog.end() };
}

if (require.main === module) {
  // runScript flushes stdout before it exits, so the last line survives a pipe, and exits with the returned code.
  void runScript('wake-up-replay', async () => {
    const { deps, close } = liveDeps();
    try {
      return await main(deps);
    } catch (e) {
      console.log(`cannot verify: ${e instanceof Error ? e.message : String(e)}`);
      console.log('WAKE_REPLAY_VERDICT=INDETERMINATE');
      return 3;
    } finally {
      close();
    }
  });
}
