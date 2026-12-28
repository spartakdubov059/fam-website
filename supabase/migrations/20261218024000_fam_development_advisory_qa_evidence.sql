-- Persist the deterministic advisory QA outcome alongside the leased handoff.
-- Legacy workers remain compatible and never receive an implicit QA pass.
begin;
create or replace function public.finish_fam_owner_development_advisory(
  p_request_id uuid, p_worker_id text, p_lease_token uuid, p_plan jsonb, p_evidence jsonb
) returns boolean language plpgsql security invoker set search_path = ''
as $function$
declare
  keys jsonb;
begin
  if p_evidence is not null and pg_catalog.jsonb_typeof(p_evidence)='object'
     and not (p_evidence ? 'qa_status') then
    p_evidence := p_evidence || pg_catalog.jsonb_build_object('qa_status','not_evaluated');
  end if;
  if pg_catalog.current_setting('request.jwt.claim.role',true) is distinct from 'service_role'
     and current_user <> 'service_role' then raise exception 'protected advisor required' using errcode='42501'; end if;
  if p_plan->>'lead_role' is distinct from 'growth' or p_plan->>'next_step' is distinct from 'prepare_safe_preview_options'
     or p_plan->>'reason_code' is distinct from 'product_improvement' or p_evidence is null
     or pg_catalog.jsonb_typeof(p_evidence) <> 'object'
     or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_evidence)) <> 4
     or not (p_evidence ?& array['state','latest_report_date','proposal_keys','qa_status'])
     or p_evidence->>'qa_status' is null or p_evidence->>'qa_status' not in ('passed','failed','not_evaluated')
     or (p_evidence->>'qa_status'='failed' and p_evidence->>'state' is distinct from 'unavailable')
     or (p_evidence->>'qa_status'='passed' and p_evidence->>'state' not in ('confirmed','checked_no_signal','partial_data'))
     or p_evidence->>'state' is null or p_evidence->>'state' not in ('confirmed','checked_no_signal','partial_data','no_data','unavailable')
     or pg_catalog.jsonb_typeof(p_evidence->'proposal_keys') <> 'array' then
    raise exception 'invalid advisor evidence' using errcode='22023';
  end if;
  keys := p_evidence->'proposal_keys';
  if pg_catalog.jsonb_array_length(keys)>2 or exists (
    select 1 from pg_catalog.jsonb_array_elements(keys) k
    where pg_catalog.jsonb_typeof(k) <> 'string' or (k #>> '{}') not in ('review_listing_discovery','review_idea_feedback_loop')
  ) or (select pg_catalog.count(distinct k) from pg_catalog.jsonb_array_elements(keys) k) <> pg_catalog.jsonb_array_length(keys)
    or ((p_evidence->>'state'='confirmed') <> (pg_catalog.jsonb_array_length(keys)>0))
    or (p_evidence->>'latest_report_date' is not null and
      (pg_catalog.jsonb_typeof(p_evidence->'latest_report_date') <> 'string' or p_evidence->>'latest_report_date' !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'))
    or (p_evidence->>'state'='confirmed' and p_evidence->>'latest_report_date' is null) then
    raise exception 'invalid advisor evidence' using errcode='22023';
  end if;
  if not public.finish_fam_owner_request_triage(p_request_id,p_worker_id,p_lease_token,'plan_ready',p_plan) then return false; end if;
  update private.fam_owner_request_triage set plan=plan || pg_catalog.jsonb_build_object('development_advisory',
    p_evidence || pg_catalog.jsonb_build_object('version',1,'role','growth','release_authority',false)),
    updated_at=pg_catalog.clock_timestamp() where request_id=p_request_id and request_scope='FAM_CURRENT';
  if not found then raise exception 'advisor handoff not saved'; end if;
  return true;
end;
$function$;
revoke all on function public.finish_fam_owner_development_advisory(uuid,text,uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.finish_fam_owner_development_advisory(uuid,text,uuid,jsonb,jsonb) to service_role;
commit;
