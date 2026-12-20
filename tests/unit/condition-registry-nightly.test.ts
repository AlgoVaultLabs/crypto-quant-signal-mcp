// AOE-CONDITION-NIGHTLY-W1 (ARC-AOE-AUTOTUNE T12) — the incremental nightly scorer against its oracle.
//
// The oracle is T6's landed `liveRun` (registry-live.ts). Each fixture case runs four nights three ways — the oracle
// fresh each night, the incremental scorer once on an empty store at the last night (a), and the incremental scorer
// night by night on one store (b) — and every night's plan (score rows byte for byte, every powered window's trade rows)
// must be the oracle's. The mutant table (spec CH1) names the test each mutant turns red.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { BYBIT_LIMIT, nightlyIo, tokenBucket } from '../../src/scripts/expectancy/registry/nightly-archive.js';
import { decodeCalls, decodeDraws, encodeCalls, encodeDraws, encodeFacts, encodeIds, factOf, memoryStore, overlayStore, pgStore, type MemoryStore, type NightlyStore, type RawPart } from '../../src/scripts/expectancy/registry/nightly-store.js';
import { liveArchiveSource } from '../../src/scripts/expectancy/registry/registry-archive.js';
import { liveRun, type LiveResult, type WritePlan, type Written } from '../../src/scripts/expectancy/registry/registry-live.js';
import { nightlyRun, type NightlyResult } from '../../src/scripts/expectancy/registry/registry-nightly.js';
import { powerTaskOf, windowOf } from '../../src/scripts/expectancy/registry/nightly-tasks.js';
import { WORKER_HEAP_MB, WorkerFailure, inlinePool, processPool, type NightlyPool } from '../../src/scripts/expectancy/registry/nightly-pool.js';
import { eraStepper, erasOf } from '../../src/scripts/expectancy/registry/registry-score.js';
import { LIVE_SEAL_UNTIL_MS } from '../../src/scripts/expectancy/registry/registry-spec.js';
import { fetchBybitMonth } from '../../src/scripts/expectancy/bench/bench-bybit.js';
import { FUNDING_MAX_GAP_MS } from '../../src/scripts/expectancy/bench/bench-sim.js';
import type { Db } from '../../src/scripts/expectancy/registry/registry-db.js';
import { DAY, HOUR, MIN } from '../fixtures/condition-registry/fixtures.js';
import {
  C, CH, CONDITIONS, NIGHTS, R, RHO, binanceAt, bybitMonthAt, bybitRestAt, fakeClock, pagesOf, rowsAt, worldRows, type WorldOpts,
} from '../fixtures/condition-registry/nightly-world.js';

const ROOT = join(__dirname, '..', '..');
const dirs: string[] = [];
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const fakeWrite = async (p: WritePlan): Promise<Written> => ({ conditions: p.conditions.length, trades: p.items.reduce((n, x) => n + x.trades.length, 0), scores: p.items.length });

async function oracleNight(o: WorldOpts, nightMs: number): Promise<LiveResult> {
  const archive = liveArchiveSource(tmp('t12-o-'), nightMs, { fetchOne: binanceAt(nightMs, o), fetchBybitMonth: bybitMonthAt(nightMs, o) });
  try {
    return await liveRun({ nowMs: nightMs, source: 'db', rows: rowsAt(worldRows(o), nightMs), conditions: CONDITIONS, archive, rho: RHO, R, write: fakeWrite, log: () => undefined });
  } finally { await archive.close(); }
}
interface T12 { store: NightlyStore; root: string; binance: string[]; bybit: string[] }
const t12Of = (store: NightlyStore = memoryStore()): T12 => ({ store, root: tmp('t12-n-'), binance: [], bybit: [] });
async function t12Night(o: WorldOpts, nightMs: number, s: T12, more: { trades?: 'none' | 'all'; write?: null; store?: NightlyStore; pool?: NightlyPool } = {}): Promise<NightlyResult> {
  const clock = fakeClock(nightMs);
  const io = nightlyIo(s.root, { clock, getJson: bybitRestAt(clock, { ...o, nightMs }, s.bybit), fetchOne: binanceAt(nightMs, o, s.binance) });
  const archive = liveArchiveSource(s.root, 0, io);
  try {
    return await nightlyRun({
      nowMs: nightMs, rows: pagesOf(rowsAt(worldRows(o), nightMs)), conditions: CONDITIONS, archive, io, rho: RHO, R,
      store: more.store ?? s.store, write: more.write === null ? null : fakeWrite, log: () => undefined, trades: more.trades ?? 'all', pool: more.pool,
    });
  } finally { await archive.close(); }
}
/** The token up to `written=` (the incremental scorer counts its records there and adds a tail). A failed load's
 *  message names the request that failed — a month query for the oracle, a range query here — so it is left out. */
const head = (line: string): string => line.slice(0, line.indexOf(' written=')).replace(/archive load failed — [^;]*;/, 'archive load failed — …;');
const scoresOf = (p: WritePlan): string => JSON.stringify(p.items.map((i) => i.score));

function expectSamePlan(t: NightlyResult, o: LiveResult): void {
  expect(scoresOf(t.plan)).toBe(scoresOf(o.plan));
  expect(t.plan.items.map((i) => i.score)).toEqual(o.plan.items.map((i) => i.score));
  expect(t.plan.items.map((i) => i.trades)).toEqual(o.plan.items.map((i) => i.trades));
  expect(t.plan.conditions.map((c) => c.id)).toEqual(o.plan.conditions.map((c) => c.id));
  expect(head(t.line)).toBe(head(o.line));
  expect(t.code).toBe(o.code);
}

// ══ AC1.2: three-way parity on every fixture case ══════════════════════════════════════════════════════════════════
const CASES: Array<[string, WorldOpts]> = [
  ['a call pending for two nights, then published (BYBIT 72 h hold)', {}],
  ['a late month file: unpublished past 62 days on night 0, published on night 1', { lateMonth: true }],
  ['a failed coin load on night 2 (no row), night 3 catches up', { fail: { coin: 'CCC', nightMs: NIGHTS[2] } }],
  ['a new rule_config_id mid-fixture (a new era)', { era: true }],
  ['the cache wiped between nights', {}],
];
describe('AC1.2 three-way parity at W = 2 worker processes: the oracle, (a) one run on an empty store, (b) night by night', () => {
  // Ruling Q6 → A: the parity runs through the real pool — 2 child processes, the tasks and results crossing the
  // process boundary — so the bytes compared are the bytes the nightly writes.
  let W2: NightlyPool;
  beforeAll(async () => { W2 = processPool(2); }, 60_000);
  afterAll(async () => { await W2.close(); }, 60_000);
  for (const [name, o] of CASES) {
    it(name, async () => {
      const b = t12Of(), wipe = name.startsWith('the cache wiped');
      const nights: Array<{ o: LiveResult; t: NightlyResult }> = [];
      for (const n of NIGHTS) {
        if (wipe) rmSync(b.root, { recursive: true, force: true });
        nights.push({ o: await oracleNight(o, n), t: await t12Night(o, n, b, { pool: W2 }) });
      }
      for (const { o: or, t } of nights) expectSamePlan(t, or);
      const a = await t12Night(o, NIGHTS[3], t12Of(), { pool: W2 });
      expectSamePlan(a, nights[3].o);
      // The fixture exercises what it names: READ windows with trades, and the case's own mark.
      const last = nights[3].o.plan;
      expect(last.items.some((i) => i.score.status === 'READ' && i.trades.length > 0)).toBe(true);
      if (name.startsWith('a call pending')) {
        const p72 = nights.map((x) => x.o.plan.items.find((i) => i.score.conditionId === C.cLong72.id)!.score.pending);
        expect(p72[0]).toBeGreaterThan(0);
        expect(p72[3]).toBeLessThan(p72[0]);
      }
      if (name.startsWith('a late month')) {
        const drops0 = JSON.parse(nights[0].o.plan.items.find((i) => i.score.conditionId === C.aLong.id)!.score.drops) as Record<string, number>;
        expect(drops0.unpublished).toBeGreaterThan(0);
        expect(nights[1].o.plan.items.find((i) => i.score.conditionId === C.aLong.id)!.score.status).toBe('READ');
      }
      if (name.startsWith('a failed')) {
        expect(nights[2].t.code).toBe(3);
        expect(nights[2].t.plan.items.some((i) => i.score.conditionId === C.cLong.id)).toBe(false);
        expect(nights[3].t.plan.items.find((i) => i.score.conditionId === C.cLong.id)!.score.status).toBe('READ');
      }
    }, 300_000);
  }
});

// ══ ruling Q6 → A: the pool (mutants 22, 23) ══════════════════════════════════════════════════════════════════════
describe('the pool: W = 2 worker processes, each under heap 1024; results kept by task; a worker that dies fails the night', () => {
  it('mutant 23: the rows do not depend on which task finishes first — tasks finishing in a permuted order give the oracle\'s plan', async () => {
    const permuted = (): NightlyPool => inlinePool({ size: 2, delay: (n) => [9, 0, 4, 13, 1, 7, 2][n % 7] });
    for (const o of [{}, { era: true }] as WorldOpts[]) {
      const b = t12Of();
      for (const n of NIGHTS) expectSamePlan(await t12Night(o, n, b, { pool: permuted() }), await oracleNight(o, n));
    }
  }, 300_000);

  it('mutant 22: a worker that dies fails the whole night — one INDETERMINATE line, exit 3, no score row written', async () => {
    const dying = (at: 'power' | 'score'): NightlyPool => {
      const p = inlinePool();
      let dead = false;
      const run = (t: { kind: string }): Promise<unknown> => {
        if (dead || t.kind === at) { dead = true; return Promise.reject(new WorkerFailure('worker 4242 exited (code none, signal SIGKILL) during a task')); }
        return p.run(t as never);
      };
      return { ...p, run: run as NightlyPool['run'] };
    };
    for (const at of ['power', 'score'] as const) {
      const s = t12Of(), clock = fakeClock(NIGHTS[3]), lines: string[] = [], written: WritePlan[] = [];
      const io = nightlyIo(s.root, { clock, getJson: bybitRestAt(clock, { nightMs: NIGHTS[3] }), fetchOne: binanceAt(NIGHTS[3], {}) });
      const archive = liveArchiveSource(s.root, 0, io);
      try {
        const r = await nightlyRun({
          nowMs: NIGHTS[3], rows: pagesOf(rowsAt(worldRows(), NIGHTS[3])), conditions: CONDITIONS, archive, io, rho: RHO, R, store: s.store,
          write: async (p) => { written.push(p); return fakeWrite(p); }, log: (l) => lines.push(l), pool: dying(at),
        });
        expect(r.code).toBe(3);
        expect(r.line).toMatch(/^CONDITION_SCORER_VERDICT=INDETERMINATE — a worker process failed, so nothing is written — worker 4242 exited/);
        expect(lines.filter((l) => l.startsWith('CONDITION_SCORER_VERDICT=')).length).toBe(1);
        expect(written).toEqual([]);
        expect(r.plan.items).toEqual([]);
      } finally { await archive.close(); }
    }
  }, 120_000);

  it('every worker is a child process under --max-old-space-size=1024, and reports its own peaks', async () => {
    const pool = processPool(2);
    try {
      await pool.init({ R, rho: RHO });
      const st = await pool.stats();
      expect(st.length).toBe(2);
      expect(new Set(st.map((x) => x.pid)).size).toBe(2);
      for (const x of st) {
        expect(x.pid).not.toBe(process.pid);
        expect(x.execArgv).toContain(`--max-old-space-size=${WORKER_HEAP_MB}`);
        // V8's limit is the old space (the flag) plus the young generation's semispaces; a default child's is ~2–4 GB.
        expect(x.heapLimitMb).toBeGreaterThanOrEqual(1024);
        expect(x.heapLimitMb).toBeLessThan(1300);
        expect(x.maxRssKb).toBeGreaterThan(0);
      }
      expect(WORKER_HEAP_MB).toBe(1024);
    } finally { await pool.close(); }
  }, { timeout: 120_000 });

  it('a worker that runs out of heap, or is killed, fails the task in flight and every later one with WorkerFailure', async () => {
    const big = Array.from({ length: 400_000 }, (_, i) => [20_000 + (i % 300), C.aLong.bracket.stop, `C${i % 50}`] as [number, number, string]);
    const small = processPool(1, { heapMb: 96 });
    try {
      await small.init({ R, rho: RHO });
      await expect(small.run(powerTaskOf(C.aLong, big))).rejects.toBeInstanceOf(WorkerFailure);
      await expect(small.run(powerTaskOf(C.aLong, big.slice(0, 10)))).rejects.toBeInstanceOf(WorkerFailure);
    } finally { await small.close(); }
    const killed = processPool(1);
    try {
      await killed.init({ R, rho: RHO });
      const [{ pid }] = await killed.stats();
      process.kill(pid, 'SIGKILL');
      await expect(killed.run(powerTaskOf(C.aLong, big.slice(0, 10)))).rejects.toBeInstanceOf(WorkerFailure);
    } finally { await killed.close(); }
  }, { timeout: 180_000 });
});

// ══ design items 1, 3, 5, 7: incremental, eras, bounded, unchanged (mutants 1–3, 5–9) ══════════════════════════════
describe('design item 1: a night simulates only what the store lacks, and reads the rest back', () => {
  it('mutants 1 and 2: a stored record is read back, never re-simulated — a tampered record is what the next night scores', async () => {
    const s = t12Of();
    const first = await t12Night({}, NIGHTS[0], s);
    expect(first.counts.newRecords).toBeGreaterThan(0);
    // Tamper one stored call record of the BYBIT incumbent's group: the next night must carry it, byte for byte.
    const mem = s.store as MemoryStore;
    const group = [...mem.partRows.entries()].find(([k]) => k.startsWith('BYBIT|5m|') && k.endsWith('|S2@0.5h'))!;
    const part = [...group[1].values()].find((p) => p.calls.length > 0)!;
    part.calls[0] = { ...part.calls[0], markPct: 123.456, kind: 2, exitOffMin: 30 };
    const tamperedId = String(part.callIds[0]);
    const again = await t12Night({}, NIGHTS[0], s);
    expect(again.counts.newRecords).toBe(0);
    expect(again.counts.newFacts).toBe(0);
    const tr = again.plan.items.find((i) => i.score.conditionId === C.cLong.id)!.trades.find((t) => t.arm === 0 && t.callKey === tamperedId)!;
    expect(tr.markPct).toBe(123.456);
    expect(again.counts.readBack).toBeGreaterThan(0);
  }, 120_000);

  it('the next night simulates only the new calls and the newly matured ones', async () => {
    const s = t12Of();
    const n0 = await t12Night({}, NIGHTS[0], s), n1 = await t12Night({}, NIGHTS[1], s), fresh = await t12Night({}, NIGHTS[1], t12Of());
    expect(n1.counts.newRecords).toBeGreaterThan(0);
    expect(n1.counts.newRecords).toBeLessThan(fresh.counts.newRecords);
    expect(n0.counts.newRecords + n1.counts.newRecords).toBe(fresh.counts.newRecords);
  }, 120_000);

  it('mutant 3: a cached published day is never fetched again — a rerun asks Binance nothing published and Bybit only the unclosed tail', async () => {
    const s = t12Of();
    await t12Night({}, NIGHTS[1], s);
    s.binance.length = 0; s.bybit.length = 0;
    const r = await t12Night({}, NIGHTS[1], s);
    expect(r.code).toBe(0);
    // Binance: only files the venue has not published (still absent) are asked again.
    for (const k of s.binance) {
      const period = k.split('|')[2];
      const end = period.length === 7 ? Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 1) + 2 * DAY : Date.parse(`${period}T00:00:00Z`) + DAY + 6 * 3_600_000;
      expect(end).toBeGreaterThan(NIGHTS[1]);
    }
    // Bybit: every kline request starts inside the last ten minutes before the night; every funding request at the
    // funding edge, max(8 h + 1 min, interval) before the first run's clock (the cached days are never asked).
    expect(s.bybit.length).toBeGreaterThan(0);
    for (const k of s.bybit) {
      const from = Number(k.split('|')[2]);
      if (k.startsWith('/v5/market/kline|')) expect(from).toBeGreaterThanOrEqual(NIGHTS[1] - 10 * MIN);
      else { expect(from).toBeGreaterThanOrEqual(NIGHTS[1] - FUNDING_MAX_GAP_MS); expect(from).toBeLessThan(NIGHTS[1] - FUNDING_MAX_GAP_MS + 10 * MIN); }
    }
    expect(r.line).toMatch(/ bybit_requests=\d+ fetched_bytes=\d+ run=/);
  }, 120_000);

  it('mutant 8: a pending call is revisited every night until its archive lands (the 72 h hold)', async () => {
    const s = t12Of(), pending: number[] = [];
    for (const n of NIGHTS) pending.push((await t12Night({}, n, s)).plan.items.find((i) => i.score.conditionId === C.cLong72.id)!.score.pending);
    expect(pending[0]).toBeGreaterThan(pending[3]);
    const n3 = await t12Night({}, NIGHTS[3], t12Of());
    expect(n3.plan.items.find((i) => i.score.conditionId === C.cLong72.id)!.score).toEqual((await t12Night({}, NIGHTS[3], s)).plan.items.find((i) => i.score.conditionId === C.cLong72.id)!.score);
  }, 120_000);

  it('review-1 finding 2: a draws-only extension on a night whose archive ends inside the stratum\'s hold errors its conditions and stores nothing', async () => {
    const s = t12Of();
    await t12Night({}, NIGHTS[1], s);
    // Cut back the stored draw stream of a stratum that matured after NIGHTS[0] (2027-02-10; its 0.5 h hold ends
    // 2027-02-11T00:30Z): its calls are all stored, so the next night extends its draws only.
    const parts = (s.store as MemoryStore).partRows.get('BYBIT|5m|long|S2@0.5h')!;
    const part = [...parts.values()].find((p) => p.dayMs === Date.UTC(2027, 1, 10) && p.calls.length > 0 && p.draws.length > 0)!;
    part.draws = [];
    const before = [...parts.keys()];
    // The archive reaches only NIGHTS[0] — a wiped cache refetched from a venue serving less — so it ends inside that hold.
    const clock = fakeClock(NIGHTS[0]), root = tmp('t12-short-');
    const io = nightlyIo(root, { clock, getJson: bybitRestAt(clock, { nightMs: NIGHTS[0] }), fetchOne: binanceAt(NIGHTS[0], {}) });
    const archive = liveArchiveSource(root, 0, io);
    let r: NightlyResult;
    try {
      r = await nightlyRun({ nowMs: NIGHTS[1], rows: pagesOf(rowsAt(worldRows({}), NIGHTS[1])), conditions: CONDITIONS, archive, io, rho: RHO, R, store: s.store, write: fakeWrite, log: () => undefined, trades: 'all' });
    } finally { await archive.close(); }
    expect(r.code).toBe(3);
    expect(r.line).toMatch(/BYBIT\|CCC: the stratum of 2027-02-10 \(BYBIT\|5m\|long\|S2@0\.5h\) needs the archive to 2027-02-11T00:30:00\.000Z/);
    expect(r.plan.items.map((i) => i.score.conditionId)).not.toContain(C.cLong.id);
    expect([...parts.keys()]).toEqual(before);
  }, 120_000);

  it('review-2 finding 2: pass 1\'s load of a coin held no data and pass 2\'s does — the line still names the stratum', async () => {
    const s = t12Of();
    await t12Night({}, NIGHTS[1], s);
    const parts = (s.store as MemoryStore).partRows.get('BYBIT|5m|long|S2@0.5h')!;
    [...parts.values()].find((p) => p.dayMs === Date.UTC(2027, 1, 10) && p.calls.length > 0 && p.draws.length > 0)!.draws = [];
    const before = [...parts.keys()];
    const clock = fakeClock(NIGHTS[2]), io = nightlyIo(s.root, { clock, getJson: bybitRestAt(clock, { nightMs: NIGHTS[2] }), fetchOne: binanceAt(NIGHTS[2], {}) });
    const inner = liveArchiveSource(s.root, 0, io), loads: string[] = [];
    // The coin's first load (pass 1's, for its new calls) holds no data from its t0; the next (pass 2's) has data.
    const archive = {
      load: async (venue: string, coin: string, fromMs: number, wantEndMs: number) => {
        loads.push(`${venue}|${coin}`);
        if (venue === 'BYBIT' && coin === 'CCC' && loads.filter((x) => x === 'BYBIT|CCC').length === 1) return { cd: null, availEndMs: -Infinity, why: 'no 1 m bar from its t0' };
        return inner.load(venue, coin, fromMs, wantEndMs);
      },
    };
    let r: NightlyResult;
    try {
      r = await nightlyRun({ nowMs: NIGHTS[2], rows: pagesOf(rowsAt(worldRows({}), NIGHTS[2])), conditions: CONDITIONS, archive, io, rho: RHO, R, store: s.store, write: fakeWrite, log: () => undefined, trades: 'all' });
    } finally { await inner.close(); }
    expect(loads.filter((x) => x === 'BYBIT|CCC').length).toBe(2);
    expect(r.code).toBe(3);
    expect(r.line).toMatch(/BYBIT\|CCC: the stratum of \d{4}-\d{2}-\d{2} \(BYBIT\|[^)]+\) needs the archive to [^;]+; pass 2's ends at -Infinity/);
    expect(r.line).not.toMatch(/Invalid time value/);
    expect([...parts.keys()]).toEqual(before);
  }, 120_000);

  it('mutant 7: a failed coin load writes no row for any condition that coin touches, and the run is INDETERMINATE', async () => {
    const o = { fail: { coin: 'CCC', nightMs: NIGHTS[0] } }, written: WritePlan[] = [];
    const s = t12Of(), clock = fakeClock(NIGHTS[0]);
    const io = nightlyIo(s.root, { clock, getJson: bybitRestAt(clock, { ...o, nightMs: NIGHTS[0] }), fetchOne: binanceAt(NIGHTS[0], o) });
    const archive = liveArchiveSource(s.root, 0, io);
    const r = await nightlyRun({ nowMs: NIGHTS[0], rows: pagesOf(rowsAt(worldRows(o), NIGHTS[0])), conditions: CONDITIONS, archive, io, rho: RHO, R, store: s.store, write: async (p) => { written.push(p); return fakeWrite(p); }, log: () => undefined });
    await archive.close();
    expect(r.code).toBe(3);
    expect(r.line).toMatch(/^CONDITION_SCORER_VERDICT=INDETERMINATE — 3 condition\(s\) not scored: BYBIT\|CCC: archive load failed/);
    const ids = written[0].items.map((i) => i.score.conditionId);
    for (const c of [C.cLong, C.cLong72, CH.cFloor]) expect(ids).not.toContain(c.id);
    expect(ids).toContain(C.aLong.id);
    expect([...(s.store as MemoryStore).partRows.keys()].some((k) => k.startsWith('BYBIT|'))).toBe(false);
  }, 120_000);
});

describe('design item 3: eras are the era rule (mutants 5, 6)', () => {
  it('mutant 6: a v2/v3 mix under one rule_config_id is ONE era — verdict_rule_version is a row stamp', () => {
    const rows = worldRows().filter((r) => r.exchange === 'BYBIT');
    expect(new Set(rows.map((r) => r.verdictRuleVersion))).toEqual(new Set([2, 3]));
    expect(new Set(erasOf(rows).values())).toEqual(new Set(['e1:cfgA']));
    const step = eraStepper();
    expect(new Set(rows.map((r) => step(r)))).toEqual(new Set(['e1:cfgA']));
  });

  it('mutant 5: a new rule_config_id opens a new era — its window is never pooled with the old one, whose trades keep their era', async () => {
    const r = await t12Night({ era: true }, NIGHTS[3], t12Of());
    const it0 = r.plan.items.find((i) => i.score.conditionId === C.cLong.id)!;
    expect(it0.score.era).toBe('e2:cfgB');
    expect(it0.score.status).toBe('UNDERPOWERED');
    expect(new Set(it0.trades.map((t) => t.era))).toEqual(new Set(['e1:cfgA']));
    expect(it0.trades.filter((t) => t.arm === 1).every((t) => t.callKey.startsWith('e1:cfgA|'))).toBe(true);
    const pooled = await t12Night({}, NIGHTS[3], t12Of());
    expect(pooled.plan.items.find((i) => i.score.conditionId === C.cLong.id)!.score.n).toBeGreaterThan(0);
  }, 120_000);
});

describe('design item 7: the seals and the token (mutant 9)', () => {
  it('mutant 9: before 2027-01-17T10:00Z every condition is SEALED: no archive, no store, nothing written, exit 3', async () => {
    const touched: string[] = [];
    const store: NightlyStore = {
      facts: async () => { touched.push('facts'); return new Map(); }, putFacts: async () => { touched.push('putFacts'); return 0; },
      stock: async () => { touched.push('stock'); return []; }, parts: async () => { touched.push('parts'); return []; }, putParts: async () => { touched.push('putParts'); return 0; },
      rawParts: async () => { touched.push('rawParts'); return []; },
    };
    const nowMs = LIVE_SEAL_UNTIL_MS - MIN;
    const r = await nightlyRun({
      nowMs, rows: pagesOf(worldRows()), conditions: CONDITIONS, archive: { load: async () => { touched.push('archive'); return { cd: null, availEndMs: 0, why: '' }; } }, io: null,
      rho: null, R, store, write: async (p) => { touched.push('write'); return fakeWrite(p); }, log: () => undefined,
    });
    expect(r.code).toBe(3);
    expect(r.line).toMatch(/^CONDITION_SCORER_VERDICT=SEALED — every condition sealed, nothing read or written; .* new_records=0 read_back=0 bybit_requests=0 fetched_bytes=0 run=live-2027-01-17$/);
    expect(touched).toEqual([]);
    expect(r.counts.SEALED).toBe(CONDITIONS.length);
  });

  it('a regime-filter condition stays SEALED after the date seal, and nothing of it is read', async () => {
    const r = await t12Night({}, NIGHTS[3], t12Of());
    const it0 = r.plan.items.find((i) => i.score.conditionId === CH.aRegime.id)!;
    expect(it0.score.status).toBe('SEALED');
    expect(it0.score.sealed).toBe('regime');
    expect(it0.trades).toEqual([]);
  }, 120_000);

  it('the token: WROTE exit 0 with the tail new_records, read_back, bybit_requests, fetched_bytes; a dry run writes to an overlay only', async () => {
    const s = t12Of();
    const r = await t12Night({}, NIGHTS[3], s, { trades: 'none' });
    expect(r.code).toBe(0);
    expect(r.line).toMatch(/^CONDITION_SCORER_VERDICT=WROTE — READ=\d+ UNDERPOWERED=\d+ SEALED=1 INDETERMINATE=0 pending=\d+ score_rows=7 trade_rows=\d+ written=conditions:7,trades:\d+,scores:7 no_source=OKX:\d+ new_records=[1-9]\d* read_back=[1-9]\d* bybit_requests=[1-9]\d* fetched_bytes=[1-9]\d* run=live-2027-02-13$/);
    expect(r.plan.items.every((i) => i.trades.length === 0)).toBe(true);
    const base = memoryStore(), dry = await t12Night({}, NIGHTS[3], t12Of(), { write: null, store: overlayStore(base) });
    expect(dry.code).toBe(3);
    expect(dry.line).toMatch(/dry run: nothing written/);
    expect(base.factRows.size + base.partRows.size).toBe(0);
    expect(dry.plan.items.map((i) => i.score)).toEqual(r.plan.items.map((i) => i.score));
  }, 120_000);
});

// ══ design item 6: the archive seams (mutant 4) ════════════════════════════════════════════════════════════════════
describe('design item 6: Bybit through one token bucket, cached by day; rows identical to bench-bybit.ts', () => {
  it('mutant 4: every Bybit request takes a token — N requests on a fake clock take ≥ (N − burst) / rate seconds', async () => {
    expect(BYBIT_LIMIT.burst + BYBIT_LIMIT.windowS * BYBIT_LIMIT.ratePerS).toBeLessThanOrEqual(BYBIT_LIMIT.share * BYBIT_LIMIT.requests);
    const clock = fakeClock(NIGHTS[0]), bucket = tokenBucket({ ratePerS: BYBIT_LIMIT.ratePerS, burst: BYBIT_LIMIT.burst, clock });
    const io = nightlyIo(tmp('t12-b-'), { clock, bucket, getJson: bybitRestAt(clock, { nightMs: NIGHTS[0] }) });
    io.setFloor(Date.UTC(2027, 0, 1));
    await io.fetchBybitMonth('kline', 'CCCUSDT', Date.UTC(2027, 0, 1));
    const n = io.counters.bybitRequests;
    expect(n).toBeGreaterThan(40);
    expect(bucket.taken()).toBe(n);
    expect(clock.slept).toBeGreaterThanOrEqual(((n - BYBIT_LIMIT.burst) / BYBIT_LIMIT.ratePerS) * 1000 - 1);
  });

  it('a whole month through the range pager is bench-bybit.ts fetchBybitMonth row for row (kline and funding)', async () => {
    const clock = fakeClock(NIGHTS[0]), rest = bybitRestAt(clock, { nightMs: NIGHTS[0] });
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string) => { const r = await rest(url); return new Response(r.text, { status: r.status }); }) as typeof fetch;
    try {
      for (const kind of ['kline', 'funding'] as const) {
        const io = nightlyIo(tmp('t12-m-'), { clock, getJson: rest });
        io.setFloor(-Infinity);
        const mm = Date.UTC(2026, 11, 1);
        expect(await io.fetchBybitMonth(kind, 'CCCUSDT', mm)).toEqual(await fetchBybitMonth(kind, 'CCCUSDT', mm));
      }
    } finally { globalThis.fetch = real; }
  });

  it('a Bybit request that throws (a reset socket) is retried through the bucket, and counted', async () => {
    const clock = fakeClock(NIGHTS[0]), rest = bybitRestAt(clock, { nightMs: NIGHTS[0] });
    let thrown = 0;
    const io = nightlyIo(tmp('t12-x-'), { clock, getJson: async (url) => { if (thrown < 2) { thrown++; throw new TypeError('fetch failed'); } return rest(url); } });
    io.setFloor(Date.UTC(2027, 1, 9));
    const rows = await io.fetchBybitMonth('funding', 'CCCUSDT', Date.UTC(2027, 1, 1));
    expect(rows.length).toBeGreaterThan(0);
    expect(thrown).toBe(2);
    expect(io.counters.bybitRequests).toBe(3);
  });

  it('review-1 finding 1: a settlement Bybit publishes late is fetched by the next night — a funding day is cached only to one funding interval before the clock; klines keep 2 min', async () => {
    const root = tmp('t12-late-'), T = Date.UTC(2027, 1, 10, 8), clock = fakeClock(T + 3 * MIN), mm = Date.UTC(2027, 1, 1);
    const io = nightlyIo(root, { clock, getJson: bybitRestAt(clock, { nightMs: T, fundingLateMs: 5 * MIN }) });
    io.setFloor(Date.UTC(2027, 1, 9));
    const has = (rows: string[][]): boolean => rows.some((r) => Number(r[0]) === T);
    expect(has(await io.fetchBybitMonth('funding', 'CCCUSDT', mm))).toBe(false);
    await io.fetchBybitMonth('kline', 'CCCUSDT', mm);
    const kday = JSON.parse(readFileSync(join(root, 'bybit-days', 'kline', 'CCCUSDT', '2027-02-10.json'), 'utf8')) as { upTo: number };
    expect(kday.upTo).toBe(T + MIN);
    clock.set(NIGHTS[1]);
    const next = await io.fetchBybitMonth('funding', 'CCCUSDT', mm);
    expect(has(next)).toBe(true);
    const venue = (await bybitMonthAt(NIGHTS[1], {})('funding', 'CCCUSDT', mm)).filter((r) => Number(r[0]) >= Date.UTC(2027, 1, 9));
    expect(next).toEqual(venue);
  });

  it('review-2 finding 1: a past month fetched month-bounded is complete — its last funding day is never fetched again', async () => {
    const root = tmp('t12-mb-'), asked: string[] = [], jan = Date.UTC(2027, 0, 1), per: number[] = [];
    for (const n of NIGHTS) {
      const clock = fakeClock(n), io = nightlyIo(root, { clock, getJson: bybitRestAt(clock, { nightMs: n }, asked) });
      io.setFloor(jan);
      asked.length = 0;
      expect(await io.fetchBybitMonth('funding', 'CCCUSDT', jan)).toEqual(await bybitMonthAt(n, {})('funding', 'CCCUSDT', jan));
      per.push(asked.length);
    }
    expect(per[0]).toBeGreaterThan(0);
    expect(per.slice(1)).toEqual([0, 0, 0]);
    const day = JSON.parse(readFileSync(join(root, 'bybit-days', 'funding', 'CCCUSDT', '2027-01-31.json'), 'utf8')) as { upTo: number };
    expect(day.upTo).toBe(Date.UTC(2027, 1, 1));
  });

  it('review-3 finding 1: Bybit lengthens a funding interval (1 h → 8 h) and shows the first 8 h settlement late — the next night fetches it', async () => {
    const D = Date.UTC(2027, 1, 10), first8h = D + 8 * HOUR, mm = Date.UTC(2027, 1, 1);
    const settle: number[] = [];
    for (let t = D - DAY; t <= D; t += HOUR) settle.push(t);
    for (let t = first8h; t <= D + 2 * DAY; t += 8 * HOUR) settle.push(t);
    const shownAt = (t: number): number => (t === first8h ? D + 10 * HOUR : t);   // 08:00 first shown at 10:00
    const clock = fakeClock(D + 9 * HOUR + 30 * MIN);
    const rest = async (url: string) => {
      const u = new URL(url), q = (k: string): number => Number(u.searchParams.get(k)), list: unknown[] = [];
      for (let k = settle.length - 1; k >= 0 && list.length < q('limit'); k--) {
        const t = settle[k];
        if (t >= q('startTime') && t <= q('endTime') && shownAt(t) <= clock.now()) list.push({ symbol: 'XUSDT', fundingRate: String(t / 1e15), fundingRateTimestamp: String(t) });
      }
      return { status: 200, text: JSON.stringify({ retCode: 0, retMsg: 'OK', result: { list } }) };
    };
    const root = tmp('t12-iv-'), io = nightlyIo(root, { clock, getJson: rest });
    io.setFloor(D - DAY);
    const at930 = (await io.fetchBybitMonth('funding', 'XUSDT', mm)).map((r) => Number(r[0]));
    expect(at930).not.toContain(first8h);
    clock.set(D + DAY + 10 * HOUR + 15 * MIN);
    const next = await io.fetchBybitMonth('funding', 'XUSDT', mm);
    expect(next.map((r) => Number(r[0]))).toEqual(settle.filter((t) => t >= D - DAY && t < clock.now()));
    const day = JSON.parse(readFileSync(join(root, 'bybit-days', 'funding', 'XUSDT', '2027-02-10.json'), 'utf8')) as { upTo: number; rows: string[][] };
    expect(day.rows.map((r) => Number(r[0]))).toContain(first8h);
  });

  it('the current day is cached only to its closed edge; the next run asks only the range not yet cached', async () => {
    const root = tmp('t12-d-'), asked: string[] = [], clock = fakeClock(NIGHTS[0]);
    const io = nightlyIo(root, { clock, getJson: bybitRestAt(clock, { nightMs: NIGHTS[0] }, asked) });
    io.setFloor(Date.UTC(2027, 1, 9));
    const a = await io.fetchBybitMonth('kline', 'CCCUSDT', Date.UTC(2027, 1, 1));
    expect(Number(a[a.length - 1][0])).toBe(Math.floor(clock.now() / MIN) * MIN - MIN);
    const day = JSON.parse(readFileSync(join(root, 'bybit-days', 'kline', 'CCCUSDT', '2027-02-10.json'), 'utf8')) as { upTo: number; rows: string[][] };
    expect(day.upTo).toBeLessThan(clock.now());
    expect(day.rows.every((r) => Number(r[0]) < day.upTo)).toBe(true);
    clock.set(NIGHTS[0] + 3 * 3_600_000);
    asked.length = 0;
    await io.fetchBybitMonth('kline', 'CCCUSDT', Date.UTC(2027, 1, 1));
    expect(asked.every((k) => Number(k.split('|')[2]) === day.upTo)).toBe(true);
  });
});

// ══ design item 4: the store, and migration 062 ═══════════════════════════════════════════════════════════════════
const UP = readFileSync(join(ROOT, 'migrations', '062_aoe_condition_nightly.sql'), 'utf8');
const DOWN = readFileSync(join(ROOT, 'migrations', '062_aoe_condition_nightly.down.sql'), 'utf8');
const TABLES = ['aoe_condition_facts', 'aoe_condition_records'];
const dbOf = (pg: PGlite): Db => ({ query: async <T>(sql: string, params: readonly unknown[]) => (await pg.query(sql, [...params])).rows as T[] });

describe('design item 4: one reader over one layout (mutant 10)', () => {
  it('the codec round-trips every field bit for bit — a NaN mark, a drop, the exit in minutes', () => {
    const recs = [{ kind: 3, stopPct: 0.1 + 0.2, markPct: NaN, fundingPct: -1e-9, exitOffMin: 4320 }, { kind: 0, stopPct: 1.5, markPct: -0.75, fundingPct: 0, exitOffMin: 1 }];
    expect(decodeCalls(encodeCalls(recs))).toEqual(recs);
    const draws = recs.map((r, i) => ({ ...r, minuteOfDay: 1439 - i }));
    expect(decodeDraws(encodeDraws(draws))).toEqual(draws);
    const f = encodeFacts([{ drop: null, stopPct: 0.30000000000000004 }, { drop: 'funding_gap', stopPct: 9 }]);
    expect(factOf(f, 0)).toEqual({ drop: null, stopPct: 0.30000000000000004 });
    expect(factOf(f, 1).drop).toBe('funding_gap');
    expect(() => encodeCalls([{ ...recs[0], exitOffMin: 1.5 }])).toThrow(/whole minute/);
  });

  it('mutant 10: through Postgres (migration 062) the plan is the memory store\'s and the oracle\'s, night by night', async () => {
    const pg = await PGlite.create();
    await pg.exec(UP);
    const viaPg = t12Of(pgStore(dbOf(pg))), viaMem = t12Of();
    for (const n of NIGHTS.slice(0, 2)) {
      const a = await t12Night({}, n, viaPg), b = await t12Night({}, n, viaMem);
      expect(a.plan.items).toEqual(b.plan.items);
      expectSamePlan(a, await oracleNight({}, n));
    }
    const rows = Number((await pg.query<{ n: number }>('SELECT count(*)::int AS n FROM aoe_condition_records')).rows[0].n);
    expect(rows).toBeGreaterThan(0);
    await pg.close();
  }, 300_000);

  it('the reader reads the store\'s packed parts as they are, and refuses a window the store holds only part of — never a silent shorter window', () => {
    const cond = C.cLong, calls = [{ id: 5, ms: Date.UTC(2027, 1, 1, 0, 4), coin: 'CCC', ck: 'BYBIT|CCC' }].map((c) => ({ ...c, day: Date.UTC(2027, 1, 1), venue: 'BYBIT', tf: '5m', side: 'long' as const, confidence: 60, regime: null, era: 'e1:cfgA' }));
    const rec = { kind: 2, stopPct: 1, markPct: 0.5, fundingPct: 0, exitOffMin: 30 };
    const whole = [{ coin: 'CCC', dayMs: Date.UTC(2027, 1, 1), part: 0, runId: 'r', callIds: [5], calls: [rec], drawsFrom: 0, draws: [{ ...rec, minuteOfDay: 9 }, { ...rec, minuteOfDay: 14 }] }];
    const packed = (ps: typeof whole): RawPart[] => ps.map((p) => ({ ...p, callIds: encodeIds(p.callIds), calls: encodeCalls(p.calls), draws: encodeDraws(p.draws) }));
    const w = windowOf(packed(whole), cond, calls, 'e1:cfgA', R, 'r');
    expect(w.rows).toHaveLength(3);
    expect(w.readBack).toBe(3);
    // the stratum's stream continued by a later part (prefix stable) reads as one stream
    const split = [{ ...whole[0], draws: whole[0].draws.slice(0, 1) }, { ...whole[0], part: 1, callIds: [], calls: [], drawsFrom: 1, draws: whole[0].draws.slice(1) }];
    expect(windowOf(packed(split), cond, calls, 'e1:cfgA', R, 'r').rows).toEqual(w.rows);
    expect(() => windowOf(packed([{ ...whole[0], draws: whole[0].draws.slice(0, 1) }]), cond, calls, 'e1:cfgA', R, 'r')).toThrow(/holds 1 draw\(s\) of stratum .* needs 2/);
    expect(() => windowOf(packed([{ ...whole[0], callIds: [6] }]), cond, calls, 'e1:cfgA', R, 'r')).toThrow(/holds no record of call 5/);
  });
});

describe('migration 062: two insert-only tables beside 060', () => {
  it('applies up → down → up cleanly; owned by algovault_app with the aoe_readonly grant; UPDATE, DELETE, TRUNCATE refused', async () => {
    const pg = await PGlite.create();
    await pg.exec(UP); await pg.exec(DOWN);
    for (const t of TABLES) expect((await pg.query(`SELECT to_regclass('${t}') AS r`)).rows[0]).toEqual({ r: null });
    await pg.exec('CREATE ROLE algovault_app NOLOGIN');
    await pg.exec('CREATE ROLE aoe_readonly NOLOGIN');
    await pg.exec(UP); await pg.exec(UP);
    const owners = (await pg.query<{ t: string; o: string }>(`SELECT relname AS t, pg_get_userbyid(relowner) AS o FROM pg_class WHERE relname IN ('aoe_condition_facts', 'aoe_condition_records') ORDER BY 1`)).rows;
    expect(owners).toEqual(TABLES.map((t) => ({ t, o: 'algovault_app' })));
    for (const t of TABLES) {
      expect((await pg.query<{ ok: boolean }>(`SELECT has_table_privilege('algovault_app', '${t}', 'INSERT') AS ok`)).rows[0].ok).toBe(true);
      expect((await pg.query<{ ok: boolean }>(`SELECT has_table_privilege('aoe_readonly', '${t}', 'SELECT') AS ok`)).rows[0].ok).toBe(true);
    }
    const st = pgStore(dbOf(pg));
    const k = { venue: 'BYBIT', tf: '5m', side: 'long' as const, holdMin: 30 };
    await st.putFacts(k, 'r', [{ callId: 7, facts: encodeFacts([{ drop: null, stopPct: 1 }]) }]);
    const rec = { kind: 1, stopPct: 1, markPct: NaN, fundingPct: 0, exitOffMin: 3 };
    await st.putParts({ venue: 'BYBIT', tf: '5m', side: 'long', bracket: 'S2@0.5h' }, [{ coin: 'CCC', dayMs: 0, part: 0, runId: 'r', callIds: [7], calls: [rec], drawsFrom: 0, draws: [{ ...rec, minuteOfDay: 4 }] }]);
    expect((await st.parts({ venue: 'BYBIT', tf: '5m', side: 'long', bracket: 'S2@0.5h' }))[0].calls).toEqual([rec]);
    await expect(st.putFacts(k, 'r', [{ callId: 7, facts: encodeFacts([{ drop: null, stopPct: 2 }]) }])).rejects.toThrow();
    await pg.exec('SET ROLE algovault_app');
    for (const t of TABLES) {
      await expect(pg.query(`UPDATE ${t} SET run_id = run_id`)).rejects.toThrow(/insert only/);
      await expect(pg.query(`DELETE FROM ${t}`)).rejects.toThrow(/insert only/);
      await expect(pg.exec(`TRUNCATE ${t}`)).rejects.toThrow(/insert only/);
    }
    await pg.exec('RESET ROLE');
    expect(Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname LIKE 'aoe_condition_facts%' OR tgname LIKE 'aoe_condition_records%'`)).rows[0].n)).toBe(4);
    await pg.close();
  }, 120_000); // PGlite in process: not a 5 s case under the full suite (the land gate timed these out at 5.0 s and 6.5 s on 2026-12-20, and the boot-mirror case at 5.7 s on 2026-12-15)

  it('the boot mirror is 062\'s schema, and 062 applied over it adds the triggers', async () => {
    const src = readFileSync(join(ROOT, 'src', 'lib', 'performance-db.ts'), 'utf8');
    const m = /const CREATE_AOE_CONDITION_NIGHTLY_SQL = `([\s\S]*?)`;/.exec(src);
    expect(m).not.toBeNull();
    const shape = async (pg: PGlite): Promise<unknown> => ({
      cols: (await pg.query(`SELECT table_name, ordinal_position, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name IN ('aoe_condition_facts', 'aoe_condition_records') ORDER BY table_name, ordinal_position`)).rows,
      cons: (await pg.query(`SELECT conrelid::regclass::text AS t, contype, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid::regclass::text IN ('aoe_condition_facts', 'aoe_condition_records') ORDER BY 1, 2, 3`)).rows,
    });
    const viaMirror = await PGlite.create(), viaUp = await PGlite.create();
    await viaMirror.exec(m![1]); await viaUp.exec(UP);
    expect(await shape(viaMirror)).toEqual(await shape(viaUp));
    await viaMirror.exec(UP);
    expect(Number((await viaMirror.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname LIKE 'aoe_condition_%_insert_only' OR tgname LIKE 'aoe_condition_%_no_truncate'`)).rows[0].n)).toBe(4);
    await viaMirror.close(); await viaUp.close();
  }, 120_000); // PGlite in process: not a 5 s case under the full suite (the land gate timed these out at 5.0 s and 6.5 s on 2026-12-20, and the boot-mirror case at 5.7 s on 2026-12-15)

  it('062 names no 060 object it would alter or drop', () => {
    for (const sql of [UP, DOWN]) {
      expect(sql).not.toMatch(/\b(ALTER|DROP)\s+(TABLE|FUNCTION|TRIGGER)\s+(IF\s+EXISTS\s+)?(aoe_conditions|aoe_condition_trades|aoe_condition_scores|condition_registry_insert_only)\b/i);
    }
  });
});
