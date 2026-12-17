-- Only synthetic tasks; the transaction is always rolled back.
begin;
insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,source,
  approval_required,claimed_by,lease_expires_at,attempt_count,max_attempts)
values
 ('a1000000-0000-4000-8000-000000000001','technical','coder_patch_request','Synthetic Qwen','Synthetic lease only',
  'in_progress','scheduled_audit',false,'fam-agent-qwen-coder-v1-123-1',now()-interval '1 minute',2,2),
 ('a1000000-0000-4000-8000-000000000002','quality','queue_health_check','Synthetic worker','Synthetic lease only',
  'in_progress','system',false,'fam-agent-worker-v1',now()-interval '1 minute',2,2),
 ('a1000000-0000-4000-8000-000000000003','technical','system_health_check','Synthetic approval','Synthetic lease only',
  'in_progress','manual',true,'other-worker',now()-interval '1 minute',2,2);
select * from public.claim_fam_agent_tasks('fam-agent-worker-v1',1,120);
do $test$
begin
  if not exists (select 1 from private.fam_agent_tasks where id='a1000000-0000-4000-8000-000000000001'
      and status='in_progress' and claimed_by='fam-agent-qwen-coder-v1-123-1') or
     not exists (select 1 from private.fam_agent_tasks where id='a1000000-0000-4000-8000-000000000003'
      and status='in_progress' and claimed_by='other-worker') or
     not exists (select 1 from private.fam_agent_tasks where id='a1000000-0000-4000-8000-000000000002'
      and status='failed' and claimed_by is null) then
    raise exception 'Worker changed a foreign lease or failed to close its own exhausted task';
  end if;
  if exists (select 1 from private.fam_agent_task_events where
      task_id in ('a1000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000003')) then
    raise exception 'Worker logged a foreign task transition';
  end if;
end;
$test$;
rollback;
\echo FAM_WORKER_CLAIM_SCOPE_PASSED
