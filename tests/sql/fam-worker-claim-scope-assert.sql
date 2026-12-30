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
insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,source,
  approval_required,claimed_by,lease_expires_at,attempt_count,max_attempts,payload)
values
 ('a1000000-0000-4000-8000-000000000006','quality','queue_health_check','Synthetic RU','Synthetic only',
  'in_progress','system',false,'ru-worker',now()-interval '1 minute',2,2,'{"scope":"FAM_RU"}'),
 ('a1000000-0000-4000-8000-000000000007','quality','queue_health_check','Synthetic RU','Synthetic only',
  'queued','system',false,null,null,0,2,'{"request_scope":"FAM_RU"}');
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
      task_id in ('a1000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000003',
        'a1000000-0000-4000-8000-000000000006','a1000000-0000-4000-8000-000000000007')) then
    raise exception 'Worker logged a foreign task transition';
  end if;
  if not exists (select 1 from private.fam_agent_tasks where id='a1000000-0000-4000-8000-000000000006'
      and status='in_progress' and claimed_by='ru-worker')
     or not exists (select 1 from private.fam_agent_tasks where id='a1000000-0000-4000-8000-000000000007'
      and status='queued' and attempt_count=0) then
    raise exception 'Current worker changed RU work';
  end if;
end;
$test$;

-- Reclaim an expired lease in a second invocation. The first invocation
-- must not be able to finish the second invocation's work.
insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,source,
  approval_required,priority,available_at,created_at,attempt_count,max_attempts)
values ('a1000000-0000-4000-8000-000000000004','quality','queue_health_check',
  'Synthetic fenced task','Synthetic only','queued','system',false,'urgent',
  '2000-01-01','2000-01-01',0,2);
do $test$
declare
  task_id uuid := 'a1000000-0000-4000-8000-000000000004';
  first_worker text := 'fam-agent-worker-v1-00000000-0000-4000-8000-000000000001';
  next_worker text := 'fam-agent-worker-v1-00000000-0000-4000-8000-000000000002';
begin
  if not exists (select 1 from public.claim_fam_agent_tasks(first_worker,5,120) c where c.id=task_id) then
    raise exception 'First synthetic claim failed';
  end if;
  update private.fam_agent_tasks set lease_expires_at=pg_catalog.now()-interval '1 second' where id=task_id;
  if not exists (select 1 from public.claim_fam_agent_tasks(next_worker,5,120) c where c.id=task_id) then
    raise exception 'Synthetic reclaim failed';
  end if;
  if public.finish_fam_agent_task(task_id,first_worker,'completed','Synthetic') or
     not public.finish_fam_agent_task(task_id,next_worker,'completed','Synthetic') or
     public.finish_fam_agent_task(task_id,next_worker,'completed','Synthetic') then
    raise exception 'Expired or repeated invocation could change the task';
  end if;
  if (select count(*) from private.fam_agent_task_events e where e.task_id='a1000000-0000-4000-8000-000000000004'
      and event_type='retry_scheduled') <> 1 then
    raise exception 'Expired lease recovery was not recorded exactly once';
  end if;
end;
$test$;

-- A second expired attempt must terminate without a third claim or retry.
insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,source,
  approval_required,claimed_by,lease_expires_at,attempt_count,max_attempts)
values ('a1000000-0000-4000-8000-000000000005','technical','system_health_check',
  'Synthetic exhausted','Synthetic only','in_progress','system',false,
  'fam-agent-worker-v1-00000000-0000-4000-8000-000000000003',now()-interval '1 second',2,2);
select * from public.claim_fam_agent_tasks('fam-agent-worker-v1-00000000-0000-4000-8000-000000000004',5,120);
do $test$
begin
  if not exists (select 1 from private.fam_agent_tasks
      where id='a1000000-0000-4000-8000-000000000005' and status='failed' and attempt_count=2)
    or exists (select 1 from private.fam_agent_task_events
      where task_id='a1000000-0000-4000-8000-000000000005' and event_type='retry_scheduled') then
    raise exception 'Exhausted task was retried';
  end if;
end;
$test$;
-- A backlog is processed in bounded batches, with one event per task.
insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,source,
  approval_required,claimed_by,lease_expires_at,attempt_count,max_attempts)
select md5('bounded-exhausted-' || n::text)::uuid,'quality','queue_health_check',
  'Synthetic backlog','Synthetic only','in_progress','system',false,'synthetic-worker',
  now()-interval '2 minutes',2,2
from generate_series(1,30) n;
select * from public.claim_fam_agent_tasks('synthetic-batch-worker',1,120);
do $test$
begin
  if (select count(*) from private.fam_agent_tasks
      where id in (select md5('bounded-exhausted-' || n::text)::uuid from generate_series(1,30) n)
        and status='failed') <> 25 then
    raise exception 'Exhausted cleanup exceeded or missed its batch limit';
  end if;
  if (select count(*) from private.fam_agent_task_events
      where task_id in (select md5('bounded-exhausted-' || n::text)::uuid from generate_series(1,30) n)
        and event_type='failed') <> 25 then
    raise exception 'Exhausted cleanup did not record exactly one event per task';
  end if;
end;
$test$;
select * from public.claim_fam_agent_tasks('synthetic-batch-worker',1,120);
do $test$
begin
  if (select count(*) from private.fam_agent_tasks
      where id in (select md5('bounded-exhausted-' || n::text)::uuid from generate_series(1,30) n)
        and status='failed') <> 30 then
    raise exception 'Remaining exhausted tasks were not drained';
  end if;
end;
$test$;
rollback;
\echo FAM_WORKER_CLAIM_SCOPE_PASSED
