/**
 * GROWTH-METER-PRINCIPAL-W1 CH1 — WHO a call belongs to: the ONE principal derivation.
 *
 * A keyless caller's identity has been its network address. For a hosted platform that is wrong by
 * construction: every ChatGPT user calls out of OpenAI's published egress, so one /24 is many people
 * sharing one allowance. ChatGPT sends `_meta["openai/subject"]` on tool calls — an "anonymized user
 * id sent to MCP servers for the purposes of rate limiting and identification" (Apps SDK reference).
 * This module turns it into a principal, ONCE per request, at the /mcp POST layer:
 *
 *     key ▸ OAuth ▸ platform subject (ChatGPT) ▸ ip bucket
 *
 * PLATFORM TRUST IS EARNED, NOT CLAIMED. A subject is caller-written text; anyone can send one. It
 * counts only when ALL hold: the caller's /24 lies wholly inside one published ChatGPT prefix
 * (`chatgptEgressMatch` = `whole`, Plan-Mode ruling Q4) — or the snapshot covers that /24 only partly
 * and the caller's full address, checked once at ingress, lies in a published prefix in it (`exact`,
 * GROWTH-METER-EXACT-RANGE-W1: `edgeExact`, from edge-client.ts) — ∧ the client classifies as
 * `openai` ∧ the subject is a non-empty string of at most 256 chars ∧ METER_PRINCIPAL ≠ ip. Anything
 * else is kind `ip` — today's bucket (Build Rule 5: fail-safe one way), and so is any failure here.
 *
 * METER_PRINCIPAL:
 *   ip       — the rollback lever: derive nothing, the ip meter byte for byte.
 *   observe  — record the principal (request_log, the step-up meta) and STILL meter on the ip bucket:
 *              the CH1 window, which measured the id share before anything depended on it.
 *   platform — the default since CH3: meter a keyless platform principal on its own subject.
 *   anything else → ip.
 *
 * NOTHING RAW LEAVES THIS MODULE. The subject and the session become keyed pseudonyms in their own
 * domains (`hashPlatformId`: `oai-subject-v1:` / `oai-session-v1:`, the existing ip-hash key, no new
 * secret); the location contributes its ISO alpha-2 country and nothing else. This module never logs
 * and never writes — `logRequest` records, reading the one value from the request context.
 *
 * A LEAF, deliberately. license.ts (the meter) imports this module, and the egress matcher and the
 * hash live in modules that import license.ts (platform-egress → analytics → license). So the static
 * imports here are types and import-free leaves only, and those two modules load at CALL time:
 * no module-init cycle can close through the meter.
 */
import type { LicenseInfo } from '../types.js';
import { classifyClient } from './client-registry.js';
import { OAUTH_ACCESS_SHAPE } from './credential-outcome.js';
import type { EgressMatch } from './platform-egress.js';

export type MeterPrincipalMode = 'ip' | 'observe' | 'platform';

/** CH1 shipped `observe` (record first); CH3 lands this flip only after the id-share gate passes. */
const DEFAULT_MODE: MeterPrincipalMode = 'platform';

/** The ONE mode resolver. Unset or blank → the default; an unknown value → `ip` (fail-safe). */
export function resolveMeterPrincipalMode(env: NodeJS.ProcessEnv = process.env): MeterPrincipalMode {
  const v = (env.METER_PRINCIPAL ?? '').trim().toLowerCase();
  if (v === '') return DEFAULT_MODE;
  return v === 'ip' || v === 'observe' || v === 'platform' ? v : 'ip';
}

export interface CallerPrincipal {
  readonly kind: 'key' | 'oauth' | 'platform' | 'ip';
  /** Set on `platform` only — the provider row the subject came from. */
  readonly provider?: 'chatgpt';
  /** `oai-subject-v1:<16 hex>` on `platform`; null otherwise (a key or an ip has its own column). */
  readonly hash: string | null;
  /** What the keyless meter keys on: `subject` only under METER_PRINCIPAL=platform. */
  readonly basis: 'key' | 'oauth' | 'subject' | 'ip';
  /** `oai-session-v1:<16 hex>` on `platform` when ChatGPT sent a session; null otherwise. */
  readonly sessionHash: string | null;
  /** ISO 3166 alpha-2, upper-cased, on `platform` only; never a city or a coordinate. */
  readonly country: string | null;
  /** Observations recorded on every derived row, so the share can be measured (CH2/CH3). */
  readonly subjectPresent: boolean | null;
  readonly egressMatch: EgressMatch | null;
}

/**
 * THE one fallback: a request context without a derived principal — REST, the x402 HTTP rail, a
 * test, METER_PRINCIPAL=ip, or a derivation that failed — is kind `ip` (Plan-Mode ruling Q1).
 */
const IP_PRINCIPAL: CallerPrincipal = Object.freeze({
  kind: 'ip', hash: null, basis: 'ip', sessionHash: null, country: null, subjectPresent: null, egressMatch: null,
});

/**
 * The keyless meter's bucket id — what follows `free:` in the tracker key. The principal's hash when
 * the meter keys on it, else today's ip hash (`anon` without one). Projected by exactly one caller,
 * license.ts `deriveTrackerKey` (pinned repo-wide by meter-principal.test.ts).
 */
export function meterBucketId(principal: CallerPrincipal | undefined, ipHash: string | undefined): string {
  const p = principal ?? IP_PRINCIPAL;
  return p.basis === 'subject' && p.hash ? p.hash : (ipHash || 'anon');
}

/**
 * The ONE platform row (Taxonomy: "platform subject (row `chatgpt`)"): the provider, the
 * client-registry family its connector classifies as, and the `_meta` keys it sends (Apps SDK
 * reference). A second hosted platform is a second row plus its own published-egress snapshot —
 * never a new branch.
 */
const CHATGPT_ROW = {
  provider: 'chatgpt',
  clientFamily: 'openai',
  subjectKey: 'openai/subject',
  sessionKey: 'openai/session',
  locationKey: 'openai/userLocation',
} as const;

const MAX_ID_CHARS = 256;
const ALPHA2 = /^[A-Za-z]{2}$/;
const BEARER = /^Bearer\s+(.+)$/i;

/** A non-blank string of at most 256 chars, else null. Hashed exactly as sent. */
function boundedId(v: unknown): string | null {
  return typeof v === 'string' && v.length <= MAX_ID_CHARS && v.trim() !== '' ? v : null;
}

function plainObject(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

interface Deps {
  egress: typeof import('./platform-egress.js');
  analytics: typeof import('./analytics.js');
}
let deps: Promise<Deps> | null = null;

/** Loaded once, at call time (see the header); a failed load is retried on the next call. */
function loadDeps(): Promise<Deps> {
  deps ??= Promise.all([import('./platform-egress.js'), import('./analytics.js')])
    .then(([egress, analytics]) => ({ egress, analytics }))
    .catch((e: unknown) => {
      deps = null;
      throw e;
    });
  return deps;
}

/**
 * Derive the caller's principal. `undefined` under METER_PRINCIPAL=ip and on any failure — both mean
 * today's ip bucket and NULL principal columns. Never throws.
 */
export async function resolveCallerPrincipal(input: {
  license: LicenseInfo;
  /** The raw Authorization header — read only to tell an OAuth access bearer from an API key. */
  authorization?: string | null;
  /** The caller's address as the edge delivers it (`clientIp(req)`). */
  ip?: string | null;
  userAgent?: string | null;
  /** The single JSON-RPC message (`classifyMcpRequest(...).message`). */
  message?: Readonly<Record<string, unknown>> | null;
  /**
   * edge-client.ts's ingress verdict for this request (`edgeExact(req)`): its full address lies in a
   * published prefix of its own partly-covered /24. Only a boolean `true` counts.
   */
  edgeExact?: boolean;
  env?: NodeJS.ProcessEnv;
}): Promise<CallerPrincipal | undefined> {
  const mode = resolveMeterPrincipalMode(input.env);
  if (mode === 'ip') return undefined;
  try {
    const { egress, analytics } = await loadDeps();
    const meta = plainObject(plainObject(input.message?.params)?._meta);
    const subject = boundedId(meta?.[CHATGPT_ROW.subjectKey]);
    const match = egress.chatgptEgressMatch(input.ip);
    const egressMatch: EgressMatch = match === 'partial' && input.edgeExact === true ? 'exact' : match;
    const observed = { subjectPresent: subject !== null, egressMatch };
    const { license } = input;

    if (license.bucketKey || license.key) {
      const bearer = BEARER.exec(input.authorization ?? '')?.[1];
      const kind = bearer !== undefined && OAUTH_ACCESS_SHAPE.test(bearer) ? 'oauth' : 'key';
      return { kind, hash: null, basis: kind, sessionHash: null, country: null, ...observed };
    }

    if (subject !== null && (egressMatch === 'whole' || egressMatch === 'exact') && classifyClient(input.userAgent).name === CHATGPT_ROW.clientFamily) {
      const session = boundedId(meta?.[CHATGPT_ROW.sessionKey]);
      const country = plainObject(meta?.[CHATGPT_ROW.locationKey])?.country;
      return {
        kind: 'platform',
        provider: CHATGPT_ROW.provider,
        hash: analytics.hashPlatformId('oai-subject-v1', subject),
        basis: mode === 'platform' && license.tier === 'free' ? 'subject' : 'ip',
        sessionHash: session === null ? null : analytics.hashPlatformId('oai-session-v1', session),
        country: typeof country === 'string' && ALPHA2.test(country) ? country.toUpperCase() : null,
        ...observed,
      };
    }

    return { kind: 'ip', hash: null, basis: 'ip', sessionHash: null, country: null, ...observed };
  } catch {
    return undefined;
  }
}

/**
 * R1.5 — printed ONCE by the long-lived server beside `[stepup]`: the read-back every
 * METER_PRINCIPAL flip and every snapshot refresh is verified against. Never rejects.
 */
export async function meterPrincipalBootLine(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const mode = resolveMeterPrincipalMode(env);
  try {
    const { prefixes, creationTime } = (await loadDeps()).egress.chatgptEgressSnapshot();
    return `[meter-principal] mode=${mode} providers=chatgpt prefixes=${prefixes} snapshot=${creationTime}`;
  } catch {
    return `[meter-principal] mode=${mode} providers=chatgpt prefixes=0 snapshot=unavailable`;
  }
}
