#!/usr/bin/env bash
# The linked rehearsal verifies the entire school catalog. Other synthetic
# tests intentionally leave catalog rows, so use a separate disposable YDB.
set -euo pipefail
cd "$(dirname "$0")/../.."
case "${CONTAINER_ENGINE:-docker}" in
  docker) engine=(docker) ;;
  podman)
    : "${FAM_RU_PODMAN_CONNECTION:?Set the name of a running Podman connection}"
    engine=(podman --connection "$FAM_RU_PODMAN_CONNECTION")
    if [[ "${FAM_RU_PODMAN_ROSETTA:-0}" == 1 ]]; then
      export CONTAINERS_CONF="$PWD/ru-migration/compat/local-staging/podman-rosetta.conf"
    fi
    ;;
  *) echo 'Only docker and podman are supported' >&2; exit 1 ;;
esac
# Alternate ports are supported only by the sequential catalog rehearsal.
export FAM_RU_SYNTHETIC_SOURCE_PORT="${FAM_RU_SYNTHETIC_SOURCE_PORT:-2236}"
export FAM_RU_SYNTHETIC_RESTORE_PORT="${FAM_RU_SYNTHETIC_RESTORE_PORT:-2237}"
# Refuse occupied ports before starting any disposable services. These ports
# are also used by the PostgreSQL and YDB integration clients below.
node --input-type=module -e '
  import {createServer} from "node:net";
  const source = process.env.FAM_RU_SYNTHETIC_SOURCE_PORT, restore = process.env.FAM_RU_SYNTHETIC_RESTORE_PORT;
  const sequential = process.env.FAM_RU_SYNTHETIC_SEQUENTIAL === "1";
  if ([source, restore].some(p => !/^[1-9][0-9]{3,4}$/.test(p) || +p < 1024 || +p > 65535)
      || source === restore || [source, restore].includes("55432")
      || (!sequential && (source !== "2236" || restore !== "2237")))
    throw Error("Distinct valid ports required; overrides require sequential mode");
  const ports = process.env.FAM_RU_SYNTHETIC_SOURCE_ONLY === "1" ? [+source, 55432] : [+source, +restore, 55432];
  for (const port of ports) {
    const server = createServer();
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", resolve);
      });
      await new Promise(resolve => server.close(resolve));
    } catch (error) {
      console.error("Synthetic migration port unavailable: " + port);
      process.exitCode = 1;
      break;
    }
  }'

name="famru-linked-ydb-$$"
restore_name="famru-restore-ydb-$$"
restore_created=0
image='mirror.gcr.io/ydbplatform/local-ydb@sha256:9e46fd45875551a75bcf34d0bb9ca0baa1d8763a4ccf2070af45f4467c4b7402'
if [[ "${GITHUB_ACTIONS:-false}" != true ]]; then
  image='ydbplatform/local-ydb@sha256:9e46fd45875551a75bcf34d0bb9ca0baa1d8763a4ccf2070af45f4467c4b7402'
fi
created=0
rehearsal_pid=''
FAM_RU_SYNTHETIC_SEQUENTIAL_DIR=''
cleanup() {
  if [[ -n "$rehearsal_pid" ]] && kill -0 "$rehearsal_pid" 2>/dev/null; then
    kill -TERM "$rehearsal_pid" 2>/dev/null || true
    wait "$rehearsal_pid" 2>/dev/null || true
  fi
  if [[ -n "$FAM_RU_SYNTHETIC_SEQUENTIAL_DIR" ]]; then
    rm -f "$FAM_RU_SYNTHETIC_SEQUENTIAL_DIR/source-ready" "$FAM_RU_SYNTHETIC_SEQUENTIAL_DIR/restore-ready"
    rmdir "$FAM_RU_SYNTHETIC_SEQUENTIAL_DIR" 2>/dev/null || true
  fi
  if [[ "$created" == 1 ]]; then "${engine[@]}" rm -f "$name" >/dev/null 2>&1 || true; fi
  if [[ "$restore_created" == 1 ]]; then "${engine[@]}" rm -f "$restore_name" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"${engine[@]}" run -d --name "$name" --hostname localhost --platform linux/amd64 -p "127.0.0.1:$FAM_RU_SYNTHETIC_SOURCE_PORT:2136" \
  -e GRPC_PORT=2136 -e YDB_GRPC_ENABLE_TLS=false -e YDB_USE_IN_MEMORY_PDISKS=true "$image" >/dev/null
created=1
for ((i=1;i<=120;i++)); do
  if "${engine[@]}" exec "$name" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s 'CREATE TABLE famru_linked_ready (id Uint64 NOT NULL, PRIMARY KEY (id));' >/dev/null 2>&1; then break; fi
  # A crashed database cannot become ready by waiting for the SQL probe.
  if [[ $("${engine[@]}" inspect --format '{{.State.Running}}' "$name" 2>/dev/null || true) != true ]]; then
    echo 'Isolated YDB stopped before becoming ready' >&2
    "${engine[@]}" logs --tail 30 "$name" >&2 || true
    exit 1
  fi
  if ((i==120)); then echo 'Isolated YDB did not become ready' >&2; exit 1; fi
  sleep 2
done
"${engine[@]}" exec "$name" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s 'DROP TABLE famru_linked_ready;' >/dev/null
for schema in ru-migration/app/backend/schema/[0-9][0-9]_*.yql \
  ru-migration/compat/synthetic-migration-checkpoint-schema.yql ru-migration/compat/legacy-account-link-schema.yql \
  ru-migration/compat/legacy-agent-event-archive.yql ru-migration/compat/synthetic-rollback-journal.yql; do
  "${engine[@]}" exec "$name" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s "$(cat "$schema")" >/dev/null
done
start_restore() {
"${engine[@]}" run -d --name "$restore_name" --hostname localhost --platform linux/amd64 -p "127.0.0.1:$FAM_RU_SYNTHETIC_RESTORE_PORT:2136" \
  -e GRPC_PORT=2136 -e YDB_GRPC_ENABLE_TLS=false -e YDB_USE_IN_MEMORY_PDISKS=true "$image" >/dev/null
restore_created=1
for ((i=1;i<=120;i++)); do
  if "${engine[@]}" exec "$restore_name" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s 'CREATE TABLE famru_restore_ready (id Uint64 NOT NULL, PRIMARY KEY (id));' >/dev/null 2>&1; then break; fi
  # A crashed database cannot become ready by waiting for the SQL probe.
  if [[ $("${engine[@]}" inspect --format '{{.State.Running}}' "$restore_name" 2>/dev/null || true) != true ]]; then
    echo 'Isolated YDB stopped before becoming ready' >&2
    "${engine[@]}" logs --tail 30 "$restore_name" >&2 || true
    exit 1
  fi
  if ((i==120)); then echo 'Isolated YDB did not become ready' >&2; exit 1; fi
  sleep 2
done
"${engine[@]}" exec "$restore_name" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s 'DROP TABLE famru_restore_ready;' >/dev/null
for schema in ru-migration/app/backend/schema/[0-9][0-9]_*.yql \
  ru-migration/compat/synthetic-migration-checkpoint-schema.yql ru-migration/compat/legacy-account-link-schema.yql \
  ru-migration/compat/legacy-agent-event-archive.yql ru-migration/compat/synthetic-rollback-journal.yql; do
  "${engine[@]}" exec "$restore_name" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s "$(cat "$schema")" >/dev/null
done
}
if [[ "${FAM_RU_SYNTHETIC_SEQUENTIAL:-0}" == 1 ]]; then
  [[ "${FAM_RU_SYNTHETIC_SOURCE_ONLY:-0}" != 1 ]] || { echo 'Choose one rehearsal mode' >&2; exit 1; }
  export FAM_RU_SYNTHETIC_SEQUENTIAL_DIR
  FAM_RU_SYNTHETIC_SEQUENTIAL_DIR=$(mktemp -d)
  FAM_RU_SYNTHETIC_LINKED_YDB=1 FAM_RU_SYNTHETIC_YDB_ENDPOINT="grpc://127.0.0.1:$FAM_RU_SYNTHETIC_SOURCE_PORT/local" \
    FAM_RU_SYNTHETIC_RESTORE_ENDPOINT="grpc://127.0.0.1:$FAM_RU_SYNTHETIC_RESTORE_PORT/local" \
    bash ru-migration/compat/run-synthetic-postgres.sh &
  rehearsal_pid=$!
  for ((i=1;i<=600;i++)); do
    [[ ! -f "$FAM_RU_SYNTHETIC_SEQUENTIAL_DIR/source-ready" ]] || break
    kill -0 "$rehearsal_pid" 2>/dev/null || { wait "$rehearsal_pid"; exit 1; }
    if ((i==600)); then echo 'Source rehearsal timed out' >&2; exit 1; fi
    sleep 1
  done
  # Only stop the container created by this invocation.
  "${engine[@]}" stop "$name" >/dev/null
  start_restore
  : > "$FAM_RU_SYNTHETIC_SEQUENTIAL_DIR/restore-ready"
  wait "$rehearsal_pid"
  rehearsal_pid=''
  # The source has stopped. Run replay checks against the independently restored
  # synthetic target so two YDB instances never need to run at once.
  replay_endpoint="grpc://127.0.0.1:$FAM_RU_SYNTHETIC_RESTORE_PORT/local"
else
  if [[ "${FAM_RU_SYNTHETIC_SOURCE_ONLY:-0}" != 1 ]]; then start_restore; fi
  replay_endpoint=grpc://127.0.0.1:2236/local
FAM_RU_SYNTHETIC_LINKED_YDB=1 FAM_RU_SYNTHETIC_YDB_ENDPOINT=grpc://127.0.0.1:2236/local \
  FAM_RU_SYNTHETIC_RESTORE_ENDPOINT=grpc://127.0.0.1:2237/local \
  bash ru-migration/compat/run-synthetic-postgres.sh
fi
# Listing replay requires the independently restored target.
if [[ "${FAM_RU_SYNTHETIC_SOURCE_ONLY:-0}" != 1 ]]; then
  FAM_RU_SYNTHETIC_RESTORE_ENDPOINT="grpc://127.0.0.1:$FAM_RU_SYNTHETIC_RESTORE_PORT/local" FAM_RU_SYNTHETIC_LISTING_TEST=1 node ru-migration/compat/integration-listing-idempotency-ydb.mjs
fi

FAM_RU_SYNTHETIC_AVATAR_REPLAY=1 FAM_RU_SYNTHETIC_YDB_ENDPOINT="$replay_endpoint" \
  node ru-migration/compat/integration-synthetic-avatar-replay-ydb.mjs
FAM_RU_SYNTHETIC_PROFILE_REVISION=1 FAM_RU_SYNTHETIC_YDB_ENDPOINT="$replay_endpoint" \
  node ru-migration/compat/integration-synthetic-profile-revision-ydb.mjs
FAM_RU_SYNTHETIC_OWN_LISTING_STATUS=1 FAM_RU_SYNTHETIC_YDB_ENDPOINT="$replay_endpoint" \
  node ru-migration/compat/integration-synthetic-own-listing-status-ydb.mjs
FAM_RU_SYNTHETIC_MESSAGE_THREAD=1 FAM_RU_SYNTHETIC_YDB_ENDPOINT="$replay_endpoint" \
  node ru-migration/compat/integration-synthetic-message-thread-ydb.mjs
FAM_RU_SYNTHETIC_IDEA_FOLDER=1 FAM_RU_SYNTHETIC_YDB_ENDPOINT="$replay_endpoint" \
  node ru-migration/compat/integration-synthetic-idea-folder-ydb.mjs
