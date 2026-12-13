-- Add a bounded HTTPS source for the Ministry of Justice document catalog.
-- Archive only hashes and technical metadata; no titles, document text, or student data.
begin;

alter table private.fam_legal_evidence_archive
  drop constraint fam_legal_evidence_archive_source_id_check,
  drop constraint fam_legal_evidence_archive_source_url_check,
  drop constraint fam_legal_evidence_archive_document_id_check;

alter table private.fam_legal_evidence_archive
  add constraint fam_legal_evidence_archive_source_id_check check (source_id in (
    'official_portal_all', 'official_portal_president', 'official_portal_government',
    'official_portal_council_1', 'official_portal_council_2',
    'official_portal_federal_authorities', 'official_portal_court',
    'official_portal_international', 'minjust_document_catalog'
  )),
  add constraint fam_legal_evidence_archive_source_url_check check (
    char_length(source_url) <= 500 and (
      source_url ~ '^https://(publication\.pravo\.gov\.ru|pravo\.gov\.ru)(/[^?#]*)?$'
      or source_url = 'https://minjust.gov.ru/ru/documents/'
    )
  ),
  add constraint fam_legal_evidence_archive_document_id_check check (
    document_id = '' or document_id ~ '^[0-9]{10,20}$' or document_id ~ '^snapshot-[a-f0-9]{64}$'
  );

create or replace function public.append_fam_legal_evidence_observation(
  p_scope text,
  p_revision text,
  p_criterion_id text,
  p_source_id text,
  p_source_url text,
  p_status text,
  p_document_id text default null,
  p_document_sha256 text default null
)
returns table(record_id uuid, inserted boolean, status text, decision text)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_document_id text := coalesce(p_document_id, '');
  v_document_sha256 text := coalesce(p_document_sha256, '');
  v_checked_at timestamptz := pg_catalog.clock_timestamp();
  v_checked_day date := (v_checked_at at time zone 'UTC')::date;
  v_record_id uuid;
  v_previous_record_id uuid;
  v_previous_record_sha256 text := '';
  v_record_sha256 text;
begin
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role' then
    raise exception 'LEGAL archive requires the protected service role' using errcode = '42501';
  end if;
  if p_scope not in ('FAM_CURRENT', 'FAM_RU')
     or p_revision !~ '^[0-9a-fA-F]{40}$'
     or p_criterion_id not in (
       'official_source_review', 'scope_applicability_review',
       'student_data_minimization_review', 'access_control_review', 'qualified_counsel_review'
     )
     or p_source_id not in (
       'official_portal_all', 'official_portal_president', 'official_portal_government',
       'official_portal_council_1', 'official_portal_council_2',
       'official_portal_federal_authorities', 'official_portal_court', 'official_portal_international',
       'minjust_document_catalog'
     )
     or p_source_url is null
     or char_length(p_source_url) > 500
     or not ((p_source_id = 'minjust_document_catalog' and p_source_url = 'https://minjust.gov.ru/ru/documents/')
       or (p_source_id <> 'minjust_document_catalog' and p_source_url ~ '^https://(publication\.pravo\.gov\.ru|pravo\.gov\.ru)(/[^?#]*)?$'))
     or p_status not in ('source_checked', 'change_detected', 'source_unavailable')
     or (p_source_id = 'minjust_document_catalog' and v_document_id !~ '^(snapshot-[a-f0-9]{64})?$')
     or (p_source_id <> 'minjust_document_catalog' and v_document_id !~ '^([0-9]{10,20})?$')
     or v_document_sha256 !~ '^([0-9a-f]{64})?$'
     or ((p_status = 'source_unavailable') and (v_document_id <> '' or v_document_sha256 <> ''))
     or ((p_status in ('source_checked', 'change_detected')) and (v_document_id = '' or v_document_sha256 = ''))
     or (p_source_id = 'minjust_document_catalog' and p_status in ('source_checked', 'change_detected')
       and v_document_id <> 'snapshot-' || v_document_sha256) then
    raise exception 'LEGAL source observation is outside the fixed archive contract' using errcode = '22023';
  end if;

  -- Serialize each scope so concurrent observations form one verifiable chain.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_scope, 781943));

  select archive.id, archive.record_sha256
    into v_previous_record_id, v_previous_record_sha256
  from private.fam_legal_evidence_archive as archive
  where archive.scope = p_scope
  order by archive.checked_at desc, archive.id desc
  limit 1;
  v_previous_record_sha256 := coalesce(v_previous_record_sha256, '');
  v_record_sha256 := encode(extensions.digest(convert_to(
    jsonb_build_object(
      'scope', p_scope, 'revision', p_revision, 'criterion_id', p_criterion_id,
      'source_id', p_source_id, 'source_url', p_source_url, 'status', p_status,
      'document_id', v_document_id, 'document_sha256', v_document_sha256,
      'priority', 'unassessed', 'previous_record_id', v_previous_record_id,
      'previous_record_sha256', v_previous_record_sha256,
      'decision', 'pending_human_review',
      'checked_at', pg_catalog.to_char(v_checked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'checked_day', v_checked_day
    )::text, 'UTF8'), 'sha256'), 'hex');

  insert into private.fam_legal_evidence_archive as archive (
    scope, revision, criterion_id, source_id, source_url, status,
    document_id, document_sha256, priority, previous_record_id,
    previous_record_sha256, record_sha256, decision, checked_at, checked_day
  ) values (
    p_scope, p_revision, p_criterion_id, p_source_id, p_source_url, p_status,
    v_document_id, v_document_sha256, 'unassessed', v_previous_record_id,
    v_previous_record_sha256, v_record_sha256, 'pending_human_review', v_checked_at, v_checked_day
  )
  on conflict do nothing
  returning archive.id into v_record_id;

  if v_record_id is not null then
    return query select v_record_id, true, p_status, 'pending_human_review'::text;
    return;
  end if;

  select archive.id into v_record_id
  from private.fam_legal_evidence_archive as archive
  where (
      archive.scope = p_scope
      and archive.revision = p_revision
      and archive.criterion_id = p_criterion_id
      and archive.source_id = p_source_id
      and archive.status = p_status
      and archive.document_id = v_document_id
      and archive.document_sha256 = v_document_sha256
      and archive.checked_day = v_checked_day
    ) or (
      p_status = 'change_detected'
      and archive.scope = p_scope
      and archive.source_id = p_source_id
      and archive.document_id = v_document_id
      and archive.document_sha256 = v_document_sha256
      and archive.status = 'change_detected'
    )
  order by archive.checked_at desc
  limit 1;

  if v_record_id is null then
    raise exception 'LEGAL archive idempotency lookup failed' using errcode = '40001';
  end if;
  return query select v_record_id, false, p_status, 'pending_human_review'::text;
end;
$function$;

alter function public.append_fam_legal_evidence_observation(text, text, text, text, text, text, text, text)
  owner to postgres;

revoke all on function public.append_fam_legal_evidence_observation(text, text, text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.append_fam_legal_evidence_observation(text, text, text, text, text, text, text, text)
  to service_role;

create or replace function public.get_fam_legal_evidence_source_baseline(p_scope text)
returns table(source_url text, document_id text, document_sha256 text, checked_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if current_setting('request.jwt.claim.role', true) is distinct from 'service_role' then
    raise exception 'LEGAL baseline requires the protected service role' using errcode = '42501';
  end if;
  if p_scope not in ('FAM_CURRENT', 'FAM_RU') then
    raise exception 'LEGAL scope is outside the fixed archive contract' using errcode = '22023';
  end if;
  return query
    select archive.source_url, archive.document_id, archive.document_sha256, archive.checked_at
    from private.fam_legal_evidence_archive archive
    where archive.scope = p_scope
      and archive.source_id = 'minjust_document_catalog'
      and archive.document_sha256 <> ''
      and archive.status in ('source_checked', 'change_detected')
    order by archive.checked_at desc, archive.id desc
    limit 1;
end;
$function$;

alter function public.get_fam_legal_evidence_source_baseline(text) owner to postgres;
revoke all on function public.get_fam_legal_evidence_source_baseline(text) from public, anon, authenticated;
grant execute on function public.get_fam_legal_evidence_source_baseline(text) to service_role;

create or replace function public.get_fam_legal_evidence_summary()
returns table(scope text, latest_checked_at timestamptz, latest_status text, observations_30d bigint)
language sql
stable
security invoker
set search_path = ''
as $function$
  with scopes(scope) as (
    values ('FAM_CURRENT'::text), ('FAM_RU'::text)
  ), recent as (
    select a.scope, a.checked_at, a.status
    from private.fam_legal_evidence_archive as a
    where a.checked_at >= pg_catalog.now() - interval '30 days'
  ), latest as (
    select distinct on (r.scope) r.scope, r.checked_at, r.status
    from recent as r
    order by r.scope, r.checked_at desc, r.status
  ), counts as (
    select r.scope, pg_catalog.count(*)::bigint as observations
    from recent as r
    group by r.scope
  )
  select s.scope, l.checked_at,
    case when exists (
      select 1 from private.fam_legal_evidence_archive pending
      where pending.scope = s.scope and pending.status = 'change_detected'
        and pending.decision = 'pending_human_review'
    ) then 'change_detected' else coalesce(l.status, 'not_assessed') end,
    coalesce(c.observations, 0::bigint)
  from scopes as s
  left join latest as l on l.scope = s.scope
  left join counts as c on c.scope = s.scope
  order by s.scope;
$function$;

revoke all on function public.get_fam_legal_evidence_summary() from public, anon, authenticated;
grant execute on function public.get_fam_legal_evidence_summary() to service_role;

comment on function public.get_fam_legal_evidence_source_baseline(text) is
  'Returns one hash-only baseline for the fixed MinJust catalog source and requested product scope; no document titles or contents.';

commit;
