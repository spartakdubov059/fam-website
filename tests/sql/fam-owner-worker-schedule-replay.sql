do $$
declare
  v_job cron.job%rowtype;
begin
  select * into v_job
  from cron.job
  where jobname = 'fam-agent-worker-every-5-minutes';

  if not found then raise exception 'Expected worker cron job was not created'; end if;
  if v_job.schedule <> '*/5 * * * *' then raise exception 'Worker cron interval is unexpected'; end if;
  if (select count(*) from cron.job where jobname = v_job.jobname) <> 1 then
    raise exception 'Worker cron job is duplicated';
  end if;
  if position('/functions/v1/fam-agent-worker' in v_job.command) = 0
     or position('fam_agent_worker_token' in v_job.command) = 0
     or position('x-fam-agent-token' in v_job.command) = 0 then
    raise exception 'Worker cron command is missing its fixed endpoint or Vault-backed auth';
  end if;
  if position('synthetic-only-test-token' in v_job.command) > 0 then
    raise exception 'Worker cron command must look up the token at invocation time';
  end if;
  if exists (
    select 1
    from fam_owner_worker_schedule_before as old
    where old.jobid = v_job.jobid
      and old.schedule is not distinct from v_job.schedule
      and old.command is not distinct from v_job.command
      and old.active is not distinct from v_job.active
  ) is false then
    raise exception 'Reapplying the worker migration changed the known-good active schedule';
  end if;
end
$$;
