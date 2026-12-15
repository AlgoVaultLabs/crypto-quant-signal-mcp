/**
 * PRICING-PREPAID-FIRST-READ-W1 CH2 — the dated read of paid checkouts that began on Telegram or the welcome page
 * (`ops/monitoring/owed-read-prepaid-first-120d.py`).
 *
 * Nothing else in CI runs an owed read's self-test, so this file does: judged by its SELF_TEST_VERDICT token, its
 * count pinned to the script's own floor.
 *
 * The second half is what the script cannot see from its own file. The app writes the tags and the metadata keys the
 * read counts by, and it runs months later: rename one and the read counts nobody, then pages a FAIL that never
 * happened. So the read's own classifier is run here on what the app really writes.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildCheckoutMetadata } from '../../src/lib/stripe.js';
import { getWelcomePageHtml } from '../../src/lib/welcome-page.js';
import type { BillingInterval } from '../../src/lib/plans.js';

const ROOT = resolve(__dirname, '../..');
const READ = join(ROOT, 'ops/monitoring/owed-read-prepaid-first-120d.py');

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

describe('the tags and metadata keys it counts by are the ones the app writes', () => {
  const CLASSIFY = [
    'import importlib.util, json, sys',
    'spec = importlib.util.spec_from_file_location("owed_read", sys.argv[1])',
    'read = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(read)',
    'print(json.dumps(read.classify(json.load(sys.stdin), {}, 0, 2)))',
  ].join('\n');

  /** Where the read puts a live subscription carrying `metadata`: its list and its row, or null when it is in none. */
  function classify(metadata: Record<string, string>): [string, Record<string, unknown>] | null {
    const r = spawnSync('python3', ['-B', '-c', CLASSIFY, READ], {
      input: JSON.stringify({ id: 'sub_synthetic', created: 1, status: 'active', ended_at: null, metadata }),
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(r.status, r.stderr).toBe(0);
    return JSON.parse(r.stdout);
  }

  it('Telegram: the source `stripe.ts` calls Telegram', { timeout: 60_000 }, () => {
    const source = /const TELEGRAM_UTM_SOURCE = '([^']+)';/.exec(readFileSync(join(ROOT, 'src/lib/stripe.ts'), 'utf8'))?.[1];
    expect(source).toBeTruthy();
    expect(classify(buildCheckoutMetadata('starter', '6month', { utmSource: source, classification: 'browser' }))).toMatchObject([
      'paid',
      { surface: 'telegram', period: '6month', classification: 'browser' },
    ]);
  });

  it('the welcome page: every upgrade link it renders', { timeout: 60_000 }, () => {
    const links = [...getWelcomePageHtml(null, null, null, {}).matchAll(/href="(\/signup\?plan=[^"]*)"/g)].map(
      (m) => new URL(m[1], 'https://example.invalid').searchParams,
    );
    expect(links.length).toBeGreaterThan(0);
    for (const q of links) {
      const interval = q.get('interval') as BillingInterval;
      expect(classify(buildCheckoutMetadata('starter', interval, { utmSource: q.get('utm_source') ?? undefined }))).toMatchObject([
        'paid',
        { surface: 'welcome', period: interval },
      ]);
    }
  });

  it('anything else does not count', { timeout: 60_000 }, () => {
    expect(classify(buildCheckoutMetadata('starter', '6month', { utmSource: 'landing' }))).toBeNull();
    expect(classify(buildCheckoutMetadata('starter', '6month'))).toBeNull();
  });
});
