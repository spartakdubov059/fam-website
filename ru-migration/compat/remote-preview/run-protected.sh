#!/usr/bin/env bash
# Run only disposable synthetic data. No cloud API calls or deployment.
set -euo pipefail
cd "$(dirname "$0")/../../.."
: "${FAM_RU_DEMO_ORIGIN:?Set the dedicated preview origin}"
: "${FAM_RU_DEMO_ACCESS_TOKEN:?Set a randomly generated preview access token}"
export FAM_RU_STAGING_HTTP_PORT="${FAM_RU_STAGING_HTTP_PORT:-4178}"
export FAM_RU_DEMO_BACKEND_PORT="$FAM_RU_STAGING_HTTP_PORT"
export FAM_RU_STAGING_RUN_ID="$(node -p "require('node:crypto').randomBytes(16).toString('hex')")"
export FAM_RU_DEMO_BACKEND_RUN_ID="$FAM_RU_STAGING_RUN_ID"
unset FAM_RU_REUSE_SYNTHETIC_RUN_ID FAM_RU_LOCAL_MODERATION_ADVISOR
backend_pid=''
gateway_pid=''
cleanup() {
  if [[ -n "$gateway_pid" ]]; then kill -TERM "$gateway_pid" 2>/dev/null || true; wait "$gateway_pid" 2>/dev/null || true; fi
  if [[ -n "$backend_pid" ]]; then kill -TERM "$backend_pid" 2>/dev/null || true; wait "$backend_pid" 2>/dev/null || true; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
bash ru-migration/compat/local-staging/run.sh &
backend_pid=$!
ready=0
for ((i=1;i<=180;i++)); do
  if node --input-type=module -e 'import {verifySyntheticBackend} from "./ru-migration/compat/remote-preview/gateway.mjs"; await verifySyntheticBackend(+process.env.FAM_RU_DEMO_BACKEND_PORT,process.env.FAM_RU_DEMO_BACKEND_RUN_ID)' >/dev/null 2>&1; then
    ready=1; break
  fi
  if ! kill -0 "$backend_pid" 2>/dev/null; then wait "$backend_pid"; exit 1; fi
  sleep 2
done
if [[ "$ready" != 1 ]]; then echo 'Synthetic backend did not become ready.' >&2; exit 1; fi
node ru-migration/compat/local-staging/seed-demo.mjs
node ru-migration/compat/remote-preview/gateway.mjs &
gateway_pid=$!
# Stop both processes if either fails.
while kill -0 "$backend_pid" 2>/dev/null && kill -0 "$gateway_pid" 2>/dev/null; do sleep 2; done
echo 'Synthetic preview stopped.' >&2
exit 1
