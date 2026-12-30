#!/usr/bin/env bash
# Disposable synthetic YDB only. No host ports, credentials or cloud access.
set -euo pipefail
cd "$(dirname "$0")/../../.."
umask 077
tmp=$(mktemp -d)
name="volna-backup-test-$(date +%s)-$$"
restore_name="${name}-restore"
created=0
restore_created=0
cleanup() {
  if [[ "$restore_created" == 1 ]]; then docker rm -f "$restore_name" >/dev/null 2>&1 || true; fi
  if [[ "$created" == 1 ]]; then docker rm -f "$name" >/dev/null 2>&1 || true; fi
  # Only this test's private temporary directory.
  rm -rf "$tmp"
}
trap cleanup EXIT
image='ydbplatform/local-ydb@sha256:9e46fd45875551a75bcf34d0bb9ca0baa1d8763a4ccf2070af45f4467c4b7402'
if [[ "${GITHUB_ACTIONS:-false}" == true ]]; then image="mirror.gcr.io/$image"; fi
docker run -d --name "$name" --network none --hostname localhost --platform linux/amd64 \
  -e GRPC_PORT=2136 -e YDB_GRPC_ENABLE_TLS=false -e YDB_USE_IN_MEMORY_PDISKS=true "$image" >/dev/null
created=1
ydb() { docker exec "$name" /ydb -e grpc://localhost:2136 -d /local --no-discovery "$@"; }
ready=0
for attempt in $(seq 1 120); do
  if ydb sql -s 'SELECT 1;' >"$tmp/probe" 2>&1; then ready=1; break; fi
  sleep 2
done
if [[ "$ready" != 1 ]]; then cat "$tmp/probe" >&2; exit 1; fi
ydb scheme mkdir synthetic_source
ydb sql -s 'CREATE TABLE `synthetic_source/items` (id Uint64 NOT NULL, value Utf8, PRIMARY KEY (id));'
ydb sql -s "UPSERT INTO \`synthetic_source/items\` (id,value) VALUES (1ul,Utf8('synthetic-backup-marker'));"
ydb tools dump -p synthetic_source -o /tmp/volna-dump --consistency-level database
docker cp "$name:/tmp/volna-dump" "$tmp/dump"
tar -C "$tmp" -cf "$tmp/dump.tar" dump
chmod 600 "$tmp/dump.tar"
node -e 'require("node:fs").writeFileSync(process.argv[1],require("node:crypto").randomBytes(32),{mode:0o600,flag:"wx"})' "$tmp/key"
script=ru-migration/deploy/school-server/database-backup.mjs
node "$script" backup "$tmp/dump.tar" "$tmp/dump.enc" "$tmp/key"
node "$script" restore "$tmp/dump.enc" "$tmp/restored.tar" "$tmp/key"
cmp "$tmp/dump.tar" "$tmp/restored.tar"
node ru-migration/deploy/school-server/smoke-backup-set.mjs "$(cd "$tmp" && pwd -P)"
mkdir "$tmp/unpacked"
tar -C "$tmp/unpacked" -xf "$tmp/restored.tar"
docker run -d --name "$restore_name" --network none --hostname localhost --platform linux/amd64 \
  -e GRPC_PORT=2136 -e YDB_GRPC_ENABLE_TLS=false -e YDB_USE_IN_MEMORY_PDISKS=true "$image" >/dev/null
restore_created=1
restore_ydb() { docker exec "$restore_name" /ydb -e grpc://localhost:2136 -d /local --no-discovery "$@"; }
ready=0
for attempt in $(seq 1 120); do
  if restore_ydb sql -s 'SELECT 1;' >"$tmp/probe" 2>&1; then ready=1; break; fi
  sleep 2
done
if [[ "$ready" != 1 ]]; then cat "$tmp/probe" >&2; exit 1; fi
docker cp "$tmp/unpacked/dump" "$restore_name:/tmp/volna-restored"
restore_ydb tools restore -p synthetic_restore -i /tmp/volna-restored --restore-acl 0
restore_ydb sql -s 'SELECT value FROM `synthetic_restore/items` WHERE id = 1ul;' >"$tmp/result"
grep -q 'synthetic-backup-marker' "$tmp/result"
echo 'SYNTHETIC_YDB_NATIVE_BACKUP_RESTORE_PASS'
