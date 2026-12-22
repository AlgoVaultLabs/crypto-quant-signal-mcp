#!/usr/bin/env python3
"""owed-read-client-route-rehearsal.py — OPS-CLIENT-ROUTE-AUTO-SWITCH-W1 (arc ARC-CLIENT-SETUP-SELF-CORRECT, T6).

The wave rehearses its switch on the real site: it gives Kimi Code three failed nights by hand (reason "a planned
one-day test"), and the safe line goes live on every page. Nobody touches the way back. This read asks whether it
came by itself: after the next confirmed night, are Kimi Code's own steps on main and on the live pages again?
owed-read-runner.py runs it hourly while it is due, and it prints

    OWED_READ_METRICS=<json object, <= 4 KiB>
    OWED_READ_VERDICT=PASS|FAIL|INDETERMINATE

── THE RULE (pre-registered in the wave's spec, CH4 AC 5 — this file implements it, never retunes it) ──
What counts is what happened to Kimi Code's row since rehearsal_at.
  PASS           the record on main changed twice, to the safe line for the planned reason and back; both commits are
                 the workflow's; both live pages show `ok`; the switch raised no CLIENT_CLAIM_DRIFT page
  FAIL           a page was raised, or a change of the row is not the workflow's, or it went another way; or the row
                 is not back by 13:00Z on the day after rehearsal_at although the nightly check confirmed its page.
                 Pages Mr.1 once (OWED_READ_FAIL).
  INDETERMINATE  not back yet and not 13:00Z, no confirmed night since (the vendor's page could not be read, or it
                 really changed: then the safe line is right), or something that cannot be read. Retried next tick.
13:00Z is after the switch script's last run of the day (06:43Z to 12:43Z).

It reads main's history (a shallow clone over HTTPS, no key, deleted at the end), the two live pages, the nightly
check's state file and the alert wrapper's log. It writes nothing. Stdlib only.

    owed-read-client-route-rehearsal.py --run --now EPOCH [--sandbox] < anchors.json   (the runner)
    owed-read-client-route-rehearsal.py --self-test
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
from datetime import datetime, timezone

# ── the pre-registration (the wave's spec, CH4 AC 4 and 5) ──
WAVE = "OPS-CLIENT-ROUTE-AUTO-SWITCH-W1"
READ_ID = "client-route-rehearsal"
SLUG = "kimi"
PLANNED = "a planned one-day test"
BACK_BY = "13:00"                              # UTC, on the day after rehearsal_at
REHEARSAL_FLOOR = "2026-12-23T02:17:00Z"       # nothing is installed before this run: an earlier time is not this wave's
ANCHOR_KEYS = ("rehearsal_at",)                # a registry row can select this read, never retune it
ISO_Z = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")

# What the other parts write, word for word. tests/unit/client-route-switch.test.ts holds each to its writer.
REPO_URL = "https://github.com/AlgoVaultLabs/crypto-quant-signal-mcp.git"
RECORD_PATH = "src/lib/integrations-data/client-route-state.json"
WORKFLOW_AUTHOR = "AlgoVault CI <ci@algovault.com>"
WORKFLOW_SUBJECT = "chore(client-routes): "
LIVE_PAGES = ("https://algovault.com/integrations", "https://algovault.com/")
MARKER = re.compile(r'data-client="([a-z0-9-]+)" data-route-state="(ok|safe)"')
NIGHT_KEY = "mcp-clients/" + SLUG
NIGHT_STATE = "/var/lib/algovault-monitoring/client-claim-freshness-state.json"
ALERT_ID = "CLIENT_CLAIM_DRIFT"
ALERT_LOG = "/var/log/algovault-monitoring-telegram.log"
# A page was sent, was tried, or was held back only because one had been sent. An inert run says SUPPRESSED_TEST_CONTEXT.
RAISED = re.compile(r"^(\S+Z) \[%s\] (FIRED|SUPPRESSED_COOLDOWN|FAILED_\w+):" % ALERT_ID)

EXIT_FOR = {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3}
METRICS_MAX_BYTES = 4096
CAUSE_MAX_CHARS = 200


class Unread(Exception):
    """Something this read was handed and could not read. Always INDETERMINATE."""


def fold(text):
    return " ".join(str(text).split())[:CAUSE_MAX_CHARS]


def iso_epoch(iso):
    return int(datetime.strptime(iso, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp())


def utc_iso(epoch):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(epoch))


def back_by(rehearsal):
    return iso_epoch("%sT%s:00Z" % (utc_iso(rehearsal + 86_400)[:10], BACK_BY))


def resolve_anchors(anchors, now):
    """-> rehearsal_at in epoch seconds, or raises Unread."""
    if not isinstance(anchors, dict) or sorted(anchors) != sorted(ANCHOR_KEYS):
        raise Unread("anchors %r are not exactly {%s} (this read takes no override)" % (anchors, ",".join(ANCHOR_KEYS)))
    given = anchors["rehearsal_at"]
    if not isinstance(given, str) or not ISO_Z.match(given):
        raise Unread("anchor rehearsal_at=%r is not YYYY-MM-DDTHH:MM:SSZ" % (given,))
    try:
        at = iso_epoch(given)
    except ValueError:
        raise Unread("anchor rehearsal_at=%r is not a real time" % given) from None
    if at < iso_epoch(REHEARSAL_FLOOR):
        raise Unread("anchor rehearsal_at %s is before this wave's rehearsal could start (%s)" % (given, REHEARSAL_FLOOR))
    if type(now) is not int or now < at:
        raise Unread("now=%r is before rehearsal_at %s" % (now, given))
    return at


# ── the four sources ─────────────────────────────────────────────────────────────────────────

def read_changes(since, url=REPO_URL):
    """Every change of SLUG's row on main since `since`, oldest first: {at, sha, author, subject, state, why}.
    The clone goes back two days further, so that the first commit in range still has its parent."""
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_TERMINAL_PROMPT="0", LC_ALL="C")

    with tempfile.TemporaryDirectory(prefix="owed-read-route-") as tmp:
        repo = os.path.join(tmp, "main.git")

        def git(*args):
            r = subprocess.run(["git", *args], env=env, capture_output=True, encoding="utf-8", timeout=90)
            if r.returncode:
                raise Unread("main's history could not be read: git %s: %s" % (args[0], fold(r.stderr)))
            return r.stdout

        def row(commit):
            try:
                r = json.loads(git("--git-dir", repo, "show", "%s:%s" % (commit, RECORD_PATH)))["rows"][SLUG]
                return r["state"], r["why"]
            except (ValueError, KeyError, TypeError) as e:
                raise Unread("the record at %s has no %s row (%s)" % (commit[:9], SLUG, type(e).__name__)) from None

        try:
            git("clone", "-q", "--bare", "--filter=blob:none", "--no-tags", "--single-branch", "--branch", "main",
                "--shallow-since=" + utc_iso(since - 2 * 86_400), url, repo)
            out = []
            for line in git("--git-dir", repo, "log", "--reverse", "--format=%H%x00%P%x00%ct%x00%an <%ae>%x00%s",
                            "main", "--", RECORD_PATH).splitlines():
                sha, parents, at, author, subject = line.split("\0")
                if int(at) < since:
                    continue
                if not parents:
                    raise Unread("main's history does not reach back to rehearsal_at")
                (was, _), (state, why) = row(parents.split()[0]), row(sha)
                if state != was:
                    out.append({"at": int(at), "sha": sha, "author": author, "subject": subject, "state": state, "why": why})
            return out
        except (OSError, subprocess.SubprocessError) as e:
            raise Unread("main's history could not be read: %s: %s" % (type(e).__name__, e)) from None


def read_live():
    """{page: SLUG's state there}, None where the page has no marker for it, `mixed` where it has two."""
    out = {}
    for url in LIVE_PAGES:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "algovault-owed-read/1.0", "Cache-Control": "no-cache"})
            with urllib.request.urlopen(req, timeout=20) as r:
                html = r.read().decode("utf-8", "replace")
        except (OSError, ValueError) as e:
            raise Unread("%s could not be read: %s" % (url, e)) from None
        states = {state for slug, state in MARKER.findall(html) if slug == SLUG}
        out[url] = None if not states else states.pop() if len(states) == 1 else "mixed"
    return out


def read_night():
    """-> (time of the last nightly check, SLUG's failed nights in a row)."""
    try:
        with open(NIGHT_STATE, encoding="utf-8") as fh:
            doc = json.load(fh)
        return (int(datetime.fromisoformat(doc["ts"].replace("Z", "+00:00")).timestamp()),
                int((doc["nights"].get(NIGHT_KEY) or {"failed": 0})["failed"]))
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as e:
        raise Unread("the nightly check's state could not be read: %s: %s" % (type(e).__name__, e)) from None


def read_pages_raised(since, log=ALERT_LOG):
    """When the alert was raised since `since`. The log rotates weekly, so the one before it is read as well."""
    out = []
    for path, needed in ((log + ".1", False), (log, True)):
        try:
            with open(path, encoding="utf-8", errors="replace") as fh:
                hits = [m.group(1) for m in map(RAISED.match, fh) if m]
        except OSError as e:
            if not needed and isinstance(e, FileNotFoundError):
                continue
            raise Unread("the alert wrapper's log could not be read: %s: %s" % (type(e).__name__, e)) from None
        out += [t for t in hits if ISO_Z.match(t) and iso_epoch(t) >= since]
    return out


SOURCES = {"changes": read_changes, "live": read_live, "night": read_night, "raised": read_pages_raised}


# ── the read ─────────────────────────────────────────────────────────────────────────────────

def by_workflow(change):
    return change["author"] == WORKFLOW_AUTHOR and change["subject"].startswith(WORKFLOW_SUBJECT)


def broken(changes, raised):
    """What can never become a PASS any more, in words. Empty = nothing yet."""
    out = []
    if raised:
        out.append("the switch raised %d page(s), the first at %s" % (len(raised), raised[0]))
    for c in changes:
        if not by_workflow(c):
            out.append("%s changed the row to %s, by %s" % (c["sha"][:9], c["state"], c["author"]))
    if changes and (changes[0]["state"], changes[0]["why"]) != ("safe", PLANNED):
        out.append("the first change was to %s for \"%s\"" % (changes[0]["state"], changes[0]["why"]))
    if len(changes) > 2:
        out.append("the row changed %d times, expected 2" % len(changes))
    return out


def missing(changes, live):
    """What the return still lacks, in words. Empty = it is complete."""
    out = []
    if len(changes) < 1:
        out.append("no switch to the safe line on main")
    if len(changes) < 2:
        out.append("no switch back on main")
    out += ["%s shows %s" % (url, state or "no marker") for url, state in live.items() if state != "ok"]
    return out


def run(now, anchors_json, sources=None):
    """-> (verdict, metrics). Never raises."""
    src = dict(SOURCES, **(sources or {}))
    metrics = {"owner_wave": WAVE, "client": SLUG, "read_at": utc_iso(now) if type(now) is int else None}
    try:
        try:
            anchors = json.loads(anchors_json or "null")
        except ValueError as e:
            raise Unread("anchors are not JSON: %s" % str(e)[:80]) from None
        since = resolve_anchors(anchors, now)
        due = back_by(since)
        metrics.update(rehearsal_at=utc_iso(since), back_by=utc_iso(due))
        changes, raised = src["changes"](since), src["raised"](since)
        metrics["changes"] = [{"sha": c["sha"][:12], "at": utc_iso(c["at"]), "state": c["state"],
                               "by_workflow": by_workflow(c)} for c in changes[:6]]
        metrics["pages_raised"] = len(raised)
        bad = broken(changes, raised)
        if bad:
            return "FAIL", dict(metrics, reason=fold("; ".join(bad)))
        metrics["live"] = live = src["live"]()
        lacks = missing(changes, live)
        if not lacks:
            return "PASS", metrics
        if now < due:
            return "INDETERMINATE", dict(metrics, reason=fold("pending: " + "; ".join(lacks)))
        night, failed = src["night"]()
        metrics.update(last_night=utc_iso(night), failed_nights=failed)
        if failed:
            return "INDETERMINATE", dict(metrics, reason="pending: no nightly check has confirmed its page since")
        return "FAIL", dict(metrics, reason=fold("its page was confirmed, and at %s: %s" % (metrics["back_by"], "; ".join(lacks))))
    except Unread as e:
        return "INDETERMINATE", dict(metrics, reason=fold(e))
    except Exception as e:  # noqa: BLE001 — it verified nothing
        return "INDETERMINATE", dict(metrics, reason=fold("fault %s: %s" % (type(e).__name__, e)))


def emit(verdict, metrics):
    """The two contract lines, the verdict last. Oversize metrics are refused, never truncated."""
    text = json.dumps(metrics, sort_keys=True, separators=(",", ":"))
    if len(text.encode("utf-8")) > METRICS_MAX_BYTES:
        verdict = "INDETERMINATE"
        text = json.dumps({"owner_wave": WAVE, "reason": "metrics exceed 4 KiB"}, separators=(",", ":"))
    return ["OWED_READ_METRICS=" + text, "OWED_READ_VERDICT=" + verdict]


def main(argv=None):
    ap = argparse.ArgumentParser(description="owed read: " + READ_ID)
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--run", action="store_true")
    ap.add_argument("--now", type=int)
    ap.add_argument("--sandbox", action="store_true", help="accepted for the runner contract; this read has no override")
    a = ap.parse_args(sys.argv[1:] if argv is None else argv)
    if a.self_test:
        return self_test()
    if not a.run or a.now is None:
        ap.error("the runner invokes --run --now EPOCH with the anchors on stdin")
    verdict, metrics = run(a.now, sys.stdin.read())
    lines = emit(verdict, metrics)
    print("\n".join(lines))
    return EXIT_FOR[lines[-1].split("=", 1)[1]]


# ── Self-test (hermetic: a git repository and a log in a temp directory; no network, no /var) ─────────

# Floor = the measured check count, so removing any scenario trips it.
_SELF_TEST_MIN_CHECKS = 29


def self_test():
    failures, ran = [], []

    def check(name, fn):
        ran.append(name)
        try:
            ok = bool(fn())
        except Exception as e:  # noqa: BLE001 — an assertion that raises is a crash, not a verdict
            failures.append(name)
            print("  [FAIL] %s (raised %s: %s)" % (name, type(e).__name__, str(e)[:160]))
            return
        if not ok:
            failures.append(name)
        print("  [%s] %s" % ("ok" if ok else "FAIL", name))

    AT = 1_798_084_800                         # 2026-12-24T04:00:00Z; literals, so no fixture leans on the rule
    A = json.dumps({"rehearsal_at": "2026-12-24T04:00:00Z"})
    TICK = AT + 105_900                        # 2026-12-25T09:25:00Z
    DUE = AT + 118_800                         # 2026-12-25T13:00:00Z
    BOT = ("AlgoVault CI <ci@algovault.com>", "chore(client-routes): kimi")

    def change(state, at, why="a planned one-day test", who=BOT):
        return {"at": at, "sha": "%040d" % at, "author": who[0], "subject": who[1], "state": state, "why": why}

    OUT, BACK = change("safe", AT + 9_800), change("ok", AT + 97_000, "its setup page matches our steps")
    SHOWN = {u: "ok" for u in ("https://algovault.com/integrations", "https://algovault.com/")}

    def judged(changes=(OUT, BACK), live=SHOWN, raised=(), night=(AT + 80_220, 0), now=TICK, anchors=A):
        def source(value):
            def read(*_):
                if isinstance(value, Exception):
                    raise value
                return list(value) if isinstance(value, tuple) and value is not night else value
            return read
        return run(now, anchors, {"changes": source(changes), "live": source(live), "raised": source(raised), "night": source(night)})

    def unread(fn):
        try:
            fn()
        except Unread:
            return True
        return False

    # contract and anchors
    check("the bar: Kimi Code, the planned reason, 13:00Z the next day; exit codes 0/1/3",
          lambda: (SLUG, PLANNED, back_by(AT), back_by(AT + 71_999)) == ("kimi", "a planned one-day test", DUE, DUE)
          and EXIT_FOR == {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3})
    check("anchors {rehearsal_at} resolve; the floor itself too",
          lambda: resolve_anchors(json.loads(A), TICK) == AT
          and resolve_anchors({"rehearsal_at": "2026-12-23T02:17:00Z"}, TICK) == AT - 92_580)
    check("an extra anchor key, a sandbox override, none at all, and a list are refused",
          lambda: all(unread(lambda a=a: resolve_anchors(a, TICK)) for a in (
              dict(json.loads(A), slug="cursor"), dict(json.loads(A), _sandbox_overrides={}), {}, [AT], None)))
    check("a rehearsal_at in another form, not a real time, before the floor or after now is refused",
          lambda: all(unread(lambda v=v: resolve_anchors({"rehearsal_at": v}, TICK)) for v in (
              "2026-12-24 04:00:00", "2026-12-24T04:00:00+00:00", AT, "2026-12-32T04:00:00Z", "2026-12-23T02:16:59Z",
              "2026-12-26T04:00:00Z")))

    # the verdict
    v, m = judged()
    check("PASS: out and back by the workflow, ok on both live pages, no page raised",
          lambda: v == "PASS" and m["pages_raised"] == 0 and [c["state"] for c in m["changes"]] == ["safe", "ok"]
          and all(c["by_workflow"] for c in m["changes"]) and "reason" not in m)
    check("a PASS needs no clock: it is one before and after 13:00Z", lambda: judged(now=DUE + 7200)[0] == "PASS")
    for why, kw in (("back on main, one live page still old", {"live": dict(SHOWN, **{"https://algovault.com/": "safe"})}),
                    ("back on main, a live page without the marker", {"live": dict(SHOWN, **{"https://algovault.com/": None})}),
                    ("a page that shows both states", {"live": dict(SHOWN, **{"https://algovault.com/": "mixed"})}),
                    ("not back on main", {"changes": (OUT,)}), ("nothing happened at all", {"changes": ()})):
        check(why + ": pending until 13:00Z, FAIL from then on",
              lambda k=kw: [judged(now=t, **k)[0] for t in (TICK, DUE - 1, DUE)] == ["INDETERMINATE", "INDETERMINATE", "FAIL"])
    check("a FAIL after 13:00Z names what is missing",
          lambda: "no switch back on main" in judged(changes=(OUT,), now=DUE)[1]["reason"])
    check("no confirmed night since: the safe line is right, so it waits however late it is",
          lambda: judged(changes=(OUT,), night=(AT + 80_220, 3), now=DUE + 86_400)[0] == "INDETERMINATE")
    for why, kw in (("a page was raised", {"raised": ("2026-12-24T10:43:09Z",)}),
                    ("a person switched it back", {"changes": (OUT, dict(BACK, author="A <a@b.c>"))}),
                    ("another job of the same identity did", {"changes": (OUT, dict(BACK, subject="chore(readme): x"))}),
                    ("it switched for a reason of its own", {"changes": (dict(OUT, why="its page is gone"), BACK)}),
                    ("the first change was the way back", {"changes": (BACK,)}),
                    ("it went out a second time", {"changes": (OUT, BACK, change("safe", AT + 99_000))})):
        check("FAIL at once: " + why, lambda k=kw: judged(**k)[0] == "FAIL")
    for name in ("changes", "live", "raised"):
        check("%s that cannot be read is INDETERMINATE, however late" % name,
              lambda n=name: judged(now=DUE + 7200, **{n: Unread("no")})[0] == "INDETERMINATE")
    check("…and so is the night, once it is asked for",
          lambda: judged(changes=(OUT,), night=Unread("no"), now=DUE)[0] == "INDETERMINATE")
    check("run(): never raises: bad anchors, no JSON, a source that breaks, a now that is no number",
          lambda: all(x[0] == "INDETERMINATE" for x in (judged(anchors="{"), judged(anchors="{}"),
                                                         judged(changes=KeyError("x")), judged(now="x"))))

    # the sources, on real files
    with tempfile.TemporaryDirectory(prefix="owed-read-route-selftest-") as tmp:
        log = os.path.join(tmp, "tg.log")
        line = lambda at, word, alert="CLIENT_CLAIM_DRIFT": "%s [%s] %s: x\n" % (utc_iso(at), alert, word)  # noqa: E731

        def raised(now_log, old_log=None):
            for path, text in ((log, now_log), (log + ".1", old_log)):
                if os.path.exists(path):
                    os.remove(path)
                if text is not None:
                    with open(path, "w", encoding="utf-8") as fh:
                        fh.write(text)
            return read_pages_raised(AT, log)

        check("a page counts when it was sent, tried or held back by the cooldown; not a clear, an inert run or another alert",
              lambda: len(raised(line(AT, "FIRED") + line(AT + 1, "SUPPRESSED_COOLDOWN") + line(AT + 2, "FAILED_TG_API"))) == 3
              and raised(line(AT - 1, "FIRED") + line(AT + 1, "CLEAR_SILENT") + line(AT + 1, "SUPPRESSED_TEST_CONTEXT")
                         + line(AT + 1, "FIRED", "OWED_READ_FAIL")) == [])
        check("the rotated log counts too, and may be absent; the log itself may not",
              lambda: len(raised("", line(AT + 1, "FIRED"))) == 1 and unread(lambda: raised(None)))

        repo = os.path.join(tmp, "repo")
        env = {**{k: v for k, v in os.environ.items() if not k.startswith("GIT_")},
               "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_CONFIG_NOSYSTEM": "1"}

        def commit(at, row, who="AlgoVault CI <ci@algovault.com>", subject="chore(client-routes): kimi"):
            os.makedirs(os.path.join(repo, os.path.dirname(RECORD_PATH)), exist_ok=True)
            with open(os.path.join(repo, RECORD_PATH), "w", encoding="utf-8") as fh:
                json.dump({"at": at, "rows": {"kimi": {"state": row[0], "why": row[1]}}}, fh)
            name, mail = who[:-1].split(" <")
            stamp = {"GIT_%s_%s" % (r, k): x for r in ("AUTHOR", "COMMITTER")
                     for k, x in (("NAME", name), ("EMAIL", mail), ("DATE", "%d +0000" % at))}
            for args in (("add", "-A"), ("commit", "-qm", subject)):
                subprocess.run(["git", "-C", repo, *args], check=True, env={**env, **stamp}, capture_output=True)

        subprocess.run(["git", "init", "-q", "-b", "main", repo], check=True, env=env, capture_output=True)
        commit(AT - 90_000, ("ok", "x"))
        commit(AT - 10, ("safe", "before the rehearsal"))
        commit(AT - 5, ("ok", "x"))
        commit(AT + 100, ("safe", "a planned one-day test"))
        commit(AT + 200, ("safe", "a planned one-day test"), subject="another row of the record")
        commit(AT + 300, ("ok", "y"), who="Some One <a@b.c>", subject="by hand")
        seen = read_changes(AT, "file://" + repo)
        check("main's history: each change of the row since the rehearsal, with who made it; other rows' commits do not count",
              lambda: [(c["at"], c["state"], by_workflow(c)) for c in seen] == [(AT + 100, "safe", True), (AT + 300, "ok", False)]
              and seen[0]["why"] == "a planned one-day test")
        check("a history that starts inside the rehearsal, and a repository that is not there, are unread",
              lambda: unread(lambda: read_changes(AT - 90_000, "file://" + repo))
              and unread(lambda: read_changes(AT, "file://" + tmp + "/nowhere")))

    # emit
    reserved = ("read_id", "wave", "not_before", "expires_at", "attempt", "expired", "script", "duration_s", "runner_reason")
    check("emit: exactly the two contract lines, the verdict last, no runner-owned key, 4 KiB at most",
          lambda: [ln.split("=", 1)[0] for ln in emit(v, m)] == ["OWED_READ_METRICS", "OWED_READ_VERDICT"]
          and not any(k in m for k in reserved)
          and len(emit(*judged(changes=(OUT, BACK) * 99))[0].encode()) <= METRICS_MAX_BYTES
          and emit("PASS", {"x": "y" * 5000})[1] == "OWED_READ_VERDICT=INDETERMINATE")

    print("self-test: %d checks, %d failed" % (len(ran), len(failures)))
    if len(ran) < _SELF_TEST_MIN_CHECKS:
        print("self-test: FAIL — only %d checks ran (floor %d)" % (len(ran), _SELF_TEST_MIN_CHECKS))
        failures.append("floor")
    if failures:
        print("SELF_TEST_VERDICT=FAIL — %d of %d checks failed" % (len(failures), len(ran)))
        return 1
    print("SELF_TEST_VERDICT=PASS — %d checks" % len(ran))
    return 0


if __name__ == "__main__":
    sys.exit(main())
