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
 * An HTML sink is read as one STATEMENT, tracked by paren/brace depth from the sink to its end (never by
 * line ends), and its whole right-hand side is judged: a raw member or call there is a finding, every
 * `${…}` of a template inside it must be safe, and a bare local is followed to its assignments in the same
 * client script (OPS-AUDIT-REMEDIATION-HIGH-W3 review 4, F1 + F2).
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

/**
 * The CLIENT VIEW of a file — what the browser's script parser reads — at the SAME offsets as the source:
 * every substitution is length-preserving, so an offset or a line number means the same in both.
 *  - A src/** line that is one double-quoted element of a string-array client script
 *    (`"  el('x').innerHTML=h;",`) becomes its content: delimiters blanked, `\"` `\'` `\\` unescaped.
 *  - Any other src/** line has `\\`, `\`` and `\$` unescaped (client code inside a server template literal).
 *  - Landing pages are client code already.
 * `embedded[i]` marks the string-array lines; a statement never crosses from one kind to the other.
 */
const EMBEDDED_LINE = /^(\s*)"((?:[^"\\]|\\.)*)"(\s*,?\s*)$/;
function clientView(src, file) {
  const ts = !file.endsWith('.html');
  const embedded = [];
  const V = src.split('\n').map((line) => {
    const m = ts ? EMBEDDED_LINE.exec(line) : null;
    embedded.push(Boolean(m));
    if (m) return m[1] + ' ' + m[2].replace(/\\(.)/g, ' $1') + ' ' + ' '.repeat(m[3].length);
    return ts ? line.replace(/\\([\\`$])/g, ' $1') : line;
  }).join('\n');
  return { V, embedded };
}

/** Longest sink statement tracked, in lines: past it the statement is cut (and was never seen in the corpus). */
const MAX_STMT_LINES = 200;
const OPENERS = new Set(['(', '[', '{']);
const REGEX_AFTER = new Set(['(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
const CONTINUES_AFTER = new Set(['+', '-', '*', '/', '%', '=', '&', '|', '^', '!', '~', '?', ':', ',', '.', '(', '[', '{', '<', '>']);
const CONTINUES_BEFORE = new Set(['+', '-', '*', '%', '=', '&', '|', '^', '?', ':', ',', '.', ')', ']', '}', '>']);

/** End offset (exclusive) of the regex literal opened at `i`, or -1 when it is not one (a newline first). */
function regexEnd(V, i) {
  let inClass = false;
  for (let j = i + 1; j < V.length; j++) {
    const c = V[j];
    if (c === '\n') return -1;
    if (c === '\\') { j++; continue; }
    if (inClass) { if (c === ']') inClass = false; continue; }
    if (c === '[') inClass = true;
    else if (c === '/') { j++; while (j < V.length && /[a-z]/i.test(V[j])) j++; return j; }
  }
  return -1;
}

/**
 * Scan ONE statement of client code from `start` by paren/bracket/brace depth, quotes, template literals,
 * regex literals and comments. It ends at a `;` at depth 0, at a closer of an enclosing construct, at a
 * line end where the statement is complete (no operator ends the line or starts the next), at `</script`,
 * where a string-array script ends, or after MAX_STMT_LINES. Returns the end offset, the comment and regex
 * ranges (blanked before any rule reads the text) and the `${…}` expression ranges of its template literals.
 */
function scanStatement(V, start, embedded, lineIdx) {
  const stack = [];
  const tplOpen = [];
  const blanks = [];
  const tpl = [];
  let mode = 'code';
  let q = '';
  let last = '=';
  let lastWord = '';
  let line = lineIdx(start);
  const maxLine = line + MAX_STMT_LINES;
  let i = start;
  const newline = () => {
    line++;
    return line > maxLine || embedded[line] !== embedded[line - 1];
  };
  for (; i < V.length; i++) {
    const c = V[i];
    if (c === '\n') {
      if (mode === 'str') break;
      if (newline()) break;
      if (mode === 'code' && stack.length === 0 && !CONTINUES_AFTER.has(last)) {
        let j = i + 1;
        while (j < V.length && /\s/.test(V[j])) j++;
        if (V.startsWith('</script', j) || !(CONTINUES_BEFORE.has(V[j]) || V.startsWith('||', j) || V.startsWith('&&', j))) break;
      }
      continue;
    }
    if (mode === 'str') {
      if (c === '\\') i++;
      else if (c === q) { mode = 'code'; last = 'v'; }
      continue;
    }
    if (mode === 'tpl') {
      if (c === '\\') i++;
      else if (c === '`') { mode = 'code'; last = 'v'; }
      else if (c === '$' && V[i + 1] === '{') { stack.push('T'); tplOpen.push(i + 2); i++; mode = 'code'; last = '{'; }
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') continue;
    if (c === '/' && V[i + 1] === '/') {
      const e = V.indexOf('\n', i);
      const stop = e === -1 ? V.length : e;
      blanks.push([i, stop]);
      i = stop - 1;
      continue;
    }
    if (c === '/' && V[i + 1] === '*') {
      const e = V.indexOf('*/', i + 2);
      const stop = e === -1 ? V.length : e + 2;
      blanks.push([i, stop]);
      for (let k = i; k < stop; k++) if (V[k] === '\n' && newline()) { i = k; return { end: i, blanks, tpl }; }
      i = stop - 1;
      continue;
    }
    if (c === '/' && (REGEX_AFTER.has(last) || (last === 'w' && /^(?:return|typeof|case|do|else|in|of|void|delete|instanceof|new)$/.test(lastWord)))) {
      const e = regexEnd(V, i);
      if (e > 0) { blanks.push([i, e]); i = e - 1; last = 'v'; continue; }
    }
    if (c === "'" || c === '"') { mode = 'str'; q = c; continue; }
    if (c === '`') { mode = 'tpl'; continue; }
    if (c === '<' && V.startsWith('</script', i)) break;
    if (c === ';' && stack.length === 0) break;
    if (OPENERS.has(c)) { stack.push(c); last = c; continue; }
    if (c === ')' || c === ']' || c === '}') {
      if (!stack.length) break;
      if (stack.pop() === 'T') { tpl.push([tplOpen.pop(), i]); mode = 'tpl'; continue; }
      last = c;
      continue;
    }
    if (/[\w$]/.test(c)) {
      let j = i;
      while (j < V.length && /[\w$]/.test(V[j])) j++;
      lastWord = V.slice(i, j);
      last = 'w';
      i = j - 1;
      continue;
    }
    last = c;
  }
  return { end: i, blanks, tpl };
}

/** `text` (starting at offset `base`) with the given ranges blanked; newlines are kept. */
function blankRanges(text, ranges, base) {
  const a = text.split('');
  for (const [s, e] of ranges) for (let k = Math.max(s, base); k < Math.min(e, base + a.length); k++) if (a[k - base] !== '\n') a[k - base] = ' ';
  return a.join('');
}

/** Index just past the string / template literal opened at `i` in `t` (nested `${…}` included), or t.length. */
function skipLiteral(t, i) {
  const q = t[i];
  for (let j = i + 1; j < t.length; j++) {
    if (t[j] === '\\') { j++; continue; }
    if (t[j] === q) return j + 1;
    if (q === '`' && t[j] === '$' && t[j + 1] === '{') {
      let depth = 1;
      for (j += 2; j < t.length && depth > 0; j++) {
        if (t[j] === "'" || t[j] === '"' || t[j] === '`') { j = skipLiteral(t, j) - 1; continue; }
        if (t[j] === '{') depth++;
        else if (t[j] === '}') depth--;
      }
      j--;
    }
  }
  return t.length;
}

/**
 * The value-carrying parts of one expression: split at depth 0 on `,` (arguments), then a ternary
 * (the condition is dropped: it never reaches the HTML), then `||` / `??`, then `&&` (only its right side
 * can be the value), then `+`. Each part is `{ text, off }` with `off` absolute.
 */
function splitTop(text, base) {
  const cuts = (t, test) => {
    const out = [];
    let depth = 0;
    let from = 0;
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (c === "'" || c === '"' || c === '`') { i = skipLiteral(t, i) - 1; continue; }
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (depth === 0) {
        const n = test(t, i);
        if (n) { out.push([from, i]); from = i + n; i += n - 1; }
      }
    }
    out.push([from, t.length]);
    return out;
  };
  const parts = [];
  const walk = (t, off) => {
    const commas = cuts(t, (s, i) => (s[i] === ',' ? 1 : 0));
    if (commas.length > 1) { for (const [a, b] of commas) walk(t.slice(a, b), off + a); return; }
    const isQ = (s, i) => s[i] === '?' && s[i + 1] !== '.' && s[i + 1] !== '?' && s[i - 1] !== '?';
    const qs = cuts(t, (s, i) => (isQ(s, i) ? 1 : 0));
    if (qs.length > 1) {
      // cond ? A : B — find the `:` that closes the FIRST `?` (nested ternaries count).
      const rest = t.slice(qs[0][1] + 1);
      let nest = 0;
      let colon = -1;
      cuts(rest, (s, i) => {
        if (colon !== -1) return 0;
        if (isQ(s, i)) nest++;
        else if (s[i] === ':') { if (nest === 0) colon = i; else nest--; }
        return 0;
      });
      if (colon !== -1) {
        const aOff = qs[0][1] + 1;
        walk(rest.slice(0, colon), off + aOff);
        walk(rest.slice(colon + 1), off + aOff + colon + 1);
        return;
      }
    }
    const ors = cuts(t, (s, i) => ((s.startsWith('||', i) || s.startsWith('??', i)) ? 2 : 0));
    if (ors.length > 1) { for (const [a, b] of ors) walk(t.slice(a, b), off + a); return; }
    const ands = cuts(t, (s, i) => (s.startsWith('&&', i) ? 2 : 0));
    if (ands.length > 1) { const [a, b] = ands[ands.length - 1]; walk(t.slice(a, b), off + a); return; }
    const pluses = cuts(t, (s, i) => (s[i] === '+' && s[i + 1] !== '+' && s[i + 1] !== '=' && s[i - 1] !== '+' ? 1 : 0));
    if (pluses.length > 1) { for (const [a, b] of pluses) walk(t.slice(a, b), off + a); return; }
    const lead = t.length - t.trimStart().length;
    parts.push({ text: t.trim(), off: off + lead });
  };
  walk(text, base);
  return parts;
}

const WHOLE_OPERAND = new RegExp(String.raw`^(?:${OPERAND})$`);
const IDENT = /^[A-Za-z_$][\w$]*$/;
const HTML_SINK = /\.(?:inner|outer)HTML\s*\+?=(?![=>])|\binsertAdjacentHTML\s*\(|\bdocument\.write(?:ln)?\s*\(|(?<!function\s*)\bsetAll\s*\(/g;
const TEXT_SINK = /\.(?:textContent|innerText)\s*=(?![=>])/g;

/**
 * Every unescaped interpolation into an HTML sink in `src`. `file` (repo-relative) selects the TRUSTED
 * entries. Three readings, de-duplicated by offset:
 *  (1) every line that looks like HTML: its concatenation operands, and the ternary / `||` branches of the
 *      groups concatenated on it;
 *  (2) every HTML sink STATEMENT, tracked by depth from the sink to its end (review 4 F1): the same rules
 *      over the whole statement (so a leading-`+` continuation line is read with the literal before it),
 *      every `${…}` of a template inside it, and every value-carrying part of its right-hand side — a raw
 *      member or call there is a finding (F2), and a bare local is followed to each of its assignments in
 *      the same client script, which are judged the same way (two hops);
 *  (3) text sinks (`.textContent =`, `.innerText =`) are blanked first, to their statement's end.
 */
export function findInterpolations(src, file = '') {
  const findings = [];
  const seen = new Set();
  const { vars, fns } = safeNames(src);
  const ctx = { vars, fns, trusted: new Set(Object.keys(TRUSTED[file] || {})) };
  const rawLines = src.split('\n');
  const starts = [0];
  for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
  const lineIdx = (off) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= off) lo = mid; else hi = mid - 1; }
    return lo;
  };
  const { V: view, embedded } = clientView(src, file);

  // (3) Text sinks render text: blank their right-hand side to the statement's end.
  const chars = view.split('');
  TEXT_SINK.lastIndex = 0;
  let t;
  while ((t = TEXT_SINK.exec(view)) !== null) {
    const from = t.index + t[0].length;
    const { end } = scanStatement(view, from, embedded, lineIdx);
    for (let k = from; k < end; k++) if (chars[k] !== '\n') chars[k] = ' ';
  }
  const V = chars.join('');

  const report = (off, expr, force = false) => {
    if (seen.has(off) || (!force && operandSafe(expr, ctx))) return;
    seen.add(off);
    const line = lineIdx(off);
    findings.push({ line: line + 1, expr: expr.trim(), text: (rawLines[line] || '').trim().slice(0, 140) });
  };
  const scanRules = (text, base) => {
    const run = (s, at, rules) => {
      for (const RE of rules) {
        RE.lastIndex = 0;
        let m;
        while ((m = RE.exec(s)) !== null) {
          let from = m.index;
          for (const g of m.slice(1)) {
            if (g === undefined) continue;
            const pos = s.indexOf(g, from);
            from = pos + g.length;
            if (/^(?:['"]|-?\d)/.test(g)) continue;
            report(at + pos, g);
          }
        }
      }
    };
    run(text, base, CONCAT_RULES);
    for (const [start, group] of concatGroups(text)) run(group, base + start, BRANCH_RULES);
  };

  // (1) Lines that look like HTML.
  V.split('\n').forEach((raw, i) => {
    const line = maskSafeArgs(raw, ctx);
    if (/<\/?[a-z]|&middot;|&nbsp;|&mdash;|style="/.test(line)) scanRules(line, starts[i]);
  });

  // (2) HTML sink statements.
  const region = (off) => {
    const li = lineIdx(off);
    if (embedded[li]) {
      let a = li;
      let b = li;
      while (a > 0 && embedded[a - 1]) a--;
      while (b + 1 < embedded.length && embedded[b + 1]) b++;
      return [starts[a], b + 1 < starts.length ? starts[b + 1] : V.length];
    }
    const a = V.lastIndexOf('<script', off);
    const b = V.indexOf('</script', off);
    return [a === -1 ? 0 : a, b === -1 ? V.length : b];
  };
  const judge = (from, hops, followed) => {
    const st = scanStatement(V, from, embedded, lineIdx);
    const text = maskSafeArgs(blankRanges(V.slice(from, st.end), st.blanks, from), ctx);
    scanRules(text, from);
    const part = (p) => {
      const s = p.text;
      if (!s || /^(?:-?\d|['"`])/.test(s) && skipLiteral(s, 0) >= s.length) return;
      if (/^-?\d[\d.]*$/.test(s)) return;
      if (s[0] === '(' && closeParen(s, 0) === s.length - 1) { for (const q of splitTop(s.slice(1, -1), p.off + 1)) part(q); return; }
      if (s[0] === '[') return;
      if (/\.join\s*\((?:[^()]|\([^()]*\))*\)$/.test(s)) { if (!/\.map\s*\(/.test(s)) report(p.off, s, true); return; }
      if (!WHOLE_OPERAND.test(s)) return;
      if (IDENT.test(s) && !operandSafe(s, ctx)) {
        if (hops > 0 && !followed.has(s)) follow(s, p.off, hops - 1, new Set([...followed, s]));
        return;
      }
      report(p.off, s);
    };
    for (const [a, b] of st.tpl) if (a >= from && b <= st.end) for (const p of splitTop(text.slice(a - from, b - from), a)) part(p);
    for (const p of splitTop(text, from)) part(p);
  };
  const follow = (name, off, hops, followed) => {
    const [a, b] = region(off);
    const ASSIGN = new RegExp(String.raw`(?<![\w$.])${name.replace(/\$/g, '\\$')}\s*\+?=(?![=>])`, 'g');
    const scope = V.slice(a, b);
    let m;
    while ((m = ASSIGN.exec(scope)) !== null) judge(a + m.index + m[0].length, hops, followed);
  };
  HTML_SINK.lastIndex = 0;
  let s;
  while ((s = HTML_SINK.exec(V)) !== null) judge(s.index + s[0].length, 2, new Set());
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

/**
 * Print the token as the last line and set the exit code. Never `process.exit()`: it can drop a queued
 * pipe write, and the token is the last line written (tests/unit/verdict-exit-path.test.ts). Callers
 * `return emit(...)`.
 */
function emit(token, value, code, lines = []) {
  for (const l of lines) console.error(l);
  console.log(`${token}=${value}`);
  process.exitCode = code;
}

function main() {
  if (argv.includes('--self-test')) {
    const fails = selfTest();
    if (fails.length) return emit(SELFTEST, 'FAIL', 1, ['✖ escape-lint self-test FAILED:', ...fails.map((f) => '   - ' + f)]);
    const scoped = Object.values(TRUSTED).reduce((n, t) => n + Object.keys(t).length, 0);
    console.log(`✓ escape-lint self-test: ${ROWS.length} rows + ${scoped} trusted-scope checks`);
    return emit(SELFTEST, 'PASS', 0);
  }

  const stFails = selfTest();
  if (stFails.length) return emit(VERDICT, 'INDETERMINATE', 3, ['✖ escape-lint: the built-in self-test failed — a detector that cannot fire cannot pass anything:', ...stFails.map((f) => '   - ' + f)]);

  /** @type {string[]} */
  let tracked = [];
  try {
    tracked = execFileSync('git', ['ls-files', '-z', 'landing', 'src'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  } catch (e) {
    return emit(VERDICT, 'INDETERMINATE', 3, [`✖ escape-lint: could not list the corpus (git ls-files): ${e instanceof Error ? e.message : e}`]);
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
  if (unreadable.length) return emit(VERDICT, 'INDETERMINATE', 3, [`✖ escape-lint: ${unreadable.length} tracked file(s) unreadable: ${unreadable.join(', ')}`]);
  const missing = REQUIRED_RENDERERS.filter((name) => !corpus.some(({ src }) => new RegExp(String.raw`function\s+${name}\s*\(`).test(src)));
  if (missing.length) return emit(VERDICT, 'INDETERMINATE', 3, [`✖ escape-lint: the corpus lacks ${missing.join(', ')} — refusing a vacuous pass`]);

  // Both FAIL causes are reported together, so a stale TRUSTED entry never hides the findings.
  const stale = staleTrusted(read);
  const offenders = [];
  for (const { f, src } of corpus) {
    for (const h of findInterpolations(src, f)) offenders.push(`${f}:${h.line}  ${h.expr}  →  ${h.text}`);
  }
  const pages = corpus.filter(({ f }) => f.startsWith('landing/')).length;
  const scope = `${corpus.length} file(s): ${pages} landing page(s) + ${corpus.length - pages} function-rendered src file(s)`;
  if (stale.length || offenders.length) {
    return emit(VERDICT, 'FAIL', 1, [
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
  return emit(VERDICT, 'PASS', 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
