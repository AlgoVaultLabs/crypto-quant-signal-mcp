#!/usr/bin/env bash
# aoe-route-switch-proof.sh — AOE-ROUTER-W1 (ARC-AOE-AUTOTUNE T9): the post-switch proof that the committed AOE routes
# are what prod serves and stamps, and that nothing else is. It follows verdict-rule-switch-proof.sh.
#
# Runs from a repo checkout on the Mac, after the mcp-server container was recreated with AOE_ROUTER_SERVE=1. ONE
# `BEGIN READ ONLY` transaction as `aoe_readonly` (ssh → docker exec -i <postgres> psql), the read-only token printed
# first. It reads FEATURE columns only: the served side, the cell, the stamp, the config id and the call-time capture.
# Never an outcome or label column; the self-test pins the emitted SQL word for word.
#
# A routed row is a signals row whose rule_config_id carries a route's suffix (src/lib/aoe-router.ts). Since --since
# (epoch seconds; pass T_SWITCH = the new mcp-server container's StartedAt):
#   wrong_id        rows whose rule_config_id is neither --expect nor --expect + a live route's suffix (NULL included)
#   route_outside   routed rows not shown to be in a live route's cell: its venue and timeframe, its base side, served as
#                   the other side. The base side is the one the current rule chose, read from the row's scorer capture
#                   (verdict_f under stamp 3, else verdict_m), so a routed row with no scorer row counts as outside.
#   route_missed    unrouted rows in a live route's cell whose base side is the route's, by the side served or by the same
#                   capture: a call left unflipped, or one flipped under the bare id, which the scorer would misread.
#                   Every signals row is at or above the trackable floor, the only floor a route may have, so a live
#                   route admits each of them.
#   row_off_capture   rows that do not match their own scorer capture, in every cell: another verdict_rule_version (a
#                   missing one included) or, unrouted, another side. A row with no capture counts, for nothing then says
#                   what the rule chose. This is what sees a call flipped where no route is live.
#   capture_off_rule   scorer captures (signal_scorer_inputs) that do not hold the rule's own call: an id that is not the
#                   bare --expect (NULL included), or a side that is not the one the rule chose. A route changes the
#                   signals row alone; verdict-rule-gate.py reads the live rule off the capture's side.
#   route_served_<venue>_<tf>_<side>   routed rows in that route's cell, one per (signal_hash, exchange): the positive
#                   evidence, one COUNT per routed cell, so a busy cell cannot fill a quiet one's floor.
#
# Verdict — exactly one terminal line; callers gate on the TOKEN, never the exit code:
#   SWITCH_PROOF=PASS           exit 0   the first five are 0 and every route_served_* ≥ 30
#   SWITCH_PROOF=FAIL           exit 1   any of the first five is non-zero (FAIL outranks every thin counter)
#   SWITCH_PROOF=INDETERMINATE  exit 3   a route_served_* < 30, no route named, or the host, the query or its output
#                                        could not be read
#
# Usage: ops/scripts/aoe-route-switch-proof.sh --since <epoch> --expect <base rule_config_id> --routes <route,...|none>
#        ops/scripts/aoe-route-switch-proof.sh --self-test
#   --routes is what `route-propose` prints: <venue>.<tf>.<long|short>.<condition_id> for EVERY live route (a route left
#   out counts its rows as wrong_id and route_outside).
# After a rollback pass --routes none: the first five counters then say that no row was routed, every id is the base one
# and every row is the rule's own call. With no routed cell there is nothing to prove, so it reads INDETERMINATE by
# construction (stated, not hidden).
set -uo pipefail

RO_TOKEN='TOKEN current_user=aoe_readonly transaction_read_only=on'
HOST='root@204.168.185.24'
KEY="$HOME/.ssh/algovault_deploy"
PG_CTR='crypto-quant-signal-mcp-postgres-1'
SERVED_FLOOR=30
STRICT=(wrong_id route_outside route_missed row_off_capture capture_off_rule)

# routes_of <route,...|none> → one route per line ('' for none), or returns 1 on anything malformed or on two routes of
# one cell. Strict whitelist: each part is spliced into SQL and into a counter name.
routes_of() {
  local spec="$1" r cells=' ' parts=()
  local one='[A-Z0-9]+\.[0-9]{1,2}[mhd]\.(long|short)\.[0-9a-f]{64}'
  [ "$spec" = none ] && return 0
  [[ "$spec" =~ ^$one(,$one)*$ ]] || return 1
  IFS=',' read -r -a parts <<< "$spec"
  for r in "${parts[@]}"; do
    case "$cells" in *" ${r%.*} "*) return 1 ;; esac
    cells="$cells${r%.*} "
    echo "$r"
  done
}

# served_name <route> → its counter: route_served_BINANCE_2h_short
served_name() { local cell="${1%.*}"; echo "route_served_${cell//./_}"; }

# proof_sql <since> <expect> <routes, one per line> → the whole read-only session on stdout.
proof_sql() {
  local since="$1" expect="$2" r list='' per_route=''
  for r in $3; do
    list="${list:+$list,}'$r'"
    per_route="$per_route
UNION ALL SELECT 'COUNT $(served_name "$r")=' || (SELECT count(DISTINCT (signal_hash, exchange)) FROM j WHERE in_cell AND suffix = '.aoe.$r')"
  done
  cat <<SQL
BEGIN READ ONLY;
SET LOCAL statement_timeout = '120s';
SELECT 'TOKEN current_user=' || current_user || ' transaction_read_only=' || current_setting('transaction_read_only');
WITH live AS (
  SELECT '.aoe.' || r AS suffix, split_part(r, '.', 1) AS venue, split_part(r, '.', 2) AS tf,
         CASE split_part(r, '.', 3) WHEN 'long' THEN 'BUY' ELSE 'SELL' END AS base_signal
  FROM unnest(ARRAY[$list]::text[]) AS r
), s AS (
  SELECT signal, timeframe, signal_hash, exchange, verdict_rule_version AS v, rule_config_id,
         position('.aoe.' IN coalesce(rule_config_id, '')) > 0 AS routed, substr(rule_config_id, 65) AS suffix
  FROM signals WHERE created_at >= $since
), c AS (
  SELECT s.*, ssi.signal AS captured, ssi.verdict_rule_version AS captured_v, CASE WHEN s.v = 3 THEN ssi.verdict_f ELSE ssi.verdict_m END AS rule_side
  FROM s LEFT JOIN signal_scorer_inputs ssi ON ssi.signal_hash = s.signal_hash AND ssi.exchange = s.exchange
), j AS (
  SELECT c.*, c.exchange = live.venue AND c.timeframe = live.tf AND c.signal <> live.base_signal AND c.rule_side = live.base_signal AS in_cell
  FROM c LEFT JOIN live ON live.suffix = c.suffix
)
SELECT 'COUNT rows=' || (SELECT count(*) FROM s)
UNION ALL SELECT 'COUNT wrong_id=' || (SELECT count(*) FROM s WHERE rule_config_id IS DISTINCT FROM '$expect' AND NOT EXISTS (SELECT 1 FROM live WHERE s.rule_config_id = '$expect' || live.suffix))
UNION ALL SELECT 'COUNT route_outside=' || (SELECT count(*) FROM j WHERE routed AND in_cell IS NOT TRUE)
UNION ALL SELECT 'COUNT route_missed=' || (SELECT count(*) FROM j WHERE NOT routed AND EXISTS (SELECT 1 FROM live WHERE j.exchange = live.venue AND j.timeframe = live.tf AND live.base_signal IN (j.signal, j.rule_side)))
UNION ALL SELECT 'COUNT row_off_capture=' || (SELECT count(*) FROM j WHERE captured IS NULL OR v IS DISTINCT FROM captured_v OR (NOT routed AND signal <> captured))
UNION ALL SELECT 'COUNT capture_off_rule=' || (SELECT count(*) FROM signal_scorer_inputs WHERE decided_at >= $since AND (rule_config_id IS DISTINCT FROM '$expect' OR signal IS DISTINCT FROM CASE WHEN verdict_rule_version = 3 THEN verdict_f ELSE verdict_m END))$per_route;
ROLLBACK;
SQL
}

# parse_counts <output-file> <routes> → prints `name=value` for rows, each strict counter and each route's served count;
# returns 1 unless the token line is the read-only token and every counter appears exactly once as a non-negative
# integer. Output we were handed and could not parse is never a zero.
parse_counts() {
  local f="$1" r name n val served=''
  [ -r "$f" ] || return 1
  [ "$(grep -c '^TOKEN ' "$f")" -eq 1 ] && grep -qxF "$RO_TOKEN" "$f" || return 1
  for r in $2; do served="$served $(served_name "$r")"; done
  for name in rows "${STRICT[@]}" $served; do
    n="$(grep -c "^COUNT $name=" "$f")"
    [ "$n" -eq 1 ] || return 1
    val="$(sed -n "s/^COUNT $name=//p" "$f")"
    [[ "$val" =~ ^[0-9]+$ ]] || return 1
    echo "$name=$val"
  done
}

indeterminate() { printf '[route-proof] %s\n' "$1" >&2; echo 'SWITCH_PROOF=INDETERMINATE'; return 3; }

# decide <parsed name=value lines | 'ind:<why>'> <routes> → prints the verdict line, returns its code.
decide() {
  local parsed="$1" name val r red='' thin=''
  case "$parsed" in ind:*) indeterminate "cannot verify: ${parsed#ind:}"; return 3 ;; esac
  for name in "${STRICT[@]}"; do
    val="$(printf '%s\n' "$parsed" | sed -n "s/^$name=//p")"
    [[ "$val" =~ ^[0-9]+$ ]] || { indeterminate "cannot verify: $name"; return 3; }
    [ "$val" -eq 0 ] || red="$red $name=$val"
  done
  for r in $2; do
    name="$(served_name "$r")"
    val="$(printf '%s\n' "$parsed" | sed -n "s/^$name=//p")"
    [[ "$val" =~ ^[0-9]+$ ]] || { indeterminate "cannot verify: $name"; return 3; }
    [ "$val" -ge "$SERVED_FLOOR" ] || thin="$thin $name=$val"
  done
  if [ -n "$red" ]; then printf '[route-proof] FAIL:%s\n' "$red" >&2; echo 'SWITCH_PROOF=FAIL'; return 1; fi
  [ -n "$2" ] || { indeterminate 'clean, and no route was named: nothing to prove'; return 3; }
  [ -z "$thin" ] || { indeterminate "below the floor of $SERVED_FLOOR:$thin — clean so far, too thin to prove"; return 3; }
  echo 'SWITCH_PROOF=PASS'; return 0
}

self_test() {
  local fails=() tmp out code sql k id a b two
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/route-proof.XXXXXX")" || { echo 'SWITCH_PROOF_SELF_TEST=INDETERMINATE'; return 3; }
  id="$(printf 'a%.0s' {1..64})"
  a="BINANCE.2h.short.$id"; b="BINANCE.1h.long.$id"
  two="$(routes_of "$a,$b")" || fails+=('routes_of refused two good routes')
  fixture() { # fixture <file> <token> name=value...
    local f="$1" tok="$2"; shift 2
    { echo "$tok"; for kv in "$@"; do echo "COUNT $kv"; done; } > "$f"
  }
  expect_verdict() { # expect_verdict <label> <want-token> <want-code> <file> <routes>
    local p; p="$(parse_counts "$4" "$5")" || p='ind:parse'
    out="$(decide "$p" "$5" 2>/dev/null)"; code=$?
    [ "$out" = "SWITCH_PROOF=$2" ] && [ "$code" -eq "$3" ] || fails+=("$1: got '$out' exit $code, want SWITCH_PROOF=$2 exit $3")
  }
  local clean=(rows=900 wrong_id=0 route_outside=0 route_missed=0 row_off_capture=0 capture_off_rule=0) s2=route_served_BINANCE_2h_short s1=route_served_BINANCE_1h_long

  # ── decide, both ways: PASS needs the five strict zeros AND every route's floor; any strict non-zero is FAIL ──
  fixture "$tmp/pass" "$RO_TOKEN" "${clean[@]}" $s2=30 $s1=30;   expect_verdict 'both routes at the floor' PASS 0 "$tmp/pass" "$two"
  fixture "$tmp/one" "$RO_TOKEN" "${clean[@]}" $s2=500 $s1=29;   expect_verdict 'one route below its own floor' INDETERMINATE 3 "$tmp/one" "$two"
  fixture "$tmp/zero" "$RO_TOKEN" rows=0 wrong_id=0 route_outside=0 route_missed=0 row_off_capture=0 capture_off_rule=0 $s2=0 $s1=0
  expect_verdict 'empty corpus is never PASS' INDETERMINATE 3 "$tmp/zero" "$two"
  fixture "$tmp/none" "$RO_TOKEN" "${clean[@]}";                 expect_verdict 'no route is never PASS' INDETERMINATE 3 "$tmp/none" ''
  for k in wrong_id route_outside route_missed row_off_capture capture_off_rule; do
    local row=() kv
    for kv in "${clean[@]}"; do [ "${kv%%=*}" = "$k" ] && row+=("$k=1") || row+=("$kv"); done
    fixture "$tmp/red-$k" "$RO_TOKEN" "${row[@]}" $s2=500 $s1=500;  expect_verdict "$k=1 with ample evidence" FAIL 1 "$tmp/red-$k" "$two"
    fixture "$tmp/thin-$k" "$RO_TOKEN" "${row[@]}" $s2=0 $s1=0;     expect_verdict "$k=1 outranks a thin route" FAIL 1 "$tmp/thin-$k" "$two"
    fixture "$tmp/back-$k" "$RO_TOKEN" "${row[@]}";                 expect_verdict "$k=1 with no route named" FAIL 1 "$tmp/back-$k" ''
  done
  # ── parse refuses what it cannot read: never a zero ──
  fixture "$tmp/tok" 'TOKEN current_user=algovault_app transaction_read_only=off' "${clean[@]}" $s2=500 $s1=500
  expect_verdict 'a non-read-only token' INDETERMINATE 3 "$tmp/tok" "$two"
  fixture "$tmp/notok" 'no token here' "${clean[@]}" $s2=500 $s1=500;  expect_verdict 'a missing token' INDETERMINATE 3 "$tmp/notok" "$two"
  fixture "$tmp/miss" "$RO_TOKEN" "${clean[@]}" $s2=500;               expect_verdict "a missing route's counter" INDETERMINATE 3 "$tmp/miss" "$two"
  fixture "$tmp/strict" "$RO_TOKEN" rows=9 wrong_id=0 route_missed=0 row_off_capture=0 capture_off_rule=0 $s2=500 $s1=500
  expect_verdict 'a missing strict counter' INDETERMINATE 3 "$tmp/strict" "$two"
  fixture "$tmp/dup" "$RO_TOKEN" "${clean[@]}" $s2=500 $s2=1 $s1=500;  expect_verdict 'a duplicated counter' INDETERMINATE 3 "$tmp/dup" "$two"
  fixture "$tmp/nan" "$RO_TOKEN" "${clean[@]}" $s2=lots $s1=500;       expect_verdict 'a non-integer counter' INDETERMINATE 3 "$tmp/nan" "$two"
  : > "$tmp/empty";                                                    expect_verdict 'empty output (ssh/psql died)' INDETERMINATE 3 "$tmp/empty" "$two"
  expect_verdict 'an unreadable file' INDETERMINATE 3 "$tmp/does-not-exist" "$two"

  # ── the --routes whitelist: it is spliced into SQL ──
  [ "$two" = "$a"$'\n'"$b" ] || fails+=("routes_of did not render both routes: '$two'")
  { routes_of none >/dev/null && [ -z "$(routes_of none)" ]; } || fails+=('routes_of none is not the empty list')
  for k in '' "$a," ",$a" "$a,$a" "$a,BINANCE.2h.short.${id/a/b}" "$a,none" "${a%a}" "${a}a" "${a/short/SELL}" "${a/BINANCE/binance}" ".aoe.$a" "$a'; DROP TABLE signals; --" "$a $b"; do
    routes_of "$k" >/dev/null 2>&1 && fails+=("routes_of accepted '$k'")
  done
  # A function shadows the binary for these calls only, so a refusal that regressed cannot reach the host.
  ssh() { : > "$tmp/ssh-reached"; cat >/dev/null; return 99; }
  expect_refused() { # expect_refused <label> <run_proof args...>: INDETERMINATE exit 3 AND the host never reached
    local label="$1" got; shift
    rm -f "$tmp/ssh-reached"
    got="$(run_proof "$@" 2>/dev/null)"; code=$?
    [ "$got" = 'SWITCH_PROOF=INDETERMINATE' ] && [ "$code" -eq 3 ] || fails+=("$label: got '$got' exit $code, want SWITCH_PROOF=INDETERMINATE exit 3")
    [ ! -e "$tmp/ssh-reached" ] || fails+=("$label: reached the host before refusing")
  }
  expect_refused '--routes missing' --since 1700000000 --expect "$id"
  expect_refused 'a malformed --routes' --since 1700000000 --expect "$id" --routes 'BINANCE.2h.short'
  expect_refused 'a routed id as --expect' --since 1700000000 --expect "$id.aoe.$a" --routes "$a"
  expect_refused 'a malformed --since' --since 2026-12-15 --expect "$id" --routes "$a"
  expect_refused 'an unknown argument' --since 1700000000 --expect "$id" --routes "$a" --force yes

  # ── a whole run, to each verdict: the shadow now answers as the host would. Without this, nothing above notices a run
  #    that prints PASS whatever it read ──
  ssh() { cat >/dev/null; cat "$tmp/answer"; }
  expect_run() { # expect_run <label> <want-token> <want-code> <what the host answers>
    local got; cp "$4" "$tmp/answer"
    got="$(run_proof --since 1700000000 --expect "$id" --routes "$a,$b" 2>/dev/null)"; code=$?
    [ "$got" = "SWITCH_PROOF=$2" ] && [ "$code" -eq "$3" ] || fails+=("a run, $1: got '$got' exit $code, want SWITCH_PROOF=$2 exit $3")
  }
  head -n 4 "$tmp/pass" > "$tmp/cut"
  expect_run 'good counts' PASS 0 "$tmp/pass"
  expect_run 'one strict counter at 1' FAIL 1 "$tmp/red-row_off_capture"
  expect_run 'output cut short' INDETERMINATE 3 "$tmp/cut"
  unset -f ssh

  # ── the bypassed artifact: the SQL the seam above never runs. Every line of it, word for word: a counter whose rule
  #    changes must be changed here too. What the rules MEAN is proven on a real Postgres by
  #    tests/unit/aoe-route-switch-proof.test.ts ──
  sql="$(proof_sql 1700000000 "$id" "$two")"
  cat > "$tmp/want" <<WANT
BEGIN READ ONLY;
SET LOCAL statement_timeout = '120s';
SELECT 'TOKEN current_user=' || current_user || ' transaction_read_only=' || current_setting('transaction_read_only');
WITH live AS (
  SELECT '.aoe.' || r AS suffix, split_part(r, '.', 1) AS venue, split_part(r, '.', 2) AS tf,
         CASE split_part(r, '.', 3) WHEN 'long' THEN 'BUY' ELSE 'SELL' END AS base_signal
  FROM unnest(ARRAY['$a','$b']::text[]) AS r
), s AS (
  SELECT signal, timeframe, signal_hash, exchange, verdict_rule_version AS v, rule_config_id,
         position('.aoe.' IN coalesce(rule_config_id, '')) > 0 AS routed, substr(rule_config_id, 65) AS suffix
  FROM signals WHERE created_at >= 1700000000
), c AS (
  SELECT s.*, ssi.signal AS captured, ssi.verdict_rule_version AS captured_v, CASE WHEN s.v = 3 THEN ssi.verdict_f ELSE ssi.verdict_m END AS rule_side
  FROM s LEFT JOIN signal_scorer_inputs ssi ON ssi.signal_hash = s.signal_hash AND ssi.exchange = s.exchange
), j AS (
  SELECT c.*, c.exchange = live.venue AND c.timeframe = live.tf AND c.signal <> live.base_signal AND c.rule_side = live.base_signal AS in_cell
  FROM c LEFT JOIN live ON live.suffix = c.suffix
)
SELECT 'COUNT rows=' || (SELECT count(*) FROM s)
UNION ALL SELECT 'COUNT wrong_id=' || (SELECT count(*) FROM s WHERE rule_config_id IS DISTINCT FROM '$id' AND NOT EXISTS (SELECT 1 FROM live WHERE s.rule_config_id = '$id' || live.suffix))
UNION ALL SELECT 'COUNT route_outside=' || (SELECT count(*) FROM j WHERE routed AND in_cell IS NOT TRUE)
UNION ALL SELECT 'COUNT route_missed=' || (SELECT count(*) FROM j WHERE NOT routed AND EXISTS (SELECT 1 FROM live WHERE j.exchange = live.venue AND j.timeframe = live.tf AND live.base_signal IN (j.signal, j.rule_side)))
UNION ALL SELECT 'COUNT row_off_capture=' || (SELECT count(*) FROM j WHERE captured IS NULL OR v IS DISTINCT FROM captured_v OR (NOT routed AND signal <> captured))
UNION ALL SELECT 'COUNT capture_off_rule=' || (SELECT count(*) FROM signal_scorer_inputs WHERE decided_at >= 1700000000 AND (rule_config_id IS DISTINCT FROM '$id' OR signal IS DISTINCT FROM CASE WHEN verdict_rule_version = 3 THEN verdict_f ELSE verdict_m END))
UNION ALL SELECT 'COUNT route_served_BINANCE_2h_short=' || (SELECT count(DISTINCT (signal_hash, exchange)) FROM j WHERE in_cell AND suffix = '.aoe.$a')
UNION ALL SELECT 'COUNT route_served_BINANCE_1h_long=' || (SELECT count(DISTINCT (signal_hash, exchange)) FROM j WHERE in_cell AND suffix = '.aoe.$b');
ROLLBACK;
WANT
  printf '%s\n' "$sql" > "$tmp/got"
  out="$(diff "$tmp/want" "$tmp/got")" || fails+=("the emitted SQL is not the pinned one:"$'\n'"$out")
  grep -qiE 'outcome_|label|pfe_|mae_|price|return_1candle' "$tmp/got" && fails+=('SQL names an outcome, price or label column — sealed holdout')
  proof_sql 1700000000 "$id" '' | grep -qF "FROM unnest(ARRAY[]::text[]) AS r" || fails+=('--routes none does not render an empty route list')

  rm -rf "$tmp"
  if [ "${#fails[@]}" -gt 0 ]; then
    printf '  ✗ %s\n' "${fails[@]}" >&2
    echo 'SELF-TEST: FAIL'; echo 'SWITCH_PROOF_SELF_TEST=FAIL'; return 1
  fi
  echo "SELF-TEST: PASS (decide both ways incl. FAIL-outranks-thin and no-route; each route's own floor; parse refuses token/missing/duplicate/non-integer/empty; the --routes whitelist; bad arguments refused before the host; a whole run to each verdict; every counter's rule pinned; no outcome, price or label column)"
  echo 'SWITCH_PROOF_SELF_TEST=PASS'; return 0
}

run_proof() {
  local since='' expect='' spec='' routes out parsed
  while [ $# -gt 0 ]; do
    [ $# -ge 2 ] || { indeterminate "$1 needs a value"; return 3; }
    case "$1" in
      --since) since="$2" ;;
      --expect) expect="$2" ;;
      --routes) spec="$2" ;;
      *) indeterminate "unknown argument $1"; return 3 ;;
    esac
    shift 2
  done
  [[ "$since" =~ ^[0-9]{10}$ ]] || { indeterminate '--since must be epoch seconds'; return 3; }
  [[ "$expect" =~ ^[0-9a-f]{64}$ ]] || { indeterminate '--expect must be a bare 64-hex rule_config_id'; return 3; }
  routes="$(routes_of "$spec")" || { indeterminate '--routes is required: <venue>.<tf>.<long|short>.<condition_id>[,...], one per cell, or none'; return 3; }
  command -v ssh >/dev/null 2>&1 || { indeterminate 'ssh not on PATH'; return 3; }
  out="$(mktemp "${TMPDIR:-/tmp}/route-proof.XXXXXX")" || { echo 'SWITCH_PROOF=INDETERMINATE'; return 3; }
  proof_sql "$since" "$expect" "$routes" |
    ssh -o ConnectTimeout=20 -o ServerAliveInterval=15 -i "$KEY" "$HOST" \
      "docker exec -i $PG_CTR psql -U aoe_readonly -d signal_performance -At -q -v ON_ERROR_STOP=1" > "$out" 2> "$out.err"
  if parsed="$(parse_counts "$out" "$routes")"; then
    printf '[route-proof] since=%s expect=%s routes=%s\n' "$since" "${expect:0:12}…" "$spec" >&2
    printf '%s\n' "$parsed" | sed 's/^/[route-proof]   /' >&2
  else
    tail -5 "$out.err" 2>/dev/null | sed 's/^/[route-proof] stderr: /' >&2
    parsed='ind:host, query or output unreadable'
  fi
  rm -f "$out" "$out.err"
  decide "$parsed" "$routes"
}

# Sourceable for fixtures: a sourced copy defines the functions and runs nothing.
if (return 0 2>/dev/null); then return 0; fi

case "${1:-}" in
  --self-test) self_test; exit $? ;;
  *) run_proof "$@"; exit $? ;;
esac
