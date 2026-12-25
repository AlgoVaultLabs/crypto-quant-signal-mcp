/**
 * X402-02 (MED) regression — bounded single-use payment claim.
 * (SECURITY-FIX-X402-WEBHOOK-W1, Stream A)
 *
 * Drives the real store (src/lib/x402-idempotency-store.ts) against the SQLite
 * backend (no DATABASE_URL → ~/.crypto-quant-signal/performance.db under a temp
 * HOME). Encodes the finding: the SAME nonce replayed must be claimed exactly
 * once. Includes a CONCURRENT race (N parallel claims of one nonce → exactly one
 * winner) — the property a SELECT-then-INSERT store would fail — and the
 * fail-safe-on-empty-nonce path. Also unit-tests `extractPaymentNonce` over the
 * x402 v2 EIP-3009 / Permit2 payload shapes.
 */
// FLIPPED by OPS-ZERO-VS-UNKNOWN-W3: tryClaimPayment returns a three-state ClaimOutcome, not a
// boolean. A boolean could not distinguish "already claimed" (settled fact) from a DB fault
// (no knowledge), which is what reported the 25-hour outage as an ordinary replay. The
// exemption and its test are a pair: leaving these asserting booleans would keep the suite
// pinning the defect.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const ORIG = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, DATABASE_URL: process.env.DATABASE_URL };
let tempHome = '';

type Store = typeof import('../src/lib/x402-idempotency-store.js');
let store: Store;

beforeEach(async () => {
  delete process.env.DATABASE_URL; // SQLite path
  tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cqs-x402idem-'));
  process.env.HOME = tempHome;
  process.env.USERPROFILE = tempHome;
  // Fresh module graph so the module-level `_initialized` + DB singleton reset.
  const { closeDb } = await import('../src/lib/performance-db.js');
  closeDb();
  const vitest = await import('vitest');
  vitest.vi.resetModules();
  store = await import('../src/lib/x402-idempotency-store.js');
});

afterEach(async () => {
  const { closeDb } = await import('../src/lib/performance-db.js');
  closeDb();
  for (const [k, v] of Object.entries(ORIG)) {
    if (v === undefined) delete (process.env as Record<string, string | undefined>)[k];
    else (process.env as Record<string, string | undefined>)[k] = v;
  }
  try { fs.rmSync(tempHome, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe('tryClaimPayment — first-use accepts, replay rejects', () => {
  it('first claim of a nonce → true; immediate replay of the same nonce → false', async () => {
    const nonce = '0xdeadbeefcafef00d000000000000000000000000000000000000000000000001';
    expect(await store.tryClaimPayment(nonce, 'get_trade_signal', '20000')).toBe('CLAIMED');
    expect(await store.tryClaimPayment(nonce, 'get_trade_signal', '20000')).toBe('ALREADY_CLAIMED');
    // A different nonce is independent.
    const other = '0xfeedface00000000000000000000000000000000000000000000000000000002';
    expect(await store.tryClaimPayment(other, 'scan_funding_arb', '10000')).toBe('CLAIMED');
    expect(await store.getClaimedPaymentCount()).toBe(2);
  });

  it('CONCURRENT: N parallel claims of one nonce → exactly ONE winner', async () => {
    // This is the X402-02 PoC shape (20 concurrent replays). A SELECT-then-INSERT
    // store would let several pass; the atomic INSERT...ON CONFLICT RETURNING must
    // hand out exactly one `true`.
    const nonce = '0xc0ffee00000000000000000000000000000000000000000000000000000003';
    const results = await Promise.all(
      Array.from({ length: 20 }, () => store.tryClaimPayment(nonce, 'get_trade_signal', '20000')),
    );
    const winners = results.filter((r) => r === 'CLAIMED').length;
    expect(winners).toBe(1);
    expect(await store.getClaimedPaymentCount()).toBe(1);
  });

  it('empty nonce → false (fail-safe, never serve without an idempotency key)', async () => {
    expect(await store.tryClaimPayment('', 'get_trade_signal', '20000')).toBe('ALREADY_CLAIMED');
    expect(await store.getClaimedPaymentCount()).toBe(0);
  });
});

describe('tryClaimPayment — payer_wallet capture (OPS-X402-WALLET-ATTRIBUTION-W1)', () => {
  async function payerWalletOf(nonce: string): Promise<string | null> {
    const { dbQuery } = await import('../src/lib/performance-db.js');
    const rows = await dbQuery<{ payer_wallet: string | null }>(
      'SELECT payer_wallet FROM processed_x402_payments WHERE nonce = ?',
      [nonce],
    );
    return rows.length ? rows[0].payer_wallet : null;
  }

  // FLIPPED by OPS-AUDIT-REMEDIATION-LOW-W2 (SEC-49). This test previously asserted "nonce stays
  // PK" and that a SECOND wallet replaying the same nonce was REJECTED. That was the defect: an
  // ERC-3009 nonce is unique per AUTHORIZER, so the second payer was a legitimate customer being
  // silently refused after paying on-chain. The exemption and its test are a pair — fixing the key
  // without flipping this test would have left the suite asserting the bug.
  it('stores payer_wallet on the winning claim; a SAME-payer replay is rejected and never overwrites it', async () => {
    const nonce = '0xaa11000000000000000000000000000000000000000000000000000000000001';
    const wallet = '0x76de895f0000000000000000000000000000c755';
    expect(await store.tryClaimPayment(nonce, 'get_trade_signal', '20000', wallet)).toBe('CLAIMED');
    expect(await payerWalletOf(nonce)).toBe(wallet);
    // Same payer, same nonce → still rejected, and the DO-NOTHING conflict does not overwrite.
    expect(await store.tryClaimPayment(nonce, 'get_trade_signal', '20000', wallet)).toBe('ALREADY_CLAIMED');
    expect(await payerWalletOf(nonce)).toBe(wallet);
    // DIFFERENT payer, same nonce → now settles, which is the whole point of the key change.
    expect(await store.tryClaimPayment(nonce, 'get_trade_signal', '20000', '0xdeadbeef00000000000000000000000000000000')).toBe('CLAIMED');
  });

  // FLIPPED by OPS-AUDIT-REMEDIATION-LOW-W2 (SEC-49): an omitted payer now stores '' , NOT null.
  // Under the composite key Postgres treats NULL != NULL, so a null payer would make every
  // unattributable row DISTINCT — an unattributable replay would bypass the claim and re-serve
  // for free. '' dedupes; null does not. The claim still succeeds, so it stays fail-OPEN.
  it("fail-open: omitted payer_wallet → '' column (not null), and the claim still succeeds", async () => {
    const nonce = '0xbb22000000000000000000000000000000000000000000000000000000000002';
    expect(await store.tryClaimPayment(nonce, 'scan_funding_arb', '10000')).toBe('CLAIMED'); // no wallet arg
    expect(await payerWalletOf(nonce)).toBe('');
    expect(await store.getClaimedPaymentCount()).toBe(1);
    // and it must still DEDUPE despite being unattributable
    expect(await store.tryClaimPayment(nonce, 'scan_funding_arb', '10000')).toBe('ALREADY_CLAIMED');
  });

  it('idempotency unchanged: N concurrent claims WITH a wallet → exactly one winner', async () => {
    const nonce = '0xcc33000000000000000000000000000000000000000000000000000000000003';
    const results = await Promise.all(
      Array.from({ length: 10 }, () => store.tryClaimPayment(nonce, 'get_trade_signal', '20000', '0xabc0000000000000000000000000000000000abc')),
    );
    expect(results.filter((r) => r === 'CLAIMED').length).toBe(1);
    expect(await store.getClaimedPaymentCount()).toBe(1);
  });

  it('distinct-wallet aggregation EXCLUDES operator self-settle (Q2/R4 — the exact conversion)', async () => {
    const { externalPayerSql } = await import('../src/lib/x402-operator-wallets.js');
    const { dbQuery } = await import('../src/lib/performance-db.js');
    const OP = '0x76de895fdd3f7b5814eb59ccd244b06b47d8c755'; // the operator harness buyer (excluded)
    const REAL1 = '0xAAAA000000000000000000000000000000000001'; // mixed-case → lower() normalizes
    const REAL2 = '0xbbbb000000000000000000000000000000000002';
    const n = (h: string) => (h + '0'.repeat(66)).slice(0, 66);
    // operator self-settle: 3 payments, ONE wallet; + 2 distinct real payers ×1 each
    await store.tryClaimPayment(n('0xd1'), 'get_trade_signal', '20000', OP);
    await store.tryClaimPayment(n('0xd2'), 'scan_funding_arb', '10000', OP);
    await store.tryClaimPayment(n('0xd3'), 'get_market_regime', '20000', OP);
    await store.tryClaimPayment(n('0xe1'), 'get_trade_signal', '20000', REAL1);
    await store.tryClaimPayment(n('0xe2'), 'get_trade_signal', '20000', REAL2);

    // REVENUE-METER-TRUTH-W1 CH1: use the ONE shared predicate. This assertion previously ran the
    // hand-written `payer_wallet IS NOT NULL${clause}` form, which passed the empty string — so the
    // test documented the defect as correct behaviour. Fixing the predicate without fixing the test
    // that encodes it leaves the guard half-disabled (CLAUDE.md: exemption + its test are a pair).
    const { clause, params } = externalPayerSql();
    const excluded = await dbQuery<{ c: number | string }>(
      `SELECT COUNT(DISTINCT lower(trim(payer_wallet))) AS c FROM processed_x402_payments WHERE 1=1${clause}`,
      params,
    );
    expect(Number(excluded[0].c)).toBe(2); // 2 real wallets; operator (3 payments → 1 wallet) EXCLUDED

    const all = await dbQuery<{ c: number | string }>(
      `SELECT COUNT(DISTINCT lower(payer_wallet)) AS c FROM processed_x402_payments WHERE payer_wallet IS NOT NULL`,
      [],
    );
    expect(Number(all[0].c)).toBe(3); // without exclusion: 2 real + operator = 3 (the mirage)
    expect(await store.getClaimedPaymentCount()).toBe(5); // 5 payment EVENTS regardless
  });
});

describe('extractPaymentNonce — x402 v2 payload shapes', () => {
  it('EIP-3009: nonce at payload.authorization.nonce', () => {
    const payload = {
      x402Version: 2,
      accepted: {},
      payload: {
        signature: '0xsig',
        authorization: {
          from: '0xfrom', to: '0xto', value: '20000',
          validAfter: '0', validBefore: '9999999999',
          nonce: '0xabc123',
        },
      },
    };
    expect(store.extractPaymentNonce(payload)).toBe('0xabc123');
  });

  it('Permit2: nonce at payload.permit2Authorization.nonce', () => {
    const payload = { payload: { permit2Authorization: { nonce: '0xpermit2nonce' } } };
    expect(store.extractPaymentNonce(payload)).toBe('0xpermit2nonce');
  });

  it('defensive fallbacks: un-nested authorization, then top-level nonce', () => {
    expect(store.extractPaymentNonce({ authorization: { nonce: '0xflat' } })).toBe('0xflat');
    expect(store.extractPaymentNonce({ nonce: '0xtop' })).toBe('0xtop');
  });

  it('no nonce present → undefined (caller fails safe)', () => {
    expect(store.extractPaymentNonce({})).toBeUndefined();
    expect(store.extractPaymentNonce(null)).toBeUndefined();
    expect(store.extractPaymentNonce({ payload: { authorization: {} } })).toBeUndefined();
  });
});

/**
 * REVENUE-METER-TRUTH-W4 Step 0B — the three-outcome × row-write matrix.
 *
 * Two waves evolved this function in parallel from a common `Promise<boolean>` ancestor:
 * OPS-ZERO-VS-UNKNOWN-W3 made it return three states, and REVENUE-METER-TRUTH-W2 CH3 added
 * `settlement_state` + `rail` to the row it writes. This block pins their INTERSECTION, because the
 * failure mode is silent: a refactor that wrote a row on INDETERMINATE would create a claim record
 * for a payment the system just REFUSED — a phantom of exactly the class this arc exists to retire.
 */
describe('tryClaimPayment — three outcomes × row writes (W4 Step 0B)', () => {
  const n = (h: string) => (h + '0'.repeat(66)).slice(0, 66);
  const WALLET = '0xaaa0000000000000000000000000000000000aaa';

  it('CLAIMED writes exactly one row, CLAIMED_PENDING, with the declared rail', async () => {
    const { dbQuery } = await import('../src/lib/performance-db.js');
    const { RAIL_BASE_USDC } = await import('../src/lib/x402-idempotency-store.js');
    expect(await store.tryClaimPayment(n('0xc1'), 'get_trade_signal', '20000', WALLET, RAIL_BASE_USDC)).toBe('CLAIMED');
    const rows = await dbQuery<{ settlement_state: string; rail: string }>(
      'SELECT settlement_state, rail FROM processed_x402_payments WHERE nonce = ?', [n('0xc1')],
    );
    expect(rows).toHaveLength(1);
    // A claim is unverified at insert. If this ever reads SETTLED here, the meter is lying again
    // in the original direction — booking revenue nothing has checked.
    //
    // OPS-X402-SETTLEMENT-BACKFILL-W1 changed the expected token from `CLAIMED_UNSETTLED` to
    // `CLAIMED_PENDING`, deliberately. The old value doubled as the on-chain classifier's verdict
    // for "we looked and the money never moved", so an insert was asserting a finding nothing had
    // made — which is what left 15 established negatives and 2 never-examined rows
    // indistinguishable. The insert must NOT be able to write the established negative.
    expect(rows[0].settlement_state).toBe('CLAIMED_PENDING');
    expect(rows[0].settlement_state).not.toBe('CLAIMED_UNSETTLED');
    expect(rows[0].rail).toBe('base-usdc');
  });

  it('a caller that declares no rail gets `unknown`, never a guessed default', async () => {
    const { dbQuery } = await import('../src/lib/performance-db.js');
    expect(await store.tryClaimPayment(n('0xc2'), 'get_market_regime', '20000', WALLET)).toBe('CLAIMED');
    const rows = await dbQuery<{ rail: string }>('SELECT rail FROM processed_x402_payments WHERE nonce = ?', [n('0xc2')]);
    expect(rows[0].rail).toBe('unknown');
  });

  it('ALREADY_CLAIMED (replay) writes no new row AND must not un-settle the existing one', async () => {
    const { dbQuery, dbRun } = await import('../src/lib/performance-db.js');
    const { RAIL_BASE_USDC } = await import('../src/lib/x402-idempotency-store.js');
    expect(await store.tryClaimPayment(n('0xc3'), 'get_trade_signal', '20000', WALLET, RAIL_BASE_USDC)).toBe('CLAIMED');

    // Simulate the on-chain scan promoting this row — the ONLY forward path out of CLAIMED_UNSETTLED.
    // `dbRun` (variadic params), NOT `dbQuery`: dbQuery goes through better-sqlite3's `.all()`, which
    // rejects a non-returning statement with "This statement does not return data. Use run() instead".
    dbRun('UPDATE processed_x402_payments SET settlement_state = ? WHERE nonce = ? AND payer_wallet = ?',
      'SETTLED', n('0xc3'), WALLET);

    expect(await store.tryClaimPayment(n('0xc3'), 'get_trade_signal', '20000', WALLET, RAIL_BASE_USDC)).toBe('ALREADY_CLAIMED');

    const rows = await dbQuery<{ settlement_state: string }>(
      'SELECT settlement_state FROM processed_x402_payments WHERE nonce = ?', [n('0xc3')],
    );
    expect(rows).toHaveLength(1);                       // no duplicate row
    // THE LOAD-BEARING ASSERTION. The clause is ON CONFLICT DO NOTHING. Were it ever DO UPDATE,
    // every replay would silently reset settled revenue back to CLAIMED_UNSETTLED — un-settling
    // money that genuinely moved, and doing it invisibly. This is what makes promotion durable.
    expect(rows[0].settlement_state).toBe('SETTLED');
    expect(await store.getClaimedPaymentCount()).toBe(1);
  });

  it('ALREADY_CLAIMED (empty nonce) touches the DB at all — no row, no table access', async () => {
    const { dbQuery } = await import('../src/lib/performance-db.js');
    expect(await store.tryClaimPayment('', 'get_trade_signal', '20000', WALLET)).toBe('ALREADY_CLAIMED');
    // The empty-nonce guard returns BEFORE ensureProcessedX402PaymentsSchema(), so nothing was written.
    await store.tryClaimPayment(n('0xc4'), 'get_trade_signal', '20000', WALLET); // force schema init to query
    const rows = await dbQuery<{ c: number | string }>('SELECT COUNT(*) AS c FROM processed_x402_payments', []);
    expect(Number(rows[0].c)).toBe(1); // only the 0xc4 row — the empty-nonce call wrote nothing
  });

  it('INDETERMINATE writes NO row — a refused payment must leave no claim record', async () => {
    const { dbExec, dbQuery } = await import('../src/lib/performance-db.js');
    // Initialise the schema, then remove the table underneath the store. `_initialized` is latched,
    // so ensureProcessedX402PaymentsSchema() is a no-op and the INSERT itself throws — which is the
    // real production shape (the store reachable, the table/DB not).
    expect(await store.tryClaimPayment(n('0xd1'), 'get_trade_signal', '20000', WALLET)).toBe('CLAIMED');
    dbExec('DROP TABLE processed_x402_payments');

    expect(await store.tryClaimPayment(n('0xd2'), 'get_trade_signal', '20000', WALLET)).toBe('INDETERMINATE');

    // Recreate an empty table and prove the refused claim left nothing behind.
    dbExec(`CREATE TABLE processed_x402_payments (
      nonce TEXT NOT NULL, tool TEXT, amount TEXT,
      payer_wallet TEXT NOT NULL DEFAULT '',
      settlement_state TEXT NOT NULL DEFAULT 'CLAIMED_UNSETTLED',
      rail TEXT NOT NULL DEFAULT 'unknown',
      created_at TIMESTAMP DEFAULT (datetime('now')),
      PRIMARY KEY (payer_wallet, nonce));`);
    const rows = await dbQuery<{ c: number | string }>(
      'SELECT COUNT(*) AS c FROM processed_x402_payments WHERE nonce = ?', [n('0xd2')],
    );
    expect(Number(rows[0].c)).toBe(0);
  });
});

/**
 * OPS-X402-SETTLEMENT-RECONCILER-W1 — `CLAIMED_EXPIRED` is terminal for the METER, never for
 * the MONEY.
 *
 * `ops/monitoring/x402-settlement-reconciler.py` writes `CLAIMED_EXPIRED` after reading on chain
 * that an aged authorization was never consumed. That is a correct call at that moment — but it
 * is a judgement about the WORLD, not a fact about our money. If a settlement genuinely lands
 * afterwards, the callback carries the rail's own transaction reference and MUST still be
 * recorded; refusing it would let a monitoring job's inference outrank the rail's own receipt.
 *
 * The invariant that does matter is the opposite one, and it is asserted here too: SETTLED and
 * OPERATOR are absent from the promotable set, so money that moved can never be un-recorded by a
 * late or duplicated callback.
 */
describe('🛑 settlement promotion — which FROM states are legal', () => {
  const NONCE = '0xabc0000000000000000000000000000000000000000000000000000000000abc';
  const PAYER = '0x7da6de194fed97fb745137faddde5699afe37a45';

  const stateOf = async (nonce: string): Promise<string | undefined> => {
    const { dbQuery } = await import('../src/lib/performance-db.js');
    const rows = await dbQuery<{ settlement_state: string }>(
      'SELECT settlement_state FROM processed_x402_payments WHERE nonce = ?', [nonce]);
    return rows[0]?.settlement_state;
  };
  const setState = async (nonce: string, s: string): Promise<void> => {
    const { dbExec } = await import('../src/lib/performance-db.js');
    dbExec(`UPDATE processed_x402_payments SET settlement_state = '${s}' WHERE nonce = '${nonce}'`);
  };

  it('CLAIMED_PENDING → SETTLED, with the rail reference recorded (the incumbent path)', async () => {
    expect(await store.tryClaimPayment(NONCE, 'get_trade_signal', '20000', PAYER)).toBe('CLAIMED');
    expect(await stateOf(NONCE)).toBe('CLAIMED_PENDING');
    expect(await store.recordSettlementOutcome(NONCE, PAYER, 'SETTLED', '0xdeadbeef')).toBe('PROMOTED');
    expect(await stateOf(NONCE)).toBe('SETTLED');
  });

  it('🛑 CLAIMED_EXPIRED → SETTLED still promotes — the rail outranks the reconciler', async () => {
    expect(await store.tryClaimPayment(NONCE, 'get_trade_signal', '20000', PAYER)).toBe('CLAIMED');
    await setState(NONCE, 'CLAIMED_EXPIRED');           // as the reconciler would have written it
    expect(await store.recordSettlementOutcome(NONCE, PAYER, 'SETTLED', '0xfeedface')).toBe('PROMOTED');
    expect(await stateOf(NONCE)).toBe('SETTLED');
  });

  it('🛑 SETTLED is NEVER re-promoted — money that moved cannot be un-recorded', async () => {
    expect(await store.tryClaimPayment(NONCE, 'get_trade_signal', '20000', PAYER)).toBe('CLAIMED');
    expect(await store.recordSettlementOutcome(NONCE, PAYER, 'SETTLED', '0xaaa')).toBe('PROMOTED');
    // A late/duplicated callback, even one claiming a different outcome.
    expect(await store.recordSettlementOutcome(NONCE, PAYER, 'OPERATOR', '0xbbb')).toBe('NOT_FOUND');
    expect(await stateOf(NONCE)).toBe('SETTLED');
  });

  it('🛑 OPERATOR is never re-promoted either', async () => {
    expect(await store.tryClaimPayment(NONCE, 'get_trade_signal', '20000', PAYER)).toBe('CLAIMED');
    await setState(NONCE, 'OPERATOR');
    expect(await store.recordSettlementOutcome(NONCE, PAYER, 'SETTLED', '0xccc')).toBe('NOT_FOUND');
    expect(await stateOf(NONCE)).toBe('OPERATOR');
  });

  it('a wrong payer key promotes nothing — the row is untouched', async () => {
    expect(await store.tryClaimPayment(NONCE, 'get_trade_signal', '20000', PAYER)).toBe('CLAIMED');
    expect(await store.recordSettlementOutcome(NONCE, '0x0000000000000000000000000000000000000001', 'SETTLED', '0xddd'))
      .toBe('NOT_FOUND');
    expect(await stateOf(NONCE)).toBe('CLAIMED_PENDING');
  });

  it('a blank rail reference is stored as NULL, never as an empty string', async () => {
    expect(await store.tryClaimPayment(NONCE, 'get_trade_signal', '20000', PAYER)).toBe('CLAIMED');
    expect(await store.recordSettlementOutcome(NONCE, PAYER, 'SETTLED', '   ')).toBe('PROMOTED');
    const { dbQuery } = await import('../src/lib/performance-db.js');
    const rows = await dbQuery<{ settlement_ref: string | null }>(
      'SELECT settlement_ref FROM processed_x402_payments WHERE nonce = ?', [NONCE]);
    expect(rows[0]?.settlement_ref).toBeNull();
  });
});

/**
 * OPS-A2MCP-OKX-TEST-CALLS-W1 — a row that says money moved names the transaction that moved it.
 *
 * Five rows once said SETTLED and named none, because OKX's own test calls came back as successes. The store used to
 * take them; now the caller has to say what it can prove, or say CLAIMED_PENDING.
 */
describe('recordRailPayment — SETTLED and OPERATOR need the rail\'s own reference', () => {
  const PAYMENT = {
    nonce: `0x${'e1'.repeat(32)}`, payerWallet: `0x${'a1'.repeat(20)}`,
    tool: 'scan_funding_arb', amount: '10000', rail: 'xlayer-usdt0',
  };
  const TX = `0x${'c4'.repeat(32)}`;
  const record = (more: Record<string, unknown>) => store.recordRailPayment({ ...PAYMENT, ...more } as never);
  /** Rows as they are, or nothing at all: the store creates its table with its first statement. */
  const table = async (): Promise<unknown[] | 'no table'> => {
    const { dbQuery } = await import('../src/lib/performance-db.js');
    const [found] = await dbQuery("SELECT name FROM sqlite_master WHERE name = 'processed_x402_payments'", []);
    return found ? dbQuery('SELECT * FROM processed_x402_payments', []) : 'no table';
  };
  const UNNAMED: Array<[string, Record<string, unknown>]> = [
    ['a missing', {}], ['an empty', { settlementRef: '' }], ['a blank', { settlementRef: ' \n\t' }], ['a null', { settlementRef: null }],
  ];
  const REFUSED = (['SETTLED', 'OPERATOR'] as const).flatMap((state) => UNNAMED.map(([what, ref]) => [state, what, ref] as const));

  it.each(REFUSED)('%s with %s reference: refused before any SQL, and a claim of that payment stays as it was', async (state, _what, ref) => {
    // The whole message: the rail and the state, and nothing about who paid or for what.
    const refusal = new Error(`a ${state} payment on xlayer-usdt0 names no transaction`);
    await expect(record({ state, ...ref })).rejects.toEqual(refusal);
    expect(await table()).toBe('no table');

    expect(await record({ state: 'CLAIMED_PENDING' })).toBe('INSERTED');
    const claimed = await table();
    expect(claimed).toMatchObject([{ settlement_state: 'CLAIMED_PENDING', settlement_ref: null }]);
    await expect(record({ state, ...ref })).rejects.toEqual(refusal);
    expect(await table()).toEqual(claimed);

    // The same payment with its reference is one.
    expect(await record({ state, settlementRef: TX })).toBe('PROMOTED');
    expect(await table()).toMatchObject([{ settlement_state: state, settlement_ref: TX }]);
  });
});
