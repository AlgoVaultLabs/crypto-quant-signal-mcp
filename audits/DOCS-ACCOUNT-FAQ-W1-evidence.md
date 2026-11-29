# DOCS-ACCOUNT-FAQ-W1 — evidence

Wave: DOCS-ACCOUNT-FAQ-W1 · arc ARC-DOCS-ACCOUNT-FAQ · base `origin/main` 45a2325f · probed 2026-11-29 (UTC).

## Step 0 — truth table (one row per `ACCOUNT_FAQ` entry)

Probe kinds: **code** = read at 45a2325f (file + symbol); **live** = curl of the public surface on 2026-11-29;
**stripe** = GET-only read through the deployed app's own client (`getStripeClient()` in the running
container, script piped on stdin, nothing written, no key read or printed); **db** = read-only aggregate
SELECT on the production database (no rows, no identities). Where a 🔍 row could not be read, it is
UNRESOLVED and its answer ships the narrower true statement, flagged for the copy gate.

| Q | claim | reality (file + function, or read) | source | status |
|---|---|---|---|---|
| Q1 | No account needed: keyless allowance; free account allowance; x402 needs no signup | `effectiveKeylessMonthlyCalls` → `FREE_KEYLESS_MONTHLY_CALLS_RULED` when `STEPUP_MODE=live` (container env reads `live`); `allowanceFor()` in license.ts gives anonymous callers that allowance; email-bound keys get `FREE_MONTHLY_CALLS`/`FREE_DAILY_CALLS`; live `/api/plans/public` `free.keyless.monthly_calls` = the ruled value | code plans.ts + license.ts; live | RESOLVED |
| Q2 | "Get started free" gives an instant key with no card, no email | live /account shows the button; `mintEphemeralKey` inserts `email = NULL`; `resolveFromApiKeyAsync` stamps an email-less key `anonymous` → keyless allowance, not the free plan | live; code free-keys-store.ts + license.ts | RESOLVED |
| Q3 | Sign in with Google, GitHub, email, or paste key | live /account: "Continue with Google / GitHub / email" + paste-key tabs | live | RESOLVED |
| Q4 | Key on the account page; paid keys also on Welcome page + emailed | `resolveSigninIdentity` returns the paid key (PAID) or the free key (FREE) for the signed-in email; `/api/signup-email` emails a paid key, returns + emails a free key; `handleSubscriptionCreated` → `sendWelcomeEmail`; `/welcome` reveals the paid key | code signin-identity.ts, index.ts, stripe.ts | RESOLVED |
| Q5 | Lost key → recover by email (D3) | `/account/recover-key` → `getCustomerByEmail` → **subscribers only** (ENTITLED or DUNNING); a free key comes back by signing in again (`mintFreeKeyOutcome` is idempotent on email); an instant key has `email = NULL`, so nothing can recover it | code account-handlers.ts, stripe.ts, free-keys-store.ts | RESOLVED |
| Q6 | Bearer key → Connect Your MCP Client | docs `#connect-mcp` section; endpoint `https://api.algovault.com/mcp` | code docs-outline.ts; live /docs | RESOLVED |
| Q7 | Subscribed but on Free limits | a well-formed key that does not resolve is REFUSED (`unresolvedOutcome` → UNKNOWN, `decideRefusal`, `AUTH_STRICT_UNKNOWN` unset = on), so "on Free limits" means the caller still sends the free key or no key; the paid key is `av_live_` | code license.ts, credential-refusal.ts | RESOLVED (research-0 draft corrected) |
| Q8 | No self-serve rotation | `git grep -i "rotate\|regenerat"` over src/: no key-rotation path | code | RESOLVED (support routing is a copy-gate item) |
| Q9 | One key for many agents; more than one key | tracker keyed by the key (`deriveTrackerKey`) → shared quota; `free_keys.email` UNIQUE (one free key per email); one key per Stripe customer (`metadata.api_key`); Terms §4 "responsible for all charges incurred under your API key" | code license.ts, free-keys-store.ts, stripe.ts; live /terms | RESOLVED |
| Q10 | Plan ladder, monthly or 6-month | `PLANS`, `FREE_MONTHLY_CALLS`, `FREE_DAILY_CALLS`, `planPriceLabel`, `planPrepayPriceLabel(·, PREPAY_6MONTH_MONTHS)`; Enterprise refuses a price (`planPublishesSelfServePrice`) | code plans.ts | RESOLVED |
| Q11 | Plans differ by quota + 2 exceptions (D2) | no tool branches on tier except `getFundingArbLimit` (license.ts, `FREE_FUNDING_LIMIT`) and the chat limiter (`ChatRateLimit` defaults, chat-rate-limit.ts) | code | RESOLVED |
| Q12 | No Pro trial | `createCheckoutSession` passes no `trial_period_days` / `subscription_data.trial_*` | code stripe.ts | RESOLVED |
| Q13 | Monthly or 6-month; no annual | `INTERVAL_MONTHS` = month + 6month only; savings `planPrepaySavingsPct` | code plans.ts | RESOLVED |
| Q14 | Pro 6-month renewals keep the price | `proPromoLine()` + `PRO_PROMO` (renewal bills the pinned Price, verified read-only 2026-08-10 per plans.ts) | code plans.ts | RESOLVED |
| Q15 | HOLD → neutral flat-billing sentence (D4) | `flat_billing` in ops/pricing-tokens.json; every tool charges a served verdict regardless of value (R-A) | code emit-pricing-tokens.mjs, get-trade-call.ts | RESOLVED |
| Q16 | Enterprise = custom volume, contact us | `enterprise` token "Custom volume — contact us"; contact page `https://algovault.com/contact` | code emit-pricing-tokens.mjs, footer-content.ts | RESOLVED |
| Q17 | Pay per call with x402, USDC on Base, from the lowest tool price | `FEATURE_REGISTRY[].x402.basePriceUsd` (minimum over public tools); keyless allowance precedes payment (`TIER_CLAIMS` x402-free-then-paid) | code feature-registry.ts, plans.ts | RESOLVED |
| Q18 | Per call; scans 1 per returned result, min 1 | `trackCall(license)` = 1 on single-answer tools; `scan_trade_calls` / `scan_market_regimes` charge `max(1, returned)`; `get_support_resistance_zones` charges one per served timeframe; `search_knowledge` quota unit `rate-limited` → billing axis `never`; chat has its own limiter | code src/tools/*, call-class.ts, feature-registry.ts | RESOLVED |
| Q19 | Daily 00:00 UTC; monthly rolling window | `utcDayResetAtMs`; `monthResetAtMs` = `periodStart + MONTH_MS` (window starts at the first call of the window); chat resets at the next UTC month boundary (`nextMonthBoundary`); Usage page renders both reset times | code license.ts, utc-day.ts, chat-rate-limit.ts, lifecycle/account-usage.ts | RESOLVED |
| Q20 | Refused at the wall with reset time + pay-per-call; no overage | Free: `checkQuota` refuses (`tierIsWalled`) with `resets_at` + `suggested_x402`; **paid tiers are not hard-walled** (`PAID_TIERS_ARE_HARD_WALLED = false`); no overage billing path in src | code license.ts | RESOLVED (paid posture is a copy-gate item) |
| Q21 | Usage tab on the account page | live /account "Usage" tab; `accountUsageHandler` → `renderUsagePage` (+ 80%/cap email preference); `_algovault.quota` on responses | live; code account-handlers.ts | RESOLVED |
| Q22 | Refused / failed calls | pipeline refusals (admission, quota wall, unknown key) charge nothing; `get_market_regime` and `scan_funding_arb` call `trackCall` BEFORE fetching, so an upstream failure after that point is still counted; other tools charge after the answer exists | code tool-call-pipeline.ts, src/tools/* | RESOLVED |
| Q23 | /signup → Stripe Checkout → key on Welcome + email | `createCheckoutSession` (success → `/welcome`), `handleSubscriptionCreated` mints the `av_live_` key + `sendWelcomeEmail` | code stripe.ts | RESOLVED |
| Q24 | Card, Apple Pay, Link | `paymentMethodConfigurations.list` → StripePermissionError (the app's key cannot read it); checkout passes no `payment_method_types` (dynamic methods) | stripe; code stripe.ts | UNRESOLVED — answer names Stripe Checkout only |
| Q25 | No crypto for subscriptions; crypto = x402 | checkout is Stripe-only; x402 is per-call | code stripe.ts, feature-registry.ts | RESOLVED |
| Q26 | USD; tax not confirmed | checkout passes no `automatic_tax` / `tax_rates`; every recorded checkout (`subscriber_profiles`) has currency `usd` and amount = list price; `tax.settings` + `prices.retrieve` → StripePermissionError | code stripe.ts; db; stripe | RESOLVED (tax wording is a copy-gate item) |
| Q27 | Invoices in the Billing Portal | default portal config: `invoice_history.enabled = true` | stripe | RESOLVED |
| Q28 | Account page → paste key → Billing Portal | `accountPortalHandler` → `createBillingPortalSession`; portal `subscription_update.enabled = true` (price) | code account-handlers.ts; stripe | RESOLVED |
| Q29 | Proration = portal config | `subscription_update.proration_behavior = always_invoice`, no schedule-at-period-end conditions → change applies now, difference invoiced now | stripe | RESOLVED |
| Q30 | Cancel in portal; timing = config | `subscription_cancel.enabled = true`, `mode = at_period_end`, `proration_behavior = none` | stripe | RESOLVED |
| Q31 | Key after cancel | `customer.subscription.deleted` → cache invalidated; `classifyCustomerSubscriptions` → NOT_ENTITLED → key resolves UNKNOWN → refused; a new checkout mints a new customer + key (`handleSubscriptionCreated`) | code stripe.ts, license.ts | RESOLVED |
| Q32 | Update card in portal | `payment_method_update.enabled = true` | stripe | RESOLVED |
| Q33 | Payment failed → retries → Free → restored | `past_due` = DUNNING, which "grants nothing" on the API path (`project()` valid only for ENTITLED) → key refused until paid; Stripe retries (collection leg reads scheduled retries); paying returns `active` | code stripe.ts, license.ts | RESOLVED (research-0 "Free after retries" corrected: the key is refused, not downgraded) |
| Q34 | No self-serve email change | portal `customer_update.allowed_updates` includes `email` (subscribers); free accounts: no path in src | stripe; code | RESOLVED |
| Q35 | Refunds per Terms §4 (D1) | live /terms §4 "Except where required by law, fees are non-refundable." | live | RESOLVED |
| Q36 | Double charge → support | `support@algovault.com` (`CONTACT_FALLBACK_EMAIL`) | code contact-page.ts | RESOLVED |
| Q37 | Commission % × months; referee bonus | `REFERRAL_TERMS` via `commissionPct`, `commissionMonthsLabel`, `bonusCallsLabel`; live /referral-terms | code referral-constants.ts; live | RESOLVED |
| Q38 | Anyone can earn | referrals tab accepts `av_free_` and `av_live_` keys (`accountReferralsHandler`) | code account-handlers.ts; live | RESOLVED |
| Q39 | Invoice credit, else USDC on Base from the minimum, by the 10th | `usdcMinPayoutLabel`, `payoutScheduleLabel`; live /referral-terms payout section | code referral-constants.ts; live | RESOLVED |
| Q40 | Refund clawback | live /referral-terms "Refund clawback": refunded payment → commission reversed from invoice credit or pending USDC; commission accrues on paid invoices only | live | RESOLVED |
| Q41 | Bot free; alert allowance | `FREE_TELEGRAM_MONTHLY_ALERTS`; bot link `channelHref` (telegram) | code plans.ts, channel-registry.ts | RESOLVED |
| Q42 | `/signin` with the API key | algovault-bot origin/main `handlers.py` registers `BotCommand("signin", …)` (TG-SIGNIN-W1) | code (bot repo, read-only) | RESOLVED |
| Q43 | Bot meters delivered alerts | algovault-bot `docs/METERING-DIVERGENCE.md`: billable unit = a delivered alert; a HOLD sends nothing | code (bot repo, read-only) | RESOLVED |
| Q44 | Account data stored (after D5) | `free_keys.email` (sign-in), Stripe customer + `subscriber_profiles` (subscribe); privacy page request-log list | code free-keys-store.ts, subscriber-attribution.ts; live /privacy | RESOLVED |
| Q45 | Delete by email request | live /privacy "Your Rights": email support@algovault.com | live | RESOLVED |
| Q46 | Contact support | `support@algovault.com`; contact page | code contact-page.ts, footer-content.ts | RESOLVED |

## Corrections to research-0 §3 found by Step 0

1. **Unrecognised key → refused, not Free.** `AUTH_STRICT_UNKNOWN` defaults on and is unset in the container, so a
   well-formed key that does not resolve is refused ("That API key was not recognised."). Q7 now answers "you are
   still sending the free key or no key", and Q31 / Q33 say the paid key stops working.
2. **Failed payment → the paid key stops working while `past_due`**, it is not served Free. The bot keeps its own
   collection-aware predicate; the API path grants nothing to DUNNING.
3. **Paid tiers are not hard-walled** (`PAID_TIERS_ARE_HARD_WALLED = false`). Q20 states the Free wall and "no
   overage" only; whether to say paid plans keep serving past the cap is Mr.1's call (copy gate).
4. **Recover lost key is subscribers-only.** Free keys come back by signing in again with the same identity.
5. **An instant key is reaped after a week idle** (`expireIdleEphemeralKeys`, default 7 days). Not stated in any
   answer (no ruling covers it); raised at the copy gate.
6. **Stripe reads limited by the app's own key**: portal configuration readable; payment-method configuration,
   tax settings and Price objects are not (StripePermissionError). Per the lead ruling, Q24 is UNRESOLVED.
7. `get_support_resistance_zones` charges one call per served timeframe; `get_market_regime` and
   `scan_funding_arb` charge before fetching (Q18, Q22).

## CH1 — build evidence

**Spec corrections (inline, ≤ 2):**

1. **AC 1.5 needs three tokens the taxonomy did not list.** The pricing table also states the Free price, the
   timeframe count and the Free funding-arb cap, which are not plan-ladder values. `emit-pricing-tokens.mjs` now
   projects `free_price` (Free has no price field; `$0` is definitional), `timeframe_count` (`TIMEFRAME_COUNT`,
   capabilities.ts) and `free_funding_arb_results` (`FREE_FUNDING_LIMIT`, license.ts). The taxonomy's
   "keyless, Telegram alerts" tokens were not added: no partial states them, and the answers project both from
   plans.ts directly.
2. **One reader of `ops/pricing-tokens.json`.** `build_docs.mjs` resolves `{{PRICING.<key>}}` through
   `loadPricingTokens()` in `dist/lib/account-faq.js` (the reader the answers use) instead of its own path, so
   the partials and the answers cannot read two files, and the lone-run sandbox test
   (`tests/build-docs-foreign-markers.test.ts`, which symlinks `dist/` only) stays whole.

Two pricing-partial lines stay literal on purpose: the Pro promo sentence and the flat-billing sentence sit
outside the table (AC 1.5 covers the table), and `tests/unit/plan-cards.test.ts` pins the partial to carry
`proPromoLine()` verbatim — that test is the drift guard for those bytes.

**Repo-wide enumeration tests this wave owes a row (R0):**

| Test | Row | Writes |
|---|---|---|
| `tests/unit/colour-literal-ratchet.test.ts` (every corpus file has a baseline row) | `ops/colour-literal-baseline.json` += `docs-src/partials/account-billing.html: 0` | yes (new file row) |
| `tests/unit/dark-artifact-gate.test.ts` + pre-push `check-new-dark-exports.mjs` | `ops/dark-exports-config.json` symbol_exemptions += `renderAccountFaqSurfaces` (build path only) | asked (/q) |
| `tests/docs-outline.test.ts` (top-level IA) | += `account-billing` between `pricing` and `faq` | asked (/q) |

**Red proofs (each reverted, then green again):**

| Proof | Change | Result | After revert |
|---|---|---|---|
| Planted literal (AC 1.3) | Q41 `${s.free.telegramAlerts}` → `100` in account-faq.ts | 2 failed: mutation `free.telegramAlerts → Q41` ("no answer moved"); scanner `line 555: 100` | 49/49 pass |
| `build_docs --check` hand edit (AC 1.4) | docs.html "includes 100 alerts" → "150" | exit 1, `docs.html DRIFT vs generated` | exit 0 |
| `build_docs --check` duplicate answer | docs.html `data-account-faq="Q41"` → `"Q40"` | exit 1, duplicate data-account-faq + DRIFT | exit 0 |

**Pricing table byte-identical (AC 1.5):** the `<section id="pricing">` block up to the signup-flow marker,
BASE `45a2325f` vs this branch: 4,184 bytes each, sha256 prefix `c7bd733707d577c9` both.

**CH1 gate (2026-11-29, after the /a rulings Q1 → A, Q2 → A):** every leg `ok` up to the full suite. `npm test`:
807 files passed · 6 skipped · 14,623 tests passed · 39 skipped · **0 failed**, exit 1 from 5 unhandled
`[vitest-worker]: Timeout calling "onTaskUpdate"` errors. These are reporter RPC timeouts under load, not assertions
(the same class is measured on untouched main in earlier ledger entries). Per the lead ruling they are recorded here
as worker noise, and the leg counts as green. CH1_GREEN.

## CH2 — build evidence

- **FAQPage JSON-LD:** `docs-src/template.html` carries a `data-algovault-jsonld="FAQPage"` block right after
  TechArticle, with body placeholder `__ACCOUNT_FAQ_JSONLD__`. `build_docs.mjs` fills it from the answers'
  plain-text render, with `<` `>` `&` escaped as JSON unicode. `build_docs --check` reads the block back from the page:
  exactly one, it parses, one Question per answer, and each text equals that answer's plain-text render.
  Not a managed `generate_jsonld.mjs` name, so that script leaves it alone.
- **llms-full.txt:** markers `BUILD:LLMS_FULL_ACCOUNT_FAQ` sit between the FAQ section's closing rule and
  `## License`. `build_llms_tools.mjs` fills the region; its heading is inside the region, so no hand-kept line moved.
  `build_landing --check` covers it.
- **privacy.html (D5):** two lines only, the "What We Do NOT Collect" email line and "Last updated" (set to the
  planned land date and re-checked at land).

| Red proof (reverted) | Result | After revert |
|---|---|---|
| llms-full.txt Q41 answer "100" → "150" inside the region | `build_llms_tools --check` exit 1 (DRIFT); `build_landing --check` exit 1 | exit 0 |
| docs.html FAQPage `"How do I sign in?"` → `"How do I log in?"` | `build_docs --check` exit 1: Question 3 (Q3) is not that answer's render + DRIFT | exit 0 |

**CH2 pre-land gate:** every leg ok, CH2_PRELAND_GREEN. `prepublishOnly` exit 0. Note for the copy gate: the hand-kept
llms-full.txt FAQ line "Do I need keys to use the free tier? No … (200 calls/month, up to 100/day)" predates the
keyless allowance and now sits beside the generated Q1. It is outside this wave's Writes ("hand-kept lines"), so it is untouched.

## Copy gate 2026-11-29 — approved edits (a)–(d)

| Edit | Change | Source of truth |
|---|---|---|
| (a) Q5 | adds "…and it is deleted after {N} days without use" | `EPHEMERAL_KEY_IDLE_DAYS` (free-keys-store.ts, newly exported; reaper default, value unchanged), source field `free.instantKeyIdleDays` (parity + mutation + typed-number scan) |
| (b) Q21 | "Each response from a tool that uses your quota carries your remaining quota in `_algovault.quota`." | review finding 1 (knowledge search is unmetered, so not every response carries it) |
| (c) Q22 | "…or for a parameter the schema rejects is not charged." | review finding 2 |
| (d) llms-full.txt | the hand-kept answer to "Do I need keys to use the free tier?" becomes `BUILD:LLMS_FULL_FAQ_FREE_TIER` = `A: <Q1 plain text>` (build_llms_tools.mjs) | Q1 |

Correction: ruling (a) said N comes from "the reaper's constant", but there was no constant, only the default
parameter `idleDays = 7`. Lead ruling 18:17 added the export.
Red proof (d): a hand edit inside `BUILD:LLMS_FULL_FAQ_FREE_TIER` made `build_llms_tools --check` and
`build_landing --check` exit 1; after reverting, both exit 0.

**Gates after (a)–(d):** CH1 gate every leg ok. `npm test`: 807 files passed · 14,630 tests passed · 39 skipped ·
**0 failed**, exit 1 from 5 `Timeout calling "onTaskUpdate"` worker errors (worker noise per the ruling) → CH1_GREEN.
CH2 pre-land gate → CH2_PRELAND_GREEN. `prepublishOnly` exit 0. Privacy "Last updated November 29, 2026"
re-checked against `date -u` (2026-11-29T10:24Z).

## Mr.1 2026-11-29T18:47 — llms-full.txt "How is a scan billed?" answer

The hand-kept answer said "against your 200/mo free quota … After 200, pay per call via x402 — no signup, no API key",
which implies 200 keyless calls; the keyless allowance is 20. It is now `BUILD:LLMS_FULL_FAQ_SCAN_BILLING`, filled by
`renderScanBillingAnswer(plans)` in build_llms_tools.mjs. The billing rules are kept word for word; the three
allowances project from plans.ts (`freeCallsLabel`, `freeDailyCallsLabel`, `freeKeylessCallsLabel`). The Q: line is
unchanged. Red proof: a hand edit inside the region (keyless "20" → "200") made `build_llms_tools --check` and
`build_landing --check` exit 1; after reverting, both exit 0.

Not edited (outside the grant), and conflicting with the source: llms-full.txt:183, in "## Payments — x402", reads
"- 200 free calls/month first (across all tools, up to 100/day); then pay per call." That implies a keyless x402
caller gets the signed-in allowance first (keyless = 20).

**Gates after the scan-billing edit:** CH1 gate every leg ok up to the full suite. `npm test`: 806 files passed · 1 failed ·
14,629 tests passed · 3 failed · 39 skipped, plus 4 `Timeout calling "onTaskUpdate"` worker errors. All 3 failures are
`tests/unit/alert-copy-claims.test.ts`, each "Test timed out in 5000ms". That file reads the alert registry, not this
diff (`git diff --name-only HEAD` = evidence, llms-full.txt, build_llms_tools.mjs, account-faq.test.ts). Per the
ruling it was rerun alone once: **33/33 pass**. Load-only failure recorded here; the suite was not retried. CH2 pre-land
gate → CH2_PRELAND_GREEN.
