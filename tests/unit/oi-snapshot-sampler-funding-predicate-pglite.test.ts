/**
 * tests/unit/oi-snapshot-sampler-funding-predicate-pglite.test.ts — AOE-SPREAD-COVERAGE-W1, ruling A1.
 *
 * The sampler now writes a row for every universe coin on LIVE_VENUES, not only the top-60 OI pool.
 * The funding-accrual predicate (`ops/monitoring/funding_accrual_predicate.py`, installed on signal-1 and
 * vendored on aoe-1) reads the venue's LATEST bucket as its symbol population, so 75 rows in a bucket
 * would make it count 75 symbols — and on BINANCE, where every snapshot symbol is due, page the
 * 15 the funding writer never owed. Ruling A1: the past-the-pool rows carry `source = 'spread-only'`,
 * and the predicate's `lb` and `oi` CTEs already keep only `source IS NULL` rows.
 *
 * Proved here in a REAL Postgres engine (PGlite), end to end, with nothing restated:
 *   - the table is created by the store's own lazy ensure (`src/lib/oi-snapshots.ts`), and
 *     `funding_rates_hist` by the funding writer's own DDL (`src/scripts/backfill-funding-episodes.ts`);
 *   - the rows are written by the real sampler through the real writers (only the upstream fetchers
 *     are stubbed), so the INSERTs that run are the ones that run on signal-1;
 *   - the SQL is the predicate's own `build_sql()`, imported from the shipped module.
 * The CONTROL runs the same predicate with the tag stripped, inside a rolled-back transaction: the
 * same bucket then counts 75 symbols and names the 15 tail coins — so the 60 is the tag's doing.
 *
 * PGlite 0.5.11 runs PostgreSQL 18; production runs 16. The predicate uses CTEs, FILTER-free aggregates,
 * string_agg … ORDER BY and make_interval (all Postgres >= 9.4).
 *
 * SPAWN BUDGET DECLARED in each block's OPTIONS arg (`scripts/check-test-budget.mjs`).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const { pg, fetchVenueUniverse, fetchCurrentOiUsd, fetchStructuralGaps, getActivePromotedVenueIds } = vi.hoisted(() => ({
  pg: { db: null as unknown as { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> } },
  fetchVenueUniverse: vi.fn(),
  fetchCurrentOiUsd: vi.fn(),
  fetchStructuralGaps: vi.fn(),
  getActivePromotedVenueIds: vi.fn(),
}));

// Every statement the store issues runs in PGlite.
vi.mock('../../src/lib/performance-db.js', async (orig) => {
  const actual = await orig<typeof import('../../src/lib/performance-db.js')>();
  return { ...actual, dbQuery: async (sql: string, params: unknown[] = []) => (await pg.db.query(sql, params)).rows };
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
vi.mock('../../src/lib/venue-store.js', async (orig) => {
  const actual = await orig<typeof import('../../src/lib/venue-store.js')>();
  return { ...actual, getActivePromotedVenueIds };
});

import { runOiSnapshotSampler } from '../../src/scripts/oi-snapshot-sampler.js';
import { LIVE_VENUES } from '../../src/scripts/expectancy/registry/registry-spec.js';
import { bucketHour, SPREAD_ONLY_SOURCE } from '../../src/lib/oi-snapshots.js';

const REPO = path.resolve(__dirname, '../..');
const MON = path.join(REPO, 'ops/monitoring');
const POOL = 60; // the sampler's default RANK_OI_SAMPLE_POOL
const N = 75; // universe size: 60 in the pool, 15 past it
const HOUR = 3_600_000;

/** funding_rates_hist, from the funding writer's own DDL. */
function fundingDdl(): string {
  const m = readFileSync(path.join(REPO, 'src/scripts/backfill-funding-episodes.ts'), 'utf8')
    .match(/CREATE TABLE IF NOT EXISTS funding_rates_hist \([\s\S]*?\);/);
  if (!m) throw new Error('CREATE TABLE funding_rates_hist not found in backfill-funding-episodes.ts');
  return m[0];
}

/** The predicate's SQL exactly as the shipped module builds it (default venues and thresholds). */
function predicateSql(): string {
  const r = spawnSync('python3', ['-c', 'import sys, funding_accrual_predicate as f\nsys.stdout.write(f.build_sql())'], {
    cwd: MON, encoding: 'utf8', timeout: 30_000,
  });
  if (r.status !== 0) throw new Error(`build_sql failed: ${r.stderr}`);
  return r.stdout;
}

const coin = (venue: string, i: number) => `${venue}C${i}`;
const universeOf = (venue: string) =>
  Array.from({ length: N }, (_, i) => ({
    coin: coin(venue, i), notionalOI_usd: 1e9 - i, volume24h_usd: 0,
    markPx: 101 + i, indexPx: 100 + i, bidPx: 99.5 + i, askPx: 100.5 + i,
  }));

interface PredRow { venue: string; oiTop: number; due: number; staleDue: string[]; scopeGap: string[] }

async function runPredicate(sql: string): Promise<Map<string, PredRow>> {
  const db = pg.db as unknown as PGlite;
  const res = await db.query<unknown[]>(sql, [], { rowMode: 'array' });
  const names = (x: unknown) => (String(x ?? '') === '' ? [] : String(x).split(','));
  return new Map(res.rows.map((r) => [String(r[0]), {
    venue: String(r[0]), oiTop: Number(r[3]), due: Number(r[4]), staleDue: names(r[5]), scopeGap: names(r[6]),
  }]));
}

let sql = '';
let bucket = 0;

beforeAll(async () => {
  pg.db = (await PGlite.create()) as unknown as typeof pg.db;
  await (pg.db as unknown as PGlite).exec(fundingDdl());
  sql = predicateSql();

  getActivePromotedVenueIds.mockResolvedValue([...LIVE_VENUES]);
  const universes = new Map(LIVE_VENUES.map((v) => [v as string, universeOf(v)]));
  fetchVenueUniverse.mockImplementation(async (v: string) => universes.get(v) ?? []);
  // Pool OI above the writer's $5M floor, so every pool coin is due on a volume-admitted venue too.
  fetchCurrentOiUsd.mockImplementation(async (_v: string, pool: number, u: ReturnType<typeof universeOf>) =>
    u.slice(0, pool).map((a, i) => ({ coin: a.coin, oi: 50_000_000 - i, contracts: 1000 + i })));
  fetchStructuralGaps.mockResolvedValue(new Map());

  const now = Date.now();
  bucket = bucketHour(now);
  await runOiSnapshotSampler(now);

  // The funding writer has printed every POOL coin within the hour — the predicate's happy state.
  for (const v of LIVE_VENUES) {
    for (let i = 0; i < POOL; i++) {
      await pg.db.query(
        `INSERT INTO funding_rates_hist (venue, symbol, ts, funding_rate, interval_hours) VALUES ($1, $2, now() - interval '1 hour', 0.0001, 8)`,
        [v, coin(v, i)],
      );
    }
  }
}, 60_000);

afterAll(async () => { await (pg.db as unknown as PGlite | null)?.close(); });

describe('the funding-accrual predicate never counts a spread-only row (AOE-SPREAD-COVERAGE-W1 A1)', () => {
  it('the fixture is not vacuous: the sampler wrote 60 untagged pool rows and 15 tagged rows per LIVE venue, in one live bucket', async () => {
    const r = await pg.db.query(
      `SELECT exchange, count(*) FILTER (WHERE source IS NULL) AS pool, count(*) FILTER (WHERE source = $1) AS tagged, ` +
        `count(*) FILTER (WHERE source = $1 AND spread_bps IS NOT NULL AND oi IS NULL AND basis_bps IS NULL) AS spread_only, ` +
        `count(*) FILTER (WHERE source IS NOT NULL AND source <> $1) AS other, count(DISTINCT ts) AS buckets, max(ts) AS ts ` +
        `FROM oi_snapshots GROUP BY exchange ORDER BY exchange`,
      [SPREAD_ONLY_SOURCE],
    );
    const rows = (r.rows as Array<Record<string, unknown>>).map((x) => ({
      exchange: x.exchange, pool: Number(x.pool), tagged: Number(x.tagged), spreadOnly: Number(x.spread_only),
      other: Number(x.other), buckets: Number(x.buckets), ts: Number(x.ts),
    }));
    expect(rows).toEqual([...LIVE_VENUES].sort().map((v) => ({
      exchange: v, pool: POOL, tagged: N - POOL, spreadOnly: N - POOL, other: 0, buckets: 1, ts: bucket,
    })));
  });

  it.each([...LIVE_VENUES])('%s: the latest bucket counts the 60 pool symbols, not the universe, and pages nothing', { timeout: 30_000 }, async (venue) => {
    const row = (await runPredicate(sql)).get(venue)!;
    expect(row).toBeDefined();
    expect(row.oiTop).toBe(POOL);
    expect(row.due).toBe(POOL);
    expect(row.staleDue).toEqual([]);
    expect(row.scopeGap).toEqual([]);
  });

  it('CONTROL — strip the tag and the same bucket counts 75 and names the 15 tail coins (rolled back)', { timeout: 30_000 }, async () => {
    const db = pg.db as unknown as PGlite;
    await db.exec('BEGIN');
    try {
      await db.query('UPDATE oi_snapshots SET source = NULL WHERE source = $1', [SPREAD_ONLY_SOURCE]);
      const rows = await runPredicate(sql);
      const tail = (v: string) => Array.from({ length: N - POOL }, (_, i) => coin(v, POOL + i)).sort();
      for (const v of LIVE_VENUES) {
        const row = rows.get(v)!;
        expect(row.oiTop, v).toBe(N);
        // BINANCE counts every snapshot symbol as due → the tail pages as stale; BYBIT admits by OI →
        // the OI-less tail is out of scope and never printed → it pages as a scope gap.
        expect([...row.staleDue, ...row.scopeGap].sort(), v).toEqual(tail(v));
      }
    } finally {
      await db.exec('ROLLBACK');
    }
    const after = await runPredicate(sql);
    for (const v of LIVE_VENUES) expect(after.get(v)!.oiTop).toBe(POOL);
  });
});
