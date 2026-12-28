/**
 * OPS-PAID-CHANNELS-REPORT-W1 CH1 — one record a day of every paid channel and every listing.
 *
 * REAL: the script, the reading, the judgement, and a SQLite payments table in a private temp file.
 * STUBBED: `fetch`, and nothing else. Behind it are two chains, Circle's books, our own 402s, and the three
 * sites that list us. Every fault is made in that world, never in the code under test.
 *
 * The tools come from the registry here too, so a new one needs no edit. What is worked out by hand, the
 * money table and the listed page, names its own.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { PaidChannelsRecord } from '../../src/lib/paid-channels.js';
import { okxA2mcpTools } from '../../src/lib/okx-a2mcp-config.js';
import { okxListing } from '../../src/lib/okx-listing.js';
import { BAZAAR_ROUTES } from '../../src/lib/x402-bazaar.js';
import { isPublicPaidTool } from '../../src/lib/x402-openapi.js';
import { OPERATOR_X402_WALLETS } from '../../src/lib/x402-operator-wallets.js';

vi.setConfig({ testTimeout: 20_000, hookTimeout: 30_000 });

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.now();

/** Synthetic on purpose: no real wallet belongs in this file. One of ours is taken from the operator list. */
const padded = (digits: number, fill: string) => (n: number) => `0x${n.toString(16).padStart(digits, fill)}`;
const wallet = padded(40, '0');
const nonce = padded(64, 'a');
const txHash = padded(64, 'f');
const OUTSIDE = wallet(0xa1);
const OUTSIDE_2 = wallet(0xa2);
const OURS = OPERATOR_X402_WALLETS[0]!;

const LISTED_PAGE = fs.readFileSync(path.join(__dirname, '../fixtures/okx-agent-listed.html'), 'utf8');

/** What is sold on `/x402`, and on okx.ai. */
const SOLD = Object.keys(BAZAAR_ROUTES).filter(isPublicPaidTool);
const OKX_TOOLS = okxA2mcpTools();
const each = <T>(tools: string[], value: (tool: string) => T): Record<string, T> => Object.fromEntries(tools.map((t) => [t, value(t)]));
const priceOf = (tool: string) => (tool === 'scan_funding_arb' ? 10_000 : 20_000);
const textOf = (tool: string) => `What ${tool} does.`;

// ───────────────────────────────────────── where the money is ─────────────────────────────────────────

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const AUTHORIZATION_USED = '0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5';
const word = (address: string) => `0x${address.slice(2).toLowerCase().padStart(64, '0')}`;
const hex = (n: number) => `0x${n.toString(16)}`;

interface Payment { rail: string; payer: string; nonce: string; amount: number; ref: string; paidAt: number }

/** A chain that remembers its last 40 days. Blocks an hour apart, then, for the last day, 86 seconds. */
class Chain {
  paid: Array<Payment & { block: number }> = [];

  constructor(readonly rail: string, readonly network: string, readonly coinName: string, readonly coin: string, readonly payTo: string) {}

  time(block: number): number {
    const ms = block <= 936 ? NOW - 40 * DAY + block * HOUR : NOW - DAY + ((block - 936) * DAY) / 1000;
    return Math.floor(ms / SECOND) * SECOND;
  }

  /** Paid in the first block after that time, which on this chain can be an hour later. */
  pay(ago: number, n: number, payer: string, amount: number): Payment {
    let block = 1;
    while (this.time(block) < NOW - ago) block++;
    const payment = { rail: this.rail, payer, nonce: nonce(n), amount, ref: txHash(n), paidAt: this.time(block) };
    this.paid.push({ ...payment, block });
    return payment;
  }

  answer(method: string, params: unknown[]): unknown {
    // Here a block's hash is its number, written out to 64 digits.
    const at = (tag: unknown) => (tag === 'latest' ? 1936 : Number((tag as { blockHash?: string }).blockHash ?? tag));
    if (method === 'eth_getBlockByNumber') {
      return { number: hex(at(params[0])), hash: word(hex(at(params[0]))), timestamp: hex(this.time(at(params[0])) / SECOND) };
    }
    if (method === 'eth_getTransactionCount') return '0x0';
    if (method === 'eth_call') return hex(this.paid.filter((p) => p.block <= at(params[1])).reduce((sum, p) => sum + p.amount, 0));
    return this.paid.filter((p) => p.block === at(params[0])).map((p) => ({
      transactionHash: p.ref,
      logs: [
        { address: this.coin, topics: [AUTHORIZATION_USED, word(p.payer), p.nonce], data: '0x' },
        { address: this.coin, topics: [TRANSFER, word(p.payer), word(this.payTo)], data: hex(p.amount) },
      ],
    }));
  }
}

class Gateway {
  readonly rail = 'op-gateway-usdc';
  readonly network = 'eip155:10';
  readonly coinName = 'GatewayWalletBatched';
  readonly coin = wallet(0xc0);
  readonly payTo = wallet(0xc1);
  paid: Array<Payment & { status: string }> = [];

  pay(ago: number, n: number, payer: string, amount: number, status = 'completed'): Payment {
    const payment = { rail: this.rail, payer, nonce: nonce(n), amount, ref: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, paidAt: NOW - ago };
    this.paid.push({ ...payment, status });
    return payment;
  }

  answer(pathname: string): Response {
    if (pathname === '/v1/x402/transfers') {
      return Response.json({
        transfers: this.paid.map((p) => ({
          id: p.ref, status: p.status, recipientNetwork: this.network, fromAddress: p.payer, amount: String(p.amount), nonce: p.nonce,
          createdAt: new Date(p.paidAt).toISOString(),
        })),
      });
    }
    const held = this.paid.filter((p) => p.status !== 'failed').reduce((sum, p) => sum + p.amount, 0);
    return Response.json({ token: 'USDC', balances: [{ balance: (held / 1e6).toFixed(6) }] });
  }
}

let base: Chain;
let xlayer: Chain;
let gateway: Gateway;

// ────────────────────────────────── our own 402s, and the three sites ─────────────────────────────────

const BAZAAR = '/platform/v2/x402';
const paidRoute = (tool: string) => `https://api.algovault.com/x402/${tool}`;
const okxRoute = (tool: string) => `https://api.algovault.com/a2mcp/${tool}`;
const accept = (c: { network: string; coinName: string; coin: string; payTo: string }, amount: number) =>
  ({ scheme: 'exact', network: c.network, asset: c.coin, amount: String(amount), payTo: c.payTo, extra: { name: c.coinName, version: '2' } });

interface Service { endpoint: string; name?: string; price?: string; description?: string }
/** A service as okx.ai shows it once OKX has our record of the tool. */
const onOkx = (tool: string): Service => {
  const { endpoint, serviceName, fee, serviceDescription } = okxListing(tool)!;
  return { endpoint, name: serviceName, price: fee, description: serviceDescription };
};
/** What the one item of its kind says, or the first of several. */
const anotherOnOkx = (what: string, tool: string) => `okx.ai shows another ${what} for ${tool}. First compare it with what OKX stores `
  + `(onchainos agent service-list --agent-id 3417 --page-size 10). Submit our record "${okxListing(tool)!.serviceName}" again only if that differs too.`;
type PaidChannelsRecordFacts = Omit<PaidChannelsRecord, 'verdict' | 'unread' | 'gaps' | 'actions'>;

/** A page as okx.ai writes it: its data is JSON inside a quoted string. */
const agentPage = (initialProps: object, words = '') =>
  `<html><body>${words}<script data-okfe-hydration-state>(function () {window.__INIT_STATE__.appContext = parseData(${
    JSON.stringify(JSON.stringify({ appContext: { initialProps } }))}, 'appState', 'appContext');})();</script></body></html>`;
const agentWith = (services: Service[], agentId = '3417', total = services.length) =>
  agentPage({ AgentDetailPage: { overview: { agentId }, services: { total, pageNo: 1, pageSize: 9, list: services } } });

/** What each site knows of us. A fresh world lists everything, rightly. */
let site: {
  coinbase: Map<string, { description?: string; amount: number }>; search: Set<string>; partial: boolean; refused: Set<string>;
  circle: Set<string>; circleOthers: string[];
  okx: { status: number; html: string }; services: Service[];
};
/** Answers in place of the world when it returns something. */
let fault: (url: URL) => Response | undefined;
let asked: Array<{ url: URL; agent: string }> = [];

async function world(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  asked.push({ url, agent: new Headers(init?.headers).get('user-agent') ?? '' });
  const broken = fault(url);
  if (broken) return broken;

  if (url.host === 'mainnet.base.org') return Response.json({ jsonrpc: '2.0', id: 1, result: base.answer(body.method, body.params) });
  if (url.host === 'rpc.xlayer.tech') return Response.json({ jsonrpc: '2.0', id: 1, result: xlayer.answer(body.method, body.params) });
  if (url.host === 'gateway-api.circle.com') return gateway.answer(url.pathname);

  if (url.host === 'api.algovault.com' && init?.method === 'POST') {
    const [, mount, tool] = url.pathname.split('/');
    const offer = mount === 'x402'
      ? { accepts: [accept(base, priceOf(tool!)), accept(gateway, priceOf(tool!))] } : { accepts: [accept(xlayer, priceOf(tool!))] };
    const challenge = { x402Version: 2, resource: { url: url.href, description: textOf(tool!) }, ...offer };
    return Response.json({}, { status: 402, headers: { 'payment-required': Buffer.from(JSON.stringify(challenge)).toString('base64') } });
  }

  if (url.host === 'api.cdp.coinbase.com') {
    const listed = (tools: Iterable<string>) => [...tools].map((tool) => {
      const { description, amount } = site.coinbase.get(tool) ?? { description: textOf(tool), amount: priceOf(tool) };
      return { resource: tool.includes('/') ? tool : paidRoute(tool), type: 'http', description, accepts: [accept(gateway, 1), accept(base, amount), accept(xlayer, 2)] };
    });
    if (url.pathname === `${BAZAAR}/validate`) {
      const refused = site.refused.has(String(body.resource).split('/').at(-1)!);
      return Response.json(body.method === 'POST' ? { valid: !refused, statusCode: 402 } : { errorType: 'invalid_request' });
    }
    if (url.searchParams.get('payTo') !== base.payTo) return Response.json({ resources: [], pagination: { total: 0 } });
    if (url.pathname === `${BAZAAR}/discovery/merchant`) {
      return Response.json({ payTo: base.payTo, resources: listed(site.coinbase.keys()), pagination: { limit: 100, offset: 0, total: site.coinbase.size } });
    }
    if (url.pathname === `${BAZAAR}/discovery/search`) return Response.json({ resources: listed(site.search), partialResults: site.partial });
  }

  if (url.host === 'api.circle.com' && url.pathname === '/v2/x402/discovery/resources') {
    const payTo = url.searchParams.get('payTo');
    const routes = payTo === null ? site.circleOthers : payTo === gateway.payTo ? [...site.circle].map(paidRoute) : [];
    return Response.json({ x402Version: 2, items: routes.map((resource) => ({ resource, type: 'http' })), pagination: { total: routes.length } });
  }

  if (url.href === 'https://www.okx.ai/agents/3417') {
    return new Response(site.okx.html || agentWith(site.services), { status: site.okx.status, headers: { 'content-type': 'text/html' } });
  }
  throw new Error(`nothing in this world answers ${url.href}`);
}

// ──────────────────────────────────────── the table and the runs ──────────────────────────────────────

const FAST = { perSecond: 1e6, attempts: 2, backoffMs: 1, timeoutMs: 5000 };
let dir = '';
let script: typeof import('../../src/scripts/paid-channels-report.js');
let lib: typeof import('../../src/lib/paid-channels.js');
let db: typeof import('../../src/lib/performance-db.js');
let lines: string[] = [];

const COLUMNS = ['nonce', 'payer_wallet', 'tool', 'amount', 'settlement_state', 'rail', 'settlement_ref', 'created_at'] as const;
type Row = Record<(typeof COLUMNS)[number], string | null>;
const rowFor = (p: Payment, tool: string, change: Partial<Row> = {}): Row => ({
  nonce: p.nonce, payer_wallet: p.payer, tool, amount: String(p.amount), settlement_state: p.payer === OURS ? 'OPERATOR' : 'SETTLED',
  rail: p.rail, settlement_ref: p.ref, created_at: new Date(p.paidAt).toISOString().slice(0, 19).replace('T', ' '), ...change,
});
async function seed(...rows: Row[]): Promise<void> {
  for (const r of rows) {
    await db.dbQuery(`INSERT INTO processed_x402_payments (${COLUMNS.join(', ')}) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING nonce`, COLUMNS.map((c) => r[c]));
  }
}
const table = () => db.dbQuery<Row>(`SELECT ${COLUMNS.join(', ')} FROM processed_x402_payments ORDER BY nonce`);

async function run(...argv: string[]) {
  lines = [];
  const code = await script.main(argv, FAST);
  const said = lines.find((l) => l.startsWith('PAID_CHANNELS_RECORD='));
  return { code, last: lines.at(-1), text: lines.join('\n'), record: said ? JSON.parse(said.slice('PAID_CHANNELS_RECORD='.length)) as PaidChannelsRecord : undefined };
}
/** A run that has these records behind it, oldest first. */
async function runAfter(history: PaidChannelsRecord[], ...argv: string[]) {
  const file = path.join(dir, 'history.jsonl');
  fs.writeFileSync(file, history.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return (await run('--history', file, ...argv)).record!;
}
const keys = (record: PaidChannelsRecord) => record.actions.map((a) => a.key);

const PASS = { code: 0, last: 'PAID_CHANNELS_REPORT_VERDICT=PASS' };
const FAIL = { code: 1, last: 'PAID_CHANNELS_REPORT_VERDICT=FAIL' };
const INDETERMINATE = { code: 3, last: 'PAID_CHANNELS_REPORT_VERDICT=INDETERMINATE' };

/** One settled payment on each rail, each with its row. */
let paid: { base: Payment; gateway: Payment; xlayer: Payment };
/** The record of a day on which all is well, and one like it from `days` ago, changed as told. */
let good: PaidChannelsRecord;
const earlier = (days: number, change: (r: PaidChannelsRecord) => void = () => {}): PaidChannelsRecord => {
  const record = structuredClone(good);
  record.at = new Date(NOW - days * DAY).toISOString();
  change(record);
  return record;
};

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cqs-paid-channels-'));
  for (const name of ['DATABASE_URL', 'X402_WALLET_ADDRESS', 'CIRCLE_GATEWAY_ENABLED', 'OKX_AI_ENABLED', 'BASE_RPC_URL', 'XLAYER_RPC']) vi.stubEnv(name, '');
  vi.stubEnv('PERFORMANCE_DB_PATH', path.join(dir, 'table.db'));
  script = await import('../../src/scripts/paid-channels-report.js');
  lib = await import('../../src/lib/paid-channels.js');
  db = await import('../../src/lib/performance-db.js');
  (await import('../../src/lib/x402-idempotency-store.js')).ensureProcessedX402PaymentsSchema();
});

beforeEach(async () => {
  await db.dbQuery('DELETE FROM processed_x402_payments RETURNING nonce');
  base = new Chain('base-usdc', 'eip155:8453', 'USD Coin', wallet(0xb0), wallet(0xb1));
  xlayer = new Chain('xlayer-usdt0', 'eip155:196', 'USD₮0', wallet(0xd0), wallet(0xd1));
  gateway = new Gateway();
  site = {
    coinbase: new Map(SOLD.map((tool) => [tool, { description: textOf(tool), amount: priceOf(tool) }])),
    search: new Set(SOLD), partial: false, refused: new Set(),
    circle: new Set(SOLD), circleOthers: ['https://example.com/a-service'],
    okx: { status: 200, html: '' },
    services: OKX_TOOLS.map(onOkx),
  };
  fault = () => undefined;
  asked = [];
  vi.stubGlobal('fetch', world);
  vi.spyOn(console, 'log').mockImplementation((...a) => { lines.push(a.join(' ')); });
  vi.spyOn(console, 'error').mockImplementation((...a) => { lines.push(a.join(' ')); });
  paid = {
    base: base.pay(5 * DAY + 2 * HOUR, 1, OUTSIDE, 20_000),
    gateway: gateway.pay(4 * DAY, 2, OURS, 20_000),
    xlayer: xlayer.pay(3 * DAY, 3, OUTSIDE, 10_000),
  };
  await seed(rowFor(paid.base, 'get_trade_signal'), rowFor(paid.gateway, 'pre_trade_check'), rowFor(paid.xlayer, 'scan_funding_arb'));
  good ??= (await run()).record!;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db.closeDbAsync();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('the record', () => {
  it('holds every part of a day on which all is well, in the order and shape its readers rely on', async () => {
    const r = await run('--execute');
    expect(r).toMatchObject(PASS);
    expect(Date.now() - Date.parse(r.record!.at)).toBeLessThan(MINUTE);
    expect(r.record).toEqual({
      v: 1, at: r.record!.at, verdict: 'PASS', unread: [],
      paid: {
        'base-usdc': { get_trade_call: { d7: [0, 0, 1, 0.02], d30: [0, 0, 1, 0.02], all: [0, 0, 1, 0.02] } },
        'op-gateway-usdc': { pre_trade_check: { d7: [1, 0.02, 0, 0], d30: [1, 0.02, 0, 0], all: [1, 0.02, 0, 0] } },
        'xlayer-usdt0': { scan_funding_arb: { d7: [0, 0, 1, 0.01], d30: [0, 0, 1, 0.01], all: [0, 0, 1, 0.01] } },
      },
      ledger: { corrected: 0, added: {}, left: [] },
      coinbase: each(SOLD, (tool) => (
        { listed: true, in_search: true, text: 'same', price_ok: true, paid_days_ago: tool === 'get_trade_signal' ? 5 : null, checker: 'valid' })),
      circle: each(SOLD, () => ({ listed: true })),
      okx_state: 'listed',
      okx: each(OKX_TOOLS, () => ({ listed: true, differs: [] })),
      gaps: [], actions: [],
    });
  });

  it('tells no other company who is asking', async () => {
    await run();
    expect(new Set(asked.map((a) => a.agent))).toEqual(new Set(['link-check/1']));
    expect(new Set(asked.map((a) => a.url.host))).toEqual(new Set([
      'api.algovault.com', 'mainnet.base.org', 'rpc.xlayer.tech', 'gateway-api.circle.com', 'api.cdp.coinbase.com', 'api.circle.com', 'www.okx.ai',
    ]));
  });

  it('answers INDETERMINATE, never FAIL, when it cannot start', async () => {
    const r = await run('--no-such-flag');
    expect(r).toMatchObject(INDETERMINATE);
    expect(r.record).toBeUndefined();
  });
});

describe('AC1.1 — counts and sums against a table worked out by hand', () => {
  it('splits 3 rails by tool, by window, and by who paid', async () => {
    await db.dbQuery('DELETE FROM processed_x402_payments RETURNING nonce');
    [base.paid, gateway.paid, xlayer.paid] = [[], [], []];
    const rows: Array<[Payment, string]> = [
      // Base: get_trade_call paid 6 times, scan_funding_arb twice.
      [base.pay(35 * DAY, 1, OURS, 20_000), 'get_trade_signal'],
      [base.pay(33 * DAY, 2, OUTSIDE, 20_000), 'get_trade_signal'],
      [base.pay(20 * DAY, 3, OURS, 10_000), 'scan_funding_arb'],
      [base.pay(15 * DAY, 4, OUTSIDE, 20_000), 'get_trade_signal'],
      [base.pay(6 * DAY, 5, OURS, 20_000), 'get_trade_signal'],
      [base.pay(2 * DAY, 6, OUTSIDE_2, 20_000), 'get_trade_signal'],
      [base.pay(DAY, 7, OUTSIDE, 10_000), 'scan_funding_arb'],
      [base.pay(6 * HOUR, 8, OUTSIDE, 20_000), 'get_trade_signal'],
      // Circle: one tool. The fourth never went through.
      [gateway.pay(36 * DAY, 11, OUTSIDE, 20_000), 'pre_trade_check'],
      [gateway.pay(10 * DAY, 12, OURS, 20_000), 'pre_trade_check'],
      [gateway.pay(3 * DAY, 13, OUTSIDE_2, 20_000), 'pre_trade_check'],
      // okx.ai: one tool under its two names, one payment no route is known for, and both edges of each window.
      [xlayer.pay(30 * DAY + 2 * HOUR, 21, OURS, 20_000), 'get_trade_signal'],
      [xlayer.pay(29 * DAY + 22 * HOUR, 22, OUTSIDE, 20_000), 'get_trade_call'],
      [xlayer.pay(7 * DAY + 2 * HOUR, 23, OUTSIDE_2, 20_000), 'get_market_regime'],
      [xlayer.pay(6 * DAY + 22 * HOUR, 24, OUTSIDE_2, 20_000), 'get_market_regime'],
      [xlayer.pay(4 * DAY, 25, OUTSIDE, 10_000), 'unattributed'],
    ];
    gateway.pay(3 * DAY, 14, OUTSIDE, 20_000, 'failed');
    await seed(...rows.map(([p, tool]) => rowFor(p, tool)));
    xlayer.pay(5 * MINUTE, 26, OUTSIDE, 20_000); // too young to judge: no count, and no missing row

    const r = await run();
    expect(r).toMatchObject(PASS);
    //                            ours        outside
    expect(r.record!.paid).toEqual({
      'base-usdc': {
        get_trade_call: { d7: [1, 0.02, 2, 0.04], d30: [1, 0.02, 3, 0.06], all: [2, 0.04, 4, 0.08] },
        scan_funding_arb: { d7: [0, 0, 1, 0.01], d30: [1, 0.01, 1, 0.01], all: [1, 0.01, 1, 0.01] },
      },
      'op-gateway-usdc': {
        pre_trade_check: { d7: [0, 0, 1, 0.02], d30: [1, 0.02, 1, 0.02], all: [1, 0.02, 2, 0.04] },
      },
      'xlayer-usdt0': {
        get_trade_call: { d7: [0, 0, 0, 0], d30: [0, 0, 1, 0.02], all: [1, 0.02, 1, 0.02] },
        get_market_regime: { d7: [0, 0, 1, 0.02], d30: [0, 0, 2, 0.04], all: [0, 0, 2, 0.04] },
        unattributed: { d7: [0, 0, 1, 0.01], d30: [0, 0, 1, 0.01], all: [0, 0, 1, 0.01] },
      },
    });
  });
});

describe('AC1.2 — what it writes', () => {
  /** `n` payments on X Layer that our server never wrote down. */
  const unwritten = (n: number) => { for (let i = 0; i < n; i++) xlayer.pay(2 * DAY + i * HOUR, 100 + i, OUTSIDE, 10_000); };

  it('corrects a pending row whose payment settled, and leaves its tool alone', async () => {
    const late = xlayer.pay(DAY, 9, OUTSIDE, 20_000);
    await seed(rowFor(late, 'get_market_regime', { settlement_state: 'CLAIMED_PENDING', settlement_ref: null }));
    const r = await run('--execute');
    expect(r).toMatchObject(PASS);
    expect(r.record!.ledger).toEqual({ corrected: 1, added: {}, left: [] });
    expect((await table()).find((row) => row.nonce === late.nonce)).toEqual(rowFor(late, 'get_market_regime'));
  });

  it('adds a payment without a row, as `unattributed`', async () => {
    unwritten(2);
    const r = await run('--execute');
    expect(r).toMatchObject(PASS);
    expect(r.record!.ledger).toEqual({ corrected: 0, added: { 'xlayer-usdt0': 2 }, left: [] });
    expect((await table()).filter((row) => row.tool === 'unattributed')).toHaveLength(2);
    expect(r.record!.paid['xlayer-usdt0']!.unattributed!.all).toEqual([0, 0, 2, 0.02]);
  });

  it('leaves a paid row no channel knows for a person, and says FAIL', async () => {
    const nobody = rowFor({ ...paid.base, nonce: nonce(0xdead) }, 'get_trade_signal');
    await seed(nobody);
    const before = await table();
    const r = await run('--execute');
    expect(r).toMatchObject(FAIL);
    expect(r.record!.ledger).toEqual({ corrected: 0, added: {}, left: [{ rail: 'base-usdc', names: ['EXTRA'] }] });
    expect(await table()).toEqual(before);
  });

  it('writes nothing without `--execute`', async () => {
    unwritten(1);
    const late = base.pay(DAY, 9, OUTSIDE, 20_000);
    await seed(rowFor(late, 'get_trade_signal', { settlement_state: 'CLAIMED_PENDING', settlement_ref: null }));
    const before = await table();
    const r = await run();
    expect(r).toMatchObject(FAIL);
    expect(r.record!.ledger).toEqual({
      corrected: 0, added: {}, left: [{ rail: 'base-usdc', names: ['WRONG_STATE', 'WRONG_REF'] }, { rail: 'xlayer-usdt0', names: ['MISSING'] }],
    });
    expect(await table()).toEqual(before);
  });

  it('writes 20 rows in a run, and none when there are 21', async () => {
    unwritten(21);
    const before = await table();
    const held = await run('--execute');
    expect(held).toMatchObject(FAIL);
    expect(held.record!.ledger).toEqual({ corrected: 0, added: {}, left: [{ rail: 'xlayer-usdt0', names: ['MISSING'] }] });
    expect(held.record!.gaps).toContain('21 rows to write is more than the 20 a run may write, so it wrote none.');
    expect(await table()).toEqual(before);

    xlayer.paid.pop();
    const r = await run('--execute');
    expect(r).toMatchObject(PASS);
    expect(r.record!.ledger.added).toEqual({ 'xlayer-usdt0': 20 });
  });

  it('counts the rows it may write, not the ones it leaves for a person', async () => {
    unwritten(20);
    await seed(rowFor({ ...paid.base, nonce: nonce(0xdead) }, 'get_trade_signal'));
    const r = await run('--execute');
    expect(r).toMatchObject(FAIL);
    expect(r.record!.ledger).toEqual({ corrected: 0, added: { 'xlayer-usdt0': 20 }, left: [{ rail: 'base-usdc', names: ['EXTRA'] }] });
  });

  it('logs each write with the old values, wallet shortened, and writes nothing the next time', async () => {
    const late = xlayer.pay(DAY, 9, OUTSIDE, 20_000);
    await seed(rowFor(late, 'get_market_regime', { settlement_state: 'CLAIMED_PENDING', settlement_ref: null, amount: '19999' }));
    unwritten(1);
    const r = await run('--execute');
    const log = lines.filter((l) => l.includes('written'));
    expect(log).toHaveLength(2);
    expect(log[0]).toContain(late.nonce);
    expect(log[0]).toMatch(/was xlayer-usdt0 CLAIMED_PENDING 19999, payer 0x0000…00a1, ref none, get_market_regime.*now xlayer-usdt0 SETTLED 20000, payer 0x0000…00a1, ref 0xf+9/);
    expect(log[1]).toContain(nonce(100));
    expect(log[1]).toMatch(/was no row.*now xlayer-usdt0 SETTLED 10000, payer 0x0000…00a1, ref 0xf+64/);
    expect(r.text).not.toMatch(/0x[0-9a-f]{40}(?![0-9a-f])/i);

    const again = await run('--execute');
    expect(again).toMatchObject(PASS);
    expect(again.record!.ledger).toEqual({ corrected: 0, added: {}, left: [] });
    expect(again.text).not.toContain('written');
  });

  it('counts and calls written only what was: a row the table refuses stays a difference', async () => {
    unwritten(2);
    db.dbExec(`CREATE TRIGGER no_insert BEFORE INSERT ON processed_x402_payments WHEN NEW.nonce = '${nonce(100)}' BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    try {
      const r = await run('--execute');
      expect(r).toMatchObject(FAIL);
      expect(r.record!.ledger).toEqual({ corrected: 0, added: { 'xlayer-usdt0': 1 }, left: [{ rail: 'xlayer-usdt0', names: ['MISSING'] }] });
      expect(lines.filter((l) => l.includes(nonce(100)))).toEqual([expect.stringContaining('] not written, refused: nonce')]);
      expect(lines.filter((l) => l.includes(nonce(101)))).toEqual([expect.stringContaining('] written: nonce')]);
    } finally {
      db.dbExec('DROP TRIGGER no_insert');
    }
  });
});

describe('AC1.3 — the okx.ai page', () => {
  it('reads a listed page and its services, raw control characters and all', async () => {
    const inPage = ['get_trade_call', 'get_market_regime', 'scan_funding_arb', 'scan_trade_calls'];
    site.okx.html = LISTED_PAGE;
    const { record } = await run();
    expect(record!.okx_state).toBe('listed');
    // The page's names and texts are made up; its prices are ours.
    expect(record!.okx).toEqual(each(OKX_TOOLS, (tool) => (
      inPage.includes(tool) ? { listed: true, differs: ['name'] } : { listed: false, differs: null })));
    // The page keeps the characters JSON forbids, at both levels, or this proves nothing.
    expect(LISTED_PAGE).toMatch(/one coin\.\n/);
    expect(LISTED_PAGE).toMatch(/coins at once\.\\t/);
  });

  it('knows our own name and price, however the page breaks a line or writes a number', async () => {
    for (const service of site.services) {
      service.name = `${service.name} `;
      service.price = Number(service.price).toFixed(6);
      service.description = service.description!.replaceAll('. ', '.\n\n\t');
    }
    const [escaped, raw] = [String.raw`\\n`, '\n'];
    const page = agentWith(site.services);
    expect(page.split(escaped).length).toBeGreaterThan(2 * OKX_TOOLS.length);
    for (const html of [page, page.replaceAll(escaped, raw)]) {
      site.okx.html = html;
      expect((await run()).record).toMatchObject({ okx: good.okx, gaps: [], actions: [] });
    }
  });

  const nothing = each(OKX_TOOLS, () => ({ listed: false, differs: null }));
  it.each([
    ['a 404', 'absent', { status: 404, html: agentPage({}) }],
    ['a page that carries the site’s own 404', 'absent', { status: 200, html: agentPage({ AgentDetailPageErrorCode: 404 }) }],
    ['a page that carries its code for a review', 'review', { status: 200, html: agentPage({ AgentDetailPageErrorCode: 804 }) }],
    ['a page that says so in words', 'review', { status: 200, html: agentPage({}, '<p>This ASP is under review</p>') }],
  ])('reads %s as %s', async (_what, state, page) => {
    site.okx = page;
    const r = await run();
    expect(r).toMatchObject(PASS);
    expect(r.record!.okx_state).toBe(state);
    expect(r.record!.okx).toEqual(nothing);
  });

  it.each([
    ['no data at all', '<html>ok</html>'],
    ['data without the agent', agentPage({})],
    ['the record of another agent', agentWith([], '34170')],
    ['data that is no JSON', LISTED_PAGE.replace('{\\"appContext', '{appContext')],
  ])('does not guess from a 200 with %s', async (_what, html) => {
    site.okx.html = html;
    const r = await run();
    expect(r).toMatchObject(INDETERMINATE);
    expect(r.record).toMatchObject({ unread: ['okx'], okx_state: null, okx: null });
  });

  it('does not call a service gone that a cut list may still hold', async () => {
    site.okx.html = agentWith(site.services.slice(1), '3417', site.services.length);
    expect((await run()).record).toMatchObject({ unread: ['okx'], okx_state: null, okx: null });
  });
});

describe('what the sites say of a listing', () => {
  it('Coinbase: unlisted, out of search, an old text, no text, another price, refused', async () => {
    const [a, b, c, d, e, f] = SOLD as [string, string, string, string, string, string];
    site.coinbase.delete(a);
    site.coinbase.set(`https://example.com/x402/${a}`, { description: textOf(a), amount: priceOf(a) }); // not our host
    site.search.delete(a);
    site.search.delete(b);
    site.coinbase.set(c, { description: 'What it did last year.', amount: priceOf(c) });
    site.coinbase.set(d, { amount: priceOf(d) });
    site.coinbase.set(e, { description: textOf(e), amount: priceOf(e) + 1 });
    site.refused.add(f);
    const r = await run();
    expect(r).toMatchObject(PASS); // a listing gap is never a FAIL
    expect(r.record!.coinbase).toEqual({
      ...good.coinbase,
      [a]: { ...good.coinbase![a], listed: false, in_search: false, text: 'none', price_ok: null },
      [b]: { ...good.coinbase![b], in_search: false },
      [c]: { ...good.coinbase![c], text: 'stale' },
      [d]: { ...good.coinbase![d], text: 'none' },
      [e]: { ...good.coinbase![e], price_ok: false },
      [f]: { ...good.coinbase![f], checker: 'refused' },
    });
    expect(r.record!.gaps).toHaveLength(6);
    for (const [i, tool] of [a, b, c, d, e, f].entries()) expect(r.record!.gaps[i]).toContain(tool);
    expect(r.record!.actions).toEqual([]);
  });

  it('shows a listing that only ages, and pages nobody for it', async () => {
    base.pay(24 * DAY + 2 * HOUR, 8, OURS, 10_000);
    await seed(rowFor({ ...paid.base, payer: OURS, nonce: nonce(8), amount: 10_000, ref: txHash(8), paidAt: base.paid.at(-1)!.paidAt }, 'scan_funding_arb'));
    const { record } = await run();
    expect(record!.coinbase!.scan_funding_arb!.paid_days_ago).toBe(24);
    expect(record!.gaps).toEqual(['Coinbase search drops a tool after 30 days without a payment. Soon: scan_funding_arb (last paid 24 days ago).']);
    expect(record!.actions).toEqual([]);
  });

  it('Circle: a list without us is believed only while it lists others', async () => {
    site.circle.clear();
    const r = await run();
    expect(r).toMatchObject(PASS);
    expect(r.record!.circle).toEqual(each(SOLD, () => ({ listed: false })));
    expect(r.record!.gaps).toEqual([`Circle does not list ${SOLD.join(', ')}.`]);

    site.circleOthers = [];
    expect((await run()).record).toMatchObject({ verdict: 'INDETERMINATE', unread: ['circle'], circle: null });
  });

  it('okx.ai: tells our descriptions in its own words, and that is no difference', async () => {
    for (const service of site.services) service.description = `In other words, ${service.description!.slice(0, 60)}`;
    const r = await run();
    expect(r).toMatchObject(PASS);
    expect(r.record).toMatchObject({ okx: each(OKX_TOOLS, () => ({ listed: true, differs: [] })), gaps: [], actions: [] });
  });

  it('okx.ai: another name, another price, or neither of ours', async () => {
    const [a, b, c] = OKX_TOOLS as [string, string, string];
    site.services[0]!.name = `The ${site.services[0]!.name}`;
    site.services[1]!.price = '0.5';
    site.services[2] = { endpoint: okxRoute(c) };
    const r = await run();
    expect(r).toMatchObject(PASS); // a listing gap is never a FAIL
    expect(r.record!.okx).toEqual({
      ...good.okx,
      [a]: { listed: true, differs: ['name'] },
      [b]: { listed: true, differs: ['price'] },
      [c]: { listed: true, differs: ['name', 'price'] },
    });
    expect(r.record!.gaps).toEqual([`okx.ai differs from our record of ${a} (name), ${b} (price), ${c} (name, price).`]);
    // Of several only the first says how, as with every other kind.
    expect(r.record!.actions).toEqual([
      { key: `text:okx:${a}`, say: anotherOnOkx('name', a) },
      { key: `text:okx:${b}`, say: `okx.ai shows another price for ${b}. Do the same for "${okxListing(b)!.serviceName}".` },
      { key: `text:okx:${c}`, say: `okx.ai shows another name and price for ${c}. Do the same for "${okxListing(c)!.serviceName}".` },
    ]);
  });

  const instead = (pathname: string, body: object) => { fault = (url) => (url.pathname === `${BAZAAR}/${pathname}` ? Response.json(body) : undefined); };
  it.each([
    ['a list cut short', () => instead('discovery/merchant', { resources: [], pagination: { total: 150 } })],
    ['a search cut short', () => { site.search.clear(); site.partial = true; }],
    ['no list at all', () => instead('discovery/merchant', { pagination: { total: 0 } })],
    ['a check that says neither valid nor refused', () => instead('validate', { errorType: 'invalid_request' })],
  ])('Coinbase: %s is no answer', async (_what, spoil) => {
    spoil();
    expect((await run()).record).toMatchObject({ verdict: 'INDETERMINATE', unread: ['coinbase'], coinbase: null });
  });
});

describe('AC1.4 — each page key, where it fires and where it does not', () => {
  const TOOL = 'get_market_regime';

  /** Four ways to be gone, each as the world shows it and as an earlier record does. */
  const ways = [
    ['lost:coinbase', () => { site.coinbase.delete(TOOL); }, (r: PaidChannelsRecord) => { r.coinbase![TOOL]!.listed = false; }],
    ['lost:circle', () => { site.circle.delete(TOOL); }, (r: PaidChannelsRecord) => { r.circle![TOOL]!.listed = false; }],
    ['lost:okx', () => { site.services = site.services.filter((s) => s.endpoint !== okxRoute(TOOL)); }, (r: PaidChannelsRecord) => { r.okx![TOOL]!.listed = false; }],
    ['refused:coinbase', () => { site.refused.add(TOOL); }, (r: PaidChannelsRecord) => { r.coinbase![TOOL]!.checker = 'refused'; }],
  ] as const;

  it.each(ways)('%s: fires on the second reading in a row, and stays up until it is back', async (kind, goes, wasGone) => {
    const key = `${kind}:${TOOL}`;
    goes();
    expect(keys(await runAfter([earlier(1)]))).toEqual([]); // the first reading
    const second = await runAfter([earlier(2), earlier(1, wasGone)]);
    expect(keys(second)).toEqual([key]);
    expect(second.verdict).toBe('PASS');
    // The good day has left the history by now; the page is still up.
    expect(keys(await runAfter([earlier(2, wasGone), { ...earlier(1, wasGone), actions: second.actions }]))).toEqual([key]);
  });

  it.each(ways)('%s: is no news when it never was there, and ends when it is back', async (kind, goes, wasGone) => {
    const up = [{ key: `${kind}:${TOOL}`, say: '…' }];
    expect(keys(await runAfter([earlier(3), earlier(2, wasGone), { ...earlier(1, wasGone), actions: up }]))).toEqual([]);
    goes();
    expect(keys(await runAfter([earlier(2, wasGone), earlier(1, wasGone)]))).toEqual([]);
  });

  it.each(ways)('%s: a day without an answer is no reading, neither gone nor back', async (kind, goes, wasGone) => {
    const silent = (r: PaidChannelsRecord) => { [r.coinbase, r.circle, r.okx_state, r.okx] = [null, null, null, null]; };
    goes();
    expect(keys(await runAfter([earlier(2), earlier(1, silent)]))).toEqual([]);
    expect(keys(await runAfter([earlier(3), earlier(2, wasGone), earlier(1, silent)]))).toEqual([`${kind}:${TOOL}`]);
  });

  it('lost:okx: not while okx.ai reviews us, and not for a day before the review', async () => {
    const absent = (r: PaidChannelsRecord) => { r.okx_state = 'absent'; for (const tool of Object.values(r.okx!)) tool.listed = false; };
    const reviewed = (r: PaidChannelsRecord) => { absent(r); r.okx_state = 'review'; };
    site.okx = { status: 200, html: agentPage({ AgentDetailPageErrorCode: 804 }) };
    expect(keys(await runAfter([earlier(3), earlier(2, absent), earlier(1, absent)]))).toEqual([]);
    site.okx = { status: 404, html: agentPage({}) };
    expect(keys(await runAfter([earlier(3), earlier(2, absent), earlier(1, reviewed)]))).toEqual([]);
    expect(keys(await runAfter([earlier(3), earlier(2, reviewed), earlier(1, absent)]))).toEqual(OKX_TOOLS.map((tool) => `lost:okx:${tool}`));
  });

  it.each([
    ['name', { name: 'Another Service' }], ['price', { price: '0.5' }], ['name and price', { name: 'Another Service', price: '0.5' }],
  ])('text:okx: while okx.ai shows another %s, and it says what to compare before our record is submitted again', async (what, change) => {
    const service = site.services.find((s) => s.endpoint === okxRoute(TOOL))!;
    Object.assign(service, change);
    const record = await runAfter([]);
    expect(record.actions).toEqual([{ key: `text:okx:${TOOL}`, say: anotherOnOkx(what, TOOL) }]);
    Object.assign(service, onOkx(TOOL));
    expect(keys(await runAfter([{ ...earlier(1), actions: record.actions }]))).toEqual([]);
  });

  it('okx.ai: a record from before our records were compared is a reading like any other', async () => {
    const before = (listing: object) => (r: PaidChannelsRecord) => { Object.assign(r, { okx: each(OKX_TOOLS, () => listing) }); };
    const listed = before({ listed: true, price_ok: false, missing: ['coin'] });
    const absent = before({ listed: false, price_ok: null, missing: null });
    const reworded = before({ listed: true, differs: ['name', 'price', 'text'] }); // while the text was compared too
    // What was wrong on that day is no news of today.
    for (const day of [listed, reworded]) expect(await runAfter([earlier(2, day), earlier(1, day)])).toMatchObject({ gaps: [], actions: [] });
    site.services = [];
    const lost = OKX_TOOLS.map((tool) => `lost:okx:${tool}`);
    expect(keys(await runAfter([earlier(1, listed)]))).toEqual([]);
    expect(keys(await runAfter([earlier(2, absent), earlier(1, absent)]))).toEqual([]);
    const second = await runAfter([earlier(2, listed), earlier(1, absent)]);
    expect(keys(second)).toEqual(lost);
    expect(keys(await runAfter([{ ...earlier(1, absent), actions: second.actions }]))).toEqual(lost);
  });

  it('ledger: while a difference is left, by rail', async () => {
    await seed(rowFor({ ...paid.gateway, nonce: nonce(0xdead) }, 'pre_trade_check'));
    expect(keys(await runAfter([], '--execute'))).toEqual(['ledger:op-gateway-usdc']);
    await db.dbQuery('DELETE FROM processed_x402_payments WHERE nonce = ? RETURNING nonce', [nonce(0xdead)]);
    expect(keys(await runAfter([earlier(1, (r) => { r.actions = [{ key: 'ledger:op-gateway-usdc', say: '…' }]; })], '--execute'))).toEqual([]);
  });

  it('unrecorded: for seven days after it added a payment, and not for a row it only corrected', async () => {
    const added = (r: PaidChannelsRecord) => { r.ledger.added = { 'xlayer-usdt0': 1 }; };
    expect(keys(await runAfter([earlier(7 - 1 / 24, added), earlier(1)]))).toEqual(['unrecorded:xlayer-usdt0']);
    expect(keys(await runAfter([earlier(7 + 1 / 24, added), earlier(1)]))).toEqual([]);

    const late = base.pay(DAY, 9, OUTSIDE, 20_000);
    await seed(rowFor(late, 'get_trade_signal', { settlement_state: 'CLAIMED_PENDING' }));
    expect(keys(await runAfter([], '--execute'))).toEqual([]);
    base.pay(2 * DAY, 10, OUTSIDE, 20_000);
    expect(keys(await runAfter([], '--execute'))).toEqual(['unrecorded:base-usdc']);
  });

  it('incomplete: is the wrapper’s to raise, so it is neither raised nor kept here', async () => {
    fault = (url) => (url.host === 'api.circle.com' ? new Response('', { status: 503 }) : undefined);
    const silent = (r: PaidChannelsRecord) => { r.verdict = 'INDETERMINATE'; r.unread = ['circle']; r.circle = null; r.actions = [{ key: 'incomplete', say: '…' }]; };
    const record = await runAfter([earlier(3, silent), earlier(2, silent), earlier(1, silent)]);
    expect(record.verdict).toBe('INDETERMINATE');
    expect(keys(record)).toEqual([]);
  });

  it('no key holds a figure, and the first page of each kind says what happened and what to do', async () => {
    const { actions } = await everyKey();
    for (const [i, { key, say }] of actions.entries()) {
      expect(key).toMatch(/^(lost|refused|text|ledger|unrecorded):[a-z0-9_:-]+$/);
      const [what, name] = [key.slice(0, key.lastIndexOf(':')), key.slice(key.lastIndexOf(':') + 1)];
      expect(say).toContain(name);
      if (say === `The same for ${name}.`) expect(actions[i - 1]!.key).toMatch(new RegExp(`^${what}:`));
      else expect(say.split('. ').length, say).toBeGreaterThanOrEqual(2);
    }
  });
});

/** A day on which every key is up that can be up at once. */
async function everyKey(): Promise<PaidChannelsRecord> {
  site.coinbase.clear();
  site.search.clear();
  site.circle.clear();
  site.refused = new Set(SOLD);
  site.services = OKX_TOOLS.slice(1).map((tool) => ({ endpoint: okxRoute(tool) }));
  for (const channel of [base, gateway, xlayer]) {
    for (const [i, tool] of [...new Set([...SOLD, ...OKX_TOOLS])].entries()) {
      for (const [n, payer] of [[1, OURS], [2, OUTSIDE]] as const) {
        const payment = channel.pay(n * DAY + i * HOUR, 1000 * n + i + channel.network.length * 100, payer, 123_456);
        await seed(rowFor(payment, tool));
      }
    }
    await seed(rowFor({ ...paid.base, rail: channel.rail, nonce: nonce(0xdead00 + channel.network.length) }, 'get_trade_signal'));
  }
  const gone = (r: PaidChannelsRecord) => {
    for (const tool of SOLD) Object.assign(r.coinbase![tool]!, { listed: false, checker: 'refused' });
    for (const tool of SOLD) r.circle![tool]!.listed = false;
    for (const tool of OKX_TOOLS) r.okx![tool]!.listed = false;
    r.ledger.added = { 'base-usdc': 1, 'op-gateway-usdc': 1, 'xlayer-usdt0': 1 };
  };
  return await runAfter([earlier(2), earlier(1, gone)], '--execute');
}

describe('AC1.5 — one dead site', () => {
  const dead: Record<string, string[]> = { coinbase: ['coinbase'], circle: ['circle'], okx: ['okx', 'okx_state'] };
  const hosts: Record<string, string> = { coinbase: 'api.cdp.coinbase.com', circle: 'api.circle.com', okx: 'www.okx.ai' };

  it.each(Object.keys(hosts))('%s: named, everything else filled, its keys kept', async (name) => {
    fault = (url) => (url.host === hosts[name] ? new Response('', { status: 503 }) : undefined);
    const up = ['lost:coinbase:a', 'refused:coinbase:b', 'lost:circle:c', 'lost:okx:d', 'text:okx:e'].map((key) => ({ key, say: `${key} is up.` }));
    const record = await runAfter([earlier(1, (r) => { r.actions = up; })]);
    expect(record.verdict).toBe('INDETERMINATE');
    expect(record.unread).toEqual([name]);
    // Coinbase is asked several things at once, and it is a matter of time which is given up first.
    const what = { coinbase: '(discovery/merchant|discovery/search|validate)', circle: 'discovery/resources', okx: 'agents/3417' }[name];
    expect(record.gaps).toEqual([expect.stringMatching(new RegExp(`^No answer from ${name}: ${hosts[name]} ${what}: HTTP 503\\.$`))]);
    expect(record.actions).toEqual(up.filter(({ key }) => key.split(':')[1] === name));
    expect({ ...record, at: '', verdict: '', unread: [], gaps: [], actions: [] })
      .toEqual({ ...good, at: '', verdict: '', ...Object.fromEntries(dead[name]!.map((part) => [part, null])) });
  });

  it('our own 402s: what is judged by them is unread, and the rest is not', async () => {
    fault = (url) => (url.pathname === '/x402/pre_trade_check' ? new Response('', { status: 500 }) : undefined);
    expect((await run()).record).toMatchObject({
      verdict: 'INDETERMINATE', unread: ['our 402', 'coinbase', 'circle'], coinbase: null, circle: null, okx: good.okx, paid: good.paid,
    });
    fault = (url) => (url.pathname === `/a2mcp/${OKX_TOOLS.at(-1)}` ? new Response('', { status: 500 }) : undefined);
    expect((await run()).record).toMatchObject({
      verdict: 'INDETERMINATE', unread: ['our 402'], coinbase: good.coinbase, circle: good.circle, okx_state: 'listed',
      okx: good.okx,
    });
    // With no 402 at all nobody can say where we are paid either. Each is named once.
    fault = (url) => (url.host === 'api.algovault.com' ? new Response('', { status: 502 }) : undefined);
    expect((await run()).record).toMatchObject({
      verdict: 'INDETERMINATE', unread: ['addresses', 'our 402', 'coinbase', 'circle'], ledger: { left: null }, okx_state: 'listed',
      paid: { 'base-usdc': null, 'op-gateway-usdc': null, 'xlayer-usdt0': null },
    });
  });

  it('a payment channel: its money is unread, no difference is named, nothing is written', async () => {
    for (let i = 0; i < 21; i++) xlayer.pay(2 * DAY + i * HOUR, 100 + i, OUTSIDE, 20_000);
    const before = await table();
    fault = (url) => (url.host === 'mainnet.base.org' ? new Response('', { status: 503 }) : undefined);
    const record = await runAfter([earlier(1, (r) => { r.actions = [{ key: 'ledger:base-usdc', say: '…' }]; })], '--execute');
    expect(record).toMatchObject({ verdict: 'INDETERMINATE', unread: ['base-usdc'], ledger: { corrected: 0, added: {}, left: null }, circle: good.circle });
    expect(record.paid['base-usdc']).toBeNull();
    expect(record.paid['op-gateway-usdc']).toEqual(good.paid['op-gateway-usdc']);
    expect(record.coinbase!.get_trade_signal!.paid_days_ago).toBeNull();
    expect(record.gaps).toEqual([expect.stringMatching(/^No answer from base-usdc: /), 'The payments table was not compared with the channels.']);
    expect(keys(record)).toEqual(['ledger:base-usdc']);
    expect(await table()).toEqual(before);
  });

  it('a difference that is left outranks a silent site', async () => {
    await seed(rowFor({ ...paid.base, nonce: nonce(0xdead) }, 'get_trade_signal'));
    fault = (url) => (url.host === 'www.okx.ai' ? new Response('', { status: 503 }) : undefined);
    const r = await run('--execute');
    expect(r).toMatchObject(FAIL);
    expect(r.record!.unread).toEqual(['okx']);
  });

  it('the history: one it was given and cannot read is an answer it did not get', async () => {
    const r = await run('--history', path.join(dir, 'nowhere.jsonl'));
    expect(r).toMatchObject(INDETERMINATE);
    expect(r.record!.unread).toEqual(['history']);

    const file = path.join(dir, 'broken.jsonl');
    fs.writeFileSync(file, 'half a li\n');
    expect((await run('--history', file)).record!.unread).toEqual(['history']);
    fs.writeFileSync(file, `half a li\n${JSON.stringify(earlier(1))}\n`);
    expect((await run('--history', file)).record).toMatchObject({ verdict: 'PASS', unread: [], gaps: ['The history holds 1 line that is no record.'] });
    // One that would trip the judgement would trip it every day until it left the history.
    fs.writeFileSync(file, `half a li\n${JSON.stringify(earlier(1))}\n{"v":1}\n`);
    expect((await run('--history', file)).record).toMatchObject({ verdict: 'PASS', unread: [], gaps: ['The history holds 2 lines that are no record.'] });
    fs.writeFileSync(file, '');
    expect((await run('--history', file)).record).toMatchObject({ verdict: 'PASS', unread: [], gaps: [] });
  });

  it('a record the wrapper wrote for a run that gave none is no reading, and its keys count', async () => {
    const bare = { v: 1, at: new Date(NOW - DAY).toISOString(), verdict: 'INDETERMINATE', unread: ['the app'], actions: [{ key: 'lost:circle:scan_trade_calls', say: '…' }] };
    site.circle.delete('scan_trade_calls');
    expect(keys(await runAfter([earlier(2, (r) => { r.circle!.scan_trade_calls!.listed = false; }), bare as unknown as PaidChannelsRecord])))
      .toEqual(['lost:circle:scan_trade_calls']);
  });
});

describe('AC1.6 — the fullest record', () => {
  /** Every key up, every tool paid on every rail, calls in five digits, and as many rows written as a run may. */
  const fullest = async () => {
    const { gaps, actions, verdict, unread, ...facts } = await everyKey();
    facts.ledger = { ...facts.ledger, corrected: 10, added: { 'base-usdc': 10, 'op-gateway-usdc': 10, 'xlayer-usdt0': 10 } };
    for (const tools of Object.values(facts.paid)) {
      tools!.unattributed = structuredClone(Object.values(tools!)[0]!);
      for (const windows of Object.values(tools!)) for (const window of ['d7', 'd30', 'all'] as const) windows[window] = [12_345, 1234.56, 12_345, 1234.56];
    }
    return { gaps, actions, verdict, unread, facts };
  };
  const judged = (facts: PaidChannelsRecordFacts, yesterday: object) => {
    const text = JSON.stringify(lib.judge({ facts, silent: [], held: 21, badLines: 1 }, [earlier(2), { ...earlier(1), ...yesterday }]));
    return { record: JSON.parse(text) as PaidChannelsRecord, text, bytes: Buffer.byteLength(text) };
  };

  it('fits its line, with every key up, and names no wallet', async () => {
    const { facts, actions } = await fullest();
    expect([...new Set(actions.map((a) => a.key.split(':').slice(0, 2).join(':')))].sort()).toEqual([
      'ledger:base-usdc', 'ledger:op-gateway-usdc', 'ledger:xlayer-usdt0', 'lost:circle', 'lost:coinbase', 'lost:okx', 'refused:coinbase', 'text:okx',
      'unrecorded:base-usdc', 'unrecorded:op-gateway-usdc', 'unrecorded:xlayer-usdt0',
    ]);
    expect(actions).toHaveLength(3 * SOLD.length + OKX_TOOLS.length + 6);

    const { record, text, bytes } = judged(facts, { actions });
    expect(bytes).toBeLessThanOrEqual(7500);
    expect(bytes).toBeGreaterThan(6500); // or this is not the fullest
    expect(text).not.toMatch(/0x[0-9a-f]{40}/i);
    // Only the gaps gave way, and the record says how many.
    expect(record).toEqual({ ...record, ...facts, actions });
    expect(record.gaps.at(-1)).toMatch(/^And \d+ more\.$/);
  });

  it('still fits with one more tool everywhere: words give way, never a figure, a listing or a key', async () => {
    const { facts, actions } = await fullest();
    const more = 'get_a_tool_that_is_not_there_yet';
    for (const part of [facts.coinbase!, facts.circle!, ...Object.values(facts.paid)]) Object.assign(part!, { [more]: Object.values(part!)[0] });
    facts.okx![more] = { listed: false, differs: null };
    const up = [...actions, ...['lost:coinbase', 'refused:coinbase', 'lost:circle', 'lost:okx'].map((what) => ({ key: `${what}:${more}`, say: '' }))];
    const { record, bytes } = judged(facts, { actions: up });
    expect(bytes).toBeLessThanOrEqual(7500);
    expect(record).toEqual({ ...record, ...facts });
    expect(new Set(keys(record))).toEqual(new Set(up.map((a) => a.key)));
    // The pages about money come first, so they keep their words the longest.
    expect(record.actions[0]).toEqual(actions[0]);
    expect(record.actions[0]!.key).toBe('ledger:base-usdc');
    expect(record.actions.at(-1)!.say).toBe('');
  });

  it('keeps an address out of the record, and a long story short, whoever wrote it', async () => {
    fault = (url) => (url.host === 'mainnet.base.org' ? Response.json({ result: null, error: { code: `${OUTSIDE} ${'and so on '.repeat(100)}` } }) : undefined);
    const { record } = await run();
    expect(record!.unread).toEqual(['base-usdc']);
    expect(record!.gaps[0]).toMatch(/^No answer from base-usdc: .*an address and so on/);
    expect(record!.gaps[0]!.length).toBeLessThan(230);
    expect(JSON.stringify(record)).not.toMatch(/0x[0-9a-f]{40}/i);
  });
});

describe('--self-test', () => {
  it('passes, with no network and no table', async () => {
    vi.stubGlobal('fetch', () => { throw new Error('the self-test asked the network'); });
    expect(await run('--self-test')).toMatchObject({ code: 0, last: 'PAID_CHANNELS_REPORT_SELFTEST_VERDICT=PASS' });
  });

  it('fails for a judgement that misses any one key, raises one too many, or gets a verdict wrong', () => {
    const kinds = ['lost:coinbase', 'lost:circle', 'lost:okx', 'refused:coinbase', 'text:okx', 'ledger:', 'unrecorded:'];
    for (const kind of kinds) {
      const blind: typeof lib.judge = (...args) => { const r = lib.judge(...args); return { ...r, actions: r.actions.filter((a) => !a.key.startsWith(kind)) }; };
      expect(lib.selfTest(blind).join('\n'), kind).toContain(kind);
    }
    expect(lib.selfTest((...args) => ({ ...lib.judge(...args), actions: [{ key: 'lost:okx:x', say: '' }] })).length).toBeGreaterThan(0);
    for (const verdict of ['PASS', 'FAIL', 'INDETERMINATE'] as const) expect(lib.selfTest((...args) => ({ ...lib.judge(...args), verdict })).length, verdict).toBeGreaterThan(0);
    expect(lib.selfTest(lib.judge)).toEqual([]);
  });

  it('fails when okx.ai can change our name or price unseen, when its own words count, or when our own record looks like a change', () => {
    type Compared = NonNullable<Parameters<typeof lib.selfTest>[1]>;
    const right: Compared = (shown, ours) => {
      const differs: ReturnType<Compared> = [];
      if (shown.name !== ours.serviceName) differs.push('name');
      if (shown.price !== ours.fee) differs.push('price');
      return differs;
    };
    expect(lib.selfTest(lib.judge, right)).toEqual([]);
    for (const part of ['name', 'price'] as const) {
      expect(lib.selfTest(lib.judge, (...args) => right(...args).filter((p) => p !== part)), part).toEqual([expect.stringContaining('text:okx')]);
      expect(lib.selfTest(lib.judge, (...args) => [...right(...args), part]).length, part).toBeGreaterThan(0);
      const blind: typeof lib.judge = ({ facts, ...found }, history) => {
        const okx = facts.okx && Object.fromEntries(Object.entries(facts.okx).map(([tool, o]) => [tool, { ...o, differs: o.differs?.filter((p) => p !== part) ?? null }]));
        return lib.judge({ ...found, facts: { ...facts, okx } }, history);
      };
      expect(lib.selfTest(blind), part).toEqual([expect.stringContaining('text:okx')]);
    }
    // The text compared again, as it was until okx.ai listed us: only the day with another text may see it.
    const withText = ((shown: { description?: string }, ours) => (
      [...right(shown, ours), ...(shown.description === ours.serviceDescription ? [] : ['text'])])) as Compared;
    expect(lib.selfTest(lib.judge, withText)).toEqual(['planted PASS, it said PASS text:okx:get_trade_call']);
  });

  it.each([
    ['judgement', '../../src/lib/paid-channels.js', { judge: (found: { facts: object }) => ({ ...found.facts, verdict: 'PASS', actions: [] }) }],
    ['comparison', '../../src/lib/x402-channel-record.js', { compareLedger: () => ({ findings: [], rows: [], unexplained: [] }) }],
  ])('fails when the script’s own %s is blind', async (_what, module, blind) => {
    vi.resetModules();
    vi.doMock(module, async (original) => ({ ...await original<object>(), ...blind }));
    try {
      lines = [];
      const code = await (await import('../../src/scripts/paid-channels-report.js')).main(['--self-test'], FAST);
      expect({ code, last: lines.at(-1) }).toEqual({ code: 1, last: 'PAID_CHANNELS_REPORT_SELFTEST_VERDICT=FAIL' });
    } finally {
      vi.doUnmock(module);
      vi.resetModules();
    }
  });
});
