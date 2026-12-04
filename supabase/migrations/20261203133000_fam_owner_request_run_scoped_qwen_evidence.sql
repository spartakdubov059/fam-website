-- Keep owner-visible PR evidence compatible with the per-attempt Qwen fence.
-- Lifecycle events are written only by the protected service-role RPC.
begin;
do $migration$
declare
  v_function text := pg_catalog.pg_get_functiondef(
    'public.get_fam_owner_request_triage(uuid)'::pg_catalog.regprocedure
  );
  v_expected text := 'and e.actor = ''fam-agent-qwen-coder-v1''';
  v_replacement text := $replacement$and e.actor ~ '^fam-agent-qwen-coder-v1(-[0-9]{1,20}-[1-9][0-9]{0,8})?$'$replacement$;
  v_old_occurrences integer;
  v_new_occurrences integer;
begin
  if v_function is null then
    raise exception 'Owner triage read RPC is missing; refusing partial evidence migration';
  end if;

  v_old_occurrences := (
    pg_catalog.length(v_function)
    - pg_catalog.length(pg_catalog.replace(v_function, v_expected, ''))
  ) / pg_catalog.length(v_expected);
  v_new_occurrences := (
    pg_catalog.length(v_function)
    - pg_catalog.length(pg_catalog.replace(v_function, v_replacement, ''))
  ) / pg_catalog.length(v_replacement);

  if v_old_occurrences = 1 and v_new_occurrences = 0 then
    execute pg_catalog.replace(v_function, v_expected, v_replacement);
  elsif v_old_occurrences = 0 and v_new_occurrences = 1 then
    null; -- The reader already accepts both the fixed and run-scoped worker IDs.
  else
    raise exception 'Unexpected owner triage PR evidence guard; manual review required';
  end if;
end;
$migration$;
commit;
