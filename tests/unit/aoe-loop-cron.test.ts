// tests/unit/aoe-loop-cron.test.ts — AOE-LIVE-LOOP-W1: the host wrapper of the weekly loop, and the ρ̂ it and the nightly
// deliver (ops/cron/aoe-loop.sh, rho-deliver.sh, condition-scorer.sh).
//
// The REAL scripts run with `docker` and the Telegram sender stubbed on PATH and env. The recorder is the real
// ops/monitoring/canary_result_log.py on a temp file.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { GATE_REGISTERED } from '../../src/scripts/expectancy/gate/gate-spec.js';
import { LOOP_RHO } from '../../src/scripts/expectancy/loop/loop-self-test.js';

vi.setConfig({ testTimeout: 60_000 }); // each case is a few short bash and python processes
const ROOT = resolve(__dirname, '../..'), LOOP_SH = join(ROOT, 'ops/cron/aoe-loop.sh'), SCORER_SH = join(ROOT, 'ops/cron/condition-scorer.sh');
const DAY = 86_400, SEAL_S = GATE_REGISTERED.liveSealUntilMs / 1000, AT = Date.parse('2027-02-14T09:00:00Z') / 1000;
const iso = (s: number): string => new Date(s * 1000).toISOString();

let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'aoe-loop-cron.')); mkdirSync(join(dir, 'bin')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
const at = (f: string): string => join(dir, f);
const read = (f: string): string => (statSync(at(f), { throwIfNoEntry: false })?.isFile() ? readFileSync(at(f), 'utf8') : '');
const exe = (f: string, body: string): void => { writeFileSync(at(f), `#!/usr/bin/env bash\n${body}\n`); chmodSync(at(f), 0o755); };

interface World { out?: string; code?: number; nowS?: number; up?: boolean; rho?: string; node?: string; deliver?: 'fails'; capture?: string[]; state?: string; send?: boolean }
/** One run of a wrapper; what it printed, what it recorded, whom it paged, and the docker calls it made. */
function run(script: string, w: World, args: string[] = []) {
  writeFileSync(at('out'), w.out ?? '');
  exe('bin/docker', [
    `echo "$*" | tr '\\n' ' ' >> "${at('docker.log')}"; echo >> "${at('docker.log')}"`,
    `if [ "$1" = inspect ]; then ${w.up === false ? 'exit 1' : 'echo true; exit 0'}; fi`,
    w.deliver === 'fails' ? 'if [ "$2" = -i ]; then cat >/dev/null; exit 1; fi' : 'if [ "$2" = -i ]; then shift 3; exec "$@"; fi',
    w.node === undefined ? `cat "${at('out')}"; exit ${w.code ?? 0}` : `shift 5; exec "${join(ROOT, 'node_modules/.bin/tsx')}" "${join(ROOT, w.node)}" "$@"`,
  ].join('\n'));
  exe('send.sh', `{ echo "CALL $* KEYS=[\${ALERT_KEYS:-}]"; case "$*" in --*) ;; *) cat;; esac; } >> "${at('pages')}"`);
  if (w.rho !== undefined) writeFileSync(at('rho.json'), w.rho);
  if (w.state !== undefined) writeFileSync(at('state'), w.state);
  if (w.capture !== undefined) writeFileSync(at('results.jsonl'), `${w.capture.join('\n')}\n`);
  const r = spawnSync('bash', [script, ...args], {
    encoding: 'utf8', env: {
      ...process.env, PATH: `${at('bin')}:${process.env.PATH}`, DATABASE_URL: '', AOE_LOOP_SEND: at(w.send === false ? 'nowhere' : 'send.sh'), AOE_LOOP_STATE: at('state'), AOE_LOOP_NOW_S: String(w.nowS ?? AT),
      AOE_LOOP_RESULT_LOG_DIR: join(ROOT, 'ops/monitoring'), CANARY_RESULT_LOG_PATH: at('results.jsonl'), AOE_RHO_FILE: at('rho.json'), AOE_RHO_IN_CONTAINER: at('in-container-rho.json'),
    },
  });
  const records = read('results.jsonl').split('\n').filter((l) => l.includes('"aoe_loop"')).map((l) => JSON.parse(l) as { verdict: string; exit_code: number; metrics: Record<string, unknown> });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, verdicts: r.stdout.split('\n').filter((l) => /^(AOE_LOOP|CONDITION_SCORER)_VERDICT=/.test(l)), records, pages: read('pages'), docker: read('docker.log').trim().split('\n').map((l) => l.trim()) };
}
const LAST = (s: number | null): string => `AOE_LOOP_LAST_RECORDED=${s === null ? 'none' : iso(s)}`;
const recorded = (keys: string, atS = AT): World => ({
  nowS: atS, out: [LAST(atS - 7 * DAY), 'CONDITION_GATE_VERDICT=DECIDED — round=3', LAST(atS), `AOE_LOOP_ACTIONS=${keys}`, 'AOE_LOOP_VERDICT=RECORDED — round=3 counts=true challenge=DUE route=PROPOSED actions=2 run=live-2027-02-13 red=none'].join('\n'),
});
const other = (verdict: string, last: number | null, nowS = AT): World => ({ nowS, code: 3, out: [LAST(last), `AOE_LOOP_VERDICT=${verdict} — why`].join('\n') });

describe('ops/cron/aoe-loop.sh: the token', () => {
  it('passes the loop\'s one verdict line and exit code through, and appends one canary_result_log line per run', () => {
    for (const [w, verdict, code] of [[recorded('none'), 'RECORDED', 0], [other('SKIPPED', AT - DAY), 'SKIPPED', 3], [{ ...other('SEALED', null), out: 'AOE_LOOP_VERDICT=SEALED — why', nowS: SEAL_S - DAY }, 'SEALED', 3], [other('INDETERMINATE', AT - DAY), 'INDETERMINATE', 3]] as Array<[World, string, number]>) {
      rmSync(at('results.jsonl'), { force: true });
      const r = run(LOOP_SH, w);
      expect(r.code, verdict).toBe(code);
      expect(r.verdicts, verdict).toEqual([w.out!.split('\n').pop()]);
      expect(r.records.map((x) => [x.verdict, x.exit_code]), verdict).toEqual([[verdict, code]]);
    }
  });

  it('a RECORDED line carries the round, counts, challenge and number of actions, and no other number', () => {
    expect(run(LOOP_SH, recorded('none')).records[0].metrics).toEqual({ round: 3, counts: true, challenge: 'DUE', route: 'PROPOSED', actions: 2, last_recorded: '2027-02-14T09:00:00Z' });
  });

  it('a container that is down, a loop that dies without a verdict, or one that prints two: one INDETERMINATE of its own, exit 3, recorded', () => {
    const cases: Array<[World, RegExp]> = [
      [{ up: false }, /^AOE_LOOP_VERDICT=INDETERMINATE — container \S+ is not running$/],
      [{ out: 'Killed', code: 137 }, /^AOE_LOOP_VERDICT=INDETERMINATE — the loop exited 137 with 0 verdict line\(s\), not exactly one$/],
      [{ out: 'AOE_LOOP_VERDICT=SEALED — a\nAOE_LOOP_VERDICT=RECORDED — b', code: 0 }, /^AOE_LOOP_VERDICT=INDETERMINATE — the loop exited 0 with 2 verdict line\(s\), not exactly one$/],
    ];
    for (const [w, re] of cases) {
      rmSync(at('results.jsonl'), { force: true });
      const r = run(LOOP_SH, { ...w, nowS: SEAL_S + DAY });
      expect(r.code).toBe(3);
      expect(r.verdicts).toEqual([expect.stringMatching(re)]);
      expect(r.records.map((x) => [x.verdict, x.exit_code])).toEqual([['INDETERMINATE', 3]]);
      expect(r.pages).toBe('');
    }
  });

  it('runs the compiled loop under a heap cap and passes the newest raw_input_capture result', () => {
    const line = (s: number, verdict: string, canary = 'raw_input_capture'): string => JSON.stringify({ at: `${iso(s).slice(0, 19)}Z`, host: 'signal-1', canary, verdict, exit_code: 0, metrics: {} });
    const r = run(LOOP_SH, { ...recorded('none'), capture: [line(AT - 2 * DAY, 'FAIL'), line(AT - DAY, 'PASS'), 'not json', line(AT, 'FAIL', 'other')] });
    expect(r.docker.filter((l) => l.startsWith('exec '))).toEqual([`exec crypto-quant-signal-mcp-mcp-server-1 node --max-old-space-size=1024 dist/scripts/expectancy/loop/loop-run.js --capture PASS@${iso(AT - DAY).slice(0, 19)}Z`]);
    rmSync(at('results.jsonl')); rmSync(at('docker.log'));
    expect(run(LOOP_SH, recorded('none')).docker.filter((l) => l.startsWith('exec '))[0]).toMatch(/loop-run\.js$/);
  });

  it('a logging failure changes neither the verdict nor the exit code', () => {
    mkdirSync(at('results.jsonl'));
    const r = run(LOOP_SH, recorded('none'));
    expect([r.code, r.verdicts.length]).toEqual([0, 1]);
    expect(r.stdout).toMatch(/CANARY_RESULT_LOG_FAILED=/);
  });
});

describe('ops/cron/aoe-loop.sh: the pages', () => {
  const KEYS = 'DUE:BINANCE|2h|short:8102960a7102 PROMOTE:BINANCE|2h|short:8102960a7102';

  it('aoe_loop_action: the recorded cycle\'s keys, each naming its cell and condition, and the next command; none is a clear', () => {
    const r = run(LOOP_SH, recorded(KEYS));
    expect(r.pages).toContain(`CALL aoe_loop_action CRITICAL_PERSISTENT - KEYS=[${KEYS}]`);
    expect(r.pages).toContain('- DUE: cell BINANCE|2h|short, condition 8102960a7102');
    expect(r.pages).toContain('- PROMOTE: cell BINANCE|2h|short, condition 8102960a7102');
    for (const l of ['🛑 aoe_loop_action', 'Action: /arc run ARC-AOE-AUTOTUNE', 'Audit shape: audits/', 'Log: /var/log/aoe-loop.log']) expect(r.pages).toContain(l);
    expect(r.pages).toContain('CALL --clear aoe_loop_stale');
    rmSync(at('pages'));
    const none = run(LOOP_SH, recorded('none'));
    expect(none.pages).toContain('CALL --clear aoe_loop_action');
    expect(none.pages).not.toContain('CRITICAL_PERSISTENT');
    rmSync(at('pages'));
    expect(run(LOOP_SH, recorded('EMPTY')).pages).toContain('- EMPTY: no live challenger is left in any gate cell');
  });

  it('SEALED, SKIPPED and a single INDETERMINATE page nothing and clear nothing', () => {
    for (const w of [{ ...other('SEALED', null), nowS: SEAL_S - DAY }, other('SKIPPED', AT - DAY), other('INDETERMINATE', AT - 7 * DAY)]) {
      const r = run(LOOP_SH, w);
      expect([r.verdicts.length, r.pages]).toEqual([1, '']);
    }
  });

  it('aoe_loop_stale: 8 days without a RECORDED cycle, from the last one or the seal\'s end, the later', () => {
    const stale = (w: World): boolean => { rmSync(at('pages'), { force: true }); rmSync(at('state'), { force: true }); return run(LOOP_SH, w).pages.includes('CALL aoe_loop_stale CRITICAL_PERSISTENT -'); };
    expect(stale(other('INDETERMINATE', AT - 8 * DAY + 1))).toBe(false);
    expect(stale(other('INDETERMINATE', AT - 8 * DAY))).toBe(true);
    for (const l of ['🛑 aoe_loop_stale', 'Action: /arc run ARC-AOE-AUTOTUNE', 'Audit shape: audits/', 'Log: /var/log/aoe-loop.log']) expect(read('pages')).toContain(l);
    expect(read('pages')).toContain('last RECORDED 2027-02-06T09:00:00Z');
    expect(stale(other('INDETERMINATE', null, SEAL_S + 8 * DAY - 1))).toBe(false);
    expect(stale(other('INDETERMINATE', null, SEAL_S + 8 * DAY))).toBe(true);
    // a container that has been down for days: the time the last run left on the host is what it counts from
    expect(stale({ up: false, nowS: AT })).toBe(true);
    rmSync(at('pages'));
    expect(run(LOOP_SH, { up: false, nowS: AT, state: `${iso(AT - 7 * DAY).slice(0, 19)}Z\n` }).pages).toBe('');
    run(LOOP_SH, other('INDETERMINATE', AT - 3 * DAY));
    expect(read('state')).toBe(`${iso(AT - 3 * DAY).slice(0, 19)}Z\n`);
  });

  it('the seal\'s end in the wrapper is GATE_REGISTERED.liveSealUntilMs', () => {
    expect(readFileSync(LOOP_SH, 'utf8')).toMatch(new RegExp(`^SEAL_END=${iso(SEAL_S).slice(0, 19)}Z$`, 'm'));
  });

  it('a sender that is not there is said, and changes nothing', () => {
    const r = run(LOOP_SH, { ...recorded(KEYS), send: false });
    expect([r.code, r.verdicts.length]).toEqual([0, 1]);
    expect(r.stdout).toMatch(/ESCALATE_UNSENT/);
  });
});

describe('the ρ̂ both wrappers deliver: one host copy, streamed into the container before each run', () => {
  const REAL = { node: 'tests/fixtures/aoe-loop/wrapper-loop.ts', nowS: AT, state: `${iso(AT - DAY).slice(0, 19)}Z\n` };

  it('the loop: delivered it reaches the store; missing it is named and refused; of a wrong sha it is refused', () => {
    const good = run(LOOP_SH, { ...REAL, rho: LOOP_RHO });
    expect(good.verdicts).toEqual(['AOE_LOOP_VERDICT=INDETERMINATE — a thrown error: the fixture has no store; nothing written']);
    expect(read('in-container-rho.json')).toBe(LOOP_RHO);
    rmSync(at('rho.json')); rmSync(at('in-container-rho.json')); rmSync(at('docker.log'));
    const missing = run(LOOP_SH, REAL);
    expect(missing.verdicts).toEqual([expect.stringMatching(/INDETERMINATE — ρ̂ file \(none\): the registered ρ̂ file is required/)]);
    expect(missing.stderr).toContain(`[rho-deliver] no ρ̂ copy at ${at('rho.json')}: this run gets no --rho`);
    expect(missing.docker.filter((l) => l.startsWith('exec -i'))).toEqual([]);
    const wrong = run(LOOP_SH, { ...REAL, rho: `${LOOP_RHO} ` });
    expect(wrong.verdicts).toEqual([expect.stringMatching(/INDETERMINATE — ρ̂ file .*: sha256 [0-9a-f]{64} ≠ registered [0-9a-f]{64}$/)]);
  });

  it('the nightly: delivered it is passed once, after the caller\'s own arguments; missing, the call is as before; a wrong sha is refused by the real scorer', () => {
    const SEALED: World = { out: 'CONDITION_SCORER_VERDICT=SEALED — s', code: 3 }, calls = (r: { docker: string[] }) => r.docker.filter((l) => /^exec crypto/.test(l));
    const cmd = 'exec crypto-quant-signal-mcp-mcp-server-1 node --max-old-space-size=1024 dist/scripts/expectancy/registry/condition-scorer.js --cache /c';
    const good = run(SCORER_SH, { ...SEALED, rho: LOOP_RHO }, ['--cache', '/c']);
    expect([good.code, good.verdicts]).toEqual([3, ['CONDITION_SCORER_VERDICT=SEALED — s']]);
    expect(calls(good)).toEqual([`${cmd} --rho ${at('in-container-rho.json')}`]);
    expect(read('in-container-rho.json')).toBe(LOOP_RHO);
    rmSync(at('docker.log'));
    expect(calls(run(SCORER_SH, { ...SEALED, rho: LOOP_RHO }, ['--cache', '/c', '--rho', '/mine']))).toEqual([`${cmd} --rho /mine`]);
    rmSync(at('rho.json')); rmSync(at('docker.log'));
    const missing = run(SCORER_SH, SEALED, ['--cache', '/c']);
    expect(missing.stderr).toContain('[rho-deliver] no ρ̂ copy at');
    expect(missing.docker.filter((l) => l.startsWith('exec'))).toEqual([cmd]);
    rmSync(at('docker.log'));
    const wrong = run(SCORER_SH, { node: 'src/scripts/expectancy/registry/condition-scorer.ts', rho: LOOP_RHO }, ['--cache', at('c')]);
    expect(wrong.verdicts).toEqual([expect.stringMatching(/^CONDITION_SCORER_VERDICT=INDETERMINATE — ρ̂ file .*: sha256 [0-9a-f]{64} ≠ registered [0-9a-f]{64}/)]);
  });

  it('a delivery that fails is named, and the run gets no --rho', () => {
    const r = run(LOOP_SH, { ...REAL, rho: LOOP_RHO, deliver: 'fails' });
    expect(r.stderr).toMatch(/\[rho-deliver\] the ρ̂ copy at \S+ did not reach \S+: this run gets no --rho/);
    expect(r.verdicts).toEqual([expect.stringMatching(/the registered ρ̂ file is required/)]);
    expect(r.docker.filter((l) => l.includes('loop-run.js') && l.includes('--rho'))).toEqual([]);
    expect(r.docker.filter((l) => l.includes('loop-run.js'))).toHaveLength(1);
  });
});
