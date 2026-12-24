/**
 * OPS-A2MCP-SERVED-TRUTH-W1 CH2-A — the okx.ai A2MCP LIVE rail on a REAL Express app, through the REAL
 * `@okxweb3/x402-express` middleware and `@okxweb3/x402-core` settle path. Only the network is faked.
 *
 *   F9 (A2): with the facilitator healthy, an UNPAID POST to /a2mcp/<tool> gets 402 — the payment
 *   middleware sees the full `req.path` because rail-mount's dispatcher is app-level. A negative
 *   control mounts the same middleware inside a router at /a2mcp and shows it serves the paid route
 *   FREE, so the regression this pins is real, not hypothetical.
 *
 *   A3: SamplingAwareFacilitator — `{ success: false, sampling: true }` from the inner facilitator is
 *   served (200 + the handler's body), whatever its `status`; `{ success: false }` without the flag stays a 402.
 *
 *   OPS-A2MCP-PRE-TRADE-CHECK-W1: its settle-status read has a time limit. What the buyer then gets is
 *   AC1.5 in tests/unit/okx-a2mcp-pre-trade-check.test.ts.
 *
 *   OPS-A2MCP-PAYMENT-PAGE-W1 AC3.2: on the live rail's times one status call asks until OKX says how the settle
 *   ended. What the buyer then gets is AC3.2 in tests/unit/okx-a2mcp-payment-page.test.ts.
 *
 * A settle here reaches the ledger hook, so the file has its own in-memory ledger: never the
 * developer's, never CI's Postgres. What the hook writes is tests/unit/x402-paid-call-ledger.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express, { type Express } from 'express';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { paymentMiddlewareFromHTTPServer } from '@okxweb3/x402-express';
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader, decodePaymentResponseHeader } from '@okxweb3/x402-core/http';
import {
  mountOkxA2mcpRoutes,
  buildOkxHttpResourceServer,
  SamplingAwareFacilitator,
  SETTLE_STATUS_READ_LIMIT_MS,
  okxA2mcpTools,
} from '../../src/lib/okx-a2mcp.js';
import { dbQuery } from '../../src/lib/performance-db.js';
import { servedState, _resetRailServedStateForTest } from '../../src/lib/rail-served-state.js';
import { _pendingRefusalsForTest, _resetRefusalCounterForTest } from '../../src/lib/refusal-counter.js';
import { ensureProcessedX402PaymentsSchema } from '../../src/lib/x402-idempotency-store.js';

vi.hoisted(() => {
  process.env.PERFORMANCE_DB_PATH = ':memory:';
  delete process.env.DATABASE_URL;
});

const CREDS = { OKX_AI_ENABLED: 'true', OKX_API_KEY: 'k', OKX_SECRET_KEY: 's', OKX_PASSPHRASE: 'p', OKX_A2MCP_PAYTO: '0x62366c50e1bb14ed4ff2b6c8c143f6049df075b9' };
const PAYTO = CREDS.OKX_A2MCP_PAYTO;

const SUPPORTED = {
  kinds: [{ scheme: 'exact', network: 'eip155:196', x402Version: 2, extra: null }],
  signers: { 'eip155:196': ['0x0000000000000000000000000000000000000001'] },
  extensions: [],
};

const realFetch = globalThis.fetch;
const noTimers = { setTimeout: () => 0, now: () => Date.now(), random: () => 0.5 };

async function listen(app: Express): Promise<{ base: string; server: Server }> {
  const server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, server };
}

describe('LIVE a2mcp rail — F9: the payment middleware sees the full path', () => {
  let server: Server | undefined;
  beforeEach(() => _resetRailServedStateForTest());
  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    _resetRailServedStateForTest();
    if (server) await new Promise((r) => server!.close(r));
    server = undefined;
  });

  it('healthy facilitator → served live; an UNPAID POST /a2mcp/<tool> is 402, never the handler', async () => {
    // Only OKX calls are faked; the test's own requests to the local server use the real fetch.
    vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: RequestInit) => (
      String(url).startsWith('https://web3.okx.com')
        ? new Response(JSON.stringify({ data: SUPPORTED }), { status: 200, headers: { 'content-type': 'application/json' } })
        : realFetch(url, init)
    )));
    const app = express();
    const mounted = await mountOkxA2mcpRoutes(app, CREDS, { timers: noTimers });
    expect(mounted.length).toBeGreaterThan(0);
    expect(servedState().a2mcp).toMatchObject({ status: 'served', mode: 'live' });
    const l = await listen(app); server = l.server;

    for (const tool of okxA2mcpTools()) {
      const res = await realFetch(`${l.base}/a2mcp/${tool}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"coin":"BTC"}' });
      expect(res.status, `unpaid POST /a2mcp/${tool}`).toBe(402);
      expect(res.headers.get('payment-required')).toBeTruthy();
    }
  });

  it('NEGATIVE CONTROL: the same middleware inside a router at /a2mcp serves the paid route FREE (why A2 is app-level)', async () => {
    const fake = { getSupported: async () => SUPPORTED, verify: async () => ({ isValid: true }), settle: async () => ({ success: true }) } as never;
    const hs = buildOkxHttpResourceServer(fake, okxA2mcpTools(), PAYTO);
    await hs.initialize();
    const app = express();
    const router = express.Router();
    router.use(paymentMiddlewareFromHTTPServer(hs, undefined, undefined, false));
    router.post('/get_trade_call', (_q, r) => r.json({ served: 'free' }));
    app.use('/a2mcp', router);
    const l = await listen(app); server = l.server;
    const res = await realFetch(`${l.base}/a2mcp/get_trade_call`, { method: 'POST' });
    expect(res.status).toBe(200); // req.path is '/get_trade_call' inside the router → no payment required
  });
});

describe('SamplingAwareFacilitator (A3) — okx.ai UA §7.7 sampling calls are answered free', () => {
  let server: Server | undefined;
  afterEach(async () => {
    vi.restoreAllMocks();
    if (server) await new Promise((r) => server!.close(r));
    server = undefined;
  });

  /** A real app: the real payment middleware over the wrapper over a fake inner facilitator. */
  async function appWith(settle: () => Promise<Record<string, unknown>>) {
    const inner = {
      getSupported: async () => SUPPORTED,
      verify: async () => ({ isValid: true, payer: '0x00000000000000000000000000000000000000aa' }),
      settle: vi.fn(settle),
      getSettleStatus: vi.fn(async () => ({ success: false, status: 'failed' })),
    };
    const wrapper = new SamplingAwareFacilitator(inner as never);
    const hs = buildOkxHttpResourceServer(wrapper, okxA2mcpTools(), PAYTO);
    await hs.initialize();
    const app = express();
    app.use(paymentMiddlewareFromHTTPServer(hs, undefined, undefined, false));
    app.post('/a2mcp/get_trade_call', (_q, r) => r.json({ verdict: 'HOLD', served: true }));
    const l = await listen(app); server = l.server;
    return { base: l.base, inner, wrapper };
  }

  /** Build a payment header from the route's own 402 challenge (so requirements match exactly). */
  async function paidHeaders(base: string, nonce = `0x${'22'.repeat(32)}`): Promise<Record<string, string>> {
    const unpaid = await realFetch(`${base}/a2mcp/get_trade_call`, { method: 'POST' });
    expect(unpaid.status).toBe(402);
    const required = decodePaymentRequiredHeader(unpaid.headers.get('payment-required')!);
    const payload = {
      x402Version: 2,
      resource: required.resource,
      accepted: required.accepts[0],
      payload: {
        signature: `0x${'11'.repeat(65)}`,
        authorization: {
          from: '0x00000000000000000000000000000000000000aa',
          to: PAYTO,
          value: String(required.accepts[0].amount),
          validAfter: '0',
          validBefore: String(Math.floor(Date.now() / 1000) + 600),
          nonce,
        },
      },
    };
    return { 'content-type': 'application/json', 'payment-signature': encodePaymentSignatureHeader(payload as never) };
  }

  it('settle → { success:false, sampling:true } ⇒ 200 + the handler body (served free, counted once)', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { base, inner, wrapper } = await appWith(async () => ({ success: false, sampling: true, transaction: '', network: 'eip155:196' }));
    const res = await realFetch(`${base}/a2mcp/get_trade_call`, { method: 'POST', headers: await paidHeaders(base), body: '{}' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ verdict: 'HOLD', served: true });
    expect(inner.settle).toHaveBeenCalledTimes(1);
    expect(wrapper.samplingCount()).toBe(1);
    const lines = log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('sampling settle'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('response keys: success,sampling,transaction,network'); // key NAMES only
  });

  it("a payment is searched for a key of its own however deep it goes, and without a route the tool has no name", async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    let payment: unknown = { sampling: 1 };
    for (let level = 0; level < 100_000; level++) payment = [payment];
    const wrapper = new SamplingAwareFacilitator({ settle: async () => ({ success: false, sampling: true }) } as never);
    expect(await wrapper.settle(payment as never, {} as never)).toEqual({ success: true, sampling: true });
    expect(log.mock.calls).toEqual([['[okx-a2mcp] sampling settle (okx.ai UA §7.7) — served free: tool=<other> transaction=none sampling-in-payment=yes; response keys: success,sampling']]);
  });

  it('sampling flagged under extensions.sampling is recognised too', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { base } = await appWith(async () => ({ success: false, extensions: { sampling: true }, transaction: '', network: 'eip155:196' }));
    const res = await realFetch(`${base}/a2mcp/get_trade_call`, { method: 'POST', headers: await paidHeaders(base), body: '{}' });
    expect(res.status).toBe(200);
  });

  it('settle → { success:false } WITHOUT the flag ⇒ 402, the buffered body is discarded', async () => {
    const { base, wrapper } = await appWith(async () => ({ success: false, errorReason: 'insufficient_funds', transaction: '', network: 'eip155:196' }));
    const res = await realFetch(`${base}/a2mcp/get_trade_call`, { method: 'POST', headers: await paidHeaders(base), body: '{}' });
    expect(res.status).toBe(402);
    expect(JSON.stringify(await res.json())).not.toContain('"served":true');
    expect(wrapper.samplingCount()).toBe(0);
  });

  it('a normal successful settle is untouched (200, no sampling count)', async () => {
    const { base, wrapper } = await appWith(async () => ({ success: true, transaction: `0x${'ab'.repeat(32)}`, network: 'eip155:196', payer: '0x00000000000000000000000000000000000000aa' }));
    const res = await realFetch(`${base}/a2mcp/get_trade_call`, { method: 'POST', headers: await paidHeaders(base), body: '{}' });
    expect(res.status).toBe(200);
    expect(wrapper.samplingCount()).toBe(0);
  });

  it('sampling:false or a non-boolean flag is NOT sampling (strict === true)', async () => {
    const { base } = await appWith(async () => ({ success: false, sampling: 'true', transaction: '', network: 'eip155:196' }));
    const res = await realFetch(`${base}/a2mcp/get_trade_call`, { method: 'POST', headers: await paidHeaders(base), body: '{}' });
    expect(res.status).toBe(402);
  });

  // The SDK reads a `timeout` before it reads `success`.
  describe('a settle answer whose `status` says timeout', () => {
    const TX = `0x${'ab'.repeat(32)}`;

    /** One paid call, and everything it left behind. */
    async function timedOut(said: Record<string, unknown>) {
      vi.spyOn(console, 'log').mockImplementation(() => {});
      _resetRefusalCounterForTest();
      ensureProcessedX402PaymentsSchema();
      const nonce = `0x${randomBytes(32).toString('hex')}`;
      const { base, inner, wrapper } = await appWith(async () => ({ success: false, status: 'timeout', network: 'eip155:196', ...said }));
      const res = await realFetch(`${base}/a2mcp/get_trade_call`, { method: 'POST', headers: await paidHeaders(base, nonce), body: '{}' });
      const rows = await dbQuery<{ settlement_state: string }>('SELECT settlement_state FROM processed_x402_payments WHERE nonce = ?', [nonce]);
      return {
        status: res.status,
        body: await res.json(),
        receipt: decodePaymentResponseHeader(res.headers.get('payment-response')!),
        sampled: wrapper.samplingCount(),
        statusReads: inner.getSettleStatus.mock.calls.length,
        refused: _pendingRefusalsForTest().map(({ reason }) => reason),
        rows: rows.map((row) => row.settlement_state),
      };
    }

    it.each([
      ['no transaction, flagged at the top level', { transaction: '', sampling: true }],
      ['no transaction, flagged under `extensions`', { transaction: '', extensions: { sampling: true } }],
      ['a transaction, flagged at the top level', { transaction: TX, sampling: true }],
      ['a transaction, flagged under `extensions`', { transaction: TX, extensions: { sampling: true } }],
    ])('%s: a free test, served at once', async (_how, said) => {
      expect(await timedOut(said)).toEqual({
        status: 200, body: { verdict: 'HOLD', served: true }, receipt: { success: true, network: 'eip155:196', ...said },
        sampled: 1, statusReads: 0, refused: [], rows: [],
      });
    });

    it.each([{}, { sampling: false }, { sampling: 'true' }, { sampling: 1 }, { extensions: { sampling: 'true' } }])('a transaction and %j: a payment, so OKX is asked how it ended', async (flag) => {
      expect(await timedOut({ transaction: TX, ...flag })).toEqual({
        status: 402, body: {}, receipt: { success: false, status: 'timeout', network: 'eip155:196', transaction: TX, ...flag },
        sampled: 0, statusReads: 1, refused: ['okx_settle_failed'], rows: ['CLAIMED_PENDING'],
      });
    });
  });
});

describe('SamplingAwareFacilitator — a settle-status read that never answers is given up', () => {
  const TX = `0x${'ab'.repeat(32)}`;
  /** The wrapper over an inner client whose status read is `read`. */
  const over = (read: (tx: string) => Promise<unknown>, limitMs?: number) => {
    const getSettleStatus = vi.fn(read);
    return { wrapper: new SamplingAwareFacilitator({ getSettleStatus } as never, limitMs), getSettleStatus };
  };
  afterEach(() => { vi.useRealTimers(); });

  it('rejects at the limit, which the SDK takes as "no answer yet"', async () => {
    const { wrapper, getSettleStatus } = over(() => new Promise(() => {}), 20);
    const giveUp = new Promise((r) => { setTimeout(() => r('still waiting'), 500); });
    const got = await Promise.race([wrapper.getSettleStatus(TX).catch((e: Error) => e), giveUp]);
    expect(got).toBeInstanceOf(Error);
    expect((got as Error).message).toContain('20 ms');
    expect(getSettleStatus.mock.calls).toEqual([[TX]]);
  });

  it('two reads at the default limit fit the SDK\'s 5-second poll: 3 seconds each', () => {
    expect(SETTLE_STATUS_READ_LIMIT_MS).toBe(3_000);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['an answer', async () => ({ success: true, status: 'success', transaction: TX })],
    ['the client\'s own failure', async () => { throw new Error('OKX getSettleStatus failed: 500'); }],
  ])('%s in time passes through as it is, and no timer is left running', async (_what, read) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const want = await read().catch((e: Error) => e.message);
    const { wrapper } = over(read);
    expect(await wrapper.getSettleStatus(TX).catch((e: Error) => e.message)).toEqual(want);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('SamplingAwareFacilitator — one status call asks until OKX says success or failed', () => {
  const TX = `0x${'ab'.repeat(32)}`;
  const SUCCESS = { success: true, status: 'success', transaction: TX };
  const PENDING = { success: true, status: 'pending', transaction: TX };
  /** OKX's own example of a transaction that is not in its records. */
  const NOT_FOUND = { success: false, errorReason: 'not_found', errorMessage: `Transaction not found for txHash: ${TX}`, payer: null, transaction: null, network: null, status: null };
  const REVERTED = { success: false, status: 'failed', errorReason: 'transaction_reverted' };
  const TIME_UP = 'no settle status within 10000 ms';
  type Read = () => unknown;
  const silent: Read = () => new Promise(() => {});
  const failing: Read = async () => { throw new Error('OKX getSettleStatus failed: 500'); };
  const says = (answer: unknown, after?: number): Read => async () => {
    if (after) await new Promise((resolve) => { setTimeout(resolve, after); });
    return answer;
  };

  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); });
  afterEach(() => { vi.useRealTimers(); });

  // what OKX does, its reads in turn, when each was asked, when the call ended, and with what
  it.each<[string, Read[], number[], number, unknown]>([
    ['nothing answers', [silent, silent, silent, silent], [0, 3_000, 6_000, 9_000], 10_000, TIME_UP],
    ['the first read answers after 8 seconds', [says(SUCCESS, 8_000), silent, silent], [0, 3_000, 6_000], 8_000, SUCCESS],
    ['a later read answers before the first', [says(PENDING, 9_500), says(SUCCESS, 500)], [0, 3_000], 3_500, SUCCESS],
    ['pending twice, then success', [says(PENDING), says(PENDING), says(SUCCESS)], [0, 3_000, 6_000], 6_000, SUCCESS],
    ['pending under success: false is not a failure', [says({ success: false, status: 'pending' }), says(SUCCESS)], [0, 3_000], 3_000, SUCCESS],
    ['two fields that disagree are no answer', [says({ success: false, status: 'success' }), says(SUCCESS)], [0, 3_000], 3_000, SUCCESS],
    ['a read that throws, one that fails, an error envelope, then success', [() => { throw new Error('no client'); }, failing, says({ code: '50011', msg: 'Too Many Requests', data: null }), says(SUCCESS)], [0, 3_000, 6_000, 9_000], 9_000, SUCCESS],
    ['an empty answer, then success', [says(null), says(undefined), says('ok'), says(SUCCESS)], [0, 3_000, 6_000, 9_000], 9_000, SUCCESS],
    ['failed, however `success` reads', [says({ success: true, status: 'failed', errorReason: 'insufficient_funds' })], [0], 0, { success: false, status: 'failed', errorReason: 'insufficient_funds' }],
    ['failed without a status', [says({ success: false })], [0], 0, { success: false }],
    ['failed without a status, for a reason', [says({ success: false, errorReason: 'expired' })], [0], 0, { success: false, errorReason: 'expired' }],
    ['not found, then success', [says(NOT_FOUND), says(SUCCESS)], [0, 3_000], 3_000, SUCCESS],
    ['not found, then failed', [says(NOT_FOUND), says(REVERTED)], [0, 3_000], 3_000, REVERTED],
    ['failed, though the reason is not_found', [says({ ...NOT_FOUND, status: 'failed' })], [0], 0, { ...NOT_FOUND, status: 'failed' }],
    ['only not found: its last answer', [says(NOT_FOUND), says(NOT_FOUND), says(NOT_FOUND), says(NOT_FOUND)], [0, 3_000, 6_000, 9_000], 9_000, NOT_FOUND],
    ['only pending: its last answer', [says(PENDING), says(PENDING), says(PENDING), says(PENDING)], [0, 3_000, 6_000, 9_000], 9_000, PENDING],
    ['only failures: the last one', [failing, failing, failing, failing], [0, 3_000, 6_000, 9_000], 9_000, 'OKX getSettleStatus failed: 500'],
  ])('%s', async (_what, reads, askedAt, endedAt, end) => {
    const from = Date.now();
    const asked: number[] = [];
    const ends: unknown[] = [];
    const inner = { getSettleStatus: (tx: string) => { expect(tx).toBe(TX); asked.push(Date.now() - from); return reads[asked.length - 1]!(); } };
    const ended = (how: unknown) => { ends.push([Date.now() - from, how]); };
    new SamplingAwareFacilitator(inner as never, 3_000, 10_000).getSettleStatus(TX).then(ended, (error: Error) => ended(error.message));
    await vi.advanceTimersByTimeAsync(60_000);
    expect({ asked, ends }).toEqual({ asked: askedAt, ends: [[endedAt, end]] });
    expect(vi.getTimerCount()).toBe(0);
  });
});
