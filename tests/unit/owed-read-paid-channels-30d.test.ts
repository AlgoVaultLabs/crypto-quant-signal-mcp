/**
 * OPS-PAID-CHANNELS-30D-READ-W1 — the owed read that says when 30 days in a row of the paid channels were clean
 * (`ops/monitoring/owed-read-paid-channels-30d.py`).
 *
 * The read judges what the daily job wrote, so nothing here writes a record by hand: `judge()` of
 * src/lib/paid-channels.ts makes each day from planted facts, with the days before it as its history, and the job's
 * own wrapper makes the one for a run that gave none. The script then runs as the runner runs it: `python3 -B <read>
 * --run --now EPOCH`, the anchors on stdin, two lines back and an exit code.
 *
 * Every sentence of the rule, both ways, is in the script's own self-test, which nothing else in CI runs.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { okxA2mcpTools } from '../../src/lib/okx-a2mcp-config.js';
import { judge, type PaidChannelsRecord } from '../../src/lib/paid-channels.js';
import { BAZAAR_ROUTES } from '../../src/lib/x402-bazaar.js';
import { isPublicPaidTool } from '../../src/lib/x402-openapi.js';

const ROOT = resolve(__dirname, '../..');
const READ = join(ROOT, 'ops/monitoring/owed-read-paid-channels-30d.py');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Day 0. The wrapper dates its record by the clock, so day 20 is today. */
const START = Date.now() - 20 * DAY;

/** The eleven, as the spec names them. */
const COINBASE = ['get_trade_signal', 'get_market_regime', 'scan_trade_calls', 'scan_funding_arb', 'pre_trade_check', 'get_support_resistance_zones'];
const OKX = ['get_trade_call', 'get_market_regime', 'scan_trade_calls', 'scan_funding_arb', 'pre_trade_check'];
/** What the daily job asks each site for. */
const SOLD = Object.keys(BAZAAR_ROUTES).filter(isPublicPaidTool);
const OKX_TOOLS = okxA2mcpTools();

const iso = (ms: number): string => new Date(ms).toISOString();
const seconds = (ms: number): string => `${iso(ms).slice(0, 19)}Z`;
const anchorsFor = (judgeBy: number) => ({ coinbase: COINBASE, okx: OKX, clean_days: 30, judge_by: seconds(judgeBy) });
const ANCHORS = anchorsFor(START + 187 * DAY);

type Facts = Parameters<typeof judge>[0]['facts'];
type Change = (f: Facts) => void;
const each = <T>(tools: string[], value: () => T): Record<string, T> => Object.fromEntries(tools.map((tool) => [tool, value()]));

/** What a day finds on which all eleven are listed. Circle has none of ours, as before it answered us. */
const facts = (n: number): Facts => ({
  v: 1, at: iso(START + n * DAY),
  paid: {
    'base-usdc': {
      get_trade_signal: { d7: [0, 0, 1, 0.02], d30: [1, 0.02, 2, 0.04], all: [3, 0.06, 5, 0.1] },
      pre_trade_check: { d7: [0, 0, 0, 0], d30: [1, 0.02, 0, 0], all: [1, 0.02, 0, 0] },
    },
    'op-gateway-usdc': {},
    'xlayer-usdt0': { unattributed: { d7: [0, 0, 0, 0], d30: [0, 0, 4, 0.08], all: [0, 0, 9, 0.18] } },
  },
  ledger: { corrected: 0, added: {}, left: [] },
  coinbase: each(SOLD, () => ({ listed: true, in_search: true, text: 'same' as const, price_ok: true, paid_days_ago: 1, checker: 'valid' as const })),
  circle: each(SOLD, () => ({ listed: false })),
  okx_state: 'listed', okx: each(OKX_TOOLS, () => ({ listed: true, differs: [] })),
});

/** Days 0 to `last`, each judged after the ones before it. A site a day has no part of gave no answer. */
function days(last: number, changes: Record<number, Change> = {}): PaidChannelsRecord[] {
  const records: PaidChannelsRecord[] = [];
  for (let n = 0; n <= last; n++) {
    const found = facts(n);
    changes[n]?.(found);
    const silent = (['coinbase', 'circle', 'okx'] as const).filter((site) => found[site] === null).map((source) => ({ source, why: 'planted' }));
    records.push(JSON.parse(JSON.stringify(judge({ facts: found, silent, held: 0, badLines: 0 }, records.slice(-60)))));
  }
  return records;
}

const offCoinbase: Change = (f) => { f.coinbase!.pre_trade_check!.listed = false; };
const silentCoinbase: Change = (f) => { f.coinbase = null; };
const onOkx = (state: 'review' | 'absent'): Change => (f) => {
  f.okx_state = state;
  f.okx = each(OKX_TOOLS, () => ({ listed: false, differs: null }));
};
const onCircle: Change = (f) => { f.circle!.scan_trade_calls!.listed = true; };
const pagedFor = (r: PaidChannelsRecord): string[] => [...new Set(r.actions.map((a) => a.key.split(':').slice(0, 2).join(':')))];

let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'owed-read-paid-channels-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

/** The read over these records, an hour after day `at`, or after the last of them. */
function read(records: object[], { at = NaN, anchors = ANCHORS as object, args = [] as string[], tail = '' } = {}) {
  const file = join(dir, 'records.jsonl');
  writeFileSync(file, records.map((r) => `${JSON.stringify(r)}\n`).join('') + tail);
  const last = Number.isNaN(at) ? Date.parse((records.at(-1) as PaidChannelsRecord).at) : START + at * DAY;
  const { status, stdout, stderr } = spawnSync('python3', ['-B', READ, '--run', '--now', String(Math.floor((last + HOUR) / 1000)), ...args], {
    input: JSON.stringify(anchors), encoding: 'utf8', env: { PATH: process.env.PATH, PAID_CHANNELS_RECORDS: file },
  });
  const [metrics, verdict, ...more] = stdout.trimEnd().split('\n');
  expect({ verdict: verdict?.replace(/=.*/, ''), metrics: metrics?.replace(/=.*/, ''), more }, stderr)
    .toEqual({ verdict: 'OWED_READ_VERDICT', metrics: 'OWED_READ_METRICS', more: [] });
  expect(Buffer.byteLength(metrics!)).toBeLessThanOrEqual(4096);
  expect(stdout).not.toMatch(/0x[0-9a-f]{40}/i);
  return { answer: `${verdict!.split('=')[1]} ${status}`, metrics: JSON.parse(metrics!.replace(/^OWED_READ_METRICS=/, '')) };
}

describe('the self-test, run here and judged by its token', () => {
  it('passes, and its count is its own floor', { timeout: 60_000 }, () => {
    const floor = Number(/^_SELF_TEST_MIN_CHECKS = (\d+)$/m.exec(readFileSync(READ, 'utf8'))?.[1]);
    expect(floor, 'the script declares no self-test floor').toBeGreaterThan(0);
    const { status, stdout, stderr } = spawnSync('python3', ['-B', READ, '--self-test'], { encoding: 'utf8' });
    const tokens = stdout.split('\n').filter((l) => l.startsWith('SELF_TEST_VERDICT='));
    expect(tokens, `${stdout}\n${stderr}`.slice(-3000)).toEqual([`SELF_TEST_VERDICT=PASS — ${floor} checks`]);
    expect(status).toBe(0);
  });
});

describe('days the daily job judged, as the runner asks about them', { timeout: 60_000 }, () => {
  it('PASS once 30 days lie between the first and the last, and not a day before', () => {
    const records = days(30, { 4: (f) => { f.ledger.added = { 'xlayer-usdt0': 2 }; }, 9: (f) => { f.ledger.added = { 'xlayer-usdt0': 1, 'base-usdc': 1 }; } });
    const { answer, metrics } = read(records);
    expect(answer).toBe('PASS 0');
    expect(metrics).toMatchObject({
      owner_wave: 'OPS-PAID-CHANNELS-30D-READ-W1', records_file: 'replaced', records: 31, not_records: 0,
      run_start: seconds(START), last_pass: seconds(START + 30 * DAY), clean_days: 30, last_run_ended: null,
      not_listed_now: { coinbase: [], okx: [], circle: [] }, circle_first_listed: null,
      added_in_run: { 'base-usdc': 1, 'xlayer-usdt0': 3 },
      payments_30d: { 'base-usdc': { ours: 2, outside: 2 }, 'op-gateway-usdc': { ours: 0, outside: 0 }, 'xlayer-usdt0': { ours: 0, outside: 4 } },
    });
    expect(metrics).not.toHaveProperty('reason');

    const before = read(records.slice(0, 30), { args: ['--sandbox'] });
    expect(before.answer).toBe('INDETERMINATE 3');
    expect(before.metrics).toMatchObject({ run_start: seconds(START), clean_days: 29, reason: expect.stringContaining('29 of 30') });
  });

  it('a review at OKX ends the run at its second day, though the daily report pages nobody for it', () => {
    const review = days(33, { 11: onOkx('review'), 12: onOkx('review') });
    expect(review.slice(11, 13).map((r) => [r.verdict, r.okx_state, pagedFor(r)])).toEqual([['PASS', 'review', []], ['PASS', 'review', []]]);
    const ended = read(review);
    expect(ended.answer).toBe('INDETERMINATE 3');
    expect(ended.metrics).toMatchObject({ run_start: seconds(START + 13 * DAY), clean_days: 20, last_run_ended: expect.stringContaining('okx get_trade_call') });
    expect(read(review.slice(0, 13)).metrics).toMatchObject({ run_start: null, clean_days: 0, not_listed_now: { coinbase: [], okx: [...OKX].sort() } });

    // One day of it, and the run goes on.
    expect(read(days(30, { 11: onOkx('review') }))).toMatchObject({ answer: 'PASS 0', metrics: { last_run_ended: null } });

    // A page that is gone ends it the same way, and that one the report does page.
    const gone = days(30, { 11: onOkx('absent'), 12: onOkx('absent') });
    expect(pagedFor(gone[12]!)).toEqual(['lost:okx']);
    expect(read(gone).metrics).toMatchObject({ run_start: seconds(START + 13 * DAY), clean_days: 17 });
  });

  it('a site that gave no answer is never "not listed", and takes no miss away', () => {
    const silent = days(30, { 11: silentCoinbase, 12: silentCoinbase, 13: silentCoinbase });
    expect(silent[12]).toMatchObject({ verdict: 'INDETERMINATE', unread: ['coinbase'], coinbase: null });
    expect(read(silent).answer).toBe('PASS 0');

    const between = read(days(30, { 11: offCoinbase, 12: silentCoinbase, 13: offCoinbase }));
    expect(between.answer).toBe('INDETERMINATE 3');
    expect(between.metrics).toMatchObject({ run_start: seconds(START + 14 * DAY), last_run_ended: expect.stringContaining('coinbase pre_trade_check') });
  });

  it('nor is a run of the job that gave no record, whose line the wrapper writes, or half a line', { timeout: 60_000 }, () => {
    const missed = days(30, { 19: offCoinbase, 21: offCoinbase });
    const clean = days(30);
    for (const name of ['docker', 'send']) {
      writeFileSync(join(dir, name), '#!/bin/sh\ncat > /dev/null\n');
      chmodSync(join(dir, name), 0o755);
    }
    const own = join(dir, 'wrapper.jsonl');
    const { stdout } = spawnSync('bash', [join(ROOT, 'ops/cron/paid-channels-report.sh')], {
      encoding: 'utf8', input: '',
      env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir, PAID_CHANNELS_RECORDS: own, PAID_CHANNELS_SEND: join(dir, 'send'), PAID_CHANNELS_RESULT_LOG_DIR: dir },
    });
    expect(stdout.trimEnd().split('\n').at(-1)).toBe('PAID_CHANNELS_REPORT_VERDICT=INDETERMINATE');
    const none = JSON.parse(readFileSync(own, 'utf8'));
    expect(none).toMatchObject({ v: 1, verdict: 'INDETERMINATE', unread: ['the app'] });
    const withIt = (records: PaidChannelsRecord[]) => [...records.slice(0, 20), none, ...records.slice(21)];

    expect(read(withIt(clean), { tail: '{"v":1,"at":"20\n' })).toMatchObject({ answer: 'PASS 0', metrics: { records: 31, not_records: 1 } });
    const between = read(withIt(missed));
    expect(between.answer).toBe('INDETERMINATE 3');
    expect(between.metrics).toMatchObject({ run_start: seconds(START + 22 * DAY) });
  });

  it('a Circle tool counts from the first day it is listed: never is fine, lost is not', () => {
    const listed = Object.fromEntries(Array.from({ length: 26 }, (_, i) => [i + 5, onCircle]));
    expect(read(days(30, listed))).toMatchObject({ answer: 'PASS 0', metrics: { circle_first_listed: iso(START + 5 * DAY).slice(0, 10) } });
    const { 15: _a, 16: _b, ...lost } = listed;
    const ended = read(days(30, lost));
    expect(ended.answer).toBe('INDETERMINATE 3');
    expect(ended.metrics).toMatchObject({ run_start: seconds(START + 17 * DAY), last_run_ended: expect.stringContaining('circle scan_trade_calls') });
  });

  it('a payment that has no row stops the clock: a week of such days ends the run', () => {
    const differs: Change = (f) => { f.ledger.left = [{ rail: 'base-usdc', names: ['MISSING_ROW'] }]; };
    const from11 = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 11, differs]));
    const six = days(30, from11(6));
    expect(six[11]!.verdict).toBe('FAIL');
    expect(read(six).answer).toBe('PASS 0');
    expect(read(days(30, from11(7)))).toMatchObject({ answer: 'INDETERMINATE 3', metrics: { run_start: seconds(START + 18 * DAY) } });
  });

  it('FAIL at judge_by, unless a run got there first', () => {
    const anchors = anchorsFor(START + 40 * DAY);
    const broken = { 15: offCoinbase, 16: offCoinbase };
    expect(read(days(39, broken), { anchors }).answer).toBe('INDETERMINATE 3');
    const late = read(days(40, broken), { anchors });
    expect(late.answer).toBe('FAIL 1');
    expect(late.metrics.reason).toContain(anchors.judge_by);
    expect(read(days(40), { anchors }).answer).toBe('PASS 0');
  });
});

describe('the anchors', { timeout: 60_000 }, () => {
  it('name the tools the daily job asks about, so a renamed one shows here first', () => {
    expect(SOLD).toEqual(expect.arrayContaining(COINBASE));
    expect(OKX_TOOLS).toEqual(expect.arrayContaining(OKX));
  });

  it('of the registry row are the rule, and its FAIL comes a day before it expires', () => {
    const { reads } = JSON.parse(readFileSync(join(ROOT, 'ops/monitoring/owed-reads.json'), 'utf8')) as { reads: Array<{ id: string; script: string; expires_at: string; anchors: { judge_by: string } }> };
    const row = reads.find(({ id }) => id === 'paid-channels-30d')!;
    expect(READ.endsWith(`/${row.script}`), row.script).toBe(true);
    expect(read(days(30), { anchors: row.anchors }).answer).toBe('PASS 0');
    expect(Date.parse(row.expires_at) - Date.parse(row.anchors.judge_by)).toBe(DAY);
  });

  it('that differ from the rule are refused', () => {
    const records = days(30);
    expect(read(records).answer).toBe('PASS 0');
    for (const change of [{ clean_days: 29 }, { okx: OKX.slice(1) }, { coinbase: [...COINBASE, 'get_trade_call'] }, { judge_by: 'soon' }, { misses: 9 }]) {
      const { answer, metrics } = read(records, { anchors: { ...ANCHORS, ...change } });
      expect([answer, metrics.reason], JSON.stringify(change)).toEqual(['INDETERMINATE 3', expect.stringContaining('anchor')]);
    }
  });
});
