-- STEP 2 applied: Alan's caller row, made from the secret's SHA-256 computed OUTSIDE the database (shasum -a 256, as the
-- runbook says), inserted as postgres. Only the hash is in the database.
select t.check('2 credential', 'exactly one caller row, named sunny, active', (select jsonb_array_length(t.callers()) = 1
  and t.callers()->0->>'name' = 'sunny' and (t.callers()->0->>'active')::boolean));
select t.check('2 credential', 'the stored value is the SHA-256 of the secret (shell shasum == database sha256)',
  t.callers()->0->>'secret_hash' = encode(sha256(convert_to(t.secret('sunny'), 'UTF8')), 'hex'));
select t.check('2 credential', 'the secret itself is stored nowhere in the caller table', position(t.secret('sunny') in t.callers()::text) = 0);
select t.check('2 credential', 'anon SELECT coverage_callers: permission denied', t.denied(t.api('anon', 'select to_jsonb(count(*)) from coverage_callers')));
select t.check('2 credential', 'anon INSERT coverage_callers: permission denied',
  t.denied(t.api('anon', $q$insert into coverage_callers (name, secret_hash) values ('evil', repeat('0', 64)) returning to_jsonb(name)$q$)));
select t.check('2 credential', 'anon UPDATE coverage_callers: permission denied', t.denied(t.api('anon', $q$with u as (update coverage_callers set active = true returning 1) select to_jsonb(count(*)) from u$q$)));
select t.check('2 credential', 'anon DELETE coverage_callers: permission denied', t.denied(t.api('anon', $q$with d as (delete from coverage_callers returning 1) select to_jsonb(count(*)) from d$q$)));
select t.check('2 credential', 'authenticated (editor) SELECT coverage_callers: permission denied',
  t.denied(t.api('authenticated', 'select to_jsonb(count(*)) from coverage_callers', '{"email":"owner@example.test"}')));
select t.check('2 credential', 'authenticated (editor) INSERT coverage_callers: permission denied',
  t.denied(t.api('authenticated', $q$insert into coverage_callers (name, secret_hash) values ('evil', repeat('0', 64)) returning to_jsonb(name)$q$, '{"email":"owner@example.test"}')));
select t.check('2 credential', 'service_role SELECT coverage_callers: permission denied (only the owner touches it)',
  t.denied(t.api('service_role', 'select to_jsonb(count(*)) from coverage_callers')));
select t.check('2 credential', 'merge_doc cannot reach the caller table (not in its table list)',
  (t.api('service_role', $q$select merge_doc('coverage_callers', 'x', '{}'::jsonb)$q$)->>'msg') like 'unknown table%');
select t.check('2 credential', 'compatibility: the old SUNNY (anon, v1) still works at step 2',
  t.okv(t.api('anon', t.v1(t.req('Casey Lin', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 0, 1, 0, 14)))))));
select t.check('2 credential', 'anon v2 with no secret at step 2: refused (code caller)',
  t.api('anon', t.v2(t.req('Casey Lin', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 1, 0, 14)), t.link('Casey Lin')), null))->'r'->>'code' = 'caller');
