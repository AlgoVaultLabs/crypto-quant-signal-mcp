// tests/unit/condition-evolve.test.ts — AOE-CONDITION-EVOLVE-W1 (ARC-AOE-AUTOTUNE T8): diagnose and evolve.
//
// Synthetic inputs only: no figure from any read enters this public repo. The diagnoser and the generator run on
// synthetic windows (evolve-self-test.ts `synthWindow`); the pass runs on a fixture bench world (two synthetic coins,
// T6's registry bench run on them for the frame, tests/fixtures/condition-evolve/world.ts). Each CH1 mutant turns at
// least one test here red; the vault evidence file records the mutation run.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { sha256Hex, canonicalJson } from '../../src/scripts/expectancy/bench/bench-pass.js';
import { SIDES, coinCtx, dayPool, skeletonDir } from '../../src/scripts/expectancy/bench/bench-read.js';
import { CORPUS_FROM_MS, DECISION_GRID, REGISTERED, SERVED_FLAGS, T_DIAG_END_MS, applyServedFlags } from '../../src/scripts/expectancy/bench/bench-spec.js';
import { BRACKET_MENU } from '../../src/scripts/expectancy/brackets.js';
import { REGIME_LABELS } from '../../src/scripts/expectancy/ceiling/ceiling-spec.js';
import { netE } from '../../src/scripts/expectancy/expectancy.js';
import { GATE_REGISTERED } from '../../src/scripts/expectancy/gate/gate-spec.js';
import { dialsDiffering, gateRound } from '../../src/scripts/expectancy/gate/gate-round.js';
import { FX_DEPS, FX_INC, cellInOf, tradesFor } from '../../src/scripts/expectancy/gate/gate-self-test.js';
import { readChallengers, type Db } from '../../src/scripts/expectancy/registry/registry-db.js';
import {
  FLOORS, LIVE_SEAL_UNTIL_MS, REGIME_SEAL_UNTIL_MS, canonicalDials, conditionOf, incumbentOf, tradedSide, type Condition, type Dials,
} from '../../src/scripts/expectancy/registry/registry-spec.js';
import { XREC, conditionRecsOfCoin, sortRecs, tradesOfRecs, type RegistryCall } from '../../src/scripts/expectancy/registry/registry-trades.js';
import { diagnose, type DiagData, type DiagOpts } from '../../src/scripts/expectancy/evolve/evolve-diag.js';
import { cellIncumbentOf, type FrameRow, type GateCell } from '../../src/scripts/expectancy/evolve/evolve-frame.js';
import { arm0Of, evolvePass, parityRefusal } from '../../src/scripts/expectancy/evolve/evolve-pass.js';
import { main as evolveMain } from '../../src/scripts/expectancy/evolve/evolve-run.js';
import { queueInsert, queuePlanOf, type RoundQueue } from '../../src/scripts/expectancy/evolve/evolve-queue.js';
import { HELD_REASON, evolveRound, evolveTokenOf, proposalsOf, type PreScore, type RoundCellIn, type RoundIn, type RoundResult } from '../../src/scripts/expectancy/evolve/evolve-round.js';
import { ST_OPTS, ST_PARENT, evolveSelfTest, stPrescores, stRounds, synthWindow } from '../../src/scripts/expectancy/evolve/evolve-self-test.js';
import { EVOLVE_REGISTERED, WAVE, roundRunIdOf } from '../../src/scripts/expectancy/evolve/evolve-spec.js';
import { ROUND_QUEUES } from '../../src/scripts/expectancy/evolve/evolve-rounds.js';
import { mulberry32 } from '../../src/scripts/regime-diag/rng.js';
import { INC_ARM, THIN, roundOf } from '../fixtures/condition-gate/fixtures.js';
import { COINS, FX, coinOf, cleanup, gitAt, HEAD, passDeps, skOf, world, type World } from '../fixtures/condition-evolve/world.js';

const ROOT = join(__dirname, '..', '..');
const DAY = 86_400_000;
const FX_SLIP = FX.slip;
const NOW = Date.UTC(2026, 11, 15);
const OPTS: DiagOpts = {
  alpha: 0.05, B: 400, seed: 99, minNEff: 50, minDays: 20, degradeDays: 182, windowEndMs: T_DIAG_END_MS, nowMs: NOW,
  floors: FLOORS.filter((f) => f !== ST_PARENT.dials.floor), labels: REGIME_LABELS,
};
const W = { days: 300, perDay: 20, m: 2, lo: { conf: 55, p: 0.3 }, hi: { conf: 75, p: 0.3 }, pRandom: 0.3, seed: 1 };
const FAILING_BY_INPUT = { ...W, lo: { conf: 55, p: 0.15 }, hi: { conf: 75, p: 0.45 }, seed: 7 };
const BY_SIDE = { ...W, lo: { conf: 55, p: 0.15 }, hi: { conf: 75, p: 0.15 }, pRandom: 0.45 };
const BY_BRACKET = { ...W, lo: { conf: 55, p: 0.2 }, hi: { conf: 75, p: 0.2 }, pRandom: 0.2, seed: 3 };
const STABLE = { ...W, lo: { conf: 55, p: 0.45 }, hi: { conf: 75, p: 0.45 }, pRandom: 0.45 };
const one = (parent: Condition, o: Partial<Dials>): Condition => conditionOf(parent.scope, { ...parent.dials, ...o }, 'challenger', parent.id);
const cellOfInc = (inc: Condition): GateCell => ({ venue: inc.scope.venue, tf: inc.scope.tf, servedSide: inc.scope.servedSide, bracket: inc.bracket.id, incumbent: inc });

let prior: Record<string, string | undefined> = {};
beforeAll(() => { prior = applyServedFlags(); });
afterAll(() => { applyServedFlags(process.env, Object.fromEntries(Object.keys(SERVED_FLAGS).map((k) => [k, prior[k] ?? null]))); });

// ══ the registration ═══════════════════════════════════════════════════════════════════════════════════════════════
describe('EVOLVE_REGISTERED: the registration\'s constants, and the gate\'s it borrows', () => {
  it('α 0.05 one-sided, 182 late days ending at T_DIAG_END, BINANCE only, at most the gate\'s 3, Holm families 1 / 4 / 4, the frame read by sha', () => {
    expect(EVOLVE_REGISTERED.alpha).toBe(0.05);
    expect(EVOLVE_REGISTERED.degradeDays).toBe(182);
    expect(EVOLVE_REGISTERED.windowEndMs).toBe(T_DIAG_END_MS);
    expect(EVOLVE_REGISTERED.fitVenue).toBe(GATE_REGISTERED.fitVenue);
    expect(EVOLVE_REGISTERED.fitVenue).toBe('BINANCE');
    expect(EVOLVE_REGISTERED.maxQueued).toBe(GATE_REGISTERED.maxChallengers);
    expect(EVOLVE_REGISTERED.maxQueued).toBe(3);
    expect(EVOLVE_REGISTERED.families).toEqual({ side: 1, input: 4, regime: 4 });
    expect(EVOLVE_REGISTERED.frameRead.sha256).toBe('8ac83abd7da05c8996d8f1718f78a686bc5c3e149bf1d7244c300bea9f767b9c');
    expect(EVOLVE_REGISTERED.frameRead.file).toBe('BINANCE-reg-1/registry-bench/bench-BINANCE.json');
    expect(Object.isFrozen(EVOLVE_REGISTERED)).toBe(true);
  });

  it('the registration file states each constant and binds the frame read by its sha', () => {
    const md = readFileSync(join(ROOT, EVOLVE_REGISTERED.path), 'utf8');
    expect(md).toContain(EVOLVE_REGISTERED.frameRead.sha256);
    expect(md).toContain('`bench-BINANCE.json` of run BINANCE-reg-1');
    expect(md.match(/^FIT_VENUE:.*$/gm)).toEqual([expect.stringMatching(/^FIT_VENUE: BINANCE · from 2020-01-01 .* · check: BYBIT$/)]);
    expect(md).toMatch(/^EXPECTANCY_STUDY: /m);
    expect(md).toMatch(new RegExp(`^BASELINE: same-bracket random entry · match: coin, venue, entry day, side mix, bracket · seed: ${REGISTERED.seed} · m: ${REGISTERED.m}$`, 'm'));
    expect(md).toContain(`from ${new Date(CORPUS_FROM_MS).toISOString().slice(0, 10)} (bench-spec.ts CORPUS_FROM_MS`);
    expect(md).toContain(`T_DIAG_END ${new Date(T_DIAG_END_MS).toISOString().slice(0, 16)}Z`);
    expect(md).toContain('EVOLVE_ROUND_VERDICT');
    expect(md).toMatch(/one-sided α 0\.05/);
    expect(md).toMatch(/182 UTC days/);
  });

  it('the round run id is zero-padded, so a later round sorts after an earlier one (the gate orders by first_run_id)', () => {
    expect(roundRunIdOf(1)).toBe('evolve-r0001');
    expect(roundRunIdOf(10) > roundRunIdOf(9)).toBe(true);
    expect(roundRunIdOf(100) > roundRunIdOf(99)).toBe(true);
    for (const bad of [0, -1, 1.5, 10_000]) expect(() => roundRunIdOf(bad)).toThrow();
  });
});

// ══ design item 1: the frame ══════════════════════════════════════════════════════════════════════════════════════
const frameRow = (tf: string, side: 'long' | 'short', bracket: string, lbE: number | null, e: number | null, o: Partial<FrameRow> = {}): FrameRow => {
  const c = incumbentOf('BINANCE', tf, side, bracket);
  return { conditionId: c.id, venue: 'BINANCE', tf, servedSide: side, sideRule: 'follow', shape: c.bracket.shape, holdH: c.bracket.holdH, regime: 'any', floor: c.dials.floor, origin: 'incumbent', status: 'READ', e, lbE, ...o };
};
const perms = <T>(xs: readonly T[]): T[][] => (xs.length <= 1 ? [[...xs]] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));

describe('design item 1: a gate cell\'s incumbent is the frame bracket\'s — highest LB(E), then E, then BRACKET_MENU', () => {
  it('the highest LB(E) among READ rows wins', () => {
    const r = cellIncumbentOf([frameRow('1h', 'long', 'S2@4h', 0.1, 0.5), frameRow('1h', 'long', 'S5@8h', 0.2, 0.3)], 'BINANCE');
    expect(r.refuse).toBeNull();
    expect(r.cells.map((c) => c.bracket)).toEqual(['S5@8h']);
    expect(r.cells[0].incumbent.id).toBe(incumbentOf('BINANCE', '1h', 'long', 'S5@8h').id);
  });

  it('a tie on LB(E) goes to point E, a tie on both to BRACKET_MENU order — whatever the row order (mutant: the tie broken by input order)', () => {
    const rows = [frameRow('1h', 'short', 'S5@8h', 0.1, 0.2), frameRow('1h', 'short', 'S2@24h', 0.1, 0.2), frameRow('1h', 'short', 'S2@4h', 0.1, 0.1)];
    expect(BRACKET_MENU.findIndex((b) => b.id === 'S2@24h')).toBeLessThan(BRACKET_MENU.findIndex((b) => b.id === 'S5@8h'));
    for (const p of perms(rows)) expect(cellIncumbentOf(p, 'BINANCE').cells.map((c) => c.bracket)).toEqual(['S2@24h']);
    const byE = [frameRow('1h', 'short', 'S5@8h', 0.1, 0.3), frameRow('1h', 'short', 'S2@24h', 0.1, 0.2)];
    for (const p of perms(byE)) expect(cellIncumbentOf(p, 'BINANCE').cells.map((c) => c.bracket)).toEqual(['S5@8h']);
  });

  it('only READ incumbent rows of the venue count; a (tf, side) with none has no cell; cells come in DECISION_GRID order, long before short', () => {
    const rows = [
      frameRow('4h', 'short', 'S2@4h', 0.1, 0.1), frameRow('1h', 'long', 'S2@4h', 0.9, 0.9, { status: 'INDETERMINATE' }),
      frameRow('1h', 'short', 'S2@4h', 0.1, 0.1), frameRow('4h', 'long', 'S2@4h', 0.1, 0.1),
      { ...frameRow('1h', 'long', 'S2@8h', 0.9, 0.9), venue: 'BYBIT' }, frameRow('1h', 'long', 'S3@8h', 0.9, 0.9, { origin: 'challenger' }),
    ];
    const r = cellIncumbentOf(rows, 'BINANCE');
    expect(r.cells.map((c) => `${c.tf}|${c.servedSide}`)).toEqual(['1h|short', '4h|long', '4h|short']);
    const order = DECISION_GRID.map((g) => g.tf);
    expect(order.indexOf('1h')).toBeLessThan(order.indexOf('4h'));
  });

  it('a READ row that is not the incumbent its dials name, or carries no finite LB(E), refuses by name', () => {
    expect(cellIncumbentOf([{ ...frameRow('1h', 'long', 'S2@4h', 0.1, 0.1), conditionId: 'f'.repeat(64) }], 'BINANCE').refuse).toMatch(/is not the incumbent/);
    expect(cellIncumbentOf([frameRow('1h', 'long', 'S2@4h', null, 0.1)], 'BINANCE').refuse).toMatch(/no finite LB\(E\)/);
  });
});

// ══ design item 2: the diagnoser ══════════════════════════════════════════════════════════════════════════════════
describe('design item 2: the diagnoser — state, three readings, attribution', () => {
  it('FAILING, the side not shown, the input shown: the attribution is the input, and the component is named', () => {
    const d = diagnose(ST_PARENT, synthWindow(FAILING_BY_INPUT), OPTS);
    expect(d.refuse).toBeNull();
    expect(d.state).toBe('FAILING');
    expect(d.e!.ub).toBeLessThan(0);
    expect(d.degrade!.ub).toBeGreaterThanOrEqual(0);
    const [payoff, input, regime] = d.readings;
    expect([payoff.name, input.name, regime.name]).toEqual(['payoff', 'input', 'regime']);
    expect(payoff.tests[0].holds).toBe(false);
    expect(payoff.holds).toBe('bracket');
    expect(input.tests.map((t) => t.id)).toEqual(['floor 57', 'floor 62', 'floor 67', 'floor 72']);
    expect(input.holds).toBe('input');
    expect(input.component).toBe('rsiScore');
    expect(d.attribution).toBe('input');
  });

  it('E − E_random below 0 on the same-bracket random arm: the attribution is the side, before the input', () => {
    const d = diagnose(ST_PARENT, synthWindow(BY_SIDE), OPTS);
    expect(d.state).toBe('FAILING');
    expect(d.readings[0].tests[0].bound!.ub).toBeLessThan(0);
    expect(d.attribution).toBe('side');
  });

  it('only E below 0: the bracket and fees, the last in the attribution order', () => {
    const d = diagnose(ST_PARENT, synthWindow(BY_BRACKET), OPTS);
    expect(['DEGRADING', 'FAILING']).toContain(d.state);
    expect(d.readings[0].holds).toBe('bracket');
    expect(d.readings[1].holds).toBeNull();
    expect(d.readings[2].holds).toBeNull();
    expect(d.attribution).toBe('bracket');
  });

  it('DEGRADING carries its bound: UB(ΔE_late − ΔE_early) < 0 at one-sided α 0.05, resampled inside each part', () => {
    const d = diagnose(ST_PARENT, synthWindow({ ...W, shift: { lastDays: 182, dp: 0.25 } }), OPTS);
    expect(d.state).toBe('DEGRADING');
    expect(d.degrade).not.toBeNull();
    expect(d.degrade!.alpha).toBe(0.05);
    expect(Number.isFinite(d.degrade!.ub)).toBe(true);
    expect(d.degrade!.ub).toBeLessThan(0);
    expect(d.degrade!.lb).toBeLessThanOrEqual(d.degrade!.point);
    expect(d.reason).toMatch(/^UB\(ΔE_late − ΔE_early\) -?\d+\.\d{4} < 0 at one-sided α 0\.05$/);
  });

  it('a fall in the point change whose bound reaches 0 is NOT degrading (mutant: DEGRADING without its bound)', () => {
    const d = diagnose(ST_PARENT, synthWindow({ ...STABLE, shift: { lastDays: 182, dp: 0.02 } }), OPTS);
    expect(d.degrade!.point).toBeLessThan(0);
    expect(d.degrade!.ub).toBeGreaterThanOrEqual(0);
    expect(d.state).toBe('STABLE');
    expect(d.readings).toEqual([]);
    expect(d.attribution).toBeNull();
  });

  it('STABLE reads nothing further; UNDERPOWERED is checked first and names its part', () => {
    const s = diagnose(ST_PARENT, synthWindow(STABLE), OPTS);
    expect([s.state, s.readings.length, s.attribution]).toEqual(['STABLE', 0, null]);
    const u = diagnose(ST_PARENT, synthWindow({ ...FAILING_BY_INPUT, days: 190 }), OPTS);
    expect(u.state).toBe('UNDERPOWERED');
    expect(u.reason).toMatch(/^the days before the last 182: 8 UTC day\(s\) < 20/);
    expect([u.degrade, u.e, u.readings]).toEqual([null, null, []]);
  });

  it('the regime reading is SEALED on a window holding a row from 2026-11-01 while the clock is before 2027-06-16 (mutant: a sealed regime reading read)', () => {
    const endMs = Date.UTC(2026, 11, 1);
    const data = synthWindow({ ...FAILING_BY_INPUT, endMs });
    const o = { ...OPTS, windowEndMs: endMs };
    for (const nowMs of [LIVE_SEAL_UNTIL_MS + DAY, REGIME_SEAL_UNTIL_MS - 1]) {
      const d = diagnose(ST_PARENT, data, { ...o, nowMs });
      const regime = d.readings[2];
      expect(regime.status).toBe('SEALED');
      expect(regime.holds).toBeNull();
      expect(regime.tests.every((t) => t.status === 'SEALED' && t.bound === null && !t.holds)).toBe(true);
      expect(regime.reason).toMatch(/2026-11-01 waits for 2027-06-16/);
    }
    const open = diagnose(ST_PARENT, data, { ...o, nowMs: REGIME_SEAL_UNTIL_MS });
    expect(open.readings[2].status).toBe('READ');
    // and on bench rows (before 2026-11-01) it is READ at today's clock
    expect(diagnose(ST_PARENT, synthWindow(FAILING_BY_INPUT), OPTS).readings[2].status).toBe('READ');
  });

  it('a subset\'s null is its stratum stream\'s first m·n_sub draws; the complement takes the rest', () => {
    // every day: one lo call then one hi call, m = 1; the stream's first draw is a target (+2), its second a stop (−1)
    const data = synthWindow({ ...W, perDay: 2, m: 1, pRandom: 0, lo: { conf: 55, p: 0.2 }, hi: { conf: 75, p: 0.2 } });
    for (const r of data.strata.random) { r[0] = 2; r[1] = -1; }
    const d = diagnose(ST_PARENT, data, { ...OPTS, minNEff: 1 });
    const t = d.readings[1].tests[0];
    expect(t.status).toBe('READ');
    // ΔE_hi − ΔE_lo = (E_hi − 2) − (E_lo + 1): about −3 with the prefix rule, about +3 were it reversed
    expect(t.bound!.point).toBeLessThan(-2);
  });

  it('refuses a window that reads past the bench end, or whose random arm is not m per record', () => {
    const late = synthWindow(FAILING_BY_INPUT);
    late.lastMs = T_DIAG_END_MS + 1;
    expect(diagnose(ST_PARENT, late, OPTS).refuse).toMatch(/after the bench window's end/);
    const short = synthWindow(FAILING_BY_INPUT);
    short.strata.random[0].pop();
    expect(diagnose(ST_PARENT, short, OPTS).refuse).toMatch(/draws for \d+ arm-0 records at m 2/);
  });

  it('review-1 F2: a split with no arm-0 record on one side is UNDEFINED — not a test, out of its Holm family; an UNREADABLE test stays in it', () => {
    // every call at confidence 64 or 75 (the short cells' shape on T16's skeleton): nothing below 57 or 62
    const data = synthWindow({ ...FAILING_BY_INPUT, lo: { conf: 64, p: 0.15 }, hi: { conf: 75, p: 0.45 } });
    data.calls.label.forEach((l, i) => { if (l === 3) data.calls.label[i] = 1; });
    const d = diagnose(ST_PARENT, data, OPTS);
    expect(['DEGRADING', 'FAILING']).toContain(d.state);
    const input = d.readings[1], byId = new Map(input.tests.map((t) => [t.id, t]));
    for (const f of [57, 62]) {
      const t = byId.get(`floor ${f}`)!;
      expect([t.status, t.bound, t.holmAlpha, t.holds]).toEqual(['UNDEFINED', null, null, false]);
      expect(t.reason).toMatch(/no arm-0 record: the split is undefined on this window/);
    }
    for (const f of [67, 72]) expect(byId.get(`floor ${f}`)!.status).toBe('READ');
    expect(Math.min(...input.tests.filter((t) => t.holmAlpha !== null).map((t) => t.holmAlpha!))).toBe(OPTS.alpha / 2);
    expect(input.reason).toMatch(/ of 2 test\(s\) hold under Holm at α 0\.05 \(2 UNDEFINED, out of the family\)$/);
    // a label no call carries is UNDEFINED too; the regime family is the other three
    const regime = d.readings[2];
    expect(regime.tests.map((t) => t.status)).toEqual(['READ', 'READ', 'READ', 'UNDEFINED']);
    expect(Math.min(...regime.tests.filter((t) => t.holmAlpha !== null).map((t) => t.holmAlpha!))).toBe(OPTS.alpha / 3);
    // a side that holds records but scores none (every one `both`) is UNREADABLE and stays in the family
    const both = synthWindow({ ...FAILING_BY_INPUT, lo: { conf: 64, p: 0.15 }, hi: { conf: 75, p: 0.45 } });
    both.calls.v.forEach((_, i) => { if (both.calls.conf[i] >= 72) both.calls.v[i] = NaN; });
    const t2 = new Map(diagnose(ST_PARENT, both, OPTS).readings[1].tests.map((t) => [t.id, t]));
    expect(t2.get('floor 72')!.status).toBe('UNREADABLE');
    expect(t2.get('floor 67')!.status).toBe('UNREADABLE');
    expect(t2.get('floor 57')!.status).toBe('UNDEFINED');
    expect([t2.get('floor 67')!.holmAlpha, t2.get('floor 72')!.holmAlpha]).toEqual([OPTS.alpha / 2, OPTS.alpha / 2]);
  });

  it('review-1 F3: a window whose random arm has the cell\'s distribution in every stratum gives ΔE exactly 0 and UB(ΔE) ≥ 0 (T1\'s distributionMean, strata in key order)', () => {
    const data = equalWindow(), d = diagnose(ST_PARENT, data, OPTS);
    expect(d.refuse).toBeNull();
    expect(d.state).toBe('FAILING');
    expect(d.degrade!.point).toBe(0);
    const side = d.readings[0].tests[0];
    expect(side.bound!.point).toBe(0);
    expect(side.bound!.ub).toBeGreaterThanOrEqual(0);
    expect(side.holds).toBe(false);
    // the strata in another creation order (five coins a day, listed the other way round) give the same diagnosis, bit for
    // bit: a day's sum over three or more strata depends on their order, so only the key order makes it one value
    expect(canonicalJson(diagnose(ST_PARENT, equalWindow(true), OPTS))).toBe(canonicalJson(d));
  });

  it('the same window gives the same diagnosis whatever the order of its calls (sums in stratum-key order, values sorted)', () => {
    const a = synthWindow(FAILING_BY_INPUT), b = synthWindow(FAILING_BY_INPUT);
    const n = b.calls.v.length, idx = Array.from({ length: n }, (_, i) => n - 1 - i);
    for (const k of ['stratum', 'v', 'conf', 'label', 'mask'] as const) b.calls[k] = idx.map((i) => a.calls[k][i]);
    expect(canonicalJson(diagnose(ST_PARENT, b, OPTS))).toBe(canonicalJson(diagnose(ST_PARENT, a, OPTS)));
  });
});

/** A window whose random arm in every stratum is the stratum's own cell values, each m times, shuffled — equal
 *  distributions with values whose sums round differently by count (review-1 F3). `flip` lists the coins the other way. */
function equalWindow(flip = false): DiagData {
  const VALS = [1.37, -0.83, 0.111, -0.4567], P = [0.2, 0.6, 0.8, 1], m = 9, ALL = ['AAA', 'GGG', 'MMM', 'TTT', 'ZZZ'];
  const coins = flip ? [...ALL].reverse() : ALL;
  const rnd = mulberry32(31), endDay = Math.floor(T_DIAG_END_MS / DAY);
  const data: DiagData = { calls: { stratum: [], v: [], conf: [], label: [], mask: [] }, strata: { key: [], day: [], random: [] }, m, lastMs: T_DIAG_END_MS - DAY, lastRowMs: T_DIAG_END_MS - DAY };
  const per = new Map<string, { vs: number[]; draws: number[] }>();
  for (let day = endDay - 299; day <= endDay; day++) for (const [ci, coin] of ALL.entries()) {
    const vs: number[] = [];
    for (let i = 0; i < 4 + 3 * ci; i++) { const u = rnd(); vs.push(VALS[P.findIndex((p) => u < p)]); }
    const draws = vs.flatMap((v) => Array.from({ length: m }, () => v));
    for (let i = draws.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [draws[i], draws[j]] = [draws[j], draws[i]]; }
    per.set(JSON.stringify([day, 'BINANCE', coin, 'long']), { vs, draws });
  }
  for (let day = endDay - 299; day <= endDay; day++) for (const coin of coins) {
    const key = JSON.stringify([day, 'BINANCE', coin, 'long']), { vs, draws } = per.get(key)!, s = data.strata.key.length;
    data.strata.key.push(key); data.strata.day.push(day);
    data.strata.random.push([...draws]);
    vs.forEach((v, i) => { data.calls.stratum.push(s); data.calls.v.push(v); data.calls.conf.push(55 + 5 * (i % 5)); data.calls.label.push(i % 4); data.calls.mask.push(1 << (i % 3)); });
  }
  return data;
}

// ══ design item 3: the generator ══════════════════════════════════════════════════════════════════════════════════
describe('design item 3: proposals are one dial from the serving condition, from the attributed dial only', () => {
  it('side → the fade challenger; input → each other FLOORS value; each exactly one DIAL_ORDER key from its parent (mutant: a two-dial challenger)', () => {
    const s = proposalsOf(ST_PARENT, 'side');
    expect(s.queueable.map((p) => [p.dial, p.value])).toEqual([['sideRule', 'fade']]);
    const f = proposalsOf(ST_PARENT, 'input');
    expect(f.queueable.map((p) => p.value)).toEqual(FLOORS.filter((x) => x !== ST_PARENT.dials.floor));
    for (const p of [...s.queueable, ...f.queueable]) {
      expect(dialsDiffering(p.c, ST_PARENT)).toEqual([p.dial]);
      expect([p.c.origin, p.c.parentId, p.c.scope]).toEqual(['challenger', ST_PARENT.id, ST_PARENT.scope]);
    }
    expect([s.held, f.held]).toEqual([[], []]);
  });

  it('regime and bracket attributions are HELD with their reasons, never queueable (mutant: a regime or bracket challenger queued)', () => {
    expect(proposalsOf(ST_PARENT, 'regime')).toEqual({ queueable: [], held: [{ dial: 'regime', reason: HELD_REASON.regime }] });
    expect(proposalsOf(ST_PARENT, 'bracket')).toEqual({ queueable: [], held: [{ dial: 'shape, holdH', reason: HELD_REASON.bracket }] });
    expect(proposalsOf(ST_PARENT, null)).toEqual({ queueable: [], held: [] });
    expect(HELD_REASON.regime).toMatch(/sealed until 2027-06-16.*no served label/);
    expect(HELD_REASON.bracket).toMatch(/return a bracket to callers/);
  });
});

/** A round of cells built from incumbents, each FAILING by the input, its lowest other floor clearing at `lb`. */
function cellsAt(specs: Array<{ inc: Condition; lb: number }>): RoundCellIn[] {
  return specs.map(({ inc, lb }) => {
    const fl = proposalsOf(inc, 'input').queueable;
    const ps: PreScore[] = fl.map((p, i) => ({
      conditionId: p.c.id, status: 'READ', reason: 'r', lbDeltaE: i === 0 ? lb : lb - 1, deltaE: 0.3, e: 0.3, records: 100,
      armE: 0.3, parentE: -0.1, firstDay: 1, lastDay: 2, lastMs: T_DIAG_END_MS,
    }));
    return { cell: cellOfInc(inc), data: synthWindow(FAILING_BY_INPUT), prescores: ps };
  });
}
const INC4 = [incumbentOf('BINANCE', '1h', 'long', 'S2@4h'), incumbentOf('BINANCE', '1h', 'short', 'S2@24h'), incumbentOf('BINANCE', '4h', 'long', 'S5@8h'), incumbentOf('BINANCE', '4h', 'short', 'S3@24h')];
const run = (cells: RoundCellIn[], pending: string[] = [], o: Partial<RoundIn> = {}): RoundResult => evolveRound({ round: 1, nowMs: NOW, cells, pending, ...o }, ST_OPTS);

describe('design item 3: screen, rank, at most one per cell, at most three a round', () => {
  it('the self-test round: the lowest other floor clears and is QUEUED; below-parent E, not READ and second-in-cell are SCREENED_OUT, by name', () => {
    const r = run(stRounds(NOW)[0].input.cells);
    expect(r.verdict).toBe('RECORDED');
    const fl = proposalsOf(ST_PARENT, 'input').queueable;
    expect(r.queue.map((q) => q.conditionId)).toEqual([fl[0].c.id]);
    expect(r.queue[0]).toEqual({
      conditionId: fl[0].c.id, parentId: ST_PARENT.id, venue: 'BINANCE', tf: '1h', servedSide: 'long', bracket: 'S2@4h', dial: 'floor', sideRule: 'follow', regime: 'any', floor: fl[0].c.dials.floor,
    });
    const c = r.cells[0].candidates;
    expect(c.map((x) => x.disposition)).toEqual(['QUEUED', 'SCREENED_OUT', 'SCREENED_OUT', 'SCREENED_OUT']);
    expect(c[1].reason).toMatch(/not above its parent's .* \(the gate's R5 comparison\)/);
    expect(c[2].reason).toMatch(/^not READ on the bench .*T4's floors are not met$/);
    expect(c[3].reason).toMatch(/^ranked out in its cell: at most one challenger per cell/);
    expect(r.runId).toBe('evolve-r0001');
  });

  it('a pre-score for anything the attribution did not propose — a regime, a bracket, a two-dial challenger — is never queued', () => {
    const cells = stRounds(NOW)[0].input.cells;
    const bait = [one(ST_PARENT, { regime: 'TRENDING_UP' }), one(ST_PARENT, { holdH: 8 }), one(ST_PARENT, { floor: 57, sideRule: 'fade' }), one(ST_PARENT, { sideRule: 'fade' })];
    const ps = [...cells[0].prescores, ...bait.map((c) => ({ ...cells[0].prescores[0], conditionId: c.id, lbDeltaE: 99 }))];
    const r = run([{ ...cells[0], prescores: ps }]);
    expect(r.queue.map((q) => q.conditionId)).toEqual([proposalsOf(ST_PARENT, 'input').queueable[0].c.id]);
    const seen = new Set(r.cells.flatMap((x) => x.candidates.map((c) => c.conditionId)));
    for (const b of bait) expect(seen.has(b.id)).toBe(false);
  });

  it('a regime or bracket attribution queues nothing and the round says why (HELD)', () => {
    const r = run([{ cell: cellOfInc(ST_PARENT), data: synthWindow(BY_BRACKET), prescores: [] }]);
    expect(r.queue).toEqual([]);
    expect(r.cells[0].candidates).toEqual([{ conditionId: null, dial: 'shape, holdH', value: null, disposition: 'HELD', reason: HELD_REASON.bracket, prescore: null }]);
    expect(r.reason).toBe('every attributed dial is HELD (shape, holdH)');
  });

  it('four cells clearing: the top three by LB(ΔE) are queued, the fourth is SCREENED_OUT by name; pending challengers take their room (mutant: a fourth challenger queued)', () => {
    const r = run(cellsAt(INC4.map((inc, i) => ({ inc, lb: 0.4 - 0.1 * i }))));
    expect(r.queue.map((q) => q.parentId)).toEqual(INC4.slice(0, 3).map((c) => c.id));
    const fourth = r.cells.find((c) => c.incumbentId === INC4[3].id)!.candidates[0];
    expect([fourth.disposition, fourth.reason]).toEqual(['SCREENED_OUT', 'ranked out of the round: it queues at most 3 minus 0 pending']);
    expect(r.queue.length).toBe(EVOLVE_REGISTERED.maxQueued);
    const p = run(cellsAt(INC4.map((inc, i) => ({ inc, lb: 0.4 - 0.1 * i }))), ['x'.repeat(64)]);
    expect(p.queue.length).toBe(2);
    expect(run(cellsAt(INC4.map((inc) => ({ inc, lb: 0.2 }))), ['a', 'b', 'c', 'd']).verdict).toBe('INDETERMINATE');
  });

  it('the queue and the record do not depend on the order of cells or pre-scores; equal LB(ΔE) ties by condition_id (mutant: queue order from input order)', () => {
    const cells = cellsAt(INC4.map((inc) => ({ inc, lb: 0.3 })));
    const a = run(cells);
    const shuffled = [cells[2], cells[0], cells[3], cells[1]].map((c) => ({ ...c, prescores: [...c.prescores].reverse() }));
    expect(canonicalJson(run(shuffled))).toBe(canonicalJson(a));
    expect(canonicalJson(run([...cells].reverse()))).toBe(canonicalJson(a));
    const ids = a.queue.map((q) => q.conditionId);
    expect(ids).toEqual([...ids].sort());
    const all = cells.map((c) => c.prescores[0].conditionId).sort();
    expect(ids).toEqual(all.slice(0, 3));
  });

  it('a window or a pre-score reading past T_DIAG_END refuses the round: nothing queued (mutant: a live row reaching the generator)', () => {
    const ok = cellsAt([{ inc: ST_PARENT, lb: 0.3 }]);
    const liveScore = [{ ...ok[0], prescores: ok[0].prescores.map((p, i) => (i === 3 ? { ...p, lastMs: T_DIAG_END_MS + 60_000 } : p)) }];
    const a = run(liveScore);
    expect([a.verdict, a.queue, a.cells]).toEqual(['INDETERMINATE', [], []]);
    expect(a.reason).toMatch(/reached the generator: it reads bench history only/);
    const liveRow = [{ ...ok[0], data: { ...ok[0].data, lastMs: Date.UTC(2026, 11, 6) } }];
    expect(run(liveRow).verdict).toBe('INDETERMINATE');
    expect(run(liveRow).queue).toEqual([]);
  });

  it('BINANCE cells only; one cell once; its serving condition must be its incumbent', () => {
    const by = incumbentOf('BYBIT', '1h', 'long', 'S2@4h');
    expect(run(cellsAt([{ inc: by, lb: 0.3 }])).reason).toMatch(/BINANCE cells only/);
    const c = cellsAt([{ inc: ST_PARENT, lb: 0.3 }]);
    expect(run([...c, ...c]).reason).toMatch(/twice/);
    expect(run([{ ...c[0], cell: { ...c[0].cell, incumbent: one(ST_PARENT, { floor: 57 }) } }]).reason).toMatch(/is not an incumbent of the cell/);
  });
});

// ══ design item 5: the token and its self-test ════════════════════════════════════════════════════════════════════
describe('design item 5: EVOLVE_ROUND_VERDICT=RECORDED|INDETERMINATE and its two-way self-test', () => {
  it('RECORDED with 0 queued names why; RECORDED with 0 queued and no reason is INDETERMINATE (mutant: RECORDED on an empty round with no reason)', () => {
    const r = run([{ cell: cellOfInc(ST_PARENT), data: synthWindow(STABLE), prescores: [] }]);
    expect([r.verdict, r.queue.length]).toEqual(['RECORDED', 0]);
    expect(r.reason).toBe('no cell is DEGRADING or FAILING (STABLE 1)');
    expect(evolveTokenOf(r)).toEqual({ line: 'EVOLVE_ROUND_VERDICT=RECORDED — round=1 cells=1 queued=0: no cell is DEGRADING or FAILING (STABLE 1)', code: 0 });
    for (const reason of ['', '   ']) expect(evolveTokenOf({ ...r, reason })).toEqual({ line: 'EVOLVE_ROUND_VERDICT=INDETERMINATE — RECORDED with 0 queued names no reason', code: 3 });
    expect(run([]).reason).toBe('no gate cell: the frame has no READ incumbent');
  });

  it('a queue is named in the line; INDETERMINATE exits 3', () => {
    expect(evolveTokenOf(run(stRounds(NOW)[0].input.cells))).toEqual({ line: 'EVOLVE_ROUND_VERDICT=RECORDED — round=1 cells=1 queued=1 (1h|long floor)', code: 0 });
    expect(evolveTokenOf({ verdict: 'INDETERMINATE', reason: 'x', round: 1, cells: [], queue: [] })).toEqual({ line: 'EVOLVE_ROUND_VERDICT=INDETERMINATE — x', code: 3 });
  });

  it('review-1 F1: a round refuses INDETERMINATE (exit 3) without node --expose-gc, before reading anything — the lean eval\'s memory fit counts on its collections', () => {
    const args = ['round', '--round', '1', '--frame', '/nonexistent/frame.json', '--skeleton-run', '/nonexistent/run', '--out', '/nonexistent/out'];
    const lines: string[] = [];
    expect(evolveMain(args, (l) => lines.push(l), undefined)).toBe(3);
    expect(lines).toEqual(['EVOLVE_ROUND_VERDICT=INDETERMINATE — a round needs node --expose-gc (NODE_OPTIONS or the node command line): the lean eval\'s memory fit counts on its collections (bench-pass.ts leanEvalRefusal)']);
    const with_: string[] = [];
    expect(evolveMain(['round', '--round', '1'], (l) => with_.push(l), () => undefined)).toBe(3);
    expect(with_[0]).toMatch(/--frame FILE, --skeleton-run DIR and --out DIR are required/);
  });

  it('the self-test passes on the real logic, every line PASS', () => {
    const t = evolveSelfTest();
    expect(t.lines.every((l) => l.startsWith('PASS'))).toBe(true);
    expect(t.lines.length).toBe(5);
    expect(t.ok).toBe(true);
  });

  it('the self-test FAILS when its logic is broken: a token that always records, a round that ignores the bench end, a round that queues the unscreened', () => {
    expect(evolveSelfTest({ tokenOf: () => ({ line: 'EVOLVE_ROUND_VERDICT=RECORDED — round=1 cells=1 queued=1 (1h|long floor)', code: 0 }) }).ok).toBe(false);
    expect(evolveSelfTest({ round: (i, o) => evolveRound(i, { ...o, E: { ...o.E, windowEndMs: Number.MAX_SAFE_INTEGER } }) }).ok).toBe(false);
    expect(evolveSelfTest({ round: (i, o) => ({ ...evolveRound(i, o), queue: [] }) }).ok).toBe(false);
    expect(evolveSelfTest({ tokenOf: (r) => (r.queue.length === 0 && !r.reason ? { line: 'EVOLVE_ROUND_VERDICT=RECORDED — x', code: 0 } : evolveTokenOf(r)) }).ok).toBe(false);
  });
});

// ══ AC1.2: through aoe_conditions, readChallengers and the gate ═══════════════════════════════════════════════════
const UP = readFileSync(join(ROOT, 'migrations', '060_aoe_condition_registry.sql'), 'utf8');
const dbOf = (pg: PGlite): Db => ({ query: async <T>(sql: string, params: readonly unknown[]) => (await pg.query(sql, [...params])).rows as T[] });
const queueOfRound = (r: RoundResult): RoundQueue => ({
  round: r.round, runId: r.runId, queue: r.queue,
  frame: r.cells.map((c) => ({ venue: c.venue, tf: c.tf, servedSide: c.servedSide as 'long' | 'short', bracket: c.bracket, incumbentId: c.incumbentId })),
});

describe('AC1.2: a queued challenger is inserted with its parent, rebuilt by readChallengers, and passes the gate\'s R1', () => {
  const r = run(stRounds(NOW)[0].input.cells);
  const q = queueOfRound(r);

  it('the plan: the distinct parents first (as the nightly builds them), then the challengers; every id rebuilt from its dials', () => {
    const p = queuePlanOf(q);
    expect(p.refuse).toBeNull();
    expect(p.plan!.runId).toBe('evolve-r0001');
    expect(p.plan!.conditions.map((c) => [c.origin, c.id])).toEqual([['incumbent', ST_PARENT.id], ['challenger', q.queue[0].conditionId]]);
    expect(p.plan!.items).toEqual([]);
  });

  it('refuses a row two dials from its parent, a parent that is not the frame incumbent, a run id that is not the round\'s', () => {
    expect(queuePlanOf({ ...q, queue: [{ ...q.queue[0], sideRule: 'fade' }] }).refuse).toMatch(/hash/);
    const two = one(ST_PARENT, { floor: 57, sideRule: 'fade' });
    expect(queuePlanOf({ ...q, queue: [{ ...q.queue[0], conditionId: two.id, sideRule: 'fade' }] }).refuse).toMatch(/2 dial\(s\) from its parent/);
    expect(queuePlanOf({ ...q, frame: [{ ...q.frame[0], bracket: 'S2@8h' }] }).refuse).toMatch(/not the frame incumbent/);
    expect(queuePlanOf({ ...q, runId: 'evolve-r0002' }).refuse).toMatch(/is not evolve-r0001/);
  });

  it('on migration 060: rows exactly the queued and their parents, readChallengers rebuilds each, a rerun writes 0', async () => {
    const pg = await PGlite.create();
    try {
      await pg.exec(UP);
      const db = dbOf(pg), lines: string[] = [];
      expect(await queueInsert(db, q, (l) => lines.push(l))).toBe(0);
      expect(lines[0]).toBe('insert: 2 row(s) written of 2 (1 parent(s), then 1 challenger(s)); trades 0, scores 0');
      expect(lines.filter((l) => l.startsWith('check ')).map((l) => l.split(':')[0])).toEqual(['check rows', 'check rebuild', 'check rerun']);
      expect(lines.filter((l) => / PASS — /.test(l)).length).toBe(3);
      expect(lines[lines.length - 1]).toBe(`EVOLVE_QUEUE_VERDICT=QUEUED — round=1 run=evolve-r0001 challengers=1 parents=1 inserted=2`);
      const rows = (await pg.query<Record<string, unknown>>('SELECT * FROM aoe_conditions ORDER BY origin DESC')).rows;
      expect(rows.map((x) => [x.origin, x.first_run_id, x.parent_id])).toEqual([['incumbent', 'evolve-r0001', null], ['challenger', 'evolve-r0001', ST_PARENT.id]]);
      expect(rows[0].dials).toBe(canonicalDials(ST_PARENT.scope, ST_PARENT.dials));
      const again: string[] = [];
      expect(await queueInsert(db, q, (l) => again.push(l))).toBe(0);
      expect(again[again.length - 1]).toMatch(/inserted=0$/);
      const rebuilt = await readChallengers(db);
      expect(rebuilt.map((c) => c.id)).toEqual([q.queue[0].conditionId]);

      // the gate's R1: exactly one DIAL_ORDER key from the parent, same cell — judged, never REFUSED by R1
      expect(FX_INC.id).toBe(ST_PARENT.id);
      const ch = rebuilt[0];
      const g = gateRound(roundOf({
        conds: [[FX_INC, 'evolve-r0001'], [ch, 'evolve-r0001']], cells: [cellInOf(FX_INC, FX_INC.id, [ch.id])],
        trades: [...tradesFor(FX_INC, INC_ARM), ...tradesFor(ch, THIN)],
      }), FX_DEPS);
      const ds = g.decisions.filter((x) => x.conditionId === ch.id);
      expect(ds.length).toBe(1);
      expect(ds[0].rule === 'R1' && ds[0].kind === 'REFUSED').toBe(false);
      expect(g.verdict).not.toBe('INDETERMINATE');
    } finally { await pg.close(); }
  }, 60_000);
});

// ══ AC2: the recorded round, as code ═══════════════════════════════════════════════════════════════════════════════
/** sha256 of each recorded round's queue.json (aoe-1, both runs byte-equal; vault round record). */
const RECORDED_QUEUE_SHA: Readonly<Record<number, string>> = { 1: '4e0ba0a1a796c9b4480a1979a6f7e69593f79e8ee540f327eb5aa9d79be38f48' };

describe('AC2: ROUND_QUEUES holds each recorded round byte for byte, and CH3 can insert it as it stands', () => {
  it('round 1 is recorded; each entry is its queue.json byte for byte and passes queuePlanOf (parents = frame incumbents, each challenger one dial away)', () => {
    expect(ROUND_QUEUES.map((q) => q.round)).toEqual([1]);
    for (const q of ROUND_QUEUES) {
      expect(sha256Hex(`${canonicalJson({ wave: WAVE, round: q.round, runId: q.runId, frame: q.frame, queue: q.queue })}\n`)).toBe(RECORDED_QUEUE_SHA[q.round]);
      expect(q.runId).toBe(roundRunIdOf(q.round));
      expect(q.queue.length).toBeLessThanOrEqual(EVOLVE_REGISTERED.maxQueued);
      expect(new Set(q.frame.map((f) => f.venue))).toEqual(new Set([EVOLVE_REGISTERED.fitVenue]));
      expect(queuePlanOf(q).refuse).toBeNull();
    }
  });
});

// ══ the pass on a fixture bench world ═════════════════════════════════════════════════════════════════════════════
describe('the pass: T6\'s primitives on the bench, every frame incumbent equal to the frame\'s row before anything is ranked', () => {
  let w: World;
  let seen: RoundIn | undefined;
  let workAtRound: string[] = [];
  let lines1: string[] = [], lines2: string[] = [];
  beforeAll(async () => {
    w = await world();
    const d1 = passDeps(w, { round: (i, o) => { seen = i; workAtRound = readdirSync(join(w.root, 'out1', 'work')); return evolveRound(i, o); } }), d2 = passDeps(w);
    expect(evolvePass({ round: 1, frame: w.frame, skeletonRun: w.run, out: join(w.root, 'out1'), pending: [] }, d1).code).toBe(0);
    expect(evolvePass({ round: 1, frame: w.frame, skeletonRun: w.run, out: join(w.root, 'out2'), pending: [] }, d2).code).toBe(0);
    lines1 = d1.lines; lines2 = d2.lines;
  }, 300_000);
  afterAll(() => cleanup(w));

  it('review-1 F1: every condition\'s record file is dropped once it is scored — none is left when the round runs', () => {
    expect(seen).toBeDefined();
    expect(workAtRound.filter((f) => f.endsWith('.bin'))).toEqual([]);
  });

  it('review-1 F1: arm0Of streams a record file and holds arm 0 only — the same Trades as the whole-file path, at any chunk size; its lastMs covers both arms', () => {
    const inc = incumbentOf('BINANCE', '1h', 'short', 'S2@24h'), all: number[] = [];
    COINS.forEach((coin, ci) => {
      const sk = skOf(coin), ctx = coinCtx(coinOf(coin), sk, false), t = sk.tfs['1h'];
      const calls: RegistryCall[] = t.calls.map(([m, si, conf]) => ({ key: `${coin}|${m}`, m, side: SIDES[si], confidence: conf, regime: null }));
      for (const x of conditionRecsOfCoin(inc, calls, { c: ctx, coinIdx: ci, endMs: T_DIAG_END_MS, pool: (tf, m) => dayPool(ctx, tf, m, new Set(t.refused)) }, { m: w.R.m, seed: w.R.seed }).recs) all.push(x);
    });
    const recs = Float64Array.from(all), f = join(w.root, 'arm0.bin');
    writeFileSync(f, Buffer.from(recs.buffer));
    const want = tradesOfRecs(sortRecs(recs, recs.length / XREC > 0 ? Array.from({ length: recs.length / XREC }, (_, i) => String(i)) : []).recs, 0, inc, COINS, FX_SLIP).trades;
    let maxExit = -Infinity, n0 = 0;
    for (let i = 0; i < recs.length; i += XREC) { maxExit = Math.max(maxExit, recs[i + 7]); if (recs[i] === 0) n0++; }
    expect(want.length).toBeGreaterThan(0);
    for (const chunk of [1, 3, 1 << 16]) {
      const a = arm0Of(f, inc, COINS, FX_SLIP, chunk);
      expect(a.trades).toEqual(want);
      expect(a.lastMs).toBe(maxExit);
      expect(a.held).toBe(n0);
    }
    expect(n0).toBeLessThan(recs.length / XREC);
    expect(arm0Of(join(w.root, 'no-such.bin'), inc, COINS, FX_SLIP)).toEqual({ trades: [], lastMs: -Infinity, held: 0 });
  });

  it('review-1 F1: a skeleton file changed after its check refuses the round — the loop reads each coin\'s file again and holds one at a time', () => {
    const run3 = join(w.root, 'run-swapped');
    cpSync(w.run, run3, { recursive: true });
    const f = join(skeletonDir(run3), `${COINS[1]}.json`);
    const d = passDeps(w, { loadCoin: (_v, coin) => { if (coin === COINS[0]) writeFileSync(f, `${readFileSync(f, 'utf8')}\n`); return coinOf(coin); } });
    expect(evolvePass({ round: 1, frame: w.frame, skeletonRun: run3, out: join(w.root, 'out-swapped'), pending: [] }, d).code).toBe(3);
    expect(d.lines[d.lines.length - 1]).toMatch(new RegExp(`^EVOLVE_ROUND_VERDICT=INDETERMINATE — a thrown error: skeleton ${COINS[1]}\\.json: sha256 \\w+ ≠ \\w+ at its check`));
  });

  it('RECORDED; two runs byte-equal; the work dir removed; queue.json is figure-free', () => {
    expect(lines1[lines1.length - 1]).toMatch(/^EVOLVE_ROUND_VERDICT=RECORDED — round=1 cells=1 queued=/);
    expect(lines2).toEqual(lines1);
    for (const f of ['round.json', 'queue.json']) expect(readFileSync(join(w.root, 'out2', f), 'utf8')).toBe(readFileSync(join(w.root, 'out1', f), 'utf8'));
    expect(readdirSync(join(w.root, 'out1')).sort()).toEqual(['queue.json', 'round.json']);
    const q = JSON.parse(readFileSync(join(w.root, 'out1', 'queue.json'), 'utf8'));
    expect(Object.keys(q).sort()).toEqual(['frame', 'queue', 'round', 'runId', 'wave']);
    const numbers = JSON.stringify(q).match(/:-?\d+(\.\d+)?[,}]/g) ?? [];
    expect(numbers.every((n) => n === ':1,' || /:\d{2}[,}]/.test(n))).toBe(true);
    expect(q.frame).toEqual([{ venue: 'BINANCE', tf: '1h', servedSide: 'short', bracket: 'S2@24h', incumbentId: incumbentOf('BINANCE', '1h', 'short', 'S2@24h').id }]);
  });

  it('pre-scores every queueable challenger of the frame incumbent through the registry: fade, then the four other floors', () => {
    const inc = incumbentOf('BINANCE', '1h', 'short', 'S2@24h');
    expect(seen!.cells.length).toBe(1);
    const ids = [...proposalsOf(inc, 'side').queueable, ...proposalsOf(inc, 'input').queueable].map((p) => p.c.id);
    expect(seen!.cells[0].prescores.map((p) => p.conditionId)).toEqual(ids);
    for (const p of seen!.cells[0].prescores) expect(p.lastMs).toBeLessThanOrEqual(w.E.windowEndMs);
  });

  it('each floor pre-score: its arm-0 records are the parent\'s at confidence ≥ the floor, its E is netE of them, its parent\'s E netE of the parent\'s over the same UTC days', () => {
    const inc = incumbentOf('BINANCE', '1h', 'short', 'S2@24h');
    const recsOf = (c: Condition): { recs: Float64Array; keys: string[] } => {
      const all: number[] = [], keys: string[] = [];
      COINS.forEach((coin, ci) => {
        const sk = skOf(coin), ctx = coinCtx(coinOf(coin), sk, c.bracket.sigma), t = sk.tfs['1h'];
        const calls: RegistryCall[] = t.calls.map(([m, s, conf]) => ({ key: `${coin}|${m}`, m, side: SIDES[s], confidence: conf, regime: null }));
        const r = conditionRecsOfCoin(c, calls, { c: ctx, coinIdx: ci, endMs: T_DIAG_END_MS, pool: (tf, m) => dayPool(ctx, tf, m, new Set(t.refused)) }, { m: w.R.m, seed: w.R.seed });
        for (const x of r.recs) all.push(x);
        for (const k of r.keys) keys.push(k);
      });
      return sortRecs(Float64Array.from(all), keys);
    };
    const confOf = new Map(COINS.flatMap((coin) => skOf(coin).tfs['1h'].calls.map(([m, , conf]) => [`${coin}|${m}`, conf] as const)));
    const p = recsOf(inc), pa = tradesOfRecs(p.recs, 0, inc, COINS, w.R.slippagePct.BINANCE);
    const dayOf = (ms: number): number => Math.floor(ms / DAY);
    for (const f of FLOORS.filter((x) => x !== inc.dials.floor)) {
      const c = one(inc, { floor: f }), ps = seen!.cells[0].prescores.find((x) => x.conditionId === c.id)!;
      const keep = pa.at.map((i) => confOf.get(p.keys[i])! >= f);
      const want = pa.trades.filter((_, j) => keep[j]);
      expect(ps.records).toBe(want.length);
      if (want.length === 0) continue;
      expect(ps.armE).toBe(netE(want).e);
      const d0 = Math.min(...want.map((t) => dayOf(t.entryMs))), d1 = Math.max(...want.map((t) => dayOf(t.entryMs)));
      expect([ps.firstDay, ps.lastDay]).toEqual([d0, d1]);
      expect(ps.parentE).toBe(netE(pa.trades.filter((t) => dayOf(t.entryMs) >= d0 && dayOf(t.entryMs) <= d1)).e);
    }
  });

  it('identity: a floor variant\'s arm-0 records are its parent\'s at confidence ≥ the floor, record for record, and its random arm a per-stratum prefix', () => {
    const inc = incumbentOf('BINANCE', '1h', 'short', 'S2@24h');
    COINS.forEach((coin, ci) => {
      const sk = skOf(coin), ctx = coinCtx(coinOf(coin), sk, false), t = sk.tfs['1h'];
      const calls: RegistryCall[] = t.calls.map(([m, s, conf]) => ({ key: `${coin}|${m}`, m, side: SIDES[s], confidence: conf, regime: null }));
      const src = { c: ctx, coinIdx: ci, endMs: T_DIAG_END_MS, pool: (tf: string, m: number) => dayPool(ctx, tf, m, new Set(t.refused)) };
      const conf = new Map(calls.map((c) => [c.key, c.confidence]));
      const par = conditionRecsOfCoin(inc, calls, src, { m: w.R.m, seed: w.R.seed });
      const arm = (r: typeof par, a: number): Array<{ key: string; rec: number[] }> =>
        r.keys.map((key, i) => ({ key, rec: r.recs.slice(i * XREC, i * XREC + XREC) })).filter((x) => x.rec[0] === a);
      for (const f of [57, 62]) {
        const v = conditionRecsOfCoin(one(inc, { floor: f }), calls, src, { m: w.R.m, seed: w.R.seed });
        expect(arm(v, 0)).toEqual(arm(par, 0).filter((x) => conf.get(x.key)! >= f));
        const byS = (xs: Array<{ key: string; rec: number[] }>): Map<string, number[][]> => {
          const m = new Map<string, number[][]>();
          for (const x of xs) { const s = x.key.slice(0, x.key.lastIndexOf('#')); m.set(s, [...(m.get(s) ?? []), x.rec]); }
          return m;
        };
        const pv = byS(arm(par, 1));
        for (const [s, recs] of byS(arm(v, 1))) expect(recs).toEqual(pv.get(s)!.slice(0, recs.length));
      }
    });
  });

  it('identity: a fade variant\'s entries are its parent\'s, call for call, with the traded side flipped', () => {
    const inc = incumbentOf('BINANCE', '1h', 'short', 'S2@24h'), fade = one(inc, { sideRule: 'fade' });
    expect(tradedSide(fade)).toBe('long');
    let n = 0;
    COINS.forEach((coin, ci) => {
      const sk = skOf(coin), ctx = coinCtx(coinOf(coin), sk, false), t = sk.tfs['1h'];
      const calls: RegistryCall[] = t.calls.map(([m, s, conf]) => ({ key: `${coin}|${m}`, m, side: SIDES[s], confidence: conf, regime: null }));
      const src = { c: ctx, coinIdx: ci, endMs: T_DIAG_END_MS, pool: (tf: string, m: number) => dayPool(ctx, tf, m, new Set(t.refused)) };
      const a = conditionRecsOfCoin(inc, calls, src, { m: w.R.m, seed: w.R.seed }), b = conditionRecsOfCoin(fade, calls, src, { m: w.R.m, seed: w.R.seed });
      const entries = (r: typeof a): string[] => r.keys.filter((_, i) => r.recs[i * XREC] === 0).map((k, j) => `${k}@${r.recs.filter((_, x) => x % XREC === 5)[j]}`);
      expect(entries(b)).toEqual(entries(a));
      expect(a.admitted).toBe(b.admitted);
      const ta = tradesOfRecs(Float64Array.from(a.recs), 0, inc, COINS, 0.05).trades, tb = tradesOfRecs(Float64Array.from(b.recs), 0, fade, COINS, 0.05).trades;
      expect(tb.map((x) => x.entryMs)).toEqual(ta.map((x) => x.entryMs));
      expect(ta.every((x) => x.side === 'short') && tb.every((x) => x.side === 'long')).toBe(true);
      n += ta.length;
    });
    expect(n).toBeGreaterThan(0);
  });

  it('parity: any one field of a frame incumbent\'s row changed → INDETERMINATE, nothing written (Q2: the one-field mutant)', () => {
    const frame = JSON.parse(readFileSync(w.frame, 'utf8')) as { rows: Array<Record<string, unknown>> };
    const i = frame.rows.findIndex((r) => r.cell === '1h|short|S2@24h');
    const row = frame.rows[i];
    expect(parityRefusal(row, row)).toBeNull();
    for (const k of Object.keys(row)) {
      const v = row[k], bad = typeof v === 'number' ? v + 1 : typeof v === 'string' ? `${v}x` : v === null ? 0 : { ...(v as object), x: 1 };
      expect(parityRefusal({ ...row, [k]: bad }, row)).toMatch(new RegExp(`: field ${k} is `));
    }
    expect(parityRefusal({ ...row, extra: 1 }, row)).toMatch(/field extra is in this eval only/);
    expect(parityRefusal(row, undefined)).toMatch(/no row in the frame/);
    // through the pass: a frame whose incumbent row differs in one field (nRandom), registered by its own sha
    const bad = { ...frame, rows: frame.rows.map((r, j) => (j === i ? { ...r, nRandom: Number(r.nRandom) + 1 } : r)) };
    const f2 = join(w.root, 'frame-mutant.json');
    writeFileSync(f2, JSON.stringify(bad));
    const d = passDeps(w, { E: { ...w.E, frameRead: { file: 'mutant', sha256: sha256Hex(readFileSync(f2)) } } });
    const out = join(w.root, 'out-mutant');
    expect(evolvePass({ round: 1, frame: f2, skeletonRun: w.run, out, pending: [] }, d).code).toBe(3);
    expect(d.lines[d.lines.length - 1]).toMatch(/^EVOLVE_ROUND_VERDICT=INDETERMINATE — parity with T16's read: .*: field nRandom is /);
    expect(readdirSync(out)).toEqual([]);
  });

  it('refuses by its inputs\' bytes: the frame sha, the skeleton, a HEAD not landed, an out dir in use', () => {
    const go = (o: Partial<{ frame: string; skeletonRun: string; out: string }>, deps = passDeps(w)): string => {
      evolvePass({ round: 1, frame: w.frame, skeletonRun: w.run, out: join(w.root, `o-${Math.random().toString(36).slice(2)}`), pending: [], ...o }, deps);
      return deps.lines[deps.lines.length - 1];
    };
    expect(go({}, passDeps(w, { E: { ...w.E, frameRead: { file: 'x', sha256: '0'.repeat(64) } } }))).toMatch(/sha256 .* ≠ registered 0{64}/);
    expect(go({}, passDeps(w, { exec: gitAt(HEAD, true) }))).toMatch(/is not an ancestor of origin\/main/);
    const run2 = join(w.root, 'run-edited');
    cpSync(w.run, run2, { recursive: true });
    const f = join(skeletonDir(run2), `${COINS[0]}.json`), sk = JSON.parse(readFileSync(f, 'utf8'));
    sk.tfs['1h'].calls = sk.tfs['1h'].calls.slice(1);
    writeFileSync(f, JSON.stringify(sk));
    expect(go({ skeletonRun: run2 })).toMatch(/skeleton sha256 .* ≠/);
    const used = join(w.root, 'used');
    mkdirSync(used);
    writeFileSync(join(used, 'x'), '');
    expect(go({ out: used })).toMatch(/not empty/);
  });
});

// ══ ruling Q2: the registry's primitives, imported, never copied ══════════════════════════════════════════════════
describe('ruling Q2: evolve/** pre-scores on conditionRecsOfCoin and leanEval, imported, never a copy', () => {
  it('the pass imports both from the registry; no file under evolve/ defines either', () => {
    const dir = join(ROOT, 'src', 'scripts', 'expectancy', 'evolve');
    const src = readFileSync(join(dir, 'evolve-pass.ts'), 'utf8');
    expect(src).toMatch(/import \{[^}]*\bconditionRecsOfCoin\b[^}]*\} from '\.\.\/registry\/registry-trades\.js'/);
    expect(src).toMatch(/import \{[^}]*\bleanEval\b[^}]*\} from '\.\.\/registry\/registry-lean\.js'/);
    for (const f of readdirSync(dir)) {
      const t = readFileSync(join(dir, f), 'utf8');
      expect(t).not.toMatch(/function (conditionRecsOfCoin|leanEval|recOf|drawsOf|simulateEntry)\b/);
    }
  });
});
