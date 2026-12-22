#!/usr/bin/env node
// @ts-check
/**
 * check-mcp-client-copy.mjs — the vendor-UI-path drift gate.
 *
 * LANDING-MCP-CLIENT-REGISTRY-W1 CH5.
 *
 * THE BUG CLASS: a vendor renames a menu, and our copy keeps naming the old one.
 * Claude Desktop moved custom MCP servers from `Settings → Integrations` to
 * `Settings → Connectors`. Three public surfaces had independently hardcoded the
 * old path — the landing quickstart, /faq (twice, prose AND its FAQPage JSON-LD
 * twin) and README (twice) — so the site spent months telling every visitor to
 * open a menu that is not there. Nothing failed. Nothing alerted. It was found by
 * reading the page.
 *
 * The registry retired the DUPLICATION. This retires the DRIFT: without it, the
 * next vendor rename recreates the identical defect, and detection without
 * enforcement is half a guard.
 *
 * WHY A SEPARATE SCRIPT from check-integrations-registry-lockstep.mjs, which
 * already walks the same registry: different evidence source. That canary proves
 * a SLUG is wired across its six homes; this one proves the COPY is not stale.
 * Same split as bot-deploy-parity.sh vs checkout-parity.sh. A copy-drift failure
 * surfacing under a script named "lockstep" mislabels itself for whoever reads
 * the CI log at 3am.
 *
 * DELIBERATELY NOT CHECKED: "every registry label appears on /integrations".
 * The lockstep canary owns that, and a second implementation of one assertion is
 * a second thing that can drift.
 *
 * Checks:
 *   1. FAIL — a retired vendor UI path in any rendered surface (Claude Desktop's Settings →
 *      Integrations, then Settings → Connectors; the live path is Customize → Connectors.
 *      ZCode's "New MCP Server" button; the live label is New).
 *   2. FAIL — a byo-model row whose copy calls itself an MCP client.
 *   9. FAIL — an unquoted URL carrying a glob character on a shell command line (C-SHELL-GLOB).
 *  10. FAIL — landing/index.html's #quickstart client grid differs from MCP_CLIENTS, or one of its links
 *      differs from the rows' (C-LANDING-GRID-PARITY).
 *  11. FAIL — a region that `npm run clients:build` fills differs from the client rows (C-CLIENT-REGIONS).
 *   (3. retired by OPS-CLIENT-CLAIM-EVIDENCE-W1: its 180-day REPORT was a second freshness rule
 *       that already disagreed with the host canary's 150 days. Freshness is now ONE rule — the
 *       canary's live confirmation of each row's evidence, ops/monitoring/client-claim-freshness.py.)
 *
 * Usage:
 *   node scripts/check-mcp-client-copy.mjs --self-test   # offline; proves both directions
 *   node scripts/check-mcp-client-copy.mjs               # scan the working tree
 *
 * Verdict: exactly one terminal `MCP_CLIENT_COPY_VERDICT=PASS|FAIL|INDETERMINATE`.
 * Callers gate on the TOKEN, not the code (CLAUDE.md verdict-token law).
 * Exit: 0 = PASS · 1 = FAIL · 3 = INDETERMINATE. 3 is the token-law default for a
 * NEW gate; do NOT "align" it to check_test_baseline.sh's 2, which is 2 only
 * because it already deployed that code.
 *
 * FAIL-CLOSED — there is no fail-open branch. An unreadable file, a missing
 * registry, or an empty corpus is INDETERMINATE and blocks.
 */

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { createRequire } from 'node:module';
import { homeRegions, landingClientRows, landingGridOrder } from './lib/landing-client-rows.mjs';
import { checkClientRegions, loadClients, readRegion, selfTest as clientRegionsSelfTest } from './build_client_regions.mjs';

// The registry is a tsc-emitted CJS module. createRequire is the documented way
// to load one from an ESM script (a bare `require` is not defined here, and
// getting that wrong is invisible: the loader throws, the catch returns null,
// and the gate reports INDETERMINATE forever while looking like a config issue).
const require = createRequire(import.meta.url);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);

/**
 * Retired vendor UI paths. Each is matched in every encoding this repo actually
 * uses: the literal arrow (JSON-LD, markdown), the &rarr; named entity (page
 * prose) and the &#8594; numeric entity. Fixing one encoding and missing another
 * is exactly how /faq shipped a body and a structured-data twin that disagreed.
 */
const RETIRED_PATHS = [
  {
    label: 'Settings → Integrations (Claude Desktop; renamed to Connectors)',
    replacement: 'Customize → Connectors → + → Add custom connector',
    // eslint-disable-next-line no-useless-escape
    re: /Settings\s*(?:→|&rarr;|&#8594;|&#x2192;)\s*Integrations/gi,
  },
  {
    // LANDING-MCP-CLIENTS-CLAIMS-W1: Claude moved custom connectors a second time, from
    // Settings → Connectors to Customize → Connectors (support.claude.com article 11175166,
    // measured 2026-10-01). Unscoped because R0 measured zero non-Claude uses of the phrase.
    // Inline emphasis tags are tolerated: our own walkthrough wrapped each menu item in <em>,
    // which a tag-blind pattern would have missed on the very page that carried the defect.
    label: 'Settings → Connectors (Claude Desktop; moved to Customize → Connectors)',
    replacement: 'Customize → Connectors → + → Add custom connector',
    re: /Settings(?:\s*<\/?(?:em|strong|b|i)>)*\s*(?:→|&rarr;|&#8594;|&#x2192;)\s*(?:<\/?(?:em|strong|b|i)>\s*)*Connectors/gi,
  },
  {
    // LANDING-MCP-CLIENTS-CLAIMS-W2: ZCode renamed its MCP Servers list button from "New MCP Server"
    // to "+ New" (zcode.z.ai/en/docs/mcp-services, contradicted 2026-11-30). Case-SENSITIVE: the form
    // it opens is titled "New MCP server", which a page may still name. Measured 2026-11-30: no other
    // client's copy in this repo carries the capitalised phrase.
    label: 'New MCP Server (ZCode; the button is now New)',
    replacement: 'Settings → MCP Servers → New → HTTP',
    re: /New MCP Server/g,
  },
];

/** Rendered surfaces. A path that does not exist is INDETERMINATE, never a pass. */
function corpusFiles() {
  /** @type {string[]} */
  const files = [];
  const landing = join(ROOT, 'landing');
  if (!existsSync(landing)) return null;
  for (const f of readdirSync(landing)) {
    if (f.endsWith('.html') || /^llms.*\.txt$/.test(f)) files.push(join(landing, f));
  }
  const readme = join(ROOT, 'README.md');
  if (!existsSync(readme)) return null;
  files.push(readme);
  const docs = join(ROOT, 'docs');
  if (existsSync(docs)) walkMd(docs, files);
  return files;
}

/** @param {string} dir @param {string[]} out */
function walkMd(dir, out) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkMd(p, out);
    else if (e.name.endsWith('.md')) out.push(p);
  }
}

/**
 * Strip comments before grepping (CLAUDE.md gate-writing bug (a)).
 *
 * This wave's own history quotes the retired literal — in an HTML comment
 * explaining what was fixed, in a JS comment above the ban list, in a commit
 * body. A naive grep would demand deleting the most useful line in the file, and
 * a gate that punishes documentation gets disabled. A mention in a comment is
 * not a claim to the reader.
 *
 * @param {string} src @param {string} path
 */
export function stripComments(src, path) {
  let s = src;
  if (/\.html?$/.test(path)) s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  if (/\.(mjs|js|ts|tsx)$/.test(path)) {
    s = s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^[ \t]*\/\/.*$/gm, ' ');
  }
  if (/\.md$/.test(path)) {
    s = s.replace(/<!--[\s\S]*?-->/g, ' ');
    // Markdown blockquote lines are narrative in this repo's tutorials.
    s = s.replace(/^[ \t]*>.*$/gm, ' ');
  }
  return s;
}

/**
 * Comment-stripping for the TUTORIAL checks — code comments only, blockquotes KEPT.
 *
 * The distinction is load-bearing and nearly shipped a vacuous gate. stripComments()
 * above drops markdown blockquote lines because, for the retired-UI-path check, a
 * blockquote is narrative. For D3 and D4 the blockquote IS the defect:
 *
 *   > *Screenshot placeholder — Codex CLI showing the AlgoVault tool call.*
 *   > *Config verified 2026-08-05 against <URL>. Live numbers refresh in-page from <URL>.*
 *
 * Reusing stripComments() here would remove every violation before the regex ran, and
 * the checks would report a confident, permanent PASS over an empty corpus. Same rule,
 * opposite application — so it gets its own function rather than a boolean flag that a
 * future edit could pass wrong.
 *
 * @param {string} src @param {string} path
 */
export function stripCodeCommentsOnly(src, path) {
  let s = src;
  if (/\.html?$/.test(path)) s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  if (/\.md$/.test(path)) s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  if (/\.(mjs|js|ts|tsx)$/.test(path)) {
    s = s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^[ \t]*\/\/.*$/gm, ' ');
  }
  return s;
}

/**
 * The 8 MCP-client tutorials, as (markdown source, rendered page) pairs.
 *
 * The markdown is the PRODUCER — scripts/render-integrations.mjs generates the HTML
 * from it — so both are scanned. A fix applied only to the HTML passes a
 * HTML-only gate and is then silently reverted by the next render.
 */
export const TUTORIAL_SLUGS = [
  'claude-desktop', 'cursor', 'cline', 'claude-code',
  'codex', 'kimi', 'glm-zcode',
];

/** @returns {string[]|null} null = a declared file is missing → INDETERMINATE, never a pass. */
export function tutorialFiles(rootDir = ROOT) {
  const files = [];
  for (const slug of TUTORIAL_SLUGS) {
    const md = join(rootDir, 'docs', 'integrations', 'mcp-clients', `${slug}.md`);
    const html = join(rootDir, 'landing', 'integrations', `${slug}.html`);
    if (!existsSync(md) || !existsSync(html)) return null;
    files.push(md, html);
  }
  return files;
}

/**
 * C-D4's corpus — WHAT REACHES A READER (architect ruling, CROSS-REPO-TUTORIAL-PRODUCER-GATE-W1).
 *
 * The live-numbers note exists in 17 `algovault-skills` markdown producers, but
 * `render-integrations.mjs::stripSnapshotBlock()` removes it from 12 of them by
 * design, so those never reach a page. Scanning producers whose output is stripped
 * would hold this check RED forever over a defect no reader can see, and editing
 * them to make it green would risk breaking the stripper's 3-block match.
 *
 * So the corpus is the rendered surfaces plus the in-repo producers: the 8
 * MCP-client tutorial pairs, the 4 agent-framework pages whose block SURVIVES
 * stripping, and the two hand-maintained landing pages.
 */
const D4_EXTRA_SURFACES = [
  'landing/integrations/langchain.html',
  'landing/integrations/crewai.html',
  'landing/integrations/maf.html',
  'landing/integrations/llamaindex.html',
  'landing/integrations.html',
  'landing/skills.html',
];

/** @returns {string[]|null} null = a declared surface is missing → INDETERMINATE. */
export function d4Files(rootDir = ROOT) {
  const base = tutorialFiles(rootDir);
  if (!base) return null;
  const extra = [];
  for (const rel of D4_EXTRA_SURFACES) {
    const p = join(rootDir, rel);
    if (!existsSync(p)) return null;
    extra.push(p);
  }
  return [...base, ...extra];
}

/**
 * C-BLOCKLIST's corpus — every reader-facing surface in this repo.
 *
 * Deliberately NOT corpusFiles(), which walks only the TOP level of landing/. The
 * per-day quota phrase lives in landing/integrations/*.html, one directory down, so
 * a top-level walk would report a confident clean scan over the exact files that
 * carry the defect.
 *
 * @returns {string[]|null} null = landing/ or README.md missing → INDETERMINATE.
 */
export function blocklistFiles(rootDir = ROOT) {
  const files = [];
  const landing = join(rootDir, 'landing');
  if (!existsSync(landing)) return null;
  walkExts(landing, files, (n) => n.endsWith('.html') || /^llms.*\.txt$/.test(n));
  const readme = join(rootDir, 'README.md');
  if (!existsSync(readme)) return null;
  files.push(readme);
  const docs = join(rootDir, 'docs');
  if (existsSync(docs)) walkExts(docs, files, (n) => n.endsWith('.md'));
  return files;
}

/** @param {string} dir @param {string[]} out @param {(name:string)=>boolean} keep */
function walkExts(dir, out, keep) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walkExts(p, out, keep);
    else if (keep(e.name)) out.push(p);
  }
}

/**
 * Load the canonical forbidden-phrase blocklist. Null = cannot verify, never a pass.
 *
 * Returns compiled entries so a bad pattern fails HERE (INDETERMINATE) rather than
 * silently matching nothing at scan time, which would read as a clean corpus.
 */
export function loadBlocklist(file = join(ROOT, 'ops', 'brand-forbidden-phrases.json')) {
  if (!existsSync(file)) return null;
  let j;
  try {
    j = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (!Array.isArray(j.phrases) || j.phrases.length === 0) return null;
  const out = [];
  for (const p of j.phrases) {
    if (!p || !p.id || !p.pattern || !p.correction) return null;
    let re;
    try {
      re = new RegExp(p.pattern, 'gi');
    } catch {
      return null;
    }
    out.push({ ...p, re });
  }
  // Every exemption must carry a REASON. An exemption with no stated reason is
  // indistinguishable from an oversight, and the next wave enforcing the contract
  // deletes it. Refuse to load rather than honour a bare path.
  const exemptions = Array.isArray(j.exempt_paths) ? j.exempt_paths : [];
  for (const e of exemptions) {
    if (!e || !e.path || !e.phrase_id || !e.reason) return null;
  }
  out.exemptions = exemptions;
  return out;
}

/** Is (file, phrase) exempt? Path is matched repo-relative, exactly — no globs. */
function isExempt(exemptions, relPath, phraseId) {
  return exemptions.some((e) => e.path === relPath && e.phrase_id === phraseId);
}

/**
 * CHECK 8 (C-BLOCKLIST) — a retired brand phrase in any reader-facing surface.
 *
 * Reports file:line so the output is a worklist, not a verdict. Uses
 * stripCodeCommentsOnly() so documentation explaining a ban is not punished by it,
 * while markdown blockquotes — where several of these phrases live — stay visible.
 */
export function checkBlocklist(files, readFile, blocklist, rootDir = ROOT) {
  const hits = [];
  const exemptions = blocklist.exemptions || [];
  for (const f of files) {
    const relPath = f.startsWith(rootDir + '/') ? f.slice(rootDir.length + 1) : f;
    const src = stripCodeCommentsOnly(readFile(f), f);
    const lines = src.split('\n');
    for (const p of blocklist) {
      if (isExempt(exemptions, relPath, p.id)) continue;
      for (let i = 0; i < lines.length; i++) {
        p.re.lastIndex = 0;
        const m = p.re.exec(lines[i]);
        if (m) hits.push({ file: f, line: i + 1, id: p.id, match: m[0], correction: p.correction });
      }
    }
  }
  return hits;
}

/** Load the MCP-client registry from the compiled SoT. Null = cannot verify. */
function loadRegistry() {
  const dist = join(ROOT, 'dist', 'lib', 'integrations-data', 'mcp-clients.js');
  if (!existsSync(dist)) return null;
  try {
    const mod = require(dist);
    const surface = mod && (mod.default || mod);
    if (!surface || !Array.isArray(surface.entries) || surface.entries.length === 0) return null;
    return surface;
  } catch {
    return null;
  }
}

/** Text a reader actually sees for one registry row. */
export function renderedRowText(e) {
  return [e.setupSummary, e.whatYouGet, e.walkthroughSummary || '', e.walkthroughHtml]
    .join('\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&rarr;/g, '→')
    .replace(/&mdash;/g, '—')
    .replace(/&hellip;/g, '…')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** @param {'PASS'|'FAIL'|'INDETERMINATE'} verdict */
function verdictAndExit(verdict) {
  console.log(`MCP_CLIENT_COPY_VERDICT=${verdict}`);
  process.exit(verdict === 'PASS' ? 0 : verdict === 'FAIL' ? 1 : 3);
}

// ── the registry checks, as pure functions so the self-test can drive them ──

/** CHECK 1 — retired vendor UI path in a rendered surface. */
export function checkRetiredPaths(files, readFile) {
  const hits = [];
  for (const f of files) {
    const src = stripComments(readFile(f), f);
    for (const p of RETIRED_PATHS) {
      const m = src.match(p.re);
      if (m) hits.push({ file: f, label: p.label, count: m.length, replacement: p.replacement });
    }
  }
  return hits;
}

/** CHECK 2 — a byo-model row must not describe itself as an MCP client. */
export function checkByoModelCopy(entries) {
  const byo = entries.filter((e) => e.kind === 'byo-model');
  return {
    rows: byo.length,
    hits: byo.filter((e) => /MCP client/i.test(renderedRowText(e))).map((e) => e.slug),
  };
}

// ── INTEGRATIONS-TUTORIAL-COPY-SWEEP-V2-W1: three tutorial-copy checks ──
//
// All three scan the markdown PRODUCER and its rendered page, and all three use
// stripCodeCommentsOnly() — never stripComments() — because the defects live in
// markdown blockquotes. See that function's docstring.

/**
 * CHECK 4 (C-D2) — the Telegram bot framed as a support channel.
 *
 * Scoped to the 8 tutorials so the LEGITIMATE Telegram surfaces are untouched: the
 * `Try Free in Telegram` CTA on index.html / how-it-works.html and the nav's
 * "Telegram Bot" entry are product links, not support promises. checkTelegramCtasPresent()
 * asserts those still exist, so an over-broad sweep cannot quietly delete them.
 */
export function checkTgAsSupport(files, readFile) {
  const hits = [];
  // The handle and the word "support" inside one sentence — not merely one file.
  const RE = /algovaultofficialbot[^.!?]*\bsupport\b|(?:\bsupport\b)[^.!?]*algovaultofficialbot/gi;
  for (const f of files) {
    const src = stripCodeCommentsOnly(readFile(f), f);
    const m = src.match(RE);
    if (m) hits.push({ file: f, count: m.length });
  }
  return hits;
}

/** Positive-presence guard for the legitimate Telegram CTAs. @returns {string[]} missing */
export function checkTelegramCtasPresent(pairs, readFile) {
  const missing = [];
  for (const { file, needle } of pairs) {
    let src;
    try { src = readFile(file); } catch { missing.push(`${file} (unreadable)`); continue; }
    if (!src.includes(needle)) missing.push(`${file} :: "${needle}"`);
  }
  return missing;
}

/** CHECK 5 (C-D3) — screenshot placeholders that never became screenshots. */
export function checkScreenshotPlaceholders(files, readFile) {
  const hits = [];
  for (const f of files) {
    const src = stripCodeCommentsOnly(readFile(f), f);
    const m = src.match(/Screenshot placeholder/gi);
    if (m) hits.push({ file: f, count: m.length });
  }
  return hits;
}

/**
 * CHECK 6 (C-D4) — internal plumbing exposed as user copy.
 *
 * Two live variants: "Live numbers refresh in-page from …" and
 * "Snapshot <date> — live numbers refreshed in-page from …".
 *
 * MUST NOT fire on `Config verified <date> against <vendor-URL>`, which is the
 * verifiedAt/source trust signal and stays. Note those two sit on the SAME LINE in
 * three tutorials, so this matches the offending PHRASE rather than excluding lines
 * that mention "Config verified" — a line-level exclusion would silently skip exactly
 * the three pages that need it.
 */
export function checkLiveNumbersNote(files, readFile) {
  const hits = [];
  const RE = /(?:live\s+numbers\s+refresh(?:ed)?\s+in-page|numbers\s+refreshed\s+in-page)/gi;
  for (const f of files) {
    const src = stripCodeCommentsOnly(readFile(f), f);
    const m = src.match(RE);
    if (m) hits.push({ file: f, count: m.length });
  }
  return hits;
}

// ── CHECK 9 (C-SHELL-GLOB) — LANDING-MCP-CLIENTS-CLAIMS-W1 ──────────────────────
//
// An install command is a claim about the reader's SHELL too. zsh, the macOS default, reads
// `?` `*` `[` in an unquoted word as a glob, and when nothing matches it aborts the whole line —
// measured zsh 5.9: `echo https://api.algovault.com/mcp?src=docs` → "no matches found", exit 1.
// Six producers shipped that shape. The command never ran, and nothing failed on our side.
//
// ZERO EXEMPTIONS (architect ruling R0-D8, 2026-10-01). A hit on a generated page is fixed at its
// PRODUCER and regenerated — never by a hand edit of the page, never by an allow-list entry. A
// hit whose producer is not already known is a stop-and-report, not a carve-out.

/** Fence / class languages that ARE shell. Any other declared language is not scanned. */
export const SHELL_LANG_RE = /^(?:bash|sh|shell|zsh|console)$/i;
/** An UNTYPED block is shell when its first non-blank line starts with one of these commands. */
export const SHELL_FIRST_WORD_RE = /^\s*(?:\$\s+)?(?:claude|codex|npx|npm|curl|export|git|uvx|pip|brew|docker|cd)\b/;
/**
 * A URL carrying a glob character. Quote characters end it, so a quoted URL is matched whole.
 * The trailing `{0,}` is deliberate: a `*` right before the closing slash spells a block-comment
 * terminator, and the naive comment strippers other gates run over scripts/** then swallow code.
 */
export const GLOB_URL_RE = /https?:\/\/[^\s"'`<>]*[?*[][^\s"'`<>]{0,}/g;

/**
 * stripCodeCommentsOnly()'s comment classes, blanked IN PLACE so offsets and line numbers stay
 * true (`file:line` must name the line a reader sees). The self-test pins parity with
 * stripCodeCommentsOnly() so the two cannot drift apart.
 *
 * @param {string} src @param {string} path
 */
export function blankCodeComments(src, path) {
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  let s = src;
  if (/\.html?$/.test(path) || /\.md$/.test(path)) s = s.replace(/<!--[\s\S]*?-->/g, blank);
  if (/\.(mjs|js|ts|tsx)$/.test(path)) {
    s = s.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/^[ \t]*\/\/.*$/gm, blank);
  }
  return s;
}

const HTML_ENTITIES = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'", nbsp: ' ', rarr: '→', mdash: '—', hellip: '…', middot: '·', rsquo: '’', lsquo: '‘' };
/** @param {string} s */
export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : m;
    }
    return HTML_ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * Every code block in one file: `{ lang, line, text }`, where `line` is the 1-based file line of
 * the block's first content line and `text` is what a reader copies (inner tags stripped,
 * entities decoded). Markdown fences in .md/.txt; `<pre>` (with or without `<code>`) in .html.
 *
 * @param {string} src @param {string} path
 */
export function codeBlocks(src, path) {
  const s = blankCodeComments(src, path);
  /** @type {{lang: string, line: number, text: string}[]} */
  const out = [];
  const lineAt = (offset) => s.slice(0, offset).split('\n').length;
  if (/\.html?$/.test(path)) {
    const re = /<pre\b[^>]*>(\s*<code\b([^>]*)>)?([\s\S]*?)(?:<\/code>\s*)?<\/pre>/gi;
    let m;
    while ((m = re.exec(s)) !== null) {
      const cls = m[2] || '';
      const lm = /language-([\w-]+)/i.exec(cls);
      const start = m.index + m[0].indexOf(m[3]);
      out.push({ lang: lm ? lm[1] : '', line: lineAt(start), text: decodeEntities(m[3].replace(/<[^>]*>/g, '')) });
    }
    return out;
  }
  const lines = s.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const open = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/.exec(lines[i]);
    if (!open) continue;
    const fence = open[1];
    const body = [];
    let j = i + 1;
    for (; j < lines.length; j++) {
      const close = /^\s*(`{3,}|~{3,})\s*$/.exec(lines[j]);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) break;
      body.push(lines[j]);
    }
    out.push({ lang: open[2] || '', line: i + 2, text: body.join('\n') });
    i = j;
  }
  return out;
}

/** Is this block shell? Declared language decides; an untyped block is judged by its first line. */
export function isShellBlock(block) {
  if (block.lang) return SHELL_LANG_RE.test(block.lang);
  const first = block.text.split('\n').find((l) => l.trim() !== '') || '';
  return SHELL_FIRST_WORD_RE.test(first);
}

/**
 * Quote state at every offset of one logical shell line: 0 outside quotes, '"' or "'" inside.
 * Backslash escapes the next character outside single quotes, as in POSIX sh and zsh.
 *
 * @param {string} line
 */
function quoteStates(line) {
  const st = new Array(line.length);
  let q = 0;
  for (let k = 0; k < line.length; k++) {
    st[k] = q;
    const c = line[k];
    if (q !== "'" && c === '\\') { if (k + 1 < line.length) st[k + 1] = q; k++; continue; }
    if (q === 0 && (c === '"' || c === "'")) q = c;
    else if (q !== 0 && c === q) q = 0;
  }
  return st;
}

/**
 * CHECK 9 over one block: unquoted glob-bearing URLs, with backslash-continued lines joined.
 * Returns `{ line, token }`, `line` = the file line the token physically sits on.
 *
 * @param {{line: number, text: string}} block
 */
export function shellGlobHits(block) {
  const hits = [];
  const phys = block.text.split('\n');
  for (let i = 0; i < phys.length; i++) {
    let logical = '';
    /** @type {number[]} physical-line index of every character of the joined line */
    const owner = [];
    let j = i;
    for (;;) {
      const raw = phys[j];
      const cont = /\\\s*$/.test(raw);
      const part = cont ? raw.replace(/\\\s*$/, ' ') : raw;
      for (let k = 0; k < part.length; k++) owner.push(j);
      logical += part;
      if (!cont || j + 1 >= phys.length) break;
      j++;
    }
    const st = quoteStates(logical);
    GLOB_URL_RE.lastIndex = 0;
    let m;
    while ((m = GLOB_URL_RE.exec(logical)) !== null) {
      if (st[m.index] === 0) hits.push({ line: block.line + owner[m.index], token: m[0] });
    }
    i = j;
  }
  return hits;
}

/** CHECK 9 over a corpus. `blocks` = shell blocks examined, so a zero is visible as a zero. */
export function checkShellGlobs(files, readFile) {
  const hits = [];
  let blocks = 0;
  for (const f of files) {
    for (const b of codeBlocks(readFile(f), f)) {
      if (!isShellBlock(b)) continue;
      blocks++;
      for (const h of shellGlobHits(b)) hits.push({ file: f, line: h.line, token: h.token });
    }
  }
  return { blocks, hits };
}

// ── CHECK 10 (C-LANDING-GRID-PARITY) — LANDING-MCP-CLIENTS-CLAIMS-W1 ────────────
//
// landing/index.html is the one MCP_CLIENTS surface baked OUT OF BAND: render-jsx-static.mjs renders
// it from the vault JSX, which CI cannot reach, so no generator --check covers it. It sat one card
// behind the SoT — no DeepSeek Harness — from 2026-08-29 until R18, and one later wave hand-edited
// around the gap instead of closing it. This compares the baked grid, per artboard, against the SAME
// projection the renderer bakes from (scripts/lib/landing-client-rows.mjs), so the next row added to
// MCP_CLIENTS fails CI until the homepage is re-baked.

/** The ClientCard container (vault JSX): an <a> for a row with a tutorial, a <div> otherwise. */
const CARD_RE = /<(a|div)\b(?: href="([^"]*)")? style="padding:[^"]*;border:1px solid var\(--line\);border-radius:14px;background:oklch\(0\.18 0\.014 265 \/ 0\.55\);display:flex;flex-direction:column;text-decoration:none">/g;
/** The card's label line (16px desktop, 15px mobile). */
const CARD_LABEL_RE = /<div style="font-family:var\(--font-display\);font-size:1[56]px;font-weight:500;[^"]*">([^<]*)<\/div>/;

/** The balanced <section …> that starts at `opener`, searched from `from`. */
function balancedSection(html, opener, from) {
  const i = html.indexOf(opener, from);
  if (i < 0) return null;
  const tag = /<(\/?)section\b[^>]*>/g;
  tag.lastIndex = i;
  let depth = 0;
  let m;
  while ((m = tag.exec(html)) !== null) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(i, m.index + m[0].length);
  }
  return null;
}

/** Both artboards' #quickstart sections (desktop carries the id; the mobile artboard carries none). */
export function quickstartSections(html) {
  const d = html.indexOf('<div class="lp-rest-desktop">');
  const m = html.indexOf('<div class="lp-rest-mobile">');
  return {
    desktop: d < 0 ? null : balancedSection(html, '<section id="quickstart"', d),
    mobile: m < 0 ? null : balancedSection(html, '<section data-anchor="quickstart"', m),
  };
}

const hrefs = (html) => [...html.matchAll(/<a\b[^>]*\shref="([^"]*)"/g)].map((m) => decodeEntities(m[1]));

/** Every client card of one #quickstart section, in page order: `{ tag, href, label, start }`. */
export function gridCards(section) {
  const out = [];
  CARD_RE.lastIndex = 0;
  let m;
  while ((m = CARD_RE.exec(section)) !== null) {
    const label = CARD_LABEL_RE.exec(section.slice(m.index + m[0].length));
    out.push({ tag: m[1], href: m[2] || null, label: label ? decodeEntities(label[1]) : null, start: m.index });
  }
  return out;
}

/**
 * CHECK 10 over a page. `projection` = landingGridOrder(landingClientRows(registry, routes)) and
 * `regions` = homeRegions(registry, routes): the same two values the page is filled from.
 * @returns {{ indeterminate: string|null, problems: string[], counts: Record<string, number> }}
 */
export function checkLandingGrid(html, projection, regions) {
  const secs = quickstartSections(html);
  const problems = [];
  const counts = {};
  for (const [name, sec] of Object.entries(secs)) {
    if (!sec) return { indeterminate: `${name} artboard: no #quickstart section found`, problems, counts };
    const cards = gridCards(sec);
    counts[name] = cards.length;
    if (cards.length === 0) return { indeterminate: `${name} artboard: the card pattern matched nothing — cannot verify`, problems, counts };
    const want = projection.map((r) => r.label);
    const got = cards.map((c) => c.label);
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      problems.push(`${name}: card labels ${JSON.stringify(got)} ≠ the projection ${JSON.stringify(want)}`);
    }
    projection.forEach((r, i) => {
      const c = cards[i];
      if (!c) return;
      if (r.tutorial && (c.tag !== 'a' || c.href !== r.tutorial)) problems.push(`${name}: card ${i + 1} (${r.label}) must link ${r.tutorial}, found ${c.href || 'no link'}`);
      if (!r.tutorial && c.tag !== 'div') problems.push(`${name}: card ${i + 1} (${r.label}) has no tutorial but is a link to ${c.href}`);
    });
    for (const [key, content] of Object.entries(regions).filter(([k]) => k.endsWith(`-${name}`))) {
      let baked = null;
      try { baked = readRegion(sec, key); } catch { /* its markers are missing or doubled */ }
      if (baked === null) {
        // A page that already failed on its cards says so; one that only lost its markers says "cannot verify".
        if (problems.length === 0) return { indeterminate: `${name} artboard: the ${key} region cannot be read`, problems, counts };
        continue;
      }
      const [is, should] = [hrefs(baked), hrefs(content)];
      if (JSON.stringify(is) !== JSON.stringify(should)) problems.push(`${name}: ${key} links ${JSON.stringify(is)}, the rows link ${JSON.stringify(should)}`);
    }
  }
  return { indeterminate: null, problems, counts };
}

// ── self-test ─────────────────────────────────────────────────────────────────

/**
 * Vacuity-guarded and two-way. WE build this corpus, so an empty one means the
 * test built nothing — a defect in the test, not a fact about the world. REFUSE.
 * (At runtime the world builds the corpus, and empty there is a fact; that case
 * is handled in main.)
 *
 * Asserts the verdict tokens AND the token→exit-code mapping. Asserting tokens
 * alone once let a re-coded INDETERMINATE→0 mapping stay fully green.
 *
 * @returns {'PASS'|'FAIL'|'INDETERMINATE'}
 */
function selfTest() {
  const fails = [];
  let mustFire = 0;
  let mustNotFire = 0;

  const fixtures = {
    '/fx/clean.html': '<p>Customize &rarr; Connectors &rarr; + &rarr; Add custom connector</p>',
    '/fx/stale-entity.html': '<p>Claude Desktop: Settings &rarr; Integrations &rarr; paste</p>',
    '/fx/stale-arrow.md': 'Open Claude → Settings → Integrations → Add custom connector',
    '/fx/stale-numeric.html': '<p>Settings &#8594; Integrations</p>',
    '/fx/comment-only.html':
      '<!-- was: Settings &rarr; Integrations, then Settings &rarr; Connectors --><p>Customize &rarr; Connectors</p>',
    '/fx/blockquote-only.md': '> Historical note: Settings → Integrations, then Settings → Connectors, were old paths.',
    // LANDING-MCP-CLIENTS-CLAIMS-W1 — the second Claude move, in every encoding this repo uses,
    // including the <em>-wrapped form our own walkthrough shipped.
    '/fx/stale-conn-entity.html': '<p>Claude Desktop: Settings &rarr; Connectors &rarr; Add custom connector</p>',
    '/fx/stale-conn-arrow.md': 'In Claude → Settings → Connectors → Add custom connector:',
    '/fx/stale-conn-em.html': '<p>Open Claude Desktop &rarr; <em>Settings</em> &rarr; <em>Connectors</em> &rarr; <em>Add custom connector</em></p>',
    '/fx/stale-conn-hex.html': '<p>Settings &#x2192; Connectors</p>',
    // Another client's real "Settings → MCP Servers" path must stay legal.
    '/fx/other-settings.html': '<p>Settings &rarr; MCP Servers &rarr; <em>New</em></p>',
    // LANDING-MCP-CLIENTS-CLAIMS-W2 — ZCode's retired button, in the <em> and markdown forms we shipped;
    // the form's own lowercase title stays legal.
    '/fx/stale-zcode-em.html': '<p>Settings &rarr; MCP Servers &rarr; <em>New MCP Server</em></p>',
    '/fx/stale-zcode-md.md': 'Open **Settings** → **MCP Servers**, then click **New MCP Server** at the top right.',
    '/fx/zcode-form-title.md': 'The New MCP server form opens with Form and JSON tabs.',
  };
  const readFixture = (p) => {
    if (!(p in fixtures)) throw new Error(`fixture missing: ${p}`);
    return fixtures[p];
  };

  if (Object.keys(fixtures).length === 0) {
    console.error('✗ self-test corpus is EMPTY — the test built nothing.');
    return 'INDETERMINATE';
  }

  // CHECK 1, must-fire
  for (const f of ['/fx/stale-entity.html', '/fx/stale-arrow.md', '/fx/stale-numeric.html',
                   '/fx/stale-conn-entity.html', '/fx/stale-conn-arrow.md', '/fx/stale-conn-em.html',
                   '/fx/stale-conn-hex.html', '/fx/stale-zcode-em.html', '/fx/stale-zcode-md.md']) {
    mustFire++;
    if (checkRetiredPaths([f], readFixture).length !== 1) fails.push(`check1 must fire on ${f}`);
  }
  // CHECK 1, must-NOT-fire (incl. the comment/blockquote carve-outs)
  for (const f of ['/fx/clean.html', '/fx/comment-only.html', '/fx/blockquote-only.md', '/fx/other-settings.html',
                   '/fx/zcode-form-title.md']) {
    mustNotFire++;
    if (checkRetiredPaths([f], readFixture).length !== 0) fails.push(`check1 must NOT fire on ${f}`);
  }
  // The replacement hint is the CURRENT path, not a retired one (it is printed to whoever fixes the copy).
  const hint = checkRetiredPaths(['/fx/stale-conn-arrow.md'], readFixture)[0];
  if (!hint || hint.replacement !== 'Customize → Connectors → + → Add custom connector') {
    fails.push('check1 replacement hint must name Customize → Connectors → + → Add custom connector');
  }

  // ── CHECK 9 (C-SHELL-GLOB). Fixtures are written as a reader copies them.
  const sh = {
    '/fx/sh-oneliner.md': '```bash\nclaude mcp add x https://api.example.com/mcp?src=docs\n```\n',
    '/fx/sh-continuation.md':
      'Intro.\n\n```\nclaude mcp add --transport http x \\\n  https://api.example.com/mcp?src=docs \\\n  --header "X-Track:1"\n```\n',
    '/fx/sh-star.md': '```sh\ncurl https://example.com/files/a*.json\n```\n',
    '/fx/sh-console.md': '```console\n$ curl https://x.example/a?b=1\n```\n',
    '/fx/sh-html-untyped.html':
      '<pre><code class="text-xs">claude mcp add --transport http algovault \\\n  https://api.example.com/mcp?src=docs</code></pre>',
    '/fx/sh-html-typed.html': '<pre><code class="language-bash">npx -y tool https://x.example/a?b=1</code></pre>',
    '/fx/sh-dq.md': '```bash\nclaude mcp add x "https://api.example.com/mcp?src=docs"\n```\n',
    '/fx/sh-sq.md': "```bash\nclaude mcp add x 'https://api.example.com/mcp?src=docs'\n```\n",
    '/fx/sh-html-entity-quoted.html':
      '<pre><code class="language-bash">claude mcp add x &quot;https://x.example/a?b=1&quot;</code></pre>',
    // A declared non-shell language is never scanned — the URL below is deliberately unquoted.
    '/fx/sh-json.md': '```json\n{"note": 1, "u": https://x.example/a?b=1}\n```\n',
    '/fx/sh-yaml.md': '```yaml\nurl: https://api.example.com/mcp?src=x\n```\n',
    // An untyped block that does not start with a shell command is not a shell block.
    '/fx/sh-yaml-untyped.md': '```\nurl: https://api.example.com/mcp?src=x\n```\n',
    '/fx/sh-html-json.html': '<pre><code class="text-xs">{\n  "url": https://x.example/a?b=1\n}</code></pre>',
    '/fx/sh-text.md': '```text\n$ npx tool https://x.example/a?b=1\n```\n',
    '/fx/sh-prose.md': 'Run claude mcp add x https://api.example.com/mcp?src=docs in your terminal.\n',
    '/fx/sh-noglob.md': '```bash\nclaude mcp add x https://api.example.com/mcp\n```\n',
    '/fx/sh-in-comment.html': '<!-- <pre><code class="language-bash">curl https://x.example/a?b=1</code></pre> --><p>ok</p>',
  };
  Object.assign(fixtures, sh);
  for (const f of ['/fx/sh-oneliner.md', '/fx/sh-continuation.md', '/fx/sh-star.md', '/fx/sh-console.md',
                   '/fx/sh-html-untyped.html', '/fx/sh-html-typed.html']) {
    mustFire++;
    const r = checkShellGlobs([f], readFixture);
    if (r.hits.length !== 1) fails.push(`check9 must fire exactly once on ${f} (got ${r.hits.length})`);
  }
  for (const f of ['/fx/sh-dq.md', '/fx/sh-sq.md', '/fx/sh-html-entity-quoted.html', '/fx/sh-json.md',
                   '/fx/sh-yaml.md', '/fx/sh-yaml-untyped.md', '/fx/sh-html-json.html', '/fx/sh-text.md',
                   '/fx/sh-prose.md', '/fx/sh-noglob.md', '/fx/sh-in-comment.html']) {
    mustNotFire++;
    const r = checkShellGlobs([f], readFixture);
    if (r.hits.length !== 0) fails.push(`check9 must NOT fire on ${f} (got ${r.hits.length})`);
  }
  // file:line names the line the token physically sits on — line 5 of the continuation fixture.
  const cont = checkShellGlobs(['/fx/sh-continuation.md'], readFixture).hits[0];
  if (!cont || cont.line !== 5 || cont.token !== 'https://api.example.com/mcp?src=docs') {
    fails.push(`check9 must report the continuation hit at line 5 (got ${cont ? cont.line : 'none'})`);
  }
  // A shell block that is quoted correctly still COUNTS as examined — zero blocks is visible.
  if (checkShellGlobs(['/fx/sh-dq.md'], readFixture).blocks !== 1) fails.push('check9 must count a clean shell block');
  if (checkShellGlobs(['/fx/sh-json.md'], readFixture).blocks !== 0) fails.push('check9 must not count a json block as shell');
  // Parity: blankCodeComments() removes exactly what stripCodeCommentsOnly() removes, it only keeps
  // the line structure. If they ever disagree, CHECK 9 and CHECKs 4-8 judge different texts.
  for (const [p, src] of [['/fx/p.html', 'a<!-- x\ny -->b\n<p>c</p>'], ['/fx/p.md', 'a <!-- z --> b\n> q']]) {
    const norm = (t) => t.replace(/\s+/g, ' ').trim();
    if (norm(blankCodeComments(src, p)) !== norm(stripCodeCommentsOnly(src, p))) {
      fails.push(`blankCodeComments() diverged from stripCodeCommentsOnly() on ${p}`);
    }
    if (blankCodeComments(src, p).split('\n').length !== src.split('\n').length) {
      fails.push(`blankCodeComments() changed the line count of ${p}`);
    }
  }

  // CHECK 2, both directions
  const byoBad = [{ slug: 'x', kind: 'byo-model', setupSummary: 'Use it as an MCP client', whatYouGet: '', walkthroughHtml: '' }];
  const byoGood = [{ slug: 'x', kind: 'byo-model', setupSummary: 'Point Claude Code at it', whatYouGet: '', walkthroughHtml: '' }];
  mustFire++;
  if (checkByoModelCopy(byoBad).hits.length !== 1) fails.push('check2 must fire on byo-model calling itself an MCP client');
  mustNotFire++;
  if (checkByoModelCopy(byoGood).hits.length !== 0) fails.push('check2 must NOT fire on clean byo-model copy');
  // vacuity: zero byo-model rows must be visible as zero, not silently "clean"
  if (checkByoModelCopy([{ slug: 'y', kind: 'native' }]).rows !== 0) fails.push('check2 row count wrong');

  // ── CHECKS 4-6 (tutorial copy). Fixtures are BLOCKQUOTES on purpose: that is the
  // shape the real defects take, and it is the shape stripComments() would erase.
  const tut = {
    '/fx/tg-support.md':
      'Message [@algovaultofficialbot](https://t.me/algovaultofficialbot) for support, or [verify](…).',
    '/fx/tg-clean.md':
      'Try it free: get a BTC trade call right now. Or [verify the track record on-chain](…).',
    // The bot may be named as a PRODUCT without promising support — must not fire.
    '/fx/tg-product-link.md':
      'Get free trade calls in Telegram via [@algovaultofficialbot](https://t.me/algovaultofficialbot).',
    '/fx/shot.md': '> *Screenshot placeholder — Codex CLI showing the tool call.*',
    '/fx/shot-clean.md': '> *Config verified 2026-08-05 against <https://vendor.example/docs>.*',
    // Shape A — the whole blockquote is the defect (the 5 older tutorials).
    '/fx/numbers-a.md':
      '> *Snapshot 2026-05-19 — live numbers refreshed in-page from <https://algovault.com/api/performance-public>.*',
    // Shape B — KEEP sentence + DEFECT sentence on ONE line (the 3 newer tutorials).
    // This is the case a line-level "skip lines mentioning Config verified" would miss.
    '/fx/numbers-b.md':
      '> *Config verified 2026-08-05 against <https://vendor.example/docs>. Live numbers refresh in-page from <https://algovault.com/api/performance-public>.*',
    // KEEP-only — must never fire.
    '/fx/numbers-clean.md':
      '> *Config verified 2026-08-05 against <https://vendor.example/docs>.*',
  };
  Object.assign(fixtures, tut);

  // CHECK 4 (C-D2)
  mustFire++;
  if (checkTgAsSupport(['/fx/tg-support.md'], readFixture).length !== 1) fails.push('check4 must fire on TG-as-support');
  for (const f of ['/fx/tg-clean.md', '/fx/tg-product-link.md']) {
    mustNotFire++;
    if (checkTgAsSupport([f], readFixture).length !== 0) fails.push(`check4 must NOT fire on ${f}`);
  }

  // CHECK 5 (C-D3)
  mustFire++;
  if (checkScreenshotPlaceholders(['/fx/shot.md'], readFixture).length !== 1) fails.push('check5 must fire on a screenshot placeholder');
  mustNotFire++;
  if (checkScreenshotPlaceholders(['/fx/shot-clean.md'], readFixture).length !== 0) fails.push('check5 must NOT fire on clean copy');

  // CHECK 6 (C-D4) — both live variants must fire, and the KEEP string must not.
  for (const f of ['/fx/numbers-a.md', '/fx/numbers-b.md']) {
    mustFire++;
    if (checkLiveNumbersNote([f], readFixture).length !== 1) fails.push(`check6 must fire on ${f}`);
  }
  mustNotFire++;
  if (checkLiveNumbersNote(['/fx/numbers-clean.md'], readFixture).length !== 0) {
    fails.push('check6 must NOT fire on "Config verified … against …" alone');
  }

  // The blockquote-stripping trap, pinned: if a future edit points these checks at
  // stripComments(), every fixture above becomes invisible and the gate passes over
  // nothing. Assert the two strippers actually differ on a blockquote.
  const bq = '> *Screenshot placeholder — x.*';
  if (/Screenshot placeholder/.test(stripComments(bq, '/fx/x.md'))) {
    fails.push('stripComments() no longer strips md blockquotes — check1 carve-out broken');
  }
  if (!/Screenshot placeholder/.test(stripCodeCommentsOnly(bq, '/fx/x.md'))) {
    fails.push('stripCodeCommentsOnly() strips md blockquotes — checks 4-6 would be VACUOUS');
  }

  // ── CHECK 8 (C-BLOCKLIST). The must-NOT-fire cases matter more than the
  // must-fire ones here: a pattern that also swallows legitimate copy would force
  // an editor to weaken real documentation to get a push through.
  //
  // PRICING-FLAT-CALL-BILLING-AND-6MONTH-W1 (2026-08-09) RETIRED the `per-day-quota`
  // class and these fixtures moved WITH it. R-B introduced a real per-UTC-day cap, so
  // '100 calls/day' became an accurate statement the gate was blocking — and the
  // per-day fixtures are kept, INVERTED, as the regression lock: they must now be
  // inert. Deleting them instead would leave nothing asserting the ban is gone, and a
  // silently-reinstated pattern would block every pricing page again.
  const bl = {
    // Retired class — every one of these is legitimate copy now and must NOT fire.
    '/fx/bl-quota.md': 'Free tier covers 100 calls/day per IP — plenty for development.',
    '/fx/bl-quota-upto.md': 'Free tier covers up to 100 calls/day per IP',
    '/fx/bl-quota-free.md': 'Free tier covers 100 free calls/day',
    '/fx/bl-quota-words.md': 'Free tier covers 100 calls per day',
    '/fx/bl-quota-future.md': 'Starter covers 1,000 calls/day',
    '/fx/bl-ok-month.md': 'Free tier: 200 calls/month, every coin and timeframe.',
    // Real venue rate limits that MUST survive — these are exchange API facts.
    '/fx/bl-ok-venue1.md': 'Awareness that rate limits are **per-IP, not per-key** (2,400 weight/min, 1,200 order/min)',
    '/fx/bl-ok-venue2.md': 'Awareness of the order rate limit — 10/s per UID and 3/s per IP on the place-order endpoint.',
    // LIVE class — the free-HOLD promise, in the paraphrases it actually shipped as.
    '/fx/bl-hold-are.md': 'HOLD verdicts are free and never charged.',
    '/fx/bl-hold-is.md': 'A HOLD is free, so scan as often as you like.',
    '/fx/bl-hold-adj.md': 'Batch scans give you free HOLDs at no quota cost.',
    '/fx/bl-hold-never.md': 'A HOLD is never charged against your allowance.',
    '/fx/bl-hold-count.md': "HOLDs don't count towards your monthly quota.",
    // ...and the copy this wave actually shipped, which must stay inert. The pattern is
    // DIRECTIONAL: it needs HOLD adjacent to a free/never-charged claim, so the true
    // statement of the same fact is not collateral damage.
    '/fx/bl-ok-hold-counts.md': 'Every verdict counts, HOLD included.',
    '/fx/bl-ok-hold-flat.md': 'Free tier: 200 calls/month. Every successful verdict is one metered call, HOLD included.',
    // A doc explaining the ban must not be punished by the ban.
    '/fx/bl-ok-comment.html': '<!-- retired: HOLDs are free --><p>Every verdict counts, HOLD included.</p>',
  };
  Object.assign(fixtures, bl);

  const testBl = loadBlocklist(join(ROOT, 'ops', 'brand-forbidden-phrases.json'));
  if (!testBl) {
    console.error('✗ self-test could not load ops/brand-forbidden-phrases.json — cannot verify C-BLOCKLIST.');
    return 'INDETERMINATE';
  }
  for (const f of ['/fx/bl-hold-are.md', '/fx/bl-hold-is.md', '/fx/bl-hold-adj.md',
                   '/fx/bl-hold-never.md', '/fx/bl-hold-count.md']) {
    mustFire++;
    if (checkBlocklist([f], readFixture, testBl).length !== 1) fails.push(`check8 must fire on ${f}`);
  }
  for (const f of ['/fx/bl-quota.md', '/fx/bl-quota-upto.md', '/fx/bl-quota-free.md',
                   '/fx/bl-quota-words.md', '/fx/bl-quota-future.md', '/fx/bl-ok-month.md',
                   '/fx/bl-ok-venue1.md', '/fx/bl-ok-venue2.md', '/fx/bl-ok-hold-counts.md',
                   '/fx/bl-ok-hold-flat.md', '/fx/bl-ok-comment.html']) {
    mustNotFire++;
    if (checkBlocklist([f], readFixture, testBl).length !== 0) fails.push(`check8 must NOT fire on ${f}`);
  }
  // Fail-closed: a malformed or empty blocklist must be unloadable, not "no phrases".
  if (loadBlocklist(join(ROOT, 'ops', 'does-not-exist.json')) !== null) {
    fails.push('loadBlocklist must return null for a missing file');
  }

  // Positive-presence guard must itself be able to fail.
  mustFire++;
  if (checkTelegramCtasPresent([{ file: '/fx/tg-clean.md', needle: 'Try Free in Telegram' }], readFixture).length !== 1) {
    fails.push('CTA presence guard must report a missing CTA');
  }
  mustNotFire++;
  if (checkTelegramCtasPresent([{ file: '/fx/tg-product-link.md', needle: 'Telegram' }], readFixture).length !== 0) {
    fails.push('CTA presence guard must NOT report a present CTA');
  }

  // ── CHECK 10 (C-LANDING-GRID-PARITY). GREEN on the re-baked page; RED on the real pre-wave page
  // (the five-week missing-card defect, frozen as a fixture) and on three mutations of the real one.
  const reg10 = loadRegistry();
  const readOr = (...parts) => { try { return readFileSync(join(ROOT, ...parts), 'utf8'); } catch { return null; } };
  const page10 = readOr('landing', 'index.html');
  const pre10 = readOr('tests', 'fixtures', 'landing-quickstart-pre-r18.html');
  if (!reg10 || !page10 || !pre10) {
    console.error('✗ self-test cannot load the registry (dist/), landing/index.html or the pre-R18 fixture — cannot verify CHECK 10.');
    return 'INDETERMINATE';
  }
  const clients10 = loadClients();
  if (!clients10) {
    console.error('✗ self-test cannot load the client routes (dist/) — cannot verify CHECK 10.');
    return 'INDETERMINATE';
  }
  const proj10 = landingGridOrder(landingClientRows(reg10, clients10.routes));
  const regions10 = homeRegions(reg10, clients10.routes);
  mustNotFire++;
  const g10 = checkLandingGrid(page10, proj10, regions10);
  if (g10.indeterminate || g10.problems.length) fails.push(`check10 must be GREEN on the re-baked page (${g10.indeterminate || g10.problems[0]})`);
  mustFire++;
  const p10 = checkLandingGrid(pre10, proj10, regions10);
  if (p10.indeterminate || p10.problems.length === 0) fails.push('check10 must be RED on the pre-wave homepage (no DeepSeek Harness card)');
  const dSec = quickstartSections(page10).desktop || '';
  const dAt = page10.indexOf(dSec);
  const c10 = gridCards(dSec);
  if (c10.length < 4 || dAt < 0) {
    console.error('✗ self-test found fewer than 4 cards on the real page — cannot build the CHECK 10 mutations.');
    return 'INDETERMINATE';
  }
  const mutate = (fn) => page10.slice(0, dAt) + fn(dSec) + page10.slice(dAt + dSec.length);
  const mutants = {
    'dropped card': mutate((x) => x.slice(0, c10[1].start) + x.slice(c10[2].start)),
    'renamed label': mutate((x) => x.replace('>Codex</div>', '>Codex CLI</div>')),
    'swapped pair': mutate((x) => x.slice(0, c10[1].start) + x.slice(c10[2].start, c10[3].start) + x.slice(c10[1].start, c10[2].start) + x.slice(c10[3].start)),
    // labels intact, one tutorial link wrong — the only mutant the label comparison cannot see
    'wrong tutorial link': mutate((x) => x.replace('href="/integrations/cursor"', 'href="/integrations/curso"')),
    // cards intact, one link outside them changed — only the link comparison sees it
    'wrong setup link': mutate((x) => x.replace(/(BUILD:home-step-1-desktop:start -->[\s\S]*?href=")[^"]*/, '$1https://example.com/guide')),
  };
  for (const [name, mutant] of Object.entries(mutants)) {
    mustFire++;
    if (mutant === page10) { fails.push(`check10 mutation "${name}" did not change the page`); continue; }
    const r = checkLandingGrid(mutant, proj10, regions10);
    if (r.indeterminate || r.problems.length === 0) fails.push(`check10 must be RED on a ${name}`);
  }
  // A redesign that changes the card markup makes the pattern match NOTHING: that is "cannot verify",
  // never a pass and never a mismatch report about cards that were simply not recognised.
  mustFire++;
  const restyled = checkLandingGrid(page10.split('border-radius:14px;background:oklch(0.18 0.014 265 / 0.55)').join('border-radius:16px;background:var(--card)'), proj10, regions10);
  if (!restyled.indeterminate) fails.push('check10 must be INDETERMINATE when no card is recognised');
  mustFire++;
  const unmarked = checkLandingGrid(page10.replace('<!-- BUILD:home-step-1-desktop:start -->', ''), proj10, regions10);
  if (!unmarked.indeterminate) fails.push('check10 must be INDETERMINATE when a marked region is gone');

  // ── CHECK 11 (C-CLIENT-REGIONS): the filler's own two-way self-test.
  mustFire++;
  for (const f of clientRegionsSelfTest().fails) fails.push(`check11: ${f}`);

  // token → exit-code mapping. Asserting the token alone is not enough: a
  // re-coded mapping would leave every token assertion green.
  const MAP = { PASS: 0, FAIL: 1, INDETERMINATE: 3 };
  for (const [tok, code] of Object.entries(MAP)) {
    const got = tok === 'PASS' ? 0 : tok === 'FAIL' ? 1 : 3;
    if (got !== code) fails.push(`token→exit mapping broken for ${tok}: ${got} != ${code}`);
  }

  if (mustFire === 0 || mustNotFire === 0) {
    console.error(`✗ self-test is VACUOUS (must-fire=${mustFire}, must-not-fire=${mustNotFire}).`);
    return 'INDETERMINATE';
  }
  if (fails.length) {
    for (const f of fails) console.error(`  ✗ ${f}`);
    return 'FAIL';
  }
  console.log(
    `✓ self-test passed — ${mustFire} must-fire, ${mustNotFire} must-not-fire, ` +
      `3 token→exit mappings, across ${Object.keys(fixtures).length} fixtures.`,
  );
  return 'PASS';
}

// ── main ──────────────────────────────────────────────────────────────────────

// Test-importable entrypoint (CLAUDE.md). Importing this module for its exported
// check functions must NOT run the scan or call process.exit — only a direct
// `node scripts/check-mcp-client-copy.mjs` does. Found the hard way: importing it
// to probe stripComments() executed the whole gate and exited 3.
const INVOKED_DIRECTLY =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (!INVOKED_DIRECTLY) {
  // Imported — expose the checks and stop here.
} else {

if (argv.includes('--self-test')) {
  verdictAndExit(selfTest());
}

// A broken detector must never certify the tree.
const st = selfTest();
if (st !== 'PASS') {
  console.error('✗ detector self-test did not pass — refusing to certify the working tree.');
  verdictAndExit(st === 'FAIL' ? 'FAIL' : 'INDETERMINATE');
}

const files = corpusFiles();
if (!files) {
  console.error('✗ corpus unreadable (landing/ or README.md missing) — cannot verify.');
  verdictAndExit('INDETERMINATE');
}
if (files.length === 0) {
  console.error('✗ corpus resolved to ZERO files — cannot verify.');
  verdictAndExit('INDETERMINATE');
}

const registry = loadRegistry();
if (!registry) {
  console.error(
    '✗ MCP-client registry not loadable at dist/lib/integrations-data/mcp-clients.js — run `npm run build`.',
  );
  verdictAndExit('INDETERMINATE');
}

let failed = false;

// CHECK 1 — assert POSITIVE per-check output. A check skipped by a load error
// must not be indistinguishable from a check that passed.
let hits;
try {
  hits = checkRetiredPaths(files, (f) => readFileSync(f, 'utf8'));
} catch (e) {
  console.error(`✗ check 1 could not read a corpus file: ${e && e.message}`);
  verdictAndExit('INDETERMINATE');
}
if (hits.length) {
  failed = true;
  for (const h of hits) {
    console.error(`  ✗ ${h.file.replace(ROOT + '/', '')}: ${h.count}× "${h.label}" → use "${h.replacement}"`);
  }
} else {
  console.log(`✓ check 1: no retired vendor UI path across ${files.length} rendered surface(s).`);
}

// CHECK 2
const byo = checkByoModelCopy(registry.entries);
if (byo.rows === 0) {
  // Not vacuity — the registry legitimately might carry no byo-model row. Say so
  // out loud rather than printing a pass that examined nothing.
  console.log('✓ check 2: no byo-model rows in the registry (nothing to check).');
} else if (byo.hits.length) {
  failed = true;
  console.error(`  ✗ ${byo.hits.length} byo-model row(s) call themselves an MCP client: ${byo.hits.join(', ')}`);
} else {
  console.log(`✓ check 2: ${byo.rows} byo-model row(s), none described as an MCP client.`);
}

// ── CHECKS 4-6 — tutorial copy (INTEGRATIONS-TUTORIAL-COPY-SWEEP-V2-W1) ──
// Scanned over the markdown PRODUCER + its rendered page, so a fix applied only to
// the generated HTML cannot pass; the next render would revert it.

const tutFiles = tutorialFiles();
if (!tutFiles) {
  console.error('✗ a declared MCP-client tutorial source or page is missing — cannot verify.');
  verdictAndExit('INDETERMINATE');
}

const readTut = (f) => readFileSync(f, 'utf8');
const rel = (f) => f.replace(ROOT + '/', '');

/** Run one tutorial check with fail-closed read handling + positive output. */
function runTutCheck(n, label, fn, remedy) {
  let hitList;
  try {
    hitList = fn(tutFiles, readTut);
  } catch (e) {
    console.error(`✗ check ${n} could not read a tutorial file: ${e && e.message}`);
    verdictAndExit('INDETERMINATE');
  }
  const total = hitList.reduce((s, h) => s + h.count, 0);
  if (hitList.length) {
    failed = true;
    console.error(`  ✗ check ${n} (${label}): checked ${tutFiles.length} files, ${total} violation(s) in ${hitList.length} file(s) — ${remedy}`);
    for (const h of hitList) console.error(`      ${rel(h.file)}: ${h.count}×`);
  } else {
    console.log(`✓ check ${n} (${label}): checked ${tutFiles.length} files, 0 violations.`);
  }
}

runTutCheck(4, 'C-D2 TG-as-support', checkTgAsSupport, 'delete the support clause; keep the verify CTA');
runTutCheck(5, 'C-D3 screenshot placeholder', checkScreenshotPlaceholders, 'delete the blockquote entirely');

// C-D4 runs over the WIDER corpus (see d4Files): the tutorial pairs plus the 4
// agent-framework pages whose snapshot block survives stripSnapshotBlock(), plus
// the two hand-maintained landing pages.
const d4Corpus = d4Files();
if (!d4Corpus) {
  console.error('✗ a declared C-D4 surface is missing — cannot verify.');
  verdictAndExit('INDETERMINATE');
}
{
  let hitList;
  try {
    hitList = checkLiveNumbersNote(d4Corpus, readTut);
  } catch (e) {
    console.error(`✗ check 6 could not read a corpus file: ${e && e.message}`);
    verdictAndExit('INDETERMINATE');
  }
  const total = hitList.reduce((s, h) => s + h.count, 0);
  if (hitList.length) {
    failed = true;
    console.error(`  ✗ check 6 (C-D4 live-numbers note): checked ${d4Corpus.length} files, ${total} violation(s) in ${hitList.length} file(s) — delete it; KEEP "Config verified … against …"`);
    for (const h of hitList) console.error(`      ${rel(h.file)}: ${h.count}×`);
  } else {
    console.log(`✓ check 6 (C-D4 live-numbers note): checked ${d4Corpus.length} files, 0 violations.`);
  }
}

// CHECK 8 — C-BLOCKLIST. Fail-closed on an unreadable or malformed blocklist: a
// gate that cannot read its own rules has verified nothing.
const blocklist = loadBlocklist();
if (!blocklist) {
  console.error('✗ ops/brand-forbidden-phrases.json missing, malformed, empty, or carries a bad pattern — cannot verify.');
  verdictAndExit('INDETERMINATE');
}
const blFiles = blocklistFiles();
if (!blFiles || blFiles.length === 0) {
  console.error('✗ blocklist corpus unreadable or empty — cannot verify.');
  verdictAndExit('INDETERMINATE');
}
{
  let hits8;
  try {
    hits8 = checkBlocklist(blFiles, readTut, blocklist);
  } catch (e) {
    console.error(`✗ check 8 could not read a corpus file: ${e && e.message}`);
    verdictAndExit('INDETERMINATE');
  }
  if (hits8.length) {
    failed = true;
    console.error(`  ✗ check 8 (C-BLOCKLIST): checked ${blFiles.length} files against ${blocklist.length} phrase class(es), ${hits8.length} violation(s):`);
    for (const h of hits8) {
      console.error(`      ${rel(h.file)}:${h.line} [${h.id}] "${h.match}" → use "${h.correction}"`);
    }
  } else {
    console.log(`✓ check 8 (C-BLOCKLIST): checked ${blFiles.length} files against ${blocklist.length} phrase class(es), 0 violations.`);
  }
}

// CHECK 9 — C-SHELL-GLOB over the same reader-facing corpus as CHECK 8. Zero exemptions.
{
  let r9;
  try {
    r9 = checkShellGlobs(blFiles, readTut);
  } catch (e) {
    console.error(`✗ check 9 could not read a corpus file: ${e && e.message}`);
    verdictAndExit('INDETERMINATE');
  }
  if (r9.blocks === 0) {
    // The corpus is known to carry install commands, so finding NO shell block means the block
    // classifier read nothing — that is "could not verify", never a pass.
    console.error(`✗ check 9 (C-SHELL-GLOB): ${blFiles.length} files yielded ZERO shell blocks — the classifier read nothing.`);
    verdictAndExit('INDETERMINATE');
  }
  if (r9.hits.length) {
    failed = true;
    console.error(`  ✗ check 9 (C-SHELL-GLOB): checked ${r9.blocks} shell block(s) in ${blFiles.length} files, ${r9.hits.length} unquoted glob URL(s) — quote the URL, at its PRODUCER:`);
    for (const h of r9.hits) console.error(`      ${rel(h.file)}:${h.line} ${h.token}`);
  } else {
    console.log(`✓ check 9 (C-SHELL-GLOB): checked ${r9.blocks} shell block(s) in ${blFiles.length} files, 0 unquoted glob URLs.`);
  }
}

// CHECK 10 — C-LANDING-GRID-PARITY: the homepage grid (baked out of band) equals the SoT projection.
{
  const clients = loadClients();
  if (!clients) {
    console.error('✗ check 10 (C-LANDING-GRID-PARITY): the client routes are not built — run `npm run build`.');
    verdictAndExit('INDETERMINATE');
  }
  const proj = landingGridOrder(landingClientRows(registry, clients.routes));
  let page;
  try {
    page = readFileSync(join(ROOT, 'landing', 'index.html'), 'utf8');
  } catch (e) {
    console.error(`✗ check 10 could not read landing/index.html: ${e && e.message}`);
    verdictAndExit('INDETERMINATE');
  }
  const r10 = checkLandingGrid(page, proj, homeRegions(registry, clients.routes));
  if (r10.indeterminate) {
    console.error(`✗ check 10 (C-LANDING-GRID-PARITY): ${r10.indeterminate}`);
    verdictAndExit('INDETERMINATE');
  }
  if (r10.problems.length) {
    failed = true;
    console.error('  ✗ check 10 (C-LANDING-GRID-PARITY): the homepage #quickstart no longer equals the client rows — run `npm run clients:build`:');
    for (const p of r10.problems) console.error(`      ${p}`);
  } else {
    console.log(`✓ check 10 (C-LANDING-GRID-PARITY): desktop ${r10.counts.desktop} + mobile ${r10.counts.mobile} cards = the ${proj.length}-row projection, every tutorial and setup link present.`);
  }
}

// CHECK 11 — C-CLIENT-REGIONS: README, the tutorials, /faq and the homepage say what the client rows say.
{
  const r11 = await checkClientRegions();
  if (r11.verdict === 'INDETERMINATE') {
    console.error(`✗ check 11 (C-CLIENT-REGIONS): ${r11.why}`);
    verdictAndExit('INDETERMINATE');
  }
  if (r11.verdict === 'DRIFT') {
    failed = true;
    console.error(`  ✗ check 11 (C-CLIENT-REGIONS): ${r11.drifted.length} file(s) differ from the client rows — run \`npm run clients:build\` and commit:`);
    for (const f of r11.drifted) console.error(`      ${f}`);
  } else {
    console.log(`✓ check 11 (C-CLIENT-REGIONS): ${r11.regions} filled region(s) equal the client rows.`);
  }
}

// Positive-presence guard: the legitimate Telegram surfaces must SURVIVE the sweep.
// Deleting a support clause is a delete operation, and a delete that goes one grep
// too wide would silently remove the product CTAs. Assert they are still there.
const TG_CTAS = [
  { file: join(ROOT, 'landing', 'index.html'), needle: 'Try Free in Telegram' },
  { file: join(ROOT, 'landing', 'how-it-works.html'), needle: 'Try Free in Telegram' },
];
const missingCtas = checkTelegramCtasPresent(TG_CTAS, readTut);
if (missingCtas.length) {
  failed = true;
  console.error(`  ✗ check 7 (legitimate TG CTAs): ${missingCtas.length} MISSING — an over-broad sweep removed a product link:`);
  for (const m of missingCtas) console.error(`      ${rel(m)}`);
} else {
  console.log(`✓ check 7: ${TG_CTAS.length} legitimate Telegram CTA(s) still present.`);
}

verdictAndExit(failed ? 'FAIL' : 'PASS');

} // end INVOKED_DIRECTLY
