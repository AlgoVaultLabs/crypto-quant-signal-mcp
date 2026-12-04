-- 059_raw_decision_inputs.sql — AOE-RAW-INPUT-CAPTURE-W1 CH1.
--
-- EVERY SERVED CALL STORES ITS RAW DECISION-TIME INPUTS, on all three persist arms: emitted
-- (signal_scorer_inputs), band (band_signals), hold (hold_decisions). The corpus held score BUCKETS
-- (migration 036); a condition on a VALUE (RSI above 72, funding above a rate, Hurst below 0.45)
-- cannot be replayed from a bucket. These are the values the scorer read, as it read them:
--
--   rsi_value                RSI(14)                                   (046 on the emitted arm)
--   ema_spread_frac          (EMA9 - EMA21) / last close of the scoring window
--   funding_per_hour         the annualized funding rate the scorer read / 8760
--   funding_z                the funding z-score the scorer read       (046 on the emitted arm)
--   oi_change_pct_contracts  the OI change % oiScoreFromOiDelta reads (contracts basis, percent)
--   price_change_frac        the 24h price change the price-basis OI score reads (fraction)
--   volume_ratio             last-bar volume / window-average volume (the volume ladder's input)
--   hurst_value              Hurst exponent over the scoring window
--   squeeze_flag             the BB-inside-Keltner squeeze flag
--   sigma_atrp               ATR(14) / last close, as the regime pass read it
--   candle_basis             'live' | 'closed' — the basis the emitted scores came from
--   rule_config_id           the verdict-rule configuration                (046 on the emitted arm)
--   regime                   (pre-existing on all three arms — the served label)
--
-- raw_missing: canonical '<column>=<code>' pairs joined by ',' for every NULL field above; '' on a
-- captured row with nothing missing. A NULL field WITHOUT a code is a capture defect, and
-- ops/monitoring/raw-input-capture-canary.py pages on it. NULL raw_missing = written before this
-- capture, or with SCORER_INPUT_CAPTURE_ENABLED=0.
--
-- EVERY COLUMN IS NULLABLE WITH NO DEFAULT, and no constraint is added: catalog-only on
-- PostgreSQL 16 (ACCESS EXCLUSIVE for microseconds, no rewrite and no validation scan of
-- hold_decisions' ~13M rows), and the INSERTs the previously deployed code runs name their columns,
-- so they keep working unchanged across the ALTER. No new table, so ownership (algovault_app) and
-- grants (aoe_readonly's table-level SELECT) are inherited. FORWARD-ONLY: nothing is backfilled.
--
-- PRE-APPLIED via SSH BEFORE the code lands — required, not tidiness: the app's migration runner is
-- fire-and-forget, so an INSERT naming a column the background ALTER has not yet added would throw
-- into the capture seam's fail-open catch and lose that row. Applied under lock_timeout so a queued
-- ALTER can never stall the serving path's INSERTs behind a long reader; idempotent.
-- src/lib/performance-db.ts SIGNAL_MIGRATIONS mirrors these 36 columns (a no-op on prod PG; the
-- real owner for the SQLite fixture backend). Rollback: migrations/059_raw_decision_inputs.down.sql.
SET lock_timeout = '3s';
BEGIN;
ALTER TABLE signal_scorer_inputs
  ADD COLUMN IF NOT EXISTS ema_spread_frac         DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS funding_per_hour        DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS oi_change_pct_contracts DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS price_change_frac       DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS volume_ratio            DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS hurst_value             DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS squeeze_flag            BOOLEAN,
  ADD COLUMN IF NOT EXISTS sigma_atrp              DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS candle_basis            TEXT,
  ADD COLUMN IF NOT EXISTS raw_missing             TEXT;
ALTER TABLE hold_decisions
  ADD COLUMN IF NOT EXISTS ema_spread_frac         DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS funding_per_hour        DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS oi_change_pct_contracts DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS price_change_frac       DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS volume_ratio            DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS hurst_value             DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS squeeze_flag            BOOLEAN,
  ADD COLUMN IF NOT EXISTS sigma_atrp              DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS candle_basis            TEXT,
  ADD COLUMN IF NOT EXISTS raw_missing             TEXT,
  ADD COLUMN IF NOT EXISTS rsi_value               DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS funding_z               DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS rule_config_id          TEXT;
ALTER TABLE band_signals
  ADD COLUMN IF NOT EXISTS ema_spread_frac         DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS funding_per_hour        DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS oi_change_pct_contracts DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS price_change_frac       DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS volume_ratio            DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS hurst_value             DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS squeeze_flag            BOOLEAN,
  ADD COLUMN IF NOT EXISTS sigma_atrp              DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS candle_basis            TEXT,
  ADD COLUMN IF NOT EXISTS raw_missing             TEXT,
  ADD COLUMN IF NOT EXISTS rsi_value               DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS funding_z               DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS rule_config_id          TEXT;
COMMIT;
