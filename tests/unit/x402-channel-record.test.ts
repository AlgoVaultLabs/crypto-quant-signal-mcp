/**
 * OPS-A2MCP-SETTLEMENT-RECORDING-W1 CH2 — the ledger held against each payment channel's own record.
 *
 * REAL: both scripts, the reader, the comparison, and a SQLite ledger in a private temp file.
 * STUBBED: `fetch`, and nothing else. Behind it are two chains that answer about any past block, Circle's
 * paged transfer list, and the live 402s the addresses come from. Every fault is made in that world,
 * never in the code under test.
 *
 *   AC2.1  every payment of every channel, by rail, payer, nonce, amount and reference
 *   AC2.2  each difference by its name; PASS for a clean ledger; INDETERMINATE when anything was not read
 *   AC2.3  `--execute` corrects all but the EXTRA, and a second run writes nothing
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { OPERATOR_X402_WALLETS } from '../../src/lib/x402-operator-wallets.js';

vi.setConfig({ testTimeout: 20_000, hookTimeout: 30_000 });

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
const NOW = Date.now();

const hex = (n: number | bigint) => `0x${n.toString(16)}`;
const padded = (digits: number, fill: string) => (n: number) => `0x${n.toString(16).padStart(digits, fill)}`;
/** Synthetic on purpose: no real wallet belongs in this file. One of ours is taken from the operator list. */
const wallet = padded(40, '0');
const nonce = padded(64, 'a');
const txHash = padded(64, 'f');
const OUTSIDE = wallet(0xa1);
const OUTSIDE_2 = wallet(0xa2);
const OURS = OPERATOR_X402_WALLETS[0]!;

interface Payment { rail: string; payer: string; nonce: string; amount: number; ref: string; paidAt: number }

// ─────────────────────────────── a chain that remembers every block ────────────────────────────────

const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const AUTHORIZATION_USED = '0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5';
const word = (address: string) => `0x${address.slice(2).toLowerCase().padStart(64, '0')}`;

interface Move { block: number; tx: string; from: string; to: string; value: number; nonce?: string }

class Chain {
  moves: Move[] = [];
  head = 6000;
  /** Added to the balance in these blocks: the coin contract disagrees with its own transfer logs. */
  skew = { from: Infinity, to: Infinity, by: 0 };
  /** Both real coins log the authorization first. The standard does not say they must. */
  authorizationFirst = true;
  /** Whether a question that names its block by number is answered about the newest block instead. */
  mixedUp: (method: string, block: number) => boolean = () => false;

  constructor(readonly rail: string, readonly network: string, readonly coinName: string, readonly coin: string, readonly payTo: string) {}

  /** Three blocks to a second, and the last 3,000 blocks 39 times faster: only a timestamp finds a block. */
  time(block: number): number {
    const b = Math.floor(block / 3) * 3;
    const ms = b <= 3000 ? NOW - 40 * DAY + (b * 39 * DAY) / 3000 : NOW - DAY + ((b - 3000) * DAY) / 3000;
    return Math.floor(ms / SECOND) * SECOND;
  }

  blockAt(ms: number): number {
    let b = 1;
    while (this.time(b) < ms) b++;
    return b;
  }

  move(ago: number, m: Omit<Move, 'block'>): number {
    const block = this.blockAt(NOW - ago);
    this.moves.push({ block, ...m });
    return this.time(block);
  }

  /** A payment: the payer's signed authorization, submitted by a facilitator. */
  pay(ago: number, n: number, payer: string, amount: number, tx = txHash(n)): Payment {
    const paidAt = this.move(ago, { tx, from: payer, to: this.payTo, value: amount, nonce: nonce(n) });
    return { rail: this.rail, payer, nonce: nonce(n), amount, ref: tx, paidAt };
  }

  balance(block: number): number {
    const moved = this.moves.filter((m) => m.block <= block)
      .reduce((sum, m) => sum + (m.to === this.payTo ? m.value : 0) - (m.from === this.payTo ? m.value : 0), 0);
    return moved + (block >= this.skew.from && block < this.skew.to ? this.skew.by : 0);
  }

  hash(block: number): string {
    return `${this.coin}${block.toString(16).padStart(24, '0')}`;
  }

  /** The block a question is about, or `undefined` for a hash that no block here has. */
  named(tag: unknown): number | undefined {
    if (typeof tag === 'string') return tag === 'latest' ? this.head : Number(tag);
    const { blockHash } = tag as { blockHash: string };
    const block = Number(`0x${blockHash.slice(42)}`);
    return blockHash === this.hash(block) ? block : undefined;
  }

  /** `undefined` when it does not know the block. */
  answer(method: string, params: unknown[]): unknown {
    const tag = params[['eth_getBlockByNumber', 'eth_getBlockReceipts'].includes(method) ? 0 : 1];
    const block = typeof tag === 'string' && this.mixedUp(method, Number(tag)) ? this.head : this.named(tag);
    if (block === undefined) return undefined;
    if (method === 'eth_getBlockReceipts') return this.receipts(block);
    if (method === 'eth_getBlockByNumber') {
      return { number: hex(block), hash: this.hash(block), timestamp: hex(this.time(block) / SECOND) };
    }
    if (method === 'eth_call') {
      const { to, data } = params[0] as { to: string; data: string };
      expect([to.toLowerCase(), data]).toEqual([this.coin, `0x70a08231${word(this.payTo).slice(2)}`]);
      return block < 10 ? '0x' : hex(this.balance(block)); // the coin was deployed in block 10
    }
    if (method === 'eth_getTransactionCount') {
      expect(String(params[0]).toLowerCase()).toBe(this.payTo);
      const own = this.moves.filter((m) => m.from === this.payTo && !m.nonce && m.block <= block);
      return hex(new Set(own.map((m) => m.tx)).size);
    }
    throw new Error(`the fake node was asked for ${method}`);
  }

  receipts(block: number): unknown[] {
    const logs = (address: string, m: Omit<Move, 'block' | 'tx'>) => {
      const used = m.nonce ? [{ address, topics: [AUTHORIZATION_USED, word(m.from), m.nonce], data: '0x' }] : [];
      const transfer = { address, topics: [TRANSFER, word(m.from), word(m.to)], data: hex(m.value) };
      return this.authorizationFirst ? [...used, transfer] : [transfer, ...used];
    };
    const byTx = new Map<string, unknown[]>();
    for (const m of this.moves.filter((x) => x.block === block)) {
      byTx.set(m.tx, [...(byTx.get(m.tx) ?? []), ...logs(this.coin, m)]);
    }
    // Every block also carries a worthless coin that copies the same two events.
    byTx.set(txHash(0xbad), logs(wallet(0xbad), { from: OUTSIDE, to: this.payTo, value: 5_000_000, nonce: nonce(0xbad) }));
    return [...byTx].map(([transactionHash, l]) => ({ transactionHash, logs: l }));
  }
}

// ──────────────────────────────────── Circle, and the live 402s ────────────────────────────────────

class Circle {
  readonly rail = 'op-gateway-usdc';
  readonly network = 'eip155:10';
  readonly payTo = wallet(0xc1);
  transfers: Array<Record<string, string>> = [];
  paidOut = 0;
  skew = 0;

  pay(ago: number, n: number, payer: string, amount: number, status = 'completed'): Payment {
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const paidAt = NOW - ago;
    this.transfers.push({
      id, status, token: 'USDC', sendingNetwork: this.network, recipientNetwork: this.network,
      fromAddress: payer, toAddress: this.payTo, amount: String(amount), nonce: nonce(n),
      createdAt: new Date(paidAt).toISOString(),
    });
    return { rail: this.rail, payer, nonce: nonce(n), amount, ref: id, paidAt };
  }

  /** Two to a page, newest first, whatever page size was asked for. */
  list(url: URL): Response {
    expect(url.searchParams.get('to')?.toLowerCase()).toBe(this.payTo);
    const from = Number(url.searchParams.get('pageAfter') ?? 0);
    const all = [...this.transfers].sort((a, b) => b.createdAt!.localeCompare(a.createdAt!));
    const page = (after: number) => {
      const u = new URL(url);
      u.searchParams.set('pageAfter', String(after));
      return `<${u.href}>`;
    };
    const links = [`${page(from)}; rel="self"`, `${page(0)}; rel="first"`];
    if (from + 2 < all.length) links.push(`${page(from + 2)}; rel="next"`);
    return Response.json({ transfers: all.slice(from, from + 2) }, { headers: { link: links.join(', ') } });
  }

  balances(): Response {
    const credited = this.transfers.filter((t) => t.status === 'completed').reduce((s, t) => s + Number(t.amount), 0);
    const held = ((credited - this.paidOut + this.skew) / 1e6).toFixed(6);
    return Response.json({
      token: 'USDC',
      balances: [{ domain: 0, depositor: this.payTo, balance: '0' }, { domain: 2, depositor: this.payTo, balance: held, pendingBatch: '0' }],
    });
  }
}

let base: Chain;
let xlayer: Chain;
let circle: Circle;
/** What the live 402s offer, by mount. */
let offers: Record<string, unknown[]>;
/** Answers in place of the world when it returns something. */
let fault: (ask: { host: string; path: string; method?: string; params: unknown[] }) => Response | undefined;
let asked: string[] = [];

/** The live 402s spell their addresses in mixed case; logs and ledger rows are lower case. */
const mixed = (address: string) => address.toUpperCase().replace('0X', '0x');
const accept = (c: { network: string; payTo: string }, name: string, asset = wallet(0xee)) =>
  ({ scheme: 'exact', network: c.network, asset: mixed(asset), amount: '20000', payTo: mixed(c.payTo), extra: { name, version: '2' } });

/** How Base's public node refuses a hash it does not know. */
const unknownBlock = () => Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32001, message: 'block not found' } });

async function world(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  asked.push(`${url.host}${url.pathname}${body.method ? ` ${body.method}` : ''}`);
  const broken = fault({ host: url.host, path: url.pathname, method: body.method, params: body.params ?? [] });
  if (broken) return broken;
  if (url.host === 'mainnet.base.org' || url.host === 'rpc.xlayer.tech') {
    const result = (url.host === 'mainnet.base.org' ? base : xlayer).answer(body.method, body.params);
    return result === undefined ? unknownBlock() : Response.json({ jsonrpc: '2.0', id: body.id, result });
  }
  if (url.host === 'gateway-api.circle.com') {
    if (url.pathname === '/v1/x402/transfers') return circle.list(url);
    if (url.pathname === '/v1/balances') return circle.balances();
  }
  if (url.host === 'api.algovault.com' && offers[url.pathname]) {
    const challenge = { x402Version: 2, accepts: offers[url.pathname] };
    // The two mounts really do differ: one answers in the body, the other in the header.
    return url.pathname.startsWith('/a2mcp/')
      ? Response.json({}, { status: 402, headers: { 'payment-required': Buffer.from(JSON.stringify(challenge)).toString('base64') } })
      : Response.json(challenge, { status: 402 });
  }
  throw new Error(`nothing in this world answers ${url.href}`);
}

// ─────────────────────────────────────── the ledger and the runs ───────────────────────────────────

const FAST = { perSecond: 1e6, attempts: 2, backoffMs: 1, timeoutMs: 5000 };
let dir = '';
let script: typeof import('../../src/scripts/x402-channel-record.js');
let backfill: typeof import('../../src/scripts/backfill-x402-payer-wallet.js');
let lib: typeof import('../../src/lib/x402-channel-record.js');
let db: typeof import('../../src/lib/performance-db.js');
let store: typeof import('../../src/lib/x402-idempotency-store.js');
let lines: string[] = [];

interface Row {
  nonce: string; payer_wallet: string; tool: string; amount: string;
  settlement_state: string; rail: string; settlement_ref: string | null; created_at: string;
}
const dbTime = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const rowFor = (p: Payment): Row => ({
  nonce: p.nonce, payer_wallet: p.payer, tool: 'get_trade_signal', amount: String(p.amount),
  settlement_state: p.payer === OURS ? 'OPERATOR' : 'SETTLED', rail: p.rail, settlement_ref: p.ref, created_at: dbTime(p.paidAt),
});
const COLUMNS = ['nonce', 'payer_wallet', 'tool', 'amount', 'settlement_state', 'rail', 'settlement_ref', 'created_at'] as const;

async function seed(rows: Row[]): Promise<void> {
  for (const r of rows) {
    await db.dbQuery(
      `INSERT INTO processed_x402_payments (${COLUMNS.join(', ')}) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING nonce`,
      COLUMNS.map((c) => r[c]),
    );
  }
}
const ledger = () => db.dbQuery<Row>(`SELECT ${COLUMNS.join(', ')} FROM processed_x402_payments ORDER BY created_at, nonce`);
const inOrder = (rows: Row[]) => [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.nonce.localeCompare(b.nonce));

async function run(...argv: string[]) {
  lines = [];
  const code = await script.main(argv, FAST);
  const json = lines.find((l) => l.startsWith('{'));
  return { code, verdict: lines.at(-1), text: lines.join('\n'), json: json ? JSON.parse(json) : undefined };
}
const PASS = { code: 0, verdict: 'X402_CHANNEL_RECORD_VERDICT=PASS' };
const FAIL = { code: 1, verdict: 'X402_CHANNEL_RECORD_VERDICT=FAIL' };
const INDETERMINATE = { code: 3, verdict: 'X402_CHANNEL_RECORD_VERDICT=INDETERMINATE' };

/** Two payments on each rail: one from outside, one of ours. In time order. */
let paid: Payment[];

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cqs-channel-record-'));
  for (const name of ['DATABASE_URL', 'X402_WALLET_ADDRESS', 'CIRCLE_GATEWAY_ENABLED', 'OKX_AI_ENABLED', 'X402_PUBLIC_BASE_URL', 'BASE_RPC_URL', 'XLAYER_RPC']) vi.stubEnv(name, '');
  vi.stubEnv('PERFORMANCE_DB_PATH', path.join(dir, 'ledger.db'));
  script = await import('../../src/scripts/x402-channel-record.js');
  backfill = await import('../../src/scripts/backfill-x402-payer-wallet.js');
  lib = await import('../../src/lib/x402-channel-record.js');
  db = await import('../../src/lib/performance-db.js');
  store = await import('../../src/lib/x402-idempotency-store.js');
  store.ensureProcessedX402PaymentsSchema();
});

beforeEach(async () => {
  vi.stubEnv('PERFORMANCE_DB_PATH', path.join(dir, 'ledger.db'));
  await db.dbQuery('DELETE FROM processed_x402_payments RETURNING nonce');
  base = new Chain('base-usdc', 'eip155:8453', 'USD Coin', wallet(0xb0), wallet(0xb1));
  xlayer = new Chain('xlayer-usdt0', 'eip155:196', 'USD₮0', wallet(0xd0), wallet(0xd1));
  circle = new Circle();
  offers = {
    '/x402/get_trade_signal': [accept(base, base.coinName, base.coin), accept(circle, 'GatewayWalletBatched')],
    '/a2mcp/get_trade_call': [accept(xlayer, xlayer.coinName, xlayer.coin)],
  };
  fault = () => undefined;
  asked = [];
  paid = [
    base.pay(30 * DAY, 1, OURS, 20_000),
    circle.pay(20 * DAY, 2, OUTSIDE, 20_000),
    xlayer.pay(10 * DAY, 3, OUTSIDE, 10_000),
    base.pay(5 * DAY, 4, OUTSIDE_2, 10_000),
    circle.pay(2 * DAY, 5, OURS, 20_000),
    xlayer.pay(120 * MINUTE, 6, OUTSIDE_2, 20_000),
  ];
  vi.stubGlobal('fetch', world);
  vi.spyOn(console, 'log').mockImplementation((...a) => { lines.push(a.join(' ')); });
  vi.spyOn(console, 'error').mockImplementation((...a) => { lines.push(a.join(' ')); });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db.closeDbAsync();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** From here on, opening the ledger throws. */
async function ledgerCannotOpen(): Promise<void> {
  await db.closeDbAsync();
  vi.stubEnv('PERFORMANCE_DB_PATH', dir);
}

/** The payments of a `--json` run, back in the shape the world made them. */
const listed = (json: { payments: Array<Record<string, unknown>> }) =>
  json.payments.map((p) => ({ rail: p.rail, payer: p.payer, nonce: p.nonce, amount: p.amount, ref: p.ref, paidAt: Date.parse(String(p.paid_at)) }));

describe('AC2.1 — what the channels say', () => {
  it('lists every payment on every rail, and `--channels-only` never opens the ledger', async () => {
    await ledgerCannotOpen();
    const r = await run('--channels-only', '--json');
    expect(r).toMatchObject(PASS);
    expect(listed(r.json)).toEqual(paid);
    expect(r.json.payments.map((p: { ours: boolean }) => p.ours)).toEqual([true, false, false, false, true, false]);
    expect(r.json.ledger).toBeNull();
    expect(r.json.differences).toBeNull();
  });

  it('counts only transfers their payer authorized, and still adds up', async () => {
    const tx = txHash(0x70);
    // Top-ups and payouts of our own, one of them to ourselves, and one relayed on our signature.
    base.move(9 * DAY, { tx: txHash(0x71), from: OUTSIDE, to: base.payTo, value: 5_000_000 });
    base.move(8 * DAY, { tx: txHash(0x72), from: base.payTo, to: base.payTo, value: 1_000_000 });
    base.move(7 * DAY, { tx: txHash(0x73), from: base.payTo, to: OUTSIDE, value: 3_930_000 });
    base.move(6 * DAY, { tx: txHash(0x74), from: base.payTo, to: OUTSIDE, value: 1, nonce: nonce(0x74) });
    // One transaction: a plain transfer by a payer who then pays us twice, and another payer beside them.
    base.move(4 * DAY, { tx, from: OUTSIDE, to: base.payTo, value: 7 });
    const extra = [
      base.pay(4 * DAY, 0x75, OUTSIDE, 20_000, tx),
      base.pay(4 * DAY, 0x76, OUTSIDE, 10_000, tx),
      base.pay(4 * DAY, 0x77, OUTSIDE_2, 20_000, tx),
    ];
    // Circle never charged this one.
    circle.pay(3 * DAY, 0x78, OUTSIDE, 20_000, 'failed');
    circle.paidOut = 15_000;

    const r = await run('--channels-only', '--json');
    expect(r).toMatchObject(PASS);
    const byNonce = (a: Payment, b: Payment) => a.nonce.localeCompare(b.nonce);
    expect(listed(r.json).sort(byNonce)).toEqual([...paid, ...extra].sort(byNonce));
    expect(r.json.rails['base-usdc'].balance).toEqual({ opening: 0, in: 6_080_007, out: 4_930_001, closing: 1_150_006 });
    expect(r.json.rails['op-gateway-usdc'].balance).toEqual({ opening: 0, in: 40_000, out: 15_000, closing: 25_000 });
  });

  it('gives every payer in one transaction his own nonce, also when the coin logs the transfer first', async () => {
    xlayer.authorizationFirst = false;
    const tx = txHash(0x79);
    const two = [xlayer.pay(4 * DAY, 0x79, OUTSIDE, 10_000, tx), xlayer.pay(4 * DAY, 0x7a, OUTSIDE_2, 20_000, tx)];
    const r = await run('--channels-only', '--json');
    expect(r).toMatchObject(PASS);
    expect(listed(r.json)).toEqual([...paid.slice(0, 4), ...two, ...paid.slice(4)]);
  });

  // Base's public node does this: the figures are at the top of x402-channel-record.ts.
  it.each([2, 3, 7])('gives every payment when a node that is asked by number tells of today for one block in %i', async (oneIn) => {
    // This one was paid out again in full, so that only our transaction count tells that anything happened.
    const spent = base.pay(25 * DAY, 0x7b, OUTSIDE, 50_000);
    base.move(22 * DAY, { tx: txHash(0x7c), from: base.payTo, to: OUTSIDE, value: 50_000 });
    for (const chain of [base, xlayer]) {
      chain.mixedUp = (method, block) => ['eth_call', 'eth_getTransactionCount'].includes(method) && block % oneIn === 0;
    }
    const r = await run('--channels-only', '--json');
    expect(r.json.problems).toEqual([]);
    expect(r).toMatchObject(PASS);
    expect(listed(r.json)).toEqual([paid[0], spent, ...paid.slice(1)]);
    expect(r.json.rails['base-usdc'].balance).toEqual({ opening: 0, in: 80_000, out: 50_000, closing: 30_000 });
  });

  it('`--since` reads the window alone, whatever the block time was', async () => {
    const r = await run('--channels-only', '--json', '--since', new Date(NOW - 7 * DAY).toISOString());
    expect(r).toMatchObject(PASS);
    expect(listed(r.json)).toEqual(paid.slice(3));
    expect(r.json.rails['base-usdc'].balance.opening).toBe(20_000);
  });

  it('asks a node for no block twice', async () => {
    const blocks: string[] = [];
    fault = (a) => { if (a.method === 'eth_getBlockByNumber') blocks.push(`${a.host} ${a.params[0]}`); return undefined; };
    expect(await run('--channels-only', '--since', new Date(NOW - 7 * DAY).toISOString())).toMatchObject(PASS);
    expect(blocks.length).toBeGreaterThan(30);
    expect(blocks.filter((b, i) => blocks.indexOf(b) !== i)).toEqual([]);
  });

  it('takes the addresses from the config when this host has it, and asks no 402', async () => {
    vi.resetModules();
    const here: Record<string, string> = {
      X402_WALLET_ADDRESS: wallet(0xb1), CIRCLE_GATEWAY_ENABLED: 'true', CIRCLE_GATEWAY_NETWORK: 'eip155:10',
      CIRCLE_GATEWAY_FACILITATOR_URL: 'https://gateway-api.circle.com', CIRCLE_GATEWAY_SELLER_ADDRESS: circle.payTo,
      OKX_AI_ENABLED: 'true', OKX_API_KEY: 'k', OKX_SECRET_KEY: 's', OKX_PASSPHRASE: 'p', OKX_A2MCP_PAYTO: wallet(0xd1),
    };
    for (const [k, v] of Object.entries(here)) vi.stubEnv(k, v);
    try {
      const { liveChannels } = await import('../../src/lib/x402-channel-record.js');
      const { channels, source } = await liveChannels(FAST);
      expect(channels.map((c) => [c.rail, c.payTo])).toEqual([
        ['base-usdc', wallet(0xb1)], ['op-gateway-usdc', circle.payTo], ['xlayer-usdt0', wallet(0xd1)],
      ]);
      expect(source).toMatch(/config/);
      expect(asked).toEqual([]);
    } finally {
      for (const k of Object.keys(here)) vi.stubEnv(k, '');
    }
  });
});

describe('AC2.2 — each difference by its name', () => {
  it('a ledger that says the same is a PASS, with the counts it was judged on', async () => {
    await seed(paid.map(rowFor));
    const r = await run('--json');
    expect(r).toMatchObject(PASS);
    expect(r.json.differences).toEqual([]);
    for (const rail of ['base-usdc', 'op-gateway-usdc', 'xlayer-usdt0']) {
      const { channel, ledger: rows } = r.json.rails[rail];
      expect(rows, rail).toEqual(channel);
      expect(channel.count, rail).toBe(2);
    }
    expect(r.json.rails['base-usdc'].channel).toEqual({ count: 2, amount: 30_000, ours: { count: 1, amount: 20_000 }, outside: { count: 1, amount: 10_000 } });
  });

  const planted: Array<[string, string, (rows: Row[]) => unknown]> = [
    ['MISSING', 'a payment with no row', (rows) => rows.splice(2, 1)],
    ['WRONG_RAIL', 'a Gateway payment filed under Base', (rows) => { rows[1]!.rail = 'base-usdc'; }],
    ['WRONG_STATE', 'a payment still waiting for its settle', (rows) => { rows[2]!.settlement_state = 'CLAIMED_PENDING'; }],
    ['WRONG_STATE', 'one of our own payments counted as revenue', (rows) => { rows[0]!.settlement_state = 'SETTLED'; }],
    ['WRONG_AMOUNT', 'an amount one unit off', (rows) => { rows[3]!.amount = '10001'; }],
    ['WRONG_REF', 'no reference', (rows) => { rows[4]!.settlement_ref = null; }],
    ['WRONG_REF', "another payment's reference", (rows) => { rows[4]!.settlement_ref = rows[1]!.settlement_ref; }],
    ['WRONG_PAYER', 'a row without a payer, found by its nonce', (rows) => { rows[3]!.payer_wallet = ''; }],
    ['EXTRA', 'a settled row no channel knows', (rows) => rows.push({ ...rows[2]!, nonce: nonce(0x90) })],
    ['EXTRA', 'an operator row no channel knows', (rows) => rows.push({ ...rows[0]!, nonce: nonce(0x91) })],
    ['EXTRA', 'a settled row on no rail at all', (rows) => rows.push({ ...rows[2]!, nonce: nonce(0x92), rail: 'unknown' })],
    ['EXTRA', 'a settled row whose time cannot be read', (rows) => rows.push({ ...rows[2]!, nonce: nonce(0x93), created_at: 'a while ago' })],
  ] as never;
  it.each(planted)('%s: %s', async (name, _what, plant) => {
    const rows = paid.map(rowFor);
    plant(rows);
    await seed(rows);
    const r = await run('--json');
    expect(r.json.differences.map((d: { names: string[] }) => d.names)).toEqual([[name]]);
    expect(r).toMatchObject(FAIL);
  });

  it('names every way one row is wrong, and prints no full wallet', async () => {
    const rows = paid.map(rowFor);
    Object.assign(rows[1]!, { rail: 'base-usdc', settlement_state: 'CLAIMED_EXPIRED', settlement_ref: null });
    await seed(rows);
    const r = await run();
    expect(r).toMatchObject(FAIL);
    expect(r.text).toMatch(/WRONG_RAIL \+ WRONG_STATE \+ WRONG_REF/);
    expect(r.text).toContain(paid[1]!.ref);
    expect(r.text).toMatch(/op-gateway-usdc +channel 2 = 40000 .*ledger 1 = 20000/);
    for (const w of [OURS, OUTSIDE, OUTSIDE_2, base.payTo, xlayer.payTo, circle.payTo]) expect(r.text).not.toContain(w);
  });

  it('counts unpaid rows and faults none of them, nor anything younger than ten minutes', async () => {
    const rows = paid.map(rowFor);
    // A claim keeps the nonce as the client spelled it, so one payment can have two: the one that settled counts.
    rows.push({ ...rows[0]!, settlement_state: 'CLAIMED_PENDING', settlement_ref: null, created_at: dbTime(paid[0]!.paidAt - MINUTE) });
    rows[0]!.nonce = rows[0]!.nonce.toUpperCase().replace('0X', '0x');
    rows[2]!.created_at = dbTime(paid[2]!.paidAt - 5 * MINUTE); // claimed before it settled
    const unpaid = (n: number, settlement_state: string) => ({ ...rows[3]!, nonce: nonce(n), settlement_state, settlement_ref: null });
    rows.push(unpaid(0x80, 'CLAIMED_EXPIRED'), unpaid(0x81, 'CLAIMED_EXPIRED'), unpaid(0x82, 'CLAIMED_PENDING'));
    rows.push({ ...rows[3]!, nonce: nonce(0x83), created_at: dbTime(NOW - 2 * MINUTE) }); // its payment may not show yet
    await seed(rows);
    xlayer.pay(5 * MINUTE, 0x84, OUTSIDE, 20_000); // its row may not be written yet
    const r = await run('--json');
    expect(r).toMatchObject(PASS);
    expect(r.json.unpaid_rows).toEqual({ CLAIMED_EXPIRED: 2, CLAIMED_PENDING: 2 });
    expect(r.json.too_new).toBe(1);
  });

  it('`--since` between a payment and its row judges neither', async () => {
    const rows = paid.map(rowFor);
    rows[2]!.created_at = dbTime(paid[2]!.paidAt + 5 * SECOND); // an okx.ai row is written after its settle
    await seed(rows);
    const r = await run('--json', '--since', new Date(paid[2]!.paidAt + 2 * SECOND).toISOString());
    expect(r).toMatchObject(PASS);
    expect(listed(r.json)).toEqual(paid.slice(3));
    expect(r.json.ledger.rows).toBe(3);
  });

  it('one row explains one payment: the same authorization on two rails is missing once', async () => {
    const twin = base.pay(15 * DAY, 3, OUTSIDE, 10_000, txHash(0x99)); // the older one does not take the other's row
    await seed(paid.map(rowFor));
    const r = await run('--json');
    expect(r).toMatchObject(FAIL);
    expect(r.json.differences).toMatchObject([{ names: ['MISSING'], rail: 'base-usdc', ref: twin.ref }]);
  });
});

describe('AC2.2 — what was not read in full is never a finding', () => {
  const down = () => new Response('upstream is down', { status: 503 });
  const byHash = (a: { params: unknown[] }) => JSON.stringify(a.params).includes('"blockHash"');
  const cut: Array<[string, RegExp, () => unknown]> = [
    ['a chain whose sum is off by 1', /base-usdc: block \d+ does not add up/, () => { base.skew = { from: 4000, to: Infinity, by: 1 }; }],
    ['a balance that strays by 1 and comes back', /xlayer-usdt0: block \d+ does not add up/, () => { xlayer.skew = { from: 4000, to: 5000, by: 1 }; }],
    ['Circle holding 1 more than its list explains', /op-gateway-usdc: does not add up/, () => { circle.skew = 1; }],
    ['a Circle page that does not answer', /transfer list, page 2: HTTP 503/, () => { let page = 0; fault = (a) => (a.path === '/v1/x402/transfers' && page++ > 0 ? down() : undefined); circle.pay(DAY, 0x60, OUTSIDE, 1); }],
    ['a Circle page that is silently gone', /op-gateway-usdc: does not add up/, () => { circle.pay(DAY, 0x60, OUTSIDE, 1); circle.list = (u) => { const r = Circle.prototype.list.call(circle, u); r.headers.delete('link'); return r; }; }],
    ['a Circle list that leads back to itself', /page 2 leads nowhere new/, () => { circle.list = (u) => Response.json({ transfers: [] }, { headers: { link: `<${u.href}>; rel="next"` } }); }],
    ['a transfer state nobody has seen', /is reversed on eip155:10/, () => { circle.transfers[0]!.status = 'reversed'; }],
    ['a dead node', /rpc\.xlayer\.tech eth_getBlockByNumber: HTTP 503/, () => { fault = (a) => (a.host === 'rpc.xlayer.tech' ? down() : undefined); }],
    ['a node that refuses one block', /eth_getBlockReceipts: HTTP 429, error -32011/, () => { fault = (a) => (a.host === 'mainnet.base.org' && a.method === 'eth_getBlockReceipts' ? Response.json({ error: { code: -32011 } }, { status: 429 }) : undefined); }],
    ['a node without the past', /does not remember block 1/, () => { base.answer = (m, p) => (m === 'eth_call' ? hex(30_000) : Chain.prototype.answer.call(base, m, p)); }],
    ['a node that knows no balance by hash', /xlayer-usdt0: rpc\.xlayer\.tech eth_call: HTTP 200, error -32001/, () => { fault = (a) => (a.host === 'rpc.xlayer.tech' && a.method === 'eth_call' && byHash(a) ? unknownBlock() : undefined); }],
    ['one wrong balance, asked for by hash', /base-usdc: block \d+ does not add up: 20000 \+ 0 in − 0 out is not 30000/, () => { let wrong = 0; fault = (a) => (a.host === 'mainnet.base.org' && byHash(a) && base.answer(a.method!, a.params) === hex(20_000) && wrong++ === 0 ? Response.json({ result: hex(30_000) }) : undefined); }],
    ['a node that gives its newest block, whichever is asked for', /base-usdc: mainnet\.base\.org eth_getBlockByNumber: block 6000 in place of \d+/, () => { base.mixedUp = (m) => m === 'eth_getBlockByNumber'; }],
    ['a node that is behind', /is behind: its newest block is from/, () => { xlayer.head = xlayer.blockAt(NOW - 30 * MINUTE); }],
    ['a 402 on a rail the ledger cannot name', /offers Another Dollar on eip155:196/, () => { offers['/a2mcp/get_trade_call']!.push(accept(xlayer, 'Another Dollar')); }],
    ['a 402 that is not one', /HTTP 200, not a 402/, () => { fault = (a) => (a.path === '/x402/get_trade_signal' ? Response.json({ accepts: offers[a.path] }) : undefined); }],
    ['a 402 that offers nothing', /a 402 that offers nothing/, () => { fault = (a) => (a.path === '/x402/get_trade_signal' ? Response.json({ accepts: [] }, { status: 402 }) : undefined); }],
    ['a rail the ledger names and nothing offers', /the ledger has rows on xlayer-usdt0/, () => { offers['/a2mcp/get_trade_call'] = [accept(base, base.coinName, base.coin)]; }],
    ['a ledger that cannot be opened', /unable to open database/, () => ledgerCannotOpen()],
  ];
  it.each(cut)('%s: INDETERMINATE, no difference, nothing written', async (_what, why, breakIt) => {
    const rows = paid.map(rowFor);
    rows[3]!.amount = '1';
    await seed([rows[2]!, rows[3]!]); // much to report, if the reading could be trusted
    await breakIt();
    const r = await run('--execute', '--json');
    expect(r).toMatchObject(INDETERMINATE);
    expect(r.json.differences).toBeNull();
    expect(r.json.problems.join('\n')).toMatch(why);
    // What was not read has no figure, least of all a 0.
    const unread = Object.keys(r.json.rails).filter((rail) => r.json.problems.some((p: string) => p.startsWith(`${rail}: `)));
    for (const rail of unread) expect(r.json.rails[rail], rail).toMatchObject({ channel: null, balance: null });
    await db.closeDbAsync();
    vi.stubEnv('PERFORMANCE_DB_PATH', path.join(dir, 'ledger.db'));
    expect(await ledger()).toEqual(inOrder([rows[2]!, rows[3]!]));
  });

  type Ask = Parameters<typeof fault>[0];
  const once: Array<[string, (a: Ask) => boolean, () => Response]> = [
    ['fails', () => true, down],
    ['does not know a hash', byHash, unknownBlock],
    ['gives another block than the one asked for', (a) => a.method === 'eth_getBlockByNumber' && a.params[0] !== 'latest', () => Response.json({ result: base.answer('eth_getBlockByNumber', ['latest']) })],
  ];
  it.each(once)('an endpoint that %s once is asked again', async (_what, about, wrong) => {
    const failed = new Set<string>();
    fault = (a) => {
      const ask = JSON.stringify(a);
      if (!about(a) || failed.has(ask)) return undefined;
      failed.add(ask);
      return wrong();
    };
    const r = await run('--channels-only', '--json');
    expect(r.json.problems).toEqual([]);
    expect(r).toMatchObject(PASS);
    expect(listed(r.json)).toEqual(paid);
    expect(failed.size).toBeGreaterThan(50);
  });

  it('an endpoint that was given up is not asked again', async () => {
    let refused = '';
    const calls: string[] = [];
    fault = (a) => {
      if (a.host !== 'mainnet.base.org' || a.method !== 'eth_call') return undefined;
      const block = JSON.stringify(a.params[1]);
      if (calls.push(block) === 8) refused = block; // half way: two halves are searched at once
      return block === refused ? down() : undefined;
    };
    expect(await run('--channels-only')).toMatchObject(INDETERMINATE);
    // One more can already be on its way when the last attempt fails.
    expect(calls.length - 1 - calls.lastIndexOf(refused)).toBeLessThanOrEqual(1);
  });

  it('names a failing node by its host: its address can hold a key', async () => {
    vi.stubEnv('BASE_RPC_URL', 'https://user:s3cret@mainnet.base.org/v2/s3cret');
    fault = (a) => { if (a.host === 'mainnet.base.org') throw new TypeError('could not reach https://mainnet.base.org/v2/s3cret'); return undefined; };
    const r = await run('--channels-only');
    vi.stubEnv('BASE_RPC_URL', '');
    expect(r).toMatchObject(INDETERMINATE);
    expect(r.text).toContain('mainnet.base.org');
    expect(r.text).not.toContain('s3cret');
  });
});

describe('AC2.3 — `--execute`', () => {
  const tools = () => {
    const file = path.join(dir, 'tools.json');
    fs.writeFileSync(file, JSON.stringify({ [paid[2]!.ref.toUpperCase().replace('0X', '0x')]: 'scan_funding_arb' }));
    return file;
  };

  it('corrects mislabelled, payer-less and missing rows, leaves the EXTRA, and writes nothing the second time', async () => {
    const more = circle.pay(15 * DAY, 7, OURS, 20_000);
    const rows = [paid[0]!, paid[1]!, paid[3]!, paid[4]!, more].map(rowFor);
    Object.assign(rows[1]!, { rail: 'base-usdc', settlement_state: 'CLAIMED_UNSETTLED', settlement_ref: null });
    Object.assign(rows[3]!, { rail: 'base-usdc', settlement_state: 'CLAIMED_EXPIRED', settlement_ref: null });
    Object.assign(rows[4]!, { rail: 'base-usdc', settlement_state: 'CLAIMED_EXPIRED', settlement_ref: null });
    Object.assign(rows[2]!, { payer_wallet: '', settlement_state: 'CLAIMED_UNSETTLED', settlement_ref: null });
    const extra = { ...rows[0]!, nonce: nonce(0x90), settlement_ref: txHash(0x90), tool: 'get_market_regime' };
    const unpaidRow = { ...rows[0]!, nonce: nonce(0x91), settlement_ref: null, settlement_state: 'CLAIMED_EXPIRED' };
    await seed([...rows, extra, unpaidRow]);

    const first = await run('--execute', '--json', '--tools', tools());
    expect(first).toMatchObject(FAIL); // the EXTRA stays, and somebody has to look at it
    expect(first.json.differences).toMatchObject([{ names: ['EXTRA'], nonce: extra.nonce }]);
    expect(first.json.written).toBe(6);
    const right = [...paid, more].map(rowFor);
    right[2]!.tool = 'scan_funding_arb'; // named by the file
    right[5]!.tool = 'unattributed'; // named by nothing
    expect(await ledger()).toEqual(inOrder([...right, extra, unpaidRow]));

    const second = await run('--execute', '--json');
    expect(second).toMatchObject(FAIL);
    expect(second.json.written).toBe(0);
    expect(await ledger()).toEqual(inOrder([...right, extra, unpaidRow]));
  });

  it('is a PASS once nothing is left to correct', async () => {
    expect(await run('--execute')).toMatchObject(PASS);
    expect((await ledger()).length).toBe(paid.length);
    expect(await run()).toMatchObject(PASS);
  });

  it('writes nothing without the flag', async () => {
    expect(await run()).toMatchObject(FAIL);
    expect(await ledger()).toEqual([]);
  });

  it('does not overwrite a row that changed after it was read', async () => {
    await seed([paid[1]!, paid[3]!].map((p) => ({ ...rowFor(p), settlement_state: 'CLAIMED_PENDING', settlement_ref: null })));
    // The app settles the second row while the first one is being corrected.
    db.dbExec(`CREATE TRIGGER meanwhile AFTER UPDATE ON processed_x402_payments WHEN NEW.nonce = '${paid[1]!.nonce}' BEGIN
      UPDATE processed_x402_payments SET settlement_state = 'SETTLED', settlement_ref = 'by the app' WHERE nonce = '${paid[3]!.nonce}'; END`);
    try {
      const r = await run('--execute', '--json');
      expect(r.json.corrections.filter((c: { outcome: string }) => c.outcome !== 'written')).toMatchObject([
        { nonce: paid[3]!.nonce, outcome: 'not written: the row changed since it was read' },
      ]);
      expect(r.json.differences).toMatchObject([{ names: ['WRONG_REF'], nonce: paid[3]!.nonce, row: { ref: 'by the app' } }]);
    } finally {
      db.dbExec('DROP TRIGGER meanwhile');
    }
  });

  it('a row the database refuses does not stop the others, and the next run finishes the job', async () => {
    await seed([{ ...rowFor(paid[3]!), amount: '1' }]);
    db.dbExec(`CREATE TRIGGER no_insert BEFORE INSERT ON processed_x402_payments WHEN NEW.nonce = '${paid[1]!.nonce}' BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    db.dbExec(`CREATE TRIGGER no_update BEFORE UPDATE ON processed_x402_payments WHEN NEW.nonce = '${paid[3]!.nonce}' BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    try {
      const r = await run('--execute', '--json');
      expect(r).toMatchObject(FAIL);
      expect(r.json.written).toBe(paid.length - 2);
      expect(r.json.differences).toMatchObject([
        { names: ['MISSING'], nonce: paid[1]!.nonce }, { names: ['WRONG_AMOUNT'], nonce: paid[3]!.nonce },
      ]);
      expect((await run('--execute')).text.match(/not written/g)).toHaveLength(2);
    } finally {
      db.dbExec('DROP TRIGGER no_insert');
      db.dbExec('DROP TRIGGER no_update');
    }
    const next = await run('--execute', '--json');
    expect(next).toMatchObject(PASS);
    expect(next.json.written).toBe(2);
  });
});

describe('the self-test, and the flags', () => {
  it('passes, needs no network, and fails when the comparison is broken', async () => {
    fault = () => { throw new Error('the self-test asked the network'); };
    expect(await run('--self-test')).toMatchObject({ code: 0, verdict: 'X402_CHANNEL_RECORD_SELFTEST_VERDICT=PASS' });
    expect(asked).toEqual([]);
    expect(lib.selfTest(lib.compareLedger)).toEqual([]);
    // A comparison that never finds anything, and one that forgets a single name.
    const blind: typeof lib.compareLedger = (...a) => ({ ...lib.compareLedger(...a), findings: [] });
    const noRef: typeof lib.compareLedger = (...a) => {
      const c = lib.compareLedger(...a);
      return { ...c, findings: c.findings.filter((f) => !f.names.includes('WRONG_REF')) };
    };
    expect(lib.selfTest(blind).length).toBeGreaterThan(5);
    expect(lib.selfTest(noRef).length).toBeGreaterThan(0);
  });

  it.each([
    ['an unknown flag', ['--excute']],
    ['a stray word', ['execute']],
    ['a write without a ledger', ['--execute', '--channels-only']],
    ['a date that is not one', ['--since', 'last week']],
    ['a time without a zone', ['--since', '2026-06-01T00:00:00']],
    ['a window that has not started', ['--since', new Date(NOW - 5 * MINUTE).toISOString()]],
    ['a tools file that is not there', ['--execute', '--tools', '/nonexistent/tools.json']],
  ])('%s: INDETERMINATE before anything is read or written', async (_what, argv) => {
    expect(await run(...argv)).toMatchObject(INDETERMINATE);
    expect(asked).toEqual([]);
    expect(await ledger()).toEqual([]);
  });

  it('refuses a tool name the ledger does not use', async () => {
    const file = path.join(dir, 'bad-tools.json');
    fs.writeFileSync(file, JSON.stringify({ [paid[0]!.ref]: 'get_trade_call' }));
    expect(await run('--execute', '--tools', file)).toMatchObject(INDETERMINATE);
    expect(await ledger()).toEqual([]);
  });
});

describe('backfill-x402-payer-wallet reads through the same channels', () => {
  const runBackfill = async (...argv: string[]) => {
    lines = [];
    await backfill.main(argv, FAST);
    return lines.join('\n');
  };

  it('`--classify --execute` judges a payment on any rail, and a row nobody paid', async () => {
    const rows = paid.map((p) => ({ ...rowFor(p), settlement_state: 'CLAIMED_PENDING' }));
    rows.push({ ...rows[0]!, nonce: nonce(0x90) });
    await seed(rows);
    const out = await runBackfill('--classify', '--execute');
    expect(out).toContain('CLASSIFY tally: SETTLED=4 OPERATOR=2 CLAIMED_UNSETTLED=1 UNRESOLVABLE=0 (total=7)');
    expect(out.split('\n').at(-1)).toBe('X402_SETTLEMENT_VERDICT=COMPLETE');
    expect((await ledger()).map((r) => [r.nonce, r.settlement_state])).toEqual(
      inOrder(rows).map((r) => [r.nonce, r.nonce === nonce(0x90) ? 'CLAIMED_UNSETTLED' : r.payer_wallet === OURS ? 'OPERATOR' : 'SETTLED']),
    );
  });

  const unsure: Array<[string, Partial<Row>, () => void]> = [
    ['its payment may be on the channel that did not answer', { rail: 'base-usdc' }, () => { fault = (a) => (a.host === 'rpc.xlayer.tech' ? new Response('', { status: 503 }) : undefined); }],
    ['nothing offers its rail', {}, () => { offers['/a2mcp/get_trade_call'] = [accept(base, base.coinName, base.coin)]; }],
    ['its payment may not show yet', { nonce: nonce(0x90), created_at: dbTime(NOW - MINUTE) }, () => {}],
  ];
  it.each(unsure)('does not say "nobody paid" when it could not look: %s', async (_why, said, breakIt) => {
    const rows = [paid[0]!, paid[2]!].map((p) => ({ ...rowFor(p), settlement_state: 'CLAIMED_PENDING' }));
    Object.assign(rows[1]!, said);
    await seed(rows);
    breakIt();
    const out = await runBackfill('--classify', '--execute');
    expect(out).toContain('CLASSIFY tally: SETTLED=0 OPERATOR=1 CLAIMED_UNSETTLED=0 UNRESOLVABLE=1 (total=2)');
    expect(out.split('\n').at(-1)).toBe('X402_SETTLEMENT_VERDICT=INDETERMINATE');
    expect((await ledger()).map((r) => r.settlement_state)).toEqual(['OPERATOR', 'CLAIMED_PENDING']);
  });

  it('fills the payer of a row that has none, only with `--execute`, and once', async () => {
    const rows = [{ ...rowFor(paid[1]!), payer_wallet: '' }, { ...rowFor(paid[3]!), payer_wallet: '', nonce: nonce(0x90) }, rowFor(paid[4]!)];
    await seed(rows);
    expect(await runBackfill()).toContain('filled=1 unresolved=1 — DRY-RUN (pass --execute to write)');
    expect(await ledger()).toEqual(inOrder(rows));
    expect(await runBackfill('--execute')).toContain('filled=1 unresolved=1 — APPLIED');
    expect((await ledger()).map((r) => r.payer_wallet)).toEqual([OUTSIDE, '', OURS]);
    expect(await runBackfill('--execute')).toContain('filled=0 unresolved=1 — APPLIED');
  });
});
