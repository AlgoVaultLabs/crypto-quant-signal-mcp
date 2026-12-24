/**
 * OPS-A2MCP-PRE-TRADE-CHECK-W1 CH1 — `pre_trade_check` sells on okx.ai, and each paid check is logged under its payer.
 *
 * Both paid rails run on ONE Express server through their REAL mounts, over a REAL Postgres engine (PGlite): the
 * tool is hosted-only, so the pipeline refuses it on SQLite. "As on Base" is measured, not assumed: the same check
 * is paid on `/a2mcp` and on `/x402`, and the rows are compared.
 *
 * STUBBED: the two facilitators (Base at `createFacilitatorClient`, okx.ai at the HTTP calls its SDK makes to
 * web3.okx.com), the tool's market data (the offline world) and the database driver. No key, no real payment, and
 * every wallet here is made up.
 *
 *   AC1.1  unpaid GET and POST: 402, X Layer, 20000 base units, the other routes' payTo
 *   AC1.2  a paid check: its receipt, one check row and two leaves as on Base, one SETTLED payment; the address
 *          is in the payments table only
 *   AC1.3  a payer that can't be read: served, and the row names nobody
 *   AC1.4  a refused call: no settle request, no check row, no payments row
 *   AC1.5  a settle-status read that never answers: the ordinary timeout answer, within 15 seconds (10 until
 *          OPS-A2MCP-PAYMENT-PAGE-W1 AC3.2, which waits for a slow confirmation up to 10)
 *   AC1.6  okx.ai rows can't stand in for missing ones in the log-parity leg
 *   audit  the equity can't be worked out from a check row, on either rail
 *
 * OPS-A2MCP-PAYMENT-PAGE-W1 AC3.1: what the real tool refuses, and a payment OKX refuses, is one `refusal_counts` row.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, encodePaymentSignatureHeader } from '@okxweb3/x402-core/http';
import type { PreTradeCheckDeps } from '../../src/tools/pre-trade-check.js';

vi.setConfig({ testTimeout: 30_000 });

// Before the imports below: the payments store picks its SQL dialect from DATABASE_URL when it loads.
vi.hoisted(() => {
  delete process.env.CQS_API_KEY;
  Object.assign(process.env, {
    DATABASE_URL: 'postgres://127.0.0.1:1/never-dialled',
    X402_WALLET_ADDRESS: '0x1111111111111111111111111111111111111111',
    X402_NETWORK: 'base-mainnet',
    X402_FACILITATOR: 'cdp',
    BAZAAR_DISCOVERABLE: 'true',
    CIRCLE_GATEWAY_ENABLED: 'false',
    CDP_API_KEY_ID: 'test-id',
    CDP_API_KEY_SECRET: 'test-secret',
    ALGOVAULT_IP_HASH_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  });
});

const pg = vi.hoisted(() => ({
  db: null as null | { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>; exec: (sql: string) => Promise<unknown> },
  chain: Promise.resolve() as Promise<unknown>,
  issued: 0,
  /** Writes nobody awaits that Postgres refused. */
  failedWrites: [] as string[],
  /** How many of the next check inserts fail. */
  failCheckInserts: 0,
}));
const ctl = vi.hoisted(() => ({ world: null as null | (() => PreTradeCheckDeps) }));

vi.mock('../../src/lib/performance-db.js', async (orig) => {
  // One queue: a statement sees every table an earlier one created, which PgBackend's DDL barrier guarantees.
  const issue = <T>(run: () => Promise<T>): Promise<T> => {
    pg.issued += 1;
    const p = pg.chain.then(run);
    pg.chain = p.catch(() => undefined);
    return p;
  };
  // PgBackend's own placeholder rewrite (`?` → `$n`).
  const numbered = (sql: string): string => { let i = 0; return sql.replace(/\?/g, () => `$${++i}`); };
  const write = (sql: string, run: () => Promise<unknown>): void => {
    issue(run).catch((e: unknown) => { pg.failedWrites.push(`${String(e)} :: ${sql.replace(/\s+/g, ' ').trim().slice(0, 80)}`); });
  };
  return {
    ...(await orig<typeof import('../../src/lib/performance-db.js')>()),
    isPgBackend: () => true,
    dbExec: (sql: string) => write(sql, () => pg.db!.exec(sql)),
    dbRun: (sql: string, ...params: unknown[]) => write(sql, () => pg.db!.query(numbered(sql), params)),
    dbQuery: (sql: string, params: unknown[] = []) => issue(async () => {
      if (pg.failCheckInserts > 0 && sql.includes('INSERT INTO pre_trade_checks')) {
        pg.failCheckInserts -= 1;
        throw new Error('connection terminated unexpectedly');
      }
      return (await pg.db!.query(numbered(sql), params)).rows;
    }),
    // These two open the module's own backend; neither is what this file is about.
    recordFunnelEvent: () => {},
    upsertAgentSession: async () => {},
  };
});
vi.mock('../../src/lib/x402-facilitator.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/x402-facilitator.js')>()),
  createFacilitatorClient: () => ({
    async getSupported() {
      return { kinds: [{ x402Version: 2, scheme: 'exact', network: 'eip155:8453', extra: {} }], extensions: ['bazaar'], signers: {} };
    },
    async verify() { return { isValid: true }; },
    async settle() { return { success: true, transaction: `0x${'b5'.repeat(32)}`, network: 'eip155:8453' }; },
  }),
}));
vi.mock('../../src/tools/pre-trade-check.js', async (orig) => {
  const m = await orig<typeof import('../../src/tools/pre-trade-check.js')>();
  return { ...m, runPreTradeCheck: async (p: never, lic: never, deps?: PreTradeCheckDeps) => m.runPreTradeCheck(p, lic, deps ?? ctl.world!()) };
});

import { initAnalytics } from '../../src/lib/analytics.js';
import { oddsLeaf, oddsRecordFromRow, verdictLeaf, verdictRecordFromRow, type CheckRowLedgerSource } from '../../src/lib/call-ledger.js';
import { initQuotaDb } from '../../src/lib/license.js';
import { callerRef } from '../../src/lib/lifecycle/identity.js';
import { mountOkxA2mcpRoutes, okxA2mcpTools } from '../../src/lib/okx-a2mcp.js';
import { countLoggedChecks, countServedChecks } from '../../src/lib/pre-trade-check-log.js';
import { PRE_TRADE_RULES } from '../../src/lib/pre-trade-rules.js';
import { _resetRefusalCounterForTest, flushRefusals } from '../../src/lib/refusal-counter.js';
import { callTool, type ValidatedToolInput } from '../../src/lib/tool-call-pipeline.js';
import { initX402 } from '../../src/lib/x402.js';
import { mountX402HttpRoutes } from '../../src/lib/x402-http-routes.js';
import { judgeLogParity } from '../../src/scripts/pre-trade-health.js';
import type { LicenseInfo } from '../../src/types.js';
import { preTradeWorld } from '../fixtures/pre-trade-world.js';

const NOW = Date.parse('2026-11-06T07:13:01.123Z');
const CHECK = '/a2mcp/pre_trade_check';
const PAYTO = '0x3333333333333333333333333333333333333333';
const OKX_ENV = { OKX_AI_ENABLED: 'true', OKX_API_KEY: 'k', OKX_SECRET_KEY: 's', OKX_PASSPHRASE: 'p', OKX_A2MCP_PAYTO: PAYTO };
const OKX_BASE = 'https://web3.okx.com/api/v6/pay/x402';
const TX = `0x${'c4'.repeat(32)}`;
const BUYER = '0x00000000000000000000000000000000DeadBeef';
const OTHER = '0x00000000000000000000000000000000CafeF00d';
const EQUITY = 987_654_321;
const CALLER_IP = '203.0.113.77';
const ASK = { coin: 'BTC', side: 'long', sizeUsd: 10_000, leverage: 20, stopPct: 2, targetPct: 4, equityUsd: EQUITY, rules: { maxLeverage: 25 } };
const HEX64 = /^(0x)?[0-9a-f]{64}$/;

type Json = Record<string, unknown>;
interface Served extends Json {
  decision: string;
  ledger: { id: string; leaf: string; verify: string };
  rules: { id: string; source: string; limit: number | boolean; value: unknown; result: string; detail: string }[];
}
interface Payment { method?: 'GET' | 'POST'; from?: string; body?: Json; headers?: Record<string, string>; signal?: AbortSignal }

/** OKX's answers; a test replaces one to play another outcome. `settle` is told who pays, `status` which transaction. */
const okx = {
  calls: [] as string[],
  verify: (): Json => ({ isValid: true }),
  settle: (_from: string | undefined): Json => ({ success: true, status: 'success', transaction: TX, network: 'eip155:196' }),
  status: async (_tx: string): Promise<Json> => ({ success: false }),
};
const HEALTHY = { ...okx };
const realFetch = globalThis.fetch;

let db: PGlite;
let server: Server;
let origin = '';
let lines: string[] = [];
let nonceSeq = 0;

beforeAll(async () => {
  db = await PGlite.create();
  pg.db = db;
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (!u.startsWith(OKX_BASE)) return realFetch(url, init);
    const call = u.slice(OKX_BASE.length);
    okx.calls.push(call);
    const json = (data: unknown) => new Response(JSON.stringify({ code: '0', msg: '', data }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (call === '/supported') {
      return json({
        kinds: [{ scheme: 'exact', network: 'eip155:196', x402Version: 2, extra: null }],
        signers: { 'eip155:196': ['0x0000000000000000000000000000000000000001'] }, extensions: [],
      });
    }
    if (call === '/verify') return json(okx.verify());
    if (call === '/settle') return json(okx.settle(JSON.parse(String(init!.body)).paymentPayload.payload.authorization.from));
    if (call.startsWith('/settle/status?')) return json(await okx.status(new URL(u).searchParams.get('txHash')!));
    return new Response('{}', { status: 404 });
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  // As src/index.ts boots them.
  initAnalytics();
  initQuotaDb();
  await initX402();
  const app = express();
  mountX402HttpRoutes(app);
  await mountOkxA2mcpRoutes(app, OKX_ENV, { timers: { setTimeout: () => 0, now: () => Date.now(), random: () => 0.5 } });
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server?.closeAllConnections();
  if (server) await new Promise((r) => server.close(r));
  await pg.chain;
  await db.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const tables = async (): Promise<string[]> =>
  (await db.query<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).rows.map((r) => r.t);

beforeEach(async () => {
  Object.assign(okx, HEALTHY, { calls: [] });
  ctl.world = () => preTradeWorld(NOW);
  pg.failCheckInserts = 0;
  pg.failedWrites = [];
  _resetRefusalCounterForTest();
  lines = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); });
  }
  const all = await tables();
  if (all.length > 0) await db.exec(`TRUNCATE ${all.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY CASCADE`);
});
afterEach(async () => {
  await settled();
  expect(pg.failedWrites, 'every write nobody awaits was accepted by Postgres').toEqual([]);
});

/** Every write a request started has finished: the queue is empty and nothing new was issued. */
async function settled(): Promise<void> {
  for (let seen = -1; seen !== pg.issued;) {
    seen = pg.issued;
    await pg.chain;
    await new Promise((r) => setTimeout(r, 25));
  }
}
const rows = async (sql: string): Promise<Json[]> => { await settled(); return (await db.query<Json>(sql)).rows; };
const checkRows = (): Promise<Json[]> => rows('SELECT * FROM pre_trade_checks ORDER BY id');
const payments = (): Promise<Json[]> =>
  rows("SELECT payer_wallet, tool, amount, settlement_state, settlement_ref FROM processed_x402_payments WHERE rail = 'xlayer-usdt0'");
/** Every refusal counted, whole but for its day. */
async function refusals(): Promise<Json[]> {
  await flushRefusals();
  if (!(await tables()).includes('refusal_counts')) return [];
  return rows('SELECT reason, tool, parameter, value, keyed, caller_key, count::int AS count FROM refusal_counts');
}
const refOf = (wallet: string): string | null => callerRef({ licenseKey: null, payerWallet: wallet });

/** The payment header for the first requirement the route's own 402 advertises. */
async function paymentHeader(route: string, from: string | undefined, signal?: AbortSignal): Promise<string> {
  const unpaid = await realFetch(origin + route, { method: 'POST', signal });
  expect(unpaid.status, `unpaid POST ${route}`).toBe(402);
  const required = decodePaymentRequiredHeader(unpaid.headers.get('payment-required')!);
  const accepted = required.accepts[0]!;
  return encodePaymentSignatureHeader({
    x402Version: 2,
    resource: required.resource,
    accepted,
    payload: {
      signature: `0x${'11'.repeat(65)}`,
      authorization: {
        from, to: accepted.payTo, value: accepted.amount, validAfter: '0',
        validBefore: String(Math.floor(Date.now() / 1000) + 600), nonce: `0x${(++nonceSeq).toString(16).padStart(64, '0')}`,
      },
    },
  } as never);
}
/** A POST sends its inputs as JSON. A GET sends them as OKX's buyer does: a string as it is, the rest as JSON text. */
async function pay(route: string, p: Payment = {}): Promise<Response> {
  const { method = 'POST', body = ASK } = p;
  const asText = (value: unknown): string => (typeof value === 'string' ? value : JSON.stringify(value));
  const query = new URLSearchParams(Object.entries(body).map(([name, value]) => [name, asText(value)]));
  return realFetch(origin + route + (method === 'GET' ? `?${query}` : ''), {
    method,
    headers: {
      ...(method === 'POST' ? { 'content-type': 'application/json' } : {}), 'x-forwarded-for': CALLER_IP,
      'payment-signature': await paymentHeader(route, 'from' in p ? p.from : BUYER, p.signal), ...p.headers,
    },
    ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
    signal: p.signal,
  });
}

describe('AC1.1 — unpaid', () => {
  it.each(['GET', 'POST'])('%s → 402: X Layer, 20000 base units, the payTo of the other routes', async (method) => {
    const ask = async (tool: string) => {
      const res = await realFetch(`${origin}/a2mcp/${tool}`, { method });
      expect(res.status, `unpaid ${method} /a2mcp/${tool}`).toBe(402);
      return decodePaymentRequiredHeader(res.headers.get('payment-required')!).accepts[0] as unknown as Json;
    };
    const check = await ask('pre_trade_check');
    expect([check.network, check.amount ?? check.maxAmountRequired]).toEqual(['eip155:196', '20000']);
    const others = okxA2mcpTools().filter((t) => t !== 'pre_trade_check');
    expect(others).toHaveLength(4);
    for (const tool of others) expect((await ask(tool)).payTo, tool).toBe(check.payTo);
    expect(check.payTo).toBe(PAYTO);
  });
});

describe('AC1.2 — paid', () => {
  it('served with its receipt, logged under its payer exactly as the same check paid on Base, one SETTLED payment', async () => {
    // The two buyers are one wallet, spelled differently.
    const [onOkx, onBase] = [await pay(CHECK), await pay('/x402/pre_trade_check', { from: BUYER.toLowerCase() })];
    expect([onOkx.status, onBase.status]).toEqual([200, 200]);
    const [a, b] = [(await onOkx.json()) as Served, (await onBase.json()) as Served];
    for (const { ledger } of [a, b]) {
      expect(ledger).toEqual({ id: expect.stringMatching(/^pcl_[0-9a-f]{32}$/), leaf: expect.stringMatching(HEX64), verify: `verify://check/${ledger.id}` });
    }
    expect(a.decision).toBe(b.decision);

    // One row each; the two agree on everything but the channel and their ids.
    const checks = await checkRows();
    expect(checks.map((r) => [r.channel, r.ledger_id])).toEqual([['a2mcp', a.ledger.id], ['httpX402', b.ledger.id]]);
    const [okxRow, baseRow] = checks.map(({ id: _id, channel: _channel, ledger_id: _ledgerId, ...rest }) => rest);
    expect(okxRow).toEqual(baseRow);
    expect(okxRow!.caller_ref).toBe(refOf(BUYER));
    expect(okxRow!.caller_ref).toMatch(/^pc1:[0-9a-f]{32}$/);

    // Both leaves, and the verdict leaf is the one the buyer was handed.
    const leaves = await rows(`SELECT kind, ref_id, leaf, salt FROM call_ledger WHERE ledger_id = '${a.ledger.id}' ORDER BY kind DESC`);
    expect(leaves).toEqual([
      { kind: 'verdict', ref_id: checks[0]!.id, leaf: a.ledger.leaf, salt: null },
      { kind: 'odds', ref_id: checks[0]!.id, leaf: expect.stringMatching(HEX64), salt: expect.stringMatching(HEX64) },
    ]);

    expect(okx.calls.filter((c) => c === '/settle')).toHaveLength(1);
    expect(await payments()).toEqual([
      { payer_wallet: BUYER.toLowerCase(), tool: 'pre_trade_check', amount: '20000', settlement_state: 'SETTLED', settlement_ref: TX },
    ]);

    // The address is in the payments table and nowhere else; the equity and the caller's IP are nowhere.
    const held: Record<string, string> = {};
    for (const t of await tables()) held[t] = JSON.stringify((await db.query(`SELECT * FROM "${t}"`)).rows).toLowerCase();
    const holding = (text: string) => Object.keys(held).filter((t) => held[t]!.includes(text.toLowerCase()));
    expect(Object.keys(held)).toEqual(expect.arrayContaining(['call_ledger', 'pre_trade_checks', 'processed_x402_payments', 'request_log']));
    expect(holding(BUYER.slice(2))).toEqual(['processed_x402_payments']);
    expect([holding(String(EQUITY)), holding(CALLER_IP)]).toEqual([[], []]);
    expect(lines.filter((l) => l.toLowerCase().includes(BUYER.slice(2).toLowerCase()))).toEqual([]);
  });
});

describe('OPS-A2MCP-PAYMENT-PAGE-W1 AC2.5 — paid with GET', () => {
  it('the answer, price, payment row and check row of the same POST', async () => {
    const [byPost, byGet] = [await pay(CHECK), await pay(CHECK, { method: 'GET' })];
    expect([byPost.status, byGet.status]).toEqual([200, 200]);
    const [a, b] = [(await byPost.json()) as Served, (await byGet.json()) as Served];
    expect(b).toEqual({ ...a, ledger: { id: expect.stringMatching(/^pcl_[0-9a-f]{32}$/), leaf: expect.stringMatching(HEX64), verify: `verify://check/${b.ledger.id}` } });

    const checks = await checkRows();
    expect(checks.map((r) => r.ledger_id)).toEqual([a.ledger.id, b.ledger.id]);
    const [postRow, getRow] = checks.map(({ id: _id, ledger_id: _ledgerId, ...rest }) => rest);
    expect(getRow).toEqual(postRow);
    const paid = { payer_wallet: BUYER.toLowerCase(), tool: 'pre_trade_check', amount: '20000', settlement_state: 'SETTLED', settlement_ref: TX };
    expect(await payments()).toEqual([paid, paid]);

    // The equity came in the address this time. It is in no table and in no log line.
    for (const t of await tables()) expect(JSON.stringify((await db.query(`SELECT * FROM "${t}"`)).rows), t).not.toContain(String(EQUITY));
    expect(lines.join('\n')).not.toContain(String(EQUITY));
  });
});

describe("AC1.3 — a payer that can't be read", () => {
  it.each<[string, string | undefined]>([['missing', undefined], ['not an address', '0x1234']])('%s: served, and the row names nobody', async (_what, from) => {
    const res = await pay(CHECK, { from });
    expect(res.status).toBe(200);
    const { ledger } = (await res.json()) as Served;
    expect((await checkRows()).map((r) => [r.channel, r.caller_ref, r.ledger_id])).toEqual([['a2mcp', null, ledger.id]]);
  });
});

describe('AC1.4 — a refused call costs nothing and leaves a count at most', () => {
  const noVenueData = (): PreTradeCheckDeps => ({ ...preTradeWorld(NOW), venueUniverse: async () => ({ rows: [], failed: true }) });
  it.each<[number, string, Json, string | null, (() => PreTradeCheckDeps)?]>([
    [400, 'an input the schema does not know', { ...ASK, venue: 'OKX' }, '<other>'],
    [400, 'a venue the schema knows and the tool does not price', { ...ASK, exchanges: ['HL'] }, 'exchanges'],
    [404, 'a coin no venue lists', { ...ASK, coin: 'ZZZ' }, 'coin'],
    [503, 'no venue data', ASK, null, noVenueData],
  ])('%i, %s', async (status, _what, body, parameter, world) => {
    if (world) ctl.world = world;
    const res = await pay(CHECK, { body });
    expect(res.status).toBe(status);
    expect(okx.calls.filter((c) => c.startsWith('/settle'))).toEqual([]);
    expect([await count('pre_trade_checks'), await count('call_ledger'), await count('processed_x402_payments')]).toEqual([0, 0, 0]);
    expect(await refusals()).toEqual(parameter
      ? [{ reason: 'okx_input_refused', tool: 'pre_trade_check', parameter, value: '<none>', keyed: false, caller_key: '<none>', count: 1 }]
      : []);
  });
});

describe('AC1.5 — a settle that times out, and a status read that never answers', () => {
  it('the buyer gets the answer an ordinary timeout gives, within 15 seconds', async () => {
    const HANGS = `0x${'d1'.repeat(32)}`;
    const PENDING = `0x${'d2'.repeat(32)}`;
    okx.settle = (from) => ({ success: false, status: 'timeout', transaction: from === OTHER ? PENDING : HANGS, network: 'eip155:196' });
    okx.status = (tx) => (tx === HANGS ? new Promise<Json>(() => {}) : Promise.resolve({ success: true, status: 'pending', transaction: tx }));
    const buy = async (from: string) => {
      const res = await pay(CHECK, { from, signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (res === null) return 'no answer within 15 seconds';
      return { status: res.status, body: await res.json(), receipt: { ...decodePaymentResponseHeader(res.headers.get('payment-response')!), transaction: 'its own' } };
    };
    const [silent, ordinary] = await Promise.all([buy(BUYER), buy(OTHER)]);
    expect(ordinary).toMatchObject({ status: 402, receipt: { success: false, status: 'timeout' } });
    expect(silent).toEqual(ordinary);
  });
});

describe('AC1.6 — the log-parity leg', () => {
  it('ten calls served on /mcp, six of them logged, four okx.ai checks beside them: FAIL', async () => {
    pg.failCheckInserts = 4;
    for (let i = 0; i < 10; i += 1) {
      const license = { tier: 'free', key: `av_free_parity_${i}`, outcome: 'RESOLVED' } as LicenseInfo;
      const out = await callTool({ tool: 'pre_trade_check', channel: 'mcp', license, input: ASK as unknown as ValidatedToolInput });
      expect(out.ok).toBe(true);
      await settled();
    }
    for (let i = 0; i < 4; i += 1) expect((await pay(CHECK)).status).toBe(200);
    expect(await count('pre_trade_checks'), 'the plain count hides the four lost rows').toBe(10);
    const since = NOW - 3_600_000;
    const [served, logged] = [await countServedChecks(since), await countLoggedChecks(since)];
    expect([served, logged, judgeLogParity(served, logged)]).toEqual([10, 6, 'FAIL']);
  });
});

describe('the payer is the one OKX verified', () => {
  it('a payment OKX does not verify: 402, and the tool never runs', async () => {
    okx.verify = () => ({ isValid: false, invalidReason: 'invalid_signature' });
    expect((await pay(CHECK)).status).toBe(402);
    expect(okx.calls.filter((c) => c.startsWith('/settle'))).toEqual([]);
    expect([await count('pre_trade_checks'), await count('processed_x402_payments')]).toEqual([0, 0]);
    expect(await refusals()).toEqual([
      { reason: 'okx_verify_refused', tool: 'pre_trade_check', parameter: 'payment', value: 'invalid_signature', keyed: false, caller_key: '<none>', count: 1 },
    ]);
  });

  it('another wallet in the body is refused; in another header it changes nothing', async () => {
    for (const field of ['payerWallet', 'from', 'payment']) {
      expect((await pay(CHECK, { body: { ...ASK, [field]: OTHER } })).status, field).toBe(400);
    }
    const headers = {
      'x-payment': await paymentHeader(CHECK, OTHER), 'x-payer-wallet': OTHER, authorization: 'Bearer av_live_not_a_real_key',
    };
    expect((await pay(CHECK, { headers })).status).toBe(200);
    expect((await checkRows()).map((r) => r.caller_ref)).toEqual([refOf(BUYER)]);
  });
});

describe('the check row is written before the settle, as on Base', () => {
  it.each<[string, Json, number]>([
    ['a settle that fails', { success: false, errorReason: 'insufficient_funds', transaction: '' }, 402],
    ["OKX's free sampling call", { success: false, sampling: true, transaction: '' }, 200],
  ])('%s leaves its row, and no payments row', async (_what, answer, status) => {
    okx.settle = () => ({ network: 'eip155:196', ...answer });
    expect((await pay(CHECK)).status).toBe(status);
    expect((await checkRows()).map((r) => [r.channel, r.caller_ref])).toEqual([['a2mcp', refOf(BUYER)]]);
    expect(await payments()).toEqual([]);
  });
});

describe("the equity can't be worked out from a check row", () => {
  // Every rule in the table is on, so a rule added later whose figure reaches the row turns this red.
  const EVERY_RULE = Object.fromEntries(PRE_TRADE_RULES.map((r) => [r.id, r.param.type === 'boolean' ? true : r.param.maximum]));
  const NEEDS_EQUITY = PRE_TRADE_RULES.filter((r) => r.needs.includes('equity_usd')).map((r) => r.id);
  const told = (answers: Served[], id: string) => answers.map((a) => a.rules.find((r) => r.id === id)).map((r) => [r?.value, r?.result]);

  it.each([CHECK, '/x402/pre_trade_check'])('%s: two calls that differ in equity alone leave the same row', async (route) => {
    const served: Served[] = [];
    for (const equityUsd of [25_137, 31_911]) {
      const res = await pay(route, { body: { ...ASK, equityUsd, rules: { ...EVERY_RULE, maxLossAtStopPctEquity: 0.5 } } });
      expect(res.status).toBe(200);
      served.push((await res.json()) as Served);
    }
    // The buyer is still told both figures, and they follow the equity.
    expect(told(served, 'maxLossAtStopPctEquity')).toEqual([[0.8434, 'fail'], [0.6643, 'fail']]);
    expect(told(served, 'maxDailyMovePctEquity')).toEqual([[1.2213, 'pass'], [0.962, 'pass']]);

    const checks = await checkRows();
    expect(checks).toHaveLength(2);
    const [first, second] = checks.map(({ id: _id, ledger_id: _ledgerId, ...rest }) => rest);
    expect(first).toEqual(second);
    expect(first!.rules, 'each result is kept, and every other rule is logged as served')
      .toEqual(served[0]!.rules.map((r) => (NEEDS_EQUITY.includes(r.id) ? { ...r, value: null, detail: null } : r)));

    // Both leaves still follow from the row, and the verdict leaf is the one the buyer was handed.
    for (const [i, row] of checks.entries()) {
      const { id, leaf } = served[i]!.ledger;
      const [verdict, odds] = await rows(`SELECT leaf, salt FROM call_ledger WHERE ledger_id = '${id}' ORDER BY kind DESC`);
      const source = row as unknown as CheckRowLedgerSource;
      expect([verdict!.leaf, odds!.leaf]).toEqual([leaf, oddsLeaf(oddsRecordFromRow(source), odds!.salt as `0x${string}`)]);
      expect(verdictLeaf(verdictRecordFromRow(source))).toBe(leaf);
    }
  });
});

async function count(table: string): Promise<number> {
  await settled();
  if (!(await tables()).includes(table)) return 0;
  return Number((await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]!.n);
}
