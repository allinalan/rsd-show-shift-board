#!/bin/bash
# Throwaway Postgres, unix socket only, for supabase/kiosk-day.sql (set_kiosk_day).
# The live database's own pieces it needs (the kiosks table, is_editor(), auth.role()) are stood in for here, so the
# paste is what is tested. Exit 0 pass, 1 fail, 2 no local Postgres (the node suite then keeps the text checks only).
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
PGDIR=""
for d in /usr/lib/postgresql/*/bin /opt/homebrew/opt/postgresql@*/bin /usr/local/opt/postgresql@*/bin; do
  if [[ -x "$d/initdb" && -x "$d/pg_ctl" && -x "$d/psql" ]]; then PGDIR=$d; fi
done
if [[ -z "$PGDIR" ]]; then
  echo "kiosk-day db test: skipped (no local postgres)"
  exit 2
fi
# macOS Postgres (Homebrew) refuses to start without a locale ("postmaster became multithreaded during startup")
export LC_ALL=C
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
-- stand-ins for Supabase's auth.role() and the board's is_editor(): a test sets them per call
create schema auth;
create function auth.role() returns text language sql stable as $$ select coalesce(current_setting('test.role', true), 'anon') $$;
grant usage on schema auth to anon, authenticated, service_role;
create function is_editor() returns boolean language sql stable as $$ select coalesce(current_setting('test.editor', true), '') = 'yes' $$;
create table kiosks (id text primary key, data jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());
SQL
"${PSQL[@]}" -f "$ROOT/supabase/kiosk-day.sql" >/dev/null
"${PSQL[@]}" -f "$ROOT/supabase/kiosk-day.sql" >/dev/null
"${PSQL[@]}" -f "$ROOT/supabase/tests/kiosk-day.sql" >/dev/null
echo "kiosk-day db test: passed"
