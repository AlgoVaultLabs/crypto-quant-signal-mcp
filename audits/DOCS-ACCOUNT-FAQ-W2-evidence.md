# DOCS-ACCOUNT-FAQ-W2 — evidence

Wave: llms-full.txt — project the x402 free-allowance bullet (Mr.1 P9); "Every trade call" in the scan-billing
answer (Mr.1 P10). Spec: vault `Prompt/DOCS-ACCOUNT-FAQ-W2.md`. BASE `bb6c8fa7` (origin/main).

## Baseline at BASE

| Check | Result |
|---|---|
| `npm run build` | ok |
| `node scripts/build_llms_tools.mjs --check` | in sync, exit 0 |
| `node scripts/build_landing.mjs --check` | in-sync, exit 0 |
| `npx vitest run tests/unit/account-faq.test.ts tests/unit/llms-tools-projection.test.ts` | 82/82 |
| CLAIM_COVERAGE / LIVE_NUMERIC_CLAIMS / FORBIDDEN_PHRASE / HOLD_BILLING_CLAIMS | PASS × 4 |

Plan source at BASE: `freeCallsLabel()` = 200, `freeDailyCallsLabel()` = 100, `freeKeylessCallsLabel()` = 20.
Live `GET https://api.algovault.com/api/plans/public` (2026-11-29): `free.monthly_calls` 200, `free.daily_calls` 100,
`free.keyless.monthly_calls` 20.

## Change

- `scripts/build_llms_tools.mjs` — `renderX402FreeAllowance(plans)` fills the new region
  `BUILD:LLMS_FULL_X402_FREE_ALLOWANCE`; the three labels are read once by `planAllowances(plans)`, which both
  billing renderers now share. `renderScanBillingAnswer`: "Every BUY/SELL trade call" → "Every trade call"; no other
  byte of that answer moved.
- `landing/llms-full.txt` — the "## Payments — x402 (agent-native)" bullet
  `- 200 free calls/month first (across all tools, up to 100/day); then pay per call. …` is replaced by the region;
  the three price bullets above it and the `Docs:` line below it are unchanged.

## Gate finding — the approved wording trips FORBIDDEN_PHRASE

Rendered with Mr.1's approved P9 wording, byte for byte:

    - With a free key from signing in: 200 calls a month (up to 100/day); with no key: 20 a month. Then pay per call. Quota is counted per call, regardless of verdict.

`node scripts/check-forbidden-phrases.mjs` → `FORBIDDEN_PHRASE_VERDICT=FAIL`, exit 1:

    ✗ landing/llms-full.txt:184  [keyless-path-carries-free-allowance]

The row (`ops/forbidden-phrases.json`, severity error, GROWTH-AGENT-SIGNIN-STEPUP-W1-V2 CH4) matches a "200 calls"
followed within 160 characters by a keyless cue ("no key"). Matched span: `200 calls a month (up to 100/day); with no key`.
The sentence is true; the row is a proximity heuristic. Every other row: no hit.

Rewordings measured against the REAL gate (line edited in place, gate run, file restored, `--check` in sync after):

| Candidate | FORBIDDEN_PHRASE |
|---|---|
| approved, byte for byte | FAIL (keyless-path-carries-free-allowance) |
| A — drop "calls" after the signed-in figure: `…signing in: 200 a month (up to 100/day); with no key: 20 a month. …` | PASS |
| B — keyless first: `- With no key: 20 calls a month; with a free key from signing in: 200 a month (up to 100/day). …` | PASS |

**Mr.1 ruling 2026-11-29T23:08+0800 (Q1): option A**, byte for byte; the gate and `ops/forbidden-phrases.json` stay
untouched (option C rejected). Shipped line (figures projected from the three plans labels), checked byte-exact:

    - With a free key from signing in: 200 a month (up to 100/day); with no key: 20 a month. Then pay per call. Quota is counted per call, regardless of verdict.

## Pre-land gate (spec Execution Plan, on the ruled wording)

build ok · `build_llms_tools --check` in sync · `build_landing --check` in-sync · region present · no
"200 free calls/month first" · no "Every BUY/SELL trade call" · targeted tests 88/88 (BASE 82/82) ·
CLAIM_COVERAGE / LIVE_NUMERIC_CLAIMS / FORBIDDEN_PHRASE / HOLD_BILLING_CLAIMS = PASS × 4 → **W2_PRELAND_GREEN**.

## Red proofs (on the ruled wording)

- Hand edit inside the new region (keyless "20" → "200"): `build_llms_tools --check` exit 1 ("DRIFT in
  landing/llms-full.txt"); `build_landing --check` exit 1 ("landing/llms-full.txt (projected MCP tool list)").
  Reverted: both exit 0 / in sync.
- Typed figure planted in the renderer (`${keyless}` → `20`): `account-faq.test.ts` → 2 failed (the mutation test and
  the no-typed-number test). Reverted: 63/63.
- Each plans label moved alone moves the line, and with all three moved the line holds no digit (the mutation test).

## Other hand-kept llms-full.txt figures checked against the source

The "## Pricing" table (Free 200 / 100; Starter 10,000 / 1,000; Pro 100,000 / 10,000) matches `plans.ts` and
`/api/plans/public`. No other hand-kept line states an allowance figure. Nothing found to list.
