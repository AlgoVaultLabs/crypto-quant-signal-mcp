/**
 * tests/setup/outbound-network-guard.ts — OPS-TEST-NETWORK-GUARD-W1.
 *
 * THE BUG CLASS. Any vitest test whose code path opens a connection to a non-loopback host passes or
 * fails on that host's reachability, latency and live data, not on our code. It is green on the
 * authoring machine on the authoring day and goes red later, elsewhere, for everyone: the pre-push
 * gate then refuses every push from every worktree, and CI blocks every deploy.
 *
 * MEASURED 2026-12-09. tests/unit/reasoning-lead-agrees-with-call.test.ts mocked the exchange adapter,
 * but `getTradeSignal` still left the process twice — `getTop20ByOI` (api.hyperliquid.xyz) and
 * `isMemeCoinLiquid` (fapi.binance.com). When fapi.binance.com stopped completing TCP connects from the
 * gate machine, each case spent 3 s + 0.5 s + 3 s in upstreamFetch's timeout-and-retry, past vitest's
 * 5 s budget: 6 cases red at origin/main with no code change, and land.sh blocked for every wave. A full
 * suite run that recorded every connect found 21 test files reaching 9 live hosts. Same root cause
 * before: EDGE-REGIME-FORWARD-W1 R2, OPS-ADAPTER-HISTORY-ANCHOR-W1 P3 (per-suite throwing fetch stubs,
 * because "no global network guard exists"), ARC-REGIME-ACCURACY lesson 14 ("mock fetch to throw").
 *
 * THE GUARD. This one file, registered once in vitest.config.ts `setupFiles`, so every test file runs
 * behind it: nothing to opt into, nothing a new test can forget. Every TCP connection a test process
 * opens goes through `net.Socket.prototype.connect` — fetch (undici), http, https, tls, http2, pg and ws
 * all do. A non-loopback destination is REFUSED there, before any DNS lookup or SYN: the socket fails
 * with an `UNMOCKED_NETWORK` error naming the host and this file. So a test sees the same network on
 * every machine on every day — none — and its verdict is a function of the code alone:
 *   - code that needs the upstream's data fails at once, every time, with that error in its cause chain;
 *   - code with a designed fallback (getTop20ByOI's static list, isMemeCoinLiquid's permissive pass)
 *     takes the fallback, every time, instead of only when the upstream happens to be down.
 *
 * WHY IT REFUSES AND DOES NOT ALSO FAIL THE TEST. Charging each refusal to "the current test" was built
 * and measured first: a connect started by one test's background work can land during another test or
 * another file in the same worker, and 3 of the 21 files charged in one run were clean in the next.
 * A per-test failure would have made the gate nondeterministic — the very property this file removes.
 * All 21 files' assertions hold under refusal (48 tests failed only on that attribution, 0 on content).
 *
 * ALLOW-LIST, NOT DENY-LIST. Loopback (127.0.0.0/8, ::1 and its v4-mapped forms, `localhost`,
 * `*.localhost`), the unspecified addresses (0.0.0.0, ::) and unix-socket / pipe paths pass. Every other
 * destination is refused, private LAN ranges included: a LAN host is no more present on a CI runner
 * than Binance is. There is deliberately no opt-out: a test that needs a live upstream is a probe and
 * belongs in a script, not in the suite that gates every push.
 *
 * HONEST SCOPE. In-process TCP only. Not covered: processes a test spawns (their own runtime), the
 * node:test canaries (another runner), DNS-only lookups (none measured) and UDP.
 *
 * Proof: tests/unit/outbound-network-guard.test.ts.
 */
import net from 'node:net';

export const UNMOCKED_NETWORK = 'UNMOCKED_NETWORK';

/** Marks the installed `connect`, so a test can prove the guard is live in its own worker. */
export const GUARD_MARK = Symbol.for('algovault.test.outbound-network-guard');

// Node's own address matcher: it already folds every IPv6 spelling and the v4-mapped forms.
const LOCAL_ONLY = new net.BlockList();
LOCAL_ONLY.addSubnet('127.0.0.0', 8, 'ipv4');
LOCAL_ONLY.addAddress('0.0.0.0', 'ipv4');
LOCAL_ONLY.addAddress('::1', 'ipv6');
LOCAL_ONLY.addAddress('::', 'ipv6');

/** True only for a destination that can reach nothing but this machine. */
export function isLoopbackHost(raw: string): boolean {
  const h = raw.trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  const family = net.isIP(h);
  if (family === 4) return LOCAL_ONLY.check(h, 'ipv4');
  if (family === 6) return LOCAL_ONLY.check(h, 'ipv6');
  return false;
}

/** The destination of a `Socket#connect` call, in every argument form Node accepts. */
export function connectTarget(args: readonly unknown[]): { path: string } | { host: string; port: string } {
  // net.connect() and tls.connect() hand Socket#connect their pre-normalized [options, cb] array.
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  if (first !== null && typeof first === 'object') {
    const o = first as { path?: unknown; host?: unknown; port?: unknown };
    if (typeof o.path === 'string' && o.path !== '') return { path: o.path };
    return { host: typeof o.host === 'string' && o.host !== '' ? o.host : 'localhost', port: String(o.port ?? '') };
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return { path: first }; // connect(path[, cb])
  return { host: typeof args[1] === 'string' && args[1] !== '' ? args[1] : 'localhost', port: String(first ?? '') };
}

/** The error a refused connect fails with. */
export function refusal(host: string, port: string): Error & { code: string } {
  return Object.assign(
    new Error(
      `${UNMOCKED_NETWORK}: refused ${host}:${port} — tests never reach a live upstream; mock the module ` +
        'that makes the call (vi.mock) or stub fetch. Guard: tests/setup/outbound-network-guard.ts',
    ),
    { code: UNMOCKED_NETWORK },
  );
}

// Captured at load, before any test can install fake timers: a faked setImmediate would leave a
// refused socket pending forever instead of failing it.
const realSetImmediate = setImmediate;

const current = net.Socket.prototype.connect as typeof net.Socket.prototype.connect & Record<symbol, unknown>;
// Once per worker process: vitest re-evaluates this file for every test file, the prototype persists.
if (current[GUARD_MARK] !== true) {
  const original = current;
  const guarded = function (this: net.Socket, ...args: unknown[]): net.Socket {
    const target = connectTarget(args);
    if ('path' in target || isLoopbackHost(target.host)) return Reflect.apply(original, this, args) as net.Socket;
    const err = refusal(target.host, target.port);
    // Fail it the way a refused connect fails: asynchronously, after the caller attached its listeners.
    realSetImmediate(() => this.destroy(err));
    return this;
  };
  Object.defineProperty(guarded, GUARD_MARK, { value: true });
  net.Socket.prototype.connect = guarded as typeof net.Socket.prototype.connect;
}
