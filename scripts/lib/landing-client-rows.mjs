// scripts/lib/landing-client-rows.mjs — the homepage's MCP clients, drawn from their rows.
//
// The quickstart section of landing/index.html comes from a vault JSX file that CI cannot read. The
// JSX owns the layout and draws an empty marked region wherever a client shows; this file is what
// goes in those regions. Three users:
//   - scripts/render-jsx-static.mjs     fills them when the page is baked from the JSX
//   - scripts/build_client_regions.mjs  refills them in the committed page, without the vault
//   - scripts/check-mcp-client-copy.mjs CHECK 10 reads the grid back and compares it with the rows
// Side-effect free: no I/O, no globals, nothing runs at import.

/** Text as React writes it into HTML, so a region equals what the JSX used to bake. */
const escapeText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#x27;');

const ENTITIES = {
  '&rarr;': '→', '&hellip;': '…', '&mdash;': '—', '&middot;': '·', '&lt;': '<', '&gt;': '>', '&quot;': '"',
  '&#39;': "'", '&rsquo;': "'", '&apos;': "'", '&nbsp;': ' ', '&amp;': '&',
};
const decode = (s) => s.replace(/&(?:rarr|hellip|mdash|middot|lt|gt|quot|#39|rsquo|apos|nbsp|amp);/g, (e) => ENTITIES[e]);

const LINK_STYLE = 'style="color:var(--accent, var(--mint))"';

/**
 * A card's text for the homepage. The row's HTML is written for /integrations and carries Tailwind
 * classes the homepage does not load, so every tag goes except the links, which keep their address.
 */
function landingHtml(html) {
  return html.split(/(<a\b[^>]*>|<\/a>)/)
    .map((part) => {
      if (part === '</a>') return part;
      const href = /^<a\b[^>]*\shref="([^"]*)"/.exec(part);
      if (href) return `<a href="${href[1]}" ${LINK_STYLE}>`;
      return escapeText(decode(part.replace(/<[^>]*>/g, '')));
    })
    .join('')
    .replace(/\s+/g, ' ')
    .trim();
}

// LANDING-QUICKSTART-SRC-TAG-W1: a homepage reader's first call is counted by `?src=landing`. The
// row's own address is retagged by withRouteState(); this catches one typed without a tag.
const tagForLanding = (text) =>
  text.replace(/https:\/\/api\.algovault\.com\/mcp(?![?&\w])/g, 'https://api.algovault.com/mcp?src=landing');

/**
 * The rows the grid shows, in SoT order. It does not filter on `hasDedicatedPage` as the
 * /integrations grid does: a card here says "this works today", and Z.ai's API and DeepSeek do,
 * with nothing to install. `connect` is HTML.
 * @param routes the compiled client-routes module
 */
export function landingClientRows(surface, routes) {
  return surface.entries.map((e) => ({
    slug: e.slug,
    state: e.routeState.state,
    label: routes.clientLabel(e),
    kind: e.kind || 'native',
    connect: tagForLanding(landingHtml(routes.withRouteState(e, e.routeState, 'landing').setupSummary)),
    tutorial: e.fullTutorialUrl || null,
  }));
}

const isModel = (r) => r.kind === 'api-level' || r.kind === 'byo-model';

/** The order the page shows them in: the clients, then what needs no client, then your own model. */
export function landingGridOrder(rows) {
  return [...rows.filter((r) => !isModel(r)), ...rows.filter((r) => r.kind === 'api-level'), ...rows.filter((r) => r.kind === 'byo-model')];
}

const EYEBROWS = { 'api-level': '· no client needed', 'byo-model': '· bring your own model' };

function clientCard(row, mobile) {
  const eyebrow = EYEBROWS[row.kind];
  const inner = [
    eyebrow ? `<div style="font-family:var(--font-mono);font-size:9.5px;color:var(--fg-3);letter-spacing:0.14em;text-transform:uppercase;margin-bottom:8px">${eyebrow}</div>` : '',
    `<div style="font-family:var(--font-display);font-size:${mobile ? 15 : 16}px;font-weight:500;color:var(--fg);letter-spacing:-0.01em;margin-bottom:6px">${escapeText(row.label)}</div>`,
    `<div style="font-family:var(--font-mono);font-size:11.5px;line-height:1.5;color:${row.tutorial ? 'var(--accent, var(--mint))' : 'var(--fg-3)'};word-break:${row.tutorial ? 'normal' : 'break-word'}">${row.tutorial ? 'Tutorial →' : row.connect}</div>`,
  ].join('');
  const style = `padding:${mobile ? '16px 16px' : '18px 20px'};border:1px solid var(--line);border-radius:14px;background:oklch(0.18 0.014 265 / 0.55);display:flex;flex-direction:column;text-decoration:none`;
  // The live page's own word for the state it shows: ops/monitoring/client-route-switch.py reads it.
  const mark = `data-client="${row.slug}" data-route-state="${row.state}"`;
  return row.tutorial ? `<a href="${row.tutorial}" style="${style}" ${mark}>${inner}</a>` : `<div style="${style}" ${mark}>${inner}</div>`;
}

const stepTitle = (text, mobile) =>
  `<div style="font-family:var(--font-display);font-size:${mobile ? 17 : 19}px;font-weight:500;color:var(--fg);letter-spacing:-0.012em;margin-bottom:8px;text-wrap:balance">${escapeText(text)}</div>`;
const stepText = (html) =>
  `<div style="font-size:13.5px;color:var(--fg-2);font-family:var(--font-text);line-height:1.55;word-break:normal">${html}</div>`;

/**
 * The homepage's marked regions, by name. Claude's own words for each state are typed here; the
 * link, the guide and the address come from its row.
 * @returns {Record<string, string>}
 */
export function homeRegions(surface, routes) {
  const claude = surface.entries.find((e) => e.slug === 'claude-desktop');
  if (!claude) throw new Error('the homepage quickstart needs the claude-desktop row');
  const install = claude.routeState.state === 'ok' ? claude.routes.find((r) => r.kind === 'link') : undefined;
  const guide = routes.guideLink(claude, claude.routeState);
  const style = { code: '', link: LINK_STYLE };
  const button = install
    && `<a href="${escapeText(routes.installHref(install, 'landing'))}" class="btn btn-primary accent-cyan" style="background:var(--accent, var(--mint));color:oklch(0.16 0.05 165)">${escapeText(install.text)}</a>`;
  // The COPY button beside step 2 copies what this shows.
  const address = `<div data-av-copy-src="" style="font-size:13.5px;color:var(--accent, var(--mint));font-family:var(--font-mono);line-height:1.55;word-break:break-all">${routes.mcpAddress('landing')}</div>`;
  const rows = landingGridOrder(landingClientRows(surface, routes));
  const out = {};
  for (const [variant, mobile] of [['desktop', false], ['mobile', true]]) {
    out[`home-step-1-${variant}`] = install
      ? stepTitle('Add AlgoVault to Claude', mobile) + stepText(button)
      : stepTitle('Add a remote MCP server in Claude', mobile) + (guide ? stepText(routes.inlineHtml(guide, style)) : '');
    out[`home-step-2-${variant}`] = install
      ? stepTitle('Confirm the name and URL', mobile) + stepText('Another client? Paste this URL:') + address
      : stepTitle('Paste this URL', mobile) + address;
    out[`home-clients-${variant}`] = rows.filter((r) => !isModel(r)).map((r) => clientCard(r, mobile)).join('');
    out[`home-models-${variant}`] = rows.filter(isModel).map((r) => clientCard(r, mobile)).join('');
  }
  return out;
}
