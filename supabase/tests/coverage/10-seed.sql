-- Synthetic board data (invented people, example.test addresses). Run AS postgres on the mirror. Never on a live project.
insert into editors (email, role, name) values
  ('owner@example.test', 'owner', 'Test Owner'), ('coord@example.test', 'coordinator', 'Test Coordinator');
insert into settings (id, data) values ('division', jsonb_build_object(
  'roster', jsonb_build_array('Avery Stone', 'Jordan Reyes', 'Casey Lin', 'Riley Park', 'Morgan Diaz', 'Quinn Hale',
                              'Taylor Brooks', 'Skyler West', 'Drew Ellis', 'Jamie Fox'),
  'coverage', jsonb_build_object('on', true,
    'requesters', jsonb_build_array('Avery Stone', 'Jordan Reyes', 'Casey Lin', 'Riley Park', 'Taylor Brooks', 'Skyler West', 'Drew Ellis', 'Jamie Fox'),
    'covers', jsonb_build_array('Morgan Diaz', 'Quinn Hale', 'Avery Stone', 'Jordan Reyes'),
    'cutoff', '17:30', 'updatedAt', '2026-11-30T00:00:00Z')));
-- one show two weekends out with two booths, two shifts, two days; the mini moves a slot here after both YES
insert into events (id, data) values ('test-expo', jsonb_build_object('name', 'Test Expo', 'year', 2026, 'status', 'Booked',
  'booths', jsonb_build_array(
    jsonb_build_object('name', 'A', 'days', jsonb_build_array(t.day(14), t.day(15)), 'shifts', jsonb_build_array(
      jsonb_build_object('time', '10-2', 'slots', jsonb_build_array(jsonb_build_object('rep', 'Avery Stone', 'ft', '[]'::jsonb), jsonb_build_object('rep', 'Jordan Reyes', 'ft', '[]'::jsonb))),
      jsonb_build_object('time', '2-6', 'slots', jsonb_build_array(jsonb_build_object('rep', 'Casey Lin', 'ft', '[]'::jsonb), jsonb_build_object('rep', 'Riley Park', 'ft', '[]'::jsonb))))),
    jsonb_build_object('name', 'B', 'days', jsonb_build_array(t.day(14), t.day(15)), 'shifts', jsonb_build_array(
      jsonb_build_object('time', '10-2', 'slots', jsonb_build_array(jsonb_build_object('rep', 'Taylor Brooks', 'ft', '[]'::jsonb), jsonb_build_object('rep', 'Skyler West', 'ft', '[]'::jsonb)))))
  )));
insert into kiosks (id, data) values ('2026-test-mall', jsonb_build_object('name', 'Test Mall', 'status', 'Booked',
  'shifts', jsonb_build_object(t.day(20), 'Drew Ellis', t.day(21), 'Jamie Fox')));
