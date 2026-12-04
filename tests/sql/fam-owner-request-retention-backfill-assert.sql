do $assert$
begin
  if exists (
    select 1 from private.fam_owner_requests
    where id in (
      'aaaaaaaa-0000-4000-8000-000000000001',
      'aaaaaaaa-0000-4000-8000-000000000002',
      'aaaaaaaa-0000-4000-8000-000000000003'
    ) and request_text is not null
  ) then
    raise exception 'preexisting terminal owner request text was not scrubbed';
  end if;

  if not exists (
    select 1 from private.fam_owner_requests
    where id='aaaaaaaa-0000-4000-8000-000000000004'
      and request_text='Добавь кнопку обратной связи на страницу проекта'
  ) then
    raise exception 'active allowlisted Qwen owner instruction was scrubbed before use';
  end if;

  if not exists (
    select 1 from private.fam_owner_requests
    where id='aaaaaaaa-0000-4000-8000-000000000005'
      and request_text='Synthetic still-queued source text'
  ) then
    raise exception 'unprocessed paused owner request was scrubbed before triage';
  end if;
end;
$assert$;
\echo FAM_OWNER_REQUEST_RETENTION_BACKFILL_PASSED
