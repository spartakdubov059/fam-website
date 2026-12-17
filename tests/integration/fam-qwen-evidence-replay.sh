#!/usr/bin/env bash
# Replay one previously generated, immutable candidate. No model or credentials.
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
encoded="$root/tests/fixtures/fam-qwen-photo-status-proof.patch.b64"
expected_patch=38de1e72e69369dd09a474fec94e3dbd843ad788c8080f1b4db0bf4e3ce4188d
baseline_blob=80208a9bf9867bec1f3fc3223528d9d15d8da691
git -C "$root" cat-file -e "$baseline_blob^{blob}"
replay="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/fam-qwen-evidence-XXXXXX")"
patch="$replay/.qwen-candidate.patch"
python3 -c 'import base64,pathlib,sys; pathlib.Path(sys.argv[2]).write_bytes(base64.b64decode(pathlib.Path(sys.argv[1]).read_text().strip(), validate=True))' "$encoded" "$patch"
test "$(shasum -a 256 "$patch" | cut -d ' ' -f 1)" = "$expected_patch"
git -C "$root" archive HEAD | tar -x -C "$replay"
# Reconstruct the exact public source used for the historical candidate.
git -C "$root" cat-file blob "$baseline_blob" > "$replay/index.html"
cd "$replay"
git init -q
git add -A ':!.qwen-candidate.patch'
git -c user.name='Synthetic QA' -c user.email=qa@example.invalid commit -qm 'Synthetic baseline'
PATCH_PATH="$patch" node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
import { validateAgentPatch } from './scripts/validate-local-agent-patch.mjs';
import assert from 'node:assert/strict';
const result = validateAgentPatch(readFileSync(process.env.PATCH_PATH, 'utf8'), { risk: 'high', requires_approval: true });
assert.equal(result.requires_approval, true);
assert.deepEqual(result.paths, ['index.html', 'tests/agent-generated/fam-c2c60d6e2f4fb8a0231e.test.mjs']);
JS
git apply --check "$patch"
git apply --index "$patch"
git diff --cached --check
node scripts/fam-refresh-inline-csp.mjs
git add -A ':!.qwen-candidate.patch'
candidate_tree="$(git write-tree)"
env -i PATH="$PATH" HOME="$HOME" node scripts/fam-verify-proposed-tests.mjs
env -i PATH="$PATH" HOME="$HOME" node --test tests/security/*.test.mjs tests/moderation/*.test.mjs
# Bind the successful replay to a real, local synthetic commit. The patch file
# itself is never part of the candidate tree. No remote or PR is created.
test "$(git write-tree)" = "$candidate_tree"
git diff --quiet
GIT_AUTHOR_DATE='2026-12-01T00:00:00Z' GIT_COMMITTER_DATE='2026-12-01T00:00:00Z' \
  git -c user.name='Synthetic QA' -c user.email=qa@example.invalid commit -qm 'Synthetic verified candidate'
echo FAM_QWEN_EVIDENCE_REPLAY_PASSED
echo "FAM_QWEN_EVIDENCE_SHA=$expected_patch"
echo "FAM_QWEN_EVIDENCE_COMMIT=$(git rev-parse HEAD)"
