-- 062_aoe_condition_nightly.sql — AOE-CONDITION-NIGHTLY-W1 (ARC-AOE-AUTOTUNE T12).
--
-- What the incremental nightly scorer stores so that no night derives anything twice. Two tables, INSERT ONLY,
-- beside 060 (no 060 object is altered or dropped):
--
--   aoe_condition_facts    one row per (venue, timeframe, traded side, hold, signal): the power gate's inputs for every
--                          bracket of that hold — its drop or its stop distance, packed (src/scripts/expectancy/
--                          registry/nightly-store.ts). No outcome. Written once the call's day plus the hold has ended
--                          inside the archive; an unpublished call never gets one (a late file can still publish it).
--   aoe_condition_records  one row per (venue, timeframe, traded side, bracket, coin, UTC day, part): the trades of the
--                          powered windows, packed — the calls' own records (keyed by signal id) and the random arm's
--                          draws [draws_from, draws_to) of that stratum's stream. Shared by every condition with that
--                          traded side and bracket. A later part only adds calls or extends the draws.
--
-- Producer: the live nightly (condition-scorer.ts → registry-nightly.ts). Consumers: the same scorer (it reads every
-- row back), T7 through registry-nightly.ts `windowOf`. No public surface reads them. Score rows stay in 060.
--
-- INSERT ONLY, enforced here and not only in the code: a row trigger refuses UPDATE and DELETE and a statement trigger
-- refuses TRUNCATE on both tables. The scorer inserts plainly: a key stored already is an error, never a skip.
--
-- PRE-APPLIED on signal-1 BEFORE the code lands. The OWNER is stated below (035's measured failure); aoe_readonly reads
-- through the guarded GRANT after it. Every statement is idempotent (IF NOT EXISTS / CREATE OR REPLACE), so the
-- deploy's schema-as-code mirror (src/lib/performance-db.ts) is a no-op there. Two new tables: no code that predates
-- them reads or writes them. Rollback: migrations/062_aoe_condition_nightly.down.sql.
SET lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS aoe_condition_facts (
  venue       TEXT    NOT NULL,
  timeframe   TEXT    NOT NULL,
  traded_side TEXT    NOT NULL,
  hold_min    INTEGER NOT NULL,
  call_id     BIGINT  NOT NULL,
  run_id      TEXT    NOT NULL,
  facts       BYTEA   NOT NULL,
  PRIMARY KEY (venue, timeframe, traded_side, hold_min, call_id)
);

CREATE TABLE IF NOT EXISTS aoe_condition_records (
  venue       TEXT    NOT NULL,
  timeframe   TEXT    NOT NULL,
  traded_side TEXT    NOT NULL,
  bracket     TEXT    NOT NULL,
  coin        TEXT    NOT NULL,
  day_ms      BIGINT  NOT NULL,
  part        INTEGER NOT NULL,
  run_id      TEXT    NOT NULL,
  call_ids    BYTEA   NOT NULL,
  calls       BYTEA   NOT NULL,
  draws_from  INTEGER NOT NULL,
  draws_to    INTEGER NOT NULL,
  draws       BYTEA   NOT NULL,
  PRIMARY KEY (venue, timeframe, traded_side, bracket, coin, day_ms, part)
);

CREATE OR REPLACE FUNCTION condition_nightly_insert_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'condition nightly: % is insert only (% refused)', TG_TABLE_NAME, TG_OP;
END
$$;

CREATE OR REPLACE TRIGGER aoe_condition_facts_insert_only BEFORE UPDATE OR DELETE ON aoe_condition_facts FOR EACH ROW EXECUTE FUNCTION condition_nightly_insert_only();
CREATE OR REPLACE TRIGGER aoe_condition_facts_no_truncate BEFORE TRUNCATE ON aoe_condition_facts FOR EACH STATEMENT EXECUTE FUNCTION condition_nightly_insert_only();
CREATE OR REPLACE TRIGGER aoe_condition_records_insert_only BEFORE UPDATE OR DELETE ON aoe_condition_records FOR EACH ROW EXECUTE FUNCTION condition_nightly_insert_only();
CREATE OR REPLACE TRIGGER aoe_condition_records_no_truncate BEFORE TRUNCATE ON aoe_condition_records FOR EACH STATEMENT EXECUTE FUNCTION condition_nightly_insert_only();

-- OWNERSHIP, as 060 states it: the app connects as algovault_app and an operator applies this file as the bootstrap
-- superuser, so the owner is stated, guarded on the role; the insert-only triggers bind the owner too.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'algovault_app') THEN
    EXECUTE 'ALTER TABLE aoe_condition_facts   OWNER TO algovault_app';
    EXECUTE 'ALTER TABLE aoe_condition_records OWNER TO algovault_app';
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aoe_readonly') THEN
    GRANT SELECT ON aoe_condition_facts, aoe_condition_records TO aoe_readonly;
  END IF;
END
$$;
