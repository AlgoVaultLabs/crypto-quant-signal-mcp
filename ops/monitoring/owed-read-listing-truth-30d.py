#!/usr/bin/env python3
"""owed-read-listing-truth-30d.py — OPS-ASSET-CLASS-TOTALITY-W4 CH3 (arc ARC-LISTING-TRUTH, T6).

From this wave on, tier-misclassification-canary.sh pages each finding at most twice, a new label settles itself or is
asked about once, and the listing gate refuses no contract that trades. This read asks production whether that held for
30 days. It judges the canary's own records and nothing else: no list, no exchange. owed-read-runner.py runs it hourly
while it is due, and it prints

    OWED_READ_METRICS=<json object, <= 4 KiB>
    OWED_READ_VERDICT=PASS|FAIL|INDETERMINATE

── THE RULE (pre-registered in the wave's spec, CH3 — this file implements it, never retunes it) ──
Judged are the records of the 30 days after install_at.
  PASS           at least 27 days have a record with PASS or FAIL that read every exchange, and all three hold:
                   refused   every record counts 0 refused contracts
                   paged     no key was paged more than twice (`<key>@7d` is the second page of `<key>`)
                   labels    every label new in those days settled itself (or is gone), or its finding was paged
  FAIL           one of the three is broken. Pages Mr.1 once (OWED_READ_FAIL).
  INDETERMINATE  fewer days, a file that cannot be read, anchors that are not this read's, 30 days not over.

How the rule reads what it does not spell out:
  * A record that did not read an exchange's lists (its `unread` names anything but PUBLIC_TOTALS), or did not count
    the refused contracts, proves nothing about them: its day does not count, whatever its verdict. It can still break
    the read: a contract it did see refused, a third page, a label without an answer. (Ruled before the first record.)
  * A page the pager acknowledged for no key comes again every day: all of those count as one key.
  * A label's answer may come after the 30 days: records up to now are read for it. One still without an answer within
    LABEL_DUE_S of its first sighting is not broken yet, only not answered: INDETERMINATE, retried hourly.
  * A record that had to drop a list it is judged by cannot carry a PASS.

TIER_CANARY_OWN_LOG replaces the file's path (the canary's own seam); the metrics say so. Stdlib only.

    owed-read-listing-truth-30d.py --run --now EPOCH [--sandbox] < anchors.json   (the runner)
    owed-read-listing-truth-30d.py --self-test
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
import time
from collections import Counter
from datetime import datetime, timezone

# ── the pre-registration (the wave's spec, CH3) ──
WAVE = "OPS-ASSET-CLASS-TOTALITY-W4"
READ_ID = "listing-truth-30d"
WINDOW_S = 30 * 86_400
DAYS_MIN = 27
PAGES_MAX = 2
LABEL_DUE_S = 2 * 86_400                        # one run may be held back by the pager's 24 h; the next one is not
INSTALL_AT_FLOOR = "2026-12-23T00:00:00Z"       # the day the wave shipped: an earlier install_at is not this wave's
ANCHOR_KEYS = ("install_at",)                   # a registry row can select this read, never retune it
ISO_Z = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")

LOG_ENV = "TIER_CANARY_OWN_LOG"
LOG_DEFAULT = "/var/lib/algovault-monitoring/tier-misclassification-results.jsonl"

# What the canary writes (pinned on both sides: tests/unit/tier-misclassification-canary.test.ts feeds this file
# records the canary wrote).
CANARY = "tier-misclassification"
SECOND = "@7d"
NO_KEY = "(a page without a key)"
TOTALS = "PUBLIC_TOTALS"                        # the one thing in `unread` that is no exchange and lists no contract
SETTLED = ("word", "vote", "held", "closed")
OPEN = ("waiting", "finding")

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
        raise Unread("anchor install_at %s is before this wave (%s)" % (d, INSTALL_AT_FLOOR))
    if type(now) is not int or now < at:
        raise Unread("now=%r is before install_at %s" % (now, d))
    return d


# ── the canary's records ─────────────────────────────────────────────────────────────────────

def one_record(line):
    """A record as the canary writes it, or raises Unread: a line nobody can read may be the one that breaks the rule."""
    try:
        r = json.loads(line)
        m = r["metrics"]
        ok = (r["canary"] == CANARY and r["verdict"] in EXIT_FOR and isinstance(m, dict) and ISO_Z.match(r["at"])
              and all(isinstance(k, str) for k in m.get("paged", []))
              and all(isinstance(x["label"], str) and x["how"] in SETTLED + OPEN for x in m.get("labels", []))
              and type(m.get("refused")) in (int, type(None)) and isinstance(m.get("unread", []), list)
              and isinstance(m.get("dropped", {}), dict))
        if ok:
            return dict(r, epoch=iso_epoch(r["at"]))
    except (ValueError, KeyError, TypeError):
        pass
    raise Unread("a line is not a record of this canary: %s" % line[:80])


def read_records(env=None):
    """-> (records, replaced), oldest first, or raises Unread."""
    env = os.environ if env is None else env
    raw = env.get(LOG_ENV)
    replaced = bool(raw and raw.strip())
    try:
        with open(raw if replaced else LOG_DEFAULT, encoding="utf-8") as fh:
            lines = fh.read().splitlines()
    except (OSError, ValueError) as e:
        raise Unread("the canary's records could not be read: %s: %s" % (type(e).__name__, e)) from None
    return sorted((one_record(ln) for ln in lines if ln.strip()), key=lambda r: r["epoch"]), replaced


# ── the read ─────────────────────────────────────────────────────────────────────────────────

def full_day(record):
    """Whether this run judged every exchange's contracts. A record that does not say what it could not read did not."""
    m = record["metrics"]
    return record["verdict"] in ("PASS", "FAIL") and type(m.get("refused")) is int and set(m.get("unread", ["?"])) <= {TOTALS}


def paged_keys(record):
    """The finding of each page this run sent."""
    m = record["metrics"]
    keys = [k[:-len(SECOND)] if k.endswith(SECOND) else k for k in m.get("paged", [])]
    raw = m.get("bookkeeping") == "failed" and record["verdict"] == "FAIL"
    return keys + ([NO_KEY] if raw or m.get("unkeyed_page") else [])


def label_answers(records, start, end, now):
    """(answers per kind, unanswered, not answered yet): the labels first seen in [start, end), by what became of them."""
    first, last, keys = {}, {}, {}
    ever_paged = {k for r in records if r["epoch"] >= start for k in paged_keys(r)}
    for r in records:
        for x in r["metrics"].get("labels", []) if r["epoch"] >= start else []:
            first.setdefault(x["label"], r["epoch"])
            last[x["label"]] = x["how"]
            keys.setdefault(x["label"], set()).update([x["key"]] if x.get("key") else [])
    answers, unanswered, not_yet = Counter(), [], []
    for label, since in first.items():
        if since >= end:
            continue
        if keys[label] & ever_paged:
            answers["paged"] += 1
        elif last[label] in SETTLED:
            answers[last[label]] += 1
        else:
            (unanswered if now - since > LABEL_DUE_S else not_yet).append(label)
    return dict(answers), sorted(unanswered), sorted(not_yet)


def run(now, anchors_json, env=None):
    """-> (verdict, metrics). Never raises."""
    metrics = {"owner_wave": WAVE, "read_at": utc_iso(now) if type(now) is int else None,
               "rule": {"window_s": WINDOW_S, "days_min": DAYS_MIN, "pages_max": PAGES_MAX}}
    try:
        try:
            anchors = json.loads(anchors_json or "null")
        except ValueError as e:
            raise Unread("anchors are not JSON: %s" % str(e)[:80]) from None
        install_at = resolve_anchors(anchors, now)
        start = iso_epoch(install_at)
        end = start + WINDOW_S
        metrics.update(install_at=install_at, window_ends=utc_iso(end))
        if now < end:
            raise Unread("pending: the 30 days are over at %s" % utc_iso(end))
        records, replaced = read_records(env)
        metrics["log"] = "replaced" if replaced else "default"
        window = [r for r in records if start <= r["epoch"] < end]
        days = {r["at"][:10] for r in window if full_day(r)}
        refused = ["%s: %d" % (r["at"][:10], r["metrics"]["refused"]) for r in window if r["metrics"].get("refused")]
        pages = Counter(k for r in window for k in paged_keys(r))
        often = sorted(k for k, n in pages.items() if n > PAGES_MAX)
        answers, unanswered, not_yet = label_answers(records, start, end, now)
        partial = [r["at"][:10] for r in window if {"paged", "labels"} & set(r["metrics"].get("dropped", {}))]
        metrics.update(records=len(window), days=len(days), verdicts=dict(Counter(r["verdict"] for r in window)),
                       pages=sum(pages.values()), keys_paged=len(pages), labels_new=answers,
                       refused=refused[:SHOWN], paged_too_often={fold(k, 130): pages[k] for k in often[:SHOWN]},
                       labels_unanswered=[fold(x, 60) for x in unanswered[:SHOWN]])
        broken = (["refused contracts on %d run(s)" % len(refused)] if refused else []) \
            + (["%d key(s) paged more than %d times" % (len(often), PAGES_MAX)] if often else []) \
            + (["%d new label(s) neither settled nor paged" % len(unanswered)] if unanswered else [])
        if broken:
            return "FAIL", dict(metrics, reason=fold("; ".join(broken)))
        if len(days) < DAYS_MIN:
            raise Unread("only %d of the 30 days have a record that judged every exchange, %d needed" % (len(days), DAYS_MIN))
        if partial:
            raise Unread("the record of %s had to drop what this read judges" % ", ".join(partial[:SHOWN]))
        if not_yet:
            raise Unread("pending: no answer yet for the label(s) %s" % ", ".join(not_yet[:SHOWN]))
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
_SELF_TEST_MIN_CHECKS = 51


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

    D = "2026-12-24T08:00:00Z"                 # literals: no fixture leans on the constants it tests
    INSTALL = 1_798_099_200                    # D
    END = INSTALL + 2_592_000                  # 2027-01-23T08:00:00Z
    A = json.dumps({"install_at": D})
    tmp = tempfile.mkdtemp(prefix="owed-read-listing-truth-selftest-")
    path = os.path.join(tmp, "own.jsonl")

    def day(n, verdict="PASS", refused=0, **metrics):
        """The run at 13:23:05Z on day n after the install (1..30 are inside the 30 days)."""
        return {"at": utc_iso(INSTALL + 19_385 + (n - 1) * 86_400), "host": "h", "canary": "tier-misclassification",
                "verdict": verdict, "exit_code": 0,
                "metrics": dict({"refused": refused, "unread": [], "paged": [], "labels": []}, **metrics)}

    def without(what, days, **metrics):
        """These days as FAIL records of a run that could not read `what`, and all the same counts 0 refused contracts."""
        return [day(i, "FAIL", unread=what, **metrics) for i in days]

    def judged(*changed, n=30, now=END + 1_620, anchors=A, tail=""):
        """n clean days, with these records in place of their own days."""
        by_day = {r["at"]: r for r in [day(i) for i in range(1, n + 1)]}
        by_day.update({r["at"]: r for r in changed})
        with open(path, "w", encoding="utf-8") as fh:
            fh.write("".join(json.dumps(r) + "\n" for r in by_day.values()) + tail)
        return run(now, anchors, {LOG_ENV: path})

    def label(name, how, key=None):
        return [dict({"label": name, "how": how}, **({"key": key} if key else {}))]

    def unread(fn):
        try:
            fn()
        except Unread:
            return True
        return False

    def said(result, verdict, *words):
        return result[0] == verdict and all(w in result[1]["reason"] for w in words)

    # contract
    check("the bar: 30 days, 27 of them, two pages a key; exit codes 0/1/3",
          lambda: (WINDOW_S, DAYS_MIN, PAGES_MAX) == (2_592_000, 27, 2)
          and EXIT_FOR == {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3})
    check("the default file is the canary's own; TIER_CANARY_OWN_LOG replaces it",
          lambda: LOG_DEFAULT == "/var/lib/algovault-monitoring/tier-misclassification-results.jsonl"
          and judged()[1]["log"] == "replaced")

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
                      for v in ("2026-12-24T08:00:00+00:00", "2026-12-24T8:00:00Z", INSTALL, "2026-12-32T08:00:00Z")))
    check("an install_at before the wave's day is refused; the floor itself resolves",
          lambda: unread(lambda: resolve_anchors({"install_at": "2026-12-22T23:59:59Z"}, END))
          and resolve_anchors({"install_at": "2026-12-23T00:00:00Z"}, END) == "2026-12-23T00:00:00Z")
    check("now before install_at is refused", lambda: unread(lambda: resolve_anchors({"install_at": D}, INSTALL - 1)))
    check("before the 30 days are over there is no verdict, broken or not; from the last second on there is",
          lambda: [judged(day(2, refused=1), now=t)[0] for t in (END - 1, END)] == ["INDETERMINATE", "FAIL"])

    # days
    v, m = judged()
    check("PASS: 30 clean days, and the metrics count them",
          lambda: v == "PASS" and (m["days"], m["records"], m["verdicts"], m["pages"]) == (30, 30, {"PASS": 30}, 0) and "reason" not in m)
    check("27 days are enough", lambda: judged(n=27)[0] == "PASS")
    check("26 days are not", lambda: said(judged(n=26), "INDETERMINATE", "only 26"))
    check("a FAIL record counts as a day, an INDETERMINATE one does not",
          lambda: judged(day(27, "FAIL"), n=27)[0] == "PASS" and judged(day(27, "INDETERMINATE"), n=27)[0] == "INDETERMINATE")
    check("a record that did not count the refused contracts is no day",
          lambda: judged(day(27, "FAIL", refused=None), n=27)[0] == "INDETERMINATE")
    check("a day on which one exchange was not read is no day, though its record counts 0 refused: 29 such days",
          lambda: said(judged(*without(["GATE"], range(2, 31))), "INDETERMINATE", "only 1 "))
    check("the same 29 days without the public totals are days: those are no exchange",
          lambda: (lambda r: (r[0], r[1]["days"]) == ("PASS", 30))(judged(*without(["PUBLIC_TOTALS"], range(2, 31)))))
    check("27 full days and 3 with an unread exchange are enough", lambda: judged(*without(["GATE"], (4, 5, 6)))[0] == "PASS")
    check("26 and 4 are not", lambda: said(judged(*without(["GATE"], (4, 5, 6, 7))), "INDETERMINATE", "only 26"))
    check("no list read at all, an exchange besides the totals, or a record that does not say what it read: no day either",
          lambda: all(said(judged(*days), "INDETERMINATE", "only 26") for days in (
              without(["ALL"], (4, 5, 6, 7)), without(["GATE", "PUBLIC_TOTALS"], (4, 5, 6, 7)),
              [dict(day(i, "FAIL"), metrics={"refused": 0}) for i in (4, 5, 6, 7)])))
    check("two records of one day are one day",
          lambda: said(judged(dict(day(26), at=day(26)["at"][:11] + "15:00:00Z"), n=26), "INDETERMINATE", "only 26"))
    check("a record before the install or after the 30 days is no day",
          lambda: judged(day(0), day(31), n=26)[1]["days"] == 26)
    check("a refusal before the install or after the 30 days is not judged",
          lambda: judged(day(0, "FAIL", refused=3), day(31, "FAIL", refused=3))[0] == "PASS")

    # refused
    check("FAIL: one refused contract on one day",
          lambda: said(judged(day(9, "FAIL", refused=1)), "FAIL", "refused contracts on 1 run"))
    check("FAIL: a refused contract on a day with an unread exchange",
          lambda: said(judged(day(9, "FAIL", refused=1, unread=["GATE"])), "FAIL", "refused contracts on 1 run"))
    check("a broken condition is FAIL on fewer than 27 days too",
          lambda: judged(day(9, "FAIL", refused=1), n=12)[0] == "FAIL")

    # paged
    K = "lost:BYBIT:AUSDT"
    check("two pages of one key pass: the first and the one after seven days",
          lambda: judged(day(1, "FAIL", paged=[K]), day(8, "FAIL", paged=[K + "@7d"]))[0] == "PASS")
    check("FAIL: a third page of the same key, and the metrics name it",
          lambda: (lambda r: said(r, "FAIL", "1 key(s) paged more than 2") and r[1]["paged_too_often"] == {K: 3})(
              judged(day(1, "FAIL", paged=[K]), day(8, "FAIL", paged=[K + "@7d"]), day(20, "FAIL", paged=[K]))))
    check("FAIL: …also when an exchange was unread on the days of the pages",
          lambda: said(judged(*without(["GATE"], (1, 8, 20), paged=[K])), "FAIL", "1 key(s) paged more than 2"))
    check("three pages of three keys pass",
          lambda: judged(*[day(i, "FAIL", paged=[K + str(i)]) for i in (1, 2, 3)])[0] == "PASS")
    check("a page before the install does not count", lambda: judged(
        day(0, "FAIL", paged=[K]), day(1, "FAIL", paged=[K]), day(8, "FAIL", paged=[K + "@7d"]))[0] == "PASS")
    check("FAIL: pages that no key was acknowledged for come again: three of them",
          lambda: judged(*[day(i, "FAIL", unkeyed_page=True) for i in (3, 4, 5)])[0] == "FAIL"
          and judged(*[day(i, "FAIL", unkeyed_page=True) for i in (3, 4)])[0] == "PASS")
    raw = {"bookkeeping": "failed", "refused": None}
    check("…and so do the raw pages of a canary that lost its books",
          lambda: judged(*[dict(day(i, "FAIL"), metrics=raw) for i in (3, 4, 5)])[0] == "FAIL"
          and judged(*[dict(day(i, "INDETERMINATE"), metrics=raw) for i in (3, 4, 5)])[0] == "PASS")

    # labels
    L = "label:OKX:zz"
    check("a new label that settled itself passes, by word, vote or hold",
          lambda: all(judged(day(5, labels=label("OKX|zz", h)))[1].get("labels_new") == {h: 1} for h in ("word", "vote", "held")))
    check("a new label whose finding was paged passes",
          lambda: judged(day(5, "FAIL", labels=label("OKX|zz", "finding", L), paged=[L]))[1]["labels_new"] == {"paged": 1})
    check("…also when the pager held the page back for a day",
          lambda: judged(day(5, "FAIL", labels=label("OKX|zz", "finding", L)), day(6, "FAIL", paged=[L]))[0] == "PASS")
    check("FAIL: a new label's finding was never paged, and the metrics name the label",
          lambda: (lambda r: said(r, "FAIL", "1 new label(s)") and r[1]["labels_unanswered"] == ["OKX|zz"])(
              judged(day(5, "FAIL", labels=label("OKX|zz", "finding", L)))))
    check("FAIL: …also when an exchange was unread on the label's day",
          lambda: said(judged(*without(["GATE"], (5,), labels=label("OKX|zz", "finding", L))), "FAIL", "1 new label(s)"))
    check("another key's page is no answer",
          lambda: judged(day(5, "FAIL", labels=label("OKX|zz", "finding", L), paged=[K]))[0] == "FAIL")
    check("FAIL: a new label that waits for a list and never settles",
          lambda: judged(day(5, "INDETERMINATE", labels=label("OKX|zz", "waiting")))[0] == "FAIL")
    check("a label that waited and then settled, or went away, passes",
          lambda: all(judged(day(5, labels=label("OKX|zz", "waiting")), day(9, labels=label("OKX|zz", h)))[0] == "PASS"
                      for h in ("vote", "closed")))
    late = day(30, "FAIL", labels=label("OKX|zz", "finding", L))
    check("a label seen on the last day may be answered after the 30 days",
          lambda: said(judged(late), "INDETERMINATE", "OKX|zz")
          and judged(late, day(31, "FAIL", paged=[L]), now=END + 90_000)[0] == "PASS")
    check("…but not for ever: two days after its first sighting it is broken",
          lambda: [judged(late, now=INSTALL + 19_385 + 29 * 86_400 + 172_800 + s)[0] for s in (0, 1)] == ["INDETERMINATE", "FAIL"])
    check("a label first seen before the install, or after the 30 days, is not new in them",
          lambda: judged(day(0, labels=label("OKX|a", "finding", L)), day(31, labels=label("OKX|b", "finding", L)),
                         now=END + 900_000)[0] == "PASS")

    # what cannot be read
    check("a record that dropped its pages or labels cannot carry a PASS; one that dropped open keys can",
          lambda: [judged(day(4, "FAIL", dropped={k: 2}))[0] for k in ("paged", "labels", "open")]
          == ["INDETERMINATE", "INDETERMINATE", "PASS"])
    check("a line that is no JSON, or no record of this canary, is INDETERMINATE",
          lambda: all(said(judged(tail=t), "INDETERMINATE", "not a record") for t in (
              '{"at": "2026-12', "[]\n", "{}\n", json.dumps(dict(day(3), canary="x")) + "\n",
              json.dumps(dict(day(3), verdict="OK")) + "\n", json.dumps(day(3, refused="0")) + "\n",
              json.dumps(day(3, unread="PUBLIC_TOTALS")) + "\n",
              json.dumps(day(3, labels=label("OKX|zz", "guessed"))) + "\n")))
    v3, m3 = run(END, A, {LOG_ENV: os.path.join(tmp, "absent")})
    check("a file that cannot be opened is INDETERMINATE", lambda: v3 == "INDETERMINATE" and "could not be read" in m3["reason"])

    # run() and emit
    check("run(): foreign anchors, anchors that are not JSON and a non-int now are INDETERMINATE and read no file",
          lambda: all(r[0] == "INDETERMINATE" and "log" not in r[1] for r in (
              judged(anchors=json.dumps({"install_at": D, "days_min": 0})), judged(anchors="{"), judged(now="x"))))
    reserved = ("read_id", "wave", "not_before", "expires_at", "attempt", "expired", "script", "duration_s", "runner_reason")
    big = judged(*[day(i, "FAIL", refused=9, paged=["lost:BYBIT:%s%d" % ("Y" * 110, k) for k in range(40)],
                       labels=[x for k in range(40) for x in label("OKX|%s%d" % ("新" * 90, k), "waiting")]) for i in range(1, 31)])
    check("metrics stay within 4 KiB and use no runner-owned key, however much is broken",
          lambda: big[0] == "FAIL" and all(len(emit(*x)[0].encode()) <= 4096 and emit(*x)[1] == "OWED_READ_VERDICT=" + x[0]
                                           and not any(k in x[1] for k in reserved) for x in ((v, m), (v3, m3), big)))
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
