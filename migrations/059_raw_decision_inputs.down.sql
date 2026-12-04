-- 059_raw_decision_inputs.down.sql — rollback of 059 (AOE-RAW-INPUT-CAPTURE-W1 CH1).
-- Drops ONLY the raw-input columns 059 added. signal_scorer_inputs keeps rsi_value / funding_z /
-- rule_config_id (they belong to 046); every pre-existing column on all three tables is untouched.
-- Run only AFTER the code that writes these columns is reverted and deployed — otherwise every
-- capture INSERT naming them fails into its seam's fail-open catch. The faster, no-deploy stop is
-- SCORER_INPUT_CAPTURE_ENABLED=0, which nulls every raw bind while the columns stay.
SET lock_timeout = '3s';
BEGIN;
ALTER TABLE band_signals
  DROP COLUMN IF EXISTS rule_config_id,
  DROP COLUMN IF EXISTS funding_z,
  DROP COLUMN IF EXISTS rsi_value,
  DROP COLUMN IF EXISTS raw_missing,
  DROP COLUMN IF EXISTS candle_basis,
  DROP COLUMN IF EXISTS sigma_atrp,
  DROP COLUMN IF EXISTS squeeze_flag,
  DROP COLUMN IF EXISTS hurst_value,
  DROP COLUMN IF EXISTS volume_ratio,
  DROP COLUMN IF EXISTS price_change_frac,
  DROP COLUMN IF EXISTS oi_change_pct_contracts,
  DROP COLUMN IF EXISTS funding_per_hour,
  DROP COLUMN IF EXISTS ema_spread_frac;
ALTER TABLE hold_decisions
  DROP COLUMN IF EXISTS rule_config_id,
  DROP COLUMN IF EXISTS funding_z,
  DROP COLUMN IF EXISTS rsi_value,
  DROP COLUMN IF EXISTS raw_missing,
  DROP COLUMN IF EXISTS candle_basis,
  DROP COLUMN IF EXISTS sigma_atrp,
  DROP COLUMN IF EXISTS squeeze_flag,
  DROP COLUMN IF EXISTS hurst_value,
  DROP COLUMN IF EXISTS volume_ratio,
  DROP COLUMN IF EXISTS price_change_frac,
  DROP COLUMN IF EXISTS oi_change_pct_contracts,
  DROP COLUMN IF EXISTS funding_per_hour,
  DROP COLUMN IF EXISTS ema_spread_frac;
ALTER TABLE signal_scorer_inputs
  DROP COLUMN IF EXISTS raw_missing,
  DROP COLUMN IF EXISTS candle_basis,
  DROP COLUMN IF EXISTS sigma_atrp,
  DROP COLUMN IF EXISTS squeeze_flag,
  DROP COLUMN IF EXISTS hurst_value,
  DROP COLUMN IF EXISTS volume_ratio,
  DROP COLUMN IF EXISTS price_change_frac,
  DROP COLUMN IF EXISTS oi_change_pct_contracts,
  DROP COLUMN IF EXISTS funding_per_hour,
  DROP COLUMN IF EXISTS ema_spread_frac;
COMMIT;
