#!/usr/bin/env node
// @ts-check
/**
 * start-deploy.mjs — starts deploy.yml on main from another workflow, and follows that run to its end
 * (OPS-AUDIT-REMEDIATION-HIGH-W4).
 *
 * What a workflow pushes with its own GITHUB_TOKEN starts no other workflow: GitHub's rule against loops.
 * `workflow_dispatch` is the exception to that rule, so a workflow that changes the site starts the
 * deploy itself, right after its push: the drift canary pages when main is ahead of the site for more
 * than 30 minutes. The job needs `actions: write`, and this step GITHUB_TOKEN.
 *
 * Two callers:
 *   .github/workflows/regenerate-landing.yml       runs this file
 *   scripts/apply-client-route-request.mjs deploy  takes startDeploy(), and reads the live pages between
 *                                                  the two attempts
 *
 *   node scripts/start-deploy.mjs
 *
 * The last line is START_DEPLOY_VERDICT=DEPLOYED|FAILED|INDETERMINATE:
 *   DEPLOYED       the run succeeded, if need be after its failed jobs ran once more
 *   FAILED         it could not be started, or it did not succeed
 *   INDETERMINATE  it started, and how it ended is not known
 * Exit: 0 DEPLOYED · 1 FAILED · 3 INDETERMINATE. Read the token.
 *
 * Tests: tests/unit/start-deploy.test.ts; client-route-switch.test.ts for the second caller.
 */
import { realpathSync } from 'node:fs';
import { setTimeout as sleepFor } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const SECOND = 1000;
const START_PAUSES = [0, 10, 30].map((s) => s * SECOND);
const POLL = 30 * SECOND;
/** For both attempts together: the deploy job's own ceiling (70 minutes) twice, and some queue. */
const DEPLOY_MAX = 150 * 60 * SECOND;
const API_FAILURES = 10;

const saidBy = (e) => (e instanceof Error ? e.message : String(e));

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

/** Starts the deploy on main. Without an `id` there is nothing to follow, and `why` says what happened. */
export async function startDeploy({ api = githubApi(), sleep = (ms) => sleepFor(ms), log = console.log } = {}) {
  let id;
  for (const [i, pause] of START_PAUSES.entries()) {
    await sleep(pause);
    try {
      id = (await api('POST', 'workflows/deploy.yml/dispatches', { ref: 'main' })).workflow_run_id;
      break;
    } catch (e) {
      log(`the deploy did not start: ${saidBy(e)}`);
      if (i === START_PAUSES.length - 1) return { started: false, why: `the deploy could not be started in ${START_PAUSES.length} tries` };
    }
  }
  if (!id) return { started: true, why: 'the deploy started, but GitHub did not say which run it is' };
  log(`deploy run ${id} started`);

  let waited = 0;
  let failures = 0;
  return {
    started: true,
    id,
    /** How attempt `n` of the run ended; '' when it did not in time. */
    async ended(n) {
      while (waited < DEPLOY_MAX) {
        await sleep(POLL);
        waited += POLL;
        try {
          const r = await api('GET', `runs/${id}`);
          failures = 0;
          if (r.status === 'completed' && r.run_attempt >= n) return r.conclusion ?? 'none';
        } catch (e) {
          failures += 1;
          log(`the deploy run could not be read: ${saidBy(e)}`);
          if (failures >= API_FAILURES) throw new Error('GitHub stopped answering while the deploy ran');
        }
      }
      return '';
    },
    /** Runs the failed jobs once more: attempt 2. */
    again: () => api('POST', `runs/${id}/rerun-failed-jobs`),
    how: (conclusion) => `deploy run ${id} ${conclusion ? `ended ${conclusion}` : 'did not end in time'}`,
  };
}

/** A run that failed deserves a second attempt. `skipped` was not for main, and would be skipped again. */
export const worthAnother = (conclusion) => Boolean(conclusion) && conclusion !== 'success' && conclusion !== 'skipped';

/** The deploy, from its start to its end, by the run's own conclusion. */
export async function followDeploy({ log = console.log, ...deps } = {}) {
  const run = await startDeploy({ log, ...deps });
  if (!run.id) return { verdict: run.started ? 'INDETERMINATE' : 'FAILED', why: run.why };
  let conclusion = await run.ended(1);
  if (worthAnother(conclusion)) {
    log(`${run.how(conclusion)}; running its failed jobs once more`);
    try {
      await run.again();
    } catch (e) {
      return { verdict: 'FAILED', why: `${run.how(conclusion)} and could not be run again (${saidBy(e)})` };
    }
    conclusion = await run.ended(2);
  }
  if (!conclusion) return { verdict: 'INDETERMINATE', why: run.how(conclusion) };
  return { verdict: conclusion === 'success' ? 'DEPLOYED' : 'FAILED', why: run.how(conclusion) };
}

export const EXIT = { DEPLOYED: 0, FAILED: 1, INDETERMINATE: 3 };

async function main() {
  const out = await followDeploy().catch((e) => ({ verdict: 'INDETERMINATE', why: saidBy(e) }));
  console.log(out.why);
  if (out.verdict !== 'DEPLOYED') {
    console.log('::error::main has the change, and the site may not have it. Starting the calling workflow again deploys nothing:'
      + ` it has nothing left to change. Once the cause is fixed: gh workflow run deploy.yml -R ${process.env.GITHUB_REPOSITORY} --ref main`);
  }
  console.log(`START_DEPLOY_VERDICT=${out.verdict}`);
  process.exitCode = EXIT[out.verdict];
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
