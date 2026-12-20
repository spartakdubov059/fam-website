-- Fence stale Qwen workflow attempts after an expired lease is reclaimed.
-- The run ID and attempt number are passed as p_worker_id; a later workflow
-- attempt therefore cannot renew or finish a task claimed by an older attempt.
begin;

do $migration$
declare
  v_signature text;
  v_function pg_catalog.regprocedure;
  v_definition text;
  v_old text := $old$if p_worker_id is distinct from 'fam-agent-qwen-coder-v1' then$old$;
  v_new text := $new$if p_worker_id is null or p_worker_id !~ '^fam-agent-qwen-coder-v1-[0-9]{1,20}-[1-9][0-9]{0,8}$' then$new$;
  v_occurrences integer;
begin
  foreach v_signature in array array[
    'public.start_fam_agent_coder_task(uuid,text,integer)',
    'public.heartbeat_fam_agent_coder_task(uuid,text,integer)',
    'public.advance_fam_agent_coder_task(uuid,text,text,integer,text,text)',
    'public.finish_fam_agent_coder_task(uuid,text,text)'
  ] loop
    v_function := pg_catalog.to_regprocedure(v_signature);
    if v_function is null then
      raise exception 'Required Qwen lifecycle RPC % is missing; worker fencing cannot be enabled.', v_signature;
    end if;
    v_definition := pg_catalog.pg_get_functiondef(v_function);
    v_occurrences := (pg_catalog.char_length(v_definition) -
      pg_catalog.char_length(pg_catalog.replace(v_definition, v_old, ''))) /
      pg_catalog.char_length(v_old);
    if v_occurrences <> 1 then
      raise exception 'Qwen lifecycle RPC % has an unexpected worker identity guard.', v_signature;
    end if;
    execute pg_catalog.replace(v_definition, v_old, v_new);
  end loop;

  -- The owner-request queue is introduced by a later, separately reviewed PR.
  -- When present, apply the same run-scoped identity contract to its claim RPC.
  v_function := pg_catalog.to_regprocedure(
    'public.claim_fam_agent_coder_tasks(text,integer,integer)'
  );
  if v_function is not null then
    v_definition := pg_catalog.pg_get_functiondef(v_function);
    v_occurrences := (pg_catalog.char_length(v_definition) -
      pg_catalog.char_length(pg_catalog.replace(v_definition, v_old, ''))) /
      pg_catalog.char_length(v_old);
    if v_occurrences <> 1 then
      raise exception 'Qwen claim RPC has an unexpected worker identity guard.';
    end if;
    execute pg_catalog.replace(v_definition, v_old, v_new);
  end if;
end
$migration$;

commit;
