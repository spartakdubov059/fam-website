import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

test('winter artwork matches the pinned original Git blobs', () => {
  const manifest = JSON.parse(readFileSync(new URL('./volna-winter-source-manifest.json', import.meta.url)));
  assert.match(manifest.revision, /^[0-9a-f]{40}$/);
  assert.equal(Object.keys(manifest.files).length, 6);
  for (const [name, entry] of Object.entries(manifest.files)) {
    const bytes = readFileSync(new URL(`../app/web/assets/${name}`, import.meta.url));
    assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
    assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
    assert.equal(createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), entry.git_blob);
  }
});
