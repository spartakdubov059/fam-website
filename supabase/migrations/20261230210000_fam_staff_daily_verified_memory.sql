-- Share the same bounded technical history between owner assessments and
-- scheduled reports. No raw task data, automatic dispatch or release authority.
begin;
create function private.fam_staff_verified_memory_snapshot()
returns jsonb language plpgsql security invoker set search_path = ''
as $function$
declare entries jsonb;
begin
  select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
    'task_key',m.task_key,'outcome',m.outcome,'task_count',m.task_count
  ) order by m.task_key,m.outcome),'[]'::jsonb) into entries
  from public.get_fam_verified_agent_memory() m
  where m.task_key in ('audit_frontend_runtime','audit_client_resilience',
    'audit_accessibility','audit_agent_infrastructure','owner_code_request')
    and m.outcome in ('qa_passed','qa_failed','postmerge_verified')
    and m.task_count between 1 and 10000;
  return pg_catalog.jsonb_build_object('version',1,'role','technical','state','observed',
    'window_days',30,'observed_at',pg_catalog.clock_timestamp(),'entries',entries);
exception when others then
  return pg_catalog.jsonb_build_object('version',1,'role','technical','state','unavailable',
    'window_days',30,'observed_at',pg_catalog.clock_timestamp(),'entries','[]'::jsonb);
end;
$function$;
revoke all on function private.fam_staff_verified_memory_snapshot() from public,anon,authenticated;
grant execute on function private.fam_staff_verified_memory_snapshot() to service_role;

create or replace function private.on_fam_owner_verified_memory_handoff()
returns trigger language plpgsql security invoker set search_path = ''
as $function$
begin
  if new.status <> 'plan_ready' or new.request_scope <> 'FAM_CURRENT'
     or new.plan->>'lead_role' is distinct from 'orchestrator'
     or new.plan->>'next_step' is distinct from 'inspect_aggregate_operations'
     or new.plan->>'reason_code' is distinct from 'operations_scope' then return new; end if;
  update private.fam_owner_request_triage set plan=plan ||
    pg_catalog.jsonb_build_object('verified_memory',private.fam_staff_verified_memory_snapshot())
    where request_id=new.request_id;
  return new;
end;
$function$;

create function private.enrich_fam_daily_verified_memory()
returns trigger language plpgsql security invoker set search_path = ''
as $function$
begin
  -- Historical backfills must not acquire today's history.
  if new.report_date = (new.generated_at at time zone 'UTC')::date
     and new.generated_at between pg_catalog.now()-interval '5 minutes' and pg_catalog.now()+interval '5 minutes' then
    new.metrics := pg_catalog.jsonb_set(new.metrics,'{staff_verified_memory}',
      private.fam_staff_verified_memory_snapshot(),true);
  else
    new.metrics := new.metrics - 'staff_verified_memory';
  end if;
  return new;
end;
$function$;
revoke all on function private.enrich_fam_daily_verified_memory() from public,anon,authenticated;
grant execute on function private.enrich_fam_daily_verified_memory() to service_role;
create trigger zz_fam_daily_verified_memory before insert or update on private.fam_agent_daily_reports
for each row execute function private.enrich_fam_daily_verified_memory();

-- Project only the fixed fields from the saved snapshot for authorized owners.
create or replace function public.get_fam_owner_daily_digest()
returns jsonb language plpgsql stable security definer set search_path = ''
as $function$
declare
  v_owner uuid := auth.uid();
  v_report private.fam_agent_daily_reports%rowtype;
  v_roles jsonb;
  v_memory jsonb;
  v_entries jsonb;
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
  v_memory := v_report.metrics->'staff_verified_memory';
  if pg_catalog.jsonb_typeof(v_memory)='object'
     and v_memory->>'version'='1' and v_memory->>'role'='technical'
     and v_memory->>'state' in ('observed','unavailable')
     and v_memory->>'window_days'='30'
     and v_memory->>'observed_at' ~ '^[0-9T: .+Z-]{20,40}$'
     and pg_catalog.jsonb_typeof(v_memory->'entries')='array'
     and pg_catalog.jsonb_array_length(v_memory->'entries')<=15 then
    select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'task_key',e->'task_key','outcome',e->'outcome','task_count',e->'task_count'
    ) order by e->>'task_key',e->>'outcome'),'[]'::jsonb) into v_entries
    from pg_catalog.jsonb_array_elements(v_memory->'entries') e
    where e->>'task_key' in ('audit_frontend_runtime','audit_client_resilience',
      'audit_accessibility','audit_agent_infrastructure','owner_code_request')
      and e->>'outcome' in ('qa_passed','qa_failed','postmerge_verified')
      and pg_catalog.jsonb_typeof(e->'task_count')='number'
      and e->>'task_count' ~ '^[1-9][0-9]{0,4}$' and (e->>'task_count')::integer<=10000;
    if pg_catalog.jsonb_array_length(v_entries)=pg_catalog.jsonb_array_length(v_memory->'entries')
       and (v_memory->>'state'='observed' or pg_catalog.jsonb_array_length(v_entries)=0) then
      v_memory := pg_catalog.jsonb_build_object('version',1,'role','technical','state',v_memory->'state',
        'window_days',30,'observed_at',v_memory->'observed_at','entries',v_entries);
    else v_memory := null; end if;
  else v_memory := null; end if;

  return pg_catalog.jsonb_build_object('scope','FAM_CURRENT','report_date',v_report.report_date,
    'generated_at',v_report.generated_at,'roles',v_roles,'technical_memory',v_memory,'release_authorized',false);
end;
$function$;
commit;
