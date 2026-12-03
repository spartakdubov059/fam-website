-- Stop only the Boss triage consumer. Preserve all requests and event history.
-- This is an operator-run rollback helper; it does not alter production by itself.
begin;
revoke all on function public.claim_fam_owner_request_triage(text,integer,integer) from service_role;
revoke all on function public.finish_fam_owner_request_triage(uuid,text,uuid,text,jsonb) from service_role;
commit;
