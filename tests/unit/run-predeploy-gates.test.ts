/**
 * OPS-CLIENT-ROUTE-AUTO-SWITCH-W1 — a robot that writes to main proves its commit the way a deploy
 * would: with the steps deploy.yml really runs before "Deploy via SSH", read from the file and never
 * typed again. The two ways that can go quietly wrong are a gate that fails unseen and a new step
 * that is skipped unseen, so both are planted here.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadWorkflow } from '../../scripts/check-deploy-lane-offline.mjs';
import { planSteps, SKIP } from '../../scripts/run-predeploy-gates.mjs';

const ROOT = process.cwd();
const TMP = mkdtempSync(join(tmpdir(), 'predeploy-gates-'));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

/** Every step the skip list names, as deploy.yml has them, so only the planted step differs. */
const LISTED = `
      - name: Checkout
        uses: actions/checkout@v7
      - name: Setup Node
        uses: actions/setup-node@v7
      - name: Install deps
        run: exit 1
      - name: Vitest suite (pre-deploy gate)
        run: exit 1
      - name: Classify the suite verdict
        run: exit 1
      - name: Upload suite report
        if: always()
        uses: actions/upload-artifact@v7
`;
let n = 0;
/** Runs the real script on a workflow with `steps` between the listed ones and the deploy. */
function run(steps: string, listed = LISTED): { status: number | null; out: string; token?: string } {
  const root = join(TMP, `r${n++}`);
  mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(root, '.github', 'workflows', 'deploy.yml'), `on: { push: { branches: [main] } }
jobs:
  deploy:
    runs-on: ubuntu-latest
    defaults: { run: { shell: 'bash -e {0}' } }
    steps:${listed}${steps}
      - name: Deploy via SSH
        run: echo NEVER_THE_DEPLOY; exit 1
      - name: After the deploy
        run: echo NEVER_AFTER_IT; exit 1
`);
  const r = spawnSync(process.execPath, ['scripts/run-predeploy-gates.mjs', '--root', root], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });
  const out = `${r.stdout}${r.stderr}`;
  return { status: r.status, out, token: out.trim().split('\n').pop() };
}
const GREEN = `
      - name: A green gate
        run: |
          echo "FROM_A_STEP=yes" >> "$GITHUB_ENV"
      - name: The next one reads what it exported
        run: |
          test "$FROM_A_STEP" = yes && test -d "$RUNNER_TEMP" && test "$PWD" -ef "$GITHUB_WORKSPACE"
`;

describe('run-predeploy-gates', () => {
  it('every gate green: PASS, and nothing at or after the deploy runs', { timeout: 60_000 }, () => {
    const r = run(GREEN);
    expect(r.out).not.toMatch(/NEVER_/);
    expect(r.token).toBe('PREDEPLOY_GATES_VERDICT=PASS');
    expect(r.status).toBe(0);
  });

  it('a planted failing gate: FAIL, by name, with what it printed, and the gates after it still run', { timeout: 60_000 }, () => {
    const r = run(`
      - name: A planted gate
        run: echo "why it failed"; exit 1
      - name: The gate after it
        run: echo ok
`);
    expect(r.out).toMatch(/A planted gate/);
    expect(r.out).toMatch(/why it failed/);
    expect(r.out).toMatch(/ok .*The gate after it/);
    expect(r.token).toBe('PREDEPLOY_GATES_VERDICT=FAIL');
    expect(r.status).toBe(1);
  });

  it('a gate that could not verify (exit 3) is not a pass', { timeout: 60_000 }, () => {
    const r = run(`
      - name: A gate that read nothing
        run: exit 3
`);
    expect(r.token).toBe('PREDEPLOY_GATES_VERDICT=INDETERMINATE');
    expect(r.status).toBe(3);
  });

  it.each([
    ['an action', '\n      - name: A new action\n        uses: actions/cache@v5\n', LISTED],
    ['a step with a condition', "\n      - name: A new step\n        if: github.ref == 'refs/heads/main'\n        run: echo ok\n", LISTED],
    ['a step that reads GitHub\'s own values', '\n      - name: A new step\n        run: echo "${{ secrets.X }}"\n', LISTED],
    ['a skip-list line for a step that is gone', GREEN, LISTED.replace('Vitest suite', 'The suite')],
  ])('%s that is not on the skip list: exit 3 before anything runs', { timeout: 60_000 }, (_what, steps, listed) => {
    const r = run(steps, listed);
    expect(r.out).not.toMatch(/^ok /m);
    expect(r.token).toBe('PREDEPLOY_GATES_VERDICT=INDETERMINATE');
    expect(r.status).toBe(3);
  });

  it('no workflow, or none of its steps left to run, is not a pass', { timeout: 60_000 }, () => {
    expect(run('').status).toBe(3);
    const r = spawnSync(process.execPath, ['scripts/run-predeploy-gates.mjs', '--root', join(TMP, 'nowhere')], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });
    expect(r.stdout).toMatch(/PREDEPLOY_GATES_VERDICT=INDETERMINATE\n$/);
    expect(r.status).toBe(3);
  });

  it('values set for the whole job or workflow are not left out quietly', () => {
    const { doc } = loadWorkflow(join(ROOT, '.github', 'workflows', 'deploy.yml'));
    expect(planSteps({ ...doc, env: { X: '1' } }).problems.join()).toMatch(/sets env/);
    expect(planSteps({ ...doc, jobs: { deploy: { ...doc.jobs.deploy, env: { X: '1' } } } }).problems.join()).toMatch(/sets env/);
  });

  it('the real deploy.yml: every step before the deploy is run or stands on the skip list with its reason', () => {
    const { doc } = loadWorkflow(join(ROOT, '.github', 'workflows', 'deploy.yml'));
    const plan = planSteps(doc);
    expect(plan.problems).toEqual([]);
    expect(plan.run.length).toBeGreaterThan(60);
    expect(plan.skipped.map((s: { name: string }) => s.name)).toHaveLength(SKIP.length);
    for (const s of SKIP) expect(s.why.length, s.prefix).toBeGreaterThan(20);
  });
});
