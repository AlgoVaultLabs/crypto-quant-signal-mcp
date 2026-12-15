/**
 * GROWTH-METER-PRINCIPAL-W1 CH1 — WHO a keyless call belongs to (R1.1, R1.2, R1.4 sibling domains, R1.5).
 *
 * `resolveCallerPrincipal` is the ONE derivation: key ▸ OAuth ▸ platform subject (ChatGPT) ▸ ip.
 * `platform` is granted only when ALL FOUR hold (Plan-Mode ruling Q4, whole /24s only):
 *   - the caller's /24 lies wholly inside ONE snapshot prefix of length ≤ 24;
 *   - `classifyClient(UA).name === 'openai'`;
 *   - `_meta["openai/subject"]` is a non-empty string of at most 256 chars;
 *   - METER_PRINCIPAL is not `ip`.
 * Everything else is `ip` — today's bucket (Build Rule 5: fail-safe one way).
 *
 * Token map (the CH1 gate file):
 *   PRINCIPAL_UNIT  — describe blocks "PRINCIPAL_UNIT …"
 *   SPOOF_REFUSED   — describe block  "SPOOF_REFUSED …"
 *   DEFAULT_PLATFORM — "DEFAULT_PLATFORM …" (the CH3 gate file: unset → platform)
 * The meter-side tokens live in meter-principal.test.ts.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.ALGOVAULT_IP_HASH_KEY ??= 'a'.repeat(64);

import {
  resolveCallerPrincipal,
  resolveMeterPrincipalMode,
  meterBucketId,
  meterPrincipalBootLine,
  type CallerPrincipal,
} from '../../src/lib/caller-principal.js';
import {
  chatgptEgressMatch,
  chatgptEgressSnapshot,
  anthropicEgressNetworks,
} from '../../src/lib/platform-egress.js';
import { hashIp, hashPlatformId } from '../../src/lib/analytics.js';
import type { LicenseInfo } from '../../src/types.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SNAPSHOT_PATH = resolve(ROOT, 'src/lib/egress-data/chatgpt-connectors.json');

// IPs as the edge delivers them: Cloudflare masks CF-Connecting-IP to the /24 network address.
const WHOLE_IP = '9.129.7.0';        // inside 9.129.0.0/16
const WHOLE_IP_2 = '199.47.143.0';   // inside 199.47.142.0/23
const PARTIAL_IP = '20.170.184.0';   // a /24 holding only small (/26–/32) OpenAI prefixes
const NONE_IP = '8.8.8.0';
const ANTHROPIC_IP = '160.79.104.0';
const OPENAI_UA = 'openai-mcp/1.0.0';

// Fixture keys follow the secret-scan rule: at most four distinct hex digits.
const FREE_KEY = 'av_free_' + 'a1'.repeat(12);
const OAUTH_BEARER = 'avat_' + 'ab'.repeat(24);

const anonymous: LicenseInfo = { tier: 'free', key: null, outcome: 'ABSENT', anonymous: true };
const keyed: LicenseInfo = { tier: 'free', key: FREE_KEY, outcome: 'RESOLVED' };
const claimed: LicenseInfo = { tier: 'free', key: FREE_KEY, bucketKey: 'free:v2:a1a1b2b2a1a1b2b2', outcome: 'RESOLVED', anonymous: true };
const paid: LicenseInfo = { tier: 'starter', key: 'av_live_' + 'd4'.repeat(12), outcome: 'RESOLVED' };

function msg(meta?: unknown): Record<string, unknown> {
  const params: Record<string, unknown> = { name: 'get_trade_call', arguments: { coin: 'BTC' } };
  if (meta !== undefined) params._meta = meta;
  return { jsonrpc: '2.0', id: 1, method: 'tools/call', params };
}
const SUBJECT = 'v1/subj-RAW-7f3c';
const SESSION = 'v1/sess-RAW-2b9d';
const chatgpt = (over: Record<string, unknown> = {}) =>
  msg({ 'openai/subject': SUBJECT, 'openai/session': SESSION, 'openai/userLocation': { country: 'us', city: 'Springfield' }, ...over });

const derive = (o: { license?: LicenseInfo; ip?: string | null; ua?: string | null; message?: Record<string, unknown> | null; authorization?: string; mode?: string; edgeExact?: boolean }) =>
  resolveCallerPrincipal({
    license: o.license ?? anonymous,
    authorization: o.authorization,
    ip: o.ip === undefined ? WHOLE_IP : o.ip,
    userAgent: o.ua === undefined ? OPENAI_UA : o.ua,
    message: o.message === undefined ? chatgpt() : o.message,
    env: o.mode === undefined ? {} : { METER_PRINCIPAL: o.mode },
    ...(o.edgeExact === undefined ? {} : { edgeExact: o.edgeExact }),
  });

afterEach(() => { vi.unstubAllEnvs(); });

describe('R1.1 — the snapshot is the fetched file verbatim + fetched_at', () => {
  const text = readFileSync(SNAPSHOT_PATH, 'utf8');
  const snap = JSON.parse(text) as { creationTime: string; prefixes: Array<Record<string, string>>; fetched_at: string };

  it('pins the prefix count, creationTime and fetched_at', () => {
    expect(Object.keys(snap)).toEqual(['creationTime', 'prefixes', 'fetched_at']);
    expect(snap.prefixes).toHaveLength(400);
    expect(snap.creationTime).toBe('2026-12-10T23:20:01.620165');
    expect(snap.fetched_at).toBe('2026-12-11T12:37:16Z');
    for (const p of snap.prefixes) expect(Object.keys(p)).toEqual(['ipv4Prefix']);
  });

  it('is byte-verbatim: removing the fetched_at suffix restores the fetched bytes (sha256 of the download)', () => {
    const fetched = text.replace(/, "fetched_at": "[^"]*"\}\n$/, '}');
    expect(fetched).not.toBe(text);
    expect(createHash('sha256').update(fetched).digest('hex')).toBe('8459bb6299494fff04e943172bb0d5233cd72b58e53659c6f5f39ed16b431a33');
  });

  it('the module serves the same snapshot it was built from', () => {
    expect(chatgptEgressSnapshot()).toEqual({ prefixes: 400, creationTime: '2026-12-10T23:20:01.620165', fetchedAt: '2026-12-11T12:37:16Z' });
  });
});

describe('PRINCIPAL_UNIT — egress matching is per /24 (the edge masks to /24)', () => {
  it.each([
    [WHOLE_IP, 'whole'], ['9.129.7.42', 'whole'], [WHOLE_IP_2, 'whole'], ['199.47.142.0', 'whole'],
    [`::ffff:${WHOLE_IP}`, 'whole'],
    [PARTIAL_IP, 'partial'], ['74.7.36.0', 'partial'], ['100.31.168.0', 'partial'],
    [NONE_IP, 'none'], ['199.47.144.0', 'none'], ['9.130.0.0', 'none'], [ANTHROPIC_IP, 'none'],
    ['2001:db8::1', 'none'], ['', 'none'], ['unknown', 'none'], [null, 'none'], [undefined, 'none'],
  ])('%j → %s', (ip, want) => {
    expect(chatgptEgressMatch(ip as string | null | undefined)).toBe(want);
  });

  it('the ChatGPT snapshot and the Anthropic egress range share no /24 (the challenge stays inert for ChatGPT)', () => {
    const anth = anthropicEgressNetworks();
    expect(anth.length).toBeGreaterThan(0);
    for (const n of anth) expect(chatgptEgressMatch(n)).toBe('none');
  });
});

describe('PRINCIPAL_UNIT — the ONE derivation: key ▸ OAuth ▸ platform subject ▸ ip', () => {
  it('a ChatGPT caller on a whole /24 with a subject is a platform principal (shape R1.2)', async () => {
    const p = (await derive({})) as CallerPrincipal;
    expect(p).toMatchObject({ kind: 'platform', provider: 'chatgpt', basis: 'subject', subjectPresent: true, egressMatch: 'whole', country: 'US' });
    expect(p.hash).toMatch(/^oai-subject-v1:[0-9a-f]{16}$/);
    expect(p.sessionHash).toMatch(/^oai-session-v1:[0-9a-f]{16}$/);
    expect(Object.keys(p).sort()).toEqual(['basis', 'country', 'egressMatch', 'hash', 'kind', 'provider', 'sessionHash', 'subjectPresent']);
  });

  it('DEFAULT_PLATFORM: basis follows the mode — unset and platform meter on the subject, observe on ip', async () => {
    expect((await derive({}))?.basis).toBe('subject');
    expect((await derive({ mode: 'observe' }))?.basis).toBe('ip');
    expect((await derive({ mode: 'platform' }))?.basis).toBe('subject');
  });

  it('a subject is hashed deterministically, and two subjects never share a hash', async () => {
    const a1 = await derive({ mode: 'platform' });
    const a2 = await derive({ mode: 'platform', ip: WHOLE_IP_2 });
    const b = await derive({ mode: 'platform', message: chatgpt({ 'openai/subject': 'v1/subj-OTHER' }) });
    expect(a1?.hash).toBe(a2?.hash);
    expect(b?.hash).not.toBe(a1?.hash);
    expect(a1?.hash).toBe(hashPlatformId('oai-subject-v1', SUBJECT));
    expect(a1?.sessionHash).toBe(hashPlatformId('oai-session-v1', SESSION));
  });

  it('a credential outranks the platform: an API key is kind key, an OAuth bearer kind oauth', async () => {
    expect(await derive({ license: keyed, mode: 'platform' })).toMatchObject({ kind: 'key', basis: 'key', hash: null, sessionHash: null, country: null });
    expect(await derive({ license: claimed, mode: 'platform' })).toMatchObject({ kind: 'key', basis: 'key', hash: null });
    expect(await derive({ license: paid, mode: 'platform' })).toMatchObject({ kind: 'key', basis: 'key' });
    expect(await derive({ license: keyed, mode: 'platform', authorization: `Bearer ${OAUTH_BEARER}` })).toMatchObject({ kind: 'oauth', basis: 'oauth', hash: null });
    // The observations are still recorded on a credentialed row.
    expect(await derive({ license: keyed })).toMatchObject({ subjectPresent: true, egressMatch: 'whole' });
  });

  it('an anonymous caller without a valid subject is kind ip, its observations recorded', async () => {
    expect(await derive({ message: msg() })).toEqual({ kind: 'ip', hash: null, basis: 'ip', sessionHash: null, country: null, subjectPresent: false, egressMatch: 'whole' });
    expect(await derive({ message: null, ip: NONE_IP })).toMatchObject({ kind: 'ip', subjectPresent: false, egressMatch: 'none' });
  });

  it('country is ISO alpha-2 only, upper-cased, and only on a platform principal', async () => {
    for (const [loc, want] of [[{ country: 'gb' }, 'GB'], [{ country: 'USA' }, null], [{ country: 'U1' }, null], [{ country: 12 }, null], ['US', null], [null, null], [undefined, null]] as const) {
      const p = await derive({ message: chatgpt({ 'openai/userLocation': loc }) });
      expect(p?.country).toBe(want);
    }
    expect((await derive({ ip: PARTIAL_IP }))?.country).toBeNull();
  });

  it('a session outside the bounds is not hashed; the principal stands without it', async () => {
    for (const s of ['', '   ', 'x'.repeat(257), 42, { id: 'x' }, null]) {
      const p = await derive({ message: chatgpt({ 'openai/session': s }) });
      expect(p).toMatchObject({ kind: 'platform', sessionHash: null });
    }
  });
});

describe('SPOOF_REFUSED — every condition is necessary; a missing one is today\'s ip bucket', () => {
  it('a valid subject from a non-snapshot IP → ip (R1.2 spoof test)', async () => {
    for (const ip of [NONE_IP, ANTHROPIC_IP, '2001:db8::1', '', null]) {
      const p = await derive({ ip, mode: 'platform' });
      expect(p).toMatchObject({ kind: 'ip', basis: 'ip', hash: null, subjectPresent: true });
    }
  });

  it('a valid subject from a /24 only PARTLY covered by the snapshot → ip (Q4: whole /24s only)', async () => {
    for (const ip of [PARTIAL_IP, '74.7.36.0', '100.31.168.0']) {
      const p = await derive({ ip, mode: 'platform' });
      expect(p).toMatchObject({ kind: 'ip', basis: 'ip', hash: null, sessionHash: null, egressMatch: 'partial', subjectPresent: true });
    }
  });

  it('a valid subject on a whole /24 from a non-openai client → ip', async () => {
    for (const ua of ['python-requests/2.31.0', 'Claude-User', 'curl/8.4.0', '', null]) {
      const p = await derive({ ua, mode: 'platform' });
      expect(p).toMatchObject({ kind: 'ip', basis: 'ip', hash: null, egressMatch: 'whole' });
    }
  });

  it('a subject that is not a non-empty string of at most 256 chars → ip', async () => {
    expect((await derive({ mode: 'platform', message: chatgpt({ 'openai/subject': 'x'.repeat(256) }) }))?.kind).toBe('platform');
    for (const s of ['', '   ', 'x'.repeat(257), 42, true, { id: SUBJECT }, [SUBJECT], null]) {
      const p = await derive({ mode: 'platform', message: chatgpt({ 'openai/subject': s }) });
      expect(p).toMatchObject({ kind: 'ip', basis: 'ip', hash: null, subjectPresent: false });
    }
  });

  it('a malformed envelope never throws and never grants', async () => {
    for (const m of [{ params: 'x' }, { params: { _meta: 'x' } }, { params: { _meta: [SUBJECT] } }, { params: null }, {}]) {
      const p = await derive({ mode: 'platform', message: m });
      expect(p).toMatchObject({ kind: 'ip', subjectPresent: false });
    }
  });

  it('METER_PRINCIPAL=ip derives nothing at all (today, byte for byte)', async () => {
    expect(await derive({ mode: 'ip' })).toBeUndefined();
    expect(await derive({ mode: ' IP ' })).toBeUndefined();
  });

  it('an unknown mode is ip (Build Rule 5)', async () => {
    for (const m of ['platfrom', '1', 'on', 'true']) expect(await derive({ mode: m })).toBeUndefined();
  });

  it('without a usable hash key the derivation refuses (undefined → ip), it never throws', async () => {
    vi.stubEnv('ALGOVAULT_IP_HASH_KEY', '');
    await expect(derive({ mode: 'platform' })).resolves.toBeUndefined();
  });
});

// ── GROWTH-METER-EXACT-RANGE-W1 R3 — `exact`: a partly-covered /24, trusted on its full address ──
// `edgeExact` is edge-client.ts's ingress verdict (the full address lies in a published prefix of the
// caller's own /24); its own fail-closed table lives in edge-client.test.ts.

describe('EXACT — partial ∧ edgeExact → exact, and platform is granted on whole ∨ exact', () => {
  it('a ChatGPT caller on a partly-covered /24 whose address checked out is a platform principal', async () => {
    for (const ip of [PARTIAL_IP, '74.7.36.0', '100.31.168.0']) {
      const p = (await derive({ ip, edgeExact: true })) as CallerPrincipal;
      expect(p).toMatchObject({ kind: 'platform', provider: 'chatgpt', basis: 'subject', subjectPresent: true, egressMatch: 'exact', country: 'US' });
      expect(p.hash).toBe(hashPlatformId('oai-subject-v1', SUBJECT));
    }
  });

  it('basis follows the mode exactly as on a whole /24: observe meters on ip, platform on the subject', async () => {
    expect((await derive({ ip: PARTIAL_IP, edgeExact: true, mode: 'observe' }))?.basis).toBe('ip');
    expect((await derive({ ip: PARTIAL_IP, edgeExact: true, mode: 'platform' }))?.basis).toBe('subject');
    const exact = await derive({ ip: PARTIAL_IP, edgeExact: true, mode: 'platform' });
    const whole = await derive({ ip: WHOLE_IP, mode: 'platform' });
    expect(exact?.hash).toBe(whole?.hash);
    expect(meterBucketId(exact, 'v2:a1a1b2b2a1a1b2b2')).toBe(exact!.hash);
  });

  it('exact still needs every other condition: openai client, a bounded subject, no credential, mode ≠ ip', async () => {
    expect(await derive({ ip: PARTIAL_IP, edgeExact: true, ua: 'curl/8.4.0', mode: 'platform' })).toMatchObject({ kind: 'ip', basis: 'ip', hash: null, egressMatch: 'exact' });
    expect(await derive({ ip: PARTIAL_IP, edgeExact: true, message: msg(), mode: 'platform' })).toMatchObject({ kind: 'ip', subjectPresent: false, egressMatch: 'exact' });
    expect(await derive({ ip: PARTIAL_IP, edgeExact: true, license: keyed, mode: 'platform' })).toMatchObject({ kind: 'key', basis: 'key', egressMatch: 'exact' });
    expect(await derive({ ip: PARTIAL_IP, edgeExact: true, mode: 'ip' })).toBeUndefined();
  });
});

describe('FAIL_CLOSED — without the ingress verdict a partial /24 stays partial; whole and none never move', () => {
  it('partial without edgeExact (absent or false) → partial, ip', async () => {
    for (const edgeExact of [undefined, false]) {
      expect(await derive({ ip: PARTIAL_IP, edgeExact, mode: 'platform' })).toMatchObject({ kind: 'ip', basis: 'ip', hash: null, egressMatch: 'partial' });
    }
  });

  it('only a boolean true counts: a truthy non-boolean is not a verdict', async () => {
    for (const v of ['true', 1, {}, [true]]) {
      expect(await derive({ ip: PARTIAL_IP, edgeExact: v as never, mode: 'platform' })).toMatchObject({ kind: 'ip', egressMatch: 'partial' });
    }
  });

  it('a whole /24 is whole and a none /24 (or IPv6, or no address) is none, whatever edgeExact says', async () => {
    for (const edgeExact of [undefined, false, true]) {
      expect(await derive({ ip: WHOLE_IP, edgeExact, mode: 'platform' })).toMatchObject({ kind: 'platform', egressMatch: 'whole' });
      expect(await derive({ ip: WHOLE_IP_2, edgeExact, mode: 'platform' })).toMatchObject({ kind: 'platform', egressMatch: 'whole' });
      for (const ip of [NONE_IP, '198.51.100.0', ANTHROPIC_IP, '2001:db8::1', '', null]) {
        expect(await derive({ ip, edgeExact, mode: 'platform' })).toMatchObject({ kind: 'ip', basis: 'ip', egressMatch: 'none' });
      }
    }
  });
});

describe('PRINCIPAL_UNIT / DEFAULT_PLATFORM — the mode resolver', () => {
  it.each([
    [undefined, 'platform'], ['', 'platform'], ['  ', 'platform'],
    ['observe', 'observe'], [' Observe ', 'observe'],
    ['platform', 'platform'], ['PLATFORM', 'platform'],
    ['ip', 'ip'], ['IP', 'ip'],
    ['platfrom', 'ip'], ['1', 'ip'], ['off', 'ip'],
  ])('METER_PRINCIPAL=%j → %s (unset is the default, platform; unknown is ip)', (raw, want) => {
    expect(resolveMeterPrincipalMode(raw === undefined ? {} : { METER_PRINCIPAL: raw })).toBe(want);
  });
});

describe('PRINCIPAL_UNIT — the meter bucket id has ONE fallback', () => {
  it('no principal (REST, x402, tests, METER_PRINCIPAL=ip) → today\'s ip hash, then anon', () => {
    expect(meterBucketId(undefined, 'v2:a1a1b2b2a1a1b2b2')).toBe('v2:a1a1b2b2a1a1b2b2');
    expect(meterBucketId(undefined, undefined)).toBe('anon');
    expect(meterBucketId(undefined, '')).toBe('anon');
  });

  it('a principal keys the bucket only when its basis is the subject', async () => {
    const observe = await derive({ mode: 'observe' });
    const platform = await derive({ mode: 'platform' });
    expect(meterBucketId(observe, 'v2:a1a1b2b2a1a1b2b2')).toBe('v2:a1a1b2b2a1a1b2b2');
    expect(meterBucketId(platform, 'v2:a1a1b2b2a1a1b2b2')).toBe(platform!.hash);
  });
});

describe('R1.4 — sibling hash domains: one key, the domain in the preimage AND the value', () => {
  it('a subject spelled like another domain\'s input hashes differently', () => {
    for (const v of [WHOLE_IP, 'unknown', 'oauth-identity:abc', SUBJECT]) {
      const subj = hashPlatformId('oai-subject-v1', v);
      const sess = hashPlatformId('oai-session-v1', v);
      const ip = hashIp(v);
      expect(subj).toMatch(/^oai-subject-v1:[0-9a-f]{16}$/);
      expect(sess).toMatch(/^oai-session-v1:[0-9a-f]{16}$/);
      const mac = (h: string) => h.slice(h.indexOf(':') + 1);
      expect(new Set([mac(subj), mac(sess), mac(ip)]).size).toBe(3);
    }
  });

  it('refuses rather than defaults without a key', () => {
    vi.stubEnv('ALGOVAULT_IP_HASH_KEY', '');
    expect(() => hashPlatformId('oai-subject-v1', SUBJECT)).toThrow();
  });
});

describe('R1.5 — the boot line', () => {
  it.each([
    [{}, 'platform'], [{ METER_PRINCIPAL: 'ip' }, 'ip'], [{ METER_PRINCIPAL: 'observe' }, 'observe'], [{ METER_PRINCIPAL: 'platform' }, 'platform'], [{ METER_PRINCIPAL: 'bogus' }, 'ip'],
  ])('%j → mode=%s with the pinned snapshot', async (env, mode) => {
    await expect(meterPrincipalBootLine(env)).resolves.toBe(
      `[meter-principal] mode=${mode} providers=chatgpt prefixes=400 snapshot=2026-12-10T23:20:01.620165`,
    );
  });
});
