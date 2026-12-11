-- 061_request_log_principal.sql — GROWTH-METER-PRINCIPAL-W1 CH1.
--
-- WHO EACH CALL BELONGS TO. The /mcp POST layer derives ONE principal per request
-- (src/lib/caller-principal.ts: key ▸ OAuth ▸ ChatGPT subject ▸ ip) and request_log records it, so
-- the share of ChatGPT calls carrying a per-user id can be MEASURED before the meter keys on it:
--
--   principal_kind         'key' | 'oauth' | 'platform' | 'ip'
--   principal_hash         'oai-subject-v1:<16 hex>' — HMAC of _meta["openai/subject"]; platform only
--   platform_session_hash  'oai-session-v1:<16 hex>' — HMAC of _meta["openai/session"]; platform only
--   subject_present        a valid _meta["openai/subject"] arrived (1–256 chars)
--   egress_match           'whole' | 'partial' | 'none' — the caller's /24 against the pinned
--                          openai.com/chatgpt-connectors.json snapshot
--   client_country         ISO alpha-2 from _meta["openai/userLocation"].country; platform only
--
-- NULL means NOT DERIVED — METER_PRINCIPAL=ip, or a row written outside /mcp — never a guessed value.
-- Pseudonyms only, under the existing ip-hash key in their own domains: no raw subject, session,
-- city or coordinate is ever stored.
--
-- EVERY COLUMN IS NULLABLE WITH NO DEFAULT, and no constraint is added: catalog-only on PostgreSQL 16
-- (ACCESS EXCLUSIVE for microseconds, no rewrite, no validation scan). The INSERT the deployed code
-- runs names none of these six columns, so it keeps working across the ALTER; a nullable column takes
-- NULL. That is checked before the apply, not assumed: ONE `psql -v ON_ERROR_STOP=1` transaction runs
-- these ALTERs, then the deployed INSERT (its text from the SHA /api/ops/build reports) and this
-- wave's 24-column INSERT, each with a fake sentinel row and RETURNING its id, then ROLLBACK and a
-- count of those ids. REPLAY_OK only on exit 0, both ids returned, and a count of 0; an SQL error
-- (exit 3) is REPLAY_FAIL. The same harness is first shown to fail: without the ALTER, an INSERT
-- naming an absent column must give REPLAY_FAIL. No new table, so ownership (algovault_app) and
-- grants (aoe_readonly's table-level SELECT) are inherited.
-- FORWARD-ONLY: nothing is backfilled.
--
-- PRE-APPLIED via SSH BEFORE the code lands — required, not tidiness: the app's ALTERs run
-- fire-and-forget at boot, so a 24-column INSERT that raced them would throw into logRequest's
-- fail-open catch and lose that row. Applied under lock_timeout so a queued ALTER can never stall the
-- serving path's INSERTs behind a long reader; idempotent. src/lib/analytics.ts mirrors these six
-- columns (CREATE TABLE + one ALTER each: a no-op on prod PG, the real owner for the SQLite backend).
-- Rollback: migrations/061_request_log_principal.down.sql.
SET lock_timeout = '3s';
BEGIN;
ALTER TABLE request_log
  ADD COLUMN IF NOT EXISTS principal_kind        TEXT,
  ADD COLUMN IF NOT EXISTS principal_hash        TEXT,
  ADD COLUMN IF NOT EXISTS platform_session_hash TEXT,
  ADD COLUMN IF NOT EXISTS subject_present       BOOLEAN,
  ADD COLUMN IF NOT EXISTS egress_match          TEXT,
  ADD COLUMN IF NOT EXISTS client_country        TEXT;
COMMIT;
