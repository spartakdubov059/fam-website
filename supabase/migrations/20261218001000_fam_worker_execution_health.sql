-- A successful pg_cron invocation can merely mean an HTTP request was queued.
-- Record the worker's own outcome without storing task content or credentials.
begin;
create table private.fam_worker_execution_health (
  singleton boolean primary key default true check (singleton),
  installed_at timestamptz not null default pg_catalog.now(),
  last_finished_at timestamptz,
  last_failure_at timestamptz,
  last_outcome text check (last_outcome in ('ok','partial')),
  consecutive_failures integer not null default 0 check (consecutive_failures between 0 and 1000)
);
alter table private.fam_worker_execution_health enable row level security;
alter table private.fam_worker_execution_health force row level security;
revoke all on private.fam_worker_execution_health from public,anon,authenticated,service_role;
grant select,insert,update on private.fam_worker_execution_health to service_role;
insert into private.fam_worker_execution_health(singleton) values(true);

create function public.record_fam_worker_execution(p_outcome text)
returns boolean language plpgsql security invoker set search_path = ''
as $function$
begin
  if p_outcome is null or p_outcome not in ('ok','partial') then
    raise exception 'Invalid worker outcome' using errcode='22023';
  end if;
  update private.fam_worker_execution_health
  set last_finished_at=pg_catalog.clock_timestamp(), last_outcome=p_outcome,
      last_failure_at=case when p_outcome='partial' then pg_catalog.clock_timestamp() else last_failure_at end,
      consecutive_failures=case when p_outcome='ok' then 0 else least(consecutive_failures+1,1000) end
  where singleton;
  return found;
end;
$function$;
revoke all on function public.record_fam_worker_execution(text) from public,anon,authenticated;
grant execute on function public.record_fam_worker_execution(text) to service_role;

create function public.get_fam_worker_execution_health()
returns jsonb language sql stable security invoker set search_path = ''
as $function$
  select pg_catalog.jsonb_build_object(
    'state', case
      when h.last_finished_at is null and h.installed_at > pg_catalog.now()-interval '20 minutes' then 'warming'
      when h.last_finished_at is null or h.last_finished_at < pg_catalog.now()-interval '20 minutes'
        or h.last_finished_at > pg_catalog.now()+interval '5 minutes' then 'stale'
      when h.last_outcome='partial' then 'partial'
      when h.last_outcome='ok' then 'healthy' else 'unknown' end,
    'consecutive_failures',h.consecutive_failures,
    'recent_failure',coalesce(h.last_failure_at >= pg_catalog.now()-interval '24 hours',false))
  from private.fam_worker_execution_health h where h.singleton;
$function$;
revoke all on function public.get_fam_worker_execution_health() from public,anon,authenticated;
grant execute on function public.get_fam_worker_execution_health() to service_role;
commit;
