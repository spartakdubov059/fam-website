do $owner_allowlist_disabled_assert$
begin
  if (select count(*) from private.fam_owner_authorizations) <> 1
     or exists (
       select 1 from private.fam_owner_authorizations
       where user_id = '11111111-1111-4111-8111-111111111111' and enabled
     ) then
    raise exception 'Re-running the owner bootstrap re-enabled a disabled account';
  end if;
end;
$owner_allowlist_disabled_assert$;

-- Exercise the operator's triage stop on the disposable CI database only.
-- The actual helper commits its revocations, so never run this on a live DB.
\getenv fam_ci GITHUB_ACTIONS
\getenv fam_host PGHOST
\getenv fam_db PGDATABASE
\getenv fam_user PGUSER
select (:'fam_ci' = 'true' and :'fam_host' = 'localhost'
  and :'fam_db' = 'postgres' and :'fam_user' = 'postgres'
  and current_database() = 'postgres' and current_user = 'postgres') as fam_disposable \gset
\if :fam_disposable
\else
do $guard$ begin raise exception 'Disposable CI database required'; end; $guard$;
\endif

insert into private.fam_owner_requests(id,owner_user_id,idempotency_key,scope,request_text)
values ('c3000000-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111',
  'c3000000-0000-4000-8000-000000000002','FAM_CURRENT','Synthetic rollback evidence only');
create temporary table fam_rollback_evidence as
select count(*) as events from private.fam_owner_request_triage_events
where request_id='c3000000-0000-4000-8000-000000000001';

do $before$
begin
  if not has_function_privilege('service_role','public.claim_fam_owner_request_triage(text,integer,integer)','execute')
     or not has_function_privilege('service_role','public.finish_fam_owner_request_triage(uuid,text,uuid,text,jsonb)','execute')
     or not has_function_privilege('authenticated','public.submit_fam_owner_request(uuid,text,text)','execute')
     or (select events from fam_rollback_evidence) < 1 then
    raise exception 'Triage or synthetic audit fixture missing before rollback';
  end if;
end;
$before$;

\ir ../../docs/sql/fam-owner-request-inbox-disable.sql
\ir ../../docs/sql/fam-owner-request-boss-triage-disable.sql

do $after$
begin
  if has_function_privilege('service_role','public.claim_fam_owner_request_triage(text,integer,integer)','execute')
     or has_function_privilege('service_role','public.finish_fam_owner_request_triage(uuid,text,uuid,text,jsonb)','execute')
     or has_function_privilege('authenticated','public.submit_fam_owner_request(uuid,text,text)','execute')
     or (select count(*) from private.fam_owner_request_triage_events
         where request_id='c3000000-0000-4000-8000-000000000001') <> (select events from fam_rollback_evidence)
     or not exists (select 1 from private.fam_owner_requests
         where id='c3000000-0000-4000-8000-000000000001') then
    raise exception 'Triage stop did not preserve the synthetic audit';
  end if;
end;
$after$;

-- Restore only the original grants in this disposable test database.
grant execute on function public.claim_fam_owner_request_triage(text,integer,integer) to service_role;
grant execute on function public.finish_fam_owner_request_triage(uuid,text,uuid,text,jsonb) to service_role;
grant execute on function public.submit_fam_owner_request(uuid,text,text) to authenticated;
do $restored$
begin
  if not has_function_privilege('service_role','public.claim_fam_owner_request_triage(text,integer,integer)','execute')
     or not has_function_privilege('service_role','public.finish_fam_owner_request_triage(uuid,text,uuid,text,jsonb)','execute')
     or not has_function_privilege('authenticated','public.submit_fam_owner_request(uuid,text,text)','execute')
     or has_function_privilege('anon','public.submit_fam_owner_request(uuid,text,text)','execute') then
    raise exception 'Disposable restoration changed the inbox boundary';
  end if;
end;
$restored$;
-- Keep this synthetic fixture out of subsequent queue-claim tests.
update private.fam_owner_request_triage set status='failed',result_code='attempts_exhausted',
  finished_at=pg_catalog.clock_timestamp(),updated_at=pg_catalog.clock_timestamp()
where request_id='c3000000-0000-4000-8000-000000000001';
\echo FAM_STAFF_STOP_ROLLBACK_PASSED
