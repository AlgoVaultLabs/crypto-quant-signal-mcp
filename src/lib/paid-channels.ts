/**
 * EVERY WAY WE ARE PAID, AND EVERY SITE THAT LISTS US, IN ONE RECORD A DAY.
 * (OPS-PAID-CHANNELS-REPORT-W1 CH1)
 *
 * It counts what each payment channel says was paid, by tool and by who paid; corrects our payments table from
 * that; and reads what Coinbase, Circle and okx.ai show a buyer of each tool we sell. `judge` then says whether
 * the table is right, names each thing that is not as it should be, and picks the few a person must act on.
 *
 * NO LIST OF ITS OWN. The tools come from the registry, their prices, texts and payout addresses from our live
 * 402s, and what okx.ai should show from the records we submit there. A new tool, price, text or rail needs no
 * edit here.
 *
 * SILENCE IS NOT NEWS. A source that gives no answer is named in `unread`, its part of the record is null, and
 * what was up for it stays up. Nothing is called gone, or back, because we could not look.
 */
import { readFileSync } from 'node:fs';
import { getFeature } from './feature-registry.js';
import { A2MCP_PREFIX, okxA2mcpTools } from './okx-a2mcp-config.js';
import { okxListing, type OkxListing } from './okx-listing.js';
import { BAZAAR_ROUTES, X402_HTTP_BASE } from './x402-bazaar.js';
import {
  Endpoint, LIMITS, NoAnswer, SETTLING_MS, inPeriod, liveOffer, matchLedger, readAndCompare, reason, unreadRails,
  type Accept, type Correction, type Finding, type Limits, type Offer, type Reading, type Unread,
} from './x402-channel-record.js';
import {
  LEDGER_RAILS, RAIL_BASE_USDC, RAIL_OP_GATEWAY_USDC, TOOL_UNATTRIBUTED, railForRequirement,
} from './x402-idempotency-store.js';
import { isPublicPaidTool } from './x402-openapi.js';
import { isOperatorWallet } from './x402-operator-wallets.js';

const DAY = 24 * 60 * 60_000;

/** Our calls, our USD, calls from outside, USD from outside. */
type Sum = [number, number, number, number];
interface Windows { d7: Sum; d30: Sum; all: Sum }

/** `null` where there is nothing to judge: a price or a text needs a listing, and a payment has to have been made. */
interface CoinbaseListing {
  listed: boolean; in_search: boolean; text: 'same' | 'stale' | 'none'; price_ok: boolean | null;
  paid_days_ago: number | null; checker: 'valid' | 'refused';
}
/** `differs`: what is not as our record of the tool has it. Older records can name `text` too, or have `price_ok` and `missing` instead. */
interface OkxShown { listed: boolean; differs: Array<'name' | 'price'> | null }
type OkxState = 'listed' | 'review' | 'absent';

/** What a person is paged for. The key says which thing, never how many or how much, so that it holds still. */
export interface Action { key: string; say: string }

export interface PaidChannelsRecord {
  v: 1;
  at: string;
  verdict: 'PASS' | 'FAIL' | 'INDETERMINATE';
  /** The sources that gave no answer. What depends on one is null below. */
  unread: string[];
  /** By rail, then tool. A tool nobody paid for on a rail is not there. */
  paid: Record<string, Record<string, Windows> | null>;
  ledger: { corrected: number; added: Record<string, number>; left: Array<{ rail: string; names: string[] }> | null };
  coinbase: Record<string, CoinbaseListing> | null;
  circle: Record<string, { listed: boolean }> | null;
  okx_state: OkxState | null;
  okx: Record<string, OkxShown> | null;
  /** One line for each thing that is not as it should be. */
  gaps: string[];
  actions: Action[];
}

type Facts = Omit<PaidChannelsRecord, 'verdict' | 'unread' | 'gaps' | 'actions'>;

/** One run's reading, before it is judged. */
export interface Found {
  facts: Facts;
  silent: Unread[];
  /** Rows it would have written, had there not been too many. */
  held: number;
  /** Lines of the history that are no record. */
  badLines: number;
}

/** With more rows than this to write, something else is wrong, and a person looks first. */
const MOST_WRITES = 20;
/** Coinbase search leaves out a route that nobody paid for in this many days. */
const SEARCH_DAYS = 30;
const SEARCH_NOTICE_DAYS = 7;
/** Our agent on okx.ai. */
const AGENT = '3417';

// ───────────────────────────────────────────── the run ─────────────────────────────────────────────

/** `history` is a file of earlier records, oldest first; `told` hears of each row written. */
export interface Options { execute: boolean; history?: string; told?: (done: Correction) => void }

export async function paidChannelsReport({ execute, history: file, told }: Options, limits: Limits = LIMITS): Promise<PaidChannelsRecord> {
  const now = Date.now();
  const until = now - SETTLING_MS;
  const past = await answer(async () => readHistory(file));
  const [reading, sites] = await Promise.all([
    readAndCompare({ period: { until }, execute, most: MOST_WRITES, told }, limits), readSites(limits),
  ]);
  const silentRails = [...unreadRails(reading.records), ...reading.unread.map((u) => u.source)];
  const paid = namedPayments(reading, until)?.filter((p) => !silentRails.includes(p.rail));
  const daysSincePaid = (tool: string): number | null => {
    const last = paid?.filter((p) => p.rail === RAIL_BASE_USDC && p.tool === registryName(tool)).at(-1);
    return last ? Math.floor((now - last.at) / DAY) : null;
  };
  const ledger = ledgerPart(reading);
  const toWrite = reading.comparison?.findings.filter((f) => f.payment).length ?? 0;
  return judge({
    facts: {
      v: 1,
      at: new Date(now).toISOString(),
      paid: each([...LEDGER_RAILS], (rail) => (paid && !silentRails.includes(rail) ? byTool(paid.filter((p) => p.rail === rail), until) : null)),
      ledger,
      coinbase: sites.coinbase && each(Object.keys(sites.coinbase), (tool) => ({ ...sites.coinbase![tool]!, paid_days_ago: daysSincePaid(tool) })),
      circle: sites.circle,
      okx_state: sites.okx?.state ?? null,
      okx: sites.okx?.tools ?? null,
    },
    silent: [...reading.unread, ...sites.silent, ...silence([['history', past]])],
    held: execute && ledger.left && toWrite > MOST_WRITES ? toWrite : 0,
    badLines: past.said?.badLines ?? 0,
  }, past.said?.records ?? []);
}

type Answer<T> = { said: T; why?: undefined } | { said: null; why: string };
const answer = async <T>(work: () => Promise<T>): Promise<Answer<T>> => {
  try {
    return { said: await work() };
  } catch (err) {
    return { said: null, why: reason(err) };
  }
};

/** The ones that gave none, by name. */
const silence = (asked: Array<[source: string, given: Answer<unknown>]>): Unread[] =>
  asked.flatMap(([source, { why }]) => (why === undefined ? [] : [{ source, why }]));

const each = <T>(names: string[], value: (name: string) => T): Record<string, T> =>
  Object.fromEntries(names.map((name) => [name, value(name)]));

/** The one name of a tool that has two. */
const registryName = (tool: string): string => getFeature(tool)?.name ?? tool;

function readHistory(file: string | undefined): { records: PaidChannelsRecord[]; badLines: number } {
  let text = '';
  try {
    if (file !== undefined) text = readFileSync(file, 'utf8');
  } catch {
    throw new NoAnswer('the file cannot be opened');
  }
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  const records = lines.flatMap((line): PaidChannelsRecord[] => {
    try {
      const record = JSON.parse(line);
      return record?.v === 1 && Array.isArray(record.actions) ? [record] : [];
    } catch {
      return [];
    }
  });
  if (lines.length > 0 && records.length === 0) throw new NoAnswer('it holds no record');
  return { records, badLines: lines.length - records.length };
}

// ───────────────────────────────────────────── the money ─────────────────────────────────────────────

interface Paid { rail: string; tool: string; at: number; amount: bigint; ours: boolean }

/** Every payment old enough to judge, oldest first, with the tool our table says it bought. Null: the table was not read. */
function namedPayments({ payments, rows }: Reading, until: number): Paid[] | null {
  if (!rows) return null;
  const matched = matchLedger(payments, rows);
  return payments.filter((p) => inPeriod(p.paidAt.getTime(), { until })).map((p) => ({
    rail: p.rail, at: p.paidAt.getTime(), amount: p.amount, ours: isOperatorWallet(p.payer),
    tool: registryName(matched.get(p)?.tool || TOOL_UNATTRIBUTED),
  }));
}

function byTool(paid: Paid[], until: number): Record<string, Windows> {
  const usd = (some: Paid[]): number => Number(some.reduce((sum, p) => sum + p.amount, 0n)) / 1e6;
  return each([...new Set(paid.map((p) => p.tool))].sort(), (tool) => {
    const last = (days: number): Sum => {
      const inside = paid.filter((p) => p.tool === tool && p.at >= until - days * DAY);
      const [ours, outside] = [inside.filter((p) => p.ours), inside.filter((p) => !p.ours)];
      return [ours.length, usd(ours), outside.length, usd(outside)];
    };
    return { d7: last(7), d30: last(30), all: last(Infinity) };
  });
}

/** A comparison counts only when every channel and the table were read: a payment we missed can explain any row. */
function ledgerPart({ comparison, corrections, unread }: Reading): PaidChannelsRecord['ledger'] {
  const written = corrections.filter((c) => !c.failed).map((c) => c.finding);
  const added = written.filter((f) => !f.row);
  const railOf = (f: Finding): string => f.payment?.rail ?? f.row!.rail;
  const byRail = <T>(findings: Finding[], value: (some: Finding[]) => T): Array<[string, T]> =>
    [...new Set(findings.map(railOf))].sort().map((rail) => [rail, value(findings.filter((f) => railOf(f) === rail))]);
  return {
    corrected: written.length - added.length,
    added: Object.fromEntries(byRail(added, (some) => some.length)),
    left: unread.length > 0 ? null : byRail(comparison?.findings ?? [], (some) => [...new Set(some.flatMap((f) => f.names))])
      .map(([rail, names]) => ({ rail, names })),
  };
}

// ───────────────────────────────────────────── the sites ─────────────────────────────────────────────

/**
 * Our own 402s first: they say what a listing should show, and under which address to look for it. okx.ai is held to
 * our records instead, so of the 402s it calls we only see whether they answer.
 */
async function readSites(limits: Limits) {
  const sold = Object.keys(BAZAAR_ROUTES).filter(isPublicPaidTool);
  const [x402, a2mcp] = await Promise.all([
    answer(() => ourOffers('/x402', sold, limits)), answer(() => ourOffers(A2MCP_PREFIX, okxA2mcpTools(), limits)),
  ]);
  const offers = (): Offers => {
    if (x402.said === null) throw new NoAnswer('our own 402s gave none, and they say what to look for');
    return x402.said;
  };
  const [coinbase, circle, okx] = await Promise.all([
    answer(async () => readCoinbase(offers(), limits)),
    answer(async () => readCircle(offers(), limits)),
    answer(() => readOkx(limits)),
  ]);
  return {
    coinbase: coinbase.said, circle: circle.said, okx: okx.said,
    silent: silence([['our 402', x402], ['our 402', a2mcp], ['coinbase', coinbase], ['circle', circle], ['okx', okx]]),
  };
}

type Offers = Map<string, Offer>;

async function ourOffers(mount: string, tools: string[], limits: Limits): Promise<Offers> {
  const site = new Endpoint(X402_HTTP_BASE, limits);
  return new Map(await Promise.all(tools.map(async (tool) => [tool, await liveOffer(site, `${mount}/${tool}`)] as const)));
}

const onRail = (accepts: Accept[] | undefined, rail: string): Accept | undefined => accepts?.find((a) => railForRequirement(a) === rail);

/** The addresses our 402s are paid at on a rail: one, unless some day a tool has its own. */
function payTos(offers: Offers, rail: string): string[] {
  const all = new Set([...offers.values()].flatMap((offer) => onRail(offer.accepts, rail)?.payTo ?? []));
  if (all.size === 0) throw new NoAnswer(`our 402s offer nothing on ${rail}`);
  return [...all];
}

const json = async <T>(res: Response): Promise<T> => {
  if (!res.ok) throw new NoAnswer(`HTTP ${res.status}`);
  return await res.json() as T;
};

/** What a site lists. One cut short can prove that we are on it, never that we are not. */
interface List<T> { items: T[]; cut: boolean }

/** Whatever else a site makes of an address, its host and path are ours. */
const place = (url: unknown): string => (typeof url === 'string' && URL.canParse(url) ? `${new URL(url).host}${new URL(url).pathname}` : '');

function find<T>({ items, cut }: List<T>, url: string, urlOf: (item: T) => unknown): T | undefined {
  const found = items.find((item) => place(urlOf(item)) === place(url));
  if (!found && cut) throw new NoAnswer(`its list was cut short, and ${place(url)} is not in the part it gave`);
  return found;
}

interface Resource { resource?: string; description?: string; accepts?: Accept[] }
interface ResourcePage { resources?: Resource[]; items?: Resource[]; pagination?: { total?: number }; partialResults?: boolean }

const resources = (api: Endpoint, path: string, query: string): Promise<List<Resource>> =>
  api.ask(path, `${api.url}/${path}?${query}`, {}, async (res) => {
    const page = await json<ResourcePage>(res);
    const items = page.resources ?? page.items;
    if (!Array.isArray(items)) throw new NoAnswer('no list');
    return { items, cut: page.partialResults === true || (page.pagination?.total ?? 0) > items.length };
  });

/** A list for each of our addresses, as one. */
async function listsFor(addresses: string[], list: (payTo: string) => Promise<List<Resource>>): Promise<List<Resource>> {
  const all = await Promise.all(addresses.map(list));
  return { items: all.flatMap((l) => l.items), cut: all.some((l) => l.cut) };
}

async function readCoinbase(offers: Offers, limits: Limits): Promise<Record<string, Omit<CoinbaseListing, 'paid_days_ago'>>> {
  const api = new Endpoint('https://api.cdp.coinbase.com/platform/v2/x402', limits);
  const ours = payTos(offers, RAIL_BASE_USDC);
  const tools = [...offers.keys()];
  const [listed, found, valid] = await Promise.all([
    listsFor(ours, (payTo) => resources(api, 'discovery/merchant', `payTo=${payTo}&limit=100`)),
    listsFor(ours, (payTo) => resources(api, 'discovery/search', `payTo=${payTo}&limit=20`)),
    Promise.all(tools.map((tool) => api.ask('validate', `${api.url}/validate`, {
      method: 'POST', body: JSON.stringify({ resource: `${X402_HTTP_BASE}/x402/${tool}`, method: 'POST' }),
    }, async (res) => {
      const said = (await json<{ valid?: unknown }>(res)).valid;
      if (typeof said !== 'boolean') throw new NoAnswer('neither valid nor refused');
      return said;
    }))),
  ]);
  return each(tools, (tool) => {
    const url = `${X402_HTTP_BASE}/x402/${tool}`;
    const live = offers.get(tool)!;
    const asked = onRail(live.accepts, RAIL_BASE_USDC)?.amount;
    const listing = find(listed, url, (item) => item.resource);
    return {
      listed: listing !== undefined,
      in_search: find(found, url, (item) => item.resource) !== undefined,
      text: !listing?.description ? 'none' : listing.description === live.resource?.description ? 'same' : 'stale',
      price_ok: listing ? onRail(listing.accepts, RAIL_BASE_USDC)?.amount === asked : null,
      checker: valid[tools.indexOf(tool)] ? 'valid' : 'refused',
    };
  });
}

async function readCircle(offers: Offers, limits: Limits): Promise<Record<string, { listed: boolean }>> {
  const api = new Endpoint('https://api.circle.com/v2/x402', limits);
  const list = (query: string) => resources(api, 'discovery/resources', `limit=100${query}`);
  const listed = await listsFor(payTos(offers, RAIL_OP_GATEWAY_USDC), (payTo) => list(`&payTo=${payTo}`));
  // An empty list is what it gives for a seller it does not have, and what it would give for everybody if it were broken.
  if (listed.items.length === 0 && (await list('')).items.length === 0) throw new NoAnswer(`${api.host} lists nobody at all`);
  return each([...offers.keys()], (tool) => ({
    listed: find(listed, `${X402_HTTP_BASE}/x402/${tool}`, (item) => item.resource) !== undefined,
  }));
}

interface Service { endpoint?: string; name?: string; price?: string }

interface Agent { state: OkxState; services?: List<Service> }

async function readOkx(limits: Limits): Promise<{ state: OkxState; tools: Record<string, OkxShown> }> {
  const site = new Endpoint('https://www.okx.ai', limits);
  const { state, services } = await site.ask(`agents/${AGENT}`, `${site.url}/agents/${AGENT}`, {}, async (res): Promise<Agent> => {
    if (res.status === 404) return { state: 'absent' };
    if (!res.ok) throw new NoAnswer(`HTTP ${res.status}`);
    return agentOn(await res.text());
  });
  return {
    state,
    tools: each(okxA2mcpTools(), (tool) => {
      const service = services && find(services, `${X402_HTTP_BASE}${A2MCP_PREFIX}/${tool}`, (item) => item.endpoint);
      const ours = okxListing(tool);
      return { listed: service !== undefined, differs: service && ours ? differing(service, ours) : null };
    }),
  };
}

/** What a service on okx.ai shows otherwise than our record. Its description is left out: the page tells that in OKX's own words. */
function differing(shown: Service, ours: OkxListing): NonNullable<OkxShown['differs']> {
  const words = (text: string | undefined): string => String(text ?? '').replace(/\s+/g, ' ').trim();
  const usd = (price: string | undefined): number => Math.round(Number(price) * 1e6);
  const same = {
    name: words(shown.name) === words(ours.serviceName),
    price: usd(shown.price) === usd(ours.fee),
  };
  return (['name', 'price'] as const).filter((part) => !same[part]);
}

/** Our agent on its page, which a script draws later from data the page carries: JSON inside a quoted string. */
function agentOn(html: string): Agent {
  const quoted = [...html.matchAll(/<script[^>]*\sdata-okfe-hydration-state[^>]*>([\s\S]*?)<\/script>/g)]
    .flatMap(([, script]) => script!.match(/"[^"\\]*(?:\\[\s\S][^"\\]*)*"/g) ?? []).find((text) => text.includes('AgentDetailPage'));
  if (quoted) {
    // The sellers' texts can hold line breaks and tabs as they are, which JSON forbids. A space does as well.
    const parse = (text: string) => JSON.parse(text.replace(/[\u0000-\u001f]/g, ' '));
    const { AgentDetailPage: agent, AgentDetailPageErrorCode: code } = parse(parse(quoted)).appContext.initialProps;
    if (String(agent?.overview?.agentId) === AGENT) {
      return { state: 'listed', services: { items: agent.services.list, cut: agent.services.total > agent.services.list.length } };
    }
    if (Number(code) === 404) return { state: 'absent' };
    if (Number(code) === 804) return { state: 'review' };
  }
  if (/This ASP is under review/i.test(html)) return { state: 'review' };
  throw new NoAnswer(`no record of agent ${AGENT}`);
}

// ─────────────────────────────────────────── the judgement ───────────────────────────────────────────

/** `review`: okx.ai is looking at us, so a tool that is not there is not gone. Undefined: we could not look. */
type Seen = boolean | 'review' | undefined;

/** There once, and not in the last two readings. A page that is up needs no second one: it stays until the thing is back. */
const isGone = (seen: Seen[], up: boolean): boolean => {
  const [now, before, ...earlier] = seen.filter((s) => s !== undefined).reverse();
  return now === false && (up || (before === false && earlier.includes(true)));
};

/** Verdict, gaps and pages for one reading, given the records before it. Pure. */
export function judge({ facts, silent, held, badLines }: Found, history: PaidChannelsRecord[]): PaidChannelsRecord {
  const unread = [...new Set(silent.map((s) => s.source))];
  const { left } = facts.ledger;
  const record: PaidChannelsRecord = {
    v: 1, at: facts.at, verdict: left?.length ? 'FAIL' : unread.length > 0 ? 'INDETERMINATE' : 'PASS', unread,
    paid: facts.paid, ledger: facts.ledger, coinbase: facts.coinbase, circle: facts.circle, okx_state: facts.okx_state, okx: facts.okx,
    gaps: [], actions: actionsFor(facts, history),
  };
  record.gaps = [
    ...silent.map(({ source, why }) => `No answer from ${source}: ${plain(why)}.`),
    ...(left?.map(({ rail, names }) => `The payments table and ${rail} differ: ${names.join(', ')}.`)
      ?? ['The payments table was not compared with the channels.']),
    ...(held > 0 ? [`${held} rows to write is more than the ${MOST_WRITES} a run may write, so it wrote none.`] : []),
    ...listingGaps(facts),
    ...(badLines > 0 ? [`The history holds ${badLines} ${badLines === 1 ? 'line that is' : 'lines that are'} no record.`] : []),
  ];
  return fitted(record);
}

/** Someone else's words can hold an address, and have no length of their own. */
const plain = (text: string): string => text.replace(/0x[0-9a-f]{40,}/gi, 'an address').slice(0, 200);

/**
 * A line of the shared results file holds 8,192 bytes, its envelope included. Words give way to that, the last ones
 * first: the gaps, then what the pages say. A figure, a listing or a key never does.
 */
const MAX_BYTES = 7500;
function fitted(whole: PaidChannelsRecord): PaidChannelsRecord {
  const { gaps, actions } = whole;
  let record = whole;
  for (let cut = 1; cut <= gaps.length + actions.length && Buffer.byteLength(JSON.stringify(record)) > MAX_BYTES; cut++) {
    const shown = Math.max(gaps.length - cut, 0);
    record = {
      ...whole,
      gaps: [...gaps.slice(0, shown), `And ${gaps.length - shown} more.`],
      actions: actions.map((a, i) => (i < gaps.length + actions.length - cut ? a : { ...a, say: '' })),
    };
  }
  return record;
}

function listingGaps({ paid, coinbase, circle, okx_state, okx }: Facts): string[] {
  /** One line for all the tools it holds for. */
  const line = <T>(site: Record<string, T> | null, start: string, wrong: (listing: T) => boolean, more: (listing: T) => string = () => '') => {
    const tools = Object.entries(site ?? {}).filter(([, listing]) => wrong(listing)).map(([tool, listing]) => `${tool}${more(listing)}`);
    return tools.length > 0 ? [`${start} ${tools.join(', ')}.`] : [];
  };
  const lastPaid = ({ paid_days_ago: days }: CoinbaseListing): string => {
    if (paid[RAIL_BASE_USDC] === null) return '';
    return days === null ? ' (never paid)' : ` (last paid ${days} days ago)`;
  };
  const okxGaps = {
    absent: [`okx.ai has no page for agent ${AGENT}.`],
    review: [`okx.ai is reviewing agent ${AGENT}, and lists none of its tools meanwhile.`],
    listed: [
      ...line(okx, 'okx.ai does not list', (o) => !o.listed),
      ...line(okx, 'okx.ai differs from our record of', (o) => (o.differs?.length ?? 0) > 0, (o) => ` (${o.differs!.join(', ')})`),
    ],
  };
  return [
    ...line(coinbase, 'Coinbase does not list', (c) => !c.listed),
    ...line(coinbase, 'Coinbase search leaves out', (c) => c.listed && !c.in_search, lastPaid),
    ...line(coinbase, `Coinbase search drops a tool after ${SEARCH_DAYS} days without a payment. Soon:`, (c) => (
      c.in_search && (c.paid_days_ago ?? 0) >= SEARCH_DAYS - SEARCH_NOTICE_DAYS), lastPaid),
    ...line(coinbase, 'Coinbase shows an old text for', (c) => c.text === 'stale'),
    ...line(coinbase, 'Coinbase shows no text for', (c) => c.listed && c.text === 'none'),
    ...line(coinbase, 'Coinbase shows a wrong price for', (c) => c.price_ok === false),
    ...line(coinbase, 'The checker at Coinbase refuses', (c) => c.checker === 'refused'),
    ...line(circle, 'Circle does not list', (c) => !c.listed),
    ...(okx_state ? okxGaps[okx_state] : []),
  ];
}

/** One page for each name. Of several of a kind only the first says what to do: it is the same for all. */
const pages = (what: string, names: string[], say: (name: string) => string): Action[] =>
  names.map((name, i) => ({ key: `${what}:${name}`, say: i === 0 ? say(name) : `The same for ${name}.` }));

/** What a person has to act on, money first. A source that gave no answer keeps what it had up in the last record. */
function actionsFor(facts: Facts, history: PaidChannelsRecord[]): Action[] {
  const { ledger, coinbase, circle, okx } = facts;
  const before = history.at(-1)?.actions ?? [];
  const kept = (part: number, source: string): Action[] => before.filter((a) => a.key.split(':')[part] === source);
  // A record the wrapper wrote for a run that gave none has few of these parts.
  const records: Array<Partial<Facts>> = [...history, facts];
  const gone = (what: string, site: object, seen: (r: Partial<Facts>, tool: string) => Seen, say: (tool: string) => string): Action[] => {
    const isUp = (tool: string) => before.some((a) => a.key === `${what}:${tool}`);
    return pages(what, Object.keys(site).filter((tool) => isGone(records.map((r) => seen(r, tool)), isUp(tool))), say);
  };
  const lastWeek = records.filter((r) => Date.parse(r.at!) > Date.parse(facts.at) - 7 * DAY);
  const added = new Set(lastWeek.flatMap((r) => Object.keys(r.ledger?.added ?? {})));

  return [
    ...(ledger.left ? pages('ledger', ledger.left.map((d) => d.rail),
      (rail) => `The payments table and ${rail} still differ. Run x402-channel-record to see each row.`) : kept(0, 'ledger')),
    ...pages('unrecorded', [...added].sort(), (rail) => `Our server missed a payment on ${rail}, and this job added it. Find out why.`),
    ...(coinbase ? [
      ...gone('lost:coinbase', coinbase, (r, tool) => r.coinbase?.[tool]?.listed,
        (tool) => `Coinbase no longer lists ${tool}. One paid call to it brings it back.`),
      ...gone('refused:coinbase', coinbase, (r, tool) => r.coinbase?.[tool] && r.coinbase[tool].checker === 'valid',
        (tool) => `The checker at Coinbase refuses ${tool}. Its answer says what to fix in our 402.`),
    ] : kept(1, 'coinbase')),
    ...(circle ? gone('lost:circle', circle, (r, tool) => r.circle?.[tool]?.listed,
      (tool) => `Circle no longer lists ${tool}. See that it answers, then ask Circle to list it.`) : kept(1, 'circle')),
    ...(okx ? [
      ...gone('lost:okx', okx, (r, tool) => (r.okx_state === 'review' ? 'review' : r.okx?.[tool]?.listed),
        (tool) => `okx.ai no longer lists ${tool}. Log in to OKX, read why, and submit it again.`),
      // Its name or its price. The key was named when the text counted too, and the host knows it by that name.
      ...Object.entries(okx).filter(([, { differs }]) => differs?.length).map(([tool, { differs }], i): Action => {
        const record = `"${okxListing(tool)!.serviceName}"`;
        const todo = i > 0 ? `Do the same for ${record}.`
          : `First compare it with what OKX stores (onchainos agent service-list --agent-id ${AGENT} --page-size 10). `
            + `Submit our record ${record} again only if that differs too.`;
        return { key: `text:okx:${tool}`, say: `okx.ai shows another ${differs!.join(' and ')} for ${tool}. ${todo}` };
      }),
    ] : kept(1, 'okx')),
  ];
}

/** Judge planted days, some for each key and verdict and some that are clean. Returns what was judged wrongly. */
export function selfTest(judged: typeof judge, compared: typeof differing = differing): string[] {
  const TOOL = 'get_trade_call';
  const ours = okxListing(TOOL)!;
  /** Our service as okx.ai shows it, our record of it but for what is planted. Its description is there to be ignored. */
  type OnPage = Service & { description?: string };
  const shown = (planted: OnPage = {}): OkxShown => {
    const service: OnPage = { name: ours.serviceName, price: ours.fee, description: ours.serviceDescription, ...planted };
    return { listed: true, differs: compared(service, ours) };
  };
  type Change = (f: Facts) => void;
  const day = (n: number, change: Change): Facts => {
    const facts: Facts = {
      v: 1, at: new Date(Date.UTC(2026, 0, n)).toISOString(), paid: {}, ledger: { corrected: 0, added: {}, left: [] },
      coinbase: { [TOOL]: { listed: true, in_search: true, text: 'same', price_ok: true, paid_days_ago: 1, checker: 'valid' } },
      circle: { [TOOL]: { listed: true } }, okx_state: 'listed', okx: { [TOOL]: shown() },
    };
    change(facts);
    return facts;
  };
  const well: Change = () => {};
  const twice = (today: Change) => ({ today, yesterday: today });
  const offCoinbase: Change = (f) => { f.coinbase![TOOL]!.listed = false; };
  const offOkx: Change = (f) => { f.okx![TOOL]!.listed = false; };
  const differs: Change = (f) => { f.ledger.left = [{ rail: RAIL_BASE_USDC, names: ['EXTRA'] }]; };
  const onOkx = (planted: OnPage): Change => (f) => { f.okx![TOOL] = shown(planted); };
  const planted: Array<{ want: string; today: Change; yesterday?: Change; silent?: string }> = [
    { want: 'PASS', today: well },
    { want: 'PASS', today: offCoinbase },
    { want: `PASS lost:coinbase:${TOOL}`, ...twice(offCoinbase) },
    { want: `PASS refused:coinbase:${TOOL}`, ...twice((f) => { f.coinbase![TOOL]!.checker = 'refused'; }) },
    { want: `PASS lost:circle:${TOOL}`, ...twice((f) => { f.circle![TOOL]!.listed = false; }) },
    { want: `PASS lost:okx:${TOOL}`, ...twice(offOkx) },
    { want: 'PASS', ...twice((f) => { offOkx(f); f.okx_state = 'review'; }) },
    { want: `PASS text:okx:${TOOL}`, today: onOkx({ name: 'Another name' }) },
    { want: `PASS text:okx:${TOOL}`, today: onOkx({ price: '0.5' }) },
    { want: 'PASS', today: onOkx({ description: 'Another text.' }) },
    { want: `FAIL ledger:${RAIL_BASE_USDC}`, today: differs },
    { want: `FAIL ledger:${RAIL_BASE_USDC}`, today: differs, silent: 'circle' },
    { want: `PASS unrecorded:${RAIL_BASE_USDC}`, today: well, yesterday: (f) => { f.ledger.added = { [RAIL_BASE_USDC]: 1 }; } },
    { want: 'INDETERMINATE', today: (f) => { f.circle = null; }, silent: 'circle' },
  ];
  return planted.flatMap(({ want, today, yesterday = well, silent }) => {
    const history = [day(1, well), day(2, yesterday)]
      .map((facts): PaidChannelsRecord => ({ ...facts, verdict: 'PASS', unread: [], gaps: [], actions: [] }));
    const found: Found = { facts: day(3, today), silent: silent ? [{ source: silent, why: 'planted' }] : [], held: 0, badLines: 0 };
    const { verdict, actions } = judged(found, history);
    const said = [verdict, ...actions.map((a) => a.key)].join(' ');
    return said === want ? [] : [`planted ${want}, it said ${said}`];
  });
}
