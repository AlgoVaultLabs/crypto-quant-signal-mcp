/**
 * Unit tests for AUTO-TRACE-W1 canonical capability SoT module.
 *
 * Asserts EXCHANGES/EXCHANGE_COUNT shape, TIMEFRAMES match the Zod enum at
 * src/index.ts:97, and floorRoundTo10 behavior for asset_count formatting.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXCHANGES,
  EXCHANGE_COUNT,
  PROMOTED_VENUE_IDS,
  TIMEFRAMES,
  TIMEFRAME_COUNT,
  floorRoundTo10,
} from '../../src/lib/capabilities.js';
import { getVenueBudget } from '../../src/lib/venue-budget-registry.js';

const __filename = fileURLToPath(import.meta.url);
const REPO_ROOT = join(dirname(__filename), '..', '..');

describe('capabilities SoT — exchange list', () => {
  it('EXCHANGES has the canonical 15 entries in canonical order', () => {
    // OPS-VENUE-GO-LIVE-2026-06-30: 5→12 (7 appended). OPS-VENUE-GO-LIVE-15-W1: 12→15 (WHITEBIT/BITMART/XT).
    // OPS-BITMART-ENUM-RECONCILE-W1: 15→14 — BITMART retired 2026-08-27, removed from the static SoT
    // so EXCHANGE_COUNT stops overstating (it published 15 while byExchange served 14 for 7 days).
    // OPS-WEEX-PROMOTE-W1: 14→15 — WEEX promoted 2026-09-04 under a dated operator override.
    expect(EXCHANGES.map((e) => e.id)).toEqual(['HL', 'BINANCE', 'BYBIT', 'OKX', 'BITGET', 'ASTER', 'BINGX', 'GATE', 'HTX', 'KUCOIN', 'MEXC', 'PHEMEX', 'WHITEBIT', 'XT', 'WEEX']);
  });
  it('EXCHANGES has display labels for every entry', () => {
    for (const e of EXCHANGES) {
      expect(typeof e.label).toBe('string');
      expect(e.label.length).toBeGreaterThan(0);
    }
  });
  it('EXCHANGE_COUNT === EXCHANGES.length', () => {
    expect(EXCHANGE_COUNT).toBe(EXCHANGES.length);
    expect(EXCHANGE_COUNT).toBe(15);
  });
  it('EXCHANGES is frozen (cannot mutate at runtime)', () => {
    expect(Object.isFrozen(EXCHANGES)).toBe(true);
  });
});

describe('capabilities SoT — timeframe list', () => {
  it('TIMEFRAMES has 11 canonical entries (matches Zod enum at src/index.ts:97)', () => {
    expect(TIMEFRAMES).toEqual(['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d']);
    expect(TIMEFRAME_COUNT).toBe(11);
  });
  it('TIMEFRAMES matches the Zod enum literal at src/index.ts (drift guard)', () => {
    // Read src/index.ts and extract the Zod enum to verify they stay in sync.
    const idx = readFileSync(join(REPO_ROOT, 'src/index.ts'), 'utf8');
    const m = idx.match(/timeframe:\s*z\.enum\(\[([^\]]+)\]\)/);
    expect(m).not.toBeNull();
    const enumLiterals = m![1]
      .split(',')
      .map((s) => s.trim().replace(/^['"]|['"]$/g, ''));
    expect(enumLiterals).toEqual([...TIMEFRAMES]);
  });
});

describe('ONE perp default + ONE timeframe set across the public schemas (ARCH-MCP-CALL-PIPELINE-W1 CH2 R3)', () => {
  // Q-PIPE-2 rows 1–2 (a): `DEFAULT_PERP_TIMEFRAME` (market-route.ts) is the only RUNTIME perp default —
  // every channel's get_trade_call resolves through it. The Bazaar input schemas are PUBLIC bytes frozen
  // by R-1, so they are not derived from it; they are pinned EQUAL to it here, and their enum to TIMEFRAMES.
  it('the Bazaar get_trade_signal timeframe enum IS TIMEFRAMES and its default IS DEFAULT_PERP_TIMEFRAME', async () => {
    const { BAZAAR_ROUTES } = await import('../../src/lib/x402-bazaar.js');
    const { DEFAULT_PERP_TIMEFRAME } = await import('../../src/lib/market-route.js');
    const tf = (BAZAAR_ROUTES.get_trade_signal.inputSchema as { properties: { timeframe: { enum: string[]; default: string } } }).properties.timeframe;
    expect(tf.enum).toEqual([...TIMEFRAMES]);
    expect(tf.default).toBe(DEFAULT_PERP_TIMEFRAME);
    expect(DEFAULT_PERP_TIMEFRAME).toBe('15m');
  });
  it('the Bazaar scan_trade_calls timeframe enum IS TIMEFRAMES and its default IS SCAN_TIMEFRAME_DEFAULT (= the MCP zod default)', async () => {
    const { BAZAAR_ROUTES } = await import('../../src/lib/x402-bazaar.js');
    const { SCAN_TIMEFRAME_DEFAULT } = await import('../../src/lib/tool-param-schema.js');
    const tf = (BAZAAR_ROUTES.scan_trade_calls.inputSchema as { properties: { timeframe: { enum: string[]; default: string } } }).properties.timeframe;
    expect(tf.enum).toEqual([...TIMEFRAMES]);
    expect(tf.default).toBe(SCAN_TIMEFRAME_DEFAULT);
  });
  it('the Bazaar get_market_regime timeframe enum IS REGIME_TIMEFRAMES and its default IS REGIME_TIMEFRAME_DEFAULT', async () => {
    const { BAZAAR_ROUTES } = await import('../../src/lib/x402-bazaar.js');
    const { REGIME_TIMEFRAMES, REGIME_TIMEFRAME_DEFAULT } = await import('../../src/lib/tool-param-schema.js');
    const tf = (BAZAAR_ROUTES.get_market_regime.inputSchema as { properties: { timeframe: { enum: string[]; default: string } } }).properties.timeframe;
    expect(tf.enum).toEqual([...REGIME_TIMEFRAMES]);
    expect(tf.default).toBe(REGIME_TIMEFRAME_DEFAULT);
  });
  it('REGIME-15M-SERVE-W1: that enum is the only Bazaar byte that moved — every route equals 481675f6 with it set back', async () => {
    // sha256 of JSON.stringify(route), each recorded from the 481675f6 tree (the wave's BASE) with get_market_regime's
    // timeframe enum set to the literal it held there. A later wave that edits a route re-records its hash here.
    // OPS-AUDIT-REMEDIATION-HIGH-W3 CH2 (SEC-02, ruling Q3): every coin/asset property also carries the ONE
    // coin identity as its `pattern`. It is asserted here, then set back with the enum, so these hashes
    // still prove that nothing else moved.
    // OPS-X402-COINBASE-TEXT-LIMIT-W1 re-recorded get_trade_signal, scan_funding_arb, get_market_regime and
    // get_support_resistance_zones: only their `description` changed, to fit Coinbase's 500-character limit.
    // OPS-X402-OPENAPI-W1: every route also carries a `title`, for `/openapi.json` alone. It is asserted
    // here, then removed, so these hashes still prove that nothing else moved.
    const { createHash } = await import('node:crypto');
    const { BAZAAR_ROUTES } = await import('../../src/lib/x402-bazaar.js');
    const { COIN_PATTERN } = await import('../../src/lib/coin-identity.js');
    const AT_BASE: Record<string, string> = {
      get_trade_signal: '7412ac7ffa1d51a32d9a8e33b09fe144e85185df8ec1b2089107bc88d55407c0',
      scan_funding_arb: 'e2c225ef5ad87f49183c88d6ff6afda5210b6cdc4a2705409bcaaf762a7eeef0',
      get_market_regime: '566aeaf76c56bdad253f344420bfe7751f06d2f767dafd2fad3369f5105a9fce',
      scan_trade_calls: '4267e376d152ac4c374b8f9229603d07cf5603e9132699dc687870c927d6de07',
      get_equity_call: '17024d6b869616e5002d5a1d44c5d6749fd6f4713075337b4f90219d2025a2a0',
      get_equity_regime: '633939660fa036c06ecd03c35d579afedaa114299210feab6c71043c903dd6d5',
      pre_trade_check: 'cf2ff340b498e4471d5209784bb4346b173a3870743bfadabc75bb66359e9aff',
      get_support_resistance_zones: '67688ac29000bb2e4f9fa772b6e264454b7a4b62278839e50d6ce7bf78482830',
    };
    const TITLES: Record<string, string> = {
      get_trade_signal: 'Composite Trade Call',
      scan_funding_arb: 'Funding Arbitrage Scanner',
      get_market_regime: 'Market Regime Classifier',
      scan_trade_calls: 'Market Scanner',
      get_equity_call: 'Equity Trade Call',
      get_equity_regime: 'Equity Market Regime',
      pre_trade_check: 'Pre-Trade Check',
      get_support_resistance_zones: 'Support and Resistance Zones',
    };
    const now: Record<string, string> = {};
    let stamped = 0;
    for (const [name, route] of Object.entries(BAZAAR_ROUTES as Record<string, unknown>)) {
      const r = JSON.parse(JSON.stringify(route)) as { title?: string; inputSchema: { properties: { timeframe: { enum: string[] } } } };
      expect(r.title, name).toBe(TITLES[name]);
      delete r.title;
      if (name === 'get_market_regime') {
        expect(r.inputSchema.properties.timeframe.enum).toEqual(['15m', '1h', '4h', '1d']);
        r.inputSchema.properties.timeframe.enum = ['1h', '4h', '1d'];
      }
      for (const [prop, spec] of Object.entries(r.inputSchema.properties as unknown as Record<string, { type?: string; items?: { pattern?: string }; pattern?: string }>)) {
        if (!['coin', 'coins', 'symbol', 'asset'].includes(prop)) continue;
        const target = spec.type === 'array' ? spec.items : spec;
        expect(target?.pattern, `${name}.${prop}`).toBe(COIN_PATTERN);
        delete target!.pattern;
        stamped++;
      }
      now[name] = createHash('sha256').update(JSON.stringify(r)).digest('hex');
    }
    expect(stamped).toBe(6);
    expect(now).toEqual(AT_BASE);
  });
});

describe('capabilities SoT — floorRoundTo10', () => {
  it('rounds floor to nearest 10', () => {
    expect(floorRoundTo10(718)).toBe(710);
    expect(floorRoundTo10(710)).toBe(710);
    expect(floorRoundTo10(719)).toBe(710);
    expect(floorRoundTo10(720)).toBe(720);
    expect(floorRoundTo10(0)).toBe(0);
    expect(floorRoundTo10(9)).toBe(0);
  });
  it('returns 0 for invalid inputs', () => {
    expect(floorRoundTo10(NaN)).toBe(0);
    expect(floorRoundTo10(-5)).toBe(0);
    expect(floorRoundTo10(Infinity)).toBe(0);
  });
});

describe('capabilities SoT — leaderboard (LB_EX_*) covers every promoted venue', () => {
  // OPS-VENUE-GO-LIVE-15-W1: LB_EX_ORDER/LABEL/COLOR are plain objects in index.ts (NOT a
  // Record<PromotedVenueId>), so tsc does NOT force them. This text-extraction guard is what fails
  // the build when a venue is added to EXCHANGES but forgotten in the leaderboard — mirrors the
  // TIMEFRAMES↔Zod-enum drift guard above.
  const idx = readFileSync(join(REPO_ROOT, 'src/index.ts'), 'utf8');
  const arrLiteral = (name: string): string[] => {
    const m = idx.match(new RegExp(`var ${name} = \\[([^\\]]+)\\]`));
    expect(m, `${name} array literal not found`).not.toBeNull();
    return m![1].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
  };
  const objKeys = (name: string): string[] => {
    const m = idx.match(new RegExp(`var ${name} = \\{([^}]+)\\}`));
    expect(m, `${name} object literal not found`).not.toBeNull();
    return [...m![1].matchAll(/(\w+)\s*:/g)].map((x) => x[1]);
  };

  it('LB_EX_ORDER === PROMOTED_VENUE_IDS (same set + order)', () => {
    expect(arrLiteral('LB_EX_ORDER')).toEqual([...PROMOTED_VENUE_IDS]);
  });
  it('LB_EX_LABEL + LB_EX_COLOR have a key for every promoted venue', () => {
    const labels = objKeys('LB_EX_LABEL');
    const colors = objKeys('LB_EX_COLOR');
    for (const id of PROMOTED_VENUE_IDS) {
      expect(labels, `LB_EX_LABEL missing ${id}`).toContain(id);
      expect(colors, `LB_EX_COLOR missing ${id}`).toContain(id);
    }
  });
  // ── OPS-BITMART-ENUM-RECONCILE-W1 — projection parity for the venue CHIP strip ──
  // Four sites on /track-record project the venue list: :4835 (SSR, from EXCHANGES), the leaderboard
  // (guarded by `if (!e) return` against byExchange), the exchange filter TABS, and the client chip
  // re-render. Only the leaderboard is guarded, so for the other three the ONLY thing keeping a
  // retired venue off the public page is that LB_EX_ORDER/EXCHANGES no longer contain it. That makes
  // PARITY the correct assertion — not "chips subset of byExchange", which would still pass while a
  // retired venue sat in the static list (BitMart painted a live chip for 7 days exactly that way).
  it('LB_EX_LABEL / LB_EX_COLOR carry NO key beyond the promoted set (extras ship GREEN otherwise)', () => {
    // `toContain` above proves nothing is MISSING; without this, a leftover retired venue survives as
    // dead data and still paints a chip. This is the assertion that fails on a stale BITMART entry.
    expect([...objKeys('LB_EX_LABEL')].sort()).toEqual([...PROMOTED_VENUE_IDS].sort());
    expect([...objKeys('LB_EX_COLOR')].sort()).toEqual([...PROMOTED_VENUE_IDS].sort());
  });

  it('the chip strip + filter tabs project from LB_EX_ORDER, so they inherit that parity', () => {
    // If either stops projecting from LB_EX_ORDER, the parity above no longer covers it and this
    // test must be revisited — that is the point of asserting the SOURCE, not the output.
    expect(idx, 'chip strip must project from LB_EX_ORDER').toMatch(
      /chipsEl\.innerHTML = LB_EX_ORDER\.map/);
    expect(idx, 'exchange filter tabs must project from LB_EX_ORDER').toMatch(
      /\[\{\s*id:\s*'all'[^\]]*\]\.concat\(LB_EX_ORDER\.map/);
  });

  it('no RETIRED venue appears in any venue projection (the live-page defect this closes)', () => {
    // BITMART was retired 2026-08-27 and kept painting on the public page until 2026-09-03.
    for (const name of ['LB_EX_ORDER', 'LB_EX_LABEL', 'LB_EX_COLOR']) {
      expect(idx.match(new RegExp(`var ${name} = [^;]+;`))![0],
        `${name} still carries a retired venue`).not.toMatch(/BITMART/);
    }
    expect(PROMOTED_VENUE_IDS as readonly string[]).not.toContain('BITMART');
  });

  it('no two venues share a leaderboard colour (Design.md)', () => {
    const m = idx.match(/var LB_EX_COLOR = \{([^}]+)\}/);
    const hexes = [...m![1].matchAll(/'(#[0-9a-fA-F]{3,8})'/g)].map((x) => x[1].toLowerCase());
    expect(hexes.length).toBe(PROMOTED_VENUE_IDS.length);
    expect(new Set(hexes).size).toBe(hexes.length);
  });
});

describe('capabilities SoT — every promoted venue has a rate-limit budget', () => {
  // OPS-VENUE-GO-LIVE-15-W1: VENUE_BUDGETS is a tsc-exhaustive Record<PromotedVenueId>, but this
  // asserts the RUNTIME lookup actually resolves (guards a shadow-only or null budget entry) —
  // the mechanism that keeps a promoted venue from cron-seeding with zero cross-process pacing.
  it('getVenueBudget is non-null for every PromotedVenueId', () => {
    for (const id of PROMOTED_VENUE_IDS) {
      expect(getVenueBudget(id), `no budget for ${id}`).not.toBeNull();
    }
  });
});

/**
 * REGIME-15M-SERVE-W1 CH2 (T3) — GET /capabilities publishes each tool's admission timeframes.
 *
 * ONE source: `TOOL_ADMISSION_TIMEFRAMES` (src/lib/tool-admission-timeframes.ts), one entry per canonical tool,
 * holding the very symbols the pipeline rows held before (null where a tool has no single-timeframe admission).
 * The pipeline rows read it (the admission and its refusal are unchanged), and `projectCapabilities()` projects
 * it, ordered by bar duration. A leaf, because feature-registry cannot import the pipeline: the pipeline imports
 * `getFeature` from feature-registry at runtime (a cycle), and feature-registry is data + types only.
 */
describe('REGIME-15M-SERVE-W1 CH2 — /capabilities timeframes, projected from the admission leaf', () => {
  const ROW_SYMBOL: Record<string, string> = {
    get_trade_call: 'TIMEFRAMES', get_market_regime: 'REGIME_TIMEFRAMES', scan_trade_calls: 'TIMEFRAMES',
    get_equity_call: 'TIMEFRAMES', scan_market_regimes: 'REGIME_SNAPSHOT_TIMEFRAMES', pre_trade_check: 'REGIME_SNAPSHOT_TIMEFRAMES',
  };

  it('the leaf: one entry per canonical tool, the same objects the pipeline rows held, null elsewhere, frozen', async () => {
    const { TOOL_ADMISSION_TIMEFRAMES } = await import('../../src/lib/tool-admission-timeframes.js');
    const { FEATURE_REGISTRY } = await import('../../src/lib/feature-registry.js');
    const { REGIME_TIMEFRAMES } = await import('../../src/lib/tool-param-schema.js');
    const { REGIME_SNAPSHOT_TIMEFRAMES } = await import('../../src/lib/regime-snapshot-timeframes.js');
    const BY_SYMBOL: Record<string, readonly string[]> = { TIMEFRAMES, REGIME_TIMEFRAMES, REGIME_SNAPSHOT_TIMEFRAMES };
    expect(Object.keys(TOOL_ADMISSION_TIMEFRAMES).sort()).toEqual(FEATURE_REGISTRY.map((f) => f.name).sort());
    for (const [tool, set] of Object.entries(TOOL_ADMISSION_TIMEFRAMES)) {
      if (ROW_SYMBOL[tool]) expect(set, tool).toBe(BY_SYMBOL[ROW_SYMBOL[tool]]);
      else expect(set, tool).toBeNull();
    }
    expect(Object.isFrozen(TOOL_ADMISSION_TIMEFRAMES)).toBe(true);
  });

  it('every pipeline row reads its own leaf entry, and nothing else declares an admission set', () => {
    const s = readFileSync(join(REPO_ROOT, 'src/lib/tool-call-pipeline.ts'), 'utf8');
    const rows = [...s.matchAll(/\n {2,4}timeframes: ([^\n]+),\n/g)].map((m) => m[1]);
    expect(rows.length).toBe(12);
    for (const r of rows) expect(r).toMatch(/^TOOL_ADMISSION_TIMEFRAMES\.[a-z_]+$/);
    // each row names its OWN tool: the row key that precedes it (TRADE_CALL_ROW is get_trade_call's)
    const tools = s.slice(s.indexOf('\nconst TOOLS: {'));
    const own = [...tools.matchAll(/\n {2}([a-z_]+): \{[\s\S]*?\n {4}timeframes: TOOL_ADMISSION_TIMEFRAMES\.([a-z_]+),/g)];
    for (const m of own) expect(m[2], m[1]).toBe(m[1]);
    expect(own.length).toBe(11);
    expect(s).toMatch(/const TRADE_CALL_ROW: ToolRow = \{[\s\S]*?\n {2}timeframes: TOOL_ADMISSION_TIMEFRAMES\.get_trade_call,/);
  });

  it('projectCapabilities: get_market_regime 15m 1h 4h 1d; the snapshot tools 1h 4h 1d; the alias its canonical\'s; none elsewhere', async () => {
    const { projectCapabilities, getFeature } = await import('../../src/lib/feature-registry.js');
    const { TOOL_ADMISSION_TIMEFRAMES } = await import('../../src/lib/tool-admission-timeframes.js');
    const { intervalMsFor } = await import('../../src/lib/candle-guard.js');
    const tools = projectCapabilities().tools;
    const tf = (n: string) => tools.find((t) => t.name === n)!.timeframes;
    expect(tf('get_market_regime')).toEqual(['15m', '1h', '4h', '1d']);
    expect(tf('scan_market_regimes')).toEqual(['1h', '4h', '1d']);
    expect(tf('pre_trade_check')).toEqual(['1h', '4h', '1d']);
    expect(tf('get_trade_signal')).toEqual(tf('get_trade_call'));
    expect(tf('get_trade_call')).toEqual([...TIMEFRAMES]);
    for (const t of tools) {
      const set = TOOL_ADMISSION_TIMEFRAMES[getFeature(t.name)!.name as keyof typeof TOOL_ADMISSION_TIMEFRAMES];
      if (set === null) { expect(Object.hasOwn(t, 'timeframes'), t.name).toBe(false); continue; }
      expect([...t.timeframes!].sort(), t.name).toEqual([...set].sort());
      const ms = t.timeframes!.map((x) => intervalMsFor(x)!);
      expect(ms, t.name).toEqual([...ms].sort((a, b) => a - b));
    }
    expect(tools.filter((t) => t.timeframes).map((t) => t.name).sort()).toEqual(
      ['get_equity_call', 'get_market_regime', 'get_trade_call', 'get_trade_signal', 'pre_trade_check', 'scan_market_regimes', 'scan_trade_calls'],
    );
  });
});
