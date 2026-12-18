#!/bin/bash
# Executes the coverage-request change (finding A3, and since 2026-12-02 the same for drops: drop-principal.sql; since 2026-12-08 answering in SUNNY: coverage-answers.sql; since 2026-12-17 asking the team: coverage-open.sql) on a DISPOSABLE local Postgres 17 that mirrors the live board
# project, step by step in release order, with tests after every step. Nothing here talks to Supabase.
#
#   bash supabase/tests/run-db-tests.sh                 # makes its own throwaway cluster (initdb) on a unix socket
#   SOCK=<socket dir> SUPER=<superuser> bash ...        # or uses an existing DISPOSABLE cluster (socket only)
#
# Needs: Postgres 17 binaries (PGBIN, default /opt/homebrew/opt/postgresql@17/bin), openssl, shasum.
# Roles: the cluster superuser only creates the platform (roles, auth stubs, default privileges, the event trigger) and
# the test helpers; every repo migration is applied AS postgres, which is NOT a superuser (as on Supabase).
# Exit 0 only if every check passed and the mirror matches the live catalog fingerprint.
set -euo pipefail
export LC_ALL=${LC_ALL:-en_US.UTF-8}
HERE=$(cd "$(dirname "$0")" && pwd); REPO=$(cd "$HERE/../.." && pwd)
PGBIN=${PGBIN:-/opt/homebrew/opt/postgresql@17/bin}
"$PGBIN/postgres" --version | grep -q ' 17\.' || { echo "need Postgres 17 at $PGBIN" >&2; exit 2; }
OWN=0
if [ -z "${SOCK:-}" ]; then
  OWN=1; TMP=$(mktemp -d "${TMPDIR:-/tmp}/board-a3-db.XXXXXX"); SOCK=$TMP/sock; SUPER=supabase_admin; mkdir -m 700 "$SOCK"
  "$PGBIN/initdb" -D "$TMP/data" -U "$SUPER" -A trust -E UTF8 --locale=en_US.UTF-8 >/dev/null
  "$PGBIN/pg_ctl" -D "$TMP/data" -l "$TMP/log" -w -o "-c listen_addresses='' -c unix_socket_directories='$SOCK'" start >/dev/null
  cleanup() { "$PGBIN/pg_ctl" -D "$TMP/data" -m fast stop >/dev/null 2>&1 || true; case "$TMP" in */board-a3-db.*) rm -r "$TMP";; esac; }
  trap cleanup EXIT
fi
case "$SOCK" in /*) ;; *) echo "SOCK must be a unix socket DIRECTORY (absolute path); refusing anything that looks like a host" >&2; exit 2;; esac
[ -d "$SOCK" ] || { echo "no socket directory $SOCK" >&2; exit 2; }
: "${SUPER:?SUPER, the superuser of the disposable cluster, is required with SOCK}"
DB=board_a3_$$
P=("$PGBIN/psql" -X -h "$SOCK" -v ON_ERROR_STOP=1 -q)
SU=("${P[@]}" -U "$SUPER" -d "$DB"); PG=("${P[@]}" -U postgres -d "$DB"); API=("${P[@]}" -U authenticator -d "$DB")
M=$HERE/mirror; T=$HERE/coverage
say() { printf '\n==== %s\n' "$*"; }
# run psql, hide only the expected noise lines, and keep psql's own exit status (a failed statement stops the run)
quiet() { local out rc=0; out=$("$@" 2>&1) || rc=$?; grep -v -E "wal_level|^HINT:|does not exist, skipping" <<< "$out" || true; return $rc; }

say "platform: Supabase roles, database owned by postgres, auth stubs, default privileges"
"${P[@]}" -U "$SUPER" -d postgres -f "$M/00-platform-roles.sql"
"${P[@]}" -U "$SUPER" -d postgres -c "create database $DB owner postgres"
"${SU[@]}" -f "$M/01-platform-db.sql"
quiet "${PG[@]}" -f "$M/02-board-platform-owner.sql"
"${SU[@]}" -f "$M/03-board-platform-super.sql"
say "the live board schema (as postgres)"
quiet "${PG[@]}" -f "$M/04-board-live-schema.sql"
"${SU[@]}" -f "$T/00-helpers.sql"
say "mirror vs live catalog fingerprint"
MINE=$("${PG[@]}" -At -f "$HERE/fingerprint.sql")
DIFFS=$(echo "select at || ' live=' || coalesce(live::text,'-') || ' mirror=' || coalesce(mirror::text,'-') from t.fp_diff(:'live'::jsonb, :'mine'::jsonb)" | "${SU[@]}" -At -v live="$(cat "$M/live-fingerprint.json")" -v mine="$MINE")
if [ -n "$DIFFS" ]; then echo "$DIFFS"; "${SU[@]}" -c "select t.check('mirror', 'local mirror matches the live catalog fingerprint', false, \$\$$DIFFS\$\$)"; else
  echo "mirror matches the live catalog fingerprint (tables, columns, constraints, indexes, triggers, policies, functions, ACLs)"
  "${SU[@]}" -c "select t.check('mirror', 'local mirror matches the live catalog fingerprint', true)" >/dev/null; fi
"${PG[@]}" -f "$T/10-seed.sql"

say "STEP 0: live state"
"${API[@]}" -f "$T/20-step0-live.sql"
say "STEP 1: supabase/coverage-principal.sql (as postgres)"
"${PG[@]}" -f "$REPO/supabase/coverage-principal.sql"
"${API[@]}" -f "$T/21-step1.sql"
say "STEP 2: the caller credential (secret made outside the database; only its sha256 goes in, as postgres)"
SECRET=$(openssl rand -hex 32); HASH=$(printf %s "$SECRET" | shasum -a 256 | cut -c1-64)
echo "insert into coverage_callers (name, secret_hash) values ('sunny', :'h')" | "${PG[@]}" -v h="$HASH"
echo "insert into t.secrets values ('sunny', :'s')" | "${SU[@]}" -v s="$SECRET"   # the test's stand-in for SUNNY's env var
unset SECRET
"${API[@]}" -f "$T/22-step2.sql"
say "STEP 3: SUNNY's caller (anon key + caller secret + verified link)"
"${API[@]}" -f "$T/23-step3-sunny.sql"
say "STEP 4: verify the new path"
"${API[@]}" -f "$T/24-step4-verify.sql"
say "concurrency before the revoke"
PGBIN=$PGBIN SOCK=$SOCK DB=$DB SUPER=$SUPER PHASE=pre bash "$T/concurrency.sh"
say "STEP 5: supabase/coverage-revoke-anon.sql (as postgres)"
"${PG[@]}" -f "$REPO/supabase/coverage-revoke-anon.sql"
"${API[@]}" -f "$T/25-step5-revoked.sql"
say "STEP 6: read back the effective grants"
"${PG[@]}" -f "$T/26-step6-readback.sql"
STATE="select md5(pg_get_functiondef('coverage_request_v2(jsonb,text)'::regprocedure)) || ' ' || (select proacl::text from pg_proc where proname = 'coverage_request_v2') || ' ' || (select proacl::text from pg_proc where proname = 'coverage_request') || ' ' || (select relacl::text from pg_class where relname = 'coverage_callers')"
STEPS=$("${PG[@]}" -At -c "$STATE")   # the end state of steps 1-5, compared with schema.sql at the end
say "concurrency after the revoke"
PGBIN=$PGBIN SOCK=$SOCK DB=$DB SUPER=$SUPER PHASE=post bash "$T/concurrency.sh"
say "the approval flow and the mini's coverage agent"
"${API[@]}" -f "$T/30-mini-flow.sql"
say "ROLLBACK 1: supabase/coverage-rollback-pause.sql (as postgres)"
"${PG[@]}" -f "$REPO/supabase/coverage-rollback-pause.sql"
"${API[@]}" -v phase=pause -f "$T/40-rollback.sql"
say "ROLLBACK 2: supabase/coverage-rollback-disable.sql (as postgres)"
"${PG[@]}" -f "$REPO/supabase/coverage-rollback-disable.sql"
"${API[@]}" -v phase=disable -f "$T/40-rollback.sql"
say "roll forward"
"${PG[@]}" -c "grant execute on function coverage_request_v2(jsonb, text) to anon; update coverage_callers set active = true where name = 'sunny';"
"${API[@]}" -v phase=forward -f "$T/40-rollback.sql"
say "DROP 0: supabase/drop-principal.sql on a board that never had drop_request (as postgres)"
"${PG[@]}" -f "$REPO/supabase/drop-principal.sql"
"${API[@]}" -v phase=v2only -f "$T/50-drop.sql"
say "DROP 1: the old anonymous drop_request as Drop Shift (#53) shipped it (drop-request.sql, then its anon grant)"
"${PG[@]}" -f "$REPO/supabase/drop-request.sql"
"${PG[@]}" -c "grant execute on function drop_request(jsonb) to anon, authenticated"
"${API[@]}" -v phase=v1open -f "$T/50-drop.sql"
say "DROP 2: supabase/drop-principal.sql again (safe to run again): the old one closed"
"${PG[@]}" -f "$REPO/supabase/drop-principal.sql"
"${API[@]}" -v phase=closed -f "$T/50-drop.sql"
DSTATE="select md5(pg_get_functiondef('drop_request_v2(jsonb,text)'::regprocedure)) || ' ' || (select proacl::text from pg_proc where proname = 'drop_request_v2') || ' ' || md5(pg_get_functiondef('drop_request(jsonb)'::regprocedure)) || ' ' || (select proacl::text from pg_proc where proname = 'drop_request')"
DSTEPS=$("${PG[@]}" -At -c "$DSTATE")
say "ANSWER 1: supabase/coverage-answers.sql (as postgres): the cover's answer and Alan's approve from SUNNY"
"${PG[@]}" -f "$REPO/supabase/coverage-answers.sql" >/dev/null
"${PG[@]}" -f "$REPO/supabase/coverage-answers.sql" >/dev/null   # safe to run again
"${API[@]}" -v phase=open -f "$T/60-answers.sql"
ASTATE="select md5(pg_get_functiondef('coverage_answer_v2(jsonb,text)'::regprocedure)) || ' ' || (select proacl::text from pg_proc where proname = 'coverage_answer_v2') || ' ' || md5(pg_get_functiondef('coverage_decide_v2(jsonb,text)'::regprocedure)) || ' ' || (select proacl::text from pg_proc where proname = 'coverage_decide_v2')"
ASTEPS=$("${PG[@]}" -At -c "$ASTATE")
say "ANSWER 2: rollback, SUNNY's caller row paused (coverage-rollback-pause.sql)"
"${PG[@]}" -f "$REPO/supabase/coverage-rollback-pause.sql" >/dev/null
"${API[@]}" -v phase=paused -f "$T/60-answers.sql"
"${PG[@]}" -c "update coverage_callers set active = true where name = 'sunny'"
say "ANSWER 3: rollback, anon's EXECUTE revoked"
"${PG[@]}" -c "revoke execute on function coverage_answer_v2(jsonb, text), coverage_decide_v2(jsonb, text) from anon"
"${API[@]}" -v phase=revoked -f "$T/60-answers.sql"
"${PG[@]}" -c "grant execute on function coverage_answer_v2(jsonb, text), coverage_decide_v2(jsonb, text) to anon"
say "OPEN 1: supabase/coverage-open.sql (as postgres): asking the team, the first yes wins"
"${PG[@]}" -f "$REPO/supabase/coverage-open.sql" >/dev/null
"${PG[@]}" -f "$REPO/supabase/coverage-open.sql" >/dev/null   # safe to run again
"${API[@]}" -v phase=open -f "$T/70-open.sql"
PGBIN=$PGBIN SOCK=$SOCK DB=$DB SUPER=$SUPER PHASE=open bash "$T/concurrency.sh"
OSTATE="select md5(pg_get_functiondef('coverage_open_v1(jsonb,text)'::regprocedure)) || ' ' || (select proacl::text from pg_proc where proname = 'coverage_open_v1') || ' ' || md5(pg_get_functiondef('coverage_take_v1(jsonb,text)'::regprocedure)) || ' ' || (select proacl::text from pg_proc where proname = 'coverage_take_v1')"
OSTEPS=$("${PG[@]}" -At -c "$OSTATE")
say "OPEN 2: rollback, SUNNY's caller row paused (coverage-rollback-pause.sql)"
"${PG[@]}" -f "$REPO/supabase/coverage-rollback-pause.sql" >/dev/null
"${API[@]}" -v phase=paused -f "$T/70-open.sql"
"${PG[@]}" -c "update coverage_callers set active = true where name = 'sunny'"
say "OPEN 3: rollback, anon's EXECUTE revoked"
"${PG[@]}" -c "revoke execute on function coverage_open_v1(jsonb, text), coverage_take_v1(jsonb, text) from anon"
"${API[@]}" -v phase=revoked -f "$T/70-open.sql"
"${PG[@]}" -c "grant execute on function coverage_open_v1(jsonb, text), coverage_take_v1(jsonb, text) to anon"
say "the final schema.sql (fresh database, as postgres): same function text and grants as the step files"
"${P[@]}" -U "$SUPER" -d postgres -c "create database ${DB}_final owner postgres"
"${P[@]}" -U "$SUPER" -d "${DB}_final" -f "$M/01-platform-db.sql"
quiet "${P[@]}" -U postgres -d "${DB}_final" -f "$M/02-board-platform-owner.sql"
"${P[@]}" -U "$SUPER" -d "${DB}_final" -f "$M/03-board-platform-super.sql"
DERR=$("${P[@]}" -U postgres -d "${DB}_final" -f "$REPO/supabase/drop-principal.sql" 2>&1 >/dev/null) && DRC=0 || DRC=$?
echo "drop-principal.sql before coverage_callers exists: exit $DRC: $(grep -o 'run coverage-principal.sql[^:]*' <<< "$DERR" | head -1)"
"${SU[@]}" -c "select t.check('final', 'drop-principal.sql stops with a plain error when run before coverage-principal.sql', $DRC <> 0 and \$\$$DERR\$\$ like '%run coverage-principal.sql%')" >/dev/null
sed '/^-- ---------- first owner/,$d' "$REPO/supabase/schema.sql" > "${TMPDIR:-/tmp}/board-a3-final-$$.sql"
quiet "${P[@]}" -U postgres -d "${DB}_final" -f "${TMPDIR:-/tmp}/board-a3-final-$$.sql"; rm -f "${TMPDIR:-/tmp}/board-a3-final-$$.sql"
FIN=$("${P[@]}" -U postgres -d "${DB}_final" -At -c "$STATE")
echo "steps : $STEPS"; echo "schema: $FIN"
"${SU[@]}" -c "select t.check('final', 'schema.sql ends in the same v2 text and the same grants as steps 1-5', \$\$$FIN\$\$ = \$\$$STEPS\$\$)" >/dev/null
DFIN=$("${P[@]}" -U postgres -d "${DB}_final" -At -c "$DSTATE")
echo "drop steps : $DSTEPS"; echo "drop schema: $DFIN"
"${SU[@]}" -c "select t.check('final', 'schema.sql ends in the same drop_request_v2 and drop_request text and grants as the DROP steps', \$\$$DFIN\$\$ = \$\$$DSTEPS\$\$)" >/dev/null
AFIN=$("${P[@]}" -U postgres -d "${DB}_final" -At -c "$ASTATE")
echo "answer steps : $ASTEPS"; echo "answer schema: $AFIN"
"${SU[@]}" -c "select t.check('final', 'schema.sql ends in the same coverage_answer_v2 and coverage_decide_v2 text and grants as the ANSWER step', \$\$$AFIN\$\$ = \$\$$ASTEPS\$\$)" >/dev/null
OFIN=$("${P[@]}" -U postgres -d "${DB}_final" -At -c "$OSTATE")
echo "open steps : $OSTEPS"; echo "open schema: $OFIN"
"${SU[@]}" -c "select t.check('final', 'schema.sql ends in the same coverage_open_v1 and coverage_take_v1 text and grants as the OPEN step', \$\$$OFIN\$\$ = \$\$$OSTEPS\$\$)" >/dev/null
"${P[@]}" -U "$SUPER" -d postgres -c "drop database ${DB}_final"

say "RESULT"
"${SU[@]}" -c "select step, count(*) filter (where ok) as pass, count(*) filter (where not ok) as fail from t.results group by step order by min(n)"
"${SU[@]}" -c "select n, step, label, detail from t.results where not ok order by n"
FAIL=$("${SU[@]}" -At -c "select count(*) from t.results where not ok"); TOTAL=$("${SU[@]}" -At -c "select count(*) from t.results")
echo "A3 database checks: $((TOTAL - FAIL)) passed, $FAIL failed, $TOTAL total"
"${P[@]}" -U "$SUPER" -d postgres -c "drop database $DB" >/dev/null
[ "$FAIL" = 0 ]
