insert into private.fam_agent_tasks (
  id, agent_key, task_type, approval_required, source, status, claimed_by, lease_expires_at
) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'technical', 'coder_patch_request', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1', now() + interval '1 hour'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'technical', 'coder_patch_request', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1', now() + interval '1 hour'),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'technical', 'coder_patch_request', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1', now() + interval '1 hour');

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

insert into private.fam_agent_tasks (
  id, agent_key, task_type, title, description, approval_required, source, status, claimed_by, lease_expires_at
) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'technical', 'coder_patch_request', 'Synthetic QA failure before pass', 'Synthetic task fixture with no user data.', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1', now() + interval '1 hour'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'technical', 'coder_patch_request', 'Synthetic QA failure after pass', 'Synthetic task fixture with no user data.', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1', now() + interval '1 hour'),
  ('cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'technical', 'coder_patch_request', 'Synthetic PR evidence', 'Synthetic task fixture with no user data.', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1', now() + interval '1 hour')
on conflict (id) do nothing;

set role service_role;
do $check$
declare
  before_qa uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  after_qa uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  with_pr uuid := 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
begin
  if not public.start_fam_agent_coder_task(before_qa, 'fam-agent-qwen-coder-v1', 1800)
     or not public.advance_fam_agent_coder_task(before_qa, 'fam-agent-qwen-coder-v1', 'model_generated', null)
     or not public.advance_fam_agent_coder_task(before_qa, 'fam-agent-qwen-coder-v1', 'qa_failed', null) then
    raise exception 'QA failure before qa_passed was not recorded';
  end if;

  if not public.start_fam_agent_coder_task(after_qa, 'fam-agent-qwen-coder-v1', 1800)
     or not public.advance_fam_agent_coder_task(after_qa, 'fam-agent-qwen-coder-v1', 'model_generated', null)
     or not public.advance_fam_agent_coder_task(after_qa, 'fam-agent-qwen-coder-v1', 'qa_passed', null)
     or not public.advance_fam_agent_coder_task(after_qa, 'fam-agent-qwen-coder-v1', 'qa_failed', null) then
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

  if not public.start_fam_agent_coder_task(with_pr, 'fam-agent-qwen-coder-v1', 1800)
     or not public.advance_fam_agent_coder_task(with_pr, 'fam-agent-qwen-coder-v1', 'model_generated', null)
     or not public.advance_fam_agent_coder_task(with_pr, 'fam-agent-qwen-coder-v1', 'qa_passed', null)
     or not public.advance_fam_agent_coder_task(
       with_pr, 'fam-agent-qwen-coder-v1', 'pr_created', 42,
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
      with_pr, 'fam-agent-qwen-coder-v1', 'pr_created', 42,
      'https://github.com/example.invalid/other/pull/42',
      'not-a-commit-sha'
    );
    raise exception 'Invalid PR evidence was accepted';
  exception when others then
    if sqlerrm = 'Invalid PR evidence was accepted' then raise; end if;
  end;
end;
$check$;
reset role;
