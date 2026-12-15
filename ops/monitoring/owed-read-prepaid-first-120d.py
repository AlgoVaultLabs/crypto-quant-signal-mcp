#!/usr/bin/env python3
"""owed-read-prepaid-first-120d.py — PRICING-PREPAID-FIRST-READ-W1 CH2 (arc ARC-PREPAID-FIRST, T4).

Since 2026-12-14T15:31:23Z Telegram's plan buttons and the welcome page lead with the 6-month plan, monthly one tap
behind. 120 days on, this read asks ONE question: did anyone who started on either of them pay?
owed-read-runner.py runs it when the registry row is due, and it prints

    OWED_READ_METRICS=<json object, <= 4 KiB>
    OWED_READ_VERDICT=PASS|FAIL|INDETERMINATE

── THE RULE (pre-registered in the wave's spec, CH2 — this file implements it, never retunes it) ──
  counts   a Stripe subscription created in [WINDOW_START, WINDOW_END) whose checkout carried the `utm_source`
           `tg_bot` (Telegram) or one that starts with `welcome_page` (the welcome page), unless it is `incomplete`
           or `incomplete_expired` (its first payment never went through) or it ended within 24 h of its creation
           (bought and undone: listed apart, never counted)
  PASS     at least one
  FAIL     none, with every page read
  INDETERMINATE  no key, a Stripe error, a page it could not read, or anything it could not parse
  The window ends at the row's not_before even when the read runs later, so a late run reads the same 120 days.

WHERE A SUBSCRIPTION'S SOURCE IS. The checkout writes its metadata on the Checkout Session and, since 39967b74, on
the subscription too, with `tier` always in it. A subscription without `tier` is older than that (or had no
checkout), so its source is read from its session.

THE KEY is the server's restricted Stripe key, read from the running container exactly as
stripe-webhook-events-canary.sh reads it. It stays in this process: never in argv, a log, a file or the output.
Only GETs are sent; ops/stripe-rak-permissions.json declares both.

    owed-read-prepaid-first-120d.py --run --now EPOCH [--sandbox] < anchors.json   (the runner)
    owed-read-prepaid-first-120d.py --self-test
"""
from __future__ import annotations

import argparse
import http.client
import io
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import urllib.response
from datetime import datetime, timedelta, timezone

# ── the pre-registration (the wave's spec, CH2) ──
WINDOW_START = "2026-12-14T15:31:23Z"
WINDOW_END = "2027-04-13T15:31:23Z"
TELEGRAM = "tg_bot"
WELCOME = "welcome_page"                    # alone, or with `_<the visitor's own source>` after it
NEVER_PAID = ("incomplete", "incomplete_expired")
UNDONE_WITHIN_S = 24 * 3600                 # ended sooner than this after it was created: bought and undone
# What the registry row's `anchors` must hold beside `t5_live_at`. The registry is inert data that arrives by
# declaration-sync: a row can SELECT this read, never retune it. Only a --sandbox run may move the window.
ANCHORS = {"window_start": WINDOW_START, "window_end": WINDOW_END}
SANDBOX_KEY = "_sandbox_overrides"

SUBSCRIPTIONS = "https://api.stripe.com/v1/subscriptions"
CHECKOUT_SESSIONS = "https://api.stripe.com/v1/checkout/sessions"
STRIPE_VERSION = "2026-03-25.dahlia"        # the version the server's own SDK pins
PAGE_ROWS = 100                             # Stripe's maximum
MAX_PAGES = 500
HTTP_TIMEOUT_S = 30
CONTAINER = "crypto-quant-signal-mcp-mcp-server-1"
# A test-mode key would read Stripe's empty test data and report a FAIL, so only a live one is a key here.
LIVE_KEY_RE = re.compile(r"[rs]k_live_[A-Za-z0-9_]+")

SURFACES = ("telegram", "welcome")
LISTS = ("paid", "ended_within_24h")        # the rows reported: those that count, those only the 24 h rule keeps out
DASHBOARD_TZ = timezone(timedelta(hours=8))
OPENED_LABEL = "unverified: any GET of /signup?plan= opens one"
INSTRUMENT = ("Stripe subscriptions, status=all except incomplete and incomplete_expired, less those that ended within "
              "24 h of their creation; Stripe-Version %s; surface, period and classification from the checkout's own "
              "metadata; dates are UTC+8, as the Stripe dashboard shows them" % STRIPE_VERSION)
NOTE = ("T5 carries a See-Pro reader's own UTM to checkout again (the baseline window's See Pro link carried it; from "
        "W1 live 2026-12-14T13:16:52Z until T5 live it was dropped); `welcome_page` attribution comes from the upgrade "
        "buttons in both windows; nothing is compared beyond ≥ 1.")

EXIT_FOR = {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3}
METRICS_MAX_BYTES = 4096


class Unread(Exception):
    """Something this read needs could not be seen: INDETERMINATE. The message is printed, so it is always our own
    words: never Stripe's answer, an id, or anything of the key."""


def epoch(stamp):
    """`YYYY-MM-DDTHH:MM:SSZ` -> epoch seconds, or None."""
    if not isinstance(stamp, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z", stamp):
        return None
    try:
        return int(datetime.strptime(stamp, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc).timestamp())
    except ValueError:
        return None


# ── the anchors the runner hands over ────────────────────────────────────────────────────────

def window_of(anchors, sandbox):
    """-> {window_start, window_end} as this run reads it: the pre-registered one, or a --sandbox run's own."""
    if not isinstance(anchors, dict):
        raise Unread("the anchors are not a JSON object")
    window = {k: v for k, v in anchors.items() if k not in ("t5_live_at", SANDBOX_KEY)}
    if window != ANCHORS:
        differs = sorted(k for k in set(window) | set(ANCHORS) if window.get(k) != ANCHORS.get(k))
        raise Unread("the registry's anchors differ from this read's pre-registration on %s" % ",".join(differs))
    if SANDBOX_KEY in anchors:
        overrides = anchors[SANDBOX_KEY]
        if not sandbox:
            raise Unread("a sandbox override arrived without --sandbox")
        if not isinstance(overrides, dict) or set(overrides) - set(ANCHORS):
            raise Unread("a sandbox may override window_start and window_end only")
        window.update(overrides)
    start, end = epoch(window["window_start"]), epoch(window["window_end"])
    if start is None or end is None or start >= end:
        raise Unread("the window is not two UTC times in order")
    return window


def t5_live_at(anchors):
    """When the pricing page began carrying the visitor's UTM, or None when the row's value is not a UTC time inside
    the pre-registered window. Information only: it never touches the verdict."""
    at = epoch(anchors.get("t5_live_at"))
    return anchors["t5_live_at"] if at is not None and epoch(WINDOW_START) <= at < epoch(WINDOW_END) else None


# ── the one classifier, shared by the read and its self-test ─────────────────────────────────

def field(obj, name, kind):
    """One field of a Stripe object. A value this read cannot parse is never skipped."""
    value = obj.get(name) if isinstance(obj, dict) else None
    if type(value) is not kind:
        raise Unread("a Stripe object without a readable `%s`" % name)
    return value


def nullable(obj, name, kind):
    """`field`, where Stripe documents null as an answer. A missing field is still not one."""
    return None if isinstance(obj, dict) and name in obj and obj[name] is None else field(obj, name, kind)


def surface_of(metadata):
    source = metadata.get("utm_source") or ""
    if source == TELEGRAM:
        return "telegram"
    return "welcome" if source.startswith(WELCOME) else None


def period_of(sub, metadata):
    """`month` or `6month`: what the checkout asked for, else what the price says."""
    if metadata.get("billing_interval"):
        return metadata["billing_interval"]
    items = field(field(sub, "items", dict), "data", list)
    recurring = field(field(items[0] if items else None, "price", dict), "recurring", dict)
    count, unit = field(recurring, "interval_count", int), field(recurring, "interval", str)
    return unit if count == 1 else "%d%s" % (count, unit)


def classify(sub, from_session, start, end):
    """Pure. One subscription -> (the one of LISTS it goes in, its row), or None. In `paid` the row is {date, surface,
    period, classification, status}; in `ended_within_24h`, where only that rule keeps it from counting, {date,
    surface}. `from_session` is its Checkout Session's metadata, {} when the subscription carries the checkout's own
    copy."""
    created, status, ended = field(sub, "created", int), field(sub, "status", str), nullable(sub, "ended_at", int)
    metadata = dict(from_session, **field(sub, "metadata", dict))
    surface = surface_of(metadata)
    if not start <= created < end or status in NEVER_PAID or surface is None:
        return None
    row = {"date": datetime.fromtimestamp(created, DASHBOARD_TZ).strftime("%Y-%m-%d"), "surface": surface}
    if ended is not None and ended - created < UNDONE_WITHIN_S:
        return "ended_within_24h", row
    return "paid", dict(row, period=period_of(sub, metadata), classification=metadata.get("classification"),
                        status=status)


# ── reading Stripe ───────────────────────────────────────────────────────────────────────────

def container_key(run=subprocess.run):
    try:
        out = run(["docker", "exec", CONTAINER, "printenv", "STRIPE_SECRET_KEY"],
                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=30)
    except (OSError, subprocess.SubprocessError) as e:
        raise Unread("the key could not be read from the container: %s" % type(e).__name__) from None
    key = out.stdout.decode("ascii", "replace").strip()
    if not LIVE_KEY_RE.fullmatch(key):
        raise Unread("the container holds no live Stripe key")
    return key


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """urllib resends the Authorization header to wherever a redirect points. Stripe sends none, so none is followed."""

    def redirect_request(self, *args, **kwargs):
        return None


def stripe_getter(key, *handlers):
    """-> get(url, params): one GET, parsed. Every failure is an Unread naming the path and what went wrong."""
    opener = urllib.request.build_opener(_NoRedirect, *handlers)
    headers = {"Authorization": "Bearer " + key, "Stripe-Version": STRIPE_VERSION,
               "User-Agent": "algovault-owed-read/1"}

    def get(url, params):
        path = urllib.parse.urlsplit(url).path
        request = urllib.request.Request(url + "?" + urllib.parse.urlencode(params), headers=headers, method="GET")
        try:
            with opener.open(request, timeout=HTTP_TIMEOUT_S) as response:
                return json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            raise Unread("Stripe answered HTTP %d to GET %s" % (e.code, path)) from None
        except (OSError, http.client.HTTPException, ValueError) as e:
            raise Unread("GET %s was not read: %s" % (path, type(e).__name__)) from None
    return get


def every_row(get, url, params):
    """Each object of a Stripe list, page after page, newest first. It ends only at Stripe's own last page."""
    cursor = {}
    for _ in range(MAX_PAGES):
        page = get(url, dict(params, limit=PAGE_ROWS, **cursor))
        rows, more = field(page, "data", list), field(page, "has_more", bool)
        yield from rows
        if not more:
            return
        if not rows:
            raise Unread("Stripe named another page but sent no row to follow")
        cursor = {"starting_after": field(rows[-1], "id", str)}
    raise Unread("more than %d pages: the last ones were not read" % MAX_PAGES)


def session_metadata(session):
    """Stripe allows null here, on a Checkout Session only: it names no source."""
    return nullable(session, "metadata", dict) or {}


def missing_copy(get, sub):
    """The Checkout Session's metadata for a subscription that carries no copy of it (see the docstring), else {}."""
    metadata = field(sub, "metadata", dict)
    if "utm_source" in metadata or "tier" in metadata:
        return {}
    sessions = list(every_row(get, CHECKOUT_SESSIONS, {"subscription": field(sub, "id", str)}))
    if len(sessions) > 1:
        raise Unread("one subscription has %d Checkout Sessions" % len(sessions))
    return session_metadata(sessions[0]) if sessions else {}


def evaluate(get, start, end):
    """-> (PASS|FAIL, what it found). Anything unread raises."""
    created = {"created[gte]": start, "created[lt]": end}
    subs = every_row(get, SUBSCRIPTIONS, dict(created, status="all"))
    placed = [classify(sub, missing_copy(get, sub), start, end) for sub in subs]
    paid, undone = (sorted((p[1] for p in placed if p and p[0] == name), key=lambda row: row["date"]) for name in LISTS)
    opened = [surface_of(session_metadata(session)) for session in every_row(get, CHECKOUT_SESSIONS, created)
              if start <= field(session, "created", int) < end]
    verdict = "PASS" if paid else "FAIL"
    six_month = sum(row["period"] == "6month" for row in paid)
    return verdict, {
        # The runner's page prints each leg's verdict and its first three values.
        "legs": {"opened_checkouts": dict({"verdict": "REPORTED", "label": OPENED_LABEL},
                                          **{s: opened.count(s) for s in SURFACES}),
                 "paid_checkouts": dict({"verdict": verdict, "ended_within_24h": len(undone)},
                                        **{s: sum(row["surface"] == s for row in paid) for s in SURFACES})},
        "paid": paid, "ended_within_24h": undone,
        "six_month_share": round(six_month / len(paid), 3) if paid else None,
        "instrument": INSTRUMENT, "note": NOTE,
    }


# ── the run ──────────────────────────────────────────────────────────────────────────────────

def metrics_json(metrics):
    return json.dumps(metrics, sort_keys=True, separators=(",", ":"))


def fit_metrics(metrics):
    """<= METRICS_MAX_BYTES: list fewer rows, each time one off the longer list, and say how many are missing. The
    counts stay whole."""
    whole = {name: len(metrics[name]) for name in LISTS}
    while len(metrics_json(metrics)) > METRICS_MAX_BYTES and any(metrics[name] for name in LISTS):
        longer = max(LISTS, key=lambda name: len(metrics[name]))
        rows = metrics[longer][:-1]
        metrics = dict(metrics, **{longer: rows, longer + "_not_listed": whole[longer] - len(rows)})
    return metrics


def run(now, anchors_json, sandbox, key_of=container_key, handlers=()):
    """-> (verdict, metrics). `key_of` and `handlers` are the self-test's two seams: the container and the socket."""
    metrics = {"sandbox": bool(sandbox)}
    try:
        anchors = json.loads(anchors_json)
        window = window_of(anchors, sandbox)
        metrics.update(window, t5_live_at=t5_live_at(anchors))
        start, end = epoch(window["window_start"]), epoch(window["window_end"])
        if now < end:
            raise Unread("the window is still open")
        verdict, found = evaluate(stripe_getter(key_of(), *handlers), start, end)
        return verdict, fit_metrics(dict(metrics, **found))
    except Unread as e:
        reason = str(e)
    except Exception as e:  # noqa: BLE001 — it verified nothing. The type alone: a message can quote a request header
        reason = "fault %s" % type(e).__name__
    return "INDETERMINATE", dict(metrics, reason=reason)


def emit(verdict, metrics):
    """The two contract lines, the token last."""
    return ["OWED_READ_METRICS=" + metrics_json(metrics), "OWED_READ_VERDICT=" + verdict]


def main(argv=None):
    ap = argparse.ArgumentParser(description="owed read: prepaid-first-120d")
    ap.add_argument("--self-test", action="store_true")
    ap.add_argument("--run", action="store_true")
    ap.add_argument("--now", type=int)
    ap.add_argument("--sandbox", action="store_true")
    a = ap.parse_args(argv)
    if a.self_test:
        return self_test()
    if not a.run or a.now is None:
        ap.error("the runner invokes --run --now EPOCH with the anchors on stdin")
    verdict, metrics = run(a.now, sys.stdin.read(), a.sandbox)
    print("\n".join(emit(verdict, metrics)))
    return EXIT_FOR[verdict]


# ── Self-test ────────────────────────────────────────────────────────────────────────────────

# Floor = the measured check count, so removing any scenario trips it.
_SELF_TEST_MIN_CHECKS = 77


class _FakeStripe(urllib.request.BaseHandler):
    """Stripe's two lists from memory, under urllib's real pipeline. It is asked before urllib's own https handler and
    always answers, so no socket opens. `answer(n, request)` may replace the n-th answer: (status, body, headers)."""
    handler_order = 1

    def __init__(self, subscriptions, sessions, answer=None, ignore_created=False):
        self.lists = {urllib.parse.urlsplit(SUBSCRIPTIONS).path: subscriptions,
                      urllib.parse.urlsplit(CHECKOUT_SESSIONS).path: sessions}
        self.answer, self.ignore_created, self.requests = answer, ignore_created, []

    def https_open(self, request):
        self.requests.append(request)
        canned = self.answer(len(self.requests), request) if self.answer else None
        status, body, headers = canned or (200, self.page(request), {})
        message = http.client.HTTPMessage()
        for name, value in headers.items():
            message[name] = value
        response = urllib.response.addinfourl(io.BytesIO(body), message, request.full_url, status)
        response.msg = "synthetic"
        return response

    def page(self, request):
        """As Stripe documents its lists: newest first, canceled subscriptions only with status=all, the `created`
        and `subscription` filters, `limit` and `starting_after`."""
        url = urllib.parse.urlsplit(request.full_url)
        q = dict(urllib.parse.parse_qsl(url.query))
        rows = sorted(self.lists[url.path], key=lambda r: -r["created"])
        if q.get("status") != "all":
            rows = [r for r in rows if r["status"] != "canceled"]
        if "subscription" in q:
            rows = [r for r in rows if r.get("subscription") == q["subscription"]]
        if not self.ignore_created:
            rows = [r for r in rows
                    if int(q.get("created[gte]", 0)) <= r["created"] < int(q.get("created[lt]", 1 << 40))]
        if "starting_after" in q:
            rows = rows[[r["id"] for r in rows].index(q["starting_after"]) + 1:]
        limit = int(q.get("limit", 10))
        return json.dumps({"object": "list", "data": rows[:limit], "has_more": len(rows) > limit}).encode()


def self_test():
    failures, ran, printed = [], [], []

    def check(name, fn):
        ran.append(name)
        try:
            ok = fn()
        except Exception as e:  # noqa: BLE001 — an assertion that raises is a crash, not a verdict
            ok, name = False, "%s (raised %s: %s)" % (name, type(e).__name__, str(e)[:160])
        if not ok:
            failures.append(name)
        print("  [%s] %s" % ("ok" if ok else "FAIL", name))

    start, end = epoch(WINDOW_START), epoch(WINDOW_END)
    mid, now = (start + end) // 2, end + 3600
    key = "rk_" + "live_" + "SYNTHETIC" * 3     # joined here, so no scanner takes it for a key
    row = dict(ANCHORS, t5_live_at="2026-12-15T06:00:00Z")
    secrets_of_a_row = ("_synthetic_", "synthetic@", "987654")     # an id, an email, an amount
    serial = iter(range(1 << 20))

    def checkout(created, source="tg_bot", interval="6month", status="active", copied=True, **over):
        """A completed checkout as Stripe keeps it -> (its subscription, its Checkout Session). Nothing here is real."""
        n = next(serial)
        metadata = {"tier": "starter", "billing_interval": interval, "classification": "browser"}
        if source is not None:
            metadata["utm_source"] = source
        recurring = {"interval": "month", "interval_count": 6 if interval == "6month" else 1}
        sub = {"id": "sub_synthetic_%d" % n, "customer": "cus_synthetic_%d" % n, "created": created, "status": status,
               "ended_at": None, "metadata": metadata if copied else {},
               "items": {"data": [{"price": {"unit_amount": 987654, "recurring": recurring}}]}}
        return dict(sub, **over), opened(created - 60, source, subscription=sub["id"], metadata=metadata)

    def opened(created, source="tg_bot", **over):
        """A Checkout Session somebody opened."""
        session = {"id": "cs_synthetic_%d" % next(serial), "created": created, "status": "expired",
                   "subscription": None, "metadata": {"tier": "starter", "utm_source": source},
                   "customer_details": {"email": "synthetic@example.invalid"}}
        return dict(session, **over)

    def read(checkouts=(), sessions=(), key_of=lambda: key, anchors=row, sandbox=False, at=now, **stripe):
        """One whole run against a fake Stripe -> (verdict, metrics, the requests it sent)."""
        fake = _FakeStripe([c[0] for c in checkouts], [c[1] for c in checkouts] + list(sessions), **stripe)
        verdict, metrics = run(at, json.dumps(anchors), sandbox, key_of, (fake,))
        printed.extend(emit(verdict, metrics))
        return verdict, metrics, fake.requests

    def query(request):
        return dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(request.full_url).query))

    def counts(metrics):
        return tuple(metrics["legs"]["paid_checkouts"][s] for s in SURFACES)

    # ── the pre-registration ──
    check("the window is the pre-registered one: 120 days, to 2027-04-13T15:31:23Z",
          lambda: end == 1807630283 and end - start == 120 * 86400)
    check("token -> exit code: PASS 0, FAIL 1, INDETERMINATE 3",
          lambda: EXIT_FOR == {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3})

    # ── PASS ──
    v, m, _ = read([checkout(epoch("2027-02-03T04:05:06Z"))])
    check("PASS: one Telegram 6-month checkout, with its date, surface, period, classification and status",
          lambda: v == "PASS" and m["paid"] == [{"date": "2027-02-03", "surface": "telegram", "period": "6month",
                                                 "classification": "browser", "status": "active"}]
          and m["six_month_share"] == 1.0)
    v, m, _ = read([checkout(mid, "welcome_page", "month"), checkout(mid, "welcome_page_x"), checkout(mid)])
    check("PASS: the welcome page counts by either form of its tag, beside Telegram; the 6-month share is 2 of 3",
          lambda: v == "PASS" and counts(m) == (1, 2) and m["six_month_share"] == 0.667)
    v, m, _ = read([checkout(start), checkout(end - 1)])
    check("the window's first and last seconds count", lambda: v == "PASS" and counts(m) == (2, 0))
    paid_statuses = ("active", "past_due", "canceled", "unpaid", "trialing", "paused")
    v, m, _ = read([checkout(mid, status=s) for s in paid_statuses])
    check("every status but the two counts, canceled ones included, and each row says which",
          lambda: v == "PASS" and counts(m) == (6, 0)
          and sorted(r["status"] for r in m["paid"]) == sorted(paid_statuses))
    v, m, sent = read([checkout(start)] + [checkout(mid + i, "landing") for i in range(2 * PAGE_ROWS + 5)])
    check("the one that counts is on the third page, and it is read",
          lambda: v == "PASS" and counts(m) == (1, 0) and sum("status" in query(r) for r in sent) == 3)
    v, m, _ = read([checkout(epoch("2027-01-09T22:00:00Z"))])
    check("a date is the Stripe dashboard's day, UTC+8", lambda: m["paid"][0]["date"] == "2027-01-10")

    # ── bought and undone within a day ──
    sold = epoch("2027-02-03T04:05:06Z")
    for lasted, seconds in (("10 minutes", 600), ("one second less than 24 h", 86399)):
        v, m, _ = read([checkout(sold, status="canceled", ended_at=sold + seconds)])
        check("FAIL: one that ended %s after its creation is listed with its date and surface, not counted" % lasted,
              lambda: v == "FAIL" and m["ended_within_24h"] == [{"date": "2027-02-03", "surface": "telegram"}]
              and m["paid"] == [] and m["six_month_share"] is None and m["legs"]["paid_checkouts"] == {
                  "verdict": "FAIL", "telegram": 0, "welcome": 0, "ended_within_24h": 1})
    for how, ended in (("ended exactly 24 h later", sold + 86400), ("ended 47 days later", sold + 47 * 86400),
                       ("has not ended", None)):
        v, m, _ = read([checkout(sold, status="canceled" if ended else "active", ended_at=ended)])
        check("PASS: one that %s counts" % how,
              lambda: v == "PASS" and counts(m) == (1, 0) and m["ended_within_24h"] == []
              and m["legs"]["paid_checkouts"]["ended_within_24h"] == 0)
    v, m, _ = read([checkout(sold, "landing", ended_at=sold + 600), checkout(start - 1, ended_at=start + 600),
                    checkout(sold, status="incomplete_expired", ended_at=sold + 600),
                    checkout(end, ended_at=end + 600)], ignore_created=True)
    check("FAIL: nothing is listed there that would not have counted anyway",
          lambda: v == "FAIL" and m["ended_within_24h"] == [])
    v, m, _ = read([checkout(sold), checkout(sold, "welcome_page", ended_at=sold + 600, items=None),
                    checkout(start, "welcome_page", ended_at=start + 600)])
    check("beside one that counts, each is listed, oldest first, and needs no readable price",
          lambda: v == "PASS" and counts(m) == (1, 0) and m["six_month_share"] == 1.0
          and m["ended_within_24h"] == [{"date": "2026-12-14", "surface": "welcome"},
                                        {"date": "2027-02-03", "surface": "welcome"}])

    # ── where the source is ──
    v, m, _ = read([checkout(epoch("2027-02-03T04:05:06Z"), interval="month", copied=False, items=None)])
    check("a subscription without the checkout's copy is read from its session: source, period, classification",
          lambda: v == "PASS" and m["paid"] == [{"date": "2027-02-03", "surface": "telegram", "period": "month",
                                                 "classification": "browser", "status": "active"}])
    v, m, _ = read([checkout(mid, "landing", copied=False)], [opened(mid)])
    check("the session read is that subscription's own, never another's", lambda: v == "FAIL")
    v, m, sent = read([checkout(mid, None)])
    check("a copy that names no source is the answer: no session is looked up",
          lambda: v == "FAIL" and not [r for r in sent if "subscription" in query(r)])
    v, m, _ = read([(checkout(mid, copied=False)[0], opened(mid, "landing"))])
    check("a subscription with no copy and no session does not count", lambda: v == "FAIL")
    blank = checkout(mid, copied=False)[0]
    v, m, _ = read([checkout(mid)], [opened(mid, metadata=None), opened(mid, subscription=blank["id"], metadata=None)])
    check("a session whose metadata is null, as Stripe allows, names no source and blocks nothing",
          lambda: v == "PASS" and m["legs"]["opened_checkouts"]["telegram"] == 1)
    v, m, _ = read([(blank, opened(mid, subscription=blank["id"], metadata=None))])
    check("nor does one found for a subscription without the copy", lambda: v == "FAIL")
    v, m, _ = read([checkout(mid)], [{k: value for k, value in opened(mid).items() if k != "metadata"}])
    check("INDETERMINATE: a session without the field at all", lambda: v == "INDETERMINATE" and "metadata" in m["reason"])
    sub, session = checkout(mid, copied=False)
    v, m, _ = read([(sub, session)], [dict(session, id="cs_synthetic_twin")])
    check("INDETERMINATE: one subscription with two sessions", lambda: v == "INDETERMINATE")

    # ── the period ──
    bare = {"metadata": {"tier": "starter", "utm_source": "tg_bot"}}
    v, m, _ = read([checkout(mid, **bare), checkout(mid + 86400, interval="month", **bare)])
    check("no billing_interval: the price's own period, 6 x month and 1 x month",
          lambda: [r["period"] for r in m["paid"]] == ["6month", "month"])
    v, m, _ = read([checkout(mid, items=checkout(mid, interval="month")[0]["items"])])
    check("the period is what the checkout asked for, even after the subscriber switched plans",
          lambda: m["paid"][0]["period"] == "6month")
    v, m, _ = read([checkout(mid, items={"data": []}, **bare)])
    check("INDETERMINATE: a counted row whose period cannot be read",
          lambda: v == "INDETERMINATE" and "price" in m["reason"])
    v, m, _ = read([checkout(mid), checkout(mid, "landing", items=None)])
    check("a row that does not count needs no readable price", lambda: v == "PASS" and counts(m) == (1, 0))

    # ── FAIL ──
    v, m, _ = read()
    check("FAIL: nobody at all",
          lambda: v == "FAIL" and m["paid"] == [] and m["six_month_share"] is None and counts(m) == (0, 0))
    v, m, _ = read([checkout(start - 1), checkout(end)], ignore_created=True)
    check("FAIL: one second outside each edge, even if Stripe's own filter let both through", lambda: v == "FAIL")
    v, m, _ = read([checkout(mid, status=s) for s in ("incomplete", "incomplete_expired")])
    check("FAIL: a first payment that never went through is not a paid checkout", lambda: v == "FAIL")
    v, m, _ = read([checkout(mid, s) for s in ("landing", "tg_bot_2", "TG_BOT", "welcome", "x_welcome_page", None)])
    check("FAIL: no other source counts, however close its name", lambda: v == "FAIL")

    # ── INDETERMINATE: Stripe ──
    def answers(status, body=b"{}", nth=1, **headers):
        return lambda n, request: (status, body, headers) if n == nth else None

    for status in (401, 403, 429, 500):
        v, m, _ = read([checkout(mid)], answer=answers(status, b'{"error":{"message":"LEAK"}}'))
        check("INDETERMINATE: Stripe answers %d, and its words are not repeated" % status,
              lambda: v == "INDETERMINATE" and "HTTP %d" % status in m["reason"] and "LEAK" not in metrics_json(m))
    v, m, _ = read([checkout(mid + i) for i in range(PAGE_ROWS + 1)], answer=answers(500, nth=2))
    check("INDETERMINATE: the second page fails, whatever the first one held",
          lambda: v == "INDETERMINATE" and "paid" not in m)
    v, m, sent = read([checkout(mid)], answer=answers(500, nth=2))
    check("INDETERMINATE: the list of opened sessions fails",
          lambda: v == "INDETERMINATE" and "/sessions" in m["reason"])

    def unreachable(n, request):
        raise urllib.error.URLError("synthetic")

    v, m, _ = read([checkout(mid)], answer=unreachable)
    check("INDETERMINATE: Stripe cannot be reached", lambda: v == "INDETERMINATE" and "URLError" in m["reason"])
    for what, body in (("cut short", b'{"object":"list","data":[{"id":"su'),
                       ("that is not a list", b'{"object":"list"}'),
                       ("that does not say whether more follow", b'{"data":[]}'),
                       ("that names another but holds no row to follow", b'{"data":[],"has_more":true}')):
        v, m, _ = read(answer=answers(200, body))
        check("INDETERMINATE: a page %s" % what, lambda: v == "INDETERMINATE")
    endless = json.dumps({"data": [checkout(mid, "landing")[0]], "has_more": True}).encode()
    v, m, sent = read(answer=lambda n, request: (200, endless, {}))
    check("INDETERMINATE: more pages than it will read",
          lambda: v == "INDETERMINATE" and len(sent) == MAX_PAGES and "pages" in m["reason"])
    for name, value in (("created", "1799000000"), ("status", None), ("metadata", []), ("ended_at", "1799000000"),
                        ("ended_at", 1799000000.5), ("ended_at", False)):
        body = json.dumps({"data": [dict(checkout(mid)[0], **{name: value})], "has_more": False}).encode()
        v, m, _ = read(answer=answers(200, body))
        check("INDETERMINATE: a subscription whose `%s` is %r" % (name, value),
              lambda: v == "INDETERMINATE" and name in m["reason"])
    without = {k: value for k, value in checkout(mid)[0].items() if k != "ended_at"}
    v, m, _ = read(answer=answers(200, json.dumps({"data": [without], "has_more": False}).encode()))
    check("INDETERMINATE: a subscription without `ended_at`: null there is an answer, a missing one is not",
          lambda: v == "INDETERMINATE" and "ended_at" in m["reason"])
    v, m, sent = read([checkout(mid)], answer=answers(302, Location=CHECKOUT_SESSIONS))
    check("INDETERMINATE: a redirect is not followed, so the key is never sent on",
          lambda: v == "INDETERMINATE" and "HTTP 302" in m["reason"] and len(sent) == 1)

    # ── the key ──
    def container(stdout=b"", fault=None):
        def docker(argv, **kwargs):
            asked.append(argv)
            if fault:
                raise fault
            return subprocess.CompletedProcess(argv, 0, stdout)
        return lambda: container_key(docker)

    asked = []
    no_key = {"docker is not there": container(fault=FileNotFoundError()),
              "docker hangs": container(fault=subprocess.TimeoutExpired("docker", 30)),
              "the container or the variable is gone": container(b""),
              "it is a test-mode key": container(key.replace("live", "test").encode())}
    for why, key_of in no_key.items():
        v, m, sent = read([checkout(mid)], key_of=key_of)
        check("INDETERMINATE: no key, because %s; Stripe is not asked" % why,
              lambda: v == "INDETERMINATE" and "key" in m["reason"] and not sent)
    v, m, sent = read([checkout(mid), checkout(mid, copied=False)], key_of=container(key.encode() + b"\n"))
    check("every request is a GET to one of the two lists, with the key and the pinned version",
          lambda: v == "PASS" and len(sent) == 3 and all(
              r.get_method() == "GET" and r.full_url.split("?")[0] in (SUBSCRIPTIONS, CHECKOUT_SESSIONS)
              and r.get_header("Authorization") == "Bearer " + key and r.get_header("Stripe-version") == STRIPE_VERSION
              for r in sent))

    def canary():
        here = os.path.dirname(os.path.abspath(__file__))
        with open(os.path.join(here, "stripe-webhook-events-canary.sh"), encoding="utf-8") as fh:
            return fh.read()

    check("the key is read exactly as stripe-webhook-events-canary.sh, beside this file, reads it",
          lambda: asked[-1] == ["docker", "exec", CONTAINER, "printenv", "STRIPE_SECRET_KEY"]
          and "\nMCP=%s\n" % CONTAINER in canary() and 'docker exec "$MCP" printenv STRIPE_SECRET_KEY' in canary())

    def quotes_the_key(n, request):
        raise RuntimeError("Invalid header value %r" % request.get_header("Authorization"))

    v, m, _ = read(answer=quotes_the_key)
    check("a fault that quotes the key is reported by its type alone",
          lambda: v == "INDETERMINATE" and m["reason"] == "fault RuntimeError")

    # ── the anchors ──
    v, m, sent = read([checkout(mid)], anchors=dict(row, window_end="2027-05-13T15:31:23Z"))
    check("a registry row that moves the window is refused, naming the key; Stripe is not asked",
          lambda: v == "INDETERMINATE" and "window_end" in m["reason"] and not sent)
    check("so are a row with an unknown anchor and one with none",
          lambda: [read(anchors=a)[0] for a in (dict(row, surface="x"), {}, [])] == ["INDETERMINATE"] * 3)
    moved = {SANDBOX_KEY: {"window_start": "2027-01-01T00:00:00Z", "window_end": "2027-01-02T00:00:00Z"}}
    inside, outside = checkout(epoch("2027-01-01T12:00:00Z")), checkout(epoch("2027-01-03T12:00:00Z"))
    v, m, sent = read([inside, outside], anchors=dict(row, **moved))
    check("a sandbox override without --sandbox is refused",
          lambda: v == "INDETERMINATE" and "--sandbox" in m["reason"] and not sent)
    v, m, _ = read([inside, outside], anchors=dict(row, **moved), sandbox=True)
    check("under --sandbox the window moves, and the metrics show the one that was read",
          lambda: v == "PASS" and counts(m) == (1, 0) and m["sandbox"] is True
          and m["window_end"] == "2027-01-02T00:00:00Z")
    bad = ({"t5_live_at": "x"}, [], {"window_end": "2027-01-02"}, {"window_end": WINDOW_START}, {"window_start": None})
    check("a sandbox can move the window only, and only to two UTC times in order",
          lambda: {read(anchors=dict(row, **{SANDBOX_KEY: o}), sandbox=True)[0] for o in bad} == {"INDETERMINATE"})
    v, m, sent = read([checkout(mid)], at=end - 1)
    check("INDETERMINATE: the window is still open; Stripe is not asked",
          lambda: v == "INDETERMINATE" and "open" in m["reason"] and not sent)
    check("t5_live_at is reported when it is a UTC time inside the window",
          lambda: read()[1]["t5_live_at"] == row["t5_live_at"])
    v, m, _ = read([checkout(mid)], anchors=ANCHORS)
    check("t5_live_at missing reads null and leaves the verdict alone",
          lambda: v == "PASS" and m["t5_live_at"] is None)
    for t5 in ("yesterday", 5, "2026-12-14T15:31:22Z", WINDOW_END):
        v, m, _ = read([checkout(mid)], anchors=dict(row, t5_live_at=t5))
        check("so does %r, which is not a UTC time inside the window" % t5,
              lambda: v == "PASS" and m["t5_live_at"] is None)

    # ── what it reports ──
    v, m, _ = read((), [opened(start), opened(mid), opened(mid, "welcome_page"), opened(mid, "landing"),
                        opened(start - 1), opened(end)], ignore_created=True)
    check("sessions opened in the window are counted per surface and labelled unverified; they are never a PASS",
          lambda: v == "FAIL" and m["legs"]["opened_checkouts"] == {
              "verdict": "REPORTED", "label": "unverified: any GET of /signup?plan= opens one",
              "telegram": 2, "welcome": 1})
    v, m, _ = read([checkout(mid + i, "tg_bot" if i % 2 else "welcome_page") for i in range(300)])
    check("the metrics stay within 4 KiB: the counts are whole, and the rows not listed are counted",
          lambda: v == "PASS" and counts(m) == (150, 150) and len(metrics_json(m)) <= METRICS_MAX_BYTES
          and m["paid_not_listed"] > 0 and len(m["paid"]) + m["paid_not_listed"] == 300)
    for kept in (200, 2):
        v, m, _ = read([checkout(mid + i, ended_at=None if i < kept else mid + i + 600) for i in range(300)])
        check("so do they with two long lists, %d rows that count and %d that ended early" % (kept, 300 - kept),
              lambda: v == "PASS" and len(metrics_json(m)) <= METRICS_MAX_BYTES and counts(m) == (kept, 0)
              and m["legs"]["paid_checkouts"]["ended_within_24h"] == 300 - kept
              and len(m["paid"]) + m.get("paid_not_listed", 0) == kept and len(m["paid"]) >= 2
              and len(m["ended_within_24h"]) + m["ended_within_24h_not_listed"] == 300 - kept
              and len(m["ended_within_24h"]) >= 2)
    reserved = ("read_id", "wave", "not_before", "expires_at", "attempt", "expired", "script", "duration_s",
                "runner_reason")
    check("the metrics use none of the runner's own keys", lambda: not [k for k in m if k in reserved])
    out = emit(v, m)
    check("the output is one metrics line, then one verdict line",
          lambda: len(out) == 2 and "\n" not in "".join(out) and out[1] == "OWED_READ_VERDICT=" + v
          and json.loads(out[0][len("OWED_READ_METRICS="):]) == m)
    check("nothing any scenario printed holds the key, an id, an email or an amount",
          lambda: len(printed) > 100 and not [s for s in (key,) + secrets_of_a_row if s in "\n".join(printed)])

    n = len(ran)
    ok = not failures and n >= _SELF_TEST_MIN_CHECKS
    if n < _SELF_TEST_MIN_CHECKS:
        print("  [FAIL] VACUITY: %d check(s) ran, floor is %d" % (n, _SELF_TEST_MIN_CHECKS))
    token = "PASS" if ok else "FAIL"
    print("SELF-TEST: %s (%d check(s) ran, floor %d, %d failure(s))" % (token, n, _SELF_TEST_MIN_CHECKS, len(failures)))
    print("SELF_TEST_VERDICT=%s — %d checks" % (token, n))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
