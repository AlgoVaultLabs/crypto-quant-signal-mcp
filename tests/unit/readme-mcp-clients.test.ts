/**
 * LANDING-MCP-CLIENTS-CLAIMS-W1 CH2 (R14) — README.md's "MCP clients" table is generated from
 * MCP_CLIENTS, never hand-typed.
 *
 * THE BUG CLASS. The table was a hand-maintained twin of the SoT, outside every generated block,
 * and had drifted three ways at once: Claude's retired Settings → Connectors menu, a Claude Code
 * command without `--transport http`, and Cursor's old `~/.cursor/config.json`. Nothing bound it,
 * so nothing failed. It is now rendered by renderReadmeMcpClientsTable() into the
 * <!-- MCP_CLIENTS_README_TABLE:start/end --> region by scripts/build_readme_mcp_clients.mjs.
 *
 * WHAT THIS PINS: the region equals the renderer's output (lockstep) · the row order is the one the
 * table has always had · every README-only row carries a reason · each client's name and step are the
 * ratified ones (LANDING-CLIENT-SETUP-ROUTES-W1), read from the row in the state that prints them, so
 * a client that is switched to the safe line needs no edit here · README URLs stay bare · the renderer
 * refuses a broken order instead of emitting a partial table · the writer's own verdicts.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { projectReadmeOnlyRow, withRouteState } from '../../src/lib/integrations-data/client-routes.js';
import MCP_CLIENTS from '../../src/lib/integrations-data/mcp-clients.js';
import { README_CELLS, README_MCP_CLIENT_ORDER, README_ONLY_MCP_CLIENT_ROWS } from '../../src/lib/integrations-data/readme-mcp-clients.js';
import { renderReadmeMcpClientsTable } from '../../src/lib/integrations-data/render.js';

const REPO = join(__dirname, '..', '..');
const README = readFileSync(join(REPO, 'README.md'), 'utf8');
const START = '<!-- MCP_CLIENTS_README_TABLE:start -->';
const END = '<!-- MCP_CLIENTS_README_TABLE:end -->';
const region = () => README.slice(README.indexOf(START) + START.length, README.indexOf(END));
/** One client's two cells in a state, whatever the record says today. */
const cells = (key: string, state: 'ok' | 'safe'): { client: string; cell: string } | undefined => {
  const at = { state, since: '2026-12-22', why: 'test', by: 'hand' } as const;
  const row = MCP_CLIENTS.entries.find((e) => e.slug === key);
  if (row) return withRouteState(row, at).readme;
  const only = README_ONLY_MCP_CLIENT_ROWS.find((r) => r.key === key);
  return only && projectReadmeOnlyRow(only, at);
};
const table = () => renderReadmeMcpClientsTable(MCP_CLIENTS, README_MCP_CLIENT_ORDER, README_ONLY_MCP_CLIENT_ROWS);

describe('the README region is the renderer output (lockstep)', () => {
  it('carries exactly one marker pair, start before end', () => {
    expect(README.split(START).length - 1).toBe(1);
    expect(README.split(END).length - 1).toBe(1);
    expect(README.indexOf(START)).toBeLessThan(README.indexOf(END));
  });

  it('the region deep-equals renderReadmeMcpClientsTable()', () => {
    expect(region()).toBe(`\n${table()}\n`);
  });

  it('the generated table is not empty — header, separator and every declared row', () => {
    expect(table().split('\n').length).toBe(2 + README_MCP_CLIENT_ORDER.length);
  });
});

describe('order and README-only rows', () => {
  it('keeps the order the table has always had', () => {
    expect([...README_MCP_CLIENT_ORDER]).toEqual(['claude-desktop', 'claude-code', 'cursor', 'cline', 'codex', 'windsurf', 'continue', 'any-other']);
    const clients = region().split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Client')).map((l) => l.split(' | ')[0].slice(2));
    expect(clients).toEqual(['**Claude Desktop**', '**Claude Code** (CLI)', '**Grok Build** (formerly Cursor)', '**Cline**', '**Codex** (OpenAI CLI)', '**Devin Desktop** (formerly Windsurf)', '**Continue.dev**', 'Any other MCP-spec-compliant client']);
  });

  it('every README-only row carries a reason', () => {
    for (const r of README_ONLY_MCP_CLIENT_ROWS) expect(r.reason.trim().length, r.key).toBeGreaterThan(20);
  });

  it('README-only rows print the ratified steps', () => {
    expect(cells('windsurf', 'ok')?.cell).toBe('`~/.config/devin/mcp_config.json` → `mcpServers.algovault` → `"url": "https://api.algovault.com/mcp"`, `"transport": "http"`');
    expect(cells('continue', 'ok')?.cell).toBe('`config.yaml` → `mcpServers: [{ name: algovault, type: streamable-http, url: "https://api.algovault.com/mcp" }]`');
    expect(cells('any-other', 'ok')?.cell).toBe('Configure the Streamable HTTP transport with URL `https://api.algovault.com/mcp`');
  });
});

describe('every README step is attached to its row by slug', () => {
  it('each MCP_CLIENTS row with a README step carries exactly README_CELLS[slug]', () => {
    for (const e of MCP_CLIENTS.entries) {
      expect(e.readmeCell, e.slug).toBe(README_CELLS[e.slug]);
      expect(!!e.readme, e.slug).toBe(!!README_CELLS[e.slug]);
    }
    expect(Object.keys(README_CELLS).every((k) => MCP_CLIENTS.entries.some((e) => e.slug === k))).toBe(true);
  });
});

describe('R14 — the ratified cells', () => {
  it('prints the ratified steps', () => {
    expect(cells('claude-desktop', 'safe')?.cell).toBe("Remote MCP server: `https://api.algovault.com/mcp` · [Anthropic's guide](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)");
    expect(cells('claude-desktop', 'ok')?.cell).toMatch(/^\[Add to Claude\]\(https:\/\/claude\.ai\/customize\/connectors\?/);
    expect(cells('claude-code', 'ok')?.cell).toBe('`claude mcp add --transport http crypto-quant-signal https://api.algovault.com/mcp`');
    expect(cells('cursor', 'ok')?.cell).toBe('`~/.cursor/mcp.json` → `mcpServers` block → `url: "https://api.algovault.com/mcp"`');
    expect(cells('cline', 'ok')?.cell).toBe('`cline mcp add algovault https://api.algovault.com/mcp --transport http --yes`, or `cline_mcp_settings.json` → `"type": "streamableHttp"` + the URL');
    expect(region()).not.toMatch(/→ Connectors|claude mcp add crypto-quant-signal https|~\/\.cursor\/config\.json/);
  });

  it('README URLs stay bare — a ?src tag outranks Referer and would launder registry traffic', () => {
    expect(region()).not.toContain('src=');
    for (const key of README_MCP_CLIENT_ORDER) for (const state of ['ok', 'safe'] as const) expect(cells(key, state)?.cell, key).not.toMatch(/src(=|%3D)/);
  });
});

describe('the renderer refuses a broken order rather than emit a partial table', () => {
  const only = README_ONLY_MCP_CLIENT_ROWS;
  it.each([
    ['a duplicated key', [...README_MCP_CLIENT_ORDER, 'codex'], only],
    ['an unknown key', [...README_MCP_CLIENT_ORDER, 'nonesuch'], only],
    ['a missing key', README_MCP_CLIENT_ORDER.filter((k) => k !== 'cursor'), only],
    ['a README-only row with no reason', README_MCP_CLIENT_ORDER, only.map((r) => (r.key === 'windsurf' ? { ...r, reason: ' ' } : r))],
  ])('throws on %s', (_name, order, readmeOnly) => {
    expect(() => renderReadmeMcpClientsTable(MCP_CLIENTS, order as string[], readmeOnly as typeof only)).toThrow();
  });
});

describe('the writer (scripts/build_readme_mcp_clients.mjs)', () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [join(REPO, 'scripts', 'build_readme_mcp_clients.mjs'), ...args], { encoding: 'utf8', cwd: REPO });

  it('--check reads IN_SYNC on the committed README, with one terminal token', () => {
    const r = run('--check');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.match(/README_MCP_CLIENTS_VERDICT=/g)).toHaveLength(1);
    expect(r.stdout).toContain('README_MCP_CLIENTS_VERDICT=IN_SYNC');
  });

  it('--self-test proves IN_SYNC, DRIFT and INDETERMINATE in both directions', () => {
    const r = run('--self-test');
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('README_MCP_CLIENTS_SELFTEST=PASS');
  });
});
