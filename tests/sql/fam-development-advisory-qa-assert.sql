begin;
set local role service_role;
do $test$
declare evidence jsonb;
begin
  if pg_catalog.has_function_privilege('authenticated',
      'public.finish_fam_owner_development_advisory(uuid,text,uuid,jsonb,jsonb)','EXECUTE') then
    raise exception 'advisory RPC exposed to client';
  end if;
  foreach evidence in array array[
    '{"state":"confirmed","latest_report_date":"2026-12-27","proposal_keys":["review_listing_discovery"],"qa_status":"failed"}'::jsonb,
    '{"state":"unavailable","latest_report_date":null,"proposal_keys":[],"qa_status":"passed"}'::jsonb,
    '{"state":"checked_no_signal","latest_report_date":"2026-12-27","proposal_keys":[],"qa_status":"invented"}'::jsonb,
    '{"state":"checked_no_signal","latest_report_date":"2026-12-27","proposal_keys":[],"qa_status":"passed","extra":true}'::jsonb
  ] loop
    begin
      perform public.finish_fam_owner_development_advisory(null,'fam-agent-worker-v1',null,
        '{"lead_role":"growth","next_step":"prepare_safe_preview_options","reason_code":"product_improvement"}'::jsonb,evidence);
      raise exception 'invalid QA evidence accepted';
    exception when sqlstate '22023' then null;
    end;
  end loop;
end;
$test$;
rollback;
