/**
 * DESIGN-INTEGRATIONS-CARD-NESTED-ANCHOR-W1 R5 — the /integrations index cards are STRETCHED-LINK
 * cards, never an <a> inside an <a>.
 *
 * renderIndexCard() used to emit each card as an <a> and, for the 7 exchange kits with a demo,
 * put the Demo <a> inside it. HTML forbids an `a` descendant of `a`, so the parser closed the card
 * at the inner link and ejected its footer into the grid: the exchange-kit grid parsed to 20
 * children, not 13. These assertions run on the PARSED tree (jsdom = parse5, the tree-builder
 * Chrome uses), because the defect only exists after parsing — the source read fine.
 *
 * The page-level guard is scripts/check-card-markup.mjs (deploy.yml + prepublishOnly); this file
 * pins the generator itself. No test here spawns a process.
 */
import { describe, it, expect } from 'vitest';
import { JSDOM } from 'jsdom';
import MCP_CLIENTS from '../../src/lib/integrations-data/mcp-clients.js';
import AI_AGENTS from '../../src/lib/integrations-data/ai-agents.js';
import EXCHANGE_KITS from '../../src/lib/integrations-data/exchange-kits.js';
import { renderIndexGrid, EXCHANGE_DEMO_URL } from '../../src/lib/integrations-data/render.js';
import { nestedAnchors } from '../../scripts/check-card-markup.mjs';

type Surface = typeof MCP_CLIENTS;
const SURFACES: Array<[string, Surface]> = [
  ['mcp-clients', MCP_CLIENTS],
  ['ai-agents', AI_AGENTS],
  ['exchange-kits', EXCHANGE_KITS],
];

function parseGrid(surface: Surface): Document {
  return new JSDOM(`<!doctype html><body><div class="grid" id="g">${renderIndexGrid(surface)}</div></body>`).window.document;
}

/** An MCP client's summary may link its install link or its vendor's guide. */
const summaryLinks = (entry: { setupSummary: string }): string[] =>
  [...new JSDOM(entry.setupSummary).window.document.querySelectorAll('a')].map((a) => a.getAttribute('href')!);

const plausibleOnclick = (surfaceType: string, slug: string): string =>
  `if(window.plausible)plausible('Integration View',{props:{surface:'${surfaceType}',slug:'${slug}',source:'integrations_index',medium:'card'}})`;

describe.each(SURFACES)('renderIndexGrid(%s) — stretched-link cards', (_name, surface) => {
  const entries = surface.entries.filter((e) => e.hasDedicatedPage);
  const doc = parseGrid(surface);
  const kids = [...doc.getElementById('g')!.children];

  it('parses to exactly one top-level child per dedicated-page entry', () => {
    expect(entries.length).toBeGreaterThan(0);
    expect(kids.length).toBe(entries.length);
  });

  it('every top-level child is a positioned div.card-hover', () => {
    for (const kid of kids) {
      expect(kid.tagName).toBe('DIV');
      expect(kid.classList.contains('card-hover')).toBe(true);
      expect(kid.classList.contains('relative')).toBe(true);
    }
  });

  it('no anchor is nested inside an anchor — in the SOURCE as well as the parsed tree', () => {
    // The DOM half alone can never fail: the parser REPAIRS a nested anchor (that repair is the
    // bug), so `a a` is empty even for the pre-fix template — measured by mutation. The source
    // half uses the gate's own tag-level scanner, so the two cannot disagree on what "nested" is.
    expect(nestedAnchors(renderIndexGrid(surface))).toEqual([]);
    expect(doc.querySelectorAll('a a').length).toBe(0);
  });

  it('a card carries its card-link, plus one card-secondary per link in its summary and one for its demo', () => {
    entries.forEach((entry, i) => {
      const primary = kids[i].querySelectorAll('a.card-link');
      expect(primary.length).toBe(1);
      expect(primary[0].getAttribute('href')).toBe(entry.fullTutorialUrl);
      const rest = [...kids[i].querySelectorAll('a')].filter((a) => a !== primary[0]);
      const demo = EXCHANGE_DEMO_URL[entry.slug];
      expect(rest.map((a) => a.getAttribute('href'))).toEqual([...summaryLinks(entry), ...(demo ? [demo] : [])]);
      for (const a of rest) {
        expect(a.classList.contains('card-secondary'), entry.slug).toBe(true);
        expect(a.hasAttribute('onclick')).toBe(false);
      }
    });
  });

  it('the card-link carries the Plausible attribution event for its own slug', () => {
    entries.forEach((entry, i) => {
      const primary = kids[i].querySelector('a.card-link')!;
      expect(primary.getAttribute('onclick')).toBe(plausibleOnclick(entry.surfaceType, entry.slug));
    });
  });

  it('no stopPropagation and no Tailwind hover border — .card-hover:hover is the single hover source', () => {
    const html = renderIndexGrid(surface);
    expect(html).not.toContain('stopPropagation');
    expect(html).not.toContain('hover:border-mint-500/40');
  });
});

// OPS-CLIENT-ROUTE-AUTO-SWITCH-W1: the switch script on signal-1 reads these two attributes on the
// live page to learn whether a switch arrived. A card with no route state must not carry them.
describe('the route-state marker', () => {
  const OPEN = '      <div class="card-hover bg-navy-700 border border-line rounded-xl p-5 relative"';
  const MARK = / data-client="[^"]*" data-route-state="[^"]*"/g;

  it('every MCP-client card says its row and the state it shows', () => {
    const cards = [...parseGrid(MCP_CLIENTS).getElementById('g')!.children];
    expect(cards.map((c) => [c.getAttribute('data-client'), c.getAttribute('data-route-state')]))
      .toEqual(MCP_CLIENTS.entries.filter((e) => e.hasDedicatedPage).map((e) => [e.slug, e.routeState!.state]));
  });

  it('it is the only thing a route state adds to a card', () => {
    const without = { ...MCP_CLIENTS, entries: MCP_CLIENTS.entries.map((e) => ({ ...e, routeState: undefined })) } as unknown as Surface;
    expect(renderIndexGrid(without)).not.toMatch(MARK);
    expect(renderIndexGrid(MCP_CLIENTS).replace(MARK, '')).toBe(renderIndexGrid(without));
  });

  it.each([['ai-agents', AI_AGENTS], ['exchange-kits', EXCHANGE_KITS]] as Array<[string, Surface]>)('%s cards stay as they were', (_name, surface) => {
    const html = renderIndexGrid(surface);
    expect(html).not.toContain('data-client');
    expect(html).not.toContain('data-route-state');
    expect(html.split(`${OPEN}>`)).toHaveLength(surface.entries.filter((e) => e.hasDedicatedPage).length + 1);
  });
});

describe('EXCHANGE_DEMO_URL', () => {
  const dedicated = new Set(EXCHANGE_KITS.entries.filter((e) => e.hasDedicatedPage).map((e) => e.slug));

  it('every demo slug is a dedicated-page exchange kit (a secondary link never targets a card that is not rendered)', () => {
    for (const slug of Object.keys(EXCHANGE_DEMO_URL)) expect(dedicated.has(slug)).toBe(true);
  });

  it('the exchange-kit grid renders one .card-secondary per demo, and at least one', () => {
    const demos = Object.keys(EXCHANGE_DEMO_URL).filter((s) => dedicated.has(s)).length;
    expect(demos).toBeGreaterThan(0);
    expect(parseGrid(EXCHANGE_KITS).querySelectorAll('a.card-secondary').length).toBe(demos);
  });

  it('the MCP-client grid carries only the links its rows give, and the AI-agent grid none', () => {
    const fromRows = MCP_CLIENTS.entries.filter((e) => e.hasDedicatedPage).flatMap(summaryLinks);
    expect(parseGrid(MCP_CLIENTS).querySelectorAll('.card-secondary').length).toBe(fromRows.length);
    expect(parseGrid(AI_AGENTS).querySelectorAll('.card-secondary').length).toBe(0);
  });
});
