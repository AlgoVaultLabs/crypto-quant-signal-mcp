/**
 * reasoning-lead-agrees-with-call.test.ts — SIGNAL-REASONING-SERVED-LEAD-W1.
 *
 * THE BUG CLASS. Every one-line consumer of `reasoning` shows sentence 1 ALONE: the MCP digest's
 * `trimReasoning`, the bot's `_trim_reasoning` mirror, and through them the weekly Telegram
 * showcase, `/scan`, `/scanwatch` and the dev.to showcase. So sentence 1 IS the reason those
 * readers get. Under the fade rule the served call is the OPPOSITE side of the reading sentence 1
 * described, and the disclosure sat in sentence 2, so the weekly showcase of 2026-12-07 published
 *
 *     🔴 PIEVERSE — SELL @ $4.53 · 78% conviction · TRENDING_UP
 *        💡 Regime is trending up on the moving-average cross → bullish
 *
 * THE INVARIANT. For a directional served call, sentence 1 never argues the other side and never
 * says "no call". Pinned three ways, because each alone has a blind spot:
 *
 *   1. PRODUCER — `resolveVerdictRule` over its whole finite domain: every change of side between
 *      the reading (rule M) and the served call is DECLARED (variant ≠ M). An undeclared inversion
 *      is the one state the renderer cannot know to disclose, so it must be unreachable.
 *   2. RENDERER — `renderVerdictReasoning` over every declared variant, iterated from the
 *      renderer's own `RULE_VARIANT_SENTENCE` (a new variant is covered without editing this
 *      file) × every call × suppression × closed market × counterweight × the >280 ladders.
 *   3. COMPOSITION — the real `getTradeSignal` on every committed F timeframe and two M ones,
 *      projected through the real digest consumer (`enrichScanCall` → `renderScanDigestLine`),
 *      which is what a reader actually receives.
 *
 * SPAWN BUDGET: none — nothing here spawns a process.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../src/lib/exchange-adapter.js', () => ({ getAdapter: vi.fn() }));
vi.mock('../../src/lib/performance-db.js', () => ({
  recordSignal: vi.fn(),
  recordFunding: vi.fn(),
  recordHoldCount: vi.fn(),
  getFundingZScore: vi.fn().mockResolvedValue(null),
  getDb: vi.fn(),
  isShortLivedScript: () => false,
}));
vi.mock('../../src/lib/scorer-input-capture.js', () => ({ recordScorerInputCapture: vi.fn() }));
vi.mock('../../src/lib/band-signal-capture.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/band-signal-capture.js')>()),
  recordBandSignalCapture: vi.fn(),
}));
vi.mock('../../src/lib/hold-decision-capture.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/hold-decision-capture.js')>()),
  recordHoldDecision: vi.fn(),
}));

import {
  VERDICT_RULE_ASSIGNMENT, REGISTRY_TIMEFRAMES, TREND_REGIMES,
  type VerdictRuleAssignment, type RuleVariant,
} from '../../src/lib/verdict-rule-assignment.js';
import { resolveVerdictRule, KILL_SWITCH_ENV, _setRegistryOverrideForTest } from '../../src/lib/verdict-rule-registry.js';
import * as verdictFactors from '../../src/lib/verdict-factors.js';
import { renderVerdictReasoning, type FactorLedger, type FactorRow } from '../../src/lib/verdict-factors.js';
import { enrichScanCall, renderScanDigestLine } from '../../src/lib/scan-digest.js';
import { getTradeSignal } from '../../src/tools/get-trade-call.js';
import { getAdapter } from '../../src/lib/exchange-adapter.js';
import { resetLicenseCache } from '../../src/lib/license.js';
import { _setSnapshotForTest, _clearCache, _setScorerOverride } from '../../src/lib/cross-asset-grid.js';
import type { AssetContext, Candle, ExchangeAdapter, LicenseInfo, SignalVerdict } from '../../src/types.js';

type Side = 'bullish' | 'bearish';
const sideOf = (call: string): Side | null => (call === 'BUY' ? 'bullish' : call === 'SELL' ? 'bearish' : null);
const other = (s: Side): Side => (s === 'bullish' ? 'bearish' : 'bullish');
const callFor = (s: Side): SignalVerdict => (s === 'bullish' ? 'BUY' : 'SELL');

/** Sentence 1 exactly as every one-line consumer cuts it (`trimReasoning` / `_trim_reasoning`). */
const sentenceOne = (reasoning: string): string => reasoning.trim().split('. ')[0];

/** The 💡 line a reader receives for this call — the REAL consumer, not a copy of its rule. */
function digestWhy(call: SignalVerdict, reasoning: string): string {
  const block = renderScanDigestLine({ coin: 'PIEVERSE', call, confidence: 78, regime: 'TRENDING_UP', reasoning });
  const line = block.split('\n').find((l) => l.trimStart().startsWith('💡'));
  return line ? line.trim().replace(/^💡\s*/, '') : '';
}

/**
 * The invariant. Returns the violations (empty ⇒ clean) so a failure names the exact text.
 * HOLD is not checked: a HOLD may legitimately lean (a bullish read below the BUY cut).
 */
function violations(call: SignalVerdict, reasoning: string): string[] {
  const side = sideOf(call);
  if (!side) return [];
  const out: string[] = [];
  const wrong = new RegExp(`\\b${other(side)}\\b`, 'i');
  for (const [where, text] of [['sentence 1', sentenceOne(reasoning)], ['digest 💡', digestWhy(call, reasoning)]] as const) {
    if (wrong.test(text)) out.push(`${call}: ${where} argues ${other(side)} — "${text}"`);
    if (/\bno call\b/i.test(text)) out.push(`${call}: ${where} says "no call" — "${text}"`);
  }
  return out;
}

// ── 1. PRODUCER — every side change is declared ─────────────────────────────────────────────────

function uniform(v: RuleVariant): VerdictRuleAssignment {
  return Object.fromEntries(REGISTRY_TIMEFRAMES.map((tf) => [tf, { TRENDING_UP: v, TRENDING_DOWN: v }])) as VerdictRuleAssignment;
}

describe('1. producer: resolveVerdictRule declares every change of side', () => {
  it('over its whole domain: timeframe × regime × M × v1 × assignment × kill switch', () => {
    const timeframes = [...REGISTRY_TIMEFRAMES, '1m'];
    const regimes = [...TREND_REGIMES, 'RANGING', 'VOLATILE', null];
    // M's side follows its raw sign (deriveVerdict: BUY ⇔ raw > cut, SELL ⇔ raw < −cut); a HOLD can lean either way.
    const ms = [
      { signal: 'BUY' as SignalVerdict, rawScore: 60, confidence: 67 },
      { signal: 'SELL' as SignalVerdict, rawScore: -62, confidence: 70 },
      { signal: 'HOLD' as SignalVerdict, rawScore: 12, confidence: 15 },
      { signal: 'HOLD' as SignalVerdict, rawScore: -12, confidence: 15 },
    ];
    const v1s: SignalVerdict[] = ['BUY', 'SELL', 'HOLD'];
    const options = [
      { label: 'committed', opts: { env: {} } },
      { label: 'all-F', opts: { assignment: uniform('F'), env: {} } },
      { label: 'all-H (store shipped)', opts: { assignment: uniform('H'), hHoldStore: true, env: {} } },
      { label: 'all-F + kill switch', opts: { assignment: uniform('F'), env: { [KILL_SWITCH_ENV]: '1' } } },
    ];
    let checked = 0;
    let inversions = 0;
    const undeclared: string[] = [];
    for (const { label, opts } of options) {
      for (const timeframe of timeframes) {
        for (const regime of regimes) {
          for (const m of ms) {
            for (const v1Signal of v1s) {
              const r = resolveVerdictRule({ timeframe, regime, m, v1: { signal: v1Signal, rawScore: 0 } }, opts as never);
              checked += 1;
              const servedSide = sideOf(r.served.signal);
              const readingSide = sideOf(m.signal);
              // A directional call served on the other side, or a directional reading withheld.
              const changed = (servedSide !== null && servedSide !== readingSide) || (readingSide !== null && servedSide === null);
              if (!changed) continue;
              inversions += 1;
              if (r.variant === 'M') undeclared.push(`${label} ${timeframe} ${regime} M=${m.signal} v1=${v1Signal} → ${r.served.signal}`);
            }
          }
        }
      }
    }
    // Vacuity guard where the corpus is CONSTRUCTED: the domain is fixed above, so both counts are known.
    expect(checked).toBe(options.length * (REGISTRY_TIMEFRAMES.length + 1) * 5 * ms.length * v1s.length);
    expect(inversions, 'the corpus must contain declared inversions, or this test proves nothing').toBeGreaterThan(0);
    expect(undeclared).toEqual([]);
  });

  it('the committed assignment serves F somewhere — the composition leg below is not vacuous', () => {
    const fCells = REGISTRY_TIMEFRAMES.filter((tf) => TREND_REGIMES.some((r) => VERDICT_RULE_ASSIGNMENT[tf][r] === 'F'));
    expect(fCells.length).toBeGreaterThan(0);
  });
});

// ── 2. RENDERER — every declared variant leads with its own sentence ────────────────────────────

const PAD = ' across the most recent window of closed bars on this venue, measured over the full lookback';

function row(p: Partial<FactorRow> & Pick<FactorRow, 'factor' | 'direction'>): FactorRow {
  return { value: '', contributes: true, strength: p.direction === 'neutral' ? 'none' : 'primary', humanFrame: '', rank: 1, ...p };
}

/** A realistic ledger whose reading is `net`: a driver agreeing with it, optional counterweight, context rows. */
function ledgerFor(net: Side, { counterweight, long }: { counterweight: boolean; long: boolean }): FactorLedger {
  const pad = long ? PAD : '';
  const driver = row({
    factor: 'regime', direction: net, value: net === 'bullish' ? 'trending up' : 'trending down',
    humanFrame: `on the moving-average cross${pad}`, rank: 1,
  });
  const cw = row({
    factor: 'funding_state', direction: other(net), strength: 'supporting', value: '0.0123%',
    humanFrame: `is ${net === 'bullish' ? 'elevated' : 'depressed'} for PIEVERSE over 14 days${pad}`, rank: 2,
  });
  const rows: FactorRow[] = [
    driver,
    ...(counterweight ? [cw] : []),
    row({ factor: 'trend_persistence', direction: 'neutral', value: 'MEDIUM', humanFrame: `gives no persistence edge either way${pad}`, rank: 3 }),
    row({ factor: 'breakout_pending', direction: 'neutral', value: 'INACTIVE', humanFrame: 'is neither expanding nor compressed', rank: 4 }),
    row({ factor: 'oi_change_pct', direction: 'neutral', contributes: false, value: '+64.2%', humanFrame: `over 24h, context only and not a verdict input${pad}`, rank: 5 }),
  ];
  return {
    rows,
    netDirection: net,
    counterweight: counterweight ? cw : null,
    strippedRemainder: { count: 2, withheldTermCount: 2, unnameableThisResponse: [], unevaluatedTerms: [], net: 'flat' },
  };
}

describe('2. renderer: a directional call never leads with the other side', () => {
  it('every declared variant × call × context, plus the M states the producer can reach', () => {
    const sentences = (verdictFactors as Record<string, unknown>).RULE_VARIANT_SENTENCE as Record<string, string> | undefined;
    expect(sentences, 'verdict-factors exports the variant → sentence map the renderer leads with').toBeTypeOf('object');
    const declared = Object.keys(sentences!);
    expect(declared.length).toBeGreaterThan(0);

    let directional = 0;
    const found: string[] = [];
    for (const net of ['bullish', 'bearish'] as const) {
      for (const counterweight of [false, true]) {
        for (const long of [false, true]) {
          const ledger = ledgerFor(net, { counterweight, long });
          // M: the served call is the reading's side, or HOLD (suppressed or not, closed or not).
          for (const marketClosed of [false, true]) {
            const r = renderVerdictReasoning(ledger, callFor(net), 78, { marketClosed });
            directional += 1;
            found.push(...violations(callFor(net), r));
            const held = renderVerdictReasoning(ledger, 'HOLD', 78, { marketClosed, suppressedSide: callFor(net) });
            expect(held.length).toBeLessThanOrEqual(verdictFactors.REASONING_MAX_CHARS);
          }
          // Every declared variant, with every call it could serve.
          for (const variant of declared) {
            for (const call of ['BUY', 'SELL', 'HOLD'] as const) {
              const r = renderVerdictReasoning(ledger, call, 78, { ruleVariant: variant as never });
              if (sideOf(call)) directional += 1;
              found.push(...violations(call, r).map((v) => `[${variant}] ${v}`));
              // The disclosure LEADS: it is what a one-line consumer shows.
              expect(sentenceOne(r)).toBe(sentences![variant]);
              expect(r.length).toBeLessThanOrEqual(verdictFactors.REASONING_MAX_CHARS);
              expect(r.split('. ').length).toBe(verdictFactors.REASONING_SENTENCE_COUNT);
            }
          }
        }
      }
    }
    expect(directional).toBeGreaterThanOrEqual(2 * 2 * 2 * (2 + declared.length * 2));
    expect(found).toEqual([]);
  });
});

// ── 3. COMPOSITION — the real producer through the real digest consumer ──────────────────────────

const LICENSE: LicenseInfo = { tier: 'x402', key: null };
function shaped(pct: number, lastVol: number): Candle[] {
  let p = 100;
  return Array.from({ length: 140 }, (_, i) => {
    if (i > 0) p = p * (1 + pct);
    return { time: i * 14_400_000, open: p, high: p * 1.004, low: p * 0.996, close: p, volume: i === 139 ? lastVol : 1_000 };
  });
}
function adapterFor(candles: Candle[], prevMove: number): ExchangeAdapter {
  const last = candles[candles.length - 1].close;
  const ctx = {
    coin: 'PIEVERSE', funding: 0, fundingAnnualized: 0, openInterest: 5_000_000,
    prevDayPx: last / (1 + prevMove), volume24h: 1e8, oraclePx: last, markPx: last,
  } as AssetContext;
  return {
    getName: () => 'LeadExchange',
    getCandles: vi.fn().mockResolvedValue(candles.map((c) => ({ ...c }))),
    getAssetContext: vi.fn().mockResolvedValue(ctx),
    getPredictedFundings: vi.fn().mockResolvedValue([]),
    getCurrentPrice: vi.fn().mockResolvedValue(last),
  } as unknown as ExchangeAdapter;
}
/** A decisive BUY reading (TRENDING_UP, saturated RSI) and a decisive SELL reading (TRENDING_DOWN). */
const DECISIVE_UP = () => adapterFor(shaped(0.012, 2_600), 0.05);
const DECISIVE_DOWN = () => adapterFor(shaped(-0.012, 300), -0.05);

describe('3. composition: getTradeSignal → enrichScanCall → renderScanDigestLine', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetLicenseCache();
    _clearCache();
    _setScorerOverride(null);
    _setSnapshotForTest([]);
    _setRegistryOverrideForTest(null);
    process.env.CQS_API_KEY = 'test-key';
    delete process.env.TREND_MODE;
    delete process.env[KILL_SWITCH_ENV];
  });
  afterEach(() => _setRegistryOverrideForTest(null));

  const committedF = REGISTRY_TIMEFRAMES.filter((tf) => TREND_REGIMES.every((r) => VERDICT_RULE_ASSIGNMENT[tf][r] === 'F'));
  const committedM = REGISTRY_TIMEFRAMES.filter((tf) => TREND_REGIMES.every((r) => VERDICT_RULE_ASSIGNMENT[tf][r] === 'M')).slice(0, 2);

  for (const tf of [...committedF, ...committedM]) {
    for (const [label, adapter] of [['UP', DECISIVE_UP], ['DOWN', DECISIVE_DOWN]] as const) {
      it(`${tf} decisive ${label}: the served call's 💡 line never argues the other side`, async () => {
        vi.mocked(getAdapter).mockReturnValue(adapter());
        const r = await getTradeSignal({ coin: 'PIEVERSE', timeframe: tf, license: LICENSE });
        expect(sideOf(r.call), 'the fixture must yield a directional call, or this case proves nothing').not.toBeNull();

        const enriched = enrichScanCall(
          { coin: r.coin, timeframe: r.timeframe, call: r.call, confidence: r.confidence, regime: r.regime, price: r.price, reasoning: r.reasoning, indicators: r.indicators },
          'BINANCE',
        );
        const block = renderScanDigestLine(enriched);
        const why = (block.split('\n').find((l) => l.trimStart().startsWith('💡')) ?? '').trim();
        expect(why, `digest block:\n${block}`).not.toBe('');
        expect(why, `digest block:\n${block}`).not.toMatch(new RegExp(`\\b${other(sideOf(r.call)!)}\\b`, 'i'));
        expect(violations(r.call, r.reasoning)).toEqual([]);

        const rv = (r._receipts as Record<string, unknown> | undefined)?.rule_variant;
        if ((committedF as readonly string[]).includes(tf)) {
          // The user-visible fix itself: on a fade, the 💡 line IS the approved fade disclosure.
          expect(rv).toBe('fade');
          expect(why).toBe('💡 Fade rule active for this timeframe and trend, so the call is the opposite side of this reading');
        } else {
          expect(rv).toBeUndefined();
        }
      });
    }
  }
});
