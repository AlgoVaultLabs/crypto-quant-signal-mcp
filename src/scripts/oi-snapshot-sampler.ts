/**
 * oi-snapshot-sampler.ts — SCAN-RANKBY-W3 CH2 · widened by OPS-STRUCTURAL-FEATURE-ACCRUAL-W1
 *
 * Hourly cron. Snapshots the STRUCTURAL FEATURE TUPLE — USD-notional open interest, base-coin OI,
 * mark price, index price, basis_bps, spread_bps — for the top-RANK_OI_SAMPLE_POOL perps on each
 * PROMOTED venue into `oi_snapshots` (one row per (venue, symbol, hour-bucket); ON CONFLICT DO
 * NOTHING → idempotent). This is the ONLY structural fetcher: the oi_change lens, the
 * get_trade_call OI factor, and the future B-DIR v3 / carry-v2 consumers all read the store.
 *
 * W1 changed three things and nothing else:
 *   1. Structural fields ride along. `fetchVenueUniverse` already pulls a bulk payload per venue;
 *      5 venues (HL/BYBIT/BITGET/GATE/MEXC) carry mark+index+bid+ask inside it at ZERO extra cost.
 *      `fetchStructuralGaps` closes the rest with 10 targeted bulk calls/hour across 7 venues.
 *   2. Retention is PERMANENT (Q2a) — see oi-snapshots.ts::pruneOiSnapshots. The former
 *      `RANK_OI_RETENTION_H` 30-day default would have started deleting accrued B-DIR v3 training
 *      history on 2026-07-26 12:00 UTC.
 *   3. ASTER/BINGX now produce rows (Q4). Their `notionalOI_usd` is a 24h-VOLUME proxy so OI stays
 *      NULL — but their basis/spread is real, and ASTER is the fleet's #1 emitter.
 *
 * Fail-soft per venue (one venue's outage never blocks the others). Run from the host crontab:
 *   docker exec <ctr> node dist/scripts/oi-snapshot-sampler.js
 *   docker exec <ctr> node dist/scripts/oi-snapshot-sampler.js --check   # read-only, ZERO writes
 *
 * NB (AOE-SPREAD-COVERAGE-W1, measured 2026-12-09): the pool (60) does NOT cover every served coin —
 * 171 of 229 BINANCE and 207 of 262 BYBIT keys served since 2026-12-05 sat outside it (vault
 * audits/AOE-SPREAD-COVERAGE-W1-evidence.md AC1). OI stays pool-only (a long-tail coin's OI factor stays
 * "warming", never a wrong value); SPREAD is recorded for every universe coin on `LIVE_VENUES`, the
 * venues the expectancy gate scores, from the bid/ask the run already holds (zero extra calls).
 * Those past-the-pool rows are written with source = 'spread-only' (ruling A1), so every reader that
 * takes the live pool as `source IS NULL` — the funding-accrual predicate first — still sees 60 per bucket.
 */

import type { ExchangeId } from '../types.js';
import { runScript } from '../lib/script-lifecycle.js';
import { fetchCurrentOiUsd } from '../lib/oi-sources.js';
import { fetchStructuralGaps } from '../lib/structural-sources.js';
import { fetchVenueUniverse } from '../lib/exchange-universe.js';
import {
  recordOiSnapshots,
  recordSpreadOnlySnapshots,
  bucketHour,
  pruneOiSnapshots,
  basisBps,
  spreadBps,
  type OiSnapshotInput,
  type SpreadOnlyInput,
} from '../lib/oi-snapshots.js';
import { getActivePromotedVenueIds } from '../lib/venue-store.js';

// OPS-SCAN-UNIVERSE-EXPAND-W1: derive from EXCHANGES (all promoted). W1: every venue is now
// sampled — oi-sources still returns [] for the volume-proxy venues (Aster/BingX), which now
// yields OI-NULL rows carrying real basis/spread rather than no row at all.
// OPS-VENUE-STATUS-DERIVED-REGISTRIES-W1 (R1): the venue set is no longer the static
// `PROMOTED_VENUE_IDS` — it is `getActivePromotedVenueIds()` (promoted MINUS retired), computed once
// per run inside `runOiSnapshotSampler`, so a retired venue stops being OI-sampled with zero code
// change here. See that function for the fail-safe (a DB error keeps the FULL list).
const POOL = Number(process.env.RANK_OI_SAMPLE_POOL ?? 60);

/**
 * AOE-SPREAD-COVERAGE-W1: the venues that get one row per UNIVERSE coin per bucket — exactly the
 * expectancy registry's `LIVE_VENUES` (src/scripts/expectancy/registry/registry-spec.ts), the venues the
 * gate charges a spread on. Every other venue keeps its pool-only rows.
 * Restated, not imported: importing registry-spec pulls the expectancy graph and tools/get-trade-call
 * into this hourly cron (70 → 176 modules, 18 → 213 ms to load, measured on the compiled tree). The two
 * sets are pinned equal by tests/unit/oi-snapshot-sampler-coverage.test.ts, so they cannot drift apart.
 */
export const SPREAD_UNIVERSE_VENUES: ReadonlySet<ExchangeId> = new Set<ExchangeId>(['BINANCE', 'BYBIT']);

/** Per-venue field coverage, so the audit reports MEASURED counts instead of assumed ones. */
export interface VenueCoverage {
  rows: number;
  oi: number;
  mark: number;
  index: number;
  basis: number;
  spread: number;
}

export interface SamplerResult {
  bucket: number;
  total: number;
  perVenue: Record<string, number>;
  coverage: Record<string, VenueCoverage>;
}

function countCoverage(rows: OiSnapshotInput[]): VenueCoverage {
  const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? 1 : 0);
  return rows.reduce<VenueCoverage>(
    (acc, r) => ({
      rows: acc.rows + 1,
      oi: acc.oi + n(r.oi),
      mark: acc.mark + n(r.mark),
      index: acc.index + n(r.index),
      basis: acc.basis + (basisBps(r.mark, r.index) !== null ? 1 : 0),
      spread: acc.spread + (spreadBps(r.bid, r.ask) !== null ? 1 : 0),
    }),
    { rows: 0, oi: 0, mark: 0, index: 0, basis: 0, spread: 0 },
  );
}

/**
 * Build one venue's rows for `bucket`: OI from `fetchCurrentOiUsd` (unchanged), structural fields
 * from the universe payload, gaps patched by `fetchStructuralGaps`. Union of both key sets — a coin
 * with basis but no OI still gets a row (Aster/BingX), and vice versa.
 *
 * AOE-SPREAD-COVERAGE-W1: on a `SPREAD_UNIVERSE_VENUES` venue every universe coin past the pool adds a
 * `spreadOnly` row carrying ONLY bid/ask — `recordSpreadOnlySnapshots` derives `spread_bps`, writes every
 * other value column NULL (no OI, no mark/index, no basis is claimed for a coin the pool did not
 * sample) and tags it source = 'spread-only'. The pool rows are built exactly as before and go through
 * the unchanged live writer; the tail adds no upstream call.
 */
async function buildVenueRows(
  venue: ExchangeId,
  bucket: number,
): Promise<{ pool: OiSnapshotInput[]; spreadOnly: SpreadOnlyInput[] }> {
  // ONE universe fetch per venue per run, threaded into the OI fetcher. Fetching it in both places
  // (the obvious shape) doubled the upstream call AND broke same-bucket determinism: two fetches of
  // a live-reordering ranking yield two different top-N slices, so a re-run inserted genuinely-new
  // rows for a bucket already written. `pool` is therefore the ONE authority on which coins this
  // run covers — no union, no second opinion. (A SPREAD_UNIVERSE_VENUES venue adds the rest of the
  // SAME universe fetch past the pool, so its row set is still decided once per run.)
  const universe = await fetchVenueUniverse(venue);
  const pool = universe.slice(0, POOL);
  const [oiRows, gaps] = await Promise.all([
    fetchCurrentOiUsd(venue, POOL, universe),
    fetchStructuralGaps(venue),
  ]);
  const oiByCoin = new Map(oiRows.map((r) => [r.coin, r]));
  const poolRows: OiSnapshotInput[] = pool.map((a) => {
    const oi = oiByCoin.get(a.coin);
    const g = gaps.get(a.coin) ?? {};
    return {
      symbol: a.coin,
      ts: bucket,
      oi: oi?.oi,
      contracts: oi?.contracts,
      // Inline (already-paid-for) value wins; the gap call only fills what the payload lacked.
      mark: a.markPx ?? g.markPx,
      index: a.indexPx ?? g.indexPx,
      bid: a.bidPx ?? g.bidPx,
      ask: a.askPx ?? g.askPx,
    };
  });
  if (!SPREAD_UNIVERSE_VENUES.has(venue)) return { pool: poolRows, spreadOnly: [] };
  // A coin appears once per bucket: a key the pool already holds never gets a second, spread-only row.
  const seen = new Set(pool.map((a) => a.coin));
  const tailRows: SpreadOnlyInput[] = [];
  for (const a of universe.slice(POOL)) {
    if (seen.has(a.coin)) continue;
    seen.add(a.coin);
    const g = gaps.get(a.coin) ?? {};
    tailRows.push({ symbol: a.coin, ts: bucket, bid: a.bidPx ?? g.bidPx, ask: a.askPx ?? g.askPx });
  }
  return { pool: poolRows, spreadOnly: tailRows };
}

export async function runOiSnapshotSampler(
  nowMs: number = Date.now(),
  opts: { check?: boolean } = {},
): Promise<SamplerResult> {
  const bucket = bucketHour(nowMs);
  const perVenue: Record<string, number> = {};
  const coverage: Record<string, VenueCoverage> = {};
  let total = 0;
  // Single construction point: the ACTIVE promoted venues (retired excluded). Fail-safe to the full
  // static list on a DB read error — see getActivePromotedVenueIds. `nowMs` threads the same clock.
  const venues = await getActivePromotedVenueIds(nowMs);
  for (const venue of venues) {
    try {
      const { pool, spreadOnly } = await buildVenueRows(venue, bucket);
      coverage[venue] = countCoverage([...pool, ...spreadOnly]);
      // --check is READ-ONLY: it fetches + reports coverage and writes nothing. The pool is written
      // first, through the unchanged live insert; a venue with no tail never calls the second writer.
      const nPool = opts.check ? 0 : await recordOiSnapshots(venue, pool);
      const nTail = opts.check || spreadOnly.length === 0 ? 0 : await recordSpreadOnlySnapshots(venue, spreadOnly);
      const n = nPool + nTail;
      perVenue[venue] = n;
      total += n;
      const c = coverage[venue];
      console.log(
        `[oi-sampler] ${venue}: ${opts.check ? `${c.rows} rows (CHECK — 0 written)` : `${n} snapshots`} ` +
          `@ ${new Date(bucket).toISOString()} | oi=${c.oi} mark=${c.mark} index=${c.index} ` +
          `basis=${c.basis} spread=${c.spread}` +
          (spreadOnly.length ? ` | spread-only=${spreadOnly.length}` : ''),
      );
    } catch (err) {
      perVenue[venue] = 0;
      console.error(
        `[oi-sampler] ${venue} FAILED (fail-soft):`,
        err instanceof Error ? err.message : err,
      );
    }
  }
  // Q2a: PERMANENT retention. This call is a no-op guard, kept so the one place a future wave
  // would re-enable deletion stays visible; a finite retention now THROWS in oi-snapshots.ts.
  if (!opts.check) {
    try {
      await pruneOiSnapshots();
    } catch (err) {
      console.error('[oi-sampler] retention guard failed (non-fatal):', err instanceof Error ? err.message : err);
    }
  }
  return { bucket, total, perVenue, coverage };
}

// require.main guard (CJS, target ES2022) — cron invokes this directly.
if (require.main === module) {
  const check = process.argv.includes('--check');
  // OPS-SCRIPT-EXIT-LIFECYCLE-W1: the prior tail exited WITHOUT draining, which
  // could abort in-flight fire-and-forget writes (dbExec/dbRun are
  // fire-and-forget on PG). runScript drains first, then exits.
  void runScript('oi-snapshot-sampler', async () => {
    const r = await runOiSnapshotSampler(Date.now(), { check });
    console.log(`[oi-sampler] done${check ? ' (CHECK — zero writes)' : ''}`, JSON.stringify(r));
  });
}
