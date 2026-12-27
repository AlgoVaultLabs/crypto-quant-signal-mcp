#!/usr/bin/env node
/**
 * check-coin-aliases.mjs: no new typed coin name in src/ (OPS-COIN-NAMES-W7 CH1).
 *
 * THE CLASS THIS RETIRES: a coin's name typed by hand. Every exchange writes a coin its own way, so every adapter brought a
 * table of pairs, and each table ended where somebody stopped typing: a contract without a line reached a customer under
 * its exchange's code. The hourly job (src/lib/coin-name-job.ts) names every contract by its price now. The old tables name
 * nothing a customer reads any more, but the next adapter is a copy of one.
 *
 * WHAT IT FINDS, in the syntax tree of every .ts and .json under src/ (a comment is no code):
 *   a pair   one coin's text typed as another. The key is in capitals and digits, the value too or in small letters:
 *            property   { AAA: 'BBB' }, also an enum, a class field, a list of texts as the value
 *            entry      [['AAA', 'BBB']], alone or in a Map
 *            set        names['AAA'] = 'BBB', names.AAA = 'BBB', names.set('AAA', 'BBB')
 *            choice     coin === 'AAA' ? 'BBB' : coin
 *            if         if (coin === 'AAA') with a return or an assignment
 *            case       case 'AAA': return 'BBB'
 *            replace    symbol.replace('AAA', 'BBB')
 *   a cut    a beginning or an ending in capitals, or a lot (1000, 1M, k), taken off or glued on:
 *            pattern    replace, match or exec with such a text or pattern, also one that takes off any number in front
 *            slice      a slice in the same function as a startsWith, endsWith or test of one
 *            glue       `1000${coin}`, 'k' + coin, `${coin}STOCK`
 * Texts and patterns are followed through a constant of the same file.
 *
 * WHAT IS NONE: a side with one of our own words (OWN), a quote currency or contract mark (MARKS), a date, a number and its
 * unit. A new word goes into OWN only if no exchange lists it: `ALL`, `WIN` and `INDEX` are coins.
 *
 * FREE: the naming step and the closed data of old texts (FREE). Everything else that stands today is in
 * ops/coin-alias-baseline.json, with its reason. The list is exact both ways: a find without an entry fails, and so does an
 * entry without its find. MOST holds how many there may be, and an alias only ever goes: never raise its number.
 *
 * WHAT IT DOESN'T SEE: a key in small letters, an object behind a key or with two text fields ({ from: 'AAA', to: 'BBB' }),
 * a list the code walks (['AAA'].includes(coin), for (const lot of LOTS)), a pattern in a table, a text from another file
 * or in a call's argument, another coin's text as the answer to startsWith or test (only their slice), an answer behind
 * &&, ??= or +=, a slice after === or indexOf, split and concat, a single letter glued in front, an affix that a pattern
 * takes off only beside a digit or off one typed name (/\dSTOCK$/ and /^\d*AAA$/ read like a number and its unit).
 *
 * VERDICT: one last line `COIN_ALIAS_VERDICT=PASS|FAIL|INDETERMINATE`, exit 0 / 1 / 3. INDETERMINATE: something was not read
 * (no code under src/, a file or the list doesn't parse, a pattern doesn't compile or holds a class inside a class,
 * typescript isn't there), and the line in front says what. Callers gate on the token.
 *
 * USAGE
 *   node scripts/check-coin-aliases.mjs [--check] [--root <dir>]
 *   node scripts/check-coin-aliases.mjs --self-test
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const GATE = 'COIN_ALIAS';
export const CODES = { PASS: 0, FAIL: 1, INDETERMINATE: 3 };
export const LIST = 'ops/coin-alias-baseline.json';
export const FREE = ['src/lib/coin-names.ts', 'src/lib/old-coin-names.ts'];
const PAIRS = ['property', 'entry', 'set', 'choice', 'if', 'case', 'replace'];
const CUTS = ['pattern', 'slice', 'glue'];
export const FORMS = [...PAIRS, ...CUTS];
/** How many texts the list may hold: aliases, pairs that are no coin's, cuts. */
export const MOST = { alias: 90, other: 9, cut: 10 };

/** Our own words. None is a coin on any exchange. */
export const OWN = new Set(('BINANCE BYBIT OKX BITGET GATE MEXC KUCOIN PHEMEX BINGX HTX WEEX BITMART WHITEBIT '
  + 'BUY SELL HOLD SHORT CRYPTO TRADFI EQUITY COMMODITY PREMARKET '
  + 'PASS FAIL INDETERMINATE UNKNOWN STRONG MODERATE WEAK NEUTRAL RANGING FADE').split(' '));
/** Quote currencies and contract marks: an exchange's form, no name. */
const MARKS = new Set('USDT USDTM USDC USD PERP SWAP M CMT'.split(' '));
/** What a number ends in. */
const UNITS = new Set('K M B KB MB GB TB H D W'.split(' '));

const CAPS = /^[0-9A-Z]*[A-Z][0-9A-Z]*$/;
const COIN = /^[a-z]?[0-9A-Z]*[A-Z][0-9A-Z]*$/; // with one small letter in front: kBBB, u1000BBB
const LOT = /^(?:[a-z]?10{3,}|k)$/; // 1M is in capitals
const DATE = /^(?:T\d*|Z)$/;

let ts;
function loadTs() {
  ts ??= createRequire(import.meta.url)('typescript');
}

// ── Texts ──

const own = (text) => OWN.has(text.toUpperCase());

/** The coin in a text: `BBB-USDT-SWAP` and `cmt_bbbusdt` are two exchanges' forms of one. */
function coinOf(text) {
  const parts = text.split(/[-_/.:]/).filter((p) => p && !MARKS.has(p.toUpperCase()));
  return parts.length === 1 ? parts[0].replace(/^(.+?)(?:USDTM?|USDC|USD)$/i, '$1') : text;
}

/** `AAA>BBB` where one coin's text is typed as another, else null. */
function pairOf(key, value) {
  if (key === null || value === null) return null;
  const a = coinOf(key), b = coinOf(value);
  if (own(a) || own(b) || a.toUpperCase() === b.toUpperCase()) return null;
  const typed = COIN.test(a) || (/^\d+$/.test(a) && /[A-Z]/.test(b));
  return typed && (COIN.test(b) || /^[0-9a-z]+$/.test(b)) ? `${a}>${b}` : null;
}

/** A text that says something about a coin when it stands in front of its name or behind it. */
const affix = (text) => LOT.test(text) || (CAPS.test(text) && !MARKS.has(text) && !own(text) && !DATE.test(text) && text !== '0X');

/** The one word of a text, without the signs around it: `_ABC` is ABC, `A_B` is none. */
const word = (text) => /^[-_/.:]*([0-9A-Za-z]+)[-_/.:]*$/.exec(text)?.[1] ?? '';

/** A pattern's pieces: the start of a group, an escape with all that belongs to it, a class, a count, a word, a sign. */
const PIECES = /\(\?(?:[:=!]|<[=!]|<\w+>)|\\(?:[pPu]\{[\w=]*\}|u[0-9A-Fa-f]{4}|x[0-9A-Fa-f]{2}|c[A-Za-z]|k<[^>]*>|.)|\[(?:\\.|[^\]\\])*\]|\{[\d,]+\}|[0-9A-Za-z]+|[^]/g;

/** Does a pattern take an affix off a coin's text? `by` is the method that uses it. */
function takesOff({ source, flags, shown }, by) {
  const tokens = source.match(PIECES) ?? [], mode = flags.replace(/[^iuv]/g, '');
  if (flags.includes('v') && tokens.some((t) => /^\[(?:\\.|[^[\\])*\[/.test(t))) throw new Error(`a class inside a class is not read: ${shown}`);
  if (tokens.some((t) => /^(?:[\s=:%]|\\s)$/.test(t))) return false; // it reads a line of text, no symbol
  // A piece alone, as the pattern's own i, u or v reads it. A back reference (\k) takes nothing of its own.
  const takes = (t, char) => /^(?:\.$|\\(?!k)[A-Za-z]|\[)/.test(t) && new RegExp(`^${t}$`, mode).test(char);
  const taken = tokens.filter((t, i) => !/^\(\?<?!/.test(tokens[i - 1])); // what must not be there, (?!\d), isn't taken
  const letters = taken.some((t) => takes(t, 'Q')), digits = taken.some((t) => takes(t, '7') && !takes(t, 'Q'));
  const words = tokens.flatMap((t) => (/^\[[A-Za-z]+\]$/.test(t) ? [...t.slice(1, -1)] : [t]));
  const typed = words.filter((t) => affix(flags.includes('i') ? t.toUpperCase() : t));
  if (typed.length && (letters || !digits)) return true;
  // The rest is tried on a coin nobody lists. An affix beside digits is a number's unit, unless it's found without a digit too.
  const pattern = new RegExp(source, flags.replace(/[gy]/g, ''));
  if (typed.length) return typed.some((t) => [`${t}QZJ${t}`, `${t}-QZJ-${t}`].some((text) => pattern.exec(text)?.[0].includes(t)));
  // No affix typed: it may still take off any number in front.
  if (by === 'replace' && '1000QZJ'.replace(new RegExp(source, flags), '') === 'QZJ') return true;
  return ['1000QZJ', '1000QZJUSDT'].some((text) => pattern.exec(text)?.includes('1000')) && !pattern.test('1000');
}

// ── The finder ──

const bare = (n) => {
  while (n && [ts.isParenthesizedExpression, ts.isNonNullExpression, ts.isAsExpression, ts.isSatisfiesExpression, ts.isTypeAssertionExpression].some((is) => is(n))) n = n.expression;
  return n;
};

/** What stands behind a constant of this file; anything else is itself, a constant without a value too. */
function known(node) {
  const n = bare(node);
  if (!n || !ts.isIdentifier(n)) return n;
  for (let at = n.parent; at; at = at.parent) {
    for (const s of at.statements ?? []) {
      if (!ts.isVariableStatement(s) || !(s.declarationList.flags & ts.NodeFlags.Const)) continue;
      for (const d of s.declarationList.declarations) if (d.name.text === n.text) return bare(d.initializer) ?? n;
    }
  }
  return n;
}

const textOf = (node) => { const n = known(node); return n && ts.isStringLiteralLike(n) ? n.text : null; };

function patternOf(node) {
  const n = known(node);
  if (!n) return null;
  if (ts.isRegularExpressionLiteral(n)) {
    const at = n.text.lastIndexOf('/');
    return { source: n.text.slice(1, at), flags: n.text.slice(at + 1), shown: n.text };
  }
  if ((ts.isNewExpression(n) || ts.isCallExpression(n)) && ts.isIdentifier(n.expression) && n.expression.text === 'RegExp') {
    const source = textOf(n.arguments?.[0]), flags = textOf(n.arguments?.[1]) ?? '';
    return source === null ? null : { source, flags, shown: `/${source}/${flags}` };
  }
  return null;
}

const isPlus = (n) => Boolean(n) && ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken;
const isAssignment = (n) => ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken;

/** A template or a chain of `+` as its texts, with null for everything else. */
function partsOf(node) {
  const n = bare(node), text = textOf(n);
  if (text !== null) return [text];
  if (n && ts.isTemplateExpression(n)) return [n.head.text, ...n.templateSpans.flatMap((s) => [...partsOf(s.expression), s.literal.text])];
  return isPlus(n) ? [...partsOf(n.left), ...partsOf(n.right)] : [null];
}

/** The texts an expression can give. */
function valuesOf(node) {
  const n = bare(node);
  if (n && ts.isConditionalExpression(n)) return [...valuesOf(n.whenTrue), ...valuesOf(n.whenFalse)];
  return [partsOf(n).filter(Boolean).join('') || null];
}

/** The texts a condition compares with: for `===`, or with `same` false for `!==`. */
function askedIn(node, same) {
  const n = bare(node);
  if (!ts.isBinaryExpression(n)) return [];
  const op = ts.tokenToString(n.operatorToken.kind);
  if (op === '||' || op === '&&') return [...askedIn(n.left, same), ...askedIn(n.right, same)];
  return (same ? ['===', '=='] : ['!==', '!=']).includes(op) ? [textOf(n.left) ?? textOf(n.right)] : [];
}

/** The texts a branch returns or assigns. */
function givenIn(n) {
  if (!n) return [];
  if (ts.isReturnStatement(n)) return valuesOf(n.expression);
  if (isAssignment(n)) return valuesOf(n.right);
  const out = [];
  ts.forEachChild(n, (c) => { out.push(...givenIn(c)); });
  return out;
}

const leaves = (n) => Boolean(n) && (ts.isReturnStatement(n) || ts.isContinueStatement(n) || ts.isThrowStatement(n) || (ts.isBlock(n) && leaves(n.statements.at(-1))));

/** What is glued to a gap in a template or a sum: the word before it, the word behind it. */
function gluedOn(parts) {
  const run = [], out = [];
  for (const p of parts) if (p !== null && typeof run.at(-1) === 'string') run.push(run.pop() + p); else run.push(p);
  run.forEach((p, i) => {
    if (p === null) return;
    const before = i < run.length - 1 ? /(?:^|[^0-9A-Za-z\s])([0-9A-Za-z]+)$/.exec(p)?.[1] : undefined;
    const behind = i > 0 ? /^([0-9A-Za-z]+)(?=$|[^0-9A-Za-z\s])/.exec(p)?.[1] : undefined;
    if (before && affix(before) && (LOT.test(before) || before.length > 1)) out.push(`${before}…`);
    if (behind && affix(behind) && CAPS.test(behind) && !UNITS.has(behind)) out.push(`…${behind}`);
  });
  return out;
}

/** Every pair and cut in one file: { form, file, line, text }. */
export function findsIn(rel, text, forms = FORMS) {
  loadTs();
  if (FREE.includes(rel)) return [];
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
  if (sf.parseDiagnostics?.length !== 0) throw new Error('does not parse');
  const finds = [], asks = [], sliced = new Set();
  const add = (form, node, found) => {
    if (found && forms.includes(form)) finds.push({ form, file: rel, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1, text: found });
  };
  const addPairs = (form, node, keys, values) => { for (const p of new Set(keys.flatMap((k) => values.map((v) => pairOf(k, v))))) add(form, node, p); };
  const outermost = (n) => { let out = sf; for (let at = n.parent; at; at = at.parent) if (ts.isFunctionLike(at)) out = at; return out; };

  const visitCall = (n) => {
    const { name, expression: on } = n.expression, does = name.text, [a, b] = n.arguments;
    if (does === 'set') addPairs('set', name, [textOf(a)], valuesOf(b));
    if (/^replace(?:All)?$/.test(does) && a) {
      const said = textOf(a), p = said === null ? patternOf(a) : null;
      const whole = said ?? /^\^?([0-9A-Za-z]+)\$?$/.exec(p?.source ?? '')?.[1] ?? null;
      const pairs = valuesOf(b).filter((v) => pairOf(whole, v));
      if (pairs.length) addPairs('replace', name, [whole], pairs);
      else if (said === null ? p && takesOff(p, 'replace') : affix(word(said))) add('pattern', name, said ?? p.shown);
    }
    const p = does === 'exec' || does === 'test' ? patternOf(on) : /^match(?:All)?$/.test(does) ? patternOf(a) : null;
    if (p && takesOff(p, does)) { if (does === 'test') asks.push([name, p.shown]); else add('pattern', name, p.shown); }
    if (/^(?:starts|ends)With$/.test(does) && affix(word(textOf(a) ?? ''))) asks.push([name, textOf(a)]);
    if (/^(?:slice|substring|substr)$/.test(does)) sliced.add(outermost(n));
  };

  (function visit(n) {
    if (ts.isPropertyAssignment(n) || ts.isEnumMember(n) || ts.isPropertyDeclaration(n)) {
      const key = ts.isComputedPropertyName(n.name) ? textOf(n.name.expression) : n.name.text ?? null, value = bare(n.initializer);
      const many = value && ts.isArrayLiteralExpression(value) ? value.elements.map(textOf).filter((t) => t !== null && t.length > 1 && CAPS.test(t)) : null;
      addPairs('property', n, [key], many ?? valuesOf(value));
    } else if (ts.isArrayLiteralExpression(n)) {
      for (const e of n.elements.map(known)) if (ts.isArrayLiteralExpression(e) && e.elements.length === 2) addPairs('entry', e, [textOf(e.elements[0])], valuesOf(e.elements[1]));
    } else if (isAssignment(n)) {
      const to = bare(n.left);
      addPairs('set', n, [ts.isPropertyAccessExpression(to) ? to.name.text : ts.isElementAccessExpression(to) ? textOf(to.argumentExpression) : null], valuesOf(n.right));
    } else if (ts.isConditionalExpression(n)) {
      addPairs('choice', n, askedIn(n.condition, true), valuesOf(n.whenTrue));
      addPairs('choice', n, askedIn(n.condition, false), valuesOf(n.whenFalse));
    } else if (ts.isIfStatement(n)) {
      const beside = n.parent.statements, next = leaves(n.thenStatement) && beside ? beside[beside.indexOf(n) + 1] : undefined;
      addPairs('if', n, askedIn(n.expression, true), givenIn(n.thenStatement));
      addPairs('if', n, askedIn(n.expression, false), givenIn(n.elseStatement ?? next));
    } else if (ts.isCaseBlock(n)) {
      let open = [];
      for (const c of n.clauses) {
        open.push(ts.isCaseClause(c) ? textOf(c.expression) : null);
        if (c.statements.length) { addPairs('case', c, open, c.statements.flatMap(givenIn)); open = []; }
      }
    } else if (ts.isVariableStatement(n) && n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) { // another file may use it
      for (const d of n.declarationList.declarations) { const p = patternOf(d.initializer); if (p && takesOff(p, 'exec')) add('pattern', d, p.shown); }
    } else if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
      visitCall(n);
    } else if ((ts.isTemplateExpression(n) || isPlus(n)) && !isPlus(n.parent)) {
      for (const g of gluedOn(partsOf(n))) add('glue', n, g);
    }
    ts.forEachChild(n, visit);
  })(sf);
  for (const [node, said] of asks) if (sliced.has(outermost(node))) add('slice', node, said);
  return finds;
}

// ── The list ──

const INSTEAD = [
  "[coin-aliases] what to do instead: type no name. Send the exchange's own text; the hourly job names it by price.",
  '[coin-aliases] docs/RUNBOOK-VENUE-SHADOW-ONBOARDING.md, "A new exchange declares its contract list", says what that takes.',
  `[coin-aliases] Is it no coin's text (a metric, an interval)? It gets an entry in ${LIST} with its reason, and the number in this gate goes up by one.`,
];

/** The finds against the list, exactly, both ways. */
export function judge(finds, list, most = MOST) {
  if (!Array.isArray(list?.entries) || !list.entries.every((e) => Array.isArray(e?.texts))) {
    return { verdict: 'INDETERMINATE', lines: [`[coin-aliases] ${LIST} has no entries that can be read`] };
  }
  const fails = [], count = { alias: 0, other: 0, cut: 0 }, left = new Map();
  for (const e of list.entries) {
    if (!(CUTS.includes(e.form) ? ['cut'] : PAIRS.includes(e.form) ? ['alias', 'other'] : []).includes(e.kind)) fails.push(`${e.file} ${e.form}: "${e.kind}" is no kind of this form`);
    if (!e.reason?.trim()) fails.push(`${e.file} ${e.form}: an entry without a reason`);
    count[e.kind] += e.texts.length;
    for (const t of e.texts) { const key = `${e.file} ${e.form} ${t}`; left.set(key, (left.get(key) ?? 0) + 1); }
  }
  for (const f of finds) {
    const key = `${f.file} ${f.form} ${f.text}`, n = left.get(key) ?? 0;
    if (n > 0) left.set(key, n - 1); else fails.push(`${f.file}:${f.line} ${f.form} ${f.text}: typed, and without an entry in ${LIST}`);
  }
  for (const [key, n] of left) if (n > 0) fails.push(`${key}: in ${LIST}, but no longer in the code. Take it out of the list`);
  for (const [kind, name] of [['alias', 'aliases'], ['other', "pairs that are no coin's"], ['cut', 'cuts']]) {
    if (count[kind] > most[kind]) fails.push(`${count[kind]} ${name} in ${LIST}, and this gate allows ${most[kind]}${kind === 'alias' ? ': they only get fewer' : ''}`);
    if (count[kind] < most[kind]) fails.push(`${count[kind]} ${name} in ${LIST}, and the number in this gate is ${most[kind]}: lower it in the same change`);
  }
  const lines = [`[coin-aliases] ${count.alias} aliases, ${count.other} pairs that are no coin's, ${count.cut} cuts in ${LIST}; ${finds.length} finds in the code`];
  return fails.length ? { verdict: 'FAIL', lines: [...lines, ...fails.map((f) => `  FAIL ${f}`), ...INSTEAD] } : { verdict: 'PASS', lines };
}

function filesUnder(root) {
  const out = [];
  (function walk(rel) {
    for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isDirectory()) walk(`${rel}/${e.name}`); else if (/\.(?:[cm]?tsx?|json)$/.test(e.name)) out.push(`${rel}/${e.name}`);
    }
  })('src');
  return out;
}

export function runCheck(root) {
  try {
    const files = filesUnder(root);
    if (files.length === 0) throw new Error(`no code under ${root}/src`);
    loadTs(); // here, so that a missing typescript isn't laid on the first file
    const finds = files.flatMap((rel) => {
      try { return findsIn(rel, fs.readFileSync(path.join(root, rel), 'utf8')); } catch (e) { throw new Error(`${rel}: ${e.message}`); }
    });
    let list;
    try { list = JSON.parse(fs.readFileSync(path.join(root, LIST), 'utf8')); } catch (e) { throw new Error(`${LIST}: ${e.message}`); }
    const { verdict, lines } = judge(finds, list);
    return { verdict, lines: [`[coin-aliases] ${files.length} files read`, ...lines], finds };
  } catch (e) {
    return { verdict: 'INDETERMINATE', lines: [`[coin-aliases] not read: ${e.message}`] };
  }
}

// ── Self-test ──

/** Code, and what the gate has to say about it. The coins are made up. */
export const SELF_TEST_CASES = [
  // found: a pair
  ["const n = { AAA: 'BBB', '1000QZJ': 'QZJ', CCC: 'bbb' };", ['property AAA>BBB', 'property 1000QZJ>QZJ', 'property CCC>bbb']],
  ["const S = 'USDT'; const n = { AAA: `BBB-${S}`, CCC: ['BBB', 'QZJ'] };", ['property AAA>BBB', 'property CCC>BBB', 'property CCC>QZJ']],
  ["enum N { AAA = 'BBB' }", ['property AAA>BBB']],
  ['{ "AAA": "BBB" }', ['property AAA>BBB'], 'src/a.json'],
  ["const n = new Map([['AAA', 'BBB']]);", ['entry AAA>BBB']],
  ["n['AAA'] = 'BBB'; n.CCC = 'BBB'; n.set('QZJ', 'BBB');", ['set AAA>BBB', 'set CCC>BBB', 'set QZJ>BBB']],
  ["const n = c === 'AAA' ? 'BBB' : c;", ['choice AAA>BBB']],
  ["const n = c !== 'AAA' && c !== 'CCC' ? c : 'BBB';", ['choice AAA>BBB', 'choice CCC>BBB']],
  ["function f(c) { if (c === 'AAA') return 'BBB'; return c; }", ['if AAA>BBB']],
  ["function f(c) { if (c !== 'AAA') return c; return 'BBB'; }", ['if AAA>BBB']],
  ["if (c === 'AAA') { n = 'BBB'; } else n = c;", ['if AAA>BBB']],
  ["switch (c) { case 'AAA': case 'CCC': n = 'BBB'; break; default: n = c; }", ['case AAA>BBB', 'case CCC>BBB']],
  ["s.replace('AAA', 'BBB'); s.replace(/^CCC$/, 'BBB');", ['replace AAA>BBB', 'replace CCC>BBB']],
  // found: a cut
  ["s.replace(/^1000/, ''); s.replace('1000', ''); s.replace(/stock$/i, '');", ['pattern /^1000/', 'pattern 1000', 'pattern /stock$/i']],
  ["const LOT = /^(?:1M|k)(.+)$/; LOT.exec(s); s.match(/^(\\d+)([A-Z]+)$/);", ['pattern /^(?:1M|k)(.+)$/', 'pattern /^(\\d+)([A-Z]+)$/']],
  ["s.replace(/^\\d+/, ''); export const P = /^1000/;", ['pattern /^\\d+/', 'pattern /^1000/']],
  ["/^1000([a-z0-9]+)STOCK$/i.exec(s);", ['pattern /^1000([a-z0-9]+)STOCK$/i']],
  ["s.replace(/^1000(?!\\d)/, ''); s.replace(/(?<!\\d)STOCK$/, ''); s.replace(/^1000(?!\\p{N})/u, ''); /(?<!\\p{N})STOCK$/u.exec(s);",
    ['pattern /^1000(?!\\d)/', 'pattern /(?<!\\d)STOCK$/', 'pattern /^1000(?!\\p{N})/u', 'pattern /(?<!\\p{N})STOCK$/u']],
  ["s.replace(/[^A-Z]*STOCK$/, ''); s.replace(/[^a-z]*stock$/i, ''); /^1000\\P{L}*/u.exec(s); /^1000[^a-z]*/i.exec(s); s.replace(/^\\p{N}*1000/u, '');",
    ['pattern /[^A-Z]*STOCK$/', 'pattern /[^a-z]*stock$/i', 'pattern /^1000\\P{L}*/u', 'pattern /^1000[^a-z]*/i', 'pattern /^\\p{N}*1000/u']],
  ["const n = s.startsWith('1000') ? s.slice(4) : s;", ['slice 1000']],
  ["const n = s.endsWith('STOCK') || /^k[A-Z]/.test(s) ? s.slice(1) : s;", ['slice STOCK', 'slice /^k[A-Z]/']],
  ["const n = [`1000${c}USDT`, 'k' + c, `${c}STOCK`];", ['glue 1000…', 'glue k…', 'glue …STOCK']],
  // left alone
  ["const n = { AAA: 'aaa', BBB: 'BBB_USDT', CCC: 'No such coin.' }; // { AAA: 'BBB' }", []],
  [`const n = { AAA: 'GATE', BUY: 'BBB', CRYPTO: 'CCC', QZJ: 'pass' };`, []],
  ...[...MARKS].map((m) => [`s.replace(/[-_]?${m}$/, ''); s.replace(/^${m}_/i, ''); const n = s.endsWith('${m}') ? s.slice(0, -1) : \`\${c}-${m}\` + \`\${c}${m}\`;`, []]),
  ["const n = [`${day}T00:00:00Z`, iso.replace(/T.*$/, ''), iso.endsWith('Z') && iso.slice(0, 10)];", []],
  ["/^(\\d+)([mhdwMK])$/.exec(tf); /(\\d+)/.exec(line); const n = [`${v}K`, `0x${hex}`];", []],
  ["/(?<=\\d)K$/.exec(v); /^(\\d+)(?!\\d)K$/.exec(v); /^1000\\d*$/.exec(v);", []],
  ["const big = s.startsWith('1000'), lot = /^1000/.test(s), two = c === 'AAA' || c === 'BBB', all = ['AAA', 'BBB'];", []],
  ["s.replace(/[\\u{1F300}-\\u{1FAFF}]/gu, '');", []],
  ["s.replace(/^\\uFEFF/, ''); s.replace(/\\u200b|\\xA0|\\cJ|\\p{Cf}/gu, ''); /(?<AAA>['\"])x\\k<AAA>/u.exec(s);", []],
  ["s.replace(new RegExp('\\\\p{[^}]+}', 'g'), ''); s.replace(/[(?!-#)]/g, '');", []],
  ["declare const BUILD_ID: string; export const all = [BUILD_ID, 'x'];", []],
  ...FREE.map((rel) => ["const n = { AAA: 'BBB' }; s.replace(/^1000/, '');", [], rel]),
];
/** As many checks as the self-test has today. Fewer: it checks less than it says. */
const SELF_TEST_MIN = 55;

export function runSelfTest({ forms = FORMS, cases = SELF_TEST_CASES } = {}) {
  const lines = [];
  let checks = 0, failed = 0;
  const check = (name, got, want) => {
    checks++;
    const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
    if (g !== w) { failed++; lines.push(`  FAIL ${name}: got ${g}, want ${w}`); }
  };
  const verdictOf = (fn) => { try { return fn().verdict; } catch (e) { return `threw: ${e.message}`; } };
  try {
    loadTs();
    for (const [code, want, rel = 'src/a.ts'] of cases) check(`${rel}: ${code}`, findsIn(rel, code, forms).map((f) => `${f.form} ${f.text}`), want);

    const finds = findsIn('src/a.ts', "const n = { AAA: 'BBB' };"), one = { alias: 1, other: 0, cut: 0 }, none = { alias: 0, other: 0, cut: 0 };
    const entry = { file: 'src/a.ts', kind: 'alias', form: 'property', texts: ['AAA>BBB'], reason: 'made up' };
    const judged = (entries, most = one, found = finds) => verdictOf(() => judge(found, { entries }, most));
    check('an entry for the find', judged([entry]), 'PASS');
    check('a find without an entry', judged([], none), 'FAIL');
    check('an entry without its find', judged([entry], one, []), 'FAIL');
    check('one entry for two finds', judged([entry], one, [...finds, ...finds]), 'FAIL');
    check('more than the gate allows', judged([entry], none), 'FAIL');
    check('fewer than the gate says', judged([entry], { ...one, alias: 2 }), 'FAIL');
    check('no reason', judged([{ ...entry, reason: ' ' }]), 'FAIL');
    check('a kind of another form', judged([{ ...entry, kind: 'cut' }], { ...none, cut: 1 }), 'FAIL');
    check('a list without entries', verdictOf(() => judge(finds, {}, one)), 'INDETERMINATE');
    check('a file that does not parse', verdictOf(() => findsIn('src/a.ts', "const n = { AAA: 'BBB'")), 'threw: does not parse');
    check('a class inside a class', verdictOf(() => findsIn('src/a.ts', "s.replace(/[[a-z]--[aeiou]]/v, '');")), 'threw: a class inside a class is not read: /[[a-z]--[aeiou]]/v');
    check('a root that is not there', verdictOf(() => runCheck(path.join(path.dirname(fileURLToPath(import.meta.url)), 'not-there'))), 'INDETERMINATE');
    check('the exit codes', CODES, { PASS: 0, FAIL: 1, INDETERMINATE: 3 });
  } catch (e) {
    return { verdict: 'INDETERMINATE', lines: [...lines, `[coin-aliases] self-test not run: ${e.message}`] };
  }
  lines.push(`[coin-aliases] self-test: ${checks} checks, ${failed} failed`);
  if (failed) return { verdict: 'FAIL', lines };
  if (checks < SELF_TEST_MIN) return { verdict: 'INDETERMINATE', lines: [...lines, `[coin-aliases] ${checks} checks ran, ${SELF_TEST_MIN} are due`] };
  return { verdict: 'PASS', lines };
}

function answer(argv) {
  let selfTest = false, root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--check') continue;
    else if (argv[i] === '--self-test') selfTest = true;
    else if (argv[i] === '--root' && argv[i + 1]) root = path.resolve(argv[++i]);
    else return { verdict: 'INDETERMINATE', lines: [`[coin-aliases] not understood: ${argv[i]}`] };
  }
  return selfTest ? runSelfTest() : runCheck(root);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { verdict, lines } = answer(process.argv.slice(2));
  for (const l of lines) console.log(l);
  console.log(`${GATE}_VERDICT=${verdict}`);
  process.exitCode = CODES[verdict]; // never process.exit(): a queued pipe write would lose the token
}
