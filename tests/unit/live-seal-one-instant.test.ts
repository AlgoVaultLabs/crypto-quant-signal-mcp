// tests/unit/live-seal-one-instant.test.ts — AOE-LIVE-SEAL-LIFT-W1 (ARC-AOE-AUTOTUNE T21): this arc's live seal is ONE
// instant, read three ways.
//
// Ruling 2026-12-20 (Mr.1): the arc's live seals lift with the 17 Jan seal, SEAL_LIFT (src/scripts/ads1/spec.ts,
// epoch 1800180000 = 2027-01-17T10:00:00Z). Three readers hold it:
//   registry  registry-spec.ts LIVE_SEAL_UNTIL_MS            (the condition scorer's date seal, sealOf)
//   gate      gate-spec.ts GATE_REGISTERED.liveSealUntilMs   (the gate's and the weekly loop's SEALED)
//   wrapper   ops/cron/aoe-loop.sh SEAL_END                  (where the wrapper's 8-day stale clock starts)
// `oneInstantRefusal` is the predicate; each side's mutant below must make it refuse. The regime seal does not move.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SEAL_LIFT } from '../../src/scripts/ads1/spec.js';
import { LIVE_SEAL_UNTIL_MS, REGIME_SEAL_UNTIL_MS } from '../../src/scripts/expectancy/registry/registry-spec.js';
import { GATE_REGISTERED } from '../../src/scripts/expectancy/gate/gate-spec.js';

const ROOT = resolve(__dirname, '../..');
const LOOP_SH = readFileSync(join(ROOT, 'ops/cron/aoe-loop.sh'), 'utf8');
const GATE_SPEC = readFileSync(join(ROOT, 'src/scripts/expectancy/gate/gate-spec.ts'), 'utf8');

/** aoe-loop.sh's SEAL_END as epoch ms, or null when the wrapper carries no single parseable `SEAL_END=<ISO-8601 Z>` line. */
function sealEndOf(sh: string): number | null {
  const lines = [...sh.matchAll(/^SEAL_END=(.*)$/gm)].map((m) => m[1]);
  if (lines.length !== 1 || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(lines[0])) return null;
  const ms = Date.parse(lines[0]);
  return Number.isFinite(ms) ? ms : null;
}

/** Why the three readers are not one instant (SEAL_LIFT), by name; null when they are. */
function oneInstantRefusal(registryMs: number, gateMs: number, sh: string, liftS: number = SEAL_LIFT): string | null {
  const shellMs = sealEndOf(sh), liftMs = liftS * 1000;
  if (shellMs === null) return 'aoe-loop.sh carries no single parseable SEAL_END=<ISO-8601 Z> line';
  const said: Array<[string, number]> = [['registry-spec.ts LIVE_SEAL_UNTIL_MS', registryMs], ['gate-spec.ts GATE_REGISTERED.liveSealUntilMs', gateMs], ['aoe-loop.sh SEAL_END', shellMs]];
  const off = said.filter(([, ms]) => ms !== liftMs);
  return off.length === 0 ? null : off.map(([who, ms]) => `${who} is ${Number.isFinite(ms) ? new Date(ms).toISOString() : String(ms)}, not SEAL_LIFT ${new Date(liftMs).toISOString()}`).join('; ');
}

describe('the live seal is one instant: SEAL_LIFT, 2027-01-17T10:00:00Z', () => {
  it('SEAL_LIFT is epoch 1800180000, 2027-01-17T10:00:00.000Z', () => {
    expect(SEAL_LIFT).toBe(1800180000);
    expect(new Date(SEAL_LIFT * 1000).toISOString()).toBe('2027-01-17T10:00:00.000Z');
  });

  it('the registry, the gate and aoe-loop.sh (its SEAL_END, parsed) all hold it', () => {
    expect(sealEndOf(LOOP_SH)).toBe(Date.parse('2027-01-17T10:00:00Z'));
    expect(LIVE_SEAL_UNTIL_MS).toBe(SEAL_LIFT * 1000);
    expect(GATE_REGISTERED.liveSealUntilMs).toBe(SEAL_LIFT * 1000);
    expect(oneInstantRefusal(LIVE_SEAL_UNTIL_MS, GATE_REGISTERED.liveSealUntilMs, LOOP_SH)).toBeNull();
  });

  it('GATE_REGISTERED takes registry-spec.ts LIVE_SEAL_UNTIL_MS by import, not a literal of its own', () => {
    expect(GATE_SPEC).toMatch(/^import \{[^}]*\bLIVE_SEAL_UNTIL_MS\b[^}]*\} from '\.\.\/registry\/registry-spec\.js';$/m);
    expect(GATE_SPEC).toMatch(/^ {2}liveSealUntilMs: LIVE_SEAL_UNTIL_MS,$/m);
  });

  it('a mutant on each side fails it: the registry, the gate, the wrapper, each off by the smallest step it can hold', () => {
    const g = GATE_REGISTERED.liveSealUntilMs;
    const shell = (iso: string): string => LOOP_SH.replace(/^SEAL_END=.*$/m, `SEAL_END=${iso}`);
    expect(oneInstantRefusal(LIVE_SEAL_UNTIL_MS + 1, g, LOOP_SH)).toMatch(/^registry-spec\.ts LIVE_SEAL_UNTIL_MS is 2027-01-17T10:00:00\.001Z, not SEAL_LIFT/);
    expect(oneInstantRefusal(LIVE_SEAL_UNTIL_MS - 1, g, LOOP_SH)).toMatch(/^registry-spec\.ts LIVE_SEAL_UNTIL_MS is 2027-01-17T09:59:59\.999Z/);
    expect(oneInstantRefusal(LIVE_SEAL_UNTIL_MS, g + 1, LOOP_SH)).toMatch(/^gate-spec\.ts GATE_REGISTERED\.liveSealUntilMs is 2027-01-17T10:00:00\.001Z/);
    expect(oneInstantRefusal(LIVE_SEAL_UNTIL_MS, g - 1, LOOP_SH)).toMatch(/^gate-spec\.ts GATE_REGISTERED\.liveSealUntilMs is 2027-01-17T09:59:59\.999Z/);
    expect(oneInstantRefusal(LIVE_SEAL_UNTIL_MS, g, shell('2027-01-17T10:00:01Z'))).toMatch(/^aoe-loop\.sh SEAL_END is 2027-01-17T10:00:01\.000Z/);
    expect(oneInstantRefusal(LIVE_SEAL_UNTIL_MS, g, shell('2027-01-17T09:59:59Z'))).toMatch(/^aoe-loop\.sh SEAL_END is 2027-01-17T09:59:59\.000Z/);
    // the seals this wave moved off, each on its own side
    expect(oneInstantRefusal(Date.parse('2027-01-24T10:00:00Z'), g, LOOP_SH)).toMatch(/registry-spec/);
    expect(oneInstantRefusal(LIVE_SEAL_UNTIL_MS, Date.parse('2027-01-24T10:15:00Z'), LOOP_SH)).toMatch(/gate-spec/);
    expect(oneInstantRefusal(LIVE_SEAL_UNTIL_MS, g, shell('2027-01-24T10:15:00Z'))).toMatch(/aoe-loop\.sh/);
  });

  it('a wrapper whose SEAL_END cannot be read refuses — never a pass on nothing', () => {
    const g = GATE_REGISTERED.liveSealUntilMs;
    for (const sh of [LOOP_SH.replace(/^SEAL_END=.*$/m, ''), LOOP_SH.replace(/^SEAL_END=.*$/m, 'SEAL_END=2027-01-17'), LOOP_SH.replace(/^SEAL_END=.*$/m, 'SEAL_END=2027-01-17T10:00:00Z\nSEAL_END=2027-01-17T10:00:00Z'), '']) {
      expect(sealEndOf(sh)).toBeNull();
      expect(oneInstantRefusal(LIVE_SEAL_UNTIL_MS, g, sh)).toMatch(/no single parseable SEAL_END/);
    }
  });

  it('the regime seal does not move: 2027-06-16T00:00:00Z', () => {
    expect(new Date(REGIME_SEAL_UNTIL_MS).toISOString()).toBe('2027-06-16T00:00:00.000Z');
  });
});
