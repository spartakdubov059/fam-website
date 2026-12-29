-- Synthetic SQL contract test. No actual model execution or publication.
-- No PR, owner approval, merge or deployment is simulated.
begin;
-- Isolate this replay from earlier synthetic fixtures. All changes roll back.
update private.fam_owner_request_triage set status='failed',claimed_by=null,
 lease_token=null,lease_expires_at=null,finished_at=now()
where status in ('queued','claimed');
update private.fam_agent_tasks set status='blocked'
where agent_key='technical' and task_type='coder_patch_request'
 and status in ('queued','claimed','in_progress','failed');
update private.fam_owner_authorizations set enabled=true
where user_id='11111111-1111-4111-8111-111111111111';
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true) as ignored \gset
select set_config('request.jwt.claim.role','authenticated',true) as ignored \gset
set local role authenticated;
select request_id as req from public.submit_fam_owner_request(
 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee','FAM_CURRENT',
 'исправь отображение блока объявлений на сайте') \gset
reset role;
select set_config('request.jwt.claim.role','service_role',true) as ignored \gset
set local role service_role;
select request_id as claimed,lease_token as lease
from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120) \gset
select :'req'::uuid=:'claimed'::uuid as correct_request \gset
\if :correct_request
\else
 \echo 'unexpected_request'
 select 1/0;
\endif
select public.finish_fam_owner_request_triage(
 :'claimed'::uuid,'fam-agent-worker-v1',:'lease'::uuid,'task_queued',
 '{"lead_role":"technical","support_roles":["growth","quality","safety"],"next_step":"queue_owner_ui_change","executor_task_key":"owner_code_request","risk":"low","confidence":"high","reason_code":"product_improvement"}'::jsonb
) as queued \gset
\if :queued
\else
 \echo 'queue_failed'
 select 1/0;
\endif
select agent_task_id as expected_task from private.fam_owner_request_triage where request_id=:'req'::uuid \gset
select id as task,task_key as claimed_key,length(task_instruction) as instruction_len,lower(task_instruction)= 'исправь отображение блока объявлений на сайте' as instruction_ok
from public.claim_fam_agent_coder_tasks('fam-agent-qwen-coder-v1-1001-1',1,7200) \gset
select :'task'::uuid=:'expected_task'::uuid as correct_task \gset
\echo correct_task=:correct_task claimed_key=:claimed_key instruction_ok=:instruction_ok instruction_len=:instruction_len
\if :correct_task
\else
 \echo 'wrong_task'
 select 1/0;
\endif
\if :instruction_ok
\else
 \echo 'instruction_mismatch'
 select 1/0;
\endif
select public.start_fam_agent_coder_task(:'task'::uuid,'fam-agent-qwen-coder-v1-1001-1',1800) as started \gset
\if :started
\else
 \echo 'start_failed'
 select 1/0;
\endif
select public.advance_fam_agent_coder_task(:'task'::uuid,'fam-agent-qwen-coder-v1-1001-1','model_generated',null) as generated \gset
\if :generated
\else
 \echo 'generation_record_failed'
 select 1/0;
\endif
-- Synthetic tree identifiers exercise the verified-tree contract.
select public.advance_fam_qwen_verified_tree(:'task'::uuid,'fam-agent-qwen-coder-v1-1001-1','qa_passed',repeat('a',40)) as qa \gset
\if :qa
\else
 \echo 'qa_record_failed'
 select 1/0;
\endif
select public.advance_fam_qwen_verified_tree(:'task'::uuid,'fam-agent-qwen-coder-v1-1001-1','qa_passed',repeat('a',40)) as repeat_qa \gset
\if :repeat_qa
\else
 select 1/0;
\endif
select not public.advance_fam_qwen_verified_tree(:'task'::uuid,'fam-agent-qwen-coder-v1-1001-1','qa_passed',repeat('b',40)) as mismatch_rejected \gset
\if :mismatch_rejected
\else
 select 1/0;
\endif
select not public.advance_fam_qwen_verified_tree(:'task'::uuid,'fam-agent-qwen-coder-v1-1001-1','pr_created',repeat('b',40),4242,'https://github.com/spartakdubov059/fam-website/pull/4242',repeat('c',40)) as wrong_pr_tree_rejected \gset
\if :wrong_pr_tree_rejected
\else
 select 1/0;
\endif
reset role;
select count(*)=2 as events_ok from private.fam_agent_task_events
where task_id=:'task'::uuid and metadata->>'stage' in ('model_generated','qa_passed') \gset
\if :events_ok
\else
 \echo 'stage_history_missing'
 select 1/0;
\endif
select count(*)=1 as awaiting_pr from private.fam_agent_tasks
where id=:'task'::uuid and status='in_progress' and pr_url is null \gset
\if :awaiting_pr
\else
 \echo 'unexpected_release_state'
 select 1/0;
\endif
select set_config('request.jwt.claim.role','authenticated',true) as ignored \gset
set local role authenticated;
select count(*)=1 as boss_visible from public.get_fam_owner_request_triage(:'req'::uuid)
where task_status='in_progress' and task_result='qa_passed' \gset
\if :boss_visible
\else
 \echo 'report_not_visible'
 select 1/0;
\endif
reset role;
select set_config('request.jwt.claim.role','service_role',true) as ignored \gset
set local role service_role;
-- PR identifiers below are synthetic and exist only within this rollback.
select public.advance_fam_qwen_verified_tree(:'task'::uuid,'fam-agent-qwen-coder-v1-1001-1','pr_created',repeat('a',40),4242,'https://github.com/spartakdubov059/fam-website/pull/4242',repeat('c',40)) as pr_recorded \gset
\if :pr_recorded
\else
 select 1/0;
\endif
select public.advance_fam_qwen_verified_tree(:'task'::uuid,'fam-agent-qwen-coder-v1-1001-1','pr_created',repeat('a',40),4242,'https://github.com/spartakdubov059/fam-website/pull/4242',repeat('c',40)) as replay_ok \gset
\if :replay_ok
\else
 select 1/0;
\endif
select not public.advance_fam_qwen_verified_tree(:'task'::uuid,'fam-agent-qwen-coder-v1-1001-1','pr_created',repeat('b',40),4242,'https://github.com/spartakdubov059/fam-website/pull/4242',repeat('c',40)) as replay_mismatch \gset
\if :replay_mismatch
\else
 select 1/0;
\endif
rollback;
\echo 'verified_tree_contract_passed_rolled_back'
