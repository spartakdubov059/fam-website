begin;
do $test$
declare h jsonb;
begin
  h := public.get_fam_worker_execution_health();
  if h->>'state' is distinct from 'warming' then raise exception 'Missing initial grace period'; end if;
  if not public.record_fam_worker_execution('partial') or not public.record_fam_worker_execution('partial') then
    raise exception 'Worker outcome not saved';
  end if;
  h := public.get_fam_worker_execution_health();
  if h->>'state' <> 'partial' or (h->>'consecutive_failures')::integer <> 2 or
     (h->>'recent_failure')::boolean is not true then raise exception 'Partial health not visible'; end if;
  perform public.record_fam_worker_execution('ok');
  h := public.get_fam_worker_execution_health();
  if h->>'state' <> 'healthy' or (h->>'consecutive_failures')::integer <> 0 or
     (h->>'recent_failure')::boolean is not true then raise exception 'Recovery lost failure evidence'; end if;
  update private.fam_worker_execution_health set last_finished_at=now()-interval '21 minutes';
  if public.get_fam_worker_execution_health()->>'state' <> 'stale' then raise exception 'Stale worker accepted'; end if;
  begin
    perform public.record_fam_worker_execution('arbitrary');
    raise exception 'Invalid outcome accepted';
  exception when invalid_parameter_value then null;
  end;
  if has_function_privilege('authenticated','public.record_fam_worker_execution(text)','execute') or
     has_function_privilege('anon','public.get_fam_worker_execution_health()','execute') then
    raise exception 'Worker health RPC exposed';
  end if;
end;
$test$;
rollback;
\echo FAM_WORKER_EXECUTION_HEALTH_PASSED
