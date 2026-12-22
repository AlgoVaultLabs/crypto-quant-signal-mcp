#!/usr/bin/env node
// @ts-check
/**
 * check-mcp-client-copy.mjs — the client-setup copy gate.
 *
 * LANDING-MCP-CLIENT-REGISTRY-W1 CH5, rebuilt by LANDING-CLIENT-SETUP-ROUTES-W1 CH3.
 *
 * THE BUG CLASS: a vendor renames a menu, a button or itself, and our copy keeps the old one.
 * Claude moved custom connectors twice and ZCode renamed a button; each time the pages told every
 * visitor to open something that was not there, and nothing failed. A list of retired menu paths
 * only ever caught the rename that had already happened. So a setup step is now a link, a command
 * or a config file typed on the client's row, and this gate refuses the copy that can go stale:
 * a menu step at all, a former name on its own, an install link with the wrong address or a key,
 * and a row nothing re-reads.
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
 *   1. FAIL — a menu step for someone else's app: an arrow chain, or a click word (C-MENU-STEP).
 *   2. FAIL — a byo-model row whose copy calls itself an MCP client.
 *   9. FAIL — an unquoted URL carrying a glob character on a shell command line (C-SHELL-GLOB).
 *  10. FAIL — landing/index.html's #quickstart client grid differs from MCP_CLIENTS, or one of its links
 *      differs from the rows' (C-LANDING-GRID-PARITY).
 *  11. FAIL — a region that `npm run clients:build` fills differs from the client rows (C-CLIENT-REGIONS).
 *  12. FAIL — a client's former name on its own; "New (formerly Old)" passes (C-OLD-NAME).
 *  13. FAIL — an install link that, decoded, carries another address, another page's tag or a key (C-INSTALL-LINK).
 *  14. FAIL — a row, README-only ones included, with no evidence and no written reason (C-NO-EVIDENCE).
 *      What 1, 12, 13 and 14 let through is in ops/client-copy-exemptions.json: exact path, rule, text, reason.
 *      An entry without a reason is INDETERMINATE; one that no longer matches anything is a FAIL.
 *   (3. retired by OPS-CLIENT-CLAIM-EVIDENCE-W1: its 180-day REPORT was a second freshness rule
 *       that already disagreed with the host canary's 150 days. Freshness is now ONE rule — the
 *       canary's live confirmation of each row's evidence, ops/monitoring/client-claim-freshness.py.)
 *
 * Usage:
 *   node scripts/check-mcp-client-copy.mjs --self-test   # offline; proves both directions
 *   node scripts/check-mcp-client-copy.mjs               # scan the working tree
 *   node scripts/check-mcp-client-copy.mjs --fix         # after a rename on a row: put today's name everywhere, then refill the pages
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

import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { createRequire } from 'node:module';
import { homeRegions, landingClientRows, landingGridOrder } from './lib/landing-client-rows.mjs';
import { linkValues } from './check-attribution-src-coverage.mjs';
import { checkClientRegions, loadClients, readRegion, selfTest as clientRegionsSelfTest } from './build_client_regions.mjs';

// The registry is a tsc-emitted CJS module. createRequire is the documented way
// to load one from an ESM script (a bare `require` is not defined here, and
// getting that wrong is invisible: the loader throws, the catch returns null,
// and the gate reports INDETERMINATE forever while looking like a config issue).
const require = createRequire(import.meta.url);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);

/**
 * Strip comments before grepping: a mention in a comment is not a claim to the reader, and a gate
 * that punishes documentation gets disabled. Markdown blockquotes STAY — a reader sees them, and for
 * the tutorial checks the blockquote IS the defect:
 *
 *   > *Screenshot placeholder — Codex CLI showing the AlgoVault tool call.*
 *
 * @param {string} src @param {string} path
 */
export function stripCodeCommentsOnly(src, path) {
  let s = src;
  if (/\.(?:html?|md)$/.test(path)) s = s.replace(/<!--[\s\S]*?-->/g, ' ');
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
 * It walks landing/ all the way down: the per-day quota phrase lives in
 * landing/integrations/*.html, so a top-level walk would report a confident clean
 * scan over the exact files that carry the defect.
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
// stripCodeCommentsOnly(), which keeps markdown blockquotes, because the defects live in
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
const CARD_RE = /<(a|div)\b(?: href="([^"]*)")? style="padding:[^"]*;border:1px solid var\(--line\);border-radius:14px;background:oklch\(0\.18 0\.014 265 \/ 0\.55\);display:flex;flex-direction:column;text-decoration:none"(?: data-client="[^"]*" data-route-state="[^"]*")?>/g;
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

// ── CHECKS 1, 12, 13, 14 — a client's setup cannot slide back (LANDING-CLIENT-SETUP-ROUTES-W1) ──
//
// A client's setup is a link, a command or a config file, typed once on the client's row. These four
// rules read what a visitor reads, on every page and in the rows' two states, and refuse the ways the
// old copy went stale: menu steps, a former product name on its own, a wrong install link, a row that
// nothing re-reads. `ops/client-copy-exemptions.json` holds what they let through, each with its reason.

// check-hold-billing-claims.mjs reads this file with regexes of its own: a slash-star inside a string, or an
// odd quote inside a regex, hides the lines after it. So quotes in the regexes below are \x22, \x27 and \x60.

/** The rows. A page renders their text, so an exemption on this path covers that text on every page. */
export const ROWS_FILE = 'src/lib/integrations-data/mcp-clients.ts';
export const README_ROWS_FILE = 'src/lib/integrations-data/readme-mcp-clients.ts';
const EXEMPTIONS_FILE = 'ops/client-copy-exemptions.json';
const RULES = ['menu-step', 'old-name', 'install-link', 'no-evidence'];

/** Where a client's name is typed besides the rows and the pages. `--fix` renames these too, or the next build would undo it. */
const NAME_SOURCES = [
  'src/lib/account-faq.ts', 'src/lib/channel-registry.ts', 'src/lib/client-setup.ts', 'src/lib/signup-flow.ts', 'src/lib/welcome-page.ts',
  'scripts/build_channel_pages.mjs',
];
/** Pages whose text has a source this repo does not hold. */
const OUTSIDE_SOURCES = [
  [/^landing\/(?:index|how-it-works)\.html$/, 'the vault\'s Design/**/*.jsx'],
  [/^landing\/integrations\/(?:crewai|langchain|llamaindex)\.html$/, 'algovault-skills docs/integrations/<name>.md'],
];

/**
 * What a reader gets from one file, one entry per paragraph, heading, table cell, list item or line of
 * code: the visible text, then the title, meta tags, image texts and structured data. Inline code keeps
 * its backticks, in HTML as in markdown.
 *
 * @param {string} src @param {string} path @returns {string[]}
 */
export function readerBlocks(src, path) {
  const text = stripCodeCommentsOnly(src, path);
  const out = [];
  const add = (s) => {
    for (const part of s.split('\n')) {
      const t = decodeEntities(part).replace(/\s+/g, ' ').trim();
      if (t) out.push(t);
    }
  };
  /** Tags out, code in backticks, one line per block. */
  const plain = (html) => html
    .replace(/<(?:br|hr)\b[^>]*>/gi, '\n')
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, c) => `\`${c.replace(/<[^>]*>/g, '').replace(/\x60/g, '')}\``)
    .replace(/<\/?(?:a|abbr|b|cite|em|i|kbd|mark|q|s|small|span|strong|sub|sup|u)\b[^>]*>/gi, '')
    .replace(/<\/?[a-z][^>]*>/gi, '\n');

  if (/\.html?$/.test(path)) {
    const body = text
      .replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (_, attrs, js) => {
        if (/ld\+json/i.test(attrs)) {
          const walk = (v) => {
            if (typeof v === 'string') add(plain(v));
            else if (v && typeof v === 'object') Object.values(v).forEach(walk);
          };
          try { walk(JSON.parse(js)); } catch { add(plain(js)); }
        }
        return ' ';
      })
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ');
    // A button's label is a control on our own page, not a step in someone's app.
    for (const m of body.matchAll(/<(?!button\b)[a-z][^>]*?\s(?:content|alt|title|aria-label|placeholder)="([^"]+)"/gi)) add(m[1]);
    add(plain(body.replace(/<pre\b[\s\S]*?<\/pre>/gi, (pre) => { add(plain(pre.replace(/<\/?code\b[^>]*>/gi, ''))); return '<hr>'; })
      .replace(/\s+/g, ' ')));
    return out;
  }

  const prose = text.replace(/^([ \t]*)(\x60{3}|~~~)[^\n]*\n([\s\S]*?)^\1\2[ \t]*$/gm, (_, _i, _f, code) => { add(code); return '\n'; });
  for (const block of prose
    .replace(/^[ \t]*>[ \t]?/gm, '')
    .replace(/\n(?=[ \t]*(?:[-*+] |\d+[.)] |#|\|))/g, '\n\n')
    .split(/\n[ \t]*\n/)) {
    for (const cell of /^[ \t]*\|/.test(block) ? block.split(/(?<!\\)\|/) : [block]) {
      const spans = [];
      add(plain(cell.replace(/\x60[^\x60\n]+\x60/g, (c) => `\u0000${spans.push(c) - 1}\u0000`)
        .replace(/!?\[([^\]]*)\]\([^)\s]*(?:\s"[^"]*")?\)/g, '$1')
        .replace(/\*{1,3}|(?<![A-Za-z0-9])_{1,3}(?=\S)|(?<=\S)_{1,3}(?![A-Za-z0-9])/g, '')
        .replace(/\n/g, ' '))
        .replace(/\u0000(\d+)\u0000/g, (_, i) => spans[Number(i)]));
    }
  }
  return out;
}

// ── menu steps ──

const ARROW_RE = /\s*(?:→|⟶|›|»|▸)\s*|\s+(?:>|-&gt;|->|=>)\s+/;
/** Words that name a place in someone's app. */
const PLACE = 'Settings|settings|Preferences|preferences|Customi[sz]e|[Cc]onnectors?|Integrations|[Ee]xtensions?|MCP [Ss]ervers?|Remote Servers|Plugins|[Ss]idebar|[Mm]enu|[Pp]anel|[Tt]ab|[Dd]ashboard|[Dd]ialog';
const PLACE_RE = new RegExp(`\\b(?:${PLACE})\\b|^\\+$|^\\+ (?:Add|New)\\b|\\bAdd (?:custom )?(?:connector|server)\\b`);
const CLICK_RE = /\b(?:(?:[Rr]ight-|[Dd]ouble-)?[Cc]lick(?:ing|s)?|[Tt]ap(?:ping|s)?|[Tt]oggl(?:e|ing))\b/;
/** "choose MCP servers", "pick Streamable HTTP", "choose Sign in when needed": a place, or a label in capitals. */
const PICK_RE = new RegExp(`\\b(?:[Cc]hoose|[Ss]elect|[Pp]ick|[Pp]ress|[Hh]it|[Ee]nable)\\b(?:[^.]{0,60}\\b(?:${PLACE}|button|toggle|icon|Streamable HTTP)\\b| (?:the |on )?["“'‘]?[A-Z][a-z]+\\b)`);
/** "open settings", "Open Cursor's agent panel", "switch to the JSON tab". */
const OPEN_RE = new RegExp(`\\b(?:[Oo]pen|[Ee]xpand|[Ss]witch to|[Gg]o to)\\b (?:[^\\s.]+ ){0,3}(?:${PLACE.replace('MCP [Ss]ervers?', 'MCP [Ss]ervers')})\\b`);
/** A label that only ever was one app's button, wherever it is named. Case-sensitive: "New MCP server" is a form title. */
const RETIRED_LABEL_RE = /\bNew MCP Server\b/;
/** Names people use for these apps that no row carries as its own. */
const ALSO_KNOWN = ['Claude', 'ChatGPT', 'VS Code', 'VSCode'];

const lastWords = (s) => s.split(/[.;:!?|(,]\s/).pop().trim().split(' ').slice(-4).join(' ');
const firstWords = (s) => s.split(/[.;:!?|),]/)[0].trim().split(' ').slice(0, 4).join(' ');

/**
 * The menu steps in one block, as the words that make them one. Two code spans joined by an arrow are
 * a file and its key, so they pass. A click word counts when it is about a client's app: the block names
 * one, names an MCP place, or `ofClient` says the page is a client's own.
 *
 * @param {string} block @param {{clients: string[], ofClient?: boolean}} about @returns {string[]}
 */
export function menuSteps(block, { clients, ofClient = false }) {
  const text = block.replace(/\x60[^\x60]*\x60/g, '``');
  const out = [];
  const parts = text.split(ARROW_RE);
  for (let i = 0; i + 1 < parts.length; i++) {
    const [left, right] = [lastWords(parts[i]), firstWords(parts[i + 1])];
    if (!left || !right || (left.endsWith('``') && right.startsWith('``'))) continue;
    if (PLACE_RE.test(left) || PLACE_RE.test(right)) out.push(`${left} → ${right}`);
  }
  const named = ofClient || /\b(?:MCP servers?|custom connectors?|Connectors|Remote Servers)\b/i.test(text)
    || [...clients, ...ALSO_KNOWN].some((c) => nameRe(c).test(text));
  if (named) {
    for (const sentence of text.split(/(?<=[.;!?])\s/)) {
      const m = sentence.match(CLICK_RE) ?? sentence.match(PICK_RE) ?? sentence.match(OPEN_RE);
      if (m) out.push(m[0]);
    }
  }
  if (RETIRED_LABEL_RE.test(text)) out.push('New MCP Server');
  return out;
}

// ── former names ──

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const nameRe = (name, flags = '') => new RegExp(`(?<![A-Za-z0-9_])${escapeRe(name)}(?![A-Za-z0-9_])`, flags);

/** Every client's name today, and the names it had. @param {Array<{displayName: string, formerNames?: readonly string[]}>} rows */
export function clientNames(rows) {
  const now = rows.map((r) => r.displayName);
  const was = rows.flatMap((r) => (r.formerNames ?? []).map((old) => ({ old, now: r.displayName }))).filter((n) => !now.includes(n.old));
  return { now, was };
}

/** The parts of a row that quote the vendor, where a former name belongs. */
const VENDOR_WORDS_RE = /\b(?:expect|reject|formerNames)\s*:\s*(?:\[[^\]]*\]|\{[^}]*\})/g;
/** A source file's lines, without its comments and vendor quotes. */
const typedLines = (src, path) => stripCodeCommentsOnly(src, path).replace(VENDOR_WORDS_RE, ' ').split('\n').map((l) => l.trim()).filter(Boolean);

/** The former names a block uses on their own. "New (formerly Old)" is the one form that may name both. */
export function loneOldNames(block, { now, was }) {
  let text = block;
  for (const n of was) text = text.replace(new RegExp(`${escapeRe(n.now)} \\(formerly ${escapeRe(n.old)}\\)`, 'g'), ' ');
  for (const name of now) text = text.replace(nameRe(name, 'g'), ' ');
  return was.filter((n) => nameRe(n.old).test(text)).map((n) => n.old);
}

/**
 * The same file with every lone former name replaced by today's. It leaves alone what a reader does not
 * see (comments, scripts, addresses, analytics props), the "formerly" label, the exempt sentences, and in
 * a source file the lines that quote the vendor.
 *
 * @param {string} src @param {string} path @param {ReturnType<typeof clientNames>} names @param {string[]} exemptTexts
 */
export function renameClients(src, path, names, exemptTexts = []) {
  const keep = [];
  const mark = (re) => { for (const m of src.matchAll(re)) keep.push([m.index, m.index + m[0].length]); };
  const gap = '(?:\\s|&nbsp;|<[^>]*>|[*_`])*';
  const loose = (s) => s.split(/\s+/).map((w) => escapeRe(w.replace(/\x60/g, '')).replace(/&/g, '&(?:amp;)?')).join(gap.replace(/\*$/, '+'));
  if (/\.html?$/.test(path) || /\.(?:md|txt)$/.test(path)) mark(/<!--[\s\S]*?-->/g);
  if (/\.html?$/.test(path)) {
    for (const m of src.matchAll(/<script\b([^>]*)>[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>/gi)) {
      if (!/ld\+json/i.test(m[1] ?? '')) keep.push([m.index, m.index + m[0].length]);
    }
    for (const tag of src.matchAll(/<[a-z][^>]*>/gi)) {
      let at = tag.index;
      for (const a of tag[0].matchAll(/\s(?:content|alt|title|aria-label|placeholder)="[^"]*"/gi)) {
        keep.push([at, tag.index + a.index]);
        at = tag.index + a.index + a[0].length;
      }
      keep.push([at, tag.index + tag[0].length]);
    }
  }
  if (/\.md$/.test(path)) mark(/\]\([^)\s]*/g);
  if (/\.(?:ts|mjs)$/.test(path)) {
    mark(/\/\*[\s\S]*?\*\//g);
    mark(/^[ \t]*\/\/.*$/gm);
    mark(VENDOR_WORDS_RE);
  }
  for (const n of names.was) mark(new RegExp(`${loose(n.now)}${gap}\\(formerly${gap}${loose(n.old)}${gap}\\)`, 'g'));
  for (const name of names.now) mark(nameRe(name, 'g'));
  for (const t of exemptTexts) mark(new RegExp(loose(t), 'g'));

  let out = src;
  const edits = names.was.flatMap((n) => [...src.matchAll(nameRe(n.old, 'g'))]
    .filter((m) => !keep.some(([a, b]) => m.index >= a && m.index < b))
    .map((m) => ({ at: m.index, n })));
  for (const { at, n } of edits.sort((a, b) => b.at - a.at)) out = out.slice(0, at) + n.now + out.slice(at + n.old.length);
  return { text: out, count: edits.length };
}

// ── install links ──

const WEB_SCHEMES = new Set(['http', 'https', 'mailto', 'tel', 'javascript', 'data']);
const LINK_KEY_RE = /\bav_[a-z]+_\w+|\bauthorization\b|\bbearer\b|\b(?:api|access)[_-]?(?:key|token)\b|\bpassword\b|\bsecret\b/i;

/**
 * Every install link in a file: one that opens an app, one that starts as a row's own link does, or
 * one to another site that carries our address.
 *
 * @param {string} src @param {string} path @param {string[]} starts the part of each row's link before its values
 */
export function installLinks(src, path, starts) {
  const text = decodeEntities(stripCodeCommentsOnly(src, path));
  const links = new Set();
  const consider = (url, target) => {
    const scheme = url.match(/^([a-z][a-z0-9+.-]*):/i)?.[1].toLowerCase();
    if (!scheme) return;
    if ((target && !WEB_SCHEMES.has(scheme)) || starts.some((s) => url.startsWith(s))
      || (/^https?$/.test(scheme) && linkValues(url).some((v) => v.includes('api.algovault.com/mcp')))) links.add(url);
  };
  for (const m of text.matchAll(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) consider((m[1] ?? m[2]).trim(), true);
  for (const m of text.matchAll(/\]\(([^)\s]+)/g)) consider(m[1], true);
  for (const m of text.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s\x22\x27\x60<>)\\]+/gi)) consider(m[0], false);
  return [...links];
}

/** What is wrong with one install link on a page whose own address is `want`. */
export function installLinkProblems(url, want) {
  const values = linkValues(url).join('\n');
  const addresses = [...new Set(values.match(/[a-z][a-z0-9+.-]*:\/\/[^\s\x22\x27\x60<>\\]+/gi) ?? [])];
  const out = [];
  if (!addresses.length) out.push('carries no server address');
  for (const a of addresses) if (a !== want) out.push(`installs ${a}, and this page's address is ${want}`);
  if (LINK_KEY_RE.test(url) || LINK_KEY_RE.test(values)) out.push('carries a key');
  return out;
}

/** The tag a page's address wears. */
const channelOf = (path) =>
  (path === 'landing/index.html' ? 'landing' : ['README.md', 'landing/faq.html', '/welcome'].includes(path) ? 'bare' : 'docs');

// ── rows nothing re-reads ──

/** The rows with no evidence for the nightly check to re-read, and no written reason. */
export function rowsWithoutEvidence(rows) {
  return rows.filter((r) => !(Array.isArray(r.evidence) && r.evidence.length > 0) && !r.evidenceExempt?.trim()).map((r) => r.slug ?? r.key);
}

// ── the four rules over a corpus ──

/**
 * @param {unknown} doc the parsed exemption file
 * @returns {{entries: Array<{path: string, rule: string, text: string, reason: string}>, problem?: string}}
 */
export function readExemptions(doc) {
  const entries = /** @type {any} */ (doc)?.exemptions;
  if (!Array.isArray(entries)) return { entries: [], problem: `${EXEMPTIONS_FILE} holds no "exemptions" list` };
  for (const [i, e] of entries.entries()) {
    for (const k of ['path', 'rule', 'text', 'reason']) {
      if (typeof e?.[k] !== 'string' || !e[k].trim()) return { entries: [], problem: `${EXEMPTIONS_FILE} entry ${i} (${e?.path ?? '?'}) has no ${k}` };
    }
    if (!RULES.includes(e.rule)) return { entries: [], problem: `${EXEMPTIONS_FILE} entry ${i} names no rule: ${e.rule}` };
    if (/[*?]/.test(e.path)) return { entries: [], problem: `${EXEMPTIONS_FILE} entry ${i} must name one exact path, not ${e.path}` };
  }
  return { entries };
}

/**
 * The four rules over `files` (`{path, src}`), with the rows they are judged by.
 *
 * @param {Array<{path: string, src: string, as?: string}>} files `as` = the extension to read it by, when the path does not say
 * @param {{rows: any[], address: (channel: string) => string, exemptions?: Array<{path: string, rule: string, text: string, reason: string}>}} by
 */
export function checkClientCopy(files, { rows, address, exemptions = [] }) {
  const names = clientNames(rows);
  const clients = [...new Set(rows.flatMap((r) => [r.displayName, ...(r.formerNames ?? [])]))];
  const guides = new Set(rows.filter((r) => r.slug && r.kind !== 'byo-model').flatMap((r) =>
    [`docs/integrations/mcp-clients/${r.slug}.md`, `landing/integrations/${r.slug}.html`]));
  const linkRoutes = rows.flatMap((r) => (r.routes ?? []).filter((x) => x.kind === 'link').map((route) => ({ row: r, route })));
  const hrefOf = (route, channel) => route.href({ address: address(channel), trackToken: 'chan-docs' });
  const starts = [...new Set(linkRoutes.map(({ route }) => hrefOf(route, 'bare').split('?')[0]))];

  const used = new Set();
  const hits = [];
  let links = 0;
  /** What `find` still reports in `text` once the exemptions for this path and rule are cut out of it. */
  const judge = (path, rule, text, find) => {
    let found = find(text);
    if (found.length) {
      const mine = exemptions.filter((x) => x.rule === rule && (x.path === path || x.path === ROWS_FILE || x.path === README_ROWS_FILE) && text.includes(x.text));
      for (const x of mine) {
        const cut = text.split(x.text).join(' ');
        const left = find(cut);
        if (left.length < found.length) { used.add(x); text = cut; found = left; }
      }
    }
    for (const what of found) hits.push({ path, rule, what, text });
  };

  for (const { path, src, as } of files) {
    const isRow = path === ROWS_FILE || path === README_ROWS_FILE;
    const readAs = as ? `page.${as}` : path;
    const typed = /\.(?:ts|mjs)$/.test(readAs);
    for (const block of typed ? typedLines(src, readAs) : readerBlocks(src, readAs)) {
      judge(path, 'old-name', block, (t) => loneOldNames(t, names));
      if (!typed) judge(path, 'menu-step', block, (t) => menuSteps(t, { clients, ofClient: isRow || guides.has(path) }));
    }
    if (typed || isRow) continue;
    for (const url of installLinks(src, readAs, starts)) {
      links++;
      judge(path, 'install-link', url, (t) => installLinkProblems(t, address(channelOf(path))));
    }
  }
  for (const { row, route } of linkRoutes) {
    for (const channel of ['docs', 'landing', 'bare']) {
      judge(row.slug ? ROWS_FILE : README_ROWS_FILE, 'install-link', hrefOf(route, channel), (t) => installLinkProblems(t, address(channel)));
    }
  }
  for (const id of rowsWithoutEvidence(rows)) judge(rows.some((r) => r.slug === id) ? ROWS_FILE : README_ROWS_FILE, 'no-evidence', id, (t) => (t.trim() ? [t] : []));
  return { hits, unused: exemptions.filter((x) => !used.has(x)), links };
}

/** The named files under `root`, or which one is not there: a page or a name source that is gone is "cannot verify". */
export function readPaths(root, paths) {
  const files = [];
  for (const path of paths) {
    try { files.push({ path, src: readFileSync(join(root, path), 'utf8') }); } catch (e) { return { files: [], problem: `${path} cannot be read (${e.code})` }; }
  }
  return { files };
}

/** What the four rules read: every page, the names typed in source, the rows in both states and /welcome. */
export function clientCopyFiles(clients, root = ROOT) {
  const paths = blocklistFiles(root);
  if (!paths) return { files: [], problem: 'landing/ or README.md is missing' };
  const partials = join(root, 'docs-src');
  if (existsSync(partials)) walkExts(partials, paths, (n) => /\.(?:html|md)$/.test(n));
  const { files, problem } = readPaths(root, [...paths.map((f) => f.slice(root.length + 1)), ...NAME_SOURCES]);
  if (problem) return { files, problem };

  const { withRouteState, tutorialRegions, projectReadmeOnlyRow } = clients.routes;
  const cells = (r) => `${r.client}\n\n${r.cell}`;
  for (const name of ['ok', 'safe']) {
    const inState = (id) => ({ ...clients.routes.routeStateOf(id), state: name });
    for (const row of clients.surface.entries) {
      const e = withRouteState(row, inState(row.slug));
      files.push({ path: ROWS_FILE, as: 'html', src: [e.setupSummary, e.whatYouGet, e.walkthroughSummary ?? '', e.walkthroughHtml].map((h) => `<div>${h}</div>`).join('\n') });
      files.push({ path: ROWS_FILE, as: 'md', src: [e.readme ? cells(e.readme) : '', ...Object.values(tutorialRegions(row, e.routeState))].join('\n\n') });
    }
    for (const row of clients.readme.README_ONLY_MCP_CLIENT_ROWS) {
      files.push({ path: README_ROWS_FILE, as: 'md', src: cells(projectReadmeOnlyRow(row, inState(row.key))) });
    }
  }

  const welcome = join(root, 'dist', 'lib', 'welcome-page.js');
  if (!existsSync(welcome)) return { files: [], problem: 'dist/lib/welcome-page.js is missing — run `npm run build`' };
  const { getWelcomePageHtml, claudeConnectLines } = require(welcome);
  const claude = clients.surface.entries.find((e) => e.slug === 'claude-desktop');
  files.push({ path: '/welcome', as: 'html', src: [
    getWelcomePageHtml(null, null, null, { newSignupEnabled: true }),
    getWelcomePageHtml('av_free_example', 'free', 'you@example.com', { newSignupEnabled: true }),
    ...['ok', 'safe'].flatMap((state) => claudeConnectLines(claude, { ...clients.routes.routeStateOf(claude.slug), state }).map((l) => `<p>${l}</p>`)),
  ].join('\n') });
  return { files };
}

/** Everything the four rules need, or why it cannot be had. */
function loadClientCopy() {
  const clients = loadClients();
  if (!clients) return { problem: 'the client rows are not compiled — run `npm run build`' };
  let doc;
  try { doc = JSON.parse(readFileSync(join(ROOT, EXEMPTIONS_FILE), 'utf8')); } catch (e) { return { problem: `${EXEMPTIONS_FILE} cannot be read: ${e.message}` }; }
  const { entries: exemptions, problem } = readExemptions(doc);
  if (problem) return { problem };
  const corpus = clientCopyFiles(clients);
  if (corpus.problem) return { problem: corpus.problem };
  const rows = [...clients.surface.entries, ...clients.readme.README_ONLY_MCP_CLIENT_ROWS];
  return { files: corpus.files, by: { rows, address: clients.routes.mcpAddress, exemptions } };
}

/** `--fix`: today's name in place of a lone former one, wherever this repo types it, then every page refilled. */
function fixNames() {
  const { files, by, problem } = loadClientCopy();
  if (problem) { console.error(`✗ cannot fix: ${problem}`); return 3; }
  const names = clientNames(by.rows);
  const pages = files.filter((f) => !f.as).map((f) => f.path);
  let sources = 0;
  const typed = readPaths(ROOT, [ROWS_FILE, README_ROWS_FILE, ...pages]);
  if (typed.problem) { console.error(`✗ cannot fix: ${typed.problem}`); return 3; }
  for (const { path, src } of typed.files) {
    const exempt = by.exemptions.filter((x) => x.rule === 'old-name' && [path, ROWS_FILE, README_ROWS_FILE].includes(x.path)).map((x) => x.text);
    const { text, count } = renameClients(src, path, names, exempt);
    if (!count) continue;
    writeFileSync(join(ROOT, path), text);
    sources++;
    console.log(`fixed ${count} in ${path}`);
    const outside = OUTSIDE_SOURCES.find(([re]) => re.test(path));
    if (outside) console.log(`  its text is also typed in ${outside[1]} — make the same change there`);
  }
  if (!sources) { console.log('no lone former name to fix.'); return 0; }
  return spawnSync('npm', ['run', '--silent', 'clients:build'], { cwd: ROOT, stdio: 'inherit' }).status ?? 3;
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

  const fixtures = {};
  const readFixture = (p) => {
    if (!(p in fixtures)) throw new Error(`fixture missing: ${p}`);
    return fixtures[p];
  };

  // ── CHECKS 1, 12, 13, 14. The planted rows are ours, so a real rename never touches this test.
  const address = (channel) => `https://api.algovault.com/mcp${channel === 'bare' ? '' : `?src=${channel}`}`;
  const appLink = (to) => `newco://mcp/install?name=algovault&config=${encodeURIComponent(Buffer.from(JSON.stringify({ url: to })).toString('base64'))}`;
  const webLink = (to) => `https://newco.example/connectors?modal=add&url=${encodeURIComponent(to)}`;
  const proof = [{ url: 'https://newco.example/docs' }];
  const rows = [
    { slug: 'newco', displayName: 'NewCo Build', formerNames: ['OldCo'], evidence: proof, routes: [{ kind: 'link', href: (v) => appLink(v.address) }] },
    { slug: 'webco', displayName: 'WebCo', evidence: proof, routes: [{ kind: 'link', href: (v) => webLink(v.address) }, { kind: 'command' }] },
    { key: 'other', displayName: 'Any other client', evidenceExempt: 'No single vendor page to read.' },
  ];
  const guide = 'docs/integrations/mcp-clients/newco.md';
  const D = 'landing/docs.html';
  /** [what it plants, rule, path, text, read as] */
  const RED = [
    ['an &rarr; chain', 'menu-step', D, '<p>Claude Desktop: Settings &rarr; Integrations &rarr; paste</p>'],
    ['a → chain', 'menu-step', 'README.md', 'In Claude → Customize → Connectors → + → Add custom connector:'],
    ['a numeric-entity chain', 'menu-step', D, '<p>Settings &#8594; Integrations</p>'],
    ['a hex-entity chain', 'menu-step', D, '<p>Settings &#x2192; Connectors</p>'],
    ['a chain through <em>', 'menu-step', D, '<p>Open WebCo &rarr; <em>Settings</em> &rarr; <em>Connectors</em></p>'],
    ['a " > " chain', 'menu-step', 'README.md', 'Open Settings > Connectors and paste the URL.'],
    ['a chain that ends in code', 'menu-step', 'README.md', '| WebCo | Settings → MCP Servers → `https://x.example` |'],
    ['a chain in a blockquote', 'menu-step', 'docs/a.md', '> Settings → Connectors → Add'],
    ['a chain in structured data', 'menu-step', D, '<script type="application/ld+json">{"a":[{"text":"WebCo: Settings → Connectors"}]}</script>'],
    ['a chain in a meta tag', 'menu-step', D, '<meta name="description" content="Settings &rarr; Connectors">'],
    ['a chain on a row', 'menu-step', ROWS_FILE, '<p>Panel &rarr; Remote Servers</p>', 'html'],
    ['a click word beside a client', 'menu-step', 'README.md', 'When Claude asks, click Connect and sign in.'],
    ['a click word in a client guide', 'menu-step', guide, 'Then click New.'],
    ['a pick by label', 'menu-step', guide, 'Open settings, choose MCP servers, add a server, pick Streamable HTTP.'],
    ['a pick of a named button', 'menu-step', ROWS_FILE, '<p>Choose Sign in later.</p>', 'html'],
    ['an opened panel', 'menu-step', D, '<p>Open WebCo&rsquo;s agent panel.</p>'],
    ['a retired button label', 'menu-step', D, '<p>Use <em>New MCP Server</em> at the top right.</p>'],
    ['a former name in text', 'old-name', D, '<p>Works in <b>OldCo</b>, WebCo and curl.</p>'],
    ['a former name in the keywords', 'old-name', 'landing/mcp.html', '<meta name="keywords" content="MCP, WebCo, OldCo">'],
    ['a former name in the title', 'old-name', D, '<title>AlgoVault &times; OldCo</title>'],
    ['a former name in structured data', 'old-name', D, '<script type="application/ld+json">{"name":"Can OldCo use it?"}</script>'],
    ['a former name in an image text', 'old-name', D, '<img src="a.png" alt="OldCo settings">'],
    ['a former name beside the label', 'old-name', 'README.md', '**NewCo Build** (formerly OldCo): restart OldCo.'],
    ['a former name typed in source', 'old-name', 'src/lib/account-faq.ts', "const a = 'Claude, OldCo or my agent';"],
    ['another page\'s tag', 'install-link', D, `<a href="${appLink(address('landing'))}">Add</a>`],
    ['a tag in the README', 'install-link', 'README.md', `[Add](${webLink(address('docs'))})`],
    ['no tag on /docs', 'install-link', D, `<a href="${webLink(address('bare')).replace(/&/g, '&amp;')}">Add</a>`],
    ['another server', 'install-link', D, `<a href="${appLink('https://evil.example/mcp')}">Add</a>`],
    ['an app link without //', 'install-link', D, `<a href="${appLink(address('bare')).replace('://', ':')}">Add</a>`],
    ['an app link without // in markdown', 'install-link', guide, `[Add](${appLink(address('bare')).replace('://', ':')})`],
    ['a link in plain text', 'install-link', 'landing/llms.txt', `Add it: ${webLink(address('bare'))}`],
    ['no server at all', 'install-link', D, '<a href="newco://mcp/install?name=algovault">Add</a>'],
    ['a key in the address', 'install-link', D, `<a href="${appLink(`${address('docs')}&k=av_live_x1`)}">Add</a>`],
    ['a key in a header', 'install-link', D, `<a href="newco://mcp/install?config=${Buffer.from(JSON.stringify({ url: address('docs'), headers: { Authorization: 'x' } })).toString('base64')}">Add</a>`],
  ];
  const GREEN = [
    ['a file and its key', 'docs/a.md', 'Claude Connectors live in `config.toml` → `mcp_servers`.'],
    ['an arrow that is not a menu', D, '<p>Three clients &rarr; one answer. BUY &rarr; HOLD.</p>'],
    ['a menu word far from the arrow', D, '<p>Your settings are safe with us, and here is what we do with them &rarr; nothing.</p>'],
    ['a button on our own page', D, '<p>Click Subscribe to Starter. Open the Usage tab.</p><button aria-label="Open menu"></button>'],
    ['a comment', D, '<!-- was: Settings &rarr; Integrations in OldCo --><p>Paste the URL.</p>'],
    ['a form title', guide, 'The New MCP server form takes JSON.'],
    ['opening a file', guide, 'The guide shows how to open the file.'],
    ['the label', 'README.md', '| **[NewCo Build](https://x.example)** (formerly OldCo) | `~/.oldco/mcp.json` |'],
    ['words a reader never sees', D, '<a class="x plausible-event-name=OldCo" href="/oldco">NewCo Build</a><script>track("OldCo")</script>'],
    ['the vendor\'s own words in source', 'src/lib/account-faq.ts', "// OldCo\nconst r = { formerNames: ['OldCo'], expect: ['OldCo is now NewCo Build'] };"],
    ['the /docs link', D, `<a href="${appLink(address('docs'))}">Add</a><a href="${webLink(address('docs')).replace(/&/g, '&amp;')}">Add</a>`],
    ['the homepage link', 'landing/index.html', `<a href="${appLink(address('landing'))}">Add</a>`],
    ['the README link', 'README.md', `[Add](${webLink(address('bare'))})`],
    ['an ordinary link', D, '<a href="https://webco.example/docs?utm_source=x">guide</a><a href="mailto:a@b.example">mail</a>'],
  ];
  const run = (path, src, as, more = {}) => checkClientCopy([{ path, src, as }], { rows, address, ...more });
  for (const [what, rule, path, src, as] of RED) {
    mustFire++;
    const got = run(path, src, as).hits;
    if (!got.some((h) => h.rule === rule)) fails.push(`${rule} must fire on ${what}`);
  }
  for (const [what, path, src] of GREEN) {
    mustNotFire++;
    const got = run(path, src).hits;
    if (got.length) fails.push(`no rule may fire on ${what}: ${got.map((h) => `${h.rule} "${h.what}"`).join(', ')}`);
  }
  // A row's own link is judged on every page it can be on, whether or not a page draws it today.
  mustFire++;
  const badRow = { ...rows[0], routes: [{ kind: 'link', href: () => appLink(address('docs')) }] };
  if (run(D, '', undefined, { rows: [badRow] }).hits.filter((h) => h.rule === 'install-link').length !== 2) {
    fails.push('install-link must fire on a row whose link ignores the page it is on');
  }
  for (const evidence of [undefined, []]) {
    mustFire++;
    const got = run(D, '', undefined, { rows: [...rows, { key: 'bare', displayName: 'Bare', evidence, evidenceExempt: ' ' }] }).hits;
    if (got.length !== 1 || got[0].rule !== 'no-evidence' || got[0].what !== 'bare') fails.push('no-evidence must fire on a row nothing re-reads');
  }

  // Exemptions: the exact words, on the exact path; a rows file covers every page; one that lets nothing through is reported.
  const allow = (path, text, rule = 'menu-step') => ({ path, rule, text, reason: 'x' });
  const twoSteps = '<p>In WebCo, choose Sign in later. Then click Save.</p>';
  for (const [what, x, src, hits, unused] of [
    ['the exact words', allow(D, 'choose Sign in later'), '<p>In WebCo, choose Sign in later.</p>', 0, 0],
    ['a row\'s words on a page', allow(ROWS_FILE, 'choose Sign in later'), '<p>In WebCo, choose Sign in later.</p>', 0, 0],
    ['only those words', allow(D, 'choose Sign in later'), twoSteps, 1, 0],
    ['another path', allow('landing/faq.html', 'choose Sign in later'), '<p>In WebCo, choose Sign in later.</p>', 1, 1],
    ['another rule', allow(D, 'choose Sign in later', 'old-name'), '<p>In WebCo, choose Sign in later.</p>', 1, 1],
    ['words that are gone', allow(D, 'choose Sign in later'), '<p>Paste the URL.</p>', 0, 1],
    ['words that need no exemption', allow(D, 'Paste the URL'), '<p>Paste the URL.</p>', 0, 1],
  ]) {
    hits ? mustFire++ : mustNotFire++;
    const got = run(D, src, undefined, { exemptions: [x] });
    if (got.hits.length !== hits || got.unused.length !== unused) {
      fails.push(`exemption for ${what}: expected ${hits} hit(s) and ${unused} unused, got ${got.hits.length} and ${got.unused.length}`);
    }
  }
  for (const [what, doc] of [
    ['no list', {}], ['no reason', { exemptions: [{ path: D, rule: 'menu-step', text: 'x' }] }],
    ['a blank reason', { exemptions: [{ path: D, rule: 'menu-step', text: 'x', reason: ' ' }] }],
    ['an unknown rule', { exemptions: [{ path: D, rule: 'menus', text: 'x', reason: 'x' }] }],
    ['a wildcard path', { exemptions: [{ path: 'landing/faq*.html', rule: 'menu-step', text: 'x', reason: 'x' }] }],
  ]) {
    mustFire++;
    if (!readExemptions(doc).problem) fails.push(`an exemption file with ${what} must be INDETERMINATE`);
  }
  mustNotFire++;
  if (readExemptions({ exemptions: [allow(D, 'x')] }).problem) fails.push('a complete exemption must load');

  // --fix: every lone former name a reader sees, nothing else, and a second run finds nothing.
  const names = clientNames(rows);
  for (const [path, before, after] of [
    [D, '<!-- OldCo --><p title="OldCo">OldCo&rsquo;s guide, <code>~/.oldco</code>, NewCo Build (formerly <b>OldCo</b>)</p><a class="ev=OldCo" href="/OldCo">OldCo</a><script>t("OldCo")</script>',
      '<!-- OldCo --><p title="NewCo Build">NewCo Build&rsquo;s guide, <code>~/.oldco</code>, NewCo Build (formerly <b>OldCo</b>)</p><a class="ev=OldCo" href="/OldCo">NewCo Build</a><script>t("OldCo")</script>'],
    ['README.md', '| **NewCo Build** (formerly OldCo) | OldCo [guide](https://x.example/OldCo) |', '| **NewCo Build** (formerly OldCo) | NewCo Build [guide](https://x.example/OldCo) |'],
    ['src/a.ts', "// OldCo\nconst r = { formerNames: ['OldCo'], expect: ['OldCo'], vendorName: { text: 'OldCo' }, text: 'OldCo, still uses OldCo files' };",
      "// OldCo\nconst r = { formerNames: ['OldCo'], expect: ['OldCo'], vendorName: { text: 'NewCo Build' }, text: 'NewCo Build, still uses OldCo files' };"],
  ]) {
    mustFire++;
    const once = renameClients(before, path, names, ['still uses OldCo files']);
    if (once.text !== after) fails.push(`--fix on ${path} wrote: ${once.text}`);
    if (renameClients(once.text, path, names, ['still uses OldCo files']).count !== 0) fails.push(`--fix on ${path} is not done after one run`);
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
  // shape the real defects take, and it is the shape a blockquote-dropping stripper would erase.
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

  // A stripper that also drops markdown blockquotes would leave checks 4-6 passing over nothing.
  const bq = '> *Screenshot placeholder — x.*';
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

  // A page or a name source that is gone: "cannot verify", with the path in the words, never a crash.
  mustFire++;
  try {
    const gone = readPaths(ROOT, [NAME_SOURCES[0], 'src/lib/not-here.ts']);
    if (gone.files.length || !gone.problem?.includes('src/lib/not-here.ts')) fails.push('a missing file must be INDETERMINATE and named');
  } catch (e) { fails.push(`a missing file crashes the gate: ${e.message}`); }
  const named = readPaths(ROOT, NAME_SOURCES);
  if (named.problem) {
    console.error(`✗ ${named.problem} — cannot verify the client names typed in source.`);
    return 'INDETERMINATE';
  }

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
// to probe one function executed the whole gate and exited 3.
const INVOKED_DIRECTLY =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (!INVOKED_DIRECTLY) {
  // Imported — expose the checks and stop here.
} else {

if (argv.includes('--self-test')) {
  verdictAndExit(selfTest());
}
if (argv.includes('--fix')) {
  if (fixNames() !== 0) verdictAndExit('INDETERMINATE');
  // The fix recompiled the rows; drop the copies this process already loaded.
  for (const file of Object.keys(require.cache)) if (file.startsWith(join(ROOT, 'dist'))) delete require.cache[file];
}

// A broken detector must never certify the tree.
const st = selfTest();
if (st !== 'PASS') {
  console.error('✗ detector self-test did not pass — refusing to certify the working tree.');
  verdictAndExit(st === 'FAIL' ? 'FAIL' : 'INDETERMINATE');
}

const registry = loadRegistry();
if (!registry) {
  console.error(
    '✗ MCP-client registry not loadable at dist/lib/integrations-data/mcp-clients.js — run `npm run build`.',
  );
  verdictAndExit('INDETERMINATE');
}

let failed = false;

// CHECKS 1, 12, 13, 14. Each prints a positive line of its own: a check that a load error skipped must
// not look like one that passed.
const copy = loadClientCopy();
if (copy.problem) {
  console.error(`✗ checks 1, 12, 13, 14: ${copy.problem}`);
  verdictAndExit('INDETERMINATE');
}
const found = checkClientCopy(copy.files, copy.by);
const RULE_REPORT = {
  'menu-step': [1, 'C-MENU-STEP', `no menu step for a client's app in ${copy.files.length} texts`, 'say it as a link, a command or a config file on the client\'s row, then `npm run clients:build`'],
  'old-name': [12, 'C-OLD-NAME', `no former client name on its own in ${copy.files.length} texts`, '`node scripts/check-mcp-client-copy.mjs --fix` puts today\'s name there'],
  'install-link': [13, 'C-INSTALL-LINK', `${found.links} install link(s) carry their page's address and no key, and so does every row's`, 'build it with installHref() in client-routes.ts'],
  'no-evidence': [14, 'C-NO-EVIDENCE', `all ${copy.by.rows.length} rows carry evidence or a written reason`, 'type the vendor page and words on the row'],
};
for (const [rule, [n, id, ok, remedy]] of Object.entries(RULE_REPORT)) {
  const mine = found.hits.filter((h) => h.rule === rule);
  if (!mine.length) { console.log(`✓ check ${n} (${id}): ${ok}.`); continue; }
  failed = true;
  console.error(`  ✗ check ${n} (${id}): ${mine.length} — ${remedy}:`);
  for (const h of mine) console.error(`      ${h.path}: "${h.what}" in "${h.text.slice(0, 140)}"`);
}
if (found.unused.length) {
  failed = true;
  console.error(`  ✗ ${EXEMPTIONS_FILE}: ${found.unused.length} entries let nothing through any more — delete them:`);
  for (const x of found.unused) console.error(`      ${x.path} (${x.rule}): "${x.text}"`);
} else {
  console.log(`✓ ${EXEMPTIONS_FILE}: all ${copy.by.exemptions.length} entries are in use.`);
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
