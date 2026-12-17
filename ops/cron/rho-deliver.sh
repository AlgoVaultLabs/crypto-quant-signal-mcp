#!/usr/bin/env bash
# rho-deliver.sh — AOE-LIVE-LOOP-W1 (ARC-AOE-AUTOTUNE T10): T4's registered ρ̂ file into the app container.
#
#   bash rho-deliver.sh CONTAINER   → prints the file's path in the container, exit 0; or names why not on stderr, exit 1
#
# The ρ̂ file is an internal measurement, so it is never in the repo or the image. signal-1 keeps ONE root-only copy
# outside the checkout, and a deploy replaces the container, so condition-scorer.sh and aoe-loop.sh stream it into the
# container's /tmp before every run and pass it on as --rho. It is written under a name of its own, then renamed, so a
# reader never sees half of it. Nothing here judges the content: the program refuses any file whose sha256 is not
# REGISTERED.rhoSha256 (bench-pass.ts `rhoArgRefusal`). Without a copy the run gets no --rho, and says so itself.
set -uo pipefail

CTR="${1:?usage: rho-deliver.sh CONTAINER}"
SRC="${AOE_RHO_FILE:-/var/lib/algovault-aoe/rho.json}"
DST="${AOE_RHO_IN_CONTAINER:-/tmp/aoe-rho.json}"

if [ ! -s "$SRC" ] || [ ! -r "$SRC" ]; then
  echo "[rho-deliver] no ρ̂ copy at $SRC: this run gets no --rho" >&2
  exit 1
fi
if ! docker exec -i "$CTR" sh -c 'umask 077; cat > "$1.$$" && mv -f "$1.$$" "$1"' sh "$DST" < "$SRC"; then
  echo "[rho-deliver] the ρ̂ copy at $SRC did not reach $CTR: this run gets no --rho" >&2
  exit 1
fi
echo "$DST"
