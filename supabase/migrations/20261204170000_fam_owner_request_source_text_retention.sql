-- Keep owner instructions only while they are required for triage or execution.
-- Preserve idempotency with a digest after the clear-text copy is removed.
begin;

alter table private.fam_owner_requests
  add column request_text_sha256 bytea;

update private.fam_owner_requests
set request_text_sha256 = pg_catalog.sha256(
  pg_catalog.convert_to(pg_catalog.btrim(request_text), 'UTF8')
)
where request_text_sha256 is null;

alter table private.fam_owner_requests
  alter column request_text_sha256 set not null,
  alter column request_text drop not null;

alter table private.fam_owner_requests
  add constraint fam_owner_requests_request_text_sha256_check
  check (pg_catalog.octet_length(request_text_sha256) = 32);

create or replace function private.scrub_terminal_fam_owner_request_text()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.status in ('plan_ready', 'task_queued', 'needs_clarification', 'failed')
     and old.status is distinct from new.status then
    update private.fam_owner_requests
    set request_text = null,
        updated_at = pg_catalog.clock_timestamp()
    where id = new.request_id and request_text is not null;
  end if;
  return new;
end;
$function$;

revoke all on function private.scrub_terminal_fam_owner_request_text()
  from public, anon, authenticated, service_role;

create trigger fam_owner_request_scrub_after_terminal_triage
  after update of status on private.fam_owner_request_triage
  for each row execute function private.scrub_terminal_fam_owner_request_text();

-- Existing requests that already finished triage are cleared as part of the rollout.
update private.fam_owner_requests as r
set request_text = null,
    updated_at = pg_catalog.clock_timestamp()
from private.fam_owner_request_triage as t
where t.request_id = r.id
  and t.status in ('plan_ready', 'task_queued', 'needs_clarification', 'failed')
  and r.request_text is not null;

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
  v_request_text_sha256 bytea;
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

  v_request_text_sha256 := pg_catalog.sha256(
    pg_catalog.convert_to(pg_catalog.btrim(p_request_text), 'UTF8')
  );

  -- Keep the exact intake limits from the active-capacity PR.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_owner_id::text, 43112));
  if not exists (
       select 1 from private.fam_owner_requests as r
       where r.owner_user_id = v_owner_id and r.idempotency_key = p_idempotency_key
     ) and (
       (select pg_catalog.count(*) from private.fam_owner_requests as r
        where r.owner_user_id = v_owner_id
          and r.created_at > pg_catalog.clock_timestamp() - interval '1 hour') >= 10
       or
       (select pg_catalog.count(*)
        from private.fam_owner_request_triage as t
        join private.fam_owner_requests as r on r.id = t.request_id
        where r.owner_user_id = v_owner_id
          and t.status in ('queued', 'claimed')) >= 20
     ) then
    raise exception 'owner request intake capacity reached' using errcode = '54000';
  end if;

  insert into private.fam_owner_requests(
    owner_user_id, idempotency_key, scope, request_text, request_text_sha256
  )
  values (
    v_owner_id, p_idempotency_key, p_scope, pg_catalog.btrim(p_request_text), v_request_text_sha256
  )
  on conflict (owner_user_id, idempotency_key) do nothing
  returning id, status into v_request_id, v_status;

  if v_request_id is not null then
    v_inserted := true;
    insert into private.fam_owner_request_events(request_id, event_type, actor, summary)
    values (v_request_id, 'received', 'owner', 'Поручение сохранено и ожидает разбора Боссом.');
  else
    select r.id, r.status, (r.request_text_sha256 = v_request_text_sha256)
      into v_request_id, v_status, v_inserted
    from private.fam_owner_requests as r
    where r.owner_user_id = v_owner_id and r.idempotency_key = p_idempotency_key;
    if not coalesce(v_inserted, false) then
      raise exception 'idempotency key reused with different request' using errcode = '22023';
    end if;
    v_inserted := false;
  end if;

  return query select v_request_id, v_status, v_inserted;
end;
$function$;

revoke all on function public.submit_fam_owner_request(uuid,text,text) from public, anon, authenticated;
grant execute on function public.submit_fam_owner_request(uuid,text,text) to authenticated;

comment on column private.fam_owner_requests.request_text is
  'Clear text is retained only while Boss triage or an allowed retry needs it; terminal triage clears it.';
comment on column private.fam_owner_requests.request_text_sha256 is
  'SHA-256 of the trimmed request text, used only to preserve idempotency after clear-text retention ends.';

commit;
