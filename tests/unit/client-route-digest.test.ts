/** OPS-CLIENT-ROUTE-AUTO-SWITCH-W1 — the digest line for a client on the safe line. */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatClientRoutes } from '../../src/lib/client-route-digest.js';
import MCP_CLIENTS from '../../src/lib/integrations-data/mcp-clients.js';
import { README_ONLY_MCP_CLIENT_ROWS } from '../../src/lib/integrations-data/readme-mcp-clients.js';
import type { RouteState } from '../../src/lib/integrations-data/types.js';

const client = (displayName: string, state: Partial<RouteState> = {}) => ({
  displayName,
  routeState: { state: 'safe', since: '2026-12-25', why: 'its page no longer has the command we print', by: 'nightly', ...state } as RouteState,
});

describe('formatClientRoutes', () => {
  it('says the approved sentence, word for word', () => {
    expect(formatClientRoutes([client('Cline')])).toEqual([
      'Client setup: Cline shows the safe line since 25 Dec (its page no longer has the command we print). Nothing to do. It switches back by itself when the page matches again.',
    ]);
  });

  it('has one line per client, in the order given, each with its own day and reason', () => {
    expect(formatClientRoutes([
      client('Kimi Code', { since: '2027-01-03', why: 'a planned one-day test' }),
      client('Codex', { state: 'ok' }),
      client('Cline', { since: '2026-11-30', why: 'its page is gone', sourceGone: true }),
    ]).map((l) => l.slice(0, l.indexOf(')') + 1))).toEqual([
      'Client setup: Kimi Code shows the safe line since 3 Jan (a planned one-day test)',
      'Client setup: Cline shows the safe line since 30 Nov (its page is gone)',
    ]);
  });

  it('is empty when no client is on the safe line, or only by hand', () => {
    expect(formatClientRoutes([])).toEqual([]);
    expect(formatClientRoutes([client('Cline', { state: 'ok' }), client('ZCode', { by: 'hand' })])).toEqual([]);
  });

  it('reads the clients as they ship: every one has a name and a state', () => {
    const shipped = [...MCP_CLIENTS.entries, ...README_ONLY_MCP_CLIENT_ROWS];
    expect(shipped.length).toBeGreaterThanOrEqual(13);
    const all = shipped.map((c) => ({ ...c, routeState: { ...client('x').routeState } }));
    expect(formatClientRoutes(all)).toHaveLength(shipped.length);
    expect(formatClientRoutes(shipped)).toHaveLength(
      shipped.filter((c) => c.routeState.state === 'safe' && c.routeState.by === 'nightly').length);
  });

  it('is in the digest, over both lists of clients, and an empty one adds no section', () => {
    const src = readFileSync(path.resolve(__dirname, '../../src/scripts/monitor.ts'), 'utf8');
    expect(src).toMatch(/const clientLines = formatClientRoutes\(\[\.\.\.MCP_CLIENTS\.entries, \.\.\.README_ONLY_MCP_CLIENT_ROWS\]\);\n\s+if \(clientLines\.length\) sections\.push\(clientLines\.join\('\\n'\)\);/);
  });
});
