// tests/unit/expectancy-brackets-parity.test.ts — AOE-EXPECTANCY-CORE-W1 (ARC-AOE-AUTOTUNE T1).
//
// Parity: the registered bracket menu is the regime menu (diag-spec.ts SHAPES × HOLDS_H, imported, never copied)
// plus exactly the two extras at k = 3 (X1 1 % / 3 %, X2 1σ_H / 3σ_H), each at every registered hold. Nothing else
// enters it, nothing in it can be edited, and an id the menu does not hold resolves to null, never to a neighbour.
import { describe, expect, it } from 'vitest';
import { HOLDS_H, SHAPES } from '../../src/scripts/regime-diag/diag-spec.js';
import { BRACKET_MENU, EXTRA_SHAPES, bracketById, bracketId, kOf } from '../../src/scripts/expectancy/brackets.js';

describe('the registered bracket menu (AOE-EXPECTANCY-CORE-W1)', () => {
  it('is SHAPES × HOLDS_H, in the registered order, field for field', () => {
    const regime = BRACKET_MENU.filter((b) => SHAPES.some((s) => s.id === b.shape));
    expect(regime.length).toBe(SHAPES.length * HOLDS_H.length);
    let i = 0;
    for (const s of SHAPES) {
      for (const h of HOLDS_H) {
        expect(regime[i], `${s.id} at ${h} h`).toEqual({ id: bracketId(s.id, h), shape: s.id, stop: s.stop, target: s.target, sigma: s.sigma, holdH: h });
        i++;
      }
    }
  });

  it('adds exactly the two extras at k = 3, each at every registered hold, and nothing else', () => {
    expect(EXTRA_SHAPES.map((s) => ({ ...s }))).toEqual([
      { id: 'X1', stop: 1, target: 3, sigma: false },
      { id: 'X2', stop: 1, target: 3, sigma: true },
    ]);
    const extra = BRACKET_MENU.filter((b) => !SHAPES.some((s) => s.id === b.shape));
    expect(extra.length).toBe(2 * HOLDS_H.length);
    expect([...new Set(extra.map((b) => b.shape))]).toEqual(['X1', 'X2']);
    for (const x of EXTRA_SHAPES) {
      expect(extra.filter((b) => b.shape === x.id).map((b) => b.holdH)).toEqual([...HOLDS_H]);
    }
    expect(BRACKET_MENU.length).toBe((SHAPES.length + 2) * HOLDS_H.length);
  });

  it('ids are unique, and bracketById resolves every menu id to its own bracket', () => {
    const ids = BRACKET_MENU.map((b) => b.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const b of BRACKET_MENU) expect(bracketById(b.id)).toBe(b);
    expect(bracketById('S2@24h')).toEqual({ id: 'S2@24h', shape: 'S2', stop: 1, target: 2, sigma: false, holdH: 24 });
    expect(bracketById('X2@0.5h')).toEqual({ id: 'X2@0.5h', shape: 'X2', stop: 1, target: 3, sigma: true, holdH: 0.5 });
  });

  it('an id the menu does not hold resolves to null — no default bracket, no nearest match', () => {
    for (const id of ['S2@12h', 'S10@4h', 'X3@4h', 'S2', 's2@24h', 'S2@24', ' S2@24h', '', null, undefined, 24, {}]) {
      expect(bracketById(id), String(id)).toBeNull();
    }
  });

  it('kOf is target ÷ stop: the menu spans k = 0.5, 1, 1.5, 2, 3', () => {
    const k = Object.fromEntries([...SHAPES, ...EXTRA_SHAPES].map((s) => [s.id, kOf(s)]));
    expect(k).toEqual({ S1: 1.5, S2: 2, S3: 2, S4: 2, S5: 2, S6: 1, S7: 1, S8: 0.5, S9: 0.5, X1: 3, X2: 3 });
    expect([...new Set(BRACKET_MENU.map(kOf))].sort((a, b) => a - b)).toEqual([0.5, 1, 1.5, 2, 3]);
  });

  it('is frozen, row by row', () => {
    expect(Object.isFrozen(BRACKET_MENU)).toBe(true);
    expect(Object.isFrozen(EXTRA_SHAPES)).toBe(true);
    for (const b of BRACKET_MENU) expect(Object.isFrozen(b), b.id).toBe(true);
    for (const s of EXTRA_SHAPES) expect(Object.isFrozen(s), s.id).toBe(true);
  });
});
