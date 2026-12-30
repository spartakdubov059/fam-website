-- Read-only confirmation after a lost response. No task is re-executed.
begin;
create function public.confirm_fam_owner_request_result(
  p_request_id uuid, p_worker_id text, p_attempt integer,
  p_status text, p_plan jsonb, p_evidence jsonb default null
) returns boolean language plpgsql stable security invoker set search_path = ''
as $function$
begin
  if pg_catalog.current_setting('request.jwt.claim.role',true) is distinct from 'service_role'
     and current_user <> 'service_role' then
    raise exception 'protected confirmation required' using errcode='42501';
  end if;
  if p_request_id is null or p_worker_id is distinct from 'fam-agent-worker-v1'
     or p_attempt is null or p_attempt not between 1 and 2
     or p_status is null or p_status not in ('plan_ready','task_queued','needs_clarification')
     or p_plan is null or pg_catalog.jsonb_typeof(p_plan)<>'object'
     or (select count(*) from pg_catalog.jsonb_object_keys(p_plan))<>7
     or not (p_plan ?& array['lead_role','support_roles','next_step','executor_task_key','risk','confidence','reason_code'])
     or (p_evidence is not null and pg_catalog.jsonb_typeof(p_evidence)<>'object')
     or ((p_plan->>'next_step'='prepare_safe_preview_options') <> (p_evidence is not null)) then
    return false;
  end if;
  return exists (
    select 1 from private.fam_owner_request_triage t
    where t.request_id=p_request_id and t.request_scope='FAM_CURRENT'
      and t.status=p_status and t.attempt_count=p_attempt
      and t.plan @> p_plan
      -- JSON containment alone ignores array order and duplicate elements.
      and t.plan->'support_roles'=p_plan->'support_roles'
      and (p_evidence is null or t.plan->'development_advisory' @> p_evidence)
      and exists (select 1 from private.fam_owner_request_triage_events e
        where e.request_id=t.request_id and e.event_type=p_status
          and e.actor=p_worker_id and e.attempt_number=p_attempt)
  );
end;
$function$;
revoke all on function public.confirm_fam_owner_request_result(uuid,text,integer,text,jsonb,jsonb)
  from public,anon,authenticated;
grant execute on function public.confirm_fam_owner_request_result(uuid,text,integer,text,jsonb,jsonb)
  to service_role;
commit;
