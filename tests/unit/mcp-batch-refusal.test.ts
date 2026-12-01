/**
 * OPS-AUDIT-REMEDIATION-HIGH-W3 CH1 — SEC-01: one parsed request, one bound price.
 *
 * THE DEFECT (vault audits/SECURITY-AUDIT-MONTHLY-W3, verdict V1). `/mcp` classified payment once per
 * HTTP request and read the called tool off a single object. A JSON-RPC ARRAY therefore read as "no
 * tool", took the unbound x402 grant, and the SDK dispatched every element under it: one $0.01 proof
 * bought 1,014 priced results, and an unpriced or free tool settled a proof it never needed.
 *
 * WHAT IS DRIVEN, AND WHAT IS REAL. `classifyMcpRequest` + `refuseMcpBatch` (the one classifier and its
 * seam), `resolveLicense` (the real binder behind it), `handleMcpStateless` (the real transport) and the
 * real request context + settle predicate. The x402 primitives are pinned at the facilitator edge only:
 * `verifyX402Payment` / `paymentMatchesToolRoute` / `settleX402Async` / `markX402Unserved` and the
 * store's `tryClaimPayment` are counters, because they are the five things AC 1.1 says a refused batch
 * must never reach. A test app cannot BE the route's wiring, so the route's ORDER is pinned separately
 * by the source block at the bottom (the auth-refusal-mcp.test.ts pattern): a seam nobody calls, or one
 * called after the license is resolved, is the same defect one layer up.
 *
 * AC 1.4: run against a33cafb3 (the pre-fix handler + license) these cases are RED — the classifier
 * module does not exist there, the route has no refusal, and `resolveLicense` without a tool grants
 * x402 to any verified proof. The real-process proof is one loopback harness run twice, both records
 * in the vault: BASE in audits/SECURITY-AUDIT-MONTHLY-W3/verdicts/V1.md (a33cafb3: an array took the
 * unbound grant), HEAD in audits/OPS-AUDIT-REMEDIATION-HIGH-W3/evidence.md § "CH1 — V1 loopback at
 * 528e2a71" (an array of 2 priced calls + a valid proof → HTTP 400 / -32600; 0 verify, 0 claim,
 * 0 settle).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const spy = { verify: 0, verifyTools: [] as (string | undefined)[], bind: 0, claim: 0, settle: 0, unserved: 0, dispatch: 0, quota: 0 };
const SETTLEMENT = {
  paymentPayload: { payload: { authorization: { nonce: '0xNONCE', from: '0x2222222222222222222222222222222222222222' } } },
  requirements: { amount: '20000', asset: 'A', network: 'N', payTo: 'P' },
};

vi.mock('../../src/lib/x402.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/x402.js')>()),
  isX402Configured: () => true,
  verifyX402Payment: async (headers: Record<string, string | undefined>, tool?: string) => {
    spy.verify += 1;
    spy.verifyTools.push(tool);
    return headers['x-payment'] || headers['payment-signature']
      ? { valid: true, payer: '0x2222222222222222222222222222222222222222', _settlement: SETTLEMENT }
      : { valid: false, rejectReason: 'no_payment_header' };
  },
  paymentMatchesToolRoute: () => { spy.bind += 1; return true; },
  classifyToolRouteMismatch: () => 'ok',
  settleX402Async: () => { spy.settle += 1; },
  markX402Unserved: () => { spy.unserved += 1; },
}));
vi.mock('../../src/lib/x402-idempotency-store.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/x402-idempotency-store.js')>()),
  tryClaimPayment: async () => { spy.claim += 1; return 'CLAIMED'; },
}));

import { handleMcpStateless } from '../../src/index.js';
import {
  resolveLicense, requestContext, getRequestLicense, setRequestToolOutcome, getRequestToolOutcome,
} from '../../src/lib/license.js';
import { x402SettlementAction, settleX402Async, markX402Unserved } from '../../src/lib/x402.js';
import { HTTP_TOOLS } from '../../src/lib/x402-http-routes.js';

const ROOT = resolve(__dirname, '..', '..');
const PRICED = 'get_trade_signal';   // in HTTP_TOOLS: the only kind of call that may carry x402
const FREE = 'get_trade_call';       // has a TOOL_PRICING key, but is FREE on /mcp (not in HTTP_TOOLS)
const UNPRICED = 'search_knowledge'; // no price anywhere
const PAY = { 'x-payment': 'present' };

/** The tier each dispatched tool ran under, in order. */
let servedTiers: string[] = [];

function makeServer(): McpServer {
  const s = new McpServer({ name: 'test-batch-refusal', version: '0.0.0' });
  for (const name of [PRICED, FREE, UNPRICED]) {
    s.tool(name, async () => {
      spy.dispatch += 1;
      spy.quota += 1; // production debits the meter in the tool pipeline, i.e. exactly once per dispatch
      servedTiers.push(getRequestLicense().tier);
      setRequestToolOutcome('ok');
      return { content: [{ type: 'text' as const, text: 'ok' }] };
    });
  }
  return s;
}

let server: Server;
let base: string;

beforeAll(async () => {
  const { classifyMcpRequest, refuseMcpBatch } = await import('../../src/lib/mcp-request-class.js');
  // Mirror production's ORDER: express.json → classify once → refuse a batch → bind the license from
  // the classification → dispatch → the settle decision. Pinned against src/index.ts at the bottom.
  const app = express();
  app.all('/mcp', express.json(), async (req, res) => {
    try {
      const rc = classifyMcpRequest(req.method, req.body);
      if (refuseMcpBatch(rc, res)) return;
      const isPricedTool = rc.tool !== null && (HTTP_TOOLS as readonly string[]).includes(rc.tool);
      const headers = req.headers as Record<string, string | undefined>;
      const { license, pendingSettlement, x402Downgrade } = isPricedTool
        ? await resolveLicense(headers, { tool: rc.tool!, timeframe: rc.timeframe ?? undefined, oauth: true })
        : await resolveLicense(headers, { oauth: true });
      await requestContext.run({ license, ipHash: 'h' }, async () => {
        if (x402Downgrade && rc.tool) spy.quota += 1;
        await handleMcpStateless(req, res, makeServer);
        if (pendingSettlement) {
          if (x402SettlementAction(getRequestToolOutcome()) === 'settle') settleX402Async(pendingSettlement);
          else markX402Unserved(pendingSettlement);
        }
      });
    } catch {
      if (!res.headersSent) res.status(500).end();
    }
  });
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
});

afterAll(() => { server?.close(); });

beforeEach(() => {
  Object.assign(spy, { verify: 0, verifyTools: [], bind: 0, claim: 0, settle: 0, unserved: 0, dispatch: 0, quota: 0 });
  servedTiers = [];
});

const tick = () => new Promise((r) => setTimeout(r, 30));
const call = (tool: string, id = 1, args: Record<string, unknown> = {}) =>
  ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: tool, arguments: args } });

async function post(headers: Record<string, string>, body: unknown) {
  const r = await fetch(base, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  const line = text.split('\n').find((l) => l.startsWith('data:'));
  let json: { id?: unknown; error?: { code?: number; message?: string }; result?: unknown } | null = null;
  try { json = JSON.parse(line ? line.slice(5).trim() : text); } catch { /* leave null */ }
  await tick(); // the settle decision runs after the response
  return { status: r.status, json };
}

// ── the classifier ───────────────────────────────────────────────────────────────

describe('classifyMcpRequest — one derivation of what the body holds', () => {
  it('an array is a batch at ANY length, 0 and 1 included', async () => {
    const { classifyMcpRequest } = await import('../../src/lib/mcp-request-class.js');
    for (const n of [0, 1, 2, 50, 101]) {
      const rc = classifyMcpRequest('POST', Array.from({ length: n }, (_, i) => call(PRICED, i + 1)));
      expect(rc.kind, `n=${n}`).toBe('batch');
      expect(rc.batchLength).toBe(n);
      expect(rc.tool).toBeNull();
    }
  });

  it('a single tools/call projects method, tool, timeframe, exchange and id from the one object', async () => {
    const { classifyMcpRequest } = await import('../../src/lib/mcp-request-class.js');
    const rc = classifyMcpRequest('POST', call(PRICED, 7, { coin: 'BTC', timeframe: '4h', exchange: 'BINANCE' }));
    expect(rc).toMatchObject({ kind: 'single', method: 'tools/call', tool: PRICED, timeframe: '4h', exchange: 'BINANCE', id: 7, batchLength: 0 });
    expect(Object.isFrozen(rc)).toBe(true);
  });

  it('only tools/call names a tool; non-string fields project to null', async () => {
    const { classifyMcpRequest } = await import('../../src/lib/mcp-request-class.js');
    expect(classifyMcpRequest('POST', { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { name: PRICED } }).tool).toBeNull();
    const odd = classifyMcpRequest('POST', { jsonrpc: '2.0', id: 'x', method: 'tools/call', params: { name: 42, arguments: { timeframe: 4 } } });
    expect(odd).toMatchObject({ kind: 'single', tool: null, timeframe: null, exchange: null, id: 'x' });
  });

  it('nothing to classify is `invalid` and is handed to the SDK, never refused', async () => {
    const { classifyMcpRequest } = await import('../../src/lib/mcp-request-class.js');
    expect(classifyMcpRequest('GET', undefined).kind).toBe('invalid');
    expect(classifyMcpRequest('DELETE', [call(PRICED)]).kind).toBe('invalid');
    expect(classifyMcpRequest('POST', null).kind).toBe('invalid');
    expect(classifyMcpRequest('POST', 'tools/call').kind).toBe('invalid');
  });
});

// ── AC 1.1 ───────────────────────────────────────────────────────────────────────

describe('AC 1.1 — a batch is refused before the license: no dispatch, quota, verify, claim or settle', () => {
  for (const n of [1, 50]) {
    for (const paid of [false, true]) {
      it(`array of ${n} priced tools/call, ${paid ? 'WITH' : 'without'} X-PAYMENT → 400 + -32600`, async () => {
        const body = Array.from({ length: n }, (_, i) => call(PRICED, i + 1, { coin: 'BTC' }));
        const r = await post(paid ? PAY : {}, body);
        expect(r.status).toBe(400);
        expect(r.json).toMatchObject({ jsonrpc: '2.0', id: null, error: { code: -32600 } });
        expect(spy).toMatchObject({ dispatch: 0, quota: 0, verify: 0, bind: 0, claim: 0, settle: 0, unserved: 0 });
      });
    }
  }

  it('a batch of notifications or of tools/list is refused too — the refusal is about the shape, not the method', async () => {
    const r = await post({}, [{ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }]);
    expect(r.status).toBe(400);
    expect(r.json?.error?.code).toBe(-32600);
    expect(spy.dispatch).toBe(0);
  });
});

// ── AC 1.2 ───────────────────────────────────────────────────────────────────────

describe('AC 1.2 — X-PAYMENT on an unpriced or a free tool is ignored, never settled', () => {
  it('resolveLicense without a tool never consults the proof and never grants x402', async () => {
    const r = await resolveLicense({ ...PAY }, { oauth: true });
    expect(r.license.tier).not.toBe('x402');
    expect(r.pendingSettlement).toBeUndefined();
    expect(r.x402Downgrade).toBeUndefined();
    expect(spy.verify).toBe(0);
    expect(spy.claim).toBe(0);
  });

  for (const tool of [UNPRICED, FREE]) {
    it(`single tools/call to ${tool} + X-PAYMENT → served under the ordinary tier, settle 0`, async () => {
      const r = await post(PAY, call(tool));
      expect(r.status).toBe(200);
      expect(r.json?.error).toBeUndefined();
      expect(servedTiers).toEqual(['free']);
      expect(spy).toMatchObject({ dispatch: 1, verify: 0, bind: 0, claim: 0, settle: 0, unserved: 0 });
    });
  }
});

// ── AC 1.3 ───────────────────────────────────────────────────────────────────────

describe('AC 1.3 — a single priced call with a valid bound proof: 1 bind, 1 claim, 1 settle', () => {
  it('verify is per-tool, the grant is x402, and exactly one settle follows the served call', async () => {
    const r = await post(PAY, call(PRICED, 1, { coin: 'BTC', timeframe: '4h' }));
    expect(r.status).toBe(200);
    expect(servedTiers).toEqual(['x402']);
    expect(spy.verifyTools).toEqual([PRICED]);
    expect(spy).toMatchObject({ dispatch: 1, verify: 1, bind: 1, claim: 1, settle: 1, unserved: 0 });
  });

  it('the same priced call without a proof is served free and settles nothing', async () => {
    const r = await post({}, call(PRICED, 1, { coin: 'BTC' }));
    expect(r.status).toBe(200);
    expect(servedTiers).toEqual(['free']);
    expect(spy).toMatchObject({ dispatch: 1, claim: 0, settle: 0 });
  });
});

// ── the route's wiring, pinned against the source ────────────────────────────────

describe('src/index.ts — the /mcp route classifies once, refuses a batch first, and its payment path never re-reads the body', () => {
  const src = readFileSync(resolve(ROOT, 'src', 'index.ts'), 'utf8');
  const start = src.indexOf("app.all('/mcp', express.json()");
  const end = src.indexOf('mountX402HttpRoutes(app)', start);
  const route = src.slice(start, end);

  it('the route is found (vacuity guard)', () => {
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(route).toContain('resolveLicense(');
  });

  it('classifies exactly once, and refuses a batch on the next line — before resolveLicense and every emit', () => {
    const classify = route.indexOf('const rc = classifyMcpRequest(req.method, req.body);');
    const refuse = route.indexOf('if (refuseMcpBatch(rc, res)) return;');
    expect(classify).toBeGreaterThan(0);
    expect(route.split('classifyMcpRequest(').length - 1).toBe(1);
    expect(refuse).toBeGreaterThan(classify);
    for (const later of ['resolveLicense(', 'applyCredentialRefusal(', 'applyChallenge(', 'recordFunnelEvent(', 'logSkillInvocation(',
      'recordMcpToolsListEvent(', 'requestContext.run(', 'handleMcpStateless(', 'settleX402Async(']) {
      expect(route.indexOf(later), later).toBeGreaterThan(refuse);
    }
  });

  // Scope (review 1 F3): this pins the route's OWN text. Two helpers it calls read `req.body`
  // themselves — `applyCredentialRefusal` (src/index.ts) and the OAuth `applyChallenge`
  // (src/lib/oauth/challenge.ts) — which this scan cannot see; after the refusal they only ever
  // receive a single object, so they read the message `rc` describes. The claim here is the payment
  // path: license, x402 PAYMENT_REQUIRED and settle.
  it('the payment path (license, x402 PAYMENT_REQUIRED, settle) projects from rc — the route text hands req.body only to the transport', () => {
    const at = route.indexOf('if (refuseMcpBatch(rc, res)) return;');
    expect(at).toBeGreaterThan(0); // the anchor exists, or the scan below would read nothing and pass
    const after = route.slice(at);
    const reads = after.split('\n').filter((l) => /req\.body/.test(l) && !/^\s*(\/\/|\*)/.test(l));
    expect(reads.length).toBeGreaterThan(0); // the legacy stateful hand-off is in the corpus
    expect(reads.every((l) => /transport\.handleRequest\(req, res, req\.body\)/.test(l)), reads.join('\n')).toBe(true);
  });

  it('the license binds from the classification: a priced tool passes rc.tool, anything else passes no tool', () => {
    expect(route).toContain('const callTool = rc.tool ?? undefined;');
    expect(route).toContain('const callTimeframe = rc.timeframe ?? undefined;');
    expect(route).toContain('const isPricedTool = !!callTool && (HTTP_TOOLS as readonly string[]).includes(callTool);');
    expect(route).toContain('{ tool: callTool, timeframe: callTimeframe, oauth: true }');
    expect(route).toContain('buildX402PaymentRequiredResult(callTool, x402Downgrade.reason, rc.id)');
    expect(route).not.toMatch(/\bmcpBody\b/); // the second parse of the body is gone
  });
});
