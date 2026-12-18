-- Limited catalog review for an owner security request. This does not change
-- privileges or inspect user rows, and is not a comprehensive security audit.
begin;
create function private.on_fam_owner_security_snapshot()
returns trigger language plpgsql security invoker set search_path = ''
as $function$
declare
  signature text;
  relation_name text;
  fn oid;
  rel oid;
  rpc_ok boolean := true;
  rls_ok boolean := true;
  tables_ok boolean := true;
  snapshot jsonb;
begin
  if new.status <> 'plan_ready' or new.request_scope <> 'FAM_CURRENT'
     or new.plan->>'lead_role' is distinct from 'safety'
     or new.plan->>'next_step' is distinct from 'security_review'
     or new.plan->>'reason_code' is distinct from 'security_scope' then return new; end if;
  foreach signature in array array[
    'public.claim_fam_agent_coder_tasks(text,integer,integer)',
    'public.finish_fam_agent_coder_task(uuid,text,text)',
    'public.claim_fam_owner_request_triage(text,integer,integer)',
    'public.finish_fam_owner_request_triage(uuid,text,uuid,text,jsonb)'
  ] loop
    fn := pg_catalog.to_regprocedure(signature);
    if fn is null then rpc_ok := false;
    elsif pg_catalog.has_function_privilege('anon',fn,'EXECUTE')
       or pg_catalog.has_function_privilege('authenticated',fn,'EXECUTE')
       or not pg_catalog.has_function_privilege('service_role',fn,'EXECUTE')
       or exists (select 1 from pg_catalog.pg_proc p where p.oid=fn and p.prosecdef) then rpc_ok := false;
    end if;
  end loop;
  foreach relation_name in array array['private.fam_agent_tasks','private.fam_owner_requests','private.fam_owner_request_triage'] loop
    rel := pg_catalog.to_regclass(relation_name);
    if rel is null then rls_ok := false; tables_ok := false;
    else
      if not exists (select 1 from pg_catalog.pg_class c where c.oid=rel and c.relrowsecurity) then rls_ok := false; end if;
      if pg_catalog.has_table_privilege('anon',rel,'SELECT,INSERT,UPDATE,DELETE')
         or pg_catalog.has_table_privilege('authenticated',rel,'SELECT,INSERT,UPDATE,DELETE') then tables_ok := false; end if;
    end if;
  end loop;
  snapshot := pg_catalog.jsonb_build_object('version',1,'role','safety','state','observed',
    'observed_at',pg_catalog.clock_timestamp(),'protected_rpc_permissions',rpc_ok,
    'private_tables_rls_enabled',rls_ok,'private_tables_no_client_grants',tables_ok);
  update private.fam_owner_request_triage set plan=plan || pg_catalog.jsonb_build_object('security_snapshot',snapshot),
    updated_at=pg_catalog.clock_timestamp() where request_id=new.request_id;
  return new;
end;
$function$;
revoke all on function private.on_fam_owner_security_snapshot() from public,anon,authenticated;
grant execute on function private.on_fam_owner_security_snapshot() to service_role;
create trigger fam_owner_security_snapshot_handoff
after update of status on private.fam_owner_request_triage
for each row when (new.status='plan_ready') execute function private.on_fam_owner_security_snapshot();
commit;
