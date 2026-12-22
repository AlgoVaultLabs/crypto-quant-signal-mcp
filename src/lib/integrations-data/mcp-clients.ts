/**
 * MCP Client integrations — 12 entries (9 dedicated + 3 inline-only).
 *
 * THE single MCP-client SoT. Consumers are listed in ./types.ts. Do not add a
 * second module exporting a client list — every surface projects from here.
 *
 * The original six entries' content came VERBATIM from the pre-refactor
 * src/lib/mcp-usage-docs.ts inline HTML (DOCS-INTEGRATION-H2-W1 ship
 * 2026-05-18) so the byte-equivalence test matched the pre-refactor fixture.
 * That fixture was re-baselined 2026-08-05 when this surface gained rows —
 * renderSurfaceSection() renders EVERY entry, so a permanently frozen fixture
 * would have blocked every future client. The original six render unchanged;
 * the fixture simply now also contains the newer rows.
 *
 * hasDedicatedPage:false means "no /integrations/<slug> page", NOT "lesser":
 *   plain-http  — a transport, not a client.
 *   zai-api     — server-side MCP on the provider's own API; nothing to install.
 *   deepseek    — the bring-your-own-model path; the native client is deepseek-harness.
 * All three still render on the landing quickstart grid, which deliberately
 * does NOT apply renderIndexGrid()'s hasDedicatedPage filter.
 *
 * Every row carries `source` + `verifiedAt`. A connect string with no primary
 * source does not ship.
 *
 * Every row also carries `evidence` — its LAST property, on purpose: each
 * load-bearing sentence the row renders, bound to the live page that makes it
 * true (EvidencedEntry, ./types.ts). The copy may not move away from its
 * evidence (tests/unit/claim-evidence.test.ts R2), and the host canary confirms
 * every anchor daily through the generated claim-evidence.json. An anchor that
 * is false today is still declared: it is the canary's proof of life, and the
 * fix is the copy, never a softer anchor.
 *
 * `vendorName`, just before it, is the product's name as its vendor writes it
 * and the live page whose title or main heading says so. The canary reads it
 * daily: a rename pages even while every setup step still holds (rule R16).
 */

import type { EvidencedEntry, SurfaceModule } from './types.js';
import { projectClientRows } from './client-routes.js';
import { README_CELLS } from './readme-mcp-clients.js';
import {
  freeCallsLabel, freeDailyCallsLabel, freeKeylessCallsLabel, planCallsLabel, planDailyCallsLabel,
} from '../plans.js';

/** R13: the surface footer, derived from the rows. Our own host is evidence, not vendor documentation. */
function footerLinksFrom(entries: readonly EvidencedEntry[]): Array<{ label: string; href: string }> {
  return entries
    .filter((e) => !/(^|\.)algovault\.com$/.test(new URL(e.source).hostname))
    .map((e) => ({ label: e.sourceLabel, href: e.source }));
}

/**
 * GROWTH-AGENT-SIGNIN-OAUTH-W1 CH1 — ONE setup derivation. These three rows' config snippets are
 * functions of (key, track token): the docs walkthroughs below render them with the docs
 * placeholders, and `/welcome` + every email render them through `client-setup.ts`
 * `setupSnippet()`. Output is HTML-ready, so the caller passes an already-escaped key. The
 * `?src=docs` URL stays a literal here (the src-coverage gate scans literals); `setupSnippet()`
 * substitutes it, never rebuilds it.
 */
export type ConfigSnippet = (o: { apiKey: string; trackToken: string }) => string;
export type SetupSlug = 'claude-desktop' | 'claude-code' | 'cursor';

export const SETUP_CONFIG_SNIPPETS: Readonly<Record<SetupSlug, ConfigSnippet>> = {
  'claude-desktop': ({ apiKey, trackToken }) => `{
  "mcpServers": {
    "algovault": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://api.algovault.com/mcp?src=docs",
               "--header", "Authorization:\${AUTH_HEADER}",
               "--header", "X-AlgoVault-Track-Token:${trackToken}"],
      "env": { "AUTH_HEADER": "Bearer ${apiKey}" }
    }
  }
}`,
  'claude-code': ({ apiKey, trackToken }) => `claude mcp add --transport http --scope project algovault "https://api.algovault.com/mcp?src=docs" \\
  --header "Authorization: Bearer ${apiKey}" \\
  --header "X-AlgoVault-Track-Token:${trackToken}"`,
  cursor: ({ apiKey, trackToken }) => `{
  "mcpServers": {
    "algovault": {
      "url": "https://api.algovault.com/mcp?src=docs",
      "headers": {
        "Authorization": "Bearer ${apiKey}",
        "X-AlgoVault-Track-Token": "${trackToken}"
      }
    }
  }
}`,
};

/**
 * Grok Build's documented install link: the server's config entry as JSON, base64, then URL-encoded.
 * The entry is the one from the config block above, without `Authorization`: no link carries a key.
 */
function grokInstallLink({ address, trackToken }: { address: string; trackToken?: string }): string {
  const block = JSON.parse(SETUP_CONFIG_SNIPPETS.cursor({ apiKey: '', trackToken: trackToken ?? '' }));
  const { Authorization: _key, ...headers } = block.mcpServers.algovault.headers;
  const entry = { ...block.mcpServers.algovault, url: address, ...(trackToken ? { headers } : { headers: undefined }) };
  const config = encodeURIComponent(Buffer.from(JSON.stringify(entry)).toString('base64'));
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=algovault&config=${config}`;
}

// The other config blocks a walkthrough and its tutorial both print. Only the track token differs.
const clineConfig = (trackToken: string): string => `{
  "mcpServers": {
    "algovault": {
      "type": "streamableHttp",
      "url": "https://api.algovault.com/mcp?src=docs",
      "headers": {
        "Authorization": "Bearer \${env:AV_API_KEY}",
        "X-AlgoVault-Track-Token": "${trackToken}"
      },
      "disabled": false,
      "autoApprove": []
    }
  }
}`;
const claudeCodeFile = (trackToken: string): string => `{
  "mcpServers": {
    "algovault": {
      "type": "http",
      "url": "https://api.algovault.com/mcp?src=docs",
      "headers": {
        "Authorization": "Bearer \${AV_API_KEY}",
        "X-AlgoVault-Track-Token": "${trackToken}"
      }
    }
  }
}`;
const codexConfig = (trackToken: string): string => `[mcp_servers.algovault]
url = "https://api.algovault.com/mcp?src=docs"
bearer_token_env_var = "AV_API_KEY"

[mcp_servers.algovault.http_headers]
"X-AlgoVault-Track-Token" = "${trackToken}"`;
const kimiConfig = (trackToken: string): string => `{
  "mcpServers": {
    "algovault": {
      "url": "https://api.algovault.com/mcp?src=docs",
      "bearerTokenEnvVar": "AV_API_KEY",
      "headers": {
        "X-AlgoVault-Track-Token": "${trackToken}"
      }
    }
  }
}`;
const DSH_PATCH = `- insert:
    - id: mcp-algovault
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: algovault
        transport: streamable-http
        url: https://api.algovault.com/mcp?src=deepseek_harness
        headers:
          X-AlgoVault-Track-Token: int-deepseek-harness`;

const CLAUDE_CODE_GETS = {
  ok: 'Per-project MCP. Useful for backtest / strategy-dev repos. Team-shared via <code class="text-xs">.mcp.json</code>.',
  safe: 'Per-project MCP. Useful for backtest / strategy-dev repos.',
};

/** A code block as the walkthroughs print it, and as the tutorials do. */
const codeBlock = (text: string): string => `      <div class="code-block bg-well border border-line rounded-lg p-4">
        <pre><code class="text-xs text-gray-300">${text}</code></pre>
      </div>`;
const fence = (lang: string, text: string): string => `\`\`\`${lang}\n${text}\n\`\`\``;

const MCP_CLIENTS: SurfaceModule<EvidencedEntry> = {
  meta: {
    anchorId: 'connect-mcp',
    title: 'Connect Your MCP Client',
    marginTopClass: 'mt-8',
    introHtml:
      `Your <code class="text-xs bg-navy-700 px-1.5 py-0.5 rounded">av_live_&hellip;</code> API key works across every MCP-compatible client. Pick yours below. Free tier, every coin and timeframe: ${freeKeylessCallsLabel()} calls/month with no sign-in, then ${freeCallsLabel()} calls/month (up to ${freeDailyCallsLabel()} per UTC day) with a free sign-in.`,
    firstColumnHeader: 'Surface',
    // NOTE: footerVerifiedDate is not rendered — the date used to live inside
    // footerPreamble. Since each row now carries its own `verifiedAt`, a single
    // surface-wide date would be a false claim the moment one row is re-checked,
    // so the preamble no longer states one. This field is kept as the oldest
    // row's date for provenance only.
    footerVerifiedDate: '2026-04-30',
    footerPreamble: 'Config formats verified per client against:',
    footerDriftNote:
      'Config formats can drift &mdash; if a snippet here doesn\'t work, please refer to the upstream doc and report it at <a class="text-mint-400 hover:underline" href="https://github.com/AlgoVaultLabs/crypto-quant-signal-mcp/issues">GitHub issues</a>.',
    // R13 (LANDING-MCP-CLIENTS-CLAIMS-W1): DERIVED from the rows below — row order, our own host
    // excluded, `{ label: sourceLabel, href: source }`. It was a hand-typed copy of those URLs and
    // had drifted from them twice (a retired Cline page; Cursor's docs moved). Rule R8 then makes
    // every link a page the canary confirms daily.
    get footerLinks() {
      return footerLinksFrom(MCP_CLIENTS.entries);
    },
  },
  entries: projectClientRows([
    {
      slug: 'claude-desktop',
      displayName: 'Claude Desktop',
      surfaceType: 'mcp-client',
      whatYouGet:
        'Native Streamable-HTTP MCP. AlgoVault tools (<code class="text-xs">get_trade_call</code>, <code class="text-xs">scan_funding_arb</code>, <code class="text-xs">get_market_regime</code>) callable in any chat.',
      routes: [
        {
          kind: 'link',
          text: 'Add to Claude',
          source: 'https://claude.com/docs/connectors/building/directory-vs-custom',
          href: ({ address }) =>
            `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=AlgoVault&connectorUrl=${encodeURIComponent(address)}`,
          body: `Opens Claude with the AlgoVault name and URL filled in. Nothing is added until you confirm. One add covers Claude on the web, desktop and mobile.

If Claude asks you to sign in, it's free. Use your subscription email and your paid plan applies.

Added AlgoVault before and can't sign in? Remove it and add it again.`,
        },
        {
          kind: 'file',
          text: 'claude_desktop_config.json',
          source: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
          inSafe: true,
          card: ', or edit <code class="text-xs bg-navy-800 px-1 rounded">claude_desktop_config.json</code>',
          docs: `      <p><strong>Prefer a config file?</strong> Edit <code class="text-xs bg-navy-800 px-1 rounded">~/Library/Application Support/Claude/claude_desktop_config.json</code> (macOS) or <code class="text-xs bg-navy-800 px-1 rounded">%APPDATA%\\Claude\\claude_desktop_config.json</code> (Windows):</p>
${codeBlock(SETUP_CONFIG_SNIPPETS['claude-desktop']({ apiKey: 'av_live_&hellip;', trackToken: 'chan-docs' }))}
      <p>Set your key in the env block. Free tier: put a free key in the <code class="text-xs">Authorization</code> header for ${freeCallsLabel()} calls a month. Or drop it and the env block to try ${freeKeylessCallsLabel()} calls. Keep the <code class="text-xs">X-AlgoVault-Track-Token</code> header either way.</p>`,
          tutorial: `**2. Config file.** Edit \`~/Library/Application Support/Claude/claude_desktop_config.json\` (macOS) or \`%APPDATA%\\Claude\\claude_desktop_config.json\` (Windows):

${fence('json', SETUP_CONFIG_SNIPPETS['claude-desktop']({ apiKey: 'av_live_…', trackToken: 'int-claude-desktop' }))}

Set your key in the env block. Free tier: put a free key in the \`Authorization\` header for ${freeCallsLabel()} calls a month. Or drop it and the env block to try ${freeKeylessCallsLabel()} calls. Keep the \`X-AlgoVault-Track-Token\` header either way.`,
        },
      ],
      fullTutorialUrl: '/integrations/claude-desktop',
      hasDedicatedPage: true,
      kind: 'native',
      source: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
      verifiedAt: '2026-12-22',
      sourceLabel: 'Claude custom connectors',
      configSnippet: SETUP_CONFIG_SNIPPETS['claude-desktop'],
      readmeCell: README_CELLS['claude-desktop'],
      vendorName: { text: 'Claude Desktop', source: 'https://support.claude.com/en/articles/10065433-install-claude-desktop' },
      formerNames: [],
      safeNote:
        `If Claude asks how to sign in, choose Sign in when needed. Signing in is free. Use your subscription email and your paid plan applies.

Added AlgoVault before and can't sign in? Remove it and add it again.`,
      routeCopy: {
        guideName: 'Anthropic',
        docsTail: `      <p><strong>Verify:</strong> ask Claude <em>"Get me a trade call for BTC on the 1h timeframe"</em>.</p>`,
        tutorialLead: {
          ok: 'Two ways. Add to Claude is the quickest.\n\n**1. Add to Claude (recommended).**\n\n',
          safe: 'Two ways: add the server by its URL, or edit a config file.\n\n**1. By URL (recommended).** ',
        },
      },
      evidence: [
        {
          // The vendor's own pattern for a prefilled link. Rule R14 takes our link by this prefix.
          claim: 'Add to Claude',
          source: 'https://claude.com/docs/connectors/building/directory-vs-custom',
          expect: ['https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName='],
        },
        {
          claim: 'Opens Claude with the AlgoVault name and URL filled in',
          source: 'https://claude.com/docs/connectors/building/directory-vs-custom',
          expect: ['connectorUrl='],
        },
        {
          claim: 'Nothing is added until you confirm',
          source: 'https://claude.com/docs/connectors/building/directory-vs-custom',
          expect: ['confirms before anything is added'],
        },
        {
          claim: 'One add covers Claude on the web, desktop and mobile',
          source: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
          expect: ['brokered through your Claude account'],
        },
        {
          claim: 'claude_desktop_config.json',
          source: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
          expect: ['claude_desktop_config.json'],
        },
        {
          claim: '"mcp-remote"',
          source: 'https://registry.npmjs.org/mcp-remote',
          expect: ['--header'],
        },
        {
          // mcp-remote's own workaround for clients that split `args` on spaces (Claude Desktop on
          // Windows among them): no space inside the header argument, the value comes from env.
          claim: 'Authorization:${AUTH_HEADER}',
          source: 'https://registry.npmjs.org/mcp-remote',
          expect: ['Authorization:${AUTH_HEADER}'],
        },
        {
          // The connector form's Authentication choice, and the one that worked for our server on
          // 2026-10-28. It goes when the install link's test passes and the row turns `ok`.
          claim: 'choose Sign in when needed',
          source: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
          expect: ['Sign in when needed'],
        },
      ],
    },
    {
      slug: 'cursor',
      displayName: 'Grok Build',
      surfaceType: 'mcp-client',
      whatYouGet:
        "IDE-native MCP. Grok Build's coding agent pulls live trade calls while you edit strategy code.",
      routes: [
        {
          kind: 'link',
          text: 'Add to Grok Build',
          source: 'https://docs.grok.com/build/agents-window/mcp/install-links',
          href: grokInstallLink,
          body: 'Opens Grok Build, which asks before it installs. You need the app on this computer.',
        },
        {
          kind: 'file',
          text: '~/.cursor/mcp.json',
          source: 'https://docs.grok.com/build/agents-window/mcp',
          card: ', or edit <code class="text-xs bg-navy-800 px-1 rounded">~/.cursor/mcp.json</code>',
          docs: `      <p>Or edit <code class="text-xs bg-navy-800 px-1 rounded">~/.cursor/mcp.json</code> (global, all projects) or <code class="text-xs bg-navy-800 px-1 rounded">.cursor/mcp.json</code> in the project root (per-project, commit-friendly). Grok Build still uses the Cursor file names.</p>
${codeBlock(SETUP_CONFIG_SNIPPETS.cursor({ apiKey: '${env:AV_API_KEY}', trackToken: 'chan-docs' }))}
      <p>Set <code class="text-xs bg-navy-800 px-1 rounded">AV_API_KEY</code> in your shell. Restart Grok Build. Its agent now has AlgoVault's tools in any prompt.</p>`,
          tutorial: `Or edit \`~/.cursor/mcp.json\` (global, all projects) or \`.cursor/mcp.json\` in the project root (per-project, commit-friendly). Grok Build still uses the Cursor file names.

${fence('json', SETUP_CONFIG_SNIPPETS.cursor({ apiKey: '${env:AV_API_KEY}', trackToken: 'int-cursor' }))}

Set \`AV_API_KEY\` in your shell. Restart Grok Build. Its agent now has AlgoVault's tools in any prompt.`,
        },
      ],
      fullTutorialUrl: '/integrations/cursor',
      hasDedicatedPage: true,
      kind: 'native',
      source: 'https://docs.grok.com/build/agents-window/mcp',
      verifiedAt: '2026-12-22',
      sourceLabel: 'Grok Build MCP docs',
      configSnippet: SETUP_CONFIG_SNIPPETS.cursor,
      readmeCell: README_CELLS['cursor'],
      // Its MCP page is titled "Model context protocol", so the name is read from another page of the
      // same guide.
      vendorName: { text: 'Grok Build', source: 'https://docs.grok.com/build/agents-window/customize-cursor' },
      formerNames: ['Cursor'],
      safeNote: '',
      routeCopy: {
        tutorial: {
          trouble: {
            ok: `- **AlgoVault's tools don't show up** — restart Grok Build. The \`mcp.json\` is read at app launch.
- **\`\${env:AV_API_KEY}\` not interpolated** — Grok Build reads env vars from the shell that launched it (macOS Launchpad vs terminal differ). Set the key in \`/etc/launchd.conf\` or use \`launchctl setenv\` on macOS.
- **Network timeout** — AlgoVault MCP is hosted at \`api.algovault.com\`. Check VPN/firewall.
- **\`401 unauthorized\`** — confirm the Bearer key shape: \`av_live_…\` for paid; free tier needs NO header (delete the \`headers\` block entirely).
- **Tools appear once then disappear** — your \`mcp.json\` may have invalid JSON (trailing comma, unquoted key). Grok Build silently drops servers it can't parse. Validate via \`jq . ~/.cursor/mcp.json\`. Fix the parse error and restart.`,
            safe: `- **AlgoVault's tools don't show up** — restart Grok Build.
- **Network timeout** — AlgoVault MCP is hosted at \`api.algovault.com\`. Check VPN/firewall.`,
          },
          faq: {
            ok: `**Free tier OK?** Yes. Remove the \`headers\` block from \`mcp.json\`: ${freeKeylessCallsLabel()} calls a month without a key; a free key gives ${freeCallsLabel()} (${freeDailyCallsLabel()}/day), every coin + timeframe.

**Per-project vs global?** Per-project (\`.cursor/mcp.json\`) is commit-friendly — teammates inherit. Global is private.`,
            safe: `**Free tier OK?** Yes. ${freeKeylessCallsLabel()} calls a month without a key; a free key gives ${freeCallsLabel()} (${freeDailyCallsLabel()}/day), every coin + timeframe.`,
          },
        },
      },
      evidence: [
        {
          claim: 'Opens Grok Build, which asks before it installs',
          source: 'https://docs.grok.com/build/agents-window/mcp/install-links',
          expect: ['cursor://anysphere.cursor-deeplink/mcp/install?name=', 'prompts to install the server'],
        },
        {
          claim: '~/.cursor/mcp.json',
          source: 'https://docs.grok.com/build/agents-window/mcp',
          expect: ['~/.cursor/mcp.json', '.cursor/mcp.json'],
        },
        {
          claim: '"Bearer ${env:AV_API_KEY}"',
          source: 'https://docs.grok.com/build/agents-window/mcp',
          expect: ['${env:NAME}', '"Bearer ${env:'],
        },
      ],
    },
    {
      slug: 'cline',
      displayName: 'Cline',
      surfaceType: 'mcp-client',
      whatYouGet: 'VSCode-side coding agent with AlgoVault tools available.',
      routes: [
        {
          kind: 'command',
          text: 'cline mcp add',
          source: 'https://docs.cline.bot/mcp/mcp-overview',
          card: 'Run <code class="text-xs bg-navy-800 px-1 rounded">cline mcp add</code>',
          body: '**Cline CLI:** `cline mcp add algovault "https://api.algovault.com/mcp?src=docs" --transport http --yes`',
        },
        {
          kind: 'file',
          text: 'cline_mcp_settings.json',
          source: 'https://docs.cline.bot/mcp/mcp-overview',
          card: ', or edit <code class="text-xs bg-navy-800 px-1 rounded">cline_mcp_settings.json</code>',
          docs: `      <p><strong>VS Code extension:</strong> add this block to <code class="text-xs bg-navy-800 px-1 rounded">cline_mcp_settings.json</code>. <a class="text-mint-400 hover:underline" href="https://docs.cline.bot/mcp/mcp-overview">Cline's guide</a> shows how to open the file.</p>
${codeBlock(clineConfig('chan-docs'))}
      <p><code class="text-xs bg-navy-800 px-1 rounded">type: "streamableHttp"</code> is the modern transport (recommended). The legacy <code class="text-xs">"sse"</code> type still works but is being deprecated upstream.</p>`,
          tutorial: `**VS Code extension:** add this block to \`cline_mcp_settings.json\`. [Cline's guide](https://docs.cline.bot/mcp/mcp-overview) shows how to open the file.

${fence('json', clineConfig('int-cline'))}

\`type: "streamableHttp"\` is the modern transport (recommended). The legacy \`"sse"\` type still works but is being deprecated upstream.`,
        },
      ],
      fullTutorialUrl: '/integrations/cline',
      hasDedicatedPage: true,
      kind: 'native',
      source: 'https://docs.cline.bot/mcp/mcp-overview',
      verifiedAt: '2026-12-22',
      sourceLabel: 'Cline MCP docs',
      readmeCell: README_CELLS['cline'],
      vendorName: { text: 'Cline', source: 'https://docs.cline.bot/mcp/mcp-overview' },
      formerNames: [],
      safeNote: '',
      routeCopy: {
        tutorial: {
          trouble: {
            ok: `- **\`streamableHttp\` transport not supported** — update Cline to v3.x or later. v2.x only supports SSE.
- **"Server not initialized"** — first call needs the MCP handshake; Cline handles this automatically on \`streamableHttp\`. If you see this, switch \`type\` to \`streamableHttp\` (NOT \`sse\`).
- **\`autoApprove\` not respected** — Cline asks before each tool call by default. Add tool names to \`autoApprove\` (e.g. \`["get_trade_call"]\`) to pre-approve.
- **Cline can't find \`cline_mcp_settings.json\`** — the path varies by OS. [Cline's guide](https://docs.cline.bot/mcp/mcp-overview) shows how to open it.
- **Tool calls silently rejected on free tier** — your free-tier counter is full (${freeKeylessCallsLabel()} calls a month without a key; a free key gives ${freeCallsLabel()} and ${freeDailyCallsLabel()}/day; the monthly counter resets at the UTC month boundary and the daily one at 00:00 UTC). Remove the \`headers\` block if you accidentally left an empty Bearer; or upgrade at \`algovault.com/account\` for Starter (${planCallsLabel('starter')}/mo, ${planDailyCallsLabel('starter')}/day).`,
            safe: `- **\`streamableHttp\` transport not supported** — update Cline to v3.x or later. v2.x only supports SSE.
- **Tool calls silently rejected on free tier** — your free-tier counter is full (${freeKeylessCallsLabel()} calls a month without a key; a free key gives ${freeCallsLabel()} and ${freeDailyCallsLabel()}/day; the monthly counter resets at the UTC month boundary and the daily one at 00:00 UTC). Upgrade at \`algovault.com/account\` for Starter (${planCallsLabel('starter')}/mo, ${planDailyCallsLabel('starter')}/day).`,
          },
          free: {
            ok: `**Free tier?** Yes. Remove the \`headers\` field: ${freeKeylessCallsLabel()} calls a month without a key; a free key gives ${freeCallsLabel()} (${freeDailyCallsLabel()}/day).`,
            safe: `**Free tier?** Yes. ${freeKeylessCallsLabel()} calls a month without a key; a free key gives ${freeCallsLabel()} (${freeDailyCallsLabel()}/day).`,
          },
        },
      },
      evidence: [
        {
          claim: 'cline mcp add',
          source: 'https://docs.cline.bot/mcp/mcp-overview',
          expect: ['cline mcp add', '--transport http'],
        },
        {
          // Without it the command stops at a question.
          claim: '--transport http --yes',
          source: 'https://docs.cline.bot/mcp/mcp-overview',
          expect: ['--yes'],
        },
        {
          claim: 'cline_mcp_settings.json',
          source: 'https://docs.cline.bot/mcp/mcp-overview',
          expect: ['cline_mcp_settings.json'],
        },
        {
          claim: '"type": "streamableHttp"',
          source: 'https://docs.cline.bot/mcp/mcp-overview',
          expect: ['streamableHttp'],
        },
        {
          // Cline's docs carry no `${env:` at all; only its source does (McpHub.ts).
          claim: '"Bearer ${env:AV_API_KEY}"',
          source: 'https://raw.githubusercontent.com/cline/cline/main/apps/vscode/src/services/mcp/McpHub.ts',
          expect: ['${env:VAR_NAME}', 'expandEnvironmentVariables'],
        },
      ],
    },
    {
      slug: 'claude-code',
      displayName: 'Claude Code',
      surfaceType: 'mcp-client',
      whatYouGet: CLAUDE_CODE_GETS.ok,
      routes: [
        {
          kind: 'command',
          text: 'claude mcp add --transport http',
          source: 'https://code.claude.com/docs/en/mcp',
          card: '<code class="text-xs bg-navy-800 px-1 rounded">claude mcp add --transport http &hellip; --header &hellip;</code>',
          docs: `      <p><strong>One-liner (recommended):</strong></p>
${codeBlock(SETUP_CONFIG_SNIPPETS['claude-code']({ apiKey: '$AV_API_KEY', trackToken: 'chan-docs' }))}`,
          tutorial: `**One-liner (recommended):**

\`\`\`bash
claude mcp add --transport http --scope project algovault \\
  "https://api.algovault.com/mcp?src=docs" \\
  --header "Authorization: Bearer $AV_API_KEY" \\
  --header "X-AlgoVault-Track-Token:int-claude-code"
\`\`\``,
        },
        {
          kind: 'file',
          text: '.mcp.json',
          source: 'https://code.claude.com/docs/en/mcp',
          card: ' &mdash; or commit <code class="text-xs bg-navy-800 px-1 rounded">.mcp.json</code> to repo root',
          docs: `      <p>This writes a <code class="text-xs bg-navy-800 px-1 rounded">.mcp.json</code> in your repo root which you can commit so every teammate gets the same MCP config:</p>
${codeBlock(claudeCodeFile('chan-docs'))}`,
          tutorial: `This writes \`.mcp.json\` in your repo root. Commit it; teammates clone, run \`claude\`, and the connector is already wired.

**\`.mcp.json\` shape (auto-generated):**

${fence('json', claudeCodeFile('int-claude-code'))}

Set \`AV_API_KEY\` in your shell or \`.envrc\`.`,
        },
      ],
      fullTutorialUrl: '/integrations/claude-code',
      hasDedicatedPage: true,
      kind: 'native',
      source: 'https://code.claude.com/docs/en/mcp',
      verifiedAt: '2026-10-01',
      sourceLabel: 'Claude Code MCP docs',
      configSnippet: SETUP_CONFIG_SNIPPETS['claude-code'],
      readmeCell: README_CELLS['claude-code'],
      vendorName: { text: 'Claude Code', source: 'https://code.claude.com/docs/en/mcp' },
      formerNames: [],
      safeNote: '',
      routeCopy: {
        whatYouGet: CLAUDE_CODE_GETS,
        docsTail: `      <p><strong>Verify:</strong> in Claude Code, run <code class="text-xs bg-navy-800 px-1 rounded">/mcp</code> to list connected servers; AlgoVault should appear with its tools.</p>`,
        tutorial: {
          intro: {
            ok: `Wire AlgoVault into your Claude Code CLI as a project-scoped MCP server. Commit \`.mcp.json\` so every teammate gets the same setup.`,
            safe: 'Wire AlgoVault into your Claude Code CLI as a project-scoped MCP server.',
          },
          trouble: {
            ok: `- **"Server not initialized" on first call** — Claude Code expects the 3-step MCP handshake; the \`http\` transport handles this automatically. If you see this error, your \`.mcp.json\` \`type\` might be set to \`sse\` instead of \`http\`.
- **\`AV_API_KEY\` not set in env** — Claude Code reads from the shell that launched it. Use direnv or set the key in \`~/.zshrc\`.
- **\`.mcp.json\` not picked up** — Claude Code reads \`.mcp.json\` from the CWD at session start. Restart Claude Code from the repo root.
- **\`403 Forbidden\`** — your key is expired or wrong tier. Visit \`algovault.com/account\` to verify.`,
            safe: `- **\`403 Forbidden\`** — your key is expired or wrong tier. Visit \`algovault.com/account\` to verify.`,
          },
          faq: {
            ok: `**Project scope vs user scope?** Project (\`.mcp.json\` in repo root) shares with the team. User (\`~/.claude/mcp.json\`) is private.

**Free tier works?** Yes. Drop the \`--header\` arg from \`claude mcp add\`: ${freeKeylessCallsLabel()} calls a month without a key; a free key gives ${freeCallsLabel()} (${freeDailyCallsLabel()}/day), all coins + timeframes.

**Multiple MCP servers?** Yes — repeat \`claude mcp add\` per server.`,
            safe: `**Free tier works?** Yes. ${freeKeylessCallsLabel()} calls a month without a key; a free key gives ${freeCallsLabel()} (${freeDailyCallsLabel()}/day), all coins + timeframes.`,
          },
        },
      },
      evidence: [
        {
          claim: 'claude mcp add --transport http --scope project',
          source: 'https://code.claude.com/docs/en/mcp',
          expect: ['claude mcp add --transport http', '--scope project', '--header'],
        },
        {
          claim: '.mcp.json',
          source: 'https://code.claude.com/docs/en/mcp',
          expect: ['.mcp.json', 'Environment variable expansion'],
        },
        {
          // R9: binds the README cell (`claude mcp add --transport http …`) to the vendor's page.
          claim: 'claude mcp add --transport http',
          source: 'https://code.claude.com/docs/en/mcp',
          expect: ['claude mcp add --transport http'],
        },
      ],
    },
    {
      slug: 'plain-http',
      displayName: 'Plain HTTP / curl',
      surfaceType: 'mcp-client',
      whatYouGet:
        'Raw JSON-RPC. For developers integrating into bots, scripts, or non-MCP services.',
      walkthroughSummary: 'Plain HTTP / curl &mdash; advanced testing',
      routes: [
        {
          kind: 'command',
          text: 'curl -X POST',
          source: 'https://api.algovault.com/health',
          card: '<code class="text-xs bg-navy-800 px-1 rounded">curl -X POST https://api.algovault.com/mcp &hellip;</code>',
          docs: `      <p>For non-MCP integrations (bots, scripts, services), call the JSON-RPC endpoint directly. The transport is stateless, so a single POST of <em>tools/call</em> works: no <em>initialize</em>, no session id. See <a href="#testing-with-curl" class="text-mint-400 hover:underline">Testing with raw HTTP / curl</a> for the one-shot call, the two <code class="text-xs bg-navy-800 px-1 rounded">Accept</code> types you must send, and the optional session handshake.</p>
      <p><strong>One-shot smoke (free tier, no auth):</strong></p>
      <div class="code-block bg-well border border-line rounded-lg p-4">
        <pre><code class="text-xs text-gray-300">curl -sS https://api.algovault.com/health</code></pre>
      </div>
      <p>Returns <code class="text-xs bg-navy-800 px-1 rounded">{"status":"ok","server":"crypto-quant-signal-mcp","version":"&lt;current release&gt;","stripe":true}</code>.</p>`,
        },
      ],
      fullTutorialUrl: '',
      hasDedicatedPage: false,
      kind: 'native',
      source: 'https://api.algovault.com/health',
      verifiedAt: '2026-10-01',
      sourceLabel: 'AlgoVault /health',
      formerNames: [],
      safeNote: '',
      evidence: [
        {
          claim: '"status":"ok"',
          source: 'https://api.algovault.com/health',
          expect: ['"status":"ok"'],
        },
        {
          // No version literal (Q-B): a published version goes stale at the next release. The
          // server name is the stable field of the same response.
          claim: '"server":"crypto-quant-signal-mcp"',
          source: 'https://api.algovault.com/health',
          expect: ['"server":"crypto-quant-signal-mcp"'],
        },
      ],
    },
    // ── Rows added LANDING-MCP-CLIENT-REGISTRY-W1, each verified 2026-08-05
    // against the vendor's own documentation. APPENDED, never interleaved: the
    // docs byte-equivalence fixture then diffs purely additively, which is what
    // lets its re-baseline be reviewed rather than rubber-stamped. Presentation
    // order (native → api-level → byo-model) is applied by the landing grid, so
    // registry order stays append-only.
    {
      slug: 'codex',
      displayName: 'Codex',
      surfaceType: 'mcp-client',
      whatYouGet:
        'Coding agent for terminal and IDE. AlgoVault tools available in every Codex session.',
      routes: [
        {
          kind: 'file',
          text: '~/.codex/config.toml',
          source: 'https://learn.chatgpt.com/docs/extend/mcp',
          card: 'Add <code class="text-xs bg-navy-800 px-1 rounded">[mcp_servers.algovault]</code> to <code class="text-xs bg-navy-800 px-1 rounded">~/.codex/config.toml</code>',
          docs: `      <p>Codex reads MCP servers from <code class="text-xs bg-navy-800 px-1 rounded">~/.codex/config.toml</code>. Add a table for AlgoVault:</p>
${codeBlock(codexConfig('chan-docs'))}
      <p>Set <code class="text-xs bg-navy-800 px-1 rounded">AV_API_KEY</code> in your shell for paid tier; drop <code class="text-xs">bearer_token_env_var</code> for free tier.</p>`,
          tutorial: `Codex reads MCP servers from \`~/.codex/config.toml\`. Add a table for AlgoVault:

${fence('toml', codexConfig('int-codex'))}

Set \`AV_API_KEY\` in your shell for paid tier. On free tier, delete the \`bearer_token_env_var\` line and keep the rest.`,
        },
        {
          kind: 'command',
          text: 'codex mcp add algovault --url',
          source: 'https://learn.chatgpt.com/docs/extend/mcp',
          docs: `      <p><code class="text-xs bg-navy-800 px-1 rounded">codex mcp add algovault --url "https://api.algovault.com/mcp?src=docs"</code> adds the free tier from the CLI; the paid tier's <code class="text-xs">bearer_token_env_var</code> is set in <code class="text-xs">config.toml</code>, as above.</p>
      <p>The ChatGPT desktop app, the Codex CLI and the IDE extension share this file, so you add AlgoVault once.</p>`,
          tutorial: `\`codex mcp add algovault --url "https://api.algovault.com/mcp?src=docs"\` adds the free tier from the CLI; the paid tier's \`bearer_token_env_var\` is set in \`config.toml\`, as above.

The ChatGPT desktop app, the Codex CLI and the IDE extension share this file, so you add AlgoVault once.`,
        },
      ],
      fullTutorialUrl: '/integrations/codex',
      hasDedicatedPage: true,
      kind: 'native',
      source: 'https://learn.chatgpt.com/docs/extend/mcp',
      verifiedAt: '2026-12-22',
      sourceLabel: 'Codex MCP docs',
      readmeCell: README_CELLS['codex'],
      vendorName: { text: 'Codex', source: 'https://openai.com/codex/' },
      formerNames: [],
      safeNote: '',
      routeCopy: {
        docsTail: `      <p><strong>Verify:</strong> ask Codex <em>"Get me a trade call for BTC on the 1h timeframe"</em>.</p>`,
        tutorial: {
          verified: { ok: `> *Config verified 2026-12-22 against <https://learn.chatgpt.com/docs/extend/mcp>.*`, safe: '' },
          trouble: {
            ok: `- **AlgoVault tools not listed** — restart Codex. \`config.toml\` is read at startup.
- **\`401 unauthorized\`** — check the key shape (\`av_live_…\`). To try ${freeKeylessCallsLabel()} calls without a key, remove \`bearer_token_env_var\`.
- **TOML parse error** — header names contain a hyphen, so they must stay quoted inside \`[mcp_servers.algovault.http_headers]\`.
- **Network timeout** — AlgoVault is hosted at \`api.algovault.com\`. Check VPN or firewall rules.`,
            safe: `- **AlgoVault tools not listed** — restart Codex.
- **\`401 unauthorized\`** — check the key shape (\`av_live_…\`).
- **Network timeout** — AlgoVault is hosted at \`api.algovault.com\`. Check VPN or firewall rules.`,
          },
          faq: {
            ok: `**Free tier OK?** Yes. Drop \`bearer_token_env_var\`: ${freeKeylessCallsLabel()} calls a month without a key; a free key gives ${freeCallsLabel()} (${freeDailyCallsLabel()}/day), every coin and timeframe.

**CLI and IDE together?** Yes. They share one config file, so add the block once.`,
            safe: `**Free tier OK?** Yes. ${freeKeylessCallsLabel()} calls a month without a key; a free key gives ${freeCallsLabel()} (${freeDailyCallsLabel()}/day), every coin and timeframe.`,
          },
        },
      },
      evidence: [
        {
          claim: 'the Codex CLI and the IDE extension share this file',
          source: 'https://learn.chatgpt.com/docs/extend/mcp',
          expect: ['IDE extension share'],
        },
        {
          claim: 'bearer_token_env_var',
          source: 'https://learn.chatgpt.com/docs/extend/mcp',
          expect: ['bearer_token_env_var', 'http_headers', 'config.toml'],
        },
        {
          // Two short tokens on purpose: a longer form would bind to the vendor's placeholder
          // names (`example`, `mcp.example.com`) and break when they rename the example.
          claim: 'codex mcp add algovault --url',
          source: 'https://learn.chatgpt.com/docs/extend/mcp',
          expect: ['codex mcp add', '--url'],
        },
        {
          // R9: binds the README cell (`[mcp_servers.algovault]` table) to the vendor's page.
          claim: '[mcp_servers.algovault]',
          source: 'https://learn.chatgpt.com/docs/extend/mcp',
          expect: ['[mcp_servers.'],
        },
      ],
    },
    {
      slug: 'kimi',
      displayName: 'Kimi Code',
      surfaceType: 'mcp-client',
      whatYouGet:
        'Moonshot’s coding agent. Pulls AlgoVault verdicts while you edit strategy code.',
      routes: [
        {
          kind: 'file',
          text: '~/.kimi-code/mcp.json',
          source: 'https://moonshotai.github.io/kimi-code/en/customization/mcp.html',
          card: 'Add a <code class="text-xs bg-navy-800 px-1 rounded">url</code> entry to <code class="text-xs bg-navy-800 px-1 rounded">~/.kimi-code/mcp.json</code>',
          docs: `      <p>Edit <code class="text-xs bg-navy-800 px-1 rounded">~/.kimi-code/mcp.json</code> (user level) or <code class="text-xs bg-navy-800 px-1 rounded">.kimi-code/mcp.json</code> (project level). An entry carrying a <code class="text-xs">url</code> and no <code class="text-xs">transport</code> is an HTTP server:</p>
${codeBlock(kimiConfig('chan-docs'))}`,
          tutorial: `Edit \`~/.kimi-code/mcp.json\` (user level, all projects) OR \`.kimi-code/mcp.json\` in the project root (per-project, commit-friendly):

${fence('json', kimiConfig('int-kimi'))}

An entry carrying a \`url\` and no \`transport\` **is** an HTTP server — that is how Kimi Code tells the two apart, so there is no transport field to set.

Set \`AV_API_KEY\` in your shell for paid tier. On free tier, delete \`bearerTokenEnvVar\` and keep the rest.`,
        },
        {
          kind: 'command',
          text: '/mcp-config',
          source: 'https://moonshotai.github.io/kimi-code/en/customization/mcp.html',
          card: ', or run <code class="text-xs">/mcp-config</code>',
          docs: `      <p>Prefer the guided path? Run <code class="text-xs bg-navy-800 px-1 rounded">/mcp-config</code> in the TUI to add, edit or delete servers without touching the JSON.</p>`,
          tutorial: `### Guided alternative

Run \`/mcp-config\` in the TUI to add, edit or delete servers without touching the JSON.`,
        },
      ],
      fullTutorialUrl: '/integrations/kimi',
      hasDedicatedPage: true,
      kind: 'native',
      source: 'https://moonshotai.github.io/kimi-code/en/customization/mcp.html',
      verifiedAt: '2026-08-05',
      sourceLabel: 'Kimi Code MCP docs',
      vendorName: { text: 'Kimi Code', source: 'https://moonshotai.github.io/kimi-code/en/customization/mcp.html' },
      formerNames: [],
      safeNote: '',
      routeCopy: {
        docsTail: `      <p><strong>Verify:</strong> ask Kimi <em>"Get me a trade call for BTC on the 1h timeframe"</em>.</p>`,
        tutorial: {
          intro: {
            ok: `Pull live trade verdicts into Moonshot's coding agent. One JSON entry, no SDK.`,
            safe: `Pull live trade verdicts into Moonshot's coding agent.`,
          },
          verified: { ok: `> *Config verified 2026-08-05 against <https://moonshotai.github.io/kimi-code/en/customization/mcp.html>.*`, safe: '' },
          trouble: {
            ok: `- **AlgoVault not listed** — restart Kimi Code, or run \`/mcp-config\` and confirm the entry is enabled.
- **Treated as a stdio server** — remove any \`command\` or \`transport\` key. A bare \`url\` is what marks it HTTP.
- **\`401 unauthorized\`** — check the key shape (\`av_live_…\`). To try ${freeKeylessCallsLabel()} calls without a key, remove \`bearerTokenEnvVar\`.
- **Project config ignored** — the project file must sit at the repo root as \`.kimi-code/mcp.json\`.
- **Network timeout** — AlgoVault is hosted at \`api.algovault.com\`. Check VPN or firewall rules.`,
            safe: `- **AlgoVault not listed** — restart Kimi Code.
- **\`401 unauthorized\`** — check the key shape (\`av_live_…\`).
- **Network timeout** — AlgoVault is hosted at \`api.algovault.com\`. Check VPN or firewall rules.`,
          },
          faq: {
            ok: `**Free tier OK?** Yes. Drop \`bearerTokenEnvVar\`: ${freeKeylessCallsLabel()} calls a month without a key; a free key gives ${freeCallsLabel()} (${freeDailyCallsLabel()}/day), every coin and timeframe.

**User vs project config?** Project config is commit-friendly, so teammates inherit it. User config stays private.

**Do I need a transport field?** No. Adding one switches Kimi Code to the legacy SSE path.`,
            safe: `**Free tier OK?** Yes. ${freeKeylessCallsLabel()} calls a month without a key; a free key gives ${freeCallsLabel()} (${freeDailyCallsLabel()}/day), every coin and timeframe.`,
          },
        },
      },
      evidence: [
        {
          claim: 'bearerTokenEnvVar',
          source: 'https://moonshotai.github.io/kimi-code/en/customization/mcp.html',
          expect: ['bearerTokenEnvVar', '~/.kimi-code', '/mcp-config'],
        },
      ],
    },
    {
      slug: 'glm-zcode',
      displayName: 'ZCode (GLM)',
      surfaceType: 'mcp-client',
      whatYouGet:
        'Z.ai’s GLM harness. AlgoVault verdicts alongside the GLM model family.',
      // Its config block has not been proven in a real ZCode, so there is no way in to print yet.
      routes: [],
      fullTutorialUrl: '/integrations/glm-zcode',
      hasDedicatedPage: true,
      kind: 'native',
      source: 'https://zcode.z.ai/en/docs/mcp-services',
      verifiedAt: '2026-12-22',
      sourceLabel: 'ZCode MCP docs',
      vendorName: { text: 'ZCode', source: 'https://zcode.z.ai/en/docs/mcp-services' },
      formerNames: [],
      safeNote: 'On a paid plan, add the header `Authorization: Bearer av_live_…`.',
      routeCopy: {
        guideName: 'ZCode',
        docsTail: `      <p><strong>Verify:</strong> ask ZCode <em>"Get me a trade call for BTC on the 1h timeframe"</em>.</p>`,
      },
      evidence: [
        {
          claim: 'Add AlgoVault as a remote MCP server',
          source: 'https://zcode.z.ai/en/docs/mcp-services',
          expect: ['Connects to a service URL'],
        },
        {
          claim: 'add the header Authorization: Bearer av_live_…',
          source: 'https://zcode.z.ai/en/docs/mcp-services',
          expect: ['Headers (optional)', 'Entered as JSON'],
        },
      ],
    },
    {
      slug: 'deepseek-harness',
      displayName: 'DeepSeek Harness',
      surfaceType: 'mcp-client',
      whatYouGet:
        `DeepSeek’s own agent runtime. AlgoVault tools arrive as <code class="text-xs">mcp__algovault__*</code>; your first ${freeKeylessCallsLabel()} calls each month need no key.`,
      routes: [
        {
          kind: 'file',
          text: 'cordis.patch.yml',
          source: 'https://github.com/deepseek-ai/deepseek-harness',
          card: 'Insert one entry in <code class="text-xs">cordis.patch.yml</code> \u2014 the <code class="text-xs bg-navy-800 px-1 rounded">dsh</code> CLI already ships the MCP bridge',
          docs: `      <p>One step: patch the profile. There is no plugin to install &mdash; the <code class="text-xs bg-navy-800 px-1 rounded">dsh</code> CLI ships <code class="text-xs">@deepseek-ai/dsh-mcp-client</code> in its own dependency closure, and the bridge’s README says one entry per server is the entire setup.</p>
      <p>The bundles are a red herring: <code class="text-xs">base</code>, <code class="text-xs">headless</code> and <code class="text-xs">web-app</code> declare zero MCP dependencies, but a bare plugin <code class="text-xs">name</code> resolves through the profile’s Node parent walk to <code class="text-xs">$DSH_HOME/profiles/node_modules</code>, which the CLI closure feeds. Nothing is enabled by default because DSH treats each server as trusted code outside the sandbox &mdash; the entry below is the opt-in.</p>
      <p>Edit <code class="text-xs bg-navy-800 px-1 rounded">~/.dsh/profiles/&lt;name&gt;/cordis.patch.yml</code>, or <code class="text-xs">~/.dsh/cordis.patch.yml</code> for every profile:</p>
${codeBlock(DSH_PATCH)}
      <p>The <code class="text-xs">- insert:</code> wrapper is required. Without it the entry is an id-targeted override, and it is skipped with a warning. The bridge’s own README shows the unwrapped form because it documents the plugin config shape, not a <code class="text-xs">cordis.patch.yml</code> edit.</p>
      <p>Paid tier adds one more line to that <code class="text-xs">headers</code> block: <code class="text-xs bg-navy-800 px-1 rounded">Authorization: Bearer av_live_&hellip;</code>. Without a key you get ${freeKeylessCallsLabel()} calls a month; a free key gives ${freeCallsLabel()}.</p>`,
          tutorial: `## Prerequisites

\`dsh\` installed. Nothing else — you already have the MCP bridge.

## There is no install step

The \`dsh\` CLI ships \`@deepseek-ai/dsh-mcp-client\` in its own dependency closure, so a plain \`dsh\` install already put the bridge on disk. The bridge's README says it outright: *"Add one entry per server; nothing else is required."*

This is worth stating because the obvious check points the wrong way. The \`base\`, \`headless\` and \`web-app\` bundles declare zero MCP dependencies, which is true and reads like proof that you must install something. It is not. A bare plugin \`name\` in a patch row resolves through the profile directory's Node parent walk, which reaches \`$DSH_HOME/profiles/node_modules\` — and that directory is fed by the CLI's dependency closure, not by any bundle's \`package.json\`. Bundle membership is the wrong question.

Running \`dsh plugin add\` on it does not help either. The reconciler that builds the layer stack only promotes a dependency whose manifest declares a \`dsh.bundle\` key; \`@deepseek-ai/dsh-mcp-client\` declares none, so it stays plain with a one-time warning and never joins the stack. Nothing about the config entry below changes.

Nothing is enabled by default, which is deliberate: DSH treats each server command as trusted executable code outside the agent sandbox, so you opt in per server. The entry below is that opt-in.

## Step 1 — patch the profile

Edit \`~/.dsh/profiles/<name>/cordis.patch.yml\` for one profile, or \`~/.dsh/cordis.patch.yml\` for every profile. \`$DSH_HOME\` overrides \`~/.dsh\`.

${fence('yaml', DSH_PATCH)}

**Do not edit \`cordis.yml\`.** It exists, but DSH rewrites it on every boot; its own header says to edit \`cordis.patch.yml\` instead.

**The \`- insert:\` wrapper is required.** An entry without it is treated as an id-targeted override of an existing row. A missing id is skipped with a warning, so a pasted bare \`- id: / name: / config:\` block mounts nothing and looks like it worked. The bridge's own README shows the unwrapped form because it documents the plugin config shape, not a \`cordis.patch.yml\` edit — copy the wrapped form above.`,
        },
      ],
      fullTutorialUrl: '/integrations/deepseek-harness',
      hasDedicatedPage: true,
      kind: 'native',
      source: 'https://github.com/deepseek-ai/deepseek-harness',
      verifiedAt: '2026-08-29',
      sourceLabel: 'DeepSeek Harness',
      vendorName: { text: 'DeepSeek Harness', source: 'https://github.com/deepseek-ai/deepseek-harness' },
      formerNames: [],
      safeNote: '',
      routeCopy: {
        docsTail: `      <p>The tools arrive server-qualified &mdash; <code class="text-xs">mcp__algovault__get_trade_call</code>, <code class="text-xs">mcp__algovault__scan_trade_calls</code>, and the rest.</p>
      <p>DSH bridges tools only. MCP resources and prompts are deferred upstream, so read the track record at <a class="text-mint-400 hover:underline" href="https://algovault.com/track-record">algovault.com/track-record</a> instead.</p>
      <p><strong>Verify:</strong> ask <code class="text-xs">dsh</code> <em>"Get me a trade call for BTC on the 1h timeframe"</em>.</p>`,
        docsTested: `      <p class="text-xs text-gray-500">Verified against <code class="text-xs">dsh</code> 0.1.1-rc.2 on 2026-08-29. DSH ships prereleases only; expect compatibility-breaking changes.</p>`,
        tutorialLead: { ok: '', safe: '## Setup\n\n' },
        tutorial: {
          intro: {
            ok: `Give your \`dsh\` agent live trade verdicts. One step: patch one config file.

> *Verified 2026-08-29 against \`dsh\` 0.1.1-rc.2 and <https://github.com/deepseek-ai/deepseek-harness>. DSH ships prereleases only, and its README says to expect compatibility-breaking changes.*`,
            safe: 'Give your `dsh` agent live trade verdicts.',
          },
          paid: {
            ok: `## Paid tier

Add one line to the same \`headers\` block:

\`\`\`yaml
        headers:
          X-AlgoVault-Track-Token: int-deepseek-harness
          Authorization: Bearer av_live_...
\`\`\`

\`headers\` is a plain string-to-string dict. Without a key you get ${freeKeylessCallsLabel()} calls a month. A free key gives ${freeCallsLabel()} a month and ${freeDailyCallsLabel()} a day, on every coin and timeframe.`,
            safe: `## Paid tier

Without a key you get ${freeKeylessCallsLabel()} calls a month. A free key gives ${freeCallsLabel()} a month and ${freeDailyCallsLabel()} a day, on every coin and timeframe.`,
          },
          trouble: {
            ok: `- **Nothing mounted, no error** — the patch entry is missing its \`- insert:\` wrapper. DSH read it as an override of a row that does not exist and skipped it.
- **Your edit vanished** — you edited \`cordis.yml\`. DSH rewrites that file on boot. Move the entry to \`cordis.patch.yml\`.
- **"My bundle lists no MCP dependency"** — expected, and not a problem. The bridge comes from the \`dsh\` CLI's dependency closure, not from a bundle. Skip straight to the patch entry.
- **Tools appear a moment late** — discovery is asynchronous. Wait for the \`mcp__algovault__*\` names before prompting.
- **\`401 unauthorized\`** — check the key shape (\`av_live_...\`). On free tier, remove the \`Authorization\` header entirely.
- **Tools missing after a restart** — confirm the profile you patched is the profile you launched.`,
            safe: `- **Tools appear a moment late** — discovery is asynchronous. Wait for the \`mcp__algovault__*\` names before prompting.
- **\`401 unauthorized\`** — check the key shape (\`av_live_...\`).`,
          },
          faq: {
            ok: `**Do I need to install a plugin first?** No. \`dsh\` ships \`@deepseek-ai/dsh-mcp-client\` as its own dependency, and the patch entry above resolves it from the profile's Node parent walk. The config entry is the whole job.

**Free tier OK?** Yes. Drop the \`Authorization\` header: ${freeKeylessCallsLabel()} calls a month without a key; a free key gives ${freeCallsLabel()} a month and ${freeDailyCallsLabel()} a day.

**One profile or all?** \`~/.dsh/profiles/<name>/cordis.patch.yml\` patches one. \`~/.dsh/cordis.patch.yml\` patches every profile.`,
            safe: `**Free tier OK?** Yes. ${freeKeylessCallsLabel()} calls a month without a key; a free key gives ${freeCallsLabel()} a month and ${freeDailyCallsLabel()} a day.`,
          },
        },
      },
      evidence: [
        {
          // github.com HTML is not reliably fetchable headless; the raw README on the default
          // branch (`master`) is the same document.
          claim: '@deepseek-ai/dsh-mcp-client',
          source: 'https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/master/packages/mcp/mcp-client/README.md',
          expect: ['serverName', 'streamable-http'],
        },
      ],
    },
    {
      slug: 'zai-api',
      displayName: 'Z.ai API',
      surfaceType: 'mcp-client',
      whatYouGet:
        'No app to install. Z.ai reaches AlgoVault server-side while it answers.',
      walkthroughSummary: 'Z.ai API &mdash; server-side, no client needed',
      routes: [
        {
          kind: 'command',
          text: 'server_label',
          source: 'https://docs.z.ai/guides/capabilities/mcp-call',
          card: 'Pass <code class="text-xs bg-navy-800 px-1 rounded">type: "mcp"</code> in the <code class="text-xs">tools</code> array on <code class="text-xs">chat/completions</code>',
          docs: `      <p>Z.ai dials the MCP server itself, so there is nothing to install locally. Declare AlgoVault as a tool on the request:</p>
      <div class="code-block bg-well border border-line rounded-lg p-4">
        <pre><code class="text-xs text-gray-300">{
  "model": "glm-4.6",
  "messages": [{"role": "user", "content": "Trade call for BTC on the 1h timeframe"}],
  "tools": [{
    "type": "mcp",
    "mcp": {
      "server_label": "algovault",
      "server_url": "https://api.algovault.com/mcp?src=docs",
      "headers": {"X-AlgoVault-Track-Token": "chan-docs"}
    }
  }]
}</code></pre>
      </div>
      <p><code class="text-xs bg-navy-800 px-1 rounded">server_label</code> is required. <code class="text-xs">transport_type</code> is optional and already defaults to <code class="text-xs">streamable-http</code>, so it is omitted above. Add <code class="text-xs">allowed_tools</code> to narrow the tool set.</p>`,
        },
      ],
      fullTutorialUrl: '',
      hasDedicatedPage: false,
      kind: 'api-level',
      source: 'https://docs.z.ai/guides/capabilities/mcp-call',
      verifiedAt: '2026-08-05',
      sourceLabel: 'Z.ai MCP-call docs',
      vendorName: { text: 'Z.AI', source: 'https://docs.z.ai/guides/capabilities/mcp-call' },
      formerNames: [],
      safeNote: '',
      routeCopy: { guideName: 'Z.ai' },
      evidence: [
        {
          claim: 'server_label',
          source: 'https://docs.z.ai/guides/capabilities/mcp-call',
          expect: ['server_label', 'server_url', 'transport_type', 'allowed_tools'],
        },
      ],
    },
    {
      slug: 'deepseek',
      displayName: 'DeepSeek',
      surfaceType: 'mcp-client',
      whatYouGet:
        'Bring your own model. DeepSeek does the thinking; your existing harness carries the AlgoVault tools.',
      walkthroughSummary: 'DeepSeek &mdash; bring your own model',
      routes: [
        {
          kind: 'command',
          text: 'ANTHROPIC_AUTH_TOKEN',
          source: 'https://api-docs.deepseek.com/guides/anthropic_api',
          card: 'Point Claude Code at <code class="text-xs bg-navy-800 px-1 rounded">https://api.deepseek.com/anthropic</code>, then add AlgoVault as usual',
          docs: `      <p>DeepSeek’s own harness connects to AlgoVault directly &mdash; see the <a class="text-mint-400 hover:underline" href="/integrations/deepseek-harness">DeepSeek Harness tutorial</a>. This row is the other path: keep the harness you already run and swap the model behind it. The DeepSeek API itself still exposes no MCP parameter, so the harness carries the tools.</p>
      <div class="code-block bg-well border border-line rounded-lg p-4">
        <pre><code class="text-xs text-gray-300">export ANTHROPIC_BASE_URL="https://api.deepseek.com/anthropic"
export ANTHROPIC_AUTH_TOKEN="$DEEPSEEK_API_KEY"

claude mcp add --transport http --scope project algovault \\
  "https://api.algovault.com/mcp?src=docs" \\
  --header "X-AlgoVault-Track-Token:chan-docs"</code></pre>
      </div>
      <p>Claude Code then runs against DeepSeek while AlgoVault stays connected exactly as it would otherwise. Verdicts are unchanged: they are computed on our side and handed back as JSON.</p>
      <p>Harnesses that speak the OpenAI protocol instead use the plain <code class="text-xs bg-navy-800 px-1 rounded">https://api.deepseek.com</code> base, not the <code class="text-xs">/anthropic</code> one shown here.</p>`,
        },
      ],
      fullTutorialUrl: '',
      hasDedicatedPage: false,
      kind: 'byo-model',
      source: 'https://api-docs.deepseek.com/guides/anthropic_api',
      verifiedAt: '2026-10-01',
      sourceLabel: 'DeepSeek Anthropic API',
      vendorName: { text: 'DeepSeek', source: 'https://api-docs.deepseek.com/guides/anthropic_api' },
      formerNames: [],
      safeNote: '',
      evidence: [
        {
          // Evidence is per CLAIM: this one lives on a different DeepSeek page than the row's source.
          // Trailing slash on both: the slash-less form redirects through a hop that answered 400
          // on 3 of 10 probes from the canary's host; the canonical form answered 200 on 20 of 20.
          claim: 'ANTHROPIC_AUTH_TOKEN',
          source: 'https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/',
          expect: ['api.deepseek.com/anthropic', 'ANTHROPIC_AUTH_TOKEN'],
        },
        {
          claim: 'The DeepSeek API itself still exposes no MCP parameter',
          source: 'https://api-docs.deepseek.com/guides/anthropic_api/',
          expect: ['mcp_servers Ignored'],
        },
      ],
    },
  ]),
};

export default MCP_CLIENTS;

