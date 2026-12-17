-- Isolated synthetic owner requests and technical observations only.
begin;
update private.fam_owner_authorizations set enabled=true
where user_id='11111111-1111-4111-8111-111111111111';
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select request_id as first_request from public.submit_fam_owner_request(
 '88888888-8888-4888-8888-888888888881','FAM_CURRENT','Проверить синтетическую техническую ошибку') \gset
reset role;
select set_config('request.jwt.claim.role','service_role',true);
set local role service_role;
select request_id as claimed,lease_token as lease
from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120) \gset
select public.finish_fam_owner_request_triage(:'claimed'::uuid,'fam-agent-worker-v1',:'lease'::uuid,'plan_ready',
 '{"lead_role":"safety","support_roles":["technical","quality","orchestrator"],"next_step":"confirm_technical_issue","executor_task_key":null,"risk":"medium","confidence":"high","reason_code":"technical_issue"}'::jsonb);
select coalesce((select plan->'technical_snapshot'->>'state'='unobserved'
 and plan->'technical_snapshot'->'request_issue_verified'='false'::jsonb
 from private.fam_owner_request_triage where request_id=:'first_request'::uuid),false) as valid \gset
\if :valid
\else
 \echo 'Unobserved technical snapshot missing'
 \quit 1
\endif
reset role;
insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,source,approval_required)
values ('a2000000-0000-4000-8000-000000000091','technical','system_health_check','Synthetic health','Synthetic only','completed','system',false);
insert into private.fam_technical_health_observation(task_id,healthy,reasons,observed_at)
values ('a2000000-0000-4000-8000-000000000091',false,array['schedule'],now());
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select request_id as second_request from public.submit_fam_owner_request(
 '88888888-8888-4888-8888-888888888882','FAM_CURRENT','Проверить вторую синтетическую техническую ошибку') \gset
reset role;
select set_config('request.jwt.claim.role','service_role',true);
set local role service_role;
select request_id as claimed,lease_token as lease
from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120) \gset
select public.finish_fam_owner_request_triage(:'claimed'::uuid,'fam-agent-worker-v1',:'lease'::uuid,'plan_ready',
 '{"lead_role":"safety","support_roles":["technical","quality","orchestrator"],"next_step":"confirm_technical_issue","executor_task_key":null,"risk":"medium","confidence":"high","reason_code":"technical_issue"}'::jsonb);
select coalesce((select plan->'technical_snapshot'->>'state'='issue'
 and plan->'technical_snapshot'->'reasons'='["schedule"]'::jsonb
 and plan->'technical_snapshot'->'request_issue_verified'='false'::jsonb
 from private.fam_owner_request_triage where request_id=:'second_request'::uuid),false) as valid \gset
\if :valid
\else
 \echo 'Technical evidence missing or falsely verified'
 \quit 1
\endif
-- A later successful observation clears the consecutive failure count.
reset role;
insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,source,approval_required)
values ('a2000000-0000-4000-8000-000000000092','technical','system_health_check','Synthetic health','Synthetic only','completed','system',false);
insert into private.fam_technical_health_observation(task_id,healthy,reasons,observed_at)
values ('a2000000-0000-4000-8000-000000000092',true,array[]::text[],clock_timestamp());
select (public.get_fam_technical_health_observation()->>'state'='healthy'
 and public.get_fam_technical_health_observation()->>'consecutive_issues'='0') as recovered \gset
\if :recovered
\else
 \echo 'Healthy observation did not clear consecutive failures'
 \quit 1
\endif
rollback;
\echo FAM_OWNER_TECHNICAL_SNAPSHOT_PASSED
