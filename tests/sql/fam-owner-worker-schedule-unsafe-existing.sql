-- This file runs only against the disposable PostgreSQL CI service.
-- The migration must reject an otherwise valid worker command with an extra statement.
update cron.job
set command = command || E'\nselect 1;'
where jobname = 'fam-agent-worker-every-5-minutes';
