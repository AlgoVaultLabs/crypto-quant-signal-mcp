/**
 * OPS-LABEL-CAPACITY-TRUTH-W1 — the capacity verdict is taken from what is LABELLED, never from what one run did.
 *
 * The page this retires: 2026-12-23, `unreached_in_danger=BITGET` from a 1-minute catch-up run, about a venue two
 * earlier runs of the same night had labelled in full. Hermetic: SQLite in memory, no network, no host.
 */
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  SERVICE_WINDOW_H,
  UNSERVED_BELOW,
  buildCapacityEnvelope,
  buildGroupsSql,
  buildVenueServiceSql,
  detectCapacityShortfall,
  reportCapacity,
  toVenueService,
  type CapacityReportInput,
  type VenueService,
} from '../../src/scripts/backfill-directional-labels.js';
import { EVAL_CANDLES } from '../../src/scripts/directional-labeler.js';
import { isConforming } from '../../src/lib/detector-envelope.js';
import { maturityHorizonS } from '../../src/lib/pfe-mae.js';
import { SERVED_VENUES } from '../../src/lib/tf-support.js';
import { EXPIRY_REACH_DAYS } from '../../src/lib/venue-candle-reach.js';
import { FRESHNESS_BARRIER_SPEC, sloHoursFor } from '../../src/lib/venue-slo-tiers.js';
import { ROTATION, RUN_END_MS, RUN_START_MS, SUMMARIES, serviceAt } from '../fixtures/label-capacity-2026-12-23.js';

const RECORD_TAG = '[detector-envelope]';
const input: CapacityReportInput = {
  budgetMin: 1, budgetExpired: true, startMs: RUN_START_MS, summaries: SUMMARIES, venueOrder: ROTATION, v1CutUnwritable: 0,
};
const judge = (service: ReadonlyMap<string, VenueService>) =>
  detectCapacityShortfall({ summaries: SUMMARIES, venueOrder: ROTATION, service, measuredAtSec: Math.floor(RUN_END_MS / 1000), budgetExpired: true });
const named = (service: ReadonlyMap<string, VenueService>) => judge(service).unservedInDanger.map((v) => v.venue);

describe('the 2026-12-23 page, in both directions', () => {
  it('BITGET was labelled by an earlier run of the night: this run never reached it, and it is not named', () => {
    const cap = judge(serviceAt(RUN_END_MS));
    // The long tail is really short of capacity that night and stays reported. No FULL-panel venue is.
    expect(cap.unservedInDanger.map((v) => v.venue)).toEqual(['BINGX', 'WEEX', 'HTX', 'HL', 'PHEMEX', 'XT']);
    expect(cap.verdict).toBe('FAIL');
    expect(cap.runOutcome).toBe('global-budget');
  });

  it('the SAME run names BITGET when its rows are really unlabelled', () => {
    const cap = judge(serviceAt(RUN_END_MS, { BITGET: [2171, 260, 20] }));
    expect(cap.unservedInDanger).toContainEqual({ venue: 'BITGET', labelledPct: 11 });
  });

  it('a venue the run REACHED and left after a few groups is named too (KUCOIN, 2026-09-14)', () => {
    // BINANCE has a summary here: 4 of 1,594 groups. The route called that "reached".
    expect(named(serviceAt(RUN_END_MS, { BINANCE: [1312, 0, 26] }))).toContain('BINANCE');
  });

  it('the floor is one half, exclusive', () => {
    expect(UNSERVED_BELOW).toBe(0.5);
    expect(named(serviceAt(RUN_END_MS, { BITGET: [1000, 500, 20] }))).not.toContain('BITGET');
    expect(named(serviceAt(RUN_END_MS, { BITGET: [1000, 499, 20] }))).toContain('BITGET');
  });

  it('no label at all in the scanned range counts as older than any SLO', () => {
    const service = serviceAt(RUN_END_MS);
    service.set('MEXC', { due: 1862, labelled: 0, newestLabelled: null });
    expect(named(service)).toContain('MEXC');
  });
});

describe('a verdict that measured nothing is INDETERMINATE, never PASS', () => {
  const complete = SUMMARIES.map((s) => ({ ...s, outcome: 'complete' as const }));
  const verdict = (service: ReadonlyMap<string, VenueService>, venueOrder = ['OKX', 'BYBIT', 'BINANCE']) =>
    detectCapacityShortfall({ summaries: complete, venueOrder, service, measuredAtSec: Math.floor(RUN_END_MS / 1000), budgetExpired: false });

  it('an empty read, or nothing due', () => {
    expect(verdict(new Map())).toMatchObject({ verdict: 'INDETERMINATE', dueRows: 0 });
    const nothingDue = new Map(['OKX', 'BYBIT', 'BINANCE'].map((v) => [v, { due: 0, labelled: 0, newestLabelled: null }]));
    expect(verdict(nothingDue)).toMatchObject({ verdict: 'INDETERMINATE', dueRows: 0 });
  });

  it('due rows of venues this run was not asked about do not count as measured', () => {
    expect(verdict(serviceAt(RUN_END_MS), ['NOT-IN-THE-READ'])).toMatchObject({ verdict: 'INDETERMINATE', dueRows: 0 });
    expect(verdict(serviceAt(RUN_END_MS))).toMatchObject({ verdict: 'PASS', dueRows: 1098 + 1206 + 1312 });
  });
});

describe('the read behind the verdict (executed on SQLite)', () => {
  const T = 1_800_000_000; // the run's start
  const H = 3600;
  const M3 = maturityHorizonS('3m') as number;
  const D1 = maturityHorizonS('1d') as number;
  let db: InstanceType<typeof Database>;
  let id = 0;
  const put = (exchange: string, createdAt: number, o: { tf?: string; signal?: string; pfe?: number | null; spec?: string } = {}) => {
    id += 1;
    db.prepare('INSERT INTO signals VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, exchange, o.tf ?? '3m', o.signal ?? 'BUY', createdAt, o.pfe === undefined ? 1 : o.pfe);
    if (o.spec) db.prepare('INSERT INTO directional_labels VALUES (?, ?)').run(id, o.spec);
  };
  const read = () => toVenueService(db.prepare(buildVenueServiceSql(T).text).all() as Parameters<typeof toVenueService>[0]);

  beforeEach(() => {
    db = new Database(':memory:');
    db.exec('CREATE TABLE signals (id INTEGER, exchange TEXT, timeframe TEXT, signal TEXT, created_at INTEGER, pfe_return_pct REAL)');
    db.exec('CREATE TABLE directional_labels (signal_id INTEGER, barrier_spec TEXT)');
    db.exec("CREATE TABLE venues (exchange_id TEXT, status TEXT); INSERT INTO venues VALUES ('OKX','active'), ('EDGEX','retired')");
  });
  afterEach(() => { db.close(); });

  it('a row is due from the instant its horizon ends, inside (start - 24 h, start]', () => {
    put('OKX', T - M3);                              // due exactly at the start: in
    put('OKX', T - M3 + 1);                          // due one second later: not yet
    put('OKX', T - SERVICE_WINDOW_H * H - M3 + 1);   // first second of the window: in
    put('OKX', T - SERVICE_WINDOW_H * H - M3);       // the night before: out
    expect(read().get('OKX')).toEqual({ due: 2, labelled: 0, newestLabelled: null });
  });

  it("the slowest timeframe's due rows are inside the scan", () => {
    put('OKX', T - SERVICE_WINDOW_H * H - D1 + 1, { tf: '1d', spec: FRESHNESS_BARRIER_SPEC });
    expect(read().get('OKX')).toMatchObject({ due: 1, labelled: 1 });
  });

  it('only what the worklist would offer counts, and only the watched spec labels it', () => {
    put('OKX', T - H, { spec: FRESHNESS_BARRIER_SPEC });
    put('OKX', T - H, { spec: 'another-spec' });
    put('OKX', T - H, { signal: 'HOLD' });
    put('OKX', T - H, { pfe: null });
    put('OKX', T - H, { tf: '1m' });
    put('EDGEX', T - H);
    expect([...read()]).toEqual([['OKX', { due: 2, labelled: 1, newestLabelled: T - H }]]);
  });

  it('the newest label is the newest one there is, also when its row was not due in the window', () => {
    put('OKX', T - 60 * H, { spec: FRESHNESS_BARRIER_SPEC });
    put('OKX', T - H);
    expect(read().get('OKX')).toEqual({ due: 1, labelled: 0, newestLabelled: T - 60 * H });
    put('OKX', T + 60, { spec: FRESHNESS_BARRIER_SPEC });
    expect(read().get('OKX')).toEqual({ due: 1, labelled: 0, newestLabelled: T + 60 });
  });

  it('PG hands COUNT and MAX back as strings', () => {
    expect(toVenueService([{ exchange: 'OKX', due: '10', labelled: '4', newest_labelled: '1800000000' }]).get('OKX'))
      .toEqual({ due: 10, labelled: 4, newestLabelled: 1_800_000_000 });
  });

  it('the scan reaches further back than every SLO, so "no label in it" always means "in breach"', () => {
    const scanFrom = Number(/s\.created_at > (\d+) GROUP BY/.exec(buildVenueServiceSql(T).text)?.[1]);
    const shortest = Math.max(...SERVED_VENUES.map((v) => sloHoursFor(v)));
    expect(shortest).toBeGreaterThanOrEqual(24);
    expect((T - scanFrom) / H).toBeGreaterThan(shortest);
  });

  it('a due row can still be labelled: its candles are inside every venue\'s reach', () => {
    const tooShort: string[] = [];
    for (const [venue, tfs] of Object.entries(EXPIRY_REACH_DAYS)) {
      for (const [tf, days] of Object.entries(tfs)) {
        if (tf in EVAL_CANDLES && days * 86_400 < SERVICE_WINDOW_H * H + (maturityHorizonS(tf) as number)) tooShort.push(`${venue} ${tf}`);
      }
    }
    expect(tooShort).toEqual([]);
  });

  it('the worklist and the measure project the ONE eligibility list', () => {
    const eligibility = (sql: string) => /WHERE ((?:(?!WHERE \().)*?) AND s\.created_at > \d+ GROUP BY/.exec(sql.slice(sql.indexOf('FROM signals s')))?.[1];
    const worklist = eligibility(buildGroupsSql({ lookbackCutoff: 1, nowSec: T }).text);
    expect(worklist).toContain("status = 'retired'");
    expect(eligibility(buildVenueServiceSql(T).text)).toBe(worklist);
  });
});

describe('the record', () => {
  const env = () => buildCapacityEnvelope({ ...input, service: serviceAt(RUN_END_MS), producedAtMs: RUN_END_MS });

  it('conforms, and says what was measured: the window the rows were due in, and when it was made', () => {
    const e = env();
    expect(isConforming(e)).toBe(true);
    expect(e.run_id).toBe('dwr-2026-12-23T05:59:35.404Z');
    expect(e.observation_window).toEqual({ from: '2026-12-22T05:59:35.404Z', to: '2026-12-23T05:59:35.404Z' });
    expect(e.produced_at).toBe('2026-12-23T06:00:36.000Z');
    // The paged record's window ended 0.4 s BEFORE it began, and it was "produced" before its own run started.
    expect(Date.parse(e.observation_window.from)).toBeLessThan(Date.parse(e.observation_window.to));
    expect(Date.parse(e.observation_window.to)).toBeLessThanOrEqual(Date.parse(e.produced_at));
  });

  it('carries the names under the key the installed canary reads, the share of each, and the denominator', () => {
    expect(env().evidence).toMatchObject({
      unreached_in_danger: 'BINGX,WEEX,HTX,HL,PHEMEX,XT',
      unreached_count: 6,
      labelled_pct: 'BINGX:0,WEEX:0,HTX:0,HL:3,PHEMEX:0,XT:0',
      due_rows: 19_105,
      venues_reached: 3,
      venues_total: 15,
      budget_expired: true,
    });
    expect(env().counts).toEqual({ v1CutUnwritable: 0 });
  });
});

describe('reportCapacity prints one record or a refusal, and never ends the run', () => {
  let out: string[];
  let err: string[];
  beforeEach(() => {
    out = []; err = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.join(' ')); });
    vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { err.push(a.join(' ')); });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('a good read: exactly one line under the record tag, and it is the record', async () => {
    const asked: number[] = [];
    await reportCapacity(input, async (startSec) => { asked.push(startSec); return serviceAt(RUN_END_MS); });
    expect(asked).toEqual([Math.floor(RUN_START_MS / 1000)]);
    const tagged = [...out, ...err].filter((l) => l.includes(RECORD_TAG));
    expect(tagged).toHaveLength(1);
    expect(JSON.parse(tagged[0].slice(RECORD_TAG.length)).run_id).toBe('dwr-2026-12-23T05:59:35.404Z');
  });

  const refusals: Array<[string, () => Promise<Map<string, VenueService>>, string]> = [
    ['fails', () => Promise.reject(new Error('relation does not exist')), 'relation does not exist'],
    ['hangs', () => new Promise(() => {}), 'label read exceeded 20 ms'],
    ['fails after the cap', () => new Promise((_, reject) => { setTimeout(() => reject(new Error('late')), 40); }), 'label read exceeded 20 ms'],
  ];
  for (const [how, readService, reason] of refusals) {
    it(`a read that ${how}: no record, a refusal under its own tag, no throw`, async () => {
      await expect(reportCapacity(input, readService, 20)).resolves.toBeUndefined();
      await new Promise((r) => { setTimeout(r, 50); }); // a late rejection would surface here as an unhandled error
      expect(out).toEqual([]);
      expect(err).toHaveLength(1);
      expect(err[0]).toContain(reason);
      expect(err[0]).toContain('[detector-envelope-refused]');
      expect(err[0]).not.toContain(RECORD_TAG);
    });
  }
});
