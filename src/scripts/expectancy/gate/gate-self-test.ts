// expectancy/gate/gate-self-test.ts — AOE-CONDITION-GATE-W1 (ARC-AOE-AUTOTUNE T7): the synthetic round and the gate's
// two-way self-test.
//
// Every number here is MADE UP: a fixture T4 registration (FX_R) and its own GATE_REGISTERED twin (FX_G), bound by sha
// the way the real pair is, a ρ̂ table of zeros, and trades drawn from a fixed hash. No figure from any read enters
// this file, and nothing here is reachable from the CLI's arguments: the CLI runs the real REGISTERED pair only.
import { netE } from '../expectancy.js';
import { registrationShaOf, sha256Hex } from '../bench/bench-pass.js';
import { toTrade } from '../bench/bench-sim.js';
import { CORPUS_FROM_MS, DAY_MS, REGISTERED, RHO_WINDOW, T_DIAG_END_MS, type Registered } from '../bench/bench-spec.js';
import { MIN_TRACKABLE_CONFIDENCE } from '../../../lib/published-population.js';
import { conditionOf, incumbentOf, tradedSide, type Condition, type Dials } from '../registry/registry-spec.js';
import type { TradeRow } from '../registry/registry-live.js';
import { GATE_REGISTERED, TOKEN, gateBindRefusal, type GateRegistered } from './gate-spec.js';
import { gateRound, gateTokenOf, type CellIn, type ConditionIn, type GateDeps, type GateInput, type GateResult, type SpreadTable } from './gate-round.js';

const HOUR_MS = 3_600_000;
/** The fixture's first UTC day: after every seal (live, 2027-01-24; regime, 2027-06-16). */
export const FX_DAY0 = Date.UTC(2027, 6, 1);
export const FX_RHO = `${JSON.stringify({
  rho: Object.fromEntries(['long|S2@4h', 'long|S2@8h', 'long|S2@24h', 'short|S2@4h', 'short|S2@24h'].map((k) => [k, { upper: 0 }])),
  window: { from: new Date(RHO_WINDOW.fromMs).toISOString(), to: new Date(RHO_WINDOW.endMs).toISOString(), source: 'fixture — not a read' },
})}\n`;
export const FX_R: Registered = Object.freeze({
  path: 'fixture', m: 2, seed: 'AOE-CONDITION-GATE-FX', B: 200, minNEff: 10, slippagePct: Object.freeze({ BINANCE: 0.05, BYBIT: 0.05 }),
  skeletonSha: '', deltaR: 0.5, underpowered: Object.freeze([]), rhoSha256: sha256Hex(FX_RHO), inputs: Object.freeze({}), rhoK: 4, minDays: 20,
  windows: Object.freeze({ corpusFromMs: CORPUS_FROM_MS, tDiagEndMs: T_DIAG_END_MS, rhoFromMs: RHO_WINDOW.fromMs, rhoEndMs: RHO_WINDOW.endMs }),
});
export const FX_G: GateRegistered = Object.freeze({ ...GATE_REGISTERED, t4RegistrationSha: registrationShaOf(FX_R) });
export const FX_DEPS: GateDeps = Object.freeze({ R: FX_R, G: FX_G });
/** A spread table naming its instrument and window, every fixture coin at the registered 0.05 % (so it charges
 *  exactly what REGISTERED does). Not a measurement. */
export const fxSpreads = (rows: Array<[string, string, number]> = [['BINANCE', 'AAA', 0.05], ['BYBIT', 'AAA', 0.05]]): SpreadTable => ({
  instrument: 'fixture — not a measurement', window: { fromMs: FX_DAY0 - DAY_MS, toMs: FX_DAY0 },
  rows: rows.map(([venue, coin, roundTripPct]) => ({ venue, coin, roundTripPct })),
});

/** The fixture cell's incumbent: BINANCE 1h long, S2@4h, follow, any regime, the trackable floor. */
export const FX_INC = incumbentOf('BINANCE', '1h', 'long', 'S2@4h');
/** A challenger one (or more) dials from `parent`. */
export const challengerOf = (parent: Condition, o: Partial<Dials>): Condition => conditionOf(parent.scope, { ...parent.dials, ...o }, 'challenger', parent.id);
export const conditionInOf = (c: Condition, firstRunId: string): ConditionIn => ({
  conditionId: c.id, venue: c.scope.venue, timeframe: c.scope.tf, servedSide: c.scope.servedSide, sideRule: c.dials.sideRule, bracket: c.bracket.id,
  regimeFilter: c.dials.regime, confidenceFloor: c.dials.floor, origin: c.origin, parentId: c.parentId, firstRunId,
});
export const cellInOf = (inc: Condition, servingId: string, challengerIds: string[]): CellIn =>
  ({ venue: inc.scope.venue, timeframe: inc.scope.tf, servedSide: inc.scope.servedSide, incumbentId: inc.id, servingId, challengerIds });

/** A fixed hash of three whole numbers to [0, 1). */
export function u01(a: number, b: number, c: number): number {
  let h = (a * 374_761_393 + b * 668_265_263 + c * 2_246_822_519) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1_274_126_177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4_294_967_296;
}

export interface ArmSpec {
  /** First fixture day (0 = FX_DAY0) and how many days, `perDay` arm-0 entries a day on one coin. */
  fromDay: number; days: number; perDay: number;
  /** Target rate of the cell and of its random arm (FX_R.m entries per cell entry, same stratum). */
  p: number; pRandom: number;
  era?: string; salt?: number; coin?: string;
  /** Arm-0 kinds in order, overriding `p` (a scripted path). */
  script?: ReadonlyArray<'target' | 'stop'>;
}
/** Both arms of one condition's window, as T6 stores them, with net R by bench-sim `toTrade` and T1 `netE`. */
export function tradesFor(c: Condition, s: ArmSpec): TradeRow[] {
  const out: TradeRow[] = [], era = s.era ?? 'e1:fx', salt = s.salt ?? 1, coin = s.coin ?? 'AAA', slip = FX_R.slippagePct[c.scope.venue] as number;
  const row = (arm: 0 | 1, key: string, kind: 'target' | 'stop', entryMs: number): TradeRow => {
    const t = toTrade({ kind, markPct: null, exitIdx: -1, fundingPct: 0, stopPct: c.bracket.stop }, c.bracket, c.scope.venue, coin, tradedSide(c), slip, entryMs);
    const e = netE([t]).e;
    return { conditionId: c.id, arm, callKey: key, era, runId: 'fx-run', coin, entryMs, exitMs: entryMs + HOUR_MS, kind, stopPct: c.bracket.stop, markPct: null, fundingPct: 0, netR: Number.isFinite(e) ? e : null };
  };
  let j = 0;
  for (let d = s.fromDay; d < s.fromDay + s.days; d++) {
    for (let i = 0; i < s.perDay; i++, j++) {
      const at = FX_DAY0 + d * DAY_MS + i * HOUR_MS + 5 * 60_000;
      const win = s.script ? s.script[j % s.script.length] === 'target' : u01(d, i, salt) < s.p;
      out.push(row(0, `fx|${salt}|${d}|${i}`, win ? 'target' : 'stop', at));
      for (let r = 0; r < FX_R.m; r++) out.push(row(1, `${era}|${d}#${i}.${r}`, u01(d, i * 8 + r, salt + 7_919) < s.pRandom ? 'target' : 'stop', at + 60_000 * (r + 1)));
    }
  }
  return out;
}

/** The self-test's round: one cell, its incumbent serving, one challenger (floor +5) on 30 days that clears. */
export function fixtureRound(o: { challenger?: Condition } = {}): GateInput {
  const ch = o.challenger ?? challengerOf(FX_INC, { floor: MIN_TRACKABLE_CONFIDENCE + 5 });
  return {
    round: 1, timeMs: FX_DAY0 + 31 * DAY_MS, rho: FX_RHO, spreads: fxSpreads(),
    conditions: [conditionInOf(FX_INC, 'run-0'), conditionInOf(ch, 'run-1')],
    cells: [cellInOf(FX_INC, FX_INC.id, [ch.id])],
    trades: [...tradesFor(FX_INC, { fromDay: 0, days: 30, perDay: 10, p: 0.4, pRandom: 0.33, salt: 1 }), ...tradesFor(ch, { fromDay: 0, days: 30, perDay: 10, p: 0.62, pRandom: 0.33, salt: 2 })],
    scores: [FX_INC, ch].map((c) => ({ conditionId: c.id, era: 'e1:fx', n: 300, nEff: 300, days: 30, maxLosingStreak: null, maxDrawdownR: null })),
    ledger: [],
  };
}

/** Every array of a round reversed: the gate must not see the difference. */
export const reversedRound = (i: GateInput): GateInput => ({
  ...i, conditions: [...i.conditions].reverse(), cells: [...i.cells].reverse().map((c) => ({ ...c, challengerIds: [...c.challengerIds].reverse() })),
  trades: [...i.trades].reverse(), scores: [...i.scores].reverse(), ledger: [...i.ledger].reverse(),
});

// ── the self-test ──────────────────────────────────────────────────────────────────────────────────────────────────
/** Two ways: the token's truth table, and fixture rounds that must promote, must refuse, and must write nothing. Each
 *  way has a seam a mutant breaks (tests/unit/condition-gate.test.ts proves both can fail). */
export function gateSelfTest(seams: { tokenOf?: typeof gateTokenOf; round?: typeof gateRound } = {}): { ok: boolean; lines: string[] } {
  const tokenOf = seams.tokenOf ?? gateTokenOf, round = seams.round ?? gateRound;
  const lines: string[] = [];
  const check = (name: string, ok: boolean): void => { lines.push(`${ok ? 'ok' : 'FAIL'} ${name}`); };
  const counts = { PROMOTE: 0, FAILED_LOOK: 0, NO_DECISION: 0, UNDERPOWERED: 0, INDETERMINATE: 0, REFUSED: 0, DEFERRED: 0, RETIRED: 0, DEMOTE: 0, KEEP: 0 };
  const roundRec = { gate: 'x', round: 1, timeMs: 1, kind: 'ROUND' as const, t4: 'x', rhoSha256: 'x', cells: 1, counts, fitVenue: 'BINANCE', spreads: { instrument: 'x', window: { fromMs: 0, toMs: 1 }, rows: 0 }, alphaTotal: 0.025, maxLooks: 6, alphaLook: 0.025 / 6, holm: [], looks: [], alphaSpent: 0 };
  const cellRec = { gate: 'x', round: 1, timeMs: 1, kind: 'CELL' as const, cell: 'c', incumbentId: 'i', servingBefore: { origin: 'incumbent' as const, conditionId: 'i' }, servingAfter: { origin: 'incumbent' as const, conditionId: 'i' }, promoted: null, demoted: null, outcome: 'NO_CHALLENGER' as const, counts, why: 'none cleared: no challenger' };
  const decided: GateResult = { verdict: 'DECIDED', reason: '', decisions: [], ledger: [cellRec, roundRec] };
  const tk = tokenOf(decided);
  check('DECIDED, exit 0, when a cell was judged', tk.line.startsWith(`${TOKEN}=DECIDED — `) && tk.code === 0);
  check('INDETERMINATE, exit 3, when the round was refused', tokenOf({ verdict: 'INDETERMINATE', reason: 'x', decisions: [], ledger: [] }).code === 3);
  check('INDETERMINATE, exit 3, when no cell record was written, whatever the verdict says', tokenOf({ ...decided, ledger: [roundRec] }).code === 3);

  const good = round(fixtureRound(), FX_DEPS);
  const promoted = good.decisions.filter((d) => d.kind === 'PROMOTE');
  check('a challenger one dial away that clears every bar is PROMOTED, and the round is DECIDED (exit 0)', good.verdict === 'DECIDED' && promoted.length === 1 && tokenOf(good).code === 0);
  check('the same round with its arrays reversed writes byte-identical records', JSON.stringify(round(reversedRound(fixtureRound()), FX_DEPS)) === JSON.stringify(good));
  const two = round(fixtureRound({ challenger: challengerOf(FX_INC, { floor: MIN_TRACKABLE_CONFIDENCE + 5, sideRule: 'fade' }) }), FX_DEPS);
  check('a challenger two dials away is REFUSED (dials) and nothing is promoted', two.verdict === 'DECIDED' && two.decisions.length === 1 && two.decisions[0].kind === 'REFUSED' && two.decisions[0].cause === 'dials');
  const unreg = round({ ...fixtureRound(), rho: FX_RHO.replace('"upper":0', '"upper":0.5') }, FX_DEPS);
  check('an unregistered ρ̂ refuses the round: INDETERMINATE, exit 3, nothing recorded', unreg.verdict === 'INDETERMINATE' && unreg.ledger.length === 0 && tokenOf(unreg).code === 3);
  const noInstrument = round({ ...fixtureRound(), spreads: { ...fxSpreads(), instrument: '' } }, FX_DEPS);
  check('a spread table that names no instrument refuses the round: INDETERMINATE, nothing recorded', noInstrument.verdict === 'INDETERMINATE' && noInstrument.ledger.length === 0);
  check('the shipped GATE_REGISTERED binds the shipped T4 REGISTERED by sha', gateBindRefusal(REGISTERED, GATE_REGISTERED) === null);
  return { ok: lines.every((l) => l.startsWith('ok')), lines };
}
