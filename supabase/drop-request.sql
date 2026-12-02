-- ---------- dropping a shift: the one way in for a rep (2026-12-01) ----------
-- SUPERSEDED 2026-12-02 by drop-principal.sql (drop_request_v2: SUNNY's caller secret + the rep's verified link); this
-- copy no longer grants anon, and SUNNY never calls it. Kept so a re-run cannot re-open it.
-- (Was: SUNNY's Drop shift calls this with the anon key, POST /rest/v1/rpc/drop_request, body {"p": {...}}, as Request
-- coverage calls coverage_request.) It checks only what it can check cheaply and safely: drops are on
-- (settings/division.coverage.drop, which only the mini writes), the requester may ask (coverage.requesters), exactly one
-- well-formed shift after today in Phoenix, no open request already on it (a drop or a coverage ask: one table, one lock),
-- at most 3 open per requester and 30 new in an hour (all reps, both kinds). It does NOT check that the shift is theirs,
-- that the show is Prospective or that someone else works that day: the mini (rsd-shift-picking's coverage agent) checks
-- all of it again against the board, posts every drop for Alan's approve, and refuses (status "refused", with the reason)
-- what does not match. Never raises for a bad request: { ok: false, why } in words a rep can read. Only "new" rows are
-- made here (kind "drop", no cover); only the mini moves one on.
-- Also in supabase/schema.sql. Safe to run again.
create or replace function drop_request(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  st jsonb; req text; s jsonb; k jsonb; n int; new_id text;
  today date := (now() at time zone 'America/Phoenix')::date;
  open_st text[] := array['new','waiting-approval','asking-requester','asking-cover'];
  bad constant text := 'That request did not come through right. Try again from SUNNY.';
begin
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
  perform set_config('board.actor', 'sunny:drop_request', true);
  insert into coverage (id, data) values (new_id, jsonb_build_object(
    'kind', 'drop', 'requester', req, 'cover', '', 'partner', '',
    'slots', jsonb_build_array(k || jsonb_build_object('date', s->>'date', 'label', left(coalesce(s->>'label', ''), 120))),
    'via', 'sunny', 'status', 'new', 'why', '', 'code', '',
    'moved', '[]'::jsonb, 'createdAt', to_jsonb(now()), 'updatedAt', to_jsonb(now())));
  return jsonb_build_object('ok', true, 'id', new_id);
end $$;
revoke all on function drop_request(jsonb) from public;
-- Since 2026-12-02 (finding A3 for drops) this anonymous entry point is NOT executable by anon or authenticated:
-- drop-principal.sql closes it and SUNNY calls drop_request_v2 only. Do not re-run an older copy of this file.
revoke execute on function drop_request(jsonb) from anon, authenticated;
