-- catalog-only fingerprint (no application rows): run identically on the live project (read-only) and on the local mirror
select jsonb_build_object(
 'tables', (select jsonb_object_agg(c.relname, jsonb_build_object(
    'owner', c.relowner::regrole::text, 'rls', c.relrowsecurity, 'force', c.relforcerowsecurity, 'acl', c.relacl::text[],
    'cols', md5(coalesce((select jsonb_agg(jsonb_build_object('n',a.attname,'t',format_type(a.atttypid,a.atttypmod),'nn',a.attnotnull,'def',pg_get_expr(d.adbin,d.adrelid),'acl',a.attacl::text[]) order by a.attnum) from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped)::text,'')),
    'cons', md5(coalesce((select jsonb_agg(jsonb_build_object('n',conname,'def',pg_get_constraintdef(oid)) order by conname) from pg_constraint where conrelid=c.oid)::text,'')),
    'idx', md5(coalesce((select jsonb_agg(pg_get_indexdef(indexrelid) order by pg_get_indexdef(indexrelid)) from pg_index where indrelid=c.oid)::text,'')),
    'trg', md5(coalesce((select jsonb_agg(pg_get_triggerdef(t.oid) order by t.tgname) from pg_trigger t where t.tgrelid=c.oid and not t.tgisinternal)::text,''))))
   from pg_class c where c.relnamespace='public'::regnamespace and c.relkind in ('r','p')),
 'seqs', (select jsonb_object_agg(relname, jsonb_build_object('owner',relowner::regrole::text,'acl',relacl::text[])) from pg_class where relnamespace='public'::regnamespace and relkind='S'),
 'policies', (select jsonb_object_agg(tablename||'.'||policyname, md5(jsonb_build_object('permissive',permissive,'roles',roles,'cmd',cmd,'qual',qual,'with_check',with_check)::text)) from pg_policies where schemaname='public'),
 'functions', (select jsonb_object_agg(n.nspname||'.'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||')', jsonb_build_object(
    'owner',p.proowner::regrole::text,'secdef',p.prosecdef,'config',p.proconfig,'acl',p.proacl::text[],'def_md5',md5(pg_get_functiondef(p.oid))))
   from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' or (n.nspname='auth' and p.proname in ('uid','role','jwt','email'))),
 'default_acl', (select jsonb_agg(jsonb_build_object('role',defaclrole::regrole::text,'objtype',defaclobjtype,'acl',defaclacl::text[]) order by defaclrole::regrole::text, defaclobjtype) from pg_default_acl where defaclnamespace='public'::regnamespace),
 'public_schema_acl', (select nspacl::text[] from pg_namespace where nspname='public'),
 'event_triggers', (select jsonb_agg(jsonb_build_object('name',evtname,'event',evtevent,'fn',evtfoid::regproc::text,'enabled',evtenabled,'tags',evttags) order by evtname) from pg_event_trigger where evtfoid::regproc::text not in ('set_graphql_placeholder','pgrst_ddl_watch','pgrst_drop_watch','grant_pg_cron_access','grant_pg_net_access','grant_pg_graphql_access')),
 'publication_tables', (select jsonb_agg(schemaname||'.'||tablename order by tablename) from pg_publication_tables where pubname='supabase_realtime')
) as fp;
