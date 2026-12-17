-- ---------- asking the team in SUNNY: an open coverage ask, first yes wins (2026-12-17) ----------
-- Alan, 2026-12-17: a rep sends a shift to "everyone that's available to work the event ... Whoever taps 'Yes' first is
-- the one that gets it. It should only send to people that are able to actually work that event." Then "All defaults".
--   - coverage_open_v1 records the ask: a coverage row with open = true, no cover yet, and `offered`, the board spellings
--     SUNNY worked out may take it (the mini's cover list, the show's tier against each rep's, nobody already at that show
--     or mall that day). One shift per ask.
--   - coverage_take_v1 records the first yes: the row is locked (`for update`), and only while it is still open with no
--     taker, from someone it was offered to, never the asker's own link, is the taker written as the cover with a yes
--     answer of the shape coverage_answer_v2 writes. A second yes is told who was first (code taken).
-- Both functions only RECORD. There is no new status: an open ask is `new`, then `asking-cover` once the mini has looked
-- at it, like a one-person ask, so every "open request on this slot" check already sees it. The mini (rsd-shift-picking
-- coverage.js) adopts the taker, checks them again (the tier, the day) and moves the shift with set_slot as it always has;
-- an Elite show still waits for Alan's approve (coverage_decide_v2). Nothing here touches the schedule or a status.
--
-- Who may call (finding A3, the same footing as coverage_request_v2): SUNNY's caller secret on behalf of a link SUNNY
-- verified (p.principal = 'link:<sha256 of that rep's link>'). SUNNY checks the link is the requester's (open) or one of
-- the offered names (take) before it calls; the database refuses the rest on its own (see each function).
-- Switch: settings/division.coverage.open (the mini's config `open`, published with the rest of `coverage`). Off = both
-- functions refuse with code off; asks already taken still finish in the mini.
--
-- Release (each step read back before the next): AFTER coverage_callers holds SUNNY's active row (it has since
-- 2026-12-06); this file stops with an error otherwise. BEFORE `"open": true` in rsd-shift-picking
-- data/coverage-config.json. Rollback keeps the protection: `"open": false` in the mini's config, or
-- `revoke execute on function coverage_open_v1(jsonb, text), coverage_take_v1(jsonb, text) from anon;`, or
-- coverage-rollback-pause.sql (SUNNY's caller row inactive: every v2 function and these refuse, code caller).
-- Run as postgres. Safe to run again. Executed on the local live mirror: supabase/tests/run-db-tests.sh (OPEN steps).
-- Also in supabase/schema.sql.
do $$ begin
  if to_regclass('public.coverage_callers') is null then
    raise exception 'run coverage-principal.sql (and add SUNNY''s caller row) first: the open-ask functions check their caller against coverage_callers';
  end if;
end $$;

create or replace function coverage_open_v1(p jsonb, caller_secret text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  caller text; principal text;
  st jsonb; req text; s jsonb; k jsonb; clean jsonb; n int; new_id text; o jsonb; nm text; offered jsonb := '[]'::jsonb;
  today date := (now() at time zone 'America/Phoenix')::date;
  open_st text[] := array['new','waiting-approval','asking-requester','asking-cover'];
  unavailable constant text := 'Ask everyone isn''t available right now. Text a coordinator.';
  bad constant text := 'That ask did not come through right. Try again from SUNNY.';
begin
  -- who is asking (as coverage_request_v2): SUNNY, on behalf of a link it verified
  if length(coalesce(caller_secret, '')) >= 32 then
    select c.name into caller from coverage_callers c
     where c.active and c.secret_hash = encode(sha256(convert_to(caller_secret, 'UTF8')), 'hex');
  end if;
  if caller is null then return jsonb_build_object('ok', false, 'why', unavailable, 'code', 'caller'); end if;
  principal := coalesce(p->>'principal', '');
  if principal !~ '^link:[0-9a-f]{64}$' then return jsonb_build_object('ok', false, 'why', unavailable, 'code', 'principal'); end if;
  perform pg_advisory_xact_lock(hashtext('coverage_request'));        -- the same lock as every request function
  if p is null or jsonb_typeof(p) <> 'object' then return jsonb_build_object('ok', false, 'why', bad, 'code', 'input'); end if;
  select data into st from settings where id = 'division';
  if st is null or coalesce(st->'coverage'->>'on', '') <> 'true' or coalesce(st->'coverage'->>'open', '') <> 'true' then
    return jsonb_build_object('ok', false, 'why', 'Ask everyone is switched off right now. Text a coordinator.', 'code', 'off');
  end if;
  req := btrim(coalesce(p->>'requester', ''));
  if req = '' or length(req) > 60 then return jsonb_build_object('ok', false, 'why', bad, 'code', 'input'); end if;
  if jsonb_typeof(st->'coverage'->'requesters') is distinct from 'array' or not (st->'coverage'->'requesters') ? req then
    return jsonb_build_object('ok', false, 'why', 'Request coverage is not open to you yet. Text a coordinator.', 'code', 'requester');
  end if;
  -- who it goes to: names the mini can reach (its published cover list), each once, never the asker
  if jsonb_typeof(st->'coverage'->'covers') is distinct from 'array' then
    return jsonb_build_object('ok', false, 'why', unavailable, 'code', 'off');
  end if;
  if jsonb_typeof(p->'offered') is distinct from 'array' or jsonb_array_length(p->'offered') not between 1 and 60 then
    return jsonb_build_object('ok', false, 'why', 'Nobody else can take that shift through SUNNY right now. Text a coordinator.', 'code', 'offered');
  end if;
  for o in select value from jsonb_array_elements(p->'offered') loop
    if jsonb_typeof(o) <> 'string' then return jsonb_build_object('ok', false, 'why', bad, 'code', 'offered'); end if;
    nm := btrim(o #>> '{}');
    if nm = '' or length(nm) > 60 or not (st->'coverage'->'covers') ? nm or lower(nm) = lower(req)
       or exists (select 1 from jsonb_array_elements_text(offered) x where lower(x) = lower(nm)) then
      return jsonb_build_object('ok', false, 'why', bad, 'code', 'offered');
    end if;
    offered := offered || jsonb_build_array(nm);
  end loop;
  -- one shift per ask (each shift goes out on its own: different teammates can take different days)
  if jsonb_typeof(p->'slots') is distinct from 'array' or jsonb_array_length(p->'slots') <> 1 then
    return jsonb_build_object('ok', false, 'why', bad, 'code', 'input');
  end if;
  s := p->'slots'->0;
  if jsonb_typeof(s) <> 'object' or coalesce(s->>'date', '') !~ '^\d{4}-\d{2}-\d{2}$'
     or length(coalesce(s->>'event', '')) not between 1 and 100 then
    return jsonb_build_object('ok', false, 'why', bad, 'code', 'input');
  end if;
  if (s->>'date')::date <= today then return jsonb_build_object('ok', false, 'why', 'That shift is today or already over.', 'code', 'date'); end if;
  if s->>'kind' = 'show' then
    if coalesce(s->>'booth', '') !~ '^\d{1,2}$' or coalesce(s->>'shift', '') !~ '^\d{1,2}$' or coalesce(s->>'day', '') !~ '^\d{1,2}$' then
      return jsonb_build_object('ok', false, 'why', bad, 'code', 'input');
    end if;
    k := jsonb_build_object('kind', 'show', 'event', s->>'event', 'booth', (s->>'booth')::int, 'shift', (s->>'shift')::int, 'day', (s->>'day')::int);
  elsif s->>'kind' = 'kiosk' then
    k := jsonb_build_object('kind', 'kiosk', 'event', s->>'event', 'date', s->>'date');
  else
    return jsonb_build_object('ok', false, 'why', bad, 'code', 'input');
  end if;
  if exists (select 1 from coverage c where c.data->>'status' = any(open_st) and c.data->'slots' @> jsonb_build_array(k)) then
    return jsonb_build_object('ok', false, 'why', 'That shift already has a coverage request waiting.', 'code', 'slot');
  end if;
  clean := jsonb_build_array(k || jsonb_build_object('date', s->>'date', 'label', left(coalesce(s->>'label', ''), 120)));
  select count(*) into n from coverage c
   where c.data->>'requester' = req and c.data->>'status' = any(open_st) and c.data->>'open' = 'true';
  if n >= 8 then return jsonb_build_object('ok', false, 'why', 'You already have 8 shifts out to the team. Let those finish first.', 'code', 'limit'); end if;
  select count(*) into n from coverage c where c.id > 'cv-' || to_char((now() - interval '1 hour') at time zone 'America/Phoenix', 'YYYYMMDD-HH24MI');
  if n >= 30 then return jsonb_build_object('ok', false, 'why', 'Too many requests right now. Try again in an hour, or text a coordinator.', 'code', 'limit'); end if;
  new_id := 'cv-' || to_char(now() at time zone 'America/Phoenix', 'YYYYMMDD-HH24MI') || '-' || substr(md5(random()::text || clock_timestamp()::text), 1, 6);
  perform set_config('board.actor', caller || ':coverage_open_v1', true);
  insert into coverage (id, data) values (new_id, jsonb_build_object(
    'requester', req, 'cover', '', 'open', true, 'offered', offered, 'slots', clean, 'via', caller, 'principal', caller || ':' || principal,
    'status', 'new', 'why', '', 'code', '', 'moved', '[]'::jsonb, 'createdAt', to_jsonb(now()), 'updatedAt', to_jsonb(now())));
  return jsonb_build_object('ok', true, 'id', new_id);
end $$;
-- Supabase's default privileges grant EXECUTE on a new function to anon, authenticated AND service_role: take all of it
-- back, then give it to anon only (SUNNY's key). The caller secret is checked inside; no table access comes with it.
revoke all on function coverage_open_v1(jsonb, text) from public, anon, authenticated, service_role;
grant execute on function coverage_open_v1(jsonb, text) to anon;

create or replace function coverage_take_v1(p jsonb, caller_secret text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  caller text; principal text; st jsonb; d jsonb; taker text; who text; n int; days jsonb;
  unavailable constant text := 'Ask everyone isn''t available right now. Text a coordinator.';
  bad constant text := 'That answer did not come through right. Try again from SUNNY.';
begin
  if length(coalesce(caller_secret, '')) >= 32 then
    select c.name into caller from coverage_callers c
     where c.active and c.secret_hash = encode(sha256(convert_to(caller_secret, 'UTF8')), 'hex');
  end if;
  if caller is null then return jsonb_build_object('ok', false, 'why', unavailable, 'code', 'caller'); end if;
  principal := coalesce(p->>'principal', '');
  if principal !~ '^link:[0-9a-f]{64}$' then return jsonb_build_object('ok', false, 'why', unavailable, 'code', 'principal'); end if;
  if p is null or jsonb_typeof(p) <> 'object' or coalesce(p->>'id', '') !~ '^cv-[0-9a-z-]{8,40}$' then
    return jsonb_build_object('ok', false, 'why', bad, 'code', 'input');
  end if;
  taker := btrim(coalesce(p->>'taker', ''));
  if taker = '' or length(taker) > 60 then return jsonb_build_object('ok', false, 'why', bad, 'code', 'input'); end if;
  select data into st from settings where id = 'division';
  if st is null or coalesce(st->'coverage'->>'on', '') <> 'true' or coalesce(st->'coverage'->>'open', '') <> 'true' then
    return jsonb_build_object('ok', false, 'why', 'Ask everyone is switched off right now. Text a coordinator.', 'code', 'off');
  end if;
  select data into d from coverage where id = p->>'id' for update;      -- one yes at a time: the second waits, then sees the first
  if d is null then return jsonb_build_object('ok', false, 'why', 'That ask is not on the board any more.', 'code', 'gone'); end if;
  if coalesce(d->>'kind', 'coverage') <> 'coverage' or coalesce(d->>'open', '') <> 'true' then
    return jsonb_build_object('ok', false, 'why', 'That request was not sent to the team.', 'code', 'not_open');
  end if;
  if caller || ':' || principal = coalesce(d->>'principal', '') then     -- the link that asked can't take its own shift
    return jsonb_build_object('ok', false, 'why', 'That is your own shift.', 'code', 'own');
  end if;
  if btrim(coalesce(d->>'cover', '')) <> '' then
    return jsonb_build_object('ok', false, 'why', split_part(btrim(d->>'cover'), ' ', 1) || ' already took this one.', 'code', 'taken',
      'taker', btrim(d->>'cover'));
  end if;
  if coalesce(d->>'status', '') not in ('new', 'asking-cover')
     or (coalesce(d->>'answerBy', '') ~ '^\d{4}-\d{2}-\d{2}T' and now() > (d->>'answerBy')::timestamptz) then
    return jsonb_build_object('ok', false, 'why', 'That ask is closed.', 'code', 'closed');
  end if;
  -- the spelling the ask was offered under (case aside), written back exactly as SUNNY sent it
  select x into who from jsonb_array_elements_text(case when jsonb_typeof(d->'offered') = 'array' then d->'offered' else '[]'::jsonb end) x
   where lower(x) = lower(taker) limit 1;
  if who is null then return jsonb_build_object('ok', false, 'why', 'That shift was not sent to you.', 'code', 'not_offered'); end if;
  n := case when jsonb_typeof(d->'slots') = 'array' then jsonb_array_length(d->'slots') else 0 end;
  if n < 1 then return jsonb_build_object('ok', false, 'why', bad, 'code', 'input'); end if;
  select coalesce(jsonb_agg(g), '[]'::jsonb) into days from generate_series(0, n - 1) g;
  perform set_config('board.actor', caller || ':coverage_take_v1', true);
  update coverage set data = data || jsonb_build_object(
    'cover', who,
    'answer', jsonb_build_object('kind', 'yes', 'days', days, 'by', who, 'principal', caller || ':' || principal, 'at', to_jsonb(now())),
    'takenAt', to_jsonb(now()), 'updatedAt', to_jsonb(now()))
   where id = p->>'id';
  return jsonb_build_object('ok', true, 'id', p->>'id', 'cover', who);
end $$;
revoke all on function coverage_take_v1(jsonb, text) from public, anon, authenticated, service_role;
grant execute on function coverage_take_v1(jsonb, text) to anon;

-- read back (expected: two rows, each {=X/postgres,anon=X/postgres}):
--   select proname, proacl from pg_proc where proname in ('coverage_open_v1', 'coverage_take_v1') order by proname;
