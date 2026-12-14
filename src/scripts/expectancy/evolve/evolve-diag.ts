// expectancy/evolve/evolve-diag.ts — AOE-CONDITION-EVOLVE-W1 design item 2: the diagnoser.
//
// PURE: one serving condition's window (its arm-0 records and its same-bracket random arm, as the registry's one
// trades function gives them) → a state, three readings and an attribution. No I/O, no clock: `nowMs` is an argument.
//
// The engine is T4's, imported: per UTC day, over the day's strata (UTC day, venue, coin, side) in key order,
// Σ n·mean(cell), Σ n, Σ n·mean(random), Σ n (expectancy.ts `versusBaseline`'s columns, n = the stratum's scored cell
// trades); a statistic is a function of those sums (regime-challenge/paired-stats.ts `pairedStat`, regime-diag/
// engine.ts `contrast`), resampled by whole UTC days (engine.ts `bootstrap`, mulberry32 at T4's boot seed, T4's B);
// a bound is the nearest-rank percentile (dwr-cluster-edge.ts `ciLowerNearestRank`), one-sided at α.
//   subsets    a subset of the window's calls (a part, a confidence split, a label) takes, in each stratum, the FIRST
//              m·n_sub draws of the stratum's random stream (n_sub: the subset's arm-0 records there, `both` counted),
//              exactly the random arm a floor challenger draws (prefix-stable streams); its complement takes the rest.
//              A test whose subset scores nothing, has no null in a stratum, or is below T4's floors is UNREADABLE and
//              stays in its Holm family; a split with no arm-0 record on one side is UNDEFINED, not a test, out of it.
//   state      UNDERPOWERED first (the late part — the last `degradeDays` UTC days ending on `windowEndMs`'s UTC day
//              — or the days before it below T4's floors); DEGRADING when UB(ΔE_late − ΔE_early) < 0 (resampled inside
//              each part); FAILING when not degrading and UB(E) < 0; else STABLE.
//   readings   for DEGRADING or FAILING only, Holm within each family (gate-round.ts `holmSteps`):
//                payoff side (1 test)  UB(ΔE) < 0 → the side; otherwise UB(E) < 0 → the bracket and fees;
//                input (4 tests)       LB(ΔE_{conf ≥ f} − ΔE_{conf < f}) > 0 at each other FLOORS value f; it also
//                                      names the COMPONENTS entry whose decides-bit covers the most losing calls;
//                regime (4 tests)      LB(ΔE_L − ΔE_rest) > 0 per label; SEALED (registry-spec.ts `sealOf`) when the
//                                      window holds a row from 2026-11-01 and the clock is before 2027-06-16.
//   attribution the first reading that holds, in the order side, input, regime, bracket.
import { iccAnova, kishNEff, mStar } from '../../ads1/core.js';
import { ciLowerNearestRank } from '../../dwr-cluster-edge.js';
import { pairedStat } from '../../regime-challenge/paired-stats.js';
import { bootstrap, contrast, type Acc, type Ctx, type Stat } from '../../regime-diag/engine.js';
import { mulberry32 } from '../../regime-diag/rng.js';
import { COMPONENTS } from '../ceiling/ceiling-spec.js';
import { holmSteps } from '../gate/gate-round.js';
import { REGIME_ROWS_FROM_MS, REGIME_SEAL_UNTIL_MS, conditionOf, sealOf, type Condition } from '../registry/registry-spec.js';
import { ATTRIBUTION_ORDER, type ReadingName } from './evolve-spec.js';

const DAY_MS = 86_400_000;
const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** One serving condition's window. Arrays of `calls` are parallel: one entry per arm-0 record (an admitted, eligible
 *  call). `v` is the record's net R (expectancy.ts `netE` of its one trade), NaN when it is not scored (`both`). */
export interface DiagData {
  calls: { stratum: number[]; v: number[]; conf: number[]; label: number[]; mask: number[] };
  /** Per stratum id: its key (expectancy.ts's JSON stratum), its UTC day, and its random arm's net R in draw order. */
  strata: { key: string[]; day: number[]; random: number[][] };
  /** The random arm's multiple: every stratum holds m draws per arm-0 record. */
  m: number;
  /** The latest instant any record of the window reads (its last exit): the bench-only check. */
  lastMs: number;
  /** The latest entry instant of the window's calls: what `sealOf` conditions on. */
  lastRowMs: number;
}
export interface DiagOpts {
  alpha: number; B: number; seed: number; minNEff: number; minDays: number; degradeDays: number;
  windowEndMs: number; nowMs: number; floors: readonly number[]; labels: readonly string[];
}
export type State = 'DEGRADING' | 'FAILING' | 'STABLE' | 'UNDERPOWERED';
export type ReadStatus = 'READ' | 'UNREADABLE' | 'UNDEFINED' | 'SEALED';
export interface Bound { point: number; lb: number; ub: number; alpha: number }
export interface TestRecord { id: string; status: ReadStatus; reason: string; bound: Bound | null; holmAlpha: number | null; holds: boolean }
export interface ReadingRecord { name: 'payoff' | 'input' | 'regime'; status: ReadStatus; reason: string; holds: ReadingName | null; tests: TestRecord[]; component?: string | null }
export interface Diagnosis {
  refuse: string | null;
  state: State;
  reason: string;
  /** The state test's bounds: the change ΔE_late − ΔE_early and E over the window (null when not reached). */
  degrade: Bound | null;
  e: Bound | null;
  readings: ReadingRecord[];
  attribution: ReadingName | null;
}

// ── the engine ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** A mean of the two columns at `off` (Σ n·mean, Σ n); NaN with no weight. */
const meanStat = (id: string): Stat => ({
  id, m: 2, names: ['mean'], seq: new Uint8Array(0), add: () => false,
  evaluate(t, off, out, o) { out[o] = t[off + 1] > 0 ? t[off] / t[off + 1] : NaN; },
});
/** ΔE = E − E_random on four columns: outputs ΔE, E, E_random. */
const deltaStat = (id: string): Stat => pairedStat(id, meanStat('cell'), meanStat('random'), true);
/** ΔE_a − ΔE_b on eight columns: outputs θ, ΔE_a, ΔE_b. */
const diffStat = (id: string): Stat => contrast(id, pairedStat('a', meanStat('cell'), meanStat('random'), false), pairedStat('b', meanStat('cell'), meanStat('random'), false));

/** T1's `distributionMean` (expectancy.ts, private there; restated here because expectancy.ts is not written by this
 *  wave): each distinct value weighted by count ÷ n, summed in ascending value order. Two arms with one distribution in a
 *  stratum — the random arm m copies of the cell's values — give the same double, so ΔE = 0 exactly (review-1 F3). */
function distributionMean(xs: readonly number[]): number {
  const count = new Map<number, number>();
  for (const x of xs) count.set(x, (count.get(x) ?? 0) + 1);
  let s = 0;
  for (const x of [...count.keys()].sort((p, q) => p - q)) s += x * (count.get(x)! / xs.length);
  return s;
}
const lower = (xs: number[], a: number): number => ciLowerNearestRank(xs, a) ?? NaN;
const upper = (xs: number[], a: number): number => { const lo = ciLowerNearestRank(xs.map((x) => -x), a); return lo === null ? NaN : -lo; };

/** One subset's per-day columns, and what its floors and nulls need. */
interface Sub { days: Map<number, [number, number, number, number]>; v: number[]; day: number[]; noNull: number; records: number }

/** The calls of each stratum, by record index, and the strata in key order — once per diagnosis. */
interface Strata { idx: number[][]; order: number[] }
function byStratum(d: DiagData): Strata {
  const idx: number[][] = d.strata.key.map(() => []);
  d.calls.stratum.forEach((s, i) => idx[s].push(i));
  const order = d.strata.key.map((_, s) => s).sort((a, b) => (d.strata.key[a] < d.strata.key[b] ? -1 : d.strata.key[a] > d.strata.key[b] ? 1 : a - b));
  return { idx, order };
}

/** A subset's columns: `inSub` picks its calls; `prefix` — it takes the first m·n_sub draws of each stratum's stream,
 *  else the last m·n_sub (the complement of a prefix subset). */
function subOf(d: DiagData, sx: Strata, inSub: (i: number) => boolean, prefix: boolean): Sub {
  const out: Sub = { days: new Map(), v: [], day: [], noNull: 0, records: 0 };
  for (const s of sx.order) {
    const all = sx.idx[s], mine = all.filter(inSub);
    if (mine.length === 0) continue;
    out.records += mine.length;
    const draws = d.strata.random[s], take = d.m * mine.length;
    const rs = (prefix ? draws.slice(0, take) : draws.slice(draws.length - take)).filter((x) => !Number.isNaN(x));
    const cs = mine.map((i) => d.calls.v[i]).filter((x) => !Number.isNaN(x));
    if (cs.length === 0) continue;
    if (rs.length === 0) { out.noNull++; continue; }
    const n = cs.length, day = d.strata.day[s];
    for (const x of cs) { out.v.push(x); out.day.push(day); }
    const g = out.days.get(day) ?? [0, 0, 0, 0];
    g[0] += n * distributionMean(cs); g[1] += n; g[2] += n * distributionMean(rs); g[3] += n;
    out.days.set(day, g);
  }
  return out;
}

/** T4's floors on a subset (expectancy.ts versusBaseline: days, then n_eff by ADS-1's ICC); null when met. */
function floorRefusal(s: Sub, o: DiagOpts, what: string): string | null {
  const days = s.days.size;
  if (days < o.minDays) return `${what}: ${days} UTC day(s) < ${o.minDays} (T4's minDays)`;
  const keys = s.day.map(String);
  const sizes = [...keys.reduce((m, k) => m.set(k, (m.get(k) ?? 0) + 1), new Map<string, number>()).values()];
  const rho = iccAnova([...s.v], keys);
  const nEff = rho === null ? (mStar(sizes) === 1 ? s.v.length : null) : kishNEff(s.v.length, sizes, rho);
  if (nEff === null) return `${what}: n_eff is undefined (the ICC of its net R by UTC day is undefined)`;
  if (nEff < o.minNEff) return `${what}: n_eff ${nEff.toFixed(1)} < ${o.minNEff} (T4's minNEff)`;
  return null;
}

/** The bootstrap replicates of a statistic over `subs` (four columns each, in order), clusters = UTC days; `partOf`
 *  names each day's resampling stratum (one stratum when absent). Returns null when a replicate is undefined. */
function resample(subs: Sub[], stat: Stat, o: DiagOpts, partOf?: (day: number) => number): { point: Float64Array; reps: Float64Array } | null {
  const days = [...new Set(subs.flatMap((s) => [...s.days.keys()]))].sort((a, b) => a - b);
  const D = days.length, m = 4 * subs.length;
  const sums = new Float64Array(D * m), cw = new Float64Array(D), tot = new Float64Array(m), strata = new Int32Array(D);
  days.forEach((day, i) => {
    subs.forEach((s, k) => {
      const g = s.days.get(day);
      if (!g) return;
      for (let j = 0; j < 4; j++) { sums[i * m + 4 * k + j] = g[j]; tot[4 * k + j] += g[j]; }
      cw[i] += g[1];
    });
    strata[i] = partOf ? partOf(day) : 0;
  });
  const nStrata = partOf ? Math.max(...strata) + 1 : 1;
  const point = new Float64Array(stat.names.length);
  stat.evaluate(tot, 0, point, 0);
  const ctx: Ctx = { nCl: D, clOf: new Int32Array(0), strata, nStrata, w: new Float64Array(0) };
  const acc: Acc = { sums, cw, rows: 0, clusters: D, tot, point };
  const reps = bootstrap(ctx, stat, acc, o.B, mulberry32(o.seed));
  return reps.every(Number.isFinite) && point.every(Number.isFinite) ? { point, reps } : null;
}
const col = (reps: Float64Array, nOut: number, j: number): number[] => { const out: number[] = []; for (let b = j; b < reps.length; b += nOut) out.push(reps[b]); return out; };

// ── the diagnosis ───────────────────────────────────────────────────────────────────────────────────────────────────
/** The diagnosis of `parent`'s window `d`. */
export function diagnose(parent: Condition, d: DiagData, o: DiagOpts): Diagnosis {
  const base: Diagnosis = { refuse: null, state: 'UNDERPOWERED', reason: '', degrade: null, e: null, readings: [], attribution: null };
  const refuse = (why: string): Diagnosis => ({ ...base, refuse: why, reason: why });
  const n = d.calls.v.length;
  for (const k of ['stratum', 'v', 'conf', 'label', 'mask'] as const) if (d.calls[k].length !== n) return refuse(`calls.${k} holds ${d.calls[k].length} entries for ${n} records`);
  if (!(Number.isInteger(d.m) && d.m >= 1)) return refuse(`m ${d.m} is not a whole multiple ≥ 1`);
  const sx = byStratum(d), idx = sx.idx;
  for (let s = 0; s < idx.length; s++) {
    if (d.strata.random[s].length !== d.m * idx[s].length) return refuse(`stratum ${d.strata.key[s]}: ${d.strata.random[s].length} draws for ${idx[s].length} arm-0 records at m ${d.m}`);
  }
  if (!(d.lastMs <= o.windowEndMs)) return refuse(`a record reads ${new Date(d.lastMs).toISOString()}, after the bench window's end ${new Date(o.windowEndMs).toISOString()}: the generator reads bench history only`);

  // the state: the parts first, then the change, then E
  const endDay = Math.floor(o.windowEndMs / DAY_MS), lateFrom = endDay - o.degradeDays + 1;
  const dayOfCall = (i: number): number => d.strata.day[d.calls.stratum[i]];
  const late = subOf(d, sx, (i) => dayOfCall(i) >= lateFrom, true), early = subOf(d, sx, (i) => dayOfCall(i) < lateFrom, true);
  const all = subOf(d, sx, () => true, true);
  if (all.noNull > 0) return refuse(`the window has no null in ${all.noNull} stratum(s): every random entry there touched both barriers`);
  const under = floorRefusal(early, o, `the days before the last ${o.degradeDays}`) ?? floorRefusal(late, o, `the last ${o.degradeDays} UTC days`);
  if (under !== null) return { ...base, state: 'UNDERPOWERED', reason: under };
  const ch = resample([late, early], diffStat('degrade'), o, (day) => (day >= lateFrom ? 1 : 0));
  const whole = resample([all], deltaStat('all'), o);
  if (ch === null || whole === null) return refuse('a bootstrap replicate of the state test is undefined');
  const degrade: Bound = { point: ch.point[0], lb: lower(col(ch.reps, 3, 0), o.alpha), ub: upper(col(ch.reps, 3, 0), o.alpha), alpha: o.alpha };
  const eReps = col(whole.reps, 3, 1), dReps = col(whole.reps, 3, 0);
  const e: Bound = { point: whole.point[1], lb: lower(eReps, o.alpha), ub: upper(eReps, o.alpha), alpha: o.alpha };
  const st: State = degrade.ub < 0 ? 'DEGRADING' : e.ub < 0 ? 'FAILING' : 'STABLE';
  const why = st === 'DEGRADING' ? `UB(ΔE_late − ΔE_early) ${degrade.ub.toFixed(4)} < 0 at one-sided α ${o.alpha}`
    : st === 'FAILING' ? `not degrading (UB of the change ${degrade.ub.toFixed(4)} ≥ 0) and UB(E) ${e.ub.toFixed(4)} < 0 at one-sided α ${o.alpha}`
      : `not degrading (UB of the change ${degrade.ub.toFixed(4)} ≥ 0) and UB(E) ${e.ub.toFixed(4)} ≥ 0`;
  if (st === 'STABLE') return { ...base, state: st, reason: why, degrade, e };

  // the readings
  const payoff = familyOf('payoff', [{ id: 'sideRule', reps: dReps, point: whole.point[0], status: 'READ', reason: '' }], o, 'upper');
  const bracketHolds = e.ub < 0;
  payoff.holds = payoff.tests[0].holds ? 'side' : bracketHolds ? 'bracket' : null;
  payoff.reason = payoff.holds === 'side' ? `UB(ΔE) ${payoff.tests[0].bound!.ub.toFixed(4)} < 0: the side` : bracketHolds ? `UB(ΔE) ≥ 0 and UB(E) ${e.ub.toFixed(4)} < 0: the bracket and fees` : 'UB(ΔE) ≥ 0 and UB(E) ≥ 0';

  const inputTests = o.floors.map((f) => {
    const hi = subOf(d, sx, (i) => d.calls.conf[i] >= f, true), lo = subOf(d, sx, (i) => d.calls.conf[i] < f, false);
    return contrastTest(`floor ${f}`, hi, lo, `confidence ≥ ${f}`, `confidence < ${f}`, o);
  });
  const input = familyOf('input', inputTests, o, 'lower');
  input.component = componentOf(d);
  if (input.holds !== null) input.holds = 'input';

  const regime = regimeReading(parent, d, sx, o);
  const readings = [payoff, input, regime];
  const held = new Set<ReadingName>(readings.map((r) => r.holds).filter((x): x is ReadingName => x !== null));
  if (payoff.holds === 'bracket') held.add('bracket');
  const attribution = ATTRIBUTION_ORDER.find((x) => held.has(x)) ?? null;
  return { ...base, state: st, reason: why, degrade, e, readings, attribution };
}

interface Candidate { id: string; reps: number[] | null; point: number | null; status: ReadStatus; reason: string }
/** One contrast test ΔE_a − ΔE_b. UNDEFINED (named; not a test) when either side holds no arm-0 record — a fact of the
 *  calls' confidence or label, known before any outcome (review-1 F2). UNREADABLE (named) when either side scores
 *  nothing, has no null or is below the floors. */
function contrastTest(id: string, a: Sub, b: Sub, aName: string, bName: string, o: DiagOpts): Candidate {
  for (const [s, name] of [[a, aName], [b, bName]] as const) {
    if (s.records === 0) return { id, reps: null, point: null, status: 'UNDEFINED', reason: `${name}: no arm-0 record: the split is undefined on this window (not a test; it leaves the family)` };
  }
  const un = (reason: string): Candidate => ({ id, reps: null, point: null, status: 'UNREADABLE', reason });
  for (const [s, name] of [[a, aName], [b, bName]] as const) {
    if (s.v.length === 0) return un(`${name}: no scored call`);
    if (s.noNull > 0) return un(`${name}: no null in ${s.noNull} stratum(s)`);
  }
  const fl = floorRefusal(a, o, aName) ?? floorRefusal(b, o, bName);
  if (fl !== null) return un(fl);
  const r = resample([a, b], diffStat(id), o);
  if (r === null) return un('a bootstrap replicate is undefined');
  return { id, reps: col(r.reps, 3, 0), point: r.point[0], status: 'READ', reason: '' };
}

/** A family under Holm at α: `upper` tests hold when UB < 0, `lower` tests when LB > 0. An UNREADABLE test counts in
 *  the family's size and never holds; an UNDEFINED one is not a test and leaves the family. The family is UNREADABLE
 *  when no test is READ. */
function familyOf(name: ReadingRecord['name'], cands: Candidate[], o: DiagOpts, side: 'upper' | 'lower'): ReadingRecord {
  const byId = new Map(cands.map((c) => [c.id, c]));
  const passesAt = (id: string, a: number): boolean => {
    const c = byId.get(id)!;
    if (c.reps === null) return false;
    return side === 'upper' ? upper(c.reps, a) < 0 : lower(c.reps, a) > 0;
  };
  const family = cands.filter((c) => c.status !== 'UNDEFINED'), undef = cands.length - family.length;
  const h = holmSteps(family.map((c) => c.id), o.alpha, passesAt);
  const tests: TestRecord[] = cands.map((c) => {
    const a = h.finalAlpha.get(c.id) ?? null;
    const bound = c.reps === null || a === null ? null : { point: c.point as number, lb: lower(c.reps, a), ub: upper(c.reps, a), alpha: a };
    return { id: c.id, status: c.status, reason: c.reason, bound, holmAlpha: a, holds: h.passed.has(c.id) };
  });
  const readable = tests.some((t) => t.status === 'READ');
  return {
    name, status: readable ? 'READ' : 'UNREADABLE', holds: h.passed.size > 0 ? (name as ReadingName) : null, tests,
    reason: readable ? `${h.passed.size} of ${family.length} test(s) hold under Holm at α ${o.alpha}${undef > 0 ? ` (${undef} UNDEFINED, out of the family)` : ''}` : `no test is READ: ${tests.map((t) => `${t.id}: ${t.reason}`).join('; ')}`,
  };
}

/** The regime reading: one test per label, SEALED when `sealOf` seals a filter on this window. */
function regimeReading(parent: Condition, d: DiagData, sx: Strata, o: DiagOpts): ReadingRecord {
  const sealed = o.labels.map((label) => sealOf(conditionOf(parent.scope, { ...parent.dials, regime: label }, 'challenger', parent.id), { nowMs: o.nowMs, lastRowMs: d.lastRowMs, lastOutcomeMs: d.lastMs }));
  if (sealed.some((s) => s !== null)) {
    const why = `SEALED (registry-spec.ts sealOf: ${[...new Set(sealed.filter((s) => s !== null))].join(', ')}) — a regime-filter reading on rows from ${isoDay(REGIME_ROWS_FROM_MS)} waits for ${isoDay(REGIME_SEAL_UNTIL_MS)}`;
    return { name: 'regime', status: 'SEALED', reason: why, holds: null, tests: o.labels.map((l) => ({ id: l, status: 'SEALED', reason: why, bound: null, holmAlpha: null, holds: false })) };
  }
  const tests = o.labels.map((label, li) => {
    const inL = (i: number): boolean => d.calls.label[i] === li;
    return contrastTest(label, subOf(d, sx, inL, true), subOf(d, sx, (i) => !inL(i), false), `label ${label}`, `the rest of ${label}`, o);
  });
  const r = familyOf('regime', tests, o, 'lower');
  if (r.holds !== null) r.holds = 'regime';
  return r;
}

/** The COMPONENTS entry whose decides-bit covers the most losing calls (scored, net R < 0); ties by COMPONENTS order. */
function componentOf(d: DiagData): string | null {
  const counts = COMPONENTS.map(() => 0);
  d.calls.v.forEach((v, i) => {
    if (!(v < 0)) return;
    const mask = d.calls.mask[i];
    COMPONENTS.forEach((_, k) => { if (Number.isFinite(mask) && Math.floor(mask / 2 ** k) % 2 === 1) counts[k]++; });
  });
  const best = Math.max(...counts);
  return best > 0 ? COMPONENTS[counts.indexOf(best)].id : null;
}
