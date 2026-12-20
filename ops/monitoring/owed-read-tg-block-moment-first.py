#!/usr/bin/env python3
"""owed-read-tg-block-moment-first.py — TG-BLOCK-MOMENTS-W1 CH2 (arc ARC-TG-CHECK, T1). Is the block record live?

From TG-BLOCK-MOMENTS-W1 on, the Telegram bot records every block or unblock Telegram reports in a private chat (the
`my_chat_member` update) in its own SQLite table `chat_member_events`. Until then the only block record was
`subscribers.bot_blocked_at`: detection time, stamped when a LATER send raised Forbidden. This read asks ONE question,
once the deploy is an hour old: has the new record caught a real block? owed-read-runner.py runs it hourly while it
is due, and it prints

    OWED_READ_METRICS=<json object, <= 4 KiB>
    OWED_READ_VERDICT=PASS|FAIL|INDETERMINATE

── THE RULE (pre-registered in the wave's spec, CH2 2.4 — this file implements it, never retunes it) ──
  PASS           the record holds at least BLOCKED_MIN (1) reported block with event_at at or after deploy_at
  FAIL           no reported block, while at least DETECTED_NEW_MIN (3) chats that STARTED after deploy_at were later
                 found blocked by a send (bot_blocked_at at or after deploy_at): blocks are happening and the handler
                 is not recording them — dark. Pages Mr.1 once (OWED_READ_FAIL).
  INDETERMINATE  below both bars (retried next tick; the runner's expired record at expires_at is the "never seen"
                 outcome), anchors that are not this read's, or an auditor that could not be run or read.

THE AUDITOR is the bot's own read-only reader, `python -B -m algovault_bot.block_audit --since <deploy_at>`, run from
the bot's venv. The bot's code is writable by the bot's user, so it never runs as root here: the default command starts
`/usr/sbin/runuser -u algovault-bot --`. It opens the database `mode=ro` with `query_only`, and prints counts and never
a chat. TG_BLOCK_AUDITOR replaces the whole command (a test seam, as CLOSEDBAR_AUDITOR); the metrics say whether it
was replaced. Stdlib only.

    owed-read-tg-block-moment-first.py --run --now EPOCH [--sandbox] < anchors.json   (the runner)
    owed-read-tg-block-moment-first.py --self-test
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shlex
import subprocess
import sys
import time
from datetime import datetime, timezone

# ── the pre-registration (the wave's spec, CH2 2.4) ──
WAVE = "TG-BLOCK-MOMENTS-W1"
READ_ID = "tg-block-moment-first"
BLOCKED_MIN = 1
DETECTED_NEW_MIN = 3
DEPLOY_AT_FLOOR = "2026-12-20T00:00:00Z"       # the day the wave shipped: an earlier deploy_at is not this wave's
ANCHOR_KEYS = ("deploy_at",)                  # a registry row can select this read, never retune it
ISO_Z = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")

AUDITOR_ENV = "TG_BLOCK_AUDITOR"
# The runner is root; the bot's venv and package are writable by the bot's user. So the auditor runs AS that user, never
# as root (runuser by absolute path: root's cron PATH is /usr/bin:/bin and runuser lives in /usr/sbin, measured on
# signal-1 2026-12-20). As that user block_audit's own privilege drop is a no-op and state.db (660, its owner) opens.
AUDITOR_DEFAULT = ("/usr/sbin/runuser -u algovault-bot -- "
                   "/opt/algovault-bot/.venv/bin/python -B -m algovault_bot.block_audit")
AUDITOR_TIMEOUT_S = 60                        # the registry row's timeout_s (120) bounds the whole read
AUDITOR_TOKEN = "BLOCK_AUDIT_VERDICT="
AUDITOR_REASON = "BLOCK_AUDIT_REASON="
# What block_audit prints, exactly (pinned on both sides: the bot's tests/test_block_audit.py and this file).
AUDIT_KEYS = ("since", "blocked", "unblocked", "never_configured", "walled", "delivery_24h_before",
              "hours_since_start", "detected_new", "detected_new_with_moment")
BUCKETS = ("lt_1h", "lt_24h", "lt_168h", "ge_168h", "null")

EXIT_FOR = {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3}
METRICS_MAX_BYTES = 4096
CAUSE_MAX_CHARS = 200


class Unread(Exception):
    """Something this read was handed and could not read. Always INDETERMINATE."""


def fold(text):
    return " ".join(str(text).split())[:CAUSE_MAX_CHARS]


def iso_epoch(iso):
    return int(datetime.strptime(iso, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp())


def bot_form(iso):
    """deploy_at in the bot's `YYYY-MM-DD HH:MM:SS` UTC form — what block_audit echoes back as `since`."""
    return datetime.strptime(iso, "%Y-%m-%dT%H:%M:%SZ").strftime("%Y-%m-%d %H:%M:%S")


def utc_iso(epoch):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(epoch))


# ── anchors ──────────────────────────────────────────────────────────────────────────────────

def resolve_anchors(anchors, now):
    """-> deploy_at, or raises Unread. The only anchor is deploy_at, an ISO `…Z` in [the floor, now]."""
    if not isinstance(anchors, dict):
        raise Unread("anchors are not a JSON object")
    if sorted(anchors) != sorted(ANCHOR_KEYS):
        raise Unread("anchor keys %s are not %s (this read takes no override)"
                     % (",".join(sorted(map(str, anchors))), ",".join(ANCHOR_KEYS)))
    d = anchors["deploy_at"]
    if not isinstance(d, str) or not ISO_Z.match(d):
        raise Unread("anchor deploy_at=%r is not YYYY-MM-DDTHH:MM:SSZ" % (d,))
    try:
        at = iso_epoch(d)
    except ValueError:
        raise Unread("anchor deploy_at=%r is not a real time" % d) from None
    if at < iso_epoch(DEPLOY_AT_FLOOR):
        raise Unread("anchor deploy_at %s is before this wave (%s)" % (d, DEPLOY_AT_FLOOR))
    if type(now) is not int or now < at:
        raise Unread("now=%r is before deploy_at %s" % (now, d))
    return d


# ── the auditor ──────────────────────────────────────────────────────────────────────────────

def auditor_argv(deploy_at, env=None):
    """-> (argv, replaced). The bound goes on argv as given; the bot normalises it and echoes it back."""
    env = os.environ if env is None else env
    raw = env.get(AUDITOR_ENV)
    replaced = bool(raw and raw.strip())
    return shlex.split(raw if replaced else AUDITOR_DEFAULT) + ["--since", deploy_at], replaced


def parse_audit(stdout, deploy_at):
    """-> the auditor's counts, or raises Unread. Its token is its last line and says PASS; exactly one JSON object,
    exactly the pinned keys, non-negative integers, and the bound it read is the one this read asked for."""
    lines = [ln.strip() for ln in (stdout or "").splitlines() if ln.strip()]
    tokens = [ln for ln in lines if ln.startswith(AUDITOR_TOKEN)]
    reasons = [ln[len(AUDITOR_REASON):] for ln in lines if ln.startswith(AUDITOR_REASON)]
    if len(tokens) != 1:
        raise Unread("the auditor printed %d %s line(s), expected 1" % (len(tokens), AUDITOR_TOKEN))
    if lines[-1] != tokens[0]:
        raise Unread("the auditor's token is not its last line")
    word = tokens[0][len(AUDITOR_TOKEN):]
    if word != "PASS":
        raise Unread("the auditor said %s%s" % (word[:20], (": " + reasons[0]) if reasons else ""))
    objects = [ln for ln in lines if ln.startswith("{")]
    if len(objects) != 1 or len(lines) != 2:
        raise Unread("the auditor printed %d line(s) and %d JSON object(s), expected one object and its token"
                     % (len(lines), len(objects)))
    try:
        got = json.loads(objects[0])
    except ValueError as e:
        raise Unread("the auditor's object is not JSON: %s" % str(e)[:80]) from None
    if not isinstance(got, dict) or sorted(got) != sorted(AUDIT_KEYS):
        raise Unread("the auditor's keys are not %s" % ",".join(AUDIT_KEYS))
    if got["since"] != bot_form(deploy_at):
        raise Unread("the auditor read since %r, not deploy_at %s" % (str(got["since"])[:30], deploy_at))
    buckets = got["hours_since_start"]
    if not isinstance(buckets, dict) or sorted(buckets) != sorted(BUCKETS):
        raise Unread("the auditor's hours_since_start buckets are not %s" % ",".join(BUCKETS))
    for k, v in [(k, got[k]) for k in AUDIT_KEYS if k not in ("since", "hours_since_start")] + list(buckets.items()):
        if type(v) is not int or v < 0:
            raise Unread("the auditor's %s=%r is not a non-negative integer" % (k, v))
    return got


def run_auditor(argv):
    """-> stdout, or raises Unread. Any non-zero exit with no PASS behind it is the auditor's own INDETERMINATE."""
    try:
        p = subprocess.run(argv, capture_output=True, encoding="utf-8", errors="replace", timeout=AUDITOR_TIMEOUT_S,
                           env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1"))
    except subprocess.TimeoutExpired:
        raise Unread("the auditor exceeded %ds" % AUDITOR_TIMEOUT_S) from None
    except (OSError, subprocess.SubprocessError) as e:
        raise Unread("the auditor could not run: %s: %s" % (type(e).__name__, str(e)[:120])) from None
    if p.returncode != 0:
        tail = [ln for ln in p.stdout.splitlines() if ln.startswith((AUDITOR_TOKEN, AUDITOR_REASON))]
        raise Unread("the auditor exited %d: %s" % (p.returncode, " | ".join(tail) or p.stderr.strip()[-160:]))
    return p.stdout


# ── the read ─────────────────────────────────────────────────────────────────────────────────

def evaluate(audit):
    """The single derivation of the verdict from the auditor's counts."""
    if audit["blocked"] >= BLOCKED_MIN:
        return "PASS"
    if audit["detected_new"] >= DETECTED_NEW_MIN:
        return "FAIL"
    return "INDETERMINATE"


def run(now, anchors_json, env=None):
    """-> (verdict, metrics). Never raises."""
    metrics = {"owner_wave": WAVE, "read_at": utc_iso(now) if type(now) is int else None,
               "rule": {"blocked_min": BLOCKED_MIN, "detected_new_min": DETECTED_NEW_MIN}}
    try:
        try:
            anchors = json.loads(anchors_json or "null")
        except ValueError as e:
            raise Unread("anchors are not JSON: %s" % str(e)[:80]) from None
        deploy_at = resolve_anchors(anchors, now)
        argv, replaced = auditor_argv(deploy_at, env)
        metrics.update(deploy_at=deploy_at, auditor="replaced" if replaced else "default")
        t0 = time.monotonic()
        audit = parse_audit(run_auditor(argv), deploy_at)
        metrics["auditor_s"] = round(time.monotonic() - t0, 2)
        verdict = evaluate(audit)
        metrics.update({k: audit[k] for k in AUDIT_KEYS if k != "since"}, auditor_verdict="PASS")
        if verdict == "FAIL":
            metrics["reason"] = ("no reported block since deploy_at while %d new chats were detected blocked: "
                                 "the my_chat_member handler is dark" % audit["detected_new"])
        elif verdict == "INDETERMINATE":
            metrics["reason"] = "pending: no reported block yet, %d new chats detected blocked (bar %d)" % (
                audit["detected_new"], DETECTED_NEW_MIN)
        return verdict, metrics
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


# ── Self-test (hermetic: the auditor is a stub command; nothing opens a database) ──────────────────────

# Floor = the measured check count, so removing any scenario trips it.
_SELF_TEST_MIN_CHECKS = 49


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

    D = "2026-12-20T09:15:00Z"                 # literals: no fixture leans on the constants it tests
    NOW = 1_797_843_600                        # 2026-12-21T09:00:00Z
    A = json.dumps({"deploy_at": D})

    def audit(**kw):
        a = {"since": "2026-12-20 09:15:00", "blocked": 0, "unblocked": 0, "never_configured": 0, "walled": 0,
             "delivery_24h_before": 0, "hours_since_start": {"lt_1h": 0, "lt_24h": 0, "lt_168h": 0, "ge_168h": 0,
                                                             "null": 0},
             "detected_new": 0, "detected_new_with_moment": 0}
        a.update(kw)
        return a

    def out(obj=None, token="BLOCK_AUDIT_VERDICT=PASS", extra=()):
        lines = list(extra) + ([json.dumps(obj if obj is not None else audit())] if obj is not False else []) + [token]
        return "\n".join(lines) + "\n"

    def stub(stdout, rc=0, sleep=0):
        code = "import sys, time; time.sleep(%r); sys.stdout.write(%r); sys.exit(%d)" % (sleep, stdout, rc)
        return {AUDITOR_ENV: shlex.join([sys.executable, "-c", code])}

    def unread(fn):
        try:
            fn()
        except Unread:
            return True
        return False

    # contract
    check("the bar: PASS at 1 reported block, FAIL at 3 detected-new with none, exit codes 0/1/3",
          lambda: (BLOCKED_MIN, DETECTED_NEW_MIN) == (1, 3) and EXIT_FOR == {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3})
    check("the default auditor runs as the bot's own user, never root: argv starts /usr/sbin/runuser -u algovault-bot --",
          lambda: auditor_argv(D, {})[0][:4] == ["/usr/sbin/runuser", "-u", "algovault-bot", "--"])
    check("the default auditor is the bot venv's read-only block_audit, run with -B, the bound on argv",
          lambda: auditor_argv(D, {})[0] == ["/usr/sbin/runuser", "-u", "algovault-bot", "--",
                                             "/opt/algovault-bot/.venv/bin/python", "-B", "-m",
                                             "algovault_bot.block_audit", "--since", D]
          and auditor_argv(D, {})[1] is False)
    check("TG_BLOCK_AUDITOR replaces the command, the bound still appended, and the metrics say so",
          lambda: auditor_argv(D, {AUDITOR_ENV: "py -m x"}) == (["py", "-m", "x", "--since", D], True)
          and run(NOW, A, stub(out(audit(blocked=1))))[1]["auditor"] == "replaced")
    check("an empty TG_BLOCK_AUDITOR is not a replacement", lambda: auditor_argv(D, {AUDITOR_ENV: "  "})[1] is False)

    # anchors
    check("anchors {deploy_at} resolve", lambda: resolve_anchors({"deploy_at": D}, NOW) == D)
    check("an extra anchor key is refused (a row can never retune the bar)",
          lambda: unread(lambda: resolve_anchors({"deploy_at": D, "blocked_min": 0}, NOW)))
    check("a sandbox override is refused (this read takes none)",
          lambda: unread(lambda: resolve_anchors({"deploy_at": D, "_sandbox_overrides": {"x": 1}}, NOW)))
    check("a missing deploy_at is refused", lambda: unread(lambda: resolve_anchors({}, NOW)))
    check("anchors that are not an object are refused", lambda: unread(lambda: resolve_anchors([D], NOW)))
    check("a deploy_at not in YYYY-MM-DDTHH:MM:SSZ is refused (offset, space, epoch)",
          lambda: all(unread(lambda v=v: resolve_anchors({"deploy_at": v}, NOW))
                      for v in ("2026-12-20T09:15:00+00:00", "2026-12-20 09:15:00", 1_797_758_100)))
    check("a deploy_at that is not a real time is refused", lambda: unread(lambda: resolve_anchors(
        {"deploy_at": "2026-12-32T09:15:00Z"}, NOW)))
    check("a deploy_at before the wave's day is refused; the floor itself resolves",
          lambda: unread(lambda: resolve_anchors({"deploy_at": "2026-12-19T23:59:59Z"}, NOW))
          and resolve_anchors({"deploy_at": "2026-12-20T00:00:00Z"}, NOW) == "2026-12-20T00:00:00Z")
    check("now before deploy_at is refused", lambda: unread(lambda: resolve_anchors({"deploy_at": D}, 1_797_758_099)))

    # the verdict
    check("PASS at exactly 1 reported block", lambda: evaluate(audit(blocked=1)) == "PASS")
    check("PASS when blocks are recorded, however many detections", lambda: evaluate(audit(blocked=4, detected_new=9)) == "PASS")
    check("FAIL at 0 reported blocks and exactly 3 detected-new", lambda: evaluate(audit(detected_new=3)) == "FAIL")
    check("INDETERMINATE (pending) at 0 reported blocks and 2 detected-new", lambda: evaluate(audit(detected_new=2)) == "INDETERMINATE")
    check("INDETERMINATE (pending) on an empty record", lambda: evaluate(audit()) == "INDETERMINATE")
    check("unblocks alone never PASS", lambda: evaluate(audit(unblocked=5)) == "INDETERMINATE")

    # the auditor's output
    check("a PASS output parses to its counts", lambda: parse_audit(out(audit(blocked=2)), D)["blocked"] == 2)
    for name, text in (
            ("its INDETERMINATE, reason carried", out(False, "BLOCK_AUDIT_VERDICT=INDETERMINATE",
                                                       ["BLOCK_AUDIT_REASON=schema_missing chat_member_events"])),
            ("two tokens", out(audit(), "BLOCK_AUDIT_VERDICT=PASS\nBLOCK_AUDIT_VERDICT=PASS")),
            ("no token", json.dumps(audit()) + "\n"),
            ("a token that is not its last line", "BLOCK_AUDIT_VERDICT=PASS\n" + json.dumps(audit()) + "\n"),
            ("no JSON object", out(False)),
            ("two JSON objects", out(audit(), extra=[json.dumps(audit())])),
            ("an extra stray line", out(audit(), extra=["chat 4242 blocked"])),
            ("JSON that does not parse", "{not json\nBLOCK_AUDIT_VERDICT=PASS\n"),
            ("a missing key", out({k: v for k, v in audit().items() if k != "detected_new"})),
            ("an unknown key", out(dict(audit(), chat_ids=[]))),
            ("a negative count", out(audit(blocked=-1))),
            ("a bool count", out(audit(blocked=True))),
            ("a float count", out(audit(blocked=1.0))),
            ("a missing bucket", out(audit(hours_since_start={"lt_1h": 0}))),
            ("a non-integer bucket", out(audit(hours_since_start={"lt_1h": "1", "lt_24h": 0, "lt_168h": 0,
                                                                   "ge_168h": 0, "null": 0}))),
            ("a bound that is not deploy_at", out(audit(since="2026-12-20 09:14:59"))),
    ):
        check("an auditor output with " + name + " is INDETERMINATE", lambda t=text: unread(lambda: parse_audit(t, D)))

    # run(): the process path, auditor stubbed
    v, m = run(NOW, A, stub(out(audit(blocked=1, detected_new=1))))
    check("run(): PASS with the auditor's PASS and its counts in the metrics",
          lambda: v == "PASS" and m["auditor_verdict"] == "PASS" and m["blocked"] == 1 and m["deploy_at"] == D
          and "auditor_s" in m and "reason" not in m)
    v2, m2 = run(NOW, A, stub(out(audit(detected_new=3))))
    check("run(): FAIL names the dark handler", lambda: v2 == "FAIL" and "dark" in m2["reason"])
    check("run(): an auditor that exits 3 is INDETERMINATE with its reason",
          lambda: (lambda r: r[0] == "INDETERMINATE" and "schema_missing" in r[1]["reason"])(run(NOW, A, stub(
              out(False, "BLOCK_AUDIT_VERDICT=INDETERMINATE", ["BLOCK_AUDIT_REASON=schema_missing x"]), rc=3))))
    check("run(): an unreadable auditor (no such binary) is INDETERMINATE",
          lambda: (lambda r: r[0] == "INDETERMINATE" and "could not run" in r[1]["reason"])(
              run(NOW, A, {AUDITOR_ENV: "/nonexistent/python -B -m algovault_bot.block_audit"})))
    check("run(): an auditor PASS behind a non-zero exit is INDETERMINATE",
          lambda: run(NOW, A, stub(out(audit(blocked=1)), rc=1))[0] == "INDETERMINATE")
    check("run(): anchors that are not this read's never reach the auditor",
          lambda: (lambda r: r[0] == "INDETERMINATE" and "anchor" in r[1]["reason"] and "auditor" not in r[1])(
              run(NOW, json.dumps({"deploy_at": D, "blocked_min": 0}), {AUDITOR_ENV: "/nonexistent/x"})))
    check("run(): anchors that are not JSON are INDETERMINATE", lambda: run(NOW, "{", {})[0] == "INDETERMINATE")
    check("run(): never raises on a non-int now", lambda: run("x", A, {})[0] == "INDETERMINATE")

    # emit
    reserved = ("read_id", "wave", "not_before", "expires_at", "attempt", "expired", "script", "duration_s",
                "runner_reason")
    check("emit: exactly the two contract lines, the verdict last",
          lambda: [ln.split("=", 1)[0] for ln in emit(v, m)] == ["OWED_READ_METRICS", "OWED_READ_VERDICT"]
          and emit(v, m)[1] == "OWED_READ_VERDICT=PASS")
    check("metrics stay within 4 KiB and use no runner-owned key",
          lambda: all(len(emit(*x)[0].encode()) <= METRICS_MAX_BYTES and not any(k in x[1] for k in reserved)
                      for x in ((v, m), (v2, m2))))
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
