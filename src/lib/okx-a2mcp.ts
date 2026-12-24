/**
 * okx-a2mcp.ts — OKX.AI A2MCP settlement channel (OKX-AI-FIRST-MOVER-W1).
 *
 * ADDITIVE X-Layer x402 acceptance path that lets AlgoVault list its paid signal suite on
 * okx.ai's A2MCP marketplace. Mirrors `x402-facilitator.ts`: env → config → a PURE
 * selection (the unit-test seam) → construct. Ships DARK behind the `OKX_AI_ENABLED`
 * two-flag firewall; Stub-first, so the wave ships regardless of OKX production readiness.
 *
 * RAIL (ratified by Mr.1 2026-06-30 — see vault audits/OKX-AI-FIRST-MOVER-endpoint-truth.md §9):
 * standard x402 `exact` (EIP-3009) on X Layer (`eip155:196`), settled by the OKX MANAGED
 * facilitator (`OKXFacilitatorClient`, `feePayer=true` → OKX pays gas + KYT; NO self-run OKB
 * settler wallet). Token = USDT0 `0x779Ded0c…3736` (EIP-3009 verified on-chain 2026-06-30:
 * `authorizationState()`→0, `name()`="USD₮0", 6-dec). The Base/USDC rail
 * (`x402.ts` / `x402-bazaar.ts` / `x402-http-routes.ts`) is UNTOUCHED — this is a separate,
 * additive channel; only `callCoreHandler` + `HTTP_TOOLS` are REUSED (tool-output parity).
 *
 * TWO-FLAG FIREWALL:
 *   - outer `OKX_AI_ENABLED` ∈ {true,false} (default false). false → `mountOkxA2mcpRoutes`
 *     returns [] → routes never register → prod is byte-identical; flip = instant rollback.
 *   - inner per-tool `channels.a2mcp` in the registry → decides WHICH tools are listed
 *     (the listed set DERIVES from the registry via `okxA2mcpTools()` — no hardcoded list).
 * STUB-FIRST: `OKX_AI_ENABLED=true` but OKX creds / payTo absent → `StubOkxA2mcpProvider`
 *   ([STUB] 402 + [STUB] receipt; the wave's tested surface).
 *
 * LEDGER (OPS-A2MCP-SETTLEMENT-RECORDING-W1): every payment this rail settles is one row in
 * `processed_x402_payments`, rail `xlayer-usdt0`, written by the after-settle hook in
 * `buildOkxHttpResourceServer`. Stub mode settles nothing and writes no payment.
 *
 * CHECK LOG (OPS-A2MCP-PRE-TRADE-CHECK-W1): a served `pre_trade_check` is one `pre_trade_checks` row, as on
 * Base, under the wallet whose payment OKX verified. It is written before the settle, so a settle that then
 * fails and OKX's free sampling call each leave one.
 */
import express, { type Express, type Request, type Response } from 'express';
import {
  XLAYER_NETWORK,
  XLAYER_USDT0,
  XLAYER_USDT0_DECIMALS,
  XLAYER_USDT0_EIP712_NAME,
  A2MCP_PREFIX,
  okxA2mcpTools,
  okxA2mcpPriceUsdt0,
  resolveOkxA2mcpConfig,
  selectOkxA2mcp,
} from './okx-a2mcp-config.js';
import type { OkxA2mcpEnv, OkxA2mcpMode, ResolvedOkxA2mcp } from './okx-a2mcp-config.js';
import { HTTP_TOOLS, validateToolInput, tolerantJson, type HttpTool } from './x402-http-routes.js';
import { callTool } from './tool-call-pipeline.js';
import type { LicenseInfo } from '../types.js';
import { markServed, markDark } from './rail-served-state.js';
import { createRailDispatcher, hasVerifiedPayment, normalizeRailPath, type RailMountTimers } from './rail-mount.js';
import {
  TOOL_UNATTRIBUTED, extractPayerWallet, extractPaymentNonce, railForRequirement, recordRailPayment,
} from './x402-idempotency-store.js';
import { isOperatorWallet } from './x402-operator-wallets.js';
// OKX managed facilitator (HMAC-signed verify/settle → web3.okx.com). Live path only —
// constructed lazily inside mountLive(), so importing this module is side-effect-free.
import { OKXFacilitatorClient } from '@okxweb3/x402-core';
import { decodePaymentSignatureHeader } from '@okxweb3/x402-core/http';
import {
  x402ResourceServer, x402HTTPResourceServer, type HTTPTransportContext, type SettleResultContext,
} from '@okxweb3/x402-core/server';
import { registerExactEvmScheme } from '@okxweb3/x402-evm/exact/server';
import { ExpressAdapter, paymentMiddlewareFromHTTPServer } from '@okxweb3/x402-express';

// ─────────────────────── extracted PURE config (FUNNEL-FIX-AGENT-X402-NUDGE-W1) ───────────────────────
// The X-Layer constants + env→config→selection + the registry-derived listed set + the price now
// live in the LEAF module `okx-a2mcp-config.ts` — so the SDK-free x402 nudge (`x402-nudge.ts`) can
// import `selectOkxA2mcp`/`okxA2mcpTools`/constants WITHOUT dragging this module's @okxweb3 SDK +
// `x402-http-routes` graph (which imports every tool handler → a consumer init cycle). Re-exported
// here verbatim so existing importers (index.ts, the okx test) are byte-unchanged. The boot path
// (`buildOkxHttpResourceServer`/`registerExactEvmScheme`/`mountLive`) is UNTOUCHED.
export {
  XLAYER_NETWORK,
  XLAYER_USDT0,
  XLAYER_USDT0_DECIMALS,
  XLAYER_USDT0_EIP712_NAME,
  OKX_FACILITATOR_DEFAULT_URL,
  A2MCP_PREFIX,
  okxA2mcpTools,
  okxA2mcpPriceUsdt0,
  resolveOkxA2mcpConfig,
  selectOkxA2mcp,
} from './okx-a2mcp-config.js';
export type { OkxA2mcpEnv, OkxA2mcpConfig, OkxA2mcpMode, ResolvedOkxA2mcp } from './okx-a2mcp-config.js';

// ─────────────────────── provider interface + Stub (the tested surface) ───────────────────────
export interface OkxChallenge {
  status: number;
  headerName: string;
  header: string;
  body: unknown;
}
export interface OkxSettleReceipt {
  settled: boolean;
  mode: OkxA2mcpMode;
  tx?: string;
  reason?: string;
}

/** The settlement provider contract (OKXPaymentInterface). Both Stub + Live conform. */
export interface OkxA2mcpProvider {
  readonly mode: OkxA2mcpMode;
  /** Build the x402-v2 402 challenge (eip155:196 / USDT0 / price / payTo) for a tool. */
  buildChallenge(tool: string): OkxChallenge;
  /** Verify + settle an inbound payment. Stub returns a synthetic [STUB] receipt. */
  settle(tool: string, headers: Record<string, string | undefined>): Promise<OkxSettleReceipt>;
}

/** x402 tier for a paid caller (identical to what resolveLicense returns on a paid x402 call). */
const X402_LICENSE: LicenseInfo = { tier: 'x402', key: null, outcome: 'RESOLVED' };

/** Build a realistic x402-v2 402 body for an X Layer / USDT0 route (marker-tagged for stub). */
function buildXLayer402Body(tool: string, payTo: string, stub: boolean): Record<string, unknown> {
  const atomic = String(Math.round(okxA2mcpPriceUsdt0(tool) * 10 ** XLAYER_USDT0_DECIMALS));
  return {
    x402Version: 2,
    error: 'Payment Required',
    ...(stub ? { _stub: true } : {}),
    resource: {
      url: `https://api.algovault.com${A2MCP_PREFIX}/${tool}`,
      description: `${stub ? '[STUB] ' : ''}${tool} — AlgoVault signal lookup (okx.ai A2MCP)`,
      mimeType: 'application/json',
    },
    accepts: [
      {
        scheme: 'exact',
        network: XLAYER_NETWORK,
        maxAmountRequired: atomic,
        asset: XLAYER_USDT0,
        payTo,
        maxTimeoutSeconds: 300,
        extra: { name: XLAYER_USDT0_EIP712_NAME },
      },
    ],
  };
}

/**
 * Realistic [STUB] provider — no network, no creds. This is the DEFAULT dark behavior
 * (OKX_AI_ENABLED=true but unprovisioned) and the wave's unit-tested surface.
 */
export class StubOkxA2mcpProvider implements OkxA2mcpProvider {
  readonly mode = 'stub' as const;
  constructor(private readonly payTo: string = '0xSTUB000000000000000000000000000000000000') {}

  buildChallenge(tool: string): OkxChallenge {
    const body = buildXLayer402Body(tool, this.payTo, true);
    return {
      status: 402,
      headerName: 'PAYMENT-REQUIRED',
      header: Buffer.from(JSON.stringify(body)).toString('base64'),
      body,
    };
  }

  async settle(_tool: string, headers: Record<string, string | undefined>): Promise<OkxSettleReceipt> {
    const paid = Boolean(headers['x-payment'] || headers['payment-signature']);
    if (!paid) return { settled: false, mode: 'stub', reason: 'payment_required' };
    return { settled: true, mode: 'stub', tx: `0xSTUB${'0'.repeat(59)}` };
  }
}

// ─────────────────────── mount (the effect boundary) ───────────────────────
/**
 * a2mcp routes reuse the SAME core handlers as the Base x402 routes (output parity). The
 * canonical `get_trade_call` maps to the `get_trade_signal` handler (the HTTP_TOOLS keying,
 * per Cowork A2 2026-05-29); every other a2mcp tool is its own HTTP_TOOLS entry.
 */
function toHttpTool(tool: string): HttpTool | undefined {
  const alias = tool === 'get_trade_call' ? 'get_trade_signal' : tool;
  return (HTTP_TOOLS as readonly string[]).includes(alias) ? (alias as HttpTool) : undefined;
}

/**
 * Mount the okx.ai A2MCP X-Layer routes on the Express app — ONLY when OKX_AI_ENABLED=true.
 * Async because the LIVE path pre-initializes the x402 resource server (validates the scheme
 * config + syncs the facilitator) before mounting. **Boot-safe:** any LIVE-mount failure is
 * caught → a2mcp stays DARK, the app never crash-loops (the two-flag firewall's intent; an
 * uncaught async init throw crash-looped prod once — OKX-AI-FIRST-MOVER incident 2026-07-01).
 * Returns the mounted paths ([] when off / stub-empty / live-failed → prod byte-identical).
 *
 * OPS-A2MCP-SERVED-TRUTH-W1 R1: every outcome is REPORTED to `rail-served-state` — served (with
 * its mode) when routes were returned, dark with the reason otherwise. The caught live-mount
 * failure used to be visible only as one boot-log line; consumers (the x402 nudge) read the env
 * predicate instead and kept advertising routes that 404.
 */
export async function mountOkxA2mcpRoutes(
  app: Express,
  env: OkxA2mcpEnv = process.env,
  deps: { timers?: RailMountTimers } = {},
): Promise<string[]> {
  const resolved = selectOkxA2mcp(resolveOkxA2mcpConfig(env));
  if (!resolved.active) {
    markDark('a2mcp', 'off (OKX_AI_ENABLED not true)');
    return [];
  }
  const tools = okxA2mcpTools();
  if (resolved.mode === 'live') {
    // CH2-A (A2): the LIVE served-state is owned by rail-mount — dark (503 + X-Rail-State) until
    // the facilitator initialises, served once it does, retried with backoff in between. This
    // catch is only for a SYNCHRONOUS mount fault (it never sees an init failure any more).
    let mounted: string[];
    try {
      mounted = await mountLive(app, tools, resolved, deps.timers);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[okx-a2mcp] LIVE mount failed — leaving a2mcp DARK (app boot unaffected):', msg);
      markDark('a2mcp', `live-mount failed: ${msg}`);
      return [];
    }
    if (mounted.length === 0) markDark('a2mcp', 'live-empty (no a2mcp tool resolved to an HTTP route)');
    return mounted;
  }
  console.warn(
    '[STUB] OKX_AI_ENABLED=true but OKX_API_KEY/OKX_SECRET_KEY/OKX_PASSPHRASE/OKX_A2MCP_PAYTO missing — ' +
      'mounting [STUB] a2mcp routes (no real settlement). Provision creds + payTo to go live.',
  );
  const mounted = mountStub(app, tools, new StubOkxA2mcpProvider());
  reportMounted('stub', mounted);
  return mounted;
}

/** Report a completed mount: served with its mode when it produced routes, dark when empty. */
function reportMounted(mode: OkxA2mcpMode, mounted: string[]): void {
  if (mounted.length > 0) markServed('a2mcp', { mode, routes: mounted.length });
  else markDark('a2mcp', `${mode}-empty (no a2mcp tool resolved to an HTTP route)`);
}

/** Dark [STUB] routes: GET → [STUB] 402; POST with any payment header → run the core handler. */
function mountStub(app: Express, tools: string[], provider: StubOkxA2mcpProvider): string[] {
  const mounted: string[] = [];
  for (const tool of tools) {
    const ht = toHttpTool(tool);
    if (!ht) continue;
    const route = `${A2MCP_PREFIX}/${tool}`;
    app.get(route, (_req: Request, res: Response) => {
      const c = provider.buildChallenge(tool);
      res.setHeader(c.headerName, c.header);
      res.status(c.status).json(c.body);
    });
    app.post(route, tolerantJson, async (req: Request, res: Response) => {
      try {
        const receipt = await provider.settle(tool, req.headers as Record<string, string | undefined>);
        if (!receipt.settled) {
          const c = provider.buildChallenge(tool);
          res.setHeader(c.headerName, c.header);
          res.status(c.status).json(c.body);
          return;
        }
        const gate = validateToolInput(ht, req.body, req.headers as Record<string, string | string[] | undefined>);
        if (!gate.ok) {
          const rej = gate.rejection;
          const dropped = rej.kind === 'dropped_body';
          console.warn(
            `[a2mcp] ${dropped ? 'dropped-body' : 'input-validation'} REJECT for ${route} ` +
            `content-type=${JSON.stringify(req.headers['content-type'] ?? null)} ` +
            `body-keys=${rej.rawBodyKeys} ` +
            `detail=${JSON.stringify(dropped ? rej.reason : rej.errors.slice(0, 3))}`,
          );
          res.status(400).json(dropped
            ? {
              error: 'invalid_content_type',
              code: 'OKX_A2MCP_INVALID_CONTENT_TYPE',
              message: `The request body could not be read: ${rej.reason}`,
              suggested_fix: 'Send the body as JSON under a single `content-type: application/json` header, then retry.',
            }
            : {
              error: 'invalid_input',
              code: 'OKX_A2MCP_INVALID_INPUT',
              details: rej.errors,
              suggested_fix: `Body must satisfy the published JSON Schema for ${ht}.`,
            });
          return;
        }
        // ARCH-MCP-CALL-PIPELINE-W1 CH2: the ONE tool-call path (Q-PIPE-3 deferred: no `request_log` row on
        // this rail). No request context: a stub payment is never verified, so it names no payer.
        const outcome = await callTool({ tool: ht, input: gate.input, channel: 'a2mcp', license: X402_LICENSE });
        if (!outcome.ok) {
          if (outcome.kind === 'refused') { res.status(outcome.http.status).json(outcome.payload); return; }
          throw outcome.error;
        }
        res.setHeader(
          'PAYMENT-RESPONSE',
          Buffer.from(JSON.stringify({ status: 'settled', _stub: true, transaction: receipt.tx })).toString('base64'),
        );
        res.json(outcome.result);
      } catch (err: unknown) {
        if (!res.headersSent) {
          res.status(500).json({ error: 'internal_error', code: 'OKX_A2MCP_STUB_ERROR', message: err instanceof Error ? err.message : 'handler failed' });
        }
      }
    });
    mounted.push(route);
  }
  return mounted;
}

/** OKX's word that a settle was a Sampling Call: answered free, no money moved (UA §7.7). */
function isSamplingSettle(settle: unknown): boolean {
  const r = settle as { sampling?: unknown; extensions?: { sampling?: unknown } } | null | undefined;
  return r?.sampling === true || r?.extensions?.sampling === true;
}

/** The tool name the Base route stores, read from the ROUTE that was paid, in any spelling its matcher accepts. */
function paidTool(transportContext: unknown, tools: string[]): string {
  const path = normalizeRailPath((transportContext as HTTPTransportContext | undefined)?.request?.path ?? '').toLowerCase();
  const tool = tools.find((t) => path === `${A2MCP_PREFIX}/${t}`);
  return (tool && toHttpTool(tool)) || TOOL_UNATTRIBUTED;
}

/**
 * One settled okx.ai payment → one row in `processed_x402_payments`. (OPS-A2MCP-SETTLEMENT-RECORDING-W1)
 *
 * The settle answer is read in the order the SDK reads it to decide what to serve. `pending`, and a
 * `timeout` that names its transaction, are payments OKX has not confirmed: CLAIMED_PENDING, with the
 * reference that can confirm them. Sampling, a failure and a timeout without a transaction moved nothing
 * we can name, so they are not rows.
 *
 * NEVER REJECTS. The whole body is inside the `try`, because the SDK awaits its hooks inside the settle:
 * an error here would turn a paid call into a 402. A write that fails is one log line. The payment itself
 * is still on the channel's own record, where `x402-channel-record` finds what the ledger lacks.
 */
async function recordOkxSettle(settle: SettleResultContext, tools: string[]): Promise<void> {
  let rail = '';
  let tool = '';
  try {
    const { paymentPayload, requirements, result, transportContext } = settle;
    const unconfirmed = result.status === 'pending' || (result.status === 'timeout' && !!result.transaction);
    const moved = result.status === 'success' || (result.success === true && result.status !== 'timeout');
    if (isSamplingSettle(result) || !(unconfirmed || moved)) return;

    rail = railForRequirement(requirements);
    tool = paidTool(transportContext, tools);
    const nonce = extractPaymentNonce(paymentPayload);
    const payerWallet = extractPayerWallet(paymentPayload);
    if (!nonce || !payerWallet) throw new Error('the payment payload names no payer or no nonce');
    await recordRailPayment({
      nonce,
      payerWallet,
      tool,
      amount: String(requirements.amount),
      rail,
      state: unconfirmed ? 'CLAIMED_PENDING' : isOperatorWallet(payerWallet) ? 'OPERATOR' : 'SETTLED',
      settlementRef: result.transaction,
    });
  } catch (err: unknown) {
    const line = { rail, tool, transaction: settle.result?.transaction, error: err instanceof Error ? err.message : String(err) };
    console.error(`[okx-a2mcp] X402_LEDGER_WRITE_FAILED ${JSON.stringify(line)}`);
  }
}

/**
 * Build the x402 HTTP resource server for the a2mcp routes. **Registers the `exact` EVM scheme
 * for X Layer** — the step whose omission threw `RouteConfigurationError: No scheme
 * implementation registered for "exact" on network "eip155:196"` and crash-looped the server
 * (OKX-AI-FIRST-MOVER incident 2026-07-01). Exported so the boot-test can `initialize()` it with
 * a fake facilitator and prove it no longer throws. `facilitator` is any `FacilitatorClient`.
 * **Registers the after-settle hook** that writes each payment to the ledger.
 */
export function buildOkxHttpResourceServer(
  facilitator: ConstructorParameters<typeof x402ResourceServer>[0],
  tools: string[],
  payTo: string,
): x402HTTPResourceServer {
  const server = new x402ResourceServer(facilitator);
  registerExactEvmScheme(server, { networks: [XLAYER_NETWORK] });
  // Started, never awaited: the SDK awaits this hook before it answers, and the buyer has paid.
  server.onAfterSettle(async (settle) => { void recordOkxSettle(settle, tools); });
  const routes: ConstructorParameters<typeof x402HTTPResourceServer>[1] = {};
  for (const tool of tools) {
    if (!toHttpTool(tool)) continue;
    routes[`POST ${A2MCP_PREFIX}/${tool}`] = {
      accepts: [
        {
          scheme: 'exact',
          network: XLAYER_NETWORK,
          payTo,
          // Money (string) — ExactEvmScheme's MoneyParser resolves the USDT0 AssetAmount for eip155:196.
          price: String(okxA2mcpPriceUsdt0(tool)),
          maxTimeoutSeconds: 300,
          extra: { asset: XLAYER_USDT0, name: XLAYER_USDT0_EIP712_NAME },
        },
      ],
      description: `${tool} — AlgoVault signal lookup (okx.ai A2MCP)`,
      mimeType: 'application/json',
    };
  }
  return new x402HTTPResourceServer(server, routes);
}

/** The four facilitator calls the x402 resource server makes. */
type OkxFacilitatorLike = Pick<OKXFacilitatorClient, 'verify' | 'settle' | 'getSupported' | 'getSettleStatus'>;

/**
 * How long one settle-status read may take. After a settle that timed out the SDK keeps asking for 5 seconds, but it
 * looks at the clock only between reads, so a read that never answers would hold the buyer's response for good. A
 * rejected read is "no answer yet" to it: two fit, and the last one ends 8 seconds in at the latest.
 */
export const SETTLE_STATUS_READ_LIMIT_MS = 3_000;

/**
 * CH2-A (A3) — SAMPLING-AWARE SETTLE (okx.ai User Agreement §7.7). OKX sends "Sampling Calls"
 * through its facilitator: the settle response carries `sampling: true` and reports the payment as
 * NOT settled, and the provider must answer for free. In `@okxweb3/x402-core@0.1.0` a 200 with
 * `success: false` goes to `processSettlement`'s failure branch, which DISCARDS the buffered tool
 * output and answers 402 — and `onSettleFailure` hooks run only on a thrown error and never see the
 * settle body. So the recognition has to sit in the facilitator itself (F8).
 *
 * `verify` and `getSupported` pass through. So does `getSettleStatus`, for `SETTLE_STATUS_READ_LIMIT_MS` at most: the
 * SDK asks it whether a settle that timed out went through after all; without it that buyer pays and gets a 402.
 * `settle` calls the inner client; when the response carries `sampling === true` at the top level or under
 * `extensions.sampling`, it is returned with `success: true` so the buffered output is served, and
 * counted. Every other failure stays a failure. The first sampling settle is logged once, with the
 * response's KEY NAMES only.
 * LIVE-UNVERIFIED until OKX sends a real sampling call: the flag's location is taken from the UA.
 */
export class SamplingAwareFacilitator implements OkxFacilitatorLike {
  private samplingSettles = 0;

  constructor(
    private readonly inner: OkxFacilitatorLike,
    private readonly statusReadLimitMs: number = SETTLE_STATUS_READ_LIMIT_MS,
  ) {}

  getSupported(): ReturnType<OkxFacilitatorLike['getSupported']> {
    return this.inner.getSupported();
  }

  verify(...args: Parameters<OkxFacilitatorLike['verify']>): ReturnType<OkxFacilitatorLike['verify']> {
    return this.inner.verify(...args);
  }

  async getSettleStatus(
    ...args: Parameters<OkxFacilitatorLike['getSettleStatus']>
  ): Promise<Awaited<ReturnType<OkxFacilitatorLike['getSettleStatus']>>> {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`no settle status within ${this.statusReadLimitMs} ms`)), this.statusReadLimitMs);
    });
    try {
      return await Promise.race([this.inner.getSettleStatus(...args), limit]);
    } finally {
      clearTimeout(timer);
    }
  }

  async settle(...args: Parameters<OkxFacilitatorLike['settle']>): Promise<Awaited<ReturnType<OkxFacilitatorLike['settle']>>> {
    const res = await this.inner.settle(...args);
    if (isSamplingSettle(res)) {
      this.samplingSettles++;
      if (this.samplingSettles === 1) {
        console.log(`[okx-a2mcp] sampling settle (okx.ai UA §7.7) — served free; response keys: ${Object.keys(res).join(',')}`);
      }
      return { ...res, success: true };
    }
    return res;
  }

  /** Sampling settles answered free by this instance (observability). */
  samplingCount(): number {
    return this.samplingSettles;
  }
}

/**
 * The wallet that paid for a request `hasVerifiedPayment` accepted: the `from` of the header the OKX middleware
 * verified, read through the same adapter (the SDK never attaches the payment to the request). `undefined` when it
 * names no address: the call is served all the same.
 */
function verifiedPayer(req: Request): string | undefined {
  try {
    const header = new ExpressAdapter(req).getHeader('payment-signature');
    return header ? extractPayerWallet(decodePaymentSignatureHeader(header)) : undefined;
  } catch {
    return undefined;
  }
}

/** The x402-v2 402 challenge for a LIVE route: the GET discovery answer and the POST refusal alike. */
function sendLiveChallenge(res: Response, tool: string, payTo: string): void {
  const body = buildXLayer402Body(tool, payTo, false);
  try {
    res.setHeader('PAYMENT-REQUIRED', Buffer.from(JSON.stringify(body)).toString('base64'));
  } catch {
    /* body still carries the payload */
  }
  res.status(402).json(body);
}

/**
 * The LIVE a2mcp routes: GET → the 402 discovery challenge; POST → the paid tool, FAIL-CLOSED.
 *
 * RT-01 (OPS-AUDIT-REMEDIATION-HIGH-W2-R2). The POST handler used to trust its POSITION behind the
 * rail-mount dispatcher; a spelling Express matched but the dispatcher's case-sensitive prefix test
 * missed (`/A2MCP/<tool>`) skipped the payment middleware and ran the tool unpaid. It now runs `callTool`
 * only when THIS request carries the verified-payment marker, which the dispatcher writes only when the
 * OKX middleware admits a path + method its own `requiresPayment()` prices. Anything else — a bypassed
 * dispatcher, a mount-order change, no dispatcher at all — gets the 402 challenge and nothing runs.
 * Exported so a test can mount these with NO dispatcher in front and prove exactly that.
 */
export function mountLiveRoutes(app: Express, tools: string[], payTo: string): string[] {
  const mounted: string[] = [];
  for (const tool of tools) {
    const ht = toHttpTool(tool);
    if (!ht) continue;
    const route = `${A2MCP_PREFIX}/${tool}`;
    // GET → 402 discovery challenge. Crawlers/validators (à la the CDP Bazaar indexer) probe the
    // resource URL with a GET and require a 402, not a 404, to index/validate it. The OKX middleware
    // only gates the configured POST route, so a GET falls through to here — we emit the same
    // x402-v2 challenge (eip155:196 / USDT0 / price / payTo) via the shared builder. Paid invocation
    // is still POST-only.
    app.get(route, (_req: Request, res: Response) => {
      sendLiveChallenge(res, tool, payTo);
    });
    app.post(route, tolerantJson, async (req: Request, res: Response) => {
      if (!hasVerifiedPayment(req, 'a2mcp')) {
        console.warn(`[a2mcp] unpaid POST reached the paid handler for ${route} path=${JSON.stringify(req.path)} — refused 402 (RT-01 fail-closed)`);
        sendLiveChallenge(res, tool, payTo);
        return;
      }
      try {
        const gate = validateToolInput(ht, req.body, req.headers as Record<string, string | string[] | undefined>);
        if (!gate.ok) {
          const rej = gate.rejection;
          const dropped = rej.kind === 'dropped_body';
          console.warn(
            `[a2mcp] ${dropped ? 'dropped-body' : 'input-validation'} REJECT for ${route} ` +
            `content-type=${JSON.stringify(req.headers['content-type'] ?? null)} ` +
            `body-keys=${rej.rawBodyKeys} ` +
            `detail=${JSON.stringify(dropped ? rej.reason : rej.errors.slice(0, 3))}`,
          );
          res.status(400).json(dropped
            ? {
              error: 'invalid_content_type',
              code: 'OKX_A2MCP_INVALID_CONTENT_TYPE',
              message: `The request body could not be read: ${rej.reason}`,
              suggested_fix: 'Send the body as JSON under a single `content-type: application/json` header, then retry.',
            }
            : {
              error: 'invalid_input',
              code: 'OKX_A2MCP_INVALID_INPUT',
              details: rej.errors,
              suggested_fix: `Body must satisfy the published JSON Schema for ${ht}.`,
            });
          return;
        }
        // ARCH-MCP-CALL-PIPELINE-W1 CH2: the ONE tool-call path (see the stub mount above). Its request context
        // holds the payer and nothing else.
        const payerWallet = verifiedPayer(req);
        const outcome = await callTool({
          tool: ht, input: gate.input, channel: 'a2mcp', license: X402_LICENSE, ...(payerWallet ? { ctx: { payerWallet } } : {}),
        });
        if (!outcome.ok) {
          if (outcome.kind === 'refused') { res.status(outcome.http.status).json(outcome.payload); return; }
          throw outcome.error;
        }
        res.json(outcome.result);
      } catch (err: unknown) {
        if (!res.headersSent) {
          res.status(500).json({ error: 'internal_error', code: 'OKX_A2MCP_HANDLER_ERROR', message: err instanceof Error ? err.message : 'handler failed' });
        }
      }
    });
    mounted.push(route);
  }
  return mounted;
}

/**
 * LIVE routes: the OKX managed facilitator gates each route (verify+settle on X Layer), then the
 * SAME core handler runs (output parity).
 *
 * CH2-A (A2): the facilitator is initialised by `rail-mount`'s background loop, not once at boot.
 * The app-level dispatcher is registered FIRST, so it sits in front of the route handlers below:
 * while the facilitator is not ready every /a2mcp/* request gets 503 + Retry-After + X-Rail-State
 * and the handlers never run; once it is, the dispatcher delegates to the payment middleware
 * (unpaid → 402; paid → the handler). Boot awaits only the FIRST attempt (bounded by rail-mount's
 * per-attempt timeout), so a healthy facilitator is served from the first request exactly as before.
 * RT-01: the dispatcher's position is no longer what keeps the handlers paid — see `mountLiveRoutes`.
 */
async function mountLive(
  app: Express,
  tools: string[],
  resolved: ResolvedOkxA2mcp,
  timers?: RailMountTimers,
): Promise<string[]> {
  const routable = tools.filter((t) => toHttpTool(t));
  const handle = createRailDispatcher({
    rail: 'a2mcp',
    prefix: A2MCP_PREFIX,
    mode: 'live',
    routes: routable.length,
    ...(timers ? { timers } : {}),
    init: async () => {
      const facilitator = new SamplingAwareFacilitator(new OKXFacilitatorClient({
        apiKey: resolved.apiKey!,
        secretKey: resolved.secretKey!,
        passphrase: resolved.passphrase!,
        ...(resolved.baseUrl ? { baseUrl: resolved.baseUrl } : {}),
        // syncSettle=true → the facilitator waits for on-chain confirmation and returns status="success".
        syncSettle: true,
      }));
      // A FRESH resource server per attempt: a failed initialize() leaves no half-synced state behind.
      const httpServer = buildOkxHttpResourceServer(facilitator, tools, resolved.payTo!);
      await httpServer.initialize();
      return {
        // Already initialized → syncFacilitatorOnStart=false. With `true` the middleware would start
        // initialize() at construction and hold the promise unawaited until the first paid request (F9).
        middleware: paymentMiddlewareFromHTTPServer(httpServer, undefined, undefined, false),
        // The SAME predicate, over the SAME context, the middleware builds for itself before it gates.
        requiresPayment: (req: Request) => httpServer.requiresPayment({ adapter: new ExpressAdapter(req), path: req.path, method: req.method }),
      };
    },
  });
  // App-level ROUTE, registered before the handlers below, path written from the rail's constant
  // (F9: never a router/use() at the prefix — that strips req.path and serves paid routes free).
  app.all(`${A2MCP_PREFIX}/*`, handle.dispatch);

  const mounted = mountLiveRoutes(app, tools, resolved.payTo!);
  await handle.firstAttempt;
  return mounted;
}
