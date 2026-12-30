begin;
do $test$
begin
  if has_function_privilege('authenticated','public.finish_fam_technical_health_task(uuid,text,boolean,text[],text)','execute')
     or has_function_privilege('anon','public.finish_fam_technical_health_task(uuid,text,boolean,text[],text)','execute')
     or not has_function_privilege('service_role','public.finish_fam_technical_health_task(uuid,text,boolean,text[],text)','execute') then
    raise exception 'Unexpected technical completion privileges';
  end if;
end;
$test$;
insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,source,approval_required,claimed_by,lease_expires_at)
values
 ('a3000000-0000-4000-8000-000000000001','technical','system_health_check','Synthetic health','Synthetic only','claimed','system',false,
  'fam-agent-worker-v1-00000000-0000-4000-8000-000000000001',now()+interval '1 minute'),
 ('a3000000-0000-4000-8000-000000000002','technical','system_health_check','Synthetic health','Synthetic only','claimed','system',false,
  'fam-agent-worker-v1-00000000-0000-4000-8000-000000000001',now()+interval '1 minute'),
 ('a3000000-0000-4000-8000-000000000003','technical','system_health_check','Synthetic health','Synthetic only','claimed','system',false,
  'fam-agent-worker-v1-00000000-0000-4000-8000-000000000001',now()-interval '1 minute'),
 ('a3000000-0000-4000-8000-000000000004','technical','system_health_check','Synthetic health','Synthetic only','claimed','system',false,
  'fam-agent-worker-v1-00000000-0000-4000-8000-000000000001',now()+interval '1 minute');
update private.fam_agent_tasks set payload='{"scope":"FAM_RU"}'::jsonb
where id='a3000000-0000-4000-8000-000000000004';
-- Inject a failure after the observation is written, only for this fixture.
create function pg_temp.fail_technical_event() returns trigger language plpgsql as $fn$
begin
  if new.task_id='a3000000-0000-4000-8000-000000000002'::uuid then
    raise exception 'synthetic_event_failure';
  end if;
  return new;
end;
$fn$;
create trigger synthetic_technical_event_failure before insert on private.fam_agent_task_events
for each row execute function pg_temp.fail_technical_event();
do $test$
declare w text := 'fam-agent-worker-v1-00000000-0000-4000-8000-000000000001';
 a uuid := 'a3000000-0000-4000-8000-000000000001';
 b uuid := 'a3000000-0000-4000-8000-000000000002';
 c uuid := 'a3000000-0000-4000-8000-000000000003';
begin
 if public.finish_fam_technical_health_task('a3000000-0000-4000-8000-000000000004',w,true,array[]::text[],'Synthetic')
    or public.finish_fam_technical_health_task(a,'other',true,array[]::text[],'Synthetic')
    or public.finish_fam_technical_health_task(c,w,true,array[]::text[],'Synthetic')
    or public.finish_fam_technical_health_task(a,w,true,array['schedule'],'Synthetic') then
   raise exception 'Invalid lease or evidence accepted';
 end if;
 if not public.finish_fam_technical_health_task(a,w,false,array['schedule'],'Synthetic') then
   raise exception 'Valid completion rejected';
 end if;
 if not public.finish_fam_technical_health_task(a,w,false,array['schedule'],'Synthetic') then
   raise exception 'Identical completion not confirmed';
 end if;
 if public.finish_fam_technical_health_task(a,'other',false,array['schedule'],'Synthetic')
    or public.finish_fam_technical_health_task(a,w,true,array[]::text[],'Synthetic')
    or public.finish_fam_technical_health_task(a,w,false,array['schedule'],'Different summary') then
   raise exception 'Conflicting completion accepted';
 end if;
 if (select count(*) from private.fam_agent_task_events where task_id=a and event_type='completed')<>1 then
   raise exception 'Duplicate completion event';
 end if;
 begin
   perform public.finish_fam_technical_health_task(b,w,true,array[]::text[],'Synthetic');
   raise exception 'Expected injected failure';
 exception when others then
   if sqlerrm <> 'synthetic_event_failure' then raise; end if;
 end;
 if exists(select 1 from private.fam_technical_health_observation where task_id in (b,c))
    or not exists(select 1 from private.fam_agent_tasks where id=b and status='claimed')
    or not exists(select 1 from private.fam_agent_tasks where id=a and status='completed')
    or (select count(*) from private.fam_technical_health_observation where task_id=a)<>1 then
   raise exception 'Atomic completion invariant failed';
 end if;
end;
$test$;
rollback;
\echo FAM_ATOMIC_TECHNICAL_COMPLETION_PASSED
