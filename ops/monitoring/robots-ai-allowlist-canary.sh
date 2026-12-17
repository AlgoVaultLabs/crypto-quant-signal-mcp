#!/usr/bin/env bash
# robots-ai-allowlist-canary.sh — daily host-side driver for the live-edge robots.txt gate.
#
# GEO-ROBOTS-CONTENT-SIGNAL-W1 / R5.
#
# WHY A HOST CANARY AND NOT A website-drift-manifest.yaml ROW (the mechanism the dispatching
# spec assumed, and which does not exist): that manifest's whole contract is "a NUMBER or a SET
# extracted from a page vs the same value from an HTTP JSON SoT" — every tolerance_type is
# EXACT / BAND / FLOOR / EXACT_SET / EXACT_SUBSTRING_LOWER / FRESH / EXACT_ISO_MINUTE, and the one
# self-referential escape hatch is hardcoded at website-drift-canary.py to a single
# `<h3 class="text-white font-semibold text-sm flex-1">` grep (see its SELF_REFERENCE override).
# "Resolve RFC 9309 user-agent groups and report the effective rule for path /" is not expressible
# in any of them, and forcing it in would have meant a second, weaker copy of the resolver living
# in a YAML row — the exact single-derivation violation the gate was written to avoid.
#
# SINGLE DERIVATION: this wrapper owns NO policy. It runs the committed gate out of the deploy
# checkout at /opt/crypto-quant-signal-mcp, which is a real git tree kept at origin/main by the
# deploy — so the gate AND its allowlist SoT (src/lib/ai-crawler-allowlist.ts) are the same bytes
# CI tested. Nothing is vendored into /opt/algovault-monitoring, so there is no copy to drift and
# no .sha256 to keep honest.
#
# Alert contract: send_telegram.sh OWNS the severity gate, the 24h-per-alert_id cooldown, the
# recommended_wave {NEXT} resolver, and the INERT/DRY_RUN gates. Never re-implement them here.
# For a REPEATED smoke use ALGOVAULT_TG_TEST_INERT=1 (suppresses BEFORE the cooldown gate and
# writes NO marker). DRY_RUN_TG=1 DOES write the marker, so back-to-back dry runs false-green.
#
# Every verdict pages under one alert id, so one page's cooldown would hold back a different one: a
# BREACH the day after an ENDPOINT_DOWN. An OK run therefore calls the wrapper's --clear, and so does
# a run whose verdict is not the last run's (the newest VERDICT= line of this log), before it pages.
# No line, or no readable log: clear, toward noise. The same verdict again keeps the cooldown.
#
# Exit: always 0 on the live path (fail-open — a canary outage must not bounce cron). The VERDICT
# line is the truth; read the token, never the code. `--self-test` is the exception.
#
#   ROBOTS_CANARY_VERDICT=OK | BREACH | ENDPOINT_DOWN | DEFECT | INDETERMINATE
#
# WHICH RED IT IS (OPS-PAGE-TRUTH-W1). The gate checks more than robots.txt, and prints what its RED
# is about: ROBOTS_ALLOWLIST_RED_KINDS=<kinds>. On 2026-12-15 two catalog links answered 500 because
# the database was down, and this canary said BREACH and sent the reader to Cloudflare while all 13
# agents were allowed. Now headline, cause, action and wave id follow the kinds:
#   allowlist (alone or with others) -> BREACH · endpoint -> ENDPOINT_DOWN · only document -> DEFECT
#   no kinds line, or a kind not known here -> BREACH, marked "kind unknown": the worst case, said so.
#
# INDETERMINATE FIRES. A gate that could not verify is indistinguishable from a healthy one at
# exit 0, and this one guards a channel whose loss has no other symptom — so "could not check"
# escalates, bounded by the wrapper's own 24h cooldown, rather than going quiet.
set -uo pipefail

ALERT_ID="ROBOTS_AI_ALLOWLIST"
SEND="${ROBOTS_CANARY_WRAPPER:-/opt/algovault-monitoring/send_telegram.sh}"
LOG="${ROBOTS_CANARY_LOG:-/var/log/robots-ai-allowlist-canary.log}"
GATE="${ROBOTS_CANARY_GATE:-/opt/crypto-quant-signal-mcp/scripts/check-robots-ai-allowlist.mjs}"
NODE_BIN="${ROBOTS_CANARY_NODE:-node}"

log() { printf '%s [%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$ALERT_ID" "$*" | tee -a "$LOG" 2>/dev/null || true; }

# --- the decision, as a pure function of the gate's OUTPUT ------------------------------------
# Extracted ONLY so the self-test can drive it with fixtures. The RED branch is unreachable from
# live state whenever the zone is configured correctly — which is always, right up until the day
# it is not — and an unreachable branch that has never executed is a dark guard.
#
# Gates on the TOKEN, never the exit code: an absent token is INDETERMINATE even at exit 0,
# because that combination means the gate died before it could say anything.
# Echoes: <VERDICT> <detail>
decide() {
  local rc="$1" out="$2" token kinds
  token="$(printf '%s\n' "$out" | sed -n 's/^ROBOTS_ALLOWLIST_VERDICT=\(.*\)$/\1/p' | tail -1)"
  if [ -z "$token" ]; then
    echo "INDETERMINATE gate emitted NO verdict token (rc=$rc) — it died before deciding"; return
  fi
  case "$token" in
    GREEN)         echo "OK gate=GREEN rc=$rc — every allowlisted agent still allowed on /" ;;
    RED)
      kinds="$(printf '%s\n' "$out" | sed -n 's/^ROBOTS_ALLOWLIST_RED_KINDS=\(.*\)$/\1/p' | tail -1)"
      if [ -z "$kinds" ]; then
        echo "BREACH gate=RED rc=$rc — kind unknown: the gate printed no kinds line, so it is older than this canary"; return
      fi
      if printf '%s\n' "$kinds" | tr ',' '\n' | grep -qvx -e allowlist -e endpoint -e document; then
        echo "BREACH gate=RED kinds=$kinds rc=$rc — kind unknown to this canary"; return
      fi
      case ",$kinds," in
        *,allowlist,*) echo "BREACH gate=RED kinds=$kinds rc=$rc — the live file no longer grants our allowlist" ;;
        *,endpoint,*)  echo "ENDPOINT_DOWN gate=RED kinds=$kinds rc=$rc — a link in our API catalog does not answer as it must" ;;
        *)             echo "DEFECT gate=RED kinds=$kinds rc=$rc — a document or header is not what we publish" ;;
      esac ;;
    INDETERMINATE) echo "INDETERMINATE gate=INDETERMINATE rc=$rc — could not verify; not a pass" ;;
    *)             echo "INDETERMINATE gate emitted an UNKNOWN token '$token' (rc=$rc)" ;;
  esac
}

# What the gate measured, for the pages that claim no more than that.
reasons() { printf '%s\n' "$1" | sed -n 's/^REASON: /- /p'; }

# One sentence about the allowlist, counted from the gate's own per-agent lines.
agents() {
  printf '%s\n' "$1" | awk '
    /^ *[A-Za-z-]+: (allowed|DISALLOWED) \(via / { n++; if ($2 == "allowed") a++ }
    END {
      if (!n) print "This run did not read the allowlist."
      else if (a == n) printf "The robots.txt allowlist is intact: %d of %d agents allowed on /.\n", a, n
      else printf "robots.txt allows %d of %d agents on /.\n", a, n
    }'
}

# The page, from the verdict alone: one headline, one cause, one action, one wave id for each.
body() {
  local verdict="$1" detail="$2" evidence="$3"
  case "$verdict" in
    ENDPOINT_DOWN) cat <<EOF
<b>AlgoVault API catalog: a link we publish is down (${verdict})</b>

${detail}

What the gate found:
$(reasons "$evidence")

$(agents "$evidence")

Cause: look at the API and its database, they serve these links. Nothing at the edge needs a change.

Action: on signal-1, check that the app container and Postgres are up (docker ps;
/var/log/algovault-service-restart.log). A database page from the monitor in the same hours is the
same fault: fix that one, and the next daily run clears this.

Verify locally with: npm run check:robots

recommended_wave: OPS-CATALOG-ENDPOINT-RESTORE-W{NEXT}
EOF
      ;;
    DEFECT) cat <<EOF
<b>algovault.com: a discovery document or header is wrong (${verdict})</b>

${detail}

What the gate found:
$(reasons "$evidence")

$(agents "$evidence")

The gate claims no cause. Action: correct what the lines above name, in the repo or the Caddyfile,
then run it again: npm run check:robots

recommended_wave: OPS-DISCOVERY-DOCUMENT-RESTORE-W{NEXT}
EOF
      ;;
    *) cat <<EOF
<b>robots.txt AI-crawler allowlist: ${verdict}</b>

${detail}

algovault.com/robots.txt is the single machine-readable file that decides whether every AI crawler
on earth may ingest our content. A Disallow there is a silent, total, zone-wide loss of the
acquisition channel — no error, no user-visible symptom, nothing else in the stack notices.

Gate output:
${evidence}

Most likely cause if this is RED: Cloudflare's managed robots.txt or "Block AI training bots" was
enabled on the zone, which PREPENDS Disallow rules for exactly the agents we allowlist. That
injection lives at the edge and appears in NO committed file, so no repo test can see it.

Action: this is a DASHBOARD fix, not an auto-recoverable one, and a policy surface is never
mutated by an unattended job. Check the Cloudflare zone: Bots -> "Block AI bots" = Do not block,
and "Manage your robots.txt" = Disable robots.txt configuration. Cloudflare's new AI-bot-policy
defaults land 2026-09-15 and deprecate the legacy control, so a default migration is a live cause.

Verify locally with: npm run check:robots

recommended_wave: OPS-ROBOTS-ALLOWLIST-RESTORE-W{NEXT}
EOF
      ;;
  esac
}

fire() {
  if [ ! -x "$SEND" ]; then
    log "FAIL_OPEN: wrapper not executable at $SEND — operator NOT notified"; return
  fi
  # No redirect to $LOG: one that cannot be opened would keep the page from going out.
  body "$1" "$2" "$3" | "$SEND" "$ALERT_ID" CRITICAL_PERSISTENT - || log "FAIL_OPEN: send_telegram invocation failed"
}

last_verdict() { sed -n "s/^[^ ]* \[$ALERT_ID\] VERDICT=\([A-Z_]*\).*/\1/p" "$LOG" 2>/dev/null | tail -1; }

clear_alert() { # clear_alert <reason>
  if [ ! -x "$SEND" ]; then
    log "FAIL_OPEN: wrapper not executable at $SEND — the alert was not cleared"; return
  fi
  "$SEND" --clear "$ALERT_ID" "$1" </dev/null || log "FAIL_OPEN: send_telegram --clear failed"
}

# --- two-way self-test, vacuity-guarded --------------------------------------------------------
if [ "${1:-}" = "--self-test" ]; then
  fails=(); checked=0
  expect() { # <expected-verdict> <rc> <gate-output> <label>
    local got; got="$(decide "$2" "$3")"; checked=$((checked + 1))
    case "$got" in
      "$1"*) printf '  ✓ %s ⇒ %s\n' "$4" "$1" ;;
      *) printf '  ✗ %s ⇒ expected %s, got: %s\n' "$4" "$1" "$got"; fails+=("$4") ;;
    esac
  }
  echo "--- decision fixtures (must-fire and must-not-fire) ---"
  expect OK            0 'GPTBot: allowed
ROBOTS_ALLOWLIST_VERDICT=GREEN' "gate GREEN — must NOT page"
  expect BREACH        1 'GPTBot: DISALLOWED
REASON: disallowed on /: GPTBot
ROBOTS_ALLOWLIST_RED_KINDS=allowlist
ROBOTS_ALLOWLIST_VERDICT=RED' "an agent disallowed — must page"
  expect BREACH        1 'ROBOTS_ALLOWLIST_RED_KINDS=endpoint,allowlist
ROBOTS_ALLOWLIST_VERDICT=RED' "an agent disallowed beside a dead link — still the breach"
  expect ENDPOINT_DOWN 1 'ROBOTS_ALLOWLIST_RED_KINDS=document,endpoint
ROBOTS_ALLOWLIST_VERDICT=RED' "a dead catalog link, no agent touched"
  expect DEFECT        1 'ROBOTS_ALLOWLIST_RED_KINDS=document
ROBOTS_ALLOWLIST_VERDICT=RED' "only a document or header"
  expect "BREACH gate=RED kinds=endpoint,quota rc=1 — kind unknown" 1 'ROBOTS_ALLOWLIST_RED_KINDS=endpoint,quota
ROBOTS_ALLOWLIST_VERDICT=RED' "a kind this canary does not know — the worst case, marked"
  expect INDETERMINATE 3 'REASON: non-2xx: HTTP 503
ROBOTS_ALLOWLIST_VERDICT=INDETERMINATE' "gate could not verify — must page"
  expect INDETERMINATE 0 'some noise but no token at all' "no token at exit 0 — the dark-guard case"
  expect INDETERMINATE 1 'ROBOTS_ALLOWLIST_VERDICT=BANANA' "unknown token — never read as a pass"
  expect "BREACH gate=RED rc=0 — kind unknown" 0 'ROBOTS_ALLOWLIST_VERDICT=RED' "no kinds line (an older gate), and the token wins over a passing exit code"
  expect OK            9 'ROBOTS_ALLOWLIST_VERDICT=GREEN' "token wins over a failing exit code"

  # The branch that matters most: does a BREACH actually INVOKE the wrapper, with the contract's
  # argument shape? Asserting the verdict string alone leaves the send path unexercised — the
  # exact failure mode (`INVENTORY_LOAD_FAILED … exit 0`) this repo has hit four times.
  echo "--- wrapper invocation ---"
  probe_dir="$(mktemp -d "${TMPDIR:-/tmp}/robots-canary.XXXXXX")"
  trap 'rm -rf "$probe_dir"' EXIT   # BSD mktemp: XXXXXX must be TERMINAL, so use -d + a fixed name inside
  cat > "$probe_dir/fake-send.sh" <<'PROBE'
#!/usr/bin/env bash
printf 'argv=%s|%s|%s\n' "$1" "$2" "$3" > "$CAPTURE"
cat >> "$CAPTURE"
PROBE
  chmod +x "$probe_dir/fake-send.sh"
  bash -c 'SEND="'"$probe_dir"'/fake-send.sh"; export CAPTURE="'"$probe_dir"'/captured.txt"
           '"$(declare -f fire body reasons agents log)"'
           LOG=/dev/null; ALERT_ID=ROBOTS_AI_ALLOWLIST
           fire BREACH "gate=RED — the live file no longer grants our allowlist" "GPTBot: DISALLOWED"' >/dev/null 2>&1
  checked=$((checked + 1))
  if [ ! -s "$probe_dir/captured.txt" ]; then
    echo "  ✗ BREACH did not invoke the wrapper at all"; fails+=("wrapper-invoked")
  else
    grep -q 'argv=ROBOTS_AI_ALLOWLIST|CRITICAL_PERSISTENT|-' "$probe_dir/captured.txt" \
      && echo "  ✓ invoked as: <alert_id> CRITICAL_PERSISTENT - (matches send_telegram.sh usage)" \
      || { echo "  ✗ wrong argv: $(head -1 "$probe_dir/captured.txt")"; fails+=("wrapper-argv"); }
    grep -q 'GPTBot: DISALLOWED' "$probe_dir/captured.txt" \
      && echo "  ✓ body carries the gate's own per-agent evidence" \
      || { echo "  ✗ body lost the gate evidence"; fails+=("wrapper-body"); }
    grep -q 'W{NEXT}' "$probe_dir/captured.txt" \
      || { echo "  ✗ hardcoded wave id — CLAUDE.md requires the OPS-<CLASS>-W{NEXT} template"; fails+=("recommended-wave"); }
    grep -q 'Manage your robots.txt' "$probe_dir/captured.txt" \
      && echo "  ✓ body names the operator action (a dashboard fix, never auto-recovered)" \
      || { echo "  ✗ body lost the remediation"; fails+=("wrapper-remediation"); }
  fi

  echo "--- each verdict names its own cause and its own wave ---"
  red='  GPTBot: allowed (via exact, 1 group)
  CCBot: allowed (via exact, 1 group)
REASON: catalog href https://x.test/a returned HTTP 500'
  say() { checked=$((checked + 1)); if [ "$1" = 1 ]; then printf '  ✓ %s\n' "$2"; else printf '  ✗ %s\n' "$2"; fails+=("$2"); fi; }
  has() { case "$1" in *"$2"*) echo 1 ;; *) echo 0 ;; esac; }
  for v in ENDPOINT_DOWN DEFECT; do
    page="$(body "$v" "detail" "$red")"
    say "$(has "$page" '- catalog href https://x.test/a returned HTTP 500')" "$v carries the gate's reason"
    say "$(has "$page" '2 of 2 agents allowed')" "$v says how many agents are allowed"
    say "$([ "$(has "$page" Cloudflare)$(has "$page" BREACH)" = 00 ] && echo 1 || echo 0)" "$v blames no edge setting"
  done
  say "$(has "$(body ENDPOINT_DOWN d 'REASON: x')" 'did not read the allowlist')" "no agent line, no claim about the allowlist"
  waves="$(for v in BREACH ENDPOINT_DOWN DEFECT; do body "$v" d "$red" | sed -n 's/^recommended_wave: //p'; done)"
  say "$([ "$(printf '%s\n' "$waves" | grep -c '^OPS-[A-Z-]*-W{NEXT}$')" = 3 ] && [ "$(printf '%s\n' "$waves" | sort -u | wc -l | tr -d ' ')" = 3 ] && echo 1 || echo 0)" "three remedies, three templated wave ids"

  echo "--- what the wrapper is told, one daily run after another ---"
  cat > "$probe_dir/recorder.sh" <<'PROBE'
#!/usr/bin/env bash
case "$1 $2" in
  "--clear ROBOTS_AI_ALLOWLIST") printf 'clear;' ;;
  "ROBOTS_AI_ALLOWLIST CRITICAL_PERSISTENT") cat > /dev/null; printf 'page;' ;;
  *) printf 'wrong call: %s;' "$*" ;;
esac >> "$CALLS"
PROBE
  chmod +x "$probe_dir/recorder.sh"
  export CALLS="$probe_dir/calls"
  # Whole runs of this script as cron makes them, `cat` standing in for node. Prints the last run's calls.
  calls_of() { # calls_of <log> <the gate's RED kinds, or GREEN, or GONE>...
    local log="$1" run; shift
    for run in "$@"; do
      : > "$CALLS"; rm -f "$probe_dir/gate"
      case "$run" in
        GONE) ;;
        GREEN) echo ROBOTS_ALLOWLIST_VERDICT=GREEN > "$probe_dir/gate" ;;
        *) printf 'ROBOTS_ALLOWLIST_RED_KINDS=%s\nROBOTS_ALLOWLIST_VERDICT=RED\n' "$run" > "$probe_dir/gate" ;;
      esac
      ROBOTS_CANARY_WRAPPER="$probe_dir/recorder.sh" ROBOTS_CANARY_LOG="$log" ROBOTS_CANARY_GATE="$probe_dir/gate" \
        ROBOTS_CANARY_NODE=cat bash "$0" >> "$probe_dir/cron.log" 2>&1
    done
    cat "$CALLS"
  }
  told() { say "$([ "$2" = "$3" ] && echo 1 || echo 0)" "$1 — told: ${3:-nothing}"; } # told <what> <want> <got>
  told "ENDPOINT_DOWN, then BREACH: clear, then page" "clear;page;" "$(calls_of "$probe_dir/1" endpoint allowlist)"
  told "BREACH, then BREACH: the page call only, the cooldown stays" "page;" "$(calls_of "$probe_dir/2" allowlist allowlist)"
  told "BREACH, then OK: clear, and no page call" "clear;" "$(calls_of "$probe_dir/3" allowlist GREEN)"
  told "BREACH, OK, BREACH: clear, then page" "clear;page;" "$(calls_of "$probe_dir/4" allowlist GREEN allowlist)"
  told "no log yet: clear, then page" "clear;page;" "$(calls_of "$probe_dir/5" allowlist)"
  told "a log that cannot be read: clear, then page, every time" "clear;page;" "$(calls_of "$probe_dir/none/6" allowlist allowlist)"
  told "BREACH, then the gate is gone: clear, then page" "clear;page;" "$(calls_of "$probe_dir/7" allowlist GONE)"
  told "the gate is gone twice: the page call only" "page;" "$(calls_of "$probe_dir/8" GONE GONE)"

  # Vacuity guard: a self-test that asserts nothing must never report a pass.
  if [ "$checked" -lt 28 ]; then
    echo "SELF_TEST_VERDICT=INDETERMINATE — only $checked assertions ran (expected >= 28)"; exit 3
  fi
  if [ "${#fails[@]}" -gt 0 ]; then
    echo "SELF_TEST_VERDICT=FAIL — ${#fails[@]}/$checked: ${fails[*]}"; exit 1
  fi
  echo "SELF_TEST_VERDICT=PASS — $checked assertions (decisions, wrapper path, page bodies, clears)"
  exit 0
fi

# --- live path ---------------------------------------------------------------------------------
LAST="$(last_verdict)"   # read before this run writes its own line
if [ -f "$GATE" ]; then
  OUT="$("$NODE_BIN" "$GATE" 2>&1)"; RC=$?
  RESULT="$(decide "$RC" "$OUT")"
else
  OUT="(no output — script absent)"
  RESULT="INDETERMINATE The gate script is missing at ${GATE}, so the allowlist was NOT checked."
fi
VERDICT="${RESULT%% *}"

# POSITIVE per-run output on EVERY path: a run silently skipped by a load error must not look
# identical to a run that passed. The gate's own per-agent lines go to the log too, so a later
# forensic read can tell WHICH agent moved.
log "VERDICT=$VERDICT ${RESULT#* }"
printf '%s\n' "$OUT" | sed 's/^/    /' | tee -a "$LOG" >/dev/null 2>&1 || true

if [ "$VERDICT" = OK ]; then
  clear_alert "the gate is green"
else
  [ "$VERDICT" = "$LAST" ] || clear_alert "the verdict is now $VERDICT, it was ${LAST:-not known}"
  fire "$VERDICT" "${RESULT#* }" "$OUT"
fi

echo "ROBOTS_CANARY_VERDICT=$VERDICT"
exit 0
