/**
 * REFERRAL-WEB-FIX-W1 — renderPlanCards is the single-sourced plan-card MARKUP shared
 * by getSignupPageHtml() (api /signup) and the apex /join page. These guard the link-base
 * contract that makes /join work while keeping /signup relative.
 *
 * PRICING-ANNUAL-AND-HOLD-PROMISE-W1 (C4) — the cards are now ANNUAL-FIRST on Starter and Pro,
 * and Enterprise has NO self-serve price or CTA (it is contact-us, per Mr.1 2026-08-05).
 *
 * The byte-identity constraint the original wave protected is DELIBERATELY retired: the cards are
 * supposed to look different now. What replaces it is stronger — every price, effective rate and
 * discount below is asserted to come from `plans.ts` rather than from a literal in this file, so
 * these tests cannot drift into re-encoding the prices they exist to check.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderPlanCards } from '../../src/lib/signup-flow.js';
import { CONTACT_FALLBACK_EMAIL } from '../../src/lib/contact-page.js';
import {
  PLANS,
  PLAN_BADGES,
  PLAN_EMPHASIS,
  promoHasTerms,
  proPromoLine,
  PREPAY_6MONTH_MONTHS as M,
  planPriceLabel,
  planCallsLabel,
  planDailyCallsLabel,
  planPrepayPriceLabel,
  planPrepayMonthlyEquivalent,
  planPrepaySavingsPct,
} from '../../src/lib/plans.js';

describe('renderPlanCards — REFERRAL-WEB-FIX-W1 link-base contract', () => {
  // PRICING-PREPAID-FIRST-W1: every checkout link now names its period, the monthly one included
  // (`&amp;interval=month`) — a link without one bills monthly by default, whatever its label says.
  it('default base="" → RELATIVE links (keeps the api /signup inline block relative)', () => {
    const c = renderPlanCards();
    expect(c).toContain('href="/signup?plan=starter&amp;interval=month"');
    expect(c).toContain('href="/signup?plan=pro&amp;interval=month"');
    expect(c).not.toContain('https://'); // the relative variant carries no absolute URL
  });

  it('base set → ABSOLUTE api links (for the apex /join; /signup is api-canonical)', () => {
    const c = renderPlanCards('https://api.algovault.com');
    expect(c).toContain('href="https://api.algovault.com/signup?plan=starter&amp;interval=month"');
    expect(c).toContain('href="https://api.algovault.com/signup?plan=pro&amp;interval=month"');
    expect(c).toContain('href="https://api.algovault.com/signup?plan=starter&amp;interval=6month"');
  });

  it('renders the 2 self-serve plans + the SoT exchange count (no card drift between surfaces)', () => {
    // PRICING-MONTHLY-PATH-AND-CARD-CLEANUP-W1: Enterprise no longer renders a CARD on either
    // pricing surface — it is contact-us, carried by the line beneath the row.
    const c = renderPlanCards();
    expect(c).toContain('<h2>Starter</h2>');
    expect(c).toContain('<h2>Pro</h2>');
    expect(c).not.toContain('<h2>Enterprise</h2>');
    expect(c).toMatch(/data-tr-field="exchange_count">\d+</);
  });
});

describe('renderPlanCards — prepay-first, six-month term (R-C)', () => {
  it('leads with the prepay TOTAL, not the effective monthly rate', () => {
    const c = renderPlanCards();
    // The headline `.price` must carry the yearly figure + /yr.
    expect(c).toContain(`<div class="price">${planPrepayPriceLabel('starter', M)}<span>/${M}mo</span></div>`);
    expect(c).toContain(`<div class="price">${planPrepayPriceLabel('pro', M)}<span>/${M}mo</span></div>`);
  });

  it('always shows the effective monthly rate ALONGSIDE the prepay total, never instead of it', () => {
    // Quoting only "$6.58/mo" for something billed $79 once a year is the misleading framing the
    // public-copy LAW forbids; both numbers must be present together.
    const c = renderPlanCards();
    for (const id of ['starter', 'pro'] as const) {
      expect(c).toContain(`${planPrepayMonthlyEquivalent(id, M)}/mo effective`);
      expect(c).toContain(`${planPrepayPriceLabel(id, M)}<span>/${M}mo</span>`);
    }
  });

  it('shows the computed saving, and it matches plans.ts exactly', () => {
    const c = renderPlanCards();
    expect(c).toContain(`Save ${planPrepaySavingsPct('starter', M)}%`);
    expect(c).toContain(`Save ${planPrepaySavingsPct('pro', M)}%`);
    // Sanity-anchor the approved values so a silent SoT edit is still visible here.
    expect(c).toContain('Save 33%');
    expect(c).toContain('Save 56%');
  });

  it('keeps the monthly option visible and one click away — no dark pattern', () => {
    const c = renderPlanCards();
    for (const id of ['starter', 'pro'] as const) {
      expect(c).toContain(`or ${planPriceLabel(id)}/mo billed monthly`);
      expect(c).toContain(`href="/signup?plan=${id}&amp;interval=month"`); // plain monthly checkout still reachable
    }
  });

  it('routes the prepay CTA through ?interval=6month', () => {
    const c = renderPlanCards();
    expect(c).toContain('href="/signup?plan=starter&amp;interval=6month"');
    expect(c).toContain('href="/signup?plan=pro&amp;interval=6month"');
    // R-C: annual is out of the buyer-facing vocabulary entirely, not merely de-emphasised.
    expect(c).not.toContain('interval=year');
  });

  it('carries NO scarcity language — Public-copy LAW (one GUARDED exemption)', () => {
    // RE-POINTED, NOT DELETED — PRICING-BADGES-LIMITED-TIME-W1 (Mr.1, 2026-08-10), superseding
    // A-3 of PRICING-FLAT-CALL-BILLING-AND-6MONTH-W1. Pro's $129/6mo is a limited-time price by
    // owner intent, so `LIMITED TIME` is now a TRUE claim rather than manufactured urgency.
    //
    // The gate keeps its teeth by narrowing rather than widening: every other scarcity token
    // stays banned outright, and the one permitted phrase is permitted ONLY as the exact badge
    // string the SoT emits, in the badge element, exactly once. Deleting the assertion — or
    // merely dropping 'limited time' from the banned list — would leave "limited time offer,
    // ends soon!" free to appear in a price-sub line, which is the copy this LAW exists to stop.
    const c = renderPlanCards();
    const lower = c.toLowerCase();

    for (const banned of ['hurry', 'act now', 'expires', 'countdown', 'only today', 'ends soon']) {
      expect(lower, banned).not.toContain(banned);
    }

    // The exemption is scoped to the badge, and its scope is asserted in both directions.
    const occurrences = (lower.match(/limited time/g) ?? []).length;
    expect(occurrences, 'the limited-time claim may appear ONCE, as the Pro badge').toBe(1);
    expect(c, 'the ONLY permitted "limited time" is the SoT badge pill').toContain(
      `<div class="pop-badge">${PLAN_BADGES.pro}</div>`,
    );
    expect(PLAN_BADGES.pro, 'the exempted string is the SoT badge, not a literal in this test')
      .toBe('LIMITED TIME');

    // No DATE, in any shape, may ship with the claim: PRO_PROMO.endsIso is deliberately null
    // (architect-TBD), and a countdown is exactly what this gate was written to refuse.
    expect(promoHasTerms(), 'promo terms are architect-TBD — nothing may render a deadline').toBe(false);
    expect(c).not.toMatch(/\b\d{1,2} days? (?:left|remaining)\b/i);
    expect(c).not.toMatch(/\bends \d/i);
  });

  it('the badge on each card comes from the SoT, never a literal', () => {
    // AC2. The two surfaces disagreed before this wave ("MOST POPULAR" here vs "POPULAR" on the
    // landing artboards); this is what stops that recurring.
    const c = renderPlanCards();
    expect(c).toContain(`<div class="pop-badge">${PLAN_BADGES.starter}</div>`);
    expect(c).toContain(`<div class="pop-badge">${PLAN_BADGES.pro}</div>`);
    expect((c.match(/pop-badge/g) ?? []).length, 'exactly one badge per card').toBe(2);
    // The retired literal must not come back on any card.
    expect(c).not.toContain('MOST POPULAR');
  });

  it('EMPHASIS is decoupled from the badge — POPULAR moved, the highlight did not', () => {
    // The `popular` CLASS is the accent-border/gradient chrome, and it stays on Pro by ruling.
    // Driving both off one flag is precisely what would have dragged it onto Starter.
    const c = renderPlanCards();
    expect(PLAN_EMPHASIS).toBe('pro');

    // Slice on the EXACT card-opening tags. `<div class="plan` alone also matches the `plans`
    // grid wrapper, which would fold both cards into the "Starter" slice and make the negative
    // assertion below fire on Pro's chrome.
    const starterStart = c.indexOf('<div class="plan">');
    const proStart = c.indexOf('<div class="plan popular">');
    expect(starterStart, 'Starter renders the unemphasised card').toBeGreaterThan(-1);
    expect(proStart, 'Pro renders the emphasised card, after Starter').toBeGreaterThan(starterStart);

    const starterCard = c.slice(starterStart, proStart);
    expect(starterCard, 'Starter carries POPULAR').toContain('>POPULAR<');
    expect(starterCard, 'Starter is NOT the emphasised card').not.toContain('popular');

    const proCard = c.slice(proStart);
    expect(proCard, 'Pro keeps the emphasis chrome').toContain('class="plan popular"');
    expect(proCard, 'Pro carries LIMITED TIME').toContain('>LIMITED TIME<');
    expect(proCard, 'the badge did not stay on Pro').not.toContain('>POPULAR<');
  });
});

describe('the limited-time supporting line is ONE sentence, not three copies (AC3)', () => {
  // The prose surfaces are static files with no renderer, so they cannot interpolate
  // `proPromoLine()` at build time — but they CAN be pinned to it, which is the same guarantee
  // arriving a different way: the sentence and its $129 come from the plan SoT, and a price move
  // that leaves either surface behind fails here instead of shipping a contradiction.
  const norm = (s: string) => s.replace(/&mdash;/g, '—').replace(/\s+/g, ' ');

  it('README.md carries it verbatim', () => {
    const md = readFileSync(join(__dirname, '..', '..', 'README.md'), 'utf8');
    expect(norm(md)).toContain(proPromoLine());
  });

  it('the docs pricing partial carries it verbatim', () => {
    const html = readFileSync(
      join(__dirname, '..', '..', 'docs-src/partials/pricing.html'), 'utf8');
    expect(norm(html)).toContain(proPromoLine());
  });

  it('states NO end date anywhere — the terms are architect-TBD', () => {
    // PRO_PROMO.endsIso is null by ruling. A sentence that grew a deadline would be the
    // fabricated-urgency failure the public-copy LAW exists to stop, and would also be the
    // JSON-LD `priceValidUntil` we deliberately do not ship.
    expect(proPromoLine()).not.toMatch(/\b(until|through|by)\s+\w+\s+\d/i);
    expect(proPromoLine()).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(promoHasTerms()).toBe(false);
  });
});

describe('renderPlanCards — Enterprise is contact-us (R4)', () => {
  it('shows NO self-serve price on the Enterprise card', () => {
    const c = renderPlanCards();
    // OPS-PLANS-PUBLIC-ENTERPRISE-DEPRICE-W1 CH3. This line used to read
    //   expect(c).not.toContain(`${planPriceLabel('enterprise')}<span>/mo</span>`)
    // which was fine while the helper returned "$299" — and went VACUOUS the moment it began
    // refusing: the template renders "null<span>/mo</span>", so the assertion became trivially
    // true and would have passed over a card that really did print a price. Assert the REFUSAL
    // itself, then the rendered absence, so neither half can silently stop meaning anything.
    expect(planPriceLabel('enterprise'), 'enterprise must publish no self-serve price').toBeNull();
    expect(c).not.toContain('<span>/mo</span>\n            </div>\n            <p class="plan-desc">Custom volume');
    expect(c).not.toContain('$299');
    expect(c).not.toContain('null');
    // The self-serve cards are unaffected — without this the assertions above are satisfiable by
    // a page that renders no prices at all.
    expect(c).toContain(String(planPriceLabel('starter')));
    expect(c).toContain(String(planPriceLabel('pro')));
  });

  it('has NO Enterprise checkout CTA', () => {
    const c = renderPlanCards();
    expect(c).not.toContain('plan=enterprise');
    expect(c).not.toContain('Subscribe to Enterprise');
  });

  it('places ONE contact line BELOW the tier row, pointing at the operator mailbox', () => {
    const c = renderPlanCards();
    const gridEnd = c.indexOf('</div>\n  <div class="plans-contact">');
    expect(gridEnd, 'contact line must follow the .plans grid, not sit inside a card').toBeGreaterThan(-1);
    // CONTACT-PAGE-APEX-AND-INQUIRY-TYPE-W1: the CTA is the FORM now, not a mailto — Cloudflare
    // rewrites every mailto: into /cdn-cgi/l/email-protection#, so the old link was unclickable.
    expect(c).toContain('<a href="/contact">Contact us</a>');
    expect(c).toContain('for custom volume'); // R-E: no published Enterprise quota or price
    expect(c).not.toContain('mailto:');
    // The address survives as the contact page's own secondary fallback, with ONE owner.
    // CONTACT-FALLBACK-SUPPORT-ALIAS-W1 moved it admin@ -> support@: outbound transactional mail
    // keeps the admin identity (`email.ts:REPLY_TO_ADDRESS`), the inbound address the public
    // sees is the support alias. Pinned here so the swap can never happen unnoticed.
    expect(CONTACT_FALLBACK_EMAIL).toBe('support@algovault.com');
  });

  it('renders NO Enterprise card at all — the contact line carries it', () => {
    // PRICING-MONTHLY-PATH-AND-CARD-CLEANUP-W1 replaced the prior wave's "Custom" card. The
    // feature list went with it: a card advertising 100,000 calls with no price and no CTA was
    // the half-measure the architect removed.
    const c = renderPlanCards();
    // PRICING-FLAT-CALL-BILLING-AND-6MONTH-W1 (R-B) raised Pro to 100,000/mo, which is the
    // number the retired Enterprise card used to advertise — so "no '100,000 calls/month'" now
    // fires on the legitimate PRO card. Assert the Enterprise IDENTITY is absent instead, which
    // is what this test always meant.
    // Enterprise appears exactly ONCE, in the contact line — never as a card.
    expect(c).toContain('Need Enterprise?');
    expect(c.match(new RegExp(PLANS.enterprise.label, 'g')) ?? []).toHaveLength(1);
    expect(c).not.toContain('SLA guarantee');
    expect(c).not.toContain('Dedicated support');
    expect(c).not.toContain('price-contact');
    // ...but the plan itself is NOT retired: this is a display removal, so `plans.ts` and the
    // /signup?plan=enterprise route still resolve for any existing or in-flight subscription.
    expect(PLANS.enterprise.monthlyCalls).toBe(100_000);
  });

  it('renders exactly 2 plan cards', () => {
    // `class="plan"` (Starter) and `class="plan popular"` (Pro) — and NOT the `plans` grid or the
    // `plans-contact` line, both of which share the prefix.
    const c = renderPlanCards();
    expect((c.match(/class="plan(?:"| popular")/g) ?? []).length).toBe(2);
  });
});
