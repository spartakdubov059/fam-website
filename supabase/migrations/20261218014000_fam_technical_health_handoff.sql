-- Publish only the bounded outcome of a leased technical health check.
begin;
create table private.fam_technical_health_observation (
  task_id uuid primary key references private.fam_agent_tasks(id),
  healthy boolean not null,
  reasons text[] not null,
  observed_at timestamptz not null
);
alter table private.fam_technical_health_observation enable row level security;
alter table private.fam_technical_health_observation force row level security;
revoke all on private.fam_technical_health_observation from public,anon,authenticated;
grant select,insert on private.fam_technical_health_observation to service_role;

create function public.record_fam_technical_health_observation(p_task_id uuid,p_worker_id text,p_healthy boolean,p_reasons text[])
returns boolean language plpgsql security invoker set search_path = ''
as $function$
begin
  if p_healthy is null or p_worker_id is null or p_worker_id !~ '^fam-agent-worker-v1-[0-9a-f-]{36}$' then return false; end if;
  if p_reasons is null or pg_catalog.cardinality(p_reasons)>4
    or pg_catalog.array_position(p_reasons,null) is not null
    or not (p_reasons <@ array['extensions','schedule','cron_execution','rpc_permissions']::text[])
    or (p_healthy and pg_catalog.cardinality(p_reasons)<>0)
    or (not p_healthy and pg_catalog.cardinality(p_reasons)=0)
    or (select count(distinct r) from pg_catalog.unnest(p_reasons) r)<>pg_catalog.cardinality(p_reasons)
  then return false; end if;
  perform 1 from private.fam_agent_tasks t where t.id=p_task_id and t.agent_key='technical'
    and t.task_type='system_health_check' and not t.approval_required and t.status='claimed'
    and t.claimed_by=p_worker_id and t.lease_expires_at > pg_catalog.clock_timestamp() for update;
  if not found then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('fam_technical_health_observation'));
  insert into private.fam_technical_health_observation(task_id,healthy,reasons,observed_at)
  values(p_task_id,p_healthy,p_reasons,pg_catalog.clock_timestamp()) on conflict(task_id) do nothing;
  return exists(select 1 from private.fam_technical_health_observation
    where task_id=p_task_id and healthy=p_healthy and reasons=p_reasons);
end;
$function$;
create function public.get_fam_technical_health_observation()
returns jsonb language sql stable security invoker set search_path = ''
as $function$
  with latest as (
    select healthy,reasons,observed_at from private.fam_technical_health_observation
    order by observed_at desc,task_id desc limit 1
  ), counts as (
    select least(pg_catalog.count(*),1000)::integer as issues
    from private.fam_technical_health_observation
    where not healthy and observed_at > coalesce((
      select max(observed_at) from private.fam_technical_health_observation where healthy
    ),'-infinity'::timestamptz)
  )
  select coalesce((select pg_catalog.jsonb_build_object(
    'state',case when observed_at > pg_catalog.now()+interval '5 minutes'
       or observed_at < pg_catalog.now()-interval '48 hours' then 'stale'
       when healthy then 'healthy' when counts.issues >= 2 then 'repeated_issue' else 'issue' end,
    'consecutive_issues',case when healthy then 0 else counts.issues end, 'reasons',reasons)
    from latest cross join counts),
    pg_catalog.jsonb_build_object('state','unobserved','consecutive_issues',0,'reasons','[]'::jsonb));
$function$;
revoke all on function public.record_fam_technical_health_observation(uuid,text,boolean,text[]),
  public.get_fam_technical_health_observation() from public,anon,authenticated;
grant execute on function public.record_fam_technical_health_observation(uuid,text,boolean,text[]),
  public.get_fam_technical_health_observation() to service_role;

-- Extend the existing bounded signal policy; preserve all other predicates.
alter table private.fam_agent_inspector_signals drop constraint fam_agent_inspector_signals_signal_code_check;
alter table private.fam_agent_inspector_signals add constraint fam_agent_inspector_signals_signal_code_check
  check(signal_code in ('ci_workflow_failure','worker_queue_failure','worker_expired_lease',
    'qwen_repeated_failure','qwen_stuck_run','synthetic_ci_workflow_failure','technical_health_failure'));
do $migration$
declare signature text; definition text; old_value text := '''qwen_stuck_run''';
begin
  foreach signature in array array['public.enqueue_fam_agent_inspector_task(text,text,integer)',
    'public.claim_fam_agent_coder_tasks(text,integer,integer)'] loop
    definition := pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure(signature));
    if definition is null or pg_catalog.strpos(definition,old_value)=0 then
      raise exception 'Unexpected inspector signal contract: %',signature;
    end if;
    execute pg_catalog.replace(definition,old_value,old_value || ',''technical_health_failure''');
  end loop;
end;
$migration$;
commit;
