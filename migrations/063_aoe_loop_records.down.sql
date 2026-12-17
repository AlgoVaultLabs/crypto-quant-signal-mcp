-- 063_aoe_loop_records.down.sql — rollback of 063 (AOE-LIVE-LOOP-W1). Drops only 063's own objects; 060 and 062 are
-- untouched. It takes every recorded round with it, so on signal_performance it runs only while the table is empty.
DROP TABLE IF EXISTS aoe_loop_records;
DROP FUNCTION IF EXISTS loop_records_insert_only();
