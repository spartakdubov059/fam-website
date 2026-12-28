-- Enrich the existing scheduled digest without exposing requests or task text.
-- No new schedule, permissions, external calls or model executions.
begin;

create function private.enrich_fam_staff_daily_digest()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_roles jsonb;
  v_active bigint;
  v_completed bigint;
  v_failed bigint;
  v_plans bigint;
  v_task_totals jsonb;
begin
  -- Do not attach a current queue snapshot to a differently dated report.
  if new.report_date is distinct from (new.generated_at at time zone 'UTC')::date then
    return new;
  end if;
  with roles(role_key) as (values
    ('orchestrator'), ('safety'), ('legal'), ('technical'), ('quality'),
    ('integrator'), ('recruiter'), ('moderation'), ('growth')
  ), queue_counts as (
    select agent_key,
      count(*) filter (where status in ('queued','claimed','in_progress')) as active,
      count(*) filter (where status='completed' and finished_at >= new.generated_at - interval '24 hours'
        and finished_at <= new.generated_at) as completed,
      count(*) filter (where status in ('failed','blocked') and updated_at >= new.generated_at - interval '24 hours'
        and updated_at <= new.generated_at) as failed
    from private.fam_agent_tasks t
    where t.agent_key in (select role_key from roles)
      -- Technical health checks are not Developer work.
      and (t.agent_key <> 'technical' or t.task_type = 'coder_patch_request')
      and private.is_fam_current_staff_task(t.id,t.payload)
    group by agent_key
  ), plan_counts as (
    select plan->>'lead_role' as role_key, count(*) as plans
    from private.fam_owner_request_triage
    where request_scope='FAM_CURRENT' and status in ('plan_ready','task_queued')
      and finished_at >= new.generated_at - interval '24 hours' and finished_at <= new.generated_at
      and (plan->>'lead_role' <> 'technical' or plan->>'next_step' in ('queue_fixed_qwen_audit','queue_owner_ui_change'))
    group by plan->>'lead_role'
  ), counts as (
    select r.role_key, coalesce(q.active,0) as active, coalesce(q.completed,0) as completed,
      coalesce(q.failed,0) as failed, coalesce(p.plans,0) as plans
    from roles r left join queue_counts q on q.agent_key=r.role_key
    left join plan_counts p on p.role_key=r.role_key
  )
  select jsonb_agg(jsonb_build_object('role',role_key,'active',active,'completed_24h',completed,
      'failed_or_blocked_24h',failed,'plans_24h',plans) order by role_key),
    sum(active), sum(completed), sum(failed), sum(plans)
  into v_roles, v_active, v_completed, v_failed, v_plans
  from counts;

  -- The legacy report's tasks object is global. Keep it intact for legacy
  -- consumers and store a separate project-scoped snapshot for staff reports.
  select jsonb_build_object(
    'queued',count(*) filter (where t.status='queued'),
    'completed_24h',count(*) filter (where t.status='completed'
      and t.finished_at >= new.generated_at - interval '24 hours' and t.finished_at <= new.generated_at),
    'blocked_24h',count(*) filter (where t.status='blocked'
      and t.updated_at >= new.generated_at - interval '24 hours' and t.updated_at <= new.generated_at),
    'failed_24h',count(*) filter (where t.status='failed'
      and t.updated_at >= new.generated_at - interval '24 hours' and t.updated_at <= new.generated_at)
  ) into v_task_totals
  from private.fam_agent_tasks t
  where private.is_fam_current_staff_task(t.id,t.payload);

  new.metrics := jsonb_set(new.metrics, '{staff_digest}', jsonb_build_object(
    'version',1,'window_hours',24,'roles',v_roles,'task_totals',v_task_totals), true);
  -- The existing refresh replaces the summary on upsert. Avoid duplicate
  -- suffixes if the same row is updated again.
  new.summary := split_part(new.summary, E'\nШтаб за сутки: ', 1) ||
    format(E'\nШтаб за сутки: активных задач %s, завершено %s, ошибок или блокировок %s, планов %s. Завершение задачи не подтверждает исправление сайта.',
      v_active, v_completed, v_failed, v_plans);
  return new;
exception when others then
  -- Keep the existing report available if the optional staff snapshot fails.
  -- Do not log SQL errors, task contents or identifiers.
  new.metrics := new.metrics - 'staff_digest';
  new.summary := split_part(new.summary, E'\nШтаб за сутки: ', 1);
  raise warning 'staff_digest_unavailable';
  return new;
end;
$function$;

revoke all on function private.enrich_fam_staff_daily_digest() from public, anon, authenticated;
create trigger fam_staff_daily_digest
before insert or update on private.fam_agent_daily_reports
for each row execute function private.enrich_fam_staff_daily_digest();

-- Preserve the existing lease and worker checks. Return only fixed aggregate fields.
create or replace function public.get_fam_agent_task_daily_digest(
  p_task_id uuid,
  p_worker_id text
)
returns jsonb
language plpgsql
stable
set search_path = ''
as $function$
declare
  v_report_date date;
  v_digest jsonb;
begin
  if p_task_id is null
     or p_worker_id is null
     or pg_catalog.char_length(pg_catalog.btrim(p_worker_id)) not between 1 and 80 then
    return null;
  end if;

  select
    case
      when t.payload ->> 'report_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        then (t.payload ->> 'report_date')::date
      else null
    end
  into v_report_date
  from private.fam_agent_tasks as t
  where t.id = p_task_id
    and t.agent_key = 'orchestrator'
    and t.task_type = 'daily_report_digest'
    and t.approval_required = false
    and t.claimed_by = p_worker_id
    and t.status = 'claimed'
    and t.lease_expires_at > pg_catalog.now();

  if v_report_date is null then
    return null;
  end if;

  select pg_catalog.jsonb_build_object(
    'report_date', r.report_date,
    'generated_at', r.generated_at,
    'active_listings',
      coalesce(nullif(r.metrics #>> '{listings,active}', '')::integer, 0),
    'new_listings_24h',
      coalesce(nullif(r.metrics #>> '{listings,new_24h}', '')::integer, 0),
    'pending_ideas',
      coalesce(nullif(r.metrics #>> '{ideas,pending}', '')::integer, 0),
    'queued_tasks',
      (r.metrics #>> '{staff_digest,task_totals,queued}')::integer,
    'completed_tasks_24h',
      (r.metrics #>> '{staff_digest,task_totals,completed_24h}')::integer,
    'blocked_tasks_24h',
      (r.metrics #>> '{staff_digest,task_totals,blocked_24h}')::integer,
    'failed_tasks_24h',
      (r.metrics #>> '{staff_digest,task_totals,failed_24h}')::integer,
    'staff_digest', (
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'role',e->'role','active',e->'active','completed_24h',e->'completed_24h',
        'failed_or_blocked_24h',e->'failed_or_blocked_24h','plans_24h',e->'plans_24h') order by e->>'role')
      from pg_catalog.jsonb_array_elements(case
        when pg_catalog.jsonb_typeof(r.metrics #> '{staff_digest,roles}')='array'
          and r.metrics #>> '{staff_digest,version}'='1'
        then r.metrics #> '{staff_digest,roles}' else '[]'::jsonb end) e
      where e->>'role' in ('orchestrator','safety','legal','technical','quality','integrator','recruiter','moderation','growth')
        and pg_catalog.jsonb_typeof(e->'active')='number' and e->>'active' ~ '^[0-9]{1,9}$'
        and pg_catalog.jsonb_typeof(e->'completed_24h')='number' and e->>'completed_24h' ~ '^[0-9]{1,9}$'
        and pg_catalog.jsonb_typeof(e->'failed_or_blocked_24h')='number' and e->>'failed_or_blocked_24h' ~ '^[0-9]{1,9}$'
        and pg_catalog.jsonb_typeof(e->'plans_24h')='number' and e->>'plans_24h' ~ '^[0-9]{1,9}$'
    )
  )
  into v_digest
  from private.fam_agent_daily_reports as r
  where r.report_date = v_report_date
    and r.metrics #>> '{staff_digest,version}'='1'
    and not exists (
      select 1 from unnest(array['queued','completed_24h','blocked_24h','failed_24h']) as k(key)
      where pg_catalog.jsonb_typeof(r.metrics #> array['staff_digest','task_totals',k.key]) is distinct from 'number'
        or coalesce(r.metrics #>> array['staff_digest','task_totals',k.key],'') !~ '^[0-9]{1,9}$'
    );

  return v_digest;
end;
$function$;

revoke all on function public.get_fam_agent_task_daily_digest(uuid,text) from public,anon,authenticated;
grant execute on function public.get_fam_agent_task_daily_digest(uuid,text) to service_role;

commit;
