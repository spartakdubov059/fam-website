#!/usr/bin/env bash
# Read-only, loopback-only snapshot. Does not start a database or cloud services.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
revision=$(git -C "$root" rev-parse --verify --end-of-options "${1:-HEAD}^{commit}")
port="${FAM_RU_INTERFACE_PORT:-4263}"
[[ "$port" =~ ^[0-9]{4,5}$ ]] && (( 10#$port >= 1024 && 10#$port <= 65535 )) ||
  { echo 'Некорректный порт.' >&2; exit 1; }
snapshot=$(mktemp -d "${TMPDIR:-/tmp}/volna-interface.XXXXXXXX")
git -C "$root" archive "$revision" ru-migration/app/web \
  ru-migration/compat/local-staging/preview-interface-only.mjs | tar -xf - -C "$snapshot"
echo "Ревизия: $revision"
echo "Только интерфейс, без базы данных: http://127.0.0.1:$port/"
echo "Снимок: $snapshot"
export FAM_RU_INTERFACE_PORT="$port"
exec node "$snapshot/ru-migration/compat/local-staging/preview-interface-only.mjs"
