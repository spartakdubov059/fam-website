-- Record bounded recovery before reclaiming an expired safe-worker lease.
begin;
create or replace function public.claim_fam_agent_tasks(
  p_worker_id text,p_limit integer default 3,p_lease_seconds integer default 120
)
returns table(id uuid,agent_key text,task_type text,approval_required boolean)
language plpgsql security invoker
set search_path to ''
as $function$
begin
  if p_worker_id is null
     or pg_catalog.char_length(pg_catalog.btrim(p_worker_id)) not between 1 and 80 then
    raise exception 'invalid worker id';
  end if;

  with exhausted_candidates as (
    select t.id from private.fam_agent_tasks t
    where t.approval_required=false
      and private.is_fam_current_staff_task(t.id,t.payload)
      and (
        (t.agent_key='quality' and t.task_type='queue_health_check')
        or (t.agent_key='orchestrator' and t.task_type='daily_report_digest')
        or (t.agent_key='technical' and t.task_type='system_health_check')
        or (t.agent_key='technical' and t.task_type='site_error_digest')
      )
      and t.status in ('claimed','in_progress')
      and t.lease_expires_at < pg_catalog.now()
      and t.attempt_count >= t.max_attempts
    order by t.lease_expires_at,t.id
    for update skip locked
    limit 25
  ), exhausted as (
    update private.fam_agent_tasks as t
    set status='failed',
        result_summary='Задача остановлена после исчерпания попыток.',
        claimed_by=null,
        lease_expires_at=null,
        finished_at=pg_catalog.now(),
        updated_at=pg_catalog.now()
    from exhausted_candidates c where t.id=c.id
    returning t.id
  )
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
  select e.id,'failed',p_worker_id,'Задача остановлена после исчерпания попыток.'
  from exhausted as e;

  -- Requeue only the same allowlisted task types. Lock each row before
  -- clearing its lease; a stale invocation cannot finish a newly claimed task.
  with expired as (
    select t.id from private.fam_agent_tasks t
    where t.approval_required=false
      and private.is_fam_current_staff_task(t.id,t.payload)
      and (
        (t.agent_key='quality' and t.task_type='queue_health_check')
        or (t.agent_key='orchestrator' and t.task_type='daily_report_digest')
        or (t.agent_key='technical' and t.task_type='system_health_check')
        or (t.agent_key='technical' and t.task_type='site_error_digest')
      )
      and t.status in ('claimed','in_progress')
      and t.lease_expires_at < pg_catalog.now()
      and t.attempt_count < t.max_attempts
    order by t.lease_expires_at, t.id
    for update skip locked
    limit 25
  ), recovered as (
    update private.fam_agent_tasks t
    set status='queued',claimed_by=null,claimed_at=null,lease_expires_at=null,
        started_at=null,finished_at=null,available_at=pg_catalog.now(),updated_at=pg_catalog.now(),
        result_summary='Истёкшая аренда возвращена в очередь для ограниченного повтора.'
    from expired e where t.id=e.id
    returning t.id
  )
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
  select r.id,'retry_scheduled',p_worker_id,'Истёкшая аренда возвращена в очередь.'
  from recovered r;

  return query
  with candidates as (
    select t.id
    from private.fam_agent_tasks as t
    where t.approval_required=false
      and private.is_fam_current_staff_task(t.id,t.payload)
      and (
        (t.agent_key='quality' and t.task_type='queue_health_check')
        or (t.agent_key='orchestrator' and t.task_type='daily_report_digest')
        or (t.agent_key='technical' and t.task_type='system_health_check')
        or (t.agent_key='technical' and t.task_type='site_error_digest')
      )
      and t.available_at <= pg_catalog.now()
      and t.attempt_count < t.max_attempts
      and t.status='queued'
    order by
      case t.priority when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end,
      t.created_at
    for update skip locked
    limit least(greatest(coalesce(p_limit,1),1),5)
  ), claimed as (
    update private.fam_agent_tasks as t
    set status='claimed',
        claimed_by=p_worker_id,
        claimed_at=pg_catalog.now(),
        lease_expires_at=pg_catalog.now()+pg_catalog.make_interval(
          secs => least(greatest(coalesce(p_lease_seconds,120),30),300)
        ),
        attempt_count=t.attempt_count+1,
        updated_at=pg_catalog.now()
    from candidates as c
    where t.id=c.id
    returning t.id,t.agent_key,t.task_type,t.approval_required
  ), logged as (
    insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
    select c.id,'claimed',p_worker_id,'Задание передано безопасному исполнителю.'
    from claimed as c
    returning task_id
  )
  select c.id,c.agent_key,c.task_type,c.approval_required
  from claimed as c
  join logged as l on l.task_id=c.id;
end;
$function$;
revoke all on function public.claim_fam_agent_tasks(text,integer,integer) from public,anon,authenticated;
grant execute on function public.claim_fam_agent_tasks(text,integer,integer) to service_role;
commit;
