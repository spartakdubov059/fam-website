-- Connect fixed owner audits and narrowly scoped public-interface requests to Qwen.
-- Owner text stays private and is returned only on a validated service-role claim
-- linked to the exact owner_code_request task; it is never put in the task payload.
begin;

alter table private.fam_owner_request_triage
  add column if not exists agent_task_id uuid references private.fam_agent_tasks(id) on delete restrict;

alter table private.fam_owner_request_triage
  add column if not exists request_scope text;
update private.fam_owner_request_triage as t
set request_scope = r.scope
from private.fam_owner_requests as r
where r.id = t.request_id and t.request_scope is null;
alter table private.fam_owner_request_triage
  alter column request_scope set not null;
alter table private.fam_owner_request_triage
  drop constraint if exists fam_owner_request_triage_request_scope_check;
alter table private.fam_owner_request_triage
  add constraint fam_owner_request_triage_request_scope_check
  check (request_scope in ('FAM_CURRENT','FAM_RU'));

create or replace function private.initialize_fam_owner_request_triage()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  insert into private.fam_owner_request_triage(request_id, request_scope)
  values (new.id, new.scope)
  on conflict (request_id) do nothing;
  insert into private.fam_owner_request_triage_events(request_id, event_type, actor, attempt_number, summary)
  values (new.id, 'queued', 'owner', 0, 'Поручение поставлено в очередь Босса.')
  on conflict on constraint fam_owner_triage_event_dedupe do nothing;
  return new;
end;
$function$;

alter table private.fam_owner_request_triage
  drop constraint if exists fam_owner_request_triage_status_check;
alter table private.fam_owner_request_triage
  add constraint fam_owner_request_triage_status_check
  check (status in ('queued','claimed','plan_ready','task_queued','needs_clarification','failed'));

do $migration$
declare
  v_constraint text;
begin
  for v_constraint in
    select c.conname
    from pg_catalog.pg_constraint c
    where c.conrelid = 'private.fam_owner_request_triage'::regclass
      and c.contype = 'c'
      and pg_catalog.pg_get_constraintdef(c.oid) like '%finished_at%'
  loop
    execute pg_catalog.format('alter table private.fam_owner_request_triage drop constraint %I', v_constraint);
  end loop;
end;
$migration$;

alter table private.fam_owner_request_triage
  add constraint fam_owner_request_triage_finished_state_check
  check ((status in ('plan_ready','task_queued','needs_clarification','failed')) = (finished_at is not null));
alter table private.fam_owner_request_triage
  add constraint fam_owner_request_triage_task_link_check
  check ((status = 'task_queued') = (agent_task_id is not null));
create unique index if not exists fam_owner_request_triage_agent_task_uidx
  on private.fam_owner_request_triage (agent_task_id)
  where agent_task_id is not null;

alter table private.fam_owner_request_triage_events
  drop constraint if exists fam_owner_request_triage_events_event_type_check;
alter table private.fam_owner_request_triage_events
  add constraint fam_owner_request_triage_events_event_type_check
  check (event_type in ('queued','claimed','retry_scheduled','plan_ready','task_queued','needs_clarification','failed'));
alter table private.fam_owner_request_triage_events
  drop constraint if exists fam_owner_request_triage_events_summary_check;
alter table private.fam_owner_request_triage_events
  add constraint fam_owner_request_triage_events_summary_check
  check (summary in (
    'Поручение поставлено в очередь Босса.',
    'Босс начал ограниченный разбор поручения.',
    'Аренда разбора истекла; запланирован ограниченный повтор.',
    'Разбор завершён: подготовлен предварительный план без запуска исполнителей.',
    'Поддерживаемое поручение передано Qwen по фиксированному шаблону.',
    'Ограниченное поручение по публичному интерфейсу передано Qwen; независимая QA обязательна.',
    'Нужно уточнение: безопасный маршрут не подтверждён.',
    'Разбор остановлен после исчерпания попыток.'
  ));

do $migration$
declare
  v_constraint text;
begin
  for v_constraint in
    select c.conname
    from pg_catalog.pg_constraint c
    where c.conrelid = 'private.fam_agent_tasks'::regclass
      and c.contype = 'c'
      and pg_catalog.pg_get_constraintdef(c.oid) like '%source%'
  loop
    execute pg_catalog.format('alter table private.fam_agent_tasks drop constraint %I', v_constraint);
  end loop;
end;
$migration$;
alter table private.fam_agent_tasks
  add constraint fam_agent_tasks_source_check
  check (source in ('system','scheduled_audit','user_approved_idea','manual','owner_request'));

create or replace function public.finish_fam_owner_request_triage(
  p_request_id uuid,
  p_worker_id text,
  p_lease_token uuid,
  p_status text,
  p_plan jsonb
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_attempt_count integer;
  v_request_scope text;
  v_request_text text;
  v_event_type text;
  v_summary text;
  v_task_key text;
  v_page_area text;
  v_task_id uuid;
  v_updated_request_id uuid;
  v_allowed_roles text[] := array[
    'orchestrator','technical','database','moderation','safety','quality','growth',
    'legal','integrator','recruiter','clarification'
  ];
begin
  if pg_catalog.current_setting('request.jwt.claim.role', true) is distinct from 'service_role'
     or p_worker_id is distinct from 'fam-agent-worker-v1' then
    raise exception 'protected Boss triage worker required' using errcode = '42501';
  end if;
  if p_request_id is null or p_lease_token is null
     or p_status is null or p_status not in ('plan_ready','task_queued','needs_clarification')
     or p_plan is null or pg_catalog.jsonb_typeof(p_plan) <> 'object'
     or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_plan)) <> 7
     or not (p_plan ?& array['lead_role','support_roles','next_step','executor_task_key','risk','confidence','reason_code'])
     or pg_catalog.jsonb_typeof(p_plan->'executor_task_key') not in ('null','string') then
    raise exception 'Boss triage plan is outside the fixed schema' using errcode = '22023';
  end if;
  if p_plan->>'lead_role' is null
     or not (p_plan->>'lead_role' = any(v_allowed_roles))
     or pg_catalog.jsonb_typeof(p_plan->'support_roles') <> 'array'
     or exists (
       select 1 from pg_catalog.jsonb_array_elements(p_plan->'support_roles') as roles(value)
       where pg_catalog.jsonb_typeof(roles.value) <> 'string'
          or not ((roles.value #>> '{}') = any(v_allowed_roles))
     )
     or (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements_text(p_plan->'support_roles')) <>
        (select pg_catalog.count(distinct support.role) from pg_catalog.jsonb_array_elements_text(p_plan->'support_roles') as support(role))
     or p_plan->>'next_step' is null
     or p_plan->>'next_step' not in (
       'legal_advisory','security_review','confirm_technical_issue','prepare_safe_preview_options',
       'inspect_aggregate_operations','ask_owner_to_clarify_or_split_request','queue_fixed_qwen_audit',
       'queue_owner_ui_change'
     )
     or p_plan->>'risk' is null or p_plan->>'risk' not in ('low','medium','high')
     or p_plan->>'confidence' is null or p_plan->>'confidence' not in ('low','high')
     or p_plan->>'reason_code' is null or p_plan->>'reason_code' not in (
       'legal_scope','security_scope','technical_issue','product_improvement','operations_scope',
       'no_allowlisted_route','privacy_review_required','request_contract_invalid','request_shape_invalid'
     ) then
    raise exception 'Boss triage plan is outside the fixed schema' using errcode = '22023';
  end if;

  v_task_key := p_plan->>'executor_task_key';
  if p_status = 'task_queued' then
    if v_task_key in ('audit_frontend_runtime','audit_client_resilience','audit_accessibility') then
      if p_plan->>'next_step' <> 'queue_fixed_qwen_audit'
         or p_plan->>'lead_role' <> 'technical' or p_plan->>'risk' <> 'low' then
        raise exception 'fixed owner audit plan is invalid' using errcode = '22023';
      end if;
    elsif v_task_key = 'owner_code_request' then
      if p_plan->>'next_step' <> 'queue_owner_ui_change'
         or p_plan->>'lead_role' <> 'technical' or p_plan->>'risk' <> 'low' then
        raise exception 'owner UI change plan is invalid' using errcode = '22023';
      end if;
    else
      raise exception 'owner execution task is outside the fixed allowlist' using errcode = '22023';
    end if;
    v_page_area := case when v_task_key = 'audit_client_resilience' then 'listings' else 'other' end;
  elsif v_task_key is not null or p_plan->>'next_step' in ('queue_fixed_qwen_audit','queue_owner_ui_change') then
    raise exception 'only task_queued may create a fixed Qwen task' using errcode = '22023';
  end if;
  if p_status = 'needs_clarification'
     and (p_plan->>'lead_role' <> 'orchestrator'
       or p_plan->>'next_step' <> 'ask_owner_to_clarify_or_split_request'
       or p_plan->>'confidence' <> 'low') then
    raise exception 'clarification state requires a clarification-only plan' using errcode = '22023';
  end if;
  if p_status = 'plan_ready' and p_plan->>'next_step' = 'ask_owner_to_clarify_or_split_request' then
    raise exception 'plan_ready cannot request clarification' using errcode = '22023';
  end if;

  select t.attempt_count, t.request_scope, r.request_text into v_attempt_count, v_request_scope, v_request_text
  from private.fam_owner_request_triage as t
  join private.fam_owner_requests as r on r.id = t.request_id
  where t.request_id = p_request_id and t.status = 'claimed'
    and t.claimed_by = p_worker_id and t.lease_token = p_lease_token
    and t.lease_expires_at > pg_catalog.clock_timestamp()
  for update of t;
  if v_attempt_count is null then return false; end if;

  if p_status = 'task_queued' and v_request_scope is distinct from 'FAM_CURRENT' then
    raise exception 'fixed Qwen owner audits are available only in FAM_CURRENT' using errcode = '22023';
  end if;
  if v_task_key = 'owner_code_request' and (v_request_text is null or pg_catalog.length(v_request_text) > 1600) then
    raise exception 'owner code request exceeds the safe prompt limit' using errcode = '22023';
  end if;

  if p_status = 'task_queued' then
    insert into private.fam_agent_tasks(
      agent_key,task_type,title,description,priority,status,source,approval_required,payload,max_attempts
    ) values (
      'technical','coder_patch_request',
      case v_task_key
        when 'audit_accessibility' then 'Аудит доступности по поручению владельца'
        when 'audit_client_resilience' then 'Аудит устойчивости объявлений по поручению владельца'
        when 'audit_frontend_runtime' then 'Аудит клиентских ошибок по поручению владельца'
        else 'Изменение публичного интерфейса по поручению владельца'
      end,
      case v_task_key
        when 'audit_accessibility' then 'Выполнить фиксированный безопасный аудит доступности публичного интерфейса. Не получать и не использовать исходный текст владельца.'
        when 'audit_client_resilience' then 'Выполнить фиксированный безопасный аудит устойчивости загрузки публичных объявлений. Не получать и не использовать исходный текст владельца.'
        when 'audit_frontend_runtime' then 'Выполнить фиксированный безопасный аудит обработки ошибок клиентского JavaScript. Не получать и не использовать исходный текст владельца.'
        else v_request_text
      end,
      'normal','queued','owner_request',false,
      pg_catalog.jsonb_build_object('task_key',v_task_key,'event_code','owner_request','page_area',v_page_area,'occurrences',0),
      2
    ) returning id into v_task_id;
  end if;

  update private.fam_owner_request_triage as t
  set status = p_status, plan = p_plan, result_code = p_plan->>'reason_code',
      agent_task_id = v_task_id,
      claimed_by = null, lease_token = null, claimed_at = null, lease_expires_at = null,
      finished_at = pg_catalog.clock_timestamp(), updated_at = pg_catalog.clock_timestamp()
  where t.request_id = p_request_id and t.status = 'claimed'
    and t.claimed_by = p_worker_id and t.lease_token = p_lease_token
    and t.lease_expires_at > pg_catalog.clock_timestamp()
  returning t.request_id into v_updated_request_id;
  if v_updated_request_id is null then
    raise exception 'owner triage lease expired before commit' using errcode = '40001';
  end if;

  v_event_type := p_status;
  v_summary := case p_status
    when 'task_queued' then case when v_task_key = 'owner_code_request'
      then 'Ограниченное поручение по публичному интерфейсу передано Qwen; независимая QA обязательна.'
      else 'Поддерживаемое поручение передано Qwen по фиксированному шаблону.' end
    when 'plan_ready' then 'Разбор завершён: подготовлен предварительный план без запуска исполнителей.'
    else 'Нужно уточнение: безопасный маршрут не подтверждён.' end;
  insert into private.fam_owner_request_triage_events(request_id,event_type,actor,attempt_number,summary)
  values (v_updated_request_id,v_event_type,p_worker_id,v_attempt_count,v_summary)
  on conflict on constraint fam_owner_triage_event_dedupe do nothing;
  if v_task_id is not null then
    insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
    values (v_task_id,'created','fam-agent-worker-v1','Поддерживаемое поручение владельца поставлено в защищённую очередь Qwen.');
  end if;
  return true;
end;
$function$;

alter table private.fam_owner_request_triage
  add column owner_priority text not null default 'normal' check (owner_priority in ('low','normal','high')),
  add column paused boolean not null default false check (not paused or status='queued'),
  add column control_version integer not null default 0 check (control_version between 0 and 1000);

drop function public.get_fam_owner_request_triage(uuid);
create function public.get_fam_owner_request_triage(p_request_id uuid)
returns table(request_id uuid, triage_status text, plan jsonb, task_id uuid, task_status text, task_result text, pr_number integer, updated_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_owner_id uuid := auth.uid();
begin
  if v_owner_id is null or not exists (
    select 1 from private.fam_owner_authorizations as a
    where a.user_id = v_owner_id and a.enabled
  ) then
    raise exception 'owner task intake is not authorized' using errcode = '42501';
  end if;
  return query
  select t.request_id,case when t.paused then 'paused' else t.status end,t.plan,t.agent_task_id,a.status,
    case a.result_summary
      when 'Локальная модель не предложила подтверждённое исправление.' then 'no_patch'
      when 'Локальная модель завершила анализ; изменения ожидают независимой проверки.' then 'patch_proposed'
      when 'Модель подготовила предложение; независимая QA ещё не подтверждена.' then 'patch_proposed'
      when 'Независимая QA прошла; PR ещё не создан.' then 'qa_passed'
      when 'PR создан после независимой QA; ожидает решения владельца.' then 'pr_created'
      when 'Локальный анализатор завершился с ошибкой.' then 'failed'
      when 'Задача остановлена защитными ограничениями.' then 'blocked'
      when 'Независимая QA не прошла; изменение не считается выполненным.' then 'blocked'
      when 'Локальный анализатор исчерпал число попыток после истечения аренды.' then 'failed'
      when 'Задача закрыта: техническое задание устарело в очереди.' then 'failed'
      else null
    end,
    case when a.result_summary = 'PR создан после независимой QA; ожидает решения владельца.' then (
      select (e.metadata->>'pr_number')::integer
      from private.fam_agent_task_events as e
      where e.task_id = a.id
        and e.event_type = 'progress'
        and e.actor = 'fam-agent-qwen-coder-v1'
        and e.metadata->>'stage' = 'pr_created'
        and e.metadata->>'pr_number' ~ '^[1-9][0-9]{0,7}$'
      order by e.created_at desc, e.id desc
      limit 1
    ) else null end,
    t.updated_at
  from private.fam_owner_request_triage as t
  join private.fam_owner_requests as r on r.id = t.request_id
  left join private.fam_agent_tasks as a on a.id = t.agent_task_id
  where t.request_id = p_request_id and r.owner_user_id = v_owner_id;
end;
$function$;
revoke all on function public.finish_fam_owner_request_triage(uuid,text,uuid,text,jsonb) from public,anon,authenticated;
revoke all on function public.get_fam_owner_request_triage(uuid) from public,anon,authenticated;
grant execute on function public.finish_fam_owner_request_triage(uuid,text,uuid,text,jsonb) to service_role;
grant execute on function public.get_fam_owner_request_triage(uuid) to authenticated;

drop function public.claim_fam_agent_coder_tasks(text,integer,integer);
create function public.claim_fam_agent_coder_tasks(
  p_worker_id text,
  p_limit integer default 1,
  p_lease_seconds integer default 7200
)
returns table(id uuid,task_key text,event_code text,page_area text,occurrences integer,task_instruction text)
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  if p_worker_id is distinct from 'fam-agent-qwen-coder-v1' then raise exception 'invalid coder worker'; end if;
  with stale_queued as (
    update private.fam_agent_tasks t
    set status='failed',claimed_by=null,claimed_at=null,lease_expires_at=null,finished_at=pg_catalog.now(),
      result_summary='Задача закрыта: техническое задание устарело в очереди.',updated_at=pg_catalog.now()
    where t.agent_key='technical' and t.task_type='coder_patch_request' and t.approval_required=false
      and t.source in ('system','scheduled_audit','owner_request') and t.status='queued'
      and t.created_at < pg_catalog.now()-interval '7 days'
    returning t.id
  )
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
  select s.id,'failed',p_worker_id,'Задача закрыта без запуска модели: возраст очереди превысил семь дней.' from stale_queued s;

  with retryable_failures as (
    update private.fam_agent_tasks t
    set status='queued',claimed_by=null,claimed_at=null,lease_expires_at=null,started_at=null,finished_at=null,
      available_at=pg_catalog.now(),result_summary='Повторная попытка поставлена в очередь после ограниченной ошибки запуска.',updated_at=pg_catalog.now()
    where t.agent_key='technical' and t.task_type='coder_patch_request' and t.approval_required=false
      and t.source in ('system','scheduled_audit','owner_request') and t.status='failed'
      and t.result_summary='Локальный анализатор завершился с ошибкой.'
      and (t.payload->>'task_key'='audit_agent_infrastructure' or t.source='owner_request')
      and t.created_at >= pg_catalog.now()-interval '7 days'
      and t.attempt_count<t.max_attempts
      and not exists (
        select 1 from private.fam_agent_tasks active
        where active.id<>t.id and active.agent_key='technical' and active.task_type='coder_patch_request'
          and active.status in ('queued','claimed','in_progress')
      )
    returning t.id
  )
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
  select r.id,'retry_scheduled',p_worker_id,'Временный сбой запуска будет повторён в пределах разрешённого лимита.' from retryable_failures r;

  with exhausted as (
    update private.fam_agent_tasks t set status='failed',
      result_summary='Локальный анализатор исчерпал число попыток после истечения аренды.',
      claimed_by=null,claimed_at=null,lease_expires_at=null,finished_at=pg_catalog.now(),updated_at=pg_catalog.now()
    where t.agent_key='technical' and t.task_type='coder_patch_request' and t.approval_required=false
      and t.source in ('system','scheduled_audit','owner_request') and t.claimed_by=p_worker_id
      and t.status in ('claimed','in_progress') and t.lease_expires_at<=pg_catalog.now() and t.attempt_count>=t.max_attempts
    returning t.id
  )
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
  select e.id,'failed',p_worker_id,'Задача закрыта: аренда последней разрешённой попытки истекла.' from exhausted e;

  with recovered as (
    update private.fam_agent_tasks t set status='queued',claimed_by=null,claimed_at=null,lease_expires_at=null,
      started_at=null,finished_at=null,result_summary='Повторная попытка поставлена в очередь после истечения аренды.',updated_at=pg_catalog.now()
    where t.agent_key='technical' and t.task_type='coder_patch_request' and t.approval_required=false
      and t.source in ('system','scheduled_audit','owner_request') and t.claimed_by=p_worker_id
      and t.status in ('claimed','in_progress') and t.lease_expires_at<=pg_catalog.now() and t.attempt_count<t.max_attempts
    returning t.id
  )
  insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
  select r.id,'retry_scheduled',p_worker_id,'Истёк lease; задача возвращена в очередь для ограниченного повтора.' from recovered r;

  return query
  with candidates as (
    select t.id from private.fam_agent_tasks t
    where t.agent_key='technical' and t.task_type='coder_patch_request' and t.approval_required=false
      and t.source in ('system','scheduled_audit','owner_request') and t.available_at<=pg_catalog.now()
      and t.attempt_count<t.max_attempts and t.status='queued'
      and t.created_at >= pg_catalog.now()-interval '7 days'
      and pg_catalog.jsonb_typeof(t.payload)='object'
      and t.payload ?& array['task_key','event_code','page_area','occurrences']
      and (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(t.payload))=4
        and t.payload->>'task_key' in ('audit_frontend_runtime','audit_client_resilience','audit_accessibility','audit_agent_infrastructure','owner_code_request')
      and t.payload->>'event_code' in (
        'js_runtime','unhandled_rejection','supabase_sdk_unavailable','listings_load_failed',
        'notifications_load_failed','database_request_failed','auth_backend_failed','owner_request',
        'ci_workflow_failure','worker_queue_failure','worker_expired_lease','qwen_repeated_failure','qwen_stuck_run','synthetic_ci_workflow_failure'
      )
      and t.payload->>'page_area' in ('auth','listings','notifications','database','other','agent_infrastructure')
      and pg_catalog.jsonb_typeof(t.payload->'occurrences')='number'
      and (t.payload->>'occurrences') ~ '^[0-9]{1,4}$'
      and ((t.source='owner_request' and t.payload->>'event_code'='owner_request' and (t.payload->>'occurrences')::integer=0)
        or (t.source<>'owner_request' and t.payload->>'event_code'<>'owner_request' and (t.payload->>'occurrences')::integer between 1 and 1000))
      and (t.payload->>'task_key'<>'owner_code_request' or
        (t.source='owner_request' and t.payload->>'event_code'='owner_request'
          and t.payload->>'page_area'='other' and (t.payload->>'occurrences')::integer=0))
      and ((t.payload->>'task_key')='audit_agent_infrastructure') = ((t.payload->>'page_area')='agent_infrastructure')
    order by case t.priority when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end,t.created_at
    for update skip locked limit least(greatest(coalesce(p_limit,1),1),1)
  ), claimed as (
    update private.fam_agent_tasks t set status='claimed',claimed_by=p_worker_id,claimed_at=pg_catalog.now(),
      lease_expires_at=pg_catalog.now()+pg_catalog.make_interval(secs=>least(greatest(coalesce(p_lease_seconds,7200),300),7200)),
      attempt_count=t.attempt_count+1,started_at=null,
      result_summary='Ограниченное техническое задание принято локальным анализатором.',updated_at=pg_catalog.now()
    from candidates c where t.id=c.id returning t.id,t.payload,t.description
  ), logged as (
    insert into private.fam_agent_task_events(task_id,event_type,actor,summary)
    select c.id,'claimed',p_worker_id,'Ограниченное техническое задание передано локальному анализатору.' from claimed c returning task_id
  )
    select c.id,c.payload->>'task_key',c.payload->>'event_code',c.payload->>'page_area',
      (c.payload->>'occurrences')::integer,
      case when c.payload->>'task_key'='owner_code_request' then c.description else null end
    from claimed c join logged l on l.task_id=c.id;
end;
$function$;

revoke all on function public.claim_fam_agent_coder_tasks(text,integer,integer) from public, anon, authenticated;
grant execute on function public.claim_fam_agent_coder_tasks(text,integer,integer) to service_role;

-- Chat control is limited to not-yet-claimed triage. No active lease is interrupted.
-- Owner-scoped, bounded history never returns request text, Auth IDs or raw results.
create table private.fam_owner_request_control_events (
  request_id uuid not null references private.fam_owner_requests(id) on delete restrict,
  operation_id uuid not null,
  control_version integer not null check (control_version between 1 and 1000),
  operation text not null check (operation in ('pause','resume','priority_low','priority_normal','priority_high')),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  primary key (request_id,operation_id),
  unique (request_id,control_version)
);
alter table private.fam_owner_request_control_events enable row level security;
alter table private.fam_owner_request_control_events force row level security;
revoke all on table private.fam_owner_request_control_events from public,anon,authenticated,service_role;

create or replace function public.claim_fam_owner_request_triage(
  p_worker_id text,
  p_limit integer default 3,
  p_lease_seconds integer default 120
)
returns table(request_id uuid, lease_token uuid, scope text, request_text text, attempt_count integer)
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  if pg_catalog.current_setting('request.jwt.claim.role', true) is distinct from 'service_role'
     or p_worker_id is distinct from 'fam-agent-worker-v1' then
    raise exception 'protected Boss triage worker required' using errcode = '42501';
  end if;

  with expired as (
    update private.fam_owner_request_triage as t
    set status = case when t.attempt_count >= t.max_attempts then 'failed' else 'queued' end,
        result_code = case when t.attempt_count >= t.max_attempts then 'attempts_exhausted' else 'lease_expired' end,
        claimed_by = null, lease_token = null, claimed_at = null, lease_expires_at = null,
        finished_at = case when t.attempt_count >= t.max_attempts then pg_catalog.clock_timestamp() else null end,
        updated_at = pg_catalog.clock_timestamp()
    where t.status = 'claimed' and t.lease_expires_at <= pg_catalog.clock_timestamp()
    returning t.request_id, t.status, t.attempt_count
  )
  insert into private.fam_owner_request_triage_events(request_id, event_type, actor, attempt_number, summary)
  select e.request_id,
         case when e.status = 'failed' then 'failed' else 'retry_scheduled' end,
         p_worker_id, e.attempt_count,
         case when e.status = 'failed'
           then 'Разбор остановлен после исчерпания попыток.'
           else 'Аренда разбора истекла; запланирован ограниченный повтор.' end
  from expired as e
  on conflict on constraint fam_owner_triage_event_dedupe do nothing;

  return query
  with candidates as (
    select t.request_id
    from private.fam_owner_request_triage as t
    where t.status = 'queued' and not t.paused and t.attempt_count < t.max_attempts
    order by case t.owner_priority when 'high' then 0 when 'normal' then 1 else 2 end, t.created_at, t.request_id
    for update skip locked
    limit least(greatest(coalesce(p_limit, 1), 1), 3)
  ), claimed as (
    update private.fam_owner_request_triage as t
    set status = 'claimed', claimed_by = p_worker_id, lease_token = pg_catalog.gen_random_uuid(),
        claimed_at = pg_catalog.clock_timestamp(),
        lease_expires_at = pg_catalog.clock_timestamp() + make_interval(
          secs => least(greatest(coalesce(p_lease_seconds, 120), 30), 300)
        ),
        attempt_count = t.attempt_count + 1,
        result_code = '', finished_at = null, updated_at = pg_catalog.clock_timestamp()
    from candidates as c
    where t.request_id = c.request_id
    returning t.request_id, t.lease_token, t.attempt_count
  ), event_rows as (
    insert into private.fam_owner_request_triage_events as ev(request_id, event_type, actor, attempt_number, summary)
    select c.request_id, 'claimed', p_worker_id, c.attempt_count,
      'Босс начал ограниченный разбор поручения.'
    from claimed as c
    on conflict on constraint fam_owner_triage_event_dedupe do nothing
    returning ev.id
  )
  select c.request_id, c.lease_token, r.scope, r.request_text, c.attempt_count
  from claimed as c
  join private.fam_owner_requests as r on r.id = c.request_id;
end;
$function$;

create function public.list_fam_owner_chat_requests(p_limit integer default 10)
returns table(request_id uuid, scope text, triage_status text, task_id uuid, task_status text, priority text, control_version integer)
language plpgsql security definer set search_path = ''
as $function$
declare
  v_owner uuid := auth.uid();
begin
  if v_owner is null or not exists (
    select 1 from private.fam_owner_authorizations a where a.user_id=v_owner and a.enabled
  ) then raise exception 'owner not authorized' using errcode='42501'; end if;
  if p_limit is null or p_limit not between 1 and 20 then
    raise exception 'invalid history limit' using errcode='22023';
  end if;
  return query
    select r.id,r.scope,case when t.paused then 'paused' else coalesce(t.status,'triage_pending') end,
      t.agent_task_id,a.status,coalesce(t.owner_priority,'normal'),coalesce(t.control_version,0)
    from private.fam_owner_requests r
    left join private.fam_owner_request_triage t on t.request_id=r.id
    left join private.fam_agent_tasks a on a.id=t.agent_task_id
    where r.owner_user_id=v_owner
    order by r.created_at desc,r.id
    limit p_limit;
end;
$function$;
revoke all on function public.list_fam_owner_chat_requests(integer) from public,anon,authenticated;
grant execute on function public.list_fam_owner_chat_requests(integer) to authenticated;

create function public.control_fam_owner_chat_request(p_request_id uuid,p_operation_id uuid,p_expected_version integer,p_operation text)
returns table(request_id uuid, triage_status text, priority text, control_version integer, duplicate boolean)
language plpgsql security definer set search_path = ''
as $function$
declare
  v_owner uuid := auth.uid();
  v_row private.fam_owner_request_triage%rowtype;
  v_previous text;
begin
  if v_owner is null or not exists (
    select 1 from private.fam_owner_authorizations a where a.user_id=v_owner and a.enabled
  ) then raise exception 'owner not authorized' using errcode='42501'; end if;
  if p_request_id is null or p_operation_id is null or p_expected_version is null or p_expected_version not between 0 and 999
     or p_operation is null or p_operation not in ('pause','resume','priority_low','priority_normal','priority_high') then
    raise exception 'invalid owner control' using errcode='22023';
  end if;
  -- Same row lock as the Boss claim: a queued request is either changed or claimed, never both.
  select t.* into v_row from private.fam_owner_request_triage t
    join private.fam_owner_requests r on r.id=t.request_id
    where t.request_id=p_request_id and r.owner_user_id=v_owner
    for update of t;
  if not found then return; end if;
  select e.operation into v_previous from private.fam_owner_request_control_events e
    where e.request_id=p_request_id and e.operation_id=p_operation_id;
  if found then
    if v_previous<>p_operation then raise exception 'operation key conflict' using errcode='22023'; end if;
    return query select v_row.request_id,case when v_row.paused then 'paused' else v_row.status end,
      v_row.owner_priority,v_row.control_version,true;
    return;
  end if;
  if v_row.status<>'queued' or v_row.agent_task_id is not null or v_row.control_version<>p_expected_version then
    return;
  end if;
  if (p_operation='pause' and v_row.paused) or (p_operation='resume' and not v_row.paused)
      or (p_operation like 'priority_%' and v_row.owner_priority=pg_catalog.substr(p_operation,10)) then
    return;
  end if;
  update private.fam_owner_request_triage t set
    paused=case p_operation when 'pause' then true when 'resume' then false else t.paused end,
    owner_priority=case when p_operation like 'priority_%' then pg_catalog.substr(p_operation,10) else t.owner_priority end,
    control_version=t.control_version+1,updated_at=pg_catalog.clock_timestamp()
    where t.request_id=p_request_id returning t.* into v_row;
  insert into private.fam_owner_request_control_events(request_id,operation_id,control_version,operation)
    values(p_request_id,p_operation_id,v_row.control_version,p_operation);
  return query select v_row.request_id,case when v_row.paused then 'paused' else v_row.status end,
    v_row.owner_priority,v_row.control_version,false;
end;
$function$;
revoke all on function public.control_fam_owner_chat_request(uuid,uuid,integer,text) from public,anon,authenticated;
grant execute on function public.control_fam_owner_chat_request(uuid,uuid,integer,text) to authenticated;

-- The existing Qwen lifecycle RPCs originally accepted only system/scheduled tasks.
-- Extend their source guard only for a Boss-linked, fixed-schema FAM_CURRENT task.
create or replace function private.fam_owner_request_coder_task_is_safe(p_task_id uuid)
returns boolean
language sql
stable
security invoker
set search_path = ''
as $function$
  select exists (
    select 1
    from private.fam_agent_tasks as t
    join private.fam_owner_request_triage as r on r.agent_task_id = t.id
    where t.id = p_task_id
      and t.agent_key = 'technical'
      and t.task_type = 'coder_patch_request'
      and t.approval_required = false
      and t.source = 'owner_request'
      and t.status in ('claimed','in_progress')
      and r.status = 'task_queued'
      and r.request_scope = 'FAM_CURRENT'
      and t.payload in (
        pg_catalog.jsonb_build_object('task_key','audit_accessibility','event_code','owner_request','page_area','other','occurrences',0),
        pg_catalog.jsonb_build_object('task_key','audit_client_resilience','event_code','owner_request','page_area','listings','occurrences',0),
        pg_catalog.jsonb_build_object('task_key','audit_frontend_runtime','event_code','owner_request','page_area','other','occurrences',0),
        pg_catalog.jsonb_build_object('task_key','owner_code_request','event_code','owner_request','page_area','other','occurrences',0)
      )
  );
$function$;
revoke all on function private.fam_owner_request_coder_task_is_safe(uuid) from public,anon,authenticated,service_role;
grant execute on function private.fam_owner_request_coder_task_is_safe(uuid) to service_role;

do $migration$
declare
  v_function pg_catalog.regprocedure;
  v_advance pg_catalog.regprocedure;
  v_definition text;
  v_old_predicate text := $old$t.source in ('system','scheduled_audit')$old$;
  v_new_predicate text := $new$(t.source in ('system','scheduled_audit')
    or (t.source = 'owner_request' and private.fam_owner_request_coder_task_is_safe(p_task_id)))$new$;
  v_occurrences integer;
begin
  -- PR #249 replaces the original four-argument RPC with a six-argument
  -- version that records PR evidence. Select whichever version the ordered
  -- migration chain has created; never silently skip the source guard.
  v_advance := pg_catalog.to_regprocedure(
    'public.advance_fam_agent_coder_task(uuid,text,text,integer,text,text)'
  );
  if v_advance is null then
    v_advance := pg_catalog.to_regprocedure(
      'public.advance_fam_agent_coder_task(uuid,text,text,integer)'
    );
  end if;
  if v_advance is null then
    raise exception 'Qwen lifecycle advance RPC is missing; owner task dispatch cannot be enabled.';
  end if;

  foreach v_function in array array[
    'public.start_fam_agent_coder_task(uuid,text,integer)'::pg_catalog.regprocedure,
    'public.heartbeat_fam_agent_coder_task(uuid,text,integer)'::pg_catalog.regprocedure,
    v_advance,
    'public.finish_fam_agent_coder_task(uuid,text,text)'::pg_catalog.regprocedure
  ] loop
    v_definition := pg_catalog.pg_get_functiondef(v_function);
    v_occurrences := (pg_catalog.char_length(v_definition) -
      pg_catalog.char_length(pg_catalog.replace(v_definition, v_old_predicate, ''))) /
      pg_catalog.char_length(v_old_predicate);
    if v_occurrences <> 1 then
      raise exception 'Qwen lifecycle RPC % has an unexpected source guard.', v_function;
    end if;
    execute pg_catalog.replace(v_definition, v_old_predicate, v_new_predicate);
  end loop;
end
$migration$;

commit;
