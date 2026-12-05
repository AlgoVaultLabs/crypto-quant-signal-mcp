// expectancy/ceiling/ceiling-spec.ts — AOE-EXPECTANCY-CEILING-W1 (ARC-AOE-AUTOTUNE T5): the ceiling's declared constants.
//
// PURE: no I/O, no clock. The answer-key ceiling per bench cell (PROCEDURE §4d) asks, per cell T4 read, whether any
// condition on the inputs T3 captures could reach §4f's claim after fees, and if not, why: NO_ROOM, INPUTS or LAG.
// Every setting it takes that T4 already registered comes from bench-spec.ts `REGISTERED`, which CEILING_REGISTERED
// binds by its registrationSha; every lookback L is imported from the served tree, never restated here.
//
// Nothing here is an outcome, a research figure or a vault figure. The registration
// (audits/aoe-expectancy-ceiling-preregistration-2026-12-05.md) cites this file.
import { RAW_MIN_BARS, type RawDecisionInputs } from '../../../lib/scorer-input-codes.js';
import { TRADE_CALL_CANDLE_COUNT } from '../../../lib/serving-windows.js';
import { DEFAULT_OI_WINDOW_MS } from '../../../lib/oi-snapshots.js';
import { intervalMsFor } from '../../../lib/candle-guard.js';
import type { RegimeType } from '../../../types.js';

export const WAVE = 'AOE-EXPECTANCY-CEILING-W1';
/** The split (design item 2): the fit block is every entry before it; the held-out block every entry from it. */
export const SPLIT_MS = Date.UTC(2024, 0, 1);

/** The three §4d keys, in the order the readout prints them. */
export const KEYS = ['CEILING', 'NO_LAG', 'SERVED'] as const;
export type Key = (typeof KEYS)[number];
/** The keys that run the condition family (CEILING is one fixed rule; nothing is selected for it). */
export type FamilyKey = Exclude<Key, 'CEILING'>;

/** How far back an input's served value reaches: L bars of the call's timeframe, a fixed window, or no lookback. */
export type Lookback =
  | { readonly kind: 'bars'; readonly bars: number; readonly source: string }
  | { readonly kind: 'window'; readonly ms: number; readonly source: string }
  | { readonly kind: 'none'; readonly source: string };

export type InputId = 'rsi' | 'ema_spread' | 'funding_per_hour' | 'oi_change' | 'hurst' | 'sigma';
/** The RawDecisionInputs field each continuous input reads: T3's one derivation (`deriveRawDecisionInputs`). */
type NumericField = 'rsiValue' | 'emaSpreadFrac' | 'fundingPerHour' | 'oiChangePctContracts' | 'hurstValue' | 'sigmaAtrp';
export interface ContinuousInput { readonly id: InputId; readonly field: NumericField; readonly lookback: Lookback }

/**
 * The continuous inputs T3 captures that the family conditions on, in family order. L is the input's served lookback,
 * imported: RSI(14) and EMA(21) and the ATRP σ read at the bar floors scorer-input-codes.ts pins to indicators.ts
 * (`RAW_MIN_BARS`); Hurst at its own window floor (`RAW_MIN_BARS.hurst`, hurstExponent's 100-bar window); the OI change
 * over the served store's 24 h window (`DEFAULT_OI_WINDOW_MS`, in bars of the call's timeframe); funding per hour is
 * the last settled rate, which reaches back over no window, so it keeps its served value (design item 3).
 */
export const INPUTS: readonly ContinuousInput[] = Object.freeze([
  { id: 'rsi', field: 'rsiValue', lookback: { kind: 'bars', bars: RAW_MIN_BARS.rsi, source: 'RAW_MIN_BARS.rsi' } },
  { id: 'ema_spread', field: 'emaSpreadFrac', lookback: { kind: 'bars', bars: RAW_MIN_BARS.emaSlow, source: 'RAW_MIN_BARS.emaSlow' } },
  { id: 'funding_per_hour', field: 'fundingPerHour', lookback: { kind: 'none', source: 'the last settled rate (no window)' } },
  { id: 'oi_change', field: 'oiChangePctContracts', lookback: { kind: 'window', ms: DEFAULT_OI_WINDOW_MS, source: 'DEFAULT_OI_WINDOW_MS' } },
  { id: 'hurst', field: 'hurstValue', lookback: { kind: 'bars', bars: RAW_MIN_BARS.hurst, source: 'RAW_MIN_BARS.hurst' } },
  { id: 'sigma', field: 'sigmaAtrp', lookback: { kind: 'bars', bars: RAW_MIN_BARS.atrp, source: 'RAW_MIN_BARS.atrp' } },
].map((x) => Object.freeze(x)) as ContinuousInput[]);

/** The regime label reads the whole served window (classifyRegimeLabel holds the last confirmed run in it). */
export const REGIME_LOOKBACK: Lookback = Object.freeze({ kind: 'bars', bars: TRADE_CALL_CANDLE_COUNT, source: 'TRADE_CALL_CANDLE_COUNT' });
// Record<RegimeType, true>: a value added to RegimeType and not here (or here and not in it) does not compile.
const LABEL: Record<RegimeType, true> = { TRENDING_UP: true, TRENDING_DOWN: true, RANGING: true, VOLATILE: true };
/** One condition per regime label value (design item 4), in RegimeType's declared order. */
export const REGIME_LABELS: readonly RegimeType[] = Object.freeze(Object.keys(LABEL) as RegimeType[]);
/** Excluded by name (design item 4): constant on the bench, so it cannot condition anything. */
export const EXCLUDED_INPUTS: Readonly<Record<string, string>> = Object.freeze({ rule_config_id: 'one registry config on the whole bench: a constant' });

/** A call's input vector, per key: the six continuous inputs in INPUTS order, then the regime label's index in
 *  REGIME_LABELS. NaN = missing (design item 4). */
export const N_SLOTS = INPUTS.length + 1;
export const REGIME_SLOT = INPUTS.length;
/** The per-call record the ceiling attaches to a T4 cell record: SERVED slots, NO_LAG slots, the component mask. */
export const VEC_SERVED = 0;
export const VEC_NO_LAG = N_SLOTS;
export const VEC_COMP = 2 * N_SLOTS;
export const VEC = 2 * N_SLOTS + 1;
export const vecBase = (key: FamilyKey): number => (key === 'SERVED' ? VEC_SERVED : VEC_NO_LAG);

/**
 * A continuous input's value, or null when it is missing on the served path (design item 4): a null from T3's one
 * derivation (no open interest — before the metrics archive starts, or none within the hour; no prior snapshot; too
 * few bars; a non-finite value), and funding per hour exactly 0 — the value the served path stores when the venue
 * gave no rate, which T6 treats as possibly missing.
 */
export function inputValue(i: ContinuousInput, raw: RawDecisionInputs): number | null {
  const v = raw[i.field];
  if (v === null || !Number.isFinite(v)) return null;
  if (i.id === 'funding_per_hour' && v === 0) return null;
  return v;
}

/** L in bars of `tf`, or null for an input with no lookback. A window is its whole bars of the timeframe. */
export function lookbackBars(lb: Lookback, tf: string): number | null {
  if (lb.kind === 'none') return null;
  if (lb.kind === 'bars') return lb.bars;
  const iv = intervalMsFor(tf);
  if (iv === null) throw new Error(`lookbackBars: no interval for ${tf}`);
  return Math.floor(lb.ms / iv);
}
/** The NO_LAG shift in bars of `tf` (design item 3): ⌊L/2⌋, and 0 for an input with no lookback. */
export const shiftBars = (lb: Lookback, tf: string): number => { const L = lookbackBars(lb, tf); return L === null ? 0 : Math.floor(L / 2); };
/** Every lookback the NO_LAG key uses: the continuous inputs, then the regime label (the vector's slot order). */
export const SLOT_LOOKBACKS: readonly Lookback[] = Object.freeze([...INPUTS.map((i) => i.lookback), REGIME_LOOKBACK]);
/** The farthest bar after t any key reads at `tf`, in ms: the largest NO_LAG shift. A held-out call whose t plus this
 *  passes T_DIAG_END is excluded and counted (design item 2). */
export function maxLookAheadMs(tf: string): number {
  const iv = intervalMsFor(tf);
  if (iv === null) throw new Error(`maxLookAheadMs: no interval for ${tf}`);
  return Math.max(...SLOT_LOOKBACKS.map((lb) => shiftBars(lb, tf))) * iv;
}

// ── the condition family (design item 4), fixed before any read ──────────────────────────────────────────────────
export type Condition =
  | { readonly kind: 'all' }
  | { readonly kind: 'tercile'; readonly slot: number; readonly j: 1 | 2 | 3 }
  | { readonly kind: 'regime'; readonly label: number };
export const FAMILY: readonly Condition[] = Object.freeze([
  { kind: 'all' } as Condition,
  ...INPUTS.flatMap((_, slot) => ([1, 2, 3] as const).map((j): Condition => ({ kind: 'tercile', slot, j }))),
  ...REGIME_LABELS.map((_, label): Condition => ({ kind: 'regime', label })),
]);
export function conditionName(c: Condition): string {
  if (c.kind === 'all') return 'all';
  if (c.kind === 'tercile') return `${INPUTS[c.slot].id}:T${c.j}`;
  return `regime:${REGIME_LABELS[c.label]}`;
}
/** The slot a condition reads, or null for the unconditioned cell. */
export const slotOf = (c: Condition): number | null => (c.kind === 'all' ? null : c.kind === 'tercile' ? c.slot : REGIME_SLOT);

// ── the component map (design item 10): one row per scorer component that can decide a call's side ───────────────
/** Named from the locals of computeIndicatorScores / deriveVerdict (and the verdict rule that serves their tail). Its
 *  slice is the calls it decides: neutralize it, re-run deriveVerdict for M and v1 and resolveVerdictRule, and the
 *  call is no longer the same call (same side at confidence ≥ MIN_TRACKABLE_CONFIDENCE). Its dial is its deciding
 *  constant. */
export const COMPONENTS = Object.freeze([
  { id: 'rsiScore', dial: '`WEIGHTS.rsi`', neutralized: 'rsiScore and rsiScorePre set to 0' },
  { id: 'emaScore', dial: '`WEIGHTS.ema`', neutralized: 'emaScore set to 0' },
  { id: 'fundingScore', dial: '`WEIGHTS.funding`', neutralized: 'fundingScore set to 0' },
  { id: 'oiScore', dial: '`WEIGHTS.oi`', neutralized: 'oiScore set to 0' },
  { id: 'volumeScore', dial: '`WEIGHTS.volume`', neutralized: 'volumeScore set to 0' },
  { id: 'trendNegation', dial: '`70`', neutralized: 'rsiScore set to rsiScorePre (the trend-mode sign flip off)' },
  { id: 'fundingDelta', dial: '`4.38`', neutralized: 'the funding stage off (fundingZScore null, fundingRateAnnualized 0 in the gates)' },
  { id: 'hurstMeanReverting', dial: '`0.45`', neutralized: 'hurstVal null in the gates, on calls whose Hurst stage was MEAN_REVERTING' },
  { id: 'hurstTrending', dial: '`0.55`', neutralized: 'hurstVal null in the gates, on calls whose Hurst stage was TRENDING' },
  { id: 'squeezeDelta', dial: '`12`', neutralized: 'squeezeActive false in the gates' },
  { id: 'fadeF', dial: '`VERDICT_RULE_ASSIGNMENT`', neutralized: 'the M verdict served instead of the F fade' },
] as const);
export type ComponentId = (typeof COMPONENTS)[number]['id'];

// ── CEILING_REGISTERED: the one settings source (design item 11) ─────────────────────────────────────────────────
export interface CeilingRegistered {
  /** The registration file, repo-relative. */
  readonly path: string;
  /** bench-pass.ts `registrationShaOf(REGISTERED)` as T4 read under it: a pass refuses unless the live REGISTERED
   *  hashes to it, so every T4 setting the ceiling takes (m, seed, B, the floors, slippage, windows) is T4's. */
  readonly t4RegistrationSha: string;
  readonly splitMs: number;
  readonly fitVenue: string;
  readonly checkVenue: string;
  /** Check venues with no source (T4 R0): INDETERMINATE by name. */
  readonly noSourceVenues: readonly string[];
  /** T4's read outputs (names under the bench cache root, and their sha256): which cells T4 read, listed UNDERPOWERED
   *  or INDETERMINATE, per venue. */
  readonly t4Reads: Readonly<Record<string, { readonly file: string; readonly sha256: string }>>;
  /** The family's condition names, in order (ties break by it). */
  readonly family: readonly string[];
  /** The captured inputs the family leaves out, each with its reason. */
  readonly excluded: Readonly<Record<string, string>>;
  /** Each slot's lookback source and kind. */
  readonly lookbacks: readonly string[];
  readonly components: readonly string[];
}

export const CEILING_REGISTERED: CeilingRegistered = Object.freeze({
  path: 'audits/aoe-expectancy-ceiling-preregistration-2026-12-05.md',
  t4RegistrationSha: '58877a4939fd220f0e4ce80d29d2790ae288671ad49c7c098eb3cda6cccb1157',
  splitMs: SPLIT_MS,
  fitVenue: 'BINANCE',
  checkVenue: 'BYBIT',
  noSourceVenues: Object.freeze(['OKX', 'BITGET']),
  t4Reads: Object.freeze({
    BINANCE: Object.freeze({ file: 'read-r2-BINANCE-20261205.json', sha256: '0b0d3ce10728094b67a68d3088c54e3f2c3e21b2c7b0c2dfab0f3ab42036510d' }),
    BYBIT: Object.freeze({ file: 'read-r2-BYBIT-20261205.json', sha256: 'f8ada5eee7312c5878cd08ee07cea7c608205019967a0605adfc8cb4e695380e' }),
  }),
  family: Object.freeze(FAMILY.map(conditionName)),
  excluded: EXCLUDED_INPUTS,
  lookbacks: Object.freeze(SLOT_LOOKBACKS.map((lb) => (lb.kind === 'bars' ? `${lb.source}=${lb.bars} bars` : lb.kind === 'window' ? `${lb.source}=${lb.ms} ms` : `none: ${lb.source}`))),
  components: Object.freeze(COMPONENTS.map((c) => c.id)),
});
