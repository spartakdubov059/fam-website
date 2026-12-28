-- Disposable only. The legacy report refresh is replaced inside this transaction
-- with a synthetic source. The scheduler body below is checked against its
-- historical migration by the source-contract test.
begin;
create or replace function private.refresh_fam_agent_daily_report()
returns jsonb language plpgsql set search_path = '' as $fixture$
begin
  insert into private.fam_agent_daily_reports(report_date,generated_at,summary,metrics)
  values ((now() at time zone 'UTC')::date,now(),'Synthetic scheduled report','{"fixture":true}'::jsonb)
  on conflict(report_date) do update set generated_at=excluded.generated_at,
    summary=excluded.summary,metrics=excluded.metrics;
  return '{"ok":true}'::jsonb;
end;
$fixture$;
create unique index if not exists fam_agent_tasks_orchestrator_daily_digest_date_uidx
  on private.fam_agent_tasks ((payload ->> 'report_date'))
  where agent_key = 'orchestrator'
    and task_type = 'daily_report_digest';
create or replace function private.refresh_and_enqueue_fam_agent_daily_digest()
returns jsonb
language plpgsql
set search_path = ''
as $function$
declare
  v_report_date date := (pg_catalog.now() at time zone 'UTC')::date;
  v_inserted integer := 0;
begin
  perform private.refresh_fam_agent_daily_report();

  insert into private.fam_agent_tasks (
    agent_key,
    task_type,
    title,
    description,
    priority,
    status,
    source,
    approval_required,
    payload,
    max_attempts
  )
  values (
    'orchestrator',
    'daily_report_digest',
    'Ежедневная операционная сводка FAM',
    'Обработать агрегированные рабочие показатели за дату из payload. Не читать и не передавать личные данные, сообщения или содержимое объявлений.',
    'normal',
    'queued',
    'scheduled_audit',
    false,
    pg_catalog.jsonb_build_object('report_date', pg_catalog.to_char(v_report_date, 'YYYY-MM-DD')),
    3
  )
  on conflict do nothing;

  get diagnostics v_inserted = row_count;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'report_date', v_report_date,
    'task_created', (v_inserted = 1)
  );
end;
$function$;

do $test$
declare first_result jsonb; second_result jsonb; report jsonb; total bigint;
begin
  first_result := private.refresh_and_enqueue_fam_agent_daily_digest();
  second_result := private.refresh_and_enqueue_fam_agent_daily_digest();
  if first_result->>'task_created' is distinct from 'true'
     or second_result->>'task_created' is distinct from 'false' then
    raise exception 'scheduled_digest_deduplication_failed';
  end if;
  select metrics into strict report from private.fam_agent_daily_reports
    where report_date=(now() at time zone 'UTC')::date;
  select count(*) into total from private.fam_agent_tasks where agent_key='orchestrator'
    and task_type='daily_report_digest' and payload->>'report_date'=first_result->>'report_date';
  if total<>1 or report->>'fixture' is distinct from 'true'
     or jsonb_array_length(report #> '{staff_digest,roles}') is distinct from 9
     or report #>> '{staff_digest,version}' is distinct from '1' then
    raise exception 'scheduled_staff_digest_missing';
  end if;
end;
$test$;
rollback;
\echo FAM_SCHEDULED_STAFF_DIGEST_PASSED
