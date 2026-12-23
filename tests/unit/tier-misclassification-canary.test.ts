/**
 * OPS-ASSET-CLASS-TOTALITY-W4 CH2 — the daily listing canary: who hears of a finding, and how often.
 *  1. its own self-test (each paging rule, with the real pager and a fake transport), here so that CI and the push gate run it;
 *  2. what only the repo can show: the judge's real lines, thirty days in a row.
 * What counts as a finding is the judge's: tests/unit/listing-truth-check.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAssetClassSnapshot, venueRecord } from '../../src/lib/asset-class-detection.js';
import { evaluateTotality, type ListingRead } from '../../src/scripts/asset-class-totality.js';

const OPS = join(__dirname, '..', '..', 'ops', 'monitoring');
const SCRIPT = join(OPS, 'tier-misclassification-canary.sh');
const ALERT = 'OPS_TIER_MISCLASSIFICATION';
/** What the alert's registry row has to declare for the pager to page on change. */
const ROW = { alert_id: ALERT, page_on: 'change', page_on_change: { review_by: '2027-06-30', decided_by: 'test', decided_at: '2026-12-23', reason: 'test' } };

describe('tier-misclassification-canary.sh --self-test', () => {
  // ~90 runs of the canary, each with the real pager: ~25 s alone.
  it('passes, two-way, with its vacuity floor met', { timeout: 240_000 }, () => {
    const { stdout } = spawnSync('bash', [SCRIPT, '--self-test'], { encoding: 'utf8' });
    expect(stdout.match(/^SELF_TEST_VERDICT=\w+/m)?.[0], stdout.split('\n').filter((l) => l.includes('FAIL')).join('\n')).toBe('SELF_TEST_VERDICT=PASS');
    expect(Number(stdout.match(/SELF_TEST_VERDICT=PASS — (\d+) assertions/)?.[1])).toBeGreaterThanOrEqual(105);
  });

  it('asks nobody for a row in a table any more', () => {
    expect(readFileSync(SCRIPT, 'utf8')).not.toMatch(/unmapped/i);
  });
});

describe('the judge’s own lines, through the canary and the real pager', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tier-canary-'));
    writeFileSync(join(dir, 'docker'), `#!/usr/bin/env bash\nif [ "$1" = inspect ]; then echo true; else cat "${dir}/judge.out"; fi\n`, { mode: 0o755 });
    writeFileSync(join(dir, 'curl'), `#!/usr/bin/env bash\nfor a in "$@"; do case "$a" in text=*) printf '%s\\0' "\${a#text=}" >> "${dir}/pages" ;; esac; done\nprintf 200\n`, { mode: 0o755 });
    writeFileSync(join(dir, 'env'), 'TELEGRAM_BOT_TOKEN=test\nTELEGRAM_CHAT_ID=0\n');
    writeFileSync(join(dir, 'status.md'), '');
    writeFileSync(join(dir, 'registry.json'), JSON.stringify({ alerts: [ROW] }));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const clean = { PATH: process.env.PATH, HOME: process.env.HOME };
  /** One scheduled run on that day, its last page a day old. */
  function run(day: string, lines: readonly string[], env: Record<string, string> = {}): string {
    writeFileSync(join(dir, 'judge.out'), `${lines.join('\n')}\n`);
    const marker = join(dir, 'state', `${ALERT}-last-fired-at`);
    if (existsSync(marker)) writeFileSync(marker, `${Number(readFileSync(marker, 'utf8')) - 86_400}\n`);
    return spawnSync('bash', [SCRIPT], { encoding: 'utf8', env: { ...clean,
      TIER_CANARY_DOCKER: join(dir, 'docker'), TIER_CANARY_SEND: join(OPS, 'send_telegram.sh'), TIER_CANARY_LOG: join(dir, 'log'),
      TIER_CANARY_STATE: join(dir, 'canary-state.json'), TIER_CANARY_OWN_LOG: join(dir, 'own.jsonl'), TIER_CANARY_RESULT_LOG_DIR: OPS,
      CANARY_RESULT_LOG_PATH: join(dir, 'shared.jsonl'), TIER_CANARY_NOW: `${day}T13:23:05Z`,
      ALERT_WRAPPER_LOG: join(dir, 'pager.log'), ALERT_WRAPPER_STATE_DIR: join(dir, 'state'), ALERT_WRAPPER_ENV: join(dir, 'env'),
      ALERT_REGISTRY_PATH: join(dir, 'registry.json'), ALERT_WRAPPER_CURL: join(dir, 'curl'), ALERT_WRAPPER_TODAY: day,
      STATUS_MD_PATH: join(dir, 'status.md'), ...env } }).stdout;
  }
  const pages = () => (existsSync(join(dir, 'pages')) ? readFileSync(join(dir, 'pages'), 'utf8').split('\0').slice(0, -1) : []);
  const records = () => readFileSync(join(dir, 'own.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

  const read: ListingRead = { unread: [], refused: [], unreached: [], hl: null };
  /** A day on which these labels, on one coin each, mean nothing to anybody. */
  const judged = (...labels: string[]) => evaluateTotality(buildAssetClassSnapshot({
    OKX: [venueRecord('OKX', 'BTC-USDT-SWAP', '1'), ...labels.map((label, i) => venueRecord('OKX', `FOO${i}-USDT-SWAP`, label))],
  }), 'skip', read).lines;

  it('a finding that stays for 30 days pages on day 1 and on day 8, and again once it was gone', { timeout: 120_000 }, () => {
    const day = (n: number) => new Date(Date.UTC(2026, 11, 25 + n)).toISOString().slice(0, 10);
    const paged: number[] = [];
    for (let n = 1; n <= 33; n++) {
      const before = pages().length;
      run(day(n), n === 31 ? judged() : judged('zz'));
      if (pages().length > before) paged.push(n);
    }
    expect(paged).toEqual([1, 8, 32]);
    const [first, second] = pages();
    expect(first).toMatch(/^NEW: label:OKX:zz · still present/);
    expect(first).toContain("FOO0 on OKX has no known type, so a call carries no session note\nDecide: what OKX's label zz means: ");
    expect(second).toMatch(/^NEW: label:OKX:zz@7d · /);
    expect(second).toContain('label:OKX:zz (open for 7 days; this is the last page about it)');
    expect(records().map((r) => r.verdict)).toEqual([...Array(30).fill('FAIL'), 'PASS', 'FAIL', 'FAIL']);
    expect(records().flatMap((r) => r.metrics.paged)).toEqual(['label:OKX:zz', 'label:OKX:zz@7d', 'label:OKX:zz']);
  });

  it('the pager takes the key of every label, with spaces, quotes or letters that are not Latin', { timeout: 30_000 }, () => {
    const labels = ['zz top', '新股', 'a"b', 'q@7d', 'x'.repeat(200)];
    run('2026-12-26', judged(...labels));
    expect(pages()).toHaveLength(1);
    const { alert_id: alert, keys } = JSON.parse(readFileSync(join(dir, 'state', `${ALERT}.ack.json`), 'utf8'));
    expect(alert).toBe(ALERT);
    expect(keys).toHaveLength(labels.length);
    expect(keys).toEqual(expect.arrayContaining(['label:OKX:zz+20top', 'label:OKX:+E6+96+B0+E8+82+A1']));
    const [{ metrics }] = records();
    expect([...metrics.paged].sort()).toEqual([...keys].sort());
    expect(metrics.labels.map((l: { label: string }) => l.label)).toEqual(labels.map((l) => `OKX|${l}`));
    expect(readFileSync(join(dir, 'pager.log'), 'utf8')).toContain('PAGED_NEW_KEY');
  });

  it('a dry run shows the page and sends, keeps and records nothing', () => {
    const stdout = run('2026-12-26', judged('zz'), { DRY_RUN: '1' });
    expect(stdout).toContain('label:OKX:zz\nFOO0 on OKX has no known type');
    expect(stdout).toMatch(/ASSET_CLASS_TOTALITY_VERDICT=FAIL /);
    for (const file of ['pages', 'canary-state.json', 'own.jsonl', 'shared.jsonl', 'state']) expect(existsSync(join(dir, file)), file).toBe(false);
  });
});
