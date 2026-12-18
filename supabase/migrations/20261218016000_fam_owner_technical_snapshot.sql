-- Attach only the existing bounded technical observation to a leased Boss plan.
-- An aggregate signal cannot establish the cause of an arbitrary owner report.
begin;
create function private.on_fam_owner_technical_snapshot()
returns trigger language plpgsql security invoker set search_path = ''
as $function$
declare
  health jsonb;
  snapshot jsonb;
begin
  if new.status <> 'plan_ready' or new.request_scope <> 'FAM_CURRENT'
     or new.plan->>'lead_role' is distinct from 'safety'
     or new.plan->>'next_step' is distinct from 'confirm_technical_issue'
     or new.plan->>'reason_code' is distinct from 'technical_issue' then return new; end if;
  health := public.get_fam_technical_health_observation();
  if health is null or pg_catalog.jsonb_typeof(health) <> 'object'
    or health->>'state' is null or health->>'state' not in ('unobserved','stale','healthy','issue','repeated_issue')
    or pg_catalog.jsonb_typeof(health->'consecutive_issues') is distinct from 'number'
    or (health->>'consecutive_issues') !~ '^[0-9]{1,4}$'
    or pg_catalog.jsonb_typeof(health->'reasons') is distinct from 'array' then
    raise exception 'technical snapshot unavailable';
  end if;
  if (health->>'consecutive_issues')::integer > 1000
    or (health->>'state' in ('healthy','unobserved') and ((health->>'consecutive_issues')::integer<>0 or pg_catalog.jsonb_array_length(health->'reasons')<>0))
    or (health->>'state'='issue' and ((health->>'consecutive_issues')::integer<>1 or pg_catalog.jsonb_array_length(health->'reasons')=0))
    or (health->>'state'='repeated_issue' and ((health->>'consecutive_issues')::integer<2 or pg_catalog.jsonb_array_length(health->'reasons')=0))
    or pg_catalog.jsonb_array_length(health->'reasons') > 4
    or exists (select 1 from pg_catalog.jsonb_array_elements(health->'reasons') r
      where pg_catalog.jsonb_typeof(r) <> 'string'
        or (r #>> '{}') not in ('extensions','schedule','cron_execution','rpc_permissions'))
    or (select count(distinct r) from pg_catalog.jsonb_array_elements(health->'reasons') r)
      <> pg_catalog.jsonb_array_length(health->'reasons') then
    raise exception 'invalid technical snapshot';
  end if;
  snapshot := pg_catalog.jsonb_build_object('version',1,'role','safety',
    'state',health->'state','consecutive_issues',health->'consecutive_issues',
    'reasons',health->'reasons','checked_at',pg_catalog.clock_timestamp(),
    'request_issue_verified',false);
  update private.fam_owner_request_triage set plan=plan || pg_catalog.jsonb_build_object('technical_snapshot',snapshot),
    updated_at=pg_catalog.clock_timestamp() where request_id=new.request_id;
  return new;
end;
$function$;
revoke all on function private.on_fam_owner_technical_snapshot() from public,anon,authenticated;
grant execute on function private.on_fam_owner_technical_snapshot() to service_role;
create trigger fam_owner_technical_snapshot_handoff
after update of status on private.fam_owner_request_triage
for each row when (new.status='plan_ready') execute function private.on_fam_owner_technical_snapshot();
commit;
