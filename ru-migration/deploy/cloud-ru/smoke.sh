#!/usr/bin/env bash
# Local, isolated container acceptance. No cloud credentials or published ports.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
engine="${CONTAINER_ENGINE:-podman}"
revision="$(git rev-parse --verify --end-of-options "${1:-HEAD}^{commit}")"
context="$(mktemp -d "${TMPDIR:-/tmp}/famru-container-smoke.XXXXXXXX")"
tag="famru-container-smoke:$(basename "$context" | tr '[:upper:]' '[:lower:]')"
cid=''
built=0
cleanup() {
  if [[ -n "$cid" ]]; then "$engine" stop "$cid" >/dev/null 2>&1 || true; fi
  if (( built )); then "$engine" image rm "$tag" >/dev/null 2>&1 || true; fi
  rm -rf "$context"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
git archive "$revision" ru-migration/app/backend ru-migration/app/web \
  ru-migration/deploy/cloud-ru/Containerfile ru-migration/.containerignore ru-migration/.dockerignore \
  | tar -xf - -C "$context"
"$engine" build --platform linux/amd64 -t "$tag" -f "$context/ru-migration/deploy/cloud-ru/Containerfile" "$context/ru-migration"
built=1
cid="$("$engine" run --rm -d --platform linux/amd64 --network none --read-only \
  --cap-drop=ALL --security-opt=no-new-privileges --pids-limit=128 -e PORT=9090 "$tag")"
"$engine" exec -i "$cid" node --input-type=module <<'NODE'
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
assert.notEqual(process.getuid(), 0);
assert.equal(existsSync('test'), false);
assert.equal(existsSync('.env'), false);
assert.equal(typeof sharp, 'function');
let home;
for (let i = 0; i < 60; i++) {
  try { home = await fetch('http://127.0.0.1:9090/'); break; } catch { await delay(500); }
}
assert.equal(home?.status, 200);
for (const asset of ['/shell-bootstrap.js', '/shell.css', '/manifest.webmanifest']) {
  assert.equal((await fetch('http://127.0.0.1:9090' + asset)).status, 200, asset);
}
const health = await fetch('http://127.0.0.1:9090/api/health');
assert.equal(health.status, 503);
assert.equal((await health.json()).ready, false);
assert.equal((await fetch('http://127.0.0.1:9090/auth/yandex/start')).status, 503);
console.log('LOCAL_CONTAINER_SMOKE_PASS: non-root, assets, Sharp, unconfigured auth and readiness fail closed');
NODE
