/**
 * aoe-router-live-rows.test.ts — AOE-ROUTER-W1 AC1.3: the registry's readers see the base call of a routed row.
 *
 * The same calls are stored twice, as the current rule serves them and as live routes serve them, in two databases. Both
 * readers of `signals` (registry-db.ts `readLiveRows`, T6's live read; `liveRowPages`, T12's nightly) must return the
 * same rows from either one: every condition, the routed winner included, is scored on the calls the current rule would
 * have served.
 *
 * SPAWN BUDGET: none required — nothing here spawns a process.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { AOE_ROUTER_ENV, applyRoute, routeSuffixOf } from '../../src/lib/aoe-router.js';
import { resolveVerdictRule, ruleConfigId } from '../../src/lib/verdict-rule-registry.js';
import { liveRowPages, readLiveRows, type Db } from '../../src/scripts/expectancy/registry/registry-db.js';
import type { LiveRow } from '../../src/scripts/expectancy/registry/registry-live.js';
import { BASE_ASSIGNMENT } from '../fixtures/aoe-router/base-assignment.js';
import { EVERY_CELL, R2H } from '../fixtures/aoe-router/routes.js';

vi.setConfig({ testTimeout: 60_000 }); // a Postgres started in process: on a busy runner the default 5 s would time the machine

const ENV = {} as NodeJS.ProcessEnv, ON = { [AOE_ROUTER_ENV]: '1' } as NodeJS.ProcessEnv;
const FROM_S = 1_800_000_000;
const dbOf = (pg: PGlite): Db => ({ query: async <T>(sql: string, params: readonly unknown[]) => (await pg.query(sql, [...params])).rows as T[] });

interface Stored { signal: string; confidence: number; timeframe: string; exchange: string; regime: string | null; version: number | null; configId: string | null }
/** One recorded call per (venue, timeframe, regime, side, decisive), as stored with and without live routes. */
const BOTH = ['BINANCE', 'BYBIT'].flatMap((exchange) => ['1m', '1h', '2h'].flatMap((timeframe) => (['TRENDING_UP', 'TRENDING_DOWN', 'RANGING', null] as const).flatMap((regime) =>
  (['BUY', 'SELL'] as const).flatMap((m) => (['HOLD', m] as const).map((v1) => {
    const base = resolveVerdictRule({ timeframe, regime, m: { signal: m, rawScore: m === 'BUY' ? 60 : -60, confidence: 70 }, v1: { signal: v1, rawScore: 3 } }, { assignment: BASE_ASSIGNMENT, env: ENV });
    const row = (r: typeof base): Stored => ({ signal: r.served.signal, confidence: r.served.confidence, timeframe, exchange, regime, version: r.stamp.verdictRuleVersion, configId: r.stamp.ruleConfigId });
    return { base: row(base), routed: row(applyRoute({ venue: exchange, timeframe }, base, { routes: EVERY_CELL, env: ON })) };
  })))));
/** Rows no registry stamped: before the column existed, and a config id that is not one of ours. Unchanged by either reader. */
const OLD: Stored[] = [
  { signal: 'SELL', confidence: 60, timeframe: '2h', exchange: 'BINANCE', regime: null, version: null, configId: null },
  { signal: 'BUY', confidence: 60, timeframe: '2h', exchange: 'BINANCE', regime: 'RANGING', version: 2, configId: 'legacy' },
];

async function storeOf(rows: readonly Stored[]): Promise<PGlite> {
  const pg = await PGlite.create();
  await pg.exec('CREATE TABLE signals (id BIGSERIAL PRIMARY KEY, created_at BIGINT NOT NULL, coin TEXT NOT NULL, signal TEXT NOT NULL, confidence INTEGER NOT NULL, timeframe TEXT NOT NULL, exchange TEXT NOT NULL, regime TEXT, rule_config_id TEXT, verdict_rule_version SMALLINT)');
  for (const [i, r] of rows.entries()) {
    await pg.query('INSERT INTO signals (created_at, coin, signal, confidence, timeframe, exchange, regime, rule_config_id, verdict_rule_version) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
      [FROM_S + Math.floor(i / 2), `C${i}`, r.signal, r.confidence, r.timeframe, r.exchange, r.regime, r.configId, r.version]);
  }
  return pg;
}
const paged = async (db: Db, page: number): Promise<LiveRow[]> => { const out: LiveRow[] = []; for await (const p of liveRowPages(db, FROM_S, page)) out.push(...p); return out; };

let plain: PGlite, live: PGlite;
beforeAll(async () => {
  plain = await storeOf([...BOTH.map((b) => b.base), ...OLD]);
  live = await storeOf([...BOTH.map((b) => b.routed), ...OLD]);
}, 60_000);
afterAll(async () => { await plain.close(); await live.close(); });

describe('AC1.3 — a routed row is read as its base call', () => {
  it('the two stores differ exactly on the routed rows: the side and the id', () => {
    const differ = BOTH.filter((b) => JSON.stringify(b.base) !== JSON.stringify(b.routed));
    expect(differ.length).toBe(BOTH.filter((b) => b.base.exchange === 'BINANCE').length);
    for (const { base, routed } of differ) {
      expect({ ...routed, signal: base.signal, configId: base.configId }).toEqual(base);
      expect(routed.signal).not.toBe(base.signal);
      expect(routed.configId).toMatch(/\.aoe\.BINANCE\./);
    }
    expect(new Set(differ.map((b) => b.base.version))).toEqual(new Set([2, 3]));
  });

  it('readLiveRows and liveRowPages return the same rows from either store', async () => {
    const want = await readLiveRows(dbOf(plain), FROM_S);
    expect(want).toHaveLength(BOTH.length + OLD.length);
    expect(want.map((r) => [r.signal, r.ruleConfigId, r.verdictRuleVersion])).toEqual([...BOTH.map((b) => b.base), ...OLD].map((r) => [r.signal, r.configId, r.version]));
    expect(await readLiveRows(dbOf(live), FROM_S)).toEqual(want);
    for (const page of [1, 7, 50_000]) {
      expect(await paged(dbOf(plain), page), `plain, page ${page}`).toEqual(want);
      expect(await paged(dbOf(live), page), `routed, page ${page}`).toEqual(want);
    }
  });

  it('a suffix neither reader can read stops the read: no row is scored on a guess', async () => {
    const pg = await storeOf([{ ...BOTH[0].base, signal: 'SELL', configId: `${ruleConfigId({ env: ENV })}${routeSuffixOf(R2H)}` }]);
    await expect(readLiveRows(dbOf(pg), FROM_S)).rejects.toThrow(/aoe-router/);
    await expect(paged(dbOf(pg), 10)).rejects.toThrow(/aoe-router/);
    await pg.close();
  });
});
