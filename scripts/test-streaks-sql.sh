#!/usr/bin/env bash
# Run the Streaks SQL tests against a throw-away local PostgreSQL (17 by default, like production).
# Needs: brew install postgresql@17   (PG_VERSION=15 to use 15)
#
# Applies supabase/tests/streaks/local_supabase_stub.sql (minimal auth/tenant
# stand-ins), then the streaks migrations, then every *.test.sql file.
# Nothing touches a Supabase project.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PG_VERSION="${PG_VERSION:-17}"   # production runs PostgreSQL 17 (supabase projects list)
PG_BIN="${PG_BIN:-$(brew --prefix "postgresql@$PG_VERSION" 2>/dev/null)/bin}"
PORT="${PORT:-54329}"
MIGRATIONS=(
  075_user_timezone_and_in_app_notifications.sql
  076_streaks_schema.sql
  077_streaks_functions.sql
  078_streaks_lifecycle_job.sql
  079_streaks_emails.sql 081_streaks_inbound_email.sql 082_streaks_hardening.sql
  084_streaks_team_day_summary.sql
)

if [[ ! -x "$PG_BIN/initdb" ]]; then
  echo "PostgreSQL $PG_VERSION not found. Install it with: brew install postgresql@$PG_VERSION" >&2
  exit 1
fi

DATA_DIR="$(mktemp -d -t streaks-pg)"
cleanup() {
  "$PG_BIN/pg_ctl" -D "$DATA_DIR" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$DATA_DIR"
}
trap cleanup EXIT

"$PG_BIN/initdb" -D "$DATA_DIR" -U postgres --auth=trust >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA_DIR" -o "-p $PORT -k $DATA_DIR -c listen_addresses=''" -l "$DATA_DIR/server.log" -w start >/dev/null

PSQL=("$PG_BIN/psql" -h "$DATA_DIR" -p "$PORT" -U postgres -d postgres -X -q -v ON_ERROR_STOP=1)

echo "== stub"
"${PSQL[@]}" -f "$ROOT/supabase/tests/streaks/local_supabase_stub.sql"
for m in "${MIGRATIONS[@]}"; do
  echo "== migration $m"
  "${PSQL[@]}" -f "$ROOT/supabase/migrations/$m"
  echo "== migration $m (re-run, must be idempotent)"
  "${PSQL[@]}" -f "$ROOT/supabase/migrations/$m"
done

status=0
for t in "$ROOT"/supabase/tests/streaks/*.test.sql; do
  echo "== test $(basename "$t")"
  if ! "${PSQL[@]}" -o /dev/null -f "$t" 2>&1 | sed -e 's/^psql:[^:]*:[0-9]*: //' -e 's/^NOTICE:  //'; then
    status=1
  fi
done
exit $status
