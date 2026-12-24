/**
 * paid-channels-page: draw the vault page of the paid-channels report. (OPS-PAID-CHANNELS-REPORT-W1 CH2)
 *
 *   node ops/scripts/paid-channels-page.mjs --results <canary-results.jsonl> --out <page.md> [--now <time>]
 *
 * The newest record in full, then a row for each ISO week. It reads the vault's copy of the results file and writes
 * that one page: no network, no host. ops/scripts/monitoring-results-sync.sh runs it at the end of every sync.
 * It has no list of tools or channels: what a record names is what the page shows.
 *
 * The last line is `PAID_CHANNELS_PAGE_VERDICT=`:
 *   PASS           exit 0   the page shows a record that is less than 48 hours old
 *   FAIL           exit 1   the page could not be written
 *   INDETERMINATE  exit 3   no record, an older one, or no results file. The page says which, or is left as it was
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const DAY = 24 * 60 * 60_000;
const EXIT = { PASS: 0, FAIL: 1, INDETERMINATE: 3 };
/** The name of the site behind a rail. A new rail shows under its own. */
const CHANNELS = { 'base-usdc': 'Coinbase', 'op-gateway-usdc': 'Circle', 'xlayer-usdt0': 'okx.ai' };
const channel = (rail) => CHANNELS[rail] ?? rail;
const NO_ANSWER = 'no answer';

/** Our records in the results file, oldest first. The file holds the lines of every canary, in no certain order. */
function recordsIn(text) {
  return text.split('\n').flatMap((line) => {
    try {
      const { canary, metrics } = JSON.parse(line);
      return canary === 'paid-channels-report' && metrics.v === 1 ? [metrics] : [];
    } catch {
      return [];
    }
  }).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** The ISO week of a time, which belongs to the year that its Thursday is in. */
function isoWeek(at) {
  const thursday = new Date(at);
  thursday.setUTCDate(thursday.getUTCDate() + 4 - (thursday.getUTCDay() || 7));
  const year = thursday.getUTCFullYear();
  return `${year}-W${String(Math.floor((thursday - Date.UTC(year, 0, 1)) / DAY / 7) + 1).padStart(2, '0')}`;
}

const usd = (amount) => `$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
const paidCell = (calls, amount) => (calls === 0 ? '0' : `${calls} (${usd(amount)})`);
const time = (at) => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
/** A line of a list. Some of the words are another site's. */
const bullet = (text) => `- ${text.replace(/\s+/g, ' ')}`;
const row = (cells) => `| ${cells.join(' | ')} |`;
const table = (heads, rows) => [row(heads), row(heads.map(() => '---')), ...rows.map(row)];
const section = (title, lines) => [`## ${title}`, '', ...lines, ''];
const names = (...parts) => [...new Set(parts.flatMap((part) => Object.keys(part ?? {})))];

/** [our calls, our USD, calls from outside, USD from outside] of all the tools on a rail. */
const sumOf = (tools, span) => Object.values(tools).reduce((sum, windows) => sum.map((n, i) => n + windows[span][i]), [0, 0, 0, 0]);

function paidRows({ paid }) {
  const SPANS = ['d7', 'd30', 'all'];
  const cells = (sum) => [...SPANS.map((span) => paidCell(sum(span)[2], sum(span)[3])), ...SPANS.map((span) => paidCell(sum(span)[0], sum(span)[1]))];
  return Object.entries(paid).flatMap(([rail, tools]) => (tools === null ? [[channel(rail), NO_ANSWER, ...Array(6).fill('')]] : [
    [channel(rail), 'all tools', ...cells((span) => sumOf(tools, span))],
    ...Object.entries(tools).map(([tool, windows]) => ['', tool === 'unattributed' ? 'no tool named' : tool, ...cells((span) => windows[span])]),
  ]));
}

function listingRows({ coinbase, circle, okx }) {
  const cell = (site, tool, say) => (site === null ? NO_ANSWER : site[tool] ? say(site[tool]).filter(Boolean).join(', ') : '–');
  return names(coinbase, circle, okx).map((tool) => [
    tool,
    cell(coinbase, tool, (c) => [
      c.listed ? 'listed' : 'not listed',
      c.listed && (c.in_search ? 'in search' : 'not in search'),
      c.text === 'stale' && 'old text',
      c.listed && c.text === 'none' && 'no text',
      c.price_ok === false && 'wrong price',
      c.checker === 'refused' && 'refused by the checker',
      c.paid_days_ago !== null && `last paid ${c.paid_days_ago} days ago`,
    ]),
    cell(circle, tool, (c) => [c.listed ? 'listed' : 'not listed']),
    cell(okx, tool, (o) => [
      o.listed ? 'listed' : 'not listed',
      ...(o.differs ?? []).map((part) => `other ${part}`),
      // What a record held in place of `differs` before OPS-A2MCP-PAYMENT-PAGE-W1.
      o.price_ok === false && 'wrong price',
      o.missing?.length > 0 && `text leaves out ${o.missing.join(', ')}`,
    ]),
  ]);
}

function ledgerLine({ corrected, added, left }) {
  const more = Object.values(added).reduce((sum, n) => sum + n, 0);
  const now = left === null ? 'It was not compared with every channel.'
    : left.length === 0 ? 'The table says what the channels say.'
      : `The table still differs from ${left.map(({ rail, names: how }) => `${channel(rail)} (${how.join(', ')})`).join(' and ')}.`;
  return `Payments table: ${corrected} corrected and ${more} added by this run. ${now}`;
}

function weekRows(records) {
  const rails = names(...records.map((r) => r.paid));
  const weeks = Map.groupBy([...records].reverse(), (r) => isoWeek(r.at));
  const paidOn = (r, rail) => {
    if (!r.paid?.[rail]) return NO_ANSWER;
    const [ourCalls, ourUsd, calls, amount] = sumOf(r.paid[rail], 'd7');
    return `${paidCell(calls, amount)}${ourCalls > 0 ? `, ours ${paidCell(ourCalls, ourUsd)}` : ''}`;
  };
  const listedOn = (site) => {
    if (!site) return NO_ANSWER;
    const all = Object.values(site);
    return `${all.filter((listing) => listing.listed).length} of ${all.length}`;
  };
  return table(['Week', 'Reports', ...rails.map(channel), 'On Coinbase', 'On Circle', 'On okx.ai', 'To do'], [...weeks].map(([week, inIt]) => {
    const last = inIt.find((r) => r.paid) ?? inIt[0];
    const verdicts = Object.keys(EXIT).map((v) => [inIt.filter((r) => r.verdict === v).length, v]).filter(([n]) => n > 0);
    const okx = { review: 'in review', absent: 'no page' }[last.okx_state] ?? listedOn(last.okx);
    return [week, verdicts.map(([n, v]) => `${n} ${v}`).join(', '), ...rails.map((rail) => paidOn(last, rail)),
      listedOn(last.coinbase), listedOn(last.circle), okx, last.actions.length];
  }));
}

/** The page. Its bytes change with the record or, once that is two days old, with each day of its age. */
function draw(records, daysOld) {
  const top = ['# Paid channels', '', 'Drawn by `ops/scripts/paid-channels-page.mjs` at each results sync. An edit here does not last.', ''];
  const newest = records.at(-1);
  if (!newest) return [...top, 'No report yet.', ''].join('\n');
  const silent = newest.unread.length > 0 ? ` No answer from ${newest.unread.join(', ')}.` : '';
  const bothNames = ['get_trade_call', 'get_trade_signal'];
  const list = (lines) => (lines.length > 0 ? lines.map(bullet) : ['Nothing.']);
  return [
    ...top,
    ...(daysOld >= 2 ? [`**This report is ${daysOld} days old.** Either no newer one was made on signal-1, or none came here with a sync.`, ''] : []),
    `**${time(newest.at)}: ${newest.verdict}.**${silent}`, '',
    ...section('To do', list(newest.actions.map((a) => a.say || a.key))),
    ...(newest.paid ? [
      ...section('Not as it should be', list(newest.gaps)),
      ...section('Paid calls', [
        'Calls from outside with what they paid, then our own test calls.', '',
        ...table(['Channel', 'Tool', '7 days', '30 days', 'All', 'Ours, 7 days', 'Ours, 30 days', 'Ours, all'], paidRows(newest)), '',
        ledgerLine(newest.ledger),
      ]),
      ...section('Listings', [
        ...table(['Tool', 'Coinbase', 'Circle', 'okx.ai'], listingRows(newest)),
        ...(bothNames.every((name) => names(...Object.values(newest.paid), newest.coinbase, newest.circle, newest.okx).includes(name))
          ? ['', `${bothNames.join(' and ')} are two names of one tool.`] : []),
      ]),
    ] : []),
    ...section('By week', [
      'Each row shows the last full report of its week: paid calls in the 7 days before it, and how many tools each site listed.', '',
      ...weekRows(records),
    ]),
  ].join('\n');
}

function main() {
  const { values: { results, out, now } } = parseArgs({ options: { results: { type: 'string' }, out: { type: 'string' }, now: { type: 'string' } } });
  let text;
  try {
    text = readFileSync(results, 'utf8');
  } catch (err) {
    console.log(`  the results file cannot be read (${err.code ?? err.message}), so the page is left as it was`);
    return 'INDETERMINATE';
  }
  const records = recordsIn(text);
  const daysOld = records.length > 0 ? Math.floor((Date.parse(now ?? new Date().toISOString()) - Date.parse(records.at(-1).at)) / DAY) : null;
  const page = draw(records, daysOld);
  try {
    // The vault is a synced folder: a page that would be the same is not written again.
    if (!existsSync(out) || readFileSync(out, 'utf8') !== page) writeFileSync(out, page);
  } catch (err) {
    console.log(`  the page cannot be written: ${err.code ?? err.message}`);
    return 'FAIL';
  }
  console.log(records.length > 0 ? `  ${records.length} records, the newest of ${time(records.at(-1).at)}` : '  the results file holds no record of the report');
  return daysOld !== null && daysOld < 2 ? 'PASS' : 'INDETERMINATE';
}

let verdict = 'INDETERMINATE';
try {
  verdict = main();
} catch (err) {
  console.log(`  ${err.message}`);
}
console.log(`PAID_CHANNELS_PAGE_VERDICT=${verdict}`);
process.exitCode = EXIT[verdict];
