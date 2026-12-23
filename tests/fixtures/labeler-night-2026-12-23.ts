/**
 * The night of 2026-12-23 as signal-1 recorded it (OPS-LABEL-RACE-WHOLE-NIGHT-W1). Three deploys stopped the labeler,
 * and a 1-minute catch-up run finished the night. The DONE counters are the log's own. The row counts are cardinalities
 * by `computed_at` window, read 2026-12-23 — no label, barrier or return column was read.
 */
export interface NightRun {
  /** The run's start; its id is `dwr-<start>`. */ start: string;
  /** The DONE line's instant; null = killed before it could write one. */ end: string | null;
  outcome: string;
  budgetMin: number;
  /** DONE counters. */ v2Refused: number; v2UnreachableHistory: number; errors: number; v2NoV1Twin: number;
  /** Rows of each family written in the run's window. */ v1: number; v2: number;
  /** Signals with a `-v1` row in the window and no `-v2` row by its end. */ m: number;
}

export const NIGHT: NightRun[] = [
  { start: '2026-12-23T02:32:09.271Z', end: '2026-12-23T04:08:20.157Z', outcome: 'stopped', budgetMin: 210, v2Refused: 5, v2UnreachableHistory: 84, errors: 65, v2NoV1Twin: 0, v1: 16607, v2: 16353, m: 89 },
  { start: '2026-12-23T04:09:50.522Z', end: '2026-12-23T05:08:02.290Z', outcome: 'stopped', budgetMin: 112, v2Refused: 29, v2UnreachableHistory: 208, errors: 40, v2NoV1Twin: 0, v1: 5946, v2: 5244, m: 237 },
  { start: '2026-12-23T05:09:14.253Z', end: '2026-12-23T05:58:05.274Z', outcome: 'stopped', budgetMin: 52, v2Refused: 0, v2UnreachableHistory: 6, errors: 42, v2NoV1Twin: 423, v1: 11042, v2: 11445, m: 6 },
  { start: '2026-12-23T05:59:35.404Z', end: '2026-12-23T06:00:36.869Z', outcome: 'global-budget', budgetMin: 1, v2Refused: 0, v2UnreachableHistory: 0, errors: 11, v2NoV1Twin: 0, v1: 105, v2: 105, m: 0 },
];
export const NIGHT_ROWS = 66847;

/** The night before: one run, never stopped. The canary said PASS on it. */
export const SINGLE: NightRun[] = [
  { start: '2026-12-22T02:32:12.557Z', end: '2026-12-22T06:02:17.418Z', outcome: 'global-budget', budgetMin: 210, v2Refused: 43, v2UnreachableHistory: 372, errors: 7, v2NoV1Twin: 644, v1: 26546, v2: 25953, m: 413 },
];

/** The scheduled nightly's first line. A catch-up run is launched by the deploy and never prints it. */
export const NIGHTLY_START = '[nightly-carry-labeler] STEP raw-incremental START';

/** One run's lines, in the order the labeler prints them. */
export function runLog(r: NightRun): string[] {
  const stopped = r.outcome === 'stopped';
  const cut = r === SINGLE[0] ? 2 : 0;
  const lines = [
    `[detector-run] run_id=dwr-${r.start}`,
    `[${r.start}] DWR backfill start — 29307 groups over 15 venues (rotation: BYBIT>OKX), specs=[x] lookback=21d budget=${r.budgetMin}m/venue<=45m`,
    '[venue-summary] BYBIT: groups 9/9 outcome=complete elapsed=5s',
  ];
  if (r.end === null) return lines;
  if (stopped) {
    lines.push('[graceful-stop] stop requested (SIGTERM) — checkpointing at the next venue/group boundary');
    lines.push('[graceful-stop] checkpointed at the BYBIT boundary — remaining venues resume from DB state next run');
  }
  lines.push(`[detector-envelope] ${JSON.stringify({ schema_version: 1, detector: 'directional-label-capacity', run_id: `dwr-${r.start}`, run_outcome: r.outcome })}`);
  lines.push(`[${r.end}] DONE ${JSON.stringify({
    groups: 1, written: r.v1 + r.v2, v2Labeled: r.v2, v2Deferred: 0, v2Refused: r.v2Refused, v2UnreachableDepth: 0,
    v2UnreachableHistory: r.v2UnreachableHistory, v2HeldBack: 0, v2HeldBackReleased: 0, v2NoV1Twin: r.v2NoV1Twin,
    v1CutUnwritable: cut, budgetSkips: 0, errors: r.errors,
  })}`);
  return lines;
}

/** A log of nights; each night opens with the scheduled nightly's own start line. */
export function nightLog(...nights: NightRun[][]): string {
  return nights.flatMap((n) => [NIGHTLY_START, '[nightly-carry-labeler] STEP directional-labels START', ...n.flatMap(runLog)]).join('\n') + '\n';
}
