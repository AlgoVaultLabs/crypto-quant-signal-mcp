# AOE-CONDITION-GATE-W1 — pre-registration: the promotion gate. One-dial challengers are judged on their forward windows under an α budget, Binance cells only, with payoff-aware demotion

**Write-time clock (live `date -u`):** first written `2026-12-06T13:55:49Z` (epoch `1796565349`), before any round.

**Owner:** `AOE-CONDITION-GATE-W1` (ARC-AOE-AUTOTUNE T7).

**Procedure:** `audits/PREREGISTRATION-PROCEDURE.md` §1–§9, with §4c, §4e and §4f.

**Gate:** `tests/unit/preregistration-support-stress-test.test.ts`.

**Pinned to its code by:** `tests/unit/condition-gate.test.ts`, which checks against `src/scripts/expectancy/gate/`:
- the `GATE_REGISTERED` table below, constant for constant;
- both hashes;
- the §4e and §4f lines.

This is an internal decision module. It has no public surface and makes no served change; the router (T9) is the first thing that can act on a decision, and every served switch is Mr.1's.

This file carries methodology only: rules, constants and hashes. Each round's records go to the gate's own ledger, and every reading goes to the private vault, never to this repository.

The gate is `src/scripts/expectancy/gate/`. It imports the following and copies none of them:
- T1's module (`src/scripts/expectancy/expectancy.ts`: `versusBaseline`, `netE`);
- T4's power and settings (`bench-power.ts` `powerOf`/`zOf`, `bench-spec.ts` `REGISTERED`);
- T6's registry (`registry-spec.ts`: the condition shape, `DIAL_ORDER`, `conditionOf`; `registry-score.ts` `pathStatsOf`; `registry-live.ts`: the trade and score rows).

Every number it uses that is not imported is declared in ONE object, `gate-spec.ts` `GATE_REGISTERED`.

The hashes the gate is bound by:
- `gateShaOf(GATE_REGISTERED)` = `2116a982d5eb3662903328c1e9b5cc3f76caff731a071c97d6be765a9876de27`. It is the sha256 of the canonical JSON of `GATE_REGISTERED`, and every ledger record carries it as `gate`. A round refuses a prior record written under any other value.
- `GATE_REGISTERED.t4RegistrationSha` = `58877a4939fd220f0e4ce80d29d2790ae288671ad49c7c098eb3cda6cccb1157`. It is `bench-pass.ts registrationShaOf(REGISTERED)`, T4's registration (`audits/aoe-expectancy-bench-preregistration-2026-12-05.md`). A round refuses unless the live `REGISTERED` hashes to it, which binds T4's δ, B, seed, m, floors, slippage and ρ̂ by reference.
- T4's ρ̂ file: `b96be56dd54889c6d7e4a89720332a14a6d77636fe3f84e806b2bc70d0833361` (`REGISTERED.rhoSha256`). A round refuses any other ρ̂ text.

EXPECTANCY_STUDY: the promotion gate, round by round: each queued one-dial challenger's net E in R on its forward window, against its same-bracket random arm, per BINANCE cell, under α 0.025 one-sided over at most 6 powered looks and Holm within a round, promoted only above the serving condition's point E

BRACKET_MENU: S1@0.5h, S1@4h, S1@8h, S1@24h, S1@72h, S2@0.5h, S2@4h, S2@8h, S2@24h, S2@72h, S3@0.5h, S3@4h, S3@8h, S3@24h, S3@72h, S4@0.5h, S4@4h, S4@8h, S4@24h, S4@72h, S5@0.5h, S5@4h, S5@8h, S5@24h, S5@72h, S6@0.5h, S6@4h, S6@8h, S6@24h, S6@72h, S7@0.5h, S7@4h, S7@8h, S7@24h, S7@72h, S8@0.5h, S8@4h, S8@8h, S8@24h, S8@72h, S9@0.5h, S9@4h, S9@8h, S9@24h, S9@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h

FEE_TIER: taker · BINANCE

BASELINE: same-bracket random entry · match: coin, venue, entry day, side mix, bracket · seed: AOE-EXPECTANCY-BENCH-W1 · m: 9

FIT_VENUE: BINANCE · from 2026-12-05 (registry-spec.ts LIVE_FROM_MS 2026-12-05T03:10:03Z, T3's capture start: the first emitted signals row T6's live read takes; its trades go to aoe_condition_trades, the store T12's nightly fills and the gate reads) · check: BYBIT

Notes on the declaration lines:
- **The menu.** It is the whole of `brackets.ts BRACKET_MENU`, since a condition may carry any bracket of it (T6's dials).
- **The fee tier.** It is T4's taker fee, priced on BINANCE only: the gate prices no other venue's trade, and the BYBIT check readout belongs to T10's report (ruling Q1).
- **The baseline.** The seed and m are T4's (`REGISTERED.seed`, `REGISTERED.m`). The random arm is the one T6 stores beside each window (arm 1), drawn by `registry-trades.ts` on T4 §4.3's stream: seed `<seed>|<tf>|<bracket>`, m per real entry inside each stratum (UTC day, venue, coin, side). T6's live random basis (its CORRECTION 3) is named in every score row.
- **Slippage.** T4's assumption is 0.05 % of notional over the round trip (`REGISTERED.slippagePct`, T4 §4.4). Above it, the promotion test charges each coin's measured spread: the cost rule, §4.5.

## 0. What is tested, in one paragraph

Every week T10 hands the gate one round: the cells, what serves each one, T8's queued challengers, their stored forward-window trades and score rows, a measured spread table, and the gate's own prior ledger. Per BINANCE cell, the gate:
- refuses any challenger that is not exactly one dial from its parent;
- judges the first three in the queue;
- looks at a challenger's window only when the window is powered for δ at the look's α;
- promotes at most one challenger per cell, the one whose window clears LB(E) > 0 and LB(E − E_random) > 0 at its Holm-adjusted α and whose point E beats the serving condition's over the same UTC days, all after fees and the measured spread;
- demotes a promoted condition only when its live path leaves its own payoff model's p99, or its post-promotion window is a powered negative.

Each challenger has α 0.025 one-sided over at most six powered looks. The round writes new ledger records only; a prior record is never changed. Every BYBIT cell is a check venue: one record a round, its challengers refused, no look.

## 1. Ordering (PROCEDURE §1)

- This file and the gate land on `origin/main` before the gate's first round.
- At the time of writing, the gate has run only on synthetic rounds: `gate-self-test.ts` fixtures and `tests/fixtures/condition-gate/`, synthetic coins from 2027-07-01, a ρ̂ table of zeros, and a fixture T4 registration bound by its own sha. It has read no stored trade, no score row, no spread and no ledger.
- The first round is T10's. It cannot come before T12's nightly writes a live window, which is not before 2027-01-24T10:15Z (`GATE_REGISTERED.liveSealUntilMs`, §4.6). It also needs T15's spread table (§4.5).
- Each round runs at a landed SHA: `npx tsx src/scripts/expectancy/gate/gate-run.ts --input FILE --rho FILE --out FILE`.
  - `--input` is the round without ρ̂.
  - `--rho` is T4's registered ρ̂ file, checked by `bench-pass.ts rhoArgRefusal`.
  - `--out` is written only on DECIDED.
  - The round runs under the shipped `REGISTERED` and `GATE_REGISTERED` only: no argument reaches another registration.
- The round prints one `CONDITION_GATE_VERDICT=DECIDED|INDETERMINATE` line, last. It exits 0 only on DECIDED with at least one BINANCE cell judged, and 3 otherwise. Anything thrown is INDETERMINATE, exit 3.
- The landed commit's timestamp and each round's `date -u` are recorded together in T10's readout.

## 2. Prior-examination disclosure (PROCEDURE §2)

| # | figure | class | where it lives |
|---|---|---|---|
| G1 | T4's read of the BINANCE and BYBIT bench cells: every cell's status, E, ΔE and bounds | seen — not a test input (the gate reads no T4 figure; T4 supplies its settings by registrationSha only) | vault, `audits/AOE-EXPECTANCY-BENCH-W1-results.md` |
| G2 | T5's read: the ceiling verdict per cell, the key readings and the component map | seen — not a test input | vault, `audits/AOE-EXPECTANCY-CEILING-W1-results.md` |
| G3 | T6's bench replay (T14, AOE-LEAN-BENCH-W1, owes it: T13's CH2 did not fit aoe-1) | not yet run — never a test input: vault `audits/AOE-CONDITION-REGISTRY-W1-results.md` does not exist at the write time above (`ls` → No such file or directory) | — |
| G4 | T4's registered ρ̂ file (`b96be56d…`), whose `upper` per (side, bracket) the power gate reads | inherited (a registered T4 input, read by sha; random entries before 2020-01-01 only, T4 §5) | Mac cache, by sha; its figures in T4's vault evidence |
| G5 | CH1's fixture rounds and the mutant table | not seen (synthetic coins, no corpus bar) | `tests/unit/condition-gate.test.ts`; vault evidence |
| G6 | measured spreads | none exist: T15 has not built the producer (`git grep -l roundTripPct -- src` hits `gate/` only) | — |
| G7 | a live forward window (stored trades after T_DIAG_END) | none exists before T12's nightly (§4.6) | — |

**Earlier studies on these calls:** T4 and T5, above, and every registration T4 lists in its §2. None judged a challenger condition against its incumbent under an α budget; they are inherited context, not inputs to this design.

## 3. Corpus — the round input, closed by the round's time (PROCEDURE §3)

- **The stores.** One round reads only what T10 passes it:
  - `aoe_conditions` rows (migration 060) of the round's cells, rebuilt from their dials by `conditionOf`. A row whose id is not its dials' id is refused.
  - `aoe_condition_trades` rows of those conditions, both arms (T6 `registry-trades.ts`; primary key (condition_id, arm, call_key)).
  - T6's score row per condition: era, n, n_eff, days, longest losing run, max drawdown.
  - The gate's own prior ledger.
  - T15's spread table.
  - T4's ρ̂ file.
- **The window.** A condition's window is every stored trade of that condition whose entry falls on or after its window's first UTC day. That day is unbounded for a never-demoted challenger; R7 sets it after a demotion, and a promoted condition's post-promotion window starts on the UTC day after its promotion round.
- **The bound.** The round's time `timeMs` closes the corpus. A trade that exits after it refuses the whole round (`exit after the round time`), so a later trade always belongs to a later round. Rounds strictly increase in time (`timeMs is not after round L's` refuses).
- **Eras.** A window spans one era (T6's `erasOf`: `e<ordinal>:<rule_config_id>`). A window spanning more, or an era other than its score row's, is INDETERMINATE (pooled), never pooled.
- **Coverage.** It travels with the window: n (arm 0) and n_random (arm 1) in every decision's `window` bounds. A missing score row is INDETERMINATE (no_score), named. A trade or score row of a condition the round does not name refuses the round.
- **Refused inputs.** The round is refused (INDETERMINATE, nothing written) when:
  - a validated field is malformed: a trade's arm, call key, era, coin, kind, stop, funding, mark or entry/exit, a condition's bracket or origin, a cell's incumbent or serving condition;
  - any element of those arrays appears twice;
  - the ledger is foreign or out of order, or a cell a promoted challenger serves is omitted (§4.8).

  Each array is validated in a canonical order, so the reason a round is refused names the same element whatever the input's array order (R9).

## 4. Methodology — the rules

### 4.1 R1 — one dial, at most three a round

- A challenger must differ from its parent in exactly one key of `registry-spec.ts DIAL_ORDER`, and the two must sit in the cell it is queued in. Otherwise it is `REFUSED (dials)`.
  - `DIAL_ORDER` is venue, tf, servedSide, sideRule, shape, holdH, regime, floor.
  - The first three are the cell, so in practice one of sideRule, shape, holdH, regime or floor.
- **The queue** is every BINANCE cell's challengers, ordered by `first_run_id`, then `condition_id`. The first `maxChallengers` (3) are judged, and the rest are `DEFERRED` by name.
- A condition that is retired, cooling down (R7) or serving a cell now is `REFUSED (re-queue)`.
- A condition with `maxLooks` powered looks already spent is `RETIRED`.
- A check-venue challenger is `REFUSED (fit venue)` outside the queue and takes none of the three slots (§4.9).

### 4.2 R2 — power before a look

A window is looked at only when its multiple at the look's α is ≤ 1. The multiple is

(zOf(1 − α_look) + zOf(power)) · SE ÷ δ,

where SE is (ub − lb) ÷ (2 · zOf(1 − α)) of T4's `powerOf`. `powerOf` runs on the window's skeleton: its calls and UTC days, no outcome, T4's m, B, seed, slippage and day floor, and ρ̂'s `upper` for the condition's traded side and bracket. δ is T4's `REGISTERED.deltaR` (0.1 R).

At α_look = 0.025 ÷ 6:
- zOf(1 − α_look) = 2.6383 and zOf(0.8) = 0.8416, so a look needs SE ≤ 0.0287 R;
- that is 1.242× the (z + z) of a look at α = 0.025, so roughly 1.54× the effective calls (SE scales as 1/√n_eff).

The readings, in order:
- A multiple above 1 is `UNDERPOWERED (power)`.
- A window under T4's floors (`REGISTERED.minDays` 20 UTC days, `REGISTERED.minNEff` 50) is `UNDERPOWERED (floor)`.
- Either way, no look is taken and no α is spent.
- A cell that decides once per UTC day (`bench-spec.ts identifiable`: 1d) is `INDETERMINATE (not_identifiable)` and never promoted (§4c).
- A window spanning more than one era is `INDETERMINATE (pooled)`.

### 4.3 R3 — the α budget

- Each challenger has `alphaTotal` = 0.025 one-sided over at most `maxLooks` = 6 powered looks. Each look spends α_look = alphaTotal ÷ maxLooks.
- The looks are counted over the condition's whole ledger, so a re-entry after a demotion does not reset them.
- The sixth powered look without a promotion `RETIRES` the challenger.

### 4.4 R4 and R5 — Holm within the round, then the promotion test

**Holm.** Holm's step-down runs over the round's powered looks:
1. Test every remaining look at α_look ÷ K′, where K′ is the number of looks remaining.
2. Remove those that pass and repeat.
3. Stop when none passes.

Each look's final α is the level it was last tested at (`gate-round.ts holmSteps`; the ROUND record carries every step).

**The test.** At that α, T1's `versusBaseline(cell, random, { alpha, minNEff, minDays, B, seed })` runs on the window's two arms. The bootstrap seed is `bootSeedOf(REGISTERED.seed)` and B is 2000, day-clustered and stratum-weighted (§4f). The random arm is the one stored beside the window, so it is matched per stratum by construction: the window is cut on whole UTC days.

**The decision:**

| decision | condition | spends the look |
|---|---|---|
| `PROMOTE` | LB(E) > 0 and LB(E − E_random) > 0 after fees and the cost rule, AND a point E above the serving condition's point E over the same UTC days, under the same cost rule | yes |
| `FAILED_LOOK` | UB(E) < 0 or UB(ΔE) < 0 (a powered negative) | yes |
| `NO_DECISION` | anything else, including a cleared look whose point E is not above the serving condition's, or whose serving comparison is undefined (pooled eras, no scored trade) | yes |

**One promotion per cell.** When several challengers clear in one cell, the one with the highest point E is promoted (ties by condition_id). The rest are `NO_DECISION`, and their looks are spent.

**The payoff model.** At promotion the condition's model (p, k, c) is registered on its PROMOTE record (`gate-mc.ts`), from the promotion window on T4's registered cost basis:
- p is targets ÷ (targets + stops) of its decided trades;
- k is its bracket's R:R;
- c is its mean round-trip cost in R.

### 4.5 The cost rule (ruling Q2; arc ruling 2026-12-04T20:23)

The round input carries a spread table: a measured round-trip spread, as % of notional, per (venue, coin). The table names its instrument and its measurement window, and the window ends no later than the round's time. A table without them is refused (INDETERMINATE). So is a row with no venue or coin, a non-finite or negative spread, or a duplicate (venue, coin).

Every E the promotion test compares is charged max(`REGISTERED.slippagePct`, that coin's spread) per trade. That covers the challenger's arm 0 and arm 1, and the serving condition's comparison E. The charged % per coin is recorded on the decision (`chargedPct`).

A coin of the window or of the serving comparison that is missing from the table makes that look `INDETERMINATE (spread)` before any α is spent, and never a promotion.

Power (R2), the payoff model and the demotion checks (R6) stay on T4's registered cost basis, the basis the stored net R and the live path are read on (§8.1). T15 builds the producer, through the adapter interface, before T10's first round.

### 4.6 R6 and R7 — demotion, cool-down, a fresh window

**Demotion (R6).** A promoted serving condition is checked every round, never an incumbent. It is demoted only when either:
- **(R6a)** its post-promotion longest losing run, or its max drawdown in net R, is above the `mcQuantile` (0.99) of its own registered model over the same number of trades n_live. The quantile is the nearest rank over `mcRuns` = 100000 seeded runs (seed `mcSeed` = `AOE-CONDITION-GATE-W1`, keyed by (p, k, c, n)). Each run measures the path exactly as `registry-score.ts pathStatsOf` measures a live window: a trade with net R < 0 extends the run, and the drawdown is the peak-to-trough fall of cumulative net R from 0 at unit size; or
- **(R6b)** its post-promotion window is a powered negative at α_look (R2's power gate, then UB(E) < 0 or UB(ΔE) < 0).

Otherwise it is `KEEP`, with both checks' readings. It is never demoted after "N losses". A demotion returns the cell to its incumbent. The gate never demotes an incumbent: "serve nothing" would be a public change, and it is not the gate's to make.

**Cool-down and a fresh window (R7).** A demoted condition stays out for `coolDownRounds` = 4 rounds (`REFUSED (re-queue)`, rule R7). On re-entry its window starts on the UTC day after both its last cool-down round and the last day of its demotion window. So no trade that informed the demotion is ever reused.

### 4.7 R8 — every cell, every round

Every cell named in the round gets one `CELL` record, with:
- `servingBefore` and `servingAfter`;
- `promoted` and `demoted`;
- the outcome: `PROMOTED`, `NO_CHALLENGER`, `NONE_CLEARED` or `CHECK_VENUE`;
- the per-kind counts;
- `why`.

When nothing is promoted, `why` names the reason: no challenger; every challenger's decision by kind (UNDERPOWERED, FAILED_LOOK, NO_DECISION, REFUSED, INDETERMINATE, DEFERRED, RETIRED); and that the incumbent, or the promoted condition, is still serving. This is the arc's close condition "or the gate has recorded that none cleared, and why".

### 4.8 The serving check

- What serves a cell must be what the gate's own ledger says: the latest CELL record's `servingAfter`, or the incumbent when there is none. Any other is refused.
- A challenger serves only with a PROMOTE record.
- A round that omits a cell where the ledger shows a promoted challenger serving is refused, naming every such cell in key order (review-1 F1), because R6 must see every promoted condition every round.

### 4.9 Fit venue (PROCEDURE §4e; ruling Q1)

- The gate looks, promotes and demotes on `GATE_REGISTERED.fitVenue` (BINANCE) cells only.
- Every other venue's cell named in the round gets one `CHECK_VENUE` record a round, and its queued challengers are `REFUSED (fit venue)`: no look, no α.
- A round with no BINANCE cell is refused.
- T6 stores no OKX or BITGET call (no archive source, T4 R0), so in practice the check venue is BYBIT, and its readout belongs to T10's report.

### 4.10 R9, R10 — determinism, the ledger and the token

- **R9.** The same input gives byte-identical output, and so does any permutation of the input's arrays.
  - Every array is validated and read in a canonical order, by key, with ties broken by the element's canonical JSON.
  - A fixture round's ledger is pinned byte for byte (`tests/fixtures/condition-gate/rich-round.ledger.json`), on a rerun, reversed and under two seeded shuffles.
- **The ledger.** A round's output is new records only, in order: per cell (key order) its decisions, then its CELL record; then one ROUND record. Every record carries `gate` (the sha above), `round` and `timeMs`.
  - A **decision record** carries: `kind`, `rule`, `cause`, `cell`, `conditionId`, `parentId`, `look`, `looks`, `alphaLook`, `alphaTested`, `multiple`, `se`, `window` (first and last UTC day and instant, n, n_random, eras), `nEff`, `days`, `e`, `eRandom`, `deltaE`, `lbE`, `ubE`, `lbDeltaE`, `ubDeltaE`, `servingId`, `servingE`, `chargedPct`, `model`, `path`, `score` and `reason`.
  - A **CELL record** carries the fields of §4.7.
  - A **ROUND record** carries:
    - `t4`, `rhoSha256` and `cells`;
    - the per-kind `counts`;
    - `fitVenue`, and the spread table's instrument, window and row count;
    - `alphaTotal`, `maxLooks` and `alphaLook`;
    - the Holm steps;
    - every look with its α;
    - `alphaSpent`.
- **R10, the token.** `CONDITION_GATE_VERDICT=DECIDED` carries:
  - the round, `cells` (BINANCE cells judged) and `check_cells`;
  - every decision kind's count;
  - the looks, α_look and α spent;
  - the Holm steps.

  It exits 0 only when at least one BINANCE cell was judged. `CONDITION_GATE_VERDICT=INDETERMINATE` (exit 3) names its reason, and nothing is recorded.
- **The self-test.** `gate-run.ts --self-test` (`CONDITION_GATE_SELFTEST=PASS|FAIL`) runs two ways: the token's truth table, and fixture rounds that must promote, must refuse and must write nothing. Each way has a seam, and CH1's mutants prove it can fail (vault evidence).

### 4.11 Seals

A round is refused whole while either seal holds:
- **(date)** a live trade (one that exits after T_DIAG_END = 2026-09-26T06:00Z) before `GATE_REGISTERED.liveSealUntilMs` = 2027-01-24T10:15Z, when T12's nightly writes the first live window;
- **(regime)** a regime-filter condition's trade on a row dated from 2026-11-01 (`REGIME_ROWS_FROM_MS`) before 2027-06-16 (`REGIME_SEAL_UNTIL_MS`).

## GATE_REGISTERED

Every constant the gate decides on, as `gate-spec.ts` declares it. The test pins this table to the object, constant for constant. T4's settings are bound by `t4RegistrationSha`, not restated.

| constant | value | rule |
|---|---|---|
| `path` | `audits/aoe-condition-gate-preregistration-2026-12-06.md` | this file |
| `t4RegistrationSha` | `58877a4939fd220f0e4ce80d29d2790ae288671ad49c7c098eb3cda6cccb1157` | T4's REGISTERED by sha: δ 0.1 R, B 2000, seed, m 9, floors, slippage, ρ̂ |
| `registryVersion` | `aoe-condition-registry/1` | what a condition_id means (registry-spec.ts) |
| `alphaTotal` | `0.025` | R3, one-sided per challenger |
| `maxLooks` | `6` | R3 |
| `power` | `0.8` | R2 |
| `maxChallengers` | `3` | R1 |
| `coolDownRounds` | `4` | R7 |
| `mcRuns` | `100000` | R6a |
| `mcSeed` | `AOE-CONDITION-GATE-W1` | R6a |
| `mcQuantile` | `0.99` | R6a |
| `liveSealUntilMs` | `2027-01-24T10:15:00.000Z` | the date seal (§4.11) |
| `fitVenue` | `BINANCE` | §4e, ruling Q1 |

## Support stress-test

| check | evaluation point | support / cardinality fact (probed live) | verdict |
|---|---|---|---|
| R1 one dial | a challenger against its parent, over the 8 keys of DIAL_ORDER | `DIAL_ORDER` = venue, tf, servedSide, sideRule, shape, holdH, regime, floor (`registry-spec.ts`); a challenger inside its cell can differ only in the last five | `inside` |
| R1 cap | the queue of a round's BINANCE challengers | T8 proposes at most 3 a round (Forward Dep); a longer queue defers by name | `inside` |
| R2 power | the window's multiple at α_look = 0.025 ÷ 6 | the window's calls and UTC days exist only at the round: no window exists before T12's nightly (`GATE_REGISTERED.liveSealUntilMs` 2027-01-24T10:15Z). SE ≤ 0.0287 R is needed (zOf from `bench-power.ts`) | `floor`: a multiple above 1 reads UNDERPOWERED, no look, no α |
| R2 floors | n_eff ≥ 50, ≥ 20 scored UTC days (T4's `REGISTERED`) | as above: an input property known only at the round | `floor` |
| R2 identifiability | a 1d cell | `identifiable('1d') === false` (`bench-spec.ts`: one decision time per UTC day, so the random arm repeats the call and ΔE ≡ 0) | `outside → replaced by` INDETERMINATE (not_identifiable), never promoted |
| R2 one era | the window's eras and its score row's era | T6 tags every row's era (`registry-score.ts erasOf`); a window crossing a rule_config change spans two | `outside → replaced by` INDETERMINATE (pooled) for a crossing window; `inside` otherwise |
| R3 α budget | a challenger's powered looks over its whole ledger | at most 6, counted from the ledger the round is handed (a foreign-gate ledger refuses) | `inside` |
| R4 Holm | the round's powered looks | at most 3 (R1), so K′ ≤ 3 | `inside` |
| R5 promotion | LB(E) > 0, LB(ΔE) > 0 at the Holm α, and point E above the serving condition's over the same UTC days | the serving condition's trades on those days exist only if T6 stored them; an undefined serving E (none scored, pooled eras) is a cause | `inside`; `outside → replaced by` NO_DECISION (named) when the serving E is undefined |
| R5 cost rule | each coin of the window and of the serving comparison, in the round's spread table | no spread table exists: T15 has not built the producer (`git grep -l roundTripPct -- src` hits `gate/` only) | `outside → replaced by` INDETERMINATE until T15's table names the coin; a round with no table is refused |
| R6a model p99 | n_live post-promotion trades under the condition's own (p, k, c) | the model is registered at promotion; no condition has been promoted | `floor`: with n_live = 0, (a) is not read and named |
| R6b powered negative | the post-promotion window at α_look | as R2: known only at the round | `floor` (not read when unpowered, named) |
| R7 fresh window | entries after the cool-down and after the demotion window | the window is cut on whole UTC days, so each stratum keeps its m-per-entry random arm | `inside` |
| R8 a record per cell | every cell named in the round | one CELL record each, by construction; an omitted promoted cell refuses the round (§4.8) | `inside` |
| fit venue | BINANCE cells only | T6 stores BINANCE and BYBIT calls only (`LIVE_VENUES`); OKX and BITGET have no archive source (T4 R0) | `inside` for BINANCE; `outside → replaced by` CHECK_VENUE for BYBIT |
| seals | the round's trades against the date and regime seals | registry-spec.ts `REGIME_ROWS_FROM_MS` 2026-11-01, `REGIME_SEAL_UNTIL_MS` 2027-06-16; gate-spec.ts `liveSealUntilMs` 2027-01-24T10:15Z | `outside → replaced by` the whole round refused while a seal holds |

## Identifiability (PROCEDURE §4c)

NO_RATE_FLOOR_DECLARED - every claim is LB(E) > 0 and LB(E − E_random) > 0 in R per trade on one condition's window, with a point E above the serving condition's, not a floor in pp on a rate; δ = 0.1 R sizes the power gate and is never a reading threshold; each cell is one side, so the side-mix bound 2m has no arm to constrain; a 1d cell, whose ΔE is 0 by construction, is INDETERMINATE (R2)

## 4b. Discriminating power (PROCEDURE §4b)

This registration reads no statistic against a control of known truth. Every comparator is the same-bracket random entry (§4f) or the serving condition's point E, so §4b's operating-characteristic table does not apply.

## 4d. Served-rule studies (PROCEDURE §4d)

The gate is not a served-rule study: it scores no served output and carries no served-rule declaration. T5 asked the ceiling question for the served get_trade_call; the gate judges registry conditions against their incumbents.

## 5. Floors and power (PROCEDURE §5)

- **Independence unit:** the UTC day of entry.
- **Floors:** T4's, from `REGISTERED`, bound by sha.
  - minNEff = 50 trades (n_eff, the day-clustered design-effect count);
  - minDays = `CLUSTER_EDGE_CONTRACT.minClusters` (20);
  - B = 2000 day resamples.
- **Power:** at α_look = 0.025 ÷ 6 and power 0.8, against δ = 0.1 R. The instrument is T4's `powerOf`: SE from its seeded day bootstrap on the window's skeleton, with ρ̂'s `upper` (T4 §5), so SE scales with the window's UTC days through ρ̂ and with its calls through n_eff.
- **An unpowered window** reads `UNDERPOWERED`, names its multiple or floor, and spends no α. It resolves on more forward days, in a later round.
- **The path quantile** uses `mcRuns` = 100000 seeded runs, nearest rank.

## 6. Decision rule (PROCEDURE §6)

| decision | §6 state |
|---|---|
| `PROMOTE` | attributable: the challenger beats its same-bracket random arm and the serving condition after fees and the measured spread, at its Holm-adjusted α |
| `FAILED_LOOK` | not-attributable: a powered negative |
| `NO_DECISION` | indeterminate, cause named (bounds not both above 0, or not above the serving condition) |
| `UNDERPOWERED` | indeterminate: underpowered, multiple or floor named |
| `INDETERMINATE` | indeterminate, cause named: not_identifiable, pooled, no_score, spread, unreadable |
| `REFUSED` · `DEFERRED` · `RETIRED` | not judged, cause named: dials, re-queue, fit venue, cap, budget |
| `KEEP` · `DEMOTE` | a promoted condition's check: kept, or demoted by R6a, R6b or both |

**Expected signs.**
- Under no edge, a challenger's E sits near −c̄ (the cost) and ΔE near 0. A look then promotes with probability at most its tested α.
- Each challenger's false-promotion probability is at most `alphaTotal` = 0.025 over all its looks.
- Within a round, Holm controls the family of powered looks.
- No correction is made across rounds beyond each challenger's budget. The readout prints the looks and α spent per round.
- Under a promoted condition's own model, a live path past the p99 occurs with probability about 0.01 per statistic, so R6a demotes a condition that still trades as registered rarely, and one that has lost its edge on a measured path.

## 7. The post-result respecification test (PROCEDURE §7)

Any change to a constant in `GATE_REGISTERED`, a rule above, or T4's REGISTERED is a respecification, and is registered on its own:
- A change to `GATE_REGISTERED` changes `gateShaOf`. The gate then refuses every prior record, so no successor can silently restart an α budget or forget a promotion. The successor states how the prior ledger's looks, promotions and demotions carry forward.
- A change to T4's REGISTERED changes `t4RegistrationSha`, and the gate refuses to run until this registration's successor binds it.

A reading under the old rules is disclosed as seen and not a test input.

## 8. Deviations (PROCEDURE §8)

1. **Two cost bases, named.** The promotion test's E comparisons are charged max(registered slippage, the measured spread) (ruling Q2). Power, the payoff model and the demotion checks stay on T4's registered cost basis, the basis of the stored net R the live path is read on.
2. **One promotion per cell.** When several challengers clear in one cell, the highest point E is promoted and the rest are NO_DECISION. Their looks are spent.
3. **The live random arm** is T6's: every decision minute of the call's UTC day (T6's CORRECTION 3, named in every score row), not T4 §4.3's skeleton pool, which the live read cannot rebuild.
4. **The check venue.** BYBIT cells get no look. The frozen-settings readout on BYBIT is T10's report (ruling Q1).
5. **The α budget spans the condition's whole ledger,** so a re-entry after a demotion does not reset it.
6. **A spread table whose window ends after the round time is refused,** so the gate never charges a cost measured after its own instant.

Figures are vault-only.

## 9. Owner, the rounds, and the inheritors (PROCEDURE §9)

- **Owner:** `AOE-CONDITION-GATE-W1` (ARC-AOE-AUTOTUNE T7): this file and the gate (`src/scripts/expectancy/gate/`).
- **The rounds:** T10, weekly, through `gate-run.ts`, at a landed SHA. Each round's ledger goes to the gate's store and its readout to the vault.
- **Inheritors:**
  - T8 queues at most 3 one-dial challengers a round into this gate.
  - T9 serves a promoted condition behind a kill switch; every served switch is Mr.1's.
  - T10 runs the gate weekly and owns the check-venue readout.
  - T12 stores the trades the gate reads.
  - T14 owes T6's bench replay (§2 G3).
  - T15 produces the spread table.
