-- Disposable synthetic owner requests only. Roll back all fixtures.
begin;
do $test$
declare i integer; v_request_id uuid; result boolean;
begin
  if has_function_privilege('authenticated','public.get_fam_staff_handoff_evidence()','execute')
     or has_function_privilege('anon','public.get_fam_staff_handoff_evidence()','execute')
     or not has_function_privilege('service_role','public.get_fam_staff_handoff_evidence()','execute') then
    raise exception 'Staff evidence grants invalid';
  end if;
  for i in 1..5 loop
    v_request_id := pg_catalog.gen_random_uuid();
    insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
    values(v_request_id,'11111111-1111-4111-8111-111111111111',pg_catalog.gen_random_uuid(),
      'FAM_CURRENT','Synthetic staff evidence test');
    update private.fam_owner_request_triage t set status='plan_ready',finished_at=pg_catalog.now()
      where t.request_id=v_request_id;
    update private.fam_owner_request_triage t set plan='{"lead_role":"legal","legal_advisory":{"role":"legal","status":"human_review_pending","release_authority":false}}'::jsonb
      where t.request_id=v_request_id;
    select observed into result from public.get_fam_staff_handoff_evidence() where role_key='legal';
    if (i < 5 and result is not null) or (i = 5 and result is distinct from true) then
      raise exception 'Staff evidence privacy threshold invalid at %',i;
    end if;
  end loop;
  for i in 1..5 loop
    v_request_id := pg_catalog.gen_random_uuid();
    insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
    values(v_request_id,'11111111-1111-4111-8111-111111111111',pg_catalog.gen_random_uuid(),
      'FAM_CURRENT','Synthetic catalog observation');
    update private.fam_owner_request_triage set status='plan_ready',finished_at=pg_catalog.now(),
      plan='{"lead_role":"safety","security_snapshot":{"role":"safety","state":"observed","protected_rpc_permissions":true,"private_tables_rls_enabled":true,"private_tables_no_client_grants":true}}'::jsonb
      where request_id=v_request_id;
    select observed into result from public.get_fam_staff_handoff_evidence() where role_key='safety';
    if (i < 5 and result is not null) or (i = 5 and result is distinct from true) then
      raise exception 'Safety evidence threshold invalid at %',i;
    end if;
  end loop;
  update private.fam_owner_request_triage set plan=jsonb_set(plan,'{security_snapshot,private_tables_rls_enabled}','false')
    where request_id=v_request_id;
  select observed into result from public.get_fam_staff_handoff_evidence() where role_key='safety';
  if result is distinct from false then raise exception 'Negative catalog check hidden'; end if;
  update private.fam_owner_request_triage set plan=plan #- '{security_snapshot,private_tables_rls_enabled}'
    where request_id=v_request_id;
  select observed into result from public.get_fam_staff_handoff_evidence() where role_key='safety';
  if result is not null then raise exception 'Malformed catalog check accepted'; end if;
  for i in 1..5 loop
    v_request_id := pg_catalog.gen_random_uuid();
    insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
    values(v_request_id,'11111111-1111-4111-8111-111111111111',pg_catalog.gen_random_uuid(),
      'FAM_CURRENT','Synthetic advisory QA evidence');
    update private.fam_owner_request_triage t set status='plan_ready',finished_at=pg_catalog.now(),
      plan='{"lead_role":"growth","development_advisory":{"role":"growth","state":"confirmed","qa_status":"passed","release_authority":false}}'::jsonb
      where t.request_id=v_request_id;
    select observed into result from public.get_fam_staff_handoff_evidence() where role_key='development_qa';
    if (i < 5 and result is not null) or (i = 5 and result is distinct from true) then
      raise exception 'Development QA evidence threshold invalid at %',i;
    end if;
  end loop;
  update private.fam_owner_request_triage t set plan=jsonb_set(t.plan,'{development_advisory,qa_status}','"failed"'::jsonb)
    where t.plan->'development_advisory'->>'qa_status'='passed';
  select observed into result from public.get_fam_staff_handoff_evidence() where role_key='development_qa';
  if result is not null then raise exception 'Failed development QA accepted'; end if;
  update private.fam_owner_request_triage t set updated_at=pg_catalog.now()-interval '8 days'
    where t.plan->>'lead_role'='legal';
  select observed into result from public.get_fam_staff_handoff_evidence() where role_key='legal';
  if result is not null then raise exception 'Stale staff evidence accepted'; end if;
end;
$test$;
rollback;
\echo FAM_STAFF_HANDOFF_EVIDENCE_PASSED
