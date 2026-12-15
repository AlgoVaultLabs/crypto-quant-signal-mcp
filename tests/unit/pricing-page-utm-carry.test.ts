/**
 * PRICING-PREPAID-FIRST-READ-W1 (ARC-PREPAID-FIRST T5) — the pricing page carries the visitor's UTM to checkout.
 *
 * `/signup` with no plan is the plan picker, and the welcome page's "See Pro / Enterprise →" opens it with the
 * visitor's own UTM. The card links dropped that query, so a reader sent there reached checkout unattributed.
 * Every card link now carries `utm_source`, `utm_medium` and `utm_campaign`, and nothing else from the request.
 *
 * Each request goes through a real Express app, so Express's own query parser decides what a repeated or a
 * bracketed key becomes, and the page is the real `getSignupPageHtml`. The `/signup` handler is a closure inside
 * `src/index.ts` and cannot be called from here, so that both of its call sites pass `req.query` is asserted on
 * the source; the live page is read after the deploy.
 *
 * The breaks this file must catch, each proved red by hand: the carry dropped (in the helper, a card, the
 * fallback card or a call site), a key outside the allow-list carried, the cap removed, an array carried.
 */
import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { INTERVAL_MONTHS, type BillingInterval } from '../../src/lib/plans.js';
import { renderPlanCards } from '../../src/lib/signup-flow.js';
import { buildCheckoutMetadata } from '../../src/lib/stripe.js';
import { getWelcomePageHtml, type WelcomePageOptions } from '../../src/lib/welcome-page.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const LEADS = Object.keys(INTERVAL_MONTHS) as BillingInterval[];

let page: (query?: Readonly<Record<string, unknown>>) => string;
let server: Server;
let origin: string;

beforeAll(async () => {
  ({ getSignupPageHtml: page } = (await import('../../src/index.js')) as unknown as { getSignupPageHtml: typeof page });
  const app = express();
  app.get('/signup', (req, res) => { res.send(page(req.query)); });
  await new Promise<void>((done) => { server = app.listen(0, '127.0.0.1', () => done()); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);
afterAll(() => new Promise<void>((done) => { server.close(() => done()); }));

async function get(pathAndQuery: string): Promise<string> {
  const res = await fetch(`${origin}${pathAndQuery}`);
  expect(res.status).toBe(200);
  return res.text();
}

/** Every card checkout link: the href as the page writes it, and what a browser sends for it. */
function cardLinks(html: string): { written: string; sent: [string, string][] }[] {
  return [...html.matchAll(/href="([^"]*\/signup\?plan=[^"]*)"/g)].map(([, written]) => ({
    written,
    sent: [...new URL(written.replace(/&amp;/g, '&'), 'https://api.algovault.com').searchParams],
  }));
}

/** The page with each card link cut back to its own plan and period. Unequal to the bare page = the query reached it elsewhere. */
const withoutCarry = (html: string) => html.replace(/(\/signup\?plan=[a-z]+&amp;interval=[a-z0-9]+)[^"]*/g, '$1');

/** Assert that `html` is the bare page plus `carried`, in that order, on every card link, and nothing more. */
function expectCarried(html: string, carried: [string, string][]) {
  const bare = cardLinks(page());
  const links = cardLinks(html);
  expect(bare.length).toBeGreaterThan(0);
  expect(links.length).toBe(bare.length);
  links.forEach(({ sent }, i) => {
    expect(bare[i].sent.map(([key]) => key)).toEqual(['plan', 'interval']);
    expect(LEADS).toContain(bare[i].sent[1][1]);
    expect(sent).toEqual([...bare[i].sent, ...carried]);
  });
  expect(withoutCarry(html)).toBe(page());
}

describe('every card link carries the visitor’s UTM, after its own plan and period', () => {
  it.each<[string, [string, string][]]>([
    ['utm_source=x&utm_campaign=y', [['utm_source', 'x'], ['utm_campaign', 'y']]],
    ['utm_campaign=y&utm_medium=m&utm_source=x', [['utm_source', 'x'], ['utm_medium', 'm'], ['utm_campaign', 'y']]],
    ['utm_medium=m', [['utm_medium', 'm']]],
  ])('/signup?%s', async (query, carried) => {
    expectCarried(await get(`/signup?${query}`), carried);
  });

  it('is written HTML-escaped', async () => {
    for (const { written } of cardLinks(await get('/signup?utm_source=x&utm_campaign=y'))) {
      expect(written).toMatch(/^\/signup\?plan=[a-z]+&amp;interval=[a-z0-9]+&amp;utm_source=x&amp;utm_campaign=y$/);
    }
  });

  it.each(LEADS)('on every card, with any link base — lead=%s', (lead) => {
    const base = 'https://api.algovault.com';
    const links = cardLinks(renderPlanCards(base, lead, { utm_source: 'x' }));
    expect(links.map((l) => l.written)).toEqual(
      cardLinks(renderPlanCards(base, lead)).map((l) => `${l.written}&amp;utm_source=x`),
    );
    expect(links.length).toBeGreaterThan(0);
  });
});

describe('nothing else gets through', () => {
  const MARKUP = '"><script>alert(1)</script>';
  it.each<[string, string, [string, string][]]>([
    ['markup in a value is encoded', `utm_source=${encodeURIComponent(MARKUP)}`, [['utm_source', MARKUP]]],
    ['a parameter inside a value stays inside it', `utm_campaign=${encodeURIComponent('a&plan=enterprise')}`, [['utm_campaign', 'a&plan=enterprise']]],
    ['a bracketed key (an array) is dropped', 'utm_source[]=a&utm_campaign=y', [['utm_campaign', 'y']]],
    ['a nested key (an object) is dropped', 'utm_source[k]=a&utm_campaign=y', [['utm_campaign', 'y']]],
    ['a repeated key (an array) is dropped', 'utm_source=a&utm_source=b&utm_campaign=y', [['utm_campaign', 'y']]],
    ['an empty value is dropped', 'utm_source=&utm_campaign=y', [['utm_campaign', 'y']]],
    ['a 65-character value is cut to 64', `utm_source=${'a'.repeat(65)}`, [['utm_source', 'a'.repeat(64)]]],
    ['an unknown key is dropped', 'utm_source=x&utm_content=z&interval=month&ref=R&upgrade_from=u&email=a%40b.c', [['utm_source', 'x']]],
  ])('%s', async (_name, query, carried) => {
    const html = await get(`/signup?${query}`);
    expectCarried(html, carried);
    expect(html).not.toContain(MARKUP);
  });

  it('cuts each value where checkout cuts it', () => {
    const long = Array.from({ length: 80 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('');
    const { tier: _tier, billing_interval: _interval, ...utm } = buildCheckoutMetadata('pro', 'month', {
      utmSource: long, utmMedium: long, utmCampaign: long,
    });
    expect(Object.keys(utm)).toEqual(['utm_source', 'utm_medium', 'utm_campaign']);
    expectCarried(page({ utm_source: long, utm_medium: long, utm_campaign: long }), Object.entries(utm));
  });
});

describe('a request with no UTM gets the bare page, byte for byte', () => {
  it.each(['/signup', '/signup?cb=1', '/signup?utm_source=', '/signup?utm_source[]=a'])('%s', async (path) => {
    expect(await get(path)).toBe(page());
  });
});

describe('a reader the welcome page’s “See Pro / Enterprise →” sends here keeps their UTM', () => {
  const seeProHref = (opts: WelcomePageOptions): string => {
    const link = /<a href="([^"]*)">Need higher volume\? See Pro \/ Enterprise →<\/a>/.exec(getWelcomePageHtml(null, null, null, opts));
    if (!link) throw new Error('the welcome page renders no "See Pro / Enterprise →" link');
    return link[1].replace(/&amp;/g, '&');
  };

  it('/welcome?utm_source=x&utm_campaign=y → every card link carries both', async () => {
    expectCarried(await get(seeProHref({ utmSource: 'x', utmCampaign: 'y' })), [['utm_source', 'x'], ['utm_campaign', 'y']]);
  });

  it('a bare /welcome → the bare pricing page', async () => {
    expect(await get(seeProHref({}))).toBe(page());
  });
});

describe('every route to the cards passes the query on', () => {
  afterEach(() => {
    vi.doUnmock('../../src/lib/plans.js');
    vi.resetModules();
  });

  it('both /signup call sites hand the page req.query', () => {
    const code = readFileSync(resolve(ROOT, 'src/index.ts'), 'utf8').replace(/(^|[^:])\/\/.*$/gm, '$1');
    const calls = [...code.matchAll(/(?<!function )\bgetSignupPageHtml\(([^)]*)\)/g)].map(([, args]) => args);
    expect(calls).toEqual(['req.query', 'req.query']);
  });

  it('the fallback cards (a plan with no six-month price) carry it too', async () => {
    vi.resetModules();
    vi.doMock('../../src/lib/plans.js', async (importOriginal) => ({
      ...(await importOriginal<typeof import('../../src/lib/plans.js')>()),
      planHasSixMonth: () => false,
    }));
    const { renderPlanCards: render } = await import('../../src/lib/signup-flow.js');
    const links = cardLinks(render('', 'month', { utm_source: 'x' }));
    expect(links.map((l) => l.written)).toEqual(cardLinks(render()).map((l) => `${l.written}&amp;utm_source=x`));
    expect(links.length).toBe(2);
  });
});
