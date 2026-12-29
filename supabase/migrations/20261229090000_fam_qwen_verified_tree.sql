-- Bind independently verified Git trees to the exact leased task and attempt.
-- This migration does not grant application roles new access.
begin;
create function public.advance_fam_qwen_verified_tree(
  p_task_id uuid, p_worker_id text, p_stage text, p_tree text,
  p_pr_number integer default null, p_pr_url text default null, p_commit_sha text default null
) returns boolean language plpgsql security invoker set search_path = ''
as $function$
declare
  advanced boolean;
begin
  if current_user <> 'service_role' or p_tree is null or p_tree !~ '^[0-9a-f]{40}$'
     or p_worker_id is null or p_worker_id !~ '^fam-agent-qwen-coder-v1-[1-9][0-9]{0,19}-[1-9][0-9]{0,8}$'
     or p_stage is null or p_stage not in ('qa_passed','pr_created') then
    raise exception 'invalid verified tree evidence' using errcode='22023';
  end if;
  -- A replay may acknowledge an already recorded PR only for the same tree.
  if p_stage='pr_created' and exists(select 1 from private.fam_agent_task_events e
    where e.task_id=p_task_id and e.actor ~ '^fam-agent-qwen-coder-v1-[1-9][0-9]{0,19}-[1-9][0-9]{0,8}$'
      and pg_catalog.regexp_replace(e.actor,'-[0-9]+$','')=pg_catalog.regexp_replace(p_worker_id,'-[0-9]+$','')
      and e.metadata->>'stage'='qa_tree_verified' and e.metadata->>'candidate_tree'=p_tree)
    and public.confirm_fam_qwen_pr_record(p_task_id,p_worker_id,p_pr_number,p_pr_url,p_commit_sha) then
    return true;
  end if;
  -- Serialize evidence and transitions on the task row.
  perform 1 from private.fam_agent_tasks t where t.id=p_task_id
    and t.claimed_by=p_worker_id and t.status='in_progress'
    and t.lease_expires_at>pg_catalog.now() for update;
  if not found then return false; end if;
  if p_stage='qa_passed' then
    if p_pr_number is not null or p_pr_url is not null or p_commit_sha is not null then
      raise exception 'unexpected PR evidence' using errcode='22023';
    end if;
    if exists(select 1 from private.fam_agent_task_events e where e.task_id=p_task_id
      and e.actor=p_worker_id and e.metadata->>'stage'='qa_tree_verified') then
      return exists(select 1 from private.fam_agent_task_events e where e.task_id=p_task_id
        and e.actor=p_worker_id and e.metadata->>'stage'='qa_tree_verified'
        and e.metadata->>'candidate_tree'=p_tree)
        and exists(select 1 from private.fam_agent_tasks t where t.id=p_task_id
          and t.result_summary='Независимая QA прошла; PR ещё не создан.');
    end if;
    advanced := public.advance_fam_agent_coder_task(p_task_id,p_worker_id,'qa_passed',null,null,null);
    if not advanced then return false; end if;
    insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
    values(p_task_id,'progress',p_worker_id,'Проверенное дерево зафиксировано.',
      pg_catalog.jsonb_build_object('stage','qa_tree_verified','candidate_tree',p_tree));
    return true;
  end if;
  if not exists(select 1 from private.fam_agent_task_events e where e.task_id=p_task_id
    and e.actor=p_worker_id and e.metadata->>'stage'='qa_tree_verified'
    and e.metadata->>'candidate_tree'=p_tree) then return false; end if;
  return public.advance_fam_agent_coder_task(p_task_id,p_worker_id,'pr_created',
    p_pr_number,p_pr_url,p_commit_sha);
end;
$function$;
revoke all on function public.advance_fam_qwen_verified_tree(uuid,text,text,text,integer,text,text)
  from public,anon,authenticated;
grant execute on function public.advance_fam_qwen_verified_tree(uuid,text,text,text,integer,text,text)
  to service_role;
commit;
