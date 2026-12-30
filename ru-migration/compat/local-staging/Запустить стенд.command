#!/bin/bash
# Temporary, loopback-only synthetic preview. No cloud resources are created.
set -euo pipefail
cd "$(dirname "$0")/../../.."
export PATH="/opt/podman/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
if [[ -f .local-preview-ports ]]; then
  { IFS= read -r saved_http; IFS= read -r saved_ydb; } < .local-preview-ports
  [[ "$saved_http" =~ ^[0-9]{4,5}$ && "$saved_ydb" =~ ^[0-9]{4,5}$ ]] ||
    { echo 'Некорректные порты снимка.' >&2; exit 1; }
  export FAM_RU_STAGING_HTTP_PORT="${FAM_RU_STAGING_HTTP_PORT:-$saved_http}"
  export FAM_RU_STAGING_YDB_PORT="${FAM_RU_STAGING_YDB_PORT:-$saved_ydb}"
fi
export FAM_RU_STAGING_HTTP_PORT="${FAM_RU_STAGING_HTTP_PORT:-4264}"
export FAM_RU_STAGING_YDB_PORT="${FAM_RU_STAGING_YDB_PORT:-2236}"
port="$FAM_RU_STAGING_HTTP_PORT"
[[ "$port" =~ ^[0-9]+$ ]] && (( port >= 1024 && port <= 65535 )) || { echo 'Некорректный порт.' >&2; exit 1; }
origin="http://127.0.0.1:$port"
expected_revision=''
if [[ -f .local-preview-revision ]]; then
  expected_revision=$(cat .local-preview-revision)
  [[ "$expected_revision" =~ ^[a-f0-9]{40}$ ]] || { echo 'Некорректная ревизия снимка.' >&2; exit 1; }
fi
check_only=0
[[ "${1:-}" != --check ]] || check_only=1
if health=$(/usr/bin/curl --silent --max-time 2 "$origin/api/health" 2>/dev/null) &&
   [[ "$health" == *'"mode":"local-synthetic"'* ]] &&
   run_id=$(/usr/bin/curl --silent --max-time 2 "$origin/local-ready" 2>/dev/null) &&
   [[ "$run_id" =~ ^[a-f0-9]{32}$ ]]; then
  if [[ -n "$expected_revision" ]]; then
    actual_revision=$(/usr/bin/curl --silent --max-time 2 "$origin/local-build" 2>/dev/null || true)
    if [[ "$actual_revision" != "$expected_revision" ]]; then
      echo "На порту $port работает другая ревизия. Выберите свободные FAM_RU_STAGING_HTTP_PORT и FAM_RU_STAGING_YDB_PORT." >&2
      exit 1
    fi
  fi
  echo "Стенд уже работает: $origin"
  (( check_only )) || /usr/bin/open "$origin"
  exit 0
fi
if /usr/bin/curl --silent --max-time 2 "$origin/" >/dev/null 2>&1; then
  echo "Порт $port занят другим приложением. Запуск остановлен." >&2; exit 1
fi
node_bin="${FAM_RU_NODE_BIN:-}"
if [[ -z "$node_bin" ]]; then
  for candidate in /opt/homebrew/opt/node@22/bin /usr/local/opt/node@22/bin /tmp/node-v22.24.0-darwin-arm64/bin; do
    if [[ -x "$candidate/node" ]]; then node_bin="$candidate"; break; fi
  done
fi
[[ -z "$node_bin" ]] || export PATH="$node_bin:$PATH"
command -v node >/dev/null && node -e 'process.exit(process.versions.node.startsWith("22.") ? 0 : 1)' ||
  { echo 'Нужен Node.js 22. Укажите папку с node через FAM_RU_NODE_BIN.' >&2; exit 1; }
command -v podman >/dev/null || { echo 'Podman не найден.' >&2; exit 1; }
export CONTAINERS_CONF="$PWD/ru-migration/compat/local-staging/podman-rosetta.conf"
machine="${FAM_RU_PODMAN_CONNECTION:-}"
if [[ -z "$machine" ]]; then
  # Select only machines dedicated to this preview, never unrelated machines.
  machine=$(podman machine list --format '{{.Name}}' | sed 's/[*]$//' | grep -E '^(volna-ru-firstboot-|famru-demo-rosetta)' | head -n 1 || true)
fi
[[ "$machine" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || { echo 'Создайте машину с Rosetta по инструкции local-staging/README.md.' >&2; exit 1; }
[[ "$(podman machine inspect "$machine" --format '{{.Rosetta}}')" == true ]] ||
  { echo 'В выбранной машине Rosetta выключена.' >&2; exit 1; }
if (( check_only )); then echo "Среда готова. Машина $machine."; exit 0; fi
[[ -d ru-migration/compat/node_modules && -d ru-migration/app/backend/node_modules ]] ||
  { echo 'Сначала установите зависимости по инструкции local-staging/README.md.' >&2; exit 1; }
export FAM_RU_PODMAN_CONNECTION="$machine" FAM_RU_PODMAN_ROSETTA=1
if [[ "$(podman machine inspect "$machine" --format '{{.State}}')" != running ]]; then
  podman machine start "$machine" </dev/null
fi
export FAM_RU_DEMO_OPEN_BROWSER=1
exec bash ru-migration/compat/local-staging/run-demo.sh
