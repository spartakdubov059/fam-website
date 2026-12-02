-- Authenticated, private owner-request inbox. Requests remain pending triage;
-- this migration does not send their text to any model or the coder queue.
begin;

create schema if not exists private;

create table private.fam_owner_authorizations (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default true,
  created_at timestamptz not null default pg_catalog.clock_timestamp()
);

alter table private.fam_owner_authorizations enable row level security;
alter table private.fam_owner_authorizations force row level security;
revoke all on table private.fam_owner_authorizations from public, anon, authenticated;
grant select, insert, update, delete on table private.fam_owner_authorizations to service_role;

comment on table private.fam_owner_authorizations is
  'Explicit allowlist for owner-only task intake. Provision the owner UUID out of band after review; no role or Auth settings are changed here.';

create table private.fam_owner_requests (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete restrict,
  idempotency_key uuid not null,
  scope text not null check (scope in ('FAM_CURRENT', 'FAM_RU')),
  request_text text not null check (char_length(pg_catalog.btrim(request_text)) between 10 and 4000),
  status text not null default 'triage_pending' check (status = 'triage_pending'),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  unique (owner_user_id, idempotency_key)
);

create index fam_owner_requests_pending_idx
  on private.fam_owner_requests (created_at)
  where status = 'triage_pending';

create table private.fam_owner_request_events (
  id bigint generated always as identity primary key,
  request_id uuid not null references private.fam_owner_requests(id) on delete restrict,
  event_type text not null check (event_type = 'received'),
  actor text not null check (actor = 'owner'),
  summary text not null check (summary = 'Поручение сохранено и ожидает разбора Боссом.'),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  unique (request_id, event_type)
);

alter table private.fam_owner_requests enable row level security;
alter table private.fam_owner_requests force row level security;
alter table private.fam_owner_request_events enable row level security;
alter table private.fam_owner_request_events force row level security;
revoke all on table private.fam_owner_requests from public, anon, authenticated;
revoke all on table private.fam_owner_request_events from public, anon, authenticated;
grant select on table private.fam_owner_requests, private.fam_owner_request_events to service_role;

comment on table private.fam_owner_requests is
  'Private owner requests. Text is inert, not executable, and not automatically sent to a model. A separate Boss triage consumer is required before execution.';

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
     or p_scope not in ('FAM_CURRENT', 'FAM_RU')
     or p_request_text is null
     or pg_catalog.char_length(pg_catalog.btrim(p_request_text)) not between 10 and 4000 then
    raise exception 'owner request outside fixed intake contract' using errcode = '22023';
  end if;

  -- Bound volume while the Boss consumer is still a separate implementation.
  -- The lock makes duplicate/rate checks atomic for this single authorized user.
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

commit;
