-- 061_request_log_principal.down.sql — rollback of 061 (GROWTH-METER-PRINCIPAL-W1 CH1).
-- Drops ONLY the six principal columns 061 added; every pre-existing request_log column is untouched.
-- Run only AFTER the code that writes these columns is reverted and deployed — otherwise every
-- request_log INSERT naming them fails into logRequest's fail-open catch and the row is lost. The
-- faster, no-deploy stop is METER_PRINCIPAL=ip, which derives nothing (the six columns stay NULL)
-- and meters exactly as before.
SET lock_timeout = '3s';
BEGIN;
ALTER TABLE request_log
  DROP COLUMN IF EXISTS client_country,
  DROP COLUMN IF EXISTS egress_match,
  DROP COLUMN IF EXISTS subject_present,
  DROP COLUMN IF EXISTS platform_session_hash,
  DROP COLUMN IF EXISTS principal_hash,
  DROP COLUMN IF EXISTS principal_kind;
COMMIT;
