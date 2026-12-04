# Pre-registration procedure — studies on a conditioned corpus

**Owner:** `EDGE-SELL-ATTRIBUTION-CENTERED-CHECK-W1` R3 (2026-09-05) · **Gate:** `tests/unit/preregistration-support-stress-test.test.ts` (CI + pre-push test gate) · **Scope:** every `audits/*preregistration*.md`, and by extension every study whose corpus is conditioned on a selection event — `hold_decisions` / `hold_decision_labels`, `band_signals`, a decided-vs-timeout barrier, an emitted-vs-withheld arm.

This file is **methodology only**. It carries no figure. Figures derived under any registration live in the private vault; the code repo is public.

Until 2026-09-05 this procedure existed only as a paragraph inherited from one pre-registration to the next ("cardinalities may be probed; outcome statistics may not", `EDGE-SELL-FEATURE-ATTRIBUTION-W1` §0, architect ruling 2026-09-04). A procedure that lives in the artifacts it governs cannot gain a step without every author remembering to copy it; §4 below is the step that was missing, and the gate is what makes it binding rather than remembered.

---

## 1. Ordering — the landing timestamp is the proof

Commit and **land** the registration before the first outcome query against the corpus it registers. The landed commit's timestamp and the pull's `date -u` are recorded together in the result. A registration landed after the pull is a description, not a registration.

**Cardinalities may be probed before landing; outcome statistics may not.** Row counts, cluster counts, level occupancy, coverage ratios, schema facts and the corpus window are cardinalities. A win rate, a DWR, a correlation, a coefficient, a p-value, or a label sign is an outcome statistic. A ratio that partitions rows by an outcome-derived event (decided vs timeout) sits at the boundary: it may be probed when a design needs it, and it is then **disclosed** in §2, never concealed.

## 2. Prior-examination disclosure

Every figure the author has seen before the registration lands is named in a table with its **class** (`cardinality` · `coverage ratio` · `inherited` · `seen — not a test input`). Precedent: `audits/hold-decision-preregistration-2026-08-26.md` §12. A prior look does not invalidate a test; an undisclosed one would. A corrected reading of a seen corpus is recorded as **SEEN, DISCLOSED, NOT A TEST INPUT**, and the verdict rests on data nobody has seen (§7).

## 3. Corpus — a literal predicate, fixed by a clock

The corpus is defined by literal SQL (or an equivalent predicate) on named stores, with every filter stated. When the corpus **accrues**, the population is closed by an explicit bound — `T_END` fixed at the registration's write time — never by what a labeller or a pull happened to reach: a population defined by the instrument that fills it is the instrument-defines-the-population defect. Rows beyond the bound belong to a successor and are said to.

Coverage travels with two denominators: the registered population, and the subset the pipeline reached; drops are reported by name, never filled.

## 4. Support stress-test — MANDATORY, GATED

**Every registered check is evaluated at some point of the covariate space. Before landing, name that point and probe whether the corpus occupies it.** A check evaluated at a value the data never takes is **undefined, not failed** — and the fact is a cardinality, so it is knowable before any outcome is read.

The registration carries a section headed `## Support stress-test` holding one table with, for each registered check, four columns:

| check | evaluation point | support / cardinality fact (probed live) | verdict |
|---|---|---|---|
| the named test, design or floor | the exact point(s) at which it is evaluated | the occupancy / cluster count / bound at that point, with the probe | `inside` · `outside → replaced by …` · `floor` |

What the table must catch, from the incidents that produced it:

- A **raw main effect in an interaction model** is the slope at the other interactors' **zero**. Ask whether zero is occupied. If not, evaluate at an occupied point: centre the covariates, or equivalently report the average marginal effect — in a linear-in-parameters model with pairwise products the centred main effect equals `β_i + Σ_j β_ij·x̄_j`, the AME, and every term of an AME is a row-wise slope at an occupied point.
- A **per-level test** needs the level carried by at least the registered cluster floor in the arm being tested; a level below the floor is reported by name, never dropped or pooled.
- A **band or stratum** needs its own cluster count stated; a **propensity** needs its fitted-probability bounds and a separation flag; a **timeframe or regime restriction** needs a presence rule (a floor), so that two populations compared "on the same timeframes" have identical timeframe sets.
- A **replication on an accruing corpus** needs the achieved independence-unit count (clusters) recorded **before** any outcome is read, against the floor registered in §5.

The gate enforces **presence and shape** of this section — one row per registered check, four cells each. It cannot enforce truth; the author can. Pre-registrations landed before this step existed are grandfathered in the gate by an exact, reasoned, non-empty allowlist and never by a glob.

## 4b. Discriminating power before registration — reliability tests (GATED)

**A test that returns the same answer under both hypotheses is not evidence.** Any registration that reads a statistic against a **positive control** (a reliability, self-agreement, test-retest or stability test whose reading is "below / above the control") must, BEFORE it lands, simulate its **exact** design — the same units, pairing, clustering, bootstrap and reading rule, on synthetic data carrying the dependence the real data can carry — under the null and under the positive control, and register the result. The precondition is the pure function `oc_gate` in `src/scripts/cluster-perm-stats.py`:

> **P(reads below the control | control truth) ≤ 0.20 AND P(reads below the control | null truth) ≥ 0.80.**

A design that fails is **not registered** as a test; it is redesigned or reported as `NOT_IDENTIFIABLE`. When the realized design can differ from the planned one (drops, depth), the gate is re-evaluated on the **realized skeleton** before any real statistic is computed, and a failure there makes the reading `NOT_IDENTIFIABLE`. The operating characteristic itself is published beside the result, so a reader can see what the test could and could not have detected.

The registration carries a section headed `## Operating characteristic` holding one table with the columns `truth` · `P(reads below the control)` · `required` · `result`, at least one null row and one control row, every `result` cell reading `PASS`. It is enforced by `tests/unit/preregistration-support-stress-test.test.ts` for every registration that mentions a positive control (presence and shape, never truth).

_Origin: `EDGE-HURST-DISCRIMINATION-PROBE-W1`, architect Q13 (2026-09-22). A label-free self-agreement statistic was promoted to a wave's headline before anyone checked that it could separate the null from the control; on the corpus's real pair structure it read "unreliable" in 19/20 null runs AND 19/20 control runs, and the ruling built on it was withdrawn. This section makes that check a precondition of registration rather than a step to remember._

## 4c. Identifiability — a floor the arm cannot reach is refused at declaration (GATED)

**A floor on a rate, edge or excess comparison is a promise that the comparison can move that far. Check that it can before the registration lands.** An arm's excess over its own mix-matched null is bounded by its side mix. If the minority side carries a share `m` of the arm's rows, no outcome distribution lets the arm's attainable range exceed `2m`. The bound is exact whenever the arm's up-share lies between `m` and `1 − m`, and ties only narrow it. `m` is a cardinality, so §1 allows it to be probed before landing; the check reads no outcome statistic.

**Rule.** A declared floor `F` on an arm with minority share `m` is `NOT_IDENTIFIABLE` if `F > 2m`, i.e. `F > 200·m` in pp. Such a floor can never fire, so it is not registered as one: it is refused and the test is restated, usually as a within-arm test. A cross-arm delta gets one row per arm it constrains, so the narrower arm binds by construction. A floor equal to its bound passes.

**What counts.** Floors on an edge or excess over the mix-matched null; on a cross-arm delta of such excesses; or on any rate comparison whose comparator follows the arm's own side mix. Cluster floors, row floors, coverage ratios and interval widths are §5 floors and are not rows here.

**Every registration carries a section headed `## Identifiability`** holding EITHER one table, with one row per declared floor and per arm it constrains:

| comparison | arm | minority-side share m (cardinality, with probe) | declared floor (pp) | bound 2m (pp) | verdict |
|---|---|---|---|---|---|
| the named comparison | the arm this row constrains | `m` as a fraction in [0, 0.5], the first number in its cell, then the probe that produced it (a backticked command or SQL) | the floor | `200·m` | `IDENTIFIABLE` · `NOT_IDENTIFIABLE → restated as …` |

OR, when the registration declares no such floor, the single line `NO_RATE_FLOOR_DECLARED - <reason>`. Never both and never neither: the absence of a rate floor is stated, because no word trigger can tell a rate floor from a cluster floor.

**The gate checks presence, shape AND arithmetic.** It recomputes `2m` from the stated `m` through `attainable_bound_from_share` in `ops/monitoring/population_comparison.py`, by subprocess (`--declarations`); the gate carries no copy of the formula. It requires the stated bound to match within its own stated precision, and the stated verdict to equal the recomputed one. A refused floor must name its restatement. Registrations landed before this section existed (2026-10-01) are grandfathered by an exact, reasoned allowlist, never by a glob. The population-comparison registry enforces the same rule on its sites: a site that declares a floor declares the share it was sized against (`scripts/check-population-comparison.mjs`, the registry's `_site_floor_doc`).

_Origin: `OPS-PREREG-IDENTIFIABILITY-GATE-W1`. On 2026-08-31 the trend-mode trigger A declared a 3.0pp floor on a cross-arm delta whose v1 arm emitted SELL on 0.53% of its rows. Its `2m` was 1.06pp, so the trigger could never fire. `compare_arms` proved this on 2026-09-02, after the floor had been armed and a false rollback page had fired. The same arithmetic at declaration would have forced the within-arm test that eventually decided the question. Worked fixtures for both surfaces: `tests/fixtures/identifiability/`._

## 4d. Served-rule studies — the ceiling first, then a verdict per dial (GATED)

**A study that scores only a served rule's output can say whether the rule works. It cannot say what to fix. So a served-rule study asks first whether there was anything to find, and its readout then says which part of the rule works and which is broken.** A served rule is any rule whose output a caller receives: a regime label, a trade call's scorer, a verdict rule, a served support or resistance level.

**The trigger is declared, never sniffed.** A registration that studies a served rule carries one line, at the start of a line, naming the rule's source and the rule version under study, for example:

```
SERVED_RULE_STUDY: src/lib/market-regime-core.ts · MARKET_REGIME_RULE_VERSION = 2
```

The value is one repo path ending `.ts` or `.py` and one `<NAME>VERSION = <integer>` token; the separator is free. A registration without the line is not a served-rule study and §4d does not apply to it. Registrations landed before §4d, and studies of anything other than a served rule, are untouched. Nothing infers the trigger from the text: a mention mid-line is not a declaration.

**What the registration carries.**

1. A section headed `## Answer-key ceiling` holding one table with the columns `key` · `role` · `construction` · `reading if it fails`. Every key's role comes from a closed set, and each role appears at least once:

   | role | the key | what its reading isolates |
   |---|---|---|
   | `CEILING` | the true regime (or outcome class), dated in hindsight | whether there was anything to find |
   | `NO_LAG` | the served rule's own inputs on a centred window, so it sees bars after the call | whether the inputs carry what the ceiling found |
   | `SERVED` | the live label, the output the caller actually received | what the rule delivers on time |

   The section names the three diagnoses as tokens. `NO_ROOM`: the CEILING key fails its baselines, so there is nothing to find and no change to the rule can help. `INPUTS`: the CEILING key wins and the NO_LAG key fails, so the defect is in the inputs. `LAG`: the NO_LAG key wins and the SERVED key fails, so the inputs carry the answer and the live rule reaches it too late. The keys are scored before any dial; a `NO_ROOM` reading ends the dial search.

2. A section headed `## Component map` holding one table with the columns `slice` · `dial` · `works` · `broken` · `too little data`, with at least one row. A slice is a subset of calls. Its dial is the one constant or literal of the rule that decides that slice, named in backticks. The three criteria are written before any outcome is read, none is left empty, and `too little data` states its floor as a number in the independence unit (§5).

**The readout** reports every key's reading and every map row as exactly one of works / broken / too little data. No row is dropped or pooled. A slice below its floor is reported by name as too little data, never as broken.

**What the gate checks** — presence and shape, never truth. `servedRuleVerdict` in `tests/unit/preregistration-support-stress-test.test.ts` scans every registration that carries the declaration. It checks the declaration's shape, both sections and their columns, all three roles, the three diagnosis tokens, a backticked dial and no empty cell in every map row, and a number in every `too little data` cell. Whether the keys are the right keys and the dials the real dials is the declaring wave's own audit. Worked fixtures, one per defect: `tests/fixtures/served-rule/`. This file shows the declaration and is exempt by an exact, reasoned row.

_Origin: `OPS-PREREG-SERVED-RULE-GATE-W1` (ARC-REGIME-ACCURACY T1). get_trade_call's scorer went through repeated pre-registered studies that found no edge, and each scored only the served output, so none could say what to fix. Only the last, `audits/scorer-predictive-ceiling-preregistration-2026-09-21.md`, asked whether the scorer's inputs carried direction at all. This section asks the ceiling question first and makes a per-dial verdict part of every served-rule readout._

## 4e. Fit venue — every registered fit is on Binance (GATED)

**Every backtest and forward test fits its settings on Binance data, going back as far as the test needs. Every venue then runs the same settings, and the other venues are the check, never the fit.** A setting is anything the study picks: a parameter, a threshold, a rule, a cell. One setting set ships unchanged to every venue, with no per-venue tuning and no per-venue override.

**What the registration carries.** Exactly one line, at the start of a line, in one of two forms:

```
FIT_VENUE: BINANCE · from 2020-01-01 · check: ALL_SERVED_VENUES
FIT_VENUE: NONE — a cardinality read that chooses no parameter, threshold, rule or cell
```

The first form names the first day of Binance data the fit reads (`from`, a real calendar date) and the venues that run the frozen settings as the check (`check:`, either `ALL_SERVED_VENUES` or a comma-separated venue list). The second form is for a measurement-only study that chooses no setting; its reason is at least 20 characters. The separator is free and tokens may be backticked. A mention mid-line, indented or quoted is not a declaration.

**What the gate checks** — presence and shape, never truth. `fitVenueVerdict` in `tests/unit/preregistration-support-stress-test.test.ts` scans every registration and fails one that has no line, more than one line, a venue other than `BINANCE` (the reason names the venue and cites the rule), a `from` that is missing or not a real calendar date, an empty `check:` clause, or `NONE` without a reason of at least 20 characters. Registrations landed before §4e are grandfathered by an exact, reasoned allowlist, never a glob; an in-flight read keeps its registered design. This file shows both forms and is exempt by an exact, reasoned row. Worked fixtures: `tests/fixtures/fit-venue/`.

**What the gate cannot check, which the readout owns.**

- **Units that travel.** A setting on an input that differs by venue is written in venue-neutral units: funding per hour, never per settlement; volume and open interest as a percentile of the coin's own history on that venue. A raw-unit threshold fitted on Binance is a spec defect.
- **Venue facts stay per venue.** Fees, funding interval, tick size and the listing set are facts, not settings; each venue keeps its own.
- **Every check venue is reported.** The readout reports each check venue's result on the frozen settings. A gap between venues is a finding, never an input to the fit.
- **No Binance listing.** A coin Binance doesn't list runs the same settings, and its result is reported as `no Binance test`. Another venue is never fitted to fill the gap.
- **Open interest history.** Binance's REST open-interest history (`/futures/data/openInterestHist`) serves only the latest month, so open interest older than one month comes from the bulk `data/futures/um/daily/metrics/` files on data.binance.vision.

_Origin: `OPS-PREREG-FIT-VENUE-GATE-W1`. Mr.1's ruling of 2026-11-18 (vault `Cowork-Playbook.md` → `## Backtest & forward test`) made Binance the one fit venue for every backtest and forward test. A playbook rule binds only the sessions that read it, so this section makes a non-Binance fit an unlandable registration._

## 4f. Expectancy studies — brackets, fees and baseline, declared (GATED)

**A trade call's net expectancy exists only per bracket, only after a stated cost, and only against what a random entry on the same bracket earns.** get_trade_call returns no stop and no target, so the expectancy of a call is its expectancy under one exit rule. The cost in R is the round-trip fee over the stop, so the same call on a tighter stop pays more of its edge in fees. And on a driftless walk a random entry reaches a target of k stops before its stop with probability 1/(1 + k): before fees random entries break even at every R:R, and after fees they lose the cost. An R:R changes the shape of the results, never the edge, so a study's E is read against the same-bracket random entry, never against zero alone.

**The quantities.** One module computes them, and no study re-derives them: `src/scripts/expectancy/expectancy.ts`.

- **R**: +k on the target, −1 on the stop, the mark-to-market return over the stop at the hold end. A bar that touches both barriers has no R; it is dropped and counted.
- **c**: (2 × the venue's per-side fee + the declared slippage) ÷ the trade's own stop, all in percent. The fee is the venue's row in `src/lib/venue-fees.ts`; a venue with no row is unpriced, never priced at a default.
- **E** = mean(R − funding in R − c), funding per trade and by side. The break-even target rate is p* = (1 + c̄) ÷ (1 + k).
- **The claim a cell proves**: LB(E) > 0 and LB(E − E_random) > 0, one-sided at the registered α, clustered by the UTC day of entry, with n_eff beside n. On any non-finite or unpriced input, against a baseline that is not matched (below), or under either floor, the reading is INDETERMINATE.
- **Two floors, both declared with the registration's §5 floors, neither with a default.** The floor in **trades** is n_eff, the day-clustered design-effect count. The floor in **days** is the cell's scored UTC days, its clusters, and it is never declared below `CLUSTER_EDGE_CONTRACT.minClusters` in `src/scripts/dwr-cluster-edge.ts`, the estate's one cluster floor (§5). The trade floor alone cannot stop a reading on two or three days: n_eff equals n whenever the day correlation is not positive, and a bound from two or three resampled days is the worst day's mean. Fewer days than the declared floor reads INDETERMINATE, under-clustered.

The bracket menu is frozen in `src/scripts/expectancy/brackets.ts`: the regime diagnostic's shapes at each of its holds, imported from `src/scripts/regime-diag/diag-spec.ts`, plus two extras at k = 3 (`X1` 1 % / 3 %, `X2` 1σ_H / 3σ_H) at every hold. A bracket id names a shape at a hold: `S2@24h`, `X2@0.5h`.

**The trigger is declared, never sniffed.** A registration that studies net expectancy carries one line, at the start of a line, starting `EXPECTANCY_STUDY:`. A registration without it is not an expectancy study and §4f does not apply to it. A declaring registration carries exactly one line of each of the three declarations:

```
EXPECTANCY_STUDY: <the study, in a phrase>
BRACKET_MENU: S2@24h, S5@24h, X1@24h, X2@24h
FEE_TIER: taker · BINANCE, BYBIT, OKX, BITGET
BASELINE: same-bracket random entry · match: coin, venue, entry day, side mix, bracket · seed: <seed>
```

- **`BRACKET_MENU:`** names every bracket the study reads, by id; every id must resolve through `bracketById`. An id outside the menu is refused, never read as its nearest neighbour; a new bracket enters the menu in its own wave first.
- **`FEE_TIER:`** names `taker` or `maker`, then the venues whose fee rows price the round trip; each must have a row in `src/lib/venue-fees.ts`. Slippage has no measured figure, so the registration states its assumption in its own text.
- **`BASELINE:`** names the `same-bracket random entry`, its match keys — `coin`, `entry day`, `side mix` and `bracket`, each required, and `venue`, which the module matches in every study; more allowed — and its `seed`. The module matches seven keys in every study: **coin**, **venue**, **side** and **UTC day** (the stratum), the **bracket** (one id, its k, and a fixed-% bracket's stop), the fee **tier** (one per study) and the declared **slippage** (one value per stratum across both arms). The match is stratum for stratum. A stratum is (UTC day of entry, venue, coin, side), and the bench draws one whole multiple **m** ≥ 1 of random entries per real entry, inside that entry's stratum: n_random = m · n_cell in every stratum, counted over entries, and no stratum in one arm only. A multi-venue study stays legal. The random arm also carries the cell's bracket, its fixed stop (a σ bracket's stop is each entry's own), its fee tier, and one declared slippage per stratum.
- **The null is stratum-weighted.** Entries that touch both barriers drop out of the two arms unevenly, so matched entries do not make matched scored mixes. Each day's null is the sum over that day's strata of the cell's scored count in the stratum times the random arm's scored mean there: the null carries the cell's own scored mix. Then the comparator's own delta is zero by construction — day mix, venue fees, coin, side and the drops alike: a random arm with the cell's per-stratum outcomes gives E − E_random = 0 exactly. A stratum where the cell scored and every random entry touched both barriers has no null. `versusBaseline` reads such a stratum, or a baseline matched any other way, as INDETERMINATE.

The separator is free and tokens may be backticked. A mention mid-line, indented or quoted is not a declaration.

**What the gate checks** — presence and shape, never truth. `expectancyStudyVerdict` in `tests/unit/preregistration-support-stress-test.test.ts` scans every registration that carries the declaration. It fails one that declares the study twice; lacks any of the three lines or carries one twice; has an empty menu or an id `bracketById` does not resolve; has a fee tier that is not `taker` or `maker`, names no venue, or names a venue with no fee row; or has a baseline that is not the same-bracket random entry, lacks a match key, or names no seed. Whether the bench really drew that baseline with that seed is the declaring wave's own audit. Worked fixtures, one per outcome: `tests/fixtures/expectancy-study/`. This file shows the declarations and is exempt by an exact, reasoned row.

_Origin: `AOE-EXPECTANCY-CORE-W1` (ARC-AOE-AUTOTUNE T1), completed by `AOE-EXPECTANCY-CORE-W1-R2` (the stratum-weighted null and the floor in days). The arc's goal is net expectancy, and a win rate alone is not a standard: a low win rate at a high R:R and a high one at 1:1 can both be positive, or both negative, after fees. Each omission makes an E unreadable — no bracket, no R; no fee tier, a gross E; no baseline, no way to tell an edge from what any entry on that bracket earns — so this section makes all three a precondition of registration._

## 5. Floors and power — before the pull, in the independence unit

State the cluster floor (never a row floor) and the power at the effect the study is powered for, with the instrument beside the number: the standard error's source, how it scales with the cluster count, and any calibration applied. An increment that cannot reach the floor returns `indeterminate — underpowered`, with the size and the date that would resolve it. That branch is registered, not improvised.

## 6. Decision rule — three states, with the sign expected under each

`attributable` / `not-attributable — cause named` / `indeterminate — cause named`, per hypothesis, then one line. A **null counts only when the interval can exclude the in-sample estimate at the registered floor**; below it the result is underpowered, not negative. Magnitude shrinkage between a discovery estimate and an out-of-sample estimate is expected and is reported explicitly; the out-of-sample figure is the usable one.

## 7. The post-result respecification test

Before applying a corrected check to a corpus that has already been read, ask: **would this respecification have been proposed had the check passed?** If not, it is a garden-of-forking-paths move however sound the statistics. The correction is then registered and applied to **data nobody has seen**, and the corrected in-sample value is disclosed under §2 as seen and not a test input.

## 8. Deviations, quarantine, publication

A deviation from the registration is recorded as a deviation with its reason, never absorbed. Third-consumer terms hold where the corpus is quarantined (`hold_decision_labels`: own hypotheses, never cited for or against the HOLD-discipline hypothesis, nothing to public copy). Figures are vault-only.

## 9. Inheritors — named

`EDGE-HOLD-DISCIPLINE-W{NEXT}` (the §3 test of `audits/hold-decision-preregistration-2026-08-26.md`, earliest answer ~2026-10-07) · `EDGE-SCORING-LADDER-REDESIGN-W2` and its W2A pre-registration · `EDGE-BUY-ARM-DRAIN-W{NEXT}` · `OPS-TRACK-RECORD-BAND-DECISION-W{NEXT}` (`band_signals`, gated on a resolved-row count) · every successor of `EDGE-SELL-ATTRIBUTION-CENTERED-CHECK-W1` · every future study on `hold_decision_labels`, `band_signals`, or any corpus conditioned on a selection event · for §4c, every registration that declares a floor, every readout-canary contract, and per-cell floors such as `SIGNAL-VERDICT-RULE-REGISTRY-W1`'s · for §4d, ARC-REGIME-ACCURACY T3 (the regime diagnostic backtest) and each of T6's challenger rounds, and every future served-rule study: the get_trade_call scorer, the verdict rule, a served support or resistance level · for §4e, every future backtest and forward test, first among them the regime-accuracy backtest behind the track record, the S/R zone-method replay test, verdict-rule registry cell flips, the odds recalibration rungs, and any AOE successor · for §4f, ARC-AOE-AUTOTUNE T4 (the Binance baseline bench: the served call's net E per timeframe × side × bracket against same-bracket random entries), T5 (the ceiling per cell), T6 (the condition registry's scorer) and T7 (the promotion gate), and every future study that reads an expectancy, an expected R or a win rate against its break-even.
