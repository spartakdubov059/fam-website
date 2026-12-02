-- Runs after the inbox and Boss-triage migrations against a disposable PostgreSQL.
insert into auth.users(id) values ('11111111-1111-4111-8111-111111111111') on conflict do nothing;
insert into private.fam_owner_authorizations(user_id, enabled)
values ('11111111-1111-4111-8111-111111111111', true)
on conflict (user_id) do update set enabled = true;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;

select request_id as first_request_id
from public.submit_fam_owner_request(
  '22222222-2222-4222-8222-222222222222', 'FAM_CURRENT', 'Проверить синтетическую ошибку страницы'
) \gset
select request_id as duplicate_request_id, inserted as duplicate_inserted
from public.submit_fam_owner_request(
  '22222222-2222-4222-8222-222222222222', 'FAM_CURRENT', 'Проверить синтетическую ошибку страницы'
) \gset
\if :duplicate_inserted
  \echo 'duplicate intake unexpectedly inserted a second request'
  \quit 1
\endif

-- The authenticated owner sees only the structured plan for the owner's own request.
reset role;
select set_config('request.jwt.claim.role', 'service_role', false);
set role service_role;
select request_id as claimed_request_id, lease_token as first_lease_token
from public.claim_fam_owner_request_triage('fam-agent-worker-v1', 3, 120) \gset
select public.finish_fam_owner_request_triage(
  :'claimed_request_id'::uuid, 'fam-agent-worker-v1', :'first_lease_token'::uuid, 'plan_ready',
  '{"lead_role":"safety","support_roles":["technical","quality","orchestrator"],"next_step":"confirm_technical_issue","executor_task_key":null,"risk":"medium","confidence":"high","reason_code":"technical_issue"}'::jsonb
) as first_finish \gset
\if :first_finish
\else
  \echo 'valid leased result did not finish'
  \quit 1
\endif

reset role;
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
select count(*) > 0 as owner_status_visible
from public.get_fam_owner_request_triage(:'first_request_id'::uuid) \gset
\if :owner_status_visible
\else
  \echo 'owner cannot read own triage status'
  \quit 1
\endif

-- Exact supported owner request creates one fixed Qwen task with no free text or fabricated incident signal.
reset role;
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
select request_id as qwen_owner_request_id
from public.submit_fam_owner_request(
  '44444444-4444-4444-8444-444444444444', 'FAM_CURRENT', 'Провести аудит доступности интерфейса'
) \gset
reset role;
select set_config('request.jwt.claim.role', 'service_role', false);
set role service_role;
select request_id as qwen_triage_request_id, lease_token as qwen_triage_lease
from public.claim_fam_owner_request_triage('fam-agent-worker-v1', 3, 120) \gset
select public.finish_fam_owner_request_triage(
  :'qwen_triage_request_id'::uuid, 'fam-agent-worker-v1', :'qwen_triage_lease'::uuid, 'task_queued',
  '{"lead_role":"technical","support_roles":["quality","safety"],"next_step":"queue_fixed_qwen_audit","executor_task_key":"audit_accessibility","risk":"low","confidence":"high","reason_code":"technical_issue"}'::jsonb
) as qwen_task_created \gset
\if :qwen_task_created
\else
  \echo 'fixed owner audit did not create its Qwen task'
  \quit 1
\endif
select count(*) = 1 as one_owner_task
from private.fam_agent_tasks where source='owner_request' and payload->>'event_code'='owner_request'
  and payload->>'task_key'='audit_accessibility' and (payload->>'occurrences')::integer=0 \gset
\if :one_owner_task
\else
  \echo 'owner task was missing, duplicated, or used a fake incident signal'
  \quit 1
\endif
select count(*) = 0 as no_free_text_in_task
from private.fam_agent_tasks
where source='owner_request'
  and (title like '%Провести аудит%' or description like '%Провести аудит%' or payload::text like '%Провести аудит%') \gset
\if :no_free_text_in_task
\else
  \echo 'owner request text leaked into the Qwen queue'
  \quit 1
\endif
reset role;
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
select count(*)=1 as owner_sees_fixed_task_progress
from public.get_fam_owner_request_triage(:'qwen_owner_request_id'::uuid)
where triage_status='task_queued' and task_status='queued' \gset
\if :owner_sees_fixed_task_progress
\else
  \echo 'owner cannot read the linked fixed task status'
  \quit 1
\endif
reset role;
select set_config('request.jwt.claim.role', 'service_role', false);
set role service_role;
select public.finish_fam_owner_request_triage(
  :'qwen_triage_request_id'::uuid, 'fam-agent-worker-v1', :'qwen_triage_lease'::uuid, 'task_queued',
  '{"lead_role":"technical","support_roles":["quality","safety"],"next_step":"queue_fixed_qwen_audit","executor_task_key":"audit_accessibility","risk":"low","confidence":"high","reason_code":"technical_issue"}'::jsonb
) = false as repeated_finish_is_idempotent \gset
\if :repeated_finish_is_idempotent
\else
  \echo 'repeated triage finish altered task state'
  \quit 1
\endif

select id as qwen_task_id from public.claim_fam_agent_coder_tasks('fam-agent-qwen-coder-v1',1,7200) \gset
select count(*) = 1 as qwen_owner_task_claimed
from private.fam_agent_tasks where id=:'qwen_task_id'::uuid and status='claimed'
  and attempt_count=1 and payload->>'event_code'='owner_request' \gset
\if :qwen_owner_task_claimed
\else
  \echo 'Qwen coder bridge did not accept the fixed owner task'
  \quit 1
\endif
update private.fam_agent_tasks set lease_expires_at=pg_catalog.clock_timestamp()-interval '1 second'
where id=:'qwen_task_id'::uuid;
select id as qwen_retry_task_id from public.claim_fam_agent_coder_tasks('fam-agent-qwen-coder-v1',1,7200) \gset
select :'qwen_retry_task_id'::uuid = :'qwen_task_id'::uuid as qwen_owner_task_reclaimed,
  (select attempt_count=2 from private.fam_agent_tasks where id=:'qwen_task_id'::uuid) as qwen_second_attempt \gset
\if :qwen_owner_task_reclaimed
\else
  \echo 'Qwen owner task did not recover after lease expiry'
  \quit 1
\endif
\if :qwen_second_attempt
\else
  \echo 'Qwen owner task did not consume only its second attempt'
  \quit 1
\endif
update private.fam_agent_tasks set lease_expires_at=pg_catalog.clock_timestamp()-interval '1 second'
where id=:'qwen_task_id'::uuid;
select count(*)=0 as no_third_qwen_attempt
from public.claim_fam_agent_coder_tasks('fam-agent-qwen-coder-v1',1,7200) \gset
\if :no_third_qwen_attempt
\else
  \echo 'Qwen owner task exceeded the two-attempt limit'
  \quit 1
\endif
select status='failed' and attempt_count=2 as qwen_task_stopped_after_two
from private.fam_agent_tasks where id=:'qwen_task_id'::uuid \gset
\if :qwen_task_stopped_after_two
\else
  \echo 'Qwen owner task did not stop after the final lease expired'
  \quit 1
\endif

reset role;
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$ begin
  begin
    perform count(*) from private.fam_owner_requests;
    raise exception 'authenticated role unexpectedly read private request text';
  exception when insufficient_privilege then null;
  end;
end $$;

-- A second request is reclaimed once after expiry and then stops after attempt two.
reset role;
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
select request_id as retry_request_id
from public.submit_fam_owner_request(
  '33333333-3333-4333-8333-333333333333', 'FAM_CURRENT', 'Проверить синтетический сбой очереди'
) \gset
reset role;
select set_config('request.jwt.claim.role', 'service_role', false);
set role service_role;
select request_id as first_retry_claim, lease_token as ignored_token
from public.claim_fam_owner_request_triage('fam-agent-worker-v1', 3, 120) \gset
reset role;
update private.fam_owner_request_triage
set lease_expires_at = pg_catalog.clock_timestamp() - interval '1 second'
where request_id = :'retry_request_id'::uuid;
set role service_role;
select request_id as second_retry_claim, lease_token as second_retry_token, (attempt_count = 2) as second_attempt_is_two
from public.claim_fam_owner_request_triage('fam-agent-worker-v1', 3, 120) \gset
\if :second_attempt_is_two
\else
  \echo 'expired lease was not reclaimed as attempt two'
  \quit 1
\endif
reset role;
update private.fam_owner_request_triage
set lease_expires_at = pg_catalog.clock_timestamp() - interval '1 second'
where request_id = :'retry_request_id'::uuid;
set role service_role;
select count(*) = 0 as exhausted_call_returns_no_lease
from public.claim_fam_owner_request_triage('fam-agent-worker-v1', 3, 120) \gset
\if :exhausted_call_returns_no_lease
\else
  \echo 'exhausted request was claimed again'
  \quit 1
\endif
select status = 'failed' and attempt_count = 2 as exhausted_stopped
from private.fam_owner_request_triage where request_id = :'retry_request_id'::uuid \gset
\if :exhausted_stopped
\else
  \echo 'request did not stop after two attempts'
  \quit 1
\endif
reset role;
select count(*) >= 3 as request_history_retained
from private.fam_owner_request_triage_events where request_id = :'retry_request_id'::uuid \gset
\if :request_history_retained
\else
  \echo 'retry event history missing'
  \quit 1
\endif

\echo 'Owner intake, private status, plan persistence, lease recovery and retry cap passed.'
