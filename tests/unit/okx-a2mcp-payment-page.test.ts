/**
 * OPS-A2MCP-PAYMENT-PAGE-W1 CH2 — an okx.ai route has one payment page, payable on GET and POST.
 *
 * The real mount, over an OKX facilitator faked at `fetch`. `callTool` is a spy: what a paid request hands the tool is
 * compared field for field, and a tool that ran unpaid is a recorded call. The ledger row and the check log of a paid GET
 * are in okx-a2mcp-pre-trade-check.test.ts, which has a database.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express, { type Express } from 'express';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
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
const okx = { ready: true };
async function fakeFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  if (!String(url).startsWith(OKX_API)) return realFetch(url, init);
  const endpoint = String(url).slice(OKX_API.length);
  asked.push(endpoint);
  if (endpoint === 'supported') return okx.ready ? Response.json({ data: SUPPORTED }) : new Response('{}', { status: 401 });
  if (endpoint === 'verify') return Response.json({ data: { isValid: true, payer: PAYER } });
  return Response.json({ data: { success: true, status: 'success', transaction: `0x${'ab'.repeat(32)}`, network: 'eip155:196', payer: PAYER } });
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
  headers?: Record<string, string>;
  /** The path, in place of the tool's own. */
  path?: string;
  base?: string;
}
interface Answer { status: number; headers: Headers; header: string; page: Page; body: Page; text: string }

async function send(method: string, tool: string, { input, query, headers = {}, path = `/a2mcp/${tool}`, base = live }: Sent = {}): Promise<Answer> {
  const asText = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));
  const inQuery = query ?? (method !== 'POST' && input ? String(new URLSearchParams(Object.entries(input).map(([name, value]) => [name, asText(value)]))) : '');
  const inBody = method === 'POST' && input ? { headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(input) } : { headers };
  const res = await realFetch(`${base}${path}${inQuery && `?${inQuery}`}`, { method, ...inBody });
  const text = await res.text();
  const header = res.headers.get('payment-required') ?? '';
  let body: Page = {};
  try { body = JSON.parse(text); } catch { /* no JSON: an empty page fails whatever reads it */ }
  return { status: res.status, headers: res.headers, header, page: header ? decodePaymentRequiredHeader(header) as Page : {}, body, text };
}

/** Pay the terms on the route's own page. */
async function pay(method: Method, tool: string, sent: Sent = {}): Promise<Answer> {
  const { page } = await send(method, tool);
  const signature = encodePaymentSignatureHeader({
    x402Version: 2, resource: page.resource, accepted: page.accepts[0],
    payload: {
      signature: `0x${'11'.repeat(65)}`,
      authorization: { from: PAYER, to: PAYTO, value: page.accepts[0].amount, validAfter: '0', validBefore: '99999999999', nonce: `0x${randomBytes(32).toString('hex')}` },
    },
  } as never);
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
  okx.ready = true;
  spy.callTool.mockClear();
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
    okx.ready = false;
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
