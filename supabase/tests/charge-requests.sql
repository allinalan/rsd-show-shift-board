-- Behavioral checks for supabase/charge-requests.sql. The shell starts a throwaway cluster,
-- applies the paste twice, and inserts the sunny caller row before the second apply.
-- A fake secret only. Nothing here is a real rep.

\set ON_ERROR_STOP on

-- The second apply must have left the caller row in place.
do $$
begin
  if not exists (
    select 1 from coverage_callers
     where name = 'sunny' and active
       and secret_hash = encode(sha256(convert_to('charge-test-secret-0123456789abcdef', 'UTF8')), 'hex')
  ) then
    raise exception 'sunny caller row missing after re-applying the paste';
  end if;
end $$;

-- A short secret whose hash is stored, and a paused caller, still must not get in.
insert into coverage_callers (name, secret_hash, active) values
  ('short', encode(sha256(convert_to('0123456789012345678901234567890', 'UTF8')), 'hex'), true),
  ('paused', encode(sha256(convert_to('paused-secret-paused-secret-paused', 'UTF8')), 'hex'), false);

create or replace function charge_test_fail(p_sql text, p_detail text) returns void
language plpgsql as $$
declare d text; n int; n2 int;
begin
  select count(*) into n from charge_requests;
  begin
    execute p_sql;
    raise exception 'call succeeded' using errcode = 'P0002';
  exception when others then
    if sqlstate = 'P0002' then
      raise exception 'expected detail % but the call succeeded: %', p_detail, p_sql;
    end if;
    get stacked diagnostics d = pg_exception_detail;
    if sqlstate <> 'P0001' or d is distinct from p_detail then
      raise exception 'expected P0001/% got %/% (%) for %', p_detail, sqlstate, d, sqlerrm, p_sql;
    end if;
    if sqlerrm like '%charge-test-secret%' or sqlerrm like '%0123456789012345678901234567890%'
       or coalesce(d, '') like '%charge-test-secret%' then
      raise exception 'the secret came back in the error';
    end if;
  end;
  select count(*) into n2 from charge_requests;
  if n2 <> n then raise exception 'a refusal wrote a row: %', p_sql; end if;
end $$;

select charge_test_fail(
  $$select charge_request_v2('nope-nope-nope-nope-nope-nope-no', 'Ada', 'link:' || repeat('a', 64), 'standing', 'Default', null)$$,
  'caller');
select charge_test_fail(
  $$select charge_request_v2(null, 'Ada', 'link:' || repeat('a', 64), 'standing', 'Default', null)$$,
  'caller');
select charge_test_fail(
  $$select charge_request_v2('0123456789012345678901234567890', 'Ada', 'link:' || repeat('a', 64), 'standing', 'Default', null)$$,
  'caller');
select charge_test_fail(
  $$select charge_request_v2('paused-secret-paused-secret-paused', 'Ada', 'link:' || repeat('a', 64), 'standing', 'Default', null)$$,
  'caller');
select charge_test_fail(
  $$select charge_request_v2('charge-test-secret-0123456789abcdef', 'Ada', 'sunny:link:' || repeat('a', 64), 'standing', 'Default', null)$$,
  'principal');
select charge_test_fail(
  $$select charge_request_v2('charge-test-secret-0123456789abcdef', 'Ada', 'link:' || repeat('A', 64), 'standing', 'Default', null)$$,
  'principal');
select charge_test_fail(
  $$select charge_request_v2('charge-test-secret-0123456789abcdef', 'has@sign', 'link:' || repeat('a', 64), 'standing', 'Default', null)$$,
  'input');
select charge_test_fail(
  $$select charge_request_v2('charge-test-secret-0123456789abcdef', 'Room 1234567', 'link:' || repeat('a', 64), 'standing', 'Default', null)$$,
  'input');
select charge_test_fail(
  $$select charge_request_v2('charge-test-secret-0123456789abcdef', '   ', 'link:' || repeat('a', 64), 'standing', 'Default', null)$$,
  'input');
select charge_test_fail(
  $$select charge_request_v2('charge-test-secret-0123456789abcdef', 'Ada', 'link:' || repeat('a', 64), 'weekly', 'Default', null)$$,
  'input');
select charge_test_fail(
  $$select charge_request_v2('charge-test-secret-0123456789abcdef', 'Ada', 'link:' || repeat('a', 64), 'standing', 'full', null)$$,
  'input');
select charge_test_fail(
  $$select charge_request_v2('charge-test-secret-0123456789abcdef', 'Ada', 'link:' || repeat('a', 64), 'standing', 'Default', '2027-sample-show')$$,
  'input');
select charge_test_fail(
  $$select charge_request_v2('charge-test-secret-0123456789abcdef', 'Ada', 'link:' || repeat('a', 64), 'one-off', 'Bonus', null)$$,
  'input');
select charge_test_fail(
  $$select charge_request_v2('charge-test-secret-0123456789abcdef', 'Ada', 'link:' || repeat('a', 64), 'one-off', 'Bonus', '   ')$$,
  'input');

-- Closed table: no policy, no grant for the published key, hashes not readable by the service key.
do $$
declare r record;
begin
  for r in
    select c.relname, c.relrowsecurity, c.relforcerowsecurity
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relname in ('charge_requests', 'coverage_callers')
  loop
    if r.relrowsecurity is not true then raise exception '% row level security is off', r.relname; end if;
  end loop;
  if (select count(*) from pg_policies where schemaname = 'public' and tablename in ('charge_requests', 'coverage_callers')) <> 0 then
    raise exception 'a policy exists on the private tables';
  end if;
  if exists (select 1 from pg_publication_rel pr join pg_class c on c.oid = pr.prrelid where c.relname = 'charge_requests') then
    raise exception 'charge_requests is in a publication';
  end if;
  if has_table_privilege('anon', 'public.charge_requests', 'select')
     or has_table_privilege('anon', 'public.charge_requests', 'insert')
     or has_table_privilege('anon', 'public.charge_requests', 'update')
     or has_table_privilege('authenticated', 'public.charge_requests', 'select')
     or has_table_privilege('authenticated', 'public.charge_requests', 'insert')
     or has_table_privilege('public', 'public.charge_requests', 'select') then
    raise exception 'anon or authenticated can touch charge_requests';
  end if;
  if not has_table_privilege('service_role', 'public.charge_requests', 'select')
     or not has_table_privilege('service_role', 'public.charge_requests', 'update') then
    raise exception 'the service role cannot read and update charge_requests';
  end if;
  if has_table_privilege('service_role', 'public.charge_requests', 'insert')
     or has_table_privilege('service_role', 'public.charge_requests', 'delete') then
    raise exception 'the service role can insert or delete charge_requests';
  end if;
  if has_table_privilege('anon', 'public.coverage_callers', 'select')
     or has_table_privilege('service_role', 'public.coverage_callers', 'select')
     or has_table_privilege('authenticated', 'public.coverage_callers', 'select') then
    raise exception 'an API role can read coverage_callers';
  end if;
  if not has_function_privilege('anon', 'public.charge_request_v2(text,text,text,text,text,text)', 'execute')
     or not has_function_privilege('anon', 'public.charge_request_status_v2(text,text)', 'execute') then
    raise exception 'anon cannot call the functions';
  end if;
  if has_function_privilege('authenticated', 'public.charge_request_v2(text,text,text,text,text,text)', 'execute')
     or has_function_privilege('service_role', 'public.charge_request_v2(text,text,text,text,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.charge_request_status_v2(text,text)', 'execute')
     or has_function_privilege('service_role', 'public.charge_request_status_v2(text,text)', 'execute')
     or has_function_privilege('public', 'public.charge_request_v2(text,text,text,text,text,text)', 'execute')
     or has_function_privilege('public', 'public.charge_request_status_v2(text,text)', 'execute') then
    raise exception 'someone besides anon can execute a charge function';
  end if;
  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'charge_request_v2' and p.prosecdef
       and 'search_path=public' = any(p.proconfig)
       and pg_get_function_result(p.oid) = 'uuid'
  ) then raise exception 'charge_request_v2 is not security definer uuid with search_path public'; end if;
  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'charge_request_status_v2' and p.prosecdef
       and 'search_path=public' = any(p.proconfig)
       and position('order by r.created_at desc' in pg_get_functiondef(p.oid)) > 0
  ) then raise exception 'status function is missing its security definer, search_path, or newest-first order'; end if;
end $$;

-- anon, the key SUNNY uses, can file one. A signed-in role and the service role cannot.
do $$
declare i uuid;
begin
  perform set_config('role', 'anon', true);
  select charge_request_v2('charge-test-secret-0123456789abcdef', '  Ada  ', 'link:' || repeat('a', 64), 'standing', 'Default', null) into i;
  if i is null then raise exception 'anon call returned null'; end if;
end $$;

do $$
declare i uuid;
begin
  if (select requester_name from charge_requests where principal = 'link:' || repeat('a', 64)) <> 'Ada' then
    raise exception 'the stored name was not trimmed to the roster spelling';
  end if;
  if (select scope from charge_requests where principal = 'link:' || repeat('a', 64)) <> 'standing'
     or (select board_event_id from charge_requests where principal = 'link:' || repeat('a', 64)) is not null
     or (select status from charge_requests where principal = 'link:' || repeat('a', 64)) <> 'new'
     or (select why from charge_requests where principal = 'link:' || repeat('a', 64)) is not null
     or (select applied_at from charge_requests where principal = 'link:' || repeat('a', 64)) is not null
     or (select updated_at from charge_requests where principal = 'link:' || repeat('a', 64)) is not null then
    raise exception 'a new standing row did not land as new, with no show, why, applied_at or updated_at';
  end if;
  if (select principal from charge_requests where requester_name = 'Ada') <> 'link:' || repeat('a', 64) then
    raise exception 'principal was rewritten (it must stay link:<sha256>, with no caller prefix)';
  end if;
  perform set_config('role', 'authenticated', true);
  begin
    select charge_request_v2('charge-test-secret-0123456789abcdef', 'Ada', 'link:' || repeat('b', 64), 'standing', 'Full', null) into i;
    raise exception 'authenticated executed v2' using errcode = 'P0002';
  exception when insufficient_privilege then null;
  end;
  perform set_config('role', 'service_role', true);
  begin
    perform charge_request_status_v2('charge-test-secret-0123456789abcdef', 'link:' || repeat('a', 64));
    raise exception 'service_role executed status' using errcode = 'P0002';
  exception when insufficient_privilege then null;
  end;
end $$;

-- Even with a select grant, row level security returns nothing. Then the grant goes back.
grant select on charge_requests to anon;
do $$
declare n int;
begin
  perform set_config('role', 'anon', true);
  select count(*) into n from charge_requests;
  if n <> 0 then raise exception 'anon read % charge rows through row level security', n; end if;
end $$;
revoke select on charge_requests from anon;

do $$
begin
  perform set_config('role', 'anon', true);
  begin
    perform 1 from charge_requests limit 1;
    raise exception 'anon select succeeded' using errcode = 'P0002';
  exception when insufficient_privilege then null;
  end;
end $$;

-- Status is that principal only, and it does not carry the name.
do $$
declare n int; cols text;
begin
  perform set_config('role', 'anon', true);
  select count(*) into n from charge_request_status_v2('charge-test-secret-0123456789abcdef', 'link:' || repeat('b', 64));
  if n <> 0 then raise exception 'another principal saw % rows', n; end if;
  select count(*) into n from charge_request_status_v2('charge-test-secret-0123456789abcdef', 'link:' || repeat('a', 64));
  if n <> 1 then raise exception 'own status returned %', n; end if;
end $$;

create temp table charge_status_shape as
  select * from charge_request_status_v2('charge-test-secret-0123456789abcdef', 'link:' || repeat('a', 64)) limit 0;
do $$
declare cols text;
begin
  select string_agg(attname, ',' order by attnum) into cols
    from pg_attribute
   where attrelid = 'charge_status_shape'::regclass and attnum > 0 and not attisdropped;
  if cols <> 'id,created_at,scope,style,board_event_id,status,why,applied_at' then
    raise exception 'status columns are %', cols;
  end if;
end $$;

-- One show, and each style. A name that looks like SQL is stored as a name.
select charge_request_v2('charge-test-secret-0123456789abcdef', 'Ada', 'link:' || repeat('a', 64), 'one-off', 'Bonus', '2027-sample-show');
do $$
begin
  if not exists (
    select 1 from charge_requests
     where principal = 'link:' || repeat('a', 64) and scope = 'one-off' and style = 'Bonus'
       and board_event_id = '2027-sample-show' and status = 'new'
  ) then raise exception 'one-off row did not keep the show id'; end if;
end $$;
select charge_request_v2('charge-test-secret-0123456789abcdef', 'Ada''; drop table charge_requests;--', 'link:' || repeat('c', 64), 'standing', 'AfterBonus', null);
do $$
begin
  if to_regclass('public.charge_requests') is null then raise exception 'the table was dropped'; end if;
  if not exists (select 1 from charge_requests where principal = 'link:' || repeat('c', 64) and style = 'AfterBonus') then
    raise exception 'AfterBonus was not stored';
  end if;
end $$;

-- Three still-new is the cap. The service role marks one applied (and the touch stamps updated_at);
-- the next one then goes in. A fourth while three are new does not.
do $$
declare i int; u uuid; p text := 'link:' || repeat('d', 64); d text;
begin
  for i in 1..3 loop
    u := charge_request_v2('charge-test-secret-0123456789abcdef', 'Ada', p, 'standing', 'Full', null);
    if u is null then raise exception 'open-cap insert returned null'; end if;
  end loop;
  begin
    perform charge_request_v2('charge-test-secret-0123456789abcdef', 'Ada', p, 'standing', 'Full', null);
    raise exception 'fourth succeeded' using errcode = 'P0002';
  exception when others then
    if sqlstate = 'P0002' then raise exception 'a fourth open charge was accepted'; end if;
    get stacked diagnostics d = pg_exception_detail;
    if sqlstate <> 'P0001' or d <> 'rate' then raise exception 'cap raised %/%', sqlstate, d; end if;
  end;
end $$;

do $$
declare i uuid; p text := 'link:' || repeat('d', 64);
begin
  select r.id into i from charge_requests r where r.principal = p and r.status = 'new' order by r.created_at limit 1;
  perform set_config('role', 'service_role', true);
  update charge_requests
     set status = 'applied', why = 'on the next run', applied_at = now()
   where id = i;
  if not found then raise exception 'service_role update matched nothing'; end if;
end $$;

do $$
declare p text := 'link:' || repeat('d', 64);
begin
  if not exists (
    select 1 from charge_requests
     where principal = p and status = 'applied' and why = 'on the next run'
       and applied_at is not null and updated_at is not null
  ) then raise exception 'applied row is missing why, applied_at or updated_at'; end if;
  if (select count(*) from charge_requests where principal = p and status = 'new') <> 2 then
    raise exception 'marking one applied did not leave the other two new';
  end if;
end $$;

select charge_request_v2('charge-test-secret-0123456789abcdef', 'Ada', 'link:' || repeat('d', 64), 'standing', 'Full', null);

do $$
begin
  perform set_config('role', 'service_role', true);
  begin
    insert into charge_requests (requester_name, principal, scope, style)
    values ('Ada', 'link:' || repeat('e', 64), 'standing', 'Default');
    raise exception 'service insert succeeded' using errcode = 'P0002';
  exception when insufficient_privilege then null;
  end;
end $$;

-- The table itself refuses a phone or a standing row that names a show, even for the owner.
do $$
begin
  begin
    insert into charge_requests (requester_name, principal, scope, style)
    values ('1234567', 'link:' || repeat('e', 64), 'standing', 'Default');
    raise exception 'phone stored' using errcode = 'P0002';
  exception when check_violation then null;
  end;
  begin
    insert into charge_requests (requester_name, principal, scope, style, board_event_id)
    values ('Ada', 'link:' || repeat('e', 64), 'standing', 'Default', '2027-sample-show');
    raise exception 'standing row stored a show' using errcode = 'P0002';
  exception when check_violation then null;
  end;
  if exists (select 1 from charge_requests where principal = 'link:' || repeat('e', 64)) then
    raise exception 'a refused owner insert left a row';
  end if;
end $$;

-- Thirty in the last hour, from everyone, stops the next one. Rows older than an hour do not.
update charge_requests set created_at = now() - interval '2 hours';
insert into charge_requests (requester_name, principal, scope, style, status, created_at)
select 'Ada', 'link:' || repeat('e', 64), 'standing', 'Default', 'applied', now()
from generate_series(1, 30);

select charge_test_fail(
  $$select charge_request_v2('charge-test-secret-0123456789abcdef', 'Ada', 'link:' || repeat('9', 64), 'standing', 'Default', null)$$,
  'rate');

update charge_requests set created_at = now() - interval '2 hours' where principal = 'link:' || repeat('e', 64);
select charge_request_v2('charge-test-secret-0123456789abcdef', 'Ada', 'link:' || repeat('9', 64), 'standing', 'Default', null);

-- Newest 20 only, and only that principal's. Order is the function's order by.
insert into charge_requests (requester_name, principal, scope, style, status, created_at)
select 'Ada', 'link:' || repeat('f', 64), 'standing', 'Bonus', 'applied',
       timestamptz '2026-01-01' + (g || ' minutes')::interval
from generate_series(0, 20) g;

do $$
declare n int; mx timestamptz; mn timestamptz; p text := 'link:' || repeat('f', 64);
begin
  perform set_config('role', 'anon', true);
  select count(*), max(created_at), min(created_at) into n, mx, mn
    from charge_request_status_v2('charge-test-secret-0123456789abcdef', p);
  if n <> 20 then raise exception 'status returned % rows', n; end if;
  if mx <> timestamptz '2026-01-01' + interval '20 minutes'
     or mn <> timestamptz '2026-01-01' + interval '1 minute' then
    raise exception 'status window is % .. %', mn, mx;
  end if;
  if exists (
    select 1 from charge_request_status_v2('charge-test-secret-0123456789abcdef', p) s
     where s.created_at = timestamptz '2026-01-01'
  ) then raise exception 'the oldest row was not dropped from the 20'; end if;
end $$;

-- No request row holds the secret.
do $$
begin
  if exists (
    select 1 from charge_requests
     where requester_name like '%charge-test-secret%'
        or principal like '%charge-test-secret%'
        or coalesce(why, '') like '%charge-test-secret%'
        or coalesce(board_event_id, '') like '%charge-test-secret%'
  ) then raise exception 'the secret was stored on a charge row'; end if;
end $$;
