// AOE-CONDITION-REGISTRY-W1 (ARC-AOE-AUTOTUNE T6) — the condition registry, its one scorer, and both of its readers.
//
//   design item 1  a condition: scope + five dials; condition_id from the canonical dial JSON + REGISTRY_VERSION
//   design item 2  the one trades function: T4's sim and T1's cost; drops counted by name, never scored as 0
//   design item 3  the score row: net R, versusBaseline, the random arm sized to the subset, streak and drawdown, eras
//   design item 4  the bench replay: only cells T4 read; parity with T4's own read path; byte-equal on rerun
//   design item 5  the live nightly: the seals, the power gate, pending, the era window, an insert-only store (060)
//   design item 6  the tokens and their two-way self-tests
// Each numbered mutant of the spec's CH1 list turns at least one test here red (the evidence file records the run).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer, type AddressInfo } from 'node:net';
import { PGlite } from '@electric-sql/pglite';
import { BRACKET_MENU, bracketById } from '../../src/scripts/expectancy/brackets.js';
import { netE, versusBaseline, type Trade } from '../../src/scripts/expectancy/expectancy.js';
import { MIN_TRACKABLE_CONFIDENCE } from '../../src/lib/published-population.js';
import type { CoinData } from '../../src/scripts/expectancy/bench/bench-archive.js';
import { beginPass, registrationShaOf, sha256Hex, type Begun, type Exec } from '../../src/scripts/expectancy/bench/bench-pass.js';
import { KINDS, REC, SIDES, coinCtx, dayPool, readOfCoin, skeletonDir, skeletonLines, skeletonOfCoin, skeletonSha, sortRecords, tradesOf, type CoinSkeleton } from '../../src/scripts/expectancy/bench/bench-read.js';
import { BINANCE_REBIND, CORPUS_FROM_MS, REGISTERED, RHO_WINDOW, SERVED_FLAGS, T_DIAG_END_MS, applyServedFlags, type Registered } from '../../src/scripts/expectancy/bench/bench-spec.js';
import { CEILING_REGISTERED, REGIME_LABELS, type CeilingRegistered } from '../../src/scripts/expectancy/ceiling/ceiling-spec.js';
import { bootSeedOf, panelFileOf, pairsFileOf } from '../../src/scripts/expectancy/ceiling/ceiling-pass.js';
import {
  DIAL_ORDER, FLOORS, LIVE_FROM_MS, LIVE_SEAL_UNTIL_MS, REGIME_FILTERS, REGIME_ROWS_FROM_MS, REGIME_SEAL_UNTIL_MS, REGISTRY_VERSION,
  admits, canonicalDials, cellOf, conditionIdOf, conditionOf, dialRefusal, incumbentOf, sealOf, tradedSide, type Condition, type Dials, type Scope,
} from '../../src/scripts/expectancy/registry/registry-spec.js';
import { XREC, conditionRecsOfCoin, sortRecs, tradesOfRecs, type PathSource, type RegistryCall } from '../../src/scripts/expectancy/registry/registry-trades.js';
import { erasOf, pathStatsOf, scoreOf } from '../../src/scripts/expectancy/registry/registry-score.js';
import { benchOutOf, benchPass, benchPlanOf, benchPlanRefusal, benchSelfTest, benchTokenOf, runBenchShard, type BenchDeps } from '../../src/scripts/expectancy/registry/registry-bench.js';
import { liveRun, liveSelfTest, liveTokenOf, sealedReasonOf, type ArchiveSource, type LiveDeps, type LiveRow, type WritePlan } from '../../src/scripts/expectancy/registry/registry-live.js';
import { LIVE_ROWS_SQL, writePlan, type Db } from '../../src/scripts/expectancy/registry/registry-db.js';
import { PARITY_FIELDS as RENDER_FIELDS, renderResults } from '../../src/scripts/expectancy/registry/registry-render.js';
import { liveArchiveSource, type ArchiveIo } from '../../src/scripts/expectancy/registry/registry-archive.js';
import { localPath } from '../../src/scripts/expectancy/bench/bench-archive.js';
import { bybitPath } from '../../src/scripts/expectancy/bench/bench-bybit.js';
import { FUNDING_MAX_GAP_MS } from '../../src/scripts/expectancy/bench/bench-sim.js';
import { HOLDS_H } from '../../src/scripts/regime-diag/diag-spec.js';
import { syntheticCoin } from '../fixtures/expectancy-ceiling/synthetic-coin.js';
import { DAY, HOUR, MIN, gridInstants, lineCoin, rowsAt } from '../fixtures/condition-registry/fixtures.js';

const ROOT = join(__dirname, '..', '..');
const REG_DIR = join(ROOT, 'src', 'scripts', 'expectancy', 'registry');
const dirs: string[] = [];
const tmp = (p: string): string => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
let prior: Record<string, string | undefined> = {};
beforeAll(() => { prior = applyServedFlags(); });
afterAll(() => {
  applyServedFlags(process.env, Object.fromEntries(Object.keys(SERVED_FLAGS).map((k) => [k, prior[k] ?? null])));
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const LONG1H: Scope = { venue: 'BINANCE', tf: '1h', servedSide: 'long' };
const dials = (o: Partial<Dials> = {}): Dials => ({ sideRule: 'follow', shape: 'S2', holdH: 4, regime: 'any', floor: MIN_TRACKABLE_CONFIDENCE, ...o });

// ══ design item 1: the condition ═════════════════════════════════════════════════════════════════════════════════
describe('design item 1: a condition is one versioned row (mutants 2, 4, 5)', () => {
  it('condition_id: equal tuples give equal ids whatever the key order or origin; every dial moves it', () => {
    const s1: Scope = { venue: 'BINANCE', tf: '1h', servedSide: 'long' };
    const d1: Dials = { sideRule: 'follow', shape: 'S2', holdH: 24, regime: 'any', floor: 52 };
    const s2 = { servedSide: 'long', tf: '1h', venue: 'BINANCE' } as Scope;
    const d2 = { floor: 52, regime: 'any', holdH: 24, shape: 'S2', sideRule: 'follow' } as Dials;
    expect(canonicalDials(s2, d2)).toBe(canonicalDials(s1, d1));
    expect(conditionIdOf(s2, d2)).toBe(conditionIdOf(s1, d1));
    expect((JSON.parse(canonicalDials(s1, d1)) as Array<[string, unknown]>).map((x) => x[0])).toEqual([...DIAL_ORDER]);
    expect(conditionIdOf(s1, d1)).toBe(sha256Hex(`${canonicalDials(s1, d1)}\n${REGISTRY_VERSION}`));
    const inc = conditionOf(s1, d1);
    expect(conditionOf(s2, d2, 'challenger', inc.id).id).toBe(inc.id);
    expect(incumbentOf('BINANCE', '1h', 'long', 'S2@24h').id).toBe(inc.id);
    const moved = [
      conditionIdOf({ ...s1, venue: 'BYBIT' }, d1), conditionIdOf({ ...s1, tf: '4h' }, d1), conditionIdOf({ ...s1, servedSide: 'short' }, d1),
      conditionIdOf(s1, { ...d1, sideRule: 'fade' }), conditionIdOf(s1, { ...d1, shape: 'S3' }), conditionIdOf(s1, { ...d1, holdH: 8 }),
      conditionIdOf(s1, { ...d1, regime: 'RANGING' }), conditionIdOf(s1, { ...d1, floor: 57 }),
    ];
    expect(new Set([inc.id, ...moved]).size).toBe(moved.length + 1);
  });

  it('the bracket dial: every BRACKET_MENU pair is accepted and resolves through bracketById; any other pair is refused', () => {
    for (const b of BRACKET_MENU) {
      const c = conditionOf(LONG1H, dials({ shape: b.shape, holdH: b.holdH }));
      expect(c.bracket).toBe(bracketById(b.id));
    }
    for (const [shape, holdH] of [['S1', 12], ['S10', 24], ['X3', 4], ['S2', 0.25], ['s2', 4]] as const) {
      expect(dialRefusal(LONG1H, dials({ shape, holdH }))).toMatch(/BRACKET_MENU/);
      expect(() => conditionOf(LONG1H, dials({ shape, holdH }))).toThrow(/refused/);
    }
    expect(dialRefusal(LONG1H, dials({ holdH: '4' as unknown as number }))).not.toBeNull();
  });

  it('the floor menu is MIN_TRACKABLE_CONFIDENCE + 5k; a call at the floor is admitted, one below is not', () => {
    expect(FLOORS).toEqual([0, 1, 2, 3, 4].map((k) => MIN_TRACKABLE_CONFIDENCE + 5 * k));
    for (const f of FLOORS) {
      const c = conditionOf(LONG1H, dials({ floor: f }));
      expect(admits(c, { side: 'long', confidence: f, regime: null })).toBe(true);
      expect(admits(c, { side: 'long', confidence: f - 1, regime: null })).toBe(false);
    }
    expect(dialRefusal(LONG1H, dials({ floor: 60 }))).toMatch(/floor/);
  });

  it('the regime filter admits only its label on the served label; any admits every label and none', () => {
    expect(REGIME_FILTERS).toEqual(['any', ...REGIME_LABELS]);
    const any = conditionOf(LONG1H, dials());
    for (const r of [...REGIME_LABELS, null]) expect(admits(any, { side: 'long', confidence: 60, regime: r })).toBe(true);
    for (const label of REGIME_LABELS) {
      const c = conditionOf(LONG1H, dials({ regime: label }));
      for (const r of [...REGIME_LABELS, null]) expect(admits(c, { side: 'long', confidence: 60, regime: r })).toBe(r === label);
    }
    expect(dialRefusal(LONG1H, dials({ regime: 'TRENDING' }))).toMatch(/regime/);
  });

  it('the scope: a call on the other served side is never admitted; fade trades the opposite side', () => {
    const follow = conditionOf(LONG1H, dials()), fade = conditionOf(LONG1H, dials({ sideRule: 'fade' }));
    expect(admits(follow, { side: 'short', confidence: 90, regime: null })).toBe(false);
    expect(tradedSide(follow)).toBe('long');
    expect(tradedSide(fade)).toBe('short');
    expect(tradedSide(conditionOf({ ...LONG1H, servedSide: 'short' }, dials({ sideRule: 'fade' })))).toBe('long');
    expect(cellOf(fade)).toBe('1h|long|S2@4h');
  });

  it('refusals by name: a timeframe with no grid, a venue off the bench, a side rule off the menu, a challenger with no parent', () => {
    expect(dialRefusal({ ...LONG1H, tf: '7m' }, dials())).toMatch(/timeframe/);
    expect(dialRefusal({ ...LONG1H, venue: 'HL' }, dials())).toMatch(/venue/);
    expect(dialRefusal(LONG1H, dials({ sideRule: 'mirror' as Dials['sideRule'] }))).toMatch(/side rule/);
    expect(() => conditionOf(LONG1H, dials(), 'challenger', null)).toThrow(/parent/);
    expect(() => conditionOf(LONG1H, dials(), 'incumbent', 'x')).toThrow(/parent/);
  });
});

// ══ design item 2: the one trades function, on a line whose outcomes are known ═══════════════════════════════════
const L0 = Date.UTC(2024, 0, 1), LDAYS = 30, M = 3, SEED = 'REG-FX';
const lineCalls = (): RegistryCall[] => {
  const out: RegistryCall[] = [];
  const confs = [55, 65, 70], labels = ['TRENDING_UP', 'RANGING', null];
  for (let d = 1; d <= 26; d++) [1, 5, 9].forEach((h, j) => out.push({ key: `L${d}-${h}`, m: d * 1440 + h * 60 + 5, side: 'long', confidence: confs[j], regime: labels[j] }));
  out.push({ key: 'S1', m: 1440 + 13 * 60 + 5, side: 'short', confidence: 80, regime: null });
  return out;
};
const lineSrc = (cd: CoinData): PathSource => {
  const sk: CoinSkeleton = { venue: cd.venue, coin: cd.coin, t0Ms: cd.grid.span.t0Ms, tfs: { '1h': { decisions: 0, refused: [], calls: [] } } };
  const c = coinCtx(cd, sk, false);
  return { c, coinIdx: 0, endMs: T_DIAG_END_MS, pool: (tf, m) => dayPool(c, tf, m, new Set()) };
};
const armOf = (recs: readonly number[], arm: number): number[][] => {
  const out: number[][] = [];
  for (let i = 0; i < recs.length; i += XREC) if (recs[i] === arm) out.push(recs.slice(i, i + XREC));
  return out;
};
const dayOf = (ms: number): number => Math.floor(ms / DAY);

describe('design item 2: one trades function over T4\'s sim (mutants 1, 3, 7, 13)', () => {
  const up = lineCoin({ coin: 'AAA', fromMs: L0, days: LDAYS, slopePerMin: 1e-4 });
  const o = { m: M, seed: SEED };

  it('follow on a rising line reaches every target; fade trades short at the same entry and reaches every stop', () => {
    const follow = conditionOf(LONG1H, dials()), fade = conditionOf(LONG1H, dials({ sideRule: 'fade' }));
    const a = conditionRecsOfCoin(follow, lineCalls(), lineSrc(up), o), b = conditionRecsOfCoin(fade, lineCalls(), lineSrc(up), o);
    expect(a.admitted).toBe(78);
    expect(b.admitted).toBe(78);
    const ka = armOf(a.recs, 0), kb = armOf(b.recs, 0);
    expect(ka.length).toBe(78);
    expect(ka.every((r) => r[1] === KINDS.indexOf('target'))).toBe(true);
    expect(kb.every((r) => r[1] === KINDS.indexOf('stop'))).toBe(true);
    expect(kb.map((r) => r[5])).toEqual(ka.map((r) => r[5]));
    expect(armOf(b.recs, 1).every((r) => r[1] === KINDS.indexOf('stop'))).toBe(true);
    // exit instants: a target's exit is the end of the bar that decided; never after the hold's end.
    for (const r of ka) { expect(r[7]).toBeGreaterThan(r[5]); expect(r[7]).toBeLessThanOrEqual(r[5] + 4 * HOUR); }
  });

  it('the regime filter selects on the served label; the floor on confidence; the other served side never enters', () => {
    const tu = conditionOf(LONG1H, dials({ regime: 'TRENDING_UP' })), f62 = conditionOf(LONG1H, dials({ floor: 62 }));
    expect(conditionRecsOfCoin(tu, lineCalls(), lineSrc(up), o).admitted).toBe(26);
    expect(conditionRecsOfCoin(f62, lineCalls(), lineSrc(up), o).admitted).toBe(52);
    expect(armOf(conditionRecsOfCoin(tu, lineCalls(), lineSrc(up), o).recs, 0).length).toBe(26);
  });

  it('the random arm is sized to the subset: m · n_sub per stratum, the first m · n_sub draws of the incumbent\'s stream', () => {
    const inc = conditionOf(LONG1H, dials()), f62 = conditionOf(LONG1H, dials({ floor: 62 }));
    const a = conditionRecsOfCoin(inc, lineCalls(), lineSrc(up), o), b = conditionRecsOfCoin(f62, lineCalls(), lineSrc(up), o);
    const byDay = (recs: number[][]): Map<number, number[]> => {
      const m = new Map<number, number[]>();
      for (const r of recs) m.set(dayOf(r[5]), [...(m.get(dayOf(r[5])) ?? []), r[5]]);
      return m;
    };
    const ca = byDay(armOf(a.recs, 0)), ra = byDay(armOf(a.recs, 1)), cb = byDay(armOf(b.recs, 0)), rb = byDay(armOf(b.recs, 1));
    expect([...cb.keys()]).toEqual([...ca.keys()]);
    for (const [d, cells] of cb) {
      expect(rb.get(d)!.length).toBe(M * cells.length);
      expect(ra.get(d)!.length).toBe(M * ca.get(d)!.length);
      expect(rb.get(d)).toEqual(ra.get(d)!.slice(0, M * cells.length));
    }
  });

  it('a dropped trade is counted by name and never scored as 0', () => {
    // Day 2's 01:05 call: a missing minute inside its 4 h hold.
    const gapAt = 2 * 1440 + 1 * 60 + 5 + 30;
    const holed = lineCoin({ coin: 'AAA', fromMs: L0, days: LDAYS, slopePerMin: 1e-4, gaps: [gapAt] });
    const inc = conditionOf(LONG1H, dials());
    const r = conditionRecsOfCoin(inc, lineCalls(), lineSrc(holed), o);
    expect(r.drops).toEqual({ path_gap: 1 });
    expect(armOf(r.recs, 0).length).toBe(77);
    expect(r.keys.filter((k) => k === 'L2-1')).toEqual([]);
    const s = sortRecs(Float64Array.from(r.recs), r.keys);
    const t = tradesOfRecs(s.recs, 0, inc, ['AAA'], 0.05);
    expect(t.trades.length).toBe(77);
    const e = netE(t.trades);
    expect(e.n).toBe(77);
    expect(e.counts.target).toBe(77);
    expect(e.e).toBeCloseTo(t.trades.map((x) => netE([x]).e).reduce((a, x) => a + x, 0) / 77, 12);
    expect(e.e).toBeGreaterThan(1);
  });

  it('records sort in T4\'s canonical order (entry, coin, arm, kind, stop, mark, funding), keys follow their records', () => {
    const inc = conditionOf(LONG1H, dials());
    const r = conditionRecsOfCoin(inc, lineCalls(), lineSrc(up), o);
    const s = sortRecs(Float64Array.from(r.recs), r.keys);
    const seven = new Float64Array((s.recs.length / XREC) * REC);
    for (let i = 0, j = 0; i < s.recs.length; i += XREC, j += REC) seven.set(s.recs.subarray(i, i + REC), j);
    const t4 = new Float64Array((r.recs.length / XREC) * REC);
    for (let i = 0, j = 0; i < r.recs.length; i += XREC, j += REC) t4.set(r.recs.slice(i, i + REC), j);
    expect([...seven]).toEqual([...sortRecords(t4)]);
    const keyOf = new Map(r.keys.map((k, i) => [k, r.recs[i * XREC + 5]] as const));
    s.keys.forEach((k, i) => { if (!k.includes('#')) expect(s.recs[i * XREC + 5]).toBe(keyOf.get(k)); });
  });
});

// ══ design item 3: the score row ═════════════════════════════════════════════════════════════════════════════════
const tradeOf = (kind: Trade['kind'], markPct: number | null, entryMs: number, coin = 'AAA'): Trade =>
  ({ kind, stopPct: 1, markPct, bracket: 'S2@4h', k: 2, venue: 'BINANCE', coin, side: 'long', tier: 'taker', slippagePct: 0.05, fundingR: 0, entryMs });

describe('design item 3: the score row (mutants 6, 12)', () => {
  it('net R, never gross: a timeout above entry but under its cost is a loss and extends a streak; drawdown in net R', () => {
    const t0 = Date.UTC(2024, 0, 2);
    // In entry order: target, timeout +0.1 %, timeout +0.1 %, stop. In exit order the stop comes second.
    const ts = [tradeOf('target', null, t0), tradeOf('timeout', 0.1, t0 + HOUR), tradeOf('timeout', 0.1, t0 + 2 * HOUR), tradeOf('stop', null, t0 + 3 * HOUR)];
    const exits = [t0 + 3 * HOUR, t0 + 5 * HOUR, t0 + 6 * HOUR, t0 + 3.5 * HOUR];
    const net = ts.map((t) => netE([t]).e);
    expect(net[1]).toBeLessThan(0);
    const ps = pathStatsOf(ts, exits);
    // exit order: target (+), stop (−), timeout (−), timeout (−) → a streak of 3, drawdown = stop + two timeouts.
    expect(ps.maxLosingStreak).toBe(3);
    expect(ps.maxDrawdownR).toBeCloseTo(-(net[3] + net[1] + net[2]), 12);
    // a `both` has no R: it neither extends nor breaks a streak.
    const withBoth = pathStatsOf([...ts, tradeOf('both', null, t0 + 4 * HOUR)], [...exits, t0 + 5.5 * HOUR]);
    expect(withBoth).toEqual(ps);
  });

  it('scoreOf reads versusBaseline (T1) and adds both upper bounds, the streak and the drawdown; 1d is NOT_IDENTIFIABLE', () => {
    const up = lineCoin({ coin: 'AAA', fromMs: L0, days: LDAYS, slopePerMin: 1e-4 });
    const inc = conditionOf(LONG1H, dials());
    const r = conditionRecsOfCoin(inc, lineCalls(), lineSrc(up), { m: M, seed: SEED });
    const s = sortRecs(Float64Array.from(r.recs), r.keys);
    const cell = tradesOfRecs(s.recs, 0, inc, ['AAA'], 0.05), rand = tradesOfRecs(s.recs, 1, inc, ['AAA'], 0.05);
    const opts = { minNEff: 1, minDays: 20, B: 200, seed: 7 };
    const v = versusBaseline(cell.trades, rand.trades, opts);
    const sc = scoreOf(cell.trades, cell.exits, rand.trades, '1h', opts);
    expect(sc.status).toBe('READ');
    for (const k of ['n', 'nEff', 'days', 'e', 'lbE', 'ubE', 'eRandom', 'deltaE', 'lbDeltaE', 'ubDeltaE', 'nRandom'] as const) expect(sc[k]).toBe(v[k]);
    expect(sc.e).toBeLessThan(2);
    expect(sc.maxLosingStreak).toBe(0);
    const d1 = scoreOf(cell.trades, cell.exits, rand.trades, '1d', opts);
    expect(d1.status).toBe('INDETERMINATE');
    expect(d1.reason).toMatch(/NOT_IDENTIFIABLE/);
    expect(d1.e).toBe(netE(cell.trades).e);
  });

  it('eras: a maximal run of one rule_config_id in served order across every cell; a revert opens a new era; NULL by version', () => {
    const rows = [
      { id: 1, createdAt: 100, ruleConfigId: null, verdictRuleVersion: 2 },
      { id: 2, createdAt: 101, ruleConfigId: 'A', verdictRuleVersion: 2 },
      { id: 4, createdAt: 102, ruleConfigId: 'A', verdictRuleVersion: 2 },
      { id: 3, createdAt: 102, ruleConfigId: 'B', verdictRuleVersion: 3 },
      { id: 5, createdAt: 103, ruleConfigId: 'B', verdictRuleVersion: 3 },
      { id: 6, createdAt: 104, ruleConfigId: 'A', verdictRuleVersion: 2 },
    ];
    const e = erasOf(rows);
    // served order (created_at, id): 1, 2, 3, 4, 5, 6 → A, B, A, B, A over the registry rows.
    expect(e.get(1)).toBe('pre-registry:v2');
    expect([2, 3, 4, 5, 6].map((id) => e.get(id))).toEqual(['e1:A', 'e2:B', 'e3:A', 'e4:B', 'e5:A']);
    expect(erasOf([...rows].reverse())).toEqual(e);
  });
});

// ══ design item 2 + 4: parity with T4's own read path, on the served skeleton ════════════════════════════════════
const FX_FROM = Date.UTC(2023, 9, 1), FX_END = Date.UTC(2024, 2, 1);
const COINS = ['AAA', 'BBB'];
const SEEDS: Record<string, number> = { 'BINANCE|AAA': 1, 'BINANCE|BBB': 2 };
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
const FX_OPTS = { m: 2, seed: 'REG-FX', B: 100, minNEff: 1, minDays: 20, slip: 0.05 };

/** T4's read of one cell, exactly as bench-pass.ts readPass composes it: readOfCoin per coin, sortRecords, tradesOf. */
function t4Cell(cell: string): { recs7: Float64Array; v: ReturnType<typeof versusBaseline>; drops: Record<string, number> } {
  const [tf, side, bid] = cell.split('|');
  const br = bracketById(bid)!, all: number[] = [], drops: Record<string, number> = {};
  COINS.forEach((coin, ci) => {
    const c = coinCtx(coinOf('BINANCE', coin), skOf('BINANCE', coin), br.sigma);
    const r = readOfCoin(c, ci, tf, br, side as Trade['side'], FX_OPTS.m, FX_OPTS.seed);
    for (const x of r.recs) all.push(x);
    for (const [k, v] of Object.entries(r.drops)) drops[k] = (drops[k] ?? 0) + (v ?? 0);
  });
  const recs7 = sortRecords(Float64Array.from(all));
  const v = versusBaseline(tradesOf(recs7, 0, br, COINS, side as Trade['side'], FX_OPTS.slip), tradesOf(recs7, 1, br, COINS, side as Trade['side'], FX_OPTS.slip),
    { minNEff: FX_OPTS.minNEff, minDays: FX_OPTS.minDays, B: FX_OPTS.B, seed: bootSeedOf(FX_OPTS.seed) });
  return { recs7, v, drops };
}
/** The registry's read of the incumbent of one cell, through the one trades function. */
function registryCell(cell: string): { recs7: Float64Array; sc: ReturnType<typeof scoreOf>; drops: Record<string, number> } {
  const [tf, side, bid] = cell.split('|');
  const cond = incumbentOf('BINANCE', tf, side as Trade['side'], bid);
  const all: number[] = [], keys: string[] = [], drops: Record<string, number> = {};
  COINS.forEach((coin, ci) => {
    const sk = skOf('BINANCE', coin), c = coinCtx(coinOf('BINANCE', coin), sk, cond.bracket.sigma);
    const calls: RegistryCall[] = sk.tfs[tf].calls.map(([m, s, conf]) => ({ key: `${coin}|${m}`, m, side: SIDES[s], confidence: conf, regime: null }));
    const r = conditionRecsOfCoin(cond, calls, { c, coinIdx: ci, endMs: T_DIAG_END_MS, pool: (t, m) => dayPool(c, t, m, new Set(sk.tfs[t].refused)) }, { m: FX_OPTS.m, seed: FX_OPTS.seed });
    for (const x of r.recs) all.push(x);
    for (const x of r.keys) keys.push(x);
    for (const [k, v] of Object.entries(r.drops)) drops[k] = (drops[k] ?? 0) + (v ?? 0);
  });
  const s = sortRecs(Float64Array.from(all), keys);
  const recs7 = new Float64Array((s.recs.length / XREC) * REC);
  for (let i = 0, j = 0; i < s.recs.length; i += XREC, j += REC) recs7.set(s.recs.subarray(i, i + REC), j);
  const cell0 = tradesOfRecs(s.recs, 0, cond, COINS, FX_OPTS.slip), rand = tradesOfRecs(s.recs, 1, cond, COINS, FX_OPTS.slip);
  const sc = scoreOf(cell0.trades, cell0.exits, rand.trades, tf, { minNEff: FX_OPTS.minNEff, minDays: FX_OPTS.minDays, B: FX_OPTS.B, seed: bootSeedOf(FX_OPTS.seed) });
  return { recs7, sc, drops };
}
const PARITY_FIELDS = ['n', 'nEff', 'days', 'e', 'lbE', 'ubE', 'eRandom', 'deltaE', 'lbDeltaE', 'ubDeltaE', 'nRandom'] as const;

describe('parity: the incumbent through the registry equals T4\'s read of its cell, record for record', () => {
  for (const cell of ['1h|long|S2@4h', '1h|short|S2@24h', '1h|long|S5@8h', '1h|short|X2@0.5h']) {
    it(`${cell}: the same records in the same order, the same drops, the same versusBaseline fields`, () => {
      const a = t4Cell(cell), b = registryCell(cell);
      expect(b.recs7.length).toBeGreaterThan(0);
      expect([...b.recs7]).toEqual([...a.recs7]);
      expect(b.drops).toEqual(a.drops);
      for (const k of PARITY_FIELDS) expect(b.sc[k]).toBe(a.v[k]);
    }, 120_000);
  }
});

// ══ design item 4: the bench replay, inside T4's contract ════════════════════════════════════════════════════════
const HEAD = 'c'.repeat(40);
const gitAt = (head: string): Exec => (_cmd, args) => {
  if (args.includes('rev-parse')) return `${head}\n`;
  if (args.includes('merge-base')) return '';
  if (args.includes('status')) return '';
  throw new Error(`unexpected git ${args.join(' ')}`);
};
const EVERY_1H = BRACKET_MENU.flatMap((b) => SIDES.map((s) => `1h|${s}|${b.id}`));
const READ = ['1h|long|S2@4h', '1h|long|S5@8h', '1h|short|S2@24h'];
const INDET = '1h|long|S2@0.5h';
const UNDER = EVERY_1H.filter((k) => !READ.includes(k) && k !== INDET).sort();
const SPOT = { from: new Date(RHO_WINDOW.fromMs).toISOString(), to: new Date(RHO_WINDOW.endMs).toISOString(), source: 'Binance spot 1m, COIN+USDT', fundingR: 0 };
const must = (b: Begun): Begun => { if (b.refuse !== null) throw new Error(`fixture: ${b.refuse}`); return b; };
const shaF = (f: string): string => sha256Hex(readFileSync(f));

interface Fx { root: string; cache: string; run: string; R: Registered; CR: CeilingRegistered; lines: string[]; deps: BenchDeps; jobs: number }
function benchFixture(jobs: number): Fx {
  const root = tmp('registry-fx-'), cache = join(root, 'cache'), run = join(root, 'run');
  mkdirSync(cache, { recursive: true });
  writeFileSync(panelFileOf(cache, 'BINANCE'), `${COINS.join('\n')}\n`);
  writeFileSync(pairsFileOf(cache, 'BINANCE'), COINS.map((c) => `${c}|1h|4\n`).join(''));
  const rho = join(cache, 'rho.json');
  writeFileSync(rho, JSON.stringify({ window: SPOT, K: 4, rho: {} }));
  const R: Registered = {
    path: 'audits/fixture.md', m: FX_OPTS.m, seed: FX_OPTS.seed, B: FX_OPTS.B, minNEff: FX_OPTS.minNEff, minDays: FX_OPTS.minDays, rhoK: 4,
    windows: { corpusFromMs: CORPUS_FROM_MS, tDiagEndMs: FX_END, rhoFromMs: RHO_WINDOW.fromMs, rhoEndMs: RHO_WINDOW.endMs },
    slippagePct: { BINANCE: FX_OPTS.slip }, skeletonSha: skeletonSha(skeletonLines(COINS.map((c) => skOf('BINANCE', c)))), deltaR: 0.1,
    underpowered: UNDER, rhoSha256: shaF(rho),
    inputs: { BINANCE: { panel: shaF(panelFileOf(cache, 'BINANCE')), pairs: shaF(pairsFileOf(cache, 'BINANCE')) } },
  };
  const regSha = registrationShaOf(R);
  const rows = [...READ.map((cell) => ({ cell, status: 'FAIL' })), { cell: INDET, status: 'INDETERMINATE', reason: 'fixture: not identifiable' }, ...UNDER.map((cell) => ({ cell, status: 'UNDERPOWERED' }))];
  writeFileSync(join(cache, 't4-BINANCE.json'), JSON.stringify({ venue: 'BINANCE', stamp: { registrationSha: regSha }, rows }));
  const CR: CeilingRegistered = { ...CEILING_REGISTERED, t4RegistrationSha: regSha, t4Reads: { BINANCE: { file: 't4-BINANCE.json', sha256: shaF(join(cache, 't4-BINANCE.json')) } } };
  must(beginPass({ pass: 'skeleton', venue: 'BINANCE', run, jobs, repo: '/repo', exec: gitAt(HEAD), argv: [], panelFile: panelFileOf(cache, 'BINANCE'), pairsFile: pairsFileOf(cache, 'BINANCE'), R, dir: skeletonDir(run) }));
  for (const c of COINS) writeFileSync(join(skeletonDir(run), `${c}.json`), JSON.stringify(skOf('BINANCE', c)));
  const lines: string[] = [];
  const deps: BenchDeps = {
    exec: gitAt(HEAD), log: (l) => lines.push(l), repo: '/repo', cacheRoot: cache, R, CR,
    runShards: async (mode, args, n) => { for (let i = 0; i < n; i++) runBenchShard(mode, [...args, '--shard', String(i), '--of', String(n)], deps); },
    loadCoin: (venue, coin) => coinOf(venue, coin),
  };
  return { root, cache, run, R, CR, lines, deps, jobs };
}
const benchArgv = (fx: Fx): string[] => ['--jobs', String(fx.jobs), '--run', fx.run, '--venue', 'BINANCE'];

describe('design item 4: the bench replay — only cells T4 read, byte-equal on rerun (mutant 8, AC1.3)', () => {
  let a: Fx, b: Fx;
  beforeAll(async () => {
    a = benchFixture(2);
    expect(await benchPass({ venue: 'BINANCE', run: a.run, jobs: a.jobs, argv: benchArgv(a) }, a.deps)).toBe(0);
    b = benchFixture(3);
    expect(await benchPass({ venue: 'BINANCE', run: b.run, jobs: b.jobs, argv: benchArgv(b) }, b.deps)).toBe(0);
  }, 600_000);

  it('READ, exit 0; one incumbent row per cell T4 read; UNDERPOWERED and INDETERMINATE cells named, not read', () => {
    expect(a.lines[a.lines.length - 1]).toMatch(/^CONDITION_REGISTRY_VERDICT=READ — BINANCE conditions=3 /);
    const out = JSON.parse(readFileSync(benchOutOf(a.run, 'BINANCE'), 'utf8'));
    expect(out.rows.map((r: { cell: string }) => r.cell)).toEqual(READ);
    expect(out.rows.every((r: { origin: string }) => r.origin === 'incumbent')).toBe(true);
    expect(out.notRead.UNDERPOWERED).toEqual(UNDER);
    expect(out.notRead.INDETERMINATE).toEqual([{ cell: INDET, reason: 'fixture: not identifiable' }]);
    expect(out.rows.every((r: { costBasis: string }) => /§4\.4/.test(r.costBasis))).toBe(true);
  });

  it('AC1.3: two runs in fresh dirs, on different shard counts, are byte-equal', () => {
    expect(readFileSync(benchOutOf(b.run, 'BINANCE'), 'utf8')).toBe(readFileSync(benchOutOf(a.run, 'BINANCE'), 'utf8'));
  });

  it('pass-level parity: each row equals T4\'s read of its cell (records, drops, every versusBaseline field)', () => {
    const out = JSON.parse(readFileSync(benchOutOf(a.run, 'BINANCE'), 'utf8'));
    for (const row of out.rows) {
      const t4 = t4Cell(row.cell);
      for (const k of PARITY_FIELDS) expect([row.cell, k, row[k] ?? null]).toEqual([row.cell, k, Number.isFinite(t4.v[k]) || t4.v[k] === null ? t4.v[k] : null]);
      expect(row.drops).toEqual(Object.fromEntries(Object.entries(t4.drops).sort(([x], [y]) => (x < y ? -1 : 1))));
    }
  }, 120_000);

  it('a plan naming a cell T4 did not read is refused, by the parent and by every shard', () => {
    const plan = benchPlanOf('BINANCE', READ);
    expect(plan.map(cellOf)).toEqual(READ);
    const under = new Set(UNDER);
    expect(benchPlanRefusal(plan, { read: READ }, under)).toBeNull();
    expect(benchPlanRefusal([...plan, incumbentOf('BINANCE', '1h', 'long', 'S2@72h')], { read: READ }, under)).toMatch(/T4 did not read/);
    expect(benchPlanRefusal([...plan, incumbentOf('BINANCE', '1h', 'long', 'S2@0.5h')], { read: READ }, under)).toMatch(/T4 did not read/);
    expect(benchPlanRefusal([conditionOf(LONG1H, dials({ regime: 'RANGING' }))], { read: READ }, under)).toMatch(/regime/);
    // A shard refuses a plan file that names one.
    const fx = benchFixture(2);
    const dir = join(fx.run, 'registry-bench');
    return benchPass({ venue: 'BINANCE', run: fx.run, jobs: 2, argv: benchArgv(fx) }, fx.deps).then((code) => {
      expect(code).toBe(0);
      const pf = join(dir, 'plan.json');
      const p = JSON.parse(readFileSync(pf, 'utf8'));
      p.conditions.push({ venue: 'BINANCE', tf: '1h', servedSide: 'long', sideRule: 'follow', shape: 'S2', holdH: 72, regime: 'any', floor: 52, origin: 'incumbent', parentId: null });
      writeFileSync(pf, `${JSON.stringify(p)}\n`);
      expect(() => runBenchShard('bench-sim-shard', ['--run', fx.run, '--venue', 'BINANCE', '--hold', '72', '--shard', '0', '--of', '2'], fx.deps)).toThrow(/refused/);
    });
  }, 600_000);

  it('the bench refuses with INDETERMINATE (exit 3), never a throw, when T4\'s binding does not hold', async () => {
    const fx = benchFixture(2);
    const lines: string[] = [];
    const code = await benchPass({ venue: 'BINANCE', run: fx.run, jobs: 2, argv: benchArgv(fx) }, { ...fx.deps, log: (l) => lines.push(l), CR: { ...fx.CR, t4RegistrationSha: 'f'.repeat(64) } });
    expect(code).toBe(3);
    expect(lines[lines.length - 1]).toMatch(/^CONDITION_REGISTRY_VERDICT=INDETERMINATE — /);
    expect(existsSync(benchOutOf(fx.run, 'BINANCE'))).toBe(false);
  });
});

/** A one-member stored zip, as unzipSingle reads it. */
const zipOf = (name: string, data: Buffer): Buffer => {
  const n = Buffer.from(name);
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(data.length, 24); cd.writeUInt16LE(n.length, 28);
  const eo = Buffer.alloc(22);
  eo.writeUInt32LE(0x06054b50, 0); eo.writeUInt16LE(1, 8); eo.writeUInt16LE(1, 10); eo.writeUInt32LE(46 + n.length, 12); eo.writeUInt32LE(30 + n.length + data.length, 16);
  return Buffer.concat([lh, n, data, cd, n, eo]);
};
const minutes = (fromMs: number, toMs: number): number[] => { const o: number[] = []; for (let t = fromMs; t < toMs; t += MIN) o.push(t); return o; };

// ══ design item 5: the live nightly ══════════════════════════════════════════════════════════════════════════════
const LIVE_D0 = Date.UTC(2026, 11, 6), LIVE_DAYS = 26;
const FX_R: Registered = {
  path: 'audits/fixture.md', m: 2, seed: 'REG-LIVE-FX', B: 100, minNEff: 1, minDays: 20, rhoK: 4,
  windows: { corpusFromMs: CORPUS_FROM_MS, tDiagEndMs: T_DIAG_END_MS, rhoFromMs: RHO_WINDOW.fromMs, rhoEndMs: RHO_WINDOW.endMs },
  slippagePct: { BINANCE: 0.05, BYBIT: 0.05 }, skeletonSha: '', deltaR: 0.1, underpowered: [], rhoSha256: '', inputs: {},
};
const RHO = { 'long|S2@0.5h': { upper: 0 }, 'short|S2@0.5h': { upper: 0 }, 'short|S2@4h': { upper: 0 } };
const POWERED = incumbentOf('BINANCE', '5m', 'long', 'S2@0.5h');
const THIN = incumbentOf('BINANCE', '5m', 'short', 'S2@0.5h');
const REGIME = conditionOf({ venue: 'BINANCE', tf: '5m', servedSide: 'long' }, dials({ holdH: 0.5, regime: 'TRENDING_UP' }), 'challenger', POWERED.id);

function liveRows(o: { from?: number; days?: number; configAt?: (t: number) => string | null } = {}): LiveRow[] {
  const from = o.from ?? LIVE_D0, days = o.days ?? LIVE_DAYS;
  const longs = rowsAt(gridInstants(from, from + days * DAY, 5, 2), {
    id0: 1, coin: 'AAA', signal: 'BUY', confidence: 60, timeframe: '5m', exchange: 'BINANCE', regime: null, ruleConfigId: 'cfgA', verdictRuleVersion: 2,
    configAt: o.configAt, regimeAt: (_t, i) => REGIME_LABELS[i % REGIME_LABELS.length],
  });
  // THIN: one short call a day on 21 days — over the day floor, under the power δ needs (multiple > 1).
  const shorts = rowsAt(Array.from({ length: 21 }, (_, i) => from + (2 + i) * DAY + 7 * HOUR + 2 * MIN), {
    id0: 1_000_000, coin: 'BBB', signal: 'SELL', confidence: 70, timeframe: '5m', exchange: 'BINANCE', regime: null, ruleConfigId: 'cfgA', verdictRuleVersion: 2, configAt: o.configAt,
  });
  const okx = rowsAt(gridInstants(from, from + DAY, 60, 5), { id0: 2_000_000, coin: 'AAA', signal: 'BUY', confidence: 60, timeframe: '1h', exchange: 'OKX', regime: null, ruleConfigId: 'cfgA', verdictRuleVersion: 2, configAt: o.configAt });
  const holds = rowsAt(gridInstants(from, from + DAY, 60, 5), { id0: 3_000_000, coin: 'AAA', signal: 'HOLD', confidence: 60, timeframe: '1h', exchange: 'BINANCE', regime: null, ruleConfigId: 'cfgA', verdictRuleVersion: 2, configAt: o.configAt });
  return [...longs, ...shorts, ...okx, ...holds];
}
const LIVE_SEEDS: Record<string, number> = { AAA: 31, BBB: 32 };
function fakeArchive(): ArchiveSource & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async load(venue, coin, fromMs, wantEndMs) {
      calls.push(`${venue}|${coin}|${fromMs}|${wantEndMs}`);
      return { cd: syntheticCoin({ coin, seed: LIVE_SEEDS[coin], fromMs, toMs: wantEndMs, venue }), availEndMs: wantEndMs, why: '' };
    },
  };
}
function liveDeps(o: Partial<LiveDeps> & { nowMs: number }): LiveDeps & { lines: string[]; written: WritePlan[] } {
  const lines: string[] = [], written: WritePlan[] = [];
  return {
    source: 'db', rows: liveRows(), conditions: [POWERED, THIN, REGIME], archive: fakeArchive(), rho: RHO, R: FX_R,
    write: async (p) => { written.push(p); return { conditions: p.conditions.length, trades: p.items.reduce((n, x) => n + x.trades.length, 0), scores: p.items.length }; },
    log: (l) => lines.push(l), lines, written, ...o,
  } as LiveDeps & { lines: string[]; written: WritePlan[] };
}
const itemOf = (p: WritePlan, c: Condition) => p.items.find((x) => x.score.conditionId === c.id)!;

describe('design item 5: the seals, refused in code (mutants 9, 10)', () => {
  it('sealOf at the boundaries: no live outcome before 2027-01-17T10:00Z; no regime filter on rows ≥ 2026-11-01 before 2027-06-16', () => {
    const any = conditionOf(LONG1H, dials()), reg = conditionOf(LONG1H, dials({ regime: 'RANGING' }));
    const live = (nowMs: number) => ({ nowMs, lastRowMs: nowMs, lastOutcomeMs: nowMs });
    expect(LIVE_SEAL_UNTIL_MS).toBe(Date.parse('2027-01-17T10:00:00Z'));
    expect(REGIME_SEAL_UNTIL_MS).toBe(Date.parse('2027-06-16T00:00:00Z'));
    expect(REGIME_ROWS_FROM_MS).toBe(Date.parse('2026-11-01T00:00:00Z'));
    expect(LIVE_FROM_MS).toBe(Date.parse('2026-12-05T03:10:03Z'));
    expect(sealOf(any, live(LIVE_SEAL_UNTIL_MS - 1))).toBe('date');
    expect(sealOf(any, live(LIVE_SEAL_UNTIL_MS))).toBeNull();
    // the boundary pair, by the instant itself (AOE-LIVE-SEAL-LIFT-W1): sealed to the last millisecond before the lift
    expect(sealOf(any, live(Date.parse('2027-01-17T09:59:59.999Z')))).toBe('date');
    expect(sealOf(any, live(Date.parse('2027-01-17T10:00:00Z')))).toBeNull();
    expect(sealedReasonOf('date')).toBe('sealed (date) until 2027-01-17T10:00:00.000Z');
    expect(sealOf(reg, live(LIVE_SEAL_UNTIL_MS))).toBe('regime');
    expect(sealOf(reg, live(REGIME_SEAL_UNTIL_MS - 1))).toBe('regime');
    expect(sealOf(reg, live(REGIME_SEAL_UNTIL_MS))).toBeNull();
    // A window that ends by T_DIAG_END, of rows before 2026-11-01, is under neither seal at any time.
    const old = { nowMs: Date.UTC(2026, 11, 5), lastRowMs: T_DIAG_END_MS - 4 * DAY, lastOutcomeMs: T_DIAG_END_MS };
    expect(sealOf(any, old)).toBeNull();
    expect(sealOf(reg, old)).toBeNull();
    expect(sealOf(any, { ...old, lastOutcomeMs: T_DIAG_END_MS + 1 })).toBe('date');
    expect(sealOf(reg, { ...old, nowMs: LIVE_SEAL_UNTIL_MS, lastRowMs: REGIME_ROWS_FROM_MS, lastOutcomeMs: REGIME_ROWS_FROM_MS })).toBe('regime');
  });

  it('before 2027-01-17T10:00Z the live run is SEALED: exit 3, no archive read, no row written — a condition with no call too (the clock seals, not the rows)', async () => {
    const NOCALLS = incumbentOf('BYBIT', '5m', 'long', 'S2@0.5h');
    const d = liveDeps({ nowMs: LIVE_SEAL_UNTIL_MS - MIN, conditions: [POWERED, THIN, REGIME, NOCALLS] });
    const r = await liveRun(d);
    expect(r.code).toBe(3);
    expect(r.line).toMatch(/^CONDITION_SCORER_VERDICT=SEALED — /);
    expect((d.archive as ReturnType<typeof fakeArchive>).calls).toEqual([]);
    expect(d.written).toEqual([]);
    expect(r.counts.SEALED).toBe(4);
    expect(itemOf(r.plan, NOCALLS).score.status).toBe('SEALED');
  });

  it('from 2027-01-17T10:00Z it reads; a regime-filter condition stays SEALED until 2027-06-16, then reads', async () => {
    const at = await liveRun(liveDeps({ nowMs: LIVE_SEAL_UNTIL_MS }));
    expect(at.line).toMatch(/^CONDITION_SCORER_VERDICT=WROTE — /);
    expect(itemOf(at.plan, REGIME).score.status).toBe('SEALED');
    expect(itemOf(at.plan, REGIME).trades).toEqual([]);
    expect(itemOf(at.plan, POWERED).score.status).not.toBe('SEALED');
    const later = await liveRun(liveDeps({ nowMs: REGIME_SEAL_UNTIL_MS - MIN }));
    expect(itemOf(later.plan, REGIME).score.status).toBe('SEALED');
    const lifted = await liveRun(liveDeps({ nowMs: REGIME_SEAL_UNTIL_MS }));
    expect(itemOf(lifted.plan, REGIME).score.status).not.toBe('SEALED');
  }, 120_000);
});

describe('design item 5: the power gate, pending, the era window (mutants 11, 12)', () => {
  let r: Awaited<ReturnType<typeof liveRun>>;
  beforeAll(async () => { r = await liveRun(liveDeps({ nowMs: LIVE_SEAL_UNTIL_MS + DAY })); }, 120_000);

  it('WROTE, exit 0: a score row for every condition; OKX named INDETERMINATE by venue; HOLD rows are not calls', () => {
    expect(r.code).toBe(0);
    expect(r.line).toMatch(/^CONDITION_SCORER_VERDICT=WROTE — READ=1 UNDERPOWERED=1 SEALED=1 INDETERMINATE=0 /);
    expect(r.line).toMatch(/no_source=OKX:24/);
    expect(r.plan.items.map((x) => x.score.conditionId).sort()).toEqual([POWERED.id, THIN.id, REGIME.id].sort());
    expect(r.plan.conditions.map((c) => c.id).sort()).toEqual([POWERED.id, THIN.id, REGIME.id].sort());
  });

  it('a cell whose power multiple exceeds 1 is UNDERPOWERED and computes nothing: no trade, no E', () => {
    const it0 = itemOf(r.plan, THIN);
    expect(it0.score.status).toBe('UNDERPOWERED');
    expect(it0.score.powerMultiple!).toBeGreaterThan(1);
    expect(it0.trades).toEqual([]);
    expect(it0.score.e).toBeNull();
    expect(it0.score.n).toBeNull();
  });

  it('a powered cell is READ: its trades stored (cell arm keyed by signal id, random arm m per entry), net R per trade', () => {
    const it0 = itemOf(r.plan, POWERED);
    expect(it0.score.status).toBe('READ');
    expect(it0.score.powerMultiple!).toBeLessThanOrEqual(1);
    const cell = it0.trades.filter((t) => t.arm === 0), rand = it0.trades.filter((t) => t.arm === 1);
    expect(cell.length).toBeGreaterThan(1000);
    expect(rand.length).toBe(FX_R.m * cell.length);
    expect(cell.every((t) => /^\d+$/.test(t.callKey))).toBe(true);
    expect(new Set(it0.trades.map((t) => `${t.arm}|${t.callKey}`)).size).toBe(it0.trades.length);
    const scored = cell.filter((t) => t.netR !== null);
    expect(it0.score.n).toBe(scored.length);
    expect(it0.score.e).toBeCloseTo(scored.reduce((a, t) => a + t.netR!, 0) / scored.length, 9);
    expect(it0.score.costBasis).toMatch(/§4\.4/);
    expect(it0.score.maxLosingStreak).toBeGreaterThanOrEqual(1);
  });

  it('pending: a call whose day and hold have not ended is not scored, and is counted', async () => {
    const d = liveDeps({ nowMs: LIVE_D0 + (LIVE_DAYS - 1) * DAY + 12 * HOUR + LIVE_SEAL_UNTIL_MS - LIVE_SEAL_UNTIL_MS });
    // Shift every row so the last day straddles a post-seal now.
    const shift = LIVE_SEAL_UNTIL_MS + 12 * HOUR - (LIVE_D0 + (LIVE_DAYS - 1) * DAY + 12 * HOUR);
    const rows = liveRows().map((x) => ({ ...x, createdAt: x.createdAt + Math.round(shift / 1000 / 86400) * 86400 }));
    const res = await liveRun({ ...d, rows, nowMs: LIVE_SEAL_UNTIL_MS + 12 * HOUR });
    const p = itemOf(res.plan, POWERED);
    expect(p.score.pending).toBeGreaterThan(0);
    expect(p.trades.filter((t) => t.arm === 0).length + p.score.pending + Object.values(JSON.parse(p.score.drops) as Record<string, number>).reduce((a, x) => a + x, 0))
      .toBe(rows.filter((x) => x.exchange === 'BINANCE' && x.signal === 'BUY' && x.timeframe === '5m').length);
  }, 120_000);

  it('a window never pools two eras: the score row is the newest era\'s; a revert to an older config is a new era', async () => {
    // cfgA for days 0–3, cfgB for days 4–5, cfgA again from day 6: three eras; the newest is the third.
    const cut1 = LIVE_D0 + 4 * DAY, cut2 = LIVE_D0 + 6 * DAY;
    const configAt = (t: number): string => (t < cut1 || t >= cut2 ? 'cfgA' : 'cfgB');
    const rows = liveRows({ days: 30, configAt });
    const res = await liveRun(liveDeps({ nowMs: LIVE_SEAL_UNTIL_MS + DAY, rows }));
    const p = itemOf(res.plan, POWERED);
    expect(p.score.era).toBe('e3:cfgA');
    const newest = rows.filter((x) => x.exchange === 'BINANCE' && x.signal === 'BUY' && x.timeframe === '5m' && x.createdAt * 1000 >= cut2).length;
    const cellNewest = p.trades.filter((t) => t.arm === 0 && t.era === 'e3:cfgA').length;
    const dropped = Object.values(JSON.parse(p.score.drops) as Record<string, number>).reduce((a, x) => a + x, 0);
    expect(cellNewest + dropped + p.score.pending).toBe(newest);
    expect(p.score.n!).toBeLessThanOrEqual(cellNewest);
    // e1 (4 days) and e2 (2 days) are under the day floor, so UNDERPOWERED and never simulated: every stored trade is
    // e3's, and the score's n is exactly e3's scored cell trades — nothing of another era feeds it.
    expect(p.trades.every((t) => t.era === 'e3:cfgA')).toBe(true);
    expect(p.score.n).toBe(p.trades.filter((t) => t.arm === 0 && t.netR !== null).length);
    expect(p.score.days!).toBeLessThanOrEqual(24);
  }, 120_000);

  it('every live score row names its random arm: every decision minute of the call\'s UTC day (CORRECTION 3)', () => {
    for (const it0 of r.plan.items) expect([it0.score.conditionId, it0.score.costBasis]).toEqual([it0.score.conditionId, expect.stringMatching(/random arm: every .* decision minute of the call's UTC day/)]);
  });

  it('the archive window reaches the longest hold of the menu, derived from HOLDS_H, never copied', () => {
    const src = readFileSync(join(REG_DIR, 'registry-live.ts'), 'utf8');
    expect(src).toMatch(/const MAX_HOLD_MS = Math\.max\(\.\.\.HOLDS_H\) \* 3_600_000;/);
  });

  it('a call whose needed days stay unpublished is pending within the publication bound, then dropped by name — never pending forever', async () => {
    const stop = LIVE_D0 + 10 * DAY;
    const base = fakeArchive();
    const archive: ArchiveSource = { load: async (v, c, f, t) => { const l = await base.load(v, c, f, t); return { ...l, availEndMs: Math.min(l.availEndMs, stop) }; } };
    const soon = itemOf((await liveRun(liveDeps({ nowMs: LIVE_SEAL_UNTIL_MS + DAY, archive }))).plan, POWERED);
    expect(soon.score.pending).toBeGreaterThan(0);
    expect((JSON.parse(soon.score.drops) as Record<string, number>).unpublished ?? 0).toBe(0);
    const late = itemOf((await liveRun(liveDeps({ nowMs: LIVE_SEAL_UNTIL_MS + 60 * DAY, archive }))).plan, POWERED);
    expect(late.score.pending).toBe(0);
    expect((JSON.parse(late.score.drops) as Record<string, number>).unpublished).toBe(soon.score.pending);
  }, 120_000);

  it('a needed month whose file lands on the 17th of the next month stays pending (data.binance.vision\'s 2025-H1 schedule)', async () => {
    // December's funding published, January's not: a call of 31 Dec needs 1 Jan 00:30, so it waits for January's file.
    const stop = Date.UTC(2027, 0, 1);
    const base = fakeArchive();
    const archive: ArchiveSource = { load: async (v, c, f, t) => { const l = await base.load(v, c, f, t); return { ...l, availEndMs: Math.min(l.availEndMs, stop) }; } };
    // The run of 17 February, before that day's file lands: 47 days after the need, still pending, never `unpublished`.
    const feb17 = itemOf((await liveRun(liveDeps({ nowMs: Date.UTC(2027, 1, 17), archive }))).plan, POWERED);
    expect(feb17.score.pending).toBeGreaterThan(0);
    expect((JSON.parse(feb17.score.drops) as Record<string, number>).unpublished ?? 0).toBe(0);
  }, 120_000);

  it('every archive load fails: INDETERMINATE, exit 3, nothing written, the failure named — a throw likewise', async () => {
    const failed = liveDeps({ nowMs: LIVE_SEAL_UNTIL_MS + DAY, archive: { load: async () => ({ cd: null, availEndMs: -Infinity, why: '', failed: 'connect ECONNREFUSED data.binance.vision' }) } });
    const a = await liveRun(failed);
    expect([a.code, failed.written]).toEqual([3, []]);
    expect(a.line).toMatch(/^CONDITION_SCORER_VERDICT=INDETERMINATE — .*ECONNREFUSED/);
    const threw = liveDeps({ nowMs: LIVE_SEAL_UNTIL_MS + DAY, archive: { load: async () => { throw new Error('getaddrinfo ENOTFOUND api.bybit.com'); } } });
    const b = await liveRun(threw);
    expect([b.code, threw.written]).toEqual([3, []]);
    expect(b.line).toMatch(/^CONDITION_SCORER_VERDICT=INDETERMINATE — .*ENOTFOUND/);
    expect(b.plan.items.filter((x) => x.score.status === 'UNDERPOWERED')).toEqual([]);
  }, 120_000);

  it('one coin fails to load: its conditions get no row this run (a rerun today scores them), the rest are written, INDETERMINATE names it', async () => {
    const base = fakeArchive();
    const d = liveDeps({ nowMs: LIVE_SEAL_UNTIL_MS + DAY, archive: { load: (v, c, f, t) => (c === 'BBB' ? Promise.resolve({ cd: null, availEndMs: -Infinity, why: '', failed: 'HTTP 503' }) : base.load(v, c, f, t)) } });
    const res = await liveRun(d);
    expect(res.code).toBe(3);
    expect(res.line).toMatch(/^CONDITION_SCORER_VERDICT=INDETERMINATE — 1 condition\(s\) not scored: .*BINANCE\|BBB.*HTTP 503/);
    expect(res.plan.items.find((x) => x.score.conditionId === THIN.id)).toBeUndefined();
    expect(itemOf(res.plan, POWERED).score.status).toBe('READ');
    expect(d.written).toHaveLength(1);
    expect(d.written[0].items.map((x) => x.score.conditionId).sort()).toEqual([POWERED.id, REGIME.id].sort());
  }, 120_000);

  it('end to end through the archive source: unpublished first days and one unpublished mid-window day are dropped by name; later calls are scored', async () => {
    // The reviewer's fixture: the window's first days and one mid-window day 404; every later day is published.
    const nowMs = LIVE_SEAL_UNTIL_MS + DAY, root = tmp('reg-e2e-');
    const coin = syntheticCoin({ coin: 'AAA', seed: LIVE_SEEDS.AAA, fromMs: LIVE_D0 - 10 * DAY, toMs: LIVE_D0 + 40 * DAY, venue: 'BINANCE' });
    const holes = new Set(['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-15']);
    const t0 = coin.grid.span.t0Ms;
    const fetchOne = (async (r: string, kind: string, sym: string, period: string) => {
      const f = localPath(r, kind as never, sym, period);
      if (kind === 'klines-1m-daily') {
        const d0 = Date.parse(`${period}T00:00:00Z`);
        if (holes.has(period) || d0 >= LIVE_D0 + 40 * DAY) return 'absent';
        const rows: string[] = [];
        for (let t = d0; t < d0 + DAY; t += MIN) { const i = (t - t0) / MIN; rows.push(`${t},${coin.grid.O[i]},${coin.grid.H[i]},${coin.grid.L[i]},${coin.grid.C[i]},${coin.grid.V[i]}`); }
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, zipOf('k.csv', Buffer.from(`open_time,open,high,low,close,volume\n${rows.join('\n')}\n`)));
        return 'fetched';
      }
      if (kind === 'funding') {
        const m0 = Date.parse(`${period}-01T00:00:00Z`), m1 = Date.UTC(new Date(m0).getUTCFullYear(), new Date(m0).getUTCMonth() + 1, 1);
        const rows: string[] = [];
        for (let k = 0; k < coin.funding.ms.length; k++) if (coin.funding.ms[k] >= m0 && coin.funding.ms[k] < m1) rows.push(`${coin.funding.ms[k]},8,${coin.funding.rate[k]}`);
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, zipOf('f.csv', Buffer.from(`calc_time,funding_interval_hours,last_funding_rate\n${rows.join('\n')}\n`)));
        return 'fetched';
      }
      return 'absent';
    }) as ArchiveIo['fetchOne'];
    const archive = liveArchiveSource(root, nowMs, { fetchOne, fetchBybitMonth: async () => { throw new Error('no Bybit in this fixture'); } });
    const rows = liveRows().filter((x) => x.coin === 'AAA' && x.exchange === 'BINANCE');
    try {
      const res = await liveRun(liveDeps({ nowMs, rows, conditions: [POWERED], archive }));
      const p = itemOf(res.plan, POWERED);
      const drops = JSON.parse(p.score.drops) as Record<string, number>;
      const dropped = Object.values(drops).reduce((a, x) => a + x, 0);
      expect(p.score.pending).toBe(0);
      expect(dropped).toBeGreaterThan(0);
      expect(p.score.status).toBe('READ');
      const traded = new Set(p.trades.filter((t) => t.arm === 0).map((t) => Number(t.callKey)));
      const calls = rows.filter((x) => x.signal === 'BUY' && x.timeframe === '5m');
      const hole = (x: LiveRow) => holes.has(new Date(x.createdAt * 1000).toISOString().slice(0, 10));
      expect(calls.filter(hole).filter((x) => traded.has(x.id))).toEqual([]);
      expect(traded.size + dropped).toBe(calls.length);
      expect(calls.filter((x) => !hole(x) && x.createdAt * 1000 >= LIVE_D0 + 16 * DAY).every((x) => traded.has(x.id))).toBe(true);
    } finally { await archive.close(); }
  }, 120_000);

  it('the live run refuses with INDETERMINATE (exit 3, nothing written) without the registered ρ̂ once a gate needs it', async () => {
    const d = liveDeps({ nowMs: LIVE_SEAL_UNTIL_MS + DAY, rho: null });
    const res = await liveRun(d);
    expect(res.code).toBe(3);
    expect(res.line).toMatch(/^CONDITION_SCORER_VERDICT=INDETERMINATE — .*ρ̂/);
    expect(d.written).toEqual([]);
  });

  it('a dry run writes nothing and never claims WROTE', async () => {
    const d = liveDeps({ nowMs: LIVE_SEAL_UNTIL_MS + DAY, write: null });
    const res = await liveRun(d);
    expect(res.code).toBe(3);
    expect(res.line).toMatch(/^CONDITION_SCORER_VERDICT=INDETERMINATE — dry run/);
    expect(res.plan.items.length).toBe(3);
  }, 120_000);
});

// ══ migration 060 and the store ══════════════════════════════════════════════════════════════════════════════════
const UP = readFileSync(join(ROOT, 'migrations', '060_aoe_condition_registry.sql'), 'utf8');
const DOWN = readFileSync(join(ROOT, 'migrations', '060_aoe_condition_registry.down.sql'), 'utf8');
const TABLES = ['aoe_conditions', 'aoe_condition_trades', 'aoe_condition_scores'];
const dbOf = (pg: PGlite): Db => ({ query: async <T>(sql: string, params: readonly unknown[]) => (await pg.query(sql, [...params])).rows as T[] });
const bigintSafe = (_k: string, v: unknown): unknown => (typeof v === 'bigint' ? v.toString() : v);
async function dump(pg: PGlite): Promise<string> {
  const out: string[] = [];
  for (const t of TABLES) out.push(JSON.stringify((await pg.query(`SELECT * FROM ${t} ORDER BY 1, 2, 3`)).rows, bigintSafe));
  return out.join('\n');
}

describe('migration 060: three insert-only tables (mutant 14)', () => {
  it('applies up → down → up cleanly; the GRANT is guarded, and inherited by aoe_readonly when the role exists', async () => {
    const pg = await PGlite.create();
    await pg.exec(UP);
    await pg.exec(DOWN);
    for (const t of TABLES) expect((await pg.query(`SELECT to_regclass('${t}') AS r`)).rows[0]).toEqual({ r: null });
    await pg.exec(UP);
    await pg.exec(UP);
    for (const t of TABLES) expect((await pg.query<{ r: string }>(`SELECT to_regclass('${t}')::text AS r`)).rows[0].r).toBe(t);
    await pg.exec('CREATE ROLE aoe_readonly NOLOGIN');
    await pg.exec(UP);
    for (const t of TABLES) expect((await pg.query<{ ok: boolean }>(`SELECT has_table_privilege('aoe_readonly', '${t}', 'SELECT') AS ok`)).rows[0].ok).toBe(true);
    await pg.close();
  }, 120_000); // PGlite in process: not a 5 s case under the full suite (the land gate timed these out at 5.0 s and 6.5 s on 2026-12-20, and the boot-mirror case at 5.7 s on 2026-12-15)

  it('owned by algovault_app whoever applies it (the app writes as that role; 035\'s measured failure), and the read grant survives the transfer', async () => {
    const pg = await PGlite.create();
    await pg.exec('CREATE ROLE algovault_app NOLOGIN');
    await pg.exec('CREATE ROLE aoe_readonly NOLOGIN');
    await pg.exec(UP);
    const owners = (await pg.query<{ t: string; o: string }>(`SELECT c.relname AS t, pg_get_userbyid(c.relowner) AS o FROM pg_class c WHERE c.relname IN (${TABLES.map((t) => `'${t}'`).join(', ')}) ORDER BY 1`)).rows;
    expect(owners).toEqual([...TABLES].sort().map((t) => ({ t, o: 'algovault_app' })));
    for (const t of TABLES) {
      expect((await pg.query<{ ok: boolean }>(`SELECT has_table_privilege('algovault_app', '${t}', 'INSERT') AS ok`)).rows[0].ok).toBe(true);
      expect((await pg.query<{ ok: boolean }>(`SELECT has_table_privilege('aoe_readonly', '${t}', 'SELECT') AS ok`)).rows[0].ok).toBe(true);
    }
    // The insert-only rule binds the owner too: the triggers are on the table, not on a role.
    await pg.exec('SET ROLE algovault_app');
    await expect(pg.exec('TRUNCATE aoe_condition_scores')).rejects.toThrow(/insert only/);
    await pg.exec('RESET ROLE');
    await pg.close();
  }, 120_000); // PGlite in process: not a 5 s case under the full suite (the land gate timed these out at 5.0 s and 6.5 s on 2026-12-20, and the boot-mirror case at 5.7 s on 2026-12-15)

  it('the boot mirror is the same schema as 060, and 060 applied over it (the lane\'s order, a fresh deploy\'s) adds the triggers', async () => {
    const src = readFileSync(join(ROOT, 'src', 'lib', 'performance-db.ts'), 'utf8');
    const m = /const CREATE_AOE_CONDITION_REGISTRY_SQL = `([\s\S]*?)`;/.exec(src);
    expect(m).not.toBeNull();
    const shape = async (pg: PGlite): Promise<unknown> => ({
      cols: (await pg.query(`SELECT table_name, ordinal_position, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name LIKE 'aoe_condition%' ORDER BY table_name, ordinal_position`)).rows,
      cons: (await pg.query(`SELECT conrelid::regclass::text AS t, contype, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid::regclass::text LIKE 'aoe_condition%' ORDER BY 1, 2, 3`)).rows,
    });
    const viaMirror = await PGlite.create(), viaUp = await PGlite.create();
    await viaMirror.exec(m![1]);
    await viaUp.exec(UP);
    expect(await shape(viaMirror)).toEqual(await shape(viaUp));
    const triggers = async (pg: PGlite): Promise<number> => Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname LIKE 'aoe_condition%'`)).rows[0].n);
    expect(await triggers(viaMirror)).toBe(0);
    await viaMirror.exec(UP);
    expect(await triggers(viaMirror)).toBe(await triggers(viaUp));
    expect(await triggers(viaUp)).toBe(6);
    await viaMirror.close(); await viaUp.close();
  }, 120_000); // PGlite in process: not a 5 s case under the full suite (the land gate timed these out at 5.0 s and 6.5 s on 2026-12-20, and the boot-mirror case at 5.7 s on 2026-12-15)

  it('UPDATE, DELETE and TRUNCATE are refused on every table', async () => {
    const pg = await PGlite.create();
    await pg.exec(UP);
    const res = await liveRun(liveDeps({ nowMs: LIVE_SEAL_UNTIL_MS + DAY, write: (p) => writePlan(dbOf(pg), p) }));
    expect(res.code).toBe(0);
    for (const t of TABLES) {
      expect(Number((await pg.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${t}`)).rows[0].n)).toBeGreaterThan(0);
      await expect(pg.query(`UPDATE ${t} SET run_id = run_id`.replace('run_id = run_id', t === 'aoe_conditions' ? 'first_run_id = first_run_id' : 'run_id = run_id'))).rejects.toThrow(/insert only/);
      await expect(pg.query(`DELETE FROM ${t}`)).rejects.toThrow(/insert only/);
      await expect(pg.exec(`TRUNCATE ${t} CASCADE`)).rejects.toThrow(/insert only/);
    }
    await pg.close();
  }, 120_000);

  it('AC1.3 live: a rerun writes nothing new and leaves the store byte-equal; a fresh store gets the same bytes', async () => {
    const run = async (pg: PGlite) => liveRun(liveDeps({ nowMs: LIVE_SEAL_UNTIL_MS + DAY, write: (p) => writePlan(dbOf(pg), p) }));
    const a = await PGlite.create(), b = await PGlite.create();
    await a.exec(UP); await b.exec(UP);
    const first = await run(a);
    expect(first.code).toBe(0);
    expect(first.counts.written!.scores).toBe(3);
    const before = await dump(a);
    const again = await run(a);
    expect(again.counts.written).toEqual({ conditions: 0, trades: 0, scores: 0 });
    expect(again.code).toBe(3);
    expect(again.line).toMatch(/^CONDITION_SCORER_VERDICT=INDETERMINATE — 0 score rows written/);
    expect(await dump(a)).toBe(before);
    await run(b);
    expect(await dump(b)).toBe(before);
    await a.close(); await b.close();
  }, 240_000);

  it('the registry code has no UPDATE, DELETE or TRUNCATE path, and never names a stored outcome column', () => {
    const files = readdirSync(REG_DIR).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThanOrEqual(7);
    for (const f of files) {
      const code = readFileSync(join(REG_DIR, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
      expect([f, /\bUPDATE\s+[a-z_]+\s+SET\b|\bDELETE\s+FROM\b|\bTRUNCATE\b|\bON\s+CONFLICT\b[^;`'"]*\bDO\s+UPDATE\b/i.test(code)]).toEqual([f, false]);
      expect([f, /outcome_|price_after|return_pct|pfe_|mae_|outcome_price/.test(code)]).toEqual([f, false]);
    }
    expect(LIVE_ROWS_SQL).toMatch(/FROM signals/);
    expect(LIVE_ROWS_SQL).not.toMatch(/\*/);
  });

  it('src/lib/performance-db.ts mirrors 060: the same three tables, the same columns in the same order', () => {
    const cols = (sql: string, table: string): string[] => {
      const m = new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(([\\s\\S]*?)\\n\\s*\\);`).exec(sql);
      if (!m) return [];
      return m[1].split('\n').map((l) => l.trim()).filter((l) => /^[a-z_]+\s/.test(l) && !/^(PRIMARY|CHECK|CONSTRAINT|UNIQUE|FOREIGN)\b/i.test(l)).map((l) => l.split(/\s+/)[0]);
    };
    const mirror = readFileSync(join(ROOT, 'src', 'lib', 'performance-db.ts'), 'utf8');
    for (const t of TABLES) {
      expect(cols(UP, t).length).toBeGreaterThan(3);
      expect([t, cols(mirror, t)]).toEqual([t, cols(UP, t)]);
    }
  });
});

// ══ design item 6: the tokens and their self-tests ═══════════════════════════════════════════════════════════════
const verdictLines = (out: string): string[] => out.split('\n').filter((l) => l.startsWith('CONDITION_SCORER_VERDICT='));
/** The scorer CLI under tsx, asynchronously (a listener in this process must be able to accept), killed after 90 s. */
function spawnOut(args: string[], env: Record<string, string>): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((res) => {
    const p = spawn(join(ROOT, 'node_modules', '.bin', 'tsx'), [join(REG_DIR, 'condition-scorer.ts'), ...args], { cwd: ROOT, env: { ...process.env, ...env } });
    let so = '', se = '';
    p.stdout.on('data', (b: Buffer) => { so += b.toString(); });
    p.stderr.on('data', (b: Buffer) => { se += b.toString(); });
    const kill = setTimeout(() => p.kill('SIGKILL'), 90_000);
    p.on('close', (code) => { clearTimeout(kill); res({ code, stdout: so, stderr: se }); });
  });
}

describe('design item 6: CONDITION_REGISTRY_VERDICT and CONDITION_SCORER_VERDICT, each with a two-way self-test', () => {
  it('bench: READ (exit 0) only with a condition read; anything else INDETERMINATE (exit 3)', () => {
    expect(benchTokenOf([{ status: 'READ' }, { status: 'INDETERMINATE' }], 'X')).toMatchObject({ code: 0 });
    expect(benchTokenOf([{ status: 'READ' }], 'X').line).toMatch(/^CONDITION_REGISTRY_VERDICT=READ — X conditions=1 /);
    expect(benchTokenOf([], 'X')).toMatchObject({ code: 3 });
    expect(benchTokenOf([{ status: 'INDETERMINATE' }], 'X').line).toMatch(/^CONDITION_REGISTRY_VERDICT=INDETERMINATE — /);
  });

  it('live: WROTE (exit 0) only with ≥ 1 score row written; SEALED when every condition is sealed; else INDETERMINATE', () => {
    const c = (o: object) => ({ READ: 0, UNDERPOWERED: 0, SEALED: 0, INDETERMINATE: 0, pending: 0, scoreRows: 0, tradeRows: 0, written: null, noSource: {}, ...o });
    expect(liveTokenOf(c({ READ: 1, scoreRows: 1, written: { conditions: 1, trades: 3, scores: 1 } }), false)).toMatchObject({ code: 0 });
    expect(liveTokenOf(c({ SEALED: 5, scoreRows: 5 }), false)).toMatchObject({ code: 3 });
    expect(liveTokenOf(c({ SEALED: 5, scoreRows: 5 }), false).line).toMatch(/^CONDITION_SCORER_VERDICT=SEALED — /);
    expect(liveTokenOf(c({ READ: 1, scoreRows: 1, written: { conditions: 0, trades: 0, scores: 0 } }), false)).toMatchObject({ code: 3 });
    expect(liveTokenOf(c({ READ: 1, scoreRows: 1 }), true).line).toMatch(/^CONDITION_SCORER_VERDICT=INDETERMINATE — dry run/);
    expect(liveTokenOf(c({}), false)).toMatchObject({ code: 3 });
    // A condition not scored this run (a failed archive load) is never WROTE, even beside rows that were written.
    const partial = liveTokenOf(c({ READ: 1, scoreRows: 1, written: { conditions: 2, trades: 3, scores: 1 }, errored: 1, errors: ['BINANCE|BBB: HTTP 503'] }), false);
    expect(partial).toMatchObject({ code: 3 });
    expect(partial.line).toMatch(/^CONDITION_SCORER_VERDICT=INDETERMINATE — 1 condition\(s\) not scored: BINANCE\|BBB: HTTP 503/);
    expect(liveTokenOf(c({ SEALED: 1, scoreRows: 1, errored: 2, errors: ['x', 'y'] }), false).line).toMatch(/^CONDITION_SCORER_VERDICT=INDETERMINATE — 2 condition/);
  });

  it('both self-tests pass, and each FAILS when its token logic is broken on purpose', async () => {
    const b = benchSelfTest();
    expect(b.lines.filter((l) => !l.startsWith('ok'))).toEqual([]);
    expect(b.ok).toBe(true);
    expect(benchSelfTest({ tokenOf: () => ({ line: 'CONDITION_REGISTRY_VERDICT=READ — always', code: 0 }) }).ok).toBe(false);
    expect(benchSelfTest({ planRefusal: () => null }).ok).toBe(false);
    const l = await liveSelfTest();
    expect(l.lines.filter((x) => !x.startsWith('ok'))).toEqual([]);
    expect(l.ok).toBe(true);
    expect((await liveSelfTest({ tokenOf: () => ({ line: 'CONDITION_SCORER_VERDICT=WROTE — always', code: 0 }) })).ok).toBe(false);
    expect((await liveSelfTest({ sealOf: () => null })).ok).toBe(false);
  }, 120_000);

  it('the CLIs: both self-tests PASS exit 0; a bench with no --run is INDETERMINATE exit 3', { timeout: 120_000 }, () => {
    const tsx = join(ROOT, 'node_modules', '.bin', 'tsx');
    const run = spawnSync(tsx, [join(REG_DIR, 'registry-run.ts'), 'self-test'], { cwd: ROOT, encoding: 'utf8' });
    expect(run.stdout).toMatch(/^CONDITION_REGISTRY_SELFTEST=PASS$/m);
    expect(run.status).toBe(0);
    const none = spawnSync(tsx, [join(REG_DIR, 'registry-run.ts'), 'bench'], { cwd: ROOT, encoding: 'utf8' });
    expect(none.stdout).toMatch(/^CONDITION_REGISTRY_VERDICT=INDETERMINATE — /m);
    expect(none.status).toBe(3);
    const live = spawnSync(tsx, [join(REG_DIR, 'condition-scorer.ts'), '--self-test'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, DATABASE_URL: '' } });
    expect(live.stdout).toMatch(/^CONDITION_SCORER_SELFTEST=PASS$/m);
    expect(live.status).toBe(0);
  });

  it('--calls-file never opens the database: with DATABASE_URL pointing at a listener, no connection is made and the token comes from the file', { timeout: 120_000 }, async () => {
    const conns: string[] = [];
    const srv = createServer((sock) => { conns.push('connected'); sock.destroy(); });
    await new Promise<void>((res) => srv.listen(0, '127.0.0.1', () => res()));
    const port = (srv.address() as AddressInfo).port;
    const dir = tmp('reg-cli-db-'), f = join(dir, 'calls.json');
    // created_at in ms, not seconds: the run refuses on the file's own row, so the token can only come from the file.
    writeFileSync(f, JSON.stringify([{ id: 7, createdAt: Date.UTC(2026, 11, 6, 1), coin: 'AAA', signal: 'BUY', confidence: 60, timeframe: '5m', exchange: 'BINANCE', regime: null, ruleConfigId: 'cfgA', verdictRuleVersion: 2 }]));
    try {
      const out = await spawnOut(['--calls-file', f, '--dry-run', '--cache', join(dir, 'cache')], { DATABASE_URL: `postgres://u:p@127.0.0.1:${port}/x` });
      expect(conns).toEqual([]);
      expect(verdictLines(out.stdout)).toEqual([expect.stringMatching(/^CONDITION_SCORER_VERDICT=INDETERMINATE — signals\.created_at \d+ on row 7 is not epoch seconds$/)]);
      expect(out.code).toBe(3);
    } finally { srv.close(); }
  });

  it('a thrown error (an unparsable calls file) is one INDETERMINATE line, exit 3 — never a FATAL with no token', { timeout: 120_000 }, async () => {
    const dir = tmp('reg-cli-bad-'), f = join(dir, 'calls.json');
    writeFileSync(f, '[{"id": 1,');
    const out = await spawnOut(['--calls-file', f, '--dry-run', '--cache', join(dir, 'cache')], { DATABASE_URL: '' });
    expect(verdictLines(out.stdout)).toEqual([expect.stringMatching(/^CONDITION_SCORER_VERDICT=INDETERMINATE — .*JSON/)]);
    expect(out.code).toBe(3);
  });

  it('the host wrapper: docker exec into the app container with a capped heap; exactly one verdict line, else INDETERMINATE exit 3', { timeout: 30_000 }, () => {
    const wrapper = join(ROOT, 'ops', 'cron', 'condition-scorer.sh');
    const sh = readFileSync(wrapper, 'utf8');
    expect(sh).toMatch(/^set -uo pipefail$/m);
    expect(sh).toMatch(/^SCORER_HEAP_MB=\d+$/m);
    // The hand-run note: a same-day rerun after a failed load DOES write (the rows its predecessor left unscored).
    expect(sh).toContain('a rerun writes only what the run before it left unscored');
    expect(sh).not.toMatch(/rerun writes nothing new/);
    expect(spawnSync('bash', ['-n', wrapper]).status).toBe(0);
    expect(existsSync(join(REG_DIR, 'condition-scorer.ts'))).toBe(true);
    const bin = tmp('reg-docker-'), argsFile = join(bin, 'args');
    writeFileSync(join(bin, 'docker'), [
      '#!/bin/sh',
      'if [ "$1" = inspect ]; then echo "$FAKE_RUNNING"; exit 0; fi',
      'shift; printf \'%s\\n\' "$*" >> "$FAKE_ARGS"',
      'case "$FAKE_MODE" in',
      '  one) echo progress; echo "CONDITION_SCORER_VERDICT=WROTE — x"; exit 0;;',
      '  sealed) echo "CONDITION_SCORER_VERDICT=SEALED — s"; exit 3;;',
      '  none) echo "[script-lifecycle] FATAL boom" >&2; exit 1;;',
      '  two) echo "CONDITION_SCORER_VERDICT=SEALED — a"; echo "CONDITION_SCORER_VERDICT=WROTE — b"; exit 0;;',
      'esac',
    ].join('\n') + '\n', { mode: 0o755 });
    const run = (mode: string, running = 'true') => spawnSync('bash', [wrapper, '--cache', '/c'], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_MODE: mode, FAKE_RUNNING: running, FAKE_ARGS: argsFile } });
    const one = run('one');
    expect([one.status, verdictLines(one.stdout)]).toEqual([0, ['CONDITION_SCORER_VERDICT=WROTE — x']]);
    const sealed = run('sealed');
    expect([sealed.status, verdictLines(sealed.stdout)]).toEqual([3, ['CONDITION_SCORER_VERDICT=SEALED — s']]);
    const none = run('none');
    expect([none.status, verdictLines(none.stdout)]).toEqual([3, [expect.stringMatching(/^CONDITION_SCORER_VERDICT=INDETERMINATE — the scorer exited 1 with 0 verdict line\(s\)/)]]);
    const two = run('two');
    expect([two.status, verdictLines(two.stdout)]).toEqual([3, [expect.stringMatching(/^CONDITION_SCORER_VERDICT=INDETERMINATE — the scorer exited 0 with 2 verdict line\(s\)/)]]);
    const down = run('one', 'false');
    expect([down.status, verdictLines(down.stdout)]).toEqual([3, [expect.stringMatching(/^CONDITION_SCORER_VERDICT=INDETERMINATE — container .* not running/)]]);
    expect(readFileSync(argsFile, 'utf8').split('\n')[0]).toMatch(/^crypto-quant-signal-mcp-mcp-server-1 node --max-old-space-size=\d+ dist\/scripts\/expectancy\/registry\/condition-scorer\.js --cache \/c$/);
  });
});

// ══ CH3's readout and the live read's archive paths ══════════════════════════════════════════════════════════════════
describe('the CH3 readout: every value T4 recorded is compared, and the parity can fail', () => {
  const T4_CELL = '1h|long|S2@4h';
  const setup = () => {
    const cache = tmp('reg-render-'), run = tmp('reg-render-run-');
    // Synthetic values only: the shape of a T4 read row, never a T4 result.
    const t4row = { cell: T4_CELL, status: 'PASS', n: 9, nEff: 8.5, days: 7, e: 0.5, eRandom: 0.25, deltaE: 0.25, lbE: 0.125, lbDeltaE: 0.0625, p: 0.5, k: 2, pStar: 0.375, cMean: 0.03125, counts: { target: 5, stop: 3, timeout: 1 }, drops: { no_sigma: 1 } };
    const t4Buf = Buffer.from(JSON.stringify({ rows: [t4row] }));
    writeFileSync(join(cache, 't4-read.json'), t4Buf);
    const pin = { file: 't4-read.json', sha256: sha256Hex(t4Buf) };
    const CR = { t4Reads: { BINANCE: pin } } as unknown as CeilingRegistered;
    // R: null — a registration the BINANCE rebind does not name, so the readout reads this fixture's own pin (A5).
    const { cell, status, ...vals } = t4row;
    const row: Record<string, unknown> = { cell, verdict: status, ...vals, ubE: 1, ubDeltaE: 1, maxLosingStreak: 2, maxDrawdownR: 1.5, costBasis: 'synthetic' };
    const write = (r: Record<string, unknown>, sha = pin.sha256): void => {
      mkdirSync(dirname(benchOutOf(run, 'BINANCE')), { recursive: true });
      writeFileSync(benchOutOf(run, 'BINANCE'), JSON.stringify({ t4read: { sha256: sha }, rows: [r], notRead: { UNDERPOWERED: ['1h|short|S5@8h'], INDETERMINATE: [] }, stamp: { head: 'f'.repeat(40) } }));
    };
    return { cache, run, CR, row, write };
  };

  it('equal on every field: 0 mismatches; any one field or the verdict off by any amount: named', () => {
    const { cache, run, CR, row, write } = setup();
    write(row);
    const ok = renderResults([{ venue: 'BINANCE', run }], { cacheRoot: cache, CR, R: null });
    expect(ok.refuse).toBeNull();
    expect(ok.mismatches).toEqual([]);
    expect(ok.cells).toBe(1);
    expect(ok.md).toMatch(/Mismatches: 0 over 1 cell/);
    expect(ok.md).toMatch(/UNDERPOWERED \(named, not read\): 1h\|short\|S5@8h\./);
    for (const k of [...RENDER_FIELDS, 'verdict'] as const) {
      const v = row[k];
      const off = typeof v === 'number' ? v + 1e-12 : typeof v === 'string' ? 'FAIL' : { ...(v as object), extra: 1 };
      write({ ...row, [k]: off });
      const r = renderResults([{ venue: 'BINANCE', run }], { cacheRoot: cache, CR, R: null });
      expect(r.mismatches, k).toHaveLength(1);
      expect(r.mismatches![0]).toContain(`BINANCE ${T4_CELL}: ${k}`);
    }
    write({ ...row, cell: '1h|long|S5@8h' });
    expect(renderResults([{ venue: 'BINANCE', run }], { cacheRoot: cache, CR, R: null }).mismatches).toEqual(['BINANCE 1h|long|S5@8h: no T4 row']);
  });

  it('refuses a T4 file off its pinned sha256, an output read against another T4 file, and a missing output', () => {
    const { cache, run, CR, row, write } = setup();
    expect(renderResults([{ venue: 'BINANCE', run }], { cacheRoot: cache, CR, R: null }).refuse).toMatch(/no such file/);
    write(row, '0'.repeat(64));
    expect(renderResults([{ venue: 'BINANCE', run }], { cacheRoot: cache, CR, R: null }).refuse).toMatch(/not the pinned/);
    write(row);
    writeFileSync(join(cache, 't4-read.json'), '{"rows":[]}');
    expect(renderResults([{ venue: 'BINANCE', run }], { cacheRoot: cache, CR, R: null }).refuse).toMatch(/sha256 ≠ pinned/);
    expect(renderResults([{ venue: 'BYBIT', run }], { cacheRoot: cache, CR, R: null }).refuse).toMatch(/no pinned read output for BYBIT/);
  });
});

// ══ AOE-BINANCE-REBIND-W1 A5 ═════════════════════════════════════════════════════════════════════════════════════════
describe('A5 the readout takes T4\'s read pin through t4ReadPinOf: BINANCE reads its rebind\'s pin; BYBIT is byte-unchanged', () => {
  /** One venue's synthetic T4 read file and bench output (shape only, never a T4 result), as the CH3 readout tests. */
  const setupVenue = (venue: string) => {
    const cache = tmp('reg-render-a5-'), run = tmp('reg-render-a5-run-');
    const t4row = { cell: '1h|long|S2@4h', status: 'FAIL', n: 11, nEff: 9.5, days: 6, e: -0.5, eRandom: 0.25, deltaE: -0.75, lbE: -1.125, lbDeltaE: -1.0625, p: 0.25, k: 2, pStar: 0.375, cMean: 0.03125, counts: { target: 2, stop: 6, timeout: 3 }, drops: { no_sigma: 2 } };
    const t4Buf = Buffer.from(JSON.stringify({ rows: [t4row] }));
    writeFileSync(join(cache, `t4-read-${venue}.json`), t4Buf);
    const pin = { file: `t4-read-${venue}.json`, sha256: sha256Hex(t4Buf) };
    const CR = { t4Reads: { [venue]: pin } } as unknown as CeilingRegistered;
    const { cell, status, ...vals } = t4row;
    mkdirSync(dirname(benchOutOf(run, venue)), { recursive: true });
    writeFileSync(benchOutOf(run, venue), JSON.stringify({ t4read: { sha256: pin.sha256 }, rows: [{ cell, verdict: status, ...vals, ubE: 1, ubDeltaE: 1, maxLosingStreak: 4, maxDrawdownR: 3.5, costBasis: 'synthetic' }], notRead: { UNDERPOWERED: [], INDETERMINATE: [{ cell: '4h|short|S5@8h', reason: 'synthetic' }] }, stamp: { head: 'e'.repeat(40) } }));
    return { cache, run, CR, pin };
  };
  const md = (x: { md?: string }, cache: string, run: string): string => x.md!.split(cache).join('<cache>').split(run).join('<run>');
  it('L2: BINANCE reads BINANCE_REBIND.read (read-r3) — the read-r2 pin is never read; a registration the rebind does not name still reads it', () => {
    const { cache, run, CR } = setupVenue('BINANCE');
    const r = renderResults([{ venue: 'BINANCE', run }], { cacheRoot: cache, CR });
    expect(r.refuse).toBe(`${join(cache, BINANCE_REBIND.read!.file)}: no such file`);
    expect(r.md).toBeUndefined();
    expect(renderResults([{ venue: 'BINANCE', run }], { cacheRoot: cache, CR, R: REGISTERED }).refuse).toBe(r.refuse);
    expect(renderResults([{ venue: 'BINANCE', run }], { cacheRoot: cache, CR, R: null }).refuse).toBeNull();
  });
  it('BYBIT renders the bytes it rendered before A5 (sha256 pinned from the pre-A5 code), under REGISTERED and under no registration', () => {
    const { cache, run, CR } = setupVenue('BYBIT');
    const before = renderResults([{ venue: 'BYBIT', run }], { cacheRoot: cache, CR });
    expect(before.refuse).toBeNull();
    expect(sha256Hex(Buffer.from(md(before, cache, run)))).toBe(PRE_A5_BYBIT_MD_SHA);
    for (const R of [REGISTERED, null]) expect(md(renderResults([{ venue: 'BYBIT', run }], { cacheRoot: cache, CR, R }), cache, run)).toBe(md(before, cache, run));
  });
});
/** sha256 of the BYBIT readout above (temp paths replaced), rendered by registry-render.ts before A5 — measured there. */
const PRE_A5_BYBIT_MD_SHA = 'd7d534274c886199859e8efcc3d6478c5e10d8670a9c0e9692afc87d89c6f6e6';

describe('the live read\'s archives: coverage ends where the venue stops publishing; only a finished month is cached', () => {
  const noBybit: ArchiveIo['fetchBybitMonth'] = async () => { throw new Error('no Bybit fetch in a Binance test'); };

  it('BINANCE: daily 1 m klines to the last published day, monthly funding; the earlier of the two ends coverage', async () => {
    const DEC30 = Date.UTC(2026, 11, 30), JAN1 = Date.UTC(2027, 0, 1), JAN3 = Date.UTC(2027, 0, 3), JAN5 = Date.UTC(2027, 0, 5);
    const run = async (fundingMonths: string[]) => {
      const root = tmp('reg-arch-bn-');
      const asked: string[] = [];
      const fetchOne = (async (r: string, kind: string, sym: string, period: string) => {
        asked.push(`${kind}:${period}`);
        const f = localPath(r, kind as never, sym, period);
        if (kind === 'klines-1m-daily' && period < '2027-01-03') {
          const t0 = Date.parse(`${period}T00:00:00Z`);
          mkdirSync(dirname(f), { recursive: true });
          writeFileSync(f, zipOf('k.csv', Buffer.from(`open_time,open,high,low,close,volume\n${minutes(t0, t0 + DAY).map((t) => `${t},1,1,1,1,1`).join('\n')}\n`)));
          return 'fetched';
        }
        if (kind === 'funding' && fundingMonths.includes(period)) {
          const t0 = Date.parse(`${period}-01T00:00:00Z`);
          mkdirSync(dirname(f), { recursive: true });
          writeFileSync(f, zipOf('f.csv', Buffer.from(`calc_time,funding_interval_hours,last_funding_rate\n${[0, 8, 16].map((h) => `${t0 + h * HOUR},8,0.0001`).join('\n')}\n`)));
          return 'fetched';
        }
        return 'absent';
      }) as ArchiveIo['fetchOne'];
      const src = liveArchiveSource(root, JAN5, { fetchOne, fetchBybitMonth: noBybit });
      try { return { l: await src.load('BINANCE', 'BTC', DEC30 + 5 * HOUR, JAN5), asked }; } finally { await src.close(); }
    };
    // December's funding is published, January's is not yet: coverage ends at the month boundary, not at the klines.
    const a = await run(['2026-12']);
    expect(a.l.availEndMs).toBe(JAN1);
    expect(a.l.cd!.endMs).toBe(JAN1);
    expect(a.l.cd!.grid.span).toEqual({ t0Ms: DEC30, n: (JAN1 - DEC30) / MIN });
    expect(a.l.cd!.grid.last).toBe((JAN1 - DEC30) / MIN - 1);
    expect(a.asked.filter((x) => x.startsWith('klines'))).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04'].map((d) => `klines-1m-daily:${d}`));
    // Both months published: the first unpublished daily file ends it.
    const b = await run(['2026-12', '2027-01']);
    expect(b.l.availEndMs).toBe(JAN3);
    expect(b.l.cd!.funding.ms.length).toBe(6);
    // No funding month at all: nothing to score, said by name.
    const c = await run([]);
    expect(c.l.cd).toBeNull();
    expect(c.l.availEndMs).toBe(-Infinity);
    expect(c.l.why).toMatch(/no daily 1 m archive and funding month/);
    // A venue with no archive source is named, never fetched.
    const okx = liveArchiveSource(tmp('reg-arch-x-'), JAN5, { fetchOne: (async () => { throw new Error('fetched'); }) as ArchiveIo['fetchOne'], fetchBybitMonth: noBybit });
    try { expect((await okx.load('OKX', 'BTC', DEC30, JAN5)).why).toMatch(/no archive source for OKX/); } finally { await okx.close(); }
  });

  it('BINANCE: an unpublished day before a later published one is missing minutes; coverage ends only at the trailing unpublished run', async () => {
    const DEC3 = Date.UTC(2026, 11, 3), DEC10 = Date.UTC(2026, 11, 10), DEC12 = Date.UTC(2026, 11, 12), DEC21 = Date.UTC(2026, 11, 21), DEC25 = Date.UTC(2026, 11, 25);
    const published = (p: string): boolean => p >= '2026-12-10' && p <= '2026-12-20' && p !== '2026-12-12';
    const root = tmp('reg-arch-gap-');
    const fetchOne = (async (r: string, kind: string, sym: string, period: string) => {
      const f = localPath(r, kind as never, sym, period);
      if (kind === 'klines-1m-daily' && published(period)) {
        const t0 = Date.parse(`${period}T00:00:00Z`);
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, zipOf('k.csv', Buffer.from(`open_time,open,high,low,close,volume\n${minutes(t0, t0 + DAY).map((t) => `${t},1,1,1,1,1`).join('\n')}\n`)));
        return 'fetched';
      }
      if (kind === 'funding' && period === '2026-12') {
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, zipOf('f.csv', Buffer.from(`calc_time,funding_interval_hours,last_funding_rate\n${Date.UTC(2026, 11, 1)},8,0.0001\n`)));
        return 'fetched';
      }
      return 'absent';
    }) as ArchiveIo['fetchOne'];
    const src = liveArchiveSource(root, DEC25, { fetchOne, fetchBybitMonth: noBybit });
    try {
      const l = await src.load('BINANCE', 'NEWCOIN', DEC3 + 5 * HOUR, DEC25);
      expect(l.failed).toBeUndefined();
      expect(l.availEndMs).toBe(DEC21);
      const g = l.cd!.grid, at = (t: number): number => (t - DEC3) / MIN;
      expect(g.span.t0Ms).toBe(DEC3);
      expect(g.first).toBe(at(DEC10));
      expect([g.has[at(DEC12) - 1], g.has[at(DEC12)], g.has[at(DEC12 + DAY - MIN)], g.has[at(DEC12 + DAY)]]).toEqual([1, 0, 0, 1]);
      expect(g.last).toBe(at(DEC21) - 1);
    } finally { await src.close(); }
  });

  it('a fetch failure is not an absence: a BINANCE "failed" file or a BYBIT throw is reported as failed, never as shorter coverage', async () => {
    const JAN5 = Date.UTC(2027, 0, 5);
    const fetchOne = (async (_r: string, kind: string, _s: string, period: string) => (kind === 'klines-1m-daily' && period === '2026-12-31' ? 'failed' : 'absent')) as ArchiveIo['fetchOne'];
    const a = liveArchiveSource(tmp('reg-arch-f1-'), JAN5, { fetchOne, fetchBybitMonth: noBybit });
    try {
      const l = await a.load('BINANCE', 'BTC', Date.UTC(2026, 11, 30), JAN5);
      expect(l.cd).toBeNull();
      expect(l.failed).toMatch(/klines-1m-daily .*2026-12-31/);
    } finally { await a.close(); }
    const b = liveArchiveSource(tmp('reg-arch-f2-'), JAN5, { fetchOne, fetchBybitMonth: (async () => { throw new Error('connect ECONNREFUSED api.bybit.com'); }) as ArchiveIo['fetchBybitMonth'] });
    try {
      const l = await b.load('BYBIT', 'BTC', Date.UTC(2026, 11, 30), JAN5);
      expect(l.cd).toBeNull();
      expect(l.failed).toMatch(/ECONNREFUSED/);
    } finally { await b.close(); }
  });

  it('BYBIT: the last bar or one funding interval past the last settlement ends coverage; a finished month is cached, the current one never', async () => {
    const DEC20 = Date.UTC(2026, 11, 20), DEC1 = Date.UTC(2026, 11, 1), JAN1 = Date.UTC(2027, 0, 1), JAN5 = Date.UTC(2027, 0, 5), NOW = Date.UTC(2027, 0, 10);
    const lastBar = Date.UTC(2027, 0, 3, 12), lastFunding = Date.UTC(2027, 0, 2, 16);
    const root = tmp('reg-arch-by-');
    const asked: string[] = [];
    const fetchBybitMonth = (async (kind: string, sym: string, mm: number) => {
      asked.push(`${kind}:${sym}:${new Date(mm).toISOString().slice(0, 7)}`);
      const hi = Math.min(Date.UTC(new Date(mm).getUTCFullYear(), new Date(mm).getUTCMonth() + 1, 1), kind === 'kline' ? lastBar : lastFunding + 1);
      if (kind === 'kline') return minutes(Math.max(mm, DEC20), hi).map((t) => [String(t), '1', '1', '1', '1', '1']);
      const o: string[][] = [];
      for (let t = mm; t < hi; t += 8 * HOUR) o.push([String(t), '0.0001']);
      return o;
    }) as ArchiveIo['fetchBybitMonth'];
    const io: ArchiveIo = { fetchOne: (async () => { throw new Error('no Binance fetch in a Bybit test'); }) as ArchiveIo['fetchOne'], fetchBybitMonth };
    const load = async () => { const s = liveArchiveSource(root, NOW, io); try { return await s.load('BYBIT', 'BTC', DEC20 + 3 * HOUR, JAN5); } finally { await s.close(); } };
    const l = await load();
    expect(l.availEndMs).toBe(lastFunding + FUNDING_MAX_GAP_MS);
    expect(l.cd!.endMs).toBe(lastFunding + FUNDING_MAX_GAP_MS);
    expect(l.cd!.grid.span.t0Ms).toBe(DEC20);
    expect(l.cd!.grid.last).toBe((lastBar - DEC20) / MIN - 1);
    const sym = asked[0].split(':')[1];
    expect(asked).toEqual([`kline:${sym}:2026-12`, `funding:${sym}:2026-12`, `kline:${sym}:2027-01`, `funding:${sym}:2027-01`]);
    expect(existsSync(bybitPath(root, 'kline', sym, DEC1))).toBe(true);
    expect(existsSync(bybitPath(root, 'funding', sym, DEC1))).toBe(true);
    expect(existsSync(bybitPath(root, 'kline', sym, JAN1))).toBe(false);
    expect(existsSync(bybitPath(root, 'funding', sym, JAN1))).toBe(false);
    // The rerun reads December from the cache and asks the venue only for the current month; the same coverage.
    asked.length = 0;
    expect((await load()).availEndMs).toBe(l.availEndMs);
    expect(asked).toEqual([`kline:${sym}:2027-01`, `funding:${sym}:2027-01`]);
    expect(readdirSync(join(root)).sort()).toContain('bybit');
  });
});
