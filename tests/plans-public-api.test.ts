/**
 * GROWTH-TG-QUOTA-PARITY-W1 CH1 — GET /api/plans/public.
 *
 * Boots the REAL registrar on an ephemeral port (the shape `tests/entitlement-api.test.ts` and
 * `tests/webhook-api.test.ts` use), so every assertion below runs over real HTTP against the
 * handler production registers — not a re-implementation and not a mock.
 *
 * 🛑 GATE MECHANISM, ratified 2026-08-27 (Q4=a). The dispatching spec's gate curled
 * `http://127.0.0.1:3000/api/plans/public`. Nothing listens there, and a local full-server boot
 * dies on SQLite (`src/lib/chat-analytics.ts` carries PG-only DDL). This file is the substitution:
 * a PORT substitution, not a weakening — real HTTP, real handler, same assertion.
 *
 * PROVEN ABLE TO FAIL. `describe('the response is a PROJECTION…')` perturbs `plans.ts` through a
 * module mock and asserts the response FOLLOWS it. A hand-typed literal would keep answering 200
 * and fail that block — which is the whole defect this wave exists to retire, expressed as a test.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const ORIGINAL_DATABASE_URL = process.env.DATABASE_URL;

let server: http.Server | null = null;

/**
 * Boots the real registrar and returns its base URL.
 *
 * `vi.doUnmock` BEFORE `vi.resetModules()` before the import: `doMock` registrations persist for
 * the whole FILE, and neither `resetModules()` (module cache) nor `restoreAllMocks()` (spies)
 * clears the mock registry. Without the unmock, a block running after the perturbation block would
 * silently receive the perturbed ladder and its "the real value is 200" assertion would fail with
 * no hint as to why.
 */
async function boot(perturb?: { monthly?: number; daily?: number; telegramMonthly?: number; lead?: 'month' | '6month' }): Promise<string> {
  vi.doUnmock('../src/lib/plans.js');
  vi.resetModules();

  if (perturb) {
    vi.doMock('../src/lib/plans.js', async (importOriginal) => {
      const real = await importOriginal<typeof import('../src/lib/plans.js')>();
      return {
        ...real,
        FREE_MONTHLY_CALLS: perturb.monthly ?? real.FREE_MONTHLY_CALLS,
        FREE_DAILY_CALLS: perturb.daily ?? real.FREE_DAILY_CALLS,
        FREE_TELEGRAM_MONTHLY_ALERTS: perturb.telegramMonthly ?? real.FREE_TELEGRAM_MONTHLY_ALERTS,
        LEAD_BILLING_INTERVAL: perturb.lead ?? real.LEAD_BILLING_INTERVAL,
      };
    });
    vi.resetModules();
  }

  const express = (await import('express')).default;
  const { registerPlansPublicRoutes } = await import('../src/lib/plans-public-api.js');
  const app = express();
  registerPlansPublicRoutes(app);
  server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const getBody = async (baseUrl: string) => {
  const r = await fetch(`${baseUrl}/api/plans/public`);
  return { res: r, body: (await r.json()) as Record<string, unknown> };
};

beforeEach(() => {
  // The endpoint touches no database; DATABASE_URL is cleared so a stray PG connection string in
  // the developer's environment cannot make this suite behave differently from CI.
  delete process.env.DATABASE_URL;
});

afterEach(async () => {
  if (server) {
    await new Promise<void>((r) => server!.close(() => r()));
    server = null;
  }
  vi.doUnmock('../src/lib/plans.js');
  vi.resetModules();
  if (ORIGINAL_DATABASE_URL !== undefined) process.env.DATABASE_URL = ORIGINAL_DATABASE_URL;
  else delete process.env.DATABASE_URL;
});

describe('GET /api/plans/public — the free ladder is published', () => {
  it('serves 200 with the free tier at the plans.ts values', async () => {
    const { res, body } = await getBody(await boot());
    expect(res.status).toBe(200);
    const free = body.free as { monthly_calls: number; daily_calls: number };
    // The two figures CH2's bot mirror reads. Independently corroborated by
    // ops/pricing-tokens.json (free_monthly "200" / free_daily "100"), asserted below.
    expect(free.monthly_calls).toBe(200);
    expect(free.daily_calls).toBe(100);
  });

  it('sets an explicit Cache-Control — a static projection must not be re-fetched per call', async () => {
    const { res } = await getBody(await boot());
    expect(res.headers.get('cache-control')).toBe('public, max-age=300');
  });

  it('emits a parseable ISO-8601 generated_at render stamp', async () => {
    const { body } = await getBody(await boot());
    const stamp = body.generated_at as string;
    expect(typeof stamp).toBe('string');
    expect(Number.isNaN(Date.parse(stamp))).toBe(false);
  });
});

describe('free.telegram — the per-surface Telegram allowance (GROWTH-TG-FREE-ALLOWANCE-W1)', () => {
  it('publishes the block projected from the plans.ts constants, with exactly its two keys', async () => {
    const { FREE_TELEGRAM_MONTHLY_ALERTS, FREE_TELEGRAM_DAILY_ALERTS } = await import('../src/lib/plans.js');
    const { body } = await getBody(await boot());
    const tg = (body.free as { telegram: Record<string, unknown> }).telegram;
    expect(Object.keys(tg).sort()).toEqual(['daily_alerts', 'monthly_alerts']);
    expect(tg.monthly_alerts).toBe(FREE_TELEGRAM_MONTHLY_ALERTS);
    expect(tg.daily_alerts).toBe(FREE_TELEGRAM_DAILY_ALERTS);
  });

  it('serves the ruled figure — 100 alerts a month (Mr.1, 2026-10-08)', async () => {
    const { body } = await getBody(await boot());
    expect((body.free as { telegram: { monthly_alerts: number } }).telegram.monthly_alerts).toBe(100);
  });

  it('derives the Telegram daily cap from the API daily cap — never a typed number', async () => {
    const { FREE_TELEGRAM_DAILY_ALERTS, FREE_DAILY_CALLS } = await import('../src/lib/plans.js');
    expect(FREE_TELEGRAM_DAILY_ALERTS).toBe(FREE_DAILY_CALLS);
    // The value check alone passes for a typed `= 100` today and drifts the day the API cap moves.
    // A module mock cannot see this either: a spread mock keeps the REAL module's evaluated value.
    const src = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'lib', 'plans.ts'), 'utf8');
    expect(src).toMatch(/^export const FREE_TELEGRAM_DAILY_ALERTS = FREE_DAILY_CALLS;$/m);
  });

  it('is additive — the API figures beside it are untouched', async () => {
    const { body } = await getBody(await boot());
    const free = body.free as Record<string, unknown>;
    // GROWTH-AGENT-SIGNIN-STEPUP-W1-V2 R2.1 added a fourth key, `keyless` (pinned in
    // tests/unit/stepup-allowance.test.ts) — reviewed, so the set widens by exactly one name.
    expect(Object.keys(free).sort()).toEqual(['daily_calls', 'keyless', 'monthly_calls', 'telegram']);
    expect(free.monthly_calls).toBe(200);
    expect(free.daily_calls).toBe(100);
  });
});

describe('ALLOW-list — the response carries public fields and nothing else', () => {
  // PRICING-PREPAID-FIRST-W1 widened the set by exactly one key, `lead_interval` — reviewed, not
  // discovered: a sixth key appearing unannounced still FAILS here.
  it('top-level keys are exactly the five declared ones', async () => {
    const { body } = await getBody(await boot());
    expect(Object.keys(body).sort()).toEqual(['_algovault', 'free', 'generated_at', 'lead_interval', 'tiers']);
  });

  it('every tier carries exactly the six declared keys', async () => {
    const { body } = await getBody(await boot());
    const tiers = body.tiers as Array<Record<string, unknown>>;
    // Vacuity guard: an empty tiers[] would make the per-tier assertion below vacuously true.
    expect(tiers.length).toBeGreaterThan(0);
    for (const t of tiers) {
      expect(Object.keys(t).sort()).toEqual([
        'daily_calls', 'id', 'label', 'monthly_calls', 'price_usd', 'price_usd_6month',
      ]);
    }
  });

  it('carries no internal field anywhere in the serialised body', async () => {
    const { body } = await getBody(await boot());
    const serialised = JSON.stringify(body);
    for (const forbidden of [
      'outcome_return_pct', 'outcome_price', 'outcome_won', 'customerId', 'customer_id',
      'stripe', 'api_key', 'apiKey', 'subscriber', 'priceUsdAnnual', 'priceUsd6Month',
    ]) {
      expect(serialised).not.toContain(forbidden);
    }
  });

  it('enterprise publishes NO price and NO quota — both null, both REFUSALS', async () => {
    // THE DEFECT THIS WAVE EXISTS FOR. This endpoint is unauthenticated, listed in
    // .well-known/api-catalog and deliberately fed to AI crawlers, and it published
    // `price_usd: 299` while brand-facts.md:552 listed "$299/mo as an Enterprise list price" as a
    // HIGH-severity forbidden phrase and :143 stated Enterprise no longer publishes a price.
    const { body } = await getBody(await boot());
    const tiers = body.tiers as Array<{ id: string; price_usd: number | null; monthly_calls: number | null }>;
    const ent = tiers.find((t) => t.id === 'enterprise');
    expect(ent, 'the enterprise rung must still be PRESENT — refused, not removed').toBeDefined();
    expect(ent!.price_usd).toBeNull();
    expect(ent!.monthly_calls).toBeNull();
    // null is a REFUSAL, so the wire must not carry a substitute either.
    expect(ent!.price_usd).not.toBe(0);
    expect(ent!.monthly_calls).not.toBe(0);
    expect(JSON.stringify(body)).not.toContain('299');
  });

  it('the KEYS survive the refusal — a nulled value, never a removed field', async () => {
    // Omitting the key instead of nulling it would break every consumer asserting the six-key set,
    // and `undefined` is worse still: JSON.stringify DELETES it, silently shrinking the key set.
    const { body } = await getBody(await boot());
    const ent = (body.tiers as Array<Record<string, unknown>>).find((t) => t.id === 'enterprise')!;
    expect(Object.keys(ent).sort()).toEqual([
      'daily_calls', 'id', 'label', 'monthly_calls', 'price_usd', 'price_usd_6month',
    ]);
    expect('price_usd' in ent).toBe(true);
    expect('monthly_calls' in ent).toBe(true);
  });

  it('the SELF-SERVE tiers still publish their figures — the other direction', async () => {
    // Without this the contract is satisfiable by an endpoint that nulls EVERY price. A gate that
    // only bans values passes hardest exactly when the surface is most broken.
    const { body } = await getBody(await boot());
    const tiers = body.tiers as Array<{ id: string; price_usd: number | null; monthly_calls: number | null; daily_calls: number | null; price_usd_6month: number | null }>;
    const starter = tiers.find((t) => t.id === 'starter')!;
    const pro = tiers.find((t) => t.id === 'pro')!;
    expect(starter.price_usd).toBe(9.99);
    expect(starter.monthly_calls).toBe(10_000);
    expect(starter.daily_calls).toBe(1_000);
    expect(starter.price_usd_6month).toBe(39.9);
    expect(pro.price_usd).toBe(49);
    expect(pro.monthly_calls).toBe(100_000);
    expect(pro.daily_calls).toBe(10_000);
    expect(pro.price_usd_6month).toBe(129);
    // The free block is outside the tier ladder and this wave does not touch it. Since
    // GROWTH-TG-FREE-ALLOWANCE-W1 it also carries the additive `telegram` block (pinned in its own
    // describe below), so the API pair is pinned here on its own.
    const free = body.free as { monthly_calls: number; daily_calls: number };
    expect({ monthly_calls: free.monthly_calls, daily_calls: free.daily_calls }).toEqual({
      monthly_calls: 200,
      daily_calls: 100,
    });
  });

  it('CONTACT_US_PLANS is the ONE place the refusal is decided', async () => {
    // Pins the projection to the declared set rather than to a tier id, so the refusal cannot be
    // reintroduced as an inline `id === 'enterprise'` branch somewhere else in the file.
    const { CONTACT_US_PLANS, publishedMonthlyPriceUsd, publishedMonthlyCalls } =
      await import('../src/lib/plans-public-api.js');
    const { PLANS } = await import('../src/lib/plans.js');
    expect([...CONTACT_US_PLANS]).toEqual(['enterprise']);
    for (const id of Object.keys(PLANS) as Array<keyof typeof PLANS>) {
      const contact = CONTACT_US_PLANS.includes(id);
      expect(publishedMonthlyPriceUsd(id) === null, id).toBe(contact);
      expect(publishedMonthlyCalls(id) === null, id).toBe(contact);
    }
  });

  it('enterprise daily_calls is null — a REFUSAL, never 0 and never "unlimited"', async () => {
    const { body } = await getBody(await boot());
    const tiers = body.tiers as Array<{ id: string; daily_calls: number | null }>;
    const ent = tiers.find((t) => t.id === 'enterprise');
    expect(ent).toBeDefined();
    expect(ent!.daily_calls).toBeNull();
    expect(JSON.stringify(body)).not.toContain('unlimited');
  });
});

describe('_algovault — the universal public CTA block, ratified onto this endpoint', () => {
  it('is byte-identical to buildPublicCtaBlock()', async () => {
    const baseUrl = await boot();
    const { buildPublicCtaBlock } = await import('../src/lib/public-cta.js');
    const { body } = await getBody(baseUrl);
    expect(body._algovault).toEqual(buildPublicCtaBlock());
  });

  it('carries exactly the four approved sub-keys', async () => {
    const { body } = await getBody(await boot());
    expect(Object.keys(body._algovault as object).sort()).toEqual([
      'brand', 'docs', 'get_started', 'note',
    ]);
  });
});

describe('tier coverage — a new plan cannot silently vanish from the public ladder', () => {
  it('PUBLIC_PLAN_ORDER covers exactly the PLANS SoT', async () => {
    vi.doUnmock('../src/lib/plans.js');
    vi.resetModules();
    const { PLANS } = await import('../src/lib/plans.js');
    const { PUBLIC_PLAN_ORDER } = await import('../src/lib/plans-public-api.js');
    expect([...PUBLIC_PLAN_ORDER].sort()).toEqual(Object.keys(PLANS).sort());
  });

  it('every PLANS entry reaches the response with its SoT figures', async () => {
    const baseUrl = await boot();
    const { PLANS } = await import('../src/lib/plans.js');
    const { body } = await getBody(baseUrl);
    const { publishedMonthlyPriceUsd, publishedMonthlyCalls } = await import('../src/lib/plans-public-api.js');
    const tiers = body.tiers as Array<{ id: string; label: string; monthly_calls: number | null; daily_calls: number | null; price_usd: number | null; price_usd_6month: number | null }>;
    expect(tiers.map((t) => t.id).sort()).toEqual(Object.keys(PLANS).sort());
    for (const t of tiers) {
      const sot = PLANS[t.id as keyof typeof PLANS];
      const id = t.id as keyof typeof PLANS;
      expect(t.label).toBe(sot.label);
      // OPS-PLANS-PUBLIC-ENTERPRISE-DEPRICE-W1 CH1. These two used to read `.toBe(sot.monthlyCalls)`
      // and `.toBe(sot.priceUsdMonthly)` — raw SoT values — which is precisely how this endpoint came
      // to publish enterprise `price_usd: 299` with a green test vouching for it. The expectation is
      // now projected through the SAME refusal the response uses, so it stays DERIVED from the SoT
      // rather than special-cased on a tier id, and a plan that starts or stops publishing a figure
      // moves both sides together.
      expect(t.monthly_calls).toBe(publishedMonthlyCalls(id));
      expect(t.price_usd).toBe(publishedMonthlyPriceUsd(id));
      expect(t.daily_calls).toBe(typeof sot.dailyCalls === 'number' ? sot.dailyCalls : null);
      // GROWTH-TG-PLAN-PICKER-W1 R1. `?? null` is the whole assertion: a plan with no 6-month
      // Price must reach the wire as null, never as `undefined` (which JSON.stringify DELETES,
      // silently shrinking the key set this file's ALLOW-list test pins) and never as 0.
      expect(t.price_usd_6month).toBe(sot.priceUsd6Month ?? null);
    }
  });

  it('the six-month term is a TOTAL from plans.ts, and enterprise REFUSES it', async () => {
    const baseUrl = await boot();
    const { PLANS, PREPAY_6MONTH_MONTHS, planPrepayTotalUsd } = await import('../src/lib/plans.js');
    const { body } = await getBody(baseUrl);
    const tiers = body.tiers as Array<{ id: string; price_usd: number; price_usd_6month: number | null }>;
    for (const t of tiers) {
      expect(t.price_usd_6month).toBe(planPrepayTotalUsd(t.id as keyof typeof PLANS, PREPAY_6MONTH_MONTHS));
    }
    // Enterprise is the null case, and null here means "not sold on this term" — the same
    // refusal daily_calls carries. A consumer coercing it to 0 would advertise a free plan.
    expect(tiers.find((t) => t.id === 'enterprise')!.price_usd_6month).toBeNull();
    // ...and it is a TOTAL, not a monthly rate: a six-month prepay costs strictly more than one
    // month and strictly less than six at the monthly rate, or the discount claim is false.
    for (const t of tiers.filter((x) => x.price_usd_6month !== null)) {
      expect(t.price_usd_6month!).toBeGreaterThan(t.price_usd);
      expect(t.price_usd_6month!).toBeLessThan(t.price_usd * PREPAY_6MONTH_MONTHS);
    }
  });
});

describe('parity with ops/pricing-tokens.json — two projections of ONE source', () => {
  /**
   * 🛑 DIRECTION IS A LAW (ratified 2026-08-27, Q4=a). `ops/pricing-tokens.json` is ALREADY
   * derived from `dist/lib/plans.js` by `scripts/emit-pricing-tokens.mjs`. On a mismatch the fix
   * is to REGENERATE the tokens from `plans.ts` — never to hand-edit either artifact to match the
   * other. Editing them to agree converts two projections into two SoTs, which is precisely the
   * defect this wave exists to retire.
   */
  it('the endpoint and the emitted tokens agree on the free ladder', async () => {
    const baseUrl = await boot();
    const tokensPath = path.resolve(__dirname, '..', 'ops', 'pricing-tokens.json');
    const tokens = JSON.parse(fs.readFileSync(tokensPath, 'utf8')).tokens as Record<string, string>;
    const { body } = await getBody(baseUrl);
    const free = body.free as { monthly_calls: number; daily_calls: number };
    expect(free.monthly_calls.toLocaleString('en-US')).toBe(tokens.free_monthly);
    expect(free.daily_calls.toLocaleString('en-US')).toBe(tokens.free_daily);
  });

  it('the endpoint and the emitted tokens agree on the paid ladder', async () => {
    const baseUrl = await boot();
    const tokensPath = path.resolve(__dirname, '..', 'ops', 'pricing-tokens.json');
    const tokens = JSON.parse(fs.readFileSync(tokensPath, 'utf8')).tokens as Record<string, string>;
    const { body } = await getBody(baseUrl);
    const tiers = body.tiers as Array<{ id: string; monthly_calls: number; daily_calls: number | null }>;
    const starter = tiers.find((t) => t.id === 'starter')!;
    const pro = tiers.find((t) => t.id === 'pro')!;
    expect(starter.monthly_calls.toLocaleString('en-US')).toBe(tokens.starter_monthly);
    expect(starter.daily_calls!.toLocaleString('en-US')).toBe(tokens.starter_daily);
    expect(pro.monthly_calls.toLocaleString('en-US')).toBe(tokens.pro_monthly);
    expect(pro.daily_calls!.toLocaleString('en-US')).toBe(tokens.pro_daily);
  });
});

describe('the response is a PROJECTION of plans.ts, not a literal — proven able to fail', () => {
  /**
   * This block IS the proof. It perturbs the SoT and requires the response to move with it. A
   * hand-typed `200` in the handler passes every other assertion in this file and fails here —
   * which is the point: the eleven hand-typed copies in the bot are what the wave is retiring, and
   * a twelfth in the endpoint that publishes the cure would be the defect in a new coat.
   */
  it('follows a perturbed FREE_MONTHLY_CALLS', async () => {
    const { body } = await getBody(await boot({ monthly: 999 }));
    expect((body.free as { monthly_calls: number }).monthly_calls).toBe(999);
  });

  it('follows a perturbed FREE_DAILY_CALLS', async () => {
    const { body } = await getBody(await boot({ daily: 7 }));
    expect((body.free as { daily_calls: number }).daily_calls).toBe(7);
  });

  it('follows a perturbed FREE_TELEGRAM_MONTHLY_ALERTS — and the API figure does not move with it', async () => {
    const { body } = await getBody(await boot({ telegramMonthly: 37 }));
    const free = body.free as { monthly_calls: number; telegram: { monthly_alerts: number } };
    expect(free.telegram.monthly_alerts).toBe(37);
    expect(free.monthly_calls).toBe(200);
  });

  it('a perturbed FREE_MONTHLY_CALLS does not move the Telegram allowance — the coupling is retired', async () => {
    // GROWTH-TG-QUOTA-PARITY-W1 coupled the bot to the API's figure, so moving one moved both.
    // This is the property GROWTH-TG-FREE-ALLOWANCE-W1 exists for, expressed as a test.
    const { body } = await getBody(await boot({ monthly: 999 }));
    const free = body.free as { monthly_calls: number; telegram: { monthly_alerts: number } };
    expect(free.monthly_calls).toBe(999);
    expect(free.telegram.monthly_alerts).toBe(100);
  });

  it('returns to the real SoT values once the perturbation is unmocked', async () => {
    const { body } = await getBody(await boot());
    const free = body.free as { monthly_calls: number; daily_calls: number; telegram: { monthly_alerts: number } };
    expect(free.monthly_calls).toBe(200);
    expect(free.daily_calls).toBe(100);
    expect(free.telegram.monthly_alerts).toBe(100);
  });
});

describe('lead_interval — the one lead-period setting, published (PRICING-PREPAID-FIRST-W1)', () => {
  const CONTRACT = 'audits/api-plans-public-shape-snapshot-2026-10-12.json';
  const contract = () =>
    JSON.parse(fs.readFileSync(path.resolve(process.cwd(), CONTRACT), 'utf8')) as {
      allowed_keys: string[];
      captured_body: Record<string, unknown> & { generated_at: string };
    };

  it('serves plans.ts LEAD_BILLING_INTERVAL, which is 6month', async () => {
    const { LEAD_BILLING_INTERVAL, INTERVAL_MONTHS } = await import('../src/lib/plans.js');
    const { body } = await getBody(await boot());
    expect(LEAD_BILLING_INTERVAL).toBe('6month');
    expect(body.lead_interval).toBe(LEAD_BILLING_INTERVAL);
    expect(Object.keys(INTERVAL_MONTHS)).toContain(body.lead_interval);
  });

  it('follows a perturbed LEAD_BILLING_INTERVAL — a projection, never a literal', async () => {
    const { body } = await getBody(await boot({ lead: 'month' }));
    expect(body.lead_interval).toBe('month');
  });

  it('is the ONLY change: without it, and with generated_at pinned, the body deep-equals the contract snapshot', async () => {
    vi.stubEnv('STEPUP_MODE', 'off'); // the snapshot was captured with the keyless allowance off
    try {
      const { buildPublicPlansBody } = await import('../src/lib/plans-public-api.js');
      const snap = contract();
      const { lead_interval, ...rest } = buildPublicPlansBody(new Date(snap.captured_body.generated_at));
      expect(lead_interval).toBe('6month');
      expect(JSON.parse(JSON.stringify(rest))).toEqual(snap.captured_body);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('the contract allow-list names exactly the served top-level keys', async () => {
    const { body } = await getBody(await boot());
    expect([...contract().allowed_keys].sort()).toEqual(Object.keys(body).sort());
  });
});
