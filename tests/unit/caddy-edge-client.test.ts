/**
 * GROWTH-METER-EXACT-RANGE-W1 R4 — CADDY_PIN (Plan-Mode ruling Q5): the api block's two new
 * directives, verbatim and in place. The map line is GROWTH-METER-EXACT-CHAIN-W1's.
 *
 *   1. `map` turns X-Forwarded-For into {av_edge_client} = `a.b.c.d;h1;h2;h3`: the LAST address in full,
 *      then the /24 of each earlier IPv4 hop, at most 3. A hop that is no dotted quad (IPv6, `unknown`,
 *      at most 64 characters) leaves its field empty. Anything else — a 4th hop, a longer one, a last
 *      element that is no dotted quad, no header — gives the default "-", so the header always carries a
 *      value and a client-sent copy is always overwritten. Several header lines read as one chain (Caddy
 *      joins them with ","). Cloudflare always writes the caller's own address into the chain: where that
 *      is not the last element, it is a hop in the caller's own /24, and the app refuses (PROOF, below).
 *   2. `header_up X-AV-Edge-Client {av_edge_client}` sits in the api block's FINAL handle only — the
 *      one that serves /mcp — after that handle's three existing header_up lines.
 *   3. Neither name appears anywhere else in the file.
 *   4. Review-1 F1: of those three, ONLY the X-Real-IP line changes — it appends the mark `;av-edge`,
 *      the one thing the app trusts the edge header on (edge-client.ts). This handle overwrites
 *      X-Real-IP in BASE and head alike, so a pre-wave Caddy, which passes a client's X-AV-Edge-Client
 *      through, never marks a request. The mark appears on that line and nowhere else.
 *   5. Review-1 F4: no `debug` global option and no `level DEBUG` anywhere. reverse_proxy's DEBUG
 *      round-trip entry logs the upstream request's headers, which now carry the full address.
 *   6. Review-2 F1: the other site blocks forward a client's own X-Real-IP, mark and all, so none of
 *      them may route /mcp — the one route that reads the verdict — to the app. Every other proxy to
 *      the app sits in a literal `handle /<path>` that matches neither /mcp nor /mcp/ and rewrites
 *      nothing.
 *
 * "All else identical to BASE" was proven ONCE, at the wave (`git diff aa471a2d..<landed> -- Caddyfile`
 * shows only the added lines and the one ruled X-Real-IP line; vault
 * audits/GROWTH-METER-EXACT-RANGE-W1-evidence.md). Deliberately not a permanent whole-file sha: that
 * would turn every later, unrelated Caddyfile edit red.
 * The runtime behaviour is proven against the host's own Caddy 2.6.2 (R6, same evidence file; the chain
 * line: vault audits/GROWTH-METER-EXACT-CHAIN-W1-evidence.md, R4).
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { BlockList } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleMatches } from '../../scripts/check-caddy-route-parity.mjs';
import { chatgptExactMatch } from '../../src/lib/platform-egress.js';
import snapshot from '../../src/lib/egress-data/chatgpt-connectors.json';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CADDYFILE = fs.readFileSync(path.join(ROOT, 'Caddyfile'), 'utf8');
const LINES = CADDYFILE.split('\n');

/** One earlier hop and its comma: the /24 of an IPv4 address (captured), or anything of at most 64 characters (not). */
const HOP = String.raw`(?:(?:\s*([0-9]{1,3}(?:\.[0-9]{1,3}){2})\.[0-9]{1,3}\s*|[^,]{0,64}),)?`;
/** The last element: one dotted quad, captured whole. */
const LAST = String.raw`\s*([0-9]{1,3}(?:\.[0-9]{1,3}){3})\s*`;
const MAP_BLOCK = [
  '    map {http.request.header.X-Forwarded-For} {av_edge_client} {',
  `        ~^${HOP}${HOP}${HOP}${LAST}$ ` + '"${4};${1};${2};${3}"',
  '        default "-"',
  '    }',
];
const HEADER_UP = '            header_up X-AV-Edge-Client {av_edge_client}';
const MARK = ';av-edge';
const BASE_REAL_IP_LINE = '            header_up X-Real-IP {http.request.header.CF-Connecting-IP}';
const MARKED_REAL_IP_LINE = '            header_up X-Real-IP "{http.request.header.CF-Connecting-IP};av-edge"';
const FINAL_HANDLE = [
  '    handle {',
  '        reverse_proxy localhost:3000 {',
  MARKED_REAL_IP_LINE,
  '            header_up X-Forwarded-For {http.request.header.CF-Connecting-IP}',
  '            header_up X-Forwarded-Proto {scheme}',
  HEADER_UP,
  '        }',
  '    }',
];

const stripComment = (line: string): string => line.replace(/(^|\s)#.*$/, '');
const braces = (line: string): number => {
  const c = stripComment(line);
  return (c.match(/\{/g) ?? []).length - (c.match(/\}/g) ?? []).length;
};

/** [first, last] line index of the site block opened by the line exactly equal to `opener`. */
function siteBlock(lines: string[], opener: string): [number, number] | null {
  const at = lines.indexOf(opener);
  if (at === -1) return null;
  let depth = 0;
  for (let i = at; i < lines.length; i++) {
    depth += braces(lines[i]);
    if (depth === 0) return [at, i];
  }
  return null;
}

/** Every index where `seq` occurs as consecutive lines of `lines`. */
const occurrences = (lines: string[], seq: string[]): number[] =>
  lines.flatMap((_, i) => (seq.every((s, k) => lines[i + k] === s) ? [i] : []));

/** Brace depth of the line at `index`, counted from the opener of the block that holds it. */
const depthAt = (lines: string[], from: number, index: number): number =>
  lines.slice(from, index).reduce((d, l) => d + braces(l), 0);

/**
 * The map as a function of X-Forwarded-For, read from the FILE's own lines (regex, output, default), so an
 * edit to the Caddyfile moves the table and the proof below, not only the pin. Caddy's regexes are Go RE2;
 * JS agrees on these inputs: the host's own Caddy 2.6.2 ran the same table (GROWTH-METER-EXACT-CHAIN-W1 R4).
 */
function mapOf(lines: string[]): (xff: string) => string {
  const at = lines.indexOf(MAP_BLOCK[0]);
  const mapping = /^\s*~(\S+) "([^"]*)"$/.exec(lines[at + 1] ?? '');
  const fallback = /^\s*default "([^"]*)"$/.exec(lines[at + 2] ?? '');
  if (at === -1 || !mapping || !fallback) throw new Error('the map block does not read as one regex line and a default');
  const re = new RegExp(mapping[1]);
  return (xff) => {
    const groups = re.exec(xff);
    return groups ? mapping[2].replace(/\$\{(\d+)\}/g, (_, n: string) => groups[Number(n)] ?? '') : fallback[1];
  };
}

describe('CADDY_PIN — the api block carries the map and the header_up verbatim, in place', () => {
  const api = siteBlock(LINES, 'api.algovault.com {');

  it('the api block exists and is closed', () => {
    expect(api).not.toBeNull();
  });

  it('the map block appears exactly once in the file, at the top level of the api block', () => {
    const [open, close] = api!;
    const at = occurrences(LINES, MAP_BLOCK);
    expect(at).toHaveLength(1);
    expect(at[0]).toBeGreaterThan(open);
    expect(at[0] + MAP_BLOCK.length - 1).toBeLessThan(close);
    expect(depthAt(LINES, open, at[0])).toBe(1);
  });

  it('the final handle of the api block is the /mcp proxy: X-Real-IP marked, the other 2 existing header_up lines unchanged, then the new one', () => {
    const [, close] = api!;
    expect(LINES.slice(close - FINAL_HANDLE.length, close)).toEqual(FINAL_HANDLE);
    expect(LINES[close]).toBe('}');
  });

  it('the mark appears on that one X-Real-IP line and nowhere else in the file (comments aside); the BASE line is gone', () => {
    const marked = LINES.flatMap((l, i) => (stripComment(l).includes(MARK) ? [i] : []));
    expect(marked.map((i) => LINES[i])).toEqual([MARKED_REAL_IP_LINE]);
    expect(LINES.filter((l) => l === BASE_REAL_IP_LINE)).toEqual([]);
  });

  it('the header_up appears exactly once in the file', () => {
    expect(LINES.filter((l) => l === HEADER_UP)).toHaveLength(1);
    expect(occurrences(LINES, FINAL_HANDLE)).toHaveLength(1);
  });

  it('neither name appears outside the api block, and inside it only where pinned (comments aside)', () => {
    const [open, close] = api!;
    LINES.forEach((line, i) => {
      if (/av_edge_client|x-av-edge-client/i.test(line)) expect(i > open && i < close, `line ${i + 1}`).toBe(true);
    });
    const directives = LINES.slice(open, close + 1).map(stripComment).join('\n');
    expect(directives.match(/av_edge_client/g)).toHaveLength(2); // the map's destination + the header_up value
    expect(directives.match(/x-av-edge-client/gi)).toHaveLength(1); // the header_up name
  });

  it('the pin can fail: a re-indented, edited or dropped directive is not found where it is pinned', () => {
    const at = occurrences(LINES, MAP_BLOCK)[0];
    expect(at).toBeDefined();
    const reindented = LINES.map((l, i) => (i >= at && i < at + MAP_BLOCK.length ? `    ${l}` : l));
    expect(occurrences(reindented, MAP_BLOCK)).toHaveLength(0);
    const edited = LINES.map((l) => (l === MAP_BLOCK[1] ? l.replace('~^', '~^(?:.*,)?') : l)); // any chain, its hops unseen
    expect(edited).not.toEqual(LINES);
    expect(occurrences(edited, MAP_BLOCK)).toHaveLength(0);
    const dropped = LINES.filter((l) => l !== HEADER_UP);
    const [, close] = siteBlock(dropped, 'api.algovault.com {')!;
    expect(dropped.slice(close - FINAL_HANDLE.length, close)).not.toEqual(FINAL_HANDLE);
    const unmarked = LINES.map((l) => (l === MARKED_REAL_IP_LINE ? BASE_REAL_IP_LINE : l));
    expect(occurrences(unmarked, FINAL_HANDLE)).toHaveLength(0);
  });
});

/** Every directive line (comments aside) that turns Caddy's DEBUG logging on: the global `debug` option or a `level DEBUG`. */
const debugLogging = (lines: string[]): string[] =>
  lines.map(stripComment).filter((l) => /^\s*debug\s*$/i.test(l) || /^\s*level\s+debug\s*$/i.test(l));

describe('CADDY_PIN — no Caddy DEBUG logging, which would journal the upstream headers and so the full address (review-1 F4)', () => {
  it('the Caddyfile has no `debug` global option and no `level DEBUG`', () => {
    expect(debugLogging(LINES)).toEqual([]);
  });

  it('the pin can fail: a global `debug`, a `level DEBUG` or a `level debug` is found; a comment or a /debug path is not', () => {
    expect(debugLogging(['{', '    debug', '}', ...LINES])).toEqual(['    debug']);
    const api = LINES.indexOf('api.algovault.com {');
    const withLevel = (level: string) => [...LINES.slice(0, api + 1), '    log {', `        level ${level}`, '    }', ...LINES.slice(api + 1)];
    expect(debugLogging(withLevel('DEBUG'))).toEqual(['        level DEBUG']);
    expect(debugLogging(withLevel('debug'))).toEqual(['        level debug']);
    expect(debugLogging(withLevel('INFO'))).toEqual([]);
    expect(debugLogging(['    # debug', '    handle /debug/client-ip {', '        # level DEBUG'])).toEqual([]);
  });
});

/** Line index of the `}` that closes the block opened on line `at` (-1: never closed). */
function closeOf(lines: string[], at: number): number {
  let depth = 0;
  for (let i = at; i < lines.length; i++) {
    depth += braces(lines[i]);
    if (depth === 0) return i;
  }
  return -1;
}

/** A line naming the app (port 3000, any host form) as an upstream: `reverse_proxy`, `forward_auth` or a `to` subdirective. */
const namesApp = (line: string): boolean => {
  const c = stripComment(line);
  return /^\s*(?:reverse_proxy|forward_auth|to)\s/.test(c) && /:3000(?![0-9])/.test(c);
};

/**
 * Every line that proxies to the app, read line by line over the WHOLE file — every site block, and a
 * pathless `handle {}` too, which apexProxyHandles (apex `handle /PATH` openers only) never sees — with
 * the line of the innermost `handle` holding it (-1: none).
 */
function appProxies(lines: string[]): Array<{ line: number; handle: number }> {
  const open: number[] = []; // the line of each `{` not yet closed
  const found: Array<{ line: number; handle: number }> = [];
  lines.forEach((l, i) => {
    if (namesApp(l)) {
      const handle = [...open].reverse().find((j) => /^\s*handle\s/.test(stripComment(lines[j])));
      found.push({ line: i, handle: handle ?? -1 });
    }
    for (const ch of stripComment(l)) {
      if (ch === '{') open.push(i);
      else if (ch === '}') open.pop();
    }
  });
  return found;
}

/** The api final handle's reverse_proxy line (the one app proxy that serves /mcp, and marks it), or -1. */
function apiFinalProxy(lines: string[]): number {
  const api = siteBlock(lines, 'api.algovault.com {');
  if (!api) return -1;
  const at = api[1] - FINAL_HANDLE.length;
  return FINAL_HANDLE.every((s, k) => lines[at + k] === s) ? at + 1 : -1;
}

/** A literal path: no `filepath.Match` glob (`* ? [ ] \`) and no placeholder (`{ }`), but one trailing `*`. */
const LITERAL_PATH = /^\/[^*?[\]{}\\]*\*?$/;
const REWRITES_PATH = /^\s*(?:rewrite|uri|try_files|handle_path)(?:\s|$)/;

/** Why an app proxy held by the `handle` on line `handle` (-1: none) could serve /mcp, or null when it cannot. */
function servesMcp(lines: string[], handle: number): string | null {
  if (handle === -1) return 'in no handle';
  const tokens = stripComment(lines[handle]).trim().split(/\s+/);
  const p = tokens.length === 3 && tokens[2] === '{' ? tokens[1] : '';
  if (!LITERAL_PATH.test(p)) return `in \`handle ${p || '{'}\`: no literal path`;
  const lower = p.toLowerCase(); // Express routes ignore case, and a trailing slash, by default
  if (handleMatches(lower, '/mcp') || handleMatches(lower, '/mcp/')) return `in \`handle ${p}\`: matches /mcp`;
  const close = closeOf(lines, handle);
  if (close === -1) return `in \`handle ${p}\`: never closed`;
  if (lines.slice(handle + 1, close).some((l) => REWRITES_PATH.test(stripComment(l)))) return `in \`handle ${p}\`: rewrites the path`;
  return null;
}

/** Every app proxy but the api final handle's that could serve /mcp, as `line N: why`. */
const mcpRoutes = (lines: string[]): string[] => {
  const pinned = apiFinalProxy(lines);
  return appProxies(lines).flatMap(({ line, handle }) => {
    const why = line === pinned ? null : servesMcp(lines, handle);
    return why ? [`line ${line + 1}: ${why}`] : [];
  });
};

describe('CADDY_PIN — only the api final handle can route /mcp to the app (review-2 F1)', () => {
  it('every other proxy to the app sits in a literal `handle /<path>` that matches neither /mcp nor /mcp/ and rewrites nothing', () => {
    expect(mcpRoutes(LINES)).toEqual([]);
  });

  it('the scan reads the whole file: it finds the api final proxy, and the others', () => {
    const pinned = apiFinalProxy(LINES);
    expect(pinned).toBeGreaterThan(-1);
    const found = appProxies(LINES).map((p) => p.line);
    expect(found).toContain(pinned);
    expect(found.length).toBeGreaterThan(1);
  });

  const apex = LINES.indexOf('algovault.com {');
  const api = LINES.indexOf('api.algovault.com {');
  /** The file with `block` inserted directly after its line `at`. */
  const withBlock = (at: number, block: string[]): string[] => [...LINES.slice(0, at + 1), ...block, ...LINES.slice(at + 1)];
  /** A handle opened by `opener`, holding one proxy line. */
  const handle = (opener: string, proxy = 'reverse_proxy localhost:3000'): string[] => [`    ${opener}`, `        ${proxy}`, '    }'];

  it.each([
    // the three copies review 2 names
    ['an apex `handle /mcp {}`', withBlock(apex, handle('handle /mcp {'))],
    ['an apex pathless `handle {}`', withBlock(apex, handle('handle {'))],
    ['a new site block holding a bare `reverse_proxy 127.0.0.1:3000`', [...LINES, 'mcp.algovault.com {', '    reverse_proxy 127.0.0.1:3000', '}']],
    // case and a trailing slash, as Express routes them; a prefix; a glob; a named matcher
    ['an apex `handle /MCP {}`', withBlock(apex, handle('handle /MCP {'))],
    ['an apex `handle /mcp/ {}`', withBlock(apex, handle('handle /mcp/ {'))],
    ['an apex `handle /mcp/* {}`', withBlock(apex, handle('handle /mcp/* {'))],
    ['an apex `handle /mc* {}`', withBlock(apex, handle('handle /mc* {'))],
    ['an apex `handle /* {}`', withBlock(apex, handle('handle /* {'))],
    ['an apex `handle /m?p {}`', withBlock(apex, handle('handle /m?p {'))],
    ['an apex `handle @mcp {}`', withBlock(apex, handle('handle @mcp {'))],
    // other host forms, and a `to` subdirective
    ['an apex `handle /mcp {}` to http://[::1]:3000', withBlock(apex, handle('handle /mcp {', 'reverse_proxy http://[::1]:3000'))],
    ['a pathless handle naming the app in a `to` line', withBlock(apex, ['    handle {', '        reverse_proxy {', '            to 127.0.0.1:3000', '        }', '    }'])],
    // a path handle that rewrites, and the api block ahead of its final handle
    ['an apex `handle /x {}` that rewrites to /mcp', withBlock(apex, ['    handle /x {', '        rewrite * /mcp', '        reverse_proxy localhost:3000', '    }'])],
    ['an api `handle /mcp {}` ahead of the final handle', withBlock(api, handle('handle /mcp {'))],
  ])('the pin can fail: %s is found', (_, copy) => {
    expect(mcpRoutes(copy)).toHaveLength(mcpRoutes(LINES).length + 1); // judged against the file as it stands, so only the pin above reds on a bad file
  });

  it.each([
    ['an apex `handle /mcp-docs {}`', withBlock(apex, handle('handle /mcp-docs {'))],
    ['an apex `handle /api/mcp {}`', withBlock(apex, handle('handle /api/mcp {'))],
    ['a pathless handle proxying to port 8000', withBlock(apex, handle('handle {', 'reverse_proxy 127.0.0.1:8000'))],
    ['a commented-out `handle /mcp {}`', withBlock(apex, ['    # handle /mcp {', '    #     reverse_proxy localhost:3000', '    # }'])],
  ])('and only those: %s is not', (_, copy) => {
    expect(mcpRoutes(copy)).toHaveLength(mcpRoutes(LINES).length);
  });
});

describe('CADDY_PIN — the map sends the last address in full, then the /24 of each earlier IPv4 hop', () => {
  it.each([
    // no hop: the client sent no X-Forwarded-For, so the whole header is the address Cloudflare wrote
    ['203.0.113.9', '203.0.113.9;;;'],
    [' 203.0.113.9 ', '203.0.113.9;;;'],
    // 1, 2 and 3 hops, in order; two header lines read as one chain, joined with "," and no space
    ['192.0.2.7, 203.0.113.9', '203.0.113.9;192.0.2;;'],
    ['192.0.2.7,203.0.113.9', '203.0.113.9;192.0.2;;'],
    ['203.0.113.9,192.0.2.7', '192.0.2.7;203.0.113;;'], // the caller's address is not last: it goes out as a hop
    ['192.0.2.7, 198.51.100.7, 203.0.113.9', '203.0.113.9;192.0.2;198.51.100;'],
    ['192.0.2.7, 198.51.100.7, 203.0.113.77, 203.0.113.9', '203.0.113.9;192.0.2;198.51.100;203.0.113'],
    ['192.0.2.7, 198.51.100.7, 203.0.113.77, 192.0.2.66, 203.0.113.9', '-'], // a 4th hop
    // a hop that is no dotted quad leaves its own field empty
    ['2001:db8::1, 203.0.113.9', '203.0.113.9;;;'],
    ['unknown, 203.0.113.9', '203.0.113.9;;;'],
    ['unknown, 192.0.2.7, 2001:db8::1, 203.0.113.9', '203.0.113.9;;192.0.2;'],
    [',203.0.113.9', '203.0.113.9;;;'],
    [`${'x'.repeat(64)},203.0.113.9`, '203.0.113.9;;;'],
    [`${'x'.repeat(65)},203.0.113.9`, '-'], // a 65-character hop
    // a last element that is no dotted quad, or no header at all
    ['2001:db8::1', '-'],
    ['203.0.113.9, 2001:db8::1', '-'],
    ['203.0.113.9,', '-'],
    ['203.0.113.9:443', '-'],
    ['203.0.113', '-'],
    ['203.0.113.9.1', '-'],
    ['garbage', '-'],
    ['', '-'],
  ])('X-Forwarded-For %j → %j', (xff, want) => {
    expect(mapOf(LINES)(xff)).toBe(want);
  });

  it('the regex only shapes a dotted quad; the app refuses what is not canonical (edge-client.test.ts FAIL_CLOSED)', () => {
    expect(mapOf(LINES)('999.0.113.9')).toBe('999.0.113.9;;;');
  });
});

/**
 * The lead's proof (vault audits/GROWTH-METER-EXACT-CHAIN-W1-lead-proof.py), run on the two committed halves
 * themselves: the Caddyfile's map, then the app's chatgptExactMatch. Cloudflare always writes the caller's
 * own address into the header; its docs say last, and do not cover several header lines, so the proof takes
 * the position as unknown.
 */
describe("PROOF — wherever the caller's own address stands in the chain, no unpublished caller is trusted", () => {
  const MASKED = '20.170.184.0';        // a /24 the snapshot covers only partly
  const PUBLISHED = '20.170.184.17';    // in it, inside a published prefix
  const NEIGHBOUR = '20.170.184.200';   // in it, inside none
  const HOPS = ['20.170.184.80', '10.0.0.7', '198.51.100.7', 'fd00::1', 'unknown', '', 'x y', '20.170.184.80:443'];
  // Node's own CIDR check on the pinned list: an oracle that shares no code with the app's tables.
  const list = new BlockList();
  for (const { ipv4Prefix } of snapshot.prefixes) {
    const [net, bits] = ipv4Prefix.split('/');
    list.addSubnet(net, Number(bits), 'ipv4');
  }

  /** Both callers, at every position of every chain of 0–4 HOPS, joined with "," and ", ": what `check` grants. */
  function tally(check: (edge: string, masked: string) => boolean) {
    const map = mapOf(LINES);
    const t = { tried: 0, falseTrust: 0, accepted: 0, refusedOwnHop: 0, refusedFourHops: 0, refusedOther: 0 };
    const walk = (hops: string[]): void => {
      for (const caller of [PUBLISHED, NEIGHBOUR]) {
        for (let at = 0; at <= hops.length; at++) {
          for (const sep of [',', ', ']) {
            const granted = check(map([...hops.slice(0, at), caller, ...hops.slice(at)].join(sep)), MASKED);
            t.tried++;
            if (granted && !list.check(caller)) t.falseTrust++;
            if (caller !== PUBLISHED || at < hops.length) continue;
            // the documented order, a genuine caller: what it costs him
            if (granted) t.accepted++;
            else if (hops.some((h) => h.startsWith('20.170.184.'))) t.refusedOwnHop++;
            else if (hops.length > 3) t.refusedFourHops++;
            else t.refusedOther++;
          }
        }
      }
      if (hops.length < 4) for (const h of HOPS) walk([...hops, h]);
    };
    walk([]);
    return t;
  }

  it('the premise: one caller is published, its neighbour on the same /24 is not', () => {
    expect([PUBLISHED, '20.170.184.80', NEIGHBOUR].map((ip) => list.check(ip))).toEqual([true, true, false]);
  });

  it('90,948 headers, 0 false trust; a genuine caller is refused only for a hop in its own /24 or a 4th hop', () => {
    expect(tally(chatgptExactMatch)).toEqual({
      tried: 90_948, falseTrust: 0, accepted: 800, refusedOwnHop: 5_970, refusedFourHops: 2_592, refusedOther: 0,
    });
  });

  it('the proof can fail: the same headers with the hops dropped give 418 false trusts', () => {
    expect(tally((edge, masked) => chatgptExactMatch(edge.split(';')[0], masked)).falseTrust).toBe(418);
  });
});
