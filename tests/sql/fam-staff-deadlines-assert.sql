begin;
insert into private.fam_agent_tasks(agent_key,task_type,title,description,status,approval_required,available_at,lease_expires_at)
values
 ('technical','coder_patch_request','Synthetic old','Synthetic deadline test','queued',false,now()-interval '181 minutes',null),
 ('technical','coder_patch_request','Synthetic new','Synthetic deadline test','queued',false,now()-interval '179 minutes',null),
 ('technical','coder_patch_request','Synthetic approval','Synthetic deadline test','queued',true,now()-interval '1 day',null),
 ('technical','coder_patch_request','Synthetic expired','Synthetic deadline test','in_progress',false,now(),now()-interval '1 minute'),
 ('technical','coder_patch_request','Synthetic live','Synthetic deadline test','claimed',false,now(),now()+interval '1 hour');
-- Explicit RU payloads and an RU-linked task must not affect CURRENT reports.
insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,approval_required,available_at,lease_expires_at,payload)
values
 ('00000000-0000-4000-8000-000000000081','technical','coder_patch_request','Synthetic RU','Synthetic only','queued',false,now()-interval '1 day',null,'{"scope":"FAM_RU"}'),
 ('00000000-0000-4000-8000-000000000082','technical','coder_patch_request','Synthetic RU','Synthetic only','in_progress',false,now(),now()-interval '1 minute','{"request_scope":"FAM_RU"}'),
 ('00000000-0000-4000-8000-000000000083','technical','coder_patch_request','Synthetic linked','Synthetic only','queued',false,now()-interval '1 day',null,'{}');
insert into auth.users(id) values ('00000000-0000-4000-8000-000000000084');
insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
values ('00000000-0000-4000-8000-000000000085','00000000-0000-4000-8000-000000000084',
  '00000000-0000-4000-8000-000000000085','FAM_CURRENT','Synthetic only');
update private.fam_owner_request_triage set request_scope='FAM_RU',status='task_queued',
  agent_task_id='00000000-0000-4000-8000-000000000083',finished_at=now()
where request_id='00000000-0000-4000-8000-000000000085';
do $test$
declare r record; health jsonb; global_health jsonb;
begin
  if has_function_privilege('authenticated','public.get_fam_staff_deadline_aggregates()','execute')
     or has_function_privilege('anon','public.get_fam_staff_deadline_aggregates()','execute') then
    raise exception 'Staff deadline RPC exposed';
  end if;
  select * into r from public.get_fam_staff_deadline_aggregates() where agent_key='technical';
  if r.overdue_queued <> 1 or r.expired_leases <> 1 then raise exception 'Incorrect deadline aggregates'; end if;
  health := private.fam_current_agent_queue_health();
  global_health := public.get_fam_agent_queue_health();
  if (global_health->>'queued')::integer - (health->>'queued')::integer < 2
     or (global_health->>'expired_leases')::integer - (health->>'expired_leases')::integer < 1
     or private.is_fam_current_staff_task('00000000-0000-4000-8000-000000000083','{}') then
    raise exception 'RU tasks leaked into current scope';
  end if;
end;
$test$;
-- Exercise the same invoker permissions used by the protected worker.
set local role service_role;
do $test$
begin
  if private.is_fam_current_staff_task('00000000-0000-4000-8000-000000000083','{}')
     or private.fam_current_agent_queue_health() is null then
    raise exception 'Scoped worker access failed';
  end if;
end;
$test$;
reset role;
rollback;
