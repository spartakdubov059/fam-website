-- Attach an actual bounded queue snapshot to an owner operations request.
-- No task identifiers, descriptions, payloads or user data are included.
begin;
create function private.on_fam_owner_operations_snapshot()
returns trigger language plpgsql security invoker set search_path = ''
as $function$
declare
  health jsonb;
  snapshot jsonb;
begin
  if new.status <> 'plan_ready' or new.request_scope <> 'FAM_CURRENT'
     or new.plan->>'lead_role' is distinct from 'orchestrator'
     or new.plan->>'next_step' is distinct from 'inspect_aggregate_operations'
     or new.plan->>'reason_code' is distinct from 'operations_scope' then return new; end if;
  health := public.get_fam_agent_queue_health();
  if health is null or pg_catalog.jsonb_typeof(health) <> 'object' or exists (
    select 1 from pg_catalog.unnest(array['queued','claimed','in_progress','failed_last_24h','expired_leases','oldest_queued_minutes']) k
    where pg_catalog.jsonb_typeof(health->k) is distinct from 'number'
       or (health->>k) !~ '^[0-9]{1,9}$'
  ) then raise exception 'queue snapshot unavailable'; end if;
  snapshot := pg_catalog.jsonb_build_object('version',1,'role','orchestrator',
    'state','observed','observed_at',pg_catalog.clock_timestamp(),
    'queued',health->'queued','claimed',health->'claimed','in_progress',health->'in_progress',
    'failed_last_24h',health->'failed_last_24h','expired_leases',health->'expired_leases',
    'oldest_queued_minutes',health->'oldest_queued_minutes');
  update private.fam_owner_request_triage set plan=plan || pg_catalog.jsonb_build_object('operations_snapshot',snapshot),
    updated_at=pg_catalog.clock_timestamp() where request_id=new.request_id;
  return new;
end;
$function$;
revoke all on function private.on_fam_owner_operations_snapshot() from public,anon,authenticated;
grant execute on function private.on_fam_owner_operations_snapshot() to service_role;
create trigger fam_owner_operations_snapshot_handoff
after update of status on private.fam_owner_request_triage
for each row when (new.status='plan_ready') execute function private.on_fam_owner_operations_snapshot();
commit;
