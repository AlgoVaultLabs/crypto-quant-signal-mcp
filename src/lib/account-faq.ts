/**
 * account-faq.ts — DOCS-ACCOUNT-FAQ-W1 CH1. The ONE source of the /docs "Account & Billing" section.
 *
 * WHAT IT IS. Forty-six approved questions (vault `Prompt/ARC-DOCS-ACCOUNT-FAQ-research-0.md` §2, Mr.1
 * 2026-11-29) in their approved order, each with an answer RENDERER. One entry renders three surfaces:
 * the docs section (`scripts/build_docs.mjs` fills `SCHEMA:account-faq` in
 * `docs-src/partials/account-billing.html`), and — through the plain-text render — the FAQPage JSON-LD
 * and the llms-full.txt region.
 *
 * 🛑 NO TYPED NUMBER. Every figure an answer states arrives through `AccountFaqSources`, built by
 * `defaultAccountFaqSources()` from the existing sources of truth: `plans.ts` (ladder, free and
 * keyless allowances, Telegram alerts, the Pro promo line), `referral-constants.ts` (`REFERRAL_TERMS`,
 * whose header bans hardcoding its numbers anywhere else), `chat-rate-limit.ts`
 * (`CHAT_MONTHLY_QUOTA_DEFAULTS`), `license.ts` (`FREE_FUNDING_LIMIT`), `feature-registry.ts` (x402
 * prices) and `ops/pricing-tokens.json` (the two sentences that exist only there: `flat_billing` and
 * `enterprise`). `tests/unit/account-faq.test.ts` scans this file for a digit equal to any of those
 * values and fails on one — brand-facts' Replacement table drifted three times (100→200, 3,000→10,000,
 * annual→6-month) precisely because copy restated numbers instead of projecting them.
 *
 * Why the sources are a VALUE handed to each renderer rather than read inside it: the mutation test
 * changes one source at a time and asserts every answer stating it changes, which needs the inputs to
 * be replaceable without re-importing the world.
 *
 * Copy contract (research-0 §1 D1–D5 + vault `brand-facts.md`): at most three sentences, then a link to
 * the surface that acts. No internal names. `calls` for the API, `alerts` for the bot, and never a
 * claim that a verdict is free — the HOLD question answers with the neutral flat-billing sentence (D4).
 *
 * Build-time only: nothing here reaches a serving path, and it makes no DB, Stripe or network call.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  FREE_TELEGRAM_MONTHLY_ALERTS,
  PREPAY_6MONTH_MONTHS,
  freeCallsLabel,
  freeDailyCallsLabel,
  freeKeylessCallsLabel,
  planCallsLabel,
  planDailyCallsLabel,
  planPriceLabel,
  planPrepayPriceLabel,
  planPrepaySavingsPct,
  proPromoLine,
  type PaidPlanId,
} from './plans.js';
import {
  bonusCallsLabel,
  commissionMonthsLabel,
  commissionPct,
  payoutScheduleLabel,
  usdcMinPayoutLabel,
} from './referral-constants.js';
import { CHAT_MONTHLY_QUOTA_DEFAULTS } from './chat-rate-limit.js';
import { FREE_FUNDING_LIMIT } from './license.js';
import { EPHEMERAL_KEY_IDLE_DAYS } from './free-keys-store.js';
import { getFeature, publicToolNames } from './feature-registry.js';
import { CONTACT_FALLBACK_EMAIL } from './contact-page.js';
import { CHANNELS, channelHref } from './channel-registry.js';
import { FOOTER_LINKS } from './footer-content.js';
import { ACCOUNT_BILLING_GROUPS, accountBillingGroupAnchor, type AccountBillingGroupId } from './docs-outline.js';

// ── Sources ───────────────────────────────────────────────────────────────────────────────────

/** A paid plan's facts as they render in copy. */
export interface PaidPlanCopy {
  /** Monthly price (`$9.99`). */
  readonly price: string;
  /** Six-month prepay total (`$39.90`). */
  readonly prepay: string;
  /** Whole-percent saving of the prepay term (`33`). */
  readonly savingsPct: string;
  /** Monthly call allowance (`10,000`). */
  readonly monthly: string;
  /** Per-UTC-day call allowance (`1,000`). */
  readonly daily: string;
}

/** Every value an answer may state. Each field projects one source of truth — none is typed. */
export interface AccountFaqSources {
  readonly free: {
    readonly monthly: string;
    readonly daily: string;
    readonly keylessMonthly: string;
    readonly telegramAlerts: string;
    readonly fundingArbResults: string;
    /** Days an unused instant key lives before the reaper deletes it (`EPHEMERAL_KEY_IDLE_DAYS`). */
    readonly instantKeyIdleDays: string;
  };
  readonly starter: PaidPlanCopy;
  readonly pro: PaidPlanCopy;
  readonly prepayMonths: string;
  readonly proPromoLine: string;
  readonly flatBilling: string;
  readonly enterprise: string;
  readonly chatMonthly: { readonly free: string; readonly starter: string; readonly pro: string; readonly enterprise: string };
  readonly x402From: string;
  readonly referral: {
    readonly bonusCalls: string;
    readonly commissionPct: string;
    readonly commissionMonths: string;
    readonly minPayout: string;
    readonly payoutSchedule: string;
  };
  readonly urls: {
    readonly account: string;
    readonly signup: string;
    readonly contact: string;
    readonly privacy: string;
    readonly terms: string;
    readonly referralTerms: string;
    readonly bot: string;
    readonly docs: string;
    readonly mcpEndpoint: string;
    readonly supportEmail: string;
  };
}

/**
 * Pages no source-of-truth constant names yet. Declared ONCE, here, so no answer types one.
 * `algovault.com/account` 404s (measured 2026-11-29) — the account page lives on the `api.` host.
 */
const PAGE_URLS = {
  account: 'https://api.algovault.com/account',
  signup: 'https://api.algovault.com/signup',
  referralTerms: 'https://algovault.com/referral-terms',
  docs: 'https://algovault.com/docs',
  mcpEndpoint: 'https://api.algovault.com/mcp',
} as const;

/** A footer link's href by its label. Refuses rather than inventing a URL when the footer moves. */
function footerHref(label: string): string {
  const hit = FOOTER_LINKS.find((l) => l.label === label);
  if (!hit) throw new Error(`account-faq: the footer has no '${label}' link to project`);
  return hit.href;
}

/** The Telegram bot's link, from the channel registry. */
function botHref(): string {
  const tg = CHANNELS.find((c) => c.key === 'telegram');
  if (!tg) throw new Error('account-faq: the channel registry has no telegram channel');
  return channelHref(tg);
}

/** The lowest per-call x402 price across the public tools (`$0.01`). */
function x402FromLabel(): string {
  const prices = publicToolNames()
    .map((n) => getFeature(n)?.x402?.basePriceUsd)
    .filter((p): p is number => typeof p === 'number' && p > 0);
  if (prices.length === 0) throw new Error('account-faq: no public tool carries an x402 price');
  return `$${Math.min(...prices).toFixed(2)}`;
}

/**
 * `ops/pricing-tokens.json`'s tokens — the emitted projection of the plan SoT. Build-time read.
 *
 * The ONE reader of that file on the docs path: these answers, and `scripts/build_docs.mjs` when it
 * resolves `{{PRICING.<key>}}` in the partials, both call it — so the two can never read two files.
 */
export function loadPricingTokens(path = resolve(__dirname, '..', '..', 'ops', 'pricing-tokens.json')): Readonly<Record<string, string>> {
  const tokens = (JSON.parse(readFileSync(path, 'utf8')) as { tokens?: Record<string, string> }).tokens;
  if (!tokens || typeof tokens !== 'object') throw new Error(`account-faq: ${path} carries no tokens`);
  return tokens;
}

function requiredToken(tokens: Readonly<Record<string, string>>, key: string): string {
  const v = tokens[key];
  if (typeof v !== 'string' || v === '') throw new Error(`account-faq: pricing token '${key}' is missing`);
  return v;
}

/**
 * `price` is passed in by the caller with a LITERAL plan id (`planPriceLabel('starter')`): Enterprise
 * renders no price (`planPriceLabel` refuses it with null), and `plan-price-label-refusal.test.ts`
 * proves every call site's id publishes one by reading that literal.
 */
function paidPlanCopy(id: Exclude<PaidPlanId, 'enterprise'>, price: string | null): PaidPlanCopy {
  const months = PREPAY_6MONTH_MONTHS;
  const prepay = planPrepayPriceLabel(id, months);
  const savings = planPrepaySavingsPct(id, months);
  const daily = planDailyCallsLabel(id);
  if (price === null || prepay === null || savings === null || daily === null) {
    throw new Error(`account-faq: the plan SoT is missing a figure for '${id}'`);
  }
  return { price, prepay, savingsPct: String(savings), monthly: planCallsLabel(id), daily };
}

const g = (n: number): string => n.toLocaleString('en-US');

/** The live values, from the sources of truth. `tokens` defaults to the committed token file. */
export function defaultAccountFaqSources(tokens: Readonly<Record<string, string>> = loadPricingTokens()): AccountFaqSources {
  return {
    free: {
      monthly: freeCallsLabel(),
      daily: freeDailyCallsLabel(),
      keylessMonthly: freeKeylessCallsLabel(),
      telegramAlerts: g(FREE_TELEGRAM_MONTHLY_ALERTS),
      fundingArbResults: g(FREE_FUNDING_LIMIT),
      instantKeyIdleDays: g(EPHEMERAL_KEY_IDLE_DAYS),
    },
    starter: paidPlanCopy('starter', planPriceLabel('starter')),
    pro: paidPlanCopy('pro', planPriceLabel('pro')),
    prepayMonths: String(PREPAY_6MONTH_MONTHS),
    proPromoLine: proPromoLine(),
    flatBilling: requiredToken(tokens, 'flat_billing'),
    enterprise: requiredToken(tokens, 'enterprise'),
    chatMonthly: {
      free: g(CHAT_MONTHLY_QUOTA_DEFAULTS.freeQuotaPerMonth),
      starter: g(CHAT_MONTHLY_QUOTA_DEFAULTS.starterQuotaPerMonth),
      pro: g(CHAT_MONTHLY_QUOTA_DEFAULTS.proQuotaPerMonth),
      enterprise: g(CHAT_MONTHLY_QUOTA_DEFAULTS.enterpriseQuotaPerMonth),
    },
    x402From: x402FromLabel(),
    referral: {
      bonusCalls: bonusCallsLabel(),
      commissionPct: commissionPct(),
      commissionMonths: commissionMonthsLabel(),
      minPayout: usdcMinPayoutLabel(),
      payoutSchedule: payoutScheduleLabel(),
    },
    urls: {
      ...PAGE_URLS,
      contact: footerHref('Contact'),
      privacy: footerHref('Privacy'),
      terms: footerHref('Terms'),
      bot: botHref(),
      supportEmail: CONTACT_FALLBACK_EMAIL,
    },
  };
}

// ── Markup helpers ────────────────────────────────────────────────────────────────────────────

const LINK_CLS = 'text-mint-400 hover:underline';
const CODE_CLS = 'text-xs bg-navy-800 px-1 rounded';

/** A link. `#anchor` hrefs stay on the docs page; the plain-text render makes them absolute. */
const a = (href: string, text: string): string => `<a href="${href}" class="${LINK_CLS}">${text}</a>`;
const code = (text: string): string => `<code class="${CODE_CLS}">${text}</code>`;
const mail = (email: string): string => a(`mailto:${email}`, email);
const accountPage = (s: AccountFaqSources): string => a(s.urls.account, 'account page');

// ── The entries ───────────────────────────────────────────────────────────────────────────────

export interface AccountFaqEntry {
  /** The approved question id (`Q1` … `Q46`). Rendered as `data-account-faq`. */
  readonly q: string;
  /** Stable slug — the deep-link anchor is `#faq-<id>`. */
  readonly id: string;
  readonly group: AccountBillingGroupId;
  /** The approved question. A function only because two questions name the prepay term's length. */
  readonly question: (s: AccountFaqSources) => string;
  /** The answer as HTML: at most three sentences, then the link that acts. */
  readonly answer: (s: AccountFaqSources) => string;
}

const fixed = (text: string) => (): string => text;

export const ACCOUNT_FAQ: readonly AccountFaqEntry[] = [
  // ── API keys & sign-in ──
  {
    q: 'Q1', id: 'need-account', group: 'keys',
    question: fixed('Do I need an account to use AlgoVault?'),
    answer: (s) =>
      `No. Agents can pay per call with x402 without signing up, and the tools answer ${s.free.keylessMonthly} calls a month with no key at all. ` +
      `For more, sign in with Google, GitHub or email for a free account: ${s.free.monthly} a month, up to ${s.free.daily} a day. ` +
      `Start on your ${accountPage(s)}.`,
  },
  {
    q: 'Q2', id: 'free-api-key', group: 'keys',
    question: fixed('How do I get a free API key?'),
    answer: (s) =>
      `Open your ${accountPage(s)} and choose Get started free — no card, no email, and the key appears instantly. ` +
      `That instant key gets ${s.free.keylessMonthly} calls a month; sign in with Google, GitHub or email instead for the full free plan of ${s.free.monthly} a month, up to ${s.free.daily} a day.`,
  },
  {
    q: 'Q3', id: 'sign-in', group: 'keys',
    question: fixed('How do I sign in?'),
    answer: (s) =>
      `On your ${accountPage(s)}, choose Continue with Google, Continue with GitHub or Continue with email. ` +
      'Already have a key? Paste it there instead to reach billing, referrals and usage.',
  },
  {
    q: 'Q4', id: 'find-api-key', group: 'keys',
    question: fixed('Where do I find my API key?'),
    answer: (s) =>
      `Sign in on your ${accountPage(s)} with the account you used, and we show your key or email it to you. ` +
      `Paid keys (they start with ${code('av_live_')}) are also on the Welcome page after checkout and in your welcome email.`,
  },
  {
    q: 'Q5', id: 'lost-api-key', group: 'keys',
    question: fixed('I lost my API key — how do I recover it?'),
    answer: (s) =>
      `Sign in again on your ${accountPage(s)} with the same Google, GitHub or email account and you get the same key back; subscribers can also use Recover lost key to have it sent to their billing email. ` +
      `An instant key from Get started free has no email attached, so it cannot be recovered, and it is deleted after ${s.free.instantKeyIdleDays} days without use — sign in with Google, GitHub or email to keep your key recoverable.`,
  },
  {
    q: 'Q6', id: 'add-key-to-client', group: 'keys',
    question: fixed('How do I add my key to Claude, Grok Build or my agent?'),
    answer: (s) =>
      `Send it as a bearer token — ${code('Authorization: Bearer &lt;your key&gt;')} — on requests to ${code(s.urls.mcpEndpoint)}. ` +
      `${a('#connect-mcp', 'Connect Your MCP Client')} has the exact setup for each client.`,
  },
  {
    q: 'Q7', id: 'still-on-free', group: 'keys',
    question: fixed("I subscribed but I'm still on Free limits — why?"),
    answer: (s) =>
      'Your client is most likely still sending your old free key, or no key. ' +
      `Your paid key starts with ${code('av_live_')}: it is on the Welcome page and in your welcome email, or sign in on your ${accountPage(s)} with your subscription email to see it. ` +
      'Put it in your client and restart the client.',
  },
  {
    q: 'Q8', id: 'rotate-key', group: 'keys',
    question: fixed('My key leaked — can I rotate it?'),
    answer: (s) =>
      'There is no self-serve key rotation yet. ' +
      `Email ${mail(s.urls.supportEmail)} from the address on your account and we will help you replace it.`,
  },
  {
    q: 'Q9', id: 'share-key', group: 'keys',
    question: fixed('Can I use one key for several agents or teammates? More than one key?'),
    answer: (s) =>
      'One key works from any number of agents, and they all share its quota — you are responsible for all usage on your key. ' +
      'Each email gets one free key and each subscription has its own key, so a teammate who needs separate limits should get their own. ' +
      `See the ${a(s.urls.terms, 'Terms')}.`,
  },

  // ── Plans & pricing ──
  {
    q: 'Q10', id: 'plans-and-prices', group: 'plans',
    question: fixed('What plans are there and what do they cost?'),
    answer: (s) =>
      `Free costs nothing and gives ${s.free.monthly} calls a month, up to ${s.free.daily} a day. ` +
      `Starter is ${s.starter.price} a month or ${s.starter.prepay} for ${s.prepayMonths} months (${s.starter.monthly} calls a month, up to ${s.starter.daily} a day); ` +
      `Pro is ${s.pro.price} a month or ${s.pro.prepay} for ${s.prepayMonths} months (${s.pro.monthly} calls a month, up to ${s.pro.daily} a day); Enterprise is custom. ` +
      `Compare them on the ${a(s.urls.signup, 'signup page')}.`,
  },
  {
    q: 'Q11', id: 'plan-differences', group: 'plans',
    question: fixed("What's different between plans?"),
    answer: (s) =>
      'Plans differ by call quota: every plan gets every tool, asset and timeframe. ' +
      `Two exceptions: Free returns the top ${s.free.fundingArbResults} funding-arbitrage results per scan, and Knowledge Chat has its own monthly limit — ${s.chatMonthly.free} on Free, ${s.chatMonthly.starter} on Starter, ${s.chatMonthly.pro} on Pro and ${s.chatMonthly.enterprise} on Enterprise. ` +
      `See ${a('#pricing', 'Pricing')}.`,
  },
  {
    q: 'Q12', id: 'free-trial', group: 'plans',
    question: fixed('Is there a free trial of Pro?'),
    answer: (s) =>
      `No — the Free plan is the trial: every tool, ${s.free.monthly} calls a month, no card. ` +
      `When you need more, subscribe on the ${a(s.urls.signup, 'signup page')}.`,
  },
  {
    q: 'Q13', id: 'billing-period', group: 'plans',
    question: (s) => `Monthly or ${s.prepayMonths}-month? Is there an annual plan?`,
    answer: (s) =>
      `Starter and Pro are billed monthly or every ${s.prepayMonths} months; paying for ${s.prepayMonths} months saves ${s.starter.savingsPct}% on Starter and ${s.pro.savingsPct}% on Pro. ` +
      'There is no annual plan. ' +
      `Choose on the ${a(s.urls.signup, 'signup page')}.`,
  },
  {
    q: 'Q14', id: 'pro-renewal-price', group: 'plans',
    question: (s) => `Will Pro's ${s.prepayMonths}-month price change when I renew?`,
    answer: (s) => `${s.proPromoLine} Subscribe on the ${a(s.urls.signup, 'signup page')}.`,
  },
  {
    q: 'Q15', id: 'hold-verdict', group: 'plans',
    question: fixed('Does a HOLD verdict use a call?'),
    answer: (s) => `${s.flatBilling} See ${a('#pricing', 'Pricing')}.`,
  },
  {
    q: 'Q16', id: 'enterprise', group: 'plans',
    question: fixed("What's Enterprise?"),
    answer: (s) =>
      `${s.enterprise}. It is for volume beyond Pro's ${s.pro.monthly} calls a month or for custom terms. ` +
      `Tell us what you need on the ${a(s.urls.contact, 'contact page')}.`,
  },
  {
    q: 'Q17', id: 'pay-per-call', group: 'plans',
    question: fixed('Can I pay per call instead of subscribing?'),
    answer: (s) =>
      `Yes. Agents can pay per call with x402 in USDC on Base, from ${s.x402From} a call, with no signup or key. ` +
      `See ${a('#x402', 'x402 pay-per-call')}.`,
  },

  // ── Usage & limits ──
  {
    q: 'Q18', id: 'usage-counting', group: 'quota',
    question: fixed('How is usage counted?'),
    answer: () =>
      'Each answered call counts as one call, whatever the verdict. ' +
      'Screeners count one call per row they return (at least one per call), and a support-and-resistance call counts one per timeframe; Knowledge Search does not use your quota and Knowledge Chat has its own monthly limit. ' +
      `See ${a('#tools-rate-limits', 'Rate limits &amp; cost')}.`,
  },
  {
    q: 'Q19', id: 'quota-reset', group: 'quota',
    question: fixed('When does my quota reset?'),
    answer: (s) =>
      'The daily allowance resets at 00:00 UTC. ' +
      'The monthly allowance runs on a rolling window that starts with your first call — not the calendar month or your billing date — and Knowledge Chat resets on the first day of each UTC month. ' +
      `The Usage tab on your ${accountPage(s)} shows your next reset.`,
  },
  {
    q: 'Q20', id: 'limit-reached', group: 'quota',
    question: fixed('What happens when I hit my limit?'),
    answer: (s) =>
      'On Free, calls past your daily or monthly allowance are refused until it resets; the response says when, and agents can carry on by paying per call with x402. ' +
      'There are no overage charges on any plan. ' +
      `Need more? Upgrade on the ${a(s.urls.signup, 'signup page')}.`,
  },
  {
    q: 'Q21', id: 'see-usage', group: 'quota',
    question: fixed('Where can I see my usage?'),
    answer: (s) =>
      `Open the Usage tab on your ${accountPage(s)} and paste your key to see this month's calls and choose whether we email you before the cap. ` +
      `Each response from a tool that uses your quota carries your remaining quota in ${code('_algovault.quota')}.`,
  },
  {
    q: 'Q22', id: 'refused-calls', group: 'quota',
    question: fixed('Do refused or failed calls count?'),
    answer: (s) =>
      'Refused calls do not count — a call refused at your limit, for an unrecognised key or for a parameter the schema rejects is not charged. ' +
      'A call that fails after it starts (for example, when an exchange does not respond) can still count. ' +
      `If a charge looks wrong, email ${mail(s.urls.supportEmail)}.`,
  },

  // ── Paying ──
  {
    q: 'Q23', id: 'subscribe', group: 'payment',
    question: fixed('How do I subscribe or upgrade from Free?'),
    answer: (s) =>
      `Pick a plan on the ${a(s.urls.signup, 'signup page')} and pay through Stripe Checkout. ` +
      `Your paid key (it starts with ${code('av_live_')}) appears on the Welcome page and arrives by email — use it in place of your free key.`,
  },
  {
    q: 'Q24', id: 'payment-methods', group: 'payment',
    question: fixed('Which payment methods can I use?'),
    answer: (s) =>
      'You pay through Stripe Checkout, which shows the payment methods available to you when you subscribe. ' +
      'Subscriptions cannot be paid in crypto. ' +
      `Start on the ${a(s.urls.signup, 'signup page')}.`,
  },
  {
    q: 'Q25', id: 'pay-crypto', group: 'payment',
    question: fixed('Can I pay for a subscription in crypto?'),
    answer: () =>
      'No — subscriptions are billed through Stripe. ' +
      'To pay in crypto, use pay-per-call: agents pay with x402 in USDC on Base, with no subscription. ' +
      `See ${a('#x402', 'x402 pay-per-call')}.`,
  },
  {
    q: 'Q26', id: 'currency-tax', group: 'payment',
    question: fixed('What currency? Are taxes or VAT added?'),
    answer: (s) =>
      'Prices are in US dollars, and no tax or VAT is added at checkout: you pay the listed price. ' +
      `See the ${a(s.urls.signup, 'signup page')}.`,
  },
  {
    q: 'Q27', id: 'invoices', group: 'payment',
    question: fixed('Where are my invoices and receipts?'),
    answer: (s) =>
      `In the Stripe Billing Portal: paste your key on your ${accountPage(s)}, open the portal, and your invoice history is there.`,
  },

  // ── Managing your subscription ──
  {
    q: 'Q28', id: 'change-plan', group: 'manage',
    question: fixed('How do I upgrade or downgrade?'),
    answer: (s) =>
      `Paste your key on your ${accountPage(s)}, open the Billing Portal and choose a different plan. ` +
      `On Free? Subscribe on the ${a(s.urls.signup, 'signup page')} instead.`,
  },
  {
    q: 'Q29', id: 'proration', group: 'manage',
    question: fixed('Is the charge prorated when I switch plans?'),
    answer: (s) =>
      'Yes. A plan change takes effect immediately and Stripe prorates it: you are invoiced for the difference right away, or credited when you move to a cheaper plan. ' +
      `Switch from the Billing Portal on your ${accountPage(s)}.`,
  },
  {
    q: 'Q30', id: 'cancel', group: 'manage',
    question: fixed('How do I cancel, and when does access end?'),
    answer: (s) =>
      `Open the Billing Portal from your ${accountPage(s)} and cancel there. ` +
      'Your plan stays active until the end of the period you have already paid for, and you are not charged again.',
  },
  {
    q: 'Q31', id: 'key-after-cancel', group: 'manage',
    question: fixed('What happens to my key after I cancel?'),
    answer: (s) =>
      'It keeps your paid limits until the end of the paid period; after that, calls with it are refused. ' +
      'Subscribing again issues a new key, or keep using AlgoVault without a key or by paying per call. ' +
      `Resubscribe on the ${a(s.urls.signup, 'signup page')}.`,
  },
  {
    q: 'Q32', id: 'update-card', group: 'manage',
    question: fixed('How do I update my card?'),
    answer: (s) => `Paste your key on your ${accountPage(s)}, open the Billing Portal and update your payment method there.`,
  },
  {
    q: 'Q33', id: 'payment-failed', group: 'manage',
    question: fixed('My payment failed — what happens?'),
    answer: (s) =>
      'Your paid key stops working until the payment goes through. ' +
      `Stripe retries the charge automatically; to settle it now, open the Billing Portal from your ${accountPage(s)} and update your card.`,
  },
  {
    q: 'Q34', id: 'change-email', group: 'manage',
    question: fixed('Can I change my account email?'),
    answer: (s) =>
      `Subscribers can change their billing email in the Billing Portal — open it from your ${accountPage(s)}. ` +
      `For a free account, email ${mail(s.urls.supportEmail)} from your current address.`,
  },

  // ── Refunds & billing problems ──
  {
    q: 'Q35', id: 'refunds', group: 'refunds',
    question: fixed('Can I get a refund?'),
    answer: (s) =>
      `Fees are non-refundable except where the law requires, as the ${a(s.urls.terms, 'Terms')} say. ` +
      `If you were billed by mistake, email ${mail(s.urls.supportEmail)}.`,
  },
  {
    q: 'Q36', id: 'unrecognised-charge', group: 'refunds',
    question: fixed("I was charged twice / I don't recognise a charge"),
    answer: (s) =>
      `Email ${mail(s.urls.supportEmail)} with the date and amount of the charge. ` +
      `Your invoice history in the Billing Portal, opened from your ${accountPage(s)}, lists every charge.`,
  },

  // ── Refer & Earn ──
  {
    q: 'Q37', id: 'refer-and-earn', group: 'referral',
    question: fixed('How does Refer & Earn work?'),
    answer: (s) =>
      `Share your referral link: whoever signs up through it gets ${s.referral.bonusCalls} bonus calls, once, on top of the monthly free allowance. ` +
      `You earn ${s.referral.commissionPct} of their paid subscription revenue for ${s.referral.commissionMonths} from their first invoice. ` +
      `See the ${a(s.urls.referralTerms, 'referral terms')}.`,
  },
  {
    q: 'Q38', id: 'free-users-earn', group: 'referral',
    question: fixed('Can free users earn?'),
    answer: (s) =>
      'Yes — anyone with a key can refer, free accounts included. ' +
      `Get your link from the Referrals tab on your ${accountPage(s)}.`,
  },
  {
    q: 'Q39', id: 'referral-payout', group: 'referral',
    question: fixed('How and when am I paid?'),
    answer: (s) =>
      'Active subscribers get their commission credited to their next invoice, at any amount. ' +
      `Otherwise it is paid in USDC on Base once you have earned ${s.referral.minPayout} or more, ${s.referral.payoutSchedule}, to the payout address you add in the Referrals tab on your ${accountPage(s)}. ` +
      `See the ${a(s.urls.referralTerms, 'referral terms')}.`,
  },
  {
    q: 'Q40', id: 'referral-refund', group: 'referral',
    question: fixed('What if my friend cancels or gets a refund?'),
    answer: (s) =>
      'You earn only on invoices they pay, so commission stops when they cancel. ' +
      'If a payment is refunded, its commission is reversed from your invoice credit or your pending USDC balance. ' +
      `See the ${a(s.urls.referralTerms, 'referral terms')}.`,
  },

  // ── Telegram bot ──
  {
    q: 'Q41', id: 'telegram-free', group: 'telegram',
    question: fixed('Is the Telegram bot free? How many alerts?'),
    answer: (s) =>
      `Yes — the bot's free plan includes ${s.free.telegramAlerts} alerts a month. ` +
      `Open the ${a(s.urls.bot, 'Telegram bot')}.`,
  },
  {
    q: 'Q42', id: 'telegram-unlock', group: 'telegram',
    question: fixed("I subscribed on the website — how do I unlock the bot?"),
    answer: (s) =>
      `Send ${code('/signin')} to the bot and paste your paid API key (it starts with ${code('av_live_')}); the bot links your chat to your plan. ` +
      `Open the ${a(s.urls.bot, 'Telegram bot')}.`,
  },
  {
    q: 'Q43', id: 'telegram-counting', group: 'telegram',
    question: fixed('Does the bot count calls or alerts?'),
    answer: (s) =>
      'Alerts. The bot counts only the alerts it actually sends you — a check that sends you nothing uses none. ' +
      `Open the ${a(s.urls.bot, 'Telegram bot')}.`,
  },

  // ── Your data & support ──
  {
    q: 'Q44', id: 'account-data', group: 'data',
    question: fixed('What account data do you store?'),
    answer: (s) =>
      'If you sign in with Google, GitHub or email, or subscribe, we store your email address with your API key; Stripe handles card details and we never store card numbers. ' +
      'For each API call we log the time, tool, asset, timeframe, plan and a hashed IP address — never the raw IP. ' +
      `See the ${a(s.urls.privacy, 'Privacy Policy')}.`,
  },
  {
    q: 'Q45', id: 'delete-account', group: 'data',
    question: fixed('How do I delete my account or data?'),
    answer: (s) =>
      `Email ${mail(s.urls.supportEmail)} asking us to delete the data tied to your API key or IP hash. ` +
      `See the ${a(s.urls.privacy, 'Privacy Policy')}.`,
  },
  {
    q: 'Q46', id: 'contact-support', group: 'data',
    question: fixed('How do I contact support?'),
    answer: (s) => `Email ${mail(s.urls.supportEmail)}, or use the ${a(s.urls.contact, 'contact page')}.`,
  },
];

// ── Renders ───────────────────────────────────────────────────────────────────────────────────

/** The answer's deep-link anchor (`faq-lost-api-key`). */
function entryAnchor(e: AccountFaqEntry): string {
  return `faq-${e.id}`;
}

/** One entry as docs markup: a card carrying `id="faq-<id>"` + `data-account-faq="<Qn>"`. */
function entryHtml(e: AccountFaqEntry, s: AccountFaqSources): string {
  return (
    `          <div id="${entryAnchor(e)}" data-account-faq="${e.q}" class="bg-navy-700 border border-line rounded-xl px-5 py-4 scroll-mt-20">\n` +
    `            <h3 class="text-white text-sm font-medium mb-2">${e.question(s)}</h3>\n` +
    `            <p class="text-gray-400 text-sm leading-relaxed">${e.answer(s)}</p>\n` +
    '          </div>'
  );
}

const ENTITIES: Readonly<Record<string, string>> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };

/**
 * HTML → the plain text agents read (JSON-LD `acceptedAnswer.text`, llms-full.txt).
 *
 * A link keeps its destination: `text (url)`, with an on-page `#anchor` made absolute against
 * /docs, and a `mailto:` collapsing to the address it shows. Every other tag is dropped.
 */
function plainText(html: string, s: AccountFaqSources): string {
  const linked = html.replace(/<a href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g, (_m, href: string, text: string) => {
    if (href.startsWith('mailto:')) return text;
    const abs = href.startsWith('#') ? `${s.urls.docs}${href}` : href;
    return text === abs ? text : `${text} (${abs})`;
  });
  return linked
    .replace(/<[^>]+>/g, '')
    .replace(/&(?:amp|lt|gt|quot|#39);/g, (m) => ENTITIES[m])
    .replace(/\s+/g, ' ')
    .trim();
}

/** One rendered entry, every form a surface needs. */
export interface AccountFaqRendered {
  readonly q: string;
  readonly id: string;
  readonly anchor: string;
  readonly group: AccountBillingGroupId;
  readonly question: string;
  readonly answerHtml: string;
  readonly answerText: string;
}

/** Every entry rendered against `s`, in the approved order. */
export function renderAccountFaqEntries(s: AccountFaqSources = defaultAccountFaqSources()): AccountFaqRendered[] {
  return ACCOUNT_FAQ.map((e) => ({
    q: e.q,
    id: e.id,
    anchor: entryAnchor(e),
    group: e.group,
    question: e.question(s),
    answerHtml: e.answer(s),
    answerText: plainText(e.answer(s), s),
  }));
}

/**
 * The build-facing entry point: what `scripts/build_docs.mjs` (and CH2's JSON-LD + llms-full.txt
 * emitters) read from `dist/lib/account-faq.js`.
 *
 * `groupHtml[<group>]` is the cards for one group, in approved order — build_docs wraps each in the
 * group's outline section (heading markup stays the generator's, so it matches every other section).
 */
export function renderAccountFaqSurfaces(s: AccountFaqSources = defaultAccountFaqSources()): {
  readonly entries: AccountFaqRendered[];
  readonly groupHtml: Readonly<Record<AccountBillingGroupId, string>>;
  readonly groupAnchor: Readonly<Record<AccountBillingGroupId, string>>;
} {
  const entries = renderAccountFaqEntries(s);
  const groupHtml = {} as Record<AccountBillingGroupId, string>;
  const groupAnchor = {} as Record<AccountBillingGroupId, string>;
  for (const grp of ACCOUNT_BILLING_GROUPS) {
    const cards = ACCOUNT_FAQ.filter((e) => e.group === grp.id).map((e) => entryHtml(e, s));
    if (cards.length === 0) throw new Error(`account-faq: group '${grp.id}' has no entries — an empty heading would ship`);
    groupHtml[grp.id] = `        <div class="space-y-3">\n${cards.join('\n')}\n        </div>`;
    groupAnchor[grp.id] = accountBillingGroupAnchor(grp.id);
  }
  return { entries, groupHtml, groupAnchor };
}
