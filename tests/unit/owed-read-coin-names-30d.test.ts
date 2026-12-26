/**
 * owed-read-coin-names-30d.test.ts — the read that says whether the coin names held for 30 days (OPS-COIN-NAMES-W7 CH3,
 * `ops/monitoring/owed-read-coin-names-30d.py`).
 *
 * It judges what the daily check wrote, so the shipped coin-name-check.sh writes every record here: docker is a stub that
 * prints what the real judge() said. Each day of the file is such a line under its own date, and the script runs as the
 * runner runs it. Every sentence of the rule, both ways, is in the script's own self-test, which runs here too.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { judge } from '../../src/scripts/coin-name-check.js';
import type { CheckRecord } from '../../src/scripts/coin-name-check.js';

const ROOT = resolve(__dirname, '../..');
const MONITORING = join(ROOT, 'ops/monitoring');
const READ = join(MONITORING, 'owed-read-coin-names-30d.py');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const rowsOf = (file: string, list: string): Array<Record<string, any>> => JSON.parse(readFileSync(join(MONITORING, file), 'utf8'))[list];
const ROW = rowsOf('owed-reads.json', 'reads').find(({ id }) => id === 'coin-names-30d')!;
const START = Date.parse(ROW?.anchors.install_at);

let dir = '';
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'owed-read-coin-names-'));
  mkdirSync(join(dir, 'bin'));
});
afterAll(() => { rmSync(dir, { recursive: true, force: true }); });

// ── What the daily check writes ──

type Day = Parameters<typeof judge>[0];
/** What the judge says of a day with one exchange and two contracts. Nothing is wrong but what is planted. */
function judged(plant: (day: Day) => void = () => {}): CheckRecord {
  const contracts = ['ONE', 'TWO'].map((coin) =>
    ({ exchange: 'GATE' as const, symbol: `${coin}_USDT`, base: coin, key: coin, call: coin, display: [], price: 100, assetClass: null }));
  const day: Day = {
    at: START + HOUR, inUse: true,
    table: {
      ranAt: START,
      rows: contracts.map((c) => ({ ...c, name: c.key, asset: c.key, assetName: c.key, unit: 1, kind: 'coin', linked: false, misses: 0, listed: [], former: [], namedHour: 1, leftHour: null })),
    },
    venues: new Map([['GATE', { contracts, trades: () => true, priced: true, leads: new Map(contracts.map(({ symbol }) => [symbol, symbol])) }]]),
    webhooks: { texts: ['ONE'], of: 1 }, bot: { texts: [], of: 1 }, page: { texts: ['ONE'], of: 1 },
  };
  plant(day);
  return judge(day, null);
}
const gate = (day: Day) => day.venues.get('GATE')!;

const FAULTS = ['codes_sent', 'out_of_reach', 'wrong_asset'] as const;
/** The runs of the daily check, by what the judge said. */
const RUNS = {
  good: () => judged(),
  codes_sent: () => judged((day) => { day.bot!.texts.push('ONE_USDT'); }),
  out_of_reach: () => judged((day) => { gate(day).leads.set('ONE_USDT', null); }),
  wrong_asset: () => judged((day) => { gate(day).leads.set('ONE_USDT', 'TWO_USDT'); }),
  twice: () => judged((day) => { (day.table!.rows[1] as { name: string }).name = 'ONE'; }),
  unread: () => judged((day) => { gate(day).contracts = null; }),
  excused: () => ({ ...judged(), excused: 1 }), // which names are excused is a list of another file
  died: () => null,
} satisfies Record<string, () => CheckRecord | null>;
type Run = keyof typeof RUNS;

const written = new Map<Run, string>();
/** The line the shipped wrapper adds to its file after such a run. */
function lineOf(run: Run): string {
  if (!written.has(run)) {
    const said = RUNS[run]();
    const at = (name: string): string => join(dir, name);
    writeFileSync(at('said'), said ? `COIN_NAME_CHECK_RECORD=${JSON.stringify(said)}\nCOIN_NAME_CHECK_VERDICT=${said.verdict}\n` : '');
    for (const [name, body] of [['bin/docker', `cat > /dev/null; cat "${at('said')}"`], ['quiet', 'cat > /dev/null']]) {
      writeFileSync(at(name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    }
    writeFileSync(at('digest.log'), '');
    const { stdout } = spawnSync('bash', [join(ROOT, 'ops/cron/coin-name-check.sh')], {
      encoding: 'utf8', input: '',
      env: {
        PATH: `${at('bin')}:${process.env.PATH}`, HOME: dir, TMPDIR: dir, COIN_NAME_CHECK_RECORDS: at(`${run}.jsonl`), COIN_NAME_CHECK_RESULT_LOG_DIR: MONITORING,
        CANARY_RESULT_LOG_PATH: at('results.jsonl'), COIN_NAME_CHECK_SEND: at('quiet'), COIN_NAME_CHECK_JOURNALCTL: at('quiet'), COIN_NAME_CHECK_DIGEST_LOG: at('digest.log'),
      },
    });
    expect(stdout.trimEnd().split('\n').at(-1)).toBe(`COIN_NAME_CHECK_VERDICT=${said?.verdict ?? 'INDETERMINATE'}`);
    const [line, ...more] = readFileSync(at(`${run}.jsonl`), 'utf8').split('\n');
    expect(more).toEqual(['']);
    const { at: time } = JSON.parse(line) as { at: string };
    expect(new Date(time).toISOString(), 'the form of time that dated() puts in').toBe(time);
    written.set(run, line);
  }
  return written.get(run)!;
}

// ── The read ──

const iso = (ms: number): string => new Date(ms).toISOString();
const seconds = (ms: number): string => `${iso(ms).slice(0, 19)}Z`;
/** The daily run on day n. Days 1 to 30 are the thirty that are judged. */
const timeOf = (n: number): number => START + (n - 1) * DAY + 2 * HOUR;
const dated = (line: string, ms: number): string => line.replace(/"at":"[^"]+"/, `"at":"${iso(ms)}"`);

/** The file after day `last`: good days, but for those that are planted. `null`: no record on that day. */
function days(planted: Record<number, Run | null> = {}, last = 30): string[] {
  const runs: Record<number, Run | null> = { 0: null, ...planted };
  return Array.from({ length: last + 1 }, (_, n) => (n in runs ? runs[n] : 'good')).flatMap((run, n) => (run ? [dated(lineOf(run), timeOf(n))] : []));
}

/** What the read says of a file with these lines, two hours after day `on` or after the thirty days. */
function read(lines: string[] | string | null, { anchors = ROW.anchors as object, on = 31, args = [] as string[] } = {}) {
  const file = join(dir, 'records.jsonl');
  rmSync(file, { force: true });
  if (lines !== null) writeFileSync(file, Array.isArray(lines) ? lines.map((line) => `${line}\n`).join('') : lines);
  const { status, stdout, stderr } = spawnSync('python3', ['-B', READ, '--run', '--now', String(Math.floor((timeOf(on) + 2 * HOUR) / 1000)), ...args], {
    input: JSON.stringify(anchors), encoding: 'utf8', env: { PATH: process.env.PATH, COIN_NAME_CHECK_RECORDS: file },
  });
  const [metrics = '', verdict = '', ...more] = stdout.trimEnd().split('\n');
  expect([metrics.replace(/=.*/, ''), verdict.replace(/=.*/, ''), more], stderr).toEqual(['OWED_READ_METRICS', 'OWED_READ_VERDICT', []]);
  return { answer: `${verdict.split('=')[1]} ${status}`, metrics: JSON.parse(metrics.replace(/^OWED_READ_METRICS=/, '')) };
}
const YES = 'PASS 0';
const NO = 'FAIL 1';
const NOT_YET = 'INDETERMINATE 3';

describe('its self-test', () => {
  it('passes, and as many checks ran as its floor says', { timeout: 60_000 }, () => {
    const floor = /^_SELF_TEST_MIN_CHECKS = (\d+)$/m.exec(readFileSync(READ, 'utf8'))![1];
    const { status, stdout, stderr } = spawnSync('python3', ['-B', READ, '--self-test'], { encoding: 'utf8' });
    expect(stdout.trimEnd().split('\n').at(-1), `${stdout}\n${stderr}`.slice(-3000)).toBe(`SELF_TEST_VERDICT=PASS — ${floor} checks`);
    expect(status).toBe(0);
  });
});

describe('what the daily check wrote, as the runner asks about it', { timeout: 120_000 }, () => {
  it('30 good days are a PASS', () => {
    const { answer, metrics } = read(days());
    expect(answer).toBe(YES);
    expect(metrics).toMatchObject({
      owner_wave: 'OPS-COIN-NAMES-W7', install_at: seconds(START), window_ends: seconds(START + 30 * DAY), log: 'replaced',
      records: 30, days: 30, not_records: 0, verdicts: { PASS: 30 }, legs: {}, newest: { at: iso(timeOf(30)), excused: 0, unread: [] },
    });
    expect(metrics).not.toHaveProperty('reason');
  });

  it('one fault on one day is a FAIL, whatever that record\'s verdict, and the page can name it', () => {
    for (const fault of FAULTS) {
      expect(JSON.parse(lineOf(fault))).toMatchObject({ verdict: 'FAIL', codes_sent: 0, out_of_reach: 0, wrong_asset: 0, twice: 0, [fault]: 1 });
      for (const verdict of ['FAIL', 'INDETERMINATE', 'PASS']) {
        const { answer, metrics } = read(days({ 9: fault }).map((line) => line.replace('"verdict":"FAIL"', `"verdict":"${verdict}"`)));
        expect([answer, metrics.legs], `${fault} on a record with ${verdict}`).toEqual([NO, { [fault]: { verdict: 'FAIL', runs: 1, first: iso(timeOf(9)).slice(0, 10) } }]);
      }
    }
  });

  it('27 days with a PASS record are enough and 26 are not, whatever the others say', () => {
    expect(read(days({ 4: null, 5: null, 6: null })).answer).toBe(YES);
    const others = { 4: 'died', 5: 'unread', 6: 'twice' } as const;
    expect(read(days(others))).toMatchObject({ answer: YES, metrics: { days: 27, records: 30, not_records: 0, verdicts: { PASS: 27, INDETERMINATE: 2, FAIL: 1 } } });
    for (const fourth of ['died', 'unread', 'twice', null] as const) {
      expect(read(days({ ...others, 7: fourth })), String(fourth)).toMatchObject({ answer: NOT_YET, metrics: { days: 26, reason: expect.stringContaining('26 of the 30 days') } });
    }
  });

  it('two records on one day are one day', () => {
    const twice = [...days({ 4: null, 5: null, 6: null, 7: null }), dated(lineOf('good'), timeOf(30) + HOUR)];
    expect(read(twice)).toMatchObject({ answer: NOT_YET, metrics: { records: 27, days: 26 } });
  });

  it('a record before the install or after the 30 days changes nothing', () => {
    for (const fault of FAULTS) expect(read(days({ 0: fault, 31: fault }, 31)), fault).toMatchObject({ answer: YES, metrics: { records: 30 } });
    expect(read(days({ 0: 'good', 4: null, 5: null, 6: null, 7: null }, 31))).toMatchObject({ answer: NOT_YET, metrics: { records: 26, days: 26 } });
  });

  it('the newest record of the file has to show that no name is excused any more', () => {
    expect(read(days({ 3: 'excused', 29: 'excused' })).answer).toBe(YES);
    expect(read(days({ 30: 'excused' }))).toMatchObject({ answer: NOT_YET, metrics: { days: 30, newest: { excused: 1 }, reason: expect.stringContaining('1 excused') } });
    expect(read(days({ 31: 'excused' }, 31)).answer).toBe(NOT_YET);
    expect(read(days({ 30: 'excused' }, 31)).answer).toBe(YES);
  });

  it('a newest record that did not read everything shows no such thing, and the next one decides', () => {
    expect(JSON.parse(lineOf('unread'))).toMatchObject({ verdict: 'INDETERMINATE', unread: ['GATE list'], excused: 0 });
    expect(JSON.parse(lineOf('died'))).not.toHaveProperty('excused');
    for (const [run, missing] of [['unread', 'GATE list'], ['died', 'the app']] as const) {
      expect(read(days({ 30: run })), run).toMatchObject({ answer: NOT_YET, metrics: { days: 29, newest: { unread: [missing] }, reason: expect.stringContaining(missing) } });
      expect(read(days({ 30: run }, 31)).answer, run).toBe(YES);
      expect(read(days({ 30: run, 31: 'excused' }, 31)).answer, run).toBe(NOT_YET);
    }
  });

  it('no file, an empty one, a line cut short: INDETERMINATE, with the count', () => {
    expect(read(null)).toMatchObject({ answer: NOT_YET, metrics: { records: 0, not_records: 0, reason: expect.stringContaining('FileNotFoundError') } });
    expect(read('')).toMatchObject({ answer: NOT_YET, metrics: { records: 0, not_records: 0 } });
    const cut = days().map((line, i) => (i === 11 ? line.slice(0, 60) : line));
    expect(read(cut)).toMatchObject({ answer: NOT_YET, metrics: { records: 29, days: 29, not_records: 1, reason: expect.stringContaining('1 line') } });
    expect(read([...cut, dated(lineOf('codes_sent'), timeOf(30) + HOUR)]).answer, 'a fault that was read stays one').toBe(NO);
  });

  it('before the 30 days are over it counts, and says nothing yet', () => {
    const early = read(days({ 2: 'codes_sent' }, 3), { on: 3, args: ['--sandbox'] });
    expect(early).toMatchObject({ answer: NOT_YET, metrics: { records: 3, days: 2, reason: expect.stringContaining(`pending: the 30 days are over at ${ROW.not_before}`) } });
  });
});

describe('its registry row', { timeout: 60_000 }, () => {
  it('counts from the install of the daily check: due after 30 days, given up after 7 more', () => {
    const daily = rowsOf('monitoring-inventory.json', 'artifacts').find(({ id }) => id === 'coin-name-check')!;
    expect(seconds(START).replace(/[-:]/g, '')).toBe(daily.first_install.at);
    expect([ROW.not_before, ROW.expires_at]).toEqual([seconds(START + 30 * DAY), seconds(START + 37 * DAY)]);
    expect(READ.endsWith(`/${ROW.script}`), ROW.script).toBe(true);
  });

  it('can carry no anchor but install_at, and none from before the daily check', () => {
    for (const change of [{ days_min: 1 }, { install_at: undefined }, { install_at: '2026-12-25T23:59:59Z' }, { _sandbox_overrides: {} }]) {
      const { answer, metrics } = read(days(), { anchors: { ...ROW.anchors, ...change } });
      expect([answer, metrics.reason], JSON.stringify(change)).toEqual([NOT_YET, expect.stringContaining('anchor')]);
    }
  });
});
