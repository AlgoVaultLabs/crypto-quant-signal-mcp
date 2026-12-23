/**
 * Forward-stability + compliance canary for BAZAAR_ROUTES descriptions.
 * (X402-BAZAAR-R4-TDQS-W1 — recommended by audits/x402-bazaar-discoverability-2026-06-30.md)
 *
 * The CDP x402 Bazaar resource descriptions are public, agent-facing copy AND the master
 * discovery-rank lever (TDQS). This canary makes four regressions STRUCTURALLY IMPOSSIBLE on
 * every current AND future BAZAAR_ROUTES entry (it iterates the live object, so a newly-added
 * tool is covered automatically — no per-tool maintenance):
 *   1. a hardcoded venue/asset/market COUNT (drift-prone the instant we promote a venue — the
 *      reason the old "17 derivatives venues" copy was de-counted to "major CEX and perp-DEX venues"),
 *   2. advice / recommendation framing (compliance: AlgoVault returns read-only signals, never advice),
 *   3. an internal identifier (wave-ID / outcome WR / Phase-E) leaking into public copy,
 *   4. a text over Coinbase's limit (OPS-X402-COINBASE-TEXT-LIMIT-W1): its facilitator refuses to verify or settle any
 *      payment whose `resource.description` is longer than BAZAAR_DESCRIPTION_MAX, so one long text stops a tool's sales.
 *      tests/x402-http-routes.test.ts holds the served payment pages, the paid alias included, to the same limit.
 *
 * A bare param domain like "0–100" / "top-N" / "1–100" is NOT a volatile count: the regex is
 * scoped to <number><unit> where unit is a capability count we would grow over time.
 */
import { describe, it, expect } from 'vitest';
import { BAZAAR_ROUTES, BAZAAR_DESCRIPTION_MAX } from '../src/lib/x402-bazaar.js';

const VOLATILE_COUNT = /\b\d+\+?\s*(derivatives\s+)?(venues?|exchanges?|assets?|markets?)\b/i;
const WINRATE = /\b\d{2}(\.\d+)?\s*%/;
const ADVICE = /\b(advice|recommend|recommendation|portfolio|managed|fund-management|guarantee|should\s+(buy|sell))\b/i;
const INTERNAL_ID = /(\bW\d+\b|OPS-|outcome_return|outcome_price|Phase-?E\b|outcome\s+wr)/i;

/** Within the limit both ways: Coinbase documents characters, and a text of N bytes never has more than N of them. */
const withinLimit = (text: string): boolean =>
  text.length <= BAZAAR_DESCRIPTION_MAX && Buffer.byteLength(text, 'utf8') <= BAZAAR_DESCRIPTION_MAX;
const sizeOf = (text: string): string => `${text.length} characters, ${Buffer.byteLength(text, 'utf8')} bytes`;

describe('BAZAAR_ROUTES descriptions — forward-stability + compliance canary', () => {
  const entries = Object.entries(BAZAAR_ROUTES);

  it('covers every declared route (>=6)', () => {
    expect(entries.length).toBeGreaterThanOrEqual(6);
  });

  it('the length check passes 500 and refuses 501, in characters and in bytes', () => {
    expect(BAZAAR_DESCRIPTION_MAX).toBe(500);
    expect(withinLimit('a'.repeat(500))).toBe(true);
    expect(withinLimit('a'.repeat(501))).toBe(false);
    expect(withinLimit('–'.repeat(167))).toBe(false); // 167 characters, 501 bytes
  });

  for (const [name, spec] of entries) {
    const desc = spec.description;

    it(`${name}: within Coinbase's length limit`, () => {
      expect(withinLimit(desc), `${name}: ${sizeOf(desc)}, limit ${BAZAAR_DESCRIPTION_MAX}`).toBe(true);
    });

    it(`${name}: no hardcoded venue/asset/market count (forward-stability)`, () => {
      expect(VOLATILE_COUNT.test(desc), `volatile count in ${name}: "${desc.match(VOLATILE_COUNT)?.[0]}"`).toBe(false);
      expect(WINRATE.test(desc), `baked win-rate % in ${name}: "${desc.match(WINRATE)?.[0]}"`).toBe(false);
    });

    it(`${name}: no advice/recommendation framing (compliance)`, () => {
      expect(ADVICE.test(desc), `advice token in ${name}: "${desc.match(ADVICE)?.[0]}"`).toBe(false);
    });

    it(`${name}: no internal identifier leak`, () => {
      expect(INTERNAL_ID.test(desc), `internal identifier in ${name}: "${desc.match(INTERNAL_ID)?.[0]}"`).toBe(false);
    });
  }
});
