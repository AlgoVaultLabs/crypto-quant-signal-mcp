#!/usr/bin/env python3
"""client-route-switch.py — moves a client row between its setup steps and the safe line.

Built by OPS-CLIENT-ROUTE-AUTO-SWITCH-W1. The public pages show each AI client either its own setup
steps (`ok`) or one line that is true for every client (`safe`). client-claim-freshness.py counts, per
row, the nights its vendor page failed us. This script turns three of them into a request for the safe
line and a confirmed night into a request for the steps, and it checks that the pages people see
followed. Nobody has to act on a switch; a page is sent only when one did not arrive.

── The chain it stands in ───────────────────────────────────────────────────────────────────
  1. client-claim-freshness.py (02:17 UTC) writes the failed nights to its state file.
  2. this script pushes client-route-request.json to main: one file, a request and not a change.
  3. .github/workflows/client-route-switch.yml checks the request again, writes the pages' record,
     renders the pages, runs the full suite and every pre-deploy gate, pushes and deploys.
  4. this script reads the live pages again on its next runs.

── Words ────────────────────────────────────────────────────────────────────────────────────
  WANTED  `safe` at three failed nights; `ok` right after a confirmed night, for a row whose record says
          `by: nightly`; otherwise what the record on main says. One function, wanted().
  LIVE    the marker beside the client on the pages visitors get, never the record on main: a deploy can
          fail after the record changed. A client that only the README lists has no page to read, and
          its line in the README is written in the same commit as the record, so its record is read.
  DUE     wanted is not live. The clock starts at the first run that sees it.

── What it refuses ──────────────────────────────────────────────────────────────────────────
  * It never asks for a row set `by: hand`. Such a row still becomes due at three failed nights, so it
    is paged: a person decided it, a person changes it.
  * More than three rows due for the safe line at once looks like a fault on our side (a network, a
    parser), so it asks for none of them and the page says so.
  * It asks for nothing it could not verify: a nightly result that is missing, broken, over 36 hours old
    or that judged no row, a record or a live page it cannot read.
  * push() refuses a commit that changes any path but the request file. The key it uses is the one the
    weekly funnel snapshot has, and this file is all this script may write with it. Everything it reads
    comes over HTTPS without a key, into its own bare clone. It never touches the deploy root.

A request is pushed once, and once more after two hours if the pages lag. Then a person is needed.

── The page: CLIENT_CLAIM_DRIFT ─────────────────────────────────────────────────────────────
Two causes. A row has been due for more than 4 hours, whatever the reason; the page names the row, what is
wanted, what is live and the last step reached. Or the last usable nightly result is more than 48
hours old: two missed nights page, one never does, and a single vendor page that cannot be read is not a
cause. It is cleared on every run in which nothing is due and the nightly result is usable. The wrapper
owns the cooldown.
A script that crashes cannot page. So the state file keeps the last full run, one that read all three
sources, with the rows settled on the safe line: live there and not due. A row due for its steps is not
settled, because its return may land after this script went silent. client-claim-freshness.py sends this
same page when a row stood at three failed nights and no full run came after. Only this script clears it.

Verdict token: exactly one terminal
`CLIENT_ROUTE_SWITCH_VERDICT=IN_SYNC|REQUESTED|WAITING|OVERDUE|INDETERMINATE`.
  IN_SYNC        every row that could be judged is live as wanted.
  REQUESTED      this run pushed a request.
  WAITING        a row is due, for no more than 4 hours. In `observe` this is also "would ask".
  OVERDUE        a row is due for more than 4 hours; the page was handed over.
  INDETERMINATE  something it needs could not be read. Exit 3; the other four exit 0.

── Modes ────────────────────────────────────────────────────────────────────────────────────
  observe        (default) works everything out, pages and clears, pushes nothing.
  act            pushes too.
  --self-test    hermetic: local git repositories in a temp directory, no network, no wrapper.

── Env / test seams ─────────────────────────────────────────────────────────────────────────
  CLIENT_CLAIM_STATE          the checker's state file
  CLIENT_ROUTE_SWITCH_STATE   this script's state file
  CLIENT_ROUTE_SWITCH_CLONE   this script's own clone
  TG_WRAPPER                  the alert wrapper; ALGOVAULT_TG_TEST_INERT=1 makes the real one inert

Cron: 43 6-12 * * * under flock, stdout to the log. The first run is after the checker's and before most
of the working day; seven runs cover the 4 hours a switch may take.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ALERT_ID = "CLIENT_CLAIM_DRIFT"
WRAPPER = os.environ.get("TG_WRAPPER", "/opt/algovault-monitoring/send_telegram.sh")
LOG = "/var/log/algovault-client-route-switch.log"

LIB = "/var/lib/algovault-monitoring"
CHECKER_STATE = os.environ.get("CLIENT_CLAIM_STATE", LIB + "/client-claim-freshness-state.json")
STATE = os.environ.get("CLIENT_ROUTE_SWITCH_STATE", LIB + "/client-route-switch-state.json")
CLONE = os.environ.get("CLIENT_ROUTE_SWITCH_CLONE", LIB + "/client-route-switch-clone")

FETCH_URL = "https://github.com/AlgoVaultLabs/crypto-quant-signal-mcp.git"
# The ssh alias of the weekly funnel snapshot (scripts/commit-funnel-snapshot.sh). For the push only.
PUSH_URL = "github-funnel:AlgoVaultLabs/crypto-quant-signal-mcp.git"
MAIN = "refs/heads/main"
RECORD_PATH = "src/lib/integrations-data/client-route-state.json"
REQUEST_PATH = "ops/monitoring/client-route-request.json"
AUTHOR = {"NAME": "AlgoVault Client Route Switch", "EMAIL": "algovault@hetzner.local"}

LIVE_PAGES = ("https://algovault.com/integrations", "https://algovault.com/")
MARKER_RE = re.compile(r'data-client="([a-z0-9-]+)" data-route-state="(ok|safe)"')
# Clients that no page of ours shows: the README lists them, rendered in the commit that changes the
# record. tests/unit/client-route-switch.test.ts holds this to the record and the two pages.
README_ONLY = ("any-other", "continue", "windsurf")

CHECKER_SCHEMA = 3
STATE_SCHEMA = 1
RECORD_SCHEMA = 1
OK, SAFE = "ok", "safe"
NIGHTLY = "nightly"

# The closed list of reasons for a failed row, word for word what the digest and the record show. The
# same list is in scripts/apply-client-route-request.mjs; the test holds the two together.
REASONS = (
    "its page no longer has the command we print",
    "its page is gone",
    "its page now uses another name",
    "its page could not be read for 150 days",
    "a planned one-day test",
)
WHY_OK = "its setup page matches our steps"

NIGHTS_TO_SAFE = 3    # threshold-exempt: Mr.1's rule, three failed nights; a policy, not a measurement
MAX_SAFE_AT_ONCE = 3  # threshold-exempt: a safety stop on how many rows one run may take down
MAX_ATTEMPTS = 2      # threshold-exempt: one push and one retry, then a person
OVERDUE_AFTER = timedelta(hours=4)
RETRY_AFTER = timedelta(hours=2)
RESULT_MAX_AGE = timedelta(hours=36)
UNUSABLE_AFTER = timedelta(hours=48)
PUSH_PAUSES = (0, 5, 15)  # seconds before each try
READ_PAUSES = (0, 5, 15)

RECOMMENDED_WAVE = "OPS-CLIENT-ROUTE-AUTO-SWITCH-W{NEXT}"


class Unknown(Exception):
    """Something this run needs could not be read. Never a finding about a row."""


class Refused(Exception):
    """A push this script must never make."""


def log(msg):
    print("[%s] %s" % (time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), msg), flush=True)


def clock():
    """Now, to the minute: seven runs at :43 are then whole hours apart, whatever second cron starts at."""
    return datetime.now(timezone.utc).replace(second=0, microsecond=0)


def iso(t):
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def when(text):
    return datetime.strptime(text, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)


def shown(t):
    return t.strftime("%Y-%m-%d %H:%M UTC")


def rows_of(n):
    return "%d client row%s" % (n, "" if n == 1 else "s")


# ── what the nightly check found ──────────────────────────────────────────────────────────────

def read_nightly(now):
    """{ts, nights{slug: entry}}, or Unknown when the result may not be used."""
    try:
        doc = json.loads(Path(CHECKER_STATE).read_text(encoding="utf-8"))
        if doc["schema"] != CHECKER_SCHEMA:
            raise Unknown("the nightly result has schema %r, not %d" % (doc["schema"], CHECKER_SCHEMA))
        ts, judged, total = when(doc["ts"]), doc["judged"], doc["row_count"]
        nights = {key.split("/", 1)[1]: {"failed": int(n["failed"]), "why": n["why"],
                                         "sourceGone": n["sourceGone"] is True}
                  for key, n in doc["nights"].items()}
    except FileNotFoundError:
        raise Unknown("there is no nightly result at %s" % CHECKER_STATE)
    except (OSError, ValueError, KeyError, TypeError, IndexError, AttributeError) as e:
        raise Unknown("the nightly result cannot be read (%s: %s)" % (type(e).__name__, e))
    if now - ts > RESULT_MAX_AGE:
        raise Unknown("the nightly result is from %s, over %d hours old"
                      % (shown(ts), RESULT_MAX_AGE.total_seconds() // 3600))
    if not total or not judged:
        raise Unknown("the nightly check of %s judged none of its %s row(s): %s"
                      % (shown(ts), total, doc.get("reason")))
    return {"ts": ts, "nights": nights}


# ── the record on main, and the request that goes there ───────────────────────────────────────

def git(*args, data=None, env=None):
    """git in this script's own bare clone. Every inherited GIT_* variable is dropped: one of them could
    point the command at another repository."""
    clean = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    clean.update({"GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C",
                  "GIT_SSH_COMMAND": "ssh -o BatchMode=yes -o ConnectTimeout=20"}, **(env or {}))
    proc = subprocess.run(["git", "--git-dir", CLONE, *args], input=data, env=clean, timeout=600,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8")
    if proc.returncode:
        said = (proc.stderr or proc.stdout).strip().splitlines()
        raise subprocess.SubprocessError("git %s: %s" % (args[0], said[-1] if said else "exit %d" % proc.returncode))
    return proc.stdout


def fetch_main():
    if not Path(CLONE, "HEAD").exists():
        git("init", "-q", "--bare")
    git("fetch", "-q", "--no-tags", "--depth", "1", FETCH_URL, "+%s:%s" % (MAIN, MAIN))


def read_record():
    """{slug: {state, by}} from main as it is now, or Unknown."""
    try:
        fetch_main()
        doc = json.loads(git("show", "%s:%s" % (MAIN, RECORD_PATH)))
        rows = {slug: {"state": r["state"], "by": r["by"]} for slug, r in doc["rows"].items()}
        if doc["schema_version"] != RECORD_SCHEMA or not rows:
            raise Unknown("the record on main has schema %r and %d row(s)" % (doc["schema_version"], len(rows)))
        bad = sorted(s for s, r in rows.items() if r["state"] not in (OK, SAFE) or r["by"] not in (NIGHTLY, "hand"))
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError) as e:
        raise Unknown("the record on main cannot be read (%s)" % e)
    if bad:
        raise Unknown("the record on main has no usable state for %s" % ", ".join(bad))
    return rows


def build_commit(path, body, message):
    """A commit on top of main that changes one path. Built without a working tree, so nothing that lies
    around on this host can get into it."""
    who = {"GIT_%s_%s" % (role, k): v for role in ("AUTHOR", "COMMITTER") for k, v in AUTHOR.items()}
    blob = git("hash-object", "-w", "--stdin", data=body).strip()
    with tempfile.TemporaryDirectory() as tmp:
        index = {"GIT_INDEX_FILE": os.path.join(tmp, "index")}
        git("read-tree", MAIN, env=index)
        git("update-index", "--add", "--cacheinfo", "100644,%s,%s" % (blob, path), env=index)
        tree = git("write-tree", env=index).strip()
    return git("commit-tree", tree, "-p", MAIN, "-m", message, env=who).strip()


def push(commit):
    """The only push in this file. One commit on top of main, and in it the request file alone."""
    changed = [p for p in git("diff-tree", "-r", "-z", "--no-renames", "--name-only", MAIN, commit).split("\0") if p]
    if changed != [REQUEST_PATH] or git("rev-parse", commit + "^") != git("rev-parse", MAIN):
        raise Refused("a push may change %s and nothing else; this one changes %s" % (REQUEST_PATH, changed))
    git("push", "-q", PUSH_URL, "%s:%s" % (commit, MAIN))


def request_text(request):
    return json.dumps(request, indent=2, ensure_ascii=False) + "\n"


def push_request(request):
    """Push the request; main may move between the fetch and the push, so each try starts from main as it
    is. Returns what happened, in words for the log."""
    body = request_text(request)
    subject = "chore(client-routes): request %s (attempt %d)" % (
        ", ".join("%s -> %s" % (s, r["state"]) for s, r in sorted(request["rows"].items())), request["attempt"])
    for n, pause in enumerate(PUSH_PAUSES, 1):
        time.sleep(pause)
        try:
            fetch_main()
            if git("ls-tree", "--name-only", MAIN, REQUEST_PATH) and git("show", "%s:%s" % (MAIN, REQUEST_PATH)) == body:
                return "main has it already"
            commit = build_commit(REQUEST_PATH, body, subject)
            push(commit)
            return "pushed as %s" % commit[:12]
        except (OSError, subprocess.SubprocessError) as e:
            log("PUSH: try %d of %d failed (%s)" % (n, len(PUSH_PAUSES), e))
            if n == len(PUSH_PAUSES):
                raise


# ── the pages visitors get ────────────────────────────────────────────────────────────────────

def fetch_page(url):
    req = urllib.request.Request(url, headers={"User-Agent": "algovault-client-route-switch/1.0"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode("utf-8", "replace")


def read_live():
    """{slug: ok | safe | mixed} from the markers on the live pages, or Unknown."""
    seen = {}
    for url in LIVE_PAGES:
        for n, pause in enumerate(READ_PAUSES, 1):
            time.sleep(pause)
            try:
                body = fetch_page("%s?cb=%d" % (url, time.time()))
                break
            except (OSError, ValueError) as e:  # URLError and HTTPError are OSErrors
                if n == len(READ_PAUSES):
                    raise Unknown("%s cannot be read (%s)" % (url, e))
        markers = MARKER_RE.findall(body)
        if not markers:
            raise Unknown("%s carries no client marker" % url)
        for slug, state in markers:
            seen.setdefault(slug, set()).add(state)
    return {slug: states.pop() if len(states) == 1 else "mixed" for slug, states in seen.items()}


# ── the decision ──────────────────────────────────────────────────────────────────────────────

def wanted(night, rec):
    """What the pages should show, or None when nothing readable says. The only place this is decided."""
    if night and night["failed"] >= NIGHTS_TO_SAFE:
        return SAFE
    if rec is None:
        return None
    if night and night["failed"] == 0 and rec["by"] == NIGHTLY:
        return OK
    return rec["state"]


def live_of(slug, record, live):
    """What a visitor sees for the client, or None when it could not be read."""
    if slug in README_ONLY:
        return record[slug]["state"] if record else None
    return live.get(slug, "absent") if live is not None else None


def find_due(nightly, record, live, before, now):
    """{slug: {wanted, live, since}}. A row that was due and cannot be judged now stays due, and no clock
    starts on a page nobody could read unless the record itself still has to change."""
    nights = nightly["nights"] if nightly else {}
    due = {}
    for slug in sorted(set(record) if record else set(nights) | set(before)):
        rec, was = record[slug] if record else None, before.get(slug)
        want = wanted(nights.get(slug), rec) if nightly or not was else None
        want = want or (was["wanted"] if was else None)
        shows = live_of(slug, record, live)
        if want is None or shows == want:
            continue
        same = was and was["wanted"] == want
        if shows is None and not same and (rec is None or rec["state"] == want):
            continue
        due[slug] = {"wanted": want, "live": shows, "since": was["since"] if same else iso(now)}
    return due


def too_many(due):
    """How many rows want the safe line, when that is more than one run may take down; else 0."""
    n = sum(d["wanted"] == SAFE for d in due.values())
    return n if n > MAX_SAFE_AT_ONCE else 0


def ask_for(due, nightly, record, last, now):
    """The rows a request may name, as the request writes them."""
    if too_many(due):
        return {}
    out = {}
    for slug, d in due.items():
        rec, night = record[slug], nightly["nights"].get(slug)
        if rec["by"] != NIGHTLY or (rec["state"] == d["wanted"] and not asked_for(slug, d, last)):
            continue  # a person's row; or a change on main we never asked for, on its way or stuck
        if d["wanted"] == OK:
            out[slug] = {"state": OK, "since": iso(now)[:10], "why": WHY_OK, "sourceGone": False}
        elif night and night["why"] in REASONS:
            out[slug] = {"state": SAFE, "since": iso(now)[:10], "why": night["why"], "sourceGone": night["sourceGone"]}
    return out


def asked_for(slug, d, last):
    return bool(last) and last["rows"].get(slug, {}).get("state") == d["wanted"]


def next_request(ask, last, now):
    """The request to push now, or None. Asking for the same rows again is the retry, in the same words;
    anything new is a new request."""
    if not ask:
        return None
    if last and all(last["rows"].get(slug, {}).get("state") == row["state"] for slug, row in ask.items()):
        if last["attempt"] >= MAX_ATTEMPTS or now - when(last["at"]) < RETRY_AFTER:
            return None
        return {"attempt": last["attempt"] + 1, "rows": {slug: last["rows"][slug] for slug in ask}}
    return {"attempt": 1, "rows": ask}


def last_step(slug, d, seen):
    """How far this row's switch got, for the person who has to finish it."""
    rec, night = (seen["record"] or {}).get(slug), ((seen["nightly"] or {}).get("nights") or {}).get(slug)
    last = seen["request"]
    asked = asked_for(slug, d, last)
    if rec is None:
        return seen["unread"]["record"]
    if rec["state"] == d["wanted"]:
        return "main has the change, the live pages do not%s" % (
            " (asked for %s, attempt %d of %d)" % (shown(when(last["at"])), last["attempt"], MAX_ATTEMPTS) if asked else "")
    if rec["by"] != NIGHTLY:
        return "none; its state is set by hand, so no program may change it"
    if asked:
        return "request pushed %s, attempt %d of %d; main has not changed" % (
            shown(when(last["at"])), last["attempt"], MAX_ATTEMPTS)
    if seen["unread"]:
        return "no request, because %s" % "; ".join(seen["unread"].values())
    if seen["too_many"]:
        return "no request; %d rows want the safe line at once, and more than %d looks like a fault on our side" % (
            seen["too_many"], MAX_SAFE_AT_ONCE)
    if seen["push_failed"]:
        return "the request could not be pushed (%s)" % seen["push_failed"]
    if d["wanted"] == SAFE and night and night["why"] not in REASONS:
        return "no request; the check gave a reason that is not on the list: %s" % night["why"]
    return "no request; the switch runs in observe, which pushes nothing"


# ── the page ──────────────────────────────────────────────────────────────────────────────────

STATE_WORDS = {OK: "its setup steps", SAFE: "the safe line", "mixed": "both, on different pages",
               "absent": "nothing, its marker is missing", None: "unknown, the pages could not be read"}


def build_body(overdue, seen, unusable_since):
    lines = ["\U0001F6D1 %s" % ALERT_ID, ""]
    if overdue:
        lines += ["%s on the public setup pages did not switch within %d hours."
                  % (rows_of(len(overdue)), OVERDUE_AFTER.total_seconds() // 3600),
                  "Affected row slug%s: %s" % ("" if len(overdue) == 1 else "s", ", ".join(overdue)), ""]
        for slug, d in overdue.items():
            night = ((seen["nightly"] or {}).get("nights") or {}).get(slug)
            why = " (%s)" % night["why"] if night and night["failed"] and d["wanted"] == SAFE else ""
            lines += ["  %s" % slug,
                      "    wanted: %s%s" % (STATE_WORDS[d["wanted"]], why),
                      "    live: %s" % STATE_WORDS[d["live"]],
                      "    due since: %s" % shown(when(d["since"])),
                      "    last step reached: %s" % last_step(slug, d, seen)]
        lines.append("")
    if unusable_since:
        lines += ["The nightly client check has had no usable result since %s." % shown(unusable_since),
                  "Last answer: %s" % seen["unread"].get("nightly", "none"),
                  "Until it has one, no row can switch by itself.", ""]
    lines += ["Action: dispatch %s via Cowork -> Claude Code" % RECOMMENDED_WAVE, "Source log: %s" % LOG]
    return "\n".join(lines)


def tell(args, body=None):
    """Hand a fire or a clear to the wrapper, which owns severity, cooldown and the inert switch."""
    with open(os.devnull, "rb") as devnull:
        feed = {"input": body.encode("utf-8")} if body is not None else {"stdin": devnull}
        proc = subprocess.run([WRAPPER, *args], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60, **feed)
    log("wrapper %s exit=%d out=%s" % (args[0], proc.returncode, proc.stdout.decode("utf-8", "replace").strip()[:160]))


def fire(body):
    tell([ALERT_ID, "CRITICAL_PERSISTENT", "-"], body)


def clear(reason):
    tell(["--clear", ALERT_ID, reason])


# ── one run ───────────────────────────────────────────────────────────────────────────────────

def read_state(now):
    """This script's memory. Without a readable one the 48-hour clock starts now, so a fresh install or
    a lost file never pages."""
    try:
        doc = json.loads(Path(STATE).read_text(encoding="utf-8"))
        if doc["schema"] != STATE_SCHEMA:
            raise ValueError("schema %r" % doc["schema"])
        due = {slug: {"wanted": d["wanted"], "since": iso(when(d["since"]))} for slug, d in doc["due"].items()}
        last = doc["request"]
        if last is not None:
            last = {"attempt": int(last["attempt"]), "at": iso(when(last["at"])),
                    "rows": {slug: dict(r, state=r["state"]) for slug, r in last["rows"].items()}}
        full = doc["full_run"]
        if full is not None:
            full = {"at": iso(when(full["at"])), "safe": list(full["safe"])}
        return {"last_usable": when(doc["last_usable"]), "due": due, "request": last, "full_run": full}
    except FileNotFoundError:
        log("STATE: none yet; the clock of the nightly result starts now")
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:
        log("STATE: unreadable (%s: %s); starting over from now" % (type(e).__name__, e))
    return {"last_usable": now, "due": {}, "request": None, "full_run": None}


def write_state(last_usable, due, request, full_run):
    doc = {"schema": STATE_SCHEMA, "last_usable": iso(last_usable),
           "due": {slug: {"wanted": d["wanted"], "since": d["since"]} for slug, d in due.items()}, "request": request,
           "full_run": full_run}
    tmp = "%s.tmp" % STATE
    Path(tmp).write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, STATE)


def run(mode, now):
    """One pass. Returns the verdict."""
    log("START mode=%s now=%s" % (mode, iso(now)))
    before, unread, found = read_state(now), {}, {}
    for name, read in (("nightly", lambda: read_nightly(now)), ("record", read_record), ("live", read_live)):
        try:
            found[name] = read()
        except Unknown as e:
            found[name], unread[name] = None, str(e)
            log("UNREAD %s: %s" % (name, e))
    nightly, record, live = found["nightly"], found["record"], found["live"]
    if nightly and record:
        for slug in sorted(set(nightly["nights"]) - set(record)):
            log("NOTE: the nightly check has a row the record does not: %s" % slug)

    last_usable = nightly["ts"] if nightly else before["last_usable"]
    due = find_due(nightly, record, live, before["due"], now)
    last = before["request"]
    if not any(asked_for(slug, d, last) for slug, d in due.items()):
        last = None  # everything we asked for has arrived, or is no longer wanted

    seen = {"nightly": nightly, "record": record, "unread": unread, "request": last,
            "too_many": too_many(due), "push_failed": None}
    pushed = False
    if due and not unread:
        request = next_request(ask_for(due, nightly, record, last, now), last, now)
        if request and mode != "act":
            log("WOULD REQUEST (observe): %s" % json.dumps(request, ensure_ascii=False))
        elif request:
            try:
                log("REQUEST: %s — %s" % (push_request(request), json.dumps(request, ensure_ascii=False)))
                pushed, seen["request"] = True, dict(request, at=iso(now))
            except (OSError, subprocess.SubprocessError, Refused) as e:
                seen["push_failed"] = str(e)
                log("REQUEST: not pushed — %s" % e)

    full_run = before["full_run"]
    if not unread:
        # A row that is due here is on its way back to its steps, and that lands whether or not we run again.
        full_run = {"at": iso(now), "safe": sorted(
            s for s in record if live_of(s, record, live) == SAFE and s not in due)}
    write_state(last_usable, due, seen["request"], full_run)

    overdue = {slug: d for slug, d in due.items() if now - when(d["since"]) > OVERDUE_AFTER}
    unusable = last_usable if nightly is None and now - last_usable > UNUSABLE_AFTER else None
    for slug, d in due.items():
        log("DUE %s wanted=%s live=%s since=%s%s — %s" % (
            slug, d["wanted"], d["live"], d["since"], " OVERDUE" if slug in overdue else "", last_step(slug, d, seen)))
    if overdue or unusable:
        fire(build_body(overdue, seen, unusable))
    elif not due and not unread:
        clear("every client row is live as wanted, and the nightly check of %s is usable" % shown(nightly["ts"]))

    if unread:
        return "INDETERMINATE"
    if overdue:
        return "OVERDUE"
    if pushed:
        return "REQUESTED"
    return "WAITING" if due else "IN_SYNC"


def _token_exit_map():
    return {"IN_SYNC": 0, "REQUESTED": 0, "WAITING": 0, "OVERDUE": 0, "INDETERMINATE": 3}


def main(mode="observe"):
    try:
        verdict = run(mode, clock())
    except Exception as e:  # a crash verified nothing, and must say so in the one word callers read
        log("ERROR %s: %s" % (type(e).__name__, e))
        verdict = "INDETERMINATE"
    print("CLIENT_ROUTE_SWITCH_VERDICT=%s" % verdict, flush=True)
    return _token_exit_map()[verdict]


# ── self-test ─────────────────────────────────────────────────────────────────────────────────

def self_test():
    """Hermetic: main is a bare repository in a temp directory, the live pages are strings, the wrapper
    is a list. Everything between them is the real code, git included."""
    g = globals()
    failures, ran, printed = [], [], []

    def check(name, ok):
        ran.append(name)
        try:
            good, said = ok(), ""
        except Exception as e:  # an assertion that raises is not an assertion
            good, said = False, " (%s: %s)" % (type(e).__name__, e)
        printed.append("  [%s] %s%s" % ("PASS" if good else "FAIL", name, said))
        if not good:
            failures.append(name)

    ROWS = ("cline", "codex", "cursor", "kimi", "zed")
    BASE = dict({s: (OK, NIGHTLY) for s in ROWS}, **{"claude-desktop": (SAFE, "hand"), "plain-http": (OK, "hand"),
                                                     "windsurf": (OK, NIGHTLY)})
    quiet = {"GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull}

    with tempfile.TemporaryDirectory() as top:
        class World:
            """One host, one main and one website, from the first run on."""
            made = 0

            def __init__(self, **over):
                World.made += 1
                self.dir = os.path.join(top, str(World.made))
                os.mkdir(self.dir)
                self.origin = os.path.join(self.dir, "origin.git")
                self.record = dict(BASE, **over)
                self.live = {s: v[0] for s, v in self.record.items() if s not in README_ONLY}
                self.sent, self.log = [], []
                self.site_up = self.main_up = True
                self.reject = 0
                self.at_origin("init", "-q", "--bare")
                self.commit({RECORD_PATH: self.record_text(), "README.md": "x\n"}, "first")

            def at_origin(self, *args, data=None, env=None):
                e = dict({k: v for k, v in os.environ.items() if not k.startswith("GIT_")}, **quiet, **(env or {}))
                return subprocess.run(["git", "--git-dir", self.origin, *args], input=data, env=e, check=True,
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8").stdout

            def commit(self, files, message):
                """What GitHub or a person does to main."""
                index = {"GIT_INDEX_FILE": os.path.join(self.dir, "index")}
                who = {"GIT_%s_%s" % (r, k): "t" for r in ("AUTHOR", "COMMITTER") for k in ("NAME", "EMAIL")}
                parent = self.at_origin("for-each-ref", "--format=%(objectname)", MAIN).strip()
                if parent:
                    self.at_origin("read-tree", MAIN, env=index)
                for path, body in files.items():
                    blob = self.at_origin("hash-object", "-w", "--stdin", data=body).strip()
                    self.at_origin("update-index", "--add", "--cacheinfo", "100644,%s,%s" % (blob, path), env=index)
                tree = self.at_origin("write-tree", env=index).strip()
                made = self.at_origin("commit-tree", tree, *(["-p", parent] if parent else []), "-m", message, env=who)
                self.at_origin("update-ref", MAIN, made.strip())

            def record_text(self):
                return json.dumps({"schema_version": 1, "rows": {
                    s: {"state": st, "since": "2026-12-22", "why": "w", "by": by} for s, (st, by) in self.record.items()}})

            def head(self):
                return self.at_origin("rev-parse", MAIN).strip()

            def request(self):
                try:
                    return json.loads(self.at_origin("show", "%s:%s" % (MAIN, REQUEST_PATH)))
                except subprocess.CalledProcessError:
                    return None

            def nightly(self, ts, failed=None, **over):
                """What the checker leaves behind: every nightly row confirmed, but for `failed`
                (a count, a whole entry, or None for a row nothing ever judged)."""
                entry = lambda n: {"failed": n, "counted": ts[:10] if n else None,
                                   "why": REASONS[0] if n else None, "sourceGone": False}
                rows = {s: entry(0) for s, (_, by) in self.record.items() if by == NIGHTLY}
                rows.update({s: entry(n) if type(n) is int else n for s, n in (failed or {}).items()})
                doc = dict({"schema": 3, "verdict": "PASS", "row_count": len(rows), "judged": len(rows), "ts": ts,
                            "reason": "r", "nights": {"mcp-clients/" + s: e for s, e in rows.items() if e}}, **over)
                Path(self.dir, "checker.json").write_text(json.dumps(doc), encoding="utf-8")
                return self

            def applied(self, deploy=True):
                """What the workflow does with the request on main."""
                for s, r in self.request()["rows"].items():
                    self.record[s] = (r["state"], self.record[s][1])
                self.commit({RECORD_PATH: self.record_text()}, "applied")
                if deploy:
                    self.live.update({s: v[0] for s, v in self.record.items() if s in self.live})

            def page(self, url):
                if not self.site_up:
                    raise OSError("HTTP Error 503")
                return "".join('<a data-client="%s" data-route-state="%s">' % (s, st if st != "mixed" else
                               (OK if url.startswith(LIVE_PAGES[0]) else SAFE)) for s, st in self.live.items())

            def run(self, at, mode="act"):
                g.update(CHECKER_STATE=os.path.join(self.dir, "checker.json"), STATE=os.path.join(self.dir, "state.json"),
                         CLONE=os.path.join(self.dir, "clone"), PUSH_URL="file://" + self.origin, fetch_page=self.page,
                         FETCH_URL="file://" + self.origin if self.main_up else "file:///nonexistent",
                         log=self.log.append, tell=lambda args, body=None: self.sent.append((args, body)))
                self.sent, self.log[:] = [], []
                return run(mode, when(at + ":00Z"))

            def paged(self):
                return next((body for args, body in self.sent if args[0] == ALERT_ID), None)

            def full(self):
                return json.loads(Path(self.dir, "state.json").read_text(encoding="utf-8"))["full_run"]

            def cleared(self):
                return [a for a, _ in self.sent if a[0] == "--clear"] != []

        saved = {k: g[k] for k in ("CHECKER_STATE", "STATE", "CLONE", "PUSH_URL", "FETCH_URL", "fetch_page", "log",
                                   "tell", "push", "PUSH_PAUSES", "READ_PAUSES")}
        g.update(PUSH_PAUSES=(0, 0, 0), READ_PAUSES=(0, 0, 0))
        os.environ.update(quiet)
        try:
            _scenarios(check, World)
        finally:
            g.update(saved)
            for k in quiet:
                os.environ.pop(k, None)

    check("INDETERMINATE exits 3 and the other four verdicts exit 0", lambda: _token_exit_map() == {
        "IN_SYNC": 0, "REQUESTED": 0, "WAITING": 0, "OVERDUE": 0, "INDETERMINATE": 3})
    check("everything it reads comes over HTTPS; the funnel's key is for the push alone",
          lambda: FETCH_URL.startswith("https://github.com/") and all(u.startswith("https://") for u in LIVE_PAGES)
          and PUSH_URL == "github-funnel:" + FETCH_URL.split("github.com/", 1)[1])

    print("\n".join(printed))
    ok = not failures and len(ran) >= _SELF_TEST_MIN_CHECKS
    print("SELF-TEST: %s (%d check(s) ran, floor %d, %d failure(s))"
          % ("PASS" if ok else "FAIL", len(ran), _SELF_TEST_MIN_CHECKS, len(failures)))
    return 0 if ok else 1


def _scenarios(check, World):
    three = {"cline": 3}

    # ── when a row switches ──
    w = World()
    check("a quiet night: in sync, nothing pushed, the alert cleared", lambda: (
        w.nightly("2026-12-23T02:17:00Z").run("2026-12-23T06:43"), w.request(), w.paged(), w.cleared())
        == ("IN_SYNC", None, None, True))
    check("two failed nights change nothing", lambda: (
        w.nightly("2026-12-24T02:17:00Z", {"cline": 2}).run("2026-12-24T06:43"), w.request()) == ("IN_SYNC", None))
    w.head_before = w.head()
    check("three failed nights ask for the safe line, with the check's own reason", lambda: (
        w.nightly("2026-12-25T02:17:00Z", three).run("2026-12-25T06:43"), w.request()) == ("REQUESTED", {
            "attempt": 1, "rows": {"cline": {"state": SAFE, "since": "2026-12-25", "why": REASONS[0], "sourceGone": False}}}))
    check("the commit sits on main, holds the request file alone and carries our address", lambda: (
        w.at_origin("rev-parse", MAIN + "^").strip(), w.at_origin("diff-tree", "-r", "--name-only", "--no-commit-id", MAIN),
        w.at_origin("log", "-1", "--format=%ae %ce", MAIN).strip())
        == (w.head_before, REQUEST_PATH + "\n", "algovault@hetzner.local algovault@hetzner.local"))
    check("the next run waits: no second push, no page and no clear", lambda: (
        w.run("2026-12-25T07:43"), w.request()["attempt"], w.sent) == ("WAITING", 1, []))
    check("still not live after two hours: asked once more, in the same words", lambda: (
        w.run("2026-12-25T08:43"), w.request()["attempt"], w.request()["rows"]["cline"]["since"])
        == ("REQUESTED", 2, "2026-12-25"))
    check("two attempts are all it makes, and four hours to the minute are not overdue", lambda: (
        w.run("2026-12-25T10:43"), w.request()["attempt"], w.paged()) == ("WAITING", 2, None))
    check("more than four hours: a page that names the row, what is wanted, what is live and the last step", lambda: (
        w.run("2026-12-25T11:43") == "OVERDUE"
        and "Affected row slug: cline\n" in w.paged()
        and "wanted: the safe line (%s)" % REASONS[0] in w.paged() and "live: its setup steps" in w.paged()
        and "due since: 2026-12-25 06:43 UTC" in w.paged()
        and "last step reached: request pushed 2026-12-25 08:43 UTC, attempt 2 of 2; main has not changed" in w.paged()))
    w.applied(deploy=False)
    check("main changed and the pages did not: still due, because live is what visitors get", lambda: (
        w.run("2026-12-25T12:43") == "OVERDUE" and w.request()["attempt"] == 2
        and "last step reached: main has the change, the live pages do not (asked for" in w.paged()))
    w.live["cline"] = SAFE
    check("live at last: in sync, and the page is cleared", lambda: (
        w.nightly("2026-12-26T02:17:00Z", {"cline": 4}).run("2026-12-26T06:43"), w.paged(), w.cleared())
        == ("IN_SYNC", None, True))
    check("one confirmed night asks for the steps again", lambda: (
        w.nightly("2026-12-27T02:17:00Z").run("2026-12-27T06:43"), w.request()) == ("REQUESTED", {
            "attempt": 1, "rows": {"cline": {"state": OK, "since": "2026-12-27", "why": WHY_OK, "sourceGone": False}}}))
    w.applied()
    check("and the row is back without anybody's hand", lambda: (
        w.run("2026-12-27T07:43"), w.live["cline"], w.cleared()) == ("IN_SYNC", OK, True))

    w = World(cline=(SAFE, NIGHTLY))
    check("a row nothing judged keeps the state it has", lambda: (
        w.nightly("2026-12-25T02:17:00Z", {"cline": None}).run("2026-12-25T06:43"), w.request()) == ("IN_SYNC", None))
    check("one failed night after a confirmed one does not undo the way back", lambda: (
        w.nightly("2026-12-26T02:17:00Z", {"cline": 1}).run("2026-12-26T06:43"), w.request()) == ("IN_SYNC", None))
    w = World()
    gone = {"failed": 3, "counted": "2026-12-25", "why": REASONS[1], "sourceGone": True}
    check("a page that is gone travels with its link flag", lambda: (
        w.nightly("2026-12-25T02:17:00Z", {"codex": gone}).run("2026-12-25T06:43"),
        w.request()["rows"]["codex"]["why"], w.request()["rows"]["codex"]["sourceGone"]) == ("REQUESTED", REASONS[1], True))
    check("a second row on the same day makes a new request that names both", lambda: (
        w.nightly("2026-12-25T07:17:00Z", {"codex": gone, "cline": 3}).run("2026-12-25T07:43"),
        w.request()["attempt"], sorted(w.request()["rows"])) == ("REQUESTED", 1, ["cline", "codex"]))
    w = World()
    check("a client only the README lists is read from the record", lambda: (
        w.nightly("2026-12-25T02:17:00Z", {"windsurf": 3}).run("2026-12-25T06:43"), w.applied(),
        w.run("2026-12-25T07:43")) == ("REQUESTED", None, "IN_SYNC"))

    # ── what it refuses ──
    w = World()
    odd = dict(gone, why="we did not like it")
    check("a reason that is not on the list is never asked for", lambda: (
        w.nightly("2026-12-25T02:17:00Z", {"cline": odd}).run("2026-12-25T06:43"), w.request()) == ("WAITING", None))
    w = World()
    check("a row set by hand is never asked for", lambda: (
        w.nightly("2026-12-25T02:17:00Z", {"plain-http": 3}).run("2026-12-25T06:43"), w.request()) == ("WAITING", None))
    check("but it is paged, with the reason nothing moved", lambda: (
        w.run("2026-12-25T11:43") == "OVERDUE" and w.request() is None
        and "last step reached: none; its state is set by hand" in w.paged()))
    check("a confirmed night never asks for the steps of a row set by hand", lambda: (
        w.nightly("2026-12-26T02:17:00Z", {"claude-desktop": 0}).run("2026-12-26T06:43"), w.request()) == ("IN_SYNC", None))
    w, four = World(), {"cline": 3, "codex": 3, "cursor": 3, "kimi": 5}
    check("four rows at once: none is asked for", lambda: (
        w.nightly("2026-12-25T02:17:00Z", four).run("2026-12-25T06:43"), w.request()) == ("WAITING", None))
    check("and the page says why", lambda: (
        w.run("2026-12-25T11:43") == "OVERDUE" and "4 client rows" in w.paged()
        and "4 rows want the safe line at once, and more than 3 looks like a fault on our side" in w.paged()))
    w = World()
    check("three rows at once are asked for", lambda: (
        w.nightly("2026-12-25T02:17:00Z", dict(four, kimi=0)).run("2026-12-25T06:43"), len(w.request()["rows"]))
        == ("REQUESTED", 3))
    w = World()
    check("observe works it out and pushes nothing", lambda: (
        w.nightly("2026-12-25T02:17:00Z", three).run("2026-12-25T06:43", "observe"), w.request(),
        any("WOULD REQUEST" in line for line in w.log)) == ("WAITING", None, True))
    check("observe pages too, and says that it is observe", lambda: (
        w.run("2026-12-25T11:43", "observe") == "OVERDUE" and w.request() is None and "runs in observe" in w.paged()))
    w = World()
    w.nightly("2026-12-25T02:17:00Z").run("2026-12-25T06:43")
    w.before = w.head()

    def refused(files):
        try:
            commit = MAIN
            for path in files:
                commit = build_commit(path, "x\n", "m")
                git("update-ref", "refs/heads/work", commit)
                if len(files) > 1:
                    git("update-ref", MAIN, commit)
            if len(files) > 1:
                git("update-ref", MAIN, w.before)
            push(commit)
        except Refused:
            return w.head() == w.before
        return False
    check("it refuses to push any path but the request file", lambda: refused([RECORD_PATH]))
    check("it refuses the request file when another path travels with it", lambda: refused([RECORD_PATH, REQUEST_PATH]))
    check("it refuses a commit that changes nothing", lambda: _raises(Refused, lambda: push(git("rev-parse", MAIN).strip())))
    check("no force: the source of push() has no way to overwrite main", lambda: not re.search(
        r"--fo" + r"rce|\"\+%s:%s\" % \(commit", Path(__file__).read_text(encoding="utf-8")))

    # ── a push that meets another ──
    w, real = World(), push

    def raced(commit):
        if w.reject:
            w.reject -= 1
            w.commit({"other-%d.txt" % w.reject: "x\n"}, "somebody else was first")
        real(commit)
    globals()["push"] = raced
    w.reject = 2
    check("main moved twice under the push: rebuilt on the new main, and nobody's commit is lost", lambda: (
        w.nightly("2026-12-25T02:17:00Z", three).run("2026-12-25T06:43"), w.request()["attempt"],
        w.at_origin("ls-tree", "--name-only", MAIN, "other-0.txt", "other-1.txt").split())
        == ("REQUESTED", 1, ["other-0.txt", "other-1.txt"]))
    w = World()
    w.reject = 3
    check("three lost races: not pushed, waiting, and the next run tries again", lambda: (
        w.nightly("2026-12-25T02:17:00Z", three).run("2026-12-25T06:43"), w.request(),
        w.run("2026-12-25T07:43"), w.request()["attempt"]) == ("WAITING", None, "REQUESTED", 1))
    globals()["push"] = real
    w = World()
    w.nightly("2026-12-25T02:17:00Z", three).run("2026-12-25T06:43")
    w.before = w.head()
    os.remove(os.path.join(w.dir, "state.json"))
    check("a lost memory does not push the same request twice", lambda: (
        w.run("2026-12-25T07:43"), w.head() == w.before) == ("REQUESTED", True))

    # ── nights nobody could use ──
    def unusable(w, at, **over):
        w.nightly(at, three, **over)
        return w.run(at[:10] + "T06:43"), w.request(), w.sent
    dark = ("INDETERMINATE", None, [])
    check("a result over 36 hours old is not used", lambda: (
        lambda w: (w.nightly("2026-12-25T02:17:00Z", three).run("2026-12-26T15:18"), w.request(), w.sent))(World()) == dark)
    check("a result 36 hours old is", lambda: (
        lambda w: w.nightly("2026-12-25T02:17:00Z", three).run("2026-12-26T14:17"))(World()) == "REQUESTED")
    check("no result, a broken one, another schema, zero rows, zero rows judged: not used either", lambda: (
        World().run("2026-12-25T06:43") == "INDETERMINATE"
        and unusable(World(), "2026-12-25T02:17:00Z", nights=[1]) == dark
        and unusable(World(), "2026-12-25T02:17:00Z", schema=2) == dark
        and unusable(World(), "2026-12-25T02:17:00Z", row_count=0) == dark
        and unusable(World(), "2026-12-25T02:17:00Z", judged=0) == dark))
    w = World()
    w.nightly("2026-12-23T02:17:00Z").run("2026-12-23T06:43")
    check("one missed night does not page", lambda: (
        w.run("2026-12-24T06:43"), w.run("2026-12-24T12:43"), w.paged()) == ("IN_SYNC", "IN_SYNC", None))
    check("two missed nights page, and the page says since when", lambda: (
        w.run("2026-12-25T06:43") == "INDETERMINATE"
        and "The nightly client check has had no usable result since 2026-12-23 02:17 UTC." in w.paged()
        and "over 36 hours old" in w.paged() and "slug" not in w.paged()))
    check("the next usable result clears it", lambda: (
        w.nightly("2026-12-26T02:17:00Z").run("2026-12-26T06:43"), w.paged(), w.cleared()) == ("IN_SYNC", None, True))
    w = World()
    w.nightly("2026-12-23T02:17:00Z").run("2026-12-23T06:43")
    check("nights that judged no row count as missed, one or two", lambda: (
        w.nightly("2026-12-24T02:17:00Z", judged=0).run("2026-12-24T06:43"), w.paged(),
        w.nightly("2026-12-25T02:17:00Z", judged=0).run("2026-12-25T06:43"), "since 2026-12-23 02:17 UTC" in w.paged())
        == ("INDETERMINATE", None, "INDETERMINATE", True))
    w = World()
    check("one vendor page that cannot be read is no cause at all", lambda: (
        [w.nightly("2026-12-2%dT02:17:00Z" % d, judged=5, verdict="INDETERMINATE").run("2026-12-2%dT06:43" % d)
         for d in (3, 4, 5, 6)], w.paged()) == (["IN_SYNC"] * 4, None))
    w = World()
    check("no memory yet: the clock starts now, so a fresh install does not page", lambda: (
        w.run("2026-12-25T06:43"), w.sent, w.run("2026-12-27T06:43"), w.sent) == ("INDETERMINATE", [], "INDETERMINATE", []))
    Path(w.dir, "state.json").write_text("{broken", encoding="utf-8")
    check("a broken memory starts over too", lambda: (w.run("2026-12-29T06:43"), w.sent) == ("INDETERMINATE", []))

    # ── what it could not read ──
    w = World()
    w.nightly("2026-12-25T02:17:00Z").run("2026-12-25T06:43")
    w.site_up = False
    check("our own pages unreadable, nothing wanted: verified nothing, and neither pages nor clears", lambda: (
        w.run("2026-12-25T07:43"), w.sent, w.run("2026-12-25T12:43"), w.sent) == ("INDETERMINATE", [], "INDETERMINATE", []))
    check("our own pages unreadable while a switch is wanted: nothing is asked for, and four hours later it pages", lambda: (
        w.nightly("2026-12-26T02:17:00Z", three).run("2026-12-26T06:43"), w.request(), w.run("2026-12-26T11:43"),
        "live: unknown, the pages could not be read" in w.paged()) == ("INDETERMINATE", None, "INDETERMINATE", True))
    w = World(cline=(SAFE, NIGHTLY))
    w.nightly("2026-12-25T02:17:00Z", {"cline": 9}).run("2026-12-25T06:43")
    w.site_up = w.main_up = False
    check("no network at all: a row that has long been safe does not become due", lambda: (
        w.run("2026-12-25T07:43"), w.run("2026-12-25T12:43"), w.sent) == ("INDETERMINATE", "INDETERMINATE", []))
    w = World()
    w.nightly("2026-12-25T02:17:00Z", three).run("2026-12-25T06:43")
    w.main_up = False
    check("main unreadable: a row that was due stays due and is paged", lambda: (
        w.run("2026-12-25T11:43") == "INDETERMINATE" and "the record on main cannot be read" in w.paged()))
    w.main_up = True
    check("no usable night: a row that was due stays due and is paged", lambda: (
        w.nightly("2026-12-26T02:17:00Z", judged=0).run("2026-12-26T06:43") == "INDETERMINATE"
        and "Affected row slug: cline" in w.paged() and not w.cleared()))
    w = World()
    w.live["cline"] = "mixed"
    check("a client that differs between our pages is due", lambda: (
        w.nightly("2026-12-25T02:17:00Z").run("2026-12-25T06:43"), w.run("2026-12-25T11:43"),
        "live: both, on different pages" in w.paged(), w.request()) == ("WAITING", "OVERDUE", True, None))
    w = World()
    del w.live["cline"]
    check("so is one whose marker is missing", lambda: (
        w.nightly("2026-12-25T02:17:00Z").run("2026-12-25T06:43"), w.run("2026-12-25T11:43"),
        "live: nothing, its marker is missing" in w.paged()) == ("WAITING", "OVERDUE", True))
    w = World()
    w.live = {}
    check("a page without one marker verified nothing", lambda: (
        w.nightly("2026-12-25T02:17:00Z").run("2026-12-25T06:43"), w.sent) == ("INDETERMINATE", []))
    w = World()
    w.commit({RECORD_PATH: json.dumps({"schema_version": 1, "rows": {"cline": {"state": "gone", "by": NIGHTLY}}})}, "bad")
    check("a record with a state we do not know is not used", lambda: (
        w.nightly("2026-12-25T02:17:00Z", three).run("2026-12-25T06:43"), w.request()) == ("INDETERMINATE", None))

    # ── the last full run, which the checker watches ──
    w = World(cursor=(SAFE, NIGHTLY), windsurf=(SAFE, NIGHTLY))
    check("a run that read all three sources is kept, with the rows settled on the safe line", lambda: (
        w.nightly("2026-12-25T02:17:00Z", {"cursor": 5, "windsurf": 5}).run("2026-12-25T06:43"), w.full())
        == ("IN_SYNC", {"at": "2026-12-25T06:43:00Z", "safe": ["claude-desktop", "cursor", "windsurf"]}))
    check("a run that asks for a row's return keeps that row out of them, and the others in", lambda: (
        w.nightly("2026-12-25T02:17:00Z", {"windsurf": 5}).run("2026-12-25T06:48"), sorted(w.request()["rows"]),
        w.live["cursor"], w.full()["safe"]) == ("REQUESTED", ["cursor"], SAFE, ["claude-desktop", "windsurf"]))
    w = World(cursor=(SAFE, NIGHTLY), windsurf=(SAFE, NIGHTLY))
    w.nightly("2026-12-25T02:17:00Z", {"cursor": 5, "windsurf": 5}).live["cursor"] = OK
    check("a row whose record changed and whose page did not is not on the safe line, due or not", lambda: (
        w.run("2026-12-25T06:53"), w.full()["safe"],
        w.nightly("2026-12-25T02:17:00Z", {"windsurf": 5}).run("2026-12-25T06:58"), w.full()["safe"])
        == ("WAITING", ["claude-desktop", "windsurf"], "IN_SYNC", ["claude-desktop", "windsurf"]))
    w.nightly("2026-12-25T02:17:00Z", {"cursor": 5, "windsurf": 5}).live["cursor"] = SAFE
    w.run("2026-12-25T07:03")
    w.kept = w.full()

    def unfinished(at, **down):
        vars(w).update(down)
        said = w.run(at), w.full() == w.kept
        w.site_up = w.main_up = True
        return said
    check("a run with one source unread keeps the earlier one, whichever source it was", lambda: [
        unfinished("2026-12-25T07:43", site_up=False), unfinished("2026-12-25T08:43", main_up=False),
        (w.nightly("2026-12-25T02:17:00Z", judged=0), unfinished("2026-12-25T09:43"))[1]] == [("INDETERMINATE", True)] * 3)
    Path(w.dir, "state.json").write_text("{broken", encoding="utf-8")
    check("a lost memory holds none until the next full run", lambda: (
        w.run("2026-12-25T10:43"), w.full(),
        w.nightly("2026-12-25T02:17:00Z", {"cursor": 5, "windsurf": 5}).run("2026-12-25T11:43"), w.full())
        == ("INDETERMINATE", None, "IN_SYNC", dict(w.kept, at="2026-12-25T11:43:00Z")))


def _raises(kind, fn):
    try:
        fn()
    except kind:
        return True
    return False


_SELF_TEST_MIN_CHECKS = 59  # threshold-exempt: how many scenarios ran, not a clock or a rate

if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    ap.add_argument("mode", nargs="?", choices=("observe", "act"), default="observe")
    ap.add_argument("--self-test", action="store_true")
    a = ap.parse_args()
    sys.exit(self_test() if a.self_test else main(a.mode))
