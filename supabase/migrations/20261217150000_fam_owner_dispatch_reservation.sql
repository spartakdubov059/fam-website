-- Bounded wake-up reservations for verified owner tasks. No request text is stored
-- or returned. A failed/ambiguous GitHub dispatch consumes the reservation.
begin;
create table private.fam_owner_dispatch_reservations (
  task_id uuid primary key references private.fam_agent_tasks(id),
  attempts integer not null check (attempts between 1 and 3),
  last_reserved_at timestamptz not null
);
alter table private.fam_owner_dispatch_reservations enable row level security;
alter table private.fam_owner_dispatch_reservations force row level security;
revoke all on private.fam_owner_dispatch_reservations from public, anon, authenticated;
grant select, insert, update on private.fam_owner_dispatch_reservations to service_role;

create function public.reserve_fam_owner_dispatch()
returns boolean
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  candidate uuid;
begin
  -- Same lock as INSPECTOR, so two dispatchers cannot reserve together.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('fam_inspector_dispatch'));
  if exists (
    select 1 from private.fam_agent_inspector_signals
    where last_dispatch_at > pg_catalog.now() - interval '30 minutes'
  ) or exists (
    select 1 from private.fam_owner_dispatch_reservations
    where last_reserved_at > pg_catalog.now() - interval '30 minutes'
  ) or exists (
    select 1 from private.fam_agent_tasks
    where agent_key = 'technical' and task_type = 'coder_patch_request'
      and status in ('claimed','in_progress')
  ) then return false; end if;

  select t.id into candidate
  from private.fam_agent_tasks t
  join private.fam_owner_request_triage r on r.agent_task_id = t.id
  left join private.fam_owner_dispatch_reservations d on d.task_id = t.id
  where t.source = 'owner_request' and t.agent_key = 'technical'
    and t.task_type = 'coder_patch_request' and not t.approval_required
    and t.status = 'queued' and t.available_at <= pg_catalog.now()
    and t.created_at >= pg_catalog.now() - interval '7 days'
    and t.attempt_count < t.max_attempts and coalesce(d.attempts, 0) < 3
    and r.status = 'task_queued' and r.request_scope = 'FAM_CURRENT'
    and t.payload in (
      pg_catalog.jsonb_build_object('task_key','audit_accessibility','event_code','owner_request','page_area','other','occurrences',0),
      pg_catalog.jsonb_build_object('task_key','audit_client_resilience','event_code','owner_request','page_area','listings','occurrences',0),
      pg_catalog.jsonb_build_object('task_key','audit_frontend_runtime','event_code','owner_request','page_area','other','occurrences',0),
      pg_catalog.jsonb_build_object('task_key','owner_code_request','event_code','owner_request','page_area','other','occurrences',0)
    )
  order by t.created_at, t.id
  limit 1
  for update of t skip locked;
  if candidate is null then return false; end if;
  insert into private.fam_owner_dispatch_reservations(task_id, attempts, last_reserved_at)
  values (candidate, 1, pg_catalog.now())
  on conflict (task_id) do update
    set attempts = private.fam_owner_dispatch_reservations.attempts + 1,
        last_reserved_at = excluded.last_reserved_at;
  return true;
end;
$function$;
revoke all on function public.reserve_fam_owner_dispatch() from public, anon, authenticated;
grant execute on function public.reserve_fam_owner_dispatch() to service_role;

-- The reverse ordering must also honor the shared cooldown. Refuse an
-- unexpected implementation instead of replacing an unknown function.
do $migration$
declare
  definition text;
  anchor text := $anchor$  select s.event_id into v_event_id$anchor$;
  addition text := $addition$  if exists (
    select 1 from private.fam_owner_dispatch_reservations
    where last_reserved_at > pg_catalog.now() - interval '30 minutes'
  ) then return false; end if;
$addition$;
begin
  definition := pg_catalog.pg_get_functiondef('public.reserve_fam_inspector_dispatch()'::pg_catalog.regprocedure);
  if pg_catalog.strpos(definition, anchor) = 0 then
    raise exception 'Unexpected inspector dispatch reservation';
  end if;
  execute pg_catalog.replace(definition, anchor, addition || anchor);
end;
$migration$;
commit;
