/**
 * coin-name-pages.test.ts — what people read about a past call: its usual name, the recorded one beside it
 * (OPS-COIN-NAMES-PROOF-W1 CH3).
 *
 * The answers come from a database in memory, the pages run their real scripts on them.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { JSDOM, VirtualConsole } from 'jsdom';
import type { DOMWindow } from 'jsdom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => {
  delete process.env.DATABASE_URL;
  process.env.PERFORMANCE_DB_PATH = ':memory:';
  return { lastRunAt: vi.fn<() => Promise<number | null>>(), loadNames: vi.fn<() => Promise<unknown[]>>() };
});
vi.mock('../../src/lib/coin-name-store.js', () => store);

import { venueNativeName } from '../../src/lib/asset-class-detection.js';
import { _useCoinNamesForTest, coinNames } from '../../src/lib/coin-name-edge.js';
import type { StoredName } from '../../src/lib/coin-name-store.js';
import { buildMerkleTree, hashSignal } from '../../src/lib/merkle.js';
import * as db from '../../src/lib/performance-db.js';
import { formatPublicPerformance } from '../../src/lib/public-performance-formatter.js';
import type { ExchangeId, SignalRecord } from '../../src/types.js';

const { dbQuery, dbRun } = db;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const file = (name: string): string => readFileSync(path.join(ROOT, name), 'utf8');
const CODE = /NC(CO|SK|SI|FX)[A-Z0-9]/;
const CONTRACT = '0x' + 'c0'.repeat(20);
const TX = '0x' + 'f0'.repeat(32);
/** Markup that runs wherever a page takes it for its own, out of a quoted attribute too. */
const XSS = '"><img src=x onerror="window.__xss=1">';

/** A row under the symbol its exchange's adapter asks for. */
const row = (exchange: ExchangeId, key: string, name: string, assetName = name): StoredName => {
  const symbol = venueNativeName(exchange, key) ?? key;
  return {
    exchange, symbol, key, call: key, name, asset: assetName, assetName, unit: 1, kind: 'coin', linked: false,
    misses: 0, listed: [], former: [], base: key, display: [], assetClass: null, namedHour: 1, leftHour: null,
  };
};
const NAMES = [
  row('BINGX', 'NCCO1OILWTI2USD', 'CL'), row('MEXC', 'USOIL', 'CL'), row('HL', 'CL', 'CL'), row('OKX', 'BTC', 'BTC'),
  row('BINANCE', '1000PEPE', '1000PEPE', 'PEPE'), row('BINANCE', '1000CAT', '1000CAT', 'CAT'), row('BITGET', 'CAT', 'CATSTOCK'),
  row('HL', 'kPEPE', '1000PEPE', 'PEPE'),
];

type Call = [exchange: ExchangeId, coin: string];
let at = 1_790_000_000;
let batch = 0;
/** Records the calls, each newer than the one before, and puts them in a batch of their own. */
async function anchored(...calls: Call[]): Promise<Array<{ id: number; hash: string; at: number }>> {
  const made = calls.map(([, coin]) => {
    const timestamp = ++at;
    return { at: timestamp, hash: hashSignal({ coin, signal: 'SELL', confidence: 82, timeframe: '1h', timestamp, price: 61.42 }) };
  });
  const { root, proofs } = buildMerkleTree(made.map(({ hash }) => hash));
  dbRun('INSERT INTO merkle_batches (batch_id, merkle_root, signal_count, tx_hash, block_number, published_at) VALUES (?, ?, ?, ?, ?, ?)',
    ++batch, root, calls.length, TX, '123', '2026-12-24T00:05:00Z');
  const ids = [];
  for (const [i, { hash, at }] of made.entries()) {
    const [{ id }] = await dbQuery<{ id: number }>(
      `INSERT INTO signals (coin, signal, confidence, timeframe, exchange, price_at_signal, created_at, signal_hash, regime, merkle_batch_id, merkle_proof)
       VALUES (?, 'SELL', 82, '1h', ?, 61.42, ?, ?, 'RANGING', ?, ?) RETURNING id`,
      [calls[i][1], calls[i][0], at, hash, batch, JSON.stringify(proofs.get(hash))]);
    ids.push({ id, hash, at });
  }
  return ids;
}
/** The same before the day's batch. */
async function waiting(...calls: Call[]): ReturnType<typeof anchored> {
  const made = await anchored(...calls);
  dbRun('UPDATE signals SET merkle_batch_id = NULL, merkle_proof = NULL WHERE merkle_batch_id = ?', batch);
  return made;
}

type Index = typeof import('../../src/index.js');
let idx: Index;
beforeAll(async () => { idx = await import('../../src/index.js'); }, 60_000);
beforeEach(() => {
  vi.stubEnv('COIN_NAMES', 'on');
  _useCoinNamesForTest(NAMES);
  dbRun('DELETE FROM signals');
  dbRun('DELETE FROM merkle_batches');
});
afterEach(() => {
  _useCoinNamesForTest(null);
  db._setPerformanceStatsComputeForTest(null);
  db._clearPerformanceStatsCache();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const verify = (query: { hash?: string; signalId?: string }) => idx.verifySignalLookup(query, CONTRACT);
const signalOf = async (query: { hash?: string; signalId?: string }) => (await verify(query)).body.signal as Record<string, string & number>;
/** The stats of the calls in the database, from either builder. */
async function built() {
  const rows = await dbQuery<SignalRecord>('SELECT * FROM signals ORDER BY created_at DESC, id DESC');
  const names = await coinNames();
  const { groups, period } = db.aggregateRowsInJs(rows);
  return [db._computeStatsOracle(rows, null, null, names), db.rollupStats(groups, period, null, rows, null, names)];
}
/** What `/api/performance-public` says about them. */
async function records() {
  const everywhere = { venues: new Set(NAMES.map((r) => r.exchange as string)), revealedShadowTimeframes: new Set<string>(), degraded: false };
  return (await built()).map((stats) => formatPublicPerformance(stats, everywhere));
}
/** What the team's `/performance` says about them. */
async function teamRecords() {
  const answers = [];
  for (const stats of await built()) {
    db._clearPerformanceStatsCache();
    db._setPerformanceStatsComputeForTest(async () => stats);
    answers.push(await idx.teamPerformance());
  }
  return answers;
}

/** SQLite refuses the `LIMIT $1` of `getRecentCallsAsync`: the same rows through the same formatter, at the time 0. */
const readsRecentCalls = (): void => {
  vi.spyOn(db, 'getRecentCallsAsync').mockImplementation(async (limit) =>
    (await dbQuery<Parameters<typeof db.formatRecentCallRow>[0]>('SELECT * FROM signals ORDER BY created_at DESC LIMIT ?', [limit])).map((r) => db.formatRecentCallRow(r, 0)));
};

const WITHOUT: Array<[string, () => void]> = [
  ['switched off', () => { vi.stubEnv('COIN_NAMES', ''); }],
  ['without a run to read', () => {
    _useCoinNamesForTest(null);
    store.lastRunAt.mockRejectedValue(new Error('no such table: coin_name_runs'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  }],
];

describe('GET /api/verify-signal', () => {
  it('gives the usual name beside the recorded one, and the recorded one still makes the hash (AC 3.1)', async () => {
    const [oil] = await anchored(['MEXC', 'USOIL'], ['OKX', 'BTC'], ['HL', 'CL']);
    for (const query of [{ signalId: String(oil.id) }, { hash: oil.hash }]) {
      const { http, body } = await verify(query);
      const signal = body.signal as Record<string, string & number>;
      expect([http, body.verified, signal.coin, signal.name, signal.hash]).toEqual([200, true, 'USOIL', 'CL', oil.hash]);
      expect(hashSignal({ ...signal, signal: signal.direction as unknown as 'SELL' } as unknown as Parameters<typeof hashSignal>[0])).toBe(oil.hash);
      expect(Object.keys(signal).slice(0, 3)).toEqual(['id', 'coin', 'name']);
    }
  });

  it('asks for a name with its exchange, also before the batch, and gives one that is no other', async () => {
    const calls: Call[] = [['BITGET', 'CAT'], ['BINANCE', 'CAT'], ['BINANCE', '1000PEPE'], ['OKX', 'BTC'], ['OKX', 'NOSUCH']];
    const told = ['CATSTOCK', '1000CAT', '1000PEPE', 'BTC', 'NOSUCH'];
    for (const made of [await anchored(...calls), await waiting(...calls)]) {
      for (const queryOf of [({ id }: { id: number }) => ({ signalId: String(id) }), ({ hash }: { hash: string }) => ({ hash })]) {
        const signals = await Promise.all(made.map((call) => signalOf(queryOf(call))));
        expect(signals.map(({ name }) => name)).toEqual(told);
        expect(signals.map(({ coin }) => coin)).toEqual(calls.map(([, coin]) => coin));
      }
    }
    // A call recorded without its exchange is Hyperliquid's, as for its tier.
    expect(db.coinAndName(await coinNames(), 'kPEPE', null)).toEqual({ coin: 'kPEPE', name: '1000PEPE' });
  });

  it.each(WITHOUT)('%s answers as before the names, byte for byte (AC 3.3)', async (_what, arrange) => {
    arrange();
    const [oil, broken] = await anchored(['MEXC', 'USOIL'], ['OKX', 'BTC']);
    const [{ merkle_root, merkle_proof }] = await dbQuery<Record<string, string>>(
      'SELECT merkle_root, merkle_proof FROM signals JOIN merkle_batches ON merkle_batch_id = batch_id WHERE id = ?', [oil.id]);
    const shared = {
      batch: { id: batch, root: merkle_root, signalCount: 2, txHash: TX, blockNumber: '123', publishedAt: '2026-12-24T00:05:00Z', basescanUrl: `https://basescan.org/tx/${TX}` },
      proof: JSON.parse(merkle_proof), contractAddress: CONTRACT,
    };
    const [late] = await waiting(['MEXC', 'USOIL']);
    dbRun("UPDATE signals SET merkle_proof = '[' WHERE id = ?", broken.id);
    const unknown = '0x' + '0'.repeat(64);
    const answers: Array<[Parameters<typeof verify>[0], number, object]> = [
      [{ hash: ` ${oil.hash} ` }, 200, {
        verified: true,
        signal: {
          id: oil.id, coin: 'USOIL', call: 'SELL', direction: 'SELL', confidence: 82, timeframe: '1h', exchange: 'MEXC', regime: 'RANGING',
          price_at_call: 61.42, price: 61.42, timestamp: oil.at, hash: oil.hash,
        },
        ...shared,
        howToVerify: 'Check the Merkle root on-chain at the contract address on Base. The call hash + proof should reconstruct the published root.',
      }],
      [{ signalId: String(oil.id) }, 200, {
        verified: true,
        signal: { id: oil.id, coin: 'USOIL', direction: 'SELL', confidence: 82, timeframe: '1h', price: 61.42, timestamp: oil.at, hash: oil.hash },
        ...shared,
        howToVerify: 'Check the Merkle root on-chain at the contract address on Base. The signal hash + proof should reconstruct the published root.',
      }],
      [{ hash: late.hash }, 200, {
        verified: false, reason: 'Trade call recorded, awaiting next daily Merkle batch (00:05 UTC)',
        signal: { id: late.id, coin: 'USOIL', call: 'SELL', direction: 'SELL', confidence: 82, timeframe: '1h', exchange: 'MEXC', regime: 'RANGING' },
      }],
      [{ signalId: String(late.id) }, 200, {
        verified: false, reason: 'Signal not yet included in a Merkle batch', signal: { id: late.id, coin: 'USOIL', direction: 'SELL', confidence: 82 },
      }],
      [{ hash: '0x12' }, 400, { error: 'invalid hash (expected 0x + 64 hex chars)' }],
      [{ hash: unknown }, 404, { error: 'Signal not found', hash: unknown, hint: 'No trade call matches this hash. Check the value from your webhook payload.' }],
      [{ hash: broken.hash }, 500, { error: 'Verification failed' }],
      [{}, 400, { error: 'signalId required (integer)' }],
      [{ signalId: '999999' }, 404, { error: 'Signal not found' }],
      [{ signalId: String(broken.id) }, 500, { error: 'Verification failed' }],
    ];
    for (const [query, http, body] of answers) {
      const answer = await verify(query);
      expect([answer.http, JSON.stringify(answer.body)]).toEqual([http, JSON.stringify(body)]);
    }
  });
});

describe('GET /api/verify-sample-ids', () => {
  const calls: Call[] = [['MEXC', 'USOIL'], ['BINGX', 'NCCO1OILWTI2USD'], ['HL', 'CL'], ['OKX', 'BTC'], ['BITGET', 'CAT'], ['BINANCE', 'CAT']];

  it('gives five samples at most, each of another name, and the name beside the recorded one', async () => {
    const made = await anchored(...calls);
    const { batchId, publishedAt, signals } = await idx.verifySamples();
    expect([batchId, publishedAt]).toEqual([batch, Date.parse('2026-12-24T00:05:00Z')]);
    expect(signals.map(({ name }) => name).sort()).toEqual(['1000CAT', 'BTC', 'CATSTOCK', 'CL']);
    const bitget = made[4];
    expect(signals.find(({ name }) => name === 'CATSTOCK')).toEqual({ id: bitget.id, coin: 'CAT', name: 'CATSTOCK', signal: 'SELL', timeframe: '1h', confidence: 82 });

    await anchored(...calls, ['BINANCE', '1000PEPE'], ['OKX', 'ETH']);
    expect((await idx.verifySamples()).signals).toHaveLength(5);
  });

  it('keeps the calls until the next batch, but no name', async () => {
    _useCoinNamesForTest([row('MEXC', 'USOIL', 'OIL'), row('HL', 'CL', 'CRUDE')]);
    await anchored(['MEXC', 'USOIL'], ['HL', 'CL']);
    const told = async () => (await idx.verifySamples()).signals.map(({ coin, name }) => `${coin} ${name}`).sort();
    expect(await told()).toEqual(['CL CRUDE', 'USOIL OIL']);
    dbRun('DELETE FROM signals');
    expect(await told()).toEqual(['CL CRUDE', 'USOIL OIL']);
    _useCoinNamesForTest([row('MEXC', 'USOIL', 'WTI'), row('HL', 'CL', 'CL')]);
    expect(await told()).toEqual(['CL CL', 'USOIL WTI']);
  });

  it.each(WITHOUT)('%s answers as before the names, byte for byte (AC 3.3)', async (_what, arrange) => {
    arrange();
    const [oil] = await anchored(['MEXC', 'USOIL']);
    expect(JSON.stringify(await idx.verifySamples())).toBe(JSON.stringify({
      batchId: batch, publishedAt: Date.parse('2026-12-24T00:05:00Z'), signals: [{ id: oil.id, coin: 'USOIL', signal: 'SELL', timeframe: '1h', confidence: 82 }],
    }));
    await anchored(['BITGET', 'CAT'], ['BINANCE', 'CAT'], ['OKX', 'BTC']);
    expect((await idx.verifySamples()).signals.map(({ coin }) => coin).sort()).toEqual(['BTC', 'CAT']);
    dbRun('DELETE FROM merkle_batches');
    expect(JSON.stringify(await idx.verifySamples())).toBe('{"batchId":null,"publishedAt":null,"signals":[]}');
  });
});

describe('the newest calls', () => {
  const calls: Call[] = [['BINGX', 'NCCO1OILWTI2USD'], ['BINANCE', '1000PEPE'], ['BITGET', 'CAT']];
  beforeEach(readsRecentCalls);

  it("GET /api/recent-calls shows each under its contract's usual name", async () => {
    const made = await anchored(...calls);
    const recent = await idx.namedRecentCalls(3);
    expect(recent.map(({ slug }) => slug)).toEqual(['CATSTOCK', '1000PEPE', 'CL']);
    expect(recent[2]).toEqual({
      slug: 'CL', exchange: 'BINGX', timeframe: '1h', call: 'SELL', confidence: 82, created_at_iso: new Date(made[0].at * 1000).toISOString(), seconds_ago: 0,
    });
  });

  it('the public record gives the name beside the recorded one, from both builders and through both allow-lists', async () => {
    const made = await anchored(...calls);
    for (const { recentSignals } of await records()) {
      expect(recentSignals!.map(({ coin, name }) => [coin, name])).toEqual([['CAT', 'CATSTOCK'], ['1000PEPE', '1000PEPE'], ['NCCO1OILWTI2USD', 'CL']]);
      expect(recentSignals![2]).toEqual({ id: made[0].id, coin: 'NCCO1OILWTI2USD', name: 'CL', timeframe: '1h', tier: 4, created_at: made[0].at, exchange: 'BINGX' });
    }
  });

  it("the team's answer has the public one's lists, and looks its holds up by recorded name", async () => {
    await anchored(...calls);
    const holds = vi.spyOn(db, 'getHoldStats');
    const [team, rolled] = await teamRecords();
    const [{ byAsset, byExchange, byTier, recentSignals }] = await records();
    expect(team).toEqual(rolled);
    expect(team).toMatchObject({ byAsset, byExchange, byTier, recentSignals, totalHolds: 0 });
    expect(team).not.toHaveProperty('joined');
    expect(holds.mock.calls.map(([recorded]) => Object.keys(recorded).sort())).toEqual(Array(2).fill(['1000PEPE', 'CAT', 'NCCO1OILWTI2USD']));
  });

  it.each(WITHOUT)('%s answers as before the names, byte for byte (AC 3.3)', async (_what, arrange) => {
    arrange();
    const [oil] = await anchored(['MEXC', 'USOIL']);
    expect(JSON.stringify(await idx.namedRecentCalls(1))).toBe(JSON.stringify([{
      slug: 'USOIL', exchange: 'MEXC', timeframe: '1h', call: 'SELL', confidence: 82, created_at_iso: new Date(oil.at * 1000).toISOString(), seconds_ago: 0,
    }]));
    for (const { recentSignals } of await records()) {
      expect(JSON.stringify(recentSignals)).toBe(JSON.stringify([{ id: oil.id, coin: 'USOIL', timeframe: '1h', tier: 4, created_at: oil.at, exchange: 'MEXC' }]));
      expect(recentSignals![0]).not.toHaveProperty('name');
    }
    expect((await teamRecords()).map((team) => JSON.stringify(team)))
      .toEqual((await built()).map((stats) => JSON.stringify({ ...stats, totalHolds: 0, holdsByTier: {} })));
  });
});

it('the routes send these answers', () => {
  const source = file('src/index.ts');
  for (const [route, answer] of [
    ['/api/verify-signal', 'verifySignalLookup(req.query, MERKLE_CONTRACT_ADDR)'], ['/api/verify-sample-ids', 'verifySamples()'], ['/api/recent-calls', 'namedRecentCalls(parsed)'],
    ['/performance', 'teamPerformance()'],
  ]) {
    const [handler] = new RegExp(`app\\.get\\('${route}'[\\s\\S]*?\\n(  ){1,2}}\\);`).exec(source)!;
    expect(handler).toContain(answer);
  }
});

// ── The pages ──

interface Page { window: DOMWindow & Record<string, any>; doc: Document; errors: string[] }

/** Opens a page of ours; `routes` answer its requests by path. */
function open(html: string, url: string, routes: Record<string, unknown>): Page {
  const errors: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e: Error) => errors.push(e.message));
  const { window } = new JSDOM(html, {
    url: `https://api.algovault.com${url}`, runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole,
    beforeParse(w) {
      const win = w as unknown as Record<string, unknown>;
      win.setInterval = () => 0;
      win.tailwind = {};
      win.fetch = async (asked: unknown) => {
        const body = routes[new URL(String(asked), w.location.href).pathname];
        return body === undefined ? { ok: false, status: 404, json: async () => ({}) } : { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) };
      };
    },
  });
  return { window: window as Page['window'], doc: window.document, errors };
}
/** The text people read, one line. */
const read = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

/** The proof page of one call: its line in both layouts, and the samples' tooltips. */
async function proofPage(answer: unknown, samples: unknown[] = []) {
  const page = open(file('landing/verify.html'), '/verify?signalId=1', { '/api/verify-signal': answer, '/api/verify-sample-ids': { signals: samples } });
  const mounts = [...page.doc.querySelectorAll('.verify-result-mount')];
  await vi.waitFor(() => {
    expect(mounts.map((mount) => /% confidence/.test(read(mount)))).toEqual([true, true]);
    expect(page.doc.querySelectorAll('.sample-ids-row button')).toHaveLength(2 * samples.length);
  });
  const [line, mobile] = mounts.map((mount) => [...mount.querySelectorAll('p, div')].filter((el) => /% confidence/.test(read(el))).at(-1)!);
  expect(mobile.outerHTML).toBe(line.outerHTML);
  return { ...page, line, titles: [...page.doc.querySelectorAll<HTMLElement>('.sample-ids-row')].map((pills) => [...pills.children].map((pill) => (pill as HTMLElement).title))[0] };
}

/** /track-record on this public record, or the team's page on theirs, its leaderboard on assets. */
async function trackRecord(record: object, isPublic = true): Promise<Page & { recent: HTMLElement; board: HTMLElement }> {
  const page = open(idx.getPerformanceDashboardHtml({ isPublic }), '/track-record', {
    [isPublic ? '/api/performance-public' : '/performance']: { ...record, asset_count: 3 },
    '/api/merkle-batches': { batches: [{ batch_id: 1, published_at: '2026-12-24T00:05:00Z' }], batch_count: 1, total_signals: 3, latest_batch_id: 1, contractAddress: CONTRACT },
  });
  await vi.waitFor(() => expect(read(page.doc.getElementById('merkle-stats'))).toContain('On-Chain Proof'));
  page.window.setLbMinN(0);
  page.window.setLbDim('asset');
  return { ...page, recent: page.doc.getElementById('tr-recent-calls-tbody')!, board: page.doc.getElementById('lb-tbody')! };
}

describe('the proof page', () => {
  const grey = /^<span style="display:block;[^"]*color:var\(--fg-4\)">Recorded as USOIL<\/span>$/;

  it('leads with the usual name, the recorded one below it in grey', async () => {
    const [oil] = await anchored(['MEXC', 'USOIL']);
    const { line, titles, errors } = await proofPage((await verify({ signalId: String(oil.id) })).body, (await idx.verifySamples()).signals);
    expect(read(line)).toBe('CL · SELL · 82% confidence · 1hRecorded as USOIL');
    expect(line.lastElementChild!.outerHTML).toMatch(grey);
    expect(titles).toEqual(['CL SELL • 1h • 82% • Recorded as USOIL']);
    expect(errors).toEqual([]);
  });

  it('does so for a call that waits for its batch', async () => {
    const [oil] = await waiting(['MEXC', 'USOIL']);
    const { line } = await proofPage((await verify({ hash: oil.hash })).body);
    expect(read(line)).toBe('CL · SELL · 82% confidenceRecorded as USOIL');
    expect(line.lastElementChild!.outerHTML).toMatch(grey);
  });

  it('is as before for equal names and for an answer without one (AC 3.3)', async () => {
    const [btc] = await anchored(['OKX', 'BTC']);
    const { signals } = await idx.verifySamples();
    const [late] = await waiting(['OKX', 'BTC']);
    const named = { verified: (await verify({ signalId: String(btc.id) })).body, pending: (await verify({ signalId: String(late.id) })).body };
    expect([named.verified, named.pending, { signal: signals[0] }].map(({ signal }) => (signal as { name: string }).name)).toEqual(['BTC', 'BTC', 'BTC']);
    const nameless = JSON.parse(JSON.stringify({ ...named, signals }, (key, value) => (key === 'name' ? undefined : value)));
    for (const { verified, pending, samples } of [{ ...named, samples: signals }, { ...nameless, samples: nameless.signals }]) {
      const page = await proofPage(verified, samples);
      expect(page.line.outerHTML).toBe('<p style="font-family:var(--font-mono);font-size:12.5px;color:var(--fg-3);margin:0 0 22px">BTC · SELL · 82% confidence · 1h</p>');
      expect(page.titles).toEqual(['BTC SELL • 1h • 82%']);
      expect((await proofPage(pending)).line.outerHTML).toBe('<div style="font-family:var(--font-mono);font-size:11.5px;color:var(--fg-4)">BTC · SELL · 82% confidence</div>');
    }
  });

  it('has the script its generator writes', () => {
    const [, literal] = /const VERIFY_W4_PRESERVED_JS = `([\s\S]*?)(?<!\\)`;/.exec(file('scripts/render-jsx-static.mjs'))!;
    const script = vm.runInNewContext(`\`${literal}\``) as string;
    expect(script).toMatch(/^<script>\nvar API_BASE = '';[\s\S]*<\/script>$/);
    expect(file('landing/verify.html').includes(script)).toBe(true);
  });
});

describe('/track-record', () => {
  it('shows the usual name of a call, the recorded one small and grey beside it; an asset tells its recorded names', async () => {
    await anchored(['OKX', 'BTC'], ['MEXC', 'USOIL'], ['BINGX', 'NCCO1OILWTI2USD'], ['HL', 'CL'], ['BINGX', 'NCCO1OILWTI2USD']);
    const [publicRecord] = await records();
    const { recent, board, errors } = await trackRecord(publicRecord);
    const assets = [...recent.rows].map((tr) => tr.cells[3]);
    expect(assets.map(read)).toEqual(['CL NCCO1OILWTI2USD', 'CL', 'CL NCCO1OILWTI2USD', 'CL USOIL', 'BTC']);
    expect(assets[3].innerHTML).toMatch(/^<strong>CL<\/strong> <span class="muted" style="[^"]*font-size:11px[^"]*" title="Recorded as USOIL">USOIL<\/span>$/);
    expect(assets[4].innerHTML).toBe('<strong>BTC</strong>');
    expect([...board.rows].map((tr) => tr.querySelector('strong')!.outerHTML).sort())
      .toEqual(['<strong title="Recorded as NCCO1OILWTI2USD, CL, USOIL">CL</strong>', '<strong>BTC</strong>']);
    expect(errors).toEqual([]);
  });
});

describe('every answer and page', () => {
  /** Under which keys a code stands; one that is itself a key says so. */
  const codesIn = (value: unknown, under = ''): string[] => {
    if (typeof value === 'string') return CODE.test(value) ? [under] : [];
    if (value === null || typeof value !== 'object') return [];
    return Object.entries(value).flatMap(([key, v]) => [...(CODE.test(key) ? [`a key in ${under}`] : []), ...codesIn(v, Array.isArray(value) ? under : key)]);
  };
  /** What a page prints with a code in it. */
  const printed = ({ doc, window }: Page): string[] => {
    const found: string[] = [];
    for (const el of doc.body.querySelectorAll('*:not(script)')) {
      for (const { name, value } of el.attributes) if (CODE.test(value)) found.push(`${name}: ${value}`);
      for (const node of el.childNodes) if (node.nodeType === window.Node.TEXT_NODE && CODE.test(node.textContent!)) found.push(`${el.getAttribute('title') ?? ''} > ${node.textContent}`);
    }
    return [...new Set(found)].sort();
  };

  it('print a code only as the recorded name (AC 3.2)', async () => {
    readsRecentCalls();
    const calls: Call[] = [['BINGX', 'NCCO1OILWTI2USD'], ['OKX', 'BTC']];
    const [verified] = await anchored(...calls);
    const { signals } = await idx.verifySamples();
    const [late] = await waiting(...calls);
    const [publicRecord, rolled] = await records();
    const proofs = await Promise.all([verified, late].flatMap(({ id, hash }) => [verify({ signalId: String(id) }), verify({ hash })]));
    expect(codesIn(proofs.map(({ body }) => body))).toEqual(['coin', 'coin', 'coin', 'coin']);
    expect(codesIn(signals)).toEqual(['coin']);
    expect(codesIn(await idx.namedRecentCalls(10))).toEqual([]);
    const team = await teamRecords();
    for (const answer of [publicRecord, rolled, ...team]) expect([...new Set(codesIn(answer))].sort()).toEqual(['coin', 'coins']);

    for (const { body } of proofs) {
      expect(printed(await proofPage(body, signals))).toEqual([' > Recorded as NCCO1OILWTI2USD', 'title: CL SELL • 1h • 82% • Recorded as NCCO1OILWTI2USD']);
    }
    for (const page of [trackRecord(publicRecord), trackRecord(team[0], false)]) {
      expect(printed(await page)).toEqual(['Recorded as NCCO1OILWTI2USD > NCCO1OILWTI2USD', 'title: Recorded as NCCO1OILWTI2USD']);
    }
  });

  it('show markup in a name as text (AC 3.4)', async () => {
    const signal = { id: 1, coin: `${XSS}coin`, name: `${XSS}name`, signal: 'SELL', direction: 'SELL', confidence: 82, timeframe: '1h', exchange: 'OKX', tier: 4, created_at: 1 };
    const proof = { verified: true, signal: { ...signal, price: 1, timestamp: 1, hash: '0x' }, batch: { id: 1, root: '0x', signalCount: 1 }, contractAddress: CONTRACT };
    const inert = ({ doc, window, errors }: Page): void => {
      expect([errors, doc.querySelectorAll('img[src="x"]').length, window.__xss]).toEqual([[], 0, undefined]);
    };
    for (const answer of [proof, { verified: false, reason: 'waits', signal }]) {
      const page = await proofPage(answer, [signal]);
      inert(page);
      expect(read(page.line)).toContain(`${XSS}name · SELL`);
      expect(read(page.line)).toContain(`Recorded as ${XSS}coin`);
      expect(page.titles).toEqual([`${XSS}name SELL • 1h • 82% • Recorded as ${XSS}coin`]);
    }
    const page = await trackRecord({ recentSignals: [signal], byAsset: { [`${XSS}asset`]: { count: 1, tier: 4, pfeWinRate: 1, coins: [`${XSS}coin`, 'B'] } }, overall: {}, byTier: {}, byExchange: {}, byTimeframe: {}, period: {} });
    inert(page);
    expect(read(page.recent.rows[0].cells[3])).toBe(`${XSS}name ${XSS}coin`);
    expect(page.recent.querySelector('span[title]')!.getAttribute('title')).toBe(`Recorded as ${XSS}coin`);
    const asset = page.board.querySelector('strong')!;
    expect([read(asset), asset.title]).toEqual([`${XSS}asset`, `Recorded as ${XSS}coin, B`]);
  });
});
