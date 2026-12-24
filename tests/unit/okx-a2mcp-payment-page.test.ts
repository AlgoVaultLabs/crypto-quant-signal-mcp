/**
 * OPS-A2MCP-PAYMENT-PAGE-W1 CH2, CH3 — an okx.ai route has one payment page, payable on GET and POST. A refused payment
 * leaves a count, one of OKX's free test calls a log line.
 *
 * The real mount, over an OKX facilitator faked at `fetch`. `callTool` is a spy: what a paid request hands the tool is
 * compared field for field, and a tool that ran unpaid is a recorded call. The ledger row and the check log of a paid GET
 * are in okx-a2mcp-pre-trade-check.test.ts, which has a database.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express, { type Express } from 'express';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { request, type Server } from 'node:http';
import { text as textOf } from 'node:stream/consumers';
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@okxweb3/x402-core/http';
import { isPaymentRequired } from '@okxweb3/x402-core/schemas';
import { paymentMiddlewareFromHTTPServer } from '@okxweb3/x402-express';

const spy = vi.hoisted(() => {
  process.env.PERFORMANCE_DB_PATH = ':memory:';
  delete process.env.DATABASE_URL;
  return {
    callTool: vi.fn(async (call: { tool: string; input: unknown }) => ({ ok: true as const, ...call, result: { tool: call.tool, ran: true } })),
  };
});
vi.mock('../../src/lib/tool-call-pipeline.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  callTool: spy.callTool,
}));

import { buildOkxHttpResourceServer, mountLiveRoutes, mountOkxA2mcpRoutes, okxA2mcpTools } from '../../src/lib/okx-a2mcp.js';
import { okxListing } from '../../src/lib/okx-listing.js';
import { _pendingRefusalsForTest, _resetRefusalCounterForTest } from '../../src/lib/refusal-counter.js';

type Page = Record<string, any>;
type Method = 'GET' | 'POST';

const TOOLS = okxA2mcpTools();
const BOTH: Method[] = ['GET', 'POST'];
const PAYTO = '0x62366c50e1bb14ed4ff2b6c8c143f6049df075b9';
const PAYER = '0x00000000000000000000000000000000000000aa';
const LIVE = { OKX_AI_ENABLED: 'true', OKX_API_KEY: 'k', OKX_SECRET_KEY: 's', OKX_PASSPHRASE: 'p', OKX_A2MCP_PAYTO: PAYTO };
const BROWSER = { accept: 'text/html,application/xhtml+xml', 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' };
const SUPPORTED = {
  kinds: [{ scheme: 'exact', network: 'eip155:196', x402Version: 2, extra: null }],
  signers: { 'eip155:196': ['0x0000000000000000000000000000000000000001'] },
  extensions: [],
};

// ─── OKX's facilitator ───
const OKX_API = 'https://web3.okx.com/api/v6/pay/x402/';
const realFetch = globalThis.fetch;
/** What it was asked, in order. */
const asked: string[] = [];
const TX = `0x${'ab'.repeat(32)}`;
/** What it answers: a `Response`, or the `data` of one. A test changes what it needs. */
const HEALTHY = {
  supported: (): unknown => SUPPORTED,
  verify: (): unknown => ({ isValid: true, payer: PAYER }),
  settle: (): unknown => ({ success: true, status: 'success', transaction: TX, network: 'eip155:196', payer: PAYER }),
  'settle/status': (_tx: string): unknown => ({ success: true, status: 'success', transaction: TX }),
};
const okx = { ...HEALTHY };
const outage = () => new Response('{}', { status: 500 });
async function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  if (!String(url).startsWith(OKX_API)) return realFetch(url, init);
  const [endpoint, query] = String(url).slice(OKX_API.length).split('?');
  asked.push(endpoint);
  const answer = await okx[endpoint as keyof typeof okx](new URLSearchParams(query).get('txHash') ?? '');
  return answer instanceof Response ? answer : Response.json({ data: answer });
}

// ─── the app under test ───
const servers: Server[] = [];
async function listen(app: Express): Promise<string> {
  const server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function mounted(env: Record<string, string>): Promise<string> {
  const app = express();
  await mountOkxA2mcpRoutes(app, env, { timers: { setTimeout: () => 0, now: () => Date.now(), random: () => 0.5 } });
  return listen(app);
}
let live: string;

interface Sent {
  /** Sent as OKX's buyer sends them: a POST as JSON, a GET in the query, strings as they are and the rest as JSON text. */
  input?: Record<string, unknown>;
  /** The query as it stands, in place of `input`. */
  query?: string;
  /** A body as it stands, on any verb. */
  raw?: string;
  headers?: Record<string, string>;
  /** The path, in place of the tool's own. */
  path?: string;
  base?: string;
  /** Changes a payment before it is sent. */
  payment?: (payment: Page) => Page;
}
interface Answer { status: number; headers: Headers; header: string; page: Page; body: Page; text: string }

/** `fetch` refuses to send a body with a GET. */
const withBody = (url: string, method: string, headers: Record<string, string>, body: string) => new Promise<Response>((resolve, reject) => {
  const framed = headers['transfer-encoding'] ? headers : { ...headers, 'content-length': String(Buffer.byteLength(body)) };
  const sent = request(url, { method, headers: framed }, (res) => {
    textOf(res).then((text) => resolve(new Response(text, { status: res.statusCode, headers: res.headers as Record<string, string> })), reject);
  });
  sent.on('error', reject);
  sent.end(body);
});

async function send(method: string, tool: string, { input, query, raw, headers = {}, path = `/a2mcp/${tool}`, base = live }: Sent = {}): Promise<Answer> {
  const asText = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));
  const inQuery = query ?? (method !== 'POST' && input ? String(new URLSearchParams(Object.entries(input).map(([name, value]) => [name, asText(value)]))) : '');
  const inBody = method === 'POST' && input ? { headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(input) } : { headers };
  const url = `${base}${path}${inQuery && `?${inQuery}`}`;
  const res = raw === undefined ? await realFetch(url, { method, ...inBody }) : await withBody(url, method, headers, raw);
  const text = await res.text();
  const header = res.headers.get('payment-required') ?? '';
  let body: Page = {};
  try { body = JSON.parse(text); } catch { /* no JSON: an empty page fails whatever reads it */ }
  return { status: res.status, headers: res.headers, header, page: header ? decodePaymentRequiredHeader(header) as Page : {}, body, text };
}

/** Pay the terms on the route's own page. */
async function pay(method: Method, tool: string, { payment = (same) => same, ...sent }: Sent = {}): Promise<Answer> {
  const { page } = await send(method, tool);
  const signature = encodePaymentSignatureHeader(payment({
    x402Version: 2, resource: page.resource, accepted: page.accepts[0],
    payload: {
      signature: `0x${'11'.repeat(65)}`,
      authorization: { from: PAYER, to: PAYTO, value: page.accepts[0].amount, validAfter: '0', validBefore: '99999999999', nonce: `0x${randomBytes(32).toString('hex')}` },
    },
  }) as never);
  asked.length = 0;
  return send(method, tool, { ...sent, headers: { ...sent.headers, 'payment-signature': signature } });
}

const example = (tool: string): Record<string, unknown> => JSON.parse(okxListing(tool)!.reqExample);
const requiredOf = (tool: string) => okxListing(tool)!.inputSchema.required as string[];
const propertiesOf = (tool: string) => okxListing(tool)!.inputSchema.properties as Record<string, Page>;

const lines: string[] = [];

beforeAll(async () => {
  vi.stubGlobal('fetch', fakeFetch);
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...args) => { lines.push(args.map(String).join(' ')); });
  live = await mounted(LIVE);
});
beforeEach(() => {
  asked.length = 0;
  lines.length = 0;
  Object.assign(okx, HEALTHY);
  spy.callTool.mockClear();
  _resetRefusalCounterForTest();
});
afterAll(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The terms, written out: what the buyer signs. */
const terms = (tool: string): Page => ({
  x402Version: 2,
  error: 'Payment required',
  resource: { url: `https://api.algovault.com/a2mcp/${tool}`, description: okxListing(tool)!.serviceDescription, mimeType: 'application/json' },
  accepts: [{
    scheme: 'exact', network: 'eip155:196', amount: tool === 'scan_funding_arb' ? '10000' : '20000',
    asset: '0x779ded0c9e1022225f8e0630b35a9b54be713736', payTo: PAYTO, maxTimeoutSeconds: 300,
    extra: { name: 'USD₮0', version: '1', asset: '0x779Ded0c9e1022225f8E0630b35a9b54bE713736' },
  }],
});
const howToCall = (tool: string): Page => ({ method: 'POST', input: { type: 'http', method: 'POST', bodyType: 'json', body: okxListing(tool)!.inputSchema } });
const without = (page: Page, key: string): Page => Object.fromEntries(Object.entries(page).filter(([name]) => name !== key));

describe('AC2.1 — one page', () => {
  it.each(TOOLS)('%s: GET and POST answer the same 402 in JSON, to a browser too', async (tool) => {
    const headers = new Set<string>();
    for (const method of BOTH) for (const caller of [{}, BROWSER]) {
      const { status, headers: answered, header, page, body } = await send(method, tool, { headers: caller });
      expect(status).toBe(402);
      expect(answered.get('content-type')).toMatch(/^application\/json/);
      expect(without(page, 'input_required')).toEqual({ ...terms(tool), outputSchema: howToCall(tool) });
      expect(body).toEqual({ ...page, required: requiredOf(tool) });
      headers.add(header);
    }
    expect(headers.size).toBe(1);
  });

  it('the address on the page is the route alone, whatever the query', async () => {
    const { header, page } = await send('GET', 'get_trade_call', { query: 'coin=ZZ91' });
    expect(page.resource.url).toBe('https://api.algovault.com/a2mcp/get_trade_call');
    expect(header).toBe((await send('GET', 'get_trade_call')).header);
  });
});

describe('AC2.2 — the body names what is missing or wrong, never a value', () => {
  // tool, inputs, missing, invalid. Every value a caller chose holds `zz91`.
  const CASES: Array<[string, Record<string, unknown>, string[], string[]]> = [
    ['get_trade_call', { coin: 'ZZ91' }, [], []],
    ['get_trade_call', { timeframe: '4h' }, ['coin'], []],
    ['get_trade_call', { symbol: 'ZZ91', timeframe: 'zz91' }, ['coin'], ['symbol', 'timeframe']],
    ['get_market_regime', { coin: 'zz91 zz91' }, [], ['coin']],
    ['scan_trade_calls', { topN: 0, exchange: 'zz91' }, [], ['exchange', 'topN']],
    ['scan_funding_arb', { limit: 5, 'a name of zz91': 1 }, [], ['<other>']],
    ['pre_trade_check', { coin: 'ZZ91', side: 'zz91', rules: { maxLeverage: 0, zz91: true } }, ['sizeUsd'], ['rules', 'side']],
  ];
  it.each(CASES)('%s %j', async (tool, input, missing, invalid) => {
    for (const method of BOTH) {
      const { status, page, body, text } = await send(method, tool, { input });
      expect(status, method).toBe(402);
      expect({ ...body, invalidParams: [...body.invalidParams].sort() }, method).toEqual({ ...page, required: requiredOf(tool), missingParams: missing, invalidParams: invalid });
      expect(text + JSON.stringify(page), method).not.toMatch(/zz91/i);
    }
    expect(spy.callTool).not.toHaveBeenCalled();
  });

  it('an input sent twice, or unreadable, arrived: it is invalid and not missing', async () => {
    const { page, body } = await send('GET', 'pre_trade_check', { query: 'coin=BTC&coin=BTC&side=long&sizeUsd=zz91' });
    expect(body).toEqual({ ...page, required: requiredOf('pre_trade_check'), missingParams: [], invalidParams: ['coin', 'sizeUsd'] });
    const other = await send('GET', 'get_trade_call', { query: 'coin/x=1&coin/x=2' });
    expect(other.body).toEqual({ ...other.page, required: ['coin'], missingParams: ['coin'], invalidParams: ['<other>'] });
  });

  it('nothing sent, or nothing we could read: the required names stand alone', async () => {
    const unread = { headers: { 'content-type': 'text/plain' }, input: { coin: 'BTC' } };
    for (const answer of [await send('POST', 'get_trade_call', { input: {} }), await send('GET', 'get_trade_call'), await send('POST', 'get_trade_call', unread)]) {
      expect(answer.status).toBe(402);
      expect(answer.body).toEqual({ ...answer.page, required: ['coin'] });
    }
  });
});

describe('AC2.3 — the page fits a header', () => {
  /** The schema without its descriptions, at any depth. */
  const plain = (schema: Page): Page => ({
    ...without(schema, 'description'),
    ...(schema.properties ? { properties: Object.fromEntries(Object.entries(schema.properties as Page).map(([name, each]) => [name, plain(each)])) } : {}),
    ...(schema.items ? { items: plain(schema.items) } : {}),
  });

  it.each(TOOLS)('%s: at most 8,192 bytes, with every description on it', async (tool) => {
    const { header, page } = await send('POST', tool);
    expect(header.length).toBeLessThanOrEqual(8_192);
    expect(page.outputSchema.input.body).toEqual(okxListing(tool)!.inputSchema);
  });

  it("above the limit only the header's schema loses its descriptions", async () => {
    const tool = 'pre_trade_check';
    const full = await send('POST', tool);
    const cut = { ...full.page, outputSchema: { method: 'POST', input: { ...full.page.outputSchema.input, body: plain(okxListing(tool)!.inputSchema) } } };
    for (const [limit, expected] of [[full.header.length, full.page], [full.header.length - 1, cut]] as Array<[number, Page]>) {
      const http = buildOkxHttpResourceServer({ getSupported: async () => SUPPORTED } as never, TOOLS, PAYTO, limit);
      await http.initialize();
      const app = express();
      app.use(paymentMiddlewareFromHTTPServer(http, undefined, undefined, false));
      const { page, body } = await send('POST', tool, { base: await listen(app) });
      expect(page).toEqual(expected);
      expect(body).toEqual(full.body);
    }
    expect(JSON.stringify(cut)).not.toBe(JSON.stringify(full.page));
    expect(okxListing(tool)!.inputSchema, 'the schema a call is held to is never the one cut').toEqual(full.page.outputSchema.input.body);
  });
});

/**
 * OKX's command-line buyer (`onchainos`, okx/onchainos-skills), its three ways to read a 402, ported from its published
 * source as of 2026-12-24. The tester that delisted us is OKX's own, and which of them it drives is not public.
 */
const okxTool = {
  /** `payment quote` (payment_quote.rs): the method it pays with, and the inputs it asks its user for. */
  quote({ page, body }: Answer, given: string[]) {
    const schema = page.outputSchema ?? body.outputSchema;
    const declared = Object.entries(schema.input as Page).filter(([, spec]) => spec?.required === true).map(([name]) => name);
    const asks = [...declared, ...(body.missingParams ?? body.required ?? [])];
    return { method: schema.method, asksFor: [...new Set(asks)].filter((name) => !given.includes(name)) };
  },
  /** `agent a2mcp invoke` (a2mcp.rs): the options it can sign. It pays with the record's method, or GET when it names none. */
  payable: ({ page }: Answer) => (page.accepts as Page[]).filter((option) => option.scheme === 'exact' && !option.extra?.assetTransferMethod).map((option) => option.network),
  /** `agent a2mcp-probe probe` (probe_contract.rs, probe.rs): it reads the body, then the header; an input still open ends it before any payment. */
  probe({ page, body }: Answer, given: string[]) {
    const fields = (input: unknown): Page[] => {
      const field = (name: string, spec: any) => ({ name, required: typeof spec?.required === 'boolean' ? spec.required : true });
      if (Array.isArray(input)) return input.map((each) => (typeof each === 'string' ? field(each, null) : field(each.name, each)));
      return input && typeof input === 'object' ? Object.entries(input).map(([name, spec]) => field(name, spec)) : [];
    };
    const discover = (each: Page) => {
      const listed = fields(each.input_required?.fields);
      if (listed.length > 0) return { listed, namesOnly: false };
      const schema = fields(each.outputSchema?.input).filter((one) => one.required);
      if (schema.length > 0) return { listed: schema, namesOnly: false };
      const names = fields(each.missingParams?.length ? each.missingParams : each.required);
      return names.length > 0 ? { listed: names, namesOnly: true } : null;
    };
    for (const each of [body, page]) {
      const found = discover(each);
      const open = (found?.listed ?? []).filter((one) => one.required && !given.includes(one.name)).map((one) => one.name);
      if (open.length > 0 || found?.namesOnly) return { pays: false, asksFor: open };
    }
    return { pays: true, asksFor: [] };
  },
};

describe("AC2.4 — OKX's own tools can read and pay the page", () => {
  it.each(TOOLS)('%s: POST, its required inputs, one option to pay on X Layer', async (tool) => {
    const required = requiredOf(tool);
    const all = example(tool);
    const none = await send('POST', tool);
    const given = await send('POST', tool, { input: all });
    expect(okxTool.quote(none, [])).toEqual({ method: 'POST', asksFor: required });
    expect(okxTool.quote(given, Object.keys(all))).toEqual({ method: 'POST', asksFor: [] });
    expect(okxTool.payable(none)).toEqual(['eip155:196']);
    expect(okxTool.probe(none, [])).toEqual({ pays: required.length === 0, asksFor: required });
    expect(okxTool.probe(given, Object.keys(all))).toEqual({ pays: true, asksFor: [] });
    expect(isPaymentRequired(none.page)).toBe(true);
  });

  it.each(TOOLS)('%s: the inputs its command-line tool is given are the declared ones', async (tool) => {
    const { page, body } = await send('POST', tool);
    const fields = Object.entries(propertiesOf(tool)).map(([name, { type }]) => ({ name, type, required: requiredOf(tool).includes(name) }));
    expect(page.input_required).toEqual({ method: 'POST', fields });
    for (const { name, type } of fields) expect(type, name).toMatch(/^(string|number|integer|boolean|array|object)$/);
    expect(body.input_required).toEqual(page.input_required);
  });

  it('without that list its probe takes the four words of `outputSchema.input` for inputs, and never pays', async () => {
    const { page, body, ...rest } = await send('POST', 'get_trade_call', { input: example('get_trade_call') });
    const bare = { ...rest, page: without(page, 'input_required'), body: without(body, 'input_required') };
    expect(okxTool.probe(bare, ['coin'])).toEqual({ pays: false, asksFor: ['type', 'method', 'bodyType', 'body'] });
  });

  it('no text on a page names another method, as its tools would then use that one', () => {
    for (const tool of TOOLS) expect(okxListing(tool)!.serviceDescription, tool).not.toMatch(/curl|[[\]]/i);
  });
});

describe('AC2.5 — a paid GET is a paid POST', () => {
  const nested = { ...example('pre_trade_check'), exchanges: ['BINANCE', 'OKX'], orderType: 'market', rules: { maxLeverage: 3, noLiqBeforeStop: true } };
  const calls: Array<[string, Record<string, unknown>]> = [
    ...TOOLS.map((tool): [string, Record<string, unknown>] => [tool, example(tool)]),
    ['pre_trade_check', nested],
    ['scan_trade_calls', {}],
    // Text stays text: read as JSON this coin would be the number 1000.
    ['get_market_regime', { coin: '1e3' }],
  ];
  it.each(calls)('%s %j', async (tool, input) => {
    const runs = [];
    for (const method of BOTH) {
      spy.callTool.mockClear();
      const { status, body } = await pay(method, tool, { input });
      runs.push({ status, body, asked: [...asked], calls: structuredClone(spy.callTool.mock.calls) });
    }
    expect(runs[0]).toEqual(runs[1]);
    expect(runs[0]).toMatchObject({
      status: 200, body: { ran: true }, asked: ['verify', 'settle'], calls: [[{ input, channel: 'a2mcp', ctx: { payerWallet: PAYER } }]],
    });
    expect(runs[0]!.calls).toHaveLength(1);
  });

  it('in any spelling we serve, and any other is not charged', async () => {
    const at = async (path: string) => ({ status: (await pay('GET', 'get_trade_call', { path, input: { coin: 'BTC' } })).status, asked: [...asked] });
    expect(await at('/A2MCP/Get_Trade_Call/')).toEqual({ status: 200, asked: ['verify', 'settle'] });
    expect(await at('/a2mcp//get_trade_call')).toEqual({ status: 404, asked: ['verify'] });
    expect(spy.callTool).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['get_trade_call', 'coin=ZZ91&coin=ZZ91', 'coin'],
    ['get_trade_call', 'coin=BTC&timeframe=zz91', 'timeframe'],
    ['get_trade_call', 'timeframe=4h', 'coin'],
    ['get_trade_call', 'coin=BTC&symbol=zz91', 'symbol'],
    ['scan_trade_calls', 'topN=25&topN=25', 'topN'],
    ['scan_trade_calls', 'topN=zz91', 'topN'],
    ['scan_trade_calls', 'topN=', 'topN'],
    ['scan_trade_calls', 'topN=0x10', 'topN'],
    ['pre_trade_check', 'coin=BTC&side=long&sizeUsd=100&exchanges=ZZ91', 'exchanges'],
    ['pre_trade_check', 'coin=BTC&side=long&sizeUsd=100&rules={"maxLeverage":"zz91"', 'rules'],
  ])('%s?%s is refused by name and not charged', async (tool, query, name) => {
    const { status, body, text } = await pay('GET', tool, { query });
    expect(status).toBe(400);
    expect(body).toMatchObject({ error: 'invalid_input', code: 'OKX_A2MCP_INVALID_INPUT' });
    const about = (body.details as Page[]).map((each) => each.params.missingProperty ?? each.params.additionalProperty ?? each.instancePath.slice(1));
    expect(about).toEqual([name]);
    expect(text).not.toMatch(/zz91/i);
    expect(asked).toEqual(['verify']);
    expect(spy.callTool).not.toHaveBeenCalled();
  });

  it('a POST is refused the same way', async () => {
    const { status, body } = await pay('POST', 'get_trade_call', { input: { timeframe: '4h' } });
    expect(status).toBe(400);
    expect(body).toMatchObject({ error: 'invalid_input', code: 'OKX_A2MCP_INVALID_INPUT', details: [{ params: { missingProperty: 'coin' } }] });
    expect(asked).toEqual(['verify']);
  });

  const JSON_BODY = { 'content-type': 'application/json' };
  // Every value a caller chose holds `zz91`, or is 77.
  it.each<[string, string, Sent]>([
    ['scan_trade_calls', 'JSON', { raw: '{"topN": 77}', headers: JSON_BODY }],
    ['scan_funding_arb', 'JSON', { raw: '{"limit":77}', headers: JSON_BODY }],
    ['scan_trade_calls', 'JSON of no declared length', { raw: '{"topN":77}', headers: { ...JSON_BODY, 'transfer-encoding': 'chunked' } }],
    ['scan_trade_calls', 'broken JSON', { raw: '{"exchange":"zz91"', headers: JSON_BODY }],
    ['scan_trade_calls', 'text', { raw: 'exchange=zz91', headers: { 'content-type': 'text/plain' } }],
    ['scan_trade_calls', 'no declared type', { raw: 'zz9' }],
    ['get_trade_call', 'JSON beside a whole query', { raw: '{"coin":"ZZ91"}', headers: JSON_BODY, query: 'coin=BTC' }],
  ])('%s: a GET with a body (%s) is refused and not charged', async (tool, _what, sent) => {
    const { status, body, text } = await pay('GET', tool, sent);
    expect({ status, asked, runs: spy.callTool.mock.calls }).toEqual({ status: 400, asked: ['verify'], runs: [] });
    expect(body).toMatchObject({ error: 'invalid_input', code: 'OKX_A2MCP_INVALID_INPUT', suggested_fix: expect.stringContaining('The query must satisfy') });
    expect(body.details).toEqual([{ instancePath: '', keyword: 'body', params: {}, message: 'the inputs of a GET go in the query, not in a body' }]);
    expect(counted()).toEqual([refusal('okx_input_refused', '<other>', '<none>', 1, tool)]);
    const logged = lines.filter((line) => line.includes('REJECT'));
    expect(logged).toEqual([`[a2mcp] input-validation REJECT for /a2mcp/${tool} GET missing=[] invalid=[] body=refused`]);
    expect(text + lines.join('\n')).not.toMatch(/zz9|77/i);
  });

  it('a GET whose body and query are both wrong is told of both', async () => {
    const { status, body } = await pay('GET', 'get_trade_call', { raw: '{"coin":"BTC"}', headers: JSON_BODY });
    expect([status, asked]).toEqual([400, ['verify']]);
    expect((body.details as Page[]).map(({ keyword, params }) => [keyword, params])).toEqual([['body', {}], ['required', { missingProperty: 'coin' }]]);
    expect(counted()).toEqual([refusal('okx_input_refused', 'coin', '<none>')]);
  });

  it.each(['', '{}'])('a GET whose body is "%s" is served and settled once', async (raw) => {
    const { status, body } = await pay('GET', 'scan_trade_calls', { raw, headers: JSON_BODY });
    expect([status, body, asked, spy.callTool.mock.calls.length]).toEqual([200, { tool: 'scan_trade_calls', ran: true }, ['verify', 'settle'], 1]);
    expect(counted()).toEqual([]);
  });

  it('an unpaid GET with a body gets the page it gets without one', async () => {
    for (const [tool, raw, query] of [['scan_trade_calls', '{"topN":77}'], ['get_trade_call', '{"coin":"BTC"}'], ['get_trade_call', '{"coin":'], ['get_trade_call', '{"coin":"ETH"}', 'coin=BTC']]) {
      const [bodied, bare] = [await send('GET', tool!, { raw, headers: JSON_BODY, query }), await send('GET', tool!, { query })];
      expect([bodied.status, bodied.header, bodied.text]).toEqual([402, bare.header, bare.text]);
    }
    expect(counted()).toEqual([]);
  });

  it('a buyer who holds an older copy still gets the answer paid for', async () => {
    const input = { coin: 'BTC' };
    const first = await pay('GET', 'get_trade_call', { input });
    const etag = first.headers.get('etag')!;
    expect(etag).toMatch(/^W\/"/);
    // Left alone, `fetch` adds `no-cache` to such a request, and Express then answers in full. Other clients don't.
    const again = await pay('GET', 'get_trade_call', { input, headers: { 'if-none-match': etag, 'cache-control': 'max-age=0' } });
    expect({ status: again.status, body: again.body }).toEqual({ status: 200, body: first.body });
  });
});

describe('AC2.6 — never stored, never free, and no query value written', () => {
  const SPELLINGS = ['/a2mcp/get_trade_call', '/a2mcp/get_trade_call/', '/a2mcp//get_trade_call', '//a2mcp/get_trade_call', '/A2MCP/GET_TRADE_CALL', '/a2mcp/scan_funding_arb', '/a2mcp', '/a2mcp/', '/a2mcp/nothing_here'];

  it('no verb and no spelling gives an unpaid 200, or runs a tool', async () => {
    const answers: Record<string, number> = {};
    for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) for (const path of SPELLINGS) {
      answers[`${method} ${path}`] = (await send(method, '', { path, headers: { 'x-payment': 'forged', 'payment-signature': 'forged' } })).status;
    }
    expect(Object.entries(answers).filter(([, status]) => ![402, 404, 204].includes(status))).toEqual([]);
    expect(spy.callTool).not.toHaveBeenCalled();
    expect(asked).toEqual([]);
    for (const method of ['GET', 'HEAD', 'POST']) expect(answers[`${method} /a2mcp/get_trade_call`], method).toBe(402);
    for (const method of ['PUT', 'PATCH', 'DELETE']) expect(answers[`${method} /a2mcp/get_trade_call`], method).toBe(404);
    expect(answers['OPTIONS /a2mcp/get_trade_call']).toBe(204);
  });

  it('every answer is marked not to be stored', async () => {
    okx.supported = outage;
    const dark = await mounted(LIVE);
    const stub = await mounted({ OKX_AI_ENABLED: 'true' });
    const answers = {
      402: await send('GET', 'get_trade_call'),
      200: await pay('GET', 'get_trade_call', { input: { coin: 'BTC' } }),
      400: await pay('GET', 'get_trade_call', { query: 'topN=1' }),
      404: await send('PUT', 'get_trade_call'),
      204: await send('OPTIONS', 'get_trade_call'),
      503: await send('GET', 'get_trade_call', { base: dark }),
    };
    for (const [status, answer] of Object.entries(answers)) expect([answer.status, answer.headers.get('cache-control')]).toEqual([Number(status), 'no-store']);
    const others = [await send('GET', '', { path: '/a2mcp' }), await send('POST', 'get_trade_call', { base: stub }), await send('GET', 'get_trade_call', { base: stub })];
    expect(others.map(({ status, headers }) => [status, headers.get('cache-control')])).toEqual([[404, 'no-store'], [402, 'no-store'], [402, 'no-store']]);
  });

  it('what a query holds reaches no log line, name or value', async () => {
    for (const query of ['coin=ZZ91', 'coin=ZZ91&coin=ZZ91', 'zz91=1&coin=BTC', 'coin=BTC&timeframe=zz91', 'zz91']) {
      await send('GET', 'get_trade_call', { query });
      await pay('GET', 'get_trade_call', { query });
    }
    expect(lines.filter((line) => line.includes('/a2mcp/get_trade_call')), 'the refusals are logged').toHaveLength(4);
    expect(lines.join('\n')).not.toMatch(/zz91/i);
  });
});

describe('AC2.7 — the page without the SDK in front', () => {
  it.each(TOOLS)("%s: the fallback carries the SDK's own terms, key for key", async (tool) => {
    const app = express();
    mountLiveRoutes(app, TOOLS, PAYTO);
    const base = await listen(app);
    const input = { ...example(tool), nothing: 1 };
    for (const method of BOTH) for (const sent of [{}, { input }]) {
      const [bare, gated] = [await send(method, tool, { ...sent, base }), await send(method, tool, sent)];
      expect(bare.status).toBe(402);
      expect(bare.page).toEqual(gated.page);
      expect(bare.body).toEqual(gated.body);
    }
    expect(spy.callTool).not.toHaveBeenCalled();
  });

  it('the stub answers the same page, marked as a stub', async () => {
    const base = await mounted({ OKX_AI_ENABLED: 'true' });
    for (const method of BOTH) {
      const stub = await send(method, 'get_trade_call', { base, input: { timeframe: '4h' } });
      const real = await send(method, 'get_trade_call', { input: { timeframe: '4h' } });
      const { payTo } = stub.page.accepts[0];
      const marked = (page: Page) => ({
        ...page, _stub: true, resource: { ...page.resource, description: `[STUB] ${page.resource.description}` }, accepts: [{ ...page.accepts[0], payTo }],
      });
      expect(payTo).toMatch(/^0xSTUB/);
      expect(stub.page).toEqual(marked(real.page));
      expect(stub.body).toEqual(marked(real.body));
    }
  });
});

/** The counts a test left, without their day. */
const counted = () => _pendingRefusalsForTest().map(({ day: _day, ...row }) => row);
/** One of them. No field holds who paid, from where, or what was sent. */
const refusal = (reason: string, parameter: string, value: string, count = 1, tool = 'get_trade_call') =>
  ({ reason, tool, parameter, value, keyed: false, callerKey: '<none>', count });
const BTC = { input: { coin: 'BTC' } };

describe('AC3.1 — a refused payment is one count', () => {
  it.each<[string, () => unknown, string | undefined, string]>([
    ['by its reason code', () => ({ isValid: false, invalidReason: 'insufficient_funds', payer: PAYER }), 'insufficient_funds', 'insufficient_funds'],
    ['by a sentence', () => ({ isValid: false, invalidReason: `${PAYER} has no funds` }), `${PAYER} has no funds`, '<other>'],
    ['without a reason', () => ({ isValid: false }), undefined, '<none>'],
    ['by an outage', outage, 'OKX verify failed: 500', '<other>'],
    ['though it is called a free test', () => ({ isValid: false, sampling: true }), undefined, '<none>'],
  ])('refused %s: the page is whole and gives the reason', async (_how, verify, reason, value) => {
    okx.verify = verify;
    for (const method of BOTH) {
      const { status, page, body } = await pay(method, 'get_trade_call', BTC);
      const unpaid = await send(method, 'get_trade_call', BTC);
      expect(status).toBe(402);
      expect([page.error, body.error]).toEqual([reason, reason]);
      expect([without(page, 'error'), without(body, 'error')]).toEqual([without(unpaid.page, 'error'), without(unpaid.body, 'error')]);
    }
    expect(counted()).toEqual([refusal('okx_verify_refused', 'payment', value, 2)]);
    expect(spy.callTool).not.toHaveBeenCalled();
  });

  it('a payment of other terms than ours counts too: OKX is not asked about it', async () => {
    const { status, page } = await pay('POST', 'get_trade_call', { ...BTC, payment: (ours) => ({ ...ours, accepted: { ...ours.accepted, amount: '1' } }) });
    expect([status, page.error, asked]).toEqual([402, 'No matching payment requirements', []]);
    expect(counted()).toEqual([refusal('okx_verify_refused', 'payment', '<other>')]);
  });

  it.each<[string, () => unknown, string]>([
    ['refused by its reason code', () => ({ success: false, status: 'failed', errorReason: 'insufficient_funds' }), 'insufficient_funds'],
    ['refused without a reason', () => ({ success: false }), '<none>'],
    ['timed out before it had a transaction', () => ({ success: false, status: 'timeout' }), 'timeout'],
    ['lost to an outage', outage, '<other>'],
  ])('a settle %s', async (_how, settle, value) => {
    okx.settle = settle;
    for (const method of BOTH) {
      const { status, body } = await pay(method, 'get_trade_call', BTC);
      expect([status, body, asked]).toEqual([402, {}, ['verify', 'settle']]);
    }
    expect(counted()).toEqual([refusal('okx_settle_failed', 'payment', value, 2)]);
  });

  // The name is ours or `<other>`. Every value a caller chose holds `zz91`.
  it.each([
    ['get_trade_call', 'timeframe=4h', 'coin'],
    ['get_trade_call', 'coin=BTC&timeframe=zz91', 'timeframe'],
    ['get_trade_call', 'timeframe=zz91', 'coin'],
    ['get_trade_call', 'coin=BTC&symbol=zz91', '<other>'],
    ['pre_trade_check', 'coin=BTC&side=long&sizeUsd=100&rules={"zz91":1}', 'rules'],
    ['pre_trade_check', 'coin=BTC&side=long&sizeUsd=zz91', 'sizeUsd'],
  ])('an input refused after a good payment: %s?%s', async (tool, query, parameter) => {
    expect((await pay('GET', tool, { query })).status).toBe(400);
    expect(counted()).toEqual([refusal('okx_input_refused', parameter, '<none>', 1, tool)]);
  });

  it('a body we could not read is an input refused, of no name', async () => {
    expect((await pay('POST', 'get_trade_call', { ...BTC, headers: { 'content-type': 'text/plain' } })).status).toBe(400);
    expect(counted()).toEqual([refusal('okx_input_refused', '<other>', '<none>')]);
  });

  it.each<[string, number, Page, string | null]>([
    ['a coin nobody lists', 404, { code: 'coin_not_listed', coin: 'ZZ91' }, 'coin'],
    ['a venue it does not price', 400, { code: 'venue_not_supported', requested: ['ZZ91'] }, 'exchanges'],
    ['a rule it names', 400, { code: 'invalid_parameter', param: 'rules.maxLeverage' }, 'rules'],
    ['an input we do not declare', 400, { code: 'invalid_parameter', param: 'zz91' }, '<other>'],
    ['something it does not name', 400, { code: 'zz91' }, '<other>'],
    ['no data, which is no fault of an input', 503, { code: 'data_unavailable' }, null],
  ])('a tool that refuses %s', async (_what, status, payload, parameter) => {
    spy.callTool.mockResolvedValueOnce({ ok: false, kind: 'refused', http: { status }, payload } as never);
    const answer = await pay('POST', 'pre_trade_check', { input: example('pre_trade_check') });
    expect([answer.status, answer.body, asked]).toEqual([status, payload, ['verify']]);
    expect(counted()).toEqual(parameter ? [refusal('okx_input_refused', parameter, '<none>', 1, 'pre_trade_check')] : []);
  });

  it("the tool is the route's, in any spelling, whatever the payment names", async () => {
    const other = { url: okxListing('scan_funding_arb')!.endpoint, description: 'scan_funding_arb', mimeType: 'application/json' };
    const sent: Sent = { path: '/A2MCP/Get_Trade_Call/', payment: (ours) => ({ ...ours, resource: other }) };
    await pay('GET', 'get_trade_call', sent);
    okx.settle = () => ({ success: false, errorReason: 'reverted' });
    await pay('GET', 'get_trade_call', { ...BTC, ...sent });
    okx.verify = () => ({ isValid: false, invalidReason: 'expired' });
    await pay('GET', 'get_trade_call', { ...BTC, ...sent });
    expect(counted()).toEqual([
      refusal('okx_input_refused', 'coin', '<none>'), refusal('okx_settle_failed', 'payment', 'reverted'), refusal('okx_verify_refused', 'payment', 'expired'),
    ]);
  });

  it('nothing else counts: no payment, one nobody can read, an answer paid for or sampled, a tool that failed, the stub', async () => {
    const statuses = [];
    for (const method of BOTH) {
      statuses.push((await send(method, 'get_trade_call', BTC)).status);
      statuses.push((await send(method, 'get_trade_call', { ...BTC, headers: { 'payment-signature': 'forged' } })).status);
      statuses.push((await pay(method, 'get_trade_call', BTC)).status);
    }
    okx.settle = () => ({ success: false, sampling: true });
    statuses.push((await pay('POST', 'get_trade_call', BTC)).status);
    spy.callTool.mockResolvedValueOnce({ ok: false, kind: 'threw', error: new Error('down') } as never);
    statuses.push((await pay('POST', 'get_trade_call', BTC)).status);
    const base = await mounted({ OKX_AI_ENABLED: 'true' });
    statuses.push((await send('POST', 'get_trade_call', { base, input: { timeframe: '4h' }, headers: { 'x-payment': 'any' } })).status);
    expect(statuses).toEqual([402, 402, 200, 402, 402, 200, 200, 500, 400]);
    expect(counted()).toEqual([]);
  });
});

describe('AC3.2 — a settle OKX is slow to confirm', () => {
  const silent = () => new Promise(() => {});
  const statusReads = () => asked.filter((endpoint) => endpoint === 'settle/status').length;
  const timedOut = (transaction: string) => () => ({ success: false, status: 'timeout', transaction, network: 'eip155:196' });
  /** OKX's own example of a transaction that is not in its records. */
  const NOT_FOUND = { success: false, errorReason: 'not_found', errorMessage: `Transaction not found for txHash: ${TX}`, payer: null, transaction: null, network: null, status: null };
  beforeEach(() => {
    // Sockets, and whatever else a request needs, stay on the real clock.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    okx.settle = timedOut(TX);
  });
  afterEach(() => { vi.useRealTimers(); });

  /** Pay, and stop where OKX has first been asked how that settle ended. */
  async function paying(method: Method, isAsked = () => statusReads() > 0): Promise<{ paid: Promise<Answer> }> {
    const paid = pay(method, 'get_trade_call', BTC);
    while (!isAsked()) await new Promise((resolve) => { setImmediate(resolve); });
    return { paid };
  }

  it.each(BOTH)('%s: confirmed after 8 seconds, the buyer gets the answer', async (method) => {
    let confirmed: Promise<unknown> | undefined;
    okx['settle/status'] = () => (confirmed ??= new Promise((resolve) => { setTimeout(() => resolve({ success: true, status: 'success' }), 8_000); }));
    const { paid } = await paying(method);
    await vi.advanceTimersByTimeAsync(8_000);
    const { status, body } = await paid;
    expect({ status, body }).toEqual({ status: 200, body: { tool: 'get_trade_signal', ran: true } });
    expect([statusReads(), counted()]).toEqual([3, []]);
  });

  it.each(BOTH)('%s: never confirmed, it is refused and counted after 10 seconds', async (method) => {
    okx['settle/status'] = silent;
    const { paid } = await paying(method);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(counted()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(counted()).toEqual([refusal('okx_settle_failed', 'payment', 'timeout')]);
    const { status, body } = await paid;
    expect({ status, body }).toEqual({ status: 402, body: {} });
    expect(statusReads()).toBe(4);
  });

  it.each([['transaction_reverted', 'transaction_reverted'], [undefined, '<none>']])('failed after all (%s), it is refused at once and counted by that reason', async (errorReason, value) => {
    okx['settle/status'] = () => ({ success: false, status: 'failed', errorReason });
    const { paid } = await paying('POST');
    expect((await paid).status).toBe(402);
    expect([statusReads(), counted()]).toEqual([1, [refusal('okx_settle_failed', 'payment', value)]]);
  });

  it.each<[string, unknown, number, Page, Page[]]>([
    ['confirmed', { success: true, status: 'success' }, 200, { tool: 'get_trade_signal', ran: true }, []],
    ['failed', { success: false, status: 'failed', errorReason: 'transaction_reverted' }, 402, {}, [refusal('okx_settle_failed', 'payment', 'transaction_reverted')]],
  ])('not in its records yet, then %s: the read at 3 seconds decides', async (_how, later, status, body, refusals) => {
    okx['settle/status'] = () => (statusReads() === 1 ? NOT_FOUND : later);
    const { paid } = await paying('POST');
    await vi.advanceTimersByTimeAsync(3_000);
    const answer = await paid;
    expect([answer.status, answer.body]).toEqual([status, body]);
    expect([statusReads(), counted()]).toEqual([2, refusals]);
  });

  it.each(BOTH)('%s: never in its records, it is refused and counted after the read at 9 seconds', async (method) => {
    okx['settle/status'] = () => NOT_FOUND;
    const { paid } = await paying(method);
    await vi.advanceTimersByTimeAsync(8_999);
    expect([statusReads(), counted()]).toEqual([3, []]);
    await vi.advanceTimersByTimeAsync(1);
    const { status, body } = await paid;
    expect({ status, body }).toEqual({ status: 402, body: {} });
    expect([statusReads(), counted()]).toEqual([4, [refusal('okx_settle_failed', 'payment', 'not_found')]]);
  });

  it.each(BOTH)('%s: a free test that reads the same is served at once', async (method) => {
    okx['settle/status'] = () => ({ success: false, status: 'failed' });
    for (const transaction of ['', TX]) for (const flag of [{ sampling: true }, { extensions: { sampling: true } }]) {
      okx.settle = () => ({ ...timedOut(transaction)(), ...flag });
      const { status, body } = await pay(method, 'get_trade_call', BTC);
      expect([status, body, asked]).toEqual([200, { tool: 'get_trade_signal', ran: true }, ['verify', 'settle']]);
    }
    expect(counted()).toEqual([]);
  });

  it('two buyers at once: each is counted by its own reason', async () => {
    const other = `0x${'cd'.repeat(32)}`;
    const reads: string[] = [];
    okx['settle/status'] = (tx) => {
      reads.push(tx);
      return tx === TX ? silent() : { success: false, status: 'failed', errorReason: 'transaction_reverted' };
    };
    const waiting = await paying('POST');
    okx.settle = timedOut(other);
    const failed = await paying('GET', () => reads.includes(other));
    expect((await failed.paid).status).toBe(402);
    await vi.advanceTimersByTimeAsync(10_000);
    expect((await waiting.paid).status).toBe(402);
    expect(counted()).toEqual([refusal('okx_settle_failed', 'payment', 'transaction_reverted'), refusal('okx_settle_failed', 'payment', 'timeout')]);
  });
});

describe("OKX's free test calls — one log line each", () => {
  const FREE = { success: false, sampling: true, transaction: '', network: 'eip155:196' };
  const SERVED = '[okx-a2mcp] sampling settle (okx.ai UA §7.7) — served free:';

  it("two calls, two lines: the route's tool, whether OKX named a transaction, whether the payment is marked as well", async () => {
    const base = await mounted(LIVE);
    lines.length = 0;
    const other = { url: okxListing('scan_funding_arb')!.endpoint, description: 'scan_funding_arb', mimeType: 'application/json' };
    okx.settle = () => FREE;
    const first = await pay('GET', 'get_trade_call', { base, ...BTC, path: '/A2MCP/Get_Trade_Call/', payment: (ours) => ({ ...ours, resource: other }) });
    okx.settle = () => ({ ...FREE, transaction: TX });
    const second = await pay('POST', 'pre_trade_check', { base, input: example('pre_trade_check'), payment: (ours) => ({ ...ours, sampling: true }) });
    expect([first.status, second.status, counted()]).toEqual([200, 200, []]);
    // Whole lines, and no others: no value, no wallet, no hash.
    expect(lines).toEqual([
      `${SERVED} tool=get_trade_call transaction=none sampling-in-payment=no; response keys: success,sampling,transaction,network`,
      `${SERVED} tool=pre_trade_check transaction=named sampling-in-payment=yes`,
    ]);
  });

  it.each<[string, Page, string]>([
    ['at its top, as false', { sampling: false }, 'yes'],
    ['under `extensions`', { extensions: { sampling: true } }, 'yes'],
    ['in a list', { extensions: { notes: [null, 1, { sampling: null }] } }, 'yes'],
    ['only in a text and in longer names', { extensions: { text: '{"sampling":true}', samplingRate: 1, resampling: 1 } }, 'no'],
  ])('a payment with the key %s', async (_where, more, marked) => {
    okx.settle = () => FREE;
    const { status } = await pay('POST', 'get_trade_call', { ...BTC, payment: (ours) => ({ ...ours, ...more }) });
    expect([status, lines.map((line) => /sampling-in-payment=(\w+)/.exec(line)?.[1])]).toEqual([200, [marked]]);
  });

  it("a payment's own key decides nothing: what OKX refuses is refused, and is no free test", async () => {
    okx.settle = () => ({ success: false, errorReason: 'insufficient_funds' });
    const { status } = await pay('POST', 'get_trade_call', { ...BTC, payment: (ours) => ({ ...ours, sampling: true, extensions: { sampling: true } }) });
    expect([status, lines]).toEqual([402, []]);
    expect(counted()).toEqual([refusal('okx_settle_failed', 'payment', 'insufficient_funds')]);
  });
});
