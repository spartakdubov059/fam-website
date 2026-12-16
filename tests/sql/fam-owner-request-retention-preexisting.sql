-- Synthetic legacy rows seeded after older migrations but before the new
-- retention migration. No real owner or user data is used.
insert into auth.users(id)
values ('11111111-1111-4111-8111-111111111111')
on conflict (id) do nothing;

insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text,created_at)
values
  ('aaaaaaaa-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','aaaaaaaa-1111-4111-8111-111111111111','FAM_CURRENT','Synthetic legacy plan-ready source text',pg_catalog.clock_timestamp()-interval '2 hours'),
  ('aaaaaaaa-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','aaaaaaaa-2222-4222-8222-222222222222','FAM_CURRENT','Synthetic legacy clarification source text',pg_catalog.clock_timestamp()-interval '2 hours'),
  ('aaaaaaaa-0000-4000-8000-000000000003','11111111-1111-4111-8111-111111111111','aaaaaaaa-3333-4333-8333-333333333333','FAM_CURRENT','Synthetic legacy audit source text',pg_catalog.clock_timestamp()-interval '2 hours'),
  ('aaaaaaaa-0000-4000-8000-000000000004','11111111-1111-4111-8111-111111111111','aaaaaaaa-4444-4444-8444-444444444444','FAM_CURRENT','Добавь кнопку обратной связи на страницу проекта',pg_catalog.clock_timestamp()-interval '2 hours'),
  ('aaaaaaaa-0000-4000-8000-000000000005','11111111-1111-4111-8111-111111111111','aaaaaaaa-5555-4555-8555-555555555555','FAM_CURRENT','Synthetic still-queued source text',pg_catalog.clock_timestamp()-interval '2 hours');

update private.fam_owner_request_triage
set status='plan_ready',result_code='technical_issue',finished_at=pg_catalog.clock_timestamp()
where request_id='aaaaaaaa-0000-4000-8000-000000000001';
update private.fam_owner_request_triage
set status='needs_clarification',result_code='no_allowlisted_route',finished_at=pg_catalog.clock_timestamp()
where request_id='aaaaaaaa-0000-4000-8000-000000000002';
update private.fam_owner_request_triage
set paused=true
where request_id='aaaaaaaa-0000-4000-8000-000000000005';

insert into private.fam_agent_tasks(
  id,agent_key,task_type,title,description,priority,status,source,approval_required,payload,max_attempts
) values
  ('bbbbbbbb-0000-4000-8000-000000000001','technical','coder_patch_request','Synthetic legacy audit','Synthetic audit used to verify source retention migration.','normal','completed','owner_request',false,
   '{"task_key":"audit_accessibility","event_code":"owner_request","page_area":"other","occurrences":0}'::jsonb,2),
  ('bbbbbbbb-0000-4000-8000-000000000002','technical','coder_patch_request','Synthetic active owner task','Добавь кнопку обратной связи на страницу проекта','normal','in_progress','owner_request',false,
   '{"task_key":"owner_code_request","event_code":"owner_request","page_area":"other","occurrences":0}'::jsonb,2)
  ;

update private.fam_agent_tasks
set attempt_count=1,claimed_by='fam-agent-qwen-coder-v1-9001-1',claimed_at=pg_catalog.clock_timestamp(),
    started_at=pg_catalog.clock_timestamp(),lease_expires_at=pg_catalog.clock_timestamp()+interval '1 hour'
where id='bbbbbbbb-0000-4000-8000-000000000002';

update private.fam_owner_request_triage
set status='task_queued',result_code='technical_issue',agent_task_id='bbbbbbbb-0000-4000-8000-000000000001',finished_at=pg_catalog.clock_timestamp()
where request_id='aaaaaaaa-0000-4000-8000-000000000003';
update private.fam_owner_request_triage
set status='task_queued',result_code='product_improvement',agent_task_id='bbbbbbbb-0000-4000-8000-000000000002',finished_at=pg_catalog.clock_timestamp()
where request_id='aaaaaaaa-0000-4000-8000-000000000004';
