-- Attach only aggregate recorded outcomes to the owner's operations snapshot.
-- No task text, identifiers, model calls, permissions changes or release actions.
begin;
create function private.on_fam_owner_verified_memory_handoff()
returns trigger language plpgsql security invoker set search_path = ''
as $function$
declare
  entries jsonb;
  snapshot jsonb;
begin
  if new.status <> 'plan_ready' or new.request_scope <> 'FAM_CURRENT'
     or new.plan->>'lead_role' is distinct from 'orchestrator'
     or new.plan->>'next_step' is distinct from 'inspect_aggregate_operations'
     or new.plan->>'reason_code' is distinct from 'operations_scope' then return new; end if;
  begin
    select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'task_key',m.task_key,'outcome',m.outcome,'task_count',m.task_count
    ) order by m.task_key,m.outcome),'[]'::jsonb)
    into entries
    from public.get_fam_verified_agent_memory() m
    where m.task_key in ('audit_frontend_runtime','audit_client_resilience',
      'audit_accessibility','audit_agent_infrastructure','owner_code_request')
      and m.outcome in ('qa_passed','qa_failed','postmerge_verified')
      and m.task_count between 1 and 10000;
    snapshot := pg_catalog.jsonb_build_object('version',1,'role','technical','state','observed',
      'window_days',30,'observed_at',pg_catalog.clock_timestamp(),'entries',entries);
  exception when others then
    -- Missing evidence is distinct from a measured zero.
    snapshot := pg_catalog.jsonb_build_object('version',1,'role','technical','state','unavailable',
      'window_days',30,'observed_at',pg_catalog.clock_timestamp(),'entries','[]'::jsonb);
  end;
  update private.fam_owner_request_triage set plan=plan ||
    pg_catalog.jsonb_build_object('verified_memory',snapshot) where request_id=new.request_id;
  return new;
end;
$function$;
revoke all on function private.on_fam_owner_verified_memory_handoff() from public,anon,authenticated;
grant execute on function private.on_fam_owner_verified_memory_handoff() to service_role;
create trigger zz_fam_owner_verified_memory_handoff
after update of status on private.fam_owner_request_triage
for each row when (new.status='plan_ready')
execute function private.on_fam_owner_verified_memory_handoff();
commit;
