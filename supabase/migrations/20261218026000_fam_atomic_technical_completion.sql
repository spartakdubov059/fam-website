-- Record technical evidence and finish its leased task in one transaction.
begin;
create function public.finish_fam_technical_health_task(
  p_task_id uuid,p_worker_id text,p_healthy boolean,p_reasons text[],p_summary text
) returns boolean language plpgsql security invoker set search_path = ''
as $function$
declare
  task_status text;
  normalized_summary text := pg_catalog.left(coalesce(nullif(pg_catalog.btrim(p_summary),''),'Задача обработана.'),1000);
begin
  -- Serialize retries with the original transaction and enforce the same scope.
  select t.status into task_status from private.fam_agent_tasks t
    where t.id=p_task_id and t.agent_key='technical' and t.task_type='system_health_check'
      and t.approval_required=false and private.is_fam_current_staff_task(t.id,t.payload)
    for update;
  if not found then return false; end if;
  -- A lost response may follow a committed finish. Confirm only the same
  -- worker, evidence and summary, without writing another event.
  if task_status='completed' then
    return exists(select 1 from private.fam_technical_health_observation o
      where o.task_id=p_task_id and o.healthy=p_healthy and o.reasons=p_reasons)
      and exists(select 1 from private.fam_agent_task_events e
        where e.task_id=p_task_id and e.event_type='completed'
          and e.actor=p_worker_id and e.summary=normalized_summary);
  end if;
  if task_status<>'claimed' then return false; end if;
  if not public.record_fam_technical_health_observation(p_task_id,p_worker_id,p_healthy,p_reasons) then
    return false;
  end if;
  -- Raising rolls back the observation as well if the lease expired or the
  -- completion failed. Never leave a new observation without a finished task.
  if not public.finish_fam_agent_task(p_task_id,p_worker_id,'completed',p_summary) then
    raise exception 'technical_completion_unconfirmed';
  end if;
  return true;
end;
$function$;
revoke all on function public.finish_fam_technical_health_task(uuid,text,boolean,text[],text)
  from public,anon,authenticated;
grant execute on function public.finish_fam_technical_health_task(uuid,text,boolean,text[],text) to service_role;
commit;
