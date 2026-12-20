/**
 * TG-BLOCK-MOMENTS-W1 CH2 — the owed read that proves the bot's record of Telegram-reported blocks is live
 * (`ops/monitoring/owed-read-tg-block-moment-first.py`).
 *
 * Nothing else in CI runs an owed read's self-test, so this file does: judged by its SELF_TEST_VERDICT token, its
 * count pinned to the script's own floor.
 *
 * The second half is what the self-test cannot see from inside its own process: the runner's contract as the runner
 * invokes it — `python3 -B <read> --run --now EPOCH`, the anchors on stdin, the auditor run as a child with
 * `--since <deploy_at>`, the two contract lines, and the exit code. The auditor lives in the bot repo, so it is
 * stood in for by a stub that prints exactly what `algovault_bot.block_audit` prints (its JSON keys are pinned on
 * both sides: here and in the bot's `tests/test_block_audit.py`), with the bound echoed from its own argv.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const READ = join(ROOT, 'ops/monitoring/owed-read-tg-block-moment-first.py');
const DEPLOY_AT = '2026-12-20T09:15:00Z';
const NOW = 1_797_843_600; // 2026-12-21T09:00:00Z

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
    dir = mkdtempSync(join(tmpdir(), 'owed-read-tg-block-'));
  });
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A stand-in for `python -B -m algovault_bot.block_audit --since <iso>`: the bound comes from its own argv. */
  function stub(name: string, counts: { blocked: number; detected_new: number }, verdict = 'PASS', rc = 0): string {
    const body = [
      'import json, sys',
      'from datetime import datetime, timezone',
      'assert sys.argv[1] == "--since", sys.argv',
      // `Z` spelled as an offset: CI's python3 may predate fromisoformat's `Z` (3.11)
      'at = datetime.fromisoformat(sys.argv[2].replace("Z", "+00:00"))',
      'since = at.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")',
      verdict === 'PASS'
        ? `print(json.dumps({"since": since, "blocked": ${counts.blocked}, "unblocked": 0, "never_configured": 0, ` +
          `"walled": 0, "delivery_24h_before": 0, "hours_since_start": {"lt_1h": 0, "lt_24h": 0, "lt_168h": 0, ` +
          `"ge_168h": 0, "null": ${counts.blocked}}, "detected_new": ${counts.detected_new}, ` +
          `"detected_new_with_moment": 0}))`
        : 'print("BLOCK_AUDIT_REASON=schema_missing chat_member_events")',
      `print("BLOCK_AUDIT_VERDICT=${verdict}")`,
      `sys.exit(${rc})`,
    ].join('\n');
    const path = join(dir, `${name}.py`);
    writeFileSync(path, body);
    return path;
  }

  function read(auditor: string, anchors: unknown = { deploy_at: DEPLOY_AT }) {
    const r = spawnSync('python3', ['-B', READ, '--run', '--now', String(NOW)], {
      input: JSON.stringify(anchors),
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, TG_BLOCK_AUDITOR: `python3 -B ${auditor}` },
    });
    const lines = (r.stdout ?? '').trim().split('\n');
    const verdicts = lines.filter((l) => l.startsWith('OWED_READ_VERDICT='));
    const metrics = lines.filter((l) => l.startsWith('OWED_READ_METRICS='));
    expect(verdicts, `${r.stdout}\n${r.stderr}`).toHaveLength(1);
    expect(metrics).toHaveLength(1);
    expect(lines[lines.length - 1]).toBe(verdicts[0]);
    return {
      verdict: verdicts[0].slice('OWED_READ_VERDICT='.length),
      metrics: JSON.parse(metrics[0].slice('OWED_READ_METRICS='.length)),
      status: r.status,
    };
  }

  it('PASS (exit 0) once a reported block is recorded, with the auditor PASS in its metrics', { timeout: 60_000 }, () => {
    const r = read(stub('pass', { blocked: 1, detected_new: 0 }));
    expect([r.verdict, r.status]).toEqual(['PASS', 0]);
    expect(r.metrics).toMatchObject({ auditor_verdict: 'PASS', deploy_at: DEPLOY_AT, blocked: 1 });
  });

  it('FAIL (exit 1) when no reported block while 3 new chats were detected blocked', { timeout: 60_000 }, () => {
    const r = read(stub('fail', { blocked: 0, detected_new: 3 }));
    expect([r.verdict, r.status]).toEqual(['FAIL', 1]);
  });

  it('INDETERMINATE (exit 3) below both bars, and when the auditor cannot read', { timeout: 60_000 }, () => {
    const pending = read(stub('pending', { blocked: 0, detected_new: 2 }));
    expect([pending.verdict, pending.status]).toEqual(['INDETERMINATE', 3]);
    const dark = read(stub('dark', { blocked: 0, detected_new: 0 }, 'INDETERMINATE', 3));
    expect([dark.verdict, dark.status]).toEqual(['INDETERMINATE', 3]);
    expect(dark.metrics.reason).toContain('schema_missing');
  });

  it('a registry row cannot retune it: other anchors are INDETERMINATE and never reach the auditor', { timeout: 60_000 }, () => {
    const r = read(join(dir, 'never-written.py'), { deploy_at: DEPLOY_AT, blocked_min: 0 });
    expect([r.verdict, r.status]).toEqual(['INDETERMINATE', 3]);
    expect(r.metrics.reason).toContain('anchor');
  });
});
