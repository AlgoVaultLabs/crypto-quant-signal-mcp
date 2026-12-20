#!/usr/bin/env python3
"""owed-read-tg-check-60d.py — TG-CHECK-READ-W1 CH2 (arc ARC-TG-CHECK, T4). The pre-registered 60-day /check read.

After /check shipped to the Telegram bot (T3), do new private chats block the bot within their first 7 days more often
than the chats that started between T2 live and T3 live? The question, its clocks, arms, measures and decision rule are
pre-registered in the private vault (`audits/TG-CHECK-60D-preregistration.md`, its sha256 pinned below). This file
implements them and never retunes them. owed-read-runner.py runs it once READ_AT has passed, and it prints

    OWED_READ_METRICS=<json object, <= 4 KiB>
    OWED_READ_VERDICT=PASS|FAIL|INDETERMINATE

── THE RULE (prereg §6, a fixed order: the first that holds decides) ──
  1 UNREADABLE        INDETERMINATE  the anchors are not the pre-registration's (its sha256 included), or the bot
                                     record or Stripe could not be read, as the auditors define it
  2 INSTRUMENT_DARK   INDETERMINATE  (a) no reported block from any private chat in [B_START, READ_AT), or (b) block_audit
                                     since B_START reports detected_new >= 3 with detected_new_with_moment = 0
  3 NOT_IDENTIFIABLE  INDETERMINATE  n_B < 30 or n_A < 30, counted before any M1 is computed
  4 FLAG              FAIL           100 x (k_A/n_A - k_B/n_B) >= +10, exactly (fractions, nothing rounded first). The
                                     runner pages once; the page shows the delta with n per arm
  5 PASS              PASS           otherwise; carries interval_excludes_+10 = (Newcombe upper bound < +10 points)
  Every attempt whose auditor report parsed carries n per arm and the pre-registration's "Always reported" list. That
  includes UNREADABLE because only Stripe could not be read, with `m3: {"state": "UNREAD"}` and nothing decided. An
  attempt that failed before the auditor's report parsed carries no figure. The verdict is the FIRST attempt whose
  state is a §6 verdict (INSTRUMENT_DARK, NOT_IDENTIFIABLE, FLAG or PASS): the runner retries every INDETERMINATE, and
  each later attempt is a re-read, disclosed, never the verdict (prereg §8 D3).

NOTHING BEFORE READ_AT. A run whose --now OR whose own clock is before READ_AT prints `OWED_READ_NOTE reason=not_due`
and INDETERMINATE (exit 3) having run no auditor and asked Stripe nothing. The clock is read too, so a sandbox run's
--now cannot pull the read forward. `--instrument-check` is the only mode for production data before READ_AT, and it
prints booleans.

THE AUDITOR is the bot's own read-only counter, `python -B -m algovault_bot.check_read`, run as the bot's user from its
venv, as owed-read-tg-block-moment-first.py runs block_audit. It prints counts or booleans, never a chat.
TG_CHECK_AUDITOR replaces the whole command (a test seam); the metrics say whether it was replaced.

M3 (Stripe-confirmed checkouts carrying /check's tag) goes through owed-read-prepaid-first-120d.py's own classifier,
imported from beside this file and narrowed to utm_source tg_bot AND utm_campaign tg_check. Its key, its GETs and its
pagination are that file's; the key never leaves this process. Stdlib only.

    owed-read-tg-check-60d.py --run --now EPOCH [--sandbox] < anchors.json   (the runner)
    owed-read-tg-check-60d.py --instrument-check                            (booleans; safe before READ_AT)
    owed-read-tg-check-60d.py --self-test
"""
from __future__ import annotations

import sys

sys.dont_write_bytecode = True        # it imports a read from beside itself: nothing is cached next to an installed read

import argparse  # noqa: E402
import importlib.util  # noqa: E402
import json  # noqa: E402
import math  # noqa: E402
import os  # noqa: E402
import re  # noqa: E402
import shlex  # noqa: E402
import subprocess  # noqa: E402
import time  # noqa: E402
from datetime import datetime, timezone  # noqa: E402
from fractions import Fraction  # noqa: E402

WAVE = "TG-CHECK-READ-W1"
READ_ID = "tg-check-60d"
SCRIPT = "owed-read-tg-check-60d.py"

# ── the pre-registration's clocks (§0), as written ──
B_START = "2026-12-20T08:15:04Z"
T3_DEPLOY_AT = "2026-12-20T11:47:49Z"
A_END = "2027-02-11T11:47:49Z"          # T3_DEPLOY_AT + 53 d, inclusive
M3_END = "2027-02-17T11:47:49Z"         # T3_DEPLOY_AT + 59 d, exclusive
READ_AT = "2027-02-18T11:47:49Z"        # T3_DEPLOY_AT + 60 d
EXPIRES_AT = "2027-02-25T11:47:49Z"     # READ_AT + 7 d
# §1: the file's sha256 with its `T3_DEPLOY_AT:` line reading PENDING. The vault is not on signal-1, so this read cannot
# recompute it: it refuses a row that names another, and the lead checks the vault file against it (prereg §8 D1).
PREREG_SHA256 = "b4833d1e4033bcd702926cfc1fd2306d5fb528fa16ae49970f424cfd9ae49189"
# ── its rules (§4-§6) ──
FLOOR_PER_ARM = 30
FLAG_POINTS = 10
DARK_DETECTED_NEW_MIN = 3
CAMPAIGN = "tg_check"
M3_LABEL = "Stripe-confirmed checkouts carrying /check's tag"
WILSON_Z = 1.959963984540054            # the two-sided 95 % normal quantile
GARWOOD_ALPHA = 0.05
# What the registry row's anchors hold, exactly. The registry is inert data that arrives by declaration-sync: a row can
# SELECT this read, never retune it, and no sandbox may move it.
ANCHORS = {"b_start": B_START, "t3_deploy_at": T3_DEPLOY_AT, "a_end": A_END, "m3_end": M3_END, "read_at": READ_AT,
           "prereg_sha256": PREREG_SHA256}
ISO_Z = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")

AUDITOR_ENV = "TG_CHECK_AUDITOR"
# The runner is root; the bot's venv and package are writable by the bot's user, so the auditor runs AS that user,
# never as root (runuser by absolute path: root's cron PATH is /usr/bin:/bin). As that user check_read's own privilege
# drop is a no-op and state.db (660, its owner) opens read-only.
AUDITOR_DEFAULT = ("/usr/sbin/runuser -u algovault-bot -- "
                   "/opt/algovault-bot/.venv/bin/python -B -m algovault_bot.check_read")
AUDITOR_TIMEOUT_S = 60
AUDITOR_TOKEN = "CHECK_READ_VERDICT="
AUDITOR_REASON = "CHECK_READ_REASON="
# What check_read prints, in order (pinned on both sides: the bot's tests/test_check_read.py and this file).
ECHO_KEYS = ("mode", "b_start", "t3_deploy_at")
AUDITOR_KEYS = {
    "read": ECHO_KEYS + (
        "n_B", "k_B", "n_A", "k_A", "n_B_clean", "k_B_clean", "m2_k_A",
        "check_rows_since_t3", "check_rows_before_t3", "blocked_private_in_read_span",
        "detected_new", "detected_new_with_moment", "max_day_n_B", "max_day_n_A",
        "created_at_unparsed", "blocked_event_at_unparsed", "check_fired_at_unparsed"),
    "instrument": ECHO_KEYS + ("store_readable", "table_subscribers", "table_chat_member_events", "table_alerts_fired",
                               "columns_present", "t3_at_or_after_b_start"),
    "first-answer": ECHO_KEYS + ("check_row_since_t3",),
}
COUNT_RE = re.compile(r"^(0|[1-9][0-9]*)$")

# The bot deploys in [B_START, A_END] (reported only). host-deploy.sh keeps no history file; its per-entry backups
# `<entry>.bak.PROVENANCE-<UTC stamp>` persist and are stamped at the deploy's START, so the span opens 300 s early
# (B_START's own deploy began 20 s before its deploy_at). The lead lists the deploys from the vault ledger (prereg §8 D2).
BOT_ROOT = "/opt/algovault-bot"
PROVENANCE_RE = re.compile(r"\.bak\.PROVENANCE-(\d{8}T\d{6}Z)$")
DEPLOY_SLACK_S = 300

PREPAID = "owed-read-prepaid-first-120d.py"
RUNNER = "owed-read-runner.py"
REGISTRY = "owed-reads.json"

STATES = ("UNREADABLE", "INSTRUMENT_DARK", "NOT_IDENTIFIABLE", "FLAG", "PASS")
VERDICT_OF = {"UNREADABLE": "INDETERMINATE", "INSTRUMENT_DARK": "INDETERMINATE", "NOT_IDENTIFIABLE": "INDETERMINATE",
              "FLAG": "FAIL", "PASS": "PASS"}
INSTRUMENT_CHECKS = ("anchors_intact", "t3_utc_second_at_or_after_b_start", "auditor_importable",
                     "store_readable_as_bot", "stripe_readable")
NOT_DUE_NOTE = "OWED_READ_NOTE reason=not_due read_at=%s nothing computed" % READ_AT
EXIT_FOR = {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3}
METRICS_MAX_BYTES = 4096
CAUSE_MAX_CHARS = 200
HERE = os.path.dirname(os.path.abspath(__file__))


class Unread(Exception):
    """Something this read needs could not be seen: INDETERMINATE. The message is printed, so it is always our own
    words and key names: never a figure, a chat, or anything of the Stripe key."""


class Refuted(Exception):
    """A check that ran and read false. To the 60-day read it is UNREADABLE like any other; --instrument-check reports
    it as FAIL."""


class AuditorRefused(Refuted):
    """The auditor ran and said FAIL: its store lacks a table or column the pre-registration's SQL reads."""


class NotImportable(Refuted):
    """The bot's venv has no `algovault_bot.check_read`."""


class AuditorUnread(Unread):
    """The auditor ran and could not read its store (its own INDETERMINATE, or any other non-zero exit)."""


def fold(text):
    return " ".join(str(text).split())[:CAUSE_MAX_CHARS]


def epoch(iso):
    return int(datetime.strptime(iso, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp())


def utc_iso(at):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(at))


def load_beside(filename, module_name):
    """Another file of this directory, as a module, or Unread."""
    try:
        spec = importlib.util.spec_from_file_location(module_name, os.path.join(HERE, filename))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    except Exception as e:  # noqa: BLE001 — a file that does not load is one this read could not see
        raise Unread("%s beside this read could not be loaded: %s" % (filename, type(e).__name__)) from None
    return module


_LOADED = {}


def load_prepaid():
    """One module per process: a second load would carry its own `Unread`, which the first one's `except` misses."""
    if PREPAID not in _LOADED:
        _LOADED[PREPAID] = load_beside(PREPAID, "owed_read_prepaid_first_120d")
    return _LOADED[PREPAID]


# ── the anchors ──────────────────────────────────────────────────────────────────────────────

def check_anchors(anchors):
    """The registry row's anchors are exactly ANCHORS, or Unread (UNREADABLE: the sha256 included)."""
    if not isinstance(anchors, dict):
        raise Unread("the anchors are not a JSON object")
    if anchors != ANCHORS:
        differs = sorted(k for k in set(anchors) | set(ANCHORS) if anchors.get(k) != ANCHORS.get(k))
        raise Unread("the registry's anchors differ from the pre-registration on %s" % ",".join(map(str, differs)))


# ── the auditor ──────────────────────────────────────────────────────────────────────────────

def auditor_argv(mode, env=None):
    """-> (argv, replaced). The mode and the one bound go on argv; the auditor echoes both back."""
    env = os.environ if env is None else env
    raw = env.get(AUDITOR_ENV)
    replaced = bool(raw and raw.strip())
    return (shlex.split(raw if replaced else AUDITOR_DEFAULT)
            + ["--mode", mode, "--t3-deploy-at", T3_DEPLOY_AT]), replaced


def run_auditor(argv, timeout=AUDITOR_TIMEOUT_S):
    """-> the stdout of a run that exited 0. Its own FAIL (a table or column missing) and a module the bot's venv does
    not have are Refuted; anything else that is not exit 0 is Unread."""
    try:
        p = subprocess.run(argv, capture_output=True, encoding="utf-8", errors="replace", timeout=timeout,
                           env=dict(os.environ, PYTHONDONTWRITEBYTECODE="1"))
    except subprocess.TimeoutExpired:
        raise Unread("the auditor exceeded %ds" % timeout) from None
    except (OSError, subprocess.SubprocessError) as e:
        raise Unread("the auditor could not run: %s" % type(e).__name__) from None
    if p.returncode == 0:
        return p.stdout
    lines = [ln.strip() for ln in p.stdout.splitlines() if ln.strip()]
    said = [ln for ln in lines if ln.startswith(AUDITOR_TOKEN)]
    why = [fold(ln[len(AUDITOR_REASON):]) for ln in lines if ln.startswith(AUDITOR_REASON)][:1]
    if said == [AUDITOR_TOKEN + "FAIL"] and p.returncode == 1:
        raise AuditorRefused("the auditor said FAIL: %s" % (why[0] if why else "no reason"))
    if not said and "No module named" in p.stderr and "algovault_bot" in p.stderr:
        raise NotImportable("the auditor is not importable from the bot's venv")
    raise AuditorUnread("the auditor exited %d%s" % (p.returncode, (": " + why[0]) if why else ""))


def parse_auditor(stdout, mode):
    """-> the auditor's values for `mode`: ints (read) or bools. Its token is its last line and says PASS; the keys are
    exactly the pinned ones in order; the mode and bounds it echoes are the ones asked for. No value is ever quoted."""
    lines = [ln.strip() for ln in (stdout or "").splitlines() if ln.strip()]
    tokens = [ln for ln in lines if ln.startswith(AUDITOR_TOKEN)]
    if len(tokens) != 1:
        raise Unread("the auditor printed %d %s line(s), expected 1" % (len(tokens), AUDITOR_TOKEN))
    if lines[-1] != tokens[0]:
        raise Unread("the auditor's token is not its last line")
    if tokens[0] != AUDITOR_TOKEN + "PASS":
        raise Unread("the auditor exited 0 without PASS")
    pairs = [ln.split("=", 1) for ln in lines[:-1]]
    if any(len(p) != 2 for p in pairs) or tuple(p[0] for p in pairs) != AUDITOR_KEYS[mode]:
        raise Unread("the auditor's %s keys are not the pinned ones" % mode)
    got = dict(pairs)
    if (got["mode"], got["b_start"], got["t3_deploy_at"]) != (mode, B_START, T3_DEPLOY_AT):
        raise Unread("the auditor echoed another mode or bound than this read asked for")
    values = {}
    for key in AUDITOR_KEYS[mode][len(ECHO_KEYS):]:
        if mode == "read":
            if not COUNT_RE.match(got[key]):
                raise Unread("the auditor's %s is not a count" % key)
            values[key] = int(got[key])
        else:
            if got[key] not in ("true", "false"):
                raise Unread("the auditor's %s is not a boolean" % key)
            values[key] = got[key] == "true"
    if mode == "read":
        for part, whole in (("k_A", "n_A"), ("k_B", "n_B"), ("n_B_clean", "n_B"), ("k_B_clean", "n_B_clean"),
                            ("m2_k_A", "n_A"), ("max_day_n_A", "n_A"), ("max_day_n_B", "n_B"),
                            ("detected_new_with_moment", "detected_new")):
            if values[part] > values[whole]:
                raise Unread("the auditor's %s exceeds its %s" % (part, whole))
    return values


# ── the intervals (stdlib only; each is tested against published worked values) ───────────────

def wilson(k, n, z=WILSON_Z):
    """Wilson score interval for k of n, or None when n = 0."""
    if n == 0:
        return None
    p, z2 = k / n, z * z
    denom = 1 + z2 / n
    center = (p + z2 / (2 * n)) / denom
    half = z * math.sqrt(p * (1 - p) / n + z2 / (4 * n * n)) / denom
    return (0.0 if k == 0 else center - half, 1.0 if k == n else center + half)


def newcombe(k1, n1, k2, n2):
    """Newcombe's hybrid score interval (method 10) for p1 - p2, or None when an arm is empty."""
    if n1 == 0 or n2 == 0:
        return None
    p1, p2 = k1 / n1, k2 / n2
    (l1, u1), (l2, u2) = wilson(k1, n1), wilson(k2, n2)
    d = p1 - p2
    return (d - math.sqrt((p1 - l1) ** 2 + (u2 - p2) ** 2), d + math.sqrt((u1 - p1) ** 2 + (p2 - l2) ** 2))


def poisson_cdf(k, lam):
    if lam <= 0:
        return 1.0
    return min(1.0, sum(math.exp(i * math.log(lam) - lam - math.lgamma(i + 1)) for i in range(k + 1)))


def garwood(k, alpha=GARWOOD_ALPHA):
    """Exact (Garwood) Poisson interval for a count k, by bisection on the Poisson CDF."""
    tail, top = alpha / 2, 2.0 * k + 50.0
    lo, hi = 0.0, top                    # upper: P(X <= k; lam) = tail, decreasing in lam
    for _ in range(200):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if poisson_cdf(k, mid) > tail else (lo, mid)
    upper = (lo + hi) / 2
    if k == 0:
        return 0.0, upper
    lo, hi = 0.0, top                    # lower: P(X >= k; lam) = tail, increasing in lam
    for _ in range(200):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if 1 - poisson_cdf(k - 1, mid) < tail else (lo, mid)
    return (lo + hi) / 2, upper


# ── the decision: the single derivation, prereg §6 rules 2-5 (rule 1 is everything that raised before) ──

def decide(c):
    """-> (state, the dark branches). Compared at full precision: fractions, nothing rounded."""
    dark = [branch for branch, hit in (
        ("a", c["blocked_private_in_read_span"] == 0),
        ("b", c["detected_new"] >= DARK_DETECTED_NEW_MIN and c["detected_new_with_moment"] == 0)) if hit]
    if dark:
        return "INSTRUMENT_DARK", dark
    if c["n_B"] < FLOOR_PER_ARM or c["n_A"] < FLOOR_PER_ARM:
        return "NOT_IDENTIFIABLE", []
    if 100 * (Fraction(c["k_A"], c["n_A"]) - Fraction(c["k_B"], c["n_B"])) >= FLAG_POINTS:
        return "FLAG", []
    return "PASS", []


# ── M3: Stripe, through prepaid-first-120d's classifier ──────────────────────────────────────

def m3_place(pp, sub, from_session):
    """-> (counted | ended_within_24h | before_t3, its date) or None. prepaid-first-120d's `classify`, narrowed: the
    campaign is /check's, and its surface is Telegram (utm_source tg_bot)."""
    if dict(from_session, **pp.field(sub, "metadata", dict)).get("utm_campaign") != CAMPAIGN:
        return None
    early = pp.classify(sub, from_session, 0, epoch(T3_DEPLOY_AT))
    if early is not None:
        return ("before_t3", early[1]["date"]) if early[1]["surface"] == "telegram" else None
    placed = pp.classify(sub, from_session, epoch(T3_DEPLOY_AT), epoch(M3_END))
    if placed is None or placed[1]["surface"] != "telegram":
        return None
    return ("counted" if placed[0] == "paid" else "ended_within_24h"), placed[1]["date"]


def read_m3(pp, key_of, handlers=()):
    """One pass over every subscription created before M3_END (all time: `tg_check_before_t3` has no lower bound).
    -> {counted: [dates], ended_within_24h: [dates], before_t3: n}. Anything unread raises Unread."""
    try:
        get = pp.stripe_getter(key_of(), *handlers)
        found = {"counted": [], "ended_within_24h": [], "before_t3": 0}
        for sub in pp.every_row(get, pp.SUBSCRIPTIONS, {"status": "all", "created[lt]": epoch(M3_END)}):
            place = m3_place(pp, sub, pp.missing_copy(get, sub))
            if place and place[0] == "before_t3":
                found["before_t3"] += 1
            elif place:
                found[place[0]].append(place[1])
        return found
    except pp.Unread as e:
        raise Unread("M3: %s" % fold(e)) from None


def stripe_probe(pp, key_of, handlers=()):
    """Stripe readable, reading nothing: ONE GET of subscriptions created before 1970, which must be an empty list. A
    key that cannot be had is Refuted; a GET that fails is Unread."""
    try:
        key = key_of()
    except pp.Unread as e:
        raise Refuted("Stripe key: %s" % fold(e)) from None
    try:
        page = pp.stripe_getter(key, *handlers)(pp.SUBSCRIPTIONS, {"limit": 1, "created[lt]": 1})
        rows, more = pp.field(page, "data", list), pp.field(page, "has_more", bool)
    except pp.Unread as e:
        raise Unread("Stripe probe: %s" % fold(e)) from None
    if rows or more:
        raise Refuted("Stripe answered rows to a probe that asks for none")


# ── the host's deploy record (reported only, prereg §8 D2) ───────────────────────────────────

def bot_deploys(listdir=os.listdir, root=BOT_ROOT):
    try:
        names = listdir(root)
    except OSError as e:
        return {"stamps": None, "reason": "%s was not listed: %s" % (root, type(e).__name__)}
    lo, hi = epoch(B_START) - DEPLOY_SLACK_S, epoch(A_END)
    stamps = set()
    for name in names:
        m = PROVENANCE_RE.search(name)
        if not m:
            continue
        try:
            at = int(datetime.strptime(m.group(1), "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc).timestamp())
        except ValueError:
            continue
        if lo <= at <= hi:
            stamps.add(utc_iso(at))
    return {"stamps": sorted(stamps), "source": "host-deploy.sh backup stamps (deploy start)"}


# ── the report ───────────────────────────────────────────────────────────────────────────────

def share(k, n):
    w = wilson(k, n)
    return {"k": k, "n": n, "p": None if w is None else round(k / n, 4),
            "wilson": None if w is None else [round(w[0], 4), round(w[1], 4)]}


def day_share(n_day, n):
    return {"n_day": n_day, "n": n, "share": round(n_day / n, 4) if n else None}


def report_m3(m3, n_a):
    """M3's part of the report; `m3` None is a Stripe leg that could not be read (review 1 F2)."""
    if m3 is None:
        return {"state": "UNREAD"}
    g = garwood(len(m3["counted"]))
    return {"state": "READ", "label": M3_LABEL, "count": len(m3["counted"]), "garwood": [round(g[0], 3), round(g[1], 3)],
            "ended_within_24h": len(m3["ended_within_24h"]), "tg_check_before_t3": m3["before_t3"],
            "floor_met": n_a >= FLOOR_PER_ARM, "dates": sorted(m3["counted"]),
            "ended_within_24h_dates": sorted(m3["ended_within_24h"])}


def report(state, dark, c, m3, deploys):
    """Prereg §6 "Always reported", whatever the verdict, with n per arm beside every share. With M3 unread the
    state is UNREADABLE and the bot's half is still reported."""
    n_a, k_a, n_b, k_b = c["n_A"], c["k_A"], c["n_B"], c["k_B"]
    exact = 100 * (Fraction(k_a, n_a) - Fraction(k_b, n_b)) if n_a and n_b else None
    nc = newcombe(k_a, n_a, k_b, n_b)
    m = {
        "state": state, "n_A": n_a, "n_B": n_b, "k_A": k_a, "k_B": k_b,
        "m1_A": share(k_a, n_a), "m1_B": share(k_b, n_b),
        "delta": None if exact is None else {"points": round(float(exact), 4), "exact": str(exact),
                                             "newcombe_points": [round(100 * nc[0], 4), round(100 * nc[1], 4)]},
        "m1_B_clean": share(c["k_B_clean"], c["n_B_clean"]),
        "m2": ({"state": "M2_DARK", "n": n_a} if c["check_rows_since_t3"] == 0
               else dict(share(c["m2_k_A"], n_a), state="READ")),
        "check_rows_before_t3": c["check_rows_before_t3"],
        "m3": report_m3(m3, n_a),
        "detected_new": c["detected_new"], "detected_new_with_moment": c["detected_new_with_moment"],
        "blocked_private_in_read_span": c["blocked_private_in_read_span"],
        "max_day_share_A": day_share(c["max_day_n_A"], n_a), "max_day_share_B": day_share(c["max_day_n_B"], n_b),
        "unparsed": {"created_at": c["created_at_unparsed"], "blocked_event_at": c["blocked_event_at_unparsed"],
                     "check_fired_at": c["check_fired_at_unparsed"]},
        "bot_deploys": deploys,
        # The runner's page prints each leg's verdict and its first three int/str values, keys sorted: these three.
        "legs": {"m1": {"verdict": state, "delta_points": "undefined" if exact is None else "%.4f" % float(exact),
                        "n_A": n_a, "n_B": n_b}},
        "verdict_rule": "the verdict is the first attempt whose state is INSTRUMENT_DARK, NOT_IDENTIFIABLE, FLAG or "
                        "PASS; later attempts are re-reads (D3)",
    }
    if dark:
        m["dark"] = dark
    if state == "PASS":
        m["interval_excludes_+10"] = 100 * nc[1] < FLAG_POINTS
        m["record_says"] = ("no rise of 10 points" if m["interval_excludes_+10"]
                            else "below the FLAG line, not ruled out")
    elif state == "FLAG":
        m["record_says"] = "attributable to the T3 window, not proven caused by /check"
    return m


def fit(metrics):
    """<= METRICS_MAX_BYTES: list fewer dated rows, one at a time off the longest list, and count those not listed.
    Every count stays whole."""
    lists = (("bot_deploys", "stamps"), ("m3", "dates"), ("m3", "ended_within_24h_dates"))
    metrics = json.loads(json.dumps(metrics))
    while len(metrics_json(metrics)) > METRICS_MAX_BYTES:
        held = [(len(metrics[a][b]), a, b) for a, b in lists if isinstance(metrics[a].get(b), list) and metrics[a][b]]
        if not held:
            break
        _, a, b = max(held)
        metrics[a][b].pop()
        metrics[a][b + "_not_listed"] = metrics[a].get(b + "_not_listed", 0) + 1
    return metrics


def metrics_json(metrics):
    return json.dumps(metrics, sort_keys=True, separators=(",", ":"))


# ── the run ──────────────────────────────────────────────────────────────────────────────────

def run(now, anchors_json, sandbox=False, env=None, clock=time.time, key_of=None, handlers=(), listdir=os.listdir):
    """-> (verdict, metrics, the note lines printed before them). Never raises. `clock`, `key_of`, `handlers` and
    `listdir` are the self-test's seams; the CLI passes none of them."""
    metrics = {"owner_wave": WAVE, "read_at": READ_AT, "sandbox": bool(sandbox)}
    try:
        if type(now) is not int:
            raise Unread("now is not an epoch in whole seconds")
        if now < epoch(READ_AT) or clock() < epoch(READ_AT):
            return "INDETERMINATE", dict(metrics, state="NOT_DUE", reason="not_due"), [NOT_DUE_NOTE]
        metrics["now"] = utc_iso(now)
        try:
            anchors = json.loads(anchors_json or "null")
        except ValueError:
            raise Unread("the anchors are not JSON") from None
        check_anchors(anchors)
        argv, replaced = auditor_argv("read", env)
        metrics["auditor"] = "replaced" if replaced else "default"
        counts = parse_auditor(run_auditor(argv), "read")
        # From here the bot's half is read, so every attempt reports it (prereg §6 "Always reported"). A Stripe leg
        # that cannot be read is §6 rule 1, UNREADABLE, and nothing is decided on the rest.
        try:
            pp = load_prepaid()
            m3 = read_m3(pp, key_of or pp.container_key, handlers)
        except (Unread, Refuted) as e:
            unread = fold(e)
        except Exception as e:  # noqa: BLE001 — the type alone: a message can quote a request header
            unread = "M3: fault %s" % type(e).__name__
        else:
            state, dark = decide(counts)
            return VERDICT_OF[state], fit(dict(metrics, **report(state, dark, counts, m3, bot_deploys(listdir)))), []
        carried = report("UNREADABLE", [], counts, None, bot_deploys(listdir))
        return "INDETERMINATE", fit(dict(metrics, reason=unread if unread.startswith("M3: ") else "M3: " + unread,
                                         **carried)), []
    except (Unread, Refuted) as e:
        reason = fold(e)
    except Exception as e:  # noqa: BLE001 — it verified nothing. The type alone: a message can quote a request header
        reason = "fault %s" % type(e).__name__
    return "INDETERMINATE", dict(metrics, state="UNREADABLE", reason=reason), []


def emit(verdict, metrics, notes=()):
    """The note lines, then the two contract lines, the verdict last. Oversize metrics are refused, never cut."""
    text = metrics_json(metrics)
    if len(text) > METRICS_MAX_BYTES:
        verdict, text = "INDETERMINATE", metrics_json({"owner_wave": WAVE, "state": "UNREADABLE",
                                                       "reason": "metrics exceed 4 KiB"})
    return list(notes) + ["OWED_READ_METRICS=" + text, "OWED_READ_VERDICT=" + verdict]


# ── --instrument-check: booleans only, before READ_AT ────────────────────────────────────────

def registry_row(path):
    try:
        with open(path, encoding="utf-8") as fh:
            reads = json.load(fh)["reads"]
    except (OSError, ValueError, KeyError, TypeError) as e:
        raise Unread("the registry %s was not read: %s" % (os.path.basename(path), type(e).__name__)) from None
    rows = [r for r in reads if isinstance(r, dict) and r.get("id") == READ_ID]
    if len(rows) != 1:
        raise Refuted("the registry holds %d %s row(s), expected 1" % (len(rows), READ_ID))
    return rows[0]


STORE_FLAGS = ("store_readable", "table_subscribers", "table_chat_member_events", "table_alerts_fired",
               "columns_present")


def judge_auditor(env):
    """The auditor's instrument mode, run once -> (auditor_importable, store_readable_as_bot, its flags or None), each
    state ("true" | "false" | "unread", why)."""
    try:
        stdout = run_auditor(auditor_argv("instrument", env)[0])
    except NotImportable as e:
        return ("false", fold(e)), ("unread", "the auditor did not run"), None
    except AuditorRefused as e:
        return ("true", ""), ("false", fold(e)), None
    except AuditorUnread as e:
        return ("true", ""), ("unread", fold(e)), None
    except Unread as e:
        return ("unread", fold(e)), ("unread", "the auditor did not run"), None
    try:
        flags = parse_auditor(stdout, "instrument")
    except Unread as e:
        return ("true", ""), ("unread", fold(e)), None
    missing = [k for k in STORE_FLAGS if not flags[k]]
    if missing:
        return ("true", ""), ("false", "the auditor read %s false" % ",".join(missing)), flags
    return ("true", ""), ("true", ""), flags


def instrument_check(env=None, registry=None, key_of=None, handlers=()):
    """-> (verdict, lines). It reads no outcome: the auditor's instrument mode reads no row, and the Stripe probe asks
    for none. PASS = every check true; FAIL = one ran and read false; else INDETERMINATE."""
    results = {}

    def judge(name, fn):
        try:
            fn()
            results[name] = ("true", "")
        except Refuted as e:
            results[name] = ("false", fold(e))
        except Unread as e:
            results[name] = ("unread", fold(e))
        except Exception as e:  # noqa: BLE001 — it verified nothing
            results[name] = ("unread", "fault %s" % type(e).__name__)

    def anchors_intact():
        row = registry_row(registry or os.path.join(HERE, REGISTRY))
        if row.get("anchors") != ANCHORS:
            raise Refuted("the registry row's anchors are not the pre-registration's")
        if (row.get("not_before"), row.get("expires_at"), row.get("script")) != (READ_AT, EXPIRES_AT, SCRIPT):
            raise Refuted("the registry row's not_before, expires_at or script is not this read's")

    importable, store, flags = judge_auditor(env)

    def t3_second():
        if not (ISO_Z.match(T3_DEPLOY_AT) and epoch(T3_DEPLOY_AT) >= epoch(B_START)):
            raise Refuted("T3_DEPLOY_AT is not a UTC second at or after B_START")
        if flags is None:
            raise Unread("the auditor did not echo T3_DEPLOY_AT")
        if not flags["t3_at_or_after_b_start"]:
            raise Refuted("the auditor read T3_DEPLOY_AT before B_START")

    def stripe_readable():
        pp = load_prepaid()
        stripe_probe(pp, key_of or pp.container_key, handlers)

    judge("anchors_intact", anchors_intact)
    judge("t3_utc_second_at_or_after_b_start", t3_second)
    results["auditor_importable"], results["store_readable_as_bot"] = importable, store
    judge("stripe_readable", stripe_readable)
    lines = ["%s=%s" % (name, "true" if results[name][0] == "true" else "false") for name in INSTRUMENT_CHECKS]
    states = [results[name][0] for name in INSTRUMENT_CHECKS]
    verdict = "PASS" if set(states) == {"true"} else "FAIL" if "false" in states else "INDETERMINATE"
    if verdict != "PASS":
        lines.append("INSTRUMENT_CHECK_REASON=" + " ".join("; ".join(
            "%s: %s" % (name, results[name][1]) for name in INSTRUMENT_CHECKS if results[name][0] != "true").split()))
    return verdict, lines + ["INSTRUMENT_CHECK_VERDICT=" + verdict]


# ── Self-test (hermetic: the auditor is a stub command, Stripe is prepaid-first-120d's in-memory fake) ──

# Floor = the measured check count, so removing any scenario trips it.
_SELF_TEST_MIN_CHECKS = 115
# What CH3's gate greps a host smoke for: an outcome figure printed before READ_AT.
FIGURE_RE = re.compile(r"(^|[^a-z_])(n_A|k_A|n_B|k_B)=|delta=", re.M)


def self_test():
    import tempfile
    import urllib.parse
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

    tmp = tempfile.mkdtemp(prefix="owed-read-tg-check-60d-")
    pp = load_prepaid()
    runner = load_beside(RUNNER, "owed_read_runner")
    due = epoch("2027-02-18T12:47:49Z")                    # literals: no fixture leans on the constants it tests
    key = "rk_" + "live_" + "SYNTHETIC" * 3                # joined here, so no scanner takes it for a key
    serial = iter(range(1 << 20))

    def unread(fn, kind=Unread):
        try:
            fn()
        except kind:
            return True
        return False

    # ── fixtures ──
    base = dict(n_B=40, k_B=4, n_A=60, k_A=5, n_B_clean=0, k_B_clean=0, m2_k_A=12, check_rows_since_t3=15,
                check_rows_before_t3=0, blocked_private_in_read_span=20, detected_new=6, detected_new_with_moment=4,
                max_day_n_B=4, max_day_n_A=5, created_at_unparsed=0, blocked_event_at_unparsed=0,
                check_fired_at_unparsed=0)

    def counts(**kw):
        return dict(base, **kw)

    def out(mode="read", token="PASS", echo=None, values=None, extra=(), drop=()):
        e = dict({"mode": mode, "b_start": "2026-12-20T08:15:04Z", "t3_deploy_at": "2026-12-20T11:47:49Z"},
                 **(echo or {}))
        if values is None:
            values = counts() if mode == "read" else {k: "true" for k in AUDITOR_KEYS[mode][3:]}
        body = [(k, e[k]) for k in ECHO_KEYS] + [(k, values[k]) for k in AUDITOR_KEYS[mode][3:] if k not in drop]
        return "\n".join(["%s=%s" % kv for kv in body] + list(extra) + ["CHECK_READ_VERDICT=" + token]) + "\n"

    def stub(stdout="", rc=0, stderr="", marker=None):
        code = ("import sys\nif %r: open(%r, 'w').write(' '.join(sys.argv[1:]))\n"
                "sys.stdout.write(%r); sys.stderr.write(%r); sys.exit(%d)" % (bool(marker), marker or "", stdout,
                                                                               stderr, rc))
        return {AUDITOR_ENV: shlex.join([sys.executable, "-c", code])}

    def subscription(created, source="tg_bot", campaign="tg_check", status="active", ended_at=None, copied=True):
        n = next(serial)
        md = {"tier": "starter", "billing_interval": "month"}
        if source:
            md["utm_source"] = source
        if campaign:
            md["utm_campaign"] = campaign
        sub = {"id": "sub_synthetic_%d" % n, "created": created, "status": status, "ended_at": ended_at,
               "metadata": md if copied else {},
               "items": {"data": [{"price": {"recurring": {"interval": "month", "interval_count": 1}}}]}}
        return sub, {"id": "cs_synthetic_%d" % n, "created": created - 60, "status": "complete",
                     "subscription": sub["id"], "metadata": md}

    provenance = ["src.bak.PROVENANCE-20261220T061146Z", "src.bak.PROVENANCE-20261220T081003Z", "src.bak.PROVENANCE-20261220T081004Z",
                  "src.bak.PROVENANCE-20261220T081444Z", "pyproject.toml.bak.PROVENANCE-20261220T081444Z",
                  "src.bak.PROVENANCE-20261220T114737Z", "src.bak.PROVENANCE-20270211T114749Z",
                  "src.bak.PROVENANCE-20270211T114750Z", "src", "x.bak.PROVENANCE-20261299T000000Z"]

    def read(subs=(), env=None, now=due, clock=due, anchors=None, key_of=None, answer=None, listdir=None, c=None):
        fake = pp._FakeStripe([s for s, _ in subs], [x for _, x in subs], answer=answer)
        v, m, notes = run(now, json.dumps(ANCHORS if anchors is None else anchors), False,
                          env if env is not None else stub(out(values=c or counts())), lambda: clock,
                          key_of or (lambda: key), (fake,), listdir or (lambda root: provenance))
        printed.extend(emit(v, m, notes))
        return v, m, notes, fake.requests

    # ── the pre-registration ──
    check("the clocks: A_END = T3 + 53 d, M3_END = T3 + 59 d, READ_AT = T3 + 60 d, expiry = READ_AT + 7 d",
          lambda: (B_START, T3_DEPLOY_AT) == ("2026-12-20T08:15:04Z", "2026-12-20T11:47:49Z")
          and [epoch(x) - epoch(T3_DEPLOY_AT) for x in (A_END, M3_END, READ_AT)] == [53 * 86400, 59 * 86400, 60 * 86400]
          and epoch(EXPIRES_AT) - epoch(READ_AT) == 7 * 86400)
    check("the rules: 30 chats per arm, FLAG at +10 points, dark at 3 detected-new; exit codes 0/1/3",
          lambda: (FLOOR_PER_ARM, FLAG_POINTS, DARK_DETECTED_NEW_MIN, CAMPAIGN) == (30, 10, 3, "tg_check")
          and EXIT_FOR == {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3})
    check("the anchors are the clocks and the prereg sha256 (64 hex), nothing else",
          lambda: sorted(ANCHORS) == ["a_end", "b_start", "m3_end", "prereg_sha256", "read_at", "t3_deploy_at"]
          and re.fullmatch(r"[0-9a-f]{64}", PREREG_SHA256) is not None)
    check("§6's order and its verdicts: FLAG pages (FAIL), every other state but PASS is INDETERMINATE",
          lambda: STATES == ("UNREADABLE", "INSTRUMENT_DARK", "NOT_IDENTIFIABLE", "FLAG", "PASS")
          and VERDICT_OF == {"UNREADABLE": "INDETERMINATE", "INSTRUMENT_DARK": "INDETERMINATE",
                             "NOT_IDENTIFIABLE": "INDETERMINATE", "FLAG": "FAIL", "PASS": "PASS"})
    check("the classifier is loaded once per process, so its Unread is the one every except names",
          lambda: load_prepaid() is load_prepaid() is pp)
    check("the default auditor is the bot venv's read-only check_read, run as the bot's user with -B",
          lambda: auditor_argv("read", {}) == (["/usr/sbin/runuser", "-u", "algovault-bot", "--",
                                                "/opt/algovault-bot/.venv/bin/python", "-B", "-m",
                                                "algovault_bot.check_read", "--mode", "read",
                                                "--t3-deploy-at", "2026-12-20T11:47:49Z"], False))
    check("TG_CHECK_AUDITOR replaces the command, mode and bound still appended; an empty one does not",
          lambda: auditor_argv("instrument", {AUDITOR_ENV: "py -m x"})[0][:3] == ["py", "-m", "x"]
          and auditor_argv("instrument", {AUDITOR_ENV: "py -m x"})[1] is True
          and auditor_argv("read", {AUDITOR_ENV: "  "})[1] is False)

    # ── the intervals: published worked values (to 4 dp) ──
    for k, n, ref in ((81, 263, (0.2553, 0.3662)), (15, 148, (0.0624, 0.1605)), (0, 20, (0.0, 0.1611)),
                      (1, 29, (0.0061, 0.1718))):
        check("Wilson %d/%d = %s (Newcombe 1998, single proportion)" % (k, n, ref),
              lambda k=k, n=n, ref=ref: tuple(round(x, 4) for x in wilson(k, n)) == ref)
    for (k1, n1, k2, n2), ref in (((56, 70, 48, 80), (0.0524, 0.3339)), ((9, 10, 3, 10), (0.1705, 0.8090)),
                                  ((5, 56, 0, 29), (-0.0381, 0.1926)), ((0, 10, 0, 20), (-0.1611, 0.2775)),
                                  ((0, 10, 0, 10), (-0.2775, 0.2775)), ((10, 10, 0, 20), (0.6791, 1.0)),
                                  ((10, 10, 0, 10), (0.6075, 1.0))):
        check("Newcombe method 10, %d/%d - %d/%d = %s" % (k1, n1, k2, n2, ref),
              lambda a=(k1, n1, k2, n2), ref=ref: tuple(round(x, 4) for x in newcombe(*a)) == ref)
    for k, ref in ((0, (0.0, 3.689)), (1, (0.0253, 5.572)), (5, (1.623, 11.668)), (10, (4.795, 18.390))):
        check("Garwood exact Poisson for %d = %s" % (k, ref),
              lambda k=k, ref=ref: (round(garwood(k)[0], 4 if k == 1 else 3), round(garwood(k)[1], 3)) == ref)
    # ── the intervals: their defining equations, which no remembered value can get wrong ──
    check("each Wilson bound solves |p - pi| = z sqrt(pi (1 - pi) / n)",
          lambda: all(abs(abs(k / n - b) - WILSON_Z * math.sqrt(b * (1 - b) / n)) < 1e-12
                      for k, n in ((3, 30), (17, 61), (29, 30)) for b in wilson(k, n)))
    check("Newcombe: swapping the arms negates the interval; equal arms are symmetric about 0",
          lambda: all(abs(a + b) < 1e-12 for a, b in zip(newcombe(4, 40, 9, 61), reversed(newcombe(9, 61, 4, 40))))
          and abs(sum(newcombe(7, 33, 7, 33))) < 1e-12)
    check("Garwood: each bound leaves exactly alpha/2 in its tail",
          lambda: all(abs(poisson_cdf(k, garwood(k)[1]) - 0.025) < 1e-9
                      and (k == 0 or abs(1 - poisson_cdf(k - 1, garwood(k)[0]) - 0.025) < 1e-9)
                      for k in (0, 1, 4, 12)))
    check("z is the two-sided 95 % normal quantile: its upper tail is 0.025 to 1e-12",
          lambda: abs(0.5 * math.erfc(WILSON_Z / math.sqrt(2)) - 0.025) < 1e-12)
    check("an empty arm has no Wilson interval and no delta interval",
          lambda: wilson(0, 0) is None and newcombe(1, 30, 0, 0) is None and newcombe(0, 0, 1, 30) is None)

    # ── NOT BEFORE READ_AT: nothing is computed ──
    for name, now, clock in (("--now one second before READ_AT", due - 3601, due),
                             ("--now at READ_AT, the clock one second before it (a sandbox's --now)", due - 3600,
                              due - 3601),
                             ("--now long after READ_AT, the clock before it", due + 86400 * 400, due - 86400 * 59)):
        mark = os.path.join(tmp, "auditor-%d" % next(serial))
        asked = []
        v, m, notes, sent = read(env=stub(out(), marker=mark), now=now, clock=clock,
                                 key_of=lambda: asked.append(1) or key)
        check("not_due: " + name + " -> INDETERMINATE with the note; no auditor ran, no key read, Stripe not asked",
              lambda: v == "INDETERMINATE" and m["reason"] == "not_due" and notes == [NOT_DUE_NOTE]
              and not os.path.exists(mark) and not asked and not sent
              and sorted(m) == ["owner_wave", "read_at", "reason", "sandbox", "state"])
    v, m, notes, _ = read(now=due - 3601)
    check("not_due prints the note before the two contract lines, the verdict last, and no figure",
          lambda: [ln.split("=", 1)[0].split(" ")[0] for ln in emit(v, m, notes)]
          == ["OWED_READ_NOTE", "OWED_READ_METRICS", "OWED_READ_VERDICT"]
          and "reason=not_due" in emit(v, m, notes)[0] and not FIGURE_RE.search("\n".join(emit(v, m, notes))))
    v, m, notes, _ = read(now=due - 3600, clock=due - 3600)
    check("READ_AT itself is due (both clocks at it)", lambda: v == "PASS" and notes == [])

    # ── UNREADABLE: the anchors ──
    for name, anchors in (("an extra key", dict(ANCHORS, floor=0)), ("another sha256", dict(ANCHORS, prereg_sha256="0" * 64)),
                          ("T3 still PENDING", dict(ANCHORS, t3_deploy_at="PENDING")),
                          ("a moved READ_AT", dict(ANCHORS, read_at="2027-02-19T11:47:49Z")),
                          ("a sandbox override", dict(ANCHORS, _sandbox_overrides={"read_at": "2026-12-21T00:00:00Z"})),
                          ("no object", [ANCHORS])):
        mark = os.path.join(tmp, "auditor-%d" % next(serial))
        v, m, _, sent = read(env=stub(out(), marker=mark), anchors=anchors)
        check("UNREADABLE: %s in the anchors; the auditor never runs" % name,
              lambda: v == "INDETERMINATE" and m["state"] == "UNREADABLE" and "anchor" in m["reason"]
              and not os.path.exists(mark) and not sent)
    v, m, _ = run(due, "{", False, {}, lambda: due)
    check("UNREADABLE: anchors that are not JSON", lambda: v == "INDETERMINATE" and m["state"] == "UNREADABLE")
    check("run never raises on a non-int now", lambda: run("x", "{}", False, {}, lambda: due)[0] == "INDETERMINATE")

    # ── UNREADABLE: the auditor ──
    bad_outputs = (
        ("its own FAIL (a column missing)", stub(out(token="FAIL", values={}, drop=AUDITOR_KEYS["read"][3:]), rc=1)),
        ("its own INDETERMINATE", stub("CHECK_READ_REASON=x\nCHECK_READ_VERDICT=INDETERMINATE\n", rc=3)),
        ("a module the venv lacks", stub(rc=1, stderr="python: No module named algovault_bot.check_read")),
        ("no such binary", {AUDITOR_ENV: "/nonexistent/python -B -m algovault_bot.check_read"}),
        ("a PASS behind a non-zero exit", stub(out(), rc=1)),
        ("two tokens", stub(out() + "CHECK_READ_VERDICT=PASS\n")),
        ("no token", stub(out().replace("CHECK_READ_VERDICT=PASS\n", ""))),
        ("a token not on its last line", stub(out() + "n_A=1\n")),
        ("a missing key", stub(out(drop=("max_day_n_A",)))),
        ("an unknown key", stub(out(extra=("chat_ids=1",)))),
        ("keys out of order", stub(out().replace("n_B=40\nk_B=4\n", "k_B=4\nn_B=40\n"))),
        ("a negative count", stub(out(values=counts(k_A="-1")))),
        ("a signed count", stub(out(values=counts(k_A="+5")))),
        ("a float count", stub(out(values=counts(k_A="5.0")))),
        ("a padded count", stub(out(values=counts(k_A="05")))),
        ("another T3 echoed", stub(out(echo={"t3_deploy_at": "2026-12-20T11:47:50Z"}))),
        ("another B_START echoed", stub(out(echo={"b_start": "2026-12-20T08:15:05Z"}))),
        ("another mode echoed", stub(out(echo={"mode": "instrument"}))),
        ("more blocked chats than chats in an arm", stub(out(values=counts(k_A=61)))),
        ("more B_clean chats than B chats", stub(out(values=counts(n_B_clean=41)))),
        ("more moments than detected-new", stub(out(values=counts(detected_new_with_moment=7)))),
    )
    for name, env in bad_outputs:
        v, m, _, sent = read(env=env)
        check("UNREADABLE: the auditor gave %s; no figure is recorded, Stripe not asked" % name,
              lambda: v == "INDETERMINATE" and m["state"] == "UNREADABLE" and "n_A" not in m and not sent
              and sorted(m) == ["auditor", "now", "owner_wave", "read_at", "reason", "sandbox", "state"])

    # ── UNREADABLE: Stripe, after the auditor's report parsed (review 1 F2: prereg §6 "Always reported") ──
    def carried(m):
        """The bot's half of the report is there, M3 is UNREAD, and nothing decides: no dark, no qualifier."""
        return (m["state"] == "UNREADABLE" and m["m3"] == {"state": "UNREAD"}
                and (m["n_A"], m["k_A"], m["n_B"], m["k_B"]) == (60, 5, 40, 4)
                and m["m1_A"]["k"] == 5 and m["delta"]["exact"] == "-5/3" and m["m2"]["state"] == "READ"
                and m["detected_new"] == 6 and m["bot_deploys"]["stamps"]
                and m["legs"] == {"m1": {"verdict": "UNREADABLE", "delta_points": "-1.6667", "n_A": 60, "n_B": 40}}
                and not {"dark", "interval_excludes_+10", "record_says"} & set(m))
    v, m, _, sent = read(key_of=lambda: pp.container_key(lambda *a, **k: subprocess.CompletedProcess(a, 0, b"")))
    check("UNREADABLE: no live Stripe key; Stripe not asked; the report is carried with m3 UNREAD",
          lambda: v == "INDETERMINATE" and "key" in m["reason"] and m["reason"].startswith("M3: ") and not sent
          and carried(m))
    for status in (401, 500):
        v, m, _, sent = read([subscription(due - 86400 * 30)],
                             answer=lambda n, r, s=status: (s, b'{"error":{"message":"LEAK"}}', {}))
        check("UNREADABLE: a good auditor, then Stripe answers %d: the report is carried with m3 UNREAD; Stripe's "
              "words are not repeated" % status,
              lambda: v == "INDETERMINATE" and "HTTP %d" % status in m["reason"] and "LEAK" not in metrics_json(m)
              and sent and carried(m))
    v, m, _, _ = read(answer=lambda n, r: (200, b'{"data":[]}', {}))
    check("UNREADABLE: a Stripe page that does not say whether more follow; the report is carried",
          lambda: v == "INDETERMINATE" and carried(m))
    v, m, _, _ = read(answer=lambda n, r: (_ for _ in ()).throw(RuntimeError("Bearer " + key)))
    check("UNREADABLE: a fault in M3 that quotes the key is reported by its type alone; the report is carried",
          lambda: v == "INDETERMINATE" and key not in metrics_json(m) and m["reason"] == "M3: fault RuntimeError"
          and carried(m))
    v, m, _, _ = read(answer=lambda n, r: (500, b"{}", {}), c=counts(n_A=12, k_A=1))
    check("UNREADABLE outranks NOT_IDENTIFIABLE: an arm under 30 and Stripe unread is UNREADABLE, never a §6 verdict",
          lambda: v == "INDETERMINATE" and m["state"] == "UNREADABLE" and m["n_A"] == 12 and "dark" not in m)
    v, m, _, _ = read()
    check("the report names the D3 rule: the verdict is the first attempt whose state is a §6 verdict",
          lambda: m["verdict_rule"] == "the verdict is the first attempt whose state is INSTRUMENT_DARK, "
          "NOT_IDENTIFIABLE, FLAG or PASS; later attempts are re-reads (D3)" and m["m3"]["state"] == "READ")

    # ── §6 rules 2-5, the single derivation ──
    flag_exact = counts(n_A=30, k_A=9, n_B=30, k_B=6)                 # 0.3 - 0.2: float says 9.999..., exactly 10
    near = counts(n_A=77, k_A=10, n_B=33, k_B=1)                      # 9.9567 points: rounds to 10.0, is below it
    check("FLAG at exactly +10 points, where float arithmetic reads 9.999...",
          lambda: decide(flag_exact)[0] == "FLAG" and 100 * (9 / 30 - 6 / 30) < 10)
    check("PASS at 9.96 points, which rounding to one decimal would have called +10",
          lambda: decide(near)[0] == "PASS" and round(100 * (10 / 77 - 1 / 33), 1) == 10.0)
    check("PASS one chat below the line, FLAG well above it",
          lambda: decide(counts(n_A=30, k_A=8, n_B=30, k_B=6))[0] == "PASS"
          and decide(counts(n_A=40, k_A=20, n_B=40, k_B=2))[0] == "FLAG")
    check("PASS when A blocks less than B (the harm direction only)",
          lambda: decide(counts(n_A=50, k_A=0, n_B=50, k_B=25))[0] == "PASS")
    check("NOT_IDENTIFIABLE at 29 B chats or 29 A chats, whatever the delta; 30 each is identifiable",
          lambda: decide(counts(n_B=29, k_B=0, n_A=60, k_A=60))[0] == "NOT_IDENTIFIABLE"
          and decide(counts(n_A=29, k_A=29, n_B=40, k_B=0))[0] == "NOT_IDENTIFIABLE"
          and decide(counts(n_A=30, k_A=3, n_B=30, k_B=3))[0] == "PASS")
    check("INSTRUMENT_DARK (a): no reported block from any private chat in the span, even with arms full and a FLAG",
          lambda: decide(counts(blocked_private_in_read_span=0, n_A=40, k_A=20, n_B=40, k_B=0)) == (
              "INSTRUMENT_DARK", ["a"]))
    check("INSTRUMENT_DARK (b): 3 detected-new, none with a moment",
          lambda: decide(counts(detected_new=3, detected_new_with_moment=0)) == ("INSTRUMENT_DARK", ["b"]))
    check("not dark at 3 detected-new with 1 moment, nor at 2 with none",
          lambda: decide(counts(detected_new=3, detected_new_with_moment=1))[0] == "PASS"
          and decide(counts(detected_new=2, detected_new_with_moment=0))[0] == "PASS")
    check("both dark branches are named together",
          lambda: decide(counts(blocked_private_in_read_span=0, detected_new=5, detected_new_with_moment=0))[1]
          == ["a", "b"])
    check("dark is decided before identifiability: an empty B and a dark handler read INSTRUMENT_DARK",
          lambda: decide(counts(n_B=0, k_B=0, n_B_clean=0, max_day_n_B=0, blocked_private_in_read_span=0))[0]
          == "INSTRUMENT_DARK")

    # ── whole runs: every verdict, with n per arm and "Always reported" ──
    t3 = epoch("2026-12-20T11:47:49Z")
    subs = [subscription(t3 + 86400), subscription(t3 + 2 * 86400, status="canceled", ended_at=t3 + 2 * 86400 + 600),
            subscription(t3 - 86400), subscription(t3 + 3 * 86400, campaign="plan_wall"),
            subscription(t3 + 4 * 86400, source="welcome_page"), subscription(t3 + 5 * 86400, status="incomplete"),
            subscription(epoch("2027-02-17T11:47:49Z")), subscription(t3 + 6 * 86400, copied=False)]
    v, m, _, sent = read(subs)
    always = ("n_A", "n_B", "k_A", "k_B", "m1_A", "m1_B", "delta", "m1_B_clean", "m2", "m3", "detected_new",
              "detected_new_with_moment", "max_day_share_A", "max_day_share_B", "bot_deploys", "legs",
              "check_rows_before_t3", "unparsed")
    check("PASS: n per arm, M1 per arm with Wilson, the delta exact and with Newcombe, and the whole list",
          lambda: v == "PASS" and m["state"] == "PASS" and all(k in m for k in always)
          and (m["n_A"], m["n_B"], m["k_A"], m["k_B"]) == (60, 40, 5, 4)
          and m["m1_A"]["wilson"] == [round(x, 4) for x in wilson(5, 60)]
          and m["delta"]["exact"] == str(100 * (Fraction(5, 60) - Fraction(4, 40)))
          and m["delta"]["newcombe_points"] == [round(100 * x, 4) for x in newcombe(5, 60, 4, 40)])
    check("PASS carries interval_excludes_+10 and what the record may say",
          lambda: m["interval_excludes_+10"] == (100 * newcombe(5, 60, 4, 40)[1] < 10)
          and m["record_says"] == ("no rise of 10 points" if m["interval_excludes_+10"]
                                   else "below the FLAG line, not ruled out"))
    big = counts(n_A=400, k_A=8, n_B=400, k_B=40, max_day_n_A=20, max_day_n_B=20)
    v2, m2, _, _ = read(c=big)
    check("PASS with an interval that excludes +10 says 'no rise of 10 points'",
          lambda: v2 == "PASS" and m2["interval_excludes_+10"] is True and m2["record_says"] == "no rise of 10 points")
    check("M3: one counted, one ended within 24 h, one before T3; other campaigns, sources, never-paid and M3_END "
          "itself do not count; a subscription without the copy is read from its session",
          lambda: (m["m3"]["count"], m["m3"]["ended_within_24h"], m["m3"]["tg_check_before_t3"]) == (2, 1, 1)
          and m["m3"]["label"] == M3_LABEL and m["m3"]["floor_met"] is True and len(m["m3"]["dates"]) == 2
          and m["m3"]["garwood"] == [round(x, 3) for x in garwood(2)])
    check("M3 sends GETs only: the list once, created before M3_END, all statuses; a session lookup for the copyless one",
          lambda: all(r.get_method() == "GET" for r in sent)
          and [dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(r.full_url).query)).get("created[lt]")
               for r in sent if "status" in r.full_url] == [str(epoch("2027-02-17T11:47:49Z"))]
          and sum("subscription=" in r.full_url for r in sent) == 1)
    check("M2 with n_A; the one-day shares with their n; B_clean with its n; coverage counts",
          lambda: m["m2"] == dict(share(12, 60), state="READ")
          and m["max_day_share_A"] == {"n_day": 5, "n": 60, "share": round(5 / 60, 4)}
          and m["m1_B_clean"] == {"k": 0, "n": 0, "p": None, "wilson": None}
          and m["unparsed"] == {"created_at": 0, "blocked_event_at": 0, "check_fired_at": 0})
    check("the bot deploys: host-deploy start stamps in [B_START - 300 s, A_END], each once",
          lambda: m["bot_deploys"]["stamps"] == ["2026-12-20T08:10:04Z", "2026-12-20T08:14:44Z",
                                                 "2026-12-20T11:47:37Z", "2027-02-11T11:47:49Z"])
    v3, m3, _, _ = read(listdir=lambda root: (_ for _ in ()).throw(PermissionError()))
    check("an unlisted deploy record is reported null with its reason, and moves no verdict",
          lambda: v3 == "PASS" and m3["bot_deploys"]["stamps"] is None and "PermissionError" in m3["bot_deploys"]["reason"])
    v5, m5, _, _ = read(c=counts(n_A=30, k_A=6, n_B=30, k_B=4, max_day_n_A=5, max_day_n_B=4, m2_k_A=6))
    check("PASS below the line whose interval reaches past +10 says 'below the FLAG line, not ruled out'",
          lambda: v5 == "PASS" and 100 * newcombe(6, 30, 4, 30)[1] >= 10 and m5["interval_excludes_+10"] is False
          and m5["record_says"] == "below the FLAG line, not ruled out")
    v4, m4, _, _ = read(c=counts(check_rows_since_t3=0))
    check("M2_DARK: no check row from any chat since T3 is reported as such, with n_A, and moves no verdict",
          lambda: v4 == "PASS" and m4["m2"] == {"state": "M2_DARK", "n": 60})

    vf, mf, _, _ = read(c=flag_exact)
    brief = runner.legs_brief(mf)
    check("FAIL on FLAG, n per arm in the metrics", lambda: vf == "FAIL" and mf["state"] == "FLAG"
          and (mf["n_A"], mf["n_B"]) == (30, 30) and mf["delta"]["exact"] == "10")
    check("the runner's own page line shows the delta with n per arm",
          lambda: brief == "legs: m1 FLAG delta_points=10.0000 n_A=30 n_B=30")
    check("FAIL carries no PASS qualifier, and says what it may", lambda: "interval_excludes_+10" not in mf
          and mf["record_says"] == "attributable to the T3 window, not proven caused by /check")
    vd, md, _, _ = read(c=counts(detected_new=3, detected_new_with_moment=0))
    check("INDETERMINATE on INSTRUMENT_DARK, naming the branch, with n per arm and the whole list",
          lambda: vd == "INDETERMINATE" and md["state"] == "INSTRUMENT_DARK" and md["dark"] == ["b"]
          and all(k in md for k in always) and "interval_excludes_+10" not in md)
    vn, mn, _, _ = read(c=counts(n_B=12, k_B=1, max_day_n_B=3))
    check("INDETERMINATE on NOT_IDENTIFIABLE, with n per arm and the whole list",
          lambda: vn == "INDETERMINATE" and mn["state"] == "NOT_IDENTIFIABLE" and mn["n_B"] == 12
          and all(k in mn for k in always) and runner.legs_brief(mn).startswith("legs: m1 NOT_IDENTIFIABLE"))
    ve, me, _, _ = read(c=counts(n_B=0, k_B=0, max_day_n_B=0, blocked_private_in_read_span=0))
    check("an empty arm reads null shares and an undefined delta, and still reports n",
          lambda: ve == "INDETERMINATE" and me["delta"] is None and me["m1_B"]["p"] is None
          and me["legs"]["m1"]["delta_points"] == "undefined" and me["n_B"] == 0)

    # ── the report's size, its keys, what it prints ──
    many = [subscription(t3 + 3600 * (i + 1)) for i in range(400)]
    vb, mb, _, _ = read(many, listdir=lambda root: ["e.bak.PROVENANCE-%s" % time.strftime(
        "%Y%m%dT%H%M%SZ", time.gmtime(t3 + 600 * i)) for i in range(300)])
    check("the metrics stay within 4 KiB: the counts whole, the rows not listed counted",
          lambda: vb == "PASS" and len(metrics_json(mb)) <= METRICS_MAX_BYTES and mb["m3"]["count"] == 400
          and len(mb["m3"]["dates"]) + mb["m3"].get("dates_not_listed", 0) == 400
          and len(mb["bot_deploys"]["stamps"]) + mb["bot_deploys"].get("stamps_not_listed", 0) == 300)
    reserved = ("read_id", "wave", "not_before", "expires_at", "attempt", "expired", "script", "duration_s",
                "runner_reason")
    check("no metrics use a runner-owned key", lambda: not [k for x in (m, mf, md, mn, mb) for k in x if k in reserved])
    check("emit: the two contract lines, the verdict last; oversize metrics refused, never cut",
          lambda: [ln.split("=", 1)[0] for ln in emit(v, m)] == ["OWED_READ_METRICS", "OWED_READ_VERDICT"]
          and emit("PASS", {"x": "y" * 5000})[-1] == "OWED_READ_VERDICT=INDETERMINATE")
    check("nothing any scenario printed holds the key or a Stripe id",
          lambda: len(printed) > 50 and not [s for s in (key, "sub_synthetic", "cs_synthetic") if s in "\n".join(printed)])

    # ── --instrument-check: booleans only ──
    def registry(path, **over):
        row = dict({"id": READ_ID, "not_before": READ_AT, "expires_at": EXPIRES_AT, "script": SCRIPT,
                    "anchors": dict(ANCHORS)}, **over)
        with open(path, "w", encoding="utf-8") as fh:
            json.dump({"schema_version": 1, "reads": [row] if row.get("id") else []}, fh)
        return path

    good_registry = registry(os.path.join(tmp, "good.json"))

    def instrument(env=None, reg=good_registry, key_of=None, answer=None, rows=()):
        fake = pp._FakeStripe(list(rows), [], answer=answer)
        verdict, lines = instrument_check(env if env is not None else stub(out("instrument")), reg,
                                          key_of or (lambda: key), (fake,))
        printed.extend(lines)
        return verdict, lines, fake.requests

    def flags(lines):
        return {ln.split("=", 1)[0]: ln.split("=", 1)[1] for ln in lines[:5]}

    vi, li, sent = instrument()
    check("instrument PASS: five booleans, true, then the token; nothing else",
          lambda: vi == "PASS" and li == ["%s=true" % n for n in INSTRUMENT_CHECKS] + ["INSTRUMENT_CHECK_VERDICT=PASS"])
    check("instrument's Stripe probe is ONE GET of subscriptions created before 1970, limit 1: it reads nothing",
          lambda: len(sent) == 1 and sent[0].get_method() == "GET"
          and dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(sent[0].full_url).query))
          == {"limit": "1", "created[lt]": "1"})
    mark = os.path.join(tmp, "auditor-%d" % next(serial))
    instrument(env=stub(out("instrument"), marker=mark))
    check("instrument runs the auditor in its instrument mode with the one bound",
          lambda: open(mark).read() == "--mode instrument --t3-deploy-at 2026-12-20T11:47:49Z")
    scenarios = (
        ("no registry row", dict(reg=registry(os.path.join(tmp, "none.json"), id=None)), "FAIL", "anchors_intact"),
        ("a row with another sha256", dict(reg=registry(os.path.join(tmp, "sha.json"),
                                                        anchors=dict(ANCHORS, prereg_sha256="f" * 64))),
         "FAIL", "anchors_intact"),
        ("a row with another not_before", dict(reg=registry(os.path.join(tmp, "nb.json"),
                                                            not_before="2027-02-17T11:47:49Z")), "FAIL", "anchors_intact"),
        ("no registry at all", dict(reg=os.path.join(tmp, "absent.json")), "INDETERMINATE", "anchors_intact"),
        ("an auditor the venv cannot import", dict(env=stub(rc=1, stderr="No module named algovault_bot.check_read")),
         "FAIL", "auditor_importable"),
        ("an auditor that says FAIL", dict(env=stub("CHECK_READ_REASON=schema_missing table alerts_fired\n"
                                                    "CHECK_READ_VERDICT=FAIL\n", rc=1)), "FAIL", "store_readable_as_bot"),
        ("an auditor that cannot open the store", dict(env=stub("CHECK_READ_REASON=x\nCHECK_READ_VERDICT=INDETERMINATE\n",
                                                                rc=3)), "INDETERMINATE", "store_readable_as_bot"),
        ("an auditor that cannot run", dict(env={AUDITOR_ENV: "/nonexistent/python"}), "INDETERMINATE",
         "auditor_importable"),
        ("an auditor reading a column false", dict(env=stub(out("instrument", values=dict(
            {k: "true" for k in AUDITOR_KEYS["instrument"][3:]}, columns_present="false")))),
         "FAIL", "store_readable_as_bot"),
        ("an auditor that slips a figure in", dict(env=stub(out("instrument", extra=("n_A=5", "delta=3")))),
         "INDETERMINATE", "store_readable_as_bot"),
        ("no live key", dict(key_of=lambda: pp.container_key(lambda *a, **k: subprocess.CompletedProcess(a, 0, b""))),
         "FAIL", "stripe_readable"),
        ("Stripe answering 500", dict(answer=lambda n, r: (500, b"{}", {})), "INDETERMINATE", "stripe_readable"),
        ("Stripe answering rows to the probe", dict(answer=lambda n, r: (200, json.dumps(
            {"data": [{"id": "sub_synthetic_x"}], "has_more": False}).encode(), {})), "FAIL", "stripe_readable"),
    )
    for name, kw, want, which in scenarios:
        vx, lx, _ = instrument(**kw)
        check("instrument %s: %s, %s=false, a reason, the token last" % (want, name, which),
              lambda vx=vx, lx=lx, want=want, which=which: vx == want and flags(lx)[which] == "false"
              and lx[-2].startswith("INSTRUMENT_CHECK_REASON=") and lx[-1] == "INSTRUMENT_CHECK_VERDICT=" + want
              and set(flags(lx).values()) <= {"true", "false"} and len(lx) == 7)
    check("no instrument line, in any scenario, is an outcome figure or a count",
          lambda: not FIGURE_RE.search("\n".join(ln for ln in printed if not ln.startswith("OWED_READ_METRICS")))
          and not [ln for ln in printed if not ln.startswith("OWED_READ") and re.search(r"=\d+$", ln)])

    n = len(ran)
    ok = not failures and n >= _SELF_TEST_MIN_CHECKS
    if n < _SELF_TEST_MIN_CHECKS:
        print("  [FAIL] VACUITY: %d check(s) ran, floor is %d" % (n, _SELF_TEST_MIN_CHECKS))
    print("SELF_TEST_VERDICT=%s — %d checks" % ("PASS" if ok else "FAIL", n))
    return 0 if ok else 1


def main(argv=None):
    ap = argparse.ArgumentParser(description="owed read: " + READ_ID)
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--instrument-check", action="store_true")
    ap.add_argument("--run", action="store_true")
    ap.add_argument("--now", type=int)
    ap.add_argument("--sandbox", action="store_true", help="accepted for the runner contract; it moves nothing")
    a = ap.parse_args(sys.argv[1:] if argv is None else argv)
    if a.self_test:
        return self_test()
    if a.instrument_check:
        verdict, lines = instrument_check()
        print("\n".join(lines))
        return EXIT_FOR[verdict]
    if not a.run or a.now is None:
        ap.error("the runner invokes --run --now EPOCH with the anchors on stdin")
    verdict, metrics, notes = run(a.now, sys.stdin.read(), a.sandbox)
    lines = emit(verdict, metrics, notes)
    print("\n".join(lines))
    return EXIT_FOR[lines[-1].split("=", 1)[1]]


if __name__ == "__main__":
    sys.exit(main())
