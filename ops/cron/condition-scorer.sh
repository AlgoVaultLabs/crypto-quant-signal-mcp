#!/usr/bin/env bash
# condition-scorer.sh — AOE-CONDITION-REGISTRY-W1 (ARC-AOE-AUTOTUNE T6); incremental since AOE-CONDITION-NIGHTLY-W1 (T12)
#
# Host wrapper for the live condition scorer: the emitted arm of `signals` → every registry condition's would-be
# trades, kept once in migrations/062's insert-only nightly store (aoe_condition_facts, aoe_condition_records) and read
# back every night, → one score row per condition in migrations/060's insert-only tables (aoe_conditions,
# aoe_condition_scores), read by T7's gate. The scorer runs inside the app container, from the image's compiled
# dist/, with the container's own DATABASE_URL (the app role, which owns the tables).
#
# ── Arguments: passed through ───────────────────────────────────────────────
#   --cache DIR   the container's writable archive cache (required)
#   --rho FILE    T4's registered ρ̂ file, sha-checked against REGISTERED.rhoSha256 (needed once a condition is unsealed);
#                 unless the caller passes one, this wrapper delivers the host's copy (rho-deliver.sh) and passes it
#   --dry-run     write nothing (never WROTE)
#
# ── Seals, refused in code (src/scripts/expectancy/registry/registry-spec.ts sealOf) ───────────────────────────
# No live outcome before 2027-01-24T10:00Z; no regime-filter condition on rows dated from 2026-11-01 before
# 2027-06-16T00:00Z. Until then a run prints CONDITION_SCORER_VERDICT=SEALED, exits 3 and writes nothing.
#
# ── Schedule, and running it by hand ────────────────────────────────────────
# NOT scheduled yet: AOE-CONDITION-NIGHTLY-W1 CH3 installs the nightly line, at its date, with its own inventory and
# interlock rows. Before 2027-01-24T10:00Z a hand run is SEALED and writes nothing. From that instant the code lifts
# the date seal on the clock alone, but the arc's seal ALSO needs both one-shot reads recorded in the ledger (B-DIR v3
# FULL and AOE-ADS1-FORWARD-READ-W1 — CH4's date rule): do not run it by hand, dry run included, until both entries
# exist. A run reads outcomes, dry run included. The store is insert-only (060: INSERT … ON CONFLICT DO NOTHING; 062:
# plain INSERTs of whole rows, never a rewrite): a rerun keeps every stored row and reads it back, and
# a rerun writes only what the run before it left unscored (a condition whose archive load failed, named by that
# run's INDETERMINATE token) or left unsimulated. So rerun after such a token; the read has happened either way.
#
# ── Memory ──────────────────────────────────────────────────────────────────
# The scorer runs inside the serving container, so its V8 heap is capped: SCORER_HEAP_MB below. CH2 sets the value
# from its measurement (the scorer's peak RSS on a year-sized calls file, beside the container's limit and the
# server's own RSS). The scorer's power and score steps run in 2 worker processes (nightly-pool.ts), each forked under
# its own cap, WORKER_HEAP_MB — keep the two equal. AOE-CONDITION-NIGHTLY-W1 measured the incremental scorer's two
# month-turn nights (post-recreate and steady) on a synthetic projected year, every process under 1024 MB of heap:
# each process ≤ 1.5 GB RSS, the process tree ≤ 3.0 GB summed, the wall ≤ 45 min (vault evidence).
#
# ── Failure contract ────────────────────────────────────────────────────────
# Exactly one CONDITION_SCORER_VERDICT=WROTE|SEALED|INDETERMINATE line; exit 0 only on WROTE. When the scorer ends
# without exactly one such line (a crash, an OOM kill, a FATAL), this wrapper prints its lines as
# `[condition-scorer] scorer printed: …` and then ONE `CONDITION_SCORER_VERDICT=INDETERMINATE` line of its own, exit 3.
# Consumers gate on the TOKEN, never on the exit code.
set -uo pipefail

CTR=crypto-quant-signal-mcp-mcp-server-1
SCORER_HEAP_MB=1024
TOKEN_RE='^CONDITION_SCORER_VERDICT='

if [ "$(docker inspect -f '{{.State.Running}}' "$CTR" 2>/dev/null)" != "true" ]; then
  echo "[condition-scorer] $(date -u +%FT%TZ) container $CTR not running — skipping"
  echo "CONDITION_SCORER_VERDICT=INDETERMINATE — container $CTR not running"
  exit 3
fi

case " $* " in
  *" --rho "*) ;;
  *) if rho="$(bash "$(dirname "${BASH_SOURCE[0]}")/rho-deliver.sh" "$CTR")"; then set -- "$@" --rho "$rho"; fi ;;
esac

echo "[condition-scorer] $(date -u +%FT%TZ) start (heap cap ${SCORER_HEAP_MB} MB)"
out="$(docker exec "$CTR" node --max-old-space-size="$SCORER_HEAP_MB" dist/scripts/expectancy/registry/condition-scorer.js "$@" 2>&1)"
rc=$?
n="$(printf '%s\n' "$out" | grep -c "$TOKEN_RE")"
if [ "$n" -eq 1 ]; then
  printf '%s\n' "$out"
  exit "$rc"
fi
printf '%s\n' "$out" | sed "s/${TOKEN_RE}/[condition-scorer] scorer printed: CONDITION_SCORER_VERDICT=/"
echo "CONDITION_SCORER_VERDICT=INDETERMINATE — the scorer exited $rc with $n verdict line(s), not exactly one"
exit 3
