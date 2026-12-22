/**
 * OPS-AUDIT-REMEDIATION-HIGH-W3 CH2 (SEC-07) — ruling Q4: ONE render-equality test per page.
 *
 * WHAT THIS PROVES. CH2 routed every value these pages put into HTML through the one escaper
 * (src/lib/html-escape.ts) and retired the per-page `esc` / `escSlug`. Escaping changes how a value
 * is WRITTEN into markup, never what a browser shows for ordinary data. So each page, driven through
 * its real emitted script in jsdom with a fixed, realistic fixture, must build the same document
 * after the change as before it.
 *
 * HOW. Each inline snapshot was captured by this wave with `vitest -u` against the PRE-change
 * renderers (the tree at ee0c3fb0 plus `export` on three src/index.ts renderers, nothing else), then
 * the renderers were changed and the snapshots were left alone. The sign-in card's snapshot was
 * captured the same way later, at 6ec2716d, where src/lib/signin-component.ts was still byte-identical
 * to ee0c3fb0 (an empty `git diff`). `dom` hashes the whole document with
 * every <script> and <style> removed (each element, attribute and text node); `text` hashes its
 * whitespace-normalised text. The capture log is in the vault record
 * (audits/OPS-AUDIT-REMEDIATION-HIGH-W3/evidence.md § CH2). A later wave that changes one of these
 * pages ON PURPOSE re-captures with `vitest -u` and says so in its own record.
 *
 * VACUITY. A hash is only as good as the render behind it — a page whose script died would hash the
 * same broken shell before and after. So every case also asserts that no script raised and that its
 * fixture's values reached the page.
 *
 * DETERMINISM. Inside each window the clock is frozen, `toLocaleString` is pinned to en-US / ISO and
 * timers are stubbed, so a hash is a function of the renderer and the fixture only — never of the
 * host's time zone or locale. The same goes for /welcome's Claude card: it renders from the state
 * record pinned below, because the shipped one changes without a wave (OPS-CLIENT-ROUTE-AUTO-SWITCH-W1).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { JSDOM, VirtualConsole, type DOMWindow } from 'jsdom';
import { createHash } from 'node:crypto';

vi.mock('../../src/lib/integrations-data/client-route-state.json', () => ({
  default: { schema_version: 1, rows: { 'claude-desktop': { state: 'safe', since: '2026-12-22', why: 'pinned', by: 'hand' } } },
}));

const FROZEN = Date.parse('2026-11-30T12:00:00.000Z');
const NOW_S = Math.floor(FROZEN / 1000);
const ORIGIN = 'https://api.algovault.com';

// ── harness ──────────────────────────────────────────────────────────────────────────────────

/** A route answers with a JSON body, `{ __status }` for a failed response, or `{ __throw }` for a body that fails to parse. */
type Routes = Record<string, unknown>;
interface Page { window: DOMWindow; doc: Document; errors: string[]; fetched: string[] }

function pinWindow(w: DOMWindow, routes: Routes, fetched: string[], session: Record<string, string>): void {
  const win = w as unknown as Record<string, any>;
  const RealDate = win.Date;
  const iso = (d: unknown) => RealDate.prototype.toISOString.call(d) as string;
  class FixedDate extends RealDate {
    constructor(...a: unknown[]) { if (a.length) super(...a); else super(FROZEN); }
    static now() { return FROZEN; }
    toLocaleString() { return iso(this); }
    toLocaleDateString() { return iso(this).slice(0, 10); }
    toLocaleTimeString() { return iso(this).slice(11, 19); }
  }
  win.Date = FixedDate;
  const nf = new win.Intl.NumberFormat('en-US');
  win.Number.prototype.toLocaleString = function toLocaleString(this: number) { return nf.format(Number(this)); };
  win.setInterval = () => 0;
  win.tailwind = {};
  for (const [k, v] of Object.entries(session)) win.sessionStorage.setItem(k, v);
  win.fetch = async (u: unknown) => {
    const path = new URL(String(u), win.location.href).pathname;
    fetched.push(path);
    const body = routes[path];
    const status = body === undefined ? 404 : (body as { __status?: number }).__status ?? 200;
    if (status !== 200) return { ok: false, status, json: async () => ({}), text: async () => '' };
    const thrown = (body as { __throw?: string }).__throw;
    if (thrown) return { ok: true, status, json: async () => { throw new win.Error(thrown); }, text: async () => '' };
    const text = JSON.stringify(body);
    return { ok: true, status, json: async () => JSON.parse(text), text: async () => text };
  };
}

/** Boot `html` with its scripts running, fetch answered from `routes`. */
function boot(html: string, path: string, routes: Routes = {}, session: Record<string, string> = {}): Page {
  const errors: string[] = [];
  const fetched: string[] = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e: Error) => errors.push(String(e?.message ?? e)));
  const dom = new JSDOM(html, {
    url: ORIGIN + path,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse: (w) => pinWindow(w, routes, fetched, session),
  });
  return { window: dom.window, doc: dom.window.document, errors, fetched };
}

/** Parse a server-rendered page WITHOUT running its scripts: the server's own output. */
function parse(html: string): Document {
  return new JSDOM(html).window.document;
}

async function waitFor(pred: () => boolean, label: string): Promise<void> {
  const until = Date.now() + 3000;
  while (!pred()) {
    if (Date.now() > until) throw new Error(`render did not settle: ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
  await new Promise((r) => setTimeout(r, 30)); // trailing promise chains
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const norm = (s: string | null | undefined) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** The fingerprint of a document (or one element of it), scripts and styles removed. */
function fingerprint(doc: Document, selector?: string): { dom: string; text: string; chars: number } {
  const root = selector ? doc.querySelector(selector) : doc.documentElement;
  if (!root) throw new Error(`no element ${selector}`);
  const el = root.cloneNode(true) as Element;
  el.querySelectorAll('script, style').forEach((n) => n.remove());
  const text = norm(el.textContent);
  return { dom: sha(el.outerHTML), text: sha(text), chars: text.length };
}

const textOf = (doc: Document, selector = 'body') => norm(doc.querySelector(selector)?.textContent);

// ── renderers ────────────────────────────────────────────────────────────────────────────────

type IndexRenderers = {
  getDashboardHtml: () => string;
  getPerformanceDashboardHtml: (o?: { isPublic?: boolean }) => string;
  getSignupPageHtml: () => string;
};
let idx: IndexRenderers;

beforeAll(async () => {
  vi.useFakeTimers({ now: FROZEN, toFake: ['Date'] });
  idx = (await import('../../src/index.js')) as unknown as IndexRenderers;
}, 60_000);
afterAll(() => { vi.useRealTimers(); });

// ── /dashboard ───────────────────────────────────────────────────────────────────────────────

const ANALYTICS = {
  totalCalls: { allTime: 1582798, last24h: 4210, last7d: 30110 },
  uniqueSessions: { allTime: 9120, last24h: 311 },
  byTool: { get_trade_call: 2100, get_market_regime: 1300, scan_funding_arb: 810 },
  byTier: { free: 3900, pro: 290, x402: 20 },
  topAssets: [{ asset: 'BTC', calls: 1200 }, { asset: 'ETH', calls: 640 }, { asset: 'kPEPE', calls: 75 }],
  toolStats: [
    { tool_name: 'get_trade_call', n: 2100, p50_ms: 812, p95_ms: 2390, min_ms: 140, max_ms: 9120, insufficient_data: false },
    { tool_name: 'scan_market_regimes', n: 3, p50_ms: null, p95_ms: null, min_ms: null, max_ms: null, insufficient_data: true },
  ],
  generatedAt: '2026-11-30T11:59:30.000Z',
};
const SKILLS = {
  perSlug: [
    { slug: 'quick-btc-check', calls_24h: 3, calls_7d: 19, calls_all_time: 240, last_seen: '2026-11-30T10:15:00.000Z' },
    { slug: 'portfolio-scanner', calls_24h: 0, calls_7d: 2, calls_all_time: 31, last_seen: 'yesterday' },
  ],
  totalInvocations: 271,
  totalSlugs: 2,
};
const RAILS = {
  rails: [
    {
      rail: 'x402', scheme: 'exact', facilitator: 'cdp', status: 'live', source: 'x402.ts',
      networks: [
        { caip2: 'eip155:8453', label: 'Base', isTestnet: false },
        { caip2: 'eip155:84532', label: 'eip155:84532', isTestnet: true },
        { caip2: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', label: 'Solana', isTestnet: null },
      ],
    },
    { rail: 'circle-gateway', scheme: 'batched', facilitator: null, networks: [], status: 'dark', darkReason: 'GATEWAY_ENABLED is off', source: 'circle-gateway.ts' },
    {
      rail: 'stripe', scheme: null, facilitator: 'stripe', networks: [], status: 'live', source: 'stripe.ts',
      observed: { window: '30d', brands: [{ name: 'visa', n: 7 }, { name: null, n: 1 }], methodTypes: [{ name: 'card', n: 8 }] },
    },
  ],
  topology_probed_at: '2026-11-30T11:58:00.000Z',
  metrics: { available: true },
  calibration: { window: '30d', n: 8, threshold: 50, state: 'INERT', nToThreshold: 42, thresholdSource: 'ops/decline-calibration.json', canaryAttribution: 'Canary payments excluded.' },
};

async function dashboard(routes: Routes): Promise<Page> {
  const p = boot(idx.getDashboardHtml(), '/dashboard', routes);
  const d = p.doc;
  await waitFor(() => (d.getElementById('rails-calibration')?.innerHTML ?? '') !== '' || (d.getElementById('rails-rows')?.textContent ?? '').includes('Failed'), 'dashboard rails');
  await waitFor(() => (d.getElementById('skills-rows')?.children.length ?? 0) > 0, 'dashboard skills');
  return p;
}

describe('/dashboard (getDashboardHtml) — renders the same document', () => {
  it('full data: KPIs, tables, latency, skills, rails, observed volume, calibration', async () => {
    const p = await dashboard({ '/analytics': ANALYTICS, '/dashboard/api/skills-analytics': SKILLS, '/dashboard/api/payment-rails': RAILS });
    expect(p.errors).toEqual([]);
    const t = textOf(p.doc);
    for (const v of ['kPEPE', 'get_trade_call', 'quick-btc-check', 'yesterday', 'eip155:84532', 'Solana', 'GATEWAY_ENABLED is off', '(none recorded) n=1', 'Canary payments excluded.', '2026-11-30 10:15Z']) expect(t).toContain(v);
    expect(fingerprint(p.doc)).toMatchInlineSnapshot(`
      {
        "chars": 2123,
        "dom": "f429fddc96959227",
        "text": "ebf63fc4d0cb2087",
      }
    `);
  });

  it('degraded: empty tables, a failed skills fetch, metrics unavailable', async () => {
    const p = await dashboard({
      '/analytics': { ...ANALYTICS, byTool: {}, topAssets: [], toolStats: [] },
      '/dashboard/api/skills-analytics': { __status: 500 },
      '/dashboard/api/payment-rails': { rails: [], metrics: { available: false, reason: 'STRIPE_SECRET_KEY not set' } },
    });
    expect(p.errors).toEqual([]);
    const t = textOf(p.doc);
    for (const v of ['No data yet', 'Failed to load skills analytics: HTTP 500', 'No rails resolved', 'STRIPE_SECRET_KEY not set']) expect(t).toContain(v);
    expect(fingerprint(p.doc)).toMatchInlineSnapshot(`
      {
        "chars": 955,
        "dom": "2776bd76333b4fb6",
        "text": "9c76f4459648436a",
      }
    `);
  });

  it('no observed rail and no calibration state', async () => {
    const p = await dashboard({
      '/analytics': ANALYTICS,
      '/dashboard/api/skills-analytics': SKILLS,
      '/dashboard/api/payment-rails': { ...RAILS, rails: RAILS.rails.slice(0, 2), calibration: null },
    });
    expect(p.errors).toEqual([]);
    const t = textOf(p.doc);
    for (const v of ['no observed payment data yet', 'calibration state unavailable']) expect(t).toContain(v);
    expect(fingerprint(p.doc)).toMatchInlineSnapshot(`
      {
        "chars": 1775,
        "dom": "9a8dc0916440f801",
        "text": "a9d4c1c00b9aa305",
      }
    `);
  });
});

// ── /track-record ────────────────────────────────────────────────────────────────────────────

const TR_PERF = {
  totalCalls: 1234567,
  period: { from: '2026-01-01', to: '2026-11-30' },
  overall: { totalCalls: 1234567, totalEvaluated: 1100000, pfeWinRate: 0.912 },
  byCallType: { BUY: { count: 600000, pfeWinRate: 0.91 }, SELL: { count: 500000, pfeWinRate: 0.9 } },
  byTimeframe: {
    '5m': { count: 300, pfeWinRate: 0.9 },
    '1h': { count: 500, pfeWinRate: 0.921 },
    '4h': { count: 120, pfeWinRate: 0.88 },
    '1d': { count: 50, pfeWinRate: 0.8 },
  },
  byAsset: {
    BTC: { count: 400, tier: 1, pfeWinRate: 0.93 },
    SOL: { count: 200, tier: 2, pfeWinRate: 0.9 },
    NVDA: { count: 90, tier: 3, pfeWinRate: 0.89 },
    kPEPE: { count: 12, tier: 4, pfeWinRate: 0.75 },
  },
  byExchange: {
    BINANCE: { count: 520, evaluated: 500, pfeWinRate: 0.918, byTimeframe: { '1h': { count: 200, pfeWinRate: 0.92 } }, byTier: {} },
    OKX: { count: 310, evaluated: 300, pfeWinRate: 0.925 },
    HL: { count: 25, evaluated: 25, pfeWinRate: 0.903 },
    MEXC: { count: 140, evaluated: 0, pfeWinRate: null },
  },
  byTier: {
    tier1: { tier: 1, name: 'Blue Chip', label: 'Tier 1', color: '#58a6ff', count: 400, evaluated: 380, pfeWinRate: 0.93, assets: ['BTC', 'ETH'] },
    tier2: { tier: 2, name: 'Major Alts', label: 'Tier 2', color: '#3fb950', count: 200, evaluated: 190, pfeWinRate: 0.9, assets: ['SOL'] },
    tier3: { tier: 3, name: 'TradFi', label: 'Tier 3', color: '#bc8cff', count: 90, evaluated: 80, pfeWinRate: 0.89, assets: ['NVDA'] },
    tier4: { tier: 4, name: 'Meme & Micro', color: '#d29922', count: 12, evaluated: 12, pfeWinRate: 0.75, assets: ['kPEPE'] },
  },
  recentSignals: [
    { id: 1597841, coin: 'BTC', timeframe: '1h', tier: 1, created_at: NOW_S - 40, exchange: 'BINANCE' },
    { id: 1597840, coin: 'NVDA', timeframe: '2h', tier: 3, created_at: NOW_S - 125, exchange: 'OKX' },
    { id: 1597839, coin: 'kPEPE', timeframe: '5m', tier: 4, created_at: NOW_S - 7300, exchange: 'HL' },
    { id: 1597838, coin: 'SOL', timeframe: '4h', tier: 2, created_at: NOW_S - 200000 },
  ],
  methodology: 'PFE',
  totalHolds: 500,
  holdsByTier: {},
  hold_rate: 0.3,
  asset_count: 1748,
  exchange_count: 15,
  timeframe_count: 10,
  shadow_venue_count: 2,
  funding_venue_count: 5,
};
const TR_MERKLE = {
  batches: [{ batch_id: 236, merkle_root: '0x' + 'c0'.repeat(32), signal_count: 28, tx_hash: '0x' + '0a'.repeat(32), block_number: '64465652', published_at: '2026-11-30T11:05:00.000Z' }],
  batch_count: 236,
  total_signals: 1582798,
  latest_batch_id: 236,
  contractAddress: '0x' + 'ab'.repeat(20),
};
const TR_BANDS = { bands: [] };

describe('/track-record (getPerformanceDashboardHtml) — renders the same document', () => {
  it('load, then every leaderboard dimension, the empty states and the filters', async () => {
    const p = boot(idx.getPerformanceDashboardHtml({ isPublic: true }), '/track-record', {
      '/api/performance-public': TR_PERF, '/api/merkle-batches': TR_MERKLE, '/api/confidence-bands-public': TR_BANDS,
    });
    const d = p.doc;
    const w = p.window as unknown as Record<string, any>;
    await waitFor(() => (d.getElementById('merkle-stats')?.textContent ?? '').includes('On-Chain Proof'), 'track-record merkle');
    expect(p.errors).toEqual([]);
    const t = textOf(d);
    for (const v of ['#1597841', '40s ago', '2m ago', '2h ago', '2d ago', 'kPEPE', 'NVDA', 'Binance', 'OKX', '1,582,798', 'All Assets', 'Tier 3 ✦', 'ALL Exchanges']) expect(t).toContain(v);

    const states: Record<string, unknown> = { load: fingerprint(d) };
    w.setLbMinN(0);
    w.setLbDim('tier');
    expect(textOf(d, '#lb-tbody')).toContain('Meme & Micro');
    states.tier = fingerprint(d);
    w.setLbDim('asset');
    expect(textOf(d, '#lb-tbody')).toContain('small sample');
    states.asset = fingerprint(d);
    w.setLbDim('timeframe');
    states.timeframe = fingerprint(d);
    w.setLbMinN(1000000);
    expect(textOf(d, '#lb-tbody')).toContain('No segments at n');
    states.emptyLeaderboard = fingerprint(d);
    w.activeTfFilter = '4h';
    w.setExchangeFilter('MEXC');
    expect(textOf(d, '#tr-recent-calls-tbody')).toContain('No trade calls for 4h yet.');
    states.emptyRecent = fingerprint(d);
    w.activeTfFilter = 'all';
    w.setExchangeFilter('all');
    w.setTierFilter('4');
    expect(textOf(d, '#tr-recent-calls-tbody')).toContain('kPEPE');
    states.tierFilter = fingerprint(d);
    w.setTierFilter('all');
    w.setExchangeFilter('OKX');
    states.exchangeFilter = fingerprint(d);
    expect(p.errors).toEqual([]);
    expect(states).toMatchInlineSnapshot(`
      {
        "asset": {
          "chars": 4053,
          "dom": "a60109965d85d04e",
          "text": "2e1a547d38f2b01b",
        },
        "emptyLeaderboard": {
          "chars": 4035,
          "dom": "5b14f5e7dcc920ab",
          "text": "8d656dfa0038bf93",
        },
        "emptyRecent": {
          "chars": 3941,
          "dom": "d5ece27ea578c29b",
          "text": "aeedf919d629f0e2",
        },
        "exchangeFilter": {
          "chars": 3940,
          "dom": "fefa82fc828f9207",
          "text": "63f436b6e9dc93c5",
        },
        "load": {
          "chars": 3975,
          "dom": "f5b3f1ae42bdeda5",
          "text": "877b3276e0df634a",
        },
        "tier": {
          "chars": 4058,
          "dom": "f702916334e289d1",
          "text": "f6fe36c6f4fb627c",
        },
        "tierFilter": {
          "chars": 3937,
          "dom": "a62f6799a7c6a375",
          "text": "f3c01a5b9ed9901f",
        },
        "timeframe": {
          "chars": 4012,
          "dom": "efc5a9cd2e57fcf2",
          "text": "dbd27e3c0f365273",
        },
      }
    `);
  });
});

// ── /signup ──────────────────────────────────────────────────────────────────────────────────

describe('/signup (getSignupPageHtml) — the server renders the same document', () => {
  it('static render', () => {
    const d = parse(idx.getSignupPageHtml());
    expect(textOf(d)).toContain('Hyperliquid');
    expect(fingerprint(d)).toMatchInlineSnapshot(`
      {
        "chars": 1761,
        "dom": "dd4c08540b5c5fc5",
        "text": "e35cff6a9a04378a",
      }
    `);
  });
});

// ── /dashboard/funnel ────────────────────────────────────────────────────────────────────────

const FUNNEL = {
  computed_at: '2026-11-30T11:00:00.000Z',
  window: { days: 30, from: '2026-10-31T11:00:00.000Z', to: '2026-11-30T11:00:00.000Z' },
  human_funnel: {
    window: '30',
    stages: [
      { key: 'intent', label: 'Paid-plan intent', sublabel: 'classified human', count: 120 },
      { key: 'account', label: 'Account', sublabel: 'email or OAuth', count: 40 },
      { key: 'paid', label: 'Paid', sublabel: 'Stripe', count: 3 },
    ],
    transitions: [
      { from: 'Paid-plan intent', to: 'Account', rate: 0.333, drop: 80, verdict: 'a', benchmark: '30-55%', low_confidence: false },
      { from: 'Account', to: 'Paid', rate: 0.075, drop: 37, verdict: 'r', benchmark: '', low_confidence: true },
    ],
    biggest_leak: { from: 'Account', to: 'Paid', rate: 0.075 },
    by_channel: [{ channel: 'direct', count: 70, pct: 0.58 }, { channel: 'tg_bot', count: 30, pct: 0.25 }, { channel: 'x_post', count: 20, pct: 0.17 }],
    engagement_proxy: { track_record_viewed: 900, landing_cta_clicked: 140, caveat: 'Views are page loads, not people.' },
    ai_referral: { by_source: [{ source: 'ai_chatgpt', count: 4, pct: 0.8 }, { source: 'ai_perplexity', count: 1, pct: 0.2 }], total: 5, floor_note: 'A floor: referrers are often stripped.' },
  },
  agent_funnel: {
    window: '30',
    stages: [
      { key: 'connect', label: 'Connected', sublabel: 'MCP / API', count: 5000 },
      { key: 'activated', label: 'Activated', sublabel: '1+ call', count: 3100 },
      { key: 'quota', label: 'Quota edge', sublabel: 'soft or hard', count: 210 },
      { key: 'paid', label: 'x402 paid', sublabel: 'distinct wallets', count: 7 },
    ],
    transitions: [
      { from: 'Connected', to: 'Activated', rate: 0.62, drop: 1900, verdict: 'g', benchmark: '', low_confidence: false },
      { from: 'Activated', to: 'Quota edge', rate: 0.068, drop: 2890, verdict: 'a', benchmark: '', low_confidence: false },
      { from: 'Quota edge', to: 'x402 paid', rate: 0.033, drop: 203, verdict: 'r', benchmark: '', low_confidence: false },
    ],
    biggest_leak: { from: 'Quota edge', to: 'x402 paid', rate: 0.033 },
    quota_detail: { windowed_hard_block: 31, soft_approaching: 20, all_time_pqls: 10 },
    paid_detail: { distinct_wallets: 3, payments: 7, repeat_payers: [] },
    paid_note: 'Distinct paying WALLETS. Secondary count elsewhere.',
    quota_wall_split: {
      cells: [
        { bucket: 'daily', sessions: 34, rows: 1512, activated_to_wall: 0.41, low_confidence: false, suppressed_reason: null },
        { bucket: 'monthly', sessions: 7, rows: 25543, activated_to_wall: null, low_confidence: true, suppressed_reason: 'n=7 under 30 for this cell' },
        { bucket: 'unknown', sessions: 21, rows: 51741, activated_to_wall: null, low_confidence: true, suppressed_reason: 'no discriminator' },
      ],
      pooled_sessions: 62,
      pooled_low_confidence: false,
      multi_bucket_sessions: 6,
      mix: { daily_pct: 0.83, monthly_pct: 0.17, denominator: 41, excluded_unknown: 21, denominator_note: 'denominator = daily + monthly distinct sessions', low_confidence: false, suppressed_reason: null },
      stages: [
        { event_type: 'quota_hit_block', sessions: { daily: 13, monthly: 7, unknown: 18 }, rows: { daily: 2678, monthly: 47095, unknown: 51741 }, multi_bucket_sessions: 6, discriminator_cutover: { absent_until: '2026-08-09T08:32:21.957Z', live_since: '2026-08-09T08:35:52.505Z' }, window_predates_cutover: false },
      ],
      claim: { claims: 1, with_inherited_usage: 1, inherited_usage_total: 115, inherited_usage_max: 115, first_claim_at: '2026-08-16T07:44:49.919Z' },
      pending: [{ id: 'wall_to_paid', question: 'Does a daily wall convert differently?', blocker: 'no session_id on payments', evidence: 'structural' }],
      unit_note: 'sessions = DISTINCT session_id.',
      cutover_note: 'Each stage carries its OWN bounds.',
      guard_note: 'n under 30 is applied PER CELL.',
      warnings: ['daily cell young', 'monthly cell thin'],
    },
  },
  hold_upside: { upside: [], avg_calls_per_active_agent: 12.345, external_calls: 38000, active_agents: 3080, hold_calls: 30000, hold_rate: 0.79, trade_calls: 6000, non_verdict_calls: 2000, caveat: 'External calls only.' },
  retention: {
    by_tier: { free: { d7: 0.2, d14: 0.15, d30: 0.1, d90: null, cohort_size: 900 }, paid: { d7: 0.8, d14: 0.75, d30: 0.7, d90: 0.6, cohort_size: 12 } },
    by_channel: [
      { channel: 'direct', curve: { d7: 0.31, d14: 0.2, d30: 0.12, d90: null, cohort_size: 600 } },
      { channel: 'smithery', curve: { d7: 0.12, d14: 0.1, d30: 0.05, d90: null, cohort_size: 120 } },
    ],
    overall: { d7: 0.25 },
    internal_excluded: 3,
    coverage_caveat: 'Sessions without a src tag count as direct.',
  },
  source_channels: {
    by_source: [{ source: 'x', medium: 'social', count: 40, pct: 0.4, low_confidence: false }, { source: 'reddit', medium: 'social', count: 9, pct: 0.09, low_confidence: true }],
    coverage_pct: 0.49, classified: 49, total: 100, note: 'First-touch only.',
  },
  client_activity_24h: null,
  daily: [{ date: '2026-11-29', signup_intent: 4, conversions: 0 }, { date: '2026-11-30', signup_intent: 6, conversions: 1 }],
  warnings: [],
};

async function funnel(payload: unknown): Promise<Page> {
  const { renderFunnelDashboardHtml } = await import('../../src/lib/funnel-dashboard-html.js');
  const p = boot(renderFunnelDashboardHtml(), '/dashboard/funnel', { '/dashboard/api/funnel-scoreboard': payload });
  await waitFor(() => (p.doc.getElementById('foot')?.textContent ?? '').startsWith('Window:'), 'funnel render');
  return p;
}

describe('/dashboard/funnel (renderFunnelDashboardHtml) — renders the same document', () => {
  it('full payload: both funnels, leaks, channels, wall split, HOLD panel, detail panels', async () => {
    const p = await funnel(FUNNEL);
    expect(p.errors).toEqual([]);
    const t = textOf(p.doc);
    for (const v of ['Paid-plan intent', 'Biggest leak: Account', 'x_post', 'Views are page loads, not people.', 'Wall mix: daily 83.0%', 'daily cell young', 'first ever 2026-08-16T07:44:49.919Z', '12.3', 'External calls only.', 'First-touch only.', 'Sessions without a src tag count as direct.']) expect(t).toContain(v);
    expect(fingerprint(p.doc)).toMatchInlineSnapshot(`
      {
        "chars": 6560,
        "dom": "296a7b0914c28a69",
        "text": "52ce750992b4d056",
      }
    `);
  });

  it('suppressed mix, no leak, no channels, no claim date, no warnings', async () => {
    const qws = FUNNEL.agent_funnel.quota_wall_split;
    const p = await funnel({
      ...FUNNEL,
      human_funnel: { ...FUNNEL.human_funnel, biggest_leak: null, by_channel: [] },
      agent_funnel: { ...FUNNEL.agent_funnel, quota_wall_split: { ...qws, mix: { ...qws.mix, suppressed_reason: 'n=21 < 30 across daily+monthly' }, claim: { ...qws.claim, first_claim_at: null }, warnings: [] } },
      hold_upside: { ...FUNNEL.hold_upside, avg_calls_per_active_agent: null },
    });
    expect(p.errors).toEqual([]);
    expect(textOf(p.doc)).toContain('Wall mix suppressed — n=21 < 30 across daily+monthly.');
    expect(fingerprint(p.doc)).toMatchInlineSnapshot(`
      {
        "chars": 6257,
        "dom": "aaecd3402c5d6871",
        "text": "90372730cf91944b",
      }
    `);
  });
});

// ── /dashboard/subscribers ───────────────────────────────────────────────────────────────────

const SUBSCRIBERS = {
  count: 2,
  aggregates: { cold: 1, warm: 1, coldUnknown: 0, byChannel: { direct: 1, tg_bot: 1 }, byCountry: { US: 1, SG: 1 } },
  subscribers: [
    { name: 'Ada Lovelace', email: 'ada@example.com', channel: 'direct', country: 'US', tier: 'pro', status: 'active', amount_usd: 49, currency: 'usd', latency_seconds: 95, cold_subscribe: true, converted_at: '2026-11-20T10:00:00.000Z' },
    { name: null, email: 'b@example.org', channel: 'tg_bot', country: null, tier: 'starter', status: 'trialing', amount_usd: 9.5, currency: 'eur', latency_seconds: 7300, cold_subscribe: false, converted_at: null },
  ],
};

describe('subscribers admin (renderSubscribersAdminHtml) — renders the same document', () => {
  it('cards and rows, null fields included', async () => {
    const { renderSubscribersAdminHtml } = await import('../../src/lib/subscriber-attribution.js');
    const p = boot(renderSubscribersAdminHtml(), '/dashboard/subscribers', { '/api/admin/subscribers': SUBSCRIBERS }, { av_admin_key: 'fixture-session-value' });
    await waitFor(() => (p.doc.querySelector('#tbl tbody')?.children.length ?? 0) === 2, 'subscribers rows');
    expect(p.errors).toEqual([]);
    const t = textOf(p.doc);
    for (const v of ['Ada Lovelace', 'b@example.org', '$49.00', '$9.50 EUR', '2h', 'direct 1 tg_bot 1', 'US 1 SG 1']) expect(t).toContain(v);
    expect(fingerprint(p.doc)).toMatchInlineSnapshot(`
      {
        "chars": 541,
        "dom": "dc279a5d3a8d0022",
        "text": "e7a057ac4e6708bf",
      }
    `);
  });

  it('a failed load', async () => {
    const { renderSubscribersAdminHtml } = await import('../../src/lib/subscriber-attribution.js');
    const p = boot(renderSubscribersAdminHtml(), '/dashboard/subscribers', { '/api/admin/subscribers': { __throw: 'Unexpected end of JSON input' } }, { av_admin_key: 'fixture-session-value' });
    await waitFor(() => (p.doc.getElementById('err')?.textContent ?? '') !== '', 'subscribers error');
    expect(p.errors).toEqual([]);
    expect(textOf(p.doc, '#err')).toMatch(/^Load failed: /);
    expect(fingerprint(p.doc)).toMatchInlineSnapshot(`
      {
        "chars": 375,
        "dom": "141e8dbebb812f8b",
        "text": "88262e14b981d601",
      }
    `);
  });
});

// ── /welcome ─────────────────────────────────────────────────────────────────────────────────

describe('/welcome (getWelcomePageHtml) — renders the same document', () => {
  it('organic visit: start-free reveal, then the email form', async () => {
    const { getWelcomePageHtml } = await import('../../src/lib/welcome-page.js');
    const html = getWelcomePageHtml(null, null, null, { newSignupEnabled: true, oauthProviders: { google: false, github: false } });
    const p = boot(html, '/welcome', {
      '/api/start-free': { ok: true, key: 'av_free_fixture0123456789', signal: { verdict: 'BUY', confidence: 72 } },
      '/api/signup-email': { ok: true },
    });
    const d = p.doc;
    const states: Record<string, unknown> = { load: fingerprint(d) };
    (d.querySelector('.startfree-block button') as HTMLButtonElement).click();
    await waitFor(() => (d.getElementById('startfree-result')?.innerHTML ?? '') !== '', 'welcome start-free');
    expect(textOf(d, '#startfree-result')).toContain('BTC 1h: BUY · confidence 72');
    expect(textOf(d, '#startfree-result')).toContain('av_free_fixture0123456789');
    states.startFree = fingerprint(d);
    (d.getElementById('signup-email-input') as HTMLInputElement).value = 'ada@example.com';
    d.getElementById('signup-email-form')!.dispatchEvent(new p.window.Event('submit', { cancelable: true }));
    await waitFor(() => (d.getElementById('signup-email-block')?.textContent ?? '').includes('account is ready'), 'welcome email');
    expect(textOf(d, '#signup-email-block')).toContain('ada@example.com');
    states.email = fingerprint(d);
    expect(p.errors).toEqual([]);
    expect(states).toMatchInlineSnapshot(`
      {
        "email": {
          "chars": 2601,
          "dom": "9f968a90d67ac534",
          "text": "c81c8a7bf1b3ece4",
        },
        "load": {
          "chars": 2534,
          "dom": "989f2ca9f1962ca3",
          "text": "ba9aa1017b63f78e",
        },
        "startFree": {
          "chars": 2638,
          "dom": "46e5a8f22739c1ce",
          "text": "8a94ad807040b71f",
        },
      }
    `);
  });

  it('paid arrival: key, tier and email from the server', async () => {
    const { getWelcomePageHtml } = await import('../../src/lib/welcome-page.js');
    const d = parse(getWelcomePageHtml('av_live_fixture0123456789', 'pro', 'ada@example.com'));
    expect(textOf(d)).toContain('Pro plan activated');
    expect(fingerprint(d)).toMatchInlineSnapshot(`
      {
        "chars": 2149,
        "dom": "270e099d8e8ee5c5",
        "text": "187f8cbe6508a9c4",
      }
    `);
  });
});

// ── the shared sign-in card ──────────────────────────────────────────────────────────────────

describe('the shared sign-in card (renderSigninComponent, on /welcome, /account and /referral) — renders the same document', () => {
  it('start-free reveal, then the email form', async () => {
    const { renderSigninComponent } = await import('../../src/lib/signin-component.js');
    const html = '<!doctype html><html><head><title>sign-in card</title></head><body>'
      + renderSigninComponent({ page: 'welcome', oauthProviders: { google: true, github: true }, newSignupEnabled: true, src: 'fixture_src' })
      + '</body></html>';
    const p = boot(html, '/welcome', {
      '/api/start-free': { ok: true, key: 'av_free_fixture0123456789', signal: { verdict: 'BUY', confidence: 72 } },
      '/api/signup-email': { ok: true },
    });
    const d = p.doc;
    const states: Record<string, unknown> = { load: fingerprint(d) };
    (d.querySelector('.avsi-startfree') as HTMLButtonElement).click();
    await waitFor(() => (d.querySelector('.avsi-startfree-result')?.innerHTML ?? '') !== '', 'sign-in start-free');
    expect(textOf(d, '.avsi-startfree-result')).toContain('BTC 1h: BUY · confidence 72');
    expect(textOf(d, '.avsi-startfree-result')).toContain('av_free_fixture0123456789');
    states.startFree = fingerprint(d);
    (d.querySelector('.avsi-email-input') as HTMLInputElement).value = 'ada@example.com';
    d.querySelector('.avsi-email-form')!.dispatchEvent(new p.window.Event('submit', { cancelable: true }));
    await waitFor(() => (d.querySelector('.avsi-email-msg')?.textContent ?? '').includes('Check your email'), 'sign-in email');
    states.email = fingerprint(d);
    expect(p.fetched).toEqual(['/api/start-free', '/api/signup-email']);
    expect(p.errors).toEqual([]);
    expect(states).toMatchInlineSnapshot(`
      {
        "email": {
          "chars": 466,
          "dom": "033904f95fd7fd9a",
          "text": "d6a178b1fa69d84c",
        },
        "load": {
          "chars": 311,
          "dom": "e994357e4cb2b1b3",
          "text": "e601335e6ff82ebf",
        },
        "startFree": {
          "chars": 420,
          "dom": "b89797815042fd54",
          "text": "f331f7aa9232e386",
        },
      }
    `);
  });
});

// ── referral pages ───────────────────────────────────────────────────────────────────────────

describe('referral pages (referral-pages.ts) — the server renders the same documents', () => {
  it('terms, stats, signup form, landing, join, admin overview, admin payouts', async () => {
    const r = await import('../../src/lib/referral-pages.js');
    const pages = {
      terms: r.renderReferralTermsPage(),
      stats: r.renderReferralStatsPage({
        code: 'ADA42', baseUrl: 'https://algovault.com', clicks: 120, signups: 9, conversions: 2, bonusRemaining: 300,
        accruedUsdE2: 1234, creditedUsdE2: 500, usdcPendingUsdE2: 734, usdcPaidUsdE2: 0,
        apiKey: 'av_fixture_not_a_key', payoutAddress: '0x' + '1'.repeat(40), savedFlash: true,
      }),
      statsAddressError: r.renderReferralStatsPage({
        code: 'BOB7', clicks: 3, signups: 0, conversions: 0, bonusRemaining: 0,
        accruedUsdE2: 0, creditedUsdE2: 0, usdcPendingUsdE2: 0, usdcPaidUsdE2: 0,
        apiKey: 'av_fixture_not_a_key', payoutAddress: null, addressError: 'Not a valid address.',
      }),
      signupForm: r.renderReferralSignupForm({ ref: 'ADA42', source: 'join', heading: 'Join AlgoVault', cta: 'Get my link' }),
      landing: r.renderReferralLandingPage({ newSignupEnabled: true }),
      join: r.renderJoinPage({ refValid: true, code: 'ADA42' }),
      adminOverview: r.renderAdminReferralsPage({
        topReferrers: [{ code: 'ADA42', signups: 9, conversions: 2, accruedUsdE2: 1234 }],
        recentLedger: [{ id: 7, code: 'ADA42', commissionUsdE2: 980, status: 'accrued', createdAt: '2026-11-29T10:00:00.000Z' }],
        codeCount: 3,
      }),
      adminPayouts: r.renderAdminPayoutsPage({
        pending: [
          { code: 'ADA42', ownerEmail: 'ada@example.com', payoutAddress: '0x' + '2'.repeat(40), pendingUsdE2: 2500, rowCount: 2, ledgerIds: [7, 8] },
          { code: 'BOB7', ownerEmail: null, payoutAddress: null, pendingUsdE2: 1500, rowCount: 1, ledgerIds: [9] },
        ],
        batchTotalUsdE2: 4000,
        result: { senderKind: 'cdp', paidCount: 1, totalPaidUsdE2: 2500, skippedNoAddress: ['BOB7'], failed: [{ code: 'CAROL', reason: 'insufficient balance' }] },
      }),
    };
    const prints = Object.fromEntries(Object.entries(pages).map(([k, html]) => [k, fingerprint(parse(html))]));
    expect(textOf(parse(pages.statsAddressError))).toContain('Not a valid address.');
    expect(textOf(parse(pages.adminPayouts))).toContain('Failed: CAROL (insufficient balance)');
    expect(prints).toMatchInlineSnapshot(`
      {
        "adminOverview": {
          "chars": 377,
          "dom": "1b40fb03f9b038e5",
          "text": "956d8ba64f0ac99e",
        },
        "adminPayouts": {
          "chars": 699,
          "dom": "928a56ace9d924b1",
          "text": "63067bdb97008cb9",
        },
        "join": {
          "chars": 934,
          "dom": "a06393ad3311fadc",
          "text": "f07fbbebaed2c472",
        },
        "landing": {
          "chars": 1245,
          "dom": "3c8d39cd58eff4fd",
          "text": "e9c6f6f57ab254ed",
        },
        "signupForm": {
          "chars": 93,
          "dom": "91f1d38c01b87b7e",
          "text": "33168703e4d7fb85",
        },
        "stats": {
          "chars": 1054,
          "dom": "479b42f15ed98a54",
          "text": "90e7dbfd5e0a8d0b",
        },
        "statsAddressError": {
          "chars": 1044,
          "dom": "96379c7a71757943",
          "text": "4eadf696cdc62916",
        },
        "terms": {
          "chars": 2042,
          "dom": "955ead33fddd369f",
          "text": "550df3e080da26d0",
        },
      }
    `);
  });
});
