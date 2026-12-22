/**
 * /welcome page HTML renderer.
 *
 * Extracted from src/index.ts to be testable in isolation (importing
 * src/index.ts triggers `app.listen(port, ...)` which collides with the
 * production server when tests run against the same workspace).
 *
 * BOT-W2 / D1-C: includes the post-checkout deep-link button to
 * @algovaultofficialbot. Sends `/start auth_<api_key>` to the bot;
 * bot validates via the internal-bypass-gated /api/bot/validate-key endpoint.
 */

import { renderSigninComponent } from './signin-component.js';
import {
  PLANS,
  PREPAY_6MONTH_MONTHS,
  LEAD_BILLING_INTERVAL,
  planPriceLabel,
  planPrepayPriceLabel,
  planPrepayMonthlyEquivalent,
  planPrepaySavingsPct,
  freeCallsLabel,
  freeDailyCallsLabel,
  type BillingInterval,
} from './plans.js';
import { paidCheckoutHref } from './paid-links.js';
// FOOTER-CONTACT-AND-UNIVERSAL-COVERAGE-W1: brand footer from the one SoT.
import { renderBrandFooter } from './footer-content.js';
import { WELCOME_SUBTITLE, welcomeUpgradeLine } from './conversion-copy.js';
// FUNNEL-TRUTH-AND-PAID-ATTRIBUTION-W1 CH2: the ONE analytics region. /welcome IS the signup
// page — the Plausible goal `Form: Submission` fires here and read 0 in 28d because this
// api-origin surface carried no tag at all.
import { renderAnalyticsRegion } from './analytics-snippet.js';
import { WELCOME_BENEFIT_LINE, WELCOME_TRACK_TOKEN } from './lifecycle-copy.js';
import MCP_CLIENTS from './integrations-data/mcp-clients.js';
import { inlineHtml, installHref, routeStateOf, safeLines, type InlineStyle } from './integrations-data/client-routes.js';
import type { EvidencedEntry, LinkRoute, RouteState } from './integrations-data/types.js';
import { setupSnippet, SETUP_SLUGS, SETUP_HEADING, SETUP_LABELS, SETUP_DESKTOP_NOTE, SETUP_OTHER_CLIENTS_URL } from './client-setup.js';
import type { KeyRevealOutcome } from './key-reveal.js';
// SEC-07 (OPS-AUDIT-REMEDIATION-HIGH-W3): the ONE escaper — server function, and the same function
// injected into each page script below that renders data.
import { escapeHtml, ESCAPE_HTML_CLIENT_SRC } from './html-escape.js';

/**
 * Sanitize a UTM-ish param to safe URL-injection-free chars. Anything outside
 * [a-zA-Z0-9_:.-] is dropped; result is also length-capped. Empty when input
 * is null/undefined/empty.
 */
// GROWTH-AGENT-SIGNIN-OAUTH-W1 CH4: Claude's connector signs in through our OAuth server, so a
// visitor who signs in here can use the same email inside Claude. The way in comes from Claude's row
// in mcp-clients.ts: its install link, or the safe line while the row is `safe`.
const CLAUDE_CONNECT_HEADING = 'Use AlgoVault in Claude';
const BOX_STYLE: InlineStyle = { code: '', link: 'style="color:#58a6ff"' };
const CLAUDE_ROW = MCP_CLIENTS.entries.find((e) => e.slug === 'claude-desktop')!;

export function claudeConnectLines(row: EvidencedEntry = CLAUDE_ROW, state: RouteState = routeStateOf(row.slug)): readonly string[] {
  const link = state.state === 'ok' ? row.routes.find((r): r is LinkRoute => r.kind === 'link') : undefined;
  const wayIn = link
    ? [`**[${link.text}](${installHref(link, 'bare')})**`, 'When Claude asks you to sign in, use this email.']
    : [safeLines(row, state, 'bare').line, 'If Claude asks how to sign in, choose Sign in when needed. When it asks you to sign in, use this email.'];
  return [
    ...wayIn,
    'On a paid plan? Use your subscription email and your plan applies.',
    "Added AlgoVault before and can't sign in? Remove it and add it again.",
  ].map((line) => inlineHtml(line, BOX_STYLE));
}

// GROWTH-AGENT-SIGNIN-OAUTH-W2 CH2 — §Copy G, verbatim except "connector" → "custom MCP server",
// the label ChatGPT's own add dialog shows (measured in the leg-D sign-in, 2026-10-29). ChatGPT
// signs in through the same OAuth server since W2 negotiates its client document.
const CHATGPT_CONNECT_HEADING = 'Use AlgoVault in ChatGPT';
const CHATGPT_CONNECT_LINES: readonly string[] = [
  'In developer mode, add a custom MCP server: <code>https://api.algovault.com/mcp</code>, with OAuth.',
  'Sign in with this email when ChatGPT asks.',
  'On a paid plan? Sign in with your subscription email and your plan applies.',
];

// OPS-AUDIT-REMEDIATION-HIGH-W2-R2 CH2 (SECR-03) — frozen copy; the visible text is exactly the sentence.
// Every refused key reveal renders it: a key already shown, or a session that may not reveal one at all.
const KEY_ALREADY_SHOWN_HTML =
  'This key was already shown. Get it again by email from your <a href="/account" style="color:#58a6ff">account page</a>.';

function sanitizeUtm(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[^a-zA-Z0-9_:.\-]/g, '').slice(0, 64);
}

export interface WelcomePageOptions {
  utmSource?: string | null;
  utmCampaign?: string | null;
  /** FUNNEL-FIX-HUMAN-SIGNUP-W1: render the value-before-email + OAuth options (NEW_SIGNUP_ENABLED). */
  newSignupEnabled?: boolean;
  /** Per-provider LIVE flag — an OAuth button renders ONLY when its real creds exist (no stub buttons to users). */
  oauthProviders?: { google: boolean; github: boolean };
  /** FUNNEL-FIX-AUTH-UNIFY-W1: render the ONE shared sign-in card (UNIFIED_SIGNIN_ENABLED). Off ⇒ legacy layout byte-identical. */
  unifiedSignin?: boolean;
  /** First-touch ?src to preserve through the shared sign-in + OAuth redirect. */
  src?: string | null;
  /** SECR-03: the already-shown arm — no key, no tier, no email, no paywall CTA. Set by `getWelcomeRevealHtml` only. */
  keyAlreadyShown?: boolean;
  /**
   * TG-SIGNIN-W1-R2 CH2 R2.3: the one-time sign-in token minted on this reveal (a checkout from the Telegram bot).
   * With a key on the page, W1 + an Open Telegram button carrying `?start=<token>` replace the `auth_` Connect
   * button. Set by `getWelcomeRevealHtml` from the reveal arm only; every other arm renders without it.
   */
  tgSigninToken?: string | null;
  /**
   * PRICING-PREPAID-FIRST-W1: the paid period the organic upgrade block leads with. Unset (every
   * production caller) means `plans.ts` `LEAD_BILLING_INTERVAL`, the one setting; a test passes it
   * to render the other order. Read by the organic arm only.
   */
  leadInterval?: BillingInterval;
}

/**
 * PRICING-PREPAID-FIRST-W1 (T3) — the organic upgrade block's checkout links, led by `lead`.
 *
 * `query` is the UTM tail exactly as this page always wrote it, and it stays a raw `&`-joined string
 * (its values pass `sanitizeUtm`), so the tail is byte for byte what it was. Both hrefs come from
 * `paidCheckoutHref` and name their period. An exhaustive switch: a new `BillingInterval` nobody
 * wrote welcome copy for is a `tsc` error, never another period's copy. Every figure is a
 * `plans.ts` label helper.
 */
function organicUpgradeLinks(lead: BillingInterval, query: string): string {
  const href = (interval: BillingInterval): string => paidCheckoutHref('', 'starter', interval, query);
  const months = PREPAY_6MONTH_MONTHS;
  switch (lead) {
    case '6month':
      return `<a class="paywall-btn paywall-upgrade" href="${href('6month')}">Upgrade to ${PLANS.starter.label} — ${planPrepayPriceLabel('starter', months)} for ${months} months</a>
         <p class="paywall-fineprint" style="margin-top:0">${planPrepayMonthlyEquivalent('starter', months)}/mo effective · Save ${planPrepaySavingsPct('starter', months)}% · <a href="${href('month')}">or ${planPriceLabel('starter')}/mo billed monthly</a></p>`;
    case 'month':
      return `<a class="paywall-btn paywall-upgrade" href="${href('month')}">Upgrade to ${PLANS.starter.label} — ${planPriceLabel('starter')}/mo</a>`;
  }
}

// TG-SIGNIN-W1-R2 — §Copy W1 (Mr.1's ruling, 2026-11-16 09:08) and W3 (TG-SIGNIN-W1 §Copy), verbatim. W3 is
// exported because the Google / GitHub key page in index.ts renders it too; one string, two surfaces.
const TG_SIGNIN_W1 = '✅ Payment received. Tap Open Telegram to finish signing in.';
export const TG_SIGNIN_W3 = 'In Telegram: open @algovaultofficialbot, tap 🔑 Sign In and paste your key.';

export function getWelcomePageHtml(
  apiKey: string | null,
  tier: string | null,
  email: string | null,
  opts: WelcomePageOptions = {},
): string {
  const utmSource = sanitizeUtm(opts.utmSource);
  const utmCampaign = sanitizeUtm(opts.utmCampaign);

  // ACTIVATION-PAYWALL-W1: organic-visit paywall CTA. When the visitor lands
  // on /welcome WITHOUT a session_id (no apiKey, no tier, no email — i.e.
  // NOT redirected back from Stripe Checkout), render an upgrade CTA above
  // the (empty) API-key area. The CTA preserves any incoming UTM tags so
  // post-Stripe-checkout attribution flows through.
  // The already-shown arm carries no session data either, but it is a refused reveal, never an organic visit.
  const isOrganicVisit = !apiKey && !tier && !email && !opts.keyAlreadyShown;
  const utmQuery = utmSource || utmCampaign
    ? `&${utmSource ? `utm_source=${encodeURIComponent(utmSource)}` : ''}${utmSource && utmCampaign ? '&' : ''}${utmCampaign ? `utm_campaign=${encodeURIComponent(utmCampaign)}` : ''}`
    : '';

  // POWER-USER-OUTREACH-W1-V2 (2026-05-28): paywall CTA adds an optional
  // email-capture form ABOVE the Stripe upgrade button. Free-tier visitors
  // who aren't ready to pay can opt in to ~1/mo product updates. Form POSTs
  // to /api/signup-email via fetch(); success swaps to ✓ message; failure
  // surfaces an inline error.
  // FUNNEL-FIX-AUTH-UNIFY-W1: when the outer flag is on, the organic sign-in
  // methods (start-free + OAuth + email) render as the ONE shared component.
  const unifiedCard = opts.unifiedSignin
    ? renderSigninComponent({ page: 'welcome', oauthProviders: opts.oauthProviders, newSignupEnabled: opts.newSignupEnabled, src: opts.src })
    : '';

  // GROWTH-AGENT-SIGNIN-OAUTH-W1 CH1 — the setup block below projects from the ONE setup
  // derivation (`client-setup.ts` `setupSnippet`, which reads the docs registry's rows). The
  // Claude Desktop entry is the `command` + `args` (mcp-remote) form: the `url` + `headers` form
  // this page used to show is ignored by Claude Desktop's config file.
  //
  // The TOKEN stays `chan-welcome` and is a PARAMETER precisely so this page and a lifecycle
  // email keep their own channels; collapsing them onto one value would merge two acquisition
  // channels into one bucket and make both unmeasurable.
  const setupBlock = SETUP_SLUGS.map((slug) =>
    `    <p style="color:#c9d1d9;font-size:13px;margin:16px 0 6px">${SETUP_LABELS[slug]}</p>
    <pre>${setupSnippet(slug, { apiKey: apiKey || 'YOUR_API_KEY', trackToken: WELCOME_TRACK_TOKEN, format: 'html' })}</pre>` +
    (slug === 'claude-desktop' ? `
    <p style="color:#8b949e;font-size:12px;margin-top:8px">${SETUP_DESKTOP_NOTE}</p>` : '')).join('\n');
  //
  // C1 (IDENTITY-LIFECYCLE-W3 CH3) is the one line added to the organic CTA below. The free tier
  // is keyless BY DESIGN, so identity has to be worth volunteering, and until now nothing on this
  // page said why. It sits in the paywall CTA rather than inside `renderSigninComponent` because
  // that component is shared with /account and /referral, where "keep your key" would be
  // addressed to somebody who already has one.
  //
  // BOTH of these explanations live HERE and not in HTML comments inside the template: the
  // byte-parity suite caught the first version shipping these paragraphs to every visitor. A note
  // for developers does not belong in bytes served to users.
  //
  // PRICING-PREPAID-FIRST-W1 (T3): the upgrade links lead with the `LEAD_BILLING_INTERVAL` period
  // (`organicUpgradeLinks`). "See Pro / Enterprise →" goes to the PRICING PAGE — `/signup` with no
  // plan renders the plan picker — carrying this page's UTM query. It used to open a Pro monthly
  // checkout session directly, for a visitor who had only asked to compare plans.
  const paywallCta = isOrganicVisit
    ? `<div class="paywall-cta">
         <div class="paywall-headline">Free-tier MCP access — ${freeCallsLabel()} calls per month, up to ${freeDailyCallsLabel()} per day</div>
         <p class="paywall-body">${welcomeUpgradeLine()}</p>
         <p class="paywall-body" style="color:#8b949e">${WELCOME_BENEFIT_LINE}</p>
         ${opts.unifiedSignin ? unifiedCard : `${opts.newSignupEnabled ? `
         <div class="startfree-block" style="margin:10px 0">
           <button type="button" class="paywall-btn" style="background:#238636;width:100%;border:0;cursor:pointer" onclick="avStartFree(this)">⚡ Start free — no card, no email · get a live BTC signal now</button>
           <div id="startfree-result" style="display:none;margin-top:10px;background:#161b22;border:1px solid #30363d;border-radius:8px;padding:12px;font-size:13px"></div>
           ${(opts.oauthProviders && (opts.oauthProviders.github || opts.oauthProviders.google)) ? `<div style="display:flex;gap:8px;margin-top:10px">${opts.oauthProviders.github ? `<a class="paywall-btn" style="flex:1;text-align:center;background:#21262d" href="/auth/github?next=/welcome">Continue with GitHub</a>` : ''}${opts.oauthProviders.google ? `<a class="paywall-btn" style="flex:1;text-align:center;background:#21262d" href="/auth/google?next=/welcome">Continue with Google</a>` : ''}</div>` : ''}
           <div style="text-align:center;color:#8b949e;margin:12px 0;font-size:12px">— or get your key by email —</div>
         </div>
         <script>
         ${ESCAPE_HTML_CLIENT_SRC}
         function avStartFree(btn){btn.disabled=true;btn.textContent='Getting your signal…';
           fetch('/api/start-free',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
             .then(function(r){return r.json();}).then(function(d){
               var el=document.getElementById('startfree-result');el.style.display='block';
               if(!d.ok){el.textContent='Could not start — use email below.';btn.disabled=false;btn.textContent='⚡ Start free — no card, no email';return;}
               window.__avEphemeralKey=d.key;
               var sig=d.signal?('BTC 1h: '+(d.signal.verdict||'—')+(d.signal.confidence!=null?(' · confidence '+d.signal.confidence):'')):'signal warming up';
               el.innerHTML='<div style="color:#56d364;font-weight:600">'+escapeHtml(sig)+'</div><div style="margin-top:8px">Your free API key (100/mo, no card):</div><pre style="user-select:all;background:#0d1117;border:1px solid #30363d;border-radius:6px;padding:8px;overflow:auto;margin:6px 0">'+escapeHtml(d.key)+'</pre><div style="color:#8b949e">Add an email below anytime to keep it + earn referrals.</div>';
               btn.style.display='none';
             }).catch(function(){var el=document.getElementById('startfree-result');el.style.display='block';el.textContent='Network error — use email below.';btn.disabled=false;btn.textContent='⚡ Start free — no card, no email';});
         }
         </script>` : ''}
         <div id="signup-email-block">
           <form id="signup-email-form" class="signup-email-form" novalidate>
             <label for="signup-email-input" class="signup-email-label">Get a free account — your API key + referral link, no card.</label>
             <div class="signup-email-row">
               <input type="email" id="signup-email-input" name="email" placeholder="you@example.com" autocomplete="email" required>
               <button type="submit" class="signup-email-btn">Get my free key</button>
             </div>
             <label class="signup-email-consent">
               <input type="checkbox" id="signup-email-consent" name="optin_consent">
               <span>Also email me product updates (~1/month, optional).</span>
             </label>
             <div id="signup-email-error" class="signup-email-error" aria-live="polite"></div>
           </form>
         </div>`}
         ${organicUpgradeLinks(opts.leadInterval ?? LEAD_BILLING_INTERVAL, `utm_source=welcome_page${utmSource ? `_${utmSource}` : ''}${utmQuery}`)}
         <p class="paywall-fineprint">Or stay on the free tier — your API key is auto-provisioned on every <code>/signup</code> click. <a href="/signup${utmQuery ? `?${utmQuery.slice(1)}` : ''}">Need higher volume? See Pro / Enterprise →</a></p>
       </div>`
    : '';

  const keyDisplay = apiKey
    ? `<div class="key-box"><div class="label">Your API Key</div><code id="api-key">${apiKey}</code><button onclick="navigator.clipboard.writeText(document.getElementById('api-key').textContent);this.textContent='Copied!'">Copy</button></div>`
    : isOrganicVisit
      ? ''
      : opts.keyAlreadyShown
        ? `<div class="key-box"><div class="label">Your API Key</div><p>${KEY_ALREADY_SHOWN_HTML}</p></div>`
        : `<div class="pending"><p>Your API key is being provisioned. This usually takes a few seconds.</p><p>Refresh this page in a moment, or check your email at <strong>${email || 'your registered address'}</strong>.</p></div>`;

  // BOT-W2 / D1-C: post-checkout deep-link to @algovaultofficialbot.
  // The api_key is encoded defensively even though current av_live_* keys are
  // URL-safe — future key shape changes mustn't silently break the link.
  // TG-SIGNIN-W1-R2 CH2 R2.3: a reveal that carries a sign-in token (a checkout from the bot) gets W1 + "Open
  // Telegram" in place of that button: the token signs in the chat that opens it, and the link never carries the
  // key. Every other page with a key keeps the button and gains W3, the paste path (also the arm a failed mint
  // falls back to). The token is encoded as defensively as the key.
  const tgCardHead =
    `<div class="tg-connect"><div class="label">Connect to Telegram bot</div>` +
    `<p>Get regime alerts + trade calls pushed to your Telegram, with your paid quota honored automatically.</p>`;
  const tgConnect = !apiKey
    ? ''
    : opts.tgSigninToken
      ? tgCardHead +
        `<p>${TG_SIGNIN_W1}</p>` +
        `<a href="https://t.me/algovaultofficialbot?start=${encodeURIComponent(opts.tgSigninToken)}" ` +
        `target="_blank" rel="noopener" class="tg-btn">Open Telegram</a></div>`
      : tgCardHead +
        `<p>${TG_SIGNIN_W3}</p>` +
        `<a href="https://t.me/algovaultofficialbot?start=auth_${encodeURIComponent(apiKey)}" ` +
        `target="_blank" rel="noopener" class="tg-btn">📱 Connect @algovaultofficialbot</a></div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Welcome to AlgoVault ${tier ? `(${tier})` : ''}</title>
${renderAnalyticsRegion()}
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  /* Sticky-footer shape (DESIGN-WELCOME-LAYOUT-AND-FOOTER-FLOW-W1). A centering flex ROW here
     makes the brand footer a flex ITEM beside the card. Fix the container, never the footer.
     Enforced by scripts/check-footer-body-flow.mjs, whose docblock carries the full rationale. */
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #0f1117; color: #e1e4e8; display: flex; flex-direction: column; min-height: 100vh; }
  .page-main { flex: 1; display: flex; justify-content: center; align-items: center; width: 100%; padding: 24px; }
  .container { max-width: 560px; width: 100%; text-align: center; }
  h1 { font-size: 28px; margin-bottom: 8px; }
  .subtitle { color: #8b949e; margin-bottom: 32px; font-size: 14px; }
  .key-box { background: #161b22; border: 1px solid #30363d; border-radius: 12px; padding: 24px; margin: 32px 0; text-align: left; }
  .key-box .label { color: #8b949e; font-size: 12px; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 12px; }
  .key-box code { display: block; background: #0d1117; border: 1px solid #21262d; border-radius: 6px; padding: 12px 16px; font-size: 16px; color: #3fb950; word-break: break-all; margin-bottom: 12px; }
  .key-box button { background: #238636; color: #fff; border: none; padding: 8px 20px; border-radius: 6px; cursor: pointer; font-size: 14px; }
  .key-box button:hover { background: #2ea043; }
  .pending { background: #161b22; border: 1px solid #30363d; border-radius: 12px; padding: 24px; margin: 32px 0; color: #d29922; }
  .tg-connect { background: #161b22; border: 1px solid #30363d; border-radius: 12px; padding: 24px; margin: 32px 0; text-align: left; }
  .tg-connect .label { color: #8b949e; font-size: 12px; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 12px; }
  .tg-connect p { color: #c9d1d9; font-size: 13px; margin-bottom: 12px; }
  .tg-connect .tg-btn { display: inline-block; background: #229ed9; color: #fff; text-decoration: none; padding: 10px 20px; border-radius: 6px; font-size: 14px; font-weight: 500; }
  .tg-connect .tg-btn:hover { background: #1c8ec0; }
  .claude-connect { background: #161b22; border: 1px solid #30363d; border-radius: 12px; padding: 24px; margin: 32px 0; text-align: left; }
  .claude-connect h2 { color: #8b949e; font-size: 12px; font-weight: 400; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 12px; }
  .claude-connect p { color: #c9d1d9; font-size: 13px; margin-bottom: 8px; }
  .claude-connect code { color: #3fb950; word-break: break-all; }
  .usage { margin-top: 32px; text-align: left; }
  .usage h2 { font-size: 16px; color: #8b949e; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 16px; }
  .usage pre { background: #161b22; border: 1px solid #30363d; border-radius: 8px; padding: 24px; font-size: 13px; overflow-x: auto; color: #c9d1d9; }
  /* R2 vertical rhythm: values below (16/24/32) already occur in this file — the page's own
     4px rhythm was re-used because Design.md defines no spacing scale. See status.md. */
  .paywall-cta { background: #161b22; border: 1px solid #3fb950; border-radius: 12px; padding: 32px; margin: 32px 0; text-align: left; }
  .paywall-headline { color: #3fb950; font-size: 14px; text-transform: uppercase; letter-spacing: 1px; font-weight: 600; margin-bottom: 12px; }
  .paywall-body { color: #c9d1d9; font-size: 14px; line-height: 1.5; margin-bottom: 24px; }
  .paywall-btn { display: inline-block; background: #238636; color: #fff; text-decoration: none; padding: 12px 24px; border-radius: 6px; font-size: 15px; font-weight: 600; margin-bottom: 12px; }
  .paywall-btn:hover { background: #2ea043; }
  /* Separates the two primary CTAs so they read as sequential steps, not a doubled choice.
     Scoped class: the in-panel OAuth buttons also carry .paywall-btn and must not shift. */
  .paywall-upgrade { margin-top: 24px; }
  .paywall-fineprint { color: #8b949e; font-size: 12px; margin-top: 16px; }
  .paywall-fineprint a { color: #58a6ff; text-decoration: none; }
  /* POWER-USER-OUTREACH-W1-V2 signup-email form */
  .signup-email-form { background: #0d1117; border: 1px solid #21262d; border-radius: 8px; padding: 16px; margin: 0 0 24px; }
  .signup-email-label { display: block; color: #8b949e; font-size: 12px; margin-bottom: 8px; }
  .signup-email-row { display: flex; gap: 8px; margin-bottom: 12px; }
  .signup-email-row input[type="email"] { flex: 1; background: #161b22; border: 1px solid #30363d; color: #c9d1d9; border-radius: 6px; padding: 8px 12px; font-size: 14px; }
  .signup-email-row input[type="email"]:focus { outline: none; border-color: #3fb950; }
  .signup-email-btn { background: #1f6feb; color: #fff; border: none; padding: 8px 16px; border-radius: 6px; cursor: pointer; font-size: 13px; font-weight: 500; }
  .signup-email-btn:hover { background: #388bfd; }
  .signup-email-btn:disabled { background: #21262d; color: #6e7681; cursor: not-allowed; }
  .signup-email-consent { display: flex; align-items: center; gap: 6px; color: #8b949e; font-size: 12px; cursor: pointer; }
  .signup-email-consent input { margin: 0; }
  .signup-email-error { color: #f85149; font-size: 12px; margin-top: 6px; min-height: 16px; }
  .signup-email-success { color: #3fb950; font-size: 13px; padding: 12px 0; }
</style>
</head>
<body>
<main class="page-main">
<div class="container">
  <h1>Welcome to AlgoVault! &#x1f389;</h1>
  <div class="subtitle">${tier ? escapeHtml(tier.charAt(0).toUpperCase() + tier.slice(1)) + ' plan activated' : isOrganicVisit ? WELCOME_SUBTITLE : opts.keyAlreadyShown ? '' : 'Setting up your account...'}</div>
  ${paywallCta}
  ${keyDisplay}
  ${tgConnect}
  <div class="claude-connect">
    <h2>${CLAUDE_CONNECT_HEADING}</h2>
${claudeConnectLines().map((l) => `    <p>${l}</p>`).join('\n')}
  </div>
  <div class="claude-connect">
    <h2>${CHATGPT_CONNECT_HEADING}</h2>
${CHATGPT_CONNECT_LINES.map((l) => `    <p>${l}</p>`).join('\n')}
  </div>
  <div class="usage">
    <h2>${SETUP_HEADING}</h2>
${setupBlock}
    <p style="color:#8b949e;font-size:12px;margin-top:8px">Other clients: <a href="${SETUP_OTHER_CLIENTS_URL}" style="color:#58a6ff">${SETUP_OTHER_CLIENTS_URL}</a></p>
    <p style="color:#8b949e;font-size:12px;margin-top:8px">Prefer raw HTTP/curl? One POST returns a verdict, no handshake needed. See the <a href="https://algovault.com/docs.html#testing-with-curl" style="color:#58a6ff">curl guide</a> in our docs. Supported exchanges: BINANCE (default), HL, BYBIT, OKX, BITGET. Need to find your key later? Visit <a href="/account" style="color:#58a6ff">/account</a>.</p>
  </div>
</div>
</main>
<script>
  ${ESCAPE_HTML_CLIENT_SRC}
  // POWER-USER-OUTREACH-W1-V2 signup-email form handler. Inline so no extra
  // network request; small payload; no framework dependency.
  (function () {
    var form = document.getElementById('signup-email-form');
    if (!form) return;
    var block = document.getElementById('signup-email-block');
    var emailEl = document.getElementById('signup-email-input');
    var consentEl = document.getElementById('signup-email-consent');
    var errEl = document.getElementById('signup-email-error');
    var btn = form.querySelector('button[type="submit"]');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      errEl.textContent = '';
      var email = (emailEl.value || '').trim();
      if (!email || email.length > 254 || email.indexOf('@') < 1 || email.lastIndexOf('.') < email.indexOf('@')) {
        errEl.textContent = 'Please enter a valid email.';
        return;
      }
      btn.disabled = true;
      btn.textContent = 'Creating…';
      fetch('/api/signup-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email, source: 'welcome-paywall', optin_consent: consentEl.checked, ephemeral_key: window.__avEphemeralKey || undefined })
      })
        .then(function (r) { return r.json().catch(function () { return { ok: false, error: 'parse_error' }; }); })
        .then(function (data) {
          if (data && data.ok === true) {
            block.innerHTML = '<p class="signup-email-success">✓ Your free account is ready — we emailed your API key + referral link to ' + escapeHtml(email) + '.</p>';
          } else {
            var code = (data && data.error) || 'send_failed';
            var msg = code === 'invalid_email' ? 'Please enter a valid email.'
                    : code === 'disposable_email' ? 'Please use a non-disposable email address.'
                    : code === 'no_mx' ? 'That email domain cannot receive mail — please check it.'
                    : 'Could not create your account. Try again or email admin@algovault.com.';
            errEl.textContent = msg;
            btn.disabled = false;
            btn.textContent = 'Get my free key';
          }
        })
        .catch(function () {
          errEl.textContent = 'Network error. Try again.';
          btn.disabled = false;
          btn.textContent = 'Get my free key';
        });
    });
  })();
</script>
${renderBrandFooter('desktop')}
</body>
</html>`;
}

/**
 * OPS-AUDIT-REMEDIATION-HIGH-W2-R2 CH2 (SECR-03): the page for one judged view (`revealKeyOnce`). A reveal and
 * a pending key render the existing arms byte for byte; EVERY refusal renders the one already-shown arm, so
 * the page is no oracle for which check failed.
 * TG-SIGNIN-W1-R2 CH2 R2.3: the sign-in token comes from the reveal arm alone — a token in `opts` is dropped on
 * every arm, so the pending and refused arms can never show one.
 */
export function getWelcomeRevealHtml(reveal: KeyRevealOutcome, opts: WelcomePageOptions = {}): string {
  if (reveal.kind === 'reveal') {
    return getWelcomePageHtml(reveal.apiKey, reveal.tier, reveal.email, { ...opts, tgSigninToken: reveal.signinToken ?? null });
  }
  if (reveal.kind === 'pending') return getWelcomePageHtml(null, reveal.tier, reveal.email, { ...opts, tgSigninToken: null });
  return getWelcomePageHtml(null, null, null, { ...opts, keyAlreadyShown: true, tgSigninToken: null });
}
