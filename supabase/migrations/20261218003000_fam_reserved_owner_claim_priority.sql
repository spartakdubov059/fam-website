-- A wake-up reserved for an owner task must claim that task before an unrelated
-- audit. Preserve the ordinary priority order when there is no fresh reservation.
begin;
do $migration$
declare
  fn pg_catalog.regprocedure := pg_catalog.to_regprocedure('public.claim_fam_agent_coder_tasks(text,integer,integer)');
  definition text;
  anchor text := $anchor$order by case t.priority when 'urgent' then 0 when 'high' then 1 when 'normal' then 2 else 3 end,t.created_at$anchor$;
  replacement text := $replacement$order by case when t.source='owner_request' and exists (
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

-- Fence every mutation and claim to the current project. Owner tasks also
-- require a current, queued Boss link; an orphan must never reach inference.
do $migration$
declare
  fn pg_catalog.regprocedure := pg_catalog.to_regprocedure('public.claim_fam_agent_coder_tasks(text,integer,integer)');
  definition text;
  anchor text := $anchor$where t.agent_key='technical' and t.task_type='coder_patch_request' and t.approval_required=false$anchor$;
  replacement text := $replacement$where t.agent_key='technical' and t.task_type='coder_patch_request' and t.approval_required=false
      and private.is_fam_current_staff_task(t.id,t.payload)
      and (t.source <> 'owner_request' or exists (
        select 1 from private.fam_owner_request_triage r
        where r.agent_task_id=t.id and r.request_scope='FAM_CURRENT' and r.status='task_queued'
      ))$replacement$;
  active_anchor text := $anchor$where active.id<>t.id and active.agent_key='technical' and active.task_type='coder_patch_request'$anchor$;
begin
  definition := pg_catalog.pg_get_functiondef(fn);
  if definition is null or
     (pg_catalog.length(definition)-pg_catalog.length(pg_catalog.replace(definition,anchor,''))) <> 5*pg_catalog.length(anchor) or
     (pg_catalog.length(definition)-pg_catalog.length(pg_catalog.replace(definition,active_anchor,''))) <> pg_catalog.length(active_anchor)
  then raise exception 'Unexpected coder scope contract'; end if;
  definition := pg_catalog.replace(definition,anchor,replacement);
  definition := pg_catalog.replace(definition,active_anchor,active_anchor ||
    ' and private.is_fam_current_staff_task(active.id,active.payload)');
  execute definition;
end;
$migration$;
commit;
