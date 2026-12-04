insert into private.fam_agent_tasks (
  id, agent_key, task_type, title, description, approval_required, source, status, claimed_by, lease_expires_at
) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'technical', 'coder_patch_request', 'Synthetic lifecycle task', 'Disposable Qwen lifecycle regression fixture.', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1-1001-1', now() + interval '1 hour'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'technical', 'coder_patch_request', 'Synthetic lifecycle task', 'Disposable Qwen lifecycle regression fixture.', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1-1001-1', now() + interval '1 hour'),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'technical', 'coder_patch_request', 'Synthetic lifecycle task', 'Disposable Qwen lifecycle regression fixture.', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1-1001-1', now() + interval '1 hour'),
  ('dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'technical', 'coder_patch_request', 'Synthetic lifecycle task', 'Disposable Qwen lifecycle regression fixture.', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1-1001-1', now() + interval '1 hour'),
  ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'technical', 'coder_patch_request', 'Synthetic lifecycle task', 'Disposable Qwen lifecycle regression fixture.', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1-1001-1', now() + interval '1 hour'),
  ('ffffffff-ffff-4fff-8fff-ffffffffffff', 'technical', 'coder_patch_request', 'Synthetic lifecycle task', 'Disposable Qwen lifecycle regression fixture.', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1-1001-1', now() + interval '1 hour'),
  ('99999999-9999-4999-8999-999999999999', 'technical', 'coder_patch_request', 'Synthetic lifecycle task', 'Disposable Qwen lifecycle regression fixture.', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1-1001-1', now() + interval '1 hour'),
  ('88888888-8888-4888-8888-888888888888', 'technical', 'coder_patch_request', 'Synthetic lifecycle task', 'Disposable Qwen lifecycle regression fixture.', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1-1001-1', now() + interval '1 hour'),
  ('77777777-7777-4777-8777-777777777777', 'technical', 'coder_patch_request', 'Synthetic no-patch audit', 'Disposable result-code regression fixture.', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1-1001-1', now() + interval '1 hour'),
  ('66666666-6666-4666-8666-666666666666', 'technical', 'coder_patch_request', 'Synthetic failure audit', 'Disposable result-code regression fixture.', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1-1001-1', now() + interval '1 hour');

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
do $key_role$
begin
  if current_setting('request.jwt.claim.role', true) is not null then
    raise exception 'Opaque-key lifecycle test unexpectedly has a JWT role claim';
  end if;
  if current_user is distinct from 'service_role' then
    raise exception 'Lifecycle RPC fixture is not running as the effective service_role';
  end if;
end;
$key_role$;
do $check$
declare
  before_qa uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  after_qa uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  with_pr uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  without_pr_evidence uuid := 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  ci_failed uuid := 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  qa_unavailable uuid := '99999999-9999-4999-8999-999999999999';
  pr_creation_failed uuid := '88888888-8888-4888-8888-888888888888';
  no_patch_finished boolean;
  model_failed_finished boolean;
begin
  if has_function_privilege('anon', 'public.start_fam_agent_coder_task(uuid,text,integer)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.start_fam_agent_coder_task(uuid,text,integer)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.start_fam_agent_coder_task(uuid,text,integer)', 'EXECUTE')
     or has_function_privilege('anon', 'public.heartbeat_fam_agent_coder_task(uuid,text,integer)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.heartbeat_fam_agent_coder_task(uuid,text,integer)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.heartbeat_fam_agent_coder_task(uuid,text,integer)', 'EXECUTE')
     or has_function_privilege('anon', 'public.finish_fam_agent_coder_task(uuid,text,text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.finish_fam_agent_coder_task(uuid,text,text)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.finish_fam_agent_coder_task(uuid,text,text)', 'EXECUTE') then
    raise exception 'Lifecycle RPC grants do not match the service_role-only contract';
  end if;

  no_patch_finished := public.finish_fam_agent_coder_task(
    '77777777-7777-4777-8777-777777777777',
    'fam-agent-qwen-coder-v1-1001-1', 'model_no_patch'
  );
  if not no_patch_finished or not exists (
    select 1 from private.fam_agent_tasks
    where id = '77777777-7777-4777-8777-777777777777' and status = 'completed'
  ) or not exists (
    select 1 from private.fam_agent_task_events
    where task_id = '77777777-7777-4777-8777-777777777777'
      and event_type = 'completed' and metadata->>'result_code' = 'model_no_patch'
  ) then
    raise exception 'No-patch completion audit mismatch: task status %, matching events %, finish function contains fixed result audit %',
      (select status from private.fam_agent_tasks where id = '77777777-7777-4777-8777-777777777777'),
      (select coalesce(pg_catalog.jsonb_agg(metadata), '[]'::jsonb)::text
        from private.fam_agent_task_events
        where task_id = '77777777-7777-4777-8777-777777777777' and event_type = 'completed'),
      pg_catalog.strpos(
        pg_catalog.pg_get_functiondef('public.finish_fam_agent_coder_task(uuid,text,text)'::pg_catalog.regprocedure),
        'jsonb_build_object(''result_code'',p_result_code)'
      ) > 0;
  end if;

  model_failed_finished := public.finish_fam_agent_coder_task(
    '66666666-6666-4666-8666-666666666666',
    'fam-agent-qwen-coder-v1-1001-1', 'model_failed'
  );
  if not model_failed_finished or not exists (
    select 1 from private.fam_agent_tasks
    where id = '66666666-6666-4666-8666-666666666666' and status = 'failed'
  ) or not exists (
    select 1 from private.fam_agent_task_events
    where task_id = '66666666-6666-4666-8666-666666666666'
      and event_type = 'failed' and metadata->>'result_code' = 'model_failed'
  ) then
    raise exception 'Model failure did not record its fixed result code';
  end if;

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

  if not public.start_fam_agent_coder_task(ci_failed, 'fam-agent-qwen-coder-v1-1001-1', 1800)
     or not public.advance_fam_agent_coder_task(ci_failed, 'fam-agent-qwen-coder-v1-1001-1', 'model_generated', null)
     or not public.advance_fam_agent_coder_task(ci_failed, 'fam-agent-qwen-coder-v1-1001-1', 'qa_passed', null)
     or not public.advance_fam_agent_coder_task(
       ci_failed, 'fam-agent-qwen-coder-v1-1001-1', 'pr_ci_failed', 44,
       'https://github.com/spartakdubov059/fam-website/pull/44',
       '1123456789abcdef0123456789abcdef01234567'
     ) then
    raise exception 'Confirmed PR CI failure was not recorded';
  end if;
  if not exists (
    select 1 from private.fam_agent_task_events
    where task_id = ci_failed and event_type = 'progress'
      and metadata->>'stage' = 'pr_created' and metadata->>'pr_number' = '44'
      and metadata->>'pr_url' = 'https://github.com/spartakdubov059/fam-website/pull/44'
      and metadata->>'commit_sha' = '1123456789abcdef0123456789abcdef01234567'
  ) or not exists (
    select 1 from private.fam_agent_task_events
    where task_id = ci_failed and event_type = 'blocked'
      and metadata->>'stage' = 'pr_ci_failed' and metadata->>'pr_number' = '44'
      and metadata->>'pr_url' = 'https://github.com/spartakdubov059/fam-website/pull/44'
      and metadata->>'commit_sha' = '1123456789abcdef0123456789abcdef01234567'
  ) or not exists (
    select 1 from private.fam_agent_tasks
    where id = ci_failed and status = 'blocked' and claimed_by is null
      and lease_expires_at is null
      and pr_url = 'https://github.com/spartakdubov059/fam-website/pull/44'
      and commit_sha = '1123456789abcdef0123456789abcdef01234567'
  ) then
    raise exception 'CI failure did not retain exact PR evidence and prior pr_created stage';
  end if;

  if not public.start_fam_agent_coder_task(qa_unavailable, 'fam-agent-qwen-coder-v1-1001-1', 1800)
     or not public.advance_fam_agent_coder_task(qa_unavailable, 'fam-agent-qwen-coder-v1-1001-1', 'model_generated', null)
     or not public.advance_fam_agent_coder_task(qa_unavailable, 'fam-agent-qwen-coder-v1-1001-1', 'qa_unavailable', null) then
    raise exception 'Unavailable independent QA was not recorded';
  end if;
  if not exists (
    select 1 from private.fam_agent_tasks
    where id = qa_unavailable and status = 'blocked' and claimed_by is null
      and lease_expires_at is null
      and result_summary = 'Независимая QA не состоялась из-за сбоя среды; качество изменения не установлено.'
  ) or not exists (
    select 1 from private.fam_agent_task_events
    where task_id = qa_unavailable and event_type = 'blocked'
      and metadata->>'stage' = 'qa_unavailable'
  ) then
    raise exception 'Unavailable QA was reported as success or left active';
  end if;

  if not public.start_fam_agent_coder_task(pr_creation_failed, 'fam-agent-qwen-coder-v1-1001-1', 1800)
     or not public.advance_fam_agent_coder_task(pr_creation_failed, 'fam-agent-qwen-coder-v1-1001-1', 'model_generated', null)
     or not public.advance_fam_agent_coder_task(pr_creation_failed, 'fam-agent-qwen-coder-v1-1001-1', 'qa_passed', null)
     or not public.advance_fam_agent_coder_task(pr_creation_failed, 'fam-agent-qwen-coder-v1-1001-1', 'pr_creation_failed', null) then
    raise exception 'PR creation failure was not recorded after independent QA';
  end if;
  if not exists (
    select 1 from private.fam_agent_tasks
    where id = pr_creation_failed and status = 'failed' and claimed_by is null
      and lease_expires_at is null and finished_at is not null
      and result_summary = 'Независимая QA прошла, но подготовка PR не завершилась; задание остановлено без повтора Qwen.'
  ) or not exists (
    select 1 from private.fam_agent_task_events
    where task_id = pr_creation_failed and event_type = 'failed'
      and metadata->>'stage' = 'pr_creation_failed'
  ) then
    raise exception 'PR creation failure left the task active or marked it successful';
  end if;
end;
$check$;
reset role;

-- A re-claimed task receives a new run-scoped owner. The prior run cannot
-- heartbeat, advance or finish it even though the task ID is unchanged.
set role service_role;
insert into private.fam_agent_tasks (
  id, agent_key, task_type, title, description, approval_required, source, status, result_summary,
  claimed_by, claimed_at, lease_expires_at
) values (
  'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'technical', 'coder_patch_request',
  'Synthetic lifecycle retry', 'Disposable retry fencing regression fixture.', false,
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
