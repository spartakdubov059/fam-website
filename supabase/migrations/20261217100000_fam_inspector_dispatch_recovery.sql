-- Reserve a bounded wake-up attempt before dispatching GitHub Actions.
-- A failed or ambiguous dispatch consumes an attempt. Task leases remain separate.
alter table private.fam_agent_inspector_signals
  add column dispatch_attempts integer not null default 0
    check (dispatch_attempts between 0 and 3),
  add column last_dispatch_at timestamptz;

create or replace function public.reserve_fam_inspector_dispatch()
returns boolean
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_event_id text;
begin
  -- Serialize reservations across the workflow and the daily recovery check.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('fam_inspector_dispatch'));
  select s.event_id into v_event_id
  from private.fam_agent_inspector_signals s
  join private.fam_agent_tasks t on t.id = s.task_id
  where s.outcome = 'queued'
    and t.agent_key = 'technical' and t.task_type = 'coder_patch_request'
    and t.approval_required = false and t.source = 'scheduled_audit'
    and t.status = 'queued' and t.available_at <= pg_catalog.now()
    and t.attempt_count < t.max_attempts
    and s.dispatch_attempts < 3
    and (s.last_dispatch_at is null or s.last_dispatch_at <= pg_catalog.now() - interval '30 minutes')
  order by s.created_at, s.event_id
  limit 1
  for update of s;
  if v_event_id is null then return false; end if;
  update private.fam_agent_inspector_signals
  set dispatch_attempts = dispatch_attempts + 1, last_dispatch_at = pg_catalog.now()
  where event_id = v_event_id;
  return true;
end;
$function$;

revoke all on function public.reserve_fam_inspector_dispatch() from public, anon, authenticated;
grant execute on function public.reserve_fam_inspector_dispatch() to service_role;
