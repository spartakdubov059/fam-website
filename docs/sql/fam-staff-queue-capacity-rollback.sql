-- Reverses only the staff capacity guard. Does not remove tasks or events.
begin;
lock table private.fam_agent_tasks in access exclusive mode;
drop trigger fam_staff_capacity_reservation on private.fam_agent_tasks;
drop function private.reserve_fam_staff_capacity();
drop index private.fam_staff_coder_signature_unique;
drop index private.fam_staff_capacity_slot_unique;
alter table private.fam_agent_tasks drop constraint fam_staff_capacity_slot_state;
alter table private.fam_agent_tasks drop column integration_slot;
commit;
