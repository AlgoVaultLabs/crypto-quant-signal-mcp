/**
 * Bazaar discovery metadata for AlgoVault's paid x402 MCP tools.
 * (X402-CDP-BAZAAR-DISCOVERY-W1)
 *
 * The CDP x402 Bazaar catalogs a route the first time a real settle completes
 * through the CDP Facilitator with accepted discovery-extension metadata. CDP's
 * semantic search ranks by buyer reach + transaction volume + recency +
 * METADATA QUALITY (rich descriptions, input/output schemas, examples) — so the
 * declarations below are outcome-framed for autonomous-agent discovery, never
 * bare endpoint names.
 *
 * DATA INTEGRITY (THE LAW): descriptions/examples expose ONLY public PFE framing.
 * No `outcome_return_pct`, Phase-E, or internal-wave tokens — enforced by
 * `assertNoBazaarLeak()` at declaration time + a CI test.
 *
 * Scope: ONLY the 402-GATED tools are declared here — the `HTTP_TOOLS` allow-list
 * (`get_trade_signal` / `scan_funding_arb` / `get_market_regime` / `scan_trade_calls` /
 * `get_equity_call` / `get_equity_regime` / `pre_trade_check` / `get_support_resistance_zones`; OPS-X402-PRICING-EXPANSION-W1
 * grew this 3→6, DECISION-CALL-V1-W3 to 7, SR-ZONES-W2 to 8).
 * `get_trade_call` is intentionally FREE (North Star: free-tier generosity) and is
 * therefore NOT discoverable — confirmed by Cowork (A2, 2026-05-29).
 * NOTE (FEATURE-REGISTRY-SOT-W1 CH3): `TOOL_PRICING` now ALSO carries a canonical
 * `get_trade_call` price KEY so a *voluntary* canonical-name x402 proof can verify, but
 * that is price-RESOLUTION only — `get_trade_call` remains OUT of `HTTP_TOOLS` (not gated)
 * and OUT of `BAZAAR_ROUTES` (not discoverable). "402-gated" ≠ "has a TOOL_PRICING key".
 *
 * Input schemas mirror the live zod schemas in src/index.ts; output examples
 * mirror the live public response shapes (probed 2026-05-29, leak-verified).
 * `pre_trade_check` is the exception that cannot drift: its input schema PROJECTS from the
 * param declaration its zod schema also projects from (DECISION-CALL-V1-W3).
 */
import { declareDiscoveryExtension } from '@x402/extensions/bazaar';
import { PROMOTED_VENUE_IDS } from './capabilities.js';
import { PUBLIC_VENUE_IDS, PRE_TRADE_CHECK_PARAM_DECL, SR_ZONES_TIMEFRAMES, SR_ZONES_VENUES, REGIME_TIMEFRAMES } from './tool-param-schema.js';
import { betaMarked, isBetaTool } from './feature-registry.js';
// OPS-AUDIT-REMEDIATION-HIGH-W3 CH2 (SEC-02): the ONE coin identity, stamped on every REST twin below.
import { COIN_PATTERN } from './coin-identity.js';
import {
  PARAM_DESC_PRE_TRADE_COIN,
  PARAM_DESC_PRE_TRADE_SIDE,
  PARAM_DESC_PRE_TRADE_SIZE_USD,
  PARAM_DESC_PRE_TRADE_HOLD_HOURS,
  PARAM_DESC_PRE_TRADE_TIMEFRAME,
  PARAM_DESC_PRE_TRADE_EXCHANGES,
  PARAM_DESC_PRE_TRADE_LEVERAGE,
  PARAM_DESC_PRE_TRADE_STOP_PCT,
  PARAM_DESC_PRE_TRADE_TARGET_PCT,
  PARAM_DESC_PRE_TRADE_EQUITY_USD,
  PARAM_DESC_PRE_TRADE_ORDER_TYPE,
  PARAM_DESC_PRE_TRADE_RULES,
  PRE_TRADE_RULE_PARAM_DESC,
  PARAM_DESC_SR_ZONES_COIN,
  PARAM_DESC_SR_ZONES_TIMEFRAMES,
  PARAM_DESC_SR_ZONES_VENUE,
} from '../tool-descriptions.js';

/**
 * Tokens that must never appear in any public Bazaar description/example.
 * Lower-cased substring match. Mirrors the Data-Integrity "internal-only" set.
 */
export const FORBIDDEN_BAZAAR_TOKENS: readonly string[] = [
  'outcome_return_pct',
  'outcome_price',
  'phase e',
  'phase-e',
  'outcome wr',
  'outcome win',
  'internal-only',
] as const;

/**
 * Every venue this PUBLIC LISTING advertises. DOCS-PARAM-SCHEMA-PROJECTION-W1 made this a
 * projection instead of a hand-typed copy that called itself a mirror; DOCS-SUPPORT-ANSWERS-AND-
 * PUBLIC-VENUE-SCOPE-W1 pointed it at the PUBLIC set rather than the declared one.
 *
 * The bazaar is a discovery surface an agent shops from, so it must advertise what the API will
 * actually accept. Listing a venue the tool then rejects with `-32602` is a worse failure here
 * than in the docs: nobody is reading it, so nobody reports it.
 */
const VENUE_ENUM = PUBLIC_VENUE_IDS;

export interface BazaarRouteSpec {
  toolName: string;
  /** The tool's name for people, read by `/openapi.json` alone (OPS-X402-OPENAPI-W1). Public words: Mr.1 approves them. */
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Input example — must validate against `inputSchema` (strict). */
  example: Record<string, unknown>;
  output: { example: unknown };
}

/** JSON-Schema keywords a param declaration may carry, copied through unchanged. The declaration's own
 *  keys (`type`, `required`, `values`, `upperCased`) are mapped below or dropped. */
const DECL_SCHEMA_KEYWORDS = [
  'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'minItems', 'maxItems', 'uniqueItems', 'default',
] as const;

/**
 * A Bazaar `inputSchema` PROJECTED from a tool's param declaration (DECISION-CALL-V1-W3) — the object
 * its served zod schema also projects from, so the two cannot drift; `tests/unit/
 * pre-trade-check-bazaar-parity.test.ts` holds this equal to the served `tools/list` schema.
 *
 * `values` becomes `enum` (on the items, for a `string[]`), `required: true` joins `required`, and
 * every schema keyword is copied — `uniqueItems` included, which zod's JSON Schema cannot express (the
 * handler refuses a repeat, and on this rail ajv refuses it before the payment is claimed). A param
 * with no `default` gets none: `exchanges` absent means "every venue the tool prices".
 */
function projectParamDecl<K extends string>(
  decl: Readonly<Record<K, Readonly<Record<string, unknown>>>>,
  descriptions: Readonly<Record<K, string>>,
  propertyDescriptions?: Readonly<Partial<Record<K, Readonly<Record<string, string>>>>>,
): Record<string, unknown> {
  const properties: Record<string, Record<string, unknown>> = {};
  const required: string[] = [];
  for (const key of Object.keys(decl) as K[]) {
    const p = decl[key];
    let prop: Record<string, unknown>;
    if (p.type === 'object') {
      // An object param (`rules`, DECISION-CALL-V2-W1): its properties project the same way, closed to unknown keys.
      const nested = projectParamDecl(
        p.properties as Readonly<Record<string, Readonly<Record<string, unknown>>>>,
        (propertyDescriptions?.[key] ?? {}) as Readonly<Record<string, string>>,
      );
      prop = { type: 'object', properties: nested.properties, additionalProperties: false };
      if ((nested.required as string[]).length) prop.required = nested.required;
    } else {
      const values = Array.isArray(p.values) ? { enum: [...(p.values as readonly string[])] } : {};
      prop = p.type === 'string[]'
        ? { type: 'array', items: { type: 'string', ...values } }
        : { type: p.type, ...values };
      for (const kw of DECL_SCHEMA_KEYWORDS) if (kw in p) prop[kw] = p[kw];
    }
    prop.description = descriptions[key];
    properties[key] = prop;
    if (p.required === true) required.push(key);
  }
  return { type: 'object', properties, required, additionalProperties: false };
}

/** The served parameter copy — the strings `PRE_TRADE_CHECK_SCHEMA` describes with. Keyed on the
 *  declaration, so a parameter added without a description does not compile. */
const PRE_TRADE_CHECK_PARAM_DESC: Readonly<Record<keyof typeof PRE_TRADE_CHECK_PARAM_DECL, string>> = {
  coin: PARAM_DESC_PRE_TRADE_COIN,
  side: PARAM_DESC_PRE_TRADE_SIDE,
  sizeUsd: PARAM_DESC_PRE_TRADE_SIZE_USD,
  holdHours: PARAM_DESC_PRE_TRADE_HOLD_HOURS,
  timeframe: PARAM_DESC_PRE_TRADE_TIMEFRAME,
  exchanges: PARAM_DESC_PRE_TRADE_EXCHANGES,
  leverage: PARAM_DESC_PRE_TRADE_LEVERAGE,
  stopPct: PARAM_DESC_PRE_TRADE_STOP_PCT,
  targetPct: PARAM_DESC_PRE_TRADE_TARGET_PCT,
  equityUsd: PARAM_DESC_PRE_TRADE_EQUITY_USD,
  orderType: PARAM_DESC_PRE_TRADE_ORDER_TYPE,
  rules: PARAM_DESC_PRE_TRADE_RULES,
};

/** The parameter names that carry a coin identity on any twin (scan's `coins` is an array of them). */
const COIN_PARAM_NAMES: ReadonlySet<string> = new Set(['coin', 'coins', 'symbol', 'asset']);

/**
 * OPS-AUDIT-REMEDIATION-HIGH-W3 CH2 (SEC-02): every coin/asset property of every REST twin carries the
 * ONE coin identity as its JSON-Schema `pattern` — the same `pattern` the SDK serves on tools/list for
 * the zod `.regex(COIN_RE)`. This schema is also the REST input validator (`validatorFor` compiles it with
 * Ajv), so the pattern is enforced on `/x402/<tool>`, not merely advertised. It is stamped by NAME in this
 * one place, so a twin added later, hand-written or projected from a declaration (`pre_trade_check`),
 * cannot miss it. Returns the same object.
 */
function stampCoinPatterns<T extends Record<string, BazaarRouteSpec>>(routes: T): T {
  for (const spec of Object.values(routes)) {
    const props = (spec.inputSchema.properties ?? {}) as Record<string, Record<string, unknown>>;
    for (const [name, prop] of Object.entries(props)) {
      if (!COIN_PARAM_NAMES.has(name)) continue;
      const target = prop.type === 'array' ? (prop.items as Record<string, unknown> | undefined) : prop;
      if (target && target.type === 'string') target.pattern = COIN_PATTERN;
    }
  }
  return routes;
}

/**
 * The longest `resource.description` Coinbase accepts, in characters. Its facilitator refuses to verify or settle a payment
 * whose text is longer, so a tool over this cannot be paid for through it.
 * Source: https://docs.cdp.coinbase.com/x402/seller/get-discovered (OPS-X402-COINBASE-TEXT-LIMIT-W1).
 * Held by tests/x402-bazaar-forward-stability.test.ts (every declared text) and tests/x402-http-routes.test.ts (every served page).
 */
export const BAZAAR_DESCRIPTION_MAX = 500;

/**
 * get_support_resistance_zones' payment-page text: the served text without its last-but-one sentence, which would take it over
 * BAZAAR_DESCRIPTION_MAX. Every sentence here stands word for word in GET_SR_ZONES_DESCRIPTION, and the ` (Beta)` mark is never
 * part of it (tests/unit/sr-zones-x402.test.ts).
 */
export const BAZAAR_SR_ZONES_DESCRIPTION =
  'Returns support and resistance zones for one coin on one venue\'s perpetuals, such as Binance, Bybit or OKX, for one to three timeframes. Read-only. Per timeframe: up to 3 support and 3 resistance zones, ranked outward from price, each with its low and high, distance from price, bars touched in the last 90, tests in the last 30, last touch, and whether it flipped between support and resistance after two closes through it. Use with get_trade_call or get_market_regime for the same coin.';

/**
 * The paid, discoverable tools. Keys MUST match TOOL_PRICING in x402.ts.
 */
export const BAZAAR_ROUTES: Record<string, BazaarRouteSpec> = stampCoinPatterns({
  get_trade_signal: {
    toolName: 'get_trade_signal',
    title: 'Composite Trade Call',
    description:
      'Returns a composite BUY / SELL / HOLD verdict for a perpetual-futures market across major CEX and perp-DEX venues, with a 0–100 confidence score, market regime, live price, and multi-factor reasoning (funding-rate, open-interest change, 24h volume, trend persistence, breakout state). Read-only, informational only. Verdict accuracy is auditable via a Merkle-anchored, on-chain track record on Base. Use when an agent needs a single verdict for one market; for many markets use `scan_trade_calls`.',
    inputSchema: {
      type: 'object',
      properties: {
        coin: { type: 'string', maxLength: 20, description: 'Asset symbol, e.g. BTC, ETH, SOL, XRP.' },
        timeframe: {
          type: 'string',
          enum: ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d'],
          default: '15m',
          description: 'Candle timeframe for the verdict.',
        },
        exchange: {
          type: 'string',
          enum: [...VENUE_ENUM],
          default: 'BINANCE',
          description: 'Derivatives venue to evaluate.',
        },
        includeReasoning: { type: 'boolean', default: true, description: 'Include human-readable reasoning.' },
      },
      required: ['coin'],
      additionalProperties: false,
    },
    example: { coin: 'BTC', timeframe: '4h', exchange: 'BINANCE', includeReasoning: true },
    output: {
      example: {
        call: 'BUY',
        confidence: 72,
        price: 73737.9,
        indicators: {
          funding_rate: 0.0000635,
          funding_state: 'NORMAL',
          oi_change_pct: 1.4,
          volume_24h: 9799352510,
          trend_persistence: 'HIGH',
          breakout_pending: 'ACTIVE',
        },
        regime: 'TRENDING_UP',
        reasoning: 'Trending regime with upward bias; funding mild; open interest building; breakout active.',
        coin: 'BTC',
        timeframe: '4h',
      },
    },
  },

  scan_funding_arb: {
    toolName: 'scan_funding_arb',
    title: 'Funding Arbitrage Scanner',
    description:
      'Returns a ranked list of cross-venue funding-rate arbitrage opportunities: in one call it scans hundreds of perpetual-futures pairs and surfaces those whose funding spread between venues exceeds a caller-set basis-point threshold. Each returns the per-venue funding rates, the best long/short venue pair, the spread in bps, the annualized capture, a conviction grade, and the next funding times. Read-only, informational only. Use when an agent is hunting market-neutral funding spreads.',
    inputSchema: {
      type: 'object',
      properties: {
        minSpreadBps: {
          type: 'number',
          minimum: 0,
          maximum: 10000,
          default: 5,
          description: 'Minimum funding spread to report, in basis points (0–10000).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          default: 10,
          description: 'Maximum ranked opportunities to return (1–200).',
        },
      },
      required: [],
      additionalProperties: false,
    },
    example: { minSpreadBps: 5, limit: 10 },
    output: {
      example: {
        opportunities: [
          {
            coin: 'BTC',
            rates: { BINANCE: 0.0000635, BYBIT: 0.000182 },
            bestArb: {
              longVenue: 'BINANCE',
              shortVenue: 'BYBIT',
              spreadBps: 11.9,
              annualizedPct: 104.2,
              direction: 'Long Binance / Short Bybit',
              urgency: 'SOON',
              rankScore: 78.4,
            },
            conviction: 'HIGH',
            nextFundingTimes: { BINANCE: 1780070400, BYBIT: 1780070400 },
          },
        ],
        scannedPairs: 230,
      },
    },
  },

  get_market_regime: {
    toolName: 'get_market_regime',
    title: 'Market Regime Classifier',
    description:
      'Returns a market-regime classification for a perpetual-futures market — the regime (e.g. TRENDING_UP / TRENDING_DOWN / RANGING) with a 0–100 confidence, ADX-based trend metrics (strength, slope), volatility state, price structure, and cross-venue funding sentiment — plus a plain-language summary of the regime. Read-only classifier, informational only. Use when an agent needs regime context before acting; for an actual BUY / SELL / HOLD verdict use `get_trade_signal`.',
    inputSchema: {
      type: 'object',
      properties: {
        coin: { type: 'string', maxLength: 20, description: 'Asset symbol, e.g. BTC, ETH, SOL.' },
        timeframe: {
          type: 'string',
          enum: [...REGIME_TIMEFRAMES],
          default: '4h',
          description: 'Candle timeframe for regime classification.',
        },
        exchange: {
          type: 'string',
          enum: [...VENUE_ENUM],
          default: 'HL',
          description: 'Derivatives venue to evaluate.',
        },
      },
      required: ['coin'],
      additionalProperties: false,
    },
    example: { coin: 'BTC', timeframe: '4h', exchange: 'BINANCE' },
    output: {
      example: {
        regime: 'TRENDING_UP',
        confidence: 65,
        metrics: {
          adx: 31.1,
          adx_interpretation: 'Strong trend',
          trend_strength: 'MODERATE',
          cross_venue_funding_sentiment: 'NEUTRAL',
        },
        suggestion: 'Moderate uptrend — favor trend-following; conservative-to-normal position sizing.',
        coin: 'BTC',
        timeframe: '4h',
      },
    },
  },

  // OPS-X402-PRICING-EXPANSION-W1: the 3 newly-priced tools (flat $0.02). Keys MUST
  // match HTTP_TOOLS + TOOL_PRICING (the canary asserts parity).
  scan_trade_calls: {
    toolName: 'scan_trade_calls',
    title: 'Market Scanner',
    description:
      'Returns the actionable BUY / SELL trade calls across the top-N perpetual-futures markets by open interest on a venue — each with a 0–100 confidence and the current market regime — so an agent can scan the whole board in one call instead of polling symbols one-by-one. HOLD markets are excluded by default; flat per-scan price. Read-only market scan, informational only. Use when an agent wants the best setups across many markets at once; for one specific market use `get_trade_signal`.',
    inputSchema: {
      type: 'object',
      properties: {
        topN: { type: 'integer', minimum: 1, maximum: 100, default: 20, description: 'How many top-open-interest markets to scan (1–100).' },
        timeframe: {
          type: 'string',
          enum: ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d'],
          default: '15m',
          description: 'Candle timeframe for each verdict.',
        },
        exchange: {
          type: 'string',
          enum: [...PROMOTED_VENUE_IDS], // OPS-SCAN-UNIVERSE-EXPAND-W1: derived from EXCHANGES (every promoted venue)
          default: 'BINANCE',
          description: 'Promoted derivatives venue to scan.',
        },
        minConfidence: { type: 'number', minimum: 0, maximum: 100, description: 'Drop non-HOLD calls below this confidence (0–100).' },
        includeHolds: { type: 'boolean', default: false, description: 'Append HOLD markets after the actionable calls.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 10, description: 'Maximum ranked calls to return (1–100).' },
      },
      required: [],
      additionalProperties: false,
    },
    example: { topN: 25, timeframe: '1h', exchange: 'BINANCE', limit: 10 },
    output: {
      example: {
        scanned: 25,
        eligible_non_hold: 2,
        holds: 23,
        errors: 0,
        partial: false,
        calls: [
          { coin: 'BTC', timeframe: '1h', exchange: 'BINANCE', call: 'BUY', confidence: 72, regime: 'TRENDING_UP' },
          { coin: 'SOL', timeframe: '1h', exchange: 'BINANCE', call: 'SELL', confidence: 64, regime: 'TRENDING_DOWN' },
        ],
      },
    },
  },

  get_equity_call: {
    toolName: 'get_equity_call',
    title: 'Equity Trade Call',
    description:
      'Daily-bar BUY / SELL / HOLD verdict for a US equity or ETF, with a 0–100 confidence, the current market regime, the multi-factor drivers behind the call, and the session it was computed for. Verdicts are precomputed each session from end-of-day bars.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', maxLength: 12, description: 'US equity/ETF ticker, e.g. AAPL, SPY, BRK.B (BRK-B also accepted).' },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
    example: { symbol: 'AAPL' },
    output: {
      example: {
        symbol: 'AAPL',
        call: 'BUY',
        confidence: 68,
        regime: 'TRENDING_UP',
        factors: ['price above rising 50-day average', 'positive momentum', 'low realized volatility'],
        as_of_session: '2026-06-06',
        universe_rank: 12,
      },
    },
  },

  get_equity_regime: {
    toolName: 'get_equity_regime',
    title: 'Equity Market Regime',
    description:
      'Daily market-regime classification for a US equity / ETF (defaults to SPY for the broad market): returns the regime with a 0–100 confidence and the session it was computed for, so an agent can pick a trend-following vs mean-reversion playbook before entering.',
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', maxLength: 12, description: 'US equity/ETF ticker; defaults to SPY (broad market).' },
      },
      required: [],
      additionalProperties: false,
    },
    example: { symbol: 'SPY' },
    output: {
      example: {
        symbol: 'SPY',
        regime: 'TRENDING_UP',
        confidence: 61,
        as_of_session: '2026-06-06',
      },
    },
  },

  // DECISION-CALL-V1-W3: the pre-trade check, flat $0.02 per served call. The description is verbatim
  // from `Prompt/pre-trade-check-contract.md` § Copy (Bazaar); the input schema PROJECTS from the param
  // declaration. The output example is a subset of the W2 shape snapshot's allowed keys, filled with
  // DECISION-CALL-V1-W2 AC5's measured live sample (BTC long $10,000, defaults) — no invented values.
  // DECISION-CALL-V2-W1: the description is v2's (`Prompt/pre-trade-check-contract-v2.md` § Copy, verbatim),
  // `rules` projects as a closed object, and the sample carries rule_version 2 — a call with no v2 input keeps
  // every other v1 value. EDGE-REGIME-PRETRADE-VOLATILE-W1: rule_version 3 (REGIME_VOLATILE retired); the
  // sample's TRENDING_UP regime, GO and empty reasons are what rule 3 gives the same inputs.
  pre_trade_check: {
    toolName: 'pre_trade_check',
    title: 'Pre-Trade Check',
    description:
      "Pre-trade check of a perpetual-futures order against the caller's own rules: each rule passes or fails with its numbers, then GO / CAUTION / WAIT with machine-readable reasons. Adds isolated liquidation distance per venue and whether it hits before the stop, fees, accuracy needed to break even over the hold, funding by venue and the market regime. Informational only: places no orders and holds no funds.",
    inputSchema: projectParamDecl(PRE_TRADE_CHECK_PARAM_DECL, PRE_TRADE_CHECK_PARAM_DESC, { rules: PRE_TRADE_RULE_PARAM_DESC }),
    example: { coin: 'BTC', side: 'long', sizeUsd: 10000, holdHours: 8 },
    output: {
      example: {
        coin: 'BTC',
        side: 'long',
        size_usd: 10000,
        hold_hours: 8,
        timeframe: '4h',
        decision: 'GO',
        reasons: [],
        best_venue: { exchange: 'BINANCE', est_cost_bps: 11, est_cost_usd: 11, capacity_usd: 11661490.66 },
        regime: { label: 'TRENDING_UP', confidence: 46, timeframe: '4h', source_exchange: 'BINANCE' },
        rule_version: 3,
      },
    },
  },

  // SR-ZONES-W2 CH3: support and resistance zones, flat $0.02 per served call. The description is the shorter
  // BAZAAR_SR_ZONES_DESCRIPTION, because the served one is over Coinbase's limit; its Beta mark still comes from the registry
  // flag, so graduating the tool is still a one-flag edit. The input schema is
  // the served tools/list schema built from the constants its zod schema reads (tests/unit/sr-zones-x402.test.ts holds
  // the two equal); it is also this route's validator, so a body tools/list refuses is refused here before any claim.
  // The output example is a subset of the documented production response (BTC 1d, 2026-11-16, served edges).
  get_support_resistance_zones: {
    toolName: 'get_support_resistance_zones',
    title: 'Support and Resistance Zones',
    description: betaMarked(BAZAAR_SR_ZONES_DESCRIPTION, isBetaTool('get_support_resistance_zones')),
    inputSchema: {
      type: 'object',
      properties: {
        coin: { type: 'string', minLength: 1, maxLength: 20, description: PARAM_DESC_SR_ZONES_COIN },
        timeframes: {
          type: 'array',
          items: { type: 'string', enum: [...SR_ZONES_TIMEFRAMES] },
          minItems: 1,
          maxItems: 3,
          description: PARAM_DESC_SR_ZONES_TIMEFRAMES,
        },
        venue: { type: 'string', enum: [...SR_ZONES_VENUES], description: PARAM_DESC_SR_ZONES_VENUE },
      },
      required: ['coin', 'timeframes'],
      additionalProperties: false,
    },
    example: { coin: 'BTC', timeframes: ['1d'] },
    output: {
      example: {
        coin: 'BTC',
        venue: 'BINANCE',
        price: 64340.8,
        results: [
          {
            timeframe: '1d',
            volume_vs_20: 1.59,
            flags: [],
            support: [
              {
                rank: 1, low: 62220, high: 63240, distance_pct: 1.71, members: 7,
                touch_bars_90: 1, tests_30: 1, last_touch: '2026-11-15T00:00:00.000Z', state: 'intact', broke_at: null, overlaps: [],
              },
            ],
            resistance: [
              {
                rank: 1, low: 75830, high: 76530, distance_pct: 17.86, members: 1,
                touch_bars_90: 20, tests_30: 3, last_touch: '2026-11-08T00:00:00.000Z', state: 'intact', broke_at: null, overlaps: [],
              },
            ],
          },
        ],
        unserved: [],
        timestamp: 1794819743,
      },
    },
  },
});

/**
 * Throws if any forbidden internal token leaks into a public Bazaar payload.
 * Fail-loud per Data-Integrity LAW. `ctx` identifies the offending route/field.
 */
export function assertNoBazaarLeak(payload: unknown, ctx: string): void {
  const haystack = JSON.stringify(payload ?? '').toLowerCase();
  for (const token of FORBIDDEN_BAZAAR_TOKENS) {
    if (haystack.includes(token)) {
      throw new Error(`[bazaar] Data-Integrity leak in ${ctx}: forbidden token "${token}"`);
    }
  }
}

/** Is this tool a paid, Bazaar-discoverable route? */
export function isDiscoverableTool(toolName: string): boolean {
  return Object.prototype.hasOwnProperty.call(BAZAAR_ROUTES, toolName);
}

/**
 * Public base host for the HTTP x402 resource endpoints — the Bazaar-discoverable
 * URLs. Overridable via env for Sepolia/staging; defaults to the live MCP host.
 */
export const X402_HTTP_BASE = process.env.X402_PUBLIC_BASE_URL || 'https://api.algovault.com';

/** Canonical HTTP x402 resource URL for a paid tool — the route the Bazaar lists. */
export function bazaarResourceUrl(toolName: string): string {
  return `${X402_HTTP_BASE}/x402/${toolName}`;
}

/** Public, outcome-framed description for a tool's HTTP resource (used on the 402 + Bazaar). */
export function bazaarRouteDescription(toolName: string): string | undefined {
  return BAZAAR_ROUTES[toolName]?.description;
}

/**
 * Build the `extensions` object for a tool's payment requirements, declaring the
 * CDP Bazaar discovery metadata. Returns `{}` for non-discoverable tools.
 * Runs the leak guard over the full declared extension (fail-loud).
 *
 * X402-BAZAAR-HTTP-REDECLARE-W1: switched from MCP-type (`info.input.type:"mcp"`)
 * to **HTTP body-discovery** (`DeclareBodyDiscoveryExtensionConfig`, `bodyType:"json"`).
 * The CDP public Bazaar catalog is HTTP-type only (live-verified: 0 of 41,559 resources
 * are `type:"mcp"`), so the MCP-typed declaration settled (`EXTENSION-RESPONSES:processing`)
 * but never listed. Same outcome-framed descriptions/schemas/examples are reused; the
 * resource identity is now the HTTP route URL (see `bazaarResourceUrl`). `method` is
 * omitted at declaration (the server extension sets it from the live POST request);
 * `description` rides on the 402 resource, not the discovery config.
 */
export function declareBazaarRoute(toolName: string): Record<string, unknown> {
  const spec = BAZAAR_ROUTES[toolName];
  if (!spec) return {};
  assertNoBazaarLeak({ d: spec.description, e: spec.example, o: spec.output }, `route ${toolName}`);
  const ext = declareDiscoveryExtension({
    bodyType: 'json',
    input: spec.example,
    inputSchema: spec.inputSchema,
    output: spec.output,
  });
  // The 3 x402 resource routes are POST. declareDiscoveryExtension strips `method`
  // (the SDK expects `bazaarResourceServerExtension.enrichDeclaration` to set it from
  // the live request inside the x402ResourceServer pipeline). Our Express 402 path
  // bypasses that pipeline, so bake method=POST here: the declared schema ALREADY
  // requires `method` (enum POST/PUT/PATCH) — without `info.input.method` the
  // declaration is self-inconsistent and CDP returns EXTENSION-RESPONSES: rejected.
  const bz = (ext as { bazaar?: { info?: { input?: { type?: string; method?: string } } } }).bazaar;
  if (bz?.info?.input && bz.info.input.type === 'http') {
    bz.info.input.method = 'POST';
  }
  assertNoBazaarLeak(ext, `declared extension ${toolName}`);
  return ext;
}
