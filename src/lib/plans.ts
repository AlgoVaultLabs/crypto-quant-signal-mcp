/**
 * plans.ts — the ONE machine-readable source of truth for the paid plan ladder
 * (OPS-QUOTA-EXHAUSTION-NOTICE-W1, 2026-08-02).
 *
 * Why this module exists: before this wave the plan facts were derived THREE times and
 * nowhere machine-readably —
 *   - call allowances lived in `license.ts:getMonthlyQuota` (a switch of literals),
 *   - dollar prices lived ONLY as HTML literals in `signup-flow.ts:renderPlanCards`
 *     and `welcome-page.ts`,
 *   - the quota-exhaustion notice restated BOTH ("Starter, 3,000 calls/mo, $9.99") as a
 *     third copy inside a template string.
 * A price move therefore had to be found in three unrelated files, and the notice — the
 * single highest-intent surface the product has — was the copy most likely to rot.
 * Per the CLAUDE.md single-derivation rule: compute the fact ONCE, project everywhere.
 *
 * LEAF MODULE — imports nothing, so every consumer (the pure `quota-notice` formatter,
 * `license.ts`, the HTML renderers) can read it without an import cycle.
 *
 * PUBLIC-COPY NOTE: `priceUsdMonthly` is here so a RECOMMENDATION can be computed from it
 * (the x402 break-even), NOT so the notice can print it. The notice links to the plan page
 * rather than inlining a dollar figure — a link cannot go stale.
 */

export type PaidPlanId = 'starter' | 'pro' | 'enterprise';

/**
 * Billing cadence.
 *
 * Declared HERE, in the plan SoT, for exactly the reason `PaidPlanId` is: an interval must not
 * be able to exist in billing that the plan ladder does not know how to price. `stripe.ts`
 * re-exports it, so every existing import site is unchanged (verified: it had no external
 * importers when this moved — OPS-STRIPE-SUBSCRIPTION-TRUTH-W1).
 *
 * `unknown` is deliberately NOT a member. It is a property of a stored RECORD ("we have not
 * established which cadence this row was sold on"), never of a plan, so it lives with the
 * record — see `StoredBillingInterval` in `subscriber-attribution.ts`.
 */
export type BillingInterval = 'month' | '6month';

export interface PlanSpec {
  /** Display name as it appears in public copy. */
  readonly label: string;
  /** Monthly call allowance. The SoT `getMonthlyQuota` projects from. */
  readonly monthlyCalls: number;
  /**
   * Per-UTC-day call allowance, or `null` when the plan has no daily ceiling
   * (PRICING-FLAT-CALL-BILLING-AND-6MONTH-W1, R-B). The SoT `getDailyCap` projects from.
   *
   * TWO METERS, REFUSING INDEPENDENTLY. Monthly caps the budget; daily shapes the pacing. A
   * call is refused when EITHER is exhausted, so this is not a sub-limit of `monthlyCalls` and
   * `dailyCalls * 31` is deliberately not equal to it.
   *
   * `null` is "no daily ceiling", never "zero" — Enterprise is a contact-us tier whose pacing
   * is whatever a real deal sets, so it must not be fabricated here.
   */
  readonly dailyCalls: number | null;
  /** Monthly subscription price in USD. */
  readonly priceUsdMonthly: number;
  /**
   * Annual prepay price in USD, or `undefined` when the plan is not sold annually
   * (PRICING-ANNUAL-AND-HOLD-PROMISE-W1). Enterprise is deliberately absent — it is a
   * contact-us tier with no self-serve price at all.
   *
   * The allowance does NOT change with interval: an annual Starter still gets
   * `monthlyCalls` per month. Interval is a billing cadence, never an entitlement.
   *
   * ⚠️ RETIRED BY CH6 of PRICING-FLAT-CALL-BILLING-AND-6MONTH-W1 (R-C): 6-month prepay
   * REPLACES annual. It survives this chapter only so `plans.ts` and its consumers move in
   * separate, individually-green commits — CH6 removes the field, the `'year'` interval and
   * every annual delegate together with `signup-flow.ts` and the annual suites.
   */
  readonly priceUsdAnnual?: number;
  /**
   * Six-month prepay price in USD, or `undefined` when the plan is not sold on it.
   * Architect-set (Mr.1, R-C): Starter $39.90, Pro $129. Standing prices — no scarcity framing.
   */
  readonly priceUsd6Month?: number;
}

/**
 * The paid ladder. Free (500/mo + 100/day) is not a plan — it is the absence of one.
 *
 * Prepay prices are architect-set, NOT derived from a discount rate: the two discounts differ
 * because they were chosen per-tier. Every *displayed* discount is computed back off these
 * numbers by `planPrepaySavingsPct`, so the page can never claim a percentage the price does
 * not support.
 */
export const PLANS: Readonly<Record<PaidPlanId, PlanSpec>> = {
  starter: { label: 'Starter', monthlyCalls: 10_000, dailyCalls: 1_000, priceUsdMonthly: 9.99, priceUsdAnnual: 79, priceUsd6Month: 39.90 },
  pro: { label: 'Pro', monthlyCalls: 100_000, dailyCalls: 10_000, priceUsdMonthly: 49, priceUsdAnnual: 299, priceUsd6Month: 129 },
  enterprise: { label: 'Enterprise', monthlyCalls: 100_000, dailyCalls: null, priceUsdMonthly: 299 },
};

/**
 * PRICING-PREPAID-FIRST-W1 — THE ONE SETTING for which paid period a paid surface LEADS with.
 *
 * `'6month'`: the pricing page cards and the welcome page offer the six-month prepay first and the
 * monthly price second. `'month'` turns both back to monthly-first. Neither surface hard-codes an
 * order any more: they take it from `paidIntervalOrder()` below and build every checkout link
 * through `paidCheckoutHref()` (`paid-links.ts`), and `/api/plans/public` publishes this value as
 * `lead_interval` so a machine consumer can read the same order instead of guessing it.
 *
 * Changing it is a pricing decision, not a refactor: it changes what a buyer is offered first. It
 * orders the prices in `PLANS` above and never alters one.
 */
export const LEAD_BILLING_INTERVAL: BillingInterval = '6month';

/**
 * Free-tier monthly call allowance. Operator-FROZEN at 200 (Mr.1, 2026-08-09, R-B amended).
 *
 * Raised 100 → 200 in the same deploy that made EVERY verdict chargeable (R-A). The cutover
 * comparison is against what PRODUCTION runs, which is 100 — the 2026-08-08 value of 500 was
 * amended to 200 on 2026-08-09 and never shipped, so it is not a baseline anything migrates from.
 * Measured on signal-1 2026-08-09 over the 232 free trackers whose rolling period is still open:
 * 12 exceed 100, 7 exceed 200, 3 exceed 500. Raising the wall therefore strands NOBODY — the 7
 * above 200 are a subset of the 12 already walled today, and the 5 sitting between 101 and 200
 * are un-walled by the change. (Against the never-shipped 500 the picture reverses: 200 would
 * wall 4 more, which is why the amendment is a real decision and not a no-op.)
 *
 * The dominant migration effect is NOT the cap arithmetic, it is R-A: every historical
 * `call_count` was accumulated under HOLD-free metering, so it understates what the same traffic
 * consumes once every verdict counts. At the measured 98.6% hold rate consumption accelerates
 * ~72x while the ceiling only doubles — the new ladder is deliberately tighter per ACTIONABLE
 * verdict, which is the point, not an oversight.
 *
 * The amendment also un-breaks `recommendPath`: see `subscriptionBreakEvenCalls` below.
 *
 * 🛑 The API / MCP surface's number ONLY. The Telegram bot has its own allowance,
 * `FREE_TELEGRAM_MONTHLY_ALERTS` below. The two are separate on purpose (different surface,
 * different unit) and must not be re-coupled: moving this number must never move Telegram's.
 */
export const FREE_MONTHLY_CALLS = 200;

/**
 * Free-tier per-UTC-day call allowance (R-B). Resets at 00:00 UTC (R-D) — a calendar boundary
 * that can be STATED in copy, unlike the rolling monthly window which starts at each caller's
 * own first call and therefore resets on a date nobody can be told in advance.
 */
export const FREE_DAILY_CALLS = 100;

/**
 * The Telegram bot's free allowance: DELIVERED ALERTS per rolling 30-day window. Set to 100 by
 * Mr.1 on 2026-10-08 ("Lower the Telegram free limit from 200 to 100"). The API / MCP free tier
 * above is untouched.
 *
 * WHY A SEPARATE CONSTANT. GROWTH-TG-QUOTA-PARITY-W1 (2026-08-27) stopped the bot hand-typing its
 * allowance by pointing it at `FREE_MONTHLY_CALLS`, the API's number. That made the bot DERIVE
 * its figure, which stays, but it also COUPLED the two surfaces: moving either number moved both.
 * This constant retires the coupling by surface, not globally. The bot still reads its allowance
 * from this file, through `GET /api/plans/public` → `free.telegram`; only the shared number goes.
 *
 * THE UNIT DIFFERS TOO, and that is unchanged: the API meters a returned VERDICT (a HOLD is a
 * call), while the bot meters a DELIVERED ALERT (a silent HOLD costs nothing). Copy says `alerts`
 * for this number and `calls` for the API's (`algovault-bot` `docs/METERING-DIVERGENCE.md`).
 *
 * The bot stamps each 30-day window with the allowance it opened under and serves
 * max(stamp, this value) while the window is open. So lowering this walls nobody mid-window,
 * and raising it applies at once.
 */
export const FREE_TELEGRAM_MONTHLY_ALERTS = 100;

/**
 * The Telegram bot's per-UTC-day alert cap — the API's daily cap, DERIVED and never typed (the
 * daily cap was not changed by the 2026-10-08 ruling). Against a 100-alert month it binds only
 * for a chat whose monthly allowance is above 100 (a referral bonus, or a window opened under
 * the old allowance). That is why Telegram copy states it only where it is material.
 */
export const FREE_TELEGRAM_DAILY_ALERTS = FREE_DAILY_CALLS;

/** The plan a free caller is upsold to. Every free→paid CTA points here. */
export const DEFAULT_UPGRADE_PLAN: PaidPlanId = 'starter';

/** Locale-grouped monthly allowance for copy (`10,000`). Never hand-typed at a call site. */
export function planCallsLabel(id: PaidPlanId): string {
  return PLANS[id].monthlyCalls.toLocaleString('en-US');
}

/**
 * Locale-grouped DAILY allowance for copy (`1,000`), or null when the plan has no daily cap.
 *
 * 🛑 null is a REFUSAL, not "unlimited" and not zero. Enterprise carries `dailyCalls: null`
 * because no real deal has set one; a caller rendering copy must OMIT the bullet rather than
 * print a fabricated number or the word "unlimited", which R-E removed from this ladder.
 *
 * The daily cap is a SECOND meter, not a slice of the monthly one — a call is refused when
 * EITHER is exhausted — so copy states it as its own atomic bullet ("Up to 1,000 calls/day")
 * rather than folding it into the monthly line, where it would read as a sub-limit.
 */
export function planDailyCallsLabel(id: PaidPlanId): string | null {
  const d = PLANS[id].dailyCalls;
  return typeof d === 'number' ? d.toLocaleString('en-US') : null;
}

/** Locale-grouped free-tier allowances for copy (`200`, `100`). Same atomic-bullet rule. */
export function freeCallsLabel(): string {
  return FREE_MONTHLY_CALLS.toLocaleString('en-US');
}

/** @see freeCallsLabel — the free tier's per-UTC-day cap, as it renders in copy. */
export function freeDailyCallsLabel(): string {
  return FREE_DAILY_CALLS.toLocaleString('en-US');
}

// ── GROWTH-AGENT-SIGNIN-STEPUP-W1-V2 — the ANONYMOUS allowance (R-1 · R-2 · R-4 · R-5) ──────────
//
// ONE value for every caller with no email-bound identity — no credential, a MALFORMED one, or an
// email-less (ephemeral) key — read by the meter (`license.ts`), `GET /api/plans/public`
// (`free.keyless`) and the wall copy (`quota-notice.ts`). Email-bound and paid keys never read it.
// It is a second VALUE for the same counter, never a second counter: the tracker key does not move.
//
// THREE MODES, ONE RESOLVER (R2.2). `off` and `shadow` keep the anonymous allowance at
// FREE_MONTHLY_CALLS — byte-identical to the pre-wave meter. `shadow` only RECORDS who the move to N
// would ask to sign in (`stepup_would_gate`). `live` makes the allowance N; it is set only on Mr.1's
// CH4 ruling. Any other value — including `wall`, which belongs to the deferred
// GROWTH-AGENT-SIGNIN-OAUTH-W1 — resolves to `off`, so a typo can never tighten the wall.

/** The resolved step-up mode. */
export type StepupMode = 'off' | 'shadow' | 'live';

/**
 * `STEPUP_MODE` → the mode every reader projects from. Unknown, empty or absent → `off`.
 * Read at call time, so the container's env is the only source; the boot line in `index.ts`
 * prints what the running server resolved (the read-back an env flip is verified against).
 */
export function resolveStepupMode(env: NodeJS.ProcessEnv = process.env): StepupMode {
  const v = (env.STEPUP_MODE ?? '').trim().toLowerCase();
  return v === 'shadow' || v === 'live' ? v : 'off';
}

/**
 * N — the anonymous monthly allowance once the move is ruled. PRE-REGISTERED, not tuned:
 * computed by GROWTH-AGENT-SIGNIN-STEPUP-W1-V2 CH1 on 2026-10-12 (T0 07:42:12Z, vault
 * `audits/GROWTH-AGENT-SIGNIN-STEPUP-W1-step0.md`) by rule R1.4 — n ≥ 30 →
 * N = min(100, max(20, 10·⌈P80/10⌉)) over x = metered calls in the first 24 h of each direct
 * bucket first seen in the 30 d window. Inputs: n = 129, P80 = 11.6 (percentile_cont; the
 * discrete P80 of 14 gives the same N) → N = 20. Four in five direct first sessions finish under
 * it; the ask lands on returning use.
 *
 * APPLIES ONLY WHEN STEPUP_MODE=live (`effectiveKeylessMonthlyCalls`). Mr.1 may replace it at the
 * CH4 ruling (N′), with that ruling and its date recorded here.
 */
export const FREE_KEYLESS_MONTHLY_CALLS_RULED = 20;

/**
 * The anonymous monthly allowance IN FORCE: N when `live`, otherwise FREE_MONTHLY_CALLS.
 * The daily cap for an anonymous caller is min(this, FREE_DAILY_CALLS) — derived in the meter.
 */
export function effectiveKeylessMonthlyCalls(mode: StepupMode = resolveStepupMode()): number {
  return mode === 'live' ? FREE_KEYLESS_MONTHLY_CALLS_RULED : FREE_MONTHLY_CALLS;
}

/**
 * Locale-grouped N for copy (`20`) — the RULED value, mode-independent on purpose: §Copy F's
 * statements ("Try {N} calls with no sign-in") are published for the `live` world, and a build
 * that runs with no STEPUP_MODE must not bake 200 into them.
 */
export function freeKeylessCallsLabel(): string {
  return FREE_KEYLESS_MONTHLY_CALLS_RULED.toLocaleString('en-US');
}

/**
 * Price as it renders in copy (`$9.99`, `$49`), or `null` for a plan sold by CONTACT.
 *
 * 🛑 `null` is a REFUSAL, not a zero and not "free" — the same refusal `planDailyCallsLabel`,
 * `planPrepayTotalUsd` and `planPrepayMonthlyRateUsd` already carry. A caller rendering copy must
 * OMIT the price entirely; printing `null`, `$null`, `$0` or a fabricated figure is the defect
 * this refusal exists to make unwritable. Trailing `.00` is never emitted.
 *
 * WHY IT NEEDED ONE. Until OPS-PLANS-PUBLIC-ENTERPRISE-DEPRICE-W1 this was the ONLY price helper
 * in this file with no null branch: it returned `"$299"` for enterprise, because `priceUsdMonthly`
 * is a required field and enterprise genuinely carries 299 (ENTERPRISE_PRICE_ID stays live and
 * unarchived in Stripe so an in-flight subscription never breaks). But 299 is an ENFORCEMENT and
 * billing value, never publishable copy: `brand-facts.md:552` lists "$299/mo as an Enterprise list
 * price" as a HIGH-severity forbidden phrase and `:143` states Enterprise no longer publishes a
 * price. CH1 of that wave found the same loaded gun already fired on `/api/plans/public`; this is
 * the same gun behind a different door, and the next surface to call this for enterprise would
 * have re-published the number.
 *
 * Enforcement is not the commercial offer. `license.ts` keeps enforcing enterprise's quota
 * unchanged; only what is RENDERED refuses.
 */
export function planPriceLabel(id: PaidPlanId): string | null {
  const spec = PLANS[id];
  if (!planPublishesSelfServePrice(id)) return null;
  const p = spec.priceUsdMonthly;
  return `$${Number.isInteger(p) ? p : p.toFixed(2)}`;
}

/**
 * Does this plan publish a self-serve monthly price at all?
 *
 * DECLARED, never inferred. Every tempting inference is wrong: `dailyCalls === null` is about
 * PACING, `priceUsd6Month === undefined` is about a TERM nobody priced, and `priceUsdMonthly`
 * cannot carry it because a contact-us tier still needs a live Stripe Price for in-flight
 * subscriptions. There is no existing field that means "sold by contact", which is precisely why
 * every renderer had hardcoded the judgement separately — `signup-flow.ts` its contact-us line,
 * `emit-pricing-tokens.mjs` its "Custom volume — contact us" string — and why the ONE surface
 * nobody had told, the machine-readable `/api/plans/public`, published the figure.
 *
 * ⚠️ RESIDUAL DEBT, named rather than hidden: `plans-public-api.ts` declares the same set as
 * `CONTACT_US_PLANS` because that wave's chapter firewall split the two files across chapters, so
 * no single chapter could create one predicate. NO TEST CROSS-CHECKS THEM — an earlier version of
 * this comment claimed `tests/plans-public-api.test.ts` "pins the two against each other", and it
 * does not: that file imports neither `CONTACT_SALES_PLANS` nor `planPriceLabel`. What is actually
 * true is weaker and worth stating precisely, because a reader who believes in a cross-check that
 * does not exist stops looking for one: each set is pinned INDEPENDENTLY to the same literal
 * `['enterprise']` — here by `tests/unit/plan-price-label-refusal.test.ts`, there by
 * `tests/plans-public-api.test.ts` — so a divergence does fail loudly, but via a shared literal
 * asserted twice, never via a comparison of the two. `OPS-PLANS-CONTACT-US-PREDICATE-W{NEXT}` owns
 * collapsing them into this one; building the cross-check here would duplicate that wave.
 */
export function planPublishesSelfServePrice(id: PaidPlanId): boolean {
  return !CONTACT_SALES_PLANS.includes(id);
}

/**
 * Plans sold by CONTACT, with no publishable self-serve figures.
 *
 * Exported so a renderer can ask the question rather than hardcoding the answer a sixth time.
 */
export const CONTACT_SALES_PLANS: readonly PaidPlanId[] = ['enterprise'];

// ── Prepay terms (PRICING-ANNUAL-AND-HOLD-PROMISE-W1 → PRICING-FLAT-CALL-BILLING-AND-6MONTH-W1) ──
//
// Every prepay figure on every surface is COMPUTED from the term total + `priceUsdMonthly`.
// Nothing downstream may hand-type "$39.90", "$6.65/mo" or "Save 33%": the whole point of the
// single-derivation rule here is that moving a price moves the badge, the effective rate and
// the copy together, so the page cannot advertise a discount the price does not support.
//
// The helpers are GENERIC in `months` (`planPrepay*`) rather than one named family per term.
// That is the R-C lesson made structural: a `planAnnual*` family had the term welded into its
// name, so replacing the term meant replacing the API and every call site. See the CH7 note
// below for what survived the annual retirement and why.

/**
 * The MONTHLY RATE in USD that a subscription on (`plan`, `interval`) contributes to MRR, or
 * null when that pair has no price. UNROUNDED.
 *
 * THE single derivation of "what is this subscription worth per month", and the reason
 * OPS-STRIPE-SUBSCRIPTION-TRUTH-W1 exists. `subscriber_profiles.amount_usd` stores the CHARGE:
 * an annual Starter writes $79 on one day and nothing for eleven months, so `SUM(amount_usd)`
 * is not MRR and never can be. Worse, a $79 annual prepayment and a hypothetical $79 monthly
 * charge are the same number — **a stored amount without a period is not a rate**. The rate is
 * therefore derived HERE from the two architect-set prices and materialised onto the row beside
 * the charge; it is never arithmetic on the charge, which cannot tell those two cases apart.
 *
 * Rounding is the caller's presentation choice. `planAnnualMonthlyEquivalent` formats from this
 * exact unrounded value, so the buyer-facing "$6.58/mo effective" label on the pricing page and
 * the MRR arithmetic can never disagree about what an annual Starter is worth.
 *
 * 🛑 **null is a REFUSAL, not a zero.** Enterprise is sold monthly-only (`priceUsdAnnual`
 * absent), so an Enterprise annual rate does not exist and must not be fabricated by dividing a
 * price nobody set. Callers EXCLUDE a null from MRR rather than adding 0 — a plan we cannot
 * price is not a plan worth nothing.
 *
 * _(Architect ruling 2026-08-05: this replaces the spec's AC 2.4 "no `/12` literal", which
 * banned the mechanism where it meant to require the guard. The property is (a) derive from
 * `PLANS`, never from the charge; (b) refuse rather than fabricate; (c) the divisor appears
 * ONCE. A `MONTHS_PER_YEAR` constant was explicitly rejected: naming the divisor at one
 * of two adjacent call sites and not the other manufactures the drift class this arc retired.)_
 *
 * 🔄 **THAT REJECTION IS DELIBERATELY OVERTURNED** by PRICING-FLAT-CALL-BILLING-AND-6MONTH-W1
 * (CH2), and the reasoning is worth keeping because both rulings were right at the time. With
 * exactly TWO intervals and ONE divisor, naming `12` bought nothing and split the derivation
 * across a constant and its only use. With THREE (`month`, `6month`, `year` mid-migration) the
 * divisor becomes a per-interval FACT, and a fact that varies by case belongs in a table the
 * type system can force you to complete — `INTERVAL_MONTHS` below. The property the original
 * ruling protected (the divisor appears ONCE) is strengthened, not weakened: it now appears
 * once PER INTERVAL, in one exhaustive `Record`, and `tsc` fails the build if a new interval
 * forgets its months.
 */
export function planMonthlyRateUsd(id: PaidPlanId, interval: BillingInterval): number | null {
  return planPrepayMonthlyRateUsd(id, INTERVAL_MONTHS[interval]);
}

// ── Interval-neutral prepay derivation (PRICING-FLAT-CALL-BILLING-AND-6MONTH-W1 CH2) ──
//
// Everything below is parameterised by a MONTH COUNT rather than a `BillingInterval` token, so
// the 6-month prepay that CH6 introduces needs no second copy of this arithmetic. `BillingInterval`
// is the BILLING vocabulary (what Stripe sold); months are the UNIT the maths needs. Keeping them
// separate is what lets CH6 widen the union and drop `'year'` without touching a single formula.

/**
 * Months billed per interval. EXHAUSTIVE by construction: adding a member to `BillingInterval`
 * without adding its months here is a `tsc` error, which is the whole reason this is a `Record`
 * and not a lookup with a default.
 */
export const INTERVAL_MONTHS: Readonly<Record<BillingInterval, number>> = { month: 1, '6month': 6 };

/**
 * The paid billing periods in the order a paid surface offers them (PRICING-PREPAID-FIRST-W1):
 * `lead` first, then every other `BillingInterval`, shortest term first.
 *
 * The members come from `INTERVAL_MONTHS`' KEYS, so a new interval joins every surface's order
 * without a second list to update. The tail is sorted by months rather than left in object-key
 * order: an order a buyer sees is never rented from iteration order. Pure; `lead` is injectable so
 * a test can render either order without touching `LEAD_BILLING_INTERVAL`.
 */
export function paidIntervalOrder(lead: BillingInterval = LEAD_BILLING_INTERVAL): BillingInterval[] {
  const rest = (Object.keys(INTERVAL_MONTHS) as BillingInterval[])
    .filter((interval) => interval !== lead)
    .sort((a, b) => INTERVAL_MONTHS[a] - INTERVAL_MONTHS[b]);
  return [lead, ...rest];
}

/** Months in the six-month prepay term (R-C). Now also `INTERVAL_MONTHS['6month']`. */
export const PREPAY_6MONTH_MONTHS = 6;

/**
 * Months in the retired ANNUAL term. `'year'` left `BillingInterval` in CH6 (R-C: 6-month
 * prepay REPLACES annual), but the annual copy helpers below still render live on the pricing
 * page until CH7 takes them down, and `StoredBillingInterval` must keep reading `'year'` rows
 * forever. This names the divisor for those two survivors without re-admitting the token to the
 * billing vocabulary. CH7 removes it with the last annual helper.
 */
export const PREPAY_ANNUAL_MONTHS = 12;

/**
 * Total USD charged up-front for a `months`-long prepay term, or null when the plan is not sold
 * on that term. `months === 1` is the ordinary monthly subscription.
 *
 * 🛑 null is a REFUSAL, not a zero (see `planMonthlyRateUsd`) — a term nobody priced must never
 * be fabricated by scaling a term that was priced.
 */
export function planPrepayTotalUsd(id: PaidPlanId, months: number): number | null {
  const spec = PLANS[id];
  if (months === 1) return spec.priceUsdMonthly;
  if (months === PREPAY_6MONTH_MONTHS) return spec.priceUsd6Month ?? null;
  if (months === PREPAY_ANNUAL_MONTHS) return spec.priceUsdAnnual ?? null; // retired by CH7 with the copy
  return null;
}

/** UNROUNDED monthly rate a `months`-term prepay contributes to MRR, or null. */
export function planPrepayMonthlyRateUsd(id: PaidPlanId, months: number): number | null {
  const total = planPrepayTotalUsd(id, months);
  if (total === null || months <= 0) return null;
  return total / months;
}

/** Prepay total as it renders in copy (`$39.90`, `$129`), or null. */
export function planPrepayPriceLabel(id: PaidPlanId, months: number): string | null {
  const total = planPrepayTotalUsd(id, months);
  if (total === null) return null;
  return `$${Number.isInteger(total) ? total : total.toFixed(2)}`;
}

/** What a prepay term works out to per month (`$6.65`, `$21.50`), or null. */
export function planPrepayMonthlyEquivalent(id: PaidPlanId, months: number): string | null {
  const rate = planPrepayMonthlyRateUsd(id, months);
  if (rate === null) return null;
  return `$${rate.toFixed(2)}`;
}

/** Whole-percent saving of a prepay term vs paying monthly for the same span, or null. */
export function planPrepaySavingsPct(id: PaidPlanId, months: number): number | null {
  const total = planPrepayTotalUsd(id, months);
  const monthly = PLANS[id].priceUsdMonthly;
  if (total === null || monthly <= 0 || months <= 0) return null;
  return Math.round((1 - total / (monthly * months)) * 100);
}

/** True when the plan is sold on the six-month term. */
export function planHasSixMonth(id: PaidPlanId): boolean {
  return typeof PLANS[id].priceUsd6Month === 'number';
}

// PRICING-FLAT-CALL-BILLING-AND-6MONTH-W1 (CH7, R-C): the ANNUAL COPY HELPERS ARE RETIRED —
// `planHasAnnual`, `planAnnualPriceLabel`, `planAnnualMonthlyEquivalent`, `planAnnualSavingsPct`.
// CH6's note above `PREPAY_ANNUAL_MONTHS` said "CH7 removes it with the last annual helper", and
// this is that removal: `signup-flow.ts` was the last consumer, and nothing renders an annual
// figure to a buyer any more.
//
// What deliberately SURVIVES, and why each one is not an oversight:
//   - `priceUsdAnnual` on the plan spec, because `subscriber-attribution.ts` must value a
//     historical `'year'` subscription row for MRR forever — those rows outlive the product.
//   - `PREPAY_ANNUAL_MONTHS`, which is the divisor that valuation needs. It names 12 without
//     re-admitting `'year'` to `BillingInterval`, which is the whole point of the split.
//   - The GENERIC `planPrepay*(id, months)` family, which the six-month copy now uses and which
//     never had a term baked into its name.
// A future wave that removes the last `'year'` row from the subscriber table can take the rest.

/**
 * Monthly call volume at which a subscription becomes cheaper than paying per call.
 *
 * Derived LIVE from the two prices — the plan's monthly price divided by the per-call
 * x402 price (which the caller supplies from the feature-registry `x402.basePriceUsd`
 * SoT). At Starter $9.99 and x402 $0.02 that is ~500 calls/month: below it an agent
 * should pay per call, above it the subscription wins. Nothing is hardcoded, so moving
 * either price moves the recommendation with zero code change.
 *
 * PRICING-FLAT-CALL-BILLING-AND-6MONTH-W1 (R-A) makes this comparison HONEST for the first
 * time. Previously the rail settled only on an actionable verdict while the subscription
 * metered only actionable verdicts too — but the caller RECEIVED (and the venues served)
 * every HOLD in between, so neither side of the ratio counted the same thing the customer
 * was actually consuming. Now both rails charge per verdict, so `monthly ÷ per-call` compares
 * like with like: N calls costs `N × perCall` on the rail and a flat `priceUsdMonthly` on the
 * plan, for the same N.
 *
 * ⚠️ The relationship to `FREE_MONTHLY_CALLS` is load-bearing for `recommendPath`, and it is a
 * coincidence of three independently-moving numbers rather than a designed one. At the briefly-
 * held 500 free allowance the break-even ($9.99 / $0.02 = 500) EXACTLY equalled it, which made
 * the pay-per-call arm UNREACHABLE from the monthly wall: with `used === limit === 500` and
 * `elapsedDays <= 30`, the projection `used / elapsedDays * 30` is >= 500 for every caller who
 * gets there. At the amended cap of 200 the two separate again and BOTH arms are reachable from
 * the wall — a caller who took the full window to burn 200 projects 200/mo (below break-even →
 * pay per call is the honest answer), while one who burned it in a day projects 6,000/mo
 * (subscription). Moving the free cap, the plan price, or the rail price moves this; the
 * boundary AND both arms are pinned by test in `quota-exhaustion-notice.test.ts`.
 *
 * Returns `null` when no per-call price is available (no live x402 rail) — the caller
 * then has only one path to recommend and no comparison to make.
 */
export function subscriptionBreakEvenCalls(
  perCallUsd: number | undefined,
  plan: PaidPlanId = DEFAULT_UPGRADE_PLAN,
): number | null {
  if (typeof perCallUsd !== 'number' || !Number.isFinite(perCallUsd) || perCallUsd <= 0) return null;
  return Math.round(PLANS[plan].priceUsdMonthly / perCallUsd);
}

// ── Plan-card badges + the Pro promo marker (PRICING-BADGES-LIMITED-TIME-W1) ──
//
// WHY THIS IS A RECORD AND NOT TWO STRING LITERALS. Before this wave the badge was derived
// TWICE and agreed with itself nowhere: `signup-flow.ts:renderPlanCards` hard-typed
// "MOST POPULAR" while both `landing/index.html` artboards hard-typed "POPULAR" — the same
// badge, on the same plan, in two different words, on the two surfaces a buyer compares. That
// is the single-derivation rule's exact failure mode, and it is why moving the badge is a SoT
// change rather than a find-and-replace. Architect ruling (Mr.1, 2026-08-10) settles the string
// at `POPULAR`; every renderer projects from here and hand-typing one is a gate failure.
//
// A plan may carry NO badge — hence `Partial`. `undefined` is "this card is unbadged", never a
// placeholder to be filled with something plausible.

/** The badge vocabulary. A union, so a renderer cannot invent a third pill. */
export type PlanBadge = 'POPULAR' | 'LIMITED TIME';

/**
 * Which badge each plan carries. THE one derivation.
 *
 * `starter: 'POPULAR'` is a TRUTH CLAIM, not a nudge — 3 of the 4 live subscriptions are
 * Starter (measured 2026-08-10; see the `starter-popular-badge` claim below). It moved off Pro
 * in this wave because it had never been true of Pro.
 */
export const PLAN_BADGES: Readonly<Partial<Record<PaidPlanId, PlanBadge>>> = {
  starter: 'POPULAR',
  pro: 'LIMITED TIME',
};

/** The badge a plan renders, or null when it is unbadged. Never hand-type the string. */
export function planBadge(id: PaidPlanId): PlanBadge | null {
  return PLAN_BADGES[id] ?? null;
}

/**
 * Which card carries the VISUAL EMPHASIS (accent border, gradient, lift).
 *
 * DELIBERATELY DECOUPLED FROM THE BADGE, and that separation is the point of this constant.
 * Both renderers previously drove the pill AND the chrome off one `popular` boolean, so moving
 * the pill would have silently moved the highlight with it. They answer different questions —
 * "which plan do most people buy" vs "which card should the eye land on" — and after this wave
 * they have different answers (architect ruling, Mr.1 2026-08-10: emphasis stays on Pro, which
 * is the card carrying the limited-time price).
 */
export const PLAN_EMPHASIS: PaidPlanId = 'pro';

/** True when this plan's card renders the emphasised chrome. */
export function planIsEmphasised(id: PaidPlanId): boolean {
  return id === PLAN_EMPHASIS;
}

/**
 * A limited-time price, as a MARKER rather than a countdown.
 *
 * 🛑 `endsIso` and `listPriceUsd` are BOTH deliberately `null`, and that is a declared state,
 * not an unfinished one. The architect ruled the Pro six-month price limited-time on 2026-08-10
 * and ruled the end date and the post-expiry list price TBD in the same breath — so this module
 * must be able to say "the promo is real and its terms are not yet decided" without fabricating
 * either. A date invented here would reach the buyer as a countdown and JSON-LD as an
 * `Offer.priceValidUntil`, which is why neither surface renders one today.
 *
 * These two nulls are the declared hook for `PRICING-PRO-PROMO-EXPIRY-W{NEXT}`, which fills
 * them and ships auto-expiry: the badge self-drops and checkout flips to the list price once
 * `endsIso` passes. Until then `promoHasTerms()` is false everywhere and nothing downstream may
 * branch on a date it does not have.
 *
 * Buyers inside the window are GRANDFATHERED at $129/6mo. That is Stripe's own behaviour, not
 * something this codebase implements: a subscription bills the Price object attached to its
 * subscription item, and moving it requires an explicit `items[0][price]` update. Verified
 * read-only 2026-08-10 against live Stripe — all 6 subscriptions pin a Price id, and the
 * $129 six-month Price (`Pro 6-Month`) is active and distinct from the $49 monthly one.
 */
export interface PlanPromo {
  readonly planId: PaidPlanId;
  /** ISO-8601 instant the promo ends, or null while the architect has not set one. */
  readonly endsIso: string | null;
  /** USD the price reverts to at expiry, or null while the architect has not set one. */
  readonly listPriceUsd: number | null;
}

export const PRO_PROMO: PlanPromo = {
  planId: 'pro',
  endsIso: null,
  listPriceUsd: null,
};

/** True once the promo's terms exist. False today, BY RULING — the expiry wave flips it. */
export function promoHasTerms(promo: PlanPromo = PRO_PROMO): boolean {
  return promo.endsIso !== null && promo.listPriceUsd !== null;
}

/**
 * The ONE supporting sentence for the limited-time claim, for prose surfaces (docs, README).
 *
 * Derived from the plan SoT, so the price in the sentence cannot drift from the price on the
 * card. It states NO end date — `promoHasTerms()` is false — and it must not gain one here
 * without the architect setting `endsIso`.
 */
export function proPromoLine(): string {
  const price = planPrepayPriceLabel(PRO_PROMO.planId, PREPAY_6MONTH_MONTHS);
  return `${PLANS[PRO_PROMO.planId].label} 6-month is currently ${price} — limited-time pricing; `
    + 'subscribe now and renewals keep your price.';
}

// ── Tier-claim evidence registry (CONTACT-FORM-AND-SUPPORT-CLAIM-SWEEP-W1) ──
//
// THE GENERATOR FIX, mandated by CLAUDE.md after the THIRD instance of one bug class in a day:
// "public copy asserts a deliverable that does not exist".
//   1. "HOLD calls always free"  — false; equity HOLDs are charged (removed earlier today)
//   2. "Email support" / "Priority support" — neither exists
//   3. "$0.015/call overage"     — no overage billing exists; the wall REFUSES, it does not bill
//
// Deleting three bullets fixes today. What retires the class is requiring every public tier
// claim to name the thing that makes it true, and failing the build when one cannot.
//
// A claim is bound to EVIDENCE of one of three kinds:
//   `sot`         — projected from a source-of-truth symbol, so it cannot go stale by hand
//   `code`        — implemented by a named code path
//   `contractual` — a genuine human commitment, which needs a named approver and a note.
//                   Deliberately awkward: if a bullet needs this kind, someone has to own it.
//
// `match` is checked against the RENDERED bullet text on BOTH pricing surfaces — the
// function-rendered cards AND the baked landing artboards — because this wave exists precisely
// because a single-surface assumption missed 28 of 29 occurrences.
export type ClaimEvidence =
  | { readonly kind: 'sot'; readonly ref: string }
  | { readonly kind: 'code'; readonly ref: string }
  | { readonly kind: 'contractual'; readonly approvedBy: string; readonly note: string };

export interface TierClaim {
  readonly id: string;
  /** Matched against rendered bullet text. */
  readonly match: RegExp;
  readonly evidence: ClaimEvidence;
}

export const TIER_CLAIMS: readonly TierClaim[] = [
  {
    id: 'monthly-call-allowance',
    match: /^[\d,]+ (?:free )?calls\/month$/,
    evidence: { kind: 'sot', ref: 'src/lib/plans.ts#PLANS' },
  },
  {
    id: 'venue-count',
    match: /^\d+ exchanges$/,
    evidence: { kind: 'sot', ref: 'src/lib/capabilities.ts#EXCHANGE_COUNT' },
  },
  {
    id: 'asset-coverage',
    match: /^All (?:crypto \+ TradFi assets|assets \(crypto \+ TradFi\))$/,
    // NOT a count claim — a COVERAGE claim, so the evidence is the module that actually
    // routes both classes. `capabilities.ts#ASSET_COUNT` was the intuitive reference and does
    // NOT EXIST; the gate below caught that before this registry was even finished.
    evidence: { kind: 'code', ref: 'src/lib/asset-class-detection.ts#getTradFiClass' },
  },
  {
    id: 'timeframe-coverage',
    match: /^All (?:\d+ )?timeframes(?: \(1m\s*(?:to|[–—-])\s*1d\))?$/,
    evidence: { kind: 'sot', ref: 'src/lib/capabilities.ts#TIMEFRAME_COUNT' },
  },
  {
    id: 'funding-arb-top5',
    match: /^Top 5 funding arbs$/,
    evidence: { kind: 'code', ref: 'src/tools/scan-funding-arb.ts' },
  },
  {
    id: 'x402-per-call-price',
    match: /^(?:scan_funding_arb|get_trade_call|get_market_regime) — \$0\.0[12]\/call$/,
    evidence: { kind: 'code', ref: 'src/lib/feature-registry.ts' },
  },
  {
    // GROWTH-AGENT-SIGNIN-STEPUP-W1-V2 CH4: an x402 caller presents no key, so the free calls it
    // gets before paying are the KEYLESS allowance (live: 20), not the free tier's 200. The bullet
    // and its evidence moved together; the retired "200 free calls/mo first" form is banned by the
    // keyless-path-carries-free-allowance phrase row.
    id: 'x402-free-then-paid',
    match: /^[\d,]+ free calls a month without a key, then pay-per-call$/,
    evidence: { kind: 'sot', ref: 'src/lib/plans.ts#FREE_KEYLESS_MONTHLY_CALLS_RULED' },
  },
  {
    // R-B's SECOND meter gets its OWN row rather than a widened `monthly-call-allowance`
    // regex: the two allowances are independent walls, and one claim covering both would
    // let a daily figure go stale while the monthly one still vouched for the bullet.
    id: 'daily-call-allowance',
    match: /^Up to [\d,]+ calls\/day$/,
    evidence: { kind: 'sot', ref: 'src/lib/plans.ts#PLANS' },
  },
  // RETIRED 2026-08-10 by HOLD-DEEMPHASIS-SWEEP-W1: `all-verdicts-count`, which vouched
  // for the bullet /^Every verdict counts, including HOLD$/. The bullet was removed from
  // every pricing card and marketing surface on architect ruling ("a verdict is a verdict"),
  // so the row had no rendered bullet left to vouch for. It is NOT re-pointed at the docs
  // sentence: this gate's scan set is renderPlanCards() + landing/index.html bullets, and
  // the replacement copy is docs PROSE, which claimFor() never sees. The bullet is pinned in
  // the REGRESSION LOCK list in tests/unit/tier-claim-evidence.test.ts so reintroducing it
  // lands as an orphan and fails the build. The charge model itself is UNCHANGED — every
  // verdict is still one metered call; see src/lib/feature-registry.ts (`quota.unit`).

  // ── Card BADGES (PRICING-BADGES-LIMITED-TIME-W1) ──
  //
  // Badges were outside this registry until now, which was a hole rather than a decision: a
  // pill is public copy asserting something about the product in exactly the way a bullet is,
  // and "MOST POPULAR" sat on the Pro card while Pro was the LEAST-subscribed paid plan. The
  // gate's scan set is widened to the rendered badge in the same commit, so these two rows are
  // exercised rather than decorative — a registry nothing checks is the failure mode this file
  // already learned once.
  //
  // Both are `contractual` because neither is projectable from a symbol. A `sot` row pointing
  // at `PLAN_BADGES` would be CIRCULAR — the record says POPULAR because someone typed POPULAR
  // — and circular evidence is worse than none: it reads green while vouching for nothing.
  {
    id: 'starter-popular-badge',
    match: /^POPULAR$/,
    evidence: {
      kind: 'contractual',
      approvedBy: 'Mr.1 (2026-08-10)',
      note:
        'MEASURED, not asserted: 3 of the 4 live paid subscriptions are Starter (1 Pro). '
        + 'Verified 2026-08-10 from two independent sources that agree — subscriber_profiles '
        + 'on signal-1 (starter 3 / pro 1, status=active) and the live Stripe subscription list '
        + '(3 on the $9.99 Starter price, 1 on the $49 Pro price). The badge moved off Pro in '
        + 'this wave because it had never been true of Pro. Re-measure before restating it: a '
        + 'distribution claim goes stale silently as customers arrive.',
    },
  },
  {
    id: 'pro-limited-time-badge',
    match: /^LIMITED TIME$/,
    evidence: {
      kind: 'contractual',
      approvedBy: 'Mr.1 (2026-08-10)',
      note:
        'Pro 6-month $129 is limited-time by owner intent. End date + post-expiry list price '
        + 'TBD by the owner, deliberately unset (see PRO_PROMO — both nulls are declared, not '
        // "$129 for the six-month term", never "$129/6mo" — the bare-numeric-divisor gate in
        // tests/plans.test.ts scans this module's CODE (string literals included, comments not),
        // and a price shorthand carrying a slash is indistinguishable from a divisor to it.
        + 'missing). Buyers in the window are grandfathered at $129 for the six-month term: '
        + 'Stripe bills the Price '
        + 'attached to the subscription item and moving it needs an explicit items[0][price] '
        + 'update, verified read-only 2026-08-10 against live Stripe. No countdown and no '
        + 'Offer.priceValidUntil ships until a real date exists. Expiry wave: '
        + 'PRICING-PRO-PROMO-EXPIRY-W{NEXT}.',
    },
  },
];

/** The claim covering a rendered bullet, or null when nothing vouches for it. */
export function claimFor(bullet: string): TierClaim | null {
  return TIER_CLAIMS.find((c) => c.match.test(bullet.trim())) ?? null;
}
