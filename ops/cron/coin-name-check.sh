#!/usr/bin/env bash
# coin-name-check.sh: once a day, does a code go out, and does every contract answer to its name?
# (OPS-COIN-NAMES-W6 CH4)
#
# It gives dist/scripts/coin-name-check.js in the app container its last record and the bot's own log lines, keeps the
# record it prints, and pages what a person must act on. The script judges. This file only adds what the script cannot
# say: that a run gave no record.
#
# Schedule (UTC), one run at a time:
#   24 16 * * * /usr/bin/flock -n /var/lock/algovault-coin-name-check.lock /opt/crypto-quant-signal-mcp/ops/cron/coin-name-check.sh >> /var/log/coin-name-check.log 2>&1
# The naming job runs 16 minutes later, and on a working day the American stocks trade by then, summer and winter. The
# script ends itself after 15 minutes, and this file stops waiting for it after 16. A run that a deploy or a reboot cuts
# short loses nothing: the script only reads.
#
# Each run leaves one line in each of two files on this host:
#   coin-name-check.jsonl    every record. The last one tells the next run since when a contract has no name.
#   canary-results.jsonl     the same record, which the results sync brings to the vault.
#
# COIN_NAMES_ACTION carries the record's `actions`, one key each. Its registry row pages on change: a new item once, an
# open one not again, and a run with none clears it. A run without a record keeps the items of the last one.
#
# The last line is the one COIN_NAME_CHECK_VERDICT: PASS exit 0, FAIL 1, INDETERMINATE 3. Gate on the line.
set -uo pipefail

CTR=crypto-quant-signal-mcp-mcp-server-1
RECORDS="${COIN_NAME_CHECK_RECORDS:-/var/lib/algovault-monitoring/coin-name-check.jsonl}"
RESULT_LOG_DIR="${COIN_NAME_CHECK_RESULT_LOG_DIR:-/opt/algovault-monitoring}"
SEND="${COIN_NAME_CHECK_SEND:-/opt/algovault-monitoring/send_telegram.sh}"
JOURNALCTL="${COIN_NAME_CHECK_JOURNALCTL:-/usr/bin/journalctl}"
DIGEST_LOG="${COIN_NAME_CHECK_DIGEST_LOG:-/var/log/algovault-bot/daily-digest.log}"
LIMIT="${COIN_NAME_CHECK_LIMIT:-16m}"

say() { echo "[coin-name-check] $*"; }

finish() { # verdict
  echo "COIN_NAME_CHECK_VERDICT=$1"
  case "$1" in PASS) exit 0 ;; FAIL) exit 1 ;; *) exit 3 ;; esac
}

send() { # the sender's arguments; the text of a page on stdin
  "$SEND" "$@" || say "ESCALATE_UNSENT: $SEND failed ($*)"
}

tmp="$(mktemp -d "${TMPDIR:-/tmp}/coin-name-check.XXXXXX")" || { say "no temp folder"; finish INDETERMINATE; }
trap 'rm -rf "$tmp"' EXIT

say "$(date -u +%FT%TZ) start"
tail -n 60 "$RECORDS" > "$tmp/history" 2>/dev/null

# What the script reads on stdin: the last record, and the bot's `coin_names_shown` lines of 24 hours. The bot and its
# dispatcher write them to the journal, the daily digest to a file of its own. No line, or no answer: null.
python3 - "$tmp" "$JOURNALCTL" "$DIGEST_LOG" <<'PY' || { say "no record could be made, so nobody is paged"; finish INDETERMINATE; }
import json, subprocess, sys
from datetime import datetime, timedelta, timezone

tmp, journalctl, digest_log = sys.argv[1:4]


def record_in(text):
    try:
        record = json.loads(text)
    except ValueError:
        return None
    good = (isinstance(record, dict) and record.get("v") == 1 and record.get("verdict") in ("PASS", "FAIL", "INDETERMINATE")
            and all(isinstance(record.get(name), list) for name in ("nameless", "off", "actions")))
    return record if good else None


def bot_lines():
    since = datetime.now(timezone.utc) - timedelta(hours=24)
    journal = subprocess.run(
        [journalctl, "-u", "algovault-bot*", "--since", f"@{int(since.timestamp())}", "-o", "cat", "--no-pager", "-q"],
        stdout=subprocess.PIPE, check=True, timeout=60).stdout.decode(errors="replace").split("\n")
    with open(digest_log, encoding="utf-8", errors="replace") as f:
        digest = [line for line in f.read().split("\n") if line[1:20] >= since.strftime("%Y-%m-%d %H:%M:%S")]
    return [line for line in [*journal, *digest] if '"coin_names_shown"' in line] or None


with open(f"{tmp}/history", encoding="utf-8", errors="replace") as f:
    earlier = [record for record in map(record_in, f.read().split("\n")) if record]
try:
    bot = bot_lines()
except (OSError, subprocess.SubprocessError) as e:
    print(f"[coin-name-check] the bot's log: {type(e).__name__}")
    bot = None
with open(f"{tmp}/in", "w", encoding="utf-8") as f:
    json.dump({"last": earlier[-1] if earlier else None, "bot": bot}, f)
PY
timeout -s KILL "$LIMIT" docker exec -i "$CTR" node /app/dist/scripts/coin-name-check.js --check < "$tmp/in" > "$tmp/out"
sed 's/^COIN_NAME_CHECK_VERDICT=/  the script said /' "$tmp/out"

# Makes the record, keeps it in both files, and writes what to send. It ends 0 only when all of that was tried.
python3 - "$tmp" "$RECORDS" "$RESULT_LOG_DIR" <<'PY' || { say "no record could be made, so nobody is paged"; finish INDETERMINATE; }
import json, sys
from datetime import datetime, timezone

tmp, records, result_log_dir = sys.argv[1:4]
CODES = {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3}
KEPT = ("nameless", "off", "actions")
MOST_TEXT = 2700  # Telegram drops a message over 4,096 characters, and the sender puts up to 900 before ours


def of_this_run():
    """The record of a run that ended as it should: one record, then its own verdict as the last line."""
    with open(f"{tmp}/out", encoding="utf-8", errors="replace") as f:
        said = [line for line in f.read().split("\n") if line.strip()]
    found = [line.split("=", 1)[1] for line in said if line.startswith("COIN_NAME_CHECK_RECORD=")]
    try:
        record = json.loads(found[0]) if len(found) == 1 else None
    except ValueError:
        return None
    good = (isinstance(record, dict) and record.get("v") == 1 and record.get("verdict") in CODES
            and all(isinstance(record.get(name), list) for name in KEPT))
    return record if good and said[-1] == "COIN_NAME_CHECK_VERDICT=" + record["verdict"] else None


record = of_this_run()
if record is None:
    print("[coin-name-check] the script gave no record")
    with open(f"{tmp}/in", encoding="utf-8") as f:
        last = json.load(f)["last"] or {}
    now = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    record = {"v": 1, "at": now, "verdict": "INDETERMINATE", "unread": ["the app"], **{name: last.get(name, []) for name in KEPT}}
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
    print(f"[coin-name-check] the record could not be kept in {records}: {type(e).__name__}")
    verdict = "INDETERMINATE"

try:
    sys.path.insert(0, result_log_dir)
    from canary_result_log import append_result
    kept, detail = append_result("coin-name-check", verdict, CODES[verdict], record)
except Exception as e:  # a results file that fails changes neither the verdict nor the page
    kept, detail = False, type(e).__name__
print(f"[coin-name-check] CANARY_RESULT_LOG{'' if kept else '_FAILED'}={detail}")

items, shown = [f"- {a['say'] or a['key']}" for a in record["actions"]], []
while len(shown) < len(items) and len("\n".join(shown + [items[len(shown)]])) <= MOST_TEXT:
    shown.append(items[len(shown)])
if len(shown) < len(items):
    shown.append(f"- and {len(items) - len(shown)} more")
body = ["🛑 COIN_NAMES_ACTION", "Coin names that need a person, each with what to do:", *shown,
        "Log: /var/log/coin-name-check.log on signal-1"]
for name, text in (("body", "\n".join(body) + "\n"), ("keys", " ".join(a["key"] for a in record["actions"])), ("verdict", verdict)):
    with open(f"{tmp}/{name}", "w", encoding="utf-8") as f:
        f.write(text)
PY

if [ -s "$tmp/keys" ]; then
  ALERT_KEYS="$(cat "$tmp/keys")" send COIN_NAMES_ACTION CRITICAL_PERSISTENT - < "$tmp/body"
else
  send --clear COIN_NAMES_ACTION "every name is settled"
fi
finish "$(cat "$tmp/verdict")"
