/**
 * TG-CHECK-READ-W1 CH2 — the pre-registered 60-day `/check` read (`ops/monitoring/owed-read-tg-check-60d.py`).
 *
 * Nothing else in CI runs an owed read's self-test, so this file does: judged by its SELF_TEST_VERDICT token, its
 * count pinned to the script's own floor.
 *
 * The rest is what the self-test cannot see from inside its own process. First, the process path before READ_AT:
 * `python3 -B <read> --run --now EPOCH` and `--instrument-check`, as the runner and the host smoke invoke them, print
 * no outcome figure and run no count. Second, M3's classifier on the metadata the app really writes: rename a key or
 * the campaign and the read would count nobody, months later.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildCheckoutMetadata } from '../../src/lib/stripe.js';

const ROOT = resolve(__dirname, '../..');
const READ = join(ROOT, 'ops/monitoring/owed-read-tg-check-60d.py');
const T3 = '2026-12-20T11:47:49Z';
const READ_AT = Date.parse('2027-02-18T11:47:49Z') / 1000;
const ANCHORS = {
  b_start: '2026-12-20T08:15:04Z',
  t3_deploy_at: T3,
  a_end: '2027-02-11T11:47:49Z',
  m3_end: '2027-02-17T11:47:49Z',
  read_at: '2027-02-18T11:47:49Z',
  prereg_sha256: 'b4833d1e4033bcd702926cfc1fd2306d5fb528fa16ae49970f424cfd9ae49189',
};
// CH3's smoke gate: an outcome figure printed before READ_AT.
const FIGURE = /(^|[^a-z_])(n_A|k_A|n_B|k_B)=|delta=/m;

describe('the self-test, run here and judged by its token', () => {
  it('passes, and its count is its own floor', { timeout: 300_000 }, () => {
    const floor = Number(/^_SELF_TEST_MIN_CHECKS = (\d+)$/m.exec(readFileSync(READ, 'utf8'))?.[1]);
    expect(floor, 'the script declares no self-test floor').toBeGreaterThan(0);
    const r = spawnSync('python3', ['-B', READ, '--self-test'], { encoding: 'utf8', timeout: 290_000 });
    const tokens = (r.stdout ?? '').split('\n').filter((l) => l.startsWith('SELF_TEST_VERDICT='));
    expect(tokens, `${r.stdout}\n${r.stderr}`.slice(-3000)).toEqual([`SELF_TEST_VERDICT=PASS — ${floor} checks`]);
    expect(r.status).toBe(0);
  });
});

describe('before READ_AT, as the runner and the host smoke invoke it', () => {
  let dir = '';
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'owed-read-tg-check-60d-'));
    // A docker that holds no container: the key can never be had, so no request ever leaves the process.
    writeFileSync(join(dir, 'docker'), '#!/bin/sh\nexit 1\n');
    chmodSync(join(dir, 'docker'), 0o755);
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A stand-in for `python -B -m algovault_bot.check_read`: it records that it ran, then prints `lines`. */
  function auditor(name: string, lines: string[]): { path: string; marker: string } {
    const marker = join(dir, `${name}.ran`);
    writeFileSync(
      join(dir, `${name}.py`),
      [
        'import sys',
        `open(${JSON.stringify(marker)}, "w").write(" ".join(sys.argv[1:]))`,
        ...lines.map((l) => `print(${JSON.stringify(l)})`),
      ].join('\n'),
    );
    return { path: join(dir, `${name}.py`), marker };
  }

  function invoke(args: string[], stub: string, input = '') {
    const r = spawnSync('python3', ['-B', READ, ...args], {
      input,
      encoding: 'utf8',
      timeout: 120_000,
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TG_CHECK_AUDITOR: `python3 -B ${stub}` },
    });
    return { lines: (r.stdout ?? '').trim().split('\n'), status: r.status, out: `${r.stdout}\n${r.stderr}` };
  }

  const READ_COUNTS = [
    'mode=read', 'b_start=2026-12-20T08:15:04Z', `t3_deploy_at=${T3}`, 'n_B=40', 'k_B=4', 'n_A=60', 'k_A=5',
    'n_B_clean=0', 'k_B_clean=0', 'm2_k_A=12', 'check_rows_since_t3=15', 'check_rows_before_t3=0',
    'blocked_private_in_read_span=20', 'detected_new=6', 'detected_new_with_moment=4', 'max_day_n_B=4',
    'max_day_n_A=5', 'created_at_unparsed=0', 'blocked_event_at_unparsed=0', 'check_fired_at_unparsed=0',
    'CHECK_READ_VERDICT=PASS',
  ];

  it('the runner one second before READ_AT: not_due, exit 3, no auditor run, no figure', { timeout: 60_000 }, () => {
    const stub = auditor('counts', READ_COUNTS);
    const r = invoke(['--run', '--now', String(READ_AT - 1)], stub.path, JSON.stringify(ANCHORS));
    expect(r.status, r.out).toBe(3);
    expect(r.lines.map((l) => l.split(/[= ]/)[0])).toEqual(['OWED_READ_NOTE', 'OWED_READ_METRICS', 'OWED_READ_VERDICT']);
    expect(r.lines[0]).toContain('reason=not_due');
    expect(r.lines[2]).toBe('OWED_READ_VERDICT=INDETERMINATE');
    expect(JSON.parse(r.lines[1].slice('OWED_READ_METRICS='.length))).toMatchObject({ reason: 'not_due', state: 'NOT_DUE' });
    expect(existsSync(stub.marker), 'the auditor ran before READ_AT').toBe(false);
    expect(r.out).not.toMatch(FIGURE);
  });

  it.runIf(Date.now() / 1000 < READ_AT)(
    'a --now past READ_AT while the clock is before it is still not_due: a sandbox cannot pull the read forward',
    { timeout: 60_000 },
    () => {
      const stub = auditor('early', READ_COUNTS);
      const r = invoke(['--run', '--now', String(READ_AT + 3600), '--sandbox'], stub.path, JSON.stringify(ANCHORS));
      expect(r.status, r.out).toBe(3);
      expect(r.lines[0]).toContain('reason=not_due');
      expect(existsSync(stub.marker)).toBe(false);
      expect(r.out).not.toMatch(FIGURE);
    },
  );

  const INSTRUMENT = [
    'mode=instrument', 'b_start=2026-12-20T08:15:04Z', `t3_deploy_at=${T3}`, 'store_readable=true',
    'table_subscribers=true', 'table_chat_member_events=true', 'table_alerts_fired=true', 'columns_present=true',
    't3_at_or_after_b_start=true',
  ];

  it('--instrument-check prints five booleans, a reason and its token; the token sets the exit code', { timeout: 60_000 }, () => {
    const stub = auditor('instrument', [...INSTRUMENT, 'CHECK_READ_VERDICT=PASS']);
    const r = invoke(['--instrument-check'], stub.path);
    expect(readFileSync(stub.marker, 'utf8')).toBe(`--mode instrument --t3-deploy-at ${T3}`);
    const names = r.lines.slice(0, 5).map((l) => l.split('=')[0]);
    expect(names).toEqual([
      'anchors_intact', 't3_utc_second_at_or_after_b_start', 'auditor_importable', 'store_readable_as_bot',
      'stripe_readable',
    ]);
    for (const l of r.lines.slice(0, 5)) expect(l).toMatch(/^[a-z0-9_]+=(true|false)$/);
    expect(r.lines).toContain('stripe_readable=false'); // no key here, by construction
    expect(r.lines.at(-1)).toBe('INSTRUMENT_CHECK_VERDICT=FAIL');
    expect(r.status).toBe(1);
    expect(r.lines).toHaveLength(7);
    expect(r.out).not.toMatch(FIGURE);
  });

  it('--instrument-check never repeats a figure an auditor slips in', { timeout: 60_000 }, () => {
    const stub = auditor('slips', [...INSTRUMENT, 'n_A=5', 'delta=3', 'CHECK_READ_VERDICT=PASS']);
    const r = invoke(['--instrument-check'], stub.path);
    expect(r.lines).toContain('store_readable_as_bot=false');
    expect(r.out).not.toMatch(FIGURE);
    expect([1, 3]).toContain(r.status);
  });
});

describe("M3 counts by the tags and metadata keys the app writes", () => {
  const PLACE = [
    'import importlib.util, json, sys',
    'spec = importlib.util.spec_from_file_location("owed_read", sys.argv[1])',
    'read = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(read)',
    'print(json.dumps(read.m3_place(read.load_prepaid(), json.load(sys.stdin), {})))',
  ].join('\n');
  const t3 = Date.parse(T3) / 1000;

  function place(metadata: Record<string, string>, created = t3 + 3600): [string, string] | null {
    const r = spawnSync('python3', ['-B', '-c', PLACE, READ], {
      input: JSON.stringify({
        id: 'sub_synthetic', created, status: 'active', ended_at: null, metadata,
        items: { data: [{ price: { recurring: { interval: 'month', interval_count: 1 } } }] },
      }),
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout);
  }

  const source = /const TELEGRAM_UTM_SOURCE = '([^']+)';/.exec(readFileSync(join(ROOT, 'src/lib/stripe.ts'), 'utf8'))?.[1];

  it("a checkout from Telegram carrying /check's campaign counts", { timeout: 60_000 }, () => {
    expect(source).toBeTruthy();
    expect(place(buildCheckoutMetadata('starter', 'month', { utmSource: source, utmCampaign: 'tg_check' }))?.[0]).toBe('counted');
    expect(place(buildCheckoutMetadata('starter', '6month', { utmSource: source, utmCampaign: 'tg_check' }))?.[0]).toBe('counted');
  });

  it('one created before T3 is reported apart, never counted', { timeout: 60_000 }, () => {
    expect(place(buildCheckoutMetadata('starter', 'month', { utmSource: source, utmCampaign: 'tg_check' }), t3 - 1)?.[0]).toBe(
      'before_t3',
    );
  });

  it("another campaign, no campaign, or another source does not count", { timeout: 60_000 }, () => {
    expect(place(buildCheckoutMetadata('starter', 'month', { utmSource: source, utmCampaign: 'plan_wall' }))).toBeNull();
    expect(place(buildCheckoutMetadata('starter', 'month', { utmSource: source }))).toBeNull();
    expect(place(buildCheckoutMetadata('starter', 'month', { utmSource: 'welcome_page', utmCampaign: 'tg_check' }))).toBeNull();
  });
});
