/**
 * OPS-ALERT-REGISTRY-DECLARE-W1 CH2 — the consumption-derived declaration corpus.
 *
 * This file is also the WIRING for scripts/check-declaration-coverage.mjs. An unwired gate is
 * theatre, and this repo has shipped that exact defect before — `check-canaries-wired.mjs` exists
 * to fail the build on it.
 *
 * The gate it wires retires: "a gate derives its corpus from a hand-maintained list, so it is
 * structurally blind to exactly the omission it was built to catch — and reports PASS while
 * asserting less than it claims." Measured instance: tests/unit/declaration-sync.test.ts derives
 * its corpus from monitoring-inventory.json, so a row that expressed its host copy through
 * `installed_at[].path` instead of `host_path` was classified `'no host copy exists'` and the
 * SIXTH silent omission shipped green.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync, mkdirSync, cpSync, readFileSync, writeFileSync, rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluate, declarationCandidates, consumerFiles, declaredSet, declaredSources, NOT_A_CONSUMER, NAMED_IN_MAIN_ONLY,
} from '../../scripts/check-declaration-coverage.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = join(REPO, 'scripts', 'check-declaration-coverage.mjs');

const run = (args = []) => {
  try {
    return { out: execFileSync('node', [SCRIPT, ...args], { encoding: 'utf8' }), code: 0 };
  } catch (e) {
    return { out: `${e.stdout ?? ''}${e.stderr ?? ''}`, code: e.status ?? 1 };
  }
};

/**
 * A throwaway copy of the real ops/ tree, so a mutation proof never touches the checkout — INCLUDING the
 * committed home of every SOURCED declaration (a DECLARATIONS 5th field outside ops/monitoring,
 * OPS-DRIFT-ALERT-GENERATORS-W1). Copying only ops/monitoring + ops/cron made the untouched copy
 * INDETERMINATE the day cron-interlock-registry.json became a sourced row: the gate correctly refuses to
 * count a declared source whose file is absent, so a partial copy is no longer "the real tree".
 */
function scratchTree() {
  const root = mkdtempSync(join(tmpdir(), 'declcov-test-'));
  mkdirSync(join(root, 'ops'), { recursive: true });
  cpSync(join(REPO, 'ops/monitoring'), join(root, 'ops/monitoring'), { recursive: true });
  cpSync(join(REPO, 'ops/cron'), join(root, 'ops/cron'), { recursive: true });
  for (const { source } of declaredSources(REPO) ?? []) {
    mkdirSync(dirname(join(root, source)), { recursive: true });
    cpSync(join(REPO, source), join(root, source));
  }
  return root;
}

test("a copy MISSING a sourced declaration's committed file is INDETERMINATE and names it — never PASS", () => {
  const sources = declaredSources(REPO) ?? [];
  assert.ok(sources.length > 0, 'no sourced declaration exists — this assertion would be vacuous');
  const root = scratchTree();
  try {
    assert.equal(evaluate(root).verdict, 'PASS', 'control: the complete scratch copy must pass');
    for (const { source } of sources) rmSync(join(root, source));
    const after = evaluate(root);
    assert.equal(after.verdict, 'INDETERMINATE');
    for (const { name } of sources) assert.ok(after.reason.includes(name), `${name} is not named in: ${after.reason}`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the gate passes against the live tree, with exactly one verdict token', () => {
  const { out, code } = run();
  assert.equal(code, 0, `gate failed:\n${out}`);
  const tokens = out.split('\n').filter((l) => /^DECLARATION_COVERAGE_VERDICT=(PASS|FAIL|INDETERMINATE)$/.test(l));
  assert.equal(tokens.length, 1, 'exactly one terminal verdict token');
  assert.match(out, /^DECLARATION_COVERAGE_VERDICT=PASS$/m);
});

test('the gate --self-test passes and is not vacuous', () => {
  const { out, code } = run(['--self-test']);
  assert.equal(code, 0, out);
  const n = Number(out.match(/SELF-TEST: PASS — (\d+) checks/)?.[1] ?? 0);
  assert.ok(n >= 15, `self-test ran only ${n} checks — a shrinking self-test is a silent narrowing`);
});

test('it emits POSITIVE per-candidate output — a skipped file must not read like a passing one', () => {
  const { out } = run();
  for (const name of declarationCandidates(REPO)) {
    assert.ok(out.includes(name), `${name} has no line of its own in the gate output`);
  }
  // An excused file must not read like a file nobody names: its line says who names it, and where.
  for (const [file, script] of NAMED_IN_MAIN_ONLY) {
    const line = out.split('\n').find((l) => l.includes(` ${file} `)) ?? '';
    assert.ok(line.endsWith(`named in main only by ${script}`), `the line of ${file} reads: ${line}`);
  }
});

test('REMOVING the registry row from a scratch copy turns it FAIL — the day-one catch', () => {
  const root = scratchTree();
  try {
    assert.equal(evaluate(root).verdict, 'PASS', 'control: the untouched scratch copy must pass');
    const p = join(root, 'ops/monitoring/declaration-sync.sh');
    writeFileSync(p, readFileSync(p, 'utf8').replace(/^\s*"alert-registry\.json\|.*\n/m, ''));
    const after = evaluate(root);
    assert.equal(after.verdict, 'FAIL');
    assert.deepEqual(after.violations.map((v) => v.file), ['alert-registry.json']);
    // The failure must name the CONSUMER, not just the file — a bare assertion is not actionable.
    assert.ok(after.violations[0].readers.includes('send_telegram.sh'));
    assert.ok(after.violations[0].readers.includes('monitoring-inventory-reconcile.py'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('it would have caught ALL FIVE historical omissions, not only the sixth', () => {
  // OPS-DECLARATION-SYNC-YAML-W1 found five host-consumed declarations with no sync path. Remove
  // them from a scratch copy and the consumption scan must surface every one — that is the claim
  // "it would have caught them on day one", asserted rather than asserted-in-prose.
  const HISTORICAL = [
    'website-drift-manifest.yaml', 'postgres-cpu-autopilot-registry.yaml',
    'recommendation-drift-manifest.yaml', 'venue-slo-tiers.json',
    'OPS-SEED-ORCHESTRATOR-W1-baseline.json',
  ];
  const root = scratchTree();
  try {
    const p = join(root, 'ops/monitoring/declaration-sync.sh');
    let src = readFileSync(p, 'utf8');
    for (const name of HISTORICAL) {
      src = src.replace(new RegExp(`^\\s*"${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\|.*\n`, 'm'), '');
    }
    writeFileSync(p, src);
    const after = evaluate(root);
    assert.equal(after.verdict, 'FAIL');
    assert.deepEqual(after.violations.map((v) => v.file).sort(), [...HISTORICAL].sort());
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('declaration-sync.sh is excluded from the consumer set — else the check is circular', () => {
  assert.equal(NOT_A_CONSUMER.has('declaration-sync.sh'), true);
  assert.equal(consumerFiles(REPO).some((c) => c.name === 'declaration-sync.sh'), false);
});

/**
 * Calls that open or build a path on the host from REQUEST_PATH, over as many lines as they take, and
 * from a name REQUEST_PATH was stored in first. The name is a path in the repository; its uses are git
 * arguments. A host copy could be read through the constant without ever spelling the filename again,
 * so the filename's one mention alone proves nothing.
 */
const hostUses = (source) => {
  const code = source.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const names = new Set(['REQUEST_PATH']); // the walk also visits what it adds: a copy of a copy counts
  for (const name of names) {
    const stored = new RegExp(`^\\s*(\\w+)\\s*=(?!=)(?!.*\\b(?:git|build_commit)\\().*\\b${name}\\b`, 'gm');
    for (const [, copy] of code.matchAll(stored)) names.add(copy);
  }
  const all = [...names].join('|');
  return code.match(new RegExp(`\\b(?:open|Path|basename|join)\\((?:[^()]|\\([^()]*\\))*?\\b(?:${all})\\b`, 'g')) ?? [];
};

/** Every code line of client-route-switch.py that names REQUEST_PATH: its own value, git, the self-test. */
const REQUEST_PATH_LINES = [
  'REQUEST_PATH = "ops/monitoring/client-route-request.json"',
  'if changed != [REQUEST_PATH] or git("rev-parse", commit + "^") != git("rev-parse", MAIN):',
  'raise Refused("a push may change %s and nothing else; this one changes %s" % (REQUEST_PATH, changed))',
  'if git("ls-tree", "--name-only", MAIN, REQUEST_PATH) and git("show", "%s:%s" % (MAIN, REQUEST_PATH)) == body:',
  'commit = build_commit(REQUEST_PATH, body, subject)',
  'return json.loads(self.at_origin("show", "%s:%s" % (MAIN, REQUEST_PATH)))',
  '== (w.head_before, REQUEST_PATH + "\\n", "algovault@hetzner.local algovault@hetzner.local"))',
  'check("it refuses the request file when another path travels with it", lambda: refused([RECORD_PATH, REQUEST_PATH]))',
];
const requestPathLines = (source) => source.split('\n')
  .filter((l) => /\bREQUEST_PATH\b/.test(l) && !/^\s*#/.test(l)).map((l) => l.trim());

test('a host path built from REQUEST_PATH is caught, a git argument is not', () => {
  const caught = [
    '(Path(__file__).parent / Path(REQUEST_PATH).name).read_text()',
    'open("/opt/algovault-monitoring/" + os.path.basename(REQUEST_PATH)).read()',
    // Over two lines: the name stored first, then opened; and the constant on the line after `open(`.
    'NAME = REQUEST_PATH.split("/")[-1]\nopen("/opt/algovault-monitoring/" + NAME).read()',
    'open(\n    "/opt/algovault-monitoring/" + REQUEST_PATH.split("/")[-1]).read()',
  ];
  const clean = readFileSync(join(REPO, 'ops/monitoring/client-route-switch.py'), 'utf8');
  for (const line of caught) assert.equal(hostUses(`${clean}\n${line}\n`).length, 1, line);
  assert.deepEqual(hostUses('# open(REQUEST_PATH)\ncommit = build_commit(REQUEST_PATH, body, subject)\nopen(commit)'), []);
});

test('client-route-switch.py names REQUEST_PATH on these lines only, so a new use is read by a person', () => {
  const clean = readFileSync(join(REPO, 'ops/monitoring/client-route-switch.py'), 'utf8');
  assert.deepEqual(requestPathLines(clean), REQUEST_PATH_LINES);
  const added = 'body = read_beside_me(REQUEST_PATH)';
  assert.deepEqual(requestPathLines(`${clean}\n    ${added}\n`), [...REQUEST_PATH_LINES, added]);
});

test('a file excused as "named in main only" really is one, and only for its own script', () => {
  assert.deepEqual([...NAMED_IN_MAIN_ONLY], [['client-route-request.json', 'client-route-switch.py']]);
  for (const [file, script] of NAMED_IN_MAIN_ONLY) {
    assert.ok(declarationCandidates(REPO).includes(file), `${file} is gone — drop its exception`);
    // Its one mention in code is the path in the repository. A host copy would sit beside the script.
    const code = readFileSync(join(REPO, 'ops/monitoring', script), 'utf8').split('\n')
      .filter((l) => l.includes(file) && !/^\s*#/.test(l) && !/^\s*\d\. this script pushes /.test(l));
    assert.deepEqual(code, [`REQUEST_PATH = "ops/monitoring/${file}"`]);
    assert.deepEqual(hostUses(readFileSync(join(REPO, 'ops/monitoring', script), 'utf8')), []);
    const root = scratchTree();
    try {
      writeFileSync(join(root, 'ops/monitoring/second-reader.py'), `open("${file}")\n`);
      const after = evaluate(root);
      assert.equal(after.verdict, 'FAIL');
      assert.deepEqual(after.violations, [{ file, readers: ['second-reader.py'] }]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
});

test('the derived corpus covers the declared set — no declared file lacks a real reader', () => {
  // The reverse direction. A declared file nothing reads is a file this repo pushes to two hosts
  // for no consumer — which is what ORPHAN exists to catch on the host side, caught here first.
  const r = evaluate(REPO);
  assert.equal(r.verdict, 'PASS');
  const declared = declaredSet(REPO);
  assert.ok(Array.isArray(declared) && declared.length >= 8);
  for (const name of declared) {
    assert.ok(r.derived.includes(name), `${name} is DECLARED but nothing under ops/ reads it`);
  }
});

test('the gate is wired into package.json and the prepublishOnly chain', () => {
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
  assert.match(pkg.scripts['declaration:coverage:check'] ?? '', /check-declaration-coverage\.mjs/);
  assert.match(pkg.scripts['declaration:coverage:selftest'] ?? '', /--self-test/);
  // Assert the SCRIPT, not the alias — the substantive claim is "the gate runs before publish",
  // and the chain invokes some entries directly and some through `npm run`.
  assert.match(pkg.scripts.prepublishOnly ?? '', /check-declaration-coverage\.mjs/);
});
