/**
 * How a client is set up, as every page says it (LANDING-CLIENT-SETUP-ROUTES-W1).
 *
 * A row in mcp-clients.ts types its ways in once: an install link, a command or a config file. This
 * file turns them, plus the row's line in client-route-state.json, into the card, the walkthrough,
 * the tutorial steps and the README cell. In `ok` a page shows the routes. In `safe` it shows one
 * line that stays true whatever the vendor does to its app: our address, and the vendor's own guide.
 *
 * It is also the only place that builds our address. /docs, /mcp, /integrations and the tutorials
 * carry `?src=docs`, the homepage `?src=landing`; README.md, /faq and /welcome carry none, because a
 * tag there would count their readers as another page's.
 */
import type {
  ClientRoute, ClientRow, EvidencedEntry, IntegrationEntry, LinkRoute, ReadmeCell, ReadmeOnlyClientRow, RouteState,
  RouteStateName, SurfaceModule,
} from './types.js';
import routeStateRecord from './client-route-state.json';

const MCP_ENDPOINT = 'https://api.algovault.com/mcp';

/** Where a text will be read, which decides the tag on our address. */
export type Channel = 'docs' | 'landing' | 'bare';
const CHANNELS: Readonly<Record<Channel, { tag?: string; trackToken?: string }>> = {
  docs: { tag: 'docs', trackToken: 'chan-docs' },
  landing: { tag: 'landing' },
  bare: {},
};

export function mcpAddress(channel: Channel): string {
  const { tag } = CHANNELS[channel];
  return tag ? `${MCP_ENDPOINT}?src=${tag}` : MCP_ENDPOINT;
}

/** Row text is typed with the docs address; every other channel swaps it here. */
export function retag(text: string, channel: Channel): string {
  return text.split(mcpAddress('docs')).join(mcpAddress(channel));
}

/** "Grok Build (formerly Cursor)": the first mention on a page. After that, `displayName`. */
export function clientLabel(row: { displayName: string; formerNames?: readonly string[] }): string {
  return row.formerNames?.length ? `${row.displayName} (formerly ${row.formerNames[0]})` : row.displayName;
}

/**
 * The surface as a page lists it: the table and the cards introduce a renamed client with both
 * names, and the walkthrough under the table uses the new one alone.
 */
export function withLabels<E extends IntegrationEntry>(surface: SurfaceModule<E>): SurfaceModule<E> {
  return {
    meta: surface.meta,
    entries: surface.entries.map((e) =>
      e.formerNames?.length
        ? { ...e, displayName: clientLabel(e), walkthroughSummary: e.walkthroughSummary ?? `${e.displayName} &mdash; setup walkthrough` }
        : e),
  };
}

// ── Text ────────────────────────────────────────────────────────────────────────────────────────

export interface InlineStyle { readonly code: string; readonly link: string }
const PAGE_STYLE: InlineStyle = {
  code: 'class="text-xs bg-navy-800 px-1 rounded"',
  link: 'class="text-mint-400 hover:underline"',
};
/** `card-secondary` lifts the link above the card's own whole-card link. */
const CARD_STYLE: InlineStyle = { ...PAGE_STYLE, link: 'class="card-secondary text-mint-400 hover:underline"' };

const escapeText = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The markdown this file writes, as HTML: `code`, [links](…) and **bold**, nothing else. */
export function inlineHtml(markdown: string, style: InlineStyle = PAGE_STYLE): string {
  return escapeText(markdown)
    .replace(/`([^`]+)`/g, (_, t) => `<code${style.code && ` ${style.code}`}>${t}</code>`)
    .replace(/\[([^\]]+)\]\(([^()\s]+)\)/g, (_, t, href) => `<a ${style.link} href="${href.replace(/"/g, '&quot;')}">${t}</a>`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

const paragraphs = (markdown: string): string[] => markdown.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);

/** An install link with this channel's address in it, and as markdown. */
export function installHref(route: LinkRoute, channel: Channel, trackToken = CHANNELS[channel].trackToken): string {
  return route.href({ address: mcpAddress(channel), trackToken });
}
const installLink = (route: LinkRoute, channel: Channel, trackToken?: string): string =>
  `[${route.text}](${installHref(route, channel, trackToken)})`;

// ── The safe line ───────────────────────────────────────────────────────────────────────────────

type SafeRow = Pick<ClientRow, 'displayName' | 'source' | 'routeCopy'>;

/** The vendor's own setup page. None when it is gone, and none when the row's source is our own host. */
export function guideLink(row: SafeRow, state: RouteState): string {
  if (state.sourceGone || /^https:\/\/([^/]+\.)?algovault\.com\//.test(row.source)) return '';
  return `[${row.routeCopy?.guideName ?? row.displayName}'s guide](${row.source})`;
}

/** Markdown. `line` goes in the text of a page, `card` on a card or in a table. */
export function safeLines(row: SafeRow, state: RouteState, channel: Channel): { line: string; card: string } {
  const guide = guideLink(row, state);
  const address = `\`${mcpAddress(channel)}\``;
  return {
    line: `Add AlgoVault as a remote MCP server: ${address}.${guide ? ` Setup steps: ${guide}.` : ''}`,
    card: `Remote MCP server: ${address}${guide ? ` · ${guide}` : ''}`,
  };
}

// ── A row in a state ────────────────────────────────────────────────────────────────────────────

const shownRoutes = (routes: readonly ClientRoute[], state: RouteStateName): readonly ClientRoute[] =>
  state === 'ok' ? routes : routes.filter((r) => r.inSafe);

/** The README's two cells for a client in `state`. */
function readmeCells(
  row: SafeRow & { formerNames: readonly string[]; routes: readonly ClientRoute[] }, typed: ReadmeCell, state: RouteState,
): { client: string; cell: string } {
  const former = row.formerNames.length ? ` (formerly ${row.formerNames[0]})` : '';
  const client = typed.client ?? `**${row.displayName}**${former}${typed.note ? ` ${typed.note}` : ''}`;
  if (state.state === 'safe') return { client, cell: safeLines(row, state, 'bare').card };
  const link = row.routes.find((r): r is LinkRoute => r.kind === 'link');
  const cell = typed.cell ?? (link ? installLink(link, 'bare') : undefined);
  if (!cell) throw new Error(`"${row.displayName}" has neither a README cell nor an install link`);
  return { client, cell };
}

/**
 * The row as a page in `channel` prints it in `state`. The typed fields stay on the result, so any
 * entry can be projected again in the other state.
 */
export function withRouteState(row: ClientRow, state: RouteState, channel: Channel = 'docs'): EvidencedEntry {
  const ok = state.state === 'ok';
  const shown = shownRoutes(row.routes, state.state);
  const safe = safeLines(row, state, channel);
  const p = (html: string): string => `      <p>${html}</p>`;
  const card = [
    ...(ok ? [] : [inlineHtml(safe.card, CARD_STYLE)]),
    ...shown.map((r) => (r.kind === 'link' ? inlineHtml(`**${installLink(r, channel)}**`, CARD_STYLE) : '') + (r.card ?? '')),
  ].join('');
  const walkthrough = [
    ...(ok ? [] : [safe.line, ...paragraphs(row.safeNote)].map((t) => p(inlineHtml(t)))),
    ...shown.flatMap((r) => [
      r.kind === 'link' ? p(inlineHtml(`**${installLink(r, channel)}**`)) : '',
      ...paragraphs(r.body ?? '').map((t) => p(inlineHtml(t))),
      r.docs ?? '',
    ]),
    row.routeCopy?.docsTail ?? '',
    ok ? row.routeCopy?.docsTested ?? '' : '',
  ].filter(Boolean).join('\n');
  return {
    ...row,
    routeState: state,
    whatYouGet: row.routeCopy?.whatYouGet?.[state.state] ?? row.whatYouGet,
    setupSummary: retag(card, channel),
    walkthroughHtml: retag(walkthrough, channel),
    ...(row.readmeCell ? { readme: readmeCells(row, row.readmeCell, state) } : {}),
  };
}

/** Every mcp-clients row, in the state the record gives it. */
export function projectClientRows(rows: readonly ClientRow[]): EvidencedEntry[] {
  return rows.map((r) => withRouteState(r, routeStateOf(r.slug)));
}

/** A README-only client with its two cells. */
export type ReadmeOnlyClient = ReadmeOnlyClientRow & { readonly client: string; readonly cell: string; readonly routeState: RouteState };
export function projectReadmeOnlyRow(row: ReadmeOnlyClientRow, state: RouteState = routeStateOf(row.key)): ReadmeOnlyClient {
  return { ...row, ...readmeCells(row, row.readmeCell, state), routeState: state };
}

/**
 * The tutorial's generated parts, by region name. Markdown. `setup` is the steps; the rest are the
 * parts `routeCopy.tutorial` types for each state (a troubleshooting line about a config file means
 * nothing beside the safe line).
 */
export function tutorialRegions(row: ClientRow, state: RouteState): Readonly<Record<string, string>> {
  const ok = state.state === 'ok';
  const parts = [
    ...(ok ? [] : [safeLines(row, state, 'docs').line, row.safeNote]),
    ...shownRoutes(row.routes, state.state).flatMap((r) =>
      [r.kind === 'link' ? `**${installLink(r, 'docs', `int-${row.slug}`)}**` : '', r.body ?? '', r.tutorial ?? '']),
  ].filter(Boolean);
  return {
    setup: (row.routeCopy?.tutorialLead?.[state.state] ?? '') + parts.join('\n\n'),
    ...Object.fromEntries(Object.entries(row.routeCopy?.tutorial ?? {}).map(([k, v]) => [k, v[state.state]])),
  };
}

// ── The state record ────────────────────────────────────────────────────────────────────────────

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (v: unknown): boolean => typeof v === 'string' && ISO_DAY.test(v) && !Number.isNaN(Date.parse(v));

function lineProblems(line: unknown): string[] {
  if (typeof line !== 'object' || line === null) return ['is missing'];
  const l = line as Record<string, unknown>;
  const out: string[] = [];
  if (l.state !== 'ok' && l.state !== 'safe') out.push(`state must be "ok" or "safe", not ${JSON.stringify(l.state)}`);
  if (l.by !== 'hand' && l.by !== 'nightly') out.push(`by must be "hand" or "nightly", not ${JSON.stringify(l.by)}`);
  if (!isDay(l.since)) out.push(`since must be a day like 2026-12-22, not ${JSON.stringify(l.since)}`);
  if (typeof l.why !== 'string' || !l.why.trim()) out.push('why is empty');
  if (l.sourceGone !== undefined && typeof l.sourceGone !== 'boolean') out.push('sourceGone must be true or false');
  return out;
}

const recordRows = (record: unknown): Record<string, unknown> => {
  const rows = (record as { rows?: unknown } | null)?.rows;
  return typeof rows === 'object' && rows !== null && !Array.isArray(rows) ? (rows as Record<string, unknown>) : {};
};

/**
 * A client's state. A line that is missing or broken reads as `safe` and never throws: the safe line
 * is true for every client, and this runs while a page is being served. The build refuses such a
 * record (`routeStateProblems`), so nothing ships on this fallback.
 */
export function routeStateOf(slug: string, record: unknown = routeStateRecord): RouteState {
  const line = recordRows(record)[slug];
  if (lineProblems(line).length) return { state: 'safe', since: '', why: 'no usable state on record', by: 'hand' };
  return line as RouteState;
}

/** What is wrong with the record, one line each. Empty = every client has exactly one usable state. */
export function routeStateProblems(
  clients: ReadonlyArray<{ slug: string; routes: readonly ClientRoute[] }>, record: unknown = routeStateRecord,
): string[] {
  const rows = recordRows(record);
  const known = new Set(clients.map((c) => c.slug));
  const out = Object.keys(rows).filter((k) => !known.has(k)).map((k) => `${k}: no such client`);
  for (const { slug, routes } of clients) {
    const bad = lineProblems(rows[slug]);
    out.push(...bad.map((b) => `${slug}: ${b}`));
    if (!bad.length && !routes.length) {
      const { state, by } = rows[slug] as RouteState;
      if (state !== 'safe' || by !== 'hand') out.push(`${slug}: it has no route, so only state "safe" switched by "hand" is possible`);
    }
  }
  return out;
}
