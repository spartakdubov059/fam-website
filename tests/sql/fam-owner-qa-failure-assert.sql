-- Synthetic tasks only. Exercise failure both before and after the QA marker.
do $test$
declare
  task_id uuid;
  worker text := 'fam-agent-qwen-coder-v1-9001-1';
  after_qa boolean;
begin
  foreach after_qa in array array[false, true] loop
    insert into private.fam_agent_tasks(
      agent_key,task_type,title,description,status,source,approval_required,
      claimed_by,lease_expires_at,result_summary
    ) values (
      'technical','coder_patch_request','Synthetic QA transition','Synthetic test only',
      'in_progress','system',false,worker,now()+interval '30 minutes',
      'Задание принято локальным анализатором; независимая QA ещё не подтверждена.'
    ) returning id into task_id;
    if not public.advance_fam_agent_coder_task(task_id,worker,'model_generated',null) then
      raise exception 'Synthetic model stage rejected';
    end if;
    if after_qa and not public.advance_fam_agent_coder_task(task_id,worker,'qa_passed',null) then
      raise exception 'Synthetic QA stage rejected';
    end if;
    if public.advance_fam_agent_coder_task(task_id,'fam-agent-qwen-coder-v1-9002-1','qa_failed',null) then
      raise exception 'Another run changed the task';
    end if;
    if not public.advance_fam_agent_coder_task(task_id,worker,'qa_failed',null) then
      raise exception 'QA failure was not recorded';
    end if;
    if not exists (select 1 from private.fam_agent_tasks where id=task_id and status='blocked') then
      raise exception 'QA failure did not block the task';
    end if;
    if public.advance_fam_agent_coder_task(task_id,worker,'qa_failed',null) then
      raise exception 'Repeated QA failure unexpectedly changed the task';
    end if;
  end loop;
end
$test$;
\echo FAM_OWNER_QA_FAILURE_PASSED
