begin;
do $test$
begin
  if has_function_privilege('authenticated','public.record_fam_technical_health_observation(uuid,text,boolean,text[])','execute')
    or has_function_privilege('anon','public.get_fam_technical_health_observation()','execute') then
    raise exception 'Technical health permissions unsafe';
  end if;
end;
$test$;
insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,source,
  approval_required,claimed_by,lease_expires_at)
values
 ('a2000000-0000-4000-8000-000000000001','technical','system_health_check','Synthetic health','Synthetic only','claimed','system',false,
  'fam-agent-worker-v1-00000000-0000-4000-8000-000000000001',now()+interval '1 minute'),
 ('a2000000-0000-4000-8000-000000000002','technical','system_health_check','Synthetic health','Synthetic only','claimed','system',false,
  'fam-agent-worker-v1-00000000-0000-4000-8000-000000000001',now()+interval '1 minute'),
 ('a2000000-0000-4000-8000-000000000003','technical','system_health_check','Synthetic health','Synthetic only','claimed','system',false,
  'fam-agent-worker-v1-00000000-0000-4000-8000-000000000001',now()-interval '1 minute');
do $test$
declare w text := 'fam-agent-worker-v1-00000000-0000-4000-8000-000000000001';
  a uuid := 'a2000000-0000-4000-8000-000000000001';
  b uuid := 'a2000000-0000-4000-8000-000000000002';
  c uuid := 'a2000000-0000-4000-8000-000000000003';
  queued jsonb;
begin
  if public.record_fam_technical_health_observation(c,w,false,array['schedule'])
    or public.record_fam_technical_health_observation(a,'other',false,array['schedule']) then raise exception 'Foreign lease accepted'; end if;
  if public.record_fam_technical_health_observation(a,w,false,array['unknown'])
    or public.record_fam_technical_health_observation(a,w,false,array[]::text[])
    or public.record_fam_technical_health_observation(a,w,true,array['schedule']) then raise exception 'Invalid reasons accepted'; end if;
  if not public.record_fam_technical_health_observation(a,w,false,array['schedule']) then raise exception 'First observation rejected'; end if;
  if not public.record_fam_technical_health_observation(a,w,false,array['schedule']) then raise exception 'Duplicate observation rejected'; end if;
  if public.record_fam_technical_health_observation(a,w,true,array[]::text[]) then raise exception 'Conflicting observation accepted'; end if;
  if public.get_fam_technical_health_observation()->>'state' is distinct from 'issue' then raise exception 'First observation invalid'; end if;
  if not public.record_fam_technical_health_observation(b,w,false,array['cron_execution']) then raise exception 'Second observation rejected'; end if;
  if public.get_fam_technical_health_observation()->>'state' is distinct from 'repeated_issue' then raise exception 'Repeated issue missing'; end if;
  if public.get_fam_technical_health_observation()->'reasons' is distinct from '["cron_execution"]'::jsonb then
    raise exception 'Latest reasons missing'; end if;
  queued := public.enqueue_fam_agent_inspector_task('technical_health_failure','test:technical:1',2);
  if queued->>'task_created' <> 'true' then raise exception 'Technical signal not queued'; end if;
  if not exists (select 1 from public.claim_fam_agent_coder_tasks('fam-agent-qwen-coder-v1-123-1',1,7200)
    where event_code='technical_health_failure') then raise exception 'Technical signal not claimable'; end if;
end;
$test$;
rollback;
\echo FAM_TECHNICAL_HEALTH_HANDOFF_PASSED
