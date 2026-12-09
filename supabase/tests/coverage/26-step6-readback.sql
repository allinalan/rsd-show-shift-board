-- STEP 6: read back the effective grants for every API role and prove the old path fails.
\pset footer off
select r as role,
       has_function_privilege(r, 'coverage_request(jsonb)', 'EXECUTE') as v1_execute,
       has_function_privilege(r, 'coverage_request_v2(jsonb,text)', 'EXECUTE') as v2_execute,
       has_table_privilege(r, 'coverage_callers', 'SELECT') as callers_select,
       has_table_privilege(r, 'coverage_callers', 'INSERT,UPDATE,DELETE') as callers_write
  from unnest(array['anon', 'authenticated', 'service_role', 'authenticator', 'postgres']) r;
select t.check('6 read-back', 'v1: anon NO, authenticated NO', not has_function_privilege('anon', 'coverage_request(jsonb)', 'EXECUTE') and not has_function_privilege('authenticated', 'coverage_request(jsonb)', 'EXECUTE'));
select t.check('6 read-back', 'v1: service_role and postgres keep it (not an API door; the mini never calls it)', has_function_privilege('service_role', 'coverage_request(jsonb)', 'EXECUTE') and has_function_privilege('postgres', 'coverage_request(jsonb)', 'EXECUTE'));
select t.check('6 read-back', 'v2: anon YES, authenticated NO, service_role NO', has_function_privilege('anon', 'coverage_request_v2(jsonb,text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'coverage_request_v2(jsonb,text)', 'EXECUTE') and not has_function_privilege('service_role', 'coverage_request_v2(jsonb,text)', 'EXECUTE'));
select t.check('6 read-back', 'authenticator (PostgREST''s login) has neither by itself (NOINHERIT)', not has_function_privilege('authenticator', 'coverage_request(jsonb)', 'EXECUTE')
  and not has_function_privilege('authenticator', 'coverage_request_v2(jsonb,text)', 'EXECUTE'));
select t.check('6 read-back', 'coverage_callers: no privilege for anon, authenticated, service_role, authenticator',
  not exists (select 1 from unnest(array['anon','authenticated','service_role','authenticator']) r, unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE']) pr where has_table_privilege(r, 'coverage_callers', pr)));
select t.check('6 read-back', 'routine_privileges (the PR''s read-back query) shows exactly: v1 postgres+service_role, v2 anon+postgres',
  (select jsonb_agg(routine_name || ':' || grantee order by routine_name, grantee) from information_schema.routine_privileges where routine_name like 'coverage_request%')
  = '["coverage_request:postgres", "coverage_request:service_role", "coverage_request_v2:anon", "coverage_request_v2:postgres"]'::jsonb,
  (select jsonb_agg(routine_name || ':' || grantee order by routine_name, grantee) from information_schema.routine_privileges where routine_name like 'coverage_request%')::text);
select t.check('6 read-back', 'the old path fails: anon v1 is denied', t.denied(t.api('anon', t.v1(t.req('Jordan Reyes', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 3, 1, 0, 23)))))));
