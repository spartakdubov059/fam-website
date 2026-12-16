#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
# Refuse to test or stop any pre-existing listener.
node --input-type=module -e '
  import { createServer } from "node:net";
  for (const port of [2136, 4178]) await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => server.close(resolve));
  });'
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
  if curl -fsS http://127.0.0.1:4178/ >/dev/null 2>&1; then
    node ru-migration/compat/local-staging/smoke.mjs
    exit 0
  fi
  if ! kill -0 "$pid" 2>/dev/null; then cat "$log" >&2; exit 1; fi
  sleep 2
done
cat "$log" >&2
exit 1
