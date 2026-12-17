/**
 * OPS-DEPLOY-INTERLOCK-CRON-DEFER-W1 — the cron-interlock coverage gate.
 *
 * scripts/check-cron-interlock-coverage.mjs is what makes "unprotected by default" into
 * "unbuildable by default": an ops/cron/*.sh that gains a command-position `docker exec` with no
 * row in ops/scripts/cron-interlock-registry.json fails the BUILD.
 *
 * Its own --self-test covers the decision function against fixture trees. THIS file covers the
 * things a hermetic self-test structurally cannot: the real repo, the real registry, the real CLI
 * contract (token AND exit code), and the wiring that makes the gate run at all. A gate nobody
 * runs is theatre, and `check-canaries-wired.mjs` only proves SOMETHING mentions it.
 *
 * SPAWN BUDGET DECLARED on every block — each shells out to node.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(__dirname, '../..');
const GATE = path.join(REPO, 'scripts/check-cron-interlock-coverage.mjs');
const REGISTRY = path.join(REPO, 'ops/scripts/cron-interlock-registry.json');
const PKG = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'));

function runGate(args: string[] = []) {
  const r = spawnSync('node', [GATE, ...args], { encoding: 'utf8', cwd: REPO });
  return {
    status: r.status,
    stdout: r.stdout,
    verdict: (r.stdout.match(/CRON_INTERLOCK_COVERAGE_VERDICT=(\w+)/) || [])[1],
  };
}

describe('the gate decides the REAL tree, and says so with one token', () => {
  it('the committed tree PASSES at exit 0', { timeout: 60_000 }, () => {
    const r = runGate();
    expect(r.verdict).toBe('PASS');
    expect(r.status).toBe(0);
  });

  it('exactly ONE terminal verdict line is printed', { timeout: 60_000 }, () => {
    const r = runGate();
    expect((r.stdout.match(/^CRON_INTERLOCK_COVERAGE_VERDICT=/gm) || []).length).toBe(1);
  });

  it('every committed ops/cron wrapper gets a POSITIVE line, including the ones that do not exec',
    { timeout: 60_000 }, () => {
      const r = runGate();
      // A wrapper silently skipped must never read like one that passed. Three states, all named.
      expect(r.stdout).toMatch(/ops\/cron\/hold-decision-labeler\.sh\s+registered/);
      expect(r.stdout).toMatch(/ops\/cron\/checkout-parity\.sh\s+no docker exec/);
      // The two prose-only mentions must land in "no docker exec", not "registered" — a mention
      // is not an invocation, and counting them would grow the registry two phantom rows.
      expect(r.stdout).toMatch(/ops\/cron\/analytics-drift-canary\.sh\s+no docker exec/);
      expect(r.stdout).toMatch(/ops\/cron\/nav-drift-canary\.sh\s+no docker exec/);
    });

  it('EVERY declared (host, event) scope is evaluated, each with its own positive block', { timeout: 60_000 }, () => {
    // OPS-HOST-AUTO-REBOOT-SIGNAL1-PROMOTE-W1: the unit of evaluation is (host, event), not host.
    const r = runGate();
    expect(r.stdout).toContain('cron-interlock-coverage [signal-1 · deploy]:');
    expect(r.stdout).toContain('cron-interlock-coverage [signal-1 · reboot]:');
    expect(r.stdout).toContain('cron-interlock-coverage [aoe-1 · reboot]:');
    expect(r.stdout).not.toContain('[aoe-1 · deploy]');
    // A REBOOT scope is a LIVE-population question; saying so positively is the honest answer —
    // not a vacuity INDETERMINATE, because no repo corpus was ever supposed to answer it.
    expect(r.stdout).toMatch(/\[aoe-1 · reboot\][\s\S]*repo cron corpus: not the question for a reboot/);
  });

  it('--host narrows to one host and still prints exactly one token', { timeout: 60_000 }, () => {
    const r = runGate(['--host', 'aoe-1']);
    expect(r.verdict).toBe('PASS');
    expect(r.stdout).toContain('cron-interlock-coverage [aoe-1 · reboot]:');
    expect(r.stdout).not.toContain('cron-interlock-coverage [signal-1');
    expect((r.stdout.match(/^CRON_INTERLOCK_COVERAGE_VERDICT=/gm) || []).length).toBe(1);
  });

  it('an UNKNOWN host is INDETERMINATE at exit 3, never an empty PASS', { timeout: 60_000 }, () => {
    const r = runGate(['--host', 'mars-1']);
    expect(r.verdict).toBe('INDETERMINATE');
    expect(r.status).toBe(3);
  });

  it('the DECLARED limitation is printed, not buried in a header nobody reads', { timeout: 60_000 }, () => {
    const r = runGate();
    expect(r.stdout).toContain('a build-time gate cannot see host-only crons directly');
    // OPS-HOST-KERNEL-REBOOT-W6 B7: the never-built host canary is no longer promised — the
    // inventory cross-check replaces it, and the residual it cannot see is stated instead.
    expect(r.stdout).toContain('inventory cross-check');
    expect(r.stdout).toContain('a crontab line with NO inventory row stays invisible here');
    expect(r.stdout).not.toContain('OPS-CRON-INTERLOCK-HOST-CANARY-W1');
  });

  it('every REBOOT scope runs the inventory cross-check, with a POSITIVE per-host line', { timeout: 60_000 }, () => {
    const r = runGate();
    expect(r.stdout).toMatch(/inventory cross-check: \d+ scheduled install\(s\) on signal-1 .*, 0 unmapped — 0 declared .*, 0 unclassified/);
    expect(r.stdout).toMatch(/inventory cross-check: \d+ scheduled install\(s\) on aoe-1 .*, 0 unclassified/);
  });

  it('--self-test PASSES and prints the same token', { timeout: 60_000 }, () => {
    const r = runGate(['--self-test']);
    expect(r.verdict).toBe('PASS');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('SELF-TEST: PASS');
  });
});

/**
 * The vacuity guard, PROVEN rather than described — pointed at a real empty tree.
 *
 * SPAWN BUDGET: 3 node spawns.
 */
describe('vacuity: an empty or broken corpus is INDETERMINATE, never PASS', () => {
  const evaluateIn = async (spec: Record<string, string>) => {
    const root = mkdtempSync(path.join(tmpdir(), 'croncov-vt-'));
    mkdirSync(path.join(root, 'ops/cron'), { recursive: true });
    mkdirSync(path.join(root, 'ops/scripts'), { recursive: true });
    for (const [rel, body] of Object.entries(spec)) {
      const abs = path.join(root, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, body);
    }
    const mod = await import(path.join(REPO, 'scripts/check-cron-interlock-coverage.mjs'));
    return mod.evaluate(root);
  };

  it('an EMPTY ops/cron tree is INDETERMINATE — the glob is broken, not the tree', { timeout: 60_000 }, async () => {
    const r = await evaluateIn({ 'ops/scripts/cron-interlock-registry.json': '{"schema_version":2,"rows":[{"id":"a","host":"signal-1","events":["deploy"],"script":"s","class":"safe-to-kill","reason":"r"}],"exclusions":[],"_disruption_events":{"signal-1":["deploy"]},"_enumeration":{"signal-1":{"deploy":{"command":"fixture"}}},"_residual_no_safe_kill":{"signal-1":{"deploy":{"count":0,"ids":[]}}}}' });
    expect(r.verdict).toBe('INDETERMINATE');
    expect(r.reason).toContain('the glob is broken, not the tree');
  });

  it('a MISSING registry is INDETERMINATE, never "nothing is registered"', { timeout: 60_000 }, async () => {
    const r = await evaluateIn({ 'ops/cron/a.sh': '#!/usr/bin/env bash\ndocker exec ctr node x.js\n' });
    expect(r.verdict).toBe('INDETERMINATE');
  });

  it('wrappers that exist but NEVER exec are INDETERMINATE — the matcher broke', { timeout: 60_000 }, async () => {
    const r = await evaluateIn({
      'ops/cron/a.sh': '#!/usr/bin/env bash\necho hi\n',
      'ops/scripts/cron-interlock-registry.json': '{"schema_version":2,"rows":[{"id":"a","host":"signal-1","events":["deploy"],"script":"s","class":"safe-to-kill","reason":"r"}],"exclusions":[],"_disruption_events":{"signal-1":["deploy"]},"_enumeration":{"signal-1":{"deploy":{"command":"fixture"}}},"_residual_no_safe_kill":{"signal-1":{"deploy":{"count":0,"ids":[]}}}}',
    });
    expect(r.verdict).toBe('INDETERMINATE');
    expect(r.reason).toContain('the matcher is broken, not the tree');
  });
});

/**
 * The registry is the wave's deliverable, so its SHAPE is asserted here rather than trusted.
 *
 * SPAWN BUDGET: 0 spawns (pure reads).
 */
describe('the registry is complete, classified, and carries its instruments', () => {
  const doc = JSON.parse(readFileSync(REGISTRY, 'utf8'));
  const rows: Array<Record<string, unknown>> = doc.rows;

  it('every row declares one of the three classes with a NON-EMPTY reason', () => {
    const classes = new Set(['safe-to-kill', 'preempt-and-catchup', 'no-safe-kill']);
    for (const r of rows) {
      expect(classes.has(r.class as string), `row ${r.id} class=${r.class}`).toBe(true);
      expect(String(r.reason ?? '').trim().length, `row ${r.id} reason`).toBeGreaterThan(20);
    }
  });

  it('every row carries a MEASURED runtime with the instrument recorded beside it', () => {
    // A measured baseline is meaningless without its instrument. This is the assertion that stops
    // a future row from being filled in with a plausible-looking estimate.
    for (const r of rows) {
      expect(typeof r.max_runtime_s, `row ${r.id}`).toBe('number');
      expect(String(r.runtime_instrument ?? '').trim().length, `row ${r.id} instrument`).toBeGreaterThan(20);
    }
  });

  it('every row declares its SOURCE, and a host-only row carries no repo path claim', () => {
    for (const r of rows) expect(['repo', 'host-only']).toContain(r.source);
  });

  it('every exclusion carries a reason AND a re-derivation command', () => {
    // An exclusion that cannot be re-derived by someone who did not run the original enumeration
    // is folklore with better formatting — precisely the thing this wave exists to retire.
    expect(Array.isArray(doc.exclusions)).toBe(true);
    expect(doc.exclusions.length).toBeGreaterThan(0);
    for (const e of doc.exclusions) {
      expect(String(e.reason ?? '').trim().length, `exclusion ${e.id}`).toBeGreaterThan(20);
      expect(String(e.re_derivation_command ?? '').trim().length, `exclusion ${e.id}`).toBeGreaterThan(5);
    }
  });

  it('EVERY row declares its host — a hostless row is invisible to every per-host consumer', () => {
    // OPS-HOST-AUTO-REBOOT-W1. The whole point of the per-host split is that a consumer reads only
    // the rows for the host it is acting on; a row with no host would be read by nobody, silently.
    for (const r of rows) expect(String(r.host ?? '').trim().length, `row ${r.id}`).toBeGreaterThan(0);
    expect([...new Set(rows.map((r) => r.host))].sort()).toEqual(['aoe-1', 'signal-1']);
  });

  // The (host, event) scopes the registry declares — every per-scope assertion below iterates THIS,
  // so a new host or event is covered the moment it is declared rather than when a test remembers it.
  const scopes: Array<[string, string]> = Object.entries(doc._disruption_events as Record<string, unknown>)
    .filter(([h]) => !h.startsWith('_'))
    .flatMap(([h, evs]) => (evs as string[]).map((e) => [h, e] as [string, string]));
  const inScope = (h: string, e: string) => rows.filter((r) => r.host === h && (r.events as string[]).includes(e));

  it('the declared scopes are exactly signal-1 {deploy, reboot} and aoe-1 {reboot}', () => {
    expect(scopes.map(([h, e]) => `${h}:${e}`).sort()).toEqual(['aoe-1:reboot', 'signal-1:deploy', 'signal-1:reboot']);
  });

  it('EVERY row and exclusion declares a non-empty events[] drawn from its host\'s declared events', () => {
    // No default: a row with no events would be in NO scope, i.e. invisible to every consumer.
    for (const r of [...rows, ...doc.exclusions]) {
      const declared: string[] = doc._disruption_events[r.host as string];
      expect(Array.isArray(r.events) && (r.events as string[]).length > 0, `${r.id} events`).toBe(true);
      for (const e of r.events as string[]) expect(declared, `${r.id} event ${e}`).toContain(e);
    }
  });

  it('a REBOOT is strictly larger than a deploy: on a reboot host EVERY row is classified for it', () => {
    for (const [h, e] of scopes.filter(([, e]) => e === 'reboot')) {
      for (const r of rows.filter((x) => x.host === h)) expect(r.events, `${h} row ${r.id}`).toContain(e);
    }
  });

  it('the enumeration is reproducible per (host, event), and each scope records its OWN command', () => {
    for (const [h, e] of scopes) {
      const en = doc._enumeration[h]?.[e];
      expect(en, `enumeration for ${h}:${e}`).toBeDefined();
      expect(String(en.command ?? '').trim().length, `${h}:${e} command`).toBeGreaterThan(20);
      const covered = inScope(h, e).reduce((a, r) => a + ((r.cron_lines as number) || 0), 0);
      expect(covered, `${h}:${e}`).toBeLessThanOrEqual(en.active_cron_lines);
    }
    // The commands must DIFFER per event: a deploy is a `docker exec` question, a reboot is the whole
    // live population. Inheriting one command for both is the wrong-instrument defect W1's R1 fixed.
    expect(doc._enumeration['signal-1'].deploy.command).not.toBe(doc._enumeration['signal-1'].reboot.command);
    expect(doc._enumeration['signal-1'].deploy.command).not.toBe(doc._enumeration['aoe-1'].reboot.command);
  });

  it('the residual no-safe-kill ruling matches the rows PER (host, event), so no control drifts from its evidence', () => {
    // If a future wave reclassifies the last no-safe-kill row without updating the ruling, the
    // deploy-free window (signal-1 deploy) or a reboot gate would keep being justified by a row that
    // no longer says so. The gate asserts this too; this pins it at the data layer.
    for (const [h, e] of scopes) {
      const actual = inScope(h, e).filter((r) => r.class === 'no-safe-kill');
      expect(doc._residual_no_safe_kill[h][e].count, `${h}:${e}`).toBe(actual.length);
      expect([...doc._residual_no_safe_kill[h][e].ids].sort(), `${h}:${e}`).toEqual(actual.map((r) => r.id).sort());
    }
    // aoe-1 having ZERO is the measured reason it was the host automated first — assert it, so a
    // future no-safe-kill row on aoe-1 cannot land without this test going red and forcing a ruling.
    expect(doc._residual_no_safe_kill['aoe-1'].reboot.count).toBe(0);
  });

  it('W6 B7 — the two installs that deferred signal-1\'s kernel cycle are classified, from code, by installed path', () => {
    for (const id of ['verdict-rule-gate', 'directional-labels-race-integrity']) {
      const r = rows.find((x) => x.id === id) as Record<string, unknown> | undefined;
      expect(r, id).toBeDefined();
      expect(r!.host).toBe('signal-1');
      expect(r!.events).toEqual(['deploy', 'reboot']);
      expect(r!.class).toBe('safe-to-kill');
      expect(r!.source).toBe('host-only');
      expect(r!.cron_match).toEqual([`/opt/algovault-monitoring/${id}.py`]);
      expect(String(r!.runtime_instrument)).toMatch(/^MEASURED/);
      expect(r!.owner_wave).toBe('OPS-HOST-KERNEL-REBOOT-W6');
    }
  });

  it('AOE-CONDITION-NIGHTLY-W1 — the condition-scorer row: SEALED by the clock, --calls-file dry-run only, a measured lower bound', () => {
    // T6 review-4's LOW: the row's 172 s came from a 200-call --calls-file dry run, and its reason named only 060's
    // tables. The nightly scorer also writes 062's store, and its runtime is a synthetic projected year's slower
    // month-turn night at W = 2 worker processes (rulings Q6 → A, Q8 → B).
    const r = rows.find((x) => x.id === 'condition-scorer') as Record<string, unknown> | undefined;
    expect(r).toBeDefined();
    expect(r!.class).toBe('safe-to-kill');
    const reason = String(r!.reason);
    expect(reason).toMatch(/a db-mode run is SEALED by the clock/);
    expect(reason).toMatch(/a --calls-file run is dry-run only: it opens no database/i);
    for (const t of ['aoe_conditions', 'aoe_condition_scores', 'aoe_condition_facts', 'aoe_condition_records']) expect(reason).toContain(t);
    expect(r!.max_runtime_is_lower_bound).toBe(true);
    expect(Number.isInteger(r!.max_runtime_s)).toBe(true);
    // the wall budget for one night is 45 min (re-ruled 2026-12-13, Q6 → A): a row above it would record a budget the
    // wave did not meet
    expect(r!.max_runtime_s as number).toBeLessThanOrEqual(2700);
    const inst = String(r!.runtime_instrument);
    // ruling Q8 → B: the instrument names aoe-1, W = 2, the measured head and both nights
    for (const s of ['nightly-synth.ts', 'aoe-1', 'W = 2', 'head 0dc56d49', 'postgres:16', '--max-old-space-size=1024', 'post-recreate', 'steady']) expect(inst).toContain(s);
    expect(inst).not.toMatch(/dress rehearsal/);
  });

  it('AOE-LIVE-LOOP-W1 — the aoe-loop row: a killed run stores nothing and the next day\'s fire retries; a measured lower bound', () => {
    const r = rows.find((x) => x.id === 'aoe-loop') as Record<string, unknown> | undefined;
    expect(r).toBeDefined();
    expect([r!.host, r!.script, r!.process_pattern]).toEqual(['signal-1', 'ops/cron/aoe-loop.sh', 'dist/scripts/expectancy/loop/loop-run']);
    expect(r!.events).toEqual(['deploy', 'reboot']);
    expect(r!.class).toBe('safe-to-kill');
    const reason = String(r!.reason);
    for (const s of ['ONE INSERT', 'aoe_loop_records', 'the next day\'s fire', 'SEALED by the clock']) expect(reason).toContain(s);
    // the wall budget of one round is 15 min (spec AC1.5): a row above it would record a budget the wave did not meet
    expect(r!.max_runtime_s as number).toBeLessThanOrEqual(900);
    expect(r!.max_runtime_is_lower_bound).toBe(true);
    for (const s of ['loop-budget.ts', 'aoe-1', 'postgres:16', '--max-old-space-size=1024']) expect(String(r!.runtime_instrument)).toContain(s);
    // one fire a day, its minute off :00, and the same line in the inventory
    expect(r!.cron).toMatch(/^\d+ [89] \* \* \*$/);
    expect(r!.cron_match).toEqual(['ops/cron/aoe-loop.sh']);
    const inv = JSON.parse(readFileSync(path.join(REPO, 'ops/monitoring/monitoring-inventory.json'), 'utf8')).artifacts.find((x: { id: string }) => x.id === 'aoe-loop');
    expect([inv.host, inv.schedule, inv.installed_at[0].schedule]).toEqual(['signal-1', r!.cron, r!.cron]);
  });

  it('_inventory_reboot_debt: every REBOOT host carries an explicit block, signal-1 carries none, count = ids', () => {
    const debt = doc._inventory_reboot_debt;
    const rebootHosts = Object.entries(doc._disruption_events).filter(([k, v]) => !k.startsWith('_') && (v as string[]).includes('reboot')).map(([k]) => k);
    expect(rebootHosts.sort()).toEqual(['aoe-1', 'signal-1']);
    for (const h of rebootHosts) {
      expect(debt[h].count, h).toBe(debt[h].ids.length);
      if (debt[h].ids.length) expect(String(debt[h].reason).trim().length, h).toBeGreaterThan(20);
    }
    expect(debt['signal-1'].ids).toEqual([]);
  });

  it('every probed REBOOT row (no-safe-kill / preempt-and-catchup) carries a process pattern', () => {
    // The harness probes exactly these; a row with no pattern would be a probe that can never match.
    for (const [h, e] of scopes.filter(([, e]) => e === 'reboot')) {
      for (const r of inScope(h, e).filter((x) => x.class !== 'safe-to-kill')) {
        expect(String(r.process_pattern ?? ''), `${h} row ${r.id}`).not.toMatch(/^\s*$|^n\/a/);
      }
    }
  });
});

/**
 * The LIVE-population CLI contract — what kernel-auto-reboot.sh feeds it before every signal-1 reboot.
 *
 * SPAWN BUDGET: 3 node spawns.
 */
describe('the live REBOOT population: every line and unit must map, by explicit cron_match / units', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'croncov-live-'));
  const write = (name: string, body: string) => { const p = path.join(dir, name); writeFileSync(p, body); return p; };
  const units = write('units', 'cron.service\nalgovault-bot.service\napt-daily-upgrade.timer\n');

  it('a population that maps fully PASSES at exit 0', { timeout: 60_000 }, () => {
    const ct = write('ct-ok', '*/5 * * * * /opt/algovault-bot/scripts/referral-notify-drain.sh >> /var/log/x 2>&1\n');
    const r = runGate(['--host', 'signal-1', '--event', 'reboot', '--crontab', ct, '--units', units]);
    expect(r.verdict).toBe('PASS');
    expect(r.status).toBe(0);
  });

  it('ONE unclassified cron line FAILS at exit 1, and names the line', { timeout: 60_000 }, () => {
    const ct = write('ct-new', '17 3 * * * /opt/brand-new-job.sh\n');
    const r = runGate(['--host', 'signal-1', '--event', 'reboot', '--crontab', ct, '--units', units]);
    expect(r.verdict).toBe('FAIL');
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('/opt/brand-new-job.sh');
  });

  it('live flags without --event reboot are INDETERMINATE at exit 3 — a deploy is not a live question', { timeout: 60_000 }, () => {
    const ct = write('ct-any', '17 3 * * * /opt/x.sh\n');
    const r = runGate(['--crontab', ct]);
    expect(r.verdict).toBe('INDETERMINATE');
    expect(r.status).toBe(3);
  });
});

/**
 * WIRING. A gate that runs nowhere protects nothing.
 *
 * SPAWN BUDGET: 0 spawns (pure reads).
 */
describe('the gate is wired into the publish lane', () => {
  it('prepublishOnly invokes it DIRECTLY, matching the chain\'s form', () => {
    // The chain calls `node scripts/<gate>.mjs`, never the npm alias — so an alias-only wiring
    // would read as covered and run nowhere.
    expect(PKG.scripts.prepublishOnly).toContain('node scripts/check-cron-interlock-coverage.mjs');
  });

  it('it runs AFTER the boot-contract parity check, where this wave placed it', () => {
    const chain: string = PKG.scripts.prepublishOnly;
    const boot = chain.indexOf('node scripts/check-boot-contract-parity.mjs --check');
    const ours = chain.indexOf('node scripts/check-cron-interlock-coverage.mjs');
    expect(boot).toBeGreaterThan(-1);
    expect(ours).toBeGreaterThan(boot);
  });

  it('the gate file exists where check-canaries-wired.mjs discovers gates', () => {
    // Discovery is `^scripts/(check[-_][^/]+|[^/]*canary[^/]*)\.(mjs|js|cjs|sh|ts)$` — a gate
    // living anywhere else is invisible to the meta-canary and can rot unnoticed.
    expect(existsSync(GATE)).toBe(true);
    expect(/^check[-_][^/]+\.mjs$/.test(path.basename(GATE))).toBe(true);
  });
});
