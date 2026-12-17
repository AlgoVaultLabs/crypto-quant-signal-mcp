-- 063_aoe_loop_records.sql — AOE-LIVE-LOOP-W1 (ARC-AOE-AUTOTUNE T10).
--
-- The weekly loop's ledger: what each round of the condition gate decided, and what the cycle around it found. One
-- table, INSERT ONLY, beside 060 and 062 (no object of theirs is altered or dropped):
--
--   aoe_loop_records  one row per record of a round, in the order the round wrote them (seq 0, 1, …). `source` says whose
--                     record it is: `gate` rows are the condition gate's own ledger (src/scripts/expectancy/gate/
--                     gate-round.ts: the decisions and CELL records, then ROUND), which the next round reads back;
--                     the one `loop` row of a round is its CYCLE record (src/scripts/expectancy/loop/loop-spec.ts).
--                     `record` is that record's exact JSON text. `gate` is the registration's sha, so a new registration
--                     starts a ledger of its own.
--
-- Producer and only reader: src/scripts/expectancy/loop/loop-run.ts (loop-db.ts). No public surface reads it.
--
-- ALL OR NOTHING: a cycle is one INSERT of every row with no ON CONFLICT, so the primary key makes a second writer of a
-- round fail as a whole, and a crash leaves no part of one.
--
-- INSERT ONLY, enforced here and not only in the code: a row trigger refuses UPDATE and DELETE and a statement trigger
-- refuses TRUNCATE.
--
-- PRE-APPLIED on signal-1 BEFORE the code lands. The OWNER is stated below (035's measured failure); aoe_readonly reads
-- through the guarded GRANT after it. Every statement is idempotent (IF NOT EXISTS / CREATE OR REPLACE), so the
-- deploy's schema-as-code mirror (src/lib/performance-db.ts) is a no-op there. A new table: no code that predates it
-- reads or writes it. Rollback: migrations/063_aoe_loop_records.down.sql.
SET lock_timeout = '3s';

CREATE TABLE IF NOT EXISTS aoe_loop_records (
  gate    TEXT    NOT NULL,
  round   INTEGER NOT NULL CHECK (round >= 1),
  seq     INTEGER NOT NULL CHECK (seq >= 0),
  source  TEXT    NOT NULL CHECK (source IN ('gate', 'loop')),
  kind    TEXT    NOT NULL,
  run_id  TEXT    NOT NULL,
  time_ms BIGINT  NOT NULL,
  record  TEXT    NOT NULL,
  PRIMARY KEY (gate, round, seq)
);

CREATE OR REPLACE FUNCTION loop_records_insert_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'loop records: % is insert only (% refused)', TG_TABLE_NAME, TG_OP;
END
$$;

CREATE OR REPLACE TRIGGER aoe_loop_records_insert_only BEFORE UPDATE OR DELETE ON aoe_loop_records FOR EACH ROW EXECUTE FUNCTION loop_records_insert_only();
CREATE OR REPLACE TRIGGER aoe_loop_records_no_truncate BEFORE TRUNCATE ON aoe_loop_records FOR EACH STATEMENT EXECUTE FUNCTION loop_records_insert_only();

-- OWNERSHIP, as 060 states it: the app connects as algovault_app and an operator applies this file as the bootstrap
-- superuser, so the owner is stated, guarded on the role; the insert-only triggers bind the owner too.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'algovault_app') THEN
    EXECUTE 'ALTER TABLE aoe_loop_records OWNER TO algovault_app';
  END IF;
END
$$;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aoe_readonly') THEN
    GRANT SELECT ON aoe_loop_records TO aoe_readonly;
  END IF;
END
$$;
