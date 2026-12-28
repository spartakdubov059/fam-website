-- A dead Qwen lease must not prevent the wake-up that can recover it.
-- Only verified owner/INSPECTOR tasks with a fenced, expired worker lease qualify.
begin;
create function public.recover_fam_expired_coder_dispatch()
returns integer
language plpgsql security invoker set search_path = ''
as $function$
declare recovered integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('fam_inspector_dispatch'));
  -- Bound each pass and skip rows held by another transaction. A large
  -- backlog must not hold the dispatch lock while updating every task.
  with candidates as (
    select t.id from private.fam_agent_tasks t
    where t.agent_key='technical' and t.task_type='coder_patch_request'
      and private.is_fam_current_staff_task(t.id,t.payload)
      and not t.approval_required and t.status in ('claimed','in_progress')
      and t.lease_expires_at <= pg_catalog.now()
      and t.claimed_by ~ '^fam-agent-qwen-coder-v1(-[1-9][0-9]{0,19}-[1-9][0-9]{0,8})?$'
      and (
        (t.source='owner_request' and exists (
          select 1 from private.fam_owner_request_triage r
          where r.agent_task_id=t.id and r.request_scope='FAM_CURRENT' and r.status='task_queued'
        )) or
        (t.source='scheduled_audit' and exists (
          select 1 from private.fam_agent_inspector_signals s
          where s.task_id=t.id and s.outcome='queued'
        ))
      )
    order by t.lease_expires_at,t.id
    for update skip locked limit 25
  ), changed as (
    update private.fam_agent_tasks t
    set status=case when t.attempt_count >= t.max_attempts or
      t.created_at < pg_catalog.now()-interval '7 days' then 'failed' else 'queued' end,
      claimed_by=null, claimed_at=null, lease_expires_at=null, started_at=null,
      finished_at=case when t.attempt_count >= t.max_attempts or
        t.created_at < pg_catalog.now()-interval '7 days' then pg_catalog.now() else null end,
      result_summary=case when t.attempt_count >= t.max_attempts or
        t.created_at < pg_catalog.now()-interval '7 days'
        then 'Задача остановлена: аренда истекла, повтор недоступен.'
        else 'Истёкшая аренда возвращена в очередь для ограниченного повтора.' end,
      updated_at=pg_catalog.now()
    from candidates c where t.id=c.id
    returning t.id,t.status
  ), events as (
    insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
    select c.id,case when c.status='failed' then 'failed' else 'retry_scheduled' end,
      'fam-governance-recovery-v1',case when c.status='failed'
        then 'Задача остановлена после истечения аренды.'
        else 'Истёкшая аренда возвращена в очередь.' end
    from changed c returning task_id
  ) select pg_catalog.count(*)::integer into recovered from events;
  -- Dispatch deliberately excludes seven-day-old queued tasks. Close them
  -- here as well, otherwise they can remain queued forever without a worker.
  with candidates as (
    select t.id from private.fam_agent_tasks t
    where t.agent_key='technical' and t.task_type='coder_patch_request'
      and private.is_fam_current_staff_task(t.id,t.payload)
      and not t.approval_required and t.status='queued'
      and t.created_at < pg_catalog.now()-interval '7 days'
      and (
        (t.source='owner_request' and exists (
          select 1 from private.fam_owner_request_triage r
          where r.agent_task_id=t.id and r.request_scope='FAM_CURRENT' and r.status='task_queued'
        )) or
        (t.source='scheduled_audit' and exists (
          select 1 from private.fam_agent_inspector_signals s
          where s.task_id=t.id and s.outcome='queued'
        ))
      )
    order by t.created_at,t.id
    for update skip locked limit 25
  ), stale as (
    update private.fam_agent_tasks t
    set status='failed',finished_at=pg_catalog.now(),updated_at=pg_catalog.now(),
      result_summary='Задача закрыта: техническое задание устарело в очереди.'
    from candidates c where t.id=c.id returning t.id
  ), events as (
    insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
    select s.id,'failed','fam-governance-recovery-v1',
      'Задача закрыта без запуска модели: возраст очереди превысил семь дней.'
    from stale s returning task_id
  ) select recovered + pg_catalog.count(*)::integer into recovered from events;
  return recovered;
end;
$function$;
revoke all on function public.recover_fam_expired_coder_dispatch() from public,anon,authenticated;
grant execute on function public.recover_fam_expired_coder_dispatch() to service_role;

-- Both existing dispatch paths share the same lock and must reconcile before
-- checking active leases. Fail closed if their definitions have changed.
do $migration$
declare signature text; definition text;
  anchor text := $anchor$  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('fam_inspector_dispatch'));$anchor$;
  addition text := $addition$
  perform public.recover_fam_expired_coder_dispatch();$addition$;
begin
  foreach signature in array array['public.reserve_fam_owner_dispatch()', 'public.reserve_fam_inspector_dispatch()'] loop
    definition := pg_catalog.pg_get_functiondef(pg_catalog.to_regprocedure(signature));
    if definition is null or
      (pg_catalog.length(definition)-pg_catalog.length(pg_catalog.replace(definition,anchor,''))) <> pg_catalog.length(anchor)
      then raise exception 'Unexpected dispatch lock for %', signature; end if;
    execute pg_catalog.replace(definition,anchor,anchor || addition);
  end loop;
end;
$migration$;
commit;
