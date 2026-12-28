-- Disposable synthetic records only. Never commit fixtures.
begin;
select set_config('request.jwt.claim.role','service_role',true);
do $test$
declare
  legal_id uuid := '77777777-7777-4777-8777-777777777771';
  safety_id uuid := '77777777-7777-4777-8777-777777777772';
  invalid_id uuid := '77777777-7777-4777-8777-777777777773';
  technical_id uuid := '77777777-7777-4777-8777-777777777774';
  n integer;
  e jsonb;
begin
  if has_function_privilege('authenticated','public.process_fam_owner_support_handoffs(integer)','execute')
     or has_function_privilege('anon','public.process_fam_owner_support_handoffs(integer)','execute')
     or not has_function_privilege('service_role','public.process_fam_owner_support_handoffs(integer)','execute')
     or has_table_privilege('authenticated','private.fam_owner_support_reviews','select') then
    raise exception 'Support handoff privileges invalid';
  end if;
  insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
  select id,'11111111-1111-4111-8111-111111111111',id,'FAM_CURRENT','Synthetic review only'
  from (values(legal_id),(safety_id),(invalid_id),(technical_id)) x(id);
  update private.fam_owner_request_triage set status='plan_ready',finished_at=now(),
    plan='{"lead_role":"legal","next_step":"legal_advisory","reason_code":"legal_scope","support_roles":["safety","quality"]}'
    where request_id=legal_id;
  update private.fam_owner_request_triage set status='plan_ready',finished_at=now(),
    plan='{"lead_role":"safety","next_step":"security_review","reason_code":"security_scope","support_roles":["legal","quality"]}'
    where request_id=safety_id;
  update private.fam_owner_request_triage set status='plan_ready',finished_at=now(),
    plan='{"lead_role":"legal","next_step":"unknown","reason_code":"legal_scope","support_roles":["unsafe"]}'
    where request_id=invalid_id;
  update private.fam_owner_request_triage set status='plan_ready',finished_at=now(),
    plan='{"lead_role":"safety","next_step":"confirm_technical_issue","reason_code":"technical_issue","support_roles":["technical","quality","orchestrator"]}'
    where request_id=technical_id;
  n := public.process_fam_owner_support_handoffs(1);
  if n<>1 then raise exception 'Support batch bound failed'; end if;
  n := public.process_fam_owner_support_handoffs(3);
  if n<>3 or public.process_fam_owner_support_handoffs(3)<>0 then
    raise exception 'Support replay not idempotent';
  end if;
  select evidence into e from private.fam_owner_support_reviews where request_id=legal_id;
  if e->>'contract_valid' <> 'true' or e->>'release_authorized' <> 'false'
     or e->'roles'->0->>'role' <> 'safety' or e->'roles'->1->>'state' <> 'plan_contract_checked'
     or e->'security_checks' is null then raise exception 'Legal support evidence invalid'; end if;
  select evidence into e from private.fam_owner_support_reviews where request_id=safety_id;
  if e->'roles'->0->>'state' <> 'human_review_pending'
     or e->'roles'->1->>'state' <> 'plan_contract_checked'
     or e->'observations'->'legal_topics' <> '["access_control"]'::jsonb then raise exception 'Safety support invalid'; end if;
  select evidence into e from private.fam_owner_support_reviews where request_id=technical_id;
  if e->>'contract_valid' <> 'true' or e->'observations'->'technical' is null
     or pg_catalog.jsonb_typeof(e->'observations'->'operations') <> 'object'
     or e->'roles'->2->>'role' <> 'orchestrator' then raise exception 'Technical support invalid'; end if;
  select evidence into e from private.fam_owner_support_reviews where request_id=invalid_id;
  if e->>'contract_valid' <> 'false' or e->'roles' <> '[]'::jsonb then raise exception 'Invalid contract accepted'; end if;
  if (select observed from public.get_fam_staff_handoff_evidence() where role_key='quality') is not null then
    raise exception 'Small support sample exposed';
  end if;
  insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
  select id,'11111111-1111-4111-8111-111111111111',id,'FAM_CURRENT','Synthetic review only'
  from (values('77777777-7777-4777-8777-777777777775'::uuid),('77777777-7777-4777-8777-777777777776'::uuid)) x(id);
  update private.fam_owner_request_triage set status='plan_ready',finished_at=now(),
    plan='{"lead_role":"legal","next_step":"legal_advisory","reason_code":"legal_scope","support_roles":["safety","quality"]}'
    where request_id in ('77777777-7777-4777-8777-777777777775','77777777-7777-4777-8777-777777777776');
  n := public.process_fam_owner_support_handoffs(3);
  if n <> 2
     or (select observed from public.get_fam_staff_handoff_evidence() where role_key='quality') is distinct from true
     or (select observed from public.get_fam_staff_handoff_evidence() where role_key='technical') is not null then
    raise exception 'Support aggregate threshold invalid';
  end if;
  if exists(select 1 from private.fam_owner_support_reviews where evidence::text like '%Synthetic review%') then
    raise exception 'Free text leaked into support evidence';
  end if;
  begin
    perform public.process_fam_owner_support_handoffs(4);
    raise exception 'Invalid batch accepted';
  exception when invalid_parameter_value then null; end;
end;
$test$;
-- Inject a failing observation source. One broken handoff must not stop
-- another, and a persistent failure must stop after two attempts.
savepoint support_fault;
do $fault_test$
declare broken uuid := '77777777-7777-4777-8777-777777777777';
  other uuid := '77777777-7777-4777-8777-777777777778';
  e jsonb;
  n integer;
begin
  insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
  select id,'11111111-1111-4111-8111-111111111111',id,'FAM_CURRENT','Synthetic fault test'
  from (values(broken),(other)) x(id);
  update private.fam_owner_request_triage set status='plan_ready',finished_at=now(),
    plan='{"lead_role":"safety","next_step":"confirm_technical_issue","reason_code":"technical_issue","support_roles":["technical","quality","orchestrator"]}'
    where request_id=broken;
  update private.fam_owner_request_triage set status='plan_ready',finished_at=now(),
    plan='{"lead_role":"legal","next_step":"legal_advisory","reason_code":"legal_scope","support_roles":["safety","quality"]}'
    where request_id=other;
  execute $ddl$create or replace function public.get_fam_technical_health_observation()
    returns jsonb language plpgsql stable security invoker set search_path = ''
    as $fault$ begin raise exception 'synthetic_source_failure'; end; $fault$ $ddl$;
  n := public.process_fam_owner_support_handoffs(3);
  if n <> 2
     or not exists(select 1 from private.fam_owner_support_reviews where request_id=other)
     or exists(select 1 from private.fam_owner_support_reviews where request_id=broken)
     or (select plan->'support_failure'->>'attempts' from private.fam_owner_request_triage where request_id=broken) is distinct from '1'
  then raise exception 'Support failure isolation failed'; end if;
  n := public.process_fam_owner_support_handoffs(3);
  if n <> 1 then raise exception 'Support retry missing'; end if;
  n := public.process_fam_owner_support_handoffs(3);
  if n <> 0 then raise exception 'Support retry bound failed'; end if;
  select evidence into strict e from private.fam_owner_support_reviews where request_id=broken;
  if e->>'contract_valid' <> 'false' or e->>'release_authorized' <> 'false'
     or (select plan->'support_failure'->>'code' from private.fam_owner_request_triage where request_id=broken) <> 'support_check_failed'
  then raise exception 'Support failure recorded as success'; end if;
end;
$fault_test$;
rollback to savepoint support_fault;
release savepoint support_fault;
-- Rehearse the non-destructive rollback permission boundary.
savepoint support_rollback;
\ir ../../docs/sql/fam-owner-support-rollback.sql
do $rollback_test$
begin
  if has_function_privilege('service_role','public.process_fam_owner_support_handoffs(integer)','execute')
     or (select count(*) from public.get_fam_staff_handoff_evidence()) <> 4
     or (select count(*) from private.fam_owner_support_reviews where request_id in (
       '77777777-7777-4777-8777-777777777771','77777777-7777-4777-8777-777777777772',
       '77777777-7777-4777-8777-777777777773','77777777-7777-4777-8777-777777777774',
       '77777777-7777-4777-8777-777777777775','77777777-7777-4777-8777-777777777776')) <> 6 then
    raise exception 'Support rollback boundary invalid';
  end if;
end;
$rollback_test$;
rollback to savepoint support_rollback;
release savepoint support_rollback;
rollback;
\echo FAM_OWNER_SUPPORT_HANDOFFS_PASSED
