#!/usr/bin/env bash
# Run a command with a disposable, loopback-only MinIO and a synthetic bucket.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ "$#" -gt 0 ]] || { echo 'Command required' >&2; exit 1; }
node --input-type=module -e 'import {createServer} from "node:net"; for(const p of [19000,19001]) await new Promise((ok,fail)=>{const s=createServer();s.once("error",fail);s.listen(p,"127.0.0.1",()=>s.close(ok))})'
dir=$(mktemp -d)
if [[ -n "${FAM_RU_MINIO_BINARY:-}" ]]; then
  binary="$FAM_RU_MINIO_BINARY"
else
  [[ "$(uname -s)/$(uname -m)" == Linux/x86_64 ]] || { echo 'Provide a verified MinIO binary' >&2; exit 1; }
  binary="$dir/minio"
  curl -fsSL --retry 3 -o "$binary" 'https://github.com/minio/minio/releases/download/RELEASE.2025-04-22T22-12-26Z/minio.linux-amd64.RELEASE.2025-04-22T22-12-26Z'
  echo "53e2a2cb16c5366ea6fbbc479c19ddb4c6a0948273e752f740fb1fbf27bb817c  $binary" | sha256sum --check
  chmod u+x "$binary"
fi
export MINIO_ROOT_USER=synthetic-test-user MINIO_ROOT_PASSWORD=synthetic-test-password
export MINIO_KMS_SECRET_KEY='my-minio-key:OSMM+vkKUTCvQs9YL/CVMIMt43HFhkUpqJxTmGl6rYw=' MINIO_BROWSER=off
export FAM_RU_SYNTHETIC_S3_ENDPOINT=http://127.0.0.1:19000
HOME="$dir" "$binary" server "$dir/data" --address 127.0.0.1:19000 --console-address 127.0.0.1:19001 >"$dir/server.log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
for attempt in $(seq 1 60); do
  kill -0 "$pid" || { cat "$dir/server.log" >&2; exit 1; }
  if curl -fsS "$FAM_RU_SYNTHETIC_S3_ENDPOINT/minio/health/ready" >/dev/null 2>&1; then break; fi
  sleep 1
done
curl -fsS "$FAM_RU_SYNTHETIC_S3_ENDPOINT/minio/health/ready" >/dev/null
node ru-migration/compat/local-staging/create-synthetic-bucket.mjs
"$@"
