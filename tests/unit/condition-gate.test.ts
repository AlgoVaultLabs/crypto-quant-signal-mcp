// tests/unit/condition-gate.test.ts — AOE-CONDITION-GATE-W1 (ARC-AOE-AUTOTUNE T7): the promotion gate.
//
// Synthetic inputs only: no figure from any read enters this public repo. Every registration a round runs under here
// is a FIXTURE (a test T4 REGISTERED and its own GATE_REGISTERED twin, bound by sha), never the real ρ̂ file.
// Each spec mutant of CH1 turns at least one test here red; the vault evidence file records the mutation run.
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ALPHA } from '../../src/scripts/regime-diag/diag-spec.js';
import { CLUSTER_EDGE_CONTRACT } from '../../src/scripts/dwr-cluster-edge.js';
import { versusBaseline, type Trade } from '../../src/scripts/expectancy/expectancy.js';
import { registrationShaOf } from '../../src/scripts/expectancy/bench/bench-pass.js';
import { DAY_MS, REGISTERED, T_DIAG_END_MS } from '../../src/scripts/expectancy/bench/bench-spec.js';
import { incumbentOf, type Condition } from '../../src/scripts/expectancy/registry/registry-spec.js';
import { GATE_REGISTERED, alphaLookOf, gateBindRefusal, gateShaOf } from '../../src/scripts/expectancy/gate/gate-spec.js';
import { pathQuantiles } from '../../src/scripts/expectancy/gate/gate-mc.js';
import {
  gateRound, gateTokenOf, holmSteps, type CellRecord, type DecisionRecord, type GateInput, type GateRecord, type GateResult, type RoundRecord,
} from '../../src/scripts/expectancy/gate/gate-round.js';
import {
  FX_DAY0, FX_DEPS, FX_G, FX_INC, FX_R, FX_RHO, cellInOf, challengerOf, fixtureRound, gateSelfTest, reversedRound, tradesFor,
} from '../../src/scripts/expectancy/gate/gate-self-test.js';
import {
  CLEAR, F, FLAT, INC_ARM, NEG, THIN, dayIndex, richRound, roundOf, scoreOf, shuffledRound, timeOfRound,
} from '../fixtures/condition-gate/fixtures.js';

const DAY = 86_400_000;
const ROOT = join(__dirname, '..', '..');
const run = (i: GateInput): GateResult => gateRound(i, FX_DEPS);
const of = (r: GateResult, c: Condition): DecisionRecord[] => r.decisions.filter((d) => d.conditionId === c.id);
const one = (r: GateResult, c: Condition): DecisionRecord => { const ds = of(r, c); expect(ds.length, `${c.id}: ${ds.map((d) => d.kind).join(',')}`).toBe(1); return ds[0]; };
const cellsOf = (r: GateResult): CellRecord[] => r.ledger.filter((x): x is CellRecord => x.kind === 'CELL');
const roundRec = (r: GateResult): RoundRecord => r.ledger.find((x): x is RoundRecord => x.kind === 'ROUND')!;
const AL = 0.025 / 6;

const C57 = challengerOf(FX_INC, { floor: F + 5 }), C62 = challengerOf(FX_INC, { floor: F + 10 });
const C67 = challengerOf(FX_INC, { floor: F + 15 }), C72 = challengerOf(FX_INC, { floor: F + 20 });
/** One cell (FX_INC serving) with its challengers' windows. */
function cellRound(chs: Array<[Condition, string, typeof CLEAR | null]>, o: { incArm?: typeof INC_ARM; round?: number; ledger?: GateRecord[]; servingId?: string; extra?: ReturnType<typeof tradesFor> } = {}): GateInput {
  return roundOf({
    round: o.round, ledger: o.ledger,
    conds: [[FX_INC, 'run-0'], ...chs.map(([c, r]) => [c, r] as [Condition, string])],
    cells: [cellInOf(FX_INC, o.servingId ?? FX_INC.id, chs.map(([c]) => c.id))],
    trades: [...tradesFor(FX_INC, o.incArm ?? INC_ARM), ...chs.flatMap(([c, , a]) => (a ? tradesFor(c, a) : [])), ...(o.extra ?? [])],
  });
}

// ── the additive `alpha` on VersusOpts (mutant 18: the default changed) ──────────────────────────────────────────
describe('expectancy.ts VersusOpts.alpha: optional, default 0.025, every existing output byte-identical', () => {
  const T0 = Date.UTC(2025, 0, 6);
  const t = (kind: Trade['kind'], d: number, i: number, coin = 'BTC'): Trade => ({
    kind, stopPct: 5, markPct: kind === 'timeout' ? 0.5 : null, bracket: 'S4@24h', k: 2, venue: 'BINANCE', coin, side: 'long', tier: 'taker',
    slippagePct: 0.05, fundingR: 0, entryMs: T0 + d * DAY + i * 60_000,
  });
  const cell: Trade[] = [], random: Trade[] = [];
  for (let d = 0; d < 30; d++) for (let i = 0; i < 6; i++) {
    cell.push(t((d * 7 + i * 3) % 10 < 5 ? 'target' : 'stop', d, i));
    random.push(t((d * 3 + i * 7) % 10 < 3 ? 'target' : 'stop', d, 100 + i));
  }
  const OPTS = { minNEff: 10, minDays: CLUSTER_EDGE_CONTRACT.minClusters, B: 2000, seed: 20261206 } as const;

  it('omitted, alpha is diag-spec ALPHA = 0.025 and the output is byte-identical to an explicit 0.025', () => {
    const omitted = versusBaseline(cell, random, OPTS);
    expect(ALPHA).toBe(0.025);
    expect(omitted.alpha).toBe(0.025);
    expect(JSON.stringify(versusBaseline(cell, random, { ...OPTS, alpha: 0.025 }))).toBe(JSON.stringify(omitted));
    expect(omitted.verdict).toBe('PASS');
  });

  it('a smaller alpha widens both one-sided bounds over the same replicates and is reported', () => {
    const wide = versusBaseline(cell, random, { ...OPTS, alpha: 0.025 / 6 });
    const base = versusBaseline(cell, random, OPTS);
    expect(wide.alpha).toBe(0.025 / 6);
    expect(wide.e).toBe(base.e);
    expect(wide.deltaE).toBe(base.deltaE);
    expect(wide.lbE).toBeLessThan(base.lbE);
    expect(wide.ubE).toBeGreaterThan(base.ubE);
    expect(wide.lbDeltaE).toBeLessThan(base.lbDeltaE);
    expect(wide.ubDeltaE).toBeGreaterThan(base.ubDeltaE);
  });

  it('an alpha outside (0, 0.5) is refused INDETERMINATE by name, never read at a default', () => {
    for (const alpha of [0, 0.5, -0.01, Number.NaN, Infinity]) {
      const v = versusBaseline(cell, random, { ...OPTS, alpha });
      expect(v.verdict, String(alpha)).toBe('INDETERMINATE');
      expect(v.reason, String(alpha)).toMatch(/opts\.alpha/);
    }
  });
});

// ── GATE_REGISTERED: one object, bound to T4 by sha ──────────────────────────────────────────────────────────────
describe('GATE_REGISTERED: every constant in one object, bound to T4 REGISTERED by sha', () => {
  it('holds the registered constants and binds the shipped T4 registration', () => {
    expect(GATE_REGISTERED).toMatchObject({
      path: 'audits/aoe-condition-gate-preregistration-2026-12-06.md', alphaTotal: 0.025, maxLooks: 6, power: 0.8, maxChallengers: 3,
      coolDownRounds: 4, mcRuns: 100_000, mcSeed: 'AOE-CONDITION-GATE-W1', mcQuantile: 0.99, liveSealUntilMs: Date.parse('2027-01-24T10:15:00Z'),
      t4RegistrationSha: '58877a4939fd220f0e4ce80d29d2790ae288671ad49c7c098eb3cda6cccb1157',
    });
    expect(registrationShaOf(REGISTERED!)).toBe(GATE_REGISTERED.t4RegistrationSha);
    expect(gateBindRefusal(REGISTERED, GATE_REGISTERED)).toBeNull();
    expect(Object.isFrozen(GATE_REGISTERED)).toBe(true);
  });

  it('α_look is ALPHA_TOTAL ÷ MAX_LOOKS (mutant 4: α not split)', () => {
    expect(alphaLookOf(GATE_REGISTERED)).toBe(0.025 / 6);
    expect(alphaLookOf(FX_G)).toBe(0.025 / 6);
  });

  it('refuses an unbound or out-of-range registration by name, and a round under it writes nothing', () => {
    expect(gateBindRefusal(null, GATE_REGISTERED)).toMatch(/REGISTERED is null/);
    expect(gateBindRefusal(FX_R, GATE_REGISTERED)).toMatch(/hashes to .* \(GATE_REGISTERED\.t4RegistrationSha\)/);
    for (const [k, v] of [['mcRuns', 99_999], ['maxLooks', 0], ['alphaTotal', 0.5], ['power', 0.5], ['maxChallengers', 0], ['coolDownRounds', 0], ['mcQuantile', 1], ['mcSeed', '']] as const) {
      expect(gateBindRefusal(FX_R, { ...FX_G, [k]: v }), k).not.toBeNull();
    }
    const r = gateRound(fixtureRound(), { R: FX_R, G: GATE_REGISTERED });
    expect(r.verdict).toBe('INDETERMINATE');
    expect(r.ledger).toEqual([]);
  });
});

// ── the payoff model's path quantiles ────────────────────────────────────────────────────────────────────────────
describe('gate-mc.ts pathQuantiles: the p99 of a seeded Monte Carlo of the model (p, k, c)', () => {
  const o = { runs: 100_000, seed: 'AOE-CONDITION-GATE-W1', q: 0.99 };
  it('is seeded (a rerun is identical) and payoff-aware (a lower p or a longer path raises both quantiles)', () => {
    const a = pathQuantiles({ p: 0.55, k: 2, c: 0.15 }, 40, o);
    expect(pathQuantiles({ p: 0.55, k: 2, c: 0.15 }, 40, o)).toEqual(a);
    const lowP = pathQuantiles({ p: 0.4, k: 2, c: 0.15 }, 40, o), longer = pathQuantiles({ p: 0.55, k: 2, c: 0.15 }, 200, o);
    expect(lowP.streak).toBeGreaterThan(a.streak);
    expect(lowP.drawdownR).toBeGreaterThan(a.drawdownR);
    expect(longer.streak).toBeGreaterThanOrEqual(a.streak);
    expect(Number.isInteger(a.streak) && a.streak >= 1 && a.drawdownR > 0).toBe(true);
  });
  it('throws on a model or size it cannot simulate', () => {
    expect(() => pathQuantiles({ p: 1.2, k: 2, c: 0 }, 10, o)).toThrow();
    expect(() => pathQuantiles({ p: 0.5, k: 2, c: 0 }, 0, o)).toThrow();
    expect(() => pathQuantiles({ p: 0.5, k: 2, c: 0 }, 10, { ...o, runs: 0 })).toThrow();
  });
});

// ── Holm ─────────────────────────────────────────────────────────────────────────────────────────────────────────
describe('holmSteps: step-down within the round', () => {
  it('tests every look at α ÷ K, removes the passed, retests the rest at α ÷ K′, and stops when none passes', () => {
    const p: Record<string, number> = { a: 0.001, b: 0.0015, c: 0.003, d: 0.5 };
    const h = holmSteps(['d', 'c', 'b', 'a'], 0.004, (id, alpha) => p[id] <= alpha);
    expect(h.steps.map((s) => [s.k, s.alpha, s.passed])).toEqual([[4, 0.001, ['a']], [3, 0.004 / 3, []]]);
    expect([...h.passed]).toEqual(['a']);
    expect(h.finalAlpha.get('b')).toBe(0.004 / 3);
    const all = holmSteps(['a', 'b', 'c'], 0.006, (id, alpha) => p[id] <= alpha);
    expect(all.steps.map((s) => [s.k, s.passed])).toEqual([[3, ['a', 'b']], [1, ['c']]]);
    expect([...all.passed].sort()).toEqual(['a', 'b', 'c']);
    expect(holmSteps([], 0.004, () => true).steps).toEqual([]);
  });
});

// ── R1: one dial, at most three a round, no re-queue ─────────────────────────────────────────────────────────────
describe('R1: one dial from the parent, the first three by first_run_id, no retired or cooling re-queue', () => {
  it('a challenger two dials from its parent is REFUSED (dials), never judged (mutant 2)', () => {
    const two = challengerOf(FX_INC, { floor: F + 5, sideRule: 'fade' });
    const r = run(cellRound([[two, 'run-1', CLEAR]]));
    const d = one(r, two);
    expect([d.kind, d.rule, d.cause]).toEqual(['REFUSED', 'R1', 'dials']);
    expect(d.reason).toMatch(/2 dials differ.*sideRule, floor/);
    expect(roundRec(r).looks).toEqual([]);
  });

  it('with four queued, the first three by first_run_id are judged and the fourth DEFERRED by name, whatever the input order (mutant 1)', () => {
    const chs: Array<[Condition, string, typeof THIN]> = [[C57, 'run-4', THIN], [C62, 'run-1', THIN], [C67, 'run-3', THIN], [C72, 'run-2', THIN]];
    for (const order of [chs, [...chs].reverse(), [chs[2], chs[0], chs[3], chs[1]]]) {
      const r = run(cellRound(order));
      expect(one(r, C57).kind).toBe('DEFERRED');
      expect(one(r, C57).reason).toMatch(/judges 3 challengers/);
      for (const c of [C62, C67, C72]) expect(one(r, c).kind).toBe('UNDERPOWERED');
    }
    // a first_run_id tie falls to condition_id
    const tied = run(cellRound(chs.map(([c, , a]) => [c, 'run-1', a])));
    const ids = [C57, C62, C67, C72].map((c) => c.id).sort();
    expect(tied.decisions.find((d) => d.kind === 'DEFERRED')!.conditionId).toBe(ids[3]);
  });
});

// ── R2: power before a look ──────────────────────────────────────────────────────────────────────────────────────
describe('R2: a look only when the power multiple at α_look is ≤ 1, over one era, in an identifiable cell', () => {
  it('a thin window over the floors but with a multiple > 1 is UNDERPOWERED and spends no α (mutant 3)', () => {
    const r = run(cellRound([[C57, 'run-1', THIN]]));
    const d = one(r, C57);
    expect([d.kind, d.cause, d.look]).toEqual(['UNDERPOWERED', 'power', null]);
    expect(d.multiple!).toBeGreaterThan(1);
    expect(d.window).toMatchObject({ n: 40, nRandom: 80, fromDay: dayIndex(0), toDay: dayIndex(19) });
    expect(roundRec(r).looks).toEqual([]);
    expect(roundRec(r).alphaSpent).toBe(0);
  });

  it('a window spanning two eras is INDETERMINATE (pooled), never judged (mutant 8)', () => {
    const r = run(roundOf({
      conds: [[FX_INC, 'run-0'], [C57, 'run-1']], cells: [cellInOf(FX_INC, FX_INC.id, [C57.id])],
      trades: [...tradesFor(FX_INC, INC_ARM), ...tradesFor(C57, { ...CLEAR, days: 15 }), ...tradesFor(C57, { ...CLEAR, fromDay: 15, days: 15, era: 'e2:fx' })],
      scores: [scoreOf(FX_INC), scoreOf(C57, 'e2:fx')],
    }));
    const d = one(r, C57);
    expect([d.kind, d.cause]).toEqual(['INDETERMINATE', 'pooled']);
    expect(d.window!.eras).toEqual(['e1:fx', 'e2:fx']);
    expect(r.decisions.some((x) => x.kind === 'PROMOTE')).toBe(false);
  });

  it('a 1d cell is INDETERMINATE (NOT_IDENTIFIABLE) and never promoted, however its window reads (mutant 9)', () => {
    const inc = incumbentOf('BINANCE', '1d', 'long', 'S2@24h'), ch = challengerOf(inc, { floor: F + 5 });
    const r = run(roundOf({ conds: [[inc, 'run-0'], [ch, 'run-1']], cells: [cellInOf(inc, inc.id, [ch.id])], trades: [...tradesFor(inc, INC_ARM), ...tradesFor(ch, CLEAR)] }));
    const d = one(r, ch);
    expect([d.kind, d.cause]).toEqual(['INDETERMINATE', 'not_identifiable']);
    expect(cellsOf(r)[0].servingAfter.conditionId).toBe(inc.id);
  });
});

// ── R3 + R4 + R5: the look ───────────────────────────────────────────────────────────────────────────────────────
describe('R3–R5: each look at α_look under Holm; PROMOTE needs LB(E) > 0, LB(ΔE) > 0 and a point E above the serving', () => {
  it('a lone powered look is tested at α_look = 0.025 ÷ 6 and a clearing challenger is PROMOTED with its model (mutant 4)', () => {
    const r = run(fixtureRound());
    const d = one(r, C57);
    expect(d.kind).toBe('PROMOTE');
    expect([d.alphaLook, d.alphaTested, d.look, d.looks]).toEqual([AL, AL, 1, 1]);
    expect(d.lbE!).toBeGreaterThan(0);
    expect(d.lbDeltaE!).toBeGreaterThan(0);
    expect(d.multiple!).toBeLessThanOrEqual(1);
    expect(d.e!).toBeGreaterThan(d.servingE!);
    expect(d.model).toMatchObject({ k: 2 });
    expect(d.model!.p).toBeGreaterThan(0.5);
    expect(roundRec(r)).toMatchObject({ alphaLook: AL, alphaSpent: AL, looks: [{ conditionId: C57.id, look: 1, alphaTested: AL }] });
    expect(cellsOf(r)[0]).toMatchObject({ outcome: 'PROMOTED', promoted: C57.id, servingAfter: { origin: 'challenger', conditionId: C57.id } });
  });

  it('Holm: two powered looks in a round are tested first at α_look ÷ 2, and only one is promoted per cell (mutant 5)', () => {
    const r = run(cellRound([[C57, 'run-1', CLEAR], [C62, 'run-2', { ...CLEAR, p: 0.68, salt: 6 }]]));
    expect(roundRec(r).holm[0]).toMatchObject({ k: 2, alpha: AL / 2 });
    for (const c of [C57, C62]) expect(one(r, c).alphaTested).toBe(AL / 2);
    expect(r.decisions.filter((d) => d.kind === 'PROMOTE').map((d) => d.conditionId)).toEqual([C62.id]);
    expect(one(r, C57)).toMatchObject({ kind: 'NO_DECISION', model: null });
    expect(roundRec(r).alphaSpent).toBe(2 * AL);
  });

  it('LB(E) > 0 alone does not promote: with LB(ΔE) ≤ 0 the look is NO_DECISION and spends α (mutant 6)', () => {
    const r = run(cellRound([[C57, 'run-1', FLAT]]));
    const d = one(r, C57);
    expect(d.lbE!).toBeGreaterThan(0);
    expect(d.lbDeltaE!).toBeLessThanOrEqual(0);
    expect([d.kind, d.look]).toEqual(['NO_DECISION', 1]);
    expect(roundRec(r).looks.length).toBe(1);
  });

  it('a challenger that clears both bounds but whose point E is not above the serving condition\'s is NO_DECISION (mutant 7)', () => {
    const r = run(cellRound([[C57, 'run-1', CLEAR]], { incArm: { ...INC_ARM, p: 0.8 } }));
    const d = one(r, C57);
    expect(d.lbE!).toBeGreaterThan(0);
    expect(d.lbDeltaE!).toBeGreaterThan(0);
    expect(d.servingE!).toBeGreaterThan(d.e!);
    expect(d.kind).toBe('NO_DECISION');
    expect(cellsOf(r)[0].servingAfter.conditionId).toBe(FX_INC.id);
  });

  it('a powered negative (UB(E) < 0) is FAILED_LOOK and spends α', () => {
    const r = run(cellRound([[C57, 'run-1', NEG]]));
    const d = one(r, C57);
    expect(d.ubE!).toBeLessThan(0);
    expect([d.kind, d.look]).toEqual(['FAILED_LOOK', 1]);
    expect(roundRec(r).alphaSpent).toBe(AL);
  });

  it('six looks without a promotion RETIRE the challenger; queued again it is REFUSED (re-queue), not judged (mutant 15)', () => {
    let ledger: GateRecord[] = [];
    const rs: GateResult[] = [];
    for (let k = 1; k <= 7; k++) {
      const r = run(cellRound([[C57, 'run-1', FLAT]], { round: k, ledger }));
      expect(r.verdict, `round ${k}: ${r.reason}`).toBe('DECIDED');
      rs.push(r);
      ledger = [...ledger, ...r.ledger];
    }
    for (let k = 1; k <= 5; k++) expect(of(rs[k - 1], C57).map((d) => [d.kind, d.look])).toEqual([['NO_DECISION', k]]);
    expect(of(rs[5], C57).map((d) => [d.kind, d.rule])).toEqual([['NO_DECISION', 'R5'], ['RETIRED', 'R3']]);
    expect([one(rs[6], C57).kind, one(rs[6], C57).cause]).toEqual(['REFUSED', 're-queue']);
    expect(one(rs[6], C57).reason).toMatch(/retired in round 6/);
    expect(roundRec(rs[6]).looks).toEqual([]);
  });
});

// ── R6 + R7: demotion and cool-down ──────────────────────────────────────────────────────────────────────────────
describe('R6–R7: a promoted condition is demoted only on its own model\'s p99 or a powered negative; then cools down', () => {
  const r1 = run(fixtureRound());
  const STOPS = (n: number, len = 40): Array<'target' | 'stop'> => Array.from({ length: len }, (_, j) => (j < n ? 'stop' : 'target'));
  const POST = (script: Array<'target' | 'stop'>) => ({ fromDay: 32, days: 5, perDay: 8, p: 0, pRandom: 0.33, salt: 21, script });
  /** Round 2 at day 38, C57 serving since round 1, its post-promotion trades `script`. */
  const round2 = (script: Array<'target' | 'stop'>, ledger = r1.ledger): GateInput => {
    const base = fixtureRound();
    return { ...base, round: 2, timeMs: FX_DAY0 + 38 * DAY_MS, ledger, cells: [cellInOf(FX_INC, C57.id, [])], trades: [...base.trades, ...tradesFor(C57, POST(script)), ...tradesFor(FX_INC, { ...INC_ARM, fromDay: 32, days: 5, salt: 22 })] };
  };

  it('a losing run inside the p99 of its registered model is KEPT, however many losses (mutant 10)', () => {
    const r = run(round2(Array.from({ length: 40 }, (_, j) => (j % 12 < 6 ? 'stop' : 'target'))));
    const d = one(r, C57);
    expect(d.kind).toBe('KEEP');
    expect(d.path!.maxLosingStreak).toBe(6);
    expect(d.path!.maxLosingStreak).toBeLessThanOrEqual(d.path!.streakQ);
    expect(cellsOf(r)[0].servingAfter.conditionId).toBe(C57.id);
  });

  it('a losing run past the p99 of the model registered at promotion DEMOTES (R6a) and the incumbent serves again (mutant 11)', () => {
    const promo = one(r1, C57);
    const r = run(round2(STOPS(9)));
    const d = one(r, C57);
    expect([d.kind, d.rule]).toEqual(['DEMOTE', 'R6a']);
    expect(d.model).toEqual(promo.model);
    const q = pathQuantiles(promo.model!, 40, { runs: GATE_REGISTERED.mcRuns, seed: GATE_REGISTERED.mcSeed, q: GATE_REGISTERED.mcQuantile });
    expect(d.path).toMatchObject({ n: 40, maxLosingStreak: 9, streakQ: q.streak, drawdownQ: q.drawdownR, quantile: 0.99, runs: 100_000 });
    expect(9).toBeGreaterThan(q.streak);
    expect(cellsOf(r)[0]).toMatchObject({ demoted: C57.id, servingAfter: { origin: 'incumbent', conditionId: FX_INC.id } });
  });

  it('a powered negative post-promotion window DEMOTES by R6b', () => {
    const base = fixtureRound();
    const r = run({ ...base, round: 2, timeMs: FX_DAY0 + 60 * DAY_MS, ledger: r1.ledger, cells: [cellInOf(FX_INC, C57.id, [])], trades: [...base.trades, ...tradesFor(C57, { ...NEG, fromDay: 32, days: 25 }), ...tradesFor(FX_INC, { ...INC_ARM, fromDay: 32, days: 25, salt: 22 })] });
    const d = one(r, C57);
    expect(d.kind).toBe('DEMOTE');
    expect(d.rule).toMatch(/R6b/);
    expect(d.ubE!).toBeLessThan(0);
  });

  it('an incumbent is never demoted, however it trades (mutant 12)', () => {
    const r = run(cellRound([], { incArm: { ...INC_ARM, p: 0.05 } }));
    expect(r.decisions).toEqual([]);
    expect(cellsOf(r)[0]).toMatchObject({ demoted: null, servingAfter: { origin: 'incumbent', conditionId: FX_INC.id }, outcome: 'NO_CHALLENGER' });
  });

  it('a demoted condition is REFUSED for 4 rounds, then judged on a fresh window that reuses no demotion trade (mutants 13, 14)', () => {
    const r2 = run(round2(STOPS(9)));
    expect(one(r2, C57).kind).toBe('DEMOTE');
    let ledger = [...r1.ledger, ...r2.ledger];
    const base = round2(STOPS(9));
    for (let k = 3; k <= 6; k++) {
      const r = run({ ...base, round: k, timeMs: FX_DAY0 + (36 + k) * DAY_MS, ledger, cells: [cellInOf(FX_INC, FX_INC.id, [C57.id])] });
      expect(r.verdict, r.reason).toBe('DECIDED');
      expect([one(r, C57).kind, one(r, C57).rule, one(r, C57).cause], `round ${k}`).toEqual(['REFUSED', 'R7', 're-queue']);
      ledger = [...ledger, ...r.ledger];
    }
    const r7 = run({
      ...base, round: 7, timeMs: FX_DAY0 + 75 * DAY_MS, ledger, cells: [cellInOf(FX_INC, FX_INC.id, [C57.id])],
      trades: [...base.trades, ...tradesFor(C57, { ...CLEAR, fromDay: 43, salt: 31 }), ...tradesFor(FX_INC, { ...INC_ARM, fromDay: 43, salt: 32 })],
    });
    const d = one(r7, C57);
    expect(d.window).toMatchObject({ fromDay: dayIndex(43), toDay: dayIndex(72), n: 300 });
    expect([d.kind, d.look]).toEqual(['PROMOTE', 2]);
  });
});

// ── R8: one record per cell ──────────────────────────────────────────────────────────────────────────────────────
describe('R8: every cell gets one CELL record a round, with the reason when nothing was promoted', () => {
  it('names why nothing was promoted: no challenger, or each challenger\'s decision (mutant 16)', () => {
    const r = run(richRound());
    const cells = cellsOf(r);
    expect(cells.map((c) => c.cell)).toEqual(['BINANCE|1h|long', 'BINANCE|1h|short']);
    expect(cells[1]).toMatchObject({ outcome: 'NO_CHALLENGER', promoted: null });
    expect(cells[1].why).toMatch(/^none cleared: no challenger; the incumbent .* is still serving$/);
    const thinOnly = run(cellRound([[C57, 'run-1', THIN]]));
    expect(cellsOf(thinOnly)[0]).toMatchObject({ outcome: 'NONE_CLEARED', counts: { UNDERPOWERED: 1 } });
    expect(cellsOf(thinOnly)[0].why).toMatch(/^none cleared: every challenger UNDERPOWERED 1; the incumbent/);
  });
});

// ── R9: determinism (AC1.3) ──────────────────────────────────────────────────────────────────────────────────────
describe('R9 / AC1.3: the fixture round is byte-equal on a rerun and under any permutation of its arrays (mutant 17)', () => {
  const golden = readFileSync(join(ROOT, 'tests', 'fixtures', 'condition-gate', 'rich-round.ledger.json'), 'utf8');
  const text = (r: GateResult): string => `${JSON.stringify(r.ledger, null, 1)}\n`;
  it('matches the pinned ledger, on a rerun, reversed, and under two seeded shuffles', () => {
    const r = run(richRound());
    expect(r.verdict).toBe('DECIDED');
    expect(text(r)).toBe(golden);
    expect(text(run(richRound()))).toBe(golden);
    expect(text(run(reversedRound(richRound())))).toBe(golden);
    for (const seed of [7, 20261206]) expect(text(run(shuffledRound(richRound(), seed))), String(seed)).toBe(golden);
  });
  it('the pinned round carries every R1/R2 decision it was built for', () => {
    const kinds = run(richRound()).decisions.map((d) => d.kind).sort();
    expect(kinds).toEqual(['DEFERRED', 'PROMOTE', 'REFUSED', 'UNDERPOWERED']);
  });
});

// ── the input refusals: a round that cannot be read writes nothing ───────────────────────────────────────────────
describe('a round that cannot be read is INDETERMINATE and writes nothing', () => {
  const refused = (i: GateInput, why: RegExp): void => {
    const r = run(i);
    expect(r.verdict).toBe('INDETERMINATE');
    expect(r.reason).toMatch(why);
    expect(r.ledger).toEqual([]);
    expect(gateTokenOf(r).code).toBe(3);
  };
  it('refuses an unregistered ρ̂, a foreign ledger, a skipped round, a serving mismatch, a seal, a bad trade', () => {
    const b = fixtureRound();
    refused({ ...b, rho: FX_RHO.replace('"upper":0', '"upper":0.3') }, /ρ̂: sha256/);
    const r1 = run(b);
    refused({ ...b, round: 2, timeMs: b.timeMs + DAY, ledger: r1.ledger.map((x) => ({ ...x, gate: 'f'.repeat(64) })) }, /not this GATE_REGISTERED/);
    refused({ ...b, round: 3, timeMs: b.timeMs + DAY, ledger: r1.ledger }, /not the ledger's next round 2/);
    refused({ ...b, round: 2, timeMs: b.timeMs + DAY, ledger: r1.ledger }, /the input serves .*, the gate's ledger/);
    refused({ ...b, cells: [] }, /no cell/);
    refused({ ...b, trades: b.trades.map((t, i) => (i === 0 ? { ...t, arm: 2 as 0 } : t)) }, /arm/);
    refused({ ...b, trades: [...b.trades, b.trades[0]] }, /twice/);
    refused({ ...b, conditions: b.conditions.map((c, i) => (i === 1 ? { ...c, confidenceFloor: F + 10 } : c)) }, /hash to/);
    const early = Date.parse('2027-01-20T00:00:00Z');
    const live = tradesFor(FX_INC, { ...INC_ARM, fromDay: -170, days: 1 }).map((t) => ({ ...t }));
    expect(live.every((t) => t.exitMs > T_DIAG_END_MS && t.exitMs < early)).toBe(true);
    refused({ ...b, timeMs: early, trades: live }, /sealed \(date\)/);
  });
});

// ── R10: the token, the self-test, the CLI ───────────────────────────────────────────────────────────────────────
describe('R10: CONDITION_GATE_VERDICT=DECIDED|INDETERMINATE, its two-way self-test, and the CLI', () => {
  it('DECIDED (exit 0) carries every kind\'s count and the round\'s α ledger; INDETERMINATE (exit 3) otherwise', () => {
    const t = gateTokenOf(run(richRound()));
    expect(t.code).toBe(0);
    expect(t.line).toMatch(/^CONDITION_GATE_VERDICT=DECIDED — round=1 cells=2 PROMOTE=1 FAILED_LOOK=0 NO_DECISION=0 UNDERPOWERED=1 INDETERMINATE=0 REFUSED=1 DEFERRED=1 RETIRED=0 DEMOTE=0 KEEP=0 looks=1 alpha_look=0\.004167 alpha_spent=0\.004167 holm=K1@0\.004167:1\/1$/);
    expect(gateTokenOf({ verdict: 'INDETERMINATE', reason: 'x', decisions: [], ledger: [] })).toEqual({ line: 'CONDITION_GATE_VERDICT=INDETERMINATE — x; nothing recorded', code: 3 });
  });

  it('the self-test passes, and fails under a broken token or a broken round (it can fail)', () => {
    expect(gateSelfTest()).toMatchObject({ ok: true });
    expect(gateSelfTest({ tokenOf: () => ({ line: 'CONDITION_GATE_VERDICT=DECIDED — x', code: 0 }) }).ok).toBe(false);
    expect(gateSelfTest({ round: (i, d) => { const r = gateRound(i, d); return { ...r, decisions: r.decisions.map((x) => ({ ...x, kind: 'PROMOTE' as const })) }; } }).ok).toBe(false);
    expect(gateSelfTest({ round: (i, d) => { const r = gateRound(i, d); return i.conditions[0]?.origin === 'challenger' ? { ...r, ledger: [...r.ledger].reverse() } : r; } }).ok).toBe(false);
  });

  it('the CLI: --self-test PASS exit 0; a missing or fixture ρ̂, or an unknown argument, is INDETERMINATE exit 3', { timeout: 120_000 }, () => {
    const tsx = join(ROOT, 'node_modules', '.bin', 'tsx'), cli = join(ROOT, 'src', 'scripts', 'expectancy', 'gate', 'gate-run.ts');
    const st = spawnSync(tsx, [cli, '--self-test'], { cwd: ROOT, encoding: 'utf8' });
    expect(st.stdout).toMatch(/CONDITION_GATE_SELFTEST=PASS\n?$/);
    expect(st.status).toBe(0);
    const dir = mkdtempSync(join(tmpdir(), 'gate-cli-'));
    try {
      const input = join(dir, 'in.json'), rho = join(dir, 'rho.json'), out = join(dir, 'out.json');
      const { rho: _drop, ...noRho } = fixtureRound();
      writeFileSync(input, JSON.stringify(noRho));
      writeFileSync(rho, FX_RHO);
      for (const args of [['--input', input, '--out', out], ['--input', input, '--rho', rho, '--out', out], ['--bogus', 'x']]) {
        const r = spawnSync(tsx, [cli, ...args], { cwd: ROOT, encoding: 'utf8' });
        expect(r.stdout.trim().split('\n').at(-1), args.join(' ')).toMatch(/^CONDITION_GATE_VERDICT=INDETERMINATE — .*; nothing recorded$/);
        expect(r.status).toBe(3);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

// ── the pinned GATE_REGISTERED sha (the registration states it) ──────────────────────────────────────────────────
describe('the registration binds GATE_REGISTERED by sha', () => {
  it('gateShaOf(GATE_REGISTERED) is the sha the registration states', () => {
    expect(gateShaOf(GATE_REGISTERED)).toBe(PINNED_GATE_SHA);
  });
});
const PINNED_GATE_SHA = '992fbb279cf09fde411ab0624d791bf380d51165e3a13dbe7308d94007403611';
