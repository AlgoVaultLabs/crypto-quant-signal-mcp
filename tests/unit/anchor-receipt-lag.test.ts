/**
 * OPS-ANCHOR-RECEIPT-LAG-W1 — a Base RPC "not found" means NOT YET, never no.
 *
 * 2026-12-18 00:05Z: signal batch 251 was sent and mined 0.3 s later (block 71,809,661, status 1). The run stopped
 * 1.4 s after the send on `TransactionReceiptNotFoundError` from viem's `waitForTransactionReceipt`, so the public
 * batch stayed a day stale and MERKLE_PUBLISH_LIVENESS paged. mainnet.base.org is load-balanced and Base mines every
 * 0.2 s: one node shows the tx mined while another has no receipt yet, and viem's default replacement check reads
 * that as an error. Every test here drives REAL viem clients over a fake node that answers the way the incident did.
 *
 *   1. viem's own wait rejects that tx — the reason the anchor no longer uses it;
 *   2. the anchor's wait returns the receipt once it appears, and gives up only at its deadline;
 *   3. a whole run: PASS, where the old wait stopped INDETERMINATE with the incident's own log line;
 *   4. findPublished finds a root at Base's real 0.2 s cadence, at 2 s, and across a change between them;
 *   5. the gate: no raw viem receipt wait in src/ outside the named exemptions.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import {
  RpcRequestError,
  TransactionReceiptNotFoundError,
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  keccak256,
  toHex,
  type Hex,
} from 'viem';
import { base } from 'viem/chains';
import {
  runAnchor,
  viemAnchorChain,
  blockNearTime,
  ReceiptWaitTimeoutError,
  type AnchorChain,
  type AnchorLedger,
  type AnchoredTx,
  type AnchorPublicClient,
  type PendingBatch,
} from '../../src/lib/anchor-batch.js';
import { MERKLE_ROOT_REGISTRY_ABI, SIGNAL_REGISTRY } from '../../src/lib/onchain-registries.js';
import { memoryLock } from '../fixtures/anchor-world.js';

const REGISTRY = SIGNAL_REGISTRY.address!.toLowerCase() as Hex;
const PUBLISHER = `0x${'80'.repeat(20)}` as Hex;
const ZERO32 = `0x${'0'.repeat(64)}` as Hex;
const ROOT = `0x${'c4'.repeat(32)}` as Hex;
/** Batch 251's block, and Base's real timestamps around it: 0.2 s blocks, five to a second (read 2026-12-18). */
const E = 71_809_661n;
const tsBase = (n: bigint): bigint => 1_783_190_376n + (n - 2n) / 5n;

const blockJson = (n: bigint, ts: bigint, txs: unknown[] = []) => ({
  number: toHex(n), hash: keccak256(toHex(`block:${n}`)), parentHash: keccak256(toHex(`block:${n - 1n}`)), timestamp: toHex(ts),
  baseFeePerGas: toHex(5_000_000n), gasLimit: toHex(150_000_000n), gasUsed: toHex(0n), miner: `0x${'42'.repeat(20)}`,
  nonce: '0x0000000000000000', difficulty: '0x0', totalDifficulty: '0x0', extraData: '0x', size: '0x100',
  logsBloom: `0x${'00'.repeat(256)}`, sha3Uncles: ZERO32, stateRoot: ZERO32, receiptsRoot: ZERO32,
  transactionsRoot: ZERO32, mixHash: ZERO32, transactions: txs, uncles: [],
});
const txJson = (hash: Hex, n: bigint) => ({
  hash, blockHash: keccak256(toHex(`block:${n}`)), blockNumber: toHex(n), transactionIndex: '0x0', from: PUBLISHER,
  to: REGISTRY, nonce: toHex(291n), value: '0x0', input: '0x', gas: toHex(100_000n), gasPrice: toHex(6_000_000n),
  maxFeePerGas: toHex(7_000_000n), maxPriorityFeePerGas: toHex(1_000_000n), type: '0x2', chainId: '0x2105',
  accessList: [], v: '0x0', r: '0x1', s: '0x1', yParity: '0x0',
});
const receiptJson = (hash: Hex, n: bigint) => ({
  transactionHash: hash, transactionIndex: '0x0', blockHash: keccak256(toHex(`block:${n}`)), blockNumber: toHex(n),
  from: PUBLISHER, to: REGISTRY, cumulativeGasUsed: toHex(99_228n), gasUsed: toHex(99_228n),
  effectiveGasPrice: toHex(6_000_000n), contractAddress: null, logs: [], logsBloom: `0x${'00'.repeat(256)}`,
  status: '0x1', type: '0x2',
});
/** A degraded read as viem's transport surfaces it: rethrown untouched, not retried. */
const unavailable = (method: string) =>
  new RpcRequestError({ body: { method }, error: { code: -32603, message: 'HTTP 503: upstream unavailable' }, url: 'https://mainnet.base.org' });

/**
 * A Base node behind a load balancer, as the incident saw it. A broadcast is mined in the next block at once:
 * `eth_getTransactionByHash` and the block show it, and the registry holds its root. `eth_getTransactionReceipt`
 * answers null for the first `lag` reads (Infinity: never), and every `failEvery`-th read fails outright.
 */
class LaggingNode {
  readonly calls: string[] = [];
  readonly registry = new Map<bigint, { root: Hex; count: bigint; timestamp: bigint }>();
  private readonly mined = new Map<Hex, bigint>();
  private receiptReads = 0;
  head = E - 1n;
  constructor(private readonly lag: number, private readonly failEvery = 0) {}

  get receiptReadCount(): number {
    return this.receiptReads;
  }

  mine(hash: Hex, batchId: bigint, root: Hex, count: bigint): void {
    this.head += 1n;
    this.mined.set(hash, this.head);
    this.registry.set(batchId, { root, count, timestamp: tsBase(this.head) });
  }

  async request({ method, params }: { method: string; params?: unknown }): Promise<unknown> {
    this.calls.push(method);
    const p = (params ?? []) as unknown[];
    switch (method) {
      case 'eth_chainId':
        return '0x2105';
      case 'eth_blockNumber':
        return toHex(this.head);
      case 'eth_getTransactionByHash': {
        const n = this.mined.get(p[0] as Hex);
        return n === undefined ? null : txJson(p[0] as Hex, n);
      }
      case 'eth_getBlockByNumber': {
        const n = p[0] === 'latest' ? this.head : BigInt(p[0] as string);
        const txs = p[1] === true ? [...this.mined].filter(([, at]) => at === n).map(([h, at]) => txJson(h, at)) : [];
        return blockJson(n, tsBase(n), txs);
      }
      case 'eth_getTransactionReceipt': {
        this.receiptReads += 1;
        if (this.failEvery > 0 && this.receiptReads % this.failEvery === 0) throw unavailable(method);
        const n = this.mined.get(p[0] as Hex);
        return n === undefined || this.receiptReads <= this.lag ? null : receiptJson(p[0] as Hex, n);
      }
      case 'eth_getTransactionCount':
        return toHex(292n); // pending === latest: nothing in flight
      case 'eth_call': {
        const { functionName, args } = decodeFunctionData({ abi: MERKLE_ROOT_REGISTRY_ABI, data: (p[0] as { data: Hex }).data });
        if (functionName === 'publishRoot') return '0x'; // the builder-code pre-send simulation
        const b = this.registry.get(args![0] as bigint);
        return encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }, { type: 'uint256' }], [b?.root ?? ZERO32, b?.count ?? 0n, b?.timestamp ?? 0n]);
      }
      default:
        throw new Error(`LaggingNode: unexpected ${method}`);
    }
  }
}

const viemOver = (node: { request: (a: { method: string; params?: unknown }) => Promise<unknown> }) =>
  createPublicClient({ chain: base, transport: custom(node, { retryCount: 0 }), pollingInterval: 5 });

/** A fake clock the anchor's wait sleeps on: no test waits in real time. */
function fakeClock() {
  const c = { t: 0, sleeps: 0 };
  return { c, sleep: async (ms: number) => { c.t += ms; c.sleeps += 1; }, now: () => c.t };
}

/** The adapter under test, over real viem clients; a broadcast mines on `node` and returns its hash. */
function chainOver(node: LaggingNode, clock = fakeClock()): AnchorChain {
  return viemAnchorChain({
    registry: REGISTRY,
    rpcUrl: 'https://mainnet.base.org',
    publisherKey: 'unused-the-clients-are-given',
    clients: {
      publicClient: viemOver(node) as unknown as AnchorPublicClient,
      walletClient: {
        async writeContract(a: Record<string, unknown>) {
          const [batchId, root, count] = a.args as readonly [bigint, Hex, bigint];
          const hash = keccak256(toHex(`publishRoot:${batchId}`));
          node.mine(hash, batchId, root, count);
          return hash;
        },
      },
      account: { address: PUBLISHER },
    },
    log: () => {},
    sleep: clock.sleep,
    now: clock.now,
  });
}

const saved = { enabled: process.env.BASE_BUILDER_CODE_ENABLED };
beforeAll(() => {
  delete process.env.BASE_BUILDER_CODE_ENABLED; // the attribution path is AC2.2's; this file is about the wait
});
afterAll(() => {
  if (saved.enabled === undefined) delete process.env.BASE_BUILDER_CODE_ENABLED;
  else process.env.BASE_BUILDER_CODE_ENABLED = saved.enabled;
});

describe('1. viem’s own wait rejects a mined tx whose receipt lags (why the anchor does not use it)', () => {
  it('waitForTransactionReceipt → TransactionReceiptNotFoundError, though the node shows the tx mined', async () => {
    const node = new LaggingNode(10);
    const hash = keccak256(toHex('incident'));
    node.mine(hash, 251n, ROOT, 26_803n);
    // The call the adapter made until this wave, with its defaults: checkReplacement true.
    await expect(viemOver(node).waitForTransactionReceipt({ hash, timeout: 30_000 })).rejects.toBeInstanceOf(TransactionReceiptNotFoundError);
    // Not vacuous: viem took the replacement branch — it read the tx, then the block holding it.
    expect(node.calls).toContain('eth_getTransactionByHash');
    expect(node.calls).toContain('eth_getBlockByNumber');
  });
});

describe('2. the anchor’s wait: not found is NOT YET, until its deadline', () => {
  it('returns the receipt of the same tx once the node has it', async () => {
    const node = new LaggingNode(10);
    const hash = keccak256(toHex('incident'));
    node.mine(hash, 251n, ROOT, 26_803n);
    const clock = fakeClock();
    const rc = await chainOver(node, clock).waitReceipt(hash);
    expect(rc).toEqual({ txHash: hash, blockNumber: E, status: 'success' });
    expect(node.receiptReadCount).toBe(11); // ten nulls, then the receipt
    expect(clock.c.t).toBe(10_000); // polled once a second
    expect(node.calls).not.toContain('eth_getTransactionByHash'); // no replacement check: one reading only
  });

  it('a failed read decides nothing: it polls on through 503s', async () => {
    const node = new LaggingNode(4, 2);
    const hash = keccak256(toHex('incident'));
    node.mine(hash, 251n, ROOT, 26_803n);
    expect((await chainOver(node).waitReceipt(hash)).status).toBe('success');
  });

  it('gives up only at the deadline, naming the last failed read', async () => {
    const node = new LaggingNode(Infinity, 3);
    const hash = keccak256(toHex('never'));
    node.mine(hash, 251n, ROOT, 26_803n);
    const clock = fakeClock();
    const wait = chainOver(node, clock).waitReceipt(hash);
    await expect(wait).rejects.toBeInstanceOf(ReceiptWaitTimeoutError);
    await expect(wait).rejects.toThrow(/^no receipt for 0x[0-9a-f]{64} within 180 s \(last read failed: \w+Error: /);
    expect(clock.c.t).toBe(180_000);
    expect(node.receiptReadCount).toBe(181);
  });
});

describe('3. a whole run over the incident’s node', () => {
  const ledger = () => {
    const batch: PendingBatch = { batchId: 251, root: ROOT, leafCount: 26_803, state: 'sealed', txHash: null };
    const sent = new Map<number, Hex>();
    const verified = new Map<number, AnchoredTx>();
    let sealed = false;
    const l: AnchorLedger = {
      name: 'signal',
      async unresolved() {
        return sealed && !verified.has(251) ? [{ ...batch, state: sent.has(251) ? 'sent' : 'sealed', txHash: sent.get(251) ?? null }] : [];
      },
      async sealedToday() { return sealed; },
      async sealNext() { sealed = true; return batch; },
      async markSent(id, tx) { sent.set(id, tx); },
      async markVerified(id, tx) { verified.set(id, tx); },
    };
    return { l, sent, verified };
  };

  it('before: the old wait stops INDETERMINATE with the line the 00:05Z run logged, the root already on chain', async () => {
    const node = new LaggingNode(10);
    const { l, sent, verified } = ledger();
    const chain = chainOver(node);
    const pc = viemOver(node);
    const legacy: AnchorChain = {
      ...chain,
      async waitReceipt(txHash) {
        const r = await pc.waitForTransactionReceipt({ hash: txHash, timeout: 180_000 });
        return { txHash: r.transactionHash, blockNumber: r.blockNumber, status: r.status };
      },
    };
    const r = await runAnchor({ ledger: l, chain: legacy, lock: memoryLock(), hooks: { log: () => {}, sleep: async () => {} } });
    expect(r.verdict).toBe('INDETERMINATE');
    expect(r.reason).toMatch(/^signal: stopped on an error, state left for the next run to reconcile — TransactionReceiptNotFoundError: /);
    expect(sent.has(251)).toBe(true);
    expect(verified.has(251)).toBe(false);
    expect(node.registry.get(251n)?.root).toBe(ROOT);
  });

  it('after: the same node, the anchor’s own wait → PASS, batch 251 verified in its block', async () => {
    const node = new LaggingNode(10);
    const { l, verified } = ledger();
    const r = await runAnchor({ ledger: l, chain: chainOver(node), lock: memoryLock(), hooks: { log: () => {}, sleep: async () => {} } });
    expect(r.verdict, r.reason).toBe('PASS');
    expect(r.verified).toEqual([251]);
    expect(verified.get(251)?.blockNumber).toBe(E);
    expect(verified.get(251)?.anchoredAtSec).toBe(tsBase(E));
  });
});

describe('4. findPublished finds the root at whatever cadence the chain runs', () => {
  const T0 = 1_640_000_000n;
  const SWITCH = E + 1_000n;
  const CADENCES: Record<string, (n: bigint) => bigint> = {
    'Base since 2026-11-05 18:00Z: 0.2 s, five blocks to a second': tsBase,
    'Base before: 2 s': (n) => T0 + 2n * n,
    '2 s at the root, 0.2 s at the head': (n) => (n < SWITCH ? T0 + 2n * n : T0 + 2n * SWITCH + (n - SWITCH) / 5n),
  };
  const HEAD = E + 432_000n; // a day of 0.2 s blocks after batch 251
  const TX = keccak256(toHex('publishRoot:251'));

  /**
   * A node with one RootPublished(251) log in block E; it counts the block reads the search costs. A block for which
   * `behind(n)` holds answers null (as mainnet.base.org answers a block it has not reached) for its first `misses` reads.
   */
  const logNode = (ts: (n: bigint) => bigint, head = HEAD, behind: (n: bigint) => boolean = () => false, misses = 0) => {
    const topics = encodeEventTopics({ abi: MERKLE_ROOT_REGISTRY_ABI, eventName: 'RootPublished', args: { batchId: 251n } });
    const data = encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }, { type: 'uint256' }], [ROOT, 26_803n, ts(E)]);
    const node = {
      blockReads: 0,
      readsOf: new Map<bigint, number>(),
      async request({ method, params }: { method: string; params?: unknown }): Promise<unknown> {
        const p = (params ?? []) as unknown[];
        if (method === 'eth_getBlockByNumber') {
          node.blockReads += 1;
          const n = p[0] === 'latest' ? head : BigInt(p[0] as string);
          const seen = (node.readsOf.get(n) ?? 0) + 1;
          node.readsOf.set(n, seen);
          if (p[0] !== 'latest' && behind(n) && seen <= misses) return null;
          return blockJson(n, ts(n));
        }
        if (method === 'eth_getLogs') {
          const f = p[0] as { fromBlock: Hex; toBlock: Hex };
          if (BigInt(f.fromBlock) > E || BigInt(f.toBlock) < E) return [];
          return [{ address: REGISTRY, topics, data, blockNumber: toHex(E), blockHash: keccak256(toHex(`block:${E}`)), transactionHash: TX, transactionIndex: '0x0', logIndex: '0x0', removed: false }];
        }
        throw new Error(`logNode: unexpected ${method}`);
      },
    };
    return node;
  };

  it.each(Object.keys(CADENCES))('%s', async (name) => {
    const ts = CADENCES[name];
    const node = logNode(ts);
    const chain = viemAnchorChain({
      registry: REGISTRY,
      rpcUrl: 'https://mainnet.base.org',
      publisherKey: 'unused-the-clients-are-given',
      clients: { publicClient: viemOver(node) as unknown as AnchorPublicClient, walletClient: { writeContract: async () => ZERO32 }, account: { address: PUBLISHER } },
    });
    expect(await chain.findPublished(251, ts(E))).toEqual({ txHash: TX, blockNumber: E });
    expect(node.blockReads).toBeLessThan(80); // a bracket and a bisection, never a scan
  });

  const chainOn = (node: ReturnType<typeof logNode>, clock = fakeClock()) =>
    viemAnchorChain({
      registry: REGISTRY,
      rpcUrl: 'https://mainnet.base.org',
      publisherKey: 'unused-the-clients-are-given',
      clients: { publicClient: viemOver(node) as unknown as AnchorPublicClient, walletClient: { writeContract: async () => ZERO32 }, account: { address: PUBLISHER } },
      sleep: clock.sleep,
      now: clock.now,
    });

  it('a block the node has not reached is NOT YET: a root 6 s old is found though every block near the head misses once', async () => {
    const head = E + 30n;
    const node = logNode(tsBase, head, (n) => n > head - 200n, 1);
    expect(await chainOn(node).findPublished(251, tsBase(E))).toEqual({ txHash: TX, blockNumber: E });
    expect([...node.readsOf.values()].some((r) => r > 1)).toBe(true); // not vacuous: a read did miss and was read again
  });

  it('a block that never arrives: five reads, then the throw the engine turns into INDETERMINATE', async () => {
    const head = E + 30n;
    const node = logNode(tsBase, head, (n) => n > head - 200n, Infinity);
    await expect(chainOn(node).findPublished(251, tsBase(E))).rejects.toThrow(/BlockNotFoundError|could not be found/);
    expect(Math.max(...node.readsOf.values())).toBe(5);
  });

  it('the 2 s constant it replaces searched 388,800 blocks from the root at 0.2 s (the 2026-12-07 measurement, rebuilt)', () => {
    const lag = (tsBase(HEAD) - tsBase(E)) / 2n;
    const oldEst = HEAD - lag;
    expect(oldEst - E).toBe(388_800n);
    expect(oldEst - 300n > E).toBe(true); // outside both of its windows (±60, ±300)
  });

  it.each(Object.keys(CADENCES))('blockNearTime is the first block at or after the time — %s', async (name) => {
    const ts = CADENCES[name];
    const head = { number: HEAD, timestamp: ts(HEAD) };
    for (const target of [E - 7n, E, E + 3n, SWITCH - 1n, SWITCH, SWITCH + 2n, HEAD - 1n]) {
      const at = ts(target);
      let first = target;
      while (first > 0n && ts(first - 1n) >= at) first -= 1n;
      expect(await blockNearTime(at, head, async (n) => ({ timestamp: ts(n) })), `${name} @ ${target}`).toBe(first);
    }
  });
});

describe('5. gate: no raw viem receipt wait in src/ outside the named exemptions', () => {
  // Honest scope: a member call `.waitForTransactionReceipt(` and an import of it from `viem/actions`. A call through
  // a computed key, an alias or a re-export is not seen. A new call site fails here; so does a stale exemption.
  const EXEMPT: Record<string, { calls: number; why: string }> = {
    'src/facilitator.ts': {
      calls: 1,
      why: "the x402 settle signer, called by @x402 after a USDC transfer. The service holds the payment key, so moving it onto a polled wait is Mr.1's call.",
    },
    'src/scripts/register-erc8004-agent.ts': { calls: 3, why: 'a one-shot manual registration script; nothing schedules it.' },
    'src/scripts/deploy-call-ledger-registry.ts': { calls: 1, why: 'a one-shot manual contract deploy; nothing schedules it.' },
  };
  const ROOT_DIR = resolve(__dirname, '../..');
  const RAW_CALL = /\.waitForTransactionReceipt\s*\(/g;
  const ACTIONS_IMPORT = /import\s*\{[^}]*\bwaitForTransactionReceipt\b[^}]*\}\s*from\s*['"]viem\/actions['"]/g;
  const count = (src: string): number => (src.match(RAW_CALL)?.length ?? 0) + (src.match(ACTIONS_IMPORT)?.length ?? 0);
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(join(dir, d.name)) : /\.[cm]?ts$/.test(d.name) ? [join(dir, d.name)] : []));

  it('every call site in src/ is a named exemption, at its exact count', () => {
    const files = walk(join(ROOT_DIR, 'src'));
    // The corpus is built here, so its vacuity guard is here: src/ held 600 .ts files on 2026-12-18.
    expect(files.length, `scanned ${files.length} files`).toBeGreaterThan(400);
    const found: Record<string, number> = {};
    for (const f of files) {
      const n = count(readFileSync(f, 'utf8'));
      if (n > 0) found[relative(ROOT_DIR, f)] = n;
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(EXEMPT).map(([f, e]) => [f, e.calls])));
  });

  it('the scanner sees what it must, and only that', () => {
    expect(count('const rc = await pc.waitForTransactionReceipt({ hash });')).toBe(1);
    expect(count("import { getBlock, waitForTransactionReceipt } from 'viem/actions';")).toBe(1);
    expect(count('waitForTransactionReceipt(args: { hash: Hex }): Promise<R>;')).toBe(0); // a declaration, not a call
    expect(count('// never viem’s `waitForTransactionReceipt`')).toBe(0);
  });
});
