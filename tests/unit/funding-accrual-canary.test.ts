/**
 * OPS-BDIR-V3-PANEL-READINESS-W1 CH1 · OPS-FUNDING-ACCRUAL-W1 CH1 — funding-accrual canary, pinned
 * CROSS-LANGUAGE.
 *
 * `ops/monitoring/funding-accrual-freshness.py` runs from cron on signal-1 and nothing in the
 * TypeScript tree can import it, so the honest way to pin its contract is to RUN the shipped
 * `main()` and read what it emits. Its own `--self-test` asserts the predicate and the SQL SHAPE,
 * but a hermetic self-test is blind to exactly what its seam replaces: that `main()` really returns
 * the mapped exit codes, prints exactly one token on every path, and pages or clears each of its
 * two alert ids (STALL `funding_accrual_stale`, SCOPE `funding_accrual_scope_gap`) on its own.
 *
 * It pins the predicate to the WRITER it judges, `src/scripts/backfill-funding-episodes.ts`:
 *   - the declared venue set equals the venues the backfill ACCRUES, each at its interval, and every
 *     `FUNDING_VENUE_META` venue is accrued there or declared arb-only (DECISION-CALL-V1-W1 R7);
 *   - OPS-FUNDING-ACCRUAL-W1: the writer's ADMISSION RULE — the share arm counts only the symbols the
 *     writer owes, so the predicate's projection of that rule (floor, rank cut, liquidity field, which
 *     venues are volume-admitted) is parity-pinned here. On 2026-11-29 the canary's population and the
 *     writer's differed, and the gap paged as a stall; this block makes that drift fail CI instead.
 *
 * SPAWN BUDGET DECLARED in each block's OPTIONS arg (`scripts/check-test-budget.mjs`).
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FUNDING_VENUE_META } from '../../src/lib/funding-venues.js';
import { OI_PROXY_VENUES } from '../../src/lib/exchange-universe.js';

const REPO = path.resolve(__dirname, '../..');
const MON = path.join(REPO, 'ops/monitoring');
const PY = path.join(MON, 'funding-accrual-freshness.py');
const PRED = path.join(MON, 'funding_accrual_predicate.py');
const BACKFILL = path.join(REPO, 'src/scripts/backfill-funding-episodes.ts');
const SAMPLER = path.join(REPO, 'src/scripts/oi-snapshot-sampler.ts');
const OI_SOURCES = path.join(REPO, 'src/lib/oi-sources.ts');
const SRC = readFileSync(PY, 'utf8');
const TOKEN = 'FUNDING_ACCRUAL_VERDICT';
const STALL_ID = 'funding_accrual_stale';
const SCOPE_ID = 'funding_accrual_scope_gap';

const tokenLines = (stdout: string): string[] => stdout.split('\n').filter((l) => l.startsWith(`${TOKEN}=`));
const names = (n: number, prefix: string): string => Array.from({ length: n }, (_, i) => `${prefix}${i}`).join(',');

// venue|interval_h|age_h|oi_top|due|stale_due|scope_gap  (RESULT_FIELDS order)
const HEALTHY: Record<string, string> = {
  ASTER: `ASTER|8|0.25|60|0||${names(46, 'A')}`, // scope 14/60 would FAIL — exempt by declaration
  BINANCE: 'BINANCE|8|0.10|60|60||',
  BYBIT: 'BYBIT|8|2.10|60|60||',
  GATE: 'GATE|8|1.00|60|60||',
  HL: `HL|1|0.12|60|50||${names(2, 'H')}`,
  KUCOIN: 'KUCOIN|8|2.10|60|50||',
  OKX: 'OKX|8|0.40|60|60||',
};
const rows = (over: Record<string, string> = {}): string => Object.values({ ...HEALTHY, ...over }).join('\n');
// OKX exactly as measured on 2026-09-26 at 10:07Z, before that fix: newest print 98.4h old, every one
// of the 60 OI-top symbols above the $5M floor (70 cleared it), none fresh.
const OKX_STALE = `OKX|8|98.40|60|60|${names(60, 'O')}|`;
// The 2026-11-29 19:49Z page, reconstructed from the venue cut (KuCoin had exactly 50 perps above
// $5M; 51 symbols fresh): every symbol the writer owes printed, and 2 sub-floor symbols printed nothing
// in 14 days. The symbol-level query is owed (vault audits/funding_accrual_stale-2026-11-30.md).
const KUCOIN_1129 = `KUCOIN|8|3.80|60|50||${names(2, 'X')}`;
// a real scope gap: the writer is complete for what it admits, but 15 of the 60 sit outside it
const KUCOIN_SCOPE = `KUCOIN|8|2.10|60|40||${names(15, 'G')}`;

function run(opts: { rows?: string; psqlFails?: boolean; predicate?: string }): { stdout: string; status: number; tg: string; log: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'funding-accrual-'));
  try {
    const rowsFile = path.join(dir, 'rows.txt');
    writeFileSync(rowsFile, opts.rows ?? '');
    const psql = path.join(dir, 'psql-stub.sh');
    writeFileSync(psql, opts.psqlFails
      ? '#!/bin/sh\necho "connection refused" >&2\nexit 2\n'
      : `#!/bin/sh\ncat ${JSON.stringify(rowsFile)}\n`, { mode: 0o755 });
    const tgLog = path.join(dir, 'tg.log');
    const tg = path.join(dir, 'tg-stub.sh');
    writeFileSync(tg, `#!/bin/sh\n{ echo "ARGV: $*"; if [ "$3" = "-" ]; then cat; fi; } >> ${JSON.stringify(tgLog)}\n`, { mode: 0o755 });
    const results = path.join(dir, 'canary-results.jsonl');
    let script = PY;
    if (opts.predicate !== undefined) {
      // a host where the two rows were installed out of order: this canary beside another predicate
      script = path.join(dir, 'funding-accrual-freshness.py');
      copyFileSync(PY, script);
      writeFileSync(path.join(dir, 'funding_accrual_predicate.py'), opts.predicate);
    }
    const r = spawnSync('python3', [script], {
      encoding: 'utf8',
      env: { ...process.env, FA_PSQL_CMD: psql, FA_TG_WRAPPER: tg, CANARY_RESULT_LOG_PATH: results },
    });
    return {
      stdout: r.stdout ?? '',
      status: r.status ?? -1,
      tg: existsSync(tgLog) ? readFileSync(tgLog, 'utf8') : '',
      log: existsSync(results) ? readFileSync(results, 'utf8') : '',
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const paged = (tg: string, id: string): boolean => tg.includes(`ARGV: ${id} CRITICAL_PERSISTENT -`);
const cleared = (tg: string, id: string): boolean => tg.includes(`ARGV: --clear ${id} `);

describe('funding-accrual canary — the shipped main()', () => {
  it('its own --self-test passes and prints exactly one token', { timeout: 30_000 }, () => {
    const r = spawnSync('python3', [PY, '--self-test'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=PASS`]);
    expect(r.stdout).toMatch(/SELF-TEST: PASS \(\d+ assertions, non-vacuous\)/);
  });

  it('healthy venues ⇒ PASS, exit 0, BOTH alerts cleared, nothing paged, the run recorded', { timeout: 30_000 }, () => {
    const r = run({ rows: rows() });
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=PASS`]);
    expect(r.status).toBe(0);
    expect(cleared(r.tg, STALL_ID) && cleared(r.tg, SCOPE_ID)).toBe(true);
    expect(r.tg).not.toContain('CRITICAL_PERSISTENT');
    for (const v of Object.keys(HEALTHY)) expect(r.stdout).toMatch(new RegExp(`^  ${v}\\s+PASS`, 'm'));
    expect(r.stdout).toContain('families: stall=PASS scope=PASS');
    expect(JSON.parse(r.log.trim().split('\n').pop()!)).toMatchObject({ canary: 'funding-accrual-freshness', verdict: 'PASS', exit_code: 0 });
  });

  it('THE 2026-11-29 PAGE, reconstructed (KUCOIN 51/58 under the old rule) ⇒ PASS, no page', { timeout: 30_000 }, () => {
    const r = run({ rows: rows({ KUCOIN: KUCOIN_1129 }) });
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=PASS`]);
    expect(r.status).toBe(0);
    expect(r.tg).not.toContain('CRITICAL_PERSISTENT');
    expect(r.stdout).toMatch(/^ {2}KUCOIN\s+PASS .*share=due 50\/50=100\.0%\[PASS\].*scope=58\/60=96\.7%\[PASS\] gap=2/m);
  });

  it('OKX as measured on 2026-09-26 ⇒ FAIL, exit 1, a STALL page naming the venue; the scope id still clears', { timeout: 30_000 }, () => {
    const r = run({ rows: rows({ OKX: OKX_STALE }) });
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=FAIL`]);
    expect(r.status).toBe(1);
    expect(paged(r.tg, STALL_ID)).toBe(true);
    expect(paged(r.tg, SCOPE_ID)).toBe(false);
    expect(r.tg).toContain('venue OKX: newest print 98.4h old (limit 16h); only 0 of the 60 symbols');
    expect(r.tg).toContain('+48 more'); // 60 stale names, 12 shown
    expect(r.tg).not.toContain('venue BINANCE:');
    expect(r.tg).toContain('Action: dispatch OPS-FUNDING-ACCRUAL-W{NEXT}');
    expect(cleared(r.tg, STALL_ID)).toBe(false);
    expect(cleared(r.tg, SCOPE_ID)).toBe(true);
  });

  it('a scope gap with a healthy writer ⇒ FAIL, exit 1, a SCOPE page only; the stall id clears', { timeout: 30_000 }, () => {
    const r = run({ rows: rows({ KUCOIN: KUCOIN_SCOPE }) });
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=FAIL`]);
    expect(r.status).toBe(1);
    expect(paged(r.tg, SCOPE_ID)).toBe(true);
    expect(paged(r.tg, STALL_ID)).toBe(false);
    expect(r.tg).toContain('venue KUCOIN: only 45 of its 60 live OI-top symbols are in the writer\'s scope');
    expect(r.tg).toContain('this is a scope gap, not a stall');
    expect(r.tg).not.toContain('has stalled');
    expect(r.tg).toContain('Action: dispatch OPS-FUNDING-ACCRUAL-SCOPE-W{NEXT}');
    expect(cleared(r.tg, STALL_ID)).toBe(true);
    expect(cleared(r.tg, SCOPE_ID)).toBe(false);
  });

  it('a stall and a scope gap at once ⇒ two pages, one per id, and no clear', { timeout: 30_000 }, () => {
    const r = run({ rows: rows({ OKX: OKX_STALE, KUCOIN: KUCOIN_SCOPE }) });
    expect(r.status).toBe(1);
    expect(paged(r.tg, STALL_ID) && paged(r.tg, SCOPE_ID)).toBe(true);
    expect(r.tg).not.toContain('--clear');
  });

  it('an unreadable database ⇒ INDETERMINATE, exit 3, and NO page and NO clear', { timeout: 30_000 }, () => {
    const r = run({ psqlFails: true });
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=INDETERMINATE`]);
    expect(r.status).toBe(3);
    expect(r.tg).toBe('');
  });

  it('a row in the pre-W1 6-field shape ⇒ INDETERMINATE, exit 3 (handed input we could not parse is never a pass)', { timeout: 30_000 }, () => {
    const r = run({ rows: 'OKX|8|0.40|60|60|60' });
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=INDETERMINATE`]);
    expect(r.status).toBe(3);
    expect(r.tg).toBe('');
  });

  it('a declared venue missing from the result ⇒ INDETERMINATE, and neither id pages or clears', { timeout: 30_000 }, () => {
    const { OKX: _omit, ...rest } = HEALTHY;
    const r = run({ rows: Object.values(rest).join('\n') });
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=INDETERMINATE`]);
    expect(r.status).toBe(3);
    expect(r.tg).toBe('');
  });

  it('beside a predicate OLDER than itself ⇒ INDETERMINATE that names the gap, never a crash with no token', { timeout: 30_000 }, () => {
    const r = run({ rows: rows(), predicate: 'FUNDING_VENUES = {"OKX": 8}\ndef build_sql():\n    return ""\n' });
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=INDETERMINATE`]);
    expect(r.status).toBe(3);
    expect(r.stdout).toContain('lacks FAMILY_ARMS');
    expect(r.tg).toBe('');
  });

  it('every id the canary can page is declared on its inventory row and registered to it — no more, no fewer', { timeout: 30_000 }, () => {
    // ENUMERATED, not detected: the registry gate's source scan reads `ALERT_ID = "…"`, and the
    // scope id is held in SCOPE_ALERT_ID, which that shape cannot see. So the canary's own map is
    // read by importing it, and compared with both declarations.
    const r = spawnSync('python3', ['-c', [
      'import json, importlib.util as u',
      's = u.spec_from_file_location("canary", "funding-accrual-freshness.py"); m = u.module_from_spec(s); s.loader.exec_module(m)',
      'print(json.dumps(sorted(m.FAMILY_ALERT.values())))',
    ].join('\n')], { cwd: MON, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
    const ids: string[] = JSON.parse(r.stdout);
    expect(ids).toEqual([SCOPE_ID, STALL_ID].sort());
    const inv = JSON.parse(readFileSync(path.join(MON, 'monitoring-inventory.json'), 'utf8')) as { artifacts: { id: string; alert_ids?: string[] }[] };
    expect([...(inv.artifacts.find((a) => a.id === 'funding-accrual-freshness')?.alert_ids ?? [])].sort()).toEqual(ids);
    const reg = JSON.parse(readFileSync(path.join(MON, 'alert-registry.json'), 'utf8')) as { alerts: { alert_id: string; owner: string }[] };
    expect(reg.alerts.filter((a) => a.owner === 'ops/monitoring/funding-accrual-freshness.py').map((a) => a.alert_id).sort()).toEqual(ids);
  });

  it('the token vocabulary is exactly PASS | FAIL | INDETERMINATE', () => {
    const declared = new Set([...SRC.matchAll(/FUNDING_ACCRUAL_VERDICT=\{?(\w+)/g)].map((m) => m[1]).filter((w) => w !== 'verdict'));
    expect([...declared].sort()).toEqual(['FAIL', 'INDETERMINATE', 'PASS']);
  });
});

/** Arb venues the research backfill deliberately does not accrue — each with its reason. */
const ARB_ONLY: Record<string, string> = {
  // DECISION-CALL-V1-W1 R3: Bitget joined scan_funding_arb from its own current-fund-rate feed; the
  // research funding-episode backfill (and so this predicate's table) does not collect it.
  BITGET: 'arb-only since DECISION-CALL-V1-W1 R3 — not a research-accrual venue',
};

const metaBlock = (): string => /const META: Record<string, VenueMeta> = \{([\s\S]*?)\n\};/.exec(readFileSync(BACKFILL, 'utf8'))?.[1] ?? '';

describe('funding-accrual predicate — venue set parity with the research backfill', () => {
  it('declares exactly the backfill\'s venues, each at its funding interval', () => {
    const body = /FUNDING_VENUES: dict\[str, int\] = \{([\s\S]*?)\n\}/.exec(readFileSync(PRED, 'utf8'))?.[1] ?? '';
    const py = Object.fromEntries([...body.matchAll(/"(\w+)":\s*(\d+)/g)].map((m) => [m[1], Number(m[2])]));
    const backfill = Object.fromEntries([...metaBlock().matchAll(/^\s*(\w+): \{ intervalHours: (\d+)/gm)].map((m) => [m[1], Number(m[2])]));
    expect(Object.keys(py).length).toBeGreaterThan(0);       // each regex must have matched something
    expect(Object.keys(backfill).length).toBeGreaterThan(0);
    expect(py).toEqual(backfill);
  });

  it('every FUNDING_VENUE_META venue is accrued by the backfill or declared arb-only (never both)', () => {
    const meta = metaBlock();
    const accrued = new Set([...meta.matchAll(/^\s*(\w+): \{ intervalHours:/gm)].map((m) => m[1]));
    const arb = new Set(Object.values(FUNDING_VENUE_META).map((m) => m.exchangeId));
    expect([...arb].filter((v) => !accrued.has(v) && !(v in ARB_ONLY))).toEqual([]);
    expect(Object.keys(ARB_ONLY).filter((v) => accrued.has(v) || !arb.has(v))).toEqual([]);
    for (const [v, m] of Object.values(FUNDING_VENUE_META).map((x) => [x.exchangeId, x] as const)) {
      if (accrued.has(v)) expect(m.intervalHours, v).toBe(Number(/intervalHours: (\d+)/.exec(meta.split(`${v}: {`)[1])![1]));
    }
  });
});

/** The predicate's own constants, read by RUNNING it — a regex over a Python dict is a second parser. */
function predicateFacts(): { venues: Record<string, number>; rankOnly: string[]; exempt: string[]; minLiq: number; limit: number } {
  const r = spawnSync('python3', ['-c', [
    'import json, funding_accrual_predicate as f',
    'print(json.dumps({"venues": f.FUNDING_VENUES, "rankOnly": sorted(f.DUE_BY_RANK_ONLY), '
      + '"exempt": sorted(f.SHARE_ARM_EXEMPT), "minLiq": f.WRITER_MIN_LIQ_USD, "limit": f.WRITER_SYMBOL_LIMIT}))',
  ].join('\n')], { cwd: MON, encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout);
}

/** `const NAME = 5_000_000;` → 5000000, from a TS source; NaN when absent, so a rename fails loudly. */
const tsConst = (src: string, name: string): number => Number(new RegExp(`const ${name} = ([\\d_]+);`).exec(src)?.[1]?.replace(/_/g, '') ?? NaN);

describe('funding-accrual predicate — the WRITER\'s admission rule, projected not re-decided (OPS-FUNDING-ACCRUAL-W1)', () => {
  const writer = readFileSync(BACKFILL, 'utf8');

  it('the floor and the rank cut equal the writer\'s own constants', { timeout: 30_000 }, () => {
    const f = predicateFacts();
    expect(f.minLiq).toBe(tsConst(writer, 'MIN_LIQ_USD'));
    expect(f.limit).toBe(tsConst(writer, 'DEFAULT_SYMBOL_LIMIT'));
  });

  it('the writer still admits by the liquidity figure the projection assumes', () => {
    // volume on an OI-proxy venue, notional OI otherwise; then the floor. A new rule must be
    // re-projected into funding_accrual_predicate.py, not discovered by a false page.
    expect(writer).toContain('liq: a.oiIsProxy ? a.volume24h_usd : a.notionalOI_usd');
    expect(writer).toContain('a.liq >= MIN_LIQ_USD');
  });

  it('on a notional-OI venue the sampled oi IS the writer\'s liquidity figure', () => {
    // oi_snapshots.oi for the universe-OI venues is the same fetchVenueUniverse field the writer gates on
    expect(readFileSync(OI_SOURCES, 'utf8')).toContain('oi: a.notionalOI_usd,');
  });

  it('the sampler\'s pool sits inside the writer\'s rank cut, so every snapshot symbol is within it', { timeout: 30_000 }, () => {
    const pool = Number(/const POOL = Number\(process\.env\.RANK_OI_SAMPLE_POOL \?\? (\d+)\)/.exec(readFileSync(SAMPLER, 'utf8'))?.[1] ?? NaN);
    expect(pool).toBeGreaterThan(0);
    expect(pool).toBeLessThanOrEqual(predicateFacts().limit);
  });

  it('every volume-admitted funding venue is declared rank-only or exempt, each exactly once', { timeout: 30_000 }, () => {
    const f = predicateFacts();
    const proxied = Object.keys(f.venues).filter((v) => OI_PROXY_VENUES.has(v as never)).sort();
    expect(proxied.length).toBeGreaterThan(0); // BINANCE + ASTER today; an empty set would make this vacuous
    expect([...f.rankOnly, ...f.exempt].sort()).toEqual(proxied);
  });
});
