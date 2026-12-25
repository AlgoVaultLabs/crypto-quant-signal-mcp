/**
 * OPS-A2MCP-SETTLEMENT-RECORDING-W1 CH1 — one paid call is one ledger row, on every rail.
 *
 * An okx.ai payment used to leave no row in `processed_x402_payments`: only the Base route wrote to
 * it. These tests pay through the REAL mounts (`mountX402HttpRoutes` for Base and Circle Gateway,
 * `mountOkxA2mcpRoutes` for okx.ai) into a REAL SQLite ledger, and read the rows back.
 *
 * STUBBED: the three facilitators and nothing else. Base at `createFacilitatorClient`, Circle at its
 * SDK's `BatchFacilitatorClient`, okx.ai at the HTTP calls its SDK makes to web3.okx.com. Market data
 * is not stubbed: the suite's network guard refuses it, and `scan_funding_arb` then answers 200 with
 * an empty list, so a paid call runs end to end with no upstream at all.
 *
 *   AC1.1  one row per paid call on each rail; an outside payer SETTLED, one of ours OPERATOR
 *   AC1.2  a ledger that throws, rejects, hangs or cannot be opened never costs the buyer the answer
 *   AC1.3  what each settle answer writes, and that one authorization is one row
 *   AC1.4  a settle that times out and then went through is served
 *   AC1.6  every requirement a 402 advertises has a named rail
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@okxweb3/x402-core/http';

vi.setConfig({ testTimeout: 30_000 });

const TX_BASE = `0x${'b5'.repeat(32)}`;
const TRANSFER_ID = '5f0c1c4e-7a52-4a5c-9a57-0d2a6c1f3b10';
const TX_XLAYER = `0x${'c4'.repeat(32)}`;

/** The facilitators' settle answers. A test replaces one to play a different outcome. */
const answers = vi.hoisted(() => ({
  base: () => ({}) as Record<string, unknown>,
  gateway: () => ({}) as Record<string, unknown>,
  okx: () => ({}) as Record<string, unknown>,
  okxStatus: () => ({}) as Record<string, unknown>,
}));
const payerOf = vi.hoisted(() => (payload: unknown): string | undefined =>
  (payload as { payload?: { authorization?: { from?: string } } })?.payload?.authorization?.from);

vi.mock('../../src/lib/x402-facilitator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/x402-facilitator.js')>()),
  createFacilitatorClient: () => ({
    async getSupported() {
      return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:8453', extra: {} }], extensions: ['bazaar'], signers: {} };
    },
    async verify(p: unknown) { return { isValid: true, payer: payerOf(p) }; },
    async settle() { return answers.base(); },
  }),
}));
vi.mock('@circle-fin/x402-batching/server', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  BatchFacilitatorClient: class {
    async getSupported() {
      return {
        kinds: [{
          x402Version: 2, scheme: 'exact', network: 'eip155:10',
          extra: {
            name: 'GatewayWalletBatched', version: '1', verifyingContract: '0x77777777dcc4d5a8b6e418fd04d8997ef11000ee',
            minValiditySeconds: 604800,
            assets: [{ symbol: 'USDC', address: '0x0b2c639c533813f4aa9d7837caf62653d097ff85', decimals: 6 }],
          },
        }],
        extensions: [], signers: {},
      };
    }
    async verify(p: unknown) { return { isValid: true, payer: payerOf(p) }; }
    async settle() { return answers.gateway(); }
  },
}));

const X402_ENV: Record<string, string | undefined> = {
  DATABASE_URL: undefined,
  CQS_API_KEY: undefined,
  X402_WALLET_ADDRESS: '0x1111111111111111111111111111111111111111',
  X402_NETWORK: 'base-mainnet',
  X402_FACILITATOR: 'cdp',
  BAZAAR_DISCOVERABLE: 'true',
  CDP_API_KEY_ID: 'test-id',
  CDP_API_KEY_SECRET: 'test-secret',
  CIRCLE_GATEWAY_ENABLED: 'true',
  CIRCLE_GATEWAY_FACILITATOR_URL: 'https://gateway-api.circle.com',
  CIRCLE_GATEWAY_NETWORK: 'eip155:10',
  CIRCLE_GATEWAY_SELLER_ADDRESS: '0x2222222222222222222222222222222222222222',
  ALGOVAULT_IP_HASH_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
};
const OKX_STUB_ENV = { OKX_AI_ENABLED: 'true' };
const OKX_ENV = {
  ...OKX_STUB_ENV,
  OKX_API_KEY: 'k', OKX_SECRET_KEY: 's', OKX_PASSPHRASE: 'p',
  OKX_A2MCP_PAYTO: '0x3333333333333333333333333333333333333333',
};
const OKX_BASE = 'https://web3.okx.com/api/v6/pay/x402';
const noTimers = { setTimeout: () => 0, now: () => Date.now(), random: () => 0.5 };
const realFetch = globalThis.fetch;

/** An outside buyer. Synthetic: no real wallet belongs in this file. */
const OUTSIDE = '0x00000000000000000000000000000000000000a1';

interface Accept { network: string; amount: string; payTo: string; extra?: { name?: string } }
interface Row {
  payer_wallet: string; rail: string; tool: string; amount: string; settlement_state: string; settlement_ref: string | null;
}

let dir = '';
let server: Server | undefined;
let errors: string[] = [];
/** What was logged below `error`. */
let logged: string[] = [];
let nonceSeq = 0;
const freshNonce = (): string => `0x${(++nonceSeq).toString(16).padStart(64, '0')}`;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cqs-paid-ledger-'));
  for (const [k, v] of Object.entries(X402_ENV)) vi.stubEnv(k, v);
  vi.stubEnv('PERFORMANCE_DB_PATH', path.join(dir, 'performance.db'));
  vi.resetModules();
  answers.base = () => ({ success: true, transaction: TX_BASE, network: 'eip155:8453' });
  answers.gateway = () => ({ success: true, transaction: TRANSFER_ID, network: 'eip155:10' });
  answers.okx = () => ({ success: true, status: 'success', transaction: TX_XLAYER, network: 'eip155:196' });
  answers.okxStatus = () => ({ success: false });
  errors = [];
  logged = [];
  for (const level of ['log', 'warn'] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(' ')); });
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(' ')); });
  // Only OKX's facilitator is answered here; the test's own requests go to the local server.
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!u.startsWith(OKX_BASE)) return realFetch(url, init);
    const json = (data: unknown) => new Response(JSON.stringify({ code: '0', msg: '', data }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.endsWith('/supported')) {
      return json({
        kinds: [{ scheme: 'exact', network: 'eip155:196', x402Version: 2, extra: null }],
        signers: { 'eip155:196': ['0x0000000000000000000000000000000000000001'] }, extensions: [],
      });
    }
    if (u.endsWith('/verify')) return json({ isValid: true, payer: OUTSIDE });
    if (u.endsWith('/settle')) return json(answers.okx());
    if (u.includes('/settle/status?')) return json(answers.okxStatus());
    return new Response('{}', { status: 404 });
  }));
});

afterEach(async () => {
  server?.closeAllConnections();
  if (server) await new Promise((r) => server!.close(r));
  server = undefined;
  const { closeDb } = await import('../../src/lib/performance-db.js');
  closeDb();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.doUnmock('../../src/lib/x402-idempotency-store.js');
  vi.resetModules();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The production app's paid routes, mounted as src/index.ts mounts them. */
async function boot(okxEnv: Record<string, string> = OKX_ENV): Promise<{ base: string; x402: string[]; a2mcp: string[] }> {
  const express = (await import('express')).default;
  const { initX402 } = await import('../../src/lib/x402.js');
  const { mountX402HttpRoutes } = await import('../../src/lib/x402-http-routes.js');
  const { mountOkxA2mcpRoutes } = await import('../../src/lib/okx-a2mcp.js');
  await initX402();
  const app: Express = express();
  const x402 = mountX402HttpRoutes(app);
  const a2mcp = await mountOkxA2mcpRoutes(app, okxEnv, { timers: noTimers });
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, x402, a2mcp };
}

/** A route's own 402, decoded. */
async function challenge(url: string): Promise<{ resource: Record<string, unknown>; accepts: Accept[] }> {
  const res = await realFetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  expect(res.status, `unpaid POST ${url}`).toBe(402);
  return decodePaymentRequiredHeader(res.headers.get('payment-required')!) as never;
}

interface Payment { from?: string; nonce?: string; network?: string; resource?: Record<string, unknown> }

/** Pay `url` for one of the requirements its own 402 advertises. */
async function pay(url: string, p: Payment = {}): Promise<Response> {
  const c = await challenge(url);
  const accepted = p.network ? c.accepts.find((a) => a.network === p.network) : c.accepts[0];
  if (!accepted) throw new Error(`no ${p.network} requirement in the 402 of ${url}`);
  const payload = {
    x402Version: 2,
    resource: p.resource ?? c.resource,
    accepted,
    payload: {
      signature: `0x${'11'.repeat(65)}`,
      authorization: {
        from: 'from' in p ? p.from : OUTSIDE,
        to: accepted.payTo,
        value: accepted.amount,
        validAfter: '0',
        validBefore: String(Math.floor(Date.now() / 1000) + 600),
        nonce: 'nonce' in p ? p.nonce : freshNonce(),
      },
    },
  };
  return realFetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'payment-signature': encodePaymentSignatureHeader(payload as never) },
    body: '{}',
  });
}

async function ledger(): Promise<Row[]> {
  const { dbQuery } = await import('../../src/lib/performance-db.js');
  const { ensureProcessedX402PaymentsSchema } = await import('../../src/lib/x402-idempotency-store.js');
  ensureProcessedX402PaymentsSchema();
  const got = await dbQuery<Row>(
    'SELECT payer_wallet, rail, tool, amount, settlement_state, settlement_ref FROM processed_x402_payments ORDER BY rowid',
  );
  return got.map((r) => ({ ...r }));
}

const failedWrites = (): string[] => errors.filter((l) => l.includes('X402_LEDGER_WRITE_FAILED'));

const UNNAMED = '[okx-a2mcp] settle success without a transaction — no ledger row:';
/** The lines about successes that name no transaction. Compared whole, so a wallet, nonce or signature in one fails. */
const unnamedSettles = (): string[] => [...logged, ...errors].filter((l) => l.startsWith(UNNAMED));

/** One log line, naming the rail, the tool and the transaction the ledger is missing. */
function expectOneFailedWrite(): void {
  expect(failedWrites()).toHaveLength(1);
  const line = failedWrites()[0]!;
  expect(line).not.toContain('\n');
  expect(JSON.parse(line.slice(line.indexOf('{')))).toMatchObject({ rail: 'xlayer-usdt0', tool: 'scan_funding_arb', transaction: TX_XLAYER });
}

/** Long enough for every un-awaited write a request started to have finished. */
const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 150));

describe('AC1.1 — one paid call is one ledger row, on each rail', () => {
  it('Base, Circle Gateway and okx.ai: an outside payer SETTLED, one of ours OPERATOR', async () => {
    const { OPERATOR_X402_WALLETS } = await import('../../src/lib/x402-operator-wallets.js');
    const ours = OPERATOR_X402_WALLETS[0]!;
    const { base } = await boot();
    const RAILS = [
      { rail: 'base-usdc', network: 'eip155:8453', route: '/x402/scan_funding_arb', ref: TX_BASE },
      { rail: 'op-gateway-usdc', network: 'eip155:10', route: '/x402/scan_funding_arb', ref: TRANSFER_ID },
      { rail: 'xlayer-usdt0', network: 'eip155:196', route: '/a2mcp/scan_funding_arb', ref: TX_XLAYER },
    ];
    const want: Row[] = [];
    for (const r of RAILS) {
      for (const from of [OUTSIDE, ours]) {
        const res = await pay(`${base}${r.route}`, { from, network: r.network });
        expect(res.status, `${r.rail} paid by ${from === ours ? 'us' : 'an outside wallet'}`).toBe(200);
        expect(await res.json()).toMatchObject({ opportunities: [] });
        want.push({
          payer_wallet: from, rail: r.rail, tool: 'scan_funding_arb', amount: '10000',
          settlement_state: from === ours ? 'OPERATOR' : 'SETTLED', settlement_ref: r.ref,
        });
      }
    }
    await vi.waitFor(async () => expect(await ledger()).toEqual(want), { timeout: 3_000 });
    expect(failedWrites()).toEqual([]);
  });
});

describe('AC1.2 — the ledger never costs an okx.ai buyer the answer they paid for', () => {
  /** Swap the store's record function for one that fails in a given way. */
  function breakLedger(recordRailPayment: () => unknown): void {
    vi.doMock('../../src/lib/x402-idempotency-store.js', async (orig) => ({
      ...(await orig<typeof import('../../src/lib/x402-idempotency-store.js')>()),
      recordRailPayment,
    }));
  }
  const paidAnswer = async (base: string): Promise<void> => {
    const res = await pay(`${base}/a2mcp/scan_funding_arb`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ opportunities: [] });
    expect(res.headers.get('payment-response'), 'the settlement receipt').toBeTruthy();
    await settled();
  };
  it.each<[string, () => unknown]>([
    ['throws', () => { throw new Error('ledger down\nsecond line'); }],
    ['rejects', () => Promise.reject(new Error('ledger down\nsecond line'))],
  ])('the store %s: 200, the answer, and one log line', async (_how, fail) => {
    breakLedger(fail);
    const { base } = await boot();
    await paidAnswer(base);
    expectOneFailedWrite();
  });

  it('the store hangs: the answer does not wait for it', async () => {
    let started = 0;
    breakLedger(() => { started++; return new Promise(() => {}); });
    const { base } = await boot();
    await paidAnswer(base);
    expect(started, 'the write was started').toBe(1);
  });

  it('the REAL store with a database that cannot be opened: 200, the answer, and one log line', async () => {
    const { base } = await boot();
    const { closeDb } = await import('../../src/lib/performance-db.js');
    closeDb();
    vi.stubEnv('PERFORMANCE_DB_PATH', path.join(dir, 'not-a-directory', 'x', 'performance.db'));
    fs.writeFileSync(path.join(dir, 'not-a-directory'), 'a file where the database folder should be');
    await paidAnswer(base);
    expectOneFailedWrite();
  });
});

describe('AC1.3 — what each settle answer writes', () => {
  const TOOL = '/a2mcp/scan_funding_arb';
  const row = (state: string, ref: string | null = TX_XLAYER): Row => ({
    payer_wallet: OUTSIDE, rail: 'xlayer-usdt0', tool: 'scan_funding_arb', amount: '10000', settlement_state: state, settlement_ref: ref,
  });
  const CASES: Array<[string, Record<string, unknown>, number, Row[], string?]> = [
    ['success', { success: true, status: 'success', transaction: TX_XLAYER }, 200, [row('SETTLED')]],
    ['success without a status', { success: true, transaction: TX_XLAYER }, 200, [row('SETTLED')]],
    ['pending', { success: true, status: 'pending', transaction: TX_XLAYER }, 200, [row('CLAIMED_PENDING')]],
    ['pending without a transaction', { success: true, status: 'pending', transaction: '' }, 200, [row('CLAIMED_PENDING', null)]],
    ['timeout with a transaction', { success: false, status: 'timeout', transaction: TX_XLAYER }, 402, [row('CLAIMED_PENDING')]],
    ['timeout without a transaction', { success: false, status: 'timeout', transaction: '' }, 402, []],
    ['failure', { success: false, errorReason: 'insufficient_funds', transaction: '' }, 402, []],
    ['sampling', { success: false, sampling: true, transaction: '' }, 200, []],
    ['sampling that names a transaction', { success: true, status: 'success', extensions: { sampling: true }, transaction: TX_XLAYER }, 200, []],
    // OKX's own test calls of 2026-12-24 named no transaction. Each was a SETTLED row, and none is a payment on the chain.
    ['success with an empty transaction', { success: true, status: 'success', transaction: '' }, 200, [], 'status=success sampling-in-payment=no; response keys: network,success,status,transaction'],
    ['success with an empty transaction and no status', { success: true, transaction: '' }, 200, [], 'status=none sampling-in-payment=no; response keys: network,success,transaction'],
    ['success without a transaction key', { success: true, status: 'success' }, 200, [], 'status=success sampling-in-payment=no; response keys: network,success,status'],
  ];
  it.each(CASES)('%s', async (_name, answer, status, want, unnamed) => {
    answers.okx = () => ({ network: 'eip155:196', ...answer });
    const { base } = await boot();
    const res = await pay(`${base}${TOOL}`);
    expect(res.status).toBe(status);
    if (status === 200) expect(await res.json()).toMatchObject({ opportunities: [] });
    await settled();
    expect(await ledger()).toEqual(want);
    expect(failedWrites()).toEqual([]);
    expect(unnamedSettles()).toEqual(unnamed ? [`${UNNAMED} tool=scan_funding_arb ${unnamed}`] : []);
  });

  it("a success without a transaction is one line whatever OKX sends and whoever paid: the route's tool, no value, 20 keys at most, no refusal", async () => {
    const { buildOkxHttpResourceServer, okxA2mcpTools } = await import('../../src/lib/okx-a2mcp.js');
    const { _pendingRefusalsForTest } = await import('../../src/lib/refusal-counter.js');
    const nonce = freshNonce();
    const more = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${i}`, OUTSIDE]));
    const facilitator = {
      async getSupported() {
        return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:196' }], extensions: [], signers: { 'eip155:196': [OUTSIDE] } };
      },
      async verify() { return { isValid: true, payer: OUTSIDE }; },
      async settle() { return { success: true, status: OUTSIDE, transaction: ' ', payer: OUTSIDE, [OUTSIDE]: 1, [nonce]: 1, 'two\nlines': 1, ...more }; },
    };
    const http = buildOkxHttpResourceServer(facilitator as never, okxA2mcpTools(), OKX_ENV.OKX_A2MCP_PAYTO);
    await http.initialize();
    const requirements = { scheme: 'exact', network: 'eip155:196', asset: OUTSIDE, amount: '20000', payTo: OUTSIDE, maxTimeoutSeconds: 300, extra: { name: 'USD₮0' } };
    const payload = { x402Version: 2, accepted: requirements, extensions: { sampling: false }, payload: { signature: '0x', authorization: { from: '0x1234', nonce } } };
    for (const tool of ['get_trade_call', 'not_a_tool']) {
      await http.processSettlement(payload as never, requirements as never, undefined, { request: { path: `/a2mcp/${tool}`, method: 'POST' } } as never);
    }
    await settled();
    const keys = `success,status,transaction,payer,<other>,<other>,<other>,${Object.keys(more).slice(0, 13).join(',')},…`;
    expect(unnamedSettles()).toEqual(['get_trade_call', '<other>'].map((tool) => `${UNNAMED} tool=${tool} status=<other> sampling-in-payment=yes; response keys: ${keys}`));
    expect([await ledger(), failedWrites(), _pendingRefusalsForTest()]).toEqual([[], [], []]);
  });

  it('AC1.4 — timeout, then success on the next status read: the buyer is served; a later success promotes the same row', async () => {
    const { base } = await boot();
    const nonce = freshNonce();
    answers.okx = () => ({ success: false, status: 'timeout', transaction: TX_XLAYER, network: 'eip155:196' });
    answers.okxStatus = () => ({ success: true, status: 'success', transaction: TX_XLAYER, network: 'eip155:196' });
    const served = await pay(`${base}${TOOL}`, { nonce });
    expect(served.status).toBe(200);
    expect(await served.json()).toMatchObject({ opportunities: [] });
    await settled();
    expect(await ledger()).toEqual([row('CLAIMED_PENDING')]);

    answers.okx = () => ({ success: true, status: 'success', transaction: TX_XLAYER, network: 'eip155:196' });
    expect((await pay(`${base}${TOOL}`, { nonce })).status).toBe(200);
    await settled();
    expect(await ledger()).toEqual([row('SETTLED')]);
    expect(failedWrites()).toEqual([]);
  });

  it('the same authorization twice is one row, and a late `pending` never un-settles it', async () => {
    const { base } = await boot();
    const nonce = freshNonce();
    for (const status of ['success', 'success', 'pending']) {
      answers.okx = () => ({ success: true, status, transaction: TX_XLAYER, network: 'eip155:196' });
      expect((await pay(`${base}${TOOL}`, { nonce })).status).toBe(200);
      await settled();
    }
    expect(await ledger()).toEqual([row('SETTLED')]);
    expect(failedWrites()).toEqual([]);
  });

  it('the tool comes from the route, in whatever spelling it was called; a payload naming another tool changes nothing', async () => {
    const { base } = await boot();
    const resource = { url: 'https://api.algovault.com/a2mcp/get_market_regime', description: 'get_market_regime', mimeType: 'application/json' };
    for (const spelling of [TOOL, '/A2MCP/Scan_Funding_Arb', `${TOOL}/`]) {
      expect((await pay(`${base}${spelling}`, { resource })).status, spelling).toBe(200);
    }
    await vi.waitFor(async () => expect((await ledger()).map((r) => r.tool)).toEqual(Array(3).fill('scan_funding_arb')), { timeout: 3_000 });
  });

  it('every listed tool is stored under the name the Base route stores; a route that is not listed is `unattributed`', async () => {
    const { buildOkxHttpResourceServer, okxA2mcpTools } = await import('../../src/lib/okx-a2mcp.js');
    const { HTTP_TOOLS } = await import('../../src/lib/x402-http-routes.js');
    const { TOOL_UNATTRIBUTED } = await import('../../src/lib/x402-idempotency-store.js');
    const facilitator = {
      async getSupported() {
        return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:196' }], extensions: [], signers: { 'eip155:196': [OUTSIDE] } };
      },
      async verify() { return { isValid: true, payer: OUTSIDE }; },
      async settle() { return answers.okx(); },
    };
    const http = buildOkxHttpResourceServer(facilitator as never, okxA2mcpTools(), OKX_ENV.OKX_A2MCP_PAYTO);
    await http.initialize();
    const want: string[] = [];
    for (const tool of [...okxA2mcpTools(), 'not_a_tool']) {
      const requirements = { scheme: 'exact', network: 'eip155:196', asset: OUTSIDE, amount: '10000', payTo: OUTSIDE, maxTimeoutSeconds: 300, extra: { name: 'USD₮0' } };
      const payload = { x402Version: 2, accepted: requirements, payload: { signature: '0x', authorization: { from: OUTSIDE, nonce: freshNonce() } } };
      await http.processSettlement(payload as never, requirements as never, undefined, { request: { path: `/a2mcp/${tool}`, method: 'POST' } } as never);
      want.push(tool === 'get_trade_call' ? 'get_trade_signal' : tool === 'not_a_tool' ? TOOL_UNATTRIBUTED : tool);
    }
    await vi.waitFor(async () => expect((await ledger()).map((r) => r.tool)).toEqual(want), { timeout: 3_000 });
    expect(want).toContain('get_trade_signal');
    for (const t of want.slice(0, -1)) expect(HTTP_TOOLS as readonly string[]).toContain(t);
  });

  it.each<[string, Payment]>([
    ['payer', { from: undefined }],
    ['payer (not an address)', { from: '0x1234' }],
    ['nonce', { nonce: undefined }],
  ])('money moved but the %s is unreadable: no row, one log line', async (_what, p) => {
    const { base } = await boot();
    expect((await pay(`${base}${TOOL}`, p)).status).toBe(200);
    await settled();
    expect(await ledger()).toEqual([]);
    expectOneFailedWrite();
  });

  it('stub mode settles nothing, so it writes nothing', async () => {
    const { base, a2mcp } = await boot(OKX_STUB_ENV);
    expect(a2mcp).toContain(TOOL);
    const res = await realFetch(`${base}${TOOL}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-payment': 'anything' }, body: '{}' });
    expect(res.status).toBe(200);
    await settled();
    expect(await ledger()).toEqual([]);
  });
});

describe('AC1.6 — every requirement a 402 advertises has a named rail', () => {
  it('all routes of all three rails, and a planted requirement on an unlisted network is caught', async () => {
    const { railForRequirement, RAIL_UNKNOWN } = await import('../../src/lib/x402-idempotency-store.js');
    const { base, x402, a2mcp } = await boot();
    const advertised: Array<{ route: string; accept: Accept }> = [];
    for (const route of [...x402, ...a2mcp]) {
      for (const accept of (await challenge(`${base}${route}`)).accepts) advertised.push({ route, accept });
    }
    const unnamed = (list: typeof advertised) => list
      .filter(({ accept }) => railForRequirement(accept) === RAIL_UNKNOWN)
      .map(({ route, accept }) => `${route} ${accept.network}|${accept.extra?.name}`);

    expect(unnamed(advertised)).toEqual([]);
    // The corpus is real: Base and Circle on every x402 route, X Layer on every okx.ai route.
    const networks = advertised.map(({ accept }) => accept.network);
    expect(networks.filter((n) => n === 'eip155:8453')).toHaveLength(x402.length);
    expect(networks.filter((n) => n === 'eip155:10')).toHaveLength(x402.length);
    expect(networks.filter((n) => n === 'eip155:196')).toHaveLength(a2mcp.length);
    expect(x402.length).toBeGreaterThan(0);
    expect(a2mcp.length).toBeGreaterThan(0);

    const planted = { route: '/planted', accept: { ...advertised[0]!.accept, network: 'eip155:1' } };
    expect(unnamed([...advertised, planted])).toEqual([`/planted eip155:1|${planted.accept.extra?.name}`]);
  });
});
