-- Deterministic Boss triage. The owner text is read only by this rules-based
-- worker, never sent to Qwen or copied into the agent task queue.
begin;

create table private.fam_owner_request_triage (
  request_id uuid primary key references private.fam_owner_requests(id) on delete restrict,
  status text not null default 'queued' check (status in (
    'queued', 'claimed', 'plan_ready', 'needs_clarification', 'failed'
  )),
  plan jsonb not null default '{}'::jsonb check (pg_catalog.jsonb_typeof(plan) = 'object'),
  result_code text not null default '' check (result_code in (
    '', 'legal_scope', 'security_scope', 'technical_issue', 'product_improvement',
    'operations_scope', 'no_allowlisted_route', 'privacy_review_required',
    'request_contract_invalid', 'request_shape_invalid', 'lease_expired', 'attempts_exhausted'
  )),
  attempt_count integer not null default 0 check (attempt_count between 0 and 2),
  max_attempts integer not null default 2 check (max_attempts = 2),
  claimed_by text,
  lease_token uuid,
  claimed_at timestamptz,
  lease_expires_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  check (
    (status = 'claimed' and claimed_by is not null and lease_token is not null and lease_expires_at is not null)
    or
    (status <> 'claimed' and claimed_by is null and lease_token is null and lease_expires_at is null)
  ),
  check ((status in ('plan_ready', 'needs_clarification', 'failed')) = (finished_at is not null))
);

create index fam_owner_request_triage_queue_idx
  on private.fam_owner_request_triage (status, created_at)
  where status = 'queued';
create index fam_owner_request_triage_lease_idx
  on private.fam_owner_request_triage (lease_expires_at)
  where status = 'claimed';

create table private.fam_owner_request_triage_events (
  id bigint generated always as identity primary key,
  request_id uuid not null references private.fam_owner_requests(id) on delete restrict,
  event_type text not null check (event_type in (
    'queued', 'claimed', 'retry_scheduled', 'plan_ready', 'needs_clarification', 'failed'
  )),
  actor text not null check (actor in ('owner', 'fam-agent-worker-v1')),
  attempt_number integer not null check (attempt_number between 0 and 2),
  summary text not null check (summary in (
    'Поручение поставлено в очередь Босса.',
    'Босс начал ограниченный разбор поручения.',
    'Аренда разбора истекла; запланирован ограниченный повтор.',
    'Разбор завершён: подготовлен предварительный план без запуска исполнителей.',
    'Нужно уточнение: безопасный маршрут не подтверждён.',
    'Разбор остановлен после исчерпания попыток.'
  )),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint fam_owner_triage_event_dedupe unique (request_id, event_type, attempt_number)
);

alter table private.fam_owner_request_triage enable row level security;
alter table private.fam_owner_request_triage force row level security;
alter table private.fam_owner_request_triage_events enable row level security;
alter table private.fam_owner_request_triage_events force row level security;
revoke all on table private.fam_owner_request_triage, private.fam_owner_request_triage_events
  from public, anon, authenticated, service_role;
grant usage on schema private to service_role;
grant select, insert, update on table private.fam_owner_request_triage to service_role;
grant select, insert on table private.fam_owner_request_triage_events to service_role;

comment on table private.fam_owner_request_triage is
  'Rules-based Boss routing suggestions. This table never authorizes model use, code changes, PR creation, approval, merge or deployment.';
comment on table private.fam_owner_request_triage_events is
  'Minimal append-only status events for owner-request triage. No request text or personal data is copied here.';

create or replace function private.initialize_fam_owner_request_triage()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  insert into private.fam_owner_request_triage(request_id)
  values (new.id)
  on conflict (request_id) do nothing;
  insert into private.fam_owner_request_triage_events(request_id, event_type, actor, attempt_number, summary)
  values (new.id, 'queued', 'owner', 0, 'Поручение поставлено в очередь Босса.')
  on conflict on constraint fam_owner_triage_event_dedupe do nothing;
  return new;
end;
$function$;

revoke all on function private.initialize_fam_owner_request_triage() from public, anon, authenticated, service_role;
create trigger fam_owner_request_triage_initialize
  after insert on private.fam_owner_requests
  for each row execute function private.initialize_fam_owner_request_triage();

-- Existing requests from an earlier inbox-only release are added to the triage
-- queue without changing their text or attempting model execution.
insert into private.fam_owner_request_triage(request_id)
select r.id from private.fam_owner_requests as r
where r.status = 'triage_pending'
on conflict (request_id) do nothing;

insert into private.fam_owner_request_triage_events(request_id, event_type, actor, attempt_number, summary)
select t.request_id, 'queued', 'owner', 0, 'Поручение поставлено в очередь Босса.'
from private.fam_owner_request_triage as t
on conflict on constraint fam_owner_triage_event_dedupe do nothing;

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
    where t.status = 'queued' and t.attempt_count < t.max_attempts
    order by t.created_at, t.request_id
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
    returning ev.request_id
  )
  select c.request_id, c.lease_token, r.scope, r.request_text, c.attempt_count
  from claimed as c
  join event_rows as e using (request_id)
  join private.fam_owner_requests as r using (request_id);
end;
$function$;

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
  v_updated_id uuid;
  v_attempt_count integer;
  v_event_type text;
  v_summary text;
  v_allowed_roles text[] := array[
    'orchestrator', 'technical', 'database', 'moderation', 'safety', 'quality', 'growth',
    'legal', 'integrator', 'recruiter', 'clarification'
  ];
begin
  if pg_catalog.current_setting('request.jwt.claim.role', true) is distinct from 'service_role'
     or p_worker_id is distinct from 'fam-agent-worker-v1' then
    raise exception 'protected Boss triage worker required' using errcode = '42501';
  end if;
  if p_request_id is null or p_lease_token is null
     or p_status is null or p_status not in ('plan_ready', 'needs_clarification')
     or p_plan is null or pg_catalog.jsonb_typeof(p_plan) <> 'object'
     or (select pg_catalog.count(*) from pg_catalog.jsonb_object_keys(p_plan)) <> 6
     or not (p_plan ?& array['lead_role','support_roles','next_step','risk','confidence','reason_code']) then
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
       'inspect_aggregate_operations','ask_owner_to_clarify_or_split_request'
     )
     or p_plan->>'risk' is null or p_plan->>'risk' not in ('low','medium','high')
     or p_plan->>'confidence' is null or p_plan->>'confidence' not in ('low','high')
     or p_plan->>'reason_code' is null or p_plan->>'reason_code' not in (
       'legal_scope','security_scope','technical_issue','product_improvement','operations_scope',
       'no_allowlisted_route','privacy_review_required','request_contract_invalid','request_shape_invalid'
     ) then
    raise exception 'Boss triage plan is outside the fixed schema' using errcode = '22023';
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

  update private.fam_owner_request_triage as t
  set status = p_status, plan = p_plan, result_code = p_plan->>'reason_code',
      claimed_by = null, lease_token = null, claimed_at = null, lease_expires_at = null,
      finished_at = pg_catalog.clock_timestamp(), updated_at = pg_catalog.clock_timestamp()
  where t.request_id = p_request_id and t.status = 'claimed'
    and t.claimed_by = p_worker_id and t.lease_token = p_lease_token
    and t.lease_expires_at > pg_catalog.clock_timestamp()
  returning t.request_id, t.attempt_count into v_updated_id, v_attempt_count;

  if v_updated_id is null then return false; end if;
  v_event_type := p_status;
  v_summary := case when p_status = 'plan_ready'
    then 'Разбор завершён: подготовлен предварительный план без запуска исполнителей.'
    else 'Нужно уточнение: безопасный маршрут не подтверждён.' end;
  insert into private.fam_owner_request_triage_events(request_id,event_type,actor,attempt_number,summary)
  values (v_updated_id,v_event_type,p_worker_id,v_attempt_count,v_summary)
  on conflict on constraint fam_owner_triage_event_dedupe do nothing;
  return true;
end;
$function$;

create or replace function public.get_fam_owner_request_triage(p_request_id uuid)
returns table(request_id uuid, triage_status text, plan jsonb, updated_at timestamptz)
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
  select t.request_id, t.status, t.plan, t.updated_at
  from private.fam_owner_request_triage as t
  join private.fam_owner_requests as r on r.id = t.request_id
  where t.request_id = p_request_id and r.owner_user_id = v_owner_id;
end;
$function$;

revoke all on function private.initialize_fam_owner_request_triage() from public, anon, authenticated, service_role;
revoke all on function public.claim_fam_owner_request_triage(text,integer,integer) from public, anon, authenticated;
revoke all on function public.finish_fam_owner_request_triage(uuid,text,uuid,text,jsonb) from public, anon, authenticated;
revoke all on function public.get_fam_owner_request_triage(uuid) from public, anon, authenticated;
grant execute on function public.claim_fam_owner_request_triage(text,integer,integer) to service_role;
grant execute on function public.finish_fam_owner_request_triage(uuid,text,uuid,text,jsonb) to service_role;
grant execute on function public.get_fam_owner_request_triage(uuid) to authenticated;

commit;
