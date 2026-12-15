/**
 * GROWTH-METER-EXACT-RANGE-W1 R2 — the caller's FULL address: read ONCE at ingress, then gone.
 *
 * Cloudflare masks CF-Connecting-IP to the /24 (measured 2026-07-29), and that mask STANDS for
 * metering and storage. Mr.1 2026-12-12 (P3 A) allows one in-memory check on top of it. Caddy sends
 * `X-AV-Edge-Client` = `a.b.c.d;h1;h2;h3`: X-Forwarded-For's LAST address in full, the one Cloudflare
 * appends, then the /24 of each earlier IPv4 hop, at most 3; anything else arrives as "-" (Caddyfile,
 * api block; GROWTH-METER-EXACT-CHAIN-W1). This middleware:
 *
 *   - deletes the header from `req.headers`, `req.headersDistinct` and `req.rawHeaders` (the MCP SDK
 *     builds its Headers from rawHeaders) under EVERY mode, so neither Caddy's value nor a client-sent
 *     copy reaches anything downstream;
 *   - trusts it ONLY on a request this wave's api block marked (review-1 F1): that handle appends
 *     `;av-edge` to X-Real-IP, which the api block overwrites in BASE and head alike, so a pre-wave
 *     Caddy — which passes a client's X-AV-Edge-Client through untouched — never marks a request, and
 *     its requests earn nothing. The other site blocks forward a client's own X-Real-IP, mark and all;
 *     caddy-edge-client.test.ts pins that none of them routes /mcp, the one route that reads
 *     `edgeExact` (review-2 F1). The mark counts only on the ONE X-Real-IP line Caddy sends, and is
 *     removed from every view under EVERY mode, so on the api host each later reader
 *     (/debug/client-ip included) sees X-Real-IP exactly as BASE Caddy sends it;
 *   - on a marked request, unless METER_PRINCIPAL=ip, keeps ONE yes/no — `chatgptExactMatch(value,
 *     clientIp(req))`: the address lies in a published ChatGPT prefix of the caller's own
 *     partly-covered /24, and no hop lies in that /24 — in a WeakMap keyed by the request, read back by
 *     the /mcp principal derivation via `edgeExact(req)`.
 *
 * Mounted directly after `refuseEncodedBodiesFromEnv()` and before every other app statement
 * (index.ts; ruling Q1, pinned by edge-client.test.ts): nothing ahead of it reads or logs a header.
 * It never logs, never writes, never throws: any failure is `false`, today's /24 bucket.
 */
import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import type { RequestHandler } from 'express';
import { clientIp } from './client-ip.js';
import { resolveMeterPrincipalMode } from './caller-principal.js';
import { chatgptExactMatch } from './platform-egress.js';

const HEADER = 'x-av-edge-client';
const REAL = 'x-real-ip';
/** What this wave's api final handle appends to X-Real-IP (Caddyfile; review-1 F1). */
const MARK = ';av-edge';
const EXACT = new WeakMap<object, true>();

/**
 * True iff the wire carries exactly ONE X-Real-IP line and it ends with the mark. Then the mark is
 * removed from rawHeaders and from both views, so X-Real-IP is what BASE Caddy sends.
 */
function unmark(req: IncomingMessage, headers: IncomingHttpHeaders | undefined, distinct: NodeJS.Dict<string[]> | undefined): boolean {
  let raw: string[];
  try { raw = req.rawHeaders; } catch { return false; }
  let at = -1;
  try {
    for (let i = 0; i + 1 < raw.length; i += 2) {
      if (String(raw[i]).toLowerCase() !== REAL) continue;
      if (at !== -1) return false; // a second line: never what Caddy sends
      at = i + 1;
    }
  } catch { return false; }
  const value = at === -1 ? undefined : raw[at];
  if (typeof value !== 'string' || !value.endsWith(MARK)) return false;
  const base = value.slice(0, -MARK.length);
  try { raw[at] = base; } catch { return false; }
  try { if (headers) headers[REAL] = base; } catch { /* that view is not writable */ }
  try { if (distinct) distinct[REAL] = [base]; } catch { /* idem */ }
  return true;
}

/** Remove the header from every view and the mark from X-Real-IP; return the header's value, if any, and the mark. */
function strip(req: IncomingMessage): { value: string | undefined; marked: boolean } {
  // Both views are lazy and cache over rawHeaders with a stored count: read them BEFORE touching
  // rawHeaders, or a view built later is half-built and its read throws (measured, node 24).
  let headers: IncomingHttpHeaders | undefined;
  let distinct: NodeJS.Dict<string[]> | undefined;
  try { headers = req.headers; } catch { /* no usable view: nothing to read there */ }
  try { distinct = req.headersDistinct; } catch { /* no usable view: nothing to strip there */ }
  const marked = unmark(req, headers, distinct);
  let value: unknown;
  try {
    if (headers) {
      value = headers[HEADER];
      delete headers[HEADER];
    }
  } catch { /* nothing to read there */ }
  try { if (distinct) delete distinct[HEADER]; } catch { /* nothing to strip there */ }
  try {
    const raw = req.rawHeaders;
    for (let i = raw.length - 2; i >= 0; i -= 2) {
      if (String(raw[i]).toLowerCase() === HEADER) raw.splice(i, 2);
    }
  } catch { /* nothing to strip there */ }
  return { value: typeof value === 'string' ? value : undefined, marked };
}

/** The middleware. The mode is resolved once, at mount, by the ONE resolver. */
export function stripEdgeClient(env: NodeJS.ProcessEnv = process.env): RequestHandler {
  const derive = resolveMeterPrincipalMode(env) !== 'ip';
  return (req, _res, next) => {
    const { value, marked } = strip(req);
    if (derive && marked && value !== undefined) {
      try {
        if (chatgptExactMatch(value, clientIp(req))) EXACT.set(req, true);
      } catch { /* false: today's /24 bucket */ }
    }
    next();
  };
}

/** True iff THIS request's address passed the check at ingress. Anything else, including a request never seen, is false. */
export function edgeExact(req: object): boolean {
  return EXACT.get(req) === true;
}
