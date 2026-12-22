/**
 * README.md's "MCP clients" table — each row's step, the table order, and the README-only rows
 * (R14, LANDING-MCP-CLIENTS-CLAIMS-W1). Rendered by renderReadmeMcpClientsTable() into the
 * <!-- MCP_CLIENTS_README_TABLE:start/end --> region by scripts/build_readme_mcp_clients.mjs.
 *
 * WHY THIS IS NOT IN mcp-clients.ts: the two surfaces carry OPPOSITE rules for the same URL.
 * README URLs stay BARE by ruling — a `?src` tag outranks Referer in classifySource, so tagging the
 * README would launder registry traffic into our own channel — while
 * scripts/check-attribution-src-coverage.mjs requires every connect URL in mcp-clients.ts (the source
 * of the /docs and /integrations snippets) to carry one. So the README's steps live here, and
 * mcp-clients.ts attaches each row's by slug (`readmeCell: README_CELLS[slug]`): rules R2 and R9
 * still bind every cell to its row's evidence. The client's name comes from the row, and a row in
 * `safe` prints the safe line in place of its step (client-routes.ts).
 */
import { projectReadmeOnlyRow, type ReadmeOnlyClient } from './client-routes.js';
import type { ReadmeCell, ReadmeOnlyClientRow } from './types.js';

/** Row steps, keyed by MCP_CLIENTS slug. Markdown; URLs bare. No `cell` = the row's install link. */
export const README_CELLS: Readonly<Record<string, ReadmeCell>> = Object.freeze({
  'claude-desktop': {},
  'cursor': {
    cell: '`~/.cursor/mcp.json` → `mcpServers` block → `url: "https://api.algovault.com/mcp"`',
  },
  'cline': {
    cell: '`cline mcp add algovault https://api.algovault.com/mcp --transport http --yes`, or `cline_mcp_settings.json` → `"type": "streamableHttp"` + the URL',
  },
  'claude-code': {
    note: '(CLI)',
    cell: '`claude mcp add --transport http crypto-quant-signal https://api.algovault.com/mcp`',
  },
  'codex': {
    note: '(OpenAI CLI)',
    cell: '`~/.codex/config.toml` → `[mcp_servers.algovault]` table + `url = "https://api.algovault.com/mcp"` (or `codex mcp` CLI)',
  },
});

/**
 * The table's row order — the order it has always had. A key is a row slug (whose `readme` cells
 * render) or a key of README_ONLY_MCP_CLIENT_ROWS.
 */
export const README_MCP_CLIENT_ORDER: readonly string[] = Object.freeze([
  'claude-desktop', 'claude-code', 'cursor', 'cline', 'codex', 'windsurf', 'continue', 'any-other',
]);

/**
 * Clients the README lists that are not MCP_CLIENTS rows, each with the reason. They carry the same
 * fields as a row: routes, a name, a state, and evidence the nightly check reads on the vendor's
 * page. Only a row that names no vendor may go without evidence, and it says why.
 */
const ROWS: readonly ReadmeOnlyClientRow[] = [
  {
    // The key is the old name on purpose: it is the state record's and the evidence file's anchor.
    key: 'windsurf',
    displayName: 'Devin Desktop',
    formerNames: ['Windsurf'],
    kind: 'native',
    routes: [
      {
        kind: 'file',
        text: '~/.config/devin/mcp_config.json',
        source: 'https://docs.devin.ai/desktop/devin-local/customizations',
      },
    ],
    safeNote: '',
    readmeCell: {
      cell: '`~/.config/devin/mcp_config.json` → `mcpServers.algovault` → `"url": "https://api.algovault.com/mcp"`, `"transport": "http"`',
    },
    source: 'https://docs.devin.ai/desktop/devin-local/customizations',
    verifiedAt: '2026-12-22',
    reason: 'not an MCP_CLIENTS row: it has no tutorial page and no homepage card',
    vendorName: { text: 'Devin Desktop', source: 'https://docs.devin.ai/desktop/devin-desktop-faq' },
    evidence: [
      {
        claim: '~/.config/devin/mcp_config.json',
        source: 'https://docs.devin.ai/desktop/devin-local/customizations',
        expect: ['~/.config/devin/mcp_config.json'],
      },
      {
        // The page's JSON example is split into spans the check cannot join, so this reads its table.
        claim: 'mcpServers.algovault',
        source: 'https://docs.devin.ai/cli/extensibility/mcp/configuration',
        expect: ['mcpServers', '(Streamable HTTP, default for URL-based servers)', 'The URL of the MCP server endpoint'],
      },
    ],
  },
  {
    key: 'continue',
    displayName: 'Continue.dev',
    formerNames: [],
    kind: 'native',
    routes: [
      {
        kind: 'file',
        text: 'config.yaml',
        source: 'https://docs.continue.dev/customize/deep-dives/mcp',
      },
    ],
    safeNote: '',
    readmeCell: {
      cell: '`config.yaml` → `mcpServers: [{ name: algovault, type: streamable-http, url: "https://api.algovault.com/mcp" }]`',
    },
    source: 'https://docs.continue.dev/customize/deep-dives/mcp',
    verifiedAt: '2026-12-22',
    reason: 'not an MCP_CLIENTS row: it has no tutorial page and no homepage card',
    vendorName: { text: 'Continue', source: 'https://docs.continue.dev/customize/deep-dives/mcp' },
    evidence: [
      {
        claim: 'streamable-http',
        source: 'https://docs.continue.dev/customize/deep-dives/mcp',
        expect: ['config.yaml', 'mcpServers', 'streamable-http'],
      },
    ],
  },
  {
    key: 'any-other',
    displayName: 'Any other MCP client',
    formerNames: [],
    kind: 'native',
    routes: [
      {
        kind: 'file',
        text: 'Streamable HTTP transport',
        source: 'https://algovault.com/docs',
      },
    ],
    safeNote: '',
    readmeCell: {
      client: 'Any other MCP-spec-compliant client',
      cell: 'Configure the Streamable HTTP transport with URL `https://api.algovault.com/mcp`',
    },
    source: 'https://algovault.com/docs',
    verifiedAt: '2026-12-22',
    reason: 'a catch-all, not a client',
    evidenceExempt: 'it names no vendor and no vendor config, so there is no vendor page to check; the one fact it states is our own Streamable HTTP endpoint',
  },
];

export const README_ONLY_MCP_CLIENT_ROWS: readonly ReadmeOnlyClient[] = Object.freeze(ROWS.map((r) => projectReadmeOnlyRow(r)));
