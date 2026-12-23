/**
 * x402 payment idempotency store (SECURITY-FIX-X402-WEBHOOK-W1 / X402-02).
 *
 * Closes the pre-settle replay window found by SECURITY-AUDIT-RECENT-FEATURES-W1
 * (area1-x402.md, X402-02): `verifyX402Payment` (x402.ts) is stateless and
 * `settleX402Async` is fire-and-forget, so within the ~2s window between verify
 * and the on-chain settle (which burns the ERC-3009 nonce) the SAME X-PAYMENT
 * header replayed concurrently unlocks N resources for ONE on-chain charge. PoC:
 * 20/20 concurrent replays served. The fix is a server-side single-use claim on
 * the payment's ERC-3009 nonce, taken BEFORE the resource is served.
 *
 * WIS: 4th tryClaim variant; extract shared tryClaim(table,pk) — OPS-IDEMPOTENCY-HELPER-EXTRACTION-W1
 * (siblings: webhooks-store.tryClaimDelivery, stripe-events-store.tryClaimEvent,
 * signup-emails-store.tryClaimSignupEmailEvent). Do NOT extract here.
 *
 * MIRRORS stripe-events-store.tryClaimEvent's `processed_<provider>_events` +
 * INSERT-ON-CONFLICT-DO-NOTHING shape, with ONE deliberate difference: the x402
 * threat is *concurrent* replay (the PoC fires 20 at once), NOT the seconds-apart
 * retry Stripe does. A SELECT-then-INSERT (as stripe-events-store uses, whose own
 * comment notes "race window is acceptable here — Stripe retries are seconds
 * apart, not concurrent") would let two concurrent fibers both pass the SELECT
 * and both serve. So this store claims ATOMICALLY via `INSERT ... ON CONFLICT
 * (nonce) DO NOTHING RETURNING nonce` and treats "a row came back" as "I won the
 * claim" — the DB's PRIMARY KEY uniqueness is the single point of arbitration, so
 * exactly one of N concurrent replays wins regardless of settle latency.
 *
 * Uses the same dual-backend DB access helper the other stores use
 * (./performance-db). RETURNING is supported on PG and on SQLite ≥3.35 (the
 * codebase's better-sqlite3 baseline; cf. CLAUDE.md "SQLite (3.35+) ... DO
 * support" ADD COLUMN IF NOT EXISTS).
 */
import { dbExec, dbQuery } from './performance-db.js';
import { recordIndeterminate } from './indeterminate-counter.js';
import { XLAYER_NETWORK, XLAYER_USDT0_EIP712_NAME } from './okx-a2mcp-config.js';

/**
 * REVENUE-METER-TRUTH-W4 Step 0B — the settlement vocabulary, imported rather than re-declared.
 *
 * `SettlementClass` is owned by the on-chain classifier (`src/scripts/backfill-x402-payer-wallet.ts`),
 * which is the only thing that can actually decide these values. This is a **type-only** import, so
 * it is erased at compile time: no runtime dependency, no import cycle, no lib→scripts coupling at
 * execution. What it buys is that `tsc` rejects a typo or a private fork of the vocabulary here —
 * the single-derivation property that matters, since a second copy of these strings is how two
 * meters start disagreeing about what "paid" means.
 *
 * If a THIRD consumer appears, extract the union to a pure leaf (the `okx-a2mcp-config.ts` pattern)
 * rather than adding another type-only reach across the layer boundary — 3-example threshold.
 */
import type { SettlementClass } from '../scripts/backfill-x402-payer-wallet.js';

/**
 * A new claim is UNVERIFIED by construction. `tryClaimPayment` runs when a buyer PRESENTS an
 * authorization; nothing at that moment has established anything, so the honest initial state is
 * "claimed, outcome not yet known".
 *
 * OPS-X402-SETTLEMENT-BACKFILL-W1 changed this from `CLAIMED_UNSETTLED` to `CLAIMED_PENDING`, and
 * the reason is the whole wave: the old value was ALSO the classifier's verdict for "we looked and
 * the money never moved". A row therefore could not say whether anything had ever examined it — so
 * 15 established negatives and 2 never-examined rows were indistinguishable, and a reconciliation
 * request read as 17 unresolved rows when only 2 were. Same zero-vs-unknown defect
 * `OPS-ZERO-VS-UNKNOWN-W3` removed from this file's `tryClaimPayment` return.
 *
 * Promotion now happens at SETTLE time (`recordSettlementOutcome`, since
 * OPS-X402-SETTLEMENT-CLASSIFY-PER-RAIL-W1), not from an on-chain scan — which for the Circle
 * Gateway rail is impossible anyway: measured 2026-08-10, the seller EOA holds 0 USDC on OP with
 * zero inbound transfers, because Circle credits the seller inside its own ledger.
 */
const CLAIM_INITIAL_SETTLEMENT_STATE: SettlementClass = 'CLAIMED_PENDING';

/**
 * States a settlement callback may promote OUT OF. OPS-X402-SETTLEMENT-RECONCILER-W1.
 *
 * `CLAIMED_EXPIRED` is in here deliberately. The reconciler writes it after reading on
 * chain that the authorization was never consumed — a correct call at that moment, but a
 * judgement about the WORLD, not a fact about our money. If a settlement genuinely lands
 * afterwards, the callback carries the rail's own reference and must still be recorded;
 * refusing it would let a monitoring job's inference outrank the rail's own receipt.
 *
 * `CLAIMED_UNSERVED` (DECISION-CALL-V1-W3) is in here for the same reason. It records OUR decision
 * not to settle a call we did not serve; it says nothing about the chain. If the rail ever reports
 * that the money moved anyway, the rail's receipt wins.
 *
 * SETTLED and OPERATOR are deliberately ABSENT, which is the invariant that actually
 * matters: money that moved can never be un-recorded by a late or duplicated callback.
 */
const PROMOTABLE_FROM: readonly SettlementClass[] = Object.freeze(
  ['CLAIMED_PENDING', 'CLAIMED_EXPIRED', 'CLAIMED_UNSERVED'] as const,
) as readonly SettlementClass[];

/** The only state an unserved mark may move a claim OUT OF (DECISION-CALL-V1-W3). */
const UNSERVED_FROM: SettlementClass = 'CLAIMED_PENDING';

/** Rail written when a caller does not declare one — never guessed on their behalf. */
export const RAIL_UNKNOWN = 'unknown';

/** Tool written for a payment whose route nothing on record names — never guessed either. */
export const TOOL_UNATTRIBUTED = 'unattributed';

/**
 * The Base/USDC rail (CDP facilitator, `eip155:8453`).
 *
 * This table holds every rail, so a SUM over it mixes them: a reader that means one rail filters on it.
 *
 * _(Corrected 2026-08-10 OPS-X402-RAIL-DERIVE-FROM-NETWORK-W1. This said "Both writers of this
 * table settle on Base, so this is structural today", and BOTH call sites passed this constant as
 * a hardcoded literal on that basis. Circle Gateway went live on `eip155:10` on 2026-07-25, which
 * falsified it — but nothing caught it, because no Gateway payment was made until 2026-08-10
 * 13:03Z. That first one settled on OP Mainnet and was recorded `base-usdc`. The rail is now
 * DERIVED per payment; a structural assumption in prose is exactly what went stale.)_
 */
export const RAIL_BASE_USDC = 'base-usdc';

/** The Circle Gateway rail (`eip155:10`, GatewayWalletBatched EIP-712 domain). */
export const RAIL_OP_GATEWAY_USDC = 'op-gateway-usdc';

/** The okx.ai rail (`/a2mcp/*`, USDT0 on X Layer `eip155:196`, settled by OKX's facilitator). */
export const RAIL_XLAYER_USDT0 = 'xlayer-usdt0';

/**
 * THE rail derivation — `(network, EIP-712 domain name) → rail id`, allowlisted.
 *
 * WHY NOT NETWORK ALONE, which is the intuitive read and what this wave was dispatched to do.
 * Both rails are scheme `exact`; `x402.ts:356` says it outright — *"Gateway IS `exact`;
 * `GatewayWalletBatched` is extra.name, not a scheme"* — and `x402.ts` already carries a
 * `gatewayRegistrationIsCollisionFree(...)` guard whose entire purpose is the case where Gateway
 * is configured on the SAME network as CDP. Network happens to discriminate TODAY (8453 vs 10);
 * that is a fact about current configuration, not about the protocol. Keying on it alone would
 * silently mislabel the day someone points Gateway at Base — the same shape of stale structural
 * assumption this function exists to retire. So the pair is the key, and neither half alone.
 *
 * NEVER GUESSES. An unrecognised pair returns RAIL_UNKNOWN rather than a plausible default: a
 * visible `unknown` is honest and greppable, while `base-usdc` on an OP payment is a lie that
 * reconciles cleanly and corrupts every rail-keyed revenue figure downstream.
 *
 * ORDER-INDEPENDENT BY CONSTRUCTION. `requirements` may arrive as an array (the SDK's
 * `findMatchingRequirements` return), and `license.ts` used to read `[0]`. Picking an index rents
 * a load-bearing property from upstream iteration order (CLAUDE.md). Instead: map EVERY entry,
 * and answer only if they agree. Zero recognised → unknown; more than one distinct rail →
 * ambiguous → unknown. Reversing the array cannot change the result.
 */
export function railForRequirement(requirements: unknown): string {
  const list = Array.isArray(requirements) ? requirements : [requirements];
  const rails = new Set<string>();
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const r = entry as { network?: unknown; extra?: { name?: unknown } };
    const network = typeof r.network === 'string' ? r.network : undefined;
    const domain = typeof r.extra?.name === 'string' ? r.extra.name : undefined;
    if (!network || !domain) continue;
    const rail = RAIL_BY_NETWORK_AND_DOMAIN[`${network}|${domain}`];
    if (rail) rails.add(rail);
  }
  return rails.size === 1 ? [...rails][0]! : RAIL_UNKNOWN;
}

/**
 * The allowlist. Adding a rail is ONE row here — never a new branch at a call site, which is how
 * two call sites came to disagree with reality in the first place.
 *
 * `USD Coin` is USDC's on-chain `name()` and is NOT unique to Base (see the per-network EIP-712
 * domain note in x402.ts:61), which is the second reason the network must be half of the key.
 */
const RAIL_BY_NETWORK_AND_DOMAIN: Readonly<Record<string, string>> = Object.freeze({
  'eip155:8453|USD Coin': RAIL_BASE_USDC,
  'eip155:10|GatewayWalletBatched': RAIL_OP_GATEWAY_USDC,
  [`${XLAYER_NETWORK}|${XLAYER_USDT0_EIP712_NAME}`]: RAIL_XLAYER_USDT0,
});

/** Every rail the ledger can name, so a count over all of them says which ones without its own list. */
export const LEDGER_RAILS: readonly string[] = Object.freeze([...new Set(Object.values(RAIL_BY_NETWORK_AND_DOMAIN))]);

/**
 * OPS-X402-PAYER-WALLET-MIGRATION-W1 — CONVERGE THE PRIMARY KEY, because the repo's schema-idempotency
 * idiom structurally CANNOT.
 *
 * THE HOLE. `CREATE TABLE IF NOT EXISTS` + `ADD COLUMN IF NOT EXISTS` self-heals COLUMNS on an
 * already-existing table. It can never self-heal a CONSTRAINT: when the table exists, the CREATE
 * does NOTHING AT ALL, so the `PRIMARY KEY (payer_wallet, nonce)` declared inside it is unreachable,
 * and nothing else adds it. The key therefore came from exactly one place — `migrations/024` — and a
 * database where 024 did not run keeps `PRIMARY KEY (nonce)` forever while this module's SQL two
 * hundred lines below says `ON CONFLICT (payer_wallet, nonce)`.
 *
 * WHY THAT IS NOT HYPOTHETICAL. Until this wave, 024 could not apply to an empty database at all: it
 * edits `payer_wallet`, and no migration created that column (010 creates the table without it; the
 * column came from prod SSH and from the `ADD COLUMN IF NOT EXISTS` above). So EVERY fresh Postgres
 * built from `migrations/` — a CI lane, a new box, a restored backup — ended up with the bare-nonce
 * key. `ON CONFLICT` binds to a CONSTRAINT, not to a column list, so the mismatch does not degrade:
 * postgres answers "there is no unique or exclusion constraint matching the ON CONFLICT
 * specification", `tryClaimPayment` fails safe to INDETERMINATE, and the paid rail refuses EVERY
 * payment. That is the ~25-hour outage of 2026-08, exactly, and it was reachable from the committed
 * repo.
 *
 * 024 is repaired, so migrations/ can now build this schema alone. This block is the OTHER half, and
 * it is the durable one: it makes the `ON CONFLICT` clause below true BY CONSTRUCTION rather than
 * true because a migration happened to have run. A store that names a key in its writes owns
 * converging to that key.
 *
 * COST IN THE STEADY STATE IS ONE CATALOG READ. The first branch returns immediately when the
 * composite key is already present — which is prod, and any database whose table came from the
 * CREATE above — so no lock is taken and no ALTER is issued. Only a database carrying the OLD key
 * pays for the swap, once.
 *
 * The repair sequence is migration 024's, statement for statement, deliberately: two derivations of
 * "how to get from the bare-nonce key to the composite one" would drift, and this one has to agree
 * with the file that already ran in production. `''` rather than NULL for an unextractable payer is
 * load-bearing and is 024's reasoning too — under a composite key Postgres treats NULL != NULL, so a
 * NULL payer would make every unattributable row DISTINCT and let a replay bypass the claim.
 *
 * Postgres-only. SQLite cannot ALTER a primary key at all, and does not need to: its tables are
 * always created fresh from the CREATE above, which carries the composite key directly.
 */
const CONVERGE_PAYER_NONCE_PK_SQL = `
  DO $$
  BEGIN
    IF EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conrelid = 'processed_x402_payments'::regclass
         AND contype = 'p'
         AND pg_get_constraintdef(oid) = 'PRIMARY KEY (payer_wallet, nonce)'
    ) THEN
      RETURN;
    END IF;

    IF EXISTS (
      SELECT 1 FROM pg_constraint
       WHERE conrelid = 'processed_x402_payments'::regclass
         AND contype = 'p'
         AND pg_get_constraintdef(oid) = 'PRIMARY KEY (nonce)'
    ) THEN
      UPDATE processed_x402_payments SET payer_wallet = '' WHERE payer_wallet IS NULL;
      ALTER TABLE processed_x402_payments ALTER COLUMN payer_wallet SET DEFAULT '';
      ALTER TABLE processed_x402_payments ALTER COLUMN payer_wallet SET NOT NULL;
      ALTER TABLE processed_x402_payments DROP CONSTRAINT processed_x402_payments_pkey;
      ALTER TABLE processed_x402_payments ADD PRIMARY KEY (payer_wallet, nonce);
    END IF;
  END $$;
`;

const CREATE_PROCESSED_X402_PAYMENTS_SQL = `
  CREATE TABLE IF NOT EXISTS processed_x402_payments (
    nonce TEXT NOT NULL,
    tool TEXT,
    amount TEXT,
    payer_wallet TEXT NOT NULL DEFAULT '',
    settlement_state TEXT NOT NULL DEFAULT '${CLAIM_INITIAL_SETTLEMENT_STATE}',
    rail TEXT NOT NULL DEFAULT '${RAIL_UNKNOWN}',
    settlement_ref TEXT,
    created_at ${process.env.DATABASE_URL ? 'TIMESTAMPTZ' : 'TIMESTAMP'} DEFAULT ${process.env.DATABASE_URL ? 'now()' : "(datetime('now'))"},
    PRIMARY KEY (payer_wallet, nonce)
  );
  CREATE INDEX IF NOT EXISTS idx_processed_x402_payments_nonce ON processed_x402_payments (nonce);
  CREATE INDEX IF NOT EXISTS idx_processed_x402_payments_created_at ON processed_x402_payments (created_at);
  CREATE INDEX IF NOT EXISTS idx_processed_x402_payments_settlement ON processed_x402_payments (settlement_state, created_at);
  ${process.env.DATABASE_URL ? 'ALTER TABLE processed_x402_payments ADD COLUMN IF NOT EXISTS payer_wallet TEXT;' : ''}
  ${process.env.DATABASE_URL ? `ALTER TABLE processed_x402_payments ADD COLUMN IF NOT EXISTS settlement_state TEXT NOT NULL DEFAULT '${CLAIM_INITIAL_SETTLEMENT_STATE}';` : ''}
  ${process.env.DATABASE_URL ? `ALTER TABLE processed_x402_payments ADD COLUMN IF NOT EXISTS rail TEXT NOT NULL DEFAULT '${RAIL_UNKNOWN}';` : ''}
  ${process.env.DATABASE_URL ? 'ALTER TABLE processed_x402_payments ADD COLUMN IF NOT EXISTS settlement_ref TEXT;' : ''}
  ${process.env.DATABASE_URL ? CONVERGE_PAYER_NONCE_PK_SQL : ''}
`;
// OPS-X402-SETTLEMENT-BACKFILL-W1: `settlement_ref` is the rail's OWN identifier for the
// settlement (`result.transaction`), and it is NULLABLE on purpose — NULL means "the rail gave us
// no reference", which is a fact, not a blank to be filled with ''.
//
// WHY IT EXISTS. Without it we record a STATE we cannot audit. That is not hypothetical: on
// 2026-08-10 two Gateway payments settled, and reconciling them was IMPOSSIBLE — one Circle
// transfer id, two rows, and no join key between them. On-chain reconstruction does not rescue it
// either, because Circle credits the seller inside its own ledger (measured: seller EOA holds 0
// USDC on OP, zero inbound transfers, with the same query returning 312 transfers in 20 blocks).
// A SETTLED row without a reference is an assertion nobody can ever check.
// OPS-X402-WALLET-ATTRIBUTION-W1: `payer_wallet` is additive + nullable (nonce stays the PK /
// idempotency key). Fresh DBs (SQLite tests + fresh PG) get it via CREATE TABLE; an EXISTING PG
// table self-heals via the PG-only `ADD COLUMN IF NOT EXISTS` (SQLite has no such clause, but its
// tables are fresh in tests). Prod was pre-applied via SSH → all three paths are no-ops there.
//
// REVENUE-METER-TRUTH-W4 Step 0B: `settlement_state` + `rail` follow the identical three-path shape
// (migration 026 pre-applied on prod 2026-08-04; fresh DBs via CREATE TABLE; existing PG self-heals).
// No CHECK constraint on either — see 026's header: `tryClaimPayment` fails safe, so a constraint
// violation would REFUSE PAYMENTS, the exact shape of the 25-hour outage this arc already closed.
// The vocabulary is enforced by the `SettlementClass` union and its tests, where a violation is cheap.

let _initialized = false;

/** Idempotent schema-setup. No-op against the prod table (pre-applied via SSH). */
export function ensureProcessedX402PaymentsSchema(): void {
  if (_initialized) return;
  dbExec(CREATE_PROCESSED_X402_PAYMENTS_SQL);
  _initialized = true;
}

/**
 * Atomically claim a payment nonce for single use.
 *
 * Returns a `ClaimOutcome` (see the union below), NOT a boolean:
 *   - `'CLAIMED'`          — THIS call inserted the row; the caller MAY serve + settle.
 *   - `'ALREADY_CLAIMED'`  — a settled fact: the nonce was spent (replay), or no usable nonce
 *                            was supplied at all. The caller MUST 402 without serving/settling.
 *   - `'INDETERMINATE'`    — we do not know, because the database errored. Still default-deny on
 *                            the paid path, but a DISTINCT outcome, because it is a fault on our
 *                            side rather than a fact about the buyer's nonce.
 * Concurrency-safe: of N concurrent calls with the same nonce, exactly one gets `'CLAIMED'`
 * (the DB PRIMARY KEY arbitrates the `INSERT ... ON CONFLICT DO NOTHING RETURNING` race).
 *
 * The ON CONFLICT/OR IGNORE clause is keyed on the FULL PRIMARY KEY (payer_wallet, nonce); the
 * RETURNING clause yields the row only when the insert actually happened, which
 * is the signal we read. PG: `ON CONFLICT (payer_wallet, nonce) DO NOTHING RETURNING nonce`.
 * SQLite: `INSERT OR IGNORE ... RETURNING nonce`.
 *
 * DB-unreachable / error path: FAIL SAFE (default-deny on the paid path, per
 * CLAUDE.md "default-deny + load-bearing logging"). We do NOT grant a free
 * re-serve on a DB error — we log loudly and return `'INDETERMINATE'` so the route 402s.
 * A reject on a transient DB blip costs the buyer one retry (their nonce is
 * still unspent on-chain); a grant on a DB blip would re-open the very replay
 * hole this store closes.
 *
 * ⚠️ It must NOT return `'ALREADY_CLAIMED'` there, and that distinction is the entire point of
 * the union: collapsing "the DB errored" into "the nonce was spent" reported one of OUR faults
 * to the buyer as an ordinary replay, and the paid rail served nothing for ~25 hours while every
 * gate stayed green. `'ALREADY_CLAIMED'` is a claim about the nonce; `'INDETERMINATE'` is a
 * confession about us.
 *
 * ⚠️ This block is the human-facing contract for `tryClaimPayment`, but it is NOT the docblock
 * TypeScript binds to it — the one below binds to `ClaimOutcome`. That is why it drifted:
 * `OPS-ZERO-VS-UNKNOWN-W3` retired the boolean in the signature and in the callers, and this
 * prose kept asserting it for months with nothing able to notice. (Corrected
 * REVENUE-METER-TRUTH-W6 CH7.)
 */
/**
 * The three states a claim attempt can be in. A boolean cannot carry three, which is the whole
 * defect: `false` meant BOTH "this nonce was already claimed" (a settled fact) and "the database
 * errored" (we have no idea), so a fault was reported to the caller as an ordinary replay and the
 * paid rail served nothing for ~25 hours while every gate stayed green.
 */
export type ClaimOutcome = 'CLAIMED' | 'ALREADY_CLAIMED' | 'INDETERMINATE';

export async function tryClaimPayment(
  nonce: string,
  tool: string,
  amount: string,
  // OPS-X402-WALLET-ATTRIBUTION-W1: the ERC-3009 payer wallet (additive IDENTITY dimension).
  // Additive TRAILING optional param → every existing caller stays valid. NULL when absent
  // (fail-open) — it is metadata on the winning insert, it NEVER gates the claim.
  payerWallet?: string,
  // REVENUE-METER-TRUTH-W4 Step 0B: the settlement rail. Additive TRAILING optional param, same
  // contract as payerWallet above — metadata on the winning insert, NEVER a gate on the claim, and
  // NOT part of the conflict target, so dedup arbitration stays byte-identical.
  // Absent ⇒ RAIL_UNKNOWN: a caller that does not declare its rail does not get one guessed.
  rail?: string,
): Promise<ClaimOutcome> {
  if (!nonce) {
    // No usable idempotency key — fail safe (do not serve). Should not happen
    // for a verified EIP-3009 payment (nonce is a required authorization field).
    console.error('[x402-idempotency] tryClaimPayment called with empty nonce — failing safe (reject)');
    // A missing nonce is a DETERMINED refusal, not an unknown: a verified EIP-3009 payment always
    // carries one, so its absence tells us the proof is unusable. Not INDETERMINATE.
    return 'ALREADY_CLAIMED';
  }
  try {
    ensureProcessedX402PaymentsSchema();
    const isPg = !!process.env.DATABASE_URL;
    const sql = isPg
      ? `INSERT INTO processed_x402_payments (nonce, tool, amount, payer_wallet, settlement_state, rail)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (payer_wallet, nonce) DO NOTHING
         RETURNING nonce`
      : `INSERT OR IGNORE INTO processed_x402_payments (nonce, tool, amount, payer_wallet, settlement_state, rail)
         VALUES (?, ?, ?, ?, ?, ?)
         RETURNING nonce`;
    // Conflict is arbitrated on the COMPOSITE PRIMARY KEY (payer_wallet, nonce) — see the
    // `ON CONFLICT` clause two lines above and `migrations/024_…sql`, which swapped the PK from
    // the bare nonce. Dedup is byte-identical to the pre-swap behaviour for every attributable
    // payer; payer_wallet rides only on the winning insert, and a replay's DO-NOTHING never
    // overwrites it. (This line said "STILL arbitrated on the nonce PK" until
    // REVENUE-METER-TRUTH-W6 CH7 — a pre-SEC-49 survivor contradicted by the SQL two lines above
    // it AND by its own next sentence.)
    // SEC-49: '' (not NULL) for an unextractable payer. Under the composite key a NULL would
    // make every such row DISTINCT in Postgres — NULL != NULL — so an unattributable replay
    // would bypass the claim entirely and re-serve for free. '' dedupes; NULL does not.
    //
    // REVENUE-METER-TRUTH-W4: `DO NOTHING` is LOAD-BEARING for settlement, not just for dedup.
    // A replay must not touch the existing row, because the on-chain scan may since have promoted
    // its settlement_state to SETTLED/OPERATOR. Were this ever changed to DO UPDATE, every replay
    // would silently reset real settled revenue back to CLAIMED_UNSETTLED — un-settling money that
    // did move. That is what makes the forward promotion path durable, and it is pinned by a test.
    //
    // settlement_state is NOT a parameter: a claim is unverified by construction, so the constant is
    // the whole point. Passing it explicitly rather than leaning on the column DEFAULT keeps both
    // backends identical and makes the value greppable from the call site.
    const inserted = await dbQuery<{ nonce: string }>(sql, [
      nonce, tool, amount, payerWallet ?? '', CLAIM_INITIAL_SETTLEMENT_STATE, rail ?? RAIL_UNKNOWN,
    ]);
    // Row returned ⇒ this call won the insert ⇒ first use. Empty ⇒ a genuine replay.
    return inserted.length > 0 ? 'CLAIMED' : 'ALREADY_CLAIMED';
  } catch (err) {
    // OPS-ZERO-VS-UNKNOWN-W3: still REFUSE (architect-ratified — a lost sale is a foregone gain,
    // a double-settle is an irreversible on-chain USDC charge plus a manual refund), but no longer
    // LIE about why. Returning `false` here made a database fault indistinguishable from a settled
    // replay, so the caller answered "already used" and a well-built client — correctly treating
    // that as terminal — never retried. A transient server fault became a permanent client failure.
    //
    // The refusal is now LOUD: counted where a canary can read it, not merely logged. The log line
    // below already existed during the 25-hour outage and was invisible precisely because nothing
    // counted it.
    console.error(
      `[x402-idempotency] tryClaimPayment DB error for nonce=${nonce} tool=${tool} — INDETERMINATE (refusing):`,
      err instanceof Error ? err.message : err,
    );
    recordIndeterminate('x402_claim', 'claim store unreachable — refusing rather than mislabelling as a replay');
    return 'INDETERMINATE';
  }
}

/**
 * FORWARD PROMOTION — record what the rail told us, at the moment it told us.
 * (OPS-X402-SETTLEMENT-CLASSIFY-PER-RAIL-W1)
 *
 * WHY THIS EXISTS, AND WHY IT IS NOT AN ON-CHAIN SCAN. `settleX402Async` already receives the
 * authoritative outcome — `result.success` / `result.payer` — from the rail itself, and until now
 * threw it into a `console.log`. Everything the historical classifier reconstructs by scanning a
 * chain is already in hand here, for EVERY rail, by construction. Measured 2026-08-10: **zero rows
 * had ever reached `SETTLED`** (17 `CLAIMED_UNSETTLED`, 3 `OPERATOR` set by a one-shot June
 * backfill), i.e. 100% of real settlements read as "the money never moved".
 *
 * Teaching the scanner a second chain would need a per-rail chain object, RPC env, asset address
 * and log signature — a new branch per rail, forever. That is the SAME defect class as the
 * hardcoded `RAIL_BASE_USDC` this file retired hours earlier. **This function contains no
 * rail-specific fact at all**, which is precisely what makes it the generator fix: adding a rail
 * requires no change here.
 *
 * FORWARD-ONLY, and the `WHERE` is load-bearing. The insert path's `DO NOTHING` is documented
 * above as what keeps promotion durable; this is the other half. `settlement_state` may only move
 * out of `PROMOTABLE_FROM` → SETTLED/OPERATOR, never back, so a late or duplicated settle
 * callback can never un-settle money that did move. (The FROM-set gained `CLAIMED_EXPIRED` in
 * OPS-X402-SETTLEMENT-RECONCILER-W1 — see its docstring: a reconciler's inference must never
 * outrank the rail's own receipt.)
 *
 * THE KEY MUST BE DERIVED EXACTLY AS THE CLAIM DERIVED IT. `payerWallet` here is
 * `extractPayerWallet(paymentPayload) ?? ''` — the same call, on the same payload, that
 * `tryClaimPayment` used to write the row. The facilitator's `result.payer` is NOT
 * interchangeable: a differently-cased or checksummed address would match zero rows and fail
 * silently, which is the quietest possible way for this to not work.
 *
 * NEVER THROWS. It runs after the response is already sent; a DB fault degrades to a log line.
 */
export async function recordSettlementOutcome(
  nonce: string,
  payerWallet: string,
  outcome: 'SETTLED' | 'OPERATOR',
  // OPS-X402-SETTLEMENT-BACKFILL-W1: the rail's own settlement identifier (`result.transaction`).
  // Additive TRAILING optional, same contract as `payerWallet`/`rail` on the insert. Absent or
  // blank ⇒ NULL, never '': "the rail gave no reference" is a fact and must not be laundered into
  // an empty string that reads like a recorded one.
  settlementRef?: string,
): Promise<'PROMOTED' | 'NOT_FOUND' | 'ERROR'> {
  if (!nonce) return 'NOT_FOUND';
  try {
    ensureProcessedX402PaymentsSchema();
    const ref = typeof settlementRef === 'string' && settlementRef.trim() !== '' ? settlementRef : null;
    const rows = await dbQuery<{ nonce: string }>(
      `UPDATE processed_x402_payments SET settlement_state = ?, settlement_ref = ?
        WHERE nonce = ? AND payer_wallet = ? AND settlement_state IN (${PROMOTABLE_FROM.map(() => '?').join(', ')})
        RETURNING nonce`,
      [outcome, ref, nonce, payerWallet, ...PROMOTABLE_FROM],
    );
    if (rows.length > 0) {
      console.log(`[x402-idempotency] settlement promoted → ${outcome} (nonce=${nonce})`);
      return 'PROMOTED';
    }
    // Already promoted, or no matching claim. Both are benign and neither is an error: a repeated
    // settle callback is idempotent by the WHERE clause above.
    return 'NOT_FOUND';
  } catch (err) {
    console.error(
      `[x402-idempotency] recordSettlementOutcome DB error for nonce=${nonce} — row stays ${CLAIM_INITIAL_SETTLEMENT_STATE}:`,
      err instanceof Error ? err.message : err,
    );
    return 'ERROR';
  }
}

/** What one payment on a rail tells the ledger. */
export interface RailPayment {
  nonce: string;
  /** `extractPayerWallet(payload)`; '' when the rail named no payer. */
  payerWallet: string;
  /** The `HTTP_TOOLS` name every rail stores, or `TOOL_UNATTRIBUTED`. */
  tool: string;
  /** Atomic units. */
  amount: string;
  rail: string;
  /** SETTLED / OPERATOR: money moved. CLAIMED_PENDING: the rail has not confirmed it yet. */
  state: 'SETTLED' | 'OPERATOR' | 'CLAIMED_PENDING';
  /** The rail's own reference for the settlement. Blank ⇒ NULL, as in `recordSettlementOutcome`. */
  settlementRef?: string;
  /** When it was paid. Absent ⇒ now. */
  paidAt?: Date;
}

/**
 * RECORD A PAYMENT A RAIL REPORTS — for every rail that takes no claim before it serves.
 * (OPS-A2MCP-SETTLEMENT-RECORDING-W1)
 *
 * Base and Circle claim the nonce first (`tryClaimPayment`) and promote the claim when it settles. On
 * okx.ai OKX's facilitator arbitrates the authorization, so there is nothing to claim: the row is
 * written once, from the settle answer. A new rail needs one allowlist row above and a call to this.
 *
 * NEVER DOUBLES, NEVER DEMOTES. The insert conflicts on the same `(payer_wallet, nonce)` key as a claim.
 * When the row is already there, money that moved promotes it through `recordSettlementOutcome`, which
 * keeps its one-way rule; an unconfirmed report leaves it alone.
 *
 * REJECTS WHEN THE DATABASE FAILS, unlike the functions around it: the caller owns the failure line, and
 * must not let this call delay or fail a paid answer.
 */
export async function recordRailPayment(p: RailPayment): Promise<'INSERTED' | 'PROMOTED' | 'UNCHANGED'> {
  if (!p.nonce) throw new Error('a payment without a nonce has no ledger key');
  ensureProcessedX402PaymentsSchema();
  const isPg = !!process.env.DATABASE_URL;
  const columns = '(nonce, tool, amount, payer_wallet, settlement_state, rail, settlement_ref, created_at)';
  const sql = isPg
    ? `INSERT INTO processed_x402_payments ${columns}
       VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?::timestamptz, now()))
       ON CONFLICT (payer_wallet, nonce) DO NOTHING
       RETURNING nonce`
    : `INSERT OR IGNORE INTO processed_x402_payments ${columns}
       VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))
       RETURNING nonce`;
  const iso = p.paidAt?.toISOString() ?? null;
  const inserted = await dbQuery<{ nonce: string }>(sql, [
    p.nonce, p.tool, p.amount, p.payerWallet, p.state, p.rail,
    p.settlementRef?.trim() ? p.settlementRef : null,
    // SQLite compares these as text, so a given time is stored in its column default's own format.
    isPg ? iso : iso && iso.slice(0, 19).replace('T', ' '),
  ]);
  if (inserted.length > 0) return 'INSERTED';
  if (p.state === 'CLAIMED_PENDING') return 'UNCHANGED';
  const outcome = await recordSettlementOutcome(p.nonce, p.payerWallet, p.state, p.settlementRef);
  if (outcome === 'ERROR') throw new Error(`the row exists and its promotion to ${p.state} failed`);
  return outcome === 'PROMOTED' ? 'PROMOTED' : 'UNCHANGED';
}

/**
 * UNSERVED — a claimed payment whose call we did not serve. (DECISION-CALL-V1-W3)
 *
 * The rule on every rail: only a SERVED call settles (HOLD is served). A refusal or a throw after the
 * claim never settles, so the row would sit at `CLAIMED_PENDING` forever. That is the state revenue
 * meter (c) counts as money owed and the reconciler scans on chain, so an honest refusal would page as
 * lost revenue. This moves the row to `CLAIMED_UNSERVED`, a state neither of them reads, and nobody is
 * charged: the buyer's authorization is never submitted.
 *
 * FROM `CLAIMED_PENDING` ONLY. A row the rail already promoted (SETTLED / OPERATOR), or that the
 * reconciler already judged (CLAIMED_EXPIRED), is never rewritten. The key is derived exactly as the
 * claim derived it — see `recordSettlementOutcome` above.
 *
 * NEVER THROWS. It runs after the response is already sent; a DB fault degrades to a log line and the
 * row stays `CLAIMED_PENDING`.
 */
export async function recordUnservedClaim(
  nonce: string,
  payerWallet: string,
): Promise<'MARKED' | 'NOT_FOUND' | 'ERROR'> {
  if (!nonce) return 'NOT_FOUND';
  try {
    ensureProcessedX402PaymentsSchema();
    const rows = await dbQuery<{ nonce: string }>(
      `UPDATE processed_x402_payments SET settlement_state = ?
        WHERE nonce = ? AND payer_wallet = ? AND settlement_state = ?
        RETURNING nonce`,
      ['CLAIMED_UNSERVED', nonce, payerWallet, UNSERVED_FROM],
    );
    return rows.length > 0 ? 'MARKED' : 'NOT_FOUND';
  } catch (err) {
    console.error(
      `[x402-idempotency] recordUnservedClaim DB error — row stays ${UNSERVED_FROM}:`,
      err instanceof Error ? err.message : err,
    );
    return 'ERROR';
  }
}

/** Count of claimed payments (test/observability). */
export async function getClaimedPaymentCount(): Promise<number> {
  ensureProcessedX402PaymentsSchema();
  const rows = await dbQuery<{ count: string }>(
    'SELECT COUNT(*) as count FROM processed_x402_payments',
    [],
  );
  return rows.length > 0 ? Number(rows[0].count) : 0;
}

/**
 * Extract the single-use idempotency key (ERC-3009 authorization nonce) from a
 * verified x402 payment payload (the parsed X-PAYMENT envelope stored as
 * `pendingSettlement.paymentPayload`).
 *
 * x402 v2 EIP-3009 shape (cf. @x402/evm ExactEIP3009Payload):
 *   { x402Version, accepted, payload: { signature, authorization: { ..., nonce } } }
 * Permit2 shape nests under `payload.permit2Authorization.nonce`. We read the
 * EIP-3009 path first (the configured USDC/exact scheme), then Permit2, then a
 * couple of defensive fallbacks. Returns `undefined` if no nonce is present
 * (caller fails safe).
 */
export function extractPaymentNonce(paymentPayload: unknown): string | undefined {
  if (!paymentPayload || typeof paymentPayload !== 'object') return undefined;
  const p = paymentPayload as {
    payload?: {
      authorization?: { nonce?: unknown };
      permit2Authorization?: { nonce?: unknown };
    };
    authorization?: { nonce?: unknown };
    nonce?: unknown;
  };
  const candidates = [
    p.payload?.authorization?.nonce,        // EIP-3009 (USDC transferWithAuthorization)
    p.payload?.permit2Authorization?.nonce, // Permit2 flow
    p.authorization?.nonce,                 // defensive: un-nested authorization
    p.nonce,                                // defensive: top-level nonce
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.length > 0) return c;
  }
  return undefined;
}

/** A valid EVM address literal (0x + 40 hex). */
const EVM_ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/**
 * Extract the PAYER WALLET (ERC-3009 `from`) from a verified x402 payment payload
 * (OPS-X402-WALLET-ATTRIBUTION-W1). The buyer signs
 * `transferWithAuthorization(from, to, value, …)`, so the payer's wallet is the SIBLING of the
 * `nonce` we already read (`payload.authorization.from`). Returns the address LOWERCASED
 * (Q4: `0xAbc` and `0xabc` are the same wallet — never double-count on GROUP BY), or
 * `undefined` when absent/malformed (fail-open — the caller writes NULL, never blocks a
 * settle). INTERNAL-ONLY: this address is a distinct-count key + a truncated operator display;
 * it is NEVER surfaced in public copy or a public endpoint.
 */
export function extractPayerWallet(paymentPayload: unknown): string | undefined {
  if (!paymentPayload || typeof paymentPayload !== 'object') return undefined;
  const p = paymentPayload as {
    payload?: {
      authorization?: { from?: unknown };
      permit2Authorization?: { from?: unknown };
    };
    authorization?: { from?: unknown };
    from?: unknown;
  };
  const candidates = [
    p.payload?.authorization?.from,        // EIP-3009 (USDC transferWithAuthorization) — the prod rail
    p.payload?.permit2Authorization?.from, // Permit2 flow (defensive)
    p.authorization?.from,                 // defensive: un-nested authorization
    p.from,                                // defensive: top-level
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && EVM_ADDRESS_RE.test(c)) return c.toLowerCase();
  }
  return undefined;
}
