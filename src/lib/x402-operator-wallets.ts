/**
 * x402-operator-wallets.ts — OPS-X402-WALLET-ATTRIBUTION-W1 R4/Q2.
 *
 * OPERATOR x402 payer wallets (the self-settle harness buyer / dev). These are EXCLUDED from the
 * distinct-paying-wallet CONVERSION metric on /dashboard/funnel so the agent funnel measures REAL
 * agent conversion, not operator self-settle — the `instrumentation_artifact: operator_dev_key`
 * pattern (CLAUDE.md Data Integrity: tier-tagged/dev rows are cross-checked + never inflate a
 * conversion count). **3 of the 7** historical `processed_x402_payments` rows resolve on-chain to
 * the harness buyer, first below (2026-06-30 self-settle burst that listed the Bazaar routes); the
 * other 4 have NO `AuthorizationUsed` log at all and are `CLAIMED_UNSETTLED`.
 *
 * _(Corrected 2026-08-04 REVENUE-METER-TRUTH-W1 CH2. This said "All 7 … resolved on-chain", and
 * that was never established: `audits/OPS-X402-WALLET-ATTRIBUTION-W1-audit.md` only PROPOSED the
 * scan — `:24` calls it "optional", `:65` says it "would confirm" — and its §2 claims nothing
 * stronger than that the burst was the harness rather than organic agents. CH2 ran the
 * `AuthorizationUsed` scan for the first time over all 18 live rows: SETTLED=0 · OPERATOR=3 ·
 * CLAIMED_UNSETTLED=15 · UNRESOLVABLE=0. The wallet below is still correctly an operator wallet —
 * only the "all 7" quantifier was wrong. The same unsupported sentence had propagated into
 * `system-map.md:281` and `status.md`; all four sites are corrected together.)_
 *
 * This is the RUNTIME source (the runtime image ships `dist/`, not `audits/`). The documented,
 * greppable, extensible mirror is `audits/OPERATOR_X402_WALLET_FILTER.json`; a canary test asserts
 * the two never drift. To exclude a new operator/dev wallet: add it (lowercased) to BOTH.
 *
 * INTERNAL-ONLY: these addresses are on-chain-public but are NEVER surfaced in public copy or a
 * public endpoint; operator-dashboard display is truncated (`truncateWallet`).
 */

/** Lowercased operator payer wallets excluded from the distinct-paying-wallet conversion count. */
export const OPERATOR_X402_WALLETS: readonly string[] = [
  '0x76de895fdd3f7b5814eb59ccd244b06b47d8c755', // self-settle harness buyer (AuthorizationUsed-confirmed 2026-06-30 on 3 of the 7 pre-instrumentation rows; the other 4 never settled — REVENUE-METER-TRUTH-W1 CH2)
  '0x7da6de194fed97fb745137faddde5699afe37a45', // Circle Gateway smoke buyer: the wallet scripts/circle-gateway-buyer-smoke.mjs pays from
  '0x4a840ecdb6c0096e534e98ab35ff139bd7c07840', // June 2026 Base test payer: the first mainnet settle
  '0x6a06dc6d679d260bc1e71e18d35a64674a5740e1', // June 2026 Base test payer, funded by the payout wallet
  '0xc89939d49706372d7a651b8179d66b6888b8f144', // June 2026 Base throwaway payer, funded by the payout wallet
];

/** Case-insensitive membership test. */
export function isOperatorWallet(w: string | null | undefined): boolean {
  return typeof w === 'string' && OPERATOR_X402_WALLETS.includes(w.toLowerCase());
}

/**
 * SQL fragment + bind params to EXCLUDE operator wallets from a distinct-wallet count. Dual-backend
 * (`?` placeholders; `lower()` is supported on PG + SQLite). Empty allow-list ⇒ no clause.
 */
export function operatorExclusionSql(column = 'payer_wallet'): { clause: string; params: string[] } {
  if (OPERATOR_X402_WALLETS.length === 0) return { clause: '', params: [] };
  const placeholders = OPERATOR_X402_WALLETS.map(() => '?').join(', ');
  return { clause: ` AND lower(${column}) NOT IN (${placeholders})`, params: [...OPERATOR_X402_WALLETS] };
}

/**
 * The ONE predicate for "this row has a real, external, attributable payer wallet".
 *
 * Every distinct-paying-wallet / repeat-payer / census query MUST use this and nothing else. The
 * question is asked in three places; asked three different ways it produced three different answers
 * (single-derivation rule — a second hand-written predicate is a second thing to forget).
 *
 * It excludes two disjoint things, and the FIRST is the defect this helper exists to close:
 *
 * 1. **Unattributable rows.** `payer_wallet` is `TEXT NOT NULL DEFAULT ''` and the write path stores
 *    `payerWallet ?? ''` (`x402-idempotency-store.ts:113`). That is CORRECT and deliberate per
 *    **SEC-49**: under the composite PK `(payer_wallet, nonce)` a NULL would make every
 *    unattributable row DISTINCT in Postgres (`NULL != NULL`), so an unattributable replay would
 *    bypass the claim and re-serve for free. `''` dedupes; NULL does not. **Never normalise `''` to
 *    NULL — that re-opens a closed replay hole.** But `''` is not a wallet, and the `IS NOT NULL`
 *    test these queries used passes it happily, as does `lower('') NOT IN (<operator>)`. Measured
 *    2026-08-04: 4 pre-instrumentation rows survived both filters and counted as a paying wallet.
 * 2. **Operator self-settle wallets** (`operatorExclusionSql`) — the `instrumentation_artifact`
 *    pattern; composed here rather than re-derived, so there is exactly one operator list.
 *
 * `trim()` and `lower()` are both supported on Postgres and SQLite, so this stays dual-backend.
 * Pair it with `COUNT(DISTINCT lower(trim(<column>)))` so the count projects the same normalisation
 * the filter applies.
 */
export function externalPayerSql(column = 'payer_wallet'): { clause: string; params: string[] } {
  const { clause: opClause, params } = operatorExclusionSql(`trim(${column})`);
  return { clause: ` AND ${column} IS NOT NULL AND trim(${column}) <> ''${opClause}`, params };
}

/**
 * The ONE "this row is a payment" predicate (DECISION-CALL-V1-W3). A CLAIM is not a payment: the
 * ledger claims the ERC-3009 nonce BEFORE settlement to close the replay window, so a row in any
 * CLAIMED_* state (pending, unsettled, expired, unserved) is money that never moved, and UNRESOLVABLE
 * is a row the classifier could not judge. Only the settle callback's SETTLED is a payment; its
 * OPERATOR is operator self-settlement (the `instrumentation_artifact`), not revenue.
 *
 * Every count of payments or payers composes this, beside `externalPayerSql` — never an inline
 * `'SETTLED'` literal, and never no filter at all: until this wave the scoreboard's Paid stage and
 * its payment counts read every claimed row, settled or not, while the snapshot's settled-payer
 * count carried its own literal.
 */
export function settledPaymentSql(column = 'settlement_state'): { clause: string; params: string[] } {
  return { clause: ` AND ${column} = ?`, params: ['SETTLED'] };
}

/** Truncate an address for operator-only display: `0x76de…c755`. NEVER publish the full address. */
export function truncateWallet(w: string): string {
  return w.length >= 10 ? `${w.slice(0, 6)}…${w.slice(-4)}` : w;
}
