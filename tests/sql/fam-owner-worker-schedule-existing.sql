-- Model an already-active production schedule with equivalent formatting and no explicit timeout.
-- The migration must preserve it and avoid replacing an existing working job.
update cron.job
set command = $job$
select net.http_post(
  url := 'https://tfacqpljrvfpcrhdovbu.supabase.co/functions/v1/fam-agent-worker',
  headers := jsonb_build_object(
    'Content-Type', 'application/json',
    'x-fam-agent-token',
    (select decrypted_secret from vault.decrypted_secrets where name = 'fam_agent_worker_token')
  ),
  body := '{"limit":3}'::jsonb
);
$job$
where jobname = 'fam-agent-worker-every-5-minutes';
