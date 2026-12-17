#!/usr/bin/env bash
# Synthetic rows only, on the disposable CI PostgreSQL service.
set -euo pipefail
if [[ "${GITHUB_ACTIONS:-}" != true || "${FAM_DISPOSABLE_DB_TEST:-}" != 1 ||
      "${PGHOST:-}" != localhost || "${PGPORT:-}" != 5432 || "${PGDATABASE:-}" != postgres ]]; then
  echo 'Disposable CI database required' >&2
  exit 1
fi
query() { psql -X -v ON_ERROR_STOP=1 -Atq -c "$1"; }
query "insert into private.fam_agent_tasks(id,agent_key,task_type,title,description,status,source,approval_required,claimed_by,lease_expires_at,attempt_count,max_attempts)
values ('b2000000-0000-4000-8000-000000000001','quality','queue_health_check','Synthetic locked','Synthetic only','in_progress','system',false,'synthetic-worker',now()-interval '2 minutes',2,2),
       ('b2000000-0000-4000-8000-000000000002','quality','queue_health_check','Synthetic unlocked','Synthetic only','in_progress','system',false,'synthetic-worker',now()-interval '1 minute',2,2);" >/dev/null

# Hold a row lock in a separate connection. The advisory lock signals readiness.
query "begin; select id from private.fam_agent_tasks where id='b2000000-0000-4000-8000-000000000001' for update;
select pg_advisory_xact_lock(1907784412::bigint); select pg_sleep(15); rollback;" >/dev/null &
holder=$!
ready=false
for attempt in $(seq 1 50); do
  if [[ "$(query 'select pg_try_advisory_xact_lock(1907784412::bigint)')" == f ]]; then ready=true; break; fi
  if ! kill -0 "$holder" 2>/dev/null; then break; fi
  sleep 0.1
done
if [[ "$ready" != true ]]; then wait "$holder" || true; echo 'Lock holder failed to start' >&2; exit 1; fi
# A short statement timeout detects blocking instead of allowing an indefinite wait.
query "set statement_timeout='3s'; select count(*) from public.claim_fam_agent_tasks('synthetic-concurrent-worker',1,120);" >/dev/null
state="$(query "select string_agg(status,',' order by id) from private.fam_agent_tasks where id in ('b2000000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000002')")"
if [[ "$state" != in_progress,failed ]]; then wait "$holder" || true; echo 'Locked row was not skipped' >&2; exit 1; fi
wait "$holder"
query "select count(*) from public.claim_fam_agent_tasks('synthetic-concurrent-worker',1,120);" >/dev/null
state="$(query "select string_agg(status,',' order by id) from private.fam_agent_tasks where id in ('b2000000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000002')")"
events="$(query "select count(*) from private.fam_agent_task_events where task_id in ('b2000000-0000-4000-8000-000000000001','b2000000-0000-4000-8000-000000000002') and event_type='failed'")"
[[ "$state" == failed,failed && "$events" == 2 ]]
echo FAM_WORKER_RECOVERY_CONCURRENCY_PASSED
