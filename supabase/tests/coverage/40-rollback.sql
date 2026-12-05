-- ROLLBACK, after step 5. Phase given by psql variable :phase (pause | disable | forward).
select :'phase' = 'pause' as is_pause, :'phase' = 'disable' as is_disable, :'phase' = 'forward' as is_forward \gset
\if :is_pause
select t.check('R pause', 'SUNNY''s caller inactive: v2 refuses SUNNY''s real secret (code caller), nothing written',
  t.api('anon', t.v2(t.req('Riley Park', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 4, 0, 0, 24)), t.link('Riley Park')), t.secret('sunny')))->'r'->>'code' = 'caller');
select t.check('R pause', 'the old anonymous v1 stays closed (no re-grant)', t.denied(t.api('anon', t.v1(t.req('Riley Park', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 4, 0, 0, 24)))))));
select t.check('R pause', 'the mini still reads and moves requests already on the board',
  (t.api('service_role', $q$select to_jsonb(count(*)) from coverage where data->>'status' in ('new')$q$)->>'ok')::boolean
  and (t.api('service_role', $q$select merge_doc('coverage', (select id from coverage where data->>'status' = 'new' order by id limit 1), '{"status":"waiting-approval"}'::jsonb, 'service:coverage')$q$)->>'ok')::boolean);
\endif
\if :is_disable
select t.check('R disable', 'v2 revoked: anon gets permission denied (PostgREST 401) even with the real secret',
  t.denied(t.api('anon', t.v2(t.req('Riley Park', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 4, 0, 0, 24)), t.link('Riley Park')), t.secret('sunny')))));
select t.check('R disable', 'the old anonymous v1 stays closed (no re-grant)', t.denied(t.api('anon', t.v1(t.req('Riley Park', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 4, 0, 0, 24)))))));
select t.check('R disable', 'no API role can execute either coverage function', not exists (select 1 from unnest(array['anon','authenticated']) r
  where has_function_privilege(r, 'coverage_request(jsonb)', 'EXECUTE') or has_function_privilege(r, 'coverage_request_v2(jsonb,text)', 'EXECUTE')));
select t.check('R disable', 'the mini still works on existing requests', (t.api('service_role', $q$select to_jsonb(count(*)) from coverage$q$)->>'ok')::boolean);
\endif
\if :is_forward
select t.check('R forward', 'roll forward (grant v2 to anon, caller active): SUNNY''s request goes through again',
  t.okv(t.api('anon', t.v2(t.req('Riley Park', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 4, 0, 0, 24)), t.link('Riley Park')), t.secret('sunny')))));
select t.check('R forward', 'and the old v1 is still closed', t.denied(t.api('anon', t.v1(t.req('Riley Park', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 4, 1, 0, 24)))))));
\endif
