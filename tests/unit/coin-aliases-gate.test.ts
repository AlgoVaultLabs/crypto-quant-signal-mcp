/**
 * coin-aliases-gate.test.ts: no new typed coin name in `src/` (OPS-COIN-NAMES-W7 CH1).
 *
 * `scripts/check-coin-aliases.mjs` finds typed names in the syntax tree and holds them against `ops/coin-alias-baseline.json`,
 * exactly, both ways. The names typed in this file (AAA, BBB, CCC, QZJ) are made up: no exchange lists one.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error — plain .mjs gate module, no type declarations
import * as gate from '../../scripts/check-coin-aliases.mjs';
import { OLD_KINDS } from '../../src/lib/old-coin-names.js';

interface Find { form: string; file: string; line: number; text: string }
interface Answer { verdict: 'PASS' | 'FAIL' | 'INDETERMINATE'; lines: string[]; finds?: Find[] }
interface Entry { file: string; kind: string; form: string; texts: string[]; reason: string }

// Every test here blocks the worker. One macrotask turn per test lets it read vitest's RPC replies; without one for 60 s the
// run ends "Timeout calling onTaskUpdate" with every test green (measured in worktree-reclaim.test.ts).
afterEach(() => new Promise<void>((done) => { setImmediate(done); }));

const ROOT = process.cwd();
const ADVICE = /exchange's own text.*hourly job names it by price/;
const list = (): { entries: Entry[] } => JSON.parse(fs.readFileSync(path.join(ROOT, 'ops/coin-alias-baseline.json'), 'utf8'));
const failures = (a: Answer): string[] => a.lines.filter((l) => l.startsWith('  FAIL '));
const findsIn = (code: string, rel = 'src/lib/planted.ts', forms?: string[]): Find[] => gate.findsIn(rel, code, forms);
const texts = (code: string, rel?: string): string[] => findsIn(code, rel).map((f) => `${f.form} ${f.text}`);

/** The finds of `src/` as it stands, read once. */
let base: Find[];
let today: Answer;
beforeAll(() => { today = gate.runCheck(ROOT); base = today.finds ?? []; });
const judged = (finds: Find[], entries: Entry[] = list().entries): Answer => gate.judge(finds, { entries });

/** One plain case per form: the code, the line it stands on, the text the gate names. */
const PLANTS: Record<string, [code: string, line: number, text: string]> = {
  property: ["export const NAMES: Record<string, string> = {\n  AAA: 'BBB',\n};\n", 2, 'AAA>BBB'],
  entry: ["export const NAMES = new Map([\n  ['AAA', 'BBB'],\n]);\n", 2, 'AAA>BBB'],
  set: ["const names: Record<string, string> = {};\nnames['AAA'] = 'BBB';\n", 2, 'AAA>BBB'],
  choice: ["export const nameOf = (coin: string): string =>\n  (coin === 'AAA' ? 'BBB' : coin);\n", 2, 'AAA>BBB'],
  if: ["export function nameOf(coin: string): string {\n  if (coin === 'AAA') return 'BBB';\n  return coin;\n}\n", 2, 'AAA>BBB'],
  case: ["export function nameOf(coin: string): string {\n  switch (coin) {\n    case 'AAA': return 'BBB';\n    default: return coin;\n  }\n}\n", 3, 'AAA>BBB'],
  replace: ["export const nameOf = (symbol: string): string =>\n  symbol.replace('AAA', 'BBB');\n", 2, 'AAA>BBB'],
  pattern: ["export const nameOf = (symbol: string): string =>\n  symbol.replace(/^1000/, '');\n", 2, '/^1000/'],
  slice: ["export const nameOf = (symbol: string): string =>\n  (symbol.startsWith('1000') ? symbol.slice(4) : symbol);\n", 2, '1000'],
  glue: ['export const lotOf = (coin: string): string =>\n  `1000${coin}USDT`;\n', 2, '1000…'],
};

describe('src/ as it stands', () => {
  it('passes: every typed name has its entry', () => {
    expect(failures(today)).toEqual([]);
    expect(today.verdict).toBe('PASS');
  });

  it('holds 90 aliases, and every entry says why it stands', () => {
    const { entries } = list();
    const count = (kind: string): number => entries.filter((e) => e.kind === kind).reduce((n, e) => n + e.texts.length, 0);
    expect({ alias: count('alias'), other: count('other'), cut: count('cut') }).toEqual(gate.MOST);
    expect(gate.MOST.alias).toBe(90);
    for (const e of entries) expect(e.reason.length, `${e.file} ${e.form}`).toBeGreaterThan(30);
  });
});

describe('each form, planted alone in a copy of src/', () => {
  let copy = '';
  const at = (rel: string): string => path.join(copy, rel);
  beforeAll(() => {
    copy = fs.mkdtempSync(path.join(os.tmpdir(), 'coin-aliases-'));
    fs.cpSync(path.join(ROOT, 'src'), at('src'), { recursive: true });
    fs.mkdirSync(at('ops'));
    fs.copyFileSync(path.join(ROOT, 'ops/coin-alias-baseline.json'), at('ops/coin-alias-baseline.json'));
  });
  afterAll(() => fs.rmSync(copy, { recursive: true, force: true }));

  const withFile = (rel: string, text: string, then: () => void): void => {
    const before = fs.existsSync(at(rel)) ? fs.readFileSync(at(rel)) : null;
    fs.writeFileSync(at(rel), text);
    try { then(); } finally { if (before === null) fs.rmSync(at(rel)); else fs.writeFileSync(at(rel), before); }
  };

  it('has a case for every form the gate knows', () => {
    expect(Object.keys(PLANTS).sort()).toEqual([...gate.FORMS].sort());
  });

  it.each(Object.keys(PLANTS))('%s: FAIL with file, line, text, and what to do instead', { timeout: 30_000 }, (form) => {
    const [code, line, text] = PLANTS[form];
    withFile('src/lib/planted.ts', code, () => {
      const a: Answer = gate.runCheck(copy);
      expect(a.verdict).toBe('FAIL');
      expect(failures(a)).toEqual([expect.stringContaining(`src/lib/planted.ts:${line} ${form} ${text}`)]);
      expect(a.lines.join('\n')).toMatch(ADVICE);
    });
  });

  it('an adapter copied from okx.ts: every line of its table', { timeout: 30_000 }, () => {
    withFile('src/lib/adapters/planted.ts', fs.readFileSync(at('src/lib/adapters/okx.ts'), 'utf8'), () => {
      const a: Answer = gate.runCheck(copy);
      const okx = base.filter((f) => f.file === 'src/lib/adapters/okx.ts');
      expect(a.verdict).toBe('FAIL');
      expect(okx).toHaveLength(6);
      expect(failures(a)).toEqual(okx.map((f) => expect.stringContaining(`src/lib/adapters/planted.ts:${f.line} property ${f.text}`)));
    });
  });

  it('a typed name taken out of the code, with its entry left behind', { timeout: 30_000 }, () => {
    const rel = 'src/lib/coin-overrides.ts', gone = base.find((f) => f.file === rel)!;
    const [key, value] = gone.text.split('>');
    withFile(rel, fs.readFileSync(at(rel), 'utf8').replace(`'${key}': '${value}',`, ''), () => {
      const a: Answer = gate.runCheck(copy);
      expect(a.verdict).toBe('FAIL');
      expect(failures(a)).toEqual([expect.stringMatching(new RegExp(`${rel} property ${gone.text}: .*no longer in the code`))]);
    });
  });

  it('from the shell: exit 1, and the token is the last line', { timeout: 60_000 }, () => {
    withFile('src/lib/planted.ts', PLANTS.property[0], () => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/check-coin-aliases.mjs'), '--check', '--root', copy], { encoding: 'utf8' });
      expect(r.status).toBe(1);
      expect(r.stdout.trimEnd().split('\n').at(-1)).toBe('COIN_ALIAS_VERDICT=FAIL');
      expect(r.stdout).toContain('src/lib/planted.ts:2 property AAA>BBB');
    });
  });
});

describe('other ways to type a name', () => {
  it.each<[string, string[], string?]>([
    // a pair
    ["const n = { 'AAA': 'BBB', '1000QZJ': 'QZJ', kQZJ: 'QZJ', u1000QZJ: 'QZJ' };", ['property AAA>BBB', 'property 1000QZJ>QZJ', 'property kQZJ>QZJ', 'property u1000QZJ>QZJ']],
    ["const n = { AAA: 'bbb' };", ['property AAA>bbb']],
    ["const n = { GATE: { AAA: 'BBB' } };", ['property AAA>BBB']],
    ["const n = { 7: 'BBB' };", ['property 7>BBB']],
    ["const n = { AAA: ['BBB', 'CCC'] };", ['property AAA>BBB', 'property AAA>CCC']],
    ["const n = { AAA: 'BBB-USDT-SWAP', CCC: 'cmt_bbbusdt' };", ['property AAA>BBB', 'property CCC>bbb']],
    ["const S = 'USDT'; const n = { AAA: `BBB-${S}`, CCC: 'BBB' + S };", ['property AAA>BBB', 'property CCC>BBB']],
    ["const A = 'AAA', B = 'BBB'; const n = { [A]: B };", ['property AAA>BBB']],
    ["enum N { AAA = 'BBB' }", ['property AAA>BBB']],
    ["class N { static AAA = 'BBB'; }", ['property AAA>BBB']],
    ['{ "names": { "AAA": "BBB" }, "pairs": [["CCC", "BBB"]] }', ['property AAA>BBB', 'entry CCC>BBB'], 'src/lib/planted.json'],
    ["const n = [['AAA', 'BBB'] as const, ['CCC', 'BBB'] as const];", ['entry AAA>BBB', 'entry CCC>BBB']],
    ["const row = ['AAA', 'BBB']; const n = new Map([row]);", ['entry AAA>BBB']],
    ["n.AAA = 'BBB';", ['set AAA>BBB']],
    ["n.set('AAA', 'BBB');", ['set AAA>BBB']],
    ["n['AAA'] = old ? 'BBB' : 'CCC';", ['set AAA>BBB', 'set AAA>CCC']],
    ["const n = c !== 'AAA' ? c : 'BBB';", ['choice AAA>BBB']],
    ["const n = 'AAA' == c || c === 'CCC' ? 'BBB' : c;", ['choice AAA>BBB', 'choice CCC>BBB']],
    ["const n = c === 'AAA' ? (old ? 'CCC' : 'BBB') : c;", ['choice AAA>CCC', 'choice AAA>BBB']],
    ["if (c === 'AAA') { n = 'BBB'; }", ['if AAA>BBB']],
    ["if (c === 'AAA') { if (old) return 'BBB'; }", ['if AAA>BBB']],
    ["if (c !== 'AAA') n = c; else n = 'BBB';", ['if AAA>BBB']],
    ["function f(c) { if (c !== 'AAA') return c; return 'BBB'; }", ['if AAA>BBB']],
    ["function f(c) { if (c !== 'AAA') { return c; } return 'BBB'; }", ['if AAA>BBB']],
    ["function f(c) { if (c !== 'AAA') throw new Error(c); return 'BBB'; }", ['if AAA>BBB']],
    ["for (const c of all) { if (c !== 'AAA') continue; n = 'BBB'; }", ['if AAA>BBB']],
    ["switch (c) { case 'AAA': case 'CCC': { n = 'BBB'; break; } }", ['case AAA>BBB', 'case CCC>BBB']],
    ["s.replace(/^AAA$/, 'BBB');", ['replace AAA>BBB']],
    ["s.replaceAll('AAA', 'BBB');", ['replace AAA>BBB']],
    ["const n = { AAA: ('BBB' satisfies string)!, CCC: <string>'BBB' };", ['property AAA>BBB', 'property CCC>BBB']],
    ["const n = { AAA: 'BBB' };", ['property AAA>BBB'], 'src/lib/planted.mts'],
    // a cut
    ["s.replace('1000', '');", ['pattern 1000']],
    ["s.replace(/^(?:1000|1M)/, '');", ['pattern /^(?:1000|1M)/']],
    ["s.replace(/^\\d+/, '');", ['pattern /^\\d+/']],
    ["s.replace(/^10+/, '');", ['pattern /^10+/']],
    ["s.replace(/\\d/g, ''); s.replace(/[^A-Z]/g, '');", ['pattern /\\d/g', 'pattern /[^A-Z]/g']],
    ["s.replace(/^[kK]/, '');", ['pattern /^[kK]/']],
    ["s.replace(/^u1000/, '');", ['pattern /^u1000/']],
    ["s.replace(/stock$/i, '');", ['pattern /stock$/i']],
    ["s.match(/^(\\d+)([A-Z]+)$/);", ['pattern /^(\\d+)([A-Z]+)$/']],
    ["/^(\\d+)([A-Z]+)USDT$/g.exec(s);", ['pattern /^(\\d+)([A-Z]+)USDT$/g']],
    ["/^(\\d+)([A-Z]{2,5})$/.exec(s);", ['pattern /^(\\d+)([A-Z]{2,5})$/']],
    ["const LOT = /^1M/; LOT.exec(s);", ['pattern /^1M/']],
    ["/^([a-z0-9]+)STOCK$/i.exec(s); s.replace(/^1000([a-z0-9]+)STOCK$/iu, '$1');", ['pattern /^([a-z0-9]+)STOCK$/i', 'pattern /^1000([a-z0-9]+)STOCK$/iu']],
    ["new RegExp('^1000([\\\\p{Lu}\\\\d]+)STOCK$', 'v').exec(s);", ['pattern /^1000([\\p{Lu}\\d]+)STOCK$/v']],
    // beside a digit that must not be there, or needn't be, an affix is no number's unit
    ...['/^1000(?!\\d)/', '/(?<!\\d)STOCK$/', '/^1000(?!\\p{N})/u', '/(?<!\\p{N})STOCK$/u', '/^1000(?!-|\\d)/', '/^1000(?!\\d)(AAA|BBB)$/',
      '/(?<!\\d)1000(AAA)/', '/[^A-Z]*STOCK$/', '/[^a-z]*stock$/i', '/^1000\\P{L}*/u', '/^1000[^a-z]*/i', '/^1000\\P{Lu}/u', '/[^A-Z]STOCK$/',
      '/^\\p{N}*1000/u', '/^\\d*1000/', '/\\d*STOCK$/', '/^1000[-_\\d]*/g', '/^1000(AAA|BBB)$/', '/^(\\d+)([A-Z]+)STOCK$/', '/^1000\\d*|\\dSTOCK$/',
      '/\\d*STOCK$/y', '/^1000\\p{Script=Latin}/u'].map((p): [string, string[]] => [`s.replace(${p}, '');`, [`pattern ${p}`]]),
    ["s.replace(/^1000(?=\\p{Lu})/u, ''); s.replace(/^\\u{31}000/u, '');", ['pattern /^1000(?=\\p{Lu})/u', 'pattern /^\\u{31}000/u']],
    ["new RegExp('^k').exec(s); RegExp('stock$', 'i').exec(s);", ['pattern /^k/', 'pattern /stock$/i']],
    ['export const LOT = /^1000/;', ['pattern /^1000/']],
    ["const n = s.endsWith('STOCK') ? s.slice(0, -5) : s;", ['slice STOCK']],
    ['const n = /^k[A-Z]/.test(s) ? s.slice(1) : s;', ['slice /^k[A-Z]/']],
    ["const LOT = '1000'; const n = s.startsWith(LOT) ? s.substring(LOT.length) : s;", ['slice 1000']],
    ["function f(s) { const cut = () => s.slice(1); return s.startsWith('k') ? cut() : s; }", ['slice k']],
    ["const n = 'k' + c;", ['glue k…']],
    ['const n = `${c}STOCK`;', ['glue …STOCK']],
    ['const n = `u1000${c}USDT`;', ['glue u1000…']],
    ["const LOT = '1000'; const n = `${LOT}${c}`;", ['glue 1000…']],
    ["const n = '1000' + c + 'USDT'; const m = '1000' + `${c}USDT`;", ['glue 1000…', 'glue 1000…']],
  ])('%s', (code, expected, rel) => {
    expect(texts(code, rel)).toEqual(expected);
  });
});

describe('what it leaves alone', () => {
  it.each(['USDT', 'USDTM', 'USDC', 'USD', 'PERP', 'SWAP', 'M'])('the ending %s, taken off or glued on', (mark) => {
    for (const code of [`s.replace(/${mark}$/, '');`, `s.replace(/[-_]${mark}$/i, '');`, `s.replace('-${mark}', '');`, `const n = s.endsWith('${mark}') ? s.slice(0, -1) : s;`,
      `const n = \`\${c}${mark}\`;`, `const n = c + '_${mark}';`, `const n = { AAA: 'AAA_${mark}' };`]) expect(texts(code), code).toEqual([]);
  });

  it('several marks at once, and the beginning cmt_', () => {
    for (const code of ["s.replace(/-USDT-SWAP$/, '');", "s.replace(/(?:USDTM?|USDC)$/, '');", "s.replace(/^cmt_/, '');", 'const n = `cmt_${c}usdt`;', "const n = { AAA: 'AAAUSDT' };",
      "const n = s.startsWith('cmt_') ? s.slice(4) : s;"]) expect(texts(code), code).toEqual([]);
  });

  it('a side with one of our own words: an exchange, a side, a class, a verdict', () => {
    expect(gate.OWN.size).toBeGreaterThan(30);
    for (const word of gate.OWN) {
      for (const code of [`const n = { AAA: '${word}', ${word}: 'BBB' };`, `if (c === 'AAA') return '${word.toLowerCase()}';`, `const n = s === '${word}' ? 'BBB' : s;`]) expect(texts(code), code).toEqual([]);
    }
  });

  it('and none of our own words is a coin: no exchange listed one on the recorded day, no old call was about one', () => {
    const day = JSON.parse(gunzipSync(fs.readFileSync(path.join(ROOT, 'tests/fixtures/coin-names/contracts.json.gz'))).toString('utf8')) as { base: string; key: string }[];
    const coins = new Set([...day.flatMap(({ base, key }) => [base, key]), ...[...OLD_KINDS.keys()].map((id) => id.split(' ')[1])].map((text) => text.toUpperCase()));
    expect([...gate.OWN].filter((word) => coins.has(word))).toEqual([]);
    expect(['ALL', 'WIN', 'INDEX'].filter((word) => coins.has(word))).toEqual(['ALL', 'WIN', 'INDEX']); // so none of these can be one
  });

  it('dates', () => {
    for (const code of ['const n = `${day}T00:00:00Z`;', "const n = iso.replace(/T.*$/, '');", "const n = iso.replace(/\\.\\d+Z$/, 'Z');", "const n = iso.endsWith('Z') ? iso.slice(0, -1) : iso;",
      'const n = `${day}T00`;']) expect(texts(code), code).toEqual([]);
  });

  it('numbers and their units', () => {
    for (const code of ["tx.replace(/^0x/i, '');", 'const n = `${v / 1000}k ${v}1000`;', '/^(\\d+)([mhdw])$/.exec(tf);', '/^(\\d+)([MHDW])$/.exec(tf);', '/^(\\d+)([mhdwM])$/i.exec(tf);', '/(\\d+)/.exec(line);', 's.match(/^[+-]?(\\d+\\.?\\d*)([eE][+-]?\\d+)?$/);',
      'const n = `${(v / 1000).toFixed(1)}K`;', 'const n = `${score}/1000`;', 'const n = `0x${hex}`;', "const n = { 1: '2' };",
      '/(?<=\\d)K$/.exec(v);', '/^(\\d+)(?!\\d)K$/.exec(v);', '/(\\d+)K(?![A-Z])/.exec(v);', '/^[\\d.]+K$/.exec(v);', '/^\\d*(?:\\dK)?/.exec(v);', '/^1000\\d*$/.exec(v);', '/^\\d*1000$/.exec(v);']) expect(texts(code), code).toEqual([]);
  });

  it('an escape in a pattern: one sign, with all that belongs to it', () => {
    for (const pattern of ['/[\\u{1F300}-\\u{1FAFF}]/gu', '/[\u{1F600}-\u{1F60E}]/gu', '/\\u{1F300}/gu', '/\\p{L}\\P{L}/u', '/^\\uFEFF/', '/^\\uFEFF/u', '/\\u00A0/g', '/\\xAB/g', '/\\xAB/gu', '/\\cJ/g', '/\\cJ/gu',
      "/(?<AAA>['\"])x\\k<AAA>/", "/(?<AAA>['\"])x\\k<AAA>/u", '/[[a-z]x/', '/[[a-z]x/u', '/[\\[a-z]x/v', "new RegExp('\\\\p{[^}]+}', 'g')", '/[(?!-#)]/', '/AAA\\(?:\\)/']) expect(texts(`s.replace(${pattern}, '');`), pattern).toEqual([]);
  });

  it('a variable: it may hold another text by then', () => {
    expect(texts("const from = 'AAA'; const n = c === from ? 'BBB' : c;")).toEqual(['choice AAA>BBB']);
    expect(texts("let from = 'AAA'; from = next(); const n = c === from ? 'BBB' : c;")).toEqual([]);
  });

  it('a constant without a value: another file gives it one', () => {
    for (const code of ["declare const BUILD_ID: string; export const all = [BUILD_ID, 'x'];", "declare const BUILD_ID: string; const n = { AAA: BUILD_ID, [BUILD_ID]: 'BBB' };"]) expect(texts(code), code).toEqual([]);
  });

  it('words, lines of text, the same text in small letters, a question without a cut, a comment', () => {
    for (const code of ["if (c !== 'AAA') note(c); n = 'BBB';", '/^(?<base>[A-Z]+)-(?<quote>[A-Z]+)$/i.exec(s);', 'const n = `top ABC${v} or ${w}ABC in all`;', "const n = { AAA: 'aaa' };", "const n = { AAA: 'No such coin.' };", "if (c === 'AAA') return 'no such coin';", "/^LIMIT 1000\\b/.exec(line);", 's.match(/KEEP=(\\w+)/);',
      "const big = s.startsWith('1000');", 'const big = /^1000/.test(s);', "const both = c === 'AAA' || c === 'BBB';", "// const n = { AAA: 'BBB' };", "const n = ['AAA', 'BBB'];"]) expect(texts(code), code).toEqual([]);
  });

  it('the naming step and the closed data of old texts', () => {
    expect(gate.FREE).toEqual(['src/lib/coin-names.ts', 'src/lib/old-coin-names.ts']);
    for (const rel of gate.FREE) for (const form of Object.keys(PLANTS)) expect(texts(PLANTS[form][0], rel), `${rel} ${form}`).toEqual([]);
  });
});

describe('the list', () => {
  const plant = (): Find[] => findsIn(PLANTS.property[0]);
  const entry = (more: Partial<Entry> = {}): Entry => ({ file: 'src/lib/planted.ts', kind: 'alias', form: 'property', texts: ['AAA>BBB'], reason: 'A test types it, and no exchange lists it.', ...more });

  it('a 91st alias fails with its entry too, and under another kind', () => {
    for (const kind of ['alias', 'other']) {
      const a = judged([...base, ...plant()], [...list().entries, entry({ kind })]);
      expect(a.verdict, kind).toBe('FAIL');
      expect(failures(a), kind).toEqual([expect.stringMatching(kind === 'alias' ? /91 .*90/ : /10 .*9/)]);
      expect(a.lines.join('\n')).toMatch(ADVICE);
    }
  });

  it('fewer than the number in the gate: the number has to come down with them', () => {
    const { entries } = list(), first = entries.find((e) => e.kind === 'alias')!, gone = first.texts[0];
    const left = base.filter((f) => !(f.file === first.file && f.form === first.form && f.text === gone));
    const a = judged(left, entries.map((e) => (e === first ? { ...e, texts: e.texts.slice(1) } : e)));
    expect(left).toHaveLength(base.length - 1);
    expect(failures(a)).toEqual([expect.stringMatching(/89 .*90.*lower/)]);
  });

  it('the same name typed twice needs two texts', () => {
    const twice = [...plant(), ...plant()];
    expect(failures(gate.judge(twice, { entries: [entry()] }, { alias: 1, other: 0, cut: 0 }))).toHaveLength(1);
    expect(gate.judge(twice, { entries: [entry({ texts: ['AAA>BBB', 'AAA>BBB'] })] }, { alias: 2, other: 0, cut: 0 }).verdict).toBe('PASS');
  });

  it('an entry without a reason, or of a kind that is none of its form, fails', () => {
    const most = { alias: 1, other: 0, cut: 0 };
    expect(gate.judge(plant(), { entries: [entry()] }, most).verdict).toBe('PASS');
    expect(failures(gate.judge(plant(), { entries: [entry({ reason: ' ' })] }, most))).toEqual([expect.stringContaining('reason')]);
    expect(failures(gate.judge(plant(), { entries: [entry({ kind: 'cut' })] }, { alias: 0, other: 0, cut: 1 }))).toEqual([expect.stringContaining('kind')]);
    expect(failures(gate.judge(findsIn(PLANTS.glue[0]), { entries: [entry({ form: 'glue', texts: ['1000…'] })] }, most))).toEqual([expect.stringContaining('kind')]);
  });
});

describe('what it cannot read is no PASS', () => {
  const inTree = (files: Record<string, string>, then: (root: string) => void): void => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'coin-aliases-'));
    try {
      for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); }
      then(root);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  };
  const EMPTY = { 'ops/coin-alias-baseline.json': '{"entries":[]}' }, CODE = { 'src/a.ts': 'export const a = 1;\n' };

  it.each<[string, Record<string, string>, RegExp]>([
    ['an empty root', {}, /src/],
    ['a src/ without code', { ...EMPTY, 'src/readme.txt': 'nothing' }, /no code/],
    ['a .ts file that does not parse', { ...EMPTY, ...CODE, 'src/b.ts': "const n = { AAA: 'BBB'" }, /not read: src\/b\.ts: does not parse/],
    ['a .json file that does not parse', { ...EMPTY, ...CODE, 'src/b.json': '{ "AAA": ' }, /not read: src\/b\.json: does not parse/],
    ['a pattern that is none', { ...EMPTY, ...CODE, 'src/b.ts': "new RegExp('(').exec(s);\n" }, /not read: src\/b\.ts: Invalid regular expression/],
    ['a class inside a class', { ...EMPTY, ...CODE, 'src/b.ts': "new RegExp('^\\\\w\\\\d[[A-Z]--[Q]]', 'iv').exec(s);\n" }, /not read: src\/b\.ts: a class inside a class is not read: \/\^\\w\\d\[\[A-Z\]--\[Q\]\]\/iv/],
    ['no list', CODE, /coin-alias-baseline\.json/],
    ['a list that is no JSON', { ...CODE, 'ops/coin-alias-baseline.json': '{' }, /coin-alias-baseline\.json/],
    ['a list without entries', { ...CODE, 'ops/coin-alias-baseline.json': '{}' }, /entries/],
  ])('%s', (_name, files, says) => {
    inTree(files, (root) => {
      const a: Answer = gate.runCheck(root);
      expect(a.verdict).toBe('INDETERMINATE');
      expect(a.lines.join('\n')).toMatch(says);
    });
  });

  it.each(['ts', 'tsx', 'mts', 'cts', 'json'])('no .%s file is left out, in a folder inside either', (ending) => {
    const rel = `src/lib/inside/planted.${ending}`;
    inTree({ ...EMPTY, ...CODE, [rel]: ending === 'json' ? '{\n  "AAA": "BBB"\n}\n' : PLANTS.property[0] }, (root) => {
      expect(failures(gate.runCheck(root))).toContainEqual(expect.stringContaining(`${rel}:2 property AAA>BBB`));
    });
  });

  it('typescript, which no file is to blame for', { timeout: 60_000 }, () => {
    inTree({ ...EMPTY, ...CODE, 'scripts/gate.mjs': fs.readFileSync(path.join(ROOT, 'scripts/check-coin-aliases.mjs'), 'utf8') }, (root) => {
      const r = spawnSync(process.execPath, [path.join(fs.realpathSync(root), 'scripts/gate.mjs'), '--check'], { encoding: 'utf8', env: { ...process.env, NODE_PATH: '' } });
      expect(r.status).toBe(3);
      expect(r.stdout).toContain("not read: Cannot find module 'typescript'");
    });
  });

  it('from the shell: exit 3 for a root that is not there, and for an argument it does not know', { timeout: 60_000 }, () => {
    for (const args of [['--check', '--root', path.join(os.tmpdir(), 'coin-aliases-not-there')], ['--root'], ['--chek']]) {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/check-coin-aliases.mjs'), ...args], { encoding: 'utf8' });
      expect(r.status, args.join(' ')).toBe(3);
      expect(r.stdout.trimEnd().split('\n').at(-1), args.join(' ')).toBe('COIN_ALIAS_VERDICT=INDETERMINATE');
    }
  });
});

describe('the self-test', () => {
  it('passes, and is no smaller than its floor', () => {
    const a: Answer = gate.runSelfTest();
    expect(a.lines.filter((l) => /^ {2}FAIL/.test(l))).toEqual([]);
    expect(a.verdict).toBe('PASS');
  });

  it.each(Object.keys(PLANTS))('fails when the gate no longer looks for: %s', (form) => {
    expect(gate.runSelfTest({ forms: gate.FORMS.filter((f: string) => f !== form) }).verdict).toBe('FAIL');
  });

  it('says INDETERMINATE when a case is missing', () => {
    expect(gate.runSelfTest({ cases: gate.SELF_TEST_CASES.slice(1) }).verdict).toBe('INDETERMINATE');
  });

  it('from the shell: exit 0, and the token is the last line', { timeout: 60_000 }, () => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/check-coin-aliases.mjs'), '--self-test'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout.trimEnd().split('\n').at(-1)).toBe('COIN_ALIAS_VERDICT=PASS');
  });
});

describe('where it runs, and what the runbook says', () => {
  it('in the deploy, right after the caller-tag gate: self-test and check, each by its token', () => {
    const yml = fs.readFileSync(path.join(ROOT, '.github/workflows/deploy.yml'), 'utf8');
    const steps = yml.split(/\n(?= {6}- )/), i = steps.findIndex((s) => s.includes('name: Caller-tag integrity gate'));
    expect(i).toBeGreaterThan(0);
    for (const run of ['node scripts/check-coin-aliases.mjs --self-test', 'node scripts/check-coin-aliases.mjs --check']) expect(steps[i + 1]).toContain(run);
    expect(steps[i + 1].match(/= "COIN_ALIAS_VERDICT=PASS" \|\| \{ echo "::error::.*exit 1; \}/g)).toHaveLength(2);
  });

  it('as npm scripts', () => {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(scripts['coinaliases:check']).toBe('node scripts/check-coin-aliases.mjs --check');
    expect(scripts['coinaliases:selftest']).toBe('node scripts/check-coin-aliases.mjs --self-test');
  });

  it('the runbook names the two old tables only in its history, and where it says to type no name', () => {
    const HISTORY = [/^Appendix — Wave 2 CEX adapter lessons/, /^Archetype [DEF]:/, /^SPX6900 memecoin trap — 4th-sighting/];
    const runbook = fs.readFileSync(path.join(ROOT, 'docs/RUNBOOK-VENUE-SHADOW-ONBOARDING.md'), 'utf8');
    let heading = '', code = false;
    const told: string[] = [];
    for (const block of runbook.split(/\n\s*\n/)) {
      const named = /TRADFI_ALIASES|SYMBOL_OVERRIDES/.test(block);
      for (const line of block.split('\n')) { if (line.startsWith('```')) code = !code; else if (!code) heading = /^#+ (.+)/.exec(line)?.[1] ?? heading; }
      if (named && !HISTORY.some((h) => h.test(heading))) told.push(block);
    }
    expect(told.length).toBeGreaterThan(0);
    for (const block of told) expect(block).toMatch(/check-coin-aliases\.mjs/);
    expect(runbook).toContain('ADMISSION_SOURCES');
    expect(runbook).toContain('coin-name-facts.ts');
  });
});
