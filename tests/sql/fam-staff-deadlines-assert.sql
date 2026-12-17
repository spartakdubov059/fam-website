begin;
insert into private.fam_agent_tasks(agent_key,task_type,title,description,status,approval_required,available_at,lease_expires_at)
values
 ('technical','coder_patch_request','Synthetic old','Synthetic deadline test','queued',false,now()-interval '181 minutes',null),
 ('technical','coder_patch_request','Synthetic new','Synthetic deadline test','queued',false,now()-interval '179 minutes',null),
 ('technical','coder_patch_request','Synthetic approval','Synthetic deadline test','queued',true,now()-interval '1 day',null),
 ('technical','coder_patch_request','Synthetic expired','Synthetic deadline test','in_progress',false,now(),now()-interval '1 minute'),
 ('technical','coder_patch_request','Synthetic live','Synthetic deadline test','claimed',false,now(),now()+interval '1 hour');
do $test$
declare r record;
begin
  if has_function_privilege('authenticated','public.get_fam_staff_deadline_aggregates()','execute')
     or has_function_privilege('anon','public.get_fam_staff_deadline_aggregates()','execute') then
    raise exception 'Staff deadline RPC exposed';
  end if;
  select * into r from public.get_fam_staff_deadline_aggregates() where agent_key='technical';
  if r.overdue_queued <> 1 or r.expired_leases <> 1 then raise exception 'Incorrect deadline aggregates'; end if;
end;
$test$;
rollback;
