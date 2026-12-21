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
# Refuse occupied ports before starting any disposable services. These ports
# are also used by the PostgreSQL and YDB integration clients below.
node --input-type=module -e '
  import {createServer} from "node:net";
  for (const port of [2236, 2237, 55432]) {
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
cleanup() {
  if [[ "$created" == 1 ]]; then "${engine[@]}" rm -f "$name" >/dev/null 2>&1 || true; fi
  if [[ "$restore_created" == 1 ]]; then "${engine[@]}" rm -f "$restore_name" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"${engine[@]}" run -d --name "$name" --hostname localhost --platform linux/amd64 -p 127.0.0.1:2236:2136 \
  -e GRPC_PORT=2136 -e YDB_GRPC_ENABLE_TLS=false -e YDB_USE_IN_MEMORY_PDISKS=true "$image" >/dev/null
created=1
for ((i=1;i<=120;i++)); do
  if "${engine[@]}" exec "$name" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s 'CREATE TABLE famru_linked_ready (id Uint64 NOT NULL, PRIMARY KEY (id));' >/dev/null 2>&1; then break; fi
  if ((i==120)); then echo 'Isolated YDB did not become ready' >&2; exit 1; fi
  sleep 2
done
"${engine[@]}" exec "$name" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s 'DROP TABLE famru_linked_ready;' >/dev/null
for schema in ru-migration/app/backend/schema/[0-9][0-9]_*.yql \
  ru-migration/compat/synthetic-migration-checkpoint-schema.yql ru-migration/compat/legacy-account-link-schema.yql \
  ru-migration/compat/legacy-agent-event-archive.yql ru-migration/compat/synthetic-rollback-journal.yql; do
  "${engine[@]}" exec "$name" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s "$(cat "$schema")" >/dev/null
done
"${engine[@]}" run -d --name "$restore_name" --hostname localhost --platform linux/amd64 -p 127.0.0.1:2237:2136 \
  -e GRPC_PORT=2136 -e YDB_GRPC_ENABLE_TLS=false -e YDB_USE_IN_MEMORY_PDISKS=true "$image" >/dev/null
restore_created=1
for ((i=1;i<=120;i++)); do
  if "${engine[@]}" exec "$restore_name" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s 'CREATE TABLE famru_restore_ready (id Uint64 NOT NULL, PRIMARY KEY (id));' >/dev/null 2>&1; then break; fi
  if ((i==120)); then echo 'Isolated YDB did not become ready' >&2; exit 1; fi
  sleep 2
done
"${engine[@]}" exec "$restore_name" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s 'DROP TABLE famru_restore_ready;' >/dev/null
for schema in ru-migration/app/backend/schema/[0-9][0-9]_*.yql \
  ru-migration/compat/synthetic-migration-checkpoint-schema.yql ru-migration/compat/legacy-account-link-schema.yql \
  ru-migration/compat/legacy-agent-event-archive.yql ru-migration/compat/synthetic-rollback-journal.yql; do
  "${engine[@]}" exec "$restore_name" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s "$(cat "$schema")" >/dev/null
done
FAM_RU_SYNTHETIC_LINKED_YDB=1 FAM_RU_SYNTHETIC_YDB_ENDPOINT=grpc://127.0.0.1:2236/local \
  FAM_RU_SYNTHETIC_RESTORE_ENDPOINT=grpc://127.0.0.1:2237/local \
  bash ru-migration/compat/run-synthetic-postgres.sh
