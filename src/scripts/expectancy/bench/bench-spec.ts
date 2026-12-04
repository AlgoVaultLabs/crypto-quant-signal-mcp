// expectancy/bench/bench-spec.ts — AOE-EXPECTANCY-BENCH-W1 (ARC-AOE-AUTOTUNE T4): the bench's declared constants.
//
// PURE: no I/O, no clock. Every number the bench uses that is not imported from the served tree is declared here,
// once, and the registration (audits/aoe-expectancy-bench-preregistration-<date>.md) cites this file. Nothing here
// is an outcome, a research figure or a vault figure.
//
// WHAT IS NOT HERE, ON PURPOSE. The scorer, the verdict tail, the rule registry, the thresholds' fallbacks, the
// candle-window split, the book-liveness test, the live-price rule and the interval table are imported from the
// served tree by bench-score.ts and bench-window.ts. A copy here would drift; the parity tests would not see it.

export const WAVE = 'AOE-EXPECTANCY-BENCH-W1';
/** The fit venue (PROCEDURE §4e `FIT_VENUE: BINANCE`). */
export const VENUE = 'BINANCE' as const;
/** The check venues (PROCEDURE §4e `check:`). Their source is ruled in R0 (vault evidence). */
export const CHECK_VENUES = ['BYBIT', 'OKX', 'BITGET'] as const;

export const MIN_MS = 60_000;
export const DAY_MS = 86_400_000;
/** T_DIAG_END: no hold of the corpus ends after it. */
export const T_DIAG_END_MS = Date.UTC(2026, 8, 26, 6, 0, 0);
/** The corpus's first entry instant. */
export const CORPUS_FROM_MS = Date.UTC(2020, 0, 1);

/**
 * The production flags the served scorer reads, by NAME, as the host's running container carried them at the
 * registration SHA (R0 reads each key by name; no env file is printed). `null` = unset. bench-score.ts never
 * reads these values itself: `applyServedFlags` puts them in `process.env` and the served readers
 * (getCandleBasis, getBookLivenessMode, getThresholdForTF, getOiScoreSource, the registry's kill switch) read them.
 */
export const SERVED_FLAGS: Readonly<Record<string, string | null>> = Object.freeze({
  CANDLE_BASIS: 'closed',
  EMIT_BOOK_LIVENESS_ENABLED: '1',
  EMIT_BOOK_LIVENESS_MODE: 'enforce',
  ENABLE_PERTF_THRESHOLDS: '0',
  OISCORE_SOURCE: null,
  VERDICT_RULE_FORCE_M: null,
});

/** Sets the served flags in `env` (default process.env): a `null` deletes the key. Returns the prior values. */
export function applyServedFlags(env: NodeJS.ProcessEnv = process.env, flags: Readonly<Record<string, string | null>> = SERVED_FLAGS): Record<string, string | undefined> {
  const prior: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(flags)) {
    prior[k] = env[k];
    if (v === null) delete env[k];
    else env[k] = v;
  }
  return prior;
}

/**
 * The decision-time grid of a served timeframe: t = UTC midnight + offsetMin + j · cadenceMin, inside the day.
 * Source: the promoted seed lane of the host crontab (`seed-signals.js --timeframe <tf> --status promoted`), the
 * cadence that produced the recorded population (R0). `1m` has no seed lane (its seed is decommissioned): its grid is
 * every minute, offset 0, pending the lead's ruling (R0 /q).
 */
export interface GridTf { readonly tf: string; readonly cadenceMin: number; readonly offsetMin: number }
export const DECISION_GRID: readonly GridTf[] = Object.freeze([
  { tf: '1m', cadenceMin: 1, offsetMin: 0 },
  { tf: '3m', cadenceMin: 3, offsetMin: 1 },
  { tf: '5m', cadenceMin: 5, offsetMin: 2 },
  { tf: '15m', cadenceMin: 15, offsetMin: 3 },
  { tf: '30m', cadenceMin: 30, offsetMin: 4 },
  { tf: '1h', cadenceMin: 60, offsetMin: 5 },
  { tf: '2h', cadenceMin: 120, offsetMin: 1 },
  { tf: '4h', cadenceMin: 240, offsetMin: 2 },
  { tf: '8h', cadenceMin: 480, offsetMin: 3 },
  { tf: '12h', cadenceMin: 720, offsetMin: 4 },
  { tf: '1d', cadenceMin: 1440, offsetMin: 5 },
].map((g) => Object.freeze(g)));

export const gridOf = (tf: string): GridTf | null => DECISION_GRID.find((g) => g.tf === tf) ?? null;

/** The grid's decision minutes of one UTC day, as minute offsets from that midnight, ascending. */
export function dayGrid(g: GridTf): number[] {
  const out: number[] = [];
  for (let m = g.offsetMin; m < 1440; m += g.cadenceMin) out.push(m);
  return out;
}

/**
 * The served path's candle-count floor: getTradeSignal throws InsufficientCandlesError below 30 emitted candles. It is
 * a function-local constant there (no export exists), so it is declared here and pinned against the served path by
 * tests/unit/expectancy-bench-parity.test.ts (29 refused, 30 scored, through getTradeSignal itself).
 */
export const SERVED_REQUIRED_CANDLES = 30;

/**
 * The registration's numbers (CH2): null until audits/aoe-expectancy-bench-preregistration-<date>.md lands, and the
 * read refuses (INDETERMINATE) while it is null. Every field is declared there, in its §4f and §5, and nowhere else.
 */
export interface Registered {
  /** The registration file, repo-relative. */
  readonly path: string;
  /** Random entries per cell entry in every stratum (BASELINE: m). */
  readonly m: number;
  /** The random arm's seed and the bootstrap's (BASELINE: seed). */
  readonly seed: string;
  /** Bootstrap resamples of the UTC days. */
  readonly B: number;
  /** n_eff floor in trades (§5). minDays is CLUSTER_EDGE_CONTRACT.minClusters, imported where it is used. */
  readonly minNEff: number;
  /** Declared slippage, % of notional over the round trip, per venue (FEE_TIER text). */
  readonly slippagePct: Readonly<Record<string, number>>;
  /** sha256 of the realized skeleton: calls per stratum, per timeframe. */
  readonly skeletonSha: string;
  /** δ, the smallest edge worth serving, in R (§5 powerAt). */
  readonly deltaR: number;
  /** The cells listed UNDERPOWERED in the registration (powerAt multiple > 1): `tf|side|bracket`. Not read. */
  readonly underpowered: readonly string[];
}
export const REGISTERED: Registered | null = null;
