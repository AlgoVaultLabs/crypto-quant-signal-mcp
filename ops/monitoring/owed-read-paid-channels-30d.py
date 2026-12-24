#!/usr/bin/env python3
"""owed-read-paid-channels-30d.py — OPS-PAID-CHANNELS-30D-READ-W1 (arc ARC-PAID-CHANNELS, T8).

paid-channels-report.sh records once a day who paid us and where each tool is listed, and pages each break. This read
says when 30 days in a row were clean. It judges those records and fetches nothing. owed-read-runner.py runs it hourly
while it is due, and it prints

    OWED_READ_METRICS=<json object, <= 4 KiB>
    OWED_READ_VERDICT=PASS|FAIL|INDETERMINATE

── THE RULE (pre-registered in the wave's spec — this file implements it, never retunes it) ──
  Answer         a site's part of a record (`coinbase`, `okx`, `circle`). A missing or null part, a record the wrapper
                 wrote for a run that gave none, or a line that is no record is no answer. It is never "not listed".
  Watched        Coinbase's six and okx.ai's five, below. A Circle tool from the first record that lists it. Only
                 `listed` is read.
  Lost           a watched tool is not listed in two of that site's answers in a row.
  Clean run      starts at a record with verdict PASS in which all eleven are listed. It ends when a tool is lost, or
                 when more than 7 days and 1 hour pass between two PASS records (the last one and `--now` included).
                 The next run starts by the same rule.
  PASS           a run's first and last PASS records are 30 days apart, less 1 hour. A PASS record compares every
                 payment ever made with its row, so the last one speaks for the whole run.
  FAIL           `judge_by` is reached and no run got there. Pages Mr.1 once (OWED_READ_FAIL).
  INDETERMINATE  anything else, or no readable file.

How the rule reads what it does not spell out:
  * While OKX reviews our agent, a record says `okx_state: "review"` and lists none of its tools. That is not listed:
    the daily report pages nobody for it, and this read still ends the run. (Ruled before the first run began.)
  * A tool that an answer does not name is not listed in it.
  * The record that shows a tool lost is not in the run it ends. No run starts while a tool is lost, a Circle tool too.
  * A run that got to 30 days counts though it ended later, and though `judge_by` has passed.
  * A file that opens but holds no record has no run: INDETERMINATE until `judge_by`, then FAIL.

PAID_CHANNELS_RECORDS replaces the file's path (the wrapper's own seam); the metrics say so. Stdlib only.

    owed-read-paid-channels-30d.py --run --now EPOCH [--sandbox] < anchors.json   (the runner)
    owed-read-paid-channels-30d.py --self-test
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

# ── the pre-registration (the wave's spec) ──
WAVE = "OPS-PAID-CHANNELS-30D-READ-W1"
READ_ID = "paid-channels-30d"
COINBASE = ("get_trade_signal", "get_market_regime", "scan_trade_calls", "scan_funding_arb", "pre_trade_check",
            "get_support_resistance_zones")
OKX = ("get_trade_call", "get_market_regime", "scan_trade_calls", "scan_funding_arb", "pre_trade_check")
CLEAN_DAYS = 30
SLACK_MS = 3_600_000                            # the daily run starts at 07:43 and may end some minutes later each day
CLEAN_MS = CLEAN_DAYS * 86_400_000 - SLACK_MS
GAP_MS = 7 * 86_400_000 + SLACK_MS
LOST_AFTER = 2
ANCHOR_KEYS = ("clean_days", "coinbase", "judge_by", "okx")    # a registry row can select this read, never retune it
ISO_Z = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")

RECORDS_ENV = "PAID_CHANNELS_RECORDS"
RECORDS_DEFAULT = "/var/lib/algovault-monitoring/paid-channels-report.jsonl"
# What the daily job writes (pinned on both sides: tests/unit/owed-read-paid-channels-30d.test.ts feeds this file the
# records of its judge() and of its wrapper).
RECORD_AT = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{3}))?Z$")

EXIT_FOR = {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3}
METRICS_MAX_BYTES = 4096
CAUSE_MAX_CHARS = 300


class Unread(Exception):
    """Something this read was handed and could not read. Always INDETERMINATE."""


def fold(text, limit=CAUSE_MAX_CHARS):
    return " ".join(str(text).split())[:limit]


def iso_epoch(iso):
    return int(datetime.strptime(iso, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp())


def utc_iso(epoch):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(epoch))


def ms_iso(ms):
    return utc_iso(ms // 1000)


# ── anchors ──────────────────────────────────────────────────────────────────────────────────

def resolve_anchors(anchors):
    """-> judge_by in epoch seconds, or raises Unread. The tools and the days must be this file's own."""
    if not isinstance(anchors, dict):
        raise Unread("anchors are not a JSON object")
    if sorted(anchors) != list(ANCHOR_KEYS):
        raise Unread("anchor keys %s are not %s (this read takes no override)"
                     % (",".join(sorted(map(str, anchors))), ",".join(ANCHOR_KEYS)))
    for key, own in (("coinbase", list(COINBASE)), ("okx", list(OKX)), ("clean_days", CLEAN_DAYS)):
        if anchors[key] != own:
            raise Unread("anchor %s=%s is not this read's own" % (key, json.dumps(anchors[key])[:120]))
    d = anchors["judge_by"]
    if not isinstance(d, str) or not ISO_Z.match(d):
        raise Unread("anchor judge_by=%r is not YYYY-MM-DDTHH:MM:SSZ" % (d,))
    try:
        return iso_epoch(d)
    except ValueError:
        raise Unread("anchor judge_by=%r is not a real time" % d) from None


# ── the daily records ────────────────────────────────────────────────────────────────────────

def record_in(line):
    """A record as the wrapper knows one, with its time in `ms`, or None."""
    try:
        r = json.loads(line)
        if r["v"] == 1 and r["verdict"] in EXIT_FOR and isinstance(r["actions"], list):
            second, ms = RECORD_AT.match(r["at"]).groups()
            return dict(r, ms=iso_epoch(second + "Z") * 1000 + int(ms or 0))
    except (ValueError, KeyError, TypeError, AttributeError):
        pass
    return None


def read_records(now, env=None):
    """-> (records up to now, oldest first; lines that are no record; replaced), or raises Unread."""
    env = os.environ if env is None else env
    replaced = env.get(RECORDS_ENV)
    try:
        # Never splitlines(): a text in a record may hold a character that ends a line for Python, and for nobody else.
        with open(replaced or RECORDS_DEFAULT, encoding="utf-8", errors="replace") as fh:
            lines = [ln for ln in fh.read().split("\n") if ln.strip()]
    except OSError as e:
        raise Unread("the daily records could not be read: %s: %s" % (type(e).__name__, e)) from None
    records = [r for r in map(record_in, lines) if r]
    return (sorted((r for r in records if r["ms"] // 1000 <= now), key=lambda r: r["ms"]), len(lines) - len(records),
            bool(replaced))


def answer(record, site):
    """The tools this site lists in this record, or None: it gave no answer."""
    part = record.get(site)
    if not isinstance(part, dict):
        return None
    return {tool for tool, shown in part.items() if isinstance(shown, dict) and shown.get("listed") is True}


# ── the read ─────────────────────────────────────────────────────────────────────────────────

def walk(records, now):
    """-> (runs, the last one open or not; what each site's last answer leaves out; when Circle first listed a tool)."""
    runs, current = [], None
    watched = {"coinbase": set(COINBASE), "okx": set(OKX), "circle": set()}
    missed = Counter()                          # (site, tool) -> that site's answers in a row that do not list it
    left_out = {site: None for site in watched}
    circle_first = None

    def unless_silent(until):
        """The run, or None: at this time its last PASS record is too long ago."""
        if current and until - current["last"] > GAP_MS:
            current["ended"] = "no PASS record for more than 7 days and 1 hour after %s" % ms_iso(current["last"])
            return None
        return current

    for r in records:
        current = unless_silent(r["ms"])
        for site, tools in watched.items():
            listed = answer(r, site)
            if listed is None:
                continue
            if site == "circle":
                tools |= listed
                circle_first = circle_first or (r["at"][:10] if listed else None)
            for tool in tools:
                missed[site, tool] = 0 if tool in listed else missed[site, tool] + 1
            left_out[site] = sorted(tools - listed)
        lost = sorted("%s %s" % key for key, n in missed.items() if n >= LOST_AFTER)
        if current and lost:
            current["ended"] = "%s: lost %s" % (ms_iso(r["ms"]), ", ".join(lost))
            current = None
        if r["verdict"] != "PASS":
            continue
        if current:
            current["last"] = r["ms"]
        elif not lost and all(set(own) <= (answer(r, site) or set())
                              for site, own in (("coinbase", COINBASE), ("okx", OKX))):
            current = {"start": r["ms"], "last": r["ms"], "ended": None}
            runs.append(current)
    unless_silent(now * 1000)
    return runs, left_out, circle_first


def got_there(run):
    return run["last"] - run["start"] >= CLEAN_MS


def figures(count, records):
    """What `count` makes of the records, or None where one has them in another form. A figure judges nothing."""
    try:
        return count(records)
    except (AttributeError, KeyError, TypeError, IndexError):
        return None


def payments(records):
    """Per rail the calls of the last 30 days, ours and from outside, as the last record that read the rail has them."""
    out = {}
    for r in records:
        for rail, tools in (r.get("paid") or {}).items():
            if isinstance(tools, dict):
                sums = [t["d30"] for t in tools.values()]
                out[rail] = {"ours": sum(s[0] for s in sums), "outside": sum(s[2] for s in sums), "on": r["at"][:10]}
    return out


def added(records):
    """Per rail the payments the daily job had to add, because our server had recorded none."""
    out = Counter()
    for r in records:
        for rail, n in ((r.get("ledger") or {}).get("added") or {}).items():
            out[rail] += n
    return dict(out)


def run(now, anchors_json, env=None):
    """-> (verdict, metrics). Never raises."""
    metrics = {"owner_wave": WAVE, "read_at": utc_iso(now) if type(now) is int else None,
               "rule": {"clean_days": CLEAN_DAYS, "slack_h": SLACK_MS // 3_600_000, "gap_h": GAP_MS // 3_600_000,
                        "lost_after": LOST_AFTER}}
    try:
        if type(now) is not int:
            raise Unread("now=%r is no epoch" % (now,))
        try:
            anchors = json.loads(anchors_json or "null")
        except ValueError as e:
            raise Unread("anchors are not JSON: %s" % str(e)[:80]) from None
        judge_by = resolve_anchors(anchors)
        records, not_records, replaced = read_records(now, env)
        runs, left_out, circle_first = walk(records, now)
        proven = next((r for r in runs if got_there(r)), None)
        shown = proven or next((r for r in runs if not r["ended"]), None)
        ended = [r["ended"] for r in runs if r["ended"]]
        passes = [r["ms"] for r in records if r["verdict"] == "PASS"]
        last = shown["last"] if shown else passes[-1] if passes else None
        days = (shown["last"] - shown["start"]) * 100 // 86_400_000 / 100 if shown else 0    # rounded down
        metrics.update(
            records_file="replaced" if replaced else "default", records=len(records), not_records=not_records,
            run_start=shown and ms_iso(shown["start"]), last_pass=last and ms_iso(last), clean_days=days,
            last_run_ended=fold(ended[-1]) if ended else None, not_listed_now=left_out, circle_first_listed=circle_first,
            added_in_run=figures(added, [r for r in records if shown and shown["start"] <= r["ms"] <= shown["last"]]),
            payments_30d=figures(payments, records))
        if proven:
            return "PASS", metrics
        if shown:
            why = "%g of %d clean days so far, since %s" % (days, CLEAN_DAYS, ms_iso(shown["start"]))
        else:
            out = ["%s %s" % (site, ", ".join(tools)) for site, tools in left_out.items() if tools]
            why = "no clean run is open; " + ("not listed: " + "; ".join(out) if out
                                              else "last PASS record: %s" % (last and ms_iso(last)))
            why += "; the last run ended: %s" % ended[-1] if ended else ""
        if now >= judge_by:
            why = "no run got to %d days by %s: %s" % (CLEAN_DAYS, utc_iso(judge_by), why)
            return "FAIL", dict(metrics, reason=fold(why))
        return "INDETERMINATE", dict(metrics, reason=fold(why))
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
_SELF_TEST_MIN_CHECKS = 56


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

    # literals: no fixture leans on the constants it tests
    T0 = 1_798_789_380                          # 2027-01-01T07:43:00Z, day 0
    DAY, HOUR = 86_400, 3_600
    SIX = ["get_trade_signal", "get_market_regime", "scan_trade_calls", "scan_funding_arb", "pre_trade_check",
           "get_support_resistance_zones"]
    FIVE = ["get_trade_call", "get_market_regime", "scan_trade_calls", "scan_funding_arb", "pre_trade_check"]
    A = {"coinbase": SIX, "okx": FIVE, "clean_days": 30, "judge_by": "2027-06-29T00:00:00Z"}
    JUDGE_BY = 1_814_227_200                    # A's judge_by
    tmp = tempfile.mkdtemp(prefix="owed-read-paid-channels-selftest-")
    path = os.path.join(tmp, "records.jsonl")

    def day(n, verdict="PASS", off=(), on=(), plus=0, **parts):
        """The record `plus` seconds after 07:43 on day n. `off`: not listed, as (site, tool). `on`: Circle's."""
        t = T0 + int(n * DAY) + plus
        sites = {"coinbase": SIX, "okx": FIVE, "circle": SIX}
        r = {"v": 1, "at": utc_iso(t)[:-1] + ".476Z", "verdict": verdict, "actions": [], "ledger": {"added": {}},
             "paid": {"base-usdc": {"x": {"d30": [1, 0.02, 2, 0.04]}, "y": {"d30": [0, 0, 1, 0.01]}},
                      "op-gateway-usdc": {}}}
        for site, tools in sites.items():
            r[site] = {tool: {"listed": (tool in on) if site == "circle" else (site, tool) not in off} for tool in tools}
        return dict(r, **parts)

    def days(*spans, **changed):
        """Clean days, first to last of each span, with `dN=record` in place of day N."""
        out = {n: day(n) for first, last in spans for n in range(first, last + 1)}
        out.update({int(k[1:]): r for k, r in changed.items()})
        return [out[n] for n in sorted(out) if out[n]]

    def judged(records, now=None, anchors=A, tail=""):
        with open(path, "w", encoding="utf-8") as fh:
            fh.write("".join(json.dumps(r) + "\n" for r in records) + tail)
        at = now if now is not None else iso_epoch(records[-1]["at"][:19] + "Z") + HOUR
        return run(at, anchors if isinstance(anchors, str) else json.dumps(anchors), {RECORDS_ENV: path})

    def said(result, verdict, *words):
        return result[0] == verdict and all(w in result[1]["reason"] for w in words)

    def started(result):
        """The day the open run began, or None."""
        at = result[1]["run_start"]
        return None if at is None else round((iso_epoch(at) - T0) / DAY, 2)

    all_off = [("coinbase", t) for t in SIX] + [("okx", t) for t in FIVE]
    CB, OK = ("coinbase", "get_support_resistance_zones"), ("okx", "pre_trade_check")
    CIRCLE = ("scan_trade_calls",)
    SILENT = {"coinbase": None, "okx": None, "circle": None}

    # contract
    check("the bar: 30 days less an hour, a gap of 7 days and an hour, two answers; exit codes 0/1/3",
          lambda: (CLEAN_MS, GAP_MS, LOST_AFTER) == (2_588_400_000, 608_400_000, 2)
          and EXIT_FOR == {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3})
    check("the eleven tools are the spec's", lambda: (list(COINBASE), list(OKX)) == (SIX, FIVE))
    check("the default file is the wrapper's; PAID_CHANNELS_RECORDS replaces it, and the metrics say so",
          lambda: RECORDS_DEFAULT == "/var/lib/algovault-monitoring/paid-channels-report.jsonl"
          and judged(days((0, 3)))[1]["records_file"] == "replaced")

    # anchors
    check("the row's anchors resolve to its judge_by", lambda: resolve_anchors(A) == JUDGE_BY)
    check("other tools, other days, a missing key, an extra key and a sandbox override are refused",
          lambda: all(said(judged(days((0, 30)), anchors=a), "INDETERMINATE", "anchor") for a in (
              dict(A, okx=FIVE[1:]), dict(A, coinbase=SIX + ["x"]), dict(A, clean_days=29), dict(A, clean_days="30"),
              {k: v for k, v in A.items() if k != "judge_by"}, dict(A, gap_days=9), dict(A, _sandbox_overrides={"x": 1}))))
    check("a judge_by not in YYYY-MM-DDTHH:MM:SSZ, or not a real time, is refused",
          lambda: all(said(judged(days((0, 30)), anchors=dict(A, judge_by=v)), "INDETERMINATE", "judge_by") for v in (
              "2027-06-29", "2027-06-29T00:00:00+00:00", 5, None, "2027-06-31T00:00:00Z")))

    # length
    whole = judged(days((0, 30)))
    check("PASS: 30 days between the first PASS record and the last",
          lambda: whole[0] == "PASS" and "reason" not in whole[1] and whole[1]["clean_days"] == 30
          and (whole[1]["run_start"], whole[1]["last_pass"]) == ("2027-01-01T07:43:00Z", "2027-01-31T07:43:00Z"))
    check("30 days less 1 hour are enough", lambda: judged(days((0, 29), d30=day(30, plus=-3_600)))[0] == "PASS")
    check("one second under that is not",
          lambda: said(judged(days((0, 29), d30=day(30, plus=-3_601))), "INDETERMINATE", "29.95 of 30"))
    check("a last record without PASS does not count: 29 days",
          lambda: judged(days((0, 29), d30=day(30, "FAIL")))[1]["clean_days"] == 29)
    check("time without a record does not count: 29 days and a day of silence",
          lambda: judged(days((0, 29)), now=T0 + 30 * DAY + HOUR)[0] == "INDETERMINATE")

    # start
    check("a run starts at a PASS record, not at an INDETERMINATE one",
          lambda: started(judged(days((0, 9), d0=day(0, "INDETERMINATE")))) == 1)
    check("…nor at a FAIL one", lambda: started(judged(days((0, 9), d0=day(0, "FAIL")))) == 1)
    check("a run starts only when all eleven are listed: each one of them holds it back for its day",
          lambda: all(started(judged(days((0, 9), d0=day(0, off=[key])))) == 1
                      for key in all_off))
    four = {t: {"listed": True} for t in FIVE[:4]}
    check("a tool that an answer does not name is not listed in it",
          lambda: said(judged([day(n, okx=four) for n in range(4)]), "INDETERMINATE", "no clean run is open",
                       "okx pre_trade_check"))
    poor = {t: {"listed": True, "in_search": False, "text": "stale", "checker": "refused"} for t in SIX}
    check("`listed` alone is read: a wrong text, a refused checker and no place in search end nothing",
          lambda: judged(days((0, 30), d9=day(9, coinbase=poor), d10=day(10, coinbase=poor)))[0] == "PASS")

    # lost
    check("one miss does not end a run", lambda: judged(days((0, 30), d9=day(9, off=[CB])))[0] == "PASS")
    lost = judged(days((0, 30), d9=day(9, off=[CB]), d10=day(10, off=[CB])))
    check("two in a row do, on either site, and the metrics say when and which tool",
          lambda: started(lost) == 11 and said(lost, "INDETERMINATE", "19 of 30")
          and lost[1]["last_run_ended"] == "2027-01-11T07:43:00Z: lost coinbase get_support_resistance_zones"
          and started(judged(days((0, 30), d9=day(9, off=[OK]), d10=day(10, off=[OK])))) == 11)
    check("two misses with a listing between them do not",
          lambda: judged(days((0, 30), d9=day(9, off=[CB]), d11=day(11, off=[CB])))[0] == "PASS")
    check("two misses of two tools do not",
          lambda: judged(days((0, 30), d9=day(9, off=[CB]), d10=day(10, off=[OK])))[0] == "PASS")
    check("two misses with a null between them do: a null is no answer",
          lambda: started(judged(days((0, 30), d9=day(9, off=[OK]), d10=day(10, "INDETERMINATE", okx=None),
                                      d11=day(11, off=[OK])))) == 12)
    none = {"v": 1, "at": utc_iso(T0 + 10 * DAY), "verdict": "INDETERMINATE", "unread": ["the app"], "actions": []}
    check("…and so do two with a record between them that the wrapper wrote",
          lambda: started(judged(days((0, 30), d9=day(9, off=[OK]), d10=none, d11=day(11, off=[OK])))) == 12)
    check("a null is never a miss: five days in a row without an answer end nothing",
          lambda: judged(days((0, 30), **{"d%d" % n: day(n, "INDETERMINATE", **SILENT) for n in range(9, 14)}))[0] == "PASS")
    check("a site's answer counts whatever the record's verdict: two misses in FAIL records end the run",
          lambda: started(judged(days((0, 30), d9=day(9, "FAIL", off=[CB]), d10=day(10, "FAIL", off=[CB])))) == 11)
    review = {"okx_state": "review", "okx": {t: {"listed": False, "differs": None} for t in FIVE}}
    check("one day of OKX's review ends nothing, two end the run",
          lambda: judged(days((0, 30), d9=day(9, **review)))[0] == "PASS"
          and started(judged(days((0, 30), d9=day(9, **review), d10=day(10, **review)))) == 11)
    check("the record that shows a tool lost is not in the run: lost on day 30, only 29 days",
          lambda: judged(days((0, 30), d29=day(29, off=[CB]), d30=day(30, off=[CB])))[0] == "INDETERMINATE")
    check("a miss on day 30 alone: the run got there", lambda: judged(days((0, 30), d30=day(30, off=[CB])))[0] == "PASS")

    # Circle
    check("Circle never listed a tool: nothing is lost, and the metrics say null",
          lambda: whole[1]["circle_first_listed"] is None
          and whole[1]["not_listed_now"] == {"coinbase": [], "okx": [], "circle": []})
    listed = {"d%d" % n: day(n, on=CIRCLE) for n in range(5, 31)}
    stays = judged(days((0, 30), **listed))
    check("Circle lists a tool from day 5 on and it stays: PASS, with that day",
          lambda: stays[0] == "PASS" and stays[1]["circle_first_listed"] == "2027-01-06")
    check("one miss of it ends nothing; two end the run",
          lambda: judged(days((0, 30), **dict(listed, d9=day(9))))[0] == "PASS"
          and started(judged(days((0, 30), **dict(listed, d9=day(9), d10=day(10))))) == 11)
    gone = judged(days((0, 30), d5=day(5, on=CIRCLE)))
    check("no run is open while a Circle tool stays lost, and the reason names it",
          lambda: gone[1]["run_start"] is None
          and said(gone, "INDETERMINATE", "no clean run is open", "circle scan_trade_calls"))

    # gap
    check("7 days between two PASS records do not end a run", lambda: judged(days((0, 9), (16, 30)))[0] == "PASS")
    check("7 days and 1 hour neither; one second more does",
          lambda: [started(judged(days((0, 9), (17, 30), d16=day(16, plus=p)))) for p in (3_600, 3_601)] == [0, 16.04])
    week = judged(days((0, 9), (17, 30)))
    check("8 days do, and the metrics say after which record",
          lambda: started(week) == 17 and week[1]["last_run_ended"].endswith("after 2027-01-10T07:43:00Z"))
    check("records without PASS do not fill a gap",
          lambda: started(judged(days((0, 30), **{"d%d" % n: day(n, "FAIL") for n in range(10, 17)}))) == 17
          and judged(days((0, 30), **{"d%d" % n: day(n, "FAIL") for n in range(10, 16)}))[0] == "PASS")
    check("the gap to now counts too: 7 days and 1 hour after the last PASS the run is open, a second later it is not",
          lambda: [started(judged(days((0, 9)), now=T0 + 16 * DAY + HOUR + s)) for s in (0, 1)] == [0, None])

    # restart
    check("20 clean days, a loss and 20 more are not 30",
          lambda: said(judged(days((0, 41), d20=day(20, off=[CB]), d21=day(21, off=[CB]))), "INDETERMINATE", "19 of 30"))
    check("a run that restarts gets there by itself",
          lambda: (lambda r: r[0] == "PASS" and started(r) == 22 and "lost coinbase" in r[1]["last_run_ended"])(
              judged(days((0, 52), d20=day(20, off=[CB]), d21=day(21, off=[CB])))))
    check("…after a gap too",
          lambda: (lambda r: r[0] == "PASS" and started(r) == 18)(judged(days((0, 9), (18, 48)))))
    check("a run that got to 30 days counts though a tool was lost later",
          lambda: judged(days((0, 40), d35=day(35, off=[CB]), d36=day(36, off=[CB])))[0] == "PASS")

    # the deadline
    broken = days((0, 176), **{"d%d" % n: day(n, off=[CB]) for n in range(1, 177) if n % 20 < 2})
    check("FAIL: judge_by is reached and no run got there; a second before, there is no verdict",
          lambda: [judged(broken, now=JUDGE_BY + s)[0] for s in (-1, 0)] == ["INDETERMINATE", "FAIL"]
          and said(judged(broken, now=JUDGE_BY), "FAIL", "by 2027-06-29T00:00:00Z", "of 30 clean days"))
    check("a run that got there passes at judge_by and after it",
          lambda: [judged(days((0, 30)), now=JUDGE_BY + s)[0] for s in (0, 90_000)] == ["PASS", "PASS"])
    check("a record later than now is not judged", lambda: judged(days((0, 30)), now=T0 + 30 * DAY - 1)[1]["records"] == 30)

    # what cannot be read
    no_file = run(JUDGE_BY, json.dumps(A), {RECORDS_ENV: os.path.join(tmp, "absent")})
    check("no readable file is INDETERMINATE, at judge_by too", lambda: said(no_file, "INDETERMINATE", "could not be read"))
    check("a file without one record has no run: INDETERMINATE, then FAIL at judge_by",
          lambda: [judged([], now=t, tail="half a line\n")[0] for t in (T0, JUDGE_BY)] == ["INDETERMINATE", "FAIL"])
    odd = ("half a li", "[]", "7", "null", '{"v":1}', *(json.dumps(dict(day(9, off=[CB, OK]), **x)) for x in (
        {"v": 2}, {"verdict": "FINE"}, {"actions": None}, {"at": "2027-01-10"}, {"at": None}, {"at": "2027-02-30T07:43:00Z"})))
    check("a line that is no record is counted, and is neither a miss nor an answer",
          lambda: (lambda r: r[0] == "PASS" and (r[1]["records"], r[1]["not_records"]) == (31, 11))(
              judged(days((0, 30)), tail="\n".join(odd) + "\n\n")))
    check("a record that ends a line for Python only is read whole",
          lambda: judged(days((0, 30)), tail=json.dumps(dict(day(30, plus=60), gaps=["a\u2028b\u0085c"]),
                                                        ensure_ascii=False))[1]["not_records"] == 0)
    check("the records may stand in any order", lambda: judged(list(reversed(days((0, 30)))), now=T0 + 31 * DAY)[0] == "PASS")
    check("run(): anchors that are not JSON and a non-int now are INDETERMINATE and read no file",
          lambda: all(r[0] == "INDETERMINATE" and "records_file" not in r[1] for r in (judged([], T0, "{"), judged([], "x"))))

    # metrics
    paid = judged(days((0, 40), d2=day(2, ledger={"added": {"base-usdc": 4}}), d5=day(5, off=[CB]), d6=day(6, off=[CB]),
                       d8=day(8, ledger={"added": {"base-usdc": 2}}),
                       d9=day(9, ledger={"added": {"base-usdc": 1, "xlayer-usdt0": 3}}),
                       d38=day(38, "INDETERMINATE", ledger={"left": None})))[1]
    check("the payments the daily job added are counted per rail, in the run and not before it",
          lambda: started((None, paid)) == 7 and paid["added_in_run"] == {"base-usdc": 3, "xlayer-usdt0": 3})
    check("the payments of the last 30 days come from the last record that read the rail",
          lambda: judged(days((0, 9), d9=day(9, paid={"base-usdc": None, "op-gateway-usdc": {}})))[1]["payments_30d"]
          == {"base-usdc": {"ours": 1, "outside": 3, "on": "2027-01-09"},
              "op-gateway-usdc": {"ours": 0, "outside": 0, "on": "2027-01-10"}})
    check("what is not listed now is each site's last answer, and null for a site that never gave one",
          lambda: judged([day(n, "INDETERMINATE", off=[OK], coinbase=None) for n in range(3)])[1]["not_listed_now"]
          == {"coinbase": None, "okx": ["pre_trade_check"], "circle": []})
    check("figures in another form are null and change no verdict",
          lambda: (lambda r: (r[0], r[1]["payments_30d"], r[1]["added_in_run"]) == ("PASS", None, None))(
              judged(days((0, 30), d3=day(3, paid={"base-usdc": {"x": {}}}, ledger={"added": {"base-usdc": "2"}})))))
    reserved = ("read_id", "wave", "not_before", "expires_at", "attempt", "expired", "script", "duration_s", "runner_reason")
    nothing = [day(n, off=all_off, on=SIX if n == 0 else ()) for n in range(3)]
    worst = judged([*days((-9, -1)), *nothing], now=JUDGE_BY)
    check("metrics stay within 4 KiB and use no runner-owned key, however much is broken",
          lambda: worst[0] == "FAIL" and all(
              len(emit(*x)[0].encode()) <= 4096 and emit(*x)[1] == "OWED_READ_VERDICT=" + x[0]
              and not any(k in x[1] for k in reserved) for x in (whole, worst, no_file)))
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
