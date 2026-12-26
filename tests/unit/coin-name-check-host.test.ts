/**
 * coin-name-check-host.test.ts — the host side of the daily name check (OPS-COIN-NAMES-W6 CH4): what the judge is given,
 * what is kept of its answer, and the alert it may send. The real wrapper runs in a temp folder; docker, the journal and
 * Telegram are stubs. How a day is judged is tests/unit/coin-name-check.test.ts.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findingKey } from '../../src/lib/finding-key.js';
import type { CheckRecord } from '../../src/scripts/coin-name-check.js';

const ROOT = resolve(__dirname, '../..');
const MONITORING = join(ROOT, 'ops/monitoring');
const ALERT = 'COIN_NAMES_ACTION';
const HOUR = 3_600_000;

let dir = '';
const at = (name: string): string => join(dir, name);
const read = (name: string): string => (existsSync(at(name)) ? readFileSync(at(name), 'utf8') : '');
const jsonl = (name: string) => read(name).split('\n').filter(Boolean).map((line) => JSON.parse(line));
const stub = (name: string, body: string): void => writeFileSync(at(name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'coin-name-check-'));
  for (const folder of ['bin', 'tmp']) mkdirSync(at(folder));
  writeFileSync(at('journal'), '');
  writeFileSync(at('digest.log'), '');
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

/** 16:24 on the nth of January 2027. */
const day = (n: number): string => new Date(Date.UTC(2027, 0, n, 16, 24)).toISOString();
type Action = CheckRecord['actions'][number];
const act = (key: string, say = `Do ${key}.`): Action => ({ key, say });

/** A day on which all is well. The figures are made up. */
const record = (on: string, change: Partial<CheckRecord> = {}): CheckRecord => ({
  v: 1, at: on, verdict: 'PASS', unread: [], codes_sent: 0, out_of_reach: 0, wrong_asset: 0, twice: 0, excused: 1, paused: 0, renamed: 0,
  of: { listed: 30, trading: 30, named: 30, reached: 30, compared: 30, webhooks: 0, bot: 1, page: 7 },
  nameless: [], off: [], actions: [], found: { codes_sent: [], out_of_reach: [], wrong_asset: [], twice: [], excused: ['BINANCE|CATUSDT CATSTOCK'], renamed: [] }, cut: {},
  ...change,
});
const printed = (r: CheckRecord): string =>
  `[coin-name-check] codes_sent 0\nCOIN_NAME_CHECK_RECORD=${JSON.stringify(r)}\nCOIN_NAME_CHECK_VERDICT=${r.verdict}\n`;
const history = (...records: unknown[]): void => writeFileSync(at('records.jsonl'), records.map((r) => `${JSON.stringify(r)}\n`).join(''));

/** One run, in which the judge prints `says` and then does `end`. */
function run(says: string | Buffer, env: Record<string, string> = {}, end = 'exit 0') {
  writeFileSync(at('out'), says);
  stub('bin/docker', `echo "$*" >> "${dir}/docker.log"; cat > "${dir}/stdin"; cat "${dir}/out"; ${end}`);
  if (!existsSync(at('journalctl'))) stub('journalctl', `echo "$*" >> "${dir}/journalctl.log"; cat "${dir}/journal"`);
  stub('send.sh', `{ echo "CALL $* KEYS=[\${ALERT_KEYS:-}]"; [ "$1" = --clear ] || cat; } >> "${dir}/sent"`);
  const { status, stdout } = spawnSync('bash', [join(ROOT, 'ops/cron/coin-name-check.sh')], {
    encoding: 'utf8',
    env: {
      PATH: `${at('bin')}:${process.env.PATH}`, HOME: process.env.HOME, TMPDIR: at('tmp'),
      COIN_NAME_CHECK_RECORDS: at('records.jsonl'), COIN_NAME_CHECK_RESULT_LOG_DIR: MONITORING, COIN_NAME_CHECK_SEND: at('send.sh'),
      COIN_NAME_CHECK_JOURNALCTL: at('journalctl'), COIN_NAME_CHECK_DIGEST_LOG: at('digest.log'), CANARY_RESULT_LOG_PATH: at('results.jsonl'), ...env,
    },
  });
  expect(readdirSync(at('tmp'))).toEqual([]);
  return { status, lines: stdout.trimEnd().split('\n') };
}
const given = (): { last: unknown; bot: string[] | null } => JSON.parse(read('stdin'));

describe('what the judge is given', () => {
  const shown = (unnamed: string[] = []): string => `{"event": "coin_names_shown", "shown": 4, "unnamed": ${JSON.stringify(unnamed)}, "unnamed_more": 0}`;
  const stamp = (hoursAgo: number): string => new Date(Date.now() - hoursAgo * HOUR).toISOString().slice(0, 19).replace('T', ' ');
  const inJournal = (unnamed: string[] = []): string => `${stamp(1)},321 INFO algovault_bot.coin_names ${shown(unnamed)}`;
  const inDigest = (hoursAgo: number, unnamed: string[]): string => `[${stamp(hoursAgo)},934] INFO algovault_bot.coin_names: ${shown(unnamed)}`;

  it('the last good record, and a day of the bot\'s lines from the journal and from the digest\'s log', { timeout: 60_000 }, () => {
    const lines = [inJournal(), inJournal(['牛来'])];
    writeFileSync(at('journal'), [lines[0], 'INFO httpx: HTTP Request', lines[1], ''].join('\n'));
    const today = inDigest(4, ['A']);
    writeFileSync(at('digest.log'), [inDigest(25, ['OLD']), '[daily-digest] starting', today, '{"status": "sent"}', ''].join('\n'));
    const last = record(day(2), { nameless: [['BITGET|哈基米USDT', '2026-12-28']] });
    history(record(day(1)), last);
    run(printed(record(day(3))));
    expect(given()).toEqual({ last, bot: [...lines, today] });
    expect(read('docker.log')).toBe('exec -i crypto-quant-signal-mcp-mcp-server-1 node /app/dist/scripts/coin-name-check.js --check\n');
    const [, since] = /^-u algovault-bot\* --since @(\d+) -o cat --no-pager -q\n$/.exec(read('journalctl.log'))!;
    expect(Math.abs(Date.now() - 24 * HOUR - Number(since) * 1000)).toBeLessThan(60_000);
  });

  it('null for what isn\'t there', { timeout: 60_000 }, () => {
    writeFileSync(at('journal'), 'INFO httpx: HTTP Request\n');
    const { status } = run(printed(record(day(1))));
    expect([status, given()]).toEqual([0, { last: null, bot: null }]);
  });

  it('null for the bot when one of its two logs can\'t be read', { timeout: 60_000 }, () => {
    writeFileSync(at('journal'), `${inJournal()}\n`);
    const bots = [{ COIN_NAME_CHECK_DIGEST_LOG: at('nowhere') }, { COIN_NAME_CHECK_JOURNALCTL: at('nowhere') }, {}].map((env, i) => {
      if (i === 2) stub('journalctl', `cat "${dir}/journal"; exit 1`);
      const { lines } = run(printed(record(day(1))), env);
      expect(lines.join('\n')).toMatch(/the bot's log: \w+Error/);
      return given().bot;
    });
    expect(bots).toEqual([null, null, null]);
  });

  it('the last record that is one, past a line that was cut short', { timeout: 60_000 }, () => {
    const good = record(day(1), { off: [['GATE|ETH_USDT', 30]] });
    const lines = [good, { ...good, v: 2 }, { ...good, nameless: undefined }, { ...good, verdict: 'FINE' }, [1], null].map((r) => JSON.stringify(r));
    writeFileSync(at('records.jsonl'), `${lines.join('\n')}\n{"v":1,"at":"20`);
    const today = record(day(3), { unread: ['a\u2028b\u0085c'] });
    expect(run(printed(today)).status).toBe(0);
    expect(given().last).toEqual(good);
    expect(JSON.parse(read('records.jsonl').split('\n').at(-2)!)).toEqual(today);
  });
});

describe('what is kept of its answer', () => {
  it('a good record goes into both files, with its verdict and exit code, whatever the judge exits with', { timeout: 60_000 }, () => {
    const days = ([['PASS', 0], ['FAIL', 1], ['INDETERMINATE', 3]] as const).map(([verdict, code], i) => {
      const today = record(day(i + 1), { verdict });
      const { status, lines } = run(printed(today), {}, 'exit 137');
      expect([status, lines.at(-1)]).toEqual([code, `COIN_NAME_CHECK_VERDICT=${verdict}`]);
      expect(lines.filter((line) => line.startsWith('COIN_NAME_CHECK_VERDICT='))).toHaveLength(1);
      return { today, result: { at: expect.any(String), host: 'signal-1', canary: 'coin-name-check', verdict, exit_code: code, metrics: today } };
    });
    expect(jsonl('records.jsonl')).toEqual(days.map(({ today }) => today));
    expect(jsonl('results.jsonl')).toEqual(days.map(({ result }) => result));
    expect(read('sent')).toBe(`CALL --clear ${ALERT} every name is settled KEYS=[]\n`.repeat(3));
  });

  it('a judge that died leaves INDETERMINATE, with what was known', { timeout: 120_000 }, () => {
    const known = { nameless: [['BINGX|NCSKSTXX2USD-USDT', '2026-12-26']], off: [['GATE|ETH_USDT', 30]], actions: [act('twice:GATE|ETH')] } as Partial<CheckRecord>;
    const good = record(day(2));
    const lineOf = (r: object) => `COIN_NAME_CHECK_RECORD=${JSON.stringify(r)}\n`;
    const verdict = 'COIN_NAME_CHECK_VERDICT=PASS\n';
    const runs: Record<string, string | Buffer> = {
      'the container is stopped': '',
      'no verdict line': lineOf(good),
      'something after the verdict': `${printed(good)}Killed\n`,
      'an unknown verdict': `${lineOf({ ...good, verdict: 'FINE' })}COIN_NAME_CHECK_VERDICT=FINE\n`,
      'the verdict of another record': `${lineOf({ ...good, verdict: 'FAIL' })}${verdict}`,
      'no record': verdict,
      'two records': `${lineOf(good)}${printed(good)}`,
      'a line cut off': `COIN_NAME_CHECK_RECORD={"v":1\n${verdict}`,
      'an end inside a character': Buffer.from('  gap · ').subarray(0, 7),
      'a record of another form': `${lineOf({ ...good, v: 2 })}${verdict}`,
      'a record that is no object': `COIN_NAME_CHECK_RECORD=[1]\n${verdict}`,
      'a record without its lists': `${lineOf({ ...good, off: undefined })}${verdict}`,
    };
    for (const [what, says] of Object.entries(runs)) {
      history(record(day(1), known));
      const { status, lines } = run(says, {}, 'exit 1');
      expect([status, lines.at(-1)], what).toEqual([3, 'COIN_NAME_CHECK_VERDICT=INDETERMINATE']);
      const none = { v: 1, at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/), verdict: 'INDETERMINATE', unread: ['the app'], ...known };
      expect(jsonl('records.jsonl').slice(1), what).toEqual([none]);
      expect(jsonl('results.jsonl').at(-1), what).toMatchObject({ verdict: 'INDETERMINATE', exit_code: 3, metrics: none });
    }
    // The next day's judge gets it back from that record.
    run(printed(good));
    expect(given().last).toMatchObject(known);
  });

  it('a judge that never ends is stopped after 16 minutes, and leaves INDETERMINATE too', { timeout: 60_000 }, () => {
    const known = { nameless: [['BINGX|NCSKSTXX2USD-USDT', '2026-12-26']], off: [], actions: [act('twice:GATE|ETH')] } as Partial<CheckRecord>;
    history(record(day(1), known));
    const from = Date.now();
    const { status, lines } = run('[coin-name-check] asks\n', { COIN_NAME_CHECK_LIMIT: '1' }, `trap '' TERM; while :; do sleep 0.1; [ $SECONDS -lt 30 ] || exit; done`);
    expect(Date.now() - from).toBeLessThan(15_000);
    expect([status, lines.at(-1)]).toEqual([3, 'COIN_NAME_CHECK_VERDICT=INDETERMINATE']);
    expect(jsonl('records.jsonl').at(-1)).toMatchObject({ verdict: 'INDETERMINATE', unread: ['the app'], ...known });
    stub('bin/timeout', `echo "$*" > "${dir}/timeout.log"; shift 3; exec "$@"`);
    expect(run(printed(record(day(2)))).status).toBe(0);
    expect(read('timeout.log')).toMatch(/^-s KILL 16m docker exec -i /);
  });

  it('the fullest record the judge can print still goes into the shared file', { timeout: 60_000 }, () => {
    const full = record(day(1), { verdict: 'INDETERMINATE' });
    full.unread = ['x'.repeat(7_900 - JSON.stringify(full).length - 2)];
    expect(JSON.stringify(full)).toHaveLength(7_900);
    run(printed(full));
    expect(jsonl('results.jsonl')[0].metrics).toEqual(full);
  });

  it('a results file or a sender that fails is said, and changes no verdict', { timeout: 60_000 }, () => {
    const today = printed(record(day(1), { actions: [act('twice:GATE|ETH')] }));
    const noModule = run(today, { COIN_NAME_CHECK_RESULT_LOG_DIR: dir });
    const noFile = run(today, { CANARY_RESULT_LOG_PATH: dir });
    for (const { lines } of [noModule, noFile]) expect(lines.join('\n')).toContain('CANARY_RESULT_LOG_FAILED=');
    expect(read('sent').match(/^CALL /gm)).toHaveLength(2);
    const noSender = run(today, { COIN_NAME_CHECK_SEND: at('nowhere') });
    expect(noSender.lines.join('\n')).toContain('ESCALATE_UNSENT');
    for (const { status, lines } of [noModule, noFile, noSender]) expect([status, lines.at(-1)]).toEqual([0, 'COIN_NAME_CHECK_VERDICT=PASS']);
  });

  it('a record that cannot be kept is no PASS, and is sent all the same', { timeout: 60_000 }, () => {
    const { status, lines } = run(printed(record(day(1), { actions: [act('twice:GATE|ETH')] })), { COIN_NAME_CHECK_RECORDS: dir });
    expect([status, lines.at(-1)]).toEqual([3, 'COIN_NAME_CHECK_VERDICT=INDETERMINATE']);
    expect(read('sent')).toContain('KEYS=[twice:GATE|ETH]');
  });

  it('a wrapper that cannot work says why, and clears no alert', { timeout: 60_000 }, () => {
    const noRecord = 'no record could be made, so nobody is paged';
    for (const [broken, body, why] of [
      ['mktemp', 'exit 1', 'no temp folder'],
      ['python3', 'exit 1', noRecord],
      ['python3', `[ ! -e "${dir}/docker.log" ] && PATH="\${PATH#*:}" exec python3 "$@"; exit 1`, noRecord], // once the judge has run
    ] as const) {
      stub(`bin/${broken}`, body);
      const { status, lines } = run(printed(record(day(1))));
      expect([status, ...lines.slice(-2)]).toEqual([3, `[coin-name-check] ${why}`, 'COIN_NAME_CHECK_VERDICT=INDETERMINATE']);
      expect(read('sent'), body).toBe('');
      rmSync(at(`bin/${broken}`));
    }
    expect(read('docker.log').trim().split('\n')).toHaveLength(1);
  });
});

describe('the alert, in the real sender with its own registry row (AC 4.1)', () => {
  const messages = (): string[] => read('messages').split('\0').slice(0, -1);
  const NAMELESS = findingKey('nameless', 'BINGX|NCSKSTXX2USD-USDT');
  const TWICE = findingKey('twice', 'GATE|ETH');
  /** One day's run: its keys, or what the judge prints. The last message is a day older than at the run before. */
  function on(n: number, keys: string[] | string): number {
    writeFileSync(at('telegram.env'), 'TELEGRAM_BOT_TOKEN=test\nTELEGRAM_CHAT_ID=0\n');
    writeFileSync(at('status.md'), '');
    stub('curl', `for a in "$@"; do case "$a" in text=*) printf '%s\\0' "\${a#text=}" >> "${dir}/messages" ;; esac; done; printf 200`);
    const sentAt = at(`state/${ALERT}-last-fired-at`);
    if (existsSync(sentAt)) writeFileSync(sentAt, `${Number(readFileSync(sentAt, 'utf8')) - 86_400}\n`);
    const { lines } = run(typeof keys === 'string' ? keys : printed(record(day(n), { actions: keys.map((key) => act(key)) })), {
      COIN_NAME_CHECK_SEND: join(MONITORING, 'send_telegram.sh'), ALERT_REGISTRY_PATH: join(MONITORING, 'alert-registry.json'),
      ALERT_WRAPPER_LOG: at('sender.log'), ALERT_WRAPPER_STATE_DIR: at('state'), ALERT_WRAPPER_ENV: at('telegram.env'),
      ALERT_WRAPPER_CURL: at('curl'), ALERT_WRAPPER_TODAY: day(n).slice(0, 10), STATUS_MD_PATH: at('status.md'),
    });
    expect(lines.join('\n')).not.toContain('ESCALATE_UNSENT');
    return messages().length;
  }

  it('sends a key once, not the next day, and nothing for a judge that died', { timeout: 120_000 }, () => {
    expect(on(1, [])).toBe(0);
    expect(on(2, [NAMELESS])).toBe(1);
    expect(on(3, [NAMELESS])).toBe(1);
    expect(on(4, '')).toBe(1);
    expect(on(5, 'COIN_NAME_CHECK_RECORD={"v":1\n')).toBe(1);
    expect(on(6, [NAMELESS, TWICE])).toBe(2);
    expect(on(7, [NAMELESS])).toBe(2);
    expect(on(8, [])).toBe(2);
    expect(existsSync(at(`state/${ALERT}.ack.json`))).toBe(false);
    expect(on(9, '')).toBe(2);
    expect(messages()[0]).toMatch(/^NEW: nameless:BINGX\|NCSKSTXX2USD-USDT\b/);
    expect(messages()[0]).toContain('\n- Do nameless:BINGX|NCSKSTXX2USD-USDT.\n');
    expect(messages()[1]).toMatch(/^NEW: twice:GATE\|ETH · still present \(acknowledged\): 1 key\n/);
  });

  it('takes the key of any contract', { timeout: 60_000 }, () => {
    const keys = ['BITGET|哈基米USDT', 'WEEX|牛来OLDUSDT', 'HL|xyz:GOLD', 'GATE|B-MONEY_USDT', 'XT|a$b_usdt'].map((id) => findingKey('nameless', id));
    expect(on(1, keys)).toBe(1);
    expect(on(2, keys)).toBe(1);
    expect(JSON.parse(read(`state/${ALERT}.ack.json`)).keys.sort()).toEqual([...keys].sort());
  });

  it('a page never outgrows what Telegram takes, and says how many items it leaves out', { timeout: 60_000 }, () => {
    const many = Array.from({ length: 60 }, (_, n) => act(`nameless:GATE|C${n}_USDT`, `GATE C${n}_USDT trades and has had no usual name. ${'Look it up. '.repeat(12)}`));
    run(printed(record(day(1), { actions: many })));
    const [call, ...body] = read('sent').trimEnd().split('\n');
    expect(call).toMatch(new RegExp(`^CALL ${ALERT} CRITICAL_PERSISTENT - KEYS=\\[nameless:GATE\\|C0_USDT .*C59_USDT\\]$`));
    expect(body[0]).toBe(`🛑 ${ALERT}`);
    expect(body.join('\n').length).toBeLessThan(3_100);
    const shown = body.filter((line) => line.startsWith('- GATE')).length;
    expect(shown).toBeGreaterThan(10);
    expect(body).toContain(`- and ${60 - shown} more`);
    expect(body.at(-1)).toBe('Log: /var/log/coin-name-check.log on signal-1');
  });
});

describe('what is written down about the job', () => {
  const LOCK = 'flock -n /var/lock/algovault-coin-name-check.lock';
  const row = (file: string, list: string) => JSON.parse(readFileSync(join(ROOT, file), 'utf8'))[list].find(({ id }: { id: string }) => id === 'coin-name-check');

  it('says in all three places that no second run starts while one goes on', () => {
    const header = readFileSync(join(ROOT, 'ops/cron/coin-name-check.sh'), 'utf8').split('set -uo pipefail')[0];
    expect(header).toContain(`#   24 16 * * * /usr/bin/${LOCK} /opt/crypto-quant-signal-mcp/ops/cron/coin-name-check.sh >> /var/log/coin-name-check.log 2>&1\n`);
    expect(row('ops/scripts/cron-interlock-registry.json', 'rows').cron).toBe(`24 16 * * * under ${LOCK}`);
    const inventory = row('ops/monitoring/monitoring-inventory.json', 'artifacts');
    expect([inventory.schedule, inventory.notes]).toEqual(['24 16 * * *', expect.stringContaining(LOCK)]);
  });

  it('gives a deploy the longest a run can take: 16 minutes for the judge, one for the journal', () => {
    expect(row('ops/scripts/cron-interlock-registry.json', 'rows').max_runtime_s).toBe(16 * 60 + 60);
  });
});
