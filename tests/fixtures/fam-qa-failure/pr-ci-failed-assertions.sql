insert into private.fam_agent_tasks
  (id,agent_key,task_type,approval_required,source,status,result_summary,
   claimed_by,claimed_at,lease_expires_at,updated_at)
values
  ('00000000-0000-4000-8000-000000000012','technical','coder_patch_request',false,'system','in_progress',
   'Независимая QA прошла; PR ещё не создан.',
   'fam-agent-qwen-coder-v1',now(),now()+interval '1 hour',now());

insert into private.fam_agent_tasks
  (id,agent_key,task_type,approval_required,source,status,result_summary,updated_at)
values
  ('00000000-0000-4000-8000-000000000014','technical','coder_patch_request',false,'system','blocked',
   'Независимая QA не прошла; изменение не считается выполненным.',now());
insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
values ('00000000-0000-4000-8000-000000000014','progress','fam-agent-integrator-v1','Связанный PR',
  '{"stage":"pr_created","pr_number":236}');

set role service_role;
do $$
declare task constant uuid := '00000000-0000-4000-8000-000000000012';
begin
  if public.advance_fam_agent_coder_task(task,'fam-agent-qwen-coder-v1','pr_ci_failed',234) is distinct from true then
    raise exception 'PR CI failure was not recorded';
  end if;
  if not exists(select 1 from private.fam_agent_tasks where id=task and status='blocked'
      and result_summary='PR создан, но его независимый CI не прошёл; исправление не считается внедрённым.'
      and claimed_by is null and claimed_at is null and lease_expires_at is null) then
    raise exception 'PR CI failure did not block and release the task';
  end if;
  if (select count(*) from private.fam_agent_task_events where task_id=task
      and event_type='progress' and metadata->>'stage'='pr_created'
      and metadata->>'pr_number'='234') <> 1 then
    raise exception 'PR creation was not retained before the CI failure';
  end if;
  if (select count(*) from private.fam_agent_task_events where task_id=task
      and event_type='blocked' and metadata->>'stage'='pr_ci_failed'
      and metadata->>'pr_number'='234') <> 1 then
    raise exception 'PR CI failure evidence or PR number is missing';
  end if;
  if exists(select 1 from private.fam_agent_task_events where task_id=task
      and metadata->>'stage' in ('qa_failed','qa_passed')) then
    raise exception 'PR CI failure was misreported as QA result';
  end if;
  if public.advance_fam_agent_coder_task(task,'fam-agent-qwen-coder-v1','pr_ci_failed',234) is distinct from false then
    raise exception 'Repeated PR CI failure was accepted';
  end if;
  -- The Qwen attempt remains blocked; only the Integrator may resume the
  -- exact PR lifecycle after GitHub confirms the failed check was corrected.
  if public.resolve_fam_agent_coder_lifecycle(task,'fam-agent-integrator-v1','owner_approved',234,repeat('a',40)) is distinct from true
      or public.resolve_fam_agent_coder_lifecycle(task,'fam-agent-integrator-v1','merged',234,repeat('a',40),repeat('b',40)) is distinct from true
      or public.resolve_fam_agent_coder_lifecycle(task,'fam-agent-integrator-v1','postmerge_verified',234,repeat('a',40),repeat('b',40)) is distinct from true then
    raise exception 'Integrator could not resume the exact PR lifecycle after CI recovery';
  end if;
  if not exists(select 1 from private.fam_agent_tasks where id=task and status='completed'
      and claimed_by is null and lease_expires_at is null and payload->>'lifecycle_state'='completed') then
    raise exception 'Recovered PR lifecycle did not complete without reclaiming Qwen';
  end if;
  if (select count(*) from private.fam_agent_task_events where task_id=task) <> 5 then
    raise exception 'Recovery lifecycle evidence was duplicated or lost';
  end if;
  if public.resolve_fam_agent_coder_lifecycle('00000000-0000-4000-8000-000000000014',
      'fam-agent-integrator-v1','owner_approved',236,repeat('e',40)) is distinct from false then
    raise exception 'An unrelated blocked task was accepted for lifecycle recovery';
  end if;
  if public.advance_fam_agent_coder_task('00000000-0000-4000-8000-000000000014',
      'fam-agent-qwen-coder-v1','pr_creation_failed') is distinct from false then
    raise exception 'A QA-failed task was mislabeled as a PR-creation failure';
  end if;
end $$;
reset role;

insert into private.fam_agent_tasks
  (id,agent_key,task_type,approval_required,source,status,result_summary,
   claimed_by,claimed_at,lease_expires_at,updated_at)
values
  ('00000000-0000-4000-8000-000000000015','technical','coder_patch_request',false,'system','in_progress',
   'Независимая QA прошла; PR ещё не создан.',
   'fam-agent-qwen-coder-v1',now(),now()+interval '1 hour',now());

set role service_role;
do $$
declare task constant uuid := '00000000-0000-4000-8000-000000000015';
begin
  if public.advance_fam_agent_coder_task(task,'fam-agent-qwen-coder-v1','pr_creation_failed') is distinct from true then
    raise exception 'PR creation failure after QA was not recorded';
  end if;
  if not exists(select 1 from private.fam_agent_tasks where id=task and status='failed'
      and result_summary='Независимая QA прошла, но подготовка PR не завершилась; задание остановлено без повтора Qwen.'
      and claimed_by is null and claimed_at is null and lease_expires_at is null and finished_at is not null) then
    raise exception 'PR creation failure did not stop the task and clear its lease';
  end if;
  if (select count(*) from private.fam_agent_task_events where task_id=task
      and event_type='failed' and metadata->>'stage'='pr_creation_failed') <> 1 then
    raise exception 'Explicit PR creation failure evidence was not retained';
  end if;
  if public.advance_fam_agent_coder_task(task,'fam-agent-qwen-coder-v1','pr_creation_failed') is distinct from false then
    raise exception 'Repeated PR creation failure was accepted';
  end if;
  if public.resolve_fam_agent_coder_lifecycle(task,'fam-agent-integrator-v1','owner_approved',237,repeat('f',40)) is distinct from false then
    raise exception 'A task without a PR entered the owner approval lifecycle';
  end if;
  if exists(select 1 from private.fam_agent_task_events where task_id=task and metadata->>'stage'='pr_created') then
    raise exception 'PR creation failure was reported as a created PR';
  end if;
end $$;
reset role;

select 'PASS: PR-CI recovery is exact; QA and PR-creation failures remain distinct and terminal' as result;
