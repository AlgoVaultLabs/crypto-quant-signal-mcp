/**
 * H0-C4-MEASURE-CLOSE — always-on activation-funnel scoreboard.
 *
 * The SINGLE exported aggregation every future funnel/awareness wave imports —
 * no more per-wave SQL. Turns the four milestone-gating numbers + a diagnostic
 * intent panel into one standing read: (1) paying subscribers by tier, (2)
 * free-user signups (the labeled Reach→Intent→Accounts micro-funnel), (3)
 * free→paid conversion, (4) retention curve (d7/d14/d30 live; d90 null until
 * the first cohort matures — never rendered as 0). Plus the intent panel
 * (upgrade/landing CTA, quota crossings, tagged-vs-direct traffic).
 *
 * MEASUREMENT-ONLY + MCP-TOOL-SURFACE FROZEN: reads only. Zero tool registration,
 * zero response-envelope, zero version bump. COMPOSES the existing standing infra
 * (generateFunnelSnapshot + subscriber-attribution aggregateProfiles/listSubscriberProfiles
 * + the Stripe price→tier census) rather than re-instrumenting — operator-ratified Q3.
 *
 * Dependency-injected (defaultScoreboardDeps) so the pure derivations are
 * fixture-unit-testable without a DB or Stripe (CLAUDE.md: business logic in an
 * exported module, the route handler a thin shell). Every DB read is fail-open
 * (default-deny to null + a warning — NEVER a silently-favorable number).
 *
 * Cross-backend note: all bucketing (weekly/daily) is done in JS over raw rows —
 * NO date_trunc/interval/::type (SQLite-incompatible; CLAUDE.md dual-backend rule).
 */
import {
  generateFunnelSnapshot,
  buildQuotaWallSplit,
  computeQuotaWallMix,
  POOLED_QUOTA_WALL_EVENT_TYPES,
  QUOTA_WALL_BUCKETS,
  type FunnelSnapshot,
  type QuotaWallBucket,
  type QuotaWallMix,
  type QuotaWallSplit,
} from './funnel-snapshot.js';
import { dbQuery } from './performance-db.js';
import {
  listSubscriberProfiles,
  aggregateProfiles,
  type SubscriberProfileRow,
} from './subscriber-attribution.js';
import { countActiveSubscriptionsByTier, type ActiveSubscriberTierCensus } from './stripe.js';
import { getUsageStats, type hashPlatformId } from './analytics.js';
import { classifySource, mediumForSource, type AttributionSource } from './attribution-sources.js';
// OPS-X402-WALLET-ATTRIBUTION-W1: operator self-settle wallets are excluded from the distinct-
// paying-wallet CONVERSION metric (instrumentation_artifact); operator display is truncated.
import { externalPayerSql, settledPaymentSql, truncateWallet } from './x402-operator-wallets.js';
import { LEDGER_RAILS, RAIL_BASE_USDC } from './x402-idempotency-store.js';
// The cutover date is DERIVED, never a second literal (single-derivation rule).
import { FLAT_BILLING_CUTOVER_DATE, billablePredicate } from './call-class.js';
// FUNNEL-TRUTH-AND-PAID-ATTRIBUTION-W1 CH3: the ONE definition of checkout intent. A pure LEAF —
// all four derivations in this file project from it rather than re-writing the predicate.
import {
  intentCountSql,
  intentClassPredicate,
  PAID_TIER_PREDICATE,
  HUMAN_INTENT_CLASS,
  INTENT_LABELS,
} from './signup-intent.js';
import { countsInActiveCensus } from './subscriber-status.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** LIFECYCLE-GOLIVE-SEMANTICS-W1 R5 — the identity-claim rate's ONE window. */
const IDENTITY_CLAIM_WINDOW_DAYS = 30;
const RETENTION_WINDOWS_DAYS = [7, 14, 30, 90] as const;

// ── Pure helpers (exported for unit tests — AC4) ──────────────────────────────

/** Coerce a DB timestamp (epoch number | JS Date [node-pg timestamptz] | ISO string) to epoch ms, or null. */
export function toEpochMs(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v instanceof Date) { const t = v.getTime(); return Number.isFinite(t) ? t : null; }
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string') {
    // Pure epoch-ms strings (agent_sessions.first_seen) and ISO strings both parse.
    if (/^\d+$/.test(v.trim())) { const n = Number(v); return Number.isFinite(n) ? n : null; }
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

/** Strict non-negative int or null (default-deny: NaN / Infinity / non-numeric → null, never 0). */
export function safeCount(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : null;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return Math.trunc(Number(v));
  return null;
}

export interface RetentionCurve {
  d7: number | null;
  d14: number | null;
  d30: number | null;
  d90: number | null;
  /** ISO date the earliest observed cohort crosses 90d (when d90 is still null). */
  d90_matures_on: string | null;
  cohort_size: number | null;
}

/**
 * Return-retention curve over a set of sessions. For window N: a session is
 * ELIGIBLE if it is old enough to observe N days (now − first_seen ≥ N days);
 * RETAINED if it was still active ≥ N days after first appearing
 * (last_seen − first_seen ≥ N days). d_N = retained / eligible, or null when no
 * session is old enough (→ NEVER 0 for an immature window; AC4). d90_matures_on
 * is derived (earliest first_seen + 90d) so it is forward-stable, not hardcoded.
 */
export function computeRetentionCurve(
  sessions: Array<{ firstSeenMs: number; lastSeenMs: number }>,
  nowMs: number,
): RetentionCurve {
  const valid = sessions.filter(s => Number.isFinite(s.firstSeenMs) && Number.isFinite(s.lastSeenMs) && s.lastSeenMs >= s.firstSeenMs);
  const out: RetentionCurve = { d7: null, d14: null, d30: null, d90: null, d90_matures_on: null, cohort_size: valid.length || null };
  for (const n of RETENTION_WINDOWS_DAYS) {
    const horizon = n * DAY_MS;
    const eligible = valid.filter(s => nowMs - s.firstSeenMs >= horizon);
    if (eligible.length === 0) continue; // immature → leave null
    const retained = eligible.filter(s => s.lastSeenMs - s.firstSeenMs >= horizon).length;
    (out as unknown as Record<string, number | null>)[`d${n}`] = retained / eligible.length;
  }
  if (out.d90 === null && valid.length > 0) {
    const earliest = Math.min(...valid.map(s => s.firstSeenMs));
    out.d90_matures_on = new Date(earliest + 90 * DAY_MS).toISOString().slice(0, 10);
  }
  return out;
}

const PAID_TIERS = ['pro', 'starter', 'enterprise', 'x402'] as const;

/**
 * Bucket a session by tier for retention: `paid` (ever authenticated as any paid
 * tier), `internal` (the bot alert-engine's continuous polling — NOT a customer,
 * excluded from user retention), else `free`. Reads agent_sessions.first_tier +
 * tiers_seen. Pure.
 */
export function classifyTierBucket(firstTier: unknown, tiersSeen: unknown): 'free' | 'paid' | 'internal' {
  const first = typeof firstTier === 'string' ? firstTier.toLowerCase() : '';
  const seen = typeof tiersSeen === 'string' ? tiersSeen.toLowerCase() : '';
  if (PAID_TIERS.some(t => first === t || seen.includes(t))) return 'paid';
  if (first === 'internal' || seen.includes('internal')) return 'internal';
  return 'free';
}

export interface RetentionSession {
  firstSeenMs: number;
  lastSeenMs: number;
  tierBucket: 'free' | 'paid' | 'internal';
  channel: string; // connection-layer ?src= acquisition source (joins to session activity)
}

export interface RetentionBreakdown {
  /** Non-internal (free + paid) — the de-noised headline (excludes the bot alert-engine). */
  overall: RetentionCurve;
  by_tier: { free: RetentionCurve; paid: RetentionCurve };
  /** Per connection-source ?src= (NOT the /signup direct/tg_bot channel — that can't join to sessions). */
  by_channel: Array<{ channel: string; curve: RetentionCurve }>;
  /** Bot-alert-engine sessions removed from every curve above (they poll continuously → not a user signal). */
  internal_excluded: number;
  basis: string;
  coverage_caveat: string;
}

/**
 * Split the session return-retention curve three ways: overall (non-internal),
 * by tier (free vs paid), and by connection acquisition source. The pooled number
 * is dominated by the internal bot-alert-engine (continuous polling), so every
 * curve here EXCLUDES internal sessions — free/paid user retention is the real
 * signal. Pure. `channel` is the connection ?src= source (session-joinable), NOT
 * the /signup direct/tg_bot channel (which is a checkout-CTA click, not a session).
 */
export function computeRetentionBreakdown(sessions: RetentionSession[], nowMs: number): RetentionBreakdown {
  const nonInternal = sessions.filter(s => s.tierBucket !== 'internal');
  const free = nonInternal.filter(s => s.tierBucket === 'free');
  const paid = nonInternal.filter(s => s.tierBucket === 'paid');
  const byCh = new Map<string, RetentionSession[]>();
  for (const s of nonInternal) {
    const k = s.channel || 'untagged';
    const arr = byCh.get(k);
    if (arr) arr.push(s); else byCh.set(k, [s]);
  }
  const by_channel = [...byCh.entries()]
    .map(([channel, ss]) => ({ channel, curve: computeRetentionCurve(ss, nowMs) }))
    .sort((a, b) => (b.curve.cohort_size ?? 0) - (a.curve.cohort_size ?? 0));
  return {
    overall: computeRetentionCurve(nonInternal, nowMs),
    by_tier: { free: computeRetentionCurve(free, nowMs), paid: computeRetentionCurve(paid, nowMs) },
    by_channel,
    internal_excluded: sessions.length - nonInternal.length,
    basis: 'agent_sessions return-retention (retained at dN = last_seen − first_seen ≥ N days), split by tier (tiers_seen) + by connection acquisition source (mcp_connect ?src=); the bot alert-engine (internal) is excluded from every curve.',
    coverage_caveat: 'Channel here = the connection-layer ?src= source (the only channel that joins to session activity) — NOT the /signup direct/tg_bot channel (those are checkout-CTA clicks, and the TG bot polls as one internal identity). Cookieless: anon sessions get a fresh id per visit and read as non-retained.',
  };
}

/** Default-deny ratio: null unless both are finite numbers and denom > 0 (never 0-coerce a broken input). */
export function safeRatio(numer: number | null | undefined, denom: number | null | undefined): number | null {
  if (typeof numer !== 'number' || !Number.isFinite(numer)) return null;
  if (typeof denom !== 'number' || !Number.isFinite(denom) || denom <= 0) return null;
  return numer / denom;
}

/**
 * One (tier, interval) cell counted on each side. Deliberately `string`-typed rather than
 * `PaidPlanId`/`BillingInterval`: the profiles side can carry `unknown` (a row whose cadence has
 * not been established) and, in principle, a tier the ladder no longer sells. A reconciliation
 * that could not REPRESENT an unexpected value could not report it either.
 */
export interface CompositionCell {
  readonly tier: string;
  readonly interval: string;
  readonly count: number;
}

/** A (tier, interval) cell where the two sides disagree. `0` on a side means "absent there". */
export interface CompositionMismatch {
  readonly tier: string;
  readonly interval: string;
  readonly stripe: number;
  readonly profiles: number;
}

export interface Reconciliation {
  stripe_total: number | null;
  profiles_total: number;
  divergent: boolean;
  /** CLAUDE.md: flag as instrumentation_artifact on >2× OR >10-absolute divergence. */
  instrumentation_artifact: boolean;
  /**
   * ADDITIVE (OPS-STRIPE-SUBSCRIPTION-TRUTH-W3 CH1). False when either side supplied no
   * composition — so a consumer can tell "the tiers agree" from "nobody looked", which a bare
   * empty mismatch list cannot express.
   */
  composition_compared: boolean;
  /** Every disagreeing cell. Empty when compared and in agreement, or when not compared. */
  composition_mismatches: readonly CompositionMismatch[];
}

/**
 * Separator for a (tier, interval) composition key.
 *
 * WRITTEN AS AN ESCAPE, NEVER A RAW BYTE. A literal U+0000 in a tracked source file makes the
 * agent shell's `grep` (ugrep, with a hardcoded `-I`) classify the whole file as binary and skip
 * it SILENTLY AT EXIT 0 -- "no matches" becomes indistinguishable from "searched and found
 * nothing" -- and `scripts/check-source-greppable.mjs` fails the build on it. That defect was
 * introduced right here and caught by that gate, which is what it exists for.
 *
 * NUL remains the correct SEPARATOR: it cannot occur inside a tier or interval value, so no key
 * can be forged by a value that contains the delimiter. Only its spelling was ever the problem.
 */
const COMPOSITION_KEY_SEP = '\u0000';

/** The composition map key for a (tier, interval) pair. Pure. */
function compositionKey(tier: string, interval: string): string {
  return `${tier}${COMPOSITION_KEY_SEP}${interval}`;
}

/** Fold profile rows into composition cells. Pure; exported for test. */
export function profilesComposition(
  rows: ReadonlyArray<{ tier?: string | null; billing_interval?: string | null }>,
): readonly CompositionCell[] {
  const by = new Map<string, CompositionCell>();
  for (const r of rows) {
    const tier = r.tier ?? 'unknown';
    const interval = r.billing_interval ?? 'unknown';
    const k = compositionKey(tier, interval);
    by.set(k, { tier, interval, count: (by.get(k)?.count ?? 0) + 1 });
  }
  return [...by.values()].sort((a, b) => a.tier.localeCompare(b.tier) || a.interval.localeCompare(b.interval));
}

/**
 * Cross-check the Stripe headline against the `subscriber_profiles` cache — on TOTALS and, when
 * both sides supply it, on COMPOSITION (per tier × billing interval).
 *
 * 🛑 WHY THE `divergent` RULE CHANGED. It used to read
 * `absGap > 0 && (ratioDivergent || absGap > 10)`, which **could not fire at our scale**: with 4
 * subscribers, a whole missing paying customer gives `absGap = 1` — neither `> 10` nor `4/3 > 2`.
 * The canary's own docblock had recorded exactly that outcome and it was read as a quirk rather
 * than a dead guard. A threshold calibrated for a large base is not a conservative guard on a
 * small one; it is no guard at all.
 *
 * The root cause was that ONE flag answered TWO questions. This function now separates them, and
 * the split is the one this file's own comment already implied:
 *
 *   - **`divergent`** — *do the two sides disagree?* ANY total gap, or ANY composition-cell
 *     mismatch. Fires at n=4 and at n=4000 alike, because "they disagree" does not have a scale.
 *   - **`instrumentation_artifact`** — *is the gap so large it must be an instrumentation bug
 *     rather than real drift?* The original `>2× OR >10-absolute` rule, **unchanged**. This is
 *     where a large-base intuition genuinely belongs.
 *
 * Noise control did not disappear, it MOVED to where the operator-action-required discipline
 * already lives: `revenue-meter-canary.py` requires SUSTAINED breach and owns cooldown/severity
 * via `send_telegram.sh`. A subscription mid-change is legitimately out of sync for seconds, and
 * that is a paging decision, not a derivation one. Burying it in the arithmetic is what produced
 * a check that reported `divergent: false` over a real missing customer.
 *
 * Small-n vs large-n, both intended and both tested: 3-vs-4 at n=4 is **divergent, not an
 * artifact**; 1-of-500 is likewise **divergent, not an artifact**; 500-vs-1 is **both**.
 *
 * `stripeTotal === null` still returns `divergent: false` — a Stripe outage is silence, not
 * agreement, and meter (b) of the canary refuses to evaluate rather than laundering it into a
 * pass. That contract is unchanged.
 *
 * Composition params are OPTIONAL and TRAILING so every pre-existing call site compiles
 * untouched (CLAUDE.md: extend an interface with an optional trailing param, never a
 * mid-signature one).
 */
export function reconcileCounts(
  stripeTotal: number | null,
  profilesTotal: number,
  stripeCells?: readonly CompositionCell[],
  profileCells?: readonly CompositionCell[],
): Reconciliation {
  const compared = Array.isArray(stripeCells) && Array.isArray(profileCells);
  const mismatches: CompositionMismatch[] = compared
    ? diffComposition(stripeCells!, profileCells!)
    : [];

  if (stripeTotal === null) {
    // Stripe unavailable: nothing to compare against, so this is SILENCE, not agreement.
    return {
      stripe_total: null,
      profiles_total: profilesTotal,
      divergent: false,
      instrumentation_artifact: false,
      composition_compared: false,
      composition_mismatches: [],
    };
  }
  const absGap = Math.abs(stripeTotal - profilesTotal);
  const hi = Math.max(stripeTotal, profilesTotal);
  const lo = Math.min(stripeTotal, profilesTotal);
  const artifact = absGap > 10 || (lo > 0 && hi / lo > 2);
  return {
    stripe_total: stripeTotal,
    profiles_total: profilesTotal,
    divergent: absGap > 0 || mismatches.length > 0,
    instrumentation_artifact: artifact,
    composition_compared: compared,
    composition_mismatches: mismatches,
  };
}

/** Cell-by-cell diff over the UNION of both key sets, deterministically ordered. Pure. */
function diffComposition(
  stripe: readonly CompositionCell[],
  profiles: readonly CompositionCell[],
): CompositionMismatch[] {
  const s = new Map(stripe.map((c) => [compositionKey(c.tier, c.interval), c.count]));
  const p = new Map(profiles.map((c) => [compositionKey(c.tier, c.interval), c.count]));
  // The UNION matters: a cell present on ONE side only is the single most likely shape of a real
  // defect (a tier that never reached the record), and an intersection-only walk would miss it.
  const out: CompositionMismatch[] = [];
  for (const k of new Set([...s.keys(), ...p.keys()])) {
    const a = s.get(k) ?? 0;
    const b = p.get(k) ?? 0;
    if (a !== b) {
      const [tier, interval] = k.split(COMPOSITION_KEY_SEP);
      out.push({ tier, interval, stripe: a, profiles: b });
    }
  }
  return out.sort((x, y) => x.tier.localeCompare(y.tier) || x.interval.localeCompare(y.interval));
}

/** Bucket timestamped rows into daily counts (YYYY-MM-DD, UTC) over the last `days`. Pure. */
export function bucketDaily(
  tsList: Array<number | null>,
  nowMs: number,
  days: number,
): Array<{ date: string; count: number }> {
  const start = nowMs - days * DAY_MS;
  const byDay = new Map<string, number>();
  for (const ms of tsList) {
    if (ms === null || ms < start || ms > nowMs) continue;
    const day = new Date(ms).toISOString().slice(0, 10);
    byDay.set(day, (byDay.get(day) ?? 0) + 1);
  }
  const out: Array<{ date: string; count: number }> = [];
  for (let d = 0; d < days; d++) {
    const day = new Date(nowMs - (days - 1 - d) * DAY_MS).toISOString().slice(0, 10);
    out.push({ date: day, count: byDay.get(day) ?? 0 });
  }
  return out;
}

/** Bucket rows into ISO-week counts by an optional channel key. Pure. Returns newest-first, capped. */
export function bucketWeeklyByChannel(
  rows: Array<{ ms: number | null; channel: string }>,
  maxWeeks = 12,
): Array<{ week: string; total: number; by_channel: Record<string, number> }> {
  const byWeek = new Map<string, { total: number; by_channel: Record<string, number> }>();
  for (const r of rows) {
    if (r.ms === null) continue;
    // Monday-anchored ISO-ish week key (UTC): shift to the week's Monday.
    const d = new Date(r.ms);
    const dow = (d.getUTCDay() + 6) % 7; // 0 = Monday
    const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow));
    const wk = monday.toISOString().slice(0, 10);
    const bucket = byWeek.get(wk) ?? { total: 0, by_channel: {} };
    bucket.total += 1;
    const ch = r.channel || 'unknown';
    bucket.by_channel[ch] = (bucket.by_channel[ch] ?? 0) + 1;
    byWeek.set(wk, bucket);
  }
  return [...byWeek.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .slice(0, maxWeeks)
    .map(([week, v]) => ({ week, total: v.total, by_channel: v.by_channel }));
}

/** Walk a nested path in the loosely-typed getUsageStats() blob → integer or null. */
function nestedInt(obj: unknown, ...path: string[]): number | null {
  let cur: unknown = obj;
  for (const k of path) {
    if (cur === null || typeof cur !== 'object') return null;
    cur = (cur as Record<string, unknown>)[k];
  }
  return safeCount(cur);
}

/** Same walk but preserves a float (e.g. a percent like 10.3) instead of truncating. */
function nestedFloat(obj: unknown, ...path: string[]): number | null {
  let cur: unknown = obj;
  for (const k of path) {
    if (cur === null || typeof cur !== 'object') return null;
    cur = (cur as Record<string, unknown>)[k];
  }
  if (typeof cur === 'number') return Number.isFinite(cur) ? cur : null;
  if (typeof cur === 'string' && cur.trim() !== '' && Number.isFinite(Number(cur))) return Number(cur);
  return null;
}

export interface ClientActivity24h {
  calls: {
    total: number | null;
    recognized: number | null;
    raw_api: number | null;
    // percent (0-100), 1 decimal — the top SESSION's share of the Raw-API bucket. Named "top
    // client" on every rendered surface (digest + funnel dashboard): the underlying query groups
    // by session_id, which equals the ipHash only for callers sending no X-AlgoVault-Track-Token
    // (OPS-TOP-IP-FORENSICS-W1 — it was previously rendered as "top IP", which was a label lie).
    raw_api_top1_pct: number | null;
    paid: number | null;
    // OPS-DIGEST-PAID-RAIL-SPLIT-W1: `paid` broken down by payment RAIL. Base x402 and OKX
    // a2mcp both resolve to tier='x402', so they share one bucket.
    paid_subscription: number | null;
    paid_x402: number | null;
    tg_bot: number | null;
    tg_bot_breakdown: { watch: number | null; scanwatch: number | null; scan: number | null };
  };
  sessions: {
    total: number | null;
    recognized: number | null;
    raw_api: number | null;
    paid: number | null;
    paid_subscription: number | null;
    paid_x402: number | null;
    tg_bot_subscribers: number | null;
  };
  note: string;
}

/**
 * Project the daily digest's client-TYPE split (🟢 Recognized · 🔌 Raw-API ·
 * 💳 Paid · 🔁 TG-bot, 24h) from the SAME `getUsageStats()` the Telegram digest
 * renders — SINGLE DERIVATION, so this panel matches the digest number-for-number
 * (same source, same 24h window). Pure. Distinct from the acquisition-source
 * channels in `free_signups` (which group by /signup origin, not client type).
 */
export function projectClientActivity(u: Record<string, unknown> | null): ClientActivity24h {
  const tg = (u && typeof u.tgBot === 'object' && u.tgBot !== null) ? (u.tgBot as Record<string, unknown>) : null;
  return {
    calls: {
      total: nestedInt(u, 'totalCallsExternal', 'last24h'),
      recognized: nestedInt(u, 'externalGenuine', 'free'),
      raw_api: nestedInt(u, 'externalAutomated', 'total'),
      raw_api_top1_pct: nestedFloat(u, 'rawConcentration', 'top1_pct'),
      paid: nestedInt(u, 'externalGenuine', 'paid'),
      paid_subscription: nestedInt(u, 'externalGenuine', 'paidSubscription'),
      paid_x402: nestedInt(u, 'externalGenuine', 'paidX402'),
      tg_bot: tg ? safeCount(tg.calls_total) : null,
      tg_bot_breakdown: {
        watch: tg ? safeCount(tg.calls_watch) : null,
        scanwatch: tg ? safeCount(tg.calls_scanwatch) : null,
        scan: tg ? safeCount(tg.calls_scan) : null,
      },
    },
    sessions: {
      total: nestedInt(u, 'uniqueSessionsExternal', 'last24h'),
      recognized: nestedInt(u, 'externalGenuine', 'freeSessions'),
      raw_api: nestedInt(u, 'externalAutomated', 'sessions'),
      paid: nestedInt(u, 'externalGenuine', 'paidSessions'),
      paid_subscription: nestedInt(u, 'externalGenuine', 'paidSubscriptionSessions'),
      paid_x402: nestedInt(u, 'externalGenuine', 'paidX402Sessions'),
      tg_bot_subscribers: tg ? safeCount(tg.subscribers) : null,
    },
    note: 'Same source (getUsageStats) + 24h window as the Telegram daily digest — matches it number-for-number; client-TYPE split, distinct from the acquisition-source channels above',
  };
}

// ── FUNNEL-SCOREBOARD-V2: dual-funnel (human + agent) + HOLD upside ─────────────

export type FunnelWindow = '7' | '30' | '90' | '180' | '365' | 'all';
const EPOCH_ISO = '1970-01-01T00:00:00.000Z';

/** Window key → days, or null for 'all' (no time filter). Pure. */
export function windowToDays(w: FunnelWindow): number | null {
  const map: Record<string, number> = { '7': 7, '30': 30, '90': 90, '180': 180, '365': 365 };
  return w === 'all' ? null : (map[w] ?? 90);
}

/** ISO lower-bound for a window (EPOCH for 'all'). */
function windowIso(w: FunnelWindow, nowMs: number): string {
  const days = windowToDays(w);
  return days === null ? EPOCH_ISO : new Date(nowMs - days * DAY_MS).toISOString();
}

/** Benchmark band (vs dev-tool medians) — greenMin/amberMin as fractions [0,1]. */
export interface Benchmark { greenMin: number; amberMin: number; label: string; }
export const FUNNEL_BENCHMARKS = {
  human_click_to_signup: { greenMin: 0.30, amberMin: 0.15, label: 'signup-form 30–55% norm' },
  human_signup_to_paid: { greenMin: 0.05, amberMin: 0.02, label: 'free→paid ~5% dev-tool median' },
  agent_conn_to_activated: { greenMin: 0.40, amberMin: 0.20, label: 'activation (≥1 real call)' },
  agent_activated_to_quota: { greenMin: 0.08, amberMin: 0.02, label: 'PQL (quota-crossing) rate' },
  agent_quota_to_paid: { greenMin: 0.05, amberMin: 0.01, label: 'monetization (quota→paid)' },
} as const;

/** RAG verdict of a rate vs its benchmark. null rate → 'a' (unknown/neutral). Pure. */
export function ragVerdict(rate: number | null, bench: Benchmark): 'g' | 'a' | 'r' {
  if (rate === null || !Number.isFinite(rate)) return 'a';
  if (rate >= bench.greenMin) return 'g';
  if (rate >= bench.amberMin) return 'a';
  return 'r';
}

/** n<30 → low-confidence (research-mandated small-sample guard). Pure. */
export function lowConfidence(n: number | null): boolean {
  return n !== null && n < 30;
}

export interface FunnelStage { key: string; label: string; sublabel: string; count: number | null; illustrative?: boolean; }
export interface FunnelTransition {
  from: string; to: string; rate: number | null; drop: number | null;
  verdict: 'g' | 'a' | 'r'; benchmark: string; low_confidence: boolean;
}

/** Build the transitions (rate/drop/verdict/low-confidence) between consecutive stages. Pure. */
export function buildTransitions(stages: FunnelStage[], benches: Benchmark[]): FunnelTransition[] {
  const out: FunnelTransition[] = [];
  for (let i = 0; i < stages.length - 1; i++) {
    const cur = stages[i], nxt = stages[i + 1], b = benches[i];
    const rate = (cur.count !== null && cur.count > 0 && nxt.count !== null) ? nxt.count / cur.count : null;
    const drop = (cur.count !== null && nxt.count !== null) ? cur.count - nxt.count : null;
    out.push({ from: cur.label, to: nxt.label, rate, drop, verdict: ragVerdict(rate, b), benchmark: b.label, low_confidence: lowConfidence(cur.count) });
  }
  return out;
}

/** The step furthest BELOW its green benchmark (the worst leak). Pure. */
export function pickBiggestLeak(trs: FunnelTransition[], benches: Benchmark[]): FunnelTransition | null {
  const scored = trs
    .map((t, i) => ({ t, score: t.rate === null ? Infinity : t.rate / (benches[i]?.greenMin || 1) }))
    .filter(s => s.score !== Infinity);
  if (!scored.length) return null;
  return scored.sort((a, b) => a.score - b.score)[0].t;
}

export interface HumanFunnel {
  window: FunnelWindow;
  engagement_proxy: { track_record_viewed: number | null; landing_cta_clicked: number | null; caveat: string };
  stages: FunnelStage[];
  transitions: FunnelTransition[];
  biggest_leak: FunnelTransition | null;
  by_channel: Array<{ channel: string; count: number; pct: number | null }>;
  /** OPS-ATTRIBUTION-AI-REFERRAL-W1: AI-referred SIGNUPS (sum of ai_* first-touch, medium==='ai'),
   *  classified from the stored referrer + utm_source via the SHARED classifier. A FLOOR — see note. */
  ai_referral: { total: number; by_source: Array<{ source: string; count: number; pct: number | null }>; floor_note: string };
  /** FUNNEL-TRUTH-AND-PAID-ATTRIBUTION-W1 CH3 — the three intent series, add-only. */
  intent_diagnostic: {
    human: number | null;
    unknown: number | null;
    raw: number | null;
    labels: Readonly<Record<string, string>>;
    note: string;
  };
}

/** Human funnel (web → account → Stripe sub), windowed. Visitors is a proxy CONTEXT band
 *  (not a stage — clicks exceed the proxies, so it would invert the funnel). Stage funnel
 *  (per-window counts), not a cohort join — the attribution gap is flagged elsewhere. */
export async function getHumanFunnel(window: FunnelWindow, deps: ScoreboardDeps = defaultScoreboardDeps): Promise<HumanFunnel> {
  const nowMs = deps.now();
  const iso = windowIso(window, nowMs);
  const warnings: string[] = [];
  const trackRecord = await scalar(deps, 'human_track_record', `SELECT COUNT(DISTINCT session_id) AS c FROM funnel_events WHERE event_type = 'track_record_viewed' AND ts >= ?`, [iso], warnings);
  const landingCta = await scalar(deps, 'human_landing_cta', `SELECT COUNT(DISTINCT session_id) AS c FROM funnel_events WHERE event_type = 'landing_cta_clicked' AND ts >= ?`, [iso], warnings);
  // FUNNEL-TRUTH-AND-PAID-ATTRIBUTION-W1 CH3 — three series from ONE definition
  // (`src/lib/signup-intent.ts`), not three hand-written queries. Before this wave the stage was
  // `COUNT(*)` over EVERY row of `signup_attribution`: all tiers (so the `free` rows
  // `deferred-signup.ts` writes counted as checkout starts) and all classes (so every crawler
  // that fetched a public URL counted as a human). Measured on the 28d window to 2026-09-05:
  // 268 rows, of which isbot flags 113, against THREE human pricing-CTA clicks in Plausible.
  //
  // `human` is the stage. `unknown` and `raw` are rendered beside it and never folded in —
  // `unknown` is the fail-open residual (still redirected, still minting a Session) and `raw`
  // keeps the pre-CH1 series readable across the cutover (add before you remove).
  const subscribeClicks = await scalar(deps, 'human_subscribe', intentCountSql('human'), [iso], warnings);
  const intentUnknown = await scalar(deps, 'human_subscribe_unknown', intentCountSql('unknown'), [iso], warnings);
  const intentRaw = await scalar(deps, 'human_subscribe_raw', intentCountSql('raw'), [iso], warnings);
  const signups = await scalar(deps, 'human_signup', `SELECT COUNT(*) AS c FROM free_keys WHERE created_at >= ?`, [iso], warnings);
  const paid = await scalar(deps, 'human_paid', `SELECT COUNT(*) AS c FROM subscriber_profiles WHERE converted_at >= ?`, [iso], warnings);
  let chanRows: Array<{ channel: string | null; referrer: string | null; utm_source: string | null }> = [];
  // CH3: the SAME predicate as the stage above. Re-keying the headline while leaving the channel
  // split on every row would make the dashboard contradict itself — the "direct 86.7 %" figure was
  // computed over exactly the population the stage no longer counts.
  try { chanRows = await deps.query<{ channel: string | null; referrer: string | null; utm_source: string | null }>(`SELECT channel, referrer, utm_source FROM signup_attribution WHERE ${PAID_TIER_PREDICATE} AND ${intentClassPredicate(HUMAN_INTENT_CLASS)} AND created_at >= ?`, [iso]); }
  catch (err) { warnings.push(`human channel read failed: ${err instanceof Error ? err.message : String(err)}`); }
  const chanCounts: Record<string, number> = {};
  // OPS-ATTRIBUTION-AI-REFERRAL-W1: AI-referral family = signups whose stored referrer/utm classify to
  // an ai_* slug (medium==='ai') via the SHARED classifySource (single-derivation with the /mcp path).
  // FLOOR: signup_attribution.referrer is the SIGNUP-MOMENT referer (the /signup click origin), NOT the
  // first-touch landing referer — so only a DIRECT click from an AI host into /signup counts today;
  // anonymous AI visitors (land→browse→signup) surface once the self-hosted Plausible referrer view
  // lands (a custom web-visitor beacon is parked — it would duplicate Plausible). Reuses the same signup_attribution rows (no extra query).
  const aiCounts: Record<string, number> = {};
  let aiTotal = 0;
  for (const r of chanRows) {
    const c = r.channel || 'direct'; chanCounts[c] = (chanCounts[c] ?? 0) + 1;
    const cls = classifySource({ referer: r.referrer, utmSource: r.utm_source });
    if (cls.medium === 'ai') { aiCounts[cls.source] = (aiCounts[cls.source] ?? 0) + 1; aiTotal++; }
  }
  const chanTotal = chanRows.length;
  const by_channel = Object.entries(chanCounts).sort((a, b) => b[1] - a[1]).map(([channel, count]) => ({ channel, count, pct: chanTotal > 0 ? count / chanTotal : null }));
  const ai_referral = {
    total: aiTotal,
    by_source: Object.entries(aiCounts).sort((a, b) => b[1] - a[1]).map(([source, count]) => ({ source, count, pct: aiTotal > 0 ? count / aiTotal : null })),
    floor_note: 'FLOOR — AI-referred signups (Referer/utm-classified). signup_attribution.referrer is the signup-moment referer, so only direct-to-/signup clicks from an AI host count today; anonymous AI visitors surface once the self-hosted Plausible referrer view lands (parked: a custom beacon would duplicate Plausible). Referer-only ~30%; AI Overviews + native apps uncapturable.',
  };
  const stages: FunnelStage[] = [
    { key: 'subscribe_click', label: INTENT_LABELS.human, sublabel: 'Intent · classified-human /signup navigation', count: subscribeClicks },
    { key: 'signup', label: 'Signup', sublabel: 'Account · free key + referral', count: signups },
    { key: 'paid', label: 'Paid', sublabel: 'Conversion · Stripe sub', count: paid },
  ];
  const benches = [FUNNEL_BENCHMARKS.human_click_to_signup, FUNNEL_BENCHMARKS.human_signup_to_paid];
  const transitions = buildTransitions(stages, benches);
  return {
    window,
    engagement_proxy: { track_record_viewed: trackRecord, landing_cta_clicked: landingCta, caveat: 'engagement proxy — real visitor count NOT instrumented (landing is CDN/static; /signup is reachable directly). Not a funnel parent.' },
    stages, transitions, biggest_leak: pickBiggestLeak(transitions, benches), by_channel, ai_referral,
    // CH3: reported BESIDE the stage, never folded into it. `unknown` is the fail-open residual
    // — no positive bot signal, so it still got a live Checkout Session — and `raw` keeps the
    // pre-CH1 series readable across the cutover. `unclassified` is `raw` minus the three
    // classified series: rows written before the columns existed, which are genuinely unknown
    // rather than either verdict, and are never guessed at.
    intent_diagnostic: {
      human: subscribeClicks,
      unknown: intentUnknown,
      raw: intentRaw,
      labels: INTENT_LABELS,
      note: 'Stage = classified-human paid-tier checkout intent (COUNT DISTINCT client_reference_id). `unknown` is fail-open — still redirected to Stripe, still counted separately. `raw` is every class including pre-CH1 NULL rows and exists so the historical series stays readable; it is NOT a conversion denominator.',
    },
  };
}

export interface AgentFunnel {
  window: FunnelWindow;
  stages: FunnelStage[];
  transitions: FunnelTransition[];
  biggest_leak: FunnelTransition | null;
  quota_detail: { windowed_hard_block: number | null; soft_approaching: number | null; all_time_pqls: number | null };
  /** OPS-X402-WALLET-ATTRIBUTION-W1: distinct paying WALLETS (operator self-settle excluded) = the
   *  EXACT quota→paid conversion (the `paid_x402` stage count); `payments` is the secondary event
   *  count; `repeat_payers` = top wallets by call count (truncated, operator-excluded, operator-only). */
  paid_detail: { distinct_wallets: number | null; payments: number | null; repeat_payers: Array<{ wallet: string; calls: number }> };
  paid_note: string;
  /**
   * OPS-QUOTA-FUNNEL-WALL-SPLIT-W1 — the quota-crossing stage split by `meta.limit`. Additive:
   * `stages`, `transitions`, `quota_detail` and `paid_detail` are unchanged, so no existing
   * number on this panel moves. `null` on query failure (fail-open).
   */
  quota_wall_split: AgentQuotaWallSplit | null;
}

/**
 * One rendered wall cell. OPS-QUOTA-FUNNEL-WALL-SPLIT-W1.
 *
 * `low_confidence` is evaluated PER CELL, never on the pooled stage. With a pooled
 * quota-crossing comfortably over the floor, a `daily` cell can still sit at single digits —
 * and a guard applied only to the pooled number would pass while the cell it is protecting is
 * far too thin to read. That is false confidence produced by a guard that is technically
 * present, which is worse than no guard, because the panel then looks checked.
 */
export interface QuotaWallCell {
  bucket: QuotaWallBucket;
  sessions: number;
  rows: number;
  /** activated → this wall. `null` when the cell is suppressed — never a number we cannot stand behind. */
  activated_to_wall: number | null;
  low_confidence: boolean;
  suppressed_reason: string | null;
}

export interface AgentQuotaWallSplit {
  cells: QuotaWallCell[];
  /** The existing quota-crossing stage count, shown BESIDE the cells so the contrast is visible. */
  pooled_sessions: number | null;
  pooled_low_confidence: boolean;
  /** Sessions counted in more than one cell — why the cells do not sum to `pooled_sessions`. */
  multi_bucket_sessions: number;
  mix: QuotaWallMix & { low_confidence: boolean; suppressed_reason: string | null };
  /** Per-stage detail incl. each stage's OWN data-derived cutover bounds. */
  stages: QuotaWallSplit['stages'];
  claim: QuotaWallSplit['claim'];
  pending: QuotaWallSplit['pending'];
  unit_note: string;
  cutover_note: string;
  guard_note: string;
  /**
   * Non-fatal notes from building this split — a failed cutover-bounds query, or the SQL
   * prefilter disagreeing with `classifyQuotaWall` (a producer emitting a wall value we do not
   * recognise). Carried HERE, on the payload, and rendered on the panel.
   *
   * `getAgentFunnel`'s own `warnings` array is built and then discarded — it is not part of the
   * returned shape — so routing these into it would ship the one signal that detects producer
   * drift as a dark guard. That pre-existing dead array is left untouched: it belongs to the
   * surface that created it, not to this wave.
   */
  warnings: string[];
}

/**
 * Build the rendered wall split for the agent funnel.
 *
 * The counts come from the SHARED `buildQuotaWallSplit` (one implementation, one classifier);
 * this function adds only the layer that belongs beside `lowConfidence()` — the per-cell guard
 * and the rates it gates. Keeping the `n < 30` threshold in exactly one place is the reason the
 * split is not simply re-derived here.
 */
function buildAgentQuotaWallSplit(
  split: QuotaWallSplit,
  activated: number | null,
  pooledSessions: number | null,
  splitWarnings: readonly string[],
): AgentQuotaWallSplit {
  // Project from the ONE pooled derivation. Do NOT sum the per-stage counts: a session that trips
  // `quota_hit_hard` and then `quota_hit_block` is ONE distinct pooled session but appears in both
  // stage rows, so summing double-counts it. Measured live 2026-08-22, summing reported daily 20 /
  // monthly 7 against a pooled stage of 13 — the cells claimed more walled sessions than the stage
  // they split, which is arithmetically impossible and was visible on the panel.
  const pooledCounts: Record<QuotaWallBucket, number> = split.pooled.sessions;
  const pooledRows: Record<QuotaWallBucket, number> = split.pooled.rows;
  const multi = split.pooled.multi_bucket_sessions;

  // A window that still contains pre-discriminator rows makes every rate over it diluted by rows
  // that could never have carried a wall — cohort-immaturity for this cell. Suppress, don't dilute.
  const immatureStages = split.stages
    .filter((s) => POOLED_QUOTA_WALL_EVENT_TYPES.includes(s.event_type) && s.window_predates_cutover)
    .map((s) => s.event_type);
  const immature = immatureStages.length > 0;
  const immatureReason = `window opens before the discriminator cutover for ${immatureStages.join(', ')} — rate would be diluted by pre-cutover rows`;

  const cells: QuotaWallCell[] = QUOTA_WALL_BUCKETS.map((bucket) => {
    const sessions = pooledCounts[bucket];
    const low = lowConfidence(sessions);
    // `unknown` never carries a conversion rate at all: it is not a wall, it is the absence of a
    // label. Rendering a rate for it would invent the very fact this panel exists to refuse.
    const notAWall = bucket === 'unknown';
    const reason = notAWall
      ? '`unknown` is the absence of a discriminator, not a wall — no rate is derivable'
      : low
        ? `n=${sessions} < 30 for this cell (pooled n is not a substitute)`
        : immature
          ? immatureReason
          : null;
    return {
      bucket,
      sessions,
      rows: pooledRows[bucket],
      activated_to_wall:
        reason === null && activated !== null && activated > 0 ? sessions / activated : null,
      low_confidence: low,
      suppressed_reason: reason,
    };
  });

  const mixBase = computeQuotaWallMix(pooledCounts);
  const mixLow = lowConfidence(mixBase.denominator);
  const mixReason = mixLow
    ? `n=${mixBase.denominator} < 30 across daily+monthly`
    : immature
      ? immatureReason
      : null;

  return {
    cells,
    pooled_sessions: pooledSessions,
    pooled_low_confidence: lowConfidence(pooledSessions),
    multi_bucket_sessions: multi,
    mix: {
      ...mixBase,
      daily_pct: mixReason === null ? mixBase.daily_pct : null,
      monthly_pct: mixReason === null ? mixBase.monthly_pct : null,
      low_confidence: mixLow,
      suppressed_reason: mixReason,
    },
    stages: split.stages,
    claim: split.claim,
    pending: split.pending,
    unit_note: split.unit_note,
    cutover_note: split.cutover_note,
    guard_note:
      'n<30 and cohort-maturity are applied PER CELL, not to the pooled stage. A pooled count can ' +
      'clear the floor while every split cell sits far below it, so a guard on the pooled number ' +
      'alone would report confidence the cells cannot carry. Suppressed cells show their n and the ' +
      'reason, never a number.',
    warnings: [...splitWarnings],
  };
}

/** Agent funnel (MCP/API → x402), windowed. Quota-crossing = distinct sessions that hit the
 *  hard/block (90%+/100%) cap in-window; the all-time quota_usage≥100 count is a context chip;
 *  soft is a secondary "approaching" metric. Paid = x402 payment COUNT (not wallets). */
export async function getAgentFunnel(window: FunnelWindow, deps: ScoreboardDeps = defaultScoreboardDeps): Promise<AgentFunnel> {
  const nowMs = deps.now();
  const iso = windowIso(window, nowMs);
  const days = windowToDays(window);
  const thresholdMs = days === null ? 0 : nowMs - days * DAY_MS;
  const warnings: string[] = [];
  const connections = await scalar(deps, 'agent_connections', `SELECT COUNT(DISTINCT session_id) AS c FROM funnel_events WHERE event_type = 'mcp_connect' AND ts >= ?`, [iso], warnings);
  const activated = await scalar(deps, 'agent_activated', `SELECT COUNT(*) AS c FROM agent_sessions WHERE call_count >= 1 AND first_tier <> 'internal' AND first_seen >= ?`, [thresholdMs], warnings);
  const quotaCross = await scalar(deps, 'agent_quota_cross', `SELECT COUNT(DISTINCT session_id) AS c FROM funnel_events WHERE event_type IN ('quota_hit_hard','quota_hit_block') AND ts >= ?`, [iso], warnings);
  const quotaSoft = await scalar(deps, 'agent_quota_soft', `SELECT COUNT(DISTINCT session_id) AS c FROM funnel_events WHERE event_type = 'quota_hit_soft' AND ts >= ?`, [iso], warnings);
  const allTimePqls = await scalar(deps, 'agent_pql_alltime', `SELECT COUNT(*) AS c FROM quota_usage WHERE call_count >= 100`, [], warnings);
  // OPS-X402-WALLET-ATTRIBUTION-W1: quota→paid counts DISTINCT paying WALLETS (the ERC-3009 payer),
  // operator self-settle EXCLUDED (instrumentation_artifact) → the rate is EXACT, not payment events.
  // Payment COUNT is a secondary. Unattributable (pre-instrumentation) rows carry the EMPTY STRING,
  // not NULL (SEC-49 — see externalPayerSql), so `IS NOT NULL` did NOT exclude them and neither did
  // COUNT(DISTINCT); `externalPayerSql` is the one predicate that does. _(Corrected 2026-08-04
  // REVENUE-METER-TRUTH-W1 CH1 — the prior comment claimed COUNT(DISTINCT) excluded "NULL-wallet"
  // rows. There are ZERO NULLs in the table and never were on this path, so that sentence described
  // a filter that could not fire, which is exactly why three separate reviewers read three separate
  // copies of this predicate as correct.)_
  // Base rail only: the ledger holds every rail, but the stages above are MCP/API sessions and an okx.ai
  // call opens none. Counting those buyers here would read as conversion of callers the denominator
  // doesn't hold; the census (`x402_separate`) counts every rail.
  // DECISION-CALL-V1-W3: SETTLED rows only, via `settledPaymentSql` — a claim is not a payment. These
  // three reads (the third in `topX402Payers`) had no state filter, so every claimed row counted,
  // settled or not.
  const { clause: settledClause, params: settledParams } = settledPaymentSql();
  const { clause: extClause, params: extParams } = externalPayerSql();
  const railClause = ' AND rail = ?';
  const paidWalletsX402 = await scalar(deps, 'agent_x402_wallets',
    `SELECT COUNT(DISTINCT lower(trim(payer_wallet))) AS c FROM processed_x402_payments WHERE created_at >= ?${settledClause}${extClause}${railClause}`,
    [iso, ...settledParams, ...extParams, RAIL_BASE_USDC], warnings);
  const paidPaymentsX402 = await scalar(deps, 'agent_x402_payments',
    `SELECT COUNT(*) AS c FROM processed_x402_payments WHERE created_at >= ?${settledClause}${railClause}`,
    [iso, ...settledParams, RAIL_BASE_USDC], warnings);
  const repeatPayers = await topX402Payers(deps, iso, extClause + railClause, [...extParams, RAIL_BASE_USDC], warnings);
  // OPS-QUOTA-FUNNEL-WALL-SPLIT-W1 — the split the arc has carried unread since flat billing.
  // Uses THIS funnel's window (all-time for `all`), which the composed snapshot's 90-day cap does
  // not match — so it is derived here rather than projected from `snap`, over the SHARED builder.
  const wallWarnings: string[] = [];
  const wallSplit = await buildQuotaWallSplit(
    (sql, params) => deps.query(sql, params ?? []),
    iso,
    new Date(nowMs).toISOString(),
    wallWarnings,
  );

  const stages: FunnelStage[] = [
    { key: 'connections', label: 'Connections', sublabel: 'Reach · MCP / API', count: connections },
    { key: 'activated', label: 'Activated', sublabel: 'Value · made ≥1 call', count: activated },
    // Flat billing (2026-08-08) meters every verdict, so a caller reaches a wall on volume alone.
    // `quota_hit_block.meta.limit` discriminates WHICH wall fired — 'daily' (pacing, lifts at
    // midnight) vs 'monthly' (budget, retry in days). They convert differently.
    { key: 'quota_crossing', label: 'Quota-crossing', sublabel: 'PQL · hit the daily or monthly wall', count: quotaCross },
    { key: 'paid_x402', label: 'Paid', sublabel: 'Conversion · distinct paying wallets', count: paidWalletsX402 },
  ];
  const benches = [FUNNEL_BENCHMARKS.agent_conn_to_activated, FUNNEL_BENCHMARKS.agent_activated_to_quota, FUNNEL_BENCHMARKS.agent_quota_to_paid];
  const transitions = buildTransitions(stages, benches);
  return {
    window, stages, transitions, biggest_leak: pickBiggestLeak(transitions, benches),
    quota_detail: { windowed_hard_block: quotaCross, soft_approaching: quotaSoft, all_time_pqls: allTimePqls },
    quota_wall_split: wallSplit
      ? buildAgentQuotaWallSplit(wallSplit, activated, quotaCross, wallWarnings)
      : null,
    paid_detail: { distinct_wallets: paidWalletsX402, payments: paidPaymentsX402, repeat_payers: repeatPayers },
    paid_note: 'Distinct paying WALLETS (COUNT DISTINCT payer_wallet), SETTLED payments only (a claimed-but-unsettled row is not a payment), operator self-settle EXCLUDED (instrumentation_artifact) — the EXACT quota→paid conversion, not payment events. Secondary payment count in paid_detail.payments; unattributable pre-instrumentation rows (empty-string wallet, SEC-49) not counted. Base rail only (base-usdc): the stages above are MCP/API sessions and an okx.ai call opens none. Every rail: paying_subscribers.x402_separate.',
  };
}

/** OPS-X402-WALLET-ATTRIBUTION-W1: top paying wallets by call count (filtered by the caller's payer
 *  and rail clause, truncated, OPERATOR-ONLY display — addresses are on-chain-public but never published). Multi-row via
 *  deps.query; fail-soft to []. */
async function topX402Payers(
  deps: ScoreboardDeps,
  iso: string,
  extClause: string,
  extParams: string[],
  warnings: string[],
): Promise<Array<{ wallet: string; calls: number }>> {
  try {
    const { clause: settledClause, params: settledParams } = settledPaymentSql();
    const rows = await deps.query<{ payer_wallet: string; c: number | string }>(
      `SELECT payer_wallet, COUNT(*) AS c FROM processed_x402_payments WHERE created_at >= ?${settledClause}${extClause} GROUP BY payer_wallet ORDER BY c DESC LIMIT 5`,
      [iso, ...settledParams, ...extParams],
    );
    return rows.map((r) => ({ wallet: truncateWallet(r.payer_wallet), calls: safeCount(r.c) ?? 0 }));
  } catch (err) {
    warnings.push(`agent_x402_repeat failed: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}

export interface HoldUpside {
  window: FunnelWindow;
  external_calls: number | null;
  hold_calls: number | null;
  trade_calls: number | null;
  non_verdict_calls: number | null;
  active_agents: number | null;
  avg_calls_per_active_agent: number | null;
  hold_rate: number | null;
  upside: Array<{ price: number; amount: number | null }>;
  caveat: string;
}

/** HOLD volume + per-price revenue sensitivity — EXTERNAL agent calls only (is_bot_internal=
 *  false; NEVER the 36M lifetime counter, which request_log doesn't hold). HOLD/trade from
 *  request_log.verdict; null-verdict (chat/search/regime) excluded from the split.
 *
 *  The `upside` array predates the flat-billing cutover, when HOLD verdicts were unbilled and
 *  the projection really was foregone revenue. Since 2026-08-08 every verdict is one metered
 *  call, so the SAME three numbers now read as a sensitivity: what this window's HOLD volume is
 *  worth at each per-call price. The computation is unchanged and the field name is kept (a
 *  rename would break the dashboard's client-side reader for no measurement gain); what changed
 *  is the copy that frames it. See OPS-OPERATOR-SURFACES-HOLD-RETIRE-W1. */
export async function getHoldUpside(window: FunnelWindow, deps: ScoreboardDeps = defaultScoreboardDeps): Promise<HoldUpside> {
  const nowMs = deps.now();
  const iso = windowIso(window, nowMs);
  const days = windowToDays(window);
  const thresholdMs = days === null ? 0 : nowMs - days * DAY_MS;
  const warnings: string[] = [];
  const externalCalls = await scalar(deps, 'hold_external', `SELECT COUNT(*) AS c FROM request_log WHERE is_bot_internal = false AND timestamp >= ?`, [iso], warnings);
  const holdCalls = await scalar(deps, 'hold_hold', `SELECT COUNT(*) AS c FROM request_log WHERE is_bot_internal = false AND verdict = 'HOLD' AND timestamp >= ?`, [iso], warnings);
  const tradeCalls = await scalar(deps, 'hold_trade', `SELECT COUNT(*) AS c FROM request_log WHERE is_bot_internal = false AND verdict IN ('BUY','SELL') AND timestamp >= ?`, [iso], warnings);
  const nonVerdict = await scalar(deps, 'hold_nonverdict', `SELECT COUNT(*) AS c FROM request_log WHERE is_bot_internal = false AND verdict IS NULL AND timestamp >= ?`, [iso], warnings);
  const activeAgents = await scalar(deps, 'hold_active', `SELECT COUNT(*) AS c FROM agent_sessions WHERE call_count >= 1 AND first_tier <> 'internal' AND first_seen >= ?`, [thresholdMs], warnings);
  const avg = safeRatio(externalCalls, activeAgents);
  const holdRate = (holdCalls !== null && tradeCalls !== null && holdCalls + tradeCalls > 0) ? holdCalls / (holdCalls + tradeCalls) : null;
  const upside = [0.001, 0.002, 0.005].map(price => ({ price, amount: holdCalls !== null ? holdCalls * price : null }));
  return {
    window, external_calls: externalCalls, hold_calls: holdCalls, trade_calls: tradeCalls, non_verdict_calls: nonVerdict,
    active_agents: activeAgents, avg_calls_per_active_agent: avg, hold_rate: holdRate, upside,
    caveat: `External agent calls only (internal seed/scan excluded; request_log ≠ the 36M lifetime counter). Non-verdict calls (chat/search/regime) excluded from the HOLD/trade split. Since ${FLAT_BILLING_CUTOVER_DATE} every verdict is one metered call, HOLD included — the per-price columns are a revenue-sensitivity projection, not a backlog of foregone revenue.`,
  };
}

// ── Scoreboard shape ──────────────────────────────────────────────────────────

export interface FunnelScoreboard {
  computed_at: string;
  window: { days: number; from: string; to: string };
  data_freshness: {
    snapshot_generated_at: string | null;
    stripe_source: ActiveSubscriberTierCensus['source'] | 'unavailable';
  };
  paying_subscribers: {
    headline_source: 'stripe_live' | 'stripe_cache' | 'subscriber_profiles_fallback' | 'unavailable';
    by_tier: { starter: number | null; pro: number | null; enterprise: number | null };
    total: number | null;
    x402_separate: { payments_in_window: number | null; distinct_wallets_in_window: number | null; note: string };
    enrichment: { profiles_total: number; by_channel: Record<string, number> };
    reconciliation: Reconciliation;
  };
  free_signups: {
    reach_mcp_connect_all_time: number | null; // context line, NOT a signup
    signup_intent: {
      total_all_time: number | null;
      by_channel: Record<string, number>;
      weekly: Array<{ week: string; total: number; by_channel: Record<string, number> }>;
    };
    free_accounts: number | null; // free_keys + signup_emails = the free→paid denominator
    awareness_activation_collapse: { reach: number | null; intent: number | null; accounts: number | null };
  };
  conversion: {
    paid_over_free_accounts: number | null;
    paid_over_signup_intent: number | null;
    joinable_cohort: { attributed_conversions: number; total_conversions: number; note: string };
    unattributable_pct: number | null;
  };
  retention: RetentionBreakdown;
  intent_panel: {
    upgrade_cta_clicked: number | null;
    landing_cta_clicked: number | null;
    quota_hits: { soft: number | null; hard: number | null; block: number | null };
    tagged_vs_direct: { tagged: number; direct: number; direct_pct: number | null };
    identity_coverage: FunnelSnapshot['identity_coverage'];
  };
  /** The Telegram daily-digest client-TYPE split (24h), projected from the same getUsageStats(). */
  client_activity_24h: ClientActivity24h;
  /** FUNNEL-SCOREBOARD-V2: the two separate funnels (human web→Stripe · agent MCP→x402) + HOLD upside, windowed. */
  human_funnel: HumanFunnel;
  agent_funnel: AgentFunnel;
  hold_upside: HoldUpside;
  /** FUNNEL-FIX-ATTRIBUTION-W1: source-classified channel breakdown (first_touch_source), windowed. */
  source_channels: {
    by_source: Array<{ source: string; medium: string; count: number; pct: number | null; low_confidence: boolean }>;
    total: number;
    classified: number;
    coverage_pct: number | null; // classified / total (share NOT direct/unknown)
    note: string;
  };
  /**
   * IDENTITY-LIFECYCLE-W3 CH4 R3 — ADD-ONLY. Nothing above is re-keyed.
   *
   * `identity_claim_rate` is identity-bound buckets over ACTIVATED buckets, not over all keys:
   * a key that has never made a call has not chosen anything, and putting it in the denominator
   * would measure key minting rather than the decision this wave is trying to move.
   *
   * `elicitation` is reported over HANDSHAKING sessions only, with `low_sample` beside it. The
   * transport is stateless and `initialize` is optional, so sessions that never handshake are
   * counted separately and NEVER as "not capable" — that distinction is the whole reason the
   * column is nullable.
   */
  lifecycle: {
    /** `state` projects from the engine's ONE liveness predicate (LIFECYCLE-GOLIVE-SEMANTICS-W1 R3):
     *  live · blocked-master · shadow · rolled-back. `expired` is add-only (R2). */
    sends_by_step: Array<{ step: string; would_send: number; sent: number; suppressed: number; capped: number; expired: number; state: string }>;
    /** The global master (`LIFECYCLE_MODE`) as this process resolves it. Add-only. */
    master_mode: string;
    unsubscribes: number;
    bounces_complaints: number;
    bounce_rate_pct: number | null;
    /** UNCHANGED (add-only discipline). `bound` is ALL-TIME; `activated` is the selected window —
     *  so `pct` mixes windows and is rendered as `identity_claims_all_time` (the count), not a rate. */
    identity_claim_rate: { bound: number; activated: number; pct: number | null };
    /** R5: numerator AND denominator on the SAME 30-day window, independent of the selected one. */
    identity_claim_rate_30d: { bound: number; activated: number; pct: number | null; window_days: number };
    attributed_upgrades: number | null;
    elicitation: { handshaking: number; capable: number; no_handshake: number; capable_share: number | null; low_sample: boolean };
  };
  /**
   * GROWTH-METER-PRINCIPAL-W1 CH2 R2.3 — ADD-ONLY: activation and retention counted in PEOPLE where a
   * principal is recorded. `null` = its read failed (a warning says why), never a silent zero.
   */
  principal_funnel: PrincipalFunnel | null;
  daily: Array<{ date: string; signup_intent: number; conversions: number }>;
  warnings: string[];
}

/**
 * The lifecycle panel. Add-only, fail-soft, and honest about every zero.
 *
 * A zero here is a FACT for most of this wave's life: the engine ships dark, so `sent` is 0 by
 * construction until a step's own day-7 clock elapses. That is why the STATE is rendered beside
 * the counts — `shadow` next to a zero reads as "not lit yet", where a bare 0 reads as "broken".
 */
export async function computeLifecyclePanel(
  deps: ScoreboardDeps,
  thresholdMs: number,
  warnings: string[],
): Promise<FunnelScoreboard['lifecycle']> {
  const empty: FunnelScoreboard['lifecycle'] = {
    sends_by_step: [], master_mode: 'shadow', unsubscribes: 0, bounces_complaints: 0, bounce_rate_pct: null,
    identity_claim_rate: { bound: 0, activated: 0, pct: null },
    identity_claim_rate_30d: { bound: 0, activated: 0, pct: null, window_days: IDENTITY_CLAIM_WINDOW_DAYS },
    attributed_upgrades: null,
    elicitation: { handshaking: 0, capable: 0, no_handshake: 0, capable_share: null, low_sample: true },
  };
  try {
    const { LIFECYCLE_STEPS } = await import('./lifecycle-copy.js');
    const { listStepStates } = await import('./lifecycle/ledger.js');
    const { resolveMode, stepLiveState } = await import('./lifecycle/engine.js');
    const mode = resolveMode();
    const { readCensus } = await import('./lifecycle/census.js');
    const states = new Map((await listStepStates()).map((st) => [st.step, st]));

    const rows = await deps.query<{ step: string; status: string; c: number | string }>(
      `SELECT step, status, COUNT(*) AS c FROM lifecycle_sends GROUP BY step, status`, []);
    const sends_by_step = LIFECYCLE_STEPS.map((step) => {
      const of = (st: string) => Number(rows.find((r) => r.step === step && r.status === st)?.c ?? 0);
      const s2 = states.get(step);
      return {
        step,
        would_send: of('would_send'), sent: of('sent'),
        suppressed: of('suppressed'), capped: of('capped'), expired: of('expired'),
        // The ONE predicate. The copy this replaced read `live_since` alone and showed `live`
        // for 12 days while the master held every send (measured 2026-09-28).
        state: stepLiveState(mode, s2 ?? { live_since: null, rolled_back_at: null }),
      };
    });

    const supp = await deps.query<{ reason: string; c: number | string }>(
      `SELECT reason, COUNT(*) AS c FROM lifecycle_suppressions GROUP BY reason`, []);
    const n = (reason: string) => Number(supp.find((r) => r.reason === reason)?.c ?? 0);
    const unsubscribes = n('unsubscribe');
    const bounces_complaints = n('bounce') + n('complaint');
    const totalSent = sends_by_step.reduce((a, r) => a + r.sent, 0);

    // Identity-claim rate: bound over ACTIVATED. `safeRatio` returns null on a zero denominator,
    // which is the honest answer while nothing has been activated yet.
    const boundRows = await deps.query<{ c: number | string }>(
      `SELECT COUNT(*) AS c FROM free_keys WHERE email IS NOT NULL AND email <> ''`, []);
    const activatedRows = await deps.query<{ c: number | string }>(
      `SELECT COUNT(*) AS c FROM agent_sessions WHERE call_count >= 1 AND first_tier <> 'internal' AND first_seen >= ?`,
      [thresholdMs]);
    const bound = Number(boundRows[0]?.c ?? 0);
    const activated = Number(activatedRows[0]?.c ?? 0);

    // R5 — the same ratio on ONE window. MEASURED 2026-09-28: the row above divided 44 all-time
    // claims by 144 sessions from the 30D window (30.6 %); the windowed value was 14 / 144 = 9.7 %.
    // Both reads below take the SAME instant; the ISO/epoch-ms split is only the two tables'
    // column types (`free_keys.created_at` timestamp, `agent_sessions.first_seen` epoch-ms).
    const since30 = deps.now() - IDENTITY_CLAIM_WINDOW_DAYS * DAY_MS;
    const bound30Rows = await deps.query<{ c: number | string }>(
      `SELECT COUNT(*) AS c FROM free_keys WHERE email IS NOT NULL AND email <> '' AND created_at >= ?`,
      [new Date(since30).toISOString()]);
    const activated30Rows = await deps.query<{ c: number | string }>(
      `SELECT COUNT(*) AS c FROM agent_sessions WHERE call_count >= 1 AND first_tier <> 'internal' AND first_seen >= ?`,
      [since30]);
    const bound30 = Number(bound30Rows[0]?.c ?? 0);
    const activated30 = Number(activated30Rows[0]?.c ?? 0);

    // Lifecycle-attributed upgrades ride W1's Stripe metadata. NULL rather than 0 when the
    // column is unavailable: "we could not tell" and "there were none" are different findings.
    let attributed_upgrades: number | null = null;
    try {
      const up = await deps.query<{ c: number | string }>(
        `SELECT COUNT(*) AS c FROM subscriber_profiles WHERE channel = 'lifecycle'`, []);
      attributed_upgrades = Number(up[0]?.c ?? 0);
    } catch { attributed_upgrades = null; }

    const census = await readCensus(thresholdMs);

    return {
      sends_by_step,
      unsubscribes,
      bounces_complaints,
      bounce_rate_pct: totalSent > 0 ? (bounces_complaints / totalSent) * 100 : null,
      master_mode: mode,
      identity_claim_rate: { bound, activated, pct: safeRatio(bound, activated) },
      identity_claim_rate_30d: {
        bound: bound30, activated: activated30, pct: safeRatio(bound30, activated30), window_days: IDENTITY_CLAIM_WINDOW_DAYS,
      },
      attributed_upgrades,
      elicitation: {
        handshaking: census.handshaking, capable: census.capable,
        no_handshake: census.noHandshake, capable_share: census.capableShare,
        low_sample: census.lowSample,
      },
    };
  } catch (err) {
    warnings.push(`lifecycle panel unavailable: ${err instanceof Error ? err.message : String(err)}`);
    return empty;
  }
}

// ── GROWTH-METER-PRINCIPAL-W1 CH2 R2.3: the principal panel ──────────────────
//
// The funnels above count SESSIONS and the meter used to count network addresses, so one ChatGPT
// egress /24 was one "user". `request_log.principal_hash` (migration 061) records the person instead:
// a ChatGPT subject, HMAC'd in its own domain. This panel reads ONLY those rows; every caller without
// a principal (key, OAuth, ip) stays in the session-unit funnel above, which is not re-keyed.

/**
 * Migration 061 added the principal columns on this day and backfilled nothing, so no earlier row
 * can carry a principal: the bound loses nothing, and it keeps the read on the partial index
 * `idx_request_log_external_ts` instead of the whole of it (measured on signal-1, 2026-12-11).
 */
export const PRINCIPAL_RECORDED_FROM_ISO = '2026-12-11T00:00:00.000Z';

/** A principal's channel, read from its hash domain. Typed against the writer's domain list. */
const PRINCIPAL_CHANNELS: ReadonlyArray<{ domain: Parameters<typeof hashPlatformId>[0]; channel: string }> = [
  { domain: 'oai-subject-v1', channel: 'chatgpt' },
];
const UNKNOWN_PRINCIPAL_CHANNEL = 'unknown_platform';
const CHATGPT_CHANNEL = 'chatgpt';

/** The channel of one recorded principal hash; a domain this file does not name is its own channel. */
export function principalChannel(hash: string): string {
  for (const c of PRINCIPAL_CHANNELS) if (hash.startsWith(`${c.domain}:`)) return c.channel;
  return UNKNOWN_PRINCIPAL_CHANNEL;
}

export interface PrincipalFunnel {
  unit: 'principal';
  window: { key: FunnelWindow; from: string };
  /** The earliest recorded call of any principal (ISO), or null when none is recorded yet. */
  recorded_from: string | null;
  /** Principals whose FIRST recorded metered call falls inside the window. */
  activated: number;
  by_channel: Array<{ channel: string; principals: number; activated: number; low_confidence: boolean; retention: RetentionCurve }>;
  chatgpt_by_country: Array<{ country: string; activated: number }>;
  basis: string;
}

const PRINCIPAL_BASIS =
  'unit = principal: one ChatGPT user (its anonymized subject, request_log.principal_hash), recorded on /mcp '
  + 'since migration 061, forward-only. Metered calls only, internal bot excluded. Activated = the FIRST recorded '
  + 'call falls in the window, so a user who called before recording began counts as new until history accrues. '
  + 'Retention runs over every recorded principal of the channel. Callers without a principal (key, OAuth, ip) '
  + 'stay in the session-unit funnel above.';

/**
 * R2.3 — one read, aggregates folded in JS (dual-backend: no date functions). Fail-open: a failed read
 * is `null` plus a warning; an empty table is an honest zero panel. No hash leaves this function.
 */
export async function getPrincipalFunnel(
  window: FunnelWindow,
  deps: ScoreboardDeps,
  warnings: string[],
): Promise<PrincipalFunnel | null> {
  const nowMs = deps.now();
  const fromIso = windowIso(window, nowMs);
  const fromMs = Date.parse(fromIso);
  const bill = billablePredicate() ?? { sql: '1 = 0', params: [] };
  let rows: Array<{ principal_hash: unknown; client_country: unknown; first_ts: unknown; last_ts: unknown }>;
  try {
    rows = await deps.query(
      `SELECT principal_hash, client_country, MIN("timestamp") AS first_ts, MAX("timestamp") AS last_ts`
      + ` FROM request_log WHERE is_bot_internal = false AND "timestamp" >= ? AND principal_hash IS NOT NULL`
      + ` AND ${bill.sql} GROUP BY principal_hash, client_country`,
      [PRINCIPAL_RECORDED_FROM_ISO, ...bill.params],
    );
  } catch (err) {
    warnings.push(`principal_funnel read failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }

  // Fold the (principal, country) groups into one record per principal: its first and last call,
  // and the country its FIRST call carried.
  const byPrincipal = new Map<string, { first: number; last: number; country: string | null }>();
  for (const r of rows) {
    const first = toEpochMs(r.first_ts);
    const last = toEpochMs(r.last_ts);
    if (typeof r.principal_hash !== 'string' || first === null || last === null) continue;
    const country = typeof r.client_country === 'string' && r.client_country !== '' ? r.client_country : null;
    const seen = byPrincipal.get(r.principal_hash);
    if (!seen) { byPrincipal.set(r.principal_hash, { first, last, country }); continue; }
    if (first < seen.first) { seen.first = first; seen.country = country; }
    if (last > seen.last) seen.last = last;
  }

  const channels = new Map<string, Array<{ first: number; last: number }>>();
  const countries = new Map<string, number>();
  let activated = 0;
  let earliest: number | null = null;
  for (const [hash, p] of byPrincipal) {
    const channel = principalChannel(hash);
    const list = channels.get(channel) ?? [];
    list.push(p);
    channels.set(channel, list);
    earliest = earliest === null ? p.first : Math.min(earliest, p.first);
    if (p.first < fromMs) continue;
    activated += 1;
    if (channel === CHATGPT_CHANNEL) {
      const c = p.country ?? 'unknown';
      countries.set(c, (countries.get(c) ?? 0) + 1);
    }
  }

  const by_channel = [...channels].map(([channel, list]) => ({
    channel,
    principals: list.length,
    activated: list.filter((p) => p.first >= fromMs).length,
    low_confidence: lowConfidence(list.length),
    retention: computeRetentionCurve(list.map((p) => ({ firstSeenMs: p.first, lastSeenMs: p.last })), nowMs),
  })).sort((a, b) => b.activated - a.activated || (a.channel < b.channel ? -1 : a.channel > b.channel ? 1 : 0));
  const chatgpt_by_country = [...countries].map(([country, n]) => ({ country, activated: n }))
    .sort((a, b) => b.activated - a.activated || (a.country < b.country ? -1 : a.country > b.country ? 1 : 0));

  return {
    unit: 'principal',
    window: { key: window, from: fromIso },
    recorded_from: earliest === null ? null : new Date(earliest).toISOString(),
    activated,
    by_channel,
    chatgpt_by_country,
    basis: PRINCIPAL_BASIS,
  };
}

// ── Dependency injection ──────────────────────────────────────────────────────

export interface ScoreboardDeps {
  snapshot: (opts: { days: number }) => Promise<FunnelSnapshot>;
  stripeCensus: (now?: number) => Promise<ActiveSubscriberTierCensus | null>;
  listProfiles: () => Promise<SubscriberProfileRow[]>;
  usageStats: () => Promise<Record<string, unknown>>;
  query: <T>(sql: string, params?: unknown[]) => Promise<T[]>;
  now: () => number;
}

export const defaultScoreboardDeps: ScoreboardDeps = {
  snapshot: (opts) => generateFunnelSnapshot(opts),
  stripeCensus: (now) => countActiveSubscriptionsByTier(now),
  listProfiles: () => listSubscriberProfiles({ limit: 500 }),
  usageStats: () => getUsageStats(),
  query: (sql, params) => dbQuery(sql, params ?? []),
  now: () => Date.now(),
};

/** A single fail-open scalar read: returns null + a warning on any error/empty. */
async function scalar(
  deps: ScoreboardDeps,
  label: string,
  sql: string,
  params: unknown[],
  warnings: string[],
): Promise<number | null> {
  try {
    const rows = await deps.query<{ c: number | string }>(sql, params);
    return safeCount(rows[0]?.c);
  } catch (err) {
    warnings.push(`${label} failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/**
 * Compute the always-on funnel scoreboard. `opts.days` scopes the composed
 * snapshot + the x402/daily windows (default 90 — the full young-funnel span);
 * subscriber/free-account/reach totals are all-time by design.
 */
export async function getFunnelScoreboard(
  opts: { days?: number; window?: FunnelWindow } = {},
  deps: ScoreboardDeps = defaultScoreboardDeps,
): Promise<FunnelScoreboard> {
  const window: FunnelWindow = opts.window ?? 'all';
  const days = Math.min(Math.max(Math.trunc(opts.days ?? windowToDays(window) ?? 90), 1), 365);
  const nowMs = deps.now();
  const nowIso = new Date(nowMs).toISOString();
  const fromIso = new Date(nowMs - days * DAY_MS).toISOString();
  const warnings: string[] = [];

  // Compose the standing snapshot (funnel stages + intent + tier cohorts + identity coverage).
  let snap: FunnelSnapshot | null = null;
  try {
    snap = await deps.snapshot({ days });
    if (snap.warnings?.length) warnings.push(...snap.warnings.map(w => `snapshot: ${w}`));
  } catch (err) {
    warnings.push(`snapshot failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // ── Metric 1: paying subscribers (Stripe-live canonical + profiles enrichment + x402 separate) ──
  let census: ActiveSubscriberTierCensus | null = null;
  try { census = await deps.stripeCensus(nowMs); } catch (err) {
    warnings.push(`stripe census failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  let profiles: SubscriberProfileRow[] = [];
  try { profiles = await deps.listProfiles(); } catch (err) {
    warnings.push(`listProfiles failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const profAgg = aggregateProfiles(profiles);
  // OPS-SUBSCRIBER-STATUS-SOT-W1: projects the ONE owner of the column's meaning instead of
  // re-deriving it inline. Behaviour is UNCHANGED and must be: `countsInActiveCensus` is exactly
  // `active`, deliberately NOT the HEALTHY bucket, because the other side of this reconciliation
  // is a Stripe census built from `subscriptions.list({ status: 'active' })`. Widening it to
  // include `trialing` would compare two populations and move a PUBLISHED number.
  const activeProfiles = profiles.filter(p => countsInActiveCensus(p.status));
  // OPS-STRIPE-SUBSCRIPTION-TRUTH-W3 CH1: compare COMPOSITION, not just totals. The Stripe side
  // is the interval-aware census W1-CH2 added; the profiles side is folded from the same ACTIVE
  // rows the total uses, so the two figures can never be computed off different populations.
  const reconciliation = reconcileCounts(
    census ? census.total : null,
    activeProfiles.length,
    census?.composition,
    profilesComposition(activeProfiles),
  );
  // DECISION-CALL-V1-W3: SETTLED rows only (`settledPaymentSql`), the same predicate as the agent funnel.
  const { clause: settledClauseCensus, params: settledParamsCensus } = settledPaymentSql();
  const x402Payments = await scalar(
    deps, 'x402_payments',
    `SELECT COUNT(*) AS c FROM processed_x402_payments WHERE created_at >= ?${settledClauseCensus}`,
    [fromIso, ...settledParamsCensus], warnings,
  );
  // OPS-X402-WALLET-ATTRIBUTION-W1 (Q5): distinct paying wallets alongside the payment count,
  // operator self-settle AND unattributable empty-string rows excluded via the one shared predicate.
  // Every rail counts here; the agent funnel above counts Base alone, so the two differ on purpose.
  const { clause: extClauseCensus, params: extParamsCensus } = externalPayerSql();
  const x402Wallets = await scalar(
    deps, 'x402_wallets',
    `SELECT COUNT(DISTINCT lower(trim(payer_wallet))) AS c FROM processed_x402_payments WHERE created_at >= ?${settledClauseCensus}${extClauseCensus}`,
    [fromIso, ...settledParamsCensus, ...extParamsCensus], warnings,
  );

  const paying_subscribers: FunnelScoreboard['paying_subscribers'] = {
    headline_source: census ? census.source : (profiles.length ? 'subscriber_profiles_fallback' : 'unavailable'),
    by_tier: census
      ? { starter: census.starter, pro: census.pro, enterprise: census.enterprise }
      : { starter: null, pro: null, enterprise: null },
    total: census ? census.total : (profiles.length ? activeProfiles.length : null),
    x402_separate: {
      payments_in_window: x402Payments,
      distinct_wallets_in_window: x402Wallets,
      note: 'x402 micro-payments are a SEPARATE rail (per-call USDC or USDT0, not subscriptions) — never folded into the subscriber headline. Both counts read SETTLED payments only (a claimed-but-unsettled row is not a payment). distinct_wallets excludes operator self-settle (instrumentation_artifact) AND unattributable empty-string wallets (SEC-49). Rails counted: ' + LEDGER_RAILS.join(', ') + '.',
    },
    enrichment: { profiles_total: profAgg.total, by_channel: profAgg.byChannel },
    reconciliation,
  };

  // ── Metric 2: free signups micro-funnel (Reach → Intent → Accounts) ──
  const reachAllTime = await scalar(
    deps, 'reach_mcp_connect',
    `SELECT COUNT(DISTINCT session_id) AS c FROM funnel_events WHERE event_type = 'mcp_connect'`,
    [], warnings,
  );
  let signupRows: Array<{ created_at: unknown; channel: string | null }> = [];
  try {
    signupRows = await deps.query<{ created_at: unknown; channel: string | null }>(
      `SELECT created_at, channel FROM signup_attribution`, [],
    );
  } catch (err) {
    warnings.push(`signup_attribution read failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const signupByChannel: Record<string, number> = {};
  for (const r of signupRows) {
    const ch = r.channel || 'unknown';
    signupByChannel[ch] = (signupByChannel[ch] ?? 0) + 1;
  }
  const signupWeekly = bucketWeeklyByChannel(
    signupRows.map(r => ({ ms: toEpochMs(r.created_at), channel: r.channel || 'unknown' })),
  );
  const freeKeys = await scalar(deps, 'free_keys', `SELECT COUNT(*) AS c FROM free_keys`, [], warnings);
  const signupEmails = await scalar(deps, 'signup_emails', `SELECT COUNT(*) AS c FROM signup_emails`, [], warnings);
  const freeAccounts = (freeKeys === null && signupEmails === null) ? null : (freeKeys ?? 0) + (signupEmails ?? 0);
  const signupIntentTotal = signupRows.length ? signupRows.length : (signupRows.length === 0 && warnings.some(w => w.startsWith('signup_attribution')) ? null : 0);

  const free_signups: FunnelScoreboard['free_signups'] = {
    reach_mcp_connect_all_time: reachAllTime,
    signup_intent: { total_all_time: signupIntentTotal, by_channel: signupByChannel, weekly: signupWeekly },
    free_accounts: freeAccounts,
    awareness_activation_collapse: { reach: reachAllTime, intent: signupIntentTotal, accounts: freeAccounts },
  };

  // ── Metric 3: free→paid conversion (both denominators + honest unattributable) ──
  const paidTotal = paying_subscribers.total;
  const attributedConversions = profiles.filter(p => p.attribution_captured === true && p.converted_at).length;
  const totalConversions = profiles.filter(p => !!p.converted_at).length;
  const unattributable = totalConversions > 0
    ? (totalConversions - attributedConversions) / totalConversions
    : null;
  const conversion: FunnelScoreboard['conversion'] = {
    paid_over_free_accounts: safeRatio(paidTotal, freeAccounts),
    paid_over_signup_intent: safeRatio(paidTotal, signupIntentTotal),
    joinable_cohort: {
      attributed_conversions: attributedConversions,
      total_conversions: totalConversions,
      note: 'Cohort join is weak until the identity bridge (follow-up H0-FUNNEL-IDENTITY-BRIDGE-W1) — most conversions carry attribution_captured=false',
    },
    unattributable_pct: unattributable,
  };

  // ── Metric 4: retention — session return-retention, split by tier + connection source ──
  // (d90 null until a cohort matures; the bot alert-engine `internal` is excluded from
  // every curve so free/paid user retention isn't drowned by continuous polling.)
  let sessionRows: Array<{ session_id: unknown; first_seen: unknown; last_seen: unknown; first_tier: unknown; tiers_seen: unknown }> = [];
  try {
    sessionRows = await deps.query<{ session_id: unknown; first_seen: unknown; last_seen: unknown; first_tier: unknown; tiers_seen: unknown }>(
      `SELECT session_id, first_seen, last_seen, first_tier, tiers_seen FROM agent_sessions WHERE first_seen >= ?`,
      [nowMs - 180 * DAY_MS],
    );
  } catch (err) {
    warnings.push(`agent_sessions read failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  // Connection-layer ?src= acquisition source per session (the only channel that joins
  // to session activity). Parsed from mcp_connect meta_json in JS (cross-backend; mirrors
  // getIdentityCoverage in funnel-snapshot.ts). First labeled connect wins per session.
  let connectRows: Array<{ session_id: unknown; meta_json: unknown }> = [];
  try {
    connectRows = await deps.query<{ session_id: unknown; meta_json: unknown }>(
      `SELECT session_id, meta_json FROM funnel_events WHERE event_type = 'mcp_connect'`,
      [],
    );
  } catch (err) {
    warnings.push(`mcp_connect source read failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const sourceBySession = new Map<string, string>();
  for (const r of connectRows) {
    const sid = typeof r.session_id === 'string' ? r.session_id : null;
    if (!sid || sourceBySession.has(sid)) continue;
    let src = 'untagged';
    try {
      const m = r.meta_json ? (JSON.parse(String(r.meta_json)) as Record<string, unknown>) : {};
      if (typeof m.src === 'string' && m.src) src = m.src;
      else if (typeof m.source === 'string' && m.source) src = m.source;
    } catch { /* malformed meta → untagged */ }
    sourceBySession.set(sid, src);
  }
  const retSessions: RetentionSession[] = [];
  for (const r of sessionRows) {
    const fs = toEpochMs(r.first_seen);
    const ls = toEpochMs(r.last_seen);
    if (fs === null || ls === null) continue;
    const sid = typeof r.session_id === 'string' ? r.session_id : '';
    retSessions.push({
      firstSeenMs: fs,
      lastSeenMs: ls,
      tierBucket: classifyTierBucket(r.first_tier, r.tiers_seen),
      channel: sourceBySession.get(sid) ?? 'untagged',
    });
  }
  const retention = computeRetentionBreakdown(retSessions, nowMs);

  // ── Intent panel ──
  const tagged = Object.entries(signupByChannel)
    .filter(([ch]) => ch !== 'direct' && ch !== 'unknown')
    .reduce((s, [, n]) => s + n, 0);
  const direct = signupByChannel['direct'] ?? 0;
  const intent_panel: FunnelScoreboard['intent_panel'] = {
    upgrade_cta_clicked: snap?.funnel.upgrade_cta_clicked ?? null,
    landing_cta_clicked: snap?.funnel.landing_cta_clicked ?? null,
    quota_hits: {
      soft: snap?.funnel.quota_hit_soft ?? null,
      hard: snap?.funnel.quota_hit_hard ?? null,
      block: snap?.funnel.quota_hit_block ?? null,
    },
    tagged_vs_direct: { tagged, direct, direct_pct: safeRatio(direct, tagged + direct) },
    identity_coverage: snap?.identity_coverage ?? { identified: null, fallback: null, anonymous: null, coverage_pct: null },
  };

  // ── Client-type split (24h) — projected from the digest's own getUsageStats ──
  let usage: Record<string, unknown> | null = null;
  try { usage = await deps.usageStats(); } catch (err) {
    warnings.push(`usageStats failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const client_activity_24h = projectClientActivity(usage);

  // ── V2 dual funnels (human + agent) + HOLD upside, scoped to the selected window ──
  const [human_funnel, agent_funnel, hold_upside] = await Promise.all([
    getHumanFunnel(window, deps),
    getAgentFunnel(window, deps),
    getHoldUpside(window, deps),
  ]);

  // ── FUNNEL-FIX-ATTRIBUTION-W1: source-classified channels (first_touch_source), windowed ──
  const srcThresholdMs = days >= 365 && window === 'all' ? 0 : nowMs - days * DAY_MS;
  let srcRows: Array<{ source: string | null; c: number | string }> = [];
  try {
    srcRows = await deps.query<{ source: string | null; c: number | string }>(
      `SELECT first_touch_source AS source, COUNT(*) AS c FROM agent_sessions WHERE first_tier <> 'internal' AND first_seen >= ? GROUP BY first_touch_source`,
      [srcThresholdMs],
    );
  } catch (err) {
    warnings.push(`source_channels read failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  const srcTotal = srcRows.reduce((s, r) => s + (safeCount(r.c) ?? 0), 0);
  const srcClassified = srcRows.filter(r => r.source && r.source !== 'unknown').reduce((s, r) => s + (safeCount(r.c) ?? 0), 0);
  const source_channels: FunnelScoreboard['source_channels'] = {
    by_source: srcRows.map(r => {
      const count = safeCount(r.c) ?? 0;
      return {
        source: r.source || 'direct/unknown',
        medium: r.source ? mediumForSource(r.source as AttributionSource) : 'direct',
        count,
        pct: srcTotal > 0 ? count / srcTotal : null,
        low_confidence: lowConfidence(count),
      };
    }).sort((a, b) => b.count - a.count),
    total: srcTotal,
    classified: srcClassified,
    coverage_pct: srcTotal > 0 ? srcClassified / srcTotal : null,
    note: 'first_touch_source per session (write-once), new-traffic-forward — pre-fix sessions have no source (counted as direct/unknown). Internal bot excluded.',
  };

  // ── Daily timeseries (signup intent + conversions) ──
  const signupDaily = bucketDaily(signupRows.map(r => toEpochMs(r.created_at)), nowMs, Math.min(days, 90));
  const convDaily = bucketDaily(profiles.map(p => toEpochMs(p.converted_at)), nowMs, Math.min(days, 90));
  const daily = signupDaily.map((d, i) => ({
    date: d.date,
    signup_intent: d.count,
    conversions: convDaily[i]?.count ?? 0,
  }));

  // ── IDENTITY-LIFECYCLE-W3 CH4 R3 — lifecycle rows. Every read is wrapped: this panel is
  // telemetry, and a scoreboard that 500s because one add-only section could not be computed is
  // worse than a scoreboard that says it could not compute it. Failures land in `warnings`.
  const lifecycle = await computeLifecyclePanel(deps, srcThresholdMs, warnings);
  // GROWTH-METER-PRINCIPAL-W1 CH2 R2.3 — add-only, fail-open like the lifecycle panel.
  const principal_funnel = await getPrincipalFunnel(window, deps, warnings);

  return {
    computed_at: nowIso,
    window: { days, from: fromIso, to: nowIso },
    lifecycle,
    data_freshness: {
      snapshot_generated_at: snap?.generated_at ?? null,
      stripe_source: census ? census.source : 'unavailable',
    },
    paying_subscribers,
    free_signups,
    conversion,
    retention,
    intent_panel,
    client_activity_24h,
    human_funnel,
    agent_funnel,
    hold_upside,
    source_channels,
    principal_funnel,
    daily,
    warnings,
  };
}
