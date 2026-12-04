/**
 * AOE-RAW-INPUT-CAPTURE-W1 CH2 — the raw-input capture canary
 * (`ops/monitoring/raw-input-capture-canary.py`).
 *
 * What is pinned here, and why each piece is needed:
 *
 *  1. `--self-test` passes, and it is PROVEN ABLE TO FAIL: copies of the shipped file with the
 *     judging predicate broken (two different ways) must come back `SELF-TEST: FAIL` with the
 *     INDETERMINATE token and exit 3. An unmodified copy run from the same place must pass, so the
 *     break is the only thing that changed. Each mutation asserts that its target line exists, so
 *     a renamed predicate can't make the check vacuous.
 *  2. DRIFT: the Python nullable tuple equals `RAW_NULLABLE_COLUMNS` in
 *     `src/lib/scorer-input-codes.ts` (the writer's set: `raw_missing` is built from it), and the
 *     judged tuple equals that plus the four never-NULL columns, which are the canary's own policy
 *     and are pinned here as a literal. The canary can't import TypeScript, so this test is the
 *     only thing tying a field added to the capture to the canary that judges it. The writer's own
 *     `raw_missing` string (from `deriveRawDecisionInputs`) must also parse and judge as fully
 *     coded on the Python side.
 *  3. The SHIPPED `main()` is driven with its effects stubbed (psql, Telegram fire/clear) for every
 *     verdict path. Each path must print exactly one token line, use the right exit code and write
 *     one result-log record. Only FAIL fires, only PASS clears, and INDETERMINATE does neither.
 *
 * SPAWN BUDGET DECLARED in every block's OPTIONS argument (`scripts/check-test-budget.mjs`).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  RAW_MISSING,
  RAW_NULLABLE_COLUMNS,
  deriveRawDecisionInputs,
} from '../../src/lib/scorer-input-codes.js';

/** Never NULL on a captured row, so no code is admissible: the canary's policy, not the writer's. */
const RAW_NEVER_NULL_COLUMNS = ['squeeze_flag', 'candle_basis', 'regime', 'rule_config_id'] as const;
const RAW_JUDGED_COLUMNS = [...RAW_NULLABLE_COLUMNS, ...RAW_NEVER_NULL_COLUMNS] as const;

const REPO = path.resolve(__dirname, '../..');
const CANARY = path.join(REPO, 'ops/monitoring/raw-input-capture-canary.py');
const TOKEN = 'RAW_INPUT_CAPTURE_VERDICT';
const PREDICATE = 'if col in _NULLABLE_SET and col in codes:  # THE PREDICATE: a NULL is coded only here';

const tmpDirs: string[] = [];
function tmp(prefix: string): string {
  const d = mkdtempSync(path.join(tmpdir(), prefix));
  tmpDirs.push(d);
  return d;
}
afterAll(() => {
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true });
});

function tokenLines(stdout: string): string[] {
  return stdout.split('\n').filter((l) => l.startsWith(`${TOKEN}=`));
}

function py(code: string, env: Record<string, string> = {}) {
  return spawnSync('python3', ['-c', code], {
    encoding: 'utf8',
    env: { ...process.env, ALGOVAULT_TG_TEST_INERT: '1', ...env },
  });
}

const LOAD = (file: string) => [
  'import importlib.util, json, sys',
  `spec = importlib.util.spec_from_file_location("c", ${JSON.stringify(file)})`,
  'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
];

/** A copy of the shipped canary with `from` replaced by `to`; refuses a mutation that misses. */
function mutant(from: string, to: string): string {
  const src = readFileSync(CANARY, 'utf8');
  expect(src.split(from).length - 1, `mutation target must occur exactly once: ${from}`).toBe(1);
  const file = path.join(tmp('ric-mut-'), 'raw-input-capture-canary.py');
  writeFileSync(file, src.replace(from, to));
  return file;
}

function selfTest(file: string) {
  const r = spawnSync('python3', [file, '--self-test'], {
    encoding: 'utf8',
    env: { ...process.env, ALGOVAULT_TG_TEST_INERT: '1' },
  });
  return { stdout: r.stdout, stderr: r.stderr, status: r.status };
}

// ── 1. the self-test, both ways ────────────────────────────────────────────────────────────────

describe('--self-test: passes, and is proven able to fail', () => {
  it('the shipped canary self-tests PASS with one token and exit 0', { timeout: 30_000 }, () => {
    const r = selfTest(CANARY);
    expect(r.stdout).toMatch(/^SELF-TEST: PASS \(\d+ assertions\)$/m);
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=PASS`]);
    expect(r.status).toBe(0);
  });

  it('an UNMODIFIED copy run from a temp dir still passes (the control for the mutants)', { timeout: 30_000 }, () => {
    const r = selfTest(mutant(PREDICATE, PREDICATE));
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=PASS`]);
    expect(r.status).toBe(0);
  });

  it('break the predicate so every NULL counts as coded → SELF-TEST: FAIL, INDETERMINATE, exit 3', { timeout: 30_000 }, () => {
    const r = selfTest(mutant(PREDICATE, 'if True:  # BROKEN'));
    expect(r.stdout).toMatch(/^SELF-TEST: FAIL \(\d+\)$/m);
    expect(r.stdout).toContain('an UNCODED NULL is counted');
    // a REPORTED failure, never a traceback at a FAIL-looking exit code
    expect(r.stderr).not.toContain('Traceback');
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=INDETERMINATE`]);
    expect(r.status).toBe(3);
  });

  it('let a never-null column be "coded" by raw_missing → the self-test catches it', { timeout: 30_000 }, () => {
    const r = selfTest(mutant(PREDICATE, 'if col in codes:  # BROKEN'));
    expect(r.stdout).toMatch(/^SELF-TEST: FAIL \(\d+\)$/m);
    expect(r.stdout).toContain('a NULL in a never-null column is a defect whatever raw_missing says');
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=INDETERMINATE`]);
    expect(r.status).toBe(3);
  });
});

// ── 2. drift: the canary judges exactly the columns the writer captures ───────────────────────

describe('drift guard — Python canary ↔ TypeScript capture', () => {
  it('the nullable tuple equals RAW_NULLABLE_COLUMNS; judged = nullable + the four never-NULL', { timeout: 30_000 }, () => {
    const r = py([...LOAD(CANARY),
      'print(json.dumps({"nullable": list(m.RAW_NULLABLE_COLUMNS), "judged": list(m.JUDGED_COLUMNS)}))',
    ].join('\n'));
    expect(r.status, r.stderr).toBe(0);
    const got = JSON.parse(r.stdout.trim().split('\n').pop()!);
    expect(got.nullable).toEqual([...RAW_NULLABLE_COLUMNS]);
    expect(got.judged).toEqual([...RAW_JUDGED_COLUMNS]);
  });

  it("the writer's own raw_missing parses and judges as fully CODED", { timeout: 30_000 }, () => {
    // A short-history, no-OI, no-prev-day call: most fields NULL, every one coded by the writer.
    const raw = deriveRawDecisionInputs({
      scores: {
        rsiVal: null, ema9Last: null, ema21Last: null, volumeRatio: null, hurstVal: null,
        squeezeActive: false, atrp: null, lastClose: 100, barCount: 10,
      },
      candleBasis: 'live',
      fundingRateAnnualized: 0.1,
      fundingZ: null,
      fundingZLookupFailed: false,
      openInterest: 0,
      oiChangePctContracts: null,
      oiLookupFailed: false,
      prevDayPx: 0,
      priceChange: 0,
      ruleConfigId: 'cfg',
    });
    const nulls = RAW_NULLABLE_COLUMNS.filter((c) => raw.rawMissing.includes(`${c}=`));
    expect(nulls.length).toBeGreaterThanOrEqual(7);
    const mask = RAW_JUDGED_COLUMNS.map((c) => (nulls.includes(c as (typeof nulls)[number]) ? '1' : '0')).join('');
    const r = py([...LOAD(CANARY),
      `g = m.parse_groups(${JSON.stringify(`${mask}|S|${raw.rawMissing}|4\n`)})`,
      'rows, unc, cod = m.judge(g)',
      'print(json.dumps({"rows": rows, "uncoded": sum(unc.values()), "coded": cod, "v": m.arm_verdict(rows, unc)}))',
    ].join('\n'));
    expect(r.status, r.stderr).toBe(0);
    const got = JSON.parse(r.stdout.trim().split('\n').pop()!);
    expect(got).toMatchObject({ rows: 4, uncoded: 0, v: 'PASS' });
    for (const c of nulls) expect(got.coded[c]).toBe(4);
  });

  it('every reason code the writer can emit is accepted by the canary parser', { timeout: 30_000 }, () => {
    const pairs = Object.values(RAW_MISSING).map((code) => `hurst_value=${code}`);
    const r = py([...LOAD(CANARY),
      `codes = ${JSON.stringify(pairs)}`,
      'print(json.dumps([bool(m._RAW_MISSING_RE.match(p)) for p in codes]))',
    ].join('\n'));
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout.trim().split('\n').pop()!)).toEqual(pairs.map(() => true));
  });
});

// ── 3. the shipped main(), every verdict path, effects stubbed ───────────────────────────────

const CLEAN = '0'.repeat(13);
const HURST_NULL = '0000000100000';
const ALL_NULLABLE_NULL = '1111111110000';

type ArmStub = string | 'RAISE';
interface Stub {
  emitted?: ArmStub;
  hold?: ArmStub;
  band?: ArmStub;
}
const ARM_TABLE = { emitted: 'signal_scorer_inputs', hold: 'hold_decisions', band: 'band_signals' } as const;
const GOOD: Required<Stub> = {
  emitted: `${CLEAN}|S||40\n`,
  hold: `${CLEAN}|S||900\n${HURST_NULL}|S|hurst_value=insufficient_bars|12\n`,
  band: `${CLEAN}|S||30\n`,
};

function runMain(stub: Stub, argv: string[]) {
  const resultLog = path.join(tmp('ric-res-'), 'canary-results.jsonl');
  const arms = { ...GOOD, ...stub };
  const route = (Object.keys(ARM_TABLE) as Array<keyof typeof ARM_TABLE>).flatMap((arm) => [
    `    if "FROM ${ARM_TABLE[arm]} " in sql:`,
    arms[arm] === 'RAISE'
      ? '        raise RuntimeError("psql rc=2: could not connect")'
      : `        return ${JSON.stringify(arms[arm])}`,
  ]);
  const code = [...LOAD(CANARY),
    'fired, cleared, sqls = [], [], []',
    'def _q(sql):',
    '    sqls.append(sql)',
    ...route,
    '    raise RuntimeError("unrouted SQL: " + sql[:120])',
    'm.run_sql = _q',
    'm.fire = lambda body, keys: fired.append({"body": body, "keys": keys})',
    'm.clear = lambda: cleared.append(1)',
    `rc = m.main(${JSON.stringify(argv)})`,
    'print("__RESULT__" + json.dumps({"rc": rc, "fired": fired, "cleared": len(cleared), "sqls": sqls}))',
  ].join('\n');
  const r = py(code, { CANARY_RESULT_LOG_PATH: resultLog });
  const line = r.stdout.split('\n').find((l) => l.startsWith('__RESULT__'));
  const res = line ? JSON.parse(line.slice('__RESULT__'.length)) : null;
  const records = existsSync(resultLog)
    ? readFileSync(resultLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : [];
  return { stdout: r.stdout, stderr: r.stderr, res, records };
}

// One hour ago: inside the 2-day rolling bound, so the window starts exactly at --since.
const SINCE = Math.floor(Date.now() / 1000) - 3600;
const ARGV = ['--since', String(SINCE)];

describe('main() — every verdict path through the shipped code', () => {
  it('PASS: every NULL coded on every arm → clear, no page, exit 0', { timeout: 30_000 }, () => {
    const r = runMain({}, ARGV);
    expect(r.res, r.stderr).not.toBeNull();
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=PASS`]);
    expect(r.res).toMatchObject({ rc: 0, fired: [], cleared: 1 });
    // positive per-check output for every arm, whatever the verdict
    for (const arm of ['emitted', 'hold', 'band']) expect(r.stdout).toMatch(new RegExp(`^  ${arm}\\s+⇒ PASS$`, 'm'));
    expect(r.stdout).toMatch(/hold\s+coded {3}.*hurst_value=12/);
    // each arm is read once, on its own decision-time column, bounded below by --since
    expect(r.res.sqls).toHaveLength(3);
    expect(r.res.sqls[0]).toContain(`FROM signal_scorer_inputs WHERE decided_at >= ${SINCE} AND raw_final IS NOT NULL`);
    expect(r.res.sqls[1]).toContain(`FROM hold_decisions WHERE decided_at >= ${SINCE} AND raw_final IS NOT NULL`);
    expect(r.res.sqls[2]).toContain(`FROM band_signals WHERE created_at >= ${SINCE} AND raw_final IS NOT NULL`);
    expect(r.records).toHaveLength(1);
    expect(r.records[0]).toMatchObject({
      canary: 'raw_input_capture', verdict: 'PASS', exit_code: 0,
      metrics: { since: SINCE, window_lo: SINCE, arms: { hold: { verdict: 'PASS', rows: 912, coded: { hurst_value: 12 } } } },
    });
  });

  it('FAIL: one uncoded NULL on one arm → page naming arm, field and follow-up; exit 1', { timeout: 30_000 }, () => {
    const r = runMain({ hold: `${CLEAN}|S||900\n${HURST_NULL}|S||2\n` }, ARGV);
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=FAIL`]);
    expect(r.res.rc).toBe(1);
    expect(r.res.cleared).toBe(0);
    expect(r.res.fired).toHaveLength(1);
    expect(r.res.fired[0].keys).toEqual(['hold:hurst_value']);
    const body: string = r.res.fired[0].body;
    expect(body).toContain('arm=hold field=hurst_value: 2 of 902');
    expect(body).toContain('Follow-up: AOE-RAW-INPUT-CAPTURE-W{NEXT}');
    expect(body).toContain('SCORER_INPUT_CAPTURE_ENABLED=0');
    expect(body).not.toContain('arm=emitted');
    expect(r.records[0]).toMatchObject({ verdict: 'FAIL', exit_code: 1, metrics: { arms: { hold: { uncoded: { hurst_value: 2 } } } } });
  });

  it('FAIL: a captured row whose raw_missing is NULL is uncoded on every NULL field', { timeout: 30_000 }, () => {
    const r = runMain({ band: `${CLEAN}|S||30\n${ALL_NULLABLE_NULL}|N||3\n` }, ARGV);
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=FAIL`]);
    expect(r.res.fired[0].keys).toEqual(RAW_NULLABLE_COLUMNS.map((c) => `band:${c}`).sort());
  });

  it('FAIL: a NULL in a never-null column pages even when raw_missing names it', { timeout: 30_000 }, () => {
    const r = runMain({ emitted: `0000000000010|S|regime=insufficient_bars|1\n` }, ARGV);
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=FAIL`]);
    expect(r.res.fired[0].keys).toEqual(['emitted:regime']);
  });

  it('INDETERMINATE: DB unreachable on one arm → no page, no clear, exit 3', { timeout: 30_000 }, () => {
    const r = runMain({ band: 'RAISE' }, ARGV);
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=INDETERMINATE`]);
    expect(r.res).toMatchObject({ rc: 3, fired: [], cleared: 0 });
    expect(r.records[0]).toMatchObject({ verdict: 'INDETERMINATE', exit_code: 3, metrics: { arms: { band: { read_ok: false } } } });
  });

  it('INDETERMINATE: zero captured rows on an arm is never PASS', { timeout: 30_000 }, () => {
    const r = runMain({ emitted: '' }, ARGV);
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=INDETERMINATE`]);
    expect(r.res).toMatchObject({ rc: 3, fired: [], cleared: 0 });
    expect(r.stdout).toMatch(/emitted\s+⇒ INDETERMINATE \(zero captured rows/);
  });

  it('INDETERMINATE: an unparsable row is an instrument fault, not a count', { timeout: 30_000 }, () => {
    const r = runMain({ hold: `${CLEAN}|S|12\n` }, ARGV);
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=INDETERMINATE`]);
    expect(r.res).toMatchObject({ rc: 3, fired: [], cleared: 0 });
  });

  it('FAIL outranks INDETERMINATE: a proven defect on one arm pages even if another is unreadable', { timeout: 30_000 }, () => {
    const r = runMain({ emitted: 'RAISE', hold: `${HURST_NULL}|S||5\n` }, ARGV);
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=FAIL`]);
    expect(r.res.rc).toBe(1);
    expect(r.res.fired.map((f: { keys: string[] }) => f.keys)).toEqual([['hold:hurst_value']]);
  });

  it('INDETERMINATE without --since: nothing is read, nothing paged', { timeout: 30_000 }, () => {
    for (const argv of [[], ['--since', 'soon'], ['--since', '12345']]) {
      const r = runMain({}, argv);
      expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=INDETERMINATE`]);
      expect(r.res).toMatchObject({ rc: 3, fired: [], cleared: 0, sqls: [] });
      expect(r.records[0]).toMatchObject({ verdict: 'INDETERMINATE', exit_code: 3 });
    }
  });

  it('--show-sql judges nothing, so it says INDETERMINATE and exits 3', { timeout: 30_000 }, () => {
    const r = runMain({}, [...ARGV, '--show-sql']);
    expect(tokenLines(r.stdout)).toEqual([`${TOKEN}=INDETERMINATE`]);
    expect(r.res).toMatchObject({ rc: 3, fired: [], cleared: 0, sqls: [] });
  });

  it('the rolling bound: an old --since is clamped to the last 2 days', { timeout: 30_000 }, () => {
    const old = SINCE - 30 * 86400;
    const r = runMain({}, ['--since', String(old)]);
    const lo = r.records[0].metrics.window_lo as number;
    expect(lo).toBeGreaterThan(old);
    expect(Math.abs(lo - (Math.floor(Date.now() / 1000) - 2 * 86400))).toBeLessThan(120);
    expect(r.res.sqls[1]).toContain(`decided_at >= ${lo} `);
  });

  it('never reads a value, a counterfactual column, or a wildcard row', { timeout: 30_000 }, () => {
    const r = runMain({}, ARGV);
    for (const sql of r.res.sqls as string[]) {
      expect(sql).not.toMatch(/would_be_side|suppression_reason|SELECT \*|\.\*|LIMIT/);
      // every judged column appears only inside an IS NULL test
      for (const c of RAW_JUDGED_COLUMNS) {
        const uses = sql.split(c).length - 1;
        expect(uses, c).toBe(sql.split(`WHEN ${c} IS NULL`).length - 1);
      }
    }
  });
});
