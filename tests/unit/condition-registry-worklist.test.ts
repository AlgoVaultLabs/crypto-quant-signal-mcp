// AOE-CONDITION-NIGHTLY-W1 (ARC-AOE-AUTOTUNE T12), ruling Q8 → B: pass 2's worklist, packed. The main process holds
// what every powered window needs that the store lacks from the power gate until pass 2 reaches that coin; as objects
// it was its high-water mark. The worklist keeps it as Int32 runs per coin and hands each coin's entries back once.
import { describe, expect, it } from 'vitest';
import { Worklist } from '../../src/scripts/expectancy/registry/nightly-worklist.js';

const DAY = 86_400_000;
const g = (bracket: string) => ({ venue: 'BYBIT', tf: '5m', side: 'long' as const, bracket });

describe('the pass-2 worklist: per coin, packed, in the order it was filled', () => {
  it('hands back every field of every entry, per coin in insertion order, coins sorted, each coin once', () => {
    const wl = new Worklist();
    wl.add('BYBIT|BBB', g('S1@24h'), 'BYBIT|5m|long|S1@24h', 20_000 * DAY, [7, 3], 0, 18, 0, [4]);
    wl.add('BYBIT|AAA', g('S2@0.5h'), 'BYBIT|5m|long|S2@0.5h', 20_001 * DAY, [], 9, 27, 2, [0, 5]);
    wl.add('BYBIT|BBB', g('S2@0.5h'), 'BYBIT|5m|long|S2@0.5h', 19_999 * DAY, [1], 0, 9, 0, [5, 4]);
    expect(wl.coins()).toEqual(['BYBIT|AAA', 'BYBIT|BBB']);
    expect(wl.take('BYBIT|BBB')).toEqual([
      { g: g('S1@24h'), gk: 'BYBIT|5m|long|S1@24h', dayMs: 20_000 * DAY, calls: [7, 3], drawsFrom: 0, drawsTo: 18, part: 0, conds: [4] },
      { g: g('S2@0.5h'), gk: 'BYBIT|5m|long|S2@0.5h', dayMs: 19_999 * DAY, calls: [1], drawsFrom: 0, drawsTo: 9, part: 0, conds: [5, 4] },
    ]);
    expect(wl.take('BYBIT|BBB')).toEqual([]);
    expect(wl.take('BYBIT|AAA')).toEqual([{ g: g('S2@0.5h'), gk: 'BYBIT|5m|long|S2@0.5h', dayMs: 20_001 * DAY, calls: [], drawsFrom: 9, drawsTo: 27, part: 2, conds: [0, 5] }]);
    expect(wl.coins()).toEqual([]);
  });

  it('holds a month turn\'s entries in Int32 runs — 1.2 M entries in ≤ 8 bytes per number stored, slack included', () => {
    const wl = new Worklist();
    const n = 1_200_000, coins = 740;
    for (let i = 0; i < n; i++) wl.add(`BINANCE|C${i % coins}`, g(`S${i % 55}@4h`), `BINANCE|5m|long|S${i % 55}@4h`, (20_000 + (i % 400)) * DAY, [i], 0, 9, 0, [i % 2420]);
    const ints = n * (7 + 1 + 1);
    expect(wl.bytes()).toBeGreaterThanOrEqual(ints * 4);
    expect(wl.bytes()).toBeLessThanOrEqual(ints * 8);
    const back = wl.take('BINANCE|C1');
    expect(back).toHaveLength(Math.ceil((n - 1) / coins));
    expect(back[1]).toEqual({ g: g(`S${(1 + coins) % 55}@4h`), gk: `BINANCE|5m|long|S${(1 + coins) % 55}@4h`, dayMs: (20_000 + ((1 + coins) % 400)) * DAY, calls: [1 + coins], drawsFrom: 0, drawsTo: 9, part: 0, conds: [(1 + coins) % 2420] });
  });

  it('refuses what an Int32 run cannot hold exactly — never a silently wrapped number', () => {
    const wl = new Worklist();
    expect(() => wl.add('BYBIT|AAA', g('S1@24h'), 'BYBIT|5m|long|S1@24h', 20_000 * DAY + 1, [1], 0, 9, 0, [0])).toThrow(/UTC day/);
    expect(() => wl.add('BYBIT|AAA', g('S1@24h'), 'BYBIT|5m|long|S1@24h', 20_000 * DAY, [2 ** 31], 0, 9, 0, [0])).toThrow(/Int32/);
    expect(() => wl.add('BYBIT|AAA', g('S1@24h'), 'BYBIT|5m|long|S1@24h', 20_000 * DAY, [1], 0, 1.5, 0, [0])).toThrow(/Int32/);
    expect(wl.coins()).toEqual([]);
  });
});
