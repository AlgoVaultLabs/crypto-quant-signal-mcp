/**
 * OPS-CLIENT-ROUTE-AUTO-SWITCH-W1 — a client row changes state by itself, on two hosts and in three
 * languages. What each half does is in its own self-test; this file holds the halves together.
 *
 *   · client-claim-freshness.py writes the nights, client-route-switch.py reads them: one format;
 *   · the reasons a switch may carry are one closed list, written down on both sides;
 *   · a client the live pages do not show is named as such, and nothing else is;
 *   · the switch's self-test goes red when a rule is broken.
 *
 * SPAWN BUDGET DECLARED: the blocks that shell out carry `{ timeout }` in the OPTIONS ARG. The
 * self-test drives real git repositories in a temp directory, some 400 short processes a run.
 */
import { spawnSync, spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const REPO = path.resolve(__dirname, '../..');
const SWITCH = path.join(REPO, 'ops/monitoring/client-route-switch.py');
const CHECKER = path.join(REPO, 'ops/monitoring/client-claim-freshness.py');
const SRC = readFileSync(SWITCH, 'utf8');
const RECORD = JSON.parse(readFileSync(path.join(REPO, 'src/lib/integrations-data/client-route-state.json'), 'utf8'));

const TMP = mkdtempSync(path.join(tmpdir(), 'crs-test-'));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

/** Run `code` with the shipped switch loaded as `s` and the shipped checker as `c`. */
function python(code: string, env: Record<string, string> = {}) {
  const load = (name: string, file: string) =>
    `spec = importlib.util.spec_from_file_location("${name}", ${JSON.stringify(file)}); ${name} = importlib.util.module_from_spec(spec); spec.loader.exec_module(${name})`;
  const r = spawnSync('python3', ['-c', ['import importlib.util, json, sys, datetime', load('s', SWITCH), load('c', CHECKER), code].join('\n')], {
    encoding: 'utf8',
    env: { ...process.env, CLIENT_CLAIM_LOG: path.join(TMP, 'checker.log'), ...env },
  });
  return { ...r, json: () => JSON.parse(r.stdout.trim().split('\n').at(-1) ?? '') };
}

describe('client-route-switch — the self-test', () => {
  it('passes, and its count is its own floor', { timeout: 120_000 }, () => {
    const r = spawnSync('python3', [SWITCH, '--self-test'], { encoding: 'utf8' });
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(r.stdout).toMatch(/SELF-TEST: PASS \((\d+) check\(s\) ran, floor \1, 0 failure\(s\)\)/);
  });

  it.concurrent.each([
    ['the request file alone may be pushed', 'if changed != [REQUEST_PATH] or', 'if False and'],
    ['live is what the pages show, not the record', 'return live.get(slug, "absent") if live is not None else None', 'return record[slug]["state"] if record else None'],
    ['observe pushes nothing', 'if request and mode != "act":', 'if request and mode == "never":'],
    ['a row set by hand is never asked for', 'if rec["by"] != NIGHTLY or', 'if'],
  ])('turns red without: %s', { timeout: 180_000 }, async (_rule, from, to) => {
    expect(SRC.split(from), 'the mutation must hit exactly one place').toHaveLength(2);
    const file = path.join(TMP, `mutant-${Math.random().toString(36).slice(2)}.py`);
    writeFileSync(file, SRC.replace(from, to));
    const [status, out] = await new Promise<[number | null, string]>((done) => {
      const p = spawn('python3', [file, '--self-test']);
      let text = '';
      p.stdout.on('data', (d) => (text += d));
      p.on('close', (code) => done([code, text]));
    });
    expect(status, out).toBe(1);
    expect(out).toMatch(/\[FAIL\]/);
  });
});

describe('client-route-switch — both sides of each hand-over', () => {
  it('reads the nights the shipped checker wrote, for the clients the record knows', { timeout: 30_000 }, () => {
    const state = path.join(TMP, 'nights.json');
    const r = python(
      [
        `corpus = c.parse_corpus(open(${JSON.stringify(path.join(REPO, 'src/lib/integrations-data/claim-evidence.json'))}).read(), c.parse_corpus_line(c.CORPUS[0]))`,
        'prev = None',
        'for day in (23, 24, 25):',
        '    v, token, kept = c.run(corpus, datetime.date(2026, 12, day), lambda url: (404, "", "", url), lambda scope: ({}, True), prev)',
        '    c.write_state(token, len(v), kept)',
        '    prev = c.read_state()',
        'got = s.read_nightly(s.clock())',
        'print(json.dumps(got["nights"]))',
      ].join('\n'),
      { CLIENT_CLAIM_STATE: state },
    );
    expect(r.status, r.stderr).toBe(0);
    const nights = r.json();
    expect(Object.keys(nights).length).toBeGreaterThanOrEqual(8);
    expect(Object.keys(nights).filter((slug) => !(slug in RECORD.rows))).toEqual([]);
    for (const n of Object.values(nights)) expect(n).toEqual({ failed: 3, why: 'its page is gone', sourceGone: true });
    // Every row the switch may move is a row the checker judges: `by: nightly` is a promise.
    const nightly = Object.entries(RECORD.rows as Record<string, { by: string }>).filter(([, r]) => r.by === 'nightly').map(([slug]) => slug);
    expect(nightly.filter((slug) => !(slug in nights))).toEqual([]);
  });

  it('every reason the checker can write is on the closed list', { timeout: 20_000 }, () => {
    const [reasons, whys] = python('print(json.dumps([s.REASONS, [v for k, v in vars(c).items() if k.startswith("WHY_")]]))').json();
    expect(whys).toHaveLength(4);
    expect(whys.filter((w: string) => !reasons.includes(w))).toEqual([]);
    expect(reasons).toHaveLength(5);
  });

  it('README_ONLY is exactly the clients the two pages do not show', { timeout: 20_000 }, () => {
    const pages = ['landing/integrations.html', 'landing/index.html'].map((f) => readFileSync(path.join(REPO, f), 'utf8'));
    const file = path.join(TMP, 'pages.json');
    writeFileSync(file, JSON.stringify(pages));
    const [readmeOnly, shown] = python(
      `print(json.dumps([s.README_ONLY, [sorted({x[0] for x in s.MARKER_RE.findall(p)}) for p in json.load(open(${JSON.stringify(file)}))]]))`,
    ).json();
    for (const p of shown) expect(p.length).toBeGreaterThan(0);
    const onPages = new Set(shown.flat());
    expect(Object.keys(RECORD.rows).filter((slug) => !onPages.has(slug)).sort()).toEqual([...readmeOnly].sort());
  });

  it('the request on main has the shape the switch writes', () => {
    const text = readFileSync(path.join(REPO, 'ops/monitoring/client-route-request.json'), 'utf8');
    const request = JSON.parse(text);
    expect(Object.keys(request)).toEqual(['attempt', 'rows']);
    expect(text).toBe(`${JSON.stringify(request, null, 2)}\n`);
    for (const row of Object.values(request.rows)) expect(Object.keys(row as object)).toEqual(['state', 'since', 'why', 'sourceGone']);
  });
});

describe('client-route-switch — the edges its self-test replaces', () => {
  const tokens = (out: string) => out.split('\n').filter((l) => l.startsWith('CLIENT_ROUTE_SWITCH_VERDICT='));

  it('main() prints one token whatever happens, and a crash is INDETERMINATE', { timeout: 60_000 }, () => {
    for (const [body, token, status] of [
      ['lambda mode, now: "IN_SYNC"', 'IN_SYNC', 0],
      ['lambda mode, now: "OVERDUE"', 'OVERDUE', 0],
      ['lambda mode, now: "INDETERMINATE"', 'INDETERMINATE', 3],
      ['lambda mode, now: 1 / 0', 'INDETERMINATE', 3],
    ] as const) {
      const r = python(`s.run = ${body}\nsys.exit(s.main())`);
      expect(tokens(r.stdout), r.stderr).toEqual([`CLIENT_ROUTE_SWITCH_VERDICT=${token}`]);
      expect(r.status).toBe(status);
    }
  });

  it('hands the page to the wrapper on stdin, and gives a clear an empty one', { timeout: 20_000 }, () => {
    const wrapper = path.join(TMP, 'wrapper.sh');
    writeFileSync(wrapper, `#!/usr/bin/env bash\nprintf '%s|' "$@" >> ${TMP}/calls; cat >> ${TMP}/calls; echo >> ${TMP}/calls\n`);
    chmodSync(wrapper, 0o755);
    const r = python('s.fire("the body \\u2014 one"); s.clear("all live")', { TG_WRAPPER: wrapper });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(`${TMP}/calls`, 'utf8')).toBe('CLIENT_CLAIM_DRIFT|CRITICAL_PERSISTENT|-|the body \u2014 one\n--clear|CLIENT_CLAIM_DRIFT|all live|\n');
    expect(r.stdout).toMatch(/wrapper CLIENT_CLAIM_DRIFT exit=0[\s\S]*wrapper --clear exit=0/);
  });

  it('git runs in its own clone even when the environment names another repository', { timeout: 20_000 }, () => {
    const clone = path.join(TMP, 'own-clone');
    const r = python('s.git("init", "-q", "--bare"); print(json.dumps(s.git("rev-parse", "--absolute-git-dir").strip()))', {
      CLIENT_ROUTE_SWITCH_CLONE: clone, GIT_DIR: path.join(REPO, '.git'), GIT_INDEX_FILE: '/nonexistent/index',
    });
    expect(r.status, r.stderr).toBe(0);
    expect(r.json()).toMatch(/own-clone$/);
  });
});
