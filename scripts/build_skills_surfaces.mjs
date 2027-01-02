#!/usr/bin/env node
// @ts-check
/**
 * build_skills_surfaces.mjs — rebuilds the lists of skills and integrations on four public pages
 * (OPS-AUDIT-REMEDIATION-HIGH-W4).
 *
 * The rows live in another repository, algovault-skills: skills/manifest.json and
 * integrations/manifest.json. They are read here as data. No code from there runs, every row is checked
 * before it is used, and its text is escaped for the page it goes to. A list stands between
 * <!-- BUILD:NAME --> and <!-- /BUILD:NAME -->, and nothing outside the markers changes.
 *
 * Entries of our own that no manifest holds, and README links that differ from the manifest's, are
 * declared in scripts/data/skills-surfaces-hand-kept.json and merged in.
 *
 *   node scripts/build_skills_surfaces.mjs --skills <algovault-skills checkout>
 *        [--check] [--skills-readme] [--allow-removal=<slug or link>,…]
 *
 *   --check          write nothing, list what would change
 *   --skills-readme  the README.md of that checkout too: it carries the same two tables
 *   --allow-removal  what may disappear. An entry or a link that is published today and missing from the
 *                    new list is refused otherwise, so that a manifest cut short empties no page
 *
 * Every rule is checked on every page before the first write. The last line is
 * SKILLS_SURFACES_VERDICT=IN_SYNC|WRITTEN|DRIFT|FAIL|INDETERMINATE:
 *   IN_SYNC        the lists are what the manifests say
 *   WRITTEN        lists were out of date and are rebuilt
 *   DRIFT          lists are out of date; --check wrote nothing
 *   FAIL           a row, a marker or a missing entry breaks a rule; nothing was written
 *   INDETERMINATE  a manifest cannot be read or is empty, the command is wrong, or the run broke off
 * Exit: 0 IN_SYNC and WRITTEN · 1 DRIFT and FAIL · 3 INDETERMINATE. Read the token.
 *
 * Node's own modules only: the one caller, .github/workflows/regenerate-landing.yml, installs nothing.
 * Tests: tests/unit/skills-surfaces.test.ts.
 */
import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const KEPT_FILE = 'scripts/data/skills-surfaces-hand-kept.json';

/** The pages, and the lists each one carries. */
export const SURFACES = {
  'landing/skills.html': ['SKILLS_GRID'],
  'landing/llms.txt': ['LLMS_INTEGRATIONS_LIST', 'LLMS_SKILLS_LIST'],
  'landing/llms-full.txt': ['LLMS_FULL_INTEGRATIONS', 'LLMS_FULL_SKILLS'],
  'README.md': ['README_INTEGRATIONS_TABLE', 'README_SKILLS_TABLE'],
};
/** The other repository's README: the same two tables, written only with --skills-readme. */
export const SKILLS_README = 'algovault-skills/README.md';
const listsOn = (page) => (page === SKILLS_README ? SURFACES['README.md'] : SURFACES[page]);

// ── the rows ────────────────────────────────────────────────────────────────────────────────────

const BADGE = {
  Beginner: 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30',
  Intermediate: 'bg-blue-500/10 text-blue-400 border-blue-500/30',
  Advanced: 'bg-brass-500/10 text-brass-400 border-brass-500/30',
  Research: 'bg-purple-500/10 text-purple-400 border-purple-500/30',
  Expert: 'bg-rose-500/10 text-rose-400 border-rose-500/30',
};
const SLUG = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
/** One line, nothing invisible, and no web address: links come from the two link fields alone. */
const isText = (v) => typeof v === 'string' && v.trim() !== '' && !/[\p{C}\p{Zl}\p{Zp}]|:\/\/|www\./iu.test(v);
const matches = (re) => (v) => typeof v === 'string' && re.test(v);
const listOf = (re) => (v) => Array.isArray(v) && v.length > 0 && v.every(matches(re));
/** A link below `base`. The address must be in its normal form, so `..` cannot climb out of it. */
const linkBelow = (base) => (v) => typeof v === 'string' && v.startsWith(base)
  && /^[\w.~/-]+$/.test(v.slice(base.length)) && new URL(v).href === v;

const SLUG_RULE = [matches(SLUG), 'lower-case words joined by hyphens'];
const NAME_RULE = [(v) => isText(v) && /^[A-Za-z0-9 .+&/-]+$/.test(v), 'letters, digits, spaces and . + & / -'];
const TEXT_RULE = [isText, 'one line of text without a web address'];
/** What a printed field must be. A field that is not printed is not read. */
const RULES = {
  skills: {
    slug: SLUG_RULE, name: NAME_RULE, description: TEXT_RULE,
    difficulty: [(v) => Object.keys(BADGE).includes(v), `one of ${Object.keys(BADGE).join(', ')}`],
    tools: [listOf(/^[a-z0-9_]+$/), 'a list of tool names'],
  },
  integrations: {
    slug: SLUG_RULE, name: NAME_RULE, tagline: TEXT_RULE, package: TEXT_RULE, package_version: TEXT_RULE,
    demo_flag: TEXT_RULE, status: TEXT_RULE, launch_date: TEXT_RULE,
    recipes: [listOf(SLUG), 'a list of slugs'],
    mirror_url_web: [linkBelow('https://algovault.com/'), 'a link on https://algovault.com/'],
    demo_url: [linkBelow('https://github.com/AlgoVaultLabs/'), 'a link on https://github.com/AlgoVaultLabs/'],
  },
};

function rowProblems(kind, rows) {
  const seen = new Set();
  return rows.flatMap((row, i) => {
    const at = `${kind}/manifest.json, entry ${i + 1}`;
    if (typeof row !== 'object' || row === null) return [`${at} is not an object`];
    const broken = Object.entries(RULES[kind]).filter(([field, [ok]]) => !ok(row[field]))
      .map(([field, [, words]]) => `${at}: ${field} must be ${words}. It is ${JSON.stringify(row[field])?.slice(0, 80) ?? 'missing'}`);
    if (seen.has(row.slug)) broken.push(`${at}: ${row.slug} is there twice`);
    seen.add(row.slug);
    return broken;
  });
}

// ── the lists ───────────────────────────────────────────────────────────────────────────────────

/** For text between tags. An apostrophe is harmless there, and stays. */
const html = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const md = (s) => s.replace(/[\\`*[\]<>|]/g, '\\$&');

const SKILLS_TREE = 'https://github.com/AlgoVaultLabs/algovault-skills/tree/main/skills';
/** The skills that llms.txt shows; llms-full.txt has them all. */
const SAMPLES = ['quick-btc-check', 'portfolio-scanner', 'regime-aware-trading', 'full-3-tool-pipeline', 'multi-agent-war-room'];

/**
 * One list: the manifest it is made `from`, its lines before the first entry (`head`), what one `entry`
 * looks like and what stands between two (`gap`). `starts` finds the first line of an entry on the page
 * and `key` its slug, for the check that nothing published disappears.
 */
const LISTS = {
  SKILLS_GRID: {
    from: 'skills', starts: /^ {6}<a /, key: /\/skills\/([a-z0-9-]+)\?/,
    entry: (e, n) => `      <a href="${SKILLS_TREE}/${e.slug}?utm_source=skills_page&utm_medium=card&utm_campaign=skill-install-${e.slug}"
         onclick="if(window.plausible)plausible('Skill Install Click',{props:{slug:'${e.slug}',surface:'skills_page'}})"
         class="card-hover bg-navy-700 border border-line rounded-xl p-5 transition block">
        <div class="flex items-center gap-3 mb-2">
          <span class="text-mint-400 font-mono text-xs font-bold bg-mint-400/10 px-2 py-0.5 rounded">${n}</span>
          <h3 class="text-white font-semibold text-sm flex-1">${html(e.name)}</h3>
          <span class="text-[10px] px-2 py-0.5 rounded border ${BADGE[e.difficulty]}">${e.difficulty}</span>
        </div>
        <p class="text-gray-400 text-xs mb-3">${html(e.description)}</p>
        <div class="text-gray-600 text-[11px]">Tools: ${e.tools.map((t) => `<code class="text-xs">${t}</code>`).join(' &middot; ')}</div>
        <div class="mt-3 text-mint-400 text-xs">View Skill on GitHub &rarr;</div>
      </a>`,
  },
  LLMS_INTEGRATIONS_LIST: {
    from: 'integrations', starts: /^- /, key: /\/integrations\/([a-z0-9-]+)\)/,
    entry: (e) => `- [${md(e.name)} × AlgoVault](${e.mirror_url_web}): ${md(e.tagline)}.`,
  },
  LLMS_SKILLS_LIST: {
    from: 'skills', only: SAMPLES, starts: /^- /, key: /^- \[`([a-z0-9-]+)`\]/,
    entry: (e) => `- [\`${e.slug}\`](${SKILLS_TREE}/${e.slug}) — ${e.difficulty}. ${md(e.description.split('.')[0])}.`,
  },
  LLMS_FULL_INTEGRATIONS: {
    from: 'integrations', gap: '\n\n', starts: /^### /, key: /^- \*\*Tutorial:\*\* \S+\/([a-z0-9-]+)$/m,
    entry: (e) => `### ${md(e.name)} × AlgoVault

- **Tutorial:** ${e.mirror_url_web}
- **Demo:** ${e.demo_url}
- **Pairs with:** ${md(e.package)} (${md(e.package_version)})
- **Demo execution:** ${md(e.demo_flag)}
- **Recipes:** ${e.recipes.map((r) => r.replaceAll('-', ' ')).join(' / ')}.
- **Status:** ${md(e.status)} · **Launched:** ${md(e.launch_date)}`,
  },
  LLMS_FULL_SKILLS: {
    from: 'skills', starts: /^\d+\. /, key: /^\d+\. \*\*(.+?)\*\*/,
    entry: (e, n) => `${n}. **${md(e.name)}** (${e.difficulty}): ${md(e.description)}`,
  },
  README_INTEGRATIONS_TABLE: {
    from: 'integrations', starts: /^\| \d+ \|/, key: /\/([a-z0-9-]+)\) \|$/m,
    head: ['| # | Exchange | Tutorial | Demo | Mirror |', '|---|---|---|---|---|'],
    entry: (e, n, readmeLinks) => `| ${n} | ${md(e.name)} | [\`docs/integrations/${e.slug}.md\`](docs/integrations/${e.slug}.md) | [\`examples/${e.slug}/demo.mjs\`](examples/${e.slug}/demo.mjs) | [algovault.com/docs/integrations/${e.slug}](${readmeLinks.get(e.slug) ?? e.mirror_url_web}) |`,
  },
  README_SKILLS_TABLE: {
    from: 'skills', starts: /^\| \d+ \|/, key: /^\| \d+ \| \[`([a-z0-9-]+)`\]/,
    head: ['| # | Slug | Name | Difficulty | Tools |', '|---|---|---|---|---|'],
    entry: (e, n) => `| ${n} | [\`${e.slug}\`](skills/${e.slug}/SKILL.md) | ${md(e.name)} | ${e.difficulty} | ${e.tools.map((t) => `\`${t}\``).join(', ')} |`,
  },
};

/** The new text of one list on one page, our own entries included. */
function renderList(name, page, { rows, kept }) {
  const { from, only, head = [], gap = '\n', entry } = LISTS[name];
  const readmeLinks = new Map(Object.entries(kept.readme_links));
  const items = rows[from].filter((e) => !only || only.includes(e.slug)).map((e) => ({ slug: e.slug, text: (n) => entry(e, n, readmeLinks) }));
  for (const { slug, places } of kept.entries) {
    for (const { after, text } of places.filter((p) => p.page === page && p.region === name)) {
      items.splice(items.findIndex((i) => i.slug === after) + 1, 0, { slug, text: (n) => text.join('\n').replaceAll('{n}', n) });
    }
  }
  return [...head, items.map((item, i) => item.text(String(i + 1).padStart(2, '0'))).join(gap)].join('\n');
}

function keptProblems({ rows, kept }) {
  return kept.entries.flatMap(({ slug, places }) => {
    if (rows.integrations.some((e) => e.slug === slug)) return [`${slug} is in integrations/manifest.json now. Take it out of ${KEPT_FILE}`];
    return places.flatMap(({ page, region, after }) => {
      if (!SURFACES[page]?.includes(region)) return [`${slug} in ${KEPT_FILE}: ${page} has no list ${region}`];
      const beside = rows[LISTS[region].from].some((e) => e.slug === after);
      return beside ? [] : [`${slug} in ${KEPT_FILE} stands after ${after}, which is no longer in the list ${region}. Name another entry there`];
    });
  });
}

// ── what the page has now ───────────────────────────────────────────────────────────────────────

const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** A list cut into its entries, [slug, text]. What stands before the first one has the slug ''. */
function entriesIn(name, text) {
  const { starts, key } = LISTS[name];
  const parts = [[]];
  for (const line of text.split('\n')) {
    if (starts.test(line)) parts.push([line]);
    else parts[parts.length - 1].push(line);
  }
  return parts.map((lines, i) => {
    const entry = lines.join('\n');
    return [i && slugify(key.exec(entry)?.[1] ?? lines[0]) || '', entry];
  });
}

const linksIn = (text) => new Set([...text.matchAll(/\]\(([^)\s]+)\)|href="([^"]+)"|(https?:\/\/[^\s)<>"'`]+)/g)]
  .map(([, target, href, bare]) => target ?? href ?? bare.replace(/[.,;:]+$/, '')));

/** What `before` shows and `after` does not: [slug or link, the slug of its entry]. */
function lostFrom(name, before, after) {
  const slugs = new Set(entriesIn(name, after).map(([slug]) => slug));
  const links = linksIn(after);
  return entriesIn(name, before).flatMap(([slug, text]) => (slugs.has(slug)
    ? [...linksIn(text)].filter((link) => !links.has(link)).map((link) => [link, slug])
    : [[slug, slug]]));
}

/** The lines that differ, once what both share at the start and at the end is set aside. */
function changedLines(before, after) {
  const [a, b] = [before.split('\n'), after.split('\n')];
  let top = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top += 1;
  let end = 0;
  while (end < Math.min(a.length, b.length) - top && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  const show = (sign, lines) => lines.slice(top, lines.length - end).map((l) => `    ${sign} ${l || '(blank line)'}`);
  return [...show('-', a), ...show('+', b)];
}

const MAX_LINES = 40;

/**
 * Every page rebuilt from the rows. `pages` is {path: text}, undefined for a page that is not there.
 * `changed` holds the pages that differ, and is empty as soon as there is one problem.
 * @returns {{problems: string[], report: string[], changed: Record<string, string>}}
 */
export function build({ skills, integrations, kept, pages, allow = [] }) {
  const rows = { skills, integrations };
  const badRows = [...rowProblems('skills', skills), ...rowProblems('integrations', integrations)];
  const problems = badRows.length ? badRows : keptProblems({ rows, kept });
  if (problems.length) return { problems, report: [], changed: {} };

  const report = [];
  const changed = {};
  /** @type {Map<string, {pages: Set<string>, slugs: Set<string>}>} */
  const lost = new Map();
  for (const [page, text] of Object.entries(pages)) {
    if (text === undefined) {
      problems.push(`${page}: the page is missing`);
      continue;
    }
    let now = text;
    for (const name of listsOn(page)) {
      const [open, close] = [`<!-- BUILD:${name} -->`, `<!-- /BUILD:${name} -->`];
      const [start, stop] = [now.indexOf(open) + open.length, now.indexOf(close)];
      const before = now.slice(start, stop);
      if (now.split(open).length !== 2 || now.split(close).length !== 2 || stop < start || /<!-- \/?BUILD:/.test(before)) {
        problems.push(`${page}: ${open} and ${close} must stand there once each, in this order, with no other marker between them`);
        continue;
      }
      const list = renderList(name, page, { rows, kept });
      const after = `\n${list}\n`;
      for (const [what, slug] of lostFrom(name, before, after)) {
        const entry = lost.get(what) ?? { pages: new Set(), slugs: new Set() };
        entry.pages.add(page);
        entry.slugs.add(slug);
        lost.set(what, entry);
      }
      report.push(`${page}  ${name}  ${entriesIn(name, list).length - 1} entries${before === after ? '' : ', differs'}`);
      if (before !== after) {
        const lines = changedLines(before, after);
        report.push(...lines.slice(0, MAX_LINES), ...(lines.length > MAX_LINES ? [`    … and ${lines.length - MAX_LINES} more lines`] : []));
      }
      now = `${now.slice(0, start)}${after}${now.slice(stop)}`;
    }
    if (now !== text) changed[page] = now;
  }

  for (const name of allow) {
    if (![...lost].some(([what, { slugs }]) => what === name || slugs.has(name))) report.push(`nothing named ${name} would disappear, so there is nothing to allow`);
  }
  for (const [what, entry] of lost) {
    const where = [...entry.pages].join(', ');
    // By its own name, or by the name of every entry that showed it.
    if (allow.includes(what) || [...entry.slugs].every((slug) => allow.includes(slug))) report.push(`${what} goes from ${where}, as allowed`);
    else {
      problems.push(`${what} is published today and would disappear from ${where}. If that is meant, allow it:`
        + ` --allow-removal=${what} here, -f allow_removal=${what} when you start regenerate-landing.yml`);
    }
  }
  return { problems, report, changed: problems.length ? {} : changed };
}

// ── the command ─────────────────────────────────────────────────────────────────────────────────

const EXIT = { IN_SYNC: 0, WRITTEN: 0, DRIFT: 1, FAIL: 1, INDETERMINATE: 3 };

/** A manifest's rows. One that cannot be read, or is empty, says nothing about what the pages should show. */
function readRows(checkout, kind) {
  const file = `${kind}/manifest.json`;
  let rows;
  try {
    rows = JSON.parse(readFileSync(join(checkout, file), 'utf8'));
  } catch (e) {
    throw new Error(`${file} cannot be read (${/** @type {NodeJS.ErrnoException} */ (e).code ?? 'not JSON'})`);
  }
  if (!Array.isArray(rows) || !rows.length) throw new Error(`${file} is not a list with entries`);
  return rows;
}

/** @returns {{verdict: keyof typeof EXIT, lines: string[]}} */
function run(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { skills: { type: 'string' }, check: { type: 'boolean' }, 'skills-readme': { type: 'boolean' }, 'allow-removal': { type: 'string' } },
  });
  const checkout = values.skills;
  if (!checkout) throw new Error('name the algovault-skills checkout: --skills <folder>');
  const allow = (values['allow-removal'] ?? '').split(/[\s,]+/).filter(Boolean);

  const paths = Object.fromEntries(Object.keys(SURFACES).map((page) => [page, join(ROOT, page)]));
  if (values['skills-readme']) paths[SKILLS_README] = join(checkout, 'README.md');
  const { problems, report, changed } = build({
    skills: readRows(checkout, 'skills'),
    integrations: readRows(checkout, 'integrations'),
    kept: JSON.parse(readFileSync(join(ROOT, KEPT_FILE), 'utf8')),
    pages: Object.fromEntries(Object.entries(paths).map(([page, path]) => [page, existsSync(path) ? readFileSync(path, 'utf8') : undefined])),
    allow,
  });

  if (problems.length) return { verdict: 'FAIL', lines: [...report, ...problems, 'Nothing was written.'] };
  const writes = Object.entries(changed).map(([page, text]) => ({ path: paths[page], text }));
  if (!writes.length) return { verdict: 'IN_SYNC', lines: report };
  if (values.check) return { verdict: 'DRIFT', lines: report };
  // All pages to disk first, then into place: a full disk leaves no page half written.
  for (const { path, text } of writes) writeFileSync(`${path}.tmp`, text);
  for (const { path } of writes) renameSync(`${path}.tmp`, path);
  return { verdict: 'WRITTEN', lines: report };
}

function main() {
  let out;
  try {
    out = run(process.argv.slice(2));
  } catch (e) {
    out = { verdict: 'INDETERMINATE', lines: [e instanceof Error ? e.message : String(e)] };
  }
  console.log([...out.lines, `SKILLS_SURFACES_VERDICT=${out.verdict}`].join('\n'));
  process.exitCode = EXIT[out.verdict];
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main();
