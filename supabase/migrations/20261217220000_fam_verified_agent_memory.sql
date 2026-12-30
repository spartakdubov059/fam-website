-- Read-only shared memory of recorded technical outcomes. Never return task text,
-- identifiers, URLs, actor names or user data.
create or replace function public.get_fam_verified_agent_memory()
returns table(task_key text, outcome text, task_count integer)
language sql stable security definer set search_path = ''
as $function$
  select t.payload->>'task_key', e.metadata->>'stage',
    least(pg_catalog.count(distinct t.id), 10000)::integer
  from private.fam_agent_tasks t
  join private.fam_agent_task_events e on e.task_id = t.id
  where t.agent_key = 'technical' and t.task_type = 'coder_patch_request'
    and private.is_fam_current_staff_task(t.id,t.payload)
    and t.payload->>'task_key' in ('audit_frontend_runtime','audit_client_resilience',
      'audit_accessibility','audit_agent_infrastructure','owner_code_request')
    and e.created_at >= pg_catalog.now() - interval '30 days'
    and e.created_at <= pg_catalog.now()
    and (
      (e.actor ~ '^fam-agent-qwen-coder-v1(-[1-9][0-9]{0,19}-[1-9][0-9]{0,8})?$'
       and ((e.metadata->>'stage' = 'qa_passed' and e.event_type = 'progress')
         or (e.metadata->>'stage' = 'qa_failed' and e.event_type = 'blocked')))
      or (e.actor = 'fam-governance-github-evidence-v1'
        and e.metadata->>'stage' = 'postmerge_verified' and e.event_type = 'completed')
    )
  group by t.payload->>'task_key', e.metadata->>'stage';
$function$;
revoke all on function public.get_fam_verified_agent_memory() from public, anon, authenticated;
grant execute on function public.get_fam_verified_agent_memory() to service_role;
comment on function public.get_fam_verified_agent_memory() is
  'Thirty-day distinct-task counts per recorded stage, not completion totals. No task content or identifiers.';
