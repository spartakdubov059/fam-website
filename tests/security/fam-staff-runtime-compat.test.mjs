import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const workflow = readFileSync('.github/workflows/staff-runtime-compat.yml', 'utf8');

test('runtime compatibility runs when protected runtime inputs change', () => {
  const paths = workflow.split('permissions:')[0];
  for (const path of [
    '.github/workflows/fam-codex-developer.yml',
    '.github/workflows/llama-runtime-guard.yml',
    'docs/LLAMA_RUNTIME_GUARD.md',
    'scripts/fam-verify-proposed-tests.mjs',
    'tests/security/fam-codex-developer-workflow.test.mjs',
    'tests/security/fam-llama-runtime-cache.test.mjs',
    'tests/security/fam-verify-proposed-tests.test.mjs',
    'tests/security/fam-staff-runtime-compat.test.mjs',
  ]) assert.ok(paths.includes("'" + path + "'"), path);
});

test('unknown workflow is rejected before merge fallback', () => {
  const start = workflow.indexOf('          workflow=.github/workflows/fam-codex-developer.yml');
  const end = workflow.indexOf('          if git diff --quiet', start);
  assert.ok(start >= 0 && end > start);
  const guard = workflow.slice(start, end).split('\n').map(line => line.replace(/^          /, '')).join('\n');
  for (const [actual, expected] of [['original', 0], ['reviewed', 0], ['unknown', 1]]) {
    const script = [
      'set -eu',
      'integrated=synthetic',
      'git() { if [[ "$2" == HEAD:* ]]; then printf %s "$ACTUAL"; else printf original; fi; }',
      guard,
    ].join('\n');
    // Substitute the fixed reviewed blob in the extracted shell for a synthetic value.
    const result = spawnSync('bash', ['-c', script.replace('04fc5f254a4ff37702478048394a7d7c699b6a2a', 'reviewed')], {
      env: { PATH: process.env.PATH, ACTUAL: actual }, encoding: 'utf8',
    });
    assert.equal(result.status, expected, actual);
  }
});
