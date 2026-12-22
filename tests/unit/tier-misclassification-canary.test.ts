/**
 * OPS-ASSET-CLASS-TOTALITY-W1 CH3 — the daily two-way tier-misclassification canary's own self-test, run
 * in CI and the pre-push gate. The self-test drives the REAL wrapper script with a fake docker (the judge's
 * canned output) and the real canary_result_log + send_telegram.sh beside it, two-way and vacuity-guarded:
 * PASS pages nothing · FAIL pages once with venue + tag + action · a failed fetch / no token / stopped
 * container is INDETERMINATE and sends nothing · DRY_RUN sends and publishes nothing.
 * The judge's own verdict logic is pinned in tests/unit/asset-class-census.test.ts (evaluateTotality); here its
 * real output goes through the wrapper once, because the self-test's canned lines are typed in the script.
 */
import { describe, it, expect } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildAssetClassSnapshot, venueRecord } from '../../src/lib/asset-class-detection.js';
import { evaluateTotality } from '../../src/scripts/asset-class-totality.js';

const SCRIPT = join(__dirname, '..', '..', 'ops', 'monitoring', 'tier-misclassification-canary.sh');

describe('tier-misclassification-canary.sh --self-test', () => {
  // The self-test spawns ~16 bash runs of the wrapper (measured ~2.5 s alone); 60 s covers a loaded suite.
  it('passes, two-way, with its vacuity floor met', { timeout: 60_000 }, () => {
    let out = '';
    try {
      out = execFileSync('bash', [SCRIPT, '--self-test'], { encoding: 'utf8' });
    } catch (e) {
      out = (e as { stdout?: string }).stdout ?? String(e);
    }
    expect(out.match(/^SELF_TEST_VERDICT=\w+/m)?.[0], out.split('\n').filter((l) => l.includes('FAIL')).join('\n')).toBe('SELF_TEST_VERDICT=PASS');
    expect(Number(out.match(/SELF_TEST_VERDICT=PASS — (\d+) assertions/)?.[1])).toBeGreaterThanOrEqual(36);
  });
});

describe('the judge’s own output, through the wrapper', () => {
  it('a label that nothing settles is on the page, with its exchange and what to do', { timeout: 60_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'tier-canary-'));
    try {
      const judge = evaluateTotality(buildAssetClassSnapshot({ OKX: [venueRecord('OKX', 'FOO-USDT-SWAP', '5')] }), 'skip');
      writeFileSync(join(dir, 'judge.out'), `${judge.lines.join('\n')}\n`);
      writeFileSync(join(dir, 'docker'), `#!/usr/bin/env bash\nif [ "$1" = inspect ]; then echo true; else cat "${dir}/judge.out"; fi\n`, { mode: 0o755 });
      const { stdout } = spawnSync('bash', [SCRIPT], { encoding: 'utf8', env: { ...process.env, DRY_RUN: '1',
        TIER_CANARY_DOCKER: join(dir, 'docker'), TIER_CANARY_SEND: '/bin/false', TIER_CANARY_LOG: join(dir, 'log'), TIER_CANARY_RESULT_LOG_DIR: dir } });
      expect(stdout).toMatch(/^- label-undecided venue=OKX tag="5" n=1 .*action=add a VENUE_TAG_CLASS row for OKX "5"/m);
      expect(stdout).toContain('"fail_keys": ["label-undecided venue=OKX tag=\\"5\\""]');
      expect(stdout).toMatch(/ASSET_CLASS_TOTALITY_VERDICT=FAIL /);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
