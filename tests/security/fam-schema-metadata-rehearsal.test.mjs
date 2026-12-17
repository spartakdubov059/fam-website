import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const script = fileURLToPath(new URL('../../scripts/fam-schema-metadata-rehearsal.mjs', import.meta.url));
test('schema rehearsal rejects missing inputs without exposing SQL', () => {
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), 'schema_rehearsal_failed');
});
test('schema rehearsal rejects inputs without matching checksums', () => {
  const result = spawnSync(process.execPath, [script, script, script, script], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr.trim(), 'schema_rehearsal_failed');
});
