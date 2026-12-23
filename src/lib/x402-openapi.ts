/**
 * OPS-X402-OPENAPI-W1 — the OpenAPI 3.1 file served at `GET /openapi.json`.
 *
 * One `POST /x402/<tool>` for every public paid tool, projected from `BAZAAR_ROUTES`: the declarations
 * the 402 payment pages are built from, so a changed text, schema, example or host moves both. A tool
 * enters by itself, once its registry row is public and sold over x402. The file's own title and line,
 * and each tool's `title`, are words Mr.1 approved (ARC-PAID-CHANNELS P2, section 6).
 *
 * No price: the 402 states it. `tests/unit/x402-openapi.test.ts` holds this equal to the served pages.
 */
import { getFeature, publicToolNames } from './feature-registry.js';
import { PKG_VERSION } from './pkg-version.js';
import { BAZAAR_ROUTES, X402_HTTP_BASE, bazaarRouteDescription } from './x402-bazaar.js';

/** `tool` is a `BAZAAR_ROUTES` key, which can be an alias (`get_trade_signal`); the registry resolves it. */
export function isPublicPaidTool(tool: string): boolean {
  const feature = getFeature(tool);
  return feature !== undefined && feature.channels.httpX402 && publicToolNames().includes(feature.name);
}

export function buildX402OpenApi(): Record<string, unknown> {
  const paths: Record<string, unknown> = {};
  for (const [tool, spec] of Object.entries(BAZAAR_ROUTES)) {
    if (!isPublicPaidTool(tool)) continue;
    paths[`/x402/${tool}`] = {
      post: {
        operationId: tool,
        summary: spec.title,
        description: bazaarRouteDescription(tool),
        requestBody: {
          required: true,
          content: { 'application/json': { schema: spec.inputSchema, example: spec.example } },
        },
        responses: {
          200: { description: 'OK', content: { 'application/json': { example: spec.output.example } } },
          400: { description: 'Bad Request' },
          402: { description: 'Payment Required' },
        },
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'AlgoVault paid tools',
      description: 'Trade verdicts, market scans and pre-trade checks for crypto perpetual futures. Pay per call in USDC through x402, with no signup or API key. Read-only: places no orders and holds no funds.',
      version: PKG_VERSION,
    },
    servers: [{ url: X402_HTTP_BASE }],
    paths,
  };
}
