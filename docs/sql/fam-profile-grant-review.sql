-- Read-only evidence for the historical profile-grant migration. No repair or
-- grant is performed. Effective privileges do not prove a migration was run.
with target as (
  select 'public.profiles'::regclass as id
), expected(column_name, can_update) as (
  values ('person_type',true),('staff_position',true),('staff_verification_status',false)
), columns as (
  select e.column_name,
    pg_catalog.has_column_privilege('authenticated',t.id,e.column_name,'select') and
    pg_catalog.has_column_privilege('authenticated',t.id,e.column_name,'update') = e.can_update and
    not pg_catalog.has_column_privilege('anon',t.id,e.column_name,'select') and
    not pg_catalog.has_column_privilege('anon',t.id,e.column_name,'update') as matches
  from target t cross join expected e
)
select (select pg_catalog.bool_and(matches) from columns) as column_grants_match,
  c.relrowsecurity as rls_enabled,
  not pg_catalog.has_table_privilege('authenticated',c.oid,'select') and
  not pg_catalog.has_table_privilege('authenticated',c.oid,'update') and
  not pg_catalog.has_table_privilege('anon',c.oid,'select') and
  not pg_catalog.has_table_privilege('anon',c.oid,'update') as no_broad_grants,
  exists(select 1 from pg_catalog.pg_trigger t join pg_catalog.pg_proc p on p.oid=t.tgfoid
    where t.tgrelid=c.oid and not t.tgisinternal and t.tgenabled='O'
      and p.oid=pg_catalog.to_regprocedure('public.guard_profile_identity_update()')
      and not p.prosecdef and pg_catalog.md5(p.prosrc)='4b484659da0d9d619e91cb21066bddf7') as identity_guard_matches,
  (select count(*)=2 and bool_and(pg_catalog.pg_get_expr(p.polqual,p.polrelid)='(id = ( SELECT auth.uid() AS uid))'
    and (p.polcmd='r' or pg_catalog.pg_get_expr(p.polwithcheck,p.polrelid)='(id = ( SELECT auth.uid() AS uid))'))
    from pg_catalog.pg_policy p where p.polrelid=c.oid) as own_profile_policies_match
from pg_catalog.pg_class c join target t on t.id=c.oid;
