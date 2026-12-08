#!/usr/bin/env bash
# Checks with real Docker (CI only) that .dockerignore keeps customer data and secrets
# out of the build context, then builds the real image and checks its health endpoint.
# Creates FICTIONAL placeholder files, removes them afterwards. Nothing is pushed.
#
# Usage (from the repository root on a runner with Docker):
#   bash .github/scripts/docker-context-check.sh
set -uo pipefail

PROBE_CONTENT='FICTIONAL CI PROBE FILE - no customer data'
SENSITIVE=(
  "data/ci-probe.db" "data/backups/before-restore-2099-01-01-000000.db"
  "ci-probe.db" "ci-probe.db-wal" "ci-probe.db-shm" "ci-probe.db-journal"
  "ci-probe.sqlite" "ci-probe.sqlite3" "ci-probe.sqlite-wal" "ci-probe.sqlite3-shm"
  "ci-probe-dir/nested/customers.db" "ci-probe-dir/nested/customers.db-wal" "ci-probe-dir/nested/customers.sqlite-shm"
  "backups/veronica-2099-01-01-103000.db" "ci-probe-dir/backups/x.json"
  "veronica-backup-2099-01-01.json" "veronica-backup-2099-01-01 (1).json" "veronica-backup-2099-01-01.json.crdownload"
  "ci-probe-dir/Downloads/veronica-backup-2099-01-01.json"
  ".env" ".env.local" ".env.production" "ci-probe-dir/.env" "veronicaapp.env" "veronicaapp.env.before-change"
  "ci-probe.log" "ci-probe-dir/launcher.log"
)
REQUIRED=(
  "package.json" "package-lock.json" "index.html" "vite.config.ts" "tsconfig.json" "tsconfig.server.json"
  "server/index.ts" "server/backup.ts" "shared/links.ts" "scripts/start.ts" "scripts/backup.ts" "public/manifest.webmanifest"
  "src/main.tsx" ".env.example" "ci-probe-dir/legit-fixture.json" "ci-probe-dir/notes-backup.json"
)
CREATED=()
OUT="$(mktemp -d)"
FAILED=0
cleanup() {
  for f in "${CREATED[@]}"; do rm -f -- "$f"; done
  rm -rf ci-probe-dir "$OUT"
  docker rm -f veronica-ci >/dev/null 2>&1 || true
}
trap cleanup EXIT

for f in "${SENSITIVE[@]}" "ci-probe-dir/legit-fixture.json" "ci-probe-dir/notes-backup.json"; do
  if [ -e "$f" ]; then continue; fi # never touch a real file
  mkdir -p "$(dirname "$f")"; printf '%s\n' "$PROBE_CONTENT" >"$f"; CREATED+=("$f")
done

echo "== 1. Build context as Docker sends it (FROM scratch + COPY, exported to a folder)"
printf 'FROM scratch\nCOPY . /\n' | docker build --quiet --no-cache -f - --output "type=local,dest=${OUT}" . >/dev/null || { echo "context export failed"; exit 1; }
echo "files in context: $(find "$OUT" -type f | wc -l)"
for f in "${SENSITIVE[@]}"; do
  if [ -e "${OUT}/${f}" ]; then echo "PROBLEM  in context: ${f}"; FAILED=1; else echo "excluded  ${f}"; fi
done
for f in "${REQUIRED[@]}"; do
  if [ -e "${OUT}/${f}" ]; then echo "kept      ${f}"; else echo "PROBLEM  missing from context: ${f}"; FAILED=1; fi
done
leaks=$(cd "$OUT" && find . -type f \( -name '*.db' -o -name '*.db-*' -o -name '*.sqlite*' -o -name 'veronica-backup-*' -o -name '.env' -o -name '*.env' -o -name '*.env.*' -o -name '.env.*' \) ! -path './.env.example' | sort)
if [ -n "$leaks" ]; then echo "PROBLEM  other data or secret files in context:"; echo "$leaks"; FAILED=1; else echo "no other database, backup or env files in the context"; fi
cleanup; CREATED=(); OUT="$(mktemp -d)"

echo "== 2. Real image build (not pushed)"
docker build --quiet -t veronica-ci:local . || { echo "PROBLEM  docker build failed"; exit 1; }
echo "== 3. Container start with fictional settings, published on 127.0.0.1 only"
PASSWORD="ci-$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
if [ -n "${GITHUB_ACTIONS:-}" ]; then echo "::add-mask::${PASSWORD}"; fi
docker run -d --name veronica-ci -p 127.0.0.1:3998:3000 -e APP_PASSWORD="$PASSWORD" -e TZ=UTC veronica-ci:local >/dev/null
ok=""
for _ in $(seq 1 60); do curl -fsS http://127.0.0.1:3998/api/health >/dev/null 2>&1 && { ok=1; break; }; sleep 0.5; done
if [ -n "$ok" ]; then echo "container health: OK"; else echo "PROBLEM  container did not become healthy"; docker logs veronica-ci 2>&1 | tail -n 20; FAILED=1; fi
code=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3998/api/clients)
if [ "$code" = 401 ]; then echo "container protects /api/clients: 401"; else echo "PROBLEM  /api/clients -> ${code}"; FAILED=1; fi
docker logs veronica-ci 2>&1 | grep -o 'running on port [0-9]* ([^)]*)' || true
echo "image contents (top level of /app): $(docker run --rm --entrypoint ls veronica-ci:local -A /app | tr '\n' ' ')"
docker rm -f veronica-ci >/dev/null

echo "== result: $([ "$FAILED" = 0 ] && echo PASS || echo FAIL)"
[ "$FAILED" = 0 ]
