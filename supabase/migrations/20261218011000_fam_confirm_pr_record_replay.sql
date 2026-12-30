-- Read-only acknowledgement for a retried record step in the same Actions run.
-- A different run, changed head, closed task or missing event fails closed.
begin;
create function public.confirm_fam_qwen_pr_record(
  p_task_id uuid,p_worker_id text,p_pr_number integer,p_pr_url text,p_commit_sha text
) returns boolean language sql stable security invoker set search_path = ''
as $function$
  select coalesce(
    p_worker_id ~ '^fam-agent-qwen-coder-v1-[1-9][0-9]{0,19}-[1-9][0-9]{0,8}$'
    and p_pr_number between 1 and 99999999
    and p_pr_url = 'https://github.com/spartakdubov059/fam-website/pull/' || p_pr_number::text
    and p_commit_sha ~ '^[0-9a-f]{40}$'
    and exists (
      select 1 from private.fam_agent_tasks t
      join private.fam_agent_task_events e on e.task_id=t.id
      where t.id=p_task_id and t.agent_key='technical' and t.task_type='coder_patch_request'
        and not t.approval_required and t.status='awaiting_approval'
        and t.pr_url=p_pr_url and t.commit_sha=p_commit_sha
        and e.event_type='progress' and e.metadata->>'stage'='pr_created'
        and e.metadata->>'pr_number'=p_pr_number::text
        and e.metadata->>'pr_url'=p_pr_url and e.metadata->>'commit_sha'=p_commit_sha
        and e.actor ~ '^fam-agent-qwen-coder-v1-[1-9][0-9]{0,19}-[1-9][0-9]{0,8}$'
        and pg_catalog.regexp_replace(e.actor,'-[0-9]+$','') =
            pg_catalog.regexp_replace(p_worker_id,'-[0-9]+$','')
        and case when e.actor ~ '-[1-9][0-9]{0,8}$'
          and p_worker_id ~ '^fam-agent-qwen-coder-v1-[1-9][0-9]{0,19}-[1-9][0-9]{0,8}$' then
          pg_catalog.substring(e.actor,'[0-9]+$')::integer <= pg_catalog.substring(p_worker_id,'[0-9]+$')::integer
          else false end
    ), false);
$function$;
revoke all on function public.confirm_fam_qwen_pr_record(uuid,text,integer,text,text) from public,anon,authenticated;
grant execute on function public.confirm_fam_qwen_pr_record(uuid,text,integer,text,text) to service_role;
commit;
