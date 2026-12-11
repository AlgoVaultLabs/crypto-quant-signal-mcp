-- 062_aoe_condition_nightly.down.sql — rollback of 062 (AOE-CONDITION-NIGHTLY-W1). Drops only 062's own objects; 060 is
-- untouched. The nightly scorer then has nothing stored and recomputes its first night from the archive.
DROP TABLE IF EXISTS aoe_condition_records;
DROP TABLE IF EXISTS aoe_condition_facts;
DROP FUNCTION IF EXISTS condition_nightly_insert_only();
