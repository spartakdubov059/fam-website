-- Central reservation for ALL roles using the current private staff queue.
-- Queued work is retained; only claimed/in_progress work occupies a slot.
-- No data is deleted or task status changed by this migration.
begin;
lock table private.fam_agent_tasks in access exclusive mode;
alter table private.fam_agent_tasks add column integration_slot smallint;
do $$
begin
  if (select count(*) from private.fam_agent_tasks where status in ('claimed','in_progress')) > 3 then
    raise exception 'staff capacity migration requires existing active work to drain first';
  end if;
end $$;
with existing as (
  select id, row_number() over (order by id)::smallint as slot
  from private.fam_agent_tasks where status in ('claimed','in_progress')
)
update private.fam_agent_tasks t set integration_slot=e.slot from existing e where t.id=e.id;
alter table private.fam_agent_tasks add constraint fam_staff_capacity_slot_state
  check (case when status in ('claimed','in_progress')
    then integration_slot is not null and integration_slot between 1 and 3
    else integration_slot is null end);
create unique index fam_staff_capacity_slot_unique
  on private.fam_agent_tasks(integration_slot) where integration_slot is not null;
-- Exact known coder signature only; arbitrary task descriptions are not a deduplication key.
-- If pre-existing duplicate signatures exist, the transaction aborts rather than deleting work.
create unique index fam_staff_coder_signature_unique
  on private.fam_agent_tasks((payload->>'task_key'),(payload->>'event_code'),(payload->>'page_area'))
  where agent_key='technical' and task_type='coder_patch_request'
    and status in ('queued','claimed','in_progress')
    and payload->>'task_key' is not null and payload->>'event_code' is not null
    and payload->>'page_area' is not null;
create function private.reserve_fam_staff_capacity()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.status not in ('claimed','in_progress') then
    new.integration_slot := null;
    return new;
  end if;
  if tg_op='UPDATE' then
    if old.status in ('claimed','in_progress') then
      new.integration_slot := old.integration_slot;
      return new;
    end if;
  end if;
  -- Serialization reduces contention; the unique index + check constraint is
  -- the actual invariant even when a transaction uses a stale snapshot.
  perform pg_catalog.pg_advisory_xact_lock(194245, 3);
  select s.slot into new.integration_slot
    from pg_catalog.generate_series(1,3) as s(slot)
    where not exists (select 1 from private.fam_agent_tasks t where t.integration_slot=s.slot)
    order by s.slot limit 1;
  if new.integration_slot is null then
    raise exception using errcode='23514', message='fam_staff_capacity_exhausted';
  end if;
  return new;
end $$;
revoke all on function private.reserve_fam_staff_capacity() from public,anon,authenticated;
grant execute on function private.reserve_fam_staff_capacity() to service_role;
create trigger fam_staff_capacity_reservation
  before insert or update of status,integration_slot on private.fam_agent_tasks
  for each row execute function private.reserve_fam_staff_capacity();
commit;
