# AOE-CONDITION-GATE-W1 — pre-registration: the promotion gate. One-dial challengers are judged on their forward windows under an α budget, Binance cells only, with payoff-aware demotion

**Write-time clock (live `date -u`):** first written `2026-12-06T13:55:49Z` (epoch `1796565349`), before any round. Amended before landing (review-3: the R6 eras, the live start, §2 G8, text against the code) at `2026-12-06T14:29:03Z` (epoch `1796567343`), and again (review-4: §1's fixture dates, §2 G8's sources) at `2026-12-06T14:51:41Z` (epoch `1796568701`), still before any round.

**Owner:** `AOE-CONDITION-GATE-W1` (ARC-AOE-AUTOTUNE T7).

**Procedure:** `audits/PREREGISTRATION-PROCEDURE.md` §1–§9, with §4c, §4e and §4f.

**Gate:** `tests/unit/preregistration-support-stress-test.test.ts`.

**Pinned to its code by:** `tests/unit/condition-gate.test.ts`, which checks against `src/scripts/expectancy/gate/`:
- the `GATE_REGISTERED` table below, constant for constant;
- the three hashes below;
- the FIT_VENUE line's venue, its `from` date (the UTC day of `registry-spec.ts LIVE_FROM_MS`) and its check venue;
- the BASELINE line's seed and m, and the BRACKET_MENU line, id for id.

This is an internal decision module. It has no public surface and makes no served change; the router (T9) is the first thing that can act on a decision, and every served switch is Mr.1's.

This file carries methodology only: rules, constants and hashes. Each round's records go to the gate's own ledger, and every reading goes to the private vault, never to this repository.

The gate is `src/scripts/expectancy/gate/`. It imports the following and copies none of them:
- T1's module (`src/scripts/expectancy/expectancy.ts`: `versusBaseline`, `netE`);
- T4's power and settings (`bench-power.ts` `cellSkeletonOf`/`powerOf`/`zOf`, `bench-spec.ts` `REGISTERED`);
- T6's registry (`registry-spec.ts`: the condition shape, `DIAL_ORDER`, `conditionOf`, the live start `LIVE_FROM_MS` and the regime seal's dates; `registry-score.ts` `pathStatsOf`; `registry-live.ts`: the trade and score rows).

Every number it decides on that is not imported is declared in ONE object, `gate-spec.ts` `GATE_REGISTERED`.

The hashes the gate is bound by:
- `gateShaOf(GATE_REGISTERED)` = `2116a982d5eb3662903328c1e9b5cc3f76caff731a071c97d6be765a9876de27`. It is the sha256 of the canonical JSON of `GATE_REGISTERED`, and every ledger record carries it as `gate`. A round refuses a prior record written under any other value.
- `GATE_REGISTERED.t4RegistrationSha` = `58877a4939fd220f0e4ce80d29d2790ae288671ad49c7c098eb3cda6cccb1157`. It is `bench-pass.ts registrationShaOf(REGISTERED)`, T4's registration (`audits/aoe-expectancy-bench-preregistration-2026-12-05.md`). A round refuses unless the live `REGISTERED` hashes to it, which binds T4's δ, B, seed, m, floors, slippage and ρ̂ by reference.
- T4's ρ̂ file: `b96be56dd54889c6d7e4a89720332a14a6d77636fe3f84e806b2bc70d0833361` (`REGISTERED.rhoSha256`). A round refuses any other ρ̂ text.

EXPECTANCY_STUDY: the promotion gate, round by round: each queued one-dial challenger's net E in R on its forward window, against its same-bracket random arm, per BINANCE cell, under α 0.025 one-sided over at most 6 powered looks and Holm within a round, promoted only above the serving condition's point E

BRACKET_MENU: S1@0.5h, S1@4h, S1@8h, S1@24h, S1@72h, S2@0.5h, S2@4h, S2@8h, S2@24h, S2@72h, S3@0.5h, S3@4h, S3@8h, S3@24h, S3@72h, S4@0.5h, S4@4h, S4@8h, S4@24h, S4@72h, S5@0.5h, S5@4h, S5@8h, S5@24h, S5@72h, S6@0.5h, S6@4h, S6@8h, S6@24h, S6@72h, S7@0.5h, S7@4h, S7@8h, S7@24h, S7@72h, S8@0.5h, S8@4h, S8@8h, S8@24h, S8@72h, S9@0.5h, S9@4h, S9@8h, S9@24h, S9@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h

FEE_TIER: taker · BINANCE

BASELINE: same-bracket random entry · match: coin, venue, entry day, side mix, bracket · seed: AOE-EXPECTANCY-BENCH-W1 · m: 9

FIT_VENUE: BINANCE · from 2026-12-05 (registry-spec.ts LIVE_FROM_MS 2026-12-05T03:10:03Z, T3's capture start: the first emitted signals row T6's live read takes; its trades go to aoe_condition_trades, the store T12's nightly fills and the gate reads; the gate refuses a round holding a trade entered on an earlier UTC day, §3) · check: BYBIT

Notes on the declaration lines:
- **The from date.** It is the UTC day of `registry-spec.ts LIVE_FROM_MS`, by day and not by instant (§3, the live start). So T4's corpus and T6's bench replay can never be gate inputs.
- **The menu.** It is the whole of `brackets.ts BRACKET_MENU`, since a condition may carry any bracket of it (T6's dials).
- **The fee tier.** It is T4's taker fee, priced on BINANCE only: the gate prices no other venue's trade, and the BYBIT check readout belongs to T10's report (ruling Q1).
- **The baseline.** The seed and m are T4's (`REGISTERED.seed`, `REGISTERED.m`). The random arm is the one T6 stores beside each window (arm 1), drawn by `registry-trades.ts` on T4 §4.3's stream: seed `<seed>|<tf>|<bracket>`, m per real entry inside each stratum (UTC day, venue, coin, side). T6's live random basis (its CORRECTION 3) is named in every score row.
- **Slippage.** T4's assumption is 0.05 % of notional over the round trip (`REGISTERED.slippagePct`, T4 §4.4). Above it, the promotion test charges each coin's measured spread: the cost rule, §4.5.

## 0. What is tested, in one paragraph

Every week T10 hands the gate one round: the cells, what serves each one, T8's queued challengers, the conditions' rows, their stored forward-window trades and score rows, a measured spread table, T4's ρ̂ file and the gate's own prior ledger. Per BINANCE cell, the gate:
- refuses any challenger that is not exactly one dial from its parent;
- judges the first three in the queue;
- looks at a challenger's window only when the window is powered for δ at the look's α;
- promotes at most one challenger per cell: of those whose window clears LB(E) > 0 and LB(E − E_random) > 0 at its Holm-adjusted α and whose point E beats the serving condition's over the same UTC days, all after fees and the measured spread, the one with the highest point E;
- demotes a promoted condition only when its post-promotion path passes its own payoff model's p99, or its post-promotion window is a powered negative.

Each challenger has α 0.025 one-sided over at most six powered looks. The round writes new ledger records only; a prior record is never changed. Every cell of another venue (BYBIT in practice, §4.9) is a check venue: one CELL record a round, its challengers refused, no look.

## 1. Ordering (PROCEDURE §1)

- This file and the gate land on `origin/main` before the gate's first round.
- At the time of writing, the gate has run only on synthetic rounds: `gate-self-test.ts` fixtures and `tests/fixtures/condition-gate/`, synthetic coins dated from 2027-07-01 (the refusal tests move trades off those dates: the date-seal test to 2027-01-12, the live-start test to days before 2026-12-05 and to 2026-12-05 itself, and the Date-range test to instants outside the Date range or at its edge), a ρ̂ table of zeros, and a fixture T4 registration bound by its own sha. It has read no stored trade, no score row, no spread and no ledger.
- The first round is T10's. It cannot read a trade before T12's nightly writes a live window, which is not before 2027-01-24T10:15Z (`GATE_REGISTERED.liveSealUntilMs`, §4.11): every trade the gate may read enters on or after 2026-12-05 (§3, the live start), so it exits after T_DIAG_END, and before that instant a round holding one is refused. The round also needs T15's spread table (§4.5).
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
| G1 | T4's read of the BINANCE and BYBIT bench cells: every cell's status, E, ΔE and bounds | seen — not a test input (the gate reads none of T4's results: T4 supplies its settings by registrationSha and its ρ̂ by sha, G4) | vault, `audits/AOE-EXPECTANCY-BENCH-W1-results.md` |
| G2 | T5's read: the ceiling verdict per cell, the key readings and the component map | seen — not a test input | vault, `audits/AOE-EXPECTANCY-CEILING-W1-results.md` |
| G3 | T6's bench replay (T14, AOE-LEAN-BENCH-W1, owes it: T13's CH2 did not fit aoe-1) | not yet run — never a test input: vault `audits/AOE-CONDITION-REGISTRY-W1-results.md` does not exist at the write time above (`ls` → No such file or directory); the replay reads T4's corpus, whose holds end by T_DIAG_END, and the gate refuses a round holding a trade entered before 2026-12-05 (§3, the live start) | — |
| G4 | T4's registered ρ̂ file (`b96be56d…`), whose `upper` per (side, bracket) the power gate reads | inherited (a registered T4 input, read by sha; random entries before 2020-01-01 only, T4 §5) | Mac cache, by sha; its figures in T4's vault evidence |
| G5 | CH1's fixture rounds and the mutant table | not seen (synthetic coins, no corpus bar) | `tests/unit/condition-gate.test.ts`; vault evidence |
| G6 | measured spreads | none exist: T15 has not built the producer (`git grep -l roundTripPct -- src` hits `gate/` only) | — |
| G7 | a live forward window (stored trades after T_DIAG_END) | none exists before T12's nightly (§4.11) | — |
| G8 | the ADS-1 scorecard's figures for the served calls, as research-1 quotes them: §3's cost arithmetic on the ADS-1 median barrier, §5's served-calls row and §7 (`Prompt/ARC-AOE-AUTOTUNE-research-1.md`, from `audits/EDGE-ADS1-SCORECARD-W1-2026-10-15.md`) | seen — not a test input | vault |

**Earlier studies on these calls:** T4 and T5, above, the ADS-1 scorecard (G8), and every registration T4 lists in its §2. None judged a challenger condition against its incumbent under an α budget; they are inherited context, not inputs to this design.

## 3. Corpus — the round input, closed by the round's time (PROCEDURE §3)

- **The stores.** One round reads only what T10 passes it:
  - `aoe_conditions` rows (migration 060) of the round's cells, rebuilt from their dials by `conditionOf`. A row whose id is not its dials' id is refused.
  - `aoe_condition_trades` rows of those conditions, both arms (T6 `registry-trades.ts`; primary key (condition_id, arm, call_key)).
  - T6's score row per condition: era, n, n_eff, days, longest losing run, max drawdown.
  - The gate's own prior ledger.
  - T15's spread table.
  - T4's ρ̂ file.
- **The live start.** No trade entered on a UTC day before 2026-12-05 is read. That is the UTC day of `registry-spec.ts LIVE_FROM_MS` (2026-12-05T03:10:03Z, T3's capture start), the first row T6's live read takes. One such trade refuses the whole round (INDETERMINATE, nothing written), and the reason names it. The rule is by UTC day, not by instant, because T6's arm-1 random entries on that day may precede the instant. So T4's corpus, T6's bench replay (§2 G3) and any other trade entered before that day is never a gate input.
- **The window.** A condition's window is every stored trade of that condition whose entry falls on or after its window's first UTC day. A never-demoted challenger's window has no first day of its own, so it is every stored trade from the live start on. R7 sets the first day after a demotion, and a promoted condition's post-promotion window starts on the UTC day after its promotion round.
- **The bound.** The round's time `timeMs` closes the corpus. A trade that exits after it refuses the whole round (`exit after the round time`), so a later trade always belongs to a later round. Rounds strictly increase in time (`timeMs is not after round L's` refuses).
- **Eras.** A challenger's look window must span one era (T6's `erasOf`: `e<ordinal>:<rule_config_id>`, or `pre-registry:v<version>` for a row with no rule config). A look window that spans more, or whose one era is not the era its score row names, is `INDETERMINATE (pooled)`, never pooled. The serving comparison over the same UTC days (§4.4) must span one era too: when it spans more, the serving E is undefined and a cleared look is `NO_DECISION`. R6 reads eras differently (§4.6): (a) reads the whole post-promotion path across eras, (b) is not read on a window of more than one era and the reason says so, and R6 checks no score row's era.
- **Coverage.** It travels with the window: n (arm 0) and n_random (arm 1) are in the `window` bounds of every decision that reads a window. `window` is null on a decision that reads none: REFUSED, DEFERRED, a RETIRED condition with no look left, and `INDETERMINATE (not_identifiable)`. The RETIRED record written after a sixth look copies that look's fields, its window included. A missing score row is `INDETERMINATE (no_score)`, named. A trade or score row of a condition the round does not name refuses the round.
- **Refused inputs.** The round is refused (INDETERMINATE, nothing written) when:
  - the binding fails: T4's `REGISTERED` does not hash to `t4RegistrationSha`, `GATE_REGISTERED` fails its own checks (`gate-spec.ts gateBindRefusal`), or the ρ̂ text is not the registered file;
  - a validated field is malformed: the round's shape or time; a trade's arm, call key, era, coin, kind, stop, funding, mark or entry/exit; a condition's bracket, origin, dials (its id is not theirs) or first_run_id; a cell's incumbent, serving condition or challengers; the spread table (§4.5);
  - any element of those arrays appears twice;
  - a trade enters before the live start, or exits after the round time;
  - a seal holds (§4.11);
  - the round names no cell, or no BINANCE cell (§4.9);
  - the ledger is foreign or out of order, a cell's serving condition is not the ledger's, or a cell a promoted challenger serves is omitted (§4.8).

  Each array is validated in a canonical order, so the reason a round is refused names the same element whatever the input's array order (R9).

## 4. Methodology — the rules

### 4.1 R1 — one dial, at most three a round

- A challenger must differ from its parent in exactly one key of `registry-spec.ts DIAL_ORDER`, and the two must sit in the cell it is queued in. Otherwise it is `REFUSED (dials)`.
  - `DIAL_ORDER` is venue, tf, servedSide, sideRule, shape, holdH, regime, floor.
  - The first three are the cell, so in practice one of sideRule, shape, holdH, regime or floor.
- **The queue** is every BINANCE cell's challengers, ordered by `first_run_id`, then `condition_id`. The first `maxChallengers` (3) are judged, and the rest are `DEFERRED` by name.
- A condition that is retired, cooling down (R7) or serving a cell now is `REFUSED (re-queue)`.
- A condition with `maxLooks` powered looks already spent is `RETIRED`.
- A check-venue challenger is `REFUSED (fit_venue)` outside the queue and takes none of the three slots (§4.9).

### 4.2 R2 — power before a look

A window is looked at only when its multiple at the look's α is ≤ 1 and it clears T4's floors. The multiple is

(zOf(1 − α_look) + zOf(power)) · SE ÷ δ,

where SE is T4's `powerOf` SE: (ub − lb) ÷ (2 · zOf(1 − ALPHA)) of ΔE's bounds at T4's ALPHA 0.025 (`bench-power.ts`), not at α_look. `powerOf` runs on the window's skeleton: its arm-0 calls (UTC day, stop, coin), no outcome, with T4's m, B, seed, registered slippage and day floor, and ρ̂'s `upper` for the condition's traded side and bracket. δ is T4's `REGISTERED.deltaR` (0.1 R).

At α_look = 0.025 ÷ 6:
- zOf(1 − α_look) = 2.6383 and zOf(0.8) = 0.8416, so a look needs SE ≤ 0.0287 R;
- that is 1.242× the (z + z) of a look at α = 0.025, so roughly 1.54× the effective calls (SE scales as 1/√n_eff).

After R1's checks (§4.1), a judged challenger's readings come in this order. Each one ends its round with no look and no α spent:
1. A 1d cell (`bench-spec.ts identifiable`: one decision time per UTC day) is `INDETERMINATE (not_identifiable)`, never promoted (§4c).
2. A look window spanning more than one era, or whose era is not its score row's, is `INDETERMINATE (pooled)` (§3).
3. A condition with no score row is `INDETERMINATE (no_score)`.
4. No registered slippage for the venue, or no ρ̂ `upper` for the traded side and bracket, is `INDETERMINATE (unreadable)`.
5. A coin missing from the spread table is `INDETERMINATE (spread)` (§4.5).
6. A multiple above 1 is `UNDERPOWERED (power)`.
7. Fewer than `REGISTERED.minDays` (20) UTC days in the skeleton is `UNDERPOWERED (floor)`.
8. Then T1's `versusBaseline` at α_look, on the charged arms (§4.5):
   - no bootstrap is `INDETERMINATE (unreadable)`;
   - fewer than 20 scored UTC days is `UNDERPOWERED (floor)`;
   - no n_eff is `INDETERMINATE (unreadable)`;
   - n_eff under `REGISTERED.minNEff` (50) is `UNDERPOWERED (floor)`;
   - a verdict other than PASS or FAIL, or an undefined bound, is `INDETERMINATE (unreadable)`.

A window past all eight is powered: its look is taken and spends α (§4.3, §4.4).

### 4.3 R3 — the α budget

- Each challenger has `alphaTotal` = 0.025 one-sided over at most `maxLooks` = 6 powered looks. Each look spends α_look = alphaTotal ÷ maxLooks.
- The looks are counted over the condition's whole ledger, so a re-entry after a demotion does not reset them.
- The sixth powered look without a promotion `RETIRES` the challenger.

### 4.4 R4 and R5 — Holm within the round, then the promotion test

**Holm.** Holm's step-down runs over the round's powered looks:
1. Test every remaining look at α_look ÷ K′, where K′ is the number of looks remaining. A look passes when T1's verdict is PASS with LB(E) > 0 and LB(ΔE) > 0 at that α.
2. Remove those that pass and repeat.
3. Stop when none passes.

Each look's final α is the level it was last tested at (`gate-round.ts holmSteps`; the ROUND record carries every step).

**The test.** At that α, T1's `versusBaseline(cell, random, { alpha, minNEff, minDays, B, seed })` runs on the window's two arms. The bootstrap seed is `bootSeedOf(REGISTERED.seed)` and B is 2000, day-clustered and stratum-weighted (§4f). The random arm is the one stored beside the window, so it is matched per stratum by construction: the window is cut on whole UTC days.

**The decision:**

| decision | condition | spends the look |
|---|---|---|
| `PROMOTE` | T1's PASS with LB(E) > 0 and LB(E − E_random) > 0 after fees and the cost rule, AND a point E above the serving condition's point E over the same UTC days (the serving condition's arm-0 trades entered from the window's first to its last UTC day), under the same cost rule, AND a payoff model to register (a decided trade) | yes |
| `FAILED_LOOK` | UB(E) < 0 or UB(ΔE) < 0 (a powered negative) | yes |
| `NO_DECISION` | anything else, including a cleared look whose point E is not above the serving condition's, whose serving comparison is undefined (pooled eras, no scored trade), or with no decided trade to register a model from | yes |

**One promotion per cell.** When several challengers clear in one cell, the one with the highest point E is promoted (ties by condition_id). The rest are `NO_DECISION`, and their looks are spent.

**The payoff model.** At promotion the condition's model (p, k, c) is registered on its PROMOTE record (`gate-mc.ts`), from the promotion window on T4's registered cost basis:
- p is targets ÷ (targets + stops) of its decided trades;
- k is its bracket's R:R;
- c is its mean round-trip cost in R.

### 4.5 The cost rule (ruling Q2; arc ruling 2026-12-04T20:23)

The round input carries a spread table: a measured round-trip spread, as % of notional, per (venue, coin). The table names its instrument and its measurement window, and the window ends no later than the round's time. A table without them is refused (INDETERMINATE). So is a row with no venue or coin, a non-finite or negative spread, or a duplicate (venue, coin).

Every E the promotion test compares is charged max(`REGISTERED.slippagePct` of the venue, that coin's spread) per trade. That covers the challenger's arm 0 and arm 1, and the serving condition's comparison E. The charged % per coin is recorded on every decision past the spread check (`chargedPct`).

A coin of the window or of the serving comparison that is missing from the table makes that look `INDETERMINATE (spread)` before any α is spent, and never a promotion.

The power multiple (R2), the payoff model and the demotion checks (R6) stay on T4's registered cost basis, the basis the stored net R and the live path are read on (§8.1). T1's floors (§4.2, reading 8) are read on the charged arms. T15 builds the producer, through the adapter interface, before T10's first round.

### 4.6 R6 and R7 — demotion, cool-down, a fresh window

**Demotion (R6).** A promoted serving condition is checked every round, never an incumbent. Its post-promotion window is every stored trade it entered from the UTC day after its promotion round on, across eras. It is demoted only when either:
- **(R6a)** over that whole path, across eras, its longest losing run or its max drawdown in net R is above the `mcQuantile` (0.99) of its own registered model over the same number of trades n_live (its arm-0 trades with a net R). The quantile is the nearest rank over `mcRuns` = 100000 seeded runs (seed `mcSeed` = `AOE-CONDITION-GATE-W1`, keyed by (p, k, c, n)). Each run measures the path exactly as `registry-score.ts pathStatsOf` measures a live window: a trade with net R < 0 extends the run, and the drawdown is the peak-to-trough fall of cumulative net R from 0 at unit size. With n_live = 0, (a) is not read, and the reason says so; or
- **(R6b)** its post-promotion window is a powered negative at α_look: R2's power gate and floors, then UB(E) < 0 or UB(ΔE) < 0. (b) is not read on a window of more than one era, and the reason says `(b) not read: the post-promotion window spans <n> eras (pooled)`. Nor is it read with no ρ̂ `upper` for the condition, with no post-promotion trade, or when R2's gate does not pass; each is named.

R6 checks no score row's era. A condition neither check demotes is `KEEP`, with both checks' readings; a venue with no registered slippage is `KEEP (unreadable)`, with neither check run. It is never demoted after "N losses". A demotion (`R6a`, `R6b` or `R6a+R6b`) returns the cell to its incumbent. The gate never demotes an incumbent: "serve nothing" would be a public change, and it is not the gate's to make.

**Cool-down and a fresh window (R7).** A demoted condition stays out for `coolDownRounds` = 4 rounds (`REFUSED (re-queue)`, rule R7). On re-entry its window starts on the UTC day after both its last cool-down round and the last day of its demotion window. So no trade that informed the demotion is ever reused.

### 4.7 R8 — every cell, every round

Every cell named in the round gets one `CELL` record, with:
- `cell`, its key (venue, timeframe, served side);
- `incumbentId`;
- `servingBefore` and `servingAfter`;
- `promoted` and `demoted`;
- `outcome`: `PROMOTED`, `NO_CHALLENGER`, `NONE_CLEARED` or `CHECK_VENUE`;
- `counts`, per decision kind;
- `why`.

When nothing is promoted, `why` names the reason: a demotion this round, if any; then no challenger, or every challenger's decision by kind (in the order FAILED_LOOK, NO_DECISION, UNDERPOWERED, INDETERMINATE, REFUSED, DEFERRED, RETIRED); and that the incumbent, or the promoted condition, is still serving. This is the arc's close condition "or the gate has recorded that none cleared, and why".

### 4.8 The serving check

- What serves a cell must be what the gate's own ledger says: the latest CELL record's `servingAfter` when that is a promoted challenger, and otherwise the cell's incumbent. Any other is refused.
- A challenger serves only with a PROMOTE record.
- A round that omits a cell where the ledger shows a promoted challenger serving is refused, naming every such cell in key order (review-1 F1), because R6 must see every promoted condition every round.

### 4.9 Fit venue (PROCEDURE §4e; ruling Q1)

- The gate looks, promotes and demotes on `GATE_REGISTERED.fitVenue` (BINANCE) cells only.
- Every other venue's cell named in the round gets one `CHECK_VENUE` record a round, and its queued challengers are `REFUSED (fit_venue)`: no look, no α.
- A round with no BINANCE cell is refused.
- T6 stores no OKX or BITGET call (no archive source, T4 R0), so in practice the check venue is BYBIT, and its readout belongs to T10's report.

### 4.10 R9, R10 — determinism, the ledger and the token

- **R9.** The same input gives byte-identical output, and so does any permutation of the input's arrays.
  - Every array is validated and read in a canonical order, by key, with ties broken by the element's canonical JSON.
  - A fixture round's ledger is pinned byte for byte (`tests/fixtures/condition-gate/rich-round.ledger.json`), on a rerun, reversed and under two seeded shuffles.
- **The ledger.** A round's output is new records only, in order: per cell (key order) its decisions, then its CELL record; then one ROUND record. Every record carries `gate` (the sha above), `round` and `timeMs`.
  - A **decision record** carries: `kind`, `rule`, `cause`, `cell`, `conditionId`, `parentId`, `look`, `looks`, `alphaLook`, `alphaTested`, `multiple`, `se`, `window`, `nEff`, `days`, `e`, `eRandom`, `deltaE`, `lbE`, `ubE`, `lbDeltaE`, `ubDeltaE`, `servingId`, `servingE`, `chargedPct`, `model`, `path`, `score` and `reason`. Its `window` holds the arm-0 entries' first and last UTC day, the first entry and last exit instant, n, n_random, and both arms' eras.
  - A **CELL record** carries `kind`, `cell`, `incumbentId`, `servingBefore`, `servingAfter`, `promoted`, `demoted`, `outcome`, `counts` and `why` (§4.7).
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

With the live start (§3), every trade the gate may read enters on or after 2026-12-05. So before 2027-01-24T10:15Z a round holding any trade is refused, and before 2027-06-16 a round holding any regime-filter condition's trade is refused.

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
| R2 one era | a challenger's look window's eras and its score row's era; the serving comparison's eras | T6 tags every row's era (`registry-score.ts erasOf`); a window crossing a rule_config change spans two | `outside → replaced by` INDETERMINATE (pooled) for a crossing look window, NO_DECISION for a crossing serving comparison; `inside` otherwise |
| R3 α budget | a challenger's powered looks over its whole ledger | at most 6, counted from the ledger the round is handed (a foreign-gate ledger refuses) | `inside` |
| R4 Holm | the round's powered looks | at most 3 (R1), so K′ ≤ 3 | `inside` |
| R5 promotion | LB(E) > 0, LB(ΔE) > 0 at the Holm α, and point E above the serving condition's over the same UTC days | the serving condition's trades on those days exist only if T6 stored them; an undefined serving E (none scored, pooled eras) is a cause | `inside`; `outside → replaced by` NO_DECISION (named) when the serving E is undefined |
| R5 cost rule | each coin of the window and of the serving comparison, in the round's spread table | no spread table exists: T15 has not built the producer (`git grep -l roundTripPct -- src` hits `gate/` only) | `outside → replaced by` INDETERMINATE until T15's table names the coin; a round with no table is refused |
| R6a model p99 | n_live post-promotion trades under the condition's own (p, k, c) | the model is registered at promotion; no condition has been promoted | `floor`: with n_live = 0, (a) is not read and named |
| R6b powered negative | the post-promotion window at α_look | as R2: known only at the round | `floor` (not read when unpowered, named) |
| R6 across eras | a promoted condition's post-promotion window across a rule_config change | T6 tags every row's era, so a post-promotion window can span two; R6 checks no score row's era | `inside` for (a), read on the whole path; `outside → replaced by` (b) not read, named (pooled) |
| R7 fresh window | entries after the cool-down and after the demotion window | the window is cut on whole UTC days, so each stratum keeps its m-per-entry random arm | `inside` |
| R8 a record per cell | every cell named in the round | one CELL record each, by construction; an omitted promoted cell refuses the round (§4.8) | `inside` |
| fit venue | BINANCE cells only | T6 stores BINANCE and BYBIT calls only (`LIVE_VENUES`); OKX and BITGET have no archive source (T4 R0) | `inside` for BINANCE; `outside → replaced by` CHECK_VENUE for BYBIT |
| live start | each trade's entry UTC day, against 2026-12-05 | registry-spec.ts `LIVE_FROM_MS` 2026-12-05T03:10:03Z, T3's capture start; T6's live read takes rows from it (`registry-live.ts`) | `inside` from 2026-12-05; `outside → replaced by` the whole round refused for an earlier trade |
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
- **Power:** at α_look = 0.025 ÷ 6 and power 0.8, against δ = 0.1 R. The instrument is T4's `powerOf`: SE from ΔE's bounds at T4's ALPHA in its seeded day bootstrap on the window's skeleton, with ρ̂'s `upper` (T4 §5), so SE scales with the window's UTC days through ρ̂ and with its calls through n_eff.
- **An unpowered window** reads `UNDERPOWERED`, names its multiple or floor, and spends no α. It resolves on more forward days, in a later round.
- **The path quantile** uses `mcRuns` = 100000 seeded runs, nearest rank.

## 6. Decision rule (PROCEDURE §6)

| decision | §6 state |
|---|---|
| `PROMOTE` | attributable: the challenger beats its same-bracket random arm and the serving condition after fees and the measured spread, at its Holm-adjusted α |
| `FAILED_LOOK` | not-attributable: a powered negative |
| `NO_DECISION` | indeterminate, its reason named: bounds not both above 0, not above the serving condition, the serving E undefined, no payoff model, or another challenger promoted in the cell |
| `UNDERPOWERED` | indeterminate: underpowered, multiple or floor named |
| `INDETERMINATE` | indeterminate, cause named: not_identifiable, pooled, no_score, unreadable, spread |
| `REFUSED` · `DEFERRED` · `RETIRED` | not judged, cause named: dials, re-queue, fit_venue, cap, budget |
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

1. **Two cost bases, named.** The promotion test's E comparisons, and T1's floors read with them, are charged max(registered slippage, the measured spread) (ruling Q2). The power multiple, the payoff model and the demotion checks stay on T4's registered cost basis, the basis of the stored net R the live path is read on.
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

## Amendment 1 — 2026-12-17, before the first round: how the weekly loop runs the gate (AOE-LIVE-LOOP-W1)

**Write-time clock (live `date -u`):** `2026-12-17T15:10:15Z` (epoch `1797520215`).

**Ordering.** Before the gate's first round, and before any live window is read: none can exist before 2027-01-24T10:15Z (§4.11). No ledger holds a record. The body is unchanged: the first 38,975 bytes of this file (sha256 `cdc75ee06a69291b9928eb10e082b7f9c4928a6b8c5bc690c07dc7b4bc86fa81`) are as landed at commit `411447df6ea2d06ccc409f954922cfeacfb5ecdb`.

**Reason.** The body was written before T12's store and T10's loop existed, so it names a command and a table the rounds do not use. This amendment states what they do use. It changes no rule, no constant and no statistic: `GATE_REGISTERED` is untouched, so `gateShaOf` is the same. PROCEDURE §7 does not apply: there is no result.

**What changes:**

1. **The trades' store (§3).** The forward-window trades come from migration 062's insert-only records (`aoe_condition_records`), through T12's reader: `registry-nightly.ts nightlyRun` with `trades: 'all'`. They do not come from `aoe_condition_trades`, which holds only the trades a nightly run first saw. The loop replays the newest nightly run at that run's own clock, over the rows created by then, and writes nothing while it does. Every replayed score row must equal the stored one in every field except `pending`: the nightly opens its cursor a moment after its clock, so its count of calls not yet closed can hold one more. Any other difference, or a record the store lacks, ends the round INDETERMINATE.
2. **The command (§1, §9).** T10 calls `gateRound` in its own process, from `src/scripts/expectancy/loop/loop-run.ts`, not through `gate-run.ts`. The registrations it passes are the shipped `REGISTERED` and `GATE_REGISTERED`; no argument reaches another one. The ρ̂ file passes the same check (`rhoArgRefusal`). The gate's token line is printed as `gate-run.ts` prints it.
3. **The ledger.** The gate's records are stored in migration 063's insert-only table `aoe_loop_records`, in one INSERT with the loop's own CYCLE record. The next round reads them back from there. A decision is printed only after that insert has succeeded.
4. **The round's cells.** The gate cells are the newest recorded T8 frame (`evolve-rounds.ts ROUND_QUEUES`). The check cells are the same (timeframe, side, bracket) on BYBIT. A cell's serving condition is the ledger's last `servingAfter`, or its incumbent when the ledger has none.
5. **The queue handed to the gate (§4.1).** It is each cell's challengers in `aoe_conditions`, without two kinds:
   - a challenger the ledger shows retired, serving or cooling down. §4.1 and R7 refuse it by name, but only after it has taken one of the round's three slots;
   - a challenger whose serving condition has no READ window in that nightly run. Its promotion test compares the two over the same UTC days (§4.4), and the gate would make that comparison even where the serving side is underpowered. So the look waits until the serving side is READ too. This can delay a look; it never grants one.

   Both are read from the ledger and from the serving condition's status, never from the challenger's own window. Each challenger left out is named in the CYCLE record. It spends no look and no α, and it is looked up again the next round.
6. **The schedule (§9).** At most one round is recorded per 164 h, and the round's time is the loop's own clock. The daily runs in between read the ledger's last time and stop. There is no dry run: a decision that is printed and not recorded would be a look this registration does not count.

**What stands unchanged:** every rule of §4, every row of `GATE_REGISTERED`, the α budget, the seals, the floors, the fit venue, the decision states of §6 and the deviations of §8. `gate-run.ts` stays as it is for a fixture round; no registered round uses it.

## Amendment 2 — 2026-12-20, before the first round: the live seal is 2027-01-17T10:00:00Z (AOE-LIVE-SEAL-LIFT-W1)

**Write-time clock (live `date -u`):** `2026-12-20T11:52:28Z` (epoch `1797767548`).

**Ordering.** Before the gate's first round. No round has run; no live window exists (T12's nightly has no cron line, and `aoe_condition_records` holds no row); no ledger holds a record (`aoe_loop_records` holds no row). The prefix is unchanged: the first 42,921 bytes of this file (sha256 `de0ee74c948be4e6fb837651a504bd65081503944fd0550ae7772658d954c6aa`), the body and Amendment 1, are as landed at commit `45e8080cf2aca8faa0bcf274e611f86b55da38f1`.

**Reason.** Mr.1's ruling of 2026-12-20 ("Move to 17 Jan"): this arc's live seals lift with the 17 Jan seal, `SEAL_LIFT` (`src/scripts/ads1/spec.ts`, epoch 1800180000), not on 2027-01-24. The 24 Jan date (autopilot, 2026-12-05) only kept the arc's first live read after `AOE-ADS1-FORWARD-READ-W1`'s read of the same holdout. This gate's standard is net expectancy in R, not ADS-1, and that read stands as registered: its registration discloses this earlier reader (`audits/aoe-ads1-objective-preregistration-2026-10-15.md` §13). The arc installs T12's nightly only after B-DIR v3 FULL has recorded, so the first live window is written after the lift, not at it. The seal is now one instant, read three ways: `GATE_REGISTERED.liveSealUntilMs` imports `registry-spec.ts LIVE_SEAL_UNTIL_MS`, and the weekly loop's wrapper `ops/cron/aoe-loop.sh` states it as `SEAL_END` (`tests/unit/live-seal-one-instant.test.ts` holds the three equal).

**What changes:**

| constant | was | is |
|---|---|---|
| `liveSealUntilMs` | `2027-01-24T10:15:00.000Z` | `2027-01-17T10:00:00.000Z` |

- `gateShaOf(GATE_REGISTERED)`: `2116a982d5eb3662903328c1e9b5cc3f76caff731a071c97d6be765a9876de27` → `3a9670324f9a101d020e33be803385acaaa7ec51e150005c20185b12fb9b5f11`. A round's records carry the new value. No record carries the old one: none was written under it, so §7's carry-forward has nothing to carry.
- Wherever this file states the date seal as 2027-01-24T10:15Z (§1, §4.11, the `GATE_REGISTERED` table, the Support stress-test's R2 power row and its seals row, Amendment 1's Ordering), it reads 2027-01-17T10:00Z.

**PROCEDURE §7.** Does not apply: there is no result. This moves the first instant at which a round may hold a live trade; it reads nothing.

**What stands unchanged:** every rule of §4; every other row of `GATE_REGISTERED` (`t4RegistrationSha`, `registryVersion`, `alphaTotal`, `maxLooks`, `power`, `maxChallengers`, `coolDownRounds`, `mcRuns`, `mcSeed`, `mcQuantile`, `fitVenue`); the regime seal (rows from 2026-11-01, until 2027-06-16, `REGIME_SEAL_UNTIL_MS`); the floors, the decision states of §6, the deviations of §8 and Amendment 1.
