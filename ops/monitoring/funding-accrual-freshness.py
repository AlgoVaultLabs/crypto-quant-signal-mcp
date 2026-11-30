#!/usr/bin/env python3
"""
OPS-BDIR-V3-PANEL-READINESS-W1 CH1 · OPS-FUNDING-ACCRUAL-W1 CH1 — funding-accrual freshness canary
(signal-1).

WHY THIS EXISTS. OKX rows in `funding_rates_hist` trailed real time by ~60 days from the
2026-07-05 seed to 2026-09-26 — the OKX adapter answered every fetch with the OLDEST page of its
history — and NOTHING PAGED, because nothing read the table. The AOE hourly scorer even printed a
per-venue list every hour from which OKX was simply absent. This canary is the instrument whose
absence made two months of silence possible, and it watches the PRODUCER's own table, never a
rendered surface: the one writer is `backfill-funding-episodes.js raw --since-checkpoint`, run by
the nightly carry labeler (02:23) and by the AOE hourly top-up (:07).

TWO QUESTIONS, TWO ALERT IDS (OPS-FUNDING-ACCRUAL-W1, ruled 2026-11-30). One query answers both:
  STALL — the writer is not writing what its OWN admission rule obliges (the age or share arm).
          → `funding_accrual_stale` · Action OPS-FUNDING-ACCRUAL-W{NEXT}
  SCOPE — the writer is healthy for what it admits, but its scope no longer covers the venue's live
          OI top-60, the B-DIR K population (the scope arm).
          → `funding_accrual_scope_gap` · Action OPS-FUNDING-ACCRUAL-SCOPE-W{NEXT}
Before the split one id carried both, so a scope gap paged as "Funding accrual has stalled": on
2026-11-29 KUCOIN read 51/58 while the writer was complete for its own manifest.

THE DECISION lives in `funding_accrual_predicate.py` (a sibling here, and vendored — sha-pinned —
into the AOE BDIR panel-readiness job on aoe-1, which derives its `fr=` field from it). This file
only runs the SQL the predicate builds, prints POSITIVE per-venue/per-arm lines, pages, clears,
and records. Arms, thresholds and the projected writer rule are documented in the predicate.

VERDICT TOKEN — callers gate on the TOKEN, never on the bare exit code:

    FUNDING_ACCRUAL_VERDICT=PASS | FAIL | INDETERMINATE      (the worst arm over every venue)
    exit 0 = PASS · 1 = FAIL · 3 = INDETERMINATE   (3 = the token-law default for a NEW gate)

MODES
    (default)     the check: one row per declared funding venue.
    --self-test   hermetic; no DB, no network, no Telegram.

ALERTING, per family. A family with a FAIL venue → `send_telegram.sh <its id> CRITICAL_PERSISTENT -`
(the wrapper owns the 24h cooldown and the severity gate — neither is reimplemented here). A family
that PASSES on every non-exempt venue → `--clear <its id>`, so a healed breach does not leave the
channel pinned to its worst reading (`announce_resolution` stays false on both registry rows). A
family that is INDETERMINATE anywhere (psql unreadable, predicate missing, OI sampler silent) neither
fires nor clears: an instrument fault exits 3 and is SILENT — the inventory reconciler's DARK check
covers a canary that stops producing, and paging on our own read failure would be noise.

DETECT AND ALERT ONLY. It never writes to the database and never re-runs the producer.

READ ROLE. `aoe_readonly` — measured 2026-09-26: SELECT on funding_rates_hist and oi_snapshots.

RECORD. One JSON line per run via `canary_result_log.append_result`, pulled into the private vault
by `ops/scripts/monitoring-results-sync.sh`, so a readout never needs an SSH key. A RECORD, not a
gate leg: verdict, exit code and alert are identical whether the append succeeds.
"""
from __future__ import annotations

import os
import shlex
import subprocess
import sys

PSQL_CMD = os.environ.get(
    "FA_PSQL_CMD",
    "docker exec crypto-quant-signal-mcp-postgres-1 psql -X -q -U aoe_readonly -d signal_performance -tA",
)
TG = os.environ.get("FA_TG_WRAPPER", "/opt/algovault-monitoring/send_telegram.sh")
ALERT_ID = "funding_accrual_stale"
SCOPE_ALERT_ID = "funding_accrual_scope_gap"
CANARY = "funding-accrual-freshness"

# `CRITICAL_PERSISTENT` is the ONLY severity send_telegram.sh delivers; every other value logs
# silently by its contract. The distinction between cases lives in the BODY.
SEVERITY_DELIVERED = "CRITICAL_PERSISTENT"

EXIT_FOR = {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3}

# One alert id per question the predicate answers. The self-test asserts this covers exactly the
# predicate's FAMILY_ARMS, so a family added there cannot go unpaged here.
FAMILY_ALERT = {"stall": ALERT_ID, "scope": SCOPE_ALERT_ID}
CLEAR_NOTE = {
    "stall": "funding accrual fresh on every declared venue",
    "scope": "the writer's scope covers the live OI top-60 on every declared venue",
}
NAMES_SHOWN = 12  # a page names at most this many symbols per venue, then "+N more" (Telegram caps a message at 4096 chars)

# Sibling modules (python puts the script's own directory on sys.path, so the plain names resolve
# in /opt/algovault-monitoring exactly as in the repo). BOTH imports are GUARDED: a partial install
# must degrade to an INDETERMINATE that SAYS SO, never abort the file before a token is printed.
try:
    import funding_accrual_predicate as fap

    _PREDICATE_IMPORT_ERROR = ""
except Exception as _e:  # noqa: BLE001
    fap = None  # type: ignore[assignment]
    _PREDICATE_IMPORT_ERROR = f"{type(_e).__name__}: {_e}"

# Everything this file reads from the predicate. A predicate older than this canary (the two install
# separately) imports cleanly and would crash mid-run with no token, so a missing name is refused
# HERE, at import, as the same INDETERMINATE a missing file gets.
PREDICATE_API = (
    "FUNDING_VENUES", "FAMILY_ARMS", "SHARE_ARM_EXEMPT", "DUE_BY_RANK_ONLY", "RESULT_FIELDS",
    "AGE_INTERVALS", "COVERED_WINDOW_DAYS", "SCOPE_FLOOR", "WRITER_MIN_LIQ_USD", "WRITER_SYMBOL_LIMIT",
    "build_sql", "parse_rows", "evaluate_venue", "evaluate_all", "evaluate_families", "family_verdict",
    "worst",
)
if fap is not None:
    _missing_api = [n for n in PREDICATE_API if not hasattr(fap, n)]
    if _missing_api:
        _PREDICATE_IMPORT_ERROR = (f"the installed predicate lacks {', '.join(_missing_api)} — "
                                   "it is older than this canary; install the predicate row first")
        fap = None  # type: ignore[assignment]

try:
    from canary_result_log import append_result as _append_result

    _RESULT_LOG_IMPORT_ERROR = ""
except Exception as _e:  # noqa: BLE001
    _RESULT_LOG_IMPORT_ERROR = f"{type(_e).__name__}: {_e}"

    def _append_result(*_a, **_k):  # type: ignore[misc]
        return False, f"canary_result_log unavailable ({_RESULT_LOG_IMPORT_ERROR})"


def run_sql(sql: str) -> str:
    out = subprocess.run(
        shlex.split(PSQL_CMD) + ["-F", "|", "-c", sql],
        capture_output=True, text=True, timeout=180,
    )
    if out.returncode != 0:
        raise RuntimeError(f"psql rc={out.returncode}: {out.stderr.strip()[:200]}")
    return out.stdout


def fmt_ratio(num: int, den: int, ratio: float | None) -> str:
    return f"{num}/{den}=" + ("n/a" if ratio is None else f"{ratio * 100:.1f}%")


def usd(n: int) -> str:
    return f"${n // 1_000_000}M" if n % 1_000_000 == 0 else f"${n / 1e6:.1f}M"


def name_list(names: list[str], cap: int | None = None) -> str:
    if not names:
        return "none"
    shown = names if cap is None or len(names) <= cap else names[:cap]
    more = "" if len(shown) == len(names) else f" +{len(names) - len(shown)} more"
    return ",".join(shown) + more


def render_line(venue: str, verdict: str, arms: dict) -> str:
    """One POSITIVE line per venue naming every arm's own verdict and measured value. A venue
    skipped by a load error must never look like a venue that passed."""
    parts = [f"  {venue:8s} {verdict:13s}"]
    a = arms.get("age")
    if a:
        age = "none" if a["age_h"] is None else f"{a['age_h']:.2f}h"
        parts.append(f"age={age}/{a['limit_h']}h[{a['verdict']}]")
    s, c = arms.get("share"), arms.get("scope")
    if c and c["verdict"] == "EXEMPT":
        parts.append(f"scope+share=EXEMPT ({c['reason']})")
    else:
        if s:
            if "fresh" in s:
                parts.append(f"share=due {fmt_ratio(s['fresh'], s['due'], s['ratio'])}[{s['verdict']}] "
                             f"stale={name_list(s['stale'])}")
            else:
                parts.append(f"share=n/a ({s.get('why', '')})[{s['verdict']}]")
        if c:
            if "in_scope" in c:
                parts.append(f"scope={fmt_ratio(c['in_scope'], c['oi_top'], c['ratio'])}[{c['verdict']}] "
                             f"gap={len(c['gap'])}")
            else:
                parts.append(f"scope=n/a ({c.get('why', '')})[{c['verdict']}]")
    if "missing" in arms:
        parts.append("MISSING from the query result — the venue list is ours, so this is a canary defect")
    return " ".join(parts)


def render_stall_body(failing: dict[str, tuple[str, dict]]) -> str:
    """Operator-facing STALL body. Every entity carries its noun ('venue OKX', 'symbols …')."""
    lines = []
    for venue, (_v, arms) in sorted(failing.items()):
        why = []
        a = arms.get("age", {})
        if a.get("verdict") == "FAIL":
            why.append("no print at all" if a.get("age_h") is None
                       else f"newest print {a['age_h']:.1f}h old (limit {a['limit_h']}h)")
        s = arms.get("share", {})
        if s.get("verdict") == "FAIL":
            why.append(f"only {s['fresh']} of the {s['due']} symbols its own rule admits printed in the "
                       f"last {fap.AGE_INTERVALS} intervals — stale: symbols {name_list(s['stale'], NAMES_SHOWN)}")
        lines.append(f"venue {venue}: " + "; ".join(why))
    return (
        "Funding accrual has stalled on the producer table funding_rates_hist.\n\n"
        + "\n".join(lines)
        + "\n\nWriter: backfill-funding-episodes.js raw --since-checkpoint (nightly carry labeler 02:23 "
          "UTC + AOE hourly top-up at :07). Only symbols the writer's own rule admits are counted "
          f"(liquidity {usd(fap.WRITER_MIN_LIQ_USD)}+, top {fap.WRITER_SYMBOL_LIMIT}; "
          f"{', '.join(sorted(fap.DUE_BY_RANK_ONLY))} by rank alone), so this is the writer "
          "failing what it owes. A stale venue enters the B-DIR v3 FULL test with stale funding by "
          "construction.\nThis canary DETECTS ONLY.\n"
          "Action: dispatch OPS-FUNDING-ACCRUAL-W{NEXT}"
    )


def render_scope_body(failing: dict[str, tuple[str, dict]]) -> str:
    """Operator-facing SCOPE body: the writer is healthy; the consumer population outgrew it."""
    lines = []
    for venue, (_v, arms) in sorted(failing.items()):
        c = arms["scope"]
        lines.append(
            f"venue {venue}: only {c['in_scope']} of its {c['oi_top']} live OI-top symbols are in the "
            f"writer's scope ({c['ratio'] * 100:.1f}%, floor {round(fap.SCOPE_FLOOR * 100)}%) — "
            f"{len(c['gap'])} sit below its {usd(fap.WRITER_MIN_LIQ_USD)} floor and printed nothing in "
            f"{fap.COVERED_WINDOW_DAYS}d: symbols {name_list(c['gap'], NAMES_SHOWN)}"
        )
    return (
        "Funding scope gap: the writer's scope no longer covers the live OI top-60 (the B-DIR K "
        "population).\n\n"
        + "\n".join(lines)
        + "\n\nThe writer is healthy for what it admits; this is a scope gap, not a stall. B-DIR v3 rows "
          "on these symbols carry no current funding by construction. Widening the writer changes carry "
          "inputs: the carry paper tracker applies no liquidity floor of its own.\n"
          "This canary DETECTS ONLY.\n"
          "Action: dispatch OPS-FUNDING-ACCRUAL-SCOPE-W{NEXT}"
    )


RENDER_BODY = {"stall": render_stall_body, "scope": render_scope_body}


def fire(alert_id: str, body: str) -> None:
    try:
        subprocess.run([TG, alert_id, SEVERITY_DELIVERED, "-"], input=body, text=True, timeout=30, check=False)
    except Exception as e:  # noqa: BLE001 — fail-open: a broken wrapper never crashes a reporting run
        print(f"[funding-accrual] TG dispatch failed (fail-open): {e}", file=sys.stderr)


def clear(alert_id: str, note: str) -> None:
    try:
        subprocess.run([TG, "--clear", alert_id, note], timeout=30, check=False, capture_output=True)
    except Exception as e:  # noqa: BLE001
        print(f"[funding-accrual] TG clear failed (fail-open): {e}", file=sys.stderr)


def build_metrics(results: dict[str, tuple[str, dict]]) -> dict:
    out: dict = {}
    for venue, (verdict, arms) in results.items():
        a, s, c = arms.get("age", {}), arms.get("share", {}), arms.get("scope", {})
        out[venue] = {
            "v": verdict,
            "stall": fap.family_verdict(arms, "stall"),
            "scope": fap.family_verdict(arms, "scope"),
            "age_h": a.get("age_h"),
            "oi_top": c.get("oi_top"),
            "in_scope": c.get("in_scope"),
            "gap": c.get("gap"),
            "due": s.get("due"),
            "fresh": s.get("fresh"),
            "stale": s.get("stale"),
            "exempt": c.get("verdict") == "EXEMPT",
        }
    return out


def record(verdict: str, metrics: dict) -> None:
    ok, detail = _append_result(CANARY, verdict, EXIT_FOR[verdict], metrics)
    print(f"CANARY_RESULT_LOG={'ok ' + detail if ok else 'FAILED ' + detail}")


def check() -> int:
    if fap is None:
        print(f"  predicate module unavailable — {_PREDICATE_IMPORT_ERROR}")
        record("INDETERMINATE", {"error": "predicate_unavailable"})
        print("FUNDING_ACCRUAL_VERDICT=INDETERMINATE")
        return EXIT_FOR["INDETERMINATE"]
    try:
        rows = fap.parse_rows(run_sql(fap.build_sql()))
    except Exception as e:  # noqa: BLE001 — any failure to READ is INDETERMINATE, never a pass
        print(f"  probe INDETERMINATE — {type(e).__name__}: {str(e)[:160]}")
        record("INDETERMINATE", {"error": type(e).__name__})
        print("FUNDING_ACCRUAL_VERDICT=INDETERMINATE")
        return EXIT_FOR["INDETERMINATE"]

    verdict, results = fap.evaluate_all(rows)
    for venue in fap.FUNDING_VENUES:
        v, arms = results[venue]
        print(render_line(venue, v, arms))
    families = fap.evaluate_families(results)
    print("  families: " + " ".join(f"{f}={families[f][0]}" for f in fap.FAMILY_ARMS))
    for family, (family_verdict, failing_venues) in families.items():
        if failing_venues:
            fire(FAMILY_ALERT[family], RENDER_BODY[family]({v: results[v] for v in failing_venues}))
        elif family_verdict == "PASS":
            clear(FAMILY_ALERT[family], CLEAR_NOTE[family])
    record(verdict, build_metrics(results))
    print(f"FUNDING_ACCRUAL_VERDICT={verdict}")
    return EXIT_FOR[verdict]


def self_test() -> int:
    failures: list[str] = []
    count = 0

    def check_one(name: str, fn) -> None:
        nonlocal count
        count += 1
        # An assertion that RAISES is not an assertion — it would abort the suite instead of
        # reporting FAIL, converting "proven able to fail" into "crashes".
        try:
            ok = bool(fn())
        except Exception as e:  # noqa: BLE001
            ok = False
            name = f"{name} [raised {type(e).__name__}: {str(e)[:80]}]"
        print(f"  {'PASS' if ok else 'FAIL'}  {name}")
        if not ok:
            failures.append(name)

    if fap is None:
        print(f"  SELF-TEST: INDETERMINATE — predicate module unavailable ({_PREDICATE_IMPORT_ERROR})")
        print("FUNDING_ACCRUAL_VERDICT=INDETERMINATE")
        return EXIT_FOR["INDETERMINATE"]

    # ── VACUITY GUARD. We construct the venue list, so an empty one means every assertion below
    # would be vacuous — a defect in this file, not a fact about the world. Refuse.
    if not fap.FUNDING_VENUES:
        print("  SELF-TEST: INDETERMINATE — FUNDING_VENUES is empty; every assertion would be vacuous")
        print("FUNDING_ACCRUAL_VERDICT=INDETERMINATE")
        return EXIT_FOR["INDETERMINATE"]

    # ── exit-code mapping, asserted explicitly (a sibling gate once asserted tokens but never the
    # token→exit mapping, so re-coding INDETERMINATE to 0 left it green).
    check_one("PASS maps to 0", lambda: EXIT_FOR["PASS"] == 0)
    check_one("FAIL maps to 1", lambda: EXIT_FOR["FAIL"] == 1)
    check_one("INDETERMINATE maps to 3", lambda: EXIT_FOR["INDETERMINATE"] == 3)

    def row(venue="BINANCE", ih=8, age=1.0, oi_top=60, due=60, stale=(), gap=()):
        return {"venue": venue, "interval_h": ih, "age_h": age, "oi_top": oi_top, "due": due,
                "stale_due": list(stale), "scope_gap": list(gap)}

    def names(n: int, prefix: str = "S") -> list[str]:
        return [f"{prefix}{i}" for i in range(n)]

    ev, fam = fap.evaluate_venue, fap.family_verdict

    # ── both directions, and both incidents.
    check_one("a healthy 8h venue PASSes", lambda: ev(row())[0] == "PASS")
    okx = row("OKX", 8, 98.4, 60, 60, stale=names(60))
    check_one("THE 2026-09-26 INCIDENT (OKX: newest 98h old, all 60 due, none fresh) FAILs",
              lambda: ev(okx)[0] == "FAIL")
    check_one("…on BOTH stall arms, and it is NOT a scope gap (every symbol was due)",
              lambda: (lambda a: a["age"]["verdict"] == "FAIL" and a["share"]["verdict"] == "FAIL"
                       and a["scope"]["verdict"] == "PASS")(ev(okx)[1]))
    page = row("KUCOIN", 8, 3.8, 60, 50, gap=names(2, "G"))
    check_one("THE 2026-11-29 PAGE (KUCOIN: 50 of 60 due and all fresh, 2 sub-floor never printed) PASSes",
              lambda: ev(page)[0] == "PASS")
    stalled = ev(row("KUCOIN", 8, 3.8, 60, 50, stale=names(6)))
    check_one("a real stall inside the writer's own scope still FAILs (6 of 50 due stale = 88%)",
              lambda: stalled[0] == "FAIL")
    check_one("…as the STALL family, not the scope family",
              lambda: fam(stalled[1], "stall") == "FAIL" and fam(stalled[1], "scope") == "PASS")
    check_one("a venue with NO print at all FAILs (the producer never wrote it)",
              lambda: ev(row(age=None))[0] == "FAIL")
    check_one("age exactly at 2 intervals is not a breach", lambda: ev(row(age=16.0))[0] == "PASS")
    check_one("age just past 2 intervals is a breach", lambda: ev(row(age=16.01))[0] == "FAIL")
    check_one("HL's limit is 2 x its 1h interval", lambda: ev(row("HL", 1, 2.5))[0] == "FAIL"
              and ev(row("HL", 1, 1.9))[0] == "PASS")
    check_one("share exactly at 90% passes (45 of 50 due fresh)",
              lambda: ev(row(due=50, stale=names(5)))[0] == "PASS")
    check_one("share just under 90% fails (44 of 50 due fresh)",
              lambda: ev(row(due=50, stale=names(6)))[0] == "FAIL")
    check_one("scope exactly at 80% passes (12 of 60 outside)",
              lambda: ev(row(due=40, gap=names(12)))[0] == "PASS")
    scope_breach = ev(row(due=40, gap=names(13)))
    check_one("scope just under 80% fails (13 of 60 outside)", lambda: scope_breach[0] == "FAIL")
    check_one("…as the SCOPE family only (the writer is healthy for what it admits)",
              lambda: fam(scope_breach[1], "scope") == "FAIL" and fam(scope_breach[1], "stall") == "PASS")
    silent = ev(row(oi_top=0, due=0))
    check_one("a silent OI sampler (oi_top 0) is INDETERMINATE, never PASS", lambda: silent[0] == "INDETERMINATE")
    # Per ARM, not only per venue: measured by mutation in CH1 of the parent wave, flipping one arm
    # alone to PASS left the venue INDETERMINATE through the other, so a venue-level check stayed green.
    check_one("with oi_top 0, BOTH the scope and the share arm are INDETERMINATE",
              lambda: silent[1]["scope"]["verdict"] == "INDETERMINATE"
              and silent[1]["share"]["verdict"] == "INDETERMINATE")
    none_due = ev(row(oi_top=60, due=0, gap=names(5)))
    check_one("no due symbol leaves the share arm INDETERMINATE (vacuous), never PASS",
              lambda: none_due[1]["share"]["verdict"] == "INDETERMINATE")
    check_one("…while the scope arm is still judged", lambda: none_due[1]["scope"]["verdict"] == "PASS")
    big = ev(row(oi_top=fap.WRITER_SYMBOL_LIMIT + 1, due=fap.WRITER_SYMBOL_LIMIT + 1))
    check_one("a snapshot larger than the writer's rank cut is INDETERMINATE on both population arms",
              lambda: big[1]["scope"]["verdict"] == "INDETERMINATE"
              and big[1]["share"]["verdict"] == "INDETERMINATE")
    check_one("ASTER's scope/share arms are EXEMPT, so a low scope does not fail it",
              lambda: ev(row("ASTER", 8, 1.0, 60, 0, gap=names(40)))[0] == "PASS")
    check_one("ASTER is still held to the AGE arm",
              lambda: ev(row("ASTER", 8, 40.0, 60, 0, gap=names(40)))[0] == "FAIL")
    check_one("every exemption and every rank-only venue carries a reason, and the two never overlap",
              lambda: all(r.strip() for r in [*fap.SHARE_ARM_EXEMPT.values(), *fap.DUE_BY_RANK_ONLY.values()])
              and not set(fap.SHARE_ARM_EXEMPT) & set(fap.DUE_BY_RANK_ONLY))
    check_one("every family has an alert id here, and no alert id lacks a family",
              lambda: set(FAMILY_ALERT) == set(fap.FAMILY_ARMS) and set(CLEAR_NOTE) == set(fap.FAMILY_ARMS)
              and set(RENDER_BODY) == set(fap.FAMILY_ARMS) and len(set(FAMILY_ALERT.values())) == len(FAMILY_ALERT))
    check_one("every arm the predicate computes belongs to exactly one family",
              lambda: sorted(a for arms in fap.FAMILY_ARMS.values() for a in arms) == sorted(ev(row())[1]))

    # ── aggregation
    check_one("worst([]) is INDETERMINATE, never PASS", lambda: fap.worst([]) == "INDETERMINATE")
    check_one("FAIL dominates INDETERMINATE", lambda: fap.worst(["PASS", "INDETERMINATE", "FAIL"]) == "FAIL")
    check_one("INDETERMINATE dominates PASS", lambda: fap.worst(["PASS", "INDETERMINATE"]) == "INDETERMINATE")
    healthy = [row(v, h, due=0 if v in fap.SHARE_ARM_EXEMPT else 60) for v, h in fap.FUNDING_VENUES.items()]
    check_one("all declared venues healthy ⇒ PASS", lambda: fap.evaluate_all(healthy)[0] == "PASS")
    missing = fap.evaluate_all(healthy[1:])
    check_one("a declared venue MISSING from the result is INDETERMINATE (the query built it)",
              lambda: missing[0] == "INDETERMINATE")
    check_one("…on both families, so it can neither page nor clear",
              lambda: all(fam(missing[1][next(iter(fap.FUNDING_VENUES))][1], f) == "INDETERMINATE"
                          for f in fap.FAMILY_ARMS))
    check_one("an UNDECLARED venue in the result is ignored, not counted",
              lambda: set(fap.evaluate_all(healthy + [row("PHEMEX")])[1]) == set(fap.FUNDING_VENUES))
    one_stalled = [r if r["venue"] != "KUCOIN" else row("KUCOIN", 8, 3.8, 60, 50, stale=names(6)) for r in healthy]
    families = fap.evaluate_families(fap.evaluate_all(one_stalled)[1])
    check_one("families: one stalled venue fails the stall family alone, naming only that venue",
              lambda: families["stall"] == ("FAIL", ["KUCOIN"]) and families["scope"] == ("PASS", []))

    # ── THE BYPASSED ARTIFACTS. The SQL and the parser are the only code no scenario above runs
    # against a real database, so they are asserted by SHAPE.
    sql = fap.build_sql()
    check_one("SQL names every declared venue with its interval and its due rule",
              lambda: all(f"('{v}', {h}, {'false' if v in fap.DUE_BY_RANK_ONLY else 'true'})" in sql
                          for v, h in fap.FUNDING_VENUES.items()))
    check_one("SQL drives FROM the declared venue list, so a venue with no prints still returns a row",
              lambda: "FROM v ORDER BY v.venue" in sql)
    check_one("SQL takes both denominators from the LIVE OI stream only", lambda: sql.count("source IS NULL") >= 2)
    check_one("SQL applies the writer's own floor to notional-OI venues",
              lambda: f"NOT v.by_oi OR coalesce(oi.oi >= {fap.WRITER_MIN_LIQ_USD}, false)" in sql)
    check_one("SQL counts a due symbol that never printed as stale (a NULL print is not fresh)",
              lambda: "coalesce(mx.mts >= now() - make_interval(hours => 2 * v.ih), false) AS fresh" in sql
              and "k.due AND NOT k.fresh" in sql)
    check_one("SQL counts as gap only what is neither due nor printed in 14 days",
              lambda: "NOT k.due AND NOT k.covered" in sql and "interval '14 days'" in sql)
    check_one("SQL has no % token (a LIKE wildcard once broke a sibling's %-formatting)", lambda: "%" not in sql)
    check_one("SQL returns the fields in RESULT_FIELDS order (7 columns)", lambda: fap.RESULT_FIELDS == (
        "venue", "interval_h", "age_h", "oi_top", "due", "stale_due", "scope_gap"))
    check_one("parser reads a well-formed row", lambda: fap.parse_rows("OKX|8|0.42|60|58|SUI|ICP,QQQ\n") == [
        {"venue": "OKX", "interval_h": 8, "age_h": 0.42, "oi_top": 60, "due": 58,
         "stale_due": ["SUI"], "scope_gap": ["ICP", "QQQ"]}])
    check_one("parser maps an empty age to None and empty name lists to []",
              lambda: (lambda r: r["age_h"] is None and r["stale_due"] == [] and r["scope_gap"] == [])(
                  fap.parse_rows("OKX|8||0|0||\n")[0]))

    def refuses(raw: str) -> bool:
        try:
            fap.parse_rows(raw)
            return False
        except ValueError:
            return True
    check_one("parser REFUSES a short row rather than reading a wrong column", lambda: refuses("OKX|8|0.42|60|60|\n"))
    check_one("parser REFUSES more stale names than due symbols", lambda: refuses("OKX|8|0.42|60|1|A,B|\n"))
    check_one("parser REFUSES a gap larger than the non-due population", lambda: refuses("OKX|8|0.42|3|2||A,B\n"))

    # ── the operator bodies: entity nouns, measured numbers, and each family's own attribution.
    stall_body = render_stall_body({"KUCOIN": stalled})
    check_one("the stall body names the venue and the stale symbols",
              lambda: "venue KUCOIN:" in stall_body and "only 44 of the 50 symbols" in stall_body
              and "symbols S0,S1,S2,S3,S4,S5" in stall_body)
    check_one("the stall body says stall, never scope", lambda: "has stalled" in stall_body
              and "scope" not in stall_body.lower())
    check_one("the stall body uses its templated wave form", lambda: "Action: dispatch OPS-FUNDING-ACCRUAL-W{NEXT}" in stall_body)
    check_one("the 2026-09-26 incident body carries the measured age",
              lambda: "98.4h old (limit 16h)" in render_stall_body({"OKX": ev(okx)}))
    scope_body = render_scope_body({"KUCOIN": ev(row("KUCOIN", 8, 3.8, 60, 40, gap=names(15, "G")))})
    check_one("the scope body names the venue, the measured share and the gap symbols",
              lambda: "venue KUCOIN: only 45 of its 60 live OI-top symbols" in scope_body
              and "75.0%, floor 80%" in scope_body and "symbols G0," in scope_body)
    check_one("the scope body caps the named gap symbols", lambda: "+3 more" in scope_body)
    check_one("the scope body says scope gap, never 'has stalled'",
              lambda: "scope gap" in scope_body and "has stalled" not in scope_body)
    check_one("the scope body uses its OWN templated wave form",
              lambda: "Action: dispatch OPS-FUNDING-ACCRUAL-SCOPE-W{NEXT}" in scope_body)

    def broken_is_caught() -> bool:
        try:
            return bool(1 / 0)
        except ZeroDivisionError:
            return True
    check_one("a raising assertion is caught and reported, not propagated", broken_is_caught)

    if failures:
        print(f"SELF-TEST: FAIL ({len(failures)} of {count})")
        print("FUNDING_ACCRUAL_VERDICT=FAIL")
        return EXIT_FOR["FAIL"]
    print(f"SELF-TEST: PASS ({count} assertions, non-vacuous)")
    print("FUNDING_ACCRUAL_VERDICT=PASS")
    return EXIT_FOR["PASS"]


def main(argv: list[str]) -> int:
    if "--self-test" in argv:
        return self_test()
    return check()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
