/**
 * OPS-AUDIT-REMEDIATION-HIGH-W3-CI (SEC-38) — the deploy's SSH steps run on the runner's own
 * OpenSSH (.github/actions/ssh-exec), signal-1's host key pinned, nothing downloaded.
 *
 * What this file pins:
 *   1. BYTE IDENTITY. The two remote scripts are the ones appleboy's ssh-action ran at BASE
 *      099d3d2e (= a33cafb3 for deploy.yml). CI checks out one commit (fetch-depth 1), so BASE is
 *      embedded as sha256 + byte length, computed once with:
 *        git show 099d3d2e:.github/workflows/deploy.yml | <js-yaml load> | steps[].with.script
 *      Changed a remote script ON PURPOSE in a later wave? Recompute and update BASE_SCRIPTS with
 *      that wave's reason. Nothing else in this file needs to move.
 *   2. The same COMMAND reaches the host. drone-ssh v1.8.2 sent strings.TrimSpace(script) to
 *      `$SHELL -c`; ssh-exec sends `bash -c "$(cat)"`, which strips trailing newlines only. They
 *      agree exactly when the script has no leading whitespace and no trailing whitespace other
 *      than newlines, which is asserted per script.
 *   3. The step contract: names, `if:` and order kept, the key only through env, StrictHostKeyChecking
 *      against one pinned ed25519 key whose literal hashes to the fingerprint recorded at R0.3.
 *   4. BEHAVIOUR. The composite's real run body executes against a fake `ssh` that plays sshd's
 *      part locally (`bash -c <remote command>`, our stdin). It is blind to the real OpenSSH by
 *      construction: the options are asserted as text here, and the real sshd drill is in the
 *      wave's evidence file.
 *   5. The shared-primitive registry (ops/ci/shared-ci-primitives.json) matches these bytes.
 *   6. ALL BYTES OR NOTHING (review-1 F2). A connection that drops mid-stdin hands the remote `cat`
 *      an early EOF and exit 0; the host must then run nothing. The fake ssh cuts stdin short and
 *      the script's first line must never run. Both sides count BYTES, so a UTF-8 locale on
 *      either side cannot make a whole script look short, or a short one look whole.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, chmodSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import yaml from 'js-yaml';

const ROOT = process.cwd();
const WORKFLOW = join(ROOT, '.github', 'workflows', 'deploy.yml');
const ACTION = join(ROOT, '.github', 'actions', 'ssh-exec', 'action.yml');
const REGISTRY = join(ROOT, 'ops', 'ci', 'shared-ci-primitives.json');
const ACTION_REF = './.github/actions/ssh-exec';

const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

/**
 * BASE 099d3d2e, the scripts appleboy's ssh-action ran. See header §1.
 * OPS-DEPLOY-DB-SAFE-W1 changed 'Deploy via SSH' on purpose: it waits for a running deploy before the
 * `git reset`, and its lines from the cron interlock's preempt to its catch-up became one call of
 * ops/scripts/deploy-recreate.sh, which leaves Postgres running and outlives the SSH client.
 */
const BASE_SCRIPTS = {
  'Deploy via SSH': { bytes: 10974, sha256: '66beb750e77f9595798bc623ac7126e5a88bbee6abf932c77e9d3bd32e14ed0f' },
  'Post-deploy x402 claim-liveness prober (fail-closed)': {
    bytes: 56,
    sha256: '4825f75798825fff349aa5f875fa520fdca7bfe0ddad7e2829ae6c69c2c0a027',
  },
} as const;
const BASE_DEPLOY_IF =
  "steps.suite_verdict.outputs.verdict == 'PASS' || steps.suite_verdict.outputs.verdict == 'PASS_AFTER_ISOLATION'";
/** R0.3: /etc/ssh/ssh_host_ed25519_key.pub on signal-1 = ssh-keyscan = operator known_hosts. */
const PINNED_FINGERPRINT = 'SHA256:b0wqut9G7VEV9XvZKm+7Yyz0KsO+fmujA106r8USnSA';

type Step = Record<string, unknown> & { name?: string; id?: string; uses?: string; with?: Record<string, unknown> };
const steps: Step[] = (yaml.load(readFileSync(WORKFLOW, 'utf8')) as { jobs: Record<string, { steps: Step[] }> }).jobs
  .deploy.steps;
const byName = (n: string) => {
  const i = steps.findIndex((s) => s.name === n);
  return { i, s: steps[i] };
};
const action = yaml.load(readFileSync(ACTION, 'utf8')) as {
  inputs: Record<string, { required?: boolean; default?: string }>;
  runs: { using: string; steps: Array<{ name?: string; if?: string; shell?: string; env?: Record<string, string>; run: string }> };
};
const runStep = action.runs.steps[0];

describe('the two SSH steps: same scripts, same names, conditions and order', () => {
  for (const [name, base] of Object.entries(BASE_SCRIPTS)) {
    it(`${name}: the remote script is byte-identical to BASE`, () => {
      const { s } = byName(name);
      expect(s, `step "${name}" is missing`).toBeTruthy();
      const script = String(s.with?.script ?? '');
      expect(Buffer.byteLength(script, 'utf8')).toBe(base.bytes);
      expect(sha256(script)).toBe(base.sha256);
    });

    it(`${name}: drone-ssh's TrimSpace and ssh-exec's $(cat) hand the host the same command`, () => {
      const script = String(byName(name).s.with?.script ?? '');
      // No expression in the text, so the runner's ${{ }} pass is the identity on it.
      expect(script).not.toContain('${{');
      expect(script.trim()).toBe(script.replace(/\n+$/, ''));
    });

    it(`${name}: runs the committed local action with the same inputs and a step budget`, () => {
      const { s } = byName(name);
      expect(s.uses).toBe(ACTION_REF);
      expect(Object.keys(s.with ?? {})).toEqual(['host', 'username', 'key', 'script']);
      expect(s.with?.host).toBe('${{ secrets.VPS_HOST }}');
      expect(s.with?.username).toBe('root');
      expect(s.with?.key).toBe('${{ secrets.VPS_SSH_KEY }}');
      // drone-ssh's 10-minute command_timeout + its 30 s connect, rounded up: a composite step
      // cannot carry a timeout, so the calling step does.
      expect(s['timeout-minutes']).toBe(11);
    });
  }

  it('Deploy via SSH keeps its suite-verdict condition; the prober keeps none', () => {
    expect(byName('Deploy via SSH').s.if).toBe(BASE_DEPLOY_IF);
    expect('if' in byName('Post-deploy x402 claim-liveness prober (fail-closed)').s).toBe(false);
  });

  it('order: Deploy via SSH directly after lane_close, the prober directly after it', () => {
    const close = steps.findIndex((s) => s.id === 'lane_close');
    expect(close).toBeGreaterThan(0);
    expect(steps[close + 1]?.name).toBe('Deploy via SSH');
    expect(steps[close + 2]?.name).toBe('Post-deploy x402 claim-liveness prober (fail-closed)');
  });

  it('no step in any workflow runs a third-party SSH action', () => {
    const offenders = steps.filter((s) => typeof s.uses === 'string' && /ssh/i.test(s.uses) && s.uses !== ACTION_REF);
    expect(offenders.map((s) => s.uses)).toEqual([]);
  });
});

describe('the composite action: pinned host key, key through env, nothing fetched', () => {
  const run = runStep.run;

  it('is a composite whose run text never interpolates an input', () => {
    expect(action.runs.using).toBe('composite');
    expect(run).not.toContain('${{');
    expect(runStep.shell).toBe('bash');
    for (const k of ['host', 'username', 'key', 'script']) expect(action.inputs[k]?.required, k).toBe(true);
    expect(action.inputs.port?.default).toBe('22');
    expect(runStep.env?.SSH_EXEC_KEY).toBe('${{ inputs.key }}');
    expect(runStep.env?.SSH_EXEC_SCRIPT).toBe('${{ inputs.script }}');
  });

  it("the pinned host-key literal is the ed25519 key whose fingerprint R0.3 recorded", () => {
    const m = /^ssh-ed25519 ([A-Za-z0-9+/]+={0,2})$/.exec(String(runStep.env?.SSH_EXEC_HOST_KEY ?? ''));
    expect(m, 'SSH_EXEC_HOST_KEY is not one ssh-ed25519 public key').toBeTruthy();
    const fp = 'SHA256:' + createHash('sha256').update(Buffer.from(m![1], 'base64')).digest('base64').replace(/=+$/, '');
    expect(fp).toBe(PINNED_FINGERPRINT);
  });

  it('OpenSSH is told to refuse any other host key, and nothing else in the config can widen that', () => {
    for (const opt of [
      '-F /dev/null',
      '-o BatchMode=yes',
      '-o StrictHostKeyChecking=yes',
      '-o UserKnownHostsFile="$dir/known_hosts"',
      '-o GlobalKnownHostsFile=/dev/null',
      '-o HostKeyAlgorithms=ssh-ed25519',
      '-o IdentitiesOnly=yes',
      '-o IdentityAgent=none',
      '-o ForwardAgent=no',
    ]) {
      expect(run, opt).toContain(opt);
    }
    expect(run).not.toMatch(/StrictHostKeyChecking=(no|accept-new|off)/i);
    expect(run).not.toMatch(/\bbash -s\b/);
    expect(run).not.toMatch(/\b(curl|wget)\b/);
  });

  it('removes the key on every path: an EXIT trap, then an always() step', () => {
    expect(run).toContain(`trap 'rm -rf "$dir"' EXIT`);
    const cleanup = action.runs.steps[1];
    expect(cleanup?.if).toBe('always()');
    expect(cleanup?.run).toBe('rm -rf "$RUNNER_TEMP/ssh-exec"');
  });
});

/* ── behaviour: the real run body against a fake ssh ─────────────────────────────────────── */

const FAKE_SSH = `#!/usr/bin/env bash
# Records what ssh-exec handed ssh, then plays sshd: the remote command runs as bash -c, our stdin.
set -u
out="\${FAKE_SSH_OUT:?}"
printf '%s\\0' "$@" > "$out/argv"
key='' log='' kh='' prev=''
for a in "$@"; do
  case "$prev" in -i) key="$a" ;; -E) log="$a" ;; esac
  case "$a" in UserKnownHostsFile=*) kh="\${a#UserKnownHostsFile=}" ;; esac
  prev="$a"
done
ls -l "$key" | cut -c1-10 > "$out/key-mode"
cp "$key" "$out/key-copy"
cp "$kh" "$out/known_hosts"
if [ "\${FAKE_SSH_HOSTKEY_OK:-}" = 1 ]; then
  printf '%s\\n' 'debug1: Server host key: ssh-ed25519 SHA256:FAKEFP' "debug1: Host '127.0.0.1' is known and matches the ED25519 host key." >> "$log"
fi
if [ -n "\${FAKE_SSH_EXIT:-}" ]; then
  cat > "$out/ssh-stdin"
  printf '%s\\n' 'debug1: noise' 'Host key verification failed.' >> "$log"
  exit "$FAKE_SSH_EXIT"
fi
remote="\${!#}"
if [ -n "\${FAKE_SSH_TRUNCATE:-}" ]; then
  # The connection drops after N bytes of stdin: the remote side reads an early EOF.
  head -c "$FAKE_SSH_TRUNCATE" | bash -c "$remote"
  exit "\${PIPESTATUS[1]}"
fi
tee "$out/ssh-stdin" | bash -c "$remote"
exit "\${PIPESTATUS[1]}"
`;

/** The remote command ssh-exec must send for `script`: run it only if every byte arrived. */
const remoteFor = (script: string) => {
  const n = Buffer.byteLength(script.replace(/\n+$/, ''), 'utf8');
  return (
    `S=$(cat) && n=$(LC_ALL=C; printf %s "\${#S}") && [ "$n" = ${n} ] && exec bash -c "$S" </dev/null; ` +
    `echo "ssh-exec: the script arrived incomplete (\${n:-?} of ${n} bytes); nothing ran" >&2; exit 97`
  );
};

/** A UTF-8 locale this machine has, or '' (the test that needs one then fails, never skips). */
function utf8Locale(): string {
  const r = spawnSync('locale', ['-a'], { encoding: 'utf8' });
  const all = String(r.stdout ?? '').split('\n');
  for (const want of [/^C\.UTF-?8$/i, /^en_US\.UTF-?8$/i]) {
    const hit = all.find((l) => want.test(l.trim()));
    if (hit) return hit.trim();
  }
  return '';
}

let work = '';
let keyText = '';

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'ssh-exec-step-'));
  mkdirSync(join(work, 'bin'));
  writeFileSync(join(work, 'bin', 'ssh'), FAKE_SSH);
  chmodSync(join(work, 'bin', 'ssh'), 0o755);
  writeFileSync(join(work, 'run.sh'), runStep.run);
  const kg = spawnSync('ssh-keygen', ['-t', 'ed25519', '-N', '', '-q', '-C', 'ssh-exec-test', '-f', join(work, 'id')], {
    encoding: 'utf8',
  });
  if (kg.status !== 0) throw new Error(`ssh-keygen failed: ${kg.stderr}`);
  keyText = readFileSync(join(work, 'id'), 'utf8');
}, 30_000);

afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true });
});

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
  out: string;
  runnerTemp: string;
  read: (f: string) => string;
}

let seq = 0;
function runAction(o: {
  script: string;
  host?: string;
  port?: string;
  key?: string;
  hostKeyOk?: boolean;
  sshExit?: number;
  truncate?: number;
  locale?: string;
}): Run {
  seq += 1;
  const out = join(work, `out-${seq}`);
  const runnerTemp = join(work, `rt-${seq}`);
  mkdirSync(out);
  mkdirSync(runnerTemp);
  const env: Record<string, string> = {
    PATH: `${join(work, 'bin')}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    HOME: process.env.HOME ?? work,
    RUNNER_TEMP: runnerTemp,
    SSH_EXEC_HOST: o.host ?? '127.0.0.1',
    SSH_EXEC_PORT: o.port ?? '22',
    SSH_EXEC_USER: 'root',
    SSH_EXEC_KEY: o.key ?? keyText,
    SSH_EXEC_SCRIPT: o.script,
    SSH_EXEC_HOST_KEY: String(runStep.env?.SSH_EXEC_HOST_KEY),
    FAKE_SSH_OUT: out,
    FAKE_SSH_HOSTKEY_OK: o.hostKeyOk ? '1' : '',
    FAKE_SSH_EXIT: o.sshExit === undefined ? '' : String(o.sshExit),
    FAKE_SSH_TRUNCATE: o.truncate === undefined ? '' : String(o.truncate),
    // Both the runner side and the fake host inherit it, so a character count on either side shows.
    ...(o.locale ? { LANG: o.locale, LC_ALL: o.locale } : {}),
  };
  // How the runner invokes `shell: bash`.
  const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', join(work, 'run.sh')], {
    env,
    encoding: 'utf8',
    timeout: 20_000,
  });
  return {
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    out,
    runnerTemp,
    read: (f) => readFileSync(join(out, f), 'utf8'),
  };
}

/** A remote script that reports how it was run. */
const probe = (out: string, code = 0) =>
  [
    'set -e',
    `printf '%s' "$BASH_EXECUTION_STRING" > '${out}/exec-string'`,
    `cat > '${out}/remote-stdin'`,
    `ps -o args= -p $$ > '${out}/ps' 2>/dev/null || true`,
    'echo remote-ran',
    `exit ${code}`,
    '',
  ].join('\n');

describe('ssh-exec, executed: the fake ssh plays sshd locally', () => {
  it('the script runs as one `bash -c <script>` with empty stdin, exactly the text drone-ssh sent', { timeout: 30_000 }, () => {
    const out = join(work, `out-${seq + 1}`);
    const script = probe(out);
    const r = runAction({ script, hostKeyOk: true });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain('remote-ran');
    expect(r.read('exec-string')).toBe(script.trim());
    expect(r.read('remote-stdin')).toBe('');
    expect(r.read('ps').trimStart()).toMatch(/^bash -c /);
    expect(r.read('ssh-stdin')).toBe(script);
  });

  it('ssh gets the pinned known_hosts, a 0600 key, and the hardening options', { timeout: 30_000 }, () => {
    const out = join(work, `out-${seq + 1}`);
    const r = runAction({ script: probe(out), hostKeyOk: true });
    expect(r.status, r.stderr).toBe(0);
    expect(r.read('known_hosts')).toBe(`127.0.0.1 ${String(runStep.env?.SSH_EXEC_HOST_KEY)}\n`);
    expect(r.read('key-mode').trim()).toBe('-rw-------');
    expect(r.read('key-copy').trim()).toBe(keyText.trim());
    const argv = r.read('argv').split('\0').slice(0, -1);
    const pairs = new Set(argv.map((a, i) => `${argv[i - 1]} ${a}`));
    for (const p of [
      '-o BatchMode=yes',
      '-o StrictHostKeyChecking=yes',
      '-o HostKeyAlgorithms=ssh-ed25519',
      '-o IdentitiesOnly=yes',
      '-o GlobalKnownHostsFile=/dev/null',
      '-F /dev/null',
      '-p 22',
      '-l root',
      '-- 127.0.0.1',
    ]) {
      expect(pairs.has(p), p).toBe(true);
    }
    expect(argv[argv.length - 1]).toBe(remoteFor(probe(out)));
  });

  it('a script cut short in transit never runs: the host refuses it and the step fails', { timeout: 30_000 }, () => {
    const out = join(work, `out-${seq + 1}`);
    // The first line leaves a mark, so a truncated script that ran at all would show.
    const script = [`: > '${out}/ran'`, ...Array.from({ length: 40 }, (_, i) => `echo line-${i}`), `: > '${out}/ran-to-end'`, ''].join('\n');
    const r = runAction({ script, truncate: Math.floor(Buffer.byteLength(script) / 2) });
    expect(existsSync(join(out, 'ran')), "the truncated script was exec'd").toBe(false);
    expect(existsSync(join(out, 'ran-to-end'))).toBe(false);
    expect(r.status).toBe(97);
    expect(r.stderr).toMatch(/ssh-exec: the script arrived incomplete \(\d+ of \d+ bytes\); nothing ran/);
  });

  it('a script cut only in its trailing newlines is whole, and runs', { timeout: 30_000 }, () => {
    const out = join(work, `out-${seq + 1}`);
    const script = `: > '${out}/ran'\n\n\n`;
    const r = runAction({ script, truncate: Buffer.byteLength(script) - 2 });
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(out, 'ran'))).toBe(true);
  });

  it('counts BYTES on both sides: a multibyte script under a UTF-8 locale still runs whole', { timeout: 30_000 }, () => {
    const loc = utf8Locale();
    expect(loc, 'no UTF-8 locale on this machine, so this test would prove nothing').not.toBe('');
    // Vacuity guard: in this locale bash really does count characters, not bytes.
    const len = spawnSync('bash', ['-c', 'S="é✓"; printf %s "${#S}"'], {
      env: { ...process.env, LANG: loc, LC_ALL: loc },
      encoding: 'utf8',
    });
    expect(len.stdout).toBe('2');
    const out = join(work, `out-${seq + 1}`);
    const script = `printf '%s' 'é✓ ünïcödé' > '${out}/text'\n`;
    const r = runAction({ script, locale: loc });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(out, 'text'), 'utf8')).toBe('é✓ ünïcödé');
    const argv = readFileSync(join(out, 'argv'), 'utf8').split('\0').slice(0, -1);
    expect(argv[argv.length - 1]).toBe(remoteFor(script));
  });

  it('prints the host-key acceptance line only when ssh logged the pinned key as matched', { timeout: 30_000 }, () => {
    const yes = runAction({ script: 'true\n', hostKeyOk: true });
    expect(yes.stdout).toContain('ssh-exec: host key accepted: ssh-ed25519 SHA256:FAKEFP matches the pinned key');
    const no = runAction({ script: 'true\n', hostKeyOk: false });
    expect(no.status).toBe(0);
    expect(no.stdout).not.toContain('host key accepted');
  });

  it("the remote script's exit status is the step's", { timeout: 30_000 }, () => {
    const r = runAction({ script: 'echo before\nexit 5\n' });
    expect(r.status).toBe(5);
    expect(r.stderr).toContain('::error::ssh-exec: exit 5');
  });

  it('an ssh failure (255) fails the step and shows why, without the debug noise', { timeout: 30_000 }, () => {
    const r = runAction({ script: 'echo never\n', sshExit: 255 });
    expect(r.status).toBe(255);
    expect(r.stderr).toContain('Host key verification failed.');
    expect(r.stderr).not.toContain('debug1: noise');
  });

  it('host:port is split as drone-ssh did, and known_hosts names [host]:port', { timeout: 30_000 }, () => {
    const out = join(work, `out-${seq + 1}`);
    const r = runAction({ script: probe(out), host: ' 127.0.0.1:2222\n' });
    expect(r.status, r.stderr).toBe(0);
    expect(r.read('known_hosts')).toBe(`[127.0.0.1]:2222 ${String(runStep.env?.SSH_EXEC_HOST_KEY)}\n`);
    expect(r.read('argv').split('\0')).toContain('2222');
  });

  it('refuses before ssh runs: a key OpenSSH cannot load, or a host with two colons', { timeout: 30_000 }, () => {
    const bad = runAction({ script: 'true\n', key: 'not a key' });
    expect(bad.status).toBe(2);
    expect(existsSync(join(bad.out, 'argv'))).toBe(false);
    const v6 = runAction({ script: 'true\n', host: 'fe80::1' });
    expect(v6.status).toBe(2);
    expect(existsSync(join(v6.out, 'argv'))).toBe(false);
  });

  it('leaves no key or known_hosts behind, on success and on failure', { timeout: 30_000 }, () => {
    const ok = runAction({ script: 'true\n' });
    const failed = runAction({ script: 'exit 3\n' });
    expect(ok.status).toBe(0);
    expect(failed.status).toBe(3);
    for (const r of [ok, failed]) expect(existsSync(join(r.runnerTemp, 'ssh-exec'))).toBe(false);
  });
});

describe('the shared-primitive registry matches the bytes in this repo', () => {
  const reg = JSON.parse(readFileSync(REGISTRY, 'utf8')) as {
    primitives: Array<{ id: string; path: string; sha256: string; installations: Array<{ repo: string; path: string }> }>;
  };

  it('names both shared files, each with this repo and algovault-editorial as installations', () => {
    expect(reg.primitives.map((p) => p.path).sort()).toEqual(['.github/actions/ssh-exec/action.yml', 'scripts/check-action-pins.mjs']);
    for (const p of reg.primitives) {
      expect(p.installations.map((i) => i.repo).sort(), p.id).toEqual([
        'AlgoVaultLabs/algovault-editorial',
        'AlgoVaultLabs/crypto-quant-signal-mcp',
      ]);
      for (const i of p.installations) expect(i.path, `${p.id} ${i.repo}`).toBe(p.path);
    }
  });

  it("each shared file here hashes to the registry's sha256", () => {
    for (const p of reg.primitives) {
      expect(sha256(readFileSync(join(ROOT, p.path))), p.path).toBe(p.sha256);
    }
  });
});
