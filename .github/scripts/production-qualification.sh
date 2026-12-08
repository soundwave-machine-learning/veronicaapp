#!/usr/bin/env bash
# Production start-up qualification for Veronica on a native Linux CI runner.
#
# Runs the BUILT app with the exact Render start command (render.yaml `startCommand`:
# `node dist/server/scripts/start.js`), with a fresh temporary database, a random throw-away
# password and fictional data only. The server is reached on 127.0.0.1 from inside the runner;
# nothing is published. This proves the app on Linux. It is not a reproduction of Render itself.
# Graceful shutdown is tested by sending SIGTERM to the TOP-LEVEL process of that command (what a
# host signals), which must be the server itself: no wrapper, no child, no orphan. A hard stop
# (SIGKILL) checks that saved data survives. What `npm start` does on SIGTERM is recorded as an
# observation only, because Render no longer starts Veronica through npm (RELEASE-RC SUP-4).
#
# Usage (from the repository root, after `npm ci` and `npm run build`):
#   bash .github/scripts/production-qualification.sh
set -uo pipefail

APP_DIR="$(pwd)"
WORK="$(mktemp -d)"
PORT="${QUAL_PORT:-3999}"
BASE="http://127.0.0.1:${PORT}"
DB="${WORK}/qualification.db"
LOG="${WORK}/server.log"
PASSWORD="ci-$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::add-mask::${PASSWORD}"; fi
SERVER_PID=""
PASSED=0
FAILED=0
RESULTS=()

record() { # record <PASS|FAIL|INFO> <check> [detail]   (INFO = observation, not counted)
  local status="$1" name="$2" detail="${3:-}"
  if [ "$status" = PASS ]; then PASSED=$((PASSED + 1)); elif [ "$status" = FAIL ]; then FAILED=$((FAILED + 1)); fi
  RESULTS+=("| ${status} | ${name} | ${detail} |")
  echo "${status}  ${name}${detail:+  (${detail})}"
  # A failed check also becomes a GitHub annotation, so the reason is visible on the run page.
  if [ "$status" = FAIL ] && [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::error title=Linux qualification::${name}${detail:+ (${detail})}"; fi
  if [ "$status" = INFO ] && [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::notice title=Linux qualification observation::${name}${detail:+ (${detail})}"; fi
}
check() { # check <check name> <detail> <command...>
  local name="$1" detail="$2"; shift 2
  if "$@"; then record PASS "$name" "$detail"; else record FAIL "$name" "$detail"; fi
}

# A clean environment for every start: only what the shell needs plus the settings under test.
run_env() { env -i PATH="$PATH" HOME="$HOME" TZ=UTC "$@"; }

port_free() { ! ss -ltn "sport = :${PORT}" | grep -q LISTEN; }
wait_port_free() { for _ in $(seq 1 "${1:-20}"); do port_free && return 0; sleep 0.5; done; port_free; }
# The process that holds the port.
listener_pid() { ss -ltnpH "sport = :${PORT}" 2>/dev/null | grep -o 'pid=[0-9]*' | head -n 1 | cut -d= -f2; }
is_descendant() { # is_descendant <pid> <ancestor pid>
  local p="$1"
  while [ -n "$p" ] && [ "$p" -gt 1 ] 2>/dev/null; do
    [ "$p" = "$2" ] && return 0
    p=$(ps -o ppid= -p "$p" 2>/dev/null | tr -d ' ') # (npm renames itself "npm start", so /proc/PID/stat fields shift)
  done
  return 1
}
NODE_PID=""

# The exact Render start command (render.yaml startCommand). Checked against render.yaml below.
START_CMD=(node dist/server/scripts/start.js)
# Veronica processes still alive (any server started from this checkout's launcher or entry file).
veronica_pids() { pgrep -f 'dist/server/(scripts/start|server/index)\.js' || true; }

# Starts the server and returns 0 only when THIS start answers: the port must be free first, and the
# process that then holds the port must be this start (never an older copy).
# mode "render" (default): the exact Render command as a direct background job, so $! is the
#   top-level process the host would signal, and it must hold the port itself.
# mode "npm": `npm start`, for the observation in section 8 (the server is then a child of npm).
start_server() {
  local mode="${1:-render}"
  NODE_PID=""
  if ! port_free; then echo "port ${PORT} is still in use before the start"; return 1; fi
  if [ "$mode" = npm ]; then
    env -i PATH="$PATH" HOME="$HOME" TZ=UTC DATABASE_PATH="$DB" APP_PASSWORD="$PASSWORD" PORT="$PORT" npm start >"$LOG" 2>&1 &
  else
    env -i PATH="$PATH" HOME="$HOME" TZ=UTC DATABASE_PATH="$DB" APP_PASSWORD="$PASSWORD" PORT="$PORT" "${START_CMD[@]}" >"$LOG" 2>&1 &
  fi
  SERVER_PID=$!
  for _ in $(seq 1 60); do
    if curl -fsS "${BASE}/api/health" >/dev/null 2>&1; then
      NODE_PID=$(listener_pid)
      if [ "$mode" = npm ] && is_descendant "$NODE_PID" "$SERVER_PID"; then return 0; fi
      if [ "$mode" != npm ] && [ "$NODE_PID" = "$SERVER_PID" ]; then return 0; fi
      echo "the server on port ${PORT} (pid ${NODE_PID:-?}) is not the process just started (pid ${SERVER_PID})"; return 1
    fi
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then return 1; fi
    sleep 0.5
  done
  return 1
}

# Graceful stop the way a host does it: SIGTERM to the TOP-LEVEL process of the start command
# (with the Render command that is the server itself). Returns its exit code; sets STOP_SECONDS.
STOP_SECONDS=""
stop_server() {
  local code=0 started
  if [ -z "$SERVER_PID" ] || ! kill -0 "$SERVER_PID" 2>/dev/null; then echo "no server process to stop"; return 98; fi
  ps -o pid,ppid,stat,args --forest -g "$(ps -o pgid= -p "$SERVER_PID" | tr -d ' ')" 2>/dev/null | grep -v ' ps ' || true
  started=$(date +%s.%N)
  kill -TERM "$SERVER_PID"
  wait "$SERVER_PID" || code=$?
  STOP_SECONDS=$(awk -v a="$started" -v b="$(date +%s.%N)" 'BEGIN{printf "%.2f", b-a}')
  SERVER_PID=""; NODE_PID=""
  return "$code"
}

cleanup() {
  local pid
  if [ -n "$SERVER_PID" ]; then kill -TERM "$SERVER_PID" 2>/dev/null; fi
  # A server left behind by the npm-wrapper observation (section 8) is stopped as well.
  pid=$(listener_pid)
  if [ -n "$pid" ] && tr '\0' ' ' <"/proc/${pid}/cmdline" 2>/dev/null | grep -q 'dist/server/scripts/start.js'; then kill -KILL "$pid" 2>/dev/null; fi
  wait 2>/dev/null
  rm -rf "$WORK"
}
trap cleanup EXIT

# HTTP helpers. The session cookie is "Secure" in production, so it is passed by header.
status_of() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
COOKIE=""
LOGIN_CODE=""
login() { # login <password>  -> sets LOGIN_CODE, and COOKIE on success (call directly, not in $(...))
  local headers="${WORK}/login.headers"
  LOGIN_CODE=$(curl -s -o /dev/null -D "$headers" -w '%{http_code}' -H 'Content-Type: application/json' \
    --data "{\"password\":\"$1\"}" "${BASE}/api/login")
  COOKIE=$(tr -d '\r' <"$headers" | sed -n 's/^[Ss]et-[Cc]ookie: \(veronica_session=[^;]*\).*/\1/p' | head -n 1)
}
api() { curl -s -H "Cookie: ${COOKIE}" -H 'Content-Type: application/json' "$@"; }
# json <expression on v>: prints the value, or nothing if the input is not the expected JSON.
json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const v=JSON.parse(s);const r=eval(process.argv[1]);console.log(r===undefined?"":r)}catch{console.log("")}})' "$1"; }

echo "== Veronica production qualification"
echo "commit $(git rev-parse HEAD 2>/dev/null || echo unknown); $(uname -srm); node $(node -v); npm $(npm -v)"
echo "temporary folder ${WORK}; port ${PORT}; fictional data only"

# ---- 0. Preconditions -----------------------------------------------------------------------
check "No .env file in the workspace (CI never uses the founder's settings)" "" test ! -e "${APP_DIR}/.env"
check "Port ${PORT} is free before the test" "" port_free
check "Built production files exist" "dist/server/scripts/start.js" test -f dist/server/scripts/start.js
check "npm start runs the cross-platform launcher (local and Windows use)" "$(node -p 'require("./package.json").scripts.start')" \
  test "$(node -p 'require("./package.json").scripts.start')" = "node dist/server/scripts/start.js"
RENDER_START=$(sed -n 's/^ *startCommand: *//p' render.yaml | head -n 1)
check "render.yaml starts the server directly with the command tested here" "${RENDER_START}" test "$RENDER_START" = "${START_CMD[*]}"
check "Native SQLite (better-sqlite3) loads and writes" "" node -e '
  const Database = require("better-sqlite3"); const db = new Database(":memory:");
  db.exec("CREATE TABLE t (v TEXT)"); db.prepare("INSERT INTO t VALUES (?)").run("ok");
  if (db.prepare("SELECT v FROM t").get().v !== "ok") process.exit(1);'

# ---- 1. Configuration refusals -------------------------------------------------------------
refusal() { # refusal <check name> <expected message> <env assignments...>
  local name="$1" expected="$2" out code; shift 2
  out=$(run_env "$@" PORT="$PORT" "${START_CMD[@]}" 2>&1); code=$?
  if [ "$code" = 1 ] && grep -qF "$expected" <<<"$out" && port_free; then
    record PASS "$name" "exit 1: ${expected}"
  else
    record FAIL "$name" "exit ${code}"; echo "$out" | grep -v "$PASSWORD" | tail -n 5
  fi
}
refusal "Missing DATABASE_PATH is refused" "DATABASE_PATH is not set" APP_PASSWORD="$PASSWORD"
refusal "Missing APP_PASSWORD is refused" "APP_PASSWORD is not set" DATABASE_PATH="$DB"
refusal "Too-short APP_PASSWORD is refused" "APP_PASSWORD is too short" DATABASE_PATH="$DB" APP_PASSWORD=short7c
check "Refused starts did not create the database" "" test ! -e "$DB"

# ---- 2. Valid start ------------------------------------------------------------------------
if start_server; then record PASS "Valid configuration starts with the Render command" "${START_CMD[*]}; health answered"; else
  record FAIL "Valid configuration starts with the Render command" "no health answer"; grep -v "$PASSWORD" "$LOG"; fi
check "The top-level process of the Render command is the server itself (no wrapper, no child)" \
  "pid ${SERVER_PID}; listener ${NODE_PID}; children: $(pgrep -P "${SERVER_PID:-0}" | tr '\n' ' ')" \
  bash -c "[ -n '$SERVER_PID' ] && [ '$SERVER_PID' = '$NODE_PID' ] && [ -z \"\$(pgrep -P '$SERVER_PID')\" ]"
check "Start-up line shows production binding on all interfaces (Render-compatible)" \
  "$(grep -o 'running on port [0-9]* ([^)]*)' "$LOG")" grep -qF "running on port ${PORT} (all network interfaces)" "$LOG"
check "Listens on PORT from the environment, on all interfaces" "$(ss -ltn "sport = :${PORT}" | awk 'NR>1{print $4}' | tr '\n' ' ')" \
  bash -c "ss -ltn 'sport = :${PORT}' | awk 'NR>1{print \$4}' | grep -Eq '^(\\*|0\\.0\\.0\\.0|\\[::\\]):${PORT}$'"
check "Health endpoint" "$(curl -s "${BASE}/api/health")" test "$(curl -s "${BASE}/api/health" | json 'v.ok')" = true
check "Web app is served" "GET / -> $(status_of "${BASE}/")" test "$(status_of "${BASE}/")" = 200
check "Session reports that a password is required" "" test "$(curl -s "${BASE}/api/session" | json 'v.authRequired && !v.authenticated')" = true
check "Customer list is protected without signing in" "GET /api/clients -> $(status_of "${BASE}/api/clients")" test "$(status_of "${BASE}/api/clients")" = 401
check "Backup download is protected without signing in" "GET /api/backup -> $(status_of "${BASE}/api/backup")" test "$(status_of "${BASE}/api/backup")" = 401
check "Appointments are protected without signing in" "POST /api/appointments -> $(status_of -X POST "${BASE}/api/appointments")" \
  test "$(status_of -X POST "${BASE}/api/appointments")" = 401
login "wrong-password-123"; code=$LOGIN_CODE; check "Wrong password is refused" "POST /api/login -> ${code}" test "$code" = 401
login "$PASSWORD"; code=$LOGIN_CODE; check "Correct password signs in" "POST /api/login -> ${code}" test "$code" = 200 -a -n "$COOKIE"

# ---- 3. Database writes (fictional) ----------------------------------------------------------
TOMORROW=$(date -u -d tomorrow +%F)
out=$(api -w '\n%{http_code}' --data '{"name":"CI Fictional Client","phone":"555-010-0199","notes":"Fictional record created by CI"}' "${BASE}/api/clients")
check "Create a fictional client" "POST /api/clients -> $(tail -n1 <<<"$out")" test "$(tail -n1 <<<"$out")" = 201
out=$(api -w '\n%{http_code}' --data "{\"clientName\":\"CI Fictional Client\",\"date\":\"${TOMORROW}\",\"time\":\"10:00\"}" "${BASE}/api/appointments")
check "Book a fictional cleaning for the same client" "POST /api/appointments -> $(tail -n1 <<<"$out")" \
  test "$(tail -n1 <<<"$out")" = 201 -a "$(head -n -1 <<<"$out" | json 'v.clientCreated')" = false
APPT_ID=$(head -n -1 <<<"$out" | json 'v.appointment.id')

# ---- 4. Port conflict ----------------------------------------------------------------------
out=$(run_env DATABASE_PATH="${WORK}/second.db" APP_PASSWORD="$PASSWORD" PORT="$PORT" timeout 30 "${START_CMD[@]}" 2>&1); code=$?
check "Second copy on the same port stops with a clear message" "exit ${code}" \
  bash -c "[ '$code' = 1 ] && grep -qF 'port ${PORT} is already in use' <<<\"\$0\" && ! grep -q 'is running on port' <<<\"\$0\"" "$out"
check "First copy keeps running after the conflict" "" test "$(curl -s "${BASE}/api/health" | json 'v.ok')" = true

# ---- 5. Graceful shutdown (SIGTERM to the top-level process of the Render command) -----------
FIRST_PID=$SERVER_PID
# A write in flight when the host's SIGTERM arrives: it must either complete and be kept, or be
# refused cleanly; never half-written.
api -o "${WORK}/inflight.json" -w '%{http_code}' --data '{"name":"CI Fictional In Flight","phone":"555-010-0197"}' "${BASE}/api/clients" >"${WORK}/inflight.code" 2>/dev/null &
INFLIGHT=$!
stop_server; code=$?
wait "$INFLIGHT" 2>/dev/null
INFLIGHT_CODE=$(cat "${WORK}/inflight.code" 2>/dev/null)
check "SIGTERM to the top-level process stops the server gracefully, exit 0" "exit ${code} in ${STOP_SECONDS} s" test "$code" = 0
check "Shutdown is timely (well inside Render's 30 s grace period)" "${STOP_SECONDS} s" awk -v t="${STOP_SECONDS:-99}" 'BEGIN{exit !(t < 10)}'
check "Port is released after shutdown" "" wait_port_free
check "The log shows the graceful stop (what Render's logs will show)" "$(grep -E 'is stopping|stopped' "$LOG" | tr '
' ' ')"   bash -c "grep -qF 'Veronica is stopping (SIGTERM)' '$LOG' && grep -qE 'Veronica stopped (cleanly|after waiting)' '$LOG'"
check "No Veronica process left behind (no orphan)" "$(veronica_pids | tr '\n' ' ')" bash -c '[ -z "$(pgrep -f "dist/server/(scripts/start|server/index)\.js")" ]'
check "Database closed cleanly (no leftover write-ahead log)" "" test ! -s "${DB}-wal"
check "Database integrity after the graceful shutdown" "PRAGMA integrity_check" test "$(node -e '
  const D = require("better-sqlite3"); const db = new D(process.argv[1], { readonly: true });
  console.log(db.pragma("integrity_check", { simple: true }));' "$DB")" = ok

# ---- 6. Restart and persistence -----------------------------------------------------------
if start_server; then record PASS "Restart on the same database (a new server process)" "pid ${FIRST_PID} -> ${SERVER_PID}"; else
  record FAIL "Restart on the same database (a new server process)" ""; grep -v "$PASSWORD" "$LOG"; fi
login "$PASSWORD"; code=$LOGIN_CODE; check "Sign in again after restart" "POST /api/login -> ${code}" test "$code" = 200
check "Fictional client persisted across restart" "" bash -c \
  "curl -s -H 'Cookie: ${COOKIE}' '${BASE}/api/clients' | grep -q 'CI Fictional Client'"
check "Fictional cleaning persisted across restart" "id ${APPT_ID}" \
  test "$(api "${BASE}/api/appointments/${APPT_ID}" | json 'v.date || (v.appointment && v.appointment.date)')" = "$TOMORROW"
if [ "$INFLIGHT_CODE" = 201 ]; then
  check "The write in flight at SIGTERM completed and was kept" "POST /api/clients -> 201 before shutdown" bash -c \
    "curl -s -H 'Cookie: ${COOKIE}' '${BASE}/api/clients' | grep -q 'CI Fictional In Flight'"
else
  check "The write in flight at SIGTERM was refused cleanly and left nothing behind" "POST /api/clients -> ${INFLIGHT_CODE:-no answer}" bash -c \
    "! curl -s -H 'Cookie: ${COOKIE}' '${BASE}/api/clients' | grep -q 'CI Fictional In Flight'"
fi

# ---- 7. Hard stop (SIGKILL, what a host does when a shutdown takes too long) ---------------------
out=$(api -w '\n%{http_code}' --data '{"name":"CI Fictional Client Two","phone":"555-010-0198"}' "${BASE}/api/clients")
check "Save a second fictional client just before a hard stop" "POST /api/clients -> $(tail -n1 <<<"$out")" test "$(tail -n1 <<<"$out")" = 201
kill -KILL "$SERVER_PID"; wait "$SERVER_PID" 2>/dev/null; SERVER_PID=""; NODE_PID=""
check "Port is released after the hard stop" "" wait_port_free
if start_server; then record PASS "Restart after the hard stop" ""; else record FAIL "Restart after the hard stop" ""; grep -v "$PASSWORD" "$LOG"; fi
login "$PASSWORD"; code=$LOGIN_CODE
check "Data saved before the hard stop is still there (SQLite write-ahead log recovery)" "" bash -c \
  "c=\$(curl -s -H 'Cookie: ${COOKIE}' '${BASE}/api/clients'); grep -q 'CI Fictional Client Two' <<<\"\$c\" && grep -q 'CI Fictional Client\"' <<<\"\$c\""
check "Database integrity check after the hard stop" "PRAGMA integrity_check" test "$(node -e '
  const D = require("better-sqlite3"); const db = new D(process.argv[1], { readonly: true });
  console.log(db.pragma("integrity_check", { simple: true }));' "$DB")" = ok

# ---- 8. Observation: SIGTERM sent to an `npm start` wrapper instead of the server ----------------
# Render sends SIGTERM to "your app's process" and SIGKILL after the shutdown delay (30 s by default).
# Render now runs the server directly (section 5). For the record, what npm does when it is the
# process that gets the signal (the reason the start command was changed):
kill -TERM "$SERVER_PID"; wait "$SERVER_PID" 2>/dev/null; SERVER_PID=""; NODE_PID=""
wait_port_free 20
if start_server npm; then record PASS "npm start still starts the server (local use)" "server pid ${NODE_PID} under npm pid ${SERVER_PID}"; else
  record FAIL "npm start still starts the server (local use)" ""; grep -v "$PASSWORD" "$LOG"; fi
WRAP_PID=$NODE_PID
kill -TERM "$SERVER_PID"; npm_code=0; wait "$SERVER_PID" || npm_code=$?; SERVER_PID=""; NODE_PID=""
if wait_port_free 20; then wrap="the server stopped by itself within 10 s"; else wrap="the server (pid ${WRAP_PID}) was still running 10 s later"; fi
record INFO "SIGTERM to the npm wrapper only (observation, not a pass/fail check)" "npm exit ${npm_code}; ${wrap}"
if ! port_free; then kill -TERM "$WRAP_PID" 2>/dev/null; wait_port_free 20 || kill -KILL "$WRAP_PID" 2>/dev/null; fi
check "No Veronica server left running at the end" "" wait_port_free

# ---- Summary --------------------------------------------------------------------------------
echo "== ${PASSED} passed, ${FAILED} failed"
if [ -n "${GITHUB_ACTIONS:-}" ]; then
  # One notice with every result, so the evidence is readable on the run page without opening logs.
  list=$(printf '%s\n' "${RESULTS[@]}" | sed -e 's/^| //' -e 's/ |$//' -e 's/ | / - /g' | sed -e 's/%/%25/g' | awk '{printf "%s%%0A", $0}')
  echo "::notice title=Linux qualification: ${PASSED} passed, ${FAILED} failed ($(uname -sr), Node.js $(node -v), npm $(npm -v))::${list}"
fi
if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### Linux production qualification: ${PASSED} passed, ${FAILED} failed"
    echo "Runner: $(uname -srm), Node $(node -v), npm $(npm -v). Fictional data, temporary database, loopback access only."
    echo
    echo "| Result | Check | Detail |"
    echo "|---|---|---|"
    printf '%s\n' "${RESULTS[@]}"
  } >>"$GITHUB_STEP_SUMMARY"
fi
[ "$FAILED" = 0 ]
