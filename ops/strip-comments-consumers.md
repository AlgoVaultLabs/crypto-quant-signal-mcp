# Comment-stripper consumer registry

**Owner**: `scripts/lib/strip-comments.mjs` (OPS-SYSTEM-MAP-GATE-COMMENT-STRIP-W1)
**Migration follow-up**: `OPS-STRIPCOMMENTS-CONSUMER-MIGRATION-W{NEXT}` — **not this wave.**

## Why this file exists

Detection is strictly weaker than enumeration. "A mention in a comment is not an occurrence" is a
law this repo codified and then re-learned repeatedly, because there was nothing to import — so
every gate author wrote their own stripper and some skipped it entirely. The gate that most needed
one (`scripts/check_system_map.sh`, installed into the **shared** `pre-commit` hook) had none, and
blocked `PAY-RAIL-DASHBOARD-W1` on the comment *"rides the existing 30s load() loop — adds NO
setInterval"*.

Without this registry the next author writes an eighteenth. With it, there is one obvious thing to
import and a list of what still needs migrating.

## Correction to the dispatching count

The wave spec stated **12** implementations in `scripts/` and **8** test-local copies. Measured
2026-08-12 at `origin/main`: **16 files / 17 functions** in `scripts/`, and **9** test-local. The
spec's raw grep over `strip*` names was noisy in both directions — it swept in `stripTags`,
`stripAnsi`, `stripHtml`, `stripTLDRSection` and even `stripeGet` (a Stripe API helper), while
missing four genuine `stripComments` implementations. The registry below is the measured set.

## The four shapes, and why a caller cannot currently tell which it got

| Shape | Behaviour | Consequence for a caller |
|---|---|---|
| `language-aware` | dispatches on file extension | safe across a mixed corpus |
| `whole-line` | blanks or drops a line that *starts* with a comment | misses trailing `code // comment` |
| `character-walker` | scans char by char, string-literal aware | most accurate, most code |
| `regex` | one or more `String.replace` passes | collapses lines ⇒ **loses line offsets** |

The shared module declares **language-aware + offset-preserving** in its docblock precisely because
these disagree, and a gate that reports line numbers cannot use an offset-losing stripper.

## `scripts/` — 16 files, 16 functions

| # | Location | Shape |
|---|---|---|
| 1 | `scripts/check-adapter-numeric-guard.mjs:59` | regex |
| 2 | `scripts/check-alert-recommended-wave.mjs:53` | regex (drops lines — loses offsets) |
| 3 | `scripts/check-canaries-wired.mjs:69` | **language-aware** (a reuse target; its docblock records the YAML/glob bug) |
| 4 | `scripts/check-claim-coverage.mjs:62` | regex (offset-preserving) |
| 5 | `scripts/check-delivery-assertion.mjs:44` | character-walker |
| 6 | `scripts/check-entrypoint-guards.mjs:81` | regex |
| 7 | `scripts/check-hold-billing-claims.mjs:116` | regex |
| 8 | `scripts/check-iphash-keyed.mjs:35` | regex |
| 9 | `scripts/check-jq-truthiness.mjs:58` | whole-line, **offset-preserving** (the other reuse target) |
| 10 | `scripts/check-live-numeric-claims.mjs:126` | regex (HTML flavour) |
| 11 | `scripts/check-mcp-client-copy.mjs:85` | language-aware (`stripCodeCommentsOnly`; row 12, a second one that also dropped markdown blockquotes, went with the check that used it in LANDING-CLIENT-SETUP-ROUTES-W1) |
| 13 | `scripts/check-new-dark-exports.mjs:51` | regex |
| 14 | `scripts/check-paid-route-validation.mjs:44` | character-walker |
| 15 | `scripts/check-secret-log-redaction.mjs:59` | character-walker |
| 16 | `scripts/check-token-resolution.mjs:112` | regex (arrow const) |
| 17 | `scripts/check-webhook-idempotency.mjs:60` | character-walker — also ships `strippingLostCaseLabels()` at `:94`, the anti-blind-spot guard the shared module ports |

`scripts/check-secret-log-redaction.mjs:57` and `scripts/check-webhook-idempotency.mjs:58` already
name `OPS-SHARED-STRIPCOMMENTS-EXTRACTION` in comments — proposed, never shipped, until now.

## `tests/` — 8 test-local copies

`tests/plans.test.ts` · `tests/unit/capped-collection-guard.test.ts` ·
`tests/unit/design_w11_consistency.test.mjs` · `tests/unit/geo-rates.test.ts` ·
`tests/unit/no-free-hold-promise.test.ts` · `tests/unit/payment-rail-topology.test.ts` ·
`tests/unit/referral-existence-guard.test.ts` · `tests/unit/served-region-check.test.ts`

_(Was 9: `tests/unit/tool-license-wiring.test.ts` retired 2026-10-16 by ARCH-MCP-CALL-PIPELINE-W1 CH3 — its property, every dispatch forwards the caller license, is now proven behaviourally by `tests/unit/tool-call-parity.test.ts`; see that wave's audit §CH3 R4.)_

## Shell-side — a correction worth keeping

The dispatching spec asserted *"no shell-side stripper exists anywhere"*. **That is false.** Shell
comment stripping exists in the exact form CLAUDE.md prescribes — `grep -vE '^[[:space:]]*#'` — at
`scripts/check_test_baseline.sh:890`, `ops/scripts/host-deploy.sh:61`,
`ops/cron/checkout-parity.sh:60,68,74` and `ops/cron/bot-deploy-parity.sh:49`.

The prohibition on a bash-native stripper **stands anyway, on better grounds**: that form is
`#`-only, whole-line, and diff-unaware. It cannot preserve a `+`/`-` prefix column, cannot switch
language per hunk, and cannot see `//`, `/* */` or SQL `--`. It is insufficient here, not merely
unprecedented.

## Migration rules for the follow-up

- **One consumer per commit.** Migrating 16 working gates at once is how you break 16 gates at once.
- Each migration must keep the consumer's tests green **without editing them** — if a test needs
  changing, the semantics differ and that difference is the finding.
- A consumer that relies on line offsets (anything using `grep -n` or reporting positions) must
  move to the shared module first; the offset-losing `regex` shapes are the risky ones.
- `check-webhook-idempotency.mjs:94`'s anti-blind-spot guard is already ported to the shared module
  as `strippingLostRealCalls()`; a migrating consumer should drop its local copy, not keep both.

## Consumers (added after the registry's first cut)

| Consumer | Wave | Why it needs stripping |
|---|---|---|
| `scripts/check-forbidden-phrases.mjs` | GROWTH-TG-QUOTA-PARITY-W1 CH4 (2026-08-27) | Scans live surfaces for RETIRED brand phrases. Its first live run produced 30 hits, of which 10 were code comments EXPLAINING the retirement they name — `plans.ts` quotes the old ladder to record what it fixed, `x402-nudge.ts` names "the free 100/mo quota" in the docblock describing the leak it closed. Those are the most valuable lines in their files. Reached for this module rather than writing a seventeenth stripper; the OFFSET-PRESERVING property is load-bearing because the gate reports `path:line`. |
| `scripts/check-form-action-conformance.mjs` | CANCEL-PATH-CSP-FORM-ACTION-W1 CH2 (2026-09-22) | Strips `<!-- -->` from landing/**.html before scanning `<form>` tags (a commented-out form must not count). Deliberately NOT used on TypeScript: the first cut of this gate stripped src/** and its adversarial review reproduced this module's documented string-blindness blanking live code — `'//'` or `/*` inside a string or regex opens a "comment" (measured on the real tree: src/lib/auth-providers.ts:46-47 and src/lib/channel-registry.ts:112), which silently dropped routes and forms. TS is read through the TypeScript AST instead, where comments never exist. The HTML (`angle`) family has no such hazard. |
| `scripts/check-packument-read.mjs` | OPS-DISTTAG-EVENTUAL-CONSISTENCY-W1 CH1 (2026-10-04) | Ratchet on read-backs of our own package's CACHED registry documents across workflows/scripts/ops/src/tests. Prose that NAMES the retired packument URL (the step comment explaining why it was removed) is the expected false positive; a mention is not a read. Known gap, stated in its header: the stripper has no Python syntax, so a `.py` comment naming our packument would count (false positive, never a false negative). |
