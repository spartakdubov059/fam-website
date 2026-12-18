#!/usr/bin/env bash
# Full logical backup/restore of the disposable synthetic CI database only.
set -euo pipefail
if [[ "${GITHUB_ACTIONS:-}" != true || "${FAM_DISPOSABLE_DB_TEST:-}" != 1 ||
      "${PGHOST:-}" != localhost || "${PGDATABASE:-}" != postgres ||
      "${PGUSER:-}" != postgres || ! "${FAM_POSTGRES_CONTAINER:-}" =~ ^[0-9a-f]{12,64}$ ||
      ! "${GITHUB_RUN_ID:-}" =~ ^[0-9]+$ || ! "${GITHUB_RUN_ATTEMPT:-}" =~ ^[0-9]+$ ]]; then
  echo "Disposable CI PostgreSQL required" >&2
  exit 1
fi
container="$FAM_POSTGRES_CONTAINER"
target="fam_restore_${GITHUB_RUN_ID}_${GITHUB_RUN_ATTEMPT}_$$"
archive="$(mktemp "${RUNNER_TEMP:?}/fam-synthetic-backup.XXXXXXXX")"
chmod 600 "$archive"
# Use the container's PostgreSQL 17 tools to match the server version.
docker exec "$container" pg_dump -U postgres -d postgres --format=custom > "$archive"
test -s "$archive"
docker exec "$container" createdb -U postgres "$target"
docker exec -i "$container" pg_restore -U postgres --exit-on-error -d "$target" < "$archive"

# Compare the data and security boundaries that matter for staff recovery.
# Never print rows or hashes. All rows in this CI service are synthetic.
snapshot_sql="
select jsonb_build_object(
  'requests', (select jsonb_agg(to_jsonb(t) order by t.id) from private.fam_owner_requests t),
  'triage', (select jsonb_agg(to_jsonb(t) order by t.request_id) from private.fam_owner_request_triage t),
  'events', (select jsonb_agg(to_jsonb(t) order by to_jsonb(t)::text) from private.fam_owner_request_triage_events t),
  'tasks', (select jsonb_agg(to_jsonb(t) order by t.id) from private.fam_agent_tasks t),
  'rls', (select jsonb_agg(jsonb_build_array(c.relname,c.relrowsecurity,c.relforcerowsecurity) order by c.relname)
          from pg_class c join pg_namespace n on n.oid=c.relnamespace
          where n.nspname='private' and c.relkind='r'),
  'grants', jsonb_build_array(
    has_function_privilege('authenticated','public.submit_fam_owner_request(uuid,text,text)','execute'),
    has_function_privilege('anon','public.submit_fam_owner_request(uuid,text,text)','execute'),
    has_function_privilege('service_role','public.claim_fam_owner_request_triage(text,integer,integer)','execute'),
    has_function_privilege('authenticated','public.claim_fam_owner_request_triage(text,integer,integer)','execute')
  )
)::text;"
source="$(docker exec "$container" psql -X -At -v ON_ERROR_STOP=1 -U postgres -d postgres -c "$snapshot_sql")"
restored="$(docker exec "$container" psql -X -At -v ON_ERROR_STOP=1 -U postgres -d "$target" -c "$snapshot_sql")"
[[ -n "$source" && "$source" == "$restored" ]] || { echo "Synthetic restore mismatch" >&2; exit 1; }
# Require actual fixtures so an empty database cannot pass.
docker exec "$container" psql -X -At -v ON_ERROR_STOP=1 -U postgres -d "$target" -c \
  "select 1 / case when exists(select 1 from private.fam_owner_requests) and exists(select 1 from private.fam_owner_request_triage_events) then 1 else 0 end" >/dev/null
echo "FAM_SYNTHETIC_BACKUP_RESTORE_PASSED"
# The CI service and runner are ephemeral. No production connection is supported.
