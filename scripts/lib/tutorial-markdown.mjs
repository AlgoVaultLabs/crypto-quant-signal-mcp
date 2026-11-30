// scripts/lib/tutorial-markdown.mjs — the ONE markdown-it configuration for integration tutorials.
//
// LANDING-MCP-CLIENTS-CLAIMS-W2.
//
// Two consumers read a tutorial's markdown and must agree on what a reader sees:
//   - scripts/render-integrations.mjs renders it to landing/integrations/<slug>.html;
//   - tests/unit/claim-evidence.test.ts (rule R15) checks that every live-evidenced claim of an
//     mcp-clients row is also in that row's tutorial.
// The options are not cosmetic: `typographer: true` rewrites straight quotes outside code, so a
// gate with its own MarkdownIt and different options could confirm text the page never shows.
// Import the instance; never construct a second one.

import MarkdownIt from 'markdown-it';

export const tutorialMarkdown = new MarkdownIt({ html: true, linkify: true, typographer: true });

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/**
 * Reader-visible text of a tutorial's markdown: rendered with the renderer's own instance, tags
 * replaced by spaces, entities decoded, whitespace collapsed. Same normaliser shape as
 * `collapseWhitespace` in src/lib/integrations-data/claim-evidence.ts, so a claim matches here
 * exactly when it matches the row text.
 * @param {string} markdown
 * @returns {string}
 */
export function tutorialReaderText(markdown) {
  return tutorialMarkdown
    .render(markdown)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, ent) => {
      if (ent[0] === '#') {
        const cp = ent[1] === 'x' || ent[1] === 'X' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
        return Number.isFinite(cp) ? String.fromCodePoint(cp) : whole;
      }
      return NAMED[ent.toLowerCase()] ?? whole;
    })
    .replace(/\s+/g, ' ')
    .trim();
}
