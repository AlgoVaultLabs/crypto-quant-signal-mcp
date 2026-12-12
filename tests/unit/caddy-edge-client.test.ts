/**
 * GROWTH-METER-EXACT-RANGE-W1 R4 — CADDY_PIN (Plan-Mode ruling Q5): the api block's two new
 * directives, verbatim and in place.
 *
 *   1. `map` copies X-Forwarded-For into {av_edge_client} ONLY when it holds one element (Q4): the
 *      client sent none, so the whole header is the address Cloudflare wrote. Any comma — a client
 *      chain, several header lines (Caddy joins them with ",") — gives the default "-", so the header
 *      always carries a value and a client-sent copy is always overwritten.
 *   2. `header_up X-AV-Edge-Client {av_edge_client}` sits in the api block's FINAL handle only — the
 *      one that serves /mcp — after that handle's three existing header_up lines.
 *   3. Neither name appears anywhere else in the file.
 *   4. Review-1 F1: of those three, ONLY the X-Real-IP line changes — it appends the mark `;av-edge`,
 *      the one thing the app trusts the edge header on (edge-client.ts). X-Real-IP is a header every
 *      Caddy config already overwrites, so a pre-wave Caddy, which passes a client's X-AV-Edge-Client
 *      through, never marks a request. The mark appears on that line and nowhere else.
 *   5. Review-1 F4: no `debug` global option and no `level DEBUG` anywhere. reverse_proxy's DEBUG
 *      round-trip entry logs the upstream request's headers, which now carry the full address.
 *
 * "All else identical to BASE" was proven ONCE, at the wave (`git diff aa471a2d..<landed> -- Caddyfile`
 * shows only the added lines and the one ruled X-Real-IP line; vault
 * audits/GROWTH-METER-EXACT-RANGE-W1-evidence.md). Deliberately not a permanent whole-file sha: that
 * would turn every later, unrelated Caddyfile edit red.
 * The runtime behaviour is proven against the host's own Caddy 2.6.2 (R6, same evidence file).
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CADDYFILE = fs.readFileSync(path.join(ROOT, 'Caddyfile'), 'utf8');
const LINES = CADDYFILE.split('\n');

const MAP_BLOCK = [
  '    map {http.request.header.X-Forwarded-For} {av_edge_client} {',
  '        ~^\\s*([0-9]{1,3}(?:\\.[0-9]{1,3}){3})\\s*$ "${1}"',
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

/** The map's input regex as committed (Go RE2; its `\s` = [\t\n\f\r ], close enough to JS for these inputs). */
const mapRegex = (): RegExp => {
  const m = /^\s*~(\S+) "\$\{1\}"$/.exec(MAP_BLOCK[1]);
  if (!m) throw new Error('map line has no regex');
  return new RegExp(m[1]);
};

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
    const edited = LINES.map((l) => (l === MAP_BLOCK[1] ? l.replace('^\\s*', '^(?:.*,)?\\s*') : l));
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

describe('CADDY_PIN — the map accepts ONE element only (Q4): any chain gives the default', () => {
  const re = mapRegex();
  const out = (xff: string): string => re.exec(xff)?.[1] ?? '-';

  it.each([
    ['203.0.113.9', '203.0.113.9'],
    [' 203.0.113.9 ', '203.0.113.9'],
    ['198.51.100.7, 203.0.113.9', '-'],   // a client-written chain, Cloudflare's element last
    ['198.51.100.7,203.0.113.9', '-'],    // two header lines, as Caddy joins them
    ['203.0.113.9,', '-'],
    ['', '-'],                            // no X-Forwarded-For at all
    ['2001:db8::1', '-'],
    ['garbage', '-'],
    ['203.0.113', '-'],
    ['203.0.113.9.1', '-'],
  ])('X-Forwarded-For %j → %j', (xff, want) => {
    expect(out(xff)).toBe(want);
  });

  it('the regex only shapes a dotted quad; the app refuses what is not canonical (edge-client.test.ts FAIL_CLOSED)', () => {
    expect(out('999.0.113.9')).toBe('999.0.113.9');
  });
});
