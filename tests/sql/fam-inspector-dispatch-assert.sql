begin;
do $test$
begin
  if has_function_privilege('anon','public.reserve_fam_inspector_dispatch()','execute')
     or has_function_privilege('authenticated','public.reserve_fam_inspector_dispatch()','execute')
     or not has_function_privilege('service_role','public.reserve_fam_inspector_dispatch()','execute') then
    raise exception 'incorrect reservation grants';
  end if;
end;
$test$;
insert into private.fam_agent_tasks
  (id,agent_key,task_type,approval_required,source,status,available_at,attempt_count,max_attempts,title,description)
values
 ('11111111-1111-4111-8111-111111111111','technical','coder_patch_request',false,'scheduled_audit','queued',now(),0,2,'Synthetic inspector task','Synthetic test only'),
 ('22222222-2222-4222-8222-222222222222','technical','coder_patch_request',true,'scheduled_audit','queued',now(),0,2,'Synthetic approval task','Synthetic test only');
insert into private.fam_agent_inspector_signals(event_id,signal_code,signature,task_id,outcome) values
 ('test:one','ci_workflow_failure','synthetic-one','11111111-1111-4111-8111-111111111111','queued'),
 ('test:other','ci_workflow_failure','synthetic-other','22222222-2222-4222-8222-222222222222','queued');
set local role service_role;
do $test$
begin
  if not public.reserve_fam_inspector_dispatch() then raise exception 'first reservation missing'; end if;
  if public.reserve_fam_inspector_dispatch() then raise exception 'cooldown or approval fence failed'; end if;
end;
$test$;
reset role;
update private.fam_agent_inspector_signals set last_dispatch_at=now()-interval '31 minutes' where event_id='test:one';
set local role service_role;
do $test$
begin
  if not public.reserve_fam_inspector_dispatch() then raise exception 'recovery reservation missing'; end if;
end;
$test$;
reset role;
update private.fam_agent_inspector_signals set dispatch_attempts=3,last_dispatch_at=now()-interval '31 minutes' where event_id='test:one';
set local role service_role;
do $test$
begin
  if public.reserve_fam_inspector_dispatch() then raise exception 'attempt cap failed'; end if;
end;
$test$;
reset role;
rollback;
