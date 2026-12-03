/**
 * OPS-AUDIT-REMEDIATION-HIGH-W3 CH2 — SEC-02 (renderer half) + SEC-07: function-rendered pages
 * render data as TEXT.
 *
 * THE DEFECT (vault audits/SECURITY-AUDIT-MONTHLY-W3, verdicts V2 and V7). The admin `/dashboard`
 * concatenated `request_log.asset` into `innerHTML` (`'<td>' + d.asset`): an anonymous coin of
 * `<img src onerror=…>` ran in the operator's session. `/track-record` concatenated recent-call and
 * venue strings the same way, and four more pages each carried their own partial escaper. The
 * writer half (no markup coin is ever stored) is pinned in coin-identity.test.ts; this file pins
 * the renderer half.
 *
 * WHAT IS PINNED.
 *   - The gate: `scripts/check-landing-escaping.mjs` passes its self-test and PASSES the real tree
 *     (the deploy step gates on both tokens).
 *   - The one helper: `escapeHtml` is inert in element text AND in a quoted attribute, and the text a
 *     browser shows for it is the value itself; the client copy injected into page scripts is the
 *     same function (same output on every probe) and is safe to embed in a template literal or a
 *     <script> element.
 *   - Every page, driven through its real script in jsdom with markup in every data field it
 *     renders, shows that markup as text: no element is created from data and no handler runs.
 *   - The per-page escapers are gone from the pages this wave owns.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { JSDOM, VirtualConsole, type DOMWindow } from 'jsdom';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { escapeHtml, ESCAPE_HTML_CLIENT_SRC } from '../../src/lib/html-escape.js';

const ROOT = resolve(__dirname, '../..');
const GATE = resolve(ROOT, 'scripts/check-landing-escaping.mjs');
const ORIGIN = 'https://api.algovault.com';

/** A payload that becomes an element, and runs, wherever it is parsed as markup. */
const XSS = '<img src=x onerror="window.__xss=(window.__xss||0)+1">';
/** The same, built to break out of a double-quoted attribute first. */
const XSS_ATTR = '"><img src=x onerror="window.__xss=(window.__xss||0)+1">';

function gate(args: string[]): { out: string; code: number } {
  try {
    return { out: execFileSync(process.execPath, [GATE, ...args], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }), code: 0 };
  } catch (e) {
    const err = e as { stdout?: string; status?: number };
    return { out: String(err.stdout ?? ''), code: err.status ?? -1 };
  }
}

describe('the escaping gate', () => {
  it('self-test PASSES and the real tree PASSES — each on its own token', { timeout: 60_000 }, () => {
    const st = gate(['--self-test']);
    expect(st.out.split('\n')).toContain('LANDING_ESCAPING_SELFTEST=PASS');
    expect(st.code).toBe(0);
    const run = gate([]);
    expect(run.out.split('\n')).toContain('LANDING_ESCAPING_VERDICT=PASS');
    expect(run.code).toBe(0);
  });
});

describe('the one helper — src/lib/html-escape.ts', () => {
  const PROBES: unknown[] = [
    'BTC', 'kPEPE', 'S&P 500', 'Meme & Micro', '<b>x</b>', XSS, XSS_ATTR, `it's "quoted"`, '&amp;', '&lt;', '1 < 2 > 0',
    '', '0', 0, 12.5, -3, true, false, NaN, null, undefined, '· — ✦ 🚀', 'a\nb\tc', '</script><script>x()</script>',
  ];

  it('maps exactly & < > " \' and nothing else', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
    expect(escapeHtml('plain-text_1.2/3')).toBe('plain-text_1.2/3');
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
    expect(escapeHtml(0)).toBe('0');
  });

  it('is inert in element text and in a quoted attribute; the browser shows the value itself', () => {
    for (const v of PROBES) {
      const shown = v === null || v === undefined ? '' : String(v);
      const doc = new JSDOM(`<p id="t">${escapeHtml(v)}</p><a id="a" title="${escapeHtml(v)}" data-x='${escapeHtml(v)}'>x</a>`).window.document;
      expect(doc.getElementById('t')!.textContent, JSON.stringify(String(v))).toBe(shown);
      expect(doc.getElementById('t')!.children.length).toBe(0);
      expect(doc.getElementById('a')!.getAttribute('title')).toBe(shown);
      expect(doc.getElementById('a')!.getAttribute('data-x')).toBe(shown);
      expect(doc.querySelectorAll('img, script, b').length).toBe(0);
    }
  });

  it('the client copy is the same function and is safe to embed anywhere', () => {
    const ctx = vm.createContext({});
    vm.runInContext(ESCAPE_HTML_CLIENT_SRC, ctx);
    const client = ctx.escapeHtml as (v: unknown) => string;
    for (const v of PROBES) expect(client(v), JSON.stringify(String(v))).toBe(escapeHtml(v));
    expect(ESCAPE_HTML_CLIENT_SRC).toMatch(/^function escapeHtml\(v\)\{/);
    for (const bad of ['`', '${', '</script', '\n', '\r']) expect(ESCAPE_HTML_CLIENT_SRC.includes(bad), JSON.stringify(bad)).toBe(false);
  });
});

// ── pages, driven with markup in every rendered field ────────────────────────────────────────

interface Page { window: DOMWindow; doc: Document; errors: string[] }

function boot(html: string, path: string, routes: Record<string, unknown>, session: Record<string, string> = {}): Page {
  const errors: string[] = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e: Error) => errors.push(String(e?.message ?? e)));
  const dom = new JSDOM(html, {
    url: ORIGIN + path,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(w) {
      const win = w as unknown as Record<string, any>;
      win.setInterval = () => 0;
      win.tailwind = {};
      for (const [k, v] of Object.entries(session)) win.sessionStorage.setItem(k, v);
      win.fetch = async (u: unknown) => {
        const p = new URL(String(u), win.location.href).pathname;
        const body = routes[p];
        if (body === undefined) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
        const text = JSON.stringify(body);
        return { ok: true, status: 200, json: async () => JSON.parse(text), text: async () => text };
      };
    },
  });
  return { window: dom.window, doc: dom.window.document, errors };
}

async function waitFor(pred: () => boolean, label: string): Promise<void> {
  const until = Date.now() + 3000;
  while (!pred()) {
    if (Date.now() > until) throw new Error(`render did not settle: ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
  await new Promise((r) => setTimeout(r, 30));
}

/** `<img>` elements built from the payload (src `x`, any case — a formatter may upper-case it); the page's own images keep their real `src`. */
const dataImages = (root: ParentNode) => [...root.querySelectorAll('img')].filter((i) => (i.getAttribute('src') ?? '').toLowerCase() === 'x').length;

/** Data rendered as text: nothing was built from it and nothing ran. */
function assertInert(p: Page, within = 'body'): void {
  const root = p.doc.querySelector(within)!;
  expect(p.errors).toEqual([]);
  expect(dataImages(root), 'an <img> was created from data').toBe(0);
  expect((p.window as unknown as { __xss?: number }).__xss, 'a data handler ran').toBeUndefined();
  expect(root.textContent).toContain('onerror="window.__xss');
}

type IndexRenderers = { getDashboardHtml: () => string; getPerformanceDashboardHtml: (o?: { isPublic?: boolean }) => string };
let idx: IndexRenderers;
beforeAll(async () => {
  idx = (await import('../../src/index.js')) as unknown as IndexRenderers;
}, 60_000);

describe('every function-rendered page shows markup data as text', () => {
  it('/dashboard — assets, tools, tiers, latency, skills, rails, observed volume, calibration (V2 harness shape)', async () => {
    const p = boot(idx.getDashboardHtml(), '/dashboard', {
      '/analytics': {
        totalCalls: { allTime: 1, last24h: 1, last7d: 1 }, uniqueSessions: { allTime: 1, last24h: 1 },
        byTool: { [XSS]: 3 }, byTier: { free: XSS },
        topAssets: [{ asset: XSS, calls: 2 }, { asset: 'BTC', calls: XSS_ATTR }],
        toolStats: [{ tool_name: XSS, n: XSS, p50_ms: XSS, p95_ms: XSS, min_ms: XSS, max_ms: XSS, insufficient_data: false }],
        generatedAt: '2026-11-30T12:00:00.000Z',
      },
      '/dashboard/api/skills-analytics': { perSlug: [{ slug: 'quick-btc-check', calls_24h: XSS, calls_7d: XSS, calls_all_time: XSS, last_seen: XSS }], totalInvocations: 1, totalSlugs: 1 },
      '/dashboard/api/payment-rails': {
        rails: [
          { rail: XSS, scheme: XSS, facilitator: XSS, status: 'dark', darkReason: XSS, source: XSS, networks: [{ caip2: XSS, label: XSS_ATTR, isTestnet: null }] },
          { rail: 'stripe', scheme: null, facilitator: null, networks: [], status: 'live', source: 's', observed: { window: XSS, brands: [{ name: XSS, n: XSS }], methodTypes: [{ name: XSS, n: 1 }] } },
        ],
        topology_probed_at: XSS, metrics: { available: true },
        calibration: { window: XSS, n: XSS, threshold: XSS, state: 'INERT', nToThreshold: XSS, thresholdSource: XSS, canaryAttribution: XSS },
      },
    });
    await waitFor(() => (p.doc.getElementById('rails-calibration')?.innerHTML ?? '') !== '' && (p.doc.getElementById('skills-rows')?.children.length ?? 0) > 0, 'dashboard');
    assertInert(p);
    expect(p.doc.getElementById('top-assets')!.textContent).toContain(XSS);
  });

  it('/dashboard — a degraded rails payload: the unavailable reason is text', async () => {
    const p = boot(idx.getDashboardHtml(), '/dashboard', {
      '/analytics': { totalCalls: { allTime: 1, last24h: 1, last7d: 1 }, uniqueSessions: { allTime: 1, last24h: 1 }, byTool: {}, byTier: {}, topAssets: [], toolStats: [], generatedAt: '2026-11-30T12:00:00.000Z' },
      '/dashboard/api/skills-analytics': { perSlug: [], totalInvocations: 0, totalSlugs: 0 },
      '/dashboard/api/payment-rails': { rails: [], metrics: { available: false, reason: XSS } },
    });
    await waitFor(() => (p.doc.getElementById('rails-observed')?.innerHTML ?? '') !== '', 'dashboard degraded');
    assertInert(p);
  });

  it('/track-record — recent rows, every leaderboard dimension, tabs, chips, on-chain line (AC 2.3)', async () => {
    const now = Math.floor(Date.now() / 1000);
    const p = boot(idx.getPerformanceDashboardHtml({ isPublic: true }), '/track-record', {
      '/api/performance-public': {
        totalCalls: 3, period: { from: XSS, to: XSS }, overall: { totalCalls: 3, totalEvaluated: 3, pfeWinRate: 0.9 },
        byCallType: {}, byTimeframe: { [XSS]: { count: 40, pfeWinRate: 0.9 } },
        byAsset: { [XSS]: { count: 50, tier: XSS, pfeWinRate: 0.8 } },
        byExchange: { BINANCE: { count: 60, evaluated: 60, pfeWinRate: 0.91 } },
        byTier: { tier1: { tier: XSS, name: XSS, label: XSS, color: XSS_ATTR, count: 70, evaluated: 70, pfeWinRate: 0.9 } },
        recentSignals: [{ id: XSS_ATTR, coin: XSS, timeframe: XSS, tier: XSS, created_at: now - 30, exchange: XSS }],
        asset_count: 3,
      },
      '/api/merkle-batches': { batches: [{ batch_id: 1, published_at: '2026-11-30T11:00:00.000Z' }], batch_count: 1, total_signals: 3, latest_batch_id: 1, contractAddress: XSS_ATTR },
    });
    const d = p.doc;
    const w = p.window as unknown as Record<string, any>;
    await waitFor(() => (d.getElementById('merkle-stats')?.textContent ?? '').includes('On-Chain Proof'), 'track-record');
    expect(d.getElementById('tr-recent-calls-tbody')!.textContent).toContain(XSS);
    for (const dim of ['tier', 'asset', 'timeframe', 'exchange']) {
      w.setLbDim(dim);
      assertInert(p);
    }
    w.setLbMinN(0);
    w.setLbDim('tier');
    expect(d.getElementById('lb-tbody')!.textContent).toContain(XSS);
    w.activeTfFilter = XSS;
    w.setExchangeFilter('OKX');
    expect(d.getElementById('tr-recent-calls-tbody')!.textContent).toContain(XSS);
    assertInert(p);
    expect(d.querySelector('#merkle-stats a')!.getAttribute('href')).toBe('https://basescan.org/address/' + encodeURIComponent(XSS_ATTR));
  });

  it('/dashboard/funnel — stage labels, channels, notes, wall split, HOLD caveat, footer', async () => {
    const { renderFunnelDashboardHtml } = await import('../../src/lib/funnel-dashboard-html.js');
    const stage = { key: 'k', label: XSS, sublabel: XSS, count: 5 };
    const p = boot(renderFunnelDashboardHtml(), '/dashboard/funnel', {
      '/dashboard/api/funnel-scoreboard': {
        computed_at: XSS, window: { days: XSS },
        human_funnel: {
          stages: [stage, stage], transitions: [{ from: XSS, to: XSS, rate: 0.5, drop: 1, verdict: XSS_ATTR, low_confidence: true }],
          biggest_leak: { from: XSS, to: XSS, rate: 0.5 }, by_channel: [{ channel: XSS, count: 1, pct: 0.5 }],
          engagement_proxy: { track_record_viewed: 1, landing_cta_clicked: 1, caveat: XSS },
        },
        agent_funnel: {
          stages: [stage, stage], transitions: [{ from: XSS, to: XSS, rate: 0.5, drop: 1, verdict: 'g', low_confidence: false }],
          biggest_leak: { from: XSS, to: XSS, rate: 0.5 },
          quota_detail: { windowed_hard_block: 1, soft_approaching: 1, all_time_pqls: 1 }, paid_note: XSS,
          quota_wall_split: {
            cells: [], pooled_sessions: 1, pooled_low_confidence: false, multi_bucket_sessions: 0,
            mix: { daily_pct: 0.5, monthly_pct: 0.5, denominator: 1, excluded_unknown: 0, denominator_note: XSS, suppressed_reason: XSS },
            stages: [], claim: { claims: 1, with_inherited_usage: 0, inherited_usage_total: null, inherited_usage_max: null, first_claim_at: XSS },
            pending: [], unit_note: XSS, cutover_note: XSS, guard_note: XSS, warnings: [XSS],
          },
        },
        hold_upside: { avg_calls_per_active_agent: 1.5, external_calls: 1, active_agents: 1, hold_calls: 1, hold_rate: 0.5, trade_calls: 1, non_verdict_calls: 1, caveat: XSS },
        retention: { by_tier: { free: { d7: 0.1, d14: 0.1, d30: 0.1, d90: null, cohort_size: 1 }, paid: { d7: 0.1, d14: 0.1, d30: 0.1, d90: null, cohort_size: 1 } }, by_channel: [{ channel: XSS, curve: { d7: 0.5, d14: 0.1, d30: 0.1, d90: null, cohort_size: 1 } }], overall: { d7: 0.1 }, internal_excluded: 0, coverage_caveat: XSS },
        source_channels: { by_source: [], coverage_pct: 0.1, classified: 1, total: 1, note: XSS },
        daily: [], warnings: [],
      },
    });
    await waitFor(() => (p.doc.getElementById('foot')?.textContent ?? '').startsWith('Window:'), 'funnel');
    assertInert(p);
    expect(p.doc.getElementById('human')!.textContent).toContain(XSS);
    expect(p.doc.getElementById('wallsplit-note')!.textContent).toContain(XSS);
    expect(p.doc.getElementById('srccov')!.textContent).toContain(XSS); // a text sink shows the value, not its entities
  });

  it('subscribers admin — every row field and every card', async () => {
    const { renderSubscribersAdminHtml } = await import('../../src/lib/subscriber-attribution.js');
    const p = boot(renderSubscribersAdminHtml(), '/dashboard/subscribers', {
      '/api/admin/subscribers': {
        count: XSS, aggregates: { cold: XSS, warm: 1, coldUnknown: 0, byChannel: { [XSS]: XSS }, byCountry: { [XSS]: 1 } },
        subscribers: [{ name: XSS, email: XSS, channel: XSS, country: XSS, tier: XSS, status: XSS, amount_usd: 1, currency: XSS, latency_seconds: 5, cold_subscribe: null, converted_at: XSS }],
      },
    }, { av_admin_key: 'fixture-session-value' });
    await waitFor(() => (p.doc.querySelector('#tbl tbody')?.children.length ?? 0) === 1, 'subscribers');
    assertInert(p);
    expect(p.doc.getElementById('cards')!.textContent).toContain(XSS);
  });

  it('/welcome — the start-free reveal and the email confirmation', async () => {
    const { getWelcomePageHtml } = await import('../../src/lib/welcome-page.js');
    const p = boot(getWelcomePageHtml(null, null, null, { newSignupEnabled: true, oauthProviders: { google: false, github: false } }), '/welcome', {
      '/api/start-free': { ok: true, key: XSS, signal: { verdict: XSS, confidence: XSS } },
      '/api/signup-email': { ok: true },
    });
    const d = p.doc;
    (d.querySelector('.startfree-block button') as HTMLButtonElement).click();
    await waitFor(() => (d.getElementById('startfree-result')?.innerHTML ?? '') !== '', 'welcome start-free');
    assertInert(p, '#startfree-result');
    // A valid-looking address can still carry markup: only `@` and `.` positions are checked.
    (d.getElementById('signup-email-input') as HTMLInputElement).value = 'a<img src=x onerror="window.__xss=1">@example.com';
    d.getElementById('signup-email-form')!.dispatchEvent(new p.window.Event('submit', { cancelable: true }));
    await waitFor(() => (d.getElementById('signup-email-block')?.textContent ?? '').includes('account is ready'), 'welcome email');
    expect(dataImages(d.getElementById('signup-email-block')!)).toBe(0);
    expect((p.window as unknown as { __xss?: number }).__xss).toBeUndefined();
  });

  it('/welcome — a tier that is not a plan name renders as text', async () => {
    const { getWelcomePageHtml } = await import('../../src/lib/welcome-page.js');
    const d = new JSDOM(getWelcomePageHtml('av_live_fixture', XSS, 'ada@example.com')).window.document;
    expect(dataImages(d.querySelector('.subtitle')!)).toBe(0);
  });

  it('the shared sign-in card (/welcome, /account, /referral) — the start-free reveal', async () => {
    const { renderSigninComponent } = await import('../../src/lib/signin-component.js');
    const html = '<!doctype html><html><head><title>sign-in card</title></head><body>'
      + renderSigninComponent({ page: 'account', oauthProviders: { google: false, github: false }, newSignupEnabled: true })
      + '</body></html>';
    const p = boot(html, '/account', { '/api/start-free': { ok: true, key: XSS, signal: { verdict: XSS, confidence: XSS } } });
    const d = p.doc;
    (d.querySelector('.avsi-startfree') as HTMLButtonElement).click();
    await waitFor(() => (d.querySelector('.avsi-startfree-result')?.innerHTML ?? '') !== '', 'sign-in start-free');
    assertInert(p, '.avsi-startfree-result');
    expect(d.querySelector('.avsi-startfree-result pre')?.textContent).toBe(XSS);
  });
});

describe('the per-page escapers are retired on every page this wave owns', () => {
  const src = (p: string) => readFileSync(resolve(ROOT, p), 'utf8');

  it('no escSlug, no page-local esc; each client page script carries the injected helper', () => {
    expect(src('src/index.ts')).not.toMatch(/\bescSlug\b/);
    for (const f of ['src/lib/funnel-dashboard-html.ts', 'src/lib/subscriber-attribution.ts', 'src/lib/referral-pages.ts']) {
      expect(src(f), f).not.toMatch(/function esc\(|\besc\(|\(esc\)/);
    }
    expect(src('src/lib/welcome-page.ts')).not.toMatch(/replace\(\/<\/g, '&lt;'\)/);
  });

  it('the injected helper reaches the browser on every page whose script renders data', async () => {
    const { renderFunnelDashboardHtml } = await import('../../src/lib/funnel-dashboard-html.js');
    const { renderSubscribersAdminHtml } = await import('../../src/lib/subscriber-attribution.js');
    const { getWelcomePageHtml } = await import('../../src/lib/welcome-page.js');
    const pages = {
      dashboard: idx.getDashboardHtml(),
      trackRecord: idx.getPerformanceDashboardHtml({ isPublic: true }),
      funnel: renderFunnelDashboardHtml(),
      subscribers: renderSubscribersAdminHtml(),
      welcome: getWelcomePageHtml(null, null, null, { newSignupEnabled: true }),
    };
    for (const [name, html] of Object.entries(pages)) expect(html.includes(ESCAPE_HTML_CLIENT_SRC), name).toBe(true);
  });
});
