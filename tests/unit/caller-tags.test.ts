/**
 * tests/unit/caller-tags.test.ts — OPS-UPSTREAM-ACQUISITION-ACCOUNTING-W1 CH1.
 *
 * One name, one lane, one spender. Pins: the registered builders; K3 (the `backfill` split), K4 (the
 * untagged interactive paths now named), K5 (lane-specific seed tags); the type-level REQUIREMENT of a
 * caller name; the `unattributed:<entrypoint>` default; class preservation against origin/main; and the
 * CALLER_TAG gate passing over the real tree.
 */
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import ts from 'typescript';
import {
  seedCallerTag, seedLane, processScopedTag, x402CallerTag, PID1_ENTRYPOINT, KNOWN_CALLER_LITERALS,
} from '../../src/lib/caller-tags.js';
import { HL_SLOT_RESERVE_DEFAULTS } from '../../src/lib/venue-budget-registry.js';
import { entrypointName, processEntrypoint } from '../../src/lib/runtime.js';
import {
  runAsCaller, runAsBatch, runAsInteractive, currentCaller, currentWeightClass, unattributedCaller,
} from '../../src/lib/upstream-weight-budget.js';
import { parseArgs } from '../../src/scripts/seed-signals.js';
// @ts-expect-error — plain .mjs gate module, no type declarations
import { runCheck } from '../../scripts/check-caller-tags.mjs';

const ROOT = process.cwd();

type Site = { file: string; line: number; helper: string; class: string; kind?: string; names?: string[]; base?: string; eps: string[] };
function realSites(): Site[] {
  const r = runCheck(ROOT);
  expect(r.result, 'the gate produced no analysis over the real tree').toBeTruthy();
  return r.result.sites as Site[];
}

// The 37 seed-signals crontab arg shapes live on signal-1 (measured 2026-09-26, timeframe and --top/--concurrency
// values elided). Their lane must be distinct per (tf, lane) — K5.
const CRONTAB_SHAPES: string[][] = [
  ['--exchange', 'HL'],
  ['--top', '50', '--exchange', 'HL'],
  ['--exchange-list', 'WEEX', '--top', '20'],
  ['--status', 'promoted', '--exclude', 'HL,WEEX', '--concurrency', '1'],
  ['--status', 'promoted', '--exclude', 'HL,WEEX', '--top', '100', '--concurrency', '1'],
  ['--top', '15', '--status', 'promoted', '--exclude', 'HL,WEEX', '--concurrency', '2'],
  ['--top', '100', '--status', 'shadow'],
  ['--exchange-list', 'BINANCE,BYBIT,OKX,BITGET', '--concurrency', '1'],
];

describe('seedCallerTag — seed:<tf>:<lane> (K5)', () => {
  it('maps every crontab shape to its lane, mirroring parseArgs precedence', () => {
    const lane = (a: string[]) => seedLane(parseArgs(['--timeframe', '5m', ...a]));
    expect(lane(CRONTAB_SHAPES[0])).toBe('hl');
    expect(lane(CRONTAB_SHAPES[1])).toBe('hl');
    expect(lane(CRONTAB_SHAPES[2])).toBe('weex');
    expect(lane(CRONTAB_SHAPES[3])).toBe('promoted');
    expect(lane(CRONTAB_SHAPES[4])).toBe('promoted');
    expect(lane(CRONTAB_SHAPES[5])).toBe('promoted');
    expect(lane(CRONTAB_SHAPES[6])).toBe('shadow');
    expect(lane(CRONTAB_SHAPES[7])).toBe('list-binance-bitget-bybit-okx');
    expect(lane([])).toBe('default');
  });

  it('K5 FIXED: at one timeframe the HL, promoted, shadow and WEEX lanes no longer share a tag', () => {
    const tags = new Set([CRONTAB_SHAPES[0], CRONTAB_SHAPES[2], CRONTAB_SHAPES[3], CRONTAB_SHAPES[6]]
      .map((a) => seedCallerTag(parseArgs(['--timeframe', '5m', ...a]))));
    expect(tags).toEqual(new Set(['seed:5m:hl', 'seed:5m:weex', 'seed:5m:promoted', 'seed:5m:shadow']));
  });

  it('an explicit --exchange override wins over --status, exactly as parseArgs resolves the venue set', () => {
    expect(seedLane(parseArgs(['--timeframe', '1h', '--exchange', 'HL', '--status', 'promoted']))).toBe('hl');
  });

  it('the runtime seam tags the whole seed run seed:<tf>:<lane> in the BATCH class', async () => {
    const seen = await runAsBatch(async () => ({ caller: currentCaller(), cls: currentWeightClass() }),
      seedCallerTag(parseArgs(['--timeframe', '30m', '--exchange', 'HL'])));
    expect(seen).toEqual({ caller: 'seed:30m:hl', cls: 'batch' });
  });
});

describe('processScopedTag / x402CallerTag — unique per entrypoint by construction', () => {
  it('is bare in PID 1 (every existing PID-1 tag keeps its value) and @<entrypoint> elsewhere', () => {
    expect(PID1_ENTRYPOINT).toBe('index');
    expect(processScopedTag('signal_perf_backfill', 'index')).toBe('signal_perf_backfill');
    expect(processScopedTag('signal_perf_backfill', 'seed-signals')).toBe('signal_perf_backfill@seed-signals');
    expect(processScopedTag('grid_warmer', 'index')).toBe('grid_warmer');
    expect(x402CallerTag('get_trade_signal', 'index')).toBe('x402:get_trade_signal');
    expect(x402CallerTag('get_trade_signal', 'seller-worker')).toBe('x402:get_trade_signal@seller-worker');
  });
});

describe('entrypoint name + the unattributed:<entrypoint> default (item 5)', () => {
  it('derives the basename with the extension stripped, and never throws', () => {
    expect(entrypointName('/app/dist/index.js')).toBe('index');
    expect(entrypointName('/app/dist/scripts/seed-signals.js')).toBe('seed-signals');
    expect(entrypointName('C:\\app\\dist\\scripts\\monitor.js')).toBe('monitor');
    expect(entrypointName('src/scripts/backfill-outcomes.ts')).toBe('backfill-outcomes');
    expect(entrypointName(undefined)).toBe('unknown-entrypoint');
    expect(entrypointName('')).toBe('unknown-entrypoint');
  });

  it('a no-context acquisition is attributed to unattributed:<this process>, never to a shared "unknown"', () => {
    expect(unattributedCaller('oi-snapshot-sampler')).toBe('unattributed:oi-snapshot-sampler');
    expect(currentCaller()).toBe(`unattributed:${processEntrypoint()}`);
    expect(currentCaller()).not.toBe('unknown');
  });
});

describe('class preservation — tags moved, classes did not', () => {
  it('runAsCaller never changes the class it runs in (so every NEW runAsCaller wrapper is class-neutral)', async () => {
    expect(await runAsCaller('x', async () => currentWeightClass())).toBe('interactive');
    expect(await runAsBatch(() => runAsCaller('x', async () => currentWeightClass()), 'outer')).toBe('batch');
    expect(await runAsInteractive(() => runAsCaller('x', async () => currentWeightClass()), 'outer')).toBe('interactive');
  });

  it('a named inner wrapper overrides the caller but keeps the class it sets', async () => {
    expect(await runAsBatch(async () => currentCaller(), 'inner')).toBe('inner');
    expect(await runAsCaller('outer', () => runAsBatch(async () => [currentCaller(), currentWeightClass()], 'outer')))
      .toEqual(['outer', 'batch']);
  });

  // Helper kinds per file, measured on origin/main 2dcafc2a (pre-wave) with the same gate's --manifest.
  const PRE_WAVE: Record<string, Record<string, number>> = {
    // ARCH-MCP-CALL-PIPELINE-W1 CH2: the 9 MCP handler tags (+ the scan runAsBatch) and the x402 twin's
    // runAsCaller MOVED, class-unchanged, into the ONE pipeline table (processScopedTag literals; the
    // paid rails add the innermost x402CallerTag frame). index.ts keeps its two resource-side runAsBatch.
    'src/index.ts': { runAsBatch: 2 },
    'src/lib/tool-call-pipeline.ts': { runAsCaller: 11, runAsBatch: 1 },
    'src/lib/band-outcome-lane.ts': { runAsBatch: 1 },
    'src/lib/cross-asset-grid.ts': { runAsBatch: 1 },
    'src/resources/signal-performance.ts': { runAsBatch: 1 },
    'src/scripts/backfill-directional-labels.ts': { runAsBatch: 1, runAsCaller: 1 },
    'src/scripts/backfill-hold-decision-labels.ts': { runAsBatch: 1 },
    'src/scripts/backfill-outcomes.ts': { runAsBatch: 1, runAsCaller: 1 },
    'src/scripts/frozen-window-attribution.ts': { runAsCaller: 1 },
    'src/scripts/seed-signals.ts': { runAsBatch: 1 },
  };
  // The only sites this wave ADDS — both runAsCaller (class-neutral, asserted above).
  const ADDED: Record<string, Record<string, number>> = {
    'src/scripts/backfill-funding-episodes.ts': { runAsCaller: 1 },
    'src/scripts/monitor.ts': { runAsCaller: 1 },
  };

  // A LATER, DELIBERATE class-setting addition — reviewed, not drift. EDGE-ADS1-SCORECARD-W1-V2 CH2 gave
  // backfill-directional-labels.ts a second mode (`--expiry-only`, the one-shot ret_at_expiry_pct fill),
  // whose rotation must run in the BATCH lane like the labeling rotation beside it (it must never spend a
  // venue's interactive reserve). One more runAsBatch site, same entrypoint, its own literal name.
  // EDGE-LABELER-RACE-WINDOW-V2-W1 CH3 added the third: `--relabel-v2` (the historical -v2 relabel, ruling
  // LRW-Q13) — a batch rotation that must never displace interactive callers either, named `lrw-relabel-v2`.
  // OPS-ADAPTER-HISTORY-ANCHOR-W1 CH3 added the live adapter-history canary (ruling OAH-Q10): a nightly read of
  // every promoted venue THROUGH the adapters, BATCH class so it can never spend a venue's interactive reserve,
  // its own entrypoint, literal name `adapter-history-canary`.
  // OPS-ALARM-OWNER-DERIVATION-W1 CH2 added the dead-book admission verdict: the book-liveness canary's read
  // of each dead key's venue universe (and, for a live key, its hourly bars) THROUGH the production fetchers
  // and adapters — BATCH class for the same reason, its own entrypoint, literal name `admission-verdict`.
  // EDGE-LABELER-RACE-WINDOW-V2-W1 CH4 added the labeler's fourth: `--recount-gaps` (ruling LRW-Q3), the race-integrity
  // canary's live recount of race_gap_candles on a sample of the night's -v1 rows — venue reads, so BATCH class
  // for the same reason, same entrypoint, its own literal name `lrw-gap-recount`.
  const LATER_CLASS_SETTING: Record<string, Record<string, number>> = {
    'src/scripts/backfill-directional-labels.ts': { runAsBatch: 4, runAsCaller: 1 },
    'src/scripts/adapter-history-contiguity.ts': { runAsBatch: 1 },
    'src/scripts/admission-verdict.ts': { runAsBatch: 1 },
    // SCAN-MARKET-REGIMES-W1-V2 CH1 added the bar-close regime snapshot sampler (ruling V2 §0 Q3): the whole
    // tick — the one asset-class warm, every venue's universe, candles and asset classes — under ONE batch
    // scope so it can never spend a venue's interactive reserve; its own entrypoint, literal name
    // `regime_snapshot_sampler`.
    'src/scripts/regime-snapshot-sampler.ts': { runAsBatch: 1 },
    // SCAN-MARKET-REGIMES-W1-V2 CH2: the scan_market_regimes pipeline row adds ONE class-neutral
    // `runAsCaller(processScopedTag('scan_market_regimes'), …)` — interactive, like every other tool
    // row; the pipeline's single `runAsBatch` (scan_trade_calls' background lane) is unchanged.
    // DECISION-CALL-V1-W2 R6: the pre_trade_check row adds one more class-neutral runAsCaller (12 → 13).
    // SR-ZONES-W1 CH2: the get_sr_zones row adds one more class-neutral runAsCaller (13 → 14).
    'src/lib/tool-call-pipeline.ts': { runAsCaller: 14, runAsBatch: 1 },
    // OPS-ASSET-CLASS-TOTALITY-W1: the daily census/check reads every active venue's instrument list
    // under ONE batch scope — a monitoring job must never spend a venue's interactive reserve.
    'src/scripts/asset-class-totality.ts': { runAsBatch: 1 },
    // DECISION-CALL-V1-W3 CH2: the hourly pre_trade_check health probe — ONE engine call under ONE batch
    // scope so the canary can never spend a venue's interactive reserve; its own entrypoint, literal name
    // `pre_trade_health`.
    'src/scripts/pre-trade-health.ts': { runAsBatch: 1 },
    // DECISION-CALL-V2-W4 CH3: the nightly pre_trade_check outcome labeler reads each logged check's decision-venue
    // candles THROUGH the adapters under ONE batch scope, so it can never spend a venue's interactive reserve;
    // its own entrypoint, literal name `pre_trade_outcome_labeler`.
    'src/scripts/pre-trade-outcome-labeler.ts': { runAsBatch: 1 },
    // EDGE-SR-LEVEL-PROBE-W1 CH1: one-shot Mac-side candle fetch — class-neutral runAsCaller, literal 'sr-level-probe'.
    'src/scripts/sr-probe/fetch-candles.ts': { runAsCaller: 1 },
    // EDGE-SR-LEVEL-BACKTEST-W1 CH1: one-shot Mac-side candle fetch — class-neutral runAsCaller, literal 'sr-level-backtest'.
    'src/scripts/sr-backtest/fetch-store.ts': { runAsCaller: 1 },
    // OPS-BOOK-LIVENESS-W2 CH1: the book-liveness canary's probe CLI — every active venue's sentinel book and each
    // S2 row's pre-entry bars, read THROUGH the adapters under ONE batch scope so the nightly canary can never
    // spend a venue's interactive reserve; its own entrypoint, literal name `book-liveness-probe`.
    'src/scripts/book-liveness-probe.ts': { runAsBatch: 1 },
    // SR-ZONES-W1 R7 #2: get_sr_zones reads each uncached window's history pages (every page past the newest) under
    // ONE batch scope, so a burst of uncached windows spends only what Binance's interactive reserve leaves and never
    // get_trade_call's share; the newest page stays interactive. processScopedTag('get_sr_zones'), not a literal:
    // the handler is reachable from 3 entrypoints, so a literal fails B_SHARED; in PID 1 it emits `get_sr_zones`.
    // SR-ZONES-W2 CH1: + the price-tick read (Binance exchangeInfo, cached 24 h) under the same batch scope and tag,
    // so a cold read never spends the interactive reserve.
    'src/tools/get-sr-zones.ts': { runAsBatch: 2 },
    // OPS-ASSET-CLASS-TOTALITY-W2 CH2: the server keeps every exchange's contract list in memory. The reads run in the
    // batch class; Hyperliquid's runs as interactive, because a customer's own call joins that same load.
    'src/lib/venue-listing.ts': { runAsBatch: 1, runAsInteractive: 1 },
    // OPS-COIN-NAMES-W2: the hourly naming run, in the server only. Its facts and its closes are read in the batch class.
    // Hyperliquid's list is read as interactive, for the reason above.
    'src/lib/coin-name-facts.ts': { runAsBatch: 2, runAsInteractive: 1 },
    'src/lib/coin-name-job.ts': { runAsBatch: 1 },
    // WAKE-UP-W1 CH2: the wake-up replay, run by hand: a coin's price tick and, with --others, OKX's and Bitget's candles
    // and settlements, read THROUGH the adapters in the batch class; its own entrypoint, literal name `wake-up-replay`.
    'src/scripts/wake-up-replay.ts': { runAsBatch: 1 },
  };

  it('every pre-wave class-setting site survives unchanged; the only additions are class-neutral', () => {
    const now: Record<string, Record<string, number>> = {};
    for (const s of realSites()) { now[s.file] ??= {}; now[s.file][s.helper] = (now[s.file][s.helper] ?? 0) + 1; }
    expect(now).toEqual({ ...PRE_WAVE, ...ADDED, ...LATER_CLASS_SETTING });
    for (const f of Object.keys(ADDED)) for (const h of Object.keys(ADDED[f])) expect(h).toBe('runAsCaller');
  });

  it('the expiry backfill site is BATCH class under its own name, in the labeler entrypoint only', () => {
    const site = realSites().find((s) => s.names?.includes('dwr-expiry-backfill'));
    expect(site?.file).toBe('src/scripts/backfill-directional-labels.ts');
    expect(site?.helper).toBe('runAsBatch');
    expect(site?.class).toBe('batch');
    expect(site?.eps).toHaveLength(1);
  });

  it('the live gap-recount site is BATCH class under its own name, in the labeler entrypoint only', () => {
    const site = realSites().find((s) => s.names?.includes('lrw-gap-recount'));
    expect(site?.file).toBe('src/scripts/backfill-directional-labels.ts');
    expect(site?.helper).toBe('runAsBatch');
    expect(site?.class).toBe('batch');
    expect(site?.eps).toHaveLength(1);
  });
});

describe('K3 / K4 fixed on the real tree', () => {
  it('K3: no site emits `backfill`; the two halves have unique names, one entrypoint each', () => {
    const sites = realSites();
    expect(sites.flatMap((s) => s.names ?? [])).not.toContain('backfill');
    const cron = sites.filter((s) => s.names?.includes('backfill_outcomes_cron'));
    const srv = sites.filter((s) => s.names?.includes('backfill_outcomes_server'));
    expect(new Set(cron.map((s) => s.file))).toEqual(new Set(['src/scripts/backfill-outcomes.ts']));
    expect(new Set(srv.map((s) => s.file))).toEqual(new Set(['src/index.ts']));
    for (const s of [...cron, ...srv]) expect(s.eps).toHaveLength(1);
  });

  it('K4: the carry labeler\'s interactive child (backfill-funding-episodes) and monitor.ts are named, class unchanged', () => {
    const sites = realSites();
    const named = (file: string, name: string) => sites.find((s) => s.file === file && s.names?.includes(name));
    const fe = named('src/scripts/backfill-funding-episodes.ts', 'funding_episodes_backfill');
    const mon = named('src/scripts/monitor.ts', 'monitor');
    expect(fe?.helper).toBe('runAsCaller');
    expect(mon?.helper).toBe('runAsCaller');
    expect(named('src/scripts/backfill-hold-decision-labels.ts', 'hold_decision_labeler')?.helper).toBe('runAsBatch');
    expect(named('src/scripts/frozen-window-attribution.ts', 'frozen_window_attribution')?.helper).toBe('runAsCaller');
  });

  it('the CALLER_TAG gate passes over the real tree', () => {
    const r = runCheck(ROOT);
    expect(r.lines.join('\n')).toMatch(/no name is shared by two entrypoints/);
    expect(r.verdict).toBe('PASS');
  });
});

describe('a caller name is REQUIRED at the type level (item 1)', () => {
  it('an untagged runAsBatch / runAsInteractive does not compile (TS2554)', () => {
    const probe = path.join(ROOT, 'src', '__caller_required_probe__.ts');
    const code = [
      "import { runAsBatch, runAsInteractive } from './lib/upstream-weight-budget.js';",
      'void runAsBatch(async () => 1);',
      'void runAsInteractive(async () => 1);',
      "void runAsBatch(async () => 1, 'named');",
    ].join('\n');
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.Node16, moduleResolution: ts.ModuleResolutionKind.Node16,
      strict: true, noEmit: true, skipLibCheck: true, types: ['node'],
    };
    const host = ts.createCompilerHost(options);
    const orig = { getSourceFile: host.getSourceFile, fileExists: host.fileExists, readFile: host.readFile };
    host.getSourceFile = (f, lang, ...rest) => f === probe ? ts.createSourceFile(f, code, lang) : orig.getSourceFile.call(host, f, lang, ...rest);
    host.fileExists = (f) => f === probe || orig.fileExists.call(host, f);
    host.readFile = (f) => f === probe ? code : orig.readFile.call(host, f);
    const program = ts.createProgram([probe], options, host);
    const diags = program.getSemanticDiagnostics(program.getSourceFile(probe));
    const lines = diags.map((d) => d.file!.getLineAndCharacterOfPosition(d.start!).line + 1);
    expect(diags.map((d) => d.code)).toEqual([2554, 2554]); // the two untagged calls, and ONLY those
    expect(lines).toEqual([2, 3]);
  }, 60_000);
});

describe('KNOWN_CALLER_LITERALS — pinned as a SUBSET of the live gate manifest (OPS-HL-SCAN-SLOT-RESERVE-W1 R2)', () => {
  it('every known literal is the PID-1 name of a live `literal` or `scoped` call site', () => {
    const live = new Set<string>();
    for (const s of realSites()) {
      if (s.kind === 'literal' && s.names) for (const n of s.names) live.add(n);
      if (s.kind === 'scoped' && s.base) live.add(s.base); // processScopedTag's bare PID-1 form
    }
    expect(live.size, 'the gate found no literal/scoped sites — the pin would be vacuous').toBeGreaterThan(10);
    expect([...KNOWN_CALLER_LITERALS].filter((n) => !live.has(n))).toEqual([]);
    expect(KNOWN_CALLER_LITERALS.size).toBeGreaterThan(0);
  });
  it('the HL stand-down names are known, with the classes the slot rule assumes (batch names batch; FEB never batch)', () => {
    const sites = realSites();
    const classes = (n: string) => new Set(sites.filter((s) => s.names?.includes(n) || s.base === n).map((s) => s.class));
    for (const n of HL_SLOT_RESERVE_DEFAULTS.standDown.batch) {
      expect(KNOWN_CALLER_LITERALS.has(n), n).toBe(true);
      expect(classes(n).has('batch'), `${n} must have a batch-class site`).toBe(true);
    }
    for (const n of HL_SLOT_RESERVE_DEFAULTS.standDown.interactive) {
      expect(KNOWN_CALLER_LITERALS.has(n), n).toBe(true);
      expect(classes(n).size, `${n} must have a site`).toBeGreaterThan(0);
      expect(classes(n).has('batch'), `${n} stays interactive (SCOPE DELTA)`).toBe(false);
    }
  });
});
