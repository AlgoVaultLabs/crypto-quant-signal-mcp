// tests/fixtures/spread-table/samples.ts — AOE-SPREAD-TABLE-W1: synthetic spread samples. Every figure is MADE UP; none
// comes from any read (spread figures go to the vault evidence only, never to this public repo).
import type { SpreadSample } from '../../../src/scripts/expectancy/spread/spread-table.js';

export const HOUR = 3_600_000;
/** A fixture window end, on the hour. */
export const TO = Date.UTC(2027, 1, 1);

/** `n` hourly samples ending at the last hour before `toMs`, cycling through `bps` (so the mean of a full cycle is known). */
export function hourly(venue: string, symbol: string, n: number, bps: ReadonlyArray<number | null> | number | null, toMs = TO): SpreadSample[] {
  const vals = Array.isArray(bps) ? bps : [bps as number | null];
  return Array.from({ length: n }, (_, i) => ({ venue, symbol, ts: toMs - (i + 1) * HOUR, spreadBps: vals[i % vals.length] }));
}

/** The rows as the pg driver hands them to the CLI: `ts` an int8 string, `spread_bps` a number or null. */
export function pgRows(samples: readonly SpreadSample[]): Array<Record<string, unknown>> {
  return samples.map((s) => ({ venue: s.venue, symbol: s.symbol, ts: String(s.ts), spread_bps: s.spreadBps }));
}

/** A deterministic shuffle (a fixed LCG), so order-independence is checked on one fixed permutation. */
export function shuffled<T>(xs: readonly T[], seed = 20261210): T[] {
  const out = [...xs];
  let s = seed >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
