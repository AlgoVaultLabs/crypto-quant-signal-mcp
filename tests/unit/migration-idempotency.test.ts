/**
 * Unit tests for OPS-HOUSEKEEPING-W1 Phase B — `runPgMigrationsAsync` symmetric
 * Postgres migration idempotency check.
 *
 * The original Postgres path ran `ALTER TABLE … ADD COLUMN IF NOT EXISTS …`
 * unconditionally per migration, costing ~250-300ms per round-trip × 13
 * migrations = ~3-4s of Postgres server work on every container start (per
 * POSTGRES-MAINT-W1's pg_stat_statements top-10). The new code introspects
 * `information_schema.columns` ONCE per table, then skips ALTERs for
 * already-present columns. Symmetric to the SQLite path which already does
 * this via `PRAGMA table_info()`.
 *
 * Tests target the pure helper function with a mocked PgBackend (no live
 * database required). The SQLite path is covered indirectly by all prior
 * tests that exercise `getBackend()` at startup.
 *
 *   1. All columns present in information_schema → 0 ALTERs
 *   2. Some columns missing → ALTERs only for missing
 *   3. All columns missing (empty schema) → one ALTER per declared SIGNAL_MIGRATIONS entry
 *   4. ALTER call uses `IF NOT EXISTS` defense-in-depth
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runPgMigrationsAsync } from '../../src/lib/performance-db.js';

// SIGNAL_MIGRATIONS canonical column list (mirror from performance-db.ts).
// Test #3 asserts count matches; if SIGNAL_MIGRATIONS is extended, this
// list MUST be updated to keep the test as a drift guard. The mirror stays HAND-WRITTEN on
// purpose — deriving it from the source would make the drift it exists to catch undetectable —
// but the COUNT below now derives from the mirror, because a second bare literal is a duplicated
// fact that goes stale silently, which is exactly how this test broke.
const ALL_SIGNAL_COLS = [
  'outcome_price', 'outcome_return_pct',
  'pfe_return_pct', 'mae_return_pct', 'pfe_price', 'mae_price', 'pfe_candles', 'return_1candle',
  'exchange', 'regime',
  // SIGNAL-TREND-BLINDNESS-FIX-W1 CH2 (consumed from signal-regime-label-rule-fix-w1-v2): the rule
  // generation that produced `regime`, so an audit can partition v1 rows from v3 rows instead of
  // pooling two different engines.
  'regime_rule_version',
  // SIGNAL-TREND-MODE-ENABLE-W1 CH1: which VERDICT rule produced `signal`. Its sibling above
  // records which rule produced the LABEL; this one matters more, because a changed verdict rule
  // changes which rows EXIST (recordSignal writes non-HOLD only), not merely what one field says.
  'verdict_rule_version',
  'signal_hash', 'merkle_batch_id', 'merkle_proof',
  // FUNNEL-FIX-ATTRIBUTION-W1: agent_sessions first/last-touch source (the mock returns these
  // for every table introspect, so "all present" covers both tables).
  'first_touch_source', 'last_touch_source',
  // OPS-WEBHOOK-DELIVERY-AUTO-DISABLED-W1: webhook_subscriptions lifecycle (3rd table).
  'delivery_state', 'failure_class', 'quarantined_at', 'next_probe_at', 'last_probe_at', 'last_success_at', 'disabled_reason',
  // CONTACT-ANTISPAM-AND-REPLY-TO-W1 CH1: contact_leads quarantine lane (4th table).
  //
  // ⚠️ `quarantined_at` APPEARS TWICE IN THIS LIST, AND THAT IS CORRECT. The list mirrors
  // SIGNAL_MIGRATIONS *ENTRIES*, not distinct column names, because test 3 asserts one ALTER per
  // declared entry — and `quarantined_at` is genuinely declared on two different tables
  // (webhook_subscriptions as a BIGINT epoch, contact_leads as a timestamp). De-duplicating it
  // would make test 3 under-count by one, which is exactly the drift this guard exists to catch.
  'spam_score', 'spam_reasons', 'quarantined_at',
  // OPS-SCORER-INPUT-PERSISTENCE-W1 R1a: the scorer's inputs, declared on TWO more tables
  // (5th and 6th) — `hold_decisions` and `band_signals`.
  //
  // ⚠️ ALL THIRTEEN NAMES APPEAR TWICE, AND THAT IS CORRECT, for exactly the reason the
  // `quarantined_at` note above gives: this list mirrors SIGNAL_MIGRATIONS *ENTRIES*, not
  // distinct column names, and each of these thirteen is genuinely declared on two different
  // tables. De-duplicating them would make test 3 under-count by thirteen.
  'rsi_score', 'ema_score', 'funding_score', 'oi_score', 'volume_score', 'raw0', 'funding_delta', 'hurst_delta', 'squeeze_delta', 'raw_final', 'funding_adjust_code', 'hurst_adjust_code', 'squeeze_adjust_code',  // hold_decisions
  'rsi_score', 'ema_score', 'funding_score', 'oi_score', 'volume_score', 'raw0', 'funding_delta', 'hurst_delta', 'squeeze_delta', 'raw_final', 'funding_adjust_code', 'hurst_adjust_code', 'squeeze_adjust_code',  // band_signals
  // OPS-OUTCOME-BACKFILL-STALL-W1 A1: the producer write stamp + the durable backfill breaker,
  // all three on `signals` (no new table, so the 6-table introspect count is unchanged).
  //
  // These broke tests 1-3 on arrival, and that is this list's DESIGN rather than a defect: it is a
  // hand-maintained mirror of SIGNAL_MIGRATIONS, so it catches a silent REMOVAL at the cost of one
  // deliberate edit per legitimate ADDITION. `outcome_filled_at` is now the column
  // `outcome-backfill-freshness` is KEYED on, so a silent removal would leave that canary reading
  // something nothing writes and reporting a healthy producer forever — which is why test 2 also
  // NAMES all three positively rather than trusting a count.
  //
  // The mirror is nonetheless a duplicated fact and will go stale in some future wave that forgets
  // it. Deriving the fixture from an exported SIGNAL_MIGRATIONS (keeping an explicit
  // must-contain set for the removal case) is the generator fix, and it is deliberately NOT done
  // here — it is a change to a gate this wave does not otherwise touch. Owner:
  // `OPS-MIGRATION-FIXTURE-DERIVE-W{NEXT}`.
  'outcome_filled_at', 'outcome_attempts', 'outcome_last_attempt_at',
  // SIGNAL-VERDICT-RULE-REGISTRY-W1 CH2: the per-row rule stamp on `signals`, and the stamp + the
  // forward capture on `signal_scorer_inputs` — a 7th table. `rule_config_id` therefore APPEARS
  // TWICE, correctly, for the same entries-not-names reason as `quarantined_at` above.
  'rule_config_id',
  'rule_config_id', 'trend_decisive', 'v1_signal', 'v1_raw_final', 'verdict_m', 'verdict_f', 'verdict_h', 'rsi_value', 'rsi_score_pre', 'funding_z',  // signal_scorer_inputs
  // OPS-VENUE-MARKET-CLOSED-W2: why the last failed backfill attempt failed, on `signals` (no new table).
  // The census canary's `attempted` reads it, so a silent removal would fail its SQL — named in test 2d.
  'backfill_fail_class',
  // AOE-RAW-INPUT-CAPTURE-W1 CH1 (migrations/059): the raw decision-time inputs on all three capture
  // arms (no new table). Ten shared names on each of signal_scorer_inputs, hold_decisions and
  // band_signals, then `rsi_value` / `funding_z` / `rule_config_id` on the two siblings, which the
  // emitted arm already has from 046. Every repeat below is an ENTRY on another table, for the same
  // entries-not-names reason as `quarantined_at` above: 36 entries.
  'ema_spread_frac', 'funding_per_hour', 'oi_change_pct_contracts', 'price_change_frac', 'volume_ratio', 'hurst_value', 'squeeze_flag', 'sigma_atrp', 'candle_basis', 'raw_missing',  // signal_scorer_inputs
  'ema_spread_frac', 'funding_per_hour', 'oi_change_pct_contracts', 'price_change_frac', 'volume_ratio', 'hurst_value', 'squeeze_flag', 'sigma_atrp', 'candle_basis', 'raw_missing',  // hold_decisions
  'ema_spread_frac', 'funding_per_hour', 'oi_change_pct_contracts', 'price_change_frac', 'volume_ratio', 'hurst_value', 'squeeze_flag', 'sigma_atrp', 'candle_basis', 'raw_missing',  // band_signals
  'rsi_value', 'funding_z', 'rule_config_id',  // hold_decisions
  'rsi_value', 'funding_z', 'rule_config_id',  // band_signals
];

/** SIGNAL-VERDICT-RULE-REGISTRY-W1 — the ten capture columns, named for test 2c. */
const REGISTRY_SSI_COLS = ['rule_config_id', 'trend_decisive', 'v1_signal', 'v1_raw_final', 'verdict_m', 'verdict_f', 'verdict_h', 'rsi_value', 'rsi_score_pre', 'funding_z'];

interface MockPgBackend {
  query: ReturnType<typeof vi.fn>;
  execAsync: ReturnType<typeof vi.fn>;
}

function mockPg(presentCols: string[]): MockPgBackend {
  return {
    query: vi.fn().mockImplementation(async (sql: string, params: unknown[]) => {
      // Only used for the information_schema introspect query
      void sql;
      void params;
      return presentCols.map((c) => ({ column_name: c }));
    }),
    execAsync: vi.fn().mockResolvedValue(undefined),
  };
}

describe('OPS-HOUSEKEEPING-W1 Phase B: runPgMigrationsAsync idempotency', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  // ── Test 1: All columns present → 0 ALTERs ──
  it('all SIGNAL_MIGRATIONS columns already present → returns 0; zero ALTERs fired', async () => {
    const b = mockPg(ALL_SIGNAL_COLS);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const alterCount = await runPgMigrationsAsync(b as any);
    expect(alterCount).toBe(0);
    // Exactly one introspect query per distinct table (NOT one per ALTER).
    // 7 distinct tables: signals + agent_sessions + webhook_subscriptions + contact_leads,
    // plus hold_decisions + band_signals (OPS-SCORER-INPUT-PERSISTENCE-W1 R1a),
    // plus signal_scorer_inputs (SIGNAL-VERDICT-RULE-REGISTRY-W1 CH2).
    expect(b.query).toHaveBeenCalledTimes(7);
    expect(b.execAsync).toHaveBeenCalledTimes(0);
  });

  // ── Test 2: Some columns missing → ALTERs only for missing ──
  it('partial columns present → ALTERs fire only for missing ones', async () => {
    // Pretend 3 columns missing: pfe_return_pct, regime, merkle_proof
    const presentCols = ALL_SIGNAL_COLS.filter(
      (c) => !['pfe_return_pct', 'regime', 'merkle_proof'].includes(c),
    );
    const b = mockPg(presentCols);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const alterCount = await runPgMigrationsAsync(b as any);
    expect(alterCount).toBe(3);
    expect(b.query).toHaveBeenCalledTimes(7); // 7 distinct tables — see the note in test 1
    expect(b.execAsync).toHaveBeenCalledTimes(3);

    // Verify the ALTER calls target ONLY the missing columns
    const altered = b.execAsync.mock.calls.map((call) => call[0]);
    expect(altered.some((sql: string) => sql.includes('ADD COLUMN IF NOT EXISTS pfe_return_pct'))).toBe(true);
    expect(altered.some((sql: string) => sql.includes('ADD COLUMN IF NOT EXISTS regime'))).toBe(true);
    expect(altered.some((sql: string) => sql.includes('ADD COLUMN IF NOT EXISTS merkle_proof'))).toBe(true);
    // None of the present columns should appear in altered
    expect(altered.some((sql: string) => sql.includes('ADD COLUMN IF NOT EXISTS outcome_price'))).toBe(false);
    expect(altered.some((sql: string) => sql.includes('ADD COLUMN IF NOT EXISTS exchange'))).toBe(false);
    // OPS-OUTCOME-BACKFILL-STALL-W1 A1 — these three are PRESENT in this fixture, so they must
    // NOT be altered. Named explicitly rather than left to the count: `outcome_filled_at` is what
    // `outcome-backfill-freshness` is keyed on, and a count-only assertion cannot tell a removed
    // entry from a renamed one.
    for (const c of ['outcome_filled_at', 'outcome_attempts', 'outcome_last_attempt_at']) {
      expect(altered.some((sql: string) => sql.includes(`ADD COLUMN IF NOT EXISTS ${c}`))).toBe(false);
    }
  });

  // ── Test 2b: the three A1 columns are genuinely DECLARED, not merely counted ──
  it('OPS-OUTCOME-BACKFILL-STALL-W1 A1: the producer stamp + breaker columns are declared on `signals`', async () => {
    // The removal case the hand-maintained mirror exists for. Deleting an entry from
    // SIGNAL_MIGRATIONS would keep tests 1-3 self-consistent (the mirror would just be one
    // longer than reality and test 3 would fail on a bare count) — this one says WHICH column,
    // on WHICH table, with WHICH type, so a rename or a table move is caught by name.
    const b = mockPg([]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await runPgMigrationsAsync(b as any);
    const altered = b.execAsync.mock.calls.map((call) => call[0] as string);
    for (const c of ['outcome_filled_at', 'outcome_attempts', 'outcome_last_attempt_at']) {
      expect(altered.some((sql) => sql === `ALTER TABLE signals ADD COLUMN IF NOT EXISTS ${c} INTEGER`)).toBe(true);
      // Nullable, no DEFAULT — a NOT NULL add would rewrite a ~598k-row table on the live path,
      // and it is what makes the pre-apply-via-SSH safe.
      expect(altered.some((sql) => sql.includes(c) && /NOT NULL|DEFAULT/.test(sql))).toBe(false);
    }
  });

  // ── Test 2c: the registry's columns are genuinely DECLARED, on the right tables, nullable ──
  it('SIGNAL-VERDICT-RULE-REGISTRY-W1: rule_config_id on signals + the ten capture columns on signal_scorer_inputs, nullable, no default', async () => {
    const b = mockPg([]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await runPgMigrationsAsync(b as any);
    const altered = b.execAsync.mock.calls.map((call) => call[0] as string);
    expect(altered).toContain('ALTER TABLE signals ADD COLUMN IF NOT EXISTS rule_config_id TEXT');
    for (const c of REGISTRY_SSI_COLS) {
      expect(altered.some((sql) => sql.startsWith(`ALTER TABLE signal_scorer_inputs ADD COLUMN IF NOT EXISTS ${c} `)), c).toBe(true);
    }
    // Nullable with no DEFAULT: catalog-only on PG16, and the INSERTs of the previously deployed
    // code keep working across the pre-applied ALTER.
    // Scoped to the two tables this test names: AOE-RAW-INPUT-CAPTURE-W1 declares `rsi_value` /
    // `funding_z` / `rule_config_id` on hold_decisions and band_signals too, which a name-only
    // filter would count here.
    const registry = altered.filter((sql) =>
      /^ALTER TABLE (signals|signal_scorer_inputs) /.test(sql) && REGISTRY_SSI_COLS.some((c) => sql.includes(` ${c} `)));
    expect(registry.length).toBe(11);
    expect(registry.filter((sql) => /NOT NULL|DEFAULT/.test(sql))).toEqual([]);
  });

  // ── Test 2d: the attempt class is genuinely DECLARED on `signals`, nullable, no default ──
  it('OPS-VENUE-MARKET-CLOSED-W2: backfill_fail_class on signals, nullable TEXT, no default', async () => {
    const b = mockPg([]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await runPgMigrationsAsync(b as any);
    const altered = b.execAsync.mock.calls.map((call) => call[0] as string);
    expect(altered).toContain('ALTER TABLE signals ADD COLUMN IF NOT EXISTS backfill_fail_class TEXT');
  });

  // ── Test 3: Empty schema → all SIGNAL_MIGRATIONS run ──
  it('empty schema (no migration columns present) → every declared ALTER fires', async () => {
    const b = mockPg([]); // No migration columns in the table
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const alterCount = await runPgMigrationsAsync(b as any);
    // The expectation derives from the mirror above; there is deliberately NO literal count in
    // this comment. The previous wording claimed "22 (13 signals + 2 agent_sessions + 7
    // webhook_subscriptions)" and was already wrong before this wave touched it — signals had
    // grown to 15 and the true total was 24. A count quoted in prose is a duplicated fact that
    // goes stale in silence; point at the enumeration instead (CLAUDE.md).
    expect(alterCount).toBe(ALL_SIGNAL_COLS.length);
    expect(b.query).toHaveBeenCalledTimes(7); // 7 distinct tables — see the note in test 1
    expect(b.execAsync).toHaveBeenCalledTimes(ALL_SIGNAL_COLS.length);
  });

  // ── Test 4: ALTER calls use `IF NOT EXISTS` defense-in-depth ──
  it('ALTER calls preserve `IF NOT EXISTS` for race-condition safety', async () => {
    const b = mockPg([]); // All columns missing
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await runPgMigrationsAsync(b as any);
    // Every ALTER call must include `IF NOT EXISTS`
    const allHaveIfNotExists = b.execAsync.mock.calls.every((call) =>
      typeof call[0] === 'string' && call[0].includes('ADD COLUMN IF NOT EXISTS'),
    );
    expect(allHaveIfNotExists).toBe(true);
  });
});
