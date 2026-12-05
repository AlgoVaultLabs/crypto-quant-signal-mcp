-- 060_aoe_condition_registry.sql — AOE-CONDITION-REGISTRY-W1 (ARC-AOE-AUTOTUNE T6).
--
-- The condition registry and everything its one scorer reads, kept forever. Three tables, INSERT ONLY:
--
--   aoe_conditions        one row per condition: a cell scope (venue, timeframe, served side) and five dials (side
--                         rule, bracket = shape @ hold, regime filter, confidence floor). condition_id = sha256 of the
--                         canonical dial JSON + registry_version (src/scripts/expectancy/registry/registry-spec.ts), so
--                         equal tuples share one row. origin 'incumbent' (the served rule of a cell, seeded from code)
--                         or 'challenger' (T8), which names its parent.
--   aoe_condition_trades  every would-be trade and every random-arm trade the scorer simulated, keyed (condition_id,
--                         arm, call_key): arm 0 keyed by the signal id, arm 1 by era|stratum#draw. Net R from the path
--                         only; no stored outcome of `signals` is ever read.
--   aoe_condition_scores  one score row per (condition_id, run_id): READ, UNDERPOWERED, SEALED or INDETERMINATE, the
--                         window's era, n / n_eff / days, E and E_random with one-sided bounds, ΔE with its bounds, the
--                         longest losing streak and the deepest drawdown in R, the power multiple, the pending and
--                         dropped calls, the cost basis (T4's spread caveat).
--
-- Producer: the live nightly (condition-scorer.ts, from CH4). Consumers: T7 (the gate reads score rows), T8 (inserts
-- challengers). No public surface reads them.
--
-- INSERT ONLY, enforced here and not only in the code: a row trigger refuses UPDATE and DELETE and a statement
-- trigger refuses TRUNCATE on every table. Reruns are idempotent through INSERT … ON CONFLICT DO NOTHING.
--
-- PRE-APPLIED on signal-1 BEFORE the code lands. The OWNER is stated below, not inherited from whoever applies the
-- file (035's measured failure); aoe_readonly reads through the guarded GRANT after it (a database without either role
-- applies this file cleanly). Every statement is idempotent (IF NOT EXISTS / CREATE OR REPLACE), so the deploy's schema-as-code mirror
-- (src/lib/performance-db.ts) is a no-op there. Three new tables: no code that predates them reads or writes them.
-- Rollback: migrations/060_aoe_condition_registry.down.sql.
SET lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS aoe_conditions (
  condition_id     TEXT PRIMARY KEY,
  registry_version TEXT NOT NULL,
  dials            TEXT NOT NULL,
  venue            TEXT NOT NULL,
  timeframe        TEXT NOT NULL,
  served_side      TEXT NOT NULL CHECK (served_side IN ('long', 'short')),
  side_rule        TEXT NOT NULL CHECK (side_rule IN ('follow', 'fade')),
  bracket          TEXT NOT NULL,
  regime_filter    TEXT NOT NULL,
  confidence_floor INTEGER NOT NULL,
  origin           TEXT NOT NULL CHECK (origin IN ('incumbent', 'challenger')),
  parent_id        TEXT NULL REFERENCES aoe_conditions (condition_id),
  first_run_id     TEXT NOT NULL,
  CHECK ((origin = 'challenger') = (parent_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS aoe_condition_trades (
  condition_id TEXT NOT NULL REFERENCES aoe_conditions (condition_id),
  arm          SMALLINT NOT NULL CHECK (arm IN (0, 1)),
  call_key     TEXT NOT NULL,
  era          TEXT NOT NULL,
  run_id       TEXT NOT NULL,
  coin         TEXT NOT NULL,
  entry_ms     BIGINT NOT NULL,
  exit_ms      BIGINT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('target', 'stop', 'timeout', 'both')),
  stop_pct     DOUBLE PRECISION NOT NULL,
  mark_pct     DOUBLE PRECISION NULL,
  funding_pct  DOUBLE PRECISION NOT NULL,
  net_r        DOUBLE PRECISION NULL,
  PRIMARY KEY (condition_id, arm, call_key)
);

CREATE TABLE IF NOT EXISTS aoe_condition_scores (
  condition_id      TEXT NOT NULL REFERENCES aoe_conditions (condition_id),
  run_id            TEXT NOT NULL,
  scored_at_ms      BIGINT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('READ', 'UNDERPOWERED', 'SEALED', 'INDETERMINATE')),
  verdict           TEXT NULL,
  reason            TEXT NOT NULL,
  era               TEXT NULL,
  n                 INTEGER NULL,
  n_eff             DOUBLE PRECISION NULL,
  days              INTEGER NULL,
  e                 DOUBLE PRECISION NULL,
  lb_e              DOUBLE PRECISION NULL,
  ub_e              DOUBLE PRECISION NULL,
  e_random          DOUBLE PRECISION NULL,
  delta_e           DOUBLE PRECISION NULL,
  lb_delta_e        DOUBLE PRECISION NULL,
  ub_delta_e        DOUBLE PRECISION NULL,
  max_losing_streak INTEGER NULL,
  max_drawdown_r    DOUBLE PRECISION NULL,
  power_multiple    DOUBLE PRECISION NULL,
  pending           INTEGER NOT NULL,
  sealed            TEXT NULL,
  drops             TEXT NOT NULL,
  cost_basis        TEXT NOT NULL,
  PRIMARY KEY (condition_id, run_id)
);

CREATE OR REPLACE FUNCTION condition_registry_insert_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'condition registry: % is insert only (% refused)', TG_TABLE_NAME, TG_OP;
END
$$;

CREATE OR REPLACE TRIGGER aoe_conditions_insert_only BEFORE UPDATE OR DELETE ON aoe_conditions FOR EACH ROW EXECUTE FUNCTION condition_registry_insert_only();
CREATE OR REPLACE TRIGGER aoe_conditions_no_truncate BEFORE TRUNCATE ON aoe_conditions FOR EACH STATEMENT EXECUTE FUNCTION condition_registry_insert_only();
CREATE OR REPLACE TRIGGER aoe_condition_trades_insert_only BEFORE UPDATE OR DELETE ON aoe_condition_trades FOR EACH ROW EXECUTE FUNCTION condition_registry_insert_only();
CREATE OR REPLACE TRIGGER aoe_condition_trades_no_truncate BEFORE TRUNCATE ON aoe_condition_trades FOR EACH STATEMENT EXECUTE FUNCTION condition_registry_insert_only();
CREATE OR REPLACE TRIGGER aoe_condition_scores_insert_only BEFORE UPDATE OR DELETE ON aoe_condition_scores FOR EACH ROW EXECUTE FUNCTION condition_registry_insert_only();
CREATE OR REPLACE TRIGGER aoe_condition_scores_no_truncate BEFORE TRUNCATE ON aoe_condition_scores FOR EACH STATEMENT EXECUTE FUNCTION condition_registry_insert_only();

-- OWNERSHIP. The app connects as algovault_app and an operator applies this file as the bootstrap superuser, so a table
-- created that way is owned by the superuser and every INSERT the scorer makes is refused (measured with 035 on prod,
-- 2026-08-30: 14 minutes of a seam that looked deployed and wrote nothing). Stated here, guarded on the role, as 035
-- does; the insert-only triggers bind the owner too. Before the GRANT, which the owner issues.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'algovault_app') THEN
    EXECUTE 'ALTER TABLE aoe_conditions       OWNER TO algovault_app';
    EXECUTE 'ALTER TABLE aoe_condition_trades OWNER TO algovault_app';
    EXECUTE 'ALTER TABLE aoe_condition_scores OWNER TO algovault_app';
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aoe_readonly') THEN
    GRANT SELECT ON aoe_conditions, aoe_condition_trades, aoe_condition_scores TO aoe_readonly;
  END IF;
END
$$;
