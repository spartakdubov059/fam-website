-- Remove owner free text as soon as deterministic triage no longer needs it.
-- Keep a digest for exact idempotent retries after the source text is scrubbed.
begin;

alter table private.fam_owner_requests
  add column request_text_sha256 bytea,
  alter column request_text drop not null,
  drop constraint fam_owner_requests_request_text_check,
  add constraint fam_owner_requests_request_text_check
    check (request_text is null or char_length(pg_catalog.btrim(request_text)) between 10 and 4000);

update private.fam_owner_requests
set request_text_sha256 = pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.btrim(request_text), 'UTF8'))
where request_text_sha256 is null;

alter table private.fam_owner_requests
  alter column request_text_sha256 set not null,
  add constraint fam_owner_requests_request_text_sha256_check
    check (pg_catalog.octet_length(request_text_sha256) = 32);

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

  v_request_text_sha256 := pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.btrim(p_request_text), 'UTF8'));

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_owner_id::text, 43112));
  if not exists (
       select 1 from private.fam_owner_requests as r
       where r.owner_user_id = v_owner_id and r.idempotency_key = p_idempotency_key
     ) and (
       (select pg_catalog.count(*) from private.fam_owner_requests as r
        where r.owner_user_id = v_owner_id and r.created_at > pg_catalog.clock_timestamp() - interval '1 hour') >= 10
       or
       (select pg_catalog.count(*)
        from private.fam_owner_request_triage as t
        join private.fam_owner_requests as r on r.id = t.request_id
        where r.owner_user_id = v_owner_id and t.status in ('queued', 'claimed')) >= 20
     ) then
    raise exception 'owner request intake capacity reached' using errcode = '54000';
  end if;

  insert into private.fam_owner_requests(owner_user_id, idempotency_key, scope, request_text, request_text_sha256)
  values (v_owner_id, p_idempotency_key, p_scope, pg_catalog.btrim(p_request_text), v_request_text_sha256)
  on conflict (owner_user_id, idempotency_key) do nothing
  returning id, status into v_request_id, v_status;

  if v_request_id is not null then
    v_inserted := true;
    insert into private.fam_owner_request_events(request_id, event_type, actor, summary)
    values (v_request_id, 'received', 'owner', 'Поручение сохранено и ожидает разбора Боссом.');
  else
    select r.id, r.status, (r.scope = p_scope and r.request_text_sha256 = v_request_text_sha256)
      into v_request_id, v_status, v_inserted
    from private.fam_owner_requests as r
    where r.owner_user_id = v_owner_id and r.idempotency_key = p_idempotency_key;
    if not coalesce(v_inserted, false) then
      raise exception 'idempotency key reused with different request' using errcode = '22023';
    end if;
    -- The digest preserves exact retry identity without retaining clear text.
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
begin
  if new.status not in ('plan_ready','task_queued','needs_clarification','failed') then
    return new;
  end if;

  update private.fam_owner_requests as r
  set request_text = null, updated_at = pg_catalog.clock_timestamp()
  where r.id = new.request_id and r.request_text is not null;
  return new;
end;
$function$;

revoke all on function private.fam_scrub_owner_request_text_after_triage() from public, anon, authenticated, service_role;
drop trigger if exists fam_scrub_owner_request_text_after_triage on private.fam_owner_request_triage;
create trigger fam_scrub_owner_request_text_after_triage
  after update of status on private.fam_owner_request_triage
  for each row when (new.status in ('plan_ready','task_queued','needs_clarification','failed'))
  execute function private.fam_scrub_owner_request_text_after_triage();

-- Apply the same retention rule to all rows whose deterministic triage ended.
update private.fam_owner_requests as r
set request_text = null, updated_at = pg_catalog.clock_timestamp()
where r.request_text is not null
  and exists (
    select 1
    from private.fam_owner_request_triage as t
    where t.request_id = r.id
      and t.status in ('plan_ready','task_queued','needs_clarification','failed')
  );

comment on function private.fam_scrub_owner_request_text_after_triage() is
  'Scrubs source owner request text immediately after deterministic triage; an exact allowlisted Qwen task retains its separate required instruction copy.';
comment on column private.fam_owner_requests.request_text_sha256 is
  'SHA-256 of the trimmed request text, used only to preserve exact idempotency after the source text is cleared.';

commit;
