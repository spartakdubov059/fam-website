-- Retry a rejected proposal once with a fixed diagnostic category only.
begin;
create function public.schedule_fam_qwen_qa_retry(p_task_id uuid,p_worker_id text,p_reason text)
returns boolean language plpgsql security invoker set search_path = ''
as $function$
declare t private.fam_agent_tasks%rowtype;
begin
  if p_worker_id is null or p_worker_id !~ '^fam-agent-qwen-coder-v1-[1-9][0-9]{0,19}-[1-9][0-9]{0,8}$'
     or p_reason is null or p_reason not in ('patch_validation','proposed_tests','regression_tests','syntax') then return false; end if;
  select * into t from private.fam_agent_tasks where id=p_task_id for update;
  if not found or t.agent_key <> 'technical' or t.task_type <> 'coder_patch_request'
     or t.approval_required or t.source not in ('system','scheduled_audit','owner_request')
     or t.status <> 'blocked' or t.result_summary is distinct from 'Независимая QA не прошла; изменение не считается выполненным.'
     or t.attempt_count < 1 or t.attempt_count >= least(t.max_attempts,2)
     or t.created_at < pg_catalog.now()-interval '7 days' then return false; end if;
  if t.source='owner_request' and not exists (
    select 1 from private.fam_owner_request_triage r where r.agent_task_id=t.id and r.request_scope='FAM_CURRENT'
  ) then return false; end if;
  -- The latest event must be the failure recorded by this exact run attempt.
  if not exists (
    select 1 from (select e.actor,e.metadata,e.event_type from private.fam_agent_task_events e
      where e.task_id=t.id order by e.id desc limit 1) e
    where e.actor=p_worker_id and e.event_type='blocked' and e.metadata->>'stage'='qa_failed'
  ) then return false; end if;
  update private.fam_agent_tasks set status='queued',claimed_by=null,claimed_at=null,lease_expires_at=null,
    started_at=null,finished_at=null,available_at=pg_catalog.now()+interval '5 minutes',
    result_summary='Одна повторная попытка после независимой QA.',updated_at=pg_catalog.now()
    where id=t.id;
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary,metadata)
  values(t.id,'retry_scheduled',p_worker_id,'Одна повторная попытка после независимой QA.',
    pg_catalog.jsonb_build_object('qa_reason',p_reason,'attempt',t.attempt_count));
  return true;
end;
$function$;
create function public.get_fam_qwen_qa_retry_hint(p_task_id uuid,p_worker_id text)
returns text language sql stable security invoker set search_path = ''
as $function$
  select case when e.metadata->>'qa_reason' in ('patch_validation','proposed_tests','regression_tests','syntax')
    then e.metadata->>'qa_reason' else null end
  from private.fam_agent_tasks t join private.fam_agent_task_events e on e.task_id=t.id
  where t.id=p_task_id and t.status='claimed' and t.claimed_by=p_worker_id
    and t.lease_expires_at > pg_catalog.now() and t.attempt_count=2
    and e.event_type='retry_scheduled' and e.metadata ? 'qa_reason'
    and e.metadata->>'attempt'='1'
  order by e.id desc limit 1;
$function$;
revoke all on function public.schedule_fam_qwen_qa_retry(uuid,text,text) from public,anon,authenticated;
revoke all on function public.get_fam_qwen_qa_retry_hint(uuid,text) from public,anon,authenticated;
grant execute on function public.schedule_fam_qwen_qa_retry(uuid,text,text) to service_role;
grant execute on function public.get_fam_qwen_qa_retry_hint(uuid,text) to service_role;
commit;
