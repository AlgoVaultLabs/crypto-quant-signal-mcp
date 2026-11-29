#!/usr/bin/env node
/**
 * build_llms_tools.mjs — DOCS-MARKET-REGIME-SCREENER-W1 CH2.
 *
 * Projects the public tool set into the two LLM-facing files, so a newly listed tool reaches
 * them with zero hand edits (the hand lists had already dropped scan_trade_calls):
 *
 *   landing/llms.txt       BUILD:LLMS_TOOLS_LIST — the "MCP tools include …" key fact
 *   landing/llms-full.txt  BUILD:LLMS_FULL_TOOLS — one "### <n>. `<name>`" subsection per tool
 *   landing/llms-full.txt  BUILD:LLMS_FULL_ACCOUNT_FAQ — the /docs Account & Billing answers
 *                          (DOCS-ACCOUNT-FAQ-W1 CH2), from dist/lib/account-faq.js
 *   landing/llms-full.txt  BUILD:LLMS_FULL_FAQ_FREE_TIER — the FAQ section's free-tier answer line,
 *                          rendered from the same source's Q1 (DOCS-ACCOUNT-FAQ-W1 copy gate (d))
 *   landing/llms-full.txt  BUILD:LLMS_FULL_FAQ_SCAN_BILLING — the FAQ's "How is a scan billed?" answer
 *                          line, its allowances projected from dist/lib/plans.js (Mr.1 2026-11-29T18:47)
 *   landing/llms-full.txt  BUILD:LLMS_FULL_X402_FREE_ALLOWANCE — the "## Payments — x402" free-allowance
 *                          bullet, from the same plans.js labels (DOCS-ACCOUNT-FAQ-W2, Mr.1 P9)
 *
 * Membership + order = publicToolEntries() (registry order, `publicListing`). Each subsection =
 * the tool's label + its SERVED description (servedDescription(), the tools/list text) + its
 * /docs link + the hand lines carried from the pre-projection sections (CARRIED_LINES).
 *
 * The algovault-skills generator owns the other BUILD:LLMS_* regions in these two files and
 * replaces only the blocks it names, so neither generator can write the other's region.
 *
 * Invoked by build_landing.mjs right after buildToolsPage(), so `build_landing --check` covers
 * it. Standalone:
 *   node scripts/build_llms_tools.mjs           write if drift
 *   node scripts/build_llms_tools.mjs --check   0 = in sync, 1 = drift, 2 = a region's markers are missing
 * Reads dist/ — `npm run build` (tsc) first, like build_tools_page.mjs.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);

export const LLMS_TXT = path.join(REPO_ROOT, 'landing', 'llms.txt');
export const LLMS_FULL_TXT = path.join(REPO_ROOT, 'landing', 'llms-full.txt');
export const LIST_BLOCK = 'LLMS_TOOLS_LIST';
export const FULL_BLOCK = 'LLMS_FULL_TOOLS';
export const ACCOUNT_FAQ_BLOCK = 'LLMS_FULL_ACCOUNT_FAQ';
export const FREE_TIER_ANSWER_BLOCK = 'LLMS_FULL_FAQ_FREE_TIER';
export const SCAN_BILLING_ANSWER_BLOCK = 'LLMS_FULL_FAQ_SCAN_BILLING';
export const X402_FREE_ALLOWANCE_BLOCK = 'LLMS_FULL_X402_FREE_ALLOWANCE';
const DOCS_URL = 'https://algovault.com/docs';

const q = (v) => `\`"${v}"\``;

/**
 * The hand lines carried forward from the pre-projection llms-full.txt sections (CH2 Req 3:
 * add before remove). Ruling Q2=A keeps ONLY the lines a probe confirmed; the enum values and
 * defaults project from PUBLIC_TOOL_ENUM_PARAMS — the same tools/list-gated declaration /docs
 * renders — so a carried line cannot go stale behind the wire.
 *
 * Dropped, and why (measured 2026-10-22 against live tools/list and the tools' return sites):
 *   · get_trade_call  timeframe "Default 15m"            — the served schema declares no default
 *   · get_trade_call  exchange "BINANCE … default" + 5 venues — no default; 15 venues served
 *   · scan_funding_arb minSpreadBps "default 10"          — served default 5
 *   · scan_funding_arb limit "default 5"                  — served default 10
 *   · scan_funding_arb output {…, annualisedReturn}       — no such field; the venues, spreadBps
 *     and annualizedPct nest under bestArb (src/types.ts FundingArbOpportunity)
 */
export const CARRIED_LINES = Object.freeze({
  get_trade_call: (schema) => {
    const tf = schema.PUBLIC_TOOL_ENUM_PARAMS.get_trade_call.timeframe;
    return [
      '**Input:**',
      '- `coin` (string, required): Asset symbol (e.g. `"BTC"`, `"ETH"`, `"SOL"`)',
      `- \`timeframe\` (enum): ${tf.values.map(q).join(', ')}.${tf.default ? ` Default ${q(tf.default)}.` : ''}`,
      '- `includeReasoning` (bool, default true): Include human-readable reasoning.',
      '',
      '**Output:** Composite verdict per JSON shape above.',
    ];
  },
  get_market_regime: (schema) => {
    const p = schema.PUBLIC_TOOL_ENUM_PARAMS.get_market_regime;
    return [
      '**Input:**',
      '- `coin` (string, required)',
      `- \`timeframe\` (string, default ${q(p.timeframe.default)})`,
      `- \`exchange\` (enum, default ${q(p.exchange.default)})`,
      '',
      `**Output:** Regime classification (${schema.REGIME_LABELS.join(' / ')}) + confidence + underlying metrics + cross-venue funding sentiment + plain-English strategy suggestion.`,
    ];
  },
});

/**
 * The llms.txt key fact: every public tool, registry order, no count. SR-ZONES-W2 R4: a tool whose registry row is
 * flagged `beta` (the entry's `beta`, from publicToolEntries) is followed by `betaSuffix` (BETA_SUFFIX, " (Beta)").
 * A flagged entry with no suffix to print throws: a mark is never dropped silently.
 */
export function renderToolsSentence(entries, betaSuffix) {
  const names = entries.map((e) => {
    if (e.beta === true && !betaSuffix) throw new Error(`build_llms_tools: '${e.name}' is flagged beta but no Beta suffix was given`);
    return `\`${e.name}\`${e.beta === true ? betaSuffix : ''}`;
  });
  const list = names.length > 2 ? `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}` : names.join(' and ');
  return `- MCP tools include ${list} (full set via \`tools/list\`).`;
}

/** The llms-full.txt "## The MCP Tools" body: one subsection per public tool. */
export function renderToolsSections(entries, describe, schema) {
  return entries
    .map((e, i) => {
      const description = describe(e.name);
      if (!description) throw new Error(`build_llms_tools: public tool '${e.name}' has no served description`);
      const lines = [
        `### ${i + 1}. \`${e.name}\` — ${e.label}`,
        '',
        description,
        '',
        `**How to use:** ${DOCS_URL}#${e.anchor}`,
      ];
      const carried = CARRIED_LINES[e.name]?.(schema);
      if (carried) lines.push('', ...carried);
      return lines.join('\n');
    })
    .join('\n\n');
}

/**
 * Replace the body between `<!-- BUILD:<name> -->` and `<!-- /BUILD:<name> -->` (the
 * algovault-skills marker form). Bytes outside the markers are never touched.
 * @returns {{ text: string, found: boolean }}
 */
export function fillBlock(text, name, body) {
  const open = `<!-- BUILD:${name} -->`;
  const close = `<!-- /BUILD:${name} -->`;
  const si = text.indexOf(open);
  const ei = text.indexOf(close);
  if (si === -1 || ei === -1 || ei < si) return { text, found: false };
  return { text: `${text.slice(0, si + open.length)}\n${body}\n${text.slice(ei)}`, found: true };
}

/**
 * DOCS-ACCOUNT-FAQ-W1 CH2 — the Account & Billing answers as agents read them: one `**Q:**` / `A:`
 * pair per answer (the FAQ section's own shape), in approved order, from the SAME plain-text render
 * the /docs FAQPage JSON-LD carries. The heading sits INSIDE the region so every byte of the section
 * is generated; nothing hand-kept around it moves.
 */
export function renderAccountFaqSection(entries) {
  const pairs = entries.map((e) => `**Q: ${e.question}**\nA: ${e.answerText}`);
  return [
    '## Account & Billing',
    '',
    `Plans, API keys, billing, referrals and the Telegram bot — the same answers as ${DOCS_URL}#account-billing.`,
    '',
    pairs.join('\n\n'),
  ].join('\n');
}

/**
 * DOCS-ACCOUNT-FAQ-W1 copy gate (d) — the FAQ section's "Do I need keys to use the free tier?" answer.
 *
 * It was a hand-kept line stating the pre-step-up allowance (no key, the full free tier) beside the
 * generated Account & Billing Q1, so the file stated two numbers for one question. It now renders
 * Q1's plain text, so the file can only ever state the one the meter enforces. Refuses rather than
 * rendering an empty answer if Q1 ever leaves the source.
 */
export function renderFreeTierAnswer(entries) {
  const q1 = entries.find((e) => e.q === 'Q1');
  if (!q1) throw new Error('build_llms_tools: the Account & Billing source has no Q1 to render the free-tier answer from');
  return `A: ${q1.answerText}`;
}

/**
 * The three allowances every llms-full.txt billing line states, read ONCE from the plan source's copy
 * labels: the free monthly + daily allowance (a signed-in key) and the keyless monthly allowance.
 * Refuses rather than rendering a line with a blank figure.
 */
function planAllowances(plans) {
  const free = plans.freeCallsLabel();
  const daily = plans.freeDailyCallsLabel();
  const keyless = plans.freeKeylessCallsLabel();
  for (const [k, v] of Object.entries({ free, daily, keyless })) {
    if (typeof v !== 'string' || v === '') throw new Error(`build_llms_tools: the plan source returned no ${k} allowance`);
  }
  return { free, daily, keyless };
}

/**
 * DOCS-ACCOUNT-FAQ-W1 (Mr.1 2026-11-29T18:47) — the FAQ section's "How is a scan billed?" answer line.
 *
 * It was hand-kept and said the free quota applied to a caller with no key ("After 200, pay per call
 * via x402 — no signup, no API key"), while the keyless allowance is a separate, smaller number.
 * The billing rules it states are kept word for word; the allowances now project from the plan
 * source: the free monthly + daily allowance (a signed-in key), the keyless monthly allowance, and
 * x402 past either. `plans` is the compiled `dist/lib/plans.js` (its copy labels).
 * DOCS-ACCOUNT-FAQ-W2 (Mr.1 P10): "Every trade call", not "Every BUY/SELL trade call" — quota is per
 * call regardless of verdict, and "BUY/SELL" read as if a HOLD were free.
 */
export function renderScanBillingAnswer(plans) {
  const { free, daily, keyless } = planAllowances(plans);
  return (
    'A: A scan is billed per call. Every trade call, market-regime call, and funding-arb scan counts as one call ' +
    `against your free quota — ${free} a month (and ${daily} per UTC day) with a free key from signing in, or ${keyless} a month with no key; ` +
    'a market scan (`scan_trade_calls`) counts as 1 call per trade call it returns (a scan with no actionable calls counts as 1). ' +
    'Past your allowance, pay per call via x402 (USDC on Base) — no signup, no API key.'
  );
}

/**
 * DOCS-ACCOUNT-FAQ-W2 (Mr.1 P9, 2026-11-29T22:47) — the "## Payments — x402 (agent-native)" free-allowance
 * bullet.
 *
 * It was hand-kept ("200 free calls/month first (across all tools, up to 100/day); then pay per call."),
 * which told an x402 caller — who presents no key — that it gets the signed-in allowance first. It now
 * states both allowances in Mr.1's wording (ruling 2026-11-29T23:08, option A), every figure from the plan
 * source. No "calls" after the signed-in figure: "<free> calls … no key" trips the forbidden-phrase row
 * keyless-path-carries-free-allowance, and the ruling keeps that gate as it is. The closing sentence is the
 * `flat_billing` sentence (ops/pricing-tokens.json), kept word for word.
 */
export function renderX402FreeAllowance(plans) {
  const { free, daily, keyless } = planAllowances(plans);
  return (
    `- With a free key from signing in: ${free} a month (up to ${daily}/day); with no key: ${keyless} a month. ` +
    'Then pay per call. Quota is counted per call, regardless of verdict.'
  );
}

/** The plan source's copy labels (`dist/lib/plans.js`). */
function loadPlans() {
  return require(path.join(REPO_ROOT, 'dist', 'lib', 'plans.js'));
}

/** The rendered answers, from the compiled single source (`renderAccountFaqSurfaces().entries`). */
function loadAccountFaqEntries() {
  return require(path.join(REPO_ROOT, 'dist', 'lib', 'account-faq.js')).renderAccountFaqSurfaces().entries;
}

function loadInputs() {
  const { publicToolEntries } = require(path.join(REPO_ROOT, 'dist', 'lib', 'nav-manifest.js'));
  const { servedDescription, BETA_SUFFIX } = require(path.join(REPO_ROOT, 'dist', 'lib', 'feature-registry.js'));
  const schema = require(path.join(REPO_ROOT, 'dist', 'lib', 'tool-param-schema.js'));
  return { entries: publicToolEntries(), describe: servedDescription, schema, betaSuffix: BETA_SUFFIX, faqEntries: loadAccountFaqEntries() };
}

/**
 * Project both regions. Writes only on drift, never in check mode.
 * @returns {{ drifted: string[], missing: string[] }} repo-relative paths
 */
export function buildLlmsTools({ check = false, inputs = loadInputs() } = {}) {
  const { entries, describe, schema, betaSuffix } = inputs;
  // An injected `inputs` without the answers still projects them (never a silent skip of the region).
  const faqEntries = inputs.faqEntries ?? loadAccountFaqEntries();
  const plans = inputs.plans ?? loadPlans();
  const jobs = [
    { file: LLMS_TXT, block: LIST_BLOCK, body: renderToolsSentence(entries, betaSuffix) },
    { file: LLMS_FULL_TXT, block: FULL_BLOCK, body: renderToolsSections(entries, describe, schema) },
    { file: LLMS_FULL_TXT, block: ACCOUNT_FAQ_BLOCK, body: renderAccountFaqSection(faqEntries) },
    { file: LLMS_FULL_TXT, block: FREE_TIER_ANSWER_BLOCK, body: renderFreeTierAnswer(faqEntries) },
    { file: LLMS_FULL_TXT, block: SCAN_BILLING_ANSWER_BLOCK, body: renderScanBillingAnswer(plans) },
    { file: LLMS_FULL_TXT, block: X402_FREE_ALLOWANCE_BLOCK, body: renderX402FreeAllowance(plans) },
  ];
  const drifted = [];
  const missing = [];
  for (const j of jobs) {
    const rel = path.relative(REPO_ROOT, j.file);
    const current = fs.readFileSync(j.file, 'utf8');
    const { text, found } = fillBlock(current, j.block, j.body);
    if (!found) { missing.push(`${rel} (BUILD:${j.block})`); continue; }
    if (text !== current) {
      drifted.push(rel);
      if (!check) fs.writeFileSync(j.file, text, 'utf8');
    }
  }
  return { drifted, missing };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const check = process.argv.includes('--check');
  const { drifted, missing } = buildLlmsTools({ check });
  if (missing.length) {
    console.error(`build_llms_tools: region markers missing: ${missing.join(', ')}`);
    process.exit(2);
  }
  if (check && drifted.length) {
    console.error(`build_llms_tools --check: DRIFT in ${drifted.join(', ')} — run \`npm run build:landing\` and commit.`);
    process.exit(1);
  }
  console.log(`build_llms_tools${check ? ' --check' : ''}: ${drifted.length && !check ? `wrote ${drifted.join(', ')}` : 'in sync'}`);
}
