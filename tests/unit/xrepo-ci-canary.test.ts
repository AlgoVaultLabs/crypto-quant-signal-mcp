import { describe, it, expect, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * OPS-XREPO-CI-CANARY-DARK-W1 — the first test this canary has ever had.
 *
 * It shipped 2026-08-06, its two alerts were dark until 2026-08-21, its reader was rate-limited
 * blind for most of its life, and its first real delivery rendered literal `%0A`. Every one of
 * those was found by hand. `git grep xrepo` over origin/main matched no test file, so nothing in
 * CI or the pre-push gate could have caught any of them.
 *
 * The canary carries its own `--self-test` (it must — it runs on a host, far from this suite).
 * This file's job is to make CI RUN that self-test, and to pin the three regressions that have
 * actually happened, so they cannot come back through a path the self-test does not own.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const CANARY = 'ops/cron/xrepo-ci-conclusion-canary.sh';
const src = readFileSync(resolve(ROOT, CANARY), 'utf8');

/** The script's executable body — comments stripped, self-test cut. */
const executableBody = src
  .split('\n')
  .filter((l) => !/^\s*#/.test(l))
  .join('\n')
  .split(/^self_test\(\)/m)[0];

const runSelfTest = () => {
  try {
    return { code: 0, out: execFileSync('bash', [CANARY, '--self-test'], { cwd: ROOT, encoding: 'utf8' }) };
  } catch (e) {
    const err = e as { status?: number; stdout?: string; stderr?: string };
    return { code: err.status ?? 1, out: (err.stdout ?? '') + (err.stderr ?? '') };
  }
};

describe('xrepo-ci-conclusion-canary — self-test', () => {
  const r = runSelfTest();

  it('passes, and prints exactly one terminal verdict token', () => {
    expect(r.out).toContain('XREPO_CI_VERDICT=PASS');
    expect(r.out.match(/XREPO_CI_VERDICT=/g)?.length).toBe(1);
    expect(r.code).toBe(0);
  });

  it('is not vacuous — it reports the number of assertions it actually ran', () => {
    const m = r.out.match(/SELF-TEST: PASS — (\d+) assertions/);
    expect(m, `no assertion count in output:\n${r.out}`).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThanOrEqual(200); // measured 203 (OPS-XREPO-CI-CANARY-DARK-W2)
  });
});

describe('xrepo-ci-conclusion-canary — regressions that have actually happened', () => {
  /**
   * D1. The reader was `api.github.com`, whose unauthenticated budget (60/hr per IP, shared with
   * everything else egressing signal-1) was drained. Measured 2026-08-21 in one shell on that
   * host: the REST endpoint returned 403 while the badge endpoint returned 200. Re-introducing a
   * REST read puts the canary back on a budget it does not control.
   */
  it('never reads a conclusion from the REST API', () => {
    expect(executableBody).not.toMatch(/api\.github\.com/);
    expect(executableBody).toMatch(/badge\.svg\?branch=/);
  });

  /**
   * D2. `send_telegram.sh` does its own `--data-urlencode "text=${BODY}"`, so a body carrying
   * `%0A` is double-encoded and Telegram prints the escape literally. Measured on the DELIVERED
   * body: `09:41:02Z [xrepo_ci_dark] FIRED: HTTP 200 body=🟡 AlgoVault Alert%0A%0A…`. This canary
   * was the only caller on the host still doing it; ~30 others pipe real newlines.
   */
  it('builds alert bodies with real newlines, never %0A escapes', () => {
    expect(executableBody).not.toMatch(/%0A/);
  });

  /**
   * D3 (inherited, from OPS-CI-MAIN-WRITER-HARDEN-W1). `send_telegram.sh`'s fire contract is
   * POSITIONAL — `<alert_id> <severity> [body_file|-]`. This script called it with env vars, so
   * `$2` was unset, the wrapper died on `severity required`, and the fail-open swallowed it.
   * Both alerts were dark for two weeks. The self-test's mock enforces the same refusal; this
   * pins the call SHAPE in the committed source as well, because the mock only sees what runs.
   */
  it('invokes the alerter positionally, not through environment variables', () => {
    expect(executableBody).toMatch(/"\$SEND" "\$id" "CRITICAL_PERSISTENT" -/);
    expect(executableBody).not.toMatch(/ALERT_ID=.*"\$SEND"/);
  });
});

describe('xrepo-ci-conclusion-canary — the watch list is declared in two places and they must agree', () => {
  /**
   * The script's WATCHED default and the monitoring-inventory row's `watches[]` are two
   * declarations of one fact. Nothing previously compared them, so a workflow could be added to
   * one and not the other — and the inventory is what the reconciler and every human read.
   */
  const inventory = JSON.parse(readFileSync(resolve(ROOT, 'ops/monitoring/monitoring-inventory.json'), 'utf8')) as {
    artifacts: Array<{ id: string; watches?: Array<{ repo: string; workflow: string; label: string; branch?: string }> }>;
  };
  const row = inventory.artifacts.find((a) => a.id === 'xrepo-ci-conclusion-canary');

  const watchedRows = (() => {
    const m = src.match(/WATCHED="\$\{XREPO_CI_WATCHED-([\s\S]*?)\}"/);
    if (!m) return [];
    return m[1]
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [repo, workflow, label, branch] = l.split('|');
        return { repo, workflow, label, branch };
      });
  })();

  it('parses a non-empty watch list out of the script (guards the assertions below)', () => {
    expect(watchedRows.length).toBeGreaterThanOrEqual(2);
    expect(row, 'no xrepo-ci-conclusion-canary row in the monitoring inventory').toBeTruthy();
  });

  it('declares a branch on every row — the badge reads ONE branch, so it may not be inferred', () => {
    for (const w of watchedRows) {
      expect(w.branch, `watch row ${w.repo}/${w.workflow} has no branch field`).toBeTruthy();
    }
    for (const w of row!.watches ?? []) {
      expect(w.branch, `inventory watch row ${w.repo}/${w.workflow} has no branch field`).toBeTruthy();
    }
  });

  it('matches the inventory row exactly, repo/workflow/label/branch', () => {
    const norm = (xs: Array<{ repo: string; workflow: string; label: string; branch?: string }>) =>
      xs.map((w) => `${w.repo}|${w.workflow}|${w.label}|${w.branch}`).sort();
    expect(norm(watchedRows)).toEqual(norm(row!.watches ?? []));
  });
});

/**
 * OPS-XREPO-CI-CONCLUSION-FRESHNESS-W1-V2 CH2 — the freshness legs.
 *
 * The canary now answers two questions the badge cannot: is this repo about to have its scheduled
 * workflows auto-disabled (Leg A, on `commits/<branch>.atom`, a real `application/atom+xml`
 * contract), and how old is the run the badge just reported (Leg B, CH3, on the Actions HTML).
 * Everything below pins a property that a green self-test alone would not.
 */
describe('xrepo-ci-conclusion-canary — the 5th watch-row field is a declared enum', () => {
  const inventory = JSON.parse(readFileSync(resolve(ROOT, 'ops/monitoring/monitoring-inventory.json'), 'utf8')) as {
    artifacts: Array<{ id: string; watches?: Array<Record<string, unknown>> }>;
  };
  const row = inventory.artifacts.find((a) => a.id === 'xrepo-ci-conclusion-canary');

  const scriptRows = (src.match(/WATCHED="\$\{XREPO_CI_WATCHED-([\s\S]*?)\}"/)?.[1] ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.split('|'));

  const validCadence = (v: unknown) =>
    v === 'event-driven' || (typeof v === 'number' && Number.isInteger(v) && v > 0);

  it('declares a cadence on every row of BOTH declarations — a bound is derived from it', () => {
    expect(scriptRows.length).toBeGreaterThanOrEqual(2);
    for (const r of scriptRows) {
      expect(r.length, `row ${r.join('|')} does not carry 5 fields`).toBe(5);
      const cadence = r[4] === 'event-driven' ? 'event-driven' : Number(r[4]);
      expect(validCadence(cadence), `row ${r.join('|')} has an invalid cadence`).toBe(true);
    }
    for (const w of row!.watches ?? []) {
      expect(validCadence(w.cadence_seconds), `inventory row ${String(w.workflow)} cadence`).toBe(true);
    }
  });

  it('the event-driven row is the workflow started by hand — the exemption is declared, not emergent', () => {
    const evented = (row!.watches ?? []).filter((w) => w.cadence_seconds === 'event-driven');
    expect(evented.map((w) => w.workflow)).toEqual(['regenerate-landing.yml']);
  });

  it('the script default and the inventory agree on cadence too, not only on the first four fields', () => {
    const fromScript = scriptRows.map((r) => `${r[0]}|${r[1]}|${r[4]}`).sort();
    const fromInventory = (row!.watches ?? [])
      .map((w) => `${String(w.repo)}|${String(w.workflow)}|${String(w.cadence_seconds)}`)
      .sort();
    expect(fromScript).toEqual(fromInventory);
  });
});

describe('xrepo-ci-conclusion-canary — the freshness legs', () => {
  const r = runSelfTest();

  it('emits BOTH token lines, so a caller can gate on recency separately from the conclusion', () => {
    expect(r.out).toContain('XREPO_CI_FRESHNESS=');
    expect(r.out.match(/XREPO_CI_FRESHNESS=/g)?.length).toBe(1);
  });

  /**
   * The self-test skips the inventory-parity assertion when no checkout is reachable — correct on
   * a host, where the file genuinely does not exist. In CI it always exists, so a SKIP here would
   * mean the assertion had quietly stopped running: the seam-blindness class, in the one check
   * that compares the script's declaration against the inventory's.
   */
  it('really ran the inventory-parity assertion here — it did not take the host SKIP branch', () => {
    expect(r.out).not.toContain('inventory parity SKIPPED');
  });

  /**
   * Leg A rides `commits/<branch>.atom` because it is a real machine contract. `…/<wf>.atom`
   * answers 200 with `content-type: text/html` (measured 2026-09-22) — a 200 is not a contract,
   * so every leg asserts the content type it was promised.
   */
  it('reads repo activity from the atom feed, never from a workflow .atom URL', () => {
    expect(executableBody).toMatch(/commits\/%s\.atom|commits\/\$\{?\w+\}?\.atom/);
    expect(executableBody).not.toMatch(/actions\/workflows\/[^\s"']*\.atom/);
  });

  /**
   * Detect and alert; never mutate (Q3=A — no keepalive, because an unattended commit to a public
   * repo is a public-surface write). The chapter gate greps the WHOLE file for a repo-mutating
   * command, so not even the alert body may carry a copy-pasteable one: the body names the UI path
   * and the runbook carries the CLI form.
   *
   * It scans the COMMENT-STRIPPED body, because a mention is not an invocation: this file has
   * carried the line "publish-npm.yml's `git push` hit is a comment" since 2026-08-21, and a
   * gate that demands the deletion of the estate's own explanatory prose is the gate-writing bug
   * CLAUDE.md already records. Strings are NOT stripped — an alert body is executable text.
   */
  it('never writes to a watched repo — it detects and alerts, it does not keep anything alive', () => {
    expect(executableBody).not.toMatch(/git\s+(push|commit)/);
    expect(executableBody).not.toMatch(/gh\s+workflow\s+(enable|run)/);
    expect(executableBody).not.toMatch(/gh\s+api\s+.*-X\s+(POST|PUT|PATCH)/);
  });

  /**
   * CH3. Leg B reads the Actions HTML page, which is product UI with no machine contract. It may
   * extract `run_id`, `run_number` and the ISO timestamp — all structured — and NEVER the
   * conclusion, which GitHub renders as prose inside an aria-label ("completed successfully:").
   * CLAUDE.md: match on the structured field, not the prose. So a markup change can degrade
   * freshness to UNKNOWN; it can never flip a verdict.
   */
  it('never lets the HTML page supply a conclusion — that stays badge-only', () => {
    expect(executableBody).not.toMatch(/completed successfully/);
    expect(executableBody).not.toMatch(/aria-label="failed/);
    // The only classifier is the badge one, and it reads the badge <title>.
    expect(executableBody).toMatch(/classify_status\(\)/);
  });

  /**
   * The guards, each degrading to UNKNOWN rather than to a value. OPS-XREPO-CI-CANARY-DARK-W2 split
   * the old `vacuity` ("parsed ZERO run rows" — what the 2026-10-14 React redesign hid behind for 8
   * days) into a SHAPE guard (no declared page shape) and a true empty list (GitHub lists no runs).
   */
  it('guards the fragile leg: page shape, empty list, monotonic, content-type', () => {
    expect(executableBody).toMatch(/matched no single declared shape \(\$G_GUARD\)/);
    expect(executableBody).toMatch(/GitHub lists no runs of \$wf on \$branch/);
    expect(executableBody).not.toMatch(/parsed ZERO run rows/);
    expect(executableBody).toMatch(/is older than the recorded/);
    expect(executableBody).toMatch(/a 200 is not a contract/);
    expect(executableBody).toMatch(/there is no Actions runs feed/);
  });

  /**
   * The staleness bound is DERIVED from each row's own declared cadence (the SYNC_LIVENESS rule).
   * A literal would silently mis-bound any row whose cadence differs from the one it was written
   * for — and the watch list is designed to grow.
   */
  it('derives the staleness bound from the row cadence, never from a literal', () => {
    expect(executableBody).toMatch(/STALE_MULTIPLE="\$\{XREPO_CI_STALE_MULTIPLE:-2\}"/);
    expect(executableBody).toMatch(/bound=\$\(\( cadence \* STALE_MULTIPLE \)\)/);
    // The ONLY comparison a run's age is subjected to is against that derived bound. (The 48h
    // constant in human_age is a RENDERING switch — hours to days — and bounds nothing.)
    expect(executableBody).toMatch(/\[ "\$LEGB_AGE" -gt "\$bound" \]/);
  });

  /** Two ids, because send_telegram.sh cools down per id: one must not suppress the other. */
  it('fires stale and schedule-expiry under their own alert ids', () => {
    expect(executableBody).toMatch(/fire "xrepo_ci_stale"/);
    expect(executableBody).toMatch(/fire "xrepo_ci_schedule_expiry"/);
    expect(executableBody).toMatch(/fire "xrepo_ci_dark"/);
    expect(executableBody).toMatch(/fire "xrepo_ci_red"/);
  });

  /** The ledger lives outside MONITORING_DIR so an unregistered file there cannot orphan. */
  it('appends its freshness ledger under /var/lib, not beside the installed artifacts', () => {
    expect(executableBody).toMatch(/\/var\/lib\/algovault-monitoring\/xrepo-ci-freshness\.jsonl/);
  });
});

describe('xrepo-ci-conclusion-canary — the conclusion is BOUND to the run it names (OPS-XREPO-CI-RED-W1 CH3)', () => {
  /**
   * 2026-10-03T09:41Z: this canary paged xrepo_ci_red naming run #144, which had SUCCEEDED — the
   * badge said `failing` and nothing asserted it described the run the alert named. The conclusion
   * is now ops/monitoring/gh-run-conclusion.mjs's bound record; this file only renders it.
   */
  const fn = (name: string) => {
    const m = new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm').exec(executableBody);
    expect(m, name).toBeTruthy();
    return m![0];
  };

  it('execs the module, one read per row, class alerting, with the ledger floor', () => {
    expect(executableBody).toMatch(/gh-run-conclusion\.mjs/);
    expect(executableBody).toMatch(/"\$NODE_BIN" "\$GHRC_JS" --repo "\$1" --workflow "\$2" --branch "\$3" --min-run-id "\$4" --class alerting/);
    expect(fn('leg_b_check')).toMatch(/last=\$\(ledger_last_run_id /);
  });

  it('holds no private classifier: no <title> parse and no run-row split in its executable body', () => {
    // a <title> PARSE (sed/grep/regex capture of its content); prose naming the badge's <title> in the
    // pre-existing `badge` dark body is a mention, not a parse.
    expect(executableBody).not.toMatch(/<title>\\?\(?\[\^</);
    expect(executableBody).not.toMatch(/s\/id="check_suite_\//);
    for (const shim of ['parse_badge_status', 'classify_status', 'parse_runs_page']) expect(fn(shim)).toMatch(/"\$NODE_BIN" "\$GHRC_JS" --/);
  });

  it('has no path to a failure run line without bound_run', () => {
    const bound = fn('bound_run_line');
    expect(bound).toMatch(/\[ -n "\$\{G_BOUND_ID:-\}" \] && \[ -n "\$\{G_BOUND_NUM:-\}" \] \|\| return 1/);
    const red = fn('red_detail_for_row');
    const bound24 = red.slice(red.indexOf('    2|4)'), red.indexOf('\n    *)'));
    const other = red.slice(red.indexOf('\n    *)'));
    expect(bound24.indexOf('if ! line=$(bound_run_line')).toBeGreaterThan(-1);
    expect(bound24.indexOf('if ! line=$(bound_run_line')).toBeLessThan(bound24.indexOf('CONFIRMED'));
    expect(other).not.toMatch(/CONFIRMED|FAILED|own record says/);
    // the alert body is assembled ONLY from that renderer
    expect(executableBody.match(/RED_DETAIL="\$RED_DETAIL/g)?.length).toBe(1);
    expect(executableBody).toMatch(/RED_DETAIL="\$RED_DETAIL\$\(red_detail_for_row /);
  });

  it('every row prints its agreement, and the dark cause is DERIVED (OPS-XREPO-CI-CANARY-DARK-W2 retired the fixed four)', () => {
    expect(executableBody.match(/agreement=\$\{?G_AGR/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
    // the cause comes from dark_cause() over the rows' classes — no hand-picked CAUSE= assignment survives
    expect(fn('main')).toMatch(/CAUSE=\$\(dark_cause\)/);
    expect(executableBody).not.toMatch(/CAUSE=(disagree|corroboration|legb|badge)\b/);
    expect(executableBody).not.toMatch(/corroboration\)/);
    for (const cause of ['disagree)', 'legb)', 'badge)']) expect(fn('remedy_for')).toContain(cause);
  });

  it('records one structured result per run through canary_result_log (a recorder, never a gate)', () => {
    expect(fn('record_result')).toMatch(/append_result\("xrepo-ci-conclusion"/);
    expect(executableBody.match(/record_result (PASS|FAIL|INDETERMINATE)/g)?.length).toBeGreaterThanOrEqual(4);
  });
});

describe('xrepo-ci-conclusion-canary — the dark alert names what the reader measured (OPS-XREPO-CI-CANARY-DARK-W2)', () => {
  const fn = (name: string) => {
    const m = new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, 'm').exec(executableBody);
    expect(m, name).toBeTruthy();
    return m![0];
  };
  /** The module's class set, read from the module itself — never re-typed here. */
  const moduleClasses = async () => (await import('../../ops/monitoring/gh-run-conclusion.mjs')).GUARD_CLASSES as string[];
  /** The canary's remedy keys: the case labels of remedy_for, minus its refusal arm. */
  const remedyKeys = () => [...fn('remedy_for').matchAll(/^    ([a-z]+)\) printf/gm)].map((m) => m[1]);
  const order = () => /^DARK_CAUSE_ORDER="([a-z ]+)"$/m.exec(executableBody)![1].split(' ');

  it('the remedy keys are EXACTLY the module\'s classes minus `bound`, plus the canary\'s own `legb` — a class without a remedy fails the build', async () => {
    const classes = await moduleClasses();
    expect(classes).toContain('bound');
    expect([...remedyKeys()].sort()).toEqual([...classes.filter((c) => c !== 'bound'), 'legb'].sort());
  });

  it('the cause order is ruling Q3, declared ONCE, and covers the same set', async () => {
    expect(order()).toEqual(['badge', 'disagree', 'shape', 'identity', 'vocabulary', 'transport', 'monotonic', 'ref', 'input', 'empty', 'pending', 'legb']);
    expect([...order()].sort()).toEqual([...remedyKeys()].sort());
    expect(executableBody.match(/^DARK_CAUSE_ORDER=/gm)?.length).toBe(1);
  });

  it('classes come from the module\'s --guard-class, never a bash copy', () => {
    const gc = fn('guard_class');
    expect(gc).toMatch(/"\$NODE_BIN" "\$GHRC_JS" --guard-class "\$1"/);
    expect(gc).not.toMatch(/case "\$1"/);
    // no module reason string is ever the subject of a class decision in this file
    expect(fn('dark_classify')).toMatch(/c=\$\(guard_class "\$1"\)/);
  });

  it('the retired `:651` special case is gone: every row-6 counts, its cause is its class', () => {
    expect(executableBody).not.toMatch(/G_PAGE_UNREADABLE" = 1 \] && \[ "\$CADENCE" != "event-driven" \]/);
    expect(fn('run_checks')).toMatch(/dark_row "\$REPO" "\$WF" "\$BRANCH" "\$\{G_REASON:-unknown\}" "\$\{G_GUARD:-\}"/);
  });

  it('the module answers --guard-class for every class the canary renders (live, not a table copy)', { timeout: 60_000 }, async () => {
    const MOD = resolve(ROOT, 'ops/monitoring/gh-run-conclusion.mjs');
    const sample: Record<string, string> = { badge: 'badge_no_status', disagree: 'identity_mismatch', shape: 'page_shape_unknown', identity: 'row_identity_unreadable',
      vocabulary: 'icon_unmeasured', transport: 'http_503', monotonic: 'monotonic', ref: 'ref_missing', input: 'atom_trap', empty: 'vacuity', pending: 'no_terminal_row' };
    for (const c of order().filter((x) => x !== 'legb')) expect(execFileSync('node', [MOD, '--guard-class', sample[c]], { encoding: 'utf8' }), c).toBe(`${c}\n`);
  });
});
