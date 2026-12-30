-- Thresholded advisory QA only; never code QA or release approval.
begin;
create or replace function public.get_fam_staff_handoff_evidence()
returns table(role_key text, observed boolean)
language sql stable security invoker set search_path = ''
as $function$
  with recent as (
    select plan from private.fam_owner_request_triage
    where request_scope='FAM_CURRENT' and status='plan_ready'
      and updated_at >= pg_catalog.now()-interval '7 days'
      and updated_at <= pg_catalog.now()+interval '5 minutes'
  ), support as (
    select r.evidence from private.fam_owner_support_reviews r
    join private.fam_owner_request_triage t on t.request_id=r.request_id
    where t.request_scope='FAM_CURRENT' and r.checked_at >= pg_catalog.now()-interval '7 days'
      and r.checked_at <= pg_catalog.now()+interval '5 minutes'
      and r.evidence->>'contract_valid'='true'
  )
  select 'orchestrator', (select case when pg_catalog.count(*) >= 5 then true else null::boolean end from recent where
    plan->>'lead_role'='orchestrator' and plan->'operations_snapshot'->>'role'='orchestrator'
    and plan->'operations_snapshot'->>'state'='observed')
  -- False is a confirmed negative catalog result, not an absent sample.
  union all select 'safety', (select case when pg_catalog.count(*) >= 5 then
    pg_catalog.bool_and((plan->'security_snapshot'->>'protected_rpc_permissions')::boolean
      and (plan->'security_snapshot'->>'private_tables_rls_enabled')::boolean
      and (plan->'security_snapshot'->>'private_tables_no_client_grants')::boolean)
    else null::boolean end from recent where
    plan->>'lead_role'='safety' and plan->'security_snapshot'->>'role'='safety'
    and plan->'security_snapshot'->>'state'='observed'
    and pg_catalog.jsonb_typeof(plan->'security_snapshot'->'protected_rpc_permissions')='boolean'
    and pg_catalog.jsonb_typeof(plan->'security_snapshot'->'private_tables_rls_enabled')='boolean'
    and pg_catalog.jsonb_typeof(plan->'security_snapshot'->'private_tables_no_client_grants')='boolean')
  union all select 'legal', (select case when pg_catalog.count(*) >= 5 then true else null::boolean end from recent where
    plan->>'lead_role'='legal' and plan->'legal_advisory'->>'role'='legal'
    and plan->'legal_advisory'->>'status'='human_review_pending'
    and plan->'legal_advisory'->>'release_authority'='false')
  union all select 'growth', (select case when pg_catalog.count(*) >= 5 then true else null::boolean end from recent where
    plan->>'lead_role'='growth' and plan->'development_advisory'->>'role'='growth'
    and plan->'development_advisory'->>'state' in ('confirmed','checked_no_signal','partial_data')
    and plan->'development_advisory'->>'release_authority'='false')
  union all select 'technical', (select case when pg_catalog.count(*) >= 5 then true else null::boolean end from support
    where evidence->'roles' @> '[{"role":"technical","state":"aggregate_observed"}]'::jsonb)
  union all select 'quality', (select case when pg_catalog.count(*) >= 5 then true else null::boolean end from support
    where evidence->'roles' @> '[{"role":"quality","state":"plan_contract_checked"}]'::jsonb)
  union all select 'development_qa', (select case when pg_catalog.count(*) >= 5 then true else null::boolean end
    from private.fam_owner_request_triage t
    where t.request_scope='FAM_CURRENT' and t.status='plan_ready'
      and t.finished_at >= pg_catalog.now()-interval '7 days'
      and t.finished_at <= pg_catalog.now()+interval '5 minutes'
      and t.plan->>'lead_role'='growth'
      and t.plan->'development_advisory'->>'role'='growth'
      and t.plan->'development_advisory'->>'qa_status'='passed'
      and t.plan->'development_advisory'->>'state' in ('confirmed','checked_no_signal','partial_data')
      and t.plan->'development_advisory'->>'release_authority'='false');
$function$;
revoke all on function public.get_fam_staff_handoff_evidence() from public,anon,authenticated;
grant execute on function public.get_fam_staff_handoff_evidence() to service_role;
commit;
