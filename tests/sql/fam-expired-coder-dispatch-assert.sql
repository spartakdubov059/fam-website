-- Synthetic leases only. All changes roll back.
begin;
update private.fam_owner_authorizations set enabled=true
where user_id='11111111-1111-4111-8111-111111111111';
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select request_id as test_request from public.submit_fam_owner_request(
  '77777777-7777-4777-8777-777777777777','FAM_CURRENT','Провести аудит доступности интерфейса'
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
reset role;
update private.fam_agent_tasks set status='in_progress',claimed_by='fam-agent-qwen-coder-v1-123-1',
  lease_expires_at=now()-interval '1 minute',attempt_count=1,max_attempts=2
where id=(select agent_task_id from private.fam_owner_request_triage where request_id=:'test_request'::uuid);
set local role service_role;
select public.reserve_fam_owner_dispatch() as recovered_dispatch \gset
\if :recovered_dispatch
\else
  \echo 'Expired owner lease blocked dispatch'
  \quit 1
\endif
reset role;
select status='queued' and claimed_by is null as recovered
from private.fam_agent_tasks where id=(select agent_task_id from private.fam_owner_request_triage where request_id=:'test_request'::uuid) \gset
\if :recovered
\else
  \echo 'Expired owner task not requeued'
  \quit 1
\endif
update private.fam_owner_dispatch_reservations set last_reserved_at=now()-interval '31 minutes';
update private.fam_agent_tasks set status='in_progress',claimed_by='fam-agent-qwen-coder-v1-124-1',
  lease_expires_at=now()-interval '1 minute',attempt_count=2
where id=(select agent_task_id from private.fam_owner_request_triage where request_id=:'test_request'::uuid);
set local role service_role;
select not public.reserve_fam_inspector_dispatch() as no_dispatch \gset
reset role;
select status='failed' and claimed_by is null as exhausted
from private.fam_agent_tasks where id=(select agent_task_id from private.fam_owner_request_triage where request_id=:'test_request'::uuid) \gset
\if :no_dispatch
\else
  \echo 'Unexpected inspector dispatch'
  \quit 1
\endif
\if :exhausted
\else
  \echo 'Exhausted lease not stopped'
  \quit 1
\endif
select count(*)=2 as logged from private.fam_agent_task_events
where task_id=(select agent_task_id from private.fam_owner_request_triage where request_id=:'test_request'::uuid)
  and actor='fam-governance-recovery-v1' \gset
\if :logged
\else
  \echo 'Recovery history missing'
  \quit 1
\endif
select not has_function_privilege('authenticated','public.recover_fam_expired_coder_dispatch()','execute')
  and not has_function_privilege('anon','public.recover_fam_expired_coder_dispatch()','execute') as private_rpc \gset
\if :private_rpc
\else
  \echo 'Recovery RPC exposed'
  \quit 1
\endif
-- Active or foreign leases are never reclaimed; a verified INSPECTOR lease is.
insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,source,
  approval_required,payload,claimed_by,lease_expires_at,attempt_count,max_attempts)
values ('55555555-5555-4555-8555-555555555555','technical','coder_patch_request',
  'Synthetic inspector','Synthetic lease only','in_progress','scheduled_audit',false,
  '{"task_key":"audit_agent_infrastructure","event_code":"ci_workflow_failure","page_area":"agent_infrastructure","occurrences":1}',
  'fam-agent-qwen-coder-v1-125-1',now()+interval '1 hour',1,2);
insert into private.fam_agent_inspector_signals(event_id,signal_code,signature,outcome,task_id)
values ('synthetic:lease-recovery','ci_workflow_failure','ci_workflow_failure','queued','55555555-5555-4555-8555-555555555555');
select public.recover_fam_expired_coder_dispatch()=0 as live_preserved \gset
\if :live_preserved
\else
  \echo 'Live lease was reclaimed'
  \quit 1
\endif
update private.fam_agent_tasks set lease_expires_at=now()-interval '1 minute',claimed_by='other-worker'
where id='55555555-5555-4555-8555-555555555555';
select public.recover_fam_expired_coder_dispatch()=0 as foreign_preserved \gset
\if :foreign_preserved
\else
  \echo 'Foreign lease was reclaimed'
  \quit 1
\endif
update private.fam_agent_tasks set claimed_by='fam-agent-qwen-coder-v1-125-1'
where id='55555555-5555-4555-8555-555555555555';
select public.reserve_fam_inspector_dispatch() as inspector_recovered \gset
\if :inspector_recovered
\else
  \echo 'Inspector lease blocked dispatch'
  \quit 1
\endif
-- Old queued tasks cannot be dispatched, so retire them without a model run.
update private.fam_agent_tasks set status='queued',created_at=now()-interval '8 days'
where id in ('55555555-5555-4555-8555-555555555555',
  (select agent_task_id from private.fam_owner_request_triage where request_id=:'test_request'::uuid));
select public.recover_fam_expired_coder_dispatch()=2 as stale_retired \gset
\if :stale_retired
\else
  \echo 'Stale queued tasks were not retired'
  \quit 1
\endif
select public.recover_fam_expired_coder_dispatch()=0 as idempotent \gset
\if :idempotent
\else
  \echo 'Recovery duplicated events'
  \quit 1
\endif
-- A backlog is drained in bounded passes, including both expired leases and
-- stale queued tasks. Each synthetic task has a matching INSPECTOR signal.
insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,source,
  approval_required,payload,claimed_by,lease_expires_at,attempt_count,max_attempts,created_at)
select ('c3000000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid,
  'technical','coder_patch_request','Synthetic backlog','Synthetic only',
  case when i <= 26 then 'in_progress' else 'queued' end,'scheduled_audit',false,
  '{"task_key":"audit_agent_infrastructure","event_code":"ci_workflow_failure","page_area":"agent_infrastructure","occurrences":1}'::jsonb,
  case when i <= 26 then 'fam-agent-qwen-coder-v1-125-1' end,
  case when i <= 26 then now()-interval '1 minute' end,1,2,now()-interval '8 days'
from generate_series(1,52) i;
insert into private.fam_agent_inspector_signals(event_id,signal_code,signature,outcome,task_id)
select 'synthetic:backlog-' || i,'ci_workflow_failure','ci_workflow_failure','queued',
  ('c3000000-0000-4000-8000-' || lpad(i::text,12,'0'))::uuid from generate_series(1,52) i;
select public.recover_fam_expired_coder_dispatch()=50 as bounded \gset
\if :bounded
\else
  \echo 'Recovery exceeded or failed to reach batch limits'
  \quit 1
\endif
select public.recover_fam_expired_coder_dispatch()=2 as drained \gset
\if :drained
\else
  \echo 'Recovery backlog not drained on next pass'
  \quit 1
\endif
select public.recover_fam_expired_coder_dispatch()=0 and count(*)=52 as logged_once
from private.fam_agent_task_events where actor='fam-governance-recovery-v1'
  and task_id::text like 'c3000000-0000-4000-8000-%' \gset
\if :logged_once
\else
  \echo 'Recovery events duplicated or missing'
  \quit 1
\endif
rollback;
\echo FAM_EXPIRED_CODER_DISPATCH_PASSED
