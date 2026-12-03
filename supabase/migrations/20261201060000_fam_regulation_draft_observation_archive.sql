-- Privacy-minimized archive for the official federal draft-rulemaking catalog.
-- This is not a legal conclusion and never stores titles, text, or student data.
begin;

create table private.fam_legal_draft_observation_archive (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('FAM_CURRENT', 'FAM_RU')),
  revision text not null check (revision ~ '^[0-9a-fA-F]{40}$'),
  source_id text not null default 'regulation_draft_catalog' check (source_id = 'regulation_draft_catalog'),
  source_url text not null default 'https://regulation.gov.ru/api/npalist/?limit=100&sort=desc&fields=id,projectId,date,publishDate,status,stage,kind,department'
    check (source_url = 'https://regulation.gov.ru/api/npalist/?limit=100&sort=desc&fields=id,projectId,date,publishDate,status,stage,kind,department'),
  status text not null check (status in ('source_checked', 'change_detected', 'source_unavailable')),
  document_id text not null default '' check (document_id = '' or document_id ~ '^snapshot-[0-9a-f]{64}$'),
  document_sha256 text not null default '' check (document_sha256 = '' or document_sha256 ~ '^[0-9a-f]{64}$'),
  decision text not null default 'pending_human_review' check (decision = 'pending_human_review'),
  previous_record_id uuid references private.fam_legal_draft_observation_archive(id),
  previous_record_sha256 text not null default '' check (previous_record_sha256 = '' or previous_record_sha256 ~ '^[0-9a-f]{64}$'),
  record_sha256 text not null check (record_sha256 ~ '^[0-9a-f]{64}$'),
  checked_at timestamptz not null default clock_timestamp(),
  checked_day date not null default ((clock_timestamp() at time zone 'UTC')::date),
  check ((status = 'source_unavailable' and document_id = '' and document_sha256 = '') or
    (status in ('source_checked', 'change_detected') and document_id <> '' and document_sha256 <> '' and document_id = 'snapshot-' || document_sha256))
);

alter table private.fam_legal_draft_observation_archive enable row level security;
alter table private.fam_legal_draft_observation_archive force row level security;
revoke all on table private.fam_legal_draft_observation_archive from public, anon, authenticated, service_role;
grant usage on schema private to service_role;
grant select on private.fam_legal_draft_observation_archive to service_role;

create unique index fam_legal_draft_archive_daily_idx on private.fam_legal_draft_observation_archive
  (scope, revision, status, document_id, document_sha256, checked_day);
create unique index fam_legal_draft_archive_change_once_idx on private.fam_legal_draft_observation_archive
  (scope, document_id, document_sha256) where status = 'change_detected';

create function private.reject_fam_legal_draft_mutation()
returns trigger language plpgsql set search_path = '' as $function$
begin raise exception 'FAM legal draft archive is append-only' using errcode = '55000'; end;
$function$;
revoke all on function private.reject_fam_legal_draft_mutation() from public, anon, authenticated, service_role;
create trigger fam_legal_draft_archive_no_update_delete before update or delete
  on private.fam_legal_draft_observation_archive for each row execute function private.reject_fam_legal_draft_mutation();

create function public.get_fam_legal_draft_baseline(p_scope text)
returns table(document_id text, document_sha256 text, checked_at timestamptz)
language plpgsql stable security definer set search_path = '' as $function$
begin
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role' then
    raise exception 'LEGAL draft baseline requires protected service role' using errcode = '42501';
  end if;
  if p_scope not in ('FAM_CURRENT', 'FAM_RU') then
    raise exception 'LEGAL draft scope is invalid' using errcode = '22023';
  end if;
  return query select a.document_id, a.document_sha256, a.checked_at
    from private.fam_legal_draft_observation_archive a where a.scope = p_scope
      and a.status in ('source_checked', 'change_detected')
    order by a.checked_at desc, a.id desc limit 1;
end;
$function$;
alter function public.get_fam_legal_draft_baseline(text) owner to postgres;
revoke all on function public.get_fam_legal_draft_baseline(text) from public, anon, authenticated;
grant execute on function public.get_fam_legal_draft_baseline(text) to service_role;

create function public.append_fam_legal_draft_observation(
  p_scope text, p_revision text, p_status text, p_document_id text default null, p_document_sha256 text default null
)
returns table(record_id uuid, inserted boolean, status text, decision text)
language plpgsql security definer set search_path = '' as $function$
declare
  v_doc_id text := coalesce(p_document_id, '');
  v_hash text := coalesce(p_document_sha256, '');
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_day date := (v_now at time zone 'UTC')::date;
  v_previous_id uuid;
  v_previous_hash text := '';
  v_record_hash text;
  v_id uuid;
begin
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role' then
    raise exception 'LEGAL draft archive requires protected service role' using errcode = '42501';
  end if;
  if p_scope not in ('FAM_CURRENT', 'FAM_RU') or p_revision !~ '^[0-9a-fA-F]{40}$'
     or p_status not in ('source_checked', 'change_detected', 'source_unavailable')
     or v_doc_id !~ '^($|snapshot-[a-f0-9]{64})$'
     or v_hash !~ '^($|[a-f0-9]{64})$'
     or ((p_status = 'source_unavailable') and (v_doc_id <> '' or v_hash <> ''))
     or ((p_status in ('source_checked', 'change_detected')) and (v_doc_id <> ('snapshot-' || v_hash) or length(v_hash) <> 64)) then
    raise exception 'LEGAL draft observation outside fixed contract' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('draft:' || p_scope, 781943));
  select a.id, a.record_sha256 into v_previous_id, v_previous_hash
    from private.fam_legal_draft_observation_archive a where a.scope = p_scope
    order by a.checked_at desc, a.id desc limit 1;
  v_previous_hash := coalesce(v_previous_hash, '');
  v_record_hash := encode(extensions.digest(convert_to(jsonb_build_object(
    'scope', p_scope, 'revision', p_revision, 'source_id', 'regulation_draft_catalog',
    'source_url', 'https://regulation.gov.ru/api/npalist/?limit=100&sort=desc&fields=id,projectId,date,publishDate,status,stage,kind,department',
    'status', p_status, 'document_id', v_doc_id, 'document_sha256', v_hash,
    'decision', 'pending_human_review', 'previous_record_id', v_previous_id,
    'previous_record_sha256', v_previous_hash,
    'checked_at', pg_catalog.to_char(v_now at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), 'checked_day', v_day
  )::text, 'UTF8'), 'sha256'), 'hex');
  insert into private.fam_legal_draft_observation_archive as a (
    scope, revision, status, document_id, document_sha256, decision,
    previous_record_id, previous_record_sha256, record_sha256, checked_at, checked_day
  ) values (p_scope, p_revision, p_status, v_doc_id, v_hash, 'pending_human_review',
    v_previous_id, v_previous_hash, v_record_hash, v_now, v_day)
  on conflict do nothing returning a.id into v_id;
  if v_id is not null then return query select v_id, true, p_status, 'pending_human_review'::text; return; end if;
  select a.id into v_id from private.fam_legal_draft_observation_archive a
    where (a.scope = p_scope and a.revision = p_revision and a.status = p_status
      and a.document_id = v_doc_id and a.document_sha256 = v_hash and a.checked_day = v_day)
      or (p_status = 'change_detected' and a.scope = p_scope and a.status = 'change_detected'
        and a.document_id = v_doc_id and a.document_sha256 = v_hash)
    order by a.checked_at desc limit 1;
  if v_id is null then raise exception 'LEGAL draft idempotency lookup failed' using errcode = '40001'; end if;
  return query select v_id, false, p_status, 'pending_human_review'::text;
end;
$function$;
alter function public.append_fam_legal_draft_observation(text, text, text, text, text) owner to postgres;
revoke all on function public.append_fam_legal_draft_observation(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.append_fam_legal_draft_observation(text, text, text, text, text) to service_role;

create function public.get_fam_legal_draft_summary()
returns table(scope text, latest_checked_at timestamptz, latest_status text, pending_changes bigint)
language sql stable security invoker set search_path = '' as $function$
  with scopes(scope) as (values ('FAM_CURRENT'::text), ('FAM_RU'::text)),
  latest as (select distinct on (a.scope) a.scope, a.checked_at, a.status from private.fam_legal_draft_observation_archive a
    order by a.scope, a.checked_at desc, a.id desc),
  pending as (select a.scope, count(*)::bigint n from private.fam_legal_draft_observation_archive a
    where a.status = 'change_detected' and a.decision = 'pending_human_review' group by a.scope)
  select s.scope, l.checked_at, coalesce(l.status, 'not_assessed'), coalesce(p.n, 0::bigint)
    from scopes s left join latest l on l.scope = s.scope left join pending p on p.scope = s.scope order by s.scope;
$function$;
revoke all on function public.get_fam_legal_draft_summary() from public, anon, authenticated;
grant execute on function public.get_fam_legal_draft_summary() to service_role;

commit;
