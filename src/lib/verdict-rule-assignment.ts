/**
 * verdict-rule-assignment.ts — SIGNAL-VERDICT-RULE-REGISTRY-W1 CH2 R1: THE COMMITTED ASSIGNMENT.
 *
 * Pure data, zero imports. Which verdict rule each cell serves, where a cell is
 * (timeframe × confirmed-trend direction) and the direction is `classifyRegimeLabel`'s label under
 * `regime_rule_version = 3` — exactly the condition the RSI negation reads. Never keyed on the
 * emitted side: a side-keyed switch has to see its own answer first.
 *
 *   M — today's rule (the RSI ladder negated in its saturated region inside a confirmed trend).
 *   F — fade: on a trend-mode-decisive call, the opposite side at the same |raw| and confidence.
 *   H — hold: HOLD on a trend-mode-decisive call. REFUSED by the registry until a quarantined
 *       H-hold store ships (ruling Q3, 2026-10-02).
 *
 * A switch is a commit to THIS file, made by a separate switch dispatch after Mr.1 approves a gate
 * recommendation (`ops/monitoring/verdict-rule-gate.py`, CH3). The gate never writes it. Changing a
 * value here changes `rule_config_id` on every row written afterwards, which is what partitions
 * the forward record by the assignment that produced it.
 *
 * The cell list is the registration's (`audits/verdict-rule-registry-preregistration-2026-10-02.md`
 * §0); `tests/unit/verdict-rule-registry.test.ts` pins the two together. A timeframe outside it
 * (`1m` exists in `candle-guard.ts`) and every RANGING call are never cells, so they always serve M.
 */
export const REGISTRY_TIMEFRAMES = ['3m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d'] as const;
export type RegistryTimeframe = (typeof REGISTRY_TIMEFRAMES)[number];

export const TREND_REGIMES = ['TRENDING_UP', 'TRENDING_DOWN'] as const;
export type TrendRegime = (typeof TREND_REGIMES)[number];

export type RuleVariant = 'M' | 'F' | 'H';

/** Exhaustive by type: a missing timeframe or direction is a compile error, not a silent default. */
export type VerdictRuleAssignment = {
  readonly [T in RegistryTimeframe]: { readonly [R in TrendRegime]: RuleVariant };
};

/**
 * Every cell starts at M. SIGNAL-VERDICT-RULE-REGISTRY-W1 ruling Q3 = A: nothing moves until
 * evidence does, and each move below names the look that moved it.
 *
 *   3m (F,F) — SIGNAL-VERDICT-RULE-SWITCH-3m-W1. The gate's look of 2026-10-26T12:43Z on window 1
 *   (2026-10-04 → 2026-10-25) recommended SWITCH_TO (F,F) over the incumbent (M,M): Holm-rejected,
 *   not vetoed. Approved by Mr.1 2026-10-31. Window 2 opened under (M,M) and is straddled, so its
 *   look cannot switch 3m back; window 3 is the first that can, on its own evidence (ruling Q2).
 *
 *   30m (F,F), 1h (F,F) — SIGNAL-VERDICT-RULE-SWITCH-30M-1H-W1. The gate's look of 2026-11-09T12:43Z
 *   on window 2 (2026-10-20 → 2026-11-03) recommended SWITCH_TO (F,F) over the incumbent (M,M) for
 *   both: Holm-rejected, not vetoed. Approved by Mr.1 2026-11-09. Window 3's look (2026-11-30T12:43Z)
 *   is the first that can switch them back.
 *
 *   15m (F,F) — SIGNAL-VERDICT-RULE-SWITCH-15M-W1. The gate's look of 2026-11-30T12:43Z on window 3
 *   (2026-11-10 → 2026-11-24) recommended SWITCH_TO (F,F) over the incumbent (M,M): Holm-rejected,
 *   not vetoed. Approved by Mr.1 2026-11-30. Window 4's look (2026-12-21T12:43Z) is the first that
 *   can switch it back.
 */
export const VERDICT_RULE_ASSIGNMENT: VerdictRuleAssignment = {
  '3m': { TRENDING_UP: 'F', TRENDING_DOWN: 'F' },
  '5m': { TRENDING_UP: 'M', TRENDING_DOWN: 'M' },
  '15m': { TRENDING_UP: 'F', TRENDING_DOWN: 'F' },
  '30m': { TRENDING_UP: 'F', TRENDING_DOWN: 'F' },
  '1h': { TRENDING_UP: 'F', TRENDING_DOWN: 'F' },
  '2h': { TRENDING_UP: 'M', TRENDING_DOWN: 'M' },
  '4h': { TRENDING_UP: 'M', TRENDING_DOWN: 'M' },
  '8h': { TRENDING_UP: 'M', TRENDING_DOWN: 'M' },
  '12h': { TRENDING_UP: 'M', TRENDING_DOWN: 'M' },
  '1d': { TRENDING_UP: 'M', TRENDING_DOWN: 'M' },
};
