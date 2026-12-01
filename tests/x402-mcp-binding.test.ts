/**
 * OPS-X402-MCP-PRICE-BINDING-W1 (X402-01 MCP surface) — tool-bound resolveLicense.
 *
 * The MCP `/mcp` `tools/call` path serves priced tools to ALL tiers gated only by
 * quota; the x402 payment is a per-call SETTLE that grants the higher `x402` tier.
 * The bug: `resolveLicense(headers)` verified the proof FLATTENED (no tool), so a
 * $0.01 scan_funding_arb proof granted `tier:'x402'` for a $0.02 get_trade_signal
 * call (50% underpay), and one proof replayed across N pre-settle calls.
 *
 * These tests drive the tool-bound `resolveLicense(headers, {tool, timeframe})`
 * directly with `./x402.js` + `./x402-idempotency-store.js` mocked, so they assert
 * the GRANT-vs-DOWNGRADE decision deterministically (no facilitator, no DB):
 *   - cross-tool / premium-timeframe underpay → downgrade (no x402 grant, no settle)
 *   - correct exact / over-price proof → grant x402 + carry the claimed settlement
 *   - the omitted-tool path (/api/chat, webhook authz) ignores the proof: no verify, no
 *     claim, no grant (OPS-AUDIT-REMEDIATION-HIGH-W3 CH1 deleted the unbound grant, SEC-01);
 *     the REST route's `deferBind` verifies per tool and grants nothing
 *   - the downgrade carries the right `reason` (cross_tool vs insufficient)
 *
 * They FAIL against the pre-fix flattened code (which always granted x402 on any
 * valid proof and never produced an `x402Downgrade`).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');

// ── Controllable mocks for the x402 primitives + idempotency store ──
// resolveLicense calls: isX402Configured(), verifyX402Payment(headers, tool?),
// paymentMatchesToolRoute(settlement, tool, tf), classifyToolRouteMismatch(...),
// and (idempotency) extractPaymentNonce(payload) + tryClaimPayment(nonce, ...).

const mockState = {
  verifyValid: true,
  /** what paymentMatchesToolRoute returns */
  bindOk: true,
  /** what classifyToolRouteMismatch returns when bind fails */
  classify: 'insufficient' as 'ok' | 'cross_tool' | 'insufficient',
  /** what tryClaimPayment returns (true = first use, false = replay/db-error) */
  claimOk: true,
  /** captured args for assertions */
  lastVerifyTool: undefined as string | undefined,
  verifyCalls: 0,
  claimCalls: 0,
  /** Stripe validations + free-key store reads: every way a bearer can be resolved */
  bearerLookups: 0,
};

vi.mock('../src/lib/x402.js', () => ({
  isX402Configured: () => true,
  verifyX402Payment: async (_headers: unknown, tool?: string) => {
    mockState.verifyCalls += 1;
    mockState.lastVerifyTool = tool;
    return mockState.verifyValid
      ? { valid: true, payer: '0xPAYER', _settlement: { paymentPayload: { payload: { authorization: { nonce: '0xNONCE' } } }, requirements: { amount: '20000', asset: 'A', network: 'N', payTo: 'P' } } }
      : { valid: false };
  },
  paymentMatchesToolRoute: () => mockState.bindOk,
  classifyToolRouteMismatch: () => mockState.classify,
}));

// OPS-X402-RAIL-DERIVE-FROM-NETWORK-W1: spread the ORIGINAL rather than enumerating exports.
// The prior factory listed them by hand with a note to "keep this in step with the store's
// exports" — an instruction no gate enforces, so adding `railForRequirement` landed it as
// `undefined` and every test here died inside `bindAndClaimX402`. Fix the FIXTURE, not the code
// (napkin, 2026-08-04): the store's PURE helpers should be the REAL ones anyway — only
// `tryClaimPayment` needs stubbing, because only it touches the DB.
vi.mock('../src/lib/x402-idempotency-store.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/x402-idempotency-store.js')>()),
  extractPaymentNonce: (payload: unknown) =>
    (payload as { payload?: { authorization?: { nonce?: string } } })?.payload?.authorization?.nonce,
  // OPS-X402-WALLET-ATTRIBUTION-W1: license.ts now also extracts the payer wallet (additive).
  extractPayerWallet: (payload: unknown) =>
    (payload as { payload?: { authorization?: { from?: string } } })?.payload?.authorization?.from,
  tryClaimPayment: async () => {
    mockState.claimCalls += 1;
    return mockState.claimOk;
  },
}));

// Stripe must not be hit on the downgrade-to-free path (no auth header → no call),
// but mock it defensively so an accidental call can't reach the network.
vi.mock('../src/lib/stripe.js', () => ({
  validateApiKey: async () => {
    mockState.bearerLookups += 1;
    return { valid: false };
  },
}));
// The other way a bearer resolves: an `av_free_` key reads the free-key store (a DB round trip).
vi.mock('../src/lib/free-keys-store.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/free-keys-store.js')>()),
  lookupFreeKey: async () => {
    mockState.bearerLookups += 1;
    return null;
  },
}));

let license: typeof import('../src/lib/license.js');

beforeEach(async () => {
  mockState.verifyValid = true;
  mockState.bindOk = true;
  mockState.classify = 'insufficient';
  mockState.claimOk = true;
  mockState.lastVerifyTool = undefined;
  mockState.verifyCalls = 0;
  mockState.claimCalls = 0;
  mockState.bearerLookups = 0;
  vi.resetModules();
  license = await import('../src/lib/license.js');
});

afterEach(() => {
  vi.clearAllMocks();
});

const HEADERS = { 'x-payment': 'present' };

describe('resolveLicense({tool}) — per-tool verify binding', () => {
  it('passes the called tool into verifyX402Payment (per-tool match, not flattened)', async () => {
    await license.resolveLicense(HEADERS, { tool: 'get_trade_signal', timeframe: '4h' });
    expect(mockState.lastVerifyTool).toBe('get_trade_signal');
  });

  // OPS-AUDIT-REMEDIATION-HIGH-W3 CH1 (SEC-01): this asserted the UNBOUND grant — any verified
  // proof, no tool named, tier x402, never claimed — which is what a JSON-RPC batch and /api/chat
  // took. It is deleted: with no priced tool the proof is ignored.
  it('omitted tool → the proof is ignored: no verify, no claim, no grant, no downgrade field', async () => {
    const res = await license.resolveLicense(HEADERS); // /api/chat, webhook authz — no priced tool
    expect(mockState.verifyCalls).toBe(0);
    expect(mockState.claimCalls).toBe(0);
    expect(res.x402Downgrade).toBeUndefined();
    expect(res.license.tier).not.toBe('x402');
    expect(res.license.tier).toBe('free'); // the caller's ordinary tier (no auth header here)
    expect(res.pendingSettlement).toBeUndefined(); // nothing for anyone to settle
  });

  it('deferBind (the REST route) → per-tool verify, no claim, no grant: the proof comes back unbound', async () => {
    const res = await license.resolveLicense(HEADERS, { tool: 'get_trade_signal', deferBind: true });
    expect(mockState.verifyCalls).toBe(1);
    expect(mockState.lastVerifyTool).toBe('get_trade_signal');
    expect(mockState.claimCalls).toBe(0); // the route claims through bindAndClaimX402 after validating
    expect(res.pendingSettlement).toBeDefined();
    expect('license' in res, 'a verify-only call returns no license to serve under').toBe(false);
    expect('x402Downgrade' in res).toBe(false);
  });
});

// OPS-AUDIT-REMEDIATION-HIGH-W3 review 1 F2: the verify-only call resolved the caller's bearer — a
// Stripe validation or a free-key DB read, possibly an INDETERMINATE event — for a license the REST
// route threw away. It now returns the verified settlement and nothing else.
describe('the verify-only path never resolves the bearer', () => {
  for (const key of ['av_live_' + 'a'.repeat(24), 'av_free_' + 'b'.repeat(24)]) {
    it(`x-payment + authorization (${key.slice(0, 8)}…) with {tool, deferBind:true} → 0 bearer lookups`, async () => {
      const res = await license.resolveLicense(
        { 'x-payment': 'present', authorization: `Bearer ${key}` },
        { tool: 'get_trade_signal', deferBind: true },
      );
      expect(mockState.bearerLookups).toBe(0);
      expect(mockState.verifyCalls).toBe(1);
      expect(mockState.claimCalls).toBe(0);
      expect(res.pendingSettlement).toBeDefined();
    });
  }

  it('the counter is live: the same headers on the binding path DO resolve the bearer when the proof is refused', async () => {
    mockState.bindOk = false;
    const res = await license.resolveLicense(
      { 'x-payment': 'present', authorization: `Bearer av_live_${'a'.repeat(24)}` },
      { tool: 'get_trade_signal', timeframe: '4h' },
    );
    expect(res.x402Downgrade).toBeDefined();
    expect(mockState.bearerLookups).toBe(1);
  });

  it('verifyX402Payment keeps ONE call site in src/**', () => {
    const files = execFileSync('git', ['ls-files', 'src'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(100); // the corpus is the real tree, not an empty listing
    const sites = files.flatMap((f) => {
      const code = readFileSync(join(ROOT, f), 'utf8').replace(/(^|[^:])\/\/[^\n]*/g, '$1 ').replace(/\/\*[\s\S]*?\*\//g, ' ');
      return (code.match(/(?<!function )verifyX402Payment\(/g) ?? []).map(() => f);
    });
    expect(sites).toEqual(['src/lib/license.ts']);
  });
});

describe('correct proof → grant x402 + settle (unchanged)', () => {
  it('exact/over-price proof for the called tool → tier x402 + pendingSettlement, claimed once', async () => {
    mockState.bindOk = true;
    mockState.claimOk = true;
    const res = await license.resolveLicense(HEADERS, { tool: 'get_trade_signal', timeframe: '4h' });
    expect(res.license.tier).toBe('x402');
    expect(res.pendingSettlement).toBeDefined(); // settle will fire on this
    expect(res.x402Downgrade).toBeUndefined();
    expect(mockState.claimCalls).toBe(1); // claimed BEFORE grant
  });
});

describe('cross-tool / premium underpay → downgrade (no grant, no settle)', () => {
  it('binding floor fails (cross-tool) → free tier, NO pendingSettlement, reason cross_tool', async () => {
    mockState.bindOk = false;
    mockState.classify = 'cross_tool';
    const res = await license.resolveLicense(HEADERS, { tool: 'get_trade_signal', timeframe: '4h' });
    expect(res.license.tier).toBe('free'); // fell through (no auth header)
    expect(res.pendingSettlement).toBeUndefined(); // ← cleared → settleX402Async no-ops → NO charge
    expect(res.x402Downgrade?.reason).toBe('cross_tool');
    expect(mockState.claimCalls).toBe(0); // claim NOT taken when binding fails
  });

  it('premium-timeframe underpay (identity ok, amount low) → reason insufficient, no settle', async () => {
    mockState.bindOk = false;
    mockState.classify = 'insufficient';
    const res = await license.resolveLicense(HEADERS, { tool: 'get_trade_signal', timeframe: '1m' });
    expect(res.license.tier).toBe('free');
    expect(res.pendingSettlement).toBeUndefined();
    expect(res.x402Downgrade?.reason).toBe('insufficient');
    expect(mockState.claimCalls).toBe(0);
  });
});

describe('free tool / no-proof unaffected', () => {
  it('a non-priced tool name is never passed to the bound path by resolveLicense itself', async () => {
    // resolveLicense binds whatever tool it is GIVEN; the /mcp handler only passes a
    // tool for HTTP_TOOLS (priced). With no proof present, downgrade never triggers.
    mockState.verifyValid = false;
    const res = await license.resolveLicense(HEADERS, { tool: 'get_trade_signal', timeframe: '4h' });
    expect(res.license.tier).toBe('free'); // no valid proof → plain free, no downgrade field
    expect(res.x402Downgrade).toBeUndefined();
    expect(res.pendingSettlement).toBeUndefined();
  });

  it('no x-payment / invalid proof on the bound path → plain free (no settle, no downgrade)', async () => {
    mockState.verifyValid = false;
    const res = await license.resolveLicense({}, { tool: 'get_trade_signal' });
    expect(res.license.tier).toBe('free');
    expect(res.x402Downgrade).toBeUndefined();
    expect(mockState.claimCalls).toBe(0);
  });
});
