-- An owner code request without a patch is not a completed change.
-- Audits may still complete normally without finding an issue.
begin;
do $migration$
declare
  signature text;
  fn pg_catalog.regprocedure;
  definition text;
  is_definer boolean;
  anchor text := $anchor$  update private.fam_agent_tasks as t$anchor$;
  addition text := $addition$  if RESULT_CONDITION and exists (
    select 1 from private.fam_agent_tasks x where x.id = p_task_id
      and x.source = 'owner_request' and x.payload->>'task_key' = 'owner_code_request'
  ) then
    v_status := 'blocked';
    v_summary := 'Запрошенное изменение не подготовлено; требуется решение владельца.';
    EVENT_UPDATE
  end if;

$addition$;
  block text;
  count_anchor integer;
begin
  foreach signature in array array[
    'public.finish_fam_agent_coder_task(uuid,text,text)',
    'public.advance_fam_agent_coder_task(uuid,text,text,integer,text,text)'
  ] loop
    fn := pg_catalog.to_regprocedure(signature);
    if fn is null then raise exception 'Missing Qwen RPC %', signature; end if;
    select prosecdef into is_definer from pg_catalog.pg_proc where oid = fn;
    if is_definer is distinct from false
       or pg_catalog.has_function_privilege('authenticated', fn, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', fn, 'EXECUTE') then
      raise exception 'Unsafe Qwen RPC %', signature;
    end if;
    definition := pg_catalog.pg_get_functiondef(fn);
    count_anchor := (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, anchor, ''))) / pg_catalog.length(anchor);
    if count_anchor <> 1 then raise exception 'Unexpected Qwen RPC shape %', signature; end if;
    if signature like '%finish_%' then
      block := pg_catalog.replace(pg_catalog.replace(addition, 'RESULT_CONDITION', $condition$p_result_code = 'model_no_patch'$condition$), '    EVENT_UPDATE' || pg_catalog.chr(10), '');
    else
      block := pg_catalog.replace(pg_catalog.replace(addition, 'RESULT_CONDITION', $condition$p_stage = 'model_no_patch'$condition$), 'EVENT_UPDATE', 'v_event := ''blocked'';');
    end if;
    execute pg_catalog.replace(definition, anchor, block || anchor);
  end loop;
end;
$migration$;
commit;
