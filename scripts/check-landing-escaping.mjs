#!/usr/bin/env node
// @ts-check
/**
 * check-landing-escaping.mjs — escape-lint for every page we render: the static landing pages AND the
 * function-rendered HTML of src/**.
 *
 * HISTORY. AUTHORED by OPS-AUDIT-REMEDIATION-CRITICAL-W1 for a reflected DOM XSS on /verify:
 * `landing/verify.html` concatenated a raw URL parameter into an `innerHTML` string. It scanned
 * `landing/**.html` only. OPS-AUDIT-REMEDIATION-HIGH-W3 CH2 (SEC-02 + SEC-07) found the same class one
 * layer over, where this lint could not see it: an anonymous `get_market_regime` coin stored in
 * request_log ran in the admin `/dashboard` (`'<td>' + d.asset`), and `/track-record` concatenated
 * caller/venue strings into `innerHTML`. 151 hits across 6 function-rendered pages. The corpus is now
 * CONSTRUCTED from every tracked file that emits HTML, so a new renderer is covered the day it lands.
 *
 * RULE: a value placed into an HTML string — concatenated next to an HTML-building string literal, in a
 * ternary / `||` branch of one, or interpolated into an `innerHTML` / `insertAdjacentHTML` /
 * `document.write` template — must be a literal, a local style constant, an inert numeric wrapper, or
 * wrapped in the ONE escaping helper `escapeHtml(...)` (src/lib/html-escape.ts; landing pages carry their
 * own). Per-page escapers (`esc`, `escSlug`, …) are not accepted: one definition, injected once.
 * A formatter that returns markup (and escapes its own inputs), a numeric-only formatter and a
 * page-constant CSS/JS string are accepted only by NAME, per FILE, from the TRUSTED list below, and every
 * entry must resolve to a definition in its file.
 *
 * Usage:
 *   node scripts/check-landing-escaping.mjs             # lint the constructed corpus
 *   node scripts/check-landing-escaping.mjs --self-test # prove the detector fires and stays silent
 * Tokens (callers gate on the TOKEN, never the exit code):
 *   LANDING_ESCAPING_VERDICT=PASS|FAIL|INDETERMINATE     exit 0 | 1 | 3
 *   LANDING_ESCAPING_SELFTEST=PASS|FAIL                   exit 0 | 1   (--self-test)
 * INDETERMINATE: the corpus could not be read or listed, it lacks the /dashboard or /track-record
 * renderer (vacuity guard: a corpus that misses the pages this gate exists for proves nothing), or the
 * built-in self-test failed (a detector that cannot fire cannot pass anything).
 */

import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const VERDICT = 'LANDING_ESCAPING_VERDICT';
const SELFTEST = 'LANDING_ESCAPING_SELFTEST';

/** Inert wrappers: the escaping helper and URL encoders. Must wrap the WHOLE operand. */
const ESCAPERS = new Set(['escapeHtml', 'safeUrl', 'encodeURIComponent', 'encodeURI']);
/** Numeric coercions; their result may be formatted further (NUMERIC_TAIL), nothing else may follow. */
const NUMERIC = /^(Number|parseInt|parseFloat|Math\.[a-z][A-Za-z]*)$/;
const NUMERIC_TAIL = /^(?:\.(?:toFixed|toLocaleString|toPrecision)\([^()]*\))*$/;

/** Local presentation constants of the landing pages — not data, never attacker-controlled. */
const SAFE_IDENTIFIERS = /^(rowStyle|labelStyle|valueStyle|cardStyle|style|cls|className|API_BASE|BASE|TZ)$/;

/**
 * TRUSTED, by NAME and FILE. Each entry is a formatter or constant whose output is safe by construction;
 * the reason says why. An entry trusts only `name` or `name(...)` as the whole operand, only in its own
 * file, and the gate refuses an entry that no longer resolves to a definition there.
 * @type {Record<string, Record<string, string>>}
 */
export const TRUSTED = {
  'src/index.ts': {
    fmtTs: 'markup formatter (/dashboard): a fixed <span> for "never", else the ISO minute or escapeHtml(input)',
    railNetsHtml: 'markup formatter (/dashboard rails): escapeHtml on every label and CAIP-2 id, fixed tags',
    railStatusHtml: 'markup formatter (/dashboard rails): fixed spans, escapeHtml(darkReason)',
    observedListHtml: 'markup formatter (/dashboard rails): escapeHtml(name), escapeHtml(n)',
    badge: 'markup formatter (/track-record): escapeHtml(sig) in the class and the text',
    tierBadge: 'markup formatter (/track-record): constant colours, escapeHtml(tier)',
    timeAgo: 'numeric-only output (/track-record): Math.floor(...) + a fixed unit',
  },
  'src/lib/funnel-dashboard-html.ts': {
    f: 'numeric-only output: Math.round(n).toLocaleString(), or a fixed dash',
    pct: 'numeric-only output: (x*100).toFixed(1)+"%", or a fixed dash',
  },
  'src/lib/subscriber-attribution.ts': {
    money: 'text formatter: Number(a).toFixed(2), escapeHtml(currency)',
    card: 'markup formatter: escapeHtml on its count, label and breakdown',
    dur: 'numeric-only output: Number(s) and a fixed unit',
    css: 'page-constant CSS of renderSubscribersAdminHtml (must not be escaped)',
    js: 'page-constant client script of renderSubscribersAdminHtml (must not be escaped)',
  },
};

/** The renderers this gate exists for: the corpus must contain both, or the verdict is INDETERMINATE. */
const REQUIRED_RENDERERS = ['getDashboardHtml', 'getPerformanceDashboardHtml'];

/** A src file emits HTML when it carries a document, or touches an HTML sink. */
const EMITS_HTML = /<!doctype html|<html[\s>]|innerHTML|insertAdjacentHTML|document\.write/i;

/** Call arguments: one nested level of parentheses. */
const ARGS = String.raw`\((?:[^()]|\([^()]*\))*\)`;
/**
 * One operand: an identifier (not itself a property, so `x.toFixed(1)` is never read as `toFixed(1)`),
 * then any chain of `.x`, `?.x`, `[i]` and `(args)` — or a parenthesised expression with a method chain,
 * `(r.wr * 100).toFixed(1)`, which only a numeric wrapper makes provably inert.
 */
const OPERAND = String.raw`(?<![\w$.])[A-Za-z_$][\w$]*(?:\s*\??\.\s*[A-Za-z_$][\w$]*|\[[^\[\]]*\]|${ARGS})*|${ARGS}(?:\.[A-Za-z_$][\w$]*${ARGS})+`;
const Q = String.raw`['"\x60]`;
const BOTH_RE = new RegExp(String.raw`${Q}\s*\+\s*(${OPERAND})\s*\+\s*${Q}`, 'g');
const LEFT_RE = new RegExp(String.raw`${Q}\s*\+\s*(${OPERAND})`, 'g');
const RIGHT_RE = new RegExp(String.raw`(${OPERAND})\s*\+\s*${Q}`, 'g');
/** A literal branch: quoted (naive: no escaped quote inside) or numeric — so `x ? d.asset : 0` is still read. */
const LIT = String.raw`'[^']*'|"[^"]*"|-?\d+(?:\.\d+)?`;
/** Both branches of one `cond ? a : b` (a CSS `prop: value` has no `?`, so it never matches). */
const TERNARY_RE = new RegExp(String.raw`\?\s*(${OPERAND}|${LIT})\s*:\s*(${OPERAND}|${LIT})`, 'g');
const OR_LEFT_RE = new RegExp(String.raw`\(\s*(${OPERAND})\s*\|\|`, 'g');
const OR_RIGHT_RE = new RegExp(String.raw`\|\|\s*(${OPERAND})\s*\)`, 'g');
/** Operands of a concatenation, checked on the whole line. */
const CONCAT_RULES = [BOTH_RE, LEFT_RE, RIGHT_RE];
/** Branches, checked only inside a parenthesised group that is itself concatenated next to a literal. */
const BRANCH_RULES = [TERNARY_RE, OR_LEFT_RE, OR_RIGHT_RE];
/** Calls whose arguments render inert: their argument text is masked before any rule runs. */
const WRAPPER_CALL = /(?<![\w$.])(escapeHtml|safeUrl|encodeURIComponent|encodeURI|Number|parseInt|parseFloat|Math\.[a-z][A-Za-z]*|[A-Za-z_$][\w$]*)\s*\(/g;

/** Index of the parenthesis closing the one opened at `open`, or -1 (quoted text is skipped). */
function closeParen(s, open) {
  let depth = 0;
  let q = '';
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '\\') i++;
      else if (c === q) q = '';
      continue;
    }
    if (c === "'" || c === '"' || c === '`') q = c;
    else if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return i;
  }
  return -1;
}

/** Blank the argument text of every escaper / numeric / trusted call: what they wrap renders inert. */
function maskSafeArgs(line, ctx) {
  let out = line;
  WRAPPER_CALL.lastIndex = 0;
  let m;
  while ((m = WRAPPER_CALL.exec(line)) !== null) {
    const name = m[1];
    if (!(ESCAPERS.has(name) || NUMERIC.test(name) || ctx.trusted.has(name))) continue;
    const open = m.index + m[0].length - 1;
    const close = closeParen(line, open);
    if (close > open + 1) out = out.slice(0, open + 1) + ' '.repeat(close - open - 1) + out.slice(close);
  }
  return out;
}

/** [start, text] of each parenthesised group concatenated next to a string literal on `line`. */
function concatGroups(line) {
  const groups = [];
  const closer = new Map();
  for (let i = 0; i < line.length; i++) if (line[i] === '(') { const c = closeParen(line, i); if (c > i) closer.set(c, i); }
  let m;
  const LEFT = /['"`]\s*\+\s*\(/g;
  while ((m = LEFT.exec(line)) !== null) {
    const open = m.index + m[0].length - 1;
    const close = closeParen(line, open);
    if (close > open) groups.push([open, line.slice(open, close + 1)]);
  }
  const RIGHT = /\)\s*\+\s*['"`]/g;
  while ((m = RIGHT.exec(line)) !== null) {
    const open = closer.get(m.index);
    if (open !== undefined) groups.push([open, line.slice(open, m.index + 1)]);
  }
  return groups;
}

/**
 * Intra-file dataflow, deliberately shallow but sound:
 *  (a) a variable assigned from the escaper — `var sym = escapeHtml(r.slug)` — is safe wherever it is
 *      later interpolated (landing/index.html escapes at ASSIGNMENT and interpolates the bare name);
 *  (b) a function whose every `return` is a string LITERAL can only yield a fixed value.
 * Anything these cannot prove safe is reported; a false hit is fixed by wrapping, which is never wrong.
 */
function safeNames(src) {
  const vars = new Set();
  const ASSIGN = /(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*(escapeHtml|safeUrl|encodeURIComponent|encodeURI)\s*\(/g;
  let m;
  while ((m = ASSIGN.exec(src)) !== null) vars.add(m[1]);
  const fns = new Set();
  const FN_HEAD = /(?:function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)|(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:function\s*\([^)]*\)|\([^)]*\)\s*=>))\s*\{/g;
  while ((m = FN_HEAD.exec(src)) !== null) {
    const name = m[1] || m[2];
    let depth = 1;
    let i = FN_HEAD.lastIndex;
    for (; i < src.length && depth > 0; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}') depth--;
    }
    const body = src.slice(FN_HEAD.lastIndex, i - 1);
    const returns = body.match(/return\s+[^;]+;/g) || [];
    if (returns.length && returns.every((r) => /return\s+(['"`])[^'"`]*\1\s*;/.test(r))) fns.add(name);
  }
  return { vars, fns };
}

/** Is `expr` (one whole operand) safe where `ctx` says it was found? */
function operandSafe(expr, ctx) {
  const e = expr.replace(/\s+/g, '');
  if (SAFE_IDENTIFIERS.test(e) || ctx.vars.has(e)) return true;
  const head = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\(/.exec(e);
  if (head) {
    const close = closeParen(e, head[1].length);
    const tail = close === -1 ? null : e.slice(close + 1);
    if (tail === '' && (ESCAPERS.has(head[1]) || ctx.fns.has(head[1]) || ctx.trusted.has(head[1]))) return true;
    if (tail !== null && NUMERIC.test(head[1]) && NUMERIC_TAIL.test(tail)) return true;
    if (tail === '' && /^String\((Number|parseInt|parseFloat)\(/.test(e)) return true;
    return false;
  }
  return ctx.trusted.has(e);
}

/** Blank the right-hand side of `.textContent =` / `.innerText =` (text sinks) up to the statement's `;`. */
function maskTextSinks(line, state) {
  if (state.inText) {
    const end = line.indexOf(';');
    if (end === -1) return ' '.repeat(line.length);
    state.inText = false;
    line = ' '.repeat(end + 1) + line.slice(end + 1);
  }
  const TEXT = /\.(?:textContent|innerText)\s*=(?!=)/g;
  let m;
  while ((m = TEXT.exec(line)) !== null) {
    const from = m.index + m[0].length;
    const end = line.indexOf(';', from);
    if (end === -1) { state.inText = true; return line.slice(0, from) + ' '.repeat(line.length - from); }
    line = line.slice(0, from) + ' '.repeat(end - from) + line.slice(end);
    TEXT.lastIndex = end;
  }
  return line;
}

/** A line ends a statement: `…;` (optionally `// …`), a leading `}`, or an embedded client line `"  stmt;",`. */
function endsStatement(line) {
  const t = line.trimEnd();
  return /;\s*(?:\/\/[^'"`]*)?$/.test(t) || /^\s*\}/.test(t) || /[;}]["'`]\s*,?\s*$/.test(t);
}

/**
 * Every unescaped interpolation into an HTML sink in `src`. `file` (repo-relative) selects the TRUSTED
 * entries; templates escaped for embedding in a server template literal (\` and \${) are unescaped first.
 */
export function findInterpolations(src, file = '') {
  const findings = [];
  const { vars, fns } = safeNames(src);
  const ctx = { vars, fns, trusted: new Set(Object.keys(TRUSTED[file] || {})) };
  const report = (line, expr, text) => {
    if (!operandSafe(expr, ctx)) findings.push({ line, expr: expr.trim(), text: text.trim().slice(0, 140) });
  };

  // (1) Concatenation operands on HTML-building lines; ternary / `||` branches inside concatenated groups.
  const state = { inText: false };
  let inHtmlBuild = false;
  src.split('\n').forEach((raw, i) => {
    const line = maskSafeArgs(maskTextSinks(raw, state), ctx);
    if (/(innerHTML\s*\+?=|outerHTML\s*=|insertAdjacentHTML\s*\(|document\.write\s*\(|setAll\s*\()/.test(line)) inHtmlBuild = true;
    const looksHtml = /<\/?[a-z]|&middot;|&nbsp;|&mdash;|style="/.test(line);
    if (inHtmlBuild || looksHtml) {
      const seen = new Set();
      const scan = (text, base, rules) => {
        for (const RE of rules) {
          RE.lastIndex = 0;
          let m;
          while ((m = RE.exec(text)) !== null) {
            let from = m.index;
            for (const g of m.slice(1)) {
              if (g === undefined) continue;
              const at = text.indexOf(g, from);
              from = at + g.length;
              if (/^(?:['"]|-?\d)/.test(g) || seen.has(base + at)) continue;
              seen.add(base + at);
              report(i + 1, g, raw);
            }
          }
        }
      };
      scan(line, 0, CONCAT_RULES);
      for (const [start, group] of concatGroups(line)) scan(group, start, BRANCH_RULES);
    }
    if (endsStatement(line)) inHtmlBuild = false;
  });

  // (2) Template literals assigned to an HTML sink: every ${...} must be safe.
  const unescaped = src.replace(/\\`/g, '`').replace(/\\\$\{/g, '${');
  const SINK_TPL = /(?:innerHTML\s*\+?=|outerHTML\s*=|insertAdjacentHTML\s*\([^,]*,|document\.write\s*\()\s*`/g;
  let s;
  while ((s = SINK_TPL.exec(unescaped)) !== null) {
    for (let i = SINK_TPL.lastIndex; i < unescaped.length && unescaped[i] !== '`'; i++) {
      if (unescaped[i] === '\\') { i++; continue; }
      if (unescaped[i] !== '$' || unescaped[i + 1] !== '{') continue;
      let depth = 1;
      let j = i + 2;
      for (; j < unescaped.length && depth > 0; j++) {
        if (unescaped[j] === '{') depth++;
        else if (unescaped[j] === '}') depth--;
      }
      const line = unescaped.slice(0, i).split('\n').length;
      report(line, unescaped.slice(i + 2, j - 1), unescaped.split('\n')[line - 1] || '');
      i = j - 1;
    }
  }
  return findings;
}

/** Self-test rows: [label, source, file, mustFire]. */
const ROWS = [
  ['must-fire: raw cell, trailing operand', "el.innerHTML = '<td>' + d.asset;", 'src/x.ts', true],
  ['must-fire: raw cell, both sides', "el.innerHTML = '<tr><td>' + d.asset + '</td></tr>';", 'src/x.ts', true],
  ['must-fire: raw operand first', "el.innerHTML = d.asset + '</td>';", 'src/x.ts', true],
  ['must-fire: innerHTML template interpolating s.coin', 'el.innerHTML = `<td>${s.coin}</td>`;', 'src/x.ts', true],
  ['must-fire: the same template embedded in a server template literal', 'el.innerHTML = \\`<td>\\${s.coin}</td>\\`;', 'src/x.ts', true],
  ['must-fire: a raw ternary branch', "el.innerHTML = '<td>' + (x ? d.asset : '') + '</td>';", 'src/x.ts', true],
  ['must-fire: a raw || default', "el.innerHTML = '<td>' + (d.asset || '-') + '</td>';", 'src/x.ts', true],
  ['must-fire: a raw branch beside a numeric literal', "el.innerHTML = '<td>' + (x ? d.asset : 0) + '</td>';", 'src/x.ts', true],
  ['must-fire: a retired per-page escaper', "el.innerHTML = '<td>' + esc(d.asset) + '</td>';", 'src/x.ts', true],
  ['must-fire: anything after the escaper', "el.innerHTML = '<td>' + escapeHtml(d.asset).replace(/&lt;/g, '<') + '</td>';", 'src/x.ts', true],
  ['must-fire: a trusted name outside its own file', "el.innerHTML = '<td>' + fmtTs(d.asset) + '</td>';", 'src/lib/other.ts', true],
  ['must-fire: the original /verify shape', "var id = params.get('signalId');\nfunction setAll(c){ mount.innerHTML = c; }\nsetAll('<p>No call with ID ' + id + ' exists.</p>');", 'landing/verify.html', true],
  ['silent: escaped trailing operand', "el.innerHTML = '<td>' + escapeHtml(d.asset);", 'src/x.ts', false],
  ['silent: escaped both sides', "el.innerHTML = '<tr><td>' + escapeHtml(d.asset) + '</td></tr>';", 'src/x.ts', false],
  ['silent: escaped template', 'el.innerHTML = `<td>${escapeHtml(s.coin)}</td>`;', 'src/x.ts', false],
  ['silent: escaped ternary branch', "el.innerHTML = '<td>' + (x ? escapeHtml(d.asset) : '') + '</td>';", 'src/x.ts', false],
  ['silent: numeric wrappers', "el.innerHTML = '<td>' + Number(d.n).toFixed(1) + '</td><td>' + Math.round(d.n) + '</td>';", 'src/x.ts', false],
  ['silent: a text sink', "el.textContent = 'n=' + d.asset + ' rows';", 'src/x.ts', false],
  ['silent: a trusted formatter in its own file', "el.innerHTML = '<td>' + fmtTs(x.last_seen) + '</td>';", 'src/index.ts', false],
  ['silent: a branch inside an encoder is inert (landing/verify.html shape)', "el.innerHTML = '<a href=\"/a/' + encodeURIComponent(String(d.c == null ? '' : d.c)) + '\">x</a>';", 'src/x.ts', false],
  ['silent: server-side template interpolation is outside this class (declared boundary)', 'const row = `<td>${x ? n(x).toFixed(1) : y}%</td>`;', 'src/x.ts', false],
  ['silent: escaped at assignment, literal-returning helper', "var dirColor = function(d){ if (d === 'BUY') { return 'oklch(0.8 0.1 150)'; } return 'oklch(0.78 0.005 265)'; };\nvar sym = escapeHtml(r.slug || '');\nel.innerHTML = '<span style=\"color:' + dirColor(d) + '\">' + sym + '</span>';", 'landing/index.html', false],
  // Review 4 (F1, F2): the sink STATEMENT is tracked by paren/brace depth, not by line ends, and its whole
  // right-hand side is judged — a bare operand, a template inside it, and a local it is built from.
  ['must-fire: a multi-line map callback with a `;` before its return (F1)', "el.innerHTML = rows.map(function(r){\n  var x = 1;\n  return 'Name: ' + r.name + ' (' + r.n + ')';\n}).join('');", 'src/x.ts', true],
  ['must-fire: the whole right-hand side is a raw member (F2)', 'el.innerHTML = d.asset;', 'src/x.ts', true],
  ['must-fire: an arrow-map template interpolating d.asset (F2)', 'el.innerHTML = data.map(d => `<td>${d.asset}</td>`).join(\'\');', 'src/x.ts', true],
  ['must-fire: a local accumulator built from a raw member (F2)', 'h += d.asset; el.innerHTML = h;', 'src/x.ts', true],
  ['must-fire: a leading-+ continuation line (F2)', "el.innerHTML = '<tr><td>'\n  + d.asset\n  + '</td></tr>';", 'src/x.ts', true],
  ['must-fire: the leading-+ continuation in a string-array client script', "const js = [\n  \"el('x').innerHTML='<b>'\",\n  \"  +d.asset\",\n  \"  +'</b>';\",\n].join('\\n');", 'src/x.ts', true],
  ['silent: the escaped multi-line map callback', "el.innerHTML = rows.map(function(r){\n  var x = 1;\n  return 'Name: ' + escapeHtml(r.name) + ' (' + escapeHtml(r.n) + ')';\n}).join('');", 'src/x.ts', false],
  ['silent: the whole right-hand side escaped', 'el.innerHTML = escapeHtml(d.asset);', 'src/x.ts', false],
  ['silent: the arrow-map template escaped', 'el.innerHTML = data.map(d => `<td>${escapeHtml(d.asset)}</td>`).join(\'\');', 'src/x.ts', false],
  ['silent: the local accumulator escaped', 'h += escapeHtml(d.asset); el.innerHTML = h;', 'src/x.ts', false],
  ['silent: the leading-+ continuation escaped', "el.innerHTML = '<tr><td>'\n  + escapeHtml(d.asset)\n  + '</td></tr>';", 'src/x.ts', false],
  ['silent: a `;` inside a string does not end a multi-line text sink', "el.textContent =\n  (d.rails || []).length + ' rows &middot; probed ' + (d.at || '?');", 'src/x.ts', false],
  ['silent: a comment inside a sink statement is not code', "el.innerHTML = rows.map(function(t){\n  // was 'x:'+t.color+'20'\n  return '<b>' + escapeHtml(t.label) + '</b>';\n}).join('');", 'src/x.ts', false],
];

/** @returns {string[]} the failures; empty means the detector both fires and stays silent as declared. */
export function selfTest() {
  const fails = [];
  for (const [label, src, file, mustFire] of ROWS) {
    const hits = findInterpolations(String(src), String(file));
    if (mustFire && !hits.length) fails.push(`MISSED — ${label}`);
    if (!mustFire && hits.length) fails.push(`FALSE POSITIVE — ${label}: ${hits.map((h) => h.expr).join(', ')}`);
  }
  // Every TRUSTED entry is accepted where it lives and refused everywhere else.
  for (const [file, names] of Object.entries(TRUSTED)) {
    for (const name of Object.keys(names)) {
      const call = `el.innerHTML = '<td>' + ${name}(v) + '</td>';`;
      if (findInterpolations(call, file).length) fails.push(`TRUSTED ${name} refused in its own file ${file}`);
      if (!findInterpolations(call, 'src/elsewhere.ts').length) fails.push(`TRUSTED ${name} accepted outside ${file}`);
    }
  }
  return fails;
}

/** Each TRUSTED entry must resolve to a definition in its file. */
function staleTrusted(read) {
  const stale = [];
  for (const [file, names] of Object.entries(TRUSTED)) {
    const src = read(file);
    for (const name of Object.keys(names)) {
      const def = new RegExp(String.raw`(?:function\s+${name}\s*\(|(?:var|let|const)\s+${name}\s*=)`);
      if (src === null || !def.test(src)) stale.push(`${file}: ${name}`);
    }
  }
  return stale;
}

function emit(token, value, code, lines = []) {
  for (const l of lines) console.error(l);
  console.log(`${token}=${value}`);
  process.exit(code);
}

function main() {
  if (argv.includes('--self-test')) {
    const fails = selfTest();
    if (fails.length) emit(SELFTEST, 'FAIL', 1, ['✖ escape-lint self-test FAILED:', ...fails.map((f) => '   - ' + f)]);
    const scoped = Object.values(TRUSTED).reduce((n, t) => n + Object.keys(t).length, 0);
    console.log(`✓ escape-lint self-test: ${ROWS.length} rows + ${scoped} trusted-scope checks`);
    emit(SELFTEST, 'PASS', 0);
  }

  const stFails = selfTest();
  if (stFails.length) emit(VERDICT, 'INDETERMINATE', 3, ['✖ escape-lint: the built-in self-test failed — a detector that cannot fire cannot pass anything:', ...stFails.map((f) => '   - ' + f)]);

  /** @type {string[]} */
  let tracked = [];
  try {
    tracked = execFileSync('git', ['ls-files', '-z', 'landing', 'src'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  } catch (e) {
    emit(VERDICT, 'INDETERMINATE', 3, [`✖ escape-lint: could not list the corpus (git ls-files): ${e instanceof Error ? e.message : e}`]);
  }
  const read = (f) => { const abs = join(ROOT, f); try { return existsSync(abs) ? readFileSync(abs, 'utf8') : null; } catch { return null; } };

  const corpus = [];
  const unreadable = [];
  for (const f of tracked) {
    const page = f.startsWith('landing/') && f.endsWith('.html');
    const fn = f.startsWith('src/') && f.endsWith('.ts') && !f.endsWith('.d.ts');
    if (!page && !fn) continue;
    const src = read(f);
    if (src === null) { unreadable.push(f); continue; }
    if (page || EMITS_HTML.test(src)) corpus.push({ f, src });
  }
  if (unreadable.length) emit(VERDICT, 'INDETERMINATE', 3, [`✖ escape-lint: ${unreadable.length} tracked file(s) unreadable: ${unreadable.join(', ')}`]);
  const missing = REQUIRED_RENDERERS.filter((name) => !corpus.some(({ src }) => new RegExp(String.raw`function\s+${name}\s*\(`).test(src)));
  if (missing.length) emit(VERDICT, 'INDETERMINATE', 3, [`✖ escape-lint: the corpus lacks ${missing.join(', ')} — refusing a vacuous pass`]);

  // Both FAIL causes are reported together, so a stale TRUSTED entry never hides the findings.
  const stale = staleTrusted(read);
  const offenders = [];
  for (const { f, src } of corpus) {
    for (const h of findInterpolations(src, f)) offenders.push(`${f}:${h.line}  ${h.expr}  →  ${h.text}`);
  }
  const pages = corpus.filter(({ f }) => f.startsWith('landing/')).length;
  const scope = `${corpus.length} file(s): ${pages} landing page(s) + ${corpus.length - pages} function-rendered src file(s)`;
  if (stale.length || offenders.length) {
    emit(VERDICT, 'FAIL', 1, [
      ...(stale.length ? ['✖ escape-lint: TRUSTED entries that no longer resolve to a definition (re-review or remove them):', ...stale.map((x) => '   - ' + x)] : []),
      ...(offenders.length ? [
        `✖ escape-lint: ${offenders.length} unescaped interpolation(s) into an HTML sink across ${scope}:`,
        ...offenders.map((o) => '   - ' + o),
        '',
        '  Wrap the value in escapeHtml(...) — src/lib/html-escape.ts (server) / ESCAPE_HTML_CLIENT_SRC (client script).',
      ] : []),
    ]);
  }
  console.log(`✓ escape-lint: no unescaped interpolation into an HTML sink across ${scope}.`);
  emit(VERDICT, 'PASS', 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
