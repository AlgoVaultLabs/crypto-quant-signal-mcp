// expectancy/evolve/evolve-self-test.ts — AOE-CONDITION-EVOLVE-W1 design item 5: the token's two-way self-test.
//
// Three synthetic rounds through the real diagnoser, generator and token: one that must queue (a FAILING cell whose
// higher-confidence calls carry the higher E − E_random → a floor challenger), one that must record an empty round
// and name why (a STABLE cell), and one that must refuse (a pre-score reading past the bench window). The self-test
// passes only when each yields its expected token; the seams let a test break the logic and watch it fail.
// Synthetic numbers only: no outcome, no research figure.
import { incumbentOf, type Condition } from '../registry/registry-spec.js';
import { REGIME_LABELS } from '../ceiling/ceiling-spec.js';
import { mulberry32 } from '../../regime-diag/rng.js';
import type { DiagData } from './evolve-diag.js';
import { cellIncumbentOf, type GateCell } from './evolve-frame.js';
import { evolveRound, evolveTokenOf, proposalsOf, type PreScore, type RoundIn, type RoundOpts } from './evolve-round.js';
import { EVOLVE_REGISTERED } from './evolve-spec.js';

const DAY_MS = 86_400_000;
/** The self-test's serving condition and its gate cell. */
export const ST_PARENT: Condition = incumbentOf('BINANCE', '1h', 'long', 'S2@4h');
const ST_CELL: GateCell = { venue: 'BINANCE', tf: '1h', servedSide: 'long', bracket: 'S2@4h', incumbent: ST_PARENT };
export const ST_OPTS: RoundOpts = Object.freeze({
  E: EVOLVE_REGISTERED,
  diag: Object.freeze({ B: 400, seed: 20261215, minNEff: 50, minDays: 20 }),
});

/** A synthetic window of `days` UTC days ending on the bench window's last day, `perDay` calls a day on one coin:
 *  calls alternate between confidence `lo.conf` and `hi.conf`, each a target (+2 R) with its arm's probability, else a
 *  stop (−1 R); the random arm draws m entries per call at `pRandom`. One stratum per day. `shift` lowers both arms'
 *  target probability by `dp` over the last `lastDays` days. */
export function synthWindow(o: { days: number; perDay: number; m: number; lo: { conf: number; p: number }; hi: { conf: number; p: number }; pRandom: number; seed: number; endMs?: number; shift?: { lastDays: number; dp: number } }): DiagData {
  const rnd = mulberry32(o.seed), end = o.endMs ?? EVOLVE_REGISTERED.windowEndMs, endDay = Math.floor(end / DAY_MS);
  const d: DiagData = { calls: { stratum: [], v: [], conf: [], label: [], mask: [] }, strata: { key: [], day: [], random: [] }, m: o.m, lastMs: end, lastRowMs: end };
  for (let k = 0; k < o.days; k++) {
    const day = endDay - o.days + 1 + k, s = d.strata.key.length;
    d.strata.key.push(JSON.stringify([day, 'BINANCE', 'SYN', 'long']));
    d.strata.day.push(day);
    const draws: number[] = [];
    for (let i = 0; i < o.perDay; i++) {
      const arm = i % 2 === 0 ? o.lo : o.hi;
      d.calls.stratum.push(s); d.calls.conf.push(arm.conf); d.calls.label.push(i % REGIME_LABELS.length); d.calls.mask.push(1 << (i % 3));
      const dp = o.shift && k >= o.days - o.shift.lastDays ? o.shift.dp : 0;
      d.calls.v.push(rnd() < arm.p - dp ? 2 : -1);
      for (let j = 0; j < o.m; j++) draws.push(rnd() < o.pRandom ? 2 : -1);
    }
    d.strata.random.push(draws);
  }
  return d;
}

const FAILING_BY_INPUT = { days: 300, perDay: 20, m: 2, lo: { conf: 55, p: 0.15 }, hi: { conf: 75, p: 0.45 }, pRandom: 0.3, seed: 7 };
const STABLE = { days: 300, perDay: 20, m: 2, lo: { conf: 55, p: 0.45 }, hi: { conf: 75, p: 0.45 }, pRandom: 0.45, seed: 8 };

/** Synthetic pre-scores of the floor challengers of ST_PARENT: the lowest other floor clears the screen and ranks first;
 *  one is below its parent's E, one is not READ, one clears but ranks second in the cell. */
export function stPrescores(lastMs = EVOLVE_REGISTERED.windowEndMs): PreScore[] {
  const fl = proposalsOf(ST_PARENT, 'input').queueable;
  const at = (i: number, o: Partial<PreScore>): PreScore => ({
    conditionId: fl[i].c.id, status: 'READ', reason: 'LB(E) > 0 and LB(ΔE) > 0', lbDeltaE: 0.2, deltaE: 0.3, e: 0.3, records: 1000,
    armE: 0.3, parentE: -0.1, firstDay: Math.floor(lastMs / DAY_MS) - 299, lastDay: Math.floor(lastMs / DAY_MS), lastMs, ...o,
  });
  return [at(0, {}), at(1, { armE: -0.2 }), at(2, { status: 'INDETERMINATE', reason: 'n_eff below the floor' }), at(3, { lbDeltaE: 0.1 })];
}

/** The self-test's three rounds. */
export function stRounds(nowMs: number): Array<{ name: string; input: RoundIn; want: RegExp }> {
  return [
    { name: 'a FAILING cell attributed to the input queues its best floor challenger', input: { round: 1, nowMs, pending: [], cells: [{ cell: ST_CELL, data: synthWindow(FAILING_BY_INPUT), prescores: stPrescores() }] }, want: /^EVOLVE_ROUND_VERDICT=RECORDED — round=1 cells=1 queued=1 \(1h\|long floor\)$/ },
    { name: 'a STABLE cell records an empty round and names why', input: { round: 1, nowMs, pending: [], cells: [{ cell: ST_CELL, data: synthWindow(STABLE), prescores: [] }] }, want: /^EVOLVE_ROUND_VERDICT=RECORDED — round=1 cells=1 queued=0: no cell is DEGRADING or FAILING/ },
    { name: 'a pre-score past the bench window refuses the round', input: { round: 1, nowMs, pending: [], cells: [{ cell: ST_CELL, data: synthWindow(FAILING_BY_INPUT), prescores: stPrescores(EVOLVE_REGISTERED.windowEndMs + 60_000) }] }, want: /^EVOLVE_ROUND_VERDICT=INDETERMINATE — a row reading .* reached the generator/ },
  ];
}

/** The frame's tie order on three synthetic READ rows of one (tf, side): equal LB(E), then equal E. */
function frameCheck(): string | null {
  const row = (bracket: string, lbE: number, e: number): Parameters<typeof cellIncumbentOf>[0][number] => {
    const c = incumbentOf('BINANCE', '1h', 'short', bracket);
    return { conditionId: c.id, venue: 'BINANCE', tf: '1h', servedSide: 'short', sideRule: 'follow', shape: c.bracket.shape, holdH: c.bracket.holdH, regime: 'any', floor: c.dials.floor, origin: 'incumbent', status: 'READ', e, lbE };
  };
  const rows = [row('S5@8h', 0.1, 0.2), row('S2@24h', 0.1, 0.2), row('S2@4h', 0.1, 0.1)];
  const a = cellIncumbentOf(rows, 'BINANCE'), b = cellIncumbentOf([...rows].reverse(), 'BINANCE');
  const ok = a.cells.length === 1 && a.cells[0].bracket === b.cells[0].bracket && a.cells[0].bracket === 'S2@24h';
  return ok ? null : `frame tie: ${a.cells.map((c) => c.bracket).join(',')} / ${b.cells.map((c) => c.bracket).join(',')}, want S2@24h both ways`;
}

/** EVOLVE_SELFTEST: every round yields its expected token, and the frame's tie order holds. */
export function evolveSelfTest(seams: { tokenOf?: typeof evolveTokenOf; round?: typeof evolveRound } = {}): { ok: boolean; lines: string[] } {
  const tokenOf = seams.tokenOf ?? evolveTokenOf, round = seams.round ?? evolveRound;
  const lines: string[] = [];
  let ok = true;
  for (const c of stRounds(Date.UTC(2026, 11, 15))) {
    const t = tokenOf(round(c.input, ST_OPTS));
    const pass = c.want.test(t.line) && t.code === (/RECORDED/.test(c.want.source) ? 0 : 3);
    ok &&= pass;
    lines.push(`${pass ? 'PASS' : 'FAIL'} — ${c.name}: ${t.line} (exit ${t.code})`);
  }
  const empty = tokenOf({ verdict: 'RECORDED', reason: '', round: 1, cells: [], queue: [] });
  const emptyOk = empty.code === 3 && /^EVOLVE_ROUND_VERDICT=INDETERMINATE/.test(empty.line);
  ok &&= emptyOk;
  lines.push(`${emptyOk ? 'PASS' : 'FAIL'} — RECORDED with 0 queued and no reason is INDETERMINATE: ${empty.line}`);
  const f = frameCheck();
  ok &&= f === null;
  lines.push(`${f === null ? 'PASS' : 'FAIL'} — the frame's tie order is LB(E), then E, then BRACKET_MENU, whatever the row order${f === null ? '' : `: ${f}`}`);
  return { ok, lines };
}
