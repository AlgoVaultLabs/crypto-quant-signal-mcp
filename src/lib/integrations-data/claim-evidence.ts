/**
 * claim-evidence.ts — the pure half of the live-claim evidence contract (OPS-CLIENT-CLAIM-EVIDENCE-W1).
 *
 * Every load-bearing sentence an mcp-clients row RENDERS carries a `LiveClaimEvidence` entry naming
 * the live page that makes it true (see ./types.ts). This module holds what can be decided without a
 * network: the anchor rules, the shape of the document the host canary reads, and which
 * claim-bearing modules are covered. No I/O — scripts/emit-claim-evidence.mjs writes the document,
 * tests/unit/claim-evidence.test.ts binds the rules, ops/monitoring/client-claim-freshness.py
 * confirms the anchors live, daily.
 *
 * WHY THE HOST READS A GENERATED JSON, NOT THE TS: the host has no checkout and no TypeScript
 * toolchain, and v1 parsed the TS row literals with a regex — a parser that can only ever see what
 * its regex anticipated. The JSON is the SoT projected once, here, and diffed in CI (R5).
 *
 * WHY THE JSON LIVES HERE AND NOT UNDER ops/monitoring/: scripts/check-declaration-coverage.mjs
 * derives "declaration" from who reads a data file in ops/monitoring/, so a host-read JSON there
 * would demand a declaration-sync path it does not need. This directory is already the canary's
 * raw-HTTPS edge.
 */
import { routeStateProblems, tutorialRegions, withRouteState, type ReadmeOnlyClient } from './client-routes.js';
import type { ClientRow, EvidencedEntry, LiveClaimEvidence, RouteState, SurfaceModule } from './types.js';

export const CLAIM_EVIDENCE_SCHEMA_VERSION = 1 as const;
/** The one corpus covered today. The canary's CORPUS line names the same corpus and path. */
export const CLAIM_EVIDENCE_CORPUS = 'mcp-clients' as const;
/** Repo-relative path of the generated document the host canary fetches over raw HTTPS. */
export const CLAIM_EVIDENCE_JSON = 'src/lib/integrations-data/claim-evidence.json';
export const CLAIM_EVIDENCE_GENERATED_BY =
  'scripts/emit-claim-evidence.mjs from src/lib/integrations-data/mcp-clients.ts — never hand-edit; regenerate with `npm run claims:evidence`';

/**
 * R4. An anchor token must be DISTINCTIVE. The v1 canary's SOURCE arm counted the token `mcp` on a
 * 200 page — every MCP vendor page contains it, so it could not tell a true claim from a false one
 * (measured 2026-09-29: it scored all five paged rows `ok`, and two contradicted rows `ok`). A
 * generic word as an anchor is that proxy back under a new name, so these are barred outright,
 * compared case-insensitively.
 */
export const MIN_ANCHOR_TOKEN_LENGTH = 4;
export const EXPECT_STOPLIST: readonly string[] = Object.freeze([
  'mcp', 'MCP', 'server', 'servers', 'http', 'https', 'json',
  'config', 'client', 'clients', 'tool', 'tools', 'docs',
]);

/**
 * R7. Every src/lib/integrations-data module exporting a SurfaceModule is either covered by claim
 * evidence or declared here with a reason — a new claim-bearing module cannot appear silently.
 * ai-agents (4 rows) and exchange-kits (13 rows) render hand-typed provenance lines, yet carry NO
 * source/verifiedAt at all (measured 0 of 17), so v1's promised "one CORPUS line" extension was
 * false for them. Under this contract the extension is: declare evidence (the type forces it),
 * move the module from UNCOVERED to COVERED, and give it its own row floor on its CORPUS line.
 */
export const COVERED_CLAIM_MODULES: readonly string[] = Object.freeze([CLAIM_EVIDENCE_CORPUS]);
export const UNCOVERED_CLAIM_MODULES: Readonly<Record<string, string>> = Object.freeze({
  'ai-agents': 'not yet evidenced; owner OPS-CLIENT-CLAIM-CORPUS-EXTEND-W{NEXT}',
  'exchange-kits': 'not yet evidenced; owner OPS-CLIENT-CLAIM-CORPUS-EXTEND-W{NEXT}',
});

/**
 * R6. A tutorial line that hand-types the row's provenance ("Config verified 2026-08-05 against
 * <url>"). It is a second copy of `verifiedAt` + `source`, so it must agree with them.
 */
export const VERIFIED_TWIN_RE = /(Config )?[Vv]erified (\d{4}-\d{2}-\d{2}) against/;

const NPM_SCOPE_RE = /^@[a-z0-9][a-z0-9._-]*$/;

/** The one normaliser both sides of R2 use — and the one the canary applies to every page body. */
export function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** R3. */
export function isAbsoluteHttpsUrl(s: string): boolean {
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && u.hostname.length > 0;
  } catch {
    return false;
  }
}

/** R4 for one expect/reject token: why it cannot serve as an anchor, or null. */
export function anchorTokenProblem(token: string): string | null {
  const t = token.trim();
  if (t.length < MIN_ANCHOR_TOKEN_LENGTH) {
    return `"${token}" is shorter than ${MIN_ANCHOR_TOKEN_LENGTH} characters after trim`;
  }
  if (EXPECT_STOPLIST.some((w) => w.toLowerCase() === t.toLowerCase())) {
    return `"${token}" is on EXPECT_STOPLIST — a generic token proves nothing about the claim`;
  }
  if (token !== collapseWhitespace(token)) {
    return `"${token}" is not whitespace-collapsed, so it can never match the canary's collapsed page text`;
  }
  return null;
}

export interface EvidenceProblem {
  slug: string;
  rule: 'R1' | 'R2' | 'R3' | 'R4' | 'R8' | 'R9' | 'R14' | 'R15' | 'R16' | 'STATE';
  detail: string;
}

const bothStates = (now: RouteState): RouteState[] => [now, { ...now, state: now.state === 'ok' ? 'safe' : 'ok' }];

/**
 * The row as given, then the row in its other state. Evidence covers both: a row in `safe` keeps
 * having its routes read on the vendor's page, which is how anyone learns they are true again.
 */
function renders(e: EvidencedEntry): EvidencedEntry[] {
  if (!e.routes || !e.routeState) return [e];
  return [e, withRouteState(e, bothStates(e.routeState)[1])];
}

/**
 * R2's haystack: what a reader can see for one row in either state — its rendered text AND, since
 * the README "MCP clients" table is generated from `readme` (LANDING-MCP-CLIENTS-CLAIMS-W1), that
 * row's README cells. A claim may live in either; both are copy the row publishes.
 */
export function claimHaystack(e: EvidencedEntry, renderText: (e: EvidencedEntry) => string): string {
  return collapseWhitespace(
    renders(e).map((r) => renderText(r) + (r.readme ? `\n${r.readme.client}\n${r.readme.cell}` : '')).join('\n'));
}

const ROW_HTML_FIELDS = ['setupSummary', 'whatYouGet', 'walkthroughSummary', 'walkthroughHtml'] as const;
const OWN_HOST_RE = /(^|\.)algovault\.com$/i;

/**
 * R14. Every absolute off-site href in a row's rendered HTML, in either state. A link we send a
 * reader to is a claim that the page exists, so it has to be an evidence anchor the canary re-reads.
 * Relative links are on-site by construction; a protocol-relative one is not, so it is read as
 * https. A link that opens an app (`cursor://…`) leaves the site too.
 */
export function offSiteHrefs(e: EvidencedEntry): string[] {
  const out = new Set<string>();
  for (const html of renders(e).flatMap((r) => ROW_HTML_FIELDS.map((field) => r[field]))) {
    if (typeof html !== 'string') continue;
    for (const m of html.matchAll(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const href = (m[1] ?? m[2] ?? '').replace(/&amp;/g, '&').trim();
      let url: URL;
      try {
        url = new URL(href.startsWith('//') ? `https:${href}` : href);
      } catch {
        continue;
      }
      if (url.hostname && !OWN_HOST_RE.test(url.hostname)) out.add(href);
    }
  }
  return [...out];
}

/** The start of a link: a scheme, a host and some path. A bare host would take any page on it. */
const LINK_PREFIX_RE = /^[a-z][a-z0-9+.-]*:\/\/[^/\s]+\/[^\s]+$/i;

/**
 * R14 for an install link. It is ours to build, so no vendor page carries it whole. What the vendor
 * documents is how it starts: an evidence entry on the route's own source that expects that start.
 */
function isDocumentedInstallLink(e: EvidencedEntry, href: string): boolean {
  const sources = new Set((e.routes ?? []).filter((r) => r.kind === 'link').map((r) => r.source));
  return (e.evidence ?? []).some((a) =>
    sources.has(a.source) && (a.expect ?? []).some((t) => LINK_PREFIX_RE.test(t) && href.startsWith(t)));
}

/**
 * R1–R4, R14 and R16 over a set of rows: what the emitter refuses to publish. `renderText` is
 * injected because the ONE derivation of reader-visible row text is `renderedRowText()` in
 * scripts/check-mcp-client-copy.mjs — a second copy here would be a second thing that can
 * disagree with what the copy gate sees.
 *
 * With `readmeOnly` it judges the whole client list: the README-only clients by the same rules, and
 * the state record, which has to hold one usable line for every client of either kind.
 */
export function evidenceProblems(
  entries: readonly EvidencedEntry[],
  renderText: (e: EvidencedEntry) => string,
  nameExempt: Readonly<Record<string, string>> = VENDOR_NAME_EXEMPT,
  readmeOnly?: readonly ReadmeOnlyClient[],
): EvidenceProblem[] {
  const out: EvidenceProblem[] = [];
  for (const e of entries) {
    const evidence = (e as { evidence?: readonly LiveClaimEvidence[] }).evidence;
    if (!Array.isArray(evidence) || evidence.length === 0) {
      out.push({ slug: e.slug, rule: 'R1', detail: 'row carries no evidence entry' });
      continue;
    }
    const text = claimHaystack(e, renderText);
    evidence.forEach((a: LiveClaimEvidence, i: number) => {
      const at = `evidence[${i}]`;
      if (typeof a.claim !== 'string' || a.claim.trim() === '' || !text.includes(a.claim)) {
        out.push({ slug: e.slug, rule: 'R2', detail: `${at} claim "${a.claim}" is not a verbatim substring of the rendered row text or its README cells` });
      }
      if (!isAbsoluteHttpsUrl(a.source)) {
        out.push({ slug: e.slug, rule: 'R3', detail: `${at} source "${a.source}" is not an absolute https URL` });
      }
      if (!Array.isArray(a.expect) || a.expect.length === 0) {
        out.push({ slug: e.slug, rule: 'R4', detail: `${at} expect is empty — an anchor that expects nothing confirms anything` });
      }
      for (const t of [...(a.expect ?? []), ...(a.reject ?? [])]) {
        const p = anchorTokenProblem(t);
        if (p) out.push({ slug: e.slug, rule: 'R4', detail: `${at} ${p}` });
      }
      if (a.npmScopeAbsence !== undefined && !NPM_SCOPE_RE.test(a.npmScopeAbsence)) {
        out.push({ slug: e.slug, rule: 'R4', detail: `${at} npmScopeAbsence "${a.npmScopeAbsence}" is not an npm scope (@name)` });
      }
    });
    const sources = new Set(evidence.map((a: LiveClaimEvidence) => a.source));
    for (const href of offSiteHrefs(e)) {
      // The row's own `source` is R8's to judge, wherever it is printed: the footer or the safe line.
      if (e.source && sameUrl(href, e.source)) continue;
      if (!sources.has(href) && !isDocumentedInstallLink(e, href)) {
        out.push({ slug: e.slug, rule: 'R14', detail: `off-site link ${href} is not one of this row's evidence sources, nor an install link that starts as one documents, so nothing re-reads it` });
      }
    }
  }
  out.push(...vendorNameProblems(entries, nameExempt));
  if (readmeOnly) {
    const extra = readmeOnlyEntries(readmeOnly);
    out.push(...extra.problems, ...evidenceProblems(extra.entries, renderText, {}));
    const clients = [...entries, ...readmeOnly.map((r) => ({ slug: r.key, routes: r.routes }))];
    out.push(...routeStateProblems(clients).map((detail) => ({ slug: 'client-route-state.json', rule: 'STATE' as const, detail })));
  }
  return out;
}

/**
 * R8 exemptions: rows whose `source` cannot be one of their own evidence sources, each with the
 * measured reason. An exemption that has stopped being needed is itself a problem (stale), so this
 * list can only shrink honestly.
 */
export const SOURCE_EVIDENCE_EXEMPT: Readonly<Record<string, string>> = Object.freeze({
  'deepseek-harness':
    'github.com repo HTML is not reliably fetchable headless — 5 of 5 canary-shaped fetches from signal-1 answered 504 on 2026-10-02 (200 on 2026-10-01); the same README is confirmed daily through raw.githubusercontent.com/deepseek-ai/deepseek-harness/master/packages/mcp/mcp-client/README.md',
});

const sameUrl = (a: string, b: string): boolean => a.replace(/\/$/, '') === b.replace(/\/$/, '');

/**
 * R8. Every row's `source` — the link the DERIVED footer prints — equals, modulo a trailing `/`,
 * the source of at least one of its own evidence entries, so every footer link is a page the
 * canary confirms daily. Otherwise the row needs a reasoned SOURCE_EVIDENCE_EXEMPT entry.
 */
export function sourceEvidenceProblems(
  entries: readonly EvidencedEntry[],
  exempt: Readonly<Record<string, string>> = SOURCE_EVIDENCE_EXEMPT,
): EvidenceProblem[] {
  const out: EvidenceProblem[] = [];
  const slugs = new Set(entries.map((e) => e.slug));
  for (const e of entries) {
    const bound = (e.evidence ?? []).some((a) => sameUrl(a.source, e.source));
    const reason = exempt[e.slug];
    if (!bound && !(typeof reason === 'string' && reason.trim())) {
      out.push({ slug: e.slug, rule: 'R8', detail: `source ${e.source} is none of its evidence sources, and SOURCE_EVIDENCE_EXEMPT carries no reason for it` });
    }
    if (bound && reason !== undefined) {
      out.push({ slug: e.slug, rule: 'R8', detail: 'SOURCE_EVIDENCE_EXEMPT entry is stale: the source IS evidenced now — delete the exemption' });
    }
  }
  for (const slug of Object.keys(exempt)) {
    if (!slugs.has(slug)) out.push({ slug, rule: 'R8', detail: 'SOURCE_EVIDENCE_EXEMPT names a row that does not exist' });
  }
  return out;
}

/**
 * R16 exemptions: rows with no vendor product that could be renamed, each with the reason. Same
 * discipline as SOURCE_EVIDENCE_EXEMPT — a stale exemption is itself a problem.
 */
export const VENDOR_NAME_EXEMPT: Readonly<Record<string, string>> = Object.freeze({
  'plain-http': 'our own endpoint over plain HTTP: a transport, with no vendor product to be renamed',
});

/**
 * R16. Every row names its product as the vendor does: a `vendorName` whose page the canary reads
 * daily, or a reasoned VENDOR_NAME_EXEMPT entry. `displayName` must contain that text (ignoring
 * case), so the name we print and the name the canary checks cannot part ways.
 */
export function vendorNameProblems(
  entries: readonly EvidencedEntry[],
  exempt: Readonly<Record<string, string>> = VENDOR_NAME_EXEMPT,
): EvidenceProblem[] {
  const out: EvidenceProblem[] = [];
  const slugs = new Set(entries.map((e) => e.slug));
  for (const e of entries) {
    const reason = exempt[e.slug];
    const name = e.vendorName;
    if (!name) {
      if (!(typeof reason === 'string' && reason.trim())) {
        out.push({ slug: e.slug, rule: 'R16', detail: 'row carries no vendorName, and VENDOR_NAME_EXEMPT carries no reason for it' });
      }
      continue;
    }
    if (reason !== undefined) {
      out.push({ slug: e.slug, rule: 'R16', detail: 'VENDOR_NAME_EXEMPT entry is stale: the row carries a vendorName now — delete the exemption' });
    }
    if (!name.text || name.text !== collapseWhitespace(name.text)) {
      out.push({ slug: e.slug, rule: 'R16', detail: `vendorName text "${name.text}" is empty or not whitespace-collapsed, so it can never match a page heading` });
    }
    if (!e.displayName.toLowerCase().includes(name.text.toLowerCase())) {
      out.push({ slug: e.slug, rule: 'R16', detail: `displayName "${e.displayName}" does not contain the vendor's name "${name.text}"` });
    }
    if (!isAbsoluteHttpsUrl(name.source)) {
      out.push({ slug: e.slug, rule: 'R16', detail: `vendorName source "${name.source}" is not an absolute https URL` });
    }
  }
  for (const slug of Object.keys(exempt)) {
    if (!slugs.has(slug)) out.push({ slug, rule: 'R16', detail: 'VENDOR_NAME_EXEMPT names a row that does not exist' });
  }
  return out;
}

/**
 * R9. A row that publishes README cells carries at least one evidence claim that is a verbatim
 * substring of its `readme.cell`, in either state — the generated README table is bound to live evidence, not
 * just copied from the row.
 */
export function readmeEvidenceProblems(entries: readonly EvidencedEntry[]): EvidenceProblem[] {
  const out: EvidenceProblem[] = [];
  for (const e of entries) {
    if (!e.readme) continue;
    const cells = renders(e).map((r) => r.readme?.cell ?? '');
    if (!(e.evidence ?? []).some((a) => a.claim && cells.some((c) => c.includes(a.claim)))) {
      out.push({ slug: e.slug, rule: 'R9', detail: `readme.cell carries none of the row's evidence claims: ${e.readme.cell}` });
    }
  }
  return out;
}

/**
 * The README-only clients as rows, so every rule above reads them as it reads any other: their two
 * README cells are all they publish. A client may go without evidence only with a written reason.
 */
export function readmeOnlyEntries(rows: readonly ReadmeOnlyClient[]): { entries: EvidencedEntry[]; problems: EvidenceProblem[] } {
  const entries: EvidencedEntry[] = [];
  const problems: EvidenceProblem[] = [];
  for (const { key, client: _client, cell: _cell, routeState, evidence, evidenceExempt, ...row } of rows) {
    if (evidence?.length) {
      const { reason: _reason, ...facts } = row;
      entries.push(withRouteState({ ...facts, slug: key, whatYouGet: '', hasDedicatedPage: false, evidence } as ClientRow, routeState));
      if (evidenceExempt !== undefined) problems.push({ slug: key, rule: 'R1', detail: 'evidenceExempt is stale: the row carries evidence now — delete it' });
    } else if (!evidenceExempt?.trim()) {
      problems.push({ slug: key, rule: 'R1', detail: 'README-only row carries no evidence entry and no evidenceExempt reason' });
    }
  }
  return { entries, problems };
}

/** R6 for one tutorial: every twin line carries the SoT row's verifiedAt AND its source URL. */
export function verifiedTwinProblems(
  slug: string,
  markdown: string,
  row: Pick<EvidencedEntry, 'verifiedAt' | 'source'> | undefined,
): string[] {
  const out: string[] = [];
  markdown.split('\n').forEach((line, i) => {
    const m = VERIFIED_TWIN_RE.exec(line);
    if (!m) return;
    const where = `docs/integrations/mcp-clients/${slug}.md:${i + 1}`;
    if (!row) {
      out.push(`${where}: a "verified … against" line with no mcp-clients row named ${slug}`);
      return;
    }
    if (m[2] !== row.verifiedAt) out.push(`${where}: says ${m[2]}, the SoT row says verifiedAt ${row.verifiedAt}`);
    if (!line.includes(row.source)) out.push(`${where}: does not cite the SoT row's source ${row.source}`);
  });
  return out;
}

/**
 * R15 exemptions, keyed `<slug>::<claim>`: an anchor whose claim belongs to copy the tutorial does
 * not carry, with the measured reason. Same discipline as SOURCE_EVIDENCE_EXEMPT — an exemption
 * that has stopped being needed is itself a problem, so this list can only shrink honestly.
 */
export const TUTORIAL_CLAIM_EXEMPT: Readonly<Record<string, string>> = Object.freeze({});

/** The key TUTORIAL_CLAIM_EXEMPT uses for one anchor. */
export const tutorialExemptKey = (slug: string, claim: string): string => `${slug}::${claim}`;

/**
 * R15. A row's dedicated tutorial (docs/integrations/mcp-clients/<slug>.md, rendered to
 * /integrations/<slug>) is a SECOND producer of the same claims. R2 binds the row and its README
 * cells only, so when the canary contradicted a claim, the row could be corrected with every gate
 * green while the tutorial kept publishing the false one (LANDING-MCP-CLIENTS-CLAIMS-W2: ZCode's
 * "New MCP Server" lived in both). Every evidence claim of a row that has a tutorial must
 * therefore be a verbatim substring of the tutorial's reader-visible text too, so changing an
 * anchor cannot land without the tutorial following it.
 *
 * The steps in a tutorial are generated from the row, so what they say in the state the file is NOT
 * in counts as well (`readerText` turns that markdown into what a reader sees).
 *
 * `tutorials` maps slug -> reader text (scripts/lib/tutorial-markdown.mjs `tutorialReaderText`),
 * built by the caller from EVERY tutorial file. The corpus is constructed there, so its vacuity
 * is judged here: a row declaring a dedicated page with no tutorial, and a tutorial with no row,
 * are both problems — never a silently smaller check.
 */
export function tutorialClaimProblems(
  entries: readonly EvidencedEntry[],
  tutorials: ReadonlyMap<string, string>,
  exempt: Readonly<Record<string, string>> = TUTORIAL_CLAIM_EXEMPT,
  readerText: (markdown: string) => string = (markdown) => markdown,
): EvidenceProblem[] {
  const out: EvidenceProblem[] = [];
  const known = new Set<string>();
  const slugs = new Set(entries.map((e) => e.slug));
  for (const e of entries) {
    for (const a of e.evidence ?? []) known.add(tutorialExemptKey(e.slug, a.claim));
    const raw = tutorials.get(e.slug);
    if (raw === undefined) {
      if (e.hasDedicatedPage) {
        out.push({ slug: e.slug, rule: 'R15', detail: 'row declares a dedicated page but no tutorial was read for it' });
      }
      continue;
    }
    const steps = e.routes && e.routeState
      ? bothStates(e.routeState).flatMap((state) => Object.values(tutorialRegions(e, state))).map(readerText)
      : [];
    const text = collapseWhitespace([raw, ...steps].join('\n'));
    (e.evidence ?? []).forEach((a, i) => {
      const key = tutorialExemptKey(e.slug, a.claim);
      const present = typeof a.claim === 'string' && a.claim.trim() !== '' && text.includes(a.claim);
      const reason = exempt[key];
      if (!present && !(typeof reason === 'string' && reason.trim())) {
        out.push({ slug: e.slug, rule: 'R15', detail: `evidence[${i}] claim "${a.claim}" is not in the tutorial's reader-visible text` });
      }
      if (present && reason !== undefined) {
        out.push({ slug: e.slug, rule: 'R15', detail: `TUTORIAL_CLAIM_EXEMPT entry "${key}" is stale: the tutorial carries the claim now — delete the exemption` });
      }
    });
  }
  for (const slug of tutorials.keys()) {
    if (!slugs.has(slug)) out.push({ slug, rule: 'R15', detail: 'a tutorial exists with no mcp-clients row of that slug' });
  }
  for (const key of Object.keys(exempt)) {
    if (!known.has(key)) out.push({ slug: key.split('::')[0], rule: 'R15', detail: `TUTORIAL_CLAIM_EXEMPT names no existing anchor: "${key}"` });
  }
  return out;
}

/** R7: `surfaceModules` = basenames of every module that exports a SurfaceModule. */
export function moduleCoverageProblems(surfaceModules: readonly string[]): string[] {
  const out: string[] = [];
  const covered = new Set(COVERED_CLAIM_MODULES);
  const uncovered = new Set(Object.keys(UNCOVERED_CLAIM_MODULES));
  const present = new Set(surfaceModules);
  for (const m of surfaceModules) {
    if (!covered.has(m) && !uncovered.has(m)) {
      out.push(`${m} exports a SurfaceModule but is neither covered by claim evidence nor declared in UNCOVERED_CLAIM_MODULES`);
    }
  }
  for (const m of [...covered, ...uncovered]) {
    if (!present.has(m)) out.push(`${m} is declared but exports no SurfaceModule — a stale declaration`);
    if (covered.has(m) && uncovered.has(m)) out.push(`${m} is declared both covered and uncovered`);
  }
  for (const [m, why] of Object.entries(UNCOVERED_CLAIM_MODULES)) {
    if (!why.trim()) out.push(`${m} is declared uncovered with an empty reason`);
  }
  return out;
}

export interface ClaimEvidenceAnchor {
  claim: string;
  source: string;
  expect: string[];
  reject?: string[];
  npmScopeAbsence?: string;
}

export interface ClaimEvidenceRow {
  slug: string;
  kind: string;
  verifiedAt: string;
  source: string;
  /** The object the canary judges as the row's `name` anchor. The document has no key called `name`. */
  vendorName?: { text: string; source: string };
  evidence: ClaimEvidenceAnchor[];
}

export interface ClaimEvidenceDoc {
  _generated_by: string;
  schema_version: typeof CLAIM_EVIDENCE_SCHEMA_VERSION;
  corpus: typeof CLAIM_EVIDENCE_CORPUS;
  rows: ClaimEvidenceRow[];
}

function anchorOf(a: LiveClaimEvidence): ClaimEvidenceAnchor {
  // Key order is fixed by construction, and an optional key is emitted only when it carries
  // something — the document is diffed byte-for-byte in CI, so its shape must not depend on how
  // a row happened to be written.
  const out: ClaimEvidenceAnchor = { claim: a.claim, source: a.source, expect: [...a.expect] };
  if (a.reject && a.reject.length > 0) out.reject = [...a.reject];
  if (a.npmScopeAbsence) out.npmScopeAbsence = a.npmScopeAbsence;
  return out;
}

/** The SoT projected ONCE into what the host canary reads: every row, then the README-only clients. */
export function buildClaimEvidenceDoc(
  surface: SurfaceModule<EvidencedEntry>, readmeOnly: readonly ReadmeOnlyClient[] = [],
): ClaimEvidenceDoc {
  return {
    _generated_by: CLAIM_EVIDENCE_GENERATED_BY,
    schema_version: CLAIM_EVIDENCE_SCHEMA_VERSION,
    corpus: CLAIM_EVIDENCE_CORPUS,
    rows: [...surface.entries, ...readmeOnlyEntries(readmeOnly).entries].map((e) => ({
      slug: e.slug,
      kind: e.kind,
      verifiedAt: e.verifiedAt,
      source: e.source,
      ...(e.vendorName ? { vendorName: { text: e.vendorName.text, source: e.vendorName.source } } : {}),
      evidence: e.evidence.map(anchorOf),
    })),
  };
}

export function serializeClaimEvidenceDoc(doc: ClaimEvidenceDoc): string {
  return `${JSON.stringify(doc, null, 2)}\n`;
}
