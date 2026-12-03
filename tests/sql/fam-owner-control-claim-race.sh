#!/usr/bin/env bash
set -euo pipefail

export PGPASSWORD="${PGPASSWORD:-postgres}"
PG_ARGS=(-h "${PGHOST:-127.0.0.1}" -U "${PGUSER:-postgres}" -d "${PGDATABASE:-fam_owner_test}" -v ON_ERROR_STOP=1 -Atq)
OWNER_ID="11111111-1111-4111-8111-111111111111"
TMP_DIR="$(mktemp -d "${RUNNER_TEMP:-/tmp}/fam-owner-race.XXXXXX")"
PAUSE_PID=""
CLAIM_PID=""

cleanup() {
  if [[ -n "$PAUSE_PID" ]] && kill -0 "$PAUSE_PID" 2>/dev/null; then kill "$PAUSE_PID" 2>/dev/null || true; fi
  if [[ -n "$CLAIM_PID" ]] && kill -0 "$CLAIM_PID" 2>/dev/null; then kill "$CLAIM_PID" 2>/dev/null || true; fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

psql "${PG_ARGS[@]}" <<SQL >/dev/null
insert into auth.users(id) values ('$OWNER_ID') on conflict do nothing;
insert into private.fam_owner_authorizations(user_id, enabled)
values ('$OWNER_ID', true) on conflict (user_id) do update set enabled=true;
SQL

create_request() {
  local key="$1"
  psql "${PG_ARGS[@]}" <<SQL
set request.jwt.claim.sub = '$OWNER_ID';
set request.jwt.claim.role = 'authenticated';
set role authenticated;
select request_id
from public.submit_fam_owner_request('$key', 'FAM_CURRENT', 'Проверить синтетическую гонку очереди');
SQL
}

wait_until_sleeping() {
  local application_name="$1"
  local attempt active
  for attempt in $(seq 1 80); do
    active="$(psql "${PG_ARGS[@]}" -c "select exists (select 1 from pg_catalog.pg_stat_activity where application_name = '$application_name' and state = 'active' and query ilike '%pg_sleep%')")"
    if [[ "$active" == "t" ]]; then return 0; fi
    sleep 0.1
  done
  echo "test session $application_name did not reach its lock hold" >&2
  return 1
}

PAUSE_REQUEST_ID="$(create_request 'aaaaaaaa-0000-4000-8000-000000000001')"
[[ "$PAUSE_REQUEST_ID" =~ ^[0-9a-f-]{36}$ ]] || { echo "could not create synthetic pause request" >&2; exit 1; }
cat > "$TMP_DIR/pause-holds-row.sql" <<SQL
begin;
set local request.jwt.claim.sub = '$OWNER_ID';
set local request.jwt.claim.role = 'authenticated';
set local role authenticated;
select count(*) = 1 as pause_won from public.control_fam_owner_chat_request(
  '$PAUSE_REQUEST_ID', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 0, 'pause'
);
select pg_sleep(3);
commit;
SQL
PGAPPNAME=fam-owner-pause-race psql "${PG_ARGS[@]}" -f "$TMP_DIR/pause-holds-row.sql" >"$TMP_DIR/pause.log" 2>&1 &
PAUSE_PID=$!
wait_until_sleeping fam-owner-pause-race

CLAIMED_DURING_PAUSE="$(psql "${PG_ARGS[@]}" <<SQL
set request.jwt.claim.role = 'authenticated';
set role service_role;
select count(*)
from public.claim_fam_owner_request_triage('fam-agent-worker-v1', 3, 120)
where request_id = '$PAUSE_REQUEST_ID';
SQL
)"
[[ "$CLAIMED_DURING_PAUSE" == "0" ]] || { echo "Boss claimed a request while the owner's pause transaction held its row lock" >&2; exit 1; }
wait "$PAUSE_PID"
PAUSE_PID=""
grep -Fxq 't' "$TMP_DIR/pause.log"
PAUSE_STATE="$(psql "${PG_ARGS[@]}" -c "select status || ':' || paused::text || ':' || attempt_count::text from private.fam_owner_request_triage where request_id = '$PAUSE_REQUEST_ID'")"
[[ "$PAUSE_STATE" == "queued:true:0" ]] || { echo "pause-first race left unexpected state: $PAUSE_STATE" >&2; exit 1; }

CLAIM_REQUEST_ID="$(create_request 'aaaaaaaa-0000-4000-8000-000000000002')"
[[ "$CLAIM_REQUEST_ID" =~ ^[0-9a-f-]{36}$ ]] || { echo "could not create synthetic claim request" >&2; exit 1; }
cat > "$TMP_DIR/claim-holds-row.sql" <<SQL
begin;
set local request.jwt.claim.role = 'authenticated';
set local role service_role;
select count(*) = 1 as claim_won
from public.claim_fam_owner_request_triage('fam-agent-worker-v1', 3, 120)
where request_id = '$CLAIM_REQUEST_ID';
select pg_sleep(3);
commit;
SQL
PGAPPNAME=fam-owner-claim-race psql "${PG_ARGS[@]}" -f "$TMP_DIR/claim-holds-row.sql" >"$TMP_DIR/claim.log" 2>&1 &
CLAIM_PID=$!
wait_until_sleeping fam-owner-claim-race

PAUSE_AFTER_CLAIM="$(psql "${PG_ARGS[@]}" <<SQL
set request.jwt.claim.sub = '$OWNER_ID';
set request.jwt.claim.role = 'authenticated';
set role authenticated;
select count(*)
from public.control_fam_owner_chat_request(
  '$CLAIM_REQUEST_ID', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 0, 'pause'
);
SQL
)"
[[ "$PAUSE_AFTER_CLAIM" == "0" ]] || { echo "owner changed a request after Boss already claimed it" >&2; exit 1; }
wait "$CLAIM_PID"
CLAIM_PID=""
grep -Fxq 't' "$TMP_DIR/claim.log"
CLAIM_STATE="$(psql "${PG_ARGS[@]}" -c "select status || ':' || paused::text || ':' || attempt_count::text || ':' || claimed_by from private.fam_owner_request_triage where request_id = '$CLAIM_REQUEST_ID'")"
[[ "$CLAIM_STATE" == "claimed:false:1:fam-agent-worker-v1" ]] || { echo "claim-first race left unexpected state: $CLAIM_STATE" >&2; exit 1; }

echo "FAM_OWNER_CONTROL_CLAIM_RACE_PASSED"
