/**
 * GROWTH-METER-EXACT-RANGE-W1 — the caller's full address is read ONCE at ingress, kept as a yes/no,
 * and gone (R1, R2, R5 a–c).
 *
 * Token map (the wave's gate):
 *   STRIP       — describe blocks "STRIP …"
 *   FAIL_CLOSED — describe blocks "FAIL_CLOSED …"
 *   NO_STORE    — describe block  "NO_STORE …"
 * Driven through a real Express app on a real socket with the real middleware, so every assertion is
 * on what a downstream handler — or the MCP SDK, which builds its Headers from rawHeaders — can still
 * see, never on a helper alone. Test values are snapshot prefixes and RFC 5737 addresses only.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import ts from 'typescript';
import express from 'express';

const funnel = vi.hoisted(() => {
  process.env.ALGOVAULT_IP_HASH_KEY ??= 'a'.repeat(64);
  return [] as Array<Record<string, unknown>>;
});
vi.mock('../../src/lib/performance-db.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/performance-db.js')>();
  return { ...actual, recordFunnelEvent: (e: Record<string, unknown>) => { funnel.push(e); } };
});

import { stripEdgeClient, edgeExact } from '../../src/lib/edge-client.js';
import { chatgptExactMatch } from '../../src/lib/platform-egress.js';
import { resolveCallerPrincipal, meterBucketId } from '../../src/lib/caller-principal.js';
import { clientIp } from '../../src/lib/client-ip.js';
import { checkQuota, trackCall, requestContext, _resetCallTrackersForTest } from '../../src/lib/license.js';
import { hashIp, hashPlatformId, initAnalytics, logRequest } from '../../src/lib/analytics.js';
import { closeDb, dbQuery } from '../../src/lib/performance-db.js';
import { FREE_KEYLESS_MONTHLY_CALLS_RULED } from '../../src/lib/plans.js';
import type { LicenseInfo } from '../../src/types.js';
import { stripComments } from '../../scripts/lib/strip-comments.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const code = (rel: string): string => stripComments(read(rel), rel);

const HEADER = 'x-av-edge-client';
// As Caddy delivers them: X-Forwarded-For carries the /24-masked CF-Connecting-IP (trust proxy 1 → req.ip).
const PARTIAL_24 = '20.170.184.0';    // the snapshot covers it only partly: /28s at .16 .32 .48 .64 .80
const EDGE_IN = '20.170.184.17';      // inside 20.170.184.16/28
const EDGE_OUT = '20.170.184.5';      // the same /24, inside no published prefix
const PARTIAL_24_B = '74.7.36.0';     // another partly-covered /24
const WHOLE_24 = '9.129.7.0';         // inside 9.129.0.0/16
const NONE_24 = '198.51.100.0';       // RFC 5737
const OPENAI_UA = 'openai-mcp/1.0.0';
const SUBJECT = 'v1/subj-EDGE-5a1c';
const N = FREE_KEYLESS_MONTHLY_CALLS_RULED;

const anonymous: LicenseInfo = { tier: 'free', key: null, outcome: 'ABSENT', anonymous: true };

function toolCall(subject: string | null): string {
  const params: Record<string, unknown> = { name: 'get_trade_call', arguments: { coin: 'BTC' } };
  if (subject !== null) params._meta = { 'openai/subject': subject };
  return JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params });
}

/** An Express app as index.ts builds it: trust proxy 1, then the strip, then whatever the test routes. */
async function serve(mount: (app: express.Express) => void, strip: express.RequestHandler | null) {
  const app = express();
  app.set('trust proxy', 1);
  if (strip) app.use(strip);
  mount(app);
  const server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const port = (server.address() as AddressInfo).port;
  return { port, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

function call(port: number, headers: http.OutgoingHttpHeaders, body?: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/mcp', method: body === undefined ? 'GET' : 'POST', headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/** What a downstream handler can still see of the header, as booleans — never the value. */
const views = (app: express.Express) => app.all('*', (req, res) => {
  const names = req.rawHeaders.filter((_, i) => i % 2 === 0).map((n) => n.toLowerCase());
  res.json({
    headers: Object.prototype.hasOwnProperty.call(req.headers, HEADER),
    distinct: Object.prototype.hasOwnProperty.call(req.headersDistinct, HEADER),
    raw: names.includes(HEADER),
    get: req.get(HEADER) !== undefined,
    other: req.headers['x-other'] === 'kept' && names.includes('x-other'),
    names,
    exact: edgeExact(req),
  });
});

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('STRIP — the header is gone from every view of the request, in every mode', () => {
  for (const [label, env, exact] of [
    ['METER_PRINCIPAL=ip', { METER_PRINCIPAL: 'ip' }, false],
    ['METER_PRINCIPAL=observe', { METER_PRINCIPAL: 'observe' }, true],
    ['METER_PRINCIPAL=platform', { METER_PRINCIPAL: 'platform' }, true],
    ['METER_PRINCIPAL unset (the observe default)', {}, true],
    ['METER_PRINCIPAL unknown (fail-safe ip)', { METER_PRINCIPAL: 'bogus' }, false],
  ] as const) {
    it(`${label}: stripped from headers, headersDistinct, rawHeaders and req.get(); derived only when not ip`, async () => {
      const s = await serve(views, stripEdgeClient(env));
      try {
        for (const name of ['X-AV-Edge-Client', 'x-av-edge-client', 'X-Av-Edge-Client', 'X-AV-EDGE-CLIENT']) {
          const r = await call(s.port, { 'X-Forwarded-For': PARTIAL_24, [name]: EDGE_IN, 'X-Other': 'kept' });
          expect(r.status, name).toBe(200);
          expect(JSON.parse(r.text), name).toMatchObject({ headers: false, distinct: false, raw: false, get: false, other: true, exact });
          expect(r.text).not.toContain(EDGE_IN);
        }
      } finally { await s.close(); }
    });
  }

  it('two header lines are both stripped (and the joined value never derives)', async () => {
    const s = await serve(views, stripEdgeClient({ METER_PRINCIPAL: 'observe' }));
    try {
      const r = await call(s.port, { 'X-Forwarded-For': PARTIAL_24, 'X-AV-Edge-Client': [EDGE_IN, EDGE_IN], 'X-Other': 'kept' });
      expect(JSON.parse(r.text)).toMatchObject({ headers: false, distinct: false, raw: false, get: false, other: true, exact: false });
    } finally { await s.close(); }
  });

  it('without the header nothing else changes: the same header names reach the handler as with no middleware', async () => {
    const withStrip = await serve(views, stripEdgeClient({ METER_PRINCIPAL: 'observe' }));
    const without = await serve(views, null);
    try {
      const h = { 'X-Forwarded-For': PARTIAL_24, 'X-Other': 'kept', 'User-Agent': OPENAI_UA };
      const a = JSON.parse((await call(withStrip.port, h)).text);
      const b = JSON.parse((await call(without.port, h)).text);
      expect(a.names).toEqual(b.names);
      expect(a).toMatchObject({ other: true, exact: false });
    } finally { await withStrip.close(); await without.close(); }
  });

  it('never logs: no console call and no stdout/stderr write while it runs', async () => {
    const seen: string[] = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { seen.push(a.map(String).join(' ')); });
    }
    vi.spyOn(process.stdout, 'write').mockImplementation((c: unknown) => { seen.push(String(c)); return true; });
    vi.spyOn(process.stderr, 'write').mockImplementation((c: unknown) => { seen.push(String(c)); return true; });
    const s = await serve(views, stripEdgeClient({ METER_PRINCIPAL: 'observe' }));
    try {
      for (const v of [EDGE_IN, EDGE_OUT, '-', '2001:db8::1', 'garbage']) await call(s.port, { 'X-Forwarded-For': PARTIAL_24, 'X-AV-Edge-Client': v });
    } finally { await s.close(); }
    expect(seen).toEqual([]);
  });

  it('never throws: a request whose views throw still reaches next(), rawHeaders stripped, verdict false', () => {
    const rawHeaders = ['Host', 'x', 'X-AV-Edge-Client', EDGE_IN, 'X-Other', 'kept'];
    const hostile = {
      get headers(): never { throw new Error('boom'); },
      get headersDistinct(): never { throw new Error('boom'); },
      rawHeaders,
      ip: PARTIAL_24,
    } as unknown as express.Request;
    const nexts: unknown[] = [];
    expect(() => stripEdgeClient({ METER_PRINCIPAL: 'observe' })(hostile, {} as express.Response, (e?: unknown) => { nexts.push(e); })).not.toThrow();
    expect(nexts).toEqual([undefined]);
    expect(rawHeaders).toEqual(['Host', 'x', 'X-Other', 'kept']);
    expect(edgeExact(hostile)).toBe(false);
    expect(edgeExact({})).toBe(false);
  });

  it('edge-client.ts writes nothing anywhere: no console, stream, log, funnel or DB call in its source', () => {
    const src = code('src/lib/edge-client.ts');
    expect(src).not.toMatch(/\bconsole\.|process\.std(out|err)|\blogRequest\b|\brecordFunnelEvent\b|\bdb(Run|Exec|Query)\b|\bfs\./);
  });
});

// ── the mount: directly after refuseEncodedBodiesFromEnv() (Plan-Mode ruling Q1) ─────────────────

const parse = (file: string, text: string) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
const mentionsApp = (node: ts.Node): boolean => {
  let hit = false;
  const visit = (n: ts.Node): void => {
    if (hit) return;
    if (ts.isIdentifier(n) && n.text === 'app') { hit = true; return; }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return hit;
};
const isAppSet = (s: ts.Statement): boolean =>
  ts.isExpressionStatement(s) && ts.isCallExpression(s.expression) && ts.isPropertyAccessExpression(s.expression.expression)
  && ts.isIdentifier(s.expression.expression.expression) && s.expression.expression.expression.text === 'app'
  && s.expression.expression.name.text === 'set';
/** `app.use(<name>())` with nothing else in it. */
const isBareMount = (s: ts.Statement, name: string): boolean => {
  if (!(ts.isExpressionStatement(s) && ts.isCallExpression(s.expression))) return false;
  const callee = s.expression.expression;
  if (!(ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'app' && callee.name.text === 'use')) return false;
  const [arg, ...rest] = s.expression.arguments;
  return rest.length === 0 && arg !== undefined && ts.isCallExpression(arg) && ts.isIdentifier(arg.expression)
    && arg.expression.text === name && arg.arguments.length === 0;
};

/**
 * Null when, after `const app = express()` (settings writes aside), the first statement to use `app`
 * is `app.use(refuseEncodedBodiesFromEnv())` and the second is `app.use(stripEdgeClient())`;
 * otherwise what is wrong.
 */
function stripMountViolation(file: string, text: string): string | null {
  const sf = parse(file, text);
  let found: string | null = 'no `const app = express()` found';
  const visit = (node: ts.Node): void => {
    if (!(ts.isSourceFile(node) || ts.isBlock(node))) { ts.forEachChild(node, visit); return; }
    const stmts = node.statements;
    const at = stmts.findIndex((s) => ts.isVariableStatement(s) && s.declarationList.declarations.some((d) =>
      ts.isIdentifier(d.name) && d.name.text === 'app' && d.initializer !== undefined
      && ts.isCallExpression(d.initializer) && ts.isIdentifier(d.initializer.expression) && d.initializer.expression.text === 'express'));
    if (at === -1) { ts.forEachChild(node, visit); return; }
    const uses = stmts.slice(at + 1).filter((s) => mentionsApp(s) && !isAppSet(s));
    const line = (s: ts.Statement | undefined) => (s ? s.getText(sf).split('\n')[0] : 'nothing');
    if (!uses[0] || !isBareMount(uses[0], 'refuseEncodedBodiesFromEnv')) found = `first use of app is: ${line(uses[0])}`;
    else if (!uses[1] || !isBareMount(uses[1], 'stripEdgeClient')) found = `second use of app is: ${line(uses[1])}`;
    else found = null;
  };
  visit(sf);
  return found;
}

describe('STRIP — mounted directly after refuseEncodedBodiesFromEnv(), before every other app statement (Q1)', () => {
  it('the rule can fail — it flags a late strip, a missing strip, a strip ahead of the body guard and a wrapped strip', () => {
    const ok = "const app = express(); app.set('trust proxy', 1); app.use(refuseEncodedBodiesFromEnv()); const port = 1; app.use(stripEdgeClient()); app.use(cors);";
    expect(stripMountViolation('a.ts', ok)).toBeNull();
    expect(stripMountViolation('a.ts', 'const app = express(); app.use(refuseEncodedBodiesFromEnv()); app.use(cors); app.use(stripEdgeClient());')).toMatch(/second use of app is: app\.use\(cors\)/);
    expect(stripMountViolation('a.ts', 'const app = express(); app.use(refuseEncodedBodiesFromEnv()); app.use(cors);')).toMatch(/second use/);
    expect(stripMountViolation('a.ts', 'const app = express(); app.use(stripEdgeClient()); app.use(refuseEncodedBodiesFromEnv());')).toMatch(/first use/);
    expect(stripMountViolation('a.ts', "const app = express(); app.use(refuseEncodedBodiesFromEnv()); app.use('/mcp', stripEdgeClient());")).toMatch(/second use/);
    expect(stripMountViolation('a.ts', 'const app = express(); app.use(refuseEncodedBodiesFromEnv()); app.use(stripEdgeClient({}));')).toMatch(/second use/);
  });

  it('src/index.ts holds the order', () => {
    expect(stripMountViolation('index.ts', read('src/index.ts'))).toBeNull();
  });

  it('one mount, one reader: stripEdgeClient() once and edgeExact(req) once in src/, both in index.ts', () => {
    const files = (fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }) as string[])
      .filter((f) => f.endsWith('.ts'))
      .map((f) => `src/${f}`.split(path.sep).join('/'))
      .filter((f) => f !== 'src/lib/edge-client.ts');
    const uses = (re: RegExp) => files.flatMap((f) => (code(f).match(re) ?? []).map(() => f));
    expect(uses(/\bstripEdgeClient\(/g)).toEqual(['src/index.ts']);
    expect(uses(/\bedgeExact\(req\)/g)).toEqual(['src/index.ts']);
    expect(uses(/\bedgeExact\(/g)).toEqual(['src/index.ts']);
  });
});

// ── FAIL_CLOSED ─────────────────────────────────────────────────────────────────────────────────

describe('FAIL_CLOSED — chatgptExactMatch(edge, masked) is true only for a canonical address in a published prefix of its own partly-covered /24', () => {
  it.each([
    [EDGE_IN, PARTIAL_24],
    ['20.170.184.16', PARTIAL_24],          // first address of .16/28
    ['20.170.184.95', PARTIAL_24],          // last address of .80/28
    ['74.7.36.230', PARTIAL_24_B],          // inside 74.7.36.224/28
    ['100.31.168.162', '100.31.168.0'],     // the /32
    [EDGE_IN, `::ffff:${PARTIAL_24}`],      // the masked side may arrive IPv4-mapped, as chatgptEgressMatch reads it
  ])('%s on %s → true', (edge, masked) => {
    expect(chatgptExactMatch(edge, masked)).toBe(true);
  });

  it.each([
    // the /24s differ (each side is a real snapshot /24)
    [EDGE_IN, PARTIAL_24_B], [EDGE_IN, '20.170.185.0'], [EDGE_IN, WHOLE_24], [EDGE_IN, NONE_24],
    // the same partly-covered /24, outside every published prefix in it
    [EDGE_OUT, PARTIAL_24], ['20.170.184.15', PARTIAL_24], ['20.170.184.96', PARTIAL_24], ['100.31.168.163', '100.31.168.0'],
    // not a /24 the snapshot covers only partly
    ['9.129.7.42', WHOLE_24], ['198.51.100.7', NONE_24], ['203.0.113.9', '203.0.113.0'],
    // not one canonical dotted quad
    ['-', PARTIAL_24], ['', PARTIAL_24], ['2001:db8::1', PARTIAL_24], [`::ffff:${EDGE_IN}`, PARTIAL_24],
    [`${EDGE_IN}, ${EDGE_IN}`, PARTIAL_24], [`${EDGE_IN},20.170.184.18`, PARTIAL_24], [`198.51.100.7, ${EDGE_IN}`, PARTIAL_24],
    ['20.170.184.256', PARTIAL_24], ['20.170.184.999', PARTIAL_24], ['256.170.184.17', PARTIAL_24],
    ['020.170.184.17', PARTIAL_24], ['20.170.184.017', PARTIAL_24], [` ${EDGE_IN}`, PARTIAL_24], [`${EDGE_IN} `, PARTIAL_24],
    ['20.170.184', PARTIAL_24], [`${EDGE_IN}.1`, PARTIAL_24], ['garbage', PARTIAL_24],
    // the masked side unusable
    [EDGE_IN, ''], [EDGE_IN, 'garbage'], [EDGE_IN, '2001:db8::'],
  ])('%j on %j → false', (edge, masked) => {
    expect(chatgptExactMatch(edge, masked)).toBe(false);
  });

  it('absent or non-string input is false and never throws', () => {
    for (const [e, m] of [[null, PARTIAL_24], [undefined, PARTIAL_24], [EDGE_IN, null], [EDGE_IN, undefined], [17, PARTIAL_24], [{}, PARTIAL_24], [EDGE_IN, 17]] as const) {
      expect(() => chatgptExactMatch(e as never, m as never)).not.toThrow();
      expect(chatgptExactMatch(e as never, m as never)).toBe(false);
    }
  });
});

describe('FAIL_CLOSED — through the request: a bad edge value leaves partial/ip, and whole/none never move', () => {
  let s: Awaited<ReturnType<typeof serve>>;
  beforeAll(async () => {
    s = await serve((app) => {
      app.use(express.json());
      app.post('/mcp', async (req, res) => {
        const p = await resolveCallerPrincipal({
          license: anonymous, authorization: req.headers.authorization, ip: clientIp(req), userAgent: req.headers['user-agent'],
          message: req.body, edgeExact: edgeExact(req), env: { METER_PRINCIPAL: 'platform' },
        });
        res.json({ kind: p?.kind, egressMatch: p?.egressMatch, basis: p?.basis });
      });
    }, stripEdgeClient({ METER_PRINCIPAL: 'platform' }));
  });
  afterAll(async () => { await s.close(); });

  const derive = async (masked: string, edge: string | string[] | undefined) => {
    const headers: http.OutgoingHttpHeaders = { 'X-Forwarded-For': masked, 'User-Agent': OPENAI_UA, 'Content-Type': 'application/json' };
    if (edge !== undefined) headers['X-AV-Edge-Client'] = edge;
    return JSON.parse((await call(s.port, headers, toolCall(SUBJECT))).text) as { kind: string; egressMatch: string; basis: string };
  };

  it('a canonical address in a published prefix of its own partly-covered /24 → exact, platform (the control)', async () => {
    expect(await derive(PARTIAL_24, EDGE_IN)).toEqual({ kind: 'platform', egressMatch: 'exact', basis: 'subject' });
  });

  it.each([
    ['a /24 mismatch', PARTIAL_24_B, EDGE_IN],
    ['outside every prefix', PARTIAL_24, EDGE_OUT],
    ['"-" (Caddy\'s default)', PARTIAL_24, '-'],
    ['empty', PARTIAL_24, ''],
    ['IPv6', PARTIAL_24, '2001:db8::1'],
    ['IPv4-mapped IPv6', PARTIAL_24, `::ffff:${EDGE_IN}`],
    ['two values in one line', PARTIAL_24, `${EDGE_IN}, ${EDGE_IN}`],
    ['two header lines', PARTIAL_24, [EDGE_IN, EDGE_IN]],
    ['an octet > 255', PARTIAL_24, '20.170.184.256'],
    ['no header at all', PARTIAL_24, undefined],
  ] as const)('%s → partial, ip', async (_label, masked, edge) => {
    const p = await derive(masked, edge as string | string[] | undefined);
    expect(p).toEqual({ kind: 'ip', egressMatch: 'partial', basis: 'ip' });
  });

  it('a whole /24 stays whole (platform) and a none /24 stays none (ip), whatever the header says', async () => {
    for (const edge of [EDGE_IN, '9.129.7.42', '-', '2001:db8::1', undefined]) {
      expect(await derive(WHOLE_24, edge)).toEqual({ kind: 'platform', egressMatch: 'whole', basis: 'subject' });
      expect(await derive(NONE_24, edge)).toEqual({ kind: 'ip', egressMatch: 'none', basis: 'ip' });
    }
  });
});

// ── NO_STORE ────────────────────────────────────────────────────────────────────────────────────

// The row assertions read SQLite's shapes (1/0 booleans); the PG lane covers the DDL through its bootstrap.
const SQLITE = !process.env.DATABASE_URL;

describe.runIf(SQLITE)('NO_STORE — an exact call is recorded as exact/platform/ip, and its address reaches nothing the app writes', () => {
  const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cqs-gmer-w1-'));
  const DB = path.join(DIR, 'performance.db');
  const TOOL = 'gmer_w1_sentinel';
  let original: string | undefined;

  beforeAll(() => {
    original = process.env.PERFORMANCE_DB_PATH;
    process.env.PERFORMANCE_DB_PATH = DB;
    closeDb();
    initAnalytics();
  });
  afterAll(() => {
    closeDb();
    try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* best-effort */ }
    if (original === undefined) delete process.env.PERFORMANCE_DB_PATH;
    else process.env.PERFORMANCE_DB_PATH = original;
  });

  it('row exact · kind platform · basis ip; the address is in no row, DB file, funnel event, log line or stream write', async () => {
    vi.stubEnv('METER_PRINCIPAL', 'observe');
    vi.stubEnv('STEPUP_MODE', 'shadow');
    _resetCallTrackersForTest();
    const lines: string[] = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); });
    }
    vi.spyOn(process.stdout, 'write').mockImplementation((c: unknown) => { lines.push(String(c)); return true; });
    vi.spyOn(process.stderr, 'write').mockImplementation((c: unknown) => { lines.push(String(c)); return true; });

    // The /mcp POST layer reduced to its principal path, exactly as index.ts derives and records it.
    const s = await serve((app) => {
      app.use(express.json());
      app.post('/mcp', async (req, res) => {
        const ipHash = hashIp(clientIp(req));
        const principal = await resolveCallerPrincipal({
          license: anonymous, authorization: req.headers.authorization, ip: clientIp(req), userAgent: req.headers['user-agent'],
          message: req.body, edgeExact: edgeExact(req),
        });
        const ctx = { license: anonymous, sessionId: 'gmer-w1-session', ipHash, userAgent: req.headers['user-agent'], isAutomated: false, principal };
        await requestContext.run(ctx as never, async () => {
          for (let i = 0; i < N + 1; i++) { checkQuota(anonymous); trackCall(anonymous); }
          logRequest({ toolName: TOOL, licenseTier: 'free', responseTimeMs: 1, ipHash, sessionId: 'gmer-w1-session' });
        });
        res.json({ kind: principal?.kind, egressMatch: principal?.egressMatch, basis: principal?.basis, meterOnIp: meterBucketId(principal, ipHash) === ipHash });
      });
    }, stripEdgeClient());
    let reply: { status: number; text: string };
    try {
      reply = await call(s.port, { 'X-Forwarded-For': PARTIAL_24, 'X-AV-Edge-Client': EDGE_IN, 'User-Agent': OPENAI_UA, 'Content-Type': 'application/json' }, toolCall(SUBJECT));
    } finally { await s.close(); }

    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.text)).toEqual({ kind: 'platform', egressMatch: 'exact', basis: 'ip', meterOnIp: true });
    const rows = await dbQuery<Record<string, unknown>>('SELECT * FROM request_log WHERE tool_name = ?', [TOOL]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      egress_match: 'exact', principal_kind: 'platform', subject_present: 1,
      principal_hash: hashPlatformId('oai-subject-v1', SUBJECT), ip_hash: hashIp(PARTIAL_24),
    });
    expect(funnel.length).toBeGreaterThan(0);

    // Every row of every table, the DB files' bytes, the funnel, every console line and stream write.
    const tables = await dbQuery<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'");
    const everyRow: unknown[] = [];
    for (const { name } of tables) everyRow.push(await dbQuery(`SELECT * FROM "${name}"`));
    closeDb();
    const files = fs.readdirSync(DIR).map((f) => fs.readFileSync(path.join(DIR, f)).toString('latin1'));
    expect(files.length).toBeGreaterThan(0);
    const haystacks: Record<string, string> = {
      rows: JSON.stringify(everyRow), files: files.join('\n'), funnel: JSON.stringify(funnel), lines: lines.join('\n'), reply: reply.text,
    };
    for (const [where, hay] of Object.entries(haystacks)) expect(hay.includes(EDGE_IN), where).toBe(false);
    // The scan is not vacuous: the same haystacks do hold what the app was given to store.
    expect(haystacks.rows.includes(hashIp(PARTIAL_24))).toBe(true);
  });
});
