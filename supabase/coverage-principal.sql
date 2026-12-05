-- Coverage requests bound to a verified principal: STEP 1 of the release (portfolio hardening, finding A3, 2026-11-30).
-- Before: coverage_request(p) is EXECUTE-able by anon and takes the requester as free text; anyone with the public key
-- can file a request in any rep's name (the mini then texts the named rep after approval).
-- Release order (each step read back before the next; exact SQL and expected read-backs in the A3 release runbook):
--   1. this file, as postgres: the caller table and coverage_request_v2. The old function is untouched, nothing breaks.
--   2. Alan makes SUNNY's caller secret on his own machine, stores ONLY its sha256 here (insert below), and sets the
--      secret as SUNNY_COVERAGE_SECRET in Vercel.
--   3. sunny-bot hardening/s2-coverage-principal is deployed (SUNNY calls v2 with the secret and the rep's link).
--   4. one real request through v2 is read back in the coverage table (principal 'sunny:link:...').
--   5. coverage-revoke-anon.sql: the old function loses anon/authenticated EXECUTE.
--   6. read back the grants (coverage-revoke-anon.sql has the query and the expected rows).
-- Rollback at any step KEEPS the protection: coverage-rollback-pause.sql (the caller row inactive) or
-- coverage-rollback-disable.sql (v2 revoked); never re-grant coverage_request(jsonb) to anon.
-- Executed on a local mirror of the live project with every step and rollback tested: supabase/tests/run-db-tests.sh.

create table if not exists coverage_callers (
  name text primary key check (name ~ '^[a-z][a-z0-9-]{1,30}$'),
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table coverage_callers enable row level security;              -- no policies: nobody reads or writes it through the API
revoke all on table coverage_callers from public, anon, authenticated, service_role;   -- only postgres (the owner) touches it

create or replace function coverage_request_v2(p jsonb, caller_secret text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  caller text; principal text;
  st jsonb; req text; cov text; s jsonb; k jsonb; clean jsonb := '[]'::jsonb; n int; new_id text;
  today date := (now() at time zone 'America/Phoenix')::date;
  open_st text[] := array['new','waiting-approval','asking-requester','asking-cover'];
  bad constant text := 'That request did not come through right. Try again from SUNNY.';
begin
  -- who is asking (finding A3, 2026-11-30): a known caller (the sha256 of its secret is a row of the caller table) on
  -- behalf of a rep it verified (p.principal = 'link:<sha256 of that rep's link>'). Anything else records nothing.
  -- The DB cannot see the rep's link: it trusts the caller for "this principal is this requester" (SUNNY checks that
  -- before it calls) and records both, so every request is attributable to the caller and the link that asked.
  if length(coalesce(caller_secret, '')) >= 32 then                    -- a short secret is never accepted, even if its hash is a row
    select c.name into caller from coverage_callers c
     where c.active and c.secret_hash = encode(sha256(convert_to(caller_secret, 'UTF8')), 'hex');
  end if;
  if caller is null then
    return jsonb_build_object('ok', false, 'why', 'Request coverage isn''t available right now. Text a coordinator.', 'code', 'caller');
  end if;
  principal := coalesce(p->>'principal', '');
  if principal !~ '^link:[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'why', 'Request coverage isn''t available right now. Text a coordinator.', 'code', 'principal');
  end if;
  perform pg_advisory_xact_lock(hashtext('coverage_request'));        -- the same lock as v1: one at a time across both
  if p is null or jsonb_typeof(p) <> 'object' then return jsonb_build_object('ok', false, 'why', bad); end if;
  select data into st from settings where id = 'division';
  if st is null or coalesce(st->'coverage'->>'on', '') <> 'true' then
    return jsonb_build_object('ok', false, 'why', 'Request coverage is switched off right now. Text a coordinator.');
  end if;
  req := btrim(coalesce(p->>'requester', '')); cov := btrim(coalesce(p->>'cover', ''));
  if req = '' or length(req) > 60 then return jsonb_build_object('ok', false, 'why', bad); end if;
  if cov = '' or length(cov) > 60 then return jsonb_build_object('ok', false, 'why', 'Pick who is covering for you.'); end if;
  if jsonb_typeof(st->'coverage'->'requesters') is distinct from 'array' or not (st->'coverage'->'requesters') ? req then
    return jsonb_build_object('ok', false, 'why', 'Request coverage is not open to you yet. Text a coordinator.');
  end if;
  if jsonb_typeof(st->'roster') is distinct from 'array' or not (st->'roster') ? cov then
    return jsonb_build_object('ok', false, 'why', 'That person is not on the team roster.');
  end if;
  if lower(req) = lower(cov) then return jsonb_build_object('ok', false, 'why', 'Pick someone other than yourself.'); end if;
  if jsonb_typeof(p->'slots') is distinct from 'array' or jsonb_array_length(p->'slots') not between 1 and 8 then
    return jsonb_build_object('ok', false, 'why', 'Pick between 1 and 8 shifts.');
  end if;
  for s in select value from jsonb_array_elements(p->'slots') loop
    if jsonb_typeof(s) <> 'object' or coalesce(s->>'date', '') !~ '^\d{4}-\d{2}-\d{2}$'
       or length(coalesce(s->>'event', '')) not between 1 and 100 then
      return jsonb_build_object('ok', false, 'why', bad);
    end if;
    if (s->>'date')::date <= today then return jsonb_build_object('ok', false, 'why', 'One of those shifts is today or already over.'); end if;
    if s->>'kind' = 'show' then
      if coalesce(s->>'booth', '') !~ '^\d{1,2}$' or coalesce(s->>'shift', '') !~ '^\d{1,2}$' or coalesce(s->>'day', '') !~ '^\d{1,2}$' then
        return jsonb_build_object('ok', false, 'why', bad);
      end if;
      k := jsonb_build_object('kind', 'show', 'event', s->>'event', 'booth', (s->>'booth')::int, 'shift', (s->>'shift')::int, 'day', (s->>'day')::int);
    elsif s->>'kind' = 'kiosk' then
      k := jsonb_build_object('kind', 'kiosk', 'event', s->>'event', 'date', s->>'date');
    else
      return jsonb_build_object('ok', false, 'why', bad);
    end if;
    if clean @> jsonb_build_array(k) then return jsonb_build_object('ok', false, 'why', 'The same shift is in there twice.'); end if;
    if exists (select 1 from coverage c where c.data->>'status' = any(open_st) and c.data->'slots' @> jsonb_build_array(k)) then
      return jsonb_build_object('ok', false, 'why', 'One of those shifts already has a coverage request waiting.');
    end if;
    clean := clean || jsonb_build_array(k || jsonb_build_object('date', s->>'date', 'label', left(coalesce(s->>'label', ''), 120)));
  end loop;
  select count(*) into n from coverage c where c.data->>'requester' = req and c.data->>'status' = any(open_st);
  if n >= 3 then return jsonb_build_object('ok', false, 'why', 'You already have 3 requests waiting. Let those finish first.'); end if;
  select count(*) into n from coverage c where c.id > 'cv-' || to_char((now() - interval '1 hour') at time zone 'America/Phoenix', 'YYYYMMDD-HH24MI');
  if n >= 30 then return jsonb_build_object('ok', false, 'why', 'Too many requests right now. Try again in an hour, or text a coordinator.'); end if;
  new_id := 'cv-' || to_char(now() at time zone 'America/Phoenix', 'YYYYMMDD-HH24MI') || '-' || substr(md5(random()::text || clock_timestamp()::text), 1, 6);
  perform set_config('board.actor', caller || ':coverage_request_v2', true);
  insert into coverage (id, data) values (new_id, jsonb_build_object(
    'requester', req, 'cover', cov, 'slots', clean, 'via', caller, 'principal', caller || ':' || principal, 'status', 'new', 'why', '', 'code', '',
    'moved', '[]'::jsonb, 'createdAt', to_jsonb(now()), 'updatedAt', to_jsonb(now())));
  return jsonb_build_object('ok', true, 'id', new_id);
end $$;
-- Supabase's default privileges grant EXECUTE on every new function in public to anon, authenticated AND service_role
-- (read from the live catalog 2026-11-30; executed on a live mirror: without this line authenticated could call v2).
-- Take all of it back, then give it to anon only (SUNNY's key). The caller secret is checked inside; no table access comes with it.
revoke all on function coverage_request_v2(jsonb, text) from public, anon, authenticated, service_role;
grant execute on function coverage_request_v2(jsonb, text) to anon;

-- step 2, by hand (never commit a real hash or secret; the secret itself never goes into SQL, a log or a chat):
--   insert into coverage_callers (name, secret_hash) values ('sunny', '<sha256 hex of the secret>');
--   The name must be exactly 'sunny': it becomes the request's `via`, which the mini copies as before.
-- read back (expected: sunny | t | 64):
--   select name, active, length(secret_hash) from coverage_callers;
