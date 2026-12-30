-- Attach an actual bounded queue snapshot to an owner operations request.
-- No task identifiers, descriptions, payloads or user data are included.
begin;
-- The generic queue health RPC covers all scopes. Owner reports for the
-- current project must use the same scope as their staff breakdown.
create function private.fam_current_agent_queue_health()
returns jsonb language sql stable security invoker set search_path = ''
as $function$
  with stats as (
    select count(*) filter (where status='queued') as queued,
      count(*) filter (where status='claimed') as claimed,
      count(*) filter (where status='in_progress') as in_progress,
      count(*) filter (where status='failed' and updated_at>=now()-interval '24 hours') as failed,
      count(*) filter (where status in ('claimed','in_progress') and lease_expires_at<now()) as expired,
      min(created_at) filter (where status='queued') as oldest
    from private.fam_agent_tasks t
    where private.is_fam_current_staff_task(t.id,t.payload)
  )
  select jsonb_build_object('queued',queued,'claimed',claimed,'in_progress',in_progress,
    'failed_last_24h',failed,'expired_leases',expired,'oldest_queued_minutes',
    coalesce(floor(extract(epoch from (now()-oldest))/60)::integer,0)) from stats;
$function$;
revoke all on function private.fam_current_agent_queue_health() from public,anon,authenticated;
grant execute on function private.fam_current_agent_queue_health() to service_role;

-- The bridge must use the same project scope for queue health and metrics.
-- Keep legacy global RPCs unchanged for other consumers.
create function public.get_fam_current_staff_queue_health()
returns jsonb language sql stable security invoker set search_path = ''
as $function$
  select private.fam_current_agent_queue_health();
$function$;
revoke all on function public.get_fam_current_staff_queue_health() from public,anon,authenticated;
grant execute on function public.get_fam_current_staff_queue_health() to service_role;

create function public.get_fam_current_staff_task_metrics()
returns table(agent_key text, status text, count bigint)
language sql stable security invoker set search_path = ''
as $function$
  select t.agent_key, t.status, pg_catalog.count(*)
  from private.fam_agent_tasks t
  where t.agent_key in ('orchestrator','technical','database','moderation','safety',
    'quality','growth','legal','integrator','recruiter')
    and private.is_fam_current_staff_task(t.id,t.payload)
  group by t.agent_key,t.status order by t.agent_key,t.status;
$function$;
revoke all on function public.get_fam_current_staff_task_metrics() from public,anon,authenticated;
grant execute on function public.get_fam_current_staff_task_metrics() to service_role;


create or replace function private.on_fam_owner_operations_snapshot()
returns trigger language plpgsql security invoker set search_path = ''
as $function$
declare
  health jsonb;
  snapshot jsonb;
  staff jsonb;
begin
  if new.status <> 'plan_ready' or new.request_scope <> 'FAM_CURRENT'
     or new.plan->>'lead_role' is distinct from 'orchestrator'
     or new.plan->>'next_step' is distinct from 'inspect_aggregate_operations'
     or new.plan->>'reason_code' is distinct from 'operations_scope' then return new; end if;
  health := private.fam_current_agent_queue_health();
  if health is null or pg_catalog.jsonb_typeof(health) <> 'object' or exists (
    select 1 from pg_catalog.unnest(array['queued','claimed','in_progress','failed_last_24h','expired_leases','oldest_queued_minutes']) k
    where pg_catalog.jsonb_typeof(health->k) is distinct from 'number'
       or (health->>k) !~ '^[0-9]{1,9}$'
  ) then raise exception 'queue snapshot unavailable'; end if;
  -- Counts describe recorded queue work and Boss plans, not proof that a
  -- person/model is currently running. No request text or identifiers leave SQL.
  with roles(role_key) as (values ('orchestrator'),('safety'),('legal'),('technical'),
    ('quality'),('integrator'),('recruiter'),('moderation'),('growth')),
  queue_counts as (
    select agent_key,
      pg_catalog.count(*) filter (where status in ('queued','claimed','in_progress')) as active,
      pg_catalog.count(*) filter (where status='completed' and updated_at >= pg_catalog.now()-interval '7 days') as completed,
      pg_catalog.count(*) filter (where status in ('failed','blocked') and updated_at >= pg_catalog.now()-interval '7 days') as failed
    from private.fam_agent_tasks t
    where agent_key in (select role_key from roles)
      -- Technical health checks are not Developer work.
      and (t.agent_key <> 'technical' or t.task_type = 'coder_patch_request')
      and private.is_fam_current_staff_task(t.id,t.payload)
    group by agent_key
  ), plan_counts as (
    select plan->>'lead_role' as role_key, pg_catalog.count(*) as total
    from private.fam_owner_request_triage
    where request_scope='FAM_CURRENT' and updated_at >= pg_catalog.now()-interval '7 days'
      and status in ('plan_ready','task_queued','needs_clarification')
      and (plan->>'lead_role' <> 'technical' or plan->>'next_step' in ('queue_fixed_qwen_audit','queue_owner_ui_change'))
    group by plan->>'lead_role'
  )
  select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('role',r.role_key,
    'queue_active',coalesce(q.active,0),'queue_completed_7d',coalesce(q.completed,0),
    'queue_failed_7d',coalesce(q.failed,0),'plans_7d',coalesce(p.total,0)) order by r.role_key)
  into staff from roles r left join queue_counts q on q.agent_key=r.role_key
    left join plan_counts p on p.role_key=r.role_key;
  snapshot := pg_catalog.jsonb_build_object('version',1,'role','orchestrator',
    'state','observed','observed_at',pg_catalog.clock_timestamp(),
    'queued',health->'queued','claimed',health->'claimed','in_progress',health->'in_progress',
    'failed_last_24h',health->'failed_last_24h','expired_leases',health->'expired_leases',
    'oldest_queued_minutes',health->'oldest_queued_minutes','staff',staff);
  update private.fam_owner_request_triage set plan=plan || pg_catalog.jsonb_build_object('operations_snapshot',snapshot),
    updated_at=pg_catalog.clock_timestamp() where request_id=new.request_id;
  return new;
end;
$function$;
revoke all on function private.on_fam_owner_operations_snapshot() from public,anon,authenticated;
grant execute on function private.on_fam_owner_operations_snapshot() to service_role;
commit;
