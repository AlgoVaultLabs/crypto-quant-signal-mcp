/**
 * OPS-DEPLOY-DB-SAFE-W1 — ops/scripts/deploy-recreate.sh, the container step of a deploy, and the two
 * callers that run it (deploy.yml, scripts/deploy-direct.sh).
 *
 * The committed script runs unmodified in a throwaway checkout. Its PATH holds nothing but fakes of
 * docker, systemd-run, systemctl, journalctl, pgrep, timeout and sleep, plus the few real tools it
 * needs. The fake docker keeps one table of containers and does to it what the real one was MEASURED to
 * do on aoe-1 (vault audits/OPS-DEPLOY-DB-SAFE-W1-evidence.md):
 *   - a recreate with a half-made `<12 hex>_<name>` beside the running container fails on the name and
 *     leaves the service stopped;
 *   - `up --no-recreate` of a service that has two containers removes one of them;
 *   - without --no-deps, compose also recreates a dependency whose config hash has moved.
 * What a fake cannot show (a unit that outlives its client, KillMode=process) is the drill in that file.
 *
 * SPAWN BUDGET DECLARED on every block: each runs bash.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import { afterAll, afterEach, describe, expect, it } from 'vitest';

const REPO = path.resolve(__dirname, '../..');
const read = (rel: string) => readFileSync(path.join(REPO, rel), 'utf8');
const SCRIPT = 'ops/scripts/deploy-recreate.sh';
const SECRET = 'pw-that-must-never-be-printed';

const tmpRoot = mkdtempSync(path.join(tmpdir(), 'deploy-recreate-'));
afterAll(() => rmSync(tmpRoot, { recursive: true, force: true }));
// Every test blocks on spawnSync. One macrotask turn per test lets the worker read vitest's RPC replies;
// without one for 60 s the run ends "Timeout calling onTaskUpdate" (measured in worktree-reclaim.test.ts).
afterEach(() => new Promise<void>((done) => { setImmediate(done); }));

// ── the fakes ───────────────────────────────────────────────────────────────

const FAKES: Record<string, string> = {
  docker: `
T="$W/containers"
echo "\${LIMIT:+[$LIMIT] }docker $*" >> "$W/calls"
many() { [ "$(grep -c "|$1|False|" "$T")" -gt 1 ]; }
case "$1 $2" in
  'compose config')
    [ ! -e "$W/config-broken" ] || exit 1
    if [ "$3" = --hash ]; then cat "$W/hashes"; else cat "$W/config.json"; fi ;;
  'compose up')
    shift 2; force= nodeps= build= named=' '
    for a in "$@"; do
      case "$a" in --force-recreate) force=1 ;; --no-deps) nodeps=1 ;; --build) build=1 ;; -*) ;; *) named="$named$a " ;; esac
    done
    if [ -n "$build" ] && [ -e "$W/build-fails" ]; then echo 'target app: failed to solve'; exit 17; fi
    [ ! -e "$W/db-broken" ] || [ "$named" != ' db ' ] || exit 1
    rc=0; : > "$T.new"
    while IFS='|' read -r id name state svc oneoff hash status; do
      hit=; case "$named" in *" $svc "*) hit=1 ;; esac
      [ -n "$nodeps" ] || grep -qxF "$svc $hash" "$W/hashes" || hit=1
      half=; case "$name" in ????????????_*) half=1 ;; esac
      if [ -z "$hit" ]; then :
      elif [ -z "$force" ]; then
        if many "$svc" && [ "$name" != "p-$svc-1" ]; then continue; fi
        state=running
      elif many "$svc"; then rc=1; [ -n "$half" ] || state=exited
      else id="new-$svc"; state=running; [ ! -e "$W/dies-$svc" ] || state=exited
      fi
      echo "$id|$name|$state|$svc|$oneoff|$hash|$status" >> "$T.new"
    done < "$T"
    mv "$T.new" "$T"
    [ "$rc" = 0 ] || echo 'Conflict. The container name is already in use'
    exit "$rc" ;;
  'ps -a') [ ! -e "$W/docker-down" ] || exit 1; cat "$T" ;;
  'rm '*) grep -v "^$2|" "$T" > "$T.new"; mv "$T.new" "$T" ;;
  'start '*) awk -F'|' -v OFS='|' -v id="$2" '$1 == id {$3 = "running"} 1' "$T" > "$T.new"; mv "$T.new" "$T" ;;
  *) echo "the fake docker does not know: $*" >&2; exit 64 ;;
esac`,
  // A unit starts with a clean environment and its output goes to the journal.
  'systemd-run': `
echo "systemd-run $*" >> "$W/calls"
dir=/; set_env=()
while [ $# -gt 0 ]; do
  case "$1" in --working-directory=*) dir="\${1#*=}" ;; --setenv=*) set_env+=("\${1#*=}") ;; -*) ;; *) break ;; esac
  shift
done
[ ! -e "$W/unit-dies" ] || exit 1
cd "$dir" || exit 1
env -i PATH="$PATH" W="$W" "\${set_env[@]}" "$@" >> "$W/journal" 2>&1`,
  systemctl: `cat "$W/units" 2>/dev/null; [ ! -e "$W/systemctl-fails" ]`,
  // One command line per row. Like the real one it exits 1 when none matches, and above that on an error.
  pgrep: `
echo "pgrep $*" >> "$W/calls"
[ ! -e "$W/pgrep-fails" ] || exit 3
[ -e "$W/procs" ] || exit 1
grep -E -- "$2" "$W/procs"`,
  journalctl: `
[ "$1" != --sync ] || exit 0
[ -e "$W/journal" ] || exit 0
case "$*" in *_SYSTEMD_UNIT=*) cat "$W/journal" ;; *) cat "$W/journal"; echo 'x.service: Deactivated successfully.' ;; esac`,
  timeout: `[ "$1" != -k ] || shift 2; LIMIT="$1"; export LIMIT; shift; exec "$@"`,
  sleep: `[ ! -e "$W/ends" ] || { : > "$W/units"; : > "$W/procs"; }; exec "$REAL_SLEEP" 0.02`,
};
const TOOLS = ['bash', 'sh', 'env', 'python3', 'awk', 'grep', 'sed', 'cat', 'mv', 'tail', 'wc', 'tr', 'date', 'dirname', 'basename', 'git'];
const where = (tool: string) => spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
const exe = (file: string, body: string) => writeFileSync(file, body, { mode: 0o755 });

const bin = path.join(tmpRoot, 'bin');
mkdirSync(bin);
for (const tool of TOOLS) exe(path.join(bin, tool), `#!/bin/sh\nexec "${where(tool)}" "$@"\n`);
for (const [name, body] of Object.entries(FAKES)) {
  exe(path.join(bin, name), `#!/bin/bash\nREAL_SLEEP="${where('sleep')}"${body.startsWith('\n') ? '' : '\n'}${body}\n`);
}

// ── one deploy in a throwaway checkout ──────────────────────────────────────

interface Row { id: string; name: string; state: string; svc: string; oneoff?: string; hash?: string }
const ROWS: Row[] = [
  { id: 'old-app', name: 'p-app-1', state: 'running', svc: 'app' },
  { id: 'old-dep', name: 'p-dep-1', state: 'running', svc: 'dep' },
  { id: 'old-db', name: 'p-db-1', state: 'running', svc: 'db' },
];
const CONFIG = {
  name: 'p',
  services: {
    app: { build: { context: '/x' }, depends_on: { db: {}, dep: {} }, environment: { KEY: SECRET } },
    dep: { build: { context: '/x', dockerfile: 'D' } },
    db: { image: 'postgres', volumes: [{ type: 'volume', source: 'pgdata' }], environment: { POSTGRES_PASSWORD: SECRET } },
  } as Record<string, object>,
};
const HASHES = { app: 'h-app', dep: 'h-dep', db: 'h-db' };

let n = 0;
/** Runs the script once. `flags` are the fakes' switches; `edit` changes the copy, for the proofs that a test can fail. */
function deploy(o: { rows?: Row[]; config?: object; hashes?: Record<string, string>; flags?: string[]; units?: string; procs?: string; args?: string[]; without?: string; env?: Record<string, string>; edit?: [string, string] } = {}) {
  const root = path.join(tmpRoot, `run-${n++}`);
  const W = path.join(root, 'world');
  mkdirSync(path.join(root, 'ops/scripts'), { recursive: true });
  mkdirSync(W);
  let script = read(SCRIPT);
  if (o.edit) {
    expect(script.split(o.edit[0]).length, `"${o.edit[0]}" is in the script once`).toBe(2);
    script = script.replace(o.edit[0], o.edit[1]);
  }
  exe(path.join(root, SCRIPT), script);
  exe(path.join(root, 'ops/scripts/deploy-cron-interlock.sh'), `echo "interlock $1" >> "$W/calls"; echo INTERLOCK_VERDICT=PROCEED; env > "$W/env-$1"; pwd > "$W/pwd"\n`);
  writeFileSync(path.join(W, 'calls'), '');
  writeFileSync(path.join(W, 'config.json'), JSON.stringify(o.config ?? CONFIG));
  writeFileSync(path.join(W, 'hashes'), Object.entries(o.hashes ?? HASHES).map(([s, h]) => `${s} ${h}\n`).join(''));
  writeFileSync(path.join(W, 'containers'), (o.rows ?? ROWS).map((r) => `${r.id}|${r.name}|${r.state}|${r.svc}|${r.oneoff ?? 'False'}|${r.hash ?? `h-${r.svc}`}|Up 2 days\n`).join(''));
  if (o.units) writeFileSync(path.join(W, 'units'), o.units);
  if (o.procs) writeFileSync(path.join(W, 'procs'), o.procs);
  for (const f of o.flags ?? []) writeFileSync(path.join(W, f), '');
  let PATH = bin;
  if (o.without) {
    PATH = path.join(root, 'bin');
    cpSync(bin, PATH, { recursive: true });
    rmSync(path.join(PATH, o.without));
  }
  const r = spawnSync(path.join(bin, 'bash'), [path.join(root, SCRIPT), ...(o.args ?? ['--force-recreate'])], {
    encoding: 'utf8',
    timeout: 45_000,
    env: { PATH, W, GIT_SHA: 'abcdef0123456789', BUILT_AT: '2026-12-17T00:00:00Z', GIT_REF: 'origin/main', ...o.env },
  });
  const file = (f: string) => (existsSync(path.join(W, f)) ? readFileSync(path.join(W, f), 'utf8') : '');
  const calls = file('calls').split('\n').filter(Boolean);
  const out = r.stdout.trimEnd().split('\n');
  return {
    rc: r.status,
    out: r.stdout + r.stderr,
    last: out[out.length - 1],
    verdicts: out.filter((l) => l.startsWith('DEPLOY_RECREATE_VERDICT=')).length,
    warnings: out.filter((l) => l.startsWith('::warning::')),
    unitArgs: calls.find((c) => c.startsWith('systemd-run ')) ?? '',
    /** Everything that changes something, in order. */
    did: calls.filter((c) => /^interlock |docker (compose up|rm|start|stop|restart|kill) /.test(c)),
    calls,
    file,
    root,
    row: (svc: string) => file('containers').split('\n').filter((l) => l.split('|')[3] === svc).map((l) => l.split('|').slice(0, 3).join(' ')),
  };
}
const COMPOSE = 'docker compose up -d --build --force-recreate --no-deps app dep';
const RECREATE = `[900] ${COMPOSE}`;

describe('the unit does Method 2, in its order', () => {
  it('recreates what this repo builds, between preempt and catch-up, and leaves the database alone', { timeout: 60_000 }, () => {
    const r = deploy();
    expect(r.did).toEqual(['interlock preempt', RECREATE, 'interlock catchup']);
    expect(r.row('db')).toEqual(['old-db p-db-1 running']);
    expect(r.row('app')).toEqual(['new-app p-app-1 running']);
    expect([r.last, r.rc, r.verdicts]).toEqual(['DEPLOY_RECREATE_VERDICT=OK', 0, 1]);
    expect(r.out).toContain('STATEFUL_CONFIG=db same');
    expect(r.warnings).toEqual([]);
    expect(r.out + r.file('journal')).not.toContain(SECRET);
    // Without the two flags compose prints every value of .env, and the planner needs names only.
    expect(r.calls.filter((c) => c.includes('compose config'))).toEqual([
      '[900] docker compose config --format json --no-interpolate --no-env-resolution',
      '[900] docker compose config --hash db',
    ]);
    // The fake's columns are the ones the script asks the real docker for.
    expect(r.calls.find((c) => c.includes('docker ps'))).toBe(
      '[60] docker ps -a --filter label=com.docker.compose.project=p --format {{.ID}}|{{.Names}}|{{.State}}|{{.Label "com.docker.compose.service"}}|{{.Label "com.docker.compose.oneoff"}}|{{.Label "com.docker.compose.config-hash"}}|{{.Status}}',
    );
  });

  it('starts a stopped database before the recreate, in the same container', { timeout: 60_000 }, () => {
    const r = deploy({ rows: ROWS.map((x) => (x.svc === 'db' ? { ...x, state: 'exited' } : x)) });
    expect(r.did).toEqual(['interlock preempt', '[900] docker compose up -d --no-recreate --no-deps db', RECREATE, 'interlock catchup']);
    expect(r.row('db')).toEqual(['old-db p-db-1 running']);
    expect(r.last).toBe('DEPLOY_RECREATE_VERDICT=OK');
  });

  it('removes a half-made leftover of a built service first, and only that', { timeout: 60_000 }, () => {
    const r = deploy({
      rows: [
        ...ROWS,
        { id: 'half-app', name: '0123456789ab_p-app-1', state: 'created', svc: 'app' },
        { id: 'half-db', name: '0123456789ab_p-db-1', state: 'created', svc: 'db' },
        { id: 'one-off', name: 'p-app-run-1', state: 'created', svc: 'app', oneoff: 'True' },
      ],
    });
    expect(r.did).toEqual(['interlock preempt', '[60] docker rm half-app', RECREATE, 'interlock catchup']);
    expect(r.row('db')).toEqual(['old-db p-db-1 running', 'half-db 0123456789ab_p-db-1 created']);
    expect(r.last).toBe('DEPLOY_RECREATE_VERDICT=OK');
  });

  // --no-interpolate makes compose list them too (measured: OPS-DEPLOY-DB-SAFE-W1 review 2, finding 1).
  it('leaves a service with `profiles:` alone, built here or not', { timeout: 60_000 }, () => {
    const onDemand = {
      job: { build: { context: '/x' }, profiles: ['debug'], volumes: [{ type: 'volume', source: 'x' }] },
      tool: { image: 'tool', profiles: ['debug'] },
    };
    const r = deploy({ config: { name: 'p', services: { ...CONFIG.services, ...onDemand } } });
    expect(r.did).toEqual(['interlock preempt', RECREATE, 'interlock catchup']);
    expect(r.calls.filter((c) => !c.startsWith('systemd-run ') && /\b(job|tool)\b/.test(c))).toEqual([]);
    expect(r.last).toBe('DEPLOY_RECREATE_VERDICT=OK');
  });

  it('a database that will not start ends the deploy before the recreate', { timeout: 60_000 }, () => {
    const r = deploy({ rows: ROWS.map((x) => (x.svc === 'db' ? { ...x, state: 'exited' } : x)), flags: ['db-broken'] });
    expect(r.did).toEqual(['interlock preempt', '[900] docker compose up -d --no-recreate --no-deps db', 'interlock catchup']);
    expect(r.row('app')).toEqual(['old-app p-app-1 running']);
    expect([r.last, r.rc]).toEqual(['DEPLOY_RECREATE_VERDICT=FAILED', 1]);
  });
});

describe('an extra container of the database is named once and never removed', () => {
  const extra: Row = { id: 'cut-db', name: 'p-db-1.cut-0a1b2c', state: 'exited', svc: 'db', hash: 'older' };

  it('beside the running one', { timeout: 60_000 }, () => {
    const r = deploy({ rows: [...ROWS, extra] });
    expect(r.did).toEqual(['interlock preempt', RECREATE, 'interlock catchup']);
    expect(r.row('db')).toEqual(['old-db p-db-1 running', 'cut-db p-db-1.cut-0a1b2c exited']);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain('p-db-1.cut-0a1b2c');
    expect(r.last).toBe('DEPLOY_RECREATE_VERDICT=OK');
  });

  it('beside a stopped one: docker starts the declared one, compose would remove one of the two', { timeout: 60_000 }, () => {
    const r = deploy({ rows: [...ROWS.map((x) => (x.svc === 'db' ? { ...x, state: 'exited' } : x)), extra] });
    expect(r.did).toEqual(['interlock preempt', '[60] docker start old-db', RECREATE, 'interlock catchup']);
    expect(r.row('db')).toEqual(['old-db p-db-1 running', 'cut-db p-db-1.cut-0a1b2c exited']);
    expect(r.warnings).toHaveLength(1);
    expect(r.last).toBe('DEPLOY_RECREATE_VERDICT=OK');
  });
});

describe('REFUSED: nothing was touched', () => {
  const services = CONFIG.services;
  it.each<[string, Parameters<typeof deploy>[0], string]>([
    ['the compose file builds nothing', { config: { name: 'p', services: { db: services.db } } }, 'builds no service'],
    ['a built service mounts a volume', { config: { name: 'p', services: { ...services, app: { ...services.app, volumes: [{ type: 'volume', source: 'x' }] } } } }, 'mounts a volume: app'],
    ['the compose file cannot be read', { flags: ['config-broken'] }, 'cannot read the compose file'],
    ['docker does not answer', { flags: ['docker-down'] }, 'docker does not answer'],
    ['there is no systemd-run', { without: 'systemd-run' }, 'systemd-run'],
    ['a unit is already running', { units: 'algovault-cqsm-deploy-11112222-1.service loaded active running x\n' }, 'algovault-cqsm-deploy-11112222-1.service'],
    ['systemd cannot say whether one is', { flags: ['systemctl-fails'] }, 'cannot list its units'],
    ['a compose outlived its unit', { procs: `${COMPOSE}\n` }, COMPOSE],
    ['pgrep cannot say whether one did', { flags: ['pgrep-fails'] }, 'cannot list the processes'],
    ['the arguments are wrong', { args: [] }, 'usage'],
  ])('%s', { timeout: 60_000 }, (_why, o, says) => {
    const r = deploy(o);
    expect(r.did).toEqual([]);
    expect([r.last, r.rc, r.verdicts]).toEqual(['DEPLOY_RECREATE_VERDICT=REFUSED', 2, 1]);
    expect(r.out).toContain(says);
  });
});

describe('FAILED and INDETERMINATE', () => {
  it('a build that fails recreates nothing, and the catch-up still runs', { timeout: 60_000 }, () => {
    const r = deploy({ flags: ['build-fails'] });
    expect(r.did).toEqual(['interlock preempt', RECREATE, 'interlock catchup']);
    expect(r.row('app')).toEqual(['old-app p-app-1 running']);
    expect([r.last, r.rc]).toEqual(['DEPLOY_RECREATE_VERDICT=FAILED', 1]);
  });

  it('a service that does not run afterwards fails the deploy and is named', { timeout: 60_000 }, () => {
    const r = deploy({ flags: ['dies-dep'] });
    expect([r.last, r.rc]).toEqual(['DEPLOY_RECREATE_VERDICT=FAILED', 1]);
    expect(r.out).toMatch(/not running: dep$/m);
  });

  it('a unit that leaves no verdict is INDETERMINATE', { timeout: 60_000 }, () => {
    const r = deploy({ flags: ['unit-dies'] });
    expect([r.last, r.rc, r.verdicts]).toEqual(['DEPLOY_RECREATE_VERDICT=INDETERMINATE', 3, 1]);
  });
});

describe('a database whose config moved', () => {
  it('is reported with the maintenance command and does not fail the deploy', { timeout: 60_000 }, () => {
    const r = deploy({ hashes: { ...HASHES, db: 'h-new' } });
    expect(r.out).toContain('STATEFUL_CONFIG=db differs');
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toContain('docker compose up -d --no-deps db');
    expect(r.warnings[0]).toMatch(/Until then, .* add --no-deps .* or it recreates db$/);
    expect(r.row('db')).toEqual(['old-db p-db-1 running']);
    expect(r.last).toBe('DEPLOY_RECREATE_VERDICT=OK');
  });
});

describe('what the unit is started with', () => {
  it('outlives its client, carries the build arguments, and has a name of its own', { timeout: 60_000 }, () => {
    const r = deploy({ env: { DEPLOY_HOTFIX: '1' } });
    for (const flag of ['--wait', '--collect', '--property=KillMode=process']) expect(r.unitArgs).toContain(flag);
    expect(r.unitArgs).not.toMatch(/--(pipe|pty|scope)\b/);
    expect(r.unitArgs).toMatch(/ --unit=algovault-cqsm-deploy-abcdef01-\d{10} /);
    const env = r.file('env-preempt');
    for (const kv of ['GIT_SHA=abcdef0123456789', 'BUILT_AT=2026-12-17T00:00:00Z', 'GIT_REF=origin/main', 'DEPLOY_HOTFIX=1', 'HOME=/root']) {
      expect(env.split('\n')).toContain(kv);
    }
    expect(r.file('pwd').trim()).toMatch(new RegExp(`${path.basename(r.root)}$`));
  });
});

describe('these tests can fail', () => {
  it('without --no-deps compose recreates a database whose config moved', { timeout: 60_000 }, () => {
    const r = deploy({ hashes: { ...HASHES, db: 'h-new' }, edit: ['--force-recreate --no-deps $BUILT', '--force-recreate $BUILT'] });
    expect(r.row('db')).toEqual(['new-db p-db-1 running']);
  });

  it('without the volume check a service that keeps data is recreated', { timeout: 60_000 }, () => {
    const app = { ...CONFIG.services.app, volumes: [{ type: 'volume', source: 'x' }] };
    const r = deploy({ config: { name: 'p', services: { ...CONFIG.services, app } }, edit: ['s.get("volumes") or s.get("volumes_from")', 'False'] });
    expect(r.did).toContain(RECREATE);
  });

  it('without the docker rm the next recreate stops the service', { timeout: 60_000 }, () => {
    const r = deploy({
      rows: [...ROWS, { id: 'half-app', name: '0123456789ab_p-app-1', state: 'created', svc: 'app' }],
      edit: ['dk rm "$id"', 'true'],
    });
    expect(r.row('app')[0]).toBe('old-app p-app-1 exited');
    expect(r.last).toBe('DEPLOY_RECREATE_VERDICT=FAILED');
  });

  it('the self-test passes, and fails when the verdict mapping is broken', { timeout: 60_000 }, () => {
    const good = deploy({ args: ['--self-test'] });
    expect([good.last, good.rc]).toEqual(['SELF_TEST_VERDICT=PASS', 0]);
    const bad = deploy({ args: ['--self-test'], edit: ['FAILED) echo 1', 'FAILED) echo 0'] });
    expect([bad.last, bad.rc]).toEqual(['SELF_TEST_VERDICT=FAIL', 1]);
  });
});

// ── the two callers ─────────────────────────────────────────────────────────

type Step = { name?: string; with?: { script?: string } };
const workflow = yaml.load(read('.github/workflows/deploy.yml')) as { jobs: { deploy: { steps: Step[] } } };
const ciScript = workflow.jobs.deploy.steps.find((s) => s.name === 'Deploy via SSH')?.with?.script ?? '';
const directScript = /remote_deploy\(\) \{[\s\S]*?<<'REMOTE'\n([\s\S]*?)\nREMOTE\n/.exec(read('scripts/deploy-direct.sh'))?.[1] ?? '';
const CALL = 'bash /opt/crypto-quant-signal-mcp/ops/scripts/deploy-recreate.sh --force-recreate';

const CALLERS: [string, string][] = [['deploy.yml', ciScript], ['scripts/deploy-direct.sh', directScript]];
const UNIT = 'algovault-cqsm-deploy-11112222-1.service loaded active running x';

/** Runs one part of a remote script in a temp folder, with the fakes in front. `flags` are files there. */
function run(part: string, flags: Record<string, string> = {}) {
  const W = path.join(tmpRoot, `part-${n++}`);
  mkdirSync(W);
  for (const [f, body] of Object.entries(flags)) writeFileSync(path.join(W, f), body);
  const r = spawnSync(path.join(bin, 'bash'), ['-c', part.replaceAll('/opt/crypto-quant-signal-mcp', W)], { encoding: 'utf8', timeout: 45_000, env: { PATH: bin, W } });
  const calls = existsSync(path.join(W, 'calls')) ? readFileSync(path.join(W, 'calls'), 'utf8').split('\n') : [];
  return { status: r.status, stdout: r.stdout, last: r.stdout.trim().split('\n').pop(), calls };
}
const beforeGit = (script: string) => `${script.split(/^git fetch origin$/m)[0]}\necho REACHED_GIT`;

describe.each(CALLERS)('%s', (_file, script) => {
  it('moves the tree on a free host, and once a running deploy has ended', { timeout: 60_000 }, () => {
    expect(script).toMatch(/^git fetch origin$/m);
    const free = run(beforeGit(script));
    expect([free.status, free.last, free.stdout.includes('waiting')]).toEqual([0, 'REACHED_GIT', false]);
    const ended = run(beforeGit(script), { units: `${UNIT}\n`, procs: `${COMPOSE}\n`, ends: '' });
    expect([ended.status, ended.last]).toEqual([0, 'REACHED_GIT']);
    expect(ended.stdout.split(`waiting for a running deploy: ${UNIT}\n${COMPOSE}\n`)).toHaveLength(2);
  });

  it.each<[string, Record<string, string>, string]>([
    ['a unit is at work', { units: `${UNIT}\n` }, UNIT],
    ['a compose outlived its unit', { procs: `${COMPOSE}\n` }, COMPOSE],
    // No answer is not "no deploy is running".
    ['systemd does not answer', { 'systemctl-fails': '' }, 'systemctl does not answer'],
    ['pgrep does not answer', { 'pgrep-fails': '' }, 'pgrep does not answer'],
  ])('refuses before it moves the tree when %s', { timeout: 60_000 }, (_why, flags, says) => {
    const r = run(beforeGit(script), flags);
    expect(r.stdout).not.toContain('REACHED_GIT');
    expect(r.stdout).toContain(`refused, a deploy is still running: ${says}\n`);
    expect([r.status, r.last]).toEqual([2, 'DEPLOY_RECREATE_VERDICT=REFUSED']);
  });

  it('asks for the units the script starts, by state, for 5 minutes', () => {
    const glob = /systemctl list-units .*--state=activating,active,reloading,deactivating '([^']+)\*'/.exec(script)?.[1] ?? '';
    expect(read(SCRIPT)).toContain(`:-${glob.replace(/-$/, '')}}"`);
    expect(glob).toBe('algovault-cqsm-deploy-');
    expect(script).toContain('[ "$WAITED" -ge 300 ]');
    expect(script).toContain('WAITED=$((WAITED + 10))');
  });

  it('passes on OK only, and prints every line as it comes', { timeout: 60_000 }, () => {
    expect(script.split(CALL).length).toBe(2);
    const tail = script.slice(script.lastIndexOf('LAST=""', script.indexOf(CALL)));
    const call = (body: string) => run(tail.replace(CALL, `bash -c '${body}'`));
    const ok = call('echo one; echo DEPLOY_RECREATE_VERDICT=OK');
    expect([ok.status, ok.stdout.startsWith('one\nDEPLOY_RECREATE_VERDICT=OK\n')]).toEqual([0, true]);
    for (const v of ['FAILED', 'REFUSED', 'INDETERMINATE']) expect(call(`echo DEPLOY_RECREATE_VERDICT=${v}`).status, v).not.toBe(0);
    expect(call('true').status, 'no output at all').not.toBe(0);
    expect(call('echo DEPLOY_RECREATE_VERDICT=OK; echo later').status, 'not the last line').not.toBe(0);
  });

  it('runs no other compose up, and calls the interlock only through the script', () => {
    const code = script.split('\n').filter((l) => !/^\s*(#|echo )/.test(l)).join('\n');
    expect(code).not.toMatch(/compose[^\n]* up( |$)/m);
    expect(code).not.toContain('deploy-cron-interlock.sh');
  });
});

describe('a compose that outlived its unit', () => {
  // KillMode=process: `systemctl stop`, or a kill of the unit's shell, leaves compose at work. Both command
  // lines are as /proc had them on aoe-1.
  const alive = [COMPOSE, `/usr/libexec/docker/cli-plugins/docker-compose ${COMPOSE.replace('docker ', '')}`];
  const others = [
    `bash -c ${ciScript}`,
    `bash -c cd /opt/crypto-quant-signal-mcp && ${COMPOSE}`,
    `bash -c #\n${COMPOSE}`,
    '/bin/bash /opt/crypto-quant-signal-mcp/ops/scripts/deploy-recreate.sh --in-unit --force-recreate',
    'docker compose up -d --no-deps postgres',
  ];
  const asked = (calls: string[]) => (calls.find((c) => c.startsWith('pgrep ')) ?? '').replace('pgrep -af ', '');

  it('is found by its own command line in all three places, and no shell that quotes it is', { timeout: 60_000 }, () => {
    const pattern = asked(deploy().calls);
    // Without the `m` flag `^` is the start of the whole command line, as it is for pgrep.
    const found = (lines: string[]) => lines.filter((line) => new RegExp(pattern).test(line));
    expect(found(alive)).toEqual(alive);
    expect(found(others)).toEqual([]);
    for (const [file, script] of CALLERS) expect(asked(run(beforeGit(script)).calls), file).toBe(pattern);
  });
});

describe('a running deploy is visible to kernel-auto-reboot.sh and service-restart.sh', () => {
  it("their signature matches the SSH script and the unit, not the repair that outlives both", { timeout: 60_000 }, () => {
    const list = spawnSync('bash', [path.join(REPO, 'ops/monitoring/kernel-auto-reboot.sh'), '--print-deploy-signatures', 'signal-1'], { encoding: 'utf8' }).stdout;
    const signatures = list.split('\n').filter(Boolean);
    expect(signatures.length).toBeGreaterThan(0);
    const seen = (argv: string) => signatures.filter((s) => spawnSync('grep', ['-qE', '--', s], { input: argv }).status === 0);
    const unitArgv = deploy().unitArgs.split(/ --setenv=DEPLOY_HOTFIX=\S* /)[1];
    expect(unitArgv).toMatch(/^\/bin\/bash \S+\/ops\/scripts\/deploy-recreate\.sh --in-unit --force-recreate$/);
    expect(seen(unitArgv)).toEqual(['--force-recreat[e]']);
    expect(seen(`bash -c ${ciScript}`)).toContain('--force-recreat[e]');
    expect(seen(CALL)).toEqual(['--force-recreat[e]']);
    expect(seen('/bin/bash /opt/crypto-quant-signal-mcp/ops/scripts/deploy-cron-interlock.sh --catchup-runner 95')).toEqual([]);
  });
});

// ── what a deploy never applies ─────────────────────────────────────────────

describe('docker-compose.yml: the parts a deploy never applies are pinned', () => {
  const compose = yaml.load(read('docker-compose.yml')) as { services: Record<string, object>; networks: object };
  const sorted = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sorted)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sorted(x)]))
        : v;
  const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(sorted(v))).digest('hex').slice(0, 16);

  it('the postgres block', () => {
    expect(digest(compose.services.postgres),
      'Deploys never apply the `postgres` block: a running Postgres is never passed to compose. Apply the change with '
      + '`docker compose up -d --no-deps postgres` in a maintenance wave, then update this pin.').toBe('85251a70cdbcde20');
  });

  it('the networks Postgres is attached to', () => {
    expect(digest(compose.networks),
      'A deploy cannot apply a change to a network Postgres uses: compose stops mcp-server, cannot remove the network, and '
      + 'leaves mcp-server down (aoe-1, 4 of 4). Apply it on the host first, in a maintenance wave (docs/RUNBOOK-DEPLOY-DIRECT.md, '
      + '"Changing Postgres"), then land it with this pin updated.').toBe('0cc07ca132164958');
  });

  it('the script reads this file as: facilitator and mcp-server built, postgres not', { timeout: 60_000 }, () => {
    const rows = ['mcp-server', 'facilitator', 'postgres'].map((svc) => ({ id: `old-${svc}`, name: `p-${svc}-1`, state: 'running', svc }));
    const r = deploy({ config: { name: 'p', services: compose.services }, rows, hashes: { postgres: 'h-postgres' } });
    expect(r.did).toEqual(['interlock preempt', '[900] docker compose up -d --build --force-recreate --no-deps facilitator mcp-server', 'interlock catchup']);
    expect(r.row('postgres')).toEqual(['old-postgres p-postgres-1 running']);
  });
});

// ── what the missing label costs ────────────────────────────────────────────

describe('the boot contract, the order in which service-restart.sh starts what is down', () => {
  // That job goes by a container's depends_on label first and by this list second. `--no-deps` leaves
  // Postgres out of mcp-server's label, so only the list still says that Postgres comes first.
  it('lists a dependency before its dependent', () => {
    const contract = JSON.parse(read('ops/monitoring/boot-contract.json')) as { hosts: Record<string, { containers: string[] }> };
    const { services } = yaml.load(read('docker-compose.yml')) as { services: Record<string, { depends_on?: object }> };
    const place = (svc: string) => contract.hosts['signal-1'].containers.indexOf(`crypto-quant-signal-mcp-${svc}-1`);
    const pairs = Object.entries(services).flatMap(([svc, s]) => Object.keys(s.depends_on ?? {}).map((dep) => [dep, svc]));
    expect(pairs).toContainEqual(['postgres', 'mcp-server']);
    for (const [dep, svc] of pairs) {
      expect(place(dep), `${dep} is not in the contract`).toBeGreaterThanOrEqual(0);
      expect(place(dep), `${dep} is listed after ${svc}, which depends on it`).toBeLessThan(place(svc));
    }
  });
});
