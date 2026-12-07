// One kiosk day, written only if it still holds what was read (set_kiosk_day, 2026-12-06): the paste file, schema.sql,
// and (when Postgres is installed) the function against a throwaway cluster. No network. A missing local Postgres
// skips only the cluster, and says so; the text checks always run.
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const block = (s) => {
  const a = s.indexOf('-- kiosk-day:start');
  const b = s.indexOf('-- kiosk-day:end');
  return a >= 0 && b > a ? s.slice(a, b + '-- kiosk-day:end'.length) : '';
};

export async function kioskDayTests({ ok, REPO }) {
  const pasteFile = path.join(REPO, 'supabase/kiosk-day.sql');
  const paste = fs.existsSync(pasteFile) ? fs.readFileSync(pasteFile, 'utf8') : '';
  const schema = fs.readFileSync(path.join(REPO, 'supabase/schema.sql'), 'utf8');
  const got = block(paste);
  ok(got && got === block(schema), 'SQL: supabase/kiosk-day.sql (the one paste) is the same statements as schema.sql');
  const fn = (got.match(/create or replace function set_kiosk_day\([\s\S]*?end \$\$;/) || [''])[0];
  ok(/p_kiosk text, p_date text, p_seen jsonb, p_value jsonb, p_actor text default null/.test(fn)
    && /security definer set search_path = public/.test(fn),
    'SQL: set_kiosk_day(p_kiosk, p_date, p_seen, p_value, p_actor), security definer, pinned search_path');
  ok(/is_editor\(\) or auth\.role\(\) = 'service_role'/.test(fn) && /errcode = '42501'/.test(fn),
    'SQL: only an editor or the service key, as set_slot');
  ok(/from kiosks where id = p_kiosk for update/.test(fn) && /if cur <> p_seen then return jsonb_build_object\('ok', false, 'why', 'changed', 'now', cur\)/.test(fn),
    'SQL: the row is locked and the whole day must still be what was read, or nothing changes');
  ok(/jsonb_set\(data, array\['shifts', p_date\], nv\)/.test(fn) && !/merge_doc/.test(fn),
    'SQL: it writes that one day, never the whole shifts map');
  ok(/position\('\/' in rep\) > 0/.test(fn) && /elsif coalesce\(cur->>'rep', ''\) <> rep then nv := nv - 'notWorked'/.test(fn),
    'SQL: "didn\'t work" is one person\'s (not a split, empty or closed day), and a different person clears it');
  ok(/if p_actor is not null and auth\.role\(\) = 'service_role' then perform set_config\('board\.actor', p_actor, true\)/.test(fn),
    'SQL: only the service key names the changelog actor');
  ok(/revoke all on function set_kiosk_day\(text, text, jsonb, jsonb, text\) from public;/.test(got)
    && /revoke execute on function set_kiosk_day\(text, text, jsonb, jsonb, text\) from anon;/.test(got)
    && /grant execute on function set_kiosk_day\(text, text, jsonb, jsonb, text\) to authenticated, service_role;/.test(got),
    'SQL: anon cannot execute it; editors (authenticated) and the service role can');

  const sh = path.join(REPO, 'supabase/tests/kiosk-day.sh');
  let out = '';
  let code = 0;
  try {
    out = execFileSync('bash', [sh], { encoding: 'utf8' });
  } catch (e) {
    code = e.status;
    out = (e.stdout || '') + (e.stderr || '');
  }
  if (code === 2) ok(true, 'SQL cluster: skipped, no local Postgres (' + out.trim() + ')');
  else ok(code === 0 && /kiosk-day db test: passed/.test(out), 'SQL cluster: set_kiosk_day marks, takes off, moves and refuses (' + (code === 0 ? 'passed' : out.slice(-800)) + ')');
}
