/**
 * outbound-network-guard.test.ts — OPS-TEST-NETWORK-GUARD-W1.
 *
 * Proves tests/setup/outbound-network-guard.ts both ways, in the worker the suite really runs in:
 * every client a test can use is refused at once on a non-loopback destination, and loopback is
 * untouched. Every refused destination below cannot be reached anyway (`.invalid`, RFC 6761;
 * TEST-NET-3, RFC 5737), so a broken guard turns these cases red without a packet reaching a real host.
 *
 * SPAWN BUDGET: none — nothing here spawns a process.
 */
import { describe, it, expect, vi } from 'vitest';
import net from 'node:net';
import https from 'node:https';
import config from '../../vitest.config.js';
import { UNMOCKED_NETWORK, GUARD_MARK, isLoopbackHost, connectTarget, refusal } from '../setup/outbound-network-guard.js';

type Refusal = Error & { code?: string; cause?: Error & { code?: string } };

// Read BEFORE this file's own imports run (vi.hoisted is lifted above them). Importing the guard module
// below installs the guard by itself, so only a reading taken first proves the SETUP FILE installed it.
const liveBeforeImports = await vi.hoisted(async () => {
  const { Socket } = await import('node:net');
  return (Socket.prototype.connect as unknown as Record<symbol, unknown>)[Symbol.for('algovault.test.outbound-network-guard')] === true;
});

describe('wiring: the guard is live for every test file', () => {
  it('vitest.config.ts registers it as a setup file', () => {
    const setup = ([] as string[]).concat(config.test?.setupFiles ?? []);
    expect(setup).toContain('tests/setup/outbound-network-guard.ts');
  });

  it('the setup file installed it before this file loaded a single import', () => {
    expect(liveBeforeImports).toBe(true);
    expect((net.Socket.prototype.connect as unknown as Record<symbol, unknown>)[GUARD_MARK]).toBe(true);
  });
});

describe('the allow-list', () => {
  it.each([
    'localhost', 'LOCALHOST', 'api.localhost', '127.0.0.1', '127.9.9.9', '0.0.0.0',
    '::1', '[::1]', '0:0:0:0:0:0:0:1', '::', '::ffff:127.0.0.1',
  ])('%s is loopback', (h) => expect(isLoopbackHost(h)).toBe(true));

  it.each([
    'fapi.binance.com', 'api.hyperliquid.xyz', 'localhost.example.com', '127.0.0.1.nip.io',
    '8.8.8.8', '10.0.0.1', '192.168.1.1', '169.254.169.254', '::ffff:8.8.8.8', '2001:db8::1', '',
  ])('%s is egress', (h) => expect(isLoopbackHost(h)).toBe(false));

  it('reads the destination from every argument form Node accepts', () => {
    expect(connectTarget([{ host: 'a.example', port: 443 }])).toEqual({ host: 'a.example', port: '443' });
    expect(connectTarget([[{ host: 'b.example', port: 80 }, null]])).toEqual({ host: 'b.example', port: '80' });
    expect(connectTarget([{ port: 5432 }])).toEqual({ host: 'localhost', port: '5432' });
    expect(connectTarget([8080, 'c.example'])).toEqual({ host: 'c.example', port: '8080' });
    expect(connectTarget(['8080'])).toEqual({ host: 'localhost', port: '8080' });
    expect(connectTarget([{ path: '/tmp/s.sock' }])).toEqual({ path: '/tmp/s.sock' });
    expect(connectTarget([[{ path: '/tmp/t.sock' }, null]])).toEqual({ path: '/tmp/t.sock' });
    expect(connectTarget(['/tmp/u.sock'])).toEqual({ path: '/tmp/u.sock' });
  });
});

describe('refusal: a non-loopback connect fails at once, named, through every client', () => {
  it('fetch (undici, TLS) is refused before DNS, within a second', async () => {
    const t0 = performance.now();
    const err = await fetch('https://guard-probe.invalid/x').then(() => null, (e: unknown) => e as Refusal);
    expect(performance.now() - t0).toBeLessThan(1000);
    // A DNS attempt would have failed ENOTFOUND instead: the refusal came first.
    expect(err?.cause?.code).toBe(UNMOCKED_NETWORK);
    expect(err?.cause?.message).toBe(refusal('guard-probe.invalid', '443').message);
  });

  it('https.request is refused the same way', async () => {
    const err = await new Promise<Refusal | null>((resolve) => {
      https.get('https://guard-probe.invalid/y', () => resolve(null)).on('error', (e) => resolve(e as Refusal));
    });
    expect(err?.code).toBe(UNMOCKED_NETWORK);
  });

  it('a raw socket to a routable address is refused before a SYN', async () => {
    // TEST-NET-3 never answers: without the guard this connect would hang until the test times out.
    const err = await new Promise<Refusal | null>((resolve) => {
      net.connect(9, '203.0.113.7', () => resolve(null)).on('error', (e) => resolve(e as Refusal));
    });
    expect(err?.code).toBe(UNMOCKED_NETWORK);
    expect(err?.message).toContain('refused 203.0.113.7:9');
  }, 2_000);

  it('the refusal names the host, the remedy and this guard', () => {
    const e = refusal('fapi.binance.com', '443');
    expect(e.code).toBe(UNMOCKED_NETWORK);
    expect(e.message).toBe(
      `${UNMOCKED_NETWORK}: refused fapi.binance.com:443 — tests never reach a live upstream; mock the module ` +
        'that makes the call (vi.mock) or stub fetch. Guard: tests/setup/outbound-network-guard.ts',
    );
  });
});

describe('loopback is untouched', () => {
  it('a local server is reachable by localhost and by 127.0.0.1', async () => {
    const server = net.createServer((s) => s.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    try {
      for (const host of ['127.0.0.1', 'localhost']) {
        const res = await new Promise<string>((resolve) => {
          const s = net.connect(port, host, () => { s.end(); resolve('connected'); });
          s.on('error', (e: Refusal) => resolve(e.code ?? e.message));
        });
        expect(res, host).toBe('connected');
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
