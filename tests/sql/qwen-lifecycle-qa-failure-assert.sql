insert into private.fam_agent_tasks (
  id, agent_key, task_type, approval_required, source, status, claimed_by, lease_expires_at
) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'technical', 'coder_patch_request', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1', now() + interval '1 hour'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'technical', 'coder_patch_request', false, 'system', 'claimed', 'fam-agent-qwen-coder-v1', now() + interval '1 hour');

do $permissions$
begin
  if has_function_privilege('anon', 'public.advance_fam_agent_coder_task(uuid,text,text,integer)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.advance_fam_agent_coder_task(uuid,text,text,integer)', 'EXECUTE')
     or not has_function_privilege('service_role', 'public.advance_fam_agent_coder_task(uuid,text,text,integer)', 'EXECUTE') then
    raise exception 'Unexpected Qwen lifecycle RPC grants';
  end if;
end;
$permissions$;

set role service_role;
do $check$
declare
  before_qa uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  after_qa uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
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
end;
$check$;
reset role;
