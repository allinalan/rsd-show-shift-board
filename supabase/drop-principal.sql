-- ---------- dropping a shift, bound to a verified principal (finding A3 for drops, 2026-12-02) ----------
-- drop_request(p) (drop-request.sql, 2026-12-01) is EXECUTE-able by anon and takes the requester as free text: anyone
-- holding the public key (it is in the board page) could file a drop in any rep's name once drops are on. This is the
-- same fix coverage got in coverage-principal.sql: drop_request_v2(p, caller_secret) records a drop only for a known
-- caller (SUNNY's secret, whose sha256 is a row of coverage_callers) on behalf of a verified link (p.principal =
-- 'link:<sha256>'), with every rule of drop_request unchanged; the old function loses anon/authenticated EXECUTE here.
-- Release order:
--   - AFTER coverage-principal.sql (step 1, which makes coverage_callers) and the caller row (step 2): this file stops
--     with an error otherwise. It does not need drop-request.sql: when the old function was never pasted, nothing to revoke.
--   - BEFORE SUNNY's drop-v2 deploy (sunny-bot hardening/drop-principal calls drop_request_v2 only) and before
--     "drop": true in rsd-shift-picking data/coverage-config.json. While drop is false both functions refuse every drop.
-- Rollback KEEPS the protection: coverage-rollback-pause.sql (SUNNY's caller row inactive: v2 drops AND v2 coverage
-- refuse, code caller), or `revoke execute on function drop_request_v2(jsonb, text) from anon;` (drops only), or simply
-- "drop": false in the mini's config. Never re-grant drop_request(jsonb) to anon.
-- Run as postgres. Safe to run again. Executed on the local live mirror: supabase/tests/run-db-tests.sh (DROP steps).
-- Also in supabase/schema.sql.
do $$ begin
  if to_regclass('public.coverage_callers') is null then
    raise exception 'run coverage-principal.sql (and add SUNNY''s caller row) first: drop_request_v2 checks its caller against coverage_callers';
  end if;
end $$;
create or replace function drop_request_v2(p jsonb, caller_secret text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  caller text; principal text;
  st jsonb; req text; s jsonb; k jsonb; n int; new_id text;
  today date := (now() at time zone 'America/Phoenix')::date;
  open_st text[] := array['new','waiting-approval','asking-requester','asking-cover'];
  bad constant text := 'That request did not come through right. Try again from SUNNY.';
begin
  -- who is asking (finding A3, as coverage_request_v2): a known caller (the sha256 of its secret is an active row of
  -- coverage_callers) on behalf of a rep it verified (p.principal = 'link:<sha256 of that rep's link>'). Anything else
  -- records nothing. The DB trusts the caller for "this principal is this requester" (SUNNY checks it before it calls)
  -- and records both, so every drop is attributable to the caller and the link that asked.
  if length(coalesce(caller_secret, '')) >= 32 then                    -- a short secret is never accepted, even if its hash is a row
    select c.name into caller from coverage_callers c
     where c.active and c.secret_hash = encode(sha256(convert_to(caller_secret, 'UTF8')), 'hex');
  end if;
  if caller is null then
    return jsonb_build_object('ok', false, 'why', 'Drop shift isn''t available right now. Text a coordinator.', 'code', 'caller');
  end if;
  principal := coalesce(p->>'principal', '');
  if principal !~ '^link:[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'why', 'Drop shift isn''t available right now. Text a coordinator.', 'code', 'principal');
  end if;
  perform pg_advisory_xact_lock(hashtext('coverage_request'));        -- coverage_request's own lock: a drop and a coverage ask on one shift cannot both pass
  if p is null or jsonb_typeof(p) <> 'object' then return jsonb_build_object('ok', false, 'why', bad); end if;
  select data into st from settings where id = 'division';
  if st is null or coalesce(st->'coverage'->>'on', '') <> 'true' or coalesce(st->'coverage'->>'drop', '') <> 'true' then
    return jsonb_build_object('ok', false, 'why', 'Drop shift is switched off right now. Text a coordinator.');
  end if;
  req := btrim(coalesce(p->>'requester', ''));
  if req = '' or length(req) > 60 then return jsonb_build_object('ok', false, 'why', bad); end if;
  if jsonb_typeof(st->'coverage'->'requesters') is distinct from 'array' or not (st->'coverage'->'requesters') ? req then
    return jsonb_build_object('ok', false, 'why', 'Drop shift is not open to you yet. Text a coordinator.');
  end if;
  if jsonb_typeof(p->'slots') is distinct from 'array' or jsonb_array_length(p->'slots') <> 1 then
    return jsonb_build_object('ok', false, 'why', 'Drop one shift at a time.');
  end if;
  s := p->'slots'->0;
  if jsonb_typeof(s) <> 'object' or coalesce(s->>'date', '') !~ '^\d{4}-\d{2}-\d{2}$'
     or length(coalesce(s->>'event', '')) not between 1 and 100 then
    return jsonb_build_object('ok', false, 'why', bad);
  end if;
  if (s->>'date')::date <= today then return jsonb_build_object('ok', false, 'why', 'That shift is today or already over.'); end if;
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
  if exists (select 1 from coverage c where c.data->>'status' = any(open_st) and c.data->'slots' @> jsonb_build_array(k)) then
    return jsonb_build_object('ok', false, 'why', 'That shift already has a request waiting.');
  end if;
  select count(*) into n from coverage c where c.data->>'requester' = req and c.data->>'status' = any(open_st);
  if n >= 3 then return jsonb_build_object('ok', false, 'why', 'You already have 3 requests waiting. Let those finish first.'); end if;
  select count(*) into n from coverage c where c.id > 'cv-' || to_char((now() - interval '1 hour') at time zone 'America/Phoenix', 'YYYYMMDD-HH24MI');
  if n >= 30 then return jsonb_build_object('ok', false, 'why', 'Too many requests right now. Try again in an hour, or text a coordinator.'); end if;
  new_id := 'cv-' || to_char(now() at time zone 'America/Phoenix', 'YYYYMMDD-HH24MI') || '-' || substr(md5(random()::text || clock_timestamp()::text), 1, 6);
  perform set_config('board.actor', caller || ':drop_request_v2', true);
  insert into coverage (id, data) values (new_id, jsonb_build_object(
    'kind', 'drop', 'requester', req, 'cover', '', 'partner', '',
    'slots', jsonb_build_array(k || jsonb_build_object('date', s->>'date', 'label', left(coalesce(s->>'label', ''), 120))),
    'via', caller, 'principal', caller || ':' || principal, 'status', 'new', 'why', '', 'code', '',
    'moved', '[]'::jsonb, 'createdAt', to_jsonb(now()), 'updatedAt', to_jsonb(now())));
  return jsonb_build_object('ok', true, 'id', new_id);
end $$;
-- Supabase's default privileges grant EXECUTE on a new function to anon, authenticated AND service_role: take all of it
-- back, then give it to anon only (SUNNY's key). The caller secret is checked inside; no table access comes with it.
revoke all on function drop_request_v2(jsonb, text) from public, anon, authenticated, service_role;
grant execute on function drop_request_v2(jsonb, text) to anon;
-- the old anonymous drop_request, if it was ever pasted: closed to the API (never granted back)
do $$ begin
  if to_regprocedure('drop_request(jsonb)') is not null then
    revoke execute on function drop_request(jsonb) from public, anon, authenticated;
  end if;
  if has_function_privilege('authenticated', 'drop_request_v2(jsonb,text)', 'EXECUTE') or has_function_privilege('service_role', 'drop_request_v2(jsonb,text)', 'EXECUTE') then
    raise exception 'drop_request_v2 is executable by a role other than anon';
  end if;
  if to_regprocedure('drop_request(jsonb)') is not null and (has_function_privilege('anon', 'drop_request(jsonb)', 'EXECUTE') or has_function_privilege('authenticated', 'drop_request(jsonb)', 'EXECUTE')) then
    raise exception 'the old drop_request(jsonb) is still executable through the API';
  end if;
end $$;
-- read back. Expected: drop_request_v2 | anon | EXECUTE and drop_request_v2 | postgres | EXECUTE, plus (only if
-- drop-request.sql was pasted) drop_request | postgres | EXECUTE and drop_request | service_role | EXECUTE. No anon or
-- authenticated row for drop_request.
select routine_name, grantee, privilege_type from information_schema.routine_privileges
 where routine_name like 'drop_request%' order by 1, 2;
