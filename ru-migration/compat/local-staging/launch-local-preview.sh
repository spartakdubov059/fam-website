#!/usr/bin/env bash
# Launch a committed, disposable preview on this Mac. No cloud resources.
set -euo pipefail
if [[ $# != 2 ]]; then
  echo "Usage: bash launch-local-preview.sh REV NEW_SNAPSHOT_DIRECTORY" >&2
  exit 2
fi
root=$(git rev-parse --show-toplevel)
export CONTAINERS_CONF="$root/ru-migration/compat/local-staging/podman-rosetta.conf"
export FAM_RU_PODMAN_CONNECTION="${FAM_RU_PODMAN_CONNECTION:-famru-demo-rosetta-20261220}"
export FAM_RU_PODMAN_ROSETTA=1
export FAM_RU_STAGING_HTTP_PORT="${FAM_RU_STAGING_HTTP_PORT:-4253}"
export FAM_RU_STAGING_YDB_PORT="${FAM_RU_STAGING_YDB_PORT:-2255}"
# Process configuration cannot enable Rosetta on an existing machine.
# The pinned local YDB image is amd64 and can crash under QEMU on Apple Silicon.
if [[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]]; then
  rosetta=$(podman machine inspect "$FAM_RU_PODMAN_CONNECTION" --format '{{.Rosetta}}')
  if [[ "$rosetta" != true ]]; then
    echo "YDB preview requires a Rosetta-enabled Podman machine on Apple Silicon." >&2
    echo "Machine $FAM_RU_PODMAN_CONNECTION has Rosetta=$rosetta. See local-staging/README.md." >&2
    exit 1
  fi
fi
# Refuse occupied or invalid ports before starting Podman or creating a snapshot.
node --input-type=module -e '
  import {createServer} from "node:net";
  const values = [process.env.FAM_RU_STAGING_HTTP_PORT, process.env.FAM_RU_STAGING_YDB_PORT];
  if (values.some(v => !/^[0-9]+$/.test(v) || +v < 1024 || +v > 65535) || values[0] === values[1])
    throw Error("Distinct unprivileged ports required");
  for (const value of values) await new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(+value, "127.0.0.1", () => server.close(resolve));
  });'
if ! podman --connection "$FAM_RU_PODMAN_CONNECTION" info >/dev/null 2>&1; then
  podman machine start "$FAM_RU_PODMAN_CONNECTION"
fi
podman --connection "$FAM_RU_PODMAN_CONNECTION" info >/dev/null
exec bash "$root/ru-migration/compat/local-staging/run-committed-preview.sh" "$1" "$2"
