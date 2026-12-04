insert into private.fam_agent_tasks (
  id, agent_key, task_type, approval_required, source, status, claimed_by, lease_expires_at
) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'technical', 'coder_patch_request', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1-1001-1', now() + interval '1 hour'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'technical', 'coder_patch_request', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1-1001-1', now() + interval '1 hour'),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'technical', 'coder_patch_request', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1-1001-1', now() + interval '1 hour'),
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'technical', 'coder_patch_request', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1-1001-1', now() + interval '1 hour'),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'technical', 'coder_patch_request', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1-1001-1', now() + interval '1 hour');

do $permissions$
begin
  if has_function_privilege('anon', 'public.advance_fam_agent_coder_task(uuid,text,text,integer,text,text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.advance_fam_agent_coder_task(uuid,text,text,integer,text,text)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.advance_fam_agent_coder_task(uuid,text,text,integer,text,text)', 'EXECUTE') then
    raise exception 'Unexpected Qwen lifecycle RPC grants';
  end if;
  if to_regprocedure('public.advance_fam_agent_coder_task(uuid,text,text,integer)') is not null then
    raise exception 'Obsolete Qwen lifecycle RPC overload remains available';
  end if;
end;
$permissions$;

set role service_role;
do $check$
declare
  before_qa uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  after_qa uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  with_pr uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  without_pr_evidence uuid := 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
begin
  if not public.start_fam_agent_coder_task(before_qa, 'fam-agent-qwen-coder-v1-1001-1', 1800)
     or not public.advance_fam_agent_coder_task(before_qa, 'fam-agent-qwen-coder-v1-1001-1', 'model_generated', null)
     or not public.advance_fam_agent_coder_task(before_qa, 'fam-agent-qwen-coder-v1-1001-1', 'qa_failed', null) then
    raise exception 'QA failure before qa_passed was not recorded';
  end if;

  if not public.start_fam_agent_coder_task(after_qa, 'fam-agent-qwen-coder-v1-1001-1', 1800)
     or not public.advance_fam_agent_coder_task(after_qa, 'fam-agent-qwen-coder-v1-1001-1', 'model_generated', null)
     or not public.advance_fam_agent_coder_task(after_qa, 'fam-agent-qwen-coder-v1-1001-1', 'qa_passed', null)
     or not public.advance_fam_agent_coder_task(after_qa, 'fam-agent-qwen-coder-v1-1001-1', 'qa_failed', null) then
    raise exception 'QA failure after qa_passed was not recorded';
  end if;

  if exists (
    select 1 from private.fam_agent_tasks
    where id in (before_qa, after_qa)
      and (status <> 'blocked'
        or result_summary <> 'Независимая QA не прошла; изменение не считается выполненным.'
        or claimed_by is not null or claimed_at is not null or lease_expires_at is not null)
  ) then
    raise exception 'QA failure left a task active or did not record blocked state';
  end if;

  if (select count(*) from private.fam_agent_task_events
      where task_id in (before_qa, after_qa) and event_type = 'blocked'
        and metadata->>'stage' = 'qa_failed') <> 2 then
    raise exception 'QA failure audit events missing';
  end if;

  if not public.start_fam_agent_coder_task(with_pr, 'fam-agent-qwen-coder-v1-1001-1', 1800)
     or not public.advance_fam_agent_coder_task(with_pr, 'fam-agent-qwen-coder-v1-1001-1', 'model_generated', null)
     or not public.advance_fam_agent_coder_task(with_pr, 'fam-agent-qwen-coder-v1-1001-1', 'qa_passed', null)
     or not public.advance_fam_agent_coder_task(
       with_pr, 'fam-agent-qwen-coder-v1-1001-1', 'pr_created', 42,
       'https://github.com/spartakdubov059/fam-website/pull/42',
       '0123456789abcdef0123456789abcdef01234567'
     ) then
    raise exception 'PR metadata was not recorded with the lifecycle stage';
  end if;

  if not exists (
    select 1 from private.fam_agent_task_events
    where task_id = with_pr and event_type = 'progress'
      and metadata->>'stage' = 'pr_created'
      and metadata->>'pr_number' = '42'
      and metadata->>'pr_url' = 'https://github.com/spartakdubov059/fam-website/pull/42'
      and metadata->>'commit_sha' = '0123456789abcdef0123456789abcdef01234567'
  ) then
    raise exception 'PR URL or commit SHA missing from lifecycle audit event';
  end if;
  if not exists (
    select 1 from private.fam_agent_tasks
    where id = with_pr
      and status = 'awaiting_approval'
      and claimed_by is null and claimed_at is null and lease_expires_at is null
      and pr_url = 'https://github.com/spartakdubov059/fam-website/pull/42'
      and commit_sha = '0123456789abcdef0123456789abcdef01234567'
  ) then
    raise exception 'PR URL or commit SHA missing from task row';
  end if;

  begin
    perform public.advance_fam_agent_coder_task(
      with_pr, 'fam-agent-qwen-coder-v1-1001-1', 'pr_created', 42,
      'https://github.com/example.invalid/other/pull/42',
      'not-a-commit-sha'
    );
    raise exception 'Invalid PR evidence was accepted';
  exception when others then
    if sqlerrm = 'Invalid PR evidence was accepted' then raise; end if;
  end;

  if not public.start_fam_agent_coder_task(without_pr_evidence, 'fam-agent-qwen-coder-v1-1001-1', 1800)
     or not public.advance_fam_agent_coder_task(without_pr_evidence, 'fam-agent-qwen-coder-v1-1001-1', 'model_generated', null)
     or not public.advance_fam_agent_coder_task(without_pr_evidence, 'fam-agent-qwen-coder-v1-1001-1', 'qa_passed', null) then
    raise exception 'Task without PR evidence did not reach independent QA';
  end if;

  begin
    perform public.advance_fam_agent_coder_task(
      without_pr_evidence, 'fam-agent-qwen-coder-v1-1001-1', 'pr_created', 43, null, null
    );
    raise exception 'PR stage without URL and commit SHA was accepted';
  exception when others then
    if sqlerrm = 'PR stage without URL and commit SHA was accepted' then raise; end if;
  end;

  if not exists (
    select 1 from private.fam_agent_tasks
    where id = without_pr_evidence
      and status = 'in_progress'
      and result_summary = 'Независимая QA прошла; PR ещё не создан.'
      and pr_url is null and commit_sha is null
      and claimed_by = 'fam-agent-qwen-coder-v1-1001-1'
      and lease_expires_at > now()
  ) or exists (
    select 1 from private.fam_agent_task_events
    where task_id = without_pr_evidence and metadata->>'stage' = 'pr_created'
  ) then
    raise exception 'Rejected PR evidence changed task state or audit history';
  end if;

  if not public.advance_fam_agent_coder_task(
    without_pr_evidence, 'fam-agent-qwen-coder-v1-1001-1', 'qa_failed', null
  ) then
    raise exception 'Task was not safely closed after rejected PR evidence';
  end if;
end;
$check$;
reset role;

-- A re-claimed task receives a new run-scoped owner. The prior run cannot
-- heartbeat, advance or finish it even though the task ID is unchanged.
set role service_role;
insert into private.fam_agent_tasks (
  id, agent_key, task_type, approval_required, source, status, result_summary,
  claimed_by, claimed_at, lease_expires_at
) values (
  'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'technical', 'coder_patch_request', false,
  'system', 'claimed', 'Задание принято локальным анализатором; независимая QA ещё не подтверждена.',
  'fam-agent-qwen-coder-v1-1001-1', now() - interval '3 hours', now() + interval '1 hour'
) on conflict (id) do update set
  status = excluded.status,
  result_summary = excluded.result_summary,
  claimed_by = excluded.claimed_by,
  claimed_at = excluded.claimed_at,
  lease_expires_at = excluded.lease_expires_at;

do $fencing$
declare
  task_id uuid := 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  old_worker text := 'fam-agent-qwen-coder-v1-1001-1';
  new_worker text := 'fam-agent-qwen-coder-v1-1002-1';
begin
  if not public.start_fam_agent_coder_task(task_id, old_worker, 1800) then
    raise exception 'Initial Qwen run did not start';
  end if;

  update private.fam_agent_tasks
  set lease_expires_at = now() - interval '1 second'
  where id = task_id;

  -- Model the next claim attempt replacing the lease owner.
  update private.fam_agent_tasks
  set status = 'in_progress', claimed_by = new_worker,
      claimed_at = now(), lease_expires_at = now() + interval '1 hour'
  where id = task_id and lease_expires_at <= now();

  if public.heartbeat_fam_agent_coder_task(task_id, old_worker, 1800) then
    raise exception 'Stale Qwen run renewed a later run lease';
  end if;
  if public.advance_fam_agent_coder_task(task_id, old_worker, 'model_no_patch', null) then
    raise exception 'Stale Qwen run advanced a later run task';
  end if;
  if public.finish_fam_agent_coder_task(task_id, old_worker, 'model_no_patch') then
    raise exception 'Stale Qwen run finished a later run task';
  end if;
  if not public.heartbeat_fam_agent_coder_task(task_id, new_worker, 1800) then
    raise exception 'Current Qwen run could not renew its own lease';
  end if;
  if not exists (
    select 1 from private.fam_agent_tasks
    where id = task_id and status = 'in_progress' and claimed_by = new_worker
  ) then
    raise exception 'Stale Qwen calls changed the current task state';
  end if;
end;
$fencing$;
reset role;
