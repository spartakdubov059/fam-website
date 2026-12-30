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
-- A linked RU task and an orphan owner task must never be claimed by FAM.
insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,source,priority,approval_required,payload)
values
 ('00000000-0000-4000-8000-000000000071','technical','coder_patch_request','Synthetic RU','Synthetic only',
  'queued','owner_request','urgent',false,'{"task_key":"audit_accessibility","event_code":"owner_request","page_area":"other","occurrences":0}'),
 ('00000000-0000-4000-8000-000000000072','technical','coder_patch_request','Synthetic orphan','Synthetic only',
  'queued','owner_request','urgent',false,'{"task_key":"audit_accessibility","event_code":"owner_request","page_area":"other","occurrences":0}');
insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
values ('00000000-0000-4000-8000-000000000073','11111111-1111-4111-8111-111111111111',
  '00000000-0000-4000-8000-000000000073','FAM_CURRENT','Synthetic only');
update private.fam_owner_request_triage set request_scope='FAM_RU',status='task_queued',
  agent_task_id='00000000-0000-4000-8000-000000000071',finished_at=now()
where request_id='00000000-0000-4000-8000-000000000073';
do $test$
begin
  perform * from public.claim_fam_agent_coder_tasks('fam-agent-qwen-coder-v1-1002-1',1,7200);
  if exists (select 1 from private.fam_agent_tasks
    where id in ('00000000-0000-4000-8000-000000000071','00000000-0000-4000-8000-000000000072')
      and (status<>'queued' or attempt_count<>0)) then
    raise exception 'Foreign or orphan owner task was claimed';
  end if;
  update private.fam_agent_tasks set status='in_progress',claimed_by='fam-agent-qwen-coder-v1-1003-1',
    lease_expires_at=now()-interval '1 minute',attempt_count=1
    where id='00000000-0000-4000-8000-000000000071';
  perform public.recover_fam_expired_coder_dispatch();
  perform * from public.claim_fam_agent_coder_tasks('fam-agent-qwen-coder-v1-1004-1',1,7200);
  if not exists (select 1 from private.fam_agent_tasks where id='00000000-0000-4000-8000-000000000071'
    and status='in_progress' and claimed_by='fam-agent-qwen-coder-v1-1003-1') or
    exists (select 1 from private.fam_agent_task_events where task_id in (
      '00000000-0000-4000-8000-000000000071','00000000-0000-4000-8000-000000000072')) then
    raise exception 'Foreign coder lease was recovered or logged';
  end if;
end;
$test$;
rollback;
\echo FAM_RESERVED_OWNER_CLAIM_PASSED
