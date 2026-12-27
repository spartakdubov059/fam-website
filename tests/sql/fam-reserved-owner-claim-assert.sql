-- A reserved owner wake-up must not spend its run on an unrelated urgent audit.
begin;
update private.fam_owner_authorizations set enabled=true
where user_id='11111111-1111-4111-8111-111111111111';
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select request_id as test_request from public.submit_fam_owner_request(
  '88888888-8888-4888-8888-888888888889','FAM_CURRENT','Провести аудит доступности интерфейса'
) \gset
reset role;
select set_config('request.jwt.claim.role','service_role',true);
set local role service_role;
select request_id as claimed_request, lease_token as test_lease
from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120) \gset
select public.finish_fam_owner_request_triage(
  :'claimed_request'::uuid,'fam-agent-worker-v1',:'test_lease'::uuid,'task_queued',
  '{"lead_role":"technical","support_roles":["quality","safety"],"next_step":"queue_fixed_qwen_audit","executor_task_key":"audit_accessibility","risk":"low","confidence":"high","reason_code":"technical_issue"}'::jsonb
);
select public.reserve_fam_owner_dispatch() as reserved \gset
\if :reserved
\else
  \echo 'Owner reservation failed'
  \quit 1
\endif
reset role;
insert into private.fam_agent_tasks(agent_key,task_type,title,description,status,source,priority,approval_required,payload)
values ('technical','coder_patch_request','Synthetic competing audit','Synthetic only','queued','scheduled_audit','urgent',false,
  '{"task_key":"audit_agent_infrastructure","event_code":"ci_workflow_failure","page_area":"agent_infrastructure","occurrences":1}');
select t.id as expected_task from private.fam_agent_tasks t
join private.fam_owner_request_triage r on r.agent_task_id=t.id where r.request_id=:'test_request'::uuid \gset
set local role service_role;
select id=:'expected_task'::uuid as owner_claimed
from public.claim_fam_agent_coder_tasks('fam-agent-qwen-coder-v1-1001-1',1,7200) \gset
\if :owner_claimed
\else
  \echo 'Reserved owner task was not claimed first'
  \quit 1
\endif
reset role;
rollback;
\echo FAM_RESERVED_OWNER_CLAIM_PASSED
