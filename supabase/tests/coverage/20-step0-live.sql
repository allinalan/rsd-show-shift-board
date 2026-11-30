-- STEP 0: the live state before any A3 change. Session user: authenticator (PostgREST's login).
-- The finding, reproduced: the public key files a request in ANY rep's name through coverage_request(p).
select t.check('0 live', 'anon may EXECUTE coverage_request(jsonb) (live grant)', has_function_privilege('anon', 'coverage_request(jsonb)', 'EXECUTE'));
select t.check('0 live', 'FINDING reproduced: anon files a request in another rep''s name through v1, no proof of who asked',
  t.okv(t.api('anon', t.v1(t.req('Jordan Reyes', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 0, 0, 1, 14)))))));
select t.check('0 live', 'coverage_request_v2 does not exist yet', to_regprocedure('coverage_request_v2(jsonb,text)') is null);
select t.check('0 live', 'coverage_callers does not exist yet', to_regclass('public.coverage_callers') is null);
