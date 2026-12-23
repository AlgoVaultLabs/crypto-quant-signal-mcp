#!/usr/bin/env bash
# ops/monitoring/tier-misclassification-canary.sh — the daily listing check: it tells Mr.1 about each finding at most
# twice (OPS-ASSET-CLASS-TOTALITY-W4 CH2; W1 CH3 built it, OPS-TIER-CLASSIFIER-XVENUE-W1 C3 came before that).
#
# WHAT IS A FINDING is not decided here. `dist/scripts/asset-class-totality.js --check`, run INSIDE the app container,
# reads every active exchange's lists through the code that serves customers and prints `FAIL <kind> key=<key> … sees="…"
# decide="…"`; its header lists the kinds. This file remembers what is open, pages, and keeps a record.
#
# ── WHEN IT PAGES (`OPS_TIER_MISCLASSIFICATION`, through send_telegram.sh, page-on-change) ─────────────────────
#   * A finding pages when it is new, and once more when it has been open for 7 days (`<key>@7d`). Then never again,
#     until it was gone and comes back.
#   * Every run hands the pager ALL open keys; `--clear` only when nothing is open. What was paged is the pager's
#     acknowledgement and nothing else: a key it held back (its last page is under 24 h old) or could not deliver is
#     new again on the next run.
#   * An exchange that was not read today keeps its open keys: not reading a list is no proof that it was put right.
#     Not read on two daily runs in a row is a finding of its own: `unread:<EXCHANGE>`.
#   * A run without a verdict (container down, no token) changes no key and pages nothing.
#   * If this file cannot do its bookkeeping while the judge says FAIL, it pages the judge's raw lines without keys,
#     which the pager repeats daily: noise, never silence.
#
# ── VERDICT ───────────────────────────────────────────────────────────────────────────────────────────────────
# One terminal `ASSET_CLASS_TOTALITY_VERDICT=PASS|FAIL|INDETERMINATE` (exit 0 / 1 / 3). Read the TOKEN, never the code.
# FAIL: a finding today, or an exchange unread twice in a row. INDETERMINATE: no finding, but something was not read.
# DRY_RUN=1 runs the real judge against the real state and prints the page and the record it would write. It sends
# nothing and leaves the state and both result logs alone.
#
# ── WHAT IT KEEPS ─────────────────────────────────────────────────────────────────────────────────────────────
#   $STATE        the open keys with their first day and their text, since when an exchange is unread, the labels seen.
#   $OWN_LOG      one record per run, 400 of them: the read `listing-truth-30d` judges these. The shared results log
#                 (canary_result_log.py's own path) gets the same record, but holds only about 13 days.
#   $LOG          one line per run; $LOG.last the judge's newest output, $LOG.last-fail the one behind the newest FAIL.
#   A record: verdict, counts per exchange, open keys, keys paged by this run, how many contracts the gate refuses
#   (null: not looked), exchanges not read, and each label not seen before with how it settled or the key it opened.
#
# ── SCHEDULE: 23 13 * * * (signal-1). Read-only (exchange lists + one public GET); safe to kill; batch weight class.
#
# Usage: tier-misclassification-canary.sh             # the canary (cron)
#        tier-misclassification-canary.sh --self-test # hermetic, two-way, vacuity-guarded
set -uo pipefail

CTR="${TIER_CANARY_APP_CTR:-crypto-quant-signal-mcp-mcp-server-1}"
SEND="${TIER_CANARY_SEND:-/opt/algovault-monitoring/send_telegram.sh}"
LOG="${TIER_CANARY_LOG:-/var/log/tier-misclassification-canary.log}"
STATE="${TIER_CANARY_STATE:-/var/lib/algovault-monitoring/tier-misclassification-state.json}"
OWN_LOG="${TIER_CANARY_OWN_LOG:-/var/lib/algovault-monitoring/tier-misclassification-results.jsonl}"
RESULT_LOG_DIR="${TIER_CANARY_RESULT_LOG_DIR:-/opt/algovault-monitoring}"
DOCKER="${TIER_CANARY_DOCKER:-docker}"   # the self-test's seam; unset in production
ALERT_ID="OPS_TIER_MISCLASSIFICATION"
PAGER_STATE="${ALERT_WRAPPER_STATE_DIR:-/opt/algovault-monitoring/.alert-state}"   # the pager's own seam and default
CANARY="tier-misclassification"
TOKEN="ASSET_CLASS_TOTALITY_VERDICT"
TAG="[tier-canary]"

now() { echo "${TIER_CANARY_NOW:-$(date -u +%Y-%m-%dT%H:%M:%SZ)}"; }
log() { echo "$(now) $TAG $*" >> "$LOG" 2>/dev/null || true; }

# The bookkeeping, one python program with two steps around the pager's call:
#   plan    judge output + state + the pager's acknowledgement -> verdict, keys, page, record; saves the next state
#   settle  reads the acknowledgement again: what it holds now and did not before is what this run paged
# Any exit but 0 means: nothing was planned.
book() { # plan|settle judge_output tmp_dir
  STATE="$STATE" ALERT_ID="$ALERT_ID" PAGER_STATE="$PAGER_STATE" LOG="$LOG" NOW="$(now)" DRY="${DRY_RUN:-0}" \
    python3 - "$@" <<'PYB'
import json, os, re, sys, tempfile
from datetime import date

step, judge_file, tmp = sys.argv[1:4]
STATE, ALERT, LOG, NOW = (os.environ[k] for k in ("STATE", "ALERT_ID", "LOG", "NOW"))
ACK = os.path.join(os.environ["PAGER_STATE"], ALERT + ".ack.json")
MARKER = os.path.join(os.environ["PAGER_STATE"], ALERT + "-last-fired-at")
DRY = os.environ["DRY"] == "1"
TODAY = date.fromisoformat(NOW[:10]).isoformat()
KEY = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:|/@+-]{0,127}$")  # the pager's
LAST, LAST_AFTER_DAYS = "@7d", 7
# Findings that one exchange's own list decides. The others also rest on what other exchanges say.
OF_ONE_LIST = ("unreached", "stock-name", "no-name", "lost", "collision")
SETTLED = ("word", "vote", "held")
RECORD_BYTES = 7900  # canary_result_log refuses a line over 8,192 B; the rest is its own fields
TELEGRAM_UNITS = 4096


def acknowledged():
    """The keys the pager holds as paged, by its own rules; None when it would treat every key as new."""
    try:
        with open(ACK, encoding="utf-8") as fh:
            doc = json.load(fh)
    except Exception:
        return None
    if not isinstance(doc, dict) or not isinstance(doc.get("keys"), list) or doc.get("alert_id") not in (None, ALERT):
        return None
    return set(doc["keys"]) if all(isinstance(k, str) and KEY.match(k) for k in doc["keys"]) else None


def last_fired():
    try:
        with open(MARKER, encoding="utf-8") as fh:
            return fh.read().strip()
    except OSError:
        return None


def put(name, text):
    with open(os.path.join(tmp, name), "w", encoding="utf-8") as fh:
        fh.write(text)


def read_judge():
    """The judge's lines as data. A line it cannot read, or a verdict its lines contradict, is an error."""
    j = {"verdict": "", "venues": {}, "kinds": {}, "found": {}, "unread": {}, "labels": {}, "refused": None, "skipped": []}
    with open(judge_file, encoding="utf-8", errors="replace") as fh:
        lines = fh.read().split("\n")
    waiting, labelled = {}, {}
    for line in lines:
        if line.startswith("ASSET_CLASS_TOTALITY_VERDICT="):
            j["verdict"] = line.split("=", 1)[1].strip()
        elif line.startswith("mode="):
            m = re.search(r"skipped_retired=(\S+)", line)
            j["skipped"] = [s for s in (m.group(1).split(",") if m else []) if s != "none"]
        elif line.startswith("venue="):
            m = re.match(r"venue=(\S+) tradfi=(\d+) crypto=(\d+) lost=(\d+) collisions=(\d+)", line)
            j["venues"][m.group(1)] = dict(zip(("tradfi", "crypto", "lost", "collisions"), map(int, m.groups()[1:])))
        elif line.startswith("listing "):
            j["refused"] = int(re.match(r"listing refused=(\d+)", line).group(1))
        elif line.startswith("UNREAD "):
            m = re.match(r'UNREAD (\S+) reason="([^"]*)"$', line)
            j["unread"][m.group(1)] = m.group(2)
        elif line.startswith(("label ", "OPEN label ")):
            m = re.match(r"(OPEN )?label (?:key=\S+ )?venue=(\S+) tag=(.*)$", line)
            tag, end = json.JSONDecoder().raw_decode(m.group(3))
            by = re.search(r" by=(\w+)", m.group(3)[end:]).group(1)
            (waiting if m.group(1) else j["labels"])[m.group(2) + "|" + tag] = {"how": "waiting" if m.group(1) else by}
        elif line.startswith("FAIL "):
            m = re.match(r'FAIL (\S+) key=(\S+) (.*) sees="([^"]*)" decide="([^"]*)"$', line)
            kind, key, facts, sees, decide = m.groups()
            if not KEY.match(key + LAST):
                raise ValueError("a key the pager would not take")
            j["found"][key] = {"sees": sees, "decide": decide}
            j["kinds"][kind] = j["kinds"].get(kind, 0) + 1
            if kind == "label" and facts.startswith("tag="):
                tag, _ = json.JSONDecoder().raw_decode(facts[4:])
                labelled[key.split(":")[1] + "|" + tag] = {"how": "finding", "key": key}
    j["labels"].update(waiting)
    j["labels"].update(labelled)
    wanted = "FAIL" if j["found"] else "INDETERMINATE" if j["unread"] else "PASS"
    if j["verdict"] != wanted:
        raise ValueError("verdict %s, but its lines say %s" % (j["verdict"], wanted))
    return j


def is_day(text):
    try:
        return isinstance(text, str) and date.fromisoformat(text) is not None
    except ValueError:
        return False


def load_state(acked, notes):
    """Absent or unreadable: what the pager holds as paged is still open, as far as anybody knows."""
    try:
        with open(STATE, encoding="utf-8") as fh:
            s = json.load(fh)
        if (s["version"] == 1 and all(KEY.match(k) and is_day(v["first_seen"]) and isinstance(v["sees"], str) and isinstance(v["decide"], str)
                                      for k, v in s["open"].items())
                and all(is_day(d) for d in s["unread"].values()) and all(isinstance(h, str) for h in s["labels"].values())):
            return s
        raise ValueError("shape")
    except FileNotFoundError:
        pass
    except Exception as e:
        notes.append("state unreadable (%s)" % type(e).__name__)
        try:
            if not DRY:
                os.replace(STATE, STATE + ".unreadable-" + re.sub(r"[^0-9TZ]", "", NOW))
        except OSError:
            pass  # saving will say so
    text = {"first_seen": TODAY, "sees": "still open; what it was is in an earlier page", "decide": "as that page says"}
    return {"open": {k: dict(text) for k in sorted(acked or ()) if not k.endswith(LAST)}, "unread": {}, "labels": {}}


def save_state(state, notes):
    part = None
    try:
        folder = os.path.dirname(STATE) or "."
        os.makedirs(folder, exist_ok=True)
        fd, part = tempfile.mkstemp(dir=folder, prefix=".tier-state.", suffix=".tmp")
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(state, fh, indent=1, sort_keys=True)
        os.chmod(part, 0o644)
        os.replace(part, STATE)
        return True
    except OSError as e:
        notes.append("state NOT saved (%s)" % type(e).__name__)
        if part and os.path.exists(part):
            os.unlink(part)
        return False


def open_today(j, state):
    """(open findings, the keys seen today, since when what is unread): a finding closes only when its lists were read."""
    unread, nothing = j["unread"], "ALL" in j["unread"]
    since = {x: min(TODAY, state["unread"].get(x, TODAY), state["unread"].get("ALL", TODAY)) for x in unread}
    if nothing:
        since.update({x: d for x, d in state["unread"].items() if x not in since})
    seen = dict(j["found"])
    for x, day in since.items():
        if day < TODAY or "unread:" + x in state["open"]:
            what = {"ALL": "no list at all has", "PUBLIC_TOTALS": "the public totals have not"}.get(x, "%s's list has not" % x)
            seen["unread:" + x] = {
                "sees": "%s been read since %s: a call there may be refused or carry the wrong type, and nobody would hear" % (what, day),
                "decide": "did the source move or close, or is our read of it broken? It says: %s" % unread.get(x, unread.get("ALL")),
            }

    def closes(key):
        kind, _, rest = key.partition(":")
        if kind == "unread":
            return not nothing
        return not nothing and rest.split(":")[0] not in unread if kind in OF_ONE_LIST else not unread

    opened = {k: dict(v, **seen.get(k, {})) for k, v in state["open"].items() if k in seen or not closes(k)}
    for k, text in seen.items():
        opened.setdefault(k, dict(text, first_seen=TODAY))
    return opened, seen, since


def new_labels(j, state):
    """The labels whose outcome is news, and the outcomes to remember."""
    known, news = dict(state["labels"]), []
    outcomes = dict(j["labels"])
    if not j["unread"]:
        outcomes.update({x: {"how": "closed"} for x, how in known.items() if how in ("waiting", "finding") and x not in outcomes})
    for x, outcome in outcomes.items():
        before, how = known.get(x), outcome["how"]
        if before == how or (before in SETTLED and how in SETTLED + ("waiting",)):
            continue
        known[x] = how
        news.append(dict(outcome, label=x))
    return news, known


def page_text(new, opened):
    """What a customer sees and what to decide, for each finding that is new; without one, for all that are open."""
    names = list(dict.fromkeys(k[:-len(LAST)] if k.endswith(LAST) else k for k in new)) or list(opened)
    cut = lambda s: s if len(s) <= 400 else s[:399] + "…"
    units = lambda s: len(s.encode("utf-16-le")) // 2
    head = "🛑 %s\nThe daily listing check needs a decision on %d finding%s.\n" % (ALERT, len(names), "" if len(names) == 1 else "s")
    tail = "\nstill open: %d\nLog: %s (the judge's lines: %s.last-fail) · state: %s\nRecommended wave: OPS-ASSET-CLASS-TOTALITY-W{NEXT}\n" % (
        len(opened) - len(names), LOG, LOG, STATE)
    room = TELEGRAM_UNITS - 300 - units(", ".join(sorted(new)[:15])) - units(head) - units(tail)
    blocks = []
    for i, key in enumerate(names):
        days = (date.fromisoformat(TODAY) - date.fromisoformat(opened[key]["first_seen"])).days
        last = " (open for %d days; this is the last page about it)" % days if key + LAST in new else ""
        block = "\n%s%s\n%s\nDecide: %s\n" % (key, last, cut(opened[key]["sees"]), cut(opened[key]["decide"]))
        if units(block) > room:
            blocks.append("\n… and %d more, in %s.last-fail\n" % (len(names) - i, LOG))
            break
        room -= units(block)
        blocks.append(block)
    return head + "".join(blocks) + tail


def fitted(metrics):
    """The record under the writer's limit; what had to go is counted, so that nobody reads a part as the whole."""
    for field in ("open", "labels", "paged"):
        while metrics[field] and len(json.dumps(metrics, separators=(",", ":"))) > RECORD_BYTES:
            metrics[field].pop()
            metrics["dropped"] = dict(metrics.get("dropped", {}))
            metrics["dropped"][field] = metrics["dropped"].get(field, 0) + 1
    return json.dumps(metrics, sort_keys=True, separators=(",", ":"))


if step == "plan":
    notes, j, acked = [], read_judge(), acknowledged()
    state = load_state(acked, notes)
    opened, seen, since = open_today(j, state)
    keys = list(opened)
    for key, finding in opened.items():
        days = (date.fromisoformat(TODAY) - date.fromisoformat(finding["first_seen"])).days
        if key + LAST in (acked or ()) or (key in seen and days >= LAST_AFTER_DAYS):
            keys.append(key + LAST)
    new = [k for k in keys if k not in (acked or ())]
    labels, known = new_labels(j, state)
    verdict = "FAIL" if seen else "INDETERMINATE" if j["unread"] else "PASS"
    saved = DRY or save_state({"version": 1, "updated_at": NOW, "open": opened, "unread": since, "labels": known}, notes)
    metrics = {"verdict": verdict, "venues": j["venues"], "fail_kinds": j["kinds"], "skipped_retired": j["skipped"], "refused": j["refused"],
               "unread": sorted(j["unread"]), "open": sorted(opened), "paged": [], "labels": labels}
    if not saved:
        metrics["state_unsaved"] = True
    put("verdict", verdict)
    put("keys", " ".join(keys))
    put("new", " ".join(new))
    put("page", page_text(new, opened))
    put("metrics", fitted(dict(metrics)))
    put("detail", " ".join(["open=%d new=%d unread=%s" % (len(opened), len(new), ",".join(sorted(j["unread"])) or "none")] + ["· " + n for n in notes]))
    put("plan.json", json.dumps({"keys": keys, "new": new, "acked": acked is not None and sorted(acked), "fired": last_fired(), "metrics": metrics}))
else:
    with open(os.path.join(tmp, "plan.json"), encoding="utf-8") as fh:
        plan = json.load(fh)
    held, metrics = acknowledged() or set(), plan["metrics"]
    metrics["paged"] = [k for k in plan["new"] if k in held]
    fired = last_fired()
    if fired is not None and fired != plan["fired"] and not metrics["paged"]:
        metrics["unkeyed_page"] = True  # a page went out that the pager acknowledged for no key: it will come again
    put("metrics", fitted(metrics))
    put("held", " ".join(k for k in plan["new"] if k not in held))
PYB
}

publish() { # verdict exit_code metrics_json
  if [ "${DRY_RUN:-0}" = 1 ]; then echo "$TAG [DRY_RUN] would publish a $CANARY record: $3"; return 0; fi
  python3 - "$RESULT_LOG_DIR" "$CANARY" "$1" "$2" "$3" "$OWN_LOG" "$(now)" <<'PYREC' 2>/dev/null || echo "$TAG CANARY_RESULT_LOG_FAILED=python_unavailable"
import json, sys
folder, canary, verdict, code, metrics, own, at = sys.argv[1:8]
sys.path.insert(0, folder)
try:
    from canary_result_log import append_result
except Exception as e:
    print(f"[tier-canary] CANARY_RESULT_LOG_FAILED=import:{type(e).__name__}")
    raise SystemExit(0)
metrics = json.loads(metrics) if metrics else {}
for name, where in (("CANARY_RESULT_LOG", {}), ("OWN_RESULT_LOG", {"path": own, "max_lines": 400})):
    ok, detail = append_result(canary, verdict, int(code), metrics, at=at, **where)
    print(f"[tier-canary] {name}={detail}" if ok else f"[tier-canary] {name}_FAILED={detail}")
PYREC
}

finish() { # verdict detail exit_code [metrics_json]
  log "$1 $2"
  publish "$1" "$3" "${4:-}"
  echo "$TAG $(now) $TOKEN=$1 $2"
  exit "$3"
}

# The judge says FAIL and the bookkeeping broke: its raw lines, without keys, so the pager repeats them daily.
raw_page() { # judge_output
  printf '🛑 %s\nThe listing check found something, and the canary could not keep its books. The judge says:\n\n' "$ALERT_ID"
  grep -a '^FAIL ' "$1" | cut -c1-300 | head -8
  printf '\nLog: %s (the judge'"'"'s lines: %s.last-fail)\nRecommended wave: OPS-ASSET-CLASS-TOTALITY-W{NEXT}\n' "$LOG" "$LOG"
}

run_canary() {
  local out rc verdict detail keys held code
  TC_TMP="$(mktemp -d 2>/dev/null || echo "/tmp/tc.$$")"; mkdir -p "$TC_TMP"; out="$TC_TMP/out"
  trap 'rm -rf "$TC_TMP"' EXIT

  # A plain string compare, never `… | grep -q`: under pipefail that can false-miss on SIGPIPE.
  if [ "$("$DOCKER" inspect -f '{{.State.Running}}' "$CTR" 2>/dev/null)" != true ]; then
    finish INDETERMINATE "container $CTR is not running — nothing was judged" 3
  fi

  "$DOCKER" exec "$CTR" node dist/scripts/asset-class-totality.js --check > "$out" 2>&1
  rc=$?
  cp "$out" "$LOG.last" 2>/dev/null || true

  verdict="$(grep -a "^$TOKEN=" "$out" | tail -1 | cut -d= -f2-)"
  case "$verdict" in
    PASS|FAIL|INDETERMINATE) ;;
    *) finish INDETERMINATE "no verdict token in the judge output (rc=$rc)" 3 ;;
  esac

  if ! book plan "$out" "$TC_TMP" 2>"$TC_TMP/err"; then
    detail="judge=$verdict, but the bookkeeping failed: $(tail -1 "$TC_TMP/err" 2>/dev/null | cut -c1-200)"
    [ "$verdict" = FAIL ] || finish INDETERMINATE "$detail" 3 '{"bookkeeping":"failed"}'
    cp "$out" "$LOG.last-fail" 2>/dev/null || true
    raw_page "$out" > "$TC_TMP/page"
    if [ "${DRY_RUN:-0}" = 1 ]; then
      echo "$TAG [DRY_RUN] would send $ALERT_ID without keys:"; cat "$TC_TMP/page"
    else
      ALERT_KEYS="" "$SEND" "$ALERT_ID" CRITICAL_PERSISTENT - < "$TC_TMP/page" 2>>"$LOG" || log "ESCALATE_UNSENT: $SEND did not run"
    fi
    finish FAIL "$detail" 1 '{"bookkeeping":"failed"}'
  fi

  verdict="$(cat "$TC_TMP/verdict")"; detail="judge rc=$rc $(cat "$TC_TMP/detail")"; keys="$(cat "$TC_TMP/keys")"
  case "$verdict" in PASS) code=0 ;; FAIL) code=1; cp "$out" "$LOG.last-fail" 2>/dev/null || true ;; *) code=3 ;; esac

  if [ "${DRY_RUN:-0}" = 1 ]; then
    if [ -z "$keys" ]; then echo "$TAG [DRY_RUN] nothing is open: would --clear $ALERT_ID"
    elif [ ! -s "$TC_TMP/new" ]; then echo "$TAG [DRY_RUN] nothing new, the pager stays silent; open: $keys"
    else echo "$TAG [DRY_RUN] would send $ALERT_ID with ALERT_KEYS=\"$keys\":"; cat "$TC_TMP/page"; fi
    finish "$verdict" "$detail" "$code" "$(cat "$TC_TMP/metrics")"
  fi

  if [ -n "$keys" ]; then
    ALERT_KEYS="$keys" "$SEND" "$ALERT_ID" CRITICAL_PERSISTENT - < "$TC_TMP/page" 2>>"$LOG" || log "ESCALATE_UNSENT: $SEND did not run"
  else
    "$SEND" --clear "$ALERT_ID" "nothing is open" 2>>"$LOG" || log "ESCALATE_UNSENT: $SEND did not run"
  fi
  if book settle "$out" "$TC_TMP" 2>>"$LOG"; then
    held="$(cat "$TC_TMP/held")"
    [ -n "$held" ] && detail="$detail · not delivered yet: $held"
  fi
  finish "$verdict" "$detail" "$code" "$(cat "$TC_TMP/metrics")"
}

# ── two-way self-test, vacuity-guarded ─────────────────────────────────────────────────────────
# Days go by against the REAL send_telegram.sh and the REAL canary_result_log.py beside this file; only docker, the clock
# and the last hop to Telegram are stood in for.
self_test() {
  local me here st checked=0 fails="" n
  me="$0"; here="$(cd "$(dirname "$0")" && pwd)"
  TC_ST="$(mktemp -d 2>/dev/null || echo "/tmp/tc-st.$$")"; mkdir -p "$TC_ST"; st="$TC_ST"
  trap 'rm -rf "$TC_ST"' EXIT
  verdict_of() { checked=$((checked + 1)); if [ "$2" = 1 ]; then echo "SELF-TEST: ok   $1"; else echo "SELF-TEST: FAIL $1 ($3)"; fails="$fails|$1"; fi; }
  ck() { verdict_of "$1" "$([ "$2" = "$3" ] && echo 1)" "got '$2', want '$3'"; }
  has() { verdict_of "$1" "$(grep -qF -- "$3" <<<"$2" && echo 1)" "missing '$3'"; }
  hasnt() { verdict_of "$1" "$(grep -qF -- "$3" <<<"$2" || echo 1)" "unexpected '$3'"; }

  for f in send_telegram.sh canary_result_log.py; do
    [ -r "$here/$f" ] || { echo "SELF_TEST_VERDICT=INDETERMINATE — $f is not beside this script"; return 3; }
  done
  cat > "$st/docker" <<EOF
#!/usr/bin/env bash
case "\$1" in
  inspect) [ -f "$st/stopped" ] && echo false || echo true ;;
  exec) shift; printf '%s\n' "\$@" > "$st/exec.argv"; cat "$st/judge.out"; exit \$(cat "$st/judge.rc" 2>/dev/null || echo 0) ;;
esac
EOF
  # Telegram: keeps the text of a page it takes, answers with the code in $st/http.
  cat > "$st/curl" <<EOF
#!/usr/bin/env bash
code="\$(cat "$st/http" 2>/dev/null || echo 200)"
[ "\$code" = 200 ] && for a in "\$@"; do case "\$a" in text=*) printf '%s\n' "\${a#text=}" > "$st/page"; echo . >> "$st/pages" ;; esac; done
printf '%s' "\$code"
EOF
  # The pager itself, sandboxed; the call it got is kept.
  cat > "$st/send" <<EOF
#!/usr/bin/env bash
printf '%s ALERT_KEYS=%s\n' "\$*" "\${ALERT_KEYS:-}" >> "$st/calls"
export ALERT_WRAPPER_LOG="$st/pager.log" ALERT_WRAPPER_ENV="$st/env" ALERT_REGISTRY_PATH="$st/registry.json" ALERT_WRAPPER_CURL="$st/curl"
export STATUS_MD_PATH="$st/status.md" WAVE_HISTORY_PATH="$st/none" ALGOVAULT_TG_TEST_INERT=0 ALERT_WRAPPER_TODAY=2026-12-01
exec env -u VITEST -u NODE_TEST_CONTEXT -u DRY_RUN_TG bash "$here/send_telegram.sh" "\$@"
EOF
  chmod +x "$st/docker" "$st/curl" "$st/send"
  printf 'TELEGRAM_BOT_TOKEN=selftest\nTELEGRAM_CHAT_ID=0\n' > "$st/env"; : > "$st/status.md"
  registry() { printf '{"alerts":[{"alert_id":"%s"%s}]}\n' "$ALERT_ID" "$1" > "$st/registry.json"; }
  local change=',"page_on":"change","page_on_change":{"review_by":"2027-06-30","decided_by":"t","decided_at":"2026-12-01","reason":"t"}'
  registry "$change"

  fresh() { rm -rf "$st/alert" "$st/state.json"* "$st/own.jsonl" "$st/shared.jsonl" "$st/calls" "$st/page" "$st/pages" "$st/log"* "$st/http"; }
  # One run on that day of December. The last page ages by a day first, unless SAME_DAY=1.
  day() { # <day> <verdict|''> [judge lines...]
    local d="$1" v="$2" l m="$st/alert/$ALERT_ID-last-fired-at"; shift 2
    {
      printf 'mode=check skipped_retired=EDGEX,BITMART\n'
      printf 'venue=BINANCE tradfi=234 crypto=659 lost=0 collisions=0 shadowed=1 denied=0\nvenue=OKX tradfi=222 crypto=289 lost=0 collisions=0 shadowed=0 denied=0\n'
      printf 'conflicts=99 (informational: the own record / first venue is kept)\nlisting refused=0 unreached=0 excused=1 unnamed=0\n'
      for l in "$@"; do printf '%s\n' "$l"; done
      [ -n "$v" ] && printf '%s=%s\n' "$TOKEN" "$v"
    } > "$st/judge.out"
    [ -f "$m" ] && [ "${SAME_DAY:-0}" = 0 ] && echo $(( $(cat "$m") - 86400 )) > "$m"
    : > "$st/calls"; : > "$st/page"
    TIER_CANARY_DOCKER="$st/docker" TIER_CANARY_SEND="$st/send" TIER_CANARY_LOG="$st/log" TIER_CANARY_STATE="${STATE_AT:-$st/state.json}" \
      TIER_CANARY_OWN_LOG="$st/own.jsonl" TIER_CANARY_RESULT_LOG_DIR="$here" CANARY_RESULT_LOG_PATH="$st/shared.jsonl" \
      ALERT_WRAPPER_STATE_DIR="$st/alert" TIER_CANARY_NOW="$(printf '2026-12-%02dT13:23:05Z' "$d")" DRY_RUN="${DRY:-0}" \
      bash "$me" > "$st/run.out" 2>&1
    echo $? > "$st/run.rc"
  }
  tok() { grep -o "$TOKEN=[A-Z]*" "$st/run.out" | tail -1 | cut -d= -f2; }
  pages() { local c; c="$(grep -c . "$st/pages" 2>/dev/null)"; echo "${c:-0}"; }
  # Reads one thing out of a JSON file's last line: field '["metrics"]["paged"]' own.jsonl
  field() { python3 -c 'import json,sys
v = eval("d"+sys.argv[2], {"d": json.loads(open(sys.argv[1]).read().strip().split("\n")[-1] if sys.argv[1].endswith("l") else open(sys.argv[1]).read())})
print(" ".join(v) if isinstance(v, list) and all(isinstance(x, str) for x in v) else json.dumps(v, sort_keys=True))' "$st/$2" "$1" 2>&1 | tail -1; }
  local U='FAIL unreached key=unreached:OKX:FOO-USDT-SWAP name="FOO" sees="our calls on FOO answer for another contract" decide="which contract is FOO?"'
  local V='FAIL lost key=lost:BINANCE:BARUSDT n=1 sees="BAR lost its type" decide="is BAR a stock?"'
  local L='FAIL label key=label:OKX:zz tag="zz" class=UNKNOWN by=none n=1 found=0 for=0 against=0 sees="FOO on OKX has no known type" decide="what does zz mean?"'
  local uO='UNREAD OKX reason="HTTP 503"' uG='UNREAD GATE reason="HTTP 503"'
  local iO='INDETERMINATE unread=OKX open_labels=none'

  # (1) Nothing found: nothing sent, the judge is the totality script in the app container.
  fresh; day 1 PASS
  ck 'pass: token PASS' "$(tok)" PASS
  ck 'pass: exit 0' "$(cat "$st/run.rc")" 0
  ck 'pass: no page' "$(pages)" 0
  has 'pass: nothing is open, so the alert is cleared' "$(cat "$st/calls")" "--clear $ALERT_ID"
  has 'the judge is the totality script, --check' "$(tr '\n' ' ' < "$st/exec.argv")" 'node dist/scripts/asset-class-totality.js --check'
  has 'inside the app container' "$(cat "$st/exec.argv")" 'crypto-quant-signal-mcp-mcp-server-1'
  ck 'the log takes one line per run' "$(grep -c . "$st/log" | tr -d ' ')" 1
  has 'the newest run is always in .last' "$(cat "$st/log.last")" "$TOKEN=PASS"

  # (2) One finding: day 1, day 8, never again; gone and back, it pages again.
  fresh; day 1 FAIL "$U"
  ck 'a finding: token FAIL' "$(tok)" FAIL
  ck 'a finding: exit 1' "$(cat "$st/run.rc")" 1
  ck 'day 1: one page' "$(pages)" 1
  has 'the page names the key, what a customer sees and what to decide' "$(cat "$st/page")" "$(printf 'unreached:OKX:FOO-USDT-SWAP\nour calls on FOO answer for another contract\nDecide: which contract is FOO?')"
  has 'the page counts what else is open' "$(cat "$st/page")" 'still open: 0'
  has 'the page carries the pager’s header, so the keys arrived' "$(cat "$st/page")" 'NEW: unreached:OKX:FOO-USDT-SWAP ·'
  has 'the judge’s lines stay in .last-fail' "$(cat "$st/log.last-fail")" "$U"
  ck 'the record names the key as paged' "$(field '["metrics"]["paged"]' own.jsonl)" 'unreached:OKX:FOO-USDT-SWAP'
  for n in 2 3 4 5 6 7; do day $n FAIL "$U"; done
  ck 'day 2 to 7: silent' "$(pages)" 1
  has 'every run hands over all open keys' "$(cat "$st/calls")" "$ALERT_ID CRITICAL_PERSISTENT - ALERT_KEYS=unreached:OKX:FOO-USDT-SWAP"
  ck 'day 7: paged by this run: nothing' "$(field '["metrics"]["paged"]' own.jsonl)" ''
  day 8 FAIL "$U"
  ck 'day 8: the second page' "$(pages)" 2
  has 'it says that it is the last one' "$(cat "$st/page")" 'unreached:OKX:FOO-USDT-SWAP (open for 7 days; this is the last page about it)'
  ck 'the record names the second key' "$(field '["metrics"]["paged"]' own.jsonl)" 'unreached:OKX:FOO-USDT-SWAP@7d'
  day 9 FAIL "$U"; day 20 FAIL "$U"
  ck 'after day 8: silent for good' "$(pages)" 2
  day 10 INDETERMINATE "$uO" "$iO"; day 11 FAIL "$U"
  ck 'after day 8: an unread day does not bring the last page back' "$(pages)" 2
  day 21 PASS
  ck 'gone: PASS' "$(tok)" PASS
  ck 'gone: the pager holds no key any more' "$([ -e "$st/alert/$ALERT_ID.ack.json" ] && echo yes || echo no)" no
  day 22 FAIL "$U"
  ck 'back: it pages again' "$(pages)" 3
  hasnt 'back: as a new finding' "$(cat "$st/page")" 'last page about it'
  fresh; day 1 FAIL "$U"; day 8 INDETERMINATE "$uO" "$iO"
  ck 'day 8 without its list: the last page waits' "$(pages)" 1
  day 9 FAIL "$U"
  has 'and goes out on the day that saw it again' "$(cat "$st/page")" 'open for 8 days; this is the last page about it'

  # (3) An exchange that was not read keeps its open keys; a list that was read closes its own.
  fresh; day 1 FAIL "$U" "$V" "$L"; day 2 FAIL "$U" "$V" "$L"
  day 3 INDETERMINATE "$uO" "$iO"
  ck 'OKX unread: INDETERMINATE' "$(tok)" INDETERMINATE
  ck 'OKX unread: exit 3' "$(cat "$st/run.rc")" 3
  hasnt 'OKX unread: no clear' "$(cat "$st/calls")" '--clear'
  has 'OKX unread: its key stays open' "$(field '["metrics"]["open"]' own.jsonl)" 'unreached:OKX:FOO-USDT-SWAP'
  hasnt 'BINANCE was read: its key closes' "$(field '["metrics"]["open"]' own.jsonl)" 'lost:BINANCE'
  has 'a label needs every list: its key stays open' "$(field '["metrics"]["open"]' own.jsonl)" 'label:OKX:zz'
  day 4 FAIL "$U" "$L"
  ck 'read again and still there: no page' "$(pages)" 1
  day 5 INDETERMINATE 'UNREAD GATE reason="HTTP 503"' 'INDETERMINATE unread=GATE open_labels=none'
  ck 'another exchange unread: OKX’s own key closes, the label’s stays' "$(field '["metrics"]["open"]' own.jsonl)" 'label:OKX:zz'
  day 6 PASS
  ck 'all read, nothing found: all closed' "$(field '["metrics"]["open"]' own.jsonl)" ''
  local kinds=() k; for k in refused:XT unreached:XT:A stock-name:HL:A no-name:HL:B label:XT:a lost:XT:A collision:XT:A tier:XT:A; do
    kinds+=("FAIL ${k%%:*} key=$k n=1 sees=\"s\" decide=\"d\""); done
  fresh; day 1 FAIL "${kinds[@]}"; day 2 INDETERMINATE "$uG" 'INDETERMINATE unread=GATE open_labels=none'
  ck 'what rests on other lists too waits for all of them' "$(field '["metrics"]["open"]' own.jsonl)" 'label:XT:a refused:XT tier:XT:A'

  # (4) Unread once is no finding, twice in a row is one.
  fresh; day 1 INDETERMINATE "$uO" "$iO"
  ck 'unread once: no page' "$(pages)" 0
  day 1 INDETERMINATE "$uO" "$iO"
  ck 'a second run on the same day is no second day' "$(tok)" INDETERMINATE
  day 2 INDETERMINATE "$uO" "$iO"
  ck 'unread twice in a row: FAIL' "$(tok)" FAIL
  ck 'unread twice in a row: one page' "$(pages)" 1
  has 'the page names the exchange, the day and the reason' "$(cat "$st/page")" "$(printf 'unread:OKX\nOKX'"'"'s list has not been read since 2026-12-01: ')"
  has 'the page passes on the reason' "$(cat "$st/page")" 'It says: HTTP 503'
  day 3 INDETERMINATE "$uO" "$iO"
  ck 'and still unread: silent' "$(pages)" 1
  day 4 PASS
  ck 'read again: closed' "$(field '["open"]' state.json)" '{}'
  day 5 INDETERMINATE "$uO" "$iO"; day 6 PASS; day 7 INDETERMINATE "$uO" "$iO"
  ck 'unread, read, unread: no page' "$(pages)" 1
  fresh; day 1 INDETERMINATE "$uO" "$iO"; day 2 INDETERMINATE 'UNREAD ALL reason="crash"' 'INDETERMINATE unread=ALL open_labels=none'
  has 'a run that read nothing did not read OKX either' "$(field '["metrics"]["open"]' own.jsonl)" 'unread:OKX'
  fresh; day 1 INDETERMINATE 'UNREAD ALL reason="crash"' 'INDETERMINATE unread=ALL open_labels=none'; day 2 INDETERMINATE "$uO" "$iO"
  ck 'nor did it the day before' "$(field '["metrics"]["open"]' own.jsonl)" 'unread:OKX'
  rm "$st/state.json"; day 3 INDETERMINATE "$uO" "$iO"; day 4 INDETERMINATE "$uO" "$iO"
  ck 'the state is lost while OKX is unread: no second page' "$(pages)" 1
  rm "$st/state.json"; day 5 INDETERMINATE 'UNREAD ALL reason="crash"' 'INDETERMINATE unread=ALL open_labels=none'
  ck 'the state is lost and nothing was read: its key stays' "$(field '["metrics"]["open"]' own.jsonl)" 'unread:OKX'
  fresh; day 1 FAIL "$U" "$V"; day 2 INDETERMINATE 'UNREAD ALL reason="crash"' 'INDETERMINATE unread=ALL open_labels=none'
  ck 'a run that read nothing closes nothing' "$(field '["metrics"]["open"]' own.jsonl)" 'lost:BINANCE:BARUSDT unreached:OKX:FOO-USDT-SWAP'

  # (5) A run without a verdict changes no key, calls no pager, and still leaves a record.
  fresh; day 1 FAIL "$U"; cp "$st/state.json" "$st/before.json"
  day 2 ''
  ck 'no token: INDETERMINATE' "$(tok)" INDETERMINATE
  touch "$st/stopped"; day 3 PASS; rm -f "$st/stopped"
  ck 'stopped container: INDETERMINATE' "$(tok)" INDETERMINATE
  ck 'stopped container: exit 3' "$(cat "$st/run.rc")" 3
  ck 'without a verdict the state stays' "$(cmp "$st/state.json" "$st/before.json" 2>&1)" ''
  ck 'without a verdict the pager is not called' "$(cat "$st/calls")" ''
  ck 'without a verdict there is a record' "$(grep -c '"INDETERMINATE"' "$st/own.jsonl")" 2

  # (6) Only the pager's acknowledgement makes a key paged.
  fresh; day 1 FAIL "$U"; SAME_DAY=1 day 2 FAIL "$U" "$V"
  ck 'a page under 24 h old holds the new key back' "$(pages)" 1
  ck 'held back is not paged' "$(field '["metrics"]["paged"]' own.jsonl)" ''
  has 'the log says so' "$(tail -1 "$st/log")" 'not delivered yet: lost:BINANCE:BARUSDT'
  day 3 INDETERMINATE 'UNREAD BINANCE reason="HTTP 503"' 'INDETERMINATE unread=BINANCE open_labels=none'
  ck 'it goes out on the next run, even one that did not read its list' "$(field '["metrics"]["paged"]' own.jsonl)" 'lost:BINANCE:BARUSDT'
  has 'with its text' "$(cat "$st/page")" "$(printf 'BAR lost its type\nDecide: is BAR a stock?')"
  fresh; echo 502 > "$st/http"; day 1 FAIL "$U"
  ck 'a page that Telegram refused is not paged' "$(field '["metrics"]["paged"]' own.jsonl)" ''
  rm -f "$st/http"; day 2 FAIL "$U"
  ck 'it goes out on the next run' "$(field '["metrics"]["paged"]' own.jsonl)" 'unreached:OKX:FOO-USDT-SWAP'
  registry ''; fresh; day 1 FAIL "$U"
  ck 'a page without an acknowledgement is marked: it will repeat' "$(field '["metrics"]["unkeyed_page"]' own.jsonl)" true
  registry "$change"

  # (7) The books are lost, unreadable, or contradict themselves.
  fresh; day 1 FAIL "$U"; rm "$st/state.json"; day 2 FAIL "$U"
  ck 'state lost: what the pager holds is not paged again' "$(pages)" 1
  echo '{"version":1,"open":[]}' > "$st/state.json"; day 3 INDETERMINATE "$uO" "$iO"
  ck 'state unreadable: the pager’s keys stay open' "$(field '["metrics"]["open"]' own.jsonl)" 'unreached:OKX:FOO-USDT-SWAP'
  ck 'state unreadable: kept beside the new one' "$(cat "$st"/state.json.unreadable-* 2>/dev/null)" '{"version":1,"open":[]}'
  fresh; day 1 FAIL 'FAIL odd line without a key'
  ck 'FAIL without a readable finding: FAIL' "$(tok)" FAIL
  has 'and the raw line is paged' "$(cat "$st/page")" 'FAIL odd line without a key'
  ck 'without keys, so that it repeats' "$(cat "$st/calls")" "$ALERT_ID CRITICAL_PERSISTENT - ALERT_KEYS="
  ck 'the record says so' "$(field '["metrics"]["bookkeeping"]' own.jsonl)" '"failed"'
  day 2 PASS "$U"
  ck 'PASS with a FAIL line: INDETERMINATE' "$(tok)" INDETERMINATE
  ck 'PASS with a FAIL line: the pager is not called' "$(cat "$st/calls")" ''
  fresh; STATE_AT="$st/env/state.json" day 1 FAIL "$U"
  ck 'a state that cannot be saved: the finding still pages' "$(pages)" 1
  ck 'a state that cannot be saved: the record says so' "$(field '["metrics"]["state_unsaved"]' own.jsonl)" true

  # (8) Labels: one entry each time the outcome is news.
  fresh; day 1 PASS 'label venue=XT tag="E T F" class=ETF level=tag by=word n=54 found=10 for=10 against=0'
  ck 'a label not seen before: how it settled' "$(field '["metrics"]["labels"]' own.jsonl)" '[{"how": "word", "label": "XT|E T F"}]'
  day 2 PASS 'label venue=XT tag="E T F" class=ETF level=tag by=vote n=54 found=10 for=10 against=0'
  ck 'a label seen before is no news' "$(field '["metrics"]["labels"]' own.jsonl)" ''
  day 3 INDETERMINATE "$uG" 'OPEN label key=label:OKX:5 venue=OKX tag="5" by=none n=9 waits_for=GATE' 'INDETERMINATE unread=GATE open_labels=label:OKX:5'
  ck 'a label that waits for a list' "$(field '["metrics"]["labels"]' own.jsonl)" '[{"how": "waiting", "label": "OKX|5"}]'
  day 4 FAIL "${L//zz/5}"
  ck 'a label that opened a finding: its key' "$(field '["metrics"]["labels"]' own.jsonl)" '[{"how": "finding", "key": "label:OKX:5", "label": "OKX|5"}]'
  day 5 PASS
  ck 'a label that is gone or got its row' "$(field '["metrics"]["labels"]' own.jsonl)" '[{"how": "closed", "label": "OKX|5"}]'

  # (9) The record: the same line in both logs, 400 of them in its own file, never over the writer's limit.
  ck 'both logs hold the same record' "$(tail -1 "$st/shared.jsonl")" "$(tail -1 "$st/own.jsonl")"
  has 'it names the canary' "$(tail -1 "$st/own.jsonl")" '"canary":"tier-misclassification"'
  ck 'it carries the refused count' "$(field '["metrics"]["refused"]' own.jsonl)" 0
  ck 'it carries the counts per exchange' "$(field '["metrics"]["venues"]["OKX"]' own.jsonl)" '{"collisions": 0, "crypto": 289, "lost": 0, "tradfi": 222}'
  ck 'it names the retired exchanges' "$(field '["metrics"]["skipped_retired"]' own.jsonl)" 'EDGEX BITMART'
  ck 'its time is the run’s' "$(field '["at"]' own.jsonl)" '"2026-12-05T13:23:05Z"'
  for n in $(seq 1 399); do echo '{}'; done > "$st/fill"; cat "$st/fill" "$st/own.jsonl" > "$st/own2" && mv "$st/own2" "$st/own.jsonl"
  day 6 INDETERMINATE "$uO" "$iO"
  ck 'its own file keeps 400' "$(grep -c . "$st/own.jsonl")" 400
  ck 'the record names what was not read' "$(field '["metrics"]["unread"]' own.jsonl)" OKX
  local many=() long; long="$(printf 'x%.0s' $(seq 1 90))"
  for n in $(seq 1 90); do many+=("FAIL lost key=lost:OKX:$long$n n=1 sees=\"$long $long $long $long $long\" decide=\"新股 $n?\""); done
  fresh; day 1 FAIL "${many[@]}"
  ck '90 findings: the page went out, whole for Telegram' "$(python3 -c 'import sys; t=open(sys.argv[1], encoding="utf-8").read(); print(0 < len(t.encode("utf-16-le"))//2 <= 4096)' "$st/page")" True
  has '90 findings: the page counts what did not fit' "$(cat "$st/page")" ' more, in '
  ck '90 findings: there is a record' "$(grep -c '"FAIL"' "$st/own.jsonl")" 1
  has '90 findings: it counts what it dropped' "$(field '["metrics"]["dropped"]' own.jsonl)" 'open'

  # (10) DRY_RUN=1: the page and the record it would write; nothing sent, nothing kept.
  fresh; DRY=1 day 1 FAIL "$U"
  ck 'dry run: token FAIL' "$(tok)" FAIL
  has 'dry run: prints the page' "$(cat "$st/run.out")" 'Decide: which contract is FOO?'
  has 'dry run: prints the record' "$(cat "$st/run.out")" '[DRY_RUN] would publish'
  ck 'dry run: calls no pager' "$(cat "$st/calls")" ''
  ck 'dry run: keeps nothing' "$(ls -d "$st/state.json" "$st/own.jsonl" "$st/shared.jsonl" "$st/alert" 2>/dev/null)" ''

  # (11) What the stand-ins above replace: the pager's own paths, and this file's.
  has 'the pager keeps its state where this file looks' "$(cat "$here/send_telegram.sh")" 'STATE_DIR="${ALERT_WRAPPER_STATE_DIR:-/opt/algovault-monitoring/.alert-state}"'
  has 'and its acknowledgement under this name' "$(cat "$here/send_telegram.sh")" 'ACK_FILE="$STATE_DIR/${ALERT_ID}.ack.json"'
  has 'and its marker under this one' "$(cat "$here/send_telegram.sh")" 'MARKER="$STATE_DIR/${ALERT_ID}-last-fired-at"'
  has 'the pager takes the keys this file checks for' "$(cat "$here/send_telegram.sh")" 'KEY_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:|/@+-]{0,127}$")'

  # Vacuity guard: a self-test that asserted nothing must never report a pass.
  if [ "$checked" -lt 105 ]; then
    echo "SELF_TEST_VERDICT=INDETERMINATE — only $checked assertions ran (expected >= 105)"; return 3
  fi
  if [ -n "$fails" ]; then
    echo "SELF_TEST_VERDICT=FAIL — ${fails#|}"; return 1
  fi
  echo "SELF_TEST_VERDICT=PASS — $checked assertions (day 1 + day 8 · gone and back · unread keeps, twice pages · no verdict · held back / refused · lost books · labels · record · dry run)"
  return 0
}

if [ "${1:-}" = "--self-test" ]; then
  self_test; exit $?
fi
run_canary
