-- Remove owner free text as soon as deterministic triage no longer needs it.
-- The three exact owner_code_request templates remain only while their Qwen
-- task is active; terminal handoff/completion clears the source row too.
begin;

alter table private.fam_owner_requests
  alter column request_text drop not null,
  drop constraint fam_owner_requests_request_text_check,
  add constraint fam_owner_requests_request_text_check
    check (request_text is null or char_length(pg_catalog.btrim(request_text)) between 10 and 4000);

create or replace function public.submit_fam_owner_request(
  p_idempotency_key uuid,
  p_scope text,
  p_request_text text
)
returns table(request_id uuid, request_status text, inserted boolean)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_owner_id uuid := auth.uid();
  v_request_id uuid;
  v_status text;
  v_inserted boolean := false;
begin
  if v_owner_id is null
     or not exists (
       select 1 from private.fam_owner_authorizations as a
       where a.user_id = v_owner_id and a.enabled
     ) then
    raise exception 'owner task intake is not authorized' using errcode = '42501';
  end if;

  if p_idempotency_key is null
     or p_scope is null
     or p_scope <> 'FAM_CURRENT'
     or p_request_text is null
     or pg_catalog.char_length(pg_catalog.btrim(p_request_text)) not between 10 and 4000 then
    raise exception 'owner request outside fixed intake contract' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_owner_id::text, 43112));
  if not exists (
       select 1 from private.fam_owner_requests as r
       where r.owner_user_id = v_owner_id and r.idempotency_key = p_idempotency_key
     ) and (
       (select pg_catalog.count(*) from private.fam_owner_requests as r
        where r.owner_user_id = v_owner_id and r.created_at > pg_catalog.clock_timestamp() - interval '1 hour') >= 10
       or
       (select pg_catalog.count(*) from private.fam_owner_requests as r
        where r.owner_user_id = v_owner_id and r.status = 'triage_pending') >= 20
     ) then
    raise exception 'owner request intake capacity reached' using errcode = '54000';
  end if;

  insert into private.fam_owner_requests(owner_user_id, idempotency_key, scope, request_text)
  values (v_owner_id, p_idempotency_key, p_scope, pg_catalog.btrim(p_request_text))
  on conflict (owner_user_id, idempotency_key) do nothing
  returning id, status into v_request_id, v_status;

  if v_request_id is not null then
    v_inserted := true;
    insert into private.fam_owner_request_events(request_id, event_type, actor, summary)
    values (v_request_id, 'received', 'owner', 'Поручение сохранено и ожидает разбора Боссом.');
  else
    select r.id, r.status,
      (r.scope = p_scope and (r.request_text is null or r.request_text = pg_catalog.btrim(p_request_text)))
      into v_request_id, v_status, v_inserted
    from private.fam_owner_requests as r
    where r.owner_user_id = v_owner_id and r.idempotency_key = p_idempotency_key;
    if not coalesce(v_inserted, false) then
      raise exception 'idempotency key reused with different request' using errcode = '22023';
    end if;
    -- Once the source text is scrubbed, a retry with this key resolves to its
    -- original request. It can never create a second task or alter that request.
    v_inserted := false;
  end if;

  return query select v_request_id, v_status, v_inserted;
end;
$function$;

create or replace function private.fam_scrub_owner_request_text_after_triage()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_task_key text;
begin
  if new.status not in ('plan_ready','task_queued','needs_clarification','failed') then
    return new;
  end if;

  if new.agent_task_id is not null then
    select a.payload->>'task_key' into v_task_key
    from private.fam_agent_tasks as a
    where a.id = new.agent_task_id;
  end if;

  if v_task_key is distinct from 'owner_code_request' then
    update private.fam_owner_requests as r
    set request_text = null, updated_at = pg_catalog.clock_timestamp()
    where r.id = new.request_id and r.request_text is not null;
  end if;
  return new;
end;
$function$;

revoke all on function private.fam_scrub_owner_request_text_after_triage() from public, anon, authenticated, service_role;
drop trigger if exists fam_scrub_owner_request_text_after_triage on private.fam_owner_request_triage;
create trigger fam_scrub_owner_request_text_after_triage
  after update of status on private.fam_owner_request_triage
  for each row when (new.status in ('plan_ready','task_queued','needs_clarification','failed'))
  execute function private.fam_scrub_owner_request_text_after_triage();

create or replace function private.fam_scrub_terminal_owner_request_source_text()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.source = 'owner_request'
     and new.payload->>'task_key' = 'owner_code_request'
     and (
       new.status in ('awaiting_approval','blocked','completed','cancelled')
       or (new.status = 'failed' and new.attempt_count >= new.max_attempts)
     ) then
    update private.fam_owner_requests as r
    set request_text = null, updated_at = pg_catalog.clock_timestamp()
    from private.fam_owner_request_triage as t
    where t.agent_task_id = new.id and r.id = t.request_id and r.request_text is not null;
  end if;
  return new;
end;
$function$;

revoke all on function private.fam_scrub_terminal_owner_request_source_text() from public, anon, authenticated, service_role;
drop trigger if exists fam_scrub_terminal_owner_request_source_text on private.fam_agent_tasks;
create trigger fam_scrub_terminal_owner_request_source_text
  after insert or update of status, attempt_count, payload on private.fam_agent_tasks
  for each row execute function private.fam_scrub_terminal_owner_request_source_text();

-- Apply the same retention rule to already-finished rows. Keep text only when
-- an exact, allowlisted owner_code_request still has an active Qwen task.
update private.fam_owner_requests as r
set request_text = null, updated_at = pg_catalog.clock_timestamp()
where r.request_text is not null
  and exists (
    select 1
    from private.fam_owner_request_triage as t
    where t.request_id = r.id
      and (
        t.status in ('plan_ready','needs_clarification','failed')
        or (
          t.status = 'task_queued'
          and not exists (
            select 1
            from private.fam_agent_tasks as a
            where a.id = t.agent_task_id
              and a.payload->>'task_key' = 'owner_code_request'
              and a.description = r.request_text
              and a.description in (
                'Создай зимний вариант оформления главной страницы',
                'Добавь кнопку обратной связи на страницу проекта',
                'Исправь отображение блока объявлений на сайте'
              )
              and a.status not in ('awaiting_approval','blocked','completed','cancelled')
              and not (a.status = 'failed' and a.attempt_count >= a.max_attempts)
          )
        )
      )
  );

comment on function private.fam_scrub_owner_request_text_after_triage() is
  'Scrubs free-text owner requests immediately after rules-based triage, except exact allowlisted owner_code_request templates still needed by the active Qwen task.';
comment on function private.fam_scrub_terminal_owner_request_source_text() is
  'Scrubs the source owner request once its exact allowlisted Qwen task reaches an approval handoff or terminal state.';

commit;
