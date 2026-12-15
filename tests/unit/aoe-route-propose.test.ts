/**
 * aoe-route-propose.test.ts — AOE-ROUTER-W1 AC1.4: from the gate's CELL records to the proposed routes.
 *
 * The rounds are T7's own fixtures (gate-self-test.ts, tests/fixtures/condition-gate), run through the real `gateRound`
 * and read back from JSON, as `gate-run --out` writes them. Records the fixtures cannot reach (a demotion, a later quiet
 * round) are CELL records in the gate's shape, under the fixture gate's stamp.
 *
 * SPAWN BUDGET: every block that starts a process declares its own timeout.
 */
import { describe, it, expect, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AoeRoute } from '../../src/lib/aoe-route-assignment.js';
import { routeRefusals } from '../../src/lib/aoe-router.js';
import { gateRound, type CellRecord } from '../../src/scripts/expectancy/gate/gate-round.js';
import { FX_DEPS, FX_G, FX_INC, challengerOf, fixtureRound } from '../../src/scripts/expectancy/gate/gate-self-test.js';
import { GATE_REGISTERED, gateShaOf } from '../../src/scripts/expectancy/gate/gate-spec.js';
import { TOKEN, proposeRoutes, proposeRun, routeSelfTest } from '../../src/scripts/expectancy/route/route-propose.js';
import { richRound } from '../fixtures/condition-gate/fixtures.js';
import { FLOOR, R2H, routeOf } from '../fixtures/aoe-router/routes.js';

const ROOT = join(__dirname, '..', '..');
const CLI = join(ROOT, 'src', 'scripts', 'expectancy', 'route', 'route-propose.ts');
interface Out { decisions: unknown[]; ledger: unknown[] }
/** A round's output as `gate-run --out` writes it and route-propose reads it: through JSON. */
const outOf = (input: Parameters<typeof gateRound>[0]): Out => {
  const r = gateRound(input, FX_DEPS);
  expect(r.verdict, r.reason).toBe('DECIDED');
  return JSON.parse(JSON.stringify({ decisions: r.decisions, ledger: r.ledger })) as Out;
};
const FADE = challengerOf(FX_INC, { sideRule: 'fade' });
const fadeRound = outOf(fixtureRound({ challenger: FADE }));
const floorRound = outOf(fixtureRound());
const T1 = fixtureRound().timeMs;
/** The route the fade round must propose: the fixture cell (BINANCE 1h long, S2@4h), promoted by round 1. */
const FX_ROUTE: AoeRoute = { ...routeOf('BINANCE', '1h', 'long'), promotedBy: { round: 1, timeMs: T1 } };

/** One CELL record in the gate's shape, under the fixture gate's stamp. */
const cellRec = (o: Partial<CellRecord> & { serving?: string }): CellRecord => {
  const { serving, ...rest } = o;
  const after = { origin: serving === undefined || serving === FX_INC.id ? 'incumbent' : 'challenger', conditionId: serving ?? FX_INC.id } as CellRecord['servingAfter'];
  return {
    gate: gateShaOf(FX_G), round: 2, timeMs: T1 + 7 * 86_400_000, kind: 'CELL', cell: 'BINANCE|1h|long', incumbentId: FX_INC.id,
    servingBefore: after, servingAfter: after, promoted: null, demoted: null, outcome: 'NO_CHALLENGER', counts: {} as CellRecord['counts'], why: '', ...rest,
  };
};
const ledgerOf = (...records: unknown[]): Out => ({ decisions: [], ledger: records });

describe('AC1.4 — the gate\'s records → the proposed routes', () => {
  it('a promoted fade is proposed, with its dials, its incumbent and the round that promoted it', () => {
    expect(FX_ROUTE).toMatchObject({ conditionId: FADE.id, incumbentId: FX_INC.id });
    const p = proposeRoutes(fadeRound, [], FX_G);
    expect(p).toEqual({ routes: [FX_ROUTE], changes: [{ cell: 'BINANCE|1h|long', from: FX_INC.id, to: FADE.id }], refused: [] });
    expect(routeRefusals(p.routes)).toEqual([null]);
  });

  it('a floor winner is refused, with its reason, and its cell gets no route', () => {
    const floor = challengerOf(FX_INC, { floor: FLOOR + 5 });
    const p = proposeRoutes(floorRound, [], FX_G);
    expect(p).toEqual({ routes: [], changes: [], refused: [{ cell: 'BINANCE|1h|long', conditionId: floor.id, reason: expect.stringMatching(/floor/) }] });
  });

  it('T7\'s rich round: three cells, the one winner a floor dial; the incumbent cell and the check venue ask for nothing', () => {
    const p = proposeRoutes(outOf(richRound()), [], FX_G);
    expect([p.routes, p.changes]).toEqual([[], []]);
    expect(p.refused.map((r) => [r.cell, r.conditionId])).toEqual([['BINANCE|1h|long', challengerOf(FX_INC, { floor: FLOOR + 5 }).id]]);
  });

  it('every dial a route may not carry is refused in the router\'s own words', () => {
    for (const [dials, reason] of [
      [{ floor: FLOOR + 10 }, /floor/], [{ sideRule: 'fade', floor: FLOOR + 5 }, /floor/], [{ sideRule: 'fade', regime: 'RANGING' }, /regime/],
      [{ regime: 'RANGING' }, /regime/], [{ holdH: 8 }, /follow/], [{ sideRule: 'fade', holdH: 8 }, /shape or hold/], [{ sideRule: 'fade', shape: 'S3' }, /shape or hold/],
    ] as const) {
      const id = challengerOf(FX_INC, dials).id;
      const p = proposeRoutes(ledgerOf(cellRec({ serving: id, promoted: id, outcome: 'PROMOTED' })), [], FX_G);
      expect(p.routes, JSON.stringify(dials)).toEqual([]);
      expect(p.refused, JSON.stringify(dials)).toEqual([{ cell: 'BINANCE|1h|long', conditionId: id, reason: expect.stringMatching(reason) }]);
    }
    const unknown = 'f'.repeat(64);
    expect(proposeRoutes(ledgerOf(cellRec({ serving: unknown, promoted: unknown })), [], FX_G).refused).toEqual([{ cell: 'BINANCE|1h|long', conditionId: unknown, reason: expect.stringMatching(/unknown condition id/) }]);
  });

  it('a later round that still serves the route keeps the committed entry: no change', () => {
    const p = proposeRoutes(ledgerOf(cellRec({ serving: FADE.id })), [FX_ROUTE], FX_G);
    expect(p).toEqual({ routes: [FX_ROUTE], changes: [], refused: [] });
  });

  it('the whole ledger: the latest record decides the cell, whatever the order, and the promoting round is the latest PROMOTE', () => {
    const r1 = fadeRound.ledger, r2 = cellRec({ serving: FADE.id });
    for (const ledger of [[...r1, r2], [r2, ...r1]]) {
      expect(proposeRoutes({ decisions: [], ledger }, [], FX_G).routes).toEqual([FX_ROUTE]);
    }
    const back = cellRec({ round: 3, demoted: FADE.id }), again = cellRec({ round: 9, timeMs: T1 + 8, serving: FADE.id, promoted: FADE.id });
    expect(proposeRoutes({ decisions: [], ledger: [...r1, r2, back] }, [FX_ROUTE], FX_G)).toEqual({
      routes: [], changes: [{ cell: 'BINANCE|1h|long', from: FADE.id, to: FX_INC.id }], refused: [],
    });
    const p = proposeRoutes({ decisions: [], ledger: [again, back, r2, ...r1] }, [FX_ROUTE], FX_G);
    expect(p.routes).toEqual([{ ...FX_ROUTE, promotedBy: { round: 9, timeMs: T1 + 8 } }]);
    expect(p.changes).toEqual([{ cell: 'BINANCE|1h|long', from: FADE.id, to: FADE.id }]); // the entry changes, not what it serves
  });

  it('a condition serving with no record of its promotion is refused by name', () => {
    // The committed entry stands in for that record only when it is the same condition's.
    for (const committed of [[], [{ ...routeOf('BINANCE', '1h', 'long', { sideRule: 'fade' }, 'S2@8h'), promotedBy: FX_ROUTE.promotedBy }]]) {
      const p = proposeRoutes(ledgerOf(cellRec({ serving: FADE.id })), committed, FX_G);
      expect(p.routes).toEqual([]);
      expect(p.refused).toEqual([{ cell: 'BINANCE|1h|long', conditionId: FADE.id, reason: expect.stringMatching(/round that promoted it/) }]);
    }
  });

  it('a committed route whose cell has a new incumbent: judged by the record, so it goes, refused by name', () => {
    const now = routeOf('BINANCE', '1h', 'long', { sideRule: 'fade' }, 'S2@8h').incumbentId;
    expect(now).not.toBe(FX_INC.id);
    expect(proposeRoutes(ledgerOf(cellRec({ incumbentId: now, serving: FADE.id })), [FX_ROUTE], FX_G)).toEqual({
      routes: [], changes: [{ cell: 'BINANCE|1h|long', from: FADE.id, to: now }],
      refused: [{ cell: 'BINANCE|1h|long', conditionId: FADE.id, reason: expect.stringMatching(/shape or hold/) }],
    });
  });

  it('a refused winner over a committed route: the route goes, for the gate no longer serves it', () => {
    const id = challengerOf(FX_INC, { sideRule: 'fade', floor: FLOOR + 5 }).id;
    const p = proposeRoutes(ledgerOf(cellRec({ serving: id, promoted: id })), [FX_ROUTE], FX_G);
    expect(p.routes).toEqual([]);
    expect(p.changes).toEqual([{ cell: 'BINANCE|1h|long', from: FADE.id, to: FX_INC.id }]);
    expect(p.refused).toHaveLength(1);
  });

  it('several cells: in cell order, each on its own', () => {
    const short = routeOf('BINANCE', '2h', 'short'), floor = routeOf('BINANCE', '15m', 'long', { floor: FLOOR + 5 });
    const p = proposeRoutes({ decisions: [], ledger: [
      cellRec({ cell: 'BINANCE|2h|short', incumbentId: short.incumbentId, serving: short.conditionId, promoted: short.conditionId }), ...fadeRound.ledger,
      cellRec({ cell: 'BINANCE|5m|short', incumbentId: 'i', serving: 'x', promoted: 'x' }),
      cellRec({ cell: 'BINANCE|15m|long', incumbentId: floor.incumbentId, serving: floor.conditionId, promoted: floor.conditionId }),
    ] }, [], FX_G);
    expect(p.routes.map((r) => r.conditionId)).toEqual([FADE.id, short.conditionId]);
    expect(p.refused.map((r) => r.cell)).toEqual(['BINANCE|15m|long', 'BINANCE|5m|short']);
  });

  it('a committed entry is compared by what it says, not by how its keys are ordered', () => {
    const reordered = Object.fromEntries(Object.entries(FX_ROUTE).reverse()) as unknown as AoeRoute;
    expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(FX_ROUTE));
    expect(proposeRoutes(fadeRound, [reordered], FX_G).changes).toEqual([]);
    expect(proposeRoutes(fadeRound, [{ ...FX_ROUTE, incumbentId: 'other' }], FX_G).changes).toHaveLength(1);
  });

  it('what it cannot read as this gate\'s whole record is an error by name, never an empty proposal', () => {
    for (const [label, out, why] of [
      ['not an object', null, /ledger/], ['no ledger', { decisions: [] }, /ledger/], ['an empty ledger', ledgerOf(), /no CELL record/],
      ['no CELL record', ledgerOf({ ...cellRec({}), kind: 'ROUND' }), /no CELL record/],
      ['another gate\'s record', ledgerOf({ ...cellRec({}), gate: gateShaOf(GATE_REGISTERED) }), /gate/],
      ['two records of one cell in one round', ledgerOf(cellRec({}), cellRec({ serving: FADE.id })), /two records/],
      ['a cell key that is not venue|timeframe|side', ledgerOf(cellRec({ cell: 'BINANCE|1h' })), /cell/],
      ['a cell with no such side', ledgerOf(cellRec({ cell: 'BINANCE|1h|BUY' })), /cell/],
      ['a record with no serving condition', ledgerOf({ ...cellRec({}), servingAfter: null }), /serving/],
      ['a round that is not a number', ledgerOf({ ...cellRec({}), round: '2' }), /round/],
      ['a round with no time', ledgerOf({ ...cellRec({}), timeMs: null }), /round/],
      ['a record that names no incumbent', ledgerOf({ ...cellRec({}), incumbentId: undefined }), /serving/],
    ] as const) expect(() => proposeRoutes(out, [], FX_G), label).toThrow(why);
    expect(() => proposeRoutes(fadeRound, [R2H], FX_G), 'a committed route with no record').toThrow(/BINANCE\|2h\|short.*missing/);
    // An older file than the committed route would propose to take the route away.
    const quiet = ledgerOf(cellRec({ round: 2 }));
    expect(() => proposeRoutes(quiet, [{ ...FX_ROUTE, promotedBy: { round: 3, timeMs: T1 } }], FX_G), 'an older round').toThrow(/BINANCE\|1h\|long.*round 3.*round 2/);
    expect(proposeRoutes(quiet, [{ ...FX_ROUTE, promotedBy: { round: 2, timeMs: T1 } }], FX_G).changes).toHaveLength(1);
    expect(() => proposeRoutes(fadeRound, []), 'the fixture gate is not the registered one').toThrow(/gate/);
  });
});

describe('route-propose: what it prints, and that it writes nothing', () => {
  const files = (dir: string): string[] => readdirSync(dir).map((f) => `${f} ${statSync(join(dir, f)).size} ${statSync(join(dir, f)).mtimeMs} ${readFileSync(join(dir, f), 'utf8').length}`).sort();
  /** A run over `out` in an empty folder, under the fixture gate. */
  function run(out: unknown, committed: readonly AoeRoute[] | undefined = [], extra: readonly string[] = [], propose = proposeRun): { code: number; lines: string[] } {
    const dir = mkdtempSync(join(tmpdir(), 'aoe-route-'));
    try {
      const file = join(dir, 'gate-out.json');
      writeFileSync(file, typeof out === 'string' ? out : JSON.stringify(out));
      const before = files(dir), lines: string[] = [];
      const code = propose(['--gate-out', file, ...extra], { committed, G: FX_G, log: (l) => lines.push(l) });
      expect(files(dir)).toEqual(before);
      return { code, lines };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }

  it('the proposal: each entry as the line to commit, the diff, the proof\'s --routes, the verdict last', () => {
    const { code, lines } = run(fadeRound);
    expect(code).toBe(0);
    const entry = lines.filter((l) => l.startsWith('ROUTE '));
    expect(entry.map((l) => JSON.parse(l.slice('ROUTE '.length)))).toEqual([FX_ROUTE]);
    expect(lines).toContain(`DIFF BINANCE|1h|long: ${FX_INC.id} -> ${FADE.id}`);
    expect(lines).toContain(`PROOF --routes BINANCE.1h.long.${FADE.id}`);
    expect(lines.at(-1)).toBe(`${TOKEN}=PROPOSED — 1 route, 1 change, 0 winners refused`);
  });

  it('a refused winner: its reason, no route, UNCHANGED', () => {
    const { code, lines } = run(floorRound);
    expect(code).toBe(0);
    expect(lines.filter((l) => l.startsWith('ROUTE '))).toEqual([]);
    expect(lines.filter((l) => l.startsWith('REFUSED '))).toEqual([expect.stringMatching(/^REFUSED BINANCE\|1h\|long: [0-9a-f]{64} — .*floor/)]);
    expect(lines).toContain('PROOF --routes none');
    expect(lines.at(-1)).toBe(`${TOKEN}=UNCHANGED — 0 routes, 0 changes, 1 winner refused`);
  });

  it('two refused winners: a line for each, with its own reason', () => {
    const floor = routeOf('BINANCE', '15m', 'long', { floor: FLOOR + 5 }), hold = routeOf('BINANCE', '2h', 'short', { sideRule: 'fade', holdH: 8 });
    const won = (cell: string, r: AoeRoute): CellRecord => cellRec({ cell, incumbentId: r.incumbentId, serving: r.conditionId, promoted: r.conditionId });
    const { code, lines } = run(ledgerOf(won('BINANCE|2h|short', hold), won('BINANCE|15m|long', floor)));
    expect(code).toBe(0);
    expect(lines.filter((l) => l.startsWith('REFUSED '))).toEqual([
      expect.stringMatching(new RegExp(`^REFUSED BINANCE\\|15m\\|long: ${floor.conditionId} — .*floor`)),
      expect.stringMatching(new RegExp(`^REFUSED BINANCE\\|2h\\|short: ${hold.conditionId} — .*shape or hold`)),
    ]);
    expect(lines.at(-1)).toBe(`${TOKEN}=UNCHANGED — 0 routes, 0 changes, 2 winners refused`);
  });

  it('a file it cannot read is INDETERMINATE, exit 3, with no proposal', () => {
    for (const bad of ['', '{', 'null', JSON.stringify(ledgerOf())]) {
      const { code, lines } = run(bad);
      expect([code, lines.length], bad).toEqual([3, 1]);
      expect(lines[0], bad).toMatch(new RegExp(`^${TOKEN}=INDETERMINATE — `));
    }
    expect(run(fadeRound, [], ['--write', 'y'])).toEqual({ code: 3, lines: [expect.stringMatching(/^ROUTE_PROPOSE_VERDICT=INDETERMINATE — usage/)] });
    const lines: string[] = [], log = (l: string): void => { lines.push(l); };
    for (const argv of [[], ['--gate-out'], ['--gate-out', '/nonexistent/x.json'], ['--out', 'x'], ['--gate-out', 'x', '--write', 'y']]) expect(proposeRun(argv, { log }), argv.join(' ')).toBe(3);
    expect(lines.every((l) => l.startsWith(`${TOKEN}=INDETERMINATE — `))).toBe(true);
  });

  it('the diff is against the committed list', async () => {
    vi.resetModules();
    vi.doMock('../../src/lib/aoe-route-assignment.js', () => ({ AOE_ROUTES: [FX_ROUTE] }));
    try {
      const cli = await import('../../src/scripts/expectancy/route/route-propose.js');
      const { lines } = run(fadeRound, undefined, [], (argv, o) => cli.proposeRun(argv, { G: o?.G, log: o?.log }));
      expect(lines.at(-1)).toBe(`${TOKEN}=UNCHANGED — 1 route, 0 changes, 0 winners refused`);
    } finally { vi.doUnmock('../../src/lib/aoe-route-assignment.js'); vi.resetModules(); }
  });

  it('its source calls nothing that writes', { timeout: 10_000 }, () => {
    const src = readFileSync(CLI, 'utf8');
    expect(src).not.toMatch(/writeFile|writeSync|appendFile|mkdir|rename|unlink|rmSync|copyFile|truncate|createWriteStream|child_process|performance-db|fetch\x28/);
    expect(readdirSync(join(ROOT, 'src', 'scripts', 'expectancy', 'route'))).toEqual(['route-propose.ts']);
  });

  it('the self-test passes, and each of its ways can fail', () => {
    const t = routeSelfTest();
    expect(t.lines.filter((l) => !l.startsWith('ok'))).toEqual([]);
    expect(t.ok).toBe(true);
    const always = { routes: [FX_ROUTE], changes: [{ cell: 'c', from: 'a', to: 'b' }], refused: [] }, never = { routes: [], changes: [], refused: [] };
    expect(routeSelfTest(() => always).ok).toBe(false);
    expect(routeSelfTest(() => never).ok).toBe(false);
    expect(routeSelfTest((out, committed, G) => { try { return proposeRoutes(out, committed, G); } catch { return never; } }).ok).toBe(false);
    for (const [propose, token, code] of [[proposeRoutes, 'PASS', 0], [() => never, 'FAIL', 1]] as const) {
      const lines: string[] = [];
      expect(proposeRun(['--self-test'], { propose, log: (l) => lines.push(l) })).toBe(code);
      expect(lines.at(-1)).toBe(`ROUTE_PROPOSE_SELFTEST=${token}`);
    }
  });

  it('the CLI: the self-test\'s token and code, and INDETERMINATE exit 3 on the fixture gate\'s file', { timeout: 60_000 }, () => {
    const tsx = join(ROOT, 'node_modules', '.bin', 'tsx');
    const self = spawnSync(tsx, [CLI, '--self-test'], { cwd: ROOT, encoding: 'utf8', timeout: 50_000 });
    expect(self.stdout.trim().split('\n').at(-1), self.stderr).toBe('ROUTE_PROPOSE_SELFTEST=PASS');
    expect(self.status).toBe(0);
    const dir = mkdtempSync(join(tmpdir(), 'aoe-route-cli-'));
    try {
      const file = join(dir, 'gate-out.json');
      writeFileSync(file, JSON.stringify(fadeRound));
      const r = spawnSync(tsx, [CLI, '--gate-out', file], { cwd: dir, encoding: 'utf8', timeout: 50_000 });
      expect(r.stdout.trim().split('\n').at(-1), r.stderr).toMatch(new RegExp(`^${TOKEN}=INDETERMINATE — .*gate`));
      expect(r.status).toBe(3);
      expect(readdirSync(dir)).toEqual(['gate-out.json']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
