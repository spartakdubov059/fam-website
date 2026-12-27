#!/usr/bin/env bash
# Create a new, commit-only local preview. Existing directories are never modified.
set -euo pipefail
if [[ $# -lt 2 || $# -gt 3 || ( $# == 3 && "$3" != --prepare-only ) ]]; then
  echo "Usage: bash run-committed-preview.sh REV NEW_DIRECTORY [--prepare-only]" >&2
  exit 2
fi
root=$(git rev-parse --show-toplevel)
revision=$(git -C "$root" rev-parse --verify --end-of-options "$1^{commit}")
destination=$2
[[ "$destination" = /* ]] || destination="$PWD/$destination"
[[ ! -e "$destination" && ! -L "$destination" ]] || { echo 'Destination already exists.' >&2; exit 1; }
# Reuse installed dependencies only when their manifests match the snapshot.
for package in ru-migration/compat ru-migration/app/backend; do
  [[ -d "$root/$package/node_modules" ]] || { echo "Missing dependencies: $package" >&2; exit 1; }
  git -C "$root" diff --quiet "$revision" -- "$package/package.json" "$package/package-lock.json" ||
    { echo "Dependency manifests differ: $package" >&2; exit 1; }
done
mkdir "$destination"
git -C "$root" archive "$revision" | tar -x -C "$destination"
printf '%s\n' "$revision" > "$destination/.local-preview-revision"
printf '%s\n%s\n' "${FAM_RU_STAGING_HTTP_PORT:-4178}" "${FAM_RU_STAGING_YDB_PORT:-2136}" > "$destination/.local-preview-ports"
for package in ru-migration/compat ru-migration/app/backend; do
  ln -s "$root/$package/node_modules" "$destination/$package/node_modules"
done
printf 'Commit: %s\nSnapshot: %s\n' "$revision" "$destination"
if [[ "${3:-}" == --prepare-only ]]; then exit 0; fi
cd "$destination"
exec bash ru-migration/compat/local-staging/run-demo.sh
