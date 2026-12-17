-- A completed queue row alone does not establish a no-patch analysis.
begin;
create or replace function public.get_fam_owner_request_triage(p_request_id uuid)
returns table(request_id uuid, triage_status text, plan jsonb, task_id uuid, task_status text, task_result text, pr_number integer, updated_at timestamptz)
language plpgsql security definer set search_path = ''
as $function$
declare v_owner_id uuid := auth.uid();
begin
  if v_owner_id is null or not exists (
    select 1 from private.fam_owner_authorizations a where a.user_id=v_owner_id and a.enabled
  ) then raise exception 'owner task intake is not authorized' using errcode='42501'; end if;
  return query
  select t.request_id,case when t.paused then 'paused' else t.status end,t.plan,t.agent_task_id,a.status,
    case when lifecycle.stage in ('owner_approved','owner_rejected','pr_closed','merged','postmerge_verified') then lifecycle.stage
      when a.status='completed' and exists (
        select 1 from private.fam_agent_task_events e where e.task_id=a.id
          and e.event_type='completed'
          and e.actor ~ '^fam-agent-qwen-coder-v1(-[1-9][0-9]{0,19}-[1-9][0-9]{0,8})?$'
          and (e.metadata->>'stage'='model_no_patch' or
            (e.metadata='{}'::jsonb and e.summary='Локальная модель не предложила подтверждённое исправление.'))
      ) then 'no_patch'
      when a.status='completed' then 'completion_unverified'
      when a.status='failed' then 'failed' when a.status='blocked' then 'blocked'
      when lifecycle.stage in ('pr_created','qa_passed') then lifecycle.stage
      when lifecycle.stage='model_generated' then 'patch_proposed' else null end,
    case when lifecycle.stage in ('pr_created','owner_approved','owner_rejected','pr_closed','merged','postmerge_verified')
      and lifecycle.pr_number ~ '^[1-9][0-9]{0,7}$' then lifecycle.pr_number::integer else null end,
    greatest(t.updated_at, a.updated_at)
  from private.fam_owner_request_triage t
  join private.fam_owner_requests r on r.id=t.request_id
  left join private.fam_agent_tasks a on a.id=t.agent_task_id
  left join lateral (
    select e.metadata->>'stage' as stage,e.metadata->>'pr_number' as pr_number
    from private.fam_agent_task_events e where e.task_id=a.id and
      ((e.event_type='progress' and e.actor ~ '^fam-agent-qwen-coder-v1(-[1-9][0-9]{0,19}-[1-9][0-9]{0,8})?$'
         and e.metadata->>'stage' in ('model_generated','qa_passed','pr_created'))
       or (e.actor='fam-governance-github-evidence-v1' and e.event_type in ('progress','completed','blocked')
         and e.metadata->>'stage' in ('owner_approved','owner_rejected','pr_closed','merged','postmerge_verified')))
    order by e.created_at desc,e.id desc limit 1
  ) lifecycle on true
  where t.request_id=p_request_id and r.owner_user_id=v_owner_id;
end;
$function$;
revoke all on function public.get_fam_owner_request_triage(uuid) from public,anon,authenticated;
grant execute on function public.get_fam_owner_request_triage(uuid) to authenticated;
commit;
