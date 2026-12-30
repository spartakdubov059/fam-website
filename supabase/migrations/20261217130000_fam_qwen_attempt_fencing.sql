-- Bind every lease to a GitHub run attempt. Existing expired legacy leases can
-- still be recovered, but cannot be renewed by a new worker.
begin;
do $migration$
declare
  signature text;
  fn pg_catalog.regprocedure;
  definition text;
  is_definer boolean;
  old_guard text := $old$if p_worker_id is distinct from 'fam-agent-qwen-coder-v1' then$old$;
  previous_guard text := $previous$if p_worker_id is null or p_worker_id !~ '^fam-agent-qwen-coder-v1-[0-9]{1,20}-[1-9][0-9]{0,8}$' then$previous$;
  new_guard text := $new$if p_worker_id is null or p_worker_id !~ '^fam-agent-qwen-coder-v1-[1-9][0-9]{0,19}-[1-9][0-9]{0,8}$' then$new$;
  old_count integer;
  new_count integer;
  previous_count integer;
  matches integer;
  advance_signature text;
begin
  advance_signature := case
    when pg_catalog.to_regprocedure('public.advance_fam_agent_coder_task(uuid,text,text,integer,text,text)') is not null
      then 'public.advance_fam_agent_coder_task(uuid,text,text,integer,text,text)'
    else 'public.advance_fam_agent_coder_task(uuid,text,text,integer)' end;
  foreach signature in array array[
    'public.claim_fam_agent_coder_tasks(text,integer,integer)',
    'public.start_fam_agent_coder_task(uuid,text,integer)',
    'public.heartbeat_fam_agent_coder_task(uuid,text,integer)',
    advance_signature,
    'public.finish_fam_agent_coder_task(uuid,text,text)'
  ] loop
    fn := pg_catalog.to_regprocedure(signature);
    if fn is null then raise exception 'Missing Qwen RPC %', signature; end if;
    select prosecdef into is_definer from pg_catalog.pg_proc where oid = fn;
    if is_definer is distinct from false
       or pg_catalog.has_function_privilege('authenticated', fn, 'EXECUTE')
       or pg_catalog.has_function_privilege('anon', fn, 'EXECUTE') then
      raise exception 'Unsafe Qwen RPC privileges for %', signature;
    end if;
    definition := pg_catalog.pg_get_functiondef(fn);
    old_count := (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, old_guard, ''))) / pg_catalog.length(old_guard);
    new_count := (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, new_guard, ''))) / pg_catalog.length(new_guard);
    previous_count := (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, previous_guard, ''))) / pg_catalog.length(previous_guard);
    if previous_count = 1 and old_count = 0 and new_count = 0 then
      definition := pg_catalog.replace(definition, previous_guard, new_guard);
    elsif previous_count <> 0 then
      raise exception 'Ambiguous Qwen identity guard for %', signature;
    elsif old_count = 1 and new_count = 0 then
      definition := pg_catalog.replace(definition, old_guard, new_guard);
    elsif old_count <> 0 or new_count <> 1 then
      raise exception 'Unexpected Qwen identity guard for %', signature;
    end if;
    if signature = 'public.claim_fam_agent_coder_tasks(text,integer,integer)' then
      select count(*) into matches from pg_catalog.regexp_matches(
        definition, 't\.claimed_by[[:space:]]*=[[:space:]]*p_worker_id', 'g');
      if matches = 2 then
        -- Only expired leases are selected by these two recovery branches.
        definition := pg_catalog.regexp_replace(definition,
          't\.claimed_by[[:space:]]*=[[:space:]]*p_worker_id',
          $replacement$t.claimed_by ~ '^fam-agent-qwen-coder-v1(-[1-9][0-9]{0,19}-[1-9][0-9]{0,8})?$'$replacement$, 'g');
      elsif matches <> 0 or pg_catalog.strpos(definition, $replacement$t.claimed_by ~ '^fam-agent-qwen-coder-v1(-[1-9][0-9]{0,19}-[1-9][0-9]{0,8})?$'$replacement$) = 0 then
        raise exception 'Unexpected Qwen lease recovery fence';
      end if;
    end if;
    execute definition;
  end loop;
end;
$migration$;
commit;
