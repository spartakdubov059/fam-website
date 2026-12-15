-- Retain a fixed lifecycle result code so failures can be diagnosed without
-- storing prompts, task descriptions, model output, or personal data.
begin;

do $migration$
declare
  v_signature text := 'public.finish_fam_agent_coder_task(uuid,text,text)';
  v_function pg_catalog.regprocedure;
  v_definition text;
  v_old text := $old$insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
  values (v_updated,v_status,p_worker_id,v_summary);$old$;
  v_new text := $new$insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
  values (v_updated,v_status,p_worker_id,v_summary,
    pg_catalog.jsonb_build_object('result_code',p_result_code));$new$;
  v_old_occurrences integer;
  v_new_occurrences integer;
begin
  v_function := pg_catalog.to_regprocedure(v_signature);
  if v_function is null then
    raise exception 'Required Qwen finish RPC is missing; result-code audit cannot be enabled.';
  end if;

  v_definition := pg_catalog.pg_get_functiondef(v_function);
  v_old_occurrences := (pg_catalog.length(v_definition) -
    pg_catalog.length(pg_catalog.replace(v_definition, v_old, ''))) / pg_catalog.length(v_old);
  v_new_occurrences := (pg_catalog.length(v_definition) -
    pg_catalog.length(pg_catalog.replace(v_definition, v_new, ''))) / pg_catalog.length(v_new);

  if v_old_occurrences = 1 and v_new_occurrences = 0 then
    execute pg_catalog.replace(v_definition, v_old, v_new);
  elsif v_old_occurrences = 0 and v_new_occurrences = 1 then
    null; -- Already updated; safe to replay this migration in an isolated rehearsal.
  else
    raise exception 'Qwen finish RPC has an unexpected event insert; manual review required.';
  end if;
end
$migration$;

commit;
