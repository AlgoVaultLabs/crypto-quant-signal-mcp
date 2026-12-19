#!/usr/bin/env python3
"""GROWTH-AGENT-SIGNIN-STEPUP-W1-V2 R2.6 — `stepup-readout`, the daily record the move to N is ruled on.

Host-side (signal-1, /opt/algovault-monitoring/), root cron, once a day. It answers the questions the
CH4 ruling packet asks, from production data, and writes ONE structured line to `canary-results.jsonl`
(`canary_result_log.append_result`), which `monitoring-results-sync.sh` pulls into the vault:

  * free-tier metered calls for the last complete UTC day, by POOL (Anthropic egress vs other) and
    CLIENT FAMILY, with distinct ip BUCKETS beside them — buckets, labelled as buckets: `request_log`
    carries no key or identity column, so a bucket is the finest unit this instrument can see (M7);
  * `stepup_would_gate` (shadow) / `stepup_gated` (live) events for that day, by family and pool;
  * `quota_hit_block` events for that day, by session pool;
  * Anthropic-egress metered calls over the trailing 30 d — the number `CLAUDE_POOL=EMPTY` is ruled
    on — and `chat_attempts_30d {anthropic, openai, total}`: distinct callers (ip buckets / anonymous
    session pools) in [T0 − 30 d, T0), T0 = today 00:00Z, over free metered `request_log` rows ∪
    `quota_hit_block` events whose caller is in set A or whose family is `claude` / `openai` — the
    "before" of the OAuth sign-in (GROWTH-AGENT-SIGNIN-OAUTH-W1, which retired `OAUTH_TRIGGER`).
    `total` is ONE distinct count over the union of both predicates, never `anthropic + openai`; an
    event without `client_family` counts by pool only;
  * the ACTIVATION GUARD (Mr.1's CH4 ruling, Q1 = C amended; windows re-derived by
    OPS-STEPUP-ACTIVATION-W1): an ACTIVATION is a PRINCIPAL whose FIRST-EVER successful free metered
    call fell in a window — a ChatGPT subject where `request_log.principal_hash` recorded one
    (GROWTH-METER-PRINCIPAL-W1 CH2, recorded since migration 061), else the ip bucket, exactly as
    before. A VERDICT ABOUT THE STEP-UP OBSERVES ONLY POST-FLIP TIME. Every window is
    classified against the frozen change instant `flipped_at` by window_phase() — nothing else
    decides — with P0 = the first UTC midnight at or after the flip and the flip day [R0, P0)
    belonging to neither side (R0 = the envelope's reference_day). Two legs:
      - WEEKLY, per client family. Due once L = whole UTC days in [P0, REF) >= 7, i.e. once the
        judged week cur = [REF - 7 d, REF) is `post`. prior is ALWAYS the envelope's weekly[0] —
        the last whole PRE-change week [R0 - 7 d, R0), frozen (OPS-STEPUP-ACTIVATION-W2). Judged
        for 7 <= L <= WEEKLY_HORIZON_DAYS (28), then `retired` — recorded, never paged. Pages at
        `live` only when ALL hold: prior >= ACT_MIN_PRIOR_WEEK (5), drop >= GUARD_DROP (30 %), and
        drop LARGER than that family's largest weekly drop over the 6 pre-flip weeks (the
        ENVELOPE, computed once at the flip by `--freeze-envelope` and frozen in ENVELOPE_PATH).
        Before it is due: `not_due`, with the UTC day of its first due run — recorded, never paged.
        WHY THE PRIOR IS NEVER MEASURED (W2): the guard used to judge [REF - 14 d, REF - 7 d) once that
        week was post-flip. Both arms then carry the same treatment, so the contrast on the step-up is
        zero by construction and every page names world drift as the step-up's doing (the
        2026-11-28..30 pages, 41+ days after the flip with mode and N unchanged, were inside the
        envelope against the frozen pre-flip week; the counts stay in the private vault audit). WHY A HORIZON: past
        28 days the frozen baseline is itself aging into world drift, and the step-up is the status
        quo — there is no change left for a rollback lever to undo.
      - RE-ARM ON EVERY STEP-UP CHANGE (W2 ruling Q2 = C). Each run compares the resolved (mode, N)
        against the last observed pair (CONFIG_STATE_PATH, else the envelope's mode_at_freeze /
        n_at_freeze). A difference is a NEW change point: the old envelope is kept beside the new one
        (`.superseded-<UTC>`), and a fresh one is frozen with flipped_at = this run's start (the
        LATEST the change can have happened) and reference_day = the UTC midnight at or before the
        last run that saw the old pair (the EARLIEST), so the baseline ends before the change and the
        judged weeks start after it; the days between belong to neither side. A re-freeze that fails
        leaves the old envelope and the old pair in place and makes a `live` run INDETERMINATE.
      - EARLY, pooled over every family, post-flip days 2..6: post_L = activations in [P0, REF)
        against pre_min_L = the smallest pooled total of any L-day run inside [R0 - 42 d, R0).
        Pages `early_collapse` iff pre_min_L >= EARLY_MIN_PRE and post_L is below half of it.
        L < 2 → `not_due`; L >= 7 → `retired` (the weekly leg owns it). post and pre_min are in
        every record whatever the state.
    WHY: the first run after the flip (2026-10-13 05:29Z) anchored its weeks at the run date, judged
    a week that was 92.5 % PRE-flip, and paged node 36 → 13 — every one of the 13 activations
    predated the flip (OPS-STEPUP-ACTIVATION-W1 audit). Anchored that way the guard would have kept
    paging on pre-flip drift for a week AND been blind to a real post-flip break for the same week.
    Why activations and not calls: at N = 20 call volume falls BY DESIGN (Aug/Sep had 4,754–8,348
    calls a month above N), while a caller's first success is exactly what the step-up must not
    break — and `checkQuota` cannot refuse a bucket whose count is 0.
  * call VOLUME per family (last 7 complete days vs the 7 before) stays in every record — REPORTED,
    NEVER PAGED. Measured before install (2026-10-12, mode off, nothing changed for anyone): `node`
    1,190 → 555 (−53 %) and `python-httpx` 459 → 7 (−98.5 %) week over week, which is why volume
    was never a sound alarm.

EVERY PAGE PASSES THROUGH THE DETECTOR_ENVELOPE CONTRACT (OPS-STEPUP-ACTIVATION-W1 CH2). Each
pageable finding — a weekly breach per family, an early collapse — is built as a DETECTOR_ENVELOPE
(detector `stepup-activation`, observation_window = the judged window, change_point = {the frozen
flipped_at, the envelope file}, comparator_window = the pre-change window it is contrasted against,
evidence = measured scalars incl. the per-day series) and pages only when `detector_envelope.decide()`
FORWARDs it as FAIL. The contract refuses a change-attributed window that starts before the change
(W1) and a comparator that ends after it (W2), so even a regression in the window logic above cannot
page on pre-flip time or on a post-vs-post contrast: a self-built envelope the contract refuses is
INDETERMINATE (exit 3), never a FAIL.
The body is `render_body(envelope)` — measured fields only — plus the rollback and action lines.

THE INSTRUMENT IS A CHANGE POINT TOO. Activations are filtered on the ip-hash version tag the
RUNNING image derives (`IP_HASH_VERSION`, read in-container beside `hashIp`), never a literal. A
version that differs from the one the envelope froze under (absent ⇒ `v2`, the version at the
2026-10-12 freeze, measured) would end every pre-rotation bucket's history at once and read as a
total collapse, so in `live` the guard is INDETERMINATE ("re-freeze at the rotation"), never a page.

ARMED ONLY IN `live`, REPORTED IN EVERY MODE. The activation states are computed and recorded in
every run, but the page fires only when the resolved STEPUP_MODE is `live` — the only mode in which
the step-up changes what a caller receives. In `live`, a guard that cannot decide — no readable
frozen envelope, no `flipped_at`, an ip-hash version change — makes the run INDETERMINATE (exit 3),
never a quiet PASS.

ONE DERIVATION, RESOLVED IN THE RUNNING IMAGE. Pool membership (set A = `hashIp` of the masked /24
network addresses `platform-egress.ts` `anthropicEgressNetworks()` declares), the metered predicate (`call-class.ts` `billablePredicate()`)
and the step-up mode + N (`plans.ts` `resolveStepupMode()` / `FREE_KEYLESS_MONTHLY_CALLS_RULED`) are
all computed by a `node -e` probe INSIDE the app container from its deployed `dist/` — never mirrored
here. The ip-hash key never leaves the container; the probe returns SQL, and psql (`aoe_readonly`,
read-only transaction) returns aggregates only — no ip hash, key or session id is printed or stored.
ONE FIRST-ACTIVATION DERIVATION: a single CTE yields each bucket's first free metered row; the
weekly counts, the per-day series, the early leg and `--freeze-envelope` all project from its
(family, UTC day) counts — never a second scan of `request_log`.

THE OAUTH BLOCK (GROWTH-AGENT-SIGNIN-OAUTH-W1 CH3) — a RECORD, never a page. Record field `oauth`:
  * `{"state":"not_due"}` until `--freeze-oauth-wall [ISO]` has written OAUTH_WALL_PATH (default: the
    envelope's directory). An absent or unreadable file is `not_due` and NOTHING is queried for it:
    the psql batch is then byte-identical to what it was before this block existed.
  * `{"state":"recorded","oauth_wall_at":…,"windows":{"1d","7d","30d"}}` once frozen. Every window ends
    at T0 (this run's `ref`) and starts at max(T0 − k, oauth_wall_at): the step-up wall only exists
    from the instant it was switched on, so a window never reaches back past it. A window the wall
    has not yet reached is `empty` (all zeros, no query).
  * per window, from `funnel_events`: `stepup_challenge` counts by meta.reason × meta.client_family
    and by meta.pool (both projected from ONE grouped query), distinct challenged sessions;
    `oauth_authorized` counts by meta.via × meta.outcome × meta.client_host, `paid_signins` (outcome
    PAID), `oauth_active` (distinct identities = COUNT(DISTINCT session_id); the session_id of an
    `oauth_authorized` row is an identity hash); `signin_rate` = oauth_active / challenged sessions,
    null on a zero denominator, labelled an approximation (the two ids are different namespaces).
  * the OAuth statements ride the SAME psql batch and connection, appended LAST, in one REPEATABLE READ
    READ ONLY transaction with ON_ERROR_STOP lifted for them only, and end in an `oauth_end` sentinel
    row. So a failure inside the block can never make the activation guard INDETERMINATE (it is a
    record, the guard may be a page), and a missing sentinel is recorded as `{"state":"unavailable"}`
    — never as a block of zeros, which would read as "nobody was challenged".
  * Aggregates only: `session_id` appears solely inside COUNT(DISTINCT …); no hash, key or id is printed.
  * A FUTURE pageable OAuth finding must declare `change_point = oauth_wall_at` (the frozen instant, in
    the DETECTOR_ENVELOPE contract that already refuses a change-attributed window starting before
    its change) before it may page; this block pages nothing and builds no DETECTOR_ENVELOPE.

THE PRINCIPAL RECORD (GROWTH-METER-PRINCIPAL-W1 CH2 R2.1) — record field `principal`, over the judged
day [d0, d1) and the same free metered rows: `principal_mix` (calls per `principal_kind`, NULL → `none`,
an unknown kind → `other`) and, over the openai client family's calls with a recorded egress match,
`openai_egress_match_pct` (share from a /24 the pinned ChatGPT snapshot covers wholly or partly),
`subject_present_pct` (share carrying `_meta["openai/subject"]`), `subjects` and
`subject_multi_session` (subjects seen with >= 2 session hashes). Both rates come from
`population_rate` (one statement each, the numerator a subset of its denominator); the mix and the
subject counts from one psql batch ending in a `pend` sentinel. Aggregates only — no hash leaves psql.
A failure here is recorded as `{"state":"unavailable"}` and never touches the activation guard.

THE SNAPSHOT PAGE (R2.2) — `CHATGPT_EGRESS_SNAPSHOT_STALE`, registry style (the wrapper's
CRITICAL_PERSISTENT cooldown, announce_resolution false). The pinned snapshot
(src/lib/egress-data/chatgpt-connectors.json) is what admits a ChatGPT subject; when OpenAI moves its
egress, its callers fall outside it and quietly keep their ip bucket (fail-safe). The judgment is
`population_rate.evaluate` over openai-family calls OUTSIDE the snapshot: FAIL iff the match is below
SNAPSHOT_MIN_MATCH_PCT (90 %). A streak of consecutive runs below the floor, keyed on the judged UTC
day, lives beside the envelope (STEPUP_SNAPSHOT_STATE_PATH): FAIL extends it, a measured match at or
above the floor (PASS, or `below_floor`) resets it, nothing measured (`empty_population`, e.g.
METER_PRINCIPAL=ip) holds it, and a same-day re-run is idempotent. A new snapshot (its creationTime)
is the change point: the run that FIRST sees it records 0 whatever its verdict, because the day it judges
was recorded wholly or partly under the old one; so a page always needs a whole day under the new one.
The page fires on the SNAPSHOT_SUSTAIN_RUNS-th (2nd) consecutive FAIL, through a DETECTOR_ENVELOPE the contract must FORWARD;
its body names the refresh. Token `CHATGPT_SNAPSHOT_VERDICT=PASS|FAIL|INDETERMINATE` every run (the
measurement, not the page). It pages in every STEPUP_MODE: it judges the meter's input, not the step-up.

THE CLIENT PAGE (GROWTH-METER-CLIENT-ALERT-W1) — `CHATGPT_PLATFORM_CLIENT_UNEXPECTED`, registry style like
the snapshot page (the wrapper's CRITICAL_PERSISTENT cooldown, announce_resolution false). Under
METER_PRINCIPAL=platform a keyless ChatGPT caller earns a per-user allowance on its own `openai/subject`.
OpenAI's egress also carries custom-GPT Actions, whose builder writes the request, so a caller there could
present a subject of its own choosing. ChatGPT's connector and Codex send a client string starting
`openai-mcp/` (77 of 77 platform rows from 2026-12-11 to 2026-12-19). Record field `platform_client`, over
EVERY request_log row of the judged day [d0, d1) with principal_kind = 'platform' (any tool, any tier):
`platform_rows`, `platform_unexpected` (those whose stored user_agent does not start with `openai-mcp/` —
exactly, case-sensitive, on the raw value; no stored client string is unexpected), and up to 3 unexpected
client strings, each cut to 40 characters and reduced to [A-Za-z0-9 ./()_-]. ONE predicate,
expected_client(), decides; psql hands over calls per client string (hex-encoded, so no byte a caller wrote
can break the row format) and their total in one read-only snapshot, and a total the groups do not add up to
is an instrument defect. Never a subject, session, address or hash. platform_unexpected >= 1 pages: one call
is the signal, no sustain (Mr.1 P6 A). The page passes through a DETECTOR_ENVELOPE (evidence = counts only,
so no caller-written string can refuse it); its body adds the client strings and the lever: METER_PRINCIPAL=
observe in the deploy dir's .env, `docker compose up -d mcp-server`, then read back `[meter-principal] mode=`.
A day with no platform row is PASS with its zero recorded. A day the read could not count is INDETERMINATE —
its own token `CHATGPT_PLATFORM_CLIENT_VERDICT=PASS|FAIL|INDETERMINATE`, printed once on every run — and no
page. A measured PASS clears the alert (silently). It pages in every STEPUP_MODE.

Verdict token: exactly one terminal `STEPUP_READOUT_VERDICT=PASS|FAIL|INDETERMINATE`.
  PASS          record written, every family evaluated, nothing paged (in off/shadow a breach is
                REPORTED in the record and the log, never paged)                    → exit 0
  FAIL          a page was handed to the wrapper: an activation breach in `live`,
                the snapshot page, or the client page                               → exit 0
                (a paging canary must not also mail cron; the TOKEN carries the verdict)
  INDETERMINATE the probe or the query could not be evaluated, or (live) the guard
                cannot decide, or the snapshot judgment itself failed (its record
                unavailable, an instrument defect, its streak state unreadable or
                unwritten, its envelope refused), or the client judgment did (its
                read unreadable, its counts inconsistent, its envelope refused) —
                and nothing was paged                                               → exit 3
A routine snapshot INDETERMINATE (`empty_population`, `below_floor`) never lifts the run.
A failed record append never changes the verdict; it prints `CANARY_RESULT_LOG_FAILED=` instead of
`CANARY_RESULT_LOG=`, so a run that wrote nothing never looks like one that did.

Usage:
  stepup-readout.py                 # the scheduled run
  stepup-readout.py --self-test     # hermetic: no docker, no psql, no wrapper, no result file
  stepup-readout.py --freeze-envelope [--flip-at ISO] [--force]   # the activation envelope (once, at the flip)
  stepup-readout.py --freeze-oauth-wall [ISO] [--force]           # the OAuth wall instant (once; default now)
      token STEPUP_OAUTH_WALL_VERDICT=WRITTEN|EXISTS|INDETERMINATE (exit 0/0/3); refuses to overwrite
      a frozen instant without --force, because every OAuth window is clipped at it.
Env: TG_WRAPPER · STEPUP_READOUT_LOG · STEPUP_ENVELOPE_PATH · STEPUP_OAUTH_WALL_PATH · STEPUP_CONFIG_STATE_PATH ·
     STEPUP_SNAPSHOT_STATE_PATH · ALGOVAULT_TG_TEST_INERT=1 (wrapper: no POST, no marker).
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ALERT_ID = "STEPUP_ACTIVATION_DROP"
CANARY = "stepup-readout"
APP_CONTAINER = "crypto-quant-signal-mcp-mcp-server-1"
PG_CONTAINER = "crypto-quant-signal-mcp-postgres-1"
PG_ROLE = "aoe_readonly"
PG_DB = "signal_performance"
WRAPPER = os.environ.get("TG_WRAPPER", "/opt/algovault-monitoring/send_telegram.sh")
LOG = os.environ.get("STEPUP_READOUT_LOG", "/var/log/algovault-stepup-readout.log")

GUARD_DROP = 0.30               # >= 30 % week-over-week drop in ACTIVATIONS (and beyond the envelope) pages
ACT_MIN_PRIOR_WEEK = 5          # a family needs >= 5 activating buckets in the prior week to page
ENVELOPE_WEEKS = 6              # the envelope = the largest of the 6 pre-flip weekly drops (7 weeks of counts)
ENVELOPE_PATH = os.environ.get("STEPUP_ENVELOPE_PATH", "/var/lib/algovault-monitoring/stepup-activation-envelope.json")
TOP_FAMILIES = 12               # bounds the record under canary_result_log's 8 KiB line cap
# The OAuth wall instant, frozen once by `--freeze-oauth-wall`, beside the envelope (same directory
# convention, so a host that relocates STEPUP_ENVELOPE_PATH relocates both).
OAUTH_WALL_PATH = os.environ.get("STEPUP_OAUTH_WALL_PATH",
                                 os.path.join(os.path.dirname(ENVELOPE_PATH), "stepup-oauth-wall.json"))
OAUTH_WINDOWS = (("1d", 1), ("7d", 7), ("30d", 30))
OAUTH_TOP = 8                   # per breakdown; the remainder is one `_other` count, so totals still reconcile
OAUTH_BLOCK_MAX_BYTES = 3200    # measured bound on the `oauth` field at its worst case (asserted in the self-test)
OAUTH_SIGNIN_RATE_NOTE = "approximation: identities authorized / challenged sessions"
# canary_result_log refuses a record line over 8192 B (MAX_LINE_BYTES). The `oauth` field is the OPTIONAL
# part of the daily record, so it yields: past this budget its breakdown maps are dropped, never the
# mandatory sections. 7700 leaves the record envelope (~130 B) and `envelopes` (~110 B) their room.
RECORD_BUDGET_BYTES = 7700  # threshold-exempt: a bound derived from canary_result_log's 8192 B line cap less the record envelope, not a calibration
OAUTH_BREAKDOWN_KEYS = ("challenges_by_reason_family", "challenges_by_pool", "oauth_authorized_by_via_outcome_host")

WEEK_DAYS = 7                   # the weekly leg is due once a whole post-flip week exists
# OPS-STEPUP-ACTIVATION-W2 ruling Q2 = C: the weekly leg judges post-change weeks against the frozen
# pre-change week only within this horizon, then retires (recorded, never paged). 28 = four judged
# weeks; past it the frozen baseline is aging into world drift and the step-up is the status quo.
WEEKLY_HORIZON_DAYS = 28  # threshold-exempt: an architect-ruled attribution horizon (W2 Q2), a bound not a calibration; a later (mode, N) change re-arms
# The last observed (mode, N), beside the envelope: what a step-up change is detected against.
CONFIG_STATE_PATH = os.environ.get("STEPUP_CONFIG_STATE_PATH",
                                   os.path.join(os.path.dirname(ENVELOPE_PATH), "stepup-config-observed.json"))
# The self-test must never write the host's real state: writes to the import-time path are refused in it.
_CONFIG_STATE_PATH_AT_IMPORT = CONFIG_STATE_PATH
EARLY_FIRST_DAY = 2             # the early leg judges post-flip days 2..6; day 1 is one day of noise
EARLY_LOOKBACK_DAYS = 42        # pre_min_L is taken over the 6 whole weeks before the flip day
# A COLLAPSE is post_L below HALF of the worst pre-flip run of the same length — "worst", so an
# ordinary slow stretch can never page, and "half", so the page means a break, not a dip.
EARLY_COLLAPSE_FACTOR = 2
# The FLOOR keeps a zero meaningful: when the worst pre-flip L-day run is under 4 activations, a
# post-flip zero is something the pre-flip tape already did, so it is evidence of nothing. Measured
# at the 2026-10-12 freeze: pre_min_L = 0, 3, 8, 13, 16 for L = 2..6, so this leg can first page at
# L = 4 and records `below_floor` before that (OPS-STEPUP-ACTIVATION-W1 ruling Q4 = ship as specced).
EARLY_MIN_PRE = 4
# The ip-hash version an envelope that predates the field was frozen under. Measured, not assumed:
# request_log carried ONLY `v2` ids for the 14 days before 2026-10-13 and the image exported 'v2'.
ENVELOPE_DEFAULT_IP_HASH_VERSION = "v2"

DETECTOR = "stepup-activation"                       # the DETECTOR_ENVELOPE `detector` of every page
CHANGE_POINT_SOURCE = "stepup-activation-envelope.json"  # where change_point.at comes from (the frozen flip)

# GROWTH-METER-PRINCIPAL-W1 CH2 R2.2 — the ChatGPT egress snapshot's staleness page.
SNAPSHOT_ALERT_ID = "CHATGPT_EGRESS_SNAPSHOT_STALE"
TG = WRAPPER                    # the name the alert registry's extractor reads at a Python call site
SNAPSHOT_DETECTOR = "chatgpt-egress-snapshot"
SNAPSHOT_FILE = "src/lib/egress-data/chatgpt-connectors.json"   # the pin R1.1 committed; the refresh rewrites it
SNAPSHOT_MIN_MATCH_PCT = 90  # threshold-exempt: spec-ruled floor (GROWTH-METER-PRINCIPAL-W1 R2.2); every openai-family row of the R0 window matched at the pin (counts in the vault audit)
SNAPSHOT_SUSTAIN_RUNS = 2  # threshold-exempt: spec-ruled sustain (GROWTH-METER-PRINCIPAL-W1 R2.2), consecutive runs below the floor
# Below this many openai-family calls a day the match is recorded INDETERMINATE (below_floor), never PASS.
SNAPSHOT_MIN_DEN = 30  # threshold-exempt: rule of three, 0 misses in 30 calls bounds the miss rate under 10 % at 95 %; a bound, not a calibration
# The streak of consecutive runs below the floor, beside the envelope (the canary's own state).
SNAPSHOT_STATE_PATH = os.environ.get("STEPUP_SNAPSHOT_STATE_PATH",
                                     os.path.join(os.path.dirname(ENVELOPE_PATH), "chatgpt-snapshot-streak.json"))
_SNAPSHOT_STATE_PATH_AT_IMPORT = SNAPSHOT_STATE_PATH
# request_log.principal_kind's values (CH1); NULL is recorded as `none`, anything else as `other`.
PRINCIPAL_KINDS = ("key", "oauth", "platform", "ip", "none")

# GROWTH-METER-CLIENT-ALERT-W1 — a per-user (platform) allowance going to a client other than ChatGPT's or
# Codex's own app.
CLIENT_ALERT_ID = "CHATGPT_PLATFORM_CLIENT_UNEXPECTED"
CLIENT_DETECTOR = "chatgpt-platform-client"
# What ChatGPT's connector and Codex send: `openai-mcp/1.0.0` and `openai-mcp/1.0.0 (Codex)` were the only client
# strings on the 77 platform rows from 2026-12-11 to 2026-12-19 (vault audits/GROWTH-METER-PRINCIPAL-W1-review-7.md).
EXPECTED_CLIENT_PREFIX = "openai-mcp/"
CLIENT_PAGE_AT = 1  # threshold-exempt: spec-ruled (Mr.1 P6 A, GROWTH-METER-CLIENT-ALERT-W1 R2): one call is the signal, no sustain
CLIENT_BODY_MAX = 3  # threshold-exempt: spec-ruled body bound (GROWTH-METER-CLIENT-ALERT-W1 R2), at most 3 client strings
CLIENT_LABEL_CHARS = 40  # threshold-exempt: spec-ruled body bound (GROWTH-METER-CLIENT-ALERT-W1 R2), each string cut to 40 characters
# psql groups on this many leading characters: wider than the prefix test (11) and the label (40), so neither
# can tell two grouped strings apart; it bounds the bytes a caller-written string puts through psql.
CLIENT_GROUP_CHARS = 64  # threshold-exempt: a width bound wider than both readers of the string, not a calibration
_CLIENT_LABEL_DROP = re.compile(r"[^A-Za-z0-9 ./()_-]")
_CLIENT_HEX = re.compile(r"(?:[0-9a-f]{2})*")

DAY = timedelta(days=1)
LAST_FIRE: dict = {}
LAST_CLEAR: dict = {}
LAST_RECORD: list = []

# The probe runs INSIDE the app container. It prints ONE JSON object
# {mode, n, d0, d1, ref, weeks, ip_hash_version, series_from, free, egress_snapshot, sql}. The
# activation windows end at
# REF: today 00:00Z for the daily run, or the flip's UTC day for `--freeze-envelope` (STEPUP_REF_ISO).
# The `actd` SELECT is the ONE first-activation derivation: the inner DISTINCT ON keeps each
# PRINCIPAL's (coalesce(principal_hash, ip_hash): a recorded ChatGPT subject, else the ip bucket)
# earliest free metered row tagged with the DEPLOYED ip-hash version (never a literal),
# and the outer SELECT counts those first rows per (family, UTC day) from SERIES_FROM to REF —
# the earlier of STEPUP_SERIES_FROM (the guard's pre-flip lookback) and REF - WEEKS weeks. Only
# aggregates leave psql. (No `//` comments inside PROBE_JS: the ops-surface guards strip them as
# comments, and they are string CONTENT here.) `sql` is a set of labelled SELECTs whose rows are
# `label|a|b|c|d`; nothing in it is printed. `free` is the FREE predicate itself, so the principal
# record's statements (built here, in Python, over [d0, d1)) read exactly the rows the rest do;
# `egress_snapshot` is the deployed snapshot's {prefixes, creationTime}, or null.
PROBE_JS = r"""
const { hashIp, IP_HASH_VERSION } = require('/app/dist/lib/analytics.js');
const { billablePredicate } = require('/app/dist/lib/call-class.js');
const plans = require('/app/dist/lib/plans.js');
const q = (v) => "'" + String(v).replace(/'/g, "''") + "'";
const DAY = 86400e3;
const now = Date.now();
const d1 = new Date(Math.floor(now / DAY) * DAY);          // today 00:00Z — the last complete day ends here
const D1 = d1.toISOString();
const D0 = new Date(d1.getTime() - DAY).toISOString();    // yesterday 00:00Z
const W7 = new Date(d1.getTime() - 7 * DAY).toISOString();
const W14 = new Date(d1.getTime() - 14 * DAY).toISOString();
const W30 = new Date(now - 30 * DAY).toISOString();
const T30 = new Date(d1.getTime() - 30 * DAY).toISOString();   // chat_attempts_30d: [T0 - 30 d, T0), T0 = today 00:00Z
const REF = process.env.STEPUP_REF_ISO ? new Date(Math.floor(Date.parse(process.env.STEPUP_REF_ISO) / DAY) * DAY) : d1;
const RISO = REF.toISOString();
const WEEKS = Math.max(2, Math.min(12, parseInt(process.env.STEPUP_WEEKS || '2', 10) || 2));
const VER = String(IP_HASH_VERSION);
if (!/^[A-Za-z0-9]+$/.test(VER)) throw new Error('IP_HASH_VERSION is not a plain tag: ' + VER);
const SF = process.env.STEPUP_SERIES_FROM ? Math.floor(Date.parse(process.env.STEPUP_SERIES_FROM) / DAY) * DAY : NaN;
const FROM = new Date(Math.min(Number.isFinite(SF) ? SF : Infinity, REF.getTime() - WEEKS * 7 * DAY));
const FISO = FROM.toISOString();
const PE = require('/app/dist/lib/platform-egress.js');
const A = PE.anthropicEgressNetworks().map((n) => hashIp(n));
let SNAP = null;
try { const s = PE.chatgptEgressSnapshot(); SNAP = { prefixes: Number(s.prefixes), creationTime: String(s.creationTime) }; } catch (e) { SNAP = null; }
const p = billablePredicate();
let k = 0;
const BILL = p.sql.replace(/\?/g, () => q(p.params[k++]));
const IN_A = '(' + A.map(q).join(',') + ')';
const FREE = "license_tier = 'free' AND coalesce(is_bot_internal, false) = false AND " + BILL;
const pool = (col) => 'CASE WHEN ' + col + ' IN ' + IN_A + " THEN 'anthropic' ELSE 'other' END";
const CHAT = "('claude', 'openai')";
const sql = [
  "SELECT 'calls_1d', " + pool('ip_hash') + ", coalesce(client_name, '<null>'), count(*), count(DISTINCT ip_hash) FROM request_log WHERE " + FREE +
    ' AND "timestamp" >= ' + q(D0) + ' AND "timestamp" < ' + q(D1) + ' GROUP BY 2, 3;',
  "SELECT 'anthropic_30d', count(*), count(DISTINCT ip_hash), '', '' FROM request_log WHERE " + FREE +
    ' AND "timestamp" >= ' + q(W30) + ' AND ip_hash IN ' + IN_A + ';',
  "SELECT 'chat_30d', count(DISTINCT c) FILTER (WHERE a OR f = 'claude'), count(DISTINCT c) FILTER (WHERE f = 'openai'), " +
    'count(DISTINCT c) FILTER (WHERE a OR f IN ' + CHAT + "), '' FROM (" +
    'SELECT ip_hash AS c, ip_hash IN ' + IN_A + ' AS a, client_name AS f FROM request_log WHERE ' + FREE +
    ' AND "timestamp" >= ' + q(T30) + ' AND "timestamp" < ' + q(D1) + ' AND (ip_hash IN ' + IN_A + ' OR client_name IN ' + CHAT + ')' +
    " UNION ALL SELECT session_id, session_id IN " + IN_A + ", meta_json::jsonb->>'client_family' FROM funnel_events WHERE event_type = 'quota_hit_block' AND ts >= " +
    q(T30) + '::timestamptz AND ts < ' + q(D1) + "::timestamptz AND (session_id IN " + IN_A + " OR meta_json::jsonb->>'client_family' IN " + CHAT + ')) u;',
  "SELECT 'stepup_1d', event_type, coalesce(meta_json::jsonb->>'client_family', '<null>'), " +
    pool("substr(meta_json::jsonb->>'bucket', 6)") + ", count(*) FROM funnel_events WHERE event_type IN ('stepup_would_gate', 'stepup_gated') AND ts >= " +
    q(D0) + '::timestamptz AND ts < ' + q(D1) + '::timestamptz GROUP BY 2, 3, 4;',
  "SELECT 'qhb_1d', " + pool('session_id') + ", count(*), count(DISTINCT session_id), '' FROM funnel_events WHERE event_type = 'quota_hit_block' AND ts >= " +
    q(D0) + '::timestamptz AND ts < ' + q(D1) + '::timestamptz GROUP BY 2;',
  "SELECT 'act', coalesce(client_name, '<null>'), count(*) FILTER (WHERE \"timestamp\" >= " + q(W7) + '), count(*) FILTER (WHERE "timestamp" < ' + q(W7) +
    '), count(DISTINCT ip_hash) FILTER (WHERE "timestamp" >= ' + q(W7) + ') FROM request_log WHERE ' + FREE +
    ' AND "timestamp" >= ' + q(W14) + ' AND "timestamp" < ' + q(D1) + ' GROUP BY 2;',
  "SELECT 'actd', family, to_char(first_ts::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD'), count(*), '' FROM (SELECT DISTINCT ON (coalesce(principal_hash, ip_hash)) " +
    "coalesce(principal_hash, ip_hash) AS principal, coalesce(client_name, '<null>') AS family, \"timestamp\" AS first_ts FROM request_log WHERE " + FREE +
    ' AND ip_hash LIKE ' + q(VER + ':%') + ' AND "timestamp" < ' + q(RISO) + ' ORDER BY coalesce(principal_hash, ip_hash), "timestamp") f WHERE first_ts >= ' + q(FISO) + ' GROUP BY 2, 3;',
].join('\n');
process.stdout.write(JSON.stringify({ mode: plans.resolveStepupMode(process.env), n: plans.FREE_KEYLESS_MONTHLY_CALLS_RULED, d0: D0, d1: D1, ref: RISO, weeks: WEEKS, ip_hash_version: VER, series_from: FISO, free: FREE, egress_snapshot: SNAP, sql }));
"""


def _fd_is_file(fd: int, path: str) -> bool:
    """True when file descriptor `fd` IS `path` (same device + inode)."""
    try:
        a, b = os.fstat(fd), os.stat(path)
        return (a.st_dev, a.st_ino) == (b.st_dev, b.st_ino)
    except (OSError, ValueError):
        return False


def log(msg: str) -> None:
    """Print, and append to LOG — unless stdout already IS the log, or this is the self-test.

    The cron line appends stdout to LOG, so appending here as well wrote every line TWICE (measured
    on the first cron-faithful run, 2026-10-12T08:28:56Z). Same class, same fix as the sibling
    client-claim-freshness.py: detected by inode, not an env flag, so a manual run still logs. The
    self-test prints only — its fixture rows read as live activation data in the production log
    (same day, 08:28:46Z)."""
    line = "%s %s" % (datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), msg)
    print(line, flush=True)
    if _selftest_mode():
        return
    try:
        stdout_fd = sys.stdout.fileno()
    except (AttributeError, OSError, ValueError):
        stdout_fd = -1
    if stdout_fd >= 0 and _fd_is_file(stdout_fd, LOG):
        return
    try:
        with open(LOG, "a", encoding="utf-8") as fh:
            fh.write(line + "\n")
    except OSError:
        pass  # the log is evidence, not the contract; the token is the contract


# ── pure logic (fixture-drivable — what --self-test exercises) ──────────────────────────────────


def _int(s: str) -> int:
    try:
        return int(str(s).strip())
    except (TypeError, ValueError):
        return 0


_TS_RE = re.compile(r"^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$")


def parse_ts(value):
    """A strict ISO-8601 instant → aware UTC datetime, or None. Strict on purpose: the windows this
    guard judges are decided by these values, so an unparseable one must be a refusal, never a guess
    (and `datetime.fromisoformat` differs between the hosts' 3.12 and an operator's 3.9)."""
    m = _TS_RE.match(str(value or ""))
    if not m:
        return None
    y, mo, d, h, mi, s, frac, tz = m.groups()
    try:
        dt = datetime(int(y), int(mo), int(d), int(h), int(mi), int(s), int((frac or "0").ljust(6, "0")))
    except ValueError:
        return None
    if tz == "Z":
        off = timedelta(0)
    else:
        sign = 1 if tz[0] == "+" else -1
        off = sign * timedelta(hours=int(tz[1:3]), minutes=int(tz[4:6]))
    return (dt - off).replace(tzinfo=timezone.utc)


def midnight(d: date) -> datetime:
    return datetime(d.year, d.month, d.day, tzinfo=timezone.utc)


def first_midnight_at_or_after(ts: datetime) -> datetime:
    """P0: the first UTC midnight at or after the change instant."""
    m = midnight(ts.date())
    return m if m == ts else m + DAY


def window_phase(start: datetime, end: datetime, change_at: datetime) -> str:
    """'post' iff the window starts at or after the change; 'pre' iff it ends at or before it;
    else 'straddles'. THE ONE classifier: every window this guard judges is classified here."""
    if start >= change_at:
        return "post"
    if end <= change_at:
        return "pre"
    return "straddles"


def iso(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_rows(text: str) -> dict:
    """psql `-tA -F|` output → structured aggregates. Unknown labels are ignored, never fatal."""
    out = {"calls_1d": [], "anthropic_30d": {"calls": 0, "buckets": 0}, "chat_30d": None, "stepup_1d": [], "qhb_1d": [],
           "act": [], "actd": []}
    for line in text.splitlines():
        parts = line.split("|")
        if len(parts) < 2:
            continue
        label = parts[0]
        if label == "calls_1d" and len(parts) >= 5:
            out["calls_1d"].append({"pool": parts[1], "family": parts[2], "calls": _int(parts[3]), "buckets": _int(parts[4])})
        elif label == "anthropic_30d" and len(parts) >= 3:
            out["anthropic_30d"] = {"calls": _int(parts[1]), "buckets": _int(parts[2])}
        elif label == "chat_30d" and len(parts) >= 4:
            # Each value is the query's own distinct count — `total` is never re-derived here.
            out["chat_30d"] = {"anthropic": _int(parts[1]), "openai": _int(parts[2]), "total": _int(parts[3])}
        elif label == "stepup_1d" and len(parts) >= 5:
            out["stepup_1d"].append({"event": parts[1], "family": parts[2], "pool": parts[3], "count": _int(parts[4])})
        elif label == "qhb_1d" and len(parts) >= 4:
            out["qhb_1d"].append({"pool": parts[1], "events": _int(parts[2]), "sessions": _int(parts[3])})
        elif label == "act" and len(parts) >= 5:
            out["act"].append({"family": parts[1], "cur7": _int(parts[2]), "prev7": _int(parts[3]), "buckets7": _int(parts[4])})
        elif label == "actd" and len(parts) >= 4:
            try:
                day = date.fromisoformat(parts[2])
            except ValueError:
                continue
            out["actd"].append({"family": parts[1], "day": day, "n": _int(parts[3])})
    return out


def daily_by_family(actd: list[dict]) -> dict:
    """{family: {UTC day: first activations that day}} — the ONE first-activation series."""
    out: dict = {}
    for r in actd:
        fam = out.setdefault(r["family"], {})
        fam[r["day"]] = fam.get(r["day"], 0) + r["n"]
    return out


def pooled_daily(daily: dict) -> dict:
    out: dict = {}
    for series in daily.values():
        for d, n in series.items():
            out[d] = out.get(d, 0) + n
    return out


def window_total(series: dict, start: datetime, end: datetime) -> int:
    """Activations on the UTC days in [start, end) — both bounds are midnights."""
    total, d = 0, start.date()
    while d < end.date():
        total += series.get(d, 0)
        d += DAY
    return total


def window_daily(series: dict, start: datetime, end: datetime) -> str:
    """The per-day counts of [start, end), comma-joined, oldest first ('' for an empty window)."""
    out, d = [], start.date()
    while d < end.date():
        out.append(str(series.get(d, 0)))
        d += DAY
    return ",".join(out)


def weekly_from_daily(daily: dict, ref: datetime, weeks: int) -> dict:
    """{family: [A_0, …, A_(weeks-1)]}: A_j = activations in the j-th 7-day window before REF
    (j = 0 the most recent) — a projection of the daily series, never a second query."""
    out = {}
    for fam, series in daily.items():
        out[fam] = [window_total(series, ref - (j + 1) * WEEK_DAYS * DAY, ref - j * WEEK_DAYS * DAY)
                    for j in range(weeks)]
    return out


def evaluate_volume(act: list[dict]) -> list[dict]:
    """Call volume per family, last 7 complete days vs the 7 before. REPORTED, NEVER PAGED (Q1)."""
    out = []
    for row in sorted(act, key=lambda r: -r["prev7"]):
        prev, cur = row["prev7"], row["cur7"]
        drop = (prev - cur) / prev if prev > 0 else 0.0  # ratio-exempt: week-over-week change of ONE measure (one statement, one FROM/WHERE, two adjacent 7-day FILTER windows) — a signed delta, not an event rate over a population
        out.append({**row, "drop_pct": round(drop * 100, 1)})
    return out


def week_drop(prev: int, cur: int):
    """(prev - cur) / prev, or None when there was no prior week to fall from."""
    return (prev - cur) / prev if prev > 0 else None  # ratio-exempt: week-over-week change of ONE measure (one family's activating buckets in two adjacent 7-day windows of one statement) — a signed delta, not an event rate over a population


def compute_envelope(weekly: dict) -> dict:
    """Per family: the 7 pre-flip weekly counts, the 6 weekly drops (week j against week j+1; None
    where week j+1 had no activations) and their MAXIMUM — the envelope a live drop must exceed."""
    fams = {}
    for fam, a in weekly.items():
        a = (list(a) + [0] * (ENVELOPE_WEEKS + 1))[:ENVELOPE_WEEKS + 1]
        drops = [week_drop(a[j + 1], a[j]) for j in range(ENVELOPE_WEEKS)]
        defined = [d for d in drops if d is not None]
        fams[fam] = {
            "weekly": a,
            "drops_pct": [None if d is None else round(d * 100, 1) for d in drops],
            "envelope_pct": round(max(defined) * 100, 1) if defined else None,
        }
    return fams


def judge_week(prior: int, cur: int, env_pct):
    """(state, drop_pct) for one family's judged week — the CH4 ruling's rule, unchanged. States, in
    order: below_floor (prior < ACT_MIN_PRIOR_WEEK) · ok (drop < GUARD_DROP, or growth) ·
    no_envelope (no defined pre-flip drop — UNDEFINED, never a page) · within_envelope (drop <= the
    envelope) · breach. WHICH weeks reach it is decided by evaluate_weekly_leg, never here."""
    d = week_drop(prior, cur)
    drop_pct = None if d is None else round(d * 100, 1)
    if prior < ACT_MIN_PRIOR_WEEK:
        return "below_floor", drop_pct
    if d is None or d < GUARD_DROP:
        return "ok", drop_pct
    if env_pct is None:
        return "no_envelope", drop_pct
    if drop_pct <= env_pct:
        return "within_envelope", drop_pct
    return "breach", drop_pct


def change_point(env_doc, probe_version: str):
    """The guard's change instant and instrument, from the frozen envelope: ((flip, r0, version), None)
    when the guard can decide, else (None, reason). The reason is what an INDETERMINATE says."""
    if env_doc is None:
        return None, "no frozen activation envelope"
    flip = parse_ts(env_doc.get("flipped_at"))
    if flip is None:
        return None, ("the frozen envelope carries no readable flipped_at (%r) — the guard cannot tell "
                      "post-flip time from pre-flip time" % env_doc.get("flipped_at"))
    r0 = parse_ts(env_doc.get("reference_day"))
    if r0 is None or r0 != midnight(r0.date()) or r0 > flip:
        return None, ("the frozen envelope's reference_day %r is not a UTC midnight at or before the change"
                      % env_doc.get("reference_day"))
    version = env_doc.get("ip_hash_version") or ENVELOPE_DEFAULT_IP_HASH_VERSION
    if probe_version != version:
        return None, ("ip-hash instrument changed since the envelope froze (envelope %s, deployed %s) — "
                      "re-freeze at the rotation" % (version, probe_version))
    return (flip, r0, version), None


def evaluate_weekly_leg(daily: dict, env_doc: dict, ref: datetime, flip: datetime, r0: datetime):
    """(leg, rows). The judged week is cur = [REF - 7 d, REF); prior is ALWAYS the envelope's
    weekly[0], the last whole PRE-change week [R0 - 7 d, R0), frozen at the change — so a verdict
    contrasts post-change time against pre-change time and nothing else (OPS-STEPUP-ACTIVATION-W2: a
    measured post-change prior carries the same treatment as cur, so its contrast on the change is
    zero by construction). States: `not_due` while cur is not wholly post-change (L < 7) · `judged`
    for 7 <= L <= WEEKLY_HORIZON_DAYS · `retired` past the horizon. Every state reports the counts so
    the record still shows what moved; only `judged` can reach judge_week's breach."""
    p0 = first_midnight_at_or_after(flip)
    post_days = max(0, (ref - p0).days)
    cur_from, cur_to = ref - WEEK_DAYS * DAY, ref
    prior_from, prior_to = r0 - WEEK_DAYS * DAY, r0
    phase = window_phase(cur_from, cur_to, flip)
    prior_phase = window_phase(prior_from, prior_to, flip)
    if phase != "post":
        state = "not_due"
    elif post_days > WEEKLY_HORIZON_DAYS:
        state = "retired"
    else:
        state = "judged"
    env_fams = env_doc.get("families") or {}
    rows = []
    for fam in set(daily) | set(env_fams):
        series = daily.get(fam, {})
        env_row = env_fams.get(fam) or {}
        cur = window_total(series, cur_from, cur_to)
        prior = _int((env_row.get("weekly") or [0])[0])
        env_pct = env_row.get("envelope_pct")
        judged, drop_pct = judge_week(prior, cur, env_pct)
        rows.append({"family": fam, "prev_w": prior, "cur_w": cur, "drop_pct": drop_pct,
                     "envelope_pct": env_pct, "state": judged if state == "judged" else state,
                     "daily": window_daily(series, cur_from, cur_to)})
    rows.sort(key=lambda j: (-j["prev_w"], -j["cur_w"], j["family"]))
    leg = {"state": state, "window_from": iso(cur_from), "window_to": iso(cur_to),
           "phase": phase, "prior_from": iso(prior_from), "prior_to": iso(prior_to), "prior_phase": prior_phase,
           "prior_source": "envelope_week0", "post_days": post_days, "horizon_days": WEEKLY_HORIZON_DAYS,
           "flipped_at": iso(flip)}
    if state == "not_due":
        leg["due_run"] = (p0 + WEEK_DAYS * DAY).date().isoformat()
    elif state == "retired":
        leg["retired_from"] = (p0 + (WEEKLY_HORIZON_DAYS + 1) * DAY).date().isoformat()
    return leg, rows


def evaluate_early_leg(daily: dict, ref: datetime, flip: datetime, r0: datetime) -> dict:
    """Pooled activations over the first post-flip days [P0, REF), against the smallest pooled total
    of any run of the same length inside [R0 - 42 d, R0). post and pre_min are recorded in every
    state; only 2 <= L <= 6 can page."""
    p0 = first_midnight_at_or_after(flip)
    post_days = max(0, (ref - p0).days)
    pooled = pooled_daily(daily)
    start = p0 if ref > p0 else ref
    post = window_total(pooled, start, ref)
    pre_min = None
    if 1 <= post_days <= EARLY_LOOKBACK_DAYS:
        lo = r0 - EARLY_LOOKBACK_DAYS * DAY
        pre_min = min(window_total(pooled, lo + i * DAY, lo + (i + post_days) * DAY)
                      for i in range(EARLY_LOOKBACK_DAYS - post_days + 1))
    if post_days < EARLY_FIRST_DAY:
        state = "not_due"
    elif post_days >= WEEK_DAYS:
        state = "retired"
    elif pre_min is None or pre_min < EARLY_MIN_PRE:
        state = "below_floor"
    elif EARLY_COLLAPSE_FACTOR * post < pre_min:
        state = "early_collapse"
    else:
        state = "ok"
    leg = {"state": state, "window_from": iso(start), "window_to": iso(ref), "phase": window_phase(start, ref, flip),
           "post_days": post_days, "post": post, "pre_min": pre_min, "daily": window_daily(pooled, start, ref),
           "pre_from": iso(r0 - EARLY_LOOKBACK_DAYS * DAY), "pre_to": iso(r0), "flipped_at": iso(flip)}
    if state == "not_due":
        leg["due_run"] = (p0 + EARLY_FIRST_DAY * DAY).date().isoformat()
    return leg


def load_envelope(path=None):
    """(document, None) for a readable frozen envelope, else (None, reason)."""
    target = path or ENVELOPE_PATH
    try:
        doc = json.loads(Path(target).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None, "absent at %s" % target
    except (OSError, ValueError) as e:
        return None, "unreadable: %s" % str(e)[:120]
    if not isinstance(doc, dict) or not isinstance(doc.get("families"), dict) or not doc.get("reference_day"):
        return None, "malformed (no families / reference_day)"
    return doc, None


def load_config_state(path=None):
    """(doc, None) for a readable last-observed step-up config, else (None, reason)."""
    target = path or CONFIG_STATE_PATH
    try:
        doc = json.loads(Path(target).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None, "absent"
    except (OSError, ValueError) as e:
        return None, "unreadable: %s" % str(e)[:120]
    if not isinstance(doc, dict) or doc.get("mode") not in ("off", "shadow", "live") \
            or parse_ts(doc.get("observed_at")) is None:
        return None, "malformed (no mode / observed_at)"
    return doc, None


def write_config_state(doc: dict, path=None):
    """(ok, detail). Atomic. In the self-test, a write to the import-time path is refused, so a
    fixture can never overwrite the host's real last-observed pair."""
    target = path or CONFIG_STATE_PATH
    if _selftest_mode() and target == _CONFIG_STATE_PATH_AT_IMPORT:
        return False, "refused: the self-test may not write the production state path"
    try:
        tmp = target + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(doc, fh, sort_keys=True)
            fh.write("\n")
        os.replace(tmp, target)
        return True, target
    except OSError as e:
        return False, "write failed: %s" % str(e)[:120]


def rearm_decision(state, env_doc, probe: dict, started_at: str):
    """PURE. Compare the resolved (mode, N) with the last observed pair. Returns (action, detail):
      ("same", state)    unchanged — state is the pair with observed_at advanced to this run
      ("seed", state)    nothing to compare against — state is this run's pair
      ("changed", change) the step-up changed — change = {from, to, earliest, latest}
    The last observed pair is whichever of the state file and the envelope's freeze record
    (mode_at_freeze / n_at_freeze at computed_at) was observed LATER, so a re-freeze whose state write
    failed is not detected again on the next run. An unknown N (an envelope frozen before the field
    existed) is compared on mode only."""
    cur = {"mode": probe.get("mode"), "n": probe.get("n")}
    cands = []
    if state is not None:
        cands.append({"mode": state.get("mode"), "n": state.get("n"), "observed_at": state.get("observed_at")})
    if env_doc and env_doc.get("mode_at_freeze") in ("off", "shadow", "live") and parse_ts(env_doc.get("computed_at")):
        cands.append({"mode": env_doc.get("mode_at_freeze"), "n": env_doc.get("n_at_freeze"),
                      "observed_at": env_doc.get("computed_at")})
    advanced = {**cur, "observed_at": started_at}
    if not cands:
        return "seed", advanced
    prev = max(cands, key=lambda c: parse_ts(c["observed_at"]))
    changed = prev["mode"] != cur["mode"] or (prev["n"] is not None and prev["n"] != cur["n"])
    if not changed:
        return "same", advanced
    return "changed", {"from": {"mode": prev["mode"], "n": prev["n"]}, "to": cur,
                       "earliest": prev["observed_at"], "latest": started_at}


def series_from_for(env_doc) -> str | None:
    """The lookback the probe must cover for the early leg: [R0 - 42 d, …). None ⇒ the probe's own
    default (REF - 2 weeks), which is all the weekly leg needs."""
    r0 = parse_ts((env_doc or {}).get("reference_day"))
    return iso(r0 - EARLY_LOOKBACK_DAYS * DAY) if r0 else None


# ── the OAuth block: a record of the step-up wall's sign-in funnel (never a page) ──────────────────


def load_oauth_wall(path=None):
    """(wall instant, None) for a readable frozen file, else (None, reason). Absent and unreadable are
    BOTH `not_due` to the record; the reason only reaches the log."""
    target = path or OAUTH_WALL_PATH
    try:
        doc = json.loads(Path(target).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None, "absent at %s" % target
    except (OSError, ValueError) as e:
        return None, "unreadable: %s" % str(e)[:120]
    at = parse_ts(doc.get("oauth_wall_at")) if isinstance(doc, dict) else None
    if at is None:
        return None, "malformed (no ISO-8601 oauth_wall_at)"
    return at, None


def oauth_window_bounds(wall_at: datetime, ref: datetime) -> dict:
    """{window: (start, end)}: every window ends at T0 and starts at max(T0 - k, oauth_wall_at). A
    wall at or after T0 leaves the window empty (start == end); never inverted."""
    out = {}
    for name, days in OAUTH_WINDOWS:
        start = max(ref - days * DAY, wall_at)
        out[name] = (min(start, ref), ref)
    return out


def _sql_lit(v) -> str:
    return "'" + str(v).replace("'", "''") + "'"


def _meta_col(key: str) -> str:
    """A funnel_events meta field as a bounded, pipe-free label (psql's separator is `|`)."""
    return "replace(coalesce(meta_json::jsonb->>%s, '<null>'), '|', '/')" % _sql_lit(key)


def oauth_sql(bounds: dict) -> str:
    """The OAuth statements, appended LAST to the readout's one psql batch. One REPEATABLE READ READ ONLY
    transaction so every number in a run comes from one snapshot; ON_ERROR_STOP is lifted for these
    statements ONLY (an error aborts the transaction, every later statement fails, and the `oauth_end`
    sentinel never prints — recorded as `unavailable`, never as zeros). `session_id` appears only inside
    COUNT(DISTINCT …): aggregates leave psql, never an id. Returns "" when no window has any span."""
    live = [(name, s, e) for name, (s, e) in bounds.items() if s < e]
    if not live:
        return ""
    out = ["", "\\unset ON_ERROR_STOP", "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;"]
    for name, s, e in live:
        rng = "ts >= %s::timestamptz AND ts < %s::timestamptz" % (_sql_lit(iso(s)), _sql_lit(iso(e)))
        w = _sql_lit(name)
        out.append("SELECT 'oauth_chal', %s, %s, %s, %s, count(*) FROM funnel_events WHERE event_type = 'stepup_challenge' AND %s GROUP BY 3, 4, 5;"
                   % (w, _meta_col("reason"), _meta_col("client_family"), _meta_col("pool"), rng))
        out.append("SELECT 'oauth_chal_tot', %s, count(*), count(DISTINCT session_id), '' FROM funnel_events WHERE event_type = 'stepup_challenge' AND %s;"
                   % (w, rng))
        out.append("SELECT 'oauth_auth', %s, %s, %s, %s, count(*) FROM funnel_events WHERE event_type = 'oauth_authorized' AND %s GROUP BY 3, 4, 5;"
                   % (w, _meta_col("via"), _meta_col("outcome"), _meta_col("client_host"), rng))
        out.append("SELECT 'oauth_auth_tot', %s, count(*), count(DISTINCT session_id), '' FROM funnel_events WHERE event_type = 'oauth_authorized' AND %s;"
                   % (w, rng))
    out += ["SELECT 'oauth_end', 1, '', '', '';", "COMMIT;"]
    return "\n".join(out)


def parse_oauth_rows(text: str) -> dict:
    """psql output → {"end": bool, window: {chal, chal_tot, auth, auth_tot}}. Labels the readout does not
    own are ignored, so this reads the SAME text parse_rows reads."""
    out: dict = {"end": False}
    for line in text.splitlines():
        parts = line.split("|")
        label = parts[0]
        if label == "oauth_end":
            out["end"] = True
            continue
        if not label.startswith("oauth_") or len(parts) < 4:
            continue
        w = out.setdefault(parts[1], {"chal": {}, "chal_tot": None, "auth": {}, "auth_tot": None})
        if label == "oauth_chal" and len(parts) >= 6:
            w["chal"][(parts[2], parts[3], parts[4])] = w["chal"].get((parts[2], parts[3], parts[4]), 0) + _int(parts[5])
        elif label == "oauth_auth" and len(parts) >= 6:
            w["auth"][(parts[2], parts[3], parts[4])] = w["auth"].get((parts[2], parts[3], parts[4]), 0) + _int(parts[5])
        elif label == "oauth_chal_tot":
            w["chal_tot"] = (_int(parts[2]), _int(parts[3]))
        elif label == "oauth_auth_tot":
            w["auth_tot"] = (_int(parts[2]), _int(parts[3]))
    return out


def _top(counts: dict, n: int = OAUTH_TOP) -> dict:
    items = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    out = dict(items[:n])
    rest = sum(v for _k, v in items[n:])
    if rest:
        out["_other"] = rest
    return out


def oauth_window(parsed: dict, name: str, start: datetime, end: datetime) -> dict:
    w = parsed.get(name) or {"chal": {}, "chal_tot": None, "auth": {}, "auth_tot": None}
    chal_events, chal_sessions = w["chal_tot"] or (0, 0)
    auth_events, active = w["auth_tot"] or (0, 0)
    by_rf: dict = {}
    by_pool: dict = {}
    for (reason, family, pool), n in w["chal"].items():
        by_rf["%s|%s" % (reason, family)] = by_rf.get("%s|%s" % (reason, family), 0) + n
        by_pool[pool] = by_pool.get(pool, 0) + n
    by_via: dict = {}
    paid = 0
    for (via, outcome, host), n in w["auth"].items():
        by_via["%s|%s|%s" % (via, outcome, host)] = n
        if outcome == "PAID":
            paid += n
    return {
        "from": iso(start), "to": iso(end), "empty": start >= end,
        "challenges": chal_events, "challenged_sessions": chal_sessions,
        "challenges_by_reason_family": _top(by_rf), "challenges_by_pool": _top(by_pool),
        "oauth_authorized": auth_events, "oauth_authorized_by_via_outcome_host": _top(by_via),
        "paid_signins": paid, "oauth_active": active,
        "signin_rate": round(active / chal_sessions, 4) if chal_sessions > 0 else None,
        "signin_rate_note": OAUTH_SIGNIN_RATE_NOTE,
    }


def _drop_breakdowns(oauth: dict) -> None:
    for w in oauth["windows"].values():
        for k in OAUTH_BREAKDOWN_KEYS:
            w.pop(k, None)


def _drop_window_bounds(oauth: dict) -> None:
    """Each window's from/to/empty follow from oauth_wall_at and T0; its note is a constant."""
    for w in oauth["windows"].values():
        for k in ("from", "to", "empty", "signin_rate_note"):
            w.pop(k, None)


def _drop_windows(oauth: dict) -> None:
    oauth.pop("windows", None)


# The order the OPTIONAL `oauth` field yields in, one step at a time, only while the record is still
# over budget. GROWTH-METER-PRINCIPAL-W1 CH2 made `principal` and `snapshot_stale` mandatory, and at
# full saturation the first step alone no longer frees enough (measured in the self-test).
OAUTH_YIELD = (("breakdowns dropped", _drop_breakdowns),
               ("window bounds dropped", _drop_window_bounds),
               ("windows dropped", _drop_windows))


def fit_oauth(metrics: dict) -> bool:
    """Keep the daily record under the line cap by shrinking the OPTIONAL `oauth` field: while the
    record is over RECORD_BUDGET_BYTES, apply the next OAUTH_YIELD step — breakdown maps first (totals,
    session counts and the rate stay), then each window's bounds, then the windows (state and
    oauth_wall_at always stay) — and say which. True iff it trimmed. Never touches any other field."""
    oauth = metrics.get("oauth") or {}
    if oauth.get("state") != "recorded":
        return False
    done = []
    for label, step in OAUTH_YIELD:
        if len(json.dumps(metrics, separators=(",", ":")).encode("utf-8")) <= RECORD_BUDGET_BYTES:
            break
        step(oauth)
        done.append(label)
    if done:
        oauth["trimmed"] = "%s to keep the daily record under the line cap" % ", ".join(done)
    return bool(done)


def _drop_units(metrics: dict) -> None:
    """`units` is constant prose; this file's docstring carries it."""
    metrics.pop("units", None)


def _drop_client_strings(metrics: dict) -> None:
    """The page body and the PLATFORM_CLIENT log line carry the client strings."""
    (metrics.get("platform_client") or {}).pop("clients", None)


def _drop_client_detail(metrics: dict) -> None:
    """The PLATFORM_CLIENT log line carries the detail whole."""
    (metrics.get("platform_client") or {}).pop("detail", None)


# GROWTH-METER-CLIENT-ALERT-W1 — after the `oauth` ladder, the rest of the record's OPTIONAL text yields the
# same way, constant prose before measured text. `platform_client`'s verdict, reason, platform_rows and
# platform_unexpected always stay. Measured in the self-test: with `platform_client` in the record, the
# oauth ladder alone no longer keeps a fully saturated record under the line cap.
RECORD_YIELD = (("units dropped", _drop_units),
                ("client strings dropped", _drop_client_strings),
                ("client detail dropped", _drop_client_detail))


def fit_record(metrics: dict) -> list:
    """Run AFTER fit_oauth: while the record is still over RECORD_BUDGET_BYTES, apply the next RECORD_YIELD
    step and name it in `platform_client.trimmed`. Returns the labels applied ([] when the record fit)."""
    done = []
    for label, step in RECORD_YIELD:
        if len(json.dumps(metrics, separators=(",", ":")).encode("utf-8")) <= RECORD_BUDGET_BYTES:
            break
        step(metrics)
        done.append(label)
    if done and isinstance(metrics.get("platform_client"), dict):
        metrics["platform_client"]["trimmed"] = ", ".join(done)
    return done


def build_oauth(wall_at, bounds, parsed: dict, queried: bool) -> dict:
    """The `oauth` record field. `wall_at` None → not_due (nothing was queried). `queried` is whether
    OAuth statements were sent at all: if so, the sentinel must have printed, else `unavailable`."""
    if wall_at is None:
        return {"state": "not_due"}
    if queried and not parsed.get("end"):
        return {"state": "unavailable", "oauth_wall_at": iso(wall_at),
                "reason": "the OAuth statements did not complete (no oauth_end sentinel); no counts recorded"}
    return {"state": "recorded", "oauth_wall_at": iso(wall_at),
            "windows": {name: oauth_window(parsed, name, s, e) for name, (s, e) in bounds.items()}}


def build_metrics(probe: dict, rows: dict, weekly_rows: list, volume=None, envelope=None, envelope_reason=None,
                  weekly_leg=None, early_leg=None, guard_reason=None, oauth=None, principal=None, snapshot=None,
                  client=None) -> dict:
    """The record body. Compact on purpose: canary_result_log refuses a line over 8 KiB."""
    by_pool: dict = {}
    for r in rows["calls_1d"]:
        p = by_pool.setdefault(r["pool"], {"calls": 0, "buckets": 0, "families": {}})
        p["calls"] += r["calls"]
        p["buckets"] += r["buckets"]
        p["families"][r["family"]] = r["calls"]
    for p in by_pool.values():
        top = sorted(p["families"].items(), key=lambda kv: -kv[1])[:TOP_FAMILIES]
        p["families"] = dict(top)
    a30 = rows["anthropic_30d"]
    breaches = sum(1 for j in weekly_rows if j["state"] == "breach") + (1 if (early_leg or {}).get("state") == "early_collapse" else 0)
    return {
        "mode": probe.get("mode"),
        "n_ruled": probe.get("n"),
        "day": (probe.get("d0") or "")[:10],
        "free_metered_1d": by_pool,
        "stepup_events_1d": rows["stepup_1d"][:TOP_FAMILIES * 2],
        "quota_hit_block_1d": rows["qhb_1d"],
        "anthropic_calls_30d": a30["calls"],
        "anthropic_buckets_30d": a30["buckets"],
        "chat_attempts_30d": rows["chat_30d"],
        "activation": [
            {k: j[k] for k in ("family", "prev_w", "cur_w", "drop_pct", "envelope_pct", "state", "daily")}
            for j in weekly_rows[:TOP_FAMILIES]
        ],
        "activation_breaches": breaches,
        "activation_legs": ({"weekly": weekly_leg, "early": early_leg} if guard_reason is None
                            else {"state": "undecidable", "reason": guard_reason[:200]}),
        "ip_hash_version": probe.get("ip_hash_version"),
        "envelope": ({"reference_day": envelope.get("reference_day"), "frozen_at": envelope.get("computed_at"),
                      "flipped_at": envelope.get("flipped_at"),
                      "ip_hash_version": envelope.get("ip_hash_version") or ENVELOPE_DEFAULT_IP_HASH_VERSION,
                      "mode_at_freeze": envelope.get("mode_at_freeze"), "n_at_freeze": envelope.get("n_at_freeze")}
                     if envelope else {"state": envelope_reason or "absent"}),
        "volume": [
            {k: v[k] for k in ("family", "prev7", "cur7", "drop_pct", "buckets7")}
            for v in (volume or [])[:TOP_FAMILIES]
        ],
        "guard_armed": probe.get("mode") == "live",
        "units": "activation = principals (a ChatGPT subject where recorded, else the ip bucket) whose FIRST successful free metered call fell in the window; volume = calls (reported, never paged); buckets are distinct ip buckets, not people",
        "oauth": oauth if oauth is not None else {"state": "not_due"},
        "principal": principal if principal is not None else {"state": "unavailable", "reason": "not measured"},
        "snapshot_stale": snapshot if snapshot is not None else {"verdict": "INDETERMINATE", "reason": "not judged"},
        "platform_client": client if client is not None else client_not_judged("not judged"),
    }


def should_page(mode: str) -> bool:
    """The guard is ARMED only in `live` — the only mode in which the step-up changes what a caller
    receives. In off/shadow a breach is organic churn by construction, so it is reported, not paged."""
    return mode == "live"


def _day_span(frm: str, to: str) -> str:
    """'[2026-10-13, 2026-10-20)' — the judged UTC days, end exclusive."""
    return "[%s, %s)" % (frm[:10], to[:10])


def finding_envelopes(weekly_leg, weekly_rows: list, early_leg, run_id: str, started_at: str, produced_at: str,
                      schema_version: int) -> list:
    """One DETECTOR_ENVELOPE per pageable finding: each weekly breach (one per client family) and an
    early collapse. change_point = the frozen flip and comparator_window = the pre-change window the
    finding was judged against, so the contract itself refuses any of them whose observation window
    starts before the change (W1) or whose comparator ends after it (W2). Evidence is measured scalars
    only (the D2 rule)."""
    def envelope(leg: dict, comparator: tuple, evidence: dict) -> dict:
        return {
            "schema_version": schema_version, "detector": DETECTOR, "verdict": "FAIL", "run_id": run_id,
            "run_started_at": started_at, "run_outcome": "complete", "produced_at": produced_at,
            "observation_window": {"from": leg["window_from"], "to": leg["window_to"]},
            "change_point": {"at": leg["flipped_at"], "source": CHANGE_POINT_SOURCE},
            "comparator_window": {"from": comparator[0], "to": comparator[1]},
            "evidence": evidence,
        }
    out = []
    for j in weekly_rows:
        if j["state"] == "breach":
            out.append(envelope(weekly_leg, (weekly_leg["prior_from"], weekly_leg["prior_to"]), {
                "client_family": j["family"], "cur": j["cur_w"], "prior": j["prev_w"],
                "prior_source": weekly_leg["prior_source"], "drop_pct": j["drop_pct"],
                "envelope_pct": j["envelope_pct"], "post_days": weekly_leg["post_days"], "daily": j["daily"]}))
    if (early_leg or {}).get("state") == "early_collapse":
        out.append(envelope(early_leg, (early_leg["pre_from"], early_leg["pre_to"]), {
            "pooled": "all client families", "cur": early_leg["post"], "pre_min": early_leg["pre_min"],
            "post_days": early_leg["post_days"], "daily": early_leg["daily"]}))
    return out


def build_body(envelopes: list, render) -> str:
    """Operator-facing body: `render_body(envelope)` for every finding — measured fields only, so it
    names the judged window, its post-flip day count and the per-day series and cannot assert a
    mechanism — then the rollback and action lines. Every envelope that reaches here was FORWARDed
    as FAIL by the contract, which refuses a window that starts before the change."""
    lines = ["\U0001F6D1 %s" % ALERT_ID, ""]
    for env in envelopes:
        lines += [render(env), ""]
    lines += ["Read the daily stepup-readout records (vault Claude files/canary-results.jsonl) beside the",
              "STEPUP_MODE in force. Rollback lever: STEPUP_MODE=shadow|off through an interlocked recreate.",
              "Action: dispatch OPS-STEPUP-ACTIVATION-W{NEXT}"]
    return "\n".join(lines)


def envelope_module():
    """`detector_envelope.py` is an ARTIFACT installed BESIDE this file on the host (a sibling in the
    repo), never vendored — the same import every other adopter makes."""
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import detector_envelope as de  # noqa: E402,PLC0415
    return de


def gate_findings(envelopes: list, run_id: str):
    """(forwarded envelopes, None) when the contract FORWARDs every finding as FAIL, else
    (None, reason). An unavailable module, an unreadable schema or ANY refusal is the reason —
    the caller turns it into INDETERMINATE, never into a page and never into a silent pass."""
    try:
        de = envelope_module()
        schema = de.load_schema()
    except Exception as e:  # noqa: BLE001 — a contract we cannot load decides nothing
        return None, "detector_envelope unavailable: %s" % str(e)[:160]
    for env in envelopes:
        d = de.decide(env, run_id, schema=schema)
        if not (d.action == de.FORWARD and d.verdict == "FAIL"):
            return None, "DETECTOR_ENVELOPE refused a self-built envelope (%s %s): %s" % (d.action, d.verdict, d.reason[:200])
    return (envelopes, lambda env: de.render_body(env, schema)), None


# ── GROWTH-METER-PRINCIPAL-W1 CH2 — the principal record (R2.1) and the snapshot page (R2.2) ──────


def rate_module():
    """`population_rate.py` — the ONE derivation for a rate over a single population — is an ARTIFACT
    installed BESIDE this file on the host (as detector_envelope.py is), never vendored."""
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import population_rate as pr  # noqa: E402,PLC0415
    return pr


def _q(v) -> str:
    return "'" + str(v).replace("'", "''") + "'"


def day_window_sql(probe: dict) -> str:
    """The judged day [d0, d1) as a request_log predicate. A bound that is not an ISO instant, or a
    window that is empty or reversed, is refused — never guessed."""
    d0, d1 = parse_ts(probe.get("d0")), parse_ts(probe.get("d1"))
    if d0 is None or d1 is None or not d0 < d1:
        raise ValueError("the probe's day [%r, %r) is not a window" % (probe.get("d0"), probe.get("d1")))
    return '"timestamp" >= %s AND "timestamp" < %s' % (_q(probe["d0"]), _q(probe["d1"]))


def principal_sql(free: str, window: str) -> str:
    """R2.1's grouped reads: ONE psql batch, ending in the `pend` sentinel. The inner GROUP BY
    principal_hash never leaves psql — only counts are printed."""
    return "\n".join([
        "SELECT 'pmix', coalesce(principal_kind, 'none'), count(*), '', '' FROM request_log WHERE %s AND %s GROUP BY 2;"
        % (free, window),
        "SELECT 'psubj', count(*), count(*) FILTER (WHERE s >= 2), '', '' FROM (SELECT principal_hash, "
        "count(DISTINCT platform_session_hash) AS s FROM request_log WHERE %s AND %s AND client_name = 'openai' "
        "AND principal_hash IS NOT NULL GROUP BY principal_hash) x;" % (free, window),
        "SELECT 'pend', 1, '', '', '';",
    ])


def parse_principal_rows(text: str):
    """(mix, subjects, multi_session) from the batch, else None when the sentinel or the subject row
    never printed, or a row is not the 5 fields it was selected as, or a count is not a non-negative
    integer — a row that cannot be parsed is never read as zero. A kind outside PRINCIPAL_KINDS is
    counted under `other`, never dropped."""
    mix: dict = {}
    subj = None
    end = False
    for line in (text or "").splitlines():
        parts = line.split("|")
        tag = parts[0]
        if tag == "pend":
            end = True
            continue
        if tag not in ("pmix", "psubj"):
            continue
        counts = parts[2:3] if tag == "pmix" else parts[1:3]
        if len(parts) != 5 or not all(re.fullmatch(r"\d+", c) for c in counts):
            return None
        if tag == "pmix":
            kind = parts[1] if parts[1] in PRINCIPAL_KINDS else "other"
            mix[kind] = mix.get(kind, 0) + int(parts[2])
        else:
            subj = (int(parts[1]), int(parts[2]))
    if not end or subj is None:
        return None
    return dict(sorted(mix.items())), subj[0], subj[1]


def snapshot_specs(pr, free: str, window: str):
    """The two openai-family rates — ONE population, two events. The population is the day's free
    metered calls from the openai client family whose egress match was RECORDED: a REST or x402 row,
    or any row under METER_PRINCIPAL=ip, records none and is outside it."""
    pop = "%s AND client_name = 'openai' AND egress_match IS NOT NULL" % free
    return (pr.RateSpec("request_log", pop, "egress_match = 'none'", window, label="openai calls outside the snapshot"),
            pr.RateSpec("request_log", pop, "subject_present", window, label="openai calls carrying a subject"))


def principal_leg(probe: dict):
    """R2.1 — (record, miss_counts). `record` is {"state":"recorded", …} or {"state":"unavailable",
    "reason": …}; `miss_counts` (openai-family calls outside the snapshot, as population_rate counts)
    feeds R2.2 and is None when the record is unavailable. Never raises, and never touches the
    activation guard."""
    try:
        pr = rate_module()
        window = day_window_sql(probe)
        free = probe["free"]
        parsed = parse_principal_rows(run_sql(principal_sql(free, window)))
        if parsed is None:
            raise RuntimeError("the principal statements did not complete (no pend sentinel or subject row)")
        mix, subjects, multi = parsed
        miss_spec, subj_spec = snapshot_specs(pr, free, window)
        miss = pr.counts_for(pr.measure(run_sql, miss_spec), ())
        subj = pr.counts_for(pr.measure(run_sql, subj_spec), ())
    except Exception as e:  # noqa: BLE001 — the record says it could not count; nothing is guessed
        return {"state": "unavailable", "reason": str(e)[:200]}, None
    miss_pct, subj_pct = miss.per_100, subj.per_100
    return {
        "state": "recorded", "window": "1d",
        "principal_mix": mix,
        "openai_calls": miss.denominator,
        "outside_snapshot": miss.numerator,
        "openai_egress_match_pct": None if miss_pct is None else round(100 - miss_pct, 2),
        "subject_present": subj.numerator,
        "subject_present_pct": None if subj_pct is None else round(subj_pct, 2),
        "subjects": subjects,
        "subject_multi_session": multi,
    }, miss


def load_snapshot_state(path=None):
    """(doc, None) for a readable streak state, else (None, reason)."""
    target = path or SNAPSHOT_STATE_PATH
    try:
        doc = json.loads(Path(target).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None, "absent"
    except (OSError, ValueError) as e:
        return None, "unreadable: %s" % str(e)[:120]
    ok = (isinstance(doc, dict) and re.fullmatch(r"\d{4}-\d\d-\d\d", str(doc.get("judged_day"))) is not None
          and all(isinstance(doc.get(k), int) and not isinstance(doc.get(k), bool) and not doc.get(k) < 0
                  for k in ("streak", "prior_streak")))
    return (doc, None) if ok else (None, "malformed (judged_day / streak / prior_streak)")


def write_snapshot_state(doc: dict, path=None):
    """(ok, detail). Atomic. In the self-test, a write to the import-time path is refused, so a
    fixture can never overwrite the host's real streak."""
    target = path or SNAPSHOT_STATE_PATH
    if _selftest_mode() and target == _SNAPSHOT_STATE_PATH_AT_IMPORT:
        return False, "refused: the self-test may not write the production state path"
    try:
        tmp = target + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(doc, fh, sort_keys=True)
            fh.write("\n")
        os.replace(tmp, target)
        return True, target
    except OSError as e:
        return False, "write failed: %s" % str(e)[:120]


def snapshot_streak(state, day: str, verdict: str, reason: str, snapshot: str = "unknown"):
    """PURE. (new_state, None) or (None, error). The number of CONSECUTIVE runs whose measured match
    was below the floor, keyed on the judged UTC day:
      the run that FIRST sees a new snapshot → 0, whatever its verdict
      FAIL                                    → streak + 1
      PASS, or `below_floor` (a measured match at or above the floor on a thin day) → 0
      anything else (nothing was measured)   → held
    A new snapshot (its creationTime) is this alert's change point. The run that first sees it judges a
    day recorded wholly or partly under the OLD snapshot (egress_match is written against the snapshot
    in force), so it counts nothing; counting restarts with the next judged day, and a page always
    needs a whole day under the new snapshot. The first run ever has nothing to compare and counts.
    A same-day re-run starts from the streak AND the snapshot BEFORE that day (`prior_streak`,
    `prior_snapshot`), so it is idempotent. A state that has judged a LATER day than this run's is an
    error and changes nothing."""
    base, base_snapshot = 0, snapshot
    if state is not None:
        judged = state["judged_day"]
        if judged > day:
            return None, "the streak state has judged %s, after this run's day %s" % (judged, day)
        if judged == day:
            base = state["prior_streak"]
            base_snapshot = state.get("prior_snapshot", state.get("snapshot", snapshot))
        else:
            base = state["streak"]
            base_snapshot = state.get("snapshot", snapshot)
    if base_snapshot != snapshot:
        streak = 0
    elif verdict == "FAIL":
        streak = base + 1
    elif verdict == "PASS" or reason == "below_floor":
        streak = 0
    else:
        streak = base
    return {"judged_day": day, "streak": streak, "prior_streak": base, "verdict": verdict, "reason": reason,
            "snapshot": snapshot, "prior_snapshot": base_snapshot}, None


def snapshot_envelope(probe: dict, miss, streak: int, run_id: str, started_at: str, produced_at: str,
                      schema_version: int) -> dict:
    """The page's DETECTOR_ENVELOPE: the judged day, measured scalars only. It declares no change
    point — the verdict is a level below a floor, not a contrast across a change."""
    snap = probe.get("egress_snapshot") if isinstance(probe.get("egress_snapshot"), dict) else {}
    miss_pct = miss.per_100
    prefixes = snap.get("prefixes")
    return {
        "schema_version": schema_version, "detector": SNAPSHOT_DETECTOR, "verdict": "FAIL", "run_id": run_id,
        "run_started_at": started_at, "run_outcome": "complete", "produced_at": produced_at,
        "observation_window": {"from": iso(parse_ts(probe["d0"])), "to": iso(parse_ts(probe["d1"]))},
        "evidence": {
            "openai_calls": miss.denominator, "outside_snapshot": miss.numerator,
            "match_pct": None if miss_pct is None else round(100 - miss_pct, 2),
            "floor_pct": SNAPSHOT_MIN_MATCH_PCT, "consecutive_runs": streak,
            "snapshot_created": str(snap.get("creationTime") or "unknown")[:40],
            "snapshot_prefixes": prefixes if isinstance(prefixes, int) and not isinstance(prefixes, bool) else "unknown",
        },
    }


def build_snapshot_body(env: dict, render) -> str:
    """`render_body(envelope)` — the measured fields — then the denominator, the refresh, the
    fail-safe and the action."""
    return "\n".join([
        "\U0001F6D1 %s" % SNAPSHOT_ALERT_ID, "", render(env), "",
        "Denominator: the free metered /mcp calls of the openai client family with a recorded egress match, "
        "over the one UTC day above. It pages when the share inside the pinned ChatGPT egress snapshot is "
        "below %d %% on %d consecutive runs." % (SNAPSHOT_MIN_MATCH_PCT, SNAPSHOT_SUSTAIN_RUNS),
        "Refresh: re-fetch https://openai.com/chatgpt-connectors.json and commit it verbatim, plus fetched_at, "
        "as %s (GROWTH-METER-PRINCIPAL-W1 R1.1); re-pin its test, then land and deploy." % SNAPSHOT_FILE,
        "Meanwhile a caller outside the snapshot keeps its ip bucket (fail-safe): no subject is metered "
        "that the snapshot cannot vouch for.",
        "Action: dispatch OPS-CHATGPT-SNAPSHOT-REFRESH-W{NEXT}",
    ])


def judge_snapshot(probe: dict, miss, run_id: str, started_at: str) -> dict:
    """R2.2 — {token, lifts, record, body, clear}. `token` is this run's MEASUREMENT (the
    CHATGPT_SNAPSHOT_VERDICT). `body` is set iff this run pages: FAIL on the SNAPSHOT_SUSTAIN_RUNS-th
    consecutive run, its envelope FORWARDed by the contract. `clear` is set iff a measured match at or
    above the floor reset the streak. `lifts` is set iff the judgment itself could not be made — the
    run is then INDETERMINATE unless something paged, never a quiet PASS.
    The record is compact on purpose (it shares the daily record's line cap): `reason` is a code —
    population_rate's, or principal_unavailable · state_ahead · envelope_refused — and the prose of
    every problem goes, joined and capped, into ONE `detail` (the log line carries it whole)."""
    snap = probe.get("egress_snapshot") if isinstance(probe.get("egress_snapshot"), dict) else {}
    rec = {"verdict": "INDETERMINATE", "floor_pct": SNAPSHOT_MIN_MATCH_PCT,
           "snapshot": str(snap.get("creationTime") or "unknown")[:40]}
    out = {"token": "INDETERMINATE", "lifts": True, "record": rec, "body": None, "clear": None}
    if miss is None:
        rec["reason"] = "principal_unavailable"
        return out
    pr = rate_module()
    v = pr.evaluate(miss, max_per_100=100 - SNAPSHOT_MIN_MATCH_PCT, min_den=SNAPSHOT_MIN_DEN)
    rec.update({"verdict": v.verdict, "reason": v.reason})
    notes = []
    state, why = load_snapshot_state()
    unreadable = state is None and why != "absent"
    if unreadable:
        notes.append("streak state %s, restarted at 0" % why)
        log("CHATGPT_SNAPSHOT streak state %s — the streak restarts at 0" % why)
    new, err = snapshot_streak(state, str(probe.get("d0") or "")[:10], v.verdict, v.reason, rec["snapshot"])
    if err is not None:
        rec.update({"verdict": "INDETERMINATE", "reason": "state_ahead", "detail": err[:100]})
        log("CHATGPT_SNAPSHOT %s — the streak is left untouched" % err)
        return out
    ok, detail = write_snapshot_state({**new, "updated_at": started_at})
    rec["streak"] = new["streak"]
    if not ok:
        notes.append("streak state not written: %s" % detail)
        log("CHATGPT_SNAPSHOT streak state not written: %s" % detail)
    out["token"] = v.verdict
    # A lost streak (unreadable, or not written) or a defective count is a judgment not made.
    out["lifts"] = unreadable or (not ok) or v.reason == "instrument_defect"
    if v.verdict == "FAIL" and new["streak"] >= SNAPSHOT_SUSTAIN_RUNS:
        produced_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        env = snapshot_envelope(probe, miss, new["streak"], run_id, started_at, produced_at, SCHEMA_VERSION)
        gated, refusal = gate_findings([env], run_id)
        if refusal is not None:
            notes.append(refusal)
            log("CHATGPT_SNAPSHOT %s" % refusal)
            rec.update({"verdict": "INDETERMINATE", "reason": "envelope_refused"})
            out.update({"token": "INDETERMINATE", "lifts": True})
        else:
            out["body"] = build_snapshot_body(gated[0][0], gated[1])
            rec["paged"] = True
    elif v.verdict == "PASS" or v.reason == "below_floor":
        out["clear"] = "the match is at or above the floor (streak reset)"
    if notes:
        rec["detail"] = "; ".join(notes)[:100]
    return out


# ── GROWTH-METER-CLIENT-ALERT-W1 — the platform client page ──────────────────────────────────────────


def expected_client(client) -> bool:
    """THE ONE predicate. A platform call is expected iff its stored client string starts with
    EXPECTED_CLIENT_PREFIX — exactly, case-sensitive, on the raw value. No stored string is unexpected."""
    return isinstance(client, str) and client.startswith(EXPECTED_CLIENT_PREFIX)


def client_label(client) -> str:
    """A client string as a page or a record may show it: cut to CLIENT_LABEL_CHARS characters, then
    reduced to [A-Za-z0-9 ./()_-]. Our own words when nothing is left to show."""
    if client is None:
        return "(no client string)"
    shown = _CLIENT_LABEL_DROP.sub("", client[:CLIENT_LABEL_CHARS]).strip()
    return shown or "(unprintable)"


def client_not_judged(reason: str) -> dict:
    """The record of a run that counted nothing: null counts, never zeros."""
    return {"verdict": "INDETERMINATE", "reason": reason, "platform_rows": None, "platform_unexpected": None}


def client_sql(window: str) -> str:
    """R1 — ONE read-only snapshot of the judged day's platform rows: calls per client string (its first
    CLIENT_GROUP_CHARS characters, hex-encoded so no byte a caller wrote can break psql's `|` rows; `null`
    for no stored string), then their total as the closing row. Only client strings and counts leave
    psql — never a subject, session, address or hash."""
    rows = "FROM request_log WHERE principal_kind = 'platform' AND %s" % window
    return "\n".join([
        "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;",
        "SELECT 'pcli', coalesce(encode(convert_to(left(user_agent, %d), 'UTF8'), 'hex'), 'null'), count(*), '', '' "
        "%s GROUP BY 2;" % (CLIENT_GROUP_CHARS, rows),
        "SELECT 'pctot', count(*), '', '', '' %s;" % rows,
        "COMMIT;",
    ])


def parse_client_rows(text: str):
    """([(client string or None, calls), …], total). Raises ValueError when the closing total never
    printed or printed twice, a row comes after it, a row is not the 5 fields it was selected as, a
    client is neither hex nor `null`, or a count is not a non-negative integer — a read that cannot be
    parsed is never read as zero. Other lines are ignored."""
    groups: list = []
    total = None
    for line in (text or "").splitlines():
        parts = line.split("|")
        if parts[0] not in ("pcli", "pctot"):
            continue
        if len(parts) != 5:
            raise ValueError("a %s row is %d fields, not 5" % (parts[0], len(parts)))
        if total is not None:
            raise ValueError("a %s row after the closing total" % parts[0])
        if parts[0] == "pctot":
            if not re.fullmatch(r"\d+", parts[1]):
                raise ValueError("the total is not a count")
            total = int(parts[1])
            continue
        if not re.fullmatch(r"\d+", parts[2]):
            raise ValueError("a client row's count is not a count")
        if parts[1] == "null":
            client = None
        elif _CLIENT_HEX.fullmatch(parts[1]):
            client = bytes.fromhex(parts[1]).decode("utf-8", "replace")
        else:
            raise ValueError("a client row's string is neither hex nor null")
        groups.append((client, int(parts[2])))
    if total is None:
        raise ValueError("no closing total (pctot) — the read did not complete")
    return groups, total


def tally_clients(groups) -> dict:
    """PURE. Every platform call counted once; the unexpected ones by expected_client(); their labels
    summed, and the top CLIENT_BODY_MAX by calls (ties by label) kept — what a page and a record carry."""
    rows = unexpected = 0
    by_label: dict = {}
    for client, calls in groups:
        rows += calls
        if expected_client(client):
            continue
        unexpected += calls
        label = client_label(client)
        by_label[label] = by_label.get(label, 0) + calls
    top = sorted(by_label.items(), key=lambda kv: (-kv[1], kv[0]))[:CLIENT_BODY_MAX]
    return {"platform_rows": rows, "platform_unexpected": unexpected, "unexpected_clients": len(by_label),
            "clients": dict(top)}


def client_envelope(probe: dict, tally: dict, run_id: str, started_at: str, produced_at: str,
                    schema_version: int) -> dict:
    """The page's DETECTOR_ENVELOPE: the judged day, counts only. No client string rides in the evidence,
    so nothing a caller wrote can make the contract refuse the page. No change point: the verdict is a
    count at or above CLIENT_PAGE_AT, not a contrast across a change."""
    return {
        "schema_version": schema_version, "detector": CLIENT_DETECTOR, "verdict": "FAIL", "run_id": run_id,
        "run_started_at": started_at, "run_outcome": "complete", "produced_at": produced_at,
        "observation_window": {"from": iso(parse_ts(probe["d0"])), "to": iso(parse_ts(probe["d1"]))},
        "evidence": {
            "platform_rows": tally["platform_rows"], "platform_unexpected": tally["platform_unexpected"],
            "unexpected_clients": tally["unexpected_clients"], "expected_prefix": EXPECTED_CLIENT_PREFIX,
            "page_at": CLIENT_PAGE_AT,
        },
    }


def build_client_body(env: dict, render, tally: dict) -> str:
    """`render_body(envelope)` — the measured counts — then the client strings, the denominator, the
    lever and the action. The client strings are labels already cut and reduced by client_label()."""
    lines = ["\U0001F6D1 %s" % CLIENT_ALERT_ID, "", render(env), "",
             "Unexpected clients, the top %d by calls (each cut to %d characters, reduced to [A-Za-z0-9 ./()_-]):"
             % (CLIENT_BODY_MAX, CLIENT_LABEL_CHARS)]
    lines += ["  client=%s calls=%d" % (label, calls) for label, calls in tally["clients"].items()]
    lines += [
        "",
        "Denominator: every request_log row the meter recorded with principal_kind = platform over the one UTC day "
        "above, any tool and any tier. ChatGPT's and Codex's own app send a client string starting %s. One "
        "platform call from any other client pages, with no sustain: under METER_PRINCIPAL=platform its "
        "per-user allowance is keyed on the openai/subject that client sent." % EXPECTED_CLIENT_PREFIX,
        "Rollback lever: set METER_PRINCIPAL=observe in /opt/crypto-quant-signal-mcp/.env, then run "
        "docker compose up -d mcp-server in /opt/crypto-quant-signal-mcp (never restart, which keeps the old "
        "env), then read back [meter-principal] mode=observe in docker logs %s." % APP_CONTAINER,
        "Under observe the rows are still recorded, so this page can return after its 24 h cooldown until "
        "platform is narrowed to %s clients." % EXPECTED_CLIENT_PREFIX,
        "Audit shape: audits/GROWTH-METER-CLIENT-ALERT-W1-evidence.md (vault). Log: %s" % LOG,
        "Action: dispatch OPS-CHATGPT-PLATFORM-NARROW-W{NEXT}",
    ]
    return "\n".join(lines)


def client_leg(probe: dict, run_id: str, started_at: str) -> dict:
    """R1–R3 — {token, lifts, record, body, clear}, the shape judge_snapshot returns. `token` is the
    CHATGPT_PLATFORM_CLIENT_VERDICT. `body` is set iff this run pages: platform_unexpected >=
    CLIENT_PAGE_AT, its envelope FORWARDed by the contract. `clear` is set iff the day was counted and
    nothing was unexpected (no platform row at all included). `lifts` is set iff the judgment could not be
    made — a read that failed or did not parse, counts that do not add up, a refused envelope — and the
    run is then INDETERMINATE unless something paged. Never raises."""
    rec = client_not_judged("unreadable")
    out = {"token": "INDETERMINATE", "lifts": True, "record": rec, "body": None, "clear": None}
    try:
        groups, total = parse_client_rows(run_sql(client_sql(day_window_sql(probe))))
    except Exception as e:  # noqa: BLE001 — a day the read could not count is INDETERMINATE, never zeros
        rec["detail"] = str(e)[:100]
        log("PLATFORM_CLIENT unreadable: %s" % str(e)[:240])
        return out
    tally = tally_clients(groups)
    if tally["platform_rows"] != total:
        rec.update({"reason": "instrument_defect",
                    "detail": "the client rows add up to %d calls, the total is %d" % (tally["platform_rows"], total)})
        log("PLATFORM_CLIENT %s" % rec["detail"])
        return out
    rec.update(tally)
    if tally["platform_unexpected"] >= CLIENT_PAGE_AT:
        rec.update({"verdict": "FAIL", "reason": "unexpected_client"})
        produced_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        env = client_envelope(probe, tally, run_id, started_at, produced_at, SCHEMA_VERSION)
        gated, refusal = gate_findings([env], run_id)
        if refusal is not None:
            rec.update({"verdict": "INDETERMINATE", "reason": "envelope_refused", "detail": refusal[:100]})
            log("PLATFORM_CLIENT %s" % refusal)
            return out
        out.update({"token": "FAIL", "lifts": False, "body": build_client_body(gated[0][0], gated[1], tally)})
        rec["paged"] = True
        return out
    rec.update({"verdict": "PASS", "reason": "none_unexpected" if tally["platform_rows"] else "no_platform_rows"})
    out.update({"token": "PASS", "lifts": False,
                "clear": "every platform call of the judged day came from an %s client" % EXPECTED_CLIENT_PREFIX})
    return out


# ── effects ───────────────────────────────────────────────────────────────────────────────────────


def _selftest_mode() -> bool:
    return os.environ.get("STEPUP_READOUT_SELFTEST") == "1"


def fire(body: str) -> None:
    LAST_FIRE[ALERT_ID] = body
    if _selftest_mode():
        log("WOULD_FIRE: %s (self-test — wrapper skipped)" % ALERT_ID)
        return
    proc = subprocess.run([WRAPPER, ALERT_ID, "CRITICAL_PERSISTENT", "-"],
                          input=body, capture_output=True, text=True, timeout=30)
    log("wrapper exit=%d out=%s" % (proc.returncode, (proc.stdout or proc.stderr).strip()[:160]))


def clear(reason: str) -> None:
    LAST_CLEAR[ALERT_ID] = reason
    if _selftest_mode():
        log("WOULD_CLEAR: %s (self-test — wrapper skipped)" % ALERT_ID)
        return
    with open(os.devnull, "rb") as devnull:
        proc = subprocess.run([WRAPPER, "--clear", ALERT_ID, reason],
                              stdin=devnull, capture_output=True, text=True, timeout=30)
    log("wrapper --clear exit=%d out=%s" % (proc.returncode, (proc.stdout or proc.stderr).strip()[:160]))


def snapshot_argv(clear_reason=None) -> list:
    """The wrapper argv for SNAPSHOT_ALERT_ID, the id written out literally where the alert registry's
    extractor reads it (`[TG, "<ID>", "CRITICAL_PERSISTENT"`); the self-test pins it to the constant."""
    if clear_reason is not None:
        return [TG, "--clear", "CHATGPT_EGRESS_SNAPSHOT_STALE", clear_reason]
    return [TG, "CHATGPT_EGRESS_SNAPSHOT_STALE", "CRITICAL_PERSISTENT", "-"]


def fire_snapshot(body: str) -> None:
    LAST_FIRE[SNAPSHOT_ALERT_ID] = body
    if _selftest_mode():
        log("WOULD_FIRE: %s (self-test — wrapper skipped)" % SNAPSHOT_ALERT_ID)
        return
    proc = subprocess.run(snapshot_argv(), input=body, capture_output=True, text=True, timeout=30)
    log("wrapper exit=%d out=%s" % (proc.returncode, (proc.stdout or proc.stderr).strip()[:160]))


def clear_snapshot(reason: str) -> None:
    LAST_CLEAR[SNAPSHOT_ALERT_ID] = reason
    if _selftest_mode():
        log("WOULD_CLEAR: %s (self-test — wrapper skipped)" % SNAPSHOT_ALERT_ID)
        return
    with open(os.devnull, "rb") as devnull:
        proc = subprocess.run(snapshot_argv(reason), stdin=devnull, capture_output=True, text=True, timeout=30)
    log("wrapper --clear exit=%d out=%s" % (proc.returncode, (proc.stdout or proc.stderr).strip()[:160]))


def client_argv(clear_reason=None) -> list:
    """The wrapper argv for CLIENT_ALERT_ID, the id written out literally where the alert registry's
    extractor reads it (`[TG, "<ID>", "CRITICAL_PERSISTENT"`); the self-test pins it to the constant."""
    if clear_reason is not None:
        return [TG, "--clear", "CHATGPT_PLATFORM_CLIENT_UNEXPECTED", clear_reason]
    return [TG, "CHATGPT_PLATFORM_CLIENT_UNEXPECTED", "CRITICAL_PERSISTENT", "-"]


def fire_client(body: str) -> None:
    LAST_FIRE[CLIENT_ALERT_ID] = body
    if _selftest_mode():
        log("WOULD_FIRE: %s (self-test — wrapper skipped)" % CLIENT_ALERT_ID)
        return
    proc = subprocess.run(client_argv(), input=body, capture_output=True, text=True, timeout=30)
    log("wrapper exit=%d out=%s" % (proc.returncode, (proc.stdout or proc.stderr).strip()[:160]))


def clear_client(reason: str) -> None:
    LAST_CLEAR[CLIENT_ALERT_ID] = reason
    if _selftest_mode():
        log("WOULD_CLEAR: %s (self-test — wrapper skipped)" % CLIENT_ALERT_ID)
        return
    with open(os.devnull, "rb") as devnull:
        proc = subprocess.run(client_argv(reason), stdin=devnull, capture_output=True, text=True, timeout=30)
    log("wrapper --clear exit=%d out=%s" % (proc.returncode, (proc.stdout or proc.stderr).strip()[:160]))


PROBE_KEYS = ("mode", "n", "d0", "d1", "ref", "weeks", "ip_hash_version", "series_from", "free", "sql")


def run_probe(ref_iso=None, weeks=None, series_from=None) -> dict:
    env_args = []
    if ref_iso:
        env_args += ["-e", "STEPUP_REF_ISO=%s" % ref_iso]
    if weeks:
        env_args += ["-e", "STEPUP_WEEKS=%d" % int(weeks)]
    if series_from:
        env_args += ["-e", "STEPUP_SERIES_FROM=%s" % series_from]
    proc = subprocess.run(["docker", "exec"] + env_args + [APP_CONTAINER, "node", "-e", PROBE_JS],
                          capture_output=True, text=True, timeout=90)
    if proc.returncode != 0:
        raise RuntimeError("probe exit %d: %s" % (proc.returncode, (proc.stderr or "").strip()[:200]))
    probe = json.loads(proc.stdout)
    for key in PROBE_KEYS:
        if key not in probe:
            raise RuntimeError("probe output lacks %r" % key)
    if probe["mode"] not in ("off", "shadow", "live"):
        raise RuntimeError("probe mode %r is not a resolved mode" % probe["mode"])
    return probe


def run_sql(sql: str) -> str:
    proc = subprocess.run(
        ["docker", "exec", "-i", "-e", "PGOPTIONS=-c default_transaction_read_only=on -c statement_timeout=60000",
         PG_CONTAINER, "psql", "-U", PG_ROLE, "-d", PG_DB, "-tA", "-F", "|", "-q", "-v", "ON_ERROR_STOP=1"],
        input=sql, capture_output=True, text=True, timeout=120)
    if proc.returncode != 0:
        raise RuntimeError("psql exit %d: %s" % (proc.returncode, (proc.stderr or "").strip()[:200]))
    return proc.stdout


def record(verdict: str, exit_code: int, metrics: dict) -> None:
    if _selftest_mode():
        LAST_RECORD[:] = [verdict, exit_code, metrics]
        print("CANARY_RESULT_LOG=selftest-skipped", flush=True)
        return
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    try:
        import canary_result_log  # noqa: E402 — lives beside this file on the host
        ok, detail = canary_result_log.append_result(CANARY, verdict, exit_code, metrics)
    except Exception as e:  # noqa: BLE001 — a recorder failure must never change the verdict
        ok, detail = False, "import/append raised: %s" % str(e)[:160]
    print("CANARY_RESULT_LOG=%s" % detail if ok else "CANARY_RESULT_LOG_FAILED=%s" % detail, flush=True)


def finish(verdict: str, code: int) -> int:
    print("STEPUP_READOUT_VERDICT=%s" % verdict, flush=True)
    return code


SCHEMA_VERSION = 1  # the DETECTOR_ENVELOPE schema_version this producer emits; the consumer's own check rejects a drift


def main() -> int:
    started_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    run_id = "stepup-readout-%s" % started_at
    env_doc, env_reason = load_envelope()
    oauth_wall, oauth_reason = load_oauth_wall()
    oauth_bounds: dict = {}
    oauth_queried = False
    try:
        probe = run_probe(series_from=series_from_for(env_doc))
        ref = parse_ts(probe["ref"])
        # The OAuth statements ride the same psql batch, but only once the wall instant is frozen and
        # T0 is known; not_due sends the probe's SQL untouched.
        oauth_suffix = ""
        if oauth_wall is not None and ref is not None:
            oauth_bounds = oauth_window_bounds(oauth_wall, ref)
            oauth_suffix = oauth_sql(oauth_bounds)
            oauth_queried = bool(oauth_suffix)
        sql_text = run_sql(probe["sql"] + oauth_suffix)
        rows = parse_rows(sql_text)
        if ref is None:
            raise RuntimeError("probe ref %r is not an ISO-8601 instant" % probe["ref"])
    except Exception as e:  # noqa: BLE001 — could not evaluate: INDETERMINATE, never a default
        log("INDETERMINATE: %s" % str(e)[:240])
        print("CHATGPT_SNAPSHOT_VERDICT=INDETERMINATE", flush=True)
        print("CHATGPT_PLATFORM_CLIENT_VERDICT=INDETERMINATE", flush=True)
        record("INDETERMINATE", 3, {"reason": str(e)[:200], "platform_client": client_not_judged("probe_unavailable")})
        return finish("INDETERMINATE", 3)
    volume = evaluate_volume(rows["act"])
    daily = daily_by_family(rows["actd"])
    # OPS-STEPUP-ACTIVATION-W2 ruling Q2 = C — every step-up change re-arms the guard on a new change
    # point. A re-freeze that fails leaves the old envelope AND the old pair, so the next run retries.
    state, _state_reason = load_config_state()
    action, detail = rearm_decision(state, env_doc, probe, started_at)
    config = {"action": action}
    rearm_reason = None
    if action == "changed":
        config["change"] = detail
        new_doc, why = rearm(detail)
        if new_doc is None:
            config["action"] = "rearm_failed"
            rearm_reason = ("the step-up changed (%s -> %s) and the re-freeze failed: %s"
                            % (detail["from"], detail["to"], why))
            log("REARM_FAILED: %s" % rearm_reason)
        else:
            env_doc, env_reason = new_doc, None
            detail = {**detail["to"], "observed_at": started_at}
    if config["action"] != "rearm_failed":
        ok, wdetail = write_config_state(detail)
        config["state_write"] = "ok" if ok else wdetail
        if not ok:
            log("CONFIG_STATE not written: %s" % wdetail)
    cp, guard_reason = change_point(env_doc, probe["ip_hash_version"])
    if env_doc is None:
        guard_reason = "no frozen activation envelope (%s) — run --freeze-envelope --flip-at <flip instant>" % env_reason
    if rearm_reason is not None:
        cp, guard_reason = None, rearm_reason
    weekly_leg = early_leg = None
    weekly_rows: list = []
    if cp is not None:
        flip, r0, _ver = cp
        need_from = parse_ts(series_from_for(env_doc))
        got_from = parse_ts(probe["series_from"])
        if got_from is None or need_from is None or got_from > need_from:
            guard_reason = ("the probe's series starts at %s, after the %s the early leg needs"
                            % (probe["series_from"], series_from_for(env_doc)))
        else:
            weekly_leg, weekly_rows = evaluate_weekly_leg(daily, env_doc, ref, flip, r0)
            early_leg = evaluate_early_leg(daily, ref, flip, r0)
    oauth = build_oauth(oauth_wall, oauth_bounds, parse_oauth_rows(sql_text), oauth_queried)
    # GROWTH-METER-PRINCIPAL-W1 CH2 — the principal record and the snapshot judgment ride every run that
    # reached the database. Neither reads the activation guard, and the guard never reads them.
    principal, miss = principal_leg(probe)
    snap = judge_snapshot(probe, miss, run_id, started_at)
    # GROWTH-METER-CLIENT-ALERT-W1 — its own read; it reads nothing the other legs judge, and they never read it.
    client = client_leg(probe, run_id, started_at)
    # The record gets its own copies of `oauth` and `platform_client`: fit_oauth / fit_record may trim them, and
    # the log lines below read them whole.
    metrics = build_metrics(probe, rows, weekly_rows, volume, env_doc, env_reason, weekly_leg, early_leg, guard_reason,
                            json.loads(json.dumps(oauth)), principal, snap["record"], json.loads(json.dumps(client["record"])))
    metrics["config"] = config
    if fit_oauth(metrics):
        log("OAUTH %s (the record was over %d B)" % (metrics["oauth"]["trimmed"], RECORD_BUDGET_BYTES))
    record_trimmed = fit_record(metrics)
    if record_trimmed:
        log("RECORD %s (the record was still over %d B)" % (", ".join(record_trimmed), RECORD_BUDGET_BYTES))
    if weekly_leg is not None:
        log("ACTIVATION_LEG leg=weekly state=%s window=%s phase=%s post_days=%d horizon=%d prior=%s%s(%s)%s"
            % (weekly_leg["state"], _day_span(weekly_leg["window_from"], weekly_leg["window_to"]), weekly_leg["phase"],
               weekly_leg["post_days"], weekly_leg["horizon_days"], weekly_leg["prior_source"],
               _day_span(weekly_leg["prior_from"], weekly_leg["prior_to"]), weekly_leg["prior_phase"],
               (" due_run=%s" % weekly_leg["due_run"]) if "due_run" in weekly_leg else
               (" retired_from=%s" % weekly_leg["retired_from"]) if "retired_from" in weekly_leg else ""))
        for j in weekly_rows:
            log("ACTIVATION family=%s prev_w=%d cur_w=%d drop_pct=%s envelope_pct=%s state=%s daily=%s"
                % (j["family"], j["prev_w"], j["cur_w"], j["drop_pct"], j["envelope_pct"], j["state"], j["daily"]))
        log("ACTIVATION_LEG leg=early state=%s window=%s phase=%s post_days=%d post=%d pre_min=%s daily=%s%s"
            % (early_leg["state"], _day_span(early_leg["window_from"], early_leg["window_to"]), early_leg["phase"],
               early_leg["post_days"], early_leg["post"], early_leg["pre_min"], early_leg["daily"],
               (" due_run=%s" % early_leg["due_run"]) if "due_run" in early_leg else ""))
    else:
        log("ACTIVATION_LEGS undecidable: %s" % guard_reason)
    for v in volume:
        log("VOLUME family=%s prev7=%d cur7=%d drop_pct=%s (reported, never paged)"
            % (v["family"], v["prev7"], v["cur7"], v["drop_pct"]))
    log("POOLS %s" % json.dumps(metrics["free_metered_1d"], separators=(",", ":"))[:600])
    if oauth["state"] == "recorded":
        for name, w in oauth["windows"].items():
            log("OAUTH window=%s %s..%s challenges=%d sessions=%d authorized=%d active=%d paid=%d signin_rate=%s (record only, never paged)"
                % (name, w["from"], w["to"], w["challenges"], w["challenged_sessions"], w["oauth_authorized"],
                   w["oauth_active"], w["paid_signins"], w["signin_rate"]))
    else:
        log("OAUTH state=%s%s (record only, never paged)"
            % (oauth["state"], (" — wall file %s" % oauth_reason) if oauth["state"] == "not_due" and oauth_reason else
               (" — %s" % oauth.get("reason", ""))))
    chat = metrics["chat_attempts_30d"]
    log("CHAT_ATTEMPTS_30D %s anthropic_calls_30d=%d"
        % (("anthropic=%d openai=%d total=%d" % (chat["anthropic"], chat["openai"], chat["total"])) if chat else "absent",
           metrics["anthropic_calls_30d"]))
    log("ENVELOPE %s · IP_HASH_VERSION=%s" % (("frozen, reference_day=%s flipped_at=%s" % (env_doc.get("reference_day"), env_doc.get("flipped_at")))
                                             if env_doc else env_reason, probe["ip_hash_version"]))
    if principal["state"] == "recorded":
        log("PRINCIPAL window=1d mix=%s openai_calls=%d outside_snapshot=%d openai_egress_match_pct=%s "
            "subject_present_pct=%s subjects=%d subject_multi_session=%d"
            % (json.dumps(principal["principal_mix"], separators=(",", ":")), principal["openai_calls"],
               principal["outside_snapshot"], principal["openai_egress_match_pct"], principal["subject_present_pct"],
               principal["subjects"], principal["subject_multi_session"]))
    else:
        log("PRINCIPAL unavailable: %s" % principal.get("reason"))
    srec = snap["record"]
    log("CHATGPT_SNAPSHOT verdict=%s reason=%s streak=%s floor_pct=%d snapshot=%s%s"
        % (srec["verdict"], srec.get("reason"), srec.get("streak", "-"), SNAPSHOT_MIN_MATCH_PCT, srec["snapshot"],
           (" detail=%s" % srec["detail"]) if "detail" in srec else ""))
    print("CHATGPT_SNAPSHOT_VERDICT=%s" % snap["token"], flush=True)
    if snap["body"] is not None:
        fire_snapshot(snap["body"])
    elif snap["clear"] is not None:
        clear_snapshot(snap["clear"])
    crec = client["record"]
    log("PLATFORM_CLIENT verdict=%s reason=%s platform_rows=%s platform_unexpected=%s clients=%s%s"
        % (crec["verdict"], crec.get("reason"), crec.get("platform_rows"), crec.get("platform_unexpected"),
           json.dumps(crec.get("clients", {}), separators=(",", ":")), (" detail=%s" % crec["detail"]) if "detail" in crec else ""))
    print("CHATGPT_PLATFORM_CLIENT_VERDICT=%s" % client["token"], flush=True)
    if client["body"] is not None:
        fire_client(client["body"])
    elif client["clear"] is not None:
        clear_client(client["clear"])

    def end(verdict: str, code: int) -> int:
        """The run's ONE verdict. A page handed to the wrapper (the activation's, the snapshot's or the
        client's) is FAIL; else a judgment that could not be made (the activation guard's, the snapshot's
        or the client's own) is INDETERMINATE; else PASS."""
        if (snap["body"] is not None or client["body"] is not None) and verdict != "FAIL":
            verdict, code = "FAIL", 0
        elif snap["lifts"] and verdict == "PASS":
            log("INDETERMINATE: the snapshot judgment could not be made — %s%s"
                % (srec.get("reason"), (" (%s)" % srec["detail"]) if "detail" in srec else ""))
            verdict, code = "INDETERMINATE", 3
        elif client["lifts"] and verdict == "PASS":
            log("INDETERMINATE: the client judgment could not be made — %s%s"
                % (crec.get("reason"), (" (%s)" % crec["detail"]) if "detail" in crec else ""))
            verdict, code = "INDETERMINATE", 3
        record(verdict, code, metrics)
        return finish(verdict, code)

    if should_page(probe["mode"]) and guard_reason is not None:
        log("INDETERMINATE: STEPUP_MODE=live but the activation guard cannot decide — %s" % guard_reason)
        return end("INDETERMINATE", 3)
    pageable = metrics["activation_breaches"] > 0
    if pageable:
        produced_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        envelopes = finding_envelopes(weekly_leg, weekly_rows, early_leg, run_id, started_at, produced_at,
                                      SCHEMA_VERSION)
        gated, refusal = gate_findings(envelopes, run_id)
        metrics["envelopes"] = {"built": len(envelopes), "forwarded": 0 if gated is None else len(gated[0]),
                                "refusal": refusal[:240] if refusal else None}
        if refusal is not None:
            log("INDETERMINATE: %s" % refusal)
            return end("INDETERMINATE", 3)
        log("ENVELOPES forwarded=%d (DETECTOR_ENVELOPE FORWARD/FAIL, change_point %s)" % (len(gated[0]), weekly_leg["flipped_at"]))
    if pageable and should_page(probe["mode"]):
        fire(build_body(gated[0], gated[1]))
        return end("FAIL", 0)
    if pageable:
        log("ACTIVATION_BREACH_REPORTED=%d (mode=%s — the guard pages only in live)" % (metrics["activation_breaches"], probe["mode"]))
    clear("no paged activation breach (mode=%s)" % probe["mode"])
    return end("PASS", 0)


def compute_frozen_envelope(flip_at_iso: str, ref_iso=None, change=None):
    """(doc, None) — the activation envelope for the 7 weeks before REF (the UTC midnight at or before
    ref_iso, default the change instant), else (None, reason). Writes nothing. The weekly counts are
    projected from the same daily first-activation series the daily run judges — one derivation."""
    try:
        probe = run_probe(ref_iso=ref_iso or flip_at_iso, weeks=ENVELOPE_WEEKS + 1)
        rows = parse_rows(run_sql(probe["sql"]))
        ref = parse_ts(probe["ref"])
        if ref is None:
            raise RuntimeError("probe ref %r is not an ISO-8601 instant" % probe["ref"])
    except Exception as e:  # noqa: BLE001
        return None, str(e)[:240]
    fams = compute_envelope(weekly_from_daily(daily_by_family(rows["actd"]), ref, ENVELOPE_WEEKS + 1))
    if not fams:
        return None, "zero activating families before %s — nothing to freeze" % probe.get("ref")
    doc = {
        "flipped_at": flip_at_iso,
        "reference_day": probe["ref"],
        "weeks": ENVELOPE_WEEKS + 1,
        "mode_at_freeze": probe["mode"],
        "n_at_freeze": probe.get("n"),
        "ip_hash_version": probe["ip_hash_version"],
        "computed_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "rule": ("weekly activations = buckets whose first successful free metered call fell in each 7-day "
                 "window before reference_day (weekly[0] most recent); drops_pct[j] = week j against week j+1; "
                 "envelope_pct = the largest defined drop. A live drop pages only if prior >= %d, drop >= %d %% "
                 "and drop > envelope_pct." % (ACT_MIN_PRIOR_WEEK, int(GUARD_DROP * 100))),
        "families": fams,
    }
    if change is not None:
        doc["change"] = change
    return doc, None


def write_envelope(doc: dict, keep_old: bool = False) -> str | None:
    """Atomic write of ENVELOPE_PATH. keep_old: the frozen envelope it replaces is first COPIED to
    `<path>.superseded-<UTC>` — a superseded baseline is evidence, never deleted. Returns the copy's
    path (or None)."""
    kept = None
    if keep_old and os.path.exists(ENVELOPE_PATH):
        kept = "%s.superseded-%s" % (ENVELOPE_PATH, datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ"))
        with open(ENVELOPE_PATH, "rb") as src, open(kept, "wb") as dst:
            dst.write(src.read())
    tmp = ENVELOPE_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, indent=1, sort_keys=True)
        fh.write("\n")
    os.replace(tmp, ENVELOPE_PATH)
    return kept


def rearm(change: dict):
    """A step-up change detected: freeze a NEW envelope — flipped_at = change.latest (the latest the
    change can have happened), REF = the UTC midnight at or before change.earliest (the last run that
    saw the old pair) — keeping the old one beside it. (doc, None) or (None, reason); on failure
    nothing is written and the old envelope stands."""
    doc, why = compute_frozen_envelope(change["latest"], ref_iso=change["earliest"], change=change)
    if doc is None:
        return None, why
    try:
        kept = write_envelope(doc, keep_old=True)
    except OSError as e:
        return None, "envelope write failed: %s" % str(e)[:160]
    log("REARM step-up changed %s -> %s between %s and %s; new envelope reference_day=%s flipped_at=%s (old kept at %s)"
        % (change["from"], change["to"], change["earliest"], change["latest"], doc["reference_day"],
           doc["flipped_at"], kept))
    return doc, None


def freeze_envelope(flip_at_iso: str, force: bool = False) -> int:
    """Compute the activation envelope from request_log for the 7 weeks before the flip's UTC day
    and freeze it at ENVELOPE_PATH. Refuses to overwrite a frozen envelope without --force: the
    envelope is the PRE-flip baseline, and recomputing it later would fold post-flip weeks in.
    It records the ip-hash version, mode and N it was frozen under, so a later rotation or step-up
    change is a visible change point rather than a silent collapse.
    Token: STEPUP_ENVELOPE_VERDICT=WRITTEN|EXISTS|INDETERMINATE (exit 0/0/3)."""
    if os.path.exists(ENVELOPE_PATH) and not force:
        log("ENVELOPE_EXISTS at %s — refusing to overwrite the frozen pre-flip baseline" % ENVELOPE_PATH)
        print("STEPUP_ENVELOPE_VERDICT=EXISTS", flush=True)
        return 0
    doc, why = compute_frozen_envelope(flip_at_iso)
    if doc is None:
        log("ENVELOPE_INDETERMINATE: %s" % why)
        print("STEPUP_ENVELOPE_VERDICT=INDETERMINATE", flush=True)
        return 3
    write_envelope(doc)
    for fam, f in sorted(doc["families"].items(), key=lambda kv: -sum(kv[1]["weekly"])):
        log("ENVELOPE family=%s weekly=%s envelope_pct=%s" % (fam, f["weekly"], f["envelope_pct"]))
    print("STEPUP_ENVELOPE_VERDICT=WRITTEN", flush=True)
    return 0


def freeze_oauth_wall(at_iso=None, force: bool = False) -> int:
    """Freeze the instant the OAuth step-up wall went live at OAUTH_WALL_PATH (default: now, UTC, second
    precision). Every `oauth` window is clipped at it, so recomputing it later would silently move the
    start of every window: an existing file is refused without --force, exactly as the envelope is.
    Token: STEPUP_OAUTH_WALL_VERDICT=WRITTEN|EXISTS|INDETERMINATE (exit 0/0/3)."""
    if os.path.exists(OAUTH_WALL_PATH) and not force:
        log("OAUTH_WALL_EXISTS at %s — refusing to overwrite the frozen wall instant" % OAUTH_WALL_PATH)
        print("STEPUP_OAUTH_WALL_VERDICT=EXISTS", flush=True)
        return 0
    now = datetime.now(timezone.utc)
    at = parse_ts(at_iso) if at_iso is not None else now
    if at is None:
        log("OAUTH_WALL_INDETERMINATE: %r is not an ISO-8601 instant with a zone (e.g. 2026-10-28T12:00:00Z)" % at_iso)
        print("STEPUP_OAUTH_WALL_VERDICT=INDETERMINATE", flush=True)
        return 3
    doc = {
        "oauth_wall_at": iso(at),
        "frozen_at": iso(now),
        "rule": ("every `oauth` window in the stepup-readout record ends at T0 and starts at "
                 "max(T0 - k, oauth_wall_at); a pageable OAuth finding must declare change_point = oauth_wall_at"),
    }
    try:
        tmp = OAUTH_WALL_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(doc, fh, indent=1, sort_keys=True)
            fh.write("\n")
        os.replace(tmp, OAUTH_WALL_PATH)
    except OSError as e:
        log("OAUTH_WALL_INDETERMINATE: could not write %s: %s" % (OAUTH_WALL_PATH, str(e)[:160]))
        print("STEPUP_OAUTH_WALL_VERDICT=INDETERMINATE", flush=True)
        return 3
    log("OAUTH_WALL frozen oauth_wall_at=%s at %s" % (doc["oauth_wall_at"], OAUTH_WALL_PATH))
    print("STEPUP_OAUTH_WALL_VERDICT=WRITTEN", flush=True)
    return 0


# ── self-test ─────────────────────────────────────────────────────────────────────────────────────


def _selftest_log(check) -> None:
    """log() against a temp LOG: the self-test never appends, a manual run appends once, and a run
    whose stdout IS the log (the cron redirect) leaves one copy, not two."""
    import shutil
    import tempfile
    global LOG
    saved_log, saved_env = LOG, os.environ.get("STEPUP_READOUT_SELFTEST")
    tmpd = tempfile.mkdtemp(prefix="stepup-log-")
    try:
        LOG = os.path.join(tmpd, "a.log")
        log("selftest-line")
        check("log: the self-test never appends to the production log",
              not os.path.exists(LOG) or os.path.getsize(LOG) == 0)
        os.environ["STEPUP_READOUT_SELFTEST"] = "0"
        log("manual-line")
        check("log: a run whose stdout is NOT the log appends exactly once",
              open(LOG, encoding="utf-8").read().count("manual-line") == 1)
        LOG = os.path.join(tmpd, "b.log")
        with open(LOG, "a", encoding="utf-8") as fh:
            real = sys.stdout
            sys.stdout = fh
            try:
                log("cron-line")
            finally:
                sys.stdout = real
        check("log: stdout already IS the log (the cron redirect) → one copy, not two",
              open(LOG, encoding="utf-8").read().count("cron-line") == 1)
    finally:
        LOG = saved_log
        os.environ["STEPUP_READOUT_SELFTEST"] = saved_env if saved_env is not None else "1"
        shutil.rmtree(tmpd, ignore_errors=True)


# The measured world these fixtures stand in for (OPS-STEPUP-ACTIVATION-W1 R1.0, signal-1, aoe_readonly).
_FLIP = "2026-10-12T11:24:01Z"
_R0 = "2026-10-12T00:00:00.000Z"
_NODE_PREV = [1, 6, 7, 7, 3, 9, 3]       # node first activations 2026-09-29 … 10-05 (Σ 36)
_NODE_ALERT = [1, 0, 2, 2, 3, 4, 1]      # node first activations 2026-10-06 … 10-12 (Σ 13, all pre-flip)


def _actd(spec: dict) -> str:
    """{family: {'YYYY-MM-DD': n}} → psql `actd` rows."""
    return "\n".join("actd|%s|%s|%d|" % (fam, day, n) for fam, days in spec.items() for day, n in sorted(days.items()))


def _days(first: str, counts: list) -> dict:
    d0 = date.fromisoformat(first)
    return {(d0 + i * DAY).isoformat(): n for i, n in enumerate(counts) if n}


_FREE = "license_tier = 'free'"    # stands in for the FREE predicate the probe builds in-container


def _probe(mode: str, ref: str, version: str = "v2") -> dict:
    r = parse_ts(ref)
    return {"mode": mode, "n": 20, "d0": iso(r - DAY), "d1": iso(r), "ref": ref, "weeks": 2,
            "ip_hash_version": version, "series_from": "2026-08-31T00:00:00.000Z", "sql": "-", "free": _FREE,
            "egress_snapshot": {"prefixes": 400, "creationTime": "2026-12-10T23:20:01.620165"}}


_PRINCIPAL_QUIET = "psubj|0|0||\npend|1|||"    # a day with no recorded principal: nothing to judge, nothing lifted
_CLIENT_QUIET = "pctot|0|||"                     # a day with no platform row: PASS, its zero recorded


def _client_rows(pairs, total=None) -> str:
    """[(client string or None, calls), …] → the psql rows client_sql() selects: each string's first
    CLIENT_GROUP_CHARS characters hex-encoded (`null` for None), grouped as psql groups them, then the total."""
    grouped: dict = {}
    for client, calls in pairs:
        key = "null" if client is None else client[:CLIENT_GROUP_CHARS].encode("utf-8").hex()
        grouped[key] = grouped.get(key, 0) + calls
    rows = ["pcli|%s|%d||" % (k, n) for k, n in grouped.items()]
    return "\n".join(rows + ["pctot|%d|||" % (sum(grouped.values()) if total is None else total)])


def _principal_fake(main_fn, principal=_PRINCIPAL_QUIET, miss="0|0", subj="0|0", sent=None, client=_CLIENT_QUIET):
    """A psql seam that answers the principal leg's three statements and the client leg's one, and hands
    every other statement to `main_fn` (the activation batch). An Exception given as an answer is RAISED.
    `sent`, when given, collects the principal-leg statements (never the activation batch or the client's)."""
    def fn(sql):
        if "'pcli'" in sql:
            if isinstance(client, Exception):
                raise client
            return client
        if "'pmix'" in sql:
            out = principal
        elif "FILTER (WHERE egress_match = 'none')" in sql:
            out = miss
        elif "FILTER (WHERE subject_present)" in sql:
            out = subj
        else:
            return main_fn(sql)
        if sent is not None:
            sent.append(sql)
        if isinstance(out, Exception):
            raise out
        return out
    return fn


# The OAuth block's fixtures: a wall at 2026-10-23T09:15:00Z, T0 = 2026-10-28. The windows are then
# 1d [10-27, 10-28) unclipped, 7d and 30d both [10-23T09:15, 10-28) CLIPPED at the wall. Events on both
# sides of every boundary (one second before the wall, AT the wall, AT T0) make a window that fails to
# clip, or to be half-open, change a number.
_OAUTH_T0 = "2026-10-28T00:00:00.000Z"
_OAUTH_WALL = "2026-10-23T09:15:00Z"


def _chal(ts, sess, reason, fam, pool):
    return ("stepup_challenge", ts, sess, {"reason": reason, "client_family": fam, "pool": pool})


def _auth(ts, ident, via, outcome, host):
    return ("oauth_authorized", ts, ident, {"via": via, "outcome": outcome, "client_host": host})


_OAUTH_EVENTS = [
    _chal("2026-10-22T10:00:00Z", "s1", "signin", "claude", "anthropic"),     # before the wall: never counted
    _chal("2026-10-23T09:14:59Z", "s1", "signin", "claude", "anthropic"),     # one second before the wall
    _chal("2026-10-23T09:15:00Z", "s2", "signin", "claude", "anthropic"),     # AT the wall: counted
    _chal("2026-10-24T10:00:00Z", "s2", "signin", "claude", "anthropic"),     # the same session again
    _chal("2026-10-27T12:00:00Z", "s3", "wall_month", "node", "other"),
    _chal("2026-10-27T13:00:00Z", "s4", "signin", "other", "other"),
    _chal("2026-10-28T00:00:00Z", "s5", "signin", "other", "other"),          # AT T0: excluded (half-open)
    _auth("2026-10-22T00:00:00Z", "i0", "key", "FREE", "claude.ai"),          # before the wall
    _auth("2026-10-25T12:00:00Z", "i1", "key", "FREE", "claude.ai"),
    _auth("2026-10-27T14:00:00Z", "i2", "key", "PAID", "claude.ai"),
    _auth("2026-10-27T15:00:00Z", "i2", "email", "PAID", "claude.ai"),        # the same identity, again
]


def _fake_funnel_db(events: list):
    """A run_sql stand-in that READS THE GENERATED SQL — its labels, event types and ts bounds — and
    answers from `events`, so a window the SQL gets wrong changes the numbers. It does not parse SQL in
    general: only the shapes oauth_sql() emits."""
    def run(sql: str) -> str:
        out = []
        for line in sql.splitlines():
            m = re.match(r"SELECT '(oauth_\w+)', '(\w+)'", line)
            if not m:
                continue
            label, w = m.groups()
            b = re.search(r"ts >= '([^']+)'::timestamptz AND ts (<=?) '([^']+)'::timestamptz", line)
            et = re.search(r"event_type = '(\w+)'", line).group(1)
            lo, hi = parse_ts(b.group(1)), parse_ts(b.group(3))
            ev = [e for e in events if e[0] == et and lo <= parse_ts(e[1]) and (parse_ts(e[1]) <= hi if b.group(2) == "<=" else parse_ts(e[1]) < hi)]
            if label in ("oauth_chal", "oauth_auth"):
                keys = ("reason", "client_family", "pool") if label == "oauth_chal" else ("via", "outcome", "client_host")
                grouped: dict = {}
                for e in ev:
                    k = tuple(e[3].get(x, "<null>") for x in keys)
                    grouped[k] = grouped.get(k, 0) + 1
                out += ["%s|%s|%s|%s|%s|%d" % (label, w, k[0], k[1], k[2], n) for k, n in grouped.items()]
            else:
                out.append("%s|%s|%d|%d|" % (label, w, len(ev), len({e[2] for e in ev})))
        if "oauth_end" in sql:
            out.append("oauth_end|1|||")
        return "\n".join(out)
    return run


def _selftest_oauth(check, g: dict, tmpd: str, env_doc: dict, fixture: str) -> None:
    import contextlib
    import io
    import subprocess as sp
    wall_file = g["OAUTH_WALL_PATH"]
    ref = parse_ts(_OAUTH_T0)
    wall = parse_ts(_OAUTH_WALL)

    # ── the windows: end at T0, start at max(T0 - k, wall) ──
    b = oauth_window_bounds(wall, ref)
    check("oauth windows: 1d is unclipped — the wall is older than T0 - 1 d", b["1d"] == (parse_ts("2026-10-27T00:00:00Z"), ref))
    check("oauth windows: 7d and 30d are CLIPPED at the wall, not at T0 - k",
          b["7d"] == (wall, ref) and b["30d"] == (wall, ref))
    bw = oauth_window_bounds(ref, ref)
    check("oauth windows: a wall AT T0 leaves every window empty (start == end), never inverted",
          all(s == e for s, e in bw.values()))
    bf = oauth_window_bounds(parse_ts("2026-11-02T00:00:00Z"), ref)
    check("oauth windows: a wall AFTER T0 is clamped to empty, never inverted", all(s == e for s, e in bf.values()))
    check("oauth sql: no window with a span → no statements at all", oauth_sql(bw) == "" and oauth_sql(bf) == "")

    sql = oauth_sql(b)
    check("oauth sql: lifts ON_ERROR_STOP for itself only, in ONE read-only repeatable-read transaction, ends in the sentinel",
          sql.index("\\unset ON_ERROR_STOP") < sql.index("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;")
          < sql.index("oauth_end") < sql.index("COMMIT;"))
    check("oauth sql: the clipped start is the wall instant itself, and no unclipped T0 - 7 d / T0 - 30 d bound is sent",
          "'2026-10-23T09:15:00Z'::timestamptz" in sql and "2026-10-21T00:00:00Z" not in sql and "2026-09-28T00:00:00Z" not in sql)
    check("oauth sql: aggregates only — session_id appears solely inside COUNT(DISTINCT …), no ip hash is touched",
          sql.replace("count(DISTINCT session_id)", "").count("session_id") == 0 and "ip_hash" not in sql)
    check("oauth sql: every grouped label is pipe-free (psql's separator is |)", sql.count("replace(coalesce(meta_json::jsonb->>") == 3 * 2 * 3)   # 3 windows x 2 grouped queries x 3 labels
    check("oauth sql: reads exactly the two funnel event types, by the names the server writes",
          sql.count("event_type = 'stepup_challenge'") == 6 and sql.count("event_type = 'oauth_authorized'") == 6)

    # ── the wall file ──
    check("wall file: absent → (None, reason)", load_oauth_wall()[0] is None and "absent" in load_oauth_wall()[1])
    Path(wall_file).write_text("{not json", encoding="utf-8")
    check("wall file: unreadable → (None, reason), never a crash", load_oauth_wall()[0] is None)
    Path(wall_file).write_text(json.dumps({"oauth_wall_at": "yesterday"}), encoding="utf-8")
    check("wall file: an unparseable instant → (None, reason) — the instant is never guessed", load_oauth_wall()[0] is None)
    Path(wall_file).write_text(json.dumps({"oauth_wall_at": _OAUTH_WALL}), encoding="utf-8")
    check("wall file: a valid instant round-trips", load_oauth_wall() == (wall, None))
    os.remove(wall_file)

    # ── main() end to end: the readout's own fixtures, plus the fake funnel_events ──
    sent: list = []

    def run_oauth(events, wall_iso, drop_sentinel=False):
        LAST_FIRE.clear(); LAST_RECORD.clear(); sent.clear()
        Path(g["ENVELOPE_PATH"]).write_text(json.dumps(env_doc), encoding="utf-8")
        for state_path in (g["CONFIG_STATE_PATH"], g["SNAPSHOT_STATE_PATH"]):   # no observed pair (W2 re-arm), no streak
            if os.path.exists(state_path):
                os.remove(state_path)
        if wall_iso is None:
            if os.path.exists(wall_file):
                os.remove(wall_file)
        else:
            Path(wall_file).write_text(json.dumps({"oauth_wall_at": wall_iso}), encoding="utf-8")
        g["run_probe"] = lambda **_: _probe("shadow", _OAUTH_T0)
        db = _fake_funnel_db(events)

        def run_sql_fn(q):
            sent.append(q)
            rows_txt = db(q)
            if drop_sentinel:
                rows_txt = "\n".join(ln for ln in rows_txt.splitlines() if not ln.startswith("oauth_"))
            return fixture + "\n" + rows_txt
        g["run_sql"] = _principal_fake(run_sql_fn)   # `sent` keeps the activation batch only
        return main()

    rc = run_oauth(_OAUTH_EVENTS, None)
    base_record = dict(LAST_RECORD[2]) if LAST_RECORD else {}
    check("oauth not_due: no wall file → the record says exactly {\"state\":\"not_due\"}",
          rc == 0 and base_record.get("oauth") == {"state": "not_due"})
    check("oauth not_due: nothing is queried for it — the batch is byte-identical to the probe's SQL", sent == ["-"])

    rc = run_oauth(_OAUTH_EVENTS, _OAUTH_WALL)
    o = LAST_RECORD[2]["oauth"] if LAST_RECORD else {}
    ws = o.get("windows", {})
    check("oauth recorded: PASS, nothing paged, state recorded with the frozen instant",
          rc == 0 and LAST_RECORD[:1] == ["PASS"] and not LAST_FIRE and o.get("state") == "recorded"
          and o.get("oauth_wall_at") == _OAUTH_WALL)
    check("oauth recorded: the OAuth statements rode the SAME batch, after the probe's SQL", len(sent) == 1 and sent[0].startswith("-\n") and "oauth_end" in sent[0])
    check("oauth 1d: 2 challenges, 2 sessions, by reason×family and by pool; 2 authorizations, 1 identity, 2 PAID; rate 0.5",
          ws.get("1d", {}).get("challenges") == 2 and ws["1d"]["challenged_sessions"] == 2
          and ws["1d"]["challenges_by_reason_family"] == {"signin|other": 1, "wall_month|node": 1}
          and ws["1d"]["challenges_by_pool"] == {"other": 2}
          and ws["1d"]["oauth_authorized"] == 2 and ws["1d"]["oauth_active"] == 1 and ws["1d"]["paid_signins"] == 2
          and ws["1d"]["oauth_authorized_by_via_outcome_host"] == {"email|PAID|claude.ai": 1, "key|PAID|claude.ai": 1}
          and ws["1d"]["signin_rate"] == 0.5)
    check("oauth 7d: clipped at the wall — 4 challenges, 3 DISTINCT sessions (not 4), pools 2/2, 3 authorizations, 2 identities, rate 0.6667",
          ws.get("7d", {}).get("challenges") == 4 and ws["7d"]["challenged_sessions"] == 3
          and ws["7d"]["challenges_by_reason_family"] == {"signin|claude": 2, "signin|other": 1, "wall_month|node": 1}
          and ws["7d"]["challenges_by_pool"] == {"anthropic": 2, "other": 2}
          and ws["7d"]["oauth_authorized"] == 3 and ws["7d"]["oauth_active"] == 2 and ws["7d"]["paid_signins"] == 2
          and ws["7d"]["signin_rate"] == 0.6667)
    check("oauth 30d: the same rows as 7d — nothing before the wall counts however long the window is",
          {k: v for k, v in ws.get("30d", {}).items() if k not in ("from", "to")}
          == {k: v for k, v in ws.get("7d", {}).items() if k not in ("from", "to")})
    check("oauth windows: from/to are the clipped bounds, all end at T0 and none is empty",
          ws.get("7d", {}).get("from") == _OAUTH_WALL and ws["30d"]["from"] == _OAUTH_WALL
          and ws["1d"]["from"] == "2026-10-27T00:00:00Z" and all(w["to"] == "2026-10-28T00:00:00Z" and not w["empty"] for w in ws.values()))
    check("oauth signin_rate: carries its approximation label in every window",
          all(w.get("signin_rate_note") == OAUTH_SIGNIN_RATE_NOTE for w in ws.values()) and len(ws) == 3)
    check("oauth: the record's other fields are unchanged by the block (same run, wall absent vs frozen)",
          {k: v for k, v in LAST_RECORD[2].items() if k != "oauth"} == {k: v for k, v in base_record.items() if k != "oauth"})

    only_auth = [e for e in _OAUTH_EVENTS if e[0] == "oauth_authorized"]

    def rec_oauth() -> dict:
        """The last record's `oauth` field, never a KeyError (the checks below then FAIL, not crash)."""
        return (LAST_RECORD[2] if LAST_RECORD else {}).get("oauth") or {}
    run_oauth(only_auth, _OAUTH_WALL)
    w7 = rec_oauth().get("windows", {}).get("7d", {})
    check("oauth signin_rate: zero challenged sessions → null (never 0, never a division), with the identities still counted",
          lambda: w7["challenged_sessions"] == 0 and w7["signin_rate"] is None and w7["oauth_active"] == 2)
    run_oauth(_OAUTH_EVENTS, "2026-10-27T20:00:00Z")
    w1 = rec_oauth().get("windows", {})
    check("oauth windows: a wall inside the last day clips the 1d window too, and the day's earlier events drop out",
          lambda: w1["1d"]["from"] == "2026-10-27T20:00:00Z" and w1["1d"]["challenges"] == 0 and w1["1d"]["signin_rate"] is None
          and w1["1d"]["oauth_authorized"] == 0)
    run_oauth(_OAUTH_EVENTS, "2026-10-29T00:00:00Z")
    wf = rec_oauth()
    check("oauth windows: a wall in the future → recorded, every window empty and zero, and NO OAuth statement is sent",
          lambda: wf["state"] == "recorded" and all(w["empty"] and w["challenges"] == 0 and w["signin_rate"] is None and w["from"] == w["to"]
                                                    for w in wf["windows"].values()) and sent == ["-"])
    rc = run_oauth(_OAUTH_EVENTS, _OAUTH_WALL, drop_sentinel=True)
    check("oauth unavailable: a block that did not complete is recorded as unavailable — never as zeros — and the run is still PASS",
          rc == 0 and LAST_RECORD[:1] == ["PASS"] and LAST_RECORD[2]["oauth"]["state"] == "unavailable"
          and "windows" not in LAST_RECORD[2]["oauth"])

    # ── size: the field cannot push the daily record over canary_result_log's 8 KiB cap on its own ──
    big = {"end": True}
    for name, _d in OAUTH_WINDOWS:
        big[name] = {"chal": {("signin", "family-%02d" % i, "anthropic"): 100 + i for i in range(30)},
                     "chal_tot": (9999, 999),
                     "auth": {("key", "PAID", "client-host-%02d.example.com" % i): 50 + i for i in range(30)},
                     "auth_tot": (999, 99)}
    worst = build_oauth(wall, oauth_window_bounds(wall, ref), big, True)
    size = len(json.dumps(worst, separators=(",", ":")).encode("utf-8"))
    check("oauth size: the worst case (30 labels per breakdown) is capped at top %d + _other, %d B <= %d B" % (OAUTH_TOP, size, OAUTH_BLOCK_MAX_BYTES),
          size <= OAUTH_BLOCK_MAX_BYTES and "_other" in worst["windows"]["7d"]["challenges_by_reason_family"])
    # the whole record, every other section saturated, through the REAL recorder's line builder
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import canary_result_log
    sat_rows = parse_rows("\n".join(["calls_1d|%s|fam-%03d-%s|%d|9999" % (["other", "anthropic"][i % 2], i, "x" * 20, 99999 - i) for i in range(500)]
                                    + ["stepup_1d|stepup_gated|fam%d|other|99" % i for i in range(40)]
                                    + ["qhb_1d|other|99999|9999|", "chat_30d|9999|9999|9999|", "anthropic_30d|99999|9999||"]))
    sat_weekly = [{"family": "f%02d-%s" % (i, "y" * 20), "prev_w": 99999, "cur_w": 99999, "drop_pct": 100.0, "envelope_pct": 100.0,
                   "state": "within_envelope", "daily": ",".join(["99999"] * 7)} for i in range(40)]
    sat_vol = [{"family": "f%d" % i, "prev7": 99999, "cur7": 99999, "drop_pct": 100.0, "buckets7": 9999} for i in range(40)]
    sat = build_metrics(_probe("live", _OAUTH_T0), sat_rows, sat_weekly, sat_vol, env_doc, None, None, None, "x" * 200, json.loads(json.dumps(worst)))   # a copy: fit_oauth edits in place
    sat_untrimmed = len(canary_result_log.build_record(CANARY, "PASS", 0, sat).encode("utf-8"))

    def after_steps(metrics, k):
        """A COPY of the record with the first k OAUTH_YIELD steps applied by hand."""
        m = json.loads(json.dumps(metrics))
        for _label, step in OAUTH_YIELD[:k]:
            step(m["oauth"])
        return m
    sat_before = json.loads(json.dumps(sat))
    trimmed = fit_oauth(sat)
    sat_need = len(sat["oauth"].get("trimmed", "").split(" to keep")[0].split(", ")) if trimmed else 0
    sat_line = canary_result_log.build_record(CANARY, "PASS", 0, sat).encode("utf-8")
    check("oauth fit: with every OTHER section saturated, the worst oauth block would push the record over the line cap (%d B > %d B)"
          % (sat_untrimmed, canary_result_log.MAX_LINE_BYTES), sat_untrimmed > canary_result_log.MAX_LINE_BYTES)
    check("oauth fit: …so the optional block yields — breakdowns dropped, totals and rate kept, the record fits (%d B) and says it trimmed"
          % len(sat_line), lambda: trimmed and len(sat_line) <= canary_result_log.MAX_LINE_BYTES
          and "trimmed" in sat["oauth"] and sat["oauth"]["windows"]["7d"]["challenges"] == 9999
          and sat["oauth"]["windows"]["7d"]["signin_rate"] is not None
          and not any(k in sat["oauth"]["windows"]["7d"] for k in OAUTH_BREAKDOWN_KEYS))
    # Minimality, judged by fit_oauth itself: after one step fewer it still has to trim; after as many
    # it has nothing left to do.
    check("oauth fit: the ladder stops at the FIRST step that fits — here %d of %d, named in order in `trimmed`, the windows kept"
          % (sat_need, len(OAUTH_YIELD)),
          lambda: 0 < sat_need < len(OAUTH_YIELD) and "windows" in sat["oauth"]
          and sat["oauth"]["trimmed"].startswith(", ".join(lab for lab, _s in OAUTH_YIELD[:sat_need]) + " to keep")
          and fit_oauth(after_steps(sat_before, sat_need - 1)) is True
          and fit_oauth(after_steps(sat_before, sat_need)) is False)
    # GROWTH-METER-PRINCIPAL-W1 CH2 — `principal`, `snapshot_stale` and `config` are mandatory, so they
    # are saturated too: every count at 8 digits, every free-text field at its cap.
    sat_principal = {"state": "recorded", "window": "1d",
                     "principal_mix": {k: 99999999 for k in PRINCIPAL_KINDS + ("other",)},
                     "openai_calls": 99999999, "outside_snapshot": 99999999, "openai_egress_match_pct": 99.99,
                     "subject_present": 99999999, "subject_present_pct": 99.99, "subjects": 99999999,
                     "subject_multi_session": 99999999}
    sat_snapshot = {"verdict": "INDETERMINATE", "floor_pct": SNAPSHOT_MIN_MATCH_PCT, "snapshot": "s" * 40,
                    "reason": "principal_unavailable", "streak": 99999, "detail": "d" * 100, "paged": True}
    sat_config = {"action": "rearm_failed", "change": {"from": {"mode": "shadow", "n": 99999}, "to": {"mode": "live", "n": 99999},
                                                      "earliest": "2026-10-12T11:24:01Z", "latest": "2026-10-12T11:24:01Z"},
                  "state_write": "w" * 140}
    # GROWTH-METER-CLIENT-ALERT-W1 — `platform_client` is mandatory too: every count at 8 digits, three labels at
    # their 40-character cap (client_label's alphabet needs no JSON escaping), the detail at its cap.
    sat_client = {"verdict": "INDETERMINATE", "reason": "envelope_refused", "platform_rows": 99999999,
                  "platform_unexpected": 99999999, "unexpected_clients": 99999999,
                  "clients": {("%d" % i) * CLIENT_LABEL_CHARS: 99999999 for i in range(CLIENT_BODY_MAX)},
                  "detail": "d" * 100, "paged": True}
    full = build_metrics(_probe("live", _OAUTH_T0), sat_rows, sat_weekly, sat_vol, env_doc, None, None, None, "x" * 200,
                         json.loads(json.dumps(worst)), sat_principal, sat_snapshot, json.loads(json.dumps(sat_client)))
    full["config"] = sat_config
    full_before = json.loads(json.dumps(full))
    full_trimmed = fit_oauth(full)
    full_oauth_line = len(canary_result_log.build_record(CANARY, "PASS", 0, full).encode("utf-8"))
    full_record_steps = fit_record(full)
    full_line = canary_result_log.build_record(CANARY, "PASS", 0, full).encode("utf-8")
    kept = ("verdict", "reason", "platform_rows", "platform_unexpected", "unexpected_clients", "paged")
    check("record fit (CH2 + client alert): with principal, snapshot_stale, platform_client and config at their worst "
          "too, the oauth ladder alone leaves the line over the cap (%d B > %d B)" % (full_oauth_line, canary_result_log.MAX_LINE_BYTES),
          full_oauth_line > canary_result_log.MAX_LINE_BYTES)
    check("record fit (CH2 + client alert): …so both ladders run whole and the record fits (%d B <= %d B): oauth keeps "
          "state and oauth_wall_at; units, the client strings and the client detail yield, named in order; the client "
          "verdict, reason and counts stay; nothing else is touched" % (len(full_line), canary_result_log.MAX_LINE_BYTES),
          lambda: full_trimmed and len(full_line) <= canary_result_log.MAX_LINE_BYTES
          and full["oauth"].get("state") == "recorded" and full["oauth"].get("oauth_wall_at") == _OAUTH_WALL
          and "windows" not in full["oauth"] and full["oauth"]["trimmed"].startswith("breakdowns dropped, window bounds dropped, windows dropped")
          and full_record_steps == [lab for lab, _s in RECORD_YIELD] and "units" not in full
          and full["platform_client"].get("trimmed") == ", ".join(lab for lab, _s in RECORD_YIELD)
          and {k: full["platform_client"].get(k) for k in kept} == {k: sat_client[k] for k in kept}
          and "clients" not in full["platform_client"] and "detail" not in full["platform_client"]
          and {k: v for k, v in full.items() if k not in ("oauth", "units", "platform_client")}
          == {k: v for k, v in full_before.items() if k not in ("oauth", "units", "platform_client")})
    # The record ladder's minimality: a record over budget by less than the constant prose loses that prose only.
    over = {"units": "u" * 300, "platform_client": json.loads(json.dumps(sat_client))}
    over["pad"] = "p" * (RECORD_BUDGET_BYTES + 100 - len(json.dumps(over, separators=(",", ":")).encode("utf-8")))
    check("record fit: the record ladder stops at the FIRST step that fits — over by 100 B, only units yields; the "
          "client strings and detail stay",
          lambda: fit_record(over) == ["units dropped"] and "clients" in over["platform_client"]
          and "detail" in over["platform_client"] and over["platform_client"]["trimmed"] == "units dropped")
    paged_client = {"verdict": "FAIL", "reason": "unexpected_client", "platform_rows": 6, "platform_unexpected": 1,
                    "unexpected_clients": 1, "clients": {"ChatGPT-User/1.0": 1}, "paged": True}
    fits = build_metrics(_probe("live", _OAUTH_T0), parse_rows(fixture), [], None, env_doc, None, None, None, "x",
                         json.loads(json.dumps(worst)), None, None, json.loads(json.dumps(paged_client)))
    check("record fit: a record that fits is left alone by the record ladder too — units and every client field kept",
          lambda: fit_record(fits) == [] and "units" in fits and fits["platform_client"] == paged_client)
    modest = build_metrics(_probe("live", _OAUTH_T0), parse_rows(fixture), [], None, env_doc, None, None, None, "x", worst)
    check("oauth fit: a record that fits is left alone — no trim, every breakdown present",
          lambda: fit_oauth(modest) is False and "trimmed" not in modest["oauth"]
          and all(k in modest["oauth"]["windows"]["7d"] for k in OAUTH_BREAKDOWN_KEYS))
    top = _top({"k%d" % i: 10 - i for i in range(10)})
    check("oauth size: the truncated remainder is kept as one _other count, so the total still reconciles",
          len(top) == OAUTH_TOP + 1 and sum(top.values()) == sum(10 - i for i in range(10)))

    # ── the freeze ──
    if os.path.exists(wall_file):
        os.remove(wall_file)

    def freeze(*a, **k):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc_ = freeze_oauth_wall(*a, **k)
        return rc_, buf.getvalue()

    rc, out = freeze()
    doc = json.loads(Path(wall_file).read_text(encoding="utf-8")) if os.path.exists(wall_file) else {}
    check("freeze-oauth-wall: no argument freezes NOW, UTC, second precision, Z — token WRITTEN, exit 0",
          rc == 0 and "STEPUP_OAUTH_WALL_VERDICT=WRITTEN" in out
          and re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", doc.get("oauth_wall_at", "")) is not None)
    first = doc.get("oauth_wall_at")
    rc, out = freeze("2026-10-30T00:00:00Z")
    check("freeze-oauth-wall: a second freeze REFUSES to overwrite — token EXISTS, exit 0, file unchanged",
          rc == 0 and "STEPUP_OAUTH_WALL_VERDICT=EXISTS" in out
          and json.loads(Path(wall_file).read_text(encoding="utf-8"))["oauth_wall_at"] == first)
    rc, out = freeze("2026-10-28T14:00:00.789+02:00", force=True)
    check("freeze-oauth-wall: --force overwrites, normalising an offset and a fraction to second-precision Z",
          rc == 0 and "STEPUP_OAUTH_WALL_VERDICT=WRITTEN" in out and load_oauth_wall()[0] == parse_ts("2026-10-28T12:00:00Z")
          and json.loads(Path(wall_file).read_text(encoding="utf-8"))["oauth_wall_at"] == "2026-10-28T12:00:00Z")
    os.remove(wall_file)
    rc, out = freeze("2026-10-28")
    check("freeze-oauth-wall: an unparseable instant is INDETERMINATE (exit 3) and writes nothing",
          rc == 3 and "STEPUP_OAUTH_WALL_VERDICT=INDETERMINATE" in out and not os.path.exists(wall_file))
    g["OAUTH_WALL_PATH"] = os.path.join(tmpd, "no-such-dir", "oauth-wall.json")
    try:
        rc, out = freeze("2026-10-28T12:00:00Z")
    finally:
        g["OAUTH_WALL_PATH"] = wall_file
    check("freeze-oauth-wall: an unwritable path is INDETERMINATE (exit 3), not a traceback", rc == 3 and "STEPUP_OAUTH_WALL_VERDICT=INDETERMINATE" in out)

    # ── the CLI dispatch itself (the seam the function calls above bypass) ──
    cli_file = os.path.join(tmpd, "cli-wall.json")

    def cli(*args):
        p = sp.run([sys.executable, "-I", os.path.abspath(__file__)] + list(args), capture_output=True, text=True,
                   env={**os.environ, "STEPUP_OAUTH_WALL_PATH": cli_file, "STEPUP_READOUT_SELFTEST": "1"}, timeout=60)
        return p.returncode, p.stdout

    rc, out = cli("--freeze-oauth-wall", "2026-10-26T08:00:00Z")
    check("cli: --freeze-oauth-wall <ISO> writes that instant",
          rc == 0 and "STEPUP_OAUTH_WALL_VERDICT=WRITTEN" in out and json.loads(Path(cli_file).read_text())["oauth_wall_at"] == "2026-10-26T08:00:00Z")
    rc, out = cli("--freeze-oauth-wall")
    check("cli: --freeze-oauth-wall again (no ISO) is refused as EXISTS and leaves the file alone",
          rc == 0 and "STEPUP_OAUTH_WALL_VERDICT=EXISTS" in out and json.loads(Path(cli_file).read_text())["oauth_wall_at"] == "2026-10-26T08:00:00Z")
    rc, out = cli("--freeze-oauth-wall", "--force")
    check("cli: --force is the override flag and is never mistaken for the ISO argument — the default (now) is written",
          rc == 0 and "STEPUP_OAUTH_WALL_VERDICT=WRITTEN" in out and json.loads(Path(cli_file).read_text())["oauth_wall_at"] != "2026-10-26T08:00:00Z")


def _selftest_principal(check, g: dict, tmpd: str, env_doc: dict, fixture: str) -> None:
    """GROWTH-METER-PRINCIPAL-W1 CH2 — the principal unit and record (R2.1), the snapshot page (R2.2)."""
    import contextlib
    import io
    pr = rate_module()

    def refuses(fn) -> bool:
        try:
            fn()
        except ValueError:
            return True
        return False

    # ── R2.1: first activations per PRINCIPAL; a caller with no recorded principal is its ip bucket ──
    check("unit: a first activation is taken per PRINCIPAL — DISTINCT ON and ORDER BY coalesce(principal_hash, ip_hash)",
          "DISTINCT ON (coalesce(principal_hash, ip_hash))" in PROBE_JS
          and 'ORDER BY coalesce(principal_hash, ip_hash), "timestamp")' in PROBE_JS)
    check("unit: the ip-bucket unit is gone from the derivation, and the deployed ip-hash version still tags every row read",
          "DISTINCT ON (ip_hash)" not in PROBE_JS and "ORDER BY ip_hash" not in PROBE_JS
          and "' AND ip_hash LIKE ' + q(VER + ':%')" in PROBE_JS)
    check("probe: hands over its FREE predicate and the deployed snapshot's {prefixes, creationTime} (null when unreadable)",
          "free: FREE" in PROBE_JS and "egress_snapshot: SNAP" in PROBE_JS and "PE.chatgptEgressSnapshot()" in PROBE_JS
          and "free" in PROBE_KEYS and "egress_snapshot" not in PROBE_KEYS)

    probe = _probe("shadow", "2026-12-12T00:00:00.000Z")
    window = day_window_sql(probe)
    batch = principal_sql(_FREE, window)
    check("principal sql: ONE batch over the probe's FREE rows and the judged day — the mix, the subjects, the pend sentinel last",
          window == "\"timestamp\" >= '2026-12-11T00:00:00Z' AND \"timestamp\" < '2026-12-12T00:00:00Z'"
          and batch.index("'pmix'") < batch.index("'psubj'") < batch.index("'pend'")
          and batch.count(_FREE) == 2 and batch.count(window) == 2)
    check("principal sql: aggregates only — the subject hash stays inside the inner GROUP BY, the session hash inside "
          "count(DISTINCT …); no ip hash, no country; what prints is counts",
          batch.count("platform_session_hash") == 1 and "count(DISTINCT platform_session_hash)" in batch
          and "SELECT 'psubj', count(*), count(*) FILTER (WHERE s >= 2), '', '' FROM (SELECT principal_hash," in batch
          and "ip_hash" not in batch and "client_country" not in batch)
    check("principal window: a reversed or unparseable day is refused, never guessed",
          refuses(lambda: day_window_sql({"d0": "2026-12-12T00:00:00Z", "d1": "2026-12-11T00:00:00Z"}))
          and refuses(lambda: day_window_sql({"d0": "yesterday", "d1": "2026-12-11T00:00:00Z"})))

    rows_ok = "pmix|ip|120||\npmix|platform|40||\npmix|none|7||\npmix|weird|2||\npmix|odd|1||\npsubj|12|3||\npend|1|||"
    check("principal rows: calls per kind (NULL as none), unknown kinds summed under other — never dropped; subjects and multi-session counted",
          lambda: parse_principal_rows(rows_ok) == ({"ip": 120, "none": 7, "other": 3, "platform": 40}, 12, 3))
    check("principal rows: no pend sentinel, or no subject row → None, never zeros",
          lambda: parse_principal_rows(rows_ok.replace("\npend|1|||", "")) is None
          and parse_principal_rows("pmix|ip|5||\npend|1|||") is None)
    check("principal rows: a count that is not a non-negative integer, or a row that is not its 5 fields → None",
          lambda: parse_principal_rows(rows_ok.replace("pmix|ip|120||", "pmix|ip|12x||")) is None
          and parse_principal_rows(rows_ok.replace("psubj|12|3||", "psubj|12|-3||")) is None
          and parse_principal_rows(rows_ok.replace("pmix|none|7||", "pmix|none|7|")) is None)

    def leg():
        """principal_leg through the current seam; a leg that RAISES is reported as such, never crashes the test."""
        try:
            return principal_leg(probe)
        except Exception as e:  # noqa: BLE001
            return {"state": "raised: %s" % e}, None

    sent: list = []
    g["run_sql"] = _principal_fake(lambda _s: "", principal=rows_ok, miss="2|40", subj="30|40", sent=sent)
    rec, miss = leg()
    check("principal leg: recorded — the mix; 40 openai calls, 2 outside the snapshot (95.0 % match); 30 carrying a subject "
          "(75.0 %); 12 subjects, 3 of them across >= 2 sessions",
          rec == {"state": "recorded", "window": "1d", "principal_mix": {"ip": 120, "none": 7, "other": 3, "platform": 40},
                  "openai_calls": 40, "outside_snapshot": 2, "openai_egress_match_pct": 95.0, "subject_present": 30,
                  "subject_present_pct": 75.0, "subjects": 12, "subject_multi_session": 3}
          and miss is not None and (miss.numerator, miss.denominator) == (2, 40))
    pop = "%s AND client_name = 'openai' AND egress_match IS NOT NULL" % _FREE
    check("principal leg: each rate is population_rate's ONE statement — one population (free, openai family, a RECORDED "
          "egress match), the judged day, its own event",
          len(sent) == 3 and sent[0] == batch
          and sent[1] == pr.build_sql("request_log", pop, "egress_match = 'none'", (), window)
          and sent[2] == pr.build_sql("request_log", pop, "subject_present", (), window))
    ok_u = True
    for kw in ({"subj": RuntimeError("psql exit 1: column does not exist")},
               {"principal": "pmix|ip|3||\npsubj|1|0||"},
               {"miss": "2|forty"}):
        g["run_sql"] = _principal_fake(lambda _s: "", **{"principal": rows_ok, "miss": "2|40", "subj": "30|40", **kw})
        rec_u, miss_u = leg()
        ok_u = ok_u and rec_u.get("state") == "unavailable" and bool(rec_u.get("reason")) and miss_u is None
    check("principal leg: a statement that raises, a batch without its sentinel, a malformed rate row → unavailable, "
          "with a reason and nothing to judge — never zeros", ok_u)

    # ── R2.2: the streak, pure ──
    def streak(state, day, verdict, reason):
        return snapshot_streak(state, day, verdict, reason)[0]

    def s2_():
        return streak(streak(None, "2026-12-10", "FAIL", "rate_above_tolerance"), "2026-12-11", "FAIL", "rate_above_tolerance")
    check("streak: FAIL counts consecutive runs — 1, then 2 the next day; a same-day re-run is idempotent (1 stays 1)",
          lambda: snapshot_streak(None, "2026-12-10", "FAIL", "rate_above_tolerance")[1] is None
          and streak(None, "2026-12-10", "FAIL", "rate_above_tolerance")["streak"] == 1
          and streak(streak(None, "2026-12-10", "FAIL", "rate_above_tolerance"), "2026-12-10", "FAIL", "rate_above_tolerance")["streak"] == 1
          and s2_()["streak"] == 2 and s2_()["prior_streak"] == 1)
    check("streak: a run with nothing measured (empty_population, instrument_defect) HOLDS it — neither resets nor extends",
          lambda: streak(s2_(), "2026-12-12", "INDETERMINATE", "empty_population")["streak"] == 2
          and streak(s2_(), "2026-12-12", "INDETERMINATE", "instrument_defect")["streak"] == 2)
    check("streak: PASS resets it, and so does below_floor — a measured match at or above the floor on a thin day",
          lambda: streak(s2_(), "2026-12-12", "PASS", "within_tolerance")["streak"] == 0
          and streak(s2_(), "2026-12-12", "INDETERMINATE", "below_floor")["streak"] == 0)
    def first_seen_():
        return snapshot_streak(streak(None, "2026-12-10", "FAIL", "rate_above_tolerance"), "2026-12-11", "FAIL",
                               "rate_above_tolerance", "refreshed")[0]
    check("streak: the run that FIRST sees a new snapshot records 0 whatever its verdict; the next FAIL on it is 1; "
          "the same snapshot keeps counting; a same-day re-run of the first-seen run stays 0",
          lambda: first_seen_()["streak"] == 0 and first_seen_()["snapshot"] == "refreshed"
          and snapshot_streak(streak(None, "2026-12-10", "FAIL", "rate_above_tolerance"), "2026-12-11", "FAIL",
                              "rate_above_tolerance", "unknown")[0]["streak"] == 2
          and snapshot_streak(first_seen_(), "2026-12-12", "FAIL", "rate_above_tolerance", "refreshed")[0]["streak"] == 1
          and snapshot_streak(first_seen_(), "2026-12-11", "FAIL", "rate_above_tolerance", "refreshed")[0]["streak"] == 0)
    check("streak: a state that has judged a LATER day is an error that changes nothing",
          lambda: snapshot_streak(s2_(), "2026-12-10", "FAIL", "rate_above_tolerance")[0] is None
          and "after this run's day" in (snapshot_streak(s2_(), "2026-12-10", "FAIL", "rate_above_tolerance")[1] or ""))
    real_import_path = g["_SNAPSHOT_STATE_PATH_AT_IMPORT"]
    g["_SNAPSHOT_STATE_PATH_AT_IMPORT"] = os.path.join(tmpd, "as-if-production-streak.json")   # writable, so a refusal is the guard's
    try:
        refused = write_snapshot_state({"judged_day": "2026-12-12", "streak": 0, "prior_streak": 0},
                                       path=g["_SNAPSHOT_STATE_PATH_AT_IMPORT"])
        wrote = os.path.exists(g["_SNAPSHOT_STATE_PATH_AT_IMPORT"])
    finally:
        g["_SNAPSHOT_STATE_PATH_AT_IMPORT"] = real_import_path
    check("streak: the self-test may not write the import-time (production) streak path — refused even where it is writable",
          refused[0] is False and "refused" in refused[1] and not wrote)
    check("registry: the page goes out as [TG, <id>, CRITICAL_PERSISTENT, -] with the id literal equal to SNAPSHOT_ALERT_ID "
          "(what the registry's extractor reads); the clear as [TG, --clear, <id>, reason]",
          snapshot_argv() == [WRAPPER, SNAPSHOT_ALERT_ID, "CRITICAL_PERSISTENT", "-"]
          and snapshot_argv("r") == [WRAPPER, "--clear", SNAPSHOT_ALERT_ID, "r"] and TG == WRAPPER)

    # ── main(), end to end: shadow (the activation guard never pages), the real streak file in tmpd ──
    state_file = g["SNAPSHOT_STATE_PATH"]

    def fresh():
        if os.path.exists(state_file):
            os.remove(state_file)

    def run_day(day, miss_counts, mode="shadow", envelope=env_doc, snapshot=None, **kw):
        LAST_FIRE.clear(); LAST_CLEAR.clear(); LAST_RECORD.clear()
        if os.path.exists(g["CONFIG_STATE_PATH"]):
            os.remove(g["CONFIG_STATE_PATH"])
        if envelope is None:
            if os.path.exists(g["ENVELOPE_PATH"]):
                os.remove(g["ENVELOPE_PATH"])
        else:
            Path(g["ENVELOPE_PATH"]).write_text(json.dumps(envelope), encoding="utf-8")
        p = _probe(mode, day + "T00:00:00.000Z")
        if snapshot is not None:
            p["egress_snapshot"] = snapshot
        g["run_probe"] = lambda **_: dict(p)
        g["run_sql"] = _principal_fake(lambda _s: fixture, **{"principal": rows_ok, "miss": miss_counts, "subj": "30|40", **kw})
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            try:
                rc_ = main()
            except Exception as e:  # noqa: BLE001 — a run that raises is reported by the checks below, never a crash
                rc_ = "raised: %s" % e
        return rc_, buf.getvalue(), (LAST_RECORD[2] if LAST_RECORD else {})

    def last_snap() -> dict:
        return (LAST_RECORD[2] if LAST_RECORD else {}).get("snapshot_stale", {})

    fresh()
    rc1, out1, r1 = run_day("2026-12-11", "5|40")                    # 35 of 40 inside: 87.5 %
    check("snapshot day 1: 87.5 % matched (< 90 %) → CHATGPT_SNAPSHOT_VERDICT=FAIL, streak 1, NO page; the run is PASS, exit 0",
          rc1 == 0 and LAST_RECORD[:1] == ["PASS"] and out1.count("CHATGPT_SNAPSHOT_VERDICT=FAIL") == 1
          and SNAPSHOT_ALERT_ID not in LAST_FIRE and r1.get("snapshot_stale", {}).get("streak") == 1
          and r1.get("principal", {}).get("openai_egress_match_pct") == 87.5)
    rc2, out2, r2 = run_day("2026-12-12", "5|40")
    body = LAST_FIRE.get(SNAPSHOT_ALERT_ID, "")
    check("snapshot day 2: the 2nd consecutive run below the floor PAGES — the run is FAIL, exit 0, the record says paged",
          rc2 == 0 and LAST_RECORD[:1] == ["FAIL"] and bool(body) and r2.get("snapshot_stale", {}).get("paged") is True
          and r2.get("snapshot_stale", {}).get("streak") == 2 and out2.count("STEPUP_READOUT_VERDICT=FAIL") == 1
          and ALERT_ID not in LAST_FIRE)
    check("snapshot page: the rendered DETECTOR_ENVELOPE — the detector, the judged day, the measured match against the floor, "
          "the run count, the pinned snapshot",
          body.startswith("\U0001F6D1 %s\n" % SNAPSHOT_ALERT_ID) and "\nFAIL %s\n" % SNAPSHOT_DETECTOR in body
          and "window=2026-12-11T00:00:00Z..2026-12-12T00:00:00Z" in body and "\nmatch_pct=87.5\n" in body
          and "\noutside_snapshot=5\n" in body and "\nopenai_calls=40\n" in body and "\nfloor_pct=90\n" in body
          and "\nconsecutive_runs=2\n" in body and "\nsnapshot_created=2026-12-10T23:20:01.620165\n" in body)
    check("snapshot page: names its denominator and window, the refresh (re-fetch → commit R1.1), the ip fallback "
          "meanwhile, and a templated action of its own",
          "Denominator: the free metered /mcp calls of the openai client family" in body
          and "Refresh: re-fetch https://openai.com/chatgpt-connectors.json" in body and SNAPSHOT_FILE in body
          and "R1.1" in body and "keeps its ip bucket" in body
          and body.rstrip().endswith("\nAction: dispatch OPS-CHATGPT-SNAPSHOT-REFRESH-W{NEXT}")
          and "OPS-STEPUP-ACTIVATION" not in body)
    run_day("2026-12-12", "5|40")
    check("snapshot: a same-day re-run is idempotent — the streak stays 2, never 3",
          last_snap().get("streak") == 2)
    rc3, out3, r3 = run_day("2026-12-13", "0|40")
    check("snapshot recovery: 40 of 40 matched → PASS, streak 0, the alert cleared, nothing paged",
          rc3 == 0 and LAST_RECORD[:1] == ["PASS"] and out3.count("CHATGPT_SNAPSHOT_VERDICT=PASS") == 1
          and r3.get("snapshot_stale", {}).get("streak") == 0 and SNAPSHOT_ALERT_ID in LAST_CLEAR and SNAPSHOT_ALERT_ID not in LAST_FIRE)

    fresh()
    run_day("2026-12-11", "5|40")
    refreshed = {"prefixes": 401, "creationTime": "2026-12-12T08:00:00.000000"}
    rcr, _outr, rr = run_day("2026-12-12", "5|40", snapshot=refreshed)  # the day the refresh landed (after the run)
    straddle_quiet = (rcr == 0 and SNAPSHOT_ALERT_ID not in LAST_FIRE and rr.get("snapshot_stale", {}).get("streak") == 0
                      and rr.get("snapshot_stale", {}).get("snapshot") == refreshed["creationTime"])
    run_day("2026-12-13", "5|40", snapshot=refreshed)                 # the first whole day on the new snapshot
    whole_one = SNAPSHOT_ALERT_ID not in LAST_FIRE and last_snap().get("streak") == 1
    run_day("2026-12-14", "5|40", snapshot=refreshed)
    check("snapshot: a refresh is the change point — the run that first sees it records 0 (no page), the first whole "
          "day on the new snapshot is 1 (no page), the 2nd whole day below the floor pages",
          straddle_quiet and whole_one and SNAPSHOT_ALERT_ID in LAST_FIRE and last_snap().get("streak") == 2)

    # Review 4 F1: a refresh deployed BEFORE the 05:29Z run. The run that first sees it judges a day
    # recorded under the OLD snapshot, and the next run judges the day the refresh landed in.
    fresh()
    run_day("2026-12-10", "40|40")
    rcf, outf, rf = run_day("2026-12-11", "40|40", snapshot=refreshed)
    first_seen_zero = (rcf == 0 and SNAPSHOT_ALERT_ID not in LAST_FIRE and outf.count("CHATGPT_SNAPSHOT_VERDICT=FAIL") == 1
                       and rf.get("snapshot_stale", {}).get("streak") == 0)
    rcb, _outb, rb = run_day("2026-12-12", "7|40", snapshot=refreshed)
    check("snapshot: a refresh deployed BEFORE the run — the run that first sees it records 0 whatever its verdict, so the "
          "day judged partly against the old snapshot is never the 2nd of two (no page)",
          first_seen_zero and rcb == 0 and SNAPSHOT_ALERT_ID not in LAST_FIRE
          and rb.get("snapshot_stale", {}).get("streak") == 1)

    fresh()
    run_day("2026-12-11", "3|10")                                    # a thin day still FAILs: 7 of 10 inside
    thin_fail = last_snap().get("streak") == 1 and last_snap()["verdict"] == "FAIL"
    rce, oute, re_ = run_day("2026-12-12", "0|0")                     # nothing recorded (e.g. METER_PRINCIPAL=ip)
    held = (rce == 0 and LAST_RECORD[:1] == ["PASS"] and oute.count("CHATGPT_SNAPSHOT_VERDICT=INDETERMINATE") == 1
            and re_.get("snapshot_stale", {}).get("reason") == "empty_population" and re_.get("snapshot_stale", {}).get("streak") == 1
            and SNAPSHOT_ALERT_ID not in LAST_CLEAR)
    run_day("2026-12-13", "5|40")
    check("snapshot: a rate above tolerance FAILs at any volume; an empty day HOLDS the streak (the empty run stays PASS); "
          "FAIL, empty, FAIL pages",
          thin_fail and held and SNAPSHOT_ALERT_ID in LAST_FIRE and last_snap().get("streak") == 2)
    fresh()
    run_day("2026-12-11", "5|40")
    run_day("2026-12-12", "0|10")                                    # 10 of 10 inside, below the volume floor
    reset = (last_snap().get("reason") == "below_floor"
             and last_snap().get("streak") == 0 and SNAPSHOT_ALERT_ID in LAST_CLEAR)
    run_day("2026-12-13", "5|40")
    check("snapshot: a thin day measured at or above the floor (below_floor) RESETS the streak — FAIL, thin-but-matched, "
          "FAIL does not page", reset and SNAPSHOT_ALERT_ID not in LAST_FIRE and last_snap().get("streak") == 1)

    # ── the judgment that could not be made is never a quiet PASS; the activation record never moves ──
    fresh()
    _rc, _o, normal = run_day("2026-12-12", "0|40")
    fresh()
    rcu, outu, ru = run_day("2026-12-12", "0|40", subj=RuntimeError("psql exit 1: column does not exist"))
    check("snapshot: with the principal record unavailable the judgment cannot be made — CHATGPT_SNAPSHOT_VERDICT and the "
          "run are INDETERMINATE (exit 3), and every activation field of the record is what it would have been",
          rcu == 3 and LAST_RECORD[:1] == ["INDETERMINATE"] and outu.count("CHATGPT_SNAPSHOT_VERDICT=INDETERMINATE") == 1
          and ru.get("principal", {}).get("state") == "unavailable"
          and ru.get("snapshot_stale", {}).get("reason") == "principal_unavailable" and not LAST_FIRE
          and {k: v for k, v in ru.items() if k not in ("principal", "snapshot_stale")}
          == {k: v for k, v in normal.items() if k not in ("principal", "snapshot_stale")})
    Path(state_file).write_text("{not json", encoding="utf-8")
    rcr, _o, rr = run_day("2026-12-12", "0|40")
    check("snapshot: an unreadable streak state restarts at 0 and the run is INDETERMINATE (a lost streak is a judgment not "
          "made); the state is rewritten whole",
          rcr == 3 and LAST_RECORD[:1] == ["INDETERMINATE"] and "unreadable" in rr.get("snapshot_stale", {}).get("detail", "")
          and (load_snapshot_state()[0] or {}).get("streak") == 0)
    ahead_state = {"judged_day": "2026-12-20", "streak": 1, "prior_streak": 0, "verdict": "FAIL", "reason": "rate_above_tolerance"}
    Path(state_file).write_text(json.dumps(ahead_state), encoding="utf-8")
    rca, _o, ra = run_day("2026-12-12", "5|40")
    check("snapshot: a streak state that has judged a LATER day is INDETERMINATE, left untouched, and pages nothing",
          rca == 3 and ra.get("snapshot_stale", {}).get("reason") == "state_ahead" and not LAST_FIRE
          and json.loads(Path(state_file).read_text(encoding="utf-8")) == ahead_state)
    g["SNAPSHOT_STATE_PATH"] = os.path.join(tmpd, "no-such-dir", "snapshot-streak.json")
    try:
        rcw, _o, rw = run_day("2026-12-12", "0|40")
    finally:
        g["SNAPSHOT_STATE_PATH"] = state_file
    check("snapshot: a streak that cannot be written is INDETERMINATE — never a quiet PASS",
          rcw == 3 and LAST_RECORD[:1] == ["INDETERMINATE"] and "not written" in rw.get("snapshot_stale", {}).get("detail", ""))
    fresh()
    prose = {"prefixes": 400, "creationTime": "one two three four five six seven eight"}
    run_day("2026-12-11", "5|40", snapshot=prose)
    rcp, _o, rp = run_day("2026-12-12", "5|40", snapshot=prose)
    check("snapshot: an envelope the DETECTOR_ENVELOPE contract refuses never pages — INDETERMINATE, exit 3, envelope_refused",
          rcp == 3 and not LAST_FIRE and rp.get("snapshot_stale", {}).get("reason") == "envelope_refused"
          and rp.get("snapshot_stale", {}).get("detail", "").startswith("DETECTOR_ENVELOPE refused a self-built envelope"))
    fresh()
    run_day("2026-12-11", "5|40", mode="live", envelope=None)
    rcl, outl, _r = run_day("2026-12-12", "5|40", mode="live", envelope=None)
    check("verdict precedence: in live with an undecidable activation guard, the snapshot page still fires and the run is "
          "FAIL (a page was handed over), exit 0 — not INDETERMINATE",
          rcl == 0 and LAST_RECORD[:1] == ["FAIL"] and SNAPSHOT_ALERT_ID in LAST_FIRE and ALERT_ID not in LAST_FIRE
          and "activation guard cannot decide" in outl)
    LAST_FIRE.clear(); LAST_RECORD.clear()
    g["run_probe"] = lambda **_: (_ for _ in ()).throw(RuntimeError("docker exec failed"))
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        rcn = main()
    check("token: CHATGPT_SNAPSHOT_VERDICT prints exactly once on every run, the unreadable probe included",
          rcn == 3 and buf.getvalue().count("CHATGPT_SNAPSHOT_VERDICT=") == 1
          and "CHATGPT_SNAPSHOT_VERDICT=INDETERMINATE" in buf.getvalue())
    fresh()


def _selftest_client(check, g: dict, tmpd: str, env_doc: dict, fixture: str) -> None:
    """GROWTH-METER-CLIENT-ALERT-W1 — the platform client record (R1), page (R2), three states (R3), and
    the record's byte budget (R4)."""
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import canary_result_log
    import contextlib
    import io

    # ── the ONE predicate: a raw, case-sensitive prefix test ──
    check("predicate: openai-mcp/ is expected — ChatGPT's connector and Codex, as they send it",
          expected_client("openai-mcp/1.0.0") and expected_client("openai-mcp/1.0.0 (Codex)"))
    check("predicate: a client string that merely CONTAINS openai is not — openai-python, an openai-mcp lookalike "
          "without its slash, a leading space, a different case",
          not expected_client("openai-python/1.52.0") and not expected_client("my-openai-action/2.0")
          and not expected_client("openai-mcp-proxy/1.0") and not expected_client("openai-mcp")
          and not expected_client(" openai-mcp/1.0.0") and not expected_client("OpenAI-MCP/1.0.0"))
    check("predicate: ChatGPT's own browsing agent, an empty string and NO stored string are not",
          not expected_client("ChatGPT-User/1.0") and not expected_client("") and not expected_client(None))

    # ── the label: cut to 40, then reduced to [A-Za-z0-9 ./()_-] ──
    hostile = "Evil|Agent\n<x>;oai-subject-v1:0123456789abcdef'\"%" + "z" * 30
    lab = client_label(hostile)
    check("label: cut to 40 characters first, then reduced — no |, newline, quote, angle bracket or colon survives",
          lab == "EvilAgentxoai-subject-v10123456789" and len(lab) <= 40
          and re.fullmatch(r"[A-Za-z0-9 ./()_-]+", lab) is not None)
    check("label: our own words when nothing is left — no stored string, nothing printable",
          client_label(None) == "(no client string)" and client_label("|||\n\t<>") == "(unprintable)"
          and client_label("ChatGPT-User/1.0") == "ChatGPT-User/1.0")

    # ── the read: one snapshot, platform rows of the judged day, client strings and counts only ──
    probe = _probe("shadow", "2026-12-19T00:00:00.000Z")
    window = day_window_sql(probe)
    sql = client_sql(window)
    lines = sql.splitlines()
    check("client sql: ONE read-only snapshot over principal_kind = 'platform' and the judged day — calls per client "
          "string (hex), then the total as the closing row",
          lines[0] == "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;" and lines[-1] == "COMMIT;"
          and sql.index("'pcli'") < sql.index("'pctot'") and sql.count("principal_kind = 'platform' AND %s" % window) == 2
          and "encode(convert_to(left(user_agent, %d), 'UTF8'), 'hex')" % CLIENT_GROUP_CHARS in sql
          and window == "\"timestamp\" >= '2026-12-18T00:00:00Z' AND \"timestamp\" < '2026-12-19T00:00:00Z'")
    check("client sql: never a subject, session, address or hash — and no tier or tool filter (every platform row)",
          not any(c in sql for c in ("principal_hash", "platform_session_hash", "ip_hash", "client_country",
                                     "session_id", "license_tier", "tool_name", "subject_present")))
    pairs = [("openai-mcp/1.0.0", 12), (None, 2), ("ChatGPT-User/1.0", 1), ("", 1), ("é|x", 1)]
    groups, total = parse_client_rows(_client_rows(pairs) + "\nBEGIN\nCOMMIT")
    check("client rows: hex round-trips a caller's bytes (| and non-ASCII included), null is no string, other lines are "
          "ignored, the total is read",
          sorted(groups, key=lambda kv: str(kv[0])) == sorted(pairs, key=lambda kv: str(kv[0])) and total == 17)

    def raises(text) -> bool:
        try:
            parse_client_rows(text)
        except ValueError:
            return True
        return False
    check("client rows: no closing total, two totals, a row after the total, a 4-field row, a non-hex string, a "
          "non-count → refused (ValueError), never zeros",
          raises("pcli|6f70|3||") and raises("pctot|1|||\npctot|1|||") and raises("pctot|1|||\npcli|6f70|1||")
          and raises("pcli|6f70|3|\npctot|3|||") and raises("pcli|zz|3||\npctot|3|||")
          and raises("pcli|6f7|3||\npctot|3|||") and raises("pcli|6f70|-3||\npctot|3|||") and raises("pctot|x|||")
          and raises(""))
    t = tally_clients([("openai-mcp/1.0.0", 30), ("a", 1), ("b", 4), ("c", 2), ("d", 2), ("e|", 1), (None, 3)])
    check("tally: every call counted once, unexpected by the predicate, labels summed (e| is e), the top 3 by calls "
          "(ties by label), the distinct count kept",
          t == {"platform_rows": 43, "platform_unexpected": 13, "unexpected_clients": 6,
                "clients": {"b": 4, "(no client string)": 3, "c": 2}})
    check("registry: the page goes out as [TG, <id>, CRITICAL_PERSISTENT, -] with the id literal equal to CLIENT_ALERT_ID; "
          "the clear as [TG, --clear, <id>, reason]",
          client_argv() == [WRAPPER, CLIENT_ALERT_ID, "CRITICAL_PERSISTENT", "-"]
          and client_argv("r") == [WRAPPER, "--clear", CLIENT_ALERT_ID, "r"])

    # ── main(), end to end: shadow, the principal leg quiet, the client leg answered from `pairs` ──
    def run_client(answer, mode="shadow", miss="0|40"):
        LAST_FIRE.clear(); LAST_CLEAR.clear(); LAST_RECORD.clear()
        for path in (g["CONFIG_STATE_PATH"], g["SNAPSHOT_STATE_PATH"]):
            if os.path.exists(path):
                os.remove(path)
        Path(g["ENVELOPE_PATH"]).write_text(json.dumps(env_doc), encoding="utf-8")
        p = _probe(mode, "2026-12-19T00:00:00.000Z")
        g["run_probe"] = lambda **_: dict(p)
        g["run_sql"] = _principal_fake(lambda _s: fixture, principal="psubj|0|0||\npend|1|||", miss=miss, subj="0|40",
                                       client=answer if isinstance(answer, (str, Exception)) else _client_rows(answer))
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            try:
                rc_ = main()
            except Exception as e:  # noqa: BLE001
                rc_ = "raised: %s" % e
        out_ = buf.getvalue()
        return rc_, out_, (LAST_RECORD[2] if LAST_RECORD else {}).get("platform_client", {})

    def token(out_, value) -> bool:
        return out_.count("CHATGPT_PLATFORM_CLIENT_VERDICT=") == 1 and "CHATGPT_PLATFORM_CLIENT_VERDICT=%s\n" % value in out_

    rc, out, rec = run_client([("openai-mcp/1.0.0", 12), ("openai-mcp/1.0.0 (Codex)", 2)])
    check("R4 openai-mcp/ rows only: no page — PASS, the counts recorded (14, 0), the alert cleared, the run PASS exit 0",
          rc == 0 and LAST_RECORD[:1] == ["PASS"] and token(out, "PASS") and CLIENT_ALERT_ID not in LAST_FIRE
          and CLIENT_ALERT_ID in LAST_CLEAR and rec.get("platform_rows") == 14 and rec.get("platform_unexpected") == 0
          and rec.get("verdict") == "PASS" and rec.get("clients") == {}
          and "platform_rows=14 platform_unexpected=0" in out)
    rc, out, rec = run_client([("openai-mcp/1.0.0", 5), ("ChatGPT-User/1.0", 1)])
    body = LAST_FIRE.get(CLIENT_ALERT_ID, "")
    check("R4 one ChatGPT-User/1.0 platform row: PAGE — token FAIL, the run FAIL exit 0, the record says paged (6, 1)",
          rc == 0 and LAST_RECORD[:1] == ["FAIL"] and token(out, "FAIL") and bool(body) and CLIENT_ALERT_ID not in LAST_CLEAR
          and rec.get("paged") is True and rec.get("platform_rows") == 6 and rec.get("platform_unexpected") == 1
          and rec.get("clients") == {"ChatGPT-User/1.0": 1} and "STEPUP_READOUT_VERDICT=FAIL" in out)
    check("page body: the rendered DETECTOR_ENVELOPE (detector, judged day, counts), then the client string, the denominator",
          body.startswith("\U0001F6D1 %s\n" % CLIENT_ALERT_ID) and "\nFAIL %s\n" % CLIENT_DETECTOR in body
          and "window=2026-12-18T00:00:00Z..2026-12-19T00:00:00Z" in body and "\nplatform_rows=6\n" in body
          and "\nplatform_unexpected=1\n" in body and "\npage_at=1\n" in body and "\nexpected_prefix=openai-mcp/\n" in body
          and "\n  client=ChatGPT-User/1.0 calls=1\n" in body and "Denominator: every request_log row" in body)
    check("page body: the lever — METER_PRINCIPAL=observe in the deploy dir's .env, docker compose up -d mcp-server "
          "(never restart), read back [meter-principal] mode= — and a templated action of its own",
          "set METER_PRINCIPAL=observe in /opt/crypto-quant-signal-mcp/.env" in body
          and "docker compose up -d mcp-server in /opt/crypto-quant-signal-mcp (never restart" in body
          and "read back [meter-principal] mode=observe in docker logs %s" % APP_CONTAINER in body
          and body.rstrip().endswith("\nAction: dispatch OPS-CHATGPT-PLATFORM-NARROW-W{NEXT}")
          and "OPS-CHATGPT-SNAPSHOT-REFRESH" not in body and "OPS-STEPUP-ACTIVATION" not in body)
    rc, out, rec = run_client([("openai-mcp/1.0.0 (Codex)", 3)])
    check("R4 a Codex row: no page — PASS, cleared", rc == 0 and LAST_RECORD[:1] == ["PASS"] and token(out, "PASS")
          and CLIENT_ALERT_ID not in LAST_FIRE and rec.get("platform_unexpected") == 0 and rec.get("platform_rows") == 3)
    rc, out, rec = run_client([("openai-mcp/1.0.0", 9), ("openai-python/1.52.0", 2)])
    check("a client string that merely CONTAINS openai pages — the prefix is the test, never a substring",
          rc == 0 and LAST_RECORD[:1] == ["FAIL"] and CLIENT_ALERT_ID in LAST_FIRE
          and rec.get("clients") == {"openai-python/1.52.0": 2})
    rc, out, rec = run_client(_CLIENT_QUIET)
    check("R3 a day with no platform row: PASS with its zero recorded (0, 0), cleared, no page",
          rc == 0 and LAST_RECORD[:1] == ["PASS"] and token(out, "PASS") and CLIENT_ALERT_ID not in LAST_FIRE
          and CLIENT_ALERT_ID in LAST_CLEAR and rec.get("platform_rows") == 0 and rec.get("platform_unexpected") == 0
          and rec.get("reason") == "no_platform_rows")
    rc, out, rec = run_client(RuntimeError("psql exit 2: connection lost"))
    check("R4 the read fails: INDETERMINATE — its own token, the run exit 3, no page, no clear, null counts (never zeros)",
          rc == 3 and LAST_RECORD[:1] == ["INDETERMINATE"] and token(out, "INDETERMINATE")
          and CLIENT_ALERT_ID not in LAST_FIRE and CLIENT_ALERT_ID not in LAST_CLEAR
          and rec.get("platform_rows") is None and rec.get("platform_unexpected") is None
          and rec.get("reason") == "unreadable" and "connection lost" in rec.get("detail", ""))
    rc, out, rec = run_client("pcli|%s|3||" % "ChatGPT-User/1.0".encode().hex())
    check("R3 a read with no closing total: INDETERMINATE, no page — a row the day may hold is never judged half-read",
          rc == 3 and token(out, "INDETERMINATE") and CLIENT_ALERT_ID not in LAST_FIRE and rec.get("platform_rows") is None)
    rc, out, rec = run_client(_client_rows([("ChatGPT-User/1.0", 1)], total=5))
    check("R3 client rows that do not add up to the total: INDETERMINATE (instrument_defect), no page",
          rc == 3 and token(out, "INDETERMINATE") and CLIENT_ALERT_ID not in LAST_FIRE
          and rec.get("reason") == "instrument_defect" and rec.get("platform_unexpected") is None)
    rc, out, rec = run_client([("a b c d e f g h i j k", 1)])
    check("a client string of many words still pages — no caller-written string rides in the envelope's evidence",
          rc == 0 and LAST_RECORD[:1] == ["FAIL"] and CLIENT_ALERT_ID in LAST_FIRE)
    for mode in ("off", "live"):
        rc, out, rec = run_client([("ChatGPT-User/1.0", 1)], mode=mode)
        check("the client page fires in STEPUP_MODE=%s too — it judges the meter's input, not the step-up" % mode,
              LAST_RECORD[:1] == ["FAIL"] and CLIENT_ALERT_ID in LAST_FIRE and ALERT_ID not in LAST_FIRE)
    real_mod = g["envelope_module"]
    g["envelope_module"] = lambda: (_ for _ in ()).throw(ImportError("no detector_envelope here"))
    try:
        rc, out, rec = run_client([("ChatGPT-User/1.0", 1)])
    finally:
        g["envelope_module"] = real_mod
    check("an envelope the contract cannot forward never pages — INDETERMINATE, exit 3, envelope_refused",
          rc == 3 and token(out, "INDETERMINATE") and CLIENT_ALERT_ID not in LAST_FIRE
          and rec.get("reason") == "envelope_refused")
    noisy = [(hostile, 7), ("ChatGPT-User/1.0", 6), ("b" * 90, 5), ("python-httpx/0.27", 4), (None, 3),
             ("openai-mcp/1.0.0", 40)]
    rc, out, rec = run_client(noisy)
    body = LAST_FIRE.get(CLIENT_ALERT_ID, "")
    shown = [ln[len("  client="):].rsplit(" calls=", 1)[0] for ln in body.splitlines() if ln.startswith("  client=")]
    line = canary_result_log.build_record(CANARY, LAST_RECORD[0] if LAST_RECORD else "-", 0,
                                          LAST_RECORD[2] if LAST_RECORD else {}).encode("utf-8")
    check("body: at most 3 client strings, each <= 40 characters of [A-Za-z0-9 ./()_-], by calls; never a | or a "
          "subject-shaped hash from the caller's string kept whole",
          shown == [client_label(hostile), "ChatGPT-User/1.0", "b" * 40] and rec.get("unexpected_clients") == 5
          and rec.get("platform_unexpected") == 25 and all(re.fullmatch(r"[A-Za-z0-9 ./()_-]{1,40}", s) for s in shown)
          and "oai-subject-v1:" not in body and "|" not in body)
    check("R4 the record stays under its byte budget with the page's record in it (%d B <= %d B)"
          % (len(line), canary_result_log.MAX_LINE_BYTES),
          bool(LAST_RECORD) and len(line) <= canary_result_log.MAX_LINE_BYTES)
    real_budget = g["RECORD_BUDGET_BYTES"]
    g["RECORD_BUDGET_BYTES"] = 64  # forces both ladders whole on a normal run
    try:
        rc, out, rec = run_client([("ChatGPT-User/1.0", 1)])
    finally:
        g["RECORD_BUDGET_BYTES"] = real_budget
    check("the ladder trims the RECORD only: with the client strings dropped from the record, the page body and the "
          "PLATFORM_CLIENT log line still carry them, and the record keeps its verdict and counts",
          LAST_RECORD[:1] == ["FAIL"] and "clients" not in rec and "detail" not in rec
          and rec.get("trimmed") == ", ".join(lab for lab, _s in RECORD_YIELD) and rec.get("platform_unexpected") == 1
          and "\n  client=ChatGPT-User/1.0 calls=1\n" in LAST_FIRE.get(CLIENT_ALERT_ID, "")
          and 'clients={"ChatGPT-User/1.0":1}' in out)
    rc, out, rec = run_client([("ChatGPT-User/1.0", 1)], miss="40|40")
    check("a snapshot FAIL in the same run (streak 1, no page yet) does not mask the client page — the run is FAIL",
          rc == 0 and LAST_RECORD[:1] == ["FAIL"] and CLIENT_ALERT_ID in LAST_FIRE)
    LAST_FIRE.clear(); LAST_RECORD.clear()
    g["run_probe"] = lambda **_: (_ for _ in ()).throw(RuntimeError("docker exec failed"))
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        rcn = main()
    check("R4 the app probe fails: CHATGPT_PLATFORM_CLIENT_VERDICT=INDETERMINATE exactly once, exit 3, no page, and the "
          "record still carries platform_client with null counts",
          rcn == 3 and token(buf.getvalue(), "INDETERMINATE") and not LAST_FIRE
          and LAST_RECORD[2].get("platform_client") == client_not_judged("probe_unavailable"))


def self_test() -> int:
    os.environ["STEPUP_READOUT_SELFTEST"] = "1"
    fails = []
    ran = 0

    def check(name, fn):
        nonlocal ran
        ran += 1
        try:
            ok = bool(fn() if callable(fn) else fn)
        except Exception as e:  # noqa: BLE001 — an assertion that raises is reported, not crashed
            ok = False
            name = "%s (raised %s)" % (name, e)
        print("  %s %s" % ("PASS" if ok else "FAIL", name))
        if not ok:
            fails.append(name)

    fixture = "\n".join([
        "calls_1d|other|python-requests|300|4",
        "calls_1d|other|node|120|30",
        "calls_1d|anthropic|claude|5|1",
        "anthropic_30d|64|1||",
        "chat_30d|2|1|2|",                  # one caller in both predicates: total 2, never 2 + 1
        "stepup_1d|stepup_would_gate|node|other|3",
        "qhb_1d|other|1200|3|",
        "act|python-requests|900|1500|5",   # volume: −40 % — REPORTED, never paged
        "act|node|700|800|90",
        "actd|node|2026-10-06|1|", "actd|node|2026-10-06|2|",          # same family + day sums
        "actd|node|not-a-day|9|",                                       # unparseable day → ignored
        "garbage line",
        "unknown_label|1|2|3|4",
    ])
    rows = parse_rows(fixture)
    check("parse: every labelled row lands in its bucket",
          len(rows["calls_1d"]) == 3 and rows["anthropic_30d"] == {"calls": 64, "buckets": 1}
          and rows["chat_30d"] == {"anthropic": 2, "openai": 1, "total": 2}
          and len(rows["stepup_1d"]) == 1 and len(rows["qhb_1d"]) == 1 and len(rows["act"]) == 2
          and len(rows["actd"]) == 2)
    check("parse: the daily series sums one family's rows per UTC day",
          daily_by_family(rows["actd"]) == {"node": {date(2026, 10, 6): 3}})

    # ── the window primitives ──
    flip = parse_ts(_FLIP)
    p0 = first_midnight_at_or_after(flip)
    check("time: P0 is the first UTC midnight AFTER an intra-day flip", iso(p0) == "2026-10-13T00:00:00Z")
    check("time: a flip exactly at midnight is its own P0",
          first_midnight_at_or_after(parse_ts("2026-10-12T00:00:00Z")) == parse_ts("2026-10-12T00:00:00Z"))
    check("time: parse_ts is strict — a bare date and a naive instant are refused",
          parse_ts("2026-10-12") is None and parse_ts("2026-10-12T11:24:01") is None
          and parse_ts("2026-10-12T13:24:01+02:00") == flip)
    d = lambda s: parse_ts(s + "T00:00:00Z")  # noqa: E731
    check("phase: a window starting at the flip day's next midnight is post",
          window_phase(d("2026-10-13"), d("2026-10-20"), flip) == "post")
    check("phase: a window ending at or before the flip instant is pre",
          window_phase(d("2026-10-05"), d("2026-10-12"), flip) == "pre"
          and window_phase(d("2026-10-05"), flip, flip) == "pre")
    check("phase: the alert's week [10-06, 10-13) straddles the flip",
          window_phase(d("2026-10-06"), d("2026-10-13"), flip) == "straddles")
    check("phase: a window starting exactly at the change instant is post", window_phase(flip, d("2026-10-20"), flip) == "post")

    # ── the envelope, as frozen on 2026-10-12, and its re-derivation from the daily series ──
    env_fams = compute_envelope({
        "node": [15, 35, 26, 10, 23, 33, 61],               # measured pre-flip shape, 2026-10-12
        "python-requests": [1, 2, 8, 4, 0, 0, 0],
        "silent": [0, 0, 0, 0, 0, 0, 0],
    })
    check("envelope: node's largest pre-flip weekly drop is 57.1 %", env_fams["node"]["envelope_pct"] == 57.1)
    check("envelope: weeks with no prior activations are UNDEFINED drops, never zeros",
          env_fams["python-requests"]["drops_pct"][3:] == [None, None, None]
          and env_fams["python-requests"]["envelope_pct"] == 75.0)
    check("envelope: a family that never activated has NO envelope (undefined, not 0 %)",
          env_fams["silent"]["envelope_pct"] is None)
    r0 = parse_ts(_R0)
    one_day_per_week = {"node": {(r0.date() - (7 * j + 1) * DAY): n for j, n in enumerate([15, 35, 26, 10, 23, 33, 61])}}
    check("envelope: weekly counts are a projection of the ONE daily series (A_j = days in [R0-7(j+1), R0-7j))",
          weekly_from_daily(one_day_per_week, r0, 7) == {"node": [15, 35, 26, 10, 23, 33, 61]})
    env_doc = {"flipped_at": _FLIP, "reference_day": _R0, "computed_at": "2026-10-12T11:24:44Z", "families": env_fams}

    # ── the ladder (unchanged) ──
    check("judge: prior exactly 5 is enough (5 → 1, −80 % > 50 %)", judge_week(5, 1, 50.0)[0] == "breach")
    check("judge: prior 4 is not (4 → 0)", judge_week(4, 0, 50.0)[0] == "below_floor")
    check("judge: a drop EQUAL to the envelope is within it — the ruling says LARGER", judge_week(10, 5, 50.0)[0] == "within_envelope")
    check("judge: the 30 % boundary is inclusive (and 30 > a 25 % envelope)", judge_week(10, 7, 25.0)[0] == "breach")
    check("judge: no envelope row is no_envelope — UNDEFINED, never a page", judge_week(9, 1, None)[0] == "no_envelope")
    check("judge: growth is ok", judge_week(6, 12, 10.0)[0] == "ok")

    def world(node_from: str, node_counts: list, extra=None) -> dict:
        spec = {"node": _days("2026-09-29", _NODE_PREV + _NODE_ALERT)}
        spec["node"].update(_days(node_from, node_counts))
        for fam, days in (extra or {}).items():
            spec.setdefault(fam, {}).update(days)
        return daily_by_family(parse_rows(_actd(spec))["actd"])

    # T1 — today's page, reproduced in both directions.
    ref1 = parse_ts("2026-10-13T00:00:00.000Z")
    leg1, rows1 = evaluate_weekly_leg(world("2026-10-13", []), env_doc, ref1, flip, r0)
    node1 = next(j for j in rows1 if j["family"] == "node")
    check("T1: the 2026-10-13 run is not_due — 0 whole post-flip days, the judged week straddles",
          leg1["state"] == "not_due" and leg1["post_days"] == 0 and leg1["phase"] == "straddles" and node1["state"] == "not_due")
    check("T1: the record still shows what moved — node 15 (frozen week 0) → 13 on the REF-anchored week",
          node1["prev_w"] == 15 and node1["cur_w"] == 13 and node1["daily"] == "1,0,2,2,3,4,1")
    check("T1: the SAME inputs through the pre-fix rule page (36 → 13 = −63.9 % > 57.1 %) — the reproduction is proven",
          judge_week(36, 13, 57.1) == ("breach", 63.9))
    check("T1: due_run is the UTC day of the first post-flip week's run", leg1.get("due_run") == "2026-10-20")

    # T2 — REF 2026-10-20: the first judged week; its prior straddles, so the envelope's week 0 stands in.
    ref2 = parse_ts("2026-10-20T00:00:00.000Z")
    leg2, rows2 = evaluate_weekly_leg(world("2026-10-13", [1, 0, 0, 1, 0, 2, 0]), env_doc, ref2, flip, r0)
    node2 = next(j for j in rows2 if j["family"] == "node")
    check("T2: the week [10-13, 10-20) is judged — post by construction, 7 post-flip days",
          leg2["state"] == "judged" and leg2["phase"] == "post" and leg2["post_days"] == 7 and "due_run" not in leg2)
    check("T2: the prior is the frozen pre-flip week [10-05, 10-12) — envelope_week0 (15), phase pre",
          lambda: leg2["prior_phase"] == "pre" and leg2["prior_source"] == "envelope_week0" and node2["prev_w"] == 15
          and (leg2["prior_from"], leg2["prior_to"]) == ("2026-10-05T00:00:00Z", "2026-10-12T00:00:00Z"))
    check("T2: 15 → 4 = −73.3 % > 57.1 % is a breach", node2["cur_w"] == 4 and node2["drop_pct"] == 73.3 and node2["state"] == "breach")

    # T3 — same week, a fall inside the guard.
    _l3, rows3 = evaluate_weekly_leg(world("2026-10-13", [2, 2, 2, 2, 2, 1, 1]), env_doc, ref2, flip, r0)
    node3 = next(j for j in rows3 if j["family"] == "node")
    check("T3: 15 → 12 = −20 % is ok", node3["cur_w"] == 12 and node3["drop_pct"] == 20.0 and node3["state"] == "ok")

    # T4 — REF 2026-10-27: the week before cur is post-flip, and it is still NOT the prior (W2).
    ref4 = parse_ts("2026-10-27T00:00:00.000Z")
    leg4, rows4 = evaluate_weekly_leg(world("2026-10-13", [2, 1, 2, 1, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1]), env_doc, ref4, flip, r0)
    node4 = next(j for j in rows4 if j["family"] == "node")
    check("T4 (W2): a post-flip week is never the prior — the frozen pre-flip week 0 is, in every judged week",
          lambda: leg4["prior_phase"] == "pre" and leg4["prior_source"] == "envelope_week0" and node4["prev_w"] == 15
          and node4["cur_w"] == 7 and leg4["state"] == "judged" and "measured" not in json.dumps(leg4))

    # W2 — the 2026-11-30 page's SHAPE, reproduced in BOTH directions: a high post-flip week then a
    # low one, both arms under one treatment. A fixture series — the measured counts stay in the vault.
    w2 = world("2026-11-16", [9, 4, 4, 5, 10, 3, 0, 1, 0, 0, 0, 6, 1, 2])
    ref30 = parse_ts("2026-11-30T00:00:00.000Z")
    check("W2: the SAME inputs through the pre-fix rule (a post-flip prior, 35 → 10) page — −71.4 % > 57.1 %",
          judge_week(window_total(w2["node"], ref30 - 14 * DAY, ref30 - 7 * DAY),
                     window_total(w2["node"], ref30 - 7 * DAY, ref30), 57.1) == ("breach", 71.4))
    leg30, rows30 = evaluate_weekly_leg(w2, env_doc, ref30, flip, r0)
    node30 = next(j for j in rows30 if j["family"] == "node")
    check("W2: under the fix the 2026-11-30 run is retired — 48 post-flip days, past the 28-day horizon, no breach",
          lambda: leg30["state"] == "retired" and leg30["post_days"] == 48 and node30["state"] == "retired"
          and leg30.get("retired_from") == "2026-11-11" and "due_run" not in leg30)
    check("W2: and its contrast is the frozen week — 15 → 10 = −33.3 %, which is inside the 57.1 % envelope anyway",
          lambda: node30["prev_w"] == 15 and node30["cur_w"] == 10 and node30["drop_pct"] == 33.3
          and judge_week(15, 10, 57.1)[0] == "within_envelope")
    h28, _r = evaluate_weekly_leg(w2, env_doc, p0 + 28 * DAY, flip, r0)
    h29, _r = evaluate_weekly_leg(w2, env_doc, p0 + 29 * DAY, flip, r0)
    check("W2: the horizon is inclusive — L = 28 is judged, L = 29 is retired",
          lambda: (h28["state"], h28["post_days"], h29["state"], h29["post_days"]) == ("judged", 28, "retired", 29))
    t2r = world("2026-10-13", [1, 0, 0, 1, 0, 2, 0])
    _l, rows_ret = evaluate_weekly_leg(t2r, env_doc, p0 + 29 * DAY, flip, r0)
    check("W2: a retired week counts no breach even when its numbers would",
          all(j["state"] == "retired" for j in rows_ret))

    # The early leg — pooled, post-flip days 2..6, against the worst pre-flip run of the same length.
    def early_world(pre_daily: list, post_daily: list) -> dict:
        pre = _days("2026-08-31", pre_daily)           # [R0 - 42 d, R0) = 2026-08-31 … 10-11
        post = _days("2026-10-13", post_daily)
        return daily_by_family(parse_rows(_actd({"node": {**pre}, "other": post}))["actd"])

    flat3 = [3] * 42
    e5 = evaluate_early_leg(early_world(flat3, [1, 1]), parse_ts("2026-10-15T00:00:00.000Z"), flip, r0)
    check("T5: L = 2, pooled post 2 against pre_min 6 → early_collapse",
          e5["state"] == "early_collapse" and e5["post"] == 2 and e5["pre_min"] == 6 and e5["post_days"] == 2
          and e5["daily"] == "1,1" and e5["phase"] == "post")
    e6 = evaluate_early_leg(early_world(flat3, [2, 1]), parse_ts("2026-10-15T00:00:00.000Z"), flip, r0)
    check("T6: post 3 against pre_min 6 is not a collapse (exactly half is not below half)",
          e6["state"] == "ok" and e6["post"] == 3 and e6["pre_min"] == 6)
    dip = [3] * 42
    dip[20] = 0
    e7 = evaluate_early_leg(early_world(dip, [0, 0]), parse_ts("2026-10-15T00:00:00.000Z"), flip, r0)
    check("T7: a worst pre-flip run of 3 is under the floor — below_floor, never a page, even at post 0",
          e7["state"] == "below_floor" and e7["pre_min"] == 3 and e7["post"] == 0)
    e8 = evaluate_early_leg(early_world(flat3, [0]), parse_ts("2026-10-14T00:00:00.000Z"), flip, r0)
    check("T8: L = 1 is not_due, and still carries post and pre_min",
          e8["state"] == "not_due" and e8["post_days"] == 1 and e8["post"] == 0 and e8["pre_min"] == 3
          and e8.get("due_run") == "2026-10-15")
    e0 = evaluate_early_leg(early_world(flat3, []), ref1, flip, r0)
    check("early: L = 0 (the first run after the flip) is not_due with an empty window",
          e0["state"] == "not_due" and e0["post_days"] == 0 and e0["post"] == 0 and e0["pre_min"] is None and e0["daily"] == "")
    e9 = evaluate_early_leg(early_world(flat3, [0] * 7), ref2, flip, r0)
    check("early: L = 7 is retired — the weekly leg owns it", e9["state"] == "retired")
    check("early: the measured 2026-10-12 population gives pre_min 0 / 3 / 8 at L = 2 / 3 / 4",
          [evaluate_early_leg(early_world([5, 7, 4, 7, 7, 0, 6, 8, 5, 2, 10, 3, 0, 0, 8, 2, 4, 2, 0, 6, 2, 5, 9, 7, 2, 4, 8,
                                           6, 6, 1, 7, 12, 7, 3, 10, 3, 2, 1, 4, 3, 5, 4], [9] * L),
                              parse_ts(iso(p0 + L * DAY)), flip, r0)["pre_min"] for L in (2, 3, 4)] == [0, 3, 8])

    # T9 / T10 — the guard refuses to decide on a changed instrument or a missing change instant.
    check("T9: an ip-hash version that differs from the envelope's (absent ⇒ v2) is undecidable",
          change_point(env_doc, "v3")[0] is None and "re-freeze at the rotation" in change_point(env_doc, "v3")[1]
          and change_point(env_doc, "v2")[0] is not None
          and change_point({**env_doc, "ip_hash_version": "v3"}, "v3")[0] is not None)
    check("T9: the probe filters on the DEPLOYED version tag, never a literal",
          "LIKE ' + q(VER + ':%')" in PROBE_JS and "LIKE 'v2:%'" not in PROBE_JS and "IP_HASH_VERSION } = require" in PROBE_JS)
    no_flip = {k: v for k, v in env_doc.items() if k != "flipped_at"}
    check("T10: an envelope without flipped_at is undecidable", change_point(no_flip, "v2")[0] is None)

    # ── metrics + body ──
    volume = evaluate_volume(rows["act"])
    probe = _probe("shadow", "2026-10-13T00:00:00.000Z")
    early1 = evaluate_early_leg(world("2026-10-13", []), ref1, flip, r0)
    metrics = build_metrics(probe, rows, rows1, volume, env_doc, None, leg1, early1)
    check("metrics: pools aggregate calls and buckets", metrics["free_metered_1d"]["other"]["calls"] == 420
          and metrics["free_metered_1d"]["anthropic"]["buckets"] == 1)
    check("metrics: chat_attempts_30d carries the query's own total, never anthropic + openai",
          metrics["chat_attempts_30d"] == {"anthropic": 2, "openai": 1, "total": 2})
    check("metrics: no chat_30d row is recorded as absent (None), never as zeros",
          build_metrics(probe, parse_rows("anthropic_30d|1|1||"), [])["chat_attempts_30d"] is None)
    check("metrics: OAUTH_TRIGGER is retired", "oauth_trigger" not in metrics and "OAUTH_TRIGGER" not in PROBE_JS)
    check("metrics: each leg carries window, phase, post_days, daily, flipped_at (+ due_run when not_due)",
          all(k in metrics["activation_legs"]["weekly"] for k in ("window_from", "window_to", "phase", "prior_source", "post_days", "flipped_at", "due_run"))
          and all(k in metrics["activation_legs"]["early"] for k in ("window_from", "window_to", "phase", "post_days", "post", "pre_min", "daily", "flipped_at", "due_run")))
    check("metrics: per-family rows carry their daily series", metrics["activation"][0]["daily"] == "1,0,2,2,3,4,1")
    check("metrics: a not_due run counts no breach", metrics["activation_breaches"] == 0)
    check("metrics: the record says which envelope judged it, or why none did",
          metrics["envelope"]["flipped_at"] == _FLIP and metrics["envelope"]["ip_hash_version"] == "v2"
          and build_metrics(probe, rows, [], volume, None, "absent at /x", guard_reason="x")["envelope"] == {"state": "absent at /x"})
    check("metrics: volume rides along, reported", [v["family"] for v in metrics["volume"]] == ["python-requests", "node"])
    check("metrics: fits canary_result_log's 8 KiB line cap", len(json.dumps(metrics, separators=(",", ":"))) < 7000)
    big_daily = {"fam%d" % i: {date(2026, 10, 6 + (i % 7)): i} for i in range(500)}
    big_leg, big_rows = evaluate_weekly_leg(big_daily, env_doc, ref2, flip, r0)
    big = parse_rows("\n".join(["calls_1d|other|fam%d|%d|1" % (i, i) for i in range(500)]))
    check("metrics: 500 families still fit (top-N bound)",
          len(json.dumps(build_metrics(probe, big, big_rows, None, env_doc, None, big_leg, e9), separators=(",", ":"))) < 7000)

    # ── DETECTOR_ENVELOPE (CH2): every page is a contract-checked envelope, rendered from evidence ──
    de = envelope_module()
    de_schema = de.load_schema()
    now_s = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    envs2 = finding_envelopes(leg2, rows2, None, "rid", now_s, now_s, SCHEMA_VERSION)
    check("envelope: one per pageable finding — T2 builds exactly node's breach",
          len(envs2) == 1 and envs2[0]["evidence"]["client_family"] == "node" and envs2[0]["detector"] == DETECTOR)
    check("envelope: the judged window, the frozen flip as change_point, measured scalars + the daily series",
          envs2[0]["observation_window"] == {"from": "2026-10-13T00:00:00Z", "to": "2026-10-20T00:00:00Z"}
          and envs2[0]["change_point"] == {"at": _FLIP, "source": CHANGE_POINT_SOURCE}
          and envs2[0]["evidence"] == {"client_family": "node", "cur": 4, "prior": 15, "prior_source": "envelope_week0",
                                       "drop_pct": 73.3, "envelope_pct": 57.1, "post_days": 7, "daily": "1,0,0,1,0,2,0"})
    check("envelope: T2 conforms and the contract FORWARDs it as FAIL",
          de.validate(envs2[0], de_schema) == [] and gate_findings(envs2, "rid")[1] is None)
    check("envelope (W2): carries the frozen pre-flip week as comparator_window",
          lambda: envs2[0]["comparator_window"] == {"from": "2026-10-05T00:00:00Z", "to": "2026-10-12T00:00:00Z"})
    # W2 BACKSTOP — the pre-fix weekly leg (a MEASURED post-flip prior), forced through as a breach on
    # the 2026-11-30 inputs: the contract refuses the post-change comparator, so it can never page.
    measured_leg = {**leg30, "state": "judged", "prior_from": iso(ref30 - 14 * DAY), "prior_to": iso(ref30 - 7 * DAY)}
    refused_w2, why_w2 = gate_findings(finding_envelopes(measured_leg, [{**node30, "state": "breach", "prev_w": 35}],
                                                         None, "rid", now_s, now_s, SCHEMA_VERSION), "rid")
    check("envelope (W2): the 2026-11-30 post-vs-post contrast, forced through as a breach, is REFUSED by the contract",
          refused_w2 is None and "comparator_window.to 2026-11-23T00:00:00Z is after change_point.at" in (why_w2 or ""))
    envs5 = finding_envelopes(leg1, rows1, e5, "rid", now_s, now_s, SCHEMA_VERSION)
    check("envelope: an early collapse is ONE pooled envelope over [P0, REF)",
          len(envs5) == 1 and envs5[0]["evidence"]["pooled"] == "all client families"
          and envs5[0]["evidence"]["pre_min"] == 6 and envs5[0]["evidence"]["cur"] == 2
          and envs5[0]["observation_window"]["from"] == "2026-10-13T00:00:00Z" and gate_findings(envs5, "rid")[1] is None)
    check("envelope (W2): an early collapse's comparator is its pre-flip lookback [R0 - 42 d, R0)",
          lambda: envs5[0]["comparator_window"] == {"from": "2026-08-31T00:00:00Z", "to": "2026-10-12T00:00:00Z"})
    straddling = {**leg1, "state": "judged"}
    breach_row = {**rows1[0], "state": "breach"}
    refused, why = gate_findings(finding_envelopes(straddling, [breach_row], None, "rid", now_s, now_s, SCHEMA_VERSION), "rid")
    check("envelope: the 2026-10-13 straddling week, forced through as a breach, is REFUSED by the contract",
          refused is None and "before change_point.at 2026-10-12T11:24:01Z" in (why or ""))
    gated2, _r = gate_findings(envs2, "rid")
    body2 = build_body(gated2[0], gated2[1]) if gated2 else ""   # a refused T2 FAILs the checks below, never crashes
    check("body: names the alert id and the entity noun", ALERT_ID in body2 and "client_family=node" in body2)
    check("body: render_body carries the counts, the envelope, the judged window, its post-flip days and the daily series",
          "cur=4" in body2 and "prior=15" in body2 and "envelope_pct=57.1" in body2 and "drop_pct=73.3" in body2
          and "window=2026-10-13T00:00:00Z..2026-10-20T00:00:00Z" in body2 and "post_days=7" in body2
          and "daily=1,0,0,1,0,2,0" in body2 and "prior_source=envelope_week0" in body2 and "FAIL stepup-activation" in body2)
    check("body: a family that is not in breach is not paged", "python-requests" not in body2)
    gated5, _r = gate_findings(envs5, "rid")
    body5 = build_body(gated5[0], gated5[1]) if gated5 else ""
    check("body: an early collapse renders the pooled window, post vs pre_min and the daily series",
          "pooled=all client families" in body5 and "window=2026-10-13T00:00:00Z..2026-10-15T00:00:00Z" in body5
          and "pre_min=6" in body5 and "cur=2" in body5 and "daily=1,1" in body5 and "client_family" not in body5)
    check("body: carries the rollback line and a templated Action line, never a literal wave number",
          "Rollback lever: STEPUP_MODE=shadow|off" in body2 and "OPS-STEPUP-ACTIVATION-W{NEXT}" in body2)
    # The bypassed artifacts: the probe and the psql invocation are the only code no scenario runs,
    # so their SHAPE is asserted here (a hermetic self-test is blind to exactly what its seam replaces).
    check("probe: derives set A from the deployed platform-egress module with the app's own hashIp",
          "require('/app/dist/lib/analytics.js')" in PROBE_JS
          and "const PE = require('/app/dist/lib/platform-egress.js');" in PROBE_JS
          and "PE.anthropicEgressNetworks().map((n) => hashIp(n))" in PROBE_JS)
    check("probe: no egress range is mirrored here", "160.79" not in PROBE_JS)
    check("probe: chat_attempts_30d is ONE query — total is one distinct count over the union of both predicates",
          PROBE_JS.count("'chat_30d'") == 1 and PROBE_JS.count("count(DISTINCT c) FILTER") == 3
          and "'count(DISTINCT c) FILTER (WHERE a OR f IN ' + CHAT" in PROBE_JS
          and "UNION ALL SELECT session_id, session_id IN " in PROBE_JS and "CHAT = \"('claude', 'openai')\"" in PROBE_JS)
    check("probe: chat_attempts_30d spans [T0 - 30 d, T0), T0 = today 00:00Z",
          "const T30 = new Date(d1.getTime() - 30 * DAY)" in PROBE_JS and PROBE_JS.count("q(T30)") == 2
          and "q(T30) + ' AND \"timestamp\" < ' + q(D1)" in PROBE_JS and "q(T30) + '::timestamptz AND ts < ' + q(D1)" in PROBE_JS)
    check("probe: the metered predicate is the app's billablePredicate()", "billablePredicate()" in PROBE_JS)
    check("probe: mode and N come from the deployed plans module", "plans.resolveStepupMode(process.env)" in PROBE_JS and "FREE_KEYLESS_MONTHLY_CALLS_RULED" in PROBE_JS)
    check("probe: ONE first-activation CTE — each principal's earliest row (DISTINCT ON), counted per family + UTC day",
          PROBE_JS.count("DISTINCT ON (coalesce(principal_hash, ip_hash))") == 1
          and "ORDER BY coalesce(principal_hash, ip_hash), \"timestamp\")" in PROBE_JS
          and "to_char(first_ts::timestamptz AT TIME ZONE 'UTC', 'YYYY-MM-DD')" in PROBE_JS and "'actw'" not in PROBE_JS)
    check("probe: the series ends at REF and starts at the guard's lookback (STEPUP_SERIES_FROM) or REF - WEEKS weeks",
          "process.env.STEPUP_REF_ISO" in PROBE_JS and "process.env.STEPUP_SERIES_FROM" in PROBE_JS
          and "REF.getTime() - WEEKS * 7 * DAY" in PROBE_JS and "ref: RISO" in PROBE_JS and "series_from: FISO" in PROBE_JS)
    check("probe: a version tag that could carry a LIKE wildcard is refused in-container",
          "/^[A-Za-z0-9]+$/.test(VER)" in PROBE_JS)
    check("probe: never prints a hash — only mode, n, bounds, the version tag and the SQL go to stdout",
          PROBE_JS.count("process.stdout.write") == 1 and "JSON.stringify({ mode:" in PROBE_JS)
    check("probe: run_probe demands every key the guard reads", set(PROBE_KEYS) >= {"ip_hash_version", "series_from", "ref"})
    check("series_from: the early leg's lookback is R0 - 42 d", series_from_for(env_doc) == "2026-08-31T00:00:00Z"
          and series_from_for(None) is None)
    check("alert id is a module-level literal (visible to check-alert-registry)", ALERT_ID == "STEPUP_ACTIVATION_DROP")
    check("guard: armed only in live", should_page("live") and not should_page("shadow") and not should_page("off"))
    check("metrics: records whether the guard was armed", metrics["guard_armed"] is False
          and build_metrics({**probe, "mode": "live"}, rows, rows1)["guard_armed"] is True)
    fire(body2)
    check("fire in self-test skips the wrapper and records the body", LAST_FIRE.get(ALERT_ID) == body2)
    clear("ok")
    check("clear in self-test skips the wrapper", LAST_CLEAR.get(ALERT_ID) == "ok")

    import shutil
    import tempfile
    g = globals()
    real_probe, real_sql, real_env_path = g["run_probe"], g["run_sql"], g["ENVELOPE_PATH"]
    real_wall_path = g["OAUTH_WALL_PATH"]
    real_state_path = g["CONFIG_STATE_PATH"]
    real_snap_path = g["SNAPSHOT_STATE_PATH"]
    tmpd = tempfile.mkdtemp(prefix="stepup-env-")
    g["SNAPSHOT_STATE_PATH"] = os.path.join(tmpd, "snapshot-streak.json")    # never the host's real streak
    try:
        # The ENVELOPE: frozen once from request_log at the flip, refused on overwrite.
        g["ENVELOPE_PATH"] = os.path.join(tmpd, "envelope.json")
        g["OAUTH_WALL_PATH"] = os.path.join(tmpd, "oauth-wall.json")    # never the host's real wall file
        check("envelope file: absent → (None, reason)", load_envelope()[0] is None and "absent" in load_envelope()[1])
        Path(g["ENVELOPE_PATH"]).write_text("{not json", encoding="utf-8")
        check("envelope file: unreadable → (None, reason), never a crash", load_envelope()[0] is None)
        os.remove(g["ENVELOPE_PATH"])
        seen = {}
        env_fixture = _actd(one_day_per_week)

        def fake_probe(ref_iso=None, weeks=None, series_from=None, **_):
            seen["ref"], seen["weeks"] = ref_iso, weeks
            return {**_probe("live", "2026-10-12T00:00:00.000Z"), "weeks": weeks or 2}
        g["run_probe"] = fake_probe
        g["run_sql"] = lambda _sql: env_fixture
        rc_f = freeze_envelope("2026-10-12T13:00:00Z")
        doc, why = load_envelope()
        check("freeze: asks the probe for 7 weeks before the FLIP instant",
              seen.get("ref") == "2026-10-12T13:00:00Z" and seen.get("weeks") == 7)
        check("freeze: writes a readable envelope with node at 57.1 %, from the daily series",
              rc_f == 0 and doc is not None and doc["families"]["node"]["weekly"] == [15, 35, 26, 10, 23, 33, 61]
              and doc["families"]["node"]["envelope_pct"] == 57.1)
        check("freeze: records the ip-hash version it froze under", doc is not None and doc.get("ip_hash_version") == "v2")
        check("freeze: a second freeze REFUSES to overwrite the pre-flip baseline",
              freeze_envelope("2026-10-20T00:00:00Z") == 0 and load_envelope()[0]["flipped_at"] == "2026-10-12T13:00:00Z")
        check("freeze: --force overwrites", freeze_envelope("2026-10-20T00:00:00Z", force=True) == 0
              and load_envelope()[0]["flipped_at"] == "2026-10-20T00:00:00Z")
        g["run_sql"] = lambda _sql: ""
        os.remove(g["ENVELOPE_PATH"])
        check("freeze: zero activating families is INDETERMINATE (exit 3), never an empty envelope",
              freeze_envelope("2026-10-12T13:00:00Z") == 3 and not os.path.exists(g["ENVELOPE_PATH"]))

        # main(), end to end, with the two effects that reach production replaced by fixtures.
        g["CONFIG_STATE_PATH"] = os.path.join(tmpd, "config-observed.json")   # never the host's real state

        def run_main(mode, ref, actd_spec, envelope=env_doc, version="v2", state=None, n=20):
            LAST_FIRE.clear(); LAST_RECORD.clear()
            for state_path in (g["CONFIG_STATE_PATH"], g["SNAPSHOT_STATE_PATH"]):
                if os.path.exists(state_path):
                    os.remove(state_path)
            if state is not None:
                Path(g["CONFIG_STATE_PATH"]).write_text(json.dumps(state), encoding="utf-8")
            if envelope is None:
                if os.path.exists(g["ENVELOPE_PATH"]):
                    os.remove(g["ENVELOPE_PATH"])
            else:
                Path(g["ENVELOPE_PATH"]).write_text(json.dumps(envelope), encoding="utf-8")
            asked = {}

            def probe_fn(series_from=None, ref_iso=None, weeks=None, **_):
                if ref_iso is not None:          # the re-arm's freeze: REF = the midnight at or before ref_iso
                    asked["freeze_ref"] = ref_iso
                    day = iso(midnight(parse_ts(ref_iso).date())).replace("Z", ".000Z")
                    return {**_probe(mode, day, version), "n": n, "weeks": weeks or 2}
                asked["series_from"] = series_from
                return {**_probe(mode, ref, version), "n": n}
            g["run_probe"] = probe_fn
            g["run_sql"] = _principal_fake(lambda _sql: fixture + "\n" + _actd(actd_spec))
            rc = main()
            return rc, asked

        t1 = {"node": _days("2026-09-29", _NODE_PREV + _NODE_ALERT)}
        rc, asked = run_main("live", "2026-10-13T00:00:00.000Z", t1)
        check("main() T1: the 2026-10-13 run in LIVE is PASS, pages nothing, records node not_due",
              rc == 0 and LAST_RECORD[:1] == ["PASS"] and not LAST_FIRE
              and LAST_RECORD[2]["activation_legs"]["weekly"]["state"] == "not_due"
              and LAST_RECORD[2]["activation"][0]["family"] == "node" and LAST_RECORD[2]["activation"][0]["state"] == "not_due")
        check("main(): asks the probe for the early leg's lookback", asked.get("series_from") == "2026-08-31T00:00:00Z")
        t2 = {"node": {**_days("2026-09-29", _NODE_PREV + _NODE_ALERT), **_days("2026-10-13", [1, 0, 0, 1, 0, 2, 0])}}
        for mode, want in (("shadow", "PASS"), ("off", "PASS"), ("live", "FAIL")):
            rc, _a = run_main(mode, "2026-10-20T00:00:00.000Z", t2)
            check("main() T2: a post-flip breach in %s → %s%s" % (mode, want, " (paged)" if want == "FAIL" else " (reported, not paged)"),
                  LAST_RECORD[:1] == [want] and (ALERT_ID in LAST_FIRE) == (want == "FAIL") and rc == 0)
        check("main() T2: the page is the rendered envelope — the judged window and its daily series",
              "window=2026-10-13T00:00:00Z..2026-10-20T00:00:00Z" in LAST_FIRE.get(ALERT_ID, "")
              and "daily=1,0,0,1,0,2,0" in LAST_FIRE.get(ALERT_ID, "")
              and LAST_RECORD[2].get("envelopes", {}).get("forwarded") == 1)
        # The contract is the backstop: even with the window logic regressed to judge the straddling
        # week, the self-built envelope is refused and the run is INDETERMINATE — never a page.
        real_weekly = g["evaluate_weekly_leg"]

        def regressed(daily, envelope, ref, flip_at, r0_):
            leg, rows_ = real_weekly(daily, envelope, ref, flip_at, r0_)
            return {**leg, "state": "judged"}, [{**r, "state": "breach" if r["family"] == "node" else r["state"]} for r in rows_]
        g["evaluate_weekly_leg"] = regressed
        try:
            rc, _a = run_main("live", "2026-10-13T00:00:00.000Z", t1)
        finally:
            g["evaluate_weekly_leg"] = real_weekly
        check("main(): a straddling breach that slips past the window logic is REFUSED by DETECTOR_ENVELOPE — INDETERMINATE, exit 3, no page",
              rc == 3 and LAST_RECORD[:1] == ["INDETERMINATE"] and not LAST_FIRE
              and "before change_point.at" in (LAST_RECORD[2].get("envelopes", {}).get("refusal") or ""))
        real_mod = g["envelope_module"]
        g["envelope_module"] = lambda: (_ for _ in ()).throw(ImportError("no detector_envelope here"))
        try:
            rc, _a = run_main("live", "2026-10-20T00:00:00.000Z", t2)
        finally:
            g["envelope_module"] = real_mod
        check("main(): a breach with no readable DETECTOR_ENVELOPE contract is INDETERMINATE, exit 3, no page",
              rc == 3 and LAST_RECORD[:1] == ["INDETERMINATE"] and not LAST_FIRE)
        t5 = {"node": _days("2026-08-31", flat3), "other": _days("2026-10-13", [1, 1])}
        rc, _a = run_main("live", "2026-10-15T00:00:00.000Z", t5)
        check("main() T5: an early collapse in live pages (FAIL)",
              LAST_RECORD[:1] == ["FAIL"] and ALERT_ID in LAST_FIRE and LAST_RECORD[2]["activation_legs"]["early"]["state"] == "early_collapse")
        rc, _a = run_main("live", "2026-10-13T00:00:00.000Z", t1, version="v3")
        check("main() T9: live with a changed ip-hash version is INDETERMINATE, exit 3, and pages nothing",
              rc == 3 and LAST_RECORD[:1] == ["INDETERMINATE"] and not LAST_FIRE
              and "re-freeze at the rotation" in LAST_RECORD[2]["activation_legs"]["reason"])
        rc, _a = run_main("live", "2026-10-13T00:00:00.000Z", t1, envelope=no_flip)
        check("main() T10: live with an envelope lacking flipped_at is INDETERMINATE, exit 3 — never PASS",
              rc == 3 and LAST_RECORD[:1] == ["INDETERMINATE"] and not LAST_FIRE)
        rc, _a = run_main("shadow", "2026-10-13T00:00:00.000Z", t1, envelope=no_flip)
        check("main(): in shadow the same undecidable guard is reported and the run is PASS",
              rc == 0 and LAST_RECORD[:1] == ["PASS"] and LAST_RECORD[2]["activation_legs"]["state"] == "undecidable")
        rc, _a = run_main("live", "2026-10-13T00:00:00.000Z", t1, envelope=None)
        check("main(): live with NO frozen envelope is INDETERMINATE, exit 3, and pages nothing",
              rc == 3 and LAST_RECORD[:1] == ["INDETERMINATE"] and not LAST_FIRE)
        # ── W2 ruling Q2 = C: every step-up change re-arms the guard on a new change point ──
        live20 = {"mode": "live", "n": 20, "observed_at": "2026-11-29T05:29:02Z"}
        check("rearm: an unchanged pair is `same` and advances observed_at",
              rearm_decision(live20, env_doc, {"mode": "live", "n": 20}, "2026-11-30T05:29:01Z")
              == ("same", {"mode": "live", "n": 20, "observed_at": "2026-11-30T05:29:01Z"}))
        host_env = {**env_doc, "mode_at_freeze": "live", "computed_at": "2026-10-12T11:24:44Z"}  # the host file: no n_at_freeze
        check("rearm: no state + the host envelope (mode live, N unrecorded) seeds as `same` — N compared only when known",
              rearm_decision(None, host_env, {"mode": "live", "n": 20}, "2026-11-30T05:29:01Z")[0] == "same")
        check("rearm: no state and no freeze record is `seed`",
              rearm_decision(None, env_doc, {"mode": "live", "n": 20}, "t")[0] == "seed")
        a_n, ch_n = rearm_decision(live20, host_env, {"mode": "live", "n": 30}, "2026-11-30T05:29:01Z")
        check("rearm: N 20 → 30 is a change; earliest = the last run that saw 20, latest = this run",
              a_n == "changed" and ch_n == {"from": {"mode": "live", "n": 20}, "to": {"mode": "live", "n": 30},
                                            "earliest": "2026-11-29T05:29:02Z", "latest": "2026-11-30T05:29:01Z"})
        check("rearm: shadow → live is a change",
              rearm_decision({**live20, "mode": "shadow"}, None, {"mode": "live", "n": 20}, "x")[0] == "changed")
        check("rearm: an envelope frozen in a different mode, with no state, is a change from its freeze instant",
              rearm_decision(None, {**host_env, "mode_at_freeze": "shadow"}, {"mode": "live", "n": 20}, "x")[1]["earliest"]
              == "2026-10-12T11:24:44Z")
        refrozen = {**host_env, "mode_at_freeze": "live", "n_at_freeze": 30, "computed_at": "2026-11-30T05:29:05Z"}
        check("rearm: an envelope re-frozen AFTER the state's observation wins — a failed state write is not re-detected",
              rearm_decision(live20, refrozen, {"mode": "live", "n": 30}, "2026-12-01T05:29:01Z")[0] == "same")
        check("rearm: the self-test may not write the production state path",
              write_config_state({"mode": "live"}, path=_CONFIG_STATE_PATH_AT_IMPORT)[0] is False)

        t30 = {"node": _days("2026-09-01", [2] * 90)}
        rc, asked = run_main("live", "2026-11-30T00:00:00.000Z", t30, envelope=host_env, state=live20, n=30)
        new_env, _w = load_envelope()
        kept = [f for f in os.listdir(tmpd) if f.startswith("envelope.json.superseded-")]
        check("main() rearm: N 20 → 30 re-freezes — REF = the midnight before the last run that saw 20, flipped_at = this run",
              lambda: rc == 0 and asked.get("freeze_ref") == "2026-11-29T05:29:02Z" and new_env is not None
              and new_env["reference_day"] == "2026-11-29T00:00:00.000Z" and new_env["n_at_freeze"] == 30
              and new_env["flipped_at"] == LAST_RECORD[2]["config"]["change"]["latest"]
              and new_env["change"]["from"] == {"mode": "live", "n": 20})
        check("main() rearm: the superseded envelope is KEPT beside the new one, byte for byte",
              lambda: len(kept) == 1 and json.loads(Path(tmpd, kept[0]).read_text(encoding="utf-8")) == host_env)
        check("main() rearm: the new change point is not yet due — PASS, no page, the change recorded",
              lambda: LAST_RECORD[:1] == ["PASS"] and not LAST_FIRE and LAST_RECORD[2]["config"]["action"] == "changed"
              and LAST_RECORD[2]["activation_legs"]["weekly"]["state"] == "not_due")
        check("main() rearm: the state now holds the new pair",
              lambda: load_config_state()[0]["n"] == 30 and load_config_state()[0]["mode"] == "live")
        for f in kept:
            os.remove(os.path.join(tmpd, f))
        real_sql_fn = g["run_sql"]

        def failing_freeze_main():
            calls = {"n": 0}

            def sql(_s):
                calls["n"] += 1
                if calls["n"] > 1:                      # the daily batch succeeds, the re-freeze's query fails
                    raise RuntimeError("psql exit 2: connection lost")
                return fixture + "\n" + _actd(t30)
            Path(g["ENVELOPE_PATH"]).write_text(json.dumps(host_env), encoding="utf-8")
            Path(g["CONFIG_STATE_PATH"]).write_text(json.dumps(live20), encoding="utf-8")
            LAST_FIRE.clear(); LAST_RECORD.clear()
            g["run_probe"] = lambda series_from=None, ref_iso=None, weeks=None, **_: {
                **_probe("live", "2026-11-30T00:00:00.000Z"), "n": 30, "weeks": weeks or 2}
            g["run_sql"] = _principal_fake(sql)      # the principal leg's statements never reach the counter
            try:
                return main()
            finally:
                g["run_sql"] = real_sql_fn
        rc = failing_freeze_main()
        check("main() rearm: a re-freeze that fails is INDETERMINATE in live — exit 3, no page, old envelope and old pair kept",
              lambda: rc == 3 and LAST_RECORD[:1] == ["INDETERMINATE"] and not LAST_FIRE
              and LAST_RECORD[2]["config"]["action"] == "rearm_failed" and load_envelope()[0] == host_env
              and load_config_state()[0] == live20
              and not [f for f in os.listdir(tmpd) if f.startswith("envelope.json.superseded-")])
        LAST_FIRE.clear(); LAST_RECORD.clear()
        g["run_probe"] = lambda **_: (_ for _ in ()).throw(RuntimeError("docker exec failed"))
        rc = main()
        check("main(): an unreadable probe is INDETERMINATE, exit 3, and pages nothing",
              rc == 3 and LAST_RECORD[:1] == ["INDETERMINATE"] and not LAST_FIRE)
        _selftest_oauth(check, g, tmpd, env_doc, fixture)
        _selftest_principal(check, g, tmpd, env_doc, fixture)
        _selftest_client(check, g, tmpd, env_doc, fixture)
    finally:
        g["run_probe"], g["run_sql"], g["ENVELOPE_PATH"] = real_probe, real_sql, real_env_path
        g["OAUTH_WALL_PATH"] = real_wall_path
        g["CONFIG_STATE_PATH"] = real_state_path
        g["SNAPSHOT_STATE_PATH"] = real_snap_path
        shutil.rmtree(tmpd, ignore_errors=True)
    _selftest_log(check)
    if ran == 0:
        print("SELF-TEST: FAIL (vacuous — no scenario ran)")
        return 1
    if fails:
        print("SELF-TEST: FAIL (%d of %d)" % (len(fails), ran))
        return 1
    print("SELF-TEST: PASS (%d checks)" % ran)
    return 0


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--self-test":
        sys.exit(self_test())
    if len(sys.argv) > 1 and sys.argv[1] == "--freeze-envelope":
        flip_at = sys.argv[sys.argv.index("--flip-at") + 1] if "--flip-at" in sys.argv else \
            datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        sys.exit(freeze_envelope(flip_at, force="--force" in sys.argv))
    if len(sys.argv) > 1 and sys.argv[1] == "--freeze-oauth-wall":
        wall_at = sys.argv[2] if len(sys.argv) > 2 and not sys.argv[2].startswith("--") else None
        sys.exit(freeze_oauth_wall(wall_at, force="--force" in sys.argv))
    sys.exit(main())
