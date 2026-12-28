#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
node --test ru-migration/compat/local-staging/database-readiness.test.mjs ru-migration/compat/local-staging/database-monitor.test.mjs
export FAM_RU_STAGING_RUN_ID="$(node -p "require('node:crypto').randomBytes(16).toString('hex')")"
# Refuse to test or stop any pre-existing listener.
log=$(mktemp)
pid=''
cleanup() {
  if [[ -n "$pid" ]]; then kill -TERM "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  # Keep the log for diagnosis.
  echo "Staging log: $log"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
bash ru-migration/compat/local-staging/run.sh >"$log" 2>&1 &
pid=$!
for ((i=1;i<=180;i++)); do
  if node --input-type=module -e 'import {verifyStagingInstance} from "./ru-migration/compat/local-staging/staging-config.mjs"; await verifyStagingInstance()' >/dev/null 2>&1; then
    if [[ "${FAM_RU_STAGING_SMOKE_MODE:-http}" == runtime ]]; then
      if [[ "${GITHUB_ACTIONS:-false}" == true ]]; then
        bash ru-migration/compat/run-synthetic-with-minio.sh node ru-migration/compat/local-staging/runtime-smoke.mjs
      else
        node ru-migration/compat/local-staging/runtime-smoke.mjs
      fi
    elif [[ "${FAM_RU_STAGING_SMOKE_MODE:-http}" == link ]]; then
      node ru-migration/compat/local-staging/link-smoke.mjs
    elif [[ "${FAM_RU_STAGING_SMOKE_MODE:-http}" == demo ]]; then
      node ru-migration/compat/local-staging/seed-demo-smoke.mjs
      node --test ru-migration/compat/remote-preview/gateway.test.mjs
      node ru-migration/compat/remote-preview/integration-local.mjs
    elif [[ "${FAM_RU_STAGING_SMOKE_MODE:-http}" == browser ]]; then
      node ru-migration/compat/local-staging/browser-smoke.mjs
    else
      node ru-migration/compat/local-staging/safety-scope-smoke.mjs
      node ru-migration/compat/local-staging/tools-smoke.mjs
      node ru-migration/compat/local-staging/smoke.mjs
      node ru-migration/compat/local-staging/pagination-smoke.mjs
      node ru-migration/compat/local-staging/staff-smoke.mjs
      node ru-migration/compat/local-staging/staff-scheduler-smoke.mjs
      node ru-migration/compat/local-staging/link-smoke.mjs
    fi
    exit 0
  fi
  if ! kill -0 "$pid" 2>/dev/null; then cat "$log" >&2; exit 1; fi
  sleep 2
done
cat "$log" >&2
exit 1
