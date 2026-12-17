/**
 * OPS-PAGE-TRUTH-W1 — what one monitor cycle pages, as a pure function of (state, results, now).
 *
 * `monitor --mode critical` runs its checks, calls `decideCycle`, sends the pages through
 * `firePage` and saves the state. Everything that decides lives here, so a past night can be
 * replayed in a test (tests/unit/monitor-cycle.test.ts replays 2026-12-14, when two stopped
 * containers sent 46 pages).
 *
 *   one cause, one page — a check that reads the database does not run while the database fails:
 *                its counters stay as they were, and the database page names it;
 *   a real clock — `failingSince` is an instant. A duration is never derived from a cycle count,
 *                because a cycle that meets an outage takes minutes, not the cron's two;
 *   spaced reminders — 30 min, 1 h, 2 h, then every 4 h, counted from DELIVERED pages.
 *
 * `probeDatabase` at the end is the one function here that does I/O.
 */
import { mdValue } from '../lib/markdown-safe.js';
import { classifyProbeFailure, effectiveFailThreshold } from '../lib/probe-failure-class.js';
import { DEDUP_WINDOW_MS, shouldAlert, type AlertState, type PageLevel } from './monitor-page.js';

/**
 * Every check of the cycle and what it has to read first. `CheckKey` is derived from this map, so
 * a new check does not compile until it says whether it depends on the database.
 */
export const CHECK_READS = {
  database: null,
  server_health: null,
  facilitator: null,
  gas_wallet: null,
  exchanges: null,
  backfill: 'database',
  pfe_winrate: 'database',
  pfe_probe: 'database',
  seed_freshness: 'database',
  seed_attempt_freshness: 'database',
} as const satisfies Record<string, 'database' | null>;

export type CheckKey = keyof typeof CHECK_READS;

/** A check's result: its error text, or null for a pass. A key that is absent did not run. */
export type CheckResults = Partial<Record<CheckKey, string | null>>;

const KEYS = Object.keys(CHECK_READS) as CheckKey[];
const CRITICAL: ReadonlySet<CheckKey> = new Set<CheckKey>(['server_health', 'facilitator', 'database']);

/** The wait before each reminder, by how many pages of this failure were delivered; the last one repeats. */
const REMINDER_GAPS_MS = [DEDUP_WINDOW_MS, 60 * 60_000, 2 * 60 * 60_000, 4 * 60 * 60_000];

/** A key that is not failing leaves `lastAlerted` after this long. */
const FORGET_AFTER_MS = 2 * 60 * 60_000;

/** No seed can have written while the database was down, so their staleness means nothing until they had time to. */
export const SEED_WAIT_MS = 15 * 60_000;

/** What the three late steps print, instead of running, while the database fails: each reads or writes it. */
export const LATE_STEPS_NOT_RUN: readonly string[] = [
  '[ledger] DRAIN_VERDICT=INDETERMINATE not run: the database check failed',
  '[monitor] DIGEST_FRESHNESS_VERDICT=INDETERMINATE not run: the database check failed',
  '[monitor] CATCHUP_DECISION=INDETERMINATE not run: the database check failed',
];

/** Can this check be measured now? `database` runs first, so its result is there to ask. */
export function isBlocked(key: CheckKey, results: CheckResults): boolean {
  return CHECK_READS[key] === 'database' && !!results.database;
}

export function formatDuration(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

const hhmm = (ms: number) => `${new Date(ms).toISOString().slice(11, 16)}Z`;

export interface CyclePage {
  key: CheckKey;
  msg: string;
  level: PageLevel;
  error: string;
  consecutive: number;
}

export interface CycleDecision {
  /** In check order; the caller sends each through `firePage`, which marks `next`. */
  pages: CyclePage[];
  lines: string[];
  next: AlertState;
  suppressed: number;
  recovered: number;
  databaseDown: boolean;
}

/** PURE: `state` is not written. */
export function decideCycle(args: {
  state: AlertState;
  results: CheckResults;
  /** Failing cycles before a check may page. */
  thresholds: Readonly<Record<CheckKey, number>>;
  nowMs: number;
}): CycleDecision {
  const { results, nowMs } = args;
  const next = {
    ...args.state,
    lastAlerted: { ...args.state.lastAlerted },
    consecutiveFails: { ...args.state.consecutiveFails },
    failingSince: { ...args.state.failingSince },
    pagesDelivered: { ...args.state.pagesDelivered },
  };
  const pages: CyclePage[] = [];
  const lines: string[] = [];
  const summary: string[] = [];
  let suppressed = 0;
  let recovered = 0;

  // A recovery counts only when the failure had lasted to its threshold: one failed cycle cannot
  // explain the 45 minutes of silence a seed page needs, and must not delay one.
  if (results.database === null && (next.consecutiveFails.database ?? 0) >= args.thresholds.database) {
    next.databaseRecoveredAt = nowMs;
  }
  const seedWaitUntil = (next.databaseRecoveredAt ?? -Infinity) + SEED_WAIT_MS;
  if (nowMs >= seedWaitUntil) delete next.databaseRecoveredAt;

  for (const key of KEYS) {
    const error = results[key];
    if (error === undefined || isBlocked(key, results)) {
      summary.push(`${key}=NOT_MEASURED`);
      continue;
    }
    if (error === null) {
      summary.push(`${key}=ok`);
      const was = next.consecutiveFails[key] ?? 0;
      if (was > 0) {
        recovered++;
        lines.push(`[monitor] auto-recovered: ${key} (was ${was} consecutive cycle(s) failing)`);
      }
      delete next.consecutiveFails[key];
      delete next.failingSince[key];
      delete next.pagesDelivered[key];
      continue;
    }

    summary.push(`${key}=FAIL`);
    const consecutive = (next.consecutiveFails[key] ?? 0) + 1;
    next.consecutiveFails[key] = consecutive;
    const since = (next.failingSince[key] ??= nowMs);
    // OPS-MONITOR-TRANSIENT-CLASSIFY-W1 — the one place every failure flows through. A transient or
    // could-not-measure failure is floored to >= TRANSIENT_MIN_CYCLES, so a single blip never pages;
    // a CONFIRMED breach (queue depth, win-rate drop) keeps its own threshold.
    const threshold = effectiveFailThreshold(args.thresholds[key], error);
    const delivered = next.pagesDelivered[key] ?? 0;
    const gap = REMINDER_GAPS_MS[Math.min(Math.max(delivered, 1), REMINDER_GAPS_MS.length) - 1];

    if (consecutive < threshold) {
      suppressed++;
      lines.push(`[monitor] auto-recovery window (${consecutive}/${threshold}, ${classifyProbeFailure(error)}): ${key}: ${error}`);
    } else if (key === 'seed_attempt_freshness' && nowMs < seedWaitUntil) {
      suppressed++;
      lines.push(`[monitor] the database is just back — waits until ${hhmm(seedWaitUntil)} (consecutive=${consecutive}): ${key}: ${error}`);
    } else if (!shouldAlert(next, key, nowMs, gap)) {
      suppressed++;
      lines.push(`[monitor] suppressed (next reminder ${hhmm(next.lastAlerted[key] + gap)}, consecutive=${consecutive}): ${key}: ${error}`);
    } else {
      const waiting = KEYS.filter((k) => key === 'database' && CHECK_READS[k] === 'database');
      const explains = waiting.length > 0 ? `. Not checked while it is down: ${waiting.map(mdValue).join(', ')}` : '';
      pages.push({
        key,
        level: CRITICAL.has(key) ? 'critical' : 'warning',
        msg: `${error}${explains} — failing since ${hhmm(since)} (${formatDuration(nowMs - since)})`,
        error,
        consecutive,
      });
    }
  }

  for (const [key, ts] of Object.entries(next.lastAlerted)) {
    // A key that still fails keeps its last page: forgetting it would restart the reminders.
    if (nowMs - ts <= FORGET_AFTER_MS || next.consecutiveFails[key]) continue;
    delete next.lastAlerted[key];
    delete next.pagesDelivered[key];
  }

  lines.unshift(`[monitor] checks: ${summary.join(' ')}`);
  return { pages, lines, next, suppressed, recovered, databaseDown: !!results.database };
}

/**
 * Is the database there? One connection, one statement, one limit for both — and not through
 * `dbQuery`, whose first call in a process sends the whole table setup: 45 statements, each lost
 * after 4 tries, which is what made an outage cycle take 10 to 12 minutes.
 */
export async function probeDatabase(connectionString: string, limitMs = 5_000): Promise<string | null> {
  let client: import('pg').Client | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    const { Client } = require('pg') as typeof import('pg');
    const c = new Client({ connectionString, connectionTimeoutMillis: limitMs, query_timeout: limitMs });
    client = c;
    c.on('error', () => undefined); // a connection lost after its answer must not crash the tick
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${limitMs} ms`)), limitMs);
    });
    await Promise.race([c.connect().then(() => c.query('SELECT 1')), limit]);
    return null;
  } catch (err) {
    const e = err as Error & { code?: string };
    return `Database connection failed: ${e?.message || e?.code || String(err)}`;
  } finally {
    clearTimeout(timer);
    void client?.end().catch(() => undefined);
  }
}
