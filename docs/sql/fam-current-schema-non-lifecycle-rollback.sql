-- Disposable rehearsal rollback for the non-lifecycle migrations pinned by
-- tests/fixtures/fam-forward-migration-plan-2026-12-01.json.
-- Run only after all pinned migrations have been applied. This is not a
-- production rollback command.
--
-- The LEGAL archive is append-only. Refuse to remove its table if any record
-- exists so an operator cannot silently erase evidence during rollback.
do $rollback_guard$
begin
  if pg_catalog.to_regclass('private.fam_legal_evidence_archive') is not null
     and exists (select 1 from private.fam_legal_evidence_archive limit 1) then
    raise exception 'FAM legal evidence archive contains records; preserve it before rollback';
  end if;
  if pg_catalog.to_regclass('private.fam_legal_draft_observation_archive') is not null
     and exists (select 1 from private.fam_legal_draft_observation_archive limit 1) then
    raise exception 'FAM legal draft observation archive contains records; preserve it before rollback';
  end if;
end;
$rollback_guard$;

drop trigger if exists fam_staff_capacity_reservation on private.fam_agent_tasks;
drop function if exists private.reserve_fam_staff_capacity();
drop index if exists private.fam_staff_coder_signature_unique;
drop index if exists private.fam_staff_capacity_slot_unique;
alter table private.fam_agent_tasks drop constraint if exists fam_staff_capacity_slot_state;
alter table private.fam_agent_tasks drop column if exists integration_slot;

drop function if exists public.get_fam_legal_draft_summary();
drop function if exists public.append_fam_legal_draft_observation(text, text, text, text, text);
drop function if exists public.get_fam_legal_draft_baseline(text);
drop trigger if exists fam_legal_draft_archive_no_update_delete
  on private.fam_legal_draft_observation_archive;
drop function if exists private.reject_fam_legal_draft_mutation();
drop table if exists private.fam_legal_draft_observation_archive;

drop function if exists public.get_fam_legal_evidence_summary();
drop function if exists public.get_fam_legal_evidence_source_baseline(text);
drop function if exists public.append_fam_legal_evidence_observation(
  text, text, text, text, text, text, text, text
);
drop trigger if exists fam_legal_evidence_archive_no_update_delete
  on private.fam_legal_evidence_archive;
drop function if exists private.reject_fam_legal_evidence_mutation();
drop table if exists private.fam_legal_evidence_archive;

drop function if exists public.get_fam_moderation_aggregate_summary();
drop function if exists public.get_fam_development_advisor_snapshots(integer);

