/**
 * GROWTH-METER-PRINCIPAL-W1 CH1 — the meter and the record read ONE principal (R1.3, R1.4, Q1).
 *
 * Token map (the CH1 gate file):
 *   PER_PRINCIPAL_METER — "PER_PRINCIPAL_METER …"
 *   IP_MODE_PARITY      — "IP_MODE_PARITY …"
 *   OBSERVE_PARITY      — "OBSERVE_PARITY …"
 *   NO_RAW_STORED       — "NO_RAW_STORED …"
 *   DEFAULT_PLATFORM    — "DEFAULT_PLATFORM …" (the CH3 gate file: unset → platform)
 *   OWED_READ_SELFTEST  — "OWED_READ_SELFTEST …" (the CH3 gate file: the 14-day read)
 * Every assertion is on what the meter charged, what the row stored or what the funnel recorded,
 * driven through the real `checkQuota` / `trackCall` / `logRequest` inside a request context —
 * never on a helper alone, which cannot prove anything calls it.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const funnel = vi.hoisted(() => {
  process.env.ALGOVAULT_IP_HASH_KEY ??= 'a'.repeat(64);
  return [] as Array<{ eventType: string; sessionId?: string | null; meta?: Record<string, unknown> | null }>;
});
vi.mock('../../src/lib/performance-db.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/performance-db.js')>();
  return { ...actual, recordFunnelEvent: (e: (typeof funnel)[number]) => { funnel.push(e); } };
});
// The OAuth store's breaker is the one ambient answer the wall needs (no OAuth schema here).
vi.mock('../../src/lib/oauth/store.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/oauth/store.js')>()),
  oauthHealthy: () => true,
}));

import { checkQuota, checkQuotaByKey, trackCall, trackCallByKey, requestContext, _resetCallTrackersForTest } from '../../src/lib/license.js';
import { applyChallenge, _resetChallengeForTest } from '../../src/lib/oauth/challenge.js';
import { resolveCallerPrincipal, type CallerPrincipal } from '../../src/lib/caller-principal.js';
import { hashIp, hashPlatformId, initAnalytics, logRequest } from '../../src/lib/analytics.js';
import { closeDb, dbQuery } from '../../src/lib/performance-db.js';
import { FREE_KEYLESS_MONTHLY_CALLS_RULED } from '../../src/lib/plans.js';
import type { LicenseInfo } from '../../src/types.js';
import { stripComments } from '../../scripts/lib/strip-comments.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const code = (rel: string): string => stripComments(read(rel), rel);

const WHOLE_IP = '9.129.7.0';
const PARTIAL_IP = '20.170.184.0';
const NONE_IP = '8.8.8.0';
const OPENAI_UA = 'openai-mcp/1.0.0';
const N = FREE_KEYLESS_MONTHLY_CALLS_RULED;

// Raw values that must never reach a row, a funnel event or a log line.
const SUBJECT = 'v1/subj-RAW-7f3c';
const SESSION = 'v1/sess-RAW-2b9d';
const LOCATION = { city: 'Springfield', region: 'Oregon', country: 'us', timezone: 'America/Los_Angeles', latitude: 44.0462, longitude: -123.022 };
const RAW_NEEDLES = [SUBJECT, SESSION, 'subj-RAW', 'sess-RAW', 'Springfield', 'Oregon', 'America/Los_Angeles', '44.0462', '-123.022'];

// Fixture keys follow the secret-scan rule: at most four distinct hex digits.
const anonymous: LicenseInfo = { tier: 'free', key: null, outcome: 'ABSENT', anonymous: true };
const emailKeyed: LicenseInfo = { tier: 'free', key: 'av_free_' + 'b2'.repeat(12), outcome: 'RESOLVED' };
const claimed: LicenseInfo = { tier: 'free', key: 'av_free_' + 'a1'.repeat(12), bucketKey: 'free:v2:a1a1b2b2a1a1b2b2', outcome: 'RESOLVED', anonymous: true };
const paid: LicenseInfo = { tier: 'starter', key: 'av_live_' + 'd4'.repeat(12), outcome: 'RESOLVED' };

function msg(meta?: Record<string, unknown>): Record<string, unknown> {
  const params: Record<string, unknown> = { name: 'get_trade_call', arguments: { coin: 'BTC' } };
  if (meta) params._meta = meta;
  return { jsonrpc: '2.0', id: 1, method: 'tools/call', params };
}
const chatgptMeta = (subject: string | null) =>
  subject === null ? undefined : { 'openai/subject': subject, 'openai/session': SESSION, 'openai/userLocation': LOCATION };

interface Caller { ip: string; ua: string | null; subject: string | null; license: LicenseInfo }
/** The /mcp POST layer, reduced to what it hands the request context: ipHash + ONE derived principal. */
async function contextFor(c: Caller) {
  const principal = await resolveCallerPrincipal({ license: c.license, ip: c.ip, userAgent: c.ua, message: msg(chatgptMeta(c.subject)) });
  return { license: c.license, sessionId: 'gmp-w1-session', ipHash: hashIp(c.ip), userAgent: c.ua, isAutomated: false, principal };
}
const inContext = <T>(ctx: unknown, fn: () => T): T => requestContext.run(ctx as never, fn);

/** The tracker key edcf7162 derived, written out as a separate oracle (not imported). */
const baseKey = (l: LicenseInfo, ipHash: string) =>
  l.tier === 'free' ? (l.bucketKey || l.key || `free:${ipHash || 'anon'}`) : (l.key || 'unknown');
const usedOn = (trackerKey: string, l: LicenseInfo) => checkQuotaByKey(trackerKey, l.tier).used;

beforeEach(() => {
  _resetCallTrackersForTest();
  funnel.length = 0;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('PER_PRINCIPAL_METER — under platform, one ChatGPT user is one meter', () => {
  it('two subjects on one /24 each get N; a subject-less caller there walls at N (the shared ip bucket)', async () => {
    vi.stubEnv('METER_PRINCIPAL', 'platform');
    vi.stubEnv('STEPUP_MODE', 'live');
    const a = await contextFor({ ip: WHOLE_IP, ua: OPENAI_UA, subject: 'v1/user-A', license: anonymous });
    const b = await contextFor({ ip: WHOLE_IP, ua: OPENAI_UA, subject: 'v1/user-B', license: anonymous });
    const c1 = await contextFor({ ip: WHOLE_IP, ua: OPENAI_UA, subject: null, license: anonymous });
    const c2 = await contextFor({ ip: WHOLE_IP, ua: OPENAI_UA, subject: null, license: anonymous });
    expect(a.principal?.basis).toBe('subject');
    expect(c1.principal?.kind).toBe('ip');

    for (const ctx of [a, b]) {
      inContext(ctx, () => {
        for (let i = 0; i < N; i++) { expect(checkQuota(anonymous).allowed).toBe(true); trackCall(anonymous); }
        expect(checkQuota(anonymous).allowed).toBe(false);
      });
    }
    // Neither subject spent a single call of the /24's own bucket.
    expect(usedOn(`free:${hashIp(WHOLE_IP)}`, anonymous)).toBe(0);

    inContext(c1, () => { for (let i = 0; i < 12; i++) { expect(checkQuota(anonymous).allowed).toBe(true); trackCall(anonymous); } });
    inContext(c2, () => {
      for (let i = 0; i < N - 12; i++) { expect(checkQuota(anonymous).allowed).toBe(true); trackCall(anonymous); }
      expect(checkQuota(anonymous).allowed).toBe(false);
    });
    inContext(c1, () => { expect(checkQuota(anonymous).allowed).toBe(false); });
    expect(usedOn(`free:${hashIp(WHOLE_IP)}`, anonymous)).toBe(N);
    expect(usedOn(`free:${a.principal!.hash}`, anonymous)).toBe(N);
    expect(usedOn(`free:${b.principal!.hash}`, anonymous)).toBe(N);
  });

  it('a spoofed subject (partial /24, non-snapshot IP, non-openai UA) charges the ip bucket', async () => {
    vi.stubEnv('METER_PRINCIPAL', 'platform');
    for (const c of [
      { ip: PARTIAL_IP, ua: OPENAI_UA }, { ip: NONE_IP, ua: OPENAI_UA }, { ip: WHOLE_IP, ua: 'python-requests/2.31.0' },
    ]) {
      _resetCallTrackersForTest();
      const ctx = await contextFor({ ...c, subject: SUBJECT, license: anonymous });
      inContext(ctx, () => { trackCall(anonymous); trackCall(anonymous); });
      expect(usedOn(`free:${hashIp(c.ip)}`, anonymous)).toBe(2);
      expect(usedOn(`free:${hashPlatformId('oai-subject-v1', SUBJECT)}`, anonymous)).toBe(0);
    }
  });

  it('a credentialed ChatGPT caller keeps its key bucket under platform', async () => {
    vi.stubEnv('METER_PRINCIPAL', 'platform');
    for (const l of [emailKeyed, claimed, paid]) {
      _resetCallTrackersForTest();
      const ctx = await contextFor({ ip: WHOLE_IP, ua: OPENAI_UA, subject: SUBJECT, license: l });
      inContext(ctx, () => { trackCall(l); });
      expect(usedOn(baseKey(l, hashIp(WHOLE_IP)), l)).toBe(1);
    }
  });
});

const CALLERS: Array<[string, Omit<Caller, 'license'>]> = [
  ['ChatGPT, whole /24, subject', { ip: WHOLE_IP, ua: OPENAI_UA, subject: SUBJECT }],
  ['ChatGPT, partial /24, subject', { ip: PARTIAL_IP, ua: OPENAI_UA, subject: SUBJECT }],
  ['ChatGPT, outside the snapshot, subject', { ip: NONE_IP, ua: OPENAI_UA, subject: SUBJECT }],
  ['ChatGPT, whole /24, no subject', { ip: WHOLE_IP, ua: OPENAI_UA, subject: null }],
  ['another client, whole /24, subject', { ip: WHOLE_IP, ua: 'python-requests/2.31.0', subject: SUBJECT }],
];
const LICENSES: Array<[string, LicenseInfo]> = [['anonymous', anonymous], ['email key', emailKeyed], ['claimed key', claimed], ['paid key', paid]];

function parityCase(mode: 'ip' | 'observe', callerName: string, caller: Omit<Caller, 'license'>, licName: string, license: LicenseInfo) {
  it(`${callerName} × ${licName}: charged on today's key`, async () => {
    vi.stubEnv('METER_PRINCIPAL', mode);
    const ctx = await contextFor({ ...caller, license });
    if (mode === 'ip') expect(ctx.principal).toBeUndefined();
    else expect(ctx.principal).toBeDefined();
    inContext(ctx, () => { trackCall(license); trackCall(license); trackCall(license); });
    expect(usedOn(baseKey(license, ctx.ipHash), license)).toBe(3);
    if (caller.subject) expect(usedOn(`free:${hashPlatformId('oai-subject-v1', caller.subject)}`, license)).toBe(0);
  });
}

describe('IP_MODE_PARITY — METER_PRINCIPAL=ip derives nothing and reproduces today\'s tracker keys byte for byte', () => {
  for (const [cn, c] of CALLERS) for (const [ln, l] of LICENSES) parityCase('ip', cn, c, ln, l);
});

// R3.1 — unset is platform: ONE cell of the caller × credential table leaves today's key, the anonymous
// ChatGPT user on a trusted address; every other caller is charged where IP_MODE_PARITY charges it.
describe('DEFAULT_PLATFORM — METER_PRINCIPAL unset meters a keyless ChatGPT user on their own subject', () => {
  let own = 0;
  for (const [cn, c] of CALLERS) for (const [ln, l] of LICENSES) {
    const onSubject = c.ip === WHOLE_IP && c.ua === OPENAI_UA && c.subject !== null && l === anonymous;
    if (onSubject) own++;
    it(`${cn} × ${ln}: charged on ${onSubject ? 'its own subject' : "today's key"}`, async () => {
      vi.stubEnv('METER_PRINCIPAL', undefined);
      const ctx = await contextFor({ ...c, license: l });
      inContext(ctx, () => { trackCall(l); trackCall(l); trackCall(l); });
      expect(usedOn(baseKey(l, ctx.ipHash), l)).toBe(onSubject ? 0 : 3);
      if (c.subject) expect(usedOn(`free:${hashPlatformId('oai-subject-v1', c.subject)}`, l)).toBe(onSubject ? 3 : 0);
    });
  }

  it('exactly one cell of the table moves to the subject', () => {
    expect([own, CALLERS.length * LICENSES.length]).toEqual([1, 20]);
  });
});

describe('OBSERVE_PARITY — observe records the principal and still meters on today\'s tracker keys', () => {
  describe('METER_PRINCIPAL=observe', () => {
    for (const [cn, c] of CALLERS) for (const [ln, l] of LICENSES) parityCase('observe', cn, c, ln, l);
  });

  it('the step-up bucket is today\'s under observe; the event names the principal kind', async () => {
    vi.stubEnv('METER_PRINCIPAL', 'observe');
    vi.stubEnv('STEPUP_MODE', 'shadow');
    const ctx = await contextFor({ ip: WHOLE_IP, ua: OPENAI_UA, subject: SUBJECT, license: anonymous });
    inContext(ctx, () => { for (let i = 0; i < N + 2; i++) { checkQuota(anonymous); trackCall(anonymous); } });
    const ev = funnel.filter((e) => e.eventType.startsWith('stepup_'));
    expect(ev).toHaveLength(1);
    expect(ev[0].meta).toEqual({ client_family: 'openai', bucket: `free:${hashIp(WHOLE_IP)}`, used: N, n: N, principal_kind: 'platform' });
  });

  it('under platform the step-up bucket is the principal; without a principal the kind is null', async () => {
    vi.stubEnv('STEPUP_MODE', 'shadow');
    vi.stubEnv('METER_PRINCIPAL', 'platform');
    const ctx = await contextFor({ ip: WHOLE_IP, ua: OPENAI_UA, subject: SUBJECT, license: anonymous });
    inContext(ctx, () => { for (let i = 0; i < N + 1; i++) { checkQuota(anonymous); trackCall(anonymous); } });
    const bare = { license: anonymous, sessionId: 's', ipHash: hashIp(NONE_IP), userAgent: OPENAI_UA };
    inContext(bare, () => { for (let i = 0; i < N + 1; i++) { checkQuota(anonymous); trackCall(anonymous); } });
    const ev = funnel.filter((e) => e.eventType.startsWith('stepup_'));
    expect(ev.map((e) => e.meta)).toEqual([
      { client_family: 'openai', bucket: `free:${hashPlatformId('oai-subject-v1', SUBJECT)}`, used: N, n: N, principal_kind: 'platform' },
      { client_family: 'openai', bucket: `free:${hashIp(NONE_IP)}`, used: N, n: N, principal_kind: null },
    ]);
  });
});

// Review 1, finding 2: under MCP_OAUTH=wall the challenge's quota peek is the FIRST checkQuota at N for
// an anonymous claude caller from Anthropic egress, and it runs in its own request context. Its
// stepup event must carry the principal the /mcp layer derived (kind ip there), like every other
// emit — null only when none was derived.
describe('the OAuth wall peek stamps the /mcp principal (review 1, finding 2)', () => {
  const EGRESS_IP = '160.79.104.0'; // Anthropic egress, in the a.b.c.0 form the edge delivers
  const CLAUDE_UA = 'Claude-User/1.0 (+https://www.anthropic.com)';

  async function wallPeekAtN(): Promise<{ answered: boolean; status: number | undefined; principal: CallerPrincipal | undefined }> {
    vi.stubEnv('MCP_OAUTH', 'wall');
    vi.stubEnv('STEPUP_MODE', 'live');
    _resetChallengeForTest();
    const body = msg();
    const principal = await resolveCallerPrincipal({ license: anonymous, ip: EGRESS_IP, userAgent: CLAUDE_UA, message: body });
    const ipHash = hashIp(EGRESS_IP);
    trackCallByKey(`free:${ipHash}`, 'free', N);
    const req = { method: 'POST', body, headers: { 'user-agent': CLAUDE_UA }, query: {}, ip: EGRESS_IP, originalUrl: '/mcp' };
    let status: number | undefined;
    const res = { setHeader: () => undefined, status: (s: number) => { status = s; return { json: () => undefined }; } };
    const answered = await applyChallenge(req as never, res as never, anonymous, undefined, { ipHash, sessionId: 'gmp-w1-session', principal });
    return { answered, status, principal };
  }

  it('wall mode, an anonymous claude caller from 160.79.104.0 at N: the stepup event says principal_kind ip', async () => {
    const { answered, status, principal } = await wallPeekAtN();
    expect(principal?.kind).toBe('ip');
    expect([answered, status]).toEqual([true, 401]);
    const ev = funnel.filter((e) => e.eventType.startsWith('stepup_') && e.eventType !== 'stepup_challenge');
    expect(ev.map((e) => [e.eventType, e.meta])).toEqual([
      ['stepup_gated', { client_family: 'claude', bucket: `free:${hashIp(EGRESS_IP)}`, used: N, n: N, principal_kind: 'ip' }],
    ]);
  });

  it('METER_PRINCIPAL=ip derives nothing, so the same peek records null: null means not derived', async () => {
    vi.stubEnv('METER_PRINCIPAL', 'ip');
    const { answered, principal } = await wallPeekAtN();
    expect([answered, principal]).toEqual([true, undefined]);
    const ev = funnel.filter((e) => e.eventType === 'stepup_gated');
    expect(ev.map((e) => e.meta?.principal_kind)).toEqual([null]);
  });
});

describe('R1.3 — ONE producer of the keyless tracker key (repo-wide)', () => {
  const srcFiles = (): string[] => {
    const out: string[] = [];
    const walk = (d: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
        const rel = `${d}/${e.name}`;
        if (e.isDirectory()) walk(rel);
        else if (rel.endsWith('.ts')) out.push(rel);
      }
    };
    walk('src');
    return out.sort();
  };

  it('the bucket id is projected in exactly one place, and that place is deriveTrackerKey', () => {
    const sites = srcFiles().flatMap((f) => (code(f).match(/\bmeterBucketId\(/g) ?? []).map(() => f));
    expect(sites).toEqual(['src/lib/caller-principal.ts', 'src/lib/license.ts']); // the declaration + ONE call
    const lic = code('src/lib/license.ts');
    const start = lic.indexOf('function deriveTrackerKey(');
    const body = lic.slice(start, lic.indexOf('\n}\n', start));
    expect(body).toContain('`free:${meterBucketId(getRequestPrincipal(), getRequestIpHash())}`');
    expect(lic.match(/\bgetRequestPrincipal\(\)(?!\s*:)/g)).toHaveLength(2); // the bucket + the stepup meta
  });

  it('every other `free:${…}` site is enumerated by purpose; a new one fails until it is classified', () => {
    const PURPOSE: Record<string, { n: number; purpose: string }> = {
      'src/lib/license.ts': { n: 1, purpose: 'THE producer — deriveTrackerKey' },
      'src/lib/deferred-signup.ts': { n: 1, purpose: 'names the STORED attribution bucket a signup inherits (lookup)' },
      'src/lib/free-keys-store.ts': { n: 3, purpose: 'the adoptable-bucket shape guard + adopting the minting caller\'s stored ip bucket' },
      'src/lib/oauth/challenge.ts': { n: 1, purpose: 'a once-a-minute dedupe string, not a tracker key' },
      'src/lib/subscriber-attribution.ts': { n: 1, purpose: 'lookup candidates built from STORED ip hashes' },
    };
    const found: Record<string, number> = {};
    for (const f of srcFiles()) {
      const n = (code(f).match(/`free:\$\{/g) ?? []).length;
      if (n) found[f] = n;
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(PURPOSE).map(([f, v]) => [f, v.n])));
    // None of the enumerated non-producers reads the request context to build its key.
    for (const f of Object.keys(PURPOSE).filter((x) => x !== 'src/lib/license.ts')) {
      for (const m of code(f).matchAll(/`free:\$\{([^}]*)\}/g)) expect(m[1]).not.toMatch(/getRequest|Principal|meterBucketId/);
    }
  });
});

// The row assertions read SQLite's shapes (1/0 booleans); the PG lane covers the DDL through its bootstrap.
const SQLITE = !process.env.DATABASE_URL;

describe.runIf(SQLITE)('R1.4 / NO_RAW_STORED — request_log records the principal, never a raw id or location', () => {
  const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cqs-gmp-w1-'));
  let original: string | undefined;
  const TOOL = 'gmp_w1_sentinel';
  const rowsFor = () => dbQuery<Record<string, unknown>>('SELECT * FROM request_log WHERE tool_name = ? ORDER BY id', [TOOL]);

  beforeAll(() => {
    original = process.env.PERFORMANCE_DB_PATH;
    process.env.PERFORMANCE_DB_PATH = path.join(DIR, 'performance.db');
    closeDb();
    initAnalytics();
  });
  afterAll(() => {
    closeDb();
    try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* best-effort */ }
    if (original === undefined) delete process.env.PERFORMANCE_DB_PATH;
    else process.env.PERFORMANCE_DB_PATH = original;
  });

  const log = () => logRequest({ toolName: TOOL, licenseTier: 'free', responseTimeMs: 1, ipHash: hashIp(WHOLE_IP), sessionId: 'gmp-w1-session' });

  it('a platform principal fills the six columns from the ONE derived value', async () => {
    const ctx = await contextFor({ ip: WHOLE_IP, ua: OPENAI_UA, subject: SUBJECT, license: anonymous });
    const p = ctx.principal as CallerPrincipal;
    await inContext(ctx, async () => log());
    const row = (await rowsFor()).at(-1)!;
    expect(row).toMatchObject({
      principal_kind: 'platform', principal_hash: p.hash, platform_session_hash: p.sessionHash,
      subject_present: 1, egress_match: 'whole', client_country: 'US',
    });
  });

  it('kind ip still records its observations; outside /mcp (no principal) all six are NULL', async () => {
    const partial = await contextFor({ ip: PARTIAL_IP, ua: OPENAI_UA, subject: SUBJECT, license: anonymous });
    await inContext(partial, async () => log());
    await inContext({ license: anonymous, sessionId: 's', ipHash: hashIp(WHOLE_IP) }, async () => log());
    log();
    const [kindIp, inScopeBare, noScope] = (await rowsFor()).slice(-3);
    expect(kindIp).toMatchObject({ principal_kind: 'ip', principal_hash: null, platform_session_hash: null, subject_present: 1, egress_match: 'partial', client_country: null });
    for (const r of [inScopeBare, noScope]) {
      expect(r).toMatchObject({ principal_kind: null, principal_hash: null, platform_session_hash: null, subject_present: null, egress_match: null, client_country: null });
    }
  });

  it('NO_RAW_STORED: no raw subject, session or location in a row, a funnel event, a principal or a log line', async () => {
    vi.stubEnv('STEPUP_MODE', 'shadow');
    const lines: string[] = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')); });
    }
    for (const mode of ['observe', 'platform']) {
      vi.stubEnv('METER_PRINCIPAL', mode);
      _resetCallTrackersForTest();
      const ctx = await contextFor({ ip: WHOLE_IP, ua: OPENAI_UA, subject: SUBJECT, license: anonymous });
      await inContext(ctx, async () => {
        for (let i = 0; i < N + 1; i++) { checkQuota(anonymous); trackCall(anonymous); }
        log();
      });
      const stored = JSON.stringify([ctx.principal, await rowsFor(), funnel, lines]);
      for (const needle of RAW_NEEDLES) expect(stored, `${mode}: ${needle}`).not.toContain(needle);
    }
    expect(funnel.length).toBeGreaterThan(0);
  });

  it('NO_RAW_STORED: only caller-principal.ts reads the _meta ids, and it neither logs nor writes', () => {
    const files = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }) as string[];
    const readers = files
      .filter((f) => f.endsWith('.ts'))
      .map((f) => `src/${f}`.split(path.sep).join('/'))
      .filter((f) => /openai\/(subject|session|userLocation)/.test(code(f)));
    expect(readers).toEqual(['src/lib/caller-principal.ts']);
    const cp = code('src/lib/caller-principal.ts');
    expect(cp).not.toMatch(/\bconsole\.|\blogRequest\b|\brecordFunnelEvent\b|\bdbRun\b|\bdbExec\b|\bdbQuery\b|process\.stdout/);
    // the location object contributes the country code and nothing else
    expect(cp).not.toMatch(/\.(city|region|timezone|latitude|longitude)\b/);
  });

  it('the INSERT carries the six columns, column count = placeholder count', () => {
    const a = read('src/lib/analytics.ts');
    const m = a.match(/INSERT INTO request_log \(([^)]+)\)\s*\n\s*VALUES \(([^)]+)\)/)!;
    const cols = m[1].split(',').map((s) => s.trim());
    for (const c of ['principal_kind', 'principal_hash', 'platform_session_hash', 'subject_present', 'egress_match', 'client_country']) expect(cols).toContain(c);
    expect(m[2].split(',')).toHaveLength(cols.length);
  });
});

describe.runIf(SQLITE)('R1.4 — an existing SQLite request_log gains the six columns (the ALTER path)', () => {
  const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cqs-gmp-w1-alter-'));
  const DB = path.join(DIR, 'performance.db');
  let original: string | undefined;

  beforeAll(async () => {
    const Database = (await import('better-sqlite3')).default;
    const db = new Database(DB);
    // The edcf7162 shape: 18 data columns, none of the six.
    db.exec(`CREATE TABLE request_log (id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp TEXT NOT NULL, session_id TEXT, tool_name TEXT NOT NULL,
      asset TEXT, timeframe TEXT, license_tier TEXT NOT NULL, response_time_ms INTEGER NOT NULL, verdict TEXT, confidence INTEGER, ip_hash TEXT,
      is_bot_internal INTEGER DEFAULT 0, is_automated INTEGER NOT NULL DEFAULT 0, user_agent TEXT, client_name TEXT, would_be_side INTEGER,
      exchange TEXT, regime TEXT, price_at_decision REAL)`);
    db.close();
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

  it('initAnalytics adds each column, and a principal row writes', async () => {
    const cols = (await dbQuery<{ name: string }>('PRAGMA table_info(request_log)')).map((r) => r.name);
    for (const c of ['principal_kind', 'principal_hash', 'platform_session_hash', 'subject_present', 'egress_match', 'client_country']) expect(cols).toContain(c);
    const ctx = await contextFor({ ip: WHOLE_IP, ua: OPENAI_UA, subject: SUBJECT, license: anonymous });
    await inContext(ctx, async () => logRequest({ toolName: 'gmp_w1_alter', licenseTier: 'free', responseTimeMs: 1 }));
    const rows = await dbQuery<Record<string, unknown>>('SELECT principal_kind FROM request_log WHERE tool_name = ?', ['gmp_w1_alter']);
    expect(rows).toEqual([{ principal_kind: 'platform' }]);
  });
});

describe('Q1 — index.ts derives the principal ONCE and every consumer reads that value', () => {
  it('one call, after ipHash and before the challenge; the principal rides the request context; one import', () => {
    const src = code('src/index.ts');
    expect(src.match(/\bresolveCallerPrincipal\(/g)).toHaveLength(1);
    const at = src.indexOf('resolveCallerPrincipal(');
    expect(at).toBeGreaterThan(src.indexOf('const ipHash = hashIp(clientIp(req)'));
    expect(at).toBeLessThan(src.indexOf('await applyChallenge('));
    expect(src).toMatch(/const principal = await resolveCallerPrincipal\(\{ license, authorization: req\.headers\.authorization, ip: clientIp\(req\), userAgent: req\.headers\['user-agent'\], message: rc\.message, edgeExact: edgeExact\(req\) \}\);/);
    expect(src).toMatch(/requestContext\.run\(\{ license, sessionId, ipHash, principal, /);
    expect(src.match(/from '\.\/lib\/caller-principal\.js'/g)).toHaveLength(1);
  });

  it('the OAuth challenge seam receives that same principal (review 1, finding 2)', () => {
    const src = code('src/index.ts');
    expect(src.split('if (await applyChallenge(req, res, license, x402Downgrade, { ipHash, sessionId, principal })) return;').length - 1).toBe(1);
  });

  it('the boot line prints beside [stepup] in the long-lived listen callback (R1.5)', () => {
    const src = read('src/index.ts');
    const listen = src.slice(src.indexOf('const httpServer = app.listen(port, () => {'));
    const stepup = listen.indexOf('console.log(`[stepup] mode=');
    expect(stepup).toBeGreaterThan(0);
    expect(listen.indexOf('meterPrincipalBootLine()')).toBeGreaterThan(stepup);
    expect(src.split('meterPrincipalBootLine(').length - 1).toBe(1);
  });
});

describe('OWED_READ_SELFTEST — the 14-day read that judges the flip (ops/monitoring/owed-read-meter-principal-14d.py)', () => {
  const DIR = path.join(ROOT, 'ops/monitoring');
  const SCRIPT = 'owed-read-meter-principal-14d.py';
  const selfTest = (dir: string) => spawnSync('python3', ['-B', path.join(dir, SCRIPT), '--self-test'], { encoding: 'utf8', timeout: 50_000 });

  // It drives the two real files beside it, so a change to stepup-readout.py's probe or the runner's contract is red here.
  it('passes beside the committed stepup-readout.py and owed-read-runner.py', { timeout: 60_000 }, () => {
    const r = selfTest(DIR);
    const tokens = r.stdout.split('\n').filter((l) => l.startsWith('SELF_TEST_VERDICT='));
    expect([tokens.length, tokens[0]?.split(' ')[0], r.status], `${r.stdout}\n${r.stderr}`.slice(-3000)).toEqual([1, 'SELF_TEST_VERDICT=PASS', 0]);
  });

  it('goes red when the bar or the sibling contract is broken', { timeout: 120_000 }, () => {
    const broken: Array<[string, string, string]> = [
      [SCRIPT, 'REFUSED_MAX_PCT = 3 ', 'REFUSED_MAX_PCT = 4 '],
      [SCRIPT, 'refused * 100 < REFUSED_MAX_PCT * calls', 'refused * 100 <= REFUSED_MAX_PCT * calls'],
      ['stepup-readout.py', 'free: FREE', 'free_calls: FREE'],
    ];
    for (const [file, from, to] of broken) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owed-meter-'));
      try {
        for (const f of [SCRIPT, 'stepup-readout.py', 'owed-read-runner.py']) fs.copyFileSync(path.join(DIR, f), path.join(dir, f));
        const src = fs.readFileSync(path.join(dir, file), 'utf8');
        expect(src.split(from).length - 1, `${file}: ${from}`).toBeGreaterThan(0);
        fs.writeFileSync(path.join(dir, file), src.replace(from, to));
        const r = selfTest(dir);
        expect([r.stdout.includes('SELF_TEST_VERDICT=FAIL'), r.status], `${file}: ${to}`).toEqual([true, 1]);
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    }
  });
});
