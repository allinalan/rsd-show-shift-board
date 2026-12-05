-- STEP 3: SUNNY (sunny-bot #46) calls v2 exactly as lib/board.js does: anon key, {p: {requester, cover, slots,
-- principal: "link:<sha256 of the rep's link>"}, caller_secret}. Every refusal must write nothing.
\set S 'sunny'
-- ---------- the valid request ----------
select t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 0, 14)), t.link('Avery Stone')), t.secret(:'S'))) as res \gset
select t.check('3 sunny', 'valid request from SUNNY: ok with an id', t.okv(:'res'::jsonb), :'res');
select (:'res'::jsonb)->'r'->>'id' as vid \gset
select t.check('3 sunny', 'row: requester, cover, status new', t.cov(:'vid')->>'requester' = 'Avery Stone' and t.cov(:'vid')->>'cover' = 'Morgan Diaz' and t.cov(:'vid')->>'status' = 'new');
select t.check('3 sunny', 'row: via = sunny (the caller''s name; the mini copies it as before)', t.cov(:'vid')->>'via' = 'sunny');
select t.check('3 sunny', 'row: principal = sunny:link:<the verified link''s sha256>', t.cov(:'vid')->>'principal' = 'sunny:' || t.link('Avery Stone'));
select t.check('3 sunny', 'row: the slot is normalised as v1 does (booth/shift/day as numbers, date, label)',
  t.cov(:'vid')->'slots' = jsonb_build_array(jsonb_build_object('kind','show','event','test-expo','booth',1,'shift',0,'day',0,'date',t.day(14),'label','Test Expo')));
select t.check('3 sunny', 'changelog actor = sunny:coverage_request_v2', t.last_actor(:'vid') = 'sunny:coverage_request_v2');
select t.check('3 sunny', 'a kiosk day request also goes through', t.okv(t.api('anon', t.v2(t.req('Drew Ellis', 'Quinn Hale', jsonb_build_array(t.kslot('2026-test-mall', 20)), t.link('Drew Ellis')), t.secret(:'S')))));

-- ---------- caller credential: missing / wrong / revoked ----------
select t.n_cov() as n0 \gset
select t.check('3 caller', 'no caller_secret (null): refused, code caller', t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), t.link('Avery Stone')), null))->'r'->>'code' = 'caller');
select t.check('3 caller', 'empty caller_secret: refused', t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), t.link('Avery Stone')), ''))->'r'->>'code' = 'caller');
select t.check('3 caller', 'a wrong 64-hex secret: refused', t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), t.link('Avery Stone')), encode(sha256('guess'::bytea), 'hex')))->'r'->>'code' = 'caller');
select t.check('3 caller', 'the secret plus a newline: refused', t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), t.link('Avery Stone')), t.secret(:'S') || E'\n'))->'r'->>'code' = 'caller');
select t.check('3 caller', 'the secret in upper case: refused', t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), t.link('Avery Stone')), upper(t.secret(:'S'))))->'r'->>'code' = 'caller');
select t.check('3 caller', 'the stored HASH sent as the secret: refused (knowing the hash is not enough)', t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), t.link('Avery Stone')), t.callers()->0->>'secret_hash'))->'r'->>'code' = 'caller');
select t.add_caller('shorty', 'short-secret', true);
select t.check('3 caller', 'a caller whose secret is under 32 characters: refused even though its hash is an active row', t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), t.link('Avery Stone')), 'short-secret'))->'r'->>'code' = 'caller');
select t.del_caller('shorty');
select t.add_caller('old-sunny', repeat('b', 64), false);
select t.check('3 caller', 'a revoked (inactive) second caller: refused', t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), t.link('Avery Stone')), repeat('b', 64)))->'r'->>'code' = 'caller');
select t.set_caller(:'S', false);
select t.check('3 caller', 'SUNNY''s caller set inactive: SUNNY''s own secret is refused', t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), t.link('Avery Stone')), t.secret(:'S')))->'r'->>'code' = 'caller');
select t.set_caller(:'S', true);
select t.check('3 caller', 'every refusal above wrote nothing (coverage row count unchanged)', t.n_cov() = :n0);
select t.check('3 caller', 'authenticated (signed-in board user) with the right secret: permission denied (not its door)',
  t.denied(t.api('authenticated', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), t.link('Avery Stone')), t.secret(:'S')), '{"email":"coord@example.test"}')));

-- ---------- the rep's verified link (principal) ----------
select t.n_cov() as n1 \gset
select t.check('3 principal', 'no principal: refused, code principal', t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14))), t.secret(:'S')))->'r'->>'code' = 'principal');
select t.check('3 principal', 'empty principal: refused', t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), ''), t.secret(:'S')))->'r'->>'code' = 'principal');
select t.check('3 principal', 'link: + 63 hex: refused', t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), left(t.link('Avery Stone'), 68)), t.secret(:'S')))->'r'->>'code' = 'principal');
select t.check('3 principal', 'upper-case hex: refused', t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), 'link:' || upper(substr(t.link('Avery Stone'), 6))), t.secret(:'S')))->'r'->>'code' = 'principal');
select t.check('3 principal', 'already prefixed (sunny:link:...): refused', t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), 'sunny:' || t.link('Avery Stone')), t.secret(:'S')))->'r'->>'code' = 'principal');
select t.check('3 principal', 'trailing space: refused', t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), t.link('Avery Stone') || ' '), t.secret(:'S')))->'r'->>'code' = 'principal');
select t.check('3 principal', 'a principal that is not a string (object): refused',
  t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14))) || jsonb_build_object('principal', jsonb_build_object('h', 1)), t.secret(:'S')))->'r'->>'code' = 'principal');
select t.check('3 principal', 'p not an object (an array): refused before anything else', t.api('anon', format('select coverage_request_v2(%L::jsonb, %L)', '[1]', t.secret(:'S')))->'r'->>'ok' = 'false');
select t.check('3 principal', 'every principal refusal wrote nothing', t.n_cov() = :n1);
-- another rep's identity: the database cannot see links; SUNNY refuses this before the board (403 not_their_own,
-- sunny-bot test-coverage). If a caller holding the secret sends it anyway, the row records WHOSE link asked.
select t.api('anon', t.v2(t.req('Riley Park', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 0, 0, 0, 14)), t.link('Jordan Reyes')), t.secret(:'S'))) as res2 \gset
select t.check('3 principal', 'LIMITATION (by design): with the caller secret, a request naming Riley on Jordan''s link is recorded; the DB trusts the caller for link-to-rep',
  t.okv(:'res2'::jsonb), :'res2');
select t.check('3 principal', '... and the row names the link that asked (sunny:link of Jordan), so it is attributable', t.cov((:'res2'::jsonb)->'r'->>'id')->>'principal' = 'sunny:' || t.link('Jordan Reyes'));

-- ---------- every v1 rule still holds on v2 ----------
select t.n_cov() as n2 \gset
select t.set_cov_on(false);
select t.check('3 rules', 'coverage switched off: refused', t.why(t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), t.link('Avery Stone')), t.secret(:'S')))) like 'Request coverage is switched off%');
select t.set_cov_on(true);
select t.check('3 rules', 'requester not allowed to ask: refused', t.why(t.api('anon', t.v2(t.req('Morgan Diaz', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), t.link('Morgan Diaz')), t.secret(:'S')))) like 'Request coverage is not open to you yet%');
select t.check('3 rules', 'cover not on the roster: refused', t.why(t.api('anon', t.v2(t.req('Avery Stone', 'Nobody Here', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), t.link('Avery Stone')), t.secret(:'S')))) = 'That person is not on the team roster.');
select t.check('3 rules', 'covering yourself: refused', t.why(t.api('anon', t.v2(t.req('Avery Stone', 'Avery Stone', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), t.link('Avery Stone')), t.secret(:'S')))) = 'Pick someone other than yourself.');
select t.check('3 rules', 'no shifts: refused', t.why(t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', '[]'::jsonb, t.link('Avery Stone')), t.secret(:'S')))) = 'Pick between 1 and 8 shifts.');
select t.check('3 rules', 'nine shifts: refused', t.why(t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', (select jsonb_agg(t.slot('test-expo', 5, 0, g, 30)) from generate_series(0, 8) g), t.link('Avery Stone')), t.secret(:'S')))) = 'Pick between 1 and 8 shifts.');
select t.check('3 rules', 'a shift today: refused', t.why(t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 0)), t.link('Avery Stone')), t.secret(:'S')))) like 'One of those shifts is today%');
select t.check('3 rules', 'a shift in the past: refused', t.why(t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, -3)), t.link('Avery Stone')), t.secret(:'S')))) like 'One of those shifts is today%');
select t.check('3 rules', 'a malformed date: refused', t.why(t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14) || '{"date":"next friday"}'), t.link('Avery Stone')), t.secret(:'S')))) like 'That request did not come through%');
select t.check('3 rules', 'the same shift twice in one request: refused', t.why(t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14), t.slot('test-expo', 1, 0, 1, 14)), t.link('Avery Stone')), t.secret(:'S')))) = 'The same shift is in there twice.');
select t.check('3 rules', 'a shift that already has an open request (made through the OLD v1 at step 0): refused', t.why(t.api('anon', t.v2(t.req('Jordan Reyes', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 0, 0, 1, 14)), t.link('Jordan Reyes')), t.secret(:'S')))) like 'One of those shifts already has a coverage request waiting%');
select t.check('3 rules', 'an unknown slot kind: refused', t.why(t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14) || '{"kind":"party"}'), t.link('Avery Stone')), t.secret(:'S')))) like 'That request did not come through%');
select t.check('3 rules', 'a three-digit booth: refused', t.why(t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 123, 0, 1, 14)), t.link('Avery Stone')), t.secret(:'S')))) like 'That request did not come through%');
select t.check('3 rules', 'an event name over 100 characters: refused', t.why(t.api('anon', t.v2(t.req('Avery Stone', 'Morgan Diaz', jsonb_build_array(t.slot(repeat('e', 101), 1, 0, 1, 14)), t.link('Avery Stone')), t.secret(:'S')))) like 'That request did not come through%');
select t.check('3 rules', 'a requester name over 60 characters: refused', t.api('anon', t.v2(t.req(repeat('A', 61), 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 0, 1, 14)), t.link('Avery Stone')), t.secret(:'S')))->'r'->>'ok' = 'false');
select t.check('3 rules', 'all the rule refusals wrote nothing', t.n_cov() = :n2);
-- the 3-open cap: Avery has 2 open (step 1's v1 request and the valid v2 one); a third is fine, a fourth is refused
select t.check('3 cap', 'third open request for one rep: ok', t.okv(t.api('anon', t.v2(t.req('Avery Stone', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 1, 1, 0, 21)), t.link('Avery Stone')), t.secret(:'S')))));
select t.check('3 cap', 'fourth open request for one rep: refused (3 waiting), across v1 and v2 rows', t.why(t.api('anon', t.v2(t.req('Avery Stone', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 1, 1, 1, 21)), t.link('Avery Stone')), t.secret(:'S')))) like 'You already have 3 requests waiting%');
-- the hourly cap: 30 new rows in the last hour (all reps) stops the next one
select t.fill_hour_to(30);
select t.check('3 cap', '30 new in the last hour: the next request is refused', t.why(t.api('anon', t.v2(t.req('Taylor Brooks', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 2, 0, 0, 22)), t.link('Taylor Brooks')), t.secret(:'S')))) like 'Too many requests right now%');
select t.clear_fillers();
select t.check('3 cap', 'below the hourly cap again: the same request goes through', t.okv(t.api('anon', t.v2(t.req('Taylor Brooks', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 2, 0, 0, 22)), t.link('Taylor Brooks')), t.secret(:'S')))));

-- ---------- anonymous calls at this step ----------
select t.check('3 anon', 'anon v2 with no secret: refused', t.api('anon', t.v2(t.req('Skyler West', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 2, 0, 1, 22)), t.link('Skyler West')), null))->'r'->>'code' = 'caller');
select t.check('3 anon', 'compatibility: the old SUNNY (anon, v1) still works until step 5', t.okv(t.api('anon', t.v1(t.req('Skyler West', 'Quinn Hale', jsonb_build_array(t.slot('test-expo', 2, 0, 1, 22)))))));
