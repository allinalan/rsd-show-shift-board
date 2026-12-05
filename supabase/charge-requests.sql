-- ---------- Charge changes from SUNNY (2026-12-05) ----------
-- A rep says, from SUNNY, how event charges should be taken: a standing choice, or one show.
-- The mini's Shift Cost job (rsd-shift-picking) reads the new rows and writes status, why and
-- applied_at. Nothing in this file applies a charge.
--
-- PRIVATE. The board's other tables are public-read with the published key. This one is not.
-- Row level security is on and there is no policy, and anon/authenticated have no table grant
-- (Supabase's default privileges would otherwise hand them every grant the moment the table
-- exists). The page, the CLI and realtime never see it. No phone, no e-mail, no rep number:
-- principal is the fingerprint SUNNY already computes for coverage, "link:" plus the sha256 hex
-- of that rep's private link.
--
-- Paste THIS file into the Supabase SQL editor once (the same statements are in schema.sql for a
-- rebuild). Safe to run again. Then, only if coverage_callers has no active sunny row yet:
--   insert into coverage_callers (name, secret_hash)
--   values ('sunny', '<sha256 hex of SUNNY_COVERAGE_SECRET>');
-- The secret itself never goes in this file, a log or a chat. Read back (expected: sunny | t | 64):
--   select name, active, length(secret_hash) from coverage_callers;
-- If coverage_request_v2's paste already stored that hash, do not insert another.
--
-- SUNNY calls with the anon key (the same key and the same SUNNY_COVERAGE_SECRET as coverage
-- request v2; sunny-bot PR #46). A success is the uuid. A refusal raises (PostgREST HTTP 400,
-- SQLSTATE P0001) and writes nothing. The body is safe to show a rep: it never contains the
-- secret. details is caller | principal | input | rate.
--   POST /rest/v1/rpc/charge_request_v2
--   {"p_secret","p_requester_name","p_principal","p_scope","p_style","p_board_event_id"}
--   POST /rest/v1/rpc/charge_request_status_v2
--   {"p_secret","p_principal"}  -> that principal's rows only, newest first, at most 20.
-- The mini uses the service role key on the table (select and update). It does not call these
-- functions. A patch of status, why and applied_at is enough; the touch trigger stamps updated_at.
--
-- The secret check is coverage_request_v2's (board PR #52), not coverage_request(jsonb) on main,
-- which takes no secret. Live project checked 2026-12-05: coverage_callers and coverage_request_v2
-- are not there yet, so this file creates the caller table if it is missing and does not replace
-- a hash already stored. sha256(bytea) is in pg_catalog on that project (Postgres 17), so the
-- check does not depend on pgcrypto's schema (extensions).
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
