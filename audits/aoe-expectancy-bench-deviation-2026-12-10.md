# AOE-EXPECTANCY-BENCH-W1 — deviation: BINANCE's skeleton and read, rebound (2026-12-10)

**Wave:** `AOE-BINANCE-REBIND-W1` (ARC-AOE-AUTOTUNE T16) · **Deviates from:** `audits/aoe-expectancy-bench-preregistration-2026-12-05.md` (T4) · **Procedure:** `audits/PREREGISTRATION-PROCEDURE.md` §2, §7, §8 · **Code:** `src/scripts/expectancy/bench/bench-spec.ts` `BINANCE_REBIND`

This file is methodology only. It carries no figure. Every figure derived under it lives in the private vault; the code repo is public.

## 1. What deviates, and why

T4's registration pins BINANCE's realized skeleton by its sha256 (`REGISTERED.skeletonSha`). Binance republished its daily metrics archive on 2026-12-04 and on 2026-12-07. Since then that skeleton can no longer be rebuilt from the archive Binance serves, and the bytes it was built from are gone.

A rebuild from the archive as fetched on 2026-12-08 differs from it in the per-coin files of five coins only: COW, HOOD, INTC, XAU and ZORA. Every other per-coin file is byte-equal.

This is a deviation, recorded with its reason and never absorbed (§8). It is not a new pre-registration: the rebind would not have been proposed had the skeleton check passed (§7).

REBIND_SKELETON: `f69cc1b1038a9e953f84132f543dbd89932b29b39b617a1c8a3fe40d2be0a95c` supersedes `95f9a755ac9bf7800fab701546e769bb7be1b26f4ad8fc4c019dd2b788a6f12c`

REBIND_READ: `read-r3-BINANCE-20261210.json` `5020817030bb3a94df0163f53b095aecb7d6c4be5581e800b644e083cd2e5daf`

## 2. The rebind, in code

- `REGISTERED` stays byte-unchanged. Its registrationSha binds T5's ceiling, T7's gate and BYBIT's read, and none of them moves.
- `BINANCE_REBIND` (bench-spec.ts) is one frozen constant beside it: this file's path, the superseded skeleton sha, the rebound one, and BINANCE's read on it (`REBIND_READ` above, pinned at the wave's second land; null before). It applies to the registration whose skeleton sha it supersedes.
- The skeleton check for BINANCE (bench-pass.ts `skeletonShaRefusal`) takes the rebound sha, and refuses the superseded one by name.
- T4's read output for BINANCE (ceiling-pass.ts `t4ReadPinOf`, through which `t4CellsOf` reads it) is `BINANCE_REBIND.read`. While that is null, BINANCE is refused INDETERMINATE, naming this rebind; it is never read from the superseded read (`read-r2`). A pinned read must name the rebound skeleton. BYBIT keeps `CEILING_REGISTERED.t4Reads`.
- The condition-registry readout (registry-render.ts `renderResults`) takes the same pin through `t4ReadPinOf`, so no consumer reads `read-r2` for BINANCE.
- Operational only, no setting moves: the read's eval reads each cell's shard files, in shard order, into one array and sorts it in place (bench-read.ts `sortRecordsInPlace`, the order `sortRecords` applies), and `--sweep-records` (off by default) removes each hold's record files once that hold is evaluated. `--lean-eval` (off by default; it needs node --expose-gc) holds each cell's random arm out of the heap: its records go to a scratch file in the hold dir, which `versusBaseline` reads by iteration only, in chunks (bench-pass.ts `withLeanArms`, the design of registry-lean.ts). Under `--lean-eval`, a hold dir's leftover scratch files (a killed read skips its cleanup) are removed before the hold's first cell. The rows are byte-identical to the eval's before any of them.

## 3. The new reference — registered before any new BINANCE figure is computed

- BINANCE's reference read becomes `read-r3`: T4's read code at origin/main, on the rebound skeleton built from the 2026-12-08 snapshot. It replaces `read-r2` for every later BINANCE rerun, whatever the diff in §6 shows. No coin is dropped.
- The snapshot is the archive as fetched on 2026-12-08, pinned by the six lists' sha256s (§4). A later republish changes nothing: reruns read the kept snapshot, never the live archive.
- The diff of `read-r3` against `read-r2` is disclosure, not a test of the new read. Its one test is attribution (§6).
- `read-r3` was produced by the committed CLI at the first land (`bench-run.ts read --jobs 1 --sweep-records --lean-eval`) twice, from two skeleton passes in two run dirs; the two outputs are byte-equal, and that output is `REBIND_READ`.

## 4. The snapshot — six lists

| list | sha256 |
|---|---|
| `BINANCE-klines-1m-sha256-20261208.txt.gz` | `922111c77a21c417c378c5f5b3968719c67aa984f143debe01b1ac4c1dece557` |
| `BINANCE-klines-1m-daily-sha256-20261208.txt.gz` | `81b0036127172caba8a71176e49f0f914dbc556cf6c3fec126127a50d83ff0c9` |
| `BINANCE-funding-sha256-20261208.txt.gz` | `73536b5121237184818069f19989d26d7e1d6dd8a46c27b5e2748df21a0c0320` |
| `BINANCE-metrics-sha256-20261208.txt.gz` | `fdc3ca558465e2afb494602d77d69eadf4660db84277dbfd52436783ced766a4` |
| `BINANCE-grid-sha256-20261208.txt.gz` | `a28ca1095483ff816a0ed562ed31b9f2d8a8a132186a66c4ae8f508f2c4b13b2` |
| `BINANCE-run1-sha256-20261208.txt.gz` | `31040632ffe69893698c602dfc9b2f2d6aecba21156a995834e3ad192aa1e9a3` |

## 5. Prior examination (§2)

| figure | class |
|---|---|
| T4's read of BINANCE (`read-r2`): every cell's status, E, ΔE and bounds | seen — not a test input |
| `read-r3`: every cell's status, E, ΔE and bounds, and its diff against `read-r2` | seen — not a test input |
| which per-coin skeleton files of the rebuild differ from the registered skeleton's | cardinality |

`read-r3` covers a corpus already read through `read-r2`. Its in-sample values are disclosed as seen, and are never a test input. Tests of BINANCE hypotheses rest on data nobody has seen: T10's live labels.

## 6. The attribution test

Every BINANCE read cell that none of COW, HOOD, INTC, XAU and ZORA feeds — by a call, or by a baseline stratum the cell's random entries draw from — must equal `read-r2` exactly, field for field. Any other change halts the wave: the bench moved, not the data. A cell whose contributing coins the bench cannot name is reported INDETERMINATE, and the wave stops for a ruling.

## Support stress-test

| check | evaluation point | support / cardinality fact (probed live) | verdict |
|---|---|---|---|
| attribution: `read-r3` equals `read-r2` on every cell none of the five coins feeds | the BINANCE read cells that no call and no baseline stratum of COW, HOOD, INTC, XAU or ZORA reaches | counted in CH3 from the rebound skeleton's per-coin calls and strata, before the diff is read | ≥ 1 such cell → inside; 0 → UNDEFINED, not passed |
