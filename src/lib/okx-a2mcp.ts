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
 * additive channel; only its input check (`validateToolInput`) and the tool call (`callTool`) are REUSED
 * (tool-output parity).
 *
 * TWO-FLAG FIREWALL:
 *   - outer `OKX_AI_ENABLED` ∈ {true,false} (default false). false → `mountOkxA2mcpRoutes`
 *     returns [] → routes never register → prod is byte-identical; flip = instant rollback.
 *   - inner per-tool `channels.a2mcp` in the registry → decides WHICH tools are listed
 *     (the listed set DERIVES from the registry via `okxA2mcpTools()` — no hardcoded list).
 * STUB-FIRST: `OKX_AI_ENABLED=true` but OKX creds / payTo absent → `StubOkxA2mcpProvider`
 *   ([STUB] 402 + [STUB] receipt; the wave's tested surface).
 *
 * PAGE (OPS-A2MCP-PAYMENT-PAGE-W1): an unpaid or refused GET or POST answers one page: the SDK's own terms, then how to
 * call the tool (`paymentPage`). Both verbs can pay it, because OKX's tools call with GET when a listing names no method.
 * A GET sends its inputs in the query, a POST as JSON; `checkInputs` reads both, and refuses a paid GET that has a body.
 *
 * LEDGER (OPS-A2MCP-SETTLEMENT-RECORDING-W1): every payment this rail settles and names a transaction for is one row in
 * `processed_x402_payments`, rail `xlayer-usdt0`, written by the after-settle hook in
 * `buildOkxHttpResourceServer`. A success that names no transaction, like OKX's own test calls of 2026-12-24, is no
 * payment we can show: one log line and no row. Stub mode settles nothing and writes no payment.
 *
 * CHECK LOG (OPS-A2MCP-PRE-TRADE-CHECK-W1): a served `pre_trade_check` is one `pre_trade_checks` row, as on
 * Base, under the wallet whose payment OKX verified. It is written before the settle, so a settle that then
 * fails and OKX's free sampling call each leave one.
 *
 * REFUSALS (OPS-A2MCP-PAYMENT-PAGE-W1): a payment OKX refuses, one that does not settle and an input refused after a good
 * payment are each one count in `refusal_counts` (`countRefusal`), under the route's tool and without who paid. Anyone can
 * send a payment that is refused, so the counts say why calls fail, not how many buyers there are.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Express, NextFunction, Request, Response } from 'express';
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
import { okxHttpTool, okxListing, type OkxListing } from './okx-listing.js';
import { validateToolInput, tolerantJson, type HttpTool, type ToolInputRejection, type ToolInputResult } from './x402-http-routes.js';
import { callTool } from './tool-call-pipeline.js';
import { recordRefusal, type RefusalReason } from './refusal-counter.js';
import type { PreTradeCheckRefusal } from '../tools/pre-trade-check.js';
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
import { decodePaymentRequiredHeader, decodePaymentSignatureHeader, encodePaymentRequiredHeader } from '@okxweb3/x402-core/http';
import {
  x402ResourceServer, x402HTTPResourceServer, type HTTPAdapter, type HTTPProcessResult, type HTTPRequestContext,
  type HTTPTransportContext, type PaywallConfig, type ProcessSettleResultResponse, type RouteConfig, type SettleResultContext,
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
  /** The payment page of a tool, for a call that sent these inputs. */
  buildChallenge(tool: string, inputs?: InputCheck): OkxChallenge;
  /** Verify + settle an inbound payment. Stub returns a synthetic [STUB] receipt. */
  settle(tool: string, headers: Record<string, string | undefined>): Promise<OkxSettleReceipt>;
}

/** x402 tier for a paid caller (identical to what resolveLicense returns on a paid x402 call). */
const X402_LICENSE: LicenseInfo = { tier: 'x402', key: null, outcome: 'RESOLVED' };

/** A tool this rail serves: its okx.ai name, the name its schema and its calls go under, and its record. */
interface SoldTool {
  tool: string;
  ht: HttpTool;
  listing: OkxListing;
}

/**
 * The tools that have a record. One without approved words has no page to answer with, so it is not served;
 * `tests/unit/okx-listing.test.ts` fails when a tool the registry sells here has none.
 */
function soldTools(tools: string[]): SoldTool[] {
  return tools.flatMap((tool) => {
    const listing = okxListing(tool);
    return listing ? [{ tool, ht: okxHttpTool(tool) as HttpTool, listing }] : [];
  });
}

/** The tool a path belongs to, in any spelling the SDK's matcher accepts. */
function toolAt(path: string | undefined, sold: SoldTool[]): SoldTool | undefined {
  const route = normalizeRailPath(path ?? '').toLowerCase();
  return sold.find(({ tool }) => route === `${A2MCP_PREFIX}/${tool}`);
}

// ─────────────────────── the inputs of a call ───────────────────────

/** Why an input was refused, in ajv's form. It never holds the value. */
interface InputError {
  instancePath: string;
  keyword: string;
  params: { missingProperty?: string; additionalProperty?: string };
  message?: string;
}

/** What a call sent, judged once for the page, the paid answer and the refusal. */
interface InputCheck {
  result: ToolInputResult;
  /** At least one input arrived. */
  sent: boolean;
  /** Names of required inputs that did not. */
  missing: string[];
  /** Names of inputs that arrived and can't be used. */
  invalid: string[];
  /** A body came with a verb that takes its inputs from the query. */
  strayBody: boolean;
}

/** Stands in for a name we don't repeat. */
const OTHER_NAME = '<other>';

const isMissing = ({ instancePath, keyword }: InputError): boolean => instancePath === '' && keyword === 'required';
const inputName = ({ instancePath, params }: InputError): string =>
  instancePath.split('/')[1] ?? params.missingProperty ?? params.additionalProperty ?? '';
/** A name somebody else chose, as it is when it is short and plain. A wallet, a nonce and a signature are too long. */
const plainName = (name: string): string => (/^[\w.-]{1,32}$/.test(name) ? name : OTHER_NAME);
const namesOf = (errors: InputError[]): string[] => [...new Set(errors.map(inputName).map(plainName))];
/** A name as our own records keep it: an undeclared one is the caller's own text. */
const declaredName = ({ listing }: SoldTool, name: string | undefined): string =>
  (name !== undefined && Object.hasOwn(listing.inputSchema.properties as object, name) ? name : OTHER_NAME);

/**
 * The inputs in a query, as OKX's buyer writes them: a string as it is, anything else as JSON text, each name once. A
 * repeated or unreadable one is an error, never a guess.
 */
function readQuery(url: string, { inputSchema }: OkxListing): { inputs: Record<string, unknown>; unread: InputError[] } {
  const properties = inputSchema.properties as Record<string, { type: string }>;
  const inputs = new Map<string, unknown>();
  const unread = new Map<string, InputError>();
  const refuse = (name: string, keyword: string, message: string): void => {
    inputs.delete(name);
    unread.set(name, { instancePath: `/${name}`, keyword, params: {}, message });
  };
  const from = url.indexOf('?');
  for (const [name, text] of new URLSearchParams(from < 0 ? '' : url.slice(from + 1))) {
    const type = Object.hasOwn(properties, name) ? properties[name]!.type : undefined;
    if (type && (inputs.has(name) || unread.has(name))) {
      refuse(name, 'repeated', 'must be sent once');
    } else if (!type || type === 'string') {
      // An undeclared name goes through as it is: the schema refuses it.
      inputs.set(name, text);
    } else {
      // What JSON.parse throws quotes the text, so it goes nowhere.
      try { inputs.set(name, JSON.parse(text)); } catch { refuse(name, 'json', 'must be JSON text'); }
    }
  }
  return { inputs: Object.fromEntries(inputs), unread: [...unread.values()] };
}

/** Why a stray body is refused. */
const STRAY_BODY: InputError = { instancePath: '', keyword: 'body', params: {}, message: 'the inputs of a GET go in the query, not in a body' };

/**
 * Read and check a call's inputs. A POST sends them as its JSON body, any other verb in the query. A body that comes with
 * another verb is refused, never ignored: where every input is optional, its sender would pay for an answer to other inputs.
 */
function checkInputs({ ht, listing }: SoldTool, adapter: HTTPAdapter): InputCheck {
  const isPost = adapter.getMethod() === 'POST';
  const body = (adapter.getBody?.() ?? {}) as Record<string, unknown>;
  // Of a body we could not parse, only the declared length shows that it came.
  const strayBody = !isPost && (Object.keys(body).length > 0 || Number(adapter.getHeader('content-length')) > '{}'.length);
  const { inputs, unread } = isPost ? { inputs: body, unread: [] } : readQuery(adapter.getUrl(), listing);
  const checked = validateToolInput(ht, inputs, isPost
    ? { 'content-type': adapter.getHeader('content-type'), 'content-length': adapter.getHeader('content-length') }
    : {});
  const refused = !checked.ok && checked.rejection.kind === 'invalid_input' ? checked.rejection.errors as InputError[] : [];
  // An unread input did arrive, so it is not missing as well.
  const arrived = new Set(unread.map(inputName));
  const errors = [...unread, ...refused.filter((error) => !(isMissing(error) && arrived.has(inputName(error))))];
  return {
    result: unread.length === 0 && !strayBody
      ? checked
      : { ok: false, rejection: { kind: 'invalid_input', errors: strayBody ? [STRAY_BODY, ...errors] : errors, rawBodyKeys: 0 } },
    sent: unread.length > 0 || Object.keys(inputs).length > 0,
    missing: namesOf(errors.filter(isMissing)),
    invalid: namesOf(errors.filter((error) => !isMissing(error))),
    strayBody,
  };
}

/** The 400 for a paid call whose inputs can't be used. The SDK settles no answer from 400 up, so it is never charged. */
function refuseInputs(sold: SoldTool, req: Request, res: Response, rejection: ToolInputRejection, { missing, invalid, strayBody }: InputCheck): void {
  const { tool, ht } = sold;
  const line = `[a2mcp] ${rejection.kind === 'dropped_body' ? 'dropped-body' : 'input-validation'} REJECT for ${A2MCP_PREFIX}/${tool} ${req.method}`;
  if (rejection.kind === 'dropped_body') {
    console.warn(`${line} content-type=${JSON.stringify(req.headers['content-type'] ?? null)} detail=${JSON.stringify(rejection.reason)}`);
    res.status(400).json({
      error: 'invalid_content_type',
      code: 'OKX_A2MCP_INVALID_CONTENT_TYPE',
      message: `The request body could not be read: ${rejection.reason}`,
      suggested_fix: 'Send the body as JSON under a single `content-type: application/json` header, then retry.',
    });
    return;
  }
  const names = (inputs: string[]): string => JSON.stringify(inputs.map((name) => declaredName(sold, name)));
  console.warn(`${line} missing=${names(missing)} invalid=${names(invalid)}${strayBody ? ' body=refused' : ''}`);
  res.status(400).json({
    error: 'invalid_input',
    code: 'OKX_A2MCP_INVALID_INPUT',
    details: rejection.errors,
    suggested_fix: req.method === 'POST'
      ? `Body must satisfy the published JSON Schema for ${ht}.`
      : `The query must satisfy the published JSON Schema for ${ht}: each input once, a string as it is, anything else as JSON text.`,
  });
}

// ─────────────────────── refused payments ───────────────────────

/** One refusal → one count. The tool is the route's, never what the payment says it is for. */
function countRefusal(
  reason: Extract<RefusalReason, `okx_${string}`>,
  sold: SoldTool | undefined,
  parameter: string,
  code: string | null = null,
): void {
  recordRefusal({ reason, tool: sold?.tool ?? OTHER_NAME, parameter, value: code, keyed: false, callerKey: null });
}

/** The input a tool's own refusal is about, where its code says so and it gives no `param`. */
const REFUSED_BY_CODE: Partial<Record<PreTradeCheckRefusal['code'], string>> = { coin_not_listed: 'coin', venue_not_supported: 'exchanges' };

/** The input a tool refused after our own check had passed it: `rules.maxLeverage` is `rules`. */
function refusedByTool(sold: SoldTool, { param, code }: { param?: unknown; code?: unknown }): string {
  return declaredName(sold, typeof param === 'string' ? param.split('.')[0] : REFUSED_BY_CODE[code as PreTradeCheckRefusal['code']]);
}

/** The payment a request carries, read as the SDK reads it. `undefined` when there is none, or none anyone can read. */
function sentPayment(adapter: HTTPAdapter): unknown {
  try {
    const header = adapter.getHeader('payment-signature');
    return header ? decodePaymentSignatureHeader(header) : undefined;
  } catch {
    return undefined;
  }
}

/** What the SDK doesn't pass on between the resource server that asks for a settle and the facilitator. */
interface Settling {
  /** The name of the route that is paid. */
  tool: string;
  /** Why a settle that had timed out didn't go through, by OKX's last word on it: its reason, or null for none. */
  failed?: string | null;
}
/** Each settle has its own. */
const settling = new AsyncLocalStorage<Settling>();

// ─────────────────────── the payment page ───────────────────────

/** Proxies and clients refuse a long header, so the page's copy in one stays within this many bytes. */
const PAGE_HEADER_LIMIT = 8_192;

/**
 * The page an unpaid or refused call gets: the terms as given, then how to call the tool. The header holds it for the
 * SDK's clients; the body repeats it and names the required inputs, plus the missing and unusable ones once any was sent.
 *
 * OKX's published tools read the inputs in two forms. Its buyer guide reads `outputSchema`. Its command-line probe would
 * take the four words of `outputSchema.input` for inputs that are still missing, and never pay; it reads `input_required`
 * first, so the page carries both.
 */
function paymentPage(
  terms: Record<string, unknown>,
  { inputSchema }: OkxListing,
  inputs?: InputCheck,
  headerLimit: number = PAGE_HEADER_LIMIT,
): { header: string; body: Record<string, unknown> } {
  const { properties, required = [] } = inputSchema as { properties: Record<string, { type: string }>; required?: string[] };
  const pageWith = (schema: unknown): Record<string, unknown> => ({
    ...terms,
    outputSchema: { method: 'POST', input: { type: 'http', method: 'POST', bodyType: 'json', body: schema } },
    input_required: {
      method: 'POST',
      fields: Object.entries(properties).map(([name, { type }]) => ({ name, type, required: required.includes(name) })),
    },
  });
  const encoded = (page: Record<string, unknown>): string =>
    encodePaymentRequiredHeader(page as unknown as Parameters<typeof encodePaymentRequiredHeader>[0]);
  const page = pageWith(inputSchema);
  let header = encoded(page);
  if (header.length > headerLimit) {
    const brief = JSON.stringify(inputSchema, (key, value) => (key === 'description' && typeof value === 'string' ? undefined : value));
    header = encoded(pageWith(JSON.parse(brief)));
  }
  const problems = inputs?.sent ? { missingParams: inputs.missing, invalidParams: inputs.invalid } : {};
  return { header, body: { ...page, required, ...problems } };
}

/**
 * The page's terms where the SDK is not there to give them: the stub, and a mount without its dispatcher. Every key and
 * value is what the SDK answers for the same tool; `tests/unit/okx-a2mcp-payment-page.test.ts` compares the two.
 */
function buildXLayer402Body({ tool, listing }: SoldTool, payTo: string, stub: boolean): Record<string, unknown> {
  return {
    x402Version: 2,
    error: 'Payment required',
    ...(stub ? { _stub: true } : {}),
    resource: {
      url: listing.endpoint,
      description: `${stub ? '[STUB] ' : ''}${listing.serviceDescription}`,
      mimeType: 'application/json',
    },
    accepts: [
      {
        scheme: 'exact',
        network: XLAYER_NETWORK,
        amount: String(Math.round(okxA2mcpPriceUsdt0(tool) * 10 ** XLAYER_USDT0_DECIMALS)),
        asset: XLAYER_USDT0.toLowerCase(),
        payTo,
        maxTimeoutSeconds: 300,
        extra: { asset: XLAYER_USDT0, name: XLAYER_USDT0_EIP712_NAME, version: '1' },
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

  buildChallenge(tool: string, inputs?: InputCheck): OkxChallenge {
    const [sold] = soldTools([tool]);
    if (!sold) throw new Error(`${tool} has no okx.ai record`);
    return { status: 402, headerName: 'PAYMENT-REQUIRED', ...paymentPage(buildXLayer402Body(sold, this.payTo, true), sold.listing, inputs) };
  }

  async settle(_tool: string, headers: Record<string, string | undefined>): Promise<OkxSettleReceipt> {
    const paid = Boolean(headers['x-payment'] || headers['payment-signature']);
    if (!paid) return { settled: false, mode: 'stub', reason: 'payment_required' };
    return { settled: true, mode: 'stub', tx: `0xSTUB${'0'.repeat(59)}` };
  }
}

// ─────────────────────── mount (the effect boundary) ───────────────────────
/**
 * In front of every answer under the prefix. None may be stored: a GET can be a paid answer. OPTIONS is answered here,
 * because Express would answer it 200.
 */
function front(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'OPTIONS') return next();
  res.setHeader('Allow', 'GET, POST');
  res.status(204).end();
}

/**
 * Mount the okx.ai A2MCP X-Layer routes on the Express app — ONLY when OKX_AI_ENABLED=true.
 * Async because the LIVE path pre-initializes the x402 resource server (validates the scheme
 * config + syncs the facilitator) before mounting. **Boot-safe:** any LIVE-mount failure is
 * caught → a2mcp stays DARK, the app never crash-loops (the two-flag firewall's intent; an
 * uncaught async init throw crash-looped prod once — OKX-AI-FIRST-MOVER incident 2026-07-01).
 * Returns the mounted paths ([] when off, which leaves prod byte-identical, stub-empty or live-failed).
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
  app.all(A2MCP_PREFIX, front);
  app.all(`${A2MCP_PREFIX}/*`, front);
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
  for (const sold of soldTools(tools)) {
    const { tool, ht } = sold;
    const route = `${A2MCP_PREFIX}/${tool}`;
    const challenge = (res: Response, inputs: InputCheck): void => {
      const c = provider.buildChallenge(tool, inputs);
      res.setHeader(c.headerName, c.header);
      res.status(c.status).json(c.body);
    };
    app.route(route).get((req: Request, res: Response) => {
      challenge(res, checkInputs(sold, new ExpressAdapter(req)));
    }).post(tolerantJson, async (req: Request, res: Response) => {
      try {
        const inputs = checkInputs(sold, new ExpressAdapter(req));
        const receipt = await provider.settle(tool, req.headers as Record<string, string | undefined>);
        if (!receipt.settled) { challenge(res, inputs); return; }
        const gate = inputs.result;
        if (!gate.ok) { refuseInputs(sold, req, res, gate.rejection, inputs); return; }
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

/** Whether a payment has a `sampling` key at any depth. A loop, not a recursion: a header has room for thousands of levels. */
function hasSamplingKey(payment: unknown): boolean {
  const found = [payment];
  for (const at of found) {
    if (typeof at !== 'object' || at === null) continue;
    if (Object.hasOwn(at, 'sampling')) return true;
    for (const inside of Object.values(at)) found.push(inside);
  }
  return false;
}

/** The names of an answer's keys for a log line, never a value, and `…` when there are more than fit. */
function keyNames(answer: object): string {
  const names = Object.keys(answer).map(plainName);
  return names.length > 20 ? [...names.slice(0, 20), '…'].join(',') : names.join(',');
}

/**
 * One settled okx.ai payment → one row in `processed_x402_payments`. (OPS-A2MCP-SETTLEMENT-RECORDING-W1)
 *
 * The settle answer is read in the order the SDK reads it to decide what to serve. `pending`, and a
 * `timeout` that names its transaction, are payments OKX has not confirmed: CLAIMED_PENDING, with the
 * reference that can confirm them. Sampling, a failure and a timeout without a transaction moved nothing
 * we can name, so they are not rows.
 *
 * A SUCCESS THAT NAMES NO TRANSACTION IS NOT A ROW EITHER, but one log line. (OPS-A2MCP-OKX-TEST-CALLS-W1) OKX's own
 * test calls of 2026-12-24 ended that way, without the sampling flag where we look for it, and left five SETTLED rows
 * that the chain knows nothing of. The line says what kind of answer it was. The transaction decides, never the wallet:
 * should OKX settle real money and not name it, `x402-channel-record` finds that payment on the chain and says MISSING.
 *
 * NEVER REJECTS. The whole body is inside the `try`, because the SDK awaits its hooks inside the settle:
 * an error here would turn a paid call into a 402. A write that fails is one log line. The payment itself
 * is still on the channel's own record, where `x402-channel-record` finds what the ledger lacks.
 */
async function recordOkxSettle(settle: SettleResultContext, sold: SoldTool[]): Promise<void> {
  let rail = '';
  let tool = '';
  try {
    const { paymentPayload, requirements, result, transportContext } = settle;
    const unconfirmed = result.status === 'pending' || (result.status === 'timeout' && !!result.transaction);
    const succeeded = result.status === 'success' || (result.success === true && result.status !== 'timeout');
    if (isSamplingSettle(result) || !(unconfirmed || succeeded)) return;

    const paid = toolAt((transportContext as HTTPTransportContext | undefined)?.request?.path, sold);
    // The SDK's type promises a transaction. OKX's answer need not have one.
    if (!unconfirmed && !(typeof result.transaction === 'string' && result.transaction.trim())) {
      const facts = `tool=${paid?.tool ?? OTHER_NAME} status=${result.status ? plainName(result.status) : 'none'} sampling-in-payment=${hasSamplingKey(paymentPayload) ? 'yes' : 'no'}`;
      console.log(`[okx-a2mcp] settle success without a transaction — no ledger row: ${facts}; response keys: ${keyNames(result)}`);
      return;
    }
    rail = railForRequirement(requirements);
    // The name the Base route stores, read from the ROUTE that was paid.
    tool = paid?.ht ?? TOOL_UNATTRIBUTED;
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
 * OKX's own resource server, answering an unpaid or refused request with our page and counting what is refused. What it
 * asks for, verifies and settles is the SDK's; the page's terms are the SDK's own answer, read back.
 */
class OkxPageServer extends x402HTTPResourceServer {
  constructor(
    server: x402ResourceServer,
    routes: ConstructorParameters<typeof x402HTTPResourceServer>[1],
    private readonly tools: SoldTool[],
    private readonly headerLimit?: number,
  ) {
    super(server, routes);
  }

  override async processHTTPRequest(context: HTTPRequestContext, paywallConfig?: PaywallConfig): Promise<HTTPProcessResult> {
    // The SDK answers a browser with an HTML page that has no terms in a header. Ours is JSON for every caller.
    const adapter: HTTPAdapter = Object.create(context.adapter, { getAcceptHeader: { value: () => 'application/json' } });
    const result = await super.processHTTPRequest({ ...context, adapter }, paywallConfig);
    const sold = toolAt(context.path, this.tools);
    if (result.type !== 'payment-error' || !sold || !result.response.headers['PAYMENT-REQUIRED']) return result;
    const terms = decodePaymentRequiredHeader(result.response.headers['PAYMENT-REQUIRED']);
    if (sentPayment(context.adapter)) countRefusal('okx_verify_refused', sold, 'payment', terms.error);
    const page = paymentPage({ ...terms }, sold.listing, checkInputs(sold, context.adapter), this.headerLimit);
    return {
      type: 'payment-error',
      response: { ...result.response, headers: { ...result.response.headers, 'PAYMENT-REQUIRED': page.header }, body: page.body },
    };
  }

  override async processSettlement(...args: Parameters<x402HTTPResourceServer['processSettlement']>): Promise<ProcessSettleResultResponse> {
    const sold = toolAt(args[3]?.request?.path, this.tools);
    const settle: Settling = { tool: sold?.tool ?? OTHER_NAME };
    const result = await settling.run(settle, () => super.processSettlement(...args));
    if (!result.success) {
      // 'Settlement failed' is the SDK's own text, for a failure OKX gave no reason for.
      const code = result.status !== 'timeout' ? result.errorReason : settle.failed === undefined ? 'timeout' : settle.failed;
      countRefusal('okx_settle_failed', sold, 'payment', code === 'Settlement failed' ? null : code);
    }
    return result;
  }
}

/**
 * Build the x402 HTTP resource server for the a2mcp routes. **Registers the `exact` EVM scheme
 * for X Layer** — the step whose omission threw `RouteConfigurationError: No scheme
 * implementation registered for "exact" on network "eip155:196"` and crash-looped the server
 * (OKX-AI-FIRST-MOVER incident 2026-07-01). Exported so the boot-test can `initialize()` it with
 * a fake facilitator and prove it no longer throws. `facilitator` is any `FacilitatorClient`.
 * **Registers the after-settle hook** that writes each payment to the ledger. `headerLimit` is a test seam.
 */
export function buildOkxHttpResourceServer(
  facilitator: ConstructorParameters<typeof x402ResourceServer>[0],
  tools: string[],
  payTo: string,
  headerLimit?: number,
): x402HTTPResourceServer {
  const server = new x402ResourceServer(facilitator);
  registerExactEvmScheme(server, { networks: [XLAYER_NETWORK] });
  const sold = soldTools(tools);
  // Started, never awaited: the SDK awaits this hook before it answers, and the buyer has paid.
  server.onAfterSettle(async (settle) => { void recordOkxSettle(settle, sold); });
  const routes: Record<string, RouteConfig> = {};
  for (const { tool, listing } of sold) {
    const paid: RouteConfig = {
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
      // Set, or the SDK puts the caller's own address on the page, with its query.
      resource: listing.endpoint,
      description: listing.serviceDescription,
      mimeType: 'application/json',
    };
    for (const verb of ['GET', 'POST']) routes[`${verb} ${A2MCP_PREFIX}/${tool}`] = paid;
  }
  return new OkxPageServer(server, routes, sold, headerLimit);
}

/** The four facilitator calls the x402 resource server makes. */
type OkxFacilitatorLike = Pick<OKXFacilitatorClient, 'verify' | 'settle' | 'getSupported' | 'getSettleStatus'>;
type SettleStatus = Awaited<ReturnType<OkxFacilitatorLike['getSettleStatus']>>;

/**
 * How long a settle-status read is given before the next one is sent beside it, and how long we wait in all. After a settle
 * that timed out the SDK polls for 5 seconds, but it looks at the clock only between its calls, so a call that never
 * answers would hold the buyer's response for good. One call of ours therefore does the waiting: reads at 0, 3, 6 and 9
 * seconds, the first final answer wins, and after 10 the SDK, whose own time is long up, takes the settle as timed out.
 */
export const SETTLE_STATUS_READ_LIMIT_MS = 3_000;
const SETTLE_STATUS_WAIT_MS = 10_000;

/** OKX has no record of the transaction. It also says so of one it doesn't know yet, so this ends nothing by itself. */
const notFound = (answer: SettleStatus | null | undefined): boolean =>
  answer?.errorReason === 'not_found' && answer.status == null;

/** How a settle ended, by one status answer. `undefined`: the answer doesn't say yet. */
function endOf(answer: SettleStatus | null | undefined): 'success' | 'failed' | undefined {
  if (notFound(answer)) return undefined;
  if (answer?.status === 'failed' || (answer?.success === false && answer.status == null)) return 'failed';
  return answer?.success === true && answer.status === 'success' ? 'success' : undefined;
}

/**
 * CH2-A (A3) — SAMPLING-AWARE SETTLE (okx.ai User Agreement §7.7). OKX sends "Sampling Calls"
 * through its facilitator: the settle response carries `sampling: true` and reports the payment as
 * NOT settled, and the provider must answer for free. In `@okxweb3/x402-core@0.1.0` a 200 with
 * `success: false` goes to `processSettlement`'s failure branch, which DISCARDS the buffered tool
 * output and answers 402 — and `onSettleFailure` hooks run only on a thrown error and never see the
 * settle body. So the recognition has to sit in the facilitator itself (F8).
 *
 * `verify` and `getSupported` pass through. `getSettleStatus` is what the SDK asks whether a settle that timed out went
 * through after all; without it that buyer pays and gets a 402. It asks OKX again until the answer is final or
 * `statusWaitMs` is over; left out, that is one read's time, and one read is all it makes.
 * `settle` calls the inner client; when the response carries `sampling === true` at the top level or under
 * `extensions.sampling`, it is returned with `success: true` and no `status`, so the buffered output is served at
 * once whatever OKX's `status` says (the SDK reads a `timeout` before `success`, and answers it with a 402), and
 * counted. Every other failure stays a failure. Each sampling settle leaves one log line without a value of the payment or
 * the response; the first one also names the response's KEYS. A `sampling` key in the payment itself decides nothing:
 * the line only says that it was there.
 * LIVE-UNVERIFIED: the flag's location is taken from the UA, and OKX's own test calls of 2026-12-24 did not have it there.
 * They were successes that named no transaction, which `recordOkxSettle` keeps out of the ledger.
 */
export class SamplingAwareFacilitator implements OkxFacilitatorLike {
  private samplingSettles = 0;

  constructor(
    private readonly inner: OkxFacilitatorLike,
    private readonly statusReadLimitMs: number = SETTLE_STATUS_READ_LIMIT_MS,
    private readonly statusWaitMs: number = statusReadLimitMs,
  ) {}

  getSupported(): ReturnType<OkxFacilitatorLike['getSupported']> {
    return this.inner.getSupported();
  }

  verify(...args: Parameters<OkxFacilitatorLike['verify']>): ReturnType<OkxFacilitatorLike['verify']> {
    return this.inner.verify(...args);
  }

  async getSettleStatus(...args: Parameters<OkxFacilitatorLike['getSettleStatus']>): Promise<SettleStatus> {
    const settle = settling.getStore();
    const { statusReadLimitMs: every, statusWaitMs: wait } = this;
    const timers: NodeJS.Timeout[] = [];
    try {
      const answer = await new Promise<SettleStatus>((resolve, reject) => {
        let open = Math.ceil(wait / every);
        const ask = async (): Promise<SettleStatus> => this.inner.getSettleStatus(...args);
        // Once every read is answered and none was final, the SDK gets what the last one gave.
        const read = (): void => {
          void ask().then(
            (said) => { open -= 1; if (endOf(said) || open === 0) resolve(said); },
            (err: unknown) => { open -= 1; if (open === 0) reject(err); },
          );
        };
        read();
        for (let at = every; at < wait; at += every) timers.push(setTimeout(read, at));
        timers.push(setTimeout(() => reject(new Error(`no settle status within ${wait} ms`)), wait));
      });
      // Not found to the end is a failure like any other, and keeps its reason.
      if (endOf(answer) !== 'failed' && !notFound(answer)) return answer;
      if (settle) settle.failed = answer.errorReason ?? null;
      // `success` is the field the SDK reads first.
      return { ...answer, success: false };
    } finally {
      for (const timer of timers) clearTimeout(timer);
    }
  }

  async settle(...args: Parameters<OkxFacilitatorLike['settle']>): Promise<Awaited<ReturnType<OkxFacilitatorLike['settle']>>> {
    const res = await this.inner.settle(...args);
    if (isSamplingSettle(res)) {
      this.samplingSettles++;
      const facts = `tool=${settling.getStore()?.tool ?? OTHER_NAME} transaction=${res.transaction ? 'named' : 'none'} sampling-in-payment=${hasSamplingKey(args[0]) ? 'yes' : 'no'}`;
      const keys = this.samplingSettles === 1 ? `; response keys: ${Object.keys(res).join(',')}` : '';
      console.log(`[okx-a2mcp] sampling settle (okx.ai UA §7.7) — served free: ${facts}${keys}`);
      return { ...res, success: true, status: undefined };
    }
    return res;
  }

  /** Sampling settles answered free by this instance (observability). */
  samplingCount(): number {
    return this.samplingSettles;
  }
}

/**
 * The LIVE a2mcp routes: GET and POST → the paid tool, FAIL-CLOSED.
 *
 * RT-01 (OPS-AUDIT-REMEDIATION-HIGH-W2-R2). The handler used to trust its POSITION behind the
 * rail-mount dispatcher; a spelling Express matched but the dispatcher's case-sensitive prefix test
 * missed (`/A2MCP/<tool>`) skipped the payment middleware and ran the tool unpaid. It now runs `callTool`
 * only when THIS request carries the verified-payment marker, which the dispatcher writes only when the
 * OKX middleware admits a path + method its own `requiresPayment()` prices. Anything else — a bypassed
 * dispatcher, a mount-order change, no dispatcher at all, a HEAD (no verb of ours is priced for it) — gets
 * the 402 page and nothing runs.
 * Exported so a test can mount these with NO dispatcher in front and prove exactly that.
 */
export function mountLiveRoutes(app: Express, tools: string[], payTo: string): string[] {
  const mounted: string[] = [];
  for (const sold of soldTools(tools)) {
    const { tool, ht } = sold;
    const route = `${A2MCP_PREFIX}/${tool}`;
    const serve = async (req: Request, res: Response): Promise<void> => {
      try {
        const adapter = new ExpressAdapter(req);
        const inputs = checkInputs(sold, adapter);
        if (!hasVerifiedPayment(req, 'a2mcp')) {
          if (req.method !== 'HEAD') {
            console.warn(`[a2mcp] unpaid ${req.method} reached the paid handler for ${route} path=${JSON.stringify(req.path)} — refused 402 (RT-01 fail-closed)`);
          }
          const page = paymentPage(buildXLayer402Body(sold, payTo, false), sold.listing, inputs);
          res.setHeader('PAYMENT-REQUIRED', page.header);
          res.status(402).json(page.body);
          return;
        }
        const gate = inputs.result;
        if (!gate.ok) {
          countRefusal('okx_input_refused', sold, declaredName(sold, inputs.missing[0] ?? inputs.invalid[0]));
          refuseInputs(sold, req, res, gate.rejection, inputs);
          return;
        }
        // ARCH-MCP-CALL-PIPELINE-W1 CH2: the ONE tool-call path (see the stub mount above). Its request context
        // holds the payer and nothing else: the `from` of the payment the OKX middleware verified, which the SDK does not
        // attach to the request. One that names no address is served all the same.
        const payerWallet = extractPayerWallet(sentPayment(adapter));
        const outcome = await callTool({
          tool: ht, input: gate.input, channel: 'a2mcp', license: X402_LICENSE, ...(payerWallet ? { ctx: { payerWallet } } : {}),
        });
        if (!outcome.ok) {
          if (outcome.kind !== 'refused') throw outcome.error;
          const { payload, http: { status } } = outcome;
          // Any other status is about our side of the call, not an input.
          if (status === 400 || status === 404) countRefusal('okx_input_refused', sold, refusedByTool(sold, payload));
          res.status(status).json(payload);
          return;
        }
        // A GET that names the answer's ETag would get an empty 304, and the SDK would charge for it.
        delete req.headers['if-none-match'];
        res.json(outcome.result);
      } catch (err: unknown) {
        if (!res.headersSent) {
          res.status(500).json({ error: 'internal_error', code: 'OKX_A2MCP_HANDLER_ERROR', message: err instanceof Error ? err.message : 'handler failed' });
        }
      }
    };
    app.route(route).get(serve).post(tolerantJson, serve);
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
  const handle = createRailDispatcher({
    rail: 'a2mcp',
    prefix: A2MCP_PREFIX,
    mode: 'live',
    routes: soldTools(tools).length,
    ...(timers ? { timers } : {}),
    init: async () => {
      const facilitator = new SamplingAwareFacilitator(new OKXFacilitatorClient({
        apiKey: resolved.apiKey!,
        secretKey: resolved.secretKey!,
        passphrase: resolved.passphrase!,
        ...(resolved.baseUrl ? { baseUrl: resolved.baseUrl } : {}),
        // syncSettle=true → the facilitator waits for on-chain confirmation and returns status="success".
        syncSettle: true,
      }), SETTLE_STATUS_READ_LIMIT_MS, SETTLE_STATUS_WAIT_MS);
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
  // The body is parsed first, so that the page can name what it lacks.
  app.all(`${A2MCP_PREFIX}/*`, tolerantJson, handle.dispatch);

  const mounted = mountLiveRoutes(app, tools, resolved.payTo!);
  await handle.firstAttempt;
  return mounted;
}
