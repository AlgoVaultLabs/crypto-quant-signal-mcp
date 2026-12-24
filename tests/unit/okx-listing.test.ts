/**
 * OPS-A2MCP-PAYMENT-PAGE-W1 CH1 — one source for the records that list us on okx.ai.
 *
 * The fixture is a byte copy of the file Mr.1 approved. Price and address come from the registry and the inputs from the
 * schema a call is held to, so a change to one of them turns this file red until the record is approved again.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { okxA2mcpTools } from '../../src/lib/okx-a2mcp-config.js';
import { okxHttpTool, okxListing, type OkxListing } from '../../src/lib/okx-listing.js';
import { BAZAAR_ROUTES } from '../../src/lib/x402-bazaar.js';
import { validateToolInput, type HttpTool } from '../../src/lib/x402-http-routes.js';

const APPROVED: OkxListing[] = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/okx-listing-entries.json'), 'utf8'));
const toolOf = (record: OkxListing) => record.endpoint.split('/').pop()!;
const TOOLS = okxA2mcpTools();

/** OKX's rules for a record, one name per broken rule. Characters are counted as OKX counts them, not as UTF-16 units. */
function broken(record: OkxListing): string[] {
  const { serviceType, serviceName, serviceDescription, fee, endpoint, reqType, method, inputSchema, reqExample } = record;
  const length = (text: string) => [...text].length;
  const properties = (inputSchema as { properties?: object }).properties ?? {};
  let example: unknown;
  try { example = JSON.parse(reqExample); } catch { /* stays undefined */ }
  const url = URL.canParse(endpoint) ? new URL(endpoint) : null;
  const rules: Record<string, boolean> = {
    type: serviceType === 'A2MCP' && reqType === 'HTTP' && method === 'POST',
    name: length(serviceName) >= 5 && length(serviceName) <= 100,
    text: length(serviceDescription) > 0 && length(serviceDescription) < 1_000,
    fee: /^\d+(\.\d{1,6})?$/.test(fee),
    endpoint: url?.protocol === 'https:' && length(endpoint) <= 512,
    schema: inputSchema.type === 'object' && Object.keys(properties).length > 0,
    example: JSON.stringify(example) === reqExample && reqExample !== '{}',
    accepted: validateToolInput(okxHttpTool(toolOf(record)) as HttpTool, example, {}).ok,
  };
  return Object.keys(rules).filter((rule) => !rules[rule]);
}

describe('AC1.1 — the record is what Mr.1 approved', () => {
  it('every tool sold on okx.ai has approved words', () => {
    expect(TOOLS.filter((tool) => !okxListing(tool)), 'sold on okx.ai without an approved name and text').toEqual([]);
  });

  it('the approved file holds the tools sold there, no more and no fewer', () => {
    expect(APPROVED.map(toolOf).sort()).toEqual([...TOOLS].sort());
  });

  it.each(APPROVED.map((record) => [toolOf(record), record] as const))('%s equals its approved record', (tool, record) => {
    expect(okxListing(tool)).toEqual(record);
  });

  it('the inputs are the schema a call is held to, not a copy of it', () => {
    for (const tool of TOOLS) expect(okxListing(tool)!.inputSchema, tool).toBe(BAZAAR_ROUTES[okxHttpTool(tool)!]!.inputSchema);
  });

  it('a tool not sold on okx.ai has no record', () => {
    for (const other of ['get_equity_call', 'get_support_resistance_zones', 'not_a_tool', 'constructor']) expect(okxListing(other), other).toBeUndefined();
  });
});

describe("AC1.2 — OKX's limits", () => {
  it.each(TOOLS)('%s keeps every one', (tool) => {
    expect(broken(okxListing(tool)!)).toEqual([]);
  });

  it('each limit is seen when it is broken, and holds at its edge', () => {
    const good = okxListing('get_trade_call')!;
    const path512 = (length: number) => `https://api.algovault.com/${'a'.repeat(length - 'https://api.algovault.com//get_trade_call'.length)}/get_trade_call`;
    const cases: Array<[Partial<Record<keyof OkxListing, unknown>>, string[]]> = [
      [{ serviceName: 'Read' }, ['name']], [{ serviceName: 'Reads' }, []],
      [{ serviceName: 'x'.repeat(100) }, []], [{ serviceName: 'x'.repeat(101) }, ['name']],
      [{ serviceDescription: 'x'.repeat(999) }, []], [{ serviceDescription: 'x'.repeat(1_000) }, ['text']], [{ serviceDescription: '' }, ['text']],
      [{ fee: '0.000001' }, []], [{ fee: '0.0000001' }, ['fee']], [{ fee: '1e-7' }, ['fee']], [{ fee: '$0.02' }, ['fee']],
      [{ endpoint: path512(512) }, []], [{ endpoint: path512(513) }, ['endpoint']],
      [{ endpoint: good.endpoint.replace('https', 'http') }, ['endpoint']],
      [{ inputSchema: {} }, ['schema']], [{ inputSchema: { type: 'object', properties: {}, required: [] } }, ['schema']],
      [{ reqExample: '{ "coin": "BTC" }' }, ['example']], [{ reqExample: '{}' }, ['example', 'accepted']],
      [{ reqExample: '{"coin":"BTC","leverage":3}' }, ['accepted']],
      [{ method: 'GET' }, ['type']],
    ];
    for (const [change, expected] of cases) expect(broken({ ...good, ...change } as OkxListing), JSON.stringify(change).slice(0, 90)).toEqual(expected);
  });
});
