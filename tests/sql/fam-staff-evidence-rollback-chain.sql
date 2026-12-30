-- Operator rollback rehearsal on the disposable CI database only.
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

select md5(pg_catalog.pg_get_functiondef(
  'public.get_fam_staff_handoff_evidence()'::regprocedure
)) as evidence_digest \gset
create temporary table fam_rollback_counts as
select (select count(*) from private.fam_owner_request_triage) as triage,
       (select count(*) from private.fam_owner_support_reviews) as reviews,
       (select count(*) from private.fam_owner_request_triage_events) as events;
select 1 / case when (select count(*) from public.get_fam_staff_handoff_evidence())=7
  and has_function_privilege('service_role','public.process_fam_owner_support_handoffs(integer)','execute')
  then 1 else 0 end;

\ir ../../docs/sql/fam-staff-development-qa-rollback.sql
select 1 / case when (select count(*) from public.get_fam_staff_handoff_evidence())=6
  and not exists(select 1 from public.get_fam_staff_handoff_evidence() where role_key='development_qa')
  then 1 else 0 end;
\ir ../../docs/sql/fam-owner-support-rollback.sql
select 1 / case when (select count(*) from public.get_fam_staff_handoff_evidence())=4
  and not has_function_privilege('service_role','public.process_fam_owner_support_handoffs(integer)','execute')
  and not has_function_privilege('authenticated','public.get_fam_staff_handoff_evidence()','execute')
  and (select count(*) from private.fam_owner_request_triage)=(select triage from fam_rollback_counts)
  and (select count(*) from private.fam_owner_support_reviews)=(select reviews from fam_rollback_counts)
  and (select count(*) from private.fam_owner_request_triage_events)=(select events from fam_rollback_counts)
  then 1 else 0 end;

-- Re-enable only the disposable fixture, then restore the latest RPC definition.
grant execute on function public.process_fam_owner_support_handoffs(integer) to service_role;
\ir ../../supabase/migrations/20261218025000_fam_staff_development_qa_evidence.sql
select 1 / case when md5(pg_catalog.pg_get_functiondef(
  'public.get_fam_staff_handoff_evidence()'::regprocedure
))=:'evidence_digest' and (select count(*) from public.get_fam_staff_handoff_evidence())=7
  and has_function_privilege('service_role','public.process_fam_owner_support_handoffs(integer)','execute')
  then 1 else 0 end;
\echo FAM_STAFF_EVIDENCE_ROLLBACK_CHAIN_PASSED
