-- 060_aoe_condition_registry.down.sql — rollback of 060 (AOE-CONDITION-REGISTRY-W1).
-- ⚠ DESTRUCTIVE: this DROPS the condition registry, every stored would-be and random-arm trade and every score row —
-- internal research data, never public, but the trades of a window whose archive has since changed cannot be rebuilt.
-- Never run it against production without explicit authorization; take `pg_dump -t 'aoe_condition*'` first. Revert the
-- code first: the deploy's schema-as-code mirror (src/lib/performance-db.ts) re-creates the empty tables, without the
-- insert-only triggers, on the next boot otherwise. DROP fires no row or TRUNCATE trigger.
DROP TABLE IF EXISTS aoe_condition_scores;
DROP TABLE IF EXISTS aoe_condition_trades;
DROP TABLE IF EXISTS aoe_conditions;
DROP FUNCTION IF EXISTS condition_registry_insert_only();
