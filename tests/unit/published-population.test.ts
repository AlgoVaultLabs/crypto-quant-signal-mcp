/**
 * published-population.test.ts — OPS-SIGNAL-PERSISTENCE-BAND-CAPTURE-W1 R1.
 *
 * Three properties, and the third is the wave's real deliverable.
 *
 *  1. The TS predicate and its SQL projection agree over a fixture matrix. They are two
 *     projections of one rule and the SQL one is the LIVE path in prod
 *     (`PERF_STATS_SQL_PUSHDOWN=1`), so a change to only one is a silent no-op on the published
 *     number — the exact failure `pfe-scoring.ts` records having already happened once.
 *
 *  2. The relocation of `MIN_TRACKABLE_CONFIDENCE` out of `get-trade-call.ts` did not move it.
 *
 *  3. **The predicate value equals the value the PUBLIC disclosure states.** `METHODOLOGY
 *     .signalFilter` is served on `/api/performance-public`, `performance://signal-performance`
 *     and `get_track_record`. Before this wave the disclosure claimed a population the read path
 *     did not enforce; now it enforces exactly what is disclosed. Pinning them against each other
 *     is what makes that un-driftable — change either alone and this fails.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import {
  MIN_TRACKABLE_CONFIDENCE,
  isPublishedPopulation,
  sqlPublishedPopulation,
  SQL_PUBLISHED_POPULATION,
} from '../../src/lib/published-population.js';
import { METHODOLOGY } from '../../src/lib/performance-db.js';

/** Evaluate the SQL projection in JS, the way Postgres would. NULL >= n is NULL ⇒ not matched. */
function sqlMatches(confidence: number | null | undefined): boolean {
  if (confidence == null) return false;
  const m = /^confidence >= (\d+)$/.exec(SQL_PUBLISHED_POPULATION);
  if (!m) throw new Error(`SQL projection is not the expected shape: ${SQL_PUBLISHED_POPULATION}`);
  return confidence >= Number(m[1]);
}

describe('published-population — one rule, two projections', () => {
  it('the TS predicate and the SQL projection agree on every fixture', () => {
    const fixtures: (number | null | undefined)[] = [
      0, 1, 30, 44, 45, 46, 50, 51,          // the band — emitted, never published
      52, 53, 60, 62, 89, 100,               // the published population
      -1, null, undefined,                   // degenerate
    ];
    for (const c of fixtures) {
      expect(
        isPublishedPopulation({ confidence: c }),
        `disagreement at confidence=${String(c)}`,
      ).toBe(sqlMatches(c));
    }
  });

  it('the boundary is inclusive on 52 and exclusive on 51 — on BOTH projections', () => {
    expect(isPublishedPopulation({ confidence: 52 })).toBe(true);
    expect(isPublishedPopulation({ confidence: 51 })).toBe(false);
    expect(sqlMatches(52)).toBe(true);
    expect(sqlMatches(51)).toBe(false);
  });

  it('a NULL/absent confidence default-DENIES rather than defaulting open', () => {
    expect(isPublishedPopulation({ confidence: null })).toBe(false);
    expect(isPublishedPopulation({})).toBe(false);
  });

  it('the aliased form qualifies the column and nothing else', () => {
    expect(sqlPublishedPopulation('s')).toBe(`s.confidence >= ${MIN_TRACKABLE_CONFIDENCE}`);
    expect(sqlPublishedPopulation()).toBe(SQL_PUBLISHED_POPULATION);
  });
});

describe('published-population — the relocation moved no value', () => {
  it('MIN_TRACKABLE_CONFIDENCE is still 52', () => {
    // OPS-SIGNAL-PERSISTENCE-BAND-CAPTURE-W1 moved this constant from
    // `src/tools/get-trade-call.ts` into the leaf so `performance-db.ts` could reach it without
    // an import cycle. A relocation is not a threshold change, and this is what says so.
    // Changing it is a PUBLIC-NUMBER change: it is the disclosed population boundary on three
    // public channels and it decides which rows the on-chain Merkle anchor covers.
    expect(MIN_TRACKABLE_CONFIDENCE).toBe(52);
  });

  it('the SQL projection is built from the constant, not a second literal', () => {
    expect(SQL_PUBLISHED_POPULATION).toBe(`confidence >= ${MIN_TRACKABLE_CONFIDENCE}`);
  });
});

describe('published-population — code and PUBLIC disclosure cannot drift apart', () => {
  it('the enforced predicate equals the confidence the public methodology discloses', () => {
    // THE AC-BLOCKING ASSERTION. `METHODOLOGY.signalFilter` is public copy on three channels.
    // It reads: "Recording gate: non-HOLD calls with confidence >= 52% at signal time.
    //            Aggregation excludes HOLD and applies no further confidence filter."
    //
    // The read-path predicate is set to EXACTLY that disclosed gate, which is why R1 adds no
    // FURTHER restriction and the wording stays byte-true and byte-unchanged. If a future wave
    // moves the predicate without moving the disclosure — or the reverse — this fails, and it
    // fails before the number reaches a customer rather than after.
    const disclosed = /confidence\s*>=\s*(\d+)\s*%/.exec(String(METHODOLOGY.signalFilter));
    expect(disclosed, 'methodology.signalFilter no longer states a confidence floor').not.toBeNull();
    expect(Number(disclosed![1])).toBe(MIN_TRACKABLE_CONFIDENCE);
  });

  it('the disclosure still describes a RECORDING gate, so "no further filter" stays true', () => {
    // The read-path predicate is the recording gate restated, never a tighter one. Were it ever
    // set above MIN_TRACKABLE_CONFIDENCE it WOULD be a further filter, the public sentence would
    // become false, and this pair of assertions is where that gets caught.
    const s = String(METHODOLOGY.signalFilter).toLowerCase();
    expect(s).toContain('recording gate');
    expect(s).toContain('no further confidence filter');
    // Compare the ENFORCED value against the DISCLOSED one — never against the constant both are
    // derived from, which is an assertion that two things which move together still agree, and
    // therefore cannot fail. (Caught by deliberately breaking this file: at 52→55 every other
    // assertion here went red and this one stayed green.)
    const enforced = Number(/(\d+)/.exec(SQL_PUBLISHED_POPULATION)![1]);
    const disclosedFloor = Number(/confidence\s*>=\s*(\d+)\s*%/.exec(String(METHODOLOGY.signalFilter))![1]);
    expect(enforced).toBeLessThanOrEqual(disclosedFloor);
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────
// OPS-RECORDING-GATE-TRUTH-W1 — public copy states the real recording gate.
//
// Measured 2026-12-03: four live statements on /track-record, /docs and / said calls are
// recorded, tracked or anchored at confidence ≥ 60%, while the code records, scores and
// Merkle-anchors at MIN_TRACKABLE_CONFIDENCE = 52. Nothing compared the copy with the constant.
// The two blocks below make that comparison CI's job: every recording-floor claim on a public
// surface must state the constant, and no SQL reader in performance-db.ts may keep its own floor.
// ─────────────────────────────────────────────────────────────────────────────────────────────

const REPO = path.resolve(__dirname, '../..');

/**
 * A recording-floor claim: "confidence ≥ N%", "conviction &ge; N%", "confidence >= N%",
 * "confidence of at least N%", "Confidence floor of N%". The last two forms are measured, not
 * hypothetical: /track-record's Dataset JSON-LD and landing/llms-full.txt carried them at 60.
 */
const FLOOR_CLAIM =
  /\b(confidence|conviction)\s+(?:floor\s+of|of\s+at\s+least|at\s+least|≥|&ge;|&#8805;|>=)\s*(\d+(?:\.\d+)?)\s*%/gi;

/**
 * Claims that state a threshold OTHER than the recording gate. A row is admitted only for a
 * threshold R0 measured, carries its reason, is printed on every run, and goes red when it stops
 * matching anything (a permanent exemption for a site that no longer exists quietly narrows the
 * gate). R0 (2026-12-03) measured none: every match in the corpus was a recording-floor claim.
 */
const NON_RECORDING_THRESHOLDS: { source: string; text: string; reason: string }[] = [];

interface FloorClaim { source: string; text: string; n: number }

function floorClaims(source: string, body: string): FloorClaim[] {
  return [...body.matchAll(FLOOR_CLAIM)].map((m) => ({ source, text: m[0], n: Number(m[2]) }));
}

function walk(rel: string, keep: (f: string) => boolean): string[] {
  const out: string[] = [];
  for (const e of readdirSync(path.join(REPO, rel), { withFileTypes: true })) {
    const r = path.posix.join(rel, e.name);
    if (e.isDirectory()) out.push(...walk(r, keep));
    else if (keep(r)) out.push(r);
  }
  return out.sort();
}

describe('OPS-RECORDING-GATE-TRUTH-W1 — every public recording-floor claim states MIN_TRACKABLE_CONFIDENCE', () => {
  const corpus: { source: string; body: string }[] = [];
  const perRoot: Record<string, number> = {};

  beforeAll(async () => {
    const roots: [string, string[]][] = [
      ['landing', walk('landing', (f) => /\.(html|txt)$/.test(f))],
      ['docs-src', walk('docs-src', () => true)],
      ['README.md', ['README.md']],
    ];
    for (const [root, files] of roots) {
      perRoot[root] = files.length;
      for (const f of files) corpus.push({ source: f, body: readFileSync(path.join(REPO, f), 'utf8') });
    }
    // /track-record is function-rendered: scan what the route serves, not the source text, so a
    // number rendered from the constant is judged by its rendered value.
    const idx = (await import('../../src/index.js')) as unknown as {
      getPerformanceDashboardHtml: (o?: { isPublic?: boolean }) => string;
    };
    for (const isPublic of [true, false]) {
      corpus.push({
        source: `src/index.ts getPerformanceDashboardHtml({ isPublic: ${isPublic} })`,
        body: idx.getPerformanceDashboardHtml({ isPublic }),
      });
    }
    perRoot['getPerformanceDashboardHtml()'] = 2;
  }, 60_000);

  it('the phrase matcher fires on every measured form and reads the number', () => {
    const forms = [
      'Only confidence &ge; 52% signals are recorded',
      'Every qualifying trade call (confidence ≥ 52%) is tracked',
      'Every qualifying call (conviction ≥ 52%) is Merkle-anchored',
      'Recording gate: confidence >= 52% at signal time',
      'confidence of at least 52% trade calls only',
      'Confidence floor of 52% applies to all tracked signals',
    ];
    for (const f of forms) {
      const c = floorClaims('fixture', f);
      expect(c, `no claim read from: ${f}`).toHaveLength(1);
      expect(c[0].n).toBe(52);
    }
    // Not a floor claim: an agent-side example threshold and a call's own score.
    expect(floorClaims('fixture', 'only act when confidence above 70%')).toHaveLength(0);
    expect(floorClaims('fixture', 'BUY at 62% conviction')).toHaveLength(0);
  });

  it('the corpus was actually constructed (no vacuous green)', () => {
    console.log(`[recording-floor] scanned ${JSON.stringify(perRoot)} — ${corpus.length} bodies`);
    expect(perRoot.landing).toBeGreaterThan(0);
    expect(perRoot['docs-src']).toBeGreaterThan(0);
    expect(corpus.every((d) => d.body.length > 0)).toBe(true);
    const total = corpus.reduce((a, d) => a + floorClaims(d.source, d.body).length, 0);
    expect(total, 'zero floor claims in the whole corpus — the matcher is broken, not the copy clean').toBeGreaterThan(0);
  });

  it('every claim states the constant, else red naming file and text', () => {
    const allowed = (c: FloorClaim) =>
      NON_RECORDING_THRESHOLDS.some((r) => r.source === c.source && c.text.includes(r.text));
    const claims = corpus.flatMap((d) => floorClaims(d.source, d.body));
    for (const r of NON_RECORDING_THRESHOLDS) {
      console.log(`[recording-floor] allowlisted ${r.source} :: ${r.text} — ${r.reason}`);
    }
    const wrong = claims
      .filter((c) => c.n !== MIN_TRACKABLE_CONFIDENCE && !allowed(c))
      .map((c) => `${c.source}: "${c.text}" (states ${c.n}, MIN_TRACKABLE_CONFIDENCE = ${MIN_TRACKABLE_CONFIDENCE})`);
    console.log(`[recording-floor] ${claims.length} claim(s), ${wrong.length} off the constant`);
    expect(wrong).toEqual([]);
  });

  it('no allowlist row is stale', () => {
    const claims = corpus.flatMap((d) => floorClaims(d.source, d.body));
    const stale = NON_RECORDING_THRESHOLDS.filter(
      (r) => !claims.some((c) => c.source === r.source && c.text.includes(r.text)),
    );
    expect(stale.map((r) => `${r.source} :: ${r.text}`)).toEqual([]);
  });
});

describe('OPS-RECORDING-GATE-TRUTH-W1 — no SQL reader in performance-db.ts keeps its own confidence floor', () => {
  // Every reader of `signals` that reaches a public surface states its population through
  // SQL_PUBLISHED_POPULATION / sqlPublishedPopulation(). A literal `confidence >= 60` in a WHERE
  // clause is a second copy of the rule that drifts — /api/verify-sample-ids kept one.
  // Scope: WHERE clauses only. The band CASE in getConfidenceBands sits in the SELECT list and
  // buckets rows; it is not a floor, and it is outside every extracted clause by construction.
  const src = readFileSync(path.join(REPO, 'src/lib/performance-db.ts'), 'utf8')
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)) // comments describe history; they are not SQL
    .join('\n');
  const clauses = [
    ...src.matchAll(/\bWHERE\b([\s\S]*?)(?=\bORDER\s+BY\b|\bGROUP\s+BY\b|\bLIMIT\b|\bHAVING\b|\bRETURNING\b|\bON\s+CONFLICT\b|`)/g),
  ].map((m) => m[1]);

  it('extracts the WHERE clauses it judges (no vacuous green)', () => {
    console.log(`[sql-floor] ${clauses.length} WHERE clause(s) in performance-db.ts`);
    expect(clauses.length).toBeGreaterThan(20);
  });

  it('no WHERE clause compares confidence against a numeric literal', () => {
    const literal = clauses
      .filter((c) => /\bconfidence\s*(?:>=|>)\s*\d/.test(c))
      .map((c) => `WHERE${c.replace(/\s+/g, ' ').trimEnd()}`);
    expect(literal).toEqual([]);
  });

  it('the band CASE in getConfidenceBands is not judged as a floor', () => {
    const all = readFileSync(path.join(REPO, 'src/lib/performance-db.ts'), 'utf8');
    expect(all).toMatch(/WHEN confidence >= 50 AND confidence < 55 THEN '50-54'/); // still present
    expect(clauses.some((c) => /THEN '50-54'/.test(c))).toBe(false);
  });
});
