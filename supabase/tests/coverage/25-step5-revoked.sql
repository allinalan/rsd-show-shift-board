-- STEP 5 applied (supabase/coverage-revoke-anon.sql, as postgres): the old anonymous write is gone.
select t.check('5 revoked', 'anon calling coverage_request(p) (the old SUNNY): permission denied (42501; PostgREST answers 401)',
  t.denied(t.api('anon', t.v1(t.req('Casey Lin', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 3, 0, 0, 23)))))));
select t.check('5 revoked', 'authenticated calling coverage_request(p): permission denied',
  t.denied(t.api('authenticated', t.v1(t.req('Casey Lin', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 3, 0, 0, 23)))), '{"email":"coord@example.test"}')));
select t.check('5 revoked', 'SUNNY on v2 still works after the revoke', t.okv(t.api('anon', t.v2(t.req('Casey Lin', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 3, 0, 0, 23)), t.link('Casey Lin')), t.secret('sunny')))));
select t.check('5 revoked', 'anon v2 without the secret: still refused', t.api('anon', t.v2(t.req('Casey Lin', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 3, 0, 1, 23)), t.link('Casey Lin')), null))->'r'->>'code' = 'caller');
select t.check('5 revoked', 'anon cannot write coverage directly either (RLS write policy is editors only)',
  t.api('anon', $q$insert into coverage (id, data) values ('cv-forged', '{"requester":"Casey Lin","status":"new"}') returning to_jsonb(id)$q$)->>'state' = '42501');
select t.check('5 revoked', 'anon cannot reach coverage through merge_doc (not an editor)',
  t.denied(t.api('anon', $q$select merge_doc('coverage', 'cv-forged', '{"requester":"Casey Lin","status":"new"}'::jsonb)$q$)));
