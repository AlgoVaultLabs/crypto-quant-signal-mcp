#!/usr/bin/env python3
"""owed-read-meter-principal-14d.py — GROWTH-METER-PRINCIPAL-W1 CH3 R3.2 (ARC-CHATGPT-ALLOWANCE T3).

Owner wave: GROWTH-METER-PRINCIPAL-W1. CH3 makes METER_PRINCIPAL=platform the default: a keyless ChatGPT caller on a
trusted address is metered on its own anonymized subject, no longer on the /24 it shares with strangers. This read
judges the 14 whole UTC days [anchors.since, + 14 d) that follow the flip, two legs:

  refusals   openai-family `stepup_gated` events, as a share of ChatGPT calls (those events + the free openai-family
             calls that were served). PASS under 3 %.
  new_users  ChatGPT principals (`oai-subject-v1:`) whose FIRST request_log row lies in the window. PASS from 1.

PASS = both legs; FAIL = either misses (OWED_READ_FAIL pages once; the arc takes it to Mr.1 with the cause, so the
record splits refused and served calls by principal kind: `ip` is a shared address, `platform` a person's own id).

THE INSTRUMENT is the one the before-number was taken with, and nothing else may be compared with it: `stepup_gated`
fires once per tracker per UTC day (license.ts noteStepup; a container restart re-arms it, so trackers and tracker-days
are recorded beside the events), and a served call is a request_log row under stepup-readout.py's FREE predicate with
client_name 'openai'. The predicate is not copied: it comes from that file's own probe of the DEPLOYED app. Over the
charter's dates this read's SQL returns the charter's two counts exactly (vault audit, evidence section 10).

INDETERMINATE (retried hourly until expires_at) when the number would mean nothing:
  - the anchors are not this read's: a retuned bar, a `since` that is not 00:00Z or precedes the floor, an open window;
  - the app cannot be asked, or its step-up wall is not `live`, or a `stepup_would_gate` lies in the window: refusals
    were not all being recorded, and an empty numerator would read as a clean 0 %;
  - METER_PRINCIPAL does not resolve to `platform`, or a refusal in the window was metered without it (a ChatGPT
    principal on an ip bucket, or no principal derived, as under METER_PRINCIPAL=ip): the flip was not live throughout,
    so this is not yet the read of it (move the row by whole days);
  - fewer than 50 ChatGPT calls, served and refused together: the share the bar is written on has no support;
  - the database could not be read on one read-only snapshot, or the snapshot came back short or malformed.

Every statement runs in ONE `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY` transaction as `aoe_readonly`; only
counts leave psql, never a hash. Stdlib only.

    owed-read-meter-principal-14d.py --run --now EPOCH [--sandbox] < anchors.json   (the runner)
    owed-read-meter-principal-14d.py --self-test
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import os
import re
import shlex
import subprocess
import sys
import time

# ── the bar (never retuned by a registry row) ──
WINDOW_DAYS = 14
REFUSED_MAX_PCT = 3                    # strictly under
CALLS_MIN = 50                         # ChatGPT calls, served + refused
BAR = {"window_days": WINDOW_DAYS, "refused_max_pct": REFUSED_MAX_PCT, "calls_min": CALLS_MIN}
ANCHOR_KEYS = ("since",) + tuple(BAR)
SINCE_FLOOR_S = 1_797_379_200          # 2026-12-16T00:00:00Z, the first midnight the flip could have preceded
DAY_S = 86400

FAMILY = "openai"
SUBJECT_DOMAIN = "oai-subject-v1:"     # analytics.ts hashPlatformId: the ChatGPT subject's own hash domain
KINDS = ("key", "oauth", "platform", "ip")      # principal_kind; NULL is `none`, anything newer is `other`
INSTRUMENT = ("openai-family stepup_gated events (one per tracker per UTC day) / (those + free openai-family "
              "request_log calls under stepup-readout.py's FREE predicate), percent")

HERE = os.path.dirname(os.path.abspath(__file__))
READOUT_FILE = os.path.join(HERE, "stepup-readout.py")
RUNNER_FILE = os.path.join(HERE, "owed-read-runner.py")
MODE_JS = ("const c = require('/app/dist/lib/caller-principal.js');"
           "process.stdout.write('METER_PRINCIPAL=' + c.resolveMeterPrincipalMode(process.env));")
MODE_TIMEOUT_S = 30
# The predicate is our own code's output, but it enters a psql script: one line, no statement end, no backslash command.
FREE_RE = re.compile(r"\Alicense_tier = 'free' AND [^;\\\r\n]+\Z")

PSQL_CMD = ("docker exec -i crypto-quant-signal-mcp-postgres-1 psql -X -U aoe_readonly -d signal_performance "
            "-q -tA -F | -v ON_ERROR_STOP=1")
PSQL_TIMEOUT_S = 120
STATEMENT_TIMEOUT = "60s"

EXIT_FOR = {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3}
METRICS_MAX_BYTES = 4096
CAUSE_MAX_CHARS = 200
# One row of non-negative integers each. calls / refused = total, then KINDS, then no kind recorded.
SECTIONS = {"calls": 2 + len(KINDS), "refused": 2 + len(KINDS), "checks": 4, "new_users": 1}


def utc_iso(epoch):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(epoch))


def fold(why):
    return " ".join(str(why).split())[:CAUSE_MAX_CHARS]


# ── anchors ──────────────────────────────────────────────────────────────────────────────────

def resolve_anchors(anchors, now):
    """-> ({"since", "until"}, None) or (None, reason). The bar must be this file's; the window whole UTC days, shut."""
    if not isinstance(anchors, dict):
        return None, "anchors are not a JSON object"
    keys = sorted(k for k in anchors if not str(k).startswith("_"))
    if keys != sorted(ANCHOR_KEYS):
        return None, "anchor keys %s are not %s" % (",".join(keys), ",".join(sorted(ANCHOR_KEYS)))
    for k, want in BAR.items():
        if type(anchors[k]) is not int or anchors[k] != want:
            return None, "the registry's %s %r is not this read's bar %d" % (k, anchors[k], want)
    s = anchors["since"]
    if type(s) is not int or s < SINCE_FLOOR_S or s % DAY_S != 0:
        return None, "since=%r is not a 00:00Z epoch on or after %s" % (s, utc_iso(SINCE_FLOOR_S))
    until = s + WINDOW_DAYS * DAY_S
    if type(now) is not int or now < until:
        return None, "now=%r: the window is open until %s" % (now, utc_iso(until))
    return {"since": s, "until": until}, None


# ── the deployed app's own answers ───────────────────────────────────────────────────────────

def load_sibling(path, name):
    """A file beside this one as a module (the hyphen rules out `import`)."""
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def ask_app():
    """What the RUNNING container resolves: stepup-readout.py's probe (its FREE predicate, the step-up mode, N) and the
    meter's principal mode. Raises when either cannot be asked."""
    readout = load_sibling(READOUT_FILE, "stepup_readout")
    p = readout.run_probe()
    r = subprocess.run(["docker", "exec", readout.APP_CONTAINER, "node", "-e", MODE_JS],
                       capture_output=True, text=True, timeout=MODE_TIMEOUT_S)
    if r.returncode != 0 or not r.stdout.startswith("METER_PRINCIPAL="):
        raise RuntimeError("mode probe rc=%d: %s" % (r.returncode, (r.stderr or r.stdout).strip()[:160]))
    return {"free": p["free"], "stepup_mode": p["mode"], "n": p["n"], "meter_principal": r.stdout.split("=", 1)[1]}


def app_problem(app):
    """Why the app's answers cannot carry this read, or None."""
    if not isinstance(app, dict):
        return "the app could not be asked"
    if not (isinstance(app["free"], str) and FREE_RE.match(app["free"])):
        return "the probe's FREE predicate is not the one-line clause this read embeds"
    if app["stepup_mode"] != "live":
        return "STEPUP_MODE resolves to %r: refusals are not recorded as stepup_gated" % (app["stepup_mode"],)
    if app["meter_principal"] != "platform":
        return "METER_PRINCIPAL resolves to %r: the flip is not live" % (app["meter_principal"],)
    return None


# ── the one-snapshot bundle ──────────────────────────────────────────────────────────────────

def by_kind(col, where):
    """count(*) under `where`, whole and then per principal kind; a kind this file does not name stays in the total."""
    cells = ["%s" % where] + ["%s AND %s = '%s'" % (where, col, k) for k in KINDS] + ["%s AND %s IS NULL" % (where, col)]
    return ", ".join("count(*) FILTER (WHERE %s)" % c for c in cells)


def build_bundle(free, since, until):
    """psql stdin: ONE read-only repeatable-read transaction; each result behind a MARK so a short read is visible.
    Interpolated: the probe's own predicate (FREE_RE) and two validated integers rendered by strftime."""
    lo, hi = (utc_iso(t).replace("Z", ".000Z") for t in (since, until))
    events = ("WITH ev AS (SELECT event_type, meta_json::jsonb->>'principal_kind' AS kind, meta_json::jsonb->>'bucket' "
              "AS bucket, (ts AT TIME ZONE 'UTC')::date AS day FROM funnel_events WHERE event_type IN "
              "('stepup_gated', 'stepup_would_gate') AND meta_json::jsonb->>'client_family' = '%s' "
              "AND ts >= '%s'::timestamptz AND ts < '%s'::timestamptz) " % (FAMILY, lo, hi))
    gated = "event_type = 'stepup_gated'"
    p = ["\\set ON_ERROR_STOP on",
         "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;",
         "SET LOCAL statement_timeout = '%s';" % STATEMENT_TIMEOUT,
         "SELECT 'MARK|ro|' || current_setting('transaction_read_only') || '|' || current_user;",
         "SELECT 'MARK|sec|calls';",
         "SELECT %s FROM request_log WHERE (%s) AND client_name = '%s' "
         "AND \"timestamp\" >= '%s' AND \"timestamp\" < '%s';"
         % (by_kind("principal_kind", "true"), free, FAMILY, lo, hi),
         "SELECT 'MARK|sec|refused';",
         events + "SELECT %s FROM ev;" % by_kind("kind", gated),
         "SELECT 'MARK|sec|checks';",
         # would-gates · refused trackers · refused tracker-days · refusals the platform default did not meter
         events + "SELECT count(*) FILTER (WHERE event_type = 'stepup_would_gate'), count(DISTINCT bucket) FILTER "
         "(WHERE %s), count(DISTINCT (bucket, day)) FILTER (WHERE %s), count(*) FILTER (WHERE %s AND (kind IS NULL "
         "OR kind = 'platform' AND coalesce(bucket, '') NOT LIKE 'free:%s%%')) FROM ev;"
         % (gated, gated, gated, SUBJECT_DOMAIN),
         "SELECT 'MARK|sec|new_users';",
         "SELECT count(*) FROM (SELECT min(\"timestamp\") AS first_ts FROM request_log "
         "WHERE principal_kind = 'platform' AND principal_hash LIKE '%s%%' GROUP BY principal_hash) p "
         "WHERE first_ts >= '%s' AND first_ts < '%s';" % (SUBJECT_DOMAIN, lo, hi),
         "SELECT 'MARK|end';",
         "COMMIT;"]
    return "\n".join(p) + "\n"


def parse_bundle(stdout):
    """-> (bundle dict, None) or (None, reason). Read-only, as aoe_readonly, through MARK|end, and exactly one row of
    non-negative integers per section (so a missing or a repeated section is refused too)."""
    b = {"ro": None, "user": None, "end": False}
    rows = {k: [] for k in SECTIONS}
    sec = None
    for ln in (stdout or "").splitlines():
        if not ln.strip():
            continue
        if ln.startswith("MARK|ro|"):
            parts = ln.split("|")
            b["ro"], b["user"] = parts[2], (parts[3] if len(parts) > 3 else None)
        elif ln.startswith("MARK|sec|"):
            sec = ln.split("|", 2)[2]
            if sec not in SECTIONS:
                return None, "unknown section %r" % sec[:40]
        elif ln == "MARK|end":
            b["end"], sec = True, None
        elif sec in SECTIONS:
            rows[sec].append(ln.split("|"))
        else:
            return None, "unexpected line outside a section: %r" % ln[:80]
    if b["ro"] != "on":
        return None, "the snapshot was not read-only (transaction_read_only=%r)" % b["ro"]
    if b["user"] != "aoe_readonly":
        return None, "the snapshot was not read as aoe_readonly (current_user=%r)" % b["user"]
    if not b["end"]:
        return None, "the bundle ended before MARK|end (short read)"
    for sec, ncols in SECTIONS.items():
        if len(rows[sec]) != 1 or len(rows[sec][0]) != ncols:
            return None, "the %s section is not one row of %d columns" % (sec, ncols)
        cells = rows[sec][0]
        if not all(re.fullmatch(r"[0-9]+", c) for c in cells):
            return None, "the %s section is not non-negative integers: %r" % (sec, "|".join(cells)[:60])
        b[sec] = [int(c) for c in cells]
    for sec in ("calls", "refused"):
        if sum(b[sec][1:]) > b[sec][0]:
            return None, "the %s section's kinds exceed its total" % sec
    return b, None


# ── the read ─────────────────────────────────────────────────────────────────────────────────

def kinds_of(cells):
    """{kind: count} for the non-zero kinds; what no named kind claims is `other`, never dropped."""
    named = dict(zip(KINDS + ("none",), cells[1:]))
    named["other"] = cells[0] - sum(cells[1:])
    return {k: v for k, v in named.items() if v}


def pct_text(part, whole):
    """Percent to two decimals, TRUNCATED, so the printed number is never on the other side of the bar."""
    return "%d.%02d" % divmod(part * 10000 // whole, 100) if whole else "n/a"


def evaluate(anchors, now, app, stdout, err):
    """-> (verdict, metrics). The single derivation: the verdict is a projection of the two legs."""
    a, why = resolve_anchors(anchors, now)
    why = why or err or app_problem(app)
    b = None
    if not why:
        b, why = parse_bundle(stdout)
    if why:
        return "INDETERMINATE", {"reason": fold(why)}
    served, refused, (would_gate, trackers, tracker_days, unflipped) = b["calls"][0], b["refused"][0], b["checks"]
    calls, new = served + refused, b["new_users"][0]
    if would_gate:
        why = "%d stepup_would_gate events in the window: the step-up wall was not live throughout" % would_gate
    elif unflipped:
        why = "%d refusals were not metered by the platform default: the flip was not live throughout" % unflipped
    elif calls < CALLS_MIN:
        why = "%d ChatGPT calls in the window, under %d: the share has no support" % (calls, CALLS_MIN)

    def leg(ok):
        return "INDETERMINATE" if why else ("PASS" if ok else "FAIL")
    by = kinds_of(b["refused"])
    # The runner's page prints a leg's first three scalars by name: by_kind, calls, pct (the cause and the number).
    legs = {"refusals": {"verdict": leg(refused * 100 < REFUSED_MAX_PCT * calls), "calls": calls, "refused": refused,
                         "pct": pct_text(refused, calls), "pct_instrument": INSTRUMENT,
                         "by_kind": ", ".join("%s %d" % (k, by[k]) for k in sorted(by)) or "none refused"},
            "new_users": {"verdict": leg(new > 0), "first_seen": new}}
    m = {"legs": legs, "window": {"since": utc_iso(a["since"]), "until": utc_iso(a["until"])}, "read_at": utc_iso(now),
         "bar": dict(BAR), "served_by_kind": kinds_of(b["calls"]), "refused_by_kind": by,
         "refused_trackers": trackers, "refused_tracker_days": tracker_days,
         "stepup": {"mode": app["stepup_mode"], "n": app["n"]}, "meter_principal": app["meter_principal"]}
    if why:
        m["reason"] = fold(why)
    verdicts = [x["verdict"] for x in legs.values()]
    return ("INDETERMINATE" if why else "PASS" if verdicts == ["PASS", "PASS"] else "FAIL"), m


def run_bundle(sql, cmd=None):
    """-> (stdout, None) or (None, reason). `cmd` is the self-test's seam; the runner path never passes it."""
    argv = shlex.split(PSQL_CMD) if cmd is None else cmd
    try:
        p = subprocess.run(argv, input=sql, capture_output=True, encoding="utf-8", errors="replace",
                           timeout=PSQL_TIMEOUT_S)
    except (OSError, subprocess.SubprocessError) as e:
        return None, "psql could not run: %s: %s" % (type(e).__name__, str(e)[:160])
    if p.returncode != 0:
        return None, "psql rc=%d: %s" % (p.returncode, p.stderr.strip()[:240])
    return p.stdout, None


def run(now, anchors, ask=ask_app, cmd=None):
    """Anchors first, then the app, then the database: a read that cannot be judged stops before the next one."""
    a, why = resolve_anchors(anchors, now)
    if why:
        return evaluate(anchors, now, None, None, None)
    t0 = time.monotonic()
    app = stdout = None
    try:
        app = ask()
        err = app_problem(app)
    except Exception as e:  # noqa: BLE001 — an app that cannot be asked verified nothing
        err = "the app could not be asked: %s: %s" % (type(e).__name__, str(e)[:160])
    if not err:
        stdout, err = run_bundle(build_bundle(app["free"], a["since"], a["until"]), cmd)
    verdict, metrics = evaluate(anchors, now, app, stdout, err)
    metrics["read_s"] = round(time.monotonic() - t0, 2)
    return verdict, metrics


def emit(verdict, metrics):
    """The runner's two contract lines, the verdict last."""
    text = json.dumps(metrics, sort_keys=True, separators=(",", ":"))
    if len(text.encode("utf-8")) > METRICS_MAX_BYTES:  # never reached by construction; refuse rather than truncate
        verdict, text = "INDETERMINATE", json.dumps({"reason": "metrics exceed 4 KiB"}, separators=(",", ":"))
    return ["OWED_READ_METRICS=" + text, "OWED_READ_VERDICT=" + verdict]


def main(argv=None):
    ap = argparse.ArgumentParser(description="owed read: meter-principal-14d")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--run", action="store_true")
    ap.add_argument("--now", type=int)
    ap.add_argument("--sandbox", action="store_true", help="accepted for the runner contract; this read has no override")
    a = ap.parse_args(sys.argv[1:] if argv is None else argv)
    if a.self_test:
        return self_test()
    if not a.run or a.now is None:
        ap.error("the runner invokes --run --now EPOCH with the anchors on stdin")
    try:
        verdict, metrics = run(a.now, json.loads(sys.stdin.read() or "null"))
    except Exception as e:  # noqa: BLE001 — an unexpected fault verified nothing
        verdict, metrics = "INDETERMINATE", {"reason": fold("fault %s: %s" % (type(e).__name__, e))}
    lines = emit(verdict, metrics)
    for ln in lines:
        print(ln)
    return EXIT_FOR[lines[-1].split("=", 1)[1]]


# ── Self-test (hermetic: fixtures are psql's printed bundle; the run path uses stubs) ─────────

_SELF_TEST_MIN_CHECKS = 64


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

    S = 1_797_724_800                          # 2026-12-20T00:00:00Z (a literal: no fixture leans on the constants)
    U = 1_798_934_400                          # 2027-01-03T00:00:00Z, 14 days on
    NOW = U + 3600
    A = {"since": S, "window_days": 14, "refused_max_pct": 3, "calls_min": 50}
    FREE = "license_tier = 'free' AND coalesce(is_bot_internal, false) = false AND (tool_name IN ('t'))"
    APP = {"free": FREE, "stepup_mode": "live", "n": 20, "meter_principal": "platform"}

    def bundle(served=392, refused=8, new=23, would=0, unflipped=0, ro="on", user="aoe_readonly", end=True,
               sections=None):
        sec = sections if sections is not None else [
            ("calls", (served, 0, 0, served, 0, 0)), ("refused", (refused, 0, 0, 0, refused, 0)),
            ("checks", (would, 3, 7, unflipped)), ("new_users", (new,))]
        lines = ["MARK|ro|%s|%s" % (ro, user)]
        for name, row in sec:
            lines += ["MARK|sec|" + name] + (["|".join(str(c) for c in row)] if row is not None else [])
        if end:
            lines.append("MARK|end")
        return "\n".join(lines) + "\n"

    def ev(stdout, err=None, anchors=None, now=NOW, app=None):
        return evaluate(A if anchors is None else anchors, now, APP if app is None else app, stdout, err)

    def word(*a, **k):
        return ev(*a, **k)[0]

    def refused_anchor(reason, now=NOW, **change):
        got = resolve_anchors({k: v for k, v in dict(A, **change).items() if v is not ...}, now)
        return got[0] is None and reason in got[1]

    # ── the contract and the bar ──
    check("contract: 14 days, under 3 %, 50 calls; PASS 0 / FAIL 1 / INDETERMINATE 3",
          lambda: (WINDOW_DAYS, REFUSED_MAX_PCT, CALLS_MIN) == (14, 3, 50)
          and EXIT_FOR == {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3})
    check("anchors equal to the bar give the window [since, since + 14 d)",
          lambda: resolve_anchors(dict(A), NOW) == ({"since": S, "until": U}, None))
    check("the window must be shut: one second before its end is INDETERMINATE, its end resolves",
          lambda: refused_anchor("open until 2027-01-03", now=U - 1) and resolve_anchors(dict(A), U)[1] is None)
    for k in BAR:
        check("a retuned %s is INDETERMINATE" % k, lambda k=k: refused_anchor("bar", **{k: A[k] + 1})
              and refused_anchor("bar", **{k: float(A[k])}))
    check("an extra or a missing anchor key is INDETERMINATE; an underscore key is a comment",
          lambda: refused_anchor("anchor keys", extra=1) and refused_anchor("anchor keys", calls_min=...)
          and resolve_anchors(dict(A, _note="x"), NOW)[1] is None)
    check("since before the floor (2026-12-16T00:00Z) is INDETERMINATE; the floor itself resolves",
          lambda: refused_anchor("2026-12-16T00:00:00Z", since=1_797_379_200 - DAY_S)
          and resolve_anchors(dict(A, since=1_797_379_200), NOW)[1] is None)
    check("since off midnight is INDETERMINATE (the wall event is per UTC day)",
          lambda: refused_anchor("00:00Z", since=S + 3600) and refused_anchor("00:00Z", since=S + 1))
    check("a since that is not an int (string, bool, float) is INDETERMINATE",
          lambda: all(refused_anchor("00:00Z", since=v) for v in (str(S), True, float(S), None)))
    check("anchors that are not an object are INDETERMINATE", lambda: resolve_anchors(None, NOW)[0] is None)

    # ── both verdicts, at and beside each bar ──
    v, m = ev(bundle())
    check("PASS: 8 of 400 calls refused (2.00 %) and 23 new users",
          lambda: v == "PASS" and m["legs"]["refusals"] == {"verdict": "PASS", "calls": 400, "refused": 8, "pct": "2.00",
                                                           "pct_instrument": INSTRUMENT, "by_kind": "ip 8"}
          and m["legs"]["new_users"] == {"verdict": "PASS", "first_seen": 23})
    check("exactly 3 % is FAIL (the bar is strict); the first share under it is PASS",
          lambda: word(bundle(served=97, refused=3)) == "FAIL" and word(bundle(served=98, refused=3)) == "PASS")
    v2, m2 = ev(bundle(served=360, refused=40))
    check("FAIL on refusals alone: 40 of 400 (10.00 %), new_users still PASS",
          lambda: v2 == "FAIL" and m2["legs"]["new_users"]["verdict"] == "PASS"
          and (m2["legs"]["refusals"]["verdict"], m2["legs"]["refusals"]["pct"]) == ("FAIL", "10.00"))
    check("FAIL on new users alone: none first seen in the window; one is enough",
          lambda: word(bundle(new=0)) == "FAIL" and ev(bundle(new=0))[1]["legs"]["refusals"]["verdict"] == "PASS"
          and word(bundle(new=1)) == "PASS")
    check("FAIL on both legs", lambda: word(bundle(served=360, refused=40, new=0)) == "FAIL")
    check("no refusal at all is PASS (0.00 %, none refused)",
          lambda: word(bundle(refused=0)) == "PASS" and ev(bundle(refused=0))[1]["legs"]["refusals"]["pct"] == "0.00"
          and ev(bundle(refused=0))[1]["legs"]["refusals"]["by_kind"] == "none refused")
    check("the printed share never crosses the bar: 299 of 10,000 is 2.99 and PASS, 2,999 of 100,000 is 2.99 and PASS",
          lambda: [(word(bundle(served=n - r, refused=r)), pct_text(r, n)) for r, n in ((299, 10_000), (2_999, 100_000))]
          == [("PASS", "2.99"), ("PASS", "2.99")])

    # ── the floor counts served AND refused calls ──
    check("49 ChatGPT calls is INDETERMINATE, 50 is judged",
          lambda: word(bundle(served=49, refused=0)) == "INDETERMINATE" and word(bundle(served=50, refused=0)) == "PASS")
    check("refused calls count toward the floor: 40 served + 10 refused is judged, and FAILs",
          lambda: word(bundle(served=40, refused=10)) == "FAIL")
    v3, m3 = ev(bundle(served=0, refused=0, new=0))
    check("an empty window is INDETERMINATE, never a 0 % PASS, and the record still carries its counts",
          lambda: v3 == "INDETERMINATE" and "0 ChatGPT calls" in m3["reason"] and m3["legs"]["refusals"]["pct"] == "n/a"
          and [x["verdict"] for x in m3["legs"].values()] == ["INDETERMINATE"] * 2)

    # ── when the number would mean nothing ──
    check("a would-gate event in the window is INDETERMINATE (the wall was not live throughout)",
          lambda: word(bundle(would=1)) == "INDETERMINATE" and "not live throughout" in ev(bundle(would=1))[1]["reason"])
    check("a refusal the platform default did not meter is INDETERMINATE (the flip was not live throughout)",
          lambda: word(bundle(served=360, refused=40, unflipped=1)) == "INDETERMINATE"
          and "platform default" in ev(bundle(unflipped=1))[1]["reason"])
    for mode in ("shadow", "off"):
        check("STEPUP_MODE %s is INDETERMINATE, never a 0 %% PASS" % mode,
              lambda mode=mode: word(bundle(refused=0), app=dict(APP, stepup_mode=mode)) == "INDETERMINATE")
    for mode in ("observe", "ip"):
        check("METER_PRINCIPAL %s is INDETERMINATE" % mode,
              lambda mode=mode: word(bundle(), app=dict(APP, meter_principal=mode)) == "INDETERMINATE")
    for name, free in (("a statement end", FREE + "; SELECT 1"), ("a second line", FREE + "\nSELECT 1"),
                       ("a trailing newline", FREE + "\n"), ("a psql command", FREE + " \\! id"),
                       ("another population", FREE.replace("'free'", "'starter'")), ("no text", None)):
        check("a FREE predicate with %s is refused" % name,
              lambda free=free: app_problem(dict(APP, free=free)) is not None)
    check("the probe's predicate as the app prints it is accepted", lambda: app_problem(dict(APP)) is None)
    check("N travels into the record, never into the verdict",
          lambda: ev(bundle(), app=dict(APP, n=50)) == ("PASS", dict(m, stepup={"mode": "live", "n": 50})))

    # ── the cause on the record ──
    split = bundle(sections=[("calls", (360, 10, 5, 200, 140, 4)), ("refused", (40, 1, 0, 8, 30, 0)),
                             ("checks", (0, 12, 33, 0)), ("new_users", (20,))])
    m4 = ev(split)[1]
    check("the cause: refused and served calls by principal kind, an unnamed kind kept as `other`",
          lambda: m4["refused_by_kind"] == {"key": 1, "platform": 8, "ip": 30, "other": 1}
          and m4["served_by_kind"] == {"key": 10, "oauth": 5, "platform": 200, "ip": 140, "none": 4, "other": 1}
          and m4["legs"]["refusals"]["by_kind"] == "ip 30, key 1, other 1, platform 8"
          and (m4["refused_trackers"], m4["refused_tracker_days"]) == (12, 33))

    # ── the bundle ──
    sql = build_bundle(FREE, S, U)
    check("the bundle is ONE repeatable-read read-only transaction with every MARK and no write verb",
          lambda: sql.count("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;") == 1
          and all("SELECT 'MARK|sec|%s';" % s in sql for s in SECTIONS) and "MARK|ro|" in sql and "MARK|end" in sql
          and not re.search(r"\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE|TRUNCATE|GRANT)\b", sql))
    check("calls: the probe's FREE rows of client_name openai, [since, until) in request_log's ISO text form",
          lambda: "FROM request_log WHERE (" + FREE + ") AND client_name = 'openai' AND \"timestamp\" >= "
          "'2026-12-20T00:00:00.000Z' AND \"timestamp\" < '2027-01-03T00:00:00.000Z';" in sql)
    check("refused: the openai family's stepup_gated, the same bounds as timestamptz",
          lambda: sql.count("meta_json::jsonb->>'client_family' = 'openai' AND ts >= '2026-12-20T00:00:00.000Z'"
                            "::timestamptz AND ts < '2027-01-03T00:00:00.000Z'::timestamptz") == 2
          and "count(*) FILTER (WHERE event_type = 'stepup_gated')," in sql)
    check("a refusal counts as unflipped when no principal was derived, or a ChatGPT one is not on its subject bucket",
          lambda: "(kind IS NULL OR kind = 'platform' AND coalesce(bucket, '') NOT LIKE 'free:oai-subject-v1:%')" in sql)
    check("new users: first row of a ChatGPT-domain principal over the WHOLE history, then the window",
          lambda: "SELECT count(*) FROM (SELECT min(\"timestamp\") AS first_ts FROM request_log "
          "WHERE principal_kind = 'platform' AND principal_hash LIKE 'oai-subject-v1:%' GROUP BY principal_hash) p "
          "WHERE first_ts >= '2026-12-20T00:00:00.000Z' AND first_ts < '2027-01-03T00:00:00.000Z';" in sql)
    for name, out in (("a snapshot that was not read-only", bundle(ro="off")),
                      ("a snapshot read as another role", bundle(user="postgres")),
                      ("a short read (no MARK|end)", bundle(end=False)), ("no output", ""),
                      ("a missing section", bundle(sections=[("calls", (400, 0, 0, 400, 0, 0))])),
                      ("a section with no row", bundle().replace("MARK|sec|new_users\n23\n", "MARK|sec|new_users\n")),
                      ("a section with two rows", bundle().replace("\n23\n", "\n23\n23\n")),
                      ("a section with a missing column", bundle().replace("0|3|7|0", "0|3|7")),
                      ("a non-integer cell", bundle(new="x")), ("a negative cell", bundle(new=-1)),
                      ("a non-ASCII digit", bundle(new="²")),
                      ("kinds above their total", bundle().replace("392|0|0|392|0|0", "392|0|0|393|0|0")),
                      ("a line outside a section", bundle().replace("MARK|sec|calls", "stray\nMARK|sec|calls"))):
        check("INDETERMINATE on " + name, lambda out=out: word(out) == "INDETERMINATE")

    # ── the run path and the runner's contract ──
    def echo(text, rc=0, err=""):
        return [sys.executable, "-c", "import sys; sys.stdin.read(); sys.stdout.write(%r); sys.stderr.write(%r); "
                "sys.exit(%d)" % (text, err, rc)]
    check("run(): PASS and FAIL come back through the command (stubbed app and psql)",
          lambda: [run(NOW, dict(A), ask=lambda: dict(APP), cmd=echo(bundle(served=s, refused=r)))[0]
                   for s, r in ((392, 8), (360, 40))] == ["PASS", "FAIL"])
    check("run(): a failing psql is INDETERMINATE with its cause",
          lambda: run(NOW, dict(A), ask=lambda: dict(APP), cmd=echo("", 2, "boom"))[1]["reason"] == "psql rc=2: boom")
    check("run(): an app that cannot be asked is INDETERMINATE and the database is never read",
          lambda: "could not be asked: RuntimeError: gone" in run(
              NOW, dict(A), ask=lambda: (_ for _ in ()).throw(RuntimeError("gone")), cmd=["/nonexistent"])[1]["reason"])
    check("run(): a mode that is not live never reaches the database",
          lambda: "METER_PRINCIPAL" in run(NOW, dict(A), ask=lambda: dict(APP, meter_principal="observe"),
                                           cmd=["/nonexistent"])[1]["reason"])
    asked = []
    check("run(): anchors that are not the bar never reach the app",
          lambda: run(NOW, dict(A, calls_min=1), ask=lambda: asked.append(1))[0] == "INDETERMINATE" and not asked)
    check("emit: one METRICS line, the verdict last, oversize refused",
          lambda: [x.split("=", 1)[0] for x in emit(v, m)] == ["OWED_READ_METRICS", "OWED_READ_VERDICT"]
          and emit(v, m)[1] == "OWED_READ_VERDICT=PASS" and emit("PASS", {"x": "y" * 5000})[1].endswith("INDETERMINATE"))

    # ── the artifacts the stubs replace: the real files beside this one ──
    readout, runner = load_sibling(READOUT_FILE, "stepup_readout"), load_sibling(RUNNER_FILE, "owed_read_runner")
    check("stepup-readout.py beside this file still hands over free, mode and n, and names the app container",
          lambda: callable(readout.run_probe) and {"free", "mode", "n"} <= set(readout.PROBE_KEYS)
          and "const FREE = \"license_tier = 'free' AND " in readout.PROBE_JS and "free: FREE" in readout.PROBE_JS
          and bool(readout.APP_CONTAINER))
    check("the psql identity is the readout's: its container, role and database",
          lambda: shlex.split(PSQL_CMD)[:4] == ["docker", "exec", "-i", readout.PG_CONTAINER]
          and "-U %s -d %s" % (readout.PG_ROLE, readout.PG_DB) in PSQL_CMD and readout.PG_ROLE == "aoe_readonly")
    check("the runner's own parser takes every outcome (4 KiB, no runner-owned key)",
          lambda: [runner.parse_read_output("\n".join(emit(*x)))[::2]
                   for x in ((v, m), (v2, m2), (v3, m3), ("FAIL", m4))]
          == [("PASS", None), ("FAIL", None), ("INDETERMINATE", None), ("FAIL", None)])
    check("a FAIL's page names the cause and the number",
          lambda: runner.legs_brief(m4) == "legs: new_users PASS first_seen=20 · refusals FAIL "
          "by_kind=ip 30, key 1, other 1, platform 8 calls=400 pct=10.00")

    print("self-test: %d checks, %d failed" % (len(ran), len(failures)))
    if len(ran) < _SELF_TEST_MIN_CHECKS:
        print("self-test: FAIL — only %d checks ran (floor %d)" % (len(ran), _SELF_TEST_MIN_CHECKS))
        failures.append("floor")
    if failures:
        print("SELF_TEST_VERDICT=FAIL — %d of %d checks failed" % (len(failures), len(ran)))
        return 1
    print("SELF_TEST_VERDICT=PASS — %d checks green" % len(ran))
    return 0


if __name__ == "__main__":
    sys.exit(main())
