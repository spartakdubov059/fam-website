-- All data is synthetic and rolled back.
begin;
insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,payload)
values ('d1000000-0000-4000-8000-000000000001','technical','coder_patch_request',
  'Synthetic','Synthetic test only','{"task_key":"audit_accessibility"}');
insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
values ('d1000000-0000-4000-8000-000000000001','blocked','fam-agent-qwen-coder-v1-123-1',
  'Synthetic','{"stage":"qa_failed"}');
insert into private.fam_agent_daily_reports(report_date,generated_at,summary,metrics)
values ((now() at time zone 'UTC')::date,now(),'Synthetic private text','{}')
on conflict(report_date) do update set generated_at=excluded.generated_at,summary=excluded.summary,metrics=excluded.metrics;
insert into private.fam_owner_authorizations(user_id,enabled)
values ('11111111-1111-4111-8111-111111111111',true)
on conflict(user_id) do update set enabled=true;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
set local role authenticated;
do $test$
declare d jsonb;
begin
  d := public.get_fam_owner_daily_digest();
  if d->'technical_memory'->>'state' is distinct from 'observed'
    or not (d->'technical_memory'->'entries' @> '[{"task_key":"audit_accessibility","outcome":"qa_failed","task_count":1}]'::jsonb)
    or d::text like '%Synthetic private text%'
  then raise exception 'daily_verified_memory_missing'; end if;
end;
$test$;
reset role;
update private.fam_agent_daily_reports set generated_at=now()-interval '1 day'
where report_date=(now() at time zone 'UTC')::date;
do $test$
begin
  if exists(select 1 from private.fam_agent_daily_reports
    where report_date=(now() at time zone 'UTC')::date
      and metrics ? 'staff_verified_memory') then raise exception 'historical_memory_misattributed'; end if;
end;
$test$;
rollback;
\echo FAM_STAFF_DAILY_VERIFIED_MEMORY_PASSED
