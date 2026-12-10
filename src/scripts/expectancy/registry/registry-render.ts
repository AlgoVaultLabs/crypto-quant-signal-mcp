// expectancy/registry/registry-render.ts — AOE-CONDITION-REGISTRY-W1: the bench readout (CH3), as the vault results
// file, and its parity with T4's own read.
//
// Formatting and comparison only. For each venue it reads the bench output of a run and T4's read output for that
// venue (by the sha256 ceiling-pass.ts `t4ReadPinOf` gives — CEILING_REGISTERED.t4Reads, or BINANCE_REBIND.read for
// the fit venue under the rebind, AOE-BINANCE-REBIND-W1 A5 — which the bench's stamp also names), and compares, cell by
// cell, every value T4 recorded for the incumbent — the verdict, n, n_eff, days, E and its LB, E_random, ΔE and its
// LB, p, k, p*, c̄, the outcome counts and the drops — exactly. The caller names a vault path for the document; the
// repository never carries a figure.
import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson, sha256Hex } from '../bench/bench-pass.js';
import { REGISTERED, type Registered } from '../bench/bench-spec.js';
import { t4ReadPinOf } from '../ceiling/ceiling-pass.js';
import type { CeilingRegistered } from '../ceiling/ceiling-spec.js';
import { benchOutOf } from './registry-bench.js';
import { WAVE, costBasisOf } from './registry-spec.js';

/** The values T4's read row carries for a cell, compared one for one. */
export const PARITY_FIELDS = Object.freeze(['n', 'nEff', 'days', 'e', 'eRandom', 'deltaE', 'lbE', 'lbDeltaE', 'p', 'k', 'pStar', 'cMean', 'counts', 'drops'] as const);

type Row = Record<string, unknown>;
const f4 = (x: unknown): string => (typeof x === 'number' && Number.isFinite(x) ? x.toFixed(4) : '—');

/** `d.R` is the bench registration the rebind is keyed on (bench-spec.ts `rebindOf`); omitted, REGISTERED. */
export function renderResults(runs: ReadonlyArray<{ venue: string; run: string }>, d: { cacheRoot: string; CR: CeilingRegistered; R?: Registered | null }): { refuse: string | null; md?: string; mismatches?: string[]; cells?: number } {
  const R = d.R === undefined ? REGISTERED : d.R;
  const L: string[] = [], mismatches: string[] = [];
  let cells = 0;
  L.push(`# ${WAVE} — results (CH3 bench replay)`, '');
  L.push('Private vault only. Every figure here stays in the vault: none goes to the repository or a public surface. Outcome figures are internal.', '');
  for (const { venue, run } of runs) {
    const p = t4ReadPinOf(venue, { CR: d.CR, R });
    if (p.refuse !== null) return { refuse: p.refuse };
    const pin = p.pin!;
    const t4File = path.join(d.cacheRoot, pin.file), outFile = benchOutOf(run, venue);
    for (const f of [t4File, outFile]) if (!fs.existsSync(f)) return { refuse: `${f}: no such file` };
    const t4Buf = fs.readFileSync(t4File);
    if (sha256Hex(t4Buf) !== pin.sha256) return { refuse: `${t4File}: sha256 ≠ pinned ${pin.sha256}` };
    const t4 = JSON.parse(t4Buf.toString('utf8')) as { rows: Row[] };
    const out = JSON.parse(fs.readFileSync(outFile, 'utf8')) as { t4read: { sha256: string }; rows: Row[]; notRead: { UNDERPOWERED: string[]; INDETERMINATE: Array<{ cell: string; reason: string }> }; stamp: { head: string } };
    if (out.t4read.sha256 !== pin.sha256) return { refuse: `${outFile}: read against T4 output ${out.t4read.sha256}, not the pinned ${pin.sha256}` };
    const byCell = new Map(t4.rows.map((r) => [String(r.cell), r] as const));
    L.push(`## ${venue}`, '');
    L.push(`- Bench output: \`${outFile}\` (sha256 \`${sha256Hex(fs.readFileSync(outFile))}\`), code at \`${out.stamp.head}\`; T4 read output \`${pin.file}\` (sha256 \`${pin.sha256}\`).`);
    L.push(`- Cells read: ${out.rows.length}. Named, not read: UNDERPOWERED ${out.notRead.UNDERPOWERED.length}, INDETERMINATE ${out.notRead.INDETERMINATE.length}.`);
    L.push(`- Cost basis, beside every E below: ${String(out.rows[0]?.costBasis ?? costBasisOf(NaN))}.`, '');
    L.push('| cell | verdict | n | n_eff | days | E [LB, UB] | E_random | ΔE [LB, UB] | max losing streak | max drawdown R | T4 parity |');
    L.push('|---|---|---|---|---|---|---|---|---|---|---|');
    for (const r of out.rows) {
      cells++;
      const cell = String(r.cell), t = byCell.get(cell);
      const off: string[] = [];
      if (t === undefined) off.push('no T4 row');
      else {
        if (t.status !== r.verdict) off.push(`verdict ${String(r.verdict)} ≠ ${String(t.status)}`);
        for (const k of PARITY_FIELDS) if (canonicalJson(r[k] ?? null) !== canonicalJson(t[k] ?? null)) off.push(`${k} ${canonicalJson(r[k] ?? null)} ≠ ${canonicalJson(t[k] ?? null)}`);
      }
      for (const o of off) mismatches.push(`${venue} ${cell}: ${o}`);
      L.push(`| ${cell} | ${String(r.verdict)} | ${String(r.n)} | ${f4(r.nEff)} | ${String(r.days)} | ${f4(r.e)} [${f4(r.lbE)}, ${f4(r.ubE)}] | ${f4(r.eRandom)} | ${f4(r.deltaE)} [${f4(r.lbDeltaE)}, ${f4(r.ubDeltaE)}] | ${String(r.maxLosingStreak)} | ${f4(r.maxDrawdownR)} | ${off.length === 0 ? 'equal' : `${off.length} differ`} |`);
    }
    L.push('');
    L.push(`UNDERPOWERED (named, not read): ${out.notRead.UNDERPOWERED.join(', ') || 'none'}.`, '');
    L.push(`INDETERMINATE (named, not read): ${out.notRead.INDETERMINATE.map((x) => `${x.cell} (${x.reason})`).join('; ') || 'none'}.`, '');
  }
  L.push('## Parity with T4', '', `Mismatches: ${mismatches.length} over ${cells} cell(s).`, '');
  for (const m of mismatches) L.push(`- ${m}`);
  return { refuse: null, md: `${L.join('\n')}\n`, mismatches, cells };
}
