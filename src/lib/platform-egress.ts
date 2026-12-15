/**
 * GROWTH-AGENT-SIGNIN-OAUTH-W1 CH1 — the ONE declaration of a platform's published egress.
 *
 * Anthropic publishes the range its hosted MCP connector (Claude apps) calls out from:
 * `160.79.104.0/21`, IPv4 only — the docs list no IPv6 range (endpoint-truth F1). Every consumer
 * projects from `ANTHROPIC_EGRESS_CIDRS`: `stepup-readout.py` builds its pool set A from
 * `anthropicEgressNetworks()` in-container, and the CH3 challenge asks `isAnthropicEgressIp` /
 * `isAnthropicEgressHash`. Before this module the readout carried its own `160.79.104..111` loop.
 *
 * The edge hands us IPv4 callers /24-masked (Cloudflare masks CF-Connecting-IP upstream, see
 * `analytics.ts`), so a request_log `ip_hash` is `hashIp(<a.b.c.0>)`: set A is the hashes of the
 * /24 network addresses inside each declared range.
 */
import net from 'node:net';
import { hashIp } from './analytics.js';
// GROWTH-METER-PRINCIPAL-W1 R1.1 — openai.com/chatgpt-connectors.json as fetched, plus `fetched_at`.
// Imported (not read by path) so `tsc` emits it beside this module in dist/, where the readout's
// in-container probe requires this module. Never fetched at request time.
import chatgptConnectors from './egress-data/chatgpt-connectors.json';

export const ANTHROPIC_EGRESS_CIDRS: readonly string[] = ['160.79.104.0/21'];

function v4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, o) => acc * 256 + Number(o), 0);
}

function intToV4(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

function parseCidr(cidr: string): { base: number; bits: number } {
  const [addr, bitsRaw] = cidr.split('/');
  const bits = Number(bitsRaw);
  const size = 2 ** (32 - bits);
  return { base: Math.floor(v4ToInt(addr) / size) * size, bits };
}

/** The IPv4 inside an IPv4 or IPv4-mapped IPv6 string, else null. Pure IPv6 is never in the range. */
function asV4(ip: string): string | null {
  const v = ip.trim().replace(/^::ffff:/i, '');
  return net.isIPv4(v) ? v : null;
}

/** True iff `ip` is an IPv4 address inside a declared Anthropic egress range. IPv6 → false. */
export function isAnthropicEgressIp(ip: string | null | undefined): boolean {
  if (!ip) return false;
  const v4 = asV4(ip);
  if (!v4) return false;
  const n = v4ToInt(v4);
  return ANTHROPIC_EGRESS_CIDRS.some((c) => {
    const { base, bits } = parseCidr(c);
    return n >= base && n < base + 2 ** (32 - bits);
  });
}

/** The /24 network addresses (`a.b.c.0`) the declared ranges cover — the form the edge delivers. */
export function anthropicEgressNetworks(): string[] {
  const out: string[] = [];
  for (const c of ANTHROPIC_EGRESS_CIDRS) {
    const { base, bits } = parseCidr(c);
    const span = bits >= 24 ? 1 : 2 ** (24 - bits);
    for (let i = 0; i < span; i++) out.push(intToV4(base + i * 256));
  }
  return out;
}

/**
 * True iff `hash` (a stored `ip_hash` / anonymous `session_id`) is one of set A. Refuses, never
 * throws: without a usable ip-hash key nothing can be matched, so the answer is false — the
 * caller's undecided path, which is today's behaviour.
 */
export function isAnthropicEgressHash(hash: string | null | undefined): boolean {
  if (!hash) return false;
  try {
    return anthropicEgressNetworks().some((n) => hashIp(n) === hash);
  } catch {
    return false;
  }
}

// ── GROWTH-METER-PRINCIPAL-W1 — OpenAI's published ChatGPT connector egress ─────────────────────
//
// MATCHED PER /24, because the /24 is all the edge hands us (see the header): a caller's /24 is
//   `whole`   — it lies inside ONE published prefix of length ≤ 24, so every address in it is OpenAI's;
//   `partial` — only smaller prefixes (/25–/32) fall inside it, so the masked address cannot tell an
//               OpenAI caller from its neighbours on that /24;
//   `none`    — no published prefix touches it. IPv6 is never matched: the file publishes IPv4 only.
//   `exact`   — never returned here: `caller-principal.ts` records it for a `partial` /24 whose caller's
//               FULL address, checked once at ingress (`chatgptExactMatch` below), lies in a published prefix.
// Platform trust is granted on `whole` (Plan-Mode ruling Q4) or `exact` (GROWTH-METER-EXACT-RANGE-W1);
// `caller-principal.ts` decides. The tables are built once, in ONE pass over the snapshot, and `whole`
// wins whatever order the prefixes arrive in.
export type EgressMatch = 'whole' | 'partial' | 'exact' | 'none';

const { by24: CHATGPT_EGRESS_BY_24, inside24: CHATGPT_PREFIXES_IN_24 } = (() => {
  const by24 = new Map<number, 'whole' | 'partial'>();
  // The published prefixes LONGER than /24, keyed by the one /24 that holds each.
  const inside24 = new Map<number, Array<{ base: number; size: number }>>();
  for (const { ipv4Prefix } of chatgptConnectors.prefixes) {
    const { base, bits } = parseCidr(ipv4Prefix);
    if (bits <= 24) {
      for (let i = 0; i < 2 ** (24 - bits); i++) by24.set(base + i * 256, 'whole');
    } else {
      const net24 = base - (base % 256);
      if (by24.get(net24) !== 'whole') by24.set(net24, 'partial');
      inside24.set(net24, [...(inside24.get(net24) ?? []), { base, size: 2 ** (32 - bits) }]);
    }
  }
  return {
    by24: by24 as ReadonlyMap<number, 'whole' | 'partial'>,
    inside24: inside24 as ReadonlyMap<number, ReadonlyArray<{ readonly base: number; readonly size: number }>>,
  };
})();

/** How the caller's /24 sits in the ChatGPT snapshot. Absent, IPv6 or unparseable → `none`. */
export function chatgptEgressMatch(ip: string | null | undefined): EgressMatch {
  if (!ip) return 'none';
  const v4 = asV4(ip);
  if (!v4) return 'none';
  const n = v4ToInt(v4);
  return CHATGPT_EGRESS_BY_24.get(n - (n % 256)) ?? 'none';
}

// ── GROWTH-METER-EXACT-RANGE-W1 — the ONE in-memory check on a caller's full address ────────────
//
// The /24 mask stands for metering and storage. Mr.1 2026-12-12 (P3 A) allows one check on top of it:
// on a `partial` /24, the full address Caddy hands over at ingress (`edge-client.ts`: read once, then
// stripped, never stored, logged or forwarded) is tested against the published prefixes in that /24.
//
// GROWTH-METER-EXACT-CHAIN-W1: that address is X-Forwarded-For's LAST element, and a client may send hops
// of its own before it (ChatGPT's connector appears to). Cloudflare always writes the caller's address
// into that header, so wherever it is not the last element, it is a hop in the caller's own /24. Caddy
// therefore sends the /24 of each earlier hop too, and one in the caller's own /24 refuses: no order of
// the chain trusts a forged last address (proved over every position in caddy-edge-client.test.ts).

/** Four decimal octets 0–255, no leading zero, no sign, no space — one dotted quad and nothing else. */
const CANONICAL_V4 = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
/** Three such octets: the /24 of an earlier hop. */
const CANONICAL_24 = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){2}$/;

/**
 * `edgeValue` is what Caddy sends: `a.b.c.d;h1;h2;h3` — the last address, then the /24 (`a.b.c`) of each
 * earlier hop, empty where there is none or it is no IPv4 address — or `a.b.c.d` alone, the form of the
 * Caddyfile before GROWTH-METER-EXACT-CHAIN-W1 (live until its install, and again after its rollback).
 *
 * True iff ALL hold: the address is a canonical dotted-quad IPv4 (IPv6, IPv4-mapped IPv6, a list, `-`
 * or a stray space → false); it shares its /24 with `maskedIp`, the address the edge delivered
 * (`clientIp(req)`); that /24 is `partial`; the address lies inside a published prefix in it; and every
 * hop is empty or the /24 of somebody else. Any other number of fields → false.
 * Never throws: anything unexpected is false, the caller's /24 bucket of today.
 */
export function chatgptExactMatch(edgeValue: string | null | undefined, maskedIp: string | null | undefined): boolean {
  try {
    if (typeof edgeValue !== 'string' || typeof maskedIp !== 'string') return false;
    const [edgeIp, ...hops] = edgeValue.split(';');
    if ((hops.length !== 0 && hops.length !== 3) || !CANONICAL_V4.test(edgeIp)) return false;
    const masked = asV4(maskedIp);
    if (!masked) return false;
    const edge = v4ToInt(edgeIp);
    const net24 = edge - (edge % 256);
    const m = v4ToInt(masked);
    if (m - (m % 256) !== net24 || CHATGPT_EGRESS_BY_24.get(net24) !== 'partial') return false;
    if (hops.some((hop) => hop !== '' && (!CANONICAL_24.test(hop) || v4ToInt(`${hop}.0`) === net24))) return false;
    return (CHATGPT_PREFIXES_IN_24.get(net24) ?? []).some(({ base, size }) => edge >= base && edge < base + size);
  } catch {
    return false;
  }
}

/** What the boot line prints and the R1.1 test pins. */
export function chatgptEgressSnapshot(): { prefixes: number; creationTime: string; fetchedAt: string } {
  return {
    prefixes: chatgptConnectors.prefixes.length,
    creationTime: chatgptConnectors.creationTime,
    fetchedAt: chatgptConnectors.fetched_at,
  };
}
