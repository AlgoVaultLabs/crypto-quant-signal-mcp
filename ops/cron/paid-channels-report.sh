#!/usr/bin/env bash
# paid-channels-report.sh: one record a day of who paid us, and of where we are listed.
# (OPS-PAID-CHANNELS-REPORT-W1 CH2)
#
# It runs dist/scripts/paid-channels-report.js in the app container, keeps the record, and pages what a person must act
# on. The script judges. This file only adds what the script cannot say: that a run gave no record.
#
# Schedule: 43 7 * * * (UTC). A run takes about 50 s. One that a deploy or a reboot cuts short loses nothing: each row
# it corrects in the payments table is a write of its own, and the next run does the rest.
#
# Each run leaves one line in each of two files on this host:
#   paid-channels-report.jsonl   every record. The script gets the last 60: what was listed before, and what is up.
#   canary-results.jsonl         the same record, which the results sync brings to the vault page.
#
# PAID_CHANNELS_ACTION carries the record's `actions`, one key each. Its registry row pages on change: a new item once,
# an open one not again, and a run with none clears it. Three INDETERMINATE records in a row are an item, `incomplete`.
#
# The last line is the one PAID_CHANNELS_REPORT_VERDICT: PASS exit 0, FAIL 1, INDETERMINATE 3. Gate on the line.
set -uo pipefail

CTR=crypto-quant-signal-mcp-mcp-server-1
RECORDS="${PAID_CHANNELS_RECORDS:-/var/lib/algovault-monitoring/paid-channels-report.jsonl}"
RESULT_LOG_DIR="${PAID_CHANNELS_RESULT_LOG_DIR:-/opt/algovault-monitoring}"
SEND="${PAID_CHANNELS_SEND:-/opt/algovault-monitoring/send_telegram.sh}"

say() { echo "[paid-channels-report] $*"; }

finish() { # verdict
  echo "PAID_CHANNELS_REPORT_VERDICT=$1"
  case "$1" in PASS) exit 0 ;; FAIL) exit 1 ;; *) exit 3 ;; esac
}

send() { # the sender's arguments; the text of a page on stdin
  "$SEND" "$@" || say "ESCALATE_UNSENT: $SEND failed ($*)"
}

tmp="$(mktemp -d "${TMPDIR:-/tmp}/paid-channels.XXXXXX")" || { say "no temp folder"; finish INDETERMINATE; }
trap 'rm -rf "$tmp"' EXIT

say "$(date -u +%FT%TZ) start"
tail -n 60 "$RECORDS" > "$tmp/history" 2>/dev/null
docker exec -i "$CTR" node /app/dist/scripts/paid-channels-report.js --execute --history /dev/stdin < "$tmp/history" > "$tmp/out"
sed 's/^PAID_CHANNELS_REPORT_VERDICT=/  the script said /' "$tmp/out"

# Makes the record, keeps it in both files, and writes what to send. It ends 0 only when all of that was tried.
python3 - "$tmp" "$RECORDS" "$RESULT_LOG_DIR" <<'PY' || { say "no record could be made, so nobody is paged"; finish INDETERMINATE; }
import json, sys
from datetime import datetime, timezone

tmp, records, result_log_dir = sys.argv[1:4]
CODES = {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3}
LOG = "/var/log/paid-channels-report.log on signal-1"
MOST_TEXT = 2700  # Telegram drops a message over 4,096 characters, and the sender puts up to 900 before ours


def lines(name):
    # Never splitlines(): a text in a record may hold a character that ends a line for Python, and for nobody else.
    with open(f"{tmp}/{name}", encoding="utf-8", errors="replace") as f:
        return [line for line in f.read().split("\n") if line.strip()]


def record_in(text):
    try:
        record = json.loads(text)
    except ValueError:
        return None
    good = isinstance(record, dict) and record.get("v") == 1 and record.get("verdict") in CODES and isinstance(record.get("actions"), list)
    return record if good else None


def of_this_run():
    """The record of a run that ended as it should: one record, then its own verdict as the last line."""
    said = lines("out")
    found = [line.split("=", 1)[1] for line in said if line.startswith("PAID_CHANNELS_RECORD=")]
    record = record_in(found[0]) if len(found) == 1 else None
    return record if record and said[-1] == "PAID_CHANNELS_REPORT_VERDICT=" + record["verdict"] else None


earlier = [r for r in map(record_in, lines("history")) if r]
record = of_this_run()
if record is None:
    print("[paid-channels-report] the script gave no record")
    up = earlier[-1]["actions"] if earlier else []
    now = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    record = {"v": 1, "at": now, "verdict": "INDETERMINATE", "unread": ["the app"], "actions": [a for a in up if a["key"] != "incomplete"]}
last_three = [*earlier, record][-3:]
if [r["verdict"] for r in last_three] == ["INDETERMINATE"] * 3:
    silent = ", ".join(record.get("unread", []))
    record["actions"].append({"key": "incomplete", "say": f"The last three reports are incomplete: no answer from {silent}. Read why in {LOG}."})
verdict = record["verdict"]

try:
    with open(records, "ab+") as f:
        line = json.dumps(record, separators=(",", ":")).encode() + b"\n"
        if f.tell() > 0:
            f.seek(-1, 2)
            if f.read(1) != b"\n":  # an earlier line was cut short: it must not take this one with it
                line = b"\n" + line
        f.write(line)
except OSError as e:
    print(f"[paid-channels-report] the record could not be kept in {records}: {type(e).__name__}")
    verdict = "INDETERMINATE"

try:
    sys.path.insert(0, result_log_dir)
    from canary_result_log import append_result
    kept, detail = append_result("paid-channels-report", verdict, CODES[verdict], record)
except Exception as e:  # a results file that fails changes neither the verdict nor the page
    kept, detail = False, type(e).__name__
print(f"[paid-channels-report] CANARY_RESULT_LOG{'' if kept else '_FAILED'}={detail}")

items, shown = [f"- {a['say'] or a['key']}" for a in record["actions"]], []
while len(shown) < len(items) and len("\n".join(shown + [items[len(shown)]])) <= MOST_TEXT:
    shown.append(items[len(shown)])
if len(shown) < len(items):
    shown.append(f"- and {len(items) - len(shown)} more")
body = ["🛑 PAID_CHANNELS_ACTION", "Open items about our paid tools, each with what to do:", *shown,
        "The whole report: Claude files/paid-channels-report.md in the vault, after the next results sync.", f"Log: {LOG}"]
for name, text in (("body", "\n".join(body) + "\n"), ("keys", " ".join(a["key"] for a in record["actions"])), ("verdict", verdict)):
    with open(f"{tmp}/{name}", "w", encoding="utf-8") as f:
        f.write(text)
PY

if [ -s "$tmp/keys" ]; then
  ALERT_KEYS="$(cat "$tmp/keys")" send PAID_CHANNELS_ACTION CRITICAL_PERSISTENT - < "$tmp/body"
else
  send --clear PAID_CHANNELS_ACTION "nothing needs a person"
fi
finish "$(cat "$tmp/verdict")"
