#!/usr/bin/env bash
# Disposable YDB only. Requires a running Docker or Podman connection and free port 2136.
set -euo pipefail
cd "$(dirname "$0")/../.."
engine=("${CONTAINER_ENGINE:-docker}")
if [[ "${CONTAINER_ENGINE:-docker}" == podman && -n "${FAM_RU_PODMAN_CONNECTION:-}" ]]; then
  engine+=(--connection "$FAM_RU_PODMAN_CONNECTION")
fi
name="famru-agent-archive-$$"
created=0
cleanup() { if [[ "$created" == 1 ]]; then "${engine[@]}" rm -f "$name" >/dev/null 2>&1 || true; fi; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"${engine[@]}" run -d --name "$name" --hostname localhost --platform linux/amd64 -p 127.0.0.1:2136:2136 \
  -e GRPC_PORT=2136 -e YDB_GRPC_ENABLE_TLS=false -e YDB_USE_IN_MEMORY_PDISKS=true \
  ydbplatform/local-ydb@sha256:9e46fd45875551a75bcf34d0bb9ca0baa1d8763a4ccf2070af45f4467c4b7402 >/dev/null
created=1
for ((i=1;i<=120;i++)); do
  if "${engine[@]}" exec "$name" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s 'SELECT 1;' >/dev/null 2>&1; then break; fi
  if (( i == 120 )); then echo 'YDB did not become ready' >&2; exit 1; fi
  sleep 2
done
for schema in ru-migration/app/backend/schema/32_fam_agent_task_queue.yql ru-migration/compat/legacy-agent-event-archive.yql; do
  for ((i=1;i<=60;i++)); do
    if "${engine[@]}" exec "$name" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s "$(cat "$schema")" > /dev/null 2>&1; then break; fi
    # Retry only while no table from this schema has been created.
    table=fam_agent_tasks
    if [[ "$schema" == *legacy-agent-event-archive* ]]; then table=fam_legacy_agent_event_archive; fi
    if "${engine[@]}" exec "$name" /ydb -e grpc://localhost:2136 -d /local --no-discovery scheme describe "/local/$table" >/dev/null 2>&1 || (( i == 60 )); then
      echo "Schema creation failed: $schema" >&2; exit 1
    fi
    sleep 2
  done
done
node ru-migration/compat/integration-agent-event-archive-ydb.mjs
