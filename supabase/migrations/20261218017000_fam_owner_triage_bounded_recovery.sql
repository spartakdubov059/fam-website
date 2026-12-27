-- Limit recovery work per poll and avoid waiting on another worker's leases.
begin;
do $migration$
declare
  fn regprocedure := 'public.claim_fam_owner_request_triage(text,integer,integer)'::regprocedure;
  definition text;
  old_start text := 'with expired as (';
  old_where text := 'where t.status = ''claimed'' and t.lease_expires_at <= pg_catalog.clock_timestamp()';
begin
  if exists(select 1 from pg_catalog.pg_proc where oid=fn and prosecdef)
     or pg_catalog.has_function_privilege('authenticated',fn,'execute')
     or pg_catalog.has_function_privilege('anon',fn,'execute') then
    raise exception 'Unexpected owner triage privileges';
  end if;
  definition := pg_catalog.pg_get_functiondef(fn);
  if pg_catalog.strpos(definition,old_start)=0 or pg_catalog.strpos(definition,old_where)=0 then
    raise exception 'Unexpected owner triage recovery contract';
  end if;
  definition := pg_catalog.replace(definition,old_start,$replacement$
  with recovery_candidates as (
    select t.request_id from private.fam_owner_request_triage t
    where t.status='claimed' and t.lease_expires_at <= pg_catalog.clock_timestamp()
    order by t.lease_expires_at,t.request_id
    for update skip locked
    limit 25
  ), expired as ($replacement$);
  definition := pg_catalog.replace(definition,old_where,
    'from recovery_candidates c where t.request_id=c.request_id and t.status = ''claimed'' and t.lease_expires_at <= pg_catalog.clock_timestamp()');
  execute definition;
end;
$migration$;
commit;
