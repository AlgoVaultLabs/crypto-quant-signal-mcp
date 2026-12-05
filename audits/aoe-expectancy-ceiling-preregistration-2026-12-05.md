# AOE-EXPECTANCY-CEILING-W1 — pre-registration: the answer-key ceiling of the served get_trade_call, per cell T4 read on the Binance replay bench

**Write-time clock (live `date -u`):** first written `2026-12-05T06:48:18Z` (epoch `1796453298`), before any ceiling reading.
**Owner:** `AOE-EXPECTANCY-CEILING-W1` (ARC-AOE-AUTOTUNE T5) · **Procedure:** `audits/PREREGISTRATION-PROCEDURE.md` §1–§9, with §4c, §4d, §4e and §4f · **Gate:** `tests/unit/preregistration-support-stress-test.test.ts` · **Pinned to its code by:** `tests/unit/expectancy-ceiling.test.ts` (the verdict rows, the condition family, the component dials, the split and the pinned hashes below are checked against `src/scripts/expectancy/ceiling/`).

Internal research: no public surface, no serving or scoring change, no edge claim. This file carries methodology only: design constants, cardinalities and hashes. Every reading — every E, ΔE, bound, verdict count and component reading — goes to the private vault (`audits/AOE-EXPECTANCY-CEILING-W1-results.md`) and never to this repository. The ceiling is `src/scripts/expectancy/ceiling/`. It imports T4's bench (`src/scripts/expectancy/bench/`), T1's module (`src/scripts/expectancy/expectancy.ts`), T3's one input derivation (`deriveRawDecisionInputs`, `src/lib/scorer-input-codes.ts`), the served scorer and the verdict-rule registry, and copies none of them. Every number it uses that is not imported is declared in `src/scripts/expectancy/ceiling/ceiling-spec.ts`, whose `CEILING_REGISTERED` block binds T4's `REGISTERED` by its registrationSha.

SERVED_RULE_STUDY: `src/tools/get-trade-call.ts` · `VERDICT_RULE_VERSION = 2` · variant M, the version the registry resolves for the bench; where the committed VERDICT_RULE_ASSIGNMENT serves the F fade (3m, 15m, 30m and 1h on a trending label) the registry stamps the row's version 3 · rule_config_id `6964b0691143f6988e05b628dbade54755d06a0d86ca8875453c300156f27d3a` under the served flags

EXPECTANCY_STUDY: the answer-key ceiling of the served get_trade_call per timeframe × side × bracket that T4 read on Binance USDⓈ-M — the CEILING, NO_LAG and SERVED keys' net E in R against the same-bracket random entry, fit on entries before 2024-01-01, read on entries from 2024-01-01 to T_DIAG_END

BRACKET_MENU: S1@0.5h, S1@4h, S1@8h, S1@24h, S1@72h, S2@0.5h, S2@4h, S2@8h, S2@24h, S2@72h, S3@0.5h, S3@4h, S3@8h, S3@24h, S3@72h, S4@0.5h, S4@4h, S4@8h, S4@24h, S4@72h, S5@0.5h, S5@4h, S5@8h, S5@24h, S5@72h, S6@0.5h, S6@4h, S6@8h, S6@24h, S6@72h, S7@0.5h, S7@4h, S7@8h, S7@24h, S7@72h, S8@0.5h, S8@4h, S8@8h, S8@24h, S8@72h, S9@0.5h, S9@4h, S9@8h, S9@24h, S9@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h

FEE_TIER: taker · BINANCE, BYBIT

BASELINE: same-bracket random entry · match: coin, venue, entry day, side mix, bracket, timeframe grid · seed: AOE-EXPECTANCY-BENCH-W1 · m: 9

FIT_VENUE: BINANCE · from 2020-01-01 · check: BYBIT, OKX, BITGET

The menu, the fee tier, the baseline, its seed and m are T4's (`audits/aoe-expectancy-bench-preregistration-2026-12-05.md`), unchanged: the ceiling reads only cells T4 read, on T4's trades and T4's random arm. The slippage assumption is T4's §4.4 (0.05 % of notional over the round trip, every venue), taken from `REGISTERED.slippagePct`.

## 0. What is tested, in one paragraph

T4 read the served call's net E per cell (timeframe × side × bracket) on the Binance replay bench. This study asks, per BINANCE cell T4 read (status PASS or FAIL): could any condition on the inputs T3 captures — RSI, EMA spread, funding per hour, OI change, Hurst, σ and the regime label — reach §4f's claim (LB(E) > 0 and LB(E − E_random) > 0) after fees? Three keys answer it (PROCEDURE §4d). `CEILING` keeps the calls that ended on their side in hindsight: if even they cannot beat the baseline there is nothing to find (`NO_ROOM`). `NO_LAG` runs a fixed condition family on the inputs seen on a centred window: if no condition wins, the inputs lack it (`INPUTS`). `SERVED` runs the same family on the inputs as the served path built them: if NO_LAG wins and SERVED fails, the inputs carry it only with look-ahead (`LAG`). A SERVED win counts as `ROOM` only when the frozen condition also wins on BYBIT. Conditions are chosen on the fit block (entries before 2024-01-01) and read once on the held-out block. A component map then says, per scorer component that decides a call's side, whether its calls work, are broken, or are too few to tell.

## 1. Ordering (PROCEDURE §1)

- This file and the ceiling land on `origin/main` before any ceiling reading. At the time of writing no key reading, condition reading, cut point or input value of a corpus call has been computed by the ceiling. The ceiling has run only on synthetic coins (`tests/fixtures/expectancy-ceiling/synthetic-coin.ts`, §2 C8), which carry no corpus bar.
- Before landing, the author computed cardinalities only (§2 C5) and read T4's results (§2 C1).
- The read (CH3) runs on the Mac at the landed SHA, in one fresh run directory `RUN` under `~/.cache/algovault/expectancy-ceiling/`, with the same `--jobs N` on every stage (N is operational: it shards the work and changes no byte of any output):

  1. `npx tsx src/scripts/expectancy/bench/bench-run.ts skeleton --jobs N --run RUN` — T4's skeleton pass at HEAD; the read refuses unless it hashes to `REGISTERED.skeletonSha`.
  2. `npx tsx src/scripts/expectancy/ceiling/ceiling-run.ts fit --jobs N --run RUN` — the fit block: cut points, every condition's reading, the chosen condition per cell and key, frozen to `RUN/ceiling-fit/fit.json`.
  3. `npx tsx src/scripts/expectancy/ceiling/ceiling-run.ts heldout --jobs N --run RUN` — the held-out block, under a plan that names the fit output by sha256.
  4. Only if step 3 reports a SERVED win: `bench-run.ts skeleton --venue BYBIT --jobs N --run RUN/check-BYBIT`, then `bench-run.ts cells --venue BYBIT --jobs N --run RUN/check-BYBIT` (T4's own BYBIT passes).
  5. `npx tsx src/scripts/expectancy/ceiling/ceiling-run.ts check --jobs N --run RUN` — the verdict per cell; it reads BYBIT only for the cells whose SERVED key won, under a plan that names the held-out output by sha256.
  6. `npx tsx src/scripts/expectancy/ceiling/ceiling-run.ts render --run RUN --out <vault>/audits/AOE-EXPECTANCY-CEILING-W1-results.md` — formatting only; it refuses unless the three outputs chain by sha256.

- Every stage prints one `EXPECTANCY_CEILING_VERDICT=READ|INDETERMINATE` line, exit 0 only on READ with at least one cell carrying a verdict, else 3. A stage refuses with INDETERMINATE (exit 3) and reads no outcome when:
  - T4's live `REGISTERED` does not hash to `CEILING_REGISTERED.t4RegistrationSha` (`ceiling-pass.ts bindRefusal`);
  - HEAD is not an ancestor of `origin/main`, or the tracked tree is dirty (`bench-pass.ts readPreflight`);
  - T4's read output for the venue is missing, differs from its pinned sha256 (§3), names another venue or another registrationSha, or — on BINANCE — its UNDERPOWERED cells differ from `REGISTERED.underpowered` either way (`ceiling-pass.ts t4CellsOf`);
  - an argument sets a study setting (`bench-pass.ts settingsOf`), or a pass input differs from its stamp (`beginPass`, `beginShard`);
  - the plan names a cell T4 did not read on that venue;
  - an earlier stage's output is missing, or its stamp or sha256 differs from the plan that names it;
  - a cell's call records plus its named drops do not account for every block call of its (timeframe, side);
  - a call's served pass is not the skeleton's call, or a NO_LAG bar falls after the block's end (`ceiling-inputs.ts callVector`).

## 2. Prior-examination disclosure (PROCEDURE §2)

**What the author saw before landing.**

| # | figure | class | where it lives |
|---|---|---|---|
| C1 | T4's read of these cells on BINANCE and BYBIT: every cell's status, E, ΔE and bounds | seen — not a test input (it names which cells are read, design item 1; no T4 figure enters a key, a cut point or a selection) | vault, T4's results |
| C2 | the scorer predictive-ceiling verdict (2026-09-22), `audits/scorer-predictive-ceiling-preregistration-2026-09-21.md` | seen — not a test input | its registration and vault results |
| C3 | the ADS-1 scorecard, `audits/ads1-scorecard-preregistration-2026-09-27.md` | seen — not a test input | vault |
| C4 | T4's set-aside first ρ̂ (bench registration §2 D9): random-entry outcomes after T_DIAG_END, within-day correlation only | seen — not a test input | vault, T4's evidence |
| C5 | per (timeframe, side) of the cells T4 read: the skeleton's calls and UTC days in the fit block and the held-out block, and the held-out calls the look-ahead rule excludes; T4's status counts per venue and its read cells per timeframe (calls and statuses only: no input value, no outcome) | cardinality | vault evidence (CH2) |
| C6 | the served-path facts §4 rests on, read from the code: the served Hurst is null on the bench (§4.5), funding exactly 0 is the no-rate value, OI is absent before the metrics archive starts | not seen (code facts, no corpus figure) | `src/tools/get-trade-call.ts`, `src/lib/indicators.ts`, `src/scripts/expectancy/bench/` |
| C7 | the verdict-rule registry's rule_config_id under the served flags | not seen (a hash) | the declaration line above |
| C8 | CH1's fixture runs: the whole ceiling, fit to render, on two synthetic coins | not seen (no corpus bar) | `tests/unit/expectancy-ceiling.test.ts` |

**Earlier studies that read these bars, or the get_trade_call scorer on them:** every registration T4 lists in its §2, and T4 itself (`audits/aoe-expectancy-bench-preregistration-2026-12-05.md`, the bench and its read). None of them conditioned a served call's net E per bracket on its inputs against a same-bracket random entry; their results are inherited context, not inputs to this design.

## 3. Corpus — T4's, by reference (PROCEDURE §3)

- **The corpus is T4's**, unchanged: Binance USDⓈ-M perpetuals, the panel and pairs files T4 pinned (BINANCE panel `6cfd462838e6bfbc8920dbae0f2aa1489a6df8352c673ba33074f644e47267d5`, pairs `962051ebc7f27bfe000bfecdfefa77d9a5130e6a84b9474671ab08ea4d8c6f85`; BYBIT panel `27f17b6730a10a40c511eee4553acfa04b5c5acefbf7b71d65c651a8a9443bd4`, pairs `6b7a7d854d91cea83c27220dc64c5783772259b39bf7008f469169c92ee647ed`), the decision-time grid of T4 §3, the realized skeleton `95f9a755ac9bf7800fab701546e769bb7be1b26f4ad8fc4c019dd2b788a6f12c`, entries from 2020-01-01T00:00Z, holds ending ≤ T_DIAG_END = 2026-09-26T06:00Z. All of it is bound through T4's registrationSha `58877a4939fd220f0e4ce80d29d2790ae288671ad49c7c098eb3cda6cccb1157`.
- **The cells** come from T4's read outputs, pinned by sha256 (`CEILING_REGISTERED.t4Reads`, under the bench cache root): BINANCE `read-r2-BINANCE-20261205.json` `0b0d3ce10728094b67a68d3088c54e3f2c3e21b2c7b0c2dfab0f3ab42036510d`; BYBIT `read-r2-BYBIT-20261205.json` `f8ada5eee7312c5878cd08ee07cea7c608205019967a0605adfc8cb4e695380e`. A cell T4 read is one whose status there is PASS or FAIL.
- **The split** (`SPLIT_MS`): the fit block is every call entered before 2024-01-01T00:00Z. The held-out block is every call entered from 2024-01-01T00:00Z whose hold ends ≤ T_DIAG_END (T4's corpus rule) and whose every look-ahead bar is ≤ T_DIAG_END: a held-out call with t + the largest NO_LAG shift of its timeframe (§4.3) > T_DIAG_END is excluded and counted per (timeframe, side). No price after T_DIAG_END is read.
- **Coverage** travels with two denominators per cell and block: the block's calls of the cell's (timeframe, side), and T4's call records for the bracket; every drop is counted by T4's name, never filled.

## 4. Methodology

### 4.1 Cells (design item 1)

Every BINANCE cell T4 read. T4's UNDERPOWERED cells are listed by name in the readout and not read: no trade, no random entry and no input of theirs is simulated. T4's INDETERMINATE cells are listed by name with T4's cause and not read.

### 4.2 The trade and the random arm

Each call record is T4's (`bench-read.ts readOfCoin`): entry at t's price, first passage on 1m bars over the bracket's hold, taker fees, T4's slippage, funding over the hold. The random arm is T4's §4.3 stream, keyed by (seed, timeframe, bracket, stratum). For any subset of a cell's calls, the random arm is the first m · n_sub(s) accepted draws of each stratum s's registered stream, n_sub(s) being the subset's calls in s; a stratum the subset leaves empty leaves both arms. The per-stratum match of T1's `versusBaseline` therefore holds on every subset, by construction.

### 4.3 The keys (design item 3)

- **CEILING** — keep a call iff the 1m close at entry + its hold is strictly on its side of the entry price (the last 1m close before t, `bench-sim.ts entryPrice`). One fixed rule; nothing is selected. Its random arm is the same-bracket random entry, unfiltered.
- **SERVED** — the condition family (§4.4) on the inputs as the served path built them at t (T4 §4.1), through T3's one derivation (`deriveRawDecisionInputs`).
- **NO_LAG** — the same family on each input recomputed on a window centred on the call: the served input evaluated at bar t + ⌊L/2⌋ of the call's timeframe, where L is that input's served lookback, imported, never copied. An input with no lookback keeps its served value.

| slot | input | served lookback L (source) | NO_LAG shift ⌊L/2⌋ |
|---|---|---|---|
| 1 | RSI | 15 bars (`RAW_MIN_BARS.rsi`) | 7 bars |
| 2 | EMA spread | 21 bars (`RAW_MIN_BARS.emaSlow`) | 10 bars |
| 3 | funding per hour | none: the last settled rate | 0 |
| 4 | OI change | 24 h (`DEFAULT_OI_WINDOW_MS`), in whole bars of the timeframe | 720 bars at 1m, 240 at 3m, 144 at 5m, 48 at 15m, 24 at 30m, 12 at 1h, 6 at 2h, 3 at 4h, 1 at 8h and 12h, 0 at 1d |
| 5 | Hurst | 100 bars (`RAW_MIN_BARS.hurst`) | 50 bars |
| 6 | σ (ATRP) | 21 bars (`RAW_MIN_BARS.atrp`) | 10 bars |
| 7 | regime label | 100 bars (`TRADE_CALL_CANDLE_COUNT`) | 50 bars |

The largest shift, the held-out look-ahead (`maxLookAheadMs`): 12 h at 1m, 3m and 5m; 12.5 h at 15m; 25 h at 30m; 50 h at 1h; 100 h at 2h; 200 h at 4h; 400 h at 8h; 600 h at 12h; 1200 h at 1d.

### 4.4 The condition family (design item 4), fixed before any read

23 conditions, in this order (ties in the selection break by it; `CEILING_REGISTERED.family`): `all`; `rsi:T1`, `rsi:T2`, `rsi:T3`; `ema_spread:T1`–`T3`; `funding_per_hour:T1`–`T3`; `oi_change:T1`–`T3`; `hurst:T1`–`T3`; `sigma:T1`–`T3`; `regime:TRENDING_UP`, `regime:TRENDING_DOWN`, `regime:RANGING`, `regime:VOLATILE`.

- **Terciles.** Per cell and per key, from that cell's fit-block call records under that key, over the non-missing values only: c1 is the ⌈n/3⌉-th and c2 the ⌈2n/3⌉-th order statistic; T1 is x ≤ c1, T2 is c1 < x ≤ c2, T3 is x > c2 (`ceiling-read.ts cutPointsOf`, `tercileOf`). The held-out block and the check venue use these cut points, frozen.
- **The regime label**: one condition per value of the served label (SERVED) or of the label at the centred bar (NO_LAG).
- **Excluded by name**: rule_config_id, one registry config on the whole bench, so a constant (`CEILING_REGISTERED.excluded`).

### 4.5 Missing inputs

A call whose input is missing on the served path is excluded from every condition on that input and counted per slot; it is never counted as 0. Missing means: a null from T3's derivation (too few bars, no open interest within the hour or before the metrics archive starts on 2020-09-01, no prior OI snapshot, a non-finite value); funding per hour exactly 0, the value the served path stores when the venue gave no rate (T6 treats it as possibly missing); a regime label outside the four values. **The served Hurst is null on the bench:** the served window holds the bars opening in (t − 100·I, t] (`TRADE_CALL_CANDLE_COUNT`) and the closed basis drops the bar in progress, so `hurstExponent` gets at most 99 closes, below its 100-bar window; slot 5 is missing on every call under both keys, the `hurst:T*` conditions hold no call, and the two Hurst components never decide a call. They are reported by name as too little data, never as broken (§8). This is not a bench artifact: the live Binance and Bybit window is the same 99 closes, so hurst reads too little data on the live path as well (§8.2).

### 4.6 Selection (design item 5)

On the fit block, per cell and per family key, every condition is read by `versusBaseline`; among those that meet both floors (T1's verdict PASS or FAIL, not INDETERMINATE), the one with the highest LB(E) is chosen; ties break by family order. Cut points and the chosen condition are frozen into the held-out plan before the held-out read. No condition meeting the floors → the key has no condition and reads too little data, named. Nothing is selected on the held-out block or the check venue.

### 4.7 Readings: held-out only, per key (design item 6)

Each key's frozen subset on the held-out block is read once by `versusBaseline` (one-sided α = 0.025, clustered by UTC day of entry, B = 2000, T4's bootstrap seed, both floors):

- `wins` — T1's PASS: LB(E) > 0 and LB(ΔE) > 0;
- `fails` — a powered negative: the one-sided 97.5 % upper bound of E, or of ΔE, is below 0;
- `too little data` — anything else, named: under a floor, not identifiable, no condition, or no bound decides.

### 4.8 The check venue (design item 8)

For each cell whose SERVED key wins on BINANCE, the frozen condition (Binance's choice, Binance's cut points) is read once on BYBIT's held-out block of the same cell, on T4's BYBIT passes, if T4 read that BYBIT cell. No BYBIT cell → `UNREPLICATED (no BYBIT cell)`. OKX and BITGET: INDETERMINATE by name (T4 R0: no source reaches the corpus window). No other cell reads BYBIT.

### 4.9 Multiplicity (design item 9)

K per key is the number of cells whose key was read at both floors. The readout prints K and K·α beside every count: at K readings at one-sided α, about K·α wins are expected under no edge anywhere. ROOM requires the check; no other correction.

### 4.10 Provenance and the token (design items 11, 12)

One settings source: `CEILING_REGISTERED`, which binds T4's `REGISTERED` by its registrationSha, so m, seed, B, the floors, the slippage and the windows are T4's. One stamp per stage — T4's read stamp plus the ceiling registration's sha256, the stage, T4's read output sha256 and the plan's sha256 — and a clean tracked tree. Outputs go only under `~/.cache/algovault/expectancy-ceiling/` and to the vault. The token `EXPECTANCY_CEILING_VERDICT=READ|INDETERMINATE` carries the count per verdict and K·α; its two-way self-test is `ceiling-run.ts self-test` (`EXPECTANCY_CEILING_SELFTEST=PASS|FAIL`), and CH1's mutants prove it can fail (vault evidence).

## Answer-key ceiling (PROCEDURE §4d)

| key | role | construction | reading if it fails |
|---|---|---|---|
| `CEILING` | CEILING | keep a call iff the 1m close at entry + its hold is strictly on its side of the entry price; one fixed rule, nothing selected; read on the held-out block against the unfiltered same-bracket random entry | `NO_ROOM`: even the calls that ended on their side in hindsight do not beat the random entry after fees, so there is nothing to find on this cell and the dial search ends |
| `NO_LAG` | NO_LAG | the family's condition chosen on the fit block, on each input recomputed at bar t + ⌊L/2⌋ (§4.3), cut points from the fit block, read once on the held-out block | `INPUTS` (when SERVED does not win): no condition on the inputs, even seen centred, beats the random entry, so the defect is in the inputs |
| `SERVED` | SERVED | the family's condition chosen on the fit block, on the inputs as the served path built them at t, read once on the held-out block; a win is checked on BYBIT | `LAG` (when NO_LAG wins): the inputs carry the answer only with look-ahead, and the live inputs reach it too late |

The three diagnoses are `NO_ROOM` (CEILING fails), `INPUTS` (NO_LAG fails while SERVED does not win) and `LAG` (NO_LAG wins and SERVED fails; flagged `look-ahead within hold` when the frozen NO_LAG condition's shift is above 0, since such a shift reaches into the hold (any shift > 0 overlaps [t, t + hold])). The charter's `ROOM` is a SERVED win that also wins on BYBIT. The keys are scored before any component row is read for a verdict; a `NO_ROOM` cell's component rows are reported but end the dial search on that cell.

## Component map (PROCEDURE §4d)

A component's slice is the held-out SERVED calls of the cell it decides: neutralize it, re-derive the M and v1 verdicts and re-resolve the verdict rule, and the call is no longer the same call (the served side at confidence ≥ `MIN_TRACKABLE_CONFIDENCE`) (`ceiling-inputs.ts componentMask`). Each slice is read by `versusBaseline` like a key. Criteria, for every row: **works** = LB(E) > 0 and LB(ΔE) > 0 on the slice; **broken** = a powered negative, UB(E) < 0 or UB(ΔE) < 0 with both floors met; **too little data** = n_eff below 50 trades or fewer than 20 UTC days, an empty slice, or no bound decides.

| slice | dial | works | broken | too little data |
|---|---|---|---|---|
| calls the RSI score decides (rsiScore and rsiScorePre set to 0) | `WEIGHTS.rsi` | LB(E) > 0 and LB(ΔE) > 0 | UB(E) < 0 or UB(ΔE) < 0 at both floors | n_eff < 50 or < 20 UTC days, empty, or undecided |
| calls the EMA score decides (emaScore set to 0) | `WEIGHTS.ema` | LB(E) > 0 and LB(ΔE) > 0 | UB(E) < 0 or UB(ΔE) < 0 at both floors | n_eff < 50 or < 20 UTC days, empty, or undecided |
| calls the funding score decides (fundingScore set to 0) | `WEIGHTS.funding` | LB(E) > 0 and LB(ΔE) > 0 | UB(E) < 0 or UB(ΔE) < 0 at both floors | n_eff < 50 or < 20 UTC days, empty, or undecided |
| calls the OI score decides (oiScore set to 0) | `WEIGHTS.oi` | LB(E) > 0 and LB(ΔE) > 0 | UB(E) < 0 or UB(ΔE) < 0 at both floors | n_eff < 50 or < 20 UTC days, empty, or undecided |
| calls the volume score decides (volumeScore set to 0) | `WEIGHTS.volume` | LB(E) > 0 and LB(ΔE) > 0 | UB(E) < 0 or UB(ΔE) < 0 at both floors | n_eff < 50 or < 20 UTC days, empty, or undecided |
| calls the trend-mode RSI negation decides (rsiScore set back to rsiScorePre) | `70` (and its mirror 30 on TRENDING_DOWN) | LB(E) > 0 and LB(ΔE) > 0 | UB(E) < 0 or UB(ΔE) < 0 at both floors | n_eff < 50 or < 20 UTC days, empty, or undecided |
| calls the funding stage decides (fundingZScore null, fundingRateAnnualized 0 in the gates) | `4.38` | LB(E) > 0 and LB(ΔE) > 0 | UB(E) < 0 or UB(ΔE) < 0 at both floors | n_eff < 50 or < 20 UTC days, empty, or undecided |
| calls the mean-reverting Hurst stage decides (hurstVal null in the gates) | `0.45` | LB(E) > 0 and LB(ΔE) > 0 | UB(E) < 0 or UB(ΔE) < 0 at both floors | n_eff < 50 or < 20 UTC days, empty (every call on this bench, §4.5), or undecided |
| calls the trending Hurst stage decides (hurstVal null in the gates) | `0.55` | LB(E) > 0 and LB(ΔE) > 0 | UB(E) < 0 or UB(ΔE) < 0 at both floors | n_eff < 50 or < 20 UTC days, empty (every call on this bench, §4.5), or undecided |
| calls the squeeze stage decides (squeezeActive false in the gates) | `12` | LB(E) > 0 and LB(ΔE) > 0 | UB(E) < 0 or UB(ΔE) < 0 at both floors | n_eff < 50 or < 20 UTC days, empty, or undecided |
| calls served by the F fade (the M verdict served instead) | `VERDICT_RULE_ASSIGNMENT` | LB(E) > 0 and LB(ΔE) > 0 | UB(E) < 0 or UB(ΔE) < 0 at both floors | n_eff < 50 or < 20 UTC days, empty (every M-only timeframe), or undecided |

The readout reports every row of every read cell as exactly one of works / broken / too little data, by name; no row is dropped or pooled. T6 inherits the map.

## Support stress-test

| check | evaluation point | support / cardinality fact (probed live) | verdict |
|---|---|---|---|
| CEILING per read cell | the cell's held-out calls kept in hindsight, α 0.025 one-sided, B 2000, UTC-day clusters | every (timeframe, side) of the read cells has ≥ 97 held-out UTC days in the skeleton (C5); the kept share is an outcome and was not probed | `inside`; a cell below a floor reads too little data by name (`floor`) |
| the selection, per cell and family key | each of the 23 conditions on the fit block, floors n_eff 50 and 20 days | every (timeframe, side) of the read cells has ≥ 51 fit-block UTC days; the smallest fit block holds 92 skeleton calls (12h short) (C5); a condition below a floor is not selectable | `floor`: no condition at the floors → the key reads too little data (no condition), by name |
| terciles of a continuous input | c1 and c2 from the cell's non-missing fit-block values under the key | each tercile holds about a third of those values by construction; ties at a cut fall to the lower tercile | `inside` |
| `hurst:T1`–`T3` (both keys) | slot 5 | the served Hurst is null on every bench call (§4.5, C6): no value, no cut point | `outside → replaced by` too little data by name (missing on every call), never read as broken |
| funding conditions | slot 3 | funding exactly 0 is treated as missing; such calls leave the funding conditions and are counted per slot | `inside`, missing counted |
| OI conditions | slot 4 | OI is missing before 2020-09-01 (the metrics archive) and where no row lies within the hour; such calls leave the OI conditions and are counted | `inside`, missing counted |
| regime-label conditions | one per label value, per key | a label's calls are known only from the inputs at the read; a label below a floor reads too little data | `floor` |
| look-ahead exclusion | held-out calls with t + the largest shift > T_DIAG_END | 0 to 723 calls per (timeframe, side) of the read cells (C5), excluded and counted | `inside` (counted, never read) |
| NO_LAG on fit calls near the split | fit calls within the largest shift before 2024-01-01 | their centred inputs read bars after the split, inputs only (§8) | `inside`, disclosed (§8) |
| the BYBIT check | the frozen SERVED condition on BYBIT's held-out block, per cell T4 read on BYBIT | T4's BYBIT read carries no 1m and no 8h cell (C5) | `inside` where T4 read the BYBIT cell; `outside → replaced by` UNREPLICATED (no BYBIT cell) otherwise |
| check venues OKX, BITGET | the frozen conditions | no source reaches the corpus window (T4 R0) | `outside → replaced by` INDETERMINATE by name |
| 1d cells | — | T4's BINANCE read holds no 1d cell (C5) | `outside → replaced by` not read (no cell) |
| component slices | each of the 11 rows per read cell, held-out SERVED calls | the two Hurst rows are empty on the bench (§4.5); the F-fade row is empty off 3m, 15m, 30m and 1h; every other row's occupancy is an input property known only at the read | `outside → replaced by` too little data (empty slice) for the empty rows; `floor` otherwise |
| the random arm on a subset | every stratum the subset occupies | m · n_sub(s) ≤ m · n_cell(s) accepted draws exist in each stratum's stream by T4's construction (§4.2) | `inside` |

## Identifiability (PROCEDURE §4c)

NO_RATE_FLOOR_DECLARED - every claim is LB(E) > 0 and LB(ΔE) > 0 in R per trade on a key's subset, not a floor in pp on a rate; each cell is one side, so the side-mix bound 2m has no arm to constrain; no δ is a reading threshold here

## 4b. Discriminating power (PROCEDURE §4b)

This registration reads no statistic against a control of known truth: every comparator is the same-bracket random entry (§4f), so §4b's operating-characteristic table does not apply.

## 5. Floors and power (PROCEDURE §5)

- **Independence unit:** the UTC day of entry.
- **Floors**, T4's, from `REGISTERED`: minNEff = 50 trades (n_eff, the day-clustered design-effect count); minDays = `CLUSTER_EDGE_CONTRACT.minClusters` (20), imported; B = 2000 day resamples; α = `ALPHA` (0.025, one-sided), imported; the bootstrap seed is the uint32 of sha256(`<REGISTERED.seed>|boot`), as T4's read derives it.
- **Power.** No new powerAt is computed. The held-out block is a part of T4's read window, so a key's interval on a cell is wider than T4's on the same cell, and a condition's subset narrower still. The study therefore counts a null only as a powered negative — an upper bound below 0 — which needs no power assumption; every other reading at or below the floors is too little data, named. A too-little-data cell resolves only on calls after T_DIAG_END, which this wave does not read (a successor's).

## 6. Decision rule (PROCEDURE §6)

Per read cell, the verdict is a pure function of the CEILING, SERVED and NO_LAG readings and the check (`ceiling-read.ts verdictOf`); the first row that applies decides, and every combination is tested.

| # | row (`VERDICT_ROWS`) | verdict | §6 state |
|---|---|---|---|
| 1 | CEILING fails | `NO_ROOM` | not-attributable — nothing to find |
| 2 | CEILING too little | `TOO_LITTLE_DATA(ceiling)` | indeterminate — cause named |
| 3 | SERVED wins, check wins | `ROOM` | attributable — a condition the served inputs carry, replicated on BYBIT |
| 4 | SERVED wins, check not met | `UNREPLICATED(<cause>)`, the cause one of no BYBIT cell · fails · too little data | indeterminate — cause named |
| 5 | NO_LAG fails | `INPUTS` | not-attributable — the inputs lack it |
| 6 | NO_LAG too little | `TOO_LITTLE_DATA(no_lag)` | indeterminate — cause named |
| 7 | NO_LAG wins, SERVED fails | `LAG`, flagged `look-ahead within hold` when the frozen NO_LAG condition's shift is above 0 | not-attributable — the inputs carry it only with look-ahead |
| 8 | NO_LAG wins, SERVED too little | `TOO_LITTLE_DATA(served)` | indeterminate — cause named |

Expected signs. CEILING keeps calls selected in hindsight, so its E is expected above the random entry's on any cell; `NO_ROOM` would mean even hindsight cannot pay the cost. Under no edge in the inputs, NO_LAG and SERVED sit near the random entry (ΔE near 0, E near −c̄), and the selection's winner's curse shows on the fit block only: the held-out reading is the usable one. The readout prints every read cell by name with its verdict and the three key readings, the counts per verdict with K and K·α beside them, the UNDERPOWERED and INDETERMINATE cells by name, and the component map. No edge claim rests on this study: T7 owns the alpha budget.

## 7. The post-result respecification test (PROCEDURE §7)

Any change after the read — the split, the family, a lookback or shift, a floor, the check venue, a component's neutralization — is a respecification: it is registered on its own, applied to data nobody has seen (calls after T_DIAG_END), and the in-sample reading under it is disclosed as seen and not a test input.

## 8. Deviations (PROCEDURE §8)

1. The split is on entry time. A fit-block call whose hold, or whose centred window, crosses 2024-01-01 reads bars after the split: its trade through its hold (as in T4), and its NO_LAG inputs through the largest shift of its timeframe. They are the trade and inputs of fit-block calls only; no held-out call's outcome or input enters a cut point or a selection, and CEILING is read on the held-out block only.
2. The served Hurst is null on the bench (§4.5), so the `hurst:T*` conditions and the two Hurst component rows can never be read here. They are reported by name as too little data. The same holds on the live path: the live Binance and Bybit window is the same 99 closes, so hurst reads too little data on the live path as well (already measured in the vault, EDGE-SCORING-LADDER-DECOMPOSITION-W1 §1.3). No served change follows from this study.
3. The component mask re-runs the served scorer's stages through `ceiling-inputs.ts servedPassOf`, because `scoreDecision` does not return the locals a neutralization needs; `servedPassOf`'s call is pinned to `scoreDecision`'s on every fixture call by the ceiling's tests, and a stage whose served pass is not the skeleton's call refuses (§1).
4. OKX and BITGET are INDETERMINATE by name (T4 §8.4).

Figures are vault-only.

## 9. Owner, the read, and the inheritors (PROCEDURE §9)

- **Owner:** `AOE-EXPECTANCY-CEILING-W1` (ARC-AOE-AUTOTUNE T5): this file, the ceiling (`src/scripts/expectancy/ceiling/`) and the read.
- **The read:** CH3 of this wave, at the landed SHA, results to the vault only (`audits/AOE-EXPECTANCY-CEILING-W1-results.md`), with T4's spread-snapshot caveat beside every E.
- **Inheritors:** ARC-AOE-AUTOTUNE T6 (the condition registry's scorer inherits the verdicts and the component map) and T7 (the promotion gate).
