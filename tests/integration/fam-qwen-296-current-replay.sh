#!/usr/bin/env bash
# Replay the exact draft candidate on this revision, without model or credentials.
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
encoded="$root/tests/fixtures/fam-qwen-296-candidate.patch.b64"
replay="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/fam-qwen-current-XXXXXX")"
git -C "$root" archive HEAD | tar -x -C "$replay"
# mktemp creates mode 0700. The unprivileged container must traverse this
# synthetic checkout; the container mount itself remains read-only.
chmod 755 "$replay"
cd "$replay"
git init -q
git add -A
git -c user.name='Synthetic QA' -c user.email=qa@example.invalid commit -qm 'Synthetic current baseline'
patch="$replay/.qwen-candidate.patch"
python3 -c 'import base64,pathlib,sys; pathlib.Path(sys.argv[2]).write_bytes(base64.b64decode(pathlib.Path(sys.argv[1]).read_text().strip(), validate=True))' "$encoded" "$patch"
test "$(shasum -a 256 "$patch" | cut -d ' ' -f 1)" = 906a0bead2c4d3e1ca41d0f21b0798cb9c94c7eaf90f87c64fe44537cd40b950
if [[ "$(git hash-object index.html)" == bd4671af20bbcf812038eedd66c4e59c04a9edcb &&
      "$(git hash-object netlify.toml)" == e0334d44f1dfc78a69e0da5e1374e796e5c0f357 ]]; then
  # Only the exact separately reviewed candidate qualifies as already present.
  # The historical patch is checked separately by the pinned replay.
  echo FAM_QWEN_296_FIX_ALREADY_PRESENT
else
git apply --check --index "$patch"
git apply --index "$patch"
git diff --cached --check
# The exact application and derived CSP files must match the reviewed draft.
# The current page may contain unrelated approved changes. Prove that the
# exact pinned patch is the only staged change by reversing it in a separate
# index and comparing the resulting tree to the original baseline.
verify_dir="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/fam-qwen-index-XXXXXX")"
GIT_INDEX_FILE="$verify_dir/index" git read-tree "$(git write-tree)"
GIT_INDEX_FILE="$verify_dir/index" git apply --reverse --cached "$patch"
test "$(GIT_INDEX_FILE="$verify_dir/index" git write-tree)" = "$(git rev-parse 'HEAD^{tree}')"

test "$(git hash-object netlify.toml)" = ffbc44959310421dc1dcec1fa89866ad24b07e22
node --input-type=module - "$patch" <<'JS'
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { validateAgentPatch } from './scripts/validate-local-agent-patch.mjs';
const modelDiff = execFileSync('git', ['diff', '--cached', '--', 'index.html', 'tests/agent-generated/'], { encoding: 'utf8' });
const result = validateAgentPatch(modelDiff, { risk: 'high' });
assert.equal(result.requires_approval, true);
assert.equal(result.paths.length, 3);
JS
fi
# Never execute model-generated test harnesses. Run the separately reviewed
# behavior contract and the trusted regression suite with a clean environment.
mkdir -p "$replay/empty-home"
env -i PATH="$PATH" HOME="$replay/empty-home" node scripts/fam-run-isolated-tests.mjs tests/integration/listing-photo-status-contract.test.mjs tests/security/*.test.mjs tests/moderation/*.test.mjs
echo FAM_QWEN_296_CURRENT_REPLAY_PASSED
