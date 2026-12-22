/**
 * OPS-CLIENT-CLAIM-EVIDENCE-W1 CH1 — the binding test: every load-bearing sentence an mcp-clients
 * row RENDERS is bound, by type and by this test, to the live page that makes it true.
 *
 * THE BUG CLASS. A public integration claim whose truth was recorded as a hand-typed date pages
 * on a calendar when nothing changed, and stays silent when the vendor changes the thing we tell
 * readers to type. Measured 2026-09-29: the daily canary paged five rows on age alone — three of
 * them fully true — while two rows whose own sources now CONTRADICT them sat at `ok`. The date
 * measured a human; nothing measured the claim.
 *
 * WHAT THIS PINS (no network — the live half is ops/monitoring/client-claim-freshness.py):
 *   R1  every row carries ≥ 1 evidence entry, in the SoT and in the emitted JSON
 *   R2  every `claim` is a verbatim substring of the whitespace-collapsed rendered row text, so a
 *       copy edit that removes a claimed sentence fails CI until its evidence follows it
 *   R3  every `source` is an absolute https URL
 *   R4  every expect/reject token is distinctive — the retired `mcp`-count proxy cannot come back
 *   R5  the committed claim-evidence.json is byte-for-byte the emitter's output (lockstep)
 *   R6  hand-typed "verified <date> against <url>" twins in the tutorials agree with the SoT row
 *   R7  every claim-bearing integrations-data module is covered, or declared uncovered with a
 *       reason — a new module cannot appear silently
 *   R8  every row's `source` (the link the DERIVED footer prints) is one of its own evidence
 *       sources, or carries a reasoned SOURCE_EVIDENCE_EXEMPT entry (LANDING-MCP-CLIENTS-CLAIMS-W1)
 *   R9  every row with README cells carries an evidence claim that sits in its `readme.cell`
 *   R13 the surface footer equals the derivation from the rows — never a hand-typed list again
 *   R14 every absolute off-site href in a row's HTML is one of that row's evidence sources
 *   R15 every evidence claim of a row with a tutorial is also in that tutorial's reader-visible
 *       text — the second producer of the same claims (LANDING-MCP-CLIENTS-CLAIMS-W2)
 *   R16 every row names its product as the vendor does (`vendorName`: the text and the live page whose
 *       title or main heading carries it), or carries a reasoned VENDOR_NAME_EXEMPT entry, and the
 *       row's `displayName` contains that text (OPS-CLIENT-CLAIM-CHECKER-TRUTH-W1)
 *
 * Every rule is asserted TWO-WAY: once over the real SoT (must be clean) and once over a
 * synthetic broken fixture (must fire). A rule proven only on the clean side is a rule nobody
 * has seen fail.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import MCP_CLIENTS from '../../src/lib/integrations-data/mcp-clients.js';
import { README_ONLY_MCP_CLIENT_ROWS } from '../../src/lib/integrations-data/readme-mcp-clients.js';
import type { EvidencedEntry, SurfaceModule } from '../../src/lib/integrations-data/types.js';
import { withRouteState } from '../../src/lib/integrations-data/client-routes.js';
import {
  CLAIM_EVIDENCE_CORPUS,
  CLAIM_EVIDENCE_JSON,
  CLAIM_EVIDENCE_SCHEMA_VERSION,
  COVERED_CLAIM_MODULES,
  SOURCE_EVIDENCE_EXEMPT,
  TUTORIAL_CLAIM_EXEMPT,
  EXPECT_STOPLIST,
  MIN_ANCHOR_TOKEN_LENGTH,
  UNCOVERED_CLAIM_MODULES,
  VENDOR_NAME_EXEMPT,
  VERIFIED_TWIN_RE,
  anchorTokenProblem,
  buildClaimEvidenceDoc,
  collapseWhitespace,
  evidenceProblems,
  offSiteHrefs,
  isAbsoluteHttpsUrl,
  moduleCoverageProblems,
  readmeEvidenceProblems,
  readmeOnlyEntries,
  serializeClaimEvidenceDoc,
  sourceEvidenceProblems,
  tutorialClaimProblems,
  tutorialExemptKey,
  vendorNameProblems,
  verifiedTwinProblems,
} from '../../src/lib/integrations-data/claim-evidence.js';
// The ONE derivation of reader-visible row text. Imported, never re-implemented: a second copy
// here would be a second thing that can disagree with what the copy gate sees.
import { renderedRowText } from '../../scripts/check-mcp-client-copy.mjs';
// The ONE tutorial markdown configuration — the renderer's own instance, never a second MarkdownIt.
import { tutorialReaderText } from '../../scripts/lib/tutorial-markdown.mjs';

const REPO = join(__dirname, '..', '..');
const DATA_DIR = join(REPO, 'src', 'lib', 'integrations-data');
const TUTORIAL_DIR = join(REPO, 'docs', 'integrations', 'mcp-clients');

const ENTRIES = MCP_CLIENTS.entries as EvidencedEntry[];
const render = (e: EvidencedEntry) => renderedRowText(e) as string;

/** A minimal, valid row the broken fixtures below each damage in exactly one way. */
function fixtureRow(over: Partial<EvidencedEntry> = {}): EvidencedEntry {
  return {
    slug: 'fixture',
    displayName: 'Fixture',
    surfaceType: 'mcp-client',
    setupSummary: 'Run <code>fixture add --flag</code>',
    whatYouGet: 'Things.',
    walkthroughHtml: '<p>Edit <code>~/.fixture/config.toml</code> &rarr; save.</p>',
    fullTutorialUrl: '',
    hasDedicatedPage: false,
    kind: 'native',
    source: 'https://vendor.example/docs',
    verifiedAt: '2026-09-01',
    sourceLabel: 'Vendor docs',
    evidence: [{ claim: 'fixture add --flag', source: 'https://vendor.example/docs', expect: ['fixture add'] }],
    ...over,
  } as EvidencedEntry;
}

/** The fixture row has no vendor; R16 has its own fixtures below. */
const FIXTURE_NAME_EXEMPT = { fixture: 'a fixture row, with no vendor product to be renamed' };
const rules = (entries: EvidencedEntry[]) => evidenceProblems(entries, render, FIXTURE_NAME_EXEMPT).map((p) => p.rule);

describe('vacuity — the corpus this test binds is not empty', () => {
  it('mcp-clients has rows and anchors', () => {
    expect(ENTRIES.length).toBeGreaterThanOrEqual(8);
    expect(ENTRIES.reduce((n, e) => n + e.evidence.length, 0)).toBeGreaterThanOrEqual(ENTRIES.length);
  });
});

describe('the real SoT satisfies every rule the emitter runs', () => {
  it('evidenceProblems() reports nothing for any mcp-clients row', () => {
    const problems = evidenceProblems(ENTRIES, render);
    expect(problems, problems.map((p) => `${p.rule} ${p.slug}: ${p.detail}`).join('\n')).toEqual([]);
  });
});

describe('R1 — every row carries evidence', () => {
  it('fires on a row whose evidence list is empty', () => {
    const broken = fixtureRow({ evidence: [] as unknown as EvidencedEntry['evidence'] });
    expect(rules([broken])).toContain('R1');
  });

  it('fires on a row with no evidence property at all', () => {
    const broken = fixtureRow();
    delete (broken as { evidence?: unknown }).evidence;
    expect(rules([broken])).toContain('R1');
  });
});

describe('R2 — a claim is a verbatim substring of what the row renders', () => {
  it('fires when the claim is not in the rendered text (copy moved, evidence did not follow)', () => {
    const broken = fixtureRow({
      evidence: [{ claim: 'fixture remove --flag', source: 'https://vendor.example/docs', expect: ['fixture add'] }],
    });
    expect(rules([broken])).toContain('R2');
  });

  it('matches against the whitespace-collapsed, entity-decoded text a reader sees', () => {
    // `&rarr;` decodes to → and the tag boundaries collapse to single spaces.
    const ok = fixtureRow({
      evidence: [{ claim: '~/.fixture/config.toml → save.', source: 'https://vendor.example/docs', expect: ['config.toml'] }],
    });
    expect(rules([ok])).not.toContain('R2');
  });
});

describe('R3 — every source is an absolute https URL', () => {
  it.each(['http://vendor.example/docs', 'vendor.example/docs', '/docs/mcp', ''])(
    'fires on %j', (src) => {
      const broken = fixtureRow({ evidence: [{ claim: 'fixture add --flag', source: src, expect: ['fixture add'] }] });
      expect(rules([broken])).toContain('R3');
    },
  );

  it('the predicate accepts https and rejects everything else', () => {
    expect(isAbsoluteHttpsUrl('https://cursor.com/docs/mcp')).toBe(true);
    expect(isAbsoluteHttpsUrl('http://cursor.com/docs/mcp')).toBe(false);
    expect(isAbsoluteHttpsUrl('https://')).toBe(false);
  });
});

describe('R4 — expect/reject tokens are distinctive', () => {
  it('the stoplist is the declared one and the floor is 4', () => {
    expect([...EXPECT_STOPLIST].sort()).toEqual(
      ['MCP', 'client', 'clients', 'config', 'docs', 'http', 'https', 'json', 'mcp', 'server', 'servers', 'tool', 'tools'],
    );
    expect(MIN_ANCHOR_TOKEN_LENGTH).toBe(4);
  });

  it.each([
    ['mcp', 'shorter'],
    ['MCP ', 'shorter'],
    ['servers', 'stoplist'],
    ['Tools', 'stoplist'],
    ['https', 'stoplist'],
    ['fixture  add', 'whitespace'],
    [' fixture add', 'whitespace'],
  ])('rejects %j (%s)', (token, why) => {
    const problem = anchorTokenProblem(token);
    expect(problem).not.toBeNull();
    expect(problem!.toLowerCase()).toContain(why === 'shorter' ? 'shorter' : why === 'stoplist' ? 'stoplist' : 'whitespace');
  });

  it.each(['--url', '.mcp.json', '"status":"ok"', 'mcp_servers Ignored', 'claude mcp add --transport http'])(
    'accepts %j', (token) => {
      expect(anchorTokenProblem(token)).toBeNull();
    },
  );

  it('fires on a weak expect AND on a weak reject', () => {
    const weakExpect = fixtureRow({ evidence: [{ claim: 'fixture add --flag', source: 'https://vendor.example/docs', expect: ['mcp'] }] });
    const weakReject = fixtureRow({
      evidence: [{ claim: 'fixture add --flag', source: 'https://vendor.example/docs', expect: ['fixture add'], reject: ['tool'] }],
    });
    expect(rules([weakExpect])).toContain('R4');
    expect(rules([weakReject])).toContain('R4');
  });

  it('fires on an empty expect list and on an npmScopeAbsence that is not an npm scope', () => {
    const noExpect = fixtureRow({
      evidence: [{ claim: 'fixture add --flag', source: 'https://vendor.example/docs', expect: [] as unknown as [string] }],
    });
    const badScope = fixtureRow({
      evidence: [{ claim: 'fixture add --flag', source: 'https://vendor.example/docs', expect: ['fixture add'], npmScopeAbsence: 'vendor' }],
    });
    const goodScope = fixtureRow({
      evidence: [{ claim: 'fixture add --flag', source: 'https://vendor.example/docs', expect: ['fixture add'], npmScopeAbsence: '@vendor-ai' }],
    });
    expect(rules([noExpect])).toContain('R4');
    expect(rules([badScope])).toContain('R4');
    expect(rules([goodScope])).toEqual([]);
  });
});

describe('R5 — the committed JSON is the emitter output of the SoT (lockstep)', () => {
  const jsonPath = join(REPO, CLAIM_EVIDENCE_JSON);

  it('claim-evidence.json exists at the declared path', () => {
    expect(existsSync(jsonPath), `${CLAIM_EVIDENCE_JSON} missing — run npm run claims:evidence`).toBe(true);
  });

  it('is byte-identical to the emitter output of MCP_CLIENTS plus the README-only clients', () => {
    const committed = readFileSync(jsonPath, 'utf8');
    const built = buildClaimEvidenceDoc(MCP_CLIENTS as SurfaceModule<EvidencedEntry>, README_ONLY_MCP_CLIENT_ROWS);
    const expected = serializeClaimEvidenceDoc(built);
    expect(committed, 'claim-evidence.json is stale — run npm run claims:evidence and commit it').toBe(expected);
    expect(JSON.parse(committed)).toEqual(built);
  });

  it('R1 on the emitted artifact: same rows, same order, each with ≥ 1 anchor', () => {
    const doc = JSON.parse(readFileSync(jsonPath, 'utf8'));
    expect(doc.schema_version).toBe(CLAIM_EVIDENCE_SCHEMA_VERSION);
    expect(doc.corpus).toBe(CLAIM_EVIDENCE_CORPUS);
    expect(doc.rows.map((r: { slug: string }) => r.slug)).toEqual([...ENTRIES.map((e) => e.slug), 'windsurf', 'continue']);
    for (const r of doc.rows) expect(r.evidence.length, `${r.slug} emitted with zero evidence`).toBeGreaterThan(0);
  });

  it('the doc shape is stable: key order fixed, optional keys only when present', () => {
    const doc = buildClaimEvidenceDoc({
      meta: MCP_CLIENTS.meta,
      entries: [
        fixtureRow({
          evidence: [
            { claim: 'fixture add --flag', source: 'https://a.example/x', expect: ['fixture add'], reject: [] },
            { claim: 'fixture add --flag', source: 'https://b.example/y', expect: ['fixture add'], reject: ['--url'], npmScopeAbsence: '@vendor' },
          ],
        }),
      ],
    });
    expect(Object.keys(doc)).toEqual(['_generated_by', 'schema_version', 'corpus', 'rows']);
    expect(Object.keys(doc.rows[0])).toEqual(['slug', 'kind', 'verifiedAt', 'source', 'evidence']);
    expect(Object.keys(doc.rows[0].evidence[0])).toEqual(['claim', 'source', 'expect']);
    expect(Object.keys(doc.rows[0].evidence[1])).toEqual(['claim', 'source', 'expect', 'reject', 'npmScopeAbsence']);
    expect(serializeClaimEvidenceDoc(doc).endsWith('}\n')).toBe(true);
  });

  it('vendorName is emitted only when present, right before evidence, and never under a key `name`', () => {
    const vendorName = { text: 'Fixture', source: 'https://vendor.example/product' };
    const doc = buildClaimEvidenceDoc({ meta: MCP_CLIENTS.meta, entries: [fixtureRow({ vendorName }), fixtureRow()] });
    expect(Object.keys(doc.rows[0])).toEqual(['slug', 'kind', 'verifiedAt', 'source', 'vendorName', 'evidence']);
    expect(doc.rows[0].vendorName).toEqual(vendorName);
    expect(Object.keys(doc.rows[0].vendorName!)).toEqual(['text', 'source']);
    expect(Object.keys(doc.rows[1])).toEqual(['slug', 'kind', 'verifiedAt', 'source', 'evidence']);
    // The system-map gate reads a `"name":` line as an edge, and an additive key needs no new schema.
    expect(serializeClaimEvidenceDoc(doc)).not.toMatch(/"name":/);
    expect(doc.schema_version).toBe(1);
  });
});

describe('R6 — hand-typed "verified … against" twins agree with the SoT row', () => {
  const bySlug = new Map(ENTRIES.map((e) => [e.slug, e]));

  it('every twin line in docs/integrations/mcp-clients carries the row\'s verifiedAt and source', () => {
    const problems: string[] = [];
    for (const f of readdirSync(TUTORIAL_DIR).filter((n) => n.endsWith('.md'))) {
      const slug = basename(f, '.md');
      problems.push(...verifiedTwinProblems(slug, readFileSync(join(TUTORIAL_DIR, f), 'utf8'), bySlug.get(slug)));
    }
    expect(problems, problems.join('\n')).toEqual([]);
  });

  it('the matcher reads both live spellings', () => {
    expect(VERIFIED_TWIN_RE.test('> *Config verified 2026-08-05 against <https://x.example>.*')).toBe(true);
    expect(VERIFIED_TWIN_RE.test('> *Verified 2026-08-29 against `dsh` 0.1.1-rc.2 and <https://x.example>.*')).toBe(true);
    expect(VERIFIED_TWIN_RE.test('> *Snapshot 2026-05-19 — nothing here.*')).toBe(false);
  });

  it('fires on a wrong date, on a missing source, and on a twin with no SoT row', () => {
    const row = fixtureRow({ verifiedAt: '2026-09-01', source: 'https://vendor.example/docs' });
    const good = '> *Config verified 2026-09-01 against <https://vendor.example/docs>.*\n';
    expect(verifiedTwinProblems('fixture', good, row)).toEqual([]);
    expect(verifiedTwinProblems('fixture', good.replace('2026-09-01', '2026-04-30'), row).length).toBe(1);
    expect(verifiedTwinProblems('fixture', good.replace('vendor.example/docs', 'other.example'), row).length).toBe(1);
    expect(verifiedTwinProblems('fixture', good, undefined).length).toBe(1);
  });
});

describe('R15 — a row\'s tutorial carries the row\'s evidence claims', () => {
  // The corpus is CONSTRUCTED here, from every tutorial file, so its vacuity is asserted here.
  const TUTORIALS = new Map<string, string>(
    readdirSync(TUTORIAL_DIR)
      .filter((n) => n.endsWith('.md'))
      .map((f) => [basename(f, '.md'), tutorialReaderText(readFileSync(join(TUTORIAL_DIR, f), 'utf8'))] as [string, string]),
  );
  const r15 = (entries: EvidencedEntry[], tutorials: ReadonlyMap<string, string>, exempt?: Record<string, string>) =>
    tutorialClaimProblems(entries, tutorials, exempt).map((p) => p.detail);

  it('reads every tutorial, and every dedicated-page row has one', () => {
    const dedicated = ENTRIES.filter((e) => e.hasDedicatedPage).map((e) => e.slug).sort();
    expect(dedicated.length).toBeGreaterThanOrEqual(1);
    expect([...TUTORIALS.keys()].sort()).toEqual(dedicated);
    for (const [slug, text] of TUTORIALS) expect(text.length, slug).toBeGreaterThan(200);
  });

  it('the real SoT is clean: every claim is in its tutorial or carries a reasoned exemption', () => {
    const problems = tutorialClaimProblems(ENTRIES, TUTORIALS, undefined, tutorialReaderText);
    expect(problems, problems.map((p) => `${p.rule} ${p.slug}: ${p.detail}`).join('\n')).toEqual([]);
    for (const [k, why] of Object.entries(TUTORIAL_CLAIM_EXEMPT)) expect(why.trim(), k).not.toBe('');
  });

  it('reads the tutorial as rendered: emphasis, entities and code spans do not hide a claim', () => {
    const text = tutorialReaderText('Open **Settings** &rarr; *MCP Servers*, then click **New** and choose `HTTP`.');
    // Tags become spaces — the same rule as the row text and the canary — so a claim never
    // straddles an emphasis boundary next to punctuation.
    expect(text).toContain('Settings → MCP Servers');
    expect(text).toContain('then click New and choose HTTP');
    expect(text).not.toMatch(/[*`]|&rarr;/);
  });

  const row = fixtureRow({ slug: 'fixture', hasDedicatedPage: true });
  const ok = new Map([['fixture', 'Run fixture add --flag in a shell.']]);

  it('passes a tutorial that carries the claim', () => {
    expect(r15([row], ok, {})).toEqual([]);
  });

  it('fires when the anchor moved and the tutorial did not (the ZCode shape)', () => {
    const stale = new Map([['fixture', 'Run fixture add --other in a shell.']]);
    expect(r15([row], stale, {})).toHaveLength(1);
  });

  it('fires on a dedicated-page row with no tutorial, and on a tutorial with no row', () => {
    expect(r15([row], new Map(), {})).toHaveLength(1);
    expect(r15([row], new Map([...ok, ['orphan', 'text']]), {})).toHaveLength(1);
  });

  it('honours a reasoned exemption, and fires when it goes stale or names nothing', () => {
    const key = tutorialExemptKey('fixture', 'fixture add --flag');
    const without = new Map([['fixture', 'no claim here']]);
    expect(r15([row], without, { [key]: 'row-only copy' })).toEqual([]);
    expect(r15([row], without, { [key]: '  ' })).toHaveLength(1);
    expect(r15([row], ok, { [key]: 'row-only copy' })).toHaveLength(1);
    expect(r15([row], ok, { 'fixture::gone': 'x' })).toHaveLength(1);
  });
});

describe('R7 — every claim-bearing module is covered or declared uncovered', () => {
  it('covered and uncovered are disjoint, and every uncovered module states a reason', () => {
    for (const m of COVERED_CLAIM_MODULES) expect(Object.keys(UNCOVERED_CLAIM_MODULES)).not.toContain(m);
    for (const [m, why] of Object.entries(UNCOVERED_CLAIM_MODULES)) expect(why.trim(), `${m} has no reason`).not.toBe('');
    expect(COVERED_CLAIM_MODULES).toContain(CLAIM_EVIDENCE_CORPUS);
  });

  it('every src/lib/integrations-data module exporting a SurfaceModule is accounted for', async () => {
    const surfaceModules: string[] = [];
    for (const f of readdirSync(DATA_DIR).filter((n) => n.endsWith('.ts'))) {
      const mod = await import(pathToFileURL(join(DATA_DIR, f)).href);
      const exportsSurface = Object.values(mod).some(
        (v) => !!v && typeof v === 'object' && 'meta' in (v as object) && Array.isArray((v as { entries?: unknown }).entries),
      );
      if (exportsSurface) surfaceModules.push(basename(f, '.ts'));
    }
    // Vacuity: the detector must see today's three surfaces, or it is measuring itself.
    expect(surfaceModules.sort()).toEqual(expect.arrayContaining(['ai-agents', 'exchange-kits', 'mcp-clients']));
    expect(moduleCoverageProblems(surfaceModules)).toEqual([]);
  });

  it('fires on a new surface module nobody declared, and on a stale uncovered entry', () => {
    expect(moduleCoverageProblems(['mcp-clients', 'ai-agents', 'exchange-kits', 'brand-new-surface']).join('\n'))
      .toContain('brand-new-surface');
    expect(moduleCoverageProblems(['mcp-clients', 'ai-agents']).join('\n')).toContain('exchange-kits');
  });
});

describe('collapseWhitespace — the one normaliser both sides of R2 use', () => {
  it('collapses runs and trims', () => {
    expect(collapseWhitespace('  a \n\t b  ')).toBe('a b');
  });
});

// ── LANDING-MCP-CLIENTS-CLAIMS-W1 CH2 ─────────────────────────────────────────────────────────────

describe('R2 — a claim may live in the row\'s README cells', () => {
  it('a claim found only in readme.cell satisfies R2; removing the cell makes it fire', () => {
    const withCell = fixtureRow({
      readme: { client: '**Fixture**', cell: '`fixture serve --port 9`' },
      evidence: [{ claim: 'fixture serve --port 9', source: 'https://vendor.example/docs', expect: ['fixture serve'] }],
    });
    expect(rules([withCell])).not.toContain('R2');
    const noCell = { ...withCell, readme: undefined } as EvidencedEntry;
    expect(rules([noCell])).toContain('R2');
  });
});

describe('R8 — every footer link is a page the canary confirms', () => {
  it('the real SoT satisfies R8', () => {
    const problems = sourceEvidenceProblems(ENTRIES);
    expect(problems, problems.map((p) => `${p.slug}: ${p.detail}`).join('\n')).toEqual([]);
  });

  it('every exemption carries a non-empty reason and names a real row', () => {
    for (const [slug, why] of Object.entries(SOURCE_EVIDENCE_EXEMPT)) {
      expect(why.trim().length, slug).toBeGreaterThan(20);
      expect(ENTRIES.some((e) => e.slug === slug), slug).toBe(true);
    }
  });

  it('fires on a row whose source is none of its evidence sources', () => {
    const broken = fixtureRow({ source: 'https://vendor.example/other-page' });
    expect(sourceEvidenceProblems([broken], {}).map((p) => p.rule)).toEqual(['R8']);
  });

  it('a trailing slash is not a different page', () => {
    const ok = fixtureRow({ source: 'https://vendor.example/docs/' });
    expect(sourceEvidenceProblems([ok], {})).toEqual([]);
  });

  it('an exemption with an empty reason does not count', () => {
    const broken = fixtureRow({ source: 'https://vendor.example/other-page' });
    expect(sourceEvidenceProblems([broken], { fixture: '   ' }).length).toBe(1);
  });

  it('a stale exemption (the row IS evidenced now) fires', () => {
    expect(sourceEvidenceProblems([fixtureRow()], { fixture: 'no longer needed' }).length).toBe(1);
  });

  it('an exemption for a row that does not exist fires', () => {
    expect(sourceEvidenceProblems([fixtureRow()], { ghost: 'a reason' }).length).toBe(1);
  });
});

describe('R14 — a link we send a reader to is an evidence anchor', () => {
  const LISTING = 'https://smithery.ai/servers/algovault/crypto-quant-signal-mcp';
  const link = (href: string) => `<p>Edit <code>~/.fixture/config.toml</code> &rarr; save. <a href="${href}">Listing</a></p>`;

  it('the removed row\'s unanchored listing link fires, naming slug and href', () => {
    const problems = evidenceProblems([fixtureRow({ walkthroughHtml: link(LISTING) })], render, FIXTURE_NAME_EXEMPT);
    expect(problems.map((p) => p.rule)).toEqual(['R14']);
    expect(problems[0].slug).toBe('fixture');
    expect(problems[0].detail).toContain(LISTING);
  });

  it('a protocol-relative link is off-site too', () => {
    expect(rules([fixtureRow({ whatYouGet: '<a href="//vendor.example/x">x</a>' })])).toEqual(['R14']);
  });

  it('an href that is one of the row\'s evidence sources passes', () => {
    expect(rules([fixtureRow({ walkthroughHtml: link('https://vendor.example/docs') })])).toEqual([]);
  });

  it('our own host, a relative link and a mailto are not off-site', () => {
    for (const href of ['https://api.algovault.com/health', 'https://algovault.com/docs', '/integrations/cursor', 'mailto:hi@algovault.com']) {
      expect(rules([fixtureRow({ walkthroughHtml: link(href) })]), href).toEqual([]);
    }
  });

  it('offSiteHrefs reads every rendered HTML field', () => {
    const row = fixtureRow({
      setupSummary: '<a href="https://a.example/1">a</a> Run <code>fixture add --flag</code>',
      whatYouGet: "<a href='https://b.example/2'>b</a>",
      walkthroughSummary: '<a href="https://c.example/3">c</a>',
      walkthroughHtml: '<a href="https://d.example/4?a=1&amp;b=2">d</a>',
    });
    expect(offSiteHrefs(row)).toEqual(['https://a.example/1', 'https://b.example/2', 'https://c.example/3', 'https://d.example/4?a=1&b=2']);
  });
});

describe('R14 — an install link is ours to build, and starts as its vendor documents', () => {
  const PREFIX = 'fixture://install.example/add?name=';
  const linked = (href: string, expected: string[], source = 'https://vendor.example/links') => withRouteState({
    ...fixtureRow({
      whatYouGet: 'fixture add --flag',
      evidence: [
        { claim: 'fixture add --flag', source: 'https://vendor.example/docs', expect: ['fixture add'] },
        { claim: 'Add to Fixture', source, expect: expected },
      ],
    }),
    formerNames: [], safeNote: '',
    routes: [{ kind: 'link', text: 'Add to Fixture', source: 'https://vendor.example/links', href: () => href }],
  }, { state: 'ok', since: '2026-12-22', why: 'test', by: 'hand' });

  it('passes a link that starts as the evidence on its own source expects', () => {
    const row = linked(`${PREFIX}algovault`, [PREFIX]);
    expect(offSiteHrefs(row)).toContain(`${PREFIX}algovault`);
    expect(rules([row])).toEqual([]);
  });

  it('fires on another start, on evidence from another page, and on a prefix that names only a host', () => {
    expect(rules([linked('other://install.example/add?name=algovault', [PREFIX])])).toEqual(['R14']);
    expect(rules([linked(`${PREFIX}algovault`, [PREFIX], 'https://vendor.example/elsewhere')])).toEqual(['R14']);
    expect(rules([linked(`${PREFIX}algovault`, ['fixture://install.example/'])])).toEqual(['R14']);
  });

  it('reads the state the row is not in as well', () => {
    const safe = withRouteState(linked('other://install.example/add', [PREFIX]), { state: 'safe', since: '2026-12-22', why: 'test', by: 'hand' });
    expect(safe.setupSummary).not.toContain('other://');
    expect(rules([safe])).toEqual(['R14']);
  });
});

describe('README-only clients are held to the same rules', () => {
  const only = readmeOnlyEntries(README_ONLY_MCP_CLIENT_ROWS);

  it('the real rows are clean, and only the catch-all goes without evidence', () => {
    expect(only.problems).toEqual([]);
    expect(only.entries.map((e) => e.slug)).toEqual(['windsurf', 'continue']);
    expect(evidenceProblems(only.entries, render, {})).toEqual([]);
    expect(sourceEvidenceProblems(only.entries, {})).toEqual([]);
    expect(readmeEvidenceProblems(only.entries)).toEqual([]);
  });

  it('evidenceProblems() judges the whole client list, and the state record over it', () => {
    const whole = (readmeOnly: typeof README_ONLY_MCP_CLIENT_ROWS) => evidenceProblems(ENTRIES, render, undefined, readmeOnly).map((p) => `${p.rule} ${p.slug}`);
    expect(whole(README_ONLY_MCP_CLIENT_ROWS)).toEqual([]);
    const [windsurf, ...rest] = README_ONLY_MCP_CLIENT_ROWS;
    expect(whole(rest)).toEqual(['STATE client-route-state.json']);
    expect(whole([{ ...windsurf, vendorName: undefined }, ...rest])).toEqual(['R16 windsurf']);
  });

  it('fires on a client with neither evidence nor a reason, and on a reason that is no longer needed', () => {
    const [windsurf, , other] = README_ONLY_MCP_CLIENT_ROWS;
    expect(readmeOnlyEntries([{ ...windsurf, evidence: undefined }]).problems.map((p) => p.rule)).toEqual(['R1']);
    expect(readmeOnlyEntries([{ ...other, evidenceExempt: ' ' }]).problems.map((p) => p.rule)).toEqual(['R1']);
    expect(readmeOnlyEntries([{ ...windsurf, evidenceExempt: 'left over' }]).problems.map((p) => p.rule)).toEqual(['R1']);
  });

  it('a step its evidence does not cover fires R9', () => {
    const [windsurf] = README_ONLY_MCP_CLIENT_ROWS;
    const moved = readmeOnlyEntries([{ ...windsurf, readmeCell: { cell: '`~/.elsewhere/mcp.json`' } }]).entries;
    expect(readmeEvidenceProblems(moved).map((p) => p.rule)).toEqual(['R9']);
  });
});

describe('R16 — a row names its product as its vendor does', () => {
  const NAME = { text: 'Fixture', source: 'https://vendor.example/product' };
  const r16 = (entries: EvidencedEntry[], exempt: Record<string, string> = {}) =>
    vendorNameProblems(entries, exempt).map((p) => `${p.rule} ${p.slug}: ${p.detail}`);

  it('the real SoT satisfies R16: ten named rows and one exemption', () => {
    const problems = vendorNameProblems(ENTRIES);
    expect(problems, problems.map((p) => `${p.slug}: ${p.detail}`).join('\n')).toEqual([]);
    expect(ENTRIES.filter((e) => !e.vendorName).map((e) => e.slug)).toEqual(['plain-http']);
    expect(Object.keys(VENDOR_NAME_EXEMPT)).toEqual(['plain-http']);
    for (const [slug, why] of Object.entries(VENDOR_NAME_EXEMPT)) expect(why.trim().length, slug).toBeGreaterThan(20);
  });

  it('the emitted document carries every name the SoT declares, and only those', () => {
    const doc = JSON.parse(readFileSync(join(REPO, CLAIM_EVIDENCE_JSON), 'utf8'));
    const emitted = doc.rows.filter((r: { vendorName?: unknown }) => r.vendorName !== undefined);
    expect(emitted.map((r: { slug: string }) => r.slug)).toEqual([...ENTRIES.filter((e) => e.vendorName).map((e) => e.slug), 'windsurf', 'continue']);
    expect(emitted.length).toBeGreaterThanOrEqual(10);
  });

  it('passes a named row, comparing displayName with the text ignoring case', () => {
    expect(r16([fixtureRow({ vendorName: NAME })])).toEqual([]);
    expect(r16([fixtureRow({ displayName: 'Z.ai API', vendorName: { ...NAME, text: 'Z.AI' } })])).toEqual([]);
  });

  it('fires on a row with no vendorName and no exemption, and on an exemption with an empty reason', () => {
    expect(r16([fixtureRow()])).toHaveLength(1);
    expect(r16([fixtureRow()], { fixture: '  ' })).toHaveLength(1);
    expect(r16([fixtureRow()], { fixture: 'our own endpoint, not a product' })).toEqual([]);
  });

  it('fires when displayName does not contain the text: a rename cannot land on one side only', () => {
    const renamed = fixtureRow({ displayName: 'Cursor', vendorName: { ...NAME, text: 'Grok Build' } });
    expect(r16([renamed])).toHaveLength(1);
    expect(r16([renamed])[0]).toContain('Grok Build');
    expect(r16([fixtureRow({ displayName: 'Grok Build (formerly Cursor)', vendorName: { ...NAME, text: 'Grok Build' } })])).toEqual([]);
  });

  it('fires on an empty text, on text the checker could never match, and on a source that is not https', () => {
    expect(r16([fixtureRow({ vendorName: { ...NAME, text: '' } })]).length).toBeGreaterThan(0);
    expect(r16([fixtureRow({ displayName: 'Fixture  App', vendorName: { ...NAME, text: 'Fixture  App' } })])).toHaveLength(1);
    expect(r16([fixtureRow({ vendorName: { ...NAME, source: 'http://vendor.example/product' } })])).toHaveLength(1);
  });

  it('evidenceProblems() carries R16, so the emitter refuses a document whose row lost its name', () => {
    const unnamed = ENTRIES.map((e) => (e.slug === 'cursor' ? { ...e, vendorName: undefined } : e));
    expect(evidenceProblems(unnamed, render).map((p) => `${p.rule} ${p.slug}`)).toEqual(['R16 cursor']);
  });

  it('fires on a stale exemption and on one that names no row', () => {
    expect(r16([fixtureRow({ vendorName: NAME })], { fixture: 'no longer needed' })).toHaveLength(1);
    expect(r16([fixtureRow({ vendorName: NAME })], { ghost: 'a reason' })).toHaveLength(1);
  });
});

describe('R9 — the generated README cells are bound to evidence', () => {
  it('the real SoT satisfies R9, and the five README rows all carry cells', () => {
    expect(readmeEvidenceProblems(ENTRIES)).toEqual([]);
    expect(ENTRIES.filter((e) => e.readme).map((e) => e.slug).sort()).toEqual(['claude-code', 'claude-desktop', 'cline', 'codex', 'cursor']);
  });

  it('fires on a README cell that carries none of the row\'s claims', () => {
    const broken = fixtureRow({ readme: { client: '**Fixture**', cell: '`something else entirely`' } });
    expect(readmeEvidenceProblems([broken]).map((p) => p.rule)).toEqual(['R9']);
  });

  it('a row with no README cells is out of R9\'s scope', () => {
    expect(readmeEvidenceProblems([fixtureRow()])).toEqual([]);
  });
});

describe('R13 — the footer is derived from the rows, never hand-typed', () => {
  // An independent oracle of the derivation, written from the spec rather than imported: row
  // order, rows on our own host excluded, { label: sourceLabel, href: source }.
  const oracle = (rows: EvidencedEntry[]) => rows
    .filter((e) => !/(^|\.)algovault\.com$/.test(new URL(e.source).hostname))
    .map((e) => ({ label: e.sourceLabel, href: e.source }));

  it('meta.footerLinks deep-equals the derivation', () => {
    expect(MCP_CLIENTS.meta.footerLinks).toEqual(oracle(ENTRIES));
  });

  it('is exactly the ratified R13 list, in order', () => {
    expect(MCP_CLIENTS.meta.footerLinks.map((l) => l.label)).toEqual([
      'Claude custom connectors', 'Grok Build MCP docs', 'Cline MCP docs', 'Claude Code MCP docs',
      'Codex MCP docs', 'Kimi Code MCP docs', 'ZCode MCP docs', 'DeepSeek Harness', 'Z.ai MCP-call docs', 'DeepSeek Anthropic API',
    ]);
    expect(MCP_CLIENTS.meta.footerLinks.find((l) => l.label === 'Grok Build MCP docs')?.href).toBe('https://docs.grok.com/build/agents-window/mcp');
    expect(MCP_CLIENTS.meta.footerLinks.find((l) => l.label === 'Cline MCP docs')?.href).toBe('https://docs.cline.bot/mcp/mcp-overview');
  });

  it('every row carries a non-empty sourceLabel, and our own host never reaches the footer', () => {
    for (const e of ENTRIES) expect(e.sourceLabel?.trim(), e.slug).toBeTruthy();
    expect(MCP_CLIENTS.meta.footerLinks.some((l) => /algovault\.com/.test(l.href))).toBe(false);
  });

  it('a new row reaches the footer without anyone typing a link', () => {
    const extra = fixtureRow({ slug: 'newcomer', source: 'https://newcomer.example/mcp', sourceLabel: 'Newcomer docs' });
    expect(oracle([...ENTRIES, extra]).at(-1)).toEqual({ label: 'Newcomer docs', href: 'https://newcomer.example/mcp' });
  });
});

