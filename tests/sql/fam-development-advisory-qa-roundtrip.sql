-- Disposable database only. Verify persisted QA outcomes, legacy input and
-- the documented rollback/reapply procedure against the same RPC.
\set disposable 0
\getenv disposable FAM_DISPOSABLE_DB_TEST
\if :disposable
\else
  \echo 'Disposable database required'
  \quit 3
\endif
select md5(pg_catalog.pg_get_functiondef(
  'public.finish_fam_owner_development_advisory(uuid,text,uuid,jsonb,jsonb)'::regprocedure
)) as original_digest \gset
begin;
insert into private.fam_owner_authorizations(user_id,enabled)
values ('11111111-1111-4111-8111-111111111111',true)
on conflict(user_id) do update set enabled=true;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select request_id as legacy_id from public.submit_fam_owner_request(
  '11111111-2222-4333-8444-555555555551','FAM_CURRENT','Оцени интерфейс платформы'
) \gset
reset role;
select set_config('request.jwt.claim.role','service_role',true);
set local role service_role;
select request_id as claimed_id, lease_token as lease
from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120) \gset
select 1 / case when :'claimed_id'::uuid=:'legacy_id'::uuid and
  public.finish_fam_owner_development_advisory(:'claimed_id'::uuid,'fam-agent-worker-v1',:'lease'::uuid,
    '{"lead_role":"growth","support_roles":["technical","quality","legal"],"next_step":"prepare_safe_preview_options","executor_task_key":null,"risk":"low","confidence":"high","reason_code":"product_improvement"}',
    '{"state":"confirmed","latest_report_date":"2026-12-27","proposal_keys":["review_listing_discovery"]}')
  then 1 else 0 end;
reset role;
select 1 / case when exists(select 1 from private.fam_owner_request_triage
  where request_id=:'legacy_id'::uuid and plan->'development_advisory'->>'qa_status'='not_evaluated')
  then 1 else 0 end;
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select request_id as failed_id from public.submit_fam_owner_request(
  '11111111-2222-4333-8444-555555555552','FAM_CURRENT','Оцени интерфейс платформы'
) \gset
reset role;
select set_config('request.jwt.claim.role','service_role',true);
set local role service_role;
select request_id as claimed_id, lease_token as lease
from public.claim_fam_owner_request_triage('fam-agent-worker-v1',1,120) \gset
select 1 / case when :'claimed_id'::uuid=:'failed_id'::uuid and
  public.finish_fam_owner_development_advisory(:'claimed_id'::uuid,'fam-agent-worker-v1',:'lease'::uuid,
    '{"lead_role":"growth","support_roles":["technical","quality","legal"],"next_step":"prepare_safe_preview_options","executor_task_key":null,"risk":"low","confidence":"high","reason_code":"product_improvement"}',
    '{"state":"unavailable","latest_report_date":null,"proposal_keys":[],"qa_status":"failed"}')
  then 1 else 0 end;
reset role;
select 1 / case when exists(select 1 from private.fam_owner_request_triage
  where request_id=:'failed_id'::uuid and plan->'development_advisory'->>'qa_status'='failed'
    and plan->'development_advisory'->'proposal_keys'='[]'::jsonb)
  then 1 else 0 end;
rollback;
-- Restore the previous RPC, verify its contract, then reapply the candidate.
\ir ../../docs/sql/fam-development-advisory-qa-rollback.sql
select 1 / case when position('qa_status' in pg_catalog.pg_get_functiondef(
  'public.finish_fam_owner_development_advisory(uuid,text,uuid,jsonb,jsonb)'::regprocedure))=0
  then 1 else 0 end;
\ir ../../supabase/migrations/20261218024000_fam_development_advisory_qa_evidence.sql
select 1 / case when md5(pg_catalog.pg_get_functiondef(
  'public.finish_fam_owner_development_advisory(uuid,text,uuid,jsonb,jsonb)'::regprocedure
))=:'original_digest' then 1 else 0 end;
\echo FAM_DEVELOPMENT_ADVISORY_QA_ROUNDTRIP_PASSED
