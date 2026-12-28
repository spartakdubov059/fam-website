begin;
insert into auth.users(id) values ('22222222-2222-4222-8222-222222222222');
insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
values
 ('00000000-0000-4000-8000-000000000091','22222222-2222-4222-8222-222222222222','00000000-0000-4000-8000-000000000091','FAM_CURRENT','Synthetic request one'),
 ('00000000-0000-4000-8000-000000000092','22222222-2222-4222-8222-222222222222','00000000-0000-4000-8000-000000000092','FAM_CURRENT','Synthetic request two');
-- Request insertion creates the triage row automatically.
update private.fam_owner_request_triage set status='plan_ready',plan='{"lead_role":"technical","next_step":"queue_fixed_qwen_audit"}',
  finished_at=now()-interval '25 hours',updated_at=now()
where request_id='00000000-0000-4000-8000-000000000091';
update private.fam_owner_request_triage set status='plan_ready',plan='{"lead_role":"technical","next_step":"queue_fixed_qwen_audit"}',
  finished_at=now()-interval '1 hour',updated_at=now()-interval '25 hours'
where request_id='00000000-0000-4000-8000-000000000092';
insert into private.fam_agent_tasks(agent_key,task_type,title,description,status,finished_at,updated_at)
values
  ('technical','coder_patch_request','Synthetic task','Synthetic task only','completed',now()-interval '1 hour',now()),
  ('technical','system_health_check','Synthetic health','Synthetic health only','completed',now()-interval '1 hour',now()),
  ('technical','site_error_digest','Synthetic health','Synthetic health only','queued',null,now()),
  ('quality','synthetic','Synthetic task','Synthetic task only','failed',null,now()),
  ('safety','synthetic','Synthetic task','Synthetic task only','queued',null,now()),
  ('technical','synthetic','Synthetic task','Synthetic task only','completed',now()-interval '25 hours',now()-interval '25 hours');
insert into private.fam_agent_tasks(agent_key,task_type,title,description,status,finished_at,payload)
values ('technical','synthetic','Synthetic RU task','Synthetic scope test only','completed',now(),'{"scope":"FAM_RU"}'),
       ('safety','synthetic','Synthetic RU task','Synthetic scope test only','queued',null,'{"request_scope":"FAM_RU"}'),
       ('quality','synthetic','Synthetic RU task','Synthetic scope test only','blocked',null,'{"scope":"FAM_RU"}'),
       ('quality','synthetic','Synthetic RU task','Synthetic scope test only','failed',null,'{"scope":"FAM_RU"}');
-- Scope-aware bridge metrics include allowed roles and exclude RU tasks.
insert into private.fam_agent_tasks(agent_key,task_type,title,description,status,finished_at,payload)
values ('safety','synthetic','Synthetic safety','Synthetic only','completed',now(),'{}'),
       ('growth','synthetic','Synthetic growth','Synthetic only','queued',null,'{}'),
       ('database','synthetic','Synthetic database','Synthetic only','failed',null,'{}');
do $metrics_test$
declare scoped bigint; expected bigint;
begin
  if has_function_privilege('authenticated','public.get_fam_current_staff_task_metrics()','execute')
     or has_function_privilege('anon','public.get_fam_current_staff_queue_health()','execute')
     or not has_function_privilege('service_role','public.get_fam_current_staff_task_metrics()','execute')
  then raise exception 'staff_metrics_privileges_invalid'; end if;
  select count into scoped from public.get_fam_current_staff_task_metrics()
    where agent_key='technical' and status='completed';
  select count(*) into expected from private.fam_agent_tasks t
    where t.agent_key='technical' and t.status='completed'
      and private.is_fam_current_staff_task(t.id,t.payload);
  if scoped is distinct from expected or
     (select count(*) from private.fam_agent_tasks where agent_key='technical' and status='completed') <= scoped or
     not exists(select 1 from public.get_fam_current_staff_task_metrics() where agent_key='safety' and status='completed') or
     not exists(select 1 from public.get_fam_current_staff_task_metrics() where agent_key='growth' and status='queued') or
     not exists(select 1 from public.get_fam_current_staff_task_metrics() where agent_key='database' and status='failed')
  then raise exception 'staff_metrics_scope_invalid'; end if;
  select count(*) into expected from private.fam_agent_tasks t where t.status='queued'
    and private.is_fam_current_staff_task(t.id,t.payload);
  if (public.get_fam_current_staff_queue_health()->>'queued')::bigint is distinct from expected
     or (select count(*) from private.fam_agent_tasks where status='queued') <= expected
  then raise exception 'staff_queue_scope_invalid'; end if;
end;
$metrics_test$;
set local role service_role;
do $role_test$
begin
  perform public.get_fam_current_staff_queue_health();
  perform count(*) from public.get_fam_current_staff_task_metrics();
end;
$role_test$;
reset role;
insert into private.fam_agent_daily_reports(report_date,generated_at,summary,metrics)
values ((now() at time zone 'UTC')::date,now(),'Synthetic summary',
  '{"existing":true,"tasks":{"queued":999,"completed_24h":999,"blocked_24h":999,"failed_24h":999}}')
on conflict (report_date) do update set generated_at=excluded.generated_at,
  summary=excluded.summary, metrics=excluded.metrics;
-- Repeated updates must not duplicate the summary or lose existing metrics.
update private.fam_agent_daily_reports set summary=summary, metrics=metrics
where report_date=(now() at time zone 'UTC')::date;
insert into private.fam_agent_daily_reports(report_date,generated_at,summary,metrics)
values ('2099-01-01',now(),'Mismatched date','{}');
insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,approval_required,
  claimed_by,lease_expires_at,payload)
values ('00000000-0000-4000-8000-000000000099','orchestrator','daily_report_digest',
  'Synthetic digest','Synthetic digest only','claimed',false,'synthetic-worker',now()+interval '1 hour',
  jsonb_build_object('report_date',to_char(now() at time zone 'UTC','YYYY-MM-DD')));
do $test$
declare r private.fam_agent_daily_reports%rowtype; digest jsonb; expected jsonb;
begin
  select * into strict r from private.fam_agent_daily_reports where report_date=(now() at time zone 'UTC')::date;
  digest := public.get_fam_agent_task_daily_digest('00000000-0000-4000-8000-000000000099','synthetic-worker');
  select jsonb_build_object(
    'queued_tasks',count(*) filter (where status='queued'),
    'completed_tasks_24h',count(*) filter (where status='completed' and finished_at >= now()-interval '24 hours' and finished_at <= now()),
    'blocked_tasks_24h',count(*) filter (where status='blocked' and updated_at >= now()-interval '24 hours' and updated_at <= now()),
    'failed_tasks_24h',count(*) filter (where status='failed' and updated_at >= now()-interval '24 hours' and updated_at <= now())
  ) into expected from private.fam_agent_tasks t where private.is_fam_current_staff_task(t.id,t.payload);
  if jsonb_array_length(r.metrics #> '{staff_digest,roles}') <> 9
     or r.metrics->>'existing' <> 'true'
     or not (r.metrics #> '{staff_digest,roles}' @>
       '[{"role":"technical","active":0,"completed_24h":1,"plans_24h":1},{"role":"quality","failed_or_blocked_24h":1},{"role":"safety","active":1}]'::jsonb)
     or (length(r.summary)-length(replace(r.summary,'Штаб за сутки: ',''))) <> length('Штаб за сутки: ')
     or r.metrics::text like '%Synthetic task%'
     or has_function_privilege('authenticated','private.enrich_fam_staff_daily_digest()','execute')
     or exists (select 1 from private.fam_agent_daily_reports where report_date='2099-01-01' and metrics ? 'staff_digest')
     or jsonb_array_length(digest->'staff_digest') is distinct from 9
     or digest is null or not (digest @> expected)
     or r.metrics #>> '{tasks,queued}' is distinct from '999'
     or public.get_fam_agent_task_daily_digest('00000000-0000-4000-8000-000000000099','wrong-worker') is not null
     or digest::text like '%Synthetic task%'
  then raise exception 'staff_digest_contract_failed'; end if;
end;
$test$;
-- Old or malformed snapshots must not fall back to global task counts.
alter table private.fam_agent_daily_reports disable trigger fam_staff_daily_digest;
update private.fam_agent_daily_reports
set metrics=metrics #- '{staff_digest,task_totals}'
where report_date=(now() at time zone 'UTC')::date;
do $missing$
begin
  if public.get_fam_agent_task_daily_digest('00000000-0000-4000-8000-000000000099','synthetic-worker') is not null
  then raise exception 'missing_scoped_snapshot_allowed'; end if;
end;
$missing$;
update private.fam_agent_daily_reports
set metrics=jsonb_set(metrics,'{staff_digest,task_totals}',
  '{"queued":"invalid","completed_24h":0,"blocked_24h":0,"failed_24h":0}'::jsonb,true)
where report_date=(now() at time zone 'UTC')::date;
do $malformed$
begin
  if public.get_fam_agent_task_daily_digest('00000000-0000-4000-8000-000000000099','synthetic-worker') is not null
  then raise exception 'malformed_scoped_snapshot_allowed'; end if;
end;
$malformed$;
alter table private.fam_agent_daily_reports enable trigger fam_staff_daily_digest;
rollback;
