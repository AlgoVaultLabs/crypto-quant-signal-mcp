#!/usr/bin/env node
// @ts-check
/**
 * check-action-pins.mjs — no CI step may run third-party code that is fetched at run time.
 *
 * OPS-AUDIT-REMEDIATION-HIGH-W3-CI (SEC-38 · ED-01). SHARED PRIMITIVE: every repo that deploys to
 * signal-1 carries this file byte-identical. The installations, and the sha256 each copy must have,
 * are listed in crypto-quant-signal-mcp ops/ci/shared-ci-primitives.json. Change it there first.
 *
 * ── THE BUG CLASS ───────────────────────────────────────────────────────────────────────────
 * A pin covers the action, not what the action runs. cqsm pinned appleboy/ssh-action to a 40-hex
 * SHA (SEC-04's closure), and that pinned entrypoint.sh still downloaded drone-ssh from a GitHub
 * release (immutable=false), checked only that the file was non-empty, and ran it with the root
 * deploy key. The sibling repo handed the same key to appleboy/ssh-action@v1, a tag anyone with
 * write access upstream can move.
 *
 * ── THE RULE ────────────────────────────────────────────────────────────────────────────────
 * Every `uses:` in every workflow (.github/workflows/*.yml|yaml) and every local action
 * (.github/actions/** action.yml|yaml, plus any ./ action a `uses:` names) must be one of:
 *   LOCAL        ./<path>, and that action or workflow is committed in this tree. A ./ path that is
 *                not in the tree would be materialised at run time (someone else's checkout dropped
 *                into the workspace), which is the class itself.
 *   FIRST_PARTY  actions/<name>[/<path>]@<ref> — GitHub's own actions.
 *   ALLOWLISTED  <owner>/<repo>[/<path>]@<40-hex>, listed in ops/ci/action-pin-allowlist.json with a
 *                reviewed `note`: its pinned source fetches no executable without a checksum.
 * Anything else FAILS: a tag or branch ref, an unlisted SHA pin, docker://, a name with no ref.
 *
 * ── VERDICT ─────────────────────────────────────────────────────────────────────────────────
 * One terminal line ACTION_PIN_VERDICT=PASS|FAIL|INDETERMINATE; exit 0/1/3 via process.exitCode.
 * INDETERMINATE = could not verify: no workflow file, a file it cannot read or that does not look
 * like a workflow/action, a `uses` it cannot extract, an allowlist that is not valid JSON of the
 * declared shape, or ZERO `uses:` in the corpus (a scan that saw nothing never reads as clean).
 * FAIL outranks INDETERMINATE. An ABSENT allowlist is an empty one: it can only refuse more.
 * --self-test prints ACTION_PIN_SELFTEST=PASS|FAIL (exit 0/1); callers gate on both tokens.
 *
 * ── NO DEPENDENCIES, ON PURPOSE ─────────────────────────────────────────────────────────────
 * algovault-editorial runs this on a bare runner (no install step) under Node 20, so it carries a
 * line-level reader for the one key it needs instead of a YAML library. HONEST SCOPE of that
 * reader: block-style YAML as workflows are written — keys, `- ` sequences, `|`/`>` block scalars
 * (skipped as text), `#` comments, tab-free indentation. A `uses` inside a flow collection ({…}),
 * with its value on the next line, as an anchor/alias, or as a quoted string with escapes is
 * INDETERMINATE, never guessed. Not guarded: a committed workflow that overwrites a committed
 * local action at run time — that is a malicious commit to this repo, not a third-party fetch.
 *
 *   node scripts/check-action-pins.mjs [--root <dir>]   # scan a tree (default: this repo)
 *   node scripts/check-action-pins.mjs --self-test       # two-way, in memory, no disk, no network
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve, relative, sep, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const ALLOWLIST_PATH = 'ops/ci/action-pin-allowlist.json';
export const WORKFLOW_DIR = '.github/workflows';
export const ACTIONS_DIR = '.github/actions';
const HEX40 = /^[0-9a-f]{40}$/i;
const REMOTE = /^([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+)((?:\/[A-Za-z0-9._-]+)*)@([^\s@]+)$/;
const MIN_NOTE = 40;

/* ── the line-level reader ─────────────────────────────────────────────────────────────── */

/** A `#` that starts a comment: at line start, or after whitespace, and outside quotes. */
function stripComment(s) {
  let q = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === q) q = '';
    } else if (c === '"' || c === "'") {
      q = c;
    } else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) {
      return s.slice(0, i);
    }
  }
  return s;
}

/**
 * Every `uses:` value in one YAML text, with its line, plus what could not be read.
 * Block scalars are skipped as TEXT: a `run: |` body that mentions `uses:` is not a step.
 * @returns {{ uses: { line: number, value: string }[], problems: { line: number, why: string }[] }}
 */
export function extractUses(text) {
  const uses = [];
  const problems = [];
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  let blockParent = -1; // >= 0 while inside a block scalar: content is indented MORE than this
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const n = i + 1;
    const lead = /^[ \t]*/.exec(raw)[0];
    if (blockParent >= 0) {
      // YAML indents with spaces only; a tab after them is the scalar's own text (a heredoc body).
      if (raw.trim() === '') continue;
      if (/^ */.exec(raw)[0].length > blockParent) continue;
      blockParent = -1;
    }
    if (raw.trim() === '' || raw.trim().startsWith('#')) continue;
    if (lead.includes('\t')) {
      problems.push({ line: n, why: 'a tab in the indentation (YAML forbids it) — line not read' });
      continue;
    }
    let col = lead.length;
    let dash = -1;
    let rest = raw.slice(col);
    for (let m = /^-( +|$)/.exec(rest); m; m = /^-( +|$)/.exec(rest)) {
      dash = col;
      col += m[0].length;
      rest = rest.slice(m[0].length);
    }
    const body = stripComment(rest).trimEnd();
    if (/^[|>][0-9+-]*$/.test(body.trim())) {
      // `- |` — a block scalar as a sequence entry; its content is indented past the dash.
      blockParent = dash >= 0 ? dash : col;
      continue;
    }
    if (/[{[,]\s*["']?uses["']?\s*:/.test(body)) {
      problems.push({ line: n, why: '`uses` inside a flow collection — not read' });
      continue;
    }
    const k = /^(?:"([^"]*)"|'([^']*)'|([A-Za-z0-9_$][\w$./-]*(?: +[\w$./-]+)*))\s*:(?=\s|$)/.exec(body);
    if (!k) continue;
    const key = k[1] ?? k[2] ?? k[3];
    const value = body.slice(k[0].length).trim();
    if (/^[|>][0-9+-]*$/.test(value)) {
      blockParent = col; // `key: |` — content is indented past the key's own column
      if (key === 'uses') problems.push({ line: n, why: '`uses` given as a block scalar — not read' });
      continue;
    }
    if (key !== 'uses') continue;
    if (value === '') { problems.push({ line: n, why: '`uses:` with no value on its line — not read' }); continue; }
    if (/^[&*!{[]/.test(value)) { problems.push({ line: n, why: '`uses` as an anchor, alias, tag or flow value — not read' }); continue; }
    let v = value;
    if (v.startsWith('"') || v.startsWith("'")) {
      const qm = /^(["'])([^"'\\]*)\1$/.exec(v);
      if (!qm) { problems.push({ line: n, why: '`uses` as a quoted string this reader cannot unquote — not read' }); continue; }
      v = qm[2];
    }
    uses.push({ line: n, value: v.trim() });
  }
  return { uses, problems };
}

/* ── the classifier ───────────────────────────────────────────────────────────────────────── */

/**
 * @param {string} value
 * @param {{ allow?: Map<string, object>, localExists?: (v: string) => boolean }} ctx
 * @returns {{ ok: boolean, kind: string, why?: string }}
 */
export function classify(value, { allow = new Map(), localExists = () => false } = {}) {
  if (value.startsWith('./')) {
    return localExists(value)
      ? { ok: true, kind: 'LOCAL' }
      : { ok: false, kind: 'LOCAL_MISSING', why: 'not committed in this tree — it would be materialised at run time' };
  }
  if (/^docker:\/\//i.test(value)) return { ok: false, kind: 'DOCKER', why: 'a docker:// image is pulled and run at run time' };
  const m = REMOTE.exec(value);
  if (!m) return { ok: false, kind: 'MALFORMED', why: 'not ./<path> and not <owner>/<repo>[/<path>]@<ref>' };
  const [, owner, repo, path, ref] = m;
  if (owner.toLowerCase() === 'actions') return { ok: true, kind: 'FIRST_PARTY' };
  if (!HEX40.test(ref)) return { ok: false, kind: 'MUTABLE_REF', why: `@${ref} is a tag or branch — it can be moved to other code` };
  if (!allow.has(pinKey(owner, repo, path, ref))) {
    return { ok: false, kind: 'UNLISTED_PIN', why: `a SHA pin covers the action, not what it runs — review it and list it in ${ALLOWLIST_PATH}` };
  }
  return { ok: true, kind: 'ALLOWLISTED' };
}

const pinKey = (owner, repo, path, ref) => `${owner}/${repo}${path}@${ref}`.toLowerCase();

/**
 * @returns {{ ok: true, allow: Map<string, object>, invalid: string[] } | { ok: false, why: string }}
 */
export function parseAllowlist(text) {
  if (text === null || text === undefined) return { ok: true, allow: new Map(), invalid: [] }; // absent ⇒ empty
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    return { ok: false, why: `${ALLOWLIST_PATH} is not valid JSON: ${String(e?.message ?? e).slice(0, 120)}` };
  }
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.entries)) return { ok: false, why: `${ALLOWLIST_PATH} has no "entries" array` };
  const allow = new Map();
  const invalid = [];
  doc.entries.forEach((e, i) => {
    const m = typeof e?.uses === 'string' ? REMOTE.exec(e.uses.trim()) : null;
    if (!m || !HEX40.test(m[4])) { invalid.push(`entries[${i}]: "uses" must be <owner>/<repo>[/<path>]@<40-hex>`); return; }
    if (typeof e.note !== 'string' || e.note.trim().length < MIN_NOTE) { invalid.push(`entries[${i}] ${e.uses}: no reviewed "note" (>= ${MIN_NOTE} chars)`); return; }
    if (typeof e.reviewed !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(e.reviewed)) { invalid.push(`entries[${i}] ${e.uses}: no "reviewed" date`); return; }
    allow.set(pinKey(m[1], m[2], m[3], m[4]), e);
  });
  return { ok: true, allow, invalid };
}

/* ── the evaluation (pure: the tree is handed in) ───────────────────────────────────────── */

/**
 * @param {{ files: Map<string, string | Error>, allowlistText: string | null,
 *           localExists: (v: string) => boolean, kindOf: (p: string) => 'workflow' | 'action',
 *           classify?: typeof classify, extract?: typeof extractUses }} input
 */
export function evaluate({ files, allowlistText, localExists, kindOf, classify: cls = classify, extract = extractUses }) {
  const refused = [];
  const unknown = [];
  const notes = [];
  const counts = { LOCAL: 0, FIRST_PARTY: 0, ALLOWLISTED: 0 };
  let total = 0;
  const al = parseAllowlist(allowlistText);
  if (!al.ok) unknown.push(al.why);
  const allow = al.ok ? al.allow : new Map();
  if (al.ok) for (const why of al.invalid) refused.push(`${ALLOWLIST_PATH}: ${why} — the entry allows nothing`);
  const workflows = [...files.keys()].filter((p) => kindOf(p) === 'workflow');
  if (workflows.length === 0) unknown.push(`no workflow file under ${WORKFLOW_DIR}/ — nothing was checked`);
  const used = new Set();
  for (const [p, content] of files) {
    if (content instanceof Error) { unknown.push(`${p}: unreadable — ${content.message.slice(0, 120)}`); continue; }
    const shapeOk = kindOf(p) === 'workflow' ? /^jobs\s*:/m.test(content) : /^runs\s*:/m.test(content);
    if (!shapeOk) unknown.push(`${p}: does not read as a ${kindOf(p)} (no top-level ${kindOf(p) === 'workflow' ? 'jobs' : 'runs'}:)`);
    const x = extract(content);
    for (const pr of x.problems) unknown.push(`${p}:${pr.line} — ${pr.why}`);
    for (const u of x.uses) {
      total += 1;
      const c = cls(u.value, { allow, localExists });
      if (c.ok) {
        counts[c.kind] = (counts[c.kind] ?? 0) + 1;
        if (c.kind === 'ALLOWLISTED') used.add(u.value.toLowerCase());
      } else {
        refused.push(`${p}:${u.line} uses: ${u.value} — ${c.kind}: ${c.why ?? 'refused'}`);
      }
    }
  }
  if (total === 0 && files.size > 0) unknown.push('zero `uses:` across the corpus — a scan that saw nothing is not a clean scan');
  for (const k of allow.keys()) if (!used.has(k)) notes.push(`allowlist entry ${k} matches no uses: in this tree (stale?)`);
  const verdict = refused.length ? 'FAIL' : unknown.length ? 'INDETERMINATE' : 'PASS';
  const summary = `${files.size} file(s) · ${total} uses: · local ${counts.LOCAL} · first-party ${counts.FIRST_PARTY} · allowlisted ${counts.ALLOWLISTED} · refused ${refused.length} · unread ${unknown.length} · allowlist ${allowlistText === null ? 'absent (= empty)' : `${allow.size} entr${allow.size === 1 ? 'y' : 'ies'}`}`;
  return { verdict, refused, unknown, notes, summary, total };
}

export function exitCodeFor(verdict) {
  return verdict === 'PASS' ? 0 : verdict === 'FAIL' ? 1 : 3;
}

/* ── the tree on disk ────────────────────────────────────────────────────────────────────── */

const posix = (p) => p.split(sep).join('/');

function listYaml(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isFile() && /\.ya?ml$/i.test(d.name)).map((d) => join(dir, d.name));
  } catch {
    return [];
  }
}

function walkActions(dir, out = []) {
  let ents;
  try { ents = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of ents) {
    const p = join(dir, d.name);
    if (d.isDirectory()) walkActions(p, out);
    else if (d.isFile() && /^action\.ya?ml$/i.test(d.name)) out.push(p);
  }
  return out;
}

/** The committed file a ./ reference resolves to, or null (missing, or outside the tree). */
export function resolveLocal(root, value) {
  const abs = resolve(root, value);
  const rel = relative(root, abs);
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
  if (/\.ya?ml$/i.test(abs)) return isFile(abs) ? abs : null;
  for (const name of ['action.yml', 'action.yaml']) if (isFile(join(abs, name))) return join(abs, name);
  return null;
}

/** Build the corpus from disk: workflows, local actions, and every ./ action a uses: names. */
export function loadTree(root) {
  const files = new Map();
  const kinds = new Map();
  const add = (abs, kind) => {
    const rel = posix(relative(root, abs));
    if (files.has(rel)) return false;
    let content;
    try { content = readFileSync(abs, 'utf8'); } catch (e) { content = e instanceof Error ? e : new Error(String(e)); }
    files.set(rel, content);
    kinds.set(rel, kind);
    return true;
  };
  for (const f of listYaml(join(root, WORKFLOW_DIR))) add(f, 'workflow');
  for (const f of walkActions(join(root, ACTIONS_DIR))) add(f, 'action');
  // Closure over ./ references, so a local action outside .github/actions is scanned too.
  for (let grew = true; grew;) {
    grew = false;
    for (const content of [...files.values()]) {
      if (content instanceof Error) continue;
      for (const u of extractUses(content).uses) {
        if (!u.value.startsWith('./')) continue;
        const hit = resolveLocal(root, u.value);
        if (!hit) continue;
        const kind = posix(relative(root, hit)).startsWith(`${WORKFLOW_DIR}/`) ? 'workflow' : 'action';
        if (add(hit, kind)) grew = true;
      }
    }
  }
  const allowAbs = join(root, ALLOWLIST_PATH);
  let allowlistText = null;
  if (existsSync(allowAbs)) {
    try { allowlistText = readFileSync(allowAbs, 'utf8'); } catch (e) { allowlistText = `<<unreadable: ${String(e)}>>`; }
  }
  return {
    files,
    allowlistText,
    localExists: (v) => resolveLocal(root, v) !== null,
    kindOf: (p) => kinds.get(p) ?? (p.startsWith(`${WORKFLOW_DIR}/`) ? 'workflow' : 'action'),
  };
}

/* ── self-test: two-way, in memory ─────────────────────────────────────────────────────── */

const WF = (steps) => `on: push\njobs:\n  j:\n    runs-on: ubuntu-latest\n    steps:\n${steps}`;
const LOCAL_ACTION = 'name: x\nruns:\n  using: composite\n  steps:\n    - run: echo hi\n      shell: bash\n';
const SHA = '0ff4204d59e8e51228ff73bce53f80d53301dee2';
const NOTE = 'reviewed: the pinned source is a bundled script that downloads and runs nothing';

/** A virtual tree in the shape loadTree() returns. */
export function virtualTree(map, allowlistText = null) {
  const files = new Map(Object.entries(map));
  return {
    files,
    allowlistText,
    localExists: (v) => {
      const p = v.replace(/^\.\//, '').replace(/\/+$/, '');
      return files.has(p) || files.has(`${p}/action.yml`) || files.has(`${p}/action.yaml`);
    },
    kindOf: (p) => (p.startsWith(`${WORKFLOW_DIR}/`) ? 'workflow' : 'action'),
  };
}

/** The fixture cases. `want` is the verdict a correct gate gives. */
export function selfTestCases() {
  const wf = (steps) => ({ '.github/workflows/w.yml': WF(steps) });
  const allow = (uses, note = NOTE) => JSON.stringify({ entries: [{ uses, note, reviewed: '2026-12-02' }] });
  return [
    { name: 'appleboy/ssh-action@v1 (a moving tag) → FAIL', tree: virtualTree(wf('      - uses: appleboy/ssh-action@v1\n')), want: 'FAIL' },
    { name: 'unlisted appleboy/ssh-action@<40-hex> → FAIL', tree: virtualTree(wf(`      - uses: appleboy/ssh-action@${SHA} # v1.2.5\n`)), want: 'FAIL' },
    { name: 'actions/checkout@v4 → PASS', tree: virtualTree(wf('      - uses: actions/checkout@v4\n')), want: 'PASS' },
    { name: './.github/actions/ssh-exec, committed → PASS', tree: virtualTree({ ...wf('      - uses: ./.github/actions/ssh-exec\n'), '.github/actions/ssh-exec/action.yml': LOCAL_ACTION }), want: 'PASS' },
    { name: './ action not in the tree → FAIL', tree: virtualTree(wf('      - uses: ./.github/actions/ssh-exec\n')), want: 'FAIL' },
    { name: 'listed <40-hex> pin with a reviewed note → PASS', tree: virtualTree(wf(`      - uses: appleboy/ssh-action@${SHA}\n`), allow(`appleboy/ssh-action@${SHA}`)), want: 'PASS' },
    { name: 'listed pin with an empty note → FAIL', tree: virtualTree(wf(`      - uses: appleboy/ssh-action@${SHA}\n`), allow(`appleboy/ssh-action@${SHA}`, '')), want: 'FAIL' },
    { name: 'docker:// image → FAIL', tree: virtualTree(wf('      - uses: docker://alpine:3.20\n')), want: 'FAIL' },
    { name: 'a name with no ref → FAIL', tree: virtualTree(wf('      - uses: appleboy/ssh-action\n')), want: 'FAIL' },
    { name: 'quoted value with a trailing comment → FAIL', tree: virtualTree(wf('      - name: d\n        uses: "appleboy/ssh-action@v1" # pinned?\n')), want: 'FAIL' },
    { name: 'a job-level reusable workflow on a branch → FAIL', tree: virtualTree({ '.github/workflows/w.yml': 'on: push\njobs:\n  j:\n    uses: someone/repo/.github/workflows/x.yml@main\n' }), want: 'FAIL' },
    { name: 'a third-party uses inside a committed local action → FAIL', tree: virtualTree({ ...wf('      - uses: ./.github/actions/a\n'), '.github/actions/a/action.yml': 'runs:\n  using: composite\n  steps:\n    - uses: appleboy/ssh-action@v1\n' }), want: 'FAIL' },
    { name: '`uses:` text inside a run: | block is not a step → PASS', tree: virtualTree(wf('      - uses: actions/checkout@v4\n      - run: |\n          echo "uses: appleboy/ssh-action@v1"\n          uses: appleboy/ssh-action@v1\n')), want: 'PASS' },
    { name: '`uses:` text inside a `- |` sequence block is not a step → PASS', tree: virtualTree(wf('      - uses: actions/checkout@v4\n        with:\n          args:\n            - |\n              uses: appleboy/ssh-action@v1\n')), want: 'PASS' },
    { name: 'a uses inside a flow mapping → INDETERMINATE', tree: virtualTree(wf('      - { uses: actions/checkout@v4 }\n')), want: 'INDETERMINATE' },
    { name: 'uses with its value on the next line → INDETERMINATE', tree: virtualTree(wf('      - uses:\n          actions/checkout@v4\n')), want: 'INDETERMINATE' },
    { name: 'tab indentation → INDETERMINATE', tree: virtualTree(wf('\t- uses: actions/checkout@v4\n')), want: 'INDETERMINATE' },
    { name: 'zero uses: in the corpus → INDETERMINATE', tree: virtualTree(wf('      - run: echo hi\n')), want: 'INDETERMINATE' },
    { name: 'no workflow file → INDETERMINATE', tree: virtualTree({}), want: 'INDETERMINATE' },
    { name: 'an allowlist that is not JSON → INDETERMINATE', tree: virtualTree(wf('      - uses: actions/checkout@v4\n'), '{ not json'), want: 'INDETERMINATE' },
    { name: 'a FAIL outranks an INDETERMINATE', tree: virtualTree({ ...wf('      - uses: appleboy/ssh-action@v1\n      - { uses: x/y@v1 }\n') }), want: 'FAIL' },
  ];
}

/**
 * Two-way: correct verdicts on every case. Injectable classify/extract exist ONLY so a test can
 * break the matcher and watch this go RED; they can never make it print PASS on their own.
 */
export function selfTest({ classify: cls = classify, extract = extractUses, log = (s) => console.log(s) } = {}) {
  let failed = 0;
  const cases = selfTestCases();
  for (const c of cases) {
    const got = evaluate({ ...c.tree, classify: cls, extract }).verdict;
    if (got !== c.want) {
      failed += 1;
      log(`  SELF-TEST case FAILED: ${c.name} — got ${got}, want ${c.want}`);
    }
  }
  // The matcher's two directions, asserted on the classifier alone as well.
  const direct = [
    ['appleboy/ssh-action@v1', false],
    [`appleboy/ssh-action@${SHA}`, false],
    ['actions/checkout@v4', true],
    ['actions/cache/restore@v4', true],
  ];
  for (const [v, ok] of direct) {
    if (cls(v, {}).ok !== ok) { failed += 1; log(`  SELF-TEST case FAILED: classify(${v}).ok should be ${ok}`); }
  }
  const lx = cls('./.github/actions/ssh-exec', { localExists: (v) => v === './.github/actions/ssh-exec' });
  if (lx.ok !== true) { failed += 1; log('  SELF-TEST case FAILED: a committed ./ action should classify ok'); }
  const vacuity = cases.length >= 20 && cases.some((c) => c.want === 'PASS') && cases.some((c) => c.want === 'FAIL') && cases.some((c) => c.want === 'INDETERMINATE');
  if (!vacuity) { failed += 1; log('  SELF-TEST case FAILED: the case table lost a direction'); }
  log(`action-pins self-test: ${cases.length + direct.length + 2} check(s), ${failed} failed`);
  return failed === 0;
}

/* ── CLI ─────────────────────────────────────────────────────────────────────────────────── */

function main(argv) {
  if (argv.includes('--self-test')) {
    const ok = selfTest();
    console.log(`ACTION_PIN_SELFTEST=${ok ? 'PASS' : 'FAIL'}`);
    process.exitCode = ok ? 0 : 1;
    return;
  }
  const at = argv.indexOf('--root');
  const root = at >= 0 && argv[at + 1] ? resolve(argv[at + 1]) : HERE_ROOT;
  const r = evaluate(loadTree(root));
  console.log(`action-pins: ${r.summary}`);
  for (const l of r.refused) console.log(`  ✖ ${l}`);
  for (const l of r.unknown) console.log(`  ? ${l}`);
  for (const l of r.notes) console.log(`  · ${l}`);
  console.log(`ACTION_PIN_VERDICT=${r.verdict}`);
  process.exitCode = exitCodeFor(r.verdict);
}

if (process.argv[1] && process.argv[1].endsWith('check-action-pins.mjs')) main(process.argv.slice(2));
