#!/usr/bin/env bash
# deploy-recreate.sh — OPS-DEPLOY-DB-SAFE-W1. The container step of a deploy on signal-1.
#
#   bash ops/scripts/deploy-recreate.sh --force-recreate
#
# Rebuilds and recreates the services this repo builds. A service without `build:` keeps data: it is
# started when it is down and otherwise left alone. The compose file says which is which.
#
# The work runs in a transient systemd unit, and this process only follows the unit's journal. Compose
# used to be a child of the deploy's SSH client. On 2026-12-14 that client was cut half-way, and Postgres
# and the facilitator stayed down for 6 h 15 min (vault audits/SIGNAL1-DB-DOWN-DEPLOY-CUT-2026-12-15.md).
#
# VERDICT, the last line on every path. Callers gate on it, never on the exit code.
#   DEPLOY_RECREATE_VERDICT=OK             0   recreated, and every declared service runs
#                           FAILED         1   a step failed; the lines above say which
#                           REFUSED        2   no container was touched
#                           INDETERMINATE  3   the unit left no verdict; read its journal
#
# `--force-recreate` stays in the arguments of both roles. It is how kernel-auto-reboot.sh and
# service-restart.sh on the host see that a deploy is running.
# The callers (.github/workflows/deploy.yml, scripts/deploy-direct.sh) wait for a running deploy before
# their `git reset`, which would move the tree under its build.
#
# What compose and systemd do in each case below was measured on aoe-1: vault
# audits/OPS-DEPLOY-DB-SAFE-W1-evidence.md.
set -uo pipefail

SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
ROOT="${SELF%/ops/scripts/*}"
INTERLOCK="${SELF%/*}/deploy-cron-interlock.sh"
UNIT_PREFIX="${DEPLOY_RECREATE_UNIT_PREFIX:-algovault-cqsm-deploy}" # the drill sets its own
PS_FORMAT='{{.ID}}|{{.Names}}|{{.State}}|{{.Label "com.docker.compose.service"}}|{{.Label "com.docker.compose.oneoff"}}|{{.Label "com.docker.compose.config-hash"}}|{{.Status}}'

say() { printf '[deploy-recreate] %s\n' "$*"; }
code_of() { case "$1" in OK) echo 0 ;; FAILED) echo 1 ;; REFUSED) echo 2 ;; *) echo 3 ;; esac; }
finish() { printf 'DEPLOY_RECREATE_VERDICT=%s\n' "$1"; exit "$(code_of "$1")"; }
refuse() { say "refused: $*"; finish REFUSED; }

# Every call is bounded, so the unit always ends: one that did not would block every later deploy.
compose() { timeout -k 30 900 docker compose "$@"; }
dk() { timeout -k 10 60 docker "$@"; }
# Best effort, as it always was: a cron job never fails a deploy.
interlock() { timeout -k 30 900 bash "$INTERLOCK" "$1" </dev/null || true; }

# ── the follower ────────────────────────────────────────────────────────────

journal() { journalctl -q -o cat --no-pager "_SYSTEMD_UNIT=$UNIT.service" 2>/dev/null; }

verdict_in() { sed -nE 's/^DEPLOY_RECREATE_VERDICT=(OK|FAILED|REFUSED|INDETERMINATE)$/\1/p' | tail -n 1; }

# Prints the unit's lines that were not printed yet. Its verdict is held back for the end of this log.
stream() {
  local line
  while IFS= read -r line; do
    SEEN=$((SEEN + 1))
    case "$line" in DEPLOY_RECREATE_VERDICT=*) ;; *) printf '%s\n' "$line" ;; esac
  done < <(journal | tail -n "+$((SEEN + 1))")
}

follow() {
  local sha="${GIT_SHA:-unknown}" client verdict=""
  command -v systemd-run >/dev/null 2>&1 || refuse "this host has no systemd-run"
  UNIT="$UNIT_PREFIX-${sha:0:8}-$(date +%s)"
  SEEN=0
  trap 'say "this client was stopped, the unit goes on"; finish INDETERMINATE' HUP INT TERM

  # KillMode=process: `catchup` detaches a repair that may run for 3 h, and by default systemd ends it
  # with the unit. The unit then stays loaded under its name, hence a new name for every deploy.
  # No --pipe: compose would then write to a client that can die.
  systemd-run --wait --collect --quiet --unit="$UNIT" \
    --property=KillMode=process --property=LogRateLimitIntervalSec=0 \
    --working-directory="$ROOT" --setenv=HOME=/root \
    --setenv=DEPLOY_RECREATE_UNIT="$UNIT" --setenv=DEPLOY_RECREATE_UNIT_PREFIX="$UNIT_PREFIX" \
    --setenv=GIT_SHA="${GIT_SHA:-}" --setenv=BUILT_AT="${BUILT_AT:-}" --setenv=GIT_REF="${GIT_REF:-}" \
    --setenv=DEPLOY_HOTFIX="${DEPLOY_HOTFIX:-}" \
    /bin/bash "$SELF" --in-unit --force-recreate </dev/null &
  client=$!
  say "unit $UNIT goes on if this client dies; its log: journalctl -u $UNIT"
  while kill -0 "$client" 2>/dev/null; do stream; sleep 2; done
  wait "$client"

  # The last lines can reach the journal a moment after the unit has ended.
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    journalctl --sync 2>/dev/null
    verdict="$(journal | verdict_in)"
    [ -z "$verdict" ] || break
    sleep 1
  done
  stream
  [ -n "$verdict" ] || say "the unit left no verdict; see what it did: journalctl -u $UNIT"
  finish "${verdict:-INDETERMINATE}"
}

# ── the unit ────────────────────────────────────────────────────────────────

# A compose that outlived its unit is a running deploy too. KillMode=process lets it finish when only the
# unit's shell is stopped. It begins with docker or with its compose plugin; a shell that quotes the same
# text does not. The callers carry this pattern as well, and the tests hold the three together.
live_compose() { pgrep -af '^(/[^ ]*/)?docker(-compose)? compose u[p] -d --build --force-recreate --no-deps '; }

# The compose file as JSON in, one line per service out:
# project|service|container name|built or stateful|mounts or -
# A service with `profiles:` runs on demand only. --no-interpolate lists it too, so it is skipped here.
plan() {
  python3 -I -S -c '
import json, re, sys
c = json.load(sys.stdin)
for svc, s in sorted(c["services"].items()):
    if s.get("profiles"):
        continue
    name = s.get("container_name") or "-".join((c["name"], svc, "1"))
    row = [c["name"], svc, name, "stateful" if s.get("build") is None else "built"]
    if not all(re.fullmatch("[A-Za-z0-9][A-Za-z0-9_.-]*", word) for word in row):
        sys.exit(1)
    row.append("mounts" if s.get("volumes") or s.get("volumes_from") else "-")
    print("|".join(row))
' 2>/dev/null
}

services() { printf '%s\n' "$PLAN" | awk -F'|' -v kind="$1" '$4 == kind {printf "%s%s", sep, $2; sep = " "}'; }
name_of() { printf '%s\n' "$PLAN" | awk -F'|' -v svc="$1" '$2 == svc {print $3}'; }

containers() { dk ps -a --filter "label=com.docker.compose.project=$PROJECT" --format "$PS_FORMAT"; }
# The containers of one service, without those of `docker compose run`.
of() { containers | awk -F'|' -v svc="$1" '$4 == svc && $5 != "True"'; }
is_up() { awk -F'|' '$3 == "running" {n++} END {exit !n}'; }
runs() { of "$1" | is_up; }

# A running one is never passed to compose. Compose removes one container of a service that has two, so
# then docker starts the declared one.
start_if_down() {
  local rows
  rows="$(of "$1")" || return 1
  printf '%s\n' "$rows" | is_up && return 0
  say "$1 is not running, starting it"
  if [ "$(printf '%s\n' "$rows" | grep -c .)" -gt 1 ]; then
    dk start "$(printf '%s\n' "$rows" | awk -F'|' -v name="$(name_of "$1")" '$2 == name {print $1}')"
  else
    compose up -d --no-recreate --no-deps "$1"
  fi
  runs "$1"
}

# Ids of the containers that a cut recreate left half-made: `<12 hex>_<name>`, never started. With one
# beside the running container, the next recreate fails on the name and leaves the service stopped.
half_made() {
  awk -F'|' -v name="$1" '$3 == "created" && substr($2, 14) == name && substr($2, 1, 13) ~ /^[0-9a-f]+_$/ {print $1}'
}

# The containers of a service beside the one that runs. Nothing when none runs.
extras() {
  awk -F'|' -v name="$1" '
    { n[NR] = $2; s[NR] = $3; if ($3 == "running" && (!keep || $2 == name)) keep = NR }
    END { for (i = 1; keep && i <= NR; i++) if (i != keep) { printf "%s%s (%s)", sep, n[i], s[i]; sep = ", " } }'
}

# What a service without `build:` runs, against what the compose file now asks for. A report only: a
# compose upgrade can move the hash too.
report_stateful() {
  local rows want have state=unknown others
  rows="$(of "$1")"
  want="$(compose config --hash "$1" 2>/dev/null | awk -v svc="$1" '$1 == svc {print $2}')"
  have="$(printf '%s\n' "$rows" | awk -F'|' '$3 == "running" {print $6; exit}')"
  if [ -n "$want" ] && [ -n "$have" ]; then
    if [ "$want" = "$have" ]; then state=same; else state=differs; fi
  fi
  echo "STATEFUL_CONFIG=$1 $state"
  [ "$state" != differs ] || echo "::warning::$1 does not run what docker-compose.yml asks for. A deploy never applies that. In a maintenance window, in $ROOT: docker compose up -d --no-deps $1. Until then, name the service and add --no-deps in any other docker compose up there, or it recreates $1"
  others="$(printf '%s\n' "$rows" | extras "$(name_of "$1")")"
  [ -z "$others" ] || echo "::warning::$1 has a container beside the one that runs: $others. A deploy never removes it. When nobody needs it: docker rm <name>"
}

# After `preempt`, every way out runs the catch-up, which repairs what `preempt` stopped.
end() { interlock catchup; finish "$1"; }

in_unit() {
  local busy others mounted svc id down="" verdict=OK
  busy="$(systemctl list-units --plain --no-legend --state=activating,active,reloading,deactivating "$UNIT_PREFIX-*")" \
    || refuse "systemd cannot list its units, so another deploy may be running"
  others="$(printf '%s\n' "$busy" | awk -v me="${DEPLOY_RECREATE_UNIT:-}.service" 'NF && $1 != me {print $1}')"
  [ -z "$others" ] || refuse "another deploy is running: $others"
  others="$(live_compose)"
  case $? in
    0) refuse "the compose of another deploy is still at work: $others" ;;
    1) ;;
    *) refuse "pgrep cannot list the processes, so another deploy may be running" ;;
  esac

  # The two flags keep the values of .env and of the env files out of the config, so that no secret
  # reaches this script.
  PLAN="$(compose config --format json --no-interpolate --no-env-resolution 2>/dev/null | plan)" || refuse "cannot read the compose file in $ROOT"
  BUILT="$(services built)"
  STATEFUL="$(services stateful)"
  [ -n "$BUILT" ] || refuse "the compose file builds no service"
  mounted="$(printf '%s\n' "$PLAN" | awk -F'|' '$4 == "built" && $5 == "mounts" {printf "%s%s", sep, $2; sep = " "}')"
  [ -z "$mounted" ] || refuse "a service that is built here mounts a volume: $mounted. Recreating it could lose data"
  PROJECT="${PLAN%%|*}"
  containers >/dev/null || refuse "docker does not answer"
  say "recreate: $BUILT; leave alone: ${STATEFUL:-none}"

  interlock preempt
  # When Postgres does not start, the old app stays: a new one would boot without its usage counters.
  for svc in $STATEFUL; do
    start_if_down "$svc" || { say "$svc does not start, so nothing was recreated"; end FAILED; }
  done
  for svc in $BUILT; do
    for id in $(of "$svc" | half_made "$(name_of "$svc")"); do
      say "removing $id, the half-made $svc container of a deploy that was cut"
      dk rm "$id" >/dev/null || { say "it cannot be removed, so nothing was recreated"; end FAILED; }
    done
  done

  # --force-recreate: compose would otherwise miss a line that was just appended to .env (ERC-8004-W1).
  # --no-deps: compose would otherwise recreate Postgres too when its config has moved.
  # shellcheck disable=SC2086 # names without spaces, one argument each
  compose up -d --build --force-recreate --no-deps $BUILT || { say "docker compose up ended with $?"; verdict=FAILED; }
  for svc in $BUILT $STATEFUL; do
    of "$svc" | awk -F'|' -v svc="$svc" '{printf "[deploy-recreate] %s: %s %s, %s\n", svc, $2, $1, $7}'
    runs "$svc" || down="$down $svc"
  done
  [ -z "$down" ] || { say "not running:$down"; verdict=FAILED; }
  for svc in $STATEFUL; do report_stateful "$svc"; done
  end "$verdict"
}

# ── self-test ───────────────────────────────────────────────────────────────

self_test() {
  local bad=0 hex=0123456789ab
  ck() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: got [$2], want [$3]"; bad=1; fi; }
  ck "what is built, what is not, what mounts" \
    "$(echo '{"name":"p","services":{"db":{"image":"x","volumes":[{}]},"app":{"build":{"context":"."}},"odd":{"build":{"context":"."},"volumes":[{}]}}}' | plan | tr '\n' ' ')" \
    "p|app|p-app-1|built|- p|db|p-db-1|stateful|mounts p|odd|p-odd-1|built|mounts "
  echo '{"name":"p","services":{"a b":{"image":"x"}}}' | plan >/dev/null; ck "a name with a space is not read" "$?" 1
  echo 'not json' | plan >/dev/null; ck "a config that is not JSON is not read" "$?" 1
  ck "the exit codes" "$(for v in OK FAILED REFUSED INDETERMINATE; do code_of "$v"; done | tr '\n' ' ')" "0 1 2 3 "
  ck "the last verdict counts" "$(printf 'DEPLOY_RECREATE_VERDICT=FAILED\nx\nDEPLOY_RECREATE_VERDICT=OK\n' | verdict_in)" OK
  ck "a line that only looks like a verdict does not" "$(printf '#5 DEPLOY_RECREATE_VERDICT=OK\nDEPLOY_RECREATE_VERDICT=OKAY\n' | verdict_in)" ""
  ck "half-made is <12 hex>_<name>, never started" \
    "$(printf '%s\n' "1|${hex}_p-a-1|created" "2|${hex}_p-a-1|running" "3|p-a-1|created" "4|p-a-1.cut-$hex|created" "5|${hex}_p-ab-1|created" "6|${hex}c_p-a-1|created" | half_made p-a-1 | tr '\n' ' ')" "1 "
  ck "extra is what is beside the running one" "$(printf '%s\n' '1|p-a-1.cut-x|exited' '2|p-a-1|running' | extras p-a-1)" "p-a-1.cut-x (exited)"
  ck "none runs, none is extra" "$(printf '%s\n' '1|p-a-1.cut-x|exited' '2|p-a-1|exited' | extras p-a-1)" ""
  ck "the shipped unit name" "$UNIT_PREFIX" algovault-cqsm-deploy
  ck "the cron interlock is beside this script" "$([ -f "$INTERLOCK" ] && echo yes)" yes
  [ "$bad" = 0 ] || { echo "SELF_TEST_VERDICT=FAIL"; exit 1; }
  echo "SELF_TEST_VERDICT=PASS"
}

case "$*" in
  --force-recreate) follow ;;
  "--in-unit --force-recreate") in_unit ;;
  --self-test) self_test ;;
  *) refuse "usage: bash ops/scripts/deploy-recreate.sh --force-recreate" ;;
esac
