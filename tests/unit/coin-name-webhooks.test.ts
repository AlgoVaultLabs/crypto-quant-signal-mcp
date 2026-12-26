/**
 * coin-name-webhooks.test.ts — webhooks say the usual name, and subscriptions understand it (OPS-COIN-NAMES-W4).
 *
 * The recorded day is W1's fixture, named as the hourly job names it. A call here is what `recordSignal` hands to
 * `onSignalRecorded` after its insert: one per contract of the five exchanges that webhooks rank.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** The queue is read back whole, so this file's database is its own: SQLite, on the Postgres lane too. */
const sharedDatabase = vi.hoisted(() => {
  const url = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  return url;
});
/** The date the switch wave writes into the edge, and a broken look-up. */
const edge = vi.hoisted(() => ({ since: null as number | null, broken: false }));
vi.mock('../../src/lib/coin-name-edge.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/coin-name-edge.js')>();
  return {
    ...real,
    get COIN_NAMES_SINCE() { return edge.since; },
    coinNamesOnceRead: () => { if (edge.broken) throw new Error('broken'); return real.coinNamesOnceRead(); },
  };
});
/** A table of names that answers late. */
const late = vi.hoisted(() => ({ ms: null as number | null, rows: [] as unknown[] }));
vi.mock('../../src/lib/coin-name-store.js', async (orig) => {
  const real = await orig<typeof import('../../src/lib/coin-name-store.js')>();
  return {
    ...real,
    lastRunAt: () => (late.ms === null ? real.lastRunAt() : new Promise((resolve) => { setTimeout(() => resolve(1), late.ms!); })),
    loadNames: () => (late.ms === null ? real.loadNames() : Promise.resolve(late.rows)),
  };
});
const ranked = vi.hoisted(() => new Map<string, string[]>());
vi.mock('../../src/lib/trade-call-scanner.js', async (orig) => ({
  ...(await orig<object>()),
  getTopCoinSet: async (exchange: string, n: number) => new Set((ranked.get(exchange) ?? []).slice(0, n)),
}));

import { venueNativeName } from '../../src/lib/asset-class-detection.js';
import { _useCoinNamesForTest, coinNames } from '../../src/lib/coin-name-edge.js';
import type { CoinNames } from '../../src/lib/coin-name-edge.js';
import type { StoredName } from '../../src/lib/coin-name-store.js';
import { nameContracts } from '../../src/lib/coin-names.js';
import type { ContractFacts } from '../../src/lib/coin-names.js';
import { closeDb, dbQuery, REGIME_RULE_VERSION } from '../../src/lib/performance-db.js';
import { buildPayload, deliverOne } from '../../src/lib/webhook-delivery.js';
import type { DeliveryDeps } from '../../src/lib/webhook-delivery.js';
import { onSignalRecorded, subscriptionMatches } from '../../src/lib/webhook-events.js';
import type { SignalRecordedParams } from '../../src/lib/webhook-events.js';
import { createSubscription, listSubscriptions, pendingDeliveries } from '../../src/lib/webhooks-store.js';
import type { SignalWebhookEventData, WebhookSubscription } from '../../src/lib/webhooks-store.js';
import type { ExchangeId } from '../../src/types.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const fixture = <T>(name: string): T =>
  JSON.parse(gunzipSync(readFileSync(path.join(ROOT, 'tests/fixtures/coin-names', `${name}.json.gz`))).toString('utf8')) as T;

/** The names of the recorded day, as the job stores them. */
function recordedNames(): StoredName[] {
  const contracts = fixture<ContractFacts[]>('contracts');
  const packed = fixture<{ hour: number; closes: Record<string, [number, number, (number | null)[]]> }>('closes');
  const closes = Object.fromEntries(Object.entries(packed.closes).map(([id, [start, first, steps]]) => {
    let level = 100_000;
    const from = packed.hour - 72 + start;
    const later = steps.flatMap((step, i) => (step === null ? [] : [[from + i + 1, ((level += step) * first) / 100_000]]));
    return [id, Object.fromEntries([[from, first], ...later]) as Record<string, number>];
  }));
  const facts = new Map(contracts.map((c) => [`${c.exchange}|${c.symbol}`, c]));
  return nameContracts({ hour: packed.hour, contracts, closes }).rows.map((row) => {
    const { base, display, assetClass } = facts.get(`${row.exchange}|${row.symbol}`)!;
    return { ...row, base, display, assetClass, namedHour: row.name === null ? null : packed.hour, leftHour: null };
  });
}

/** The switch's date in this file, and the time of every call. */
const SWITCHED_AT = Date.parse('2027-01-20T00:00:00Z') / 1000;
const CALLED_AT = SWITCHED_AT + 7 * 86_400;
const FIVE: ExchangeId[] = ['HL', 'BINANCE', 'BYBIT', 'OKX', 'BITGET'];
const home = mkdtempSync(path.join(os.tmpdir(), 'coin-name-webhooks-'));

let DAY: StoredName[];
/** The five exchanges' contracts. */
let CONTRACTS: StoredName[];
/** A contract has no name when the rule gives none, or when its key asks the exchange for another one. */
const nameless = (row: StoredName): boolean => {
  const asked = venueNativeName(row.exchange as ExchangeId, row.key);
  return row.name === null || (asked !== null && asked !== row.symbol);
};

beforeAll(() => {
  process.env.PERFORMANCE_DB_PATH = path.join(home, 'performance.db');
  DAY = recordedNames();
  CONTRACTS = DAY.filter((row) => FIVE.includes(row.exchange as ExchangeId));
});
afterAll(() => {
  closeDb();
  delete process.env.PERFORMANCE_DB_PATH;
  if (sharedDatabase !== undefined) process.env.DATABASE_URL = sharedDatabase;
  rmSync(home, { recursive: true, force: true });
});

let warned: string[];
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: CALLED_AT * 1000 });
  vi.stubEnv('WEBHOOK_DELIVERY_ENABLED', 'true');
  edge.since = SWITCHED_AT;
  edge.broken = false;
  late.ms = null;
  ranked.clear();
  warned = [];
  vi.spyOn(console, 'warn').mockImplementation((line: string) => { warned.push(line); });
  for (const table of ['webhook_subscriptions', 'webhook_deliveries', 'signals']) await dbQuery(`DELETE FROM ${table} RETURNING id`);
});
afterEach(() => {
  _useCoinNamesForTest(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function turn(switchTo: 'on' | 'off', rows: readonly StoredName[] | null = DAY): void {
  vi.stubEnv('COIN_NAMES', switchTo);
  _useCoinNamesForTest(switchTo === 'on' ? rows : null);
}

const idOf = (row: { exchange: string; symbol: string }): string => `${row.exchange}|${row.symbol}`;
const rowOf = (exchange: string, symbol: string): StoredName => DAY.find((row) => idOf(row) === `${exchange}|${symbol}`)!;

const call = (row: StoredName, more: Partial<SignalRecordedParams> = {}): SignalRecordedParams => ({
  coin: row.key, signal: 'BUY', confidence: 70, timeframe: '1h', exchange: row.exchange, priceAtSignal: 12.5,
  signalHash: `0x${idOf(row)}`, regime: null, createdAt: CALLED_AT, ...more,
});

/** One subscription, saved `days` after the switch (before it when negative). */
async function saved(days: number, assets: string[] | null, more: { events?: ('trade_call' | 'regime_shift')[]; timeframes?: string[] } = {}): Promise<number> {
  vi.setSystemTime((SWITCHED_AT + days * 86_400) * 1000);
  const { id } = await createSubscription({
    url: 'https://sink.example.com/hook', events: more.events ?? ['trade_call', 'regime_shift'], tier: 'free', ownerKey: 'free:test',
    assets, timeframes: more.timeframes,
  });
  vi.setSystemTime(CALLED_AT * 1000);
  return id;
}

interface Queued { subscription_id: number; event_id: string; event_type: string; event_data: string }
/** What these calls put into the queue, which is empty again afterwards. */
async function queued(calls: readonly SignalRecordedParams[]): Promise<Queued[]> {
  for (const each of calls) await onSignalRecorded(each);
  const rows = await dbQuery<Queued>('SELECT subscription_id, event_id, event_type, event_data FROM webhook_deliveries ORDER BY id');
  await dbQuery('DELETE FROM webhook_deliveries RETURNING id');
  return rows;
}
const dataOf = (row: { event_data: string }): SignalWebhookEventData => JSON.parse(row.event_data) as SignalWebhookEventData;
const sent = (row: { event_data: string }): Record<string, unknown> => ({ ...buildPayload(dataOf(row), 7).data });

/** The contracts whose key, typed, means another one, everything sharing a text with them, some lots, some codes, the nameless. */
async function awkward(): Promise<StoredName[]> {
  turn('on');
  const names = await coinNames();
  const textsOf = (row: StoredName): (string | null)[] => [row.key, row.call.toUpperCase(), row.name, row.assetName];
  const strangers = CONTRACTS.filter((row) => names.find(row.exchange as ExchangeId, row.key).symbol !== row.symbol);
  expect(strangers.length).toBeGreaterThanOrEqual(4);
  const texts = new Set(strangers.flatMap(textsOf).filter((text) => text !== null));
  return CONTRACTS.filter((row, i) => nameless(row) || textsOf(row).some((text) => text !== null && texts.has(text))
    || (row.name !== row.key && i % 12 === 0) || (row.unit !== 1 && i % 6 === 0) || i % 100 === 0);
}

describe('what is queued and sent (AC1, AC2)', () => {
  it('off: every stored byte is the one from before the names', async () => {
    const id = await saved(-1, null);
    turn('off');
    const [row] = await queued([call(rowOf('BITGET', 'CATUSDT'))]);
    expect(row).toEqual({
      subscription_id: id, event_id: 'call:0xBITGET|CATUSDT', event_type: 'trade_call',
      event_data: '{"type":"trade_call","coin":"CAT","timeframe":"1h","exchange":"BITGET","call":"BUY","confidence":70,"regime":null,'
        + `"price_at_call":12.5,"signal_hash":"0xBITGET|CATUSDT","created_at":${CALLED_AT}}`,
    });
    expect(sent(row).coin).toBe('CAT');
    expect(warned).toEqual([]);
  });

  it('on: one call per contract, each payload says the usual name, ids and stored coin are those of the off run', { timeout: 60_000 }, async () => {
    await saved(-1, null, { events: ['trade_call'] });
    turn('off');
    const before = await queued(CONTRACTS.map((row) => call(row)));
    turn('on');
    const after = await queued(CONTRACTS.map((row) => call(row)));

    const [named, without] = [CONTRACTS.filter((row) => !nameless(row)), CONTRACTS.filter(nameless)];
    expect(before.length).toBe(CONTRACTS.length);
    expect(without.map(idOf).sort()).toEqual(['BINANCE|CATUSDT', 'BITGET|哈基米USDT']);
    expect(after.map((row) => sent(row).coin)).toEqual(named.map((row) => row.name));
    const ofNamed = before.filter((row) => !without.some((r) => row.event_id === `call:0x${idOf(r)}`));
    expect(after.map(({ event_id }) => event_id)).toEqual(ofNamed.map(({ event_id }) => event_id));
    // The stored event is the off run's with one more field, and the payload differs in `coin` alone.
    expect(after.map((row) => { const { name: _name, ...rest } = dataOf(row); return rest; })).toEqual(ofNamed.map(dataOf));
    expect(after.map((row) => ({ ...sent(row), coin: '' }))).toEqual(ofNamed.map((row) => ({ ...sent(row), coin: '' })));
    // One line for each call that isn't sent.
    expect(warned.length).toBe(without.length);
    for (const row of without) expect(warned.filter((line) => line.includes(row.exchange) && line.includes(row.key))).toHaveLength(1);
  });

  it('on: a regime shift keeps its id and its cool-down under the key', async () => {
    const row = rowOf('BITGET', 'CATUSDT');
    await saved(-1, null);
    const record = (regime: string, at: number, hash: string): Promise<unknown> => dbQuery(
      `INSERT INTO signals (coin, signal, confidence, timeframe, exchange, price_at_signal, created_at, signal_hash, regime, regime_rule_version)
       VALUES (?, 'BUY', 70, '1h', ?, 1, ?, ?, ?, ?) RETURNING id`, [row.key, row.exchange, at, hash, regime, REGIME_RULE_VERSION]);
    await record('TRENDING_UP', CALLED_AT - 60, '0xprior');
    const shift = (hash: string): SignalRecordedParams => call(row, { regime: 'RANGING', signalHash: hash });
    turn('off');
    await onSignalRecorded(shift('0xa')); // starts the cool-down before the switch
    turn('on');
    const [, first, ...later] = await queued([shift('0xb')]);
    expect([first.event_id, sent(first).coin]).toEqual([`regime:${row.key}:1h:BITGET:${CALLED_AT}`, row.key]);
    expect(later.map(({ event_id }) => event_id)).toEqual(['call:0xb']);
    const [, fresh] = await queued([shift('0xc')]);
    expect([fresh.event_id, dataOf(fresh).coin, sent(fresh).coin]).toEqual([`regime:${row.key}:1h:BITGET:${CALLED_AT}`, row.key, row.name]);
  });

  it('on, but no names to read: as before the names', async () => {
    await saved(-1, null);
    turn('off');
    const before = await queued([call(rowOf('BITGET', 'CATUSDT')), call(rowOf('BITGET', '哈基米USDT'))]);
    turn('on', null); // this database has no table of names
    expect(await queued([call(rowOf('BITGET', 'CATUSDT')), call(rowOf('BITGET', '哈基米USDT'))])).toEqual(before);
    expect(before).toHaveLength(2);
  });

  /** A stock whose key on BingX is a code. */
  const coded = (): StoredName => DAY.find((row) => row.exchange === 'BINGX' && row.key.startsWith('NCSK') && row.name !== null)!;

  it('on, but no names to read: a code is not queued', async () => {
    await saved(-1, null);
    turn('on', null);
    expect(await queued([call(coded())])).toEqual([]);
    expect(warned.filter((line) => line.includes(coded().key))).toHaveLength(1);
    turn('off');
    expect(await queued([call(coded())])).toHaveLength(1);
  });

  it('on, and the first look after a start takes three seconds: queued then, with its name, for who asked for that name', async () => {
    const [everything, its] = [await saved(1, null), await saved(1, [coded().name!])];
    await saved(1, ['BTC']);
    turn('on', null);
    Object.assign(late, { ms: 3_000, rows: DAY });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: CALLED_AT * 1000 });
    const recorded = onSignalRecorded(call(coded()));
    await vi.advanceTimersByTimeAsync(2_900);
    expect(await pendingDeliveries(10)).toEqual([]);
    await vi.advanceTimersByTimeAsync(100);
    await recorded;
    const rows = await queued([]);
    expect(rows.map((row) => [row.subscription_id, sent(row).coin])).toEqual([[everything, coded().name], [its, coded().name]]);
  });

  it('never throws', async () => {
    await saved(-1, null);
    turn('on');
    edge.broken = true;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(onSignalRecorded(call(rowOf('HL', 'BTC')))).resolves.toBeUndefined();
    expect(errors).toHaveBeenCalledTimes(1);
    expect(await pendingDeliveries(10)).toEqual([]);
  });
});

describe('what a subscription matches (AC3)', () => {
  it('saved before the date: the same deliveries on and off, the nameless aside', { timeout: 60_000 }, async () => {
    const rows = await awkward();
    for (const key of new Set(rows.map((row) => row.key))) await saved(-1, [key]);
    const calls = rows.map((row) => call(row));
    turn('off');
    const before = await queued(calls);
    turn('on');
    const after = await queued(calls);
    const gone = new Set(rows.filter(nameless).map((row) => `call:0x${idOf(row)}`));
    const pairs = (all: Queued[]): string[] => all.map((row) => `${row.subscription_id} ${row.event_id}`);
    expect(gone.size).toBe(2);
    expect(pairs(after)).toEqual(pairs(before.filter((row) => !gone.has(row.event_id))));
  });

  it('saved after it: each usual name gets the contracts the look-up gives for it, on each exchange', { timeout: 60_000 }, async () => {
    const rows = await awkward();
    const names = await coinNames();
    const ids = new Map<string, number>();
    for (const row of rows) if (row.name && !ids.has(row.name)) ids.set(row.name, await saved(1, [row.name]));
    const got = await queued(rows.map((row) => call(row)));
    for (const [word, id] of ids) {
      const meant = rows.filter((row) => !nameless(row) && names.find(row.exchange as ExchangeId, word).symbol === row.symbol);
      expect([word, got.filter((row) => row.subscription_id === id).map(({ event_id }) => event_id)])
        .toEqual([word, meant.map((row) => `call:0x${idOf(row)}`)]);
      expect(meant.length).toBeGreaterThan(0);
    }
  });

  it('every usual name of the day against every contract of the five exchanges', { timeout: 60_000 }, async () => {
    turn('on');
    const names = await coinNames();
    const words = [...new Set(CONTRACTS.filter((row) => !nameless(row)).map((row) => row.name!))];
    const base = { events: ['trade_call'], timeframes: null, min_confidence: null };
    const subs = words.map((word) => ({ ...base, assets: [word], created_at: SWITCHED_AT }) as unknown as WebhookSubscription);
    const wrong: string[] = [];
    let matched = 0;
    for (const exchange of FIVE) {
      const meant = new Map(words.map((word) => [word, names.find(exchange, word).key]));
      for (const row of CONTRACTS.filter((r) => r.exchange === exchange && !nameless(r))) {
        const event = { type: 'trade_call' as const, eventId: 'x', data: { type: 'trade_call' as const, coin: row.key, timeframe: '1h', exchange, created_at: 0 } };
        for (const [i, word] of words.entries()) {
          const does = subscriptionMatches(subs[i], event, undefined, names);
          if (does) matched += 1;
          if (does !== (meant.get(word) === row.key)) wrong.push(`${exchange} ${word} ${row.key}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(matched).toBeGreaterThan(3_000);
  });

  it('`CAT` on Bitget is the coin when saved after the date and Caterpillar when saved before it', async () => {
    const [before, after] = [await saved(-1, ['CAT']), await saved(1, ['CAT'])];
    turn('on');
    const got = await queued([call(rowOf('BITGET', 'CATUSDT')), call(rowOf('BITGET', '1000CATUSDT'))]);
    expect(got.map((row) => [row.subscription_id, row.event_id, sent(row).coin])).toEqual([
      [before, 'call:0xBITGET|CATUSDT', 'CATSTOCK'],
      [after, 'call:0xBITGET|1000CATUSDT', '1000CAT'],
    ]);
  });

  it.each<[string, () => void, string[]]>([
    ['one second before the date', () => { edge.since = SWITCHED_AT + 1; }, ['CATUSDT']],
    ['on the date itself', () => undefined, ['1000CATUSDT']],
    ['without a date', () => { edge.since = null; }, ['CATUSDT']],
    ['switched off', () => turn('off'), ['CATUSDT']],
    ['without names to read', () => turn('on', null), ['CATUSDT']],
  ])('%s', async (_when, arrange, symbols) => {
    await saved(0, ['CAT']);
    turn('on');
    arrange();
    const got = await queued([call(rowOf('BITGET', 'CATUSDT')), call(rowOf('BITGET', '1000CATUSDT'))]);
    expect(got.map(({ event_id }) => event_id)).toEqual(symbols.map((symbol) => `call:0xBITGET|${symbol}`));
  });

  it('top:N goes by the key, timeframes as before, on both sides of the date', async () => {
    const row = rowOf('BITGET', 'CATUSDT');
    ranked.set('BITGET', ['BTC', row.key]);
    const ids = [await saved(-1, ['top:2']), await saved(1, ['top:2']), await saved(1, ['top:2'], { timeframes: ['1h'] })];
    await saved(1, ['top:1']);
    await saved(1, ['top:2'], { timeframes: ['4h'] });
    turn('on');
    const got = await queued([call(row)]);
    expect(got.map((r) => r.subscription_id).sort()).toEqual(ids);
  });

  it('says nothing about words an exchange does not know, and lists the words as they were saved', async () => {
    const words = ['1000pepe', 'NOSUCHCOIN', 'top:5'];
    const id = await saved(1, words);
    turn('on');
    const got = await queued([call(rowOf('HL', 'kPEPE')), call(rowOf('HL', 'BTC'))]);
    expect(got.map((row) => [row.subscription_id, sent(row).coin])).toEqual([[id, '1000PEPE']]);
    expect((await listSubscriptions('free:test')).map(({ assets }) => assets)).toEqual([words]);
    expect(warned).toEqual([]);
  });
});

describe('a delivery tried again (AC4)', () => {
  const bodies: string[] = [];
  const answers = (status: number, sleep: () => void = () => undefined): DeliveryDeps => ({
    egressImpl: (async (_url: string, { body }: { body: string }) => {
      bodies.push(body);
      return { ok: status === 200, status };
    }) as unknown as DeliveryDeps['egressImpl'],
    sleep: async () => sleep(),
    lookup: async () => [{ address: '93.184.216.34', family: 4 }],
  });
  const said = (): unknown[] => bodies.splice(0).map((body) => (JSON.parse(body) as { data: { coin: string } }).data.coin);

  it('says the name it was queued with, whatever the switch says by then', async () => {
    const row = rowOf('BITGET', 'CATUSDT');
    await saved(-1, null);
    turn('on');
    await onSignalRecorded(call(row));
    const [before] = await pendingDeliveries(10);
    const cfg = { maxAttempts: 2, timeoutMs: 1_000, disableAfter: 20, baseBackoffMs: 0 };
    await deliverOne(before, answers(500, () => turn('off')), cfg); // the switch goes off between two tries
    turn('off');
    await deliverOne(before, answers(200), cfg);
    expect(said()).toEqual(['CATSTOCK', 'CATSTOCK', 'CATSTOCK']);

    await onSignalRecorded(call(row, { signalHash: '0xoff' }));
    turn('on');
    const [queuedOff] = await pendingDeliveries(10);
    await deliverOne(queuedOff, answers(200), cfg);
    expect(said()).toEqual(['CAT']);
  });
});
