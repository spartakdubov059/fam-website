-- Record technical evidence and finish its leased task in one transaction.
begin;
create function public.finish_fam_technical_health_task(
  p_task_id uuid,p_worker_id text,p_healthy boolean,p_reasons text[],p_summary text
) returns boolean language plpgsql security invoker set search_path = ''
as $function$
begin
  -- Match the safe worker's scope and approval boundary before writing.
  perform 1 from private.fam_agent_tasks t
    where t.id=p_task_id and t.agent_key='technical' and t.task_type='system_health_check'
      and t.approval_required=false and private.is_fam_current_staff_task(t.id,t.payload)
      and t.status='claimed' and t.claimed_by=p_worker_id
      and t.lease_expires_at > pg_catalog.clock_timestamp()
    for update;
  if not found then return false; end if;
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
