/**
 * GROWTH-METER-PRINCIPAL-W1 CH2 R2.3 — the scoreboard counts PRINCIPALS where one is recorded.
 *
 * Token map (the CH2 gate file): SCOREBOARD_PRINCIPAL — every test in this file.
 *
 * `principal_funnel` is ADD-ONLY: activation and retention per channel from `request_log.principal_hash`
 * (a ChatGPT subject, HMAC'd), and the ChatGPT activations by `client_country`. The session-unit
 * stages above it are untouched. The real-database block writes its rows through the real
 * `logRequest` inside a request context built by the real `resolveCallerPrincipal`, so the panel is
 * proved against what CH1 actually records — never against a fixture shaped like it.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

vi.hoisted(() => {
  process.env.ALGOVAULT_IP_HASH_KEY ??= 'a'.repeat(64);
});

import {
  getFunnelScoreboard,
  getPrincipalFunnel,
  principalChannel,
  defaultScoreboardDeps,
  PRINCIPAL_RECORDED_FROM_ISO,
  type ScoreboardDeps,
  type PrincipalFunnel,
} from '../../src/lib/funnel-scoreboard.js';
import { renderFunnelDashboardHtml } from '../../src/lib/funnel-dashboard-html.js';
import { requestContext } from '../../src/lib/license.js';
import { resolveCallerPrincipal } from '../../src/lib/caller-principal.js';
import { hashIp, initAnalytics, logRequest } from '../../src/lib/analytics.js';
import { closeDb } from '../../src/lib/performance-db.js';
import { ALWAYS_BILLABLE_TOOLS, VERDICT_BILLABLE_TOOLS, UNMETERED_TOOLS } from '../../src/lib/call-class.js';
import type { LicenseInfo } from '../../src/types.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const ago = (days: number) => NOW - days * DAY;

/** A deps whose only data is the principal read; every other read answers empty. */
function depsWith(rows: unknown[] | Error): ScoreboardDeps {
  return {
    ...defaultScoreboardDeps,
    now: () => NOW,
    snapshot: async () => { throw new Error('not under test'); },
    stripeCensus: async () => null,
    listProfiles: async () => [],
    usageStats: async () => ({}),
    query: async <T,>(sql: string): Promise<T[]> => {
      if (sql.includes('principal_hash IS NOT NULL')) {
        if (rows instanceof Error) throw rows;
        return rows as T[];
      }
      return [];
    },
  };
}
const subj = (n: string) => `oai-subject-v1:${n.padStart(16, '0')}`;
const row = (hash: string, country: string | null, firstDaysAgo: number, lastDaysAgo: number) => ({
  principal_hash: hash, client_country: country,
  first_ts: new Date(ago(firstDaysAgo)).toISOString(), last_ts: new Date(ago(lastDaysAgo)).toISOString(),
});

describe('SCOREBOARD_PRINCIPAL — the panel, over rows the database would return', () => {
  it('a principal ACTIVATES in the window when its FIRST recorded call does; one principal across countries counts once', async () => {
    const warnings: string[] = [];
    const pf = (await getPrincipalFunnel('30', depsWith([
      row(subj('a'), 'US', 40, 2),            // first call 40 d ago: recorded, not activated in 30 d
      row(subj('b'), 'US', 5, 5),
      row(subj('c'), 'GB', 3, 3),
      row(subj('c'), null, 1, 1),             // c again, later, no location: still ONE principal, country of its first call
    ]), warnings))!;
    expect(warnings).toEqual([]);
    expect(pf.unit).toBe('principal');
    expect(pf.activated).toBe(2);
    expect(pf.by_channel).toHaveLength(1);
    expect(pf.by_channel[0]).toMatchObject({ channel: 'chatgpt', principals: 3, activated: 2, low_confidence: true });
    // Retention is NOT windowed: a principal first seen before the window still carries the curve.
    expect(pf.by_channel[0].retention).toMatchObject({ d7: 1, d14: 1, d30: 1, d90: null, cohort_size: 3 });
    expect(pf.chatgpt_by_country).toEqual([{ country: 'GB', activated: 1 }, { country: 'US', activated: 1 }]);
    expect(pf.recorded_from).toBe(new Date(ago(40)).toISOString());
    expect(pf.window).toEqual({ key: '30', from: new Date(ago(30)).toISOString() });
  });

  it('retention is per principal over every recorded principal of the channel; an immature window stays null, never 0', async () => {
    const pf = (await getPrincipalFunnel('all', depsWith([
      row(subj('a'), 'US', 40, 2),            // eligible for d7/d14/d30, retained in all three
      row(subj('b'), 'US', 20, 19),           // eligible for d7/d14, retained in neither
      row(subj('c'), 'DE', 3, 1),             // eligible for none
    ]), []))!;
    const r = pf.by_channel[0].retention;
    expect(r.d7).toBe(0.5);
    expect(r.d14).toBe(0.5);
    expect(r.d30).toBe(1);
    expect(r.d90).toBeNull();
    expect(r.cohort_size).toBe(3);
    expect(pf.activated).toBe(3);                 // 'all' = since recording began
  });

  it('the channel of a recorded principal IS the provider caller-principal derived it for', async () => {
    const p = (await ctxFor('9.129.7.0', 'subj-P', 'us')).principal!;
    expect(p.kind).toBe('platform');
    expect(principalChannel(p.hash as string)).toBe(p.provider);
  });

  it('a principal from an unknown hash domain is its own channel, never folded into chatgpt; chatgpt_by_country counts chatgpt only', async () => {
    expect(principalChannel(subj('a'))).toBe('chatgpt');
    expect(principalChannel('xyz-subject-v1:0000000000000001')).toBe('unknown_platform');
    const pf = (await getPrincipalFunnel('7', depsWith([
      row(subj('a'), null, 2, 1),
      row('xyz-subject-v1:0000000000000001', 'FR', 2, 2),
    ]), []))!;
    expect(pf.by_channel.map((c) => [c.channel, c.activated])).toEqual([['chatgpt', 1], ['unknown_platform', 1]]);
    expect(pf.chatgpt_by_country).toEqual([{ country: 'unknown', activated: 1 }]);
  });

  it('a row with an unreadable timestamp is skipped, never counted as activated', async () => {
    const pf = (await getPrincipalFunnel('7', depsWith([
      { principal_hash: subj('a'), client_country: 'US', first_ts: 'not a time', last_ts: 'nor this' },
      row(subj('b'), 'US', 1, 1),
    ]), []))!;
    expect(pf.activated).toBe(1);
    expect(pf.by_channel[0].principals).toBe(1);
  });

  it('a failed read is null plus a warning, and the rest of the scoreboard is still computed (fail-open, add-only)', async () => {
    const sb = await getFunnelScoreboard({ window: '30' }, depsWith(new Error('boom')));
    expect(sb.principal_funnel).toBeNull();
    expect(sb.warnings).toContain('principal_funnel read failed: boom');
    expect(sb.agent_funnel).toBeDefined();
    expect(sb.retention).toBeDefined();
  });

  it('an empty table is an honest zero panel with NO warning (the existing scoreboard tests answer every read empty)', async () => {
    const sb = await getFunnelScoreboard({ window: '30' }, depsWith([]));
    expect(sb.principal_funnel).toMatchObject({ unit: 'principal', activated: 0, by_channel: [], chatgpt_by_country: [], recorded_from: null });
    expect(sb.warnings.filter((w) => w.startsWith('principal_funnel'))).toEqual([]);
  });

  it('the payload carries counts only — no principal hash leaves the server', async () => {
    const sb = await getFunnelScoreboard({ window: 'all' }, depsWith([row(subj('a'), 'US', 4, 1), row(subj('b'), 'US', 2, 2)]));
    const json = JSON.stringify(sb);
    expect(sb.principal_funnel?.activated).toBe(2);
    expect(json).not.toMatch(/oai-subject-v1|oai-session-v1|0000000000000a|000000000000000b/);
  });

  it('the read: principal rows only, metered calls only, the internal bot excluded — one statement', async () => {
    const seen: Array<{ sql: string; params: unknown[] }> = [];
    const deps = { ...depsWith([]), query: async <T,>(sql: string, params?: unknown[]): Promise<T[]> => { seen.push({ sql, params: params ?? [] }); return []; } };
    await getPrincipalFunnel('30', deps, []);
    expect(seen).toHaveLength(1);
    const { sql, params } = seen[0];
    // `is_bot_internal = false` is the partial index's own predicate, and the lower bound is the day
    // migration 061 added the columns (forward-only, nothing backfilled): no earlier row can carry a
    // principal, so the bound loses nothing and keeps the read on `idx_request_log_external_ts`.
    expect(sql).toMatch(/FROM request_log WHERE is_bot_internal = false AND "timestamp" >= \? AND principal_hash IS NOT NULL AND \(/);
    expect(sql).toMatch(/GROUP BY principal_hash, client_country$/);
    expect(sql).not.toMatch(/\bip_hash\b/);
    expect(params[0]).toBe('2026-12-11T00:00:00.000Z');
    expect(PRINCIPAL_RECORDED_FROM_ISO).toBe('2026-12-11T00:00:00.000Z');
    expect(params).toContain(ALWAYS_BILLABLE_TOOLS[0] ?? VERDICT_BILLABLE_TOOLS[0]);
  });
});

describe('SCOREBOARD_PRINCIPAL — admin-gated only', () => {
  it('the one route that serves the scoreboard refuses before it computes, and nothing else imports it', () => {
    const src = read('src/index.ts');
    const at = src.indexOf("app.get('/dashboard/api/funnel-scoreboard'");
    expect(at).toBeGreaterThan(0);
    const handler = src.slice(at, src.indexOf('});', src.indexOf('getFunnelScoreboard(', at)));
    const gate = handler.indexOf('if (!isAdminAuthorized(req))');
    expect(gate).toBeGreaterThan(0);
    expect(handler.indexOf('return res.status(401)', gate)).toBeGreaterThan(gate);
    expect(gate).toBeLessThan(handler.indexOf('getFunnelScoreboard('));
    const users: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = path.join(dir, e.name);
        if (e.isDirectory()) walk(rel);
        else if (/\.(ts|mts|js|mjs)$/.test(e.name) && /getFunnelScoreboard|getPrincipalFunnel/.test(read(rel))) users.push(rel);
      }
    };
    walk('src');
    expect(users.sort()).toEqual(['src/index.ts', 'src/lib/funnel-scoreboard.ts']);
  });
});

// ── the real database: rows written by logRequest in the context CH1's /mcp layer builds ─────────

const SQLITE = !process.env.DATABASE_URL;
const WHOLE_IP = '9.129.7.0';        // inside the pinned snapshot's 9.129.0.0/16 — a whole /24
const OTHER_WHOLE_IP = '9.129.8.0';  // another whole /24 of the same prefix
const OPENAI_UA = 'openai-mcp/1.0.0';
const anonymous: LicenseInfo = { tier: 'free', key: null, outcome: 'ABSENT', anonymous: true };
const METERED = ALWAYS_BILLABLE_TOOLS[0] ?? VERDICT_BILLABLE_TOOLS[0];
const UNMETERED = UNMETERED_TOOLS[0];

async function ctxFor(ip: string, subject: string | null, country: string | null) {
  const meta: Record<string, unknown> | undefined = subject === null ? undefined : {
    'openai/subject': subject, 'openai/session': `sess-${subject}`,
    ...(country ? { 'openai/userLocation': { country } } : {}),
  };
  const params: Record<string, unknown> = { name: METERED, arguments: { coin: 'BTC' } };
  if (meta) params._meta = meta;
  const principal = await resolveCallerPrincipal({
    license: anonymous, ip, userAgent: OPENAI_UA, message: { jsonrpc: '2.0', id: 1, method: 'tools/call', params },
  });
  return { license: anonymous, sessionId: `s-${subject ?? 'none'}`, ipHash: hashIp(ip), userAgent: OPENAI_UA, isAutomated: false, principal };
}

describe.runIf(SQLITE)('SCOREBOARD_PRINCIPAL — against request_log as CH1 writes it', () => {
  const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'cqs-gmp-w1-ch2-'));
  let original: string | undefined;
  // Every row after the recording bound, as every real principal row is.
  const NOW_DB = Date.parse('2027-02-01T12:00:00.000Z');
  const ago = (days: number) => NOW_DB - days * DAY;

  async function call(at: number, ip: string, subject: string | null, country: string | null,
    opts: { tool?: string; bot?: boolean } = {}) {
    vi.setSystemTime(at);
    const ctx = await ctxFor(ip, subject, country);
    requestContext.run(ctx as never, () => logRequest({
      toolName: opts.tool ?? METERED, licenseTier: 'free', responseTimeMs: 1, ipHash: hashIp(ip),
      sessionId: ctx.sessionId, isBotInternal: opts.bot === true,
    }));
  }

  beforeAll(async () => {
    original = process.env.PERFORMANCE_DB_PATH;
    process.env.PERFORMANCE_DB_PATH = path.join(DIR, 'performance.db');
    vi.stubEnv('METER_PRINCIPAL', 'observe');
    closeDb();
    initAnalytics();
    vi.useFakeTimers({ toFake: ['Date'] });
    expect(METERED).toBeTruthy();
    expect(UNMETERED).toBeTruthy();
    await call(ago(40), WHOLE_IP, 'subj-A', 'us');          // A: first call 40 d ago …
    await call(ago(2), WHOLE_IP, 'subj-A', 'us');           // … and again 2 d ago
    await call(ago(5), WHOLE_IP, 'subj-B', 'de');           // B and E share ONE /24: two principals
    await call(ago(4), WHOLE_IP, 'subj-E', null);           // E sent no location
    await call(ago(3), WHOLE_IP, 'subj-C', 'gb');           // C across TWO /24s: one principal
    await call(ago(1), OTHER_WHOLE_IP, 'subj-C', 'gb');
    await call(ago(1), WHOLE_IP, null, null);               // subject-less caller on the same /24: kind ip, no principal
    await call(ago(1), WHOLE_IP, 'subj-F', 'us', { tool: UNMETERED });  // an unmetered call activates nobody
    await call(ago(1), WHOLE_IP, 'subj-G', 'us', { bot: true });        // the internal bot is not a user
    vi.useRealTimers();
  });
  afterAll(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    closeDb();
    try { fs.rmSync(DIR, { recursive: true, force: true }); } catch { /* best-effort */ }
    if (original === undefined) delete process.env.PERFORMANCE_DB_PATH;
    else process.env.PERFORMANCE_DB_PATH = original;
  });
  afterEach(() => { vi.useRealTimers(); });

  const deps: ScoreboardDeps = { ...defaultScoreboardDeps, now: () => NOW_DB };

  it('two subjects on one /24 are two activations; one subject across two /24s is one; ip callers, unmetered calls and the bot are none', async () => {
    const warnings: string[] = [];
    const pf7 = (await getPrincipalFunnel('7', deps, warnings)) as PrincipalFunnel;
    expect(warnings).toEqual([]);
    expect(pf7.activated).toBe(3);                         // B, E, C
    expect(pf7.by_channel).toEqual([expect.objectContaining({ channel: 'chatgpt', principals: 4, activated: 3 })]);
    const pf90 = (await getPrincipalFunnel('90', deps, [])) as PrincipalFunnel;
    expect(pf90.activated).toBe(4);                        // + A
  });

  it('chatgpt activations by the country of the first recorded call; no location is `unknown`', async () => {
    const pf7 = (await getPrincipalFunnel('7', deps, [])) as PrincipalFunnel;
    expect(pf7.chatgpt_by_country).toEqual([
      { country: 'DE', activated: 1 }, { country: 'GB', activated: 1 }, { country: 'unknown', activated: 1 },
    ]);
  });

  it('retention from the recorded first and last call of each principal', async () => {
    const pf = (await getPrincipalFunnel('all', deps, [])) as PrincipalFunnel;
    const r = pf.by_channel[0].retention;
    expect(r).toMatchObject({ d7: 1, d14: 1, d30: 1, d90: null, cohort_size: 4 });   // only A is old enough, and A came back
    expect(pf.recorded_from).toBe(new Date(ago(40)).toISOString());
  });
});

// ── the dashboard: the panel renders from the payload, as text, and only when the key is there ──

async function renderDashboard(payload: unknown) {
  const errors: string[] = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e: Error) => errors.push(String(e?.message ?? e)));
  const dom = new JSDOM(renderFunnelDashboardHtml(), {
    url: 'https://api.algovault.com/dashboard/funnel',
    runScripts: 'dangerously',
    virtualConsole: vc,
    beforeParse: (w) => {
      (w as unknown as { fetch: unknown }).fetch = async () => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(payload)) });
    },
  });
  const doc = dom.window.document;
  const until = Date.now() + 3000;
  while (!(doc.getElementById('foot')?.textContent ?? '').startsWith('Window:')) {
    if (Date.now() > until) throw new Error(`render did not settle: ${errors.join(' | ')}`);
    await new Promise((r) => setTimeout(r, 10));
  }
  return { doc, errors };
}

const MIN_PAYLOAD = {
  computed_at: '2026-12-20T12:00:00.000Z',
  window: { days: 30, from: '2026-11-20T12:00:00.000Z', to: '2026-12-20T12:00:00.000Z' },
  human_funnel: { stages: [{ key: 'i', label: 'Intent', sublabel: 's', count: 1 }, { key: 'p', label: 'Paid', sublabel: 's', count: 0 }], transitions: [{ from: 'Intent', to: 'Paid', rate: 0, drop: 1, verdict: 'r', benchmark: '', low_confidence: true }], biggest_leak: null, by_channel: [] },
  agent_funnel: { stages: [{ key: 'c', label: 'Connected', sublabel: 's', count: 1 }, { key: 'a', label: 'Activated', sublabel: 's', count: 1 }], transitions: [{ from: 'Connected', to: 'Activated', rate: 1, drop: 0, verdict: 'g', benchmark: '', low_confidence: true }], biggest_leak: null, quota_detail: { windowed_hard_block: 0, soft_approaching: 0, all_time_pqls: 0 }, paid_note: 'x.', quota_wall_split: null },
  hold_upside: { avg_calls_per_active_agent: null, external_calls: 0, active_agents: 0, hold_calls: 0, hold_rate: null, trade_calls: 0, non_verdict_calls: 0, caveat: 'c' },
  retention: { by_tier: { free: { d7: null, d14: null, d30: null, d90: null, cohort_size: null }, paid: { d7: null, d14: null, d30: null, d90: null, cohort_size: null } }, by_channel: [], overall: { d7: null }, internal_excluded: 0, coverage_caveat: 'c' },
  daily: [],
  warnings: [],
};
const XSS = '<img src=x onerror=alert(1)>';
const PANEL: PrincipalFunnel = {
  unit: 'principal', recorded_from: '2026-12-11T15:40:00.000Z', window: { key: '30', from: '2026-11-20T12:00:00.000Z' },
  activated: 7,
  by_channel: [{ channel: 'chatgpt', principals: 9, activated: 7, low_confidence: true, retention: { d7: 0.5, d14: null, d30: null, d90: null, d90_matures_on: '2027-03-11', cohort_size: 9 } }],
  chatgpt_by_country: [{ country: 'US', activated: 5 }, { country: XSS, activated: 2 }],
  basis: 'basis text',
};

describe('SCOREBOARD_PRINCIPAL — the dashboard panel', () => {
  it('renders activation and retention per channel, and the country table — every value as text', async () => {
    const { doc, errors } = await renderDashboard({ ...MIN_PAYLOAD, principal_funnel: PANEL });
    expect(errors).toEqual([]);
    const wrap = doc.getElementById('pf-wrap')!;
    expect(wrap).not.toBeNull();
    expect(doc.getElementById('rt-note')!.nextElementSibling).toBe(wrap);
    const rows = [...wrap.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent));
    expect(rows[0]).toEqual(['chatgpt', '7', '9 n<30', '50.0%', '—', '—', '—']);
    expect(rows[1]).toEqual(['US', '5']);
    expect(rows[2]).toEqual([XSS, '2']);
    expect(wrap.querySelector('img')).toBeNull();
    expect(wrap.textContent).toContain('basis text');
  });

  it('a failed read (null) says so; an absent key renders nothing at all', async () => {
    const failed = await renderDashboard({ ...MIN_PAYLOAD, principal_funnel: null });
    expect(failed.errors).toEqual([]);
    expect(failed.doc.getElementById('pf-wrap')?.textContent).toMatch(/unavailable/);
    const absent = await renderDashboard(MIN_PAYLOAD);
    expect(absent.errors).toEqual([]);
    expect(absent.doc.getElementById('pf-wrap')).toBeNull();
  });
});
