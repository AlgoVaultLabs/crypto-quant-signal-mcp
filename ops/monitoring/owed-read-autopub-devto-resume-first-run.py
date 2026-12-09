#!/usr/bin/env python3
"""owed-read-autopub-devto-resume-first-run.py — OPS-DEVTO-DURABLE-W1 CH1 R5. Did the first run after the Forem
re-pin reach a G15 DECISION on the DEV leg, under a fresh PASS drift verdict?

Owner wave: OPS-DEVTO-DURABLE-W1. Its CH1 (algovault-editorial 3371272, GHA deploy run 48288088063; the host
checkout /opt/algovault-editorial reset to it at 2026-12-09T11:07:21Z) re-pins DEV's moderation rules to forem
c55600f2 (24 segments) and mirrors labeler 1.3 / article_check 1.2 into G15. From 2026-12-03 to 2026-12-09 the
drift canary read DRIFT against the old pin, so G15 failed closed (G15_INDETERMINATE) on every DEV attempt. Fri
2026-12-11 is the first run day after the deploy (run days Mon,Wed,Fri; the 02:00Z publish follows the 01:30Z drift
canary). This read checks that slot and prints

    OWED_READ_METRICS=<json object, <= 4 KiB>
    OWED_READ_VERDICT=PASS|FAIL|INDETERMINATE

  PASS          The run record — the EARLIEST post-deploy record of slot 2026-12-11 that carries a `devto` leg — says
                PUBLISHED or G15_FAIL (G15 decided), AND that day's forem_rules_drift record at or before it (the
                one G15 read) is PASS at pin c55600f2 with 24 segments.
  FAIL          The run record says G15_INDETERMINATE, REFUSED or HELD: the DEV leg did not resume.
  INDETERMINATE Everything else, retried every tick until expires_at:
                  - No record for the slot yet, or the slot's runs stopped before the DEV leg (no `devto` field,
                    e.g. REVIEW_PENDING at G14) — a manual run may still reach it.
                  - A `devto` token the pre-registration names neither way (INDETERMINATE, FAILED, REMOVED,
                    NOT_GATED): the visibility canary pages a removed post on its own.
                  - PUBLISHED/G15_FAIL, but no drift record of the day before the run, or one that is not PASS at
                    the pinned commit and size.
                  - A malformed ledger line when the answer would be FAIL (it may be an earlier record), an
                    unreadable ledger or canary log, or anchors that are not this read's.

Read-only: the editorial run-verdict ledger and the estate's canary-results.jsonl (signal-1 is the editorial host).
Stdlib only; Python >= 3.9.

    owed-read-autopub-devto-resume-first-run.py --run --now EPOCH [--sandbox] < anchors.json   (the runner)
    owed-read-autopub-devto-resume-first-run.py --self-test
"""
from __future__ import annotations

import argparse
import ast
import calendar
import json
import os
import re
import sys
import tempfile
import time

# ── The pre-registration (spec R5). A registry row can select this read, never retune it. ──
SLOT_DATE = "2026-12-11"
DEPLOY_AT = 1796814441           # 2026-12-09T11:07:21Z: /opt/algovault-editorial reset to 3371272 (host reflog)
PIN = "c55600f2c57eef6760014ddc914abddb0bea4723"
SEGMENTS = 24
VERDICTS_PATH = "/var/lib/algovault-editorial/run-verdicts.jsonl"
CANARY_RESULTS_PATH = "/var/lib/algovault-monitoring/canary-results.jsonl"
ANCHORS = {"slot_date": SLOT_DATE, "deploy_at": DEPLOY_AT, "pin": PIN, "segments": SEGMENTS,
           "verdicts_path": VERDICTS_PATH, "canary_results_path": CANARY_RESULTS_PATH}
SANDBOX_KEY = "_sandbox_overrides"
SANDBOX_PATH_KEYS = ("verdicts_path", "canary_results_path")   # the only keys a --sandbox override may replace
# lib/run_verdicts.mjs DEVTO_LEG at algovault-editorial 3371272, split by the spec's pre-registration.
PASS_LEG = ("PUBLISHED", "G15_FAIL")
FAIL_LEG = ("G15_INDETERMINATE", "REFUSED", "HELD")
DRIFT_CANARY = "forem_rules_drift"
ISO_AT_RE = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?Z$")

VERDICTS = ("PASS", "FAIL", "INDETERMINATE")
EXIT_FOR = {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3}
# owed-read-runner.py RESERVED_METRIC_KEYS: a read whose metrics use one is made INDETERMINATE by the runner. The
# self-test asserts no metrics this read emits use one, and that this mirror equals the runner beside it.
RUNNER_RESERVED_METRIC_KEYS = ("read_id", "wave", "not_before", "expires_at", "attempt", "expired", "script",
                               "duration_s", "runner_reason")
METRICS_MAX_BYTES = 4096
SAMPLE_MAX = 8


def utc_iso(epoch):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(epoch))


def iso_epoch(s):
    """An `at` (Date.toISOString, or the recorder's second-resolution stamp) -> epoch seconds, or None."""
    m = ISO_AT_RE.match(s) if isinstance(s, str) else None
    if not m:
        return None
    return calendar.timegm(time.strptime(m.group(1), "%Y-%m-%dT%H:%M:%S"))


# ── anchors ──────────────────────────────────────────────────────────────────────────────────

def resolve_anchors(anchors, sandbox=False):
    """-> (resolved anchors, None) or (None, reason). Every anchor must equal this file's pre-registration. Under
    --sandbox, `_sandbox_overrides` may replace only the two paths, so a fixture can stand in for the host files."""
    if not isinstance(anchors, dict):
        return None, "anchors are not a JSON object"
    keys = sorted(k for k in anchors if not str(k).startswith("_"))
    if keys != sorted(ANCHORS):
        return None, "anchor keys %s are not %s" % (",".join(keys), ",".join(sorted(ANCHORS)))
    for k, want in ANCHORS.items():
        got = anchors[k]
        if type(got) is not type(want) or got != want:
            return None, "anchor %s=%r differs from this read's pre-registration %r" % (k, got, want)
    resolved = dict(ANCHORS)
    ov = anchors.get(SANDBOX_KEY)
    if ov is not None:
        if not sandbox:
            return None, "%s outside --sandbox (a production row may never carry overrides)" % SANDBOX_KEY
        if (not isinstance(ov, dict) or not set(ov) <= set(SANDBOX_PATH_KEYS)
                or not all(isinstance(v, str) and v.startswith("/") for v in ov.values())):
            return None, "%s may only replace %s with absolute paths" % (SANDBOX_KEY, "/".join(SANDBOX_PATH_KEYS))
        resolved.update(ov)
    return resolved, None


# ── the two logs ─────────────────────────────────────────────────────────────────────────────

def parse_ledger(text, slot_date, deploy_at):
    """-> (records of the slot written at/after the deploy, each with its epoch, bad line numbers, pre-deploy
    count, line count). A line that is not a JSON object is BAD, and so is a slot record whose `at` cannot be
    read: either could be the slot's own record."""
    recs, bad, pre, n = [], [], 0, 0
    for i, ln in enumerate((text or "").splitlines(), 1):
        if not ln.strip():
            continue
        n += 1
        try:
            r = json.loads(ln)
        except ValueError:
            bad.append(i)
            continue
        if not isinstance(r, dict):
            bad.append(i)
            continue
        if r.get("slot_date") != slot_date:
            continue
        at = iso_epoch(r.get("at"))
        if at is None:
            bad.append(i)
        elif at < deploy_at:
            pre += 1
        else:
            recs.append((at, r))
    return recs, bad, pre, n


def drift_records(text, slot_date):
    """-> (forem_rules_drift records dated slot_date as (epoch, record), count of drift-looking lines that did not
    parse). Only lines naming the canary are parsed; the estate log holds every canary's records."""
    out, bad = [], 0
    for ln in (text or "").splitlines():
        if DRIFT_CANARY not in ln:
            continue
        try:
            r = json.loads(ln)
        except ValueError:
            bad += 1
            continue
        if not isinstance(r, dict) or r.get("canary") != DRIFT_CANARY:
            continue
        at = iso_epoch(r.get("at"))
        if at is None:
            bad += 1
        elif utc_iso(at)[:10] == slot_date:
            out.append((at, r))
    return out, bad


def summarize(at, r):
    return {"verdict": r.get("verdict"), "devto": r.get("devto"), "scheduled": r.get("scheduled"),
            "catch_up": r.get("catch_up"), "at": utc_iso(at)}


def drift_summary(at, r):
    m = r.get("metrics") if isinstance(r.get("metrics"), dict) else {}
    return {"verdict": r.get("verdict"), "at": utc_iso(at), "pin": m.get("pin"), "segments": m.get("segments")}


def evaluate(anchors, now, ledger, ledger_err, canary, canary_err, sandbox=False):
    """-> (verdict, metrics). The single derivation of the verdict."""
    a, why = resolve_anchors(anchors, sandbox)
    if why:
        return "INDETERMINATE", {"reason": why}
    if ledger_err:
        return "INDETERMINATE", {"reason": ledger_err}
    recs, bad, pre, n = parse_ledger(ledger, a["slot_date"], a["deploy_at"])
    m = {"slot_date": a["slot_date"], "now": utc_iso(now), "ledger_lines": n, "bad_lines": len(bad),
         "bad_line_sample": bad[:SAMPLE_MAX], "pre_deploy_ignored": pre, "slot_records": len(recs),
         "records": [summarize(t, r) for t, r in sorted(recs, key=lambda x: x[0])][:SAMPLE_MAX]}
    if not n:
        return "INDETERMINATE", dict(m, reason="the ledger holds no record at all (an empty or truncated file)")
    leg = sorted(((t, r) for t, r in recs if isinstance(r.get("devto"), str)), key=lambda x: x[0])
    if not leg:
        if bad:
            return "INDETERMINATE", dict(m, reason="%d malformed ledger line(s) — the slot's record may be one of them" % len(bad))
        if not recs:
            return "INDETERMINATE", dict(m, reason="no record for slot %s yet" % a["slot_date"])
        return "INDETERMINATE", dict(m, reason="the slot's runs stopped before the DEV leg (no devto field); a manual "
                                               "run may still reach it")
    at, run = leg[0]
    d = run["devto"]
    m["run_record"] = summarize(at, run)
    if d in FAIL_LEG:
        if bad:
            return "INDETERMINATE", dict(m, reason="the run record says devto=%s, but %d malformed ledger line(s) "
                                                   "may be an earlier record" % (d, len(bad)))
        return "FAIL", dict(m, reason="devto=%s on the first run after the re-pin — the DEV leg did not resume" % d)
    if d not in PASS_LEG:
        return "INDETERMINATE", dict(m, reason="devto=%s is neither PASS (%s) nor FAIL (%s) in the pre-registration"
                                               % (d, "/".join(PASS_LEG), "/".join(FAIL_LEG)))
    if canary_err:
        return "INDETERMINATE", dict(m, reason=canary_err)
    drifts, dbad = drift_records(canary, a["slot_date"])
    before = sorted((x for x in drifts if x[0] <= at), key=lambda x: x[0])
    m["drift_records_of_day"] = len(drifts)
    m["drift_bad_lines"] = dbad
    if not before:
        return "INDETERMINATE", dict(m, reason="no %s record on %s at or before the run — the drift verdict G15 "
                                               "read is unknown" % (DRIFT_CANARY, a["slot_date"]))
    dat, drift = before[-1]
    ds = drift_summary(dat, drift)
    m["drift"] = ds
    if ds["verdict"] == "PASS" and ds["pin"] == a["pin"] and ds["segments"] == a["segments"]:
        return "PASS", m
    return "INDETERMINATE", dict(m, reason="that day's drift record is %s at pin %s / %s segments, not PASS at %s / %d"
                                           % (ds["verdict"], ds["pin"], ds["segments"], a["pin"][:12], a["segments"]))


def fit_metrics(m):
    """The runner's 4 KiB budget: cut the record sample, then the line sample."""
    def size(x):
        return len(json.dumps(x, sort_keys=True, separators=(",", ":")).encode())
    if size(m) <= METRICS_MAX_BYTES:
        return m
    m = json.loads(json.dumps(m))
    m["records"] = (m.get("records") or [])[:2]
    m.pop("bad_line_sample", None)
    m["_trimmed"] = "samples cut to fit 4 KiB"
    return m


# ── IO (read-only) ───────────────────────────────────────────────────────────────────────────

def read_text(path, what):
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            return f.read(), None
    except OSError as e:
        return None, "%s %s unreadable: %s" % (what, path, type(e).__name__)


def run(now, anchors, sandbox=False):
    a, why = resolve_anchors(anchors, sandbox)
    if why:
        return "INDETERMINATE", {"reason": why}
    ledger, ledger_err = read_text(a["verdicts_path"], "ledger")
    canary, canary_err = read_text(a["canary_results_path"], "canary log")
    verdict, metrics = evaluate(anchors, now, ledger, ledger_err, canary, canary_err, sandbox)
    if sandbox:
        metrics["sandbox"] = True
    return verdict, fit_metrics(metrics)


def emit(verdict, metrics):
    """The two contract lines, the token last."""
    return ["OWED_READ_METRICS=" + json.dumps(metrics, sort_keys=True, separators=(",", ":")),
            "OWED_READ_VERDICT=" + verdict]


def main(argv=None):
    ap = argparse.ArgumentParser(description="owed read: autopub-devto-resume-first-run")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--run", action="store_true")
    ap.add_argument("--now", type=int)
    ap.add_argument("--sandbox", action="store_true", help="honour anchors['_sandbox_overrides'] (the two paths)")
    a = ap.parse_args(sys.argv[1:] if argv is None else argv)
    if a.self_test:
        return self_test()
    if not a.run or a.now is None:
        ap.error("the runner invokes --run --now EPOCH with the anchors on stdin")
    try:
        anchors = json.loads(sys.stdin.read() or "null")
        verdict, metrics = run(a.now, anchors, a.sandbox)
    except Exception as e:  # noqa: BLE001 — an unexpected fault verified nothing
        verdict, metrics = "INDETERMINATE", {"reason": "fault %s: %s" % (type(e).__name__, str(e)[:200])}
    for ln in emit(verdict, metrics):
        print(ln)
    return EXIT_FOR[verdict]


# ── Self-test ────────────────────────────────────────────────────────────────────────────────

_SELF_TEST_MIN_CHECKS = 36


def runner_reserved_keys():
    """RESERVED_METRIC_KEYS as written in the owed-read-runner.py installed beside this read; None when absent."""
    p = os.path.join(os.path.dirname(os.path.abspath(__file__)), "owed-read-runner.py")
    try:
        with open(p, "r", encoding="utf-8") as f:
            src = f.read()
    except OSError:
        return None
    m = re.search(r"^RESERVED_METRIC_KEYS = (\([^)]*\))", src, re.M)
    return ast.literal_eval(m.group(1)) if m else None


def self_test():
    failures, ran = [], []

    def check(name, fn):
        ran.append(name)
        try:
            ok = fn()
        except Exception as e:  # noqa: BLE001 — an assertion that raises is a crash, not a verdict
            failures.append(name)
            print("  [FAIL] %s (raised %s: %s)" % (name, type(e).__name__, str(e)[:160]))
            return
        if not ok:
            failures.append(name)
        print("  [%s] %s" % ("ok" if ok else "FAIL", name))

    A = dict(ANCHORS)
    NOW = DEPLOY_AT + 2 * 86400

    def rec(verdict="PUBLISHED", devto="PUBLISHED", slot=SLOT_DATE, at="2026-12-11T02:06:11.120Z", **kw):
        r = {"slot_date": slot, "verdict": verdict, "catch_up": False, "scheduled": True, "run_day": True,
             "run_days": "Mon,Wed,Fri", "slug": "a-post", "rc": 0}
        if devto is not None:
            r["devto"] = devto
        r["at"] = at
        r.update(kw)
        return json.dumps(r)

    def drift(verdict="PASS", at="2026-12-11T01:30:02Z", pin=PIN, segments=SEGMENTS, canary=DRIFT_CANARY):
        return json.dumps({"at": at, "host": "signal-1", "canary": canary, "verdict": verdict,
                           "exit_code": EXIT_FOR.get(verdict, 1),
                           "metrics": {"segments": segments, "changed": 0, "unreadable": 0, "pin": pin,
                                       "peer_visibility_run_age_h": 10}})

    # Every ledger carries an earlier slot's record and every canary log the old pin's DRIFT the day before.
    OLD = rec(verdict="REVIEW_PENDING", devto=None, slot="2026-12-09", at="2026-12-09T02:41:00.000Z")
    OLD_DRIFT = drift(verdict="DRIFT", at="2026-12-10T01:30:02Z", pin="ca76832736f2d7c9c9029aadd4542a484d161f47",
                      segments=19)
    VIS = json.dumps({"at": "2026-12-11T01:31:00Z", "host": "signal-1", "canary": "devto_visibility",
                      "verdict": "GREEN", "exit_code": 0, "metrics": {}})
    emitted = []

    def ev(*lines, drifts=(drift(),), canary_err=None, ledger_err=None, anchors=None, sandbox=False):
        canary = "\n".join((OLD_DRIFT, VIS) + tuple(drifts)) + "\n"
        v_, m_ = evaluate(A if anchors is None else anchors, NOW, "\n".join((OLD,) + lines) + "\n", ledger_err,
                          canary, canary_err, sandbox)
        emitted.append(m_)
        return v_, m_

    def run_kept(*args, **kw):
        v_, m_ = run(*args, **kw)
        emitted.append(m_)
        return v_, m_

    check("contract constants: slot 2026-12-11, deploy 2026-12-09T11:07:21Z, pin c55600f2 / 24, exit codes 0/1/3",
          lambda: SLOT_DATE == "2026-12-11" and utc_iso(DEPLOY_AT) == "2026-12-09T11:07:21Z"
          and PIN.startswith("c55600f2") and len(PIN) == 40 and SEGMENTS == 24
          and EXIT_FOR == {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3})
    check("the two leg sets are disjoint and pre-registered",
          lambda: PASS_LEG == ("PUBLISHED", "G15_FAIL") and FAIL_LEG == ("G15_INDETERMINATE", "REFUSED", "HELD")
          and not set(PASS_LEG) & set(FAIL_LEG))
    check("anchors equal to the pre-registration resolve", lambda: resolve_anchors(dict(A)) == (A, None))
    check("a retuned slot_date / pin / segments is INDETERMINATE",
          lambda: ev(rec(), anchors=dict(A, slot_date="2026-12-14"))[0] == "INDETERMINATE"
          and ev(rec(), anchors=dict(A, pin="0" * 40))[0] == "INDETERMINATE"
          and ev(rec(), anchors=dict(A, segments=19))[0] == "INDETERMINATE")
    check("a retuned deploy_at (or one as a string) is refused",
          lambda: resolve_anchors(dict(A, deploy_at=DEPLOY_AT - 1))[0] is None
          and resolve_anchors(dict(A, deploy_at=str(DEPLOY_AT)))[0] is None)
    check("an extra or a missing anchor key is refused",
          lambda: resolve_anchors(dict(A, extra=1))[0] is None
          and resolve_anchors({k: v for k, v in A.items() if k != "canary_results_path"})[0] is None)
    check("overrides outside --sandbox are refused",
          lambda: resolve_anchors(dict(A, _sandbox_overrides={"verdicts_path": "/tmp/x"}))[0] is None)
    check("--sandbox overrides replace only the two paths, absolute only",
          lambda: resolve_anchors(dict(A, _sandbox_overrides={"verdicts_path": "/tmp/x"}), True)[0]["verdicts_path"] == "/tmp/x"
          and resolve_anchors(dict(A, _sandbox_overrides={"pin": "/x"}), True)[0] is None
          and resolve_anchors(dict(A, _sandbox_overrides={"canary_results_path": "rel"}), True)[0] is None)
    v, m = ev(rec())
    check("PASS: devto PUBLISHED and that day's drift PASS at c55600f2 / 24",
          lambda: v == "PASS" and m["run_record"]["devto"] == "PUBLISHED" and m["drift"]["verdict"] == "PASS")
    check("PASS: devto G15_FAIL is a decision too", lambda: ev(rec(devto="G15_FAIL"))[0] == "PASS")
    check("other slot dates and the previous day's DRIFT never count", lambda: m["slot_records"] == 1 and m["drift_records_of_day"] == 1)
    for d in FAIL_LEG:
        check("FAIL: devto %s" % d, lambda d=d: ev(rec(devto=d))[0] == "FAIL")
    check("FAIL wins over a fresh drift PASS (the leg decides FAIL alone)", lambda: ev(rec(devto="HELD"), drifts=(drift(),))[0] == "FAIL")
    for d in ("INDETERMINATE", "FAILED", "REMOVED", "NOT_GATED"):
        check("INDETERMINATE: devto %s is not pre-registered either way" % d,
              lambda d=d: ev(rec(devto=d))[0] == "INDETERMINATE")
    check("INDETERMINATE: no record for the slot yet", lambda: ev()[0] == "INDETERMINATE" and "no record" in ev()[1]["reason"])
    check("INDETERMINATE: the run stopped before the DEV leg (REVIEW_PENDING, no devto field)",
          lambda: ev(rec(verdict="REVIEW_PENDING", devto=None))[0] == "INDETERMINATE")
    check("a record written before the deploy is ignored",
          lambda: ev(rec(at="2026-12-09T11:07:20.000Z"))[0] == "INDETERMINATE"
          and ev(rec(at="2026-12-09T11:07:20.000Z"))[1]["pre_deploy_ignored"] == 1)
    check("the EARLIEST record with a devto leg decides: G15_INDETERMINATE, then a manual PUBLISHED, is FAIL",
          lambda: ev(rec(devto="G15_INDETERMINATE", at="2026-12-11T02:05:00.000Z"),
                     rec(scheduled=False, at="2026-12-11T09:00:00.000Z"))[0] == "FAIL")
    check("a REVIEW_PENDING run, then a manual run that PUBLISHED, is PASS",
          lambda: ev(rec(verdict="REVIEW_PENDING", devto=None, at="2026-12-11T02:40:00.000Z"),
                     rec(scheduled=False, at="2026-12-11T09:00:00.000Z"))[0] == "PASS")
    check("INDETERMINATE: PUBLISHED, but that day's drift is DRIFT",
          lambda: ev(rec(), drifts=(drift(verdict="DRIFT"),))[0] == "INDETERMINATE")
    check("INDETERMINATE: PUBLISHED, but the drift PASS is at another pin or size",
          lambda: ev(rec(), drifts=(drift(pin="f" * 40),))[0] == "INDETERMINATE"
          and ev(rec(), drifts=(drift(segments=23),))[0] == "INDETERMINATE")
    check("INDETERMINATE: PUBLISHED, no drift record of the day",
          lambda: ev(rec(), drifts=())[0] == "INDETERMINATE" and "drift verdict G15 read is unknown" in ev(rec(), drifts=())[1]["reason"])
    check("the drift record must be at or before the run: a later PASS never vouches for an earlier run",
          lambda: ev(rec(at="2026-12-11T02:06:00.000Z"), drifts=(drift(at="2026-12-11T05:00:00Z"),))[0] == "INDETERMINATE")
    check("the LATEST drift record before the run is the one G15 read (INDETERMINATE 01:30, PASS 01:50 -> PASS)",
          lambda: ev(rec(), drifts=(drift(verdict="INDETERMINATE", at="2026-12-11T01:30:02Z"),
                                    drift(at="2026-12-11T01:50:00Z")))[0] == "PASS"
          and ev(rec(), drifts=(drift(at="2026-12-11T01:30:02Z"),
                                drift(verdict="DRIFT", at="2026-12-11T01:50:00Z")))[0] == "INDETERMINATE")
    check("another canary's line naming forem_rules_drift in text is not a drift record",
          lambda: ev(rec(), drifts=(drift(canary="devto_visibility").replace('"metrics": {', '"metrics": {"x": "forem_rules_drift", '),))[0] == "INDETERMINATE")
    check("an unreadable canary log is INDETERMINATE, never a PASS", lambda: ev(rec(), canary_err="canary log unreadable")[0] == "INDETERMINATE")
    check("a malformed line turns a FAIL INDETERMINATE (it may be an earlier record)",
          lambda: ev(rec(devto="HELD"), "{not json")[0] == "INDETERMINATE")
    check("a malformed line does not undo a PASS", lambda: ev(rec(), "{not json")[0] == "PASS")
    check("a slot record whose `at` cannot be read is a malformed line", lambda: ev(rec(at="yesterday"))[1]["bad_lines"] == 1)
    check("an empty or unreadable ledger is INDETERMINATE",
          lambda: evaluate(A, NOW, "", None, drift(), None)[0] == "INDETERMINATE"
          and evaluate(A, NOW, None, "ledger unreadable", drift(), None)[0] == "INDETERMINATE")
    many = [rec(verdict="REVIEW_PENDING", devto=None, slug="x" * 300) for _ in range(40)]
    vb, mb = ev(*many)
    check("metrics stay within the runner's 4 KiB at many records",
          lambda: vb == "INDETERMINATE" and len(json.dumps(fit_metrics(mb), sort_keys=True, separators=(",", ":")).encode()) <= METRICS_MAX_BYTES)
    out = emit(v, m)
    check("emit: METRICS then the token, exactly two lines",
          lambda: len(out) == 2 and out[0].startswith("OWED_READ_METRICS={") and out[1] == "OWED_READ_VERDICT=PASS")

    # End to end through the real IO: a temp ledger and canary log, reached only via --sandbox overrides.
    with tempfile.TemporaryDirectory() as d:
        ledger = os.path.join(d, "run-verdicts.jsonl")
        canary = os.path.join(d, "canary-results.jsonl")
        with open(ledger, "w") as f:
            f.write(OLD + "\n" + rec(verdict="REVIEW_PENDING", devto=None, at="2026-12-11T02:40:00.000Z") + "\n")
        with open(canary, "w") as f:
            f.write(OLD_DRIFT + "\n" + VIS + "\n" + drift() + "\n")
        sb = dict(A, _sandbox_overrides={"verdicts_path": ledger, "canary_results_path": canary})
        vr, mr = run_kept(NOW, sb, sandbox=True)
        check("end to end (--sandbox): a run stopped before the DEV leg is INDETERMINATE",
              lambda: vr == "INDETERMINATE" and mr.get("sandbox") is True)
        with open(ledger, "a") as f:
            f.write(rec(scheduled=False, at="2026-12-11T09:00:00.000Z") + "\n")
        check("end to end (--sandbox): a later published record turns it PASS", lambda: run_kept(NOW, sb, sandbox=True)[0] == "PASS")
        check("end to end: the same overrides without --sandbox are refused", lambda: run_kept(NOW, sb)[0] == "INDETERMINATE")
        check("end to end: a missing canary log is INDETERMINATE",
              lambda: run_kept(NOW, dict(A, _sandbox_overrides={"verdicts_path": ledger, "canary_results_path": canary + ".gone"}), sandbox=True)[0] == "INDETERMINATE")

    check("no metrics this read emitted use a runner-owned key (the runner would make any verdict INDETERMINATE)",
          lambda: len(emitted) >= 30 and not [k for m_ in emitted for k in m_ if k in RUNNER_RESERVED_METRIC_KEYS])
    check("the reserved-key mirror equals RESERVED_METRIC_KEYS in the owed-read-runner.py beside this read",
          lambda: runner_reserved_keys() == RUNNER_RESERVED_METRIC_KEYS)

    print("self-test: %d checks, %d failed" % (len(ran), len(failures)))
    if len(ran) < _SELF_TEST_MIN_CHECKS:
        print("self-test: FAIL — only %d checks ran (floor %d)" % (len(ran), _SELF_TEST_MIN_CHECKS))
        return 1
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
