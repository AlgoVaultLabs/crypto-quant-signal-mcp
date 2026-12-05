// expectancy/ceiling/ceiling-render.ts — AOE-EXPECTANCY-CEILING-W1: the readout, as the vault results file (CH3).
//
// Formatting only: it reads a run's three stage outputs, checks they chain (each plan names its upstream output by
// sha256), and writes one markdown document wherever --out says. The caller names a vault path; nothing here may be
// written into the repository, which carries no figure.
import fs from 'node:fs';
import { canonicalJson, sha256Hex, type Stamp } from '../bench/bench-pass.js';
import { ALPHA } from '../../regime-diag/diag-spec.js';
import { COMPONENTS, FAMILY, conditionName, type FamilyKey } from './ceiling-spec.js';
import { kOf, type FinalRow, type FitRow, type HeldoutRow, type Reading } from './ceiling-read.js';
import { outFileOf, stageDir, type Plan } from './ceiling-pass.js';

/** T4's caveat, beside every E (results of AOE-EXPECTANCY-BENCH-W1). */
export const SPREAD_CAVEAT = 'Spread-snapshot caveat (T4): the slippage is one registered figure (0.05 % round trip), not each coin\'s measured spread; a coin whose live spread exceeds it has a lower E than shown.';

const f4 = (x: number | null): string => (x === null ? '—' : x.toFixed(4));
const cellText = (r: Reading): string =>
  `${r.state} · E† ${f4(r.e)} [${f4(r.lbE)}, ${f4(r.ubE)}] · ΔE ${f4(r.deltaE)} [${f4(r.lbDeltaE)}, ${f4(r.ubDeltaE)}] · n ${r.n} · n_eff ${r.nEff === null ? '—' : r.nEff.toFixed(1)} · days ${r.days}${r.state === 'too_little' ? ` · ${r.reason.replace(/\|/g, '/')}` : ''}`;
const esc = (s: string): string => s.replace(/\|/g, '\\|');

export function renderResults(run: string): { refuse: string | null; md?: string } {
  const read = <T>(f: string): T => JSON.parse(fs.readFileSync(f, 'utf8')) as T;
  const files = { fit: outFileOf(run, 'fit'), heldout: outFileOf(run, 'heldout'), check: outFileOf(run, 'check') };
  for (const f of Object.values(files)) if (!fs.existsSync(f)) return { refuse: `${f}: no such file` };
  const sha = (f: string): string => sha256Hex(fs.readFileSync(f));
  const hplan = read<Plan>(`${stageDir(run, 'heldout')}/plan.json`), cplan = read<Plan>(`${stageDir(run, 'check')}/plan.json`);
  if (hplan.upstream.fit !== sha(files.fit)) return { refuse: `${files.fit}: not the fit output the held-out plan froze (sha256)` };
  if (cplan.upstream.heldout !== sha(files.heldout)) return { refuse: `${files.heldout}: not the held-out output the check read (sha256)` };
  const fit = read<{ stamp: Stamp; rows: Array<{ cell: string; fit: FitRow; blockCalls: number; excludedLookAhead: number; drops: Record<string, number> }> }>(files.fit);
  const ho = read<{ stamp: Stamp; rows: Array<{ cell: string; heldout: HeldoutRow; blockCalls: number; excludedLookAhead: number; drops: Record<string, number> }> }>(files.heldout);
  const ck = read<{ stamp: Stamp; token: string; notRead: { UNDERPOWERED: string[]; INDETERMINATE: Array<{ cell: string; reason: string }> }; noSource: Array<{ venue: string; reason: string }>; rows: Array<FinalRow & { name: string; check?: Reading | null; checkMissing?: number; noLagShiftMin: number; holdMin: number }> }>(files.check);
  const K = kOf(ck.rows);
  const ka = (k: number): string => (k * ALPHA).toFixed(2);
  const counts = new Map<string, number>();
  for (const r of ck.rows) counts.set(r.name, (counts.get(r.name) ?? 0) + 1);
  const fitBy = new Map(fit.rows.map((r) => [r.cell, r] as const)), hoBy = new Map(ho.rows.map((r) => [r.cell, r] as const));
  const L: string[] = [];
  L.push('# AOE-EXPECTANCY-CEILING-W1 — results (CH3 read)', '');
  L.push('Private vault only. Every figure the read produced is here; nothing here goes to the repository or any public surface. Outcome figures are internal.', '');
  L.push(`- Token: \`${ck.token}\``);
  L.push(`- Stamp: venue ${ck.stamp.venue} · head \`${ck.stamp.head}\` · T4 registrationSha \`${ck.stamp.registrationSha}\` · ceiling \`${ck.stamp.inputs.ceiling}\``);
  L.push(`- Sources: fit \`${files.fit}\` sha256 \`${sha(files.fit)}\` · held-out \`${files.heldout}\` sha256 \`${sha(files.heldout)}\` · check \`${files.check}\` sha256 \`${sha(files.check)}\``);
  L.push(`- K (cells read at both floors, per key): CEILING ${K.CEILING} (K·α ${ka(K.CEILING)}) · NO_LAG ${K.NO_LAG} (K·α ${ka(K.NO_LAG)}) · SERVED ${K.SERVED} (K·α ${ka(K.SERVED)}) · α = ${ALPHA}`);
  L.push(`- Verdicts over ${ck.rows.length} BINANCE cells T4 read: ${[...counts.entries()].sort().map(([k, v]) => `${k} ${v}`).join(' · ')} — beside them, K·α: CEILING ${ka(K.CEILING)}, NO_LAG ${ka(K.NO_LAG)}, SERVED ${ka(K.SERVED)}`);
  L.push(`- Not read (T4 UNDERPOWERED, by name): ${ck.notRead.UNDERPOWERED.length} — ${ck.notRead.UNDERPOWERED.join(', ')}`);
  L.push(`- Not read (T4 INDETERMINATE, by name, with T4's cause): ${ck.notRead.INDETERMINATE.length} — ${ck.notRead.INDETERMINATE.map((x) => `${x.cell} (${x.reason})`).join('; ')}`);
  for (const v of ck.noSource) L.push(`- ${v.venue}: INDETERMINATE by name — ${v.reason}`);
  L.push(`- † ${SPREAD_CAVEAT}`, '');
  L.push('## Verdict per cell', '', `† ${SPREAD_CAVEAT}`, '');
  L.push('| cell | verdict | flag | CEILING | SERVED (frozen condition · calls it excluded for a missing input) | NO_LAG (frozen condition · shift · calls excluded) | check (BYBIT, SERVED wins only · calls excluded) |');
  L.push('|---|---|---|---|---|---|---|');
  for (const r of ck.rows) {
    const h = hoBy.get(r.cell)!.heldout;
    L.push(`| ${esc(r.cell)} | ${r.name} | ${r.verdict.flag ?? ''} | ${cellText(h.keys.CEILING.reading)} | ${h.keys.SERVED.cond} · ${h.keys.SERVED.missing} missing · ${cellText(h.keys.SERVED.reading)} | ${h.keys.NO_LAG.cond} · ${r.noLagShiftMin} min of a ${r.holdMin} min hold · ${h.keys.NO_LAG.missing} missing · ${cellText(h.keys.NO_LAG.reading)} | ${r.check === undefined ? '' : r.check === null ? 'no BYBIT cell' : `${r.checkMissing} missing · ${cellText(r.check)}`} |`);
  }
  L.push('', '## Fit block — the chosen conditions (frozen before the held-out read)', '', `† ${SPREAD_CAVEAT}`, '');
  L.push('| cell | fit calls | key | chosen | fit reading of the chosen condition | missing per slot |');
  L.push('|---|---|---|---|---|---|');
  for (const r of ck.rows) {
    const f = fitBy.get(r.cell)!;
    for (const key of ['SERVED', 'NO_LAG'] as FamilyKey[]) {
      const k = f.fit.keys[key];
      L.push(`| ${esc(r.cell)} | ${f.fit.n} | ${key} | ${k.chosen === null ? 'none' : conditionName(FAMILY[k.chosen])} | ${k.chosen === null ? 'no condition met the floors' : cellText(k.readings[k.chosen].reading)} | ${k.missing.join(' / ')} |`);
    }
  }
  L.push('', '## Component map (held-out block, SERVED; works = wins · broken = a powered negative · too little data = otherwise, floors n_eff 50 and 20 days)', '');
  L.push(`| cell | ${COMPONENTS.map((c) => `${c.id} ${c.dial}`).join(' | ')} |`);
  L.push(`|---|${COMPONENTS.map(() => '---').join('|')}|`);
  const word = (r: Reading): string => (r.state === 'wins' ? 'works' : r.state === 'fails' ? 'broken' : 'too little data');
  for (const r of ck.rows) {
    const h = hoBy.get(r.cell)!.heldout;
    L.push(`| ${esc(r.cell)} | ${h.components.map((c) => `${word(c.reading)} (n ${c.reading.n}${c.reading.e === null ? '' : `, E† ${f4(c.reading.e)}, ΔE ${f4(c.reading.deltaE)}`})`).join(' | ')} |`);
  }
  L.push('', '## Coverage', '');
  L.push('| cell | fit block calls | fit drops | held-out block calls | held-out excluded (look-ahead past T_DIAG_END) | held-out drops | held-out missing per slot, SERVED | held-out missing per slot, NO_LAG |');
  L.push('|---|---|---|---|---|---|---|---|');
  for (const r of ck.rows) {
    const f = fitBy.get(r.cell)!, h = hoBy.get(r.cell)!;
    L.push(`| ${esc(r.cell)} | ${f.blockCalls} | ${canonicalJson(f.drops)} | ${h.blockCalls} | ${h.excludedLookAhead} | ${canonicalJson(h.drops)} | ${h.heldout.missing.SERVED.join(' / ')} | ${h.heldout.missing.NO_LAG.join(' / ')} |`);
  }
  return { refuse: null, md: `${L.join('\n')}\n` };
}
