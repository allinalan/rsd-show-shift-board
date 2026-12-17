-- RSD Show Shift Board — Supabase schema
-- Paste this whole file into the Supabase SQL editor once (Project → SQL → New query → Run).
-- Safe to re-run: every statement is idempotent.
--
-- Model: one table per collection, each row = { id, data jsonb }. The page and the CLI treat
-- `data` as the document. Reps read anonymously; only emails in `editors` can write.
-- `event_contacts` (promoter contact name, phone, email per event id) is its own table so those
-- three fields never sit in the public git repo's seed. It is NOT private: the open read policy lets
-- anyone with the anon key in config.js read every row from the API, page or no page, and follow
-- changes over realtime. Reps need them to call a promoter (Alan, 2026-09-19; re-confirmed 2026-10-02
-- knowing that scope). The page and the CLI split them out of `events` on every write and merge
-- them back on read; nothing else knows the table exists.
-- To lock contacts to editors later, change event_contacts_read to `using (is_editor())` — not to
-- `auth.role() = 'authenticated'`: sign-ups are open, so anyone can get a login.

create extension if not exists pgcrypto;

-- ---------- documents ----------
create table if not exists events     (id text primary key, data jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());
create table if not exists history    (id text primary key, data jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());
create table if not exists settings   (id text primary key, data jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());
create table if not exists seasons    (id text primary key, data jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());
create table if not exists never_work (id text primary key, data jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());
create table if not exists overrides  (id text primary key, data jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());
create table if not exists event_contacts (id text primary key, data jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());  -- readable on the page, never in git
-- the Kiosk Schedule tab (2026-10-14): one row per mall per holiday season, id YYYY-<mall>. Its own table so mall
-- shifts never reach the routines that read `events` (event check, booking sweep, research, Sheet sync, SUNNY).
create table if not exists kiosks     (id text primary key, data jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());
-- shift coverage requests (2026-10-22): a rep asks from SUNNY, the mini (rsd-shift-picking coverage agent) texts both
-- reps and moves the shift only after both reply YES. Readable by everyone like `events` (names and shifts the board
-- already shows); anon writes only through coverage_request() below; the mini writes with the service key.
create table if not exists coverage   (id text primary key, data jsonb not null default '{}'::jsonb, updated_at timestamptz not null default now());

-- who may edit. Alan adds rows here (or via `board editors add`). role: owner | coordinator
create table if not exists editors (
  email     text primary key,
  role      text not null default 'coordinator' check (role in ('owner','coordinator')),
  name      text,
  added_at  timestamptz not null default now()
);

-- an audit trail of every change, for "what did the bot do on Wednesday"
create table if not exists changelog (
  id        bigserial primary key,
  at        timestamptz not null default now(),
  actor     text,               -- email, or 'service:<routine>'
  tbl       text not null,
  doc_id    text not null,
  op        text not null,      -- set | update | delete
  patch     jsonb
);

create index if not exists events_year_idx     on events ((data->>'year'));
create index if not exists events_weekend_idx  on events ((data->>'weekend'));
create index if not exists events_status_idx   on events ((data->>'status'));
create index if not exists changelog_at_idx    on changelog (at desc);

-- ---------- helpers ----------
create or replace function touch_updated_at() returns trigger language plpgsql set search_path = public as $$
begin new.updated_at = now(); return new; end $$;

do $$ declare t text; begin
  foreach t in array array['events','history','settings','seasons','never_work','overrides','event_contacts','kiosks','coverage'] loop
    execute format('drop trigger if exists %I_touch on %I', t, t);
    execute format('create trigger %I_touch before update on %I for each row execute function touch_updated_at()', t, t);
  end loop;
end $$;

create or replace function is_editor() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from editors where email = lower(coalesce(auth.jwt()->>'email','')))
$$;
create or replace function is_owner() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from editors where email = lower(coalesce(auth.jwt()->>'email','')) and role = 'owner')
$$;

-- every write lands in changelog: who, what, when. Routines announce themselves through
-- merge_doc's actor argument (the service key only, since 2026-11-21); people show up as their email.
create or replace function log_change() returns trigger language plpgsql security definer set search_path = public as $$
declare who text;
begin
  who := coalesce(nullif(current_setting('board.actor', true), ''), auth.jwt()->>'email', auth.role(), 'unknown');
  if tg_op = 'DELETE' then
    insert into changelog (actor, tbl, doc_id, op, patch) values (who, tg_table_name, old.id, 'delete', old.data);
    return old;
  end if;
  insert into changelog (actor, tbl, doc_id, op, patch) values (who, tg_table_name, new.id, lower(tg_op), new.data);
  return new;
end $$;

do $$ declare t text; begin
  foreach t in array array['events','history','settings','seasons','never_work','overrides','event_contacts','kiosks','coverage'] loop
    execute format('drop trigger if exists %I_log on %I', t, t);
    execute format('create trigger %I_log after insert or update or delete on %I for each row execute function log_change()', t, t);
  end loop;
end $$;

-- shallow-merge a patch into a document, creating it if needed. This is what the page's
-- doc(path).update(patch) calls, so a concurrent edit to a different field is never clobbered.
create or replace function merge_doc(tbl text, doc_id text, patch jsonb, actor text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare out jsonb;
begin
  if tbl not in ('events','history','settings','seasons','never_work','overrides','event_contacts','kiosks','coverage') then
    raise exception 'unknown table %', tbl;
  end if;
  if not (is_editor() or auth.role() = 'service_role') then
    raise exception 'not an editor' using errcode = '42501';
  end if;
  -- only the service key (the mini's routines) may name the changelog's actor, as in set_slot; an editor's own write is
  -- logged as their email whatever they pass (2026-11-21, Alan's go; the page never passes one)
  if actor is not null and auth.role() = 'service_role' then perform set_config('board.actor', actor, true); end if;
  execute format('insert into %I (id, data) values ($1, $2) on conflict (id) do update set data = %I.data || excluded.data returning data', tbl, tbl)
    into out using doc_id, patch;
  return out;
end $$;

-- ---------- safe saves for a show's shifts (stage 3, 2026-10-27) ----------
-- The January 13, 2027 meeting is the first one run on the board, with two coordinators typing at once. A slot save used
-- to copy the show's whole `booths` from the page and write it back, so a pick made a second earlier on another screen
-- was put back as it was, with no error. Now:
--   set_slot    one slot, written only if it still holds what the person saw (`p_seen`, its rep and ft); otherwise
--               nothing changes and the answer says what the slot holds now. `p_value.notWorked` (true / false) marks or
--               clears "didn't work" (stage 3: what a red name meant on the Sheet; a past day with a person on it only);
--               a different person in the slot always clears it.
--   set_booths  a show's whole `booths` (add or remove a booth or a shift row, a booth's name, a date move), written only
--               if `booths` is still exactly what the page read a moment before (`p_seen`); `p_extra` carries the other
--               fields such a change sets (dates), never `booths` or a promoter contact (those live in event_contacts).
-- Both lock the row, answer { ok: true } or { ok: false, why: 'changed' | 'gone' | 'bad' } and never raise for a stale
-- save; only a non-editor gets an error. Only the service key may name the changelog actor.
create or replace function set_slot(p_event text, p_booth int, p_shift int, p_day int, p_seen jsonb, p_value jsonb, p_actor text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d jsonb; b jsonb; sh jsonb; slots jsonb; cur jsonb; nv jsonb; ft jsonb; rep text; nw boolean;
begin
  if not (is_editor() or auth.role() = 'service_role') then raise exception 'not an editor' using errcode = '42501'; end if;
  if p_booth is null or p_shift is null or p_day is null or p_booth < 0 or p_shift < 0 or p_day < 0
     or jsonb_typeof(p_seen) is distinct from 'object' or jsonb_typeof(p_value) is distinct from 'object' then
    return jsonb_build_object('ok', false, 'why', 'bad');
  end if;
  rep := btrim(coalesce(p_value->>'rep', ''));
  ft := case when jsonb_typeof(p_value->'ft') = 'array' then p_value->'ft' else '[]'::jsonb end;
  if length(rep) > 80 or jsonb_array_length(ft) > 6 then return jsonb_build_object('ok', false, 'why', 'bad'); end if;
  if p_value ? 'notWorked' then
    if jsonb_typeof(p_value->'notWorked') is distinct from 'boolean' then return jsonb_build_object('ok', false, 'why', 'bad'); end if;
    nw := (p_value->>'notWorked')::boolean;
    if nw and (rep = '' or rep = '__X__') then return jsonb_build_object('ok', false, 'why', 'bad'); end if;
  end if;
  select data into d from events where id = p_event for update;
  if d is null then return jsonb_build_object('ok', false, 'why', 'gone'); end if;
  b := d->'booths'->p_booth; sh := b->'shifts'->p_shift;
  if jsonb_typeof(sh) is distinct from 'object' then return jsonb_build_object('ok', false, 'why', 'gone'); end if;
  slots := case when jsonb_typeof(sh->'slots') = 'array' then sh->'slots' else '[]'::jsonb end;
  if p_day >= greatest(coalesce(jsonb_array_length(case when jsonb_typeof(b->'days') = 'array' then b->'days' end), 0), jsonb_array_length(slots)) then
    return jsonb_build_object('ok', false, 'why', 'gone');
  end if;
  cur := case when jsonb_typeof(slots->p_day) = 'object' then slots->p_day else '{}'::jsonb end;
  if coalesce(cur->>'rep', '') <> coalesce(p_seen->>'rep', '')
     or (case when jsonb_typeof(cur->'ft') = 'array' then cur->'ft' else '[]'::jsonb end)
        <> (case when jsonb_typeof(p_seen->'ft') = 'array' then p_seen->'ft' else '[]'::jsonb end) then
    return jsonb_build_object('ok', false, 'why', 'changed', 'now', jsonb_build_object('rep', coalesce(cur->>'rep', ''),
      'ft', case when jsonb_typeof(cur->'ft') = 'array' then cur->'ft' else '[]'::jsonb end));
  end if;
  nv := cur || jsonb_build_object('rep', rep, 'ft', ft);
  if nw is not null then nv := case when nw then nv || '{"notWorked": true}'::jsonb else nv - 'notWorked' end;
  elsif coalesce(cur->>'rep', '') <> rep then nv := nv - 'notWorked';
  end if;
  while jsonb_array_length(slots) < p_day loop slots := slots || jsonb_build_array(jsonb_build_object('rep', '', 'ft', '[]'::jsonb)); end loop;
  if jsonb_array_length(slots) = p_day then slots := slots || jsonb_build_array(nv); else slots := jsonb_set(slots, array[p_day::text], nv); end if;
  if p_actor is not null and auth.role() = 'service_role' then perform set_config('board.actor', p_actor, true); end if;
  update events set data = jsonb_set(data, array['booths', p_booth::text, 'shifts', p_shift::text, 'slots'], slots) where id = p_event;
  return jsonb_build_object('ok', true, 'slot', nv);
end $$;

create or replace function set_booths(p_event text, p_seen jsonb, p_booths jsonb, p_extra jsonb default '{}'::jsonb, p_actor text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d jsonb; x jsonb := coalesce(p_extra, '{}'::jsonb);
begin
  if not (is_editor() or auth.role() = 'service_role') then raise exception 'not an editor' using errcode = '42501'; end if;
  if jsonb_typeof(p_booths) is distinct from 'array' or jsonb_array_length(p_booths) = 0
     or jsonb_typeof(p_seen) is distinct from 'array' or jsonb_typeof(x) <> 'object'
     or x ?| array['booths', 'contact', 'phone', 'email'] then
    return jsonb_build_object('ok', false, 'why', 'bad');
  end if;
  select data into d from events where id = p_event for update;
  if d is null then return jsonb_build_object('ok', false, 'why', 'gone'); end if;
  if coalesce(d->'booths', '[]'::jsonb) <> p_seen then return jsonb_build_object('ok', false, 'why', 'changed'); end if;
  if p_actor is not null and auth.role() = 'service_role' then perform set_config('board.actor', p_actor, true); end if;
  update events set data = data || x || jsonb_build_object('booths', p_booths) where id = p_event;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function set_slot(text, int, int, int, jsonb, jsonb, text) from public;
revoke all on function set_booths(text, jsonb, jsonb, jsonb, text) from public;
-- Supabase grants anon execute on every new function in public by default: take it back (the functions refuse anon anyway)
revoke execute on function set_slot(text, int, int, int, jsonb, jsonb, text) from anon;
revoke execute on function set_booths(text, jsonb, jsonb, jsonb, text) from anon;
grant execute on function set_slot(text, int, int, int, jsonb, jsonb, text) to authenticated, service_role;
grant execute on function set_booths(text, jsonb, jsonb, jsonb, text) to authenticated, service_role;

-- kiosk-day:start
-- ---------- one kiosk day, written only if it still holds what was read (2026-12-06) ----------
-- The Kiosk tab's set_slot. ALMA Stats changes one rep's mall day when they tell it they didn't work it (ALMA's write
-- gate #20; plan 3 of the mall kiosk stats build, Alan's answers of 2026-12-06): their day marked "didn't work", their
-- name taken off a split day with a note, or the day moved to the teammate who covered. The page's own kiosk saves still
-- send the whole `shifts` map through merge_doc; this is the guarded write a routine uses for one day.
--   set_kiosk_day  one day of one mall (`kiosks` row p_kiosk, `shifts[p_date]`), written only if that day is still
--                  exactly `p_seen` (the whole day object: rep, note, notWorked); otherwise nothing changes and the answer
--                  says what the day holds now. `p_value.rep` replaces the person (two joined by " / " for a split);
--                  `p_value.note` sets the day's note ('' removes it; left out keeps it); `p_value.notWorked` (true / false)
--                  marks or clears "didn't work", only on one person (never an empty day, a closed day or a split), and a
--                  different person always clears it. Only a day the mall already has can be written.
-- Answers { ok: true, day } or { ok: false, why: 'changed' (with now) | 'gone' | 'bad' } and never raises for a stale
-- write; only a non-editor gets an error. Only the service key may name the changelog actor.
-- Also in supabase/schema.sql. Safe to run again.
create or replace function set_kiosk_day(p_kiosk text, p_date text, p_seen jsonb, p_value jsonb, p_actor text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare d jsonb; cur jsonb; nv jsonb; rep text; note text; nw boolean;
begin
  if not (is_editor() or auth.role() = 'service_role') then raise exception 'not an editor' using errcode = '42501'; end if;
  if p_kiosk is null or p_date is null or p_date !~ '^\d{4}-\d{2}-\d{2}$'
     or jsonb_typeof(p_seen) is distinct from 'object' or jsonb_typeof(p_value) is distinct from 'object'
     or jsonb_typeof(p_value->'rep') is distinct from 'string' then
    return jsonb_build_object('ok', false, 'why', 'bad');
  end if;
  rep := btrim(p_value->>'rep');
  if length(rep) > 120 then return jsonb_build_object('ok', false, 'why', 'bad'); end if;
  if p_value ? 'note' then
    if jsonb_typeof(p_value->'note') is distinct from 'string' then return jsonb_build_object('ok', false, 'why', 'bad'); end if;
    note := btrim(p_value->>'note');
    if length(note) > 200 then return jsonb_build_object('ok', false, 'why', 'bad'); end if;
  end if;
  if p_value ? 'notWorked' then
    if jsonb_typeof(p_value->'notWorked') is distinct from 'boolean' then return jsonb_build_object('ok', false, 'why', 'bad'); end if;
    nw := (p_value->>'notWorked')::boolean;
    if nw and (rep = '' or rep = '__X__' or position('/' in rep) > 0) then return jsonb_build_object('ok', false, 'why', 'bad'); end if;
  end if;
  select data into d from kiosks where id = p_kiosk for update;
  if d is null then return jsonb_build_object('ok', false, 'why', 'gone'); end if;
  if jsonb_typeof(d->'shifts'->p_date) is distinct from 'object' then return jsonb_build_object('ok', false, 'why', 'gone'); end if;
  cur := d->'shifts'->p_date;
  if cur <> p_seen then return jsonb_build_object('ok', false, 'why', 'changed', 'now', cur); end if;
  nv := cur || jsonb_build_object('rep', rep);
  if note is not null then nv := case when note = '' then nv - 'note' else nv || jsonb_build_object('note', note) end; end if;
  if nw is not null then nv := case when nw then nv || '{"notWorked": true}'::jsonb else nv - 'notWorked' end;
  elsif coalesce(cur->>'rep', '') <> rep then nv := nv - 'notWorked';
  end if;
  if p_actor is not null and auth.role() = 'service_role' then perform set_config('board.actor', p_actor, true); end if;
  update kiosks set data = jsonb_set(data, array['shifts', p_date], nv) where id = p_kiosk;
  return jsonb_build_object('ok', true, 'day', nv);
end $$;
revoke all on function set_kiosk_day(text, text, jsonb, jsonb, text) from public;
-- Supabase grants anon execute on every new function in public by default: take it back (the function refuses anon anyway)
revoke execute on function set_kiosk_day(text, text, jsonb, jsonb, text) from anon;
grant execute on function set_kiosk_day(text, text, jsonb, jsonb, text) to authenticated, service_role;
-- kiosk-day:end

-- ---------- row-level security ----------
do $$ declare t text; begin
  foreach t in array array['events','history','settings','seasons','never_work','overrides','kiosks','coverage'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists %I_read on %I', t, t);
    execute format('create policy %I_read on %I for select using (true)', t, t);          -- reps read anonymously
    execute format('drop policy if exists %I_write on %I', t, t);
    execute format('create policy %I_write on %I for all using (is_editor()) with check (is_editor())', t, t);
  end loop;
end $$;

-- promoter contacts: anyone can read, through the page or the API (reps call promoters; public on
-- purpose, Alan 2026-10-02); only editors write.
alter table event_contacts enable row level security;
drop policy if exists event_contacts_read on event_contacts;
create policy event_contacts_read on event_contacts for select using (true);
drop policy if exists event_contacts_write on event_contacts;
create policy event_contacts_write on event_contacts for all using (is_editor()) with check (is_editor());

alter table editors enable row level security;
drop policy if exists editors_self_read on editors;
create policy editors_self_read on editors for select using (email = lower(coalesce(auth.jwt()->>'email','')) or is_owner());
drop policy if exists editors_owner_write on editors;
create policy editors_owner_write on editors for all using (is_owner()) with check (is_owner());

alter table changelog enable row level security;
drop policy if exists changelog_editor_read on changelog;
create policy changelog_editor_read on changelog for select using (is_editor());
drop policy if exists changelog_editor_insert on changelog;
create policy changelog_editor_insert on changelog for insert with check (is_editor());

-- ---------- the Sheet sync's doorbell (2026-09-28) ----------
-- "Sync from the Sheet" on the page inserts a pending row. The mini's listener (scripts/sync-requests.mjs,
-- launchd com.allinalan.rsd-board-sync, every 30 s) claims every pending row, runs scripts/sheet-sync.mjs
-- --apply once for all of them, and the sync writes its result onto those rows. A sync run any other way
-- with --apply (the Wednesday job) adds its own row, so "last synced" on the page is true either way.
-- Editors read and ring; only the service key (the mini) moves a row past pending. The result carries
-- event names, rep names and field changes the board already shows, never promoter contacts.
create table if not exists sheet_syncs (
  id            bigserial primary key,
  requested_at  timestamptz not null default now(),
  requested_by  text not null default lower(coalesce(auth.jwt()->>'email','')),
  status        text not null default 'pending' check (status in ('pending','running','done','stopped','failed')),
  started_at    timestamptz,
  finished_at   timestamptz,
  result        jsonb
);
create index if not exists sheet_syncs_open_idx on sheet_syncs (status) where status in ('pending','running');
grant usage on sequence sheet_syncs_id_seq to authenticated;
alter table sheet_syncs enable row level security;
drop policy if exists sheet_syncs_editor_read on sheet_syncs;
create policy sheet_syncs_editor_read on sheet_syncs for select using (is_editor());
drop policy if exists sheet_syncs_editor_ring on sheet_syncs;
create policy sheet_syncs_editor_ring on sheet_syncs for insert with check (
  is_editor() and status = 'pending' and requested_by = lower(coalesce(auth.jwt()->>'email',''))
  and started_at is null and finished_at is null and result is null);

-- ---------- Look it up: Plan mode's "find this show online" (2026-11-25) ----------
-- Add event in Plan mode has a Look it up line. A press inserts a pending row: the words typed and the year. The mini's
-- listener (scripts/sync-requests.mjs, launchd com.allinalan.rsd-board-sync, every 30 s) takes the oldest, runs
-- rsd-shift-picking's lookup-show.js (Claude with web search, $10 a week) and writes what it found onto the row; the
-- page fills the Add event form from it and a coordinator presses Add event. Nothing here writes a show.
-- Editors read and ask (at most 3 open each); only the service key (the mini) moves a row past pending. The result can
-- carry a promoter's contact as found on their own page (editors only; event_contacts already shows those to anyone).
-- Also in supabase/show-lookups.sql. Safe to run again.
create table if not exists show_lookups (
  id            bigserial primary key,
  requested_at  timestamptz not null default now(),
  requested_by  text not null default lower(coalesce(auth.jwt()->>'email','')),
  ask           text not null check (char_length(ask) between 3 and 300),
  year          int  not null check (year between 2020 and 2100),
  status        text not null default 'pending' check (status in ('pending','running','done','failed','refused')),
  started_at    timestamptz,
  finished_at   timestamptz,
  result        jsonb
);
create index if not exists show_lookups_open_idx on show_lookups (status) where status in ('pending','running');
grant usage on sequence show_lookups_id_seq to authenticated;
alter table show_lookups enable row level security;
drop policy if exists show_lookups_editor_read on show_lookups;
create policy show_lookups_editor_read on show_lookups for select using (is_editor());
drop policy if exists show_lookups_editor_ask on show_lookups;
create policy show_lookups_editor_ask on show_lookups for insert with check (
  is_editor() and status = 'pending' and requested_by = lower(coalesce(auth.jwt()->>'email',''))
  and started_at is null and finished_at is null and result is null
  and (select count(*) from show_lookups o where o.requested_by = lower(coalesce(auth.jwt()->>'email',''))
       and o.status in ('pending','running')) < 3);

-- ---------- shift coverage: the one way in for a rep (2026-10-22) ----------
-- SUNNY calls this with the anon key (POST /rest/v1/rpc/coverage_request, body {"p": {...}}). It checks only what it
-- can check cheaply and safely: coverage is on, the requester may ask (settings/division.coverage.requesters, which the
-- mini writes from the rep master list), the cover is on the roster, 1-8 well-formed shifts after today in Phoenix, no
-- open request already on one of them, at most 3 open per requester and 30 new in an hour (all reps). It does NOT
-- check that the shifts are the requester's or that the cover is free: the mini checks everything again against the
-- board before anyone is texted, and refuses (status "refused", with the reason) what does not match. Never raises
-- for a bad request: { ok: false, why } in words a rep can read. Only "new" rows are made here; only the mini moves one on.
create or replace function coverage_request(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  st jsonb; req text; cov text; s jsonb; k jsonb; clean jsonb := '[]'::jsonb; n int; new_id text;
  today date := (now() at time zone 'America/Phoenix')::date;
  open_st text[] := array['new','waiting-approval','asking-requester','asking-cover'];
  bad constant text := 'That request did not come through right. Try again from SUNNY.';
begin
  perform pg_advisory_xact_lock(hashtext('coverage_request'));        -- one at a time: two taps cannot both pass the "already asked" check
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
  perform set_config('board.actor', 'sunny:coverage_request', true);
  insert into coverage (id, data) values (new_id, jsonb_build_object(
    'requester', req, 'cover', cov, 'slots', clean, 'via', 'sunny', 'status', 'new', 'why', '', 'code', '',
    'moved', '[]'::jsonb, 'createdAt', to_jsonb(now()), 'updatedAt', to_jsonb(now())));
  return jsonb_build_object('ok', true, 'id', new_id);
end $$;
revoke all on function coverage_request(jsonb) from public;
-- Since 2026-11-30 (finding A3) this old entry point is NOT executable by anon or authenticated once
-- coverage-revoke-anon.sql (release step 5) has run; SUNNY uses coverage_request_v2 below. Do not re-run an older copy of this file.
revoke execute on function coverage_request(jsonb) from anon, authenticated;

-- ---------- shift coverage v2: a verified caller on behalf of a verified rep (2026-11-30, finding A3) ----------
-- Applied in order by supabase/coverage-principal.sql (release steps 1-2) and coverage-revoke-anon.sql (step 5); tested by supabase/tests/run-db-tests.sh.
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


-- ---------- dropping a shift: the one way in for a rep (2026-12-01) ----------
-- SUNNY's Drop shift calls this with the anon key (POST /rest/v1/rpc/drop_request, body {"p": {...}}), as Request coverage
-- calls coverage_request. It checks only what it can check cheaply and safely: drops are on
-- (settings/division.coverage.drop, which only the mini writes), the requester may ask (coverage.requesters), exactly one
-- well-formed shift after today in Phoenix, no open request already on it (a drop or a coverage ask: one table, one lock),
-- at most 3 open per requester and 30 new in an hour (all reps, both kinds). It does NOT check that the shift is theirs,
-- that the show is Prospective or that someone else works that day: the mini (rsd-shift-picking's coverage agent) checks
-- all of it again against the board, posts every drop for Alan's approve, and refuses (status "refused", with the reason)
-- what does not match. Never raises for a bad request: { ok: false, why } in words a rep can read. Only "new" rows are
-- made here (kind "drop", no cover); only the mini moves one on.
-- Also alone in supabase/drop-request.sql, to paste into the SQL editor.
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

-- ---------- dropping a shift v2: a verified caller on behalf of a verified rep (2026-12-02, finding A3 for drops) ----------
-- Applied by supabase/drop-principal.sql (after coverage-principal.sql steps 1-2); tested by supabase/tests/run-db-tests.sh.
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
revoke all on function drop_request_v2(jsonb, text) from public, anon, authenticated, service_role;
grant execute on function drop_request_v2(jsonb, text) to anon;

-- ---------- answering a coverage request in SUNNY (2026-12-08) ----------
-- coverage-answers.sql (pasted on its own; its header has the why and the release order). The cover's yes/no and Alan's
-- approve, recorded on the row for a request the mini marks answerIn sunny. Only the mini moves shifts or sets a status.
create or replace function coverage_answer_v2(p jsonb, caller_secret text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  caller text; principal text; d jsonb; ans text; days jsonb := '[]'::jsonb; n int; x jsonb; i int; cov text;
  unavailable constant text := 'Answering in SUNNY isn''t available right now. Text a coordinator.';
  bad constant text := 'That answer did not come through right. Try again from SUNNY.';
begin
  -- who is answering (as coverage_request_v2): SUNNY, on behalf of a link it verified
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
  select data into d from coverage where id = p->>'id' for update;      -- one answer at a time per request; the mini's merge waits
  if d is null then return jsonb_build_object('ok', false, 'why', 'That request is not on the board any more.', 'code', 'gone'); end if;
  if coalesce(d->>'kind', 'coverage') = 'drop' then
    return jsonb_build_object('ok', false, 'why', 'That request can''t be answered here.', 'code', 'drop');
  end if;
  cov := btrim(coalesce(p->>'cover', ''));
  if cov = '' or lower(cov) <> lower(coalesce(d->>'cover', '')) then
    return jsonb_build_object('ok', false, 'why', 'That request was not sent to you.', 'code', 'not_yours');
  end if;
  if caller || ':' || principal = coalesce(d->>'principal', '') then     -- the link that asked can't answer for the cover
    return jsonb_build_object('ok', false, 'why', 'That request was not sent to you.', 'code', 'not_yours');
  end if;
  if d ? 'answer' then return jsonb_build_object('ok', false, 'why', 'You already answered this one.', 'code', 'answered'); end if;
  if coalesce(d->>'answerIn', '') <> 'sunny' then
    return jsonb_build_object('ok', false, 'why', 'That request is answered by text, not here.', 'code', 'not_sunny');
  end if;
  if coalesce(d->>'status', '') <> 'asking-cover' then
    return jsonb_build_object('ok', false, 'why', 'That request isn''t waiting on an answer any more.', 'code', 'closed');
  end if;
  n := case when jsonb_typeof(d->'slots') = 'array' then jsonb_array_length(d->'slots') else 0 end;
  if n < 1 then return jsonb_build_object('ok', false, 'why', bad, 'code', 'input'); end if;
  ans := coalesce(p->>'answer', '');
  if ans = 'days' then
    -- some of the shifts: their places in the request's own list, each once
    if jsonb_typeof(p->'days') is distinct from 'array' or jsonb_array_length(p->'days') not between 1 and n then
      return jsonb_build_object('ok', false, 'why', 'Pick the days you can work.', 'code', 'input');
    end if;
    for x in select value from jsonb_array_elements(p->'days') loop
      if jsonb_typeof(x) <> 'number' or x::text !~ '^\d{1,2}$' then return jsonb_build_object('ok', false, 'why', bad, 'code', 'input'); end if;
      i := x::text::int;
      if i >= n or days @> jsonb_build_array(i) then return jsonb_build_object('ok', false, 'why', bad, 'code', 'input'); end if;
      days := days || jsonb_build_array(i);
    end loop;
    select coalesce(jsonb_agg(v order by v::text::int), '[]'::jsonb) into days from jsonb_array_elements(days) v;
    if jsonb_array_length(days) = n then ans := 'yes'; end if;           -- every day picked is a plain yes
  elsif ans = 'yes' then
    select coalesce(jsonb_agg(g), '[]'::jsonb) into days from generate_series(0, n - 1) g;
  elsif ans <> 'no' then
    return jsonb_build_object('ok', false, 'why', bad, 'code', 'input');
  end if;
  perform set_config('board.actor', caller || ':coverage_answer_v2', true);
  update coverage set data = data || jsonb_build_object(
    'answer', jsonb_build_object('kind', ans, 'days', days, 'by', d->>'cover', 'principal', caller || ':' || principal, 'at', to_jsonb(now())),
    'updatedAt', to_jsonb(now()))
   where id = p->>'id';
  return jsonb_build_object('ok', true, 'id', p->>'id', 'answer', ans, 'days', days);
end $$;
-- Supabase's default privileges grant EXECUTE on a new function to anon, authenticated AND service_role: take all of it
-- back, then give it to anon only (SUNNY's key). The caller secret is checked inside; no table access comes with it.
revoke all on function coverage_answer_v2(jsonb, text) from public, anon, authenticated, service_role;
grant execute on function coverage_answer_v2(jsonb, text) to anon;

create or replace function coverage_decide_v2(p jsonb, caller_secret text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  caller text; principal text; d jsonb; st jsonb; who text; act text;
  unavailable constant text := 'Approving in SUNNY isn''t available right now. Reply approve in the Slack thread.';
  bad constant text := 'That did not come through right. Try again from SUNNY.';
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
  act := coalesce(p->>'action', '');
  if act not in ('approve', 'decline') then return jsonb_build_object('ok', false, 'why', bad, 'code', 'input'); end if;
  -- only the people the mini publishes as approvers (Alan's board spelling)
  who := btrim(coalesce(p->>'approver', ''));
  select data into st from settings where id = 'division';
  if who = '' or st is null or jsonb_typeof(st->'coverage'->'approvers') is distinct from 'array' or not (st->'coverage'->'approvers') ? who then
    return jsonb_build_object('ok', false, 'why', 'Only a coordinator can approve these.', 'code', 'not_approver');
  end if;
  select data into d from coverage where id = p->>'id' for update;
  if d is null then return jsonb_build_object('ok', false, 'why', 'That request is not on the board any more.', 'code', 'gone'); end if;
  if coalesce(d->>'kind', 'coverage') = 'drop' then
    return jsonb_build_object('ok', false, 'why', 'Drops are approved in Slack.', 'code', 'drop');
  end if;
  if caller || ':' || principal = coalesce(d->>'principal', '') then
    return jsonb_build_object('ok', false, 'why', 'Your own request doesn''t need your approve.', 'code', 'own');
  end if;
  if d ? 'decision' then return jsonb_build_object('ok', false, 'why', 'Already decided.', 'code', 'decided'); end if;
  if coalesce(d->>'answerIn', '') <> 'sunny' or coalesce(d->>'status', '') <> 'waiting-approval'
     or coalesce(d->'answer'->>'kind', '') not in ('yes', 'days') then
    return jsonb_build_object('ok', false, 'why', 'That request isn''t waiting on your approve.', 'code', 'closed');
  end if;
  perform set_config('board.actor', caller || ':coverage_decide_v2', true);
  update coverage set data = data || jsonb_build_object(
    'decision', jsonb_build_object('action', act, 'by', who, 'principal', caller || ':' || principal, 'at', to_jsonb(now())),
    'updatedAt', to_jsonb(now()))
   where id = p->>'id';
  return jsonb_build_object('ok', true, 'id', p->>'id', 'action', act);
end $$;
revoke all on function coverage_decide_v2(jsonb, text) from public, anon, authenticated, service_role;
grant execute on function coverage_decide_v2(jsonb, text) to anon;

-- ---------- asking the team in SUNNY: an open coverage ask, first yes wins (2026-12-17; supabase/coverage-open.sql) ----------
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

-- ---------- charge requests (private; Alan pastes supabase/charge-requests.sql on a live database) ----------
-- charge-requests:start
create extension if not exists pgcrypto;

-- The caller secret, as coverage_request_v2 stores it. Closed to every API role: only the
-- security-definer functions below (and postgres) read it. No policy, so a grant would still
-- return no rows. Create-if-missing: coverage-principal.sql uses this same table.
create table if not exists coverage_callers (
  name text primary key check (name ~ '^[a-z][a-z0-9-]{1,30}$'),
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table coverage_callers enable row level security;
revoke all on table coverage_callers from public, anon, authenticated, service_role;

create table if not exists charge_requests (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  requester_name text not null,
  principal text not null,
  scope text not null check (scope in ('standing', 'one-off')),
  style text not null check (style in ('Default', 'Full', 'Bonus', 'AfterBonus')),
  board_event_id text,
  status text not null default 'new' check (status in ('new', 'applied', 'refused', 'too-late')),
  why text,
  applied_at timestamptz,
  constraint charge_requests_principal check (principal ~ '^link:[0-9a-f]{64}$'),
  constraint charge_requests_name check (
    char_length(btrim(requester_name)) between 1 and 60
    and position('@' in requester_name) = 0
    and requester_name !~ '[0-9]{7}'
  ),
  constraint charge_requests_event check (
    (scope = 'standing' and board_event_id is null)
    or (
      scope = 'one-off'
      and board_event_id is not null
      and char_length(btrim(board_event_id)) between 1 and 200
      and position('@' in board_event_id) = 0
      and board_event_id !~ '[0-9]{7}'
    )
  )
);
alter table charge_requests enable row level security;
-- Supabase grants anon, authenticated and service_role every privilege on a new public table.
-- Take them all, then give the mini select and update only. No policy is added: service_role
-- bypasses row level security, and anon/authenticated are left with nothing.
revoke all on table charge_requests from public, anon, authenticated, service_role;
grant select, update on table charge_requests to service_role;

create index if not exists charge_requests_principal_idx on charge_requests (principal, created_at desc);
create index if not exists charge_requests_new_idx on charge_requests (created_at) where status = 'new';

-- Same touch as every other board table: a status write stamps updated_at. Null until then.
create or replace function touch_updated_at() returns trigger language plpgsql set search_path = public as $$
begin new.updated_at = now(); return new; end $$;
drop trigger if exists charge_requests_touch on charge_requests;
create trigger charge_requests_touch before update on charge_requests
  for each row execute function touch_updated_at();

-- SUNNY files one charge change. Returns the new id, or raises and writes nothing.
-- Rate limit is coverage_request's: at most 3 still-new rows for this principal, and at most 30
-- new rows in the last hour from everyone. Counted on created_at (these ids are uuids, not the
-- time-prefixed coverage ids). The lock is charge_request's own, taken only after the secret
-- checks out, so a call with no secret does not queue behind a real one.
create or replace function charge_request_v2(
  p_secret text,
  p_requester_name text,
  p_principal text,
  p_scope text,
  p_style text,
  p_board_event_id text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  caller text;
  v_name text;
  v_event text;
  n int;
  new_id uuid;
begin
  -- coverage_request_v2's check: at least 32 characters, and the sha256 is an active caller row.
  -- A short secret is never accepted, even if its hash is a row. 512 is the top: SUNNY's is 64 hex.
  if length(coalesce(p_secret, '')) between 32 and 512 then
    select c.name into caller from coverage_callers c
     where c.active and c.secret_hash = encode(sha256(convert_to(p_secret, 'UTF8')), 'hex');
  end if;
  if caller is null then
    raise exception 'Charge changes aren''t available right now. Text a coordinator.'
      using errcode = 'P0001', detail = 'caller';
  end if;
  if coalesce(p_principal, '') !~ '^link:[0-9a-f]{64}$' then
    raise exception 'Charge changes aren''t available right now. Text a coordinator.'
      using errcode = 'P0001', detail = 'principal';
  end if;

  v_name := btrim(coalesce(p_requester_name, ''));
  if v_name = '' or char_length(v_name) > 60 or position('@' in v_name) > 0 or v_name ~ '[0-9]{7}' then
    raise exception 'That request did not come through right. Try again from SUNNY.'
      using errcode = 'P0001', detail = 'input';
  end if;
  if coalesce(p_scope, '') not in ('standing', 'one-off')
     or coalesce(p_style, '') not in ('Default', 'Full', 'Bonus', 'AfterBonus') then
    raise exception 'That request did not come through right. Try again from SUNNY.'
      using errcode = 'P0001', detail = 'input';
  end if;
  v_event := nullif(btrim(coalesce(p_board_event_id, '')), '');
  if p_scope = 'standing' and v_event is not null then
    raise exception 'A standing change does not name a show.'
      using errcode = 'P0001', detail = 'input';
  end if;
  if p_scope = 'one-off' and (v_event is null or char_length(v_event) > 200
     or position('@' in v_event) > 0 or v_event ~ '[0-9]{7}') then
    raise exception 'Name the show for a one-off change.'
      using errcode = 'P0001', detail = 'input';
  end if;

  perform pg_advisory_xact_lock(hashtext('charge_request'));
  select count(*) into n from charge_requests where principal = p_principal and status = 'new';
  if n >= 3 then
    raise exception 'You already have 3 charge changes waiting. Let those finish first.'
      using errcode = 'P0001', detail = 'rate';
  end if;
  select count(*) into n from charge_requests where created_at > now() - interval '1 hour';
  if n >= 30 then
    raise exception 'Too many charge changes right now. Try again in an hour, or text a coordinator.'
      using errcode = 'P0001', detail = 'rate';
  end if;

  insert into charge_requests (requester_name, principal, scope, style, board_event_id)
  values (v_name, p_principal, p_scope, p_style, v_event)
  returning id into new_id;
  return new_id;
end $$;

-- That principal's own rows, newest first, at most 20. Same secret check. Does not return the
-- requester's name. A bad secret or a bad principal raises, so an empty list means "none yet".
create or replace function charge_request_status_v2(p_secret text, p_principal text)
returns table (
  id uuid,
  created_at timestamptz,
  scope text,
  style text,
  board_event_id text,
  status text,
  why text,
  applied_at timestamptz
)
language plpgsql security definer set search_path = public as $$
declare
  caller text;
begin
  if length(coalesce(p_secret, '')) between 32 and 512 then
    select c.name into caller from coverage_callers c
     where c.active and c.secret_hash = encode(sha256(convert_to(p_secret, 'UTF8')), 'hex');
  end if;
  if caller is null then
    raise exception 'Charge changes aren''t available right now. Text a coordinator.'
      using errcode = 'P0001', detail = 'caller';
  end if;
  if coalesce(p_principal, '') !~ '^link:[0-9a-f]{64}$' then
    raise exception 'Charge changes aren''t available right now. Text a coordinator.'
      using errcode = 'P0001', detail = 'principal';
  end if;
  return query
    select r.id, r.created_at, r.scope, r.style, r.board_event_id, r.status, r.why, r.applied_at
      from charge_requests r
     where r.principal = p_principal
     order by r.created_at desc, r.id desc
     limit 20;
end $$;

-- Default privileges also grant execute to authenticated and service_role. Take every grant,
-- then anon only (SUNNY's key). The secret is checked inside. The mini writes the table, not these.
revoke all on function charge_request_v2(text, text, text, text, text, text) from public, anon, authenticated, service_role;
grant execute on function charge_request_v2(text, text, text, text, text, text) to anon;
revoke all on function charge_request_status_v2(text, text) from public, anon, authenticated, service_role;
grant execute on function charge_request_status_v2(text, text) to anon;
-- charge-requests:end

-- ---------- realtime ----------
-- lets the page redraw the instant anyone saves (the shift-picking meeting depends on this)
do $$ begin
  begin execute 'alter publication supabase_realtime add table events';     exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table history';    exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table settings';   exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table never_work'; exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table overrides';  exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table event_contacts'; exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table sheet_syncs';    exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table kiosks';         exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table coverage';       exception when duplicate_object then null; end;
  begin execute 'alter publication supabase_realtime add table show_lookups';   exception when duplicate_object then null; end;
end $$;

-- ---------- first owner ----------
-- Replace the email, run once. Everyone else is added from the board's Division settings or the CLI.
insert into editors (email, role, name) values ('ahernandez@allinknifeguy.com', 'owner', 'Alan')
  on conflict (email) do update set role = 'owner';
