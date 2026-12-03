-- Ensure the bounded Supabase worker is invoked by pg_cron.
-- The worker validates the Vault token itself and only handles allowlisted tasks.
-- Applying this migration does not enable owner intake; the owner allowlist remains separate.

begin;

do $migration$
declare
  v_job record;
  v_existing_count integer;
  -- Existing installations may use equivalent formatting or omit an explicit
  -- timeout. Preserve such a known-good active job instead of replacing it.
  v_expected_command text := $job$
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
      timeout_milliseconds := 30000
    );
  $job$;
begin
  if not exists (
    select 1
    from vault.decrypted_secrets
    where name = 'fam_agent_worker_token'
      and coalesce(decrypted_secret, '') <> ''
  ) then
    raise exception 'Required Vault secret fam_agent_worker_token is missing.';
  end if;

  select count(*) into v_existing_count
  from cron.job
  where jobname = 'fam-agent-worker-every-5-minutes';

  if v_existing_count > 1 then
    raise exception 'Duplicate fam-agent-worker-every-5-minutes jobs require manual review.';
  elsif v_existing_count = 1 then
    select schedule, command, active into v_job
    from cron.job
    where jobname = 'fam-agent-worker-every-5-minutes';

    if v_job.schedule <> '*/5 * * * *'
       or v_job.active is distinct from true
       or position('https://tfacqpljrvfpcrhdovbu.supabase.co/functions/v1/fam-agent-worker' in v_job.command) = 0
       or position('vault.decrypted_secrets' in v_job.command) = 0
       or position('fam_agent_worker_token' in v_job.command) = 0
       or position('x-fam-agent-token' in v_job.command) = 0
       or position('"limit":3' in v_job.command) = 0 then
      raise exception 'Existing fam-agent-worker schedule differs from the safe contract; manual review required.';
    end if;
  else
    perform cron.schedule(
      'fam-agent-worker-every-5-minutes',
      '*/5 * * * *',
      v_expected_command
    );
  end if;
end;
$migration$;

commit;
