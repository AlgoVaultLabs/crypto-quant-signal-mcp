/**
 * OPS-AUDIT-REMEDIATION-HIGH-W4 — the lists of skills and integrations on the public pages.
 *
 * scripts/build_skills_surfaces.mjs rebuilds them from the two manifests in algovault-skills, which it
 * reads as data. Held here:
 *   · the text it writes, against what the generator it replaces wrote for the same rows;
 *   · every rule that stops a bad row, a broken page or a lost entry, each on a broken copy;
 *   · its command line, run in a copy of the tree;
 *   · regenerate-landing.yml: no stored token, no foreign code, and its own shell on real git.
 *
 * The committed pages are never compared with the manifests here. Those live in the other repository,
 * and an edit there must not turn this suite red.
 *
 * SPAWN BUDGET DECLARED: the blocks that start a process carry `{ timeout }` in the OPTIONS ARG.
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import yaml from 'js-yaml';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { build, SKILLS_README, SURFACES } from '../../scripts/build_skills_surfaces.mjs';

const REPO = path.resolve(__dirname, '../..');
const KEPT_FILE = 'scripts/data/skills-surfaces-hand-kept.json';
const readRepo = (file: string) => readFileSync(path.join(REPO, file), 'utf8');

const TMP = realpathSync(mkdtempSync(path.join(tmpdir(), 'skills-surfaces-')));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));
// The tests that start a process block the worker. One macrotask turn per test lets it read vitest's RPC replies; without
// one for 60 s the run ends "Timeout calling onTaskUpdate" with every test green (measured in worktree-reclaim.test.ts).
afterEach(() => new Promise<void>((done) => { setImmediate(done); }));

// ── rows, and the pages the old generator made from them ────────────────────────────────────────

const SKILLS = [
  {
    slug: 'quick-btc-check', name: 'Quick BTC Check', difficulty: 'Beginner', tools: ['get_trade_signal'],
    description: 'The simplest possible call. Ask your agent for a single trade call.',
  },
  {
    slug: 'portfolio-scanner', name: 'Portfolio Scanner', difficulty: 'Advanced', tools: ['get_market_regime', 'scan_funding_arb'],
    description: 'Ranks five coins — skips those your agent can\'t act on. Runs before the open.',
  },
];
const INTEGRATIONS = [
  {
    slug: 'okx', name: 'OKX', package: '@okx_ai/okx-trade-mcp', package_version: '1.3.1', demo_flag: 'OKX_DEMO=true (or --demo CLI flag)',
    mirror_url_web: 'https://algovault.com/integrations/okx', demo_url: 'https://github.com/AlgoVaultLabs/algovault-skills/tree/main/examples/okx',
    status: 'LIVE', launch_date: '2026-03-15', tagline: 'Composite verdict + 83 OKX execution tools',
    recipes: ['multi-asset-regime-grid-bot', 'funding-arb-options-pair'],
  },
  {
    slug: 'gateio', name: 'Gate.io', package: 'gate-api', package_version: '7.2.100', demo_flag: 'GATEIO_TESTNET=true',
    mirror_url_web: 'https://algovault.com/integrations/gateio', demo_url: 'https://github.com/AlgoVaultLabs/algovault-skills/tree/main/examples/binance',
    status: 'LIVE', launch_date: '2026-03-03', tagline: 'Composite verdict + Gate.io futures testnet (SDK\'s default testnet host is stale)',
    recipes: ['size-in-contracts-not-coins'],
  },
];

/**
 * What `algovault-skills/scripts/build_landing.mjs` at 7d4f2a0e, its last version, wrote from the rows
 * above into pages that held `old` between the markers. Pasted from its run, never from the new one.
 */
const GOLDEN: Record<string, string> = {
  'landing/skills.html': `top
<!-- BUILD:SKILLS_GRID -->
      <a href="https://github.com/AlgoVaultLabs/algovault-skills/tree/main/skills/quick-btc-check?utm_source=skills_page&utm_medium=card&utm_campaign=skill-install-quick-btc-check"
         onclick="if(window.plausible)plausible('Skill Install Click',{props:{slug:'quick-btc-check',surface:'skills_page'}})"
         class="card-hover bg-navy-700 border border-line rounded-xl p-5 transition block">
        <div class="flex items-center gap-3 mb-2">
          <span class="text-mint-400 font-mono text-xs font-bold bg-mint-400/10 px-2 py-0.5 rounded">01</span>
          <h3 class="text-white font-semibold text-sm flex-1">Quick BTC Check</h3>
          <span class="text-[10px] px-2 py-0.5 rounded border bg-emerald-500/10 text-emerald-400 border-emerald-500/30">Beginner</span>
        </div>
        <p class="text-gray-400 text-xs mb-3">The simplest possible call. Ask your agent for a single trade call.</p>
        <div class="text-gray-600 text-[11px]">Tools: <code class="text-xs">get_trade_signal</code></div>
        <div class="mt-3 text-mint-400 text-xs">View Skill on GitHub &rarr;</div>
      </a>
      <a href="https://github.com/AlgoVaultLabs/algovault-skills/tree/main/skills/portfolio-scanner?utm_source=skills_page&utm_medium=card&utm_campaign=skill-install-portfolio-scanner"
         onclick="if(window.plausible)plausible('Skill Install Click',{props:{slug:'portfolio-scanner',surface:'skills_page'}})"
         class="card-hover bg-navy-700 border border-line rounded-xl p-5 transition block">
        <div class="flex items-center gap-3 mb-2">
          <span class="text-mint-400 font-mono text-xs font-bold bg-mint-400/10 px-2 py-0.5 rounded">02</span>
          <h3 class="text-white font-semibold text-sm flex-1">Portfolio Scanner</h3>
          <span class="text-[10px] px-2 py-0.5 rounded border bg-brass-500/10 text-brass-400 border-brass-500/30">Advanced</span>
        </div>
        <p class="text-gray-400 text-xs mb-3">Ranks five coins — skips those your agent can't act on. Runs before the open.</p>
        <div class="text-gray-600 text-[11px]">Tools: <code class="text-xs">get_market_regime</code> &middot; <code class="text-xs">scan_funding_arb</code></div>
        <div class="mt-3 text-mint-400 text-xs">View Skill on GitHub &rarr;</div>
      </a>
<!-- /BUILD:SKILLS_GRID -->
bottom
`,
  'landing/llms.txt': `top
<!-- BUILD:LLMS_INTEGRATIONS_LIST -->
- [OKX × AlgoVault](https://algovault.com/integrations/okx): Composite verdict + 83 OKX execution tools.
- [Gate.io × AlgoVault](https://algovault.com/integrations/gateio): Composite verdict + Gate.io futures testnet (SDK's default testnet host is stale).
<!-- /BUILD:LLMS_INTEGRATIONS_LIST -->
between
<!-- BUILD:LLMS_SKILLS_LIST -->
- [\`quick-btc-check\`](https://github.com/AlgoVaultLabs/algovault-skills/tree/main/skills/quick-btc-check) — Beginner. The simplest possible call.
- [\`portfolio-scanner\`](https://github.com/AlgoVaultLabs/algovault-skills/tree/main/skills/portfolio-scanner) — Advanced. Ranks five coins — skips those your agent can't act on.
<!-- /BUILD:LLMS_SKILLS_LIST -->
bottom
`,
  'landing/llms-full.txt': `top
<!-- BUILD:LLMS_FULL_INTEGRATIONS -->
### OKX × AlgoVault

- **Tutorial:** https://algovault.com/integrations/okx
- **Demo:** https://github.com/AlgoVaultLabs/algovault-skills/tree/main/examples/okx
- **Pairs with:** @okx_ai/okx-trade-mcp (1.3.1)
- **Demo execution:** OKX_DEMO=true (or --demo CLI flag)
- **Recipes:** multi asset regime grid bot / funding arb options pair.
- **Status:** LIVE · **Launched:** 2026-03-15

### Gate.io × AlgoVault

- **Tutorial:** https://algovault.com/integrations/gateio
- **Demo:** https://github.com/AlgoVaultLabs/algovault-skills/tree/main/examples/binance
- **Pairs with:** gate-api (7.2.100)
- **Demo execution:** GATEIO_TESTNET=true
- **Recipes:** size in contracts not coins.
- **Status:** LIVE · **Launched:** 2026-03-03
<!-- /BUILD:LLMS_FULL_INTEGRATIONS -->
between
<!-- BUILD:LLMS_FULL_SKILLS -->
01. **Quick BTC Check** (Beginner): The simplest possible call. Ask your agent for a single trade call.
02. **Portfolio Scanner** (Advanced): Ranks five coins — skips those your agent can't act on. Runs before the open.
<!-- /BUILD:LLMS_FULL_SKILLS -->
bottom
`,
  'README.md': `top
<!-- BUILD:README_INTEGRATIONS_TABLE -->
| # | Exchange | Tutorial | Demo | Mirror |
|---|---|---|---|---|
| 01 | OKX | [\`docs/integrations/okx.md\`](docs/integrations/okx.md) | [\`examples/okx/demo.mjs\`](examples/okx/demo.mjs) | [algovault.com/docs/integrations/okx](https://algovault.com/integrations/okx) |
| 02 | Gate.io | [\`docs/integrations/gateio.md\`](docs/integrations/gateio.md) | [\`examples/gateio/demo.mjs\`](examples/gateio/demo.mjs) | [algovault.com/docs/integrations/gateio](https://algovault.com/integrations/gateio) |
<!-- /BUILD:README_INTEGRATIONS_TABLE -->
between
<!-- BUILD:README_SKILLS_TABLE -->
| # | Slug | Name | Difficulty | Tools |
|---|---|---|---|---|
| 01 | [\`quick-btc-check\`](skills/quick-btc-check/SKILL.md) | Quick BTC Check | Beginner | \`get_trade_signal\` |
| 02 | [\`portfolio-scanner\`](skills/portfolio-scanner/SKILL.md) | Portfolio Scanner | Advanced | \`get_market_regime\`, \`scan_funding_arb\` |
<!-- /BUILD:README_SKILLS_TABLE -->
bottom
`,
};

type Row = Record<string, unknown>;
type Kept = { entries: Array<Record<string, unknown>>; readme_links: Record<string, string> };
type Pages = Record<string, string | undefined>;

const blank = (...names: string[]) => `top\n${names.map((n) => `<!-- BUILD:${n} -->\nold\n<!-- /BUILD:${n} -->\n`).join('between\n')}bottom\n`;
const EMPTY = Object.fromEntries(Object.entries(SURFACES as Record<string, string[]>).map(([file, names]) => [file, blank(...names)]));
const NONE: Kept = { entries: [], readme_links: {} };
/** One entry of our own on three pages, and one README link that differs from the manifest's. */
const KEPT: Kept = {
  entries: [{
    slug: 'own-page', why: 'ours',
    places: [
      { page: 'landing/llms.txt', region: 'LLMS_INTEGRATIONS_LIST', after: 'okx', text: ['- [Own Page × AlgoVault](https://algovault.com/integrations/own-page): ours.'] },
      { page: 'landing/llms-full.txt', region: 'LLMS_FULL_INTEGRATIONS', after: 'gateio', text: ['### Own Page × AlgoVault', '', '- **Tutorial:** https://algovault.com/integrations/own-page'] },
      { page: 'README.md', region: 'README_INTEGRATIONS_TABLE', after: 'okx', text: ['| {n} | Own Page | — | — | [own](https://algovault.com/integrations/own-page) |'] },
    ],
  }],
  readme_links: { okx: 'https://algovault.com/docs/integrations/okx' },
};

/** What a build says, and the pages as they would be after it. */
function rebuilt({ skills = SKILLS as Row[], integrations = INTEGRATIONS as Row[], kept = NONE, pages = GOLDEN as Pages, allow = [] as string[] } = {}) {
  const out = build({ skills, integrations, kept, pages, allow }) as { problems: string[]; report: string[]; changed: Record<string, string> };
  return { ...out, pages: { ...pages, ...out.changed } as Record<string, string> };
}
/** A page's lines that hold `text`. */
const linesWith = (page: string, text: string) => page.split('\n').filter((l) => l.includes(text));

describe('the lists', () => {
  it('are what the generator it replaces wrote, with nothing touched outside the markers', () => {
    expect(rebuilt({ pages: EMPTY })).toMatchObject({ problems: [], pages: GOLDEN });
    expect(rebuilt(), 'a second build').toMatchObject({ problems: [], changed: {} });
  });

  it('llms.txt shows five named skills, every other list shows all', () => {
    const { pages, problems } = rebuilt({ skills: [...SKILLS, { ...SKILLS[1], slug: 'hedging-advisor', name: 'Hedging Advisor' }] });
    expect(problems).toEqual([]);
    expect(pages['landing/llms.txt']).toBe(GOLDEN['landing/llms.txt']);
    for (const file of ['landing/skills.html', 'landing/llms-full.txt', 'README.md']) expect(linesWith(pages[file], 'Hedging Advisor'), file).toHaveLength(1);
  });

  it('merge our own entries after their neighbour, and count them', () => {
    const { pages, problems } = rebuilt({ kept: KEPT, pages: EMPTY });
    expect(problems).toEqual([]);
    expect(linesWith(pages['landing/llms.txt'], '/integrations/').map((l) => l.slice(0, 7))).toEqual(['- [OKX ', '- [Own ', '- [Gate']);
    expect(pages['landing/llms-full.txt']).toContain('**Launched:** 2026-03-03\n\n### Own Page × AlgoVault\n\n- **Tutorial:** https://algovault.com/integrations/own-page\n<!-- /BUILD');
    expect(linesWith(pages['README.md'], '/integrations/').map((l) => l.split(' | ').slice(0, 2).join(' '))).toEqual(['| 01 OKX', '| 02 Own Page', '| 03 Gate.io']);
  });

  it('a declared README link is used in the README table alone', () => {
    const { pages } = rebuilt({ kept: KEPT, pages: EMPTY });
    expect(pages['README.md']).toContain('[algovault.com/docs/integrations/okx](https://algovault.com/docs/integrations/okx) |');
    expect(pages['README.md']).toContain('[algovault.com/docs/integrations/gateio](https://algovault.com/integrations/gateio) |');
    expect(pages['landing/llms.txt'] + pages['landing/llms-full.txt']).not.toContain('/docs/integrations/');
  });

  it('the shipped file of our own entries fits: Binance Agent OS is on all three pages', () => {
    const kept = JSON.parse(readRepo(KEPT_FILE)) as Kept;
    const row = (slug: string) => ({ ...INTEGRATIONS[0], slug, name: slug, mirror_url_web: `https://algovault.com/integrations/${slug}` });
    const { pages, problems } = rebuilt({ kept, pages: EMPTY, integrations: [row('binance'), row('okx'), row('bybit'), row('bitget'), row('gateio')] });
    expect(problems).toEqual([]);
    for (const file of ['landing/llms.txt', 'landing/llms-full.txt', 'README.md']) expect(pages[file], file).toContain('https://algovault.com/integrations/binance-agent-os');
    // R-2: these four rows are published with the older address, which redirects.
    expect(linesWith(pages['README.md'], '](https://algovault.com/docs/integrations/').map((l) => l.split(' | ')[1])).toEqual(['binance', 'okx', 'bybit', 'bitget']);
  });

  it('text is escaped for the page it goes to', () => {
    const description = 'If 2 < 3 & <script>x</script> or "y" | `z` *w* [v](u) \\. End.';
    const { pages, problems } = rebuilt({ skills: [{ ...SKILLS[0], description }], pages: EMPTY });
    expect(problems).toEqual([]);
    expect(linesWith(pages['landing/skills.html'], 'If 2')[0].trim())
      .toBe('<p class="text-gray-400 text-xs mb-3">If 2 &lt; 3 &amp; &lt;script&gt;x&lt;/script&gt; or &quot;y&quot; | `z` *w* [v](u) \\. End.</p>');
    expect(linesWith(pages['landing/llms-full.txt'], 'If 2')[0])
      .toBe('01. **Quick BTC Check** (Beginner): If 2 \\< 3 & \\<script\\>x\\</script\\> or "y" \\| \\`z\\` \\*w\\* \\[v\\](u) \\\\. End.');
  });
});

describe('a row that breaks a rule stops the build', () => {
  it.each<[string, 'skills' | 'integrations', Row]>([
    ['markup in a name', 'skills', { name: '<script>alert(1)</script>' }],
    ['a quote in a name', 'integrations', { name: 'OK"X' }],
    ['an apostrophe in a name', 'skills', { name: 'Bob\'s Skill' }],
    ['a web address as a name', 'integrations', { name: 'www.evil.example' }],
    ['a blank name', 'skills', { name: ' ' }],
    ['an empty text', 'integrations', { tagline: '' }],
    ['a slug that leaves its folder', 'skills', { slug: '../../evil' }],
    ['a slug that closes a string', 'skills', { slug: 'x\',alert(1),\'' }],
    ['a line break in a text', 'skills', { description: 'One.\n<!-- /BUILD:SKILLS_GRID -->' }],
    ['an invisible character in a text', 'integrations', { tagline: 'Fine\u{E0041}' }],
    ['a link in a text', 'integrations', { tagline: 'See https://evil.example' }],
    ['an unknown difficulty', 'skills', { difficulty: 'Easy' }],
    ['markup in a tool name', 'skills', { tools: ['get_trade_signal', 'a</code>'] }],
    ['no tools', 'skills', { tools: [] }],
    ['a recipe that is not a slug', 'integrations', { recipes: ['a [b](https://evil.example)'] }],
    ['a page on another host', 'integrations', { mirror_url_web: 'https://evil.example/integrations/gateio' }],
    ['a host that starts like ours', 'integrations', { mirror_url_web: 'https://algovault.com.evil.example/integrations/gateio' }],
    ['our host as a user name', 'integrations', { mirror_url_web: 'https://algovault.com@evil.example/integrations/gateio' }],
    ['a page without https', 'integrations', { mirror_url_web: 'http://algovault.com/integrations/gateio' }],
    ['a link that closes its bracket', 'integrations', { mirror_url_web: 'https://algovault.com/x)[y](https://evil.example' }],
    ['a demo of another owner', 'integrations', { demo_url: 'https://github.com/evil/algovault-skills' }],
    ['a demo path that climbs to another owner', 'integrations', { demo_url: 'https://github.com/AlgoVaultLabs/../evil/repo' }],
    ['a missing field', 'integrations', { demo_flag: undefined }],
    ['a number for a text', 'integrations', { package_version: 7 }],
  ])('%s', (_what, kind, change) => {
    const rows = { skills: SKILLS as Row[], integrations: INTEGRATIONS as Row[] };
    const out = rebuilt({ ...rows, [kind]: [rows[kind][0], { ...rows[kind][1], ...change }], pages: EMPTY });
    expect(out.problems).toEqual([expect.stringContaining(`${kind}/manifest.json, entry 2: ${Object.keys(change)[0]} must be `)]);
    expect(out.changed).toEqual({});
  });

  it('a row that is not an object, and a slug that is there twice', () => {
    expect(rebuilt({ skills: [SKILLS[0], null as unknown as Row] }).problems).toEqual(['skills/manifest.json, entry 2 is not an object']);
    expect(rebuilt({ integrations: [...INTEGRATIONS, INTEGRATIONS[0]] }).problems).toEqual(['integrations/manifest.json, entry 3: okx is there twice']);
  });
});

describe('a page with a broken marker stops the build, and no page is written', () => {
  const OPEN = '<!-- BUILD:LLMS_SKILLS_LIST -->';
  const CLOSE = '<!-- /BUILD:LLMS_SKILLS_LIST -->';
  it.each<[string, (page: string) => string | undefined]>([
    ['the first marker is missing', (p) => p.replace(OPEN, '')],
    ['the last marker is missing', (p) => p.replace(CLOSE, '')],
    ['the first marker is there twice', (p) => `${p}${OPEN}\n`],
    ['the last marker is there twice', (p) => `${p}${CLOSE}\n`],
    ['the whole region is there twice', (p) => `${p}${OPEN}\nold\n${CLOSE}\n`],
    ['the markers are the wrong way round', (p) => p.replace(OPEN, '#').replace(CLOSE, OPEN).replace('#', CLOSE)],
    ['another list stands between them', (p) => p.replace(CLOSE, '').replace('bottom', `<!-- BUILD:OTHER -->\nx\n<!-- /BUILD:OTHER -->\n${CLOSE}`)],
  ])('%s', (_what, damage) => {
    const out = rebuilt({ pages: { ...EMPTY, 'landing/llms.txt': damage(EMPTY['landing/llms.txt']) } });
    expect(out.problems).toEqual([expect.stringMatching(/^landing\/llms\.txt: .*BUILD:LLMS_SKILLS_LIST/)]);
    expect(out.changed).toEqual({});
  });

  it('the page itself is missing', () => {
    const out = rebuilt({ pages: { ...EMPTY, 'landing/llms.txt': undefined } });
    expect(out.problems).toEqual(['landing/llms.txt: the page is missing']);
    expect(out.changed).toEqual({});
  });

  it('on the committed pages every marker stands once', () => {
    for (const [file, names] of Object.entries(SURFACES as Record<string, string[]>)) {
      const text = readRepo(file);
      for (const name of names) for (const marker of [`<!-- BUILD:${name} -->`, `<!-- /BUILD:${name} -->`]) expect(text.split(marker), `${file} ${marker}`).toHaveLength(2);
    }
  });
});

describe('an entry that is published today does not disappear by accident', () => {
  it('a skill that left the manifest stops the build, which says where it would be missing', () => {
    const out = rebuilt({ skills: SKILLS.slice(0, 1) });
    expect(out.changed).toEqual({});
    expect(out.problems).toHaveLength(1);
    expect(out.problems[0]).toMatch(/^portfolio-scanner .*landing\/skills\.html, landing\/llms\.txt, landing\/llms-full\.txt, README\.md/);
    expect(out.problems[0]).toContain('--allow-removal=portfolio-scanner');
    expect(out.problems[0]).toContain('-f allow_removal=portfolio-scanner');
  });

  it('naming it lets it go, everywhere; naming another one does not', () => {
    expect(rebuilt({ skills: SKILLS.slice(0, 1), allow: ['quick-btc-check'] }).problems).toHaveLength(1);
    const { pages, problems } = rebuilt({ skills: SKILLS.slice(0, 1), allow: ['portfolio-scanner'] });
    expect(problems).toEqual([]);
    expect(Object.values(pages).join('')).not.toMatch(/portfolio.scanner/i);
    expect(pages['landing/skills.html']).toContain('quick-btc-check');
  });

  it('an integration, and an entry of our own, are held the same way', () => {
    expect(rebuilt({ integrations: INTEGRATIONS.slice(0, 1) }).problems).toEqual([expect.stringMatching(/^gateio .*landing\/llms\.txt, landing\/llms-full\.txt, README\.md/)]);
    const { pages } = rebuilt({ kept: KEPT, pages: EMPTY });
    expect(rebuilt({ kept: { ...KEPT, entries: [] }, pages }).problems).toEqual([expect.stringMatching(/^own-page /)]);
  });

  it('so is a link of an entry that stays', () => {
    const link = INTEGRATIONS[1].demo_url;
    const integrations = [INTEGRATIONS[0], { ...INTEGRATIONS[1], demo_url: link.replace('binance', 'gateio') }];
    const out = rebuilt({ integrations });
    expect(out.problems).toEqual([expect.stringMatching(/^https:\/\/github\.com\/AlgoVaultLabs\/algovault-skills\/tree\/main\/examples\/binance .*landing\/llms-full\.txt/)]);
    for (const allow of [[link], ['gateio']]) expect(rebuilt({ integrations, allow }).problems, String(allow)).toEqual([]);
    // Two entries show it: one of their names does not speak for the other.
    const shared = [{ ...INTEGRATIONS[0], demo_url: link }, INTEGRATIONS[1]];
    const both = { integrations: shared.map((e) => ({ ...e, demo_url: `${link}-2` })), pages: rebuilt({ integrations: shared, pages: EMPTY }).pages };
    expect(rebuilt({ ...both, allow: ['gateio'] }).problems).toHaveLength(1);
    for (const allow of [[link], ['gateio', 'okx']]) expect(rebuilt({ ...both, allow }).problems, String(allow)).toEqual([]);
    // R-2: taking a declared README link away would change four published addresses.
    const { pages } = rebuilt({ kept: KEPT, pages: EMPTY });
    expect(rebuilt({ kept: { ...KEPT, readme_links: {} }, pages }).problems).toEqual([expect.stringMatching(/^https:\/\/algovault\.com\/docs\/integrations\/okx .*README\.md/)]);
  });

  it('a name that matches nothing is said, and stops nothing', () => {
    const out = rebuilt({ skills: SKILLS.slice(0, 1), allow: ['portfolio-scanner', 'long-gone'] });
    expect(out.problems).toEqual([]);
    expect(out.report.filter((l) => l.startsWith('nothing ')), 'about the other name alone').toEqual([expect.stringContaining('long-gone')]);
  });
});

describe('our own entries are checked against the lists they join', () => {
  const [entry] = KEPT.entries as Array<{ places: Row[] }>;
  const moved = (change: Row): Kept => ({ ...KEPT, entries: [{ ...entry, places: [{ ...entry.places[0], ...change }] }] as Kept['entries'] });
  it.each<[string, Kept, RegExp]>([
    ['its neighbour is gone', moved({ after: 'kraken' }), /own-page.*kraken/],
    ['it names a page that is not ours', moved({ page: 'landing/index.html' }), /own-page.*landing\/index\.html/],
    ['it names a list the page does not have', moved({ region: 'SKILLS_GRID' }), /own-page.*SKILLS_GRID/],
    ['the manifest has it now', { ...KEPT, entries: [{ ...entry, slug: 'okx' }] }, /okx.*integrations\/manifest\.json/],
  ])('%s', (_what, kept, says) => {
    const out = rebuilt({ kept, pages: EMPTY });
    expect(out.problems).toEqual([expect.stringMatching(says)]);
    expect(out.changed).toEqual({});
  });
});

describe('the command line', () => {
  const SCRIPT = 'scripts/build_skills_surfaces.mjs';
  const AT = ['--skills', 'algovault-skills'];

  /** A tree with the script, its pages and the other repository's checkout; no node_modules. */
  function tree({ pages = GOLDEN, skills = JSON.stringify(SKILLS) as string | null, integrations = JSON.stringify(INTEGRATIONS) as string | null } = {}) {
    const root = mkdtempSync(path.join(TMP, 'tree-'));
    const put = (file: string, text: string) => { mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); writeFileSync(path.join(root, file), text); };
    put(SCRIPT, readRepo(SCRIPT));
    put(KEPT_FILE, JSON.stringify(NONE));
    for (const [file, text] of Object.entries(pages)) put(file, text);
    if (skills !== null) put('algovault-skills/skills/manifest.json', skills);
    if (integrations !== null) put('algovault-skills/integrations/manifest.json', integrations);
    const run = (args: string[], from = root) => {
      const r = spawnSync(process.execPath, [path.join(from, SCRIPT), ...args], { cwd: root, encoding: 'utf8' });
      const lines = r.stdout.trimEnd().split('\n');
      expect(lines.filter((l) => l.startsWith('SKILLS_SURFACES_VERDICT=')), `one verdict, last: ${r.stdout}${r.stderr}`).toEqual([lines.at(-1)]);
      return { verdict: lines.at(-1)!.split('=')[1], status: r.status, said: lines.slice(0, -1).join('\n') };
    };
    return { root, put, run, read: () => Object.fromEntries(Object.keys(pages).map((f) => [f, readFileSync(path.join(root, f), 'utf8')])) };
  }

  it('--check writes nothing, a run writes, the next run has nothing to do', { timeout: 30_000 }, () => {
    const t = tree({ pages: EMPTY });
    expect(t.run([...AT, '--check'])).toMatchObject({ verdict: 'DRIFT', status: 1 });
    expect(t.read()).toEqual(EMPTY);
    expect(t.run(AT)).toMatchObject({ verdict: 'WRITTEN', status: 0 });
    expect(t.read()).toEqual(GOLDEN);
    expect(readdirSync(path.join(t.root, 'landing')).sort(), 'nothing left behind').toEqual(['llms-full.txt', 'llms.txt', 'skills.html']);
    expect(t.run(AT)).toMatchObject({ verdict: 'IN_SYNC', status: 0 });
    expect(t.run([...AT, '--check'])).toMatchObject({ verdict: 'IN_SYNC', status: 0 });
  });

  it('names the lines that differ, and no others', { timeout: 30_000 }, () => {
    const marker = '<!-- /BUILD:LLMS_SKILLS_LIST -->';
    const t = tree({ pages: { ...GOLDEN, 'landing/llms.txt': GOLDEN['landing/llms.txt'].replace(marker, `\n${marker}`) } });
    const blankLine = t.run([...AT, '--check']);
    expect(blankLine.verdict).toBe('DRIFT');
    expect(blankLine.said.split('\n').filter((l) => /^ *[-+] /.test(l)).map((l) => l.trim())).toEqual(['- (blank line)']);
    t.put('landing/llms.txt', GOLDEN['landing/llms.txt'].replace('Beginner', 'Easy'));
    const word = t.run([...AT, '--check']).said.split('\n').filter((l) => /^ *[-+] /.test(l)).map((l) => l.trim());
    expect(word).toEqual([expect.stringMatching(/^- - \[`quick-btc-check`\].*Easy/), expect.stringMatching(/^\+ - \[`quick-btc-check`\].*Beginner/)]);
  });

  it('one broken page: no page is written, and --check says so too', { timeout: 30_000 }, () => {
    const pages = { ...EMPTY, 'README.md': 'no markers\n' };
    const t = tree({ pages });
    for (const args of [AT, [...AT, '--check']]) expect(t.run(args)).toMatchObject({ verdict: 'FAIL', status: 1, said: expect.stringContaining('README.md') });
    expect(t.read()).toEqual(pages);
  });

  it.each<[string, Parameters<typeof tree>[0]]>([
    ['is missing', { integrations: null }],
    ['is not JSON', { skills: '[{"slug": "quick' }],
    ['is an empty list', { skills: '[]' }],
    ['is empty', { integrations: '' }],
    ['is not a list', { integrations: '{"okx": {}}' }],
  ])('a manifest that %s decides nothing', { timeout: 30_000 }, (_what, options) => {
    const t = tree({ pages: EMPTY, ...options });
    expect(t.run(AT)).toMatchObject({ verdict: 'INDETERMINATE', status: 3, said: expect.stringMatching(/(skills|integrations)\/manifest\.json/) });
    expect(t.read()).toEqual(EMPTY);
  });

  it.each<[string, string[]]>([
    ['no checkout is named', []],
    ['the checkout has no name', ['--skills=']],
    ['--check is misspelled', [...AT, '--chek']],
    ['a word is left over', [...AT, 'check']],
  ])('a wrong command writes nothing: %s', { timeout: 30_000 }, (_what, args) => {
    const t = tree({ pages: EMPTY });
    expect(t.run(args)).toMatchObject({ verdict: 'INDETERMINATE', status: 3 });
    expect(t.read()).toEqual(EMPTY);
  });

  it('--allow-removal takes a list, and an empty one as the workflow passes it', { timeout: 30_000 }, () => {
    const t = tree({ skills: JSON.stringify(SKILLS.slice(0, 1)), integrations: JSON.stringify(INTEGRATIONS.slice(0, 1)) });
    expect(t.run([...AT, '--allow-removal='])).toMatchObject({ verdict: 'FAIL' });
    expect(t.run([...AT, '--allow-removal=gateio'])).toMatchObject({ verdict: 'FAIL', said: expect.stringContaining('portfolio-scanner') });
    expect(t.read()).toEqual(GOLDEN);
    expect(t.run([...AT, '--allow-removal=gateio, portfolio-scanner'])).toMatchObject({ verdict: 'WRITTEN' });
    expect(Object.values(t.read()).join('')).not.toMatch(/gateio|portfolio-scanner/);
  });

  it('--skills-readme adds the two tables of the other repository', { timeout: 30_000 }, () => {
    const t = tree();
    t.put(SKILLS_README, EMPTY['README.md']);
    const theirs = () => readFileSync(path.join(t.root, SKILLS_README), 'utf8');
    expect(t.run(AT)).toMatchObject({ verdict: 'IN_SYNC' });
    expect(theirs(), 'not without the flag').toBe(EMPTY['README.md']);
    expect(t.run([...AT, '--skills-readme'])).toMatchObject({ verdict: 'WRITTEN' });
    expect(theirs()).toBe(GOLDEN['README.md']);
  });

  it('started through a linked folder it still reaches a verdict', { timeout: 30_000 }, () => {
    const t = tree();
    const link = `${t.root}-link`;
    expect(spawnSync('ln', ['-s', t.root, link]).status).toBe(0);
    expect(t.run(AT, link)).toMatchObject({ verdict: 'IN_SYNC' });
  });
});

// ── the workflow ────────────────────────────────────────────────────────────────────────────────

/** The environment without the git variables a hook would pass on, and without anyone's git config. */
const CLEAN_ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
} as NodeJS.ProcessEnv;
function git(cwd: string, ...args: string[]): string {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8', env: CLEAN_ENV });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

describe('regenerate-landing.yml', () => {
  interface Step { name?: string; id?: string; if?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, string>; run?: string }
  const text = readRepo('.github/workflows/regenerate-landing.yml');
  const flow = yaml.load(text) as Record<string, any>;
  const steps: Step[] = flow.jobs.regenerate.steps;
  const land = steps.find((s) => s.id === 'land')!;

  it('starts by hand alone, runs for main alone, and may write and start a deploy', () => {
    const on = flow.on ?? flow.true;
    expect(Object.keys(on)).toEqual(['workflow_dispatch']);
    expect(Object.keys(on.workflow_dispatch.inputs)).toEqual(['allow_removal']);
    expect(on.workflow_dispatch.inputs.allow_removal).toMatchObject({ type: 'string', default: '' });
    expect(flow.permissions).toEqual({ contents: 'write', actions: 'write' });
    expect(Object.keys(flow.jobs)).toEqual(['regenerate']);
    expect(flow.jobs.regenerate.if).toBe("github.ref == 'refs/heads/main'");
    expect(flow.jobs.regenerate.permissions).toBeUndefined();
  });

  it('uses no stored token: the run\'s own pushes, and only the last step is given it', () => {
    expect(text).not.toMatch(/secrets\s*[.[]/);
    expect(steps.filter((s) => s.with && 'token' in s.with)).toEqual([]);
    const last = steps.at(-1)!;
    expect(last).toMatchObject({ if: "steps.land.outputs.pushed == 'true'", run: 'node scripts/start-deploy.mjs', env: { GITHUB_TOKEN: '${{ github.token }}' } });
    expect(steps.filter((s) => JSON.stringify(s).includes('github.token'))).toEqual([last]);
  });

  it('takes two files from the other repository, keeps no login for it, and runs none of its code', () => {
    const [ours, theirs, ...more] = steps.filter((s) => s.uses?.startsWith('actions/checkout@'));
    expect(more).toEqual([]);
    expect(ours.with).toEqual({ ref: 'main', 'fetch-depth': 0 });
    expect(theirs.with).toMatchObject({ repository: 'AlgoVaultLabs/algovault-skills', ref: 'main', path: 'algovault-skills', 'persist-credentials': false, 'sparse-checkout-cone-mode': false });
    expect(String(theirs.with!['sparse-checkout']).trim().split('\n')).toEqual(['/skills/manifest.json', '/integrations/manifest.json']);
    expect(steps.filter((s) => s.uses)).toEqual([ours, theirs]);
    const scripts = steps.map((s) => s.run ?? '').join('\n').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    expect([...scripts.matchAll(/\bnode\s+(\S+)/g)].map((m) => m[1])).toEqual(['scripts/build_skills_surfaces.mjs', 'scripts/start-deploy.mjs']);
    expect(scripts).not.toMatch(/\b(npm|npx|yarn|pnpm|curl|wget|pip|docker)\b/);
  });

  /** What the build does in a test: the word it ends with, whether it dies after it, and who lands a commit meanwhile. */
  interface Build { say: string; dies?: boolean; theirs?: 'another page' | 'the same page' }
  const FAKE = `
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const { BUILD, RUNNER_TEMP, THEIRS } = process.env;
const { say, dies, theirs } = JSON.parse(BUILD);
writeFileSync(RUNNER_TEMP + '/args', JSON.stringify(process.argv.slice(2)));
if (say === 'WRITTEN') writeFileSync('landing/llms.txt', 'the new list\\n');
if (theirs) execFileSync('sh', [THEIRS, theirs === 'the same page' ? 'landing/llms.txt' : 'elsewhere.txt'], { stdio: 'pipe' });
console.log('SKILLS_SURFACES_VERDICT=' + say);
if (dies) process.exitCode = 137;
`;

  /** The `land` step's own shell, against a real remote. `races` pushes lose to someone else's commit. */
  function runLand(build: Build, { races = 0, refuse = false, allowRemoval = '' } = {}) {
    const dir = mkdtempSync(path.join(TMP, 'land-'));
    const at = (...p: string[]) => path.join(dir, ...p);
    const script = (file: string, body: string) => { writeFileSync(file, `#!/bin/sh\n${body}\n`); chmodSync(file, 0o755); };
    git(dir, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
    git(dir, 'clone', '-q', 'origin.git', 'other');
    for (const file of ['scripts/build_skills_surfaces.mjs', 'landing/llms.txt', 'landing/llms-full.txt', 'landing/skills.html', 'README.md']) {
      mkdirSync(path.dirname(at('other', file)), { recursive: true });
      writeFileSync(at('other', file), file.endsWith('.mjs') ? FAKE : 'old\n');
    }
    git(at('other'), 'checkout', '-qB', 'main');
    git(at('other'), 'add', '-A');
    git(at('other'), 'commit', '-qm', 'seed');
    git(at('other'), 'push', '-q', 'origin', 'main');
    git(dir, 'clone', '-q', 'origin.git', 'work');
    git(dir, 'init', '-q', 'work/algovault-skills');
    git(at('work/algovault-skills'), 'commit', '-q', '--allow-empty', '-m', 'manifests');
    mkdirSync(at('bin'));
    script(at('bin/sleep'), 'exit 0');
    // Someone else lands a commit that changes file $1.
    script(at('theirs.sh'), `unset $(git rev-parse --local-env-vars); cd "${at('other')}" && git fetch -q origin && git reset -q --hard origin/main && echo theirs >>"$1"
git add -A && git -c user.name=o -c user.email=o@example.com commit -qm theirs && git push -q origin HEAD:main`);
    writeFileSync(at('races'), String(races));
    script(at('work/.git/hooks/pre-push'), `n=$(cat "${at('races')}"); echo $((n - 1)) >"${at('races')}"; [ "$n" -le 0 ] || sh "${at('theirs.sh')}" elsewhere.txt`);
    if (refuse) script(at('origin.git/hooks/pre-receive'), 'echo "a rule says no"; exit 1');
    writeFileSync(at('step.sh'), land.run!);
    writeFileSync(at('out'), '');
    // `bash -e {0}`: what a runner gives a `run:` step without a `shell:`.
    const r = spawnSync('bash', ['-e', at('step.sh')], {
      cwd: at('work'), encoding: 'utf8',
      env: {
        ...CLEAN_ENV, PATH: `${at('bin')}:${process.env.PATH}`, RUNNER_TEMP: dir, GITHUB_OUTPUT: at('out'),
        ALLOW_REMOVAL: allowRemoval, BUILD: JSON.stringify(build), THEIRS: at('theirs.sh'),
      },
    });
    const main = (...args: string[]) => git(at('origin.git'), ...args);
    return {
      status: r.status, said: r.stdout + r.stderr, output: readFileSync(at('out'), 'utf8').trim(), dir,
      log: main('log', '--format=%s', 'main').split('\n'), author: main('log', '-1', '--format=%an <%ae>', 'main'), body: main('log', '-1', '--format=%b', 'main'),
      files: main('show', '--format=', '--name-only', 'main').split('\n'), list: main('show', 'main:landing/llms.txt'),
      tries: races - Number(readFileSync(at('races'), 'utf8')), args: JSON.parse(readFileSync(at('args'), 'utf8')) as string[],
      skillsSha: git(at('work/algovault-skills'), 'rev-parse', 'HEAD'),
    };
  }
  const SUBJECT = 'build(landing): regenerate the skills and integrations lists';

  it('lands one commit with the changed lists alone, and names the manifests\' commit', { timeout: 60_000 }, () => {
    const r = runLand({ say: 'WRITTEN' });
    expect(r, r.said).toMatchObject({ status: 0, output: 'pushed=true', log: [SUBJECT, 'seed'], author: 'AlgoVault CI <ci@algovault.com>', files: ['landing/llms.txt'], list: 'the new list', tries: 1 });
    expect(r.body).toContain(r.skillsSha);
  });

  it('nothing to rebuild: no commit, no deploy, and the run is green', { timeout: 60_000 }, () => {
    const r = runLand({ say: 'IN_SYNC' });
    expect(r, r.said).toMatchObject({ status: 0, output: '', log: ['seed'], tries: 0 });
  });

  it.each<[string, Build]>([
    ['a rule was broken', { say: 'FAIL', dies: true }],
    ['a manifest could not be read', { say: 'INDETERMINATE', dies: true }],
    ['it died after it printed the word', { say: 'WRITTEN', dies: true }],
    ['it ended with no word this step knows', { say: '' }],
    ['it only looked', { say: 'DRIFT' }],
  ])('pushes nothing and starts no deploy when %s', { timeout: 60_000 }, (_what, build) => {
    const r = runLand(build);
    expect(r, r.said).toMatchObject({ status: 1, output: '', log: ['seed'], tries: 0 });
    expect(r.said).toContain('::error::');
  });

  it('main moved during the build: the commit goes on top', { timeout: 60_000 }, () => {
    const r = runLand({ say: 'WRITTEN', theirs: 'another page' });
    expect(r, r.said).toMatchObject({ status: 0, output: 'pushed=true', log: [SUBJECT, 'theirs', 'seed'], list: 'the new list', tries: 1 });
  });

  it('someone changed the same list: stops, names the page, and their change stays', { timeout: 60_000 }, () => {
    const r = runLand({ say: 'WRITTEN', theirs: 'the same page' });
    expect(r, r.said).toMatchObject({ status: 1, output: '', log: ['theirs', 'seed'], list: 'old\ntheirs', tries: 0 });
    expect(r.said).toMatch(/Conflicted paths:\n\s+landing\/llms\.txt/);
  });

  it('a lost race is tried again; the third one ends the run', { timeout: 60_000 }, () => {
    const second = runLand({ say: 'WRITTEN' }, { races: 1 });
    expect(second, second.said).toMatchObject({ status: 0, output: 'pushed=true', log: [SUBJECT, 'theirs', 'seed'], tries: 2 });
    const never = runLand({ say: 'WRITTEN' }, { races: 9 });
    expect(never, never.said).toMatchObject({ status: 1, output: '', log: ['theirs', 'theirs', 'theirs', 'seed'], tries: 3 });
  });

  it('a push that a rule refuses is not tried again', { timeout: 60_000 }, () => {
    const r = runLand({ say: 'WRITTEN' }, { refuse: true });
    expect(r, r.said).toMatchObject({ status: 1, output: '', log: ['seed'], tries: 1 });
  });

  it('the run input reaches the build as one argument, never the shell', { timeout: 60_000 }, () => {
    expect(land.env).toEqual({ ALLOW_REMOVAL: '${{ inputs.allow_removal }}' });
    expect(land.run).not.toContain('${{');
    const allowRemoval = 'old-skill "; touch pwned; $(touch pwned) `touch pwned`';
    const r = runLand({ say: 'WRITTEN' }, { allowRemoval });
    expect(r.args).toEqual(['--skills', 'algovault-skills', `--allow-removal=${allowRemoval}`]);
    expect(existsSync(path.join(r.dir, 'work/pwned'))).toBe(false);
  });
});
