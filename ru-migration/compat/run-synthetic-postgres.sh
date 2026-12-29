#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
# Internal mode used by the native runner after it starts its own disposable
# loopback cluster. No external connection string is accepted.
if [[ "${FAM_RU_SYNTHETIC_OWNED_PG:-0}" != 1 ]]; then
  engine=("${CONTAINER_ENGINE:-docker}")
  if [[ "${CONTAINER_ENGINE:-docker}" == podman && -n "${FAM_RU_PODMAN_CONNECTION:-}" ]]; then
    engine+=(--connection "$FAM_RU_PODMAN_CONNECTION")
  fi
  name="famru-synthetic-postgres-$$"
  # The pinned OCI index digest is kept without a tag.
  image='docker.io/library/postgres@sha256:af0fdbc877fc571fd90e131fc083cd84b6ab35e2123a34192592c016cffb8428'
  # The public mirror returned HTML for this digest in CI. Pull the pinned
  # OCI index directly from Docker Hub; never fall back to a mutable tag.
  created=0
  cleanup() { if [[ "$created" == 1 ]]; then "${engine[@]}" rm -f "$name" >/dev/null 2>&1 || true; fi; }
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  "${engine[@]}" run -d --name "$name" --tmpfs /var/lib/postgresql/data:rw,size=512m -p 127.0.0.1:55432:5432 \
    -e POSTGRES_DB=synthetic_famru -e POSTGRES_PASSWORD=synthetic-local-only "$image" >/dev/null
  created=1
  for ((i=1;i<=60;i++)); do
    # The image starts a temporary Unix-socket-only server during initdb.
    # Wait for the final TCP listener before connecting through the published port.
    if "${engine[@]}" exec "$name" pg_isready -h 127.0.0.1 -p 5432 -U postgres -d synthetic_famru >/dev/null 2>&1; then break; fi
    if [[ $("${engine[@]}" inspect --format '{{.State.Running}}' "$name" 2>/dev/null || true) != true ]] || (( i == 60 )); then
      echo 'PostgreSQL did not become ready' >&2
      "${engine[@]}" logs --tail 40 "$name" >&2 || true
      exit 1
    fi
    sleep 1
  done
fi
# Sequential restore uses only this catalog fixture; later tests require the source YDB.
if [[ "${FAM_RU_SYNTHETIC_SEQUENTIAL:-0}" == 1 ]]; then
  FAM_RU_SYNTHETIC_POSTGRES=1 node ru-migration/compat/integration-complete-minimal-export-postgres.mjs
  exit
fi
FAM_RU_SYNTHETIC_POSTGRES=1 node ru-migration/compat/integration-legacy-auth-status-postgres.mjs
FAM_RU_SYNTHETIC_POSTGRES=1 node ru-migration/compat/integration-agent-event-archive-postgres.mjs
FAM_RU_SYNTHETIC_POSTGRES=1 node ru-migration/compat/integration-agent-daily-report-postgres.mjs
FAM_RU_SYNTHETIC_POSTGRES=1 node ru-migration/compat/integration-coordinated-source-postgres.mjs
FAM_RU_SYNTHETIC_POSTGRES=1 node ru-migration/compat/integration-message-orphan-postgres.mjs
FAM_RU_SYNTHETIC_POSTGRES=1 node ru-migration/compat/integration-school-admin-audit-postgres.mjs
FAM_RU_SYNTHETIC_POSTGRES=1 node ru-migration/compat/integration-agent-idea-postgres.mjs
FAM_RU_SYNTHETIC_POSTGRES=1 node ru-migration/compat/integration-avatar-queue-postgres.mjs
FAM_RU_SYNTHETIC_POSTGRES=1 node ru-migration/compat/integration-idea-queue-postgres.mjs
FAM_RU_SYNTHETIC_POSTGRES=1 node ru-migration/compat/integration-school-accounts-postgres.mjs
FAM_RU_SYNTHETIC_POSTGRES=1 node ru-migration/compat/integration-coordinated-private-sources-postgres.mjs
FAM_RU_SYNTHETIC_POSTGRES=1 node ru-migration/compat/integration-migration-catalog-postgres.mjs
FAM_RU_SYNTHETIC_POSTGRES=1 node ru-migration/compat/integration-source-schema-shape-postgres.mjs
FAM_RU_SYNTHETIC_POSTGRES=1 node ru-migration/compat/integration-complete-minimal-export-postgres.mjs
if [[ "${FAM_RU_SYNTHETIC_LINKED_YDB:-0}" == 1 ]]; then
  FAM_RU_SYNTHETIC_POSTGRES=1 FAM_RU_SYNTHETIC_EXPORT_ONLY=0 node ru-migration/compat/integration-postgres-ydb-linked-migration.mjs
else
  # The source snapshot and linked plan can be checked without a YDB instance.
  FAM_RU_SYNTHETIC_POSTGRES=1 FAM_RU_SYNTHETIC_EXPORT_ONLY=1 \
    node ru-migration/compat/integration-postgres-ydb-linked-migration.mjs
fi
