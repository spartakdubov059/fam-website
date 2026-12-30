-- Read-only owner view of the existing scheduled digest. No task text or
-- arbitrary report fields are returned. The existing owner allowlist applies.
begin;
create function public.get_fam_owner_daily_digest()
returns jsonb language plpgsql stable security definer set search_path = ''
as $function$
declare
  v_owner uuid := auth.uid();
  v_report private.fam_agent_daily_reports%rowtype;
  v_roles jsonb;
begin
  if v_owner is null or not exists (
    select 1 from private.fam_owner_authorizations a where a.user_id=v_owner and a.enabled
  ) then raise exception 'owner report is not authorized' using errcode='42501'; end if;

  select * into v_report from private.fam_agent_daily_reports r
  where r.generated_at <= pg_catalog.now() + interval '5 minutes'
    and r.generated_at >= pg_catalog.now() - interval '48 hours'
    and r.report_date = (r.generated_at at time zone 'UTC')::date
  order by r.generated_at desc limit 1;
  if not found or v_report.metrics #>> '{staff_digest,version}' is distinct from '1'
     or pg_catalog.jsonb_typeof(v_report.metrics #> '{staff_digest,roles}') is distinct from 'array'
  then return null; end if;

  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'role',e->'role','active',e->'active','completed_24h',e->'completed_24h',
    'failed_or_blocked_24h',e->'failed_or_blocked_24h','plans_24h',e->'plans_24h') order by e->>'role')
  into v_roles
  from pg_catalog.jsonb_array_elements(v_report.metrics #> '{staff_digest,roles}') e
  where e->>'role' in ('orchestrator','safety','legal','technical','quality','integrator','recruiter','moderation','growth')
    and pg_catalog.jsonb_typeof(e->'active')='number' and e->>'active' ~ '^[0-9]{1,9}$'
    and pg_catalog.jsonb_typeof(e->'completed_24h')='number' and e->>'completed_24h' ~ '^[0-9]{1,9}$'
    and pg_catalog.jsonb_typeof(e->'failed_or_blocked_24h')='number' and e->>'failed_or_blocked_24h' ~ '^[0-9]{1,9}$'
    and pg_catalog.jsonb_typeof(e->'plans_24h')='number' and e->>'plans_24h' ~ '^[0-9]{1,9}$';
  if v_roles is null or pg_catalog.jsonb_array_length(v_roles)<>9 or
     (select pg_catalog.count(distinct e->>'role') from pg_catalog.jsonb_array_elements(v_roles) e)<>9
  then return null; end if;
  return pg_catalog.jsonb_build_object('scope','FAM_CURRENT','report_date',v_report.report_date,
    'generated_at',v_report.generated_at,'roles',v_roles,'release_authorized',false);
end;
$function$;
revoke all on function public.get_fam_owner_daily_digest() from public,anon,authenticated;
grant execute on function public.get_fam_owner_daily_digest() to authenticated;
commit;
