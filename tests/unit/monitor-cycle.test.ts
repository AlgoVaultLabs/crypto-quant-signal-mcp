/**
 * OPS-PAGE-TRUTH-W1 — one fault sends one page, with its real duration.
 *
 * On the night of 2026-12-14T20:13Z to 2026-12-15T02:28Z two stopped containers (the database and
 * the facilitator) sent 46 pages: the checks that only READ the database paged beside it, the same
 * page came back every 30 minutes, and 6 hours were called "≥68min" because the text multiplied
 * cycles by 2 minutes while a cycle took 10 to 12. These suites replay that night on the pure
 * decision `runCritical` runs, with the thresholds monitor.ts really carries.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import {
  CHECK_READS,
  LATE_STEPS_NOT_RUN,
  SEED_WAIT_MS,
  decideCycle,
  formatDuration,
  isBlocked,
  probeDatabase,
  type CheckKey,
  type CheckResults,
} from '../../src/scripts/monitor-cycle.js';
import { firePage, type AlertState } from '../../src/scripts/monitor-page.js';

const SRC = readFileSync(new URL('../../src/scripts/monitor.ts', import.meta.url), 'utf8');
const KEYS = Object.keys(CHECK_READS) as CheckKey[];
const MIN = 60_000;
const at = (iso: string) => Date.parse(iso);

/** The thresholds monitor.ts carries — read from it, so the replay can never use softer ones. */
const THRESHOLDS = (() => {
  const start = SRC.indexOf('const FAIL_THRESHOLDS');
  const block = SRC.slice(start, SRC.indexOf('\n};', start)).replace(/\/\/.*$/gm, '');
  return Object.fromEntries([...block.matchAll(/(\w+):\s*(\d+),/g)].map((m) => [m[1], Number(m[2])])) as Record<CheckKey, number>;
})();

const DB_ERROR = 'Database connection failed: connect EHOSTUNREACH 172.19.0.10:5432';
const FACILITATOR_ERROR = 'x402 facilitator down (HTTP 0) after 3 attempts (TimeoutError: The operation was aborted due to timeout)';
const SEED_ERROR = 'Seed OUTAGE: no seed fire reached ASTER 376m, BINANCE 376m in ≥45m — cron/container/DB-write outage (silent data-flywheel stall)';
/** What every reader of the database returned that night, had it been asked. */
const READERS_FAIL: CheckResults = {
  backfill: 'Backfill queue check failed: connect EHOSTUNREACH 172.19.0.10:5432',
  pfe_winrate: 'PFE win rate dropped to 83.0% (< 85%)',
  pfe_probe: 'PFE check failed: performance-public HTTP 500 after 1 attempts',
  seed_freshness: 'seed freshness unreadable',
  seed_attempt_freshness: SEED_ERROR,
};

interface Sent { key: string; msg: string; level: string; atMs: number }

const fresh = (): AlertState => ({ lastAlerted: {}, consecutiveFails: {} });
const clean = (): CheckResults => Object.fromEntries(KEYS.map((k) => [k, null]));

/** Run one cycle the way runCritical does: skip what cannot be measured, decide, send, mark. */
function tick(state: AlertState, fails: CheckResults, nowMs: number, delivered = true) {
  const results: CheckResults = {};
  for (const key of KEYS) {
    if (isBlocked(key, results)) continue;
    results[key] = fails[key] ?? null;
  }
  const cycle = decideCycle({ state, results, thresholds: THRESHOLDS, nowMs });
  const sent: Sent[] = [];
  for (const p of cycle.pages) {
    if (!delivered) continue;
    cycle.next.lastAlerted[p.key] = nowMs;
    cycle.next.pagesDelivered = { ...cycle.next.pagesDelivered, [p.key]: (cycle.next.pagesDelivered?.[p.key] ?? 0) + 1 };
    sent.push({ key: p.key, msg: p.msg, level: p.level, atMs: nowMs });
  }
  // The state goes through the same JSON file between two cron runs.
  return { state: JSON.parse(JSON.stringify(cycle.next)) as AlertState, sent, cycle };
}

function replay(fromMs: number, toMs: number, stepMs: number, fails: (nowMs: number) => CheckResults, start = fresh()) {
  let state = start;
  const sent: Sent[] = [];
  const lines: string[] = [];
  for (let now = fromMs; now <= toMs; now += stepMs) {
    const r = tick(state, fails(now), now);
    state = r.state;
    sent.push(...r.sent);
    lines.push(...r.cycle.lines);
  }
  return { state, sent, lines };
}

const gaps = (pages: Sent[]) => pages.slice(1).map((p, i) => (p.atMs - pages[i].atMs) / MIN);
const statedMinutes = (msg: string) => {
  const m = msg.match(/failing since \d\d:\d\dZ \((?:(\d+) h )?(\d+) min\)$/);
  expect(m, `no duration at the end of: ${msg}`).not.toBeNull();
  return Number(m![1] ?? 0) * 60 + Number(m![2]);
};

const START = at('2026-12-14T20:14:00Z');
const END = at('2026-12-15T02:28:00Z');
const nightFails = (): CheckResults => ({ database: DB_ERROR, facilitator: FACILITATOR_ERROR, ...READERS_FAIL });

describe('the night of 2026-12-14, replayed in 2-minute cycles', () => {
  const { sent } = replay(START, END, 2 * MIN, nightFails);
  const of = (key: string) => sent.filter((p) => p.key === key);

  it.each(['database', 'facilitator'])('%s: one page at its threshold, then reminders 30 min, 1 h and 2 h apart', (key) => {
    const pages = of(key);
    expect(pages.map((p) => new Date(p.atMs).toISOString().slice(11, 16))).toEqual(['20:16', '20:46', '21:46', '23:46']);
    expect(gaps(pages)).toEqual([30, 60, 120]);
    expect(pages.every((p) => p.level === 'critical')).toBe(true);
  });

  it('nothing else pages: not the backfill, not the win rate, not the seeds', () => {
    expect([...new Set(sent.map((p) => p.key))].sort()).toEqual(['database', 'facilitator']);
    expect(sent).toHaveLength(8); // 46 that night
  });

  it('every page states the true duration, to within one cycle', () => {
    for (const p of sent) {
      expect(p.msg).toContain('failing since 20:14Z (');
      expect(Math.abs(statedMinutes(p.msg) - (p.atMs - START) / MIN)).toBeLessThanOrEqual(2);
    }
    expect(of('database').at(-1)!.msg).toMatch(/failing since 20:14Z \(3 h 32 min\)$/);
  });

  it('the database page names every check it keeps from running', () => {
    for (const p of of('database')) {
      for (const key of KEYS.filter((k) => CHECK_READS[k] === 'database')) expect(p.msg).toContain(`\`${key}\``);
      expect(p.msg).not.toContain('`facilitator`');
    }
  });

  it('a longer outage goes on at 4 h', () => {
    const long = replay(START, START + 20 * 60 * MIN, 2 * MIN, () => ({ database: DB_ERROR }));
    expect(gaps(long.sent)).toEqual([30, 60, 120, 240, 240, 240, 240]);
  });
});

describe('the clock', () => {
  it('slow cycles do not shorten the outage: that night the cycles were 10 to 12 minutes apart', () => {
    // The first 20 cycle starts of the outage, from /var/log/algovault-monitor.log.
    const starts = ['20:14:02', '20:24:01', '20:36:01', '20:48:01', '20:58:01', '21:10:01', '21:22:01', '21:34:00', '21:44:01',
      '21:54:01', '22:04:01', '22:14:00', '22:24:01', '22:36:01', '22:46:01', '22:58:01', '23:10:01', '23:20:00', '23:32:02', '23:44:01']
      .map((t) => at(`2026-12-14T${t}Z`));
    let state = fresh();
    const sent: Sent[] = [];
    for (const now of starts) {
      const r = tick(state, { database: DB_ERROR }, now);
      state = r.state;
      sent.push(...r.sent);
    }
    expect(sent.length).toBeGreaterThanOrEqual(3);
    for (const p of sent) expect(statedMinutes(p.msg)).toBe(Math.floor((p.atMs - starts[0]) / MIN));
    expect(statedMinutes(sent.at(-1)!.msg)).toBeGreaterThan(100);
  });

  it('reads as hours and minutes', () => {
    expect(formatDuration(0)).toBe('0 min');
    expect(formatDuration(59 * MIN + 59_000)).toBe('59 min');
    expect(formatDuration(60 * MIN)).toBe('1 h 0 min');
    expect(formatDuration(370 * MIN)).toBe('6 h 10 min');
    expect(formatDuration(-5)).toBe('0 min');
  });

  it('a pass clears it: the next failure starts its own clock', () => {
    const a = replay(START, START + 10 * MIN, 2 * MIN, () => ({ facilitator: FACILITATOR_ERROR }));
    expect(a.state.failingSince?.facilitator).toBe(START);
    const ok = tick(a.state, {}, START + 12 * MIN);
    expect(ok.state.failingSince?.facilitator).toBeUndefined();
    expect(ok.state.pagesDelivered?.facilitator).toBeUndefined();
    const b = replay(START + 60 * MIN, START + 64 * MIN, 2 * MIN, () => ({ facilitator: FACILITATOR_ERROR }), ok.state);
    expect(b.sent[0].msg).toMatch(/failing since 21:14Z \(2 min\)$/);
  });

  it('a state file without the new fields loads', () => {
    const old = { lastAlerted: { facilitator: START - 31 * MIN }, consecutiveFails: { facilitator: 4 } } as AlertState;
    const r = tick(old, { facilitator: FACILITATOR_ERROR }, START);
    expect(r.sent).toHaveLength(1);
    expect(r.state.consecutiveFails.facilitator).toBe(5);
    expect(old).toEqual({ lastAlerted: { facilitator: START - 31 * MIN }, consecutiveFails: { facilitator: 4 } }); // the input is never written
  });
});

describe('reminders', () => {
  it('the clean-up keeps a key that is still failing, however old its last page is', () => {
    const { state, sent } = replay(START, START + 5 * 60 * MIN, 2 * MIN, () => ({ facilitator: FACILITATOR_ERROR }));
    expect(state.lastAlerted.facilitator).toBe(sent.at(-1)!.atMs);
    expect(START + 5 * 60 * MIN - state.lastAlerted.facilitator).toBeGreaterThan(60 * MIN);
    expect(sent).toHaveLength(4);
  });

  it('it keeps a reader of the database that was failing before the outage', () => {
    const before = replay(START - 60 * MIN, START - 2 * MIN, 2 * MIN, () => ({ backfill: 'Backfill queue stuck: 61,000 pending (> 50,000)' }));
    const pagesBefore = before.sent.length;
    const during = replay(START, START + 4 * 60 * MIN, 2 * MIN, nightFails, before.state);
    expect(during.state.consecutiveFails.backfill).toBe(before.state.consecutiveFails.backfill);
    expect(during.state.failingSince?.backfill).toBe(START - 60 * MIN);
    expect(during.state.lastAlerted.backfill).toBe(before.sent.at(-1)!.atMs);
    expect(during.state.pagesDelivered?.backfill).toBe(pagesBefore);
  });

  it('it still drops a key that is not failing after 2 h, count included', () => {
    const state: AlertState = {
      lastAlerted: { 'digest_freshness:monitor-daily-digest': START - 121 * MIN, exchanges: START - 119 * MIN },
      consecutiveFails: {},
      pagesDelivered: { 'digest_freshness:monitor-daily-digest': 1 },
    };
    const r = tick(state, {}, START);
    expect(r.state.lastAlerted).toEqual({ exchanges: START - 119 * MIN });
    expect(r.state.pagesDelivered).toEqual({});
  });

  it('only delivered pages count: an undelivered one comes back on the next cycle', () => {
    let r = tick(fresh(), { facilitator: FACILITATOR_ERROR }, START);
    r = tick(r.state, { facilitator: FACILITATOR_ERROR }, START + 2 * MIN, false);
    expect(r.cycle.pages).toHaveLength(1);
    expect(r.state.pagesDelivered?.facilitator).toBeUndefined();
    r = tick(r.state, { facilitator: FACILITATOR_ERROR }, START + 4 * MIN);
    expect(r.sent).toHaveLength(1);
  });

  it('a check that flaps pages at most every 30 minutes, as before', () => {
    const flapping = (now: number): CheckResults => ((now - START) / MIN % 10 < 8 ? { facilitator: FACILITATOR_ERROR } : {});
    const { sent } = replay(START, START + 120 * MIN, 2 * MIN, flapping);
    for (const g of gaps(sent)) expect(g).toBeGreaterThanOrEqual(30);
    expect(sent.length).toBeGreaterThanOrEqual(3);
  });

  it('firePage counts what it delivered, and only that', async () => {
    const state = fresh();
    await firePage({ state, key: 'database', msg: 'm', level: 'critical', send: async () => false });
    expect(state.pagesDelivered?.database).toBeUndefined();
    await firePage({ state, key: 'database', msg: 'm', level: 'critical', send: async () => true });
    await firePage({ state, key: 'database', msg: 'm', level: 'critical', send: async () => true });
    expect(state.pagesDelivered?.database).toBe(2);
  });
});

describe('after the database is back', () => {
  const outage = () => replay(START, END, 2 * MIN, nightFails).state;
  const stale: CheckResults = { seed_attempt_freshness: SEED_ERROR };

  it('the seeds cannot page for 15 minutes, and page once if they are still stale then', () => {
    const back = END + 2 * MIN;
    const { sent, lines } = replay(back, back + 40 * MIN, 2 * MIN, () => stale, outage());
    expect(sent.map((p) => p.key)).toEqual(['seed_attempt_freshness']);
    expect(sent[0].atMs - back).toBeGreaterThanOrEqual(15 * MIN);
    expect(sent[0].atMs - back).toBeLessThanOrEqual(17 * MIN);
    expect(lines.some((l) => l.includes('waits until 02:45Z') && l.includes('seed_attempt_freshness'))).toBe(true);
  });

  it('that night they were back after six minutes: no seed page at all', () => {
    const back = END + 2 * MIN;
    const { sent } = replay(back, back + 60 * MIN, 2 * MIN, (now) => (now < back + 6 * MIN ? stale : {}), outage());
    expect(sent).toEqual([]);
  });

  it('a database that failed for one cycle explains no 45-minute silence, so it delays no seed page', () => {
    const flicker = (now: number): CheckResults => ((now - START) / MIN % 10 === 4 ? { database: DB_ERROR } : stale);
    const { sent } = replay(START, START + 30 * MIN, 2 * MIN, flicker);
    expect(sent.map((p) => p.key)).toEqual(['seed_attempt_freshness']);
    expect((sent[0].atMs - START) / MIN).toBeLessThanOrEqual(6);
  });

  it('SEED_WAIT_MS is the 15 minutes the page relies on', () => expect(SEED_WAIT_MS).toBe(15 * MIN));
});

describe('a fault of its own pages exactly as before', () => {
  it.each<[CheckKey, string, number]>([
    ['backfill', 'Backfill queue stuck: 61,000 pending (> 50,000)', 1],
    ['backfill', 'Backfill queue check failed: connection terminated', 2], // a transient failure is floored to 2
    ['pfe_winrate', 'PFE win rate dropped to 83.0% (< 85%)', 1],
    ['pfe_probe', 'PFE check failed: performance-public HTTP 500 after 1 attempts', 3],
    ['seed_attempt_freshness', SEED_ERROR, 3],
    ['gas_wallet', 'Gas wallet low', 3],
    ['exchanges', 'Exchange API failures: OKX', 3],
    ['server_health', 'API server down (HTTP 503) after 3 attempts', 2],
  ])('%s: "%s" pages on failing cycle %i', (key, error, cycle) => {
    const { sent } = replay(START, START + 20 * MIN, 2 * MIN, () => ({ [key]: error }));
    expect(sent).toHaveLength(1);
    expect(sent[0].key).toBe(key);
    expect((sent[0].atMs - START) / (2 * MIN) + 1).toBe(cycle);
    expect(sent[0].level).toBe(['server_health', 'facilitator', 'database'].includes(key) ? 'critical' : 'warning');
    expect(sent[0].msg.startsWith(error)).toBe(true);
  });
});

describe('what a cycle logs', () => {
  it('one line names every check and its result', () => {
    const healthy = tick(fresh(), {}, START).cycle.lines.join('\n');
    for (const key of KEYS) expect(healthy).toContain(`${key}=ok`);
    const down = tick(fresh(), nightFails(), START).cycle.lines.join('\n');
    for (const key of KEYS) expect(down).toContain(`${key}=${key === 'database' || key === 'facilitator' ? 'FAIL' : CHECK_READS[key] ? 'NOT_MEASURED' : 'ok'}`);
  });

  it('a check that never ran is named, not counted as a pass', () => {
    const results = clean();
    delete results.exchanges;
    const r = decideCycle({ state: { lastAlerted: {}, consecutiveFails: { exchanges: 2 } }, results, thresholds: THRESHOLDS, nowMs: START });
    expect(r.lines.join('\n')).toContain('exchanges=NOT_MEASURED');
    expect(r.next.consecutiveFails.exchanges).toBe(2);
  });

  it('the late steps say INDETERMINATE once each, on the token a reader already knows', () => {
    expect(LATE_STEPS_NOT_RUN).toHaveLength(3);
    for (const token of ['[ledger] DRAIN_VERDICT=', '[monitor] DIGEST_FRESHNESS_VERDICT=', '[monitor] CATCHUP_DECISION=']) {
      expect(LATE_STEPS_NOT_RUN.filter((l) => l.startsWith(`${token}INDETERMINATE `))).toHaveLength(1);
    }
    expect(decideCycle({ state: fresh(), results: { database: DB_ERROR }, thresholds: THRESHOLDS, nowMs: START }).databaseDown).toBe(true);
    expect(decideCycle({ state: fresh(), results: clean(), thresholds: THRESHOLDS, nowMs: START }).databaseDown).toBe(false);
  });
});

describe('monitor.ts runs this decision', () => {
  const body = SRC.slice(SRC.indexOf('async function runCritical('), SRC.indexOf('/** CH3 — one page per missed period'));

  it('its list holds every declared check once, the database first, and every check has a threshold', () => {
    const listed = [...body.matchAll(/^ {4}\['(\w+)',/gm)].map((m) => m[1]);
    expect(listed[0]).toBe('database');
    expect([...listed].sort()).toEqual([...KEYS].sort());
    expect(Object.keys(THRESHOLDS).sort()).toEqual([...KEYS].sort());
  });

  it('it asks isBlocked before it runs a check, and leaves the late steps when the database is down', () => {
    expect(body).toMatch(/if \(isBlocked\(key, results\)\) continue;/);
    expect(body.indexOf('LATE_STEPS_NOT_RUN')).toBeGreaterThan(-1);
    expect(body.indexOf('LATE_STEPS_NOT_RUN')).toBeLessThan(body.indexOf('await drainDigestStep()'));
  });

  it('no duration comes from a cycle count', () => {
    expect(SRC).not.toMatch(/consecutive\w* \* \d|sustainedMin/);
  });
});

describe('probeDatabase — one short connection', () => {
  const servers: net.Server[] = [];
  const listen = (onSocket: (s: net.Socket) => void) => new Promise<number>((resolve) => {
    const sockets = new Set<net.Socket>();
    const server = net.createServer((s) => {
      sockets.add(s);
      s.on('error', () => undefined);
      onSocket(s);
    });
    server.on('close', () => sockets.forEach((s) => s.destroy()));
    servers.push(server);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port));
  });
  afterEach(() => {
    for (const s of servers.splice(0)) { s.close(); s.emit('close'); }
  });

  /** A server that speaks just enough of the protocol to accept a login and answer queries. */
  const postgres = (seen: string[]) => (s: net.Socket) => {
    const msg = (type: string, payload: Buffer) => {
      const head = Buffer.alloc(5);
      head.write(type, 0, 'latin1');
      head.writeInt32BE(payload.length + 4, 1);
      return Buffer.concat([head, payload]);
    };
    const ready = msg('Z', Buffer.from('I'));
    let started = false;
    s.on('data', (d) => {
      if (!started) {
        started = true;
        s.write(Buffer.concat([msg('R', Buffer.from([0, 0, 0, 0])), ready]));
      } else if (d[0] === 0x51) {
        seen.push(d.subarray(5, d.length - 1).toString());
        s.write(Buffer.concat([msg('C', Buffer.from('SELECT 1\0')), ready]));
      }
    });
  };

  it('a healthy database answers one statement, and no table setup runs', async () => {
    const seen: string[] = [];
    const port = await listen(postgres(seen));
    expect(await probeDatabase(`postgres://u:p@127.0.0.1:${port}/d`)).toBeNull();
    expect(seen).toEqual(['SELECT 1']);
  });

  it('a closed port is a failure that names the cause', async () => {
    const port = await listen(() => undefined);
    await new Promise<void>((r) => servers.pop()!.close(() => r()));
    expect(await probeDatabase(`postgres://u:p@127.0.0.1:${port}/d`)).toMatch(/^Database connection failed: .*ECONNREFUSED/);
  });

  it('a host that accepts and never answers costs the limit, not a retry ladder', async () => {
    const port = await listen(() => undefined);
    const t0 = Date.now();
    expect(await probeDatabase(`postgres://u:p@127.0.0.1:${port}/d`, 200)).toMatch(/^Database connection failed: .*(timeout|timed out)/i);
    expect(Date.now() - t0).toBeLessThan(1_500);
  });

  it('monitor.ts checks the database through it, with the 5-second limit', () => {
    const fn = SRC.slice(SRC.indexOf('async function checkDatabase('), SRC.indexOf('async function checkExchangeHealth('));
    expect(fn).toMatch(/probeDatabase\(process\.env\.DATABASE_URL\)/);
    expect(readFileSync(new URL('../../src/scripts/monitor-cycle.ts', import.meta.url), 'utf8')).toMatch(/limitMs = 5_000/);
  });
});
