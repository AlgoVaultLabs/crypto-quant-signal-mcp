/**
 * aoe-router-golden.test.ts — AOE-ROUTER-W1 AC1.1 and AC1.2 over real `getTradeSignal` runs.
 *
 * THE PROOF THAT THE ROUTER CHANGES NOTHING UNTIL IT IS SWITCHED ON. `tests/fixtures/aoe-router/golden.json` was
 * RECORDED FROM THE PRE-ROUTER CODE (e530084d), before any src edit: one digest per fixture call over the response,
 * the stamp, the capture and the rows of the three persist arms, under the committed assignment of that day and under
 * `VERDICT_RULE_FORCE_M=1`. Every fixture call must still produce it:
 *   - with `AOE_ROUTER_SERVE` unset, '0' or 'true', while a test assignment routes EVERY BINANCE cell;
 *   - with '1' under `VERDICT_RULE_FORCE_M=1`, the same routes in place;
 *   - with '1' and the committed list, on every call outside a committed route's cell (an empty list: every call).
 * Each state is also compared with the first one whole (`_algovault` and full precision included), in one process on a
 * frozen clock, so nothing hides behind the digest's rounding.
 *
 * Then the other way round, so the proof is not vacuous: with '1' and one route, exactly that cell's admitted calls
 * change, and the test says what each of them becomes. The `signals` row follows the route; its scorer capture keeps the
 * rule's own call (ruling Q1), judged here by the verdict-rule gate's own predicate.
 *
 * The fixtures resolve against BASE's assignment, written out in base-assignment.ts, so a later verdict-rule switch moves nothing
 * here. Re-recording (`AOE_ROUTER_GOLDEN_RECORD=1`, the router off) is for a deliberate change of the engine or its
 * copy, never to follow a route or a switch.
 *
 * SPAWN BUDGET: one block starts python3, once, and declares its own timeout.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('../../src/lib/exchange-adapter.js', () => ({ getAdapter: vi.fn() }));
vi.mock('../../src/lib/performance-db.js', () => ({
  recordSignal: vi.fn(),
  recordFunding: vi.fn(),
  recordHoldCount: vi.fn(),
  getFundingZScore: vi.fn().mockResolvedValue(null),
  getDb: vi.fn(),
  isShortLivedScript: () => false,
  dbExec: vi.fn(),
  dbRun: vi.fn(),
  dbQuery: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../src/lib/scorer-input-capture.js', () => ({ recordScorerInputCapture: vi.fn() }));
vi.mock('../../src/lib/band-signal-capture.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/band-signal-capture.js')>()),
  recordBandSignalCapture: vi.fn(),
}));
vi.mock('../../src/lib/hold-decision-capture.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/hold-decision-capture.js')>()),
  recordHoldDecision: vi.fn(),
}));

import { AOE_ROUTES, type AoeRoute } from '../../src/lib/aoe-route-assignment.js';
import { AOE_ROUTER_ENV, _setRouterOverrideForTest, routeSuffixOf } from '../../src/lib/aoe-router.js';
import { KILL_SWITCH_ENV, _setRegistryOverrideForTest, ruleConfigId } from '../../src/lib/verdict-rule-registry.js';
import { RULE_VARIANT_SENTENCE } from '../../src/lib/verdict-factors.js';
import { servedTimeframes } from '../../src/lib/tf-support.js';
import { BASE_ASSIGNMENT } from '../fixtures/aoe-router/base-assignment.js';
import type { LicenseTier } from '../../src/types.js';
import { CALLS, SHAPES, digestOf, freezeClock, runCall, type CallOutput, type Caller, type FixtureCall } from '../fixtures/aoe-router/calls.js';
import { EVERY_CELL, FLOOR, R2H, routeOf } from '../fixtures/aoe-router/routes.js';

const GOLDEN = join(__dirname, '..', 'fixtures', 'aoe-router', 'golden.json');
const RULE_GATE = join(__dirname, '..', '..', 'ops', 'monitoring', 'verdict-rule-gate.py');
const RECORD = process.env.AOE_ROUTER_GOLDEN_RECORD === '1';
interface Golden { recorded_from: string; config_ids: { base: string; base_forced: string }; calls: Record<string, string> }

const ENVS = [AOE_ROUTER_ENV, KILL_SWITCH_ENV, 'CANDLE_BASIS', 'CQS_API_KEY'] as const;
const before = Object.fromEntries(ENVS.map((k) => [k, process.env[k]]));
const set = (k: string, v: string | undefined): void => { if (v === undefined) delete process.env[k]; else process.env[k] = v; };

interface State { serve: string | undefined; force?: boolean; routes?: readonly AoeRoute[] }
/** Every fixture call under one state of the two switches and the route list (absent: the committed list). */
async function runAll(s: State, calls: readonly FixtureCall[] = CALLS, who?: Caller): Promise<Map<string, CallOutput>> {
  set(AOE_ROUTER_ENV, s.serve);
  set(KILL_SWITCH_ENV, s.force ? '1' : undefined);
  _setRouterOverrideForTest(s.routes ? { routes: s.routes } : null);
  const out = new Map<string, CallOutput>();
  for (const c of calls) out.set(c.id, await runCall(c, who));
  return out;
}
const sideOf = (o: CallOutput): 'long' | 'short' | null => (o.response.call === 'BUY' ? 'long' : o.response.call === 'SELL' ? 'short' : null);
const keysChanged = (a: Map<string, CallOutput>, b: Map<string, CallOutput>): string[] =>
  [...a.keys()].filter((k) => JSON.stringify(a.get(k)) !== JSON.stringify(b.get(k)));
const only = <T,>(xs: T[]): T => { expect(xs).toHaveLength(1); return xs[0]; };

let golden: Golden;
/** The two reference runs: the switch unset and no route anywhere. */
let free: Map<string, CallOutput>, forced: Map<string, CallOutput>;

beforeAll(async () => {
  freezeClock();
  process.env.CQS_API_KEY = 'test-key';
  process.env.CANDLE_BASIS = 'closed'; // production's basis
  _setRegistryOverrideForTest({ assignment: BASE_ASSIGNMENT });
  free = await runAll({ serve: undefined, routes: [] });
  forced = await runAll({ serve: undefined, force: true, routes: [] });
  const ids = { base: ruleConfigId({ assignment: BASE_ASSIGNMENT, env: {} as NodeJS.ProcessEnv }), base_forced: ruleConfigId({ assignment: BASE_ASSIGNMENT, env: { [KILL_SWITCH_ENV]: '1' } as NodeJS.ProcessEnv }) };
  if (RECORD) {
    writeFileSync(GOLDEN, JSON.stringify({
      recorded_from: 'the code of this checkout, the router off', config_ids: ids,
      calls: Object.fromEntries(CALLS.map((c) => [c.id, `${digestOf(free.get(c.id)!)} ${digestOf(forced.get(c.id)!)}`])),
    }, null, 1) + '\n');
  }
  golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as Golden;
}, 120_000);
afterAll(() => {
  vi.useRealTimers();
  _setRegistryOverrideForTest(null);
  _setRouterOverrideForTest(null);
  for (const k of ENVS) set(k, before[k]);
});

const againstGolden = (run: Map<string, CallOutput>, column: 0 | 1): string[] =>
  [...run].filter(([id, o]) => golden.calls[id]?.split(' ')[column] !== digestOf(o)).map(([id]) => id);

describe('the fixture calls reach what AC1.1 names', () => {
  it('every venue on every timeframe it serves, every regime the scorer labels, both sides, HOLD, decisive or not, below and above the recorded population', () => {
    const pairs = new Set(CALLS.map((c) => `${c.venue}|${c.timeframe}`));
    const venues = [...new Set(CALLS.map((c) => c.venue))];
    expect(venues).toHaveLength(17);
    expect([...pairs].sort()).toEqual(venues.flatMap((v) => servedTimeframes(v).map((t) => `${v}|${t}`)).sort());
    expect(Object.keys(golden.calls)).toEqual(CALLS.map((c) => c.id));
    // Each shape's class, read off the run under the kill switch: rule M, the engine's own reading.
    for (const c of CALLS) {
      const r = forced.get(c.id)!, conf = Number(r.response.confidence), call = r.response.call;
      expect([r.response.regime, call, call === 'HOLD' ? 'none' : conf >= FLOOR ? 'recorded' : 'band'], c.id).toEqual([c.shape.regime, c.shape.m, c.shape.band]);
      if (r.scorerInputs.length > 0) expect((only(r.scorerInputs).capture as { trendDecisive: boolean }).trendDecisive, c.id).toBe(c.shape.decisive);
    }
    for (const venue of venues) expect(new Set(CALLS.filter((c) => c.venue === venue).map((c) => c.shape.id)).size, `${venue}: shapes`).toBe(SHAPES.length);
    // The committed F cells served the opposite side somewhere, in the recorded population and in the band.
    const moved = keysChanged(free, forced).map((k) => free.get(k)!).filter((o) => (o.response._receipts as { rule_variant?: string }).rule_variant === 'fade');
    expect(moved.some((o) => o.recordSignal.length === 1)).toBe(true);
    expect(moved.some((o) => o.band.length === 1)).toBe(true);
  });

  it('the base config ids are the ones recorded before the router existed', () => {
    expect(ruleConfigId({ assignment: BASE_ASSIGNMENT, env: {} as NodeJS.ProcessEnv })).toBe(golden.config_ids.base);
    expect(ruleConfigId({ assignment: BASE_ASSIGNMENT, env: { [KILL_SWITCH_ENV]: '1' } as NodeJS.ProcessEnv })).toBe(golden.config_ids.base_forced);
    expect((only(free.get('BINANCE|2h|down-sell')!.recordSignal)[8] as { ruleConfigId: string }).ruleConfigId).toBe(golden.config_ids.base);
  });
});

describe('AC1.1 — the kill switch: BASE, byte for byte', () => {
  it('no route anywhere, the switch unset', () => {
    expect(againstGolden(free, 0)).toEqual([]);
    expect(againstGolden(forced, 1)).toEqual([]);
  });

  for (const serve of [undefined, '0', 'true', '', ' 1', '01'] as const) {
    it(`AOE_ROUTER_SERVE ${serve === undefined ? 'unset' : JSON.stringify(serve)}, every BINANCE cell routed`, async () => {
      const run = await runAll({ serve, routes: EVERY_CELL });
      expect(againstGolden(run, 0)).toEqual([]);
      expect(keysChanged(free, run)).toEqual([]);
    }, 60_000);
  }

  it('AOE_ROUTER_SERVE=1 under VERDICT_RULE_FORCE_M=1, every BINANCE cell routed', async () => {
    const run = await runAll({ serve: '1', force: true, routes: EVERY_CELL });
    expect(againstGolden(run, 1)).toEqual([]);
    expect(keysChanged(forced, run)).toEqual([]);
  }, 60_000);

  it("AOE_ROUTER_SERVE=1 and the committed list: every call outside a committed route's cell", async () => {
    const run = await runAll({ serve: '1' });
    const routed = (c: FixtureCall): boolean => AOE_ROUTES.some((r) => r.venue === c.venue && r.timeframe === c.timeframe && r.servedSide === sideOf(free.get(c.id)!));
    const outside = new Map(CALLS.filter((c) => !routed(c)).map((c) => [c.id, run.get(c.id)!]));
    expect(outside.size).toBeGreaterThanOrEqual(CALLS.length - SHAPES.length * AOE_ROUTES.length);
    expect(againstGolden(outside, 0)).toEqual([]);
    expect([...outside.keys()].filter((k) => JSON.stringify(outside.get(k)) !== JSON.stringify(free.get(k)))).toEqual([]);
  }, 60_000);
});

// ── AC1.2 ───────────────────────────────────────────────────────────────────────────────────────

/** A routed call's whole output, written from the unrouted one: what changes, and nothing else. */
function expectFaded(base: CallOutput, got: CallOutput, route: AoeRoute, label: string): void {
  const was = String(base.response.call), now = was === 'BUY' ? 'SELL' : 'BUY';
  const row = only(base.recordSignal), stamp = row[8] as { verdictRuleVersion: number; ruleConfigId: string };
  const routedId = `${stamp.ruleConfigId}.aoe.${route.venue}.${route.timeframe}.${route.servedSide}.${route.conditionId}`;
  const sibling = only(base.scorerInputs);
  // The stored row: the other side, its own hash, the routed id; confidence, price, regime and rule version as they were.
  const gotRow = only(got.recordSignal);
  expect(gotRow[1], label).toBe(now);
  expect(gotRow[5], `${label}: the hash is the served call's own`).not.toBe(row[5]);
  expect(gotRow[8], label).toEqual({ verdictRuleVersion: stamp.verdictRuleVersion, ruleConfigId: routedId });
  expect(gotRow.filter((_, i) => ![1, 5, 8].includes(i)), label).toEqual(row.filter((_, i) => ![1, 5, 8].includes(i)));
  // Its scorer capture: the rule's own call, as the unrouted run stored it, under the signals row's hash.
  expect(only(got.scorerInputs), label).toEqual({ ...sibling, signalHash: gotRow[5] });
  expect([got.band, got.holdDecision, got.holdCount], label).toEqual([[], [], []]);
  // The response: the other side; its shape, confidence, price and regime as they were; never the config id.
  const b = base.response, g = got.response;
  expect(g.call, label).toBe(now);
  expect(Object.keys(g).filter((k) => JSON.stringify(g[k]) !== JSON.stringify(b[k])).sort(), label).toEqual(['_receipts', 'call', 'reasoning']);
  expect(Object.keys(g).sort(), label).toEqual(Object.keys(b).sort());
  expect(got.envelope, label).toEqual(base.envelope);
  expect(JSON.stringify(g) + JSON.stringify(got.envelope), `${label}: no config id in a response`).not.toContain(stamp.ruleConfigId);
  // Disclosed exactly when the served side is not the engine's reading, in the approved words.
  const reading = (sibling.capture as { verdictM: string }).verdictM;
  const variant = (g._receipts as { rule_variant?: string }).rule_variant;
  if (now === reading) {
    expect(variant, label).toBeUndefined();
    expect(String(g.reasoning), label).not.toContain(RULE_VARIANT_SENTENCE.F);
  } else {
    expect(variant, label).toBe('fade');
    expect(String(g.reasoning).startsWith(RULE_VARIANT_SENTENCE.F), `${label}: ${String(g.reasoning)}`).toBe(true);
    expect(String(g.reasoning).length).toBeLessThanOrEqual(280);
  }
}

describe('AC1.2 — one route: exactly its cell\'s admitted calls fade', () => {
  for (const [label, route] of [
    ['an M cell (BINANCE 2h short)', R2H],
    ['an F cell (BINANCE 1h short), whose base side is already a fade on a decisive call', routeOf('BINANCE', '1h', 'short')],
    ['the long side (BINANCE 15m long)', routeOf('BINANCE', '15m', 'long')],
    ['a timeframe the rule registry has no cell for (BINANCE 1m short)', routeOf('BINANCE', '1m', 'short')],
  ] as const) {
    it(label, async () => {
      const run = await runAll({ serve: '1', routes: [route] });
      const want = CALLS.filter((c) => c.venue === route.venue && c.timeframe === route.timeframe
        && sideOf(free.get(c.id)!) === route.servedSide && Number(free.get(c.id)!.response.confidence) >= FLOOR).map((c) => c.id);
      expect(want.length).toBeGreaterThanOrEqual(3);
      expect(keysChanged(free, run).sort()).toEqual([...want].sort());
      for (const id of want) expectFaded(free.get(id)!, run.get(id)!, route, id);
      // The near misses were there to be caught: the cell's other side, a call below the floor, the other venues.
      const cell = CALLS.filter((c) => c.venue === route.venue && c.timeframe === route.timeframe);
      expect(cell.some((c) => sideOf(free.get(c.id)!) !== route.servedSide && sideOf(free.get(c.id)!) !== null)).toBe(true);
      expect(CALLS.some((c) => c.venue !== route.venue && c.timeframe === route.timeframe && sideOf(free.get(c.id)!) === route.servedSide)).toBe(true);
    }, 60_000);
  }

  it('an F cell: the decisive call the rule had faded is served as the engine read it, undisclosed, its version still 3', async () => {
    const route = routeOf('BINANCE', '1h', 'short');
    const run = await runAll({ serve: '1', routes: [route] }, CALLS.filter((c) => c.id === 'BINANCE|1h|up-buy-decisive'));
    const base = free.get('BINANCE|1h|up-buy-decisive')!, got = run.get('BINANCE|1h|up-buy-decisive')!, engine = forced.get('BINANCE|1h|up-buy-decisive')!;
    expect([base.response.call, got.response.call]).toEqual(['SELL', 'BUY']);
    expect(got.response.reasoning).toBe(engine.response.reasoning);
    expect(got.response._receipts).toEqual(engine.response._receipts);
    expect((only(got.recordSignal)[8] as { verdictRuleVersion: number }).verdictRuleVersion).toBe(3);
  });

  it('every BINANCE cell routed: every recorded BINANCE call fades once, and no other call moves', async () => {
    const run = await runAll({ serve: '1', routes: EVERY_CELL });
    const want = CALLS.filter((c) => c.venue === 'BINANCE' && sideOf(free.get(c.id)!) !== null && Number(free.get(c.id)!.response.confidence) >= FLOOR);
    expect(want.length).toBeGreaterThanOrEqual(11 * 8);
    expect(keysChanged(free, run).sort()).toEqual(want.map((c) => c.id).sort());
    for (const c of want) expectFaded(free.get(c.id)!, run.get(c.id)!, EVERY_CELL.find((r) => r.timeframe === c.timeframe && r.servedSide === sideOf(free.get(c.id)!))!, c.id);
  }, 60_000);
});

describe('AC1.2 — a route does not ask who is calling', () => {
  const CELL = CALLS.filter((c) => c.venue === 'BINANCE' && c.timeframe === '2h');

  it('an internal call, as every scan cell and grid cell is: the same calls fade, to the side the recorded call is served', async () => {
    const plain = await runAll({ serve: '1', routes: [] }, CELL, { internal: true });
    const routed = await runAll({ serve: '1', routes: [R2H] }, CELL, { internal: true });
    const recorded = await runAll({ serve: '1', routes: [R2H] }, CELL);
    const want = CELL.filter((c) => sideOf(free.get(c.id)!) === 'short' && Number(free.get(c.id)!.response.confidence) >= FLOOR).map((c) => c.id);
    expect(want.length).toBeGreaterThanOrEqual(3);
    expect(keysChanged(plain, routed)).toEqual(want);
    for (const { id } of CELL) {
      const got = routed.get(id)!;
      expect([got.response.call, got.response.confidence], id).toEqual([recorded.get(id)!.response.call, recorded.get(id)!.response.confidence]);
      expect(plain.get(id)!.response.call, id).toBe(free.get(id)!.response.call);
      expect([got.recordSignal, got.scorerInputs, got.band, got.holdDecision, got.holdCount], `${id}: an internal call stores nothing`).toEqual([[], [], [], [], []]);
    }
    expect(want.map((id) => [plain.get(id)!.response.call, routed.get(id)!.response.call])).toEqual(want.map(() => ['SELL', 'BUY']));
  });

  it('every licence tier', async () => {
    const tiers = Object.keys({ free: 0, starter: 0, pro: 0, enterprise: 0, x402: 0, internal: 0 } satisfies Record<LicenseTier, 0>) as LicenseTier[];
    const one = CELL.filter((c) => c.id === 'BINANCE|2h|down-sell');
    for (const tier of tiers) {
      const who: Caller = { license: { tier, key: null } };
      const was = only([...(await runAll({ serve: '1', routes: [] }, one, who)).values()]), got = only([...(await runAll({ serve: '1', routes: [R2H] }, one, who)).values()]);
      expectFaded(was, got, R2H, tier);
    }
  });
});

// ── ruling Q1: the capture row keeps the rule's own call ────────────────────────────────────────────

/** `served_rule(served, verdict_m, verdict_f)` of the verdict-rule gate itself, over rows of those three columns. */
function servedRule(rows: ReadonlyArray<readonly string[]>): string[] {
  const r = spawnSync('python3', ['-B', '-c', [
    'import importlib.util, json, sys',
    's = importlib.util.spec_from_file_location("gate", sys.argv[1]); gate = importlib.util.module_from_spec(s); s.loader.exec_module(gate)',
    'print(json.dumps([gate.served_rule(*r) for r in json.load(sys.stdin)]))',
  ].join('\n'), RULE_GATE], { input: JSON.stringify(rows), encoding: 'utf8', timeout: 30_000 });
  if (r.status !== 0) throw new Error(`python3: exit ${r.status}: ${r.stderr}`);
  return JSON.parse(r.stdout) as string[];
}

describe('ruling Q1 — in a live route\'s cell the capture row keeps the rule\'s own call', () => {
  it('M and F cells, both sides, decisive or not: the rule\'s side and bare id, beside a signals row with the fade and the routed id', { timeout: 60_000 }, async () => {
    const calls = CALLS.filter((c) => c.venue === 'BINANCE' && c.shape.band === 'recorded');
    const run = await runAll({ serve: '1', routes: EVERY_CELL }, calls);
    const rows = calls.map((c) => {
      const o = run.get(c.id)!, row = only(o.recordSignal), stored = row[8] as { verdictRuleVersion: number; ruleConfigId: string };
      const cap = only(o.scorerInputs) as { signal: string; signalHash: string; stamp: unknown; raw: { ruleConfigId: string }; capture: { trendDecisive: boolean; verdictM: string; verdictF: string } };
      const { verdictM, verdictF, trendDecisive } = cap.capture, side = stored.verdictRuleVersion === 3 ? verdictF : verdictM;
      const route = EVERY_CELL.find((r) => r.timeframe === c.timeframe && r.servedSide === (side === 'BUY' ? 'long' : 'short'))!;
      // The capture: the side the rule chose, its bare id.
      expect([cap.signal, cap.stamp, cap.raw.ruleConfigId], c.id).toEqual([side, { verdictRuleVersion: stored.verdictRuleVersion, ruleConfigId: golden.config_ids.base }, golden.config_ids.base]);
      // The signals row of the same hash: the fade, the routed id.
      expect([row[1], row[5], stored.ruleConfigId], c.id).toEqual([side === 'BUY' ? 'SELL' : 'BUY', cap.signalHash, golden.config_ids.base + routeSuffixOf(route)]);
      const cell = (BASE_ASSIGNMENT as Record<string, Record<string, string>>)[c.timeframe]?.[c.shape.regime] ?? 'M';
      return { cell, side, decisive: trendDecisive, captured: [cap.signal, verdictM, verdictF], served: [String(row[1]), verdictM, verdictF] };
    });
    expect([...new Set(rows.map((r) => `${r.cell} ${r.decisive ? 'decisive' : 'plain'} ${r.side}`))].sort())
      .toEqual(['F', 'M'].flatMap((v) => ['decisive', 'plain'].flatMap((d) => ['BUY', 'SELL'].map((s) => `${v} ${d} ${s}`))));
    // The gate reads a cell's rule off its decisive rows. From the capture it names the rule; from the side served it
    // would name the other one, in every routed cell.
    const decisive = rows.filter((r) => r.decisive);
    expect(servedRule(decisive.map((r) => r.captured))).toEqual(decisive.map((r) => r.cell));
    expect(servedRule(decisive.map((r) => r.served))).toEqual(decisive.map((r) => (r.cell === 'F' ? 'M' : 'F')));
  });
});
