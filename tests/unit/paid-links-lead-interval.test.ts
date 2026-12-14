/**
 * PRICING-PREPAID-FIRST-W1 — the gate for "one lead-period setting; every paid link names its period".
 *
 * `plans.ts` `LEAD_BILLING_INTERVAL` decides which paid period a surface offers first, and
 * `paid-links.ts` `paidCheckoutHref` builds every checkout link the pricing cards and the welcome
 * page render. This file renders both surfaces under BOTH leads and asserts three properties of
 * what a buyer actually gets:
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
import { getWelcomePageHtml, type WelcomePageOptions } from '../../src/lib/welcome-page.js';
import { paidCheckoutHref } from '../../src/lib/paid-links.js';
import { buildPublicPlansBody } from '../../src/lib/plans-public-api.js';
import {
  PLANS,
  INTERVAL_MONTHS,
  LEAD_BILLING_INTERVAL,
  PREPAY_6MONTH_MONTHS,
  paidIntervalOrder,
  planPriceLabel,
  planPrepayPriceLabel,
  planPrepayMonthlyEquivalent,
  planPrepaySavingsPct,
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

// ── the welcome page (CH2) ───────────────────────────────────────────────────────────────────

/**
 * Organic visits, each with the UTM tail and pricing-page link the page must write for it. The
 * tails are the pre-wave tails, byte for byte: `utm_source=welcome_page`, its `_<utmSource>`
 * suffix, then the visit's own UTM query.
 */
const ORGANIC: ReadonlyArray<{ name: string; opts: WelcomePageOptions; tail: string; pricing: string }> = [
  { name: 'no utm', opts: {}, tail: 'utm_source=welcome_page', pricing: '/signup' },
  {
    name: 'utm source + campaign',
    opts: { utmSource: 'lobehub', utmCampaign: 'launch' },
    tail: 'utm_source=welcome_page_lobehub&utm_source=lobehub&utm_campaign=launch',
    pricing: '/signup?utm_source=lobehub&utm_campaign=launch',
  },
  { name: 'utm source only', opts: { utmSource: 'x' }, tail: 'utm_source=welcome_page_x&utm_source=x', pricing: '/signup?utm_source=x' },
  { name: 'utm campaign only', opts: { utmCampaign: 'launch' }, tail: 'utm_source=welcome_page&utm_campaign=launch', pricing: '/signup?utm_campaign=launch' },
  { name: 'new signup + oauth', opts: { newSignupEnabled: true, oauthProviders: { google: true, github: true } }, tail: 'utm_source=welcome_page', pricing: '/signup' },
  { name: 'unified sign-in', opts: { unifiedSignin: true, newSignupEnabled: true, oauthProviders: { google: true, github: true } }, tail: 'utm_source=welcome_page', pricing: '/signup' },
];

const welcome = (opts: WelcomePageOptions, lead: BillingInterval) => getWelcomePageHtml(null, null, null, { ...opts, leadInterval: lead });

/** The "See Pro / Enterprise" anchor's href. */
const pricingLinkHref = (html: string) =>
  /<a href="([^"]*)">Need higher volume\? See Pro \/ Enterprise →<\/a>/.exec(html)?.[1];

describe.each(LEADS)('welcome page, organic visit — lead=%s', (lead) => {
  it.each(ORGANIC)('(a) the upgrade button checks out the lead — $name', ({ opts }) => {
    const html = welcome(opts, lead);
    checkLeadFirst(html, lead, 'welcome');
    expect(checkoutLinks(html)[0].cls).toBe('paywall-btn paywall-upgrade');
  });

  it.each(ORGANIC)('(b) every /signup?plan= href names its period — $name', ({ opts }) => {
    expect(checkAllNamed(welcome(opts, lead), 'welcome').length).toBeGreaterThanOrEqual(1);
  });

  it.each(ORGANIC)('renders the lead\'s checkout links — the button and, at 6month, the monthly link under it — $name', ({ opts }) => {
    expect(checkoutLinks(welcome(opts, lead)).map((l) => l.billed)).toEqual(lead === '6month' ? ['6month', 'month'] : ['month']);
  });

  it.each(ORGANIC)('(c) every price and period a label names is its link\'s — $name', ({ opts }) => {
    const judged = checkLabelsTrue(checkoutLinks(welcome(opts, lead)), 'welcome');
    expect(judged.prices).toBeGreaterThanOrEqual(1);
    expect(judged.periods).toBeGreaterThanOrEqual(1);
  });

  it.each(ORGANIC)('keeps the UTM tail byte for byte, after the period — $name', ({ opts, tail }) => {
    for (const l of checkoutLinks(welcome(opts, lead))) {
      expect(l.href).toBe(`/signup?plan=starter&interval=${l.interval}&${tail}`);
    }
  });

  it.each(ORGANIC)('"See Pro / Enterprise" opens the pricing page with the UTM query, never a checkout — $name', ({ opts, pricing }) => {
    const href = pricingLinkHref(welcome(opts, lead));
    expect(href).toBe(pricing);
    expect(href).not.toContain('plan=');
  });

  it('defaults to the setting', () => {
    for (const { opts } of ORGANIC) {
      expect(getWelcomePageHtml(null, null, null, opts)).toBe(welcome(opts, LEAD_BILLING_INTERVAL));
    }
  });
});

describe('welcome page — the approved copy (Mr.1, 2026-12-14)', () => {
  const M = PREPAY_6MONTH_MONTHS;
  const text = (html: string) => html.replace(/<[^>]*>/g, '');

  it('lead=6month: the button and the line under it, exactly', () => {
    const html = welcome({}, '6month');
    const [button, monthly] = checkoutLinks(html);
    expect(button.label).toBe('Upgrade to Starter — $39.90 for 6 months');
    expect(button.billed).toBe('6month');
    expect(monthly.label).toBe('or $9.99/mo billed monthly');
    expect(monthly.billed).toBe('month');
    expect(text(html)).toContain('$6.65/mo effective · Save 33% · or $9.99/mo billed monthly');
    // The approved strings are still what plans.ts computes — a price move fails here, so the copy
    // goes back for approval rather than drifting from it.
    expect(button.label).toBe(`Upgrade to ${PLANS.starter.label} — ${planPrepayPriceLabel('starter', M)} for ${M} months`);
    expect(text(html)).toContain(
      `${planPrepayMonthlyEquivalent('starter', M)}/mo effective · Save ${planPrepaySavingsPct('starter', M)}% · or ${planPriceLabel('starter')}/mo billed monthly`,
    );
    expect(text(html)).toContain('Need higher volume? See Pro / Enterprise →');
  });

  it('lead=month (latent): the pre-wave button, its href naming the period, and no line under it', () => {
    const html = welcome({ utmSource: 'lobehub', utmCampaign: 'launch' }, 'month');
    expect(html).toContain(
      '<a class="paywall-btn paywall-upgrade" href="/signup?plan=starter&interval=month&utm_source=welcome_page_lobehub&utm_source=lobehub&utm_campaign=launch">Upgrade to Starter — $9.99/mo</a>',
    );
    expect(checkoutLinks(html).length).toBe(1);
    expect(html).not.toContain('billed monthly');
    expect(text(html)).toContain('Need higher volume? See Pro / Enterprise →');
  });

  it('the arms that are not an organic visit render no checkout link, under either lead', () => {
    for (const lead of LEADS) {
      for (const html of [
        getWelcomePageHtml('av_live_070707070707070707070707', 'starter', 'buyer@example.com', { leadInterval: lead }),
        getWelcomePageHtml(null, 'starter', 'buyer@example.com', { leadInterval: lead }),
        getWelcomePageHtml(null, null, null, { keyAlreadyShown: true, leadInterval: lead }),
      ]) {
        expect(html).not.toContain('/signup?plan=');
      }
    }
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

  it('the welcome page, both leads', async () => {
    await taggedCards(); // installs the tagging builder
    const { getWelcomePageHtml: render } = await import('../../src/lib/welcome-page.js');
    for (const lead of LEADS) {
      for (const { opts } of ORGANIC) {
        const links = checkoutLinks(render(null, null, null, { ...opts, leadInterval: lead }));
        expect(links.length).toBeGreaterThanOrEqual(1);
        for (const l of links) expect(l.href, l.href).toMatch(/&via=builder$/);
      }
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
