/**
 * THE HOST SIDE OF THE PAID-CHANNELS REPORT (OPS-PAID-CHANNELS-REPORT-W1 CH2): the daily run, the alert it may send, and
 * the vault page. The real scripts run in a temp folder; docker, Telegram and the hosts are stubs.
 * How a day is judged is tests/unit/paid-channels-report.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Action, PaidChannelsRecord } from '../../src/lib/paid-channels.js';

const ROOT = resolve(__dirname, '../..');
const MONITORING = join(ROOT, 'ops/monitoring');
const ALERT = 'PAID_CHANNELS_ACTION';

let dir = '';
const at = (name: string): string => join(dir, name);
const read = (name: string): string => (existsSync(at(name)) ? readFileSync(at(name), 'utf8') : '');
const jsonl = (name: string) => read(name).split('\n').filter(Boolean).map((line) => JSON.parse(line));
const stub = (name: string, body: string): void => writeFileSync(at(name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
const clean = { PATH: process.env.PATH, HOME: process.env.HOME };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'paid-channels-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

/** 07:43 on the nth of January 2027. */
const day = (n: number): string => new Date(Date.UTC(2027, 0, n, 7, 43)).toISOString();
const act = (key: string, say = `Do ${key}.`): Action => ({ key, say });

/** A day on which all is well. The figures are made up. */
function record(on: string, change: Partial<PaidChannelsRecord> = {}): PaidChannelsRecord {
  return {
    v: 1, at: on, verdict: 'PASS', unread: [],
    paid: {
      'base-usdc': {
        get_trade_call: { d7: [1, 0.02, 2, 0.04], d30: [1, 0.02, 3, 0.06], all: [2, 0.04, 5, 0.1] },
        pre_trade_check: { d7: [0, 0, 1, 0.02], d30: [0, 0, 1, 0.02], all: [0, 0, 1, 0.02] },
      },
      'op-gateway-usdc': {},
      'xlayer-usdt0': { unattributed: { d7: [0, 0, 0, 0], d30: [0, 0, 0, 0], all: [0, 0, 7, 0.14] } },
    },
    ledger: { corrected: 0, added: {}, left: [] },
    coinbase: { get_trade_signal: { listed: true, in_search: true, text: 'same', price_ok: true, paid_days_ago: 1, checker: 'valid' } },
    circle: { get_trade_signal: { listed: true } },
    okx_state: 'listed', okx: { get_trade_call: { listed: true, differs: [] } },
    gaps: [], actions: [], ...change,
  };
}

/** What the script in the container prints for a record. */
const printed = (r: PaidChannelsRecord): string =>
  `  gap · one\nPAID_CHANNELS_RECORD=${JSON.stringify(r)}\nPAID_CHANNELS_REPORT_VERDICT=${r.verdict}\n`;

/** One run of the wrapper, whose container prints `says`. */
function run(says: string | Buffer, env: Record<string, string> = {}, exit = 0) {
  for (const folder of ['bin', 'tmp']) mkdirSync(at(folder), { recursive: true });
  writeFileSync(at('out'), says);
  stub('bin/docker', `echo "$*" >> "${dir}/docker.log"; cat > "${dir}/stdin"; cat "${dir}/out"; exit ${exit}`);
  stub('send.sh', `{ echo "CALL $* KEYS=[\${ALERT_KEYS:-}]"; [ "$1" = --clear ] || cat; } >> "${dir}/sent"`);
  const { status, stdout, stderr } = spawnSync('bash', [join(ROOT, 'ops/cron/paid-channels-report.sh')], {
    encoding: 'utf8',
    env: {
      ...clean, PATH: `${at('bin')}:${process.env.PATH}`, PAID_CHANNELS_RECORDS: at('records.jsonl'), PAID_CHANNELS_SEND: at('send.sh'),
      PAID_CHANNELS_RESULT_LOG_DIR: MONITORING, CANARY_RESULT_LOG_PATH: at('results.jsonl'), TMPDIR: at('tmp'), ...env,
    },
  });
  expect(readdirSync(at('tmp'))).toEqual([]);
  return { status, lines: stdout.trimEnd().split('\n'), stderr };
}
const history = (...records: unknown[]): void => writeFileSync(at('records.jsonl'), records.map((r) => `${JSON.stringify(r)}\n`).join(''));

describe('the daily run', () => {
  it('keeps a good record in both files, and gives the script the 60 before it', { timeout: 60_000 }, () => {
    const earlier = Array.from({ length: 70 }, (_, n) => record(day(n)));
    history(...earlier);
    const today = record(day(70));
    const { status, lines } = run(printed(today));
    expect(status).toBe(0);
    expect(lines.filter((l) => l.startsWith('PAID_CHANNELS_REPORT_VERDICT='))).toEqual(['PAID_CHANNELS_REPORT_VERDICT=PASS']);
    expect(lines.at(-1)).toBe('PAID_CHANNELS_REPORT_VERDICT=PASS');
    expect(read('docker.log')).toBe(
      'exec -i crypto-quant-signal-mcp-mcp-server-1 node /app/dist/scripts/paid-channels-report.js --execute --history /dev/stdin\n');
    expect(read('stdin').split('\n').filter(Boolean).map((l) => JSON.parse(l))).toEqual(earlier.slice(-60));
    expect(jsonl('records.jsonl')).toEqual([...earlier, today]);
    expect(jsonl('results.jsonl')).toEqual([
      { at: expect.any(String), host: 'signal-1', canary: 'paid-channels-report', verdict: 'PASS', exit_code: 0, metrics: today },
    ]);
    expect(read('sent')).toMatch(new RegExp(`^CALL --clear ${ALERT} .+ KEYS=\\[\\]\n$`));
  });

  it('ends with the verdict of the record and its exit code, whatever the script exits with', { timeout: 60_000 }, () => {
    for (const [verdict, code] of [['FAIL', 1], ['INDETERMINATE', 3], ['PASS', 0]] as const) {
      const { status, lines } = run(printed(record(day(1), { verdict })), {}, 137);
      expect([status, lines.at(-1)]).toEqual([code, `PAID_CHANNELS_REPORT_VERDICT=${verdict}`]);
      expect(jsonl('results.jsonl').at(-1)).toMatchObject({ verdict, exit_code: code });
    }
  });

  it('a run without one good record leaves one that says so, with what was up', { timeout: 60_000 }, () => {
    const up = [act('lost:circle:a')];
    const good = record(day(1));
    const lineOf = (r: object) => `PAID_CHANNELS_RECORD=${JSON.stringify(r)}\n`;
    const verdict = 'PAID_CHANNELS_REPORT_VERDICT=PASS\n';
    const runs: Record<string, string | Buffer> = {
      'the container is stopped': '',
      'no verdict line': lineOf(good),
      'something after the verdict': `${printed(good)}Killed\n`,
      'an unknown verdict': `${lineOf({ ...good, verdict: 'FINE' })}PAID_CHANNELS_REPORT_VERDICT=FINE\n`,
      'the verdict of another record': `${lineOf({ ...good, verdict: 'FAIL' })}${verdict}`,
      'no record': verdict,
      'two records': `${lineOf(good)}${printed(good)}`,
      'half a record': `PAID_CHANNELS_RECORD={"v":1\n${verdict}`,
      'an end inside a character': Buffer.from('  gap · ').subarray(0, 7),
      'a record of another form': `${lineOf({ ...good, v: 2 })}${verdict}`,
      'a record that is no object': `PAID_CHANNELS_RECORD=[1]\n${verdict}`,
      'a record without actions': `${lineOf({ ...good, actions: undefined })}${verdict}`,
    };
    for (const [what, says] of Object.entries(runs)) {
      history(record(day(0), { actions: up }));
      const { status, lines } = run(says, {}, 1);
      expect([status, lines.at(-1)], what).toEqual([3, 'PAID_CHANNELS_REPORT_VERDICT=INDETERMINATE']);
      const none = { v: 1, at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/), verdict: 'INDETERMINATE', unread: ['the app'], actions: up };
      expect(jsonl('records.jsonl').slice(1), what).toEqual([none]);
      expect(jsonl('results.jsonl').at(-1), what).toMatchObject({ verdict: 'INDETERMINATE', exit_code: 3, metrics: none });
    }
    expect(jsonl('results.jsonl')).toHaveLength(Object.keys(runs).length);
  });

  it('three incomplete records in a row are an item of their own, until a complete one', { timeout: 60_000 }, () => {
    const up = act('lost:circle:a');
    const silent = (n: number) => printed(record(day(n), { verdict: 'INDETERMINATE', unread: ['circle'], actions: [up] }));
    const keys = (says: string): string[] => { run(says); return jsonl('records.jsonl').at(-1).actions.map((a: Action) => a.key); };
    expect(keys(silent(1))).toEqual([up.key]);
    expect(keys('')).toEqual([up.key]);
    expect(keys(silent(3))).toEqual([up.key, 'incomplete']);
    expect(keys('')).toEqual([up.key, 'incomplete']);
    expect(jsonl('records.jsonl').at(-2).actions.at(-1).say).toMatch(/no answer from circle\..*paid-channels-report\.log/);
    expect(keys(printed(record(day(5))))).toEqual([]);
    expect(keys('')).toEqual([]);
    expect(jsonl('results.jsonl').map((r) => r.metrics.actions.length)).toEqual([1, 1, 2, 2, 0, 0]);
  });

  it('sends what happened and what to do, an item a line', { timeout: 60_000 }, () => {
    run(printed(record(day(1), { actions: [act('lost:coinbase:a', 'Coinbase no longer lists a. One paid call brings it back.'), act('lost:okx:b', '')] })));
    const [call, ...body] = read('sent').trimEnd().split('\n');
    expect(call).toBe(`CALL ${ALERT} CRITICAL_PERSISTENT - KEYS=[lost:coinbase:a lost:okx:b]`);
    expect(body[0]).toBe(`🛑 ${ALERT}`);
    expect(body.filter((l) => l.startsWith('- '))).toEqual(['- Coinbase no longer lists a. One paid call brings it back.', '- lost:okx:b']);
    expect(body.at(-1)).toBe('Log: /var/log/paid-channels-report.log on signal-1');
  });

  it('a page never outgrows what Telegram takes, and says how many items it leaves out', { timeout: 60_000 }, () => {
    const many = Array.from({ length: 200 }, (_, n) => act(`lost:circle:tool_${n}`, `Circle no longer lists tool_${n}. Ask Circle to list it.`));
    run(printed(record(day(1), { actions: many })));
    const body = read('sent').slice(read('sent').indexOf('\n') + 1);
    expect(body.length).toBeLessThan(3_100);
    const shown = body.split('\n').filter((l) => l.startsWith('- Circle')).length;
    expect(shown).toBeGreaterThan(30);
    expect(body).toContain(`\n- and ${200 - shown} more\n`);
  });

  it('the fullest record the script can print still goes into the shared file, with the item the wrapper adds', { timeout: 60_000 }, () => {
    const full = record(day(3), { verdict: 'INDETERMINATE', unread: ['circle'], actions: [act('lost:circle:a')] });
    full.gaps = ['x'.repeat(7_500 - Buffer.byteLength(JSON.stringify(full)) - 2)];
    expect(Buffer.byteLength(JSON.stringify(full))).toBe(7_500);
    const silent = record(day(1), { verdict: 'INDETERMINATE' });
    history(silent, silent);
    run(printed(full));
    expect(jsonl('results.jsonl')[0].metrics).toMatchObject({ gaps: full.gaps, actions: [{ key: 'lost:circle:a' }, { key: 'incomplete' }] });
  });

  it('reads a record whose text holds an odd line end, after a line that was cut short', { timeout: 60_000 }, () => {
    writeFileSync(at('records.jsonl'), `${JSON.stringify(record(day(1)))}\n{"v":1,"at":"20`);
    const today = record(day(3), { gaps: ['a\u2028b\u2029c\u0085d'] });
    expect(run(printed(today)).status).toBe(0);
    const lines = read('records.jsonl').split('\n');
    expect(lines).toHaveLength(4);
    expect(JSON.parse(lines[2]!)).toEqual(today);
  });

  it('a results file or a sender that fails is said, and changes no verdict', { timeout: 60_000 }, () => {
    const today = printed(record(day(1), { actions: [act('lost:circle:a')] }));
    const noModule = run(today, { PAID_CHANNELS_RESULT_LOG_DIR: dir });
    expect(noModule.lines.join('\n')).toContain('CANARY_RESULT_LOG_FAILED=');
    const noFile = run(today, { CANARY_RESULT_LOG_PATH: dir });
    expect(noFile.lines.join('\n')).toContain('CANARY_RESULT_LOG_FAILED=');
    expect(read('sent').match(/^CALL /gm)).toHaveLength(2);
    const noSender = run(today, { PAID_CHANNELS_SEND: at('nowhere') });
    stub('fails.sh', 'exit 1');
    const badSender = run(today, { PAID_CHANNELS_SEND: at('fails.sh') });
    for (const { lines } of [noSender, badSender]) expect(lines.join('\n')).toContain('ESCALATE_UNSENT');
    for (const { status, lines } of [noModule, noFile, noSender, badSender]) expect([status, lines.at(-1)]).toEqual([0, 'PAID_CHANNELS_REPORT_VERDICT=PASS']);
  });

  it('a record that cannot be kept is no PASS, and is sent all the same', { timeout: 60_000 }, () => {
    const { status, lines } = run(printed(record(day(1), { actions: [act('lost:circle:a')] })), { PAID_CHANNELS_RECORDS: dir });
    expect([status, lines.at(-1)]).toEqual([3, 'PAID_CHANNELS_REPORT_VERDICT=INDETERMINATE']);
    expect(jsonl('results.jsonl')).toMatchObject([{ verdict: 'INDETERMINATE', exit_code: 3, metrics: { verdict: 'PASS' } }]);
    expect(read('sent')).toContain('KEYS=[lost:circle:a]');
  });

  it('a wrapper that cannot work says why, and clears no alert', { timeout: 60_000 }, () => {
    mkdirSync(at('bin'), { recursive: true });
    for (const [broken, why] of [['mktemp', 'no temp folder'], ['python3', 'no record could be made, so nobody is paged']] as const) {
      stub(`bin/${broken}`, 'exit 1');
      const { status, lines } = run(printed(record(day(1))));
      expect([status, ...lines.slice(-2)]).toEqual([3, `[paid-channels-report] ${why}`, 'PAID_CHANNELS_REPORT_VERDICT=INDETERMINATE']);
      expect(read('sent'), broken).toBe('');
      rmSync(at(`bin/${broken}`));
    }
  });
});

describe('the alert, in the real sender with its own registry row', () => {
  const messages = (): string[] => read('messages').split('\0').slice(0, -1);
  /** One day's run: its keys, or a run that gave no record. The last message is a day older than at the run before. */
  function on(n: number, keys: string[] | 'no record'): number {
    writeFileSync(at('telegram.env'), 'TELEGRAM_BOT_TOKEN=test\nTELEGRAM_CHAT_ID=0\n');
    writeFileSync(at('status.md'), '');
    stub('curl', `for a in "$@"; do case "$a" in text=*) printf '%s\\0' "\${a#text=}" >> "${dir}/messages" ;; esac; done; printf 200`);
    const sentAt = at(`state/${ALERT}-last-fired-at`);
    if (existsSync(sentAt)) writeFileSync(sentAt, `${Number(readFileSync(sentAt, 'utf8')) - 86_400}\n`);
    const { lines } = run(keys === 'no record' ? '' : printed(record(day(n), { actions: keys.map((key) => act(key)) })), {
      PAID_CHANNELS_SEND: join(MONITORING, 'send_telegram.sh'), ALERT_REGISTRY_PATH: join(MONITORING, 'alert-registry.json'),
      ALERT_WRAPPER_LOG: at('sender.log'), ALERT_WRAPPER_STATE_DIR: at('state'), ALERT_WRAPPER_ENV: at('telegram.env'),
      ALERT_WRAPPER_CURL: at('curl'), ALERT_WRAPPER_TODAY: day(n).slice(0, 10), STATUS_MD_PATH: at('status.md'),
    });
    expect(lines.join('\n')).not.toContain('ESCALATE_UNSENT');
    return messages().length;
  }

  it('sends a new item once, an open one not again, and one that came back once more', { timeout: 120_000 }, () => {
    expect(on(1, [])).toBe(0);
    expect(on(2, ['lost:coinbase:a'])).toBe(1);
    expect(on(3, ['lost:coinbase:a'])).toBe(1);
    expect(on(4, 'no record')).toBe(1);
    expect(on(5, ['lost:coinbase:a', 'unrecorded:base-usdc'])).toBe(2);
    expect(on(6, ['lost:coinbase:a'])).toBe(2);
    expect(on(7, [])).toBe(2);
    expect(existsSync(at(`state/${ALERT}.ack.json`))).toBe(false);
    expect(on(8, ['lost:coinbase:a'])).toBe(3);
    expect(messages()[0]).toMatch(/^NEW: lost:coinbase:a\b/);
    expect(messages()[0]).toContain('\n- Do lost:coinbase:a.\n');
    expect(messages()[1]).toMatch(/^NEW: unrecorded:base-usdc · still present \(acknowledged\): 1 key\n/);
    expect(messages()[2]).toMatch(/^NEW: lost:coinbase:a\b/);
  });

  it('takes every kind of key the report has', { timeout: 60_000 }, () => {
    const keys = ['lost:okx:a_b', 'refused:coinbase:a', 'text:okx:a', 'ledger:op-gateway-usdc', 'unrecorded:xlayer-usdt0', 'incomplete'];
    expect(on(1, keys)).toBe(1);
    expect(on(2, keys)).toBe(1);
    expect(JSON.parse(read(`state/${ALERT}.ack.json`)).keys.sort()).toEqual([...keys].sort());
  });
});

/** The vault file holds every canary's lines; ours carry the record as `metrics`. */
const line = (metrics: PaidChannelsRecord | Record<string, unknown>, canary = 'paid-channels-report'): string =>
  JSON.stringify({ at: metrics.at, host: 'signal-1', canary, verdict: 'PASS', exit_code: 0, metrics });

describe('the vault page', () => {
  function draw(now: string, lines?: string[]) {
    if (lines) writeFileSync(at('results.jsonl'), lines.map((l) => `${l}\n`).join(''));
    const { status, stdout } = spawnSync('node', [join(ROOT, 'ops/scripts/paid-channels-page.mjs'), '--results', at('results.jsonl'), '--out', at('page.md'), '--now', now], { encoding: 'utf8', env: clean });
    return { status, verdict: stdout.trimEnd().split('\n').at(-1)!.replace('PAID_CHANNELS_PAGE_VERDICT=', ''), stdout, page: read('page.md') };
  }
  const rows = (page: string, heading: string): string[][] => page.split(`\n## ${heading}\n`)[1]!.split('\n## ')[0]!
    .split('\n').filter((l) => l.startsWith('|')).slice(2).map((l) => l.split('|').slice(1, -1).map((cell) => cell.trim()));

  it('shows the newest record in full', { timeout: 60_000 }, () => {
    const newest = record(day(20), {
      verdict: 'FAIL', actions: [act('lost:coinbase:a', 'Coinbase no longer lists a.'), act('lost:okx:b', '')],
      gaps: ['Circle does not list a.', `No answer from circle: Unexpected token '<', "\n\n<!DOCTYPE "... is not valid JSON.`],
      ledger: { corrected: 2, added: { 'base-usdc': 1 }, left: [{ rail: 'xlayer-usdt0', names: ['EXTRA'] }] },
      coinbase: {
        get_trade_signal: { listed: true, in_search: false, text: 'stale', price_ok: false, paid_days_ago: 40, checker: 'refused' },
        pre_trade_check: { listed: false, in_search: false, text: 'none', price_ok: null, paid_days_ago: null, checker: 'valid' },
        scan_x: { listed: true, in_search: true, text: 'none', price_ok: true, paid_days_ago: 0, checker: 'valid' },
      },
      circle: { get_trade_signal: { listed: false }, pre_trade_check: { listed: true } },
      okx: { get_trade_call: { listed: true, differs: ['name', 'price', 'text'] }, scan_x: { listed: false, differs: null } },
    });
    // The lines of the file are in no certain order, and not all hold a record that this page can read.
    const others = ['not json', line({ ...newest, at: day(22) }, 'other'), line({ v: 2, at: day(22) }), '{"canary":"paid-channels-report"}'];
    const { status, verdict, page } = draw(day(21), [line(newest), line(record(day(19))), ...others]);
    expect([status, verdict]).toEqual([0, 'PASS']);
    expect(page).toContain('\n**2027-01-20 07:43 UTC: FAIL.**\n');
    expect(page).toContain('- Coinbase no longer lists a.\n- lost:okx:b\n');
    expect(page).toContain(`- Circle does not list a.\n- No answer from circle: Unexpected token '<', " <!DOCTYPE "... is not valid JSON.\n`);
    expect(page).toContain('Payments table: 2 corrected and 1 added by this run. The table still differs from okx.ai (EXTRA).');
    expect(rows(page, 'Paid calls')).toEqual([
      ['Coinbase', 'all tools', '3 ($0.06)', '4 ($0.08)', '6 ($0.12)', '1 ($0.02)', '1 ($0.02)', '2 ($0.04)'],
      ['', 'get_trade_call', '2 ($0.04)', '3 ($0.06)', '5 ($0.10)', '1 ($0.02)', '1 ($0.02)', '2 ($0.04)'],
      ['', 'pre_trade_check', '1 ($0.02)', '1 ($0.02)', '1 ($0.02)', '0', '0', '0'],
      ['Circle', 'all tools', '0', '0', '0', '0', '0', '0'],
      ['okx.ai', 'all tools', '0', '0', '7 ($0.14)', '0', '0', '0'],
      ['', 'no tool named', '0', '0', '7 ($0.14)', '0', '0', '0'],
    ]);
    expect(rows(page, 'Listings')).toEqual([
      ['get_trade_signal', 'listed, not in search, old text, wrong price, refused by the checker, last paid 40 days ago', 'not listed', '–'],
      ['pre_trade_check', 'not listed', 'listed', '–'],
      ['scan_x', 'listed, in search, no text, last paid 0 days ago', '–', 'not listed'],
      ['get_trade_call', '–', '–', 'listed, other name, other price, other text'],
    ]);
    expect(page).toContain('get_trade_call and get_trade_signal are two names of one tool.');
  });

  it('draws the okx.ai part of a record from before our records were compared as it did then', { timeout: 60_000 }, () => {
    const okx = {
      a: { listed: true, price_ok: true, missing: [] }, b: { listed: true, price_ok: false, missing: ['coin', 'timeframe'] },
      c: { listed: true, price_ok: null, missing: [] }, d: { listed: false, price_ok: null, missing: null },
    } as unknown as PaidChannelsRecord['okx'];
    const { verdict, page } = draw(day(2), [line(record(day(2), { coinbase: {}, circle: {}, okx }))]);
    expect(verdict).toBe('PASS');
    expect(rows(page, 'Listings')).toEqual([
      ['a', '–', '–', 'listed'], ['b', '–', '–', 'listed, wrong price, text leaves out coin, timeframe'],
      ['c', '–', '–', 'listed'], ['d', '–', '–', 'not listed'],
    ]);
    expect(rows(page, 'By week')[0]!.at(-2)).toBe('3 of 4');
  });

  it('has a row for each ISO week, the newest first, and a second run changes no byte', { timeout: 60_000 }, () => {
    const calls = (n: number) => ({ 'base-usdc': { a: { d7: [1, 0.02, n, n / 50], d30: [0, 0, 0, 0], all: [0, 0, 0, 0] } }, 'op-gateway-usdc': null }) as PaidChannelsRecord['paid'];
    // Monday 28 December 2026 to Sunday 17 January 2027: the last week of 2026 and the first two of 2027.
    const days = Array.from({ length: 21 }, (_, i) => record(day(i - 3), { paid: calls(i) }));
    days[2]!.verdict = 'INDETERMINATE';
    const first = draw(day(17), days.map((r) => line(r)));
    expect([first.status, first.verdict]).toEqual([0, 'PASS']);
    expect(first.page).toContain('\n## To do\n\nNothing.\n\n## Not as it should be\n\nNothing.\n\n');
    expect(rows(first.page, 'By week')).toEqual([
      ['2027-W02', '7 PASS', '20 ($0.40), ours 1 ($0.02)', 'no answer', '1 of 1', '1 of 1', '1 of 1', '0'],
      ['2027-W01', '7 PASS', '13 ($0.26), ours 1 ($0.02)', 'no answer', '1 of 1', '1 of 1', '1 of 1', '0'],
      ['2026-W53', '6 PASS, 1 INDETERMINATE', '6 ($0.12), ours 1 ($0.02)', 'no answer', '1 of 1', '1 of 1', '1 of 1', '0'],
    ]);
    const { mtimeMs, ino } = statSync(at('page.md'));
    const second = draw(day(18));
    expect(second.page).toBe(first.page);
    expect(statSync(at('page.md'))).toMatchObject({ mtimeMs, ino });
  });

  it('a week shows its last record that has figures, and one that has none says so', { timeout: 60_000 }, () => {
    const none = (n: number) => ({ v: 1, at: day(n), verdict: 'INDETERMINATE', unread: ['the app'], actions: [act('lost:circle:a')] });
    const review = record(day(5), { okx_state: 'review', okx: { get_trade_call: { listed: false, differs: null } } });
    const absent = record(day(-2), { okx_state: 'absent', okx: { get_trade_call: { listed: false, differs: null } } });
    const { verdict, page } = draw(day(14), [none(13), none(6), review, absent].map((r) => line(r)));
    expect(verdict).toBe('PASS');
    expect(page).toContain('**2027-01-13 07:43 UTC: INDETERMINATE.** No answer from the app.\n');
    expect(page).toContain('- Do lost:circle:a.\n');
    expect(page).not.toMatch(/undefined|NaN|null|\[object/);
    expect(rows(page, 'By week')).toEqual([
      ['2027-W02', '1 INDETERMINATE', 'no answer', 'no answer', 'no answer', 'no answer', 'no answer', 'no answer', '1'],
      ['2027-W01', '1 PASS, 1 INDETERMINATE', '3 ($0.06), ours 1 ($0.02)', '0', '0', '1 of 1', '1 of 1', 'in review', '0'],
      ['2026-W53', '1 PASS', '3 ($0.06), ours 1 ($0.02)', '0', '0', '1 of 1', '1 of 1', 'no page', '0'],
    ]);
  });

  it('needs no edit for a new channel or a new tool', { timeout: 60_000 }, () => {
    const paid = { 'sol-usdc': { new_tool: { d7: [0, 0, 1, 0.005], d30: [0, 0, 1, 0.005], all: [0, 0, 1, 0.005] } } } as PaidChannelsRecord['paid'];
    const ledger = { corrected: 0, added: {}, left: null };
    const { page } = draw(day(2), [line(record(day(2), { paid, ledger, okx: { new_tool: { listed: true, differs: [] } } }))]);
    expect(rows(page, 'Paid calls')).toContainEqual(['', 'new_tool', '1 ($0.005)', '1 ($0.005)', '1 ($0.005)', '0', '0', '0']);
    expect(rows(page, 'Paid calls')[0]![0]).toBe('sol-usdc');
    expect(rows(page, 'Listings').map(([tool]) => tool)).toContain('new_tool');
    expect(page).toContain('It was not compared with every channel.');
    expect(page).not.toContain('two names of one tool');
  });

  it('a record of two days ago is INDETERMINATE, and the page says how old it is', { timeout: 60_000 }, () => {
    const only = [line(record('2027-01-10T07:43:00.000Z'))];
    expect(draw('2027-01-12T07:42:59.999Z', only)).toMatchObject({ status: 0, verdict: 'PASS', page: expect.not.stringContaining('days old') });
    expect(draw('2027-01-12T07:43:00.000Z')).toMatchObject({ status: 3, verdict: 'INDETERMINATE', page: expect.stringContaining('This report is 2 days old.') });
    const later = draw('2027-01-15T07:42:00.000Z');
    expect(later).toMatchObject({ verdict: 'INDETERMINATE', page: expect.stringContaining('This report is 4 days old.') });
    expect(draw('2027-01-15T07:42:59.000Z').page).toBe(later.page);
  });

  it('without a record the page says so; without the results file it is left alone; a page that cannot be written is a FAIL', { timeout: 60_000 }, () => {
    expect(draw(day(1), [line(record(day(1)), 'other')])).toMatchObject({ status: 3, verdict: 'INDETERMINATE', page: expect.stringContaining('No report yet.') });
    rmSync(at('results.jsonl'));
    writeFileSync(at('page.md'), 'as it was');
    expect(draw(day(1))).toMatchObject({ status: 3, verdict: 'INDETERMINATE', page: 'as it was' });
    rmSync(at('page.md'));
    mkdirSync(at('page.md/full'), { recursive: true });
    writeFileSync(at('results.jsonl'), `${line(record(day(1)))}\n`);
    const { status, stdout } = spawnSync('node', [join(ROOT, 'ops/scripts/paid-channels-page.mjs'), '--results', at('results.jsonl'), '--out', at('page.md'), '--now', day(1)], { encoding: 'utf8', env: clean });
    expect([status, stdout.trimEnd().split('\n').at(-1)]).toEqual([1, 'PAID_CHANNELS_PAGE_VERDICT=FAIL']);
  });
});

describe('the sync of the results draws the page', () => {
  /** The real sync on a vault in the temp folder. The hosts' results file is `host.jsonl`. */
  function sync(mode: string) {
    mkdirSync(at('vault/Claude files'), { recursive: true });
    stub('scp', `for to in "$@"; do :; done; case "$to" in *@*) ;; *) cp "${dir}/host.jsonl" "$to" ;; esac`);
    stub('mirror.sh', 'echo PREREG_MIRROR_VERDICT=PASS');
    const { status, stdout } = spawnSync('bash', [join(ROOT, 'ops/scripts/monitoring-results-sync.sh'), mode], {
      encoding: 'utf8',
      env: {
        ...clean, SYSTEM_MAP_PATH: at('vault/system-map.md'), MONITORING_SYNC_SCP: at('scp'), MONITORING_SYNC_SSH: '/usr/bin/false',
        MONITORING_SYNC_WAVE_HISTORY_BUILDER: at('none'), MONITORING_SYNC_PREREG_MIRROR: at('mirror.sh'),
      },
    });
    return { status, stdout, page: read('vault/Claude files/paid-channels-report.md') };
  }
  const ago = (hours: number): string => new Date(Date.now() - hours * 60 * 60_000).toISOString();

  it('from the records it has just pulled', { timeout: 60_000 }, () => {
    const now = ago(1);
    writeFileSync(at('host.jsonl'), `${line(record(now))}\n`);
    const { stdout, page } = sync('both');
    expect(stdout).toContain('  page: PAID_CHANNELS_PAGE_VERDICT=PASS\n');
    expect(page).toContain(now.slice(0, 16).replace('T', ' '));
  });

  it('by itself with `page`, whose verdict it passes on', { timeout: 60_000 }, () => {
    mkdirSync(at('vault/Claude files'), { recursive: true });
    writeFileSync(at('vault/Claude files/canary-results.jsonl'), `${line(record(ago(1)))}\n`);
    expect(sync('page')).toMatchObject({ status: 0, stdout: expect.stringMatching(/^MONITORING_RESULTS_SYNC_VERDICT=PASS$/m) });
    writeFileSync(at('vault/Claude files/canary-results.jsonl'), `${line(record(ago(72)))}\n`);
    expect(sync('page')).toMatchObject({ status: 3, stdout: expect.stringMatching(/^MONITORING_RESULTS_SYNC_VERDICT=INDETERMINATE$/m) });
  });
});
