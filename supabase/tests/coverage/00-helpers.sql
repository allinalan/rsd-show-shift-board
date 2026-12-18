-- Test helpers (superuser, schema t). Not part of any release. Every check lands in t.results; run-db-tests.sh fails on
-- any false. t.api(role, sql) runs one statement the way PostgREST does for that key: SET LOCAL ROLE <role>,
-- request.jwt.claims = {"role": <role>} (plus extra claims), the role's statement_timeout, and any error caught and
-- returned as {ok:false, state, msg} instead of aborting the script.
set check_function_bodies = off;   -- some helpers read tables that the release steps create later
create schema t authorization supabase_admin;
grant usage on schema t to public;
create table t.results (n serial primary key, step text not null, label text not null, ok boolean not null, detail text);
create table t.secrets (name text primary key, value text not null);   -- the test run's synthetic caller secrets
create function t.check(step text, label text, cond boolean, detail text default '') returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  insert into t.results (step, label, ok, detail) values (step, label, coalesce(cond, false), detail);
  raise notice '% [%] %', case when coalesce(cond, false) then 'PASS' else 'FAIL' end, step,
    label || case when coalesce(cond, false) or coalesce(detail, '') = '' then '' else ' -- ' || detail end;
  return coalesce(cond, false);
end $$;
create function t.secret(n text) returns text language sql security definer set search_path = pg_catalog as
  $$ select value from t.secrets where name = n $$;
create function t.api(r text, q text, extra jsonb default '{}'::jsonb) returns jsonb language plpgsql as $$
declare out jsonb;
begin
  begin
    perform set_config('request.jwt.claims', (jsonb_build_object('role', r) || coalesce(extra, '{}'::jsonb))::text, true);
    perform set_config('statement_timeout', case r when 'anon' then '3s' when 'authenticated' then '8s' else '0' end, true);
    perform set_config('role', r, true);
    execute q into out;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claims', '', true);
    return jsonb_build_object('ok', true, 'r', out);
  exception when others then
    return jsonb_build_object('ok', false, 'state', sqlstate, 'msg', sqlerrm);
  end;
end $$;
-- request builders (synthetic people only)
create function t.day(ahead int) returns text language sql stable as
  $$ select to_char((now() at time zone 'America/Phoenix')::date + ahead, 'YYYY-MM-DD') $$;
create function t.slot(ev text, booth int, shift int, d int, ahead int) returns jsonb language sql stable as
  $$ select jsonb_build_object('kind', 'show', 'event', ev, 'booth', booth, 'shift', shift, 'day', d, 'date', t.day(ahead), 'label', 'Test Expo') $$;
create function t.kslot(ev text, ahead int) returns jsonb language sql stable as
  $$ select jsonb_build_object('kind', 'kiosk', 'event', ev, 'date', t.day(ahead), 'label', 'Test Mall') $$;
create function t.link(who text) returns text language sql immutable as
  $$ select 'link:' || encode(sha256(convert_to('test-link-key-' || who, 'UTF8')), 'hex') $$;
create function t.req(requester text, cover text, slots jsonb, principal text default null) returns jsonb language sql stable as
  $$ select jsonb_strip_nulls(jsonb_build_object('requester', requester, 'cover', cover, 'slots', slots, 'principal', principal)) $$;
-- SUNNY's call, as lib/board.js sends it: POST /rest/v1/rpc/coverage_request_v2 {p: {...}, caller_secret} with the anon key
create function t.v2(p jsonb, secret text) returns text language sql immutable as
  $$ select format('select coverage_request_v2(%L::jsonb, %L)', p::text, secret) $$;
-- the old call (SUNNY before #46): POST /rest/v1/rpc/coverage_request {p: {...}} with the anon key
create function t.v1(p jsonb) returns text language sql immutable as
  $$ select format('select coverage_request(%L::jsonb)', p::text) $$;
create function t.okv(res jsonb) returns boolean language sql immutable as
  $$ select coalesce((res->>'ok')::boolean and (res->'r'->>'ok')::boolean, false) $$;
create function t.denied(res jsonb) returns boolean language sql immutable as
  $$ select res->>'ok' = 'false' and res->>'state' = '42501' $$;
create function t.why(res jsonb) returns text language sql immutable as
  $$ select coalesce(res->'r'->>'why', res->>'msg', '') $$;
create function t.n_cov() returns int language sql security definer set search_path = public as
  $$ select count(*)::int from public.coverage $$;
grant execute on all functions in schema t to public;
-- owner-side read-backs for assertions (superuser-owned, so they see past RLS and closed grants)
create function t.callers() returns jsonb language sql security definer set search_path = public as
  $$ select coalesce(jsonb_agg(to_jsonb(c) order by c.name), '[]'::jsonb) from public.coverage_callers c $$;
create function t.cov(i text) returns jsonb language sql security definer set search_path = public as
  $$ select data from public.coverage where id = i $$;
create function t.last_actor(i text) returns text language sql security definer set search_path = public as
  $$ select actor from public.changelog where tbl = 'coverage' and doc_id = i order by id desc limit 1 $$;
grant execute on all functions in schema t to public;
-- stand-ins for Alan's / the mini's own writes between checks (superuser-owned; tests only)
create function t.set_caller(n text, on_ boolean) returns void language sql security definer set search_path = public as
  $$ update public.coverage_callers set active = on_ where name = n $$;
create function t.add_caller(n text, secret text, on_ boolean) returns void language sql security definer set search_path = public as
  $$ insert into public.coverage_callers (name, secret_hash, active) values (n, encode(sha256(convert_to(secret, 'UTF8')), 'hex'), on_) $$;
create function t.del_caller(n text) returns void language sql security definer set search_path = public as
  $$ delete from public.coverage_callers where name = n $$;
create function t.set_cov_on(on_ boolean) returns void language sql security definer set search_path = public as
  $$ update public.settings set data = jsonb_set(data, '{coverage,on}', to_jsonb(on_)) where id = 'division' $$;
-- fill the "30 new in an hour" window with finished (status done) rows, so only the hourly cap is in play
create function t.fill_hour_to(n int) returns int language plpgsql security definer set search_path = public as $$
declare have int; i int := 0;
begin
  select count(*) into have from public.coverage c where c.id > 'cv-' || to_char((now() - interval '1 hour') at time zone 'America/Phoenix', 'YYYYMMDD-HH24MI');
  while have + i < n loop
    i := i + 1;
    insert into public.coverage (id, data) values ('cv-' || to_char(now() at time zone 'America/Phoenix', 'YYYYMMDD-HH24MI') || '-fill' || lpad(i::text, 2, '0'),
      jsonb_build_object('requester', 'Filler Rep', 'cover', 'Filler Cover', 'slots', '[]'::jsonb, 'status', 'done', 'via', 'test'));
  end loop;
  return have + i;
end $$;
create function t.clear_fillers() returns void language sql security definer set search_path = public as
  $$ delete from public.coverage where data->>'via' = 'test' $$;
-- end every open request (status done), so a concurrency case starts from a clean board
create function t.close_all() returns void language sql security definer set search_path = public as
  $$ update public.coverage set data = data || '{"status":"done"}'::jsonb where data->>'status' in ('new','waiting-approval','asking-requester','asking-cover') $$;
grant execute on all functions in schema t to public;
-- the live-vs-mirror catalog comparison: every difference between two fingerprints (fingerprint.sql), ACLs as sets,
-- keys starting with "_" ignored
create function t.fp_diff(a jsonb, b jsonb, path text default '') returns table (at text, live jsonb, mirror jsonb)
language plpgsql immutable as $$
declare k text;
begin
  if jsonb_typeof(a) = 'object' and jsonb_typeof(b) = 'object' then
    for k in select x from (select jsonb_object_keys(a) x union select jsonb_object_keys(b)) s where x not like '\_%' order by x loop
      if not a ? k then at := path || '.' || k; live := null; mirror := b->k; return next;
      elsif not b ? k then at := path || '.' || k; live := a->k; mirror := null; return next;
      else return query select * from t.fp_diff(a->k, b->k, path || '.' || k);
      end if;
    end loop;
  elsif path like '%.acl' and jsonb_typeof(a) = 'array' and jsonb_typeof(b) = 'array' then
    if (select jsonb_agg(v order by v::text) from jsonb_array_elements(a) v) is distinct from (select jsonb_agg(v order by v::text) from jsonb_array_elements(b) v) then
      at := path; live := a; mirror := b; return next;
    end if;
  elsif a is distinct from b then
    at := path; live := a; mirror := b; return next;
  end if;
end $$;
grant execute on all functions in schema t to public;
-- a clean starting point for one concurrency case: no open request, nothing inside the hourly window (rows made by
-- earlier cases are closed and their ids moved to the year 2000, which is all the hourly cap looks at)
create function t.reset_window() returns void language sql security definer set search_path = public as $$
  delete from public.coverage where data->>'via' = 'test';
  update public.coverage set data = data || '{"status":"done"}'::jsonb where data->>'status' in ('new','waiting-approval','asking-requester','asking-cover');
  update public.coverage set id = 'cv-20000101-0000-' || substr(md5(id), 1, 10) where id > 'cv-2001';
$$;
create function t.n_open_slot(ev text, booth int, shift int, d int) returns int language sql security definer set search_path = public as
  $$ select count(*)::int from public.coverage where data->>'status' in ('new','waiting-approval','asking-requester','asking-cover')
       and data->'slots' @> jsonb_build_array(jsonb_build_object('kind','show','event',ev,'booth',booth,'shift',shift,'day',d)) $$;
create function t.n_open_rep(rep text) returns int language sql security definer set search_path = public as
  $$ select count(*)::int from public.coverage where data->>'requester' = rep and data->>'status' in ('new','waiting-approval','asking-requester','asking-cover') $$;
create function t.n_hour() returns int language sql security definer set search_path = public as
  $$ select count(*)::int from public.coverage where id > 'cv-' || to_char((now() - interval '1 hour') at time zone 'America/Phoenix', 'YYYYMMDD-HH24MI') $$;
grant execute on all functions in schema t to public;
-- ---------- drops (finding A3 for drops, 2026-12-02: drop-principal.sql) ----------
-- SUNNY's call, as lib/board.js recordRequest sends it: POST /rest/v1/rpc/drop_request_v2 {p: {requester, slots, principal}, caller_secret}
create function t.dreq(requester text, slots jsonb, principal text default null) returns jsonb language sql stable as
  $$ select jsonb_strip_nulls(jsonb_build_object('requester', requester, 'slots', slots, 'principal', principal)) $$;
create function t.dv2(p jsonb, secret text) returns text language sql immutable as
  $$ select format('select drop_request_v2(%L::jsonb, %L)', p::text, secret) $$;
-- the old call (Drop Shift as #53/#48 shipped it): POST /rest/v1/rpc/drop_request {p: {...}} with the anon key
create function t.dv1(p jsonb) returns text language sql immutable as
  $$ select format('select drop_request(%L::jsonb)', p::text) $$;
-- the mini's own switch (settings/division.coverage.drop, published from rsd-shift-picking data/coverage-config.json)
create function t.set_drop_on(on_ boolean) returns void language sql security definer set search_path = public as
  $$ update public.settings set data = jsonb_set(data, '{coverage,drop}', to_jsonb(on_)) where id = 'division' $$;
grant execute on all functions in schema t to public;
-- ---------- answering in SUNNY (2026-12-08: coverage-answers.sql) ----------
-- SUNNY's calls, as lib/board.js recordRequest sends them: POST /rest/v1/rpc/coverage_answer_v2 {p: {id, cover, principal,
-- answer, days}, caller_secret} and POST /rest/v1/rpc/coverage_decide_v2 {p: {id, approver, principal, action}, caller_secret}
create function t.ans(id text, cover text, answer text, principal text, days jsonb default null) returns jsonb language sql immutable as
  $$ select jsonb_strip_nulls(jsonb_build_object('id', id, 'cover', cover, 'answer', answer, 'principal', principal, 'days', days)) $$;
create function t.av2(p jsonb, secret text) returns text language sql immutable as
  $$ select format('select coverage_answer_v2(%L::jsonb, %L)', p::text, secret) $$;
create function t.dec(id text, approver text, action text, principal text) returns jsonb language sql immutable as
  $$ select jsonb_build_object('id', id, 'approver', approver, 'action', action, 'principal', principal) $$;
create function t.cv2(p jsonb, secret text) returns text language sql immutable as
  $$ select format('select coverage_decide_v2(%L::jsonb, %L)', p::text, secret) $$;
create function t.code(res jsonb) returns text language sql immutable as
  $$ select coalesce(res->'r'->>'code', '') $$;
-- the mini's own publish of who may approve (settings/division.coverage.approvers)
create function t.set_approvers(a jsonb) returns void language sql security definer set search_path = public as
  $$ update public.settings set data = jsonb_set(data, '{coverage,approvers}', a) where id = 'division' $$;
create function t.unset_approvers() returns void language sql security definer set search_path = public as
  $$ update public.settings set data = data #- '{coverage,approvers}' where id = 'division' $$;
grant execute on all functions in schema t to public;
create function t.open_ask(req text, cov text) returns text language sql security definer set search_path = public as
  $$ select id from public.coverage where data->>'requester' = req and data->>'cover' = cov and data->>'status' = 'asking-cover' order by id desc limit 1 $$;
grant execute on all functions in schema t to public;
-- ---------- asking the team in SUNNY (2026-12-17: coverage-open.sql) ----------
-- SUNNY's calls, as lib/board.js recordRequest sends them: POST /rest/v1/rpc/coverage_open_v1 {p: {requester, slots,
-- offered, principal}, caller_secret} and POST /rest/v1/rpc/coverage_take_v1 {p: {id, taker, principal}, caller_secret}
create function t.oreq(requester text, slots jsonb, offered jsonb, principal text default null) returns jsonb language sql immutable as
  $$ select jsonb_strip_nulls(jsonb_build_object('requester', requester, 'slots', slots, 'offered', offered, 'principal', principal)) $$;
create function t.ov1(p jsonb, secret text) returns text language sql immutable as
  $$ select format('select coverage_open_v1(%L::jsonb, %L)', p::text, secret) $$;
create function t.take(id text, taker text, principal text) returns jsonb language sql immutable as
  $$ select jsonb_build_object('id', id, 'taker', taker, 'principal', principal) $$;
create function t.tk1(p jsonb, secret text) returns text language sql immutable as
  $$ select format('select coverage_take_v1(%L::jsonb, %L)', p::text, secret) $$;
-- the mini's own switch (settings/division.coverage.open, published from rsd-shift-picking data/coverage-config.json)
create function t.set_open_on(on_ boolean) returns void language sql security definer set search_path = public as
  $$ update public.settings set data = jsonb_set(data, '{coverage,open}', to_jsonb(on_)) where id = 'division' $$;
create function t.n_open_asks(rep text) returns int language sql security definer set search_path = public as
  $$ select count(*)::int from public.coverage where data->>'requester' = rep and data->>'open' = 'true'
       and data->>'status' in ('new','waiting-approval','asking-requester','asking-cover') $$;
grant execute on all functions in schema t to public;
