# AOE-CONDITION-EVOLVE-W1 — pre-registration: diagnose and evolve. One serving condition's bench window is diagnosed, and at most three one-dial challengers are queued for the gate's forward windows

**Write-time clock (live `date -u`):** first written `2026-12-14T18:36:06Z` (epoch `1797273366`), before any round; amended `2026-12-14T19:23:52Z` (epoch `1797276232`) by review-1's rulings (§8), still before any round and before landing.

**Owner:** `AOE-CONDITION-EVOLVE-W1` (ARC-AOE-AUTOTUNE T8).

**Procedure:** `audits/PREREGISTRATION-PROCEDURE.md` §1–§9, with §4c, §4e and §4f.

**Gate:** `tests/unit/preregistration-support-stress-test.test.ts`.

**Pinned to its code by:** `tests/unit/condition-evolve.test.ts`, which checks `src/scripts/expectancy/evolve/evolve-spec.ts` `EVOLVE_REGISTERED` against the table below, constant for constant, and the frame read's sha256.

This is an internal decision module. It has no public surface and makes no served change. What it writes is a queue of challenger rows in `aoe_conditions` (migration 060); T12's nightly scores them on forward windows and T7's gate judges them. Every served switch stays Mr.1's.

This file carries methodology only: rules, constants and hashes. Each round's record (states, readings, pre-scores) goes to the private vault, never to this repository; the repository receives only the round's figure-free queue and frame map (ids and dials).

The module is `src/scripts/expectancy/evolve/`. It imports the following and copies none of them:
- T6's registry: `registry-trades.ts conditionRecsOfCoin` (the one trades function), `registry-lean.ts leanEval`/`readRecs`/`armOrder`, `registry-spec.ts` (the dial menu, `conditionOf`, `incumbentOf`, `sealOf`), `registry-db.ts writePlan`/`readChallengers`;
- T1's module (`expectancy.ts netE`) for every per-trade net R and every point E it compares;
- T4's settings (`bench-spec.ts REGISTERED`: B, seed, m, minNEff, minDays, slippage) and pass checks (`bench-pass.ts readPreflight`, `skeletonShaRefusal`, `skeletonFilesSha`);
- T5's served-pass re-run (`ceiling-inputs.ts servedAt`, `componentMask`; `ceiling-spec.ts COMPONENTS`, `REGIME_LABELS`);
- the estate's bootstrap (`regime-diag/engine.ts bootstrap`, `contrast`; `regime-challenge/paired-stats.ts pairedStat`; `dwr-cluster-edge.ts ciLowerNearestRank`; `regime-diag/rng.ts mulberry32`; `ads1/core.ts` ICC and Kish n_eff);
- T7's Holm step (`gate-round.ts holmSteps`) and its one-dial check (`dialsDiffering`).

The frame read it is bound by: T16's rebound BINANCE registry read, `bench-BINANCE.json` of run BINANCE-reg-1 on aoe-1, sha256 `8ac83abd7da05c8996d8f1718f78a686bc5c3e149bf1d7244c300bea9f767b9c` (`EVOLVE_REGISTERED.frameRead`). A round refuses any other frame text, and any skeleton whose per-coin files do not hash to the skeleton that read's own stamp names.

EXPECTANCY_STUDY: diagnose and evolve, round by round: one serving condition's net E in R per BINANCE gate cell on the bench, against its same-bracket random arm, its change over the last 182 UTC days and three readings (side, input, regime) at one-sided α 0.05 with Holm within each family; then at most three one-dial challengers pre-scored on the same bench and queued for the gate

BRACKET_MENU: S1@0.5h, S1@4h, S1@8h, S1@24h, S1@72h, S2@0.5h, S2@4h, S2@8h, S2@24h, S2@72h, S3@0.5h, S3@4h, S3@8h, S3@24h, S3@72h, S4@0.5h, S4@4h, S4@8h, S4@24h, S4@72h, S5@0.5h, S5@4h, S5@8h, S5@24h, S5@72h, S6@0.5h, S6@4h, S6@8h, S6@24h, S6@72h, S7@0.5h, S7@4h, S7@8h, S7@24h, S7@72h, S8@0.5h, S8@4h, S8@8h, S8@24h, S8@72h, S9@0.5h, S9@4h, S9@8h, S9@24h, S9@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h

FEE_TIER: taker · BINANCE

BASELINE: same-bracket random entry · match: coin, venue, entry day, side mix, bracket · seed: AOE-EXPECTANCY-BENCH-W1 · m: 9

FIT_VENUE: BINANCE · from 2020-01-01 (bench-spec.ts CORPUS_FROM_MS, T4's corpus start; the window ends at T_DIAG_END 2026-09-26T06:00Z) · check: BYBIT

Notes on the declaration lines:
- **The menu.** It is the whole of `brackets.ts BRACKET_MENU`: a gate cell's frame bracket may be any bracket T16 read. No challenger changes the bracket (§4.3: a shape or hold challenger is HELD).
- **The fee tier and the baseline.** They are T4's: taker fee plus `REGISTERED.slippagePct`, and the random arm `registry-trades.ts` draws on T4 §4.3's stream (seed `<seed>|<tf>|<bracket>`, m per real entry inside each stratum: UTC day, venue, coin, side).
- **The fit venue.** BINANCE only. The BYBIT check is T10's readout; this wave proposes nothing on it.

## 0. What is tested, in one paragraph

For each BINANCE gate cell (venue, timeframe, served side), the diagnoser reads its serving condition's bench window and returns a state. A DEGRADING or FAILING condition also gets three readings and an attribution. The generator then proposes one-dial challengers from the attributed dial. The fade and floor challengers are queueable; regime and bracket challengers are HELD and never queued. Each queueable challenger is pre-scored on the same bench through the registry's own trades function and eval. It must be READ and carry a point E above its parent's over the same UTC days. Survivors are ranked by LB(E − E_random), at most one per cell, and the top three (minus any still pending in the gate's queue) are queued. A round is recorded even when it queues nothing, and the record names why.

## 1. Ordering (PROCEDURE §1)

- This file and the module land on `origin/main` before the round's first bench read.
- At the time of writing, the module has run only on synthetic inputs: `evolve-self-test.ts` windows (one synthetic coin, its outcomes drawn from a fixed seed) and the fixture world of `tests/fixtures/condition-evolve/` (two synthetic coins, T6's registry bench run on them for a fixture frame). It has read no bench record of the real corpus.
- The round runs on aoe-1, at a landed SHA, twice, in fresh output dirs, in T14's container (`docker run --rm --cpus=2 --memory=3500m --memory-swap=3500m --oom-score-adj=1000 node:24`):
  `node --expose-gc --max-old-space-size=2100 --import tsx src/scripts/expectancy/evolve/evolve-run.ts round --round 1 --frame <T16's bench-BINANCE.json> --skeleton-run <T16's run> --out <dir>`.
- The heap cap comes from the memory projection in the vault evidence (the largest frame cell's file, T14's container terms, T12's measured peaks and host MemAvailable). A round without `--expose-gc` refuses before it reads anything (INDETERMINATE, exit 3), as the registry's lean eval refuses (`bench-pass.ts leanEvalRefusal`).
- Before each run, host MemAvailable (`/proc/meminfo`) is read and recorded in the vault evidence. Below the projection's reachable bound + 150 MiB, the run does not start (HALT).
- It prints one `EVOLVE_ROUND_VERDICT=RECORDED|INDETERMINATE` line, last, and exits 0 only on RECORDED, 3 otherwise. Anything thrown is INDETERMINATE, exit 3. The two runs' outputs must be byte-equal.
- The landed commit's timestamp and each run's `date -u` are recorded together in the vault round record.

## 2. Prior-examination disclosure (PROCEDURE §2)

| # | figure | class | where it lives |
|---|---|---|---|
| E1 | T16's frame file: its sha256, its stamp, its row count, each row's status, and its record, admitted and nRandom counts (totals, and the largest per timeframe and side) | cardinality — probed for the memory and disk plan. nRandom is the scored random-arm count (it leaves out path-ambiguous `both` trades), read only for the file-size projection. Its E, LB(E) and every other score field were not looked at, and the frame rule (§4.1) was fixed before any of them is read | vault, `audits/AOE-CONDITION-EVOLVE-W1-evidence.md` |
| E2 | T5's read: the component map rows of the 12h long cells | seen — not a test input (the input reading names a component from this round's own calls, §4.2) | vault, `audits/AOE-EXPECTANCY-CEILING-W1-results.md` |
| E3 | T12's run timings on aoe-1 (skeleton and bench pass wall times, disk) | operational — not an outcome | vault, T12's evidence |
| E4 | T4's bench read and T6's registry results (E, ΔE and bounds per cell) | not opened by this wave; the round reads its own replay of T16's records | vault |
| E5 | CH1's synthetic windows, the fixture world and the mutant table | not seen (synthetic coins and seeded outcomes, no corpus bar) | `tests/unit/condition-evolve.test.ts`; vault evidence |
| E6 | any live window (a trade entered after T_DIAG_END) | none is read: the generator refuses any record past T_DIAG_END (§3) | — |
| E7 | T16's skeleton, per (timeframe, side): its calls, strata, UTC days in each part, and calls and UTC days on each side of 57, 62, 67 and 72 | cardinality — probed for the support table (below) and the family sizes (§4.2) from each call's minute, side and confidence only; no outcome, label or score was read | vault, `audits/AOE-CONDITION-EVOLVE-W1-evidence.md` |

**Earlier studies on these calls:** T4 (the bench), T5 (the ceiling and its component map), T6 and T16 (the registry bench), T7 (the gate's rules). None diagnosed a serving condition or proposed a challenger; they are inherited context, not inputs to this design.

## 3. Corpus — the bench window, closed by T_DIAG_END (PROCEDURE §3)

- **The frame.** T16's rebound registry read: every READ incumbent row of BINANCE, by the file's sha256. Nothing else in it is a test input; it chooses the gate cells (§4.1) and is the parity target for every frame incumbent's own eval (§4.4).
- **The skeleton.** T16's rebound skeleton, read in place and never written: its sha must be the rebound `f69cc1b1…` (`bench-pass.ts skeletonShaRefusal`), and its per-coin files must hash to the skeleton the frame's stamp names.
- **The records.** Per gate cell, the serving incumbent and each queueable challenger of it, through `conditionRecsOfCoin` exactly as T6's bench simulated them: `endMs` = T_DIAG_END, the day pool over the skeleton's refusals, T4's m and seed. A record entered or exiting after T_DIAG_END refuses the round (INDETERMINATE, nothing queued), at both the diagnoser and the generator.
- **The window.** A serving condition's window is all its arm-0 records and its random arm, 2020-01-01 to T_DIAG_END. The late part is the last 182 UTC days ending on T_DIAG_END's UTC day; the early part is every day before them.
- **Coverage.** Every condition's records plus its drops by name must equal its admitted skeleton calls, as T6's merge requires; a gap refuses the round.
- **Labels and components.** For each arm-0 call of a serving incumbent, the served pass is re-run at its minute (`servedAt`). It must reproduce the skeleton's call, side and confidence, or the round refuses. Its regime slot is the call's label, and `componentMask` its decides-bits.

## 4. Methodology — the rules

### 4.1 The frame: one incumbent per gate cell

A BINANCE gate cell's incumbent is its registry incumbent at the frame bracket: the bracket whose incumbent has the highest LB(E) on T16's read, READ rows only. Ties go to point E, then to BRACKET_MENU order. A (timeframe, side) with no READ incumbent has no gate cell. `evolve-frame.ts cellIncumbentOf` is the one derivation: T10 projects each round's cells from it. A 1d incumbent's row is never READ (T6's `scoreOf` marks it NOT_IDENTIFIABLE), so 1d has no gate cell by construction, and the frame (E1) holds no 1d row at all.

### 4.2 The diagnoser

- **The engine.** Per UTC day, over the day's strata (UTC day, venue, coin, side) in key order: Σ n·mean(cell), Σ n, Σ n·mean(random), Σ n, with n the stratum's scored cell trades (T1's columns). A statistic is a function of those sums. Bounds come from a day-cluster bootstrap with T4's B and boot seed (`ceiling-pass.ts bootSeedOf(REGISTERED.seed)`), as nearest-rank percentiles, one-sided at α.
- **Subsets and their null.** A subset of a window's calls (a part, a confidence split, a label) takes, in each stratum, the first m·n_sub draws of the stratum's random stream. n_sub is the subset's arm-0 records there, `both` included. This is exactly the random arm a floor challenger draws, since a stream's draws do not depend on how many are taken. The complement takes the rest. So each subset is compared with the mix-matched null on its own rows, and the null's delta is zero by construction under equal distributions. A test whose subset scores nothing, has a stratum with no scored null, or is below T4's floors is UNREADABLE, named. A split with no arm-0 record on one side is UNDEFINED (below).
- **State.**
  1. UNDERPOWERED first: the late part or the early part below T4's floors (minDays UTC days, then ADS-1's n_eff ≥ minNEff).
  2. DEGRADING: UB(ΔE_late − ΔE_early) < 0, resampled inside each part. The record carries the bound.
  3. FAILING: not degrading, and UB(E) < 0 over the window.
  4. Otherwise STABLE.
- **Readings**, for DEGRADING or FAILING only, on the whole window, Holm within each family (`holmSteps`, at one-sided α 0.05):
  - payoff side (1 test): UB(ΔE) < 0 holds the side (dial sideRule). Otherwise UB(E) < 0 holds the bracket and fees (dials shape, hold).
  - input (4 tests, one per other FLOORS value f): LB(ΔE_{confidence ≥ f} − ΔE_{confidence < f}) > 0 holds the input (dial floor). The reading also names the COMPONENTS entry whose decides-bit covers the most losing calls (scored, net R < 0); ties go to COMPONENTS order. That name is descriptive, never a test.
  - regime (4 tests, one per label L): LB(ΔE_L − ΔE_rest) > 0 holds the regime (dial regime). A call with no label is in the rest. It is SEALED, every test named and none read, when `sealOf` seals a regime filter on the window: a row from 2026-11-01 while the clock is before 2027-06-16. The bench window ends 2026-09-26, so a bench round reads it.
  - An UNREADABLE test counts in its family's size and never holds. A split with no arm-0 record on one side (no call at a confidence on that side of f, or no call with label L, or none without it) is UNDEFINED: it is not a test, it is named, and it leaves its family. A family with no READ test is UNREADABLE.
  - Why UNDEFINED leaves and UNREADABLE stays: whether a side holds a record is a fact of the calls' confidence and label, known before any outcome (E7), so dropping it cannot depend on a result; the floors (n_eff needs the net R's ICC) can, so a test below them keeps its place.
  - On T16's skeleton (E7), the input family is 2 tests (67 and 72) on the 1m, 5m, 2h, 4h, 8h and 12h short cells, where no call sits below 62, and 4 on the other fourteen cells. The regime family's size is fixed by the same rule at the round, because labels come from the served pass re-run at each call, not from the skeleton.
- **Attribution.** The first reading that holds, in the order side, input, regime, bracket.

### 4.3 The generator

- **Proposals.** From the dial the attribution names, one dial from the cell's serving condition (the gate's R1):
  - side → the other SIDE_RULES value (fade);
  - input → each other FLOORS value.
  Both are queueable. Each proposal is asserted to differ from its parent in exactly that DIAL_ORDER key, with the same scope; any other shape refuses the round.
- **HELD**, recorded with the reason, never pre-scored, never queued:
  - regime: sealed until 2027-06-16, and the bench skeleton carries no served label;
  - shape or hold: a winner would return a bracket to callers (an Extra gate).
- **Pre-score.** Each queueable challenger is run through the registry's bench replay: `conditionRecsOfCoin`, then `leanEval`. Its arm-0 E is `netE` over its arm-0 trades in canonical order. Its parent's E is `netE` over the parent's arm-0 trades entered on the challenger's first through last UTC day.
- **Screen.** The pre-score is READ (T4's floors met), and its E is strictly above its parent's over the same UTC days (the gate's R5 comparison).
- **Rank.** By the pre-score's LB(E − E_random), its own same-bracket random arm (T4's α 0.025, the bench row's own bound). Ties go by condition_id. At most one per cell, then the top `maxQueued` minus the challengers pending in the gate's queue (none in round 1).
- **Dispositions.** Every proposal is recorded QUEUED, SCREENED_OUT (with the screen or rank that removed it) or HELD (with its reason).
- **The queue.** Its rows carry `first_run_id` = the round's run id, zero-padded (`evolve-r0001`), so a later round sorts after an earlier one in the gate's queue order.

### 4.4 Parity before any ranking

Before anything is ranked, each frame incumbent's eval row from this round's records must equal its row in the frame, field for field. The row is assembled as T6's bench merge assembles it and compared through JSON. Any mismatch refuses the round: INDETERMINATE, nothing queued. This binds the round's simulation to T16's, at the round's HEAD.

### 4.5 The queue into aoe_conditions

`evolve-queue.ts` runs inside the app container at the landed SHA, as the app's role. In one `writePlan` call it writes each queued challenger's parent incumbent first (built by `incumbentOf`, as T12's nightly builds it), then the challengers. Every row carries the round's run id as first_run_id. The checks that follow are:
- the rows with that run id are exactly the queued challengers and their distinct parents;
- `readChallengers` rebuilds each one (its hash check);
- the same plan again writes 0.

The undo, before T12's first WRITE night only, is by the owner role: in one transaction, assert `current_database()`, disable `aoe_conditions_insert_only`, delete the rows with this run id, then re-enable it.

### 4.6 Determinism and the token

- The round's outputs are a function of its inputs' bytes and HEAD. Cells are processed in cell-key order, pre-scores by condition id, and each day's sums in stratum-key order. A stratum's mean is T1's distribution mean: Σ value · (count/n) over its distinct values in ascending order, so two equal distributions give the same mean bit for bit, and ΔE is exactly 0 when the cell's and the null's are equal. No clock value or path is written. Two runs are byte-equal.
- `EVOLVE_ROUND_VERDICT=RECORDED|INDETERMINATE`, exit 0 | 3.
- RECORDED with 0 queued must name why. One that names nothing is INDETERMINATE.
- Its two-way self-test (`evolve-run.ts self-test`, `EVOLVE_SELFTEST=PASS|FAIL`) runs three synthetic rounds (one queues, one records an empty round with its reason, one refuses a pre-score past T_DIAG_END), the empty-round guard and the frame's tie order. It is proven able to fail by seams that break each.

## EVOLVE_REGISTERED

| constant | value | source |
|---|---|---|
| alpha | 0.05 (one-sided α 0.05: the state test, FAILING's bound and every reading family) | ruled 2026-12-15 |
| degradeDays | 182 UTC days, ending on T_DIAG_END's UTC day | ruled 2026-12-15 |
| windowEndMs | T_DIAG_END (`bench-spec.ts`), 2026-09-26T06:00:00Z | T4 |
| fitVenue | BINANCE (`GATE_REGISTERED.fitVenue`) | T7 |
| maxQueued | 3 (`GATE_REGISTERED.maxChallengers`) | T7 |
| families | at most: side 1, input 4, regime 4 (an UNDEFINED split leaves its family, §4.2) | ruled 2026-12-15; review-1 F2 |
| frameRead | `bench-BINANCE.json` (T16, BINANCE-reg-1), sha256 `8ac83abd7da05c8996d8f1718f78a686bc5c3e149bf1d7244c300bea9f767b9c` | T16 |

T4's B, seed, m, minNEff, minDays and slippage are read from `REGISTERED`, never restated.

## Support stress-test

| check | evaluation point | support / cardinality fact (probed live) | verdict |
|---|---|---|---|
| the frame rule (§4.1) | the highest LB(E) among a (tf, side)'s READ incumbent rows | READ rows exist per (tf, side) on the frame; probe: the row statuses of `bench-BINANCE.json` (E1; counts in the vault) | inside — a (tf, side) without one has no cell, by rule |
| UNDERPOWERED (§4.2) | T4's minDays and minNEff, on the early part and the late part | probe (E7): the UTC days each (timeframe, side)'s calls occupy before and inside the last 182 days, from T16's skeleton alone (`ssh aoe-1 python3 - < probe_card.py`, the script verbatim in the vault evidence; minute, side and confidence of each call only) | inside — all 20 cells occupy at least minDays UTC days in both parts; minNEff needs the net R's ICC, so a part below it is UNDERPOWERED at the round, named |
| DEGRADING (§4.2) | UB(ΔE_late − ΔE_early) against 0 | ΔE takes both signs per cell on the bench (a READ row is PASS or FAIL); the change is a difference of two such values | inside |
| FAILING, the bracket reading (§4.2) | UB(E) against 0 | E is net R per trade after fees, both signs attainable at every bracket | inside |
| the side reading (§4.2) | UB(ΔE) against 0 | the same-bracket random arm is drawn in every stratum the cell scores in (a READ row has a null in each) | inside |
| the input reading (§4.2) | LB(ΔE_hi − ΔE_lo) against 0, at each of the four other FLOORS values | probe (E7, the same command): calls and UTC days on each side of 57, 62, 67 and 72 per (timeframe, side) | inside at all four floors on 14 cells. 1m, 5m, 2h, 4h, 8h and 12h short: 57 and 62 outside (no call below either) → UNDEFINED, out of the family (family 2, §4.2); 67 and 72 inside. 1m short at 72: floor — its upper side spans fewer than minDays UTC days → UNREADABLE, named, in the family |
| the regime reading (§4.2) | LB(ΔE_L − ΔE_rest) against 0, per label | the label comes from the served pass re-run at each call; the skeleton holds none, so label occupancy is counted at the round, before any test is read | inside where L and the rest are occupied — outside → UNDEFINED (named), out of the family; below the floors → UNREADABLE (named), in it |
| the screen (§4.3) | the challenger's E against its parent's, over the challenger's first..last UTC day | both are netE over arm-0 trades of the same days; a floor challenger's trades are a subset of its parent's (pinned by test) | inside |
| the rank (§4.3) | LB(ΔE) of each screened challenger | a READ pre-score carries a finite bound by construction | inside |

## Identifiability (PROCEDURE §4c)

NO_RATE_FLOOR_DECLARED - every check is a bootstrap bound of E or of E − E_random in R per trade against 0, or a difference of two such values against 0. None is a floor in pp on a rate or an edge, so the side-mix bound 2m has no arm to constrain. Each gate cell is one served side, and its null is the mix-matched same-bracket random arm on the same rows. A subset's null is its own prefix of that stream, so the comparator's delta is zero by construction. A 1d cell, whose ΔE is 0 by construction, has no READ row and so no gate cell (§4.1).

## 4b. Discriminating power (PROCEDURE §4b)

Not applicable. No reading is compared with a known-true reference arm: every check is a bound against 0. The self-test's synthetic rounds exercise the module's logic; they are not a power calculation.

## 4d. Served-rule studies (PROCEDURE §4d)

Not applicable. This module reads the served pass only to label calls and name a component (T5's functions, imported), and it changes no served rule.

## 5. Floors and power (PROCEDURE §5)

T4's floors apply to every part, subset and pre-score: minDays UTC days, then ADS-1's day-clustered n_eff ≥ minNEff. Below them a part is UNDERPOWERED, a test UNREADABLE, and a pre-score not READ, each named. This module does not size power for the forward windows: that is T7's R2, at each look.

## 6. Decision rule (PROCEDURE §6)

- A round is RECORDED when its inputs bind (§3) and every frame incumbent's eval equals its frame row (§4.4). The queue is the generator's output (§4.3), possibly empty with its reason.
- A round is INDETERMINATE, with nothing queued, when any of these hold:
  - an input fails its sha;
  - the served pass does not reproduce a skeleton call;
  - coverage fails;
  - a record reads past T_DIAG_END;
  - parity fails;
  - a proposal is not one dial from its parent;
  - a proposal lacks its pre-score;
  - more challengers are pending than the gate takes a round;
  - anything throws.
- No diagnosis is a promotion. A queued challenger earns nothing until the gate judges its forward window.

## 7. The post-result respecification test (PROCEDURE §7)

A change to any rule above, after a round's record has been read, is a new registration. It applies only to bench rounds not yet run, or to forward data nobody has seen. Round 1's record stands as recorded.

## 8. Deviations (PROCEDURE §8)

Rulings bound before landing (lead, 2026-12-15; `Prompt/AOE-CONDITION-EVOLVE-W1.md`):
- Q1 → A: parents are inserted with the challengers (§4.5).
- Q2 → A: the registry's primitives are imported, never copied, and parity is required before ranking (§4.4).
- The gap calls: α, FAILING's bound, the late window, the order of the state tests, and the subset null.

Rulings bound after review-1 and before landing (lead, 2026-12-15; `Prompt/AOE-CONDITION-EVOLVE-W1.md`), applied before any bench record was read:
- F1 (memory): the round refuses without `--expose-gc`, and §1's command carries the heap cap from the vault projection.
- F2 (support): the probed skeleton cardinalities (E7) restate the UNDERPOWERED and input rows; an empty side is UNDEFINED and leaves its family (§4.2).
- F3 (exact zero): strata are summed in key order, and a stratum's mean is T1's distribution mean (§4.6).

## 9. Owner, the rounds, and the inheritors (PROCEDURE §9)

- **Owner:** AOE-CONDITION-EVOLVE-W1. Round 1 is this wave's CH2. Its record is vault `audits/AOE-CONDITION-EVOLVE-W1-round-1.md`; its queue is `evolve-rounds.ts`.
- **Inheritors:**
  - T10 runs diagnose → challenge weekly and builds the gate's cells from `cellIncumbentOf`. A live diagnosis is recorded and never feeds the generator (§3).
  - T12's nightly scores the queued challengers from the table.
  - T7's gate judges at most three a round.

## Amendment 1 — 2026-12-17, before any live window is read: the live diagnosis is a projection of the stored score row (AOE-LIVE-LOOP-W1)

**Write-time clock (live `date -u`):** `2026-12-17T15:10:15Z` (epoch `1797520215`).

**Ordering.** Before any live window is read: none can exist before 2027-01-24T10:15Z (T7's `GATE_REGISTERED.liveSealUntilMs`). Round 1 is recorded and stands as recorded. The body is unchanged: the first 25,872 bytes of this file (sha256 `340ab270a9c8673cb3996ba7ba25d97cf10aa2ff0cc675b7a0bf060dce53388f`) are as landed at commit `e530084de921b6ee5cdbad7e9a9280bdbea558ca`.

**Reason.** §9 gives T10 a weekly "diagnose → challenge" and says a live diagnosis is recorded and never feeds the generator. It does not say how the live diagnosis is read. This amendment says it. It changes no rule, constant or statistic of §4, and no bench round. PROCEDURE §7 does not apply: no live result exists.

**The live diagnosis** (`src/scripts/expectancy/loop/loop-cells.ts diagnoseOf`). For each gate cell and each BYBIT check cell, T10 reads the score row the nightly stored for the cell's serving condition, and computes nothing of its own:

- A row that is not READ gives that row's status, its power multiple and its reason. The state is NOT_READ.
- A READ row with UB(E) < 0 is FAILING. Its payoff reading is the side when UB(E − E_random) < 0, else the bracket and fees.
- Any other READ row is STABLE.
- The bounds are the row's own, at T4's α 0.025 one-sided. They are not §4.2's bounds at α 0.05, so a live FAILING needs more evidence than a bench one.
- DEGRADING is NOT_READABLE until the row's window holds 202 UTC days: `degradeDays` (182) for the late part and T4's `minDays` (20) for the early part. That is 2027-06-24 at the earliest. From then on the record says READABLE, and T10 still does not run the test: how it would run on a live window is not registered.
- The input and regime readings of §4.2 are not made on a live window.

**The challenge state** (`challengeOf`). T10 never runs a T8 round. A round is deterministic on a fixed bench, so it can say something new only when its inputs change:

- DUE: a gate cell no longer serves its frame incumbent, so the next round needs the new parent.
- EMPTY: no challenger is left that the next round could queue.
- UNCHANGED: otherwise.

**What stands unchanged:** §3's corpus (the generator refuses any record past T_DIAG_END), §4's diagnoser, generator, parity check and queue, and round 1's record. A live diagnosis never reaches the generator.

## Note 2026-12-20 — the live seal is 2027-01-17T10:00:00Z (AOE-LIVE-SEAL-LIFT-W1)

**Write-time clock (live `date -u`):** `2026-12-20T11:52:28Z` (epoch `1797767548`). The first 28,420 bytes of this file (sha256 `93a2753f50a41e8591150b74861f55b204a9cd8ef346114a3f7f6e1d0b7bafa7`) are as landed at commit `45e8080cf2aca8faa0bcf274e611f86b55da38f1`.

Amendment 1's Ordering holds with 2027-01-17T10:00:00Z in place of 2027-01-24T10:15Z: no live window can exist, and none is read, before T7's `GATE_REGISTERED.liveSealUntilMs`, which T7's Amendment 2 (`audits/aoe-condition-gate-preregistration-2026-12-06.md`, Mr.1's ruling of 2026-12-20) moves to that instant. Nothing else changes: `EVOLVE_REGISTERED`, §3's corpus, §4, round 1's record and Amendment 1's live diagnosis stand as written.
