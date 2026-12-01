/**
 * OPS-AUDIT-REMEDIATION-HIGH-W3 CH2 — SEC-02 at its source: ONE coin identity.
 *
 * THE DEFECT (vault audits/SECURITY-AUDIT-MONTHLY-W3, verdict V2). `get_market_regime` took any string of
 * ≤ 20 chars as `coin`. An anonymous caller's `<img src onerror=…>` reached `request_log.asset` verbatim
 * (the error path logs the raw input), ranked into `/analytics` topAssets and ran in the admin
 * `/dashboard`. The renderer half is closed by the escaping gate (function-rendered-escaping.test.ts);
 * this file closes the WRITER half: a value that is not a coin never becomes one.
 *
 * WHAT IS PINNED.
 *   - AC 2.2: `COIN_RE` accepts every symbol the 14 adapter alias tables name (keys AND venue-side
 *     values, read from source so a new table is covered without editing this file), the R0.4
 *     production charset bounds, mixed-case Hyperliquid names and dotted/dashed equity tickers; it
 *     refuses markup, quotes, backticks and whitespace.
 *   - Every coin/asset parameter on the served tools/list carries `pattern: COIN_RE.source`, found by
 *     NAME (`coin`, `coins`, `symbol`, `asset`) so a coin parameter added later is covered too; the same
 *     holds for every Bazaar REST twin, which is also the REST input validator (Ajv over this schema).
 *   - AC 2.1 (in process): an anonymous `get_market_regime` with an `<img onerror>` coin is an
 *     invalid-params refusal and writes no request_log row.
 *   - The writer: `logRequest` stores `asset` only when it is a coin identity, else `<invalid>`.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const db = vi.hoisted(() => ({ inserts: [] as unknown[][] }));

vi.mock('../../src/lib/performance-db.js', async (orig) => ({
  ...(await orig<typeof import('../../src/lib/performance-db.js')>()),
  dbRun: (sql: string, ...params: unknown[]) => {
    if (/INSERT INTO request_log/.test(sql)) db.inserts.push(params);
  },
  dbQuery: async () => [],
}));

import { COIN_RE, INVALID_ASSET, assetForLog } from '../../src/lib/coin-identity.js';
import { logRequest } from '../../src/lib/analytics.js';
import { BAZAAR_ROUTES } from '../../src/lib/x402-bazaar.js';
import { validateToolInput, type HttpTool } from '../../src/lib/x402-http-routes.js';

const ROOT = resolve(__dirname, '../..');
const MARKUP_COIN = '<img src onerror=a>'; // 19 chars: inside the pre-wave max(20), so only the pattern refuses it

/** Every key (bare or quoted) and value of each adapter's `TRADFI_ALIASES = { KEY: 'value', … }` block. */
function aliasSymbols(): { file: string; symbols: string[] }[] {
  const dir = join(ROOT, 'src/lib/adapters');
  const out: { file: string; symbols: string[] }[] = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
    const src = readFileSync(join(dir, f), 'utf8');
    const m = /TRADFI_ALIASES\s*:\s*Record<string,\s*string>\s*=\s*\{([\s\S]*?)\n\};/.exec(src);
    if (!m) continue;
    const body = m[1].replace(/\/\/[^\n]*/g, '');
    const symbols = [...body.matchAll(/(?:['"]([^'"]+)['"]|([A-Za-z0-9_]+))\s*:\s*['"]([^'"]+)['"]/g)].flatMap((x) => [x[1] ?? x[2], x[3]]);
    out.push({ file: f, symbols });
  }
  return out;
}

describe('AC 2.2 — COIN_RE is the one coin identity', () => {
  it('accepts every alias-table symbol (keys and venue-side values) across all 14 adapters', () => {
    const tables = aliasSymbols();
    expect(tables.length, 'the 14 adapter alias tables were found').toBe(14);
    const all = tables.flatMap((t) => t.symbols.map((s) => ({ file: t.file, s })));
    expect(all.length, 'R0.3 counted 59 pairs = 118 symbols').toBeGreaterThanOrEqual(118);
    expect(all.filter(({ s }) => !COIN_RE.test(s))).toEqual([]);
  });

  it('accepts the R0.4 production bounds and the mixed-case / dotted shapes the venues serve', () => {
    // R0.4 (vault r0-assets.md): 614 distinct assets, all ^[A-Z0-9]{1,13}$, longest CSOPSKHYNIX2L.
    for (const s of ['A', 'BTC', '1INCH', '1000PEPE', 'CSOPSKHYNIX2L', 'kPEPE', 'BRK.B', 'BRK-B', 'xpt', 'XAU']) {
      expect(COIN_RE.test(s), s).toBe(true);
    }
  });

  it('refuses markup, quotes, backticks, whitespace, empty and over-long values', () => {
    for (const s of ['<', '>', '"', "'", '`', 'BTC<', 'B"TC', "B'TC", 'B`TC', 'BTC ', ' BTC', 'B\tTC', 'B\nTC', '', '.BTC', '-BTC', 'A'.repeat(33), MARKUP_COIN, 'xyz:GOLD']) {
      expect(COIN_RE.test(s), JSON.stringify(s)).toBe(false);
    }
  });
});

describe('the writer — request_log.asset holds a coin identity or the fixed token', () => {
  beforeEach(() => { db.inserts = []; });

  it('assetForLog: a coin passes through, nothing stays nothing, anything else is <invalid>', () => {
    expect(assetForLog('BTC')).toBe('BTC');
    expect(assetForLog('kPEPE')).toBe('kPEPE');
    expect(assetForLog(undefined)).toBeNull();
    expect(assetForLog('')).toBeNull();
    expect(assetForLog(MARKUP_COIN)).toBe(INVALID_ASSET);
    expect(INVALID_ASSET).toBe('<invalid>');
  });

  it('logRequest stores <invalid> for a markup asset and the coin itself otherwise (column 4)', () => {
    logRequest({ toolName: 'get_market_regime', asset: MARKUP_COIN, licenseTier: 'free', responseTimeMs: 1 });
    logRequest({ toolName: 'get_market_regime', asset: 'ETH', licenseTier: 'free', responseTimeMs: 1 });
    logRequest({ toolName: 'scan_funding_arb', licenseTier: 'free', responseTimeMs: 1 });
    expect(db.inserts.map((p) => p[3])).toEqual([INVALID_ASSET, 'ETH', null]);
  });
});

type Schema = { type?: string; pattern?: string; items?: Schema; properties?: Record<string, Schema> };
const COIN_PARAM_NAMES = new Set(['coin', 'coins', 'symbol', 'asset']);
/** [tool, param, pattern-or-undefined] for every coin-named property (array items included). */
function coinParams(tools: { name: string; inputSchema: Schema }[]): [string, string, string | undefined][] {
  const out: [string, string, string | undefined][] = [];
  for (const t of tools) {
    for (const [k, p] of Object.entries(t.inputSchema.properties ?? {})) {
      if (!COIN_PARAM_NAMES.has(k)) continue;
      out.push([t.name, k, p.type === 'array' ? p.items?.pattern : p.pattern]);
    }
  }
  return out;
}

let mcp: { client: { close(): Promise<void>; callTool(a: unknown): Promise<unknown>; listTools(): Promise<{ tools: { name: string; inputSchema: Schema }[] }> }; server: { close(): Promise<void> } };

describe('every coin/asset parameter carries the pattern — MCP tools/list and the REST twins', () => {
  beforeAll(async () => {
    const { createSandboxServer } = await import('../../src/index.js');
    const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
    const server = createSandboxServer();
    const client = new Client({ name: 'coin-identity', version: '0.0.0' });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    await server.connect(serverT);
    await client.connect(clientT);
    mcp = { client: client as never, server: server as never };
  }, 60_000);
  afterAll(async () => {
    await mcp.client.close();
    await mcp.server.close();
  });

  it('tools/list: every served coin-named parameter has pattern === COIN_RE.source (vacuity: the 5 served ones are present)', async () => {
    const params = coinParams((await mcp.client.listTools()).tools);
    const names = params.map(([t, k]) => `${t}.${k}`);
    for (const known of ['get_trade_call.coin', 'get_market_regime.coin', 'get_support_resistance_zones.coin', 'pre_trade_check.coin', 'scan_market_regimes.coins']) {
      expect(names, known).toContain(known);
    }
    expect(params.filter(([, , pat]) => pat !== COIN_RE.source)).toEqual([]);
  });

  it('source: every coin-named zod declaration in src/** is `.regex(COIN_RE)` — registered-but-unserved tools (equity) included', () => {
    const walk = (dir: string): string[] => readdirSync(join(ROOT, dir), { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : e.name.endsWith('.ts') ? [`${dir}/${e.name}`] : []));
    const decls: { file: string; line: string }[] = [];
    for (const f of walk('src')) {
      for (const line of readFileSync(join(ROOT, f), 'utf8').split('\n')) {
        if (/^\s*\{?\s*(coin|coins|symbol|asset)\s*:\s*z\./.test(line)) decls.push({ file: f, line: line.trim() });
      }
    }
    expect(decls.length, 'the 7 coin/asset zod declarations (equity symbol ×2 included)').toBeGreaterThanOrEqual(7);
    expect(decls.filter((d) => !d.line.includes('.regex(COIN_RE)'))).toEqual([]);
  });

  it('Bazaar REST twins (the REST validator): every coin-named property has the same pattern', () => {
    const twins = Object.values(BAZAAR_ROUTES).map((r) => ({ name: r.toolName, inputSchema: r.inputSchema as Schema }));
    const params = coinParams(twins);
    expect(params.length, 'the coin/symbol twins were found').toBeGreaterThanOrEqual(6);
    expect(params.filter(([, , pat]) => pat !== COIN_RE.source)).toEqual([]);
  });

  it('AC 2.1 REST half: the shared REST validator refuses an <img onerror> coin on every twin AT the coin path, by pattern, and accepts BTC there', () => {
    // validateToolInput is the ONE input gate of /x402/<tool> and /a2mcp/<tool> (x402-http-routes.ts). The
    // loopback harness cannot reach the twins (they mount only with the x402 rail flags), so this is where
    // the REST half is exercised. Ajv runs with allErrors, so a missing sibling never hides the coin error.
    type AjvError = { instancePath: string; keyword: string };
    const atPath = (r: ReturnType<typeof validateToolInput>, path: string): string[] =>
      r.ok || r.rejection.kind !== 'invalid_input' ? [] : (r.rejection.errors as AjvError[]).filter((e) => e.instancePath === path).map((e) => e.keyword);
    let checked = 0;
    for (const [tool, route] of Object.entries(BAZAAR_ROUTES)) {
      for (const [, param] of coinParams([{ name: tool, inputSchema: route.inputSchema as Schema }])) {
        const isArray = (route.inputSchema as Schema).properties?.[param]?.type === 'array';
        const path = isArray ? `/${param}/0` : `/${param}`;
        const markup = validateToolInput(tool as HttpTool, { [param]: isArray ? [MARKUP_COIN] : MARKUP_COIN }, { 'content-type': 'application/json' });
        const coin = validateToolInput(tool as HttpTool, { [param]: isArray ? ['BTC'] : 'BTC' }, { 'content-type': 'application/json' });
        expect(markup.ok, `${tool}.${param} refuses markup`).toBe(false);
        // `pattern` must be among the refusals there (a short twin, e.g. an equity `symbol`, adds maxLength).
        expect(atPath(markup, path), `${tool}.${param} refused at ${path} by pattern`).toContain('pattern');
        expect(atPath(coin, path), `${tool}.${param} accepts BTC at ${path}`).toEqual([]);
        checked++;
      }
    }
    expect(checked, 'the coin/symbol twin parameters were exercised').toBeGreaterThanOrEqual(6);
  });

  it('AC 2.1 in process: an anonymous get_market_regime with an <img onerror> coin is refused as invalid params, and no request_log row is written', async () => {
    db.inserts = [];
    const r = (await mcp.client.callTool({ name: 'get_market_regime', arguments: { coin: MARKUP_COIN } })) as { isError?: boolean; content: { text: string }[] };
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/^MCP error -32602: Input validation error: Invalid arguments for tool get_market_regime:/);
    expect(db.inserts).toEqual([]);
  });
});
