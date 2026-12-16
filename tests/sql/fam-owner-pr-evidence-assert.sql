-- Synthetic evidence only; all mutations are rolled back.
begin;
update private.fam_owner_authorizations set enabled=true
where user_id='11111111-1111-4111-8111-111111111111';
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select request_id as test_request from public.submit_fam_owner_request(
  '99999999-9999-4999-8999-999999999999','FAM_CURRENT','Провести аудит доступности интерфейса'
) \gset
reset role;
select set_config('request.jwt.claim.role','service_role',true);
set local role service_role;
select request_id as claimed_request,lease_token as lease
from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120) \gset
select public.finish_fam_owner_request_triage(
  :'claimed_request'::uuid,'fam-agent-worker-v1',:'lease'::uuid,'task_queued',
  '{"lead_role":"technical","support_roles":["quality","safety"],"next_step":"queue_fixed_qwen_audit","executor_task_key":"audit_accessibility","risk":"low","confidence":"high","reason_code":"technical_issue"}'::jsonb
);
select id as task_id from public.claim_fam_agent_coder_tasks('fam-agent-qwen-coder-v1-1001-1',1,7200) \gset
select public.start_fam_agent_coder_task(:'task_id'::uuid,'fam-agent-qwen-coder-v1-1001-1',1800);
select public.advance_fam_agent_coder_task(:'task_id'::uuid,'fam-agent-qwen-coder-v1-1001-1','model_generated',null);
select public.advance_fam_agent_coder_task(:'task_id'::uuid,'fam-agent-qwen-coder-v1-1001-1','qa_passed',null);
select public.advance_fam_agent_coder_task(:'task_id'::uuid,'fam-agent-qwen-coder-v1-1001-1','pr_created',4242,
  'https://github.com/spartakdubov059/fam-website/pull/4242',repeat('a',40));
select count(*)=1 as listed from public.list_fam_owner_pr_observations()
where task_id=:'task_id'::uuid and pr_number=4242 and head_sha=repeat('a',40) \gset
\if :listed
\else
  \echo 'PR evidence missing'
  \quit 1
\endif
select not public.record_fam_owner_pr_observation(:'task_id'::uuid,4242,repeat('a',40),'merged',null,repeat('b',40),null) as order_guard \gset
\if :order_guard
\else
  \echo 'Merge accepted without owner approval'
  \quit 1
\endif
select not public.record_fam_owner_pr_observation(:'task_id'::uuid,4242,repeat('c',40),'owner_approved','review',null,null) as sha_guard \gset
\if :sha_guard
\else
  \echo 'Wrong head accepted'
  \quit 1
\endif
select public.record_fam_owner_pr_observation(:'task_id'::uuid,4242,repeat('a',40),'owner_approved','review',null,null) as approved \gset
\if :approved
\else
  \echo 'Approval not recorded'
  \quit 1
\endif
select public.record_fam_owner_pr_observation(:'task_id'::uuid,4242,repeat('a',40),'merged',null,repeat('b',40),null) as merged \gset
\if :merged
\else
  \echo 'Merge not recorded'
  \quit 1
\endif
select not public.record_fam_owner_pr_observation(:'task_id'::uuid,4242,repeat('a',40),'postmerge_verified',null,repeat('c',40),'123') as merge_guard \gset
\if :merge_guard
\else
  \echo 'Wrong merge commit accepted'
  \quit 1
\endif
select public.record_fam_owner_pr_observation(:'task_id'::uuid,4242,repeat('a',40),'postmerge_verified',null,repeat('b',40),'123') as verified \gset
\if :verified
\else
  \echo 'Postmerge not recorded'
  \quit 1
\endif
select public.record_fam_owner_pr_observation(:'task_id'::uuid,4242,repeat('a',40),'postmerge_verified',null,repeat('b',40),'123') as duplicate \gset
\if :duplicate
\else
  \echo 'Duplicate evidence was not idempotent'
  \quit 1
\endif
reset role;
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select count(*)=1 as owner_visible from public.get_fam_owner_request_triage(:'test_request'::uuid)
where task_status='completed' and task_result='postmerge_verified' and pr_number=4242 \gset
\if :owner_visible
\else
  \echo 'Owner did not see verified result'
  \quit 1
\endif
reset role;
select not has_function_privilege('authenticated','public.record_fam_owner_pr_observation(uuid,integer,text,text,text,text,text)','EXECUTE') as private_rpc \gset
\if :private_rpc
\else
  \echo 'Owner can forge evidence'
  \quit 1
\endif
rollback;
\echo FAM_OWNER_PR_EVIDENCE_PASSED
