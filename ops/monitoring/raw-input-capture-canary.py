#!/usr/bin/env python3
"""raw-input-capture-canary.py — AOE-RAW-INPUT-CAPTURE-W1 CH2.

Every served call stores its raw decision-time inputs on its row, on all three capture arms
(emitted `signal_scorer_inputs`, hold `hold_decisions`, band `band_signals`). A field whose input
did not exist at decision time is NULL **with** a reason code in `raw_missing`
(`<column>=<code>,<column>=<code>`). A NULL WITHOUT a code is a CAPTURE DEFECT: a field silently
dropped from one arm by a later edit, a bind that went missing, a writer that stopped. Capture is
forward-only, so nothing else would ever notice — the rows still look like rows. This canary is
the thing that notices.

For each arm, over rows captured since the deploy that shipped the capture (`--since`), it counts
— per arm, per field — the NULLs that carry no code.

VERDICT TOKEN — the caller gates on the TOKEN, never on the bare exit code:

    RAW_INPUT_CAPTURE_VERDICT=PASS | FAIL | INDETERMINATE

    exit 0 = PASS           every captured row in the window: each judged field non-NULL or coded
    exit 1 = FAIL           at least one NULL without a code, on any arm, in any field
    exit 3 = INDETERMINATE  could not verify: DB unreachable, an unparsable result row, zero
                            captured rows in the window, or no `--since`

3 for INDETERMINATE: a NEW gate takes the token-law default.

FAIL OUTRANKS INDETERMINATE here (the sibling identity canary ranks them the other way). An
uncoded NULL is a PROVEN defect on the arm that has it, and another arm being unreadable does not
make it less proven — so one FAIL arm makes the run FAIL and pages. INDETERMINATE NEVER PAGES: an
unreadable psql is an instrument fault, and the monitoring inventory's DARK check already covers a
canary that stops producing.

VACUITY: zero captured rows in the window is INDETERMINATE, never PASS. The corpus is one WE
construct — the writer is supposed to fill it on every served call — so "nothing to judge" is
"verified nothing", which may never read as clean.

THE JUDGED POPULATION is rows with `raw_final IS NOT NULL`: rows the capture wrote with the one
`SCORER_INPUT_CAPTURE_ENABLED` kill switch ON. With the switch off the writers bind NULL for the
parts AND the raw inputs, so those rows are "not captured", not "captured with gaps". A captured row
whose `raw_missing` is NULL has every NULL field counted as uncoded — that is the shape of a writer
that kept the parts and lost the raw inputs.

THE WINDOW is `[max(--since, now - WINDOW_DAYS), now]`. `--since` (epoch seconds) is the deploy
that shipped the capture: rows before it were written by code that had no raw inputs to write, and
judging them would page on history. The rolling bound keeps a FIXED defect from paging forever, and
2 days over a daily cadence means every row is judged at least once.

READS: `docker exec <pg-ctr> psql -U aoe_readonly` — the host-bash psql pattern. Read-only. It
selects the thirteen judged columns' NULL-ness, `raw_missing`, and a COUNT — grouped in SQL, so the
judging predicate stays in Python where `--self-test` can reach it, and nothing is LIMIT-capped.
It never selects a value of any field, a counterfactual field (`would_be_side`,
`suppression_reason`), or a secret column.

PAGING: on FAIL, `send_telegram.sh raw_input_capture CRITICAL_PERSISTENT -` with
ALERT_KEYS=`<arm>:<column>` for every arm/field holding an uncoded NULL. The wrapper owns the
cooldown and — when the registry row opts in with page_on="change" — pages only on a key that was
not already paged, i.e. on the PASS→FAIL change of that field on that arm. On PASS the canary calls
`--clear`, so a later re-break pages again. On INDETERMINATE it calls neither.

    raw-input-capture-canary.py --since <epoch>     # live check (as cron invokes it)
    raw-input-capture-canary.py --self-test         # hermetic; no DB, no network
    raw-input-capture-canary.py --show-sql --since <epoch>
"""
from __future__ import annotations

import os
import re
import subprocess
import sys
import time

# The off-host result recorder — a sibling in /opt/algovault-monitoring. GUARDED: a missing
# recorder must never take the verdict down with it, so absence degrades to a no-op that SAYS SO.
# The canary's own directory goes on sys.path explicitly: a script run puts it there already, but a
# module load (the tests drive `main()` that way) does not, and the recorder would silently no-op.
_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)
try:
    from canary_result_log import append_result as _append_result

    _RESULT_LOG_IMPORT_ERROR = ""
except Exception as _import_err:  # noqa: BLE001
    _RESULT_LOG_IMPORT_ERROR = f"{type(_import_err).__name__}: {_import_err}"

    def _append_result(*_a, **_k):  # type: ignore[misc]
        return False, f"canary_result_log unavailable ({_RESULT_LOG_IMPORT_ERROR})"


# ── The judged columns — the nullable set MUST equal src/lib/scorer-input-codes.ts ─────────────
#
# Restated, not imported: this process cannot import TypeScript. tests/unit/raw-input-capture-
# canary.test.ts asserts on every push that RAW_NULLABLE_COLUMNS equals the writer's
# RAW_NULLABLE_COLUMNS (the set `raw_missing` is built from), so a field added to the capture and
# not here (or the reverse) is caught before it ships. The never-NULL set below is this canary's own
# judging policy; the same test pins it as a literal.
#
# NULLABLE: may be NULL on a captured row, but only together with a `<column>=<code>` pair.
RAW_NULLABLE_COLUMNS = (
    "rsi_value",
    "ema_spread_frac",
    "funding_per_hour",
    "funding_z",
    "oi_change_pct_contracts",
    "price_change_frac",
    "volume_ratio",
    "hurst_value",
    "sigma_atrp",
)
# NEVER NULL on a captured row: no code is admissible for them, so any NULL is a defect.
RAW_NEVER_NULL_COLUMNS = ("squeeze_flag", "candle_basis", "regime", "rule_config_id")
JUDGED_COLUMNS = RAW_NULLABLE_COLUMNS + RAW_NEVER_NULL_COLUMNS
_NULLABLE_SET = frozenset(RAW_NULLABLE_COLUMNS)

ARMS = (
    # (arm label, table, decision-time column — epoch seconds on all three)
    ("emitted", "signal_scorer_inputs", "decided_at"),
    ("hold", "hold_decisions", "decided_at"),
    ("band", "band_signals", "created_at"),
)

PSQL_CMD = os.environ.get(
    "RIC_PSQL_CMD",
    "docker exec crypto-quant-signal-mcp-postgres-1 psql -U aoe_readonly -d signal_performance -qtA",
)
WINDOW_DAYS = int(os.environ.get("RIC_WINDOW_DAYS", "2"))

TG = os.environ.get("RIC_TG_WRAPPER", "/opt/algovault-monitoring/send_telegram.sh")
ALERT_ID = "raw_input_capture"
FOLLOW_UP = "AOE-RAW-INPUT-CAPTURE-W{NEXT}"

EXIT_FOR = {"PASS": 0, "FAIL": 1, "INDETERMINATE": 3}
_RANK = {"PASS": 0, "INDETERMINATE": 1, "FAIL": 2}

# `<column>=<code>` pairs, comma-joined; '' when nothing is missing. Anything else is unparsable.
_RAW_MISSING_RE = re.compile(r"^(?:[a-z_]+=[a-z_]+(?:,[a-z_]+=[a-z_]+)*)?$")


def window_lo(since: int, now: int, window_days: int = WINDOW_DAYS) -> int:
    """PURE. The window's lower bound: never before the capture deploy, never older than the
    rolling window."""
    return max(int(since), int(now) - int(window_days) * 86400)


def build_sql(table: str, ts_col: str, lo: int) -> str:
    """PURE. One arm's grouped NULL-shape query.

    Each row of the result is one DISTINCT shape: a 13-char mask ('1' = that judged column is NULL,
    in JUDGED_COLUMNS order), whether `raw_missing` is NULL ('N') or set ('S'), the `raw_missing`
    text, and how many rows share it. The shapes are few, so the whole window is read without a
    LIMIT — a capped sample cannot prove "no uncoded NULL"."""
    mask = " || ".join(f"(CASE WHEN {c} IS NULL THEN '1' ELSE '0' END)" for c in JUDGED_COLUMNS)
    return (
        f"SELECT {mask} AS null_mask, "
        "CASE WHEN raw_missing IS NULL THEN 'N' ELSE 'S' END AS rm_state, "
        "coalesce(raw_missing, '') AS raw_missing, "
        "count(*) AS n "
        f"FROM {table} "
        f"WHERE {ts_col} >= {int(lo)} AND raw_final IS NOT NULL "
        "GROUP BY 1, 2, 3"
    )


# THE POSITIONAL CONTRACT between `build_sql`'s SELECT list and `parse_groups`: psql -tA returns
# values, never names, so the meaning of each field is its position.
RESULT_KEYS = ("null_mask", "rm_state", "raw_missing", "n")


def parse_groups(raw: str) -> list[tuple[str, str, str, int]]:
    """PURE. Parse `-tA` pipe-separated group rows. Raises ValueError on ANY shape it cannot read —
    a shape drift must surface as INDETERMINATE, never as a confident count."""
    out: list[tuple[str, str, str, int]] = []
    for line in raw.splitlines():
        if not line.strip():
            continue
        parts = line.strip().split("|")
        if len(parts) != len(RESULT_KEYS):
            raise ValueError(f"expected {len(RESULT_KEYS)} fields, got {len(parts)}: {line.strip()[:120]!r}")
        mask, state, rm, n = parts
        if len(mask) != len(JUDGED_COLUMNS) or set(mask) - {"0", "1"}:
            raise ValueError(f"bad null mask {mask!r}")
        if state not in ("N", "S"):
            raise ValueError(f"bad raw_missing state {state!r}")
        if state == "N" and rm != "":
            raise ValueError("raw_missing reported NULL but carries text")
        if not _RAW_MISSING_RE.match(rm):
            raise ValueError(f"unparsable raw_missing {rm[:120]!r}")
        if not n.isdigit():
            raise ValueError(f"bad count {n!r}")
        out.append((mask, state, rm, int(n)))
    return out


def parse_codes(raw_missing: str) -> dict[str, str]:
    """PURE. `col=code,col=code` → {col: code}. '' → {}."""
    if raw_missing == "":
        return {}
    return dict(pair.split("=", 1) for pair in raw_missing.split(","))


def judge(groups: list[tuple[str, str, str, int]]) -> tuple[int, dict[str, int], dict[str, int]]:
    """PURE. → (rows, uncoded per column, coded-NULL per column).

    A NULL is CODED only when its column is a nullable one AND `raw_missing` names it. A NULL in a
    never-null column is uncoded whatever `raw_missing` says; a NULL on a row whose `raw_missing`
    is itself NULL is uncoded on every field."""
    rows = 0
    uncoded = {c: 0 for c in JUDGED_COLUMNS}
    coded = {c: 0 for c in RAW_NULLABLE_COLUMNS}
    for mask, state, rm, n in groups:
        rows += n
        codes = parse_codes(rm) if state == "S" else {}
        for i, col in enumerate(JUDGED_COLUMNS):
            if mask[i] != "1":
                continue
            if col in _NULLABLE_SET and col in codes:  # THE PREDICATE: a NULL is coded only here
                coded[col] += n
            else:
                uncoded[col] += n
    return rows, uncoded, coded


def arm_verdict(rows: int, uncoded: dict[str, int]) -> str:
    """PURE. Vacuity first: nothing judged is INDETERMINATE, never PASS."""
    if rows == 0:
        return "INDETERMINATE"
    if any(v > 0 for v in uncoded.values()):
        return "FAIL"
    return "PASS"


def worst(verdicts: list[str]) -> str:
    """The run's verdict. FAIL > INDETERMINATE > PASS; an EMPTY list is INDETERMINATE."""
    if not verdicts:
        return "INDETERMINATE"
    return max(verdicts, key=lambda v: _RANK[v])


def page_keys(results: list[tuple[str, str, dict]]) -> list[str]:
    """PURE. `<arm>:<column>` for every field holding an uncoded NULL — ENTITY ids, never figures,
    so the wrapper's page-on-change ack stays stable night to night."""
    keys: list[str] = []
    for label, _v, m in results:
        for col, n in (m.get("uncoded") or {}).items():
            if n > 0:
                keys.append(f"{label}:{col}")
    return sorted(keys)


def build_body(results: list[tuple[str, str, dict]], lo: int, since: int) -> str:
    """PURE. The page names the ARM, the FIELD and the FOLLOW-UP. Counts only — no field values."""
    lines = ["RAW-INPUT CAPTURE FAIL — a captured row carries a NULL raw input with no reason code.", ""]
    for label, v, m in results:
        if v != "FAIL":
            continue
        for col, n in m["uncoded"].items():
            if n > 0:
                lines.append(f"  arm={label} field={col}: {n} of {m['rows']} captured rows NULL without a code")
    lines += [
        "",
        f"Window: decision time >= {lo} (since={since}, rolling {WINDOW_DAYS}d).",
        "Capture is FORWARD-ONLY: a dropped field is data that never existed. Kill switch (no",
        "rebuild): SCORER_INPUT_CAPTURE_ENABLED=0.",
        f"Owner: AOE-RAW-INPUT-CAPTURE-W1. Follow-up: {FOLLOW_UP}.",
    ]
    return "\n".join(lines)


def run_sql(sql: str) -> str:
    out = subprocess.run(PSQL_CMD.split() + ["-c", sql], capture_output=True, text=True, timeout=120)
    if out.returncode != 0:
        raise RuntimeError(f"psql rc={out.returncode}: {out.stderr.strip()[:200]}")
    return out.stdout


def _dispatch(argv: list[str], body: str | None = None, keys: list[str] | None = None) -> None:
    """Run the shared wrapper. Fail-open: a dispatch failure is printed and never changes a verdict.
    `keys` travel as ALERT_KEYS — the wrapper's page-on-change input."""
    env = dict(os.environ)
    if keys is not None:
        env["ALERT_KEYS"] = " ".join(keys)
    try:
        subprocess.run(argv, input=body, text=True, timeout=30, check=False, env=env,
                       capture_output=body is None)
    except Exception as e:  # noqa: BLE001
        print(f"[raw-input-capture] TG dispatch failed (fail-open): {e}", file=sys.stderr)


# The call sites stay LITERAL: check-alert-registry.mjs enumerates alert ids by their position in a
# `[TG, "<id>", "CRITICAL_PERSISTENT"` call. Each is its own stubbable seam.
def fire(body: str, keys: list[str]) -> None:
    _dispatch([TG, "raw_input_capture", "CRITICAL_PERSISTENT", "-"], body, keys)


def clear() -> None:
    _dispatch([TG, "--clear", "raw_input_capture", "every captured raw input present or coded"])


def check_arm(label: str, table: str, ts_col: str, lo: int) -> tuple[str, dict]:
    """(verdict, metrics) for one arm. Never raises. An EMPTY metrics dict means the read or the
    parse failed — an instrument fault, never a count of zero."""
    try:
        groups = parse_groups(run_sql(build_sql(table, ts_col, lo)))
    except Exception as e:  # noqa: BLE001 — any failure to READ or PARSE is INDETERMINATE
        print(f"  {label:8s} INDETERMINATE — {type(e).__name__}: {str(e)[:160]}")
        return "INDETERMINATE", {}
    rows, uncoded, coded = judge(groups)
    v = arm_verdict(rows, uncoded)
    # POSITIVE PER-CHECK OUTPUT, every field, every arm, whatever the verdict.
    print(f"  {label:8s} rows={rows} uncoded_total={sum(uncoded.values())} shapes={len(groups)}")
    print(f"  {label:8s} uncoded " + " ".join(f"{c}={uncoded[c]}" for c in JUDGED_COLUMNS))
    print(f"  {label:8s} coded   " + " ".join(f"{c}={coded[c]}" for c in RAW_NULLABLE_COLUMNS))
    if rows == 0:
        print(f"  {label:8s} ⇒ INDETERMINATE (zero captured rows in the window — is the writer running?)")
    elif v == "FAIL":
        print(f"  {label:8s} ⇒ FAIL (NULL without a reason code)")
    else:
        print(f"  {label:8s} ⇒ PASS")
    return v, {"rows": rows, "uncoded": uncoded, "coded": coded}


def build_metrics(results: list[tuple[str, str, dict]], lo: int | None, since: int | None) -> dict:
    """PURE. The off-host record. Every count carries its instrument (window bound, since)."""
    arms: dict[str, dict] = {}
    for label, v, m in results:
        if not m:
            arms[label] = {"verdict": v, "read_ok": False}
            continue
        arms[label] = {
            "verdict": v,
            "read_ok": True,
            "rows": m["rows"],
            "uncoded": {c: n for c, n in m["uncoded"].items() if n},
            "coded": {c: n for c, n in m["coded"].items() if n},
        }
    return {"since": since, "window_lo": lo, "window_days": WINDOW_DAYS, "arms": arms}


def parse_since(argv: list[str]) -> int | None:
    """PURE. `--since <epoch-seconds>`; None when absent or not a plausible epoch."""
    if "--since" not in argv:
        return None
    i = argv.index("--since")
    if i + 1 >= len(argv) or not argv[i + 1].isdigit():
        return None
    v = int(argv[i + 1])
    return v if v >= 1_600_000_000 else None


ASSERTION_COUNT = 42


def self_test() -> int:
    """Hermetic: no DB, no network. Structurally blind to `run_sql`, so the two artifacts that seam
    bypasses — the SQL and the parser — are asserted directly. Two-way: every check below has a
    case that must PASS and a case that must be CAUGHT. Each assertion is wrapped, so a broken
    subject reports FAIL rather than crashing at a green exit code."""
    failures: list[str] = []
    ran: list[str] = []

    def check(name: str, fn) -> None:
        ran.append(name)
        try:
            ok = fn()
        except Exception as e:  # noqa: BLE001
            failures.append(f"{name}: raised {type(e).__name__}: {e}")
            return
        if not ok:
            failures.append(name)

    def raises(fn) -> bool:
        try:
            fn()
        except ValueError:
            return True
        return False

    # ── the judged columns, against an INDEPENDENT literal (a self-comparison would be vacuous) ──
    check("thirteen judged columns, in order", lambda: JUDGED_COLUMNS == (
        "rsi_value", "ema_spread_frac", "funding_per_hour", "funding_z", "oi_change_pct_contracts",
        "price_change_frac", "volume_ratio", "hurst_value", "sigma_atrp",
        "squeeze_flag", "candle_basis", "regime", "rule_config_id"))
    check("nine of them may be coded", lambda: len(RAW_NULLABLE_COLUMNS) == 9)

    # ── the BYPASSED artifact #1: the SQL ──
    sql = build_sql("hold_decisions", "decided_at", 1_790_000_000)
    check("sql names the table", lambda: "FROM hold_decisions " in sql)
    check("sql bounds the window from below", lambda: "WHERE decided_at >= 1790000000" in sql)
    check("sql judges CAPTURED rows only", lambda: "AND raw_final IS NOT NULL" in sql)
    check("sql masks every judged column", lambda: all(f"WHEN {c} IS NULL" in sql for c in JUDGED_COLUMNS))
    check("the mask is in JUDGED_COLUMNS order",
          lambda: [sql.index(f"WHEN {c} IS NULL") for c in JUDGED_COLUMNS]
          == sorted(sql.index(f"WHEN {c} IS NULL") for c in JUDGED_COLUMNS))
    check("sql separates a NULL raw_missing from an empty one",
          lambda: "CASE WHEN raw_missing IS NULL THEN 'N' ELSE 'S' END" in sql)
    check("sql is NOT capped — a sample cannot prove absence", lambda: "LIMIT" not in sql)
    check("sql groups, so the result is shapes not rows", lambda: "GROUP BY 1, 2, 3" in sql)
    check("sql never reads a counterfactual column or a wildcard row",
          lambda: "would_be_side" not in sql and "suppression_reason" not in sql
          and "SELECT *" not in sql and ".*" not in sql)

    def alias_order_matches() -> bool:
        # Word-bounded: a bare `AS n` would otherwise match inside `AS null_mask`.
        idx = [re.search(rf"\bAS {k}\b", sql).start() for k in RESULT_KEYS]
        return idx == sorted(idx)
    check("the SELECT order matches the parser's key order", alias_order_matches)
    check("sql honours the per-arm timestamp column",
          lambda: "WHERE created_at >= 5" in build_sql("band_signals", "created_at", 5))

    # ── the BYPASSED artifact #2: the parser ──
    ok_mask = "0" * 13
    check("parses a well-formed shape", lambda: parse_groups(f"{ok_mask}|S||12\n") == [(ok_mask, "S", "", 12)])
    check("parses a coded shape",
          lambda: parse_groups("0000000100000|S|hurst_value=insufficient_bars|3")[0][2] == "hurst_value=insufficient_bars")
    check("parses an empty result as no shapes", lambda: parse_groups("\n") == [])
    check("REJECTS a short row", lambda: raises(lambda: parse_groups(f"{ok_mask}|S|12")))
    check("REJECTS a mask of the wrong width", lambda: raises(lambda: parse_groups("000|S||1")))
    check("REJECTS a mask with a stray character", lambda: raises(lambda: parse_groups("0000000x00000|S||1")))
    check("REJECTS an unknown raw_missing state", lambda: raises(lambda: parse_groups(f"{ok_mask}|Q||1")))
    check("REJECTS text on a NULL raw_missing",
          lambda: raises(lambda: parse_groups(f"{ok_mask}|N|hurst_value=x|1")))
    check("REJECTS an unparsable raw_missing",
          lambda: raises(lambda: parse_groups(f"{ok_mask}|S|hurst_value insufficient|1")))
    check("REJECTS a non-integer count", lambda: raises(lambda: parse_groups(f"{ok_mask}|S||1.5")))

    # ── THE PREDICATE, both ways ──
    #
    # Every `judge()` call runs INSIDE its check. Found by deliberately breaking the predicate: with
    # the fixtures evaluated at this level, the broken subject raised a KeyError, the self-test
    # crashed with a traceback and exit 1, and no verdict token was printed — a crash wearing the
    # FAIL exit code. Inside `check()` the same break is a reported FAIL, as it must be.
    hurst_null = "0000000100000"           # hurst_value NULL
    regime_null = "0000000000010"          # regime NULL (never-null column)
    all_nullable_null = "1111111110000"

    check("a CODED NULL is not a defect", lambda: (
        lambda r, u, c: (r, u["hurst_value"], c["hurst_value"]) == (5, 0, 5)
    )(*judge([(hurst_null, "S", "hurst_value=insufficient_bars", 5)])))
    check("a NULL coded under ANOTHER field's name IS a defect", lambda: (
        lambda r, u, c: u["hurst_value"] == 4
    )(*judge([(hurst_null, "S", "volume_ratio=no_volume", 4)])))
    check("an UNCODED NULL is counted", lambda: (
        lambda r, u, c: u["hurst_value"] == 2
    )(*judge([(hurst_null, "S", "", 2)])))
    check("a captured row with NULL raw_missing is uncoded on EVERY NULL field", lambda: (
        lambda r, u, c: all(u[col] == 7 for col in RAW_NULLABLE_COLUMNS)
    )(*judge([(all_nullable_null, "N", "", 7)])))
    check("a NULL in a never-null column is a defect whatever raw_missing says", lambda: (
        lambda r, u, c: u["regime"] == 1
    )(*judge([(regime_null, "S", "regime=insufficient_bars", 1)])))
    check("rows sum across shapes", lambda: (
        lambda r, u, c: r == 10 and sum(u.values()) == 0
    )(*judge([(ok_mask, "S", "", 9), (hurst_null, "S", "hurst_value=not_computable", 1)])))

    # ── verdicts, and the verdict→exit-code MAPPING (not just the tokens) ──
    check("zero rows is INDETERMINATE, never PASS", lambda: arm_verdict(0, {}) == "INDETERMINATE")
    check("an uncoded NULL is FAIL", lambda: arm_verdict(3, {"hurst_value": 1}) == "FAIL")
    check("clean rows are PASS", lambda: arm_verdict(3, {"hurst_value": 0}) == "PASS")
    check("FAIL outranks INDETERMINATE", lambda: worst(["PASS", "INDETERMINATE", "FAIL"]) == "FAIL")
    check("INDETERMINATE outranks PASS", lambda: worst(["PASS", "INDETERMINATE"]) == "INDETERMINATE")
    check("an empty arm list is INDETERMINATE", lambda: worst([]) == "INDETERMINATE")
    check("exit codes are 0 / 1 / 3",
          lambda: (EXIT_FOR["PASS"], EXIT_FOR["FAIL"], EXIT_FOR["INDETERMINATE"]) == (0, 1, 3))

    # ── the window, the page keys and the body ──
    check("the window never starts before --since", lambda: window_lo(1_000_000_000 + 5, 1_000_000_000 + 10, 2) == 1_000_000_005)
    check("the window never reaches back past the rolling bound",
          lambda: window_lo(1_000_000_000, 1_000_000_000 + 10 * 86400, 2) == 1_000_000_000 + 8 * 86400)
    res = [("emitted", "PASS", {"rows": 4, "uncoded": {"hurst_value": 0}}),
           ("hold", "FAIL", {"rows": 9, "uncoded": {"hurst_value": 2, "sigma_atrp": 1}})]
    check("page keys name arm:field, only for uncoded fields",
          lambda: page_keys(res) == ["hold:hurst_value", "hold:sigma_atrp"])
    body = build_body(res, 1_790_000_000, 1_789_000_000)
    check("the body names the arm, the field and the follow-up",
          lambda: "arm=hold field=hurst_value: 2 of 9" in body and FOLLOW_UP in body)
    check("--since parses an epoch and refuses junk",
          lambda: parse_since(["--since", "1790000000"]) == 1_790_000_000
          and parse_since(["--since", "soon"]) is None and parse_since([]) is None)
    check("the result recorder reports rather than raises",
          lambda: _append_result("fixture", "PASS", 0, {}, path="/proc/self/mem/x/y.jsonl")[0] is False)

    if len(ran) != ASSERTION_COUNT:
        failures.append(f"assertion count drifted: ran {len(ran)}, ASSERTION_COUNT says {ASSERTION_COUNT}")
    if failures:
        print(f"SELF-TEST: FAIL ({len(failures)})")
        for f in failures:
            print(f"  - {f}")
        print("RAW_INPUT_CAPTURE_VERDICT=INDETERMINATE")
        return EXIT_FOR["INDETERMINATE"]
    print(f"SELF-TEST: PASS ({ASSERTION_COUNT} assertions)")
    print("RAW_INPUT_CAPTURE_VERDICT=PASS")
    return 0


def main(argv: list[str]) -> int:
    if "--self-test" in argv:
        return self_test()
    since = parse_since(argv)
    now = int(time.time())
    if since is None:
        print("raw-input capture — no valid --since <epoch-seconds>: the window cannot be bounded "
              "below the capture deploy, so nothing is judged.")
        ok, detail = _append_result(ALERT_ID, "INDETERMINATE", EXIT_FOR["INDETERMINATE"],
                                    build_metrics([], None, None))
        print(f"CANARY_RESULT_LOG={'ok ' + detail if ok else 'FAILED ' + detail}")
        print("RAW_INPUT_CAPTURE_VERDICT=INDETERMINATE")
        return EXIT_FOR["INDETERMINATE"]
    lo = window_lo(since, now)
    if "--show-sql" in argv:
        # An operator's view of the exact reads. It judges nothing, so it says INDETERMINATE and
        # exits 3 — never an exit 0 a caller could read as "verified, clean".
        for label, table, ts_col in ARMS:
            print(f"-- {label}\n{build_sql(table, ts_col, lo)}\n")
        print("RAW_INPUT_CAPTURE_VERDICT=INDETERMINATE")
        return EXIT_FOR["INDETERMINATE"]

    print(f"raw-input capture — {len(ARMS)} arms, {len(JUDGED_COLUMNS)} fields, "
          f"window decision_time >= {lo} (since={since}, rolling {WINDOW_DAYS}d, now={now})")
    results = [(label, *check_arm(label, table, ts, lo)) for label, table, ts in ARMS]
    verdict = worst([v for _, v, _ in results])

    if verdict == "FAIL":
        fire(build_body(results, lo, since), page_keys(results))
    elif verdict == "PASS":
        clear()
    # INDETERMINATE pages nothing and clears nothing.

    ok, detail = _append_result(ALERT_ID, verdict, EXIT_FOR[verdict], build_metrics(results, lo, since))
    print(f"CANARY_RESULT_LOG={'ok ' + detail if ok else 'FAILED ' + detail}")
    print(f"RAW_INPUT_CAPTURE_VERDICT={verdict}")
    return EXIT_FOR[verdict]


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
