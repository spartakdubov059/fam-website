insert into private.fam_agent_tasks
  (id,agent_key,task_type,approval_required,source,status,result_summary,
   claimed_by,claimed_at,lease_expires_at,updated_at)
values
  ('00000000-0000-4000-8000-000000000013','technical','coder_patch_request',false,'system','in_progress',
   'Независимая QA прошла; PR ещё не создан.',
   'fam-agent-qwen-coder-v1',now(),now()+interval '1 hour',now());

do $$
declare task constant uuid := '00000000-0000-4000-8000-000000000013';
begin
  if public.advance_fam_agent_coder_task(task,'fam-agent-qwen-coder-v1','pr_ci_failed',235) is distinct from true then
    raise exception 'Reapplied migration did not accept PR CI failure';
  end if;
  if (select count(*) from private.fam_agent_task_events where task_id=task
      and event_type='blocked' and metadata->>'stage'='pr_ci_failed' and metadata->>'pr_number'='235') <> 1 then
    raise exception 'Reapplied migration omitted PR CI failure evidence';
  end if;
  if public.resolve_fam_agent_coder_lifecycle(task,'fam-agent-integrator-v1','owner_approved',235,repeat('c',40)) is distinct from true
      or public.resolve_fam_agent_coder_lifecycle(task,'fam-agent-integrator-v1','merged',235,repeat('c',40),repeat('d',40)) is distinct from true
      or public.resolve_fam_agent_coder_lifecycle(task,'fam-agent-integrator-v1','postmerge_verified',235,repeat('c',40),repeat('d',40)) is distinct from true then
    raise exception 'Reapplied resolver could not finish exact PR lifecycle after CI recovery';
  end if;
  if not exists(select 1 from private.fam_agent_tasks where id=task and status='completed'
      and claimed_by is null and lease_expires_at is null and payload->>'lifecycle_state'='completed') then
    raise exception 'Reapplied lifecycle did not complete without reclaiming Qwen';
  end if;
end $$;

insert into private.fam_agent_tasks
  (id,agent_key,task_type,approval_required,source,status,result_summary,
   claimed_by,claimed_at,lease_expires_at,updated_at)
values
  ('00000000-0000-4000-8000-000000000016','technical','coder_patch_request',false,'system','in_progress',
   'Независимая QA прошла; PR ещё не создан.',
   'fam-agent-qwen-coder-v1',now(),now()+interval '1 hour',now());

do $$
declare task constant uuid := '00000000-0000-4000-8000-000000000016';
begin
  if public.advance_fam_agent_coder_task(task,'fam-agent-qwen-coder-v1','pr_creation_failed') is distinct from true then
    raise exception 'Reapplied migration rejected PR creation failure';
  end if;
  if not exists(select 1 from private.fam_agent_tasks where id=task and status='failed'
      and claimed_by is null and lease_expires_at is null and finished_at is not null) then
    raise exception 'Reapplied PR creation failure did not stop without lease';
  end if;
  if (select count(*) from private.fam_agent_task_events where task_id=task
      and event_type='failed' and metadata->>'stage'='pr_creation_failed') <> 1 then
    raise exception 'Reapplied PR creation failure evidence is missing';
  end if;
end $$;

select 'PASS: reapply recovers PR CI lifecycle and explicitly stops PR-creation failures without rerunning Qwen' as result;
