/**
 * TG-CHECK-READ-W1 CH2 — the owed read that proves `/check`'s delivery recorder live on its first real answer
 * (`ops/monitoring/owed-read-tg-check-first-answer.py`).
 *
 * Nothing else in CI runs an owed read's self-test, so this file does: judged by its SELF_TEST_VERDICT token, its
 * count pinned to the script's own floor.
 *
 * The second half is the runner's contract as the runner invokes it — `python3 -B <read> --run --now EPOCH`, the
 * anchors on stdin, the auditor and the journal run as children, the two contract lines and the exit code. The
 * auditor (`algovault_bot.check_read --mode first-answer`) and `journalctl` are stood in for by stubs that print what
 * each prints; the read must print booleans only, never a count and never a chat.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const READ = join(ROOT, 'ops/monitoring/owed-read-tg-check-first-answer.py');
const T3 = '2026-12-20T11:47:49Z';
const NOW = 1_797_854_400; // 2026-12-21T12:00:00Z
const CHAT = 7_421_993;

describe('the self-test, run here and judged by its token', () => {
  it('passes, and its count is its own floor', { timeout: 130_000 }, () => {
    const floor = Number(/^_SELF_TEST_MIN_CHECKS = (\d+)$/m.exec(readFileSync(READ, 'utf8'))?.[1]);
    expect(floor, 'the script declares no self-test floor').toBeGreaterThan(0);
    const r = spawnSync('python3', ['-B', READ, '--self-test'], { encoding: 'utf8', timeout: 120_000 });
    const tokens = (r.stdout ?? '').split('\n').filter((l) => l.startsWith('SELF_TEST_VERDICT='));
    expect(tokens, `${r.stdout}\n${r.stderr}`.slice(-3000)).toEqual([`SELF_TEST_VERDICT=PASS — ${floor} checks`]);
    expect(r.status).toBe(0);
  });
});

describe('the runner contract, as the runner invokes it', () => {
  let dir = '';
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'owed-read-tg-check-first-'));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** check_read in first-answer mode: it checks its own argv, then answers `row`. */
  function auditor(name: string, row: 'true' | 'false'): string {
    const path = join(dir, `${name}-auditor.py`);
    writeFileSync(
      path,
      [
        'import sys',
        `assert sys.argv[1:] == ["--mode", "first-answer", "--t3-deploy-at", "${T3}"], sys.argv`,
        'print("mode=first-answer")',
        'print("b_start=2026-12-20T08:15:04Z")',
        `print("t3_deploy_at=${T3}")`,
        `print("check_row_since_t3=${row}")`,
        'print("CHECK_READ_VERDICT=PASS")',
      ].join('\n'),
    );
    return path;
  }

  /** journalctl -o json: one `check_answered` line `ageS` seconds before NOW, or none. */
  function journal(name: string, ageS: number | null): { path: string; marker: string } {
    const marker = join(dir, `${name}.ran`);
    const entry =
      ageS === null
        ? ''
        : JSON.stringify({
            __REALTIME_TIMESTAMP: String((NOW - ageS) * 1_000_000),
            MESSAGE: `INFO algovault_bot.check {"event": "check_answered", "chat_id": ${CHAT}, "coin": "BTC"}`,
          });
    const path = join(dir, `${name}-journal.py`);
    writeFileSync(
      path,
      [
        'import sys',
        `open(${JSON.stringify(marker)}, "w").write(" ".join(sys.argv[1:]))`,
        'assert sys.argv[-1].startswith("--since=@"), sys.argv',
        entry ? `print(${JSON.stringify(entry)})` : '',
      ].join('\n'),
    );
    return { path, marker };
  }

  function read(auditorPath: string, journalPath: string) {
    const r = spawnSync('python3', ['-B', READ, '--run', '--now', String(NOW)], {
      input: JSON.stringify({ t3_deploy_at: T3 }),
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, TG_CHECK_AUDITOR: `python3 -B ${auditorPath}`, TG_CHECK_JOURNAL: `python3 -B ${journalPath}` },
    });
    const lines = (r.stdout ?? '').trim().split('\n');
    expect(lines.map((l) => l.split('=')[0]), `${r.stdout}\n${r.stderr}`).toEqual(['OWED_READ_METRICS', 'OWED_READ_VERDICT']);
    const metrics = JSON.parse(lines[0].slice('OWED_READ_METRICS='.length));
    // booleans and words only: never a count, never the chat
    expect(JSON.stringify(metrics)).not.toMatch(/:\s*-?\d/);
    expect(r.stdout).not.toContain(String(CHAT));
    return { verdict: lines[1].slice('OWED_READ_VERDICT='.length), metrics, status: r.status };
  }

  it('PASS (exit 0) once the store holds a check row; the journal is never read', { timeout: 60_000 }, () => {
    const j = journal('pass', 7200);
    const r = read(auditor('pass', 'true'), j.path);
    expect([r.verdict, r.status]).toEqual(['PASS', 0]);
    expect(r.metrics).toMatchObject({ check_row_since_t3: true, auditor: 'replaced' });
    expect(existsSync(j.marker)).toBe(false);
  });

  it('FAIL (exit 1) when /check answered over an hour ago and no row reached the store', { timeout: 60_000 }, () => {
    const r = read(auditor('fail', 'false'), journal('fail', 7200).path);
    expect([r.verdict, r.status]).toEqual(['FAIL', 1]);
    expect(r.metrics).toMatchObject({ check_row_since_t3: false, answered_an_hour_ago: true });
  });

  it('INDETERMINATE (exit 3) with no answer yet, or one under an hour old', { timeout: 60_000 }, () => {
    const none = read(auditor('none', 'false'), journal('none', null).path);
    expect([none.verdict, none.status]).toEqual(['INDETERMINATE', 3]);
    const young = read(auditor('young', 'false'), journal('young', 3599).path);
    expect([young.verdict, young.status]).toEqual(['INDETERMINATE', 3]);
    expect(young.metrics.answered_an_hour_ago).toBe(false);
  });
});
