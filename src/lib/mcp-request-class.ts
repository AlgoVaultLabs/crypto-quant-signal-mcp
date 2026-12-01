/**
 * mcp-request-class.ts — OPS-AUDIT-REMEDIATION-HIGH-W3 CH1 (SEC-01). ONE classification of a `/mcp` body.
 *
 * THE BUG CLASS. Payment was classified once per HTTP REQUEST while the transport dispatches once per
 * JSON-RPC MESSAGE. The route read the called tool off a single object, so a JSON array read as "no
 * tool", took the unbound x402 grant, and the SDK then dispatched every element under that one grant:
 * one $0.01 proof bought 1,014 priced results (vault audits/SECURITY-AUDIT-MONTHLY-W3, verdict V1).
 * Two readers of one body disagreed about how many calls it held.
 *
 * THE GENERATOR. The route classifies the parsed body ONCE, here, into:
 *   - `single`  — one JSON-RPC message (a POST whose body is a JSON object);
 *   - `batch`   — a JSON array, of ANY length (1 and 0 included);
 *   - `invalid` — nothing to classify (GET/DELETE, or a POST body that is not an object or an array).
 *     It is handed to the SDK unchanged, which answers it with its own error or its 405.
 * The route REFUSES `batch` before it resolves a license (`refuseMcpBatch`), so from that line on one
 * HTTP request is one JSON-RPC message by construction. Only the payment path projects from this value
 * instead of re-reading the body: the license, the x402 PAYMENT_REQUIRED result and the settle
 * decision. The two `/mcp` limiters never see it: they are `rateLimit` middleware mounted on `/mcp` in
 * `src/index.ts`, they run before the route and count HTTP requests, so one request counts as one
 * message (a refused batch counts once).
 *
 * WHY REFUSE, NOT SPLIT. MCP 2025-06-18 removed JSON-RPC batching from the protocol, and the SDK still
 * accepts arrays of up to 100 messages (`MAX_BATCH_SIZE`, 1.32.2), so its cap does not close the class.
 * Splitting would need a per-element license, quota debit, claim and settle — four derivations to keep
 * in lockstep. Refusing makes the class unrepresentable.
 *
 * A guard on a live serving path REFUSES, it never throws: HTTP 400 and the JSON-RPC 2.0 batch-level
 * Invalid Request (`-32600`, `id: null`).
 */
import type { Response } from 'express';

export type McpRequestKind = 'single' | 'batch' | 'invalid';

export interface McpRequestClass {
  readonly kind: McpRequestKind;
  /** The JSON-RPC method of a `single` message; null otherwise. */
  readonly method: string | null;
  /** `params.name` of a `single` `tools/call`; null otherwise. */
  readonly tool: string | null;
  /** `params.arguments.timeframe` of that call, when it is a string; null otherwise. */
  readonly timeframe: string | null;
  /** `params.arguments.exchange` of that call, when it is a string; null otherwise. */
  readonly exchange: string | null;
  /** The raw JSON-RPC `id` of a `single` message (undefined for a notification); undefined otherwise. */
  readonly id: unknown;
  /** The `single` message itself, for telemetry readers that take the envelope; null otherwise. */
  readonly message: Readonly<Record<string, unknown>> | null;
  /** The element count of a `batch`; 0 otherwise. */
  readonly batchLength: number;
}

function record(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

/** Classify a parsed `/mcp` request body. Pure; reads nothing but its two arguments. */
export function classifyMcpRequest(httpMethod: string | undefined, body: unknown): McpRequestClass {
  const none = { method: null, tool: null, timeframe: null, exchange: null, id: undefined, message: null } as const;
  if (httpMethod !== 'POST') return Object.freeze({ kind: 'invalid', ...none, batchLength: 0 });
  if (Array.isArray(body)) return Object.freeze({ kind: 'batch', ...none, batchLength: body.length });
  const message = record(body);
  if (!message) return Object.freeze({ kind: 'invalid', ...none, batchLength: 0 });

  const method = str(message.method);
  const params = record(message.params);
  const tool = method === 'tools/call' ? str(params?.name) : null;
  const args = tool !== null ? record(params?.arguments) : null;
  return Object.freeze({
    kind: 'single',
    method,
    tool,
    timeframe: str(args?.timeframe),
    exchange: str(args?.exchange),
    id: message.id,
    message,
    batchLength: 0,
  });
}

/** The JSON-RPC code of a refused batch: Invalid Request (JSON-RPC 2.0 §5.1). */
export const MCP_BATCH_REFUSAL_CODE = -32600;
/** The HTTP status of a refused batch. */
export const MCP_BATCH_REFUSAL_HTTP_STATUS = 400;
export const MCP_BATCH_REFUSAL_MESSAGE =
  'Invalid Request: JSON-RPC batching is not supported on this server. Send one JSON-RPC message per HTTP request.';

/** The refusal body: one batch-level error response, `id: null` (JSON-RPC 2.0 §6). */
export function mcpBatchRefusalBody(): { jsonrpc: '2.0'; id: null; error: { code: number; message: string } } {
  return { jsonrpc: '2.0', id: null, error: { code: MCP_BATCH_REFUSAL_CODE, message: MCP_BATCH_REFUSAL_MESSAGE } };
}

/**
 * The `/mcp` seam. Returns true when it refused the request and wrote the response (the route must
 * return at once); false for anything that is not a batch. Called on the line after the classification,
 * before `resolveLicense`: a refused batch is never verified, claimed, dispatched, metered or settled.
 * It still counts once against the `/mcp` limiters, which run before the route.
 */
export function refuseMcpBatch(rc: McpRequestClass, res: Response): boolean {
  if (rc.kind !== 'batch') return false;
  console.warn(`[mcp] refused a JSON-RPC batch of ${rc.batchLength} message(s): HTTP ${MCP_BATCH_REFUSAL_HTTP_STATUS} + ${MCP_BATCH_REFUSAL_CODE}`);
  res.status(MCP_BATCH_REFUSAL_HTTP_STATUS).json(mcpBatchRefusalBody());
  return true;
}
