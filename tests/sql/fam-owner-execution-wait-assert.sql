-- Disposable synthetic database only. All changes are rolled back.
begin;
do $test$
declare
  v_request uuid := '99999999-9999-4999-8999-999999999991';
  v_owner uuid := '99999999-9999-4999-8999-999999999992';
  v_lease uuid := '99999999-9999-4999-8999-999999999993';
  v_plan jsonb := '{"lead_role":"orchestrator","support_roles":[],"next_step":"ask_owner_to_clarify_or_split_request","executor_task_key":null,"risk":"low","confidence":"low","reason_code":"qwen_approval_required"}';
begin
  -- Full Supabase schemas run a profile trigger; minimal CI fixtures only have id.
  if exists (select 1 from pg_catalog.pg_attribute
    where attrelid='auth.users'::regclass and attname='raw_user_meta_data' and not attisdropped) then
    execute 'insert into auth.users(id,raw_user_meta_data) values ($1,$2)'
      using v_owner, '{"first_name":"Synthetic","last_name":"Fixture","person_type":"parent"}'::jsonb;
  else
    insert into auth.users(id) values(v_owner);
  end if;
  insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
    values(v_request,v_owner,v_request,'FAM_CURRENT','Synthetic accessibility audit request');
  update private.fam_owner_request_triage set status='claimed',attempt_count=1,
    claimed_by='fam-agent-worker-v1',lease_token=v_lease,claimed_at=now(),
    lease_expires_at=now()+interval '5 minutes'
    where request_id=v_request;
  perform set_config('request.jwt.claim.role','service_role',true);
  begin
    perform public.finish_fam_owner_request_triage(v_request,'fam-agent-worker-v1',v_lease,'plan_ready',v_plan);
    raise exception 'Invalid approval-only status was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.finish_fam_owner_request_triage(v_request,'fam-agent-worker-v1',v_lease,'needs_clarification',v_plan || '{"risk":"high"}'::jsonb);
    raise exception 'Invalid approval-only risk was accepted';
  exception when invalid_parameter_value then null;
  end;
  if not public.finish_fam_owner_request_triage(v_request,'fam-agent-worker-v1',v_lease,'needs_clarification',v_plan) then
    raise exception 'Approval reason was not saved';
  end if;
  if not exists(select 1 from private.fam_owner_request_triage where request_id=v_request
    and result_code='qwen_approval_required' and agent_task_id is null) then
    raise exception 'Approval reason or task isolation failed';
  end if;
  if not exists(select 1 from private.fam_owner_request_triage_events where request_id=v_request
    and summary='Поручение распознано; запуск Qwen требует отдельного согласования.') then
    raise exception 'Approval event was not recorded';
  end if;
  if public.finish_fam_owner_request_triage(v_request,'fam-agent-worker-v1',v_lease,'needs_clarification',v_plan) then
    raise exception 'Duplicate finish was accepted';
  end if;
  if has_function_privilege('authenticated','public.finish_fam_owner_request_triage(uuid,text,uuid,text,jsonb)','execute') then
    raise exception 'Client can execute protected RPC';
  end if;
end;
$test$;
rollback;
