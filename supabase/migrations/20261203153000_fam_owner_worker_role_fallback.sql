-- Keep the worker role fence reliable for JWT and opaque secret API keys.
-- SECURITY INVOKER preserves the effective PostgREST role in current_user.
begin;

do $migration$
declare
  v_signature text;
  v_function pg_catalog.regprocedure;
  v_definition text;
  v_old text := $old$pg_catalog.current_setting('request.jwt.claim.role', true) is distinct from 'service_role'$old$;
  v_new text := $new$(pg_catalog.current_setting('request.jwt.claim.role', true) is distinct from 'service_role'
    and current_user is distinct from 'service_role')$new$;
  v_old_occurrences integer;
  v_new_occurrences integer;
  v_security_definer boolean;
begin
  foreach v_signature in array array[
    'public.claim_fam_owner_request_triage(text,integer,integer)',
    'public.finish_fam_owner_request_triage(uuid,text,uuid,text,jsonb)'
  ] loop
    v_function := pg_catalog.to_regprocedure(v_signature);
    if v_function is null then
      raise exception 'Required owner worker RPC % is missing; role fallback cannot be enabled.', v_signature;
    end if;

    select p.prosecdef into v_security_definer
    from pg_catalog.pg_proc as p
    where p.oid = v_function;
    if v_security_definer is distinct from false then
      raise exception 'Owner worker RPC % must remain SECURITY INVOKER; refusing role fallback.', v_signature;
    end if;

    if pg_catalog.has_function_privilege('authenticated', v_function, 'EXECUTE') then
      raise exception 'Authenticated users can execute owner worker RPC %; manual review required.', v_signature;
    end if;

    v_definition := pg_catalog.pg_get_functiondef(v_function);
    v_old_occurrences := (pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition, v_old, ''))) / pg_catalog.length(v_old);
    v_new_occurrences := (pg_catalog.length(v_definition) -
      pg_catalog.length(pg_catalog.replace(v_definition, v_new, ''))) / pg_catalog.length(v_new);

    if v_old_occurrences = 1 and v_new_occurrences = 0 then
      execute pg_catalog.replace(v_definition, v_old, v_new);
    elsif v_old_occurrences = 0 and v_new_occurrences = 1 then
      null; -- Already protected by both the signed role claim and effective SQL role.
    else
      raise exception 'Owner worker RPC % has an unexpected role guard; manual review required.', v_signature;
    end if;
  end loop;
end
$migration$;

commit;
