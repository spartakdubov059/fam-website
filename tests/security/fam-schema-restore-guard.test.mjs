import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { verifyArchive } from '../../scripts/fam-rehearse-schema-restore.mjs';
const bytes = Buffer.from('synthetic archive');
const sha = createHash('sha256').update(bytes).digest('hex');
test('restore requires an exact checksum and rejects data entries', () => {
  assert.doesNotThrow(() => verifyArchive(bytes, sha, 'TABLE public example'));
  assert.throws(() => verifyArchive(bytes, '0'.repeat(64), ''), /checksum/);
  for (const entry of ['TABLE DATA','SEQUENCE SET','BLOB','BLOBS','MATERIALIZED VIEW DATA'])
    assert.throws(() => verifyArchive(bytes, sha, entry), /contains_data/);
});
