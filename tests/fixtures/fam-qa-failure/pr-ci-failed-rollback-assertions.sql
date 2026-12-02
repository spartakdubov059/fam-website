do $$
declare task constant uuid := '00000000-0000-4000-8000-000000000012';
begin
  begin
    perform public.advance_fam_agent_coder_task(task,'fam-agent-qwen-coder-v1','pr_ci_failed',234);
    raise exception 'Rollback left the PR-CI stage enabled';
  exception when raise_exception then
    if sqlerrm = 'Rollback left the PR-CI stage enabled' then raise; end if;
    if sqlerrm <> 'invalid coder lifecycle stage' then raise; end if;
  end;
  begin
    perform public.advance_fam_agent_coder_task('00000000-0000-4000-8000-000000000015','fam-agent-qwen-coder-v1','pr_creation_failed');
    raise exception 'Rollback left the PR-creation failure stage enabled';
  exception when raise_exception then
    if sqlerrm = 'Rollback left the PR-creation failure stage enabled' then raise; end if;
    if sqlerrm <> 'invalid coder lifecycle stage' then raise; end if;
  end;
  if (select data from qa_rollback_task_snapshot) is distinct from
      (select coalesce(jsonb_agg(to_jsonb(t) order by t.id::text),'[]'::jsonb) from private.fam_agent_tasks t) then
    raise exception 'Rollback modified task state after lifecycle recovery';
  end if;
  if (select data from qa_rollback_event_snapshot) is distinct from
      (select coalesce(jsonb_agg(to_jsonb(e) order by e.created_at,e.id),'[]'::jsonb) from private.fam_agent_task_events e) then
    raise exception 'Rollback modified retained lifecycle event history';
  end if;
end $$;

select 'PASS: rollback preserves recovered task state and full event history' as result;
