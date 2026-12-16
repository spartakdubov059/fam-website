-- All changes in this synthetic dispatch test are rolled back.
begin;
update private.fam_owner_authorizations set enabled=true
where user_id='11111111-1111-4111-8111-111111111111';
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select request_id as test_request from public.submit_fam_owner_request(
  '88888888-8888-4888-8888-888888888888','FAM_CURRENT','Провести аудит доступности интерфейса'
) \gset
reset role;
select set_config('request.jwt.claim.role','service_role',true);
set local role service_role;
select request_id as claimed_request, lease_token as test_lease
from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120) \gset
select public.finish_fam_owner_request_triage(
  :'claimed_request'::uuid,'fam-agent-worker-v1',:'test_lease'::uuid,'task_queued',
  '{"lead_role":"technical","support_roles":["quality","safety"],"next_step":"queue_fixed_qwen_audit","executor_task_key":"audit_accessibility","risk":"low","confidence":"high","reason_code":"technical_issue"}'::jsonb
) as queued \gset
select public.reserve_fam_owner_dispatch() as first_reserved \gset
\if :first_reserved
\else
  \echo 'Owner wake-up was not reserved'
  \quit 1
\endif
select not public.reserve_fam_owner_dispatch() as duplicate_denied \gset
\if :duplicate_denied
\else
  \echo 'Duplicate owner wake-up was accepted'
  \quit 1
\endif
reset role;
-- A waiting inspector signal must respect the owner reservation.
insert into private.fam_agent_tasks(agent_key,task_type,title,description,status,source,approval_required,payload)
values ('technical','coder_patch_request','Synthetic inspector task','Synthetic test only','queued','scheduled_audit',false,
  '{"task_key":"audit_agent_infrastructure","event_code":"ci_workflow_failure","page_area":"agent_infrastructure","occurrences":1}');
insert into private.fam_agent_inspector_signals(event_id,signal_code,signature,outcome,task_id)
select 'synthetic:owner-dispatch','ci_workflow_failure','ci_workflow_failure','queued',id
from private.fam_agent_tasks where title='Synthetic inspector task';
select not public.reserve_fam_inspector_dispatch() as inspector_denied \gset
\if :inspector_denied
\else
  \echo 'Inspector ignored shared cooldown'
  \quit 1
\endif
update private.fam_owner_dispatch_reservations set last_reserved_at=now()-interval '31 minutes';
select public.reserve_fam_inspector_dispatch() as inspector_reserved \gset
\if :inspector_reserved
\else
  \echo 'Inspector did not reserve after cooldown'
  \quit 1
\endif
select not public.reserve_fam_owner_dispatch() as owner_denied \gset
\if :owner_denied
\else
  \echo 'Owner ignored inspector cooldown'
  \quit 1
\endif
update private.fam_agent_inspector_signals set last_dispatch_at=now()-interval '31 minutes';
update private.fam_owner_dispatch_reservations set attempts=3;
select not public.reserve_fam_owner_dispatch() as exhausted_denied \gset
\if :exhausted_denied
\else
  \echo 'Owner reservation exceeded its limit'
  \quit 1
\endif
select not has_function_privilege('authenticated','public.reserve_fam_owner_dispatch()','EXECUTE')
  and not has_function_privilege('anon','public.reserve_fam_owner_dispatch()','EXECUTE') as private_rpc \gset
\if :private_rpc
\else
  \echo 'Owner dispatch RPC is publicly executable'
  \quit 1
\endif
rollback;
\echo FAM_OWNER_DISPATCH_PASSED
