#!/bin/bash
# Throwaway Postgres, unix socket only, for supabase/charge-requests.sql.
# Exit 0 pass, 1 fail, 2 no local Postgres (the node suite then keeps the text checks only).
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
PGDIR=""
for d in /usr/lib/postgresql/*/bin; do
  if [[ -x "$d/initdb" && -x "$d/pg_ctl" && -x "$d/psql" ]]; then PGDIR=$d; fi
done
if [[ -z "$PGDIR" ]]; then
  echo "charge-requests db test: skipped (no local postgres)"
  exit 2
fi
TMP=$(mktemp -d)
PGDATA="$TMP/data"
cleanup() {
  local st=$?
  if [[ $st -ne 0 && -f "$TMP/pg.log" ]]; then cat "$TMP/pg.log" >&2 || true; fi
  if [[ -d "$PGDATA" ]]; then "$PGDIR/pg_ctl" -D "$PGDATA" -m immediate stop >/dev/null 2>&1 || true; fi
  rm -rf "$TMP"
}
trap cleanup EXIT
"$PGDIR/initdb" -D "$PGDATA" --username=postgres --auth=trust --no-instructions >/dev/null
"$PGDIR/pg_ctl" -D "$PGDATA" -l "$TMP/pg.log" -w start \
  -o "-c listen_addresses='' -c unix_socket_directories=$TMP" >/dev/null
export PGHOST="$TMP" PGUSER=postgres PGDATABASE=postgres PGOPTIONS='-c client_min_messages=warning'
PSQL=("$PGDIR/psql" -v ON_ERROR_STOP=1 -X -q)
"${PSQL[@]}" <<'SQL'
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
SQL
"${PSQL[@]}" -f "$ROOT/supabase/charge-requests.sql" >/dev/null
"${PSQL[@]}" -c "insert into coverage_callers (name, secret_hash) values ('sunny', encode(sha256(convert_to('charge-test-secret-0123456789abcdef', 'UTF8')), 'hex'));" >/dev/null
"${PSQL[@]}" -f "$ROOT/supabase/charge-requests.sql" >/dev/null
"${PSQL[@]}" -f "$ROOT/supabase/tests/charge-requests.sql" >/dev/null
echo "charge-requests db test: passed"
