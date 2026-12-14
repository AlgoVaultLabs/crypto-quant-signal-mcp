/**
 * PRICING-PREPAID-FIRST-W1 — the gate for "one lead-period setting; every paid link names its period".
 *
 * `plans.ts` `LEAD_BILLING_INTERVAL` decides which paid period a surface offers first, and
 * `paid-links.ts` `paidCheckoutHref` builds every checkout link the pricing cards render. This file
 * renders the cards under BOTH leads and asserts three properties of what a buyer actually gets:
 *
 *   (a) ORDER — each card's first paid button checks out the lead period.
 *   (b) NAMED — every `/signup?plan=` href carries `interval=<a BillingInterval>`. `/signup` bills
 *       monthly for anything that is not `6month`, a missing period included, so an unnamed link
 *       is a monthly checkout whatever its label says.
 *   (c) TRUE — a label naming a price shows the price of the (plan, period) its link bills, and a
 *       label naming a period ("6 months", "/mo") names the period its link bills.
 *
 * (a) and (c) judge the period /signup will BILL (`interval === '6month' ? '6month' : 'month'`),
 * not the raw parameter, so each check answers its own question: dropping `interval=month` reds
 * (b) alone, swapping the CTA order reds (a) alone, a wrong figure on a button reds (c) alone. The
 * three deliberate breaks, and the red each produced, are recorded in the wave's evidence file.
 *
 * Every expected figure is computed from the `plans.ts` helpers, never typed here.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderPlanCards } from '../../src/lib/signup-flow.js';
import { paidCheckoutHref } from '../../src/lib/paid-links.js';
import { buildPublicPlansBody } from '../../src/lib/plans-public-api.js';
import {
  INTERVAL_MONTHS,
  LEAD_BILLING_INTERVAL,
  paidIntervalOrder,
  planPrepayPriceLabel,
  type BillingInterval,
  type PaidPlanId,
} from '../../src/lib/plans.js';

const LEADS = Object.keys(INTERVAL_MONTHS) as BillingInterval[];
const BASES = ['', 'https://api.algovault.com'];

interface CheckoutLink {
  cls: string;
  href: string;
  plan: PaidPlanId;
  /** The raw `interval` parameter, or null when the link does not name one. */
  interval: string | null;
  /** What `/signup` bills for this link — its `interval === '6month' ? '6month' : 'month'`. */
  billed: BillingInterval;
  label: string;
}

/** Every anchor in `html` whose href is a `/signup?plan=` checkout, decoded and parsed. */
function checkoutLinks(html: string): CheckoutLink[] {
  const out: CheckoutLink[] = [];
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)) {
    const href = /\bhref="([^"]*)"/.exec(m[1])?.[1];
    if (!href || !href.includes('/signup?plan=')) continue;
    const raw = href.replace(/&amp;/g, '&');
    const url = new URL(raw, 'https://api.algovault.com');
    const interval = url.searchParams.get('interval');
    out.push({
      cls: /\bclass="([^"]*)"/.exec(m[1])?.[1] ?? '',
      href: raw,
      plan: url.searchParams.get('plan') as PaidPlanId,
      interval,
      billed: interval === '6month' ? '6month' : 'month',
      label: m[2].replace(/<[^>]*>/g, '').trim(),
    });
  }
  return out;
}

/** Each pricing card's markup, in page order. */
function cards(html: string): string[] {
  return html.split(/<div class="plan(?: [^"]*)?">/).slice(1);
}

/** The period words a label may use, per interval, derived from INTERVAL_MONTHS. */
const PERIOD_WORDS: ReadonlyArray<{ interval: BillingInterval; re: RegExp }> = LEADS.map((interval) => {
  const m = INTERVAL_MONTHS[interval];
  return { interval, re: m === 1 ? /\/mo\b|\bmonthly\b|\bper month\b/i : new RegExp(`\\b${m} months\\b|\\/${m}mo\\b`, 'i') };
});

// ── the three checks, as functions, so every surface runs the same ones ─────────────────────────

/** (a) the first checkout link in `block` is a primary button that bills `lead`. */
function checkLeadFirst(block: string, lead: BillingInterval, where: string): void {
  const first = checkoutLinks(block)[0];
  expect(first, `${where}: no checkout link`).toBeDefined();
  expect(first.billed, `${where}: first paid button bills ${first.billed}, the lead is ${lead} (${first.href})`).toBe(lead);
}

/** (b) every `/signup?plan=` occurrence is a parsed link, and every one names a BillingInterval. */
function checkAllNamed(html: string, where: string): CheckoutLink[] {
  const links = checkoutLinks(html);
  expect(links.length, `${where}: a /signup?plan= occurrence outside an anchor`).toBe((html.match(/\/signup\?plan=/g) ?? []).length);
  for (const l of links) {
    expect(l.interval, `${where}: ${l.href} does not name its period`).not.toBeNull();
    expect(LEADS, `${where}: ${l.href} names an unknown period`).toContain(l.interval);
  }
  return links;
}

/** (c) every price and period a label names is its link's. Returns how many claims it judged. */
function checkLabelsTrue(links: CheckoutLink[], where: string): { prices: number; periods: number } {
  let prices = 0;
  let periods = 0;
  for (const l of links) {
    const want = planPrepayPriceLabel(l.plan, INTERVAL_MONTHS[l.billed]);
    for (const shown of l.label.match(/\$\d[\d,]*(?:\.\d+)?/g) ?? []) {
      prices++;
      expect(shown, `${where}: "${l.label}" shows ${shown}, its link bills ${l.plan}/${l.billed} at ${want}`).toBe(want);
    }
    for (const p of PERIOD_WORDS) {
      if (!p.re.test(l.label)) continue;
      periods++;
      expect(p.interval, `${where}: "${l.label}" names ${p.interval}, its link bills ${l.billed}`).toBe(l.billed);
    }
  }
  return { prices, periods };
}

// ── the setting and the builder ──────────────────────────────────────────────────────────────

describe('the setting — LEAD_BILLING_INTERVAL and paidIntervalOrder', () => {
  it('the lead is 6month, and /api/plans/public publishes that same value', () => {
    expect(LEAD_BILLING_INTERVAL).toBe('6month');
    expect(buildPublicPlansBody().lead_interval).toBe(LEAD_BILLING_INTERVAL);
  });

  it('paidIntervalOrder puts the lead first and every other interval after it, once', () => {
    for (const lead of LEADS) {
      const order = paidIntervalOrder(lead);
      expect(order[0]).toBe(lead);
      expect([...order].sort()).toEqual([...LEADS].sort());
    }
    expect(paidIntervalOrder()).toEqual(paidIntervalOrder(LEAD_BILLING_INTERVAL));
    expect(paidIntervalOrder('6month')).toEqual(['6month', 'month']);
    expect(paidIntervalOrder('month')).toEqual(['month', '6month']);
  });

  it('renderPlanCards defaults to the setting', () => {
    for (const base of BASES) expect(renderPlanCards(base)).toBe(renderPlanCards(base, LEAD_BILLING_INTERVAL));
  });
});

describe('paidCheckoutHref — always names the period', () => {
  it('monthly included', () => {
    expect(paidCheckoutHref('', 'starter', 'month')).toBe('/signup?plan=starter&interval=month');
    expect(paidCheckoutHref('', 'pro', '6month')).toBe('/signup?plan=pro&interval=6month');
  });

  it('carries the base, and a query after the period', () => {
    expect(paidCheckoutHref('https://api.algovault.com', 'starter', 'month', 'utm_source=x&utm_campaign=y'))
      .toBe('https://api.algovault.com/signup?plan=starter&interval=month&utm_source=x&utm_campaign=y');
    expect(paidCheckoutHref('', 'starter', '6month', '')).toBe('/signup?plan=starter&interval=6month');
  });
});

// ── the pricing page cards ───────────────────────────────────────────────────────────────────

describe.each(LEADS)('renderPlanCards — lead=%s', (lead) => {
  it.each(BASES)('(a) each card\'s first paid button checks out the lead — base "%s"', (base) => {
    const cs = cards(renderPlanCards(base, lead));
    expect(cs.length).toBe(2); // vacuity guard: Starter and Pro
    cs.forEach((card, i) => {
      checkLeadFirst(card, lead, `card ${i}`);
      expect(checkoutLinks(card)[0].cls).toBe('btn');
    });
  });

  it.each(BASES)('(b) every /signup?plan= href names its period — base "%s"', (base) => {
    expect(checkAllNamed(renderPlanCards(base, lead), 'cards').length).toBe(4);
  });

  it.each(BASES)('(c) every price and period a label names is its link\'s — base "%s"', (base) => {
    const judged = checkLabelsTrue(checkoutLinks(renderPlanCards(base, lead)), 'cards');
    // Vacuity guard: the labels under both leads name at least one price and one period per card.
    expect(judged.prices).toBeGreaterThanOrEqual(2);
    expect(judged.periods).toBeGreaterThanOrEqual(4);
  });
});

// ── every checkout href comes from the builder ───────────────────────────────────────────────

describe('every checkout href comes from paidCheckoutHref', () => {
  afterEach(() => {
    vi.doUnmock('../../src/lib/paid-links.js');
    vi.doUnmock('../../src/lib/plans.js');
    vi.resetModules();
  });

  /** Re-import the renderer with a builder that tags what it builds (and, optionally, plans.ts patched). */
  async function taggedCards(plansPatch?: Record<string, unknown>) {
    vi.resetModules();
    vi.doMock('../../src/lib/paid-links.js', async (importOriginal) => {
      const real = await importOriginal<typeof import('../../src/lib/paid-links.js')>();
      return { ...real, paidCheckoutHref: (...a: Parameters<typeof real.paidCheckoutHref>) => `${real.paidCheckoutHref(...a)}&via=builder` };
    });
    if (plansPatch) {
      vi.doMock('../../src/lib/plans.js', async (importOriginal) => ({
        ...(await importOriginal<typeof import('../../src/lib/plans.js')>()),
        ...plansPatch,
      }));
    }
    return (await import('../../src/lib/signup-flow.js')).renderPlanCards;
  }

  it('the prepay cards, both leads', async () => {
    const render = await taggedCards();
    for (const lead of LEADS) {
      const links = checkoutLinks(render('', lead));
      expect(links.length).toBe(4);
      for (const l of links) expect(l.href, l.href).toMatch(/&via=builder$/);
    }
  });

  it('the fallback cards (a plan with no six-month price) — monthly, and named', async () => {
    const render = await taggedCards({ planHasSixMonth: () => false });
    for (const lead of LEADS) {
      const html = render('', lead);
      const links = checkAllNamed(html, 'fallback');
      expect(links.length).toBe(2);
      for (const l of links) {
        expect(l.href, l.href).toMatch(/&via=builder$/);
        expect(l.interval).toBe('month');
      }
      expect(html).not.toContain('null');
    }
  });
});
