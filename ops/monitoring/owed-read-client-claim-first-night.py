#!/usr/bin/env python3
"""owed-read-client-claim-first-night.py — OPS-CLIENT-CLAIM-CHECKER-TRUTH-W1 (arc ARC-CLIENT-SETUP-SELF-CORRECT, T5).

From this wave on, client-claim-freshness.py judges each client's NAME as well as its setup claims, and reads a path
broken up by <wbr> as one word. The wave proves both with an inert run on signal-1. This read asks what that run
cannot: did the first NIGHTLY run after the install, as cron starts it, do the same? owed-read-runner.py runs it
hourly while it is due, and it prints

    OWED_READ_METRICS=<json object, <= 4 KiB>
    OWED_READ_VERDICT=PASS|FAIL|INDETERMINATE

── THE RULE (pre-registered in the wave's spec, R7 — this file implements it, never retunes it) ──
The run judged is the FIRST one in the canary's log that began on its 02:17Z cron tick at or after install_at.
  PASS           it printed exactly one verdict token, one name line per vendorName it said it loaded (its START
                 line's `names=N`, and N >= NAMES_MIN, the ten the wave shipped), and Cursor's config path confirmed
  FAIL           it lacks one of those, or no such run has begun RUN_DUE_S (26 h) after install_at. Pages Mr.1 once
                 (OWED_READ_FAIL).
  INDETERMINATE  no such run yet and 26 h not over, a run still writing, a log that cannot be read, or anchors that
                 are not this read's. Retried next tick.
WHICH token it printed is reported and never judged: FAIL is the true answer until the copy waves T2 and T3 land.

It reads the producer's own record and holds no copy of its rows. CLIENT_CLAIM_LOG replaces the log path (the
canary's own test seam); the metrics say whether it was replaced. Stdlib only.

    owed-read-client-claim-first-night.py --run --now EPOCH [--sandbox] < anchors.json   (the runner)
    owed-read-client-claim-first-night.py --self-test
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
import time
from datetime import datetime, timezone

# ── the pre-registration (the wave's spec, R7) ──
WAVE = "OPS-CLIENT-CLAIM-CHECKER-TRUTH-W1"
READ_ID = "client-claim-first-night"
TICK = "02:17"                                # the canary's cron minute (17 2 * * *): tells the nightly run from a
TICK_SLACK_S = 600                            # manual one in the same log. It logs START after one fetch, which may be
                                              # slow; 149 of 149 cron nights began within 3 s (measured 2026-12-22)
RUN_DUE_S = 26 * 3600
NAMES_MIN = 10
PATH_CLAIM = ".cursor/mcp.json"
INSTALL_AT_FLOOR = "2026-12-22T00:00:00Z"      # the day the wave shipped: an earlier install_at is not this wave's
ANCHOR_KEYS = ("install_at",)                  # a registry row can select this read, never retune it
ISO_Z = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")

LOG_ENV = "CLIENT_CLAIM_LOG"
LOG_DEFAULT = "/var/log/algovault-client-claim-freshness.log"
# A run fetches some twenty pages at up to 30 s each between its first line and its last. Within this long of its
# last line it may still be writing; past it, it died.
RUN_QUIET_S = 3600

# What the canary writes, exactly (pinned on both sides: tests/unit/client-claim-freshness.test.ts feeds this file a
# log the canary wrote).
LINE = re.compile(r"^\[(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)\] (.*)$")
TOKEN = re.compile(r"^CLIENT_CLAIM_FRESHNESS_VERDICT=(PASS|FAIL|INDETERMINATE)$")
START = re.compile(r"^START .*\bnames=(\d+)\b")
NAME = re.compile(r'^    name (\w+): "(.*?)" — ')
CLAIM = re.compile(r'^    a\d+ (\w+): "(.*?)" — ')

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


# ── anchors ──────────────────────────────────────────────────────────────────────────────────

def resolve_anchors(anchors, now):
    """-> install_at, or raises Unread. The only anchor is install_at, an ISO `…Z` in [the floor, now]."""
    if not isinstance(anchors, dict):
        raise Unread("anchors are not a JSON object")
    if sorted(anchors) != sorted(ANCHOR_KEYS):
        raise Unread("anchor keys %s are not %s (this read takes no override)"
                     % (",".join(sorted(map(str, anchors))), ",".join(ANCHOR_KEYS)))
    d = anchors["install_at"]
    if not isinstance(d, str) or not ISO_Z.match(d):
        raise Unread("anchor install_at=%r is not YYYY-MM-DDTHH:MM:SSZ" % (d,))
    try:
        at = iso_epoch(d)
    except ValueError:
        raise Unread("anchor install_at=%r is not a real time" % d) from None
    if at < iso_epoch(INSTALL_AT_FLOOR):
        raise Unread("anchor install_at %s is before this wave (%s)" % (d, INSTALL_AT_FLOOR))
    if type(now) is not int or now < at:
        raise Unread("now=%r is before install_at %s" % (now, d))
    return d


# ── the canary's log ─────────────────────────────────────────────────────────────────────────

def read_log(env=None):
    """-> (text, replaced), or raises Unread. A log that will not open is not a run that did not happen."""
    env = os.environ if env is None else env
    raw = env.get(LOG_ENV)
    replaced = bool(raw and raw.strip())
    path = raw if replaced else LOG_DEFAULT
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            return fh.read(), replaced
    except OSError as e:
        raise Unread("the canary's log could not be read: %s: %s" % (type(e).__name__, e)) from None


def runs(text):
    """The log's runs, oldest first: {began, last, lines, tokens}. A run ends at its token; one that died without a
    token ends where the next START, or a line RUN_QUIET_S later, shows that another run is writing."""
    out, open_ = [], False
    for raw in text.splitlines():
        token = TOKEN.match(raw)
        if token:
            if out:
                out[-1]["tokens"].append(token.group(1))
                open_ = False
            continue
        line = LINE.match(raw)
        if not line:
            continue                           # a traceback, or a line of another program: it carries no time
        try:
            at = iso_epoch(line.group(1))
        except ValueError:
            continue
        msg = line.group(2)
        started = open_ and any(m.startswith("START ") for m in out[-1]["lines"])
        if not open_ or (msg.startswith("START ") and started) or at - out[-1]["last"] > RUN_QUIET_S:
            out.append({"began": at, "last": at, "lines": [], "tokens": []})
            open_ = True
        out[-1]["lines"].append(msg)
        out[-1]["last"] = at
    return out


def first_night(all_runs, install_at):
    """The first run that began on the canary's tick at or after install_at, or None."""
    since = iso_epoch(install_at)

    def on_tick(at):
        return 0 <= at - iso_epoch("%sT%s:00Z" % (utc_iso(at)[:10], TICK)) < TICK_SLACK_S

    return next((r for r in all_runs if r["began"] >= since and on_tick(r["began"])), None)


# ── the read ─────────────────────────────────────────────────────────────────────────────────

def facts(run_):
    """What the rule judges, counted from the run's own lines."""
    names = [m.groups() for m in map(NAME.match, run_["lines"]) if m]
    paths = [m.group(1) for m in map(CLAIM.match, run_["lines"]) if m and PATH_CLAIM in m.group(2)]
    declared = [int(m.group(1)) for m in map(START.match, run_["lines"]) if m]
    return {"run_started_at": utc_iso(run_["began"]), "tokens": len(run_["tokens"]),
            "token": run_["tokens"][0] if run_["tokens"] else None,
            "names_declared": declared[0] if declared else None, "name_lines": len(names),
            "names_not_confirmed": [t[:40] for v, t in names if v != "confirmed"][:20],
            "cursor_path": paths[0] if paths else None,
            "cursor_path_confirmed": bool(paths) and set(paths) == {"confirmed"}}


def lacks(f):
    """What the run lacks, in words. Empty = PASS. The single derivation of the verdict on a finished run."""
    out = []
    if f["tokens"] != 1:
        out.append("%d verdict token(s), expected 1" % f["tokens"])
    if f["names_declared"] is None or f["names_declared"] < NAMES_MIN or f["name_lines"] != f["names_declared"]:
        out.append("%d name line(s) for %s declared, floor %d" % (f["name_lines"], f["names_declared"], NAMES_MIN))
    if not f["cursor_path_confirmed"]:
        out.append("Cursor's config path is %s, expected confirmed" % (f["cursor_path"] or "absent"))
    return out


def run(now, anchors_json, env=None):
    """-> (verdict, metrics). Never raises."""
    metrics = {"owner_wave": WAVE, "read_at": utc_iso(now) if type(now) is int else None,
               "rule": {"tick": TICK, "run_due_s": RUN_DUE_S, "names_min": NAMES_MIN, "path": PATH_CLAIM}}
    try:
        try:
            anchors = json.loads(anchors_json or "null")
        except ValueError as e:
            raise Unread("anchors are not JSON: %s" % str(e)[:80]) from None
        install_at = resolve_anchors(anchors, now)
        metrics["install_at"] = install_at
        text, replaced = read_log(env)
        metrics["log"] = "replaced" if replaced else "default"
        every = runs(text)
        night = first_night(every, install_at)
        if night is None:
            metrics["last_run_at"] = utc_iso(every[-1]["began"]) if every else None
            due = iso_epoch(install_at) + RUN_DUE_S
            if now >= due:
                return "FAIL", dict(metrics, reason="no nightly run began in the 26 h after install_at")
            return "INDETERMINATE", dict(metrics, reason="pending: no nightly run since install_at yet, due by %s"
                                         % utc_iso(due))
        f = facts(night)
        metrics.update(f)
        if not f["tokens"] and now - night["last"] <= RUN_QUIET_S:
            return "INDETERMINATE", dict(metrics, reason="pending: the run has printed no token yet")
        missing = lacks(f)
        if missing:
            return "FAIL", dict(metrics, reason=fold("the first nightly run lacks: " + "; ".join(missing)))
        return "PASS", metrics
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


# ── Self-test (hermetic: the log is a temp file; nothing reads /var/log) ───────────────────────────────

# Floor = the measured check count, so removing any scenario trips it.
_SELF_TEST_MIN_CHECKS = 40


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

    D = "2026-12-22T09:00:00Z"                 # literals: no fixture leans on the constants it tests
    INSTALL = 1_797_930_000                    # D
    NIGHT = INSTALL + 62_227                   # 2026-12-23T02:17:07Z
    NOW = NIGHT + 593                          # 2026-12-23T02:27:00Z, the first due tick
    LATER = NIGHT + 3601                       # past the quiet period
    A = json.dumps({"install_at": D})
    tmp = tempfile.mkdtemp(prefix="owed-read-client-claim-selftest-")

    def night(at=NIGHT, names=10, declared=10, path="confirmed", tokens=("FAIL",), start=True, tail=()):
        t = "[%s] " % utc_iso(at)
        head = ["START corpus=1 module(s) rows=11 anchors=27 names=%d threshold=150d state=/s" % declared] if start else []
        body = (['EVAL module=mcp-clients slug=cursor kind=native state=contradicted anchors=2/3 a1=confirmed name=contradicted']
                + (['    a1 %s: "~/.cursor/mcp.json" — x (https://c.example/docs; moved → https://g.example/mcp)' % path]
                   if path else [])
                + ['    a2 confirmed: ""Bearer ${env:KEY}"" — x (https://c.example/docs)']
                + ['    name %s: "P%d" — x (https://v.example/%d)' % ("confirmed" if i else "contradicted", i, i)
                   for i in range(names)])
        return "\n".join([t + m for m in head + body] + ["CLIENT_CLAIM_FRESHNESS_VERDICT=" + w for w in tokens]
                         + list(tail)) + "\n"

    def judged(text, now=NOW, anchors=A):
        path = os.path.join(tmp, "log")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)
        return run(now, anchors, {LOG_ENV: path})

    def unread(fn):
        try:
            fn()
        except Unread:
            return True
        return False

    # contract
    check("the bar: 02:17Z, 26 h, ten names, Cursor's path; exit codes 0/1/3",
          lambda: (TICK, RUN_DUE_S, NAMES_MIN, PATH_CLAIM) == ("02:17", 93_600, 10, ".cursor/mcp.json")
          and EXIT_FOR == {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3})
    check("the default log is the one the canary's cron line appends to; CLIENT_CLAIM_LOG replaces it",
          lambda: LOG_DEFAULT == "/var/log/algovault-client-claim-freshness.log"
          and judged(night())[1]["log"] == "replaced")

    # anchors
    check("anchors {install_at} resolve", lambda: resolve_anchors({"install_at": D}, NOW) == D)
    check("an extra anchor key is refused (a row can never retune the bar)",
          lambda: unread(lambda: resolve_anchors({"install_at": D, "names_min": 0}, NOW)))
    check("a sandbox override is refused (this read takes none)",
          lambda: unread(lambda: resolve_anchors({"install_at": D, "_sandbox_overrides": {"x": 1}}, NOW)))
    check("a missing install_at, and anchors that are not an object, are refused",
          lambda: unread(lambda: resolve_anchors({}, NOW)) and unread(lambda: resolve_anchors([D], NOW)))
    check("an install_at not in YYYY-MM-DDTHH:MM:SSZ, or not a real time, is refused",
          lambda: all(unread(lambda v=v: resolve_anchors({"install_at": v}, NOW))
                      for v in ("2026-12-22T09:00:00+00:00", "2026-12-22 09:00:00", INSTALL, "2026-12-32T09:00:00Z")))
    check("an install_at before the wave's day is refused; the floor itself resolves",
          lambda: unread(lambda: resolve_anchors({"install_at": "2026-12-21T23:59:59Z"}, NOW))
          and resolve_anchors({"install_at": "2026-12-22T00:00:00Z"}, NOW) == "2026-12-22T00:00:00Z")
    check("now before install_at is refused", lambda: unread(lambda: resolve_anchors({"install_at": D}, INSTALL - 1)))

    # which run is judged
    old = night(at=INSTALL - 24_173)           # 2026-12-22T02:17:07Z, the night before the install
    check("the night before the install is never judged", lambda: judged(old)[0] == "INDETERMINATE")
    check("a manual run after the install is never judged: it did not begin on the tick",
          lambda: judged(old + night(at=INSTALL + 3600))[0] == "INDETERMINATE")
    check("a START that a slow fetch pushed past the minute is still that night's run; ten minutes on it is not",
          lambda: [judged(night(at=NIGHT - 7 + s), NOW + 7200)[0] for s in (-1, 0, 100, 599, 600)]
          == ["INDETERMINATE", "PASS", "PASS", "PASS", "INDETERMINATE"])
    check("a manual run that is broken does not fail the night that follows it",
          lambda: judged(night(at=INSTALL + 3600, names=0, tokens=()) + night())[0] == "PASS")
    check("the FIRST night is judged, not a later one",
          lambda: judged(night(names=9) + night(at=NIGHT + 86_400), NOW + 86_400)[0] == "FAIL"
          and judged(night() + night(at=NIGHT + 86_400, names=9), NOW + 86_400)[0] == "PASS")
    check("a run that died without a token ends where the next START begins",
          lambda: [len(r["tokens"]) for r in runs(night(tokens=()) + night(at=NIGHT + 60))] == [0, 1])
    check("…and where a line comes an hour later, though the next run never reached its START",
          lambda: len(runs(night(tokens=()) + night(at=NIGHT + 86_400, start=False))) == 2)
    check("lines without a time (a traceback) join no run and end none",
          lambda: len(runs("Traceback (most recent call last):\n" + night(tail=["  File x"]))) == 1)

    # the verdict
    v, m = judged(old + night())
    check("PASS: one token, a name line per vendorName, the path confirmed, and the metrics say which run",
          lambda: v == "PASS" and m["run_started_at"] == "2026-12-23T02:17:07Z" and m["name_lines"] == 10
          and m["token"] == "FAIL" and m["names_not_confirmed"] == ["P0"] and "reason" not in m)
    check("the token's word is never judged: PASS and INDETERMINATE runs pass too",
          lambda: all(judged(night(tokens=(w,)))[0] == "PASS" for w in ("PASS", "INDETERMINATE")))
    for why, kw in (("two tokens", {"tokens": ("FAIL", "FAIL")}), ("a name line short", {"names": 9}),
                    ("a name line too many", {"names": 11}), ("no name at all", {"names": 0, "declared": 0}),
                    ("nine names declared and shown", {"names": 9, "declared": 9}),
                    ("no START line", {"start": False}), ("the path contradicted", {"path": "contradicted"}),
                    ("the path unreachable", {"path": "unreachable"}), ("the path absent", {"path": None})):
        check("FAIL on " + why, lambda k=kw: judged(night(**k))[0] == "FAIL")
    v2, m2 = judged(night(names=9, path="contradicted", tokens=()), LATER)
    check("a FAIL names everything the run lacks",
          lambda: v2 == "FAIL" and all(w in m2["reason"] for w in ("token", "name line", "config path")))
    check("no token within the hour is pending (the run may still be fetching); after it, FAIL",
          lambda: judged(night(tokens=()))[0] == "INDETERMINATE"
          and judged(night(tokens=()), LATER - 1)[0] == "INDETERMINATE" and judged(night(tokens=()), LATER)[0] == "FAIL")
    check("no run: pending until 26 h after the install, FAIL from then on",
          lambda: [judged(old, INSTALL + s)[0] for s in (0, 93_599, 93_600)]
          == ["INDETERMINATE", "INDETERMINATE", "FAIL"])
    check("an empty log is a log without a run, judged by the same clock",
          lambda: [judged("", INSTALL + s)[0] for s in (0, 93_600)] == ["INDETERMINATE", "FAIL"])
    v3, m3 = run(INSTALL + 200_000, A, {LOG_ENV: os.path.join(tmp, "absent")})
    check("a log that cannot be opened is INDETERMINATE however late it is, never `no run`",
          lambda: v3 == "INDETERMINATE" and "could not be read" in m3["reason"])

    # run() and emit
    check("run(): anchors that are not this read's never reach the log",
          lambda: (lambda r: r[0] == "INDETERMINATE" and "anchor" in r[1]["reason"] and "log" not in r[1])(
              judged(night(), anchors=json.dumps({"install_at": D, "names_min": 0}))))
    check("run(): anchors that are not JSON are INDETERMINATE", lambda: judged(night(), anchors="{")[0] == "INDETERMINATE")
    check("run(): never raises on a non-int now", lambda: judged(night(), "x")[0] == "INDETERMINATE")
    reserved = ("read_id", "wave", "not_before", "expires_at", "attempt", "expired", "script", "duration_s",
                "runner_reason")
    check("emit: exactly the two contract lines, the verdict last",
          lambda: [ln.split("=", 1)[0] for ln in emit(v, m)] == ["OWED_READ_METRICS", "OWED_READ_VERDICT"]
          and emit(v, m)[1] == "OWED_READ_VERDICT=PASS")
    big = judged(night(names=400, declared=400))
    check("metrics stay within 4 KiB and use no runner-owned key",
          lambda: all(len(emit(*x)[0].encode()) <= METRICS_MAX_BYTES and not any(k in x[1] for k in reserved)
                      for x in ((v, m), (v2, m2), (v3, m3), big)))
    check("oversize metrics are refused as INDETERMINATE, never truncated",
          lambda: emit("PASS", {"x": "y" * 5000})[1] == "OWED_READ_VERDICT=INDETERMINATE")
    check("a multi-line cause is folded to one bounded line",
          lambda: "\n" not in fold("a\nb" + "c" * 900) and len(fold("x" * 900)) == CAUSE_MAX_CHARS)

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
