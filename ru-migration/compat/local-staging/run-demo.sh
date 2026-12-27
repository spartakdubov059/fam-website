#!/usr/bin/env bash
# Start an isolated local site and populate it with synthetic examples.
set -euo pipefail
cd "$(dirname "$0")/../../.."
export FAM_RU_STAGING_RUN_ID="${FAM_RU_STAGING_RUN_ID:-$(node -p "require('node:crypto').randomBytes(16).toString('hex')")}"
pid=''
cleanup() {
  if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
    kill -TERM "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
bash ru-migration/compat/local-staging/run.sh &
pid=$!
ready=0
for ((i=1;i<=180;i++)); do
  if node --input-type=module -e 'import {verifyStagingInstance} from "./ru-migration/compat/local-staging/staging-config.mjs"; await verifyStagingInstance()' >/dev/null 2>&1; then
    ready=1
    break
  fi
  if ! kill -0 "$pid" 2>/dev/null; then wait "$pid"; exit 1; fi
  sleep 2
done
if [[ "$ready" != 1 ]]; then echo 'Local staging did not become ready.' >&2; exit 1; fi
node ru-migration/compat/local-staging/seed-demo.mjs
echo "Synthetic demo ready at http://127.0.0.1:${FAM_RU_STAGING_HTTP_PORT:-4178}"
if [[ "${FAM_RU_DEMO_OPEN_BROWSER:-0}" == 1 && -x /usr/bin/open ]]; then
  /usr/bin/open "http://127.0.0.1:${FAM_RU_STAGING_HTTP_PORT:-4178}" || true
fi
wait "$pid"
