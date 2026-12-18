-- Record a failed independent QA both before and after the QA-passed marker.
-- Only this transition changes. Other stages retain their existing fence.
begin;
do $migration$
declare
  fn pg_catalog.regprocedure;
  definition text;
  is_definer boolean;
  old_predicate text := $old$t.status = 'in_progress' and t.result_summary = v_expected$old$;
  new_predicate text := $new$t.status = 'in_progress' and (t.result_summary = v_expected
    or (p_stage = 'qa_failed' and t.result_summary = 'Модель подготовила предложение; независимая QA ещё не подтверждена.'))$new$;
  old_count integer;
  new_count integer;
  recognized_six boolean := false;
begin
  fn := pg_catalog.to_regprocedure('public.advance_fam_agent_coder_task(uuid,text,text,integer)');
  if fn is null then
    -- A separately reviewed owner-request migration already supplies the
    -- equivalent six-argument RPC. Require its explicit failure predicate.
    fn := pg_catalog.to_regprocedure('public.advance_fam_agent_coder_task(uuid,text,text,integer,text,text)');
    if fn is null then raise exception 'Missing Qwen advance RPC'; end if;
    definition := pg_catalog.pg_get_functiondef(fn);
    -- The owner-request RPC uses the model-generated state as the primary
    -- expected value and accepts the QA-passed state as its alternative.
    if pg_catalog.strpos(definition, $check$p_stage = 'qa_failed' and t.result_summary = 'Модель подготовила предложение; независимая QA ещё не подтверждена.'$check$) = 0
       and not (
         pg_catalog.strpos(definition, $check$when 'qa_failed' then
      v_expected := 'Модель подготовила предложение; независимая QA ещё не подтверждена.';$check$) > 0
         and pg_catalog.strpos(definition, $check$p_stage = 'qa_failed' and t.result_summary = 'Независимая QA прошла; PR ещё не создан.'$check$) > 0
         and pg_catalog.strpos(definition, $check$t.status = 'in_progress'
    and (
      t.result_summary = v_expected$check$) > 0
       ) then
      raise exception 'Unrecognized six-argument Qwen QA transition';
    end if;
    recognized_six := true;
  else
    definition := pg_catalog.pg_get_functiondef(fn);
  end if;
  select prosecdef into is_definer from pg_catalog.pg_proc where oid = fn;
  if is_definer is distinct from false
     or pg_catalog.has_function_privilege('authenticated', fn, 'EXECUTE')
     or pg_catalog.has_function_privilege('anon', fn, 'EXECUTE') then
    raise exception 'Unsafe Qwen advance RPC privileges';
  end if;
  old_count := (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, old_predicate, ''))) / pg_catalog.length(old_predicate);
  new_count := (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, new_predicate, ''))) / pg_catalog.length(new_predicate);
  if old_count = 1 and new_count = 0 then
    execute pg_catalog.replace(definition, old_predicate, new_predicate);
  elsif new_count <> 1 and not (old_count = 0 and recognized_six) then
    raise exception 'Unexpected Qwen QA transition; review required';
  end if;
end;
$migration$;
commit;
