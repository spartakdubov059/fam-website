-- Run only after the previous worker and report code are restored.
-- Use psql --single-transaction -v ON_ERROR_STOP=1. Preserve all audit rows.
revoke execute on function public.process_fam_owner_support_handoffs(integer) from service_role;
revoke all on private.fam_owner_support_retries from service_role;
create or replace function public.get_fam_staff_handoff_evidence()
returns table(role_key text, observed boolean)
language sql stable security invoker set search_path = ''
as $function$
  with recent as (
    select plan from private.fam_owner_request_triage
    where request_scope='FAM_CURRENT' and status='plan_ready'
      and updated_at >= pg_catalog.now()-interval '7 days'
      and updated_at <= pg_catalog.now()+interval '5 minutes'
  )
  select 'orchestrator', (select case when pg_catalog.count(*) >= 5 then true else null::boolean end from recent where
    plan->>'lead_role'='orchestrator' and plan->'operations_snapshot'->>'role'='orchestrator'
    and plan->'operations_snapshot'->>'state'='observed')
  union all select 'safety', (select case when pg_catalog.count(*) >= 5 then true else null::boolean end from recent where
    plan->>'lead_role'='safety' and plan->'security_snapshot'->>'role'='safety'
    and plan->'security_snapshot'->>'state'='observed')
  union all select 'legal', (select case when pg_catalog.count(*) >= 5 then true else null::boolean end from recent where
    plan->>'lead_role'='legal' and plan->'legal_advisory'->>'role'='legal'
    and plan->'legal_advisory'->>'status'='human_review_pending'
    and plan->'legal_advisory'->>'release_authority'='false')
  union all select 'growth', (select case when pg_catalog.count(*) >= 5 then true else null::boolean end from recent where
    plan->>'lead_role'='growth' and plan->'development_advisory'->>'role'='growth'
    and plan->'development_advisory'->>'state' in ('confirmed','checked_no_signal','partial_data')
    and plan->'development_advisory'->>'release_authority'='false');
$function$;
revoke all on function public.get_fam_staff_handoff_evidence() from public,anon,authenticated;
grant execute on function public.get_fam_staff_handoff_evidence() to service_role;
