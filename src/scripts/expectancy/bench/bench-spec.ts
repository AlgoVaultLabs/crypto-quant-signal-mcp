// expectancy/bench/bench-spec.ts — AOE-EXPECTANCY-BENCH-W1 (ARC-AOE-AUTOTUNE T4): the bench's declared constants.
//
// PURE: no I/O, no clock. Every number the bench uses that is not imported from the served tree is declared here,
// once, and the registration (audits/aoe-expectancy-bench-preregistration-<date>.md) cites this file. Nothing here
// is an outcome, a research figure or a vault figure.
//
// The one import is the estate's day floor (dwr-cluster-edge.ts), which REGISTERED.minDays carries: imported, not copied.
//
// WHAT IS NOT HERE, ON PURPOSE. The scorer, the verdict tail, the rule registry, the thresholds' fallbacks, the
// candle-window split, the book-liveness test, the live-price rule and the interval table are imported from the
// served tree by bench-score.ts and bench-window.ts. A copy here would drift; the parity tests would not see it.
import { CLUSTER_EDGE_CONTRACT } from '../../dwr-cluster-edge.js';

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
 * ρ̂'s window (lead ruling 2026-12-04T20:23): random entries on the Binance SPOT 1 m archive from 2019-01-01T00:00Z,
 * every hold ending by 2020-01-01T00:00Z — before the corpus, so no corpus outcome and no hold past T_DIAG_END is
 * read. Spot has no funding: fundingR = 0 there. No call is scored.
 */
export const RHO_WINDOW = Object.freeze({ fromMs: Date.UTC(2019, 0, 1), endMs: CORPUS_FROM_MS });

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
 * every minute, offset 0, a named deviation of the registration (§8).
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

/** A cell's ΔE is identifiable only when its UTC day holds more than one decision time. With one (1d), the random
 *  arm's pool is the cell's own entry, so every random entry repeats it and ΔE ≡ 0 by construction: such a cell is
 *  read NOT_IDENTIFIABLE → INDETERMINATE, its E reported alone (PROCEDURE §4c, applied to the baseline). */
export const identifiable = (tf: string): boolean => { const g = gridOf(tf); return g !== null && dayGrid(g).length > 1; };

/**
 * The served path's candle-count floor: getTradeSignal throws InsufficientCandlesError below 30 emitted candles. It is
 * a function-local constant there (no export exists), so it is declared here and pinned against the served path by
 * tests/unit/expectancy-bench-parity.test.ts (29 refused, 30 scored, through getTradeSignal itself).
 */
export const SERVED_REQUIRED_CANDLES = 30;

/**
 * The registration's numbers (CH2), set in the same commit as audits/aoe-expectancy-bench-preregistration-2026-12-05.md
 * and pinned to it number for number by tests/unit/expectancy-bench.test.ts. The read refuses (INDETERMINATE) while
 * this is null, and also unless HEAD is an ancestor of origin/main, so nothing is read before the registration lands.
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
  /** n_eff floor in trades (§5). */
  readonly minNEff: number;
  /** Declared slippage, % of notional over the round trip, per venue (FEE_TIER text). */
  readonly slippagePct: Readonly<Record<string, number>>;
  /** sha256 of the realized skeleton: calls per stratum, per timeframe. */
  readonly skeletonSha: string;
  /** δ, the smallest edge worth serving, in R (§5 powerAt). */
  readonly deltaR: number;
  /** The cells listed UNDERPOWERED in the registration (powerAt multiple > 1): `tf|side|bracket`. Not read. */
  readonly underpowered: readonly string[];
  /** sha256 of the registered ρ̂ output (`bench-run.ts rho`, RHO_WINDOW): the only ρ̂ file a cells pass takes once
   *  registered (bench-pass.ts `rhoArgRefusal`). */
  readonly rhoSha256: string;
  /** sha256 of the R0 panel and pairs files per venue (registration §3 "Pinned inputs"): the only ones a pass takes
   *  (bench-pass.ts `beginPass`). */
  readonly inputs: Readonly<Record<string, { readonly panel: string; readonly pairs: string }>>;
  /** ρ̂'s random entries per (coin, UTC day, bracket, side) (§5). AOE-EXPECTANCY-BENCH-W1-R2: every study setting a pass
   *  takes comes from here (bench-pass.ts `settingsOf`), never from the CLI. */
  readonly rhoK: number;
  /** The day floor (§5): `CLUSTER_EDGE_CONTRACT.minClusters`, imported. */
  readonly minDays: number;
  /** The corpus and ρ̂ windows (§3, §5): this file's constants, carried here so the registration's sha binds them. */
  readonly windows: Readonly<{ corpusFromMs: number; tDiagEndMs: number; rhoFromMs: number; rhoEndMs: number }>;
}
/** The registration's UNDERPOWERED table (§5), by timeframe|side: the cells not read on BINANCE. */
const UNDERPOWERED_BY: Readonly<Record<string, string>> = Object.freeze({
  '1m|long': 'X2@72h',
  '1m|short': 'S1@0.5h, S1@4h, S1@8h, S1@24h, S1@72h, S2@0.5h, S2@4h, S2@8h, S2@24h, S2@72h, S3@0.5h, S3@4h, S3@8h, S3@24h, S3@72h, S4@0.5h, S4@4h, S4@8h, S4@24h, S4@72h, S5@0.5h, S5@4h, S5@8h, S5@24h, S5@72h, S6@0.5h, S6@4h, S6@8h, S6@24h, S6@72h, S7@4h, S7@8h, S7@24h, S7@72h, S8@8h, S8@24h, S9@8h, S9@24h, S9@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h',
  '3m|long': 'S4@72h, S5@24h, S5@72h, X2@24h, X2@72h',
  '3m|short': 'S4@72h, S5@24h, S5@72h, X2@24h, X2@72h',
  '5m|long': 'S4@72h, S5@24h, S5@72h, X2@24h, X2@72h',
  '5m|short': 'S2@24h, S3@8h, S3@24h, S3@72h, S4@8h, S4@24h, S4@72h, S5@8h, S5@24h, S5@72h, S7@24h, S7@72h, X1@8h, X1@24h, X1@72h, X2@4h, X2@8h, X2@24h, X2@72h',
  '15m|long': 'S4@24h, S4@72h, S5@24h, S5@72h, X2@8h, X2@24h, X2@72h',
  '15m|short': 'S3@24h, S3@72h, S4@24h, S4@72h, S5@24h, S5@72h, X2@24h, X2@72h',
  '30m|long': 'S4@24h, S4@72h, S5@24h, S5@72h, X2@8h, X2@24h, X2@72h',
  '30m|short': 'S3@8h, S3@24h, S3@72h, S4@8h, S4@24h, S4@72h, S5@24h, S5@72h, S7@72h, X1@24h, X1@72h, X2@8h, X2@24h, X2@72h',
  '1h|long': 'S3@24h, S4@8h, S4@24h, S4@72h, S5@24h, S5@72h, S7@72h, X1@72h, X2@8h, X2@24h, X2@72h',
  '1h|short': 'S3@8h, S3@24h, S3@72h, S4@8h, S4@24h, S4@72h, S5@8h, S5@24h, S5@72h, S7@72h, X1@24h, X1@72h, X2@4h, X2@8h, X2@24h, X2@72h',
  '2h|long': 'S3@8h, S3@24h, S3@72h, S4@8h, S4@24h, S4@72h, S5@8h, S5@24h, S5@72h, S7@24h, X1@72h, X2@4h, X2@8h, X2@24h, X2@72h',
  '2h|short': 'S2@4h, S2@8h, S2@24h, S2@72h, S3@4h, S3@8h, S3@24h, S3@72h, S4@4h, S4@8h, S4@24h, S4@72h, S5@4h, S5@8h, S5@24h, S5@72h, S7@8h, S7@24h, S7@72h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h',
  '4h|long': 'S3@8h, S3@24h, S3@72h, S4@24h, S4@72h, S5@8h, S5@24h, S5@72h, S7@24h, S7@72h, X1@24h, X1@72h, X2@8h, X2@24h, X2@72h',
  '4h|short': 'S1@8h, S2@4h, S2@8h, S2@24h, S2@72h, S3@4h, S3@8h, S3@24h, S3@72h, S4@4h, S4@8h, S4@24h, S4@72h, S5@4h, S5@8h, S5@24h, S5@72h, S7@8h, S7@24h, S7@72h, S9@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h',
  '8h|long': 'S3@8h, S3@24h, S3@72h, S4@8h, S4@24h, S4@72h, S5@8h, S5@24h, S5@72h, S7@24h, S7@72h, X1@8h, X1@24h, X1@72h, X2@4h, X2@8h, X2@24h, X2@72h',
  '8h|short': 'S1@0.5h, S1@4h, S1@8h, S1@24h, S1@72h, S2@0.5h, S2@4h, S2@8h, S2@24h, S2@72h, S3@0.5h, S3@4h, S3@8h, S3@24h, S3@72h, S4@0.5h, S4@4h, S4@8h, S4@24h, S4@72h, S5@0.5h, S5@4h, S5@8h, S5@24h, S5@72h, S7@8h, S7@24h, S7@72h, S9@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h',
  '12h|long': 'S2@24h, S3@8h, S3@24h, S3@72h, S4@8h, S4@24h, S4@72h, S5@8h, S5@24h, S5@72h, S7@24h, S7@72h, X1@4h, X1@8h, X1@24h, X1@72h, X2@4h, X2@8h, X2@24h, X2@72h',
  '12h|short': 'S1@0.5h, S1@4h, S1@8h, S1@24h, S1@72h, S2@0.5h, S2@4h, S2@8h, S2@24h, S2@72h, S3@0.5h, S3@4h, S3@8h, S3@24h, S3@72h, S4@0.5h, S4@4h, S4@8h, S4@24h, S4@72h, S5@0.5h, S5@4h, S5@8h, S5@24h, S5@72h, S6@24h, S7@4h, S7@8h, S7@24h, S7@72h, S9@24h, S9@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h',
  '1d|long': 'S1@24h, S2@0.5h, S2@4h, S2@8h, S2@24h, S2@72h, S3@0.5h, S3@4h, S3@8h, S3@24h, S3@72h, S4@0.5h, S4@4h, S4@8h, S4@24h, S4@72h, S5@0.5h, S5@4h, S5@8h, S5@24h, S5@72h, S7@8h, S7@24h, S7@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h',
  '1d|short': 'S1@0.5h, S1@4h, S1@8h, S1@24h, S1@72h, S2@0.5h, S2@4h, S2@8h, S2@24h, S2@72h, S3@0.5h, S3@4h, S3@8h, S3@24h, S3@72h, S4@0.5h, S4@4h, S4@8h, S4@24h, S4@72h, S5@0.5h, S5@4h, S5@8h, S5@24h, S5@72h, S6@0.5h, S6@4h, S6@8h, S6@24h, S6@72h, S7@0.5h, S7@4h, S7@8h, S7@24h, S7@72h, S8@4h, S8@8h, S9@8h, S9@24h, S9@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h',
});
export const REGISTERED: Registered | null = Object.freeze({
  path: 'audits/aoe-expectancy-bench-preregistration-2026-12-05.md',
  m: 9,
  seed: 'AOE-EXPECTANCY-BENCH-W1',
  B: 2000,
  minNEff: 50,
  slippagePct: Object.freeze({ BINANCE: 0.05, BYBIT: 0.05, OKX: 0.05, BITGET: 0.05 }),
  skeletonSha: '95f9a755ac9bf7800fab701546e769bb7be1b26f4ad8fc4c019dd2b788a6f12c',
  deltaR: 0.1,
  underpowered: Object.freeze(Object.entries(UNDERPOWERED_BY).flatMap(([k, v]) => v.split(', ').map((b) => `${k}|${b}`))),
  rhoSha256: 'b96be56dd54889c6d7e4a89720332a14a6d77636fe3f84e806b2bc70d0833361',
  inputs: Object.freeze({
    BINANCE: Object.freeze({ panel: '6cfd462838e6bfbc8920dbae0f2aa1489a6df8352c673ba33074f644e47267d5', pairs: '962051ebc7f27bfe000bfecdfefa77d9a5130e6a84b9474671ab08ea4d8c6f85' }),
    BYBIT: Object.freeze({ panel: '27f17b6730a10a40c511eee4553acfa04b5c5acefbf7b71d65c651a8a9443bd4', pairs: '6b7a7d854d91cea83c27220dc64c5783772259b39bf7008f469169c92ee647ed' }),
  }),
  rhoK: 4,
  minDays: CLUSTER_EDGE_CONTRACT.minClusters,
  windows: Object.freeze({ corpusFromMs: CORPUS_FROM_MS, tDiagEndMs: T_DIAG_END_MS, rhoFromMs: RHO_WINDOW.fromMs, rhoEndMs: RHO_WINDOW.endMs }),
});

/**
 * AOE-BINANCE-REBIND-W1 — a deviation from the registration, recorded in `path` (PREREGISTRATION-PROCEDURE §7–§8),
 * never absorbed into it. Binance republished its daily metrics archive (2026-12-04, 2026-12-07), so REGISTERED's
 * BINANCE skeleton (`supersedes`) can no longer be rebuilt. REGISTERED stays byte-unchanged: its registrationSha binds
 * T5's ceiling, T7's gate and BYBIT. What is rebound is BINANCE alone — its skeleton (`skeletonSha`, built from the
 * 2026-12-08 snapshot: bench-pass.ts `skeletonShaRefusal`) and T4's read of it (`read`: ceiling-pass.ts `t4ReadPinOf`,
 * null until pinned, and BINANCE is refused while it is).
 */
export interface Rebind {
  readonly path: string;
  readonly supersedes: string;
  readonly skeletonSha: string;
  readonly read: Readonly<{ file: string; sha256: string }> | null;
}
export const BINANCE_REBIND: Rebind = Object.freeze({
  path: 'audits/aoe-expectancy-bench-deviation-2026-12-10.md',
  supersedes: '95f9a755ac9bf7800fab701546e769bb7be1b26f4ad8fc4c019dd2b788a6f12c',
  skeletonSha: 'f69cc1b1038a9e953f84132f543dbd89932b29b39b617a1c8a3fe40d2be0a95c',
  // read-r3 (AOE-BINANCE-REBIND-W1 CH3): T4's read at 7cfe2e1c on the rebound skeleton, its two runs byte-equal; in the
  // bench cache root, as CEILING_REGISTERED.t4Reads' files are.
  read: Object.freeze({ file: 'read-r3-BINANCE-20261210.json', sha256: '5020817030bb3a94df0163f53b095aecb7d6c4be5581e800b644e083cd2e5daf' }),
});
/** The rebind a registration is under: BINANCE_REBIND for the one whose skeleton sha it supersedes (REGISTERED); none
 *  for any other (a fixture's keeps its own sha). */
export const rebindOf = (R: Pick<Registered, 'skeletonSha'> | null): Rebind | null =>
  R !== null && R.skeletonSha === BINANCE_REBIND.supersedes ? BINANCE_REBIND : null;
