/**
 * OPS-SERVICE-RESTART-W1 — a declared container that is not running is started again, once, and
 * the operator gets one page.
 *
 * The script's own `--self-test` drives every decision against a fake docker, a fake clock and a
 * fake recorder. THIS file covers what that cannot see:
 *   · the source text: the only state-changing docker verbs are `start` and `rename`;
 *   · the real neighbours: the committed boot contract, the deploy signatures printed by
 *     kernel-auto-reboot.sh, canary_result_log.py and send_telegram.sh (inert);
 *   · the CLI contract: exit 0 and the verdict token as the last line.
 *
 * SPAWN BUDGET DECLARED on every block — each shells out to bash.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(__dirname, '../..');
const MON = path.join(REPO, 'ops/monitoring');
const SCRIPT = path.join(MON, 'service-restart.sh');
const CONTRACT = path.join(MON, 'boot-contract.json');
const DECLARED: string[] = JSON.parse(readFileSync(CONTRACT, 'utf8')).hosts['signal-1'].containers;
const PG = 'crypto-quant-signal-mcp-postgres-1';

/** Async: a long `spawnSync` blocks the worker's event loop and vitest's own RPC times out. */
function selfTest(): Promise<{ stdout: string; status: number | null }> {
  return new Promise((resolve) => {
    const c = spawn('bash', [SCRIPT, '--self-test'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    c.stdout.setEncoding('utf8').on('data', (d: string) => { stdout += d; });
    c.stderr.resume();
    c.on('close', (status) => resolve({ stdout, status }));
  });
}

/** One container per file, `<name>` → state. `start` makes it run; every call is recorded. */
const FAKE_DOCKER = `#!/usr/bin/env bash
W="$(dirname "$0")"; verb="$1"; target="\${@: -1}"
case "$verb" in
  ps) for f in "$W"/c/*; do n="\${f##*/}"; svc="\${n%-1}"
        echo "id-$n|$n|$(<"$f")|proj|$svc||2026-12-01 00:00:00 +0000 UTC|False|status"; done ;;
  inspect) n="\${target#id-}"; s="$(<"$W/c/$n")"
        echo "$s|0001-01-01T00:00:00Z|0001-01-01T00:00:00Z|2026-12-14T20:01:05.1Z|0|0|none|/opt/x" ;;
  start) echo "start $target" >> "$W/calls"; echo running > "$W/c/\${target#id-}" ;;
  *) echo "$verb $target" >> "$W/calls" ;;
esac
`;

interface World { states?: Record<string, string>; ps?: string[]; env?: Record<string, string> }

function run({ states = {}, ps = ['/sbin/init', 'node dist/index.js'], env = {} }: World = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'service-restart-'));
  const mk = (name: string, body: string) => {
    const p = path.join(dir, name);
    writeFileSync(p, body, { mode: 0o755 });
    return p;
  };
  mkdirSync(path.join(dir, 'c'));
  for (const n of DECLARED) writeFileSync(path.join(dir, 'c', n), `${states[n] ?? 'running'}\n`);
  writeFileSync(path.join(dir, 'ps.txt'), `${ps.join('\n')}\n`);
  const results = path.join(dir, 'results.jsonl');
  const wrapperLog = path.join(dir, 'wrapper.log');
  const alertState = path.join(dir, 'alert-state');
  mkdirSync(alertState);
  const r = spawnSync('bash', [SCRIPT], {
    encoding: 'utf8',
    env: {
      ...process.env,
      MONITORING_HOST_LABELS: 'signal-1',
      SERVICE_RESTART_CONTRACT: CONTRACT,
      SERVICE_RESTART_SIGNATURES: path.join(MON, 'kernel-auto-reboot.sh'),
      SERVICE_RESTART_WRAPPER: path.join(MON, 'send_telegram.sh'),
      SERVICE_RESTART_RESULT_LOG_DIR: MON,
      SERVICE_RESTART_DOCKER: mk('docker', FAKE_DOCKER),
      SERVICE_RESTART_PS: mk('ps', `#!/bin/sh\ncat "${path.join(dir, 'ps.txt')}"\n`),
      SERVICE_RESTART_SLEEP: mk('sleep', '#!/bin/sh\nexit 0\n'),
      SERVICE_RESTART_UPTIME_FILE: mk('uptime', '1000000.00 1.00\n'),
      SERVICE_RESTART_HOLD_FILE: path.join(dir, 'hold'),
      SERVICE_RESTART_STATE: path.join(dir, 'state.json'),
      SERVICE_RESTART_LOG: path.join(dir, 'log'),
      SERVICE_RESTART_ALERT_STATE_DIR: alertState,
      CANARY_RESULT_LOG_PATH: results,
      ALERT_WRAPPER_LOG: wrapperLog,
      ALERT_WRAPPER_STATE_DIR: alertState,
      ALGOVAULT_TG_TEST_INERT: '1',
      ...env,
    },
  });
  const lines = r.stdout.trim().split('\n');
  const read = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
  return {
    status: r.status,
    stdout: r.stdout,
    last: lines[lines.length - 1],
    containers: lines.filter((l) => l.startsWith('SERVICE_CONTAINER=')),
    calls: read(path.join(dir, 'calls')).trim().split('\n').filter(Boolean),
    wrapperLog: read(wrapperLog),
    results: read(results).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)),
  };
}

describe('the self-test', () => {
  it('passes, and says so with its own token', { timeout: 900_000 }, async () => {
    const r = await selfTest();
    expect(r.stdout.split('\n').filter((l) => /\bFAIL\b/.test(l))).toEqual([]);
    expect(r.stdout).toMatch(/^SELF_TEST_VERDICT=PASS$/m);
    expect(r.status).toBe(0);
  });
});

describe('the docker verbs, read from the source', () => {
  const code = readFileSync(SCRIPT, 'utf8')
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');
  // The live half only: the self-test's fake docker names verbs of its own.
  const live = code.slice(0, code.indexOf('cmd_self_test()'));

  it('start and rename are the only state-changing verbs, with one call site each', () => {
    expect(live.length).toBeGreaterThan(2_000);
    const verbs = [...live.matchAll(/\bdk\s+(?!\()([^\s)"]+)/g)].map((m) => m[1]);
    expect(verbs.length).toBeGreaterThanOrEqual(4);
    expect([...new Set(verbs)].sort()).toEqual(['inspect', 'ps', 'rename', 'start']);
    expect(verbs.filter((v) => v === 'start')).toHaveLength(1);
    expect(verbs.filter((v) => v === 'rename')).toHaveLength(1);
  });

  it('docker is reached through that one door, which refuses every other verb', () => {
    const uses = live.split('\n').filter((l) => l.includes('$DOCKER_BIN') || l.includes('${DOCKER_BIN'));
    const door = live.slice(live.indexOf('dk() {'), live.indexOf('\n}', live.indexOf('dk() {')));
    expect(door).toContain('ps|inspect|start|rename)');
    for (const u of uses) expect(door).toContain(u);
    expect(live).not.toMatch(/\beval\b|\b(?:ba)?sh -c\b/);
    // No bare `docker <verb>` command. Page text, trailing comments and the embedded python aside.
    const bare = (src: string) => src
      .replace(/<<'PY'[\s\S]*?\nPY\n/g, '\n')
      .replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""')
      .split('\n')
      .map((l) => l.replace(/\s#\s.*$/, ''))
      .filter((l) => /(?:^|[\s;&|(])docker\s/.test(l));
    expect(bare(live)).toEqual([]);
    expect(bare(`${live}\n  docker stop x\n`)).toEqual(['  docker stop x']);
    expect(bare(`${live}\n  [ -z "$x" ] || docker rm "$x"\n`)).toHaveLength(1);
  });
});

describe('against the real contract, signature source, recorder and wrapper', () => {
  it('six running containers: OK, six lines, exit 0, one record for the day', { timeout: 60_000 }, () => {
    const r = run();
    expect(r.last).toBe('SERVICE_RESTART_VERDICT=OK');
    expect(r.status).toBe(0);
    expect(DECLARED).toHaveLength(6);
    expect(r.containers).toHaveLength(6);
    for (const n of DECLARED) expect(r.stdout).toContain(`SERVICE_CONTAINER=${n} state=running`);
    expect(r.calls).toEqual([]);
    expect(r.results).toHaveLength(1);
    expect(r.results[0]).toMatchObject({ host: 'signal-1', canary: 'service-restart', verdict: 'OK', exit_code: 0 });
  });

  it('a never-started Postgres is started and reported through the real wrapper', { timeout: 60_000 }, () => {
    const r = run({ states: { [PG]: 'created' } });
    expect(r.last).toBe('SERVICE_RESTART_VERDICT=RESTARTED');
    expect(r.status).toBe(0);
    expect(r.calls).toEqual([`start id-${PG}`]);
    expect(r.wrapperLog).toMatch(/\[SERVICE_STOPPED\] SUPPRESSED_TEST_CONTEXT/);
    expect(r.results.at(-1)).toMatchObject({ canary: 'service-restart', verdict: 'RESTARTED' });
    expect(r.results.at(-1).metrics.containers).toBe(PG);
  });

  it('every shared deploy signature keeps it out', { timeout: 60_000 }, () => {
    const s = spawnSync('bash', [path.join(MON, 'kernel-auto-reboot.sh'), '--print-deploy-signatures', 'signal-1'], { encoding: 'utf8' });
    const signatures = s.stdout.trim().split('\n');
    expect(signatures.length).toBeGreaterThanOrEqual(3);
    for (const sig of signatures) {
      // The bracketed ERE, turned back into the text it matches.
      const argv = `bash -c x; ${sig.replace(/\[(.)\]/g, '$1')} y`;
      const r = run({ states: { [PG]: 'created' }, ps: ['/sbin/init', argv] });
      expect(r.last, argv).toBe('SERVICE_RESTART_VERDICT=DEFERRED');
      expect(r.calls, argv).toEqual([]);
    }
  });

  it('an unknown host, or a contract that does not name it, starts nothing', { timeout: 60_000 }, () => {
    for (const label of ['mars-1', '']) {
      const r = run({
        states: { [PG]: 'created' },
        env: { MONITORING_HOST_LABELS: label, SERVICE_RESTART_IDENTITY_FILE: '/nonexistent/label' },
      });
      expect(r.last, label).toBe('SERVICE_RESTART_VERDICT=INDETERMINATE');
      expect(r.status, label).toBe(0);
      expect(r.calls, label).toEqual([]);
    }
  });
});
