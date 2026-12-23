/**
 * Activation funnel snapshot library — generates a typed FunnelSnapshot JSON
 * from live performance-db (Postgres in prod, SQLite in dev) via the existing
 * dbQuery helper. Originally at `scripts/funnel-snapshot.ts` (FUNNEL-ANALYTICS-W1,
 * 2026-04-15); extracted to `src/lib/funnel-snapshot.ts` by
 * ACTIVATION-FUNNEL-AUDIT-W1 (2026-05-28) so that the `/api/admin/funnel-snapshot`
 * HTTP endpoint can import the function directly (scripts/ is outside tsc rootDir).
 * Interface preserved verbatim; consumers (scripts/funnel-snapshot.ts CLI +
 * scripts/write-funnel-snapshot.ts) continue to work via the thin CLI wrapper
 * at the old path.
 *
 * Programmatic:
 *   import { generateFunnelSnapshot } from '../src/lib/funnel-snapshot.js';
 *   const snapshot = await generateFunnelSnapshot({ days: 14 });
 *
 * CLI (via thin wrapper):
 *   npx tsx scripts/funnel-snapshot.ts                       # last 14d, JSON to stdout
 *   npx tsx scripts/funnel-snapshot.ts --days 30             # custom window
 *   npx tsx scripts/funnel-snapshot.ts --since 2026-04-01    # custom start date (ISO)
 *   npx tsx scripts/funnel-snapshot.ts --until 2026-04-15    # custom end date (ISO)
 *
 * Factual notes:
 *   - `request_log.timestamp` is TEXT (ISO string), NOT a timestamptz column.
 *   - `agent_sessions.first_seen` / `.last_seen` are BIGINT (epoch millis).
 *   - `install` (NPM downloads) fetched from npm registry API at snapshot time
 *     (ACTIVATION-FUNNEL-AUDIT-W1) — null on network failure.
 */
import fs from 'node:fs';
// FUNNEL-TRUTH-AND-PAID-ATTRIBUTION-W1 CH3: the ONE definition of checkout intent, shared with
// funnel-scoreboard.ts so the snapshot and the dashboard can finally be reconciled.
import { intentCountSql, type IntentSeries } from './signup-intent.js';
import { execSync } from 'node:child_process';
import { dbQuery } from './performance-db.js';
import { externalPayerSql, settledPaymentSql } from './x402-operator-wallets.js';
import { LEDGER_RAILS } from './x402-idempotency-store.js';

// ── Types ──

/**
 * Canonical 14-stage funnel (ACTIVATION-FUNNEL-AUDIT-W1, 2026-05-28).
 *
 * Original 5-stage shape (install / first_call / second_call / fifth_plus_call /
 * paid_upgrade) is PRESERVED in `funnel` for backward compat with existing
 * `activation-funnel/snapshots/<DATE>-auto.json` history (20+ snapshots since
 * 2026-04-15 baseline). 11 NEW stage fields added alongside.
 *
 * Spec aliases (some stages map to existing fields):
 *   - spec stage 1  `npm_install`              == funnel.install (NPM API fetch)
 *   - spec stage 3  `first_tool_call`          == funnel.first_call
 *   - spec stage 9  `stripe_payment_succeeded` == funnel.paid_upgrade
 *   - second_call + fifth_plus_call are stick-rate proxies (NOT in spec's
 *     14-stage list but kept as retention quality signals).
 *
 * Per Q-C Option α: tg_bot_* stages source from `/var/log/algovault-bot/alerts.log`
 * JSON-line grep + bot SQLite reads for tg_bot_start / tg_bot_watchlist_add
 * (those don't currently emit alerts.log lines).
 *
 * Per Q-D Option β: tg_bot_upgrade_clicked is null this wave; populated by
 * follow-up OPS-FUNNEL-STRIPE-PIXEL-W1 wave (Stripe-side conversion pixel +
 * UTM correlation, OR bot-side inline-button CallbackQueryHandler).
 */
export interface FunnelSnapshot {
  generated_at: string; // ISO timestamp
  window: { from: string; to: string }; // ISO, inclusive
  sessions: {
    total: number | null;
    unique_ips: number | null;
    new_in_window: number | null;
  };
  funnel: {
    // Existing 5 (UNCHANGED — backward compat with snapshot history):
    install: number | null;
    first_call: number | null;
    second_call: number | null;
    fifth_plus_call: number | null;
    // QUALITY SIGNAL (CONVERSION-MEASUREMENT-W1 C1) — NOT a CANONICAL_STAGE_ORDER
    // stage: COUNT(DISTINCT session_id) of FREE sessions that received their
    // first BUY/SELL trade verdict (the activation "aha"). Sits in `funnel`
    // alongside the other non-stage quality signals (second_call/fifth_plus_call);
    // excluded from stage_retentions + weakest_stage_transition so the 14-stage
    // funnel history stays byte-stable.
    first_non_hold_verdict: number | null;
    // QUALITY SIGNALS (LANDING-CONVERSION-TRUST-W1) — landing→track-record + landing→signup
    // CTA clicks; NOT stages (absent from CANONICAL_STAGE_ORDER/stage_retentions, so the
    // 14-stage funnel history stays byte-stable). landing_cta_clicked is intentionally
    // DISTINCT from upgrade_cta_clicked so cold landing traffic never inflates the nudge stage.
    track_record_viewed: number | null;
    landing_cta_clicked: number | null;
    paid_upgrade: number | null;
    // NEW 11 (ACTIVATION-FUNNEL-AUDIT-W1, 2026-05-28):
    mcp_tools_list: number | null;          // stage 2: distinct session_id from request_log WHERE tool_name='tools/list'
    quota_hit_soft: number | null;          // stage 4: COUNT from funnel_events WHERE event_type='quota_hit_soft'
    quota_hit_hard: number | null;          // stage 5: COUNT from funnel_events WHERE event_type='quota_hit_hard'
    quota_hit_block: number | null;         // stage 6: COUNT from funnel_events WHERE event_type='quota_hit_block'
    upgrade_cta_clicked: number | null;     // stage 7: COUNT from funnel_events WHERE event_type='upgrade_cta_clicked'
    stripe_checkout_started: number | null; // stage 8: COUNT(DISTINCT client_reference_id) from signup_attribution, PAID tiers only (see getCheckoutStartedCount)
    // FUNNEL-TRUTH-AND-PAID-ATTRIBUTION-W1 CH3 — ADD-ONLY, alongside the unchanged key above.
    // `intent_raw` is deliberately the SAME value as `stripe_checkout_started`: the pair names one
    // number under both its historical key and its honest label, which is what lets a consumer
    // migrate to the human series without a flag day.
    intent_human?: number | null;
    intent_unknown?: number | null;
    intent_raw?: number | null;
    checkout_abandoned_human?: number | null;
    tg_bot_start: number | null;            // stage 10: COUNT from bot SQLite subscribers WHERE created_at BETWEEN ? AND ?
    tg_bot_first_command: number | null;    // stage 11: alerts.log grep "event": "tg_bot_first_command"
    tg_bot_watchlist_add: number | null;    // stage 12: COUNT(DISTINCT chat_id) from bot SQLite watchlists WHERE created_at BETWEEN ? AND ?
    tg_bot_quota_hit: number | null;        // stage 13: alerts.log grep "event": "tg_bot_quota_hit"
    tg_bot_upgrade_clicked: number | null;  // stage 14: NULL until OPS-FUNNEL-STRIPE-PIXEL-W1 (Q-D Option β defer)
  };
  /**
   * REVENUE-METER-TRUTH-W6 CH5 — the two populations behind `funnel.paid_upgrade`,
   * surfaced separately because THEY DO NOT SHARE A UNIT and summing them into one
   * scalar is what hid an unsettlement-blind meter for a month.
   *
   * - `stripe_tier_sessions` counts SESSIONS (`agent_sessions.tiers_seen` naming a
   *   Stripe tier), windowed on `first_seen` (BIGINT epoch-ms).
   * - `x402_settled_wallets` counts DISTINCT EXTERNAL PAYER WALLETS whose payment
   *   actually SETTLED, windowed on `processed_x402_payments.created_at` (TIMESTAMPTZ).
   *
   * There is NO join key between `agent_sessions` and `processed_x402_payments`
   * (verified twice across this arc), so a per-session settlement gate is impossible
   * and the two arms are counted independently and added. `paid_upgrade` remains
   * their sum for backward compatibility with snapshot history.
   */
  paid_upgrade_detail: {
    stripe_tier_sessions: number | null;
    x402_settled_wallets: number | null;
    unit_note: string;
  };
  conversion: {
    install_to_first_call: number | null; // null when install is null
    first_to_second: number | null; // ratio in [0, 1]
    second_to_fifth: number | null;
    fifth_to_paid: number | null;
  };
  /**
   * Per-stage retention (stage_N count / prior_stage count) across the
   * canonical 14-stage funnel. Useful for downstream leak detection (the
   * `weakest_stage_transition` field below identifies the largest drop).
   * Keys are stage names in canonical order. Value is null when prior_stage
   * count is null/zero.
   *
   * REVENUE-METER-TRUTH-W6 CH5: a retention is a NARROWING, so a value > 1 is not a
   * retention at all — it is evidence the pair is not sequential. Such a pair is null
   * here and reported in full under `stage_ratio_anomalies`. Nothing is lost: the raw
   * ratio and BOTH counts move to a truthfully-named field.
   */
  stage_retentions: Record<string, number | null>;
  /**
   * Adjacent stage pairs whose ratio EXCEEDS 1 — i.e. the later stage has more
   * sessions than the one it supposedly narrows from, which means they are siblings
   * rather than a sequence.
   *
   * Measured instance (2026-08-05, window 2026-07-20→08-03): `quota_hit_hard` = 14,
   * `quota_hit_block` = 17, ratio 1.214. Both are `COUNT(DISTINCT session_id)` over
   * `funnel_events`, so this is NOT an events-vs-attempts unit error — the populations
   * genuinely differ: 13 sessions emitted both, 4 emitted `block` with NO `hard`, and 1
   * the reverse. They come from two different emitters (`tier-warning.ts` raises the
   * hard WARNING; `license.ts` fires the BLOCK), and a session can be blocked without
   * ever being warned.
   */
  stage_ratio_anomalies: Array<{
    from: string;
    to: string;
    from_count: number;
    to_count: number;
    ratio: number;
    reason: string;
  }>;
  /**
   * The single stage-to-stage transition with the lowest retention ratio
   * across the 14-stage funnel. Identifies the leak step. `null` when no
   * adjacent stages have non-null counts.
   */
  weakest_stage_transition: {
    from: string;
    to: string;
    retention: number | null;
  } | null;
  stick_rate: number | null; // sessions with call_count >= 2 / total sessions
  time_to_first_call_ms: {
    p50: number | null;
    p90: number | null;
  };
  tool_call_distribution: {
    get_trade_signal: number;
    get_market_regime: number;
    scan_funding_arb: number;
    other: number;
  };
  hold_rate_get_trade_signal: number | null; // 0-1 ratio
  tier_cohort_sizes: {
    free: number;
    starter: number;
    pro: number;
    enterprise: number;
    x402: number;
  };
  /**
   * ATTRIBUTION-CONNECTION-SRC-W1: per-acquisition-source breakdown from the
   * connection-layer `mcp_connect` capture (`?src=` deterministic + UA
   * heuristic). connects → first_call → conversion, all keyed on the shared
   * session_id. Additive + NON-stage (absent from CANONICAL_STAGE_ORDER → the
   * 14-stage funnel + its 13 stage_retentions stay byte-stable). `deterministic`
   * = of `connects`, how many carried an explicit `?src=` tag (vs UA-heuristic /
   * unknown). Sorted by connects desc. `null` on query failure (fail-open).
   */
  by_source: Array<{
    source: string; // attribution slug (SoT: src/lib/attribution-sources.ts)
    connects: number; // distinct sessions that connected
    deterministic: number; // of connects, captured via ?src= (vs heuristic/unknown)
    first_call: number; // of connects, that made >=1 tool call (agent_sessions)
    conversion: number; // of connects, that reached a paid tier (agent_sessions)
  }> | null;
  /**
   * OPS-ACTIVATION-LEAK-FIX-W1 CH2: identity-tier coverage over per-session
   * `mcp_connect` events — how stitchable the attributable funnel is (honest
   * cookieless reporting). `identified` = stable track-token, `fallback` = ipHash
   * (may over-merge), `anonymous` = uuid (unstitchable). `coverage_pct` =
   * identified / total. Additive / NON-stage (absent from CANONICAL_STAGE_ORDER →
   * the 14-stage funnel + its 13 retentions stay byte-stable). Pre-CH2 connect
   * rows (no `identity_tier` in meta) are excluded from all buckets (not bucketed
   * as anonymous), so this reads 0/0/0/null until labeled traffic flows.
   */
  identity_coverage: {
    identified: number | null;
    fallback: number | null;
    anonymous: number | null;
    coverage_pct: number | null;
  };
  /**
   * OPS-ACTIVATION-LEAK-FIX-W1 CH3: cleaned activation over the server-side
   * `mcp_connect` base (npm `install` is structurally un-cleanable — registry
   * counts only). `human_first_call_pct` is the "true activation" rate (human
   * connects → real tool call) reported ALONGSIDE the historical
   * `conversion.install_to_first_call` (25%). Additive / NON-stage (absent from
   * CANONICAL_STAGE_ORDER → 14-stage funnel + 13 retentions byte-stable).
   * `human_denominator ≤ raw_denominator` always. `null` on query failure.
   */
  by_authenticity: {
    raw_denominator: number | null;
    human_denominator: number | null;
    automated_count: number | null;
    human_first_call_pct: number | null;
  } | null;
  /**
   * OPS-QUOTA-FUNNEL-WALL-SPLIT-W1: the quota stages split by the `meta.limit` discriminator
   * the refusal path has carried since the flat-billing arc. Three buckets — `daily`,
   * `monthly`, `unknown` — plus the `free_key_claimed` claim stage and the questions this
   * panel cannot derive.
   *
   * Additive / NON-stage: absent from CANONICAL_STAGE_ORDER, so the 14-stage funnel and its 13
   * stage_retentions stay byte-stable, and `funnel` gains no key. `null` on query failure
   * (fail-open).
   */
  quota_wall_split: QuotaWallSplit | null;
  warnings: string[]; // non-fatal notes, e.g. "agent_sessions empty — fell back to request_log"
}

export interface SnapshotOptions {
  days?: number; // default 14
  since?: string; // ISO date; overrides `days` if present
  until?: string; // ISO date; default = now
}

// ── Helpers ──

function safeNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  if (typeof value === 'bigint') return Number(value);
  return null;
}

function safeInt(value: unknown): number | null {
  const n = safeNumber(value);
  return n === null ? null : Math.trunc(n);
}

function ratio(numer: number | null, denom: number | null): number | null {
  if (numer === null || denom === null || denom === 0) return null;
  return numer / denom;
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const weight = idx - lo;
  return sorted[lo] * (1 - weight) + sorted[hi] * weight;
}

// ── 14-stage funnel constants (ACTIVATION-FUNNEL-AUDIT-W1, 2026-05-28) ──

/**
 * Canonical funnel stage order. Each entry references a key in
 * `FunnelSnapshot.funnel`. `weakest_stage_transition` walks adjacent
 * pairs of this list to find the lowest retention ratio. Stage 9
 * `paid_upgrade` is the existing alias for Stripe payment-succeeded
 * (kept verbatim for backward compat with snapshot history).
 */
const CANONICAL_STAGE_ORDER: readonly string[] = Object.freeze([
  'install',                  // 1: npm_install (NPM API fetch)
  'mcp_tools_list',           // 2
  'first_call',               // 3: first_tool_call alias
  'quota_hit_soft',           // 4
  'quota_hit_hard',           // 5
  'quota_hit_block',          // 6
  'upgrade_cta_clicked',      // 7
  'stripe_checkout_started',  // 8
  // 9: NOT a `stripe_payment_succeeded` alias — that label was wrong from the day it
  // was written and never matched the query. No Stripe payment event has ever fed this
  // stage. It is `agent_sessions.tiers_seen` naming a paid tier, PLUS distinct settled
  // external x402 payer wallets. See `paid_upgrade_detail` for the split and its units.
  'paid_upgrade',
  'tg_bot_start',             // 10
  'tg_bot_first_command',     // 11
  'tg_bot_watchlist_add',     // 12
  'tg_bot_quota_hit',         // 13
  'tg_bot_upgrade_clicked',   // 14
]);

// Default Hetzner paths; overridable via env for test/dev.
const BOT_SQLITE_PATH = process.env.ALGOVAULT_BOT_DB_PATH ?? '/var/lib/algovault-bot/state.db';
const BOT_ALERTS_LOG_PATH = process.env.ALGOVAULT_BOT_ALERTS_LOG ?? '/var/log/algovault-bot/alerts.log';
const NPM_PACKAGE_NAME = process.env.ALGOVAULT_NPM_PACKAGE_NAME ?? 'crypto-quant-signal-mcp';

// ── Quota-wall discriminator (OPS-QUOTA-FUNNEL-WALL-SPLIT-W1) ──

/**
 * Which wall a quota refusal names.
 *
 * `unknown` is a FIRST-CLASS bucket and is NEVER folded into `monthly`. Rows predating a
 * stage's discriminator cutover carry no `limit` key at all; bucketing them as `monthly`
 * manufactures a step change at the cutover — a fabricated movement in the one panel built
 * to detect movement. It is also a producer-health signal in its own right: `unknown` should
 * shrink as pre-cutover rows age out of the window, and a GROWING one means a producer
 * regressed and stopped emitting the discriminator.
 */
export type QuotaWallBucket = 'daily' | 'monthly' | 'unknown';

export const QUOTA_WALL_BUCKETS: readonly QuotaWallBucket[] = Object.freeze([
  'daily',
  'monthly',
  'unknown',
] as const);

/** The quota stages that carry a `meta.limit` discriminator. */
export const QUOTA_WALL_EVENT_TYPES: readonly string[] = Object.freeze([
  'quota_hit_soft',
  'quota_hit_hard',
  'quota_hit_block',
]);

/**
 * The stages the panel pools into ONE quota-crossing population. Matches the canonical
 * `agent_quota_cross` stage query (`event_type IN ('quota_hit_hard','quota_hit_block')`) exactly,
 * so a split cell is comparable to the stage it splits. `quota_hit_soft` is an "approaching"
 * warning, not a wall, and is reported per-stage but never pooled into the crossing.
 */
export const POOLED_QUOTA_WALL_EVENT_TYPES: readonly string[] = Object.freeze([
  'quota_hit_hard',
  'quota_hit_block',
]);

/**
 * THE ONE derivation of the wall bucket. Both readers project from this single value: the
 * weekly snapshot in this file, and the `/dashboard/funnel` agent funnel in
 * `funnel-scoreboard.ts`, which imports it. Two independent re-derivations of one
 * classification drift to contradiction (single-derivation rule) — and this classification
 * IS the panel, so it gets exactly one home.
 *
 * Parsed in JS, never in SQL. This file already parses `meta_json` in JS at three sites
 * (`getIdentityCoverage`, `getByAuthenticity`, `getBySourceBreakdown`) because PG-only JSON
 * operators (`->>`, `::jsonb`) break the SQLite lane; this follows that.
 *
 * Producers, frozen and read-only this wave: `license.ts` emits `limit: 'monthly'` and
 * `limit: 'daily'` on its two `quota_hit_block` refusal branches; `tier-warning.ts` emits the
 * IDENTICAL spelling on `quota_hit_soft`/`quota_hit_hard`. Anything else — missing key, null
 * meta, malformed JSON, or an unrecognised value — is `unknown`. An unrecognised value is
 * deliberately NOT coerced into a wall we have not measured.
 */
export function classifyQuotaWall(metaJson: string | null | undefined): QuotaWallBucket {
  if (!metaJson) return 'unknown';
  let parsed: unknown;
  try {
    parsed = JSON.parse(metaJson);
  } catch {
    return 'unknown'; // malformed meta → unknown, exactly as the three sibling parse sites do
  }
  if (typeof parsed !== 'object' || parsed === null) return 'unknown';
  const limit = (parsed as Record<string, unknown>).limit;
  return limit === 'daily' || limit === 'monthly' ? limit : 'unknown';
}

/**
 * Portable SQL PREFILTER matching `classifyQuotaWall`'s non-`unknown` branch. Used ONLY to
 * bound each stage's cutover instant with a MIN/MAX aggregate, so that deriving an ALL-TIME
 * boundary does not drag ~100k rows into JS. `LIKE` is standard SQL on both lanes and this is
 * a substring test, NOT backend-specific JSON SQL.
 *
 * It is a prefilter and never the authority. `classifyQuotaWall` decides every bucket, and
 * `quotaWallPredicatesAgree` cross-checks the two on every window row the split already
 * parses — so a divergence REPORTS as a warning instead of drifting silently. The colon is
 * load-bearing: `tier-warning.ts` also emits `monthly_limit`, and `"limit":` does not match
 * inside `"monthly_limit":`.
 */
export const QUOTA_WALL_PRESENT_SQL = `meta_json LIKE '%"limit":%'`;

/** JS twin of `QUOTA_WALL_PRESENT_SQL`, so the two can be asserted equal over a corpus. */
export function hasQuotaWallLiteral(metaJson: string | null | undefined): boolean {
  return typeof metaJson === 'string' && metaJson.includes('"limit":');
}

/**
 * Do the SQL prefilter and the JS classifier agree that this row carries a discriminator?
 * Disagreement means the cutover bounds (SQL-derived) and the buckets (JS-derived) describe
 * different populations — e.g. a producer starts emitting a THIRD wall value. Reported, never
 * absorbed.
 */
export function quotaWallPredicatesAgree(metaJson: string | null | undefined): boolean {
  return hasQuotaWallLiteral(metaJson) === (classifyQuotaWall(metaJson) !== 'unknown');
}

/** Normalise a `ts` column to ISO. TIMESTAMPTZ on PG (Date), TEXT on SQLite (ISO string). */
function tsToIso(value: unknown): string | null {
  if (value == null) return null;
  const d = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// ── New helpers (ACTIVATION-FUNNEL-AUDIT-W1) ──

/**
 * Count DISTINCT session_ids in `funnel_events` table for a given event_type
 * within the window. Used for MCP-side stages (quota_hit_*, upgrade_cta_clicked).
 * Returns null on query failure (warning pushed by caller).
 *
 * Funnel-stage semantics: a session that crosses the 75% quota threshold and
 * makes 25 more calls before being blocked fires 25 `quota_hit_soft` events;
 * we count that as ONE session at stage 4 (DISTINCT). Same for stages 5/6/7.
 * NULL session_ids are excluded by SQL DISTINCT semantics — acceptable
 * because all MCP-side captures (CH3) emit with session_id set.
 */
async function getFunnelEventCount(
  eventType: string,
  windowFromIso: string,
  windowToIso: string,
): Promise<number | null> {
  const rows = await dbQuery<{ c: number | string }>(
    `SELECT COUNT(DISTINCT session_id) AS c
       FROM funnel_events
      WHERE event_type = ?
        AND ts >= ? AND ts <= ?`,
    [eventType, windowFromIso, windowToIso],
  );
  return safeInt(rows[0]?.c) ?? 0;
}

/**
 * Count rows in `processed_stripe_events` for a given Stripe event_type
 * within the window. `processed_at` is TIMESTAMPTZ on PG and TEXT
 * (ISO) on SQLite — both compare correctly with ISO string parameters.
 */
async function getStripeEventCount(
  stripeEventType: string,
  windowFromIso: string,
  windowToIso: string,
): Promise<number | null> {
  const rows = await dbQuery<{ c: number | string }>(
    `SELECT COUNT(*) AS c
       FROM processed_stripe_events
      WHERE event_type = ?
        AND processed_at >= ? AND processed_at <= ?`,
    [stripeEventType, windowFromIso, windowToIso],
  );
  return safeInt(rows[0]?.c) ?? 0;
}

/**
 * Stage 8 (`stripe_checkout_started`) — distinct Stripe Checkout Sessions CREATED for
 * a PAID tier within the window.
 *
 * REVENUE-METER-TRUTH-W6 CH5 re-sourced this. It previously counted
 * `processed_stripe_events` rows of type `checkout.session.created`, and that stage was
 * STRUCTURALLY INCAPABLE of ever emitting a non-zero value: the webhook switch in
 * `src/index.ts` has no such case, and — measured against the live endpoint on
 * 2026-08-05 — `checkout.session.created` is not in its `enabled_events` either, so
 * Stripe never sends it and nothing would handle it if it did. A permanent 0 rendered
 * as a funnel stage is a lie by omission; this counts a signal that exists.
 *
 * `signup_attribution` is written at `src/index.ts` ONLY after `createCheckoutSession()`
 * has returned a real Stripe Checkout URL and BEFORE the 303 redirect — semantically
 * exactly "a Checkout Session was created".
 *
 * ⚠️ The `tier_requested` filter is load-bearing, not cosmetic: a second producer
 * (`src/lib/deferred-signup.ts`) writes `free` rows into the same table, and those are
 * not checkout starts at all.
 *
 * ⚠️ Reading this against stage 9: measured 364 paid-tier starts all-time against 3
 * completed checkouts. That ~0.8% is NOT a clean conversion base — this endpoint is
 * reachable by crawlers and the funnel's own `identity_coverage` puts ~79% of traffic
 * in the automated bucket.
 */
async function getCheckoutStartedCount(
  windowFromIso: string,
  windowToIso: string,
  series: IntentSeries = 'raw',
): Promise<number | null> {
  // FUNNEL-TRUTH-AND-PAID-ATTRIBUTION-W1 CH3: the SQL is no longer written here. It comes from
  // `src/lib/signup-intent.ts`, the one definition `funnel-scoreboard.ts` also projects from —
  // the two files previously answered "how much checkout intent?" with different aggregates over
  // different populations, so the dashboard and this snapshot could never be reconciled.
  //
  // `stripe_checkout_started` keeps `series: 'raw'` and therefore its EXACT historical meaning:
  // every paid-tier start in the window, whoever made it. That continuity is deliberate — this
  // key has a series going back to REVENUE-METER-TRUTH-W6 CH5, and silently changing what a
  // published number counts is the defect, not the fix. The human figure ships ALONGSIDE it as a
  // new key (add before you remove).
  const rows = await dbQuery<{ c: number | string }>(
    intentCountSql(series, { toBound: true }),
    [windowFromIso, windowToIso],
  );
  return safeInt(rows[0]?.c) ?? 0;
}

/**
 * The x402 arm of stage 9 — DISTINCT EXTERNAL PAYER WALLETS whose payment actually
 * SETTLED within the window.
 *
 * Three gates, each of which has already been the cause of a wrong number:
 *
 *  1. `settledPaymentSql()` — a CLAIM is not a payment. The ledger claims the
 *     ERC-3009 nonce BEFORE settlement to close the replay window, so a claimed-but-
 *     never-settled row is money that provably never moved. 15 of 18 lifetime rows are
 *     exactly that. This gate is also what keeps the hourly liveness prober's sentinel
 *     row out of the count — the prober's INSERT omits `settlement_state`, so its rows
 *     take the column's CLAIMED_* default and can never satisfy this predicate.
 *     _(DECISION-CALL-V1-W3: this was an inline `'SETTLED'` literal while the scoreboard's
 *     reads had no state filter at all; both now compose the one shared predicate. The
 *     default was named here as CLAIMED_UNSETTLED; the code's default is CLAIMED_PENDING.)_
 *  2. `externalPayerSql()` — the ONE shared predicate that excludes operator
 *     self-settlement AND the unattributable empty-string wallets (SEC-49 made
 *     `payer_wallet` NOT NULL DEFAULT '', so `IS NOT NULL` does not exclude them).
 *     Never re-implement it inline; that is how three copies drifted.
 *  3. COUNT DISTINCT on the normalized wallet — the unit is PAYING PARTIES, not
 *     payment events, so a repeat buyer is one paid upgrade, not five.
 *
 * Every rail counts, okx.ai included: this is a number of paying parties, not a rate over one rail's callers.
 */
async function getSettledX402PayerCount(
  windowFromIso: string,
  windowToIso: string,
): Promise<number | null> {
  const { clause: settledClause, params: settledParams } = settledPaymentSql();
  const { clause: extClause, params: extParams } = externalPayerSql();
  const rows = await dbQuery<{ c: number | string }>(
    `SELECT COUNT(DISTINCT lower(trim(payer_wallet))) AS c
       FROM processed_x402_payments
      WHERE created_at >= ? AND created_at <= ?${settledClause}${extClause}`,
    [windowFromIso, windowToIso, ...settledParams, ...extParams],
  );
  return safeInt(rows[0]?.c) ?? 0;
}

/**
 * Count distinct session_ids that issued `tools/list` within the window. Funnel
 * stage 2.
 *
 * OPS-ACTIVATION-LEAK-FIX-W1 CH2 (Q1-A): PRIMARY source is `funnel_events`
 * (event_type='mcp_tools_list'), emitted at the /mcp POST layer (see
 * tools-list-event.ts). The legacy `request_log` read is kept as a dual-shape
 * 0-FALLBACK only. The prior wave's "P11 confirmed verbatim" claim was wrong —
 * the high-level McpServer answers `tools/list` INTERNALLY, so it never reaches a
 * per-tool handler, is never `logRequest`'d, and `request_log` has 0 'tools/list'
 * rows ALL-TIME (the source of the historical 0.000% artifact; see audits/
 * OPS-ACTIVATION-LEAK-FIX-W1-endpoint-truth.md P1). We prefer funnel_events; only
 * if that query throws do we fall back to request_log (which returns 0 in
 * practice) so the function never regresses to null.
 */
async function getMcpToolsListSessionCount(
  windowFromIso: string,
  windowToIso: string,
): Promise<number | null> {
  // Primary: the CH2 funnel_events capture path.
  try {
    const rows = await dbQuery<{ c: number | string }>(
      `SELECT COUNT(DISTINCT session_id) AS c
         FROM funnel_events
        WHERE event_type = 'mcp_tools_list'
          AND ts >= ? AND ts <= ?`,
      [windowFromIso, windowToIso],
    );
    return safeInt(rows[0]?.c) ?? 0;
  } catch {
    // Dual-shape 0-fallback: the legacy request_log read (returns 0 in practice).
  }
  const rows = await dbQuery<{ c: number | string }>(
    `SELECT COUNT(DISTINCT session_id) AS c
       FROM request_log
      WHERE tool_name = 'tools/list'
        AND timestamp >= ? AND timestamp <= ?`,
    [windowFromIso, windowToIso],
  );
  return safeInt(rows[0]?.c) ?? 0;
}

/**
 * OPS-ACTIVATION-LEAK-FIX-W1 CH2 — identity-tier coverage over the per-session
 * `mcp_connect` events in the window. Reports how stitchable the attributable
 * funnel is (honest cookieless reporting): `identified` (track-token, reliably
 * cross-request joinable), `fallback` (ipHash, may over-merge NAT'd clients),
 * `anonymous` (uuid, unstitchable). `coverage_pct` = identified / total, the
 * fraction we can confidently stitch by a stable token. Additive / NON-stage —
 * does NOT touch CANONICAL_STAGE_ORDER. Events that predate CH2 (no identity_tier
 * in meta_json) are EXCLUDED from all buckets (counted as neither — they are not
 * silently bucketed as 'anonymous'), so the field reads 0/0/0/null until labeled
 * traffic flows rather than mislabeling history. Fail-open: returns all-null on
 * query error (pushes a warning).
 */
async function getIdentityCoverage(
  windowFromIso: string,
  windowToIso: string,
  warnings: string[],
): Promise<{ identified: number | null; fallback: number | null; anonymous: number | null; coverage_pct: number | null }> {
  try {
    const rows = await dbQuery<{ session_id: string | null; meta_json: string | null }>(
      `SELECT session_id, meta_json
         FROM funnel_events
        WHERE event_type = 'mcp_connect'
          AND ts >= ? AND ts <= ?`,
      [windowFromIso, windowToIso],
    );
    // One connect row per session (deduped at emit via shouldEmitConnect), but
    // guard anyway: a session's tier is taken from its FIRST labeled connect.
    const tierBySession = new Map<string, string>();
    for (const r of rows) {
      if (!r.session_id) continue;
      if (tierBySession.has(r.session_id)) continue;
      let tier: string | null = null;
      try {
        const m = r.meta_json ? (JSON.parse(r.meta_json) as Record<string, unknown>) : {};
        if (typeof m.identity_tier === 'string') tier = m.identity_tier;
      } catch {
        /* malformed meta → unlabeled */
      }
      if (tier === 'token' || tier === 'fallback' || tier === 'anon') {
        tierBySession.set(r.session_id, tier);
      }
    }
    let identified = 0;
    let fallback = 0;
    let anonymous = 0;
    for (const tier of tierBySession.values()) {
      if (tier === 'token') identified += 1;
      else if (tier === 'fallback') fallback += 1;
      else anonymous += 1;
    }
    const total = identified + fallback + anonymous;
    return {
      identified,
      fallback,
      anonymous,
      coverage_pct: total > 0 ? identified / total : null,
    };
  } catch (err) {
    warnings.push(
      `identity_coverage query failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return { identified: null, fallback: null, anonymous: null, coverage_pct: null };
  }
}

/**
 * OPS-ACTIVATION-LEAK-FIX-W1 CH3 — cleaned `by_authenticity` denominator over the
 * SERVER-SIDE `mcp_connect` base (Q3: npm `install` is structurally un-cleanable —
 * the registry returns counts only, no per-download UA/IP — so the cleaned funnel
 * sits on mcp_connect, NOT install). Additive / NON-stage: the 14-stage funnel +
 * its 13 retentions stay byte-stable; this reports the "true activation" rate
 * ALONGSIDE the historical `install_to_first_call`.
 *
 *   raw_denominator      = distinct sessions that connected (== by_source connects).
 *   automated_count      = of those, distinct sessions the canonical classifyTraffic()
 *                          tagged automated (is_automated=true in any connect's meta).
 *   human_denominator    = raw − automated (raw ≤-invariant: human ≤ raw).
 *   human_first_call_pct = of HUMAN connect sessions, the fraction that made a real
 *                          tool call (agent_sessions.call_count ≥ 1 — `tools/list` /
 *                          handshake-only never count). This is the cleaned activation.
 *
 * Connects predating CH3 (no `is_automated` in meta) default to HUMAN here — unproven
 * ≠ automated ("never drop real agents"); the cleaned rate sharpens as tagging rolls
 * out. (Contrast identity_coverage, which EXCLUDES unlabeled rows — it measures
 * explicit labeling, this measures automated-vs-human with a human default.) The
 * join is valid because `mcp_connect.session_id` and `agent_sessions.session_id` both
 * derive from the ONE resolveSessionIdentity id (CH2). Fail-open: null on error.
 */
async function getByAuthenticity(
  windowFromIso: string,
  windowToIso: string,
  windowFromMs: number,
  windowToMs: number,
  warnings: string[],
): Promise<{ raw_denominator: number | null; human_denominator: number | null; automated_count: number | null; human_first_call_pct: number | null } | null> {
  try {
    const connectRows = await dbQuery<{ session_id: string | null; meta_json: string | null }>(
      `SELECT session_id, meta_json
         FROM funnel_events
        WHERE event_type = 'mcp_connect'
          AND ts >= ? AND ts <= ?`,
      [windowFromIso, windowToIso],
    );
    if (connectRows.length === 0) {
      return { raw_denominator: 0, human_denominator: 0, automated_count: 0, human_first_call_pct: null };
    }
    // Dedup by session; a session is automated if ANY of its connect rows tagged it.
    const sessionAutomated = new Map<string, boolean>();
    for (const r of connectRows) {
      if (!r.session_id) continue;
      let automated = sessionAutomated.get(r.session_id) ?? false;
      try {
        const m = r.meta_json ? (JSON.parse(r.meta_json) as Record<string, unknown>) : {};
        if (m.is_automated === true) automated = true;
      } catch {
        /* malformed meta → leave as-is (defaults human) */
      }
      sessionAutomated.set(r.session_id, automated);
    }
    const raw = sessionAutomated.size;
    let automatedCount = 0;
    const humanSessions = new Set<string>();
    for (const [sid, automated] of sessionAutomated) {
      if (automated) automatedCount += 1;
      else humanSessions.add(sid);
    }
    // Real-call set: same definition as first_call (agent_sessions, call_count ≥ 1).
    const realCall = new Set<string>();
    try {
      const sessRows = await dbQuery<{ session_id: string | null }>(
        `SELECT session_id
           FROM agent_sessions
          WHERE first_seen >= ? AND first_seen <= ?
            AND call_count >= 1`,
        [windowFromMs, windowToMs],
      );
      for (const r of sessRows) if (r.session_id) realCall.add(r.session_id);
    } catch (err) {
      warnings.push(
        `by_authenticity agent_sessions join failed (human_first_call_pct may read 0): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    let humanWithCall = 0;
    for (const sid of humanSessions) if (realCall.has(sid)) humanWithCall += 1;
    const humanDenom = humanSessions.size;
    return {
      raw_denominator: raw,
      human_denominator: humanDenom,
      automated_count: automatedCount,
      human_first_call_pct: humanDenom > 0 ? humanWithCall / humanDenom : null,
    };
  } catch (err) {
    warnings.push(
      `by_authenticity query failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

/**
 * ATTRIBUTION-CONNECTION-SRC-W1: per-acquisition-source breakdown for `by_source`.
 *
 * Portable (no backend-specific JSON SQL): fetch the deduped `mcp_connect` rows
 * + their `meta_json` (parsed in JS) and the in-window `agent_sessions`
 * (session_id + tiers_seen), then aggregate. `first_call` / `conversion` reuse
 * the EXACT same tables + tier-LIKE definition the canonical `first_call` +
 * `paid_upgrade` stages use (single-derivation rule) — never a fabricated join.
 * Connect rows are deduped by session_id (first source wins). Bounded: connects
 * are ~1/session (in-memory LRU at capture) and agent_sessions is window-scoped.
 * Fail-open: returns null + pushes a warning on error.
 */
async function getBySourceBreakdown(
  windowFromIso: string,
  windowToIso: string,
  windowFromMs: number,
  windowToMs: number,
  warnings: string[],
): Promise<FunnelSnapshot['by_source']> {
  try {
    const connectRows = await dbQuery<{ session_id: string | null; meta_json: string | null }>(
      `SELECT session_id, meta_json
         FROM funnel_events
        WHERE event_type = 'mcp_connect'
          AND ts >= ? AND ts <= ?`,
      [windowFromIso, windowToIso],
    );
    if (connectRows.length === 0) return [];

    // Tool-call + paid session sets (same definitions as first_call / paid_upgrade).
    const firstCallSet = new Set<string>();
    const paidSet = new Set<string>();
    try {
      const sessRows = await dbQuery<{ session_id: string | null; tiers_seen: string | null }>(
        `SELECT session_id, tiers_seen
           FROM agent_sessions
          WHERE first_seen >= ? AND first_seen <= ?`,
        [windowFromMs, windowToMs],
      );
      for (const r of sessRows) {
        if (!r.session_id) continue;
        firstCallSet.add(r.session_id);
        const t = (r.tiers_seen ?? '').toLowerCase();
        if (
          t.includes('starter') ||
          t.includes('pro') ||
          t.includes('enterprise') ||
          t.includes('x402')
        ) {
          paidSet.add(r.session_id);
        }
      }
    } catch (err) {
      warnings.push(
        `by_source agent_sessions join failed (first_call/conversion may read 0): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const seen = new Set<string>(); // dedupe connect rows by session_id
    const agg = new Map<
      string,
      { connects: number; deterministic: number; first_call: number; conversion: number }
    >();
    for (const row of connectRows) {
      const sid = row.session_id;
      if (!sid || seen.has(sid)) continue;
      seen.add(sid);
      let source = 'unknown';
      let confidence = 'unknown';
      try {
        const m = row.meta_json ? (JSON.parse(row.meta_json) as Record<string, unknown>) : {};
        if (typeof m.source === 'string' && m.source.length > 0) source = m.source;
        if (typeof m.source_confidence === 'string') confidence = m.source_confidence;
      } catch {
        /* malformed meta → unknown/unknown */
      }
      const a = agg.get(source) ?? { connects: 0, deterministic: 0, first_call: 0, conversion: 0 };
      a.connects += 1;
      if (confidence === 'deterministic') a.deterministic += 1;
      if (firstCallSet.has(sid)) a.first_call += 1;
      if (paidSet.has(sid)) a.conversion += 1;
      agg.set(source, a);
    }

    return [...agg.entries()]
      .map(([source, a]) => ({ source, ...a }))
      .sort((x, y) => y.connects - x.connects || x.source.localeCompare(y.source));
  } catch (err) {
    warnings.push(
      `by_source breakdown query failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

/** One `funnel_events` row as the wall aggregator needs it. */
export interface QuotaWallRow {
  event_type: string;
  session_id: string | null;
  meta_json: string | null;
}

/** Per-bucket counts for one population. */
export interface QuotaWallCounts {
  sessions: Record<QuotaWallBucket, number>;
  rows: Record<QuotaWallBucket, number>;
  /** Sessions in >1 bucket — why `sessions` does NOT sum to `distinct_sessions`. */
  multi_bucket_sessions: number;
  /** Distinct sessions across ALL buckets — the pooled stage count for this population. */
  distinct_sessions: number;
}

export interface QuotaWallAggregate {
  per_stage: Record<string, QuotaWallCounts>;
  /** Counts over `pooledEventTypes` treated as ONE population (the panel's quota-crossing stage). */
  pooled: QuotaWallCounts;
  /** Rows where the SQL prefilter and the JS classifier disagree — a producer-drift signal. */
  predicate_disagreements: number;
  /** Distinct quota-stage sessions whose id carries an `av_free_` prefix (keyed-vs-keyless evidence). */
  keyed_sessions: number;
  /** Distinct quota-stage sessions seen at all — the denominator for `keyed_sessions`. */
  observed_sessions: number;
}

const emptyBucketCounts = (): Record<QuotaWallBucket, number> => ({ daily: 0, monthly: 0, unknown: 0 });

/**
 * THE ONE aggregation of quota rows into wall buckets. Pure, so both readers share not just the
 * classifier but the whole reduction: the weekly snapshot (`getQuotaWallSplit`) and the
 * `/dashboard/funnel` agent funnel (`getAgentFunnel` in `funnel-scoreboard.ts`).
 *
 * The two callers pass DIFFERENT row sets on purpose — the dashboard's `all` window is all-time
 * while the snapshot's is capped at 90 days — so the windows are stated rather than shared. What
 * must not differ is how a row becomes a bucket, and that is this function.
 *
 * `pooledEventTypes` is the subset treated as one population; the panel's quota-crossing stage is
 * `quota_hit_hard ∪ quota_hit_block`, matching the canonical stage query exactly so a cell is
 * comparable to the stage it splits.
 */
export function aggregateQuotaWallRows(
  rows: readonly QuotaWallRow[],
  eventTypes: readonly string[],
  pooledEventTypes: readonly string[],
): QuotaWallAggregate {
  const stageBuckets = new Map<string, Map<string, Set<QuotaWallBucket>>>();
  const stageRows = new Map<string, Record<QuotaWallBucket, number>>();
  for (const et of eventTypes) {
    stageBuckets.set(et, new Map());
    stageRows.set(et, emptyBucketCounts());
  }
  const pooledBuckets = new Map<string, Set<QuotaWallBucket>>();
  const pooledRows = emptyBucketCounts();
  const pooled = new Set(pooledEventTypes);

  let predicateDisagreements = 0;
  let keyedSessions = 0;
  const observed = new Set<string>();

  for (const r of rows) {
    const rowCounts = stageRows.get(r.event_type);
    if (!rowCounts) continue; // outside the declared stage set
    const bucket = classifyQuotaWall(r.meta_json);
    rowCounts[bucket] += 1;
    if (!quotaWallPredicatesAgree(r.meta_json)) predicateDisagreements += 1;
    if (pooled.has(r.event_type)) pooledRows[bucket] += 1;
    if (!r.session_id) continue;
    const seen = stageBuckets.get(r.event_type)!;
    (seen.get(r.session_id) ?? seen.set(r.session_id, new Set()).get(r.session_id)!).add(bucket);
    if (pooled.has(r.event_type)) {
      (pooledBuckets.get(r.session_id) ?? pooledBuckets.set(r.session_id, new Set()).get(r.session_id)!).add(bucket);
    }
    if (!observed.has(r.session_id)) {
      observed.add(r.session_id);
      if (r.session_id.startsWith('av_free_')) keyedSessions += 1;
    }
  }

  const summarize = (
    buckets: Map<string, Set<QuotaWallBucket>>,
    rowCounts: Record<QuotaWallBucket, number>,
  ): QuotaWallCounts => {
    const sessions = emptyBucketCounts();
    let multi = 0;
    for (const seen of buckets.values()) {
      for (const b of seen) sessions[b] += 1;
      if (seen.size > 1) multi += 1;
    }
    return { sessions, rows: rowCounts, multi_bucket_sessions: multi, distinct_sessions: buckets.size };
  };

  const perStage: Record<string, QuotaWallCounts> = {};
  for (const et of eventTypes) perStage[et] = summarize(stageBuckets.get(et)!, stageRows.get(et)!);

  return {
    per_stage: perStage,
    pooled: summarize(pooledBuckets, pooledRows),
    predicate_disagreements: predicateDisagreements,
    keyed_sessions: keyedSessions,
    observed_sessions: observed.size,
  };
}

/**
 * The wall MIX — what share of walled sessions hit each wall.
 *
 * `unknown` is excluded from the numerator AND the denominator, and `excluded_unknown` records
 * how many that cost. A rate silently diluted by pre-cutover rows looks fine and is wrong: it
 * would drift purely as history ages out of the window, with no change in caller behaviour.
 *
 * Pure, and shared by both readers so the exclusion cannot be implemented twice and differently.
 */
export interface QuotaWallMix {
  daily_pct: number | null;
  monthly_pct: number | null;
  /** daily + monthly. `unknown` is NOT in here — that is the whole point. */
  denominator: number;
  excluded_unknown: number;
  denominator_note: string;
}

export function computeQuotaWallMix(sessions: Record<QuotaWallBucket, number>): QuotaWallMix {
  const denominator = sessions.daily + sessions.monthly;
  return {
    daily_pct: denominator > 0 ? sessions.daily / denominator : null,
    monthly_pct: denominator > 0 ? sessions.monthly / denominator : null,
    denominator,
    excluded_unknown: sessions.unknown,
    denominator_note:
      'denominator = daily + monthly distinct sessions; `unknown` (pre-discriminator rows) is ' +
      'excluded from BOTH numerator and denominator',
  };
}

/**
 * Per-stage wall split for ONE quota stage. Counts only — no rates.
 *
 * Rates and the `n<30` guard deliberately live in `funnel-scoreboard.ts`, beside the
 * `lowConfidence()` threshold that already exists there. Defining a second `30` here would be
 * two homes for one threshold, and the pair would drift.
 */
export interface QuotaWallStageSplit {
  event_type: string;
  /**
   * DISTINCT sessions per bucket — the RATE basis, and the same unit as the canonical
   * `COUNT(DISTINCT session_id)` quota stages, so a cell is comparable to its stage.
   */
  sessions: Record<QuotaWallBucket, number>;
  /**
   * Raw event ROWS per bucket. VOLUME ONLY, never a rate denominator: rows are not
   * independent — a handful of sessions produce tens of thousands of block rows — so a
   * row-based rate reports the pacing of a few callers as if it were a population.
   */
  rows: Record<QuotaWallBucket, number>;
  /**
   * Sessions appearing in MORE THAN ONE bucket (e.g. hit the daily wall on one day and the
   * monthly wall later). The buckets therefore do NOT sum to the stage total, and that is a
   * fact about callers rather than a defect — rendered so an operator never reads the
   * difference as a bug.
   */
  multi_bucket_sessions: number;
  /**
   * ALL-TIME, data-derived bounds on when this stage began carrying its discriminator. A
   * property of the PRODUCER, so it is never window-scoped.
   *
   * `absent_until` is the latest row carrying NO discriminator — the LOWER bound.
   * `live_since` is the earliest row carrying one — the UPPER bound.
   *
   * The true cutover lies between them. For a sparse stage the gap can be long, because the
   * first row is a function of TRAFFIC, not of the deploy: the code can ship hours or days
   * before a caller next trips that wall. Reporting `live_since` alone as "the cutover" would
   * present a traffic accident as a deploy fact.
   */
  discriminator_cutover: { absent_until: string | null; live_since: string | null };
  /**
   * True when the requested window opens at or before `absent_until`, i.e. the window still
   * contains pre-discriminator rows. Cohort-maturity for this cell: a rate over such a window
   * is diluted by rows that never could have carried a wall, so the panel suppresses it.
   */
  window_predates_cutover: boolean;
}

/** A question the panel is asked but CANNOT derive. Rendered, never omitted. */
export interface QuotaWallPending {
  id: string;
  question: string;
  blocker: string;
  evidence: string;
}

export interface QuotaWallSplit {
  stages: QuotaWallStageSplit[];
  /**
   * Counts over `POOLED_QUOTA_WALL_EVENT_TYPES` treated as ONE population — the panel's
   * quota-crossing stage.
   *
   * This exists because per-stage counts CANNOT be summed into it. A session that trips
   * `quota_hit_hard` and then `quota_hit_block` on the same wall is one distinct session in the
   * pooled cell and appears in BOTH stage rows, so summing double-counts it. Measured live
   * 2026-08-22: summing gave daily 20 / monthly 7 against a pooled stage of 13, and the panel's
   * own overlap note is what made the contradiction visible. Deriving it a second time is what
   * went wrong; `aggregateQuotaWallRows` already computes it once, correctly, and every consumer
   * projects from that.
   */
  pooled: QuotaWallCounts;
  /**
   * `free_key_claimed` — the identity-capture signal. Additive / NON-stage (absent from
   * CANONICAL_STAGE_ORDER, so the 14-stage funnel and its 13 retentions stay byte-stable).
   */
  claim: {
    claims: number;
    with_inherited_usage: number;
    inherited_usage_total: number | null;
    inherited_usage_max: number | null;
    first_claim_at: string | null;
  };
  pending: QuotaWallPending[];
  unit_note: string;
  cutover_note: string;
}

/**
 * OPS-QUOTA-FUNNEL-WALL-SPLIT-W1 — split each quota stage by the `meta.limit` discriminator
 * that `funnel_events` has carried on the refusal path since the flat-billing arc and that
 * nothing has ever read.
 *
 * A wall that clears at midnight and a wall that clears in weeks are different facts about a
 * caller; averaging them into one number is what this exists to end. Three buckets, `unknown`
 * first-class among them.
 *
 * Portable, following `getBySourceBreakdown` directly: select the window's rows and classify
 * in JS via the ONE `classifyQuotaWall`. No backend-specific JSON SQL — PG-only operators
 * break the SQLite lane. Fail-open: null + a warning, never a throw on a serving path.
 */
export type QuotaWallQueryFn = <T>(sql: string, params?: unknown[]) => Promise<T[]>;

export async function buildQuotaWallSplit(
  query: QuotaWallQueryFn,
  windowFromIso: string,
  windowToIso: string,
  warnings: string[],
): Promise<QuotaWallSplit | null> {
  const eventTypes = [...QUOTA_WALL_EVENT_TYPES];
  const placeholders = eventTypes.map(() => '?').join(', ');
  try {
    const rows = await query<{ event_type: string; session_id: string | null; meta_json: string | null }>(
      `SELECT event_type, session_id, meta_json
         FROM funnel_events
        WHERE event_type IN (${placeholders})
          AND ts >= ? AND ts <= ?`,
      [...eventTypes, windowFromIso, windowToIso],
    );

    // ALL-TIME cutover bounds. One grouped aggregate rather than dragging every historical row
    // into JS; `QUOTA_WALL_PRESENT_SQL` is a prefilter and `predicateDisagreements` below keeps
    // it honest against the JS classifier on every row we DO parse.
    const bounds = new Map<string, { absent_until: string | null; live_since: string | null }>();
    try {
      const boundRows = await query<{ event_type: string; live_since: unknown; absent_until: unknown }>(
        `SELECT event_type,
                MIN(CASE WHEN ${QUOTA_WALL_PRESENT_SQL} THEN ts END) AS live_since,
                MAX(CASE WHEN ${QUOTA_WALL_PRESENT_SQL} THEN NULL ELSE ts END) AS absent_until
           FROM funnel_events
          WHERE event_type IN (${placeholders})
          GROUP BY event_type`,
        [...eventTypes],
      );
      for (const r of boundRows) {
        bounds.set(r.event_type, {
          absent_until: tsToIso(r.absent_until),
          live_since: tsToIso(r.live_since),
        });
      }
    } catch (err) {
      warnings.push(
        `quota_wall_split cutover bounds failed (cutovers report null): ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    // ONE aggregation, shared with `getAgentFunnel` — see `aggregateQuotaWallRows`.
    const agg = aggregateQuotaWallRows(rows, eventTypes, POOLED_QUOTA_WALL_EVENT_TYPES);

    if (agg.predicate_disagreements > 0) {
      // A row the SQL prefilter and the JS classifier disagree about means the cutover bounds
      // and the buckets describe different populations — most likely a producer emitting a
      // THIRD wall value. Reported loudly; never absorbed into a bucket.
      warnings.push(
        `quota_wall_split: SQL prefilter and classifyQuotaWall disagreed on ${agg.predicate_disagreements} row(s) — ` +
          `cutover bounds may not describe the same population as the buckets (new meta.limit value?)`,
      );
    }

    const stages: QuotaWallStageSplit[] = eventTypes.map((et) => {
      const counts = agg.per_stage[et];
      const cutover = bounds.get(et) ?? { absent_until: null, live_since: null };
      return {
        event_type: et,
        sessions: counts.sessions,
        rows: counts.rows,
        multi_bucket_sessions: counts.multi_bucket_sessions,
        discriminator_cutover: cutover,
        window_predates_cutover:
          cutover.absent_until !== null && windowFromIso <= cutover.absent_until,
      };
    });

    return {
      stages,
      pooled: agg.pooled,
      claim: await getClaimStage(query, windowFromIso, windowToIso, warnings),
      pending: [
        {
          id: 'keyed_vs_keyless',
          question: 'Do callers who CLAIMED a free key hit the wall differently from anonymous ones?',
          blocker:
            '`funnel_events.session_id` never carries an `av_free_` key — it is the resolved analytics ' +
            'identity (track token / ipHash / uuid), which is a different namespace from the quota key. ' +
            'There is no join from a walled session to a claimed key.',
          evidence:
            `measured live this window: ${agg.keyed_sessions} of ${agg.observed_sessions} distinct quota-stage ` +
            'sessions carry an `av_free_` prefix',
        },
        {
          id: 'wall_to_paid',
          question: 'Does a daily wall convert to payment at a different rate than a monthly one?',
          blocker:
            '`processed_x402_payments` carries no `session_id` (nonce · tool · amount · created_at · ' +
            'payer_wallet · settlement_state · rail · settlement_ref), so a payment cannot be attributed ' +
            'to the wall that preceded it. The existing quota→paid rate is already unit-approximate ' +
            '(walled SESSIONS vs paying WALLETS); splitting it by wall would multiply that approximation ' +
            'rather than resolve it.',
          evidence: 'structural — the join column does not exist on either side',
        },
      ],
      unit_note:
        'sessions = DISTINCT session_id (the rate basis, same unit as the canonical stages). rows = raw ' +
        'event count, VOLUME ONLY — never a rate denominator, because a handful of sessions produce most ' +
        'rows. Buckets do NOT sum to the stage total: a session that hits both walls is counted in both ' +
        '(see multi_bucket_sessions).',
      cutover_note:
        'Each stage carries its OWN bounds, derived from data, never a shared deploy timestamp. The true ' +
        'cutover lies between absent_until and live_since; live_since is traffic-bounded (the first caller ' +
        'to trip that wall after the deploy), so it is an upper bound and not the deploy instant.',
    };
  } catch (err) {
    warnings.push(
      `quota_wall_split query failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

/**
 * `free_key_claimed` — the claim stage. It had no producer when this split was first specced;
 * `deferred-signup.ts` now emits it with `{ inherited_from, inherited_usage }`.
 *
 * `inherited_usage` is what a claim COSTS: the metered calls a claimed key inherits from the
 * anonymous bucket it aliases. Reported as a total and a max rather than a mean, because at
 * single-digit n a mean reads like a population statistic.
 */
async function getClaimStage(
  query: QuotaWallQueryFn,
  windowFromIso: string,
  windowToIso: string,
  warnings: string[],
): Promise<QuotaWallSplit['claim']> {
  const empty = {
    claims: 0,
    with_inherited_usage: 0,
    inherited_usage_total: null as number | null,
    inherited_usage_max: null as number | null,
    first_claim_at: null as string | null,
  };
  try {
    const rows = await query<{ meta_json: string | null }>(
      `SELECT meta_json
         FROM funnel_events
        WHERE event_type = 'free_key_claimed'
          AND ts >= ? AND ts <= ?`,
      [windowFromIso, windowToIso],
    );
    let total = 0;
    let max: number | null = null;
    let withUsage = 0;
    for (const r of rows) {
      let usage: unknown;
      try {
        const m = r.meta_json ? (JSON.parse(r.meta_json) as Record<string, unknown>) : {};
        usage = m.inherited_usage;
      } catch {
        /* malformed meta → no usage recorded for this claim */
      }
      if (typeof usage === 'number' && Number.isFinite(usage)) {
        withUsage += 1;
        total += usage;
        max = max === null ? usage : Math.max(max, usage);
      }
    }
    // ALL-TIME first claim — this stage's own cutover instant, on the same footing as the
    // three quota stages' bounds and derived the same way, from data.
    let firstClaimAt: string | null = null;
    try {
      const firstRows = await query<{ first_claim_at: unknown }>(
        `SELECT MIN(ts) AS first_claim_at FROM funnel_events WHERE event_type = 'free_key_claimed'`,
        [],
      );
      firstClaimAt = tsToIso(firstRows[0]?.first_claim_at);
    } catch (err) {
      warnings.push(
        `claim stage first_claim_at failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return {
      claims: rows.length,
      with_inherited_usage: withUsage,
      inherited_usage_total: withUsage > 0 ? total : null,
      inherited_usage_max: max,
      first_claim_at: firstClaimAt,
    };
  } catch (err) {
    warnings.push(`claim stage query failed: ${err instanceof Error ? err.message : String(err)}`);
    return empty;
  }
}

/**
 * Spawn `sqlite3` CLI against the bot's read-only SQLite DB. Used for
 * stages 10 (tg_bot_start = subscribers row created) + 12
 * (tg_bot_watchlist_add = watchlists row created) which don't emit
 * alerts.log lines.
 *
 * Returns null when bot DB is unreachable (typical for local dev — caller
 * pushes a warning). Hetzner production has sqlite3 in `/usr/bin/sqlite3`
 * by default; the bot DB is at `/var/lib/algovault-bot/state.db`.
 */
function readBotSqliteCount(
  table: 'subscribers' | 'watchlists',
  windowFromIso: string,
  windowToIso: string,
  warnings: string[],
): number | null {
  if (!fs.existsSync(BOT_SQLITE_PATH)) {
    warnings.push(`bot SQLite ${BOT_SQLITE_PATH} not found — stage ${table === 'subscribers' ? 'tg_bot_start' : 'tg_bot_watchlist_add'} reports null`);
    return null;
  }
  try {
    // Both tables have `created_at` per bot's db.py schema (subscribers:
    // L36 default datetime('now'); watchlists: assumed same convention).
    // Use distinct counter for watchlists (one row per coin/tf/exchange
    // per user; want distinct chat_ids for funnel cohort sizing).
    const sql = table === 'subscribers'
      ? `SELECT COUNT(*) FROM subscribers WHERE created_at >= '${windowFromIso}' AND created_at <= '${windowToIso}';`
      : `SELECT COUNT(DISTINCT chat_id) FROM watchlists WHERE created_at >= '${windowFromIso}' AND created_at <= '${windowToIso}';`;
    const result = execSync(`sqlite3 -readonly ${BOT_SQLITE_PATH} "${sql}"`, {
      encoding: 'utf-8',
      timeout: 5000,
    }).trim();
    const n = Number(result);
    return Number.isFinite(n) ? n : 0;
  } catch (err) {
    warnings.push(
      `bot SQLite ${table} count failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

/**
 * Grep `/var/log/algovault-bot/alerts.log` JSON-line entries matching a
 * specific event_type within the window. Used for stages 11
 * (tg_bot_first_command) + 13 (tg_bot_quota_hit) per Q-C Option α —
 * bot's `log_alert_event()` writes structured JSON lines to this file.
 *
 * Returns null when alerts.log is unreachable (typical for local dev).
 *
 * Note: file may be logrotated (8-week / weekly per
 * `/etc/logrotate.d/algovault-bot`); we only grep the active log file
 * — events older than ~1 week may be in rotated .gz files but our
 * default snapshot window is 14 days so we may miss events from days
 * 8-14. Per Q-C Option α tradeoff documented in plan file; acceptable.
 */
function readAlertsLogEventCount(
  eventType: string,
  windowFromIso: string,
  windowToIso: string,
  warnings: string[],
): number | null {
  if (!fs.existsSync(BOT_ALERTS_LOG_PATH)) {
    warnings.push(`bot alerts.log ${BOT_ALERTS_LOG_PATH} not found — stage ${eventType} reports null`);
    return null;
  }
  try {
    const raw = fs.readFileSync(BOT_ALERTS_LOG_PATH, 'utf-8');
    let count = 0;
    // Iterate line-by-line; the existing log_setup.py emits one JSON
    // object per line via `alerts_logger().info(json.dumps(...))`.
    // Each line: '<datestamp> <pid> <levelname> {"ts":"...","event":"...","..."}'
    // OR (depending on log_setup.py formatter): '{"ts":"...","event":"...","..."}'
    // Try to extract a JSON object via { ... } regex anchored on `"event"`.
    const lines = raw.split('\n');
    for (const line of lines) {
      if (!line.includes(`"event": "${eventType}"`) && !line.includes(`"event":"${eventType}"`)) continue;
      // Try to extract a JSON object from the line for the `ts` field.
      const jsonStart = line.indexOf('{');
      if (jsonStart < 0) continue;
      try {
        const obj = JSON.parse(line.slice(jsonStart));
        const tsStr = typeof obj.ts === 'string' ? obj.ts : null;
        if (!tsStr) continue;
        if (tsStr >= windowFromIso && tsStr <= windowToIso) count += 1;
      } catch {
        continue; // malformed line; skip
      }
    }
    return count;
  } catch (err) {
    warnings.push(
      `alerts.log read for ${eventType} failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

/**
 * Fetch NPM download count from registry stats API for the window.
 * Stage 1 (npm_install). Failure-tolerant; returns null on network /
 * parse error + pushes warning. NPM stats API endpoint:
 *   https://api.npmjs.org/downloads/range/YYYY-MM-DD:YYYY-MM-DD/<pkg>
 * Returns: { downloads: [{day: 'YYYY-MM-DD', downloads: N}, ...], package, start, end }
 * We sum the daily counts for the window.
 *
 * NPM dates are inclusive YYYY-MM-DD. We convert ISO timestamps to dates;
 * for sub-day windows (window < 24h), this rounds to nearest day boundary
 * which may slightly over-count vs the exact ISO range. Acceptable for
 * funnel-snapshot use case (weekly cadence).
 */
async function fetchNpmDownloadCount(
  windowFromIso: string,
  windowToIso: string,
  warnings: string[],
): Promise<number | null> {
  try {
    const fromDate = windowFromIso.slice(0, 10); // YYYY-MM-DD
    const toDate = windowToIso.slice(0, 10);
    const url = `https://api.npmjs.org/downloads/range/${fromDate}:${toDate}/${NPM_PACKAGE_NAME}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);
    let response;
    try {
      response = await fetch(url, { signal: controller.signal });
    } finally {
      clearTimeout(timeoutId);
    }
    if (!response.ok) {
      warnings.push(`npm registry API returned HTTP ${response.status} for ${NPM_PACKAGE_NAME}`);
      return null;
    }
    const data = (await response.json()) as { downloads?: Array<{ day: string; downloads: number }> };
    if (!data || !Array.isArray(data.downloads)) {
      warnings.push(`npm registry API response missing 'downloads' array for ${NPM_PACKAGE_NAME}`);
      return null;
    }
    let total = 0;
    for (const day of data.downloads) {
      if (typeof day?.downloads === 'number') total += day.downloads;
    }
    return total;
  } catch (err) {
    warnings.push(
      `npm install count fetch failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

// ── Main ──

export async function generateFunnelSnapshot(
  opts: SnapshotOptions = {},
): Promise<FunnelSnapshot> {
  const warnings: string[] = [];

  // Window resolution — produce both ISO strings and epoch millis so we can
  // query request_log (TEXT ISO) and agent_sessions (BIGINT millis) correctly.
  const now = new Date();
  const until = opts.until ? new Date(opts.until) : now;
  const from = opts.since
    ? new Date(opts.since)
    : new Date(until.getTime() - (opts.days ?? 14) * 86_400_000);

  if (Number.isNaN(from.getTime())) {
    throw new Error(`Invalid --since date: ${opts.since}`);
  }
  if (Number.isNaN(until.getTime())) {
    throw new Error(`Invalid --until date: ${opts.until}`);
  }

  const windowFromIso = from.toISOString();
  const windowToIso = until.toISOString();
  const windowFromMs = from.getTime();
  const windowToMs = until.getTime();

  // ── Connectivity probe — fail fast if the database is unreachable ──
  // This is intentionally NOT wrapped in try/catch. If Postgres is down
  // (ECONNREFUSED, timeout, auth failure), the throw propagates up to the
  // CLI entry point which exits non-zero. Without this probe, the per-query
  // defensive try/catch blocks below would silently degrade every field to
  // null, and the wrapper would commit an all-null snapshot to origin/main.
  // See status.md R5.2 failure-mode test (2026-04-15 15:23 UTC).
  await dbQuery('SELECT 1');

  // ── Sessions totals (agent_sessions) ──

  let sessionsTotal: number | null = null;
  let uniqueIps: number | null = null;
  let newInWindow: number | null = null;
  try {
    const rows = await dbQuery<{ total: number | string; unique_ips: number | string }>(
      `SELECT COUNT(*) AS total,
              COUNT(DISTINCT ip_hash_first) AS unique_ips
         FROM agent_sessions
        WHERE first_seen >= ? AND first_seen <= ?`,
      [windowFromMs, windowToMs],
    );
    sessionsTotal = safeInt(rows[0]?.total) ?? 0;
    uniqueIps = safeInt(rows[0]?.unique_ips) ?? 0;
    newInWindow = sessionsTotal; // "new_in_window" is equivalent under the first_seen filter
  } catch (err) {
    warnings.push(
      `agent_sessions totals query failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // ── Funnel stages (agent_sessions) ──

  let firstCall: number | null = null;
  let secondCall: number | null = null;
  let fifthPlusCall: number | null = null;
  let paidUpgrade: number | null = null;
  let paidUpgradeStripeSessions: number | null = null;
  let paidUpgradeX402Wallets: number | null = null;
  try {
    const rows = await dbQuery<{
      first_call: number | string;
      second_call: number | string;
      fifth_plus_call: number | string;
    }>(
      `SELECT
          SUM(CASE WHEN call_count >= 1 THEN 1 ELSE 0 END) AS first_call,
          SUM(CASE WHEN call_count >= 2 THEN 1 ELSE 0 END) AS second_call,
          SUM(CASE WHEN call_count >= 5 THEN 1 ELSE 0 END) AS fifth_plus_call
        FROM agent_sessions
        WHERE first_seen >= ? AND first_seen <= ?`,
      [windowFromMs, windowToMs],
    );
    firstCall = safeInt(rows[0]?.first_call) ?? 0;
    secondCall = safeInt(rows[0]?.second_call) ?? 0;
    fifthPlusCall = safeInt(rows[0]?.fifth_plus_call) ?? 0;
  } catch (err) {
    warnings.push(
      `agent_sessions funnel query failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Fallback: if agent_sessions has zero rows but we have window data,
  // derive first_call from distinct session_ids in request_log.
  if ((firstCall ?? 0) === 0) {
    try {
      const rows = await dbQuery<{ c: number | string }>(
        `SELECT COUNT(DISTINCT session_id) AS c
           FROM request_log
          WHERE timestamp >= ? AND timestamp <= ?`,
        [windowFromIso, windowToIso],
      );
      const fallbackFirst = safeInt(rows[0]?.c) ?? 0;
      if (fallbackFirst > 0) {
        warnings.push(
          'agent_sessions empty for window — fell back to COUNT(DISTINCT session_id) in request_log for first_call',
        );
        firstCall = fallbackFirst;
      }
    } catch (err) {
      warnings.push(
        `request_log first_call fallback failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // REVENUE-METER-TRUTH-W6 CH5 — the STRIPE arm only. `OR tiers_seen LIKE '%x402%'`
  // used to be a fourth predicate here and was removed: a claim SETS the session tier,
  // so an x402 claim counted as a paid upgrade BY CONSTRUCTION, with no settlement gate
  // anywhere in the path. Fifteen of eighteen lifetime claims never settled.
  //
  // ⚠️ Measured before removing it, so the change is not oversold: the delta TODAY is
  // ZERO. `tiers_seen LIKE '%x402%'` matches 0 of 28,643 sessions all-time — the only
  // values the column has ever held are `internal`, `free`, `starter`, `pro` and their
  // combinations. So this is a LATENT defect being closed, not an active over-count
  // being corrected: the arm would have started inflating the stage the first time a
  // single x402 session appeared. The settled x402 population is now counted by
  // `getSettledX402PayerCount` instead, where the settlement gate can actually apply.
  try {
    const rows = await dbQuery<{ c: number | string }>(
      `SELECT COUNT(*) AS c
         FROM agent_sessions
        WHERE first_seen >= ? AND first_seen <= ?
          AND (
            tiers_seen LIKE '%starter%'
            OR tiers_seen LIKE '%pro%'
            OR tiers_seen LIKE '%enterprise%'
          )`,
      [windowFromMs, windowToMs],
    );
    paidUpgradeStripeSessions = safeInt(rows[0]?.c) ?? 0;
  } catch (err) {
    warnings.push(
      `agent_sessions paid_upgrade query failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // The x402 arm, counted independently because there is no join key to gate it
  // per-session. Its own try/catch: an unavailable payments table must not null out
  // the Stripe arm, which is the one carrying every paid upgrade this business has
  // actually had.
  try {
    paidUpgradeX402Wallets = await getSettledX402PayerCount(windowFromIso, windowToIso);
  } catch (err) {
    warnings.push(
      `processed_x402_payments settled-payer query failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // `paid_upgrade` stays the SUM for backward compatibility with snapshot history;
  // `paid_upgrade_detail` carries the split and its units. Null-preserving: if either
  // arm failed we must not silently report the other as the whole truth.
  paidUpgrade =
    paidUpgradeStripeSessions === null || paidUpgradeX402Wallets === null
      ? null
      : paidUpgradeStripeSessions + paidUpgradeX402Wallets;

  // ── Stick rate ──
  // Compute in JS from two integer counts so we don't have to worry about
  // REAL vs NUMERIC casting differences between SQLite and PostgreSQL.
  const stickRate = ratio(secondCall, sessionsTotal);

  // ── Time to (second) call p50 / p90 ──
  // We use (last_seen - first_seen) for sessions with call_count >= 2 as the
  // proxy for "elapsed time before a second call". Sessions with call_count < 2
  // never had a second call — exclude them.
  let p50 = null as number | null;
  let p90 = null as number | null;
  try {
    const rows = await dbQuery<{ delta_ms: number | string }>(
      `SELECT (last_seen - first_seen) AS delta_ms
         FROM agent_sessions
        WHERE first_seen >= ? AND first_seen <= ?
          AND call_count >= 2`,
      [windowFromMs, windowToMs],
    );
    const deltas = rows
      .map((r) => safeNumber(r.delta_ms))
      .filter((n): n is number => n !== null && n >= 0)
      .sort((a, b) => a - b);
    p50 = percentile(deltas, 0.5);
    p90 = percentile(deltas, 0.9);
  } catch (err) {
    warnings.push(
      `agent_sessions time-to-second-call query failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // ── Tool call distribution (request_log) ──

  const toolCallDistribution = {
    get_trade_signal: 0,
    get_market_regime: 0,
    scan_funding_arb: 0,
    other: 0,
  };
  try {
    const rows = await dbQuery<{ tool_name: string | null; c: number | string }>(
      `SELECT tool_name, COUNT(*) AS c
         FROM request_log
        WHERE timestamp >= ? AND timestamp <= ?
        GROUP BY tool_name`,
      [windowFromIso, windowToIso],
    );
    for (const row of rows) {
      const count = safeInt(row.c) ?? 0;
      const name = row.tool_name ?? '';
      if (name === 'get_trade_signal') toolCallDistribution.get_trade_signal += count;
      else if (name === 'get_market_regime') toolCallDistribution.get_market_regime += count;
      else if (name === 'scan_funding_arb') toolCallDistribution.scan_funding_arb += count;
      else toolCallDistribution.other += count;
    }
  } catch (err) {
    warnings.push(
      `request_log tool_call_distribution query failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // ── HOLD rate on get_trade_signal ──

  let holdRateGetTradeSignal: number | null = null;
  try {
    const rows = await dbQuery<{ total: number | string; holds: number | string }>(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN verdict = 'HOLD' THEN 1 ELSE 0 END) AS holds
         FROM request_log
        WHERE tool_name = 'get_trade_signal'
          AND timestamp >= ? AND timestamp <= ?`,
      [windowFromIso, windowToIso],
    );
    const total = safeInt(rows[0]?.total) ?? 0;
    const holds = safeInt(rows[0]?.holds) ?? 0;
    holdRateGetTradeSignal = total > 0 ? holds / total : null;
  } catch (err) {
    warnings.push(
      `request_log hold_rate query failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // ── Tier cohort sizes ──
  // Prefer request_log.license_tier (distinct session_id per tier) because
  // agent_sessions.tiers_seen is a comma-separated blob that would double-count
  // sessions that transitioned tiers.

  const tierCohortSizes = {
    free: 0,
    starter: 0,
    pro: 0,
    enterprise: 0,
    x402: 0,
  };
  try {
    const rows = await dbQuery<{ license_tier: string | null; sessions: number | string }>(
      `SELECT license_tier, COUNT(DISTINCT session_id) AS sessions
         FROM request_log
        WHERE timestamp >= ? AND timestamp <= ?
        GROUP BY license_tier`,
      [windowFromIso, windowToIso],
    );
    for (const row of rows) {
      const sessions = safeInt(row.sessions) ?? 0;
      const tier = (row.license_tier ?? '').toLowerCase();
      if (tier === 'free') tierCohortSizes.free += sessions;
      else if (tier === 'starter') tierCohortSizes.starter += sessions;
      else if (tier === 'pro') tierCohortSizes.pro += sessions;
      else if (tier === 'enterprise') tierCohortSizes.enterprise += sessions;
      else if (tier === 'x402') tierCohortSizes.x402 += sessions;
      else if (tier) {
        warnings.push(`unknown license_tier '${tier}' in request_log — ignored`);
      }
    }
  } catch (err) {
    warnings.push(
      `request_log tier_cohort_sizes query failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // ── Conversion ratios (legacy 5-stage; preserved verbatim) ──
  // install is now potentially non-null via npm registry fetch below.
  const conversion = {
    install_to_first_call: null as number | null, // computed AFTER install fetch
    first_to_second: ratio(secondCall, firstCall),
    second_to_fifth: ratio(fifthPlusCall, secondCall),
    fifth_to_paid: ratio(paidUpgrade, fifthPlusCall),
  };

  // ── ACTIVATION-FUNNEL-AUDIT-W1: 11 NEW stage counts ──
  // Each query is failure-tolerant: returns null + pushes warning on error;
  // never throws (would block snapshot commit). Per-stage independence: if
  // one stage fails, others still populate.

  let install: number | null = null;
  try {
    install = await fetchNpmDownloadCount(windowFromIso, windowToIso, warnings);
  } catch (err) {
    warnings.push(`unexpected npm fetch error: ${err instanceof Error ? err.message : String(err)}`);
  }
  // Now that install is potentially non-null, compute install_to_first_call.
  conversion.install_to_first_call = ratio(firstCall, install);

  let mcpToolsList: number | null = null;
  try {
    mcpToolsList = await getMcpToolsListSessionCount(windowFromIso, windowToIso);
  } catch (err) {
    warnings.push(`mcp_tools_list query failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  let quotaHitSoft: number | null = null;
  let quotaHitHard: number | null = null;
  let quotaHitBlock: number | null = null;
  let upgradeCtaClicked: number | null = null;
  // CONVERSION-MEASUREMENT-W1 C1: activation "aha" quality signal (not a stage).
  let firstNonHoldVerdict: number | null = null;
  // LANDING-CONVERSION-TRUST-W1: landing CTA quality signals (NOT stages).
  let trackRecordViewed: number | null = null;
  let landingCtaClicked: number | null = null;
  try {
    quotaHitSoft = await getFunnelEventCount('quota_hit_soft', windowFromIso, windowToIso);
    quotaHitHard = await getFunnelEventCount('quota_hit_hard', windowFromIso, windowToIso);
    quotaHitBlock = await getFunnelEventCount('quota_hit_block', windowFromIso, windowToIso);
    upgradeCtaClicked = await getFunnelEventCount('upgrade_cta_clicked', windowFromIso, windowToIso);
    firstNonHoldVerdict = await getFunnelEventCount('first_non_hold_verdict', windowFromIso, windowToIso);
    trackRecordViewed = await getFunnelEventCount('track_record_viewed', windowFromIso, windowToIso);
    landingCtaClicked = await getFunnelEventCount('landing_cta_clicked', windowFromIso, windowToIso);
  } catch (err) {
    warnings.push(`funnel_events query failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  let stripeCheckoutStarted: number | null = null;
  let intentHuman: number | null = null;
  let intentUnknown: number | null = null;
  try {
    stripeCheckoutStarted = await getCheckoutStartedCount(windowFromIso, windowToIso, 'raw');
    intentHuman = await getCheckoutStartedCount(windowFromIso, windowToIso, 'human');
    intentUnknown = await getCheckoutStartedCount(windowFromIso, windowToIso, 'unknown');
  } catch (err) {
    warnings.push(`signup_attribution checkout-started query failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // FUNNEL-TRUTH-AND-PAID-ATTRIBUTION-W1 CH1 R4 → CH3: abandoned checkout as a real stage. Only
  // the human-classified ones; a crawler-minted Session expiring is not an abandonment, it is the
  // contamination CH1 stopped creating. Pre-CH1 Sessions carry no `classification` in their
  // metadata and are recorded `unknown`, so they never enter this count.
  let checkoutAbandonedHuman: number | null = null;
  try {
    const rows = await dbQuery<{ c: number | string }>(
      `SELECT COUNT(DISTINCT session_id) AS c
         FROM funnel_events
        WHERE event_type = 'checkout_abandoned'
          AND ts >= ? AND ts <= ?`,
      [windowFromIso, windowToIso],
    );
    checkoutAbandonedHuman = safeInt(rows[0]?.c) ?? 0;
  } catch (err) {
    warnings.push(`checkout_abandoned query failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // Bot-side stages (Q-C Option α: alerts.log + bot SQLite).
  const tgBotStart = readBotSqliteCount('subscribers', windowFromIso, windowToIso, warnings);
  const tgBotFirstCommand = readAlertsLogEventCount('tg_bot_first_command', windowFromIso, windowToIso, warnings);
  const tgBotWatchlistAdd = readBotSqliteCount('watchlists', windowFromIso, windowToIso, warnings);
  const tgBotQuotaHit = readAlertsLogEventCount('tg_bot_quota_hit', windowFromIso, windowToIso, warnings);
  // Stage 14: deferred per Q-D Option β (OPS-FUNNEL-STRIPE-PIXEL-W1 follow-up).
  const tgBotUpgradeClicked: number | null = null;

  // ── Compute stage_retentions + weakest_stage_transition ──

  const funnelCounts: Record<string, number | null> = {
    install,
    mcp_tools_list: mcpToolsList,
    first_call: firstCall,
    quota_hit_soft: quotaHitSoft,
    quota_hit_hard: quotaHitHard,
    quota_hit_block: quotaHitBlock,
    upgrade_cta_clicked: upgradeCtaClicked,
    stripe_checkout_started: stripeCheckoutStarted,
    paid_upgrade: paidUpgrade,
    tg_bot_start: tgBotStart,
    tg_bot_first_command: tgBotFirstCommand,
    tg_bot_watchlist_add: tgBotWatchlistAdd,
    tg_bot_quota_hit: tgBotQuotaHit,
    tg_bot_upgrade_clicked: tgBotUpgradeClicked,
  };

  const stageRetentions: Record<string, number | null> = {};
  const stageRatioAnomalies: FunnelSnapshot['stage_ratio_anomalies'] = [];
  let weakestTransition: { from: string; to: string; retention: number | null } | null = null;
  for (let i = 1; i < CANONICAL_STAGE_ORDER.length; i++) {
    const fromKey = CANONICAL_STAGE_ORDER[i - 1];
    const toKey = CANONICAL_STAGE_ORDER[i];
    const fromCount = funnelCounts[fromKey];
    const toCount = funnelCounts[toKey];
    const r = ratio(toCount, fromCount);
    const key = `${fromKey}_to_${toKey}`;
    // REVENUE-METER-TRUTH-W6 CH5 — a retention is a NARROWING. A ratio above 1 says
    // the later stage has MORE sessions than the one it supposedly narrows from, which
    // is not a weak retention, it is not a retention at all: the two stages are
    // siblings fed by different emitters rather than a sequence. Rendering it as
    // "retention: 1.21" invites reading a leak metric backwards.
    //
    // Reported in full rather than clamped or dropped — clamping would fabricate a
    // number and dropping would lose one, so both counts and the raw ratio move to a
    // truthfully-named field. It is also generic: any future non-sequential pair
    // surfaces here instead of quietly rendering above 1.
    if (r !== null && r > 1 && typeof fromCount === 'number' && typeof toCount === 'number') {
      stageRetentions[key] = null;
      stageRatioAnomalies.push({
        from: fromKey,
        to: toKey,
        from_count: fromCount,
        to_count: toCount,
        ratio: r,
        reason:
          `${toKey} exceeds ${fromKey}, so these stages are not sequential — a session can reach ` +
          `${toKey} without ever emitting ${fromKey}. Not a retention; reported here instead.`,
      });
      continue;
    }
    stageRetentions[key] = r;
    // Track minimum non-null retention as the weakest transition.
    if (r !== null && (weakestTransition === null || (weakestTransition.retention !== null && r < weakestTransition.retention))) {
      weakestTransition = { from: fromKey, to: toKey, retention: r };
    }
  }

  // ── Data-quality gate ──
  // Belt-and-suspenders: even if the connectivity probe passed, individual
  // queries might silently return null for structural reasons (wrong table
  // name, schema drift, transient lock timeout). If ALL three critical
  // fields are null, the snapshot is garbage and should not be committed.
  // See status.md R5.2 failure-mode test (2026-04-15 15:23 UTC).
  const criticalNulls = [sessionsTotal, firstCall, holdRateGetTradeSignal]
    .filter((v) => v === null || v === undefined).length;
  if (criticalNulls === 3) {
    throw new Error(
      `Data quality gate failed: all 3 critical fields (sessions.total, funnel.first_call, hold_rate) are null — probable database issue. Warnings: ${warnings.join('; ')}`,
    );
  }

  // ATTRIBUTION-CONNECTION-SRC-W1: per-source breakdown (additive, non-stage).
  const bySource = await getBySourceBreakdown(
    windowFromIso,
    windowToIso,
    windowFromMs,
    windowToMs,
    warnings,
  );

  // OPS-ACTIVATION-LEAK-FIX-W1 CH2: identity-tier coverage (additive, non-stage).
  const identityCoverage = await getIdentityCoverage(windowFromIso, windowToIso, warnings);

  // OPS-ACTIVATION-LEAK-FIX-W1 CH3: cleaned by_authenticity over mcp_connect (additive, non-stage).
  const byAuthenticity = await getByAuthenticity(windowFromIso, windowToIso, windowFromMs, windowToMs, warnings);

  // OPS-QUOTA-FUNNEL-WALL-SPLIT-W1 — additive / NON-stage; `funnel` is untouched.
  const quotaWallSplit = await buildQuotaWallSplit(dbQuery, windowFromIso, windowToIso, warnings);

  return {
    generated_at: new Date().toISOString(),
    window: { from: windowFromIso, to: windowToIso },
    sessions: {
      total: sessionsTotal,
      unique_ips: uniqueIps,
      new_in_window: newInWindow,
    },
    funnel: {
      // Existing 5 (UNCHANGED — backward compat):
      install,
      first_call: firstCall,
      second_call: secondCall,
      fifth_plus_call: fifthPlusCall,
      // QUALITY SIGNAL (CONVERSION-MEASUREMENT-W1 C1) — first BUY/SELL per FREE
      // session; NOT a stage (absent from CANONICAL_STAGE_ORDER/stage_retentions).
      first_non_hold_verdict: firstNonHoldVerdict,
      // QUALITY SIGNALS (LANDING-CONVERSION-TRUST-W1) — landing→track-record + landing→signup.
      track_record_viewed: trackRecordViewed,
      landing_cta_clicked: landingCtaClicked,
      paid_upgrade: paidUpgrade,
      // NEW 11 (ACTIVATION-FUNNEL-AUDIT-W1, 2026-05-28):
      mcp_tools_list: mcpToolsList,
      quota_hit_soft: quotaHitSoft,
      quota_hit_hard: quotaHitHard,
      quota_hit_block: quotaHitBlock,
      upgrade_cta_clicked: upgradeCtaClicked,
      stripe_checkout_started: stripeCheckoutStarted,
      // FUNNEL-TRUTH-AND-PAID-ATTRIBUTION-W1 CH3 — ADD-ONLY. `stripe_checkout_started` above is
      // unchanged (every paid-tier start, whoever made it); these name what is actually human.
      intent_human: intentHuman,
      intent_unknown: intentUnknown,
      intent_raw: stripeCheckoutStarted,
      checkout_abandoned_human: checkoutAbandonedHuman,
      tg_bot_start: tgBotStart,
      tg_bot_first_command: tgBotFirstCommand,
      tg_bot_watchlist_add: tgBotWatchlistAdd,
      tg_bot_quota_hit: tgBotQuotaHit,
      tg_bot_upgrade_clicked: tgBotUpgradeClicked,
    },
    paid_upgrade_detail: {
      stripe_tier_sessions: paidUpgradeStripeSessions,
      x402_settled_wallets: paidUpgradeX402Wallets,
      unit_note:
        'stripe_tier_sessions counts SESSIONS (agent_sessions.tiers_seen, windowed on first_seen epoch-ms); ' +
        'x402_settled_wallets counts DISTINCT EXTERNAL PAYER WALLETS whose payment SETTLED ' +
        '(processed_x402_payments, windowed on created_at, operator self-settlement excluded). ' +
        'The two share no join key, so paid_upgrade is their sum, not a single population. ' +
        `Rails counted: ${LEDGER_RAILS.join(', ')}.`,
    },
    conversion,
    stage_retentions: stageRetentions,
    stage_ratio_anomalies: stageRatioAnomalies,
    weakest_stage_transition: weakestTransition,
    stick_rate: stickRate,
    time_to_first_call_ms: { p50, p90 },
    tool_call_distribution: toolCallDistribution,
    hold_rate_get_trade_signal: holdRateGetTradeSignal,
    tier_cohort_sizes: tierCohortSizes,
    by_source: bySource,
    identity_coverage: identityCoverage,
    by_authenticity: byAuthenticity,
    quota_wall_split: quotaWallSplit,
    warnings,
  };
}

// CLI handler lives at `scripts/funnel-snapshot.ts` (thin wrapper that imports
// generateFunnelSnapshot + parses --days/--since/--until args). The library
// file stays in src/lib/ so the compiled mcp-server can import it from
// `/api/admin/funnel-snapshot` HTTP endpoint.
