/**
 * backfill-x402-payer-wallet.ts — OPS-X402-WALLET-ATTRIBUTION-W1 R3 (Q3-B).
 *
 * Fills `processed_x402_payments.payer_wallet` on rows written before the payer was stored, and with
 * `--classify` says of every row whether anybody paid it. Both answers come from the payment channels'
 * own records, read by `src/lib/x402-channel-record.ts` for every rail alike.
 *
 * Two modes:
 *   (default)    backfill unattributed rows   — the original OPS-X402-WALLET-ATTRIBUTION-W1 job
 *   --classify   classify EVERY row           — REVENUE-METER-TRUTH-W1 CH2
 *
 * `--classify` exists because a row in this table is a CLAIM, not a payment: `tryClaimPayment`
 * writes it when the buyer presents an authorization, and nothing at that moment knows whether the
 * authorization will be used.
 *
 * ⚠️ The unattributed row is the EMPTY STRING, not NULL. `migrations/024:33` ran
 * `UPDATE … SET payer_wallet = '' WHERE payer_wallet IS NULL` and then `SET NOT NULL` (SEC-49 —
 * under the composite PK `(payer_wallet, nonce)` a NULL makes every unattributable row DISTINCT and
 * lets a replay bypass the claim). So there are ZERO NULLs on prod and the original
 * `WHERE payer_wallet IS NULL` selector matched **nothing** — this job was a silent no-op from
 * migration 024 until REVENUE-METER-TRUTH-W1 CH2 widened it.
 *
 * The channels are only read; the ONLY write is the DB UPDATE (`--execute`; default is a dry-run).
 * Idempotent — a rerun skips the rows it filled. Runs IN the app container:
 *   docker exec <ctr> node /app/dist/scripts/backfill-x402-payer-wallet.js [--classify] [--execute]
 *
 * NOT THE FORWARD PATH, and not the corrector. A payment is recorded when it settles
 * (`recordSettlementOutcome` and `recordRailPayment` in `src/lib/x402-idempotency-store.ts`); a row that
 * tells its payment wrongly, or is missing, is what `x402-channel-record --execute` puts right. It used to
 * scan Base alone for each row, in a window guessed from a 2 s block time; Base takes 0.2 s now, and a
 * payment on any other rail read as "nobody paid". (OPS-A2MCP-SETTLEMENT-RECORDING-W1)
 */
import { dbQuery } from '../lib/performance-db.js';
import { runScript } from '../lib/script-lifecycle.js';
import { LIMITS, SETTLING_MS, liveChannels, matchLedger, readChannels, readLedger, unreadRails, type Limits } from '../lib/x402-channel-record.js';
import { isOperatorWallet, truncateWallet } from '../lib/x402-operator-wallets.js';
import type { SettlementClass } from '../lib/x402-settlement-class.js';

/**
 * Classify one row from what the channels know of it. Pure.
 *
 * `looked` is the honest-vs-vacuous distinction and it is the whole reason this is not a boolean:
 * "we looked and nobody paid" (**CLAIMED_UNSETTLED** — the money never moved) and "we could not
 * look" (**UNRESOLVABLE** — a channel not read, unusable timestamp) are different facts, and
 * collapsing them would let an RPC outage read as proof that nobody paid.
 */
export function classifySettlement(payer: string | null, looked: boolean, isOperator: (w: string) => boolean): SettlementClass {
  if (!looked) return 'UNRESOLVABLE';
  if (payer === null) return 'CLAIMED_UNSETTLED';
  return isOperator(payer) ? 'OPERATOR' : 'SETTLED';
}

/**
 * Rows whose payer was never captured: the EMPTY STRING post-migration-024, NULL on older DBs.
 *
 * Exported so it is TESTABLE. The original selector was an untested inline literal
 * (`payer_wallet IS NULL`), and migration 024 turned every NULL into `''` — which silently reduced
 * this whole job to a no-op with no test able to notice. A selector that decides which rows a job
 * can see is load-bearing logic, not a string.
 */
export const UNATTRIBUTED_SQL = "(payer_wallet IS NULL OR trim(payer_wallet) = '')";

export async function main(argv: string[] = process.argv.slice(2), limits: Limits = LIMITS): Promise<void> {
  const execute = argv.includes('--execute');
  const classify = argv.includes('--classify');
  const until = Date.now() - SETTLING_MS;

  const ledger = await readLedger();
  const records = await readChannels((await liveChannels(limits)).channels, { until }, limits);
  for (const { channel, problem } of records) if (problem) console.log(`  ${channel.rail} NOT READ: ${problem}`);
  // A row can be filed under the wrong rail, so "nobody paid" takes every channel, and one for its own rail.
  const allRead = records.every((r) => !r.problem);
  const unread = unreadRails(records);

  const payerOf = new Map([...matchLedger(records.flatMap((r) => r.payments), ledger)].map(([payment, row]) => [row, payment.payer]));
  // --classify reads EVERY row (a claim is not a payment, so an attributed row still needs the
  // check); the backfill job reads only the unattributed ones.
  const rows = classify ? ledger : ledger.filter((row) => row.payer === '');
  console.log(`[backfill-x402-payer] ${rows.length} row(s) · mode=${classify ? 'CLASSIFY' : 'BACKFILL'} · execute=${execute} · channels=${records.map((r) => r.channel.rail).join(',')}`);

  let filled = 0;
  let unresolved = 0;
  // `CLAIMED_PENDING` is present for exhaustiveness and stays 0 by construction: this classifier
  // only ever emits an ESTABLISHED verdict (it looked), never "nothing has looked yet". A non-zero
  // count here would mean the vocabulary leaked into the scanner. tsc caught its absence the
  // moment the union grew, which is the whole reason the tally is a `Record<SettlementClass, …>`.
  // `CLAIMED_UNSERVED` (DECISION-CALL-V1-W3) is the same: a serving decision, never an on-chain one.
  const tally: Record<SettlementClass, number> = { SETTLED: 0, CLAIMED_PENDING: 0, CLAIMED_UNSETTLED: 0, OPERATOR: 0, UNRESOLVABLE: 0, CLAIMED_EXPIRED: 0, CLAIMED_UNSERVED: 0 };
  for (const row of rows) {
    const payer = payerOf.get(row) ?? null;

    if (classify) {
      const looked = payer !== null || (allRead && !unread.includes(row.rail) && row.createdAt <= until);
      const klass = classifySettlement(payer, looked, isOperatorWallet);
      tally[klass]++;
      const when = Number.isNaN(row.createdAt) ? '-' : new Date(row.createdAt).toISOString().slice(0, 19);
      console.log(`  ${row.nonce.slice(0, 14)}… ${when.padEnd(19)} ${(row.tool ?? '-').padEnd(18)} ${(row.amount ?? '-').padStart(7)} stored=${truncateWallet(row.payer) || '<unattributed>'} channel=${payer ? truncateWallet(payer) : '<none>'} → ${klass}${execute && klass !== 'UNRESOLVABLE' ? ' [PERSISTED]' : ''}`);
      if (execute) {
        // REVENUE-METER-TRUTH-W2 CH3: promote the row to its measured state. Keyed on the FULL
        // primary key `(payer_wallet, nonce)`: a bare `WHERE nonce = ?` would be ambiguous under
        // the composite key migration 024 installed. UNRESOLVABLE is deliberately NOT written — a
        // look we could not take must leave the existing state alone rather than overwrite a known
        // verdict with an unknown one.
        //
        // `dbQuery` with `RETURNING`, not `dbRun`, and that is DELIBERATE. `dbRun` is fire-and-forget
        // on the PG backend (nothing to await), and a one-shot script that exits as soon as its loop
        // ends could lose such a write. `dbQuery` awaits the round-trip, but better-sqlite3's `.all()`
        // REJECTS a statement without result columns; `RETURNING <col>` gives it one, so the same
        // awaited statement is legal on both backends. See skill
        // `db-wrapper-update-delete-needs-returning-not-dbrun`.
        if (klass !== 'UNRESOLVABLE') {
          await dbQuery(
            'UPDATE processed_x402_payments SET settlement_state = ? WHERE nonce = ? AND payer_wallet = ? RETURNING nonce',
            [klass, row.nonce, row.payerWallet ?? ''],
          );
        }
      }
      continue;
    }

    if (!payer) {
      unresolved++;
      console.log(`  ${row.nonce.slice(0, 14)}… UNRESOLVED — left unattributed`);
      continue;
    }
    console.log(`  ${row.nonce.slice(0, 14)}… → ${truncateWallet(payer)}${execute ? ' [UPDATED]' : ' [dry-run]'}`);
    if (execute) {
      // Idempotent: only fills a still-unattributed row (never overwrites a captured wallet).
      await dbQuery(`UPDATE processed_x402_payments SET payer_wallet = ? WHERE nonce = ? AND ${UNATTRIBUTED_SQL} RETURNING nonce`, [payer, row.nonce]);
    }
    filled++;
  }

  if (classify) {
    console.log(`[backfill-x402-payer] CLASSIFY tally: SETTLED=${tally.SETTLED} OPERATOR=${tally.OPERATOR} CLAIMED_UNSETTLED=${tally.CLAIMED_UNSETTLED} UNRESOLVABLE=${tally.UNRESOLVABLE} (total=${rows.length})`);
    console.log(`X402_SETTLEMENT_VERDICT=${tally.UNRESOLVABLE > 0 ? 'INDETERMINATE' : 'COMPLETE'}`);
    return;
  }
  console.log(`[backfill-x402-payer] filled=${filled} unresolved=${unresolved} — ${execute ? 'APPLIED' : 'DRY-RUN (pass --execute to write)'}`);
}

if (require.main === module) {
  void runScript('backfill-x402-payer-wallet', main); // OPS-SCRIPT-EXIT-LIFECYCLE-W1
}
