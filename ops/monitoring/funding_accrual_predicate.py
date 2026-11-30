"""
OPS-BDIR-V3-PANEL-READINESS-W1 CH1 · OPS-FUNDING-ACCRUAL-W1 CH1 — the funding-accrual PREDICATE
(pure, stdlib only).

Canonical home of the decision the funding-accrual canary makes. It is a SHARED PRIMITIVE:
`funding-accrual-freshness.py` (signal-1) imports it, and CH3's BDIR panel-readiness job on aoe-1
runs a vendored copy (sha-pinned) to derive its `fr=` field — so there is exactly ONE derivation
of "is this venue's funding accruing", never two that can drift. It performs no I/O: the caller
runs the SQL this module builds and hands back the rows.

WHAT IT MEASURES — the PRODUCER, not a rendered artifact: `funding_rates_hist`, written by
`backfill-funding-episodes.js raw --since-checkpoint` (nightly 02:23 AND the AOE hourly top-up at
:07). OKX rows there trailed real time by ~60 days from the 2026-07-05 seed until 2026-09-26, and
nothing paged, because nothing read the table.

TWO QUESTIONS, TWO ALERTS (OPS-FUNDING-ACCRUAL-W1, rulings 2026-11-30: Q1 = B, Q2 = own alert id).
  STALL — is the writer writing what ITS OWN admission rule obliges it to write?
          Arms AGE + SHARE. Paged as `funding_accrual_stale`.
  SCOPE — does the writer's scope cover the consumer population, the venue's live OI top-60 (the
          B-DIR K population)? Arm SCOPE. Paged as `funding_accrual_scope_gap`.
Until this split the share arm judged the OI top-60 while the writer admits only symbols with
>= $5M liquidity. On 2026-11-29 KuCoin and HL each had exactly 50 perps above $5M, so ranks 51-60
were symbols the writer never fetches BY DESIGN, and one that slipped under $5M inside the 14-day
window paged as a "stall" (KUCOIN 51/58; HL on 10 of 12 runs). The gap between two population
rules was reported as producer staleness. Evidence: vault audits/funding_accrual_stale-2026-11-30.md.

THE ARMS, per venue (thresholds ratified by the architect 2026-09-26, Q-E — unchanged):
  * AGE   (stall) — the venue's newest print is at most AGE_INTERVALS funding intervals old.
  * SHARE (stall) — of the live OI-top symbols the WRITER'S OWN RULE admits ("due"), >= 90 %
                    printed within the last AGE_INTERVALS intervals. A due symbol that NEVER
                    printed counts against this arm: it is the writer failing its obligation.
  * SCOPE (scope) — of the venue's live OI top-60 (the latest `oi_snapshots` bucket, an
                    INDEPENDENT producer), >= 80 % are inside the writer's scope: due now, or
                    printed within COVERED_WINDOW_DAYS. Formerly "coverage". A due symbol is in
                    scope even before its first print, so one fact never pages under both ids.
Why the OI top-60 and not "symbols that printed recently": a denominator built from the producer's
own output shrinks with it — measured 2026-09-26, "printed within 14 d" would have read OKX as 0/1
while the OI sampler listed 60 live OKX coins. Both denominators here come from the sampler.

THE WRITER'S RULE IS PROJECTED, NEVER RE-DECIDED HERE. `src/scripts/backfill-funding-episodes.ts`
buildManifest(): liquidity = 24h volume on an OI-proxy venue, notional OI otherwise; admit liquidity
>= MIN_LIQ_USD; keep the top DEFAULT_SYMBOL_LIMIT. WRITER_MIN_LIQ_USD and WRITER_SYMBOL_LIMIT below
are parity-pinned to those constants, the venue classes to `OI_PROXY_VENUES`, and the sampler pool
to the writer's limit, by tests/unit/funding-accrual-canary.test.ts — a change on either side fails
CI, so the two rules cannot drift apart silently again.
  * notional-OI venues: `oi_snapshots.oi` IS the writer's liquidity figure (oi-sources.ts returns
    the universe's notionalOI_usd), so due = oi >= WRITER_MIN_LIQ_USD.
  * DUE_BY_RANK_ONLY: see its declared reasons below.
  * SHARE_ARM_EXEMPT: see its declared reasons below.
  * The rank cut: the sampler's pool sits inside WRITER_SYMBOL_LIMIT (pinned), so every snapshot
    symbol is within it. A snapshot LARGER than the cut (a pool override) cannot reproduce which
    symbols the cut admits, so both population arms are then INDETERMINATE, never guessed.

VERDICTS: PASS | FAIL | INDETERMINATE. A check that could not run is INDETERMINATE, never PASS.
"""
from __future__ import annotations

# ── The venue set, parity-pinned to the venues `backfill-funding-episodes.ts` META accrues by
#    tests/unit/funding-accrual-canary.test.ts. Interval = the venue's funding interval in hours.
FUNDING_VENUES: dict[str, int] = {
    "HL": 1,
    "BINANCE": 8,
    "BYBIT": 8,
    "GATE": 8,
    "KUCOIN": 8,
    "ASTER": 8,
    "OKX": 8,
}

# Declared exemptions from the scope + share arms, each with its reason (never a bare list).
SHARE_ARM_EXEMPT: dict[str, str] = {
    "ASTER": (
        "the writer admits ASTER by 24h volume (an OI-proxy venue) and only 14 symbols cleared $5M on "
        "2026-09-26, while the sampler stores no volume and no real OI for it — its due set cannot be "
        "reproduced from oi_snapshots, so scope and share would measure the manifest's design"
    ),
}

# OI-proxy venues still held to scope + share: the writer admits them by 24h volume, which
# `oi_snapshots` does not store, so the floor cannot be applied here — every snapshot symbol counts
# as due. Each with its reason, and pinned (with SHARE_ARM_EXEMPT) to OI_PROXY_VENUES by test.
DUE_BY_RANK_ONLY: dict[str, str] = {
    "BINANCE": (
        "the writer admits Binance by 24h quote volume (OI-proxy); the sampler ranks its top-60 by that "
        "same volume, so every snapshot symbol counts as due — a symbol under the $5M volume floor would "
        "page as a stall NAMING ITSELF, failing toward noise, never toward silence"
    ),
}

# The writer's admission rule, projected (parity-pinned to backfill-funding-episodes.ts).
WRITER_MIN_LIQ_USD = 5_000_000  # == MIN_LIQ_USD
WRITER_SYMBOL_LIMIT = 100       # == DEFAULT_SYMBOL_LIMIT

AGE_INTERVALS = 2          # "printed in the last two intervals" (spec R3)
COVERED_WINDOW_DAYS = 14   # a symbol printed within this window is inside the writer's scope
SCOPE_FLOOR = 0.80         # ruling Q-E: 80 % (the former coverage floor)
SHARE_FLOOR = 0.90         # spec R3 / ruling Q-E: FAIL below 90 %
OI_BUCKET_MAX_AGE_H = 6    # an OI bucket older than this is not "live"; the arms are then INDETERMINATE

# Which arm answers which question — the canary pages each family under its own alert id.
FAMILY_ARMS: dict[str, tuple[str, ...]] = {
    "stall": ("age", "share"),
    "scope": ("scope",),
}

VERDICTS = ("PASS", "FAIL", "INDETERMINATE")
RESULT_FIELDS = ("venue", "interval_h", "age_h", "oi_top", "due", "stale_due", "scope_gap")


def build_sql(
    venues: dict[str, int] | None = None,
    *,
    age_intervals: int = AGE_INTERVALS,
    covered_window_days: int = COVERED_WINDOW_DAYS,
    oi_bucket_max_age_h: int = OI_BUCKET_MAX_AGE_H,
    min_liq_usd: int = WRITER_MIN_LIQ_USD,
) -> str:
    """ONE row per declared venue, in RESULT_FIELDS order. PURE — returned as a string so the
    caller's self-test can assert its SHAPE (a hermetic self-test is blind to SQL it never runs).

    Every venue is driven from the declared list, so a venue with no prints at all still emits a
    row (age NULL): an absent row and a failing row must not look alike. `stale_due` and
    `scope_gap` are the symbols themselves (comma-joined, largest OI first), so a page names what
    it counts and the counts are derived from the names — one derivation, not two. No `%` anywhere —
    a LIKE wildcard once broke a sibling canary's %-formatting."""
    vs = venues if venues is not None else FUNDING_VENUES
    values = ", ".join(
        f"('{v}', {int(h)}, {'false' if v in DUE_BY_RANK_ONLY else 'true'})" for v, h in vs.items()
    )
    order = "ORDER BY k.oi DESC NULLS LAST, k.symbol"
    return (
        f"WITH v(venue, ih, by_oi) AS (VALUES {values}), "
        "lb AS (SELECT exchange AS venue, max(ts) AS mts FROM oi_snapshots "
        "WHERE source IS NULL "
        f"AND ts > (extract(epoch FROM now()) * 1000)::bigint - {int(oi_bucket_max_age_h)}::bigint * 3600000 "
        "GROUP BY 1), "
        "oi AS (SELECT o.exchange AS venue, o.symbol, max(o.oi) AS oi FROM oi_snapshots o "
        "JOIN lb ON lb.venue = o.exchange AND o.ts = lb.mts WHERE o.source IS NULL GROUP BY 1, 2), "
        "mx AS (SELECT venue, symbol, max(ts) AS mts FROM funding_rates_hist "
        "WHERE venue IN (SELECT venue FROM v) GROUP BY 1, 2), "
        "k AS (SELECT oi.venue, oi.symbol, oi.oi, "
        f"(NOT v.by_oi OR coalesce(oi.oi >= {int(min_liq_usd)}, false)) AS due, "
        f"coalesce(mx.mts >= now() - make_interval(hours => {int(age_intervals)} * v.ih), false) AS fresh, "
        f"coalesce(mx.mts > now() - interval '{int(covered_window_days)} days', false) AS covered "
        "FROM oi JOIN v ON v.venue = oi.venue LEFT JOIN mx ON mx.venue = oi.venue AND mx.symbol = oi.symbol) "
        "SELECT v.venue, v.ih, "
        "round((extract(epoch FROM now() - (SELECT max(mts) FROM mx WHERE mx.venue = v.venue)) / 3600.0)::numeric, 3), "
        "(SELECT count(*) FROM k WHERE k.venue = v.venue), "
        "(SELECT count(*) FROM k WHERE k.venue = v.venue AND k.due), "
        f"coalesce((SELECT string_agg(k.symbol, ',' {order}) FROM k "
        "WHERE k.venue = v.venue AND k.due AND NOT k.fresh), ''), "
        f"coalesce((SELECT string_agg(k.symbol, ',' {order}) FROM k "
        "WHERE k.venue = v.venue AND NOT k.due AND NOT k.covered), '') "
        "FROM v ORDER BY v.venue;"
    )


def _names(field: str) -> list[str]:
    return [s for s in field.split(",") if s]


def parse_rows(raw: str) -> list[dict]:
    """psql `-tA -F'|'` output → one dict per venue. Raises ValueError on any malformed or
    self-contradictory row: input we were HANDED and could not PARSE is INDETERMINATE for the
    caller, never a silent skip."""
    rows: list[dict] = []
    for line in raw.strip().splitlines():
        line = line.strip()
        if not line:
            continue
        parts = line.split("|")
        if len(parts) != len(RESULT_FIELDS):
            raise ValueError(f"expected {len(RESULT_FIELDS)} fields, got {len(parts)}: {line[:80]!r}")
        venue, ih, age, oi_top, due, stale_due, scope_gap = parts
        row = {
            "venue": venue,
            "interval_h": int(ih),
            "age_h": None if age == "" else float(age),
            "oi_top": int(oi_top),
            "due": int(due),
            "stale_due": _names(stale_due),
            "scope_gap": _names(scope_gap),
        }
        # The SQL derives every count from one `k` relation, so these hold by construction; a row
        # that breaks them was not produced by build_sql() and is not evidence of anything.
        if not (0 <= len(row["stale_due"]) <= row["due"] <= row["oi_top"]):
            raise ValueError(f"inconsistent due/stale counts for {venue}: {line[:80]!r}")
        if len(row["scope_gap"]) > row["oi_top"] - row["due"]:
            raise ValueError(f"scope gap larger than the non-due population for {venue}: {line[:80]!r}")
        rows.append(row)
    return rows


def evaluate_venue(row: dict) -> tuple[str, dict]:
    """The whole per-venue decision, PURE. Returns (verdict, arms) where `arms` maps each arm to
    its own verdict plus the measured values, so a caller can render POSITIVE per-check output.

    ORDER-INDEPENDENT by construction: every arm is computed, then the worst wins."""
    venue, ih = row["venue"], row["interval_h"]
    limit_h = AGE_INTERVALS * ih
    arms: dict[str, dict] = {}

    age = row["age_h"]
    if age is None:
        # The declared venue has NO print at all: the producer never wrote it. That is a measured
        # fact about the producer (FAIL), not an unreadable input (INDETERMINATE).
        arms["age"] = {"verdict": "FAIL", "age_h": None, "limit_h": limit_h}
    else:
        arms["age"] = {"verdict": "PASS" if age <= limit_h else "FAIL", "age_h": age, "limit_h": limit_h}

    if venue in SHARE_ARM_EXEMPT:
        arms["scope"] = {"verdict": "EXEMPT", "reason": SHARE_ARM_EXEMPT[venue]}
        arms["share"] = {"verdict": "EXEMPT"}
    else:
        oi_top, due = row["oi_top"], row["due"]
        stale, gap = list(row["stale_due"]), list(row["scope_gap"])
        if oi_top <= 0:
            # the independent denominator is unavailable (OI sampler silent for this venue) — the
            # arms cannot be evaluated, which is never a pass
            why = "the OI sampler wrote no live bucket for this venue"
            arms["scope"] = {"verdict": "INDETERMINATE", "oi_top": 0, "why": why}
            arms["share"] = {"verdict": "INDETERMINATE", "due": 0, "why": why}
        elif oi_top > WRITER_SYMBOL_LIMIT:
            why = (f"the snapshot holds {oi_top} symbols, more than the writer's top-{WRITER_SYMBOL_LIMIT} "
                   "cut; which of them it admits cannot be reproduced")
            arms["scope"] = {"verdict": "INDETERMINATE", "oi_top": oi_top, "why": why}
            arms["share"] = {"verdict": "INDETERMINATE", "due": due, "why": why}
        else:
            in_scope = oi_top - len(gap)
            scope = in_scope / oi_top
            arms["scope"] = {"verdict": "PASS" if scope >= SCOPE_FLOOR else "FAIL", "oi_top": oi_top,
                             "in_scope": in_scope, "gap": gap, "ratio": round(scope, 4)}
            if due <= 0:
                # no live OI-top symbol meets the writer's floor: nothing it owes, so nothing to
                # judge — a vacuous set never passes
                arms["share"] = {"verdict": "INDETERMINATE", "due": 0,
                                 "why": "no live OI-top symbol meets the writer's floor"}
            else:
                fresh = due - len(stale)
                share = fresh / due
                arms["share"] = {"verdict": "PASS" if share >= SHARE_FLOOR else "FAIL", "due": due,
                                 "fresh": fresh, "stale": stale, "ratio": round(share, 4)}

    verdict = worst([a["verdict"] for a in arms.values() if a["verdict"] != "EXEMPT"])
    return verdict, arms


def family_verdict(arms: dict, family: str) -> str:
    """One question's verdict for one venue: the worst of that family's arms. A venue whose arms
    are all EXEMPT answers EXEMPT; a venue missing from the query result answers INDETERMINATE."""
    if "missing" in arms:
        return "INDETERMINATE"
    verdicts = [arms[a]["verdict"] for a in FAMILY_ARMS[family] if a in arms]
    live = [v for v in verdicts if v != "EXEMPT"]
    if verdicts and not live:
        return "EXEMPT"
    return worst(live)


def worst(verdicts: list[str]) -> str:
    """FAIL > INDETERMINATE > PASS. An EMPTY list is INDETERMINATE — a vacuous set never passes."""
    if "FAIL" in verdicts:
        return "FAIL"
    if "INDETERMINATE" in verdicts or not verdicts:
        return "INDETERMINATE"
    return "PASS"


def evaluate_all(rows: list[dict], venues: dict[str, int] | None = None) -> tuple[str, dict[str, tuple[str, dict]]]:
    """Every DECLARED venue must come back exactly once. A missing declared venue is
    INDETERMINATE (we built the venue list, so its absence is a defect in the query, not a fact);
    an undeclared one is ignored, never silently counted."""
    vs = venues if venues is not None else FUNDING_VENUES
    by_venue = {r["venue"]: r for r in rows}
    out: dict[str, tuple[str, dict]] = {}
    for v in vs:
        if v not in by_venue:
            out[v] = ("INDETERMINATE", {"missing": {"verdict": "INDETERMINATE"}})
        else:
            out[v] = evaluate_venue(by_venue[v])
    return worst([verdict for verdict, _ in out.values()]), out


def evaluate_families(results: dict[str, tuple[str, dict]]) -> dict[str, tuple[str, list[str]]]:
    """Across venues, per family: (verdict, failing venues). EXEMPT venues sit out; a family no
    venue answers is INDETERMINATE (vacuous)."""
    out: dict[str, tuple[str, list[str]]] = {}
    for family in FAMILY_ARMS:
        per = {v: family_verdict(arms, family) for v, (_verdict, arms) in results.items()}
        live = [fv for fv in per.values() if fv != "EXEMPT"]
        out[family] = (worst(live), sorted(v for v, fv in per.items() if fv == "FAIL"))
    return out
