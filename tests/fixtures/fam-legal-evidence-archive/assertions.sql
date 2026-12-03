\set ON_ERROR_STOP on
do $$
declare
  v_enabled boolean;
  v_forced boolean;
begin
  select c.relrowsecurity, c.relforcerowsecurity into v_enabled, v_forced
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'private' and c.relname = 'fam_legal_evidence_archive';
  if v_enabled is distinct from true or v_forced is distinct from true then
    raise exception 'archive table must enforce RLS';
  end if;
  if not has_schema_privilege('authenticated', 'private', 'USAGE') then
    raise exception 'migration unexpectedly changed shared private schema grants';
  end if;
  if has_table_privilege('authenticated', 'private.fam_legal_evidence_archive', 'SELECT') or
     has_table_privilege('authenticated', 'private.fam_legal_evidence_archive', 'INSERT') then
    raise exception 'authenticated must not access legal archive';
  end if;
  if has_table_privilege('service_role', 'private.fam_legal_evidence_archive', 'INSERT') or
     has_table_privilege('service_role', 'private.fam_legal_evidence_archive', 'UPDATE') or
     has_table_privilege('service_role', 'private.fam_legal_evidence_archive', 'DELETE') or
     has_table_privilege('service_role', 'private.fam_legal_evidence_archive', 'TRUNCATE') then
    raise exception 'service_role must write through the validated RPC and cannot mutate or truncate directly';
  end if;
  if not has_function_privilege('service_role', 'public.append_fam_legal_evidence_observation(text,text,text,text,text,text,text,text)', 'EXECUTE') or
     has_function_privilege('authenticated', 'public.append_fam_legal_evidence_observation(text,text,text,text,text,text,text,text)', 'EXECUTE') then
    raise exception 'append RPC grants are incorrect';
  end if;
  if not has_function_privilege('service_role', 'public.get_fam_legal_evidence_summary()', 'EXECUTE') or
     has_function_privilege('anon', 'public.get_fam_legal_evidence_summary()', 'EXECUTE') then
    raise exception 'summary RPC grants are incorrect';
  end if;
  if not has_function_privilege('service_role', 'public.get_fam_legal_evidence_source_baseline(text)', 'EXECUTE') or
     has_function_privilege('authenticated', 'public.get_fam_legal_evidence_source_baseline(text)', 'EXECUTE') then
    raise exception 'source baseline RPC grants are incorrect';
  end if;
  if not exists (
    select 1 from pg_proc p
    where p.oid = 'public.append_fam_legal_evidence_observation(text,text,text,text,text,text,text,text)'::regprocedure
      and p.prosecdef
      and pg_catalog.pg_get_userbyid(p.proowner) = 'postgres'
  ) then
    raise exception 'append RPC must be owned by postgres and use SECURITY DEFINER';
  end if;
end $$;

begin;
set role service_role;
do $$
declare
  v_failed boolean := false;
begin
  begin
    perform * from public.append_fam_legal_evidence_observation(
      'FAM_CURRENT', repeat('a', 40), 'official_source_review', 'official_portal_government',
      'https://publication.pravo.gov.ru', 'source_unavailable', null, null);
  exception when insufficient_privilege then
    v_failed := true;
  end;
  if not v_failed then raise exception 'append RPC accepted a call without a service_role JWT claim'; end if;
end $$;
select set_config('request.jwt.claim.role', 'service_role', true);
do $$
declare
  v_first record;
  v_second record;
  v_summary record;
  v_second_scope record;
  v_ru record;
  v_chain_ok boolean;
  v_failed boolean := false;
  v_baseline record;
begin
  select * into v_first from public.append_fam_legal_evidence_observation(
    'FAM_CURRENT', repeat('a', 40), 'official_source_review', 'official_portal_government',
    'https://publication.pravo.gov.ru/document/0001202611270001', 'change_detected',
    '0001202611270001', repeat('b', 64));
  if v_first.inserted is distinct from true or v_first.decision <> 'pending_human_review' then
    raise exception 'first observation was not stored as pending human review';
  end if;
  if not exists (
    select 1 from private.fam_legal_evidence_archive a
    where a.id = v_first.record_id and a.priority = 'unassessed'
      and a.previous_record_id is null and a.previous_record_sha256 = ''
      and a.record_sha256 = encode(extensions.digest(convert_to(jsonb_build_object(
        'scope', a.scope, 'revision', a.revision, 'criterion_id', a.criterion_id,
        'source_id', a.source_id, 'source_url', a.source_url, 'status', a.status,
        'document_id', a.document_id, 'document_sha256', a.document_sha256,
        'priority', a.priority, 'previous_record_id', a.previous_record_id,
        'previous_record_sha256', a.previous_record_sha256, 'decision', a.decision,
        'checked_at', to_char(a.checked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'checked_day', a.checked_day
      )::text, 'UTF8'), 'sha256'), 'hex')
  ) then raise exception 'first archive record hash/priority contract failed'; end if;

  select * into v_second from public.append_fam_legal_evidence_observation(
    'FAM_CURRENT', repeat('a', 40), 'official_source_review', 'official_portal_government',
    'https://publication.pravo.gov.ru/document/0001202611270001', 'change_detected',
    '0001202611270001', repeat('b', 64));
  if v_second.inserted is distinct from false or v_second.record_id <> v_first.record_id then
    raise exception 'duplicate observation was not idempotent';
  end if;

  select * into v_second_scope from public.append_fam_legal_evidence_observation(
    'FAM_CURRENT', repeat('c', 40), 'access_control_review', 'official_portal_court',
    'https://pravo.gov.ru/document/0001202611270003', 'source_unavailable', null, null);
  select exists (
    select 1 from private.fam_legal_evidence_archive current_record
    join private.fam_legal_evidence_archive previous_record
      on previous_record.id = current_record.previous_record_id
    where current_record.id = v_second_scope.record_id
      and previous_record.id = v_first.record_id
      and current_record.previous_record_sha256 = previous_record.record_sha256
      and current_record.priority = 'unassessed'
      and current_record.record_sha256 = encode(extensions.digest(convert_to(jsonb_build_object(
        'scope', current_record.scope, 'revision', current_record.revision,
        'criterion_id', current_record.criterion_id, 'source_id', current_record.source_id,
        'source_url', current_record.source_url, 'status', current_record.status,
        'document_id', current_record.document_id, 'document_sha256', current_record.document_sha256,
        'priority', current_record.priority, 'previous_record_id', current_record.previous_record_id,
        'previous_record_sha256', current_record.previous_record_sha256,
        'decision', current_record.decision,
        'checked_at', to_char(current_record.checked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'checked_day', current_record.checked_day
      )::text, 'UTF8'), 'sha256'), 'hex')
  ) into v_chain_ok;
  if not v_chain_ok then raise exception 'archive chain link or hash verification failed'; end if;

  select * into v_ru from public.append_fam_legal_evidence_observation(
    'FAM_RU', repeat('d', 40), 'official_source_review', 'official_portal_government',
    'https://publication.pravo.gov.ru', 'source_unavailable', null, null);
  if not exists (
    select 1 from private.fam_legal_evidence_archive ru_record
    where ru_record.id = v_ru.record_id and ru_record.scope = 'FAM_RU'
      and ru_record.previous_record_id is null and ru_record.previous_record_sha256 = ''
      and ru_record.priority = 'unassessed'
      and ru_record.decision = 'pending_human_review'
  ) then raise exception 'FAM_RU archive chain was not isolated from FAM_CURRENT'; end if;

  select * into v_second from public.append_fam_legal_evidence_observation(
    'FAM_CURRENT', repeat('c', 40), 'official_source_review', 'official_portal_government',
    'https://publication.pravo.gov.ru/document/0001202611270001', 'change_detected',
    '0001202611270001', repeat('b', 64));
  if v_second.inserted is distinct from false or v_second.record_id <> v_first.record_id then
    raise exception 'same change was duplicated across a new code revision';
  end if;

  select * into v_summary from public.get_fam_legal_evidence_summary() where scope = 'FAM_CURRENT';
  if v_summary.latest_status <> 'change_detected' or v_summary.observations_30d <> 2 then
    raise exception 'summary did not preserve the pending synthetic change';
  end if;

  select * into v_baseline from public.get_fam_legal_evidence_source_baseline('FAM_CURRENT');
  if found then raise exception 'MinJust baseline unexpectedly exists before first catalog check'; end if;

  select * into v_first from public.append_fam_legal_evidence_observation(
    'FAM_CURRENT', repeat('f', 40), 'official_source_review', 'minjust_document_catalog',
    'https://minjust.gov.ru/ru/documents/', 'source_checked',
    'snapshot-' || repeat('1', 64), repeat('1', 64));
  select * into v_baseline from public.get_fam_legal_evidence_source_baseline('FAM_CURRENT');
  if v_baseline.document_sha256 <> repeat('1', 64) or v_baseline.source_url <> 'https://minjust.gov.ru/ru/documents/' then
    raise exception 'MinJust baseline was not isolated to its exact HTTPS source';
  end if;

  select * into v_first from public.append_fam_legal_evidence_observation(
    'FAM_CURRENT', repeat('1', 40), 'official_source_review', 'minjust_document_catalog',
    'https://minjust.gov.ru/ru/documents/', 'change_detected',
    'snapshot-' || repeat('2', 64), repeat('2', 64));
  if v_first.inserted is distinct from true or v_first.decision <> 'pending_human_review' then
    raise exception 'catalog change was not kept pending human review';
  end if;
  select * into v_second from public.append_fam_legal_evidence_observation(
    'FAM_CURRENT', repeat('2', 40), 'official_source_review', 'minjust_document_catalog',
    'https://minjust.gov.ru/ru/documents/', 'source_checked',
    'snapshot-' || repeat('2', 64), repeat('2', 64));
  select * into v_baseline from public.get_fam_legal_evidence_source_baseline('FAM_CURRENT');
  if v_baseline.document_sha256 <> repeat('2', 64) then
    raise exception 'latest non-empty source hash did not become the next baseline';
  end if;
  select * into v_summary from public.get_fam_legal_evidence_summary() where scope = 'FAM_CURRENT';
  if v_summary.latest_status <> 'change_detected' or v_summary.observations_30d <> 5 then
    raise exception 'pending catalog change was hidden by a later clean check';
  end if;
  select * into v_baseline from public.get_fam_legal_evidence_source_baseline('FAM_RU');
  if found then raise exception 'FAM_CURRENT baseline leaked into FAM_RU scope'; end if;

  if has_table_privilege('authenticated', 'private.fam_legal_draft_observation_archive', 'SELECT') or
     has_table_privilege('authenticated', 'private.fam_legal_draft_observation_archive', 'INSERT') or
     has_table_privilege('service_role', 'private.fam_legal_draft_observation_archive', 'INSERT') or
     has_function_privilege('authenticated', 'public.append_fam_legal_draft_observation(text,text,text,text,text)', 'EXECUTE') then
    raise exception 'draft-law archive permissions are too broad';
  end if;
  select * into v_first from public.append_fam_legal_draft_observation(
    'FAM_CURRENT', repeat('a', 40), 'source_checked', 'snapshot-' || repeat('a', 64), repeat('a', 64));
  if v_first.inserted is distinct from true or v_first.decision <> 'pending_human_review' then
    raise exception 'draft-law baseline was not safely stored';
  end if;
  select * into v_baseline from public.get_fam_legal_draft_baseline('FAM_CURRENT');
  if v_baseline.document_sha256 <> repeat('a', 64) then
    raise exception 'draft-law baseline was not returned';
  end if;
  select * into v_first from public.append_fam_legal_draft_observation(
    'FAM_CURRENT', repeat('b', 40), 'change_detected', 'snapshot-' || repeat('b', 64), repeat('b', 64));
  select * into v_second from public.append_fam_legal_draft_observation(
    'FAM_CURRENT', repeat('e', 40), 'change_detected', 'snapshot-' || repeat('b', 64), repeat('b', 64));
  if v_second.inserted is distinct from false then
    raise exception 'repeat draft-law change was not idempotent';
  end if;
  select * into v_second from public.append_fam_legal_draft_observation(
    'FAM_CURRENT', repeat('c', 40), 'source_checked', 'snapshot-' || repeat('b', 64), repeat('b', 64));
  select * into v_summary from public.get_fam_legal_draft_summary() where scope = 'FAM_CURRENT';
  if v_summary.latest_status <> 'source_checked' or v_summary.pending_changes <> 1 then
    raise exception 'pending draft-law change was not retained for human review';
  end if;
  select * into v_baseline from public.get_fam_legal_draft_baseline('FAM_RU');
  if found then raise exception 'FAM_CURRENT draft-law baseline leaked into FAM_RU'; end if;

  v_failed := false;
  begin
    perform * from public.append_fam_legal_draft_observation(
      'FAM_CURRENT', repeat('d', 40), 'source_checked', 'https://evil.example', repeat('d', 64));
  exception when sqlstate '22023' then v_failed := true;
  end;
  if not v_failed then raise exception 'invalid draft-law observation was accepted'; end if;

  begin
    perform * from public.append_fam_legal_evidence_observation(
      'FAM_CURRENT', repeat('a', 40), 'official_source_review', 'official_portal_government',
      'http://publication.pravo.gov.ru/document/0001202611270002', 'source_checked',
      '0001202611270002', repeat('c', 64));
  exception when sqlstate '22023' then v_failed := true;
  end;
  if not v_failed then raise exception 'non-HTTPS source URL was accepted'; end if;

end $$;
reset role;

set role service_role;
do $$
declare
  v_failed boolean := false;
begin
  begin
    insert into private.fam_legal_evidence_archive (
      scope, revision, criterion_id, source_id, source_url, status,
      document_id, document_sha256, record_sha256
    ) values (
      'FAM_CURRENT', repeat('e', 40), 'official_source_review', 'official_portal_government',
      'https://publication.pravo.gov.ru', 'source_unavailable', '', '', repeat('f', 64)
    );
  exception when insufficient_privilege then
    v_failed := true;
  end;
  if not v_failed then raise exception 'service_role direct archive insert was accepted'; end if;
end $$;
reset role;

do $$
declare
  v_failed boolean := false;
begin
  begin
    update private.fam_legal_evidence_archive set decision = 'confirmed';
  exception when sqlstate '55000' then v_failed := true;
  end;
  if not v_failed then raise exception 'archive row update was accepted'; end if;

  v_failed := false;
  begin
    delete from private.fam_legal_evidence_archive;
  exception when sqlstate '55000' then v_failed := true;
  end;
  if not v_failed then raise exception 'archive row deletion was accepted'; end if;
end $$;
rollback;
