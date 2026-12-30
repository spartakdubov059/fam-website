-- Operational review signals only. The existing 180-minute queue warning is
-- not a promised SLA. No task IDs, text, payload, or personal data are returned.
-- Legacy unmarked tasks belong to FAM_CURRENT. Explicit RU markers and
-- links to RU owner requests must never enter the current-project reports.
create function private.is_fam_current_staff_task(p_id uuid,p_payload jsonb)
returns boolean language sql stable security invoker set search_path = ''
as $function$
  select coalesce(p_payload->>'scope','FAM_CURRENT')='FAM_CURRENT'
    and coalesce(p_payload->>'request_scope','FAM_CURRENT')='FAM_CURRENT'
    and not exists (select 1 from private.fam_owner_request_triage r
      where r.agent_task_id=p_id and r.request_scope<>'FAM_CURRENT');
$function$;
revoke all on function private.is_fam_current_staff_task(uuid,jsonb) from public,anon,authenticated;
grant execute on function private.is_fam_current_staff_task(uuid,jsonb) to service_role;

create function public.get_fam_staff_deadline_aggregates()
returns table(agent_key text, overdue_queued bigint, expired_leases bigint)
language sql stable security invoker set search_path = ''
as $function$
  select t.agent_key,
    pg_catalog.count(*) filter (where t.status='queued' and t.available_at <= pg_catalog.now()
      and t.available_at <= pg_catalog.now()-interval '180 minutes'),
    pg_catalog.count(*) filter (where t.status in ('claimed','in_progress')
      and t.lease_expires_at <= pg_catalog.now())
  from private.fam_agent_tasks t
  where not t.approval_required and t.status in ('queued','claimed','in_progress')
    and private.is_fam_current_staff_task(t.id,t.payload)
  group by t.agent_key
  order by t.agent_key;
$function$;
revoke all on function public.get_fam_staff_deadline_aggregates() from public,anon,authenticated;
grant execute on function public.get_fam_staff_deadline_aggregates() to service_role;
