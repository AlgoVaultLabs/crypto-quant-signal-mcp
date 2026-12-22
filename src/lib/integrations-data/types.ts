/**
 * Single-SoT data layer for the 3 Integration surfaces.
 *
 * Consumed by:
 *   - src/lib/mcp-usage-docs.ts  (renders docs.html#integration H2 + 3 H3s)
 *   - scripts/render-integrations.mjs  (renders per-slug landing pages)
 *   - landing/integrations.html  (3-section index page; the card grids are
 *     GENERATED — scripts/build_landing.mjs fills each
 *     <!-- BUILD:INTEGRATIONS_INDEX_* --> block from renderIndexGrid(); do not
 *     hand-edit inside a BUILD block, `build_landing --check` will fail)
 *   - src/index.ts  (Express route allow-list reads slugs from hasDedicatedPage:true entries)
 *   - scripts/render-jsx-static.mjs  (landing/index.html quickstart client grid —
 *     renders EVERY entry, deliberately unfiltered by hasDedicatedPage; the projection lives in
 *     scripts/lib/landing-client-rows.mjs, which CHECK 10 of check-mcp-client-copy.mjs imports too)
 *   - scripts/build_readme_mcp_clients.mjs  (README.md "MCP clients" table — the
 *     <!-- MCP_CLIENTS_README_TABLE:start/end --> region, from each row's `readme` cells)
 *
 * Introduced via the Fix-at-Generator refactor of the integration surfaces.
 *
 * _(Comment corrected 2026-08-05 LANDING-MCP-CLIENT-REGISTRY-W1 — the prior text
 * called landing/integrations.html "static, manually curated". It has been
 * generator-filled since INTEGRATIONS-FULL-STACK-W1 C3, and that stale line is
 * what led a later spec to propose a second, parallel MCP-client registry.)_
 */

export type SurfaceType = 'mcp-client' | 'ai-agent' | 'exchange-kit';

/**
 * How a caller reaches AlgoVault. Orthogonal to `surfaceType`, which says which
 * page section an entry belongs to.
 *
 *   native     — an app that speaks MCP itself; you add a server to it.
 *   api-level  — no client to install; the model provider's own API dials the
 *                MCP server server-side (e.g. a `tools:[{type:"mcp"}]` block).
 *   byo-model  — not an MCP client at all: a model you point an existing MCP
 *                client at. Rendering one as a peer of a native client is a
 *                factual error, pinned by the `byo-model` assertions in
 *                tests/unit/integrations-data.test.ts.
 */
export type ClientKind = 'native' | 'api-level' | 'byo-model';

export interface IntegrationEntry {
  /**
   * URL slug (kebab-case). IMMUTABLE ANCHOR — it is simultaneously the
   * /integrations/<slug> path segment, the sitemap entry, the src/index.ts
   * allow-list token and the docs/integrations/**\/<slug>.md filename.
   * Renaming one silently 404s a live page; add a new slug instead.
   */
  slug: string;
  /** Human-readable name shown in the table row and walkthrough summary. */
  displayName: string;
  /** Which surface this entry belongs to. */
  surfaceType: SurfaceType;
  /**
   * HTML for the "Setup" table cell. Brief; may contain <code> and <em>.
   * No newlines (renders into a single <td>).
   */
  setupSummary: string;
  /**
   * HTML for the "What you get" table cell. Brief; may contain <code>.
   * No newlines.
   */
  whatYouGet: string;
  /**
   * Override for the <details><summary> text. Default is
   * "<displayName> &mdash; setup walkthrough". Plain HTTP/curl uses
   * "Plain HTTP / curl &mdash; advanced testing" instead.
   */
  walkthroughSummary?: string;
  /**
   * HTML body inside the <details> block's <div class="px-5 pb-5 pt-2 ...">
   * wrapper. May contain multiple <p> + <div class="code-block">...</div>
   * children. 5-25 lines typical.
   */
  walkthroughHtml: string;
  /**
   * Canonical full-tutorial URL. For hasDedicatedPage:true entries this is
   * the per-slug landing page (e.g. https://algovault.com/integrations/binance).
   * For hasDedicatedPage:false entries this is an empty string OR an upstream
   * doc URL — the renderer skips the "Full tutorial" CTA in the walkthrough.
   */
  fullTutorialUrl: string;
  /**
   * Whether scripts/render-integrations.mjs should generate a dedicated
   * landing/integrations/<slug>.html page. Plain HTTP/curl is false (it's
   * a transport, not a client — table-row + inline walkthrough only).
   */
  hasDedicatedPage: boolean;
  // ── Optional trailing fields (LANDING-MCP-CLIENT-REGISTRY-W1) ──
  // Deliberately OPTIONAL and TRAILING: ai-agents.ts and exchange-kits.ts share
  // this interface, so a required field here would force an edit to all three
  // data files plus every renderer that constructs an entry. Populated on the
  // mcp-clients surface today; the other two surfaces may adopt them later
  // without a cascade.
  /**
   * How this entry reaches AlgoVault. See ClientKind. Absent = treat as
   * 'native' (the historical default for every pre-existing entry).
   */
  kind?: ClientKind;
  /**
   * Vendor documentation URL a PERSON verified this row against — row-level
   * provenance, and the URL the tutorials' "verified … against" twin cites.
   * Required in practice for every mcp-clients row — a connect string with no
   * primary source does not ship. It is NOT what the canary checks: a row's
   * truths often live on different pages (docs, source, registry), so the
   * machine-checked evidence is per CLAIM, in `EvidencedEntry.evidence`.
   */
  source?: string;
  /**
   * ISO date a PERSON last verified this row end-to-end against `source`.
   * Freshness = max(verifiedAt, the canary's last evidence confirmation) — see
   * ops/monitoring/client-claim-freshness.py.
   */
  verifiedAt?: string;
  /**
   * GROWTH-AGENT-SIGNIN-OAUTH-W1 CH1 — the row's config snippet as a function of (key, track
   * token), HTML-ready. The docs walkthrough and `client-setup.ts` `setupSnippet()` both render
   * from it, so `/welcome`, the emails and the docs cannot show three different setups.
   */
  configSnippet?: (o: { apiKey: string; trackToken: string }) => string;
}

/**
 * A load-bearing sentence a row RENDERS, bound to the live page that makes it true.
 * External-truth sibling of plans.ts `ClaimEvidence` (internal truth, resolved at build time).
 * External truth can only be checked live, so ops/monitoring/client-claim-freshness.py probes
 * these daily through src/lib/integrations-data/claim-evidence.json.
 */
export interface LiveClaimEvidence {
  /** Verbatim substring of whitespace-collapsed renderedRowText(row). */
  readonly claim: string;
  /** Live URL that evidences `claim` — PER CLAIM, not per row. */
  readonly source: string;
  /** Every string must appear on `source` (whitespace-collapsed, case-sensitive). Distinctive tokens only. */
  readonly expect: readonly [string, ...string[]];
  /** Strings whose PRESENCE on `source` contradicts the claim — for "only …" / "no …" claims. */
  readonly reject?: readonly string[];
  /** The claim asserts the vendor ships NO first-party MCP client in this npm scope (the re-keyed vendor arm). */
  readonly npmScopeAbsence?: string;
}

/**
 * An mcp-clients row: provenance fields required, plus at least one piece of live evidence.
 * The tuple type makes a row with ZERO evidence unrepresentable; tests/unit/claim-evidence.test.ts
 * guards the emitted JSON the host canary actually reads.
 */
export interface EvidencedEntry extends IntegrationEntry {
  kind: ClientKind;
  source: string;
  verifiedAt: string;
  /**
   * The footer link label for `source`. The surface footer is DERIVED from rows — row order,
   * own host excluded, `{ label: sourceLabel, href: source }` — never hand-typed, so it cannot
   * drift from the URLs the rows (and the canary, via rule R8) actually stand on.
   */
  sourceLabel: string;
  /**
   * This row's cells in README.md's "MCP clients" table (markdown; README URLs stay bare —
   * no `?src`). Generated into the MCP_CLIENTS_README_TABLE region by
   * scripts/build_readme_mcp_clients.mjs; rule R9 binds the cell to the row's evidence.
   */
  readme?: { client: string; cell: string };
  /**
   * What the vendor calls this product, and a live page whose <title> or <h1> says so. The host
   * canary re-reads it daily, so a renamed product pages as renamed while its setup steps still
   * hold. Rule R16 requires it, or a reasoned exemption, and binds `displayName` to it.
   */
  vendorName?: { readonly text: string; readonly source: string };
  evidence: readonly [LiveClaimEvidence, ...LiveClaimEvidence[]];
}

/**
 * Per-surface metadata: anchor IDs, intro copy, footer "verified against"
 * link list, optional CTA paragraph.
 */
export interface SurfaceMeta {
  /** anchor id on docs.html#integration H3 (e.g. 'connect-mcp'). */
  anchorId: string;
  /** H3 heading text (e.g. 'Connect Your MCP Client'). */
  title: string;
  /** Tailwind margin-top class on the H3 ('mt-8' for first H3, 'mt-12' for subsequent). */
  marginTopClass: string;
  /** HTML for the intro paragraph that follows the H3. */
  introHtml: string;
  /** First column header for the table (e.g. 'Surface' / 'Framework' / 'Exchange'). */
  firstColumnHeader: string;
  /** Date the footer 'verified against' line cites (e.g. '2026-04-30'). */
  footerVerifiedDate: string;
  /** Footer preamble before the link list (e.g. 'Config formats verified ... against:'). */
  footerPreamble: string;
  /** Footer drift note after the link list (e.g. 'Config formats can drift ...'). */
  footerDriftNote: string;
  /** Footer link list. Rendered as ' &middot; '-separated <a> tags. */
  footerLinks: Array<{ label: string; href: string }>;
  /**
   * Optional CTA paragraph emitted AFTER the footer. Currently only the AI
   * Agent surface uses this. HTML body, no wrapping <p> (renderer adds wrapper).
   */
  ctaParagraphHtml?: string;
}

/**
 * A complete surface module — what each data file exports as its default.
 * Generic so a surface can require more of its rows (mcp-clients: `EvidencedEntry`) while
 * every renderer keeps accepting the plain shape — the default parameter IS today's shape.
 */
export interface SurfaceModule<E extends IntegrationEntry = IntegrationEntry> {
  meta: SurfaceMeta;
  entries: E[];
}
