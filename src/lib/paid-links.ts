/**
 * PRICING-PREPAID-FIRST-W1 — the ONE builder for a paid-checkout link on the pricing page cards
 * (`signup-flow.ts::renderPlanCards`) and the welcome page (`welcome-page.ts`).
 *
 * WHY ONE BUILDER. `/signup` bills monthly for any `interval` that is not `6month`, a missing one
 * included. So a link that leaves the period out still works, which is exactly how a button that
 * says "6 months" could start a monthly checkout without anything failing, and how a page that
 * changes its lead period could leave one link pointing at the old order. Every checkout link those
 * two surfaces render is built here, and every one NAMES its period, monthly included
 * (`interval=month`), so a link always states what its label offers.
 *
 * Returns the RAW url, with plain `&` separators. The caller encodes it for where it lands: through
 * `escapeHtml` for an HTML attribute (`&amp;`), or as-is where the surrounding markup already writes
 * a raw `&`.
 *
 * Pure: no env reads, no I/O.
 */
import type { BillingInterval, PaidPlanId } from './plans.js';

/**
 * `base` is an origin prefix ('' for a same-origin relative link). `query`, when given, is appended
 * after the period, written without a leading `&` or `?`.
 */
export function paidCheckoutHref(base: string, plan: PaidPlanId, interval: BillingInterval, query?: string): string {
  return `${base}/signup?plan=${plan}&interval=${interval}${query ? `&${query}` : ''}`;
}
