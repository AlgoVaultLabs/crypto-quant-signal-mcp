# AOE-EXPECTANCY-BENCH-W1 — pre-registration: the served get_trade_call's net E in R per (timeframe × side × bracket) on a Binance replay bench, against same-bracket random entries

Written 2026-12-04 (UTC), before any outcome read. Internal research (ARC-AOE-AUTOTUNE T4): no public surface, no serving or scoring change, no edge claim. This file carries methodology only. Every outcome and every research figure (the within-day correlation, the both-barrier rate, the live-agreement rate) lives in the private vault and never in this repository. The panel list lives in the vault; the AC1.3 fixture (`tests/fixtures/expectancy-bench/rest-parity.json`) names the coins it sampled. The numbers declared here are design constants, cardinalities and hashes.

Procedure: `audits/PREREGISTRATION-PROCEDURE.md` §1–§6 and §9, with §4b, §4c, §4e and §4f. Wave spec: `Prompt/AOE-EXPECTANCY-BENCH-W1.md` (planning vault). The bench is `src/scripts/expectancy/bench/`; it imports the served scorer, the verdict-rule registry, T1's module (`src/scripts/expectancy/`) and the regime diagnostic's archive helpers, and copies none of them. Every number the bench uses that is not imported is declared in `src/scripts/expectancy/bench/bench-spec.ts`, and its `REGISTERED` block carries the numbers below.

EXPECTANCY_STUDY: the served get_trade_call's net E in R per timeframe × side × bracket, Binance USDⓈ-M replay 2020-01-01 → T_DIAG_END, against the same-bracket random entry

BRACKET_MENU: S1@0.5h, S1@4h, S1@8h, S1@24h, S1@72h, S2@0.5h, S2@4h, S2@8h, S2@24h, S2@72h, S3@0.5h, S3@4h, S3@8h, S3@24h, S3@72h, S4@0.5h, S4@4h, S4@8h, S4@24h, S4@72h, S5@0.5h, S5@4h, S5@8h, S5@24h, S5@72h, S6@0.5h, S6@4h, S6@8h, S6@24h, S6@72h, S7@0.5h, S7@4h, S7@8h, S7@24h, S7@72h, S8@0.5h, S8@4h, S8@8h, S8@24h, S8@72h, S9@0.5h, S9@4h, S9@8h, S9@24h, S9@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h

FEE_TIER: taker · BINANCE, BYBIT, OKX, BITGET

BASELINE: same-bracket random entry · match: coin, venue, entry day, side mix, bracket, timeframe grid · seed: AOE-EXPECTANCY-BENCH-W1 · m: 9

FIT_VENUE: BINANCE · from 2020-01-01 · check: BYBIT, OKX, BITGET

## 0. What is tested, in one paragraph

At each decision time of the served Binance grid (§3), the served scorer (`computeIndicatorScores` → `deriveVerdict` under the served verdict rule and the served production flags, `bench-spec.ts SERVED_FLAGS`) is run on archive inputs built at that instant. A call is a BUY or SELL at confidence ≥ `MIN_TRACKABLE_CONFIDENCE` (`src/lib/published-population.ts`): BUY goes long, SELL short. Each call is traded on every bracket of `BRACKET_MENU` (`src/scripts/expectancy/brackets.ts`): entry at the decision price, first passage on 1m bars over the bracket's hold, taker fees from `src/lib/venue-fees.ts`, the declared slippage (§4f), funding paid or received over the hold. A cell is (timeframe × side × bracket), coins and days pooled. Per cell, T1's `versusBaseline` (`src/scripts/expectancy/expectancy.ts`) reads E and ΔE = E − E_random against m same-bracket random entries per call drawn inside the call's stratum (UTC day, venue, coin, side) on the same (coin, timeframe) grid, day-clustered, one-sided at α. The readout is descriptive: PASS / FAIL / INDETERMINATE per read cell, with K (cells read) and K·α beside the PASS count. No edge claim rests on this study; ARC-AOE-AUTOTUNE T7 owns the alpha budget.

## 1. Ordering (PROCEDURE §1)

- This file and the bench land on `origin/main` before any outcome of a call is read. At the time of writing no call's R, E, ΔE, target rate or verdict on the corpus has been seen, and no random entry inside the corpus window has been simulated. One timing run simulated entries on one coin-month inside the window and discarded them unprinted (D8).
- Before landing, the author computed cardinalities only, and three figures that are not outcomes of a call; each is named in §2.
- The read (CH3) is one command, run at the landed SHA on a fresh run directory:

  `npx tsx src/scripts/expectancy/bench/bench-run.ts read --jobs 10 --run <fresh dir> --out <vault results json>`

  It refuses with `EXPECTANCY_BENCH_VERDICT=INDETERMINATE` and reads no outcome unless (1) `bench-spec.ts REGISTERED` is set and every study setting comes from it (`bench-pass.ts settingsOf`): `m`, `seed`, `B`, the venue's `slippagePct`, `deltaR`, `minNEff`, `minDays`, ρ̂'s `rhoK`, the `windows` and the ρ̂ file (`rhoSha256`). A pass takes only `--jobs`, `--run`, `--venue` and, where it writes a result outside its run directory, `--out`; a study setting given as an argument is refused naming the REGISTERED field it would have set, and any other argument is refused by name; (2) the checkout's HEAD is an ancestor of `origin/main` and its tracked tree is clean (`git status --porcelain --untracked-files=no`; every pass refuses on a tracked change, so the HEAD a stamp names is the code that ran); (3) the realized skeleton's sha256, recomputed from the per-coin files the read consumes, equals the one registered in §3; (4) every input is the registered one or a stamped output of this run (`bench-pass.ts beginPass`, `PASS_INPUTS`): the panel and pairs files and the ρ̂ file by their registered sha256; the skeleton pass and, on a check venue, its own cells pass (`<run>/cells.json`) by their stamp {pass, venue, head, registrationSha, inputs} — registrationSha the sha256 of the canonical `REGISTERED`, which binds every setting at once; inputs one sha256 per input the producing pass consumed — which the consumer recomputes from its own context, refusing and naming every field that differs. A check venue's cells pass lists every cell the read would read, and a cell it did not clear is never read; on BINANCE the cells not read are `REGISTERED.underpowered`. Every pass dir's manifest {jobs, stamp} matches the run (a mismatch, or shard outputs with no manifest, are never reused and never wiped); (5) per read cell, its call records plus its drops equal the skeleton's calls for that (timeframe, side) over the panel (`bench-pass.ts`). Every output a pass writes carries its stamp. The result file records the read's stamp and the skeleton sha and is otherwise byte-equal on a rerun; the CH3 evidence records the landed commit's timestamp beside the read's `date -u`.
- A check venue runs the same passes, under the same frozen settings, in one fresh run directory, each with `--venue <V>`: `skeleton`, then `cells` (power at `REGISTERED.m`, the m of the read; it writes `<run>/cells.json`), then `read`. Its skeleton is its own and is printed beside its result.

## 2. Prior-examination disclosure (PROCEDURE §2)

**What the author saw before landing.**

| # | figure | class | where it lives |
|---|---|---|---|
| D1 | served Binance calls per (coin, timeframe), 90 days to T_DIAG_END, from `signals` stamps (coin, timeframe, created_at; no outcome column) | cardinality | vault evidence (R0) |
| D2 | host crontab cadence and minute offset per seed lane; the recorded rows' per-coin processing lag | cardinality | vault evidence (R0) |
| D3 | the realized skeleton: decisions, refusals and calls per (timeframe, UTC day, coin, side) on the replay | cardinality | §3 (hash), vault evidence (counts) |
| D4 | eligible entries, stops and cost c per stratum, and per bracket the count of entries whose path holds a 1m bar spanning stop + target — over the whole hold, then between the first touches of the nearer and the farther distance (§5); the same for both sides, no direction | cardinality · coverage ratio | vault evidence (CH2) |
| D5 | the within-UTC-day correlation of random-entry net R on Binance spot 1m, entries 2019-01-01T00:00Z → holds ending by 2020-01-01T00:00Z, BEFORE the corpus window (§5) | seen — not a test input (it sizes power only) | vault evidence (CH2) |
| D6 | the replay's agreement with recorded live Binance rows of 2026-11 on (verdict, confidence), and its attribution by stage | seen — not a test input (scorer parity, outside the corpus window) | vault evidence (CH1, AC1.4) |
| D7 | REST-vs-archive input parity on 24 samples of 2026-11 | seen — not a test input | `tests/fixtures/expectancy-bench/rest-parity.json` |
| D8 | CH1's first throughput run timed `simulateEntry` on BTC 2024-03 call entries: outcomes computed inside the timing loop and discarded, none printed, stored or read | not seen | vault evidence (CH1 throughput) |
| D9 | a first ρ̂ on random entries 2026-09-27 → 2026-12-01, after T_DIAG_END: random-entry outcomes, within-day correlation only; no served call, no signal row | seen — not used (set aside) | vault evidence (CH2) |

**Earlier studies that read these bars, or the get_trade_call scorer on them**, by registration path:

| registration | what it read |
|---|---|
| `audits/withheld-dwr-w2-preregistration-2026-09-10.md` | the refreshed withheld-DWR curve |
| `audits/scorer-predictive-ceiling-preregistration-2026-09-21.md` | the scorer's predictive ceiling |
| `audits/hurst-discrimination-preregistration-2026-09-22.md` | whether the scorer's Hurst term earns its place |
| `audits/labeler-race-window-v2-preregistration-2026-09-28.md` | the `-v1` vs `-v2` label disagreement under `T_CAP` (data quality) |
| `audits/regime-diagnostic-preregistration-2026-11-16.md` | the served regime label against bracket trades on Binance USDⓈ-M 1m archives (the archive helpers and the bracket shapes this bench imports) |
| `audits/regime-confirmation-preregistration-2026-11-17.md` | the regime diagnostic's confirmation read, on months after its hold-out |
| `audits/regime-challenge-r1-preregistration-2026-11-17.md` | round 1's challengers to the served regime rule |
| `audits/regime-forward-preregistration-2026-11-18.md` | the served regime labels, 30 days forward, per venue |
| `audits/regime-15m-backtest-preregistration-2026-11-27.md` | the served regime rule at 15m on the regime diagnostic's fit rows |

Challenger rounds 2 and 3 of ARC-REGIME-ACCURACY carry vault-only pre-score files and no registration under `audits/`. None of these studies computed a call's net E per bracket against a same-bracket random entry; their results are inherited context, not inputs to this design.

## 3. Corpus — a literal predicate, fixed by a clock (PROCEDURE §3)

- **Venue:** Binance USDⓈ-M perpetuals; bars, funding and open interest from data.binance.vision (`futures/um` monthly klines 1m, daily where no monthly exists; monthly `fundingRate`; daily `metrics`). The cache lives outside the repository (`~/.cache/algovault/expectancy-bench/`).
- **The panel**: the coins carrying ≥ 95 % of served Binance calls in the 90 days to T_DIAG_END, from `signals` stamps (no outcome column):

```sql
WITH c AS (
  SELECT coin, count(*) AS n FROM signals
  WHERE exchange = 'BINANCE'
    AND created_at >= extract(epoch from timestamptz '2026-06-28 06:00:00+00')::int
    AND created_at <  extract(epoch from timestamptz '2026-09-26 06:00:00+00')::int
  GROUP BY coin
), r AS (
  SELECT coin, n, sum(n) OVER (ORDER BY n DESC, coin) AS cum, sum(n) OVER () AS tot FROM c
)
SELECT coin, n FROM r WHERE cum - n < 0.95 * tot ORDER BY n DESC, coin;
```

- **Every served timeframe**: the panel's served (coin, timeframe) pairs in the same window, `SELECT s.coin, s.timeframe, count(*) FROM signals s JOIN panel p USING (coin) WHERE s.exchange = 'BINANCE' AND <the same window> GROUP BY 1, 2`.
- **Entries** from 2020-01-01T00:00Z; **holds** ending ≤ T_DIAG_END = 2026-09-26T06:00Z (`bench-spec.ts T_DIAG_END_MS`). An entry whose hold ends later is not in the corpus. Rows after T_DIAG_END belong to a successor.
- **Pinned inputs** (sha256): panel file `6cfd462838e6bfbc8920dbae0f2aa1489a6df8352c673ba33074f644e47267d5`, pairs file `962051ebc7f27bfe000bfecdfefa77d9a5130e6a84b9474671ab08ea4d8c6f85`. Check venue BYBIT (its own panel, the same predicate on BYBIT stamps): panel file `27f17b6730a10a40c511eee4553acfa04b5c5acefbf7b71d65c651a8a9443bd4`, pairs file `6b7a7d854d91cea83c27220dc64c5783772259b39bf7008f469169c92ee647ed`. Every pass takes only these files (`REGISTERED.inputs`, `bench-pass.ts beginPass`).
- **The realized skeleton** (calls per stratum per timeframe; sha256 over `tf|UTC day|venue|coin|side|calls`, sorted): `95f9a755ac9bf7800fab701546e769bb7be1b26f4ad8fc4c019dd2b788a6f12c` — 506,224 strata over 255 coins.
- **The decision-time grid** (the full grid, no subsample: the skeleton pass took about 5 min and the cells pass about 49 min on 10 jobs, and the read's projection from the measured per-trade throughput at m = 9 is well under 8 h; vault evidence): t = UTC midnight + offset + j · cadence, the promoted seed lane of the host crontab that produced the recorded population (`bench-spec.ts DECISION_GRID`):

| timeframe | cadence (min) | offset (min after 00:00Z) |
|---|---|---|
| 1m | 1 | 0 |
| 3m | 3 | 1 |
| 5m | 5 | 2 |
| 15m | 15 | 3 |
| 30m | 30 | 4 |
| 1h | 60 | 5 |
| 2h | 120 | 1 |
| 4h | 240 | 2 |
| 8h | 480 | 3 |
| 12h | 720 | 4 |
| 1d | 1440 | 5 |

- **Coverage** travels with two denominators: the calls of the skeleton, and the entries the bench could trade per bracket; every drop (`no_sigma`, `path_gap`, `no_entry_price`, `funding_gap`, `both`) is counted by name, never filled.

## 4. Methodology

### 4.1 The call (inputs at decision time t)

Each input is built from its archive at t, per R0 (vault evidence): candles on the served basis (`CANDLE_BASIS=closed`; the forming bar built from the closed 1m bars in [bar open, t)), the window being the bars before the bar in progress plus that bar (`TRADE_CALL_CANDLE_COUNT`); funding = the last settlement ≤ t within 8 h, annualized by the adapter's factor; open interest = the daily `metrics` row in [t − 1 h, t], each row at its stamp + 5 min; the 24h change from the 1m open at t − 24 h; book liveness through the served `assessBookLiveness` on the candles. Where the archive has no value at t, the input takes the value the served path uses when it is missing live: open interest 0 (before 2020-09-01), funding 0, the funding z-score null (the served z reads the server's own `funding_history`; no archive exists). The verdict rule is the one the registry resolves at the registration SHA.

### 4.2 The trade

Per call, per bracket: entry at t's price; first passage on 1m bars over the hold gives target (+k) · stop (−1) · timeout (mark ÷ stop) · both (one 1m bar touches both barriers; dropped and counted). fundingR = funding over the hold, by side, ÷ stop. c = (2 × the venue's taker fee + the declared slippage) ÷ the trade's stop. The quantities are T1's (`netE`, `costR`, `versusBaseline`), imported.

### 4.3 The random arm

For each stratum s = (UTC day, venue, coin, side) with n_cell(s) eligible call entries, m · n_cell(s) entries drawn uniformly, with replacement, from that UTC day's grid times of the same (coin, timeframe) that the served path scored (its refusals excluded), with the same side, bracket, fee tier and slippage (`bench-random.ts drawRandom`, `bench-read.ts dayPool`). A draw not eligible on the bracket (data availability only, `bench-sim.ts eligibility`) is rejected and redrawn from the same stream. The stream is keyed by (seed, timeframe, bracket, stratum) with seed `AOE-EXPECTANCY-BENCH-W1`, so the arm does not depend on shard order or count. On 1d the pool is the call's own time, so the arm repeats the call (§4c).

### 4.4 Slippage (FEE_TIER assumption)

No measured slippage figure exists for the replay. The registration assumes **0.05 % of notional over the round trip** on every venue (BINANCE, BYBIT, OKX, BITGET), one value per stratum across both arms. It is an assumption, never fitted, and it is the same on the check venues (venue facts — the fee rows — stay per venue).

## Support stress-test

| check | evaluation point | support / cardinality fact (probed live) | verdict |
|---|---|---|---|
| LB(E) > 0 per cell | each read cell's call trades, one-sided α = `ALPHA` (0.025), resampling UTC days of entry (B = 2000) | 771 of 1,210 cells have a powerAt multiple ≤ 1 and are read; of those, 0 have fewer scored UTC days than minDays and 26 are 1d (`bench-run.ts cells`) | `inside` for the read cells; `floor` for the under-clustered; the rest UNDERPOWERED (§5) |
| LB(ΔE) > 0 per cell | the cell against its stratum-weighted null | every stratum with a call entry carries m · n_cell random entries by construction; expected strata with no scored random trade at m = 9: < 0.01 (`bench-run.ts cells`, the both-barrier bound) | `inside` |
| ΔE on 1d | 1d cells | the 1d grid holds one decision per UTC day (`bench-spec.ts dayGrid`), so every random entry is the call's own entry and ΔE ≡ 0 | `outside → replaced by` NOT_IDENTIFIABLE → INDETERMINATE, E reported alone |
| day floor (minDays) | each cell's scored UTC days | `CLUSTER_EDGE_CONTRACT.minClusters`, imported; cells below it in the skeleton are read INDETERMINATE, under-clustered | `floor` |
| trade floor (minNEff) | each read cell's n_eff at the read | n_eff needs the cell's own day correlation, known only at the read; a cell below the floor reads INDETERMINATE | `floor` |
| powerAt at δ = 0.10R | each cell, ρ at its upper bound | 439 cells have multiple > 1 (§5) | `outside → replaced by` UNDERPOWERED, not read |
| 1m timeframe | the one served 1m pair | the 1m grid is every minute (no seed lane exists for 1m) | `inside`, the grid declared in §3 |
| σ brackets (`*@*` with a σ stop) | each call's σ_1h at t | an entry with no σ_1h is dropped as `no_sigma` and counted | `inside`, drops by name |
| check venue BYBIT | the frozen settings on its own panel | REST klines, funding and open interest reach the corpus window (R0); OI before its first served month takes the missing value 0 | `inside`, its own powerAt |
| check venues OKX, BITGET | the frozen settings | their REST funding and open-interest history do not reach the corpus window (R0); their bulk archives are a first-use host and were not touched | `outside → replaced by` INDETERMINATE by name |

## Identifiability (PROCEDURE §4c)

NO_RATE_FLOOR_DECLARED - the claims are LB(E) > 0 and LB(ΔE) > 0 in R per trade, not a floor in pp on a rate; each cell is one side, so the side-mix bound 2m has no arm to constrain; δ = 0.10R sizes power only (§5) and is never a reading threshold

The baseline's own identifiability is handled in the stress-test above: a 1d cell's ΔE is zero by construction and is read NOT_IDENTIFIABLE → INDETERMINATE.

## 4b. Discriminating power (PROCEDURE §4b)

This registration reads no statistic against a control of known truth: the comparator is the same-bracket random entry (§4f), so §4b's operating-characteristic table does not apply.

## 4d. Served-rule study (PROCEDURE §4d)

Not declared. This study measures the served call's E per cell as the arc's baseline; it does not diagnose the rule. The answer-key ceiling per cell is ARC-AOE-AUTOTUNE T5's and the per-dial component map T6's, each under its own registration (§9).

## 5. Floors and power (PROCEDURE §5)

- **Independence unit:** the UTC day of entry.
- **minDays** = `CLUSTER_EDGE_CONTRACT.minClusters` in `src/scripts/dwr-cluster-edge.ts`, imported (20).
- **minNEff** = 50 trades (n_eff, the day-clustered design-effect count).
- **B** = 2000 day resamples; **α** = `ALPHA` in `src/scripts/regime-diag/diag-spec.ts`, imported (0.025, one-sided).
- **δ** = 0.10R: the smallest edge worth serving. A design choice, not a measurement.
- **The instrument.** Per cell, the null is simulated on the realized skeleton (its strata and their n_cell) through `versusBaseline`'s own bootstrap: each simulated trade's net R is sd · (√ρ · day effect + √(1 − ρ) · own noise) around its cost, with sd at the break-even target rate p* = (1 + c̄) ÷ (1 + k) and an independent day effect per arm (conservative: a shared market day would narrow ΔE). SE = (UB − LB) ÷ (2 · z(1 − α)) of ΔE; the powerAt multiple = 2.80 · SE ÷ δ. How SE scales with the day count and the within-day correlation comes from the realized skeleton through the simulation, never from a closed-form design effect. Code: `bench-power.ts powerOf`, seeded `AOE-EXPECTANCY-BENCH-W1`.
- **ρ.** The upper 97.5 % bound of the within-UTC-day intraclass correlation of random-entry net R, per (side, bracket), one-way ANOVA estimator with a seeded day bootstrap (`bench-power.ts iccOf`), measured before the corpus on the Binance spot 1m archive (`data.binance.vision spot/monthly/klines/<COIN>USDT/1m`): entries from 2019-01-01T00:00Z, holds ending by 2020-01-01T00:00Z (`bench-spec.ts RHO_WINDOW`), on the panel coins with a COIN+USDT spot pair then, 4 per (coin, UTC day, bracket, side), slippage 0.05 %, the BINANCE taker fee row, seed `AOE-EXPECTANCY-BENCH-W1` (`bench-run.ts rho`; output sha256 `b96be56dd54889c6d7e4a89720332a14a6d77636fe3f84e806b2bc70d0833361`, `REGISTERED.rhoSha256`, the only ρ̂ file a cells pass takes). Spot has no funding: fundingR = 0 there. Deviation, named (§8.1): the USDⓈ-M archive serves 1m bars from 2019-12-31 only. It reads no call and no corpus outcome.
- **m** = 9: the smallest whole multiple at which the expected count of strata with call entries and no scored random entry, summed over every cell, is < 0.01: Σ q_b^(m · n_cell(s)) over each cell's strata, with q_b the probability that an entry on bracket b touches both barriers (`bench-power.ts mOf`). The archive serves no month before 2020-01-01, so q_b is an upper bound, a volatility property with no direction, counted on the call entries' paths (`bench-sim.ts spansBoth`): with d₁ = min(stop, target) and d₂ = max(stop, target), whether a 1m bar spans stop + target between the first bar that reaches a distance d₁ from the entry, either way, and the first that reaches d₂. Every side's first passage falls in that window, so the bound holds for long and short alike (a property test pins it on synthetic paths). The rate table and its probe are in the vault evidence (`bench-run.ts cells`).
- **Underpowered.** A cell with multiple > 1 is not read and is listed UNDERPOWERED for the lead (§6). An identifiable cell below minDays is read INDETERMINATE, under-clustered. The list, by name:

### UNDERPOWERED cells (powerAt multiple > 1, or no eligible entry) — not read

| timeframe | side | brackets |
|---|---|---|
| 1m | long | X2@72h |
| 1m | short | S1@0.5h, S1@4h, S1@8h, S1@24h, S1@72h, S2@0.5h, S2@4h, S2@8h, S2@24h, S2@72h, S3@0.5h, S3@4h, S3@8h, S3@24h, S3@72h, S4@0.5h, S4@4h, S4@8h, S4@24h, S4@72h, S5@0.5h, S5@4h, S5@8h, S5@24h, S5@72h, S6@0.5h, S6@4h, S6@8h, S6@24h, S6@72h, S7@4h, S7@8h, S7@24h, S7@72h, S8@8h, S8@24h, S9@8h, S9@24h, S9@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h |
| 3m | long | S4@72h, S5@24h, S5@72h, X2@24h, X2@72h |
| 3m | short | S4@72h, S5@24h, S5@72h, X2@24h, X2@72h |
| 5m | long | S4@72h, S5@24h, S5@72h, X2@24h, X2@72h |
| 5m | short | S2@24h, S3@8h, S3@24h, S3@72h, S4@8h, S4@24h, S4@72h, S5@8h, S5@24h, S5@72h, S7@24h, S7@72h, X1@8h, X1@24h, X1@72h, X2@4h, X2@8h, X2@24h, X2@72h |
| 15m | long | S4@24h, S4@72h, S5@24h, S5@72h, X2@8h, X2@24h, X2@72h |
| 15m | short | S3@24h, S3@72h, S4@24h, S4@72h, S5@24h, S5@72h, X2@24h, X2@72h |
| 30m | long | S4@24h, S4@72h, S5@24h, S5@72h, X2@8h, X2@24h, X2@72h |
| 30m | short | S3@8h, S3@24h, S3@72h, S4@8h, S4@24h, S4@72h, S5@24h, S5@72h, S7@72h, X1@24h, X1@72h, X2@8h, X2@24h, X2@72h |
| 1h | long | S3@24h, S4@8h, S4@24h, S4@72h, S5@24h, S5@72h, S7@72h, X1@72h, X2@8h, X2@24h, X2@72h |
| 1h | short | S3@8h, S3@24h, S3@72h, S4@8h, S4@24h, S4@72h, S5@8h, S5@24h, S5@72h, S7@72h, X1@24h, X1@72h, X2@4h, X2@8h, X2@24h, X2@72h |
| 2h | long | S3@8h, S3@24h, S3@72h, S4@8h, S4@24h, S4@72h, S5@8h, S5@24h, S5@72h, S7@24h, X1@72h, X2@4h, X2@8h, X2@24h, X2@72h |
| 2h | short | S2@4h, S2@8h, S2@24h, S2@72h, S3@4h, S3@8h, S3@24h, S3@72h, S4@4h, S4@8h, S4@24h, S4@72h, S5@4h, S5@8h, S5@24h, S5@72h, S7@8h, S7@24h, S7@72h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h |
| 4h | long | S3@8h, S3@24h, S3@72h, S4@24h, S4@72h, S5@8h, S5@24h, S5@72h, S7@24h, S7@72h, X1@24h, X1@72h, X2@8h, X2@24h, X2@72h |
| 4h | short | S1@8h, S2@4h, S2@8h, S2@24h, S2@72h, S3@4h, S3@8h, S3@24h, S3@72h, S4@4h, S4@8h, S4@24h, S4@72h, S5@4h, S5@8h, S5@24h, S5@72h, S7@8h, S7@24h, S7@72h, S9@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h |
| 8h | long | S3@8h, S3@24h, S3@72h, S4@8h, S4@24h, S4@72h, S5@8h, S5@24h, S5@72h, S7@24h, S7@72h, X1@8h, X1@24h, X1@72h, X2@4h, X2@8h, X2@24h, X2@72h |
| 8h | short | S1@0.5h, S1@4h, S1@8h, S1@24h, S1@72h, S2@0.5h, S2@4h, S2@8h, S2@24h, S2@72h, S3@0.5h, S3@4h, S3@8h, S3@24h, S3@72h, S4@0.5h, S4@4h, S4@8h, S4@24h, S4@72h, S5@0.5h, S5@4h, S5@8h, S5@24h, S5@72h, S7@8h, S7@24h, S7@72h, S9@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h |
| 12h | long | S2@24h, S3@8h, S3@24h, S3@72h, S4@8h, S4@24h, S4@72h, S5@8h, S5@24h, S5@72h, S7@24h, S7@72h, X1@4h, X1@8h, X1@24h, X1@72h, X2@4h, X2@8h, X2@24h, X2@72h |
| 12h | short | S1@0.5h, S1@4h, S1@8h, S1@24h, S1@72h, S2@0.5h, S2@4h, S2@8h, S2@24h, S2@72h, S3@0.5h, S3@4h, S3@8h, S3@24h, S3@72h, S4@0.5h, S4@4h, S4@8h, S4@24h, S4@72h, S5@0.5h, S5@4h, S5@8h, S5@24h, S5@72h, S6@24h, S7@4h, S7@8h, S7@24h, S7@72h, S9@24h, S9@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h |
| 1d | long | S1@24h, S2@0.5h, S2@4h, S2@8h, S2@24h, S2@72h, S3@0.5h, S3@4h, S3@8h, S3@24h, S3@72h, S4@0.5h, S4@4h, S4@8h, S4@24h, S4@72h, S5@0.5h, S5@4h, S5@8h, S5@24h, S5@72h, S7@8h, S7@24h, S7@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h |
| 1d | short | S1@0.5h, S1@4h, S1@8h, S1@24h, S1@72h, S2@0.5h, S2@4h, S2@8h, S2@24h, S2@72h, S3@0.5h, S3@4h, S3@8h, S3@24h, S3@72h, S4@0.5h, S4@4h, S4@8h, S4@24h, S4@72h, S5@0.5h, S5@4h, S5@8h, S5@24h, S5@72h, S6@0.5h, S6@4h, S6@8h, S6@24h, S6@72h, S7@0.5h, S7@4h, S7@8h, S7@24h, S7@72h, S8@4h, S8@8h, S9@8h, S9@24h, S9@72h, X1@0.5h, X1@4h, X1@8h, X1@24h, X1@72h, X2@0.5h, X2@4h, X2@8h, X2@24h, X2@72h |

## 6. Decision rule (PROCEDURE §6)

Per read cell, `versusBaseline` gives exactly one of:

- **PASS** — LB(E) > 0 and LB(ΔE) > 0, one-sided at α, day-clustered, both floors met. Expected sign under an edge: both bounds positive.
- **FAIL** — the floors are met and the bounds are not both above 0. Under no edge, E sits near −c̄ (random entries lose the cost) and ΔE near 0.
- **INDETERMINATE — cause named** — under-clustered (days < minDays), n_eff < minNEff, n_eff undefined, a stratum with no null, a non-finite or unpriced input, or NOT_IDENTIFIABLE (1d).

The readout prints, per venue, every cell by name with its status, then K (cells read) and K·α beside the PASS count: at K cells read at one-sided α, about K·α PASS readings are expected under no edge anywhere. A FAIL is a null only where the interval could exclude δ at the floors; below them the cell is UNDERPOWERED, not negative. No edge claim rests on this study: T7 owns the alpha budget.

## 7. The post-result respecification test (PROCEDURE §7)

Any change to a registered number after the read (m, a floor, δ, the slippage, the grid, a bracket) is a respecification: it is registered on its own, applied to data nobody has seen (entries after T_DIAG_END), and the in-sample reading under it is disclosed as seen and not a test input.

## 8. Deviations (PROCEDURE §8)

1. ρ is measured on the Binance spot 1m archive, entries from 2019-01-01T00:00Z, holds ending by 2020-01-01T00:00Z, before the corpus (§5), not on the USDⓈ-M archive, which serves 1m bars from 2019-12-31 only. Spot has no funding: fundingR = 0 there.
2. The both-barrier rate is an upper bound on the call entries' paths, for the same reason (§5). Read over the whole hold, the bound nears 1 for a tight bracket on a long hold and no m ≤ 64 meets the criterion (measured, vault evidence), so it is read over the window between the first touches of the nearer and the farther distance (§5): still a bound for both sides, still directionless.
3. The 1m timeframe's grid is every minute: 1m has no seed lane on the host (§3).
4. OKX and BITGET are reported INDETERMINATE by name: no source reaches the corpus window without a first-use host.
5. The decision instant is the cron minute; the recorded rows land later by a per-coin processing lag (D2), which the bench does not model.

Figures are vault-only.

## 9. Owner, the read, and the inheritors (PROCEDURE §9)

- **Owner:** `AOE-EXPECTANCY-BENCH-W1` (ARC-AOE-AUTOTUNE T4): this file, the bench and the read.
- **The read:** CH3 of this wave, at the landed SHA, results to the vault only.
- **Inheritors:** ARC-AOE-AUTOTUNE T5 (the ceiling per cell), T6 (the condition registry's scorer) and T7 (the promotion gate) read this bench and its table.
