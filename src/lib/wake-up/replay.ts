/**
 * replay.ts — WAKE-UP-W1. One Wake-Up run over a past series: every close in order, handed to `evaluateWake`.
 *
 * It has no rule of its own. It decides only which closes to look at and which part of the series was known at each,
 * and keeps the answers. So a rate measured here is the rate the live evaluator gives.
 *
 * A look is made at every close the clock had, not at every candle the series holds: a candle that is missing is an
 * `unread` look, never a quiet one. Settlements keep no fixed clock, so they are looked at where they are, and a wait
 * that no exchange on offer has is one more look, which finds nothing to read.
 *
 * PURE. Series are ascending by time and hold closed candles and settled rates only. Whatever in them is later than
 * the close being judged is never handed on.
 */
import type { Candle } from '../../types.js';
import {
  CANDLE_BARS, CHART_BARS, CHART_MS, FUNDING_MAX_HOURS, hourOf, lastChartClose, readBands, readCandles, readFunding, readSwings, readZones,
  type Chart, type Settlement,
} from './levels.js';
import {
  WAKE_RULES, evaluateWake, newWakeMemory,
  type WakeForm, type WakeInput, type WakeInputs, type WakeMemory, type WakeRuleRow, type WakeUnread, type WakeUp,
} from './rules.js';

const HOUR_MS = CHART_MS['1h'];
const DAY_MS = CHART_MS['1d'];

/** What a form is replayed over. A part its rule does not read can be left out. */
export interface WakeSeries {
  /** Candles of the form's `candle`. */
  candles?: readonly Candle[];
  /** Candles of the form's `level_chart`. */
  chart?: readonly Candle[];
  /** The coin's price tick on the exchange; null when it gives none. */
  tick?: number | null;
  settlements?: readonly Settlement[];
}

export interface WakeReplay {
  /** How many closes or settlements were looked at. */
  looks: number;
  wakes: WakeUp[];
  limited: WakeUp[];
  unread: Array<{ at: number } & WakeUnread>;
  /** The memory after the last look: hand it back to go on from there. */
  memory: WakeMemory;
}

/** Every look with `fromMs` < its close ≤ `toMs`. */
export function replayWake(form: WakeForm, series: WakeSeries, fromMs: number, toMs: number, memory: WakeMemory = newWakeMemory()): WakeReplay {
  const row = WAKE_RULES.find((r) => r.id === form.rule) as WakeRuleRow;
  const read = reader(row, form, series);
  const looks = row.looks === 'candle' ? closes(CHART_MS[form.candle as Chart], fromMs, toMs) : settlementHours(series.settlements ?? [], fromMs, toMs);
  const out: WakeReplay = { looks: looks.length, wakes: [], limited: [], unread: [], memory };
  for (const at of looks) {
    const answer = evaluateWake(form, out.memory, read(at));
    out.memory = answer.memory;
    if (answer.result === 'wake') out.wakes.push(answer.wake);
    else if (answer.result === 'limited') out.limited.push(answer.wake);
    else if (answer.result === 'unread') out.unread.push({ at, input: answer.input, why: answer.why });
  }
  return out;
}

function closes(stepMs: number, fromMs: number, toMs: number): number[] {
  const out: number[] = [];
  for (let at = (Math.floor(fromMs / stepMs) + 1) * stepMs; at <= toMs; at += stepMs) out.push(at);
  return out;
}

function settlementHours(settlements: readonly Settlement[], fromMs: number, toMs: number): number[] {
  const out = settlements.map((s) => hourOf(s.time)).filter((at) => at > fromMs && at <= toMs);
  const due = (out.at(-1) ?? fromMs) + FUNDING_MAX_HOURS * HOUR_MS;
  return due < toMs ? [...out, due] : out;
}

/** How many of `xs`, ascending, have `end(x)` ≤ t. */
function countUntil<T>(xs: readonly T[], end: (x: T) => number, t: number): number {
  let lo = 0;
  let hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (end(xs[mid]) <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The `take` candles of `candles` that had closed last at `t`. */
function closedBy(candles: readonly Candle[], stepMs: number, t: number, take: number): readonly Candle[] {
  const n = countUntil(candles, (c) => c.time + stepMs, t);
  return candles.slice(Math.max(0, n - take), n);
}

/** What the rule reads at a close. Levels are worked out once per chart candle. */
function reader(row: WakeRuleRow, form: WakeForm, series: WakeSeries): (at: number) => WakeInputs {
  const { candles = [], chart = [], tick = null, settlements = [] } = series;
  const chartMs = CHART_MS[form.level_chart as Chart];
  const perChartCandle = <T>(draw: (bars: readonly Candle[]) => T): ((at: number) => T) => {
    let drawn: { asOf: number; levels: T } | null = null;
    return (at) => {
      const asOf = lastChartClose(at, chartMs);
      if (drawn?.asOf !== asOf) drawn = { asOf, levels: draw(closedBy(chart, chartMs, asOf, CHART_BARS)) };
      return drawn.levels;
    };
  };
  const reads: { [K in WakeInput]: (at: number) => WakeInputs[K] } = {
    candles: (at) => { const stepMs = CHART_MS[form.candle as Chart]; return readCandles(closedBy(candles, stepMs, at, CANDLE_BARS), stepMs); },
    zones: perChartCandle((bars) => readZones(bars, chartMs, tick)),
    swings: perChartCandle((bars) => readSwings(bars, chartMs)),
    bands: perChartCandle((bars) => readBands(bars, chartMs)),
    // The days an average goes back from the settlement before this one, and a day more to date the oldest.
    funding: (at) => {
      const from = at - ((form.params.days ?? 0) + 1) * DAY_MS;
      const known = settlements.slice(0, countUntil(settlements, (s) => hourOf(s.time), at));
      return readFunding(known.filter((s) => hourOf(s.time) >= from));
    },
    // No series holds past trade calls.
    call: () => undefined,
  };
  return (at) => Object.fromEntries([['at', at], ...row.reads.map((input) => [input, reads[input](at)])]) as unknown as WakeInputs;
}
