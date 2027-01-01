/**
 * WAKE-UP-W1 CH1 — rules.ts: the table, the form, the memory and the one evaluator.
 *
 * `CASES` holds, per rule, what it wakes on, what it just misses on either side, and the look after that stays quiet.
 * A row of WAKE_RULES without its cases fails "every rule has its cases".
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import type { Candle } from '../../src/types.js';
import { TIMEFRAMES } from '../../src/lib/capabilities.js';
import { SR_ZONES_TIMEFRAMES } from '../../src/lib/tool-param-schema.js';
import { CHART_BARS, CHART_MS, lastChartClose, readBands, readCandles, readFunding, readSwings, readZones, type ZoneLevel } from '../../src/lib/wake-up/levels.js';
import { computeSrZones } from '../../src/lib/sr-zones/zones.js';
import {
  WAKE_CANDLES, WAKE_EXCHANGES, WAKE_LEVEL_CHARTS, WAKE_RULES, evaluateWake, newWakeMemory, parseWakeForm,
  type WakeAnswer, type WakeForm, type WakeInputs, type WakeMemory,
} from '../../src/lib/wake-up/rules.js';
import { DAY, FOUR, HOUR, MIN, bar, closedAt, settled, walk } from '../fixtures/wake-up/builders.js';

const M5 = 5 * MIN;
const H4 = 4 * HOUR;
/** 04:05: the 4-hour and 1-hour candles that closed at 04:00 are known. */
const AT = FOUR + M5;

const form = (rule: string, more: Record<string, unknown> = {}): WakeForm => {
  const r = parseWakeForm({ rule, coin: 'SOL', exchange: 'BINANCE', ...more });
  if (!r.ok) throw new Error(`${r.field}: ${r.reason}`);
  return r.form;
};
const zone = (side: 'resistance' | 'support', low: number, high: number, more: Partial<ZoneLevel> = {}): ZoneLevel =>
  ({ id: `${side}:${(side === 'resistance' ? high : low).toPrecision(5)}`, low, high, tests_30: 4, newest: FOUR - 10 * H4, ...more });
const R = zone('resistance', 58.13, 58.44);
const S = zone('support', 54.63, 55.29);

/** Inputs for a 5-minute close at `at`: a candle closing at `close`, and levels as of the last chart closes. */
function look(close: number, more: { at?: number; candle?: Partial<Candle>; previous?: Partial<Candle>; resistance?: ZoneLevel | null; support?: ZoneLevel | null } & Partial<WakeInputs> = {}): WakeInputs {
  const { at = AT, candle, previous, resistance = R, support = S, ...over } = more;
  return {
    at,
    candles: readCandles(closedAt(at, M5, 57, { open: 57, close, volume: 90, ...candle }, 21, previous), M5),
    zones: { ok: true, asOf: lastChartClose(at, H4), resistance, support },
    swings: { ok: true, asOf: lastChartClose(at, HOUR), high: { price: 58, at: FOUR - 6 * HOUR }, low: { price: 56, at: FOUR - 9 * HOUR } },
    bands: { ok: true, asOf: lastChartClose(at, HOUR), upper: 58, lower: 56 },
    ...over,
  };
}
const call = (side: string, confidence: number, at = FOUR): WakeInputs => ({ at, call: { ok: true, asOf: at, side: side as 'BUY', confidence } });
/** Settlements every `everyH` hours up to `at`, all at `base` per hour but the last ones given. */
const funding = (lastPerHour: number[], { at = FOUR, everyH = 8, earlier = 30, base = 0.00001 } = {}): WakeInputs => {
  const perHour = [base, ...Array.from({ length: earlier - lastPerHour.length + 1 }, () => base), ...lastPerHour];
  return { at, funding: readFunding(settled(at, everyH, perHour.map((r) => r * everyH))) };
};

const run = (f: WakeForm, looks: WakeInputs[], memory: WakeMemory = newWakeMemory()): WakeAnswer[] => {
  const out: WakeAnswer[] = [];
  for (const l of looks) {
    const a = evaluateWake(f, memory, l);
    out.push(a);
    memory = a.memory;
  }
  return out;
};
const results = (f: WakeForm, looks: WakeInputs[], memory?: WakeMemory): string[] => run(f, looks, memory).map((a) => a.result);
const one = (f: WakeForm, l: WakeInputs, memory: WakeMemory = newWakeMemory()): WakeAnswer => evaluateWake(f, memory, l);

interface RuleCases {
  form: WakeForm;
  /** Name, the looks before, the look that wakes, what the wake-up says, and the next look, which stays quiet. */
  wakes: Array<[name: string, before: WakeInputs[], hit: WakeInputs, says: Record<string, unknown>, again: WakeInputs]>;
  /** One tick or one point short of a wake-up. */
  misses: Array<[name: string, before: WakeInputs[], miss: WakeInputs]>;
}
const next = (close: number, more: Parameters<typeof look>[1] = {}): WakeInputs => look(close, { at: AT + M5, ...more });
const engulfUp = { previous: { open: 55.3, close: 55.2 }, candle: { open: 55.1, close: 55.4 } };
const engulfDown = { previous: { open: 58.1, close: 58.2 }, candle: { open: 58.3, close: 58 } };

const CASES: Record<string, RuleCases> = {
  trade_call: {
    form: form('trade_call'),
    wakes: [
      ['a BUY', [], call('BUY', 60), { side: 'BUY', reason: 'first_call' }, call('BUY', 60, FOUR + HOUR)],
      ['a SELL', [], call('SELL', 60), { side: 'SELL', reason: 'first_call' }, call('SELL', 60, FOUR + HOUR)],
      ['10 points up', [call('BUY', 60, FOUR - HOUR)], call('BUY', 70), { reason: 'confidence_moved' }, call('BUY', 70, FOUR + HOUR)],
      ['10 points down', [call('BUY', 60, FOUR - HOUR)], call('BUY', 50), { reason: 'confidence_moved' }, call('BUY', 50, FOUR + HOUR)],
    ],
    misses: [
      ['9 points up', [call('BUY', 60, FOUR - HOUR)], call('BUY', 69)],
      ['9 points down', [call('BUY', 60, FOUR - HOUR)], call('BUY', 51)],
      ['a HOLD', [], call('HOLD', 99)],
    ],
  },
  key_level_broken: {
    form: form('key_level_broken'),
    wakes: [
      ['a close above the resistance', [], look(58.45), { side: 'up', reason: 'resistance_broken', close: 58.45, level: { kind: 'zone', low: 58.13, high: 58.44, tests_30: 4 }, volume_vs_20: 9 }, next(58.6)],
      ['a close below the support', [], look(54.62), { side: 'down', reason: 'support_broken', level: { kind: 'zone', low: 54.63, high: 55.29, tests_30: 4 } }, next(54.5)],
    ],
    misses: [
      ['a close on the top of the resistance', [], look(58.44, { candle: { high: 59 } })],
      ['a close on the bottom of the support', [], look(54.63, { candle: { low: 54 } })],
    ],
  },
  price: {
    form: form('price', { params: { price: 60, set_price: 57 } }),
    wakes: [['the typed price', [], look(60), { side: 'up', reason: 'price_reached', level: { kind: 'price', price: 60 } }, next(61)]],
    misses: [['one tick short', [], look(59.99, { candle: { high: 61 } })]], // from above: "reaches a price from above and from below"
  },
  new_high_low: {
    form: form('new_high_low'),
    wakes: [
      ['a close above the swing high', [], look(58.01), { side: 'up', reason: 'swing_high_broken', level: { kind: 'swing', price: 58, at: FOUR - 6 * HOUR } }, next(58.2)],
      ['a close below the swing low', [], look(55.99), { side: 'down', reason: 'swing_low_broken', level: { kind: 'swing', price: 56, at: FOUR - 9 * HOUR } }, next(55.8)],
    ],
    misses: [['a close on the swing high', [], look(58, { candle: { high: 59 } })], ['a close on the swing low', [], look(56, { candle: { low: 55 } })]],
  },
  bollinger: {
    form: form('bollinger'),
    wakes: [
      ['a close above the upper band', [look(57, { at: FOUR })], look(58.01), { side: 'up', reason: 'above_upper_band', level: { kind: 'band', price: 58 } }, next(58.5)],
      ['a close below the lower band', [look(57, { at: FOUR })], look(55.99), { side: 'down', reason: 'below_lower_band', level: { kind: 'band', price: 56 } }, next(55)],
    ],
    misses: [['a close on the upper band', [], look(58, { candle: { high: 59 } })], ['a close on the lower band', [], look(56, { candle: { low: 55 } })]],
  },
  funding_spike: {
    form: form('funding_spike'),
    wakes: [['twice the average', [], funding([0.00002]), { side: 'up', reason: 'funding_above_average', level: { kind: 'funding' } }, funding([0.00002, 0.00003], { at: FOUR + 8 * HOUR })]],
    misses: [['just under twice the average', [], funding([0.0000199])]],
  },
  candle_at_level: {
    form: form('candle_at_level', { limit_hours: 0 }),
    wakes: [
      ['a bullish shape on the support', [], look(55.4, engulfUp), { side: 'up', reason: 'bullish_engulfing', level: { kind: 'zone', low: 54.63, high: 55.29, tests_30: 4 } }, next(55.4)],
      ['a bearish shape on the resistance', [], look(58, engulfDown), { side: 'down', reason: 'bearish_engulfing', level: { kind: 'zone', low: 58.13, high: 58.44, tests_30: 4 } }, next(58)],
    ],
    misses: [
      ['a bullish shape one tick above the support', [], look(55.4, { ...engulfUp, support: zone('support', 54.63, 55.09) })],
      ['a bearish shape one tick below the resistance', [], look(58, { ...engulfDown, resistance: zone('resistance', 58.31, 58.44) })],
    ],
  },
};

describe('the table', () => {
  it('has the seven rules in the contract\'s order, one default, and frozen rows', () => {
    expect(WAKE_RULES.map((r) => r.id)).toEqual(['trade_call', 'key_level_broken', 'price', 'new_high_low', 'bollinger', 'funding_spike', 'candle_at_level']);
    for (const r of [WAKE_RULES, ...WAKE_RULES, ...WAKE_RULES.flatMap((w) => [w.params, w.reads, w.pick_one, ...Object.values(w.params)])]) expect(Object.isFrozen(r)).toBe(true);
  });

  it('every rule has its cases: a wake-up, a near miss and a second look', () => {
    expect(Object.keys(CASES).sort()).toEqual(WAKE_RULES.map((r) => r.id).sort());
    for (const r of WAKE_RULES) {
      expect(CASES[r.id].form.rule, r.id).toBe(r.id);
      expect(CASES[r.id].wakes.length, r.id).toBeGreaterThan(0);
      expect(CASES[r.id].misses.length, r.id).toBeGreaterThan(0);
    }
  });

  it('offers the candles and the level charts the server has', () => {
    expect([...WAKE_CANDLES]).toEqual([...TIMEFRAMES]);
    expect([...WAKE_LEVEL_CHARTS]).toEqual([...SR_ZONES_TIMEFRAMES]);
  });
});

describe.each(Object.entries(CASES))('%s', (_id, c) => {
  it.each(c.wakes)('wakes on %s, then stays quiet', (_name, before, hit, says, again) => {
    const answers = run(c.form, [...before, hit, again]);
    const woke = answers[before.length];
    expect(woke.result).toBe('wake');
    expect(woke).toMatchObject({ wake: { rule: c.form.rule, at: hit.at, ...says } });
    expect(answers[before.length + 1].result).toBe('quiet');
  });
  it.each(c.misses)('does not wake on %s', (_name, before, miss) => {
    expect(results(c.form, [...before, miss]).at(-1)).toBe('quiet');
  });
  it('gives the same answer to the same question, and the same close is never judged twice', () => {
    const [, before, hit] = c.wakes[0];
    const memory = run(c.form, before).at(-1)?.memory ?? newWakeMemory();
    const kept = JSON.stringify(memory);
    const a = one(c.form, hit, memory);
    expect(one(c.form, hit, memory)).toEqual(a);
    expect(JSON.stringify(memory)).toBe(kept); // the memory passed in is never written to
    expect(one(c.form, hit, a.memory)).toEqual({ result: 'quiet', memory: a.memory });
  });
});

describe('trade_call (§3: today\'s /watch rule)', () => {
  const f = form('trade_call');
  it('the other side, and the same side again after a HOLD, are news; the HOLD itself is silent', () => {
    const says = run(f, [call('BUY', 60), call('SELL', 60, FOUR + HOUR), call('HOLD', 40, FOUR + 2 * HOUR), call('SELL', 60, FOUR + 3 * HOUR)]);
    expect(says.map((a) => (a.result === 'wake' ? a.wake.reason : a.result))).toEqual(['first_call', 'other_side', 'quiet', 'back_after_hold']);
  });

  it('confidence is measured from the last call sent, not from the last one read', () => {
    expect(results(f, [call('BUY', 60), call('BUY', 65, FOUR + HOUR), call('BUY', 69, FOUR + 2 * HOUR), call('BUY', 70, FOUR + 3 * HOUR)])).toEqual(['wake', 'quiet', 'quiet', 'wake']);
  });

  it('has no limit: news an hour later still wakes, and a limit is refused', () => {
    expect(results(f, [call('BUY', 60), call('SELL', 60, FOUR + HOUR)])).toEqual(['wake', 'wake']);
    expect(parseWakeForm({ rule: 'trade_call', coin: 'SOL', exchange: 'BINANCE', limit_hours: 4 })).toEqual({ ok: false, field: 'limit_hours', reason: 'not_for_this_rule' });
  });

  it('a HOLD before the first call changes nothing', () => {
    expect(run(f, [call('HOLD', 50), call('BUY', 60, FOUR + HOUR)])[1]).toMatchObject({ wake: { reason: 'first_call' } });
  });

  it('a call that is none of the three, or a confidence that is no number, is unread', () => {
    for (const bad of [call('WAIT', 60), call('BUY', NaN), call('BUY', 101), call('BUY', -1)]) expect(one(f, bad)).toMatchObject({ result: 'unread', input: 'call', why: 'bad_value' });
  });
});

describe('key_level_broken: each zone wakes once', () => {
  const f = form('key_level_broken', { limit_hours: 0 });
  const later = (i: number): number => FOUR + i * H4 + M5;

  it('also after the levels are drawn again with the same far edge and another near edge', () => {
    const redrawn = zone('resistance', 57.9, 58.44, { newest: FOUR });
    expect(results(f, [look(58.5), look(57, { at: later(1) }), look(58.5, { at: later(2), resistance: redrawn })])).toEqual(['wake', 'quiet', 'quiet']);
  });

  it('a zone with another far edge is another zone; so is the same price on the other side', () => {
    expect(results(f, [look(58.5), look(59, { at: later(1), resistance: zone('resistance', 58.13, 58.45) })])).toEqual(['wake', 'wake']);
    expect(results(f, [look(58.5), look(58.1, { at: later(1), resistance: null, support: zone('support', 58.44, 58.9) })])).toEqual(['wake', 'wake']);
  });

  it('a missing side is no level, and the other side still wakes', () => {
    expect(results(f, [look(58.5, { resistance: null })])).toEqual(['quiet']);
    expect(results(f, [look(54.5, { resistance: null })])).toEqual(['wake']);
  });
});

describe('a used zone leaves the memory only when it cannot come back', () => {
  const step = HOUR;
  const f = form('key_level_broken', { candle: '1h', level_chart: '1h', limit_hours: 0 });

  it('on a long series: what comes back under a dropped name shares no candle with the zone that was used', () => {
    const cs = walk(11, FOUR - 1500 * step, step, 1500, { start: 60, vol: 0.012 });
    let memory = newWakeMemory();
    const used = new Map<string, number>();
    let dropped = 0;
    let wakes = 0;
    for (let k = 40; k < cs.length; k++) {
      const window = cs.slice(Math.max(0, k - CHART_BARS), k); // what was known before candle k closed
      const zones = readZones(window, step, 0.01);
      const a = evaluateWake(f, memory, { at: cs[k].time + step, candles: readCandles(cs.slice(k - 20, k + 1), step), zones });
      if (!zones.ok) throw new Error(zones.why);
      const frame = computeSrZones(window, window.length - 1, window[window.length - 1].close);
      if (!frame.ok) throw new Error(frame.reason);
      for (const side of ['resistance', 'support'] as const) {
        const z = zones[side];
        if (z && used.has(z.id) && !(z.id in memory.zones)) expect(Date.parse(frame.frame[side][0].formed_from)).toBeGreaterThan(used.get(z.id)!);
      }
      if (a.result === 'wake') wakes++;
      for (const id of Object.keys(memory.zones)) if (!(id in a.memory.zones)) dropped++;
      memory = a.memory;
      for (const [id, newest] of Object.entries(memory.zones)) used.set(id, newest);
    }
    expect(wakes).toBeGreaterThan(20);
    expect(dropped).toBeGreaterThan(5);
    expect(wakes).toBe(Object.keys(memory.zones).length + dropped);
  }, 20_000);

  it('stays while its newest candle is among the 1,000, or while it is still on the chart with a newer one', () => {
    const f4 = form('key_level_broken', { limit_hours: 0 });
    const after = one(f4, look(58.5)).memory;
    const at = (bars: number): number => R.newest + (CHART_BARS + bars) * H4 + M5;
    const gone = { resistance: null, support: null };
    expect(one(f4, look(57, { at: at(0), ...gone }), after).memory.zones).toHaveProperty([R.id]);
    expect(one(f4, look(57, { at: at(1), ...gone }), after).memory.zones).not.toHaveProperty([R.id]);
    const renewed = one(f4, look(57, { at: at(0), resistance: { ...R, newest: R.newest + 5 * H4 } }), after).memory;
    expect(one(f4, look(57, { at: at(5), ...gone }), renewed).memory.zones).toHaveProperty([R.id]);
    expect(one(f4, look(57, { at: at(6), ...gone }), renewed).memory.zones).not.toHaveProperty([R.id]);
  });

  it('has a fixed upper size: two new zones broken at every chart close never pass 2 per candle of the window', () => {
    const f4 = form('key_level_broken', { limit_hours: 0 });
    let memory = newWakeMemory();
    let most = 0;
    for (let i = 1; i <= 1300; i++) {
      const at = FOUR + i * H4 + M5;
      const newest = FOUR + (i - 1) * H4;
      const resistance = zone('resistance', 58, 58.44, { id: `resistance:${10_000 + i}`, newest });
      const support = zone('support', 54.63, 55, { id: `support:${10_000 + i}`, newest });
      for (const l of [look(58.5, { at, resistance, support }), look(54.5, { at: at + M5, resistance, support })]) {
        const a = evaluateWake(f4, memory, l);
        expect(a.result).toBe('wake');
        memory = a.memory;
      }
      most = Math.max(most, Object.keys(memory.zones).length);
    }
    expect(most).toBe(2 * CHART_BARS);
    expect(JSON.stringify(memory).length).toBeLessThan(80_000);
  }, 20_000);
});

describe('new_high_low: each swing wakes once', () => {
  const f = form('new_high_low', { limit_hours: 0 });
  const swings = (at: number, highAt: number, high = 58): WakeInputs['swings'] =>
    ({ ok: true, asOf: lastChartClose(at, HOUR), high: { price: high, at: highAt }, low: { price: 50, at: FOUR - 9 * HOUR } });

  it('not again after the chart is read again; a later swing does, even at the same price', () => {
    const t1 = AT + HOUR;
    const t2 = AT + 2 * HOUR;
    expect(results(f, [
      look(58.5),
      look(58.6, { at: t1, swings: swings(t1, FOUR - 6 * HOUR) }),
      look(58.6, { at: t2, swings: swings(t2, FOUR - 2 * HOUR) }),
    ])).toEqual(['wake', 'quiet', 'wake']);
  });
});

describe('price: once, then off', () => {
  const at = (close: number, params: Record<string, number>): string => one(form('price', { params }), look(close)).result;

  it('reaches a price from above and from below', () => {
    expect(at(60.01, { price: 60, set_price: 57 })).toBe('wake');
    expect(at(54, { price: 54, set_price: 57 })).toBe('wake');
    expect(at(54.01, { price: 54, set_price: 57 })).toBe('quiet');
  });

  it('is the typed percentage away on either side', () => {
    const p = { percent: 5, set_price: 60 };
    expect([63, 62.99, 57.01, 57].map((c) => at(c, p))).toEqual(['wake', 'quiet', 'quiet', 'wake']);
    expect(one(form('price', { params: p }), look(57))).toMatchObject({ wake: { side: 'down', reason: 'percent_reached', level: { kind: 'price', price: 60 } } });
  });

  it('switches itself off for good', () => {
    const f = form('price', { params: { price: 60, set_price: 57 }, limit_hours: 0 });
    const a = one(f, look(60));
    expect(a.memory.off).toBe(true);
    expect(results(f, [look(50, { at: AT + DAY }), look(60, { at: AT + 2 * DAY })], a.memory)).toEqual(['quiet', 'quiet']);
  });
});

describe('bollinger: outside now, and not at the close before', () => {
  const f = form('bollinger', { limit_hours: 0 });
  it('comes back inside and leaves again; crosses from one side to the other', () => {
    const closes = [57, 59, 59, 57.5, 59, 55];
    expect(results(f, closes.map((c, i) => look(c, { at: AT + i * M5, previous: { close: i ? closes[i - 1] : 57 } })))).toEqual(['quiet', 'wake', 'quiet', 'quiet', 'wake', 'wake']);
  });

  it('on a first look the close before is judged by the same bands, so an old move wakes nobody', () => {
    expect(results(f, [look(59, { previous: { close: 58.5 } })])).toEqual(['quiet']);
    expect(results(f, [look(59, { previous: { close: 57.5 } })])).toEqual(['wake']);
  });

  it('the close before keeps the bands it was judged by', () => {
    // At 04:00 the bands known are 03:00's; at 04:05 they are 04:00's, and the 04:00 close was outside the old ones only.
    const bands = (at: number, upper: number): WakeInputs['bands'] => ({ ok: true, asOf: lastChartClose(at, HOUR), upper, lower: 50 });
    expect(results(f, [
      look(58.2, { at: FOUR, bands: bands(FOUR, 58), previous: { close: 57 } }),
      look(58.6, { at: AT, bands: bands(AT, 58.5), previous: { close: 58.2 } }),
    ])).toEqual(['wake', 'quiet']);
  });
});

describe('funding_spike', () => {
  const f = form('funding_spike');
  it('needs 14 settlements before the current one', () => {
    expect(one(f, funding([0.00002], { earlier: 13 }))).toMatchObject({ result: 'unread', input: 'funding', why: 'too_short' });
    expect(one(f, funding([0.00002], { earlier: 14 })).result).toBe('wake');
  });

  it('a rate or an average at or below zero wakes nobody', () => {
    expect(one(f, funding([0])).result).toBe('quiet');
    expect(one(f, funding([-0.00002])).result).toBe('quiet');
    expect(one(f, funding([0.00002], { base: 0 })).result).toBe('quiet');
    expect(one(f, funding([0.00002], { base: -0.00001 })).result).toBe('quiet');
    expect(one(f, funding([-0.00002], { base: -0.00001 })).result).toBe('quiet');
  });

  it('reads rates per hour, whatever the exchange\'s clock', () => {
    for (const everyH of [1, 4]) {
      expect(one(f, funding([0.00002], { everyH, earlier: 24 * 7 })).result, `${everyH}h`).toBe('wake');
      expect(one(f, funding([0.0000199], { everyH, earlier: 24 * 7 })).result, `${everyH}h`).toBe('quiet');
    }
    // 8 hours, then 4: the same rate per settlement is twice the rate per hour.
    const slow = settled(FOUR - 4 * HOUR, 8, Array.from({ length: 25 }, () => 0.0001));
    expect(one(f, { at: FOUR, funding: readFunding([...slow, { time: FOUR, fundingRate: 0.0001 }]) }).result).toBe('wake');
    expect(one(f, { at: FOUR, funding: readFunding([...slow, { time: FOUR, fundingRate: 0.00005 }]) }).result).toBe('quiet');
  });

  it('averages the past 3, 7 or 30 days', () => {
    // Every 4 hours, 31 days: a low month, a higher week, 3 days higher still, and a low settlement just before.
    const earlier = Array.from({ length: 186 }, (_, i) => (i === 185 ? 0.00001 : i >= 186 - 18 ? 0.00004 : i >= 186 - 42 ? 0.00002 : 0.00001));
    const at = (rate: number): WakeInputs => ({ at: FOUR, funding: readFunding(settled(FOUR, 4, [0, ...earlier, rate].map((r) => r * 4))) });
    const means = [3, 7, 30].map((days) => {
      const past = earlier.slice(-days * 6);
      const mean = past.reduce((a, x) => a + x, 0) / past.length;
      const f = form('funding_spike', { params: { days } });
      expect(one(f, at(2 * mean * 1.001)).result, `${days} days`).toBe('wake');
      expect(one(f, at(2 * mean * 0.999)).result, `${days} days`).toBe('quiet');
      return mean;
    });
    expect(means[0] > means[1] * 1.01 && means[1] > means[2] * 1.01).toBe(true);
  });

  it('a fixed rate per hour needs no average', () => {
    const fixed = form('funding_spike', { params: { rate_per_hour: 0.0001 } });
    const at = (...last: number[]): string => one(fixed, funding(last, { earlier: 3 })).result;
    expect(at(0.0001)).toBe('wake');
    expect(at(0.0000999)).toBe('quiet');
    expect(at(0.0001, 0.0002)).toBe('quiet'); // already there at the settlement before
    expect(one(fixed, funding([0.0001], { earlier: 3 }))).toMatchObject({ wake: { reason: 'funding_above_rate', level: { kind: 'funding', average: null } } });
  });

  it('is news again once a settlement in between was no spike', () => {
    expect(one(f, funding([0.00003, 0.00001, 0.00003])).result).toBe('wake');
    expect(one(f, funding([0.00003, 0.00003])).result).toBe('quiet');
  });
});

describe('candle_at_level: a shape counts only at its own zone', () => {
  const f = form('candle_at_level', { limit_hours: 0 });
  const at = (close: number, more: Parameters<typeof look>[1]): string => one(f, look(close, more)).result;

  it('the candle before may be the one that touched', () => {
    const touchedBefore = { previous: { open: 55.6, close: 55.5, low: 55.29 }, candle: { open: 55.4, close: 55.7 } };
    expect(at(55.7, touchedBefore)).toBe('wake');
    expect(at(55.7, { ...touchedBefore, previous: { open: 55.6, close: 55.5, low: 55.3 } })).toBe('quiet');
    const mirrored = { previous: { open: 57.8, close: 57.9, high: 58.13 }, candle: { open: 58, close: 57.7 } };
    expect(at(57.7, mirrored)).toBe('wake');
    expect(at(57.7, { ...mirrored, previous: { open: 57.8, close: 57.9, high: 58.12 } })).toBe('quiet');
  });

  it('the close may not be through the zone', () => {
    const up = { previous: { open: 54.5, close: 54.4 }, candle: { open: 54.3, close: 54.63 } };
    expect(at(54.63, up)).toBe('wake');
    expect(at(54.62, { ...up, candle: { open: 54.3, close: 54.62 } })).toBe('quiet');
    const down = { previous: { open: 58.6, close: 58.7 }, candle: { open: 58.8, close: 58.44 } };
    expect(at(58.44, down)).toBe('wake');
    expect(at(58.45, { ...down, candle: { open: 58.8, close: 58.45 } })).toBe('quiet');
  });

  it('a bullish shape at the resistance and a bearish one at the support say nothing', () => {
    expect(at(58.4, { previous: { open: 58.3, close: 58.2 }, candle: { open: 58.1, close: 58.4 } })).toBe('quiet');
    expect(at(55, { previous: { open: 55.1, close: 55.2 }, candle: { open: 55.3, close: 55 } })).toBe('quiet');
  });

  it('a hammer and a shooting star wake like an engulfing candle', () => {
    expect(one(f, look(55.32, { candle: { open: 55.3, close: 55.32, low: 55, high: 55.33 } }))).toMatchObject({ wake: { reason: 'hammer', side: 'up' } });
    expect(one(f, look(58, { candle: { open: 58.02, close: 58, low: 57.99, high: 58.3 } }))).toMatchObject({ wake: { reason: 'shooting_star', side: 'down' } });
  });
});

describe('the limit counts from the candle close of the last wake-up sent', () => {
  const second = zone('resistance', 59, 59.5);
  it('3 h 55 m later is limited and the zone stays used after the limit; exactly 4 h wakes', () => {
    const f = form('key_level_broken');
    expect(f.limit_hours).toBe(4);
    const inside = AT + H4 - M5;
    const answers = run(f, [look(58.5), look(59.6, { at: inside, resistance: second }), look(59.7, { at: AT + H4, resistance: second }), look(59.8, { at: AT + 9 * HOUR, resistance: second })]);
    expect(answers.map((a) => a.result)).toEqual(['wake', 'limited', 'quiet', 'quiet']);
    expect(answers[1]).toMatchObject({ wake: { reason: 'resistance_broken', level: { high: 59.5 } } });
    expect(results(f, [look(58.5), look(59.6, { at: AT + H4, resistance: second })])).toEqual(['wake', 'wake']);
  });

  it('a limited event does not start a new limit', () => {
    const f = form('bollinger');
    const closes: Array<[number, number]> = [[0, 59], [2 * HOUR, 59], [H4, 59]];
    expect(results(f, closes.map(([d, c]) => look(c, { at: AT + d })))).toEqual(['wake', 'limited', 'wake']);
  });

  it('a swing broken inside the limit is used up', () => {
    const f = form('new_high_low');
    const low = look(55.5, { at: AT + HOUR });
    expect(results(f, [look(58.5), low, look(55.4, { at: AT + 5 * HOUR })])).toEqual(['wake', 'limited', 'quiet']);
  });

  it('a shorter and a longer limit, and none', () => {
    const two = (limit_hours: number, gap: number): string => results(form('key_level_broken', { limit_hours }), [look(58.5), look(59.6, { at: AT + gap, resistance: second })])[1];
    expect([two(1, 55 * MIN), two(1, HOUR), two(24, 23 * HOUR), two(24, DAY), two(0, M5)]).toEqual(['limited', 'wake', 'limited', 'wake', 'wake']);
  });
});

describe('a close shared with the chart is judged by what was known before it', () => {
  const early = { ok: true as const, asOf: FOUR - H4, resistance: R, support: S };
  const redrawn = { ok: true as const, asOf: FOUR, resistance: zone('resistance', 59, 59.5), support: zone('support', 57, 58) };

  it('at 04:00 the old zones judge; from 04:05 on the new ones do', () => {
    const f = form('key_level_broken', { limit_hours: 0 });
    expect(one(f, look(58.5, { at: FOUR, zones: early })).result).toBe('wake');
    expect(one(f, look(58.5, { at: FOUR, zones: redrawn }))).toMatchObject({ result: 'unread', input: 'zones', why: 'ahead' });
    expect(one(f, look(58.5, { at: AT, zones: redrawn })).result).toBe('quiet');
    expect(one(f, look(58.5, { at: AT, zones: early }))).toMatchObject({ result: 'unread', input: 'zones', why: 'stale' });
  });

  it('the same for the 1-hour swings and bands', () => {
    for (const [rule, input] of [['new_high_low', 'swings'], ['bollinger', 'bands']] as const) {
      const f = form(rule);
      const shared = look(57, { at: FOUR });
      expect(one(f, shared).result, rule).toBe('quiet');
      const read = shared[input];
      if (!read?.ok) throw new Error('read');
      expect(one(f, { ...shared, [input]: { ...read, asOf: FOUR } }), rule).toMatchObject({ result: 'unread', input, why: 'ahead' });
      expect(one(f, { ...look(57), [input]: { ...read, asOf: FOUR - HOUR } }), rule).toMatchObject({ result: 'unread', input, why: 'stale' });
    }
  });
});

describe('an input that cannot be read is unread, never "no wake-up", and the memory stays', () => {
  const fixtures: Record<string, WakeInputs> = {
    trade_call: call('SELL', 60, AT + HOUR),
    funding_spike: funding([0.00002], { at: FOUR + 8 * HOUR }),
  };
  it.each(WAKE_RULES.map((r) => [r.id, r] as const))('%s', (id, row) => {
    const f = CASES[id].form;
    const memory = one(f, CASES[id].wakes[0][2], run(f, CASES[id].wakes[0][1]).at(-1)?.memory).memory;
    const alive = { ...memory, off: false };
    const good = fixtures[id] ?? look(57, { at: AT + HOUR });
    expect(one(f, good, alive).result).not.toBe('unread');
    for (const input of row.reads) {
      const kept = JSON.stringify(alive);
      const without = { ...good, [input]: undefined };
      expect(one(f, without, alive), input).toEqual({ result: 'unread', input, why: 'missing', memory: alive });
      for (const why of ['missing', 'too_short', 'gap', 'bad_value', 'no_movement'] as const) {
        expect(one(f, { ...good, [input]: { ok: false, why } }, alive), `${input} ${why}`).toEqual({ result: 'unread', input, why, memory: alive });
      }
      const read = good[input] as { ok: true; asOf: number };
      expect(one(f, { ...good, [input]: { ...read, asOf: read.asOf - M5 } }, alive), input).toMatchObject({ result: 'unread', input, why: 'stale', memory: alive });
      expect(one(f, { ...good, [input]: { ...read, asOf: read.asOf + M5 } }, alive), input).toMatchObject({ result: 'unread', input, why: 'ahead', memory: alive });
      expect(JSON.stringify(alive)).toBe(kept);
    }
  });

  it('from real candles: a hole in any of the three reads', () => {
    const chart = walk(5, FOUR - 1000 * H4, H4, 1000);
    const hourly = walk(6, FOUR - 60 * HOUR, HOUR, 60);
    const hole = <T,>(xs: T[], back: number): T[] => xs.filter((_, i) => i !== xs.length - back);
    expect(one(form('key_level_broken'), look(57, { zones: readZones(hole(chart, 400), H4, 0.01) }))).toMatchObject({ result: 'unread', input: 'zones', why: 'gap' });
    expect(one(form('bollinger'), look(57, { bands: readBands(hole(hourly, 5), HOUR) }))).toMatchObject({ result: 'unread', input: 'bands', why: 'gap' });
    expect(one(form('new_high_low'), look(57, { swings: readSwings(hole(hourly, 2), HOUR) }))).toMatchObject({ result: 'unread', input: 'swings', why: 'gap' });
    expect(one(form('price', { params: { price: 60, set_price: 57 } }), look(57, { candles: readCandles(hole(closedAt(AT, M5, 57, {}, 40), 3), M5) }))).toMatchObject({ result: 'unread', input: 'candles', why: 'gap' });
  });
});

describe('the memory is plain JSON', () => {
  it('comes back from JSON as it went in, whatever the rule has seen', () => {
    expect(JSON.parse(JSON.stringify(newWakeMemory()))).toEqual(newWakeMemory());
    for (const [id, c] of Object.entries(CASES)) {
      for (const [, before, hit, , again] of c.wakes) {
        for (const a of run(c.form, [...before, hit, again])) {
          expect(JSON.parse(JSON.stringify(a.memory)), id).toEqual(a.memory);
          expect(JSON.stringify(JSON.parse(JSON.stringify(a.memory))), id).toBe(JSON.stringify(a.memory));
        }
      }
    }
  });
});

describe('parseWakeForm', () => {
  const base = { coin: 'SOL', exchange: 'BINANCE' };
  const refused = (raw: unknown): { field: string; reason: string } | 'accepted' => {
    const r = parseWakeForm(raw);
    return r.ok ? 'accepted' : { field: r.field, reason: r.reason };
  };

  it('fills in the defaults: key levels of the 4h chart, every 5 minutes, once in 4 hours', () => {
    expect(parseWakeForm(base)).toEqual({ ok: true, form: { rule: 'key_level_broken', coin: 'SOL', exchange: 'BINANCE', candle: '5m', level_chart: '4h', limit_hours: 4, params: {} } });
    const filled = (rule: string, more = {}) => { const { coin: _c, exchange: _e, rule: _r, ...rest } = form(rule, more); return rest; };
    expect(filled('trade_call')).toEqual({ candle: '1h', level_chart: null, limit_hours: null, params: {} });
    expect(filled('new_high_low')).toEqual({ candle: '5m', level_chart: '1h', limit_hours: 4, params: {} });
    expect(filled('bollinger')).toEqual({ candle: '5m', level_chart: '1h', limit_hours: 4, params: {} });
    expect(filled('candle_at_level')).toEqual({ candle: '5m', level_chart: '4h', limit_hours: 4, params: {} });
    expect(filled('funding_spike')).toEqual({ candle: null, level_chart: null, limit_hours: 4, params: { days: 7 } });
    expect(filled('price', { params: { percent: 5, set_price: 57 } })).toEqual({ candle: '5m', level_chart: null, limit_hours: 4, params: { percent: 5, set_price: 57 } });
  });

  it('a filled-in form parses to itself', () => {
    for (const c of Object.values(CASES)) expect(parseWakeForm(c.form)).toEqual({ ok: true, form: c.form });
  });

  it('takes the four exchanges, every candle and every level chart', () => {
    expect([...WAKE_EXCHANGES]).toEqual(['BINANCE', 'BYBIT', 'OKX', 'BITGET']);
    for (const exchange of WAKE_EXCHANGES) expect(refused({ ...base, exchange })).toBe('accepted');
    for (const candle of WAKE_CANDLES) expect(refused({ ...base, candle })).toBe('accepted');
    for (const level_chart of WAKE_LEVEL_CHARTS) expect(refused({ ...base, level_chart })).toBe('accepted');
  });

  it.each<[string, unknown, string, string]>([
    ['not an object', 'SOL', 'form', 'not_an_object'],
    ['a list', [base], 'form', 'not_an_object'],
    ['an unknown field', { ...base, chat_id: 1 }, 'chat_id', 'not_offered'],
    ['a rule that is not in the table', { ...base, rule: 'trend_change' }, 'rule', 'not_offered'],
    ['a name every object has', { ...base, rule: 'constructor' }, 'rule', 'not_offered'],
    ['no coin', { exchange: 'BINANCE' }, 'coin', 'missing'],
    ['an empty coin', { ...base, coin: '  ' }, 'coin', 'missing'],
    ['a coin that is a sentence', { ...base, coin: 'the one that goes up' }, 'coin', 'not_offered'],
    ['no exchange', { coin: 'SOL' }, 'exchange', 'missing'],
    ['another exchange', { ...base, exchange: 'HL' }, 'exchange', 'not_offered'],
    ['a candle nobody serves', { ...base, candle: '7m' }, 'candle', 'not_offered'],
    ['a level chart the zones tool has not', { ...base, level_chart: '5m' }, 'level_chart', 'not_offered'],
    ['a level chart for a rule without levels', { ...base, rule: 'trade_call', level_chart: '4h' }, 'level_chart', 'not_for_this_rule'],
    ['a candle for a rule that looks at settlements', { ...base, rule: 'funding_spike', candle: '5m' }, 'candle', 'not_for_this_rule'],
    ['a limit below zero', { ...base, limit_hours: -1 }, 'limit_hours', 'out_of_range'],
    ['a limit over a week', { ...base, limit_hours: 169 }, 'limit_hours', 'out_of_range'],
    ['a limit in words', { ...base, limit_hours: '4' }, 'limit_hours', 'not_a_number'],
    ['parameters that are no object', { ...base, params: 7 }, 'params', 'not_an_object'],
    ['a parameter the rule has not', { ...base, params: { days: 7 } }, 'params.days', 'not_offered'],
    ['a price alert without a price', { ...base, rule: 'price', params: { set_price: 57 } }, 'params', 'missing'],
    ['a price and a percentage', { ...base, rule: 'price', params: { price: 60, percent: 5, set_price: 57 } }, 'params.percent', 'pick_one'],
    ['no price at which it was set', { ...base, rule: 'price', params: { price: 60 } }, 'params.set_price', 'missing'],
    ['a price it is already at', { ...base, rule: 'price', params: { price: 57, set_price: 57 } }, 'params.price', 'already_there'],
    ['a price of zero', { ...base, rule: 'price', params: { price: 0, set_price: 57 } }, 'params.price', 'out_of_range'],
    ['a percentage of zero', { ...base, rule: 'price', params: { percent: 0, set_price: 57 } }, 'params.percent', 'out_of_range'],
    ['no number', { ...base, rule: 'price', params: { price: NaN, set_price: 57 } }, 'params.price', 'not_a_number'],
    ['5 days of funding', { ...base, rule: 'funding_spike', params: { days: 5 } }, 'params.days', 'not_offered'],
    ['days and a fixed rate', { ...base, rule: 'funding_spike', params: { days: 7, rate_per_hour: 0.0001 } }, 'params.rate_per_hour', 'pick_one'],
    ['a fixed rate of zero', { ...base, rule: 'funding_spike', params: { rate_per_hour: 0 } }, 'params.rate_per_hour', 'out_of_range'],
  ])('refuses %s', (_name, raw, field, reason) => {
    expect(refused(raw)).toEqual({ field, reason });
  });
});

describe('the boundary', () => {
  const ROOT = resolve(__dirname, '..', '..');
  const DIR = join(ROOT, 'src/lib/wake-up');
  const files = readdirSync(DIR).filter((f) => f.endsWith('.ts'));
  const source = (f: string): ts.SourceFile => ts.createSourceFile(f, readFileSync(join(DIR, f), 'utf8'), ts.ScriptTarget.ES2022, true);

  /** Every module a file loads at run time, and every identifier it mentions. */
  function facts(sf: ts.SourceFile): { loads: string[]; names: Set<string> } {
    const loads: string[] = [];
    const names = new Set<string>();
    const visit = (n: ts.Node): void => {
      if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
        const typeOnly = ts.isImportDeclaration(n) ? n.importClause?.isTypeOnly === true : n.isTypeOnly;
        if (!typeOnly) loads.push(n.moduleSpecifier.text);
      }
      if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || n.expression.getText(sf) === 'require')) loads.push(n.arguments[0]?.getText(sf) ?? '?');
      if (ts.isPropertyAccessExpression(n)) names.add(n.getText(sf));
      if (ts.isIdentifier(n)) names.add(n.text);
      ts.forEachChild(n, visit);
    };
    visit(sf);
    return { loads, names };
  }

  it('loads only its own files, the zones and the indicators, and touches no clock, network, environment or log', () => {
    expect(files).toEqual(expect.arrayContaining(['levels.ts', 'rules.ts']));
    for (const f of files) {
      const { loads, names } = facts(source(f));
      for (const m of loads) expect(m, `${f} loads ${m}`).toMatch(/^(\.\/(levels|rules|replay)\.js|\.\.\/sr-zones\/[a-z]+\.js|\.\.\/indicators\.js)$/);
      for (const banned of ['process', 'console', 'fetch', 'performance', 'setTimeout', 'setInterval', 'globalThis', 'require', 'Date.now', 'Math.random']) {
        expect(names.has(banned), `${f} mentions ${banned}`).toBe(false);
      }
      const clock = (n: ts.Node): boolean => (ts.isNewExpression(n) && n.expression.getText() === 'Date' && !n.arguments?.length) || ts.forEachChild(n, clock) === true;
      expect(clock(source(f)), `${f} reads the clock`).toBe(false);
    }
  });

  it('the checks above can fail', () => {
    const bad = ts.createSourceFile('x.ts', "import fs from 'node:fs'; const t = Date.now(); import('../db.js');", ts.ScriptTarget.ES2022, true);
    const { loads, names } = facts(bad);
    expect(loads).toEqual(['node:fs', "'../db.js'"]);
    expect(names.has('Date.now')).toBe(true);
  });

  it('nothing the server serves loads it yet', () => {
    const served = ['src/index.ts', 'src/lib/feature-registry.ts', ...readdirSync(join(ROOT, 'src/tools')).filter((f) => f.endsWith('.ts')).map((f) => `src/tools/${f}`)];
    expect(served.length).toBeGreaterThan(5);
    for (const f of served) expect(readFileSync(join(ROOT, f), 'utf8').includes('wake-up/'), f).toBe(false);
  });
});

it('the builders make what they say', () => {
  expect(FOUR % H4).toBe(0);
  expect(bar(0, 2, 1)).toMatchObject({ high: 2, low: 1 });
  expect(CHART_MS['4h']).toBe(H4);
});
