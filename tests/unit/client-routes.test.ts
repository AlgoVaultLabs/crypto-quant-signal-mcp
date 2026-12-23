/**
 * LANDING-CLIENT-SETUP-ROUTES-W1 — a client's ways in are typed once, and a page prints either them
 * or the safe line.
 *
 * THE BUG CLASS. A vendor moves a menu and our setup text is wrong on every page at once, each page
 * holding its own copy. So a way in is now an install link, a command or a config file (no menu
 * path compiles), and a client whose ways in stop being true is switched to one line that stays true.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { clientPages, readmeStep1 } from '../../scripts/build_client_regions.mjs';
import { renderedRowText } from '../../scripts/check-mcp-client-copy.mjs';
import { homeRegions } from '../../scripts/lib/landing-client-rows.mjs';
import { tutorialReaderText } from '../../scripts/lib/tutorial-markdown.mjs';
import * as routesModule from '../../src/lib/integrations-data/client-routes.js';
import {
  clientLabel, inlineHtml, installHref, mcpAddress, projectReadmeOnlyRow, retag, routeStateOf, routeStateProblems,
  safeLines, tutorialRegions, withLabels, withRouteState, type Channel,
} from '../../src/lib/integrations-data/client-routes.js';
import routeStateRecord from '../../src/lib/integrations-data/client-route-state.json';
import MCP_CLIENTS from '../../src/lib/integrations-data/mcp-clients.js';
import * as readmeModule from '../../src/lib/integrations-data/readme-mcp-clients.js';
import * as renderModule from '../../src/lib/integrations-data/render.js';
import type { LinkRoute, RouteState, RouteStateName } from '../../src/lib/integrations-data/types.js';
import { claudeConnectLines } from '../../src/lib/welcome-page.js';

const { README_ONLY_MCP_CLIENT_ROWS } = readmeModule;
const ROWS = MCP_CLIENTS.entries;
const CHANNELS: Channel[] = ['docs', 'landing', 'bare'];
const at = (state: RouteStateName, over: Partial<RouteState> = {}): RouteState =>
  ({ state, since: '2026-12-22', why: 'test', by: 'hand', ...over });
const SAFE = /Remote MCP server: |Add AlgoVault as a remote MCP server: /;

/** Everything one row prints in a state: card, walkthrough, README cells, tutorial parts. */
function printed(row: (typeof ROWS)[number], state: RouteStateName) {
  const r = withRouteState(row, at(state));
  return {
    page: renderedRowText(r) as string,
    card: r.setupSummary,
    readme: r.readme ? `${r.readme.client} ${r.readme.cell}` : undefined,
    tutorial: row.hasDedicatedPage ? tutorialReaderText(tutorialRegions(row, at(state)).setup) as string : undefined,
  };
}

describe('every row prints its ways in or the safe line, never both and never neither', () => {
  it.each(ROWS.map((r) => [r.slug, r] as const))('%s', (_slug, row) => {
    const ok = printed(row, 'ok');
    const safe = printed(row, 'safe');
    for (const [where, text] of Object.entries(ok)) if (text !== undefined) expect(text, `ok ${where}`).not.toMatch(SAFE);
    for (const [where, text] of Object.entries(safe)) if (text !== undefined) expect(text, `safe ${where}`).toMatch(SAFE);
    for (const route of row.routes) {
      expect(ok.page, `${route.text} is missing in ok`).toContain(route.text);
      if (route.inSafe) expect(safe.page, `${route.text} stays in safe`).toContain(route.text);
      else for (const [where, text] of Object.entries(safe)) expect(text ?? '', `${route.text} is still in safe ${where}`).not.toContain(route.text);
    }
    if (!row.routes.length) expect(ok.card).toBe('');
  });

  it.each(README_ONLY_MCP_CLIENT_ROWS.map((r) => [r.key, r] as const))('%s (README only)', (_key, row) => {
    expect(projectReadmeOnlyRow(row, at('ok')).cell).not.toMatch(SAFE);
    const safe = projectReadmeOnlyRow(row, at('safe')).cell;
    expect(safe).toMatch(SAFE);
    for (const route of row.routes) {
      expect(projectReadmeOnlyRow(row, at('ok')).cell).toContain(route.text);
      expect(safe).not.toContain(route.text);
    }
  });

  it('only Claude Desktop keeps a route beside the safe line: its config file is a second way in', () => {
    expect(ROWS.flatMap((r) => r.routes.filter((x) => x.inSafe).map((x) => `${r.slug} ${x.text}`))).toEqual(['claude-desktop claude_desktop_config.json']);
  });

  it('what a page prints today is the state on record', () => {
    for (const row of ROWS) expect(row, row.slug).toEqual(withRouteState(row, routeStateOf(row.slug)));
  });

  it('a row projected twice is the row projected once', () => {
    for (const row of ROWS) {
      expect(withRouteState(withRouteState(row, at('safe')), at('ok')), row.slug).toEqual(withRouteState(row, at('ok')));
    }
  });
});

describe('the homepage says which row a card is and the state it shows', () => {
  it.each(['ok', 'safe'] as const)('every row %s', (state) => {
    const surface = { ...MCP_CLIENTS, entries: ROWS.map((r) => withRouteState(r, at(state))) };
    const regions = homeRegions(surface as never, routesModule as never);
    for (const variant of ['desktop', 'mobile']) {
      const html = regions[`home-clients-${variant}`]! + regions[`home-models-${variant}`]!;
      const marks = [...html.matchAll(/ data-client="([^"]*)" data-route-state="([^"]*)">/g)].map((m) => `${m[1]} ${m[2]}`);
      expect(marks.sort(), variant).toEqual(ROWS.map((r) => `${r.slug} ${state}`).sort());
    }
  });
});

describe('allowances', () => {
  const PLANS_MODULE = '../../src/lib/plans.js';
  type Plans = typeof import('../../src/lib/plans.js');
  const labels = (p: Plans) => [
    p.freeKeylessCallsLabel(), p.freeCallsLabel(), p.freeDailyCallsLabel(), p.planCallsLabel('starter'), p.planDailyCallsLabel('starter')!,
  ];
  // doMock outlives resetModules, so every test after this block would get the changed plans.
  const reset = () => { vi.doUnmock(PLANS_MODULE); vi.resetModules(); };
  afterEach(reset);

  /** All a client row holds and all its tutorial prints, in both states, with the plan labels it was built from. */
  async function built(change?: Partial<Plans>) {
    reset();
    if (change) vi.doMock(PLANS_MODULE, async (original) => ({ ...await original<Plans>(), ...change }));
    const rows = (await import('../../src/lib/integrations-data/mcp-clients.js')).default.entries;
    const readme = (await import('../../src/lib/integrations-data/readme-mcp-clients.js')).README_ONLY_MCP_CLIENT_ROWS;
    const routes = await import('../../src/lib/integrations-data/client-routes.js');
    const text = Object.fromEntries([
      ...rows.map((r) => [r.slug, JSON.stringify([
        r, ...(r.hasDedicatedPage ? (['ok', 'safe'] as const).map((state) => routes.tutorialRegions(r, at(state))) : []),
      ], null, 1)]),
      ...readme.map((r) => [r.key, JSON.stringify(r, null, 1)]),
    ]) as Record<string, string>;
    return { text, labels: labels(await import('../../src/lib/plans.js')) };
  }

  it('every number of calls on a client row comes from plans.ts', async () => {
    const today = await built();
    const changed = await built({
      freeKeylessCallsLabel: () => '23', freeCallsLabel: () => '456', freeDailyCallsLabel: () => '78',
      planCallsLabel: () => '9,876', planDailyCallsLabel: () => '543',
    });
    expect(changed.labels).toEqual(['23', '456', '78', '9,876', '543']);
    const seen = new Set<string>();
    const typed: string[] = [];
    // A whole number, and not a version such as "Node.js 20+".
    const number = new RegExp(`(?<![\\d.,$-])(?:${today.labels.join('|')})(?![\\d+]|[.,]\\d)`, 'g');
    for (const [slug, text] of Object.entries(today.text)) {
      const want = text.replace(number, (n) => { seen.add(n); return changed.labels[today.labels.indexOf(n)]!; });
      const lines = changed.text[slug]!.split('\n');
      want.split('\n').forEach((line, i) => { if (line !== lines[i]) typed.push(`${slug}: ${lines[i]?.trim()}`); });
    }
    expect(typed, 'an allowance typed by hand, or taken from the wrong label').toEqual([]);
    expect([...seen].sort(), 'an allowance no row shows any more').toEqual([...today.labels].sort());
  });
});

describe('the safe line', () => {
  const kimi = ROWS.find((r) => r.slug === 'kimi')!;
  const own = ROWS.find((r) => r.slug === 'plain-http')!;

  it('says our address and the vendor\'s own guide', () => {
    expect(safeLines(kimi, at('safe'), 'docs').line).toBe(`Add AlgoVault as a remote MCP server: \`https://api.algovault.com/mcp?src=docs\`. Setup steps: [Kimi Code's guide](${kimi.source}).`);
    expect(safeLines(kimi, at('safe'), 'landing').card).toBe(`Remote MCP server: \`https://api.algovault.com/mcp?src=landing\` · [Kimi Code's guide](${kimi.source})`);
  });

  it('drops the guide when the vendor\'s page is gone, and never calls our own host a vendor\'s guide', () => {
    expect(safeLines(kimi, at('safe', { sourceGone: true }), 'docs').line).toBe('Add AlgoVault as a remote MCP server: `https://api.algovault.com/mcp?src=docs`.');
    expect(safeLines(own, at('safe'), 'bare').card).toBe('Remote MCP server: `https://api.algovault.com/mcp`');
  });
});

describe('signing in to Claude', () => {
  // LANDING-CLAUDE-ADD-LINK-W1: Claude pre-selects how to sign in, and signing in first or later both
  // reach a trade call (tests/integration/oauth-flow.test.ts), so no page names a choice. A switch
  // to `safe` must not bring the old instruction back.
  const claude = ROWS.find((r) => r.slug === 'claude-desktop')!;
  const places = (state: RouteStateName): Record<string, string> => ({
    walkthrough: withRouteState(claude, at(state)).walkthroughHtml,
    tutorial: tutorialRegions(claude, at(state)).setup!,
    readme: readmeStep1({ ...MCP_CLIENTS, entries: ROWS.map((r) => withRouteState(r, at(state))) }, routesModule),
    welcome: claudeConnectLines(claude, at(state)).join('\n'),
  });

  it.each(['ok', 'safe'] as const)('%s: every place says the same, and none names a sign-in choice', (state) => {
    const { walkthrough, tutorial, readme, welcome } = places(state);
    const free = "If Claude asks you to sign in, it's free.";
    const plan = `${free} Use your subscription email and your paid plan applies.`;
    expect(walkthrough).toContain(plan);
    expect(tutorial).toContain(plan);
    expect(readme).toContain(free);
    expect(welcome).toContain('\nWhen Claude asks you to sign in, use this email.\n');
    expect(welcome.includes('connectorUrl=https%3A%2F%2Fapi.algovault.com%2Fmcp">Add to Claude</a>')).toBe(state === 'ok');
    for (const [where, text] of Object.entries(places(state))) expect(text, where).not.toMatch(/how to sign in|when needed/i);
  });
});

describe('install links', () => {
  const links = ROWS.flatMap((row) => row.routes.filter((r): r is LinkRoute => r.kind === 'link').map((route) => [row.slug, route] as const));
  /** The server address a link carries, whichever way its vendor packs it. */
  function carried(href: string): { address: string; all: string } {
    const query = new URL(href).searchParams;
    const config = query.get('config');
    if (config === null) return { address: query.get('connectorUrl') ?? '', all: decodeURIComponent(href) };
    const all = Buffer.from(config, 'base64').toString('utf8');
    return { address: JSON.parse(all).url, all };
  }

  it('there are two, Claude\'s and Grok Build\'s', () => {
    expect(links.map(([slug]) => slug)).toEqual(['claude-desktop', 'cursor']);
  });

  it.each(links)('%s: carries the page\'s own address and no key', (_slug, route) => {
    for (const channel of CHANNELS) {
      const { address, all } = carried(installHref(route, channel));
      expect(address, channel).toBe(mcpAddress(channel));
      expect(all, channel).not.toMatch(/authorization|bearer|av_live|AV_API_KEY/i);
    }
  });

  it('Claude\'s link is the approved one', () => {
    expect(installHref(links[0][1], 'bare')).toBe('https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=AlgoVault&connectorUrl=https%3A%2F%2Fapi.algovault.com%2Fmcp');
  });

  it('Grok Build\'s link is its documented scheme with only the server\'s entry inside', () => {
    const href = installHref(links[1][1], 'bare');
    expect(href).toMatch(/^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=algovault&config=[A-Za-z0-9%]+$/);
    expect(JSON.parse(carried(href).all)).toEqual({ url: 'https://api.algovault.com/mcp' });
    expect(JSON.parse(carried(installHref(links[1][1], 'docs')).all).headers).toEqual({ 'X-AlgoVault-Track-Token': 'chan-docs' });
  });
});

describe('names and addresses', () => {
  it('a renamed client is introduced with both names, and then goes by the new one', () => {
    const cursor = ROWS.find((r) => r.slug === 'cursor')!;
    expect(clientLabel(cursor)).toBe('Grok Build (formerly Cursor)');
    expect(clientLabel({ displayName: 'Codex' })).toBe('Codex');
    const listed = withLabels(MCP_CLIENTS).entries.find((e) => e.slug === 'cursor')!;
    expect(listed.displayName).toBe('Grok Build (formerly Cursor)');
    expect(listed.walkthroughSummary).toBe('Grok Build &mdash; setup walkthrough');
    expect(withLabels(MCP_CLIENTS).entries.filter((e, i) => e !== ROWS[i]).map((e) => e.slug)).toEqual(['cursor']);
  });

  it('retag swaps the docs address and leaves another tag alone', () => {
    expect(retag('a https://api.algovault.com/mcp?src=docs b', 'landing')).toBe('a https://api.algovault.com/mcp?src=landing b');
    expect(retag('https://api.algovault.com/mcp?src=deepseek_harness', 'bare')).toBe('https://api.algovault.com/mcp?src=deepseek_harness');
  });

  it('inlineHtml escapes what it is given', () => {
    expect(inlineHtml('**[a](x://b?c=1&d=2)** `<k>`', { code: 'C', link: 'L' })).toBe('<strong><a L href="x://b?c=1&amp;d=2">a</a></strong> <code C>&lt;k&gt;</code>');
  });
});

describe('the date on a tutorial page', () => {
  // The builder reads the clock when it first loads, so nothing above may call clientPages().
  const DAY = 86_400_000;
  const later = new Date(Date.now() + 30 * DAY); // after every tutorial's last commit
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const pageOf = (slug: string) => `landing/integrations/${slug}.html`;
  const dateOf = (html: string) => /"dateModified": "(\d{4}-\d{2}-\d{2})/.exec(html)?.[1];
  const PAGES = ROWS.filter((r) => r.hasDedicatedPage);
  /** What `clients:build` would write with these rows switched to the other state. */
  const build = (switched: string[], root?: string) => clientPages({
    surface: {
      ...MCP_CLIENTS,
      entries: ROWS.map((r) => (switched.includes(r.slug)
        ? withRouteState(r, { ...r.routeState, state: r.routeState.state === 'ok' ? 'safe' : 'ok' })
        : r)),
    },
    readme: readmeModule,
    routes: routesModule,
    render: renderModule,
  } as unknown as Parameters<typeof clientPages>[0], root);
  const root = mkdtempSync(join(tmpdir(), 'client-page-dates-'));

  beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: later }); });
  afterAll(() => { vi.useRealTimers(); rmSync(root, { recursive: true, force: true }); });

  it('a run that changes no text moves no date', async () => {
    const pages = await build([]);
    expect(PAGES.filter((r) => pages.some((p) => p.file === pageOf(r.slug)))).toHaveLength(PAGES.length);
    expect(PAGES.length).toBeGreaterThanOrEqual(8);
    for (const p of pages) expect(p.after === p.before, p.file).toBe(true);
  });

  it.each(PAGES.map((r) => r.slug))('%s switched: its page is dated the day of the switch, and no other page moves', async (slug) => {
    const pages = await build([slug]);
    for (const { slug: other } of PAGES) {
      const page = pages.find((p) => p.file === pageOf(other))!;
      expect(dateOf(page.before), other).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(dateOf(page.after), other).toBe(other === slug ? day(later) : dateOf(page.before));
    }
  });

  it('a second run, a day later, changes nothing', async () => {
    const slugs = PAGES.map((r) => r.slug);
    for (const { file, after } of await build(slugs)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), after);
    }
    vi.setSystemTime(new Date(later.getTime() + DAY));
    const again = await build(slugs, root);
    expect(again.length).toBeGreaterThan(2 * slugs.length);
    for (const p of again) expect(p.after === p.before, p.file).toBe(true);
  });
});

describe('the state record', () => {
  const clients = [...ROWS.map((r) => ({ slug: r.slug, routes: r.routes })), ...README_ONLY_MCP_CLIENT_ROWS.map((r) => ({ slug: r.key, routes: r.routes }))];
  const edit = (slug: string, over: Record<string, unknown> | undefined) =>
    ({ ...routeStateRecord, rows: { ...routeStateRecord.rows, [slug]: over && { ...(routeStateRecord.rows as Record<string, object>)[slug], ...over } } });

  it('the committed record has one usable line for every client, and no other', () => {
    expect(clients.length).toBeGreaterThanOrEqual(14);
    expect(routeStateProblems(clients)).toEqual([]);
  });

  it.each([
    ['a client with no line', edit('kimi', undefined)],
    ['a line for no client', edit('nonesuch', at('ok') as never)],
    ['a third state', edit('kimi', { state: 'maybe' })],
    ['a third hand', edit('kimi', { by: 'someone' })],
    ['a day that is no day', edit('kimi', { since: '2026-13-40' })],
    ['an empty reason', edit('kimi', { why: ' ' })],
    ['a row with no route shown as ok', edit('glm-zcode', { state: 'ok' })],
    ['a row with no route left to the nightly', edit('glm-zcode', { by: 'nightly' })],
    ['no record at all', null],
  ])('refuses %s', (_what, record) => {
    expect(routeStateProblems(clients, record).length).toBeGreaterThan(0);
  });

  it('a missing or broken line reads as safe and never throws', () => {
    for (const record of [null, undefined, 'x', {}, { rows: [] }, edit('kimi', undefined), edit('kimi', { state: 'maybe' })]) {
      if (record === undefined) continue; // undefined means "the committed record"
      expect(routeStateOf('kimi', record).state).toBe('safe');
    }
    expect(routeStateOf('kimi').state).toMatch(/^(ok|safe)$/);
  });
});

describe('the type', () => {
  /** Compiles one route against types.ts, in memory. */
  function errors(route: string): string[] {
    const dir = join(__dirname, '..', '..', 'src', 'lib', 'integrations-data');
    const file = join(dir, '__route-under-test.ts');
    const text = `import type { ClientRoute } from './types.js';\nexport const r: ClientRoute = ${route};\n`;
    const options: ts.CompilerOptions = {
      strict: true, noEmit: true, skipLibCheck: true, types: [], target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.Node16, moduleResolution: ts.ModuleResolutionKind.Node16,
    };
    const host = ts.createCompilerHost(options);
    const { getSourceFile, fileExists, readFile } = host;
    host.getSourceFile = (name, ...rest) => (name === file ? ts.createSourceFile(name, text, ts.ScriptTarget.ES2022) : getSourceFile.call(host, name, ...rest));
    host.fileExists = (name) => name === file || fileExists.call(host, name);
    host.readFile = (name) => (name === file ? text : readFile.call(host, name));
    const program = ts.createProgram([file], options, host);
    return ts.getPreEmitDiagnostics(program).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
  }

  it('a link, a command and a file compile; a menu path does not', () => {
    const rest = "text: 'x', source: 'https://vendor.example/docs'";
    expect(errors(`{ kind: 'link', ${rest}, href: () => 'x://y/z' }`)).toEqual([]);
    expect(errors(`{ kind: 'command', ${rest} }`)).toEqual([]);
    expect(errors(`{ kind: 'file', ${rest} }`)).toEqual([]);
    expect(errors(`{ kind: 'menu', ${rest} }`).join('\n')).toMatch(/'"menu"' is not assignable/);
    expect(errors(`{ kind: 'command', text: 'x' }`).join('\n')).toMatch(/source/);
  }, 60_000);
});
