/**
 * OPS-CLIENT-ROUTE-AUTO-SWITCH-W1 — a client row changes state by itself, on two hosts and in three
 * languages. What each half does is in its own self-test; this file holds the halves together.
 *
 *   · client-claim-freshness.py writes the nights, client-route-switch.py reads them: one format;
 *   · client-route-switch.py writes its last full run, client-claim-freshness.py reads that: one format;
 *   · the reasons a switch may carry are one closed list, written down on both sides;
 *   · a client the live pages do not show is named as such, and nothing else is;
 *   · the switch's self-test goes red when a rule is broken;
 *   · GitHub checks the request again, proves the change, lands it whatever main does meanwhile, starts
 *     the deploy and reads the live pages. The workflow's own shell runs here, against real git.
 *
 * SPAWN BUDGET DECLARED: the blocks that shell out carry `{ timeout }` in the OPTIONS ARG. The
 * self-test drives real git repositories in a temp directory, some 400 short processes a run.
 */
import { spawnSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import yaml from 'js-yaml';
import { afterAll, describe, expect, it } from 'vitest';
import {
  apply, CLIENT_TESTS, deploy, failedFiles, githubApi, judgeRequest, LIVE_PAGES, markersIn, prove, REASONS, recheck, RECORD_PATH,
  REQUEST_PATH, WHY_OK,
} from '../../scripts/apply-client-route-request.mjs';
import { pageList } from '../../scripts/build_client_regions.mjs';
import MCP_CLIENTS from '../../src/lib/integrations-data/mcp-clients.js';
import * as readmeClients from '../../src/lib/integrations-data/readme-mcp-clients.js';
import * as clientRoutes from '../../src/lib/integrations-data/client-routes.js';
import * as render from '../../src/lib/integrations-data/render.js';

const REPO = path.resolve(__dirname, '../..');
const SWITCH = path.join(REPO, 'ops/monitoring/client-route-switch.py');
const CHECKER = path.join(REPO, 'ops/monitoring/client-claim-freshness.py');
const READ = path.join(REPO, 'ops/monitoring/owed-read-client-route-rehearsal.py');
const SRC = readFileSync(SWITCH, 'utf8');
const RECORD = JSON.parse(readFileSync(path.join(REPO, 'src/lib/integrations-data/client-route-state.json'), 'utf8'));

const TMP = mkdtempSync(path.join(tmpdir(), 'crs-test-'));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

/** Run `code` with the shipped switch loaded as `s`, the shipped checker as `c` and the rehearsal's owed read as `o`. */
function python(code: string, env: Record<string, string> = {}) {
  const load = (name: string, file: string) =>
    `spec = importlib.util.spec_from_file_location("${name}", ${JSON.stringify(file)}); ${name} = importlib.util.module_from_spec(spec); spec.loader.exec_module(${name})`;
  const r = spawnSync('python3', ['-c', ['import importlib.util, json, sys, datetime', load('s', SWITCH), load('c', CHECKER), load('o', READ), code].join('\n')], {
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
    ['a run that read less than everything is no full run', 'if not unread:', 'if True:'],
    ['a row whose return was asked for does not stay on the safe line', '== SAFE and s not in due)', '== SAFE)'],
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

  it("the checker reads the switch's last full run as the shipped switch writes it", { timeout: 60_000 }, () => {
    const dir = mkdtempSync(path.join(TMP, 'full-'));
    const wrapper = path.join(dir, 'wrapper.sh');
    writeFileSync(wrapper, `#!/usr/bin/env bash\nprintf '%s\\n' "$1" >> ${dir}/calls\n`);
    chmodSync(wrapper, 0o755);
    const r = python(
      [
        'now = s.clock(); ago = lambda h: s.iso(now - datetime.timedelta(hours=h))',
        'night = lambda ts, n: json.dumps({"schema": 3, "ts": ts, "row_count": 12, "judged": 12, "nights": {"mcp-clients/" + k: {"failed": v, "counted": "2026-12-01" if v else None, "why": s.REASONS[0] if v else None, "sourceGone": False} for k, v in n.items()}})',
        'record = {"cline": {"state": "ok", "by": "nightly"}, "codex": {"state": "safe", "by": "nightly"}, "windsurf": {"state": "safe", "by": "nightly"}}',
        's.read_record, s.read_live = lambda: record, lambda: {"cline": "ok", "codex": "safe"}',
        'open(c.STATE, "w").write(night(ago(3), {"cline": 3, "codex": 3, "windsurf": 3}))',
        'prev = c.read_state()',
        'asked = lambda: (c.watch_switch(prev), len(open(' + JSON.stringify(`${dir}/calls`) + ').read().split()))[1]',
        'open(' + JSON.stringify(`${dir}/calls`) + ', "w").close()',
        'said = [asked()]',                                        // no state file yet
        's.run("observe", now - datetime.timedelta(hours=1)); said.append(asked())', // a full run after the result
        'full = json.load(open(s.STATE))["full_run"]',
        's.read_live = lambda: (_ for _ in ()).throw(s.Unknown("503"))',
        's.run("observe", now); said.append(asked())',              // an unread source keeps the earlier time
        'kept = json.load(open(s.STATE))["full_run"]',
        'prev = dict(prev, ts=ago(0.5)); said.append(asked())',     // …which is now older than the result
        'names = ["NIGHTS_TO_SAFE", "ALERT_ID", "WRAPPER", "RECOMMENDED_WAVE"]',
        'print(json.dumps({"said": said, "full": full, "kept": kept, "at": ago(1), "path": [s.STATE, c.SWITCH_STATE], "names": [[getattr(m, n) for n in names] for m in (s, c)]}))',
      ].join('\n'),
      { CLIENT_CLAIM_TODAY: '2099-01-01', CLIENT_CLAIM_STATE: path.join(dir, 'checker.json'), CLIENT_ROUTE_SWITCH_STATE: path.join(dir, 'switch.json'), TG_WRAPPER: wrapper },
    );
    expect(r.status, r.stderr).toBe(0);
    const got = r.json();
    expect(got.full).toEqual({ at: got.at, safe: ['codex', 'windsurf'] });
    expect(got.kept).toEqual(got.full);
    expect(got.said).toEqual([1, 1, 1, 2]);
    expect(got.path[0]).toBe(got.path[1]);
    expect(got.names[0]).toEqual(got.names[1]);
  });

  it('a script that goes silent after it asked for a return: the row is told on when it fails again', { timeout: 60_000 }, () => {
    const dir = mkdtempSync(path.join(TMP, 'return-'));
    const wrapper = path.join(dir, 'wrapper.sh');
    writeFileSync(wrapper, `#!/usr/bin/env bash\n{ printf '%s ' "$@"; cat; echo; echo =====; } >> ${dir}/calls\n`);
    chmodSync(wrapper, 0o755);
    const r = python(
      [
        'now = s.clock(); ago = lambda h: s.iso(now - datetime.timedelta(hours=h))',
        'night = lambda ts, n: open(c.STATE, "w").write(json.dumps({"schema": 3, "ts": ts, "row_count": 12, "judged": 12, "nights": {"mcp-clients/" + k: {"failed": v, "counted": "2026-12-01" if v else None, "why": s.REASONS[0] if v else None, "sourceGone": False} for k, v in n.items()}}))',
        'record = {k: {"state": "safe", "by": "nightly", "since": "2026-12-01", "why": "w"} for k in ("cline", "codex")}',
        's.read_record, s.read_live = lambda: record, lambda: {"cline": "safe", "codex": "safe"}',
        's.push_request = lambda request: "pushed"',
        'night(ago(100), {"cline": 0, "codex": 9})',               // cline's page is right again, codex still fails
        'verdict = (s.run("act", now - datetime.timedelta(hours=99)), sorted(json.load(open(s.STATE))["request"]["rows"]))',
        'full = json.load(open(s.STATE))["full_run"]',              // …and from here on the script is silent
        'night(ago(3), {"cline": 3, "codex": 12})',
        'c.watch_switch(c.read_state())',
        'print(json.dumps({"verdict": verdict, "full": full}))',
      ].join('\n'),
      { CLIENT_CLAIM_TODAY: '2099-01-01', CLIENT_CLAIM_STATE: path.join(dir, 'checker.json'), CLIENT_ROUTE_SWITCH_STATE: path.join(dir, 'switch.json'), TG_WRAPPER: wrapper },
    );
    expect(r.status, r.stderr).toBe(0);
    const got = JSON.parse(r.stdout.trim().split('\n').at(-1)!);
    expect(got.verdict).toEqual(['REQUESTED', ['cline']]);
    expect(got.full.safe).toEqual(['codex']);
    const sent = existsSync(path.join(dir, 'calls')) ? readFileSync(path.join(dir, 'calls'), 'utf8').split('=====\n').filter(Boolean) : [];
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatch(/^CLIENT_CLAIM_DRIFT CRITICAL_PERSISTENT - /);
    expect(sent[0]).toContain('Affected row slug: cline\n');
    expect(sent[0]).not.toContain('codex');
  });

  it('both name the same files when nothing in the environment does', { timeout: 20_000 }, () => {
    const unset = { CLIENT_CLAIM_STATE: undefined, CLIENT_ROUTE_SWITCH_STATE: undefined, TG_WRAPPER: undefined } as unknown as Record<string, string>;
    const [a, b] = python('print(json.dumps([[s.STATE, s.CHECKER_STATE, s.WRAPPER, s.LOG], [c.SWITCH_STATE, c.STATE, c.WRAPPER, c.SWITCH_LOG]]))', unset).json();
    expect(a).toEqual(b);
    expect(a[0]).toBe('/var/lib/algovault-monitoring/client-route-switch-state.json');
  });

  it('every reason the checker can write is on the closed list', { timeout: 20_000 }, () => {
    const [reasons, whys] = python('print(json.dumps([s.REASONS, [v for k, v in vars(c).items() if k.startswith("WHY_")]]))').json();
    expect(whys).toHaveLength(4);
    expect(whys.filter((w: string) => !reasons.includes(w))).toEqual([]);
    expect(reasons).toHaveLength(5);
  });

  it('both sides hold the same reasons and read the same marker', { timeout: 20_000 }, () => {
    const page = readFileSync(path.join(REPO, 'landing/integrations.html'), 'utf8');
    const file = path.join(TMP, 'page.html');
    writeFileSync(file, page);
    const [reasons, whyOk, pages, seen] = python(
      `print(json.dumps([s.REASONS, s.WHY_OK, s.LIVE_PAGES, dict(s.MARKER_RE.findall(open(${JSON.stringify(file)}).read()))]))`,
    ).json();
    expect(REASONS).toEqual(reasons);
    expect(WHY_OK).toBe(whyOk);
    expect(LIVE_PAGES.map((p) => p.url)).toEqual(pages);
    expect(markersIn(page)).toEqual(seen);
    expect(Object.keys(seen).length).toBeGreaterThanOrEqual(8);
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

/** The environment without the git variables a hook would pass on, and without anyone's git config. */
const CLEAN_ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
} as NodeJS.ProcessEnv;
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', env: CLEAN_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
const fresh = (name: string) => mkdtempSync(path.join(TMP, `${name}-`));

describe('apply-client-route-request — the request, checked again', () => {
  const TODAY = '2026-12-25';
  const gone = REASONS[1];
  const record = {
    rows: {
      kimi: { state: 'ok', since: '2026-12-22', why: WHY_OK, by: 'nightly' },
      codex: { state: 'safe', since: '2026-12-20', why: gone, by: 'nightly', sourceGone: true },
      'glm-zcode': { state: 'safe', since: '2026-12-22', why: 'no steps of our own', by: 'hand' },
    },
  };
  const safe = { state: 'safe', since: TODAY, why: REASONS[0], sourceGone: false };
  const ok = { state: 'ok', since: TODAY, why: WHY_OK, sourceGone: false };
  const judge = (rows: unknown, attempt: unknown = 0) => judgeRequest({ attempt, rows }, record, TODAY);

  it('takes a switch each way, and writes the row as the record keeps it', () => {
    expect(judge({ kimi: safe, codex: ok })).toEqual({
      problems: [], asked: ['kimi', 'codex'],
      change: { kimi: { state: 'safe', since: TODAY, why: REASONS[0], by: 'nightly' }, codex: { state: 'ok', since: TODAY, why: WHY_OK, by: 'nightly' } },
    });
    expect(judge({ kimi: { ...safe, why: gone, sourceGone: true } }).change.kimi).toEqual({ state: 'safe', since: TODAY, why: gone, by: 'nightly', sourceGone: true });
    for (const why of REASONS) expect(judge({ kimi: { ...safe, why, sourceGone: why === gone } }).problems, why).toEqual([]);
  });

  it('a row the record already has is not a change, however old the request is', () => {
    expect(judge({ codex: { ...safe, since: '2026-12-01' } })).toEqual({ problems: [], asked: ['codex'], change: {} });
    expect(judge({ codex: { ...safe, since: '2026-12-01' }, kimi: safe }).change).toEqual({ kimi: expect.objectContaining({ state: 'safe' }) });
  });

  it.each([
    ['an unknown client', { nobody: safe }, 'nobody: no such client'],
    ['a name every object has', { constructor: safe }, 'constructor: no such client'],
    ['a row switched by hand', { 'glm-zcode': ok }, 'glm-zcode: its state is set by hand, so no program may change it'],
    ['another state', { kimi: { ...safe, state: 'off' } }, 'kimi: "off" is not a state'],
    ['no row at all', { kimi: null }, 'kimi: "undefined" is not a state'],
    ['a request from three days ago', { kimi: { ...safe, since: '2026-12-22' } }, 'kimi: it was asked for on "2026-12-22", which is not in the last 2 days'],
    ['a request from tomorrow', { kimi: { ...safe, since: '2026-12-26' } }, 'kimi: it was asked for on "2026-12-26", which is not in the last 2 days'],
    ['a day that is not one', { kimi: { ...safe, since: '25 Dec' } }, 'kimi: it was asked for on "25 Dec", which is not in the last 2 days'],
    ['a reason of its own', { kimi: { ...safe, why: 'because' } }, 'kimi: "because" is not a listed reason'],
    ['a reason to be safe, on the way back', { codex: { ...ok, why: REASONS[0] } }, `codex: "${REASONS[0]}" is not a listed reason`],
    ['the way-back reason, on the way out', { kimi: { ...safe, why: WHY_OK } }, `kimi: "${WHY_OK}" is not a listed reason`],
    ['a page that is gone and is not', { kimi: { ...safe, why: gone } }, `kimi: sourceGone is false beside "${gone}"`],
  ])('refuses %s', (_what, rows, problem) => {
    expect(judge({ ...rows }).problems).toEqual([problem]);
    // All or nothing: a good row beside it does not get through.
    if (!('kimi' in rows)) expect(judge({ kimi: safe, ...rows }).problems).toEqual([problem]);
  });

  it('takes a request that is two days old, and refuses one that is no request', () => {
    expect(judge({ kimi: { ...safe, since: '2026-12-23' } }).problems).toEqual([]);
    for (const [rows, attempt] of [[undefined, 0], [[safe], 0], ['kimi', 0], [{ kimi: safe }, '1'], [null, 0]]) {
      expect(judge(rows, attempt).problems, JSON.stringify(rows)).toHaveLength(1);
    }
    expect(judgeRequest(null, record, TODAY).problems).toHaveLength(1);
  });

  /** A repository with the record, a request and one page, and a builder that writes `files`. */
  async function applied(request: unknown, files: Record<string, string> = { 'page.html': 'safe' }, rendered = true) {
    const root = fresh('apply');
    const put = (f: string, text: string) => { mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); writeFileSync(path.join(root, f), text); };
    put(RECORD_PATH, `${JSON.stringify({ schema_version: 1, ...record }, null, 2)}\n`);
    put(REQUEST_PATH, typeof request === 'string' ? request : JSON.stringify(request));
    put('page.html', 'ok');
    git(root, 'init', '-q');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'seed');
    const messageFile = path.join(TMP, 'message.txt');
    rmSync(messageFile, { force: true });
    const out = await apply({
      root, today: TODAY, messageFile, pageList: async () => ['page.html', 'other.html'],
      render: () => { Object.entries(files).forEach(([f, text]) => put(f, text)); return rendered; },
    });
    return {
      out, record: JSON.parse(readFileSync(path.join(root, RECORD_PATH), 'utf8')), text: readFileSync(path.join(root, RECORD_PATH), 'utf8'),
      staged: git(root, 'diff', '--cached', '--name-only').split('\n').filter(Boolean), dirty: git(root, 'status', '--porcelain'),
      message: existsSync(messageFile) ? readFileSync(messageFile, 'utf8') : '',
    };
  }

  it('writes the record, stages the pages it changed and says what the commit is', { timeout: 30_000 }, async () => {
    const r = await applied({ attempt: 0, rows: { kimi: safe } });
    expect(r.out).toMatchObject({ step: 'COMMIT' });
    expect(r.record).toEqual({ schema_version: 1, rows: { ...record.rows, kimi: { state: 'safe', since: TODAY, why: REASONS[0], by: 'nightly' } } });
    expect(r.text).toBe(`${JSON.stringify(r.record, null, 2)}\n`);
    expect(r.staged).toEqual(['page.html', RECORD_PATH]);
    expect(r.message.split('\n')[0]).toBe('chore(client-routes): kimi -> safe (its page no longer has the command we print)');
  });

  it('refuses the change when anything but a client page changed, a new file too', { timeout: 30_000 }, async () => {
    for (const file of ['src/index.ts', 'landing/new.html']) {
      const r = await applied({ attempt: 0, rows: { kimi: safe } }, { 'page.html': 'safe', [file]: 'x' });
      expect(r.out).toEqual({ verdict: 'REFUSED', why: `rendering changed files that are not client pages: ${file}` });
      expect(r.staged).toEqual([]);
      expect(r.message).toBe('');
    }
  });

  it('touches nothing when there is nothing to change, and nothing when the request is refused', { timeout: 60_000 }, async () => {
    for (const [request, out] of [
      [{ attempt: 0, rows: {} }, { verdict: 'NOTHING_TO_DO' }],
      [{ attempt: 1, rows: { codex: { ...safe, why: gone, sourceGone: true } } }, { step: 'CHECK_LIVE' }],
      [{ attempt: 0, rows: { nobody: safe } }, { verdict: 'REFUSED' }],
      ['{"attempt": 0, "rows": {', { verdict: 'REFUSED' }],
    ] as const) {
      const r = await applied(request);
      expect(r.out).toMatchObject(out);
      expect(r.dirty).toBe('');
      expect(r.message).toBe('');
    }
    expect((await applied({ attempt: 0, rows: { kimi: safe } }, {}, false)).out).toMatchObject({ verdict: 'INDETERMINATE' });
  });

  it('the pages it may touch are the client pages, by the generator that writes them', { timeout: 60_000 }, async () => {
    const list = await pageList({ surface: MCP_CLIENTS, readme: readmeClients, routes: clientRoutes, render } as unknown as Parameters<typeof pageList>[0]);
    const tutorials = MCP_CLIENTS.entries.filter((e) => e.hasDedicatedPage).flatMap(({ slug }) => [
      `docs/integrations/mcp-clients/${slug}.md`, `landing/integrations/${slug}.html`]);
    expect(tutorials.length).toBeGreaterThanOrEqual(14);
    expect([...list].sort()).toEqual([
      'README.md', 'landing/docs.html', 'landing/faq.html', 'landing/index.html', 'landing/integrations.html', 'landing/mcp.html', ...tutorials].sort());
    // Every page that carries our clients' words is on it: nothing else in landing/ has a marker.
    const marked = git(REPO, 'grep', '-l', 'data-route-state="', '--', 'landing', 'docs', 'README.md').split('\n');
    expect(marked.filter((f) => !list.includes(f))).toEqual([]);
  });
});

describe('apply-client-route-request — the proof before the push', () => {
  /** What each command answers: the two tokens, the failed files, and whether a plain command is green. */
  function proof({ gates = 'PASS', suite = 'PASS', failed = [] as string[], green = (_: string) => true } = {}) {
    const ran: string[] = [];
    return {
      ran,
      token: (name: string, _cmd: string, args: string[]) => { ran.push(args[0]); return name === 'SUITE_VERDICT' ? suite : gates; },
      ok: (cmd: string, args: string[]) => { ran.push([cmd, ...args].join(' ')); return green([cmd, ...args].join(' ')); },
      clear: () => { ran.push('clear'); },
      failed: () => failed,
    };
  }
  const LOCK = 'tests/unit/with-lock.test.ts';

  it('runs what the deploy lane runs, in its words, and never judges an old report', () => {
    const p = proof();
    expect(prove(p)).toMatchObject({ step: 'PROVEN' });
    const lane = readFileSync(path.join(REPO, '.github/workflows/deploy.yml'), 'utf8').replace(/\\\n\s*/g, '').replace(/ +/g, ' ');
    const [gates, clear, warm, suite, judge] = p.ran;
    expect(p.ran).toHaveLength(5);
    expect([gates, clear, judge]).toEqual(['scripts/run-predeploy-gates.mjs', 'clear', 'scripts/classify-suite-verdict.mjs']);
    expect(lane).toContain(warm);
    expect(lane).toContain(suite);
    expect(lane).toContain('node scripts/classify-suite-verdict.mjs .vitest-report.json --sidecar=.vitest-error-shapes.json');
  });

  it.each([
    ['green on the classifier\'s own second look', { suite: 'PASS_AFTER_ISOLATION' }, { step: 'PROVEN' }],
    ['a red gate', { gates: 'FAIL' }, { verdict: 'REFUSED' }],
    ['a gate that could not verify', { gates: 'INDETERMINATE' }, { verdict: 'INDETERMINATE' }],
    ['a gate runner that said nothing', { gates: '' }, { verdict: 'INDETERMINATE' }],
    ['a red suite', { suite: 'FAIL', failed: ['tests/a.test.ts'] }, { verdict: 'REFUSED', why: 'the suite is red: tests/a.test.ts' }],
    ['no suite verdict', { suite: '' }, { verdict: 'INDETERMINATE' }],
    ['the lock tests alone red, green the second time', { suite: 'FAIL', failed: [LOCK] }, { step: 'PROVEN' }],
    ['the lock tests red twice', { suite: 'FAIL', failed: [LOCK], green: (c: string) => !c.endsWith(LOCK) }, { verdict: 'REFUSED' }],
    ['the lock tests red beside another', { suite: 'FAIL', failed: [LOCK, 'tests/a.test.ts'] }, { verdict: 'REFUSED' }],
  ])('%s', (_what, answers, out) => {
    const p = proof(answers);
    expect(prove(p)).toMatchObject(out);
    if (answers.gates !== undefined) expect(p.ran, 'no suite after a gate that is not green').toHaveLength(1);
  });

  it('reads the failed files from a vitest report', () => {
    expect(failedFiles({ testResults: [{ name: '/r/tests/a.test.ts', status: 'failed' }, { name: '/r/tests/b.test.ts', status: 'passed' }] }, '/r')).toEqual(['tests/a.test.ts']);
  });

  it('after a rebase it installs, builds, compares the pages and runs the client tests; any red starts over', () => {
    const p = proof();
    expect(recheck(p)).toMatchObject({ step: 'PROVEN' });
    expect(p.ran).toEqual(['npm ci --no-audit --no-fund', 'npm run build', 'npm run clients:check', `npx vitest run ${CLIENT_TESTS.join(' ')}`]);
    for (const red of p.ran) expect(recheck(proof({ green: (c) => c !== red })), red).toMatchObject({ step: 'START_OVER' });
    const files = git(REPO, 'ls-files', '-co', '--exclude-standard', 'tests').split('\n');
    for (const name of CLIENT_TESTS) expect(files.filter((f) => /\.test\.(ts|mjs)$/.test(f) && f.includes(name)), `${name} names a test`).not.toEqual([]);
  });
});

describe('apply-client-route-request — the deploy and the live pages', () => {
  const page = (state: string, ...slugs: string[]) => slugs.map((slug) => `<div data-client="${slug}" data-route-state="${state}">`).join('');
  type Answer = object | Error;
  /** A GitHub that starts run 7 and then answers each read of it from `reads`; pages that show `live` after it. */
  function world({ starts = [{ workflow_run_id: 7 }] as Answer[], reads = [done('success')] as Answer[], rerun = {} as Answer, before = 'ok', after = 'safe' } = {}) {
    const calls: string[] = [];
    const lines: string[] = [];
    let slept = 0;
    let shown = before;
    const next = (list: Answer[]) => { const a = list.length > 1 ? list.shift()! : list[0]; if (a instanceof Error) throw a; return a; };
    return {
      calls, lines, sleptMinutes: () => slept / 60_000,
      args: {
        asked: ['kimi'], log: (line: string) => { lines.push(line); }, files: () => page('safe', 'kimi') + page('ok', 'cline'),
        sleep: async (ms: number) => { slept += ms; },
        readPage: async () => page(shown, 'kimi') + page('ok', 'cline'),
        api: async (method: string, p: string, body?: object) => {
          calls.push(`${method} ${p}${body ? ` ${JSON.stringify(body)}` : ''}`);
          if (p.endsWith('/dispatches')) return next(starts);
          if (p.endsWith('/rerun-failed-jobs')) return next([rerun]);
          const r = next(reads) as { conclusion?: string };
          if (r.conclusion === 'success') shown = after;
          return r;
        },
      },
    };
  }
  const done = (conclusion: string, run_attempt = 1) => ({ status: 'completed', conclusion, run_attempt });
  const START = 'POST workflows/deploy.yml/dispatches {"ref":"main"}';

  it('starts the deploy on main at once, waits for it and reads the pages', async () => {
    const w = world({ reads: [{ status: 'queued' }, { status: 'in_progress' }, done('success')] });
    expect(await deploy({ pushed: true, ...w.args })).toMatchObject({ verdict: 'LIVE' });
    expect(w.calls).toEqual([START, 'GET runs/7', 'GET runs/7', 'GET runs/7']);
  });

  it('without a push it reads the pages first, and deploys only when they lag', async () => {
    const live = world({ before: 'safe' });
    expect(await deploy({ pushed: false, ...live.args })).toMatchObject({ verdict: 'NOTHING_TO_DO' });
    expect(live.calls).toEqual([]);
    const late = world();
    expect(await deploy({ pushed: false, ...late.args })).toMatchObject({ verdict: 'LIVE' });
    expect(late.calls[0]).toBe(START);
  });

  it('a start that fails is tried again; three failures are a failed switch', async () => {
    const down = new Error('HTTP 502');
    const twice = world({ starts: [down, down, { workflow_run_id: 7 }] });
    expect(await deploy({ pushed: true, ...twice.args })).toMatchObject({ verdict: 'LIVE' });
    const never = world({ starts: [down] });
    expect(await deploy({ pushed: true, ...never.args })).toMatchObject({ verdict: 'NOT_LIVE', why: 'the deploy could not be started in 3 tries' });
    expect(never.calls).toEqual([START, START, START]);
    expect(never.sleptMinutes()).toBeLessThan(5);
    expect(await deploy({ pushed: true, ...world({ starts: [{}] }).args })).toMatchObject({ verdict: 'INDETERMINATE' });
  });

  it('only success is a deploy: a skipped run is not, and is not run again', async () => {
    const w = world({ reads: [done('skipped')] });
    expect(await deploy({ pushed: true, ...w.args })).toMatchObject({ verdict: 'NOT_LIVE', why: expect.stringContaining('deploy run 7 ended skipped') });
    expect(w.calls).toEqual([START, 'GET runs/7']);
  });

  it('runs the failed jobs once more, and waits for that attempt rather than the first one\'s end', async () => {
    const w = world({ reads: [done('failure'), done('failure'), { status: 'in_progress', run_attempt: 2 }, done('success', 2)] });
    expect(await deploy({ pushed: true, ...w.args })).toMatchObject({ verdict: 'LIVE' });
    expect(w.calls.filter((c) => c.startsWith('POST'))).toEqual([START, 'POST runs/7/rerun-failed-jobs']);
    const red = world({ reads: [done('failure'), done('timed_out', 2)] });
    expect(await deploy({ pushed: true, ...red.args })).toMatchObject({ verdict: 'NOT_LIVE', why: expect.stringContaining('deploy run 7 ended timed_out') });
    expect(red.calls.filter((c) => c.endsWith('rerun-failed-jobs'))).toHaveLength(1);
    const no = world({ reads: [done('cancelled')], rerun: new Error('HTTP 403') });
    expect(await deploy({ pushed: true, ...no.args })).toMatchObject({ verdict: 'NOT_LIVE' });
  });

  it('a run that failed after it shipped the pages is live: they are read first, and it is not run again', async () => {
    const w = world({ before: 'safe', reads: [done('failure')] });
    expect(await deploy({ pushed: true, ...w.args })).toMatchObject({ verdict: 'LIVE', why: expect.stringContaining('deploy run 7 ended failure') });
    expect(w.calls).toEqual([START, 'GET runs/7']);
    expect(w.lines.filter((l) => l.startsWith('::warning::'))).toEqual([expect.stringContaining('deploy run 7 ended failure')]);
    const green = world();
    await deploy({ pushed: true, ...green.args });
    expect(green.lines.join('\n')).not.toContain('::warning::');
  });

  it('a run that failed with the pages behind is run once more, then it is not live', async () => {
    const w = world({ reads: [done('failure'), done('failure', 2)] });
    expect(await deploy({ pushed: true, ...w.args })).toMatchObject({
      verdict: 'NOT_LIVE', why: expect.stringMatching(/deploy run 7 ended failure.*kimi on https:\/\/algovault\.com\/integrations: ok, not safe/) });
    expect(w.calls).toEqual([START, 'GET runs/7', 'POST runs/7/rerun-failed-jobs', 'GET runs/7']);
  });

  it('a run that never ended is live when the pages are, and is named', async () => {
    const w = world({ before: 'safe', reads: [{ status: 'in_progress' }] });
    expect(await deploy({ pushed: true, ...w.args })).toMatchObject({ verdict: 'LIVE', why: expect.stringContaining('deploy run 7 did not end in time') });
    expect(w.lines.filter((l) => l.startsWith('::warning::'))).toHaveLength(1);
    expect(w.calls.filter((c) => c.startsWith('POST'))).toEqual([START]);
  });

  it('a failed run that left the pages unreadable is run once more; still unreadable is unknown', async () => {
    const down = async () => { throw new Error('HTTP 502'); };
    const w = world({ reads: [done('failure'), done('success', 2)] });
    const back = async () => { if (!w.calls.some((c) => c.endsWith('rerun-failed-jobs'))) throw new Error('HTTP 502'); return page('safe', 'kimi'); };
    expect(await deploy({ pushed: true, ...w.args, readPage: back })).toMatchObject({ verdict: 'LIVE' });
    const never = world({ reads: [done('failure'), done('failure', 2)] });
    await expect(deploy({ pushed: true, ...never.args, readPage: down })).rejects.toThrow('cannot be read (HTTP 502)');
  });

  it('a deploy that never ends is not live, and a GitHub that stops answering is unknown', async () => {
    const stuck = world({ reads: [{ status: 'queued' }] });
    expect(await deploy({ pushed: true, ...stuck.args })).toMatchObject({ verdict: 'NOT_LIVE', why: expect.stringContaining('deploy run 7 did not end in time') });
    expect(stuck.sleptMinutes()).toBeGreaterThanOrEqual(150);
    expect(stuck.sleptMinutes()).toBeLessThan(200);
    // Both attempts share the time: the job that waits has a ceiling of its own.
    const slow = world({ reads: [...Array.from({ length: 200 }, () => ({ status: 'queued' })), done('failure'), { status: 'queued', run_attempt: 2 }] });
    expect(await deploy({ pushed: true, ...slow.args })).toMatchObject({ verdict: 'NOT_LIVE' });
    expect(slow.sleptMinutes()).toBeLessThan(200);
    const blink = Array.from({ length: 9 }, () => new Error('HTTP 502'));
    expect(await deploy({ pushed: true, ...world({ reads: [...blink, done('success')] }).args })).toMatchObject({ verdict: 'LIVE' });
    await expect(deploy({ pushed: true, ...world({ reads: [new Error('HTTP 502')] }).args })).rejects.toThrow('GitHub stopped answering');
  });

  it('a green deploy whose pages still say the old state is not live', async () => {
    const w = world({ after: 'ok' });
    expect(await deploy({ pushed: true, ...w.args })).toMatchObject({
      verdict: 'NOT_LIVE', why: expect.stringContaining('kimi on https://algovault.com/integrations: ok, not safe') });
    const bare = world();
    expect(await deploy({ pushed: true, ...bare.args, readPage: async () => '<p>no card</p>' })).toMatchObject({
      verdict: 'NOT_LIVE', why: expect.stringContaining('no marker, not safe') });
    const mixed = world();
    expect(await deploy({ pushed: true, ...mixed.args, readPage: async () => page('ok', 'kimi') + page('safe', 'kimi') })).toMatchObject({ verdict: 'NOT_LIVE' });
  });

  it('pages it cannot read are unknown, never live', async () => {
    const w = world();
    await expect(deploy({ pushed: true, ...w.args, readPage: async () => { throw new Error('HTTP 503'); } })).rejects.toThrow('cannot be read (HTTP 503)');
    let n = 0;
    const flaky = world({ before: 'safe' });
    const readPage = async () => { n += 1; if (n < 3) throw new Error('HTTP 503'); return page('safe', 'kimi'); };
    expect(await deploy({ pushed: false, ...flaky.args, readPage })).toMatchObject({ verdict: 'NOTHING_TO_DO' });
  });

  it('a client only the README shows is live with the deploy', async () => {
    const w = world();
    expect(await deploy({ pushed: true, ...w.args, asked: ['windsurf'] })).toMatchObject({ verdict: 'LIVE' });
    // No page can speak for it, so a run that failed leaves nothing to judge by.
    const red = world({ before: 'safe', reads: [done('failure'), done('failure', 2)] });
    expect(await deploy({ pushed: true, ...red.args, asked: ['kimi', 'windsurf'] })).toMatchObject({ verdict: 'NOT_LIVE', why: expect.stringContaining('windsurf') });
  });

  it('asks GitHub in the version it was written for, and shows an error without the token', async () => {
    const sent: Array<[string, RequestInit]> = [];
    const answer = (status: number, body: string) => githubApi({ GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 'tok-1' } as NodeJS.ProcessEnv,
      (async (url: string, init: RequestInit) => { sent.push([url, init]); return new Response(status === 204 ? null : body, { status }); }) as unknown as typeof fetch);
    expect(await answer(200, '{"workflow_run_id": 7}')('POST', 'workflows/deploy.yml/dispatches', { ref: 'main' })).toEqual({ workflow_run_id: 7 });
    expect(sent[0][0]).toBe('https://api.github.com/repos/o/r/actions/workflows/deploy.yml/dispatches');
    expect(sent[0][1]).toMatchObject({ method: 'POST', body: '{"ref":"main"}', headers: { Authorization: 'Bearer tok-1', 'X-GitHub-Api-Version': '2026-03-10' } });
    expect(await answer(204, '')('POST', 'runs/7/rerun-failed-jobs')).toEqual({});
    await expect(answer(403, '{"message":"no"}')('GET', 'runs/7')).rejects.toThrow(/^GET runs\/7: HTTP 403 \{"message":"no"\}$/);
  });
});

describe('the workflow — its own shell, on real git', () => {
  const FILE = path.join(REPO, '.github/workflows/client-route-switch.yml');
  const flow = yaml.load(readFileSync(FILE, 'utf8')) as { jobs: { switch: { steps: Array<{ id?: string; run?: string; env?: Record<string, string> }> } } };
  const steps = flow.jobs.switch.steps;
  const LAND = steps.find((s) => s.id === 'land')!.run!;

  /**
   * One call of apply-client-route-request.mjs: what it does besides ending with `say`. `move` lands
   * someone else's commit on main meanwhile, `litter` leaves the tree as a test suite may.
   */
  interface Call { phase: string; say: string; move?: 'elsewhere' | 'same page'; litter?: boolean; exit?: number }
  const FAKE = `
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const { CALLS, PLAN, OTHER, RUNNER_TEMP } = process.env;
const phase = process.argv.slice(2).join(' ');
appendFileSync(CALLS, phase + '\\n');
const n = readFileSync(CALLS, 'utf8').trim().split('\\n').length;
const call = JSON.parse(PLAN)[n - 1] ?? { say: 'VERDICT=UNPLANNED' };
const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=o', '-c', 'user.email=o@example.com', ...a], { cwd, stdio: 'pipe' });
if (phase === 'apply') {
  writeFileSync('page.html', readFileSync('page.html', 'utf8').trim() + ' switched\\n');
  git('.', 'add', '--', 'page.html');
  writeFileSync(RUNNER_TEMP + '/client-route-commit.txt', 'switch');
}
if (call.litter) { writeFileSync('page.html', 'left by a test'); writeFileSync('elsewhere.txt', 'left by a test'); }
if (call.move) {
  git(OTHER, 'fetch', '-q', 'origin'); git(OTHER, 'reset', '-q', '--hard', 'origin/main');
  writeFileSync(OTHER + (call.move === 'same page' ? '/page.html' : '/elsewhere.txt'), 'theirs ' + n + '\\n');
  git(OTHER, 'add', '-A'); git(OTHER, 'commit', '-qm', 'theirs ' + n); git(OTHER, 'push', '-q', 'origin', 'HEAD:main');
}
console.log('CLIENT_ROUTE_APPLY_' + call.say);
process.exitCode = call.exit ?? 0;
`;

  function runLand(plan: Call[], refusePush = false) {
    const dir = fresh('land');
    const at = (...p: string[]) => path.join(dir, ...p);
    git(dir, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
    git(dir, 'clone', '-q', 'origin.git', 'other');
    mkdirSync(at('other/scripts'));
    writeFileSync(at('other/scripts/apply-client-route-request.mjs'), FAKE);
    writeFileSync(at('other/page.html'), 'base\n');
    git(at('other'), 'checkout', '-qB', 'main');
    git(at('other'), 'add', '-A');
    git(at('other'), 'commit', '-qm', 'seed');
    git(at('other'), 'push', '-q', 'origin', 'main');
    git(dir, 'clone', '-q', 'origin.git', 'work');
    if (refusePush) {
      writeFileSync(at('origin.git/hooks/pre-receive'), '#!/bin/sh\necho "a rule says no"; exit 1\n');
      chmodSync(at('origin.git/hooks/pre-receive'), 0o755);
    }
    mkdirSync(at('bin'));
    for (const [name, body] of [['npm', `echo "npm $*" >> ${at('npm-calls')}`], ['sleep', 'exit 0']]) {
      writeFileSync(at('bin', name), `#!/bin/sh\n${body}\n`);
      chmodSync(at('bin', name), 0o755);
    }
    writeFileSync(at('step.sh'), LAND);
    writeFileSync(at('out'), '');
    // `bash -e {0}`: what a runner gives a `run:` step without a `shell:`.
    const r = spawnSync('bash', ['-e', at('step.sh')], {
      cwd: at('work'), encoding: 'utf8',
      env: {
        ...CLEAN_ENV, PATH: `${at('bin')}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_OUTPUT: at('out'),
        CALLS: at('calls'), OTHER: at('other'), PLAN: JSON.stringify(plan),
      },
    });
    const log = git(at('origin.git'), 'log', '--format=%s|%an|%p', 'main').split('\n').map((l) => l.split('|'));
    return {
      status: r.status, said: r.stdout + r.stderr, output: readFileSync(at('out'), 'utf8').trim(),
      phases: readFileSync(at('calls'), 'utf8').trim().split('\n'),
      main: log.map(([subject]) => subject), author: log[0][1], merges: log.filter(([, , parents]) => parents.includes(' ')).length,
      page: git(at('origin.git'), 'show', 'main:page.html'),
      verdicts: r.stdout.split('\n').filter((l) => l.startsWith('CLIENT_ROUTE_APPLY_VERDICT=')),
    };
  }
  const APPLY: Call = { phase: 'apply', say: 'STEP=COMMIT' };
  const PROVE: Call = { phase: 'prove', say: 'STEP=PROVEN' };
  const RECHECK: Call = { phase: 'recheck', say: 'STEP=PROVEN' };
  const expected = (plan: Call[]) => plan.map((c) => c.phase);

  it('lands one commit on a quiet main and hands over to the deploy', { timeout: 60_000 }, () => {
    const plan = [APPLY, PROVE];
    const r = runLand(plan);
    expect(r, r.said).toMatchObject({ status: 0, output: 'next=deploy --pushed', main: ['switch', 'seed'], author: 'AlgoVault CI', page: 'base switched' });
    expect(r.phases).toEqual(expected(plan));
    expect(r.verdicts, 'the deploy step ends the run').toEqual([]);
  });

  it('main moved: rebases, checks the change against the new main, lands on top', { timeout: 60_000 }, () => {
    const plan: Call[] = [APPLY, { ...PROVE, move: 'elsewhere', litter: true }, RECHECK];
    const r = runLand(plan);
    expect(r, r.said).toMatchObject({ status: 0, output: 'next=deploy --pushed', main: ['switch', 'theirs 2', 'seed'], merges: 0, page: 'base switched' });
    expect(r.phases).toEqual(expected(plan));
  });

  it.each<[string, Call]>([
    ['the change no longer fits', { phase: 'recheck', say: 'STEP=START_OVER' }],
    ['the check died', { phase: 'recheck', say: 'STEP=PROVEN', exit: 137 }],
  ])('main moved and %s: starts over from the new main', { timeout: 60_000 }, (_what, recheckCall) => {
    const plan: Call[] = [APPLY, { ...PROVE, move: 'elsewhere' }, recheckCall, APPLY, PROVE];
    const r = runLand(plan);
    expect(r, r.said).toMatchObject({ status: 0, main: ['switch', 'theirs 2', 'seed'], page: 'base switched' });
    expect(r.phases).toEqual(expected(plan));
  });

  it('main changed the same page: the conflict starts over, and their change stays', { timeout: 60_000 }, () => {
    const plan: Call[] = [APPLY, { ...PROVE, move: 'same page' }, APPLY, PROVE];
    const r = runLand(plan);
    expect(r, r.said).toMatchObject({ status: 0, output: 'next=deploy --pushed', main: ['switch', 'theirs 2', 'seed'], page: 'theirs 2 switched' });
    expect(r.phases).toEqual(expected(plan));
  });

  it('main moved three times: gives up, pushes nothing, starts no deploy', { timeout: 60_000 }, () => {
    const plan: Call[] = [APPLY, { ...PROVE, move: 'elsewhere' }, { ...RECHECK, move: 'elsewhere' }, { ...RECHECK, move: 'elsewhere' }];
    const r = runLand(plan);
    expect(r, r.said).toMatchObject({ status: 1, output: '', page: 'base', verdicts: ['CLIENT_ROUTE_APPLY_VERDICT=INDETERMINATE'] });
    expect(r.phases).toEqual(expected(plan));
    expect(r.main).not.toContain('switch');
  });

  it.each<[string, Call[]]>([
    ['the request is refused', [{ phase: 'apply', say: 'VERDICT=REFUSED', exit: 1 }]],
    ['the proof is red', [APPLY, { phase: 'prove', say: 'VERDICT=REFUSED', exit: 1 }]],
    ['the proof has no verdict', [APPLY, { phase: 'prove', say: 'VERDICT=INDETERMINATE', exit: 3 }]],
    ['the proof died after a test printed the word', [APPLY, { phase: 'prove', say: 'STEP=PROVEN', exit: 137 }]],
  ])('pushes nothing and starts no deploy when %s', { timeout: 60_000 }, (_what, plan) => {
    const r = runLand(plan);
    expect(r, r.said).toMatchObject({ status: 1, output: '', main: ['seed'] });
    expect(r.phases).toEqual(expected(plan));
  });

  it('a request that main has goes straight to the live pages; an empty one ends the run', { timeout: 60_000 }, () => {
    expect(runLand([{ phase: 'apply', say: 'STEP=CHECK_LIVE' }])).toMatchObject({ status: 0, output: 'next=deploy', main: ['seed'] });
    expect(runLand([{ phase: 'apply', say: 'VERDICT=NOTHING_TO_DO' }])).toMatchObject({ status: 0, output: '', main: ['seed'] });
  });

  it('a push refused by a rule is not tried again', { timeout: 60_000 }, () => {
    const plan = [APPLY, PROVE];
    const r = runLand(plan, true);
    expect(r, r.said).toMatchObject({ status: 1, output: '', main: ['seed'], verdicts: ['CLIENT_ROUTE_APPLY_VERDICT=INDETERMINATE'] });
    expect(r.phases).toEqual(expected(plan));
  });

  it('starts on the request alone, writes and starts deploys, and only the last step holds the token', () => {
    const doc = flow as unknown as Record<string, unknown> & { jobs: { switch: Record<string, unknown> } };
    expect(doc.on ?? doc.true).toEqual({ push: { branches: ['main'], paths: [REQUEST_PATH] }, workflow_dispatch: null });
    expect(doc.permissions).toEqual({ contents: 'write', actions: 'write' });
    expect(doc.jobs.switch.if).toBe("github.ref == 'refs/heads/main'");
    const last = steps.at(-1)!;
    expect(last).toMatchObject({ if: "steps.land.outputs.next != ''", run: 'node scripts/apply-client-route-request.mjs $NEXT' });
    expect(steps.filter((s) => JSON.stringify(s).includes('token')).map((s) => steps.indexOf(s))).toEqual([steps.length - 1]);
  });
});

describe('deploy.yml — what the switch needs from it', () => {
  const doc = yaml.load(readFileSync(path.join(REPO, '.github/workflows/deploy.yml'), 'utf8')) as Record<string, any>;

  it('can be started by hand, for main only, and a push of the request starts none', () => {
    const on = doc.on ?? doc.true;
    expect(Object.keys(on)).toEqual(['push', 'workflow_dispatch']);
    expect(on.workflow_dispatch, 'no inputs: a dispatch is the same deploy').toBeNull();
    expect(on.push.branches).toEqual(['main']);
    expect(on.push['paths-ignore']).toContain('ops/monitoring/**');
    expect(REQUEST_PATH.startsWith('ops/monitoring/')).toBe(true);
    // Every job, so a new one cannot run for a branch either.
    for (const [name, job] of Object.entries<Record<string, unknown>>(doc.jobs)) expect(job.if, name).toBe("github.ref == 'refs/heads/main'");
  });
});

describe('owed-read-client-route-rehearsal — did Kimi Code come back by itself?', () => {
  it('its self-test passes, and its count is its own floor', { timeout: 60_000 }, () => {
    const floor = Number(/^_SELF_TEST_MIN_CHECKS = (\d+)$/m.exec(readFileSync(READ, 'utf8'))?.[1]);
    expect(floor).toBeGreaterThan(0);
    const r = spawnSync('python3', ['-B', READ, '--self-test'], { encoding: 'utf8' });
    expect(r.stdout.split('\n').filter((l) => l.startsWith('SELF_TEST_VERDICT=')), r.stdout + r.stderr).toEqual([`SELF_TEST_VERDICT=PASS — ${floor} checks`]);
    expect(r.status).toBe(0);
  });

  it('looks for the words the other parts write', { timeout: 20_000 }, () => {
    const [same, mine] = python(`print(json.dumps([[
      [o.RECORD_PATH, s.RECORD_PATH], [o.LIVE_PAGES, s.LIVE_PAGES], [o.MARKER.pattern, s.MARKER_RE.pattern], [o.ALERT_ID, s.ALERT_ID],
      [o.NIGHT_STATE, s.CHECKER_STATE], [o.REPO_URL, s.FETCH_URL], [o.PLANNED, s.REASONS[-1]]],
      {"slug": o.SLUG, "night": o.NIGHT_KEY, "author": o.WORKFLOW_AUTHOR, "subject": o.WORKFLOW_SUBJECT, "log": o.ALERT_LOG}]))`).json();
    for (const [read, written] of same) expect(read).toEqual(written);
    expect(RECORD.rows[mine.slug]).toMatchObject({ by: 'nightly' });
    const flow = readFileSync(path.join(REPO, '.github/workflows/client-route-switch.yml'), 'utf8');
    const config = (key: string) => new RegExp(`git config user\\.${key} "([^"]+)"`).exec(flow)?.[1];
    expect(mine.author).toBe(`${config('name')} <${config('email')}>`);
    expect(readFileSync(path.join(REPO, 'scripts/apply-client-route-request.mjs'), 'utf8')).toContain(`\`${mine.subject}\${`);
    const wrapper = readFileSync(path.join(REPO, 'ops/monitoring/send_telegram.sh'), 'utf8');
    expect(wrapper).toContain(`LOG="\${ALERT_WRAPPER_LOG:-${mine.log}}"`);
    for (const word of ['FIRED: HTTP', 'SUPPRESSED_COOLDOWN:', 'FAILED_NO_ENV:', 'FAILED_TG_API:']) expect(wrapper).toContain(`log "${word}`);
    // The night's key as the checker writes it: module/slug, for the corpus the row is in.
    expect(python('print(json.dumps([row.split("|")[0] for row in c.CORPUS]))').json()).toContain(mine.night.split('/')[0]);
    expect(mine.night.split('/')[1]).toBe(mine.slug);
  });

  it('its registry row selects it, and gives it no more than the time of the rehearsal', { timeout: 60_000 }, () => {
    const row = JSON.parse(readFileSync(path.join(REPO, 'ops/monitoring/owed-reads.json'), 'utf8')).reads.find((r: { id: string }) => r.id === 'client-route-rehearsal');
    const at = Date.parse(row.anchors.rehearsal_at) / 1000;
    expect(row).toMatchObject({ script: path.basename(READ), anchors: { rehearsal_at: expect.any(String) } });
    expect(row.criteria.length).toBeLessThanOrEqual(400);
    const [due, id] = python(`print(json.dumps([o.back_by(${at}), o.READ_ID]))`).json();
    expect(id).toBe(row.id);
    // It starts after the first request of the day after, and it is still being read at the bar.
    expect(Date.parse(row.not_before) / 1000).toBeGreaterThan(at + 86_400);
    expect(Date.parse(row.not_before) / 1000).toBeLessThan(due);
    expect(Date.parse(row.expires_at) / 1000).toBeGreaterThan(due + 86_400);
    // As the runner calls it, with a row that tries to retune it: refused before it reads anything.
    const r = spawnSync('python3', ['-B', READ, '--run', '--now', String(due)], { input: JSON.stringify({ ...row.anchors, slug: 'cursor' }), encoding: 'utf8' });
    expect(r.stdout.trim().split('\n').map((l) => l.split('=')[0])).toEqual(['OWED_READ_METRICS', 'OWED_READ_VERDICT']);
    expect([r.stdout.trim().split('\n')[1], r.status]).toEqual(['OWED_READ_VERDICT=INDETERMINATE', 3]);
  });
});
