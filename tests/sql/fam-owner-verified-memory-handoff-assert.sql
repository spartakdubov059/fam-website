-- Synthetic-only round trip through the real Boss finish and memory trigger.
begin;
insert into auth.users(id) values ('11111111-1111-4111-8111-111111111111') on conflict do nothing;
insert into private.fam_owner_authorizations(user_id,enabled)
values ('11111111-1111-4111-8111-111111111111',true)
on conflict (user_id) do update set enabled=true;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select request_id as request_id from public.submit_fam_owner_request(
  'd0000000-0000-4000-8000-000000000001','FAM_CURRENT','Покажи состояние штаба') \gset
reset role;
insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,payload)
values
 ('d0000000-0000-4000-8000-000000000002','technical','coder_patch_request','Synthetic','Synthetic test only',
  '{"task_key":"audit_accessibility"}'),
 ('d0000000-0000-4000-8000-000000000003','technical','coder_patch_request','Synthetic','Synthetic test only',
  '{"task_key":"audit_accessibility","scope":"FAM_RU"}');
insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
values
 ('d0000000-0000-4000-8000-000000000002','progress','fam-agent-qwen-coder-v1-123-1','Synthetic','{"stage":"qa_passed"}'),
 ('d0000000-0000-4000-8000-000000000002','progress','fam-agent-qwen-coder-v1-123-1','Synthetic','{"stage":"qa_passed"}'),
 ('d0000000-0000-4000-8000-000000000003','blocked','fam-agent-qwen-coder-v1-123-1','Synthetic','{"stage":"qa_failed"}');
select set_config('request.jwt.claim.role','service_role',true);
set local role service_role;
select request_id as claimed,lease_token as lease
from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120) \gset
select public.finish_fam_owner_request_triage(:'claimed'::uuid,'fam-agent-worker-v1',:'lease'::uuid,'plan_ready',
 '{"lead_role":"orchestrator","support_roles":["safety","quality"],"next_step":"inspect_aggregate_operations","executor_task_key":null,"risk":"low","confidence":"high","reason_code":"operations_scope"}'::jsonb) as finished \gset
\if :finished
\else
 \echo 'Boss finish failed'
 \quit 1
\endif
reset role;
select coalesce((select plan->'verified_memory'->>'state'='observed'
 and plan->'verified_memory'->>'window_days'='30'
 and plan->'verified_memory'->'entries'='[{"task_key":"audit_accessibility","outcome":"qa_passed","task_count":1}]'::jsonb
 and plan->'operations_snapshot'->>'state'='observed'
 from private.fam_owner_request_triage where request_id=:'request_id'::uuid),false) as valid \gset
\if :valid
\else
 \echo 'Scoped verified memory missing or incorrect'
 \quit 1
\endif
rollback;
\echo FAM_OWNER_VERIFIED_MEMORY_HANDOFF_PASSED
