// expectancy/spread/spread-table-run.ts — AOE-SPREAD-TABLE-W1 (ARC-AOE-AUTOTUNE T15): the spread table's entry point.
//
// Runs INSIDE the app container (`docker exec <ctr> node dist/scripts/expectancy/spread/spread-table-run.js …`), where
// DATABASE_URL reaches the store; T10's round passes the table it writes to the gate as `spreads`:
//   --to T          the window's end, epoch ms or ISO-8601 with its zone (Z or ±hh:mm; a zoneless one is refused: it
//                   would read as host-local time), on the hour and not in the future (default: now, on the hour);
//                   the window is [T − 28 d, T) (spread-table.ts SPREAD_REGISTERED)
//   --coins K,K,…   the `venue|coin` keys the caller needs a row for (registry-live.ts `coinKey`); quote the list
//   --out FILE      where an OK table's JSON is written ({ spreads, floor, belowFloor, refused, counts, registered });
//                   nothing is written otherwise
//   --self-test     the build's and the token's two-way self-test, hermetic (no database)
// One read: SPREAD_SQL, a SELECT of venue, symbol, ts and spread_bps over the window, nothing else (no outcome column).
// Exactly one SPREAD_TABLE_VERDICT=OK|FAIL|INDETERMINATE line, last: OK exit 0, FAIL (bad arguments, a duplicate key)
// exit 1, INDETERMINATE (the read failed, the window is empty, a key under the floor or absent; each named) exit 3.
// Anything thrown is INDETERMINATE, exit 3 — never a FATAL with no token.
import fs from 'node:fs';
import { dbQuery, isPgBackend } from '../../../lib/performance-db.js';
import { runScript } from '../../../lib/script-lifecycle.js';
import {
  SPREAD_REGISTERED, TOKEN, spreadSelfTest, spreadTableOf, spreadVerdictOf, windowRefusal, type SpreadSample,
} from './spread-table.js';

/** The CLI's one read: the instrument's four columns over the half-open window. */
export const SPREAD_SQL = 'SELECT venue, symbol, ts, spread_bps FROM structural_snapshots WHERE ts >= $1 AND ts < $2';

export interface RunDeps {
  nowMs: number;
  /** The store, or null when there is none (no DATABASE_URL): the read then fails, INDETERMINATE. */
  query: ((sql: string, params: readonly unknown[]) => Promise<Array<Record<string, unknown>>>) | null;
  log: (line: string) => void;
  writeFile: (path: string, text: string) => void;
  /** The self-test (spread-table.ts `spreadSelfTest`); a seam for the test of its FAIL exit only — main() never sets it. */
  selfTest?: typeof spreadSelfTest;
}

const FLAGS = new Set(['--to', '--coins', '--out']);
const KEY_RE = /^[A-Z0-9]+\|[^|,\s]+$/;
const iso = (ms: number): string => new Date(ms).toISOString();

/** An ISO-8601 instant that names its zone. Without `Z` or `±hh:mm`, Date.parse reads host-local time (review-1 R1). */
const ISO_ZONED_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** `--to`: epoch ms digits or an ISO-8601 instant with its zone; null when it is neither. */
function toOf(raw: string): number | null {
  if (/^\d+$/.test(raw)) { const n = Number(raw); return Number.isSafeInteger(n) ? n : null; }
  if (!ISO_ZONED_RE.test(raw)) return null;
  const n = Date.parse(raw);
  return Number.isFinite(n) ? n : null;
}

export async function spreadRun(argv: readonly string[], d: RunDeps): Promise<number> {
  const R = SPREAD_REGISTERED;
  const say = (line: string, code: number): number => { d.log(line); return code; };
  const fail = (why: string): number => say(`${TOKEN}=FAIL — bad arguments: ${why}; nothing written`, 1);
  if (argv.includes('--self-test')) {
    if (argv.length !== 1) return fail('--self-test takes no other argument');
    const t = (d.selfTest ?? spreadSelfTest)();
    for (const l of t.lines) d.log(l);
    const n = t.lines.length, bad = t.lines.filter((l) => !l.startsWith('ok'));
    d.log(`SPREAD_TABLE_SELFTEST=${t.ok ? 'PASS' : 'FAIL'}`);
    return t.ok ? say(`${TOKEN}=OK — self-test: ${n} of ${n} checks hold`, 0) : say(`${TOKEN}=FAIL — self-test: ${bad.length} of ${n} checks fail (${bad.join(' | ')})`, 1);
  }
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i], v = argv[i + 1];
    if (!FLAGS.has(k)) return fail(`unknown argument ${k} (${[...FLAGS].join(' ')} | --self-test)`);
    if (v === undefined || v === '' || v.startsWith('--')) return fail(`${k} needs a value`);
    if (args.has(k)) return fail(`${k} given twice`);
    args.set(k, v);
  }
  const hour = Math.floor(d.nowMs / R.hourMs) * R.hourMs;
  let toMs = hour;
  if (args.has('--to')) {
    const t = toOf(args.get('--to')!);
    if (t === null) return fail(`--to ${args.get('--to')} is neither epoch ms nor ISO-8601 with a zone (Z or ±hh:mm)`);
    if (t % R.hourMs !== 0) return fail(`--to ${iso(t)} is not on the hour`);
    if (t > hour) return fail(`--to ${iso(t)} is after the current hour ${iso(hour)}`);
    toMs = t;
  }
  const w = { fromMs: toMs - R.windowMs, toMs };
  const wWhy = windowRefusal(w);
  if (wWhy !== null) return fail(wWhy);
  const coins = args.has('--coins') ? args.get('--coins')!.split(',') : [];
  const badKey = coins.find((k) => !KEY_RE.test(k));
  if (badKey !== undefined) return fail(`--coins key ${JSON.stringify(badKey)} is not VENUE|COIN`);
  const out = args.get('--out');

  if (d.query === null) return say(`${TOKEN}=INDETERMINATE — the read failed: no store (DATABASE_URL is not set); nothing written`, 3);
  let rows: Array<Record<string, unknown>>;
  try {
    rows = await d.query(SPREAD_SQL, [w.fromMs, w.toMs]);
  } catch (e) {
    return say(`${TOKEN}=INDETERMINATE — the read failed: ${e instanceof Error ? e.message : String(e)}; nothing written`, 3);
  }
  if (!Array.isArray(rows)) return say(`${TOKEN}=INDETERMINATE — the read failed: the store returned no row list; nothing written`, 3);
  const samples: SpreadSample[] = rows.map((r) => ({ venue: r.venue, symbol: r.symbol, ts: r.ts, spreadBps: r.spread_bps }));
  const b = spreadTableOf(samples, w);
  const c = b.counts;
  d.log(`[spread-table] window [${iso(w.fromMs)}, ${iso(w.toMs)}) · floor ${b.floor} · read ${c.read} · samples ${c.samples} · NULL ${c.nulls} · outside ${c.outside} · bad ${Object.entries(c.bad).map(([k, n]) => `${k} ${n}`).join(', ')}`);
  const venues = [...new Set([...b.table.rows, ...b.belowFloor, ...b.refused].map((r) => r.venue))].sort();
  for (const v of venues) {
    d.log(`[spread-table] ${v}: rows ${b.table.rows.filter((r) => r.venue === v).length} · belowFloor ${b.belowFloor.filter((r) => r.venue === v).length} · refused ${b.refused.filter((r) => r.venue === v).length}`);
  }
  const t = spreadVerdictOf(b, coins);
  if (t.verdict === 'OK' && out !== undefined) {
    d.writeFile(out, `${JSON.stringify({ spreads: b.table, floor: b.floor, belowFloor: b.belowFloor, refused: b.refused, counts: b.counts, registered: R }, null, 1)}\n`);
    d.log(`[spread-table] wrote ${out}`);
  }
  return say(t.line, t.code);
}

async function main(): Promise<number> {
  try {
    return await spreadRun(process.argv.slice(2), {
      nowMs: Date.now(),
      query: isPgBackend() ? (sql, params) => dbQuery<Record<string, unknown>>(sql, [...params]) : null,
      log: (l) => console.log(l),
      writeFile: (p, text) => fs.writeFileSync(p, text),
    });
  } catch (e) {
    console.error(e instanceof Error ? e.stack : String(e));
    console.log(`${TOKEN}=INDETERMINATE — a thrown error: ${e instanceof Error ? e.message : String(e)}; nothing written`);
    return 3;
  }
}

if (require.main === module) void runScript('spread-table', main);
