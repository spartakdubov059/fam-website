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

test('staff migration rehearsal manifest binds ordered versions to exact SQL', async () => {
  const { readFileSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const manifest = JSON.parse(readFileSync(new URL('../fixtures/fam-staff-migration-rehearsal-manifest.json', import.meta.url)));
  assert.equal(manifest.length, 50);
  assert.equal(manifest.at(-1).file, '20261230200000_fam_owner_verified_memory_handoff.sql');
  let previous = '';
  for (const {file, sha256} of manifest) {
    assert.match(file, /^202612(?:02|03|17|18|30)\d{6}_[a-z0-9_]+\.sql$/);
    assert.ok(file.slice(0, 14) > previous);
    previous = file.slice(0, 14);
    const sql = readFileSync(new URL('../../supabase/migrations/' + file, import.meta.url));
    assert.equal(createHash('sha256').update(sql).digest('hex'), sha256);
  }
});
