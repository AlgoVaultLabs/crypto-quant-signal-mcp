#!/usr/bin/env bash
# service-restart.sh — OPS-SERVICE-RESTART-W1
#
# A declared container that is not running is started again within 5 minutes, and the operator gets
# one page about it.
#
# ── WHY THIS EXISTS ─────────────────────────────────────────────────────────────────────────
# On 2026-12-14 a deploy was cut in the middle of `docker compose up -d --force-recreate`. Compose
# had created the new Postgres and facilitator and had not started them. `restart: unless-stopped`
# never starts a container that has not run once, so both stayed `Created` for 6 h 15 min.
#
# ── ONE RUN (cron, every 2 minutes, under `flock -n`) ───────────────────────────────────────
#   look      the containers this host declares in boot-contract.json. running, restarting and
#             paused are left alone. created, exited, dead and absent are down. None down -> OK.
#   stay out  HELD      the hold file names a future time at most 4 h ahead
#             DEFERRED  the host booted under 180 s ago, a deploy is running (the signatures are
#                       kernel-auto-reboot.sh's, never copied here), or a `docker compose` command
#                       that changes containers is running
#             15 minutes of DEFERRED with a service down pages.
#   look again after 45 s. Only a container that is down in both looks is acted on.
#   act       ONE container per compose service, dependencies first, and never while another
#             container of that service runs (two Postgres on one data volume is the failure this
#             must never cause). Which one: the container with the declared name. With no declared
#             name, the single `<12 hex>_<name>` that compose leaves when it is cut in the middle of
#             a recreate. Neither: "absent".
#             When both exist and the half-made one is newer, the OLD one's restart policy decides:
#               unless-stopped, no   the newer one gets the declared name and starts; the old one is
#                         renamed aside to `<name>.cut-<id>`. Compose keeps the newest container of
#                         a service: with the older one running under the name, the next deploy fails
#                         on that name and stops the service again (drilled 2026-12-15 on aoe-1).
#               anything else        the old one starts, the half-made one is left as it is, and the
#                         page says how to remove it. Docker starts an `always` container at boot
#                         even after a `docker stop`, so one set aside would come back beside the
#                         new one. A container that never ran is not started at boot.
#   twice     a declared container that runs beside another one of its service, in both looks, is
#             FAILED and paged. Nothing is stopped. `docker compose run` containers do not count.
#   check     it has to run for 20 s, and be healthy within 60 s when it has a healthcheck.
#   bound     3 starts per container per 6 h, counted in the state file BEFORE each start.
#
# The only docker verbs that change anything are `start` and `rename`. dk() is the one door and
# refuses the rest; tests/unit/service-restart.test.ts reads this file and pins it.
#
# ── PAGES ───────────────────────────────────────────────────────────────────────────────────
#   SERVICE_STOPPED        once per container and failure, at its outcome. A worse outcome (it was
#                          started, and later cannot be) pages once more. So does a new failure of a
#                          container that was up for two runs in between. "Not started" (no start
#                          could be tried) and starts that did not keep it up are two failures: each
#                          pages once. Two OK runs end the episode and clear the alert, so the next
#                          one can page inside 24 h.
#                          The page waits in the state file until the wrapper's marker says that
#                          Telegram took it: 30 runs in a row, then once an hour. A page that still
#                          waits goes out inside the next one.
#                          A container set aside as `<name>.cut-<id>` is named on every page about
#                          <name> while docker still has it.
#   SERVICE_RESTART_BLIND  the third INDETERMINATE run in a row; at once when the state file cannot
#                          be written, because the bound lives there.
#
# ── VERDICT CONTRACT ────────────────────────────────────────────────────────────────────────
# SERVICE_RESTART_VERDICT=OK|DEFERRED|HELD|RESTARTED|FAILED|INDETERMINATE is the last line on every
# path, after one SERVICE_CONTAINER= line per declared container. The live path always exits 0.
# `--self-test` prints SELF_TEST_VERDICT and exits 0 pass / 1 fail / 3 indeterminate.
# canary_result_log gets the first run of a UTC day and each episode, not every run.
#
# To keep a service stopped on purpose (4 h at most, then renew):
#   date -u -d '+2 hours' +%FT%TZ > /var/lib/algovault-monitoring/service-restart.hold
#
# bash 3.2 compatible: the self-test also runs on macOS.
set -uo pipefail

STOPPED_ALERT_ID="SERVICE_STOPPED"
BLIND_ALERT_ID="SERVICE_RESTART_BLIND"

# The cron line appends stdout here; this script writes stdout only, and rotates the file.
LOG="${SERVICE_RESTART_LOG:-/var/log/algovault-service-restart.log}"
IDENTITY_FILE="${SERVICE_RESTART_IDENTITY_FILE:-/etc/algovault-host-label}"
CONTRACT="${SERVICE_RESTART_CONTRACT:-/opt/algovault-monitoring/boot-contract.json}"
SIGNATURES="${SERVICE_RESTART_SIGNATURES:-/opt/algovault-monitoring/kernel-auto-reboot.sh}"
# send_telegram.sh OWNS severity, cooldown, the {NEXT} resolver, the INERT gates and fail-open.
SEND="${SERVICE_RESTART_WRAPPER:-/opt/algovault-monitoring/send_telegram.sh}"
ALERT_STATE_DIR="${SERVICE_RESTART_ALERT_STATE_DIR:-/opt/algovault-monitoring/.alert-state}"
RESULT_LOG_DIR="${SERVICE_RESTART_RESULT_LOG_DIR:-/opt/algovault-monitoring}"
STATE="${SERVICE_RESTART_STATE:-/var/lib/algovault-monitoring/service-restart-state.json}"
HOLD_FILE="${SERVICE_RESTART_HOLD_FILE:-/var/lib/algovault-monitoring/service-restart.hold}"
# On tmpfs: when the disk is full neither the state file nor the wrapper's cooldown marker can be
# written, and without this stamp a blind run would page every 2 minutes.
BLIND_STAMP="${SERVICE_RESTART_BLIND_STAMP:-/run/algovault-service-restart.blind}"
UPTIME_FILE="${SERVICE_RESTART_UPTIME_FILE:-/proc/uptime}"
DOCKER_BIN="${SERVICE_RESTART_DOCKER:-docker}"
PS_BIN="${SERVICE_RESTART_PS:-ps}"
PY_BIN="${SERVICE_RESTART_PY:-python3}"
SLEEP_BIN="${SERVICE_RESTART_SLEEP:-sleep}"
DATE_BIN="${SERVICE_RESTART_DATE:-date}"
TIMEOUT_BIN="${SERVICE_RESTART_TIMEOUT:-timeout}"

# The numbers are the spec's and have no seam: the self-test moves the clock, never the rule.
SECOND_LOOK_S=45
BOOT_QUIET_S=180
RUN_FOR_S=20
HEALTHY_WITHIN_S=60
POLL_S=5
MAX_STARTS=3
DOCKER_TIMEOUT_S=60
LOG_MAX_BYTES=5242880

PS_FORMAT='{{.ID}}|{{.Names}}|{{.State}}|{{.Label "com.docker.compose.project"}}|{{.Label "com.docker.compose.service"}}|{{.Label "com.docker.compose.depends_on"}}|{{.CreatedAt}}|{{.Label "com.docker.compose.oneoff"}}|{{.Status}}'
INSPECT_FORMAT='{{.State.Status}}|{{.State.StartedAt}}|{{.State.FinishedAt}}|{{.Created}}|{{.State.ExitCode}}|{{.RestartCount}}|{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}|{{index .Config.Labels "com.docker.compose.project.working_dir"}}'

# A `docker compose` command that changes containers: its verb is the first word after the global
# flags, so `docker compose exec db start-x` or `docker compose logs up` is not one. Bracketed, so
# the text of this pattern never matches itself in a process table.
COMPOSE_RE='(docker compos[e]|docker-compos[e]( compose)?)( +-[^ ]+( +[^ -][^ ]*)?)* +(up|down|start|stop|restart|create|rm|kill|run|scale|pause|unpause|watch)([^A-Za-z0-9_-]|$)'

say() { printf '%s\n' "$*"; }
now_s() { "$DATE_BIN" -u +%s; }

# ── the one door to docker ──────────────────────────────────────────────────────────────────
# Every call is bounded: a hung daemon would otherwise hold the cron lock for ever, and a job that
# never finishes can never report that it is blind.
dk() {
  case "${1:-}" in
    ps|inspect|start|rename) ;;
    *) say "REFUSED docker verb: ${1:-<none>}" >&2; return 97 ;;
  esac
  if command -v "$TIMEOUT_BIN" >/dev/null 2>&1; then
    "$TIMEOUT_BIN" -k 5 "$DOCKER_TIMEOUT_S" "$DOCKER_BIN" "$@"
  else
    "$DOCKER_BIN" "$@"
  fi
}

# ── every decision over structured data ─────────────────────────────────────────────────────
# python3 and not jq: jq is absent on aoe-1 (boot-contract-canary.sh measured it). Values go in as
# argv and are never spliced into code.
core() {
  "$PY_BIN" -I -S - "$@" <<'PY'
import datetime, json, os, re, sys

UTC = datetime.timezone.utc
WINDOW_S, STAY_PAGE_S, HOLD_MAX_S = 6 * 3600, 15 * 60, 4 * 3600
BLIND_RUNS, OK_RUNS, RESEND_EVERY = 3, 2, 30
UP = ("running", "restarting", "paused")
DOWN_STARTABLE = ("created", "exited", "dead")
RESTARTED, STAYED_OUT, FAILED = 1, 2, 3
UNTRIED = 4  # a mark beside the rank in ep["paged"]: a page said that no start could be tried
PAGE_MAX, PENDING_HEAD = 3500, "\nAn earlier page that Telegram did not take:\n"


def iso(epoch):
    return datetime.datetime.fromtimestamp(int(epoch), UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


def epoch(text):
    """A docker timestamp as epoch seconds; None when docker never set it (year 0001)."""
    m = re.match(r"(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)", text or "")
    if not m or m.group(1).startswith("0001"):
        return None
    return int(datetime.datetime.strptime(m.group(1), "%Y-%m-%dT%H:%M:%S").replace(tzinfo=UTC).timestamp())


def fail(why):
    print(why, file=sys.stderr)
    raise SystemExit(1)


# -- the contract --
def contract(path, host):
    try:
        with open(path, encoding="utf-8") as fh:
            names = json.load(fh)["hosts"][host]["containers"]
    except Exception as e:
        fail("contract unreadable for host %s: %s" % (host, type(e).__name__))
    if not isinstance(names, list) or not names:
        fail("contract names no container for host %s" % host)
    for n in names:
        if not isinstance(n, str) or not re.match(r"^[A-Za-z0-9][A-Za-z0-9_.-]*$", n):
            fail("contract holds an invalid container name for host %s" % host)
    print("\n".join(names))


# -- the plan: one line per declared container, dependencies first --
# name|up or down|state|candidate id|kind|other running containers of the service|half-made ones|
# id of the older one a newer half-made one would replace|the others when it runs twice|
# stopped ones set aside as <name>.cut-<id>|status.
# `docker ps` prints CreatedAt in one zone and one width, so it sorts as text.
def plan(table, names):
    rows = []
    for line in table.splitlines():
        f = line.split("|", 8)
        if len(f) != 9:
            fail("docker ps printed a line this job cannot read")
        rows.append({"id": f[0], "names": f[1].split(","), "state": f[2], "project": f[3],
                     "service": f[4], "deps": f[5], "made": f[6], "oneoff": f[7] == "True",
                     "status": f[8].replace("|", " ")})
    out, by_service = {}, {}
    for n in names:
        own = next((r for r in rows if n in r["names"]), None)
        left = [r for r in rows if r is not own and r["project"] and r["service"]
                and any(re.match(r"^[0-9a-f]{12}_" + re.escape(n) + r"$", x) for x in r["names"])]
        known = own or (left[0] if left else None)
        cand, kind, aside = None, "none", None
        if own is not None:
            if own["state"] in UP:
                kind = "up"
            elif own["state"] in DOWN_STARTABLE:
                cand, kind = own, "own"
                newest = max(left, key=lambda r: r["made"]) if left else None
                if newest is not None and newest["made"] > own["made"]:
                    cand, kind, aside = newest, "half-made", own
            else:
                kind = "stuck"
        elif len(left) == 1:
            cand, kind = left[0], "half-made"
        elif left:
            kind = "ambiguous"
        others = []
        if known is not None and known["project"] and known["service"]:
            others = [r for r in rows if r is not own and r["state"] in UP
                      and (r["project"], r["service"]) == (known["project"], known["service"])]
            by_service[(known["project"], known["service"])] = n
        out[n] = {"up": kind == "up", "state": own["state"] if own else "absent", "cand": cand,
                  "kind": kind, "others": others, "left": left, "known": known, "aside": aside,
                  "twice": [r for r in others if kind == "up" and not r["oneoff"]],
                  "kept": [r for r in rows if r["state"] not in UP
                           and any(re.match(re.escape(n) + r"\.cut-[0-9a-f]+$", x) for x in r["names"])],
                  "status": own["status"] if own else ""}
    order, seen = [], set()

    def visit(n):
        if n in seen:
            return
        seen.add(n)
        k = out[n]["known"]
        for dep in (k["deps"].split(",") if k and k["deps"] else []):
            d = by_service.get((k["project"], dep.split(":")[0]))
            if d:
                visit(d)
        order.append(n)

    for n in names:
        visit(n)
    for n in order:
        p = out[n]
        print("|".join((n, "up" if p["up"] else "down", p["state"], p["cand"]["id"] if p["cand"] else "",
                        p["kind"], " ".join(r["names"][0] for r in p["others"]),
                        " ".join(r["names"][0] for r in p["left"]), p["aside"]["id"] if p["aside"] else "",
                        " ".join(r["names"][0] for r in p["twice"]),
                        " ".join(r["names"][0] for r in p["kept"]), p["status"])))


# -- the hold file: one future ISO time, at most 4 h ahead --
def hold(text, now):
    text = text.strip()
    if not re.match(r"^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?(Z|[+-]\d\d:\d\d)$", text):
        print("IGNORED not one ISO time with a zone")
        return
    try:
        t = datetime.datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()
    except ValueError:
        print("IGNORED not a real time")
        return
    if t <= int(now):
        print("IGNORED it ended at %s" % iso(t))
    elif t - int(now) > HOLD_MAX_S:
        print("IGNORED %s is more than 4 h ahead" % iso(t))
    else:
        print("ACTIVE %s" % iso(t))


# -- the state file --
def fresh():
    return {"v": 1, "starts": {}, "ep": None, "out_since": None, "ok": 0, "ind": 0,
            "blind": False, "day": ""}


def num(v):
    return type(v) is int and 0 <= v < 1 << 33


def nums(v):
    return isinstance(v, dict) and all(num(x) for x in v.values())


def sound(st):
    """Every type this job writes, inside too: a value it would choke on later is refused here, while
    the file can still be moved aside."""
    ep = st["ep"]
    return (isinstance(st["starts"], dict)
            and all(isinstance(r, list) and all(num(t) for t in r) for r in st["starts"].values())
            and num(st["ok"]) and num(st["ind"]) and (st["out_since"] is None or num(st["out_since"]))
            and isinstance(st["blind"], bool) and isinstance(st["day"], str)
            and (ep is None or (isinstance(ep, dict) and not set(new_episode(0)) - set(ep)
                                and num(ep["opened"]) and num(ep["resends"])
                                and nums(ep["seen"]) and nums(ep["acted"]) and nums(ep["paged"])
                                and nums(ep["up"]) and num(ep["pending_at"])
                                and (ep["pending"] is None or isinstance(ep["pending"], str)))))


def load(path):
    try:
        with open(path, encoding="utf-8") as fh:
            st = json.load(fh)
    except FileNotFoundError:
        return fresh()
    if not isinstance(st, dict):
        raise ValueError("shape")
    st = dict(fresh(), **st)
    ep = st["ep"]
    if isinstance(ep, dict) and not set(new_episode(0)) - set(ep) - {"up", "pending_at"}:
        # An episode opened before OPS-PAGE-TRUTH-W1 has neither of the two.
        st["ep"] = dict({"up": {}, "pending_at": ep["opened"]}, **ep)
    if not sound(st):
        raise ValueError("shape")
    return st


def save(path, st):
    tmp = path + ".tmp"  # one writer: the cron line runs under flock
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(st, fh, sort_keys=True)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


def state_ready(path, now):
    """Proves the state can be read AND written before anything depends on it. An unreadable file
    is moved aside, never trusted: the worst case is 3 more starts."""
    try:
        try:
            st = load(path)
        except (ValueError, TypeError):
            os.replace(path, "%s.corrupt-%s" % (path, now))
            st = fresh()
            print("STATE_RESET the state file was unreadable; moved aside")
        save(path, st)
    except OSError as e:
        fail("state file not writable: %s" % type(e).__name__)


def recent(st, name, now):
    return [t for t in st["starts"].get(name, []) if int(now) - t < WINDOW_S]


def new_episode(now):
    """seen, acted, paged and up are keyed by seen_key(). paged holds what told() reads. pending: the
    page Telegram has not taken, written at pending_at."""
    return {"opened": int(now), "seen": {}, "acted": {}, "paged": {}, "up": {}, "pending": None,
            "pending_at": 0, "resends": 0}


def take_start(path, name, now, since, most):
    """Counts a start BEFORE docker is called, so a run that dies still spends it. Prints the count,
    or BOUND and the count when the window holds no start any more."""
    st = load(path)
    have = recent(st, name, now)
    if len(have) >= int(most):
        print("BOUND %d" % len(have))
        return
    st["starts"][name] = have + [int(now)]
    st["ep"] = st["ep"] or new_episode(now)
    st["ep"]["acted"].setdefault(name, int(since) if since else int(now))
    try:
        save(path, st)
    except OSError as e:
        fail("state file not writable: %s" % type(e).__name__)
    print(len(st["starts"][name]))


# since|never started|exit code|working dir, from one INSPECT_FORMAT line
def facts(line):
    f = line.split("|", 7)
    if len(f) != 8:
        fail("docker inspect printed a line this job cannot read")
    never = epoch(f[1]) is None
    since = epoch(f[3]) if never else (epoch(f[2]) or epoch(f[1]))
    print("%s|%s|%s|%s" % (since or "", "never" if never else "ran", f[4], f[7]))


# -- the end of a run: counters, the page, the record --
def next_step(e):
    """What the operator does about this container."""
    if e["twice"]:
        return ("Stop and remove the extra one, or docker can start it again at boot: "
                "docker stop %s && docker rm %s. Then check %s: docker logs --tail 100 %s"
                % (e["twice"], e["twice"], e["container"], e["container"]))
    if e["flags"].get("cut"):
        if e["workdir"] == "/opt/crypto-quant-signal-mcp":
            return ("A deploy was cut before it started this container, so its later steps never ran. "
                    "Run it again: GitHub, Actions, \"Deploy to Hetzner\", the run that was cut, Re-run all jobs.")
        return ("An upgrade was cut before it started this container. Run it again: cd %s && docker compose up -d"
                % (e["workdir"] or "<its compose folder>"))
    if e["rank"] == RESTARTED:
        return "docker logs --tail 100 %s shows why it stopped." % e["container"]
    if e["rank"] == STAYED_OUT:
        return "Check whether that deploy or command still makes progress; the job acts once it ends."
    if e["flags"].get("absent"):
        return "Create it again from its compose folder: docker compose up -d"
    return "docker logs --tail 100 %s shows why. Fix the cause, then: docker start %s" % (e["container"], e["container"])


def page_body(host, verdict, log, events, now):
    worst = max(e["rank"] for e in events)
    what = {RESTARTED: "stopped, now running again", STAYED_OUT: "down, and this job has to stay out",
            FAILED: "down or unhealthy, and this job could not fix it"}[worst]
    if all(e["twice"] for e in events):
        what = "running twice, and this job never stops a container"
    n = len(events)
    out = ["\U0001F6D1 SERVICE_STOPPED \u2014 %s: %d service%s %s" % (host, n, "" if n == 1 else "s", what)]
    for e in events:
        mins = max(0, (e["until"] - e["since"]) // 60)
        kept = e["flags"].get("kept", "").replace(",", " ")
        out.append("Condition: %s \u2014 %s %s (%d min). %s%s" % (
            e["container"], "running twice, first seen" if e["twice"] else "down since", iso(e["since"]), mins, e["did"],
            " The old container is kept as %s." % kept if kept else ""))
    # One line for every leftover, and first: compose stops at the first one it meets.
    left = [n for e in events for n in e["flags"].get("left", "").split(",") if n]
    steps = ["First remove what is left over, or the next docker compose up can fail on a name: docker rm %s"
             % " ".join(left)] if left else []
    for e in events:
        s = next_step(e)
        if s not in steps:
            steps.append(s)
    out += ["Next: %s" % s for s in steps]
    out.append("Host: %s \u00b7 verdict: %s" % (host, verdict))
    if worst > RESTARTED:
        out.append("Action: dispatch OPS-SERVICE-RESTART-W{NEXT} via Cowork \u2192 Claude Code")
    out.append("To keep a service stopped: monitoring-runbook.md, \"Service restart\" (hold file)")
    out.append("Source log: %s" % log)
    return "\n".join(out) + "\n"


def merged(body, pending):
    """The new page, with the one nobody has read yet under it. Telegram refuses a message of more
    than 4096 characters, and a refused page would wait for ever."""
    text = body + (PENDING_HEAD + pending if pending else "")
    if len(text) <= PAGE_MAX:
        return text
    return text[:PAGE_MAX].rsplit("\n", 1)[0] + "\n(cut here: the log has what came before)\n"


# events: name|rank|since|until|flags|workdir|did. A flag is a word, or word=name,name.
def read_events(path):
    out = []
    with open(path, encoding="utf-8", errors="replace") as fh:
        for line in fh:
            f = line.rstrip("\n").split("|", 6)
            if len(f) == 7:
                flags = {k: v or k for k, _, v in (w.partition("=") for w in f[4].split())}
                out.append({"container": f[0], "rank": int(f[1]), "since": int(f[2]) if f[2] else None,
                            "until": int(f[3]), "flags": flags, "workdir": f[5], "did": f[6],
                            "twice": flags.get("twice", "").replace(",", " ")})
    return out


def record(rl_dir, verdict, metrics, now):
    sys.path.insert(0, rl_dir)
    try:
        import canary_result_log as crl
    except Exception as e:
        return False, "import:%s" % type(e).__name__
    return crl.append_result("service-restart", verdict, 0, metrics, at=iso(now))


def seen_key(e):
    return e["container"] + (" twice" if e["twice"] else "")


def told(e, had):
    """Has a page of this episode said it? had: the worst rank paged for this container, with UNTRIED.
    A start that could not be tried and starts that did not help are two failures."""
    if e["flags"].get("untried"):
        return bool(had & UNTRIED)
    return (had & 3) == FAILED if e["rank"] == FAILED else e["rank"] <= had


def tell(e, had):
    return had | UNTRIED if e["flags"].get("untried") else (had & UNTRIED) | e["rank"]


def fired_at(marker):
    """When Telegram last took a page: the wrapper writes the time into its marker only then.
    None without a marker; 0 for one that cannot be read."""
    try:
        with open(marker, encoding="utf-8") as fh:
            return int(fh.read().strip())
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        return 0


def taken(ep, marker):
    """Is the waiting page out? An older page's marker says nothing about this one."""
    return (fired_at(marker) or 0) >= ep["pending_at"]


def forget_repaired(ep, bad):
    """Counts the runs in a row each container of the episode has been up. After two its failure is
    over, so the next one pages. A start this job made and has not reported yet stays."""
    for k in set(ep["seen"]) | set(ep["acted"]) | set(ep["paged"]):
        ep["up"][k] = 0 if k in bad else ep["up"].get(k, 0) + 1
        if ep["up"][k] < OK_RUNS:
            continue
        ep["seen"].pop(k, None)
        if k in ep["paged"] or k not in ep["acted"]:
            ep["acted"].pop(k, None)
            ep["paged"].pop(k, None)
            del ep["up"][k]


def close(path, now, verdict, why, host, log, rl_dir, events_path, body_path, down, twice, kept, total, marker):
    now = int(now)
    st = load(path)
    st["starts"] = {n: r for n, r in ((n, recent(st, n, now)) for n in st["starts"]) if r}
    events, out, episode = read_events(events_path), [], False
    metrics = {"declared": int(total), "down": len(down.split()), "why": why[:300]}

    if verdict == "INDETERMINATE":
        st["ind"] += 1
        if st["ind"] >= BLIND_RUNS and (st["ind"] - BLIND_RUNS) % 30 == 0:
            episode = not st["blind"]
            st["blind"] = True
            out.append("PAGE_BLIND")
    else:
        st["ind"] = 0
        if st["blind"]:
            st["blind"] = False
            out.append("CLEAR_BLIND")
    if verdict == "DEFERRED":
        st["out_since"] = st["out_since"] or now
    elif verdict != "INDETERMINATE":
        st["out_since"] = None

    ep = st["ep"]
    if ep and ep["pending"] and taken(ep, marker):
        ep["pending"], ep["resends"] = None, 0  # the run that sent it was cut before it could say so
    if ep and verdict != "INDETERMINATE":
        forget_repaired(ep, set(down.split()) | {n + " twice" for n in twice.split()} | {seen_key(e) for e in events})
    if down or events:
        ep = ep or new_episode(now)
        for n in down.split() + [seen_key(e) for e in events if e["twice"]]:
            ep["seen"].setdefault(n, now)
    if ep:
        if verdict == "OK":
            # Started by an earlier run that could not see it through. It runs now, and an episode
            # this job acted on never ends without its page.
            aside = dict(w.split("=", 1) for w in kept.split())
            for n, since in sorted(ep["acted"].items()):
                if n not in ep["paged"]:
                    events.append({"container": n, "rank": RESTARTED, "since": since, "until": now,
                                   "flags": {"kept": aside.get(n, "")},
                                   "twice": "", "workdir": "", "did": "An earlier run of this job started it; it runs now."})
        new = []
        for e in events:
            if e["rank"] == STAYED_OUT and now - (st["out_since"] or now) < STAY_PAGE_S:
                continue
            if e["rank"] == STAYED_OUT and e["twice"] and ep["seen"][seen_key(e)] == now:
                continue  # one look; FAILED had two
            e["since"] = e["since"] or ep["seen"].get(seen_key(e), now)
            if not told(e, ep["paged"].get(seen_key(e), 0)):
                new.append(e)
        page = False
        if new:
            # Saved as pending before anything is sent: a run killed on the way leaves it to the next.
            ep["pending"] = merged(page_body(host, verdict, log, new, now), ep["pending"])
            ep["pending_at"], ep["resends"], page, episode = now, 0, True, True
            ep["paged"].update({seen_key(e): tell(e, ep["paged"].get(seen_key(e), 0)) for e in new})
            metrics.update({"containers": " ".join(e["container"] for e in new),
                            "outcome": max(e["rank"] for e in new),
                            "since": iso(min(e["since"] for e in new)),
                            "minutes_down": max(max(0, (e["until"] - e["since"]) // 60) for e in new),
                            "starts_6h": sum(len(recent(st, e["container"], now)) for e in new)})
        elif ep["pending"]:
            ep["resends"] += 1
            page = ep["resends"] <= RESEND_EVERY or ep["resends"] % RESEND_EVERY == 0
        if page:
            if fired_at(marker) is not None:  # the wrapper would keep quiet for 24 h after the older page
                out.append("CLEAR_STOPPED another page follows")
            with open(body_path, "w", encoding="utf-8") as fh:
                fh.write(ep["pending"])
            out.append("PAGE_STOPPED")
        st["ok"] = st["ok"] + 1 if verdict == "OK" else 0
        if verdict == "OK" and not ep["pending"] and (st["ok"] >= OK_RUNS or not ep["paged"]):
            if fired_at(marker) is not None:
                out.append("CLEAR_STOPPED running again for %d runs" % OK_RUNS)
            ep, st["ok"] = None, 0
    st["ep"] = ep

    if episode or st["day"] != iso(now)[:10]:
        ok, detail = record(rl_dir, verdict, metrics, now)
        if ok:
            st["day"] = iso(now)[:10]
        print(("SAY CANARY_RESULT_LOG=%s" if ok else "SAY CANARY_RESULT_LOG_FAILED=%s") % detail)
    try:
        save(path, st)
    except OSError as e:
        print("SAVE_FAILED %s" % type(e).__name__)
        out = [o for o in out if not o.startswith("CLEAR_")]
    for o in out:
        print(o)


def settle(path, marker):
    """After a send: a page Telegram took no longer waits. Without the wrapper's folder nobody can
    tell, and the page counts as sent."""
    st = load(path)
    ep = st["ep"]
    if not ep or not ep["pending"]:
        return
    if taken(ep, marker) or not os.path.isdir(os.path.dirname(marker)):
        ep["pending"], ep["resends"] = None, 0
        save(path, st)
    else:
        print("retry on the next run" if ep["resends"] < RESEND_EVERY else "retry every %d runs" % RESEND_EVERY)


OPS = {"contract": contract, "plan": lambda t, n: plan(t, n.split()), "hold": hold, "facts": facts,
       "state-ready": state_ready, "take-start": take_start, "close": close,
       "settle": settle}
OPS[sys.argv[1]](*sys.argv[2:])
PY
}

# ── identity: env -> file -> refuse. There is no default. ───────────────────────────────────
resolve_host() {
  local h="${MONITORING_HOST_LABELS:-}"
  [ -n "$h" ] || { [ -r "$IDENTITY_FILE" ] && h="$(head -1 "$IDENTITY_FILE" 2>/dev/null | tr -d '[:space:]')"; }
  printf '%s' "${h%%,*}"
}

# ── the process table: ONE snapshot, matched in-process, so no probe can see itself ─────────
PS_SNAPSHOT=""
snapshot_ps() { PS_SNAPSHOT="$("$PS_BIN" -eww -o args= 2>/dev/null)"; [ -n "$PS_SNAPSHOT" ]; }
ps_matches() { # ps_matches <ere>
  local re="$1" line
  while IFS= read -r line; do
    [[ "$line" =~ $re ]] && return 0
  done <<< "$PS_SNAPSHOT"
  return 1
}

# ── the hold file. Read on every run, so a mistyped hold shows before it matters. ───────────
HOLD="" HOLD_SAID=""
read_hold() {
  HOLD=""
  [ -e "$HOLD_FILE" ] || return 0
  HOLD="$(core hold "$(head -c 200 "$HOLD_FILE" 2>/dev/null | tr -d '\0')" "$(now_s)" 2>/dev/null)" || HOLD="IGNORED unreadable"
  [ "$HOLD" = "$HOLD_SAID" ] || say "SERVICE_HOLD=$HOLD"
  HOLD_SAID="$HOLD"
}

# ── stay out? Sets STAY=""|HELD|DEFERRED|INDETERMINATE and STAY_WHY. ─────────────────────────
STAY="" STAY_WHY="" SIGNATURE_LIST="" ERR=""
stay_out() {
  STAY="" STAY_WHY=""
  local up sig
  read_hold
  case "$HOLD" in ACTIVE*) STAY=HELD STAY_WHY="on hold until ${HOLD#ACTIVE }"; return 0 ;; esac
  up="$(cut -d. -f1 "$UPTIME_FILE" 2>/dev/null)"
  case "$up" in ''|*[!0-9]*) STAY=INDETERMINATE STAY_WHY="uptime unreadable at $UPTIME_FILE"; return 0 ;; esac
  if [ "$up" -lt "$BOOT_QUIET_S" ]; then STAY=DEFERRED STAY_WHY="the host booted ${up} s ago"; return 0; fi
  if ! snapshot_ps; then STAY=INDETERMINATE STAY_WHY="the process table is unreadable"; return 0; fi
  while IFS= read -r sig; do
    [ -n "$sig" ] || continue
    if ps_matches "$sig"; then STAY=DEFERRED STAY_WHY="a deploy is running"; return 0; fi
  done <<< "$SIGNATURE_LIST"
  if ps_matches "$COMPOSE_RE"; then STAY=DEFERRED STAY_WHY="a compose command that changes containers is running"; fi
  return 0
}

# ── look ────────────────────────────────────────────────────────────────────────────────────
PLAN="" NAMES="" HOST="" WORK="" LOOK_WHY=""
look() {
  local table
  LOOK_WHY="docker does not answer"
  table="$(dk ps -a --no-trunc --format "$PS_FORMAT" 2>/dev/null)" || return 1
  LOOK_WHY="docker's container list could not be read"
  PLAN="$(core plan "$table" "$NAMES" 2>/dev/null)" && [ -n "$PLAN" ]
}
down_names() { awk -F'|' '$2 == "down" { printf "%s ", $1 }' <<< "$PLAN"; }
twice_names() { awk -F'|' '$9 != "" { printf "%s ", $1 }' <<< "$PLAN"; }
has() { case " $1 " in *" $2 "*) return 0 ;; esac; return 1; }

# "name=old,old " for each container with an old one set aside.
kept_names() { awk -F'|' '$10 != "" { gsub(" ", ",", $10); printf "%s=%s ", $1, $10 }' <<< "$PLAN"; }

# Sets P_STATE P_ID P_KIND P_OTHERS P_LEFT P_ASIDE P_TWICE P_KEPT P_UP for one container of the plan.
pick() { # pick <name>
  local row
  row="$(awk -F'|' -v n="$1" '$1 == n' <<< "$PLAN")"
  IFS='|' read -r _ P_UP P_STATE P_ID P_KIND P_OTHERS P_LEFT P_ASIDE P_TWICE P_KEPT _ <<< "$row"
}

# Sets F_SINCE F_NEVER F_EXIT F_DIR for a container id; empty when there is none.
read_facts() { # read_facts <id>
  F_SINCE="" F_NEVER="" F_EXIT="" F_DIR=""
  [ -n "$1" ] || return 0
  local line
  line="$(dk inspect -f "$INSPECT_FORMAT" "$1" 2>/dev/null)" || return 0
  line="$(core facts "$line" 2>/dev/null)" || return 0
  IFS='|' read -r F_SINCE F_NEVER F_EXIT F_DIR <<< "$line"
}

event() { # event <name, the one picked> <rank: 1 restarted, 2 stayed out, 3 failed> <flags> <what the job did>
  local did="${4//$'\n'/ }"
  printf '%s|%s|%s|%s|%s|%s|%s\n' "$1" "$2" "$F_SINCE" "$(now_s)" "$3${P_KEPT:+ kept=${P_KEPT// /,}}" "$F_DIR" "${did//|/ }" >> "$WORK/events"
}

# ── after a start: 0 it runs; 1 it is not running; 2 docker keeps restarting it; 3 it runs and is
#    not healthy; 4 docker does not answer ──────────────────────────────────────────────────────
V_EXIT=""
verify_start() { # verify_start <id>
  local t=0 line first="" status started health
  while :; do
    line="$(dk inspect -f "$INSPECT_FORMAT" "$1" 2>/dev/null)" || return 4
    IFS='|' read -r status started _ _ V_EXIT _ health _ <<< "$line"
    [ -n "$first" ] || first="$started"
    case "$status" in running) ;; restarting) return 2 ;; *) return 1 ;; esac
    [ "$started" = "$first" ] || return 2
    if [ "$t" -ge "$RUN_FOR_S" ]; then
      case "$health" in none|healthy) return 0 ;; esac
      [ "$t" -lt "$HEALTHY_WITHIN_S" ] || return 3
    fi
    "$SLEEP_BIN" "$POLL_S"; t=$((t + POLL_S))
  done
}

# ── act on one container that was down in both looks ────────────────────────────────────────
N_RESTARTED=0 N_FAILED=0 RUN_STOP="" RUN_WHY=""
give_up() { # give_up <name> <flags> <what the job did>
  N_FAILED=$((N_FAILED + 1)); event "$1" 3 "$2" "$3"; say "SERVICE_ACTION=$1 result=FAILED $3"
}
not_started() { # not_started <name> <flags> <why no start could be tried>
  give_up "$1" "$2 untried" "Not started: $3"
}
rename_to() { # rename_to <id> <new name> — sets ERR when docker refuses
  if ERR="$(dk rename "$1" "$2" 2>&1)"; then ERR=""; say "SERVICE_ACTION=$2 result=RENAMED id=${1:0:12}"
  else ERR="renaming a container to $2 failed: $ERR"; return 1; fi
}
# Runs beside another container of its service. Reported, never acted on: which of the two has to go
# is the operator's call, and `stop` is not a verb this job has.
twice_event() { # twice_event <name> <rank> <what the job did>
  F_SINCE="" F_DIR=""
  event "$1" "$2" "twice=${P_TWICE// /,}" "$P_TWICE runs for the same service; for a database that is two servers on one data folder. $3"
}
act_on() { # act_on <name>
  local name="$1" flags="" n did rc kept=""
  # Minutes can have passed since the second look, so both questions are asked again per container.
  stay_out
  if [ -n "$STAY" ]; then RUN_STOP="$STAY" RUN_WHY="$STAY_WHY"; return 0; fi
  if ! look; then RUN_STOP=INDETERMINATE RUN_WHY="$LOOK_WHY"; return 0; fi
  pick "$name"
  if [ "$P_UP" = up ]; then say "SERVICE_ACTION=$name result=NONE it runs again without this job"; return 0; fi
  # Down since the OLD one stopped, when there is one: the half-made one never ran.
  read_facts "${P_ASIDE:-$P_ID}"
  if [ "$F_NEVER" = never ] || [ -n "$P_LEFT" ]; then flags=cut; fi
  if [ -n "$P_OTHERS" ]; then
    not_started "$name" "$flags" "$P_OTHERS runs for the same service, and two must never run at once."; return 0
  fi
  case "$P_KIND" in
    none)      not_started "$name" absent "docker has no container of this name."; return 0 ;;
    ambiguous) not_started "$name" "$flags" "several half-made containers exist ($P_LEFT), and none can be picked safely."; return 0 ;;
    stuck)     not_started "$name" "$flags" "docker reports it as $P_STATE."; return 0 ;;
  esac
  if [ -n "$P_ASIDE" ]; then
    # An allow-list: a policy that cannot be read counts as one docker could act on at boot.
    case "$(dk inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$P_ASIDE" 2>/dev/null)" in
      unless-stopped|no) ;;
      *) P_ID="$P_ASIDE" P_KIND=own P_ASIDE="" flags="$flags left=${P_LEFT// /,}"
         kept=" Left as made, not started: $P_LEFT." ;;
    esac
  fi
  n="$(core take-start "$STATE" "$name" "$(now_s)" "$F_SINCE" "$MAX_STARTS" 2>/dev/null)" || { RUN_STOP=INDETERMINATE RUN_WHY="the state file is not writable, so the start bound cannot be kept"; return 0; }
  case "$n" in BOUND*)
    give_up "$name" "$flags" "Could not restart it: ${n#BOUND } starts in 6 h did not keep it up. No more until that window has passed."; return 0 ;;
  esac
  ERR="" did="This job started it (it was ${P_STATE/absent/half-made}), and it has run for $RUN_FOR_S s since.$kept"
  if [ -n "$P_ASIDE" ]; then
    if rename_to "$P_ASIDE" "$name.cut-${P_ASIDE:0:12}"; then P_KEPT="${P_KEPT:+$P_KEPT }$name.cut-${P_ASIDE:0:12}"; fi
  fi
  if [ -z "$ERR" ] && [ "$P_KIND" = half-made ]; then rename_to "$P_ID" "$name"; fi
  if [ -z "$ERR" ]; then ERR="$(dk start "$P_ID" 2>&1 >/dev/null)" || true; fi
  verify_start "$P_ID"; rc=$?
  case "$rc" in
    0) N_RESTARTED=$((N_RESTARTED + 1))
       event "$name" 1 "$flags" "$did"
       say "SERVICE_ACTION=$name result=RESTARTED was=$P_STATE start=$n/$MAX_STARTS" ;;
    2) give_up "$name" "$flags" "This job started it, but it dies again and docker keeps restarting it." ;;
    3) give_up "$name" "$flags" "This job started it. It runs, but it was not healthy after $HEALTHY_WITHIN_S s." ;;
    4) RUN_STOP=INDETERMINATE RUN_WHY="docker does not answer" ;;
    *) ERR="${ERR:-it stopped again with exit code $V_EXIT}"
       if [ "$n" -ge "$MAX_STARTS" ]; then
         give_up "$name" "$flags" "Could not restart it: $n starts in 6 h. The last one: ${ERR:0:200}"
       else
         N_FAILED=$((N_FAILED + 1)); say "SERVICE_ACTION=$name result=START_FAILED start=$n/$MAX_STARTS ${ERR:0:200}"
       fi ;;
  esac
}

# ── the pages ───────────────────────────────────────────────────────────────────────────────
send() { # send <alert id>, the body on stdin
  "$SEND" "$1" CRITICAL_PERSISTENT - >/dev/null 2>&1 || say "FAIL_OPEN: send_telegram invocation failed (rc=$?)"
}
clear_alert() { # clear_alert <alert id> <reason>
  say "CLEAR alert=$1"; "$SEND" --clear "$1" "$2" >/dev/null 2>&1 || true
}
page_blind() { # page_blind <why>
  say "PAGE alert=$BLIND_ALERT_ID"
  printf '%s\n' \
    "🛑 $BLIND_ALERT_ID — ${HOST:-unknown host}: the job that restarts stopped services cannot see" \
    "Condition: $1" \
    "Context: until this is fixed, a stopped service stays stopped. Check now: docker ps -a" \
    "Host: ${HOST:-<unresolved>}" \
    "Action: dispatch OPS-SERVICE-RESTART-W{NEXT} via Cowork → Claude Code" \
    "Source log: $LOG" | send "$BLIND_ALERT_ID"
}
# Without a state file nothing can be counted, so this pages at once and then once a day.
page_blind_stateless() { # page_blind_stateless <why>
  [ -z "$(find "$BLIND_STAMP" -mmin -1440 2>/dev/null)" ] || return 0
  : > "$BLIND_STAMP" 2>/dev/null || true
  page_blind "$1"
}

# Every path ends here: counters, pages, the record, then the ONE token as the last line.
STATE_OK=0 DOWN_SEEN="" TWICE_SEEN="" FINISHED=0
finish() { # finish <VERDICT> <why>
  local v="$1" why="$2" line total todo marker="$ALERT_STATE_DIR/${STOPPED_ALERT_ID}-last-fired-at"
  say "SERVICE_RUN=$v $why"
  if [ "$STATE_OK" = 1 ]; then
    total="$(grep -c . <<< "$NAMES")"
    todo="$(core close "$STATE" "$(now_s)" "$v" "$why" "$HOST" "$LOG" "$RESULT_LOG_DIR" "$WORK/events" "$WORK/body" "$DOWN_SEEN" "$TWICE_SEEN" "$(kept_names)" "$total" "$marker" 2>/dev/null || echo "CLOSE_FAILED")"
    # Only a run that closed its books proves the state file works again.
    if [ -e "$BLIND_STAMP" ] && ! grep -qE '^(CLOSE|SAVE)_FAILED' <<< "$todo"; then
      rm -f "$BLIND_STAMP"; clear_alert "$BLIND_ALERT_ID" "the state file is writable again"
    fi
    while IFS= read -r line; do
      case "$line" in
        SAY\ *) say "${line#SAY }" ;;
        PAGE_STOPPED)
          say "PAGE alert=$STOPPED_ALERT_ID"
          send "$STOPPED_ALERT_ID" < "$WORK/body"
          line="$(core settle "$STATE" "$marker" 2>/dev/null)" || line="the state file could not be brought up to date"
          [ -z "$line" ] || say "PAGE_UNDELIVERED alert=$STOPPED_ALERT_ID $line" ;;
        CLEAR_STOPPED\ *) clear_alert "$STOPPED_ALERT_ID" "${line#CLEAR_STOPPED }" ;;
        PAGE_BLIND) page_blind "$why" ;;
        CLEAR_BLIND) clear_alert "$BLIND_ALERT_ID" "the job can see again" ;;
        '') ;;
        *) say "STATE_PROBLEM $line"; page_blind_stateless "the state file could not be brought up to date ($line)" ;;
      esac
    done <<< "$todo"
  else
    page_blind_stateless "$why"
  fi
  [ -z "$WORK" ] || rm -rf "$WORK"
  FINISHED=1
  say "SERVICE_RESTART_VERDICT=$v"
}

# A run that dies half-way (an unset variable, a broken python) still ends in a token.
on_exit() {
  [ "$FINISHED" = 1 ] && return 0
  say "SERVICE_RUN=INDETERMINATE this run ended before it reached a verdict"
  say "SERVICE_RESTART_VERDICT=INDETERMINATE"
  exit 0
}

cmd_run() {
  local down1 down2 twice1 twice2 new="" name why
  if [ -n "$(find "$LOG" -size +"$LOG_MAX_BYTES"c 2>/dev/null)" ]; then mv -f "$LOG" "$LOG.1" 2>/dev/null || true; fi
  HOST="$(resolve_host)"
  say "$(date -u +%Y-%m-%dT%H:%M:%SZ) service-restart host=${HOST:-<unresolved>}"
  WORK="$(mktemp -d "${TMPDIR:-/tmp}/service-restart.XXXXXX")" || WORK=""
  if [ -z "$WORK" ] || ! : > "$WORK/events"; then finish INDETERMINATE "no temporary folder"; return 0; fi
  if ! why="$(core state-ready "$STATE" "$(now_s)" 2>&1)"; then
    finish INDETERMINATE "the state file is not writable, so the start bound cannot be kept ($(tail -1 <<< "$why"))"; return 0
  fi
  STATE_OK=1
  [ -z "$why" ] || say "$why"
  # canary_result_log.py defaults its host to signal-1, so the resolved label always goes with it.
  export MONITORING_HOST_LABEL="${HOST:-unresolved}"

  if [ -z "$HOST" ]; then finish INDETERMINATE "this host has no label: MONITORING_HOST_LABELS and $IDENTITY_FILE are both empty"; return 0; fi
  if ! NAMES="$(core contract "$CONTRACT" "$HOST" 2>"$WORK/err")"; then NAMES=""; finish INDETERMINATE "$(tail -1 "$WORK/err")"; return 0; fi
  # Read on every run, not only when something is down: a job that cannot tell a deploy from a
  # quiet host is blind, and that has to show before it matters.
  if ! SIGNATURE_LIST="$(bash "$SIGNATURES" --print-deploy-signatures "$HOST" 2>/dev/null)"; then
    finish INDETERMINATE "the deploy signatures are unreadable ($SIGNATURES)"; return 0
  fi
  if ! look; then finish INDETERMINATE "$LOOK_WHY"; return 0; fi
  awk -F'|' '{ printf "SERVICE_CONTAINER=%s state=%s%s\n", $1, $3, ($11 == "" ? "" : " (" $11 ")") }' <<< "$PLAN"

  read_hold
  down1="$(down_names)" twice1="$(twice_names)" DOWN_SEEN="$down1" TWICE_SEEN="$twice1"
  if [ -z "$down1$twice1" ]; then finish OK "all $(grep -c . <<< "$NAMES") declared containers run"; return 0; fi

  stay_out
  if [ -z "$STAY" ]; then
    "$SLEEP_BIN" "$SECOND_LOOK_S"
    if ! look; then finish INDETERMINATE "$LOOK_WHY"; return 0; fi
    down2="$(down_names)" twice2="$(twice_names)" DOWN_SEEN="$down2" TWICE_SEEN="$twice2"
    if [ -z "$down2$twice2" ]; then finish OK "right again within $SECOND_LOOK_S s, without this job: $down1$twice1"; return 0; fi
    # First, while the plan is still the second look's: act_on looks again by itself.
    for name in $twice2; do
      if ! has "$twice1" "$name"; then new="$new$name "; continue; fi
      pick "$name"; N_FAILED=$((N_FAILED + 1))
      twice_event "$name" 3 "This job changed nothing."
      say "SERVICE_ACTION=$name result=FAILED running twice, beside $P_TWICE"
    done
    for name in $down2; do
      if ! has "$down1" "$name"; then new="$new$name "; continue; fi
      [ -n "$RUN_STOP" ] || act_on "$name"
    done
    if [ -z "$RUN_STOP" ] && [ -n "$new" ]; then RUN_STOP=DEFERRED RUN_WHY="${new% } changed a moment ago; the next run looks again"; fi
  else
    RUN_STOP="$STAY" RUN_WHY="$STAY_WHY"
  fi

  if [ "$RUN_STOP" = DEFERRED ] && look; then
    for name in $(down_names); do
      pick "$name"; read_facts "$P_ID"
      event "$name" 2 "" "This job has not touched it: $RUN_WHY."
    done
    for name in $(twice_names); do
      pick "$name"; twice_event "$name" 2 "This job stays out: $RUN_WHY."
    done
  fi
  if [ "$RUN_STOP" = INDETERMINATE ]; then finish INDETERMINATE "$RUN_WHY"
  elif [ "$N_FAILED" -gt 0 ]; then finish FAILED "$N_FAILED not fixed, $N_RESTARTED restarted${RUN_WHY:+; $RUN_WHY}"
  elif [ -n "$RUN_STOP" ]; then finish "$RUN_STOP" "${DOWN_SEEN:+down: ${DOWN_SEEN% }; }$RUN_WHY"
  elif [ "$N_RESTARTED" -gt 0 ]; then finish RESTARTED "$N_RESTARTED restarted"
  else finish OK "the stopped containers run again without this job"; fi
}

# ── SELF-TEST: the real CLI against a fake docker, process table, clock and recorder ─────────
# The fakes share one folder ("the world"). `sleep` moves the world's clock and applies the events
# due by then, so "it comes back by itself after 30 s" is a line of data. Nothing real is touched.
cmd_self_test() {
  local self tmp W n=0 fails=0 OUT RC
  self="$0"
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/service-restart-st.XXXXXX")" || { echo "SELF_TEST_VERDICT=INDETERMINATE"; return 3; }
  mkdir -p "$tmp/bin" "$tmp/rl"

  cat > "$tmp/bin/docker" <<'FAKE'
#!/usr/bin/env bash
W="$FAKE_WORLD"; verb="$1"; now="$(<"$W/now")"
[ ! -e "$W/dead" ] || exit 1
target=""; for a in "$@"; do target="$a"; done
case "$verb" in
  ps) for d in "$W"/c/*/; do
        [ -d "$d" ] || continue
        echo "$(<"$d/id")|$(<"$d/name")|$(<"$d/state")|$(<"$d/project")|$(<"$d/service")|$(<"$d/deps")|$(<"$d/created")|$(<"$d/oneoff")|fake status"
      done ;;
  inspect) d="$W/c/$target"; [ -d "$d" ] || exit 1
      case "$3" in *RestartPolicy*) cat "$d/policy"; exit 0 ;; esac
      echo "$(<"$d/state")|$(<"$d/started")|$(<"$d/finished")|$(<"$d/created")|$(<"$d/exit")|0|$(<"$d/health")|$(<"$d/dir")" ;;
  rename) echo "rename $2 $3" >> "$W/calls"; [ ! -e "$W/rename-fails" ] || { echo "name in use" >&2; exit 1; }
      echo "$3" > "$W/c/$2/name" ;;
  start) d="$W/c/$2"; echo "start $(<"$d/name")" >> "$W/calls"; echo "$now" >> "$W/start-times"
      how="$(<"$d/onstart")"
      case "$how" in error) echo "Error response from daemon: Address already in use" >&2; exit 1 ;; esac
      echo running > "$d/state"; echo "up-at-$now" > "$d/started"
      case "$how" in
        dies)    echo "$((now + 7))|c/$2/state|exited" >> "$W/events"; echo "$((now + 7))|c/$2/exit|3" >> "$W/events" ;;
        loops)   echo "$((now + 7))|c/$2/state|restarting" >> "$W/events" ;;
        rebirth) echo "$((now + 7))|c/$2/started|up-again" >> "$W/events" ;;
        slow)    echo starting > "$d/health"; echo "$((now + 40))|c/$2/health|healthy" >> "$W/events" ;;
        sick)    echo unhealthy > "$d/health" ;;
        vanish)  touch "$W/dead" ;;
      esac ;;
  *) echo "FORBIDDEN $*" >> "$W/calls" ;;
esac
FAKE
  cat > "$tmp/bin/sleep" <<'FAKE'
#!/usr/bin/env bash
W="$FAKE_WORLD"; now=$(( $(<"$W/now") + $1 )); echo "$now" > "$W/now"; echo "$1" >> "$W/sleeps"
[ -e "$W/events" ] || exit 0
while IFS='|' read -r at file value; do
  if [ "$at" -le "$now" ]; then printf '%b\n' "$value" > "$W/$file"; else echo "$at|$file|$value"; fi
done < "$W/events" > "$W/events.next"
mv "$W/events.next" "$W/events"
FAKE
  printf '#!/bin/sh\ncat "$FAKE_WORLD/now"\n' > "$tmp/bin/date"
  printf '#!/bin/sh\ncat "$FAKE_WORLD/ps" 2>/dev/null\n' > "$tmp/bin/ps"
  printf '#!/bin/sh\n[ ! -e "$FAKE_WORLD/no-signatures" ] || exit 1\nprintf "%%s\\n" "--force-recreat[e]" "[.]deploy-stagin[g]"\n' > "$tmp/bin/signatures"
  cat > "$tmp/bin/send" <<'FAKE'
#!/usr/bin/env bash
W="$FAKE_WORLD"
cut_here() { [ ! -e "$W/cut-$1" ] || { rm "$W/cut-$1"; kill -9 "$PPID"; exit 0; }; }
if [ "$1" = --clear ]; then cut_here clear; echo "$2" >> "$W/cleared"; rm -f "$W/alerts/$2-last-fired-at"; exit 0; fi
cut_here before
{ echo "== $1 $2"; cat; } >> "$W/paged"
[ -e "$W/telegram-down" ] || { echo "$1" >> "$W/delivered"; [ ! -d "$W/alerts" ] || cat "$W/now" > "$W/alerts/$1-last-fired-at"; }
cut_here after
FAKE
  printf '#!/bin/sh\ncase " $* " in *" close "*) exit 1 ;; esac\nexec python3 "$@"\n' > "$tmp/bin/py-no-close"
  chmod +x "$tmp"/bin/*
  cat > "$tmp/rl/canary_result_log.py" <<'PYSTUB'
import json, os
def append_result(canary, verdict, exit_code, metrics=None, *, at=None, **kw):
    with open(os.environ["FAKE_WORLD"] + "/records", "a") as fh:
        fh.write(json.dumps({"at": at, "host": os.environ.get("MONITORING_HOST_LABEL"), "canary": canary, "verdict": verdict, "metrics": metrics}) + "\n")
    return True, "line=1"
PYSTUB

  ck() { # ck <what> <got> <want>
    n=$((n + 1))
    if [ "$2" = "$3" ]; then echo "  ok   $1"; else fails=$((fails + 1)); echo "  FAIL $1 — got [$2] want [$3]"; fi
  }
  ck_has() { # ck_has <what> <text> <fixed string>
    n=$((n + 1))
    if grep -qF -- "$3" <<< "$2"; then echo "  ok   $1"; else fails=$((fails + 1)); echo "  FAIL $1 — no [$3] in [$(tr '\n' '~' <<< "$2" | cut -c1-700)]"; fi
  }
  add() { # add <id> <name> <state> <service> [deps] [onstart] [finished]
    local d="$W/c/$1"; mkdir -p "$d"
    echo "$1" > "$d/id"; echo "$2" > "$d/name"; echo "$3" > "$d/state"; echo "${4:+proj}" > "$d/project"; echo "$4" > "$d/service"
    echo "${5:-}" > "$d/deps"; echo "${6:-ok}" > "$d/onstart"; echo none > "$d/health"; echo 0 > "$d/exit"
    echo unless-stopped > "$d/policy"; echo False > "$d/oneoff"
    echo "2026-12-15T11:50:00.5Z" > "$d/created"; echo "/opt/crypto-quant-signal-mcp" > "$d/dir"
    if [ "$3" = created ]; then echo "0001-01-01T00:00:00Z" > "$d/started"; echo "0001-01-01T00:00:00Z" > "$d/finished"
    else echo "2026-12-01T00:00:00Z" > "$d/created"; echo "2026-12-01T00:00:00Z" > "$d/started"; echo "${7:-2026-12-15T11:55:00Z}" > "$d/finished"; fi
  }
  # Every world: 12:00:00Z on 2026-12-15, a quiet host, and db <- web, api as the declared three.
  world() {
    W="$tmp/w$((++WN))"; mkdir -p "$W/c" "$W/alerts"
    echo 1797336000 > "$W/now"; echo "900000.1 5.0" > "$W/uptime"
    printf '%s\n' /sbin/init "node dist/index.js" "docker compose logs -f" > "$W/ps"
    printf '{"hosts":{"signal-1":{"containers":["proj-web-1","proj-api-1","proj-db-1"]}}}\n' > "$W/contract.json"
    : > "$W/calls"; : > "$W/paged"; : > "$W/cleared"; : > "$W/records"; : > "$W/sleeps"; : > "$W/delivered"
  }
  local WN=0
  trio() { # trio <db state> [web state] [api state] [onstart]
    add ddd proj-db-1 "$1" db "" "${4:-ok}"
    add www proj-web-1 "${2:-running}" web "db:service_started:false,api:service_healthy:false" "${4:-ok}"
    add aaa proj-api-1 "${3:-running}" api "db:service_started:false" "${4:-ok}"
  }
  go() { # go [VAR=value ...] — one run of the real CLI
    cut_go "$@"
    ck "    exit 0, the token last" "$RC $(tail -1 <<< "$OUT" | cut -d= -f1)" "0 SERVICE_RESTART_VERDICT"
  }
  cut_go() { # the same, for a run that is killed on the way
    OUT="$(env FAKE_WORLD="$W" MONITORING_HOST_LABELS=signal-1 SERVICE_RESTART_LOG="$W/log" \
      SERVICE_RESTART_IDENTITY_FILE="$W/label" SERVICE_RESTART_CONTRACT="$W/contract.json" \
      SERVICE_RESTART_SIGNATURES="$tmp/bin/signatures" SERVICE_RESTART_WRAPPER="$tmp/bin/send" \
      SERVICE_RESTART_ALERT_STATE_DIR="$W/alerts" SERVICE_RESTART_RESULT_LOG_DIR="$tmp/rl" \
      SERVICE_RESTART_STATE="$W/state.json" SERVICE_RESTART_HOLD_FILE="$W/hold" \
      SERVICE_RESTART_BLIND_STAMP="$W/blind-stamp" SERVICE_RESTART_UPTIME_FILE="$W/uptime" \
      SERVICE_RESTART_DOCKER="$tmp/bin/docker" SERVICE_RESTART_PS="$tmp/bin/ps" \
      SERVICE_RESTART_SLEEP="$tmp/bin/sleep" SERVICE_RESTART_DATE="$tmp/bin/date" \
      SERVICE_RESTART_TIMEOUT=/nonexistent/timeout "$@" bash "$self" 2>&1)"; RC=$?
  }
  later() { echo $(( $(<"$W/now") + $1 )) > "$W/now"; }
  verdict() { tail -1 <<< "$OUT" | cut -d= -f2; }
  calls() { tr '\n' ';' < "$W/calls"; }
  pages() { grep -c "^== $1 CRITICAL_PERSISTENT$" "$W/paged"; }
  clears() { grep -c "^$1$" "$W/cleared"; }
  delivered() { grep -c SERVICE_STOPPED "$W/delivered"; }
  last_page() { awk '/^== /{ b = "" } { b = b $0 "\n" } END { printf "%s", b }' "$W/paged"; }
  again() { local k; for ((k = 0; k < $1; k++)); do later 120; go; done; } # <runs>

  echo "--- look"
  world; trio running; go
  ck "all running is OK" "$(verdict)" OK
  ck "one line per declared container" "$(grep -c '^SERVICE_CONTAINER=' <<< "$OUT")" 3
  ck_has "with docker's own words about it" "$OUT" "SERVICE_CONTAINER=proj-db-1 state=running (fake status)"
  ck "nothing is started, nothing waits, nothing pages" "$(calls)$(cat "$W/sleeps" "$W/paged" "$W/cleared")" ""
  ck "the first run of a UTC day is recorded" "$(grep -c '"verdict": "OK"' "$W/records")" 1
  ck "the record names this host" "$(grep -c '"host": "signal-1"' "$W/records")" 1
  later 120; go
  ck "the second run of the day is not" "$(grep -c . "$W/records")" 1
  later 43200; go
  ck "the next day's first run is" "$(grep -c . "$W/records")" 2
  world; trio restarting paused running; go
  ck "restarting and paused are left alone" "$(verdict)/$(calls)" "OK/"

  echo "--- a container that has never run (the 2026-12-14 state)"
  world; trio created; go
  ck "it is started" "$(verdict)/$(calls)" "RESTARTED/start proj-db-1;"
  ck "only after a second look 45 s later" "$(head -1 "$W/sleeps")/$(cat "$W/start-times")" "45/1797336045"
  ck "and watched for 20 s" "$(tail -n +2 "$W/sleeps" | awk '{ s += $1 } END { print s }')" 20
  ck "one page" "$(pages SERVICE_STOPPED)" 1
  local body; body="$(cat "$W/paged")"
  ck_has "the page names the container, since when and how long" "$body" "proj-db-1 — down since 2026-12-15T11:50:00Z (11 min)."
  ck_has "the page says what the job did" "$body" "This job started it (it was created), and it has run for 20 s since."
  ck_has "the page says a deploy was cut, and how to rerun it" "$body" 'A deploy was cut before it started this container'
  ck_has "the page names the rerun button" "$body" 'Re-run all jobs'
  ck "a healed page asks for no wave" "$(grep -c 'Action: dispatch' <<< "$body")" 0
  ck "the episode is recorded" "$(grep -c '"verdict": "RESTARTED"' "$W/records")" 1
  later 120; go
  ck "one OK run does not clear" "$(verdict)/$(clears SERVICE_STOPPED)" "OK/0"
  later 120; go
  ck "the second OK run does" "$(verdict)/$(clears SERVICE_STOPPED)" "OK/1"
  later 120; go
  ck "and only once" "$(clears SERVICE_STOPPED)/$(pages SERVICE_STOPPED)" "1/1"
  echo created > "$W/c/ddd/state"; later 120; go
  ck "the next episode pages again, inside 24 h" "$(verdict)/$(pages SERVICE_STOPPED)" "RESTARTED/2"

  echo "--- the second look"
  world; trio exited; echo "1797336030|c/ddd/state|running" > "$W/events"; go
  ck "a container that comes back within 45 s is not touched" "$(verdict)/$(calls)/$(pages SERVICE_STOPPED)" "OK//0"
  world; trio exited; echo "1797336030|c/ddd/state|running" > "$W/events"; echo "1797336030|c/aaa/state|exited" >> "$W/events"; go
  ck "one that stopped between the looks waits for the next run" "$(verdict)/$(calls)" "DEFERRED/"

  echo "--- one container per service"
  world; add 1aa 0123456789ab_proj-db-1 created db; add www proj-web-1 running web; add aaa proj-api-1 running api; go
  ck "the half-made container gets the declared name, then starts" "$(verdict)/$(calls)" "RESTARTED/rename 1aa proj-db-1;start proj-db-1;"
  world; trio exited; add 1aa 0123456789ab_proj-db-1 created db; go
  ck "the old one is set aside, the half-made one gets the name" "$(verdict)/$(calls)" "RESTARTED/rename ddd proj-db-1.cut-ddd;rename 1aa proj-db-1;start proj-db-1;"
  ck_has "the page says a deploy was cut" "$(cat "$W/paged")" "A deploy was cut"
  ck_has "since the old one stopped" "$(cat "$W/paged")" "down since 2026-12-15T11:55:00Z (6 min)"
  ck_has "and where the old one is" "$(cat "$W/paged")" "The old container is kept as proj-db-1.cut-ddd."
  later 120; go; later 120; go
  ck "the one set aside is not seen as a service" "$(verdict)/$(calls)" "OK/rename ddd proj-db-1.cut-ddd;rename 1aa proj-db-1;start proj-db-1;"
  world; trio exited; add 1aa 0123456789ab_proj-db-1 created db; echo "2026-11-30T00:00:00Z" > "$W/c/1aa/created"; go
  ck "a half-made one that is older stays where it is" "$(verdict)/$(calls)" "RESTARTED/start proj-db-1;"
  world; trio exited; add 1aa 0123456789ab_proj-db-1 created db; add 2bb ba9876543210_proj-db-1 created db; echo "2026-12-15T11:53:00Z" > "$W/c/2bb/created"; go
  ck "of two half-made ones the newest gets the name" "$(verdict)/$(calls)" "RESTARTED/rename ddd proj-db-1.cut-ddd;rename 2bb proj-db-1;start proj-db-1;"
  world; trio exited; add 1aa 0123456789ab_proj-db-1 running db; go
  ck "never while another container of the service runs" "$(verdict)/$(calls)" "FAILED/"
  ck_has "the page names the other one" "$(cat "$W/paged")" "0123456789ab_proj-db-1 runs for the same service"
  world; trio exited; add 1aa proj-db-2 paused db; go
  ck "whatever that other one is called" "$(verdict)/$(calls)" "FAILED/"
  world; trio exited; echo "1797336044|c/1aa/state|running" > "$W/events"; add 1aa proj-db-2 exited db; go
  ck "also when it starts during the wait" "$(verdict)/$(calls)" "FAILED/"
  world; add 1aa 0123456789ab_proj-db-1 created db; add 2bb ba9876543210_proj-db-1 created db; add www proj-web-1 running web; add aaa proj-api-1 running api; go
  ck "two half-made ones: neither is picked" "$(verdict)/$(calls)" "FAILED/"
  world; add 1aa notahexprefix_proj-db-1 created db; add www proj-web-1 running web; add aaa proj-api-1 running api; go
  ck "a name compose would not write is not a half-made one" "$(verdict)/$(calls)" "FAILED/"
  ck_has "absent pages as absent" "$(cat "$W/paged")" "docker has no container of this name"
  ck_has "an unfixed page names the next wave" "$(cat "$W/paged")" "Action: dispatch OPS-SERVICE-RESTART-W{NEXT}"
  later 120; go; later 120; go
  ck "absent for three runs is still one page" "$(verdict)/$(pages SERVICE_STOPPED)" "FAILED/1"
  world; add 1aa 0123456789ab_proj-db-1 created db; add www proj-web-1 running web; add aaa proj-api-1 running api; touch "$W/rename-fails"; go
  ck "a rename that fails starts nothing" "$(verdict)/$(calls)" "FAILED/rename 1aa proj-db-1;"
  later 120; go; later 120; go; later 120; go
  ck "and is bound like a start that fails" "$(calls)/$(pages SERVICE_STOPPED)" "rename 1aa proj-db-1;rename 1aa proj-db-1;rename 1aa proj-db-1;/1"
  world; trio removing; go
  ck "a state docker cannot start from is reported, not started" "$(verdict)/$(calls)" "FAILED/"
  world; printf '{"hosts":{"signal-1":{"containers":["solo"]}}}\n' > "$W/contract.json"; add sss solo created ""; add ttt other running ""; go
  ck "a container without compose labels works the same" "$(verdict)/$(calls)" "RESTARTED/start solo;"

  echo "--- the old container's restart policy decides which one may start"
  local policy
  for policy in unless-stopped no; do
    world; trio exited; add 1aa 0123456789ab_proj-db-1 created db; echo "$policy" > "$W/c/ddd/policy"; go
    ck "[$policy] docker leaves the old one stopped at boot: it is set aside" "$(verdict)/$(calls)" "RESTARTED/rename ddd proj-db-1.cut-ddd;rename 1aa proj-db-1;start proj-db-1;"
  done
  for policy in always on-failure ""; do
    world; trio exited; add 1aa 0123456789ab_proj-db-1 created db; echo "$policy" > "$W/c/ddd/policy"; go
    ck "[$policy] is not on the list: the old one runs itself, nothing is renamed" "$(verdict)/$(calls)" "RESTARTED/start proj-db-1;"
    ck "[$policy] the half-made one has never started" "$(cat "$W/c/1aa/state" "$W/c/1aa/started" | tr '\n' ' ')" "created 0001-01-01T00:00:00Z "
  done
  world; trio exited; add 1aa 0123456789ab_proj-db-1 created db; add 2bb ba9876543210_proj-db-1 created db; echo always > "$W/c/ddd/policy"; echo /opt/plausible-ce > "$W/c/ddd/dir"; go
  ck_has "the page names what is left over" "$(cat "$W/paged")" "Left as made, not started: 0123456789ab_proj-db-1 ba9876543210_proj-db-1."
  ck_has "and how to remove it before the next compose up" "$(cat "$W/paged")" "Next: First remove what is left over, or the next docker compose up can fail on a name: docker rm 0123456789ab_proj-db-1 ba9876543210_proj-db-1"
  world; trio exited exited; add 1aa 0123456789ab_proj-db-1 created db; add 2bb ba9876543210_proj-web-1 created web
  local c; for c in ddd www; do echo always > "$W/c/$c/policy"; echo /opt/plausible-ce > "$W/c/$c/dir"; done; go
  ck "two services cut: ONE line removes both, before the line that runs compose" "$(grep '^Next:' "$W/paged" | sed 's/.*: docker rm/rm/; s/.*Run it again: //' | tr '\n' ';')" "rm 0123456789ab_proj-db-1 ba9876543210_proj-web-1;cd /opt/plausible-ce && docker compose up -d;"
  later 120; go; later 120; go
  ck "with the old one running the episode ends as usual" "$(verdict)/$(pages SERVICE_STOPPED)/$(clears SERVICE_STOPPED)" "OK/1/1"
  world; trio exited running running error; add 1aa 0123456789ab_proj-db-1 created db; echo always > "$W/c/ddd/policy"; go; later 120; go; later 120; go
  ck "an old one that cannot start is never replaced by the new one" "$(verdict)/$(calls)/$(pages SERVICE_STOPPED)" "FAILED/start proj-db-1;start proj-db-1;start proj-db-1;/1"
  ck_has "and that page names what is left over too" "$(cat "$W/paged")" "docker rm 0123456789ab_proj-db-1"

  echo "--- two running containers of one service"
  world; trio running; add 1aa proj-db-1.cut-1aa running db; go
  ck "is a failure, and nothing is changed" "$(verdict)/$(calls)/$(pages SERVICE_STOPPED)" "FAILED//1"
  ck "only after a second look 45 s later" "$(cat "$W/sleeps")" 45
  ck_has "the page names both" "$(cat "$W/paged")" "proj-db-1 — running twice, first seen 2026-12-15T12:00:45Z (0 min). proj-db-1.cut-1aa runs for the same service"
  ck_has "and how to end it" "$(cat "$W/paged")" "docker stop proj-db-1.cut-1aa && docker rm proj-db-1.cut-1aa"
  later 120; go
  ck "one page while it lasts" "$(verdict)/$(pages SERVICE_STOPPED)" "FAILED/1"
  echo exited > "$W/c/1aa/state"; later 120; go; later 120; go
  ck "two OK runs after it ended clear it" "$(verdict)/$(clears SERVICE_STOPPED)" "OK/1"
  world; trio running; add 1aa proj-db-run-1aa running db; echo True > "$W/c/1aa/oneoff"; go
  ck "a docker compose run container is not a second one" "$(verdict)/$(cat "$W/sleeps")/$(pages SERVICE_STOPPED)" "OK//0"
  world; trio exited; add 1aa proj-db-run-1aa running db; echo True > "$W/c/1aa/oneoff"; go
  ck "but nothing is started beside it" "$(verdict)/$(calls)" "FAILED/"
  world; trio running; add 1aa proj-db-2 running db; echo "1797336030|c/1aa/state|exited" > "$W/events"; go
  ck "gone at the second look: OK" "$(verdict)/$(pages SERVICE_STOPPED)" "OK/0"
  world; trio running exited; add 1aa proj-db-2 exited db; printf '%s\n' "1797336030|c/1aa/state|running" "1797336030|c/www/state|running" > "$W/events"; go
  ck "new at the second look: the next run looks again" "$(verdict)/$(pages SERVICE_STOPPED)" "DEFERRED/0"
  world; trio running running exited; add 1aa proj-db-2 running db; go
  ck "another service that is down is still started" "$(verdict)/$(calls)/$(grep -c '^Condition:' "$W/paged")" "FAILED/start proj-api-1;/2"
  world; trio running; add 1aa proj-db-2 running db; printf '%s\n' /sbin/init "docker compose up -d" > "$W/ps"; go; later 840; go
  ck "during a deploy it waits" "$(verdict)/$(pages SERVICE_STOPPED)" "DEFERRED/0"
  later 60; go
  ck "for 15 minutes" "$(verdict)/$(pages SERVICE_STOPPED)" "DEFERRED/1"
  ck_has "and says what it is" "$(cat "$W/paged")" "1 service running twice, and this job never stops a container"
  world; trio exited; printf '%s\n' /sbin/init "docker compose up -d" > "$W/ps"; go; later 900; add 1aa proj-web-2 running web; go
  ck "one look is not enough there either" "$(pages SERVICE_STOPPED)/$(grep -c 'running twice' "$W/paged")" "1/0"
  later 120; go
  ck "two are" "$(pages SERVICE_STOPPED)/$(grep -c '^Condition: proj-web-1 — running twice' "$W/paged")" "2/1"
  ck_has "the log line of a deferred run names what is down" "$OUT" "SERVICE_RUN=DEFERRED down: proj-db-1; a compose command"

  echo "--- dependencies first"
  world; trio exited exited exited; go
  ck "db, then api, then web" "$(verdict)/$(calls)" "RESTARTED/start proj-db-1;start proj-api-1;start proj-web-1;"
  ck "three services, one page" "$(pages SERVICE_STOPPED)/$(grep -c '^Condition:' "$W/paged")" "1/3"

  echo "--- the check after a start"
  world; trio exited running running slow; go
  ck "healthy after 40 s is a restart" "$(verdict)/$(tail -n +2 "$W/sleeps" | awk '{ s += $1 } END { print s }')" "RESTARTED/40"
  world; trio exited running running sick; go
  ck "not healthy after 60 s is a failure" "$(verdict)/$(tail -n +2 "$W/sleeps" | awk '{ s += $1 } END { print s }')" "FAILED/60"
  ck_has "and pages as one" "$(cat "$W/paged")" "not healthy after 60 s"
  world; trio exited running running loops; go
  ck "a restart loop is a failure, paged at once" "$(verdict)/$(pages SERVICE_STOPPED)" "FAILED/1"
  world; trio exited running running rebirth; go
  ck "docker restarting it between two polls counts as a loop" "$(verdict)" FAILED
  world; trio exited running running vanish; go
  ck "docker gone after the start is INDETERMINATE" "$(verdict)/$(pages SERVICE_STOPPED)" "INDETERMINATE/0"
  rm "$W/dead"; later 120; go
  ck "and the episode still gets its page once docker answers" "$(verdict)/$(pages SERVICE_STOPPED)" "OK/1"

  echo "--- the bound"
  world; trio exited running running error; go
  ck "a failed start is not the outcome yet" "$(verdict)/$(pages SERVICE_STOPPED)" "FAILED/0"
  later 120; go; later 120; go
  ck "the third one is" "$(verdict)/$(pages SERVICE_STOPPED)" "FAILED/1"
  ck_has "the page says it could not restart, and why" "$(cat "$W/paged")" "Could not restart it: 3 starts in 6 h. The last one: Error response from daemon: Address already in use"
  later 120; go
  ck "there is no fourth start and no second page" "$(grep -c '^start' "$W/calls")/$(pages SERVICE_STOPPED)" "3/1"
  later 21700; go
  ck "6 hours later it may try again" "$(grep -c '^start' "$W/calls")" 4
  world; trio exited running running dies; go
  ck_has "a container that stops again inside 20 s used up a start" "$OUT" "result=START_FAILED start=1/3 it stopped again with exit code 3"
  world; trio exited; go
  local i; for i in 1 2; do echo exited > "$W/c/ddd/state"; later 60; go; done
  ck "restarted three times in one episode: still one page" "$(verdict)/$(pages SERVICE_STOPPED)/$(clears SERVICE_STOPPED)" "RESTARTED/1/0"
  echo exited > "$W/c/ddd/state"; later 60; go
  ck "then it cannot be: a worse outcome pages once more" "$(verdict)/$(pages SERVICE_STOPPED)/$(clears SERVICE_STOPPED)" "FAILED/2/1"
  ck "and the bound held" "$(grep -c '^start' "$W/calls")" 3

  echo "--- one page per failure, not per host"
  world; trio running; add 1aa proj-db-2 running db; go
  echo exited > "$W/c/ddd/state"; echo exited > "$W/c/1aa/state"; echo error > "$W/c/ddd/onstart"; again 3
  ck "paged as running twice, then it cannot be started: that pages too" "$(verdict)/$(pages SERVICE_STOPPED)" "FAILED/2"
  ck_has "and says so" "$(last_page)" "proj-db-1 — down since 2026-12-15T11:55:00Z"
  ck_has "with the starts it tried" "$(last_page)" "Could not restart it: 3 starts in 6 h"
  world; trio exited running running error; rm -r "$W/c/www"; go; again 2
  ck "one service absent, another one cannot be started" "$(verdict)/$(pages SERVICE_STOPPED)" "FAILED/2"
  echo running > "$W/c/ddd/state"; again 2; later 36000; go
  ck "repaired by hand, while the first is still absent: no page" "$(verdict)/$(pages SERVICE_STOPPED)" "FAILED/2"
  echo exited > "$W/c/ddd/state"; echo "2026-12-15T22:10:00Z" > "$W/c/ddd/finished"; again 3
  ck "it fails again 10 h later: a new failure, a new page" "$(verdict)/$(pages SERVICE_STOPPED)/$(delivered)" "FAILED/3/3"
  ck_has "with the new failure's own start" "$(last_page)" "proj-db-1 — down since 2026-12-15T22:10:00Z"
  again 2
  ck "and one page while it lasts" "$(pages SERVICE_STOPPED)" 3
  world; trio exited; rm -r "$W/c/www"; go; again 1; echo exited > "$W/c/ddd/state"; again 1
  ck "up for one run is not repaired" "$(calls)/$(pages SERVICE_STOPPED)" "start proj-db-1;start proj-db-1;/1"
  again 2; echo exited > "$W/c/ddd/state"; again 1
  ck "up for two is, so a third stop pages" "$(grep -c '^start' "$W/calls")/$(pages SERVICE_STOPPED)/$(delivered)" "3/2/2"
  world; trio running; rm -r "$W/c/www" "$W/c/aaa"; go; add www proj-web-1 running web; again 2; later 36000; go; rm -r "$W/c/www"; again 1
  ck "absent, back for two runs, absent again: a new page" "$(verdict)/$(pages SERVICE_STOPPED)" "FAILED/2"
  ck_has "that counts from the second time, not from the first" "$(last_page)" "proj-web-1 — down since 2026-12-15T22:09:45Z (0 min)"
  world; trio exited running running vanish; rm -r "$W/c/www"; go; rm "$W/dead"; again 3; add www proj-web-1 running web; again 1
  ck "a start no run has reported yet is not forgotten while another service is down" "$(verdict)/$(pages SERVICE_STOPPED)/$(last_page | grep -c 'proj-db-1 .*An earlier run of this job started it')" "OK/2/1"
  world; trio running; add 1aa proj-db-2 running db; go; echo "2026-12-15T14:00:00Z" > "$W/hold"; echo exited > "$W/c/aaa/state"; again 3
  ck "a hold hides nothing that still lasts" "$(verdict)/$(pages SERVICE_STOPPED)" "HELD/1"
  rm "$W/hold"; echo running > "$W/c/aaa/state"; again 1
  ck "so after it there is no second page for the same two containers" "$(verdict)/$(pages SERVICE_STOPPED)" "FAILED/1"

  echo "--- could not try a start, and tried without success: two failures"
  world; trio running; rm -r "$W/c/ddd"; go; again 1
  ck "absent: one page" "$(verdict)/$(calls)/$(pages SERVICE_STOPPED)" "FAILED//1"
  add ddd proj-db-1 created db "" error; again 2
  ck "made again, two starts fail: no page yet" "$(verdict)/$(grep -c '^start' "$W/calls")/$(pages SERVICE_STOPPED)" "FAILED/2/1"
  again 1
  ck "the third one spends the bound: a second page" "$(verdict)/$(grep -c '^start' "$W/calls")/$(pages SERVICE_STOPPED)/$(delivered)" "FAILED/3/2/2"
  ck_has "that says what failed now" "$(last_page)" "Could not restart it: 3 starts in 6 h. The last one: Error response from daemon: Address already in use"
  again 2; rm -r "$W/c/ddd"; again 2
  ck "each of the two pages once, also when the first comes back" "$(verdict)/$(pages SERVICE_STOPPED)" "FAILED/2"
  world; trio exited running running error; add 1aa proj-db-2 running db; go; again 1
  ck_has "another one runs for the service: not started" "$(last_page)" "Not started: proj-db-2 runs for the same service"
  echo exited > "$W/c/1aa/state"; again 3
  ck "that one stops, and the starts fail up to the bound: a second page" "$(verdict)/$(grep -c '^start' "$W/calls")/$(pages SERVICE_STOPPED)" "FAILED/3/2"
  ck_has "that says it could not restart" "$(last_page)" "Could not restart it: 3 starts in 6 h"
  world; trio exited running running error; go; again 2; rm -r "$W/c/ddd"; again 2
  ck "the other way round: the starts failed, then it is absent" "$(verdict)/$(pages SERVICE_STOPPED)" "FAILED/2"
  ck_has "and the page says so" "$(last_page)" "Not started: docker has no container of this name."
  add ddd proj-db-1 created db "" error; again 2
  ck "made again with the bound spent: the first page has said that" "$(verdict)/$(grep -c '^start' "$W/calls")/$(pages SERVICE_STOPPED)" "FAILED/3/2"
  world; trio running; rm -r "$W/c/ddd"; go
  add 1aa 0123456789ab_proj-db-1 created db; add 1bb 1123456789ab_proj-db-1 created db; again 1
  ck_has "absent, then two half-made ones" "$OUT" "Not started: several half-made containers exist"
  ck "is still a start this job could not try: no page" "$(verdict)/$(pages SERVICE_STOPPED)" "FAILED/1"
  printf '%s\n' /sbin/init "docker compose up -d" > "$W/ps"; again 9
  ck "nor does staying out of it for 16 minutes page" "$(verdict)/$(pages SERVICE_STOPPED)" "DEFERRED/1"
  echo /sbin/init > "$W/ps"; rm -r "$W/c/1bb"; again 1
  ck "nor does the start that works" "$(verdict)/$(pages SERVICE_STOPPED)" "RESTARTED/1"
  again 2
  ck "two OK runs end the episode without one" "$(verdict)/$(pages SERVICE_STOPPED)/$(clears SERVICE_STOPPED)" "OK/1/1"

  echo "--- the old container that was set aside"
  world; trio exited; add 1aa 0123456789ab_proj-db-1 created db "" dies; go
  ck "the new one dies on its first start: no page yet" "$(verdict)/$(calls)/$(pages SERVICE_STOPPED)" "FAILED/rename ddd proj-db-1.cut-ddd;rename 1aa proj-db-1;start proj-db-1;/0"
  echo ok > "$W/c/1aa/onstart"; again 1
  ck "the next run starts it" "$(verdict)/$(pages SERVICE_STOPPED)" "RESTARTED/1"
  ck_has "and its page names the old one" "$(last_page)" "The old container is kept as proj-db-1.cut-ddd."
  world; trio exited; add 1aa 0123456789ab_proj-db-1 created db "" dies; go; again 2
  ck "three deaths" "$(verdict)/$(pages SERVICE_STOPPED)" "FAILED/1"
  ck_has "the page about them names the old one" "$(last_page)" "The old container is kept as proj-db-1.cut-ddd."
  world; trio exited; echo proj-db-1.cut-ddd > "$W/c/ddd/name"; add 1aa 0123456789ab_proj-db-1 created db; go
  ck "a run cut between the two renames is finished by the next" "$(verdict)/$(calls)" "RESTARTED/rename 1aa proj-db-1;start proj-db-1;"
  ck_has "and the page names the old one" "$(last_page)" "The old container is kept as proj-db-1.cut-ddd."
  world; trio exited; add 1aa 0123456789ab_proj-db-1 created db "" dies; go; rm -r "$W/c/ddd"; echo ok > "$W/c/1aa/onstart"; again 1
  ck "removed since then: the page does not name it" "$(verdict)/$(pages SERVICE_STOPPED)/$(last_page | grep -c 'cut-ddd')" "RESTARTED/1/0"
  world; trio exited running running vanish; add 1aa proj-db-1.cut-1aa exited db; go; rm "$W/dead"; again 1
  ck_has "so does the page an earlier run left to this one" "$(last_page)" "An earlier run of this job started it; it runs now. The old container is kept as proj-db-1.cut-1aa."
  world; trio running; add 1aa proj-db-1.cut-1aa running db; go
  ck "not said twice when it is the one that runs beside" "$(grep -o 'proj-db-1.cut-1aa' <<< "$(grep '^Condition:' "$W/paged")" | grep -c .)" 1

  echo "--- stay out"
  local argv
  for argv in "bash -c cd /opt/x && docker compose up -d --build --force-recreate" "rsync /opt/x/.deploy-staging-1 y" \
              "docker compose -f /opt/plausible-ce/compose.yml --env-file .env pull-x?docker compose down" \
              "/usr/libexec/docker/cli-plugins/docker-compose compose up -d"; do
    world; trio exited; printf '%s\n' /sbin/init "$argv" > "$W/ps"; go
    ck "stays out of: $argv" "$(verdict)/$(calls)/$(pages SERVICE_STOPPED)" "DEFERRED//0"
  done
  world; trio exited; echo "179.9 1.0" > "$W/uptime"; go
  ck "stays out for 180 s after boot" "$(verdict)/$(calls)" "DEFERRED/"
  world; trio exited; echo "180.0 1.0" > "$W/uptime"; go
  ck "and not longer" "$(verdict)" RESTARTED
  world; trio exited; echo "1797336040|ps|/sbin/init\\\\ndocker compose up -d" > "$W/events"; go
  ck "a deploy that starts during the wait is seen" "$(verdict)/$(calls)" "DEFERRED/"
  world; trio exited exited; echo "1797336060|ps|/sbin/init\\\\ndocker compose up -d" > "$W/events"; go
  ck "one that starts between two starts is seen" "$(verdict)/$(calls)" "DEFERRED/start proj-db-1;"
  world; trio exited; printf '%s\n' /sbin/init "docker compose up -d" > "$W/ps"; go; later 840; go
  ck "14 minutes of staying out: no page" "$(verdict)/$(pages SERVICE_STOPPED)" "DEFERRED/0"
  later 60; go
  ck "15 minutes: one page" "$(verdict)/$(pages SERVICE_STOPPED)" "DEFERRED/1"
  ck_has "which says why" "$(cat "$W/paged")" "This job has not touched it: a compose command that changes containers is running."
  later 120; go
  ck "and not a second one" "$(pages SERVICE_STOPPED)" 1

  echo "--- hold"
  world; trio exited; echo "2026-12-15T14:00:00Z" > "$W/hold"; go
  ck "a hold is kept" "$(verdict)/$(calls)/$(pages SERVICE_STOPPED)" "HELD//0"
  later 7300; go
  ck "and ends by itself" "$(verdict)/$(calls)" "RESTARTED/start proj-db-1;"
  ck_has "an ended hold is logged" "$OUT" "SERVICE_HOLD=IGNORED it ended at 2026-12-15T14:00:00Z"
  local bad
  for bad in "2026-12-15T17:00:00Z" "2026-12-15T14:00:00" "forever" "" "2026-13-45T14:00:00Z" "2026-12-15T14:00:00Z and more"; do
    world; trio exited; printf '%s\n' "$bad" > "$W/hold"; go
    ck "no hold, and logged: [$bad]" "$(verdict)/$(grep -c '^SERVICE_HOLD=IGNORED' <<< "$OUT")" "RESTARTED/1"
  done
  world; trio running; echo "2026-12-15T16:00:00Z" > "$W/hold"; go
  ck "a hold of exactly 4 h shows while nothing is down" "$(verdict)/$(grep -c '^SERVICE_HOLD=ACTIVE 2026-12-15T16:00:00Z' <<< "$OUT")" "OK/1"

  echo "--- blind"
  world; trio exited; touch "$W/dead"; go; later 120; go
  ck "two blind runs do not page" "$(verdict)/$(pages SERVICE_RESTART_BLIND)" "INDETERMINATE/0"
  later 120; go
  ck "the third does" "$(verdict)/$(pages SERVICE_RESTART_BLIND)" "INDETERMINATE/1"
  later 120; go
  ck "the fourth does not" "$(pages SERVICE_RESTART_BLIND)" 1
  rm "$W/dead"; later 120; go
  ck "seeing again clears it" "$(clears SERVICE_RESTART_BLIND)" 1
  world; trio exited; go MONITORING_HOST_LABELS=
  ck "no host label: nothing is started" "$(verdict)/$(calls)" "INDETERMINATE/"
  echo signal-1 > "$W/label"; go MONITORING_HOST_LABELS=
  ck "the label file is the fallback" "$(verdict)" RESTARTED
  world; trio exited; go MONITORING_HOST_LABELS=mars-1
  ck "a host the contract does not name" "$(verdict)/$(calls)" "INDETERMINATE/"
  world; trio exited; echo '{"hosts":' > "$W/contract.json"; go
  ck "a torn contract" "$(verdict)/$(calls)" "INDETERMINATE/"
  world; trio exited; echo '{"hosts":{"signal-1":{"containers":[]}}}' > "$W/contract.json"; go
  ck "a contract that names nothing is not a healthy host" "$(verdict)" INDETERMINATE
  world; trio running; touch "$W/no-signatures"; go
  ck "unreadable deploy signatures show before they matter" "$(verdict)" INDETERMINATE
  world; trio exited; : > "$W/ps"; go
  ck "an empty process table starts nothing" "$(verdict)/$(calls)" "INDETERMINATE/"
  world; trio exited; rm "$W/uptime"; go
  ck "an unreadable uptime starts nothing" "$(verdict)/$(calls)" "INDETERMINATE/"
  world; trio exited; go SERVICE_RESTART_STATE="$W/nowhere/state.json"
  ck "no state file, no start: it pages at once" "$(verdict)/$(calls)/$(pages SERVICE_RESTART_BLIND)" "INDETERMINATE//1"
  go SERVICE_RESTART_STATE="$W/nowhere/state.json"
  ck "and once a day, not every run" "$(pages SERVICE_RESTART_BLIND)" 1
  go
  ck "then clears" "$(verdict)/$(clears SERVICE_RESTART_BLIND)" "RESTARTED/1"
  world; trio exited; echo '{torn' > "$W/state.json"; go
  ck "a torn state file is moved aside, never trusted" "$(verdict)/$(ls "$W" | grep -c 'state.json.corrupt-')" "RESTARTED/1"
  world; trio exited; echo '{"ep":{"opened":1}}' > "$W/state.json"; go
  ck "so is one with half an episode in it" "$(verdict)/$(ls "$W" | grep -c 'state.json.corrupt-')" "RESTARTED/1"
  local ep='"opened":1,"seen":{},"acted":{},"paged":{},"pending":null,"resends":0'
  for bad in '{"starts":{"proj-db-1":"abc"}}' '{"starts":{"proj-db-1":["abc"]}}' '{"starts":{"proj-db-1":[true]}}' '{"ok":true}' '{"out_since":"x"}' \
             '{"ind":1e3}' "{\"ep\":{$ep,\"seen\":[]}}" "{\"ep\":{$ep,\"acted\":{\"proj-db-1\":null}}}" "{\"ep\":{$ep,\"paged\":{\"proj-db-1\":\"3\"}}}" "{\"ep\":{$ep,\"pending\":7}}" "{\"ep\":{$ep,\"resends\":-1}}" \
             "{\"ep\":{$ep,\"up\":{\"proj-db-1\":\"1\"}}}" "{\"ep\":{$ep,\"pending_at\":null}}"; do
    world; trio exited; echo "$bad" > "$W/state.json"; go
    ck "a wrong type inside is not trusted: $bad" "$(verdict)/$(ls "$W" | grep -c 'state.json.corrupt-')/$(calls)" "RESTARTED/1/start proj-db-1;"
  done
  world; trio exited; echo "{\"starts\":{\"proj-db-1\":[1797330000,1797330001]},\"ep\":{$ep}}" > "$W/state.json"; go
  ck "a sound one is kept, with its count" "$(verdict)/$(ls "$W" | grep -c 'state.json.corrupt-')/$(grep -c 'start=3/3' <<< "$OUT")" "RESTARTED/0/1"
  world; trio running; echo 1797335880 > "$W/alerts/SERVICE_STOPPED-last-fired-at"
  echo '{"ok":1,"ep":{"opened":1797335880,"seen":{"proj-db-1":1797335880},"acted":{"proj-db-1":1797335700},"paged":{"proj-db-1":1},"pending":null,"resends":0}}' > "$W/state.json"; go
  ck "an episode the job's earlier version opened ends as usual" "$(verdict)/$(ls "$W" | grep -c 'state.json.corrupt-')/$(pages SERVICE_STOPPED)/$(clears SERVICE_STOPPED)" "OK/0/0/1"
  world; trio running; go SERVICE_RESTART_PY="$tmp/bin/py-no-close"; later 120; go SERVICE_RESTART_PY="$tmp/bin/py-no-close"; later 120; go SERVICE_RESTART_PY="$tmp/bin/py-no-close"
  ck "a run that cannot close its books pages once a day, not every run" "$(pages SERVICE_RESTART_BLIND)/$(clears SERVICE_RESTART_BLIND)" "1/0"
  later 120; go
  ck "and clears when a run could" "$(verdict)/$(pages SERVICE_RESTART_BLIND)/$(clears SERVICE_RESTART_BLIND)/$(ls "$W" | grep -c blind-stamp)" "OK/1/1/0"
  world; trio exited; go SERVICE_RESTART_PY=/nonexistent/python
  ck "no python: nothing is started, and it says so" "$(verdict)/$(calls)/$(pages SERVICE_RESTART_BLIND)" "INDETERMINATE//1"

  echo "--- delivery"
  world; trio exited; touch "$W/telegram-down"; go
  ck_has "a page Telegram did not take is kept" "$OUT" "PAGE_UNDELIVERED alert=SERVICE_STOPPED retry on the next run"
  rm "$W/telegram-down"; later 120; go
  ck "and sent by the next run" "$(verdict)/$(pages SERVICE_STOPPED)" "OK/2"
  later 120; go; later 120; go
  ck "then the episode ends as usual" "$(pages SERVICE_STOPPED)/$(clears SERVICE_STOPPED)" "2/1"

  skip_to() { sed "s/\"resends\": [0-9]*/\"resends\": $1/" "$W/state.json" > "$W/state.new" && mv "$W/state.new" "$W/state.json"; }
  world; trio exited; rm -r "$W/c/ddd"; touch "$W/telegram-down"; go; skip_to 29; later 120; go
  ck "the 30th resend is still tried" "$(verdict)/$(pages SERVICE_STOPPED)" "FAILED/2"
  later 120; go
  ck "after it, not on every run" "$(pages SERVICE_STOPPED)" 2
  rm "$W/telegram-down"; skip_to 58; later 120; go; later 120; go; later 120; go
  ck "but the page is not lost: Telegram is back, the service still down, one page" "$(verdict)/$(grep -c SERVICE_STOPPED "$W/delivered")" "FAILED/1"
  world; trio exited; touch "$W/telegram-down"; go; skip_to 40; later 120; go; later 120; go; later 120; go
  ck "an episode does not end with its page unsent" "$(verdict)/$(clears SERVICE_STOPPED)" "OK/0"
  rm "$W/telegram-down"; skip_to 59; later 120; go; later 120; go; later 120; go
  ck "it ends after the page arrived" "$(grep -c SERVICE_STOPPED "$W/delivered")/$(clears SERVICE_STOPPED)" "1/1"

  world; trio exited; touch "$W/telegram-down"; go; rm "$W/telegram-down"
  echo exited > "$W/c/www/state"; again 1
  ck "an undelivered page, then another service: one page" "$(verdict)/$(pages SERVICE_STOPPED)/$(delivered)" "RESTARTED/2/1"
  ck_has "it names the new one" "$(last_page)" "Condition: proj-web-1 — down since"
  ck_has "and the one nobody read about" "$(last_page)" "Condition: proj-db-1 — down since"
  again 2
  ck "then the episode ends as usual" "$(verdict)/$(delivered)/$(clears SERVICE_STOPPED)" "OK/1/1"
  world; trio exited; touch "$W/telegram-down"; go; echo exited > "$W/c/www/state"; again 1; echo exited > "$W/c/aaa/state"; rm "$W/telegram-down"; again 1
  ck "two undelivered pages: all three services are in the one that arrives" "$(delivered)/$(last_page | grep '^Condition:' | awk '{ print $2 }' | sort | tr '\n' ' ')" "1/proj-api-1 proj-db-1 proj-web-1 "
  world; trio exited; go
  python3 - "$W/state.json" <<'LONG'
import json, sys
st = json.load(open(sys.argv[1]))
st["ep"]["pending"] = "".join("Condition: old-%02d — %s\n" % (i, "x" * 300) for i in range(40))
json.dump(st, open(sys.argv[1], "w"))
LONG
  rm -f "$W/alerts"/*; echo exited > "$W/c/www/state"; again 1
  ck "a page stays under the 4096 characters Telegram takes" "$(last_page | python3 -c 'import sys; t = sys.stdin.buffer.read().decode(); print(1500 < len(t) < 4096, "old-00" in t, "the log has what came before" in t)')" "True True True"

  world; trio exited; touch "$W/cut-before"; cut_go
  ck "a run killed before Telegram took its page" "$(delivered)/$(grep -c SERVICE_RESTART_VERDICT <<< "$OUT")" "0/0"
  again 1
  ck "leaves it to the next run" "$(verdict)/$(delivered)" "OK/1"
  ck_has "as it was" "$(last_page)" "Condition: proj-db-1 — down since 2026-12-15T11:55:00Z"
  again 2
  ck "and the episode ends once" "$(verdict)/$(delivered)/$(clears SERVICE_STOPPED)" "OK/1/1"
  world; trio exited; touch "$W/cut-after"; cut_go; again 3
  ck "killed after Telegram took it: it is not sent again" "$(verdict)/$(delivered)/$(clears SERVICE_STOPPED)" "OK/1/1"
  world; trio exited; go; for i in 1 2; do echo exited > "$W/c/ddd/state"; later 60; go; done
  echo exited > "$W/c/ddd/state"; later 60; touch "$W/cut-clear"; cut_go
  ck "killed at the clear, with the older page's marker still there" "$(delivered)/$(clears SERVICE_STOPPED)" "1/0"
  again 1
  ck "the worse outcome still arrives" "$(verdict)/$(delivered)/$(clears SERVICE_STOPPED)" "FAILED/2/1"
  world; trio exited; rm -r "$W/alerts"; go; again 1
  ck "a host without the wrapper's marker folder sends once" "$(verdict)/$(pages SERVICE_STOPPED)" "OK/1"

  world; trio running; head -c 5242880 /dev/zero > "$W/log"; go
  ck "a 5 MB log stays" "$(ls "$W" | grep -c '^log')" 1
  echo x >> "$W/log"; go
  ck "a larger one is rotated away" "$(ls "$W" | grep '^log')" "log.1"

  echo "--- the compose matcher"
  local want
  while IFS='|' read -r want argv; do
    PS_SNAPSHOT="$argv"
    if ps_matches "$COMPOSE_RE"; then ck "changes containers: $argv" yes "$want"; else ck "does not: $argv" no "$want"; fi
  done <<'ARGV'
yes|docker compose up -d
yes|docker compose -p x -f /opt/a/b.yml up
yes|docker compose --project-directory /opt/x --profile web restart api
yes|docker-compose stop
yes|docker compose rm -f
yes|docker compose --dry-run up
no|docker compose ps
no|docker compose logs -f up
no|docker compose exec -T db start
no|docker compose -f x.yml exec db up
no|docker exec crypto-quant-signal-mcp-mcp-server-1 node dist/scripts/start.js
no|docker compose upload
no|vi docker compose.yml up
ARGV
  ck "the pattern does not match its own text" "$(PS_SNAPSHOT="$COMPOSE_RE"; ps_matches "$COMPOSE_RE" && echo yes || echo no)" no

  echo "--- what the fakes replace"
  ck "dk refuses a verb that is not on the list" "$(dk stop x 2>/dev/null; echo $?)" 97
  ck "no fake docker saw a forbidden verb" "$(cat "$tmp"/w*/calls | grep -c FORBIDDEN)" 0
  local real; real="$(env -i PATH="$PATH" bash "$self" --print-defaults)"
  while IFS= read -r argv; do ck_has "default $argv" "$real" "$argv"; done <<'DEFAULTS'
LOG=/var/log/algovault-service-restart.log
IDENTITY_FILE=/etc/algovault-host-label
CONTRACT=/opt/algovault-monitoring/boot-contract.json
SIGNATURES=/opt/algovault-monitoring/kernel-auto-reboot.sh
SEND=/opt/algovault-monitoring/send_telegram.sh
ALERT_STATE_DIR=/opt/algovault-monitoring/.alert-state
RESULT_LOG_DIR=/opt/algovault-monitoring
STATE=/var/lib/algovault-monitoring/service-restart-state.json
HOLD_FILE=/var/lib/algovault-monitoring/service-restart.hold
BLIND_STAMP=/run/algovault-service-restart.blind
UPTIME_FILE=/proc/uptime
COMMANDS=docker ps python3 sleep date timeout
DEFAULTS

  rm -rf "$tmp"
  if [ "$n" -lt 500 ]; then
    echo "SELF-TEST: only $n checks ran (expected at least 500)"; echo "SELF_TEST_VERDICT=INDETERMINATE"; return 3
  fi
  if [ "$fails" -gt 0 ]; then echo "SELF-TEST: $fails of $n failed"; echo "SELF_TEST_VERDICT=FAIL"; return 1; fi
  echo "SELF-TEST: $n checks"; echo "SELF_TEST_VERDICT=PASS"; return 0
}

print_defaults() {
  printf '%s\n' "LOG=$LOG" "IDENTITY_FILE=$IDENTITY_FILE" "CONTRACT=$CONTRACT" "SIGNATURES=$SIGNATURES" "SEND=$SEND" \
    "ALERT_STATE_DIR=$ALERT_STATE_DIR" "RESULT_LOG_DIR=$RESULT_LOG_DIR" "STATE=$STATE" "HOLD_FILE=$HOLD_FILE" \
    "BLIND_STAMP=$BLIND_STAMP" "UPTIME_FILE=$UPTIME_FILE" \
    "COMMANDS=$DOCKER_BIN $PS_BIN $PY_BIN $SLEEP_BIN $DATE_BIN $TIMEOUT_BIN"
}

case "${1:-}" in
  "") trap on_exit EXIT; cmd_run; exit 0 ;;
  --self-test) cmd_self_test ;;
  --print-defaults) print_defaults ;;
  *) echo "usage: $0 [--self-test|--print-defaults]" >&2; exit 2 ;;
esac
