begin;
do $test$
declare task_id uuid; ru_id uuid; r record;
begin
  if has_function_privilege('authenticated','public.get_fam_verified_agent_memory()','execute')
     or has_function_privilege('anon','public.get_fam_verified_agent_memory()','execute')
     or not has_function_privilege('service_role','public.get_fam_verified_agent_memory()','execute') then
    raise exception 'Unexpected verified memory privileges';
  end if;
  insert into private.fam_agent_tasks(agent_key,task_type,title,description,payload)
  values ('technical','coder_patch_request','Synthetic memory','Synthetic test only',
    '{"task_key":"audit_accessibility","private_marker":"never return"}') returning id into task_id;
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
  values
    (task_id,'progress','fam-agent-qwen-coder-v1-123-1','Synthetic','{"stage":"qa_passed"}'),
    (task_id,'progress','fam-agent-qwen-coder-v1-123-1','Synthetic','{"stage":"qa_passed"}'),
    (task_id,'completed','untrusted','Synthetic','{"stage":"postmerge_verified"}'),
    (task_id,'progress','fam-governance-github-evidence-v1','Synthetic','{"stage":"postmerge_verified"}');
  -- The separate RU environment must never influence current-site memory.
  insert into private.fam_agent_tasks(agent_key,task_type,title,description,payload)
  values ('technical','coder_patch_request','Synthetic RU memory','Synthetic only',
    '{"task_key":"audit_accessibility","scope":"FAM_RU"}') returning id into ru_id;
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
  values (ru_id,'progress','fam-agent-qwen-coder-v1-123-1','Synthetic','{"stage":"qa_passed"}'),
    (ru_id,'completed','fam-governance-github-evidence-v1','Synthetic','{"stage":"postmerge_verified"}');
  insert into private.fam_agent_tasks(agent_key,task_type,title,description,payload)
  values ('technical','coder_patch_request','Synthetic RU request','Synthetic only',
    '{"task_key":"audit_accessibility","request_scope":"FAM_RU"}') returning id into ru_id;
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
  values (ru_id,'blocked','fam-agent-qwen-coder-v1-123-1','Synthetic','{"stage":"qa_failed"}');
  select * into r from public.get_fam_verified_agent_memory()
    where task_key='audit_accessibility' and outcome='qa_passed';
  if r.task_count is distinct from 1 then raise exception 'Duplicate memory count'; end if;
  if exists(select 1 from public.get_fam_verified_agent_memory()
    where task_key='audit_accessibility' and outcome='qa_failed') then
    raise exception 'RU outcome entered current memory'; end if;
  if exists(select 1 from public.get_fam_verified_agent_memory()
    where task_key='audit_accessibility' and outcome='postmerge_verified') then
    raise exception 'Unverified publication accepted';
  end if;
end;
$test$;
rollback;
