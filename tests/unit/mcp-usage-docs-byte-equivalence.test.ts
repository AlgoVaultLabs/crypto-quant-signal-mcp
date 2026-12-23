/**
 * Byte-equivalence canary for the INTEGRATIONS-FULL-STACK-W1 C1 refactor.
 *
 * The pre-refactor MCP_USAGE_HTML inline string is captured at
 * tests/fixtures/mcp-usage-html-pre-refactor.txt. The refactored
 * `renderIntegrationH2({mcpClients, aiAgents, exchangeKits: null})` MUST
 * produce HTML that — after whitespace normalization — byte-matches the
 * fixture. This catches accidental content drift during the data-layer
 * extraction.
 *
 * Normalization: collapse any run of whitespace (spaces, tabs, newlines)
 * to a single space; trim leading/trailing. Order of tags, attributes,
 * and text content is preserved.
 *
 * FIXTURE MAINTENANCE — OPS-TRACK-TOKEN-STDIO-CLIENT-WRAPPER-W1 (2026-05-29):
 * the fixture was deliberately regenerated to absorb the additive
 * `X-AlgoVault-Track-Token:chan-docs` headers embedded in the MCP-client
 * snippets (architect-approved public-copy edit). The canary still guards
 * against *accidental* drift from this new baseline; any future intentional
 * snippet edit must regenerate the fixture in the same commit.
 *
 * FIXTURE MAINTENANCE — OPS-AUDIT-REMEDIATION-LOW-W2 (2026-08-02, SEC-44): regenerated to
 * absorb the removal of a hardcoded capability count ("its 3 tools" -> "its tools"). The
 * count was stale — live tools/list returns 7 — and several tools are conditionally exposed,
 * so a number would rot again on the next flag flip. Verified before regenerating that the
 * word-level diff against the old fixture was EXACTLY that edit and nothing else.
 *
 * FIXTURE MAINTENANCE — LANDING-MCP-CLIENT-REGISTRY-W1 (2026-08-05): regenerated to absorb
 * 5 net-new mcp-clients rows (codex, kimi, glm-zcode, zai-api, deepseek). renderSurfaceSection()
 * renders EVERY entry, so this fixture gates the whole surface, not just the original six —
 * left frozen it would have blocked every future client, which is default-deny-forever.
 * Reviewed line-by-line before regenerating; the diff REMOVES exactly 3 lines and every one
 * is a consequence of the change rather than content loss:
 *   1. `<tr>` -> `<tr class="border-b border-white/10">` — renderTableRow() omits the border on
 *      the LAST row; plain-http was last, deepseek is now. Same markup, new position.
 *   2. footer preamble "verified 2026-04-30" -> "verified per client". Each row now carries its
 *      own `verifiedAt`, so one surface-wide date became a false claim the moment a single row
 *      was re-checked (5 were, on 2026-08-05).
 *   3. the then-last footer link's trailing "." -> " &middot;" — it is no longer the last
 *      link in the list. Positional only.
 * Every other line of the original six rows is present verbatim in the new fixture (verified by
 * exhaustive old-line containment, not by eyeballing the diff).
 *
 * FIXTURE MAINTENANCE — PRICING-FLAT-CALL-BILLING-AND-6MONTH-W1 (CH7, 2026-08-09): regenerated
 * to absorb the R-B free-tier allowance change in `mcp-clients.ts` `intro`:
 *   "capped at 100 calls/month." -> "capped at 200 calls/month, and at 100 calls per UTC day."
 * The word-level diff against the old fixture was EXACTLY that one sentence — 4 words added
 * before the count and 4 after it, zero other lines touched — verified before regenerating
 * rather than after. The second clause is not decoration: R-B added a SECOND meter, and copy
 * naming only the monthly one would understate the wall a free caller actually hits first.
 *
 * FIXTURE MAINTENANCE — LANDING-DSH-CLIENT-SURFACE-W1 (CH1, 2026-08-28): regenerated to absorb
 * ONE new row (`deepseek-harness`, DeepSeek's own agent runtime, which ships a first-party MCP
 * client) and the CORRECTION of a claim in the `deepseek` row that had been false for 18 days:
 * "DeepSeek ships no MCP application of its own, and its API exposes no MCP parameter." The
 * second clause is still true — measured on the row's own source, `mcp_servers` is Ignored and
 * `mcp_tool_use` is Not Supported. The first became false on 2026-08-10 when
 * `@deepseek-ai/dsh-mcp-client` was published from deepseek-ai/deepseek-harness.
 * Verified BEFORE regenerating, not after: of the 410 non-empty lines in the old fixture,
 * EXACTLY ONE is absent from the new one — that paragraph — and all 31 removed word tokens come
 * from it. 2858 -> 3153 words; every other line is present verbatim (exhaustive containment, not
 * an eyeballed diff). The new row was placed BEFORE `zai-api` deliberately so `deepseek` stays
 * last and renderTableRow()'s omit-border-on-the-last-row behaviour does not shift, which is the
 * positional diff the 2026-08-05 regeneration had to absorb.
 *
 * FIXTURE MAINTENANCE — DOCS-SAMPLE-EXECUTABLE-W1 (CH1, 2026-08-19): regenerated to absorb the
 * correction of a FALSE claim in `mcp-clients.ts` `walkthroughHtml`. It told non-MCP integrators
 * that "Streamable-HTTP MCP requires a 3-step handshake: initialize -> notifications/initialized
 * -> tools/call". That was true until OPS-MCP-SESSION-RESILIENCE-W1 made the transport stateless;
 * a single POST of `tools/call` has returned a verdict ever since, and `check-mcp-stateless.mjs`
 * has been asserting exactly that, green, on every deploy beside a page saying the opposite.
 * The word-level diff against the old fixture was EXACTLY three contiguous regions, all inside
 * that one sentence (2837 -> 2858 words), verified BEFORE regenerating rather than after:
 *   1. "Streamable-HTTP MCP requires"  ->  "The transport is stateless, so"
 *   2. "3-step handshake: initialize -> notifications/initialized -> tools/call."
 *        ->  "single POST of tools/call works: no initialize, no session id."
 *   3. "full sequence.</p>"  ->  "one-shot call, the two Accept types you must send, and the
 *      optional session handshake.</p>"
 * Nothing else in the surface moved.
 *
 * FIXTURE MAINTENANCE — LANDING-MCP-CLIENTS-CLAIMS-W1 (CH1, 2026-10-01): regenerated to absorb
 * the ratified copy fix (Mr.1 sign-off 2026-10-01, R-table rows R1–R12) in four mcp-clients rows
 * and the shell-quoting fix in two more. Reviewed BEFORE regenerating as a unit-level diff (HTML
 * split at tag boundaries, whitespace normalized): 66 changed units, every one inside an R-row —
 * claude-desktop R1–R4 (Customize → Connectors; the UI path is the free tier; the
 * Authorization:${AUTH_HEADER} + env JSON form), codex R6, a since-retired row R8–R10, plain-http R11 (no version literal), and the
 * quoted `?src=docs` URL in claude-code and deepseek (R12). The raw file diff is 12 lines out,
 * 13 in. Nothing else in the surface moved.
 * ...and again in CH2 (2026-10-02) for R13: the footer link list is now DERIVED from each row's
 * `source` + `sourceLabel` (row order, our own host excluded) instead of hand-typed. The raw diff is
 * the footer alone — 3 links out (MCP quickstart, the moved Cursor page, the retired Cline page),
 * 4 in (Claude custom connectors, Cursor and Cline at their live URLs, DeepSeek Harness).
 * ...and in CH3b (2026-10-02, rev 4) for R19 (Mr.1 sign-off ≈ 11:30 UTC): Anthropic's connector form
 * gained a Request-headers step (limited beta) after R0, so the claude-desktop walkthrough drops the
 * clause "The connector form takes OAuth credentials, not custom headers &mdash;" and keeps "For a
 * paid-tier key, use the JSON path below." The raw diff is that one sentence on one line.
 *
 * FIXTURE MAINTENANCE — OPS-DSH-TUTORIAL-INSTALL-CLAIM-W1 (2026-08-29): regenerated to absorb the
 * correction of a FALSE CONCLUSION in the `deepseek-harness` row's `setupSummary` +
 * `walkthroughHtml`. Both opened on an install step — `dsh plugin --profile <name> add
 * @deepseek-ai/dsh-mcp-client@0.1.1-rc.2` — justified by a TRUE premise: the `base`, `headless`
 * and `web-app` bundles do declare zero MCP dependencies. The conclusion does not follow. The
 * `dsh` CLI ships `@deepseek-ai/dsh-mcp-client` in its OWN dependency closure (`npm view
 * @deepseek-ai/dsh@0.1.1-rc.2 dependencies` → `"@deepseek-ai/dsh-mcp-client": "^0.1.1-rc.2"`), a
 * bare plugin `name` resolves through the profile's Node parent walk to
 * `$DSH_HOME/profiles/node_modules` which that closure feeds — not via any bundle's
 * package.json — and the bridge's own README states "Add one entry per server; nothing else is
 * required." Running `plugin add` on it was not merely redundant but inert: the layer-stack
 * reconciler only promotes a dependency declaring a `dsh.bundle` key, and mcp-client declares
 * none, so it "stays plain with a one-time warning". The pinned-version/licence rationale went
 * with it — correct on its own terms, but moot, because `^0.1.1-rc.2` already resolves to an MIT
 * copy for anyone following the vendor; the BSD-3 `latest` tag was only reachable through the
 * invented step.
 * The word-level diff against the old fixture was verified BEFORE regenerating, not after:
 * 3157 -> 3220 words across EXACTLY 10 changed regions, every one inside the `deepseek-harness`
 * row, and of 443 old non-empty lines exactly 7 are absent — the six rewritten/removed
 * walkthrough lines plus the `setupSummary` cell. No other row moved.
 *
 * Worth naming, because it is this wave's whole thesis: this fixture could never have caught the
 * claim rotting. It asserts BYTES, so it goes red only once someone edits the sentence — it has
 * no opinion on whether the sentence is TRUE. That hole is what
 * `scripts/check-docs-samples-live.mjs` (CH2) closes by executing the samples.
 *
 * FIXTURE MAINTENANCE — DESIGN-SURFACE-TOKENS-W1 (CH2, 2026-09-23): regenerated to absorb the
 * class-string sweep and nothing else. Word-diff verified before regenerating: 39 lines change,
 * every one a `class="…"` value — `border-white/5` → `border-line` on card contexts (16 details
 * wrappers + 2 tables + 21 code blocks) and `bg-navy-800` → `bg-well` on the 21 code blocks
 * (Q-DST-1: a code block is a WELL, darker than its card, not a raised slab). No prose, no href,
 * no structure moved.
 *
 * FIXTURE MAINTENANCE — GROWTH-AGENT-SIGNIN-STEPUP-W1-V2 (CH4, 2026-10-12): regenerated to absorb
 * the move of the KEYLESS allowance to FREE_KEYLESS_MONTHLY_CALLS_RULED (20) at STEPUP_MODE=live,
 * under Mr.1's CH4 ruling (§Copy F + the SCOPE DELTA templates). Four sentences told a caller the
 * no-key path carries the free tier's 200 calls, which is false at live: the `intro` (§Copy F docs
 * line), the claude-desktop walkthrough's "Free tier: drop the Authorization header…", and the two
 * deepseek-harness "needs no key" lines. The figures now interpolate the plan SoT labels
 * (freeKeylessCallsLabel / freeCallsLabel / freeDailyCallsLabel) instead of a typed 200 — the
 * intro's figure had been hand-typed since PRICING-FLAT-CALL-BILLING-AND-6MONTH-W1. Verified BEFORE
 * regenerating: of the 442 non-empty lines, EXACTLY those 4 are absent from the new render and
 * exactly their 4 replacements are new; every other line is present verbatim.
 *
 * FIXTURE MAINTENANCE — GROWTH-AGENT-SIGNIN-OAUTH-W1 CH4 (2026-10-28, Copy G): the Claude Desktop
 * UI path now tells the reader how to sign in. One fixture line (87) moves, by the same two
 * substitutions made in mcp-clients.ts: "Easiest path (UI, free tier):" -> "Easiest path (UI):",
 * and "For a paid-tier key, use the JSON path below." -> the four sign-in sentences. Every other
 * line is unchanged.
 *
 * FIXTURE MAINTENANCE — 2026-11-08: regenerated to absorb the removal of one mcp-clients row, whose
 * directory closed on 2026-10-31. Line diff checked before regenerating: only that row's table
 * row, its walkthrough and its footer link leave, and nothing is added.
 *
 * FIXTURE MAINTENANCE — LANDING-MCP-CLIENTS-CLAIMS-W2 (2026-11-30): regenerated to absorb the
 * glm-zcode copy fix after CLIENT_CLAIM_DRIFT (ZCode's button is "New", Headers (optional) is a
 * JSON field, a pasted config goes through the JSON tab). Line diff checked before regenerating:
 * EXACTLY 4 lines change (57, 230, 234, 235), all glm-zcode; 425 non-empty lines before and after.
 *
 * FIXTURE MAINTENANCE — LANDING-CLIENT-SETUP-ROUTES-W1 (2026-12-22): regenerated for the client
 * routes, and the render now matches what /docs shows: both names of a renamed client, and every
 * row a program may switch in its `ok` state, so a nightly switch to the safe line does not turn
 * this red. Line diff checked before regenerating: 24 lines
 * leave and 26 arrive, all in the claude-desktop, cursor, cline, codex and glm-zcode rows; every
 * other row is unchanged. 425 -> 427 non-empty lines.
 *
 * FIXTURE MAINTENANCE — OPS-CLIENT-ROUTE-AUTO-SWITCH-W1 (2026-12-22): no fixture byte changed. Every
 * row now renders in a state pinned here (SAFE_ROWS), where hand rows used to follow the shipped
 * record: a row's state is data, and a switch must not turn this red.
 *
 * FIXTURE MAINTENANCE — LANDING-CLAUDE-ADD-LINK-W1 (2026-12-23): regenerated with claude-desktop out
 * of SAFE_ROWS, because its install link is approved and the nightly may switch it now. Line diff
 * checked before regenerating: its card line changes, and in its walkthrough 2 lines leave and 3
 * arrive; every other row is unchanged. 427 -> 428 non-empty lines.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import MCP_CLIENTS from '../../src/lib/integrations-data/mcp-clients.js';
import AI_AGENTS from '../../src/lib/integrations-data/ai-agents.js';
import { withLabels, withRouteState } from '../../src/lib/integrations-data/client-routes.js';
import { renderIntegrationH2, normalizeHtml } from '../../src/lib/integrations-data/render.js';
import { MCP_USAGE_HTML } from '../../src/lib/mcp-usage-docs.js';

const FIXTURE_PATH = join(__dirname, '..', 'fixtures', 'mcp-usage-html-pre-refactor.txt');

/**
 * Byte-equivalence asserts the refactored renderer, when called with
 * exchangeKits:null (the C1 contract), produces output byte-matching the
 * pre-refactor inline HTML. The fixture is permanent; this test catches
 * accidental content drift in any future edit to the data files or
 * renderer.
 *
 * MCP_USAGE_HTML (the actual export consumed by build_landing.mjs) is
 * exercised separately — at C1 it equals the renderer output with
 * exchangeKits:null; from C2 onward it adds the exchangeKits H3 too.
 */
/** The rows the fixture shows with the safe line. Every other row shows its ways in. */
const SAFE_ROWS = ['glm-zcode'];

describe('mcp-usage-docs byte-equivalence (C1 refactor contract)', () => {
  const renderedWithoutExchangeKits = renderIntegrationH2({
    mcpClients: withLabels({
      ...MCP_CLIENTS,
      entries: MCP_CLIENTS.entries.map((e) =>
        withRouteState(e, { state: SAFE_ROWS.includes(e.slug) ? 'safe' : 'ok', since: '2026-12-22', why: 'pinned', by: 'hand' })),
    }),
    aiAgents: AI_AGENTS,
    exchangeKits: null,
  });

  it('renderer output (exchangeKits:null) normalizes to match pre-refactor fixture', () => {
    const fixture = readFileSync(FIXTURE_PATH, 'utf8');
    expect(normalizeHtml(renderedWithoutExchangeKits)).toBe(normalizeHtml(fixture));
  });

  it('renderer output preserves outer #integration + first two H3 anchors', () => {
    expect(renderedWithoutExchangeKits).toContain('id="integration"');
    expect(renderedWithoutExchangeKits).toContain('id="connect-mcp"');
    expect(renderedWithoutExchangeKits).toContain('id="connect-ai-agent"');
  });

  it('exchangeKits:null path does NOT introduce a 3rd H3 anchor', () => {
    expect(renderedWithoutExchangeKits).not.toContain('id="connect-exchange-kit"');
    expect(renderedWithoutExchangeKits).not.toContain('Connect Your Exchange Kit');
  });

  it('preserves the original MCP-client table rows', () => {
    expect(renderedWithoutExchangeKits).toContain('Claude Desktop');
    expect(renderedWithoutExchangeKits).toContain('Grok Build (formerly Cursor)');
    expect(renderedWithoutExchangeKits).toContain('>Cline<');
    expect(renderedWithoutExchangeKits).toContain('Claude Code');
    expect(renderedWithoutExchangeKits).toContain('Plain HTTP / curl');
  });

  it('renders the 5 MCP-client rows added 2026-08-05', () => {
    expect(renderedWithoutExchangeKits).toContain('Codex');
    expect(renderedWithoutExchangeKits).toContain('Kimi Code');
    expect(renderedWithoutExchangeKits).toContain('ZCode (GLM)');
    expect(renderedWithoutExchangeKits).toContain('Z.ai API');
    expect(renderedWithoutExchangeKits).toContain('DeepSeek');
  });

  it('preserves the 4 AI-agent framework table rows', () => {
    expect(renderedWithoutExchangeKits).toContain('LangChain');
    expect(renderedWithoutExchangeKits).toContain('LlamaIndex');
    expect(renderedWithoutExchangeKits).toContain('Microsoft Agent Framework');
    expect(renderedWithoutExchangeKits).toContain('CrewAI');
  });

  it('preserves all 4 NEW /integrations/<framework> tutorial links', () => {
    expect(renderedWithoutExchangeKits).toContain('/integrations/langchain');
    expect(renderedWithoutExchangeKits).toContain('/integrations/llamaindex');
    expect(renderedWithoutExchangeKits).toContain('/integrations/maf');
    expect(renderedWithoutExchangeKits).toContain('/integrations/crewai');
  });

  it('does NOT leak the deprecated /docs/integrations/<slug> path', () => {
    expect(renderedWithoutExchangeKits).not.toMatch(
      /\/docs\/integrations\/(binance|okx|bybit|bitget|langchain|llamaindex|maf|crewai)/,
    );
  });
});

describe('MCP_USAGE_HTML (live export, post-C2)', () => {
  it('contains all 3 H3 anchors (Exchange Kit added in C2)', () => {
    expect(MCP_USAGE_HTML).toContain('id="integration"');
    expect(MCP_USAGE_HTML).toContain('id="connect-mcp"');
    expect(MCP_USAGE_HTML).toContain('id="connect-ai-agent"');
    expect(MCP_USAGE_HTML).toContain('id="connect-exchange-kit"');
  });

  it('contains 7 exchange-kit display names in the new H3 block', () => {
    expect(MCP_USAGE_HTML).toContain('Binance');
    expect(MCP_USAGE_HTML).toContain('OKX');
    expect(MCP_USAGE_HTML).toContain('Bybit');
    expect(MCP_USAGE_HTML).toContain('Bitget');
    // +3 crypto agentic-trading kits
    expect(MCP_USAGE_HTML).toContain('Gemini');
    expect(MCP_USAGE_HTML).toContain('Kraken');
    expect(MCP_USAGE_HTML).toContain('Alpaca');
  });

  it('H2 intro mentions exchange kits (3-path framing)', () => {
    expect(MCP_USAGE_HTML).toContain('exchange Agent Trade Kit');
  });
});
