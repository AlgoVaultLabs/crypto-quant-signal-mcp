#!/usr/bin/env node
// @ts-check
/**
 * apply-client-route-request.mjs — turns signal-1's request into the pages people see
 * (OPS-CLIENT-ROUTE-AUTO-SWITCH-W1).
 *
 * ops/monitoring/client-route-switch.py asks: this client shows the safe line, or its steps again. It
 * may write that one file and nothing else. Here, on GitHub, the request is checked once more, the
 * record changes, every page is rendered from it, and the result is proven the way a deploy would be
 * before anything reaches main. The git half (fetch, rebase, push) stands in
 * .github/workflows/client-route-switch.yml, the only caller, because the rules for a robot that writes
 * to main are read there. One phase a call:
 *
 *   apply             check the request, write the record, render the pages, stage them
 *   prove             every pre-deploy gate, then the full suite, on the commit
 *   recheck           after a rebase: the pages still match the rows, and the client tests pass
 *   deploy [--pushed] start the deploy, wait, read the live pages. Without --pushed: only if they lag
 *
 * A phase that hands over to the next one ends with CLIENT_ROUTE_APPLY_STEP=COMMIT|CHECK_LIVE|PROVEN|
 * START_OVER. The one that ends the run prints
 * CLIENT_ROUTE_APPLY_VERDICT=LIVE|NOTHING_TO_DO|REFUSED|NOT_LIVE|INDETERMINATE:
 *   LIVE           the live pages say what main says. If the deploy run did not succeed, the reason and
 *                  a ::warning:: line name it: a check after the pages have shipped can still fail.
 *   NOTHING_TO_DO  the request is empty, or main and the live pages already have it.
 *   REFUSED        the request breaks a rule, or the change would turn main red. Nothing was pushed.
 *   NOT_LIVE       main has the change and the live pages do not. The switch script pages for it.
 *   INDETERMINATE  something could not be read or finished.
 * Exit: 0 for a step, LIVE and NOTHING_TO_DO · 1 REFUSED, NOT_LIVE · 3 INDETERMINATE. Read the token.
 *
 * Tests: tests/unit/client-route-switch.test.ts.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { setTimeout as sleepFor } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REQUEST_PATH = 'ops/monitoring/client-route-request.json';
export const RECORD_PATH = 'src/lib/integrations-data/client-route-state.json';

/** Why a row may show the safe line. The same list is REASONS in client-route-switch.py. */
export const REASONS = [
  'its page no longer has the command we print',
  'its page is gone',
  'its page now uses another name',
  'its page could not be read for 150 days',
  'a planned one-day test',
];
const GONE = REASONS[1];
/** Why a row may show its steps again. */
export const WHY_OK = 'its setup page matches our steps';
const MAX_AGE_DAYS = 2;

/** The pages that carry a marker beside each client, and the file each is served from. */
export const LIVE_PAGES = [
  { url: 'https://algovault.com/integrations', file: 'landing/integrations.html' },
  { url: 'https://algovault.com/', file: 'landing/index.html' },
];

/** The tests that read a client row or a page made from one. The full suite ran before the rebase. */
export const CLIENT_TESTS = [
  'client-routes', 'client-route-switch', 'client-route-digest', 'client-claim-freshness', 'client-setup',
  'integrations-', 'dsh-install-claim', 'mcp-usage-docs-byte-equivalence', 'claim-evidence', 'copy-consistency',
  'readme-', 'build-docs', 'landing-', 'render-equality', 'welcome-byte-parity',
];

const EXIT = { LIVE: 0, NOTHING_TO_DO: 0, REFUSED: 1, NOT_LIVE: 1, INDETERMINATE: 3 };
/** @typedef {{verdict: keyof typeof EXIT, why: string} | {step: 'COMMIT'|'CHECK_LIVE'|'PROVEN'|'START_OVER', why: string}} Outcome */

// ── the request, checked again ──────────────────────────────────────────────────────────────────

/**
 * What the request changes in the record, or why it may not. All or nothing: one bad row refuses it.
 * A row the record already has is not a change, however old the request is.
 * @returns {{problems: string[], asked: string[], change: Record<string, object>}}
 */
export function judgeRequest(request, record, today) {
  const rows = request?.rows;
  if (typeof rows !== 'object' || rows === null || Array.isArray(rows) || !Number.isInteger(request.attempt)) {
    return { problems: ['it is not {"attempt": number, "rows": {…}}'], asked: [], change: {} };
  }
  const asked = Object.keys(rows);
  const problems = [];
  const change = {};
  for (const slug of asked) {
    const want = rows[slug] ?? {};
    const has = Object.hasOwn(record.rows, slug) ? record.rows[slug] : null;
    const no = (why) => problems.push(`${slug}: ${why}`);
    if (!has) no('no such client');
    else if (has.by !== 'nightly') no('its state is set by hand, so no program may change it');
    else if (want.state !== 'ok' && want.state !== 'safe') no(`"${want.state}" is not a state`);
    else if (want.state !== has.state) {
      const age = /^\d{4}-\d{2}-\d{2}$/.test(want.since) ? (Date.parse(today) - Date.parse(want.since)) / 86_400_000 : NaN;
      if (!(age >= 0 && age <= MAX_AGE_DAYS)) no(`it was asked for on "${want.since}", which is not in the last ${MAX_AGE_DAYS} days`);
      if (!(want.state === 'ok' ? want.why === WHY_OK : REASONS.includes(want.why))) no(`"${want.why}" is not a listed reason`);
      if (want.sourceGone !== (want.why === GONE)) no(`sourceGone is ${want.sourceGone} beside "${want.why}"`);
      change[slug] = { state: want.state, since: want.since, why: want.why, by: 'nightly', ...(want.sourceGone ? { sourceGone: true } : {}) };
    }
  }
  return { problems, asked, change };
}

const readJson = (root, file) => JSON.parse(readFileSync(join(root, file), 'utf8'));

function run(cmd, args, options = {}) {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  return spawnSync(cmd, args, { cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit'], encoding: 'utf8', ...options });
}

/** The value of `name=` in what a command printed; it is shown as well. '' when it printed none. */
function tokenOf(name, cmd, args) {
  const r = run(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 });
  process.stdout.write(`${r.stdout ?? ''}${r.stderr ?? ''}`);
  return [...`${r.stdout ?? ''}`.matchAll(new RegExp(`^${name}=([A-Z_]+)$`, 'gm'))].at(-1)?.[1] ?? '';
}

/** Every path that differs from the commit, new files too. */
function changedPaths(root) {
  const r = spawnSync('git', ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git status: ${r.stderr}`);
  return r.stdout.split('\0').filter(Boolean).map((l) => l.slice(3));
}

/** The pages a change of state may touch, from the generator that writes them. */
async function clientPageList() {
  const { loadClients, pageList } = await import('./build_client_regions.mjs');
  const clients = loadClients();
  if (!clients) throw new Error('the rows are not compiled');
  return pageList(clients);
}

/**
 * Write the record and render every page from it, then stage exactly what changed.
 * @returns {Promise<Outcome>}
 */
export async function apply({
  root = ROOT,
  today = new Date().toISOString().slice(0, 10),
  render = () => run('npm', ['run', 'clients:build']).status === 0,
  pageList = clientPageList,
  messageFile = join(process.env.RUNNER_TEMP ?? ROOT, 'client-route-commit.txt'),
} = {}) {
  let request;
  try {
    request = readJson(root, REQUEST_PATH);
  } catch (e) {
    return { verdict: 'REFUSED', why: `the request cannot be read: ${e instanceof Error ? e.message : e}` };
  }
  const record = readJson(root, RECORD_PATH);
  const { problems, asked, change } = judgeRequest(request, record, today);
  if (problems.length) return { verdict: 'REFUSED', why: `the request breaks a rule. ${problems.join('. ')}` };
  if (!asked.length) return { verdict: 'NOTHING_TO_DO', why: 'the request names no client' };
  if (!Object.keys(change).length) return { step: 'CHECK_LIVE', why: `main already has ${asked.join(', ')} as asked` };

  Object.assign(record.rows, change);
  writeFileSync(join(root, RECORD_PATH), `${JSON.stringify(record, null, 2)}\n`);
  if (!render()) return { verdict: 'INDETERMINATE', why: 'the pages could not be rendered' };

  const changed = changedPaths(root);
  const allowed = new Set([RECORD_PATH, ...(await pageList())]);
  const outside = changed.filter((p) => !allowed.has(p));
  if (outside.length) return { verdict: 'REFUSED', why: `rendering changed files that are not client pages: ${outside.join(', ')}` };
  const add = spawnSync('git', ['add', '--', ...changed], { cwd: root, encoding: 'utf8' });
  if (add.status !== 0) throw new Error(`git add: ${add.stderr}`);

  const said = Object.entries(change).map(([slug, r]) => `${slug} -> ${r.state} (${r.why})`);
  writeFileSync(messageFile, `chore(client-routes): ${said.join(', ')}

Machine-generated by .github/workflows/client-route-switch.yml from the request signal-1 pushed
(${REQUEST_PATH}). The pages come from \`npm run clients:build\`; do not edit them by hand.
Pushed with GITHUB_TOKEN, which starts no deploy, so the workflow starts Deploy to Hetzner itself.
`);
  return { step: 'COMMIT', why: `${said.join(', ')}; ${changed.length} files` };
}

// ── the proof ───────────────────────────────────────────────────────────────────────────────────

const REPORT = '.vitest-report.json';
const SHAPES = '.vitest-error-shapes.json';
/** Its lock tests are timed, and red now and then on a busy machine. It gets one more run, alone. */
const RERUN_ONCE = 'tests/unit/with-lock.test.ts';

/** The test files a vitest JSON report calls failed. */
export function failedFiles(report, root = ROOT) {
  return report.testResults.filter((f) => f.status === 'failed').map((f) => relative(root, f.name));
}

const PROOF = {
  token: tokenOf,
  ok: (cmd, args, options) => run(cmd, args, options).status === 0,
  clear: () => [REPORT, SHAPES].forEach((f) => rmSync(join(ROOT, f), { force: true })),
  failed: () => (existsSync(join(ROOT, REPORT)) ? failedFiles(readJson(ROOT, REPORT)) : []),
};

/** What a deploy would say about this commit: the same gates, the same suite, the same judge. @returns {Outcome} */
export function prove({ token, ok, clear, failed } = PROOF) {
  const gates = token('PREDEPLOY_GATES_VERDICT', 'node', ['scripts/run-predeploy-gates.mjs']);
  if (gates === 'FAIL') return { verdict: 'REFUSED', why: 'a pre-deploy gate is red' };
  if (gates !== 'PASS') return { verdict: 'INDETERMINATE', why: 'the pre-deploy gates could not be verified' };

  // As in deploy.yml: one file that opens the shared database first, then the suite, then its judge. A
  // report from an earlier try must not be judged as this one's.
  clear();
  ok('npx', ['vitest', 'run', 'tests/agent-session-source-stamp.test.ts'], { stdio: 'ignore' });
  ok('npx', ['vitest', 'run', '--reporter=default', '--reporter=json', `--outputFile=${REPORT}`,
    '--reporter=./scripts/vitest-error-shape-reporter.mjs'], { timeout: 45 * 60_000 });
  const suite = token('SUITE_VERDICT', 'node', ['scripts/classify-suite-verdict.mjs', REPORT, `--sidecar=${SHAPES}`]);
  if (suite === 'PASS' || suite === 'PASS_AFTER_ISOLATION') return { step: 'PROVEN', why: `every gate and the full suite (${suite})` };
  const red = failed();
  if (red.length === 1 && red[0] === RERUN_ONCE && ok('npx', ['vitest', 'run', RERUN_ONCE])) {
    return { step: 'PROVEN', why: `every gate and the full suite; ${RERUN_ONCE} on its second run` };
  }
  return suite === 'FAIL'
    ? { verdict: 'REFUSED', why: `the suite is red: ${red.join(', ')}` }
    : { verdict: 'INDETERMINATE', why: 'the suite reached no verdict' };
}

/** After a rebase. Red means the new main changed something under us, so the caller starts over. @returns {Outcome} */
export function recheck({ ok } = PROOF) {
  const green = ok('npm', ['ci', '--no-audit', '--no-fund']) && ok('npm', ['run', 'build'])
    && ok('npm', ['run', 'clients:check']) && ok('npx', ['vitest', 'run', ...CLIENT_TESTS]);
  return green ? { step: 'PROVEN', why: 'the pages match the rows on the new main' }
    : { step: 'START_OVER', why: 'the change does not fit the new main' };
}

// ── the deploy, and what visitors get ───────────────────────────────────────────────────────────

/** {slug: ok | safe | mixed} from the markers in a page. */
export function markersIn(html) {
  const seen = {};
  for (const [, slug, state] of html.matchAll(/data-client="([a-z0-9-]+)" data-route-state="(ok|safe)"/g)) {
    seen[slug] = (seen[slug] ?? state) === state ? state : 'mixed';
  }
  return seen;
}

/** Where the live pages differ from the files for the clients asked for. A README-only client is on neither. */
export async function behind(asked, { files, readPage, sleep, pauses }) {
  const out = [];
  for (const { url, file } of LIVE_PAGES) {
    const ours = markersIn(files(file));
    let html = '';
    for (const [i, pause] of pauses.entries()) {
      await sleep(pause);
      try {
        html = await readPage(url);
        break;
      } catch (e) {
        if (i === pauses.length - 1) throw new Error(`${url} cannot be read (${e instanceof Error ? e.message : e})`);
      }
    }
    const live = markersIn(html);
    for (const slug of asked) if (ours[slug] && live[slug] !== ours[slug]) out.push(`${slug} on ${url}: ${live[slug] ?? 'no marker'}, not ${ours[slug]}`);
  }
  return out;
}

const SECOND = 1000;
const READ_PAUSES = [0, 5, 15].map((s) => s * SECOND);
const START_PAUSES = [0, 10, 30].map((s) => s * SECOND);
/** The pages carry `max-age=60` and the deploy restarts what serves them. */
const SETTLE_PAUSES = [0, 30, 60, 90].map((s) => s * SECOND);
const POLL = 30 * SECOND;
/** For both attempts together: the deploy job's own ceiling (70 minutes) twice, and some queue. */
const DEPLOY_MAX = 150 * 60 * SECOND;
const API_FAILURES = 10;

/** GitHub's API for this repository: JSON in, JSON out, any status but 2xx throws. */
export function githubApi(env = process.env, fetchFn = fetch) {
  return async (method, path, body) => {
    const r = await fetchFn(`${env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${env.GITHUB_REPOSITORY}/actions/${path}`, {
      method,
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${env.GITHUB_TOKEN}`, 'X-GitHub-Api-Version': '2026-03-10' },
      signal: AbortSignal.timeout(30 * SECOND),
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`${method} ${path}: HTTP ${r.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : {};
  };
}

async function readLivePage(url) {
  const r = await fetch(`${url}?cb=${Date.now()}`, {
    headers: { 'User-Agent': 'algovault-client-route-switch/1.0' }, signal: AbortSignal.timeout(30 * SECOND),
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.text();
}

/**
 * GITHUB_TOKEN's push started no deploy, and the drift canary pages when main is ahead of the site for
 * more than 30 minutes, so this comes right after it. The live pages decide, however the run ended: it
 * can fail after it shipped them. Its commit decides nothing: GitHub may record the one before the
 * switch, while the host builds origin/main.
 * @returns {Promise<Outcome>}
 */
export async function deploy({
  pushed,
  asked = Object.keys(readJson(ROOT, REQUEST_PATH).rows),
  files = (file) => readFileSync(join(ROOT, file), 'utf8'),
  api = githubApi(),
  readPage = readLivePage,
  sleep = (ms) => sleepFor(ms),
  log = console.log,
}) {
  const read = (pauses = READ_PAUSES) => behind(asked, { files, readPage, sleep, pauses });
  if (!pushed) {
    const late = await read();
    if (!late.length) return { verdict: 'NOTHING_TO_DO', why: `the live pages have ${asked.join(', ')} already` };
    log(`main is ahead of the live pages: ${late.join('; ')}`);
  }

  let id;
  for (const [i, pause] of START_PAUSES.entries()) {
    await sleep(pause);
    try {
      id = (await api('POST', 'workflows/deploy.yml/dispatches', { ref: 'main' })).workflow_run_id;
      break;
    } catch (e) {
      log(`the deploy did not start: ${e instanceof Error ? e.message : e}`);
      if (i === START_PAUSES.length - 1) return { verdict: 'NOT_LIVE', why: `the deploy could not be started in ${START_PAUSES.length} tries` };
    }
  }
  if (!id) return { verdict: 'INDETERMINATE', why: 'the deploy started, but GitHub did not say which run it is' };
  log(`deploy run ${id} started`);

  let waited = 0;
  let failures = 0;
  /** How attempt `n` of the run ended; '' when it did not in time. */
  const conclusionOf = async (n) => {
    while (waited < DEPLOY_MAX) {
      await sleep(POLL);
      waited += POLL;
      try {
        const r = await api('GET', `runs/${id}`);
        failures = 0;
        if (r.status === 'completed' && r.run_attempt >= n) return r.conclusion ?? 'none';
      } catch (e) {
        failures += 1;
        log(`the deploy run could not be read: ${e instanceof Error ? e.message : e}`);
        if (failures >= API_FAILURES) throw new Error('GitHub stopped answering while the deploy ran');
      }
    }
    return '';
  };

  /** What the live pages still miss, once the deploy has had its time to settle. */
  const missing = async (conclusion) => {
    let late = [];
    for (const pause of SETTLE_PAUSES) {
      await sleep(pause);
      late = await read();
      if (!late.length) break;
    }
    if (conclusion === 'success') return late;
    // No page speaks for a README-only client, so there only a run that succeeded counts.
    const unseen = asked.filter((slug) => !LIVE_PAGES.some(({ file }) => markersIn(files(file))[slug]));
    return [...late, ...unseen.map((slug) => `${slug}: on no page this can read`)];
  };
  const how = (conclusion) => `deploy run ${id} ${conclusion ? `ended ${conclusion}` : 'did not end in time'}`;

  let conclusion = await conclusionOf(1);
  // `skipped` is a run that was not for main. Running it again would skip it again.
  const failed = Boolean(conclusion) && conclusion !== 'success' && conclusion !== 'skipped';
  let late = await missing(conclusion).catch((e) => {
    if (!failed) throw e;
    return [e instanceof Error ? e.message : String(e)]; // a bad deploy can take the site down
  });
  if (failed && late.length) {
    log(`${how(conclusion)} and ${late.join('; ')}; running its failed jobs once more`);
    try {
      await api('POST', `runs/${id}/rerun-failed-jobs`);
    } catch (e) {
      return { verdict: 'NOT_LIVE', why: `${how(conclusion)} and could not be run again (${e instanceof Error ? e.message : e})` };
    }
    conclusion = await conclusionOf(2);
    late = await missing(conclusion);
  }

  if (late.length) return { verdict: 'NOT_LIVE', why: `${conclusion === 'success' ? `deploy run ${id} succeeded, but` : `${how(conclusion)} and`} ${late.join('; ')}` };
  const shown = `the live pages have ${asked.join(', ')} as main has`;
  if (conclusion === 'success') return { verdict: 'LIVE', why: `deploy run ${id}; ${shown}` };
  const why = `${how(conclusion)}, but ${shown}`;
  log(`::warning::${why}`);
  return { verdict: 'LIVE', why };
}

async function main([phase, ...flags]) {
  /** @type {Outcome} */
  let out;
  try {
    if (phase === 'apply') out = await apply();
    else if (phase === 'prove') out = prove();
    else if (phase === 'recheck') out = recheck();
    else if (phase === 'deploy') out = await deploy({ pushed: flags.includes('--pushed') });
    else throw new Error(`no phase "${phase}"; one of apply, prove, recheck, deploy`);
  } catch (e) {
    out = { verdict: 'INDETERMINATE', why: e instanceof Error ? e.message : String(e) };
  }
  console.log(`client routes: ${out.why}`);
  console.log('verdict' in out ? `CLIENT_ROUTE_APPLY_VERDICT=${out.verdict}` : `CLIENT_ROUTE_APPLY_STEP=${out.step}`);
  process.exitCode = 'verdict' in out ? EXIT[out.verdict] : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
