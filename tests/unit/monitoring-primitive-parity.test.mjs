/**
 * OPS-AOE-MONITORING-PARITY-W1 — the signal-repo half of the shared-primitive parity contract.
 *
 * A monitoring artifact installed on more than one host is a SHARED PRIMITIVE. Its inventory row
 * must enumerate every installation (`installed_at`), and the committed bytes must match the ONE
 * canonical `sha256` that every installation is asserted against.
 *
 * Why this class of test exists: `send_telegram.sh` on the AOE host was never a fork — it was
 * byte-identical to this host's own PRE-TEST-CONTEXT-GATE backup, i.e. a pure unmodified
 * ancestor. Two waves updated the primitive at ONE call site because nothing recorded that a
 * second host was also a consumer. Divergence DETECTION would only have told us afterwards; the
 * registry is what makes an update unable to miss a host.
 *
 * Runtime cross-host parity is `monitoring-inventory-reconcile.py`'s REGISTRY_PARITY check.
 * This file guards the repo side: the committed hash, the registry's existence and shape, and
 * the public-repo label discipline. Run by the pre-push test-gate (node --test).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const INVENTORY = path.join(REPO, 'ops/monitoring/monitoring-inventory.json');
const doc = JSON.parse(readFileSync(INVENTORY, 'utf8'));
const rows = doc.artifacts;

const sha256 = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
/** Rows whose artifact lives in THIS repo (a `repo` field names a different owner). */
const ownedHere = (r) => !r.repo;

/**
 * WIDENED 2026-08-10 by OPS-MONITORING-PATHSIGNORE-PARITY-W1 — 8 rows -> 54 of 58.
 *
 * `row.sha256` is the ONE canonical hash, and `monitoring-inventory-reconcile.py`'s HASH_DRIFT
 * check compares the LIVE HOST FILE against it — labelling that field `"repo"` in its own output.
 * So the whole host-parity chain is:
 *
 *     committed repo file  --[THIS TEST]-->  row.sha256  --[HASH_DRIFT, daily]-->  live host file
 *
 * The middle link was never asserted. That made `row.sha256` an unanchored number, and HASH_DRIFT
 * a comparison against a value that might match neither side — which is exactly what happened:
 * `website-drift-manifest.yaml`'s row recorded a hash matching NEITHER the host copy nor the
 * committed one, so `HOMEPAGE_HOLD_RATE_DTRF_BAND` sat retired-in-repo but live-on-host for 5 days
 * and the drift signal that should have caught it was indistinguishable from noise.
 * (HOLD-DEEMPHASIS-SWEEP-W1, 2026-08-10.)
 *
 * THE DEFECT WAS THE SCAN SET, NOT THE ASSERTION. This test already made the right comparison and
 * PASSED — over 8 of 58 rows, because `!r.installed_at` skipped 39 (that field is the multi-host
 * consumer registry, so the predicate silently narrowed a universal invariant to the shared
 * primitives its authoring wave happened to care about) and `r.repo_resident` skipped 13 more.
 * Widening it caught 3 real, previously-invisible violations on the first run.
 *
 * The exclusions that REMAIN are structural — derived from the data, never a maintained list, so
 * an artifact cannot be quietly dropped from coverage by adding its name somewhere:
 *   - `repo` names another repo   -> the file is not in this checkout, so it cannot be hashed here
 *   - `artifact` is `external:…`  -> same, marked explicitly
 *   - no `sha256`                 -> only the inventory's OWN row, which cannot contain its own
 *                                    hash; SOT_PARITY covers that file instead
 * `repo_resident` is deliberately NOT an exclusion any more: those artifacts are consumed from the
 * host's git checkout, so HASH_DRIFT rightly skips them — which makes THIS the only assertion that
 * can keep their recorded hash honest, not a reason to skip them too.
 */
const hashableHere = (r) =>
  Boolean(r.sha256) && ownedHere(r) && !String(r.artifact ?? '').startsWith('external:');

/** The floor is the point of this test. See COVERAGE_FLOOR below. */
const COVERAGE_FLOOR = 62; // raised 61 -> 62 (OPS-ALERT-RECOVERY-NOTICE-W1 CH2):
// 69 rows, 7 structurally excluded => 62 hashable. Raise with the inventory; never lower to pass.

test('every registry row committed here matches its ONE canonical sha256', () => {
  const mismatches = [];
  let checked = 0;
  for (const r of rows) {
    if (!hashableHere(r)) continue;
    const p = path.join(REPO, r.artifact);
    if (!existsSync(p)) {
      // A RETIRED row may legitimately have had its artifact deleted — retirement can remove
      // the file, and the reconciler already skips retired rows in check_hash_drift (its own
      // self-test pins "retired rows are not hash-checked"). Asserting presence here would be
      // STRICTER than the authority this test exists to keep honest, and would make deleting a
      // retired artifact impossible without also deleting its row — which this file's
      // zero-deletion policy forbids, since a retired row is how you prove something was
      // intentionally stopped rather than silently lost.
      //
      // Scoped deliberately to MISSING-and-retired only: a retired row whose artifact is still
      // present keeps its full hash assertion below, which is every incumbent retired row
      // (equity-launch-readiness, equity-verdict-watch, shadow-cpu-gate-48h,
      // seed-orchestrator-gate-48h, seed-orchestrator-baseline). So this removes no coverage
      // that existed before it — the first retired row with a DELETED artifact arrived with
      // OPS-RECALIBRATE-HARNESS-RETIRE-W1, which is why the case had never come up.
      if (r.install_state === 'retired') continue;
      mismatches.push(`${r.id}: artifact missing at ${r.artifact}`);
      continue;
    }
    checked += 1;
    const actual = sha256(p);
    if (actual !== r.sha256) {
      mismatches.push(
        `${r.id}: committed ${actual.slice(0, 12)} != row.sha256 ${r.sha256.slice(0, 12)} ` +
          `(${r.artifact})`,
      );
    }
  }
  assert.deepEqual(
    mismatches,
    [],
    'An inventory artifact changed without its canonical hash being re-recorded. HASH_DRIFT and ' +
      'REGISTRY_PARITY both compare the live host file against that ONE hash, so a stale row ' +
      'silently disarms them on every host. Re-stamp it in the SAME commit as the edit:\n  ' +
      mismatches.join('\n  '),
  );
  // POSITIVE output: a count, not just an absence. Silence here used to mean "8 rows agreed".
  console.log(`  monitoring-inventory hash parity: ${checked} rows checked, 0 mismatched`);
});

test('the hash check covers the WHOLE inventory, not the slice one wave cared about', () => {
  // THE GENERATOR FIX, and the reason this test exists as a separate assertion: the bug above was
  // never a wrong comparison, it was a PASSING comparison over 14% of the rows. A zero-mismatch
  // result is only meaningful alongside the breadth it was computed over, so the breadth is
  // asserted too — a future predicate change that re-narrows the scan set fails HERE rather than
  // reporting green over a handful of rows for months.
  const hashable = rows.filter(hashableHere);
  assert.ok(
    hashable.length >= COVERAGE_FLOOR,
    `hash-parity coverage collapsed to ${hashable.length} rows (floor ${COVERAGE_FLOOR}). Either ` +
      'the inventory shrank, or a predicate change re-narrowed the scan set — which is the exact ' +
      'defect OPS-MONITORING-PATHSIGNORE-PARITY-W1 retired. Raise the floor when rows are added; ' +
      'never lower it to make a change pass.',
  );
  // A FLOOR, never equality: rows get added, and pinning the count would make that a build break.
  // But the excluded set must stay SMALL and explainable, or the floor is satisfied while coverage
  // rots — so the complement is bounded too, and every exclusion must be structural.
  const excluded = rows.filter((r) => !hashableHere(r));
  for (const r of excluded) {
    const why = !r.sha256
      ? 'no sha256 (self-referential inventory row)'
      : r.repo
        ? `owned by repo=${r.repo}`
        : 'external: artifact';
    assert.ok(
      !r.sha256 || r.repo || String(r.artifact ?? '').startsWith('external:'),
      `${r.id} is excluded from hash parity for no structural reason (${why})`,
    );
  }
  // RAISED 6 -> 7 by OPS-DEPLOY-PROVENANCE-AND-VERDICT-CLASS-W1 CH4d, for
  // `algovault-bot-referral-notify-drain` — a genuinely `external:` artifact (it lives in the
  // algovault-bot repo, so this repo cannot hash it). The per-row structural assertion above is
  // the real guard and still holds for all 7; this cap exists to make such growth a DELIBERATE
  // act rather than a drift, which is exactly what raising it here records. The row was added
  // because the script was running on the host with no inventory row at all — moving it from
  // invisible to structurally-excluded is a coverage GAIN, not a loss.
  //
  // RAISED 7 -> 9 by OPS-AOE-LIVENESS-W1 CH1, for `aoe-output-liveness-canary` and
  // `aoe-output-liveness-manifest`. Both carry `repo: autonomous-optimizer` — they live in the
  // AOE repo and this checkout cannot hash them, exactly like the four `aoe-shadow-writer-*` and
  // `aoe-host` rows already excluded on the same structural ground. The per-row assertion above
  // holds for all 9. Same coverage-GAIN argument as the 6 -> 7 raise: the alternative was a
  // canary running on aoe-1 with no inventory row, which is invisible rather than merely
  // unhashable. Cross-repo hash parity is what
  // OPS-ALERT-REGISTRY-CROSS-REPO-FLAG-W{NEXT} would have to solve; until it does, `repo`-owned
  // rows are verified by the reconciler ON aoe-1, never from here.
  //
  // RAISED 9 -> 11 by OPS-AOE-LIVENESS-W2 CH2, for `aoe-promotion-health-canary` and
  // `aoe-promotion-health-manifest`. Identical structural ground to the 7 -> 9 raise: both
  // carry `repo: autonomous-optimizer`, so this checkout cannot hash them, and the per-row
  // structural assertion above holds for all 11. The alternative was again a canary running
  // on aoe-1 with no inventory row — invisible rather than merely unhashable. Cross-repo hash
  // parity remains OPS-ALERT-REGISTRY-CROSS-REPO-FLAG-W{NEXT}'s problem; until then these rows
  // are verified by the reconciler ON aoe-1, which CAN read them.
  //
  // RAISED 11 -> 12 by OPS-BDIR-V3-PANEL-READINESS-W1 CH3, for `bdir-panel-readiness` — the weekly
  // B-DIR v3 panel-readiness job on aoe-1. Identical structural ground to the 7 -> 9 and 9 -> 11
  // raises: it carries `repo: autonomous-optimizer`, so this checkout cannot hash it, and the
  // per-row structural assertion above holds for all 12. The alternative was a scheduled job on
  // aoe-1 with no inventory row — invisible rather than merely unhashable. It is verified by the
  // reconciler ON aoe-1, and it retires itself on 2027-01-17, after which its row can go.
  //
  // RAISED 12 -> 13 by OPS-HOST-KERNEL-REBOOT-W5 CH2, for `wave-history` — GENERATED DATA pushed to
  // both hosts by monitoring-results-sync.sh. It has no committed artifact and a deliberately null
  // sha256 (its content changes with every wave, so a pinned hash would be HASH_DRIFT by
  // construction) — the same structural ground as `host-identity-label`, and the per-row assertion
  // above holds for it. The alternative was a host file with no inventory row at all, whose
  // installed_at could not serve as the push target list.
  //
  // RAISED 13 -> 15 by OPS-BACKUP-SOURCE-STATE-W2, for `laptop-backup-aoe` and
  // `laptop-backup-algovault`: genuinely `external:` artifacts (the backup engine is versioned in its
  // own repo), so this checkout cannot hash them, and the per-row assertion above holds for both. The
  // alternative was two scheduled readers of containers with no inventory row at all, which is how a
  // ruled container stop broke one of them.
  assert.ok(
    excluded.length <= 15,
    `${excluded.length} rows are excluded from hash parity — that set must stay small and ` +
      'structural. Growth here means coverage is being lost quietly.',
  );
  console.log(
    `  hash-parity scan set: ${hashable.length} of ${rows.length} rows ` +
      `(${excluded.length} structurally excluded)`,
  );
});

test('shared primitives declare a multi-host registry', () => {
  for (const id of ['send-telegram-wrapper', 'monitoring-inventory-reconcile']) {
    const row = rows.find((r) => r.id === id);
    assert.ok(row, `${id} row is missing from the inventory`);
    const hosts = new Set((row.installed_at ?? []).map((e) => e.host));
    assert.ok(
      hosts.size >= 2,
      `${id} is installed on more than one host but declares ${hosts.size} registry entr(y/ies). ` +
        'Dropping the registry restores the single-call-site blindness this wave retired.',
    );
  }
});

test('registry entries carry a host and a path, and no literal address (this repo is PUBLIC)', () => {
  const IPV4 = /\b\d{1,3}(\.\d{1,3}){3}\b/;
  for (const r of rows) {
    for (const e of r.installed_at ?? []) {
      assert.ok(e.host, `${r.id}: a registry entry has no host label`);
      assert.ok(e.path, `${r.id}: registry entry ${e.host} has no path`);
      assert.ok(
        !IPV4.test(e.host),
        `${r.id}: registry entry host "${e.host}" is a literal address. Use an opaque label ` +
          '(signal-1 / aoe-1); label→address resolution belongs in ssh config or host env, ' +
          'never in this committed JSON.',
      );
    }
  }
});

test('contract exemptions are machine-recorded with a reason, not left in prose', () => {
  const wrapper = rows.find((r) => r.id === 'send-telegram-wrapper');
  assert.ok(wrapper.exempt_consumers?.length, 'the wrapper row must record its ADR exemption');
  for (const e of wrapper.exempt_consumers) {
    for (const k of ['path', 'reason', 'kind']) {
      assert.ok(e[k], `exempt_consumers entry is missing "${k}" — an exemption without a ` +
        'recorded reason gets "fixed" by a future wave enforcing the contract');
    }
  }
});

test('the canonical wrapper still carries both behaviours whose absence was the defect', () => {
  // A hash check alone cannot catch a re-vendor from a stale source that re-records the hash.
  const src = readFileSync(path.join(REPO, 'ops/monitoring/send_telegram.sh'), 'utf8');
  const logDefs = src.split('\n').filter((l) => l.trimStart().startsWith('log()'));
  assert.equal(logDefs.length, 1, 'expected exactly one log() definition');
  assert.match(logDefs[0], /\|\| true/,
    'log() lost its fail-open — a logging failure can abort the wrapper and swallow an alert ' +
    '[OPS-AUTOPUB-FULL-REVIEW-FIX-W1 C5]');
  for (const tok of ['ALGOVAULT_TG_TEST_INERT', 'NODE_TEST_CONTEXT', 'VITEST', 'SUPPRESSED_TEST_CONTEXT']) {
    assert.ok(src.includes(tok),
      `test-context gate is missing "${tok}" — ALGOVAULT_TG_TEST_INERT=1 becomes a no-op and a ` +
      'gate run pages the operator then self-suppresses for 24h [OPS-AUTOPUB-TEST-ALERT-LEAK-W1]');
  }
  assert.ok(src.indexOf('ALGOVAULT_TG_TEST_INERT') < src.indexOf('SUPPRESSED_COOLDOWN'),
    'the test gate must precede the cooldown gate, or a test run mutates production alert state');
});

test('self-check: the detectors fire on a known-bad fixture (both directions)', () => {
  const ancestor = 'set -euo pipefail\nlog() { echo "$*" >> "$LOG"; }\nlog "SUPPRESSED_COOLDOWN"\n';
  const defs = ancestor.split('\n').filter((l) => l.trimStart().startsWith('log()'));
  assert.ok(defs.length === 1 && !/\|\| true/.test(defs[0]), 'fail-open detector would not fire');
  assert.ok(!ancestor.includes('ALGOVAULT_TG_TEST_INERT'), 'gate detector would not fire');
  // RFC-5737 documentation address on purpose: the fixture must exercise the regex without
  // adding a fresh occurrence of a real host address to a PUBLIC repo.
  assert.ok(/\b\d{1,3}(\.\d{1,3}){3}\b/.test('192.0.2.1'), 'address detector would not fire');
});

/**
 * OPS-SOT-PARITY-PHASE-AND-NOTIFY-RECORD-W1 CH1 — the heartbeat key is a CONTRACT between two
 * separately-installed artifacts, and nothing else asserts it.
 *
 * `declaration-sync.sh` WRITES `resolved:<name>=<sha>` into the heartbeat; the reconciler READS
 * it back through `RESOLVED_KEY_PREFIX`. If either side changes the spelling, the reconciler
 * simply finds no key and every propagation-lag sample reverts to DRIFTED — the exact six-false-
 * pages behaviour this wave retired, silently restored, with both files' own self-tests green
 * (each is hermetic and neither can see the other). A cross-language contract needs a
 * cross-artifact assertion; that is the whole lesson of the `send_telegram.sh` divergence above.
 */
test('the sync and the reconciler agree on the resolved-sha heartbeat key', () => {
  const sync = readFileSync(path.join(REPO, 'ops/monitoring/declaration-sync.sh'), 'utf8');
  const recon = readFileSync(path.join(REPO, 'ops/monitoring/monitoring-inventory-reconcile.py'), 'utf8');

  assert.match(sync, /printf 'resolved:%s=%s\\n'/,
    'declaration-sync.sh no longer writes the resolved-sha line — SOT_PARITY loses its only '
    + 'discriminator between propagation lag and a sync that is not landing');
  const m = recon.match(/^RESOLVED_KEY_PREFIX = "([^"]+)"/m);
  assert.ok(m, 'the reconciler no longer declares RESOLVED_KEY_PREFIX');
  assert.equal(m[1], 'resolved:',
    `the reconciler reads "${m[1]}" but the sync writes "resolved:" — the key drifted apart`);

  // Both terminal per-file outcomes must record. UNCHANGED is the one that matters most: it is
  // what a healthy steady state looks like, so losing it would disable the fix on exactly the
  // runs where it is load-bearing.
  const recordCalls = sync.split('\n').filter((l) => /^\s*record_resolved "\$name" "\$new_h"/.test(l));
  assert.equal(recordCalls.length, 2,
    `expected record_resolved on BOTH the UNCHANGED and SYNCED branches, found ${recordCalls.length}`);

  // And the reconciler must still refuse a non-sha value, or the key becomes a mute button.
  assert.match(recon, /len\(v\) == 64 and all\(c in "0123456789abcdef" for c in v\)/,
    'the resolved-sha validator was removed — any string could then buy suppression');
});

test('self-check: the heartbeat-key detectors fire on a known-bad fixture', () => {
  const badSync = 'record_resolved() { :; }\n';
  assert.ok(!/printf 'resolved:%s=%s\\n'/.test(badSync), 'writer detector would not fire');
  const badRecon = 'RESOLVED_KEY_PREFIX = "resolvedsha:"\n';
  assert.notEqual(badRecon.match(/^RESOLVED_KEY_PREFIX = "([^"]+)"/m)[1], 'resolved:',
    'key-drift detector would not fire');
});

/**
 * OPS-FIRST-INSTALL-BACKUP-RATCHET-W1 — the gate that closes the NO_BACKUP class.
 *
 * ── THE CLASS, MEASURED ─────────────────────────────────────────────────────────────────────
 * `NO_BACKUP` asserts that a load-bearing host artifact is RECOVERABLE. The ONLY sanctioned path
 * that takes the first-install backup satisfying it is `ops/scripts/install-monitoring-artifact.sh`.
 * Over thirteen days, FIVE separate waves installed by hand instead and paged 24h later:
 *
 *   deploy-drift-canary             OPS-DEPLOY-PROVENANCE-AND-VERDICT-CLASS-W1   2026-08-20
 *   algovault-bot-referral-…-drain  REFERRAL-PARITY-NOTIFS-W1                    2026-08-22
 *   detector-envelope[-schema]      OPS-MONITORING-SIGNAL-CONTRACT-W1            2026-08-25
 *   edge-crawler-report-canary      GEO-EDGE-LOG-VISIBILITY-W1                   2026-09-02
 *
 * Five waves, five authors, one mistake, while the inventory grew 68 → 95 rows. Fixing the fifth
 * by hand would be the fifth lane fix. CLAUDE.md: the 4th same-class occurrence MUST build a gate
 * that makes the class structurally impossible.
 *
 * ── WHY A COUNT AND NOT A LIST ──────────────────────────────────────────────────────────────
 * 45 incumbent rows predate the stamp. An allow-LIST of 45 ids would be a maintained exemption
 * register — the anti-pattern this repo already refuses elsewhere — and every future reader would
 * have to decide whether a given id belongs on it. A COUNT cannot be argued with: it may fall as
 * waves reinstall through the tool, and any NEW unstamped row pushes it up and fails. Same idiom
 * as COVERAGE_FLOOR above, opposite direction.
 *
 * ── WHY THIS CAN LIVE IN A HOST-FREE TEST ───────────────────────────────────────────────────
 * The gate cannot ask "does a .bak exist on signal-1" — CI has no host access, and a gate that
 * fails open on network is not a gate. So the installer STAMPS the row it installed, and this
 * asserts the stamp. The backup and the stamp are produced by the same run: you cannot have the
 * stamp without having taken the backup, which is what turns a 24h-late detection into a
 * commit-time refusal.
 */
const UNSTAMPED_CEILING = 25; // 2026-10-02, OPS-HOST-AUTO-REBOOT-SIGNAL1-PROMOTE-W1: measured 25 once
// kernel-auto-reboot, aoe-peer-watchdog and cron-interlock-registry-aoe1 were installed through the tool
// (origin/main read 28). Previously 32 at 2026-09-30, OPS-ALARM-SINGLE-DERIVATION-W1: measured 32 once
// send_telegram.sh was installed through the tool (first_install 20260930T064159Z). Previously
// 33 at 2026-09-29, OPS-POSTGRES-CPU-WINDOW-INTEGRITY-W1: measured 33 once
// postgres-cpu-snapshot and postgres-cpu-autopilot were installed through the tool (c21cc992).
// 2026-09-27, OPS-AOE-LIVENESS-SUPPRESS-W2-V2: measured 35 once
// aoe-output-liveness-canary was reinstalled through the tool; origin/main read 36 while the ceiling sat at 38.
// 2026-09-14, OPS-DRIFT-ALERT-GENERATORS-W1: measured 38 once that wave's
// installs stamped deploy-drift-canary, outcome-backfill-freshness, declaration-sync and
// monitoring-inventory-reconcile (origin/main read 40 before the last two). The 2026-09-02 baseline was 44:
// 45 qualifying rows predated the stamp, and edge-crawler-report-canary was installed through the tool.
// This number may only ever go DOWN. Never raise it to make a commit pass — raising it is exactly
// the "register a load-bearing artifact without a sanctioned install" act the gate exists to stop.

const needsFirstInstall = (r) =>
  r.install_state === 'installed'
  && r.criticality === 'load-bearing'
  && !r.repo_resident
  && Boolean(r.sha256);

test('a newly-registered load-bearing artifact carries proof of a sanctioned install', () => {
  const qualifying = rows.filter(needsFirstInstall);
  assert.ok(qualifying.length > 0, 'vacuity: no qualifying rows — the predicate stopped matching');

  const unstamped = qualifying.filter((r) => {
    const fi = r.first_install;
    return !(fi && typeof fi === 'object' && typeof fi.at === 'string' && fi.at.trim() !== ''
             && typeof fi.by === 'string' && fi.by.includes('install-monitoring-artifact'));
  });

  assert.ok(
    unstamped.length <= UNSTAMPED_CEILING,
    `${unstamped.length} load-bearing rows lack a \`first_install\` stamp; the ceiling is `
    + `${UNSTAMPED_CEILING} and it may only ever FALL.\n`
    + `New/newly-unstamped: ${unstamped.slice(0, 8).map((r) => r.id).join(', ')}\n`
    + 'A load-bearing host artifact must be installed with:\n'
    + '    ops/scripts/install-monitoring-artifact.sh <row-id> --apply\n'
    + 'which takes the first-install backup NO_BACKUP asserts AND writes this stamp. Installing by '
    + 'hand skips both and pages ~24h later. Do NOT raise the ceiling.',
  );
});

test('the ratchet is honest about its own direction', () => {
  const unstamped = rows.filter(needsFirstInstall).filter((r) => !r.first_install);
  // If the estate has caught up, the ceiling is stale and should be lowered — a ceiling well above
  // the real count silently re-opens the class for that many future rows.
  assert.ok(
    UNSTAMPED_CEILING - unstamped.length <= 5,
    `the ceiling (${UNSTAMPED_CEILING}) now sits ${UNSTAMPED_CEILING - unstamped.length} above the `
    + `real count (${unstamped.length}); lower it to ${unstamped.length} — slack in a ratchet is `
    + 'room for the defect to come back unnoticed.',
  );
});

test('self-check: the stamp predicate rejects every near-miss shape', () => {
  const base = { install_state: 'installed', criticality: 'load-bearing', sha256: 'a'.repeat(64) };
  const bad = [
    undefined, null, 'yes', 42, {},
    { at: '', by: 'ops/scripts/install-monitoring-artifact.sh' },
    { at: '20260902T000000Z' },                                  // no `by`
    { by: 'ops/scripts/install-monitoring-artifact.sh' },        // no `at`
    { at: '20260902T000000Z', by: 'scp' },                       // installed by hand, claimed
  ];
  const stamped = (fi) => {
    const r = { ...base, first_install: fi };
    return !(r.first_install && typeof r.first_install === 'object'
             && typeof r.first_install.at === 'string' && r.first_install.at.trim() !== ''
             && typeof r.first_install.by === 'string'
             && r.first_install.by.includes('install-monitoring-artifact'));
  };
  for (const fi of bad) assert.ok(stamped(fi), `should NOT count as stamped: ${JSON.stringify(fi)}`);
  assert.ok(!stamped({ at: '20260902T000000Z', by: 'ops/scripts/install-monitoring-artifact.sh' }),
    'a genuine stamp must count');
  // And the installer must still be the thing that writes it.
  const inst = readFileSync(path.join(REPO, 'ops/scripts/install-monitoring-artifact.sh'), 'utf8');
  assert.match(inst, /stamp_first_install/,
    'the installer no longer stamps first_install — the ratchet would then block every future '
    + 'sanctioned install, which is the gate eating its own users');
  assert.match(inst, /"first_install"\]\s*=|\["first_install"\]|first_install/,
    'the installer must write the first_install key the ratchet reads');
});
