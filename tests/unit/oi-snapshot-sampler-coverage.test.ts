/**
 * tests/unit/oi-snapshot-sampler-coverage.test.ts — AOE-SPREAD-COVERAGE-W1 (AC2)
 *
 * The sampler records spread for every coin the gate may charge. Measured 2026-12-09
 * (vault audits/AOE-SPREAD-COVERAGE-W1-evidence.md AC1): 171 of 229 BINANCE and 207 of 262 BYBIT
 * keys served since 2026-12-05 sat outside the top-60 pool, so T7's gate read INDETERMINATE
 * (spread) for them, though the bid/ask was already in hand every hour.
 *
 * The contract pinned here, per venue and per bucket:
 *   - a LIVE_VENUES venue builds one row per universe coin;
 *   - its first POOL rows are exactly today's rows (OI, mark, index, bid, ask);
 *   - every row past the pool carries bid/ask only and goes through the spread-only writer, so the
 *     store writes spread_bps, NULL everywhere else, and source = 'spread-only' (ruling A1: the
 *     funding-accrual predicate counts only `source IS NULL` rows, so the tag keeps it at the pool);
 *   - the pool rows go through the unchanged 9-column live insert, so none of them carries the tag
 *     (both asserted on the INSERT params, through the real writers);
 *   - every other venue's rows are exactly today's;
 *   - the set of widened venues IS LIVE_VENUES;
 *   - upstream calls per run do not move (one universe, one OI fetch over the pool, one gaps call).
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const {
  fetchVenueUniverse, fetchCurrentOiUsd, fetchStructuralGaps, recordOiSnapshots, recordSpreadOnlySnapshots,
  getActivePromotedVenueIds, dbQuery,
} =
  vi.hoisted(() => ({
    fetchVenueUniverse: vi.fn(),
    fetchCurrentOiUsd: vi.fn(),
    fetchStructuralGaps: vi.fn(),
    recordOiSnapshots: vi.fn(),
    recordSpreadOnlySnapshots: vi.fn(),
    getActivePromotedVenueIds: vi.fn(),
    dbQuery: vi.fn(),
  }));

vi.mock('../../src/lib/performance-db.js', async (orig) => {
  const actual = await orig<typeof import('../../src/lib/performance-db.js')>();
  return { ...actual, dbQuery };
});
vi.mock('../../src/lib/exchange-universe.js', async (orig) => {
  const actual = await orig<typeof import('../../src/lib/exchange-universe.js')>();
  return { ...actual, fetchVenueUniverse };
});
vi.mock('../../src/lib/oi-sources.js', () => ({ fetchCurrentOiUsd }));
vi.mock('../../src/lib/structural-sources.js', async (orig) => {
  const actual = await orig<typeof import('../../src/lib/structural-sources.js')>();
  return { ...actual, fetchStructuralGaps };
});
// The REAL writers run (spied), so their INSERT params are observable through dbQuery.
vi.mock('../../src/lib/oi-snapshots.js', async (orig) => {
  const actual = await orig<typeof import('../../src/lib/oi-snapshots.js')>();
  recordOiSnapshots.mockImplementation(actual.recordOiSnapshots);
  recordSpreadOnlySnapshots.mockImplementation(actual.recordSpreadOnlySnapshots);
  return { ...actual, recordOiSnapshots, recordSpreadOnlySnapshots, pruneOiSnapshots: vi.fn() };
});
vi.mock('../../src/lib/venue-store.js', async (orig) => {
  const actual = await orig<typeof import('../../src/lib/venue-store.js')>();
  return { ...actual, getActivePromotedVenueIds };
});

import { runOiSnapshotSampler, SPREAD_UNIVERSE_VENUES } from '../../src/scripts/oi-snapshot-sampler.js';
import { LIVE_VENUES } from '../../src/scripts/expectancy/registry/registry-spec.js';
import { PROMOTED_VENUE_IDS } from '../../src/lib/capabilities.js';
import type { StructuralPatch } from '../../src/lib/structural-sources.js';
import { SPREAD_ONLY_SOURCE, type OiSnapshotInput } from '../../src/lib/oi-snapshots.js';

const POOL = 60; // the sampler's default `RANK_OI_SAMPLE_POOL` (asserted unset below)
const BUCKET = 1_784_628_000_000; // an exact hour
const N = 75; // universe size: 60 in the pool, 15 past it

interface Asset { coin: string; notionalOI_usd: number; volume24h_usd: number; markPx?: number; indexPx?: number; bidPx?: number; askPx?: number }

/** A venue's universe, OI-desc; every coin carries an inline book and inline mark/index. */
function universeOf(venue: string, n = N): Asset[] {
  return Array.from({ length: n }, (_, i) => ({
    coin: `${venue}C${i}`,
    notionalOI_usd: 10_000 - i,
    volume24h_usd: 0,
    markPx: 101 + i,
    indexPx: 100 + i,
    bidPx: 99.5 + i,
    askPx: 100.5 + i,
  }));
}

/** OI rows for the pool only — what fetchCurrentOiUsd returns. */
const oiOf = (u: Asset[]) => u.slice(0, POOL).map((a, i) => ({ coin: a.coin, oi: 1_000_000 + i, contracts: 500 + i }));

/** A gaps map that patches the first pool coin's index and the first tail coin's book. */
function gapsOf(u: Asset[]): Map<string, StructuralPatch> {
  return new Map<string, StructuralPatch>([
    [u[0].coin, { indexPx: 7 }],
    [u[POOL].coin, { bidPx: 1, askPx: 2 }],
  ]);
}

/** TODAY'S row builder, verbatim from BASE 76400984 `buildVenueRows` — the "unchanged" reference. */
function legacyRows(u: Asset[], oiRows: ReturnType<typeof oiOf>, gaps: Map<string, StructuralPatch>): OiSnapshotInput[] {
  const oiByCoin = new Map(oiRows.map((r) => [r.coin, r]));
  return u.slice(0, POOL).map((a) => {
    const oi = oiByCoin.get(a.coin);
    const g = gaps.get(a.coin) ?? {};
    return {
      symbol: a.coin,
      ts: BUCKET,
      oi: oi?.oi,
      contracts: oi?.contracts,
      mark: a.markPx ?? g.markPx,
      index: a.indexPx ?? g.indexPx,
      bid: a.bidPx ?? g.bidPx,
      ask: a.askPx ?? g.askPx,
    };
  });
}

const universes = new Map<string, Asset[]>();

function arm(venues: readonly string[]): void {
  getActivePromotedVenueIds.mockResolvedValue([...venues]);
  universes.clear();
  for (const v of venues) universes.set(v, universeOf(v));
  fetchVenueUniverse.mockImplementation(async (v: string) => universes.get(v) ?? []);
  fetchCurrentOiUsd.mockImplementation(async (v: string, _pool: number, u?: Asset[]) => oiOf(u ?? universes.get(v) ?? []));
  fetchStructuralGaps.mockImplementation(async (v: string) => gapsOf(universes.get(v) ?? []));
}

/** The pool rows the sampler handed the live writer for `venue`. */
function poolRowsFor(venue: string): OiSnapshotInput[] {
  const calls = recordOiSnapshots.mock.calls.filter((c) => c[0] === venue);
  if (calls.length !== 1) throw new Error(`expected one live write for ${venue}, got ${calls.length}`);
  return calls[0][1] as OiSnapshotInput[];
}

/** The rows the sampler handed the spread-only writer for `venue` (none: the writer was not called). */
function spreadOnlyRowsFor(venue: string): OiSnapshotInput[] {
  const calls = recordSpreadOnlySnapshots.mock.calls.filter((c) => c[0] === venue);
  if (calls.length > 1) throw new Error(`expected at most one spread-only write for ${venue}, got ${calls.length}`);
  return (calls[0]?.[1] ?? []) as OiSnapshotInput[];
}

/** Every row the sampler handed the store for `venue`: the pool, then the spread-only tail. */
const rowsFor = (venue: string): OiSnapshotInput[] => poolRowsFor(venue).concat(spreadOnlyRowsFor(venue));

/** Every row the store INSERTed, by column name (read from the statement's own column list), keyed `${exchange}|${symbol}`. */
function insertedTuples(): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  for (const [sql, params] of dbQuery.mock.calls as Array<[string, unknown[] | undefined]>) {
    if (!sql.startsWith('INSERT INTO oi_snapshots') || !params) continue;
    const cols = /^INSERT INTO oi_snapshots \(([^)]*)\)/.exec(sql)![1].split(', ');
    if (params.length % cols.length !== 0) throw new Error(`params do not tile ${cols.length} columns`);
    for (let i = 0; i < params.length; i += cols.length) {
      const rec = Object.fromEntries(cols.map((c, k) => [c, params[i + k]]));
      const key = `${rec.exchange}|${rec.symbol}`;
      if (out.has(key)) throw new Error(`${key} inserted twice`);
      out.set(key, rec);
    }
  }
  return out;
}

beforeEach(() => {
  fetchVenueUniverse.mockReset();
  fetchCurrentOiUsd.mockReset();
  fetchStructuralGaps.mockReset();
  getActivePromotedVenueIds.mockReset();
  recordOiSnapshots.mockClear();
  recordSpreadOnlySnapshots.mockClear();
  dbQuery.mockReset();
  dbQuery.mockResolvedValue([]);
});

describe('oi-snapshot-sampler — spread for every universe coin on LIVE_VENUES (AOE-SPREAD-COVERAGE-W1)', () => {
  it('the fixture is not vacuous: POOL is the default 60 and LIVE_VENUES are promoted venues', () => {
    expect(process.env.RANK_OI_SAMPLE_POOL).toBeUndefined();
    expect(LIVE_VENUES.length).toBeGreaterThan(0);
    for (const v of LIVE_VENUES) expect(PROMOTED_VENUE_IDS as readonly string[]).toContain(v);
    expect(PROMOTED_VENUE_IDS.some((v) => !LIVE_VENUES.includes(v))).toBe(true);
  });

  it.each([...LIVE_VENUES])('%s builds one row per universe coin per bucket', async (venue) => {
    arm([venue]);
    await runOiSnapshotSampler(BUCKET);
    const rows = rowsFor(venue);
    expect(rows).toHaveLength(N);
    expect(rows.map((r) => r.symbol)).toEqual(universes.get(venue)!.map((a) => a.coin));
    expect(new Set(rows.map((r) => r.ts))).toEqual(new Set([BUCKET]));
  });

  it.each([...LIVE_VENUES])('%s pool rows are exactly today\'s rows', async (venue) => {
    arm([venue]);
    await runOiSnapshotSampler(BUCKET);
    const u = universes.get(venue)!;
    expect(rowsFor(venue).slice(0, POOL)).toStrictEqual(legacyRows(u, oiOf(u), gapsOf(u)));
  });

  it.each([...LIVE_VENUES])('%s rows past the pool carry bid/ask only — the store writes spread_bps, NULL elsewhere, and the tag', async (venue) => {
    arm([venue]);
    await runOiSnapshotSampler(BUCKET);
    const u = universes.get(venue)!;
    const tail = rowsFor(venue).slice(POOL);
    expect(tail).toHaveLength(N - POOL);
    for (const [i, r] of tail.entries()) {
      const a = u[POOL + i];
      const g = gapsOf(u).get(a.coin) ?? {};
      expect(r).toStrictEqual({ symbol: a.coin, ts: BUCKET, bid: a.bidPx ?? g.bidPx, ask: a.askPx ?? g.askPx });
    }
    // At the DB boundary: oi, contracts_oi, mark_price, index_price, basis_bps NULL; spread_bps set; tagged.
    const written = insertedTuples();
    for (const r of tail) {
      const t = written.get(`${venue}|${r.symbol}`);
      expect(t, r.symbol).toBeDefined();
      expect([t!.oi, t!.contracts_oi, t!.mark_price, t!.index_price, t!.basis_bps]).toEqual([null, null, null, null, null]);
      expect(typeof t!.spread_bps).toBe('number');
      expect(t!.source).toBe(SPREAD_ONLY_SOURCE);
    }
    // and a pool row still writes its full tuple
    const head = written.get(`${venue}|${u[1].coin}`)!;
    expect([head.oi, head.contracts_oi, head.mark_price, head.index_price, head.basis_bps, head.spread_bps].every((x) => typeof x === 'number')).toBe(true);
  });

  it.each([...LIVE_VENUES])('%s: the tag is on every spread-only row and on no pool row', async (venue) => {
    arm([venue]);
    await runOiSnapshotSampler(BUCKET);
    const u = universes.get(venue)!;
    const recs = [...insertedTuples().values()].filter((r) => r.exchange === venue);
    expect(recs).toHaveLength(N);
    const tagged = recs.filter((r) => r.source === SPREAD_ONLY_SOURCE).map((r) => r.symbol);
    const untagged = recs.filter((r) => !('source' in r)).map((r) => r.symbol); // column omitted ⇒ NULL
    expect(tagged).toEqual(u.slice(POOL).map((a) => a.coin));
    expect(untagged).toEqual(u.slice(0, POOL).map((a) => a.coin));
    expect(tagged.length + untagged.length).toBe(N);
  });

  it('a past-the-pool coin takes the gaps map\'s bid/ask when the universe payload has none', async () => {
    const venue = LIVE_VENUES[0];
    arm([venue]);
    const u = universes.get(venue)!;
    delete u[POOL].bidPx;
    delete u[POOL].askPx;
    await runOiSnapshotSampler(BUCKET);
    expect(rowsFor(venue)[POOL]).toStrictEqual({ symbol: u[POOL].coin, ts: BUCKET, bid: 1, ask: 2 });
  });

  it('a coin appears once per bucket: a tail entry repeating a pool coin never becomes a second row', async () => {
    const venue = LIVE_VENUES[0];
    arm([venue]);
    const u = universes.get(venue)!;
    u[POOL + 1] = { ...u[POOL + 1], coin: u[3].coin };
    await runOiSnapshotSampler(BUCKET);
    const symbols = rowsFor(venue).map((r) => r.symbol);
    expect(symbols).toHaveLength(N - 1);
    expect(new Set(symbols).size).toBe(symbols.length);
    expect(rowsFor(venue)[3]).toStrictEqual(legacyRows(u, oiOf(u), gapsOf(u))[3]); // the pool row is the one kept
  });

  it('every venue outside LIVE_VENUES builds exactly today\'s rows', async () => {
    const others = PROMOTED_VENUE_IDS.filter((v) => !LIVE_VENUES.includes(v));
    arm(others);
    await runOiSnapshotSampler(BUCKET);
    for (const v of others) {
      const u = universes.get(v)!;
      expect(rowsFor(v), v).toStrictEqual(legacyRows(u, oiOf(u), gapsOf(u)));
    }
    // the spread-only writer is never even called for them, and nothing they write is tagged
    expect(recordSpreadOnlySnapshots).not.toHaveBeenCalled();
    expect([...insertedTuples().values()].some((r) => 'source' in r)).toBe(false);
  });

  it('the sampler\'s venue set equals LIVE_VENUES (restated in the sampler to keep the cron\'s import graph lean)', () => {
    expect(new Set(SPREAD_UNIVERSE_VENUES)).toEqual(new Set(LIVE_VENUES));
  });

  it('the widened venue set IS LIVE_VENUES', async () => {
    arm(PROMOTED_VENUE_IDS);
    await runOiSnapshotSampler(BUCKET);
    const widened = PROMOTED_VENUE_IDS.filter((v) => rowsFor(v).length === N);
    const pooled = PROMOTED_VENUE_IDS.filter((v) => rowsFor(v).length === POOL);
    expect(new Set(widened)).toEqual(new Set(LIVE_VENUES));
    expect(widened.length + pooled.length).toBe(PROMOTED_VENUE_IDS.length);
  });

  it('upstream calls per run are unchanged: one universe, one OI fetch over the POOL, one gaps call per venue', async () => {
    arm(PROMOTED_VENUE_IDS);
    await runOiSnapshotSampler(BUCKET);
    const n = PROMOTED_VENUE_IDS.length;
    expect(fetchVenueUniverse).toHaveBeenCalledTimes(n);
    expect(fetchCurrentOiUsd).toHaveBeenCalledTimes(n);
    expect(fetchStructuralGaps).toHaveBeenCalledTimes(n);
    for (const v of PROMOTED_VENUE_IDS) {
      expect(fetchVenueUniverse.mock.calls.filter((c) => c[0] === v)).toHaveLength(1);
      expect(fetchStructuralGaps.mock.calls.filter((c) => c[0] === v)).toHaveLength(1);
      const oiCalls = fetchCurrentOiUsd.mock.calls.filter((c) => c[0] === v);
      expect(oiCalls).toHaveLength(1);
      // the OI pool stays POOL: the per-symbol OI fetch never widens to the universe
      expect(oiCalls[0][1]).toBe(POOL);
      expect(oiCalls[0][2]).toBe(universes.get(v));
    }
  });

  it('--check builds the same rows and writes nothing', async () => {
    const venue = LIVE_VENUES[0];
    arm([venue]);
    const r = await runOiSnapshotSampler(BUCKET, { check: true });
    expect(recordOiSnapshots).not.toHaveBeenCalled();
    expect(recordSpreadOnlySnapshots).not.toHaveBeenCalled();
    expect(dbQuery).not.toHaveBeenCalled();
    expect(r.coverage[venue]).toMatchObject({ rows: N, oi: POOL, mark: POOL, index: POOL, spread: N });
  });
});
