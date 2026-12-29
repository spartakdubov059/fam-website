#!/usr/bin/env bash
# Extracted local staging only. No public bind or cloud configuration.
set -euo pipefail
cd "$(dirname "$0")"
[[ $# == 0 || ( $# == 1 && "$1" == --check ) ]] ||
  { echo 'Usage: bash start-linux.sh [--check]' >&2; exit 2; }
command -v node >/dev/null && node -e 'process.exit(process.versions.node.startsWith("22.") ? 0 : 1)' ||
  { echo 'Нужен Node.js 22.' >&2; exit 1; }
node ru-migration/compat/local-staging/verify-portable.mjs
command -v npm >/dev/null || { echo 'Нужен npm.' >&2; exit 1; }
export CONTAINER_ENGINE="${CONTAINER_ENGINE:-docker}"
case "$CONTAINER_ENGINE" in
  docker) command -v docker >/dev/null || { echo 'Нужен Docker.' >&2; exit 1; };;
  podman)
    command -v podman >/dev/null || { echo 'Нужен Podman.' >&2; exit 1; }
    : "${FAM_RU_PODMAN_CONNECTION:?Укажите FAM_RU_PODMAN_CONNECTION}"
    ;;
  *) echo 'Допустимы docker или podman.' >&2; exit 2;;
esac
if [[ "${1:-}" == --check ]]; then
  echo 'Проверены файлы и команды. Контейнерный движок не запускался.'
  exit 0
fi
for package in ru-migration/compat ru-migration/app/backend; do
  if [[ ! -d "$package/node_modules" ]]; then npm ci --prefix "$package" --no-audit --no-fund; fi
done
exec bash ru-migration/compat/local-staging/run-demo.sh
