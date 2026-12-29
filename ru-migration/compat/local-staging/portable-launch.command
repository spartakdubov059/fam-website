#!/bin/bash
# Run from the root of the extracted portable archive.
set -euo pipefail
cd "$(dirname "$0")"
export PATH="/opt/homebrew/opt/node@22/bin:/usr/local/opt/node@22/bin:/opt/podman/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
[[ -z "${FAM_RU_NODE_BIN:-}" ]] || export PATH="$FAM_RU_NODE_BIN:$PATH"
command -v node >/dev/null && node -e 'process.exit(process.versions.node.startsWith("22.") ? 0 : 1)' ||
  { echo 'Нужен Node.js 22. Укажите FAM_RU_NODE_BIN при необходимости.' >&2; exit 1; }
node ru-migration/compat/local-staging/verify-portable.mjs ||
  { echo 'Целостность архива не подтверждена. Запуск остановлен.' >&2; exit 1; }
command -v podman >/dev/null || { echo 'Нужен Podman с машиной Rosetta на Apple Silicon.' >&2; exit 1; }
for package in ru-migration/compat ru-migration/app/backend; do
  if [[ ! -d "$package/node_modules" ]]; then
    npm ci --prefix "$package" --no-audit --no-fund
  fi
done
exec /bin/bash "ru-migration/compat/local-staging/Запустить стенд.command" "$@"
