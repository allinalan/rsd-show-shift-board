// Charge changes from SUNNY: the paste file, schema.sql, and (when Postgres is installed) the
// functions against a throwaway cluster. No network. A missing local Postgres skips only the
// cluster, and says so; the text checks always run.
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const block = (s) => {
  const a = s.indexOf('-- charge-requests:start');
  const b = s.indexOf('-- charge-requests:end');
  return a >= 0 && b > a ? s.slice(a, b + '-- charge-requests:end'.length) : '';
};

export async function chargeRequestTests({ ok, REPO }) {
  const paste = fs.readFileSync(path.join(REPO, 'supabase/charge-requests.sql'), 'utf8');
  const schema = fs.readFileSync(path.join(REPO, 'supabase/schema.sql'), 'utf8');
  const got = block(paste);
  ok(got && got === block(schema), 'SQL: supabase/charge-requests.sql (Alan\'s one paste) is the same statements as schema.sql');
  ok(/create table if not exists charge_requests \(/.test(got)
    && /id uuid primary key default gen_random_uuid\(\)/.test(got)
    && /requester_name text not null/.test(got)
    && /principal text not null/.test(got)
    && /scope text not null check \(scope in \('standing', 'one-off'\)\)/.test(got)
    && /style text not null check \(style in \('Default', 'Full', 'Bonus', 'AfterBonus'\)\)/.test(got)
    && /status text not null default 'new' check \(status in \('new', 'applied', 'refused', 'too-late'\)\)/.test(got)
    && /why text/.test(got) && /applied_at timestamptz/.test(got),
    'SQL: charge_requests has the contract columns, checks and defaults');
  ok(/alter table charge_requests enable row level security/.test(got)
    && /alter table coverage_callers enable row level security/.test(got)
    && !/create policy[\s\S]*charge_requests/.test(got)
    && !/create policy[\s\S]*coverage_callers/.test(got),
    'SQL: both tables have row level security and no policy');
  ok(/revoke all on table charge_requests from public, anon, authenticated, service_role/.test(got)
    && /grant select, update on table charge_requests to service_role/.test(got)
    && !/grant (select|insert|update|all)[^;]*charge_requests to (anon|authenticated|public)/.test(got)
    && /revoke all on table coverage_callers from public, anon, authenticated, service_role/.test(got),
    'SQL: anon and authenticated have no table grant; the service role can select and update only');
  const v2 = (got.match(/create or replace function charge_request_v2\([\s\S]*?end \$\$;/) || [''])[0];
  const st = (got.match(/create or replace function charge_request_status_v2\([\s\S]*?end \$\$;/) || [''])[0];
  ok(/p_secret text/.test(v2) && /p_requester_name text/.test(v2) && /p_principal text/.test(v2)
    && /p_scope text/.test(v2) && /p_style text/.test(v2) && /p_board_event_id text default null/.test(v2)
    && /returns uuid/.test(v2) && /security definer set search_path = public/.test(v2),
    'SQL: charge_request_v2 has the contract arguments and returns uuid, security definer');
  ok(/length\(coalesce\(p_secret, ''\)\) between 32 and 512/.test(v2)
    && /c\.active and c\.secret_hash = encode\(sha256\(convert_to\(p_secret, 'UTF8'\)\), 'hex'\)/.test(v2)
    && /length\(coalesce\(p_secret, ''\)\) between 32 and 512/.test(st)
    && /c\.active and c\.secret_hash = encode\(sha256\(convert_to\(p_secret, 'UTF8'\)\), 'hex'\)/.test(st),
    'SQL: both functions check the secret the way coverage_request_v2 does (32+ characters, sha256 of an active caller)');
  ok(/'\^link:\[0-9a-f\]\{64\}\$'/.test(v2) && /'\^link:\[0-9a-f\]\{64\}\$'/.test(st),
    'SQL: principal is link:<sha256 hex>, the fingerprint SUNNY already sends');
  ok(/n >= 3/.test(v2) && /status = 'new'/.test(v2) && /n >= 30/.test(v2) && /interval '1 hour'/.test(v2)
    && /hashtext\('charge_request'\)/.test(v2),
    'SQL: the rate limit is coverage\'s (3 still open for this principal, 30 in the last hour)');
  ok(/returns table \(/.test(st) && /limit 20/.test(st) && /order by r\.created_at desc, r\.id desc/.test(st)
    && /where r\.principal = p_principal/.test(st) && !/requester_name/.test(st),
    'SQL: status returns that principal\'s rows only, newest first, 20, and not the name');
  ok(/revoke all on function charge_request_v2\(text, text, text, text, text, text\) from public, anon, authenticated, service_role/.test(got)
    && /grant execute on function charge_request_v2\(text, text, text, text, text, text\) to anon;/.test(got)
    && /revoke all on function charge_request_status_v2\(text, text\) from public, anon, authenticated, service_role/.test(got)
    && /grant execute on function charge_request_status_v2\(text, text\) to anon;/.test(got)
    && !/grant execute on function charge_request_v2[\s\S]*to anon, authenticated/.test(got),
    'SQL: anon alone can execute; authenticated and the service role cannot');
  const pub = (schema.match(/-- ---------- realtime ----------[\s\S]*?end \$\$;/) || [''])[0];
  ok(pub && !/charge_requests/.test(pub) && !/coverage_callers/.test(pub),
    'SQL: realtime does not publish the charge table or the caller secrets');
  const page = fs.readFileSync(path.join(REPO, 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(REPO, 'sw.js'), 'utf8');
  const cli = fs.readFileSync(path.join(REPO, 'scripts/board.mjs'), 'utf8');
  ok(!/charge_request/.test(page) && !/charge_request/.test(sw) && !/charge_requests/.test(cli),
    'the page, the service worker and the CLI do not read charge_requests');

  const sh = path.join(REPO, 'supabase/tests/charge-requests.sh');
  let out = '';
  let code = 0;
  try {
    out = execFileSync('bash', [sh], { encoding: 'utf8' });
  } catch (e) {
    code = e.status;
    out = (e.stdout || '') + (e.stderr || '');
  }
  if (code === 2) ok(true, 'SQL cluster: skipped, no local Postgres (' + out.trim() + ')');
  else ok(code === 0 && /charge-requests db test: passed/.test(out), 'SQL cluster: secret, privacy, cap and status (' + (code === 0 ? 'passed' : out.slice(-500)) + ')');
}
