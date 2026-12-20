#!/usr/bin/env bash
# aoe-loop.sh — AOE-LIVE-LOOP-W1 (ARC-AOE-AUTOTUNE T10): the host wrapper of the weekly loop.
#
# score → gate → diagnose → challenge → route, then one insert into migration 063's insert-only ledger
# (aoe_loop_records). It all happens in src/scripts/expectancy/loop/loop-run.ts, which runs inside the app container from
# the image's compiled dist/ with the container's own DATABASE_URL. Every switch stays a commit Mr.1 approves: nothing
# here changes what is served. This wrapper takes no arguments, and there is no dry run.
#
# ── Schedule: daily; the loop decides when a round is due ───────────────────
# A round is due 164 h after the last recorded one; on the other days the run prints SKIPPED. A run that fails, or that
# a deploy kills, is tried again the next day. Before 2027-01-17T10:00Z (SEAL_END, the arc's one live seal:
# registry-spec.ts LIVE_SEAL_UNTIL_MS) every run is SEALED by the clock: it reads nothing.
#
# ── What it hands the loop ──────────────────────────────────────────────────
#   --rho FILE     the registered ρ̂ file (rho-deliver.sh)
#   --capture V@T  the newest raw_input_capture record of canary_result_log: one of the three inputs that must be green
#                  for a cycle to count
#
# ── Failure contract (condition-scorer.sh's) ────────────────────────────────
# Exactly one AOE_LOOP_VERDICT=RECORDED|SKIPPED|SEALED|INDETERMINATE line; exit 0 only on RECORDED. When the loop ends
# without exactly one such line (a crash, an OOM kill, a deploy), this wrapper prints its lines as
# `[aoe-loop] loop printed: …` and then ONE AOE_LOOP_VERDICT=INDETERMINATE line of its own, exit 3. Consumers gate on the
# TOKEN, never on the exit code.
#
# ── What it leaves, and whom it pages ───────────────────────────────────────
# Every run appends ONE canary_result_log record (canary `aoe_loop`): the verdict and, on RECORDED, the round, whether it
# counts, the challenge state, the route token and the number of actions. No measured value.
#   aoe_loop_action  a RECORDED cycle found something for Mr.1 (PROMOTE, DEMOTE, DUE, EMPTY, PROPOSED). Its registry row
#                    pages on change, so a key the last delivered page named does not page again.
#   aoe_loop_stale   8 days without a RECORDED cycle, counted from the last one or the seal's end, the later. The next
#                    RECORDED clears it.
# SEALED, SKIPPED and a single INDETERMINATE page nothing. A page or a record that cannot be sent is said here and changes
# neither the verdict nor the exit code.
set -uo pipefail
export LC_ALL=C

CTR=crypto-quant-signal-mcp-mcp-server-1
LOOP_HEAP_MB=1024
SEAL_END=2027-01-17T10:00:00Z
STALE_S=691200
TOKEN_RE='^AOE_LOOP_VERDICT='
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SEND="${AOE_LOOP_SEND:-/opt/algovault-monitoring/send_telegram.sh}"
RESULT_LOG_DIR="${AOE_LOOP_RESULT_LOG_DIR:-/opt/algovault-monitoring}"
RESULTS="${CANARY_RESULT_LOG_PATH:-/var/lib/algovault-monitoring/canary-results.jsonl}"
STATE="${AOE_LOOP_STATE:-/var/lib/algovault-monitoring/aoe-loop-last-recorded}"
NOW_S="${AOE_LOOP_NOW_S:-$(date -u +%s)}"

iso() { date -u -d "@$1" +%FT%TZ 2>/dev/null || date -u -r "$1" +%FT%TZ; }

# The newest raw_input_capture record as VERDICT@time, or nothing.
newest_capture() {
  python3 - "$RESULTS" <<'PYCAP' 2>/dev/null || true
import json, sys
newest = None
with open(sys.argv[1], encoding="utf-8") as f:
    for line in f:
        try:
            r = json.loads(line)
        except ValueError:
            continue
        if isinstance(r, dict) and r.get("canary") == "raw_input_capture" and (newest is None or str(r.get("at")) >= str(newest.get("at"))):
            newest = r
if newest is not None:
    print(f"{newest.get('verdict')}@{newest.get('at')}")
PYCAP
}

# One record per run. The import is guarded: a partial install says so and changes nothing (the recorder's contract).
publish() { # verdict exit_code verdict_line
  python3 - "$RESULT_LOG_DIR" "$1" "$2" "$3" "$last" <<'PYREC' 2>/dev/null || echo "[aoe-loop] CANARY_RESULT_LOG_FAILED=python_unavailable"
import re, sys
sys.path.insert(0, sys.argv[1])
try:
    from canary_result_log import append_result
except Exception as e:
    print(f"[aoe-loop] CANARY_RESULT_LOG_FAILED=import:{type(e).__name__}")
    raise SystemExit(0)
verdict, line, last = sys.argv[2], sys.argv[4], sys.argv[5]
metrics = {"last_recorded": last or None}
if verdict == "RECORDED":
    said = dict(re.findall(r"\b(round|counts|challenge|route|actions)=(\w+)", line))
    metrics = {"round": int(said.get("round", 0)), "counts": said.get("counts") == "true", "challenge": said.get("challenge"),
               "route": said.get("route"), "actions": int(said.get("actions", 0)), **metrics}
ok, detail = append_result("aoe_loop", verdict, int(sys.argv[3]), metrics)
print(f"[aoe-loop] CANARY_RESULT_LOG={detail}" if ok else f"[aoe-loop] CANARY_RESULT_LOG_FAILED={detail}")
PYREC
}

send() { # send_telegram.sh's arguments; a page's body on stdin
  if [ ! -x "$SEND" ]; then echo "[aoe-loop] ESCALATE_UNSENT: $SEND is not executable ($*)"; return 0; fi
  "$SEND" "$@" || echo "[aoe-loop] ESCALATE_UNSENT: $SEND failed ($*)"
}

page_action() { # the cycle's keys, space-separated
  local key kind rest items=""
  set -f
  for key in $1; do
    kind="${key%%:*}"; rest="${key#*:}"
    case "$kind" in
      EMPTY) items="${items}- EMPTY: no live challenger is left in any gate cell"$'\n' ;;
      *)     items="${items}- ${kind}: cell ${rest%:*}, condition ${rest##*:}"$'\n' ;;
    esac
  done
  set +f
  printf '%s\n' "🛑 aoe_loop_action
The weekly loop recorded a cycle that needs your decision. Open items now (the threshold is any):
${items}Nothing served has changed: every switch is yours to approve.
Action: /arc run ARC-AOE-AUTOTUNE
Record: the newest CYCLE row of aoe_loop_records
Audit shape: audits/aoe-condition-gate-preregistration-2026-12-06.md
Log: /var/log/aoe-loop.log" | ALERT_KEYS="$1" send aoe_loop_action CRITICAL_PERSISTENT -
}

# Every path ends here: the record, the state, then the pages.
finish() { # verdict exit_code verdict_line
  local base cut
  if [ -n "$last" ]; then { printf '%s\n' "$last" > "$STATE.$$" && mv -f "$STATE.$$" "$STATE"; } 2>/dev/null || echo "[aoe-loop] could not write $STATE"
  elif [ -r "$STATE" ]; then last="$(head -n 1 "$STATE")"; fi
  publish "$1" "$2" "$3"
  if [ "$1" = RECORDED ]; then
    send --clear aoe_loop_stale "a cycle was recorded"
    case "$actions" in
      "")   echo "[aoe-loop] the loop printed no AOE_LOOP_ACTIONS line: aoe_loop_action is left as it was" ;;
      none) send --clear aoe_loop_action "the newest cycle asks for nothing" ;;
      *)    page_action "$actions" ;;
    esac
    exit "$2"
  fi
  # ISO-8601 UTC times of one length compare as text.
  base="$SEAL_END"; if [[ "$last" > "$base" ]]; then base="$last"; fi
  cut="$(iso $((NOW_S - STALE_S)))"
  if [[ ! "$base" > "$cut" ]]; then
    printf '%s\n' "🛑 aoe_loop_stale
The weekly loop has recorded no cycle for 8 days or more (threshold 8 days; last RECORDED ${last:-never}, the seal ended $SEAL_END).
This run ended $1: $3
Nothing served has changed; the gate decides nothing until a cycle is recorded.
Action: /arc run ARC-AOE-AUTOTUNE
Audit shape: audits/aoe-condition-gate-preregistration-2026-12-06.md
Log: /var/log/aoe-loop.log" | send aoe_loop_stale CRITICAL_PERSISTENT -
  fi
  exit "$2"
}

last="" actions=""
if [ "$(docker inspect -f '{{.State.Running}}' "$CTR" 2>/dev/null)" != "true" ]; then
  line="AOE_LOOP_VERDICT=INDETERMINATE — container $CTR is not running"
  echo "$line"
  finish INDETERMINATE 3 "$line"
fi

set --
capture="$(newest_capture)"
if [ -n "$capture" ]; then set -- "$@" --capture "$capture"; fi
if rho="$(bash "$HERE/rho-deliver.sh" "$CTR")"; then set -- "$@" --rho "$rho"; fi

echo "[aoe-loop] $(date -u +%FT%TZ) start (heap cap ${LOOP_HEAP_MB} MB)"
out="$(docker exec "$CTR" node --max-old-space-size="$LOOP_HEAP_MB" dist/scripts/expectancy/loop/loop-run.js "$@" 2>&1)"
rc=$?
# The last AOE_LOOP_LAST_RECORDED line is the ledger's state after the run; only a RECORDED run prints two.
last="$(printf '%s\n' "$out" | sed -n 's/^AOE_LOOP_LAST_RECORDED=\([0-9][0-9T:-]*\).*/\1Z/p' | tail -n 1)"
actions="$(printf '%s\n' "$out" | sed -n 's/^AOE_LOOP_ACTIONS=//p' | tail -n 1)"
n="$(printf '%s\n' "$out" | grep -c "$TOKEN_RE")"
if [ "$n" -eq 1 ]; then
  printf '%s\n' "$out"
  line="$(printf '%s\n' "$out" | grep "$TOKEN_RE")"
  verdict="${line#AOE_LOOP_VERDICT=}"
  finish "${verdict%% *}" "$rc" "$line"
fi
printf '%s\n' "$out" | sed "s/${TOKEN_RE}/[aoe-loop] loop printed: AOE_LOOP_VERDICT=/"
line="AOE_LOOP_VERDICT=INDETERMINATE — the loop exited $rc with $n verdict line(s), not exactly one"
echo "$line"
finish INDETERMINATE 3 "$line"
