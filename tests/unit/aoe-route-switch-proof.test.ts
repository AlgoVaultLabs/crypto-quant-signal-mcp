/**
 * aoe-route-switch-proof.test.ts — AOE-ROUTER-W1 AC1.5: the two switch proofs, run on rows the router itself stamped.
 *
 *   aoe-route-switch-proof.sh     proves a live route: every id known, every routed row in its cell, none missed, every
 *                                 scorer capture still the rule's own call, and every other row as its capture has it.
 *   verdict-rule-switch-proof.sh  proves a verdict-rule switch, and must count the same whether routes are live or not.
 *
 * Each script's self-test cannot run its SQL, so it pins every counter's rule word for word; the mutants here prove that
 * breaking any one of them turns it red. What the SQL MEANS is proven by running it: PGlite (Postgres in-process) over
 * rows built by `resolveVerdictRule` and `applyRoute`. Its tables have the feature columns and no other, so a proof that
 * named an outcome column would not run at all.
 *
 * SPAWN BUDGET: every block that starts a process declares its own timeout. One self-test starts over a thousand short
 * processes, so they run four at a time, and a mutant of the SQL alone skips the cases that only count.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AoeRoute } from '../../src/lib/aoe-route-assignment.js';
import { AOE_ROUTER_ENV, applyRoute, routeSuffixOf } from '../../src/lib/aoe-router.js';
import { resolveVerdictRule, ruleConfigId } from '../../src/lib/verdict-rule-registry.js';
import { BASE_ASSIGNMENT } from '../fixtures/aoe-router/base-assignment.js';
import { R2H, routeOf } from '../fixtures/aoe-router/routes.js';

vi.setConfig({ testTimeout: 60_000 }); // a Postgres in process: on a busy runner the default 5 s would time the machine

const ROOT = join(__dirname, '..', '..');
const ROUTE_PROOF = join(ROOT, 'ops', 'scripts', 'aoe-route-switch-proof.sh');
const RULE_PROOF = join(ROOT, 'ops', 'scripts', 'verdict-rule-switch-proof.sh');
const ENV = {} as NodeJS.ProcessEnv, ON = { [AOE_ROUTER_ENV]: '1' } as NodeJS.ProcessEnv;
const BASE_ID = ruleConfigId({ assignment: BASE_ASSIGNMENT, env: ENV });
const SINCE = 1_800_000_000;
const R1H = routeOf('BINANCE', '1h', 'short');
const ROUTES = [R2H, R1H];
const argOf = (routes: readonly AoeRoute[]): string => routes.map((r) => routeSuffixOf(r).slice('.aoe.'.length)).join(',') || 'none';

/** A script's own function, called from a sourced copy. */
function bash(script: string, body: string, ...args: string[]): string {
  const r = spawnSync('bash', ['-c', `source "$1"; shift; ${body}`, '_', script, ...args], { encoding: 'utf8', timeout: 20_000 });
  if (r.status !== 0) throw new Error(`exit ${r.status}: ${r.stderr}`);
  return r.stdout;
}

// ── the rows ────────────────────────────────────────────────────────────────────────────────────────────────────
interface Row {
  at: number; signal: string; timeframe: string; exchange: string; regime: string | null; v: number | null; id: string | null; hash: string;
  /** Its scorer capture, the rule's own call whatever served (ruling Q1), or null when it has none. */
  ssi: { signal: string; v: number; id: string | null; decisive: boolean; m: string | null; f: string | null } | null;
}
let seq = 0;
/** One recorded call as the current rule serves it, or as `routes` serve it. */
function call(o: { venue?: string; timeframe?: string; regime?: string; m: 'BUY' | 'SELL'; decisive?: boolean }, routes: readonly AoeRoute[] = []): Row {
  const venue = o.venue ?? 'BINANCE', timeframe = o.timeframe ?? '2h', regime = o.regime ?? 'TRENDING_DOWN';
  const rule = resolveVerdictRule(
    { timeframe, regime, m: { signal: o.m, rawScore: o.m === 'BUY' ? 60 : -60, confidence: 70 }, v1: { signal: o.decisive ? 'HOLD' : o.m, rawScore: 3 } },
    { assignment: BASE_ASSIGNMENT, env: ENV });
  const r = applyRoute({ venue, timeframe }, rule, { routes, env: ON });
  return {
    at: SINCE + (++seq), signal: r.served.signal, timeframe, exchange: venue, regime, v: r.stamp.verdictRuleVersion, id: r.stamp.ruleConfigId, hash: `h${seq}`,
    ssi: { signal: r.base.served.signal, v: r.base.stamp.verdictRuleVersion, id: r.base.stamp.ruleConfigId, decisive: r.capture.trendDecisive, m: r.capture.verdictM, f: r.capture.verdictF },
  };
}
/** n of each recorded class in and around the two routed cells. */
const corpus = (n: number, routes: readonly AoeRoute[]): Row[] => Array.from({ length: n }, () => [
  call({ m: 'SELL' }, routes), call({ m: 'SELL', decisive: true }, routes), call({ m: 'BUY' }, routes),
  call({ timeframe: '1h', m: 'SELL' }, routes), call({ timeframe: '1h', m: 'BUY', decisive: true, regime: 'TRENDING_UP' }, routes), call({ timeframe: '1h', m: 'SELL', decisive: true }, routes),
  call({ venue: 'BYBIT', m: 'SELL' }, routes), call({ timeframe: '4h', m: 'SELL' }, routes),
]).flat();

let pg: PGlite;
beforeAll(async () => {
  pg = await PGlite.create();
  // The feature columns the proofs may read, and nothing else: no outcome, no price, no label.
  await pg.exec(`
    CREATE TABLE signals (id BIGSERIAL PRIMARY KEY, created_at BIGINT NOT NULL, signal TEXT NOT NULL, timeframe TEXT NOT NULL, signal_hash TEXT, exchange TEXT NOT NULL, verdict_rule_version SMALLINT, rule_config_id TEXT);
    CREATE TABLE band_signals (created_at BIGINT NOT NULL, timeframe TEXT NOT NULL, regime TEXT, verdict_rule_version SMALLINT);
    CREATE TABLE signal_scorer_inputs (scorer_input_id BIGSERIAL PRIMARY KEY, decided_at INTEGER NOT NULL, signal_hash TEXT NOT NULL, signal TEXT NOT NULL, exchange TEXT NOT NULL, timeframe TEXT NOT NULL, regime TEXT, verdict_rule_version SMALLINT NOT NULL, rule_config_id TEXT, trend_decisive BOOLEAN, verdict_m TEXT, verdict_f TEXT, UNIQUE (signal_hash, exchange));`);
}, 60_000);
afterAll(async () => { await pg.close(); });

/** The emitted SQL over `rows`: every COUNT line, by name. */
async function countsOf(sql: string, rows: readonly Row[]): Promise<Record<string, number>> {
  await pg.exec('TRUNCATE signals, band_signals, signal_scorer_inputs');
  for (const r of rows) {
    await pg.query('INSERT INTO signals (created_at, signal, timeframe, signal_hash, exchange, verdict_rule_version, rule_config_id) VALUES ($1, $2, $3, $4, $5, $6, $7)', [r.at, r.signal, r.timeframe, r.hash, r.exchange, r.v, r.id]);
    if (r.ssi) {
      await pg.query('INSERT INTO signal_scorer_inputs (decided_at, signal_hash, signal, exchange, timeframe, regime, verdict_rule_version, rule_config_id, trend_decisive, verdict_m, verdict_f) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) ON CONFLICT DO NOTHING',
        [r.at, r.hash, r.ssi.signal, r.exchange, r.timeframe, r.regime, r.ssi.v, r.ssi.id, r.ssi.decisive, r.ssi.m, r.ssi.f]);
    }
  }
  const out: Record<string, number> = {};
  for (const res of await pg.exec(sql)) {
    for (const row of res.rows as Record<string, unknown>[]) {
      const m = /^COUNT (\S+)=(\d+)$/.exec(String(Object.values(row)[0]));
      if (m) { expect(out, `${m[1]} twice`).not.toHaveProperty([m[1]]); out[m[1]] = Number(m[2]); }
    }
  }
  return out;
}

describe('aoe-route-switch-proof.sh', () => {
  let sql: string, none: string;
  beforeAll(() => {
    sql = bash(ROUTE_PROOF, 'routes="$(routes_of "$3")" || exit 9; proof_sql "$1" "$2" "$routes"', String(SINCE), BASE_ID, argOf(ROUTES));
    none = bash(ROUTE_PROOF, 'routes="$(routes_of "$3")" || exit 9; proof_sql "$1" "$2" "$routes"', String(SINCE), BASE_ID, 'none');
  }, 30_000);
  const S2 = 'route_served_BINANCE_2h_short', S1 = 'route_served_BINANCE_1h_short';
  const CLEAN = { wrong_id: 0, route_outside: 0, route_missed: 0, row_off_capture: 0, capture_off_rule: 0 };

  it('rows the router served under these routes: every strict counter 0, each route\'s own served count', async () => {
    const n = 4, rows = corpus(n, ROUTES);
    // 2h short (an M cell): both SELL readings. 1h short (an F cell): the plain SELL, and the decisive BUY the rule fades.
    expect(await countsOf(sql, rows)).toEqual({ ...CLEAN, rows: rows.length, [S2]: 2 * n, [S1]: 2 * n });
    expect(await countsOf(none, corpus(n, []))).toEqual({ ...CLEAN, rows: rows.length });
  });

  it('routes committed but not serving: every admitted base call is missed', async () => {
    expect(await countsOf(sql, corpus(3, []))).toEqual({ ...CLEAN, rows: 24, route_missed: 12, [S2]: 0, [S1]: 0 });
  });

  it('routes serving that the proof was told are not live: wrong, and in no route\'s cell', async () => {
    expect(await countsOf(none, corpus(3, ROUTES))).toEqual({ ...CLEAN, rows: 24, wrong_id: 12, route_outside: 12 });
  });

  it('one bad row moves exactly the counters that own its fault', async () => {
    const good = corpus(2, ROUTES), routed = call({ m: 'SELL' }, ROUTES), bare = call({ m: 'BUY' }, ROUTES);
    const faded = call({ timeframe: '1h', m: 'BUY', decisive: true, regime: 'TRENDING_UP' }, ROUTES);
    const want = { ...CLEAN, rows: good.length + 1, [S2]: 4, [S1]: 4 };
    const captured = (row: Row, ssi: Partial<NonNullable<Row['ssi']>>): Row => ({ ...row, ssi: { ...row.ssi!, ...ssi } });
    /** A call no route admits, stored on the other side under the bare id. */
    const flipped = (row: Row): Row => ({ ...row, signal: row.signal === 'BUY' ? 'SELL' : 'BUY' });
    expect([routed.id, routed.signal, routed.ssi]).toEqual([BASE_ID + routeSuffixOf(R2H), 'BUY', { signal: 'SELL', v: 2, id: BASE_ID, decisive: false, m: 'SELL', f: 'SELL' }]);
    for (const [label, row, moved] of [
      ['one more routed row', routed, { [S2]: 5 }],
      ['a row with no id', { ...bare, id: null }, { wrong_id: 1 }],
      ['another base id', { ...bare, id: 'e'.repeat(64) }, { wrong_id: 1 }],
      ['another base id under a live route', { ...routed, id: 'e'.repeat(64) + routeSuffixOf(R2H) }, { wrong_id: 1, [S2]: 5 }],
      ['a route that is not live', { ...routed, id: BASE_ID + routeSuffixOf(routeOf('BINANCE', '2h', 'short', { sideRule: 'fade' }, 'S2@8h')) }, { wrong_id: 1, route_outside: 1 }],
      ['a cut-off suffix', { ...routed, id: `${BASE_ID}.aoe.BINANCE.2h` }, { wrong_id: 1, route_outside: 1 }],
      ['a routed row on another timeframe', { ...routed, timeframe: '4h' }, { route_outside: 1 }],
      ['a routed row on another venue', { ...routed, exchange: 'BYBIT' }, { route_outside: 1 }],
      ['a routed row whose base call was the other side', captured(routed, { signal: 'BUY', m: 'BUY', f: 'BUY' }), { route_outside: 1 }],
      ['a routed row stamped but not flipped', { ...routed, signal: 'SELL' }, { route_outside: 1 }],
      ['a routed row with no scorer row', { ...routed, ssi: null }, { route_outside: 1, row_off_capture: 1 }],
      ['an admitted base call served unrouted', call({ m: 'SELL' }), { route_missed: 1 }],
      ['an admitted base call served unrouted with no id', { ...call({ m: 'SELL' }), id: null }, { wrong_id: 1, route_missed: 1 }],
      ['an admitted base call served unrouted with no scorer row', { ...call({ m: 'SELL' }), ssi: null }, { route_missed: 1, row_off_capture: 1 }],
      ['an admitted base call flipped but stamped with the bare id', { ...routed, id: BASE_ID }, { route_missed: 1, row_off_capture: 1 }],
      ['the same with no scorer row: nothing left says it was flipped', { ...routed, id: BASE_ID, ssi: null }, { row_off_capture: 1 }],
      ['another timeframe\'s call flipped under the bare id', flipped(call({ timeframe: '4h', m: 'SELL' })), { row_off_capture: 1 }],
      ['another venue\'s call flipped under the bare id', flipped(call({ venue: 'BYBIT', m: 'SELL' })), { row_off_capture: 1 }],
      ['another timeframe\'s call with no scorer row', { ...call({ timeframe: '4h', m: 'SELL' }), ssi: null }, { row_off_capture: 1 }],
      ['a routed row stamped 3 in an M cell', { ...routed, v: 3 }, { row_off_capture: 1, [S2]: 5 }],
      ['a routed row with no version', { ...routed, v: null }, { row_off_capture: 1, [S2]: 5 }],
      ['a routed row with no version and no scorer row', { ...routed, v: null, ssi: null }, { route_outside: 1, row_off_capture: 1 }],
      ['an unrouted row with no version', { ...bare, v: null }, { row_off_capture: 1 }],
      ['the cell\'s other side, unrouted', call({ m: 'BUY' }), {}],
      ['the same call on another venue, unrouted', call({ venue: 'BYBIT', m: 'SELL' }), {}],
      ['the same call on another timeframe, unrouted', call({ timeframe: '4h', m: 'SELL' }), {}],
      ['a capture that holds the side served', captured(routed, { signal: routed.signal }), { capture_off_rule: 1, [S2]: 5 }],
      ['a capture that holds the routed id', captured(routed, { id: routed.id }), { capture_off_rule: 1, [S2]: 5 }],
      ['a capture with no id', captured(routed, { id: null }), { capture_off_rule: 1, [S2]: 5 }],
      ['a capture under another base id', captured(routed, { id: 'e'.repeat(64) }), { capture_off_rule: 1, [S2]: 5 }],
      ['a capture with no verdict of its rule', captured(routed, { m: null }), { capture_off_rule: 1, route_outside: 1 }],
      ['a faded call captured as the engine read it', captured(faded, { signal: 'BUY' }), { capture_off_rule: 1, [S1]: 5 }],
      ['a faded call captured under the M version', captured(faded, { v: 2 }), { capture_off_rule: 1, row_off_capture: 1, [S1]: 5 }],
      ['an unrouted call captured on the other side', captured(bare, { signal: 'SELL' }), { capture_off_rule: 1, row_off_capture: 1 }],
      ['a bad row before --since', { ...captured(bare, { id: null, signal: 'SELL' }), id: null, at: SINCE - 1 }, { rows: good.length }],
    ] as ReadonlyArray<readonly [string, Row, Record<string, number>]>) {
      expect(await countsOf(sql, [...good, row]), label).toEqual({ ...want, ...moved });
    }
    // A double-written row (one hash, two rows) is one served call.
    expect(await countsOf(sql, [...good, routed, { ...routed }])).toEqual({ ...want, rows: good.length + 2, [S2]: 5 });
  });

  it('every state a row and its capture can be in: the five counters clear the rows the router stores, and no other', { timeout: 60_000 }, async () => {
    const SIDES = ['BUY', 'SELL'], routedId = BASE_ID + routeSuffixOf(R2H), deadId = BASE_ID + routeSuffixOf(routeOf('BINANCE', '2h', 'short', { sideRule: 'fade' }, 'S2@8h'));
    const captures = [null, ...SIDES.flatMap((signal) => [2, 3].flatMap((v) => [BASE_ID, routedId, null].flatMap((id) => SIDES.flatMap((m) => SIDES.map((f) => ({ signal, v, id, m, f }))))))];
    const rows = [['BINANCE', '2h'], ['BINANCE', '4h'], ['BYBIT', '2h']].flatMap(([exchange, timeframe]) => SIDES.flatMap((signal) => [null, 2, 3].flatMap((v) =>
      [BASE_ID, routedId, deadId, 'e'.repeat(64), null].flatMap((id) => captures.map((ssi) => ({ exchange, timeframe, signal, v, id, ssi })))))).map((r, i) => ({ ...r, hash: `x${i}` }));
    // Said without the script: the capture is the rule's own call under the bare id, and the row is that call or, in the
    // routed cell, its fade under the routed id.
    const right = rows.filter(({ ssi, ...r }) => {
      if (ssi === null || ssi.id !== BASE_ID || ssi.signal !== (ssi.v === 3 ? ssi.f : ssi.m) || r.v !== ssi.v) return false;
      const routed = r.exchange === 'BINANCE' && r.timeframe === '2h' && ssi.signal === 'SELL';
      return r.signal === (routed ? 'BUY' : ssi.signal) && r.id === (routed ? routedId : BASE_ID);
    });
    expect([rows.length, right.length]).toEqual([3 * 2 * 3 * 5 * 49, 3 * 8]);
    await pg.exec('TRUNCATE signals, band_signals, signal_scorer_inputs');
    await pg.query(`INSERT INTO signals (created_at, signal, timeframe, signal_hash, exchange, verdict_rule_version, rule_config_id)
      SELECT ${SINCE}, signal, timeframe, hash, exchange, v, id FROM json_to_recordset($1) AS r(signal text, timeframe text, hash text, exchange text, v smallint, id text)`, [JSON.stringify(rows)]);
    await pg.query(`INSERT INTO signal_scorer_inputs (decided_at, signal_hash, signal, exchange, timeframe, verdict_rule_version, rule_config_id, verdict_m, verdict_f)
      SELECT ${SINCE}, hash, signal, exchange, timeframe, v, id, m, f FROM json_to_recordset($1) AS r(hash text, signal text, exchange text, timeframe text, v smallint, id text, m text, f text)`,
    [JSON.stringify(rows.flatMap(({ ssi, hash, exchange, timeframe }) => (ssi ? [{ ...ssi, hash, exchange, timeframe }] : [])))]);
    // The proof's own conditions: each count becomes the list of the rows it counts, and nothing else is touched.
    const flagged = new Set<string>(), counters: string[] = [];
    for (const res of await pg.exec(sql.replaceAll('(SELECT count(*) FROM', "(SELECT coalesce(string_agg(signal_hash, ','), '') FROM"))) {
      for (const row of res.rows as Record<string, unknown>[]) {
        const m = /^COUNT (\S+)=(.*)$/.exec(String(Object.values(row)[0]));
        if (m && m[1] in CLEAN) { counters.push(m[1]); for (const h of m[2].split(',')) flagged.add(h); }
      }
    }
    expect(counters.sort()).toEqual(Object.keys(CLEAN).sort());
    expect(rows.filter((r) => !flagged.has(r.hash))).toEqual(right);
  });

  it('the F cell: the base side is the rule\'s served side, so a version-2 stamp on a faded call is outside', async () => {
    const faded = call({ timeframe: '1h', m: 'BUY', decisive: true, regime: 'TRENDING_UP' }, ROUTES);
    expect([faded.signal, faded.v]).toEqual(['BUY', 3]);
    expect((await countsOf(sql, [faded]))[S1]).toBe(1);
    expect(await countsOf(sql, [{ ...faded, v: 2 }])).toMatchObject({ route_outside: 1, [S1]: 0 });
    // Flipped but stamped bare: its base side is still the rule's, so it is a missed call, not a clean one.
    expect(await countsOf(sql, [{ ...faded, id: BASE_ID }])).toMatchObject({ wrong_id: 0, route_outside: 0, route_missed: 1, [S1]: 0 });
  });

  it('--routes takes what route-propose prints and nothing else', { timeout: 60_000 }, () => {
    const accepts = (spec: string): boolean => spawnSync('bash', ['-c', 'source "$1"; routes_of "$2" >/dev/null', '_', ROUTE_PROOF, spec], { timeout: 20_000 }).status === 0;
    const one = argOf([R2H]);
    expect([accepts('none'), accepts(one), accepts(argOf(ROUTES))]).toEqual([true, true, true]);
    for (const bad of ['', `${one},`, `,${one}`, `${one},${one}`, `${one},none`, one.slice(0, -1), one.replace('short', 'SELL'), one.replace('BINANCE', 'binance'), `.aoe.${one}`, `${one}'; DROP TABLE signals; --`, `${one} `]) {
      expect(accepts(bad), bad).toBe(false);
    }
    // Two conditions on one cell can never both be live.
    expect(accepts(`${one},${argOf([routeOf('BINANCE', '2h', 'short', { sideRule: 'fade' }, 'S2@8h')])}`)).toBe(false);
  });
});

describe('verdict-rule-switch-proof.sh counts base calls (Design 8)', () => {
  let sql: string;
  beforeAll(() => {
    sql = bash(RULE_PROOF, 'proof_sql "$1" "$2" "$(cells_array "$3")" "$4"', String(SINCE), BASE_ID, '1h:TRENDING_UP,1h:TRENDING_DOWN', '1h');
  }, 30_000);

  it('the same counters whether routes are live or not', async () => {
    const plain = await countsOf(sql, corpus(3, [])), routed = await countsOf(sql, corpus(3, ROUTES));
    expect(plain).toMatchObject({ rows: 24, unjoined: 0, wrong_config: 0, v1: 0, v3_outside: 0, f_missed: 0, f_served: 6, f_served_1h: 6 });
    expect(routed).toEqual(plain);
  });

  it('a real fault still shows under live routes', async () => {
    const routed = call({ m: 'SELL' }, ROUTES), faded = call({ timeframe: '1h', m: 'BUY', decisive: true, regime: 'TRENDING_UP' }, ROUTES);
    for (const [label, row, moved] of [
      ['another base id under a route', { ...routed, id: 'e'.repeat(64) + routeSuffixOf(R2H) }, { wrong_config: 1 }],
      ['a suffix that does not parse', { ...routed, id: `${BASE_ID}.aoe.BINANCE.2h` }, { wrong_config: 1 }],
      ['a routed stamp on the base side: not decoded', { ...routed, signal: 'SELL' }, { wrong_config: 1 }],
      ['a routed F call stamped 2', { ...faded, v: 2 }, { f_missed: 1 }],
      ['a routed M call stamped 3', { ...routed, v: 3 }, { v3_outside: 1 }],
    ] as ReadonlyArray<readonly [string, Row, Record<string, number>]>) {
      expect(await countsOf(sql, [row]), label).toMatchObject({ rows: 1, wrong_config: 0, v3_outside: 0, f_missed: 0, ...moved });
    }
  });
});

// ── each self-test goes red when any one counter's rule is broken ────────────────────────────────────────────────
/** `--self-test` of a mutated copy: its exit code and last line. */
function selfTestOf(script: string, mutate: (src: string) => string): Promise<{ code: number | null; last: string }> {
  const src = readFileSync(script, 'utf8'), out = mutate(src);
  if (mutate !== same && out === src) throw new Error('the mutant changed nothing');
  const dir = mkdtempSync(join(tmpdir(), 'aoe-proof-')), file = join(dir, 'proof.sh');
  writeFileSync(file, out);
  return new Promise((res) => {
    const p = spawn('bash', [file, '--self-test'], { timeout: 60_000 });
    let so = '';
    p.stdout.on('data', (b: Buffer) => { so += b.toString(); });
    p.on('close', (code) => { rmSync(dir, { recursive: true, force: true }); res({ code, last: so.trim().split('\n').at(-1) ?? '' }); });
  });
}
const same = (s: string): string => s;
/** Without the cases over canned counts: they never see the SQL, and they are most of a self-test's processes. */
const pinOnly = (src: string): string => src.replace('\n  expect_verdict() {', '\n  expect_verdict() { return 0;');
/** Break the rule inside `proof_sql` only, never the copy the self-test compares it with: that pin is what must see it. */
const inSql = (from: string | RegExp, to: string) => (src: string): string => {
  const a = src.indexOf('\nproof_sql() {'), b = src.indexOf('\n}\n', a), sql = src.slice(a, b), broken = sql.replace(from, to);
  if (broken === sql) throw new Error('the mutant changed nothing');
  return pinOnly(src.slice(0, a) + broken + src.slice(b));
};
/** Four at a time, results in order: fifty self-tests at once would starve every other test file of the machine. */
async function inFours<T, R>(xs: readonly T[], f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  await Promise.all([0, 1, 2, 3].map(async () => { for (let i = next++; i < xs.length; i = next++) out[i] = await f(xs[i]); }));
  return out;
}

describe('AC1.5 — both self-tests go red when any one counter\'s rule is broken', () => {
  const ROUTE_MUTANTS: ReadonlyArray<readonly [string, (s: string) => string]> = [
    ['rows', inSql("'COUNT rows=' || (SELECT count(*) FROM s)", "'COUNT rows=' || (SELECT count(*) FROM s WHERE routed)")],
    ['wrong_id: NULL ids pass', inSql('rule_config_id IS DISTINCT FROM', 'rule_config_id <>')],
    ['wrong_id: any suffix passes', inSql('AND NOT EXISTS (SELECT 1 FROM live WHERE s.rule_config_id =', "AND NOT (routed) AND NOT EXISTS (SELECT 1 FROM live WHERE s.rule_config_id =")],
    ['route_outside: an unknown passes', inSql('in_cell IS NOT TRUE', 'in_cell IS FALSE')],
    ['route_outside: the venue is not checked', inSql('c.exchange = live.venue AND ', '')],
    ['route_outside: the base side is not checked', inSql(' AND c.rule_side = live.base_signal', '')],
    ['route_missed: the side is not checked', inSql(' AND live.base_signal IN (j.signal, j.rule_side)', '')],
    ['route_missed: a call flipped under the bare id passes', inSql('live.base_signal IN (j.signal, j.rule_side)', 'live.base_signal = j.signal')],
    ['route_missed: a call with no scorer row passes', inSql('live.base_signal IN (j.signal, j.rule_side)', 'live.base_signal = j.rule_side')],
    ['route_missed: routed rows count', inSql('WHERE NOT routed AND', 'WHERE routed AND')],
    ['route_served: any routed row counts', inSql('WHERE in_cell AND suffix =', 'WHERE suffix =')],
    ['route_served: double writes count', inSql('count(DISTINCT (signal_hash, exchange))', 'count(*)')],
    ['row_off_capture: a row with no capture passes', inSql('captured IS NULL OR ', '')],
    ['row_off_capture: the version is not checked', inSql('v IS DISTINCT FROM captured_v OR ', '')],
    ['row_off_capture: a missing version passes', inSql('v IS DISTINCT FROM captured_v', 'v <> captured_v')],
    ['row_off_capture: the side is not checked', inSql(' OR (NOT routed AND signal <> captured)', '')],
    ['row_off_capture: a live route\'s own fade counts', inSql('(NOT routed AND signal <> captured)', 'signal <> captured')],
    ['capture_off_rule: the side is not checked', inSql(/ OR signal IS DISTINCT FROM CASE WHEN verdict_rule_version = 3 THEN verdict_f ELSE verdict_m END/, '')],
    ['capture_off_rule: the id is not checked', inSql(/rule_config_id IS DISTINCT FROM '\$expect' OR signal/, 'signal')],
    ['capture_off_rule: NULL ids pass', inSql("(rule_config_id IS DISTINCT FROM '$expect' OR signal", "(rule_config_id <> '$expect' OR signal")],
    ['capture_off_rule: a routed id passes', inSql("(rule_config_id IS DISTINCT FROM '$expect' OR signal", "(left(rule_config_id, 64) IS DISTINCT FROM '$expect' OR signal")],
    ['capture_off_rule: a fade is judged by the M verdict', inSql('FROM CASE WHEN verdict_rule_version = 3 THEN verdict_f ELSE verdict_m END', 'FROM verdict_m')],
    ['--since does not bound it', inSql(/ WHERE created_at >= \$since/, '')],
    ['--since does not bound the captures', inSql(/decided_at >= \$since AND /, '')],
    ['the floor', (s) => s.replace('SERVED_FLOOR=30', 'SERVED_FLOOR=1')],
    ...['wrong_id', 'route_outside', 'route_missed', 'row_off_capture', 'capture_off_rule'].map((k) => [`${k} is not decided on`, (s: string) => s.replace(/^STRICT=\(.*\)$/m, (l) => l.replace(k, '').replace(/ +/g, ' '))] as const),
    ['an outcome column', inSql('SELECT s.*,', 'SELECT s.*, outcome_return_pct,')],
    ['a run says PASS whatever it read', (s) => s.replace('\n  decide "$parsed" "$routes"\n}', "\n  echo 'SWITCH_PROOF=PASS'\n}")],
  ];
  const RULE_MUTANTS: ReadonlyArray<readonly [string, (s: string) => string]> = [
    ['rows', inSql("'COUNT rows=' || (SELECT count(*) FROM s_all)", "'COUNT rows=' || (SELECT count(*) FROM j)")],
    ['keys', inSql("'COUNT keys=' || (SELECT count(*) FROM j)", "'COUNT keys=' || (SELECT count(*) FROM s_all)")],
    ['unjoined', inSql('WHERE ssi_id IS NULL', 'WHERE ssi_id IS NOT NULL')],
    ['wrong_config: NULL ids pass', inSql('rule_config_id IS DISTINCT FROM', 'rule_config_id <>')],
    ['wrong_config: a routed id is never its base', inSql(/CASE WHEN signal <> base_signal THEN left\(rule_config_id, 64\) ELSE rule_config_id END AS rule_config_id/, 'rule_config_id')],
    ['wrong_config: any suffix passes', inSql(/CASE WHEN signal <> base_signal THEN left\(rule_config_id, 64\) ELSE rule_config_id END/, 'left(rule_config_id, 64)')],
    ['v1: band rows are not counted', inSql(' + (SELECT count(*) FROM b WHERE verdict_rule_version = 1)', '')],
    ['v3_outside', inSql('WHERE v = 3 AND NOT (coalesce(f_decisive, false) AND served_f)', 'WHERE v = 3 AND NOT (coalesce(f_decisive, false))')],
    ['f_missed', inSql('WHERE f_decisive AND (v IS DISTINCT FROM 3 OR NOT served_f)', 'WHERE f_decisive AND v IS DISTINCT FROM 3')],
    ['band_rows', inSql("'COUNT band_rows=' || (SELECT count(*) FROM b)", "'COUNT band_rows=' || (SELECT count(*) FROM b WHERE verdict_rule_version = 3)")],
    ['band_v3_outside', inSql('WHERE verdict_rule_version = 3 AND NOT (', 'WHERE verdict_rule_version = 3 AND (')],
    ['f_served', inSql("'COUNT f_served=' || (SELECT count(*) FROM j WHERE f_decisive AND v = 3 AND served_f)", "'COUNT f_served=' || (SELECT count(*) FROM j WHERE v = 3 AND served_f)")],
    ['f_served_<tf>', inSql("WHERE f_decisive AND v = 3 AND served_f AND tf = '$tf'", "WHERE f_decisive AND served_f AND tf = '$tf'")],
    ['decisive is not required', inSql(' AND ssi.trend_decisive IS TRUE AS f_decisive', ' AS f_decisive')],
    ['the base side is not read: a routed F call is not a fade', inSql('CASE WHEN signal <> base_signal THEN base_signal ELSE signal END AS signal', 'signal')],
    ['the earliest row per hash', inSql('exchange, id\n)', 'exchange, id DESC\n)')],
    ['an outcome column', inSql('f.signal AS served,', 'f.signal AS served, f.outcome_return_pct,')],
    ['a run says PASS whatever it read', (s) => s.replace('\n  decide "$parsed" "$switched"\n}', "\n  echo 'SWITCH_PROOF=PASS'\n}")],
  ];

  it('both pass as shipped', { timeout: 60_000 }, async () => {
    for (const script of [ROUTE_PROOF, RULE_PROOF]) for (const whole of [same, pinOnly]) {
      expect(await selfTestOf(script, whole)).toEqual({ code: 0, last: 'SWITCH_PROOF_SELF_TEST=PASS' });
    }
  });

  for (const [script, mutants] of [[ROUTE_PROOF, ROUTE_MUTANTS], [RULE_PROOF, RULE_MUTANTS]] as const) {
    it(`${script.split('/').at(-1)}: ${mutants.length} broken rules, each red`, { timeout: 180_000 }, async () => {
      const got = await inFours(mutants, async ([label, m]) => [label, await selfTestOf(script, m)] as const);
      expect(got).toEqual(mutants.map(([label]) => [label, { code: 1, last: 'SWITCH_PROOF_SELF_TEST=FAIL' }]));
    });
  }
});
