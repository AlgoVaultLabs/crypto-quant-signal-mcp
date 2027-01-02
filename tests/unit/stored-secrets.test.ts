/**
 * OPS-AUDIT-REMEDIATION-HIGH-W4 — every stored secret that a file under .github/ uses is listed in
 * ops/ci/stored-secrets.json, with what it can reach and why the run's own token will not do.
 *
 * A stored secret is standing access: whoever can run code beside it has it, for as long as it is valid.
 * So a new one is a decision to review, and one that nothing uses any more is one to delete.
 *
 * This file is the gate. judge() reaches STORED_SECRETS_VERDICT=PASS|FAIL|INDETERMINATE:
 *   FAIL           a name is used and not listed, or listed and not used; a row says too little; or a
 *                  use hides which secret it takes
 *   INDETERMINATE  there is no workflow to read, or one that is not YAML
 * Names are read from the expressions GitHub expands. A YAML comment and prose are none; a shell comment
 * inside a `run:` block is one, because GitHub expands it there too.
 */
import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';

const REPO = path.resolve(__dirname, '../..');
interface Row { name: string; reach: string; why: string }
type Files = Record<string, string>;

/** Every YAML file under .github/. */
const FILES: Files = Object.fromEntries(
  (readdirSync(path.join(REPO, '.github'), { recursive: true }) as string[])
    .filter((f) => /\.ya?ml$/.test(f)).sort()
    .map((f) => [`.github/${f}`, readFileSync(path.join(REPO, '.github', f), 'utf8')]),
);
const LISTED = (JSON.parse(readFileSync(path.join(REPO, 'ops/ci/stored-secrets.json'), 'utf8')) as { entries: Row[] }).entries;

/** The names a file uses, and the uses that do not say which secret they take. */
function secretsIn(text: string): { names: string[]; hidden: string[] } {
  const names: string[] = [];
  const hidden: string[] = [];
  const expression = (code: string) => {
    for (const m of code.matchAll(/(?<![\w.-])secrets(?:\.([\w-]+))?/gi)) (m[1] ? names : hidden).push(m[1]?.toUpperCase() ?? code.trim());
  };
  const walk = (value: unknown, key = ''): void => {
    if (typeof value === 'string') {
      if (key === 'secrets' && value.trim() === 'inherit') hidden.push('secrets: inherit');
      else if (key === 'if' && !value.includes('${{')) expression(value);
      else for (const [, code] of value.matchAll(/\$\{\{([\s\S]*?)\}\}/g)) expression(code);
    } else if (value && typeof value === 'object') Object.entries(value).forEach(([k, v]) => walk(v, k));
  };
  walk(yaml.load(text));
  // The run's own token is made for the run and ends with it: nothing is stored.
  return { names: names.filter((n) => n !== 'GITHUB_TOKEN'), hidden };
}

function judge(files: Files, listed: Row[]): { verdict: 'PASS' | 'FAIL' | 'INDETERMINATE'; problems: string[] } {
  const used = new Map<string, string>();
  const problems: string[] = [];
  if (!Object.keys(files).length) return { verdict: 'INDETERMINATE', problems: ['there is no workflow to read'] };
  for (const [file, text] of Object.entries(files)) {
    let found;
    try {
      found = secretsIn(text);
    } catch {
      return { verdict: 'INDETERMINATE', problems: [`${file} is not YAML`] };
    }
    found.names.forEach((name) => used.set(name, file));
    found.hidden.forEach((use) => problems.push(`${file}: "${use}" does not name the secret. Write secrets.NAME`));
  }
  const names = listed.map((r) => r.name);
  for (const [name, file] of used) if (!names.includes(name)) problems.push(`${file} uses ${name}, which is not in ops/ci/stored-secrets.json`);
  for (const [i, row] of listed.entries()) {
    if (!used.has(row.name)) problems.push(`${row.name} is listed and nothing uses it. Take the row out, and delete the secret`);
    if (names.indexOf(row.name) !== i) problems.push(`${row.name} is listed twice`);
    if (!row.reach?.trim() || !row.why?.trim()) problems.push(`${row.name} needs both a reach and a why`);
  }
  return { verdict: problems.length ? 'FAIL' : 'PASS', problems };
}

describe('ops/ci/stored-secrets.json', () => {
  it('lists exactly the stored secrets that .github/ uses', () => {
    const { verdict, problems } = judge(FILES, LISTED);
    console.log(`${Object.keys(FILES).length} files, ${LISTED.length} stored secrets\nSTORED_SECRETS_VERDICT=${verdict}`);
    expect(problems).toEqual([]);
    expect(verdict).toBe('PASS');
  });
});

describe('the gate can fail', () => {
  const ROW: Row = { name: 'KEY', reach: 'one host', why: 'it has no other way in' };
  const step = (line: string) => ({ 'w.yml': `jobs:\n  a:\n    steps:\n      - ${line}\n` });
  const USES_KEY = step('env: { K: "${{ secrets.KEY }}" }');

  it('on a name added to a real workflow, and on a row nothing uses', () => {
    expect(judge(USES_KEY, [ROW])).toEqual({ verdict: 'PASS', problems: [] });
    const [file] = Object.keys(FILES).filter((f) => f.endsWith('regenerate-landing.yml'));
    const added = { ...FILES, [file]: `${FILES[file]}\n      - run: echo\n        env: { T: "\${{ secrets.NEW_TOKEN }}" }\n` };
    expect(judge(added, LISTED)).toEqual({ verdict: 'FAIL', problems: [expect.stringContaining(`${file} uses NEW_TOKEN`)] });
    expect(judge(FILES, [...LISTED, ROW])).toEqual({ verdict: 'FAIL', problems: [expect.stringContaining('KEY is listed and nothing uses it')] });
  });

  it.each<[string, string]>([
    ['an index', 'env: { K: "${{ secrets[matrix.name] }}" }'],
    ['an index by name', 'env: { K: "${{ secrets[\'KEY\'] }}" }'],
    ['all of them as JSON', 'run: "echo ${{ toJSON(secrets) }}"'],
    ['all of them, passed on', 'secrets: inherit'],
  ])('on a use that hides the name: %s', (_what, line) => {
    expect(judge({ ...USES_KEY, 'x.yml': step(line)['w.yml'] }, [ROW])).toEqual({ verdict: 'FAIL', problems: [expect.stringContaining('does not name the secret')] });
  });

  it('on a row that says too little, and on a row that is there twice', () => {
    for (const bad of [{ ...ROW, reach: ' ' }, { ...ROW, why: undefined as unknown as string }]) expect(judge(USES_KEY, [bad]).problems).toEqual(['KEY needs both a reach and a why']);
    expect(judge(USES_KEY, [ROW, ROW]).problems).toEqual(['KEY is listed twice']);
  });

  it('reads what GitHub reads', () => {
    const names = (line: string) => secretsIn(step(line)['w.yml']).names;
    expect(names('env: { K: "${{ Secrets.key }}" }'), 'case does not matter to GitHub').toEqual(['KEY']);
    expect(names('run: "# ${{ secrets.KEY }}"'), 'a shell comment is expanded').toEqual(['KEY']);
    expect(names('if: secrets.KEY != \'\''), 'a condition needs no braces').toEqual(['KEY']);
    expect(names('env: { K: "${{ secrets.GITHUB_TOKEN }}", L: "${{ github.token }}" }'), 'the run\'s own token is not stored').toEqual([]);
    expect(names('run: echo # ${{ secrets.KEY }}'), 'a YAML comment is not').toEqual([]);
    expect(names('description: the key (secrets.KEY)'), 'prose is not').toEqual([]);
    expect(names('env: { K: "${{ env.secrets }} ${{ steps.secrets.outputs.x }}" }'), 'another thing with that name is not').toEqual([]);
  });

  it('says so when it could not look', () => {
    expect(judge({}, [])).toMatchObject({ verdict: 'INDETERMINATE' });
    expect(judge({ 'w.yml': 'a: [' }, [])).toEqual({ verdict: 'INDETERMINATE', problems: ['w.yml is not YAML'] });
  });
});
