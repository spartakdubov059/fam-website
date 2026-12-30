-- Trusted GitHub observations only. Neither the model nor an owner-facing RPC
-- can approve, merge, or verify a change. No raw comments or task text are returned.
begin;
-- Rotate the bounded scan so unresolved early PRs cannot starve later ones.
-- A failed scan is revisited after the cursor wraps; no task state is changed.
create table private.fam_owner_pr_scan_cursor (
  singleton boolean primary key default true check (singleton),
  last_task_id uuid
);
alter table private.fam_owner_pr_scan_cursor enable row level security;
alter table private.fam_owner_pr_scan_cursor force row level security;
revoke all on private.fam_owner_pr_scan_cursor from public,anon,authenticated;
grant select,insert,update on private.fam_owner_pr_scan_cursor to service_role;
insert into private.fam_owner_pr_scan_cursor(singleton) values (true);

create function public.list_fam_owner_pr_observations()
returns table(task_id uuid, pr_number integer, head_sha text)
language plpgsql volatile security invoker set search_path = ''
as $function$
declare
  cursor_id uuid;
begin
  select c.last_task_id into cursor_id from private.fam_owner_pr_scan_cursor c
  where c.singleton for update;
  if not found then raise exception 'Owner PR scan cursor unavailable'; end if;
  if cursor_id is not null and not exists (
    select 1 from private.fam_agent_tasks t
    join private.fam_owner_request_triage r on r.agent_task_id=t.id and r.request_scope='FAM_CURRENT'
    where t.id > cursor_id and t.source='owner_request' and t.status='awaiting_approval'
      and t.pr_url ~ '^https://github\.com/spartakdubov059/fam-website/pull/[1-9][0-9]{0,7}$'
      and t.commit_sha ~ '^[0-9a-f]{40}$'
  ) then cursor_id := null; end if;
  return query
  with selected as materialized (
    select t.id, pg_catalog.regexp_replace(t.pr_url, '^.*/', '')::integer as number, t.commit_sha
    from private.fam_agent_tasks t
    join private.fam_owner_request_triage r on r.agent_task_id=t.id and r.request_scope='FAM_CURRENT'
    where (cursor_id is null or t.id > cursor_id)
      and t.source='owner_request' and t.status='awaiting_approval'
      and t.pr_url ~ '^https://github\.com/spartakdubov059/fam-website/pull/[1-9][0-9]{0,7}$'
      and t.commit_sha ~ '^[0-9a-f]{40}$'
    order by t.id limit 20
  ), advanced as (
    update private.fam_owner_pr_scan_cursor c
    set last_task_id=(select s.id from selected s order by s.id desc limit 1)
    where c.singleton returning c.singleton
  )
  select s.id,s.number,s.commit_sha from selected s cross join advanced order by s.id;
end;
$function$;
revoke all on function public.list_fam_owner_pr_observations() from public,anon,authenticated;
grant execute on function public.list_fam_owner_pr_observations() to service_role;

create function public.record_fam_owner_pr_observation(
  p_task_id uuid, p_pr_number integer, p_head_sha text, p_stage text,
  p_approval_kind text default null, p_merge_sha text default null, p_run_id text default null,
  p_safety_run_id text default null, p_publication_run_id text default null
) returns boolean language plpgsql security invoker set search_path = ''
as $function$
declare
  task private.fam_agent_tasks%rowtype;
  prior jsonb;
  metadata jsonb;
begin
  if p_task_id is null or p_pr_number is null or p_pr_number not between 1 and 99999999
     or p_head_sha is null or p_head_sha !~ '^[0-9a-f]{40}$'
     or p_stage is null or p_stage not in ('owner_approved','owner_rejected','pr_closed','merged','postmerge_verified') then
    return false;
  end if;
  select t.* into task from private.fam_agent_tasks t
  join private.fam_owner_request_triage r on r.agent_task_id=t.id and r.request_scope='FAM_CURRENT'
  where t.id=p_task_id and t.source='owner_request'
    and t.pr_url='https://github.com/spartakdubov059/fam-website/pull/' || p_pr_number::text
    and t.commit_sha=p_head_sha for update of t;
  if not found then return false; end if;
  if exists (
    select 1 from private.fam_agent_task_events e where e.task_id=p_task_id
      and e.actor='fam-governance-github-evidence-v1' and e.metadata->>'stage'=p_stage
      and coalesce(e.metadata->>'merge_sha','')=coalesce(p_merge_sha,'')
      and coalesce(e.metadata->>'run_id','')=coalesce(p_run_id,'')
      and coalesce(e.metadata->>'safety_run_id','')=coalesce(p_safety_run_id,'')
      and coalesce(e.metadata->>'publication_run_id','')=coalesce(p_publication_run_id,'')
  ) then return true; end if;
  if task.status <> 'awaiting_approval' then return false; end if;
  if p_stage in ('owner_approved','owner_rejected') then
    if p_approval_kind is null or p_approval_kind not in ('review','owner_comment')
       or p_merge_sha is not null or p_run_id is not null or p_safety_run_id is not null or p_publication_run_id is not null then return false; end if;
    if exists (select 1 from private.fam_agent_task_events e where e.task_id=p_task_id
      and e.actor='fam-governance-github-evidence-v1' and e.metadata->>'stage' in ('merged','postmerge_verified','owner_rejected')) then
      return false;
    end if;
  elsif p_stage='pr_closed' then
    if p_approval_kind is not null or p_merge_sha is not null or p_run_id is not null
       or p_safety_run_id is not null or p_publication_run_id is not null
       or exists (select 1 from private.fam_agent_task_events e where e.task_id=p_task_id
         and e.actor='fam-governance-github-evidence-v1' and e.metadata->>'stage' in ('merged','postmerge_verified','owner_rejected')) then
      return false;
    end if;
  elsif p_stage='merged' then
    if p_approval_kind is not null or p_merge_sha is null or p_merge_sha !~ '^[0-9a-f]{40}$' or p_run_id is not null or p_safety_run_id is not null or p_publication_run_id is not null
       or not exists (select 1 from private.fam_agent_task_events e where e.task_id=p_task_id
         and e.actor='fam-governance-github-evidence-v1' and e.metadata->>'stage'='owner_approved'
         and e.metadata->>'head_sha'=p_head_sha) then return false; end if;
  else
    if p_approval_kind is not null or p_merge_sha is null or p_merge_sha !~ '^[0-9a-f]{40}$'
       or p_run_id is null or p_run_id !~ '^[1-9][0-9]{0,19}$'
       or p_safety_run_id is null or p_safety_run_id !~ '^[1-9][0-9]{0,19}$'
       or p_publication_run_id is null or p_publication_run_id !~ '^[1-9][0-9]{0,19}$'
       or p_safety_run_id=p_run_id or p_publication_run_id in (p_run_id,p_safety_run_id) or not exists (
         select 1 from private.fam_agent_task_events e where e.task_id=p_task_id
           and e.actor='fam-governance-github-evidence-v1' and e.metadata->>'stage'='merged'
           and e.metadata->>'merge_sha'=p_merge_sha and e.metadata->>'head_sha'=p_head_sha
       ) then return false; end if;
  end if;
  metadata := pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
    'stage',p_stage,'pr_number',p_pr_number,'head_sha',p_head_sha,
    'approval_kind',p_approval_kind,'merge_sha',p_merge_sha,'run_id',p_run_id,'safety_run_id',p_safety_run_id,'publication_run_id',p_publication_run_id
  ));
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
  values (p_task_id,case when p_stage='postmerge_verified' then 'completed'
      when p_stage in ('owner_rejected','pr_closed') then 'blocked' else 'progress' end,
    'fam-governance-github-evidence-v1',
    case p_stage when 'owner_approved' then 'Владелец подтвердил точную ревизию PR.'
      when 'owner_rejected' then 'Владелец отклонил точную ревизию PR.'
      when 'pr_closed' then 'PR закрыт без объединения; решение владельца не подтверждено.'
      when 'merged' then 'GitHub подтвердил объединение одобренной ревизии.'
      else 'Проверки интеграции, безопасности и публикации прошли на точном коммите.' end, metadata);
  update private.fam_agent_tasks set updated_at=pg_catalog.now(),
    status=case when p_stage='postmerge_verified' then 'completed' when p_stage in ('owner_rejected','pr_closed') then 'blocked' else status end,
    finished_at=case when p_stage in ('postmerge_verified','owner_rejected','pr_closed') then pg_catalog.now() else finished_at end,
    result_summary=case when p_stage='postmerge_verified' then 'Проверки интеграции, безопасности и публикации подтверждены.'
      when p_stage='owner_rejected' then 'Владелец отклонил предложение.'
      when p_stage='pr_closed' then 'PR закрыт без объединения; решение владельца не подтверждено.' else result_summary end
  where id=p_task_id;
  return true;
end;
$function$;
revoke all on function public.record_fam_owner_pr_observation(uuid,integer,text,text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.record_fam_owner_pr_observation(uuid,integer,text,text,text,text,text,text,text) to service_role;

-- Extend the owner-scoped projection with confirmed stages only.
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
      when a.status='completed' then 'no_patch'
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
