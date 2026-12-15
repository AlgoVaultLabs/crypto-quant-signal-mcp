/**
 * aoe-router.test.ts — AOE-ROUTER-W1 AC1.2 and AC1.3 at the pure level: which routes may serve, what a live one changes,
 * the stamp and its one decoder, and what serves a cell now.
 *
 * The router keeps its own copy of three registry facts, because importing registry-spec.ts would load the research
 * modules into the server and close an import cycle: the condition id's hash, the routable timeframes and the fit
 * venue. Every route below takes its ids from registry-spec.ts itself, so a copy that drifts refuses them all here.
 *
 * Over real calls, with the response and the stored rows: tests/unit/aoe-router-golden.test.ts.
 *
 * SPAWN BUDGET: none required — nothing here spawns a process.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';
import { AOE_ROUTES, type AoeRoute } from '../../src/lib/aoe-route-assignment.js';
import {
  AOE_ROUTER_ENV, applyRoute, baseCallOf, routeRefusals, routeSuffixOf, routerStartupLine, servingIdOf, _setRouterOverrideForTest,
} from '../../src/lib/aoe-router.js';
import { KILL_SWITCH_ENV, fadeOf, resolveVerdictRule, ruleConfigId, type VerdictRuleResolution } from '../../src/lib/verdict-rule-registry.js';
import { EXCHANGES } from '../../src/lib/capabilities.js';
import type { SignalVerdict } from '../../src/types.js';
import { DECISION_GRID } from '../../src/scripts/expectancy/bench/bench-spec.js';
import { GATE_REGISTERED } from '../../src/scripts/expectancy/gate/gate-spec.js';
import { BASE_ASSIGNMENT } from '../fixtures/aoe-router/base-assignment.js';
import { EVERY_CELL, FLOOR, R2H, REFUSED, everyRoutable, routeOf } from '../fixtures/aoe-router/routes.js';

// A test here walks tens of thousands of calls: on a busy runner the default 5 s would time the machine, not the router.
vi.setConfig({ testTimeout: 60_000 });

const envOf = (o: Record<string, string> = {}): NodeJS.ProcessEnv => o as NodeJS.ProcessEnv;
const ON = envOf({ [AOE_ROUTER_ENV]: '1' });
const GRID_TFS = DECISION_GRID.map((g) => g.tf);

let errors: string[];
beforeEach(() => {
  errors = [];
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')); });
});
afterEach(() => { vi.restoreAllMocks(); _setRouterOverrideForTest(null); });

// ── the domain: every call the rule registry can resolve, at each confidence that matters ──────────
interface Call { venue: string; timeframe: string; label: string; rule: VerdictRuleResolution }
const SIGNALS: readonly SignalVerdict[] = ['BUY', 'SELL', 'HOLD'];
const CALLS: readonly Call[] = ['BINANCE', 'BYBIT', 'HL'].flatMap((venue) => [...GRID_TFS, '6h'].flatMap((timeframe) =>
  (['TRENDING_UP', 'TRENDING_DOWN', 'RANGING', 'VOLATILE', null, undefined] as const).flatMap((regime) => SIGNALS.flatMap((m) => SIGNALS.flatMap((v1) =>
    [0, 45, FLOOR - 1, FLOOR, FLOOR + 1, 100].map((confidence): Call => {
      const raw = m === 'BUY' ? 60 : m === 'SELL' ? -60 : 7;
      return {
        venue, timeframe, label: `${venue} ${timeframe} ${regime} m=${m} v1=${v1} ${confidence}`,
        rule: resolveVerdictRule({ timeframe, regime, m: { signal: m, rawScore: raw, confidence }, v1: { signal: v1, rawScore: 3 } }, { assignment: BASE_ASSIGNMENT, env: envOf() }),
      };
    }))))));
const disclosedOf = (r: VerdictRuleResolution): 'F' | 'H' | undefined => (r.variant === 'M' ? undefined : r.variant);
/** The call as the current rule serves it: the very same values, and the disclosure today's projection makes. */
function expectUnrouted(c: Call, got: ReturnType<typeof applyRoute>): void {
  expect(got.served, c.label).toBe(c.rule.served);
  expect(got.stamp, c.label).toBe(c.rule.stamp);
  expect(got.base, c.label).toBe(c.rule);
  expect(got, c.label).toEqual({ ...c.rule, base: c.rule, disclosed: disclosedOf(c.rule) });
}

describe('which routes may serve (Design 1)', () => {
  it('every committed route is routable — the CI gate on aoe-route-assignment.ts', () => {
    expect(routeRefusals(AOE_ROUTES).map((why, i) => (why === null ? null : `${JSON.stringify(AOE_ROUTES[i])}: ${why}`)).filter(Boolean)).toEqual([]);
  });

  it('the fade of every cell of the fit venue, at every bracket of the menu, under the ids registry-spec.ts gives them', () => {
    const all = everyRoutable(GRID_TFS);
    expect(all.length).toBe(GRID_TFS.length * 2 * new Set(all.map((r) => `${r.dials.shape}@${r.dials.holdH}`)).size);
    expect(all.filter((r) => routeRefusals([r])[0] !== null)).toEqual([]);
    expect(new Set(all.map((r) => r.conditionId)).size).toBe(all.length);
    expect(routeRefusals(EVERY_CELL)).toEqual(EVERY_CELL.map(() => null));
  });

  it('no other venue: the fit venue is the gate\'s', () => {
    expect(EXCHANGES.length).toBeGreaterThan(5);
    for (const { id } of EXCHANGES) {
      const why = routeRefusals([{ ...R2H, venue: id }])[0];
      if (id === GATE_REGISTERED.fitVenue) expect(why, id).toBeNull();
      else expect(why, id).toMatch(new RegExp(`venue ${id}`));
    }
  });

  for (const { label, routes, reason } of REFUSED) {
    it(`refused in CI and at runtime: ${label}`, () => {
      for (const why of routeRefusals(routes)) expect(why, label).toMatch(reason);
      // At runtime: one CRITICAL line per refused route, whatever the number of calls, and the current rule everywhere.
      for (const c of CALLS) expectUnrouted(c, applyRoute(c, c.rule, { routes, env: ON }));
      expect(errors).toHaveLength(routes.length);
      for (const [i, e] of errors.entries()) {
        expect(e).toMatch(/^\[aoe-router\] CRITICAL: /);
        expect(e).toMatch(/REFUSED/);
        expect(e).toMatch(reason);
        expect(e).toContain(routes[i].conditionId);
        expect(e).toContain('src/lib/aoe-route-assignment.ts');
      }
    });
  }

  it('an id that is not the one its cell and dials hash to', () => {
    for (const bad of [{ timeframe: '1h' }, { timeframe: '' }, { servedSide: 'long' }, { servedSide: 'BUY' }, { dials: { ...R2H.dials, shape: 'S3' } }, { dials: { ...R2H.dials, holdH: 8 } }]) {
      expect(routeRefusals([{ ...R2H, ...bad } as AoeRoute])[0], JSON.stringify(bad)).toMatch(/unknown condition id/);
    }
  });

  it('a malformed entry is refused by name, never thrown, and takes no other route down', () => {
    for (const bad of [null, undefined, 'x', {}, { ...R2H, dials: null }, { ...R2H, dials: undefined }]) {
      const routes = [bad as unknown as AoeRoute, routeOf('BINANCE', '4h', 'long')];
      const why = routeRefusals(routes);
      expect(why[0], JSON.stringify(bad)).toEqual(expect.any(String));
      expect(why[1], JSON.stringify(bad)).toBeNull();
      const c = CALLS.find((x) => x.venue === 'BINANCE' && x.timeframe === '4h' && x.rule.served.signal === 'BUY' && x.rule.served.confidence === 100)!;
      errors = [];
      expect(applyRoute(c, c.rule, { routes, env: ON }).served.signal).toBe('SELL');
      expect(errors).toHaveLength(1);
    }
  });

  it('a refused route takes its own cell down and no other; a refused twin takes both down', () => {
    const live = routeOf('BINANCE', '4h', 'long'), floor = routeOf('BINANCE', '2h', 'short', { sideRule: 'fade', floor: FLOOR + 5 });
    expect(routeRefusals([live, floor])).toEqual([null, expect.stringMatching(/floor/)]);
    expect(routeRefusals([R2H, live, floor])).toEqual([expect.stringMatching(/two routes/), null, expect.stringMatching(/floor/)]);
  });

  it('a refused route is silent while the switch is off: nothing it could serve', () => {
    for (const env of [envOf(), envOf({ [AOE_ROUTER_ENV]: '1', [KILL_SWITCH_ENV]: '1' })]) {
      for (const c of CALLS.slice(0, 500)) expectUnrouted(c, applyRoute(c, c.rule, { routes: REFUSED[0].routes, env }));
    }
    expect(errors).toEqual([]);
  });
});

describe('the kill switch (Design 3)', () => {
  it('its name is the one the switch and its rollback set on the host', () => {
    expect(AOE_ROUTER_ENV).toBe('AOE_ROUTER_SERVE');
  });

  it('only the exact string 1 serves, and VERDICT_RULE_FORCE_M=1 turns routes off too', () => {
    const c = CALLS.find((x) => x.venue === 'BINANCE' && x.timeframe === '2h' && x.rule.served.signal === 'SELL' && x.rule.served.confidence === FLOOR)!;
    const served = (env: NodeJS.ProcessEnv): string => applyRoute(c, c.rule, { routes: [R2H], env }).served.signal;
    expect(served(ON)).toBe('BUY');
    for (const v of ['', '0', 'true', 'TRUE', 'on', 'yes', ' 1', '1 ', '01', '1.0', '2']) expect(served(envOf({ [AOE_ROUTER_ENV]: v })), JSON.stringify(v)).toBe('SELL');
    expect(served(envOf())).toBe('SELL');
    expect(served(envOf({ [AOE_ROUTER_ENV]: '1', [KILL_SWITCH_ENV]: '1' }))).toBe('SELL');
    expect(served(envOf({ [AOE_ROUTER_ENV]: '1', [KILL_SWITCH_ENV]: '0' }))).toBe('BUY');
  });

  it('both are read from the process per call, never cached', () => {
    const c = CALLS.find((x) => x.venue === 'BINANCE' && x.timeframe === '2h' && x.rule.served.signal === 'SELL' && x.rule.served.confidence === FLOOR)!;
    const was = [process.env[AOE_ROUTER_ENV], process.env[KILL_SWITCH_ENV]] as const;
    _setRouterOverrideForTest({ routes: [R2H] });
    try {
      const seen: string[] = [];
      for (const [serve, force] of [['1', ''], ['0', ''], ['1', ''], ['1', '1'], ['1', '']]) {
        process.env[AOE_ROUTER_ENV] = serve; process.env[KILL_SWITCH_ENV] = force;
        seen.push(applyRoute(c, c.rule).served.signal);
      }
      expect(seen).toEqual(['BUY', 'SELL', 'BUY', 'SELL', 'BUY']);
    } finally {
      for (const [k, v] of [[AOE_ROUTER_ENV, was[0]], [KILL_SWITCH_ENV, was[1]]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });

  it('off: every call of the domain is the current rule\'s, every BINANCE cell routed', () => {
    for (const env of [envOf(), envOf({ [AOE_ROUTER_ENV]: '0' }), envOf({ [AOE_ROUTER_ENV]: 'true' }), envOf({ [AOE_ROUTER_ENV]: '1', [KILL_SWITCH_ENV]: '1' })]) {
      for (const c of CALLS) expectUnrouted(c, applyRoute(c, c.rule, { routes: EVERY_CELL, env }));
    }
  });
});

describe('serving (Design 2)', () => {
  it('one route: the admitted calls of its cell serve the registry\'s fade, and every other call is the current rule\'s', () => {
    for (const route of [R2H, routeOf('BINANCE', '1h', 'short'), routeOf('BINANCE', '3m', 'long')]) {
      const base = route.servedSide === 'long' ? 'BUY' : 'SELL';
      let routed = 0, decisiveF = 0;
      for (const c of CALLS) {
        const got = applyRoute(c, c.rule, { routes: [route], env: ON });
        if (!(c.venue === route.venue && c.timeframe === route.timeframe && c.rule.served.signal === base && c.rule.served.confidence >= FLOOR)) { expectUnrouted(c, got); continue; }
        routed++;
        if (c.rule.variant === 'F') decisiveF++;
        expect(got.base, `${c.label}: the rule's own call rides along, untouched`).toBe(c.rule);
        expect(got, c.label).toEqual({
          ...c.rule,
          base: c.rule,
          served: fadeOf(c.rule.served),
          stamp: { verdictRuleVersion: c.rule.stamp.verdictRuleVersion, ruleConfigId: c.rule.stamp.ruleConfigId + routeSuffixOf(route) },
          // Disclosed exactly when the served side is not the engine's reading: a faded F call is the reading again.
          disclosed: c.rule.variant === 'F' ? undefined : 'F',
        });
        expect([got.served.signal, got.served.rawScore, got.served.confidence], c.label).toEqual([base === 'BUY' ? 'SELL' : 'BUY', -c.rule.served.rawScore, c.rule.served.confidence]);
      }
      expect(routed).toBeGreaterThan(20);
      expect(decisiveF > 0).toBe(route.timeframe !== '2h');
    }
    expect(errors).toEqual([]);
  });

  it('the base side is the served side, not the engine\'s: an F cell\'s decisive BUY reading is a base short', () => {
    const c = CALLS.find((x) => x.venue === 'BINANCE' && x.timeframe === '1h' && x.rule.variant === 'F' && x.rule.capture.verdictM === 'BUY' && x.rule.served.confidence === 100)!;
    expect(c.rule.served.signal).toBe('SELL');
    expect(applyRoute(c, c.rule, { routes: [routeOf('BINANCE', '1h', 'short')], env: ON }).served.signal).toBe('BUY');
    expectUnrouted(c, applyRoute(c, c.rule, { routes: [routeOf('BINANCE', '1h', 'long')], env: ON }));
  });

  it('a call the rule holds (H) has no base side, so no route serves it, and it is disclosed as held', () => {
    const assignment = { ...BASE_ASSIGNMENT, '2h': { TRENDING_UP: 'H', TRENDING_DOWN: 'H' } } as typeof BASE_ASSIGNMENT;
    for (const m of ['BUY', 'SELL'] as const) {
      const rule = resolveVerdictRule(
        { timeframe: '2h', regime: 'TRENDING_UP', m: { signal: m, rawScore: m === 'BUY' ? 60 : -60, confidence: 70 }, v1: { signal: 'HOLD', rawScore: 3 } },
        { assignment, env: envOf(), hHoldStore: true },
      );
      expect([rule.variant, rule.served.signal]).toEqual(['H', 'HOLD']);
      expectUnrouted({ venue: 'BINANCE', timeframe: '2h', label: m, rule }, applyRoute({ venue: 'BINANCE', timeframe: '2h' }, rule, { routes: EVERY_CELL, env: ON }));
      expect(applyRoute({ venue: 'BINANCE', timeframe: '2h' }, rule, { routes: EVERY_CELL, env: ON }).disclosed).toBe('H');
    }
  });

  it('the one flip: the opposite side at the same size and confidence; HOLD has none', () => {
    expect(fadeOf({ signal: 'BUY', rawScore: 61, confidence: 70 })).toEqual({ signal: 'SELL', rawScore: -61, confidence: 70 });
    expect(fadeOf({ signal: 'SELL', rawScore: -61, confidence: 70 })).toEqual({ signal: 'BUY', rawScore: 61, confidence: 70 });
    expect(fadeOf({ signal: 'HOLD', rawScore: -8, confidence: 9 })).toEqual({ signal: 'HOLD', rawScore: 8, confidence: 9 });
  });
});

describe('the stamp and its one decoder (Designs 4 and 5)', () => {
  const flip = (a: typeof BASE_ASSIGNMENT, tf: '2h' | '5m'): typeof BASE_ASSIGNMENT => ({ ...a, [tf]: { TRENDING_UP: 'F', TRENDING_DOWN: 'M' } });
  const BASE_IDS = [
    ruleConfigId({ env: envOf() }), ruleConfigId({ env: envOf({ [KILL_SWITCH_ENV]: '1' }) }),
    ...[BASE_ASSIGNMENT, flip(BASE_ASSIGNMENT, '2h'), flip(BASE_ASSIGNMENT, '5m')].map((assignment) => ruleConfigId({ assignment, env: envOf() })),
    ruleConfigId({ assignment: BASE_ASSIGNMENT, env: envOf(), hHoldStore: true }),
  ];

  it('round-trips for every base id × route, is injective, and is never a bare id', () => {
    const routes = everyRoutable(GRID_TFS), seen = new Set<string>();
    const ids = [...new Set(BASE_IDS)];
    expect(ids.length).toBeGreaterThanOrEqual(5);
    for (const base of ids) {
      for (const r of routes) {
        const baseSignal = r.servedSide === 'long' ? 'BUY' : 'SELL', stored = r.servedSide === 'long' ? 'SELL' : 'BUY';
        const routed = base + routeSuffixOf(r);
        expect(routed).not.toMatch(/^[0-9a-f]{64}$/);
        expect(baseCallOf({ signal: stored, ruleConfigId: routed })).toEqual({ signal: baseSignal, ruleConfigId: base });
        seen.add(routed);
      }
    }
    expect(seen.size).toBe(ids.length * routes.length);
  });

  it('what applyRoute serves decodes back to the rule it was given', () => {
    let routed = 0;
    for (const c of CALLS) {
      const got = applyRoute(c, c.rule, { routes: EVERY_CELL, env: ON });
      const back = baseCallOf({ signal: got.served.signal, ruleConfigId: got.stamp.ruleConfigId });
      expect(back, c.label).toEqual({ signal: c.rule.served.signal, ruleConfigId: c.rule.stamp.ruleConfigId });
      if (got.served !== c.rule.served) routed++;
    }
    expect(routed).toBeGreaterThan(200);
  });

  it('a row without a suffix is returned as it is', () => {
    for (const row of [{ signal: 'BUY', ruleConfigId: null }, { signal: 'SELL', ruleConfigId: BASE_IDS[0] }, { signal: 'HOLD', ruleConfigId: '' }, { signal: 'BUY', ruleConfigId: 'verdict-rule-config/v1' }]) {
      expect(baseCallOf(row)).toBe(row);
    }
  });

  it('a suffix it cannot read, or a side the route never serves, throws: a reader never scores a guess', () => {
    const good = BASE_IDS[0] + routeSuffixOf(R2H);
    expect(baseCallOf({ signal: 'BUY', ruleConfigId: good })).toEqual({ signal: 'SELL', ruleConfigId: BASE_IDS[0] });
    for (const signal of ['SELL', 'HOLD', '', 'buy']) expect(() => baseCallOf({ signal, ruleConfigId: good }), signal).toThrow(/aoe-router/);
    for (const bad of [
      good.slice(0, -1), `${good}0`, `${good}${routeSuffixOf(R2H)}`, good.slice(1), good.replace('.short.', '.SHORT.'), good.replace('.short.', '.'),
      good.replace('.2h.', '.2H.'), good.replace('.2h.', '.2x.'), good.replace('.2h.', '.h.'), good.replace('.BINANCE.', '..'), good.replace('.BINANCE.', '.binance.'), BASE_IDS[0] + '.aoe.', '.aoe.', good.toUpperCase().replace('.AOE.', '.aoe.'), `${good}\n`,
    ]) expect(() => baseCallOf({ signal: 'BUY', ruleConfigId: bad }), JSON.stringify(bad)).toThrow(/aoe-router/);
  });
});

describe('the options', () => {
  const c = CALLS.find((x) => x.venue === 'BINANCE' && x.timeframe === '2h' && x.rule.served.signal === 'SELL' && x.rule.served.confidence === FLOOR)!;

  it('an explicit option wins over the test override, one by one', () => {
    _setRouterOverrideForTest({ routes: [R2H], env: ON });
    expect(applyRoute(c, c.rule).served.signal).toBe('BUY');
    expect(applyRoute(c, c.rule, { routes: [] }).served.signal).toBe('SELL');
    expect(applyRoute(c, c.rule, { env: envOf() }).served.signal).toBe('SELL');
  });

  it('with none, the server serves the committed list: a committed route is what a switch is', async () => {
    const was = process.env[AOE_ROUTER_ENV];
    vi.resetModules();
    vi.doMock('../../src/lib/aoe-route-assignment.js', () => ({ AOE_ROUTES: [R2H] }));
    try {
      const prod = await import('../../src/lib/aoe-router.js');
      process.env[AOE_ROUTER_ENV] = '1';
      expect(prod.applyRoute(c, c.rule).served.signal).toBe('BUY');
      expect(prod.servingIdOf({ ...R2H })).toBe(R2H.conditionId);
      expect(prod.routerStartupLine()).toBe('[aoe-router] startup: on, serves 1 live route');
      delete process.env[AOE_ROUTER_ENV];
      expect(prod.applyRoute(c, c.rule).served.signal).toBe('SELL');
    } finally {
      vi.doUnmock('../../src/lib/aoe-route-assignment.js');
      vi.resetModules();
      if (was === undefined) delete process.env[AOE_ROUTER_ENV]; else process.env[AOE_ROUTER_ENV] = was;
    }
  });
});

describe('what serves a cell now (Design 6)', () => {
  const cell = { venue: 'BINANCE', timeframe: '2h', servedSide: 'short', incumbentId: R2H.incumbentId } as const;
  it('a live route\'s condition, else the incumbent', () => {
    expect(servingIdOf(cell, { routes: [R2H], env: ON })).toBe(R2H.conditionId);
    for (const o of [
      { routes: [R2H], env: envOf() }, { routes: [R2H], env: envOf({ [AOE_ROUTER_ENV]: 'true' }) }, { routes: [R2H], env: envOf({ [AOE_ROUTER_ENV]: '1', [KILL_SWITCH_ENV]: '1' }) },
      { routes: [], env: ON }, { routes: [R2H, R2H], env: ON }, { routes: [routeOf('BINANCE', '2h', 'long')], env: ON },
    ]) expect(servingIdOf(cell, o)).toBe(cell.incumbentId);
    for (const other of [{ venue: 'BYBIT' }, { timeframe: '1h' }, { servedSide: 'long' as const }]) {
      expect(servingIdOf({ ...cell, ...other }, { routes: [R2H], env: ON }), JSON.stringify(other)).toBe(cell.incumbentId);
    }
  });

  it('with no options: the committed list under this process\'s switch', () => {
    const was = process.env[AOE_ROUTER_ENV];
    delete process.env[AOE_ROUTER_ENV];
    try { expect(servingIdOf(cell)).toBe(cell.incumbentId); } finally { if (was !== undefined) process.env[AOE_ROUTER_ENV] = was; }
  });
});

describe('the startup line (Design 3)', () => {
  it('says whether the router serves and how many routes are live, never an env value', () => {
    expect(routerStartupLine({ routes: [], env: envOf() })).toBe('[aoe-router] startup: off, serves no route (0 live)');
    expect(routerStartupLine({ routes: [R2H], env: envOf({ [AOE_ROUTER_ENV]: 's3cret' }) })).toBe('[aoe-router] startup: off, serves no route (0 live)');
    expect(routerStartupLine({ routes: [R2H], env: envOf({ [AOE_ROUTER_ENV]: '1', [KILL_SWITCH_ENV]: '1' }) })).toBe('[aoe-router] startup: off, serves no route (0 live)');
    expect(routerStartupLine({ routes: [], env: ON })).toBe('[aoe-router] startup: on, serves no route (0 live)');
    expect(routerStartupLine({ routes: [R2H, ...REFUSED[0].routes], env: ON })).toBe('[aoe-router] startup: on, serves 1 live route');
    expect(routerStartupLine({ routes: EVERY_CELL, env: ON })).toBe(`[aoe-router] startup: on, serves ${EVERY_CELL.length} live routes`);
    expect(errors).toHaveLength(1); // the refused route's own CRITICAL line, and nothing else
  });

  it('is logged once when the server loads the module, and by no other process', async () => {
    const main = Object.getOwnPropertyDescriptor(process, 'mainModule');
    const load = async (filename: string | undefined): Promise<string[]> => {
      errors = [];
      Object.defineProperty(process, 'mainModule', { value: filename === undefined ? undefined : { filename }, configurable: true, writable: true });
      vi.resetModules();
      await import('../../src/lib/aoe-router.js');
      return errors;
    };
    const src = join(__dirname, '..', '..', 'src');
    try {
      expect(await load(join(src, 'index.ts'))).toEqual([expect.stringMatching(/^\[aoe-router\] startup: /)]);
      expect(await load(join(src, 'scripts', 'seed-signals.ts'))).toEqual([]);
      expect(await load(join(src, 'lib', 'index.ts'))).toEqual([]);
      expect(await load(undefined)).toEqual([]);
    } finally {
      if (main) Object.defineProperty(process, 'mainModule', main); else delete (process as { mainModule?: unknown }).mainModule;
      vi.resetModules();
    }
  });
});
