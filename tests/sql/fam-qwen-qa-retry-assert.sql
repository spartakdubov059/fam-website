-- Synthetic QA failure and one retry. All writes are rolled back.
begin;
do $test$
declare task_id uuid; first_worker text := 'fam-agent-qwen-coder-v1-9001-1';
  next_worker text := 'fam-agent-qwen-coder-v1-9002-1';
begin
  if has_function_privilege('authenticated','public.schedule_fam_qwen_qa_retry(uuid,text,text)','execute')
     or has_function_privilege('anon','public.get_fam_qwen_qa_retry_hint(uuid,text)','execute') then
    raise exception 'QA retry RPC exposed';
  end if;
  insert into private.fam_agent_tasks(agent_key,task_type,title,description,status,source,approval_required,
    claimed_by,lease_expires_at,result_summary,attempt_count,max_attempts)
  values ('technical','coder_patch_request','Synthetic QA retry','Synthetic test only','in_progress','system',false,
    first_worker,now()+interval '30 minutes','Задание принято локальным анализатором; независимая QA ещё не подтверждена.',1,2)
  returning id into task_id;
  if not public.advance_fam_agent_coder_task(task_id,first_worker,'model_generated',null)
     or not public.advance_fam_agent_coder_task(task_id,first_worker,'qa_failed',null) then
    raise exception 'Synthetic QA failure not recorded';
  end if;
  if public.schedule_fam_qwen_qa_retry(task_id,next_worker,'regression_tests')
     or public.schedule_fam_qwen_qa_retry(task_id,first_worker,'raw logs') then
    raise exception 'Untrusted retry accepted';
  end if;
  if not public.schedule_fam_qwen_qa_retry(task_id,first_worker,'regression_tests')
     or public.schedule_fam_qwen_qa_retry(task_id,first_worker,'regression_tests') then
    raise exception 'Retry not bounded or not idempotent';
  end if;
  update private.fam_agent_tasks set status='claimed',claimed_by=next_worker,
    lease_expires_at=now()+interval '30 minutes',attempt_count=2 where id=task_id;
  if public.get_fam_qwen_qa_retry_hint(task_id,next_worker) is distinct from 'regression_tests'
     or public.get_fam_qwen_qa_retry_hint(task_id,first_worker) is not null then
    raise exception 'QA hint not fenced';
  end if;
  update private.fam_agent_tasks set status='in_progress',
    result_summary='Задание принято локальным анализатором; независимая QA ещё не подтверждена.' where id=task_id;
  if not public.advance_fam_agent_coder_task(task_id,next_worker,'model_generated',null)
     or not public.advance_fam_agent_coder_task(task_id,next_worker,'qa_failed',null)
     or public.schedule_fam_qwen_qa_retry(task_id,next_worker,'regression_tests') then
    raise exception 'Retry attempt limit not enforced';
  end if;
end;
$test$;
rollback;
\echo FAM_QWEN_QA_RETRY_PASSED
