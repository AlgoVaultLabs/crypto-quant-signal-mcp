/**
 * THE settlement vocabulary: what one row of `processed_x402_payments` says about its money.
 *
 * A leaf on purpose. The ledger store writes these states, `x402-channel-record` and the payer backfill judge
 * by them, and none of the three may keep its own copy: that is how two meters start to disagree about what
 * "paid" means. (Moved out of `src/scripts/backfill-x402-payer-wallet.ts` when a third reader arrived,
 * OPS-A2MCP-SETTLEMENT-RECORDING-W1.)
 */

/**
 * REVENUE-METER-TRUTH-W1 CH2 — settlement state of one claim row.
 *
 * `CLAIMED_PENDING` added by OPS-X402-SETTLEMENT-BACKFILL-W1, and the split is the point.
 * `CLAIMED_UNSETTLED` used to be BOTH the insert-time default ("nothing has looked yet") AND this
 * classifier's established negative ("we looked on-chain and the money never moved"). Two
 * different facts wearing one label: it is why 17 rows read as unreconciled when only 2 were, and
 * it left no reader able to tell "no evidence yet" from "evidence of no payment".
 *
 * That is the SAME defect `OPS-ZERO-VS-UNKNOWN-W3` removed from `tryClaimPayment`, where a boolean
 * could not separate "already claimed" from "DB fault" — second occurrence in this column family,
 * so it is fixed at the vocabulary rather than at a call site.
 *
 *   CLAIMED_PENDING    — claimed; nothing has established an outcome yet. THE INSERT DEFAULT.
 *   CLAIMED_UNSETTLED  — we LOOKED and the money did not move. Only `classifySettlement` writes it.
 *   SETTLED / OPERATOR — established positive; carries a `settlement_ref` when the rail gave one.
 *   UNRESOLVABLE       — we could not look (RPC error, unusable timestamp).
 */
export type SettlementClass = 'SETTLED' | 'CLAIMED_PENDING' | 'CLAIMED_UNSETTLED' | 'OPERATOR'
  | 'UNRESOLVABLE'
  // OPS-X402-SETTLEMENT-RECONCILER-W1. Terminal for the METER, never for the MONEY.
  // `CLAIMED_PENDING` means "nothing has looked yet", and the only thing that ever looked
  // was the live settle callback — which cannot re-run for a week-old attempt. So an
  // abandoned authorization stayed pending forever and revenue-meter (c) grew with
  // FAILURES instead of measuring unsettled REVENUE. `CLAIMED_EXPIRED` is written ONLY after
  // reading on chain that the EIP-3009 authorization was never consumed — i.e. no transfer ever
  // happened: by ops/monitoring/x402-settlement-reconciler.py, or by a correction made by hand
  // with that same proof (OPS-A2MCP-OKX-TEST-CALLS-W1).
  | 'CLAIMED_EXPIRED'
  // DECISION-CALL-V1-W3. Claimed, then deliberately NOT settled because the call was not served (a
  // refusal or a throw after the claim). Written ONLY by `recordUnservedClaim` (x402-idempotency-store.ts),
  // only out of CLAIMED_PENDING. Neither meter (c) nor the reconciler reads it: it is not money owed.
  | 'CLAIMED_UNSERVED';
