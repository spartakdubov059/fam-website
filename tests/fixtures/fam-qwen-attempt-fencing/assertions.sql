do $permissions$
begin
  if has_function_privilege('authenticated','public.claim_fam_agent_coder_tasks(text,integer,integer)','EXECUTE')
    or has_function_privilege('anon','public.heartbeat_fam_agent_coder_task(uuid,text,integer)','EXECUTE')
    or not has_function_privilege('service_role','public.claim_fam_agent_coder_tasks(text,integer,integer)','EXECUTE') then
    raise exception 'Unexpected Qwen RPC privileges';
  end if;
end;
$permissions$;

insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,source,approval_required,payload)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','technical','coder_patch_request','Synthetic','Synthetic',
  'queued','scheduled_audit',false,
  '{"task_key":"audit_agent_infrastructure","event_code":"worker_expired_lease","page_area":"agent_infrastructure","occurrences":1}');

set role service_role;
do $check$
declare
  task uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  first_worker text := 'fam-agent-qwen-coder-v1-1001-1';
  next_worker text := 'fam-agent-qwen-coder-v1-1001-2';
  third_worker text := 'fam-agent-qwen-coder-v1-1002-1';
  claimed uuid;
begin
  select id into claimed from public.claim_fam_agent_coder_tasks(first_worker,1,7200);
  if claimed is distinct from task or not public.start_fam_agent_coder_task(task,first_worker,1800) then
    raise exception 'Initial claim or start failed';
  end if;
  if public.heartbeat_fam_agent_coder_task(task,next_worker,1800) then
    raise exception 'Another attempt renewed a live lease';
  end if;
  if not public.heartbeat_fam_agent_coder_task(task,first_worker,1800) then
    raise exception 'Owner heartbeat failed';
  end if;
  update private.fam_agent_tasks set lease_expires_at=now()-interval '1 second' where id=task;
  select id into claimed from public.claim_fam_agent_coder_tasks(next_worker,1,7200);
  if claimed is distinct from task or not public.start_fam_agent_coder_task(task,next_worker,1800) then
    raise exception 'Expired task was not reclaimed';
  end if;
  if public.heartbeat_fam_agent_coder_task(task,first_worker,1800)
     or public.finish_fam_agent_coder_task(task,first_worker,'model_no_patch') then
    raise exception 'Stale attempt changed a reclaimed task';
  end if;
  update private.fam_agent_tasks set lease_expires_at=now()-interval '1 second' where id=task;
  select id into claimed from public.claim_fam_agent_coder_tasks(third_worker,1,7200);
  if claimed is not null or (select status from private.fam_agent_tasks where id=task) <> 'failed'
    or (select attempt_count from private.fam_agent_tasks where id=task) <> 2 then
    raise exception 'Attempt limit was not enforced';
  end if;
  begin
    perform public.claim_fam_agent_coder_tasks('fam-agent-qwen-coder-v1',1,7200);
    raise exception 'Legacy worker was accepted';
  exception when raise_exception then
    if sqlerrm = 'Legacy worker was accepted' then raise; end if;
  end;
end;
$check$;
reset role;
select 'QWEN_ATTEMPT_FENCING_OK' as result;
