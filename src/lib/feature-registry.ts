/**
 * FEATURE-REGISTRY-SOT-W1 CH1 — the single Source of Truth for AlgoVault MCP features.
 *
 * North-star: MCP is the SoT for features. Every channel (HTTP API / x402, TG bot,
 * webhook) DERIVES its surface from THIS registry, and a drift canary (CH4) fails the
 * build if any channel falls out of sync.
 *
 * This module is DATA + TYPES ONLY — it imports NO runtime handlers (no cycle).
 * Tool descriptions live in `tool-descriptions.ts`; the registry references them by key.
 */
import {
  TRADE_CALL_DESCRIPTION,
  SCAN_FUNDING_ARB_DESCRIPTION,
  GET_MARKET_REGIME_DESCRIPTION,
  SCAN_TRADE_CALLS_DESCRIPTION,
  SEARCH_KNOWLEDGE_DESCRIPTION,
  CHAT_KNOWLEDGE_DESCRIPTION,
  GET_EQUITY_CALL_DESCRIPTION,
  GET_EQUITY_REGIME_DESCRIPTION,
  GET_TRACK_RECORD_DESCRIPTION,
  SCAN_MARKET_REGIMES_DESCRIPTION,
  PRE_TRADE_CHECK_DESCRIPTION,
  GET_SR_ZONES_DESCRIPTION,
  TRADE_CALL_ALIAS_SUFFIX,
} from '../tool-descriptions.js';
// SCAN-RANKBY-W1: the rankBy lens set is advertised on /capabilities from the SINGLE
// source (rank-constants.ts) — the bot derives valid lenses, never hardcodes. Pure leaf
// import (no runtime handler) keeps this DATA+TYPES module cycle-free.
import { RANK_BY_VALUES, RANK_BY_ALIASES } from './rank-constants.js';
// REGIME-15M-SERVE-W1 CH2: each tool's admission timeframes, from the ONE leaf the pipeline rows read (never the
// pipeline itself, which imports this module). Pure leaves (the set declarations + the interval table) keep this
// DATA+TYPES module cycle-free.
import { TOOL_ADMISSION_TIMEFRAMES } from './tool-admission-timeframes.js';
import { intervalMsFor } from './candle-guard.js';

/**
 * How a feature consumes quota:
 *  - 'per-call'          : 1 call per invocation (no HOLD concept).
 *  - 'per-verdict'       : 1 call per RETURNED VERDICT, HOLD included (the batch scanner, R-G).
 *  - 'per-non-hold'      : RETIRED by PRICING-FLAT-CALL-BILLING-AND-6MONTH-W1 (R-A). No live row
 *                          uses it; the member survives only so `call-class.ts` can still name
 *                          what pre-cutover history meant.
 *  - 'per-non-hold-min1' : RETIRED by the same wave, superseded by 'per-verdict'.
 *  - 'rate-limited'      : NOT metered against the 100/mo call quota — token/usage
 *                          rate-limited separately (limiter: src/lib/chat-rate-limit.ts).
 */
export type QuotaUnit = 'per-call' | 'per-verdict' | 'per-non-hold' | 'per-non-hold-min1' | 'rate-limited';

/**
 * SCAN-RANKBY-W1: a public, derive-not-hardcode advertisement of a tool's
 * selection-lens param (e.g. scan_trade_calls.rankBy). Consumers (the TG bot)
 * read the canonical `values` + `aliases` off /capabilities to validate + forward
 * a raw token. ONE source — these come from rank-constants.ts.
 */
export interface CapabilityLenses {
  /** The input param this lens set applies to (e.g. 'rankBy'). */
  param: string;
  /** Canonical values (the enum). */
  values: string[];
  /** alias → canonical (the bot forwards raw; the MCP resolves). */
  aliases: Record<string, string>;
  /** Default value when the param is omitted. */
  default: string;
}

export interface FeatureSpec {
  /** Canonical MCP tool name. */
  name: string;
  /** Back-compat alias names that resolve to this feature (e.g. get_trade_signal). */
  aliases: readonly string[];
  /**
   * Which channels expose this feature TODAY. (W2 flips bot/webhook for the scanner, etc.)
   * `a2mcp` = the okx.ai A2MCP paid listing (OKX-AI-FIRST-MOVER-W1). It settles USDT0 on
   * X Layer (`eip155:196`) via the OKX managed facilitator and ships DARK behind the
   * `OKX_AI_ENABLED` two-flag firewall — the flag decides whether the route mounts; THIS
   * flag decides whether the tool is eligible for the okx.ai listing (equities + knowledge
   * excluded). The listed tool set DERIVES from this field — see `okxA2mcpTools()`.
   * `acp` = the Virtuals ACP untokenized-seller offerings (P1-ACP-SELLER-SEED). Same two-flag
   * shape: `ACP_ENABLED` decides whether the seller worker starts; THIS flag decides which tools
   * are offered. The offering set DERIVES from this field — see `acpChannelTools()` + offerings.ts.
   */
  channels: { mcp: boolean; httpX402: boolean; bot: boolean; webhook: boolean; a2mcp: boolean; acp: boolean };
  /**
   * Webhook event type this feature emits, if any. CONSUMED server-side to derive
   * webhook-api's VALID_EVENTS (FEATURE-PARITY-CHANNELS-W1 CH1 — the SoT for the
   * webhook event set). NB: the TG-bot COMMAND name is deliberately NOT a registry
   * field — a command name is a bot-UX decision, not a universal feature property
   * /capabilities consumers need; the registry owns the WHAT (channel reach), the
   * bot owns the HOW (command name), the drift canary enforces no-drift (A1).
   */
  webhookEvent?: string;
  /** Quota model (see QuotaUnit). */
  quota: { unit: QuotaUnit; holdFree: boolean };
  /** x402 pay-per-call pricing in USD. `null` = not yet priced. */
  x402: { basePriceUsd: number; perUnitUsd?: number } | null;
  /** Key into tool-descriptions.ts (resolved by DESCRIPTIONS below). */
  descriptionRef: string;
  /** SCAN-RANKBY-W1: optional selection-lens advertisement (e.g. scan_trade_calls.rankBy). */
  lenses?: CapabilityLenses;
  enabled: boolean;
  /**
   * NAV-PLATFORM-GENERATOR-W1 (A4): whether this tool appears on PUBLIC brand surfaces —
   * the nav Platform ▸ Tools mega-menu + the /tools index page. Default `true` (undefined ==
   * listed). Set `false` to keep a LIVE tool OUT of public marketing copy WITHOUT disabling
   * it: `tools/list` and the GET /capabilities projection are UNCHANGED by this field
   * (it is deliberately NOT projected — see projectCapabilities). This is orthogonal to
   * `enabled` (liveness) and `channels` (per-channel reach): it governs discovery/listing
   * only. Equities are held here per the standing "equities public-copy HOLD" — flip to
   * `true` (or delete) and they resurface across nav + /tools in one edit. Consumed by
   * `publicToolNames()` → nav-manifest.ts + the /tools generator.
   */
  publicListing?: boolean;
  /**
   * SCAN-MARKET-REGIMES-LOCAL-MODE-W1: where this tool can SERVE. `'any'` = both backends — the hosted
   * server (Postgres) and a local install (no `DATABASE_URL`, SQLite). `'hosted'` = it depends on
   * state only the hosted server has, so a local install REFUSES it at the pipeline's admission stage
   * (`code:'hosted_only'`, 501, 0 DB statements, 0 quota) instead of leaking the backend error the tool
   * would throw. Required, so a new row is a compile error until it decides. Orthogonal to `enabled`
   * and `channels`: the tool is still LISTED locally — `tools/list` and /capabilities are unchanged by
   * this field (deliberately NOT projected — see projectCapabilities).
   */
  residency: 'any' | 'hosted';
  /**
   * SR-ZONES-W2 §0.3: the tool is in Beta. Every public surface projects the ` (Beta)` mark (BETA_SUFFIX) from this
   * ONE flag: the served description (`servedDescription` → tools/list, GET /capabilities, the /tools cards, llms-full,
   * lobehub `api[]`), the tools/list title (the `createServer` registration loop), and the label on the nav, /tools,
   * the docs heading and the llms lists (`publicToolEntries`). Marking a tool, or graduating it, is a one-flag edit.
   * Absent = not in Beta. The description constants themselves never carry the mark.
   */
  beta?: boolean;
}

/** SR-ZONES-W2 §0.3: the mark every public text of a Beta tool ends with. */
export const BETA_SUFFIX = ' (Beta)';

/** `text` with the Beta mark when `beta` is true — the ONE composition rule. Idempotent: never marked twice. */
export function betaMarked(text: string, beta: boolean | undefined): string {
  return beta === true && !text.endsWith(BETA_SUFFIX) ? text + BETA_SUFFIX : text;
}

/** descriptionRef → canonical description string (descriptions stay in tool-descriptions.ts). */
const DESCRIPTIONS: Record<string, string> = {
  TRADE_CALL_DESCRIPTION,
  SCAN_FUNDING_ARB_DESCRIPTION,
  GET_MARKET_REGIME_DESCRIPTION,
  SCAN_TRADE_CALLS_DESCRIPTION,
  SEARCH_KNOWLEDGE_DESCRIPTION,
  CHAT_KNOWLEDGE_DESCRIPTION,
  GET_EQUITY_CALL_DESCRIPTION,
  GET_EQUITY_REGIME_DESCRIPTION,
  GET_TRACK_RECORD_DESCRIPTION,
  SCAN_MARKET_REGIMES_DESCRIPTION,
  PRE_TRADE_CHECK_DESCRIPTION,
  GET_SR_ZONES_DESCRIPTION,
};

/**
 * The registry — ONE entry per canonical tool, populated from CURRENT reality
 * (verified live @ FEATURE-REGISTRY-SOT-W1 Step-0, 2026-06-08). Channel flags reflect
 * TODAY; scanner/equity x402 are `null` (pricing deferred to a follow-up, pending $/unit).
 */
const FEATURE_REGISTRY_LITERAL = [
  {
    name: 'get_trade_call',
    aliases: ['get_trade_signal'],
    channels: { mcp: true, httpX402: true, bot: true, webhook: true, a2mcp: true, acp: true },
    webhookEvent: 'trade_call',
    // R-A: every verdict is one metered call. HOLD is a verdict, not a freebie.
    quota: { unit: 'per-call', holdFree: false },
    x402: { basePriceUsd: 0.02 },
    descriptionRef: 'TRADE_CALL_DESCRIPTION',
    enabled: true,
    residency: 'any',
  },
  {
    name: 'get_market_regime',
    aliases: [],
    channels: { mcp: true, httpX402: true, bot: true, webhook: true, a2mcp: true, acp: false },
    webhookEvent: 'regime_shift',
    quota: { unit: 'per-call', holdFree: false },
    x402: { basePriceUsd: 0.02 },
    descriptionRef: 'GET_MARKET_REGIME_DESCRIPTION',
    enabled: true,
    residency: 'any',
  },
  {
    name: 'scan_funding_arb',
    aliases: [],
    // BOT-FUNDING-SOT-W1 (2026-06-15): exposed on the TG bot (/funding) — the
    // bot's command surface FOLLOWS this flag (capabilities → BOT_TOOL_SURFACE).
    // webhook stays false (no scan_funding_arb webhookEvent defined).
    channels: { mcp: true, httpX402: true, bot: true, webhook: false, a2mcp: true, acp: true },
    quota: { unit: 'per-call', holdFree: false },
    x402: { basePriceUsd: 0.01 },
    descriptionRef: 'SCAN_FUNDING_ARB_DESCRIPTION',
    enabled: true,
    residency: 'any',
  },
  {
    name: 'scan_trade_calls',
    aliases: [],
    // FEATURE-PARITY-CHANNELS-W1 CH1: the scanner now reaches the webhook
    // (scheduled scan_digest) + bot (/scan pull + /scanwatch push) channels —
    // flipping these two flags is what makes /scan appear on both push channels.
    channels: { mcp: true, httpX402: true, bot: true, webhook: true, a2mcp: true, acp: true },
    webhookEvent: 'scan_digest',
    // R-G: charge per RETURNED verdict, HOLD rows included — otherwise a scan is the
    // free-HOLD loophole that re-opens everything R-A closes.
    quota: { unit: 'per-verdict', holdFree: false },
    // OPS-X402-PRICING-EXPANSION-W1: FLAT $0.02/scan. x402 declares the price in the
    // 402 BEFORE the tool runs, so it CANNOT bill per-result — the per-result
    // max(1, non-HOLD) rule is the FREE-quota rail ONLY (supersedes the earlier per-unit proposal).
    x402: { basePriceUsd: 0.02 },
    descriptionRef: 'SCAN_TRADE_CALLS_DESCRIPTION',
    // SCAN-RANKBY-W1: advertise the universe-selection lens set (single source).
    lenses: { param: 'rankBy', values: [...RANK_BY_VALUES], aliases: { ...RANK_BY_ALIASES }, default: 'oi' },
    enabled: true,
    residency: 'any',
  },
  {
    // SCAN-MARKET-REGIMES-W1-V2 CH2 — the venue regime screener over CH1's bar-close snapshot.
    // Every flag is a decision (scripts/check-feature-registry-drift.mjs pins them):
    //   • mcp only. `httpX402: false` + `x402: null` — no HTTP route and no price yet; checks 2/3/6 hold.
    //   • `quota.unit: 'per-verdict'` — one unit per RETURNED row (max(1, returned)), the same rail
    //     `scan_trade_calls` bills on; non-matching coins are free.
    //   • NO `lenses` (V2 §0 Q5): `CapabilityLenses.default` is a required string and this tool's
    //     `rankBy` has no default; the closed set is declared by reference in tool-param-schema.ts
    //     (`SCAN_MARKET_REGIMES_PARAM_DECL.closedSets.rankBy`).
    //   • publicly listed (DOCS-MARKET-REGIME-SCREENER-W1): the docs partial, TOOL_LABELS, lobehub api[]
    //     and the count tests landed together. This row sits right after scan_trade_calls ON PURPOSE —
    //     registry order IS display order for the nav, the docs sidebar and /tools.
    name: 'scan_market_regimes',
    aliases: [],
    channels: { mcp: true, httpX402: false, bot: false, webhook: false, a2mcp: false, acp: false },
    quota: { unit: 'per-verdict', holdFree: false },
    x402: null,
    descriptionRef: 'SCAN_MARKET_REGIMES_DESCRIPTION',
    enabled: true,
    // SCAN-MARKET-REGIMES-LOCAL-MODE-W1: rows come from the hosted bar-close snapshot (regime_snapshots), which
    // only the hosted sampler writes. Locally the read leaked a raw SQLite error; now it is refused at admission.
    residency: 'hosted',
    publicListing: true,
  },
  {
    // DECISION-CALL-V1-W2 R6 — the pre-trade check (Prompt/pre-trade-check-contract.md).
    //   • DECISION-CALL-V1-W3: x402 $0.02 flat per SERVED call (a refusal never settles), on
    //     `/x402/pre_trade_check` (Bazaar-declared) and MCP pay-per-call; webhook and acp stay off.
    //   • OPS-A2MCP-PRE-TRADE-CHECK-W1: `a2mcp: true` — the same price on okx.ai, `/a2mcp/pre_trade_check`.
    //   • TG-CHECK-W1 CH1: `bot: true` — the Telegram bot's `/check` reaches it through this flag
    //     (`/capabilities` → the bot's capabilities map), never through a bot-side list.
    //   • `quota.unit: 'per-call'` — one unit per decision (a WAIT included); every refusal is unbilled.
    //   • `residency: 'hosted'` — the regime read is the hosted bar-close snapshot (regime_snapshots).
    //   • publicly listed (DOCS-PRE-TRADE-CHECK-LISTING-W1): the docs partial, TOOL_LABELS, lobehub api[]
    //     and the count tests landed together. This row sits right after scan_market_regimes ON PURPOSE —
    //     registry order IS display order for the nav, the docs sidebar and /tools.
    name: 'pre_trade_check',
    aliases: [],
    channels: { mcp: true, httpX402: true, bot: true, webhook: false, a2mcp: true, acp: false },
    quota: { unit: 'per-call', holdFree: false },
    x402: { basePriceUsd: 0.02 }, // DECISION-CALL-V1-W3: flat $0.02 per served call
    descriptionRef: 'PRE_TRADE_CHECK_DESCRIPTION',
    enabled: true,
    residency: 'hosted',
    publicListing: true,
  },
  {
    // SR-ZONES-W1 — support/resistance zones, facts only, Binance perpetuals.
    //   • `per-verdict`: one unit per SERVED timeframe (one `results` entry); an unserved timeframe and a call
    //     with none served are unbilled (src/tools/get-sr-zones.ts).
    //   • `residency: 'any'`: reads Binance candles only, no hosted state.
    // SR-ZONES-W2 — public as Beta: `publicListing: true` (nav, /tools, docs, llms, lobehub) and `beta: true` (every
    //     public surface ends ` (Beta)`). This row sits right after pre_trade_check ON PURPOSE — registry order IS
    //     display order for the nav, the docs sidebar, /tools and tools/list.
    //   • x402 $0.02 FLAT per call (`httpX402: true`, POST /x402/get_support_resistance_zones, Bazaar-declared): one price however
    //     many timeframes are served; a call that serves none is refused and never settles. bot, webhook, a2mcp and
    //     acp stay off; the per-verdict quota rail above is unchanged.
    name: 'get_support_resistance_zones',
    aliases: [],
    channels: { mcp: true, httpX402: true, bot: false, webhook: false, a2mcp: false, acp: false },
    quota: { unit: 'per-verdict', holdFree: false },
    x402: { basePriceUsd: 0.02 },
    descriptionRef: 'GET_SR_ZONES_DESCRIPTION',
    enabled: true,
    publicListing: true,
    beta: true,
    residency: 'any',
  },
  {
    name: 'get_equity_call',
    aliases: [],
    channels: { mcp: true, httpX402: true, bot: false, webhook: false, a2mcp: false, acp: false },
    // R-A parity. Path is dark (EQUITY_TOOLS_ENABLED default OFF) but must not carry a
    // second billing rule waiting to diverge the day it is switched on.
    quota: { unit: 'per-call', holdFree: false },
    x402: { basePriceUsd: 0.02 }, // OPS-X402-PRICING-EXPANSION-W1: flat $0.02/call (free rail unchanged)
    descriptionRef: 'GET_EQUITY_CALL_DESCRIPTION',
    enabled: true,
    publicListing: false, // equities public-copy HOLD (NAV-PLATFORM-GENERATOR-W1 A4) — live tool, kept off public nav/tools; flip to surface
    // SCAN-MARKET-REGIMES-LOCAL-MODE-W1 (Mr.1 ruling): 'any' is NOT a local-mode guarantee — needs Postgres (makeEquityPool, src/lib/equities/equity-store.ts:16); dark behind EQUITY_TOOLS_ENABLED.
    residency: 'any',
  },
  {
    name: 'get_equity_regime',
    aliases: [],
    channels: { mcp: true, httpX402: true, bot: false, webhook: false, a2mcp: false, acp: false },
    quota: { unit: 'per-call', holdFree: false },
    x402: { basePriceUsd: 0.02 }, // OPS-X402-PRICING-EXPANSION-W1: flat $0.02/call (free rail unchanged)
    descriptionRef: 'GET_EQUITY_REGIME_DESCRIPTION',
    enabled: true,
    publicListing: false, // equities public-copy HOLD (NAV-PLATFORM-GENERATOR-W1 A4) — live tool, kept off public nav/tools; flip to surface
    // SCAN-MARKET-REGIMES-LOCAL-MODE-W1 (Mr.1 ruling): 'any' is NOT a local-mode guarantee — needs Postgres (makeEquityPool, src/lib/equities/equity-store.ts:16); dark behind EQUITY_TOOLS_ENABLED.
    residency: 'any',
  },
  {
    name: 'chat_knowledge',
    aliases: [],
    channels: { mcp: true, httpX402: false, bot: false, webhook: false, a2mcp: false, acp: false },
    quota: { unit: 'rate-limited', holdFree: false }, // limiter: src/lib/chat-rate-limit.ts (token/usage, NOT 100/mo call-quota)
    x402: null,
    descriptionRef: 'CHAT_KNOWLEDGE_DESCRIPTION',
    enabled: true,
    // SCAN-MARKET-REGIMES-LOCAL-MODE-W1 (Cowork Q1): locally it can never return a grounded answer — no
    // ANTHROPIC_API_KEY means StubLLMProvider, the npm tarball ships no dist/knowledge/, and chat_usage_monthly is
    // created only in startHttp(). A wave that ships the bundle may flip this back to 'any'.
    residency: 'hosted',
  },
  {
    name: 'search_knowledge',
    aliases: [],
    channels: { mcp: true, httpX402: false, bot: false, webhook: false, a2mcp: false, acp: false },
    quota: { unit: 'rate-limited', holdFree: false }, // limiter: src/lib/chat-rate-limit.ts (token/usage, NOT 100/mo call-quota)
    x402: null,
    descriptionRef: 'SEARCH_KNOWLEDGE_DESCRIPTION',
    enabled: true,
    residency: 'any',
  },
  {
    // DEV-TRACK-RECORD-TOOL-PARITY-W1 CH2 — the track record on the tools channel.
    //
    // Every flag below is pinned by `scripts/check-feature-registry-drift.mjs --check`, so
    // the values are decisions, not defaults:
    //   • `httpX402: false` — HTTP_TOOLS (x402-http-routes.ts) is a hand-maintained,
    //     deliberately alias-keyed literal that check 3 asserts equals the registry's
    //     httpX402 set. A `true` here without an HTTP route is drift.
    //   • `x402: null` — check 2 requires TOOL_PRICING keys for every priced feature. This
    //     reads a cached aggregate and calls no exchange; it is the cheapest call on the
    //     surface, and pricing the proof of the track record would be self-defeating.
    //   • no `webhookEvent`, `webhook: false` — check 5 derives the webhook VALID_EVENTS set
    //     from this field. An aggregate has no event to emit.
    //   • `a2mcp: false` — check 6 requires an a2mcp tool to be priced AND httpX402.
    //   • `acp: false` — every channels.acp tool needs exactly one offerings.ts entry.
    //   • `bot: false` — the TG bot's command surface FOLLOWS this flag; a bot command is a
    //     separate UX decision and a separate repo.
    //
    // `quota.unit: 'rate-limited'` mirrors the knowledge tools: not metered against the
    // 100/mo call quota. `call-class.ts` derives UNMETERED_TOOLS from this via toolsOnAxis,
    // so there is no parallel hand-kept list to update.
    //
    // `publicListing: false` is a SCOPE boundary, not a judgement on the tool. publicToolNames()
    // feeds the nav Platform ▸ Tools mega-menu, the /tools index and the docs outline, so a
    // `true` regenerates landing/** and docs/** — outside this wave's firewall. It does NOT
    // hide the tool: `tools/list` and /capabilities are unchanged by this field, so every
    // tools-only harness still gets it. Surfacing it on brand pages is a follow-up wave.
    name: 'get_track_record',
    aliases: [],
    channels: { mcp: true, httpX402: false, bot: false, webhook: false, a2mcp: false, acp: false },
    quota: { unit: 'rate-limited', holdFree: false },
    x402: null,
    descriptionRef: 'GET_TRACK_RECORD_DESCRIPTION',
    enabled: true,
    publicListing: false,
    residency: 'any',
  },
  // ARCH-MCP-CALL-PIPELINE-W1 CH2 (type-only, no data change): `as const satisfies` keeps every row a
  // FeatureSpec while exposing the literal names, so the tool-call pipeline's dispatch table is
  // exhaustive over THIS array at compile time (a registry row with no pipeline row is a tsc error).
] as const satisfies readonly FeatureSpec[];

/** The registry as every consumer has always typed it. Same rows, same order; a copy so the literal stays frozen. */
export const FEATURE_REGISTRY: FeatureSpec[] = [...FEATURE_REGISTRY_LITERAL];
/** The canonical tool names, as literals — the tool-call pipeline's dispatch table is exhaustive over these. */
export type RegistryToolName = (typeof FEATURE_REGISTRY_LITERAL)[number]['name'];
/** The alias names, as literals (`get_trade_signal`). */
export type RegistryAliasName = (typeof FEATURE_REGISTRY_LITERAL)[number]['aliases'][number];

/**
 * The description the server SERVES for a callable tool name — canonical or alias.
 *
 * ONE derivation, and it exists because there were two. `src/index.ts` registered the alias as
 * `TRADE_CALL_DESCRIPTION + TRADE_CALL_ALIAS_SUFFIX` while `projectCapabilities()` spread the
 * BASE description onto every alias, so the two public description surfaces disagreed about
 * `get_trade_signal`: measured 2026-08-24, `tools/list` served 488 chars carrying
 * *"Prefer get_trade_call for new integrations."* and `GET /capabilities` served 346 without it.
 * The alias hint is the entire steering signal `TDQS-RELATIONAL-DEFECTS-W1` shipped, and exactly
 * one of the two surfaces carried it.
 *
 * So the composition rule lives HERE, once, and `index.ts`, `projectCapabilities()` and the
 * lockstep canary all project from this. A second copy of this expression is the defect that
 * produced the divergence — the canary that guards it must not itself re-derive it.
 *
 * @param nameOrAlias a callable tool name
 * @returns the served description, or `undefined` for an unknown / description-less tool
 */
export function servedDescription(nameOrAlias: string): string | undefined {
  const f = getFeature(nameOrAlias);
  if (!f) return undefined;
  const base = DESCRIPTIONS[f.descriptionRef];
  if (base == null) return undefined;
  // An ALIAS carries the steering suffix; the canonical name does not. A Beta tool's text ends with the mark
  // (SR-ZONES-W2 §0.3), after any alias suffix, so every surface projecting from here carries it.
  return betaMarked(f.name === nameOrAlias ? base : base + TRADE_CALL_ALIAS_SUFFIX, f.beta);
}

/** SR-ZONES-W2: true when `nameOrAlias` resolves to a feature flagged `beta: true`. */
export function isBetaTool(nameOrAlias: string): boolean {
  return getFeature(nameOrAlias)?.beta === true;
}

/**
 * Every callable name → the description the server serves for it, canonical and alias alike.
 * The lockstep canary compares `lobehub-manifest.json` `api[]` against exactly this map.
 * Disabled features are omitted, matching `tools/list` and `projectCapabilities()`.
 */
export function servedDescriptions(): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of FEATURE_REGISTRY) {
    if (!f.enabled) continue;
    for (const n of [f.name, ...f.aliases]) {
      const d = servedDescription(n);
      if (d != null) out.set(n, d);
    }
  }
  return out;
}

/** Resolve a tool name OR alias to its FeatureSpec — closes the canonical-key gap. */
export function getFeature(nameOrAlias: string): FeatureSpec | undefined {
  return FEATURE_REGISTRY.find((f) => f.name === nameOrAlias || f.aliases.includes(nameOrAlias));
}

/** Every live MCP tool NAME (canonical + aliases) — must equal the live `tools/list` set. */
export function allToolNames(): string[] {
  return FEATURE_REGISTRY.flatMap((f) => [f.name, ...f.aliases]);
}

/**
 * NAV-PLATFORM-GENERATOR-W1 (A4) — canonical tool names eligible for PUBLIC brand surfaces
 * (nav Platform ▸ Tools + /tools index), in registry order. Membership rule lives HERE (the
 * SoT): ENABLED and not `publicListing: false`. Aliases are excluded by construction (only
 * `f.name`). This is the ONE derivation both nav-manifest.ts and the /tools generator project
 * from — flipping an equity's `publicListing` (or adding a tool) updates every public surface.
 * NB: independent of `tools/list` (all enabled tools, incl. equities + the alias) and of the
 * /capabilities projection (unchanged) — a listing decision, not a liveness/reach decision.
 */
export function publicToolNames(): string[] {
  return FEATURE_REGISTRY.filter((f) => f.enabled && f.publicListing !== false).map((f) => f.name);
}

/**
 * The webhook event types — the `webhookEvent` of every ENABLED webhook-flagged
 * feature, in registry order. The SINGLE SoT for webhook-api's VALID_EVENTS
 * (FEATURE-PARITY-CHANNELS-W1 CH1): retires the hand-maintained 2nd list, so
 * adding a future webhook tool needs only a registry row. The drift canary (CH5)
 * asserts the live VALID_EVENTS equals this set.
 */
export function webhookEventTypes(): string[] {
  return FEATURE_REGISTRY
    .filter((f) => f.enabled && f.channels.webhook && f.webhookEvent)
    .map((f) => f.webhookEvent as string);
}

/**
 * The tools eligible for Virtuals ACP offerings — the `channels.acp` of every ENABLED feature,
 * in registry order. SoT for the ACP offering set (P1-ACP-SELLER-SEED): offerings.ts must cover
 * this set, and a coverage canary fails the build if a `channels.acp` tool has no offering.
 * Mirrors okxA2mcpTools() / webhookEventTypes().
 */
export function acpChannelTools(): string[] {
  return FEATURE_REGISTRY.filter((f) => f.enabled && f.channels.acp).map((f) => f.name);
}

/** One public-safe descriptor per CALLABLE tool name (canonical + each alias). */
export interface PublicCapability {
  /** The callable tool name (a canonical name OR an alias). */
  name: string;
  /** The canonical name this resolves to (== name for canonical entries). */
  canonical: string;
  channels: { mcp: boolean; httpX402: boolean; bot: boolean; webhook: boolean; a2mcp: boolean; acp: boolean };
  quota: { unit: QuotaUnit; holdFree: boolean };
  x402: { basePriceUsd: number; perUnitUsd?: number } | null;
  description: string;
  /** SCAN-RANKBY-W1: selection-lens set when the tool advertises one (e.g. rankBy). */
  lenses?: CapabilityLenses;
  /**
   * REGIME-15M-SERVE-W1 CH2: the `timeframe` values the tool admits, ordered by bar duration — projected from
   * `TOOL_ADMISSION_TIMEFRAMES`, the set the pipeline refuses outside of. Omitted when the tool has no
   * single-timeframe admission. An alias carries its canonical's.
   */
  timeframes?: string[];
  enabled: boolean;
}

/** One admission set, ordered by bar duration (finest first). A value with no interval is a declaration bug: refuse loudly. */
function byDuration(set: readonly string[]): string[] {
  const ms = (tf: string): number => {
    const v = intervalMsFor(tf);
    if (v === null) throw new Error(`[feature-registry] admission timeframe '${tf}' has no interval (candle-guard TF_INTERVAL_MS)`);
    return v;
  };
  return [...set].sort((a, b) => ms(a) - ms(b));
}

/**
 * PUBLIC-SAFE projection for GET /capabilities. ONE entry per callable name
 * (canonical + each alias) so a consumer can look up any name it might call.
 * Emits ONLY public fields — no internal quota keys, no `outcome_*` /
 * `eligible_non_hold`, no `descriptionRef`, no handler refs.
 */
export function projectCapabilities(): { tools: PublicCapability[] } {
  const tools: PublicCapability[] = [];
  for (const f of FEATURE_REGISTRY) {
    if (!f.enabled) continue;
    const admission = TOOL_ADMISSION_TIMEFRAMES[f.name as RegistryToolName];
    const base = {
      canonical: f.name,
      channels: f.channels,
      quota: { unit: f.quota.unit, holdFree: f.quota.holdFree },
      x402: f.x402,
      description: DESCRIPTIONS[f.descriptionRef] ?? '',
      // SCAN-RANKBY-W1: surface the lens set (omitted when the tool has none).
      ...(f.lenses ? { lenses: f.lenses } : {}),
      ...(admission ? { timeframes: byDuration(admission) } : {}),
      enabled: f.enabled,
    };
    // NPM-PUBLISH-v1.28.1-W1: the description is per-NAME, not per-feature, because an alias
    // carries the steering suffix and its canonical does not. Spreading `...base` onto every
    // alias is what made GET /capabilities serve `get_trade_signal` at 346 chars WITHOUT
    // "Prefer get_trade_call for new integrations." while tools/list served 488 WITH it —
    // measured live 2026-08-24. Project each name through `servedDescription`, which owns the
    // rule; `base.description` stays as the fallback so an unresolvable name degrades exactly
    // as before rather than to undefined.
    tools.push({ name: f.name, ...base, description: servedDescription(f.name) ?? base.description });
    for (const alias of f.aliases) {
      tools.push({ name: alias, ...base, description: servedDescription(alias) ?? base.description });
    }
  }
  return { tools };
}
