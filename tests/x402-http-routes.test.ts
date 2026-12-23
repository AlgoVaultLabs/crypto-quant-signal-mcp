/**
 * X402-BAZAAR-HTTP-REDECLARE-W1 — HTTP x402 resource routes.
 *
 * Boots a minimal Express app with mountX402HttpRoutes() on an ephemeral port and
 * drives it with real fetch(). Covers: two-flag firewall mount (404 when off),
 * 402 enforcement when unpaid + the listing channel (resource URL + bazaar ext) +
 * no free-data leak, handler parity (same core fns + mapped args as the MCP tools),
 * and input validation against the published JSON Schema.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * OPS-PARALLEL-SESSION-CAPACITY-W2 / Ch2 — a budget that survives concurrency.
 *
 * Measured dying at N=5 concurrent gates: `runHealthProbeSweep completes and expires ...` took
 * 5,074 ms against the 5,000 ms default. It awaits timers rather than spawning, so starvation
 * stretches it the same way a spawn is stretched.
 *
 * Measured: under 3-5 concurrent gates (89 checkouts share one pre-push hook) every failure
 * in this class was a TIMEOUT, never an assertion — durations of 5.4-19.9 s against 5 s
 * budgets, including a pure-JSON-read test that took 7.15 s. The assertions are right; the
 * budgets were stale. File-level, per 136954a: the per-`it` third argument silently no-ops
 * when placed after the closing paren, and every test here pays the same cost anyway.
 */
vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const ORIG = {
  X402_FACILITATOR: process.env.X402_FACILITATOR,
  BAZAAR_DISCOVERABLE: process.env.BAZAAR_DISCOVERABLE,
  CDP_API_KEY_ID: process.env.CDP_API_KEY_ID,
  CDP_API_KEY_SECRET: process.env.CDP_API_KEY_SECRET,
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  DATABASE_URL: process.env.DATABASE_URL,
};

let server: http.Server | undefined;
let baseUrl = '';
let tempHome = '';

async function bootApp(flags: { facilitator?: string; bazaar?: string }): Promise<string[]> {
  if (flags.facilitator !== undefined) process.env.X402_FACILITATOR = flags.facilitator;
  else delete process.env.X402_FACILITATOR;
  if (flags.bazaar !== undefined) process.env.BAZAAR_DISCOVERABLE = flags.bazaar;
  else delete process.env.BAZAAR_DISCOVERABLE;
  // Stub-first: discoveryEnabled requires cdp keys present (else the adapter falls
  // back to legacy and the routes intentionally don't mount). The real mainnet flip
  // happens with keys in .env; mirror that here with dummy keys (no real settle in
  // these tests — unpaid → 402 short-circuits before any facilitator call).
  if (flags.facilitator === 'cdp') {
    process.env.CDP_API_KEY_ID = 'test-cdp-key-id';
    process.env.CDP_API_KEY_SECRET = 'test-cdp-key-secret';
  } else {
    delete process.env.CDP_API_KEY_ID;
    delete process.env.CDP_API_KEY_SECRET;
  }

  const express = (await import('express')).default;
  const { mountX402HttpRoutes } = await import('../src/lib/x402-http-routes.js');
  const app = express();
  const mounted = mountX402HttpRoutes(app);
  server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return mounted;
}

beforeEach(() => {
  delete process.env.DATABASE_URL; // SQLite path
  tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cqs-x402http-'));
  process.env.HOME = tempHome;
  process.env.USERPROFILE = tempHome;
});

afterEach(async () => {
  if (server) await new Promise<void>((r) => server!.close(() => r()));
  server = undefined;
  for (const [k, v] of Object.entries(ORIG)) {
    if (v === undefined) delete (process.env as Record<string, string | undefined>)[k];
    else (process.env as Record<string, string | undefined>)[k] = v;
  }
  try { fs.rmSync(tempHome, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe('x402 HTTP routes — two-flag firewall mount (R5)', () => {
  it('defaults (legacy/false) → routes NOT mounted → 404 (byte-identical prod)', async () => {
    const mounted = await bootApp({ facilitator: 'legacy', bazaar: 'false' });
    expect(mounted).toEqual([]);
    const res = await fetch(`${baseUrl}/x402/get_trade_signal`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    expect(res.status).toBe(404);
    const resGet = await fetch(`${baseUrl}/x402/get_trade_signal`, { method: 'GET' });
    expect(resGet.status).toBe(404);
  });

  it('unset flags → routes NOT mounted', async () => {
    const mounted = await bootApp({});
    expect(mounted).toEqual([]);
  });

  it('cdp + true (but not cdp + false) → mounts the 8 paid routes + the get_trade_call alias', async () => {
    expect(await bootApp({ facilitator: 'cdp', bazaar: 'false' })).toEqual([]);
    if (server) { await new Promise<void>((r) => server!.close(() => r())); server = undefined; }
    const mounted = await bootApp({ facilitator: 'cdp', bazaar: 'true' });
    // LANDING-X402-CALL-ROUTE-W1: get_trade_call is the PAID ALIAS of get_trade_signal (delegates
    // to its pricing/handler/binding; NOT added to HTTP_TOOLS, non-discoverable) so the public docs
    // can promote /x402/get_trade_call without a 404. /x402/get_trade_signal stays for back-compat.
    expect(mounted.slice().sort()).toEqual([
      '/x402/get_equity_call',
      '/x402/get_equity_regime',
      '/x402/get_market_regime',
      '/x402/get_support_resistance_zones', // SR-ZONES-W2 CH3
      '/x402/get_trade_call',
      '/x402/get_trade_signal',
      '/x402/pre_trade_check', // DECISION-CALL-V1-W3
      '/x402/scan_funding_arb',
      '/x402/scan_trade_calls',
    ]);
  });
});

describe('x402 HTTP routes — get_trade_call PAID ALIAS (LANDING-X402-CALL-ROUTE-W1)', () => {
  it('GET → 402 with get_trade_signal pricing, its OWN resource URL, and NO bazaar ext (A2 non-discoverable)', async () => {
    await bootApp({ facilitator: 'cdp', bazaar: 'true' });
    const res = await fetch(`${baseUrl}/x402/get_trade_call`, { method: 'GET' });
    expect(res.status).toBe(402);
    const body = await res.json() as {
      x402Version?: number;
      resource?: { url?: string };
      accepts?: Array<{ extra?: { name?: string } }>;
      extensions?: { bazaar?: unknown };
    };
    expect(body.x402Version).toBe(2);
    // advertises the path the agent actually called (not get_trade_signal)
    expect(body.resource?.url).toMatch(/\/x402\/get_trade_call$/);
    // pricing/binding is get_trade_signal's — Base-mainnet USDC EIP-712 name = "USD Coin"
    expect(body.accepts?.[0]?.extra?.name).toBe('USD Coin');
    // A2: get_trade_call stays NON-discoverable — the alias 402 carries NO bazaar extension,
    // so the CDP Bazaar crawler never catalogs it (unlike the get_trade_signal canonical route).
    expect(body.extensions?.bazaar).toBeUndefined();
  });

  it('unpaid POST → 402 (paywalled identically to get_trade_signal)', async () => {
    await bootApp({ facilitator: 'cdp', bazaar: 'true' });
    const res = await fetch(`${baseUrl}/x402/get_trade_call`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ coin: 'BTC' }),
    });
    expect(res.status).toBe(402);
    // no free-data leak on the alias either
    const body = await res.json() as Record<string, unknown>;
    expect(body.call).toBeUndefined();
    expect(body.confidence).toBeUndefined();
  });
});

describe('x402 HTTP routes — paywall + listing channel (R2, R3, item K)', () => {
  it('unpaid POST → 402 carrying the HTTP resource URL + bazaar HTTP-ext, NO tool data leaked', async () => {
    await bootApp({ facilitator: 'cdp', bazaar: 'true' });
    const res = await fetch(`${baseUrl}/x402/get_trade_signal`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ coin: 'BTC' }),
    });
    expect(res.status).toBe(402);
    const body = await res.json() as Record<string, unknown> & {
      x402Version?: number;
      resource?: { url?: string };
      extensions?: { bazaar?: { info?: { input?: { type?: string } } } };
    };
    expect(body.x402Version).toBe(2);
    expect(body.resource?.url).toMatch(/\/x402\/get_trade_signal$/);
    expect(body.extensions?.bazaar?.info?.input?.type).toBe('http'); // listing channel present
    // EIP-712 domain name MUST match the on-chain USDC name() per network (Base mainnet
    // default = "USD Coin", NOT "USDC") — a wrong name reverts transferWithAuthorization
    // at verify. Regression guard for the bug caught during the mainnet bootstrap.
    expect((body.accepts as Array<{ extra?: { name?: string } }>)[0]?.extra?.name).toBe('USD Coin');
    // No free-data leak: the 402 is a payment-required envelope — NO top-level live
    // tool result (a computed signal would surface as top-level call/confidence/etc.).
    // (Static shape EXAMPLES inside extensions.bazaar.…output.example are public API
    // documentation, intentionally present — not a leak of the buyer's query result.)
    expect(body.call).toBeUndefined();
    expect(body.confidence).toBeUndefined();
    expect(body.indicators).toBeUndefined();
    expect(body.regime).toBeUndefined();
    // Internal-only fields never appear ANYWHERE (even in metadata examples).
    expect(JSON.stringify(body)).not.toMatch(/outcome_return_pct|outcome_price/i);
  });

  it('all 3 routes enforce 402 when unpaid', async () => {
    await bootApp({ facilitator: 'cdp', bazaar: 'true' });
    for (const t of ['get_trade_signal', 'scan_funding_arb', 'get_market_regime']) {
      const res = await fetch(`${baseUrl}/x402/${t}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      expect(res.status, t).toBe(402);
    }
  });

  it('GET → 402 challenge (CDP Bazaar indexer crawls via GET — must NOT 404)', async () => {
    await bootApp({ facilitator: 'cdp', bazaar: 'true' });
    for (const t of ['get_trade_signal', 'scan_funding_arb', 'get_market_regime']) {
      const res = await fetch(`${baseUrl}/x402/${t}`, { method: 'GET' });
      expect(res.status, `${t} GET`).toBe(402);
      const body = await res.json() as { resource?: { url?: string }; extensions?: { bazaar?: { info?: { input?: { type?: string } } } } };
      expect(body.resource?.url).toMatch(new RegExp(`/x402/${t}$`));
      expect(body.extensions?.bazaar?.info?.input?.type).toBe('http');
    }
  });

  it('unpaid POST with malformed/empty body → 402, never 400 (Bazaar crawler probe must see 402)', async () => {
    await bootApp({ facilitator: 'cdp', bazaar: 'true' });
    for (const body of ['notjson{', '', '{}']) {
      const res = await fetch(`${baseUrl}/x402/scan_funding_arb`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      });
      expect(res.status, `body=${JSON.stringify(body)}`).toBe(402);
    }
  });

  it('402 delivers PaymentRequired via the base64 PAYMENT-REQUIRED header (x402 v2 HTTP transport)', async () => {
    await bootApp({ facilitator: 'cdp', bazaar: 'true' });
    for (const method of ['GET', 'POST'] as const) {
      const res = await fetch(`${baseUrl}/x402/scan_funding_arb`, method === 'POST'
        ? { method, headers: { 'Content-Type': 'application/json' }, body: '{}' }
        : { method });
      expect(res.status, method).toBe(402);
      const hdr = res.headers.get('payment-required');
      expect(hdr, `${method} PAYMENT-REQUIRED header present`).toBeTruthy();
      const decoded = JSON.parse(Buffer.from(hdr as string, 'base64').toString('utf8')) as {
        x402Version?: number; accepts?: Array<{ network?: string }>; extensions?: { bazaar?: { info?: { input?: { type?: string } } } };
      };
      expect(decoded.x402Version).toBe(2);
      expect(decoded.accepts?.[0]?.network).toBe('eip155:8453');
      expect(decoded.extensions?.bazaar?.info?.input?.type).toBe('http');
    }
  });

  it("every mounted payment page, the alias included, serves a description within Coinbase's length limit", async () => {
    // OPS-X402-COINBASE-TEXT-LIMIT-W1: the header is what Coinbase's facilitator reads, and it refuses to verify or settle
    // a payment whose text is over the limit. This loops over what was MOUNTED, so a new paid route is covered unasked.
    const { BAZAAR_DESCRIPTION_MAX } = await import('../src/lib/x402-bazaar.js');
    expect(BAZAAR_DESCRIPTION_MAX).toBe(500);
    const mounted = await bootApp({ facilitator: 'cdp', bazaar: 'true' });
    expect(mounted).toContain('/x402/get_trade_call');
    const tooLong: string[] = [];
    for (const route of mounted) {
      const res = await fetch(`${baseUrl}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      expect(res.status, route).toBe(402);
      const { resource } = JSON.parse(Buffer.from(res.headers.get('payment-required') ?? '', 'base64').toString('utf8')) as {
        resource: { description: string };
      };
      expect(resource.description, route).toBeTruthy();
      const chars = resource.description.length;
      const bytes = Buffer.byteLength(resource.description, 'utf8');
      if (chars > BAZAAR_DESCRIPTION_MAX || bytes > BAZAAR_DESCRIPTION_MAX) tooLong.push(`${route}: ${chars} characters, ${bytes} bytes`);
    }
    expect(tooLong).toEqual([]);
  });
});

describe('x402 HTTP routes — handler parity (R1: same core fn + args as MCP)', () => {
  it('the x402 channel dispatches through the ONE pipeline to the same core fns with the mapped args', async () => {
    vi.resetModules();
    const calls: Record<string, unknown> = {};
    vi.doMock('../src/tools/get-trade-call.js', () => ({
      getTradeSignal: (i: unknown) => { calls.getTradeSignal = i; return { call: 'BUY' }; },
    }));
    vi.doMock('../src/tools/scan-funding-arb.js', () => ({
      scanFundingArb: (i: unknown) => { calls.scanFundingArb = i; return { opportunities: [] }; },
    }));
    vi.doMock('../src/tools/get-market-regime.js', () => ({
      getMarketRegime: (i: unknown) => { calls.getMarketRegime = i; return { regime: 'RANGING' }; },
    }));
    // ARCH-MCP-CALL-PIPELINE-W1 CH2: the rail dispatches through the ONE pipeline (callTool); the
    // trade-call row reaches getTradeSignal through routeTradeCall with the same mapped args.
    const { callTool } = await import('../src/lib/tool-call-pipeline.js');
    type VI = import('../src/lib/tool-call-pipeline.js').ValidatedToolInput;
    const license = { tier: 'x402' as const, key: null, outcome: 'RESOLVED' as const };
    const x402 = (tool: string, input: Record<string, unknown>) =>
      callTool({ tool, input: input as VI, channel: 'httpX402', license, ctx: { sessionId: 's', ipHash: 'h', isAutomated: false } });

    await x402('get_trade_signal', { coin: 'BTC', timeframe: '4h', includeReasoning: true, exchange: 'BINANCE' });
    expect(calls.getTradeSignal).toEqual({ coin: 'BTC', timeframe: '4h', includeReasoning: true, exchange: 'BINANCE', license });

    await x402('scan_funding_arb', { minSpreadBps: 5, limit: 10 });
    expect(calls.scanFundingArb).toEqual({ minSpreadBps: 5, limit: 10, license });

    await x402('get_market_regime', { coin: 'ETH', timeframe: '4h', exchange: 'HL' });
    expect(calls.getMarketRegime).toEqual({ coin: 'ETH', timeframe: '4h', exchange: 'HL', license });

    vi.doUnmock('../src/tools/get-trade-call.js');
    vi.doUnmock('../src/tools/scan-funding-arb.js');
    vi.doUnmock('../src/tools/get-market-regime.js');
    vi.resetModules();
  });
});

describe('x402 HTTP routes — input validation against published JSON Schema (R10)', () => {
  it('the route ajv-validates the body against BAZAAR_ROUTES[tool].inputSchema', async () => {
    const Ajv = (await import('ajv')).default;
    const { BAZAAR_ROUTES } = await import('../src/lib/x402-bazaar.js');
    const ajv = new Ajv({ useDefaults: true, coerceTypes: true, allErrors: true });
    const v = ajv.compile(BAZAAR_ROUTES['get_trade_signal'].inputSchema);
    expect(v({}), 'missing required coin must fail').toBe(false);
    expect(v({ coin: 'BTC', timeframe: 'not-a-tf' }), 'out-of-enum timeframe must fail').toBe(false);
    expect(v({ coin: 'BTC', bogus: 1 }), 'additionalProperties must fail').toBe(false);
    expect(v({ coin: 'BTC' }), 'valid (defaults applied) must pass').toBe(true);
  });
});
