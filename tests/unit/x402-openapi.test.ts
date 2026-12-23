/**
 * OPS-X402-OPENAPI-W1 — `GET /openapi.json` is valid OpenAPI 3.1 and says exactly what the payment
 * pages say.
 *
 * Every check reads the file and the 402 pages as an agent does: over HTTP, from one booted mount.
 *
 * `tests/fixtures/openapi-3.1-schema-2025-09-15.json` is the OpenAPI Initiative's own schema for 3.1
 * documents, copied unchanged from https://spec.openapis.org/oas/3.1/schema/2025-09-15 (Apache-2.0).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import express from 'express';
import Ajv2020 from 'ajv/dist/2020';
import { getFeature, publicToolNames } from '../../src/lib/feature-registry.js';
import { PKG_VERSION } from '../../src/lib/pkg-version.js';
import { assertNoBazaarLeak } from '../../src/lib/x402-bazaar.js';

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });

/** Mr.1's words, 2026-12-23 (ARC-PAID-CHANNELS P2, section 6). A new public paid tool's title joins
 *  this list once he has approved it. */
const APPROVED = {
  title: 'AlgoVault paid tools',
  line: 'Trade verdicts, market scans and pre-trade checks for crypto perpetual futures. Pay per call in USDC through x402, with no signup or API key. Read-only: places no orders and holds no funds.',
  tools: {
    get_trade_signal: 'Composite Trade Call',
    scan_funding_arb: 'Funding Arbitrage Scanner',
    get_market_regime: 'Market Regime Classifier',
    scan_trade_calls: 'Market Scanner',
    pre_trade_check: 'Pre-Trade Check',
    get_support_resistance_zones: 'Support and Resistance Zones',
  },
};
const JSON_TYPE = 'application/json';
const LIVE_HOST = 'https://api.algovault.com';

interface Operation {
  operationId: string;
  summary: string;
  description: string;
  requestBody: { required: boolean; content: Record<string, { schema: { properties: Record<string, Record<string, unknown>> }; example: Record<string, unknown> }> };
  responses: Record<string, { description?: string; content?: Record<string, { example: Record<string, unknown> }> }>;
}
interface OpenApiFile {
  openapi: string;
  info: { title: string; description: string; version?: string };
  servers: Array<{ url: string }>;
  paths: Record<string, { post: Operation }>;
}
/** The decoded `payment-required` header. */
interface PaymentPage {
  resource: { url: string; description: string };
  extensions?: { bazaar: {
    info: { input: { body: unknown }; output: { example: unknown } };
    schema: { properties: { input: { properties: { body: unknown } } } };
  } };
}

const ENV_KEYS = ['X402_FACILITATOR', 'BAZAAR_DISCOVERABLE', 'CDP_API_KEY_ID', 'CDP_API_KEY_SECRET', 'X402_PUBLIC_BASE_URL', 'HOME', 'USERPROFILE', 'DATABASE_URL'];
const ORIG = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const setEnv = (env: Record<string, string | undefined>): void => {
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
};
const ON = { X402_FACILITATOR: 'cdp', BAZAAR_DISCOVERABLE: 'true', CDP_API_KEY_ID: 'test-id', CDP_API_KEY_SECRET: 'test-secret', X402_PUBLIC_BASE_URL: undefined };

let tempHome = '';
const servers: http.Server[] = [];

/** Boot the real mount. Modules are re-read, because the public host is fixed when they load. */
async function boot(env: Record<string, string | undefined>): Promise<{ base: string; mounted: string[] }> {
  setEnv({ ...ON, ...env });
  vi.resetModules();
  const { mountX402HttpRoutes } = await import('../../src/lib/x402-http-routes.js');
  const app = express();
  const mounted = mountX402HttpRoutes(app);
  const server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, mounted };
}

/** Every mounted payment page, by its path. */
async function readPages(base: string, mounted: string[]): Promise<Map<string, PaymentPage>> {
  const pages = new Map<string, PaymentPage>();
  for (const route of mounted) {
    const res = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': JSON_TYPE }, body: '{}' });
    expect(res.status, route).toBe(402);
    pages.set(route, JSON.parse(Buffer.from(res.headers.get('payment-required')!, 'base64').toString('utf8')));
  }
  return pages;
}

/** Where the file and the payment pages differ, as `<path>: <field>`. A field the file lacks differs. */
function differences(file: OpenApiFile, pages: Map<string, PaymentPage>): string[] {
  const out: string[] = [];
  for (const [route, { post }] of Object.entries(file.paths)) {
    const page = pages.get(route);
    const input = post.requestBody.content[JSON_TYPE];
    const pairs: Record<string, [unknown, unknown]> = {
      url: [file.servers[0].url + route, page?.resource.url],
      description: [post.description, page?.resource.description],
      schema: [input.schema, page?.extensions?.bazaar.schema.properties.input.properties.body],
      example: [input.example, page?.extensions?.bazaar.info.input.body],
      'output example': [post.responses['200'].content?.[JSON_TYPE].example, page?.extensions?.bazaar.info.output.example],
    };
    for (const [field, [inFile, onPage]] of Object.entries(pairs)) {
      if (inFile === undefined || !isDeepStrictEqual(inFile, onPage)) out.push(`${route}: ${field}`);
    }
  }
  return out;
}

/** The official schema. ajv can't follow its `$dynamicRef: "#meta"`; the only `meta` anchor is
 *  `$defs/schema`, so a plain `$ref` there means the same. */
function officialSchemaErrors(file: unknown): string[] {
  const text = fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'openapi-3.1-schema-2025-09-15.json'), 'utf8');
  const schema = JSON.parse(text.replaceAll('"$dynamicRef": "#meta"', '"$ref": "#/$defs/schema"'));
  const validate = new Ajv2020({ strict: false, validateFormats: false, allErrors: true }).compile(schema);
  return validate(file) ? [] : validate.errors!.map((e) => `${e.instancePath} ${e.message}`);
}

const SIGNAL = '/x402/get_trade_signal';
let file: OpenApiFile;
let pages: Map<string, PaymentPage>;
let mounted: string[];
let response: Response;

beforeAll(async () => {
  tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'cqs-x402openapi-'));
  setEnv({ DATABASE_URL: undefined, HOME: tempHome, USERPROFILE: tempHome });
  const live = await boot({});
  mounted = live.mounted;
  response = await fetch(`${live.base}/openapi.json`);
  expect(response.status).toBe(200);
  file = await response.json() as OpenApiFile;
  pages = await readPages(live.base, mounted);
});

afterEach(() => setEnv(ON));

afterAll(async () => {
  for (const s of servers) await new Promise<void>((r) => { s.close(() => r()); });
  setEnv(ORIG);
  try { fs.rmSync(tempHome, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe('/openapi.json — valid OpenAPI 3.1', () => {
  it('passes the official 3.1 schema', () => {
    expect(officialSchemaErrors(file)).toEqual([]);
  });

  it.each<[string, (copy: OpenApiFile) => void]>([
    ['without info.version', (c) => { delete c.info.version; }],
    ['with a response that has no description', (c) => { delete c.paths[SIGNAL].post.responses['402'].description; }],
    ['with an unknown operation key', (c) => { (c.paths[SIGNAL].post as unknown as Record<string, unknown>).price = '0.02'; }],
    ['with a path that lacks its slash', (c) => { c.paths[SIGNAL.slice(1)] = c.paths[SIGNAL]; }],
  ])('…and that schema refuses a copy %s', (_name, breakIt) => {
    const copy = structuredClone(file);
    breakIt(copy);
    expect(officialSchemaErrors(copy)).not.toEqual([]);
  });
});

describe('/openapi.json — equals the payment pages', () => {
  it('has the pages\' URL, description, input schema, example and output example', () => {
    expect(file.servers).toEqual([{ url: LIVE_HOST }]);
    expect(differences(file, pages)).toEqual([]);
  });

  it.each<[string, (copy: OpenApiFile) => void]>([
    ['schema', (c) => { c.paths[SIGNAL].post.requestBody.content[JSON_TYPE].schema.properties.coin.maxLength = 21; }],
    ['example', (c) => { c.paths[SIGNAL].post.requestBody.content[JSON_TYPE].example.coin = 'ETH'; }],
    ['output example', (c) => { c.paths[SIGNAL].post.responses['200'].content![JSON_TYPE].example.call = 'HOLD'; }],
    ['description', (c) => { c.paths[SIGNAL].post.description += '.'; }],
  ])('…and a copy with one changed %s is caught', (field, change) => {
    const copy = structuredClone(file);
    change(copy);
    expect(differences(copy, pages)).toEqual([`${SIGNAL}: ${field}`]);
  });

  it('…and a changed public host moves the file and the pages together', async () => {
    const host = 'https://x402.staging.test';
    const staging = await boot({ X402_PUBLIC_BASE_URL: host });
    const stagingFile = await (await fetch(`${staging.base}/openapi.json`)).json() as OpenApiFile;
    expect(stagingFile.servers).toEqual([{ url: host }]);
    expect(differences(stagingFile, await readPages(staging.base, staging.mounted))).toEqual([]);
    expect(differences(stagingFile, pages)).toEqual(Object.keys(file.paths).map((p) => `${p}: url`));
  });
});

describe('/openapi.json — exactly the public paid tools', () => {
  it('has one path per public tool the registry sells over x402', () => {
    const sold = publicToolNames().filter((name) => getFeature(name)!.channels.httpX402);
    expect(sold.length).toBeGreaterThan(0);
    const inFile = Object.keys(file.paths).map((p) => getFeature(p.replace('/x402/', ''))!.name);
    expect(inFile.sort()).toEqual(sold.sort());
  });

  it('leaves out the equity tools and the unlisted alias, which are mounted', () => {
    for (const route of ['/x402/get_equity_call', '/x402/get_equity_regime', '/x402/get_trade_call']) {
      expect(mounted).toContain(route);
      expect(file.paths).not.toHaveProperty([route]);
    }
  });
});

describe('/openapi.json — only approved words', () => {
  it('has the approved titles and line, the tools\' own texts, and nothing else', () => {
    const { paths, ...top } = file;
    expect(top).toEqual({
      openapi: '3.1.0',
      info: { title: APPROVED.title, description: APPROVED.line, version: PKG_VERSION },
      servers: [{ url: LIVE_HOST }],
    });
    expect(Object.fromEntries(Object.values(paths).map(({ post }) => [post.operationId, post.summary]))).toEqual(APPROVED.tools);
    for (const [route, item] of Object.entries(paths)) {
      expect(item).toEqual({
        post: {
          operationId: route.replace('/x402/', ''),
          summary: expect.any(String),
          description: pages.get(route)!.resource.description,
          requestBody: { required: true, content: { [JSON_TYPE]: { schema: expect.any(Object), example: expect.any(Object) } } },
          responses: {
            200: { description: 'OK', content: { [JSON_TYPE]: { example: expect.any(Object) } } },
            400: { description: 'Bad Request' },
            402: { description: 'Payment Required' },
          },
        },
      });
    }
    expect(() => assertNoBazaarLeak(file, 'openapi.json')).not.toThrow();
  });
});

describe('/openapi.json — the route', () => {
  it('is JSON, cached for five minutes', () => {
    expect(response.headers.get('content-type')).toMatch(/^application\/json/);
    expect(response.headers.get('cache-control')).toBe('public, max-age=300');
  });

  it('is not in the returned list, which counts the paid routes', () => {
    expect(mounted).toHaveLength(9);
    expect(mounted).not.toContain('/openapi.json');
  });

  it.each([
    ['legacy facilitator', { X402_FACILITATOR: 'legacy', BAZAAR_DISCOVERABLE: 'false' }],
    ['not discoverable', { BAZAAR_DISCOVERABLE: 'false' }],
  ])('is a 404 with discovery off (%s)', async (_name, env) => {
    const off = await boot(env);
    expect(off.mounted).toEqual([]);
    expect((await fetch(`${off.base}/openapi.json`)).status).toBe(404);
  });
});
