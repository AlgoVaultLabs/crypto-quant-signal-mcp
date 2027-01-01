/**
 * rules.ts — WAKE-UP-W1. The Wake-Up rules: ONE table, ONE form, ONE evaluator.
 *
 * A Wake-Up tells somebody, once, that something they named has happened on a coin. Every kind of Wake-Up is a row of
 * `WAKE_RULES`: when it is looked at, the candle and level chart it uses unless told otherwise, the parameters a user
 * may set, the inputs it reads, and its judge. A new alert is a new row.
 *
 *   form     one plain object for every rule. `parseWakeForm` fills in the defaults and refuses, by field and reason,
 *            whatever the table does not offer.
 *   memory   one plain JSON object per Wake-Up and coin: what was sent last, which zones and swings are used, where
 *            the last close stood against the bands, and whether the rule has switched itself off. It belongs to the
 *            form it was built with: a changed form starts with `newWakeMemory()`.
 *   answer   `wake` · `quiet` · `limited` (it happened inside the limit: skipped for good, its zone or swing used up)
 *            · `unread` (an input was missing, short, broken, stale or from the future: nothing was judged and the
 *            memory is as it was) — each with the memory to keep.
 *
 * The evaluator is the ONLY place a rule compares, so a live wake-up and a replayed one can never disagree.
 *
 * Time: `at` is the close of the judged candle, or the hour of the judged settlement. A level counts only when it was
 * known before that close (`lastChartClose`). The limit runs from the close of the last wake-up sent, not from the
 * minute it reached anyone.
 *
 * It fetches nothing, knows no chat and no key, and writes no sentence: refusals and reasons are codes.
 *
 * PURE: same arguments, same answer. The memory passed in is never written to.
 */
import {
  CHART_BARS, CHART_MS, atLeast, averageBefore, candleShapes, lastChartClose,
  type BandsRead, type CandleRead, type Chart, type FundingRead, type Read, type SwingsRead, type Unreadable, type ZoneLevel, type ZonesRead,
} from './levels.js';

const HOUR_MS = CHART_MS['1h'];

// ── What is on offer ────────────────────────────────────────────────────────────────────────────

export const WAKE_EXCHANGES = Object.freeze(['BINANCE', 'BYBIT', 'OKX', 'BITGET'] as const);
export type WakeExchange = (typeof WAKE_EXCHANGES)[number];
/** The candles a rule can be looked at on. */
export const WAKE_CANDLES: readonly Chart[] = Object.freeze(Object.keys(CHART_MS) as Chart[]);
/** The charts levels can come from: what `get_support_resistance_zones` draws. */
export const WAKE_LEVEL_CHARTS = Object.freeze(['15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d'] as const);
export type LevelChart = (typeof WAKE_LEVEL_CHARTS)[number];

const DEFAULT_RULE = 'key_level_broken';
const DEFAULT_LIMIT_HOURS = 4;
/** No limit, up to one wake-up a week. */
const LIMIT_HOURS = { min: 0, max: 168 };

// ── What a rule reads, remembers and says ───────────────────────────────────────────────────────

/** The trade call for the closed candle, as the server answered it. */
export type CallRead = Read<{ side: 'BUY' | 'SELL' | 'HOLD'; confidence: number }>;

interface Inputs {
  candles: CandleRead;
  zones: ZonesRead;
  swings: SwingsRead;
  bands: BandsRead;
  funding: FundingRead;
  call: CallRead;
}
export type WakeInput = keyof Inputs;
/** One look: the close being judged and what was read for it. */
export type WakeInputs = { at: number } & { [K in WakeInput]?: Inputs[K] };

export interface WakeMemory {
  /** The close judged last; an earlier or equal one is never judged again. */
  looked: number | null;
  /** The close of the last wake-up sent. */
  sent: number | null;
  /** The last call sent; null before the first one and after a HOLD. */
  call: { side: 'BUY' | 'SELL'; confidence: number } | null;
  /** Used zones, each with the open time of the newest candle that formed it. */
  zones: Record<string, number>;
  /** The newest used swing on each side. A later look never finds an older one, so one per side is enough. */
  swings: { high: number | null; low: number | null };
  /** Where the close judged last stood against the bands. */
  band: 'above' | 'below' | null;
  /** The rule has switched itself off. */
  off: boolean;
}

export const newWakeMemory = (): WakeMemory =>
  ({ looked: null, sent: null, call: null, zones: {}, swings: { high: null, low: null }, band: null, off: false });

/** What the close was judged against. */
export type WakeLevel =
  | { kind: 'zone'; low: number; high: number; tests_30: number }
  | { kind: 'swing'; price: number; at: number }
  | { kind: 'band'; price: number }
  | { kind: 'price'; price: number }
  /** Rates per hour; no average when the rule compares with a fixed rate. */
  | { kind: 'funding'; rate: number; average: number | null };

export type WakeReason =
  | 'first_call' | 'other_side' | 'back_after_hold' | 'confidence_moved'
  | 'resistance_broken' | 'support_broken'
  | 'price_reached' | 'percent_reached'
  | 'swing_high_broken' | 'swing_low_broken'
  | 'above_upper_band' | 'below_lower_band'
  | 'funding_above_average' | 'funding_above_rate'
  | 'bullish_engulfing' | 'hammer' | 'bearish_engulfing' | 'shooting_star';

interface Hit {
  reason: WakeReason;
  side: 'up' | 'down' | 'BUY' | 'SELL';
  level: WakeLevel | null;
}
export interface WakeUp extends Hit {
  rule: WakeRuleId;
  at: number;
  /** The judged candle's close and its volume ÷ the mean of the 20 candles before it; null when no candle was read. */
  close: number | null;
  volume_vs_20: number | null;
}
export type WakeUnread = { input: WakeInput; why: Unreadable | 'stale' | 'ahead' };
export type WakeAnswer =
  | { result: 'wake' | 'limited'; wake: WakeUp; memory: WakeMemory }
  | { result: 'quiet'; memory: WakeMemory }
  | ({ result: 'unread'; memory: WakeMemory } & WakeUnread);

/** What a judge finds: a hit or none, and what changes in the memory either way; or an input too thin to judge. */
type Found = { hit: Hit | null; memory?: Partial<WakeMemory> } | WakeUnread;
type Look<I extends WakeInput> = { form: WakeForm; memory: WakeMemory } & { [K in I]: Extract<Inputs[K], { ok: true }> };

// ── The table ───────────────────────────────────────────────────────────────────────────────────

interface WakeParam {
  readonly above?: number;
  readonly max?: number;
  readonly choices?: readonly number[];
  /** Used when no parameter of its `pick_one` group is given. */
  readonly default?: number;
}

interface Row<I extends WakeInput> {
  id: string;
  /** A candle close, or a funding settlement. */
  looks: 'candle' | 'settlement';
  /** The candle it is looked at on unless the user says otherwise; null at settlements. */
  candle: Chart | null;
  /** The chart its levels come from unless the user says otherwise; null for a rule without levels. */
  level_chart: LevelChart | null;
  /** Whether the limit (once in 4 hours unless changed) applies. */
  limited: boolean;
  params: Readonly<Record<string, WakeParam>>;
  /** Parameters of which exactly one is used. Every other parameter must be given. */
  pick_one: readonly string[];
  reads: readonly I[];
  judge: (look: Look<I>) => Found;
}
export type WakeRuleRow = Readonly<Row<WakeInput>>;

/** Freezes a row, and ties its judge to the inputs it declares: reading another one does not compile. */
function rule<const Id extends string, I extends WakeInput>(row: Row<I> & { id: Id }): WakeRuleRow & { readonly id: Id } {
  const params = Object.fromEntries(Object.entries(row.params).map(([k, p]) => [k, Object.freeze({ ...p })]));
  return Object.freeze({
    ...row, params: Object.freeze(params), pick_one: Object.freeze([...row.pick_one]), reads: Object.freeze([...row.reads]),
  }) as unknown as WakeRuleRow & { readonly id: Id };
}

const quiet = (memory?: Partial<WakeMemory>): Found => ({ hit: null, memory });
const zoneLevel = (z: ZoneLevel): WakeLevel => ({ kind: 'zone', low: z.low, high: z.high, tests_30: z.tests_30 });

/** News from this many points of confidence away from the last call sent. */
const CONFIDENCE_POINTS = 10;
/** A funding spike is this many times its average. */
const FUNDING_TIMES = 2;

const RULES = [
  rule({
    id: 'trade_call', looks: 'candle', candle: '1h', level_chart: null, limited: false, params: {}, pick_one: [], reads: ['call'],
    judge: ({ call: { side, confidence }, memory }) => {
      if (!['BUY', 'SELL', 'HOLD'].includes(side) || !(confidence >= 0 && confidence <= 100)) return { input: 'call', why: 'bad_value' };
      if (side === 'HOLD') return quiet({ call: null });
      const last = memory.call;
      const reason = last === null ? (memory.sent === null ? 'first_call' : 'back_after_hold')
        : last.side !== side ? 'other_side'
        : atLeast(Math.abs(confidence - last.confidence), CONFIDENCE_POINTS) ? 'confidence_moved'
        : null;
      return reason === null ? quiet() : { hit: { reason, side, level: null }, memory: { call: { side, confidence } } };
    },
  }),
  rule({
    id: DEFAULT_RULE, looks: 'candle', candle: '5m', level_chart: '4h', limited: true, params: {}, pick_one: [], reads: ['candles', 'zones'],
    judge: ({ candles: { candle }, zones, form, memory }) => {
      const used = stillUsed(memory.zones, zones, CHART_MS[form.level_chart as Chart]);
      const up = zones.resistance !== null && candle.close > zones.resistance.high;
      const down = zones.support !== null && candle.close < zones.support.low;
      const zone = up ? zones.resistance : down ? zones.support : null;
      if (zone === null || zone.id in used) return quiet({ zones: used });
      return {
        hit: { reason: up ? 'resistance_broken' : 'support_broken', side: up ? 'up' : 'down', level: zoneLevel(zone) },
        memory: { zones: { ...used, [zone.id]: zone.newest } },
      };
    },
  }),
  rule({
    id: 'price', looks: 'candle', candle: '5m', level_chart: null, limited: true, reads: ['candles'],
    // `price`: wakes at it. `percent`: wakes that far from `set_price`, the price when the alert was set.
    params: { set_price: { above: 0 }, price: { above: 0 }, percent: { above: 0, max: 1000 } }, pick_one: ['price', 'percent'],
    judge: ({ candles: { candle }, form: { params } }) => {
      const { set_price, price, percent } = params;
      const reached = price !== undefined
        ? (price > set_price ? candle.close >= price : candle.close <= price)
        : atLeast((Math.abs(candle.close - set_price) / set_price) * 100, percent);
      if (!reached) return quiet();
      return {
        hit: {
          reason: price !== undefined ? 'price_reached' : 'percent_reached',
          side: candle.close > set_price ? 'up' : 'down',
          level: { kind: 'price', price: price ?? set_price },
        },
        memory: { off: true },
      };
    },
  }),
  rule({
    id: 'new_high_low', looks: 'candle', candle: '5m', level_chart: '1h', limited: true, params: {}, pick_one: [], reads: ['candles', 'swings'],
    judge: ({ candles: { candle }, swings: { high, low }, memory: { swings: used } }) => {
      if (candle.close > high.price && (used.high === null || high.at > used.high)) {
        return { hit: { reason: 'swing_high_broken', side: 'up', level: { kind: 'swing', ...high } }, memory: { swings: { ...used, high: high.at } } };
      }
      if (candle.close < low.price && (used.low === null || low.at > used.low)) {
        return { hit: { reason: 'swing_low_broken', side: 'down', level: { kind: 'swing', ...low } }, memory: { swings: { ...used, low: low.at } } };
      }
      return quiet();
    },
  }),
  rule({
    id: 'bollinger', looks: 'candle', candle: '5m', level_chart: '1h', limited: true, params: {}, pick_one: [], reads: ['candles', 'bands'],
    judge: ({ candles: { candle, previous }, bands, memory }) => {
      const sideOf = (close: number): WakeMemory['band'] => (close > bands.upper ? 'above' : close < bands.lower ? 'below' : null);
      const now = sideOf(candle.close);
      // The close before keeps the bands it was judged by. When it was not judged (a first look, or a look missed),
      // the bands in hand say where it stood.
      const before = memory.looked === candle.time ? memory.band : sideOf(previous.close);
      if (now === null || now === before) return quiet({ band: now });
      const up = now === 'above';
      return {
        hit: { reason: up ? 'above_upper_band' : 'below_lower_band', side: up ? 'up' : 'down', level: { kind: 'band', price: up ? bands.upper : bands.lower } },
        memory: { band: now },
      };
    },
  }),
  rule({
    id: 'funding_spike', looks: 'settlement', candle: null, level_chart: null, limited: true, reads: ['funding'],
    // `days`: against the average of the past that many days. `rate_per_hour`: a fixed rate, as a fraction per hour.
    params: { days: { choices: [3, 7, 30], default: 7 }, rate_per_hour: { above: 0, max: 0.05 } }, pick_one: ['days', 'rate_per_hour'],
    judge: ({ funding: { rates }, form: { params } }) => {
      const fixed = params.rate_per_hour;
      const last = rates.length - 1;
      const average = fixed === undefined ? averageBefore(rates, last, params.days) : null;
      if (last < 1 || (fixed === undefined && average === null)) return { input: 'funding', why: 'too_short' };
      const spikes = (i: number, mean: number | null): boolean => (fixed !== undefined
        ? atLeast(rates[i].rate, fixed)
        : mean !== null && mean > 0 && rates[i].rate > 0 && atLeast(rates[i].rate, FUNDING_TIMES * mean));
      if (!spikes(last, average) || spikes(last - 1, fixed === undefined ? averageBefore(rates, last - 1, params.days) : null)) return quiet();
      return {
        hit: {
          reason: fixed === undefined ? 'funding_above_average' : 'funding_above_rate', side: 'up',
          level: { kind: 'funding', rate: rates[last].rate, average },
        },
      };
    },
  }),
  rule({
    id: 'candle_at_level', looks: 'candle', candle: '5m', level_chart: '4h', limited: true, params: {}, pick_one: [], reads: ['candles', 'zones'],
    judge: ({ candles: { candle, previous }, zones: { resistance, support } }) => {
      const { bullish, bearish } = candleShapes(previous, candle);
      if (bullish !== null && support !== null && Math.min(previous.low, candle.low) <= support.high && candle.close >= support.low) {
        return { hit: { reason: bullish, side: 'up', level: zoneLevel(support) } };
      }
      if (bearish !== null && resistance !== null && Math.max(previous.high, candle.high) >= resistance.low && candle.close <= resistance.high) {
        return { hit: { reason: bearish, side: 'down', level: zoneLevel(resistance) } };
      }
      return quiet();
    },
  }),
] as const;

export type WakeRuleId = (typeof RULES)[number]['id'];

/** The rules, in the order a user is offered them. Frozen, rows and all. */
export const WAKE_RULES: ReadonlyArray<WakeRuleRow & { readonly id: WakeRuleId }> = Object.freeze([...RULES]);
const RULE_BY_ID: ReadonlyMap<string, WakeRuleRow & { readonly id: WakeRuleId }> = new Map(WAKE_RULES.map((r) => [r.id, r]));

/**
 * The used zones worth keeping. A zone is drawn from the last 1,000 chart candles, so once the newest candle that
 * formed it is older than those, that zone is never drawn again and its name is free. A used zone that is on the chart
 * now may have gained newer candles: it is kept for as long as those last. At most two zones are on the chart per
 * chart candle, so at most 2 × 1,000 are ever kept.
 */
function stillUsed(used: WakeMemory['zones'], drawn: { asOf: number; resistance: ZoneLevel | null; support: ZoneLevel | null }, chartMs: number): WakeMemory['zones'] {
  const oldest = drawn.asOf - CHART_BARS * chartMs;
  const out: WakeMemory['zones'] = {};
  for (const [id, newest] of Object.entries(used)) {
    const now = [drawn.resistance, drawn.support].find((z) => z?.id === id);
    const last = now ? Math.max(newest, now.newest) : newest;
    if (last >= oldest) out[id] = last;
  }
  return out;
}

// ── The form ────────────────────────────────────────────────────────────────────────────────────

/** One Wake-Up on one coin, with every field filled in; null where the rule has no such thing. */
export interface WakeForm {
  rule: WakeRuleId;
  coin: string;
  exchange: WakeExchange;
  candle: Chart | null;
  level_chart: LevelChart | null;
  limit_hours: number | null;
  params: Readonly<Record<string, number>>;
}

export type WakeRefusal = {
  ok: false;
  field: string;
  reason: 'not_an_object' | 'missing' | 'not_offered' | 'not_for_this_rule' | 'not_a_number' | 'out_of_range' | 'pick_one' | 'already_there';
  /** What the field takes instead, when that is a list. */
  offers?: readonly (string | number)[];
};

const FIELDS = ['rule', 'coin', 'exchange', 'candle', 'level_chart', 'limit_hours', 'params'];
const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** Checks a raw form against the table and fills in the defaults. A field that is null counts as not given. */
export function parseWakeForm(raw: unknown): { ok: true; form: WakeForm } | WakeRefusal {
  const refuse = (field: string, reason: WakeRefusal['reason'], offers?: readonly (string | number)[]): WakeRefusal =>
    ({ ok: false, field, reason, ...(offers ? { offers } : {}) });
  if (!isObject(raw)) return refuse('form', 'not_an_object');
  const unknown = Object.keys(raw).find((k) => !FIELDS.includes(k));
  if (unknown !== undefined) return refuse(unknown, 'not_offered', FIELDS);

  const row = RULE_BY_ID.get((raw.rule ?? DEFAULT_RULE) as string);
  if (!row) return refuse('rule', 'not_offered', [...RULE_BY_ID.keys()]);

  const coin = typeof raw.coin === 'string' ? raw.coin.trim() : '';
  if (coin === '') return refuse('coin', 'missing');
  if (/\s/.test(coin) || coin.length > 40) return refuse('coin', 'not_offered');
  if (raw.exchange == null) return refuse('exchange', 'missing', WAKE_EXCHANGES);
  if (!WAKE_EXCHANGES.includes(raw.exchange as WakeExchange)) return refuse('exchange', 'not_offered', WAKE_EXCHANGES);

  for (const [field, offers] of [['candle', WAKE_CANDLES], ['level_chart', WAKE_LEVEL_CHARTS]] as const) {
    if (raw[field] == null) continue;
    if (row[field] === null) return refuse(field, 'not_for_this_rule');
    if (!(offers as readonly unknown[]).includes(raw[field])) return refuse(field, 'not_offered', offers);
  }

  if (raw.limit_hours != null) {
    if (!row.limited) return refuse('limit_hours', 'not_for_this_rule');
    if (typeof raw.limit_hours !== 'number' || !Number.isFinite(raw.limit_hours)) return refuse('limit_hours', 'not_a_number');
    if (raw.limit_hours < LIMIT_HOURS.min || raw.limit_hours > LIMIT_HOURS.max) return refuse('limit_hours', 'out_of_range');
  }

  const given = raw.params ?? {};
  if (!isObject(given)) return refuse('params', 'not_an_object');
  const params: Record<string, number> = {};
  for (const [name, value] of Object.entries(given)) {
    if (value == null) continue;
    const field = `params.${name}`;
    const p = Object.hasOwn(row.params, name) ? row.params[name] : undefined;
    if (!p) return refuse(field, 'not_offered', Object.keys(row.params));
    if (typeof value !== 'number' || !Number.isFinite(value)) return refuse(field, 'not_a_number');
    if (p.choices && !p.choices.includes(value)) return refuse(field, 'not_offered', p.choices);
    if ((p.above !== undefined && value <= p.above) || (p.max !== undefined && value > p.max)) return refuse(field, 'out_of_range');
    params[name] = value;
  }
  const picked = row.pick_one.filter((n) => n in params);
  if (picked.length > 1) return refuse(`params.${picked[1]}`, 'pick_one', row.pick_one);
  if (row.pick_one.length > 0 && picked.length === 0) {
    const fallback = row.pick_one.find((n) => row.params[n].default !== undefined);
    if (fallback === undefined) return refuse('params', 'missing', row.pick_one);
    params[fallback] = row.params[fallback].default as number;
  }
  const absent = Object.keys(row.params).find((n) => !row.pick_one.includes(n) && !(n in params));
  if (absent !== undefined) return refuse(`params.${absent}`, 'missing');
  if (params.price !== undefined && params.price === params.set_price) return refuse('params.price', 'already_there');

  return {
    ok: true,
    form: {
      rule: row.id, coin, exchange: raw.exchange as WakeExchange,
      candle: (raw.candle as Chart | undefined) ?? row.candle,
      level_chart: (raw.level_chart as LevelChart | undefined) ?? row.level_chart,
      limit_hours: row.limited ? (raw.limit_hours as number | undefined) ?? DEFAULT_LIMIT_HOURS : null,
      params,
    },
  };
}

// ── The evaluator ───────────────────────────────────────────────────────────────────────────────

/** The inputs that are drawn on the form's level chart; every other one is read at the judged close itself. */
const FROM_LEVEL_CHART: readonly WakeInput[] = ['zones', 'swings', 'bands'];

/** One look at one Wake-Up on one coin. */
export function evaluateWake(form: WakeForm, memory: WakeMemory, inputs: WakeInputs): WakeAnswer {
  const { at, candles } = inputs;
  const row = RULE_BY_ID.get(form.rule) as WakeRuleRow;
  if (memory.off || (memory.looked !== null && at <= memory.looked)) return { result: 'quiet', memory };

  for (const input of row.reads) {
    const read = inputs[input];
    const why = !read ? 'missing' : !read.ok ? read.why : null;
    if (why !== null) return { result: 'unread', input, why, memory };
    const due = FROM_LEVEL_CHART.includes(input) ? lastChartClose(at, CHART_MS[form.level_chart as Chart]) : at;
    const { asOf } = read as { asOf: number };
    if (asOf !== due) return { result: 'unread', input, why: asOf < due ? 'stale' : 'ahead', memory };
  }

  const found = row.judge({ ...inputs, form, memory } as unknown as Look<WakeInput>);
  if ('why' in found) return { result: 'unread', ...found, memory };
  const next: WakeMemory = { ...memory, ...found.memory, looked: at };
  if (found.hit === null) return { result: 'quiet', memory: next };

  const candle = candles?.ok && candles.asOf === at ? candles : null;
  const wake: WakeUp = { rule: form.rule, at, ...found.hit, close: candle?.candle.close ?? null, volume_vs_20: candle?.volume_vs_20 ?? null };
  const inside = form.limit_hours !== null && memory.sent !== null && at - memory.sent < form.limit_hours * HOUR_MS;
  return inside ? { result: 'limited', wake, memory: next } : { result: 'wake', wake, memory: { ...next, sent: at } };
}
