/**
 * scorer-input-quarantine.test.ts — OPS-SCORER-INPUT-PERSISTENCE-W1 R2.
 *
 * THE FIREWALL, and it lands before the first row is written.
 *
 * The captured scorer inputs — the five bucket values, `raw0`, the three adjustment deltas and
 * the final raw score, on `signal_scorer_inputs` and as columns on `hold_decisions` and
 * `band_signals` — are an INTERNAL measurement corpus. They may never reach public copy, a
 * track-record surface, an MCP response, the Merkle anchor path, or any customer-facing artifact.
 * This test makes that boundary STRUCTURAL: a reference from a non-sanctioned file fails the
 * suite, and the suite runs in CI and in the pre-push test gate (`check_test_baseline.sh`), so
 * the reference cannot land, let alone deploy.
 *
 * Deliberately a vitest test riding the EXISTING gates rather than a new shared pre-push hook
 * block: identical blocking power (a red unit test blocks push AND CI), none of the shared-hook
 * blast radius that has twice halted every worktree on this machine. Shape reused verbatim from
 * `tests/unit/counterfactual-quarantine.test.ts` rather than invented again — two firewalls with
 * two judging rules would be two contracts, and the second one to be written is the one nobody
 * remembers the rules of.
 *
 * ── WHY A SEPARATE FILE FROM THE COUNTERFACTUAL FIREWALL ─────────────────────────────────────
 * That guard's allowlist is deliberately TIGHT — four rows, each a reason. Folding a second token
 * set into it would force its allowlist to grow to the union of two concerns, and an allowlist
 * that covers two things exonerates files for the wrong one. Separate token sets, separate
 * allowlists, one shared judging rule.
 *
 * ── HOW IT JUDGES ────────────────────────────────────────────────────────────────────────────
 * Comments are STRIPPED before matching — a mention in a comment is not an invocation. The
 * surviving set must equal ALLOWLIST exactly, BOTH directions:
 *   * a match outside the allowlist  = a new reference — the leak this guard exists to stop;
 *   * an allowlisted file not matching = a stale row — remove it, or the guard rots into a
 *     permissive list that exonerates files it no longer describes.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, extname } from 'node:path';

const REPO_ROOT = join(__dirname, '..', '..');

/**
 * The store: the table, its id space, the three writers/readers, and the column names that only
 * appear when something is actually querying the parts.
 *
 * The COLUMN names matter as much as the table name here, and that is the difference from the
 * counterfactual firewall. Two of the three arms keep their parts as columns on tables that
 * ALREADY have sanctioned readers — `band_signals` is read by the admin-gated
 * `/api/confidence-bands` count — so "does this file name the table" cannot be the test. It has
 * to be "does this file name the PARTS".
 *
 * Verified 2026-08-31 before this file was written: across `src`, `scripts`, `ops`, `landing`,
 * `docs` and `docs-src`, these tokens matched in exactly four files, all of them this wave's own.
 * There is no pre-existing collision — in particular `\boi_score\b` does not match the
 * `oiscore_shadow` family, which carries no underscore in that position.
 */
/**
 * ── CONSUMER, BY RESOLVED ID (2026-09-05, EDGE-SELL-ATTRIBUTION-COLLIDER-CONTROL-W1, architect Q7 ruled 2026-09-04) ──
 * system-map.md declared this store's consumer as `EDGE-SELL-FEATURE-ATTRIBUTION-W{NEXT} ONLY`. The
 * placeholder resolved to: EDGE-SELL-FEATURE-ATTRIBUTION-W1 (which did not read this table) and
 * EDGE-SELL-ATTRIBUTION-COLLIDER-CONTROL-W1, which reads the EMITTED arm for ONE supplementary
 * design — a within-emitted BUY-vs-SELL contrast at fixed emission status, an explicitly DIFFERENT
 * estimand from the withheld-arm attribution, de-duplicated on scorer_input_id (the
 * (signal_hash, exchange) join fans out: 18,927 rows for 18,921 inputs, measured 2026-09-04).
 *
 * POOLING THE EMITTED ARM WITH THE WITHHELD ARM IS FORBIDDEN — NOT IDENTIFIED. Measured
 * 2026-09-04: emitted positives start at raw_final = +46 and the withheld SELL arm tops out at -1, so
 * the pooled support has a 46-value hole at [0, +46) and sign stays perfectly separable by a
 * magnitude threshold; a "side as covariate" model on that pool relocates the sign conditioning
 * rather than removing it. Magnitude-support overlap with the withheld SELL corpus: withheld-BUY
 * 99.93%, emitted-positive 3.78%. (The withheld arms pool fine — contiguous support — and that is
 * the spec's design 3; the ban is on pooling ACROSS the emission gap.) Any wave that wants to pool
 * across it needs a new ruling, not a reading of this comment.
 *
 * Neither wave's analysis code lives in this scan: the statistics are the PURE module
 * src/scripts/cluster-perm-stats.py (no store, no column — pinned by its own test) and the query
 * layer is session-local. Nothing derived reaches public copy.
 */
/**
 * SIGNAL-VERDICT-RULE-REGISTRY-W1 CH2 (2026-10-03): the nine forward-capture columns join the token
 * set — the decisive flag, the would-be verdict, each variant's verdict and the inputs that make the
 * flag re-checkable are the same internal corpus as the parts. Probed before adding: 0 hits for each
 * across SCAN_ROOTS. `rule_config_id` is deliberately NOT a token — it is a stamp that also lives on
 * the anchored `signals` table, not a scorer input. The gate's own allowlist row arrives with the
 * gate in CH3 (ruling Q5 = A).
 */
const TOKEN_RE =
  /\bsignal_scorer_inputs\b|\bscorer_input_id\b|\brecordScorerInputs\b|\brecordScorerInputCapture\b|\bgetScorerInputCounts\b|\braw0\b|\brsi_score\b|\bema_score\b|\bfunding_score\b|\boi_score\b|\bvolume_score\b|\bfunding_delta\b|\bhurst_delta\b|\bsqueeze_delta\b|\braw_final\b|\bfunding_adjust_code\b|\bhurst_adjust_code\b|\bsqueeze_adjust_code\b|\btrend_decisive\b|\bv1_signal\b|\bv1_raw_final\b|\bverdict_m\b|\bverdict_f\b|\bverdict_h\b|\brsi_value\b|\brsi_score_pre\b|\bfunding_z\b/;

/** Public-serving-capable corpus: everything that can reach a served surface or a generator.
 *  `tests/` and `migrations/` are deliberately outside it — a migration IS the sanctioned schema,
 *  and tests (this file included) must be free to name what they police. */
const SCAN_ROOTS = ['src', 'scripts', 'ops', 'landing', 'docs', 'docs-src'] as const;

const SCAN_EXTS = new Set([
  '.ts', '.js', '.mjs', '.cjs', '.sh', '.py', '.sql', '.json', '.yaml', '.yml',
  '.html', '.md', '.txt', '.css',
]);

/**
 * Sanctioned references — file-by-file, each with its reason. NEVER a glob, NEVER a directory.
 * Adding a row is a deliberate act: a public-serving surface (public API, MCP tool or resource
 * handler, track-record query, landing/README generator, JSON-LD, the Merkle anchor path) may
 * NEVER be added here.
 */
const ALLOWLIST: ReadonlyMap<string, string> = new Map([
  [
    'src/lib/scorer-input-codes.ts',
    'the pure-data leaf: branch codes, the ScorerParts shape, the identity tolerance, the kill switch',
  ],
  [
    'src/lib/scorer-input-capture.ts',
    'the EMITTED arm capture seam — fire-and-forget wrapper, the only caller of recordScorerInputs',
  ],
  [
    'src/lib/performance-db.ts',
    // CORRECTED 2026-09-04, OPS-SCORER-CAPTURE-DAY3-HEALTH-READOUT-W1 R6b. This read
    // "+ the running-count reader", which describes a function that does NOT exist: the
    // `getScorerInputCounts()` reader was removed before OPS-SCORER-INPUT-PERSISTENCE-W1
    // shipped (it had zero non-test callers, and wiring it to the admin endpoint would have
    // forced `src/index.ts` into THIS allowlist and gutted the guard on its first use). What
    // remains at performance-db.ts is the block comment explaining that removal — and comments
    // are stripped before matching, so the clause described nothing this file matches on.
    // Second surface of the same stale claim; `system-map.md` carried the first.
    // The running count is published by `ops/monitoring/scorer-input-identity-canary.py`.
    'schema owner (mirrors migration 036) + the three capture INSERTs; no reader — the running count is published by the identity canary',
  ],
  [
    'src/tools/get-trade-call.ts',
    'THE PRODUCER: deriveVerdict computes raw0 and the deltas; the three persist arms pass them on',
  ],
  [
    'ops/monitoring/scorer-input-identity-canary.py',
    'the R3 arithmetic-identity gate — reads the parts to assert they sum, emits a token, no figures',
  ],
  [
    'ops/monitoring/monitoring-inventory.json',
    'inventory row documenting the identity canary + its schedule; data about the store, no query',
  ],
  [
    'ops/monitoring/alert-registry.json',
    'alert-registry note stating what scorer_input_identity fires on; prose about the store, no query',
  ],
  [
    // ADDED 2026-09-04, EDGE-ATTRIBUTION-CORPUS-DRAIN-W1 R1. The firewall was RIGHT to flag this
    // file the moment `--require-parts` shipped, and the row is deliberately narrow.
    //
    // The reference is a PRESENCE TEST and nothing else: `h.raw0 IS NOT NULL` in the work-list
    // WHERE clause, and its inverse in the disagreement counter. The column is never SELECTed,
    // never bound, never returned, never compared to a value. This script writes only
    // `hold_decision_labels`, and its output is a verdict token plus counts. It reads the store's
    // SHAPE (is this row captured?) and never its CONTENT, which is the distinction this firewall
    // exists to police.
    //
    // Why a parts column at all: the rows the labeler must target ARE the captured ones, and
    // `ops/monitoring/scorer-input-identity-canary.py` — the instrument that publishes the
    // pre-registered gate quantity — already keys "is captured" on `raw0`. Selecting rows by one
    // column while scoring them by another is two derivations of one predicate. A date-only proxy
    // was considered and rejected: `--since` cannot survive capture being paused and resumed,
    // which is why `--require-parts` is the authoritative half of that pair.
    //
    // IF THIS FILE EVER SELECTS A PARTS VALUE, this row stops describing it and must be REMOVED
    // rather than widened — a stale reason exonerates a file it no longer describes, which is the
    // exact failure the R6b correction above records.
    'src/scripts/backfill-hold-decision-labels.ts',
    'work-list PRESENCE TEST only (`raw0 IS NOT NULL` + its inverse); never selects, binds or returns a parts value',
  ],
  [
    // ADDED 2026-10-03, SIGNAL-VERDICT-RULE-REGISTRY-W1 CH3 (ruling Q5 = A moved this row here from CH2,
    // so the row and the reader land in ONE commit and the stale-row assertion never fires between them).
    // The gate is the registration's SANCTIONED reader (audits/verdict-rule-registry-preregistration-
    // 2026-10-02.md section 8): it SELECTs the EMITTED arm's capture columns by the registered query, emits
    // a verdict token, per-timeframe statistics and transition-only pages — never a row, never a public
    // figure — and never pools the emitted arm with a withheld one (no hold or band store in its SQL).
    'ops/monitoring/verdict-rule-gate.py',
    'the CH3 forward gate: reads the emitted arm capture by the registered query; outputs a verdict token and per-timeframe statistics only',
  ],
  [
    // ADDED 2026-10-31, SIGNAL-VERDICT-RULE-SWITCH-3m-W1 R4 — in the SAME commit as the reader, so the
    // stale-row assertion never fires between them. The post-deploy switch proof joins each signals row
    // to its emitted-arm capture row to decide whether a v3 stamp sat on an F cell's DECISIVE row served
    // `verdict_f`. It reads the capture's decision columns (timeframe, regime, trend_decisive, verdict_f)
    // and never a parts value; it runs from the Mac in ONE READ ONLY transaction as aoe_readonly and
    // prints six counts and a verdict token — never a row, never a public figure. Its --self-test
    // asserts the SQL names no outcome or label column. IF IT EVER SELECTS A PARTS VALUE, remove this
    // row rather than widen it.
    'ops/scripts/verdict-rule-switch-proof.sh',
    'the post-deploy switch proof: reads the emitted arm capture decision columns by join; outputs counts and a verdict token only',
  ],
  [
    // ADDED 2026-12-15, AOE-ROUTER-W1 CH1 — in the SAME commit as the reader. The post-switch proof of the AOE routes
    // joins each signals row to its emitted-arm capture row to read which side the current rule had chosen (verdict_f
    // under stamp 3, else verdict_m): the base side a route is keyed on. It also counts the captures whose own side or
    // stamp is not that rule's (ruling Q1). It reads those decision columns and never a parts value; it runs from the Mac
    // in ONE READ ONLY transaction as aoe_readonly and prints counts and a verdict token, never a row, never a public
    // figure. Its --self-test pins the emitted SQL word for word. IF IT EVER SELECTS A PARTS VALUE, remove this row rather
    // than widen it.
    'ops/scripts/aoe-route-switch-proof.sh',
    'the post-switch proof of the AOE routes: reads the side and stamp of the rule from the emitted arm capture; outputs counts and a verdict token only',
  ],
  [
    // ADDED 2026-12-04, AOE-RAW-INPUT-CAPTURE-W1 CH2 (ruling Q1 = A), in the SAME commit as the canary.
    // It reads all three capture arms for CAPTURE COMPLETENESS: per row shape, a NULL mask over the
    // thirteen raw-input columns, the `raw_missing` code text and count(*), grouped in SQL. It never
    // selects a parts or raw-input VALUE; its output is a verdict token and counts per arm and field.
    // IF IT EVER SELECTS A VALUE, remove this row rather than widen it.
    'ops/monitoring/raw-input-capture-canary.py',
    'the raw-input capture-completeness canary: NULL mask + raw_missing codes + count(*) per arm; outputs a verdict token and counts only',
  ],
  [
    // ADDED 2026-12-04, AOE-EXPECTANCY-BENCH-W1-R2 (ruling Q1 = A). The bench's AC1.4 `agreement` mode parses an
    // EXPORTED emitted-arm capture file (`--rows FILE`) by its column names and compares each row with the bench's
    // recomputation of the served call. Its output is a verdict token plus a file at `--out`, which holds no parts value
    // and is never a public figure. IF THIS FILE EVER REACHES A SERVED SURFACE, remove this row rather than widen it.
    'src/scripts/expectancy/bench/bench-run.ts',
    'AC1.4 agreement: parses an exported emitted-arm capture file; outputs a verdict token plus a file at --out, which holds no parts value and is never a public figure',
  ],
]);

/** Strip comments by dialect so a MENTION is not judged as a REFERENCE.
 *  KNOWN LIMIT (accepted, self-tested below): full-line `#`/`--` comments are stripped for
 *  sh/py/yaml/sql, but TRAILING same-line comments in those dialects are not — a token there
 *  still flags. That errs toward flagging (fail-closed), never toward missing a real reference. */
export function stripComments(text: string, ext: string): string {
  switch (ext) {
    case '.ts':
    case '.js':
    case '.mjs':
    case '.cjs':
    case '.css':
      return text
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .map((l) => l.replace(/(^|[^:])\/\/.*$/, '$1'))
        .join('\n');
    case '.sh':
    case '.py':
    case '.yaml':
    case '.yml':
      return text.split('\n').map((l) => (/^\s*#/.test(l) ? '' : l)).join('\n');
    case '.sql':
      return text.split('\n').map((l) => (/^\s*--/.test(l) ? '' : l)).join('\n');
    case '.html':
      return text.replace(/<!--[\s\S]*?-->/g, '');
    default:
      return text;
  }
}

export function fileMatches(text: string, ext: string): number[] {
  const lines = stripComments(text, ext).split('\n');
  const hits: number[] = [];
  lines.forEach((l, i) => {
    if (TOKEN_RE.test(l)) hits.push(i + 1);
  });
  return hits;
}

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.git' || name === 'dist') continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (SCAN_EXTS.has(extname(name))) out.push(p);
  }
}

interface ScanResult {
  scannedFiles: number;
  matched: Map<string, number[]>;
}

export function scanCorpus(root: string): ScanResult {
  const files: string[] = [];
  for (const r of SCAN_ROOTS) {
    const abs = join(root, r);
    try {
      if (statSync(abs).isDirectory()) walk(abs, files);
    } catch {
      // A scan root that does not exist in this checkout is not an error — `docs-src` is absent
      // in some trees. It IS reported through `scannedFiles`, which is why the vacuity guard
      // below reads that number rather than trusting the roots list.
    }
  }
  const matched = new Map<string, number[]>();
  for (const f of files) {
    const hits = fileMatches(readFileSync(f, 'utf8'), extname(f));
    if (hits.length > 0) matched.set(relative(root, f), hits);
  }
  return { scannedFiles: files.length, matched };
}

describe('scorer-input quarantine firewall (OPS-SCORER-INPUT-PERSISTENCE-W1 R2)', () => {
  const scan = scanCorpus(REPO_ROOT);

  it('scans a non-empty corpus', () => {
    // VACUITY GUARD. A sweep that searched nothing looks exactly like a clean one, and this
    // corpus is CONSTRUCTED by the test — so empty here means the test built nothing, which is a
    // defect in the test rather than a fact about the world. Refuse.
    expect(scan.scannedFiles).toBeGreaterThan(200);
  });

  it('no file outside the allowlist references the scorer-input store', () => {
    const unexpected = [...scan.matched.entries()]
      .filter(([f]) => !ALLOWLIST.has(f))
      .map(([f, lines]) => `${f}:${lines.join(',')}`);
    expect(
      unexpected,
      `A non-sanctioned file references the captured scorer inputs. These are an INTERNAL ` +
        `measurement corpus: they may not reach public copy, a track-record surface, an MCP ` +
        `response, or the Merkle anchor path. If the reference is legitimate, add a row to ` +
        `ALLOWLIST in this file WITH ITS REASON — never a glob.`,
    ).toEqual([]);
  });

  it('every allowlisted file still references the store (no stale rows)', () => {
    const stale = [...ALLOWLIST.keys()].filter((f) => !scan.matched.has(f));
    expect(
      stale,
      `An allowlisted file no longer references the store. Remove the row — an allowlist that ` +
        `exonerates files it no longer describes is a permissive list, not a guard.`,
    ).toEqual([]);
  });

  describe('the judging rule can fail (two-way self-test)', () => {
    // PROVE IT CAN FAIL. Not ceremony: the equivalent step on a sibling gate revealed a
    // self-test that asserted verdict tokens but never the token-to-exit-code mapping, and
    // another where a missing fixture made every assertion vacuous. Each case below is built
    // from the REAL `fileMatches`, never a re-implementation of it.
    it('flags a bare reference in a TS file', () => {
      expect(fileMatches('const x = row.raw0;', '.ts')).toEqual([1]);
    });
    it('flags a SQL query against the emitted arm', () => {
      expect(fileMatches('SELECT raw_final FROM signal_scorer_inputs', '.sql')).toEqual([1]);
    });
    it('flags the parts columns on a sibling table that has sanctioned readers', () => {
      // The case a table-name-only firewall would MISS: `band_signals` is legitimately read by
      // the admin-gated count endpoint, so only naming the PARTS can distinguish a count from a
      // query against the scorer's inputs.
      expect(fileMatches('SELECT rsi_score, hurst_delta FROM band_signals', '.sql')).toEqual([1]);
    });
    it('does NOT flag a TS block comment, a line comment, or a SQL/py comment', () => {
      expect(fileMatches('/* raw0 is captured elsewhere */', '.ts')).toEqual([]);
      expect(fileMatches('// see signal_scorer_inputs', '.ts')).toEqual([]);
      expect(fileMatches('-- raw_final lives here', '.sql')).toEqual([]);
      expect(fileMatches('# funding_delta notes', '.py')).toEqual([]);
    });
    it('does NOT flag the camelCase producer locals, which are not the store', () => {
      // `rsiScore` / `rawScore` are the in-process values every scorer consumer legitimately
      // holds. Flagging those would make the guard fire on `verdict-factors.ts` and the whole
      // scan would collapse into an allowlist of the codebase.
      expect(fileMatches('const rsiScore = 40; const rawScore = 12;', '.ts')).toEqual([]);
    });
    it('does NOT flag the oiscore_shadow family (the near-miss token)', () => {
      expect(fileMatches("SELECT * FROM oiscore_shadow", '.sql')).toEqual([]);
    });
    it('does not silently stop matching (the regex is still live)', () => {
      // Guards against the failure where a token set is edited into something that matches
      // nothing and every future scan reads clean.
      expect(TOKEN_RE.test('signal_scorer_inputs')).toBe(true);
    });
  });
});
