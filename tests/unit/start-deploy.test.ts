/**
 * OPS-AUDIT-REMEDIATION-HIGH-W4 — scripts/start-deploy.mjs, the one place that starts deploy.yml from
 * another workflow and waits for it.
 *
 * A push by a run's own GITHUB_TOKEN starts no workflow, so a workflow that changes the site starts the
 * deploy itself. Two do: client-route-switch.yml, which also reads the live pages
 * (client-route-switch.test.ts holds that), and regenerate-landing.yml, which follows the run to its end.
 *
 * SPAWN BUDGET DECLARED: the blocks that start a process carry `{ timeout }` in the OPTIONS ARG.
 */
import { execFile, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXIT, followDeploy } from '../../scripts/start-deploy.mjs';

const REPO = path.resolve(__dirname, '../..');
const SCRIPT = path.join(REPO, 'scripts/start-deploy.mjs');

type Answer = object | Error;
const done = (conclusion: string, run_attempt = 1) => ({ status: 'completed', conclusion, run_attempt });
const START = 'POST workflows/deploy.yml/dispatches {"ref":"main"}';
const RERUN = 'POST runs/7/rerun-failed-jobs';

/** A GitHub that starts run 7 and then answers each read of it from `reads`; the last answer repeats. */
function world({ starts = [{ workflow_run_id: 7 }] as Answer[], reads = [done('success')] as Answer[], rerun = {} as Answer } = {}) {
  const calls: string[] = [];
  let slept = 0;
  const next = (list: Answer[]) => { const a = list.length > 1 ? list.shift()! : list[0]; if (a instanceof Error) throw a; return a; };
  return {
    calls, sleptMinutes: () => slept / 60_000,
    deps: {
      log: () => {}, sleep: async (ms: number) => { slept += ms; },
      api: async (method: string, p: string, body?: object) => {
        calls.push(`${method} ${p}${body ? ` ${JSON.stringify(body)}` : ''}`);
        return next(p.endsWith('/dispatches') ? starts : p.endsWith('/rerun-failed-jobs') ? [rerun] : reads);
      },
    },
  };
}

describe('followDeploy', () => {
  it('starts the deploy on main at once and waits for its end', async () => {
    const w = world({ reads: [{ status: 'queued' }, { status: 'in_progress' }, done('success')] });
    expect(await followDeploy(w.deps)).toEqual({ verdict: 'DEPLOYED', why: 'deploy run 7 ended success' });
    expect(w.calls).toEqual([START, 'GET runs/7', 'GET runs/7', 'GET runs/7']);
  });

  it('a start that fails is tried three times', async () => {
    const down = new Error('HTTP 502');
    expect(await followDeploy(world({ starts: [down, down, { workflow_run_id: 7 }] }).deps)).toMatchObject({ verdict: 'DEPLOYED' });
    const never = world({ starts: [down] });
    expect(await followDeploy(never.deps)).toEqual({ verdict: 'FAILED', why: 'the deploy could not be started in 3 tries' });
    expect(never.calls).toEqual([START, START, START]);
    expect(never.sleptMinutes()).toBeLessThan(5);
  });

  it('a start that names no run is unknown, and is not repeated', async () => {
    const w = world({ starts: [{}] });
    expect(await followDeploy(w.deps)).toEqual({ verdict: 'INDETERMINATE', why: 'the deploy started, but GitHub did not say which run it is' });
    expect(w.calls).toEqual([START]);
  });

  it('runs the failed jobs once more, and waits for that attempt rather than the first one\'s end', async () => {
    const w = world({ reads: [done('failure'), done('failure'), { status: 'in_progress', run_attempt: 2 }, done('success', 2)] });
    expect(await followDeploy(w.deps)).toMatchObject({ verdict: 'DEPLOYED' });
    expect(w.calls.filter((c) => c.startsWith('POST'))).toEqual([START, RERUN]);
    const red = world({ reads: [done('failure'), done('timed_out', 2)] });
    expect(await followDeploy(red.deps)).toEqual({ verdict: 'FAILED', why: 'deploy run 7 ended timed_out' });
    expect(red.calls.filter((c) => c === RERUN)).toHaveLength(1);
    const no = world({ reads: [done('cancelled')], rerun: new Error('HTTP 403') });
    expect(await followDeploy(no.deps)).toEqual({ verdict: 'FAILED', why: 'deploy run 7 ended cancelled and could not be run again (HTTP 403)' });
  });

  it('a skipped run deployed nothing, and is not run again', async () => {
    const w = world({ reads: [done('skipped')] });
    expect(await followDeploy(w.deps)).toEqual({ verdict: 'FAILED', why: 'deploy run 7 ended skipped' });
    expect(w.calls).toEqual([START, 'GET runs/7']);
  });

  it('a run that does not end in time is unknown; both attempts share the time', async () => {
    const stuck = world({ reads: [{ status: 'queued' }] });
    expect(await followDeploy(stuck.deps)).toEqual({ verdict: 'INDETERMINATE', why: 'deploy run 7 did not end in time' });
    expect(stuck.sleptMinutes()).toBe(150);
    const slow = world({ reads: [...Array.from({ length: 200 }, () => ({ status: 'queued' })), done('failure'), { status: 'queued', run_attempt: 2 }] });
    expect(await followDeploy(slow.deps)).toMatchObject({ verdict: 'INDETERMINATE' });
    expect(slow.sleptMinutes()).toBe(150);
  });

  it('nine failed reads in a row are ridden out, ten are a GitHub that stopped answering', async () => {
    const blink = Array.from({ length: 9 }, () => new Error('HTTP 502'));
    expect(await followDeploy(world({ reads: [...blink, done('success')] }).deps)).toMatchObject({ verdict: 'DEPLOYED' });
    await expect(followDeploy(world({ reads: [new Error('HTTP 502')] }).deps)).rejects.toThrow('GitHub stopped answering');
  });
});

describe('the command line', () => {
  it('ends with one verdict, and its exit code is that verdict\'s', { timeout: 30_000 }, async () => {
    expect(EXIT).toEqual({ DEPLOYED: 0, FAILED: 1, INDETERMINATE: 3 });
    const asked: string[] = [];
    const server = createServer((req, res) => { asked.push(`${req.method} ${req.url} ${req.headers.authorization}`); res.end('{}'); });
    await new Promise<void>((ready) => { server.listen(0, '127.0.0.1', ready); });
    const env = { ...process.env, GITHUB_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 'not-a-token' };
    const r = await new Promise<{ code: number; out: string }>((end) => {
      execFile(process.execPath, [SCRIPT], { env }, (e, stdout, stderr) => end({ code: (e?.code as number | undefined) ?? 0, out: stdout + stderr }));
    });
    server.close();
    expect(asked).toEqual(['POST /repos/o/r/actions/workflows/deploy.yml/dispatches Bearer not-a-token']);
    expect(r.code, r.out).toBe(3);
    const lines = r.out.trimEnd().split('\n');
    expect(lines.filter((l) => l.startsWith('START_DEPLOY_VERDICT='))).toEqual(['START_DEPLOY_VERDICT=INDETERMINATE']);
    expect(lines.at(-1)).toBe('START_DEPLOY_VERDICT=INDETERMINATE');
    expect(r.out).not.toContain('not-a-token');
    // Starting the caller again would find nothing to rebuild, so the way out is named here.
    expect(r.out).toContain('gh workflow run deploy.yml -R o/r --ref main');
  });
});

describe('one starter', () => {
  it('no other script or workflow starts deploy.yml', { timeout: 20_000 }, () => {
    const r = spawnSync('git', ['grep', '-lE', 'deploy\\.yml/dispatches|workflow run deploy\\.yml', '--', 'scripts', '.github', 'ops'], { cwd: REPO, encoding: 'utf8' });
    expect(r.stdout.trim().split('\n')).toEqual(['scripts/start-deploy.mjs']);
  });
});
