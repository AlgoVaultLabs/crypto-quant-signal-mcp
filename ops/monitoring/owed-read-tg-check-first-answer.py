#!/usr/bin/env python3
"""owed-read-tg-check-first-answer.py — TG-CHECK-READ-W1 CH2 (arc ARC-TG-CHECK). Is /check's delivery recorder live?

The 60-day read counts M2 from `alerts_fired` rows with `source = 'check'`, one per /check answer delivered to a chat.
T3's own smoke never answered a chat (render-only, by ruling), so the recorder that writes those rows is proven by
tests only. This read proves it live on the first real answer, weeks before the 60-day read depends on it.
owed-read-runner.py runs it hourly while it is due, and it prints

    OWED_READ_METRICS=<json object, <= 4 KiB>
    OWED_READ_VERDICT=PASS|FAIL|INDETERMINATE

── THE RULE (the wave's spec 2.2 and its R0 probe P5 — this file implements it, never retunes it) ──
  PASS           the bot's store holds a `check` row since T3_DEPLOY_AT, from any chat (check_read --mode first-answer)
  FAIL           no such row, while the bot's journal holds a `check_answered` record later than ANSWER_AFTER that is at
                 least 1 h old: /check answered a chat and the store the 60-day read counts never got it. Pages once.
  INDETERMINATE  neither (no answer yet: retried hourly, and its expiry is the alarm), or anything unread.
  PASS is decided first, so a FAIL needs no row at all; the bot writes its row before it logs the answer. Known limit:
  a recorder that RAISES logs no `check_answered`, so it reads as no answer yet (INDETERMINATE, then expiry).

It prints booleans, never a count and never a chat. THE AUDITOR is check_read, run as in owed-read-tg-check-60d.py,
whose plumbing it imports from beside itself (one pinned copy of check_read's output). THE JOURNAL is read by this
process (root: the bot's user cannot read the system journal), with `--grep=check_answered` so it is bounded by the
answers and not by the unit's whole log; journalctl's exit 1 with no output at all is its "no match". Only the time of
each `check_answered` line is looked at, and nothing of a message is kept or printed. TG_CHECK_AUDITOR and TG_CHECK_JOURNAL replace either command (test
seams); the metrics say whether either was replaced. Stdlib only.

    owed-read-tg-check-first-answer.py --run --now EPOCH [--sandbox] < anchors.json   (the runner)
    owed-read-tg-check-first-answer.py --self-test
"""
from __future__ import annotations

import sys

sys.dont_write_bytecode = True        # it imports a read from beside itself: nothing is cached next to an installed read

import argparse  # noqa: E402
import importlib.util  # noqa: E402
import json  # noqa: E402
import os  # noqa: E402
import re  # noqa: E402
import shlex  # noqa: E402
import subprocess  # noqa: E402
import time  # noqa: E402
from datetime import datetime, timezone  # noqa: E402

WAVE = "TG-CHECK-READ-W1"
READ_ID = "tg-check-first-answer"
SIXTY = "owed-read-tg-check-60d.py"
# ── the rule (spec 2.2, R0 P5) ──
ANSWER_AFTER = "2026-12-20T11:53:00Z"   # after T3's own smoke call (11:48:40Z): a later answer is a real chat's
ANSWER_AGE_S = 3600                     # the row lands before the log line; an hour is the margin P5 set
ANSWERED = '"event": "check_answered"'  # check.py logs json.dumps({"event": "check_answered", ...}) once delivered
JOURNAL_ENV = "TG_CHECK_JOURNAL"
# --grep keeps the read bounded by the answers, not by the unit's whole log since ANSWER_AFTER (review 1 F6). Measured
# on signal-1 (systemd 255 +PCRE2, 2026-12-20): a match exits 0; NO match exits 1 with no output on either stream; a
# bad pattern or directory exits 1 with a line on stderr. run_journal reads exactly that.
JOURNAL_DEFAULT = ("/usr/bin/journalctl -u algovault-bot.service -o json --output-fields=MESSAGE --no-pager"
                   " --grep=check_answered")
JOURNAL_TIMEOUT_S = 60
DIGITS = re.compile(r"^[0-9]+$")

EXIT_FOR = {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3}
METRICS_MAX_BYTES = 4096
CAUSE_MAX_CHARS = 200
HERE = os.path.dirname(os.path.abspath(__file__))
_LOADED = {}


class Unread(Exception):
    """Something this read was handed and could not read. Always INDETERMINATE."""


def fold(text):
    return " ".join(str(text).split())[:CAUSE_MAX_CHARS]


def epoch(iso):
    return int(datetime.strptime(iso, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp())


def load_sixty(here=HERE):
    """The 60-day read beside this file, once per process (a second load would carry other exception classes)."""
    path = os.path.join(here, SIXTY)
    if path not in _LOADED:
        try:
            spec = importlib.util.spec_from_file_location("owed_read_tg_check_60d", path)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
        except Exception as e:  # noqa: BLE001 — a file that does not load is one this read could not see
            raise Unread("%s beside this read could not be loaded: %s" % (SIXTY, type(e).__name__)) from None
        _LOADED[path] = module
    return _LOADED[path]


# ── the journal ──────────────────────────────────────────────────────────────────────────────

def journal_argv(env=None):
    """-> (argv, replaced). Only lines since ANSWER_AFTER are asked for."""
    env = os.environ if env is None else env
    raw = env.get(JOURNAL_ENV)
    replaced = bool(raw and raw.strip())
    return shlex.split(raw if replaced else JOURNAL_DEFAULT) + ["--since=@%d" % epoch(ANSWER_AFTER)], replaced


def run_journal(argv):
    try:
        p = subprocess.run(argv, capture_output=True, encoding="utf-8", errors="replace", timeout=JOURNAL_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        raise Unread("the journal read exceeded %ds" % JOURNAL_TIMEOUT_S) from None
    except (OSError, subprocess.SubprocessError) as e:
        raise Unread("the journal could not be read: %s" % type(e).__name__) from None
    if p.returncode == 1 and not p.stdout and not p.stderr:
        return ""                              # --grep matched nothing: no answer yet, never an unread journal
    if p.returncode != 0:
        raise Unread("the journal read exited %d" % p.returncode)
    return p.stdout


def answered_an_hour_ago(stdout, now):
    """True when a `check_answered` line is later than ANSWER_AFTER and at least ANSWER_AGE_S old. Only its time is
    read; no message is kept. A line this cannot read is Unread, never skipped."""
    after_us, upto_us = epoch(ANSWER_AFTER) * 1_000_000, (now - ANSWER_AGE_S) * 1_000_000
    found = False
    for line in (stdout or "").splitlines():
        if not line.strip():
            continue
        try:
            entry = json.loads(line)
        except ValueError:
            raise Unread("a journal line is not JSON") from None
        if not isinstance(entry, dict):
            raise Unread("a journal line is not an object")
        at = entry.get("__REALTIME_TIMESTAMP")
        if not isinstance(at, str) or not DIGITS.match(at):
            raise Unread("a journal entry without its time")
        message = entry.get("MESSAGE")
        if isinstance(message, list):          # journald's form for a message that is not clean UTF-8
            try:
                message = bytes(message).decode("utf-8", "replace")
            except (TypeError, ValueError):
                raise Unread("a journal message that is neither text nor bytes") from None
        if isinstance(message, str) and ANSWERED in message and after_us < int(at) <= upto_us:
            found = True
    return found


# ── the read ─────────────────────────────────────────────────────────────────────────────────

def legs(verdict, row, journal):
    return {"first_answer": {"verdict": verdict, "check_row": row, "journal_answer": journal}}


def run(now, anchors_json, env=None, here=HERE):
    """-> (verdict, metrics). Never raises. Its metrics hold booleans and words, never a count."""
    metrics = {"owner_wave": WAVE}
    sixty = None
    try:
        sixty = load_sixty(here)
        try:
            anchors = json.loads(anchors_json or "null")
        except ValueError:
            raise Unread("the anchors are not JSON") from None
        if anchors != {"t3_deploy_at": sixty.T3_DEPLOY_AT}:
            raise Unread("the anchors are not {t3_deploy_at: %s} (this read takes no override)" % sixty.T3_DEPLOY_AT)
        if type(now) is not int or now < sixty.epoch(sixty.T3_DEPLOY_AT):
            raise Unread("now is not an epoch at or after t3_deploy_at")
        argv, replaced = sixty.auditor_argv("first-answer", env)
        metrics["auditor"] = "replaced" if replaced else "default"
        row = sixty.parse_auditor(sixty.run_auditor(argv), "first-answer")["check_row_since_t3"]
        metrics["check_row_since_t3"] = row
        if row:
            return "PASS", dict(metrics, legs=legs("PASS", "true", "not read"))
        jargv, jreplaced = journal_argv(env)
        metrics["journal"] = "replaced" if jreplaced else "default"
        answered = answered_an_hour_ago(run_journal(jargv), now)
        metrics["answered_an_hour_ago"] = answered
        if answered:
            return "FAIL", dict(metrics, legs=legs("FAIL", "false", "true"), reason=(
                "/check answered a chat at least 1 h ago and no check row reached the store the 60-day read counts: "
                "the delivery recorder is dark"))
        return "INDETERMINATE", dict(metrics, legs=legs("INDETERMINATE", "false", "false"),
                                     reason="pending: no /check answer an hour old yet")
    except Exception as e:  # noqa: BLE001 — every failure verified nothing; only our own words are printed
        known = (Unread,) + ((sixty.Unread, sixty.Refuted) if sixty is not None else ())
        reason = fold(e) if isinstance(e, known) else "fault %s" % type(e).__name__
    return "INDETERMINATE", dict(metrics, reason=reason)


def emit(verdict, metrics):
    """The two contract lines, the verdict last. Oversize metrics are refused, never truncated."""
    text = json.dumps(metrics, sort_keys=True, separators=(",", ":"))
    if len(text.encode("utf-8")) > METRICS_MAX_BYTES:
        verdict = "INDETERMINATE"
        text = json.dumps({"owner_wave": WAVE, "reason": "metrics exceed 4 KiB"}, separators=(",", ":"))
    return ["OWED_READ_METRICS=" + text, "OWED_READ_VERDICT=" + verdict]


# ── Self-test (hermetic: the auditor and the journal are stub commands; nothing opens a database or the journal) ──

# Floor = the measured check count, so removing any scenario trips it.
_SELF_TEST_MIN_CHECKS = 48


def self_test():
    import tempfile
    failures, ran, printed = [], [], []

    def check(name, fn):
        ran.append(name)
        try:
            ok = bool(fn())
        except Exception as e:  # noqa: BLE001 — an assertion that raises is a crash, not a verdict
            ok, name = False, "%s (raised %s: %s)" % (name, type(e).__name__, str(e)[:160])
        if not ok:
            failures.append(name)
        print("  [%s] %s" % ("ok" if ok else "FAIL", name))

    tmp = tempfile.mkdtemp(prefix="owed-read-tg-check-first-answer-")
    sixty = load_sixty()
    runner = sixty.load_beside(sixty.RUNNER, "owed_read_runner")
    t3 = "2026-12-20T11:47:49Z"                    # literals: no fixture leans on the constants it tests
    anchors = json.dumps({"t3_deploy_at": t3})
    now = 1_797_854_400                            # 2026-12-21T12:00:00Z
    chat = 7_421_993                               # in a journal message; never in what this read prints
    serial = iter(range(1 << 20))

    def auditor(row="false", token="PASS", rc=0, stderr="", marker=None, extra=()):
        body = ["mode=first-answer", "b_start=2026-12-20T08:15:04Z", "t3_deploy_at=" + t3,
                "check_row_since_t3=" + row] + list(extra) + ["CHECK_READ_VERDICT=" + token]
        return stub(sixty.AUDITOR_ENV, "\n".join(body) + "\n", rc, stderr, marker)

    def stub(name, stdout, rc=0, stderr="", marker=None):
        code = ("import sys\nif %r: open(%r, 'w').write(' '.join(sys.argv[1:]))\n"
                "sys.stdout.write(%r); sys.stderr.write(%r); sys.exit(%d)"
                % (bool(marker), marker or "", stdout, stderr, rc))
        return {name: shlex.join([sys.executable, "-c", code])}

    def line(at_s, event="check_answered", us=0, message=None, **over):
        entry = {"__REALTIME_TIMESTAMP": str(at_s * 1_000_000 + us), "_BOOT_ID": "synthetic",
                 "MESSAGE": message if message is not None else
                 'INFO algovault_bot.check {"event": "%s", "chat_id": %d, "coin": "BTC"}' % (event, chat)}
        entry.update(over)
        return json.dumps(entry)

    def journal(*lines, rc=0, marker=None):
        return stub(JOURNAL_ENV, "".join(ln + "\n" for ln in lines), rc, "", marker)

    def read(env, at=now, a=anchors, here=HERE):
        v, m = run(at, a, env, here)
        printed.extend(emit(v, m))
        return v, m

    def numbers(obj):
        if isinstance(obj, dict):
            return [x for v in obj.values() for x in numbers(v)]
        if isinstance(obj, list):
            return [x for v in obj for x in numbers(v)]
        return [obj] if isinstance(obj, (int, float)) and not isinstance(obj, bool) else []

    after = epoch("2026-12-20T11:53:00Z")

    # ── the contract ──
    check("the rule: a journal answer later than 2026-12-20T11:53:00Z and at least 1 h old; exit codes 0/1/3",
          lambda: (ANSWER_AFTER, ANSWER_AGE_S) == ("2026-12-20T11:53:00Z", 3600)
          and EXIT_FOR == {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3})
    check("the default journal read: the bot's unit, as JSON, MESSAGE only, check_answered lines only, since "
          "ANSWER_AFTER",
          lambda: journal_argv({}) == (["/usr/bin/journalctl", "-u", "algovault-bot.service", "-o", "json",
                                        "--output-fields=MESSAGE", "--no-pager", "--grep=check_answered",
                                        "--since=@%d" % after], False))
    check("TG_CHECK_JOURNAL replaces the command, the bound still appended; an empty one does not",
          lambda: journal_argv({JOURNAL_ENV: "cat x"}) == (["cat", "x", "--since=@%d" % after], True)
          and journal_argv({JOURNAL_ENV: " "})[1] is False)
    check("the auditor is the 60-day read's own, in first-answer mode",
          lambda: sixty.auditor_argv("first-answer", {})[0][-4:] == ["--mode", "first-answer", "--t3-deploy-at", t3]
          and sixty.auditor_argv("first-answer", {})[0][:4] == ["/usr/sbin/runuser", "-u", "algovault-bot", "--"])
    check("the 60-day read is loaded once per process", lambda: load_sixty() is load_sixty() is sixty)

    # ── PASS ──
    mark = os.path.join(tmp, "journal-%d" % next(serial))
    amark = os.path.join(tmp, "auditor-%d" % next(serial))
    v, m = read(dict(auditor("true", marker=amark), **journal(line(now - 7200), marker=mark)))
    check("PASS: the store holds a check row since T3; the journal is never read",
          lambda: v == "PASS" and m["check_row_since_t3"] is True and not os.path.exists(mark)
          and "reason" not in m and m["legs"]["first_answer"]["verdict"] == "PASS")
    check("the auditor is asked in first-answer mode with the one bound",
          lambda: open(amark).read() == "--mode first-answer --t3-deploy-at " + t3)
    check("the runner's page line for a PASS",
          lambda: runner.legs_brief(m) == "legs: first_answer PASS check_row=true journal_answer=not read")

    # ── FAIL ──
    v, m = read(dict(auditor(), **journal(line(now - 3600))))
    check("FAIL: no row, and an answer exactly 1 h old", lambda: v == "FAIL" and m["answered_an_hour_ago"] is True
          and "dark" in m["reason"])
    check("the runner's page line for a FAIL",
          lambda: runner.legs_brief(m) == "legs: first_answer FAIL check_row=false journal_answer=true")
    v, m = read(dict(auditor(), **journal(line(after, us=1))))
    check("FAIL: an answer one microsecond after ANSWER_AFTER counts", lambda: v == "FAIL")
    raw = list(('{"event": "check_answered", "chat_id": %d}' % chat).encode())
    v, m = read(dict(auditor(), **journal(line(now - 7200, message=raw))))
    check("FAIL: a message journald sent as bytes is read as text", lambda: v == "FAIL")
    v, m = read(dict(auditor(), **journal(line(now - 10, event="check_failed"), line(now - 7200), "")))
    check("FAIL: one qualifying answer among other lines and a blank one", lambda: v == "FAIL")

    # ── INDETERMINATE: no answer yet ──
    for name, lines in (("an answer 1 s short of an hour old", (line(now - 3599),)),
                        ("an answer at ANSWER_AFTER itself (T3's own smoke window)", (line(after),)),
                        ("only other /check events", tuple(line(now - 7200, event=e) for e in (
                            "check_failed", "check_undelivered", "check_capped", "check_send_failed"))),
                        ("a line whose MESSAGE is null", (line(now - 7200, message=None, MESSAGE=None),)),
                        ("a line with no MESSAGE", (json.dumps({"__REALTIME_TIMESTAMP": str((now - 7200) * 10 ** 6)}),)),
                        ("an empty journal", ()),
                        ("journalctl --grep matching nothing: exit 1, no output at all", None)):
        v, m = read(dict(auditor(), **(journal(rc=1) if lines is None else journal(*lines))))
        check("INDETERMINATE (pending): " + name,
              lambda v=v, m=m: v == "INDETERMINATE" and m.get("answered_an_hour_ago") is False
              and m["reason"].startswith("pending") and m["legs"]["first_answer"]["journal_answer"] == "false")

    # ── INDETERMINATE: unread ──
    for name, env in (("a journal line that is not JSON", journal("-- No entries --")),
                      ("a journal line that is not an object", journal("[1]")),
                      ("a journal entry without its time", journal(json.dumps({"MESSAGE": "x"}))),
                      ("a journal time that is not digits", journal(json.dumps({"__REALTIME_TIMESTAMP": "1e6"}))),
                      ("a journal read that exits 1 with output", journal(line(now - 7200), rc=1)),
                      ("a journal read that exits 1 with an error (a bad pattern, a bad directory)",
                       stub(JOURNAL_ENV, "", 1, "Failed to compile pattern")),
                      ("a journal read that exits 2 with nothing", journal(rc=2)),
                      ("a journal that cannot be run", {JOURNAL_ENV: "/nonexistent/journalctl"})):
        v, m = read(dict(auditor(), **env))
        check("INDETERMINATE (unread): " + name,
              lambda v=v, m=m: v == "INDETERMINATE" and "answered_an_hour_ago" not in m
              and not m["reason"].startswith("pending"))
    for name, env in (("its own FAIL", auditor(token="FAIL", rc=1)),
                      ("its own INDETERMINATE", auditor(token="INDETERMINATE", rc=3)),
                      ("a module the venv lacks", stub(sixty.AUDITOR_ENV, "", 1, "No module named algovault_bot.check_read")),
                      ("no such binary", {sixty.AUDITOR_ENV: "/nonexistent/python"}),
                      ("a count where a boolean belongs", auditor(row="3")),
                      ("an extra line", auditor(extra=("n_A=5",))),
                      ("another bound echoed", stub(sixty.AUDITOR_ENV,
                                                    "mode=first-answer\nb_start=2026-12-20T08:15:04Z\n"
                                                    "t3_deploy_at=2026-12-21T00:00:00Z\ncheck_row_since_t3=true\n"
                                                    "CHECK_READ_VERDICT=PASS\n"))):
        mark = os.path.join(tmp, "journal-%d" % next(serial))
        v, m = read(dict(env, **journal(line(now - 7200), marker=mark)))
        check("INDETERMINATE: the auditor gave %s; the journal is never read" % name,
              lambda v=v, m=m, mark=mark: v == "INDETERMINATE" and "check_row_since_t3" not in m
              and not os.path.exists(mark))

    # ── the anchors ──
    for name, a, at in (("an extra key", json.dumps({"t3_deploy_at": t3, "x": 1}), now),
                        ("another T3", json.dumps({"t3_deploy_at": "2026-12-20T11:47:50Z"}), now),
                        ("a sandbox override", json.dumps({"t3_deploy_at": t3, "_sandbox_overrides": {}}), now),
                        ("anchors that are not an object", json.dumps([t3]), now),
                        ("anchors that are not JSON", "{", now),
                        ("now before T3", anchors, epoch(t3) - 1)):
        amark = os.path.join(tmp, "auditor-%d" % next(serial))
        v, m = read(dict(auditor("true", marker=amark), **journal()), at=at, a=a)
        check("INDETERMINATE: %s; the auditor never runs" % name,
              lambda v=v, amark=amark: v == "INDETERMINATE" and not os.path.exists(amark))
    v, m = read(dict(auditor("true"), **journal()), here=tmp)
    check("INDETERMINATE: no 60-day read beside it to take check_read's contract from",
          lambda: v == "INDETERMINATE" and SIXTY in m["reason"])
    check("never raises on a non-int now", lambda: run("x", anchors, {})[0] == "INDETERMINATE")

    # ── what it prints ──
    check("its metrics hold booleans and words, never a number, in every scenario",
          lambda: not [x for ln in printed if ln.startswith("OWED_READ_METRICS=")
                       for x in numbers(json.loads(ln[len("OWED_READ_METRICS="):]))])
    check("no journal message, chat id or event body reaches what it prints",
          lambda: not [s for s in (str(chat), "chat_id", "BTC", "algovault_bot.check {") if s in "\n".join(printed)])
    reserved = ("read_id", "wave", "not_before", "expires_at", "attempt", "expired", "script", "duration_s",
                "runner_reason")
    check("no metrics use a runner-owned key",
          lambda: not [k for ln in printed if ln.startswith("OWED_READ_METRICS=")
                       for k in json.loads(ln[len("OWED_READ_METRICS="):]) if k in reserved])
    check("emit: exactly the two contract lines, the verdict last; oversize refused, never cut",
          lambda: [ln.split("=", 1)[0] for ln in emit(v, m)] == ["OWED_READ_METRICS", "OWED_READ_VERDICT"]
          and emit("PASS", {"x": "y" * 5000})[1] == "OWED_READ_VERDICT=INDETERMINATE")
    check("a multi-line cause is folded to one bounded line",
          lambda: "\n" not in fold("a\nb" + "c" * 900) and len(fold("x" * 900)) == CAUSE_MAX_CHARS)

    n = len(ran)
    ok = not failures and n >= _SELF_TEST_MIN_CHECKS
    if n < _SELF_TEST_MIN_CHECKS:
        print("  [FAIL] VACUITY: %d check(s) ran, floor is %d" % (n, _SELF_TEST_MIN_CHECKS))
    print("SELF_TEST_VERDICT=%s — %d checks" % ("PASS" if ok else "FAIL", n))
    return 0 if ok else 1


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


if __name__ == "__main__":
    sys.exit(main())
