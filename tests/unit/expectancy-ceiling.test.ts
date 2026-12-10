// AOE-EXPECTANCY-CEILING-W1 CH1 — the answer-key ceiling's contract on synthetic numbers (no archive, no outcome).
//   spec: the lookbacks and shifts, the family · readings: wins / fails / too little data · the verdict table over every
//   combination · the subset's random arm · the selection and the frozen application · the inputs (served parity, the
//   NO_LAG shift and its T_DIAG_END guard, CEILING's side, a missing input) · T4's cells · the token and its self-test ·
//   a fixture run end to end (fit → held-out → check → readout), byte-equal on rerun.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CEILING_REGISTERED, COMPONENTS, FAMILY, INPUTS, N_SLOTS, REGIME_LOOKBACK, SLOT_LOOKBACKS, SPLIT_MS, VEC, VEC_COMP, VEC_NO_LAG, VEC_SERVED,
  conditionName, inputValue, lookbackBars, maxLookAheadMs, shiftBars, type CeilingRegistered,
} from '../../src/scripts/expectancy/ceiling/ceiling-spec.js';
import {
  VERDICT_ROWS, armsOf, cellDataOf, checkOf, conditionMask, cutPointsOf, fitCell, heldoutCell, kOf, noReading, readFrozen, readSubset, readingOf,
  selectCondition, selfTest, tercileOf, tokenOf, verdictName, verdictOf, type CellData, type Check, type FinalRow, type FitRow, type Reading, type State, type VerdictIn,
} from '../../src/scripts/expectancy/ceiling/ceiling-read.js';
import { callVector, ceilingKeep, componentMask, decisionOf, oiChangeAt, servedAt, servedPassOf, slotsOf } from '../../src/scripts/expectancy/ceiling/ceiling-inputs.js';
import {
  bindRefusal, blockOf, checkRunOf, checkStage, fitStage, heldoutStage, noLagShiftMinOf, outFileOf, pairsFileOf, panelFileOf, runShardMode, stageDir, t4CellsOf,
  t4ReadPinOf, type CeilingDeps,
} from '../../src/scripts/expectancy/ceiling/ceiling-pass.js';
import { renderResults, SPREAD_CAVEAT } from '../../src/scripts/expectancy/ceiling/ceiling-render.js';
import { beginPass, cellsFileOf, PASS_DIR, registrationShaOf, sha256Hex, settingsOf, type Begun, type Exec } from '../../src/scripts/expectancy/bench/bench-pass.js';
import { readOfCoin, skeletonDir, skeletonLines, skeletonOfCoin, skeletonSha, SIDES, type CoinSkeleton } from '../../src/scripts/expectancy/bench/bench-read.js';
import { BINANCE_REBIND, CORPUS_FROM_MS, REGISTERED, RHO_WINDOW, SERVED_FLAGS, applyServedFlags, type Registered } from '../../src/scripts/expectancy/bench/bench-spec.js';
import { inputsAt, tfBars } from '../../src/scripts/expectancy/bench/bench-window.js';
import { scoreDecision } from '../../src/scripts/expectancy/bench/bench-score.js';
import type { CoinData } from '../../src/scripts/expectancy/bench/bench-archive.js';
import { BRACKET_MENU, bracketById } from '../../src/scripts/expectancy/brackets.js';
import type { Versus, VersusOpts } from '../../src/scripts/expectancy/expectancy.js';
import { RAW_MIN_BARS, type RawDecisionInputs } from '../../src/lib/scorer-input-codes.js';
import { TRADE_CALL_CANDLE_COUNT } from '../../src/lib/serving-windows.js';
import { DEFAULT_OI_WINDOW_MS, OI_BUCKET_MS, oiDeltaFromSnapshots } from '../../src/lib/oi-snapshots.js';
import { emptyGrid, finishGrid } from '../../src/scripts/regime-diag/archive.js';
import { syntheticCoin } from '../fixtures/expectancy-ceiling/synthetic-coin.js';
import { VERDICT_RULE_VERSION, ruleConfigId } from '../../src/lib/verdict-rule-registry.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
const dirs: string[] = [];
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
let prior: Record<string, string | undefined> = {};
beforeAll(() => { prior = applyServedFlags(); });
afterAll(() => {
  applyServedFlags(process.env, Object.fromEntries(Object.keys(SERVED_FLAGS).map((k) => [k, prior[k] ?? null])));
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const same = (a: number, b: number): boolean => (Number.isNaN(a) && Number.isNaN(b)) || a === b;

// ══ the spec ═══════════════════════════════════════════════════════════════════════════════════════════════════════
describe('design items 3–4: the lookbacks, the NO_LAG shift ⌊L/2⌋, the family', () => {
  it('each L is the served constant, imported, and the shift is ⌊L/2⌋ bars (0 with no lookback)', () => {
    expect(INPUTS.map((i) => i.id)).toEqual(['rsi', 'ema_spread', 'funding_per_hour', 'oi_change', 'hurst', 'sigma']);
    expect(INPUTS.map((i) => lookbackBars(i.lookback, '1h'))).toEqual([RAW_MIN_BARS.rsi, RAW_MIN_BARS.emaSlow, null, DEFAULT_OI_WINDOW_MS / HOUR, RAW_MIN_BARS.hurst, RAW_MIN_BARS.atrp]);
    expect(lookbackBars(REGIME_LOOKBACK, '1h')).toBe(TRADE_CALL_CANDLE_COUNT);
    expect(SLOT_LOOKBACKS.map((lb) => shiftBars(lb, '1h'))).toEqual([7, 10, 0, 12, 50, 10, 50]);
    // The OI window is 24 h in bars of the call's timeframe: 480 on 3m, 6 on 4h, 1 on 1d.
    expect(shiftBars(INPUTS[3].lookback, '3m')).toBe(240);
    expect(shiftBars(INPUTS[3].lookback, '4h')).toBe(3);
    expect(shiftBars(INPUTS[3].lookback, '1d')).toBe(0);
    expect(maxLookAheadMs('1h')).toBe(50 * HOUR);
    expect(maxLookAheadMs('3m')).toBe(240 * 3 * MIN);
    expect(maxLookAheadMs('1d')).toBe(50 * DAY);
  });
  it('the family: the unconditioned cell, three terciles per continuous input, one condition per regime label — 23, in order', () => {
    expect(FAMILY.map(conditionName)).toEqual([
      'all', 'rsi:T1', 'rsi:T2', 'rsi:T3', 'ema_spread:T1', 'ema_spread:T2', 'ema_spread:T3', 'funding_per_hour:T1', 'funding_per_hour:T2', 'funding_per_hour:T3',
      'oi_change:T1', 'oi_change:T2', 'oi_change:T3', 'hurst:T1', 'hurst:T2', 'hurst:T3', 'sigma:T1', 'sigma:T2', 'sigma:T3',
      'regime:TRENDING_UP', 'regime:TRENDING_DOWN', 'regime:RANGING', 'regime:VOLATILE',
    ]);
    expect(CEILING_REGISTERED.family).toEqual(FAMILY.map(conditionName));
    expect(CEILING_REGISTERED.excluded).toHaveProperty('rule_config_id');
  });
  it('CEILING_REGISTERED binds T4\'s REGISTERED by its registrationSha, and refuses another', () => {
    expect(registrationShaOf(REGISTERED!)).toBe(CEILING_REGISTERED.t4RegistrationSha);
    expect(bindRefusal(REGISTERED, CEILING_REGISTERED)).toBeNull();
    expect(bindRefusal({ ...REGISTERED!, m: REGISTERED!.m + 1 }, CEILING_REGISTERED)).toMatch(/hashes to/);
    expect(bindRefusal(null, CEILING_REGISTERED)).toMatch(/no T4 registration/);
    expect(SPLIT_MS).toBe(Date.UTC(2024, 0, 1));
  });
  it('a missing input: null, non-finite, and funding per hour exactly 0', () => {
    const raw = { rsiValue: null, emaSpreadFrac: Number.NaN, fundingPerHour: 0, oiChangePctContracts: 3, hurstValue: null, sigmaAtrp: 0.01 } as unknown as RawDecisionInputs;
    expect(INPUTS.map((i) => inputValue(i, raw))).toEqual([null, null, null, 3, null, 0.01]);
    expect(inputValue(INPUTS[2], { ...raw, fundingPerHour: 1e-6 })).toBe(1e-6);
  });
});

// ══ readings and the verdict ═══════════════════════════════════════════════════════════════════════════════════════
const vs = (p: Partial<Versus>): Versus => ({
  verdict: 'FAIL', reason: 'r', alpha: 0.025, e: 0.1, eRandom: 0, deltaE: 0.1, lbE: -0.1, ubE: 0.3, lbRandom: -0.1, ubRandom: 0.1, lbDeltaE: -0.1, ubDeltaE: 0.3,
  n: 100, nEff: 90, nRandom: 200, days: 30, m: 2, B: 100, cell: {} as Versus['cell'], random: {} as Versus['random'], ...p,
});
describe('design item 6: wins, fails (a powered negative), too little data', () => {
  it('PASS wins; FAIL with UB(E) < 0 or UB(ΔE) < 0 fails; any other FAIL and every INDETERMINATE is too little data, named', () => {
    expect(readingOf(vs({ verdict: 'PASS', lbE: 0.1, lbDeltaE: 0.05 })).state).toBe('wins');
    expect(readingOf(vs({ ubE: -0.01 })).state).toBe('fails');
    expect(readingOf(vs({ ubE: -0.01 })).reason).toMatch(/UB\(E\) < 0/);
    expect(readingOf(vs({ ubDeltaE: -0.01 })).state).toBe('fails');
    expect(readingOf(vs({ ubDeltaE: -0.01 })).reason).toMatch(/UB\(ΔE\) < 0/);
    const straddle = readingOf(vs({}));
    expect([straddle.state, straddle.reason]).toEqual(['too_little', expect.stringMatching(/no bound decides/)]);
    const below = readingOf(vs({ verdict: 'INDETERMINATE', reason: 'n_eff 3 < 50', ubE: -1, ubDeltaE: -1 }));
    expect([below.state, below.reason]).toEqual(['too_little', 'n_eff 3 < 50']);
    expect(noReading('x').state).toBe('too_little');
  });
});

const STATES: readonly State[] = ['wins', 'fails', 'too_little'];
const CHECKS: readonly Check[] = [{ met: true }, { met: false, cause: 'no BYBIT cell' }, { met: false, cause: 'fails' }, { met: false, cause: 'too little data' }];
/** The registered table, written out independently of VERDICT_ROWS. */
function expectedVerdict(x: VerdictIn): string {
  if (x.ceiling === 'fails') return 'NO_ROOM';
  if (x.ceiling === 'too_little') return 'TOO_LITTLE_DATA(ceiling)';
  if (x.served === 'wins') return x.check.met ? 'ROOM' : `UNREPLICATED(${x.check.cause})`;
  if (x.noLag === 'fails') return 'INPUTS';
  if (x.noLag === 'too_little') return 'TOO_LITTLE_DATA(no_lag)';
  if (x.served === 'fails') return x.noLagShiftMin > 0 ? 'LAG+look-ahead within hold' : 'LAG';
  return 'TOO_LITTLE_DATA(served)';
}
describe('design item 7: the verdict, a pure function, over every combination', () => {
  it('every (CEILING, SERVED, NO_LAG, check, shift) reads the registered verdict', () => {
    let n = 0;
    for (const ceiling of STATES) for (const served of STATES) for (const noLag of STATES) for (const check of CHECKS) for (const noLagShiftMin of [0, 420]) {
      const x: VerdictIn = { ceiling, served, noLag, check, noLagShiftMin, holdMin: 240 };
      const v = verdictOf(x);
      expect(`${verdictName(v)}${v.flag ? `+${v.flag}` : ''}`, JSON.stringify(x)).toBe(expectedVerdict(x));
      n++;
    }
    expect(n).toBe(3 * 3 * 3 * 4 * 2);
  });
  it('the table\'s rows, in the registered order', () => {
    expect(VERDICT_ROWS.map((r) => r[0])).toEqual([
      'CEILING fails', 'CEILING too little', 'SERVED wins, check wins', 'SERVED wins, check not met',
      'NO_LAG fails', 'NO_LAG too little', 'NO_LAG wins, SERVED fails', 'NO_LAG wins, SERVED too little',
    ]);
  });
  it('the check (design item 8): met only when the check venue\'s frozen SERVED reading wins; no reading = no BYBIT cell', () => {
    const r = (state: State): Reading => ({ ...noReading('x'), state });
    expect(checkOf(r('wins'))).toEqual({ met: true });
    expect(checkOf(r('fails'))).toEqual({ met: false, cause: 'fails' });
    expect(checkOf(r('too_little'))).toEqual({ met: false, cause: 'too little data' });
    expect(checkOf(null)).toEqual({ met: false, cause: 'no BYBIT cell' });
  });
});

describe('design items 9 and 12: K, K·α and the token — READ (exit 0) only with a cell read; its self-test both ways', () => {
  const row = (cell: string, v: FinalRow['verdict'], kv: Partial<FinalRow['keyVerdicts']> = {}): FinalRow => ({ cell, verdict: v, keyVerdicts: { CEILING: 'FAIL', NO_LAG: 'INDETERMINATE', SERVED: 'PASS', ...kv } });
  it('K per key counts the cells read at both floors; the token prints counts per verdict, K and K·α', () => {
    const rows = [row('a', { verdict: 'NO_ROOM', cause: null, flag: null }), row('b', { verdict: 'TOO_LITTLE_DATA', cause: 'ceiling', flag: null }, { CEILING: 'INDETERMINATE' })];
    expect(kOf(rows)).toEqual({ CEILING: 1, NO_LAG: 0, SERVED: 2 });
    const t = tokenOf(rows, 'BINANCE');
    expect(t.code).toBe(0);
    expect(t.line).toBe('EXPECTANCY_CEILING_VERDICT=READ — BINANCE cells=2 {"NO_ROOM":1,"TOO_LITTLE_DATA(ceiling)":1} K={"CEILING":1,"NO_LAG":0,"SERVED":2} K·α={"CEILING":0.03,"NO_LAG":0,"SERVED":0.05} α=0.025');
  });
  it('no cell → INDETERMINATE, exit 3 (a vacuous run)', () => {
    expect(tokenOf([], 'BINANCE')).toEqual({ line: expect.stringMatching(/^EXPECTANCY_CEILING_VERDICT=INDETERMINATE — BINANCE: no cell/), code: 3 });
  });
  it('the self-test passes, line by line', () => {
    const t = selfTest();
    expect(t.lines.length).toBe(4);
    expect(t.lines.every((l) => l.startsWith('ok'))).toBe(true);
    expect(t.ok).toBe(true);
  });
  // It spawns the CLI, so it owns its budget in the options argument (scripts/check-test-budget.mjs).
  it('the CLI: self-test PASS exit 0; a stage with no --run is INDETERMINATE exit 3', { timeout: 60_000 }, () => {
    const cli = (args: string[]) => spawnSync(join(ROOT, 'node_modules', '.bin', 'tsx'), [join(ROOT, 'src/scripts/expectancy/ceiling/ceiling-run.ts'), ...args], { cwd: ROOT, encoding: 'utf8' });
    const s = cli(['self-test']);
    expect([s.status, s.stdout.trim().split('\n').pop()]).toEqual([0, 'EXPECTANCY_CEILING_SELFTEST=PASS']);
    const f = cli(['fit']);
    expect([f.status, f.stdout.trim().split('\n').pop()]).toEqual([3, 'EXPECTANCY_CEILING_VERDICT=INDETERMINATE — --run DIR is required']);
  });
});

// ══ one cell's data: the subset's arm, the cut points, the selection, the frozen application ═══════════════════════
const S2_4 = bracketById('S2@4h')!;
const OPTS: VersusOpts = { minNEff: 1, minDays: 20, B: 200, seed: 7 };
interface CallSpec { x: number[]; noLag?: number[]; win: boolean; comp?: number }
/** A synthetic long cell in canonical order: per coin, `days` UTC days from day0 with `per` calls a day, then per
 *  stratum m·per random rows, every third a target. A call wins (target) or loses (stop); CEILING keeps the winners. */
function cellFx(o: { day0: number; days: number; per: number; m: number; spec: (ci: number, d: number, j: number) => CallSpec }): CellData {
  const cell: number[] = [], cellx: number[] = [], rand: number[] = [];
  for (let ci = 0; ci < 2; ci++) {
    for (let d = 0; d < o.days; d++) for (let j = 0; j < o.per; j++) {
      const s = o.spec(ci, d, j);
      cell.push(0, s.win ? 0 : 1, 1, Number.NaN, 0, o.day0 + d * DAY + (j + 1) * HOUR, ci);
      const v = new Array<number>(VEC).fill(Number.NaN);
      s.x.forEach((x, k) => { v[VEC_SERVED + k] = x; });
      (s.noLag ?? s.x).forEach((x, k) => { v[VEC_NO_LAG + k] = x; });
      v[VEC_COMP] = s.comp ?? 0;
      cellx.push(s.win ? 1 : 0, ...v);
    }
    for (let d = 0; d < o.days; d++) for (let k = 0; k < o.m * o.per; k++) rand.push(1, k % 3 === 0 ? 0 : 1, 1, Number.NaN, 0, o.day0 + d * DAY + 30 * MIN + k * MIN, ci);
  }
  return cellDataOf({ cell: Float64Array.from(cell), cellx: Float64Array.from(cellx), rand: Float64Array.from(rand), br: S2_4, coins: ['AAA', 'BBB'], side: 'long', slippagePct: 0.05, venue: 'BINANCE', m: o.m });
}
/** Fit block: rsi = 10j + (d mod 3), the top tercile (j ≥ 4) wins; NO_LAG sees −rsi. ema spread: missing one day in
 *  five, never predictive. */
const fitSpec = (_ci: number, d: number, j: number): CallSpec => {
  const x = [10 * j + (d % 3), d % 5 === 0 ? Number.NaN : (d + j) % 6, 1e-6 * ((d + j) % 4), Number.NaN, Number.NaN, 0.01 * (1 + (j % 3)), j % 4];
  return { x, noLag: [-x[0], ...x.slice(1)], win: j >= 4, comp: j % 2 === 0 ? 1 : 0 };
};
/** Held-out block: rsi shifted up (30 + 10j + d mod 3), and now the low calls (j ≤ 1) win. */
const heldSpec = (ci: number, d: number, j: number): CallSpec => {
  const f = fitSpec(ci, d, j), x = [30 + 10 * j + (d % 3), ...f.x.slice(1)];
  return { x, noLag: [-x[0], ...x.slice(1)], win: j <= 1, comp: f.comp };
};
const FIT0 = Date.UTC(2023, 10, 1), HELD0 = Date.UTC(2024, 0, 1);

describe('cut points and terciles (design item 4)', () => {
  it('nearest-rank ⌈n/3⌉-th and ⌈2n/3⌉-th; T1 ≤ c1 < T2 ≤ c2 < T3; a missing value is in no tercile; no value, no cuts', () => {
    expect(cutPointsOf([5, 1, 4, 2, 6, 3])).toEqual([2, 4]);
    expect(cutPointsOf([7])).toEqual([7, 7]);
    expect(cutPointsOf([Number.NaN])).toBeNull();
    expect([1, 2, 3, 4, 5, 6].map((x) => tercileOf(x, [2, 4]))).toEqual([1, 1, 2, 2, 3, 3]);
    expect(tercileOf(Number.NaN, [2, 4])).toBeNull();
  });
});

describe('design item 6: the subset\'s random arm is the first m · n_sub(s) draws of each stratum', () => {
  const cd = cellFx({ day0: FIT0, days: 25, per: 6, m: 2, spec: fitSpec });
  it('per stratum, m × the subset\'s calls there, the stratum\'s first draws; a stratum the subset leaves empty leaves both arms', () => {
    const mask = new Uint8Array(cd.n);
    for (let i = 0; i < cd.n; i++) mask[i] = cd.cell[i].entryMs % DAY < 3 * HOUR && Math.floor(cd.cell[i].entryMs / DAY) % 2 === 0 ? 1 : 0;
    const a = armsOf(cd, mask);
    const key = (t: { coin: string; entryMs: number }): string => `${t.coin}|${Math.floor(t.entryMs / DAY)}`;
    const nC = new Map<string, number>(), nR = new Map<string, number>();
    for (const t of a.cell) nC.set(key(t), (nC.get(key(t)) ?? 0) + 1);
    for (const t of a.random) nR.set(key(t), (nR.get(key(t)) ?? 0) + 1);
    expect([...nR.keys()].sort()).toEqual([...nC.keys()].sort());
    for (const [k, n] of nC) expect(nR.get(k)).toBe(2 * n);
    expect(a.random.length).toBe(2 * a.cell.length);
    // The first m · n_sub draws of the stratum: here the first 4 random rows of each kept (coin, day).
    expect(a.random.every((t) => (t.entryMs % DAY - 30 * MIN) / MIN < 4)).toBe(true);
    expect(readSubset(cd, mask, OPTS).reason).not.toMatch(/proportional|stratum/);
  });
});

describe('design items 4–5: missing inputs, the fit block\'s cut points and selection, frozen onto the held-out block', () => {
  const fit = cellFx({ day0: FIT0, days: 30, per: 6, m: 2, spec: fitSpec });
  const held = cellFx({ day0: HELD0, days: 30, per: 6, m: 2, spec: heldSpec });
  const f = fitCell(fit, OPTS);
  it('a call missing an input is excluded from the conditions on it and counted', () => {
    const { mask, missing } = conditionMask(fit, FAMILY[4], 'SERVED', f.keys.SERVED.cuts);
    expect(missing).toBe(2 * 6 * 6);
    expect(f.keys.SERVED.missing[1]).toBe(2 * 6 * 6);
    for (let i = 0; i < fit.n; i++) if (!Number.isFinite(fit.vec[i * VEC + VEC_SERVED + 1])) expect(mask[i]).toBe(0);
    // Every tercile of the input together holds exactly the calls that carry it.
    const sum = [4, 5, 6].reduce((n, c) => n + conditionMask(fit, FAMILY[c], 'SERVED', f.keys.SERVED.cuts).mask.reduce((a, b) => a + b, 0), 0);
    expect(sum).toBe(fit.n - missing);
    // An input no call carries reads no call.
    expect(f.keys.SERVED.cuts[3]).toBeNull();
    expect(f.keys.SERVED.readings[10].reading.n).toBe(0);
  });
  it('the cut points are the fit block\'s, per key; the chosen condition is the highest LB(E) at the floors', () => {
    expect(f.keys.SERVED.cuts[0]).toEqual([12, 32]);
    expect(f.keys.NO_LAG.cuts[0]).toEqual([-40, -20]);
    expect(conditionName(FAMILY[f.keys.SERVED.chosen!])).toBe('rsi:T3');
    expect(conditionName(FAMILY[f.keys.NO_LAG.chosen!])).toBe('rsi:T1');
    expect(f.keys.SERVED.readings.map((r) => r.cond)).toEqual(FAMILY.map(conditionName));
  });
  it('selection: highest LB(E) among the conditions read at both floors; ties break by family order; none read → null', () => {
    const r = (verdict: Versus['verdict'], lbE: number | null) => ({ reading: { ...noReading('x'), verdict, lbE } });
    expect(selectCondition([r('FAIL', 0.1), r('PASS', 0.3), r('INDETERMINATE', 9), r('FAIL', 0.3)])).toBe(1);
    expect(selectCondition([r('INDETERMINATE', 1), r('INDETERMINATE', 2)])).toBeNull();
  });
  it('the held-out block reads the fit\'s condition with the fit\'s cut points — nothing is selected or cut on it', () => {
    const h = heldoutCell(held, f, OPTS);
    expect(h.keys.SERVED.cond).toBe('rsi:T3');
    expect(h.keys.NO_LAG.cond).toBe('rsi:T1');
    // rsi > 32 (the fit's c2) holds j ≥ 1 of the held-out block: 5/6 of its calls (its own c2 would hold 1/3).
    expect(h.keys.SERVED.reading.n).toBe((5 / 6) * held.n);
    expect(h.keys.SERVED.reading.state).toBe('fails');
    expect(fitCell(held, OPTS).keys.SERVED.cuts[0]).toEqual([42, 62]);
  });
  it('the held-out block counts missing inputs per key and slot, and the frozen condition\'s own exclusions (§4.5)', () => {
    const nan = (cd: CellData, base: number): number[] => Array.from({ length: N_SLOTS }, (_, s) => { let k = 0; for (let i = 0; i < cd.n; i++) if (!Number.isFinite(cd.vec[i * VEC + base + s])) k++; return k; });
    const h = heldoutCell(held, f, OPTS);
    expect(h.missing.SERVED).toEqual(nan(held, VEC_SERVED));
    expect(h.missing.NO_LAG).toEqual(nan(held, VEC_NO_LAG));
    expect(h.missing.SERVED[1]).toBe(2 * 6 * 6);
    expect(h.missing.SERVED[3]).toBe(held.n);
    // rsi:T3 / rsi:T1 read slot 0, which every call carries; CEILING reads no input.
    expect([h.keys.SERVED.missing, h.keys.NO_LAG.missing, h.keys.CEILING.missing]).toEqual([0, 0, 0]);
    // A frozen condition on slot 1 excludes exactly the calls missing it, on the held-out block and on a check block.
    const f1: FitRow = { ...f, keys: { ...f.keys, SERVED: { ...f.keys.SERVED, chosen: 4 } } };
    const h1 = heldoutCell(held, f1, OPTS);
    expect(h1.keys.SERVED.cond).toBe('ema_spread:T1');
    expect(h1.keys.SERVED.missing).toBe(conditionMask(held, FAMILY[4], 'SERVED', f.keys.SERVED.cuts).missing);
    expect(h1.keys.SERVED.missing).toBe(2 * 6 * 6);
    expect(readFrozen(held, 'SERVED', { cond: 4, cuts: f.keys.SERVED.cuts }, OPTS).missing).toBe(2 * 6 * 6);
    expect(readFrozen(held, 'SERVED', { cond: null, cuts: f.keys.SERVED.cuts }, OPTS).missing).toBe(0);
  });
  it('CEILING reads the kept calls; each component reads the calls it decides', () => {
    const h = heldoutCell(held, f, OPTS);
    expect(h.keys.CEILING.reading.n).toBe(held.n / 3);
    expect(h.keys.CEILING.reading.state).toBe('wins');
    expect(h.components.map((c) => c.id)).toEqual(COMPONENTS.map((c) => c.id));
    expect(h.components[0].reading.n).toBe(held.n / 2);
    expect(h.components.slice(1).every((c) => c.reading.n === 0 && c.reading.state === 'too_little')).toBe(true);
  });
});

// ══ the inputs on a synthetic coin ═══════════════════════════════════════════════════════════════════════════════
const FX_FROM = Date.UTC(2023, 9, 1), FX_END = Date.UTC(2024, 2, 1);
const COINS = ['AAA', 'BBB'];
const SEEDS: Record<string, number> = { 'BINANCE|AAA': 1, 'BINANCE|BBB': 2, 'BYBIT|AAA': 11, 'BYBIT|BBB': 12 };
const DATA = new Map<string, CoinData>(), SKS = new Map<string, CoinSkeleton>();
const coinOf = (venue: string, coin: string): CoinData => {
  const k = `${venue}|${coin}`;
  if (!DATA.has(k)) DATA.set(k, syntheticCoin({ coin, seed: SEEDS[k], fromMs: FX_FROM, toMs: FX_END, venue }));
  return DATA.get(k)!;
};
const skOf = (venue: string, coin: string): CoinSkeleton => {
  const k = `${venue}|${coin}`;
  if (!SKS.has(k)) SKS.set(k, skeletonOfCoin(coinOf(venue, coin), ['1h']));
  return SKS.get(k)!;
};

describe('SERVED: the served pass at t, held to bench-score.ts scoreDecision', () => {
  it('servedPassOf\'s Decision equals scoreDecision\'s, field for field, at every sampled decision (refusals included)', () => {
    const cd = coinOf('BINANCE', 'AAA'), tb = tfBars(cd.grid, '1h');
    let calls = 0, refused = 0;
    for (let m = 5; m < cd.grid.span.n; m += 60 * 37) {
      const d = inputsAt(cd, tb, m), want = scoreDecision(d), p = servedPassOf(d);
      if (want === null) { expect(p).toBeNull(); refused++; continue; }
      expect(decisionOf(p!)).toEqual(want);
      if (want.signal !== 'HOLD') calls++;
    }
    expect(calls).toBeGreaterThan(5);
    expect(refused).toBeGreaterThan(0);
  });
  it('slotsOf: a missing input is NaN, never 0; the regime label is its index', () => {
    const raw = { rsiValue: 40, emaSpreadFrac: null, fundingPerHour: 0, oiChangePctContracts: null, hurstValue: null, sigmaAtrp: 0.02 } as unknown as RawDecisionInputs;
    const s = slotsOf(raw, 'RANGING');
    expect(s.slice(0, 6).map((x) => (Number.isNaN(x) ? 'NaN' : x))).toEqual([40, 'NaN', 'NaN', 'NaN', 'NaN', 0.02]);
    expect(s[6]).toBe(2);
    expect(slotsOf(raw, 'NOT_A_LABEL')[6]).toBeNaN();
  });
  it('the OI change: the served oiDeltaFromSnapshots over the archive rows from the store\'s fetch bound to t; none without open interest at t', () => {
    const t = Date.UTC(2024, 0, 10, 12, 5);
    const ms = [t - 40 * HOUR, t - 24 * HOUR - 10 * MIN, t - 12 * HOUR, t - 10 * MIN], oi = [5e9, 1000, 1050, 1100];
    const cd = { ...coinOf('BINANCE', 'AAA'), oi: { ms: Float64Array.from(ms), oi: Float64Array.from(oi), rejected: 0 } };
    const from = t - DEFAULT_OI_WINDOW_MS - 2 * OI_BUCKET_MS;
    const want = oiDeltaFromSnapshots(ms.map((x, i) => ({ ts: x, oi: oi[i] })).filter((s) => s.ts >= from), DEFAULT_OI_WINDOW_MS, t)?.oi_change_pct ?? null;
    expect(want).not.toBeNull();
    expect(oiChangeAt(cd, t)).toBe(want);
    expect(oiChangeAt(cd, t + 2 * HOUR)).toBeNull();
    expect(oiChangeAt({ ...cd, oi: { ...cd.oi, oi: Float64Array.from([5e9, 1000, 1050, 0]) } }, t)).toBeNull();
    // A row older than the fetch bound (24 h + two buckets) is never read: without the row that spans the window, none.
    const keep = [0, 2, 3];
    expect(oiChangeAt({ ...cd, oi: { ms: Float64Array.from(keep.map((i) => ms[i])), oi: Float64Array.from(keep.map((i) => oi[i])), rejected: 0 } }, t)).toBeNull();
  });
});

describe('NO_LAG: each input at bar t + ⌊L/2⌋, never past T_DIAG_END; CEILING on the call\'s side', () => {
  const cd = coinOf('BINANCE', 'AAA'), tb = tfBars(cd.grid, '1h');
  // The skeleton is the served pass under the served flags (beforeAll), so it is built inside the tests, never at collection.
  let calls: Array<[number, 0 | 1, number]> = [];
  beforeAll(() => { calls = skOf('BINANCE', 'AAA').tfs['1h'].calls.filter((c) => FX_FROM + c[0] * MIN + 50 * HOUR <= FX_END); });
  it('SERVED slots are the pass at t; each NO_LAG slot is the pass at t + shift of its own lookback; funding keeps its served value', () => {
    let differs = 0;
    for (const call of calls.filter((_, i) => i % 9 === 0)) {
      const v = callVector(cd, tb, call, FX_END);
      const at = servedAt(cd, tb, call[0])!;
      at.slots.forEach((x, k) => expect(same(v[VEC_SERVED + k], x)).toBe(true));
      SLOT_LOOKBACKS.forEach((lb, k) => {
        const sh = shiftBars(lb, '1h');
        const there = sh === 0 ? at : servedAt(cd, tb, call[0] + sh * 60);
        expect(same(v[VEC_NO_LAG + k], there === null ? Number.NaN : there.slots[k]), `slot ${k}`).toBe(true);
      });
      expect(same(v[VEC_NO_LAG + 2], v[VEC_SERVED + 2])).toBe(true);
      if (!same(v[VEC_NO_LAG], v[VEC_SERVED])) differs++;
      expect(v[VEC_COMP]).toBe(componentMask(at.p, '1h'));
    }
    expect(differs).toBeGreaterThan(0);
  });
  it('refuses a NO_LAG bar past T_DIAG_END, and a served pass that is not the skeleton\'s call', () => {
    const call = calls[0], t = FX_FROM + call[0] * MIN;
    expect(() => callVector(cd, tb, call, t + 49 * HOUR)).toThrow(/past/);
    expect(() => callVector(cd, tb, call, t + 50 * HOUR)).not.toThrow();
    expect(() => callVector(cd, tb, [call[0], call[1] === 0 ? 1 : 0, call[2]], FX_END)).toThrow(/skeleton's call/);
  });
  it('the component mask: the fade bit is variant F; trend negation needs a flipped RSI score; a Hurst bit needs its stage', () => {
    let seen = 0;
    for (const call of calls.filter((_, i) => i % 5 === 0)) {
      const p = servedAt(cd, tb, call[0])!.p, mask = componentMask(p, '1h');
      const bit = (id: string): boolean => (mask & (1 << COMPONENTS.findIndex((c) => c.id === id))) !== 0;
      expect(bit('fadeF')).toBe(p.rule.variant === 'F');
      if (bit('trendNegation')) expect(p.parts.rsiScore).not.toBe(p.scores.rsiScorePre);
      if (bit('squeezeDelta')) expect(p.gates.squeezeActive).toBe(true);
      expect(bit('hurstMeanReverting') || bit('hurstTrending')).toBe(false); // the served Hurst is null on the closed window
      if (mask !== 0) seen++;
    }
    expect(seen).toBeGreaterThan(0);
  });
  it('CEILING keeps a call iff the close at entry + hold is strictly on its side of the entry price', () => {
    const g = emptyGrid({ t0Ms: FX_FROM, n: 600 });
    for (let i = 0; i < 600; i++) { g.O[i] = g.H[i] = g.L[i] = g.C[i] = 100; g.V[i] = 1; g.has[i] = 1; }
    finishGrid(g);
    const m = 100, hold = 240;
    g.C[m + hold - 1] = 101;
    expect([ceilingKeep(g, m, hold, 'long'), ceilingKeep(g, m, hold, 'short')]).toEqual([true, false]);
    g.C[m + hold - 1] = 99;
    expect([ceilingKeep(g, m, hold, 'long'), ceilingKeep(g, m, hold, 'short')]).toEqual([false, true]);
    g.C[m + hold - 1] = 100;
    expect([ceilingKeep(g, m, hold, 'long'), ceilingKeep(g, m, hold, 'short')]).toEqual([false, false]);
  });
});

describe('design item 2: the blocks', () => {
  const end = FX_END;
  it('fit: entries before the split; held-out: from the split, every look-ahead bar by T_DIAG_END, else excluded', () => {
    const fit = { block: 'fit' as const, splitMs: SPLIT_MS, endMs: end }, ho = { ...fit, block: 'heldout' as const };
    expect(blockOf(fit, '1h', SPLIT_MS - MIN)).toBe('in');
    expect(blockOf(fit, '1h', SPLIT_MS)).toBe('out');
    expect(blockOf(ho, '1h', SPLIT_MS - MIN)).toBe('out');
    expect(blockOf(ho, '1h', SPLIT_MS)).toBe('in');
    expect(blockOf(ho, '1h', end - 50 * HOUR)).toBe('in');
    expect(blockOf(ho, '1h', end - 50 * HOUR + MIN)).toBe('excluded');
    expect(blockOf(ho, '1d', end - 51 * DAY)).toBe('in');
    expect(blockOf(ho, '1d', end - 49 * DAY)).toBe('excluded');
  });
  it('the NO_LAG look-ahead of a chosen condition, in minutes (0 for the unconditioned cell and for funding)', () => {
    expect(noLagShiftMinOf(null, '1h')).toBe(0);
    expect(noLagShiftMinOf(0, '1h')).toBe(0);
    expect(noLagShiftMinOf(1, '1h')).toBe(7 * 60);
    expect(noLagShiftMinOf(7, '1h')).toBe(0);
    expect(noLagShiftMinOf(10, '1h')).toBe(12 * 60);
    expect(noLagShiftMinOf(19, '1h')).toBe(50 * 60);
  });
});

// ══ the fixture run: T4's contract, fit → held-out → check → readout ════════════════════════════════════════════
const HEAD = 'c'.repeat(40);
const gitAt = (head: string): Exec => (_cmd, args) => {
  if (args.includes('rev-parse')) return `${head}\n`;
  if (args.includes('merge-base')) return '';
  if (args.includes('status')) return '';
  throw new Error(`unexpected git ${args.join(' ')}`);
};
const EVERY_1H = BRACKET_MENU.flatMap((b) => SIDES.map((s) => `1h|${s}|${b.id}`));
const READ = ['1h|long|S2@4h', '1h|short|S2@24h', '1h|short|S2@4h'];
const INDET = '1h|long|S2@0.5h';
const UNDER = EVERY_1H.filter((k) => !READ.includes(k) && k !== INDET).sort();
const BYBIT_READ = '1h|short|S2@4h';
const SPOT = { from: new Date(RHO_WINDOW.fromMs).toISOString(), to: new Date(RHO_WINDOW.endMs).toISOString(), source: 'Binance spot 1m, COIN+USDT', fundingR: 0 };
const must = (b: Begun): Begun => { if (b.refuse !== null) throw new Error(`fixture: ${b.refuse}`); return b; };
const shaF = (f: string): string => sha256Hex(readFileSync(f));

interface Fx { root: string; cache: string; run: string; rho: string; R: Registered; CR: CeilingRegistered; lines: string[]; reads: string[]; deps: CeilingDeps; jobs: number }
/** A run on the R2 contract: the R0 files and the registered ρ̂ under the cache root, T4's read outputs (pinned by
 *  sha256 in a fixture CEILING_REGISTERED), a fixture REGISTERED over the synthetic window, the BINANCE skeleton pass. */
function fixture(jobs: number, o: { t4Rows?: (rows: Array<{ cell: string; status: string; reason?: string }>) => void } = {}): Fx {
  const root = tmp('ceiling-fx-'), cache = join(root, 'cache'), run = join(root, 'run');
  mkdirSync(cache, { recursive: true });
  for (const v of ['BINANCE', 'BYBIT']) {
    writeFileSync(panelFileOf(cache, v), `${COINS.join('\n')}\n`);
    writeFileSync(pairsFileOf(cache, v), COINS.map((c) => `${c}|1h|4\n`).join(''));
  }
  const rho = join(cache, 'rho.json');
  writeFileSync(rho, JSON.stringify({ window: SPOT, K: 4, rho: {} }));
  const R: Registered = {
    path: 'audits/fixture.md', m: 2, seed: 'CEILING-FX', B: 100, minNEff: 1, minDays: 20, rhoK: 4,
    windows: { corpusFromMs: CORPUS_FROM_MS, tDiagEndMs: FX_END, rhoFromMs: RHO_WINDOW.fromMs, rhoEndMs: RHO_WINDOW.endMs },
    slippagePct: { BINANCE: 0.05, BYBIT: 0.05 }, skeletonSha: skeletonSha(skeletonLines(COINS.map((c) => skOf('BINANCE', c)))), deltaR: 0.1,
    underpowered: UNDER, rhoSha256: shaF(rho),
    inputs: Object.fromEntries(['BINANCE', 'BYBIT'].map((v) => [v, { panel: shaF(panelFileOf(cache, v)), pairs: shaF(pairsFileOf(cache, v)) }])),
  };
  const regSha = registrationShaOf(R);
  const rows = [...READ.map((cell) => ({ cell, status: 'FAIL' })), { cell: INDET, status: 'INDETERMINATE', reason: 'fixture: not identifiable' }, ...UNDER.map((cell) => ({ cell, status: 'UNDERPOWERED' }))];
  o.t4Rows?.(rows);
  writeFileSync(join(cache, 't4-BINANCE.json'), JSON.stringify({ venue: 'BINANCE', stamp: { registrationSha: regSha }, rows }));
  writeFileSync(join(cache, 't4-BYBIT.json'), JSON.stringify({ venue: 'BYBIT', stamp: { registrationSha: regSha }, rows: EVERY_1H.map((cell) => ({ cell, status: cell === BYBIT_READ ? 'FAIL' : 'UNDERPOWERED' })) }));
  const CR: CeilingRegistered = {
    ...CEILING_REGISTERED, t4RegistrationSha: regSha,
    t4Reads: { BINANCE: { file: 't4-BINANCE.json', sha256: shaF(join(cache, 't4-BINANCE.json')) }, BYBIT: { file: 't4-BYBIT.json', sha256: shaF(join(cache, 't4-BYBIT.json')) } },
  };
  must(beginPass({ pass: 'skeleton', venue: 'BINANCE', run, jobs, repo: '/repo', exec: gitAt(HEAD), argv: [], panelFile: panelFileOf(cache, 'BINANCE'), pairsFile: pairsFileOf(cache, 'BINANCE'), R, dir: skeletonDir(run) }));
  for (const c of COINS) writeFileSync(join(skeletonDir(run), `${c}.json`), JSON.stringify(skOf('BINANCE', c)));
  const lines: string[] = [], reads: string[] = [];
  const deps: CeilingDeps = {
    exec: gitAt(HEAD), log: (l) => lines.push(l), repo: '/repo', cacheRoot: cache, R, CR,
    runShards: async (mode, args, n) => { for (let i = 0; i < n; i++) runShardMode(mode, [...args, '--shard', String(i), '--of', String(n)], deps); },
    loadCoin: (venue, coin) => coinOf(venue, coin),
    readOfCoin: (c, ci, tf, br, side, m, seed) => { reads.push(`${c.cd.venue}:${tf}|${side}|${br.id}`); return readOfCoin(c, ci, tf, br, side, m, seed); },
  };
  return { root, cache, run, rho, R, CR, lines, reads, deps, jobs };
}
/** The check venue's T4 passes inside the run: its skeleton, and its cells pass (only BYBIT_READ cleared). */
function bybitRun(fx: Fx): void {
  const crun = checkRunOf(fx.run, 'BYBIT');
  const base = { venue: 'BYBIT', run: crun, jobs: fx.jobs, repo: '/repo', exec: gitAt(HEAD), argv: [], panelFile: panelFileOf(fx.cache, 'BYBIT'), pairsFile: pairsFileOf(fx.cache, 'BYBIT'), R: fx.R };
  must(beginPass({ ...base, pass: 'skeleton', dir: skeletonDir(crun) }));
  for (const c of COINS) writeFileSync(join(skeletonDir(crun), `${c}.json`), JSON.stringify(skOf('BYBIT', c)));
  const b = must(beginPass({ ...base, pass: 'cells', rhoFile: fx.rho, dir: PASS_DIR.cells(crun, settingsOf('cells', 'BYBIT', [], fx.R).settings!) }));
  writeFileSync(cellsFileOf(crun), JSON.stringify({ stamp: b.stamp, cells: EVERY_1H.map((k) => ({ cell: k, underpowered: k !== BYBIT_READ })) }));
}
const argvOf = (fx: Fx): string[] => ['--jobs', String(fx.jobs), '--run', fx.run];
async function stages(fx: Fx): Promise<number[]> {
  const o = { run: fx.run, jobs: fx.jobs, argv: argvOf(fx) };
  return [await fitStage(o, fx.deps), await heldoutStage(o, fx.deps), await checkStage(o, fx.deps)];
}
const out = (fx: Fx, stage: 'fit' | 'heldout' | 'check'): string => readFileSync(outFileOf(fx.run, stage), 'utf8');

describe('the fixture run, end to end (AC1.3; the shape of AC3.1)', () => {
  let a: Fx, b: Fx;
  beforeAll(async () => {
    a = fixture(2);
    expect(await stages(a)).toEqual([0, 0, 0]);
    b = fixture(3);
    expect(await stages(b)).toEqual([0, 0, 0]);
  }, 600_000);

  it('READ, exit 0: every BINANCE cell T4 read has exactly one verdict; UNDERPOWERED and INDETERMINATE cells are named, not read', () => {
    expect(a.lines[a.lines.length - 1]).toMatch(/^EXPECTANCY_CEILING_VERDICT=READ — BINANCE cells=3 /);
    const ck = JSON.parse(out(a, 'check'));
    expect(ck.rows.map((r: { cell: string }) => r.cell)).toEqual(READ);
    for (const r of ck.rows) expect(r.name).toBe(verdictName(r.verdict));
    expect(ck.notRead).toEqual({ UNDERPOWERED: UNDER, INDETERMINATE: [{ cell: INDET, reason: 'fixture: not identifiable' }] });
    expect(ck.noSource.map((x: { venue: string }) => x.venue)).toEqual(['OKX', 'BITGET']);
    expect(ck.token).toBe(a.lines[a.lines.length - 1]);
  });
  it('no cell T4 did not read is ever simulated, on any stage', () => {
    expect(a.reads.length).toBeGreaterThan(0);
    expect(new Set(a.reads)).toEqual(new Set(READ.map((k) => `BINANCE:${k}`)));
  });
  it('the blocks: the fit reads before the split, the held-out from it; the held-out excludes and counts the look-ahead past T_DIAG_END; coverage closes', () => {
    const fit = JSON.parse(out(a, 'fit')), ho = JSON.parse(out(a, 'heldout'));
    const ts = (side: number): number[] => COINS.flatMap((c) => skOf('BINANCE', c).tfs['1h'].calls.filter((x) => x[1] === side).map((x) => FX_FROM + x[0] * MIN));
    let excluded = 0;
    for (const [rows, block] of [[fit.rows, 'fit'], [ho.rows, 'heldout']] as const) {
      for (const r of rows) {
        const t = ts(r.cell.split('|')[1] === 'long' ? 0 : 1);
        const inBlock = block === 'fit' ? t.filter((x) => x < SPLIT_MS) : t.filter((x) => x >= SPLIT_MS && x + 50 * HOUR <= FX_END);
        const excl = block === 'fit' ? [] : t.filter((x) => x >= SPLIT_MS && x + 50 * HOUR > FX_END);
        expect([r.blockCalls, r.excludedLookAhead], `${block} ${r.cell}`).toEqual([inBlock.length, excl.length]);
        const dropped = Object.values(r.drops as Record<string, number>).reduce((n, v) => n + v, 0);
        expect(r.n + dropped).toBe(r.blockCalls);
        excluded += excl.length;
      }
    }
    expect(excluded).toBeGreaterThan(0);
  });
  it('the held-out plan carries the fit\'s chosen conditions and cut points, frozen, and the fit output by sha256', () => {
    const fit = JSON.parse(out(a, 'fit'));
    const plan = JSON.parse(readFileSync(join(stageDir(a.run, 'heldout'), 'plan.json'), 'utf8'));
    expect(plan.upstream.fit).toBe(sha256Hex(out(a, 'fit')));
    for (const r of fit.rows) for (const key of ['SERVED', 'NO_LAG']) {
      expect(plan.frozen[r.cell][key]).toEqual({ cond: r.fit.keys[key].chosen, cuts: r.fit.keys[key].cuts });
    }
  });
  it('a rerun (another run dir, another shard count) is byte-equal, stage by stage', () => {
    for (const s of ['fit', 'heldout', 'check'] as const) expect(out(b, s)).toBe(out(a, s));
  });
  it('the readout: every read cell, the token, K·α, the caveat beside every E; refused when the chain of outputs is broken', () => {
    const r = renderResults(a.run);
    expect(r.refuse).toBeNull();
    for (const k of READ) expect(r.md).toContain(`| ${k.replace(/\|/g, '\\|')} |`);
    expect(r.md).toContain(JSON.parse(out(a, 'check')).token);
    expect(r.md).toContain('K·α');
    expect(r.md!.split(SPREAD_CAVEAT).length - 1).toBeGreaterThanOrEqual(3);
    expect(r.md).toContain(INDET);
    const c = tmp('ceiling-render-');
    cpSync(a.run, c, { recursive: true });
    writeFileSync(outFileOf(c, 'fit'), `${out(a, 'fit')} `);
    expect(renderResults(c).refuse).toMatch(/not the fit output the held-out plan froze/);
  });
});

describe('refusals: nothing is read out of order, or outside T4\'s cells', () => {
  it('the held-out stage refuses without the fit\'s output; the check without the held-out\'s (INDETERMINATE, exit 3)', async () => {
    const fx = fixture(2);
    expect(await heldoutStage({ run: fx.run, jobs: 2, argv: argvOf(fx) }, fx.deps)).toBe(3);
    expect(fx.lines.pop()).toMatch(/^EXPECTANCY_CEILING_VERDICT=INDETERMINATE — heldout: .*the fit stage runs first/);
    expect(await checkStage({ run: fx.run, jobs: 2, argv: argvOf(fx) }, fx.deps)).toBe(3);
    expect(fx.lines.pop()).toMatch(/the heldout stage runs first/);
    expect(fx.reads).toEqual([]);
  }, 120_000);
  it('T4\'s read output: pinned by sha256, its venue and registration; on the fit venue its UNDERPOWERED cells are REGISTERED\'s, both ways', () => {
    const fx = fixture(2);
    const d = { CR: fx.CR, R: fx.R, cacheRoot: fx.cache };
    const ok = t4CellsOf('BINANCE', d);
    expect(ok.refuse).toBeNull();
    expect(ok.cells!.read).toEqual([...READ].sort());
    expect(ok.cells!.underpowered).toEqual(UNDER);
    expect(t4CellsOf('OKX', d).refuse).toMatch(/no pinned read output/);
    writeFileSync(join(fx.cache, 't4-BINANCE.json'), `${readFileSync(join(fx.cache, 't4-BINANCE.json'), 'utf8')} `);
    expect(t4CellsOf('BINANCE', d).refuse).toMatch(/sha256 .* ≠ pinned/);
    // An UNDERPOWERED cell listed as read, or one missing from the list.
    const flip = fixture(2, { t4Rows: (rows) => { rows.find((r) => r.cell === UNDER[0])!.status = 'FAIL'; } });
    expect(t4CellsOf('BINANCE', { CR: flip.CR, R: flip.R, cacheRoot: flip.cache }).refuse).toMatch(/UNDERPOWERED cells differ from REGISTERED\.underpowered/);
  }, 120_000);
  it('a T4 read that would put an UNDERPOWERED cell in the plan refuses before any shard runs', async () => {
    const fx = fixture(2, { t4Rows: (rows) => { rows.find((r) => r.cell === UNDER[0])!.status = 'FAIL'; } });
    expect(await fitStage({ run: fx.run, jobs: 2, argv: argvOf(fx) }, fx.deps)).toBe(3);
    expect(fx.lines.pop()).toMatch(/^EXPECTANCY_CEILING_VERDICT=INDETERMINATE — fit: .*UNDERPOWERED cells differ/);
    expect(fx.reads).toEqual([]);
    expect(existsSync(stageDir(fx.run, 'fit'))).toBe(false);
  }, 120_000);
});

describe('design item 8: each SERVED win is read once on BYBIT\'s held-out block, if T4 read that cell there', () => {
  let fx: Fx;
  beforeAll(async () => {
    fx = fixture(2);
    const o = { run: fx.run, jobs: 2, argv: argvOf(fx) };
    expect(await fitStage(o, fx.deps)).toBe(0);
    expect(await heldoutStage(o, fx.deps)).toBe(0);
    // A held-out output whose SERVED key wins on two cells: one T4 read on BYBIT, one it did not.
    const f = outFileOf(fx.run, 'heldout'), ho = JSON.parse(readFileSync(f, 'utf8'));
    for (const r of ho.rows) if (r.cell !== '1h|long|S2@4h') {
      r.heldout.keys.CEILING.reading.state = 'wins';
      r.heldout.keys.SERVED.reading.state = 'wins';
      r.heldout.keys.SERVED.reading.verdict = 'PASS';
    }
    writeFileSync(f, `${JSON.stringify(ho)}\n`);
  }, 600_000);

  it('with no BYBIT run to read, the check stage refuses — a win is never left unchecked', async () => {
    const c = tmp('ceiling-nocheck-');
    cpSync(fx.root, c, { recursive: true });
    const g: Fx = { ...fx, run: join(c, 'run'), lines: [], reads: [] };
    g.deps = { ...fx.deps, log: (l) => g.lines.push(l) };
    expect(await checkStage({ run: g.run, jobs: 2, argv: ['--jobs', '2', '--run', g.run] }, g.deps)).toBe(3);
    expect(g.lines.pop()).toMatch(/^EXPECTANCY_CEILING_VERDICT=INDETERMINATE — check: BYBIT: /);
  }, 120_000);
  it('the BYBIT cell is read with the frozen condition; the cell BYBIT did not read is UNREPLICATED (no BYBIT cell)', async () => {
    bybitRun(fx);
    fx.reads.length = 0;
    expect(await checkStage({ run: fx.run, jobs: 2, argv: argvOf(fx) }, fx.deps)).toBe(0);
    expect(new Set(fx.reads)).toEqual(new Set([`BYBIT:${BYBIT_READ}`]));
    const ck = JSON.parse(out(fx, 'check'));
    const by = new Map(ck.rows.map((r: { cell: string }) => [r.cell, r]));
    const won = by.get(BYBIT_READ) as { name: string; check: Reading; checkMissing: number };
    expect(won.check).not.toBeNull();
    const bybitRow = JSON.parse(readFileSync(outFileOf(checkRunOf(fx.run, 'BYBIT'), 'check'), 'utf8')).rows.find((r: { cell: string }) => r.cell === BYBIT_READ);
    expect(Number.isInteger(won.checkMissing)).toBe(true);
    expect(won.checkMissing).toBe(bybitRow.checkMissing);
    expect(won.name).toBe(won.check.state === 'wins' ? 'ROOM' : `UNREPLICATED(${won.check.state === 'fails' ? 'fails' : 'too little data'})`);
    expect((by.get('1h|short|S2@24h') as { name: string }).name).toBe('UNREPLICATED(no BYBIT cell)');
    const cplan = JSON.parse(readFileSync(join(stageDir(checkRunOf(fx.run, 'BYBIT'), 'check'), 'plan.json'), 'utf8'));
    const hplan = JSON.parse(readFileSync(join(stageDir(fx.run, 'heldout'), 'plan.json'), 'utf8'));
    expect(cplan.cells).toEqual([BYBIT_READ]);
    expect(cplan.frozen[BYBIT_READ].SERVED).toEqual(hplan.frozen[BYBIT_READ].SERVED);
    expect(existsSync(outFileOf(checkRunOf(fx.run, 'BYBIT'), 'check'))).toBe(true);
  }, 600_000);
});

// ══ the registration, bound to the code it registers (CH2) ═════════════════════════════════════════════════════════
describe('the registration names what the code runs', () => {
  const md = (): string => readFileSync(join(ROOT, CEILING_REGISTERED.path), 'utf8');
  const tableRows = (text: string, heading: RegExp): string[][] => {
    const at = text.search(heading);
    expect(at).toBeGreaterThanOrEqual(0);
    const after = text.slice(at).split('\n').slice(1);
    const end = after.findIndex((l) => /^#{1,2}\s/.test(l));
    return (end === -1 ? after : after.slice(0, end)).filter((l) => l.startsWith('|')).slice(2).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
  };
  it('§6: one row per VERDICT_ROWS entry, numbered, in the order the code applies them', () => {
    const rows = tableRows(md(), /^## 6\. Decision rule/m);
    expect(rows.map((r) => [Number(r[0]), r[1]])).toEqual(VERDICT_ROWS.map(([name], i) => [i + 1, name]));
  });
  it('the component map: one row per COMPONENTS entry, its dial in the dial cell, in order', () => {
    const rows = tableRows(md(), /^## Component map/m);
    expect(rows).toHaveLength(COMPONENTS.length);
    rows.forEach((r, i) => expect(r[1].startsWith(COMPONENTS[i].dial)).toBe(true));
  });
  it('the family, the excluded input, the split, the lookbacks, the pins and the served rule are the code\'s', () => {
    const t = md();
    expect(t).toContain(`${FAMILY.length} conditions`);
    for (const name of CEILING_REGISTERED.family.filter((n) => n === 'all' || n.startsWith('rsi:') || n.startsWith('regime:'))) expect(t).toContain(`\`${name}\``);
    for (const k of Object.keys(CEILING_REGISTERED.excluded)) expect(t).toContain(`**Excluded by name**: ${k}`);
    expect(new Date(SPLIT_MS).toISOString()).toBe('2024-01-01T00:00:00.000Z');
    expect(t).toContain('before 2024-01-01T00:00Z');
    for (const lb of SLOT_LOOKBACKS) if (lb.kind !== 'none') expect(t).toContain(`\`${lb.source}\``);
    expect(t).toContain(CEILING_REGISTERED.t4RegistrationSha);
    for (const pin of Object.values(CEILING_REGISTERED.t4Reads)) expect(t).toContain(`\`${pin.file}\` \`${pin.sha256}\``);
    expect(t).toContain(`check: ${CEILING_REGISTERED.checkVenue}, ${CEILING_REGISTERED.noSourceVenues.join(', ')}`);
    expect(t).toMatch(new RegExp(`^SERVED_RULE_STUDY: .*VERDICT_RULE_VERSION = ${VERDICT_RULE_VERSION.M}\` .*rule_config_id \`${ruleConfigId()}\``, 'm'));
  });
  it('§2 C1 discloses T4\'s read as seen and states no result of it (figures are vault-only)', () => {
    const row = md().split('\n').find((l) => l.startsWith('| C1 |'))!;
    expect(row.split('|')[2].trim()).toBe('T4\'s read of these cells on BINANCE and BYBIT: every cell\'s status, E, ΔE and bounds');
  });
  it('the LAG flag and the Hurst null are stated as the code and the live path have them', () => {
    const t = md();
    expect(t).not.toContain('falls inside the hold');
    expect(t).toContain('reaches into the hold (any shift > 0 overlaps [t, t + hold])');
    expect(t).not.toContain('is not this study\'s question');
    expect(t.match(/the live Binance and Bybit window is the same 99 closes/g)?.length).toBe(2);
  });
  it('the four §4f lines are T4\'s, byte for byte, except the fee venues this study prices', () => {
    const t = md(), t4 = readFileSync(join(ROOT, REGISTERED!.path), 'utf8');
    const line = (s: string, k: string): string => s.split('\n').find((l) => l.startsWith(`${k}:`))!;
    expect(line(t, 'BRACKET_MENU')).toBe(line(t4, 'BRACKET_MENU'));
    expect(line(t, 'BASELINE')).toBe(line(t4, 'BASELINE'));
    expect(line(t, 'BASELINE')).toContain(`seed: ${REGISTERED!.seed} · m: ${REGISTERED!.m}`);
    expect(line(t, 'FEE_TIER')).toBe(`FEE_TIER: taker · ${CEILING_REGISTERED.fitVenue}, ${CEILING_REGISTERED.checkVenue}`);
  });
});

// ══ AOE-BINANCE-REBIND-W1 (deviation 2026-12-10) A1: BINANCE's T4 read is BINANCE_REBIND's ══════════════════════════
describe('A1 T4\'s read output for BINANCE comes from BINANCE_REBIND.read — refused while null; BYBIT unchanged', () => {
  const cacheOf = (): string => mkdtempSync(join(tmpdir(), 't4pin-'));
  /** A T4 read of BINANCE under REGISTERED: every registered UNDERPOWERED cell, one read cell, on skeleton `sk`. */
  const t4Read = (sk: string): string => JSON.stringify({ venue: 'BINANCE', stamp: { registrationSha: CEILING_REGISTERED.t4RegistrationSha }, skeletonSha: sk,
    rows: [...REGISTERED!.underpowered.map((cell) => ({ cell, status: 'UNDERPOWERED' })), { cell: '1h|long|S2@4h', status: 'FAIL' }] });
  it('under REGISTERED, BINANCE is refused while a rebind\'s read is null — even with the superseded read-r2 on disk', () => {
    const cache = cacheOf();
    try {
      writeFileSync(join(cache, CEILING_REGISTERED.t4Reads.BINANCE.file), t4Read(BINANCE_REBIND.supersedes));
      const d = { CR: CEILING_REGISTERED, R: REGISTERED, cacheRoot: cache }, pending = { ...BINANCE_REBIND, read: null };
      const why = `T4 read: BINANCE is pending its rebind (${BINANCE_REBIND.path}: BINANCE_REBIND.read is null) — the superseded ${CEILING_REGISTERED.t4Reads.BINANCE.file} is never read`;
      expect(t4ReadPinOf('BINANCE', d, pending)).toEqual({ refuse: why });
      expect(t4CellsOf('BINANCE', d, pending)).toEqual({ refuse: why });
    } finally { rmSync(cache, { recursive: true, force: true }); }
  });
  it('L2: under REGISTERED, BINANCE\'s pin is BINANCE_REBIND.read (read-r3), never the superseded read-r2 — even with only read-r2 on disk', () => {
    const cache = cacheOf();
    try {
      writeFileSync(join(cache, CEILING_REGISTERED.t4Reads.BINANCE.file), t4Read(BINANCE_REBIND.supersedes));
      const d = { CR: CEILING_REGISTERED, R: REGISTERED, cacheRoot: cache };
      expect(BINANCE_REBIND.read).not.toBeNull();
      expect(BINANCE_REBIND.read!.file).toMatch(/^read-r3-BINANCE-\d{8}\.json$/);
      expect(t4ReadPinOf('BINANCE', d)).toEqual({ refuse: null, pin: BINANCE_REBIND.read });
      expect(t4ReadPinOf('BINANCE', d).pin).toBe(BINANCE_REBIND.read);
      expect(t4CellsOf('BINANCE', d)).toEqual({ refuse: `T4 read ${join(cache, BINANCE_REBIND.read!.file)}: no such file` });
      // a registration the rebind does not name keeps CEILING_REGISTERED's pin
      expect(t4ReadPinOf('BINANCE', { CR: CEILING_REGISTERED, R: null })).toEqual({ refuse: null, pin: CEILING_REGISTERED.t4Reads.BINANCE });
    } finally { rmSync(cache, { recursive: true, force: true }); }
  });
  it('a pinned rebind read is the one read, by its sha256, and only if it names the rebound skeleton', () => {
    const cache = cacheOf();
    try {
      const d = { CR: CEILING_REGISTERED, R: REGISTERED, cacheRoot: cache };
      const put = (file: string, body: string): { file: string; sha256: string } => { writeFileSync(join(cache, file), body); return { file, sha256: sha256Hex(Buffer.from(body)) }; };
      const ok = put('read-r3-BINANCE-x.json', t4Read(BINANCE_REBIND.skeletonSha));
      const got = t4CellsOf('BINANCE', d, { ...BINANCE_REBIND, read: ok });
      expect(got.refuse).toBeNull();
      expect(got.cells!.file).toBe(join(cache, ok.file));
      expect(got.cells!.read).toEqual(['1h|long|S2@4h']);
      const old = put('read-r2-BINANCE-x.json', t4Read(BINANCE_REBIND.supersedes));
      expect(t4CellsOf('BINANCE', d, { ...BINANCE_REBIND, read: old }).refuse).toBe(`T4 read ${join(cache, old.file)}: skeleton ${BINANCE_REBIND.supersedes} ≠ rebound ${BINANCE_REBIND.skeletonSha} (${BINANCE_REBIND.path})`);
      expect(t4CellsOf('BINANCE', d, { ...BINANCE_REBIND, read: { ...ok, sha256: 'e'.repeat(64) } }).refuse).toMatch(/sha256 .* ≠ pinned e{64}$/);
    } finally { rmSync(cache, { recursive: true, force: true }); }
  });
  it('BYBIT keeps CEILING_REGISTERED.t4Reads (the same pin, the same path); a venue with no pin is refused as before', () => {
    const d = { CR: CEILING_REGISTERED, R: REGISTERED, cacheRoot: '/nonexistent' };
    expect(t4ReadPinOf('BYBIT', d)).toEqual({ refuse: null, pin: CEILING_REGISTERED.t4Reads.BYBIT });
    expect(t4ReadPinOf('BYBIT', d).pin).toBe(CEILING_REGISTERED.t4Reads.BYBIT);
    expect(t4CellsOf('BYBIT', d).refuse).toBe(`T4 read /nonexistent/${CEILING_REGISTERED.t4Reads.BYBIT.file}: no such file`);
    expect(t4ReadPinOf('OKX', d).refuse).toBe('T4 read: no pinned read output for OKX');
  });
});
