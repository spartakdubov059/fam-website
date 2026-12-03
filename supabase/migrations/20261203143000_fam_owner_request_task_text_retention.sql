-- Remove the duplicate free-text copy from the Qwen task row after it no longer
-- needs to be retried. The private owner-request source remains unchanged.
begin;

create or replace function private.fam_scrub_terminal_owner_task_text()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  if new.source = 'owner_request'
     and new.task_type = 'coder_patch_request'
     and (
       new.status in ('awaiting_approval','blocked','completed','cancelled')
       or (new.status = 'failed' and new.attempt_count >= new.max_attempts)
     ) then
    new.description := 'Поручение завершено; текст удалён.';
  end if;
  return new;
end;
$function$;

revoke all on function private.fam_scrub_terminal_owner_task_text() from public, anon, authenticated;
grant execute on function private.fam_scrub_terminal_owner_task_text() to service_role;

drop trigger if exists fam_scrub_terminal_owner_task_text on private.fam_agent_tasks;
create trigger fam_scrub_terminal_owner_task_text
before update of status, attempt_count, source, task_type on private.fam_agent_tasks
for each row execute function private.fam_scrub_terminal_owner_task_text();

comment on function private.fam_scrub_terminal_owner_task_text() is
  'Clears the duplicate owner free-text copy from a Qwen task after completion, blocking, approval handoff, cancellation, or exhausted attempts. The source inbox row is retained.';

commit;
