-- Supabase platform roles, as read from the live projects' pg_roles / pg_auth_members (read-only catalog query,
-- 2026-11-30, portfolio hardening Stage 2.5). For a DISPOSABLE local cluster only: run as the cluster superuser.
-- Idempotent. Mirrors: postgres is NOT a superuser (it has CREATEDB, CREATEROLE, REPLICATION, BYPASSRLS and owns the
-- database); anon / authenticated / service_role are NOLOGIN roles that authenticator (PostgREST's login) switches to.
-- Not mirrored: supautils + safeupdate (authenticator's session_preload_libraries; not installed locally), the storage,
-- realtime and etl admin roles, and passwords (none of these roles get one here; the local cluster trusts its socket).
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'postgres') then
    create role postgres login nosuperuser inherit createdb createrole replication bypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin inherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin inherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin inherit bypassrls; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then create role authenticator login noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then create role supabase_auth_admin nologin noinherit createrole; end if;
  if not exists (select 1 from pg_roles where rolname = 'dashboard_user') then create role dashboard_user nologin inherit createdb createrole replication; end if;
  if not exists (select 1 from pg_roles where rolname = 'supabase_privileged_role') then create role supabase_privileged_role nologin inherit; end if;
end $$;
alter role postgres set search_path = "\$user", public, extensions;
alter role anon set statement_timeout = '3s';
alter role authenticated set statement_timeout = '8s';
alter role authenticator set statement_timeout = '8s';
alter role authenticator set lock_timeout = '8s';
-- memberships as live: authenticator may SET ROLE to the three API roles but does not inherit them;
-- postgres administers and inherits them.
grant anon, authenticated, service_role to authenticator with inherit false, set true;
grant anon, authenticated, service_role, authenticator to postgres with admin true, inherit true, set true;
grant supabase_privileged_role to postgres;
