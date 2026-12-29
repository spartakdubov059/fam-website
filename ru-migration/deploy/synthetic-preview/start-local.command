#!/bin/bash
# Local synthetic preview only. No cloud account or production connection.
set -euo pipefail
cd "$(dirname "$0")"
if [[ ! -f app/backend/package.json ]]; then
  cd ../..
fi
[[ -f app/backend/package.json && -f deploy/synthetic-preview/server.mjs ]] || {
  echo "Не найдены файлы предпросмотра."; exit 1;
}
command -v node >/dev/null && node -e 'process.exit(process.versions.node.startsWith("22.") ? 0 : 1)' || {
  echo "Нужен Node.js 22."; exit 1;
}
if [[ -f preview-manifest.json ]]; then
  node deploy/synthetic-preview/verify-package.mjs
fi
if [[ ! -d app/backend/node_modules/sharp ]]; then
  command -v npm >/dev/null || { echo "Не найден npm."; exit 1; }
  npm ci --prefix app/backend --no-audit --no-fund
fi
# Avoid collisions with another local preview. An explicit PORT remains fixed.
if [[ -z "${PORT:-}" ]]; then
  PORT="$(node -e 'const s=require("node:net").createServer(); s.once("error",()=>process.exit(1)); s.listen(0,"127.0.0.1",()=>{const p=s.address().port; s.close(()=>console.log(p))})')"
fi
export PORT
export FAM_RU_PREVIEW_BIND=127.0.0.1
export FAM_RU_PREVIEW_TRUST_TLS_PROXY=0
export FAM_RU_PREVIEW_ORIGIN="http://127.0.0.1:$PORT"
export FAM_RU_PREVIEW_ACCESS_TOKEN="$(node -p "require('node:crypto').randomBytes(32).toString('base64url')")"
echo "Откройте $FAM_RU_PREVIEW_ORIGIN"
echo "Имя: demo"
echo "Пароль этого запуска: $FAM_RU_PREVIEW_ACCESS_TOKEN"
echo "Только вымышленные данные. Для остановки нажмите Ctrl+C."
if [[ "$(uname -s)" == Darwin && "${FAM_RU_PREVIEW_NO_OPEN:-0}" != 1 ]]; then
  (
    for ((attempt=0; attempt<60; attempt++)); do
      if node -e 'fetch(process.env.FAM_RU_PREVIEW_ORIGIN + "/api/health", {headers: {authorization: "Basic " + Buffer.from("demo:" + process.env.FAM_RU_PREVIEW_ACCESS_TOKEN).toString("base64")}}).then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))' >/dev/null 2>&1; then
        /usr/bin/open "$FAM_RU_PREVIEW_ORIGIN"
        break
      fi
      sleep 1
    done
  ) >/dev/null 2>&1 &
fi
# The local launcher is always synthetic. Do not inherit cloud credentials,
# OAuth opt-ins, proxy settings or other application configuration.
exec /usr/bin/env -i PATH="$PATH" PORT="$PORT" \
  FAM_RU_PREVIEW_BIND=127.0.0.1 FAM_RU_PREVIEW_TRUST_TLS_PROXY=0 \
  FAM_RU_PREVIEW_ORIGIN="$FAM_RU_PREVIEW_ORIGIN" \
  FAM_RU_PREVIEW_ACCESS_TOKEN="$FAM_RU_PREVIEW_ACCESS_TOKEN" \
  node deploy/synthetic-preview/server.mjs
