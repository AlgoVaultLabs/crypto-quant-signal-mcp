/**
 * WHAT EACH PAYMENT CHANNEL SAYS WE WERE PAID, and our ledger held against it.
 * (OPS-A2MCP-SETTLEMENT-RECORDING-W1 CH2)
 *
 * `processed_x402_payments` is our own note of who paid. The money is somewhere else: in a payout wallet on
 * Base or X Layer, or for Circle Gateway in Circle's books, where nothing reaches our wallet until we
 * withdraw. This module reads each of those in full and names every way the ledger differs from it.
 *
 * A READING ADDS UP OR IT IS NOT ONE. Opening balance + in − out = closing balance, in every block that
 * changed and over the whole reading. A node, a page or a database that fails, lags or forgets sets
 * `problem`, and a caller that sees one answers INDETERMINATE: "we could not look" must never read as
 * "nobody paid".
 *
 * THE PAST IS ASKED FOR BY BLOCK HASH. Asked by number for a balance two weeks back, Base's public node gave
 * today's in 21 of 140 well-formed answers; asked by the block's hash, in none of 140 (2026-12-28). A hash it
 * does not know is an error, and an error is asked again.
 *
 * A NEW RAIL IS NOT A BRANCH HERE. The channels are what our live 402s offer, and `railForRequirement` names
 * them. A rail on a new chain needs one row in `NODES`; until it has one the reading is INDETERMINATE.
 *
 * KNOWN LIMIT. The payout wallet's balance and its own transaction count are compared between blocks. Money
 * that arrives and leaves again in the same amount, between two blocks we read and with no transaction of our
 * own, leaves both unchanged and is not seen.
 */
import { CIRCLE_MAINNET_FACILITATOR_URL, GATEWAY_EIP712_DOMAIN_NAME, resolveCircleGatewayFromEnv } from './circle-gateway.js';
import { parseDbTimestamp } from './lifecycle/ledger.js';
import {
  A2MCP_PREFIX, XLAYER_NETWORK, XLAYER_USDT0, XLAYER_USDT0_EIP712_NAME, resolveOkxA2mcpConfig, selectOkxA2mcp,
} from './okx-a2mcp-config.js';
import { dbQuery } from './performance-db.js';
import { generate402Response, isX402Configured } from './x402.js';
import { X402_HTTP_BASE } from './x402-bazaar.js';
import { LEDGER_RAILS, RAIL_UNKNOWN, TOOL_UNATTRIBUTED, railForRequirement, recordRailPayment } from './x402-idempotency-store.js';
import { isOperatorWallet } from './x402-operator-wallets.js';

const MINUTE = 60_000;

/** A failure in our own words. A library's message can repeat the URL it was given, and a node URL can hold a key. */
export class NoAnswer extends Error {}
export const reason = (err: unknown): string => {
  if (err instanceof NoAnswer) return err.message;
  const { name, cause } = err as Error & { cause?: { code?: string } };
  return cause?.code ?? name;
};

// ───────────────────────────────────────── asking an endpoint ─────────────────────────────────────────

/** How hard to ask. Base's public node allows 25 calls a second, and production's own reads share them. */
export interface Limits { perSecond: number; attempts: number; backoffMs: number; timeoutMs: number }
export const LIMITS: Limits = { perSecond: 12, attempts: 6, backoffMs: 500, timeoutMs: 20_000 };

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/** One host. Calls start evenly spaced, a failed one is asked again, and once one is given up no other is made. */
export class Endpoint {
  calls = 0;
  readonly host: string;
  private nextStart = 0;
  private dead?: NoAnswer;

  constructor(readonly url: string, private readonly limits: Limits) {
    if (!URL.canParse(url)) throw new NoAnswer('an address in the environment is not a URL');
    this.host = new URL(url).host;
  }

  async ask<T>(what: string, url: string, init: RequestInit, read: (res: Response) => Promise<T>): Promise<T> {
    let why = '';
    for (let attempt = 0; attempt < this.limits.attempts; attempt++) {
      if (attempt > 0) await sleep(this.limits.backoffMs * 2 ** (attempt - 1));
      const wait = Math.max(0, this.nextStart - Date.now());
      this.nextStart = Date.now() + wait + 1000 / this.limits.perSecond;
      if (wait > 0) await sleep(wait);
      if (this.dead) break;
      this.calls++;
      try {
        return await read(await fetch(url, {
          ...init,
          headers: { 'content-type': 'application/json', 'user-agent': 'link-check/1' }, // names nobody
          signal: AbortSignal.timeout(this.limits.timeoutMs),
        }));
      } catch (err) {
        why = reason(err);
      }
    }
    this.dead ??= new NoAnswer(`${this.host} ${what}: ${why}`);
    throw this.dead;
  }
}

// ──────────────────────────────────────────── the channels ────────────────────────────────────────────

/** One way we are paid. `circle` is the API that keeps its books; without it the chain does. */
export interface Channel { rail: string; network: string; asset: string; payTo: string; circle?: string }

/** One way to pay, as a 402 offers it. `amount` is in atomic units. */
export interface Accept { network?: string; asset?: string; amount?: string; payTo?: string; extra?: { name?: string } }
/** What a paid route answers before it is paid. */
export interface Offer { resource?: { url?: string; description?: string }; accepts: Accept[] }

/** Every channel our live 402s offer: built from this host's config, or read from the 402s where there is none. */
export async function liveChannels(limits: Limits = LIMITS): Promise<{ channels: Channel[]; source: string }> {
  const configured = isX402Configured();
  const accepts = configured ? configuredAccepts() : await offeredAccepts(limits);
  const circle = configured ? resolveCircleGatewayFromEnv().facilitatorUrl : CIRCLE_MAINNET_FACILITATOR_URL;
  const channels = new Map<string, Channel>();
  for (const { network, asset, payTo, extra } of accepts) {
    const rail = railForRequirement({ network, extra });
    if (rail === RAIL_UNKNOWN) throw new NoAnswer(`a live 402 offers ${extra?.name} on ${network}, a rail the ledger has no name for`);
    const books = extra?.name === GATEWAY_EIP712_DOMAIN_NAME ? circle : undefined;
    const channel = { rail, network: network!, asset: `${asset}`.toLowerCase(), payTo: `${payTo}`.toLowerCase(), circle: books };
    if (![channel.payTo, ...(books ? [] : [channel.asset])].every((a) => /^0x[0-9a-f]{40}$/.test(a))) {
      throw new NoAnswer(`the live 402 for ${rail} has no usable address`);
    }
    channels.set(`${rail} ${channel.payTo}`, channel);
  }
  if (channels.size === 0) throw new NoAnswer('the live 402s offer nothing');
  return { channels: [...channels.values()], source: configured ? "this host's config" : 'the live 402s' };
}

/** The same config values that build the live 402s. */
function configuredAccepts(): Accept[] {
  const accepts = generate402Response('get_trade_signal').body.accepts as Accept[];
  const gateway = resolveCircleGatewayFromEnv();
  const okx = selectOkxA2mcp(resolveOkxA2mcpConfig());
  return [
    ...accepts,
    ...(gateway.enabled && !gateway.useStub
      ? [{ network: gateway.network, payTo: gateway.sellerAddress, extra: { name: GATEWAY_EIP712_DOMAIN_NAME } }] : []),
    ...(okx.mode === 'live'
      ? [{ network: XLAYER_NETWORK, asset: XLAYER_USDT0, payTo: okx.payTo, extra: { name: XLAYER_USDT0_EIP712_NAME } }] : []),
  ];
}

/** One unpaid call to each paid mount. Its tools all offer the same channels. */
async function offeredAccepts(limits: Limits): Promise<Accept[]> {
  const site = new Endpoint(X402_HTTP_BASE, limits);
  const offers = ['/x402/get_trade_signal', `${A2MCP_PREFIX}/get_trade_call`].map((path) => liveOffer(site, path));
  return (await Promise.all(offers)).flatMap((offer) => offer.accepts);
}

/** The live 402 of one of our paid routes. */
export function liveOffer(site: Endpoint, path: string): Promise<Offer> {
  return site.ask(`POST ${path}`, `${site.url}${path}`, { method: 'POST' }, async (res) => {
    if (res.status !== 402) throw new NoAnswer(`HTTP ${res.status}, not a 402`);
    const header = res.headers.get('payment-required');
    const offer = header ? JSON.parse(Buffer.from(header, 'base64').toString('utf8')) : await res.json();
    if (!offer.accepts?.length) throw new NoAnswer('a 402 that offers nothing');
    return offer as Offer;
  });
}

// ─────────────────────────────────────────── reading a channel ────────────────────────────────────────

export interface ChannelPayment {
  rail: string;
  paidAt: Date;
  /** Lower case, as are the nonce and an on-chain ref. */
  payer: string;
  /** Atomic units. */
  amount: bigint;
  nonce: string;
  /** The channel's own reference: a transaction hash, or Circle's transfer id. */
  ref: string;
}

interface Balance { opening: bigint; in: bigint; out: bigint; closing: bigint }

export interface ChannelRecord extends Balance {
  channel: Channel;
  payments: ChannelPayment[];
  /** What the reading rests on: how many calls, and how many changed blocks or pages. */
  basis: string;
  /** Why this is no reading. Everything above is then empty. */
  problem?: string;
}

/** What is judged: from `since` (default: ever) up to `until`, in milliseconds. */
export interface Period { since?: number; until: number }

/** A payment and its row can take this long to find each other. Anything younger is not judged yet. */
export const SETTLING_MS = 10 * MINUTE;

/** A time that cannot be read counts as inside: better a question than a silence. */
export const inPeriod = (time: number, { since = -Infinity, until }: Period): boolean => !(time < since || time > until);

const addsUp = (b: Balance): boolean => b.opening + b.in - b.out === b.closing;

/** Read every channel, each in full. Never rejects: a reading that failed says so in `problem`. */
export async function readChannels(channels: Channel[], period: Period, limits: Limits = LIMITS): Promise<ChannelRecord[]> {
  const endpoints = new Map<string, Endpoint>();
  const endpoint = (url: string): Endpoint => {
    if (!endpoints.has(url)) endpoints.set(url, new Endpoint(url, limits));
    return endpoints.get(url)!;
  };
  return Promise.all(channels.map(async (channel) => {
    try {
      const record = channel.circle
        ? await readCircle(channel, endpoint(channel.circle))
        : await readChain(channel, endpoint(nodeFor(channel.network)), period);
      if (!addsUp(record)) {
        throw new NoAnswer(`does not add up: ${record.opening} + ${record.in} in − ${record.out} out is not the ${record.closing} it holds`);
      }
      return record;
    } catch (err) {
      return { channel, payments: [], opening: 0n, in: 0n, out: 0n, closing: 0n, basis: '', problem: reason(err) };
    }
  }));
}

/** The node each chain is read from: the one this host already uses for it, else the chain's public one. */
const NODES: Readonly<Record<string, () => string>> = Object.freeze({
  'eip155:8453': () => process.env.BASE_RPC_URL || 'https://mainnet.base.org',
  [XLAYER_NETWORK]: () => process.env.XLAYER_RPC || 'https://rpc.xlayer.tech',
});

function nodeFor(network: string): string {
  const node = NODES[network];
  if (!node) throw new NoAnswer(`no node is named for ${network}`);
  return node();
}

/** `Transfer(address indexed from, address indexed to, uint256 value)` */
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
/** `AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)`, ERC-3009. */
const AUTHORIZATION_USED = '0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5';
/** `balanceOf(address)` */
const BALANCE_OF = '0x70a08231';

interface Log { address: string; topics: string[]; data: string }
interface Receipt { transactionHash: string; logs: Log[] }

const hex = (n: number): string => `0x${n.toString(16)}`;
const addressIn = (topic: string): string => `0x${topic.slice(-40).toLowerCase()}`;

/** Newest blocks are still settling between a node's replicas, so a reading stops a minute short of the head. */
const HEAD_MARGIN = MINUTE;
/** A payment just before `since` can explain a row just after it. Those are read, and not judged. */
const SINCE_MARGIN = 60 * MINUTE;

/**
 * An on-chain channel: find the blocks in which the payout wallet changed, then read those blocks.
 *
 * Bisecting the wallet's past balance and transaction count needs no log search, which public nodes cap or
 * refuse, and it finds what we sent as well as what we received, so the reading can be added up. A block is
 * found by its timestamp, never from a block time: Base went from 2 s to 0.2 s.
 */
async function readChain(channel: Channel, node: Endpoint, period: Period): Promise<ChannelRecord> {
  const { asset, payTo, rail } = channel;
  const rpc = <T>(method: string, params: unknown[], check?: (result: T) => void): Promise<T> =>
    node.ask(method, node.url, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }, async (res) => {
      const body = (await res.json().catch(() => null)) as { result?: T | null; error?: { code?: number } } | null;
      if (body?.result == null) throw new NoAnswer(`HTTP ${res.status}, ${body?.error ? `error ${body.error.code}` : 'no result'}`);
      check?.(body.result);
      return body.result;
    });
  interface Block { number: number; hash: string; time: number }
  /** What is asked about a block's state rests on this hash, so another block is no answer. */
  const readBlock = async (tag: string): Promise<Block> => {
    const { number, hash, timestamp } = await rpc<{ number: string; hash: string; timestamp: string }>('eth_getBlockByNumber', [tag, false], (b) => {
      if (tag !== 'latest' && Number(b.number) !== Number(tag)) throw new NoAnswer(`block ${Number(b.number)} in place of ${Number(tag)}`);
    });
    return { number: Number(number), hash, time: Number(timestamp) * 1000 };
  };
  const blocksRead = new Map<string, Promise<Block>>();
  /** Each block is asked for once in a reading. */
  const block = (tag: string): Promise<Block> => {
    if (!blocksRead.has(tag)) blocksRead.set(tag, readBlock(tag));
    return blocksRead.get(tag)!;
  };
  const byHash = async (n: number): Promise<{ blockHash: string }> => ({ blockHash: (await block(hex(n))).hash });
  const balance = async (n: number): Promise<bigint> => {
    const held = await rpc<string>('eth_call', [{ to: asset, data: `${BALANCE_OF}${payTo.slice(2).padStart(64, '0')}` }, await byHash(n)]);
    return held === '0x' ? 0n : BigInt(held); // before the coin existed
  };
  const sent = async (n: number): Promise<number> => Number(await rpc<string>('eth_getTransactionCount', [payTo, await byHash(n)]));
  interface State { balance: bigint; sent: number }
  const state = async (n: number): Promise<State> => {
    const [b, s] = await Promise.all([balance(n), sent(n)]);
    return { balance: b, sent: s };
  };

  const head = await block('latest');
  if (head.time - HEAD_MARGIN < period.until) throw new NoAnswer(`${node.host} is behind: its newest block is from ${new Date(head.time).toISOString()}`);
  /** The last block at or before `time`. */
  const blockAt = async (time: number): Promise<number> => {
    let [lo, hi] = [1, head.number];
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if ((await block(hex(mid))).time <= time) lo = mid; else hi = mid;
    }
    return lo;
  };
  const [first, last] = await Promise.all([
    period.since === undefined ? 1 : blockAt(period.since - SINCE_MARGIN), blockAt(head.time - HEAD_MARGIN),
  ]);
  const [genesis, before, after] = await Promise.all([state(1), state(first), state(last)]);
  // A node without the past answers with today's balance, and then nothing ever seems to change.
  if (genesis.balance !== 0n || genesis.sent !== 0) throw new NoAnswer(`${node.host} does not remember block 1`);

  interface Change { block: number; before: State; after: State }
  const changes = async (lo: number, a: State, hi: number, b: State): Promise<Change[]> => {
    if (a.balance === b.balance && a.sent === b.sent) return [];
    if (hi - lo === 1) return [{ block: hi, before: a, after: b }];
    const mid = Math.floor((lo + hi) / 2);
    const m = a.sent === b.sent ? { balance: await balance(mid), sent: a.sent } : await state(mid);
    return (await Promise.all([changes(lo, a, mid, m), changes(mid, m, hi, b)])).flat();
  };
  const changed = await changes(first, before, last, after);

  const blocks = await Promise.all(changed.map(async (c) => {
    const [receipts, { time }] = await Promise.all([rpc<Receipt[]>('eth_getBlockReceipts', [hex(c.block)]), block(hex(c.block))]);
    const moved = receipts.map((r) => coinMoves(r.logs.filter((l) => l.address.toLowerCase() === asset), payTo));
    const total = { opening: c.before.balance, in: sum(moved.map((m) => m.in)), out: sum(moved.map((m) => m.out)), closing: c.after.balance };
    if (!addsUp(total)) throw new NoAnswer(`block ${c.block} does not add up: ${total.opening} + ${total.in} in − ${total.out} out is not ${total.closing}`);
    const payments = receipts.flatMap((r, i) => moved[i]!.payments.map((p): ChannelPayment => (
      { rail, paidAt: new Date(time), ...p, ref: r.transactionHash.toLowerCase() })));
    return { ...total, payments };
  }));
  return {
    channel,
    payments: blocks.flatMap((b) => b.payments),
    opening: before.balance, in: sum(blocks.map((b) => b.in)), out: sum(blocks.map((b) => b.out)), closing: after.balance,
    basis: `${node.calls} calls to ${node.host}, ${changed.length} changed blocks`,
  };
}

const sum = (amounts: bigint[]): bigint => amounts.reduce((a, b) => a + b, 0n);

/**
 * What one transaction moved in and out of the payout wallet, and which of it was a payment: an inbound
 * transfer whose payer used an authorization in the same transaction. A transfer takes its payer's oldest
 * unused authorization logged before it, which is the order these coins write in; an inbound one that found
 * none takes one logged after it.
 */
function coinMoves(logs: Log[], payTo: string): { in: bigint; out: bigint; payments: Array<Pick<ChannelPayment, 'payer' | 'amount' | 'nonce'>> } {
  const used = logs.flatMap((l, at) => (l.topics[0] === AUTHORIZATION_USED
    ? [{ at, payer: addressIn(l.topics[1]!), nonce: l.topics[2]!.toLowerCase(), taken: false }] : []));
  const authorization = (payer: string, before: number): string | undefined => {
    const found = used.find((u) => !u.taken && u.payer === payer && u.at < before);
    if (found) found.taken = true;
    return found?.nonce;
  };
  const transfers = logs.flatMap((l, at) => (l.topics[0] === TRANSFER
    ? [{ at, payer: addressIn(l.topics[1]!), to: addressIn(l.topics[2]!), amount: BigInt(l.data), nonce: undefined as string | undefined }] : []));
  for (const t of transfers) t.nonce = authorization(t.payer, t.at);
  const inbound = transfers.filter((t) => t.to === payTo);
  for (const t of inbound) t.nonce ??= authorization(t.payer, Infinity);
  return {
    in: sum(inbound.map((t) => t.amount)),
    out: sum(transfers.filter((t) => t.payer === payTo).map((t) => t.amount)),
    payments: inbound.flatMap(({ payer, amount, nonce }) => (nonce ? [{ payer, amount, nonce }] : [])),
  };
}

/** Circle's states for a transfer. `failed` was never charged; every other one is a payment. */
const CIRCLE_STATES = ['received', 'batched', 'confirmed', 'completed', 'failed'];

interface CircleTransfer {
  id: string; status: string; recipientNetwork: string; fromAddress: string; amount: string; nonce: string; createdAt: string;
}

/**
 * The Circle Gateway channel: every page of Circle's transfer list for our seller address.
 *
 * Circle lists what we were paid and not what we withdrew, so what left is derived from what it still holds.
 * It can hold less than the list, after a withdrawal or while a transfer is being credited. It can never hold more.
 */
async function readCircle(channel: Channel, api: Endpoint): Promise<ChannelRecord> {
  const json = async <T>(res: Response): Promise<T> => {
    if (!res.ok) throw new NoAnswer(`HTTP ${res.status}`);
    return await res.json() as T;
  };
  const list = `${api.url}/v1/x402/transfers`;
  const transfers = new Map<string, CircleTransfer>();
  const pages = new Set<string>();
  for (let page: string | undefined = `${list}?to=${channel.payTo}&pageSize=100`; page;) {
    if (pages.has(page) || !page.startsWith(`${list}?`)) throw new NoAnswer(`${api.host} transfer list: page ${pages.size + 1} leads nowhere new`);
    pages.add(page);
    page = await api.ask(`transfer list, page ${pages.size}`, page, {}, async (res) => {
      const body = await json<{ transfers?: CircleTransfer[] }>(res);
      if (!Array.isArray(body.transfers)) throw new NoAnswer('no transfer list');
      for (const t of body.transfers) transfers.set(t.id, t);
      return /<([^>]+)>\s*;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1];
    });
  }
  const paid = [...transfers.values()].filter((t) => t.status !== 'failed');
  const payments = paid.map((t): ChannelPayment => {
    const rail = railForRequirement({ network: t.recipientNetwork, extra: { name: GATEWAY_EIP712_DOMAIN_NAME } });
    if (rail === RAIL_UNKNOWN || !CIRCLE_STATES.includes(t.status)) {
      throw new NoAnswer(`${api.host} transfer ${t.id} is ${t.status} on ${t.recipientNetwork}, which nothing here knows`);
    }
    return { rail, paidAt: new Date(t.createdAt), payer: t.fromAddress.toLowerCase(), amount: BigInt(t.amount), nonce: t.nonce.toLowerCase(), ref: t.id };
  });
  const closing = await api.ask('balance', `${api.url}/v1/balances`, {
    method: 'POST', body: JSON.stringify({ token: 'USDC', sources: [{ depositor: channel.payTo }] }),
  }, async (res) => {
    const { balances } = await json<{ balances?: Array<{ balance: string }> }>(res);
    if (!Array.isArray(balances)) throw new NoAnswer('no balance');
    return sum(balances.map((b) => usdc(b.balance)));
  });
  const received = sum(payments.map((p) => p.amount));
  return {
    channel, payments, opening: 0n, in: received, out: received > closing ? received - closing : 0n, closing,
    basis: `${pages.size} pages of ${api.host}, all ${transfers.size} transfers ever`,
  };
}

/** Circle writes a balance as a decimal string, `"0.200000"`. */
function usdc(balance: string): bigint {
  const parts = /^(\d+)(?:\.(\d{1,6}))?$/.exec(balance);
  if (!parts) throw new NoAnswer('a balance that is not a number');
  return BigInt(parts[1]! + (parts[2] ?? '').padEnd(6, '0'));
}

// ─────────────────────────────────────── the ledger, and the comparison ───────────────────────────────

export interface LedgerRow {
  /** As stored: a claim keeps the spelling the client sent, and an update has to use the same. */
  nonce: string;
  payerWallet: string | null;
  /** Lower case; '' when the row names nobody. */
  payer: string;
  tool: string | null;
  amount: string | null;
  state: string;
  rail: string;
  ref: string | null;
  createdAt: number;
}

/** The whole ledger. Rejects when it cannot be read. */
export async function readLedger(): Promise<LedgerRow[]> {
  const rows = await dbQuery<{
    nonce: string; payer_wallet: string | null; tool: string | null; amount: string | null;
    settlement_state: string; rail: string; settlement_ref: string | null; created_at: unknown;
  }>('SELECT nonce, payer_wallet, tool, amount, settlement_state, rail, settlement_ref, created_at FROM processed_x402_payments ORDER BY created_at', []);
  return rows.map((r) => ({
    nonce: r.nonce, payerWallet: r.payer_wallet, payer: (r.payer_wallet ?? '').trim().toLowerCase(), tool: r.tool, amount: r.amount,
    state: r.settlement_state, rail: r.rail, ref: r.settlement_ref, createdAt: parseDbTimestamp(r.created_at),
  }));
}

/** The two states that say money moved. */
export const saysPaid = (row: LedgerRow): boolean => row.state === 'SETTLED' || row.state === 'OPERATOR';

/** The rails the ledger can name that this reading did not cover. Nothing can be said about a row on one of them. */
export const unreadRails = (records: ChannelRecord[]): string[] =>
  LEDGER_RAILS.filter((rail) => !records.some((r) => r.channel.rail === rail && !r.problem));

/** What the ledger should say about a payment. */
const paidState = (p: ChannelPayment): 'SETTLED' | 'OPERATOR' => (isOperatorWallet(p.payer) ? 'OPERATOR' : 'SETTLED');

/**
 * One row for one payment, on `(payer, nonce)`, or on the nonce alone for a row that names no payer. The same
 * rail is preferred, then a row that already says paid. A row is used once, so an authorization that was spent
 * on two rails needs two rows.
 */
export function matchLedger(payments: ChannelPayment[], rows: LedgerRow[]): Map<ChannelPayment, LedgerRow> {
  const byNonce = new Map<string, LedgerRow[]>();
  for (const row of [...rows].sort((a, b) => Number(saysPaid(b)) - Number(saysPaid(a)))) {
    const nonce = row.nonce.toLowerCase();
    byNonce.set(nonce, [...(byNonce.get(nonce) ?? []), row]);
  }
  const free = new Set(rows);
  const matched = new Map<ChannelPayment, LedgerRow>();
  const closestFirst: Array<(p: ChannelPayment, r: LedgerRow) => boolean> = [
    (p, r) => r.payer === p.payer && r.rail === p.rail,
    (p, r) => r.payer === p.payer,
    (_p, r) => r.payer === '',
  ];
  for (const fits of closestFirst) {
    for (const payment of payments) {
      const row = matched.has(payment) ? undefined : byNonce.get(payment.nonce)?.find((r) => free.has(r) && fits(payment, r));
      if (row) {
        matched.set(payment, row);
        free.delete(row);
      }
    }
  }
  return matched;
}

/**
 * One difference, by every name that applies. MISSING: a payment without a row. EXTRA: a row that says paid and
 * no channel knows. WRONG_RAIL, _STATE, _AMOUNT, _REF, _PAYER: a row that tells its payment wrongly.
 */
export interface Finding { names: string[]; payment?: ChannelPayment; row?: LedgerRow }

export interface Comparison {
  findings: Finding[];
  /** The rows judged: each one a judged payment found, and every row of the period that no payment explains. */
  rows: LedgerRow[];
  /** Those that no payment explains. One that says paid is an EXTRA; the others are claims nobody paid. */
  unexplained: LedgerRow[];
}

/** Compare what the channels say with what the ledger says. Pure. */
export function compareLedger(payments: ChannelPayment[], rows: LedgerRow[], period: Period): Comparison {
  const matched = matchLedger(payments, rows); // all of them: a payment too young to judge still explains its row
  const explained = new Set(matched.values());
  const judged = payments.filter((p) => inPeriod(p.paidAt.getTime(), period));
  const unexplained = rows.filter((r) => !explained.has(r) && inPeriod(r.createdAt, period));
  const findings = judged.flatMap((payment): Finding[] => {
    const row = matched.get(payment);
    if (!row) return [{ names: ['MISSING'], payment }];
    const names = Object.entries({
      WRONG_RAIL: row.rail !== payment.rail,
      WRONG_STATE: row.state !== paidState(payment),
      WRONG_AMOUNT: row.amount !== String(payment.amount),
      WRONG_REF: row.ref?.toLowerCase() !== payment.ref.toLowerCase(),
      WRONG_PAYER: row.payer === '',
    }).filter(([, wrong]) => wrong).map(([name]) => name);
    return names.length > 0 ? [{ names, payment, row }] : [];
  });
  return {
    findings: [...findings, ...unexplained.filter(saysPaid).map((row): Finding => ({ names: ['EXTRA'], row }))],
    rows: [...judged.flatMap((p) => matched.get(p) ?? []), ...unexplained],
    unexplained,
  };
}

/** One difference `correctLedger` took on. `failed` says why it was not written. */
export interface Correction { finding: Finding; failed?: string }

/**
 * Write what the channels know: correct each row that is wrong, then add each one that is missing. One row at
 * a time, so the next run finishes one that stopped half way, and a row that fails does not stop the others.
 * An EXTRA is left alone: that no channel knows a payment is for a person to explain. `told` hears of each row as
 * soon as it is done, so a run that is killed has still said what it changed.
 */
export async function correctLedger(
  findings: Finding[], tools: ReadonlyMap<string, string>, told: (done: Correction) => void = () => {},
): Promise<Correction[]> {
  const done: Correction[] = [];
  const byChannel = findings.filter((f) => f.payment);
  for (const finding of [...byChannel.filter((f) => f.row), ...byChannel.filter((f) => !f.row)]) {
    try {
      const failed = finding.row ? await correctRow(finding.payment!, finding.row) : await addRow(finding.payment!, tools);
      done.push({ finding, failed });
    } catch (err) {
      done.push({ finding, failed: err instanceof Error ? err.message : String(err) });
    }
    told(done.at(-1)!);
  }
  return done;
}

async function addRow(p: ChannelPayment, tools: ReadonlyMap<string, string>): Promise<string | undefined> {
  const outcome = await recordRailPayment({
    nonce: p.nonce, payerWallet: p.payer, tool: tools.get(p.ref.toLowerCase()) ?? TOOL_UNATTRIBUTED, amount: String(p.amount),
    rail: p.rail, state: paidState(p), settlementRef: p.ref, paidAt: p.paidAt,
  });
  return outcome === 'UNCHANGED' ? 'a row for this payer and nonce is already there' : undefined;
}

/** Only while the row still says what we judged. `RETURNING` keeps the write awaited on both backends. */
async function correctRow(p: ChannelPayment, row: LedgerRow): Promise<string | undefined> {
  const updated = await dbQuery(
    `UPDATE processed_x402_payments
        SET payer_wallet = ?, rail = ?, settlement_state = ?, amount = ?, settlement_ref = ?
      WHERE nonce = ? AND COALESCE(payer_wallet, '') = ? AND rail = ? AND settlement_state = ?
      RETURNING nonce`,
    [p.payer, p.rail, paidState(p), String(p.amount), p.ref, row.nonce, row.payerWallet ?? '', row.rail, row.state],
  );
  return updated.length > 0 ? undefined : 'the row changed since it was read';
}

/** What to read, and whether to write. With more than `most` rows to write, none is. */
export interface Task {
  period: Period; channelsOnly?: boolean; execute?: boolean; tools?: ReadonlyMap<string, string>; most?: number; told?: (done: Correction) => void;
}

/** `source` is `ledger`, `addresses`, or a rail. */
export interface Unread { source: string; why: string }

export interface Reading {
  /** Where the channels' addresses came from; null when nowhere. */
  addresses: string | null;
  records: ChannelRecord[];
  /** Everything the channels know, in time order, payments too young to judge included. */
  payments: ChannelPayment[];
  /** The ledger as last read, corrections included, and the comparison with it. Absent when it was not read. */
  rows?: LedgerRow[];
  comparison?: Comparison;
  corrections: Correction[];
  /** What gave no answer. Then no difference is to be named, and nothing more was written. */
  unread: Unread[];
}

/** Read the ledger and every channel, and compare; with `execute`, correct and compare again. */
export async function readAndCompare(
  { period, channelsOnly = false, execute = false, tools = new Map(), most = Infinity, told }: Task, limits: Limits = LIMITS,
): Promise<Reading> {
  const unread: Unread[] = [];
  const attempt = async <T>(source: string, work: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await work();
    } catch (err) {
      unread.push({ source, why: err instanceof Error ? err.message : String(err) });
      return undefined;
    }
  };

  // The ledger first. It is the quick one to fail, and opening Postgres starts a check of every table that would
  // still be running, and complain about the closed connection after the verdict, if the read came last.
  let rows = channelsOnly ? undefined : await attempt('ledger', readLedger);
  const live = await attempt('addresses', () => liveChannels(limits));
  const records = live ? await readChannels(live.channels, period, limits) : [];
  unread.push(...records.flatMap((r) => (r.problem ? [{ source: r.channel.rail, why: r.problem }] : [])));
  const payments = records.flatMap((r) => r.payments).sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime());

  const compare = (): Comparison | undefined => {
    if (!rows) return undefined;
    const comparison = compareLedger(payments, rows, period);
    const silent = unreadRails(records);
    const blind = comparison.unexplained.find((row) => silent.includes(row.rail));
    if (blind && unread.length === 0) {
      unread.push({ source: blind.rail, why: `the ledger has rows on ${blind.rail}, and no channel offers it, so nobody can say who paid` });
    }
    return comparison;
  };
  let comparison = compare();
  let corrections: Correction[] = [];
  if (execute && comparison && unread.length === 0 && comparison.findings.filter((f) => f.payment).length <= most) {
    corrections = await correctLedger(comparison.findings, tools, told);
    rows = await attempt('ledger', readLedger);
    comparison = compare();
  }
  return { addresses: live?.source ?? null, records, payments, rows, comparison, corrections, unread };
}

/** Run a comparison against planted ledgers, one for each name and two that are clean. Returns what it got wrong. */
export function selfTest(compare: typeof compareLedger): string[] {
  const at = Date.UTC(2026, 0, 1);
  const payer = `0x${'1'.repeat(40)}`;
  const payments = LEDGER_RAILS.map((rail, i): ChannelPayment => (
    { rail, paidAt: new Date(at), payer, amount: 20_000n, nonce: `0x${String(i).padStart(64, '0')}`, ref: `ref-${i}` }));
  const planted: Array<[string, (rows: LedgerRow[]) => void]> = [
    ['', () => {}],
    ['', (rows) => { rows.push({ ...rows[0]!, nonce: 'unpaid', state: 'CLAIMED_EXPIRED' }); }],
    ['MISSING', (rows) => { rows.pop(); }],
    ['WRONG_RAIL', (rows) => { rows[0]!.rail = RAIL_UNKNOWN; }],
    ['WRONG_STATE', (rows) => { rows[0]!.state = 'CLAIMED_PENDING'; }],
    ['WRONG_AMOUNT', (rows) => { rows[0]!.amount = '20001'; }],
    ['WRONG_REF', (rows) => { rows[0]!.ref = null; }],
    ['WRONG_PAYER', (rows) => { rows[0]!.payer = ''; }],
    ['EXTRA', (rows) => { rows.push({ ...rows[0]!, nonce: 'nobody paid this' }); }],
  ];
  const wrong = planted.flatMap(([name, plant]) => {
    const rows = payments.map((p): LedgerRow => (
      { nonce: p.nonce, payerWallet: payer, payer, tool: null, amount: '20000', state: 'SETTLED', rail: p.rail, ref: p.ref, createdAt: at }));
    plant(rows);
    const said = compare(payments, rows, { until: at }).findings.flatMap((f) => f.names).join(' ');
    return said === name ? [] : [`planted ${name || 'nothing'}, it said ${said || 'nothing'}`];
  });
  const sums = { opening: 5n, in: 3n, out: 2n, closing: 6n };
  return addsUp(sums) && !addsUp({ ...sums, closing: 7n }) ? wrong : [...wrong, 'a sum off by 1 passed for right'];
}
