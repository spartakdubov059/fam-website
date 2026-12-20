#!/usr/bin/env bash
# Disposable local rehearsal. Requires Podman or Docker and Node 22.
set -euo pipefail
cd "$(dirname "$0")/../../.."
# Opt in for Apple Silicon machines running the pinned amd64 YDB image.
# This affects only this process and its Podman commands.
if [[ "${FAM_RU_PODMAN_ROSETTA:-0}" == 1 ]]; then
  export CONTAINERS_CONF="$PWD/ru-migration/compat/local-staging/podman-rosetta.conf"
fi
export FAM_RU_STAGING_RUN_ID="${FAM_RU_STAGING_RUN_ID:-$(node -p "require('node:crypto').randomBytes(16).toString('hex')")}"
http_port="${FAM_RU_STAGING_HTTP_PORT:-4178}"
ydb_port="${FAM_RU_STAGING_YDB_PORT:-2136}"
# Refuse occupied ports before creating a container or touching a database.
node --input-type=module -e '
  import { createServer } from "node:net";
  import { httpPort, ydbPort } from "./ru-migration/compat/local-staging/staging-config.mjs";
  for (const port of [httpPort, ydbPort]) await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => server.close(resolve));
  });'
if [[ "${CONTAINER_ENGINE:-podman}" == docker ]]; then
  engine=(docker)
elif [[ "${CONTAINER_ENGINE:-podman}" == podman ]]; then
  : "${FAM_RU_PODMAN_CONNECTION:?Set the name of a running Podman connection}"
  engine=(podman --connection "$FAM_RU_PODMAN_CONNECTION")
else
  echo 'Only docker and podman are supported' >&2; exit 1
fi
container="famru-staging-$(date +%s)-$$"
image='ydbplatform/local-ydb@sha256:9e46fd45875551a75bcf34d0bb9ca0baa1d8763a4ccf2070af45f4467c4b7402'
if [[ "${GITHUB_ACTIONS:-false}" == true ]]; then
  # Match the digest-pinned mirror used by the integration workflow.
  image="mirror.gcr.io/$image"
fi
created=0
server_pid=''
tmp=$(mktemp -d)
cleanup() {
  if [[ -n "$server_pid" ]]; then kill "$server_pid" 2>/dev/null || true; wait "$server_pid" 2>/dev/null || true; fi
  if [[ "$created" == 1 ]]; then "${engine[@]}" rm -f "$container" >/dev/null 2>&1 || true; fi
  rm -f "$tmp/base.yql" "$tmp/query.log"; rmdir "$tmp" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
"${engine[@]}" info >/dev/null
node -e 'if (+process.versions.node.split(".")[0] !== 22) process.exit(1)'
[[ -d ru-migration/compat/node_modules ]] || { echo 'Run npm ci --prefix ru-migration/compat first' >&2; exit 1; }
# Only this freshly created container is seeded. Ports are bound to loopback.
"${engine[@]}" run -d --name "$container" --hostname localhost --platform linux/amd64 \
  -p "127.0.0.1:$ydb_port:2136" -e GRPC_PORT=2136 -e YDB_GRPC_ENABLE_TLS=false -e YDB_USE_IN_MEMORY_PDISKS=true "$image" >/dev/null
created=1
for ((i=1;i<=120;i++)); do
  # A crashed database cannot become ready by waiting for the SQL probe.
  if ! running=$("${engine[@]}" inspect --format '{{.State.Running}}' "$container") || [[ "$running" != true ]]; then
    echo 'Synthetic YDB container stopped before becoming ready.' >&2
    "${engine[@]}" logs --tail 30 "$container" >&2 || true
    exit 1
  fi
  # A SQL connection can be ready before YDB storage pools accept DDL.
  if "${engine[@]}" exec "$container" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s 'CREATE TABLE famru_staging_ready (id Uint64 NOT NULL, PRIMARY KEY (id));' >"$tmp/query.log" 2>&1; then break; fi
  if (( i == 120 )); then cat "$tmp/query.log" >&2; exit 1; fi
  sleep 2
done
"${engine[@]}" exec "$container" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s 'DROP TABLE famru_staging_ready;' >"$tmp/query.log" 2>&1 || { cat "$tmp/query.log" >&2; exit 1; }
: > "$tmp/base.yql"
for ((i=1;i<=40;i++)); do
  printf -v number '%02d' "$i"
  files=(ru-migration/app/backend/schema/"$number"_*.yql)
  [[ ${#files[@]} == 1 && -f "${files[0]}" ]] || { echo "Missing schema $number" >&2; exit 1; }
  cat "${files[0]}" >> "$tmp/base.yql"; printf '\n' >> "$tmp/base.yql"
done
"${engine[@]}" exec "$container" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s "$(cat "$tmp/base.yql")" >"$tmp/query.log" 2>&1 || { cat "$tmp/query.log" >&2; exit 1; }
for ((i=41;i<=57;i++)); do
  printf -v number '%02d' "$i"
  files=(ru-migration/app/backend/schema/"$number"_*.yql)
  [[ ${#files[@]} == 1 && -f "${files[0]}" ]] || exit 1
  "${engine[@]}" exec "$container" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s "$(cat "${files[0]}")" >"$tmp/query.log" 2>&1 || { cat "$tmp/query.log" >&2; exit 1; }
done
for schema in legacy-account-link-schema synthetic-migration-checkpoint-schema legacy-agent-event-archive; do
  "${engine[@]}" exec "$container" /ydb -e grpc://localhost:2136 -d /local --no-discovery sql -s "$(cat "ru-migration/compat/$schema.yql")" >"$tmp/query.log" 2>&1 || { cat "$tmp/query.log" >&2; exit 1; }
done
FAM_RU_LOCAL_SYNTHETIC=1 node ru-migration/compat/local-staging/server.mjs &
server_pid=$!
# A detached YDB may stop while the HTTP process remains alive (for example
# after the local VM sleeps). Stop this owned preview instead of serving a
# misleading, partially working site. Allow transient Podman interruptions.
failures=0
while kill -0 "$server_pid" 2>/dev/null; do
  # A failed inspect leaves the container state unknown. Podman may be
  # temporarily unavailable while the container and database remain healthy.
  if running=$("${engine[@]}" inspect --format '{{.State.Running}}' "$container" 2>/dev/null) && [[ "$running" == false ]]; then
    ((failures+=1))
    if (( failures >= 3 )); then
      echo 'Локальная YDB остановилась. Перезапустите стенд.' >&2
      exit 1
    fi
  else
    failures=0
  fi
  sleep 5
done
wait "$server_pid"
