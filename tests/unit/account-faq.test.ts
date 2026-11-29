/**
 * DOCS-ACCOUNT-FAQ-W1 CH1 — the /docs "Account & Billing" answers come from ONE typed source
 * (`src/lib/account-faq.ts`) whose every number projects an existing source of truth.
 *
 * What each block pins, and the failure it exists to make loud:
 *   1. SHAPE — the 46 approved questions, in the approved order, in 9 groups, with unique slugs.
 *      A dropped or reordered answer is a copy change nobody approved.
 *   2. PARITY — the default sources equal the SoT values (plans.ts, referral-constants.ts,
 *      chat-rate-limit.ts, license.ts, feature-registry.ts, ops/pricing-tokens.json).
 *   3. MUTATION — moving any one source value moves every answer that states it. A copy that
 *      restated a number instead of projecting it would survive a price change; this is the test
 *      that would notice.
 *   4. NO TYPED NUMBER — a digit in account-faq.ts equal to any source value fails, with a
 *      two-way self-test proving the scanner can fail.
 *   5. RENDER — docs.html carries every answer exactly once with its deep-link anchor, the pricing
 *      table carries tokens instead of literals, and the plain-text render (JSON-LD, llms-full.txt)
 *      keeps link destinations and drops markup.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  ACCOUNT_FAQ,
  defaultAccountFaqSources,
  loadPricingTokens,
  renderAccountFaqEntries,
  renderAccountFaqSurfaces,
  type AccountFaqSources,
} from '../../src/lib/account-faq.js';
import { ACCOUNT_BILLING_GROUPS, accountBillingGroupAnchor, flattenOutline } from '../../src/lib/docs-outline.js';
import {
  FREE_DAILY_CALLS,
  FREE_KEYLESS_MONTHLY_CALLS_RULED,
  FREE_MONTHLY_CALLS,
  FREE_TELEGRAM_MONTHLY_ALERTS,
  PREPAY_6MONTH_MONTHS,
  planCallsLabel,
  planDailyCallsLabel,
  planPrepayPriceLabel,
  planPrepaySavingsPct,
  planPriceLabel,
  proPromoLine,
} from '../../src/lib/plans.js';
import { REFERRAL_TERMS } from '../../src/lib/referral-constants.js';
import { CHAT_MONTHLY_QUOTA_DEFAULTS } from '../../src/lib/chat-rate-limit.js';
import { FREE_FUNDING_LIMIT } from '../../src/lib/license.js';
import { EPHEMERAL_KEY_IDLE_DAYS } from '../../src/lib/free-keys-store.js';
import { FEATURE_REGISTRY } from '../../src/lib/feature-registry.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE_PATH = join(ROOT, 'src', 'lib', 'account-faq.ts');
const DOCS_HTML = readFileSync(join(ROOT, 'landing', 'docs.html'), 'utf8');

const S = defaultAccountFaqSources();

// ── 1. Shape ────────────────────────────────────────────────────────────────────────────────

describe('account-faq — the 46 approved questions, in order, in 9 groups', () => {
  it('holds Q1…Q46 in approved order', () => {
    expect(ACCOUNT_FAQ.map((e) => e.q)).toEqual(Array.from({ length: 46 }, (_, i) => `Q${i + 1}`));
  });

  it('has unique kebab-case slugs', () => {
    const ids = ACCOUNT_FAQ.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id, id).toMatch(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
  });

  it('uses all 9 groups, each contiguous and in the outline order', () => {
    expect(ACCOUNT_BILLING_GROUPS).toHaveLength(9);
    const order = ACCOUNT_BILLING_GROUPS.map((g) => g.id) as string[];
    const seq = ACCOUNT_FAQ.map((e) => order.indexOf(e.group));
    expect(seq.every((v) => v >= 0)).toBe(true);
    for (let i = 1; i < seq.length; i++) expect(seq[i], ACCOUNT_FAQ[i].q).toBeGreaterThanOrEqual(seq[i - 1]);
    expect(new Set(seq).size).toBe(9);
  });

  it('the outline carries one hidden region node per group, under Account & Billing between Pricing and FAQ', () => {
    const flat = flattenOutline();
    const top = flat.filter((n) => n.level === 1).map((n) => n.anchor);
    expect(top.indexOf('account-billing')).toBe(top.indexOf('pricing') + 1);
    expect(top.indexOf('faq')).toBe(top.indexOf('account-billing') + 1);
    const regions = flat.filter((n) => n.body.kind === 'region');
    expect(regions.map((n) => n.anchor)).toEqual(ACCOUNT_BILLING_GROUPS.map((g) => accountBillingGroupAnchor(g.id)));
    expect(regions.every((n) => n.sidebarHidden === true)).toBe(true);
  });
});

// ── 2. Parity with the sources of truth ─────────────────────────────────────────────────────

const g = (n: number) => n.toLocaleString('en-US');

describe('account-faq — default sources ARE the SoT values', () => {
  it('free tier, keyless, Telegram, funding-arb, instant-key expiry', () => {
    expect(S.free).toEqual({
      monthly: g(FREE_MONTHLY_CALLS),
      daily: g(FREE_DAILY_CALLS),
      keylessMonthly: g(FREE_KEYLESS_MONTHLY_CALLS_RULED),
      telegramAlerts: g(FREE_TELEGRAM_MONTHLY_ALERTS),
      fundingArbResults: g(FREE_FUNDING_LIMIT),
      instantKeyIdleDays: g(EPHEMERAL_KEY_IDLE_DAYS),
    });
  });

  it('paid ladder, prepay term, promo line', () => {
    for (const id of ['starter', 'pro'] as const) {
      expect(S[id]).toEqual({
        price: planPriceLabel(id),
        prepay: planPrepayPriceLabel(id, PREPAY_6MONTH_MONTHS),
        savingsPct: String(planPrepaySavingsPct(id, PREPAY_6MONTH_MONTHS)),
        monthly: planCallsLabel(id),
        daily: planDailyCallsLabel(id),
      });
    }
    expect(S.prepayMonths).toBe(String(PREPAY_6MONTH_MONTHS));
    expect(S.proPromoLine).toBe(proPromoLine());
  });

  it('flat-billing and enterprise sentences come from ops/pricing-tokens.json', () => {
    const tokens = loadPricingTokens();
    expect(S.flatBilling).toBe(tokens.flat_billing);
    expect(S.enterprise).toBe(tokens.enterprise);
  });

  it('Knowledge Chat limits, referral terms, x402 floor', () => {
    expect(S.chatMonthly).toEqual({
      free: g(CHAT_MONTHLY_QUOTA_DEFAULTS.freeQuotaPerMonth),
      starter: g(CHAT_MONTHLY_QUOTA_DEFAULTS.starterQuotaPerMonth),
      pro: g(CHAT_MONTHLY_QUOTA_DEFAULTS.proQuotaPerMonth),
      enterprise: g(CHAT_MONTHLY_QUOTA_DEFAULTS.enterpriseQuotaPerMonth),
    });
    expect(S.referral.bonusCalls).toBe(String(REFERRAL_TERMS.BONUS_CALLS));
    expect(S.referral.commissionPct).toBe(`${Math.round(REFERRAL_TERMS.COMMISSION_RATE * 100)}%`);
    expect(S.referral.commissionMonths).toBe(`${REFERRAL_TERMS.COMMISSION_MONTHS} months`);
    expect(S.referral.minPayout).toBe(`$${REFERRAL_TERMS.USDC_MIN_PAYOUT_USD}`);
    expect(S.referral.payoutSchedule).toContain(String(REFERRAL_TERMS.PAYOUT_BY_DAY_OF_MONTH));
    const floor = Math.min(
      ...FEATURE_REGISTRY.filter((f) => f.enabled && f.publicListing !== false)
        .map((f) => f.x402?.basePriceUsd)
        .filter((p): p is number => typeof p === 'number' && p > 0),
    );
    expect(S.x402From).toBe(`$${floor.toFixed(2)}`);
  });
});

// ── 3. Mutation: each source value moves the answers that state it ──────────────────────────

/** Every leaf path of the sources an answer may state, except page URLs (not numbers). */
function leafPaths(o: unknown, prefix: string[] = []): string[][] {
  if (typeof o !== 'object' || o === null) return [prefix];
  return Object.entries(o).flatMap(([k, v]) => (prefix.length === 0 && k === 'urls' ? [] : leafPaths(v, [...prefix, k])));
}

function withValue(s: AccountFaqSources, path: string[], value: string): AccountFaqSources {
  const clone = structuredClone(s) as unknown as Record<string, unknown>;
  let cur = clone;
  for (const k of path.slice(0, -1)) cur = cur[k] as Record<string, unknown>;
  cur[path[path.length - 1]] = value;
  return clone as unknown as AccountFaqSources;
}

const renderAll = (s: AccountFaqSources) =>
  new Map(renderAccountFaqEntries(s).map((r) => [r.q, `${r.question}\n${r.answerHtml}`]));

/** Which answers state which value — the floor; a copy edit may add a statement, never drop one. */
const STATED_BY: Readonly<Record<string, readonly string[]>> = {
  'free.monthly': ['Q1', 'Q2', 'Q10', 'Q12'],
  'free.daily': ['Q1', 'Q2', 'Q10'],
  'free.keylessMonthly': ['Q1', 'Q2'],
  'free.telegramAlerts': ['Q41'],
  'free.fundingArbResults': ['Q11'],
  'free.instantKeyIdleDays': ['Q5'],
  'starter.price': ['Q10'],
  'starter.prepay': ['Q10'],
  'starter.savingsPct': ['Q13'],
  'starter.monthly': ['Q10'],
  'starter.daily': ['Q10'],
  'pro.price': ['Q10'],
  'pro.prepay': ['Q10'],
  'pro.savingsPct': ['Q13'],
  'pro.monthly': ['Q10', 'Q16'],
  'pro.daily': ['Q10'],
  prepayMonths: ['Q10', 'Q13', 'Q14'],
  proPromoLine: ['Q14'],
  flatBilling: ['Q15'],
  enterprise: ['Q16'],
  'chatMonthly.free': ['Q11'],
  'chatMonthly.starter': ['Q11'],
  'chatMonthly.pro': ['Q11'],
  'chatMonthly.enterprise': ['Q11'],
  x402From: ['Q17'],
  'referral.bonusCalls': ['Q37'],
  'referral.commissionPct': ['Q37'],
  'referral.commissionMonths': ['Q37'],
  'referral.minPayout': ['Q39'],
  'referral.payoutSchedule': ['Q39'],
};

describe('account-faq — mutation: moving a source value moves every answer that states it', () => {
  const base = renderAll(S);
  const paths = leafPaths(S);

  it('every stated value has a declared floor of answers (no source field is silently unused)', () => {
    expect(paths.map((p) => p.join('.')).sort()).toEqual(Object.keys(STATED_BY).sort());
  });

  for (const path of paths) {
    const key = path.join('.');
    it(`${key} → ${STATED_BY[key]?.join(', ') ?? '(undeclared)'}`, () => {
      const sentinel = `MUT_${key.replace(/\W/g, '_')}_SENTINEL`;
      const next = renderAll(withValue(S, path, sentinel));
      const moved = [...next.keys()].filter((q) => next.get(q) !== base.get(q));
      expect(moved.length, `${key}: no answer moved — the value is stated nowhere or typed`).toBeGreaterThan(0);
      for (const q of STATED_BY[key] ?? []) expect(moved, `${key} must move ${q}`).toContain(q);
      for (const q of moved) expect(next.get(q), `${q} moved without carrying ${key}`).toContain(sentinel);
    });
  }
});

// ── 4. No typed number ──────────────────────────────────────────────────────────────────────

/** A source value as a comparable number: `$9.99` → 9.99, `10,000` → 10000, `30%` → 30. */
function numericValues(s: AccountFaqSources): Set<number> {
  const out = new Set<number>();
  for (const path of leafPaths(s)) {
    let cur: unknown = s;
    for (const k of path) cur = (cur as Record<string, unknown>)[k];
    for (const m of String(cur).matchAll(/\d[\d,]*(?:\.\d+)?/g)) out.add(Number(m[0].replace(/,/g, '')));
  }
  return out;
}

/**
 * Every number in the TypeScript source that equals a source value: numeric literals, and digit
 * runs inside string/template text. Comments are invisible by construction (the AST has none), and
 * a digit glued to a word or a CSS class (`Q12`, `px-5`, `x402`, `mt-20`) is not a figure.
 */
function typedSourceValues(sourceText: string, values: Set<number>): string[] {
  const sf = ts.createSourceFile('account-faq.ts', sourceText, ts.ScriptTarget.Latest, true);
  const hits: string[] = [];
  const scanText = (text: string, node: ts.Node) => {
    for (const m of text.matchAll(/(?<![\w.\-$])\$?(\d[\d,]*(?:\.\d+)?)(?![\w])/g)) {
      const n = Number(m[1].replace(/,/g, ''));
      if (values.has(n)) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        hits.push(`line ${line + 1}: ${m[0]}`);
      }
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isNumericLiteral(node)) {
      if (values.has(Number(node.text))) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        hits.push(`line ${line + 1}: ${node.text}`);
      }
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      scanText(node.text, node);
    } else if (ts.isTemplateExpression(node)) {
      scanText(node.head.text, node.head);
      for (const span of node.templateSpans) scanText(span.literal.text, span.literal);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

describe('account-faq — no number in the source equals a source value', () => {
  const values = numericValues(S);

  it('the value set is the real one (not vacuous)', () => {
    for (const v of [FREE_MONTHLY_CALLS, FREE_DAILY_CALLS, FREE_KEYLESS_MONTHLY_CALLS_RULED, FREE_FUNDING_LIMIT, EPHEMERAL_KEY_IDLE_DAYS, REFERRAL_TERMS.BONUS_CALLS]) {
      expect(values.has(v), String(v)).toBe(true);
    }
  });

  it('account-faq.ts types none of them', () => {
    expect(typedSourceValues(readFileSync(SOURCE_PATH, 'utf8'), values)).toEqual([]);
  });

  it('self-test: the scanner CAN fail — a planted literal, a planted price and a planted constant are each caught', () => {
    const planted = [
      "answer: () => 'Free gives 200 calls a month.',",
      'answer: () => `Pro is $49 a month, ${x}.`,',
      'const CAP = 5;',
    ];
    for (const line of planted) expect(typedSourceValues(line, values), line).not.toEqual([]);
    // …and it is not trigger-happy: words, classes and comments carrying digits stay silent.
    const benign = [
      "q: 'Q12', cls: 'px-5 py-4 scroll-mt-20', rail: 'x402',",
      '// 200 calls in a comment is not copy',
      '/* $49 */ const x = 1;',
    ];
    for (const line of benign) expect(typedSourceValues(line, values), line).toEqual([]);
  });
});

// ── 5. Render ───────────────────────────────────────────────────────────────────────────────

describe('account-faq — rendered surfaces', () => {
  const rendered = renderAccountFaqEntries(S);

  it('docs.html carries every answer exactly once, with its anchor and its Q id', () => {
    expect((DOCS_HTML.match(/data-account-faq="Q/g) ?? []).length).toBe(ACCOUNT_FAQ.length);
    for (const e of ACCOUNT_FAQ) {
      expect(DOCS_HTML.split(`id="faq-${e.id}" data-account-faq="${e.q}"`).length - 1, e.q).toBe(1);
      expect(DOCS_HTML.split(`id="faq-${e.id}"`).length - 1, e.id).toBe(1);
    }
  });

  it('each group section in docs.html holds exactly its own answers, in order', () => {
    const surfaces = renderAccountFaqSurfaces(S);
    for (const grp of ACCOUNT_BILLING_GROUPS) {
      const start = DOCS_HTML.indexOf(`<section id="${accountBillingGroupAnchor(grp.id)}"`);
      expect(start, grp.id).toBeGreaterThan(-1);
      const end = DOCS_HTML.indexOf('</section>', start);
      const qs = [...DOCS_HTML.slice(start, end).matchAll(/data-account-faq="(Q\d+)"/g)].map((m) => m[1]);
      expect(qs, grp.id).toEqual(ACCOUNT_FAQ.filter((e) => e.group === grp.id).map((e) => e.q));
      expect(DOCS_HTML.slice(start, end)).toContain(surfaces.groupHtml[grp.id]);
    }
  });

  it('every answer ends on a link to the surface that acts, within 3 sentences plus that link', () => {
    for (const r of rendered) {
      expect(r.answerHtml, r.q).toMatch(/<a href="[^"]+"/);
      const sentences = r.answerText.split(/(?<=[.!?])\s+(?=[A-Z])/).filter(Boolean);
      expect(sentences.length, `${r.q}: ${r.answerText}`).toBeLessThanOrEqual(4);
    }
  });

  it('carries no internal names, no "signal" wording and no free-HOLD promise', () => {
    const internal = /\b(?:ENTITLED|DUNNING|past_due|STEPUP_MODE|AUTH_STRICT\w*|quota_usage|subscriber_profiles|stripe_customers|webhook_events)\b|\b[A-Z]+(?:-[A-Z0-9]+)+-W\d+\b/;
    for (const r of rendered) {
      const text = `${r.question} ${r.answerText}`;
      expect(text, r.q).not.toMatch(internal);
      expect(text, r.q).not.toMatch(/\bsignals?\b/i);
      expect(text, r.q).not.toMatch(/HOLDs?\b[^.]{0,40}\b(?:free|unmetered|not charged|no quota|don'?t count)/i);
    }
    expect(rendered.find((r) => r.q === 'Q15')!.answerText.startsWith(S.flatBilling)).toBe(true);
  });

  it('the plain-text render drops markup, decodes entities and keeps each link destination', () => {
    for (const r of rendered) {
      // `<your key>` (Q6) is TEXT once decoded, so the check names the tags the renderer emits.
      expect(r.answerText, r.q).not.toMatch(/<\/?(?:a|code|p|h3|div|span|strong|em)\b|&(?:amp|lt|gt|quot|#39);/i);
    }
    const q6 = rendered.find((r) => r.q === 'Q6')!;
    expect(q6.answerText).toContain('Authorization: Bearer <your key>');
    expect(q6.answerText).toContain(`(${S.urls.docs}#connect-mcp)`);
    const q46 = rendered.find((r) => r.q === 'Q46')!;
    expect(q46.answerText).toContain(S.urls.supportEmail);
    expect(q46.answerText).not.toContain('mailto:');
  });

  it('every on-page link in an answer lands on an id docs.html renders', () => {
    for (const r of rendered) {
      for (const m of r.answerHtml.matchAll(/href="#([a-z0-9-]+)"/g)) {
        expect(DOCS_HTML.includes(`id="${m[1]}"`), `${r.q} links #${m[1]}`).toBe(true);
      }
    }
  });
});

describe('docs pricing table — every figure is a {{PRICING.<key>}} token', () => {
  const partial = readFileSync(join(ROOT, 'docs-src', 'partials', 'pricing.html'), 'utf8');
  const table = (html: string) => {
    const i = html.indexOf('<h3 class="text-sm font-semibold text-gray-300 uppercase tracking-wider mb-3">Subscription Tiers</h3>');
    return html.slice(i, html.indexOf('</table>', i) + '</table>'.length);
  };

  it('the partial table states no digit outside a token or a CSS class', () => {
    const text = table(partial).replace(/<[^>]+>/g, ' ').replace(/\{\{PRICING\.[a-z0-9_]+\}\}/g, ' ');
    expect(text).not.toMatch(/\d/);
  });

  it('the resolved partial table is what docs.html serves', () => {
    const tokens = loadPricingTokens();
    const resolved = table(partial).replace(/\{\{PRICING\.([a-z0-9_]+)\}\}/g, (_m, k: string) => tokens[k]);
    expect(resolved).not.toContain('undefined');
    expect(table(DOCS_HTML)).toBe(resolved);
  });
});

// ── 6. CH2 — the agent-facing projections of the same answers ───────────────────────────────

describe('account-faq — FAQPage JSON-LD in the docs <head> (CH2)', () => {
  it('docs.html carries exactly one FAQPage block whose Questions are the answers, in order, as plain text', async () => {
    const { faqPageBlocks } = await import('../../scripts/build_docs.mjs');
    const blocks = faqPageBlocks(DOCS_HTML);
    expect(blocks).toHaveLength(1);
    const doc = blocks[0];
    expect(doc['@type']).toBe('FAQPage');
    const rendered = renderAccountFaqEntries(S);
    expect(doc.mainEntity.map((q: { name: string }) => q.name)).toEqual(rendered.map((r) => r.question));
    expect(doc.mainEntity.map((q: { acceptedAnswer: { text: string } }) => q.acceptedAnswer.text)).toEqual(rendered.map((r) => r.answerText));
    const head = DOCS_HTML.slice(0, DOCS_HTML.indexOf('</head>'));
    expect(head).toContain('data-algovault-jsonld="FAQPage"');
  });

  it('escapes angle brackets and ampersands, so an answer can never close the script element', async () => {
    const { renderAccountFaqJsonLd } = await import('../../scripts/build_docs.mjs');
    const body = renderAccountFaqJsonLd([{ question: 'A & B?', answerText: 'Send </script><b>x</b> & more' }]);
    expect(body).not.toMatch(/[<>&]/);
    expect(JSON.parse(body).mainEntity[0].acceptedAnswer.text).toBe('Send </script><b>x</b> & more');
  });
});

describe('account-faq — llms-full.txt region (CH2)', () => {
  const LLMS_FULL = readFileSync(join(ROOT, 'landing', 'llms-full.txt'), 'utf8');

  it('the BUILD:LLMS_FULL_ACCOUNT_FAQ region is exactly the generated section', async () => {
    const { renderAccountFaqSection, fillBlock, ACCOUNT_FAQ_BLOCK } = await import('../../scripts/build_llms_tools.mjs');
    expect(ACCOUNT_FAQ_BLOCK).toBe('LLMS_FULL_ACCOUNT_FAQ');
    const { text, found } = fillBlock(LLMS_FULL, ACCOUNT_FAQ_BLOCK, renderAccountFaqSection(renderAccountFaqEntries(S)));
    expect(found).toBe(true);
    expect(text).toBe(LLMS_FULL);
  });

  it('carries every question and answer, in approved order', () => {
    const open = LLMS_FULL.indexOf('<!-- BUILD:LLMS_FULL_ACCOUNT_FAQ -->');
    const region = LLMS_FULL.slice(open, LLMS_FULL.indexOf('<!-- /BUILD:LLMS_FULL_ACCOUNT_FAQ -->'));
    let at = 0;
    for (const r of renderAccountFaqEntries(S)) {
      const i = region.indexOf(`**Q: ${r.question}**\nA: ${r.answerText}`, at);
      expect(i, r.q).toBeGreaterThan(at - 1);
      at = i + 1;
    }
  });
});

describe('account-faq — llms-full.txt free-tier answer renders Q1 (copy gate (d))', () => {
  const LLMS_FULL = readFileSync(join(ROOT, 'landing', 'llms-full.txt'), 'utf8');

  it('the FAQ section answers "Do I need keys to use the free tier?" with Q1, builder-filled', async () => {
    const { renderFreeTierAnswer, fillBlock, FREE_TIER_ANSWER_BLOCK } = await import('../../scripts/build_llms_tools.mjs');
    const entries = renderAccountFaqEntries(S);
    const body = renderFreeTierAnswer(entries);
    expect(body).toBe(`A: ${entries.find((e) => e.q === 'Q1')!.answerText}`);
    const { text, found } = fillBlock(LLMS_FULL, FREE_TIER_ANSWER_BLOCK, body);
    expect(found).toBe(true);
    expect(text).toBe(LLMS_FULL);
    const at = LLMS_FULL.indexOf('**Q: Do I need keys to use the free tier?**');
    expect(LLMS_FULL.indexOf(`<!-- BUILD:${FREE_TIER_ANSWER_BLOCK} -->`, at)).toBe(at + '**Q: Do I need keys to use the free tier?**\n'.length);
  });

  it('refuses rather than rendering an empty answer when Q1 is absent', async () => {
    const { renderFreeTierAnswer } = await import('../../scripts/build_llms_tools.mjs');
    expect(() => renderFreeTierAnswer([])).toThrow(/no Q1/);
  });
});

describe('llms-full.txt "How is a scan billed?" answer projects the plan source (Mr.1 2026-11-29T18:47)', () => {
  const LLMS_FULL = readFileSync(join(ROOT, 'landing', 'llms-full.txt'), 'utf8');
  const Q_LINE = '**Q: How is a scan billed?**\n';

  it('the answer line is the builder region, directly under its unchanged question', async () => {
    const { renderScanBillingAnswer, fillBlock, SCAN_BILLING_ANSWER_BLOCK } = await import('../../scripts/build_llms_tools.mjs');
    const plans = await import('../../src/lib/plans.js');
    const body = renderScanBillingAnswer(plans);
    const { text, found } = fillBlock(LLMS_FULL, SCAN_BILLING_ANSWER_BLOCK, body);
    expect(found).toBe(true);
    expect(text).toBe(LLMS_FULL);
    const at = LLMS_FULL.indexOf(Q_LINE);
    expect(at).toBeGreaterThan(-1);
    expect(LLMS_FULL.indexOf(`<!-- BUILD:${SCAN_BILLING_ANSWER_BLOCK} -->`, at)).toBe(at + Q_LINE.length);
  });

  it('states the signed-in free allowance and the keyless allowance as separate numbers, both from plans.ts', async () => {
    const { renderScanBillingAnswer } = await import('../../scripts/build_llms_tools.mjs');
    const plans = await import('../../src/lib/plans.js');
    const body = renderScanBillingAnswer(plans);
    expect(body).toContain(`${plans.freeCallsLabel()} a month (and ${plans.freeDailyCallsLabel()} per UTC day) with a free key from signing in`);
    expect(body).toContain(`or ${plans.freeKeylessCallsLabel()} a month with no key`);
    expect(body).not.toMatch(/After \d/);
    // Moving a plan value moves the line — nothing in it is typed.
    const moved = renderScanBillingAnswer({ ...plans, freeKeylessCallsLabel: () => 'MUT_KEYLESS', freeCallsLabel: () => 'MUT_FREE', freeDailyCallsLabel: () => 'MUT_DAILY' });
    for (const m of ['MUT_KEYLESS', 'MUT_FREE', 'MUT_DAILY']) expect(moved).toContain(m);
    expect(() => renderScanBillingAnswer({ ...plans, freeKeylessCallsLabel: () => '' })).toThrow(/keyless/);
  });

  it('bills "Every trade call", never "BUY/SELL" — in the renderer and in the committed region (DOCS-ACCOUNT-FAQ-W2, Mr.1 P10)', async () => {
    const { renderScanBillingAnswer, SCAN_BILLING_ANSWER_BLOCK } = await import('../../scripts/build_llms_tools.mjs');
    const plans = await import('../../src/lib/plans.js');
    const body = renderScanBillingAnswer(plans);
    expect(body).toContain('A: A scan is billed per call. Every trade call, market-regime call, and funding-arb scan counts as one call against your free quota');
    expect(body).not.toContain('BUY/SELL');
    const open = `<!-- BUILD:${SCAN_BILLING_ANSWER_BLOCK} -->`;
    const region = LLMS_FULL.slice(LLMS_FULL.indexOf(open) + open.length, LLMS_FULL.indexOf(`<!-- /BUILD:${SCAN_BILLING_ANSWER_BLOCK} -->`));
    expect(region.trim()).toBe(body);
    expect(LLMS_FULL).not.toContain('Every BUY/SELL trade call');
  });
});

describe('llms-full.txt x402 free-allowance bullet projects the plan source (DOCS-ACCOUNT-FAQ-W2, Mr.1 P9)', () => {
  const LLMS_FULL = readFileSync(join(ROOT, 'landing', 'llms-full.txt'), 'utf8');
  const LABELS = ['freeCallsLabel', 'freeDailyCallsLabel', 'freeKeylessCallsLabel'] as const;
  // Mr.1's wording (P9 as ruled 2026-11-29T23:08 — option A, which the forbidden-phrase gate passes); the close is `flat_billing`.
  const approved = (free: string, daily: string, keyless: string, flat: string) =>
    `- With a free key from signing in: ${free} a month (up to ${daily}/day); with no key: ${keyless} a month. Then pay per call. ${flat}`;

  it('renders the approved line, every figure from the three plans labels', async () => {
    const { renderX402FreeAllowance } = await import('../../scripts/build_llms_tools.mjs');
    const plans = await import('../../src/lib/plans.js');
    expect(renderX402FreeAllowance(plans)).toBe(
      approved(plans.freeCallsLabel(), plans.freeDailyCallsLabel(), plans.freeKeylessCallsLabel(), loadPricingTokens().flat_billing),
    );
  });

  it('is the builder region in place of the old bullet; the section\'s other lines are unchanged', async () => {
    const { renderX402FreeAllowance, fillBlock, X402_FREE_ALLOWANCE_BLOCK } = await import('../../scripts/build_llms_tools.mjs');
    const plans = await import('../../src/lib/plans.js');
    const body = renderX402FreeAllowance(plans);
    const { text, found } = fillBlock(LLMS_FULL, X402_FREE_ALLOWANCE_BLOCK, body);
    expect(found).toBe(true);
    expect(text).toBe(LLMS_FULL);
    const head = '## Payments — x402 (agent-native)\n';
    const at = LLMS_FULL.indexOf(head);
    expect(at).toBeGreaterThan(-1);
    const section = LLMS_FULL.slice(at, LLMS_FULL.indexOf('\n---\n', at));
    expect(section).toContain(
      [
        '- `scan_funding_arb` — $0.01/call',
        '- `get_trade_call` — $0.02/call',
        '- `get_market_regime` — $0.02/call',
        `<!-- BUILD:${X402_FREE_ALLOWANCE_BLOCK} -->`,
        body,
        `<!-- /BUILD:${X402_FREE_ALLOWANCE_BLOCK} -->`,
        '',
        'Docs: https://algovault.com/docs#x402 · x402 spec: https://x402.org',
      ].join('\n'),
    );
    expect(section.split(`<!-- BUILD:${X402_FREE_ALLOWANCE_BLOCK} -->`).length - 1).toBe(1);
    expect(LLMS_FULL).not.toContain('free calls/month first');
  });

  it('mutation: each plans label, moved alone, moves the line; with all three moved no digit is left', async () => {
    const { renderX402FreeAllowance } = await import('../../scripts/build_llms_tools.mjs');
    const plans = await import('../../src/lib/plans.js');
    const base = renderX402FreeAllowance(plans);
    for (const k of LABELS) {
      const moved = renderX402FreeAllowance({ ...plans, [k]: () => `MUT_${k}` });
      expect(moved, k).not.toBe(base);
      expect(moved, k).toContain(`MUT_${k}`);
      expect(() => renderX402FreeAllowance({ ...plans, [k]: () => '' }), k).toThrow(/allowance/);
    }
    const allMoved = renderX402FreeAllowance({ ...plans, freeCallsLabel: () => 'F', freeDailyCallsLabel: () => 'D', freeKeylessCallsLabel: () => 'K' });
    expect(allMoved).not.toMatch(/\d/);
  });

  it('no typed number: the renderer\'s source states no source value (the scanner above, two-way)', async () => {
    const { renderX402FreeAllowance } = await import('../../scripts/build_llms_tools.mjs');
    const values = numericValues(S);
    const src = renderX402FreeAllowance.toString();
    expect(src).toContain('${free} a month');
    expect(typedSourceValues(src, values)).toEqual([]);
    // …and it would catch a figure typed into this very function.
    expect(typedSourceValues(src.replace('${keyless}', String(FREE_KEYLESS_MONTHLY_CALLS_RULED)), values)).not.toEqual([]);
  });
});
