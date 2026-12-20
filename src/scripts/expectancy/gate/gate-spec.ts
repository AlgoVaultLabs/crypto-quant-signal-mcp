// expectancy/gate/gate-spec.ts — AOE-CONDITION-GATE-W1 (ARC-AOE-AUTOTUNE T7): the promotion gate's registered constants.
//
// PURE: no I/O, no clock. Every constant the gate decides on lives in ONE object, GATE_REGISTERED, set in the same
// commit as its registration (audits/aoe-condition-gate-preregistration-2026-12-06.md) and pinned to it number for
// number by tests/unit/condition-gate.test.ts. T4's settings (δ, B, seed, m, the floors, the slippage, ρ̂'s sha) are
// not restated: GATE_REGISTERED binds bench-spec.ts `REGISTERED` by its registrationSha (bench-pass.ts
// `registrationShaOf`), as ceiling-spec.ts CEILING_REGISTERED does, and a round refuses unless the live REGISTERED
// hashes to it. Every ledger record a round writes carries `gate` = sha256(canonicalJson(GATE_REGISTERED)), so a
// record written under other constants is never read as this gate's.
//
// Nothing here is an outcome, a research figure or a vault figure.
import { canonicalJson, registrationShaOf, sha256Hex } from '../bench/bench-pass.js';
import type { Registered } from '../bench/bench-spec.js';
import { LIVE_SEAL_UNTIL_MS, REGISTRY_VERSION } from '../registry/registry-spec.js';

export const WAVE = 'AOE-CONDITION-GATE-W1';
export const TOKEN = 'CONDITION_GATE_VERDICT';

export interface GateRegistered {
  /** The registration file, repo-relative. */
  readonly path: string;
  /** bench-pass.ts `registrationShaOf(REGISTERED)`: T4's δ (deltaR), B, seed, m, minNEff, minDays, slippagePct and
   *  rhoSha256, by reference. A round refuses unless the live REGISTERED hashes to it. */
  readonly t4RegistrationSha: string;
  /** registry-spec.ts REGISTRY_VERSION: what a condition_id means. */
  readonly registryVersion: string;
  /** One-sided α of each challenger, over all its powered looks (rule 3). */
  readonly alphaTotal: number;
  /** Powered looks per challenger; each spends alphaTotal ÷ maxLooks (rule 3). */
  readonly maxLooks: number;
  /** The power a look needs at its α: multiple = (z(1 − α_look) + z(power)) · SE ÷ δ ≤ 1 (rule 2). */
  readonly power: number;
  /** Challengers judged per round; the rest are deferred by name (rule 1). */
  readonly maxChallengers: number;
  /** Rounds a demoted condition stays out (rule 7). */
  readonly coolDownRounds: number;
  /** Monte Carlo runs of a promoted condition's own payoff model (rule 6). */
  readonly mcRuns: number;
  readonly mcSeed: string;
  /** The model quantile a live streak or drawdown must pass to demote (rule 6). */
  readonly mcQuantile: number;
  /** The date seal: a round before this instant may hold no live trade (one that exits after T_DIAG_END): T12's
   *  nightly writes the first live window no earlier. registry-spec.ts LIVE_SEAL_UNTIL_MS, the arc's one live seal
   *  (registration Amendment 2). */
  readonly liveSealUntilMs: number;
  /** The one venue whose cells the gate looks at, promotes and demotes on (PREREGISTRATION-PROCEDURE §4e; ruling
   *  Q1 of 2026-12-06). Every other venue's cell is a check venue: one CHECK_VENUE record a round, its challengers
   *  REFUSED (fit venue). */
  readonly fitVenue: string;
}

export const GATE_REGISTERED: GateRegistered = Object.freeze({
  path: 'audits/aoe-condition-gate-preregistration-2026-12-06.md',
  t4RegistrationSha: '58877a4939fd220f0e4ce80d29d2790ae288671ad49c7c098eb3cda6cccb1157',
  registryVersion: REGISTRY_VERSION,
  alphaTotal: 0.025,
  maxLooks: 6,
  power: 0.8,
  maxChallengers: 3,
  coolDownRounds: 4,
  mcRuns: 100_000,
  mcSeed: 'AOE-CONDITION-GATE-W1',
  mcQuantile: 0.99,
  liveSealUntilMs: LIVE_SEAL_UNTIL_MS,
  fitVenue: 'BINANCE',
});

/** The stamp every ledger record carries: sha256 of the canonical GATE_REGISTERED. */
export const gateShaOf = (g: GateRegistered): string => sha256Hex(canonicalJson(g));

/** The α one look spends: alphaTotal ÷ maxLooks. */
export const alphaLookOf = (g: GateRegistered): number => g.alphaTotal / g.maxLooks;

/** Why the gate cannot run under this pair; null when GATE_REGISTERED binds the live T4 REGISTERED. */
export function gateBindRefusal(R: Registered | null, g: GateRegistered): string | null {
  if (R === null) return 'no T4 registration (bench-spec.ts REGISTERED is null)';
  const sha = registrationShaOf(R);
  if (sha !== g.t4RegistrationSha) return `T4's REGISTERED hashes to ${sha}, not ${g.t4RegistrationSha} (GATE_REGISTERED.t4RegistrationSha)`;
  if (g.registryVersion !== REGISTRY_VERSION) return `GATE_REGISTERED.registryVersion ${g.registryVersion} is not registry-spec.ts REGISTRY_VERSION ${REGISTRY_VERSION}`;
  if (!(g.alphaTotal > 0 && g.alphaTotal < 0.5) || !(Number.isInteger(g.maxLooks) && g.maxLooks >= 1)) return 'GATE_REGISTERED: alphaTotal must be in (0, 0.5) and maxLooks a whole number ≥ 1';
  if (!(g.power > 0.5 && g.power < 1) || !(Number.isInteger(g.maxChallengers) && g.maxChallengers >= 1)) return 'GATE_REGISTERED: power must be in (0.5, 1) and maxChallengers a whole number ≥ 1';
  if (!(Number.isInteger(g.coolDownRounds) && g.coolDownRounds >= 1) || !(Number.isInteger(g.mcRuns) && g.mcRuns >= 100_000)) return 'GATE_REGISTERED: coolDownRounds must be a whole number ≥ 1 and mcRuns ≥ 100,000';
  if (!(g.mcQuantile > 0.5 && g.mcQuantile < 1) || g.mcSeed === '') return 'GATE_REGISTERED: mcQuantile must be in (0.5, 1) and mcSeed named';
  if (typeof R.slippagePct[g.fitVenue] !== 'number') return `GATE_REGISTERED.fitVenue ${JSON.stringify(g.fitVenue)} has no registered slippage in T4's REGISTERED`;
  return null;
}
