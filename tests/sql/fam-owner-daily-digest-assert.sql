-- Disposable database only. All synthetic changes are rolled back.
begin;
insert into private.fam_owner_authorizations(user_id,enabled)
values ('11111111-1111-4111-8111-111111111111',true)
on conflict(user_id) do update set enabled=true;
insert into private.fam_agent_daily_reports(report_date,generated_at,summary,metrics)
values ((now() at time zone 'UTC')::date,now(),'Synthetic private text','{}')
on conflict(report_date) do update set generated_at=excluded.generated_at,summary=excluded.summary,metrics=excluded.metrics;
do $test$
begin
  if has_function_privilege('anon','public.get_fam_owner_daily_digest()','execute')
    or not has_function_privilege('authenticated','public.get_fam_owner_daily_digest()','execute')
  then raise exception 'owner_digest_grants_invalid'; end if;
end;
$test$;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
set local role authenticated;
do $test$
declare d jsonb;
begin
  d := public.get_fam_owner_daily_digest();
  if d->>'scope' is distinct from 'FAM_CURRENT' or d->>'release_authorized' is distinct from 'false'
    or pg_catalog.jsonb_array_length(d->'roles') is distinct from 9
    or d::text like '%Synthetic private text%'
  then raise exception 'owner_digest_projection_invalid'; end if;
end;
$test$;
select set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
do $test$
begin
  begin
    perform public.get_fam_owner_daily_digest();
    raise exception 'unauthorized_owner_digest_allowed';
  exception when insufficient_privilege then null; end;
end;
$test$;
reset role;
update private.fam_agent_daily_reports set generated_at=now()-interval '49 hours',metrics='{}'
where report_date=(now() at time zone 'UTC')::date;
select set_config('request.jwt.claim.sub','11111111-1111-4111-8111-111111111111',true);
set local role authenticated;
do $test$
begin
  if public.get_fam_owner_daily_digest() is not null then raise exception 'unverified_digest_allowed'; end if;
end;
$test$;
rollback;
\echo FAM_OWNER_DAILY_DIGEST_PASSED
