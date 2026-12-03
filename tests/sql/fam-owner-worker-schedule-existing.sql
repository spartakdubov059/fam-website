-- Preserve the exact currently deployed FAM worker contract in the disposable database.
update cron.job
set command = $job$
select net.http_post(
    url := 'https://tfacqpljrvfpcrhdovbu.supabase.co/functions/v1/fam-agent-worker',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-fam-agent-token',
      (select decrypted_secret
       from vault.decrypted_secrets
       where name = 'fam_agent_worker_token')
    ),
    body := '{"limit":3}'::jsonb,
    timeout_milliseconds := 10000
  ) as request_id;
$job$
where jobname = 'fam-agent-worker-every-5-minutes';

create temp table fam_owner_worker_schedule_before as
select jobid, schedule, command, active
from cron.job
where jobname = 'fam-agent-worker-every-5-minutes';
