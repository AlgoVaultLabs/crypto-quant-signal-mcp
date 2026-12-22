/**
 * client-claim-freshness.py — the canary's token grammar and exit-code contract, pinned
 * CROSS-LANGUAGE (OPS-CLIENT-CLAIM-FRESHNESS-W1 CH2; rebuilt for v2 by OPS-CLIENT-CLAIM-EVIDENCE-W1 CH2).
 *
 * `ops/monitoring/client-claim-freshness.py` is a Python canary whose callers are shell: the
 * cron line, and every gate block that greps its verdict. Nothing in the TypeScript tree can
 * import it, so the only honest way to pin its contract is to RUN it and read what it emits.
 *
 * Why this file exists at all, given the canary has its own `--self-test`: a hermetic self-test
 * is structurally blind to exactly what its own seam replaces. It asserts `_token_exit_map()` as
 * DATA; it never proves `main()` actually returns those codes, nor that the token reaches stdout
 * exactly once, line-anchored, on every path. Those are the two facts every caller depends on.
 *
 * v2 reads a GENERATED JSON corpus (src/lib/integrations-data/claim-evidence.json) instead of
 * regex-parsing the TypeScript rows, so the fixtures here are JSON documents whose anchors the
 * stubbed pages either evidence or do not — and the identifiers the canary and the TS contract
 * both cite (corpus name, path) are locked against each other below.
 *
 * It also discharges a gap stated by `scripts/check-alert-recommended-wave.mjs`: that gate scans
 * a HAND-MAINTAINED list containing no Python canaries and asks each one to assert the property
 * itself (`OPS-ALERT-WAVE-GATE-PY-COVERAGE-W{NEXT}` would close it centrally).
 *
 * OPS-CLIENT-CLAIM-CHECKER-TRUTH-W1 adds three facts measured on 2026-12-22 and one owed read:
 *   · a code path broken up by `<wbr>` is one word to a reader, so it must be one word to the checker;
 *   · a product can be renamed while every path and flag on its page stays true, so a row's name is
 *     judged against the page's title and main heading and nothing else on the page;
 *   · `owed-read-client-claim-first-night.py` judges the first nightly run after the install. Its tests
 *     live here because its input is this canary's log: the last one feeds it a log the canary wrote.
 *
 * OPS-CLIENT-ROUTE-AUTO-SWITCH-W1: the canary counts failed nights per row. Its state file is what
 * `client-route-switch.py` decides from, and that script owns CLIENT_CLAIM_DRIFT. The canary sends the
 * same page in one case only: a row stands at three failed nights and that script has gone silent.
 *
 * SPAWN BUDGET DECLARED — every block here shells out to `python3`, and
 * `scripts/check-test-budget.mjs` blocks a spawning block that declares none. The budget sits in
 * the OPTIONS ARG, never as a trailing number: the gate reads `timeout:` from the text BEFORE
 * the callback, so `it(name, fn, 20_000)` declares nothing.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CLAIM_EVIDENCE_CORPUS, CLAIM_EVIDENCE_JSON } from '../../src/lib/integrations-data/claim-evidence.js';

const REPO = path.resolve(__dirname, '../..');
const PY = path.join(REPO, 'ops/monitoring/client-claim-freshness.py');
const SRC = readFileSync(PY, 'utf8');

const TOKEN = 'CLIENT_CLAIM_FRESHNESS_VERDICT';

const TMP = mkdtempSync(path.join(tmpdir(), 'ccf-test-'));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

/** Every line that IS a terminal verdict token — anchored at column 0, nothing before it. */
function tokenLines(stdout: string): string[] {
  return stdout.split('\n').filter((l) => l.startsWith(`${TOKEN}=`));
}

/**
 * Drive the SHIPPED `main()` with its effects stubbed. The self-test never calls main(), so the
 * token print and the exit-code mapping are only ever exercised here. `statePath` is a file the
 * run may READ (confirmations); writes are stubbed so no run can leak state into the next — unless
 * the caller passes its own `statePath`, which asks for the real write_state across several runs.
 */
function runMain(fetchPy: string, opts: { state?: object; statePath?: string; extra?: string; log?: string; day?: string; env?: Record<string, string> } = {}) {
  const statePath = opts.statePath ?? path.join(TMP, `state-${Math.random().toString(36).slice(2)}.json`);
  if (opts.state) writeFileSync(statePath, JSON.stringify(opts.state));
  const code = [
    'import importlib.util, sys, json',
    `spec = importlib.util.spec_from_file_location("c", ${JSON.stringify(PY)})`,
    'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
    fetchPy,
    'm.scope_packages = lambda scope: ({}, True)',
    opts.statePath ? '' : 'm.write_state = lambda *a: None',
    opts.extra ?? '',
    'sys.exit(m.main())',
  ].join('\n');
  return spawnSync('python3', ['-c', code], {
    encoding: 'utf8',
    env: {
      ...process.env,
      CLIENT_CLAIM_TODAY: opts.day ?? '2026-09-29',
      CLIENT_CLAIM_STATE: statePath,
      CLIENT_CLAIM_LOG: opts.log ?? path.join(TMP, 'run.log'),
      CLIENT_ROUTE_SWITCH_STATE: path.join(TMP, 'no-switch-state.json'),
      TG_WRAPPER: path.join(TMP, 'no-wrapper.sh'),
      ...opts.env,
    },
  });
}

/** A synthetic generated corpus: `n` rows stamped `stamp`, each with one anchor on its own page. */
function fakeCorpus(n: number, stamp: string, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    _generated_by: 'test',
    schema_version: 1,
    corpus: 'mcp-clients',
    rows: Array.from({ length: n }, (_, i) => ({
      slug: `row${i}`,
      kind: 'native',
      verifiedAt: stamp,
      source: `https://example.test/row${i}`,
      evidence: [{ claim: 'fixture add --flag', source: `https://example.test/page/row${i}`, expect: ['fixture add'] }],
    })),
    ...overrides,
  });
}

/**
 * Stub `fetch` (v2 returns a 4-tuple: http, body, note, final_url). The raw-SoT URL yields
 * `corpus`; `pages` maps a URL fragment to [status, body, final URL?]; everything else evidences the anchor.
 */
function fetcher(corpus: string, pages: Record<string, [number, string, string?]> = {}): string {
  return [
    `SOT = ${JSON.stringify(corpus)}`,
    `PAGES = ${JSON.stringify(pages)}`,
    'def _f(url, timeout=30):',
    '    if "raw.githubusercontent.com/AlgoVaultLabs" in url:',
    '        return 200, SOT, "", url',
    '    for frag, resp in PAGES.items():',
    '        if frag in url:',
    '            return resp[0], resp[1], "", (resp[2] if len(resp) > 2 else url)',
    '    return 200, "<p>fixture add --flag</p>", "", url',
    'm.fetch = _f',
  ].join('\n');
}

describe('client-claim-freshness — verdict token grammar', () => {
  it('the --self-test emits EXACTLY ONE token line and exits 0', { timeout: 120_000 }, () => {
    const r = spawnSync('python3', [PY, '--self-test'], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    const lines = tokenLines(r.stdout);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe(`${TOKEN}=PASS`);
    expect(r.stdout).toMatch(/^SELF-TEST: PASS \(\d+ check\(s\) ran, floor \d+, 0 failure\(s\)\)$/m);
  });

  it('the token grammar admits exactly three values', { timeout: 20_000 }, () => {
    const r = spawnSync('python3', ['-c', [
      'import importlib.util',
      `spec = importlib.util.spec_from_file_location("c", ${JSON.stringify(PY)})`,
      'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
      'import json; print(json.dumps(m._token_exit_map()))',
    ].join('\n')], { encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim())).toEqual({ PASS: 0, FAIL: 0, INDETERMINATE: 3 });
  });
});

describe('client-claim-freshness — exit-code contract, through the real main()', () => {
  it('PASS exits 0 when every anchor is evidenced — even on rows whose human stamp is ancient',
    { timeout: 30_000 }, () => {
      // The whole point of v2: a 2020 verifiedAt is not a finding when the claim is confirmed today.
      const r = runMain(fetcher(fakeCorpus(12, '2020-01-01')));
      expect(r.status, r.stderr).toBe(0);
      expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=PASS`]);
      expect(r.stdout).toMatch(/state=confirmed/);
    });

  it('FAIL exits 0 on a CONTRADICTED anchor — the counted night is the action', { timeout: 30_000 }, () => {
    const r = runMain(fetcher(fakeCorpus(12, '2026-09-01'), { 'page/row3': [200, '<p>nothing here</p>'] }));
    expect(r.status, r.stderr).toBe(0);
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=FAIL`]);
    expect(r.stdout).toMatch(/slug=row3 .*state=contradicted/);
    expect(r.stdout).toMatch(/missing on source: "fixture add"/);
  });

  it('FAIL exits 0 on a STALE row: never confirmed, unreachable today, human stamp past 150 d',
    { timeout: 30_000 }, () => {
      const r = runMain(fetcher(fakeCorpus(12, '2026-09-01').replace(
        '"slug":"row5","kind":"native","verifiedAt":"2026-09-01"',
        '"slug":"row5","kind":"native","verifiedAt":"2026-01-01"'), { 'page/row5': [503, ''] }));
      expect(r.status, r.stderr).toBe(0);
      expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=FAIL`]);
      expect(r.stdout).toMatch(/slug=row5 .*confirmed=never .*state=stale/);
    });

  it('a recent CONFIRMATION keeps an unreachable row out of stale -> INDETERMINATE, never PASS',
    { timeout: 30_000 }, () => {
      // Same stale row as above, but the state file records a confirmation of THIS evidence 10 d ago.
      const corpus = fakeCorpus(12, '2026-09-01').replace(
        '"slug":"row5","kind":"native","verifiedAt":"2026-09-01"',
        '"slug":"row5","kind":"native","verifiedAt":"2026-01-01"');
      const row5 = JSON.parse(corpus).rows[5];
      const sha = spawnSync('python3', ['-c', [
        'import importlib.util, json, sys',
        `spec = importlib.util.spec_from_file_location("c", ${JSON.stringify(PY)})`,
        'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
        `print(m.evidence_sha(json.loads(${JSON.stringify(JSON.stringify(row5.evidence))})))`,
      ].join('\n')], { encoding: 'utf8' }).stdout.trim();
      expect(sha).toMatch(/^[0-9a-f]{64}$/);
      const r = runMain(fetcher(corpus, { 'page/row5': [503, ''] }), {
        state: { schema: 2, verdict: 'PASS', row_count: 12,
          confirmations: { 'mcp-clients/row5': { date: '2026-09-19', evidence_sha: sha } } },
      });
      expect(r.status, r.stderr).toBe(3);
      expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=INDETERMINATE`]);
      expect(r.stdout).toMatch(/slug=row5 .*confirmed=2026-09-19 age=10d state=source unreachable/);
    });

  it('INDETERMINATE exits 3 when the SoT is unreadable — verified NOTHING never reads as clean',
    { timeout: 30_000 }, () => {
      const r = runMain('def _f(url, timeout=30): return 503, "", "", url\nm.fetch = _f');
      expect(r.status, r.stderr).toBe(3);
      expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=INDETERMINATE`]);
    });

  it('INDETERMINATE exits 3 on a corpus below its floor, and on a corpus that is not JSON',
    { timeout: 30_000 }, () => {
      for (const sot of [fakeCorpus(3, '2026-09-01'), 'export const MCP_CLIENTS = {};', fakeCorpus(12, '2026-09-01', { schema_version: 2 })]) {
        const r = runMain(fetcher(sot));
        expect(r.status, r.stderr).toBe(3);
        expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=INDETERMINATE`]);
      }
    });

  it('EVERY exit path emits exactly one token line — no path is silent, none doubles up',
    { timeout: 60_000 }, () => {
      const runs = [
        runMain(fetcher(fakeCorpus(12, '2026-09-01'))),
        runMain(fetcher(fakeCorpus(12, '2026-09-01'), { 'page/row0': [200, '<p>gone</p>'] })),
        runMain('def _f(url, timeout=30): return 503, "", "", url\nm.fetch = _f'),
      ];
      for (const r of runs) expect(tokenLines(r.stdout)).toHaveLength(1);
      // …and the three runs are not all the same verdict, or the assertion above is vacuous.
      expect(new Set(runs.map((r) => tokenLines(r.stdout)[0])).size).toBe(3);
    });
});

describe('client-claim-freshness — declarations the rest of the estate reads', () => {
  it('it starts one program, the alert wrapper, from one place, and it never clears a page', () => {
    expect(SRC.match(/\bsubprocess\.(?!PIPE|STDOUT|SubprocessError)\w+/g)).toEqual(['subprocess.run']);
    expect(SRC).toContain('subprocess.run([WRAPPER, ALERT_ID, "CRITICAL_PERSISTENT", "-"], input=');
    expect(SRC).not.toMatch(/os\.(system|popen|exec|spawn)|["']--clear/);
  });

  it('the registries name it as the second sender of that page', () => {
    const json = (f: string) => JSON.parse(readFileSync(path.join(REPO, 'ops/monitoring', f), 'utf8'));
    const senders = json('monitoring-inventory.json').artifacts
      .filter((a: { alert_ids?: string[] }) => a.alert_ids?.includes('CLIENT_CLAIM_DRIFT')).map((a: { artifact: string }) => a.artifact);
    expect(senders.sort()).toEqual(['ops/monitoring/client-claim-freshness.py', 'ops/monitoring/client-route-switch.py']);
    const alert = json('alert-registry.json').alerts.find((a: { alert_id: string }) => a.alert_id === 'CLIENT_CLAIM_DRIFT');
    expect(alert.owner).toBe('ops/monitoring/client-route-switch.py');
    expect(alert.notes).toContain('SECOND SENDER: ops/monitoring/client-claim-freshness.py');
  });

  it('the CORPUS line names the SAME corpus and path as the TS contract (identifier lock)', () => {
    const line = SRC.match(/^\s*"(mcp-clients\|[^"]+)",$/m)?.[1];
    expect(line).toBeDefined();
    const [name, file, fields, floor] = line!.split('|');
    expect(name).toBe(CLAIM_EVIDENCE_CORPUS);
    expect(file).toBe(CLAIM_EVIDENCE_JSON);
    expect(fields.split(',')).toEqual(['slug', 'kind', 'verifiedAt', 'evidence']);
    expect(Number(floor)).toBe(8);
  });

  it('the SoT is read from the committed ref with a cache-buster, never a bare branch path', () => {
    expect(SRC).toContain('RAW_REF = "refs/heads/main"');
    expect(SRC).toMatch(/\?cb=%s/);
  });

  it('the age threshold is 150d and its justification travels with it', () => {
    expect(SRC).toContain('os.environ.get("CLIENT_CLAIM_AGE_DAYS", "150")');
    expect(SRC).toContain('AGE THRESHOLD: 150 DAYS, AND WHY NOT THE SPEC\'S 120');
  });

  it('the retired arms stay retired: no mcp-token SOURCE arm, no kind-keyed vendor table', () => {
    // A4: the evidence arm strictly supersedes the token count. A5: the vendor arm is keyed on the
    // CLAIM (npmScopeAbsence), so the kind-keyed table and its hand-maintained reasons are gone.
    expect(SRC).not.toMatch(/^def source_arm\b/m);
    expect(SRC).not.toMatch(/^VENDOR_SCOPE\b/m);
    expect(SRC).not.toMatch(/^VENDOR_SCOPE_REASON\b/m);
    expect(SRC).not.toMatch(/^VENDOR_ARTIFACT_KINDS\b/m);
    expect(SRC).not.toMatch(/^def parse_rows\b/m);
    expect(SRC).toContain('npmScopeAbsence');
  });
});

// ── OPS-CLIENT-CLAIM-CHECKER-TRUTH-W1 ────────────────────────────────────────────────────────────

/** `fakeCorpus` with row 0 replaced. */
function corpusWith(row: Record<string, unknown>): string {
  const doc = JSON.parse(fakeCorpus(12, '2026-09-01'));
  doc.rows[0] = { kind: 'native', verifiedAt: '2026-09-01', ...row };
  return JSON.stringify(doc);
}

/** The code span, title and heading of https://cursor.com/docs/mcp as signal-1 was served them on 2026-12-22. */
const WBR = '<wbr class="docs-weak-seam hidden"/>';
const MEASURED = {
  final: 'https://docs.grok.com/build/agents-window/mcp',
  body: [
    '<title>Model context protocol (MCP) | SpaceXSI Docs</title>',
    '<h1 id="model-context-protocol-mcp" class="scroll-mt-24 text-primary"><a class="not-prose" ' +
      'href="#model-context-protocol-mcp">Model context protocol (MCP)</a></h1>',
    `<p>Create <span class="not-prose"><code class="font-mono">~/${WBR}.${WBR}cursor/${WBR}mcp.${WBR}json</code></span> ` +
      'in your home directory. Register servers with vscode.cursor.mcp.registerServer(). Cursor settings carry over.</p>',
  ].join('\n'),
};
const CURSOR_ROW = {
  slug: 'cursor',
  source: 'https://cursor.com/docs/mcp',
  vendorName: { text: 'Cursor', source: 'https://cursor.com/docs/mcp' },
  evidence: [{ claim: '~/.cursor/mcp.json', source: 'https://cursor.com/docs/mcp', expect: ['~/.cursor/mcp.json', '.cursor/mcp.json'] }],
};

describe('client-claim-freshness — a soft break is not a character, and a rename is a finding', () => {
  it('the measured Cursor page confirms the config path and contradicts the name', { timeout: 30_000 }, () => {
    const r = runMain(fetcher(corpusWith(CURSOR_ROW), { 'cursor.com/docs/mcp': [200, MEASURED.body, MEASURED.final] }));
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toMatch(/ {4}a1 confirmed: "~\/\.cursor\/mcp\.json" — /);
    expect(r.stdout).toMatch(/ {4}name contradicted: "Cursor" — /);
    expect(r.stdout).toMatch(/slug=cursor .*state=contradicted .*anchors=1\/2 a1=confirmed name=contradicted/);
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=FAIL`]);
    // The path is true, so nothing may be reported missing; the finding is the name, and it says where the page moved.
    expect(r.stdout).not.toContain('missing on source');
    expect(r.stdout).toContain(`in neither the title nor the main heading, which read: "Model context protocol (MCP) | SpaceXSI Docs"`);
    expect(r.stdout).toContain(`; moved → ${MEASURED.final})`);
  });

  const windsurf = (body: string) => runMain(fetcher(corpusWith({
    slug: 'windsurf',
    source: 'https://docs.windsurf.com/windsurf/cascade/mcp',
    vendorName: { text: 'Windsurf', source: 'https://docs.windsurf.com/windsurf/cascade/mcp' },
    evidence: [{ claim: 'fixture add --flag', source: 'https://example.test/page/row0', expect: ['fixture add'] }],
  }), { 'docs.windsurf.com': [200, body, 'https://docs.devin.ai/desktop/devin-local/customizations'] }));

  it('a name left only in the body does not confirm it (the measured Windsurf docs page)', { timeout: 30_000 }, () => {
    const r = windsurf('<title>Devin Local Customizations</title><h1 id="page-title">Devin Local Customizations</h1>' +
      '<nav>Windsurf Plugins</nav><p>They are unrelated to Windsurf Plugins, which bring Devin to JetBrains.</p>');
    expect(r.stdout).toMatch(/ {4}name contradicted: "Windsurf" — /);
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=FAIL`]);
  });

  it('a name in an h1 alone confirms it, soft breaks and all', { timeout: 30_000 }, () => {
    const r = windsurf('<title>MCP | Docs</title><h1 class="x">Wind<wbr>surf&nbsp;<span>MCP</span></h1>');
    expect(r.stdout).toMatch(/ {4}name confirmed: "Windsurf" — /);
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=PASS`]);
  });

  it('a 200 with no title and no h1 verified nothing about the name', { timeout: 30_000 }, () => {
    const r = windsurf('<div id="root">Windsurf</div>');
    expect(r.stdout).toMatch(/ {4}name indeterminate: "Windsurf" — /);
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=INDETERMINATE`]);
  });
});

describe('client-claim-freshness — failed nights, through the real state file', () => {
  type Pages = Record<string, [number, string, string?]>;
  const BROKEN: Pages = { 'page/row3': [200, '<p>nothing here</p>'] };
  const DARK: Pages = { 'page/row3': [503, ''] };
  const fresh = () => path.join(TMP, `nights-${Math.random().toString(36).slice(2)}.json`);

  /** Run the canary once per [day, pages] on one state file; the state after each run. */
  function nights(runs: Array<[string, Pages, string?]>, statePath = fresh()) {
    return runs.map(([day, pages, corpus]) => {
      const r = runMain(fetcher(corpus ?? fakeCorpus(12, '2026-09-01'), pages), { statePath, day });
      expect(tokenLines(r.stdout), r.stderr).toHaveLength(1);
      return JSON.parse(readFileSync(statePath, 'utf8'));
    });
  }
  const row3 = (state: { nights: Record<string, unknown> }) => state.nights['mcp-clients/row3'];
  const failed = (n: number, counted: string, why = 'its page no longer has the command we print', sourceGone = false) =>
    ({ failed: n, counted, why, sourceGone });
  const CONFIRMED = { failed: 0, counted: null, why: null, sourceGone: false };

  it('counts one night per date, keeps the count over a dark night, and a confirmed night ends it', { timeout: 60_000 }, () => {
    const s = nights([
      ['2026-12-20', BROKEN], ['2026-12-20', BROKEN], ['2026-12-21', DARK], ['2026-12-22', BROKEN], ['2026-12-23', BROKEN], ['2026-12-24', {}],
    ]);
    expect(s.map(row3)).toEqual([
      failed(1, '2026-12-20'), failed(1, '2026-12-20'), failed(1, '2026-12-20'),
      failed(2, '2026-12-22'), failed(3, '2026-12-23'), CONFIRMED,
    ]);
    expect(s.map((x) => x.schema)).toEqual([3, 3, 3, 3, 3, 3]);
    expect(s.map((x) => x.judged)).toEqual([12, 12, 11, 12, 12, 12]);
  });

  it('a state written before schema 3 reads as zero failed nights, and keeps its confirmations', { timeout: 30_000 }, () => {
    const statePath = fresh();
    writeFileSync(statePath, JSON.stringify({
      schema: 2, verdict: 'FAIL', row_count: 12, confirmations: { 'mcp-clients/row3': { date: '2026-12-01', evidence_sha: 'x' } },
      nights: { 'mcp-clients/row3': failed(2, '2026-12-19') },
    }));
    const [s] = nights([['2026-12-20', BROKEN]], statePath);
    expect(row3(s)).toEqual(failed(1, '2026-12-20'));
    expect(s.confirmations['mcp-clients/row3']).toEqual({ date: '2026-12-01', evidence_sha: 'x' });
  });

  it('names the reason from what the page showed: gone, renamed, or not read for 150 days', { timeout: 60_000 }, () => {
    const named = corpusWith({
      slug: 'row0', source: 'https://example.test/page/row0', vendorName: { text: 'Acme', source: 'https://example.test/page/row0' },
      evidence: [{ claim: 'fixture add', source: 'https://example.test/page/row0', expect: ['fixture add'] }],
    });
    const why = (pages: Pages, corpus?: string, slug = 'row0') => nights([['2026-12-20', pages, corpus]])[0].nights[`mcp-clients/${slug}`];
    expect(why({ 'page/row0': [404, ''] }, named)).toEqual(failed(1, '2026-12-20', 'its page is gone', true));
    expect(why({ 'page/row0': [200, '<title>Devin</title><p>fixture add</p>'] }, named)).toEqual(failed(1, '2026-12-20', 'its page now uses another name'));
    expect(why({ 'page/row0': [200, '<title>Devin</title>'] }, named)).toEqual(failed(1, '2026-12-20'));
    expect(why({ 'page/row3': [503, ''] }, fakeCorpus(12, '2026-01-01'), 'row3'))
      .toEqual(failed(1, '2026-12-20', 'its page could not be read for 150 days'));
  });

  it('a row count that moved counts no night and judges no row', { timeout: 60_000 }, () => {
    const [a, b, c] = nights([['2026-12-20', BROKEN], ['2026-12-21', BROKEN, fakeCorpus(16, '2026-09-01')], ['2026-12-22', BROKEN, fakeCorpus(16, '2026-09-01')]]);
    expect([row3(a), row3(b), row3(c)]).toEqual([failed(1, '2026-12-20'), failed(1, '2026-12-20'), failed(2, '2026-12-22')]);
    expect([a.judged, b.judged, c.judged]).toEqual([12, 0, 16]);
    expect(b.reason).toMatch(/^row count moved 12 -> 16/);
  });
});

describe('client-claim-freshness — the switch script went silent, through the real main()', () => {
  type Pages = Record<string, [number, string, string?]>;
  const BROKEN: Pages = { 'page/row3': [200, '<p>nothing here</p>'] };
  const WHY = 'its page no longer has the command we print';
  const entry = (n: number) =>
    ({ failed: n, counted: n ? '2026-12-24' : null, why: n ? WHY : null, sourceGone: false });

  /**
   * The night of 25 December. The previous result is from the 24th, 02:19 UTC, with row3 at `failed`
   * nights; `full` is the switch script's last full run and the rows settled on the safe line.
   */
  function night(o: { failed?: number; ts?: string; full?: { at: string; safe: string[] } | null | string; pages?: Pages; sot?: string; why?: string; wrapper?: string } = {}) {
    const id = Math.random().toString(36).slice(2);
    const [state, switchState, wrapper, calls] = ['state.json', 'switch.json', 'wrapper.sh', 'calls'].map((f) => path.join(TMP, `${id}-${f}`));
    const row3 = { ...entry(o.failed ?? 3), ...(o.why ? { why: o.why } : {}) };
    writeFileSync(state, JSON.stringify({
      schema: 3, verdict: 'FAIL', row_count: 12, judged: 12, ts: o.ts ?? '2026-12-24T02:19:07Z', reason: 'r', confirmations: {},
      nights: { 'mcp-clients/row3': row3, 'mcp-clients/row4': entry(0) },
    }));
    if (o.full !== undefined) {
      writeFileSync(switchState, typeof o.full === 'string' ? o.full
        : JSON.stringify({ schema: 1, last_usable: '2026-12-24T02:19:07Z', due: {}, request: null, full_run: o.full }));
    }
    writeFileSync(wrapper, `#!/usr/bin/env bash\n{ printf '%s|' "$@"; cat; echo; echo =====; } >> ${calls}\n`);
    chmodSync(wrapper, 0o755);
    const r = runMain(o.sot === undefined ? fetcher(fakeCorpus(12, '2026-09-01'), o.pages ?? BROKEN) : `def _f(url, timeout=30): return 503, "", "", url\nm.fetch = _f`, {
      statePath: state, day: '2026-12-25', env: { CLIENT_ROUTE_SWITCH_STATE: switchState, TG_WRAPPER: o.wrapper ?? wrapper },
    });
    expect(tokenLines(r.stdout), r.stderr).toHaveLength(1);
    const sent = existsSync(calls) ? readFileSync(calls, 'utf8').split('=====\n').filter(Boolean) : [];
    return { ...r, sent, token: tokenLines(r.stdout)[0].split('=')[1] };
  }
  const LIVE = { at: '2026-12-24T12:43:00Z', safe: [] as string[] };
  const SILENT = { at: '2026-12-23T12:43:00Z', safe: [] as string[] };

  it('a silent script and a failing row: one page, with the row and since when', { timeout: 30_000 }, () => {
    const r = night({ full: SILENT });
    expect(r.sent).toHaveLength(1);
    const [first, ...body] = r.sent[0].split('\n');
    expect(first).toBe('CLIENT_CLAIM_DRIFT|CRITICAL_PERSISTENT|-|\u{1F6D1} CLIENT_CLAIM_DRIFT');
    expect(body).toContain('Affected row slug: row3');
    expect(r.sent[0]).toContain('1 client row failed the nightly check for 3 nights or more and should show the safe line by now.');
    expect(r.sent[0]).toContain(WHY);
    expect(r.sent[0]).toContain('The switch script has not finished a run since 2026-12-23 12:43 UTC.\nThe public pages most likely still show its old setup steps.');
    expect(r.sent[0]).toContain('Action: dispatch OPS-CLIENT-ROUTE-AUTO-SWITCH-W{NEXT} via Cowork -> Claude Code');
    expect([r.token, r.status]).toEqual(['FAIL', 0]);
  });

  it('a live script and a failing row: none', { timeout: 30_000 }, () => {
    const r = night({ full: LIVE });
    expect(r.sent).toEqual([]);
    expect(r.stdout).toMatch(/SWITCH: .*2026-12-24 12:43 UTC/);
  });

  it('a silent script and no failing row: none, however long it has been silent', { timeout: 60_000 }, () => {
    const old = { at: '2026-06-01T12:43:00Z', safe: [] };
    expect(night({ full: old, failed: 2 }).sent).toEqual([]);
    expect(night({ full: old, failed: 0, pages: {} }).sent).toEqual([]);
    expect(night({ failed: 2 }).sent).toEqual([]);
  });

  it('a failing row and a state file that is missing, unreadable or has no full run in it: a page', { timeout: 60_000 }, () => {
    expect(night().sent[0]).toMatch(/its state file is missing\.\nThe public pages most likely still show its old setup steps\.\n/);
    for (const full of ['{broken', '[]', '{"schema": 1}', '{"schema": 1, "full_run": {"at": "yesterday", "safe": []}}', '{"schema": 1, "full_run": {"at": "2026-12-24T12:43:00Z"}}']) {
      const r = night({ full });
      expect(r.sent, full).toHaveLength(1);
      expect(r.sent[0]).toMatch(/Affected row slug: row3\n/);
      expect(r.sent[0]).toMatch(/its state file cannot be read/);
    }
    expect(night({ full: null }).sent[0]).toMatch(/its state file holds no finished run/);
  });

  it("the rehearsal's hand-set nights with a live script: none", { timeout: 60_000 }, () => {
    const planned = { failed: 3, why: 'a planned one-day test', full: { at: '2026-12-24T12:43:00Z', safe: ['row3'] } };
    expect(night({ ...planned, pages: {} }).sent).toEqual([]);
    expect(night(planned).sent).toEqual([]);
  });

  it('a row that already stands on the safe line needs no switch, so a silent script is no page', { timeout: 30_000 }, () => {
    const r = night({ failed: 40, full: { ...SILENT, safe: ['row3'] } });
    expect(r.sent).toEqual([]);
    expect(r.stdout).toMatch(/SWITCH: .*safe line/);
  });

  it("a row that tonight's page confirms again is not failing: its steps are right", { timeout: 30_000 }, () => {
    expect(night({ full: SILENT, pages: {} }).sent).toEqual([]);
  });

  it('a night on which it could read nothing itself still tells on the script', { timeout: 30_000 }, () => {
    const r = night({ full: SILENT, sot: 'unreadable' });
    expect([r.token, r.status, r.sent.length]).toEqual(['INDETERMINATE', 3, 1]);
  });

  it('a second run on the same date is not a night the script has missed', { timeout: 30_000 }, () => {
    expect(night({ full: SILENT, ts: '2026-12-25T02:19:07Z' }).sent).toEqual([]);
  });

  it('a wrapper that fails changes neither the verdict nor the count', { timeout: 30_000 }, () => {
    const r = night({ full: SILENT, wrapper: '/nonexistent/send_telegram.sh' });
    expect([r.token, r.status]).toEqual(['FAIL', 0]);
    expect(r.stdout).toMatch(/SWITCH: the page could not be handed over/);
  });
});

describe('client-claim-freshness — the self-test can fail', () => {
  // Each mutation removes one rule from a copy of the script. A suite that stays green without the
  // rule does not test it. The anchor text must occur exactly once, or the mutation proves nothing.
  const mutations: Array<[string, string, string]> = [
    ['R1: soft breaks are deleted', 'return _SOFT_BREAK_RE.sub("", s)', 'return s'],
    ['R3: only the title and the h1 count', 'if not present(name["text"], page["headings"]):', 'if not present(name["text"], page["spaces"]):'],
    ['a date counts once', '(0 if before["counted"] == day else 1)', '1'],
    ['schema 2 reads as zero', 'if (prev_state or {}).get("schema") != STATE_SCHEMA:', 'if not prev_state:'],
    ['a moved row count counts no night', 'if moved:', 'if False:'],
    ['only a silent script is told on', 'if at and at > since:', 'if False:'],
    ['a live script is never told on', 'if at and at > since:', 'if at:'],
    ['a row on the safe line needs no switch', 'if key.split("/", 1)[1] not in safe', 'if True'],
    ['only three failed nights count', 'n["failed"] >= NIGHTS_TO_SAFE', 'n["failed"] >= 1'],
  ];
  it.each(mutations)('turns red without %s', { timeout: 60_000 }, (_rule, from, to) => {
    expect(SRC.split(from).length - 1, `anchor text not unique: ${from}`).toBe(1);
    const copy = path.join(TMP, `mutant-${Math.random().toString(36).slice(2)}.py`);
    writeFileSync(copy, SRC.replace(from, () => to));
    const r = spawnSync('python3', ['-B', copy, '--self-test'], { encoding: 'utf8' });
    expect(tokenLines(r.stdout), r.stderr).toEqual([`${TOKEN}=FAIL`]);
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/^SELF-TEST: FAIL \(\d+ check\(s\) ran, floor \d+, [1-9]\d* failure\(s\)\)$/m);
  });
});

describe('owed-read-client-claim-first-night — the first nightly run after the install', () => {
  const READ = path.join(REPO, 'ops/monitoring/owed-read-client-claim-first-night.py');
  const INSTALL_AT = '2026-12-22T09:00:00Z';
  const NOW = Date.UTC(2026, 11, 23, 2, 27, 0) / 1000;

  function read(logText: string | null, over: { now?: number; anchors?: unknown } = {}) {
    const log = path.join(TMP, `night-${Math.random().toString(36).slice(2)}.log`);
    if (logText !== null) writeFileSync(log, logText);
    const r = spawnSync('python3', ['-B', READ, '--run', '--now', String(over.now ?? NOW)], {
      input: JSON.stringify(over.anchors ?? { install_at: INSTALL_AT }),
      encoding: 'utf8',
      env: { ...process.env, CLIENT_CLAIM_LOG: log },
    });
    const lines = (r.stdout ?? '').trim().split('\n');
    expect(lines, `${r.stdout}\n${r.stderr}`).toHaveLength(2);
    expect(lines[0].startsWith('OWED_READ_METRICS=')).toBe(true);
    expect(lines[1].startsWith('OWED_READ_VERDICT=')).toBe(true);
    return {
      verdict: lines[1].slice('OWED_READ_VERDICT='.length),
      metrics: JSON.parse(lines[0].slice('OWED_READ_METRICS='.length)),
      status: r.status,
    };
  }

  /** One nightly run in the canary's own log format. */
  function night(day: string, over: { names?: number; path?: string; token?: string | null } = {}): string {
    const at = `[${day}T02:17:07Z]`;
    const names = over.names ?? 10;
    return [
      `${at} START corpus=1 module(s) rows=11 anchors=27 names=10 threshold=150d state=/x`,
      `${at}     a1 ${over.path ?? 'confirmed'}: "~/.cursor/mcp.json" — every expect string present, no reject present (https://cursor.com/docs/mcp)`,
      ...Array.from({ length: names }, (_, i) => `${at}     name ${i ? 'confirmed' : 'contradicted'}: "P${i}" — x (https://v.example/${i})`),
      `${at} AGGREGATE: FAIL — 2 contradicted row(s)`,
      ...(over.token === null ? [] : [over.token ?? `${TOKEN}=FAIL`]),
      '',
    ].join('\n');
  }

  it('its self-test passes, and its count is its own floor', { timeout: 60_000 }, () => {
    const floor = Number(/^_SELF_TEST_MIN_CHECKS = (\d+)$/m.exec(readFileSync(READ, 'utf8'))?.[1]);
    expect(floor).toBeGreaterThan(0);
    const r = spawnSync('python3', ['-B', READ, '--self-test'], { encoding: 'utf8' });
    const tokens = (r.stdout ?? '').split('\n').filter((l) => l.startsWith('SELF_TEST_VERDICT='));
    expect(tokens, `${r.stdout}\n${r.stderr}`.slice(-3000)).toEqual([`SELF_TEST_VERDICT=PASS — ${floor} checks`]);
    expect(r.status).toBe(0);
  });

  it('PASS (exit 0) on a whole run after the install, whatever its token says', { timeout: 60_000 }, () => {
    for (const token of ['PASS', 'FAIL']) {
      const r = read(night('2026-12-22') + night('2026-12-23', { token: `${TOKEN}=${token}` }));
      expect([r.verdict, r.status], JSON.stringify(r.metrics)).toEqual(['PASS', 0]);
      expect(r.metrics).toMatchObject({ install_at: INSTALL_AT, run_started_at: '2026-12-23T02:17:07Z', name_lines: 10, token });
    }
  });

  it('FAIL (exit 1) when that run lacks a token, a name line or the confirmed path', { timeout: 60_000 }, () => {
    const later = NOW + 3600;
    for (const [why, bad] of [
      ['token', night('2026-12-23', { token: null })],
      ['token', night('2026-12-23') + `${TOKEN}=FAIL\n`],
      ['name', night('2026-12-23', { names: 9 })],
      ['path', night('2026-12-23', { path: 'contradicted' })],
    ]) {
      const r = read(bad, { now: later });
      expect([r.verdict, r.status], why).toEqual(['FAIL', 1]);
      expect(r.metrics.reason, why).toContain(why);
    }
  });

  it('with no run yet: INDETERMINATE (exit 3) until 26 h after the install, FAIL from then on', { timeout: 60_000 }, () => {
    const old = night('2026-12-22');
    const install = Date.UTC(2026, 11, 22, 9, 0, 0) / 1000;
    expect([read(old).verdict, read(old).status]).toEqual(['INDETERMINATE', 3]);
    expect(read(old, { now: install + 26 * 3600 - 1 }).verdict).toBe('INDETERMINATE');
    expect(read(old, { now: install + 26 * 3600 }).verdict).toBe('FAIL');
    // A log it cannot open is not a missing run.
    expect(read(null, { now: install + 26 * 3600 }).verdict).toBe('INDETERMINATE');
  });

  it('a registry row cannot retune it', { timeout: 60_000 }, () => {
    const r = read(night('2026-12-23'), { anchors: { install_at: INSTALL_AT, names_min: 0 } });
    expect([r.verdict, r.status]).toEqual(['INDETERMINATE', 3]);
    expect(r.metrics.reason).toContain('anchor');
  });

  it('reads a log the shipped canary wrote: one format, both sides', { timeout: 60_000 }, () => {
    const doc = JSON.parse(corpusWith(CURSOR_ROW));
    for (const [i, row] of doc.rows.slice(1, 10).entries()) row.vendorName = { text: `Product ${i}`, source: `https://example.test/name/${i}.` };
    const pages: Record<string, [number, string, string?]> = { 'cursor.com/docs/mcp': [200, MEASURED.body, MEASURED.final] };
    for (let i = 0; i < 9; i++) pages[`/name/${i}.`] = [200, `<title>Product ${i} | Docs</title>`];
    const log = path.join(TMP, 'written-by-the-canary.log');
    const clock = 'import types, time as _t\nm.time = types.SimpleNamespace(time=_t.time, gmtime=_t.gmtime, strftime=lambda f, t=None: "2026-12-23T02:17:07Z")';
    const r = runMain(fetcher(JSON.stringify(doc), pages), { extra: clock, log });
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=FAIL`]);
    // cron appends stdout to the log, which is how the token line gets there.
    const got = read(readFileSync(log, 'utf8') + tokenLines(r.stdout)[0] + '\n');
    expect([got.verdict, got.status], JSON.stringify(got.metrics)).toEqual(['PASS', 0]);
    expect(got.metrics).toMatchObject({ names_declared: 10, name_lines: 10, token: 'FAIL' });
  });
});
