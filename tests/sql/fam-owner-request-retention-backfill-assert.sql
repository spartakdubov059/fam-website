do $assert$
begin
  if exists (
    select 1 from private.fam_owner_requests
    where id in (
      'aaaaaaaa-0000-4000-8000-000000000001',
      'aaaaaaaa-0000-4000-8000-000000000002',
      'aaaaaaaa-0000-4000-8000-000000000003'
    ) and (request_text is not null or pg_catalog.octet_length(request_text_sha256) <> 32)
  ) then
    raise exception 'preexisting terminal owner request text was not scrubbed';
  end if;

  if not exists (
    select 1 from private.fam_owner_requests
    where id='aaaaaaaa-0000-4000-8000-000000000004'
      and request_text is null and pg_catalog.octet_length(request_text_sha256)=32
  ) then
    raise exception 'active allowlisted Qwen source text or digest retention is invalid';
  end if;

  if not exists (
    select 1 from private.fam_agent_tasks
    where id='bbbbbbbb-0000-4000-8000-000000000002'
      and description='Добавь кнопку обратной связи на страницу проекта'
  ) then
    raise exception 'active Qwen task lost its separate allowlisted instruction copy';
  end if;

  if not exists (
    select 1 from private.fam_owner_requests
    where id='aaaaaaaa-0000-4000-8000-000000000005'
      and request_text='Synthetic still-queued source text'
      and pg_catalog.octet_length(request_text_sha256)=32
  ) then
    raise exception 'unprocessed paused owner request was scrubbed before triage';
  end if;
end;
$assert$;
\echo FAM_OWNER_REQUEST_RETENTION_BACKFILL_PASSED
