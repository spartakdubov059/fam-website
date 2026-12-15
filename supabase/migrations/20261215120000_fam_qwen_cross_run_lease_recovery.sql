-- A new GitHub Actions run has a different run-scoped worker_id from the run
-- that held an expired lease. Recover only leases owned by a valid Qwen run;
-- do not require the new claimant ID to equal the previous run's ID.
begin;

do $migration$
declare
  v_signature text := 'public.claim_fam_agent_coder_tasks(text,integer,integer)';
  v_definition text;
  v_old text := $old$and t.source in ('system','scheduled_audit','owner_request') and t.claimed_by=p_worker_id
      and t.status in ('claimed','in_progress') and t.lease_expires_at<=pg_catalog.now()$old$;
  v_new text := $new$and t.source in ('system','scheduled_audit','owner_request')
      and t.claimed_by ~ '^fam-agent-qwen-coder-v1-[0-9]{1,20}-[1-9][0-9]{0,8}$'
      and t.status in ('claimed','in_progress') and t.lease_expires_at<=pg_catalog.now()$new$;
  v_occurrences integer;
  v_new_occurrences integer;
begin
  select pg_catalog.pg_get_functiondef(v_signature::pg_catalog.regprocedure)
    into v_definition;
  if v_definition is null then
    raise exception 'Qwen claim RPC is missing; cross-run recovery cannot be enabled.';
  end if;

  v_occurrences := (
    pg_catalog.char_length(v_definition) -
    pg_catalog.char_length(pg_catalog.replace(v_definition, v_old, ''))
  ) / pg_catalog.char_length(v_old);
  v_new_occurrences := (
    pg_catalog.char_length(v_definition) -
    pg_catalog.char_length(pg_catalog.replace(v_definition, v_new, ''))
  ) / pg_catalog.char_length(v_new);
  if v_occurrences = 0 and v_new_occurrences = 2 then
    null; -- Idempotent reapplication: both reaper predicates are already fenced.
  elsif v_occurrences = 2 and v_new_occurrences = 0 then
    v_definition := pg_catalog.replace(v_definition, v_old, v_new);
    execute v_definition;
  else
    raise exception 'Unexpected Qwen retry reaper definition; manual review required.';
  end if;
end;
$migration$;

commit;
