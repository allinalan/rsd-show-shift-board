-- STEP 1 applied (supabase/coverage-principal.sql, as postgres): v2 + the caller table; v1 untouched.
select t.check('1 v2 created', 'coverage_request_v2(jsonb,text) exists, SECURITY DEFINER, owned by postgres, search_path pinned',
  (select prosecdef and proowner::regrole::text = 'postgres' and proconfig = array['search_path=public'] from pg_proc where oid = to_regprocedure('coverage_request_v2(jsonb,text)')));
select t.check('1 v2 created', 'v2 EXECUTE: anon yes', has_function_privilege('anon', 'coverage_request_v2(jsonb,text)', 'EXECUTE'));
select t.check('1 v2 created', 'v2 EXECUTE: authenticated NO (Supabase default privileges taken back)', not has_function_privilege('authenticated', 'coverage_request_v2(jsonb,text)', 'EXECUTE'));
select t.check('1 v2 created', 'v2 EXECUTE: service_role NO', not has_function_privilege('service_role', 'coverage_request_v2(jsonb,text)', 'EXECUTE'));
select t.check('1 v2 created', 'v2 EXECUTE: PUBLIC NO', not exists (select 1 from pg_proc p, aclexplode(p.proacl) a where p.oid = to_regprocedure('coverage_request_v2(jsonb,text)') and a.grantee = 0));
select t.check('1 v2 created', 'coverage_callers: RLS on, no policy', (select relrowsecurity from pg_class where oid = 'public.coverage_callers'::regclass)
  and not exists (select 1 from pg_policies where tablename = 'coverage_callers'));
select t.check('1 v2 created', 'coverage_callers: no table privilege for anon, authenticated or service_role',
  not exists (select 1 from unnest(array['anon','authenticated','service_role']) r, unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) pr
              where has_table_privilege(r, 'public.coverage_callers', pr)));
select t.check('1 v2 created', 'compatibility: the old SUNNY (anon, v1) still records a request until step 5',
  t.okv(t.api('anon', t.v1(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 0, 1, 1, 14)))))));
-- no caller row yet: v2 refuses everything, records nothing
select t.n_cov() as n_before \gset
select t.check('1 v2 created', 'anon v2 with no caller configured: refused (code caller), nothing written',
  (select t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 0, 14)), t.link('Avery Stone')), repeat('a', 64)))->'r'->>'code') = 'caller'
  and t.n_cov() = :n_before);
select t.check('1 v2 created', 'authenticated (a signed-in board user) cannot call v2: permission denied',
  t.denied(t.api('authenticated', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 0, 14)), t.link('Avery Stone')), repeat('a', 64)), '{"email":"coord@example.test"}')));
