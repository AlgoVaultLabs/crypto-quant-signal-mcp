#!/usr/bin/env python3
"""owed-read-coin-names-30d.py — OPS-COIN-NAMES-W7 CH3 (arc ARC-COIN-NAMES, T6).

Once a day coin-name-check.sh checks that no exchange's code went out, that every contract answers to its name, and that
the name leads to the right asset. This read says whether that held for 30 days. It judges the records of that check and
nothing else: no list, no exchange, no name. owed-read-runner.py runs it hourly while it is due, and it prints

    OWED_READ_METRICS=<json object, <= 4 KiB>
    OWED_READ_VERDICT=PASS|FAIL|INDETERMINATE

── THE RULE (pre-registered in the wave's spec, CH3 — this file implements it, never retunes it) ──
Judged are the records of the 30 days after install_at.
  FAIL           one of them has `codes_sent`, `out_of_reach` or `wrong_asset` above 0, whatever its verdict. Pages Mr.1
                 once (OWED_READ_FAIL).
  PASS           none has, 27 or more UTC days have a PASS record, and the newest record of the file has `excused` 0.
  INDETERMINATE  anything else: fewer days, a line that cannot be read, no file, 30 days not over.

How the rule reads what it does not spell out:
  * The newest record may be younger than the 30 days: it only says whether a name is still excused now.
  * The daily check counts `excused` over the exchanges it read. A newest record with anything in its `unread` proves no
    0, whatever it counts: the next daily record decides. (Ruled before the first read.)
  * A line that is no record may be the one that breaks the rule, so a single one rules out a PASS. The metrics count them.
  * Two contracts of one exchange under one name (`twice`) are none of the three faults. Their record is a FAIL, so its
    day is no PASS day.

COIN_NAME_CHECK_RECORDS replaces the file's path (the wrapper's own seam); the metrics say so. Stdlib only.

    owed-read-coin-names-30d.py --run --now EPOCH [--sandbox] < anchors.json   (the runner)
    owed-read-coin-names-30d.py --self-test
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import tempfile
import time
from collections import Counter
from datetime import datetime, timezone

# ── the pre-registration (the wave's spec, CH3) ──
WAVE = "OPS-COIN-NAMES-W7"
READ_ID = "coin-names-30d"
WINDOW_S = 30 * 86_400
DAYS_MIN = 27
FAULTS = ("codes_sent", "out_of_reach", "wrong_asset")
INSTALL_AT_FLOOR = "2026-12-26T00:00:00Z"       # the day the daily check was installed: it has no earlier record
ANCHOR_KEYS = ("install_at",)                   # a registry row can select this read, never retune it
ISO_Z = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")

RECORDS_ENV = "COIN_NAME_CHECK_RECORDS"
RECORDS_DEFAULT = "/var/lib/algovault-monitoring/coin-name-check.jsonl"

# What the daily check writes (pinned on both sides: tests/unit/owed-read-coin-names-30d.test.ts feeds this file the
# lines of the shipped wrapper).
COUNTS = FAULTS + ("excused",)
RECORD_AT = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")

EXIT_FOR = {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3}
METRICS_MAX_BYTES = 4096
CAUSE_MAX_CHARS = 300
SHOWN = 5


class Unread(Exception):
    """Something this read was handed and could not read. Always INDETERMINATE."""


def fold(text, limit=CAUSE_MAX_CHARS):
    return " ".join(str(text).split())[:limit]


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
        raise Unread("anchor install_at %s is before the daily check (%s)" % (d, INSTALL_AT_FLOOR))
    if type(now) is not int or now < at:
        raise Unread("now=%r is before install_at %s" % (now, d))
    return d


# ── the daily check's records ────────────────────────────────────────────────────────────────

def record_in(line):
    """A record as the daily check writes it, with its time in `epoch`, or None. The wrapper's own record, for a judge
    that gave none, has no counts."""
    try:
        r = json.loads(line)
        counts = [r.get(name) for name in COUNTS]
        counted = all(type(n) is int and n >= 0 for n in counts)
        gave_none = r["verdict"] == "INDETERMINATE" and r["unread"] and counts == [None] * len(COUNTS)
        if (r["v"] == 1 and r["verdict"] in EXIT_FOR and isinstance(r["unread"], list) and (counted or gave_none)
                and RECORD_AT.match(r["at"])):
            return dict(r, epoch=datetime.fromisoformat(r["at"][:-1] + "+00:00").timestamp())
    except (ValueError, KeyError, TypeError, AttributeError):
        pass
    return None


def read_records(env=None):
    """-> (records, oldest first; how many lines are none; whether the path was replaced), or raises Unread."""
    env = os.environ if env is None else env
    raw = env.get(RECORDS_ENV)
    replaced = bool(raw and raw.strip())
    try:
        with open(raw if replaced else RECORDS_DEFAULT, encoding="utf-8", errors="replace") as fh:
            lines = [line for line in fh.read().split("\n") if line.strip()]
    except OSError as e:
        raise Unread("the daily check's records could not be read: %s: %s" % (type(e).__name__, e)) from None
    records = [r for r in map(record_in, lines) if r]
    return sorted(records, key=lambda r: r["epoch"]), len(lines) - len(records), replaced


# ── the read ─────────────────────────────────────────────────────────────────────────────────

def still_owed(not_records, days, newest):
    """What keeps a file without a fault from a PASS."""
    owed = []
    if not_records:
        owed.append("%d line(s) of the file are no record of the daily check" % not_records)
    if days < DAYS_MIN:
        owed.append("only %d of the 30 days have a PASS record, %d needed" % (days, DAYS_MIN))
    if newest is None:
        owed.append("no record says whether a name is still excused")
    elif newest["excused"]:
        owed.append("the newest record (%s) has %d excused" % (newest["at"], newest["excused"]))
    elif newest["unread"]:
        owed.append("the newest record (%s) could not read %s, so it proves no excused 0"
                    % (newest["at"], ", ".join(newest["unread"])))
    return owed


def run(now, anchors_json, env=None):
    """-> (verdict, metrics). Never raises."""
    metrics = {"owner_wave": WAVE, "read_at": utc_iso(now) if type(now) is int else None,
               "rule": {"window_s": WINDOW_S, "days_min": DAYS_MIN}, "records": 0, "days": 0, "not_records": 0}
    try:
        try:
            anchors = json.loads(anchors_json or "null")
        except ValueError as e:
            raise Unread("anchors are not JSON: %s" % str(e)[:80]) from None
        install_at = resolve_anchors(anchors, now)
        start = iso_epoch(install_at)
        end = start + WINDOW_S
        metrics.update(install_at=install_at, window_ends=utc_iso(end))
        records, not_records, replaced = read_records(env)
        window = [r for r in records if start <= r["epoch"] < end]
        days = len({r["at"][:10] for r in window if r["verdict"] == "PASS"})
        with_fault = {name: [r["at"][:10] for r in window if r.get(name)] for name in FAULTS}
        legs = {name: {"verdict": "FAIL", "runs": len(on), "first": on[0]} for name, on in with_fault.items() if on}
        newest = records[-1] if records else None
        if newest:
            newest = {"at": newest["at"], "excused": newest.get("excused"),
                      "unread": [fold(x, 60) for x in newest["unread"][:SHOWN]]}
        metrics.update(log="replaced" if replaced else "default", records=len(window), days=days, not_records=not_records,
                       verdicts=dict(Counter(r["verdict"] for r in window)), legs=legs, newest=newest)
        if now < end:
            raise Unread("pending: the 30 days are over at %s" % utc_iso(end))
        if legs:
            return "FAIL", dict(metrics, reason=fold("; ".join(
                "%s on %d run(s), first on %s" % (name, leg["runs"], leg["first"]) for name, leg in legs.items())))
        owed = still_owed(not_records, days, newest)
        if owed:
            raise Unread("; ".join(owed))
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
    lines = emit(*run(a.now, sys.stdin.read()))
    print("\n".join(lines))
    return EXIT_FOR[lines[-1].split("=", 1)[1]]


# ── Self-test (hermetic: the records are a temp file; nothing reads /var/lib) ──────────────────────────

# Floor = the measured check count, so removing any scenario trips it.
_SELF_TEST_MIN_CHECKS = 55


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

    D = "2026-12-27T08:00:00Z"                 # literals: no fixture leans on the constants it tests
    INSTALL = 1_798_358_400                    # D
    END = INSTALL + 2_592_000                  # 2027-01-26T08:00:00Z
    A = json.dumps({"install_at": D})
    tmp = tempfile.mkdtemp(prefix="owed-read-coin-names-selftest-")
    path = os.path.join(tmp, "records.jsonl")

    def at(epoch, ms=375):
        return "%s.%03dZ" % (utc_iso(epoch)[:-1], ms)

    def day(n, verdict="PASS", **more):
        """The run at 16:25:03Z on day n after the install (1..30 are inside the 30 days)."""
        return dict({"v": 1, "at": at(INSTALL + 30_303 + (n - 1) * 86_400), "verdict": verdict, "unread": [],
                     "codes_sent": 0, "out_of_reach": 0, "wrong_asset": 0, "twice": 0, "excused": 0, "paused": 454, "renamed": 13},
                    **more)

    def gave_none(n):
        """What the wrapper writes for a judge that gave no record."""
        return {"v": 1, "at": day(n)["at"], "verdict": "INDETERMINATE", "unread": ["the app"],
                "nameless": [], "off": [], "actions": []}

    def judged(*changed, n=30, now=END + 1_620, anchors=A, tail="", order=1):
        """n clean days, with these records in place of their own days."""
        by_day = {r["at"]: r for r in [day(i) for i in range(1, n + 1)]}
        by_day.update({r["at"]: r for r in changed})
        with open(path, "w", encoding="utf-8") as fh:
            fh.write("".join(json.dumps(r) + "\n" for r in list(by_day.values())[::order]) + tail)
        return run(now, anchors, {RECORDS_ENV: path})

    def unread(fn):
        try:
            fn()
        except Unread:
            return True
        return False

    def said(result, verdict, *words):
        return result[0] == verdict and all(w in result[1]["reason"] for w in words)

    # contract
    check("the bar: 30 days, 27 of them, three faults; exit codes 0/1/3",
          lambda: (WINDOW_S, DAYS_MIN, FAULTS) == (2_592_000, 27, ("codes_sent", "out_of_reach", "wrong_asset"))
          and EXIT_FOR == {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3})
    check("the default file is the daily check's own; COIN_NAME_CHECK_RECORDS replaces it",
          lambda: RECORDS_DEFAULT == "/var/lib/algovault-monitoring/coin-name-check.jsonl" and judged()[1]["log"] == "replaced")

    # anchors
    check("anchors {install_at} resolve", lambda: resolve_anchors({"install_at": D}, END) == D)
    check("an extra anchor key is refused (a row can never retune the bar)",
          lambda: unread(lambda: resolve_anchors({"install_at": D, "days_min": 0}, END)))
    check("a sandbox override is refused (this read takes none)",
          lambda: unread(lambda: resolve_anchors({"install_at": D, "_sandbox_overrides": {"x": 1}}, END)))
    check("a missing install_at, and anchors that are not an object, are refused",
          lambda: unread(lambda: resolve_anchors({}, END)) and unread(lambda: resolve_anchors(["install_at"], END)))
    check("an install_at not in YYYY-MM-DDTHH:MM:SSZ, or not a real time, is refused",
          lambda: all(unread(lambda v=v: resolve_anchors({"install_at": v}, END))
                      for v in ("2026-12-27T08:00:00+00:00", "2026-12-27T8:00:00Z", INSTALL, "2026-12-32T08:00:00Z")))
    check("an install_at before the daily check's day is refused; the floor itself resolves",
          lambda: unread(lambda: resolve_anchors({"install_at": "2026-12-25T23:59:59Z"}, END))
          and resolve_anchors({"install_at": "2026-12-26T00:00:00Z"}, END) == "2026-12-26T00:00:00Z")
    check("now before install_at is refused", lambda: unread(lambda: resolve_anchors({"install_at": D}, INSTALL - 1)))

    # the 30 days
    v, m = judged()
    check("PASS: 30 clean days, and the metrics count them",
          lambda: v == "PASS" and (m["records"], m["days"], m["verdicts"], m["not_records"], m["legs"]) == (30, 30, {"PASS": 30}, 0, {})
          and m["newest"] == {"at": "2027-01-25T16:25:03.375Z", "excused": 0, "unread": []} and "reason" not in m)
    check("before the 30 days are over there is no verdict, broken or not; from the last second on there is",
          lambda: [judged(day(2, codes_sent=1), now=t)[0] for t in (END - 1, END)] == ["INDETERMINATE", "FAIL"])
    check("…but the metrics count what is there already",
          lambda: (lambda r: said(r, "INDETERMINATE", "pending") and (r[1]["records"], r[1]["days"]) == (2, 2))(
              judged(n=2, now=INSTALL + 200_000)))
    check("27 PASS days are enough", lambda: judged(n=27)[0] == "PASS")
    check("26 are not", lambda: said(judged(n=26), "INDETERMINATE", "only 26 "))
    check("a day whose record is a FAIL or INDETERMINATE is no PASS day: 27 and 3 of them pass, 26 and 4 do not",
          lambda: [judged(day(3, "FAIL", twice=1), day(4, "INDETERMINATE", unread=["GATE list"]), gave_none(5), *more)[0]
                   for more in ([], [gave_none(6)])] == ["PASS", "INDETERMINATE"])
    check("two records of one day are one day",
          lambda: said(judged(dict(day(26), at=day(26)["at"][:11] + "18:00:00.000Z"), n=26), "INDETERMINATE", "only 26 "))
    check("a record before the install or after the 30 days is no day",
          lambda: said(judged(day(0), day(31), n=26), "INDETERMINATE", "only 26 "))
    edge = {"in": (at(INSTALL, 0), at(END - 1, 999)), "out": (at(INSTALL - 1, 999), at(END, 0))}
    check("…to the millisecond, at both ends",
          lambda: [[judged(day(9, "FAIL", codes_sent=1, at=t))[0] for t in edge[side]] for side in ("in", "out")]
          == [["FAIL", "FAIL"], ["PASS", "PASS"]])

    # the three faults
    for fault in ("codes_sent", "out_of_reach", "wrong_asset"):
        check("FAIL: %s above 0 on one day, whatever that record's verdict" % fault,
              lambda f=fault: all(said(judged(day(9, verdict, **{f: 1})), "FAIL", f + " on 1 run(s), first on 2027-01-04")
                                  for verdict in ("FAIL", "INDETERMINATE", "PASS")))
    check("the metrics name each fault, its runs and its first day, and no other",
          lambda: judged(day(9, "FAIL", codes_sent=2), day(12, "FAIL", codes_sent=1, wrong_asset=1))[1]["legs"] == {
              "codes_sent": {"verdict": "FAIL", "runs": 2, "first": "2027-01-04"},
              "wrong_asset": {"verdict": "FAIL", "runs": 1, "first": "2027-01-07"}})
    check("no other count is a fault",
          lambda: all(judged(day(9, "FAIL", **{name: 1}))[0] == "PASS" for name in ("twice", "excused", "paused", "renamed")))
    check("a fault before the install or after the 30 days is not judged",
          lambda: judged(day(0, "FAIL", codes_sent=1), day(31, "FAIL", codes_sent=1))[0] == "PASS")
    check("a fault is a FAIL on fewer than 27 days, beside a line that is no record and under an excused name too",
          lambda: judged(day(9, "FAIL", codes_sent=1), n=12)[0] == "FAIL"
          and judged(day(9, "FAIL", codes_sent=1), day(30, excused=1), tail='{"v":1,"at":"20')[0] == "FAIL")

    # the newest record
    check("an excused name on an older day passes, on the newest it does not",
          lambda: judged(day(29, excused=1))[0] == "PASS"
          and said(judged(day(30, excused=1)), "INDETERMINATE", "newest record (2027-01-25T16:25:03.375Z) has 1 excused"))
    check("the newest record may be younger than the 30 days, and decides alone",
          lambda: [judged(day(30, excused=a), day(31, excused=b))[0] for a, b in ((0, 1), (1, 0))] == ["INDETERMINATE", "PASS"])
    check("newest is by its time, not by its place in the file",
          lambda: [judged(day(1, excused=a), day(30, excused=b), order=-1)[0] for a, b in ((0, 1), (1, 0))]
          == ["INDETERMINATE", "PASS"])
    check("a newest record that did not read everything proves no excused 0",
          lambda: said(judged(day(30, "INDETERMINATE", unread=["BINANCE list", "bot"])), "INDETERMINATE",
                       "could not read BINANCE list, bot"))
    check("…nor does the one the wrapper wrote for a judge that gave none",
          lambda: said(judged(gave_none(30)), "INDETERMINATE", "could not read the app"))
    check("…and the next daily record decides",
          lambda: [judged(day(30, "INDETERMINATE", unread=["BINANCE list"]), day(31, excused=e))[0] for e in (0, 1)]
          == ["PASS", "INDETERMINATE"])

    # what cannot be read
    not_ours = {
        "a line cut short": json.dumps(day(3))[:60], "a list": [], "null": None, "a number": 7,
        "another version": day(3, v=2), "an unknown verdict": day(3, verdict="OK"),
        "an `unread` that is no list": day(3, unread="bot"), "a day without a time": day(3, at="2026-12-29"),
        "a time without milliseconds": day(3, at="2026-12-29T16:25:03Z"), "no real time": day(3, at="2026-12-32T16:25:03.375Z"),
        "an object without the keys": {}, "a count that is a text": day(3, codes_sent="0"),
        "a count that is true": day(3, excused=True), "a count below 0": day(3, wrong_asset=-1),
        "one count missing": day(3, "INDETERMINATE", unread=["bot"], out_of_reach=None),
        "no counts under a PASS": dict(gave_none(3), verdict="PASS"), "no counts, and all was read": dict(gave_none(3), unread=[])}
    for what, line in not_ours.items():
        check("no record of the daily check, so INDETERMINATE and counted: %s" % what,
              lambda t=line if isinstance(line, str) else json.dumps(line):
              said(judged(tail=t), "INDETERMINATE", "1 line(s)") and judged(tail=t)[1]["not_records"] == 1)
    check("every such line is counted, and an empty one is none",
          lambda: judged(tail="\n[]\n\n[]\n")[1]["not_records"] == 2 and judged(tail="\n\n")[0] == "PASS")
    absent = {RECORDS_ENV: os.path.join(tmp, "absent")}
    check("a file that cannot be opened, and one without a record, are INDETERMINATE, with their counts",
          lambda: all(said(r, "INDETERMINATE", why) and (r[1]["records"], r[1]["days"], r[1]["not_records"]) == (0, 0, 0)
                      for r, why in ((run(END, A, absent), "could not be read"), (judged(n=0), "no record says"))))

    # run() and emit
    check("run(): foreign anchors, anchors that are not JSON and a non-int now are INDETERMINATE and read no file",
          lambda: all(said(r, "INDETERMINATE", why) and "log" not in r[1] for r, why in (
              (judged(anchors=json.dumps({"install_at": D, "days_min": 0})), "days_min"), (judged(anchors="{"), "not JSON"),
              (judged(now="x"), "now='x'"))))
    check("run(): a fault of its own is INDETERMINATE, never a crash",
          lambda: said(run(END, A, 7), "INDETERMINATE", "fault AttributeError"))
    reserved = ("read_id", "wave", "not_before", "expires_at", "attempt", "expired", "script", "duration_s", "runner_reason")
    big = judged(*[day(i, "FAIL", codes_sent=9, out_of_reach=9, wrong_asset=9, unread=["新" * 300] * 50)
                   for i in range(1, 31)])
    check("metrics stay within 4 KiB and use no runner-owned key, however much is broken",
          lambda: big[0] == "FAIL" and all(len(emit(*x)[0].encode()) <= 4096 and emit(*x)[1] == "OWED_READ_VERDICT=" + x[0]
                                           and not any(k in x[1] for k in reserved) for x in ((v, m), big)))
    check("oversize metrics are refused as INDETERMINATE, never truncated",
          lambda: emit("PASS", {"x": "y" * 5000})[1] == "OWED_READ_VERDICT=INDETERMINATE")
    check("a multi-line cause is folded to one bounded line",
          lambda: "\n" not in fold("a\nb" + "c" * 900) and len(fold("x" * 900)) == CAUSE_MAX_CHARS)
    shutil.rmtree(tmp, ignore_errors=True)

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
