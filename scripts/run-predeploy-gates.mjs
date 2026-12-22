#!/usr/bin/env node
/**
 * run-predeploy-gates.mjs — runs what deploy.yml runs before "Deploy via SSH", here
 * (OPS-CLIENT-ROUTE-AUTO-SWITCH-W1).
 *
 * A robot that writes to main must prove its commit first, or it lands a red one and every deploy
 * after it waits. The steps are read from deploy.yml each time, so a gate added there is run here
 * the same day. SKIP names the few steps that cannot or need not run, each with its reason. A step
 * this file cannot run that is not on SKIP, or a SKIP line that matches no step, is INDETERMINATE
 * before anything runs: a gate is never left out quietly.
 *
 * Each step gets the job's own shell and its own files for $GITHUB_ENV and the rest, so what one
 * step exports the next one reads, as on GitHub. All gates run even when one is red.
 *
 * One last line, PREDEPLOY_GATES_VERDICT=PASS|FAIL|INDETERMINATE; exit 0, 1 or 3. A step that exits
 * 3 could not verify: that is INDETERMINATE, and FAIL wins over it.
 *
 *   node scripts/run-predeploy-gates.mjs [--root <checkout>]
 *
 * Read by: scripts/apply-client-route-request.mjs. Test: tests/unit/run-predeploy-gates.test.ts.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOUNDARY, loadWorkflow } from './check-deploy-lane-offline.mjs';

/** Steps before the deploy that are not run here, matched by the start of their name. */
export const SKIP = [
  { prefix: 'Checkout', why: 'an action; the caller runs in the checkout it wants proven' },
  { prefix: 'Setup Node', why: 'an action; the caller already runs on the Node of this job' },
  { prefix: 'Install deps', why: 'the caller installed the dependencies, or this file could not run' },
  { prefix: 'Vitest suite', why: 'the caller runs the suite itself, because it judges a red one by name' },
  { prefix: 'Classify the suite verdict', why: 'reads the report of the suite step above' },
  { prefix: 'Upload suite report', why: 'an action that stores the report of the suite step above' },
];
const STEP_TIMEOUT_MS = 10 * 60_000;
const EXIT = { PASS: 0, FAIL: 1, INDETERMINATE: 3 };

const nameOf = (step) => String(step?.name ?? step?.uses ?? step?.run ?? '').split('\n')[0];

/** Why this file cannot run a step the way GitHub would; '' when it can. */
function cannotRun(step) {
  if (step.uses || typeof step.run !== 'string') return 'it is an action, not a command';
  const extra = ['if', 'env', 'shell', 'working-directory', 'continue-on-error'].filter((k) => step[k] !== undefined);
  if (extra.length) return `it sets ${extra.join(', ')}`;
  return step.run.includes('${{') ? 'it reads a value only GitHub has' : '';
}

/** The steps before the deploy, sorted into run and skipped. Pure. */
export function planSteps(doc) {
  const job = doc?.jobs?.deploy;
  const steps = Array.isArray(job?.steps) ? job.steps : [];
  const end = steps.findIndex((s) => s?.name === BOUNDARY);
  const problems = end < 0 ? [`deploy.yml has no step named "${BOUNDARY}"`] : [];
  if (doc?.env || job?.env) problems.push('deploy.yml sets env for the whole job, which this file does not pass on');
  const run = [];
  const skipped = [];
  for (const step of steps.slice(0, Math.max(end, 0))) {
    const name = nameOf(step);
    const listed = SKIP.find((s) => name.startsWith(s.prefix));
    const why = cannotRun(step);
    if (listed) skipped.push({ name, prefix: listed.prefix, why: listed.why });
    else if (why) problems.push(`"${name}" cannot run here (${why}) and is not on the skip list`);
    else run.push({ name, id: step.id, script: step.run });
  }
  if (end >= 0) {
    for (const { prefix } of SKIP) {
      const hits = skipped.filter((s) => s.prefix === prefix).length;
      if (hits !== 1) problems.push(`the skip list's "${prefix}" matches ${hits} steps, not one`);
    }
    if (!run.length) problems.push('no step is left to run');
  }
  const shell = job?.defaults?.run?.shell ?? 'bash -e {0}';
  if (!shell.includes('{0}')) problems.push(`the job's shell "${shell}" takes no script`);
  return { problems, run, skipped, shell };
}

/** What a step wrote to its $GITHUB_ENV file. Throws on the multi-line form, which no gate uses. */
function exported(file) {
  return Object.fromEntries(readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => {
    const at = line.search(/=|<</);
    if (at < 1 || line[at] !== '=') throw new Error(`a step exported "${line.slice(0, 60)}", which this file cannot read`);
    return [line.slice(0, at), line.slice(at + 1)];
  }));
}

/** Runs the plan in `root`. @returns {'PASS'|'FAIL'|'INDETERMINATE'} */
export function runPlan(plan, root, log = console.log) {
  const dir = mkdtempSync(join(tmpdir(), 'predeploy-'));
  try {
    const files = Object.fromEntries(['GITHUB_ENV', 'GITHUB_OUTPUT', 'GITHUB_PATH', 'GITHUB_STEP_SUMMARY'].map((k) => {
      writeFileSync(join(dir, k), '');
      return [k, join(dir, k)];
    }));
    const codes = plan.run.map(({ name, id, script }, i) => {
      const file = join(dir, `step-${i}.sh`);
      writeFileSync(file, script);
      const [cmd, ...args] = plan.shell.split(/\s+/).map((w) => w.replace('{0}', file));
      const started = Date.now();
      const r = spawnSync(cmd, args, {
        cwd: root,
        env: { ...process.env, CI: 'true', RUNNER_TEMP: dir, GITHUB_WORKSPACE: root, GITHUB_ACTION: id ?? `step_${i}`, ...files, ...exported(files.GITHUB_ENV) },
        encoding: 'utf8', timeout: STEP_TIMEOUT_MS, maxBuffer: 1 << 28,
      });
      const code = r.status ?? 1;
      log(`${code === 0 ? 'ok ' : `RED (exit ${r.status ?? r.signal ?? r.error?.code}) `} ${((Date.now() - started) / 1000).toFixed(1)}s ${name}`);
      if (code !== 0) log(`${r.stdout ?? ''}${r.stderr ?? ''}`.trimEnd().split('\n').slice(-25).map((l) => `    ${l}`).join('\n'));
      return code;
    });
    if (readFileSync(files.GITHUB_PATH, 'utf8')) throw new Error('a step changed the PATH, which this file does not carry over');
    if (codes.some((c) => c !== 0 && c !== 3)) return 'FAIL';
    return codes.length && codes.every((c) => c === 0) ? 'PASS' : 'INDETERMINATE';
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main(argv) {
  let verdict = 'INDETERMINATE';
  try {
    const at = argv.indexOf('--root');
    const root = resolve(at < 0 ? join(dirname(fileURLToPath(import.meta.url)), '..') : argv[at + 1] ?? '');
    const { doc, error } = loadWorkflow(join(root, '.github', 'workflows', 'deploy.yml'));
    const plan = planSteps(doc);
    const problems = error ? [error] : plan.problems;
    for (const p of problems) console.log(`cannot verify: ${p}`);
    if (!problems.length) {
      for (const s of plan.skipped) console.log(`skipped ${s.name}: ${s.why}`);
      verdict = runPlan(plan, root);
      console.log(`predeploy gates: ${plan.run.length} steps run, ${plan.skipped.length} skipped`);
    }
  } catch (e) {
    console.log(`cannot verify: ${e.message}`);
  }
  console.log(`PREDEPLOY_GATES_VERDICT=${verdict}`);
  process.exitCode = EXIT[verdict];
}

if (process.argv[1]?.endsWith('run-predeploy-gates.mjs')) main(process.argv.slice(2));
