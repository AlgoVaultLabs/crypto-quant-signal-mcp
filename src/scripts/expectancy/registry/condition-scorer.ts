// expectancy/registry/condition-scorer.ts — AOE-CONDITION-REGISTRY-W1: the live nightly's entry point (design item 5).
//
// Runs INSIDE the app container (ops/cron/condition-scorer.sh: `docker exec <ctr> node dist/…/condition-scorer.js`):
//   --cache DIR        the container's writable archive cache (required)
//   --rho FILE         T4's registered ρ̂ file (bench-pass.ts `rhoArgRefusal`: its window, source and sha256); needed
//                      only once a condition is unsealed — the run refuses INDETERMINATE without it then
//   --dry-run          nothing is written; the token is never WROTE
//   --calls-file FILE  a JSON array of rows in place of `signals` (the dress rehearsal); only with --dry-run, and
//                      sealed by the rows' own dates rather than the clock. The database is never opened then — not
//                      even for challengers: the first query would run the app's boot DDL (performance-db.ts getBackend)
//   --self-test        the token's and the seal's two-way self-test (CONDITION_SCORER_SELFTEST=PASS|FAIL)
// The conditions: every live incumbent (registry-live.ts `liveIncumbents`) and the challengers in aoe_conditions.
// One CONDITION_SCORER_VERDICT=WROTE|SEALED|INDETERMINATE line; exit 0 only on WROTE (registry-live.ts `liveTokenOf`).
// Anything thrown (a connect error, a stored challenger the registry now refuses, an unparsable file) is INDETERMINATE,
// exit 3 — never a FATAL with no token.
import fs from 'node:fs';
import { dbQuery, isPgBackend } from '../../../lib/performance-db.js';
import { runScript } from '../../../lib/script-lifecycle.js';
import { BRACKET_MENU } from '../brackets.js';
import { rhoArgRefusal } from '../bench/bench-pass.js';
import { DECISION_GRID, REGISTERED } from '../bench/bench-spec.js';
import { argOf } from '../ceiling/ceiling-pass.js';
import { LIVE_FROM_MS } from './registry-spec.js';
import { liveArchiveSource } from './registry-archive.js';
import { readChallengers, readLiveRows, writePlan, type Db } from './registry-db.js';
import { liveIncumbents, liveRun, liveSelfTest, type LiveRow, type Rho } from './registry-live.js';

const TOKEN = 'CONDITION_SCORER_VERDICT';

async function main(): Promise<number> {
  try {
    return await run(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.stack : String(e));
    console.log(`${TOKEN}=INDETERMINATE — a thrown error: ${e instanceof Error ? e.message : String(e)}`);
    return 3;
  }
}

async function run(argv: readonly string[]): Promise<number> {
  const ind = (why: string): number => { console.log(`${TOKEN}=INDETERMINATE — ${why}`); return 3; };
  if (argv.includes('--self-test')) {
    const t = await liveSelfTest();
    for (const l of t.lines) console.log(l);
    console.log(`CONDITION_SCORER_SELFTEST=${t.ok ? 'PASS' : 'FAIL'}`);
    return t.ok ? 0 : 1;
  }
  const known = new Set(['--cache', '--rho', '--calls-file', '--dry-run']);
  for (let i = 0; i < argv.length; i++) {
    if (!known.has(argv[i])) return ind(`unknown argument ${argv[i]} (${[...known].join(' ')})`);
    if (argv[i] !== '--dry-run') i++;
  }
  const R = REGISTERED;
  if (R === null) return ind('no registration (bench-spec.ts REGISTERED is null)');
  const cache = argOf('--cache', argv), rhoFile = argOf('--rho', argv), callsFile = argOf('--calls-file', argv), dryRun = argv.includes('--dry-run');
  if (!cache) return ind('--cache DIR is required (the container\'s writable archive cache)');
  if (callsFile !== undefined && !dryRun) return ind('--calls-file reads only with --dry-run: a rehearsal never writes');
  let rho: Rho | null = null;
  if (rhoFile !== undefined) {
    const why = rhoArgRefusal(rhoFile, R);
    if (why !== null) return ind(why);
    rho = (JSON.parse(fs.readFileSync(rhoFile, 'utf8')) as { rho: Rho }).rho;
  }
  const nowMs = Date.now();
  let rows: LiveRow[];
  // With --calls-file there is no database handle at all (see the header).
  const db: Db | null = callsFile === undefined && isPgBackend() ? { query: (sql, params) => dbQuery(sql, [...params]) } : null;
  if (callsFile !== undefined) rows = JSON.parse(fs.readFileSync(callsFile, 'utf8')) as LiveRow[];
  else if (db === null) return ind('DATABASE_URL is required: the live read takes the emitted arm of signals');
  else rows = await readLiveRows(db, Math.floor(LIVE_FROM_MS / 1000));
  const conditions = [...liveIncumbents(DECISION_GRID.map((g) => g.tf), BRACKET_MENU.map((b) => b.id)), ...(db === null ? [] : await readChallengers(db))];
  const archive = liveArchiveSource(cache, nowMs);
  try {
    const r = await liveRun({
      nowMs, source: callsFile === undefined ? 'db' : 'file', rows, conditions, archive, rho, R,
      write: dryRun || db === null ? null : (p) => writePlan(db, p), log: (l) => console.log(l),
    });
    return r.code;
  } finally {
    await archive.close();
  }
}

if (require.main === module) void runScript('condition-scorer', main);
