-- Count only work that is still waiting for or undergoing Boss triage.
-- Historical inbox rows keep their receipt status for the audit trail.
begin;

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

  -- Serialize submissions by owner. Boss claims use row locks on the same
  -- triage rows, so this cap measures the actual queue rather than old receipts.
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

  insert into private.fam_owner_requests(owner_user_id, idempotency_key, scope, request_text)
  values (v_owner_id, p_idempotency_key, p_scope, pg_catalog.btrim(p_request_text))
  on conflict (owner_user_id, idempotency_key) do nothing
  returning id, status into v_request_id, v_status;

  if v_request_id is not null then
    v_inserted := true;
    insert into private.fam_owner_request_events(request_id, event_type, actor, summary)
    values (v_request_id, 'received', 'owner', 'Поручение сохранено и ожидает разбора Боссом.');
  else
    select r.id, r.status, (r.scope = p_scope and r.request_text = pg_catalog.btrim(p_request_text))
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

comment on column private.fam_owner_requests.status is
  'Immutable inbox receipt state; the active triage queue is private.fam_owner_request_triage.';

commit;
