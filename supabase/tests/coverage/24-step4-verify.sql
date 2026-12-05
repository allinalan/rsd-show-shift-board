-- STEP 4: the new path, read back the way its readers read it.
-- The mini (rsd-shift-picking coverage.js -> board-api.mjs, service key): GET coverage?select=id,data&data->>status=in.(new)&order=id
select t.api('service_role', $q$select coalesce(jsonb_agg(jsonb_build_object('id', id) || data order by id), '[]'::jsonb) from coverage where data->>'status' in ('new')$q$) as mini \gset
select t.check('4 verify', 'the mini''s read (service key) returns the v2 rows with requester, cover, slots and via', ((:'mini'::jsonb)->>'ok')::boolean
  and exists (select 1 from jsonb_array_elements((:'mini'::jsonb)->'r') e where e->>'principal' like 'sunny:link:%' and e->>'via' = 'sunny'
              and e ? 'requester' and e ? 'cover' and jsonb_typeof(e->'slots') = 'array'));
select t.check('4 verify', 'the mini''s read also still returns the v1 rows (no principal) it has to finish', exists (select 1 from jsonb_array_elements((:'mini'::jsonb)->'r') e where not e ? 'principal' and e->>'via' = 'sunny'));
-- SUNNY's My shifts (anon): GET coverage?select=id,data,updated_at
select t.check('4 verify', 'SUNNY''s anon read of coverage works (coverage_read policy unchanged)',
  (t.api('anon', $q$select to_jsonb(count(*)) from (select id, data, updated_at from coverage) x$q$)->>'r')::int > 0);
-- the board page (anon or a signed-in editor): from('coverage').select('id,data').in('data->>status', COV_OPEN)
select t.check('4 verify', 'the board page''s open-asks read works for anon and for an editor',
  (t.api('anon', $q$select to_jsonb(count(*)) from coverage where data->>'status' in ('new','waiting-approval','asking-requester','asking-cover')$q$)->>'ok')::boolean
  and (t.api('authenticated', $q$select to_jsonb(count(*)) from coverage where data->>'status' in ('new','waiting-approval','asking-requester','asking-cover')$q$, '{"email":"coord@example.test"}')->>'ok')::boolean);
select t.check('4 verify', 'NOTE: the principal (sha256 of the rep''s link, never the link) is readable with the public key, like every coverage field',
  (t.api('anon', $q$select to_jsonb(count(*)) from coverage where data->>'principal' like 'sunny:link:%'$q$)->>'r')::int > 0);
select t.check('4 verify', 'anon v2 with no secret at step 4: refused', t.api('anon', t.v2(t.req('Casey Lin', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 1, 1, 0, 14)), t.link('Casey Lin')), null))->'r'->>'code' = 'caller');
select t.check('4 verify', 'compatibility: anon v1 still works at step 4 (until step 5)', t.okv(t.api('anon', t.v1(t.req('Taylor Brooks', 'Morgan Diaz', jsonb_build_array(t.slot('test-expo', 2, 1, 0, 14)))))));
