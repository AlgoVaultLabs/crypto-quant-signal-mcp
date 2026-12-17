// AOE-LIVE-LOOP-W1 (T10) — the loop's budget harness, on T12's synthetic year (condition-registry/nightly-synth.ts).
// Not a test: the instrument behind AC1.5, run on aoe-1 (never the laptop) with `node --import tsx`. Every figure it
// prints goes to the vault evidence, never the repository. Nothing here is a price or an outcome.
//
// The database is a scratch Postgres that holds nightly-synth.ts's `signals` and `facts` up to the night asked for, under
// migrations 060, 062 and 063 (DATABASE_URL), and its `records` in a plain side table, synth_records. The worst case the
// queue allows: the fades of the three largest BINANCE cells of the frame, every window powered (ρ̂ upper 0), so six
// whole windows are held and three looked at.
// NIGHT is the newest night whose rows were loaded: an older one would meet trades that exit after it, and the gate
// refuses those.
//   prepare NIGHT   what nightly-synth.ts cannot write. Its records are filler of the right size that no window can be
//                   read from: each of the three cells' is stored with the same calls, draws and bytes but fields the
//                   scorer accepts, once for the served side and once, drawn anew, for the fade's. The fades' facts;
//                   every incumbent's registry row; 28 days of hourly spreads for every synthetic coin and the other
//                   venues' to the measured row count SYNTH_SPREAD_ROWS; and the night's score rows (nightlyRun over
//                   the same store, at NIGHT, epoch ms). It only inserts, the spread table aside, which it makes itself
//   run NIGHT       one cycle, `loopRun` as loop-run.ts wires it, 22 h 45 min after NIGHT; prints its lines and
//                   {wall, maxRSS, heap peak} of this process
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { buildPoolConfig } from '../../../src/lib/performance-db.js';
import { registrationShaOf, sha256Hex } from '../../../src/scripts/expectancy/bench/bench-pass.js';
import { DECISION_GRID, REGISTERED, RHO_WINDOW, type Registered } from '../../../src/scripts/expectancy/bench/bench-spec.js';
import { BRACKET_MENU, type Bracket } from '../../../src/scripts/expectancy/brackets.js';
import type { TradeSide } from '../../../src/scripts/expectancy/expectancy.js';
import { ROUND_QUEUES } from '../../../src/scripts/expectancy/evolve/evolve-rounds.js';
import { challengerOf } from '../../../src/scripts/expectancy/gate/gate-self-test.js';
import { GATE_REGISTERED } from '../../../src/scripts/expectancy/gate/gate-spec.js';
import { pgLoopStore } from '../../../src/scripts/expectancy/loop/loop-db.js';
import { loopRun } from '../../../src/scripts/expectancy/loop/loop-run.js';
import { decodeCalls, decodeDraws, decodeIds, overlayStore, pgStore, type Part, type Rec } from '../../../src/scripts/expectancy/registry/nightly-store.js';
import { liveRowPages, writePlan, type Db } from '../../../src/scripts/expectancy/registry/registry-db.js';
import { liveIncumbents, type LiveRow } from '../../../src/scripts/expectancy/registry/registry-live.js';
import { nightlyRun } from '../../../src/scripts/expectancy/registry/registry-nightly.js';
import { LIVE_FROM_MS, incumbentOf, type Condition } from '../../../src/scripts/expectancy/registry/registry-spec.js';
import { rng } from '../expectancy-ceiling/synthetic-coin.js';

const HOUR = 3_600_000, DAY = 24 * HOUR;
/** T12's measured mix: the three largest BINANCE cells by calls, as the frame holds them. */
const CELLS = [['5m', 'long'], ['3m', 'short'], ['15m', 'long']] as const;
const FRAME = ROUND_QUEUES.reduce((a, b) => (b.round > a.round ? b : a));
const incumbents: Condition[] = CELLS.map(([tf, side]) => incumbentOf('BINANCE', tf, side, FRAME.frame.find((f) => f.tf === tf && f.servedSide === side)!.bracket));
const fades = incumbents.map((c) => challengerOf(c, { sideRule: 'fade' }));
const flip = (s: TradeSide): TradeSide => (s === 'long' ? 'short' : 'long');
/** A real nightly reads a table that holds nothing later than its own night; the scratch one does. */
async function* until(pages: AsyncIterable<LiveRow[]>, ms: number): AsyncIterable<LiveRow[]> { for await (const p of pages) yield p.filter((r) => r.createdAt * 1000 <= ms); }
const RHO = JSON.stringify({
  rho: Object.fromEntries(BRACKET_MENU.flatMap((b) => ['long', 'short'].map((s) => [`${s}|${b.id}`, { upper: 0 }]))),
  window: { from: new Date(RHO_WINDOW.fromMs).toISOString(), to: new Date(RHO_WINDOW.endMs).toISOString(), source: 'Binance spot: synthetic, not a read' },
});
const R: Registered = { ...(REGISTERED as Registered), rhoSha256: sha256Hex(RHO) }, G = { ...GATE_REGISTERED, t4RegistrationSha: registrationShaOf(R) };

/** A filler record with fields the scorer accepts: a fixed-% bracket's own stop, a mark on a timeout alone (kinds: target, stop, timeout, both). */
const readable = <T extends Rec>(x: T, br: Bracket, u: () => number): T => {
  const p = u(), kind = p < 0.3 ? 0 : p < 0.75 ? 1 : p < 0.99 ? 2 : 3, stopPct = br.sigma ? x.stopPct : br.stop;
  return { ...x, kind, stopPct, markPct: kind === 2 ? (u() - 0.5) * stopPct : NaN };
};

async function main(argv: string[]): Promise<void> {
  const cmd = argv[0], night = Number(argv[1]), url = process.env.DATABASE_URL as string;
  const pool = new pg.Pool(buildPoolConfig(url)), conn = new pg.Client(buildPoolConfig(url));
  const db: Db = { query: async (s, p) => (await pool.query(s, [...p])).rows as never };
  const rows = (fromS: number) => liveRowPages({ query: async (s, p) => (await conn.query(s, [...p])).rows as never }, fromS);
  await conn.connect();
  try {
    if (cmd === 'prepare') {
      for (const c of incumbents) {
        const { tf, servedSide: side } = c.scope, hold = Math.round(c.bracket.holdH * 60);
        const f = await pool.query(`INSERT INTO aoe_condition_facts SELECT venue, timeframe, $1, hold_min, call_id, run_id, facts FROM aoe_condition_facts WHERE venue = 'BINANCE' AND timeframe = $2 AND traded_side = $3 AND hold_min = $4 ON CONFLICT DO NOTHING`, [flip(side), tf, side, hold]);
        // Part 0 of each side is that side's own cell. The fade's calls go where the nightly would put them: in part 1 of
        // the strata that side already holds, with only the draws part 0 lacks, else in a part 0 of their own.
        const store = pgStore(db), wrote: number[] = [];
        const own = new Map<TradeSide, Part[]>();
        for (const [i, traded] of [side, flip(side)].entries()) {
          const u = rng(101 + i), src = (await pool.query(`SELECT coin, day_ms, run_id, call_ids, calls, draws FROM synth_records WHERE venue = 'BINANCE' AND timeframe = $1 AND traded_side = $2 AND bracket = $3 ORDER BY coin, day_ms`, [tf, traded, c.bracket.id])).rows;
          own.set(traded, src.map((x) => ({
            coin: String(x.coin), dayMs: Number(x.day_ms), part: 0, runId: String(x.run_id), callIds: decodeIds(x.call_ids), drawsFrom: 0,
            calls: decodeCalls(x.calls).map((y) => readable(y, c.bracket, u)), draws: decodeDraws(x.draws).map((y) => readable(y, c.bracket, u)),
          })));
        }
        const key = (x: { coin: string; dayMs: number }): string => `${x.coin}|${x.dayMs}`, u = rng(103);
        const first = new Map(own.get(flip(side))!.map((x) => [key(x), x.draws.length]));
        const faded = own.get(side)!.map((x): Part => {
          const from = first.get(key(x)), draws = x.draws.map((y) => readable(y, c.bracket, u));
          return { ...x, calls: x.calls.map((y) => readable(y, c.bracket, u)), part: from === undefined ? 0 : 1, drawsFrom: from ?? 0, draws: draws.slice(from ?? 0) };
        });
        for (const [traded, parts] of [[side, own.get(side)!], [flip(side), own.get(flip(side))!], [flip(side), faded]] as const) {
          const g = { venue: 'BINANCE', tf, side: traded, bracket: c.bracket.id }, held = new Set((await store.stock(g)).map((x) => `${key(x)}|${x.part}`));
          wrote.push(await store.putParts(g, parts.filter((x) => !held.has(`${key(x)}|${x.part}`))));
        }
        console.log(`PREPARE ${tf}|${side}|${c.bracket.id}: fade facts ${f.rowCount}, records ${wrote.join(' + ')}`);
      }
      const to = night + 23 * HOUR - (night % HOUR), want = Number(process.env.SYNTH_SPREAD_ROWS);
      await pool.query('DROP TABLE IF EXISTS structural_snapshots; CREATE TABLE structural_snapshots (venue TEXT, symbol TEXT, ts BIGINT, spread_bps DOUBLE PRECISION, PRIMARY KEY (venue, symbol, ts))');
      const own = await pool.query(`INSERT INTO structural_snapshots SELECT k.exchange, k.coin, t, 4 + random() FROM (SELECT DISTINCT exchange, coin FROM signals WHERE exchange IN ('BINANCE', 'BYBIT')) k, generate_series($1::bigint, $2::bigint, ${HOUR}) t`, [to - 29 * DAY, to]);
      await pool.query(`INSERT INTO structural_snapshots SELECT 'OTHER' || (n % 13), 'S' || (n / 696 / 13), $1::bigint + (n / 13 % 696) * ${HOUR}::bigint, 5 FROM generate_series(0, $2::bigint) n ON CONFLICT DO NOTHING`, [to - 29 * DAY, Math.max(0, want - (own.rowCount ?? 0))]);
      const plan = { runId: 'synth', conditions: [...liveIncumbents(DECISION_GRID.map((g) => g.tf), BRACKET_MENU.map((b) => b.id)), ...fades], items: [] };
      console.log(`PREPARE registry rows ${(await writePlan(db, plan)).conditions}`);
      const res = await nightlyRun({
        nowMs: night, rows: until(rows(Math.floor(LIVE_FROM_MS / 1000)), night), conditions: [...incumbents, ...fades], io: null, archive: { load: async () => ({ cd: null, availEndMs: -Infinity, why: 'none' }) },
        rho: JSON.parse(RHO).rho, R, trades: 'none', store: overlayStore(pgStore(db)), write: (p) => writePlan(db, p), log: (l) => console.log(l),
      });
      console.log(res.line);
      console.log(`PREPARE spreads ${(await pool.query('SELECT count(*) AS n FROM structural_snapshots')).rows[0].n}`);
      return;
    }
    if (cmd !== 'run') throw new Error('prepare NIGHT | run NIGHT');
    const rhoFile = path.join(fs.mkdtempSync(path.join(tmpdir(), 'loop-budget-')), 'rho.json'), nowMs = night + 22.75 * HOUR, t0 = Date.now();
    fs.writeFileSync(rhoFile, RHO);
    let heapPeak = 0;
    const tick = setInterval(() => { heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed); }, 100), at = (): string => `${((Date.now() - t0) / 1000).toFixed(1)}s rss=${Math.round(process.memoryUsage().rss / 2 ** 20)}MB`;
    const r = await loopRun({
      nowMs, R, G, frame: FRAME, rhoFile, capture: `PASS@${new Date(nowMs - 12 * HOUR).toISOString()}`, log: (l) => console.log(`${at()}  ${l.slice(0, 400)}`),
      open: async () => ({ store: pgLoopStore(db), records: pgStore(db), spreads: async (s, p) => (await pool.query(s, [...p])).rows, rows, close: async () => undefined }),
    });
    clearInterval(tick);
    console.log(`LOOP_BUDGET ${JSON.stringify({ night: new Date(night).toISOString(), code: r.code, wallS: (Date.now() - t0) / 1000, maxRssKb: process.resourceUsage().maxRSS, heapPeakMb: Math.round(heapPeak / 2 ** 20) })}`);
  } finally { await conn.end(); await pool.end(); }
}
if (require.main === module) void main(process.argv.slice(2)).catch((e) => { console.error(e); process.exit(1); });
