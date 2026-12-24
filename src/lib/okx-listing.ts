/**
 * okx-listing.ts — one record per tool we sell on okx.ai. (OPS-A2MCP-PAYMENT-PAGE-W1 CH1)
 *
 * The payment page, the record OKX lists us by and the daily check of its public page all read this one, so they cannot
 * disagree. The names, texts and examples below are the ones Mr.1 approved (tests/fixtures/okx-listing-entries.json is a
 * copy of that file); any other word is his to approve. Price, address and inputs are never written here: they come from
 * the registry and from the schema a call is held to.
 *
 * This module only reads. It never writes to OKX.
 */
import { getFeature } from './feature-registry.js';
import { A2MCP_PREFIX, okxA2mcpPriceUsdt0 } from './okx-a2mcp-config.js';
import { BAZAAR_ROUTES, X402_HTTP_BASE } from './x402-bazaar.js';

/** A service as OKX's listing form takes it. */
export interface OkxListing {
  serviceType: 'A2MCP';
  serviceName: string;
  serviceDescription: string;
  /** In US dollars, as a plain number. */
  fee: string;
  endpoint: string;
  reqType: 'HTTP';
  /** OKX's tools call with GET when a record names no method. */
  method: 'POST';
  /** The schema `validateToolInput` enforces, by reference: copy it before changing anything. */
  inputSchema: Record<string, unknown>;
  /** A call the schema accepts, as compact JSON. */
  reqExample: string;
}

/** What no other source holds, by okx.ai tool. */
const WORDS: Record<string, Pick<OkxListing, 'serviceName' | 'serviceDescription' | 'reqExample'>> = {
  get_trade_call: {
    serviceName: 'Perp Trade-Call Verdict',
    serviceDescription:
      'Returns a composite BUY / SELL / HOLD verdict for a perpetual-futures market across major CEX and perp-DEX venues, with a 0–100 confidence score, market regime, live price, and multi-factor reasoning (funding-rate, open-interest change, 24h volume, trend persistence, breakout state). Read-only, informational only. Use when an agent needs a single verdict for one market.',
    reqExample: '{"coin":"BTC","timeframe":"4h","exchange":"BINANCE","includeReasoning":true}',
  },
  get_market_regime: {
    serviceName: 'Market Regime Read',
    serviceDescription:
      'Returns a market-regime classification for a perpetual-futures market — the regime (e.g. TRENDING_UP / TRENDING_DOWN / RANGING) with a 0–100 confidence, ADX-based trend metrics (strength, slope), volatility state, price structure, and cross-venue funding sentiment — plus a plain-language summary of the regime. Read-only classifier, informational only. Use when an agent needs regime context before acting.',
    reqExample: '{"coin":"BTC","timeframe":"4h","exchange":"BINANCE"}',
  },
  scan_trade_calls: {
    serviceName: 'Multi-Asset Trade-Call Scan',
    serviceDescription:
      'Returns the actionable BUY / SELL trade calls across the top-N perpetual-futures markets by open interest on a venue — each with a 0–100 confidence and the current market regime — so an agent can scan the whole board in one call instead of polling symbols one-by-one. HOLD markets are excluded by default. Read-only market scan, informational only. Use when an agent wants the best setups across many markets at once.',
    reqExample: '{"topN":25,"timeframe":"1h","exchange":"BINANCE","limit":10}',
  },
  scan_funding_arb: {
    serviceName: 'Funding-Rate Spread Scan',
    serviceDescription:
      'Returns a ranked list of cross-venue funding-rate arbitrage opportunities: in one call it scans hundreds of perpetual-futures pairs and surfaces those whose funding spread between venues exceeds a caller-set basis-point threshold. Each returns the per-venue funding rates, the best long/short venue pair, the spread in bps, the annualized capture, a conviction grade, and the next funding times. Read-only, informational only. Use when an agent is hunting market-neutral funding spreads.',
    reqExample: '{"minSpreadBps":5,"limit":10}',
  },
  pre_trade_check: {
    serviceName: 'Pre-Trade Check',
    serviceDescription:
      "Pre-trade check of a perpetual-futures order against the caller's own rules: each rule passes or fails with its numbers, then GO / CAUTION / WAIT with machine-readable reasons. Adds isolated liquidation distance per venue and whether it hits before the stop, fees, accuracy needed to break even over the hold, funding by venue and the market regime. Informational only: places no orders and holds no funds.",
    reqExample: '{"coin":"BTC","side":"long","sizeUsd":10000,"holdHours":8}',
  },
};

/**
 * The name a tool's inputs are declared and checked under: its own, or the alias that carries its schema (`get_trade_call`
 * is sold under `get_trade_signal`). `undefined` when neither is sold per call.
 */
export function okxHttpTool(tool: string): string | undefined {
  return [tool, ...(getFeature(tool)?.aliases ?? [])].find((name) => Object.hasOwn(BAZAAR_ROUTES, name));
}

/** The record of a tool sold on okx.ai; `undefined` when it has no approved words, and it is then not served there. */
export function okxListing(tool: string): OkxListing | undefined {
  const httpTool = okxHttpTool(tool);
  if (!httpTool || !Object.hasOwn(WORDS, tool)) return undefined;
  const { serviceName, serviceDescription, reqExample } = WORDS[tool]!;
  return {
    serviceType: 'A2MCP',
    serviceName,
    serviceDescription,
    fee: String(okxA2mcpPriceUsdt0(tool)),
    endpoint: `${X402_HTTP_BASE}${A2MCP_PREFIX}/${tool}`,
    reqType: 'HTTP',
    method: 'POST',
    inputSchema: BAZAAR_ROUTES[httpTool]!.inputSchema,
    reqExample,
  };
}
