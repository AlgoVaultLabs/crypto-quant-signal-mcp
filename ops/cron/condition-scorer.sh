#!/usr/bin/env bash
# condition-scorer.sh — AOE-CONDITION-REGISTRY-W1 (ARC-AOE-AUTOTUNE T6)
#
# Host wrapper for the live condition scorer: the emitted arm of `signals` → every registry condition's would-be
# trades and score row → migrations/060's insert-only tables (aoe_conditions, aoe_condition_trades,
# aoe_condition_scores), read by T7's gate. The scorer runs inside the app container, from the image's compiled
# dist/, with the container's own DATABASE_URL (the app role, which owns the tables).
#
# ── Arguments: passed through ───────────────────────────────────────────────
#   --cache DIR   the container's writable archive cache (required)
#   --rho FILE    T4's registered ρ̂ file, sha-checked against REGISTERED.rhoSha256 (needed once a condition is unsealed)
#   --dry-run     write nothing (never WROTE)
#
# ── Seals, refused in code (src/scripts/expectancy/registry/registry-spec.ts sealOf) ───────────────────────────
# No live outcome before 2027-01-24T10:00Z; no regime-filter condition on rows dated from 2026-11-01 before
# 2027-06-16T00:00Z. Until then a run prints CONDITION_SCORER_VERDICT=SEALED, exits 3 and writes nothing.
#
# ── Schedule ────────────────────────────────────────────────────────────────
# NOT scheduled by this wave: the nightly line is installed by its CH4, at its date, with its own inventory and
# interlock rows. Running this by hand is always safe: reruns are idempotent (INSERT … ON CONFLICT DO NOTHING).
#
# ── Failure contract ────────────────────────────────────────────────────────
# Exactly one CONDITION_SCORER_VERDICT=WROTE|SEALED|INDETERMINATE line; exit 0 only on WROTE. Consumers gate on the
# TOKEN, never on the exit code.
set -uo pipefail

CTR=crypto-quant-signal-mcp-mcp-server-1

docker inspect -f '{{.State.Running}}' "$CTR" 2>/dev/null | grep -qx true || {
  echo "[condition-scorer] $(date -u +%FT%TZ) container $CTR not running — skipping"
  echo "CONDITION_SCORER_VERDICT=INDETERMINATE"
  exit 3
}

echo "[condition-scorer] $(date -u +%FT%TZ) start"
exec docker exec "$CTR" node dist/scripts/expectancy/registry/condition-scorer.js "$@"
