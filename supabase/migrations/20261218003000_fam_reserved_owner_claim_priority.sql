-- A wake-up reserved for an owner task must claim that task before an unrelated
-- audit. Preserve the ordinary priority order when there is no fresh reservation.
begin;
do $migration$
declare
  fn pg_catalog.regprocedure := pg_catalog.to_regprocedure('public.claim_fam_agent_coder_tasks(text,integer,integer)');
  definition text;
  anchor text := $anchor$        order by case t.priority when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end,t.created_at$anchor$;
  replacement text := $replacement$        order by case when t.source='owner_request' and exists (
          select 1 from private.fam_owner_dispatch_reservations d
          join private.fam_owner_request_triage r on r.agent_task_id=d.task_id
          where d.task_id=t.id and d.last_reserved_at > pg_catalog.now()-interval '30 minutes'
            and r.status='task_queued' and r.request_scope='FAM_CURRENT'
        ) then 0 else 1 end,
        case t.priority when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end,t.created_at,t.id$replacement$;
begin
  if fn is null or exists (select 1 from pg_catalog.pg_proc where oid=fn and prosecdef)
     or pg_catalog.has_function_privilege('authenticated',fn,'EXECUTE')
     or pg_catalog.has_function_privilege('anon',fn,'EXECUTE') then
    raise exception 'Unexpected coder claim privileges';
  end if;
  definition := pg_catalog.pg_get_functiondef(fn);
  if pg_catalog.strpos(definition,anchor)=0 or
     pg_catalog.length(definition)-pg_catalog.length(pg_catalog.replace(definition,anchor,'')) <> pg_catalog.length(anchor) then
    raise exception 'Unexpected coder claim ordering';
  end if;
  execute pg_catalog.replace(definition,anchor,replacement);
end;
$migration$;
commit;
