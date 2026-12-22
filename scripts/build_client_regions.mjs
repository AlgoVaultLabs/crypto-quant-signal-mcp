#!/usr/bin/env node
// @ts-check
/**
 * build_client_regions.mjs — every client step a page shows, written from the client's row.
 *
 * The rows (src/lib/integrations-data/mcp-clients.ts, readme-mcp-clients.ts) hold each client's
 * ways in; client-route-state.json says whether a page shows them or the safe line. This writes the
 * result into marked regions of:
 *   README.md                                 quick-start step 1 and the client table
 *   docs/integrations/mcp-clients/<slug>.md   the tutorial's steps and the parts that go with them
 *   landing/integrations/<slug>.html          the same parts, rendered; dated today when this run changes
 *                                             the tutorial's text
 *   landing/faq.html                          the "which clients" answer, visible and structured
 *   landing/index.html                        the quickstart steps and the client grid
 * /docs, /mcp and /integrations read the same rows through build_docs and build_landing. It needs
 * neither the vault nor the skills repo.
 *
 * Usage (after `npm run build`; `npm run clients:build` runs the whole chain):
 *   node scripts/build_client_regions.mjs              # write
 *   node scripts/build_client_regions.mjs --check      # CLIENT_REGIONS_VERDICT=IN_SYNC|DRIFT|INDETERMINATE
 *   node scripts/build_client_regions.mjs --self-test  # CLIENT_REGIONS_SELFTEST=PASS|FAIL
 *
 * Exit: 0 IN_SYNC (or written) · 1 DRIFT · 3 INDETERMINATE (no dist/, a page or a marker missing).
 * No network.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homeRegions } from './lib/landing-client-rows.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const DATA = join(ROOT, 'dist', 'lib', 'integrations-data');

const markers = (name, prefix = 'BUILD:') => [`<!-- ${prefix}${name}:start -->`, `<!-- ${prefix}${name}:end -->`];

/** Where the region called `name` sits in `text`. Throws unless its two markers are there once each, in order. */
function locate(text, name, prefix) {
  const [start, end] = markers(name, prefix);
  const s = text.indexOf(start);
  const e = text.indexOf(end);
  if (s < 0 || e < 0) throw new Error(`the "${name}" markers are missing`);
  if (text.indexOf(start, s + 1) >= 0 || text.indexOf(end, e + 1) >= 0) throw new Error(`the "${name}" markers are there twice`);
  if (e < s) throw new Error(`the "${name}" markers are in the wrong order`);
  return { from: s + start.length, to: e };
}

export function readRegion(text, name, prefix) {
  const { from, to } = locate(text, name, prefix);
  return text.slice(from, to);
}

/** Put `content` between the markers, exactly as given. */
export function writeRegion(text, name, content, prefix) {
  const { from, to } = locate(text, name, prefix);
  return text.slice(0, from) + content + text.slice(to);
}

/** The parts of a page's text that sit between two fixed phrases, where a marker cannot go. */
function writeBetween(text, before, after, content) {
  const s = text.indexOf(before);
  const e = text.indexOf(after, s + before.length);
  if (s < 0 || e < 0 || text.indexOf(before, s + 1) >= 0) throw new Error(`"${before.trim()} … ${after.trim()}" is not there exactly once`);
  return text.slice(0, s + before.length) + content + text.slice(e);
}

/** Markdown and block regions sit on their own lines. */
const block = (content) => (content ? `\n${content}\n` : '\n');

/** The regions of the homepage artboard(s) in `html`, whichever of the two it holds. */
export function fillHomeRegions(html, surface, routes) {
  let out = html;
  let filled = 0;
  for (const [name, content] of Object.entries(homeRegions(surface, routes))) {
    if (!out.includes(markers(name)[0])) continue;
    out = writeRegion(out, name, content);
    filled += 1;
  }
  if (!filled) throw new Error('no homepage region is there');
  return out;
}

// ── The words that belong to one page ───────────────────────────────────────────────────────────

const isOk = (row) => row.routeState.state === 'ok';
const rowOf = (surface, slug) => {
  const row = surface.entries.find((e) => e.slug === slug);
  if (!row) throw new Error(`no "${slug}" row`);
  return row;
};

export function readmeStep1(surface, routes) {
  const claude = rowOf(surface, 'claude-desktop');
  const url = `\`${routes.mcpAddress('bare')}\``;
  const install = isOk(claude) ? claude.routes.find((r) => r.kind === 'link') : undefined;
  return install
    ? `**1. Add AlgoVault to Claude.** [**${install.text}**](${routes.installHref(install, 'bare')}) opens Claude with the name and URL filled in. Nothing is added until you confirm. If Claude asks you to sign in, it's free.

Another client? Give it this URL: ${url}. The table below has the exact step.`
    : `**1. Add AlgoVault to your client.** Give it this URL: ${url}. The table below has the exact step.

If Claude asks how to sign in, choose **Sign in when needed**. When Claude asks, sign in with your email.`;
}

const FAQ_SAME_URL = ['claude-code', 'codex', 'cursor', 'cline', 'kimi', 'glm-zcode'];

export function faqClients(surface) {
  const names = FAQ_SAME_URL.map((slug) => { const r = rowOf(surface, slug); return r.vendorName?.text ?? r.displayName; });
  const claude = isOk(rowOf(surface, 'claude-desktop')) ? 'use Add to Claude in the docs' : 'follow the steps in the docs';
  return `For Claude, ${claude}. ${names.slice(0, -1).join(', ')} and ${names.at(-1)} take the same URL.`;
}

// ── Every page ──────────────────────────────────────────────────────────────────────────────────

/** The compiled rows and renderers. Null = cannot verify (run `npm run build`). */
export function loadClients() {
  if (!['mcp-clients.js', 'readme-mcp-clients.js', 'client-routes.js', 'render.js'].every((f) => existsSync(join(DATA, f)))) return null;
  return {
    surface: require(join(DATA, 'mcp-clients.js')).default,
    readme: require(join(DATA, 'readme-mcp-clients.js')),
    routes: require(join(DATA, 'client-routes.js')),
    render: require(join(DATA, 'render.js')),
  };
}

/**
 * What every page should say, beside what it says.
 * @returns {Promise<Array<{file: string, before: string, after: string, regions: number}>>}
 */
export async function clientPages(clients, root = ROOT) {
  const { surface, readme, routes, render } = clients;
  const { renderArticle, pageDates } = await import('./render-integrations.mjs');
  const pages = [];
  const page = (file, regions, change) => {
    const before = readFileSync(join(root, file), 'utf8');
    try {
      pages.push({ file, before, after: change(before), regions });
    } catch (e) {
      throw new Error(`${file}: ${e instanceof Error ? e.message : e}`);
    }
    return pages[pages.length - 1];
  };

  page('README.md', 2, (text) => {
    const table = render.renderReadmeMcpClientsTable(surface, readme.README_MCP_CLIENT_ORDER, readme.README_ONLY_MCP_CLIENT_ROWS);
    const step = writeRegion(text, 'MCP_CLIENTS_README_STEP1', block(readmeStep1(surface, routes)), '');
    return writeRegion(step, 'MCP_CLIENTS_README_TABLE', block(table), '');
  });

  for (const row of surface.entries.filter((e) => e.hasDedicatedPage)) {
    const parts = Object.entries(routes.tutorialRegions(row, row.routeState));
    const name = (part) => `client-${row.slug}-${part}`;
    const tutorial = page(`docs/integrations/mcp-clients/${row.slug}.md`, parts.length, (text) => {
      const typed = [...text.matchAll(/<!-- BUILD:(client-[a-z0-9-]+):start -->/g)].map((m) => m[1]);
      const unknown = typed.filter((t) => !parts.some(([part]) => name(part) === t));
      if (unknown.length) throw new Error(`nothing writes the region ${unknown.join(', ')}`);
      return parts.reduce((t, [part, content]) => writeRegion(t, name(part), block(content)), text);
    });
    page(`landing/integrations/${row.slug}.html`, parts.length, (html) => {
      const article = renderArticle(row.slug, tutorial.after);
      const next = parts.reduce((t, [part]) => writeRegion(t, name(part), readRegion(article, name(part))), html);
      const edited = tutorial.after !== tutorial.before;
      if (next === html && !edited) return html;
      return writeBetween(next, '"dateModified": "', '"', pageDates(row.slug, { edited }).modified);
    });
  }

  page('landing/faq.html', 2, (html) => {
    const answer = faqClients(surface);
    return writeBetween(writeRegion(html, 'faq-clients', answer), '/mcp, so any MCP client connects. ', ' Z.ai dials it', answer);
  });

  page('landing/index.html', 8, (html) => {
    for (const name of Object.keys(homeRegions(surface, routes))) locate(html, name);
    return fillHomeRegions(html, surface, routes);
  });
  return pages;
}

/** Every page `npm run clients:build` may change: the ones above, and the three build_docs and build_landing fill. */
export async function pageList(clients, root = ROOT) {
  return ['landing/docs.html', 'landing/integrations.html', 'landing/mcp.html', ...(await clientPages(clients, root)).map((p) => p.file)];
}

/** @returns {Promise<{verdict: 'IN_SYNC'|'DRIFT'|'INDETERMINATE', drifted: string[], regions: number, why?: string}>} */
export async function checkClientRegions(root = ROOT) {
  const clients = loadClients();
  if (!clients) return { verdict: 'INDETERMINATE', drifted: [], regions: 0, why: 'dist/lib/integrations-data is not there — run `npm run build`' };
  try {
    const pages = await clientPages(clients, root);
    const drifted = pages.filter((p) => p.after !== p.before).map((p) => p.file);
    return { verdict: drifted.length ? 'DRIFT' : 'IN_SYNC', drifted, regions: pages.reduce((n, p) => n + p.regions, 0) };
  } catch (e) {
    return { verdict: 'INDETERMINATE', drifted: [], regions: 0, why: e instanceof Error ? e.message : String(e) };
  }
}

export function selfTest() {
  const fails = [];
  const is = (what, got, want) => { if (got !== want) fails.push(`${what}: ${JSON.stringify(got)} instead of ${JSON.stringify(want)}`); };
  const throws = (what, fn) => { try { fn(); fails.push(`${what} was accepted`); } catch { /* refused, as it must be */ } };
  const [s, e] = markers('x');
  is('a region is replaced and nothing else', writeRegion(`a${s}old${e}b`, 'x', 'new'), `a${s}new${e}b`);
  is('writing twice changes nothing', writeRegion(writeRegion(`${s}${e}`, 'x', 'n'), 'x', 'n'), `${s}n${e}`);
  is('a region reads back', readRegion(`a${s}old${e}b`, 'x'), 'old');
  throws('a missing end marker', () => writeRegion(`a${s}old`, 'x', 'new'));
  throws('a doubled marker', () => writeRegion(`${s}${s}old${e}`, 'x', 'new'));
  throws('markers in the wrong order', () => writeRegion(`${e}old${s}`, 'x', 'new'));
  is('text between two phrases', writeBetween('one two three', 'one ', ' three', '2'), 'one 2 three');
  throws('a phrase that is gone', () => writeBetween('one two', 'one ', ' three', '2'));
  throws('a phrase that is there twice', () => writeBetween('one a three one b three', 'one ', ' three', '2'));
  return { pass: fails.length === 0, fails };
}

/** The read-only twin: say what differs, write nothing. */
async function check() {
  const r = await checkClientRegions();
  if (r.why) console.error(`✗ ${r.why}`);
  for (const f of r.drifted) console.error(`✗ ${f} differs from the client rows — run \`npm run clients:build\` and commit.`);
  if (r.verdict === 'IN_SYNC') console.log(`✓ ${r.regions} client regions match the rows and their state.`);
  return r.verdict;
}

async function write() {
  const clients = loadClients();
  if (!clients) {
    console.error('✗ dist/lib/integrations-data is not there — run `npm run build`');
    return 'INDETERMINATE';
  }
  try {
    const changed = (await clientPages(clients)).filter((p) => p.after !== p.before);
    for (const { file, after } of changed) {
      writeFileSync(join(ROOT, `${file}.tmp`), after);
      renameSync(join(ROOT, `${file}.tmp`), join(ROOT, file));
      console.log(`✓ wrote ${file}`);
    }
    if (!changed.length) console.log('✓ every client region is current.');
    return 'IN_SYNC';
  } catch (e) {
    console.error(`✗ ${e instanceof Error ? e.message : e}`);
    return 'INDETERMINATE';
  }
}

const EXIT = { IN_SYNC: 0, DRIFT: 1, INDETERMINATE: 3 };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--self-test')) {
    const st = selfTest();
    for (const f of st.fails) console.error(`  ✗ ${f}`);
    console.log(`CLIENT_REGIONS_SELFTEST=${st.pass ? 'PASS' : 'FAIL'}`);
    process.exitCode = st.pass ? 0 : 1;
  } else {
    const verdict = await (process.argv.includes('--check') ? check() : write());
    console.log(`CLIENT_REGIONS_VERDICT=${verdict}`);
    process.exitCode = EXIT[verdict];
  }
}
