#!/bin/bash
# Concurrency for coverage requests (and, with PHASE=open, for taking an open ask): N separate sessions (as PostgREST: authenticator -> anon) fire at once.
# With HOLD=1 a superuser session holds the function's advisory lock first, so every request is in flight and queued
# on that lock when it is let go; with HOLD=0 they simply race. Called by run-db-tests.sh with PGBIN SOCK DB SUPER PHASE.
set -euo pipefail
: "${PGBIN:?}" "${SOCK:?}" "${DB:?}" "${SUPER:?}" "${PHASE:?}"
PSQL=("$PGBIN/psql" -X -h "$SOCK" -d "$DB" -v ON_ERROR_STOP=1 -At)
OUT=$(mktemp -d "${TMPDIR:-/tmp}/a3-race.XXXXXX")
trap 'case "$OUT" in */a3-race.*|*/a6-race.*) rm -r "$OUT";; esac' EXIT   # only the folder made just above
su() { "${PSQL[@]}" -U "$SUPER" -c "$1"; }
v2() { echo "t.v2(t.req('$1', '$2', jsonb_build_array($3), t.link('$1')), t.secret('sunny'))"; }
v1() { echo "t.v1(t.req('$1', '$2', jsonb_build_array($3)))"; }
# race LABEL HOLD CALL...  (each CALL is the SQL text of one request)
race() {
  local label=$1 hold=$2; shift 2
  local i=0 hp=""
  if [ "$hold" = 1 ]; then
    "${PSQL[@]}" -U "$SUPER" -c "begin; select pg_advisory_xact_lock(hashtext('coverage_request')); select pg_sleep(1.5); commit;" >/dev/null & hp=$!
    sleep 0.4
  fi
  for call in "$@"; do
    i=$((i + 1))
    "${PSQL[@]}" -U authenticator -c "select t.okv(r)::text || '|' || t.why(r) from (select t.api('anon', $call) r) x" > "$OUT/$label.$i" 2>&1 &
  done
  wait
  RES=$(cat "$OUT/$label".*)
  OKS=$(grep -c '^true|' <<< "$RES" || true)
  echo "[$PHASE $label] $(sort <<< "$RES" | uniq -c | tr '\n' ';')"
}
check() { su "select t.check('C $PHASE', \$\$$1\$\$, $2, \$\$$3\$\$)" >/dev/null; }

# ---------- asking the team (coverage-open.sql, 2026-12-17): the first yes wins, every time ----------
# PHASE=open runs only these (run-db-tests.sh calls it after the OPEN step); the request races above ran before.
if [ "$PHASE" = open ]; then
  su "select t.reset_window(); select t.set_open_on(true);" >/dev/null
  ask() { "${PSQL[@]}" -U authenticator -c "select t.api('anon', t.ov1(t.oreq('Casey Lin', jsonb_build_array(t.slot('race-open', 0, 0, $1, 30)), '[\"Morgan Diaz\",\"Quinn Hale\",\"Avery Stone\",\"Jordan Reyes\"]', t.link('Casey Lin')), t.secret('sunny')))->'r'->>'id'"; }
  takes() { local id=$1; for r in 'Morgan Diaz' 'Quinn Hale' 'Avery Stone' 'Jordan Reyes'; do echo "t.tk1(t.take('$id', '$r', t.link('$r')), t.secret('sunny'))"; done; }
  # T1: the four offered teammates tap Yes at the same moment (a free race)
  ID=$(ask 0); calls=(); while IFS= read -r l; do calls+=("$l"); done < <(takes "$ID")   # bash 3.2: no mapfile
  race T1 0 "${calls[@]}"
  check "T1 four yeses at once: exactly one taker recorded" "$OKS = 1 and coalesce(t.cov('$ID')->>'cover', '') <> ''" "$RES"
  check "T1 the other three were told who was first" "$(grep -c 'already took this one' <<< "$RES") = 3" "$RES"
  # T2: the row is held locked first (as the mini's merge would), so all four queue on it, then it is let go
  ID=$(ask 1); calls=(); while IFS= read -r l; do calls+=("$l"); done < <(takes "$ID")   # bash 3.2: no mapfile
  "${PSQL[@]}" -U "$SUPER" -c "begin; select 1 from coverage where id = '$ID' for update; select pg_sleep(1.5); commit;" >/dev/null & hp=$!
  sleep 0.4
  race T2 0 "${calls[@]}"
  wait "$hp" 2>/dev/null || true
  check "T2 four yeses queued on a held row: exactly one taker recorded" "$OKS = 1 and coalesce(t.cov('$ID')->>'cover', '') <> ''" "$RES"
  check "T2 the other three were told who was first" "$(grep -c 'already took this one' <<< "$RES") = 3" "$RES"
  su "select t.reset_window()" >/dev/null
  exit 0
fi

# C1: the same show shift asked six times at once (six reps)
su "select t.reset_window()" >/dev/null
calls=(); for r in 'Avery Stone' 'Jordan Reyes' 'Casey Lin' 'Riley Park' 'Taylor Brooks' 'Skyler West'; do calls+=("$(v2 "$r" 'Quinn Hale' "t.slot('race-expo', 0, 0, 0, 30)")"); done
race C1 1 "${calls[@]}"
check "C1 same shift x6, lock held then released: exactly one recorded" "$OKS = 1 and t.n_open_slot('race-expo',0,0,0) = 1" "$RES"
check "C1 the other five were told the shift already has a request" "$(grep -c 'already has a coverage request waiting' <<< "$RES") = 5" "$RES"

# C1b: one rep double-taps (two identical requests at once, free race)
su "select t.reset_window()" >/dev/null
c=$(v2 'Avery Stone' 'Quinn Hale' "t.slot('race-expo', 0, 0, 1, 30)")
race C1b 0 "$c" "$c"
check "C1b double tap: exactly one recorded" "$OKS = 1 and t.n_open_slot('race-expo',0,0,1) = 1" "$RES"

# C2: a rep with 2 open fires 4 more at once on different shifts: only one fits under the cap of 3
su "select t.reset_window()" >/dev/null
for d in 10 11; do su "select t.check('C $PHASE', 'C2 setup: Jordan request $d', t.okv(t.api('anon', $(v2 'Jordan Reyes' 'Quinn Hale' "t.slot('race-expo', 1, 0, $d, 30)"))))" >/dev/null; done
calls=(); for d in 0 1 2 3; do calls+=("$(v2 'Jordan Reyes' 'Quinn Hale' "t.slot('race-expo', 2, 0, $d, 30)")"); done
race C2 1 "${calls[@]}"
check "C2 cap: exactly one of four recorded, Jordan has exactly 3 open" "$OKS = 1 and t.n_open_rep('Jordan Reyes') = 3" "$RES"
check "C2 the other three were told 3 are waiting" "$(grep -c 'You already have 3 requests waiting' <<< "$RES") = 3" "$RES"

# C3: 29 new in the last hour, five reps fire at once: only one fits under 30 an hour
su "select t.reset_window()" >/dev/null
su "select t.fill_hour_to(29)" >/dev/null
calls=(); i=0; for r in 'Avery Stone' 'Casey Lin' 'Riley Park' 'Taylor Brooks' 'Skyler West'; do calls+=("$(v2 "$r" 'Quinn Hale' "t.slot('race-expo', 3, 0, $i, 30)")"); i=$((i + 1)); done
race C3 1 "${calls[@]}"
check "C3 hourly cap: exactly one of five recorded, the window holds exactly 30" "$OKS = 1 and t.n_hour() = 30" "$RES"
check "C3 the other four were told to try again in an hour" "$(grep -c 'Too many requests right now' <<< "$RES") = 4" "$RES"
su "select t.clear_fillers()" >/dev/null

# C4 (before step 5 only): the old v1 and the new v2 on the same shift at once share one lock
if [ "$PHASE" = pre ]; then
  su "select t.reset_window()" >/dev/null
  calls=()
  for r in 'Avery Stone' 'Casey Lin' 'Riley Park'; do calls+=("$(v1 "$r" 'Quinn Hale' "t.slot('race-expo', 4, 0, 0, 30)")"); done
  for r in 'Taylor Brooks' 'Skyler West' 'Jordan Reyes'; do calls+=("$(v2 "$r" 'Quinn Hale' "t.slot('race-expo', 4, 0, 0, 30)")"); done
  race C4 1 "${calls[@]}"
  check "C4 v1 x3 + v2 x3 on one shift: exactly one recorded across both functions" "$OKS = 1 and t.n_open_slot('race-expo',4,0,0) = 1" "$RES"
fi

# C5: eight at once on one shift with no lock held first (a free race)
su "select t.reset_window()" >/dev/null
calls=(); for r in 'Avery Stone' 'Jordan Reyes' 'Casey Lin' 'Riley Park' 'Taylor Brooks' 'Skyler West' 'Drew Ellis' 'Jamie Fox'; do calls+=("$(v2 "$r" 'Quinn Hale' "t.slot('race-expo', 5, 0, 0, 30)")"); done
race C5 0 "${calls[@]}"
check "C5 free race x8 on one shift: exactly one recorded" "$OKS = 1 and t.n_open_slot('race-expo',5,0,0) = 1" "$RES"
su "select t.reset_window()" >/dev/null
