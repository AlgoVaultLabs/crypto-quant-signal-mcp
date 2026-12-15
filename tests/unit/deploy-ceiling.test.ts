/**
 * OPS-DEPLOY-CEILING-W1 — a slow suite must never cut a deploy in half.
 *
 * GitHub cancels a job at the job's `timeout-minutes`, whatever step is running. The suite step had
 * no budget of its own, so when it grew, the 20-minute job ceiling landed on the steps after it:
 * 10 of the last 45 deploy jobs on main (measured 2026-12-15), one of them inside `Deploy via SSH`.
 *
 * The relation that prevents it, so the numbers may move but it may not:
 *   - the suite step and every ssh-exec step carry their own `timeout-minutes`;
 *   - the job ceiling >= the sum of every step budget + HEADROOM_MIN, so no budgeted step can be
 *     cut by the ceiling;
 *   - the suite runs before `Deploy via SSH`, and that step's `if` passes only on a PASS verdict.
 *     A timed-out suite step fails the job, and an `if` without a status function keeps GitHub's
 *     implicit success(), so no host is touched.
 *
 * Why 11 for an ssh-exec step is tests/unit/ssh-exec-step.test.ts's business, not this file's.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import yaml from 'js-yaml';

const WORKFLOW = join(process.cwd(), '.github', 'workflows', 'deploy.yml');
const SUITE = 'Vitest suite (pre-deploy gate)';
const DEPLOY = 'Deploy via SSH';
const PROBER = 'Post-deploy x402 claim-liveness prober (fail-closed)';
const SSH_ACTION = './.github/actions/ssh-exec';
/** The steps without a budget took 185 s together at most (same 45 jobs): about 3x that. */
const HEADROOM_MIN = 10;

type Step = { name?: string; uses?: string; if?: string; 'timeout-minutes'?: unknown };
type Job = { 'timeout-minutes'?: unknown; steps: Step[] };

/** Minutes, or null when absent or not a plain number (an expression is not a budget we can add up). */
const minutes = (o: Step | Job): number | null =>
  typeof o['timeout-minutes'] === 'number' ? o['timeout-minutes'] : null;

/** Every `||` clause must be one of the two equality checks; anything else is refused, not parsed. */
const PASS_CLAUSE = /^steps\.suite_verdict\.outputs\.verdict == '(PASS|PASS_AFTER_ISOLATION)'$/;
const passOnly = (cond: unknown): boolean =>
  typeof cond === 'string' && cond.split('||').every((c) => PASS_CLAUSE.test(c.trim()));

function ceilingViolations(job: Job): string[] {
  const out: string[] = [];
  const suite = job.steps.findIndex((s) => s.name === SUITE);
  const deploy = job.steps.findIndex((s) => s.name === DEPLOY);

  if (suite < 0) out.push(`no step named "${SUITE}"`);
  else if (minutes(job.steps[suite]) === null) out.push('the suite step has no timeout-minutes');

  for (const s of job.steps) {
    if (s.uses === SSH_ACTION && minutes(s) === null) out.push(`ssh-exec step "${s.name}" has no timeout-minutes`);
  }

  const ceiling = minutes(job);
  const needed = job.steps.reduce((sum, s) => sum + (minutes(s) ?? 0), 0) + HEADROOM_MIN;
  if (ceiling === null) out.push('the job has no timeout-minutes');
  else if (ceiling < needed) out.push(`job ceiling ${ceiling} < step budgets + ${HEADROOM_MIN} = ${needed}`);

  if (deploy < 0) out.push(`no step named "${DEPLOY}"`);
  else {
    if (suite > deploy) out.push(`the suite step runs after "${DEPLOY}"`);
    if (!passOnly(job.steps[deploy].if)) out.push(`"${DEPLOY}" can run without a PASS verdict`);
  }
  return out;
}

const load = (): Job => (yaml.load(readFileSync(WORKFLOW, 'utf8')) as { jobs: { deploy: Job } }).jobs.deploy;
const step = (job: Job, name: string): Step => {
  const s = job.steps.find((x) => x.name === name);
  if (!s) throw new Error(`no step named "${name}"`);
  return s;
};

describe('deploy.yml: only the suite step can run out of time, and before a host is touched', () => {
  it('the deploy job has no ceiling violation', () => {
    expect(ceilingViolations(load())).toEqual([]);
  });

  // Each case breaks ONE thing in the real job and must be reported as exactly that one thing.
  const broken: Array<[string, (job: Job) => void, RegExp]> = [
    ['the old 20-minute ceiling', (j) => { j['timeout-minutes'] = 20; }, /^job ceiling 20 < /],
    ['no job ceiling', (j) => { delete j['timeout-minutes']; }, /^the job has no timeout-minutes$/],
    ['no suite budget', (j) => { delete step(j, SUITE)['timeout-minutes']; }, /^the suite step has no timeout-minutes$/],
    ['one ssh-exec step without a budget', (j) => { delete step(j, PROBER)['timeout-minutes']; }, /^ssh-exec step "Post-deploy x402/],
    [
      'the suite moved after the deploy',
      (j) => { j.steps.push(...j.steps.splice(j.steps.indexOf(step(j, SUITE)), 1)); },
      /^the suite step runs after "Deploy via SSH"$/,
    ],
    ['the deploy without its condition', (j) => { delete step(j, DEPLOY).if; }, /can run without a PASS verdict$/],
    [
      'a deploy that also runs on INDETERMINATE',
      (j) => { step(j, DEPLOY).if += " || steps.suite_verdict.outputs.verdict == 'INDETERMINATE'"; },
      /can run without a PASS verdict$/,
    ],
    [
      'a deploy that runs after a failed step',
      (j) => { step(j, DEPLOY).if = `always() && (${step(j, DEPLOY).if})`; },
      /can run without a PASS verdict$/,
    ],
  ];

  it.each(broken)('catches: %s', (_what, breakIt, reported) => {
    const job = load();
    breakIt(job);
    expect(ceilingViolations(job)).toEqual([expect.stringMatching(reported)]);
  });
});
