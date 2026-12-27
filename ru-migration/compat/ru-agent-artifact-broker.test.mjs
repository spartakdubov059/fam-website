import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuArtifactBroker, createRuArtifactClient } from './ru-agent-artifact-broker.mjs';

test('separate broker roles, immutable handoff and acknowledged queue', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ru-agent-broker-test-'));
  const writerToken = randomBytes(32).toString('hex'), readerToken = randomBytes(32).toString('hex');
  const server = createRuArtifactBroker({ directory, writerToken, readerToken });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  const writer = createRuArtifactClient({ url, token: writerToken });
  const reader = createRuArtifactClient({ url, token: readerToken });
  const taskId = randomUUID(), patch = 'synthetic patch';
  const proposal = { patch, review: { patch_sha256: createHash('sha256').update(patch).digest('hex'),
    paths: ['ru-migration/app/web/hero-carousel.js'] } };
  const args = { taskId, claimToken: randomUUID(), revision: 'a'.repeat(40), proposal };
  try {
    assert.equal(await reader.next(), null);
    assert.equal(await writer.save(args), true);
    assert.equal(await writer.save(args), true);
    assert.equal(await writer.save({ ...args, claimToken: randomUUID() }), false);
    assert.equal(await writer.read(taskId), null);
    await assert.rejects(() => writer.next());
    assert.equal(await reader.save(args), false);
    assert.equal(await reader.next(), taskId);
    assert.equal((await reader.read(taskId)).patch, patch);
    assert.equal(await writer.acknowledge(taskId, proposal.review.patch_sha256), false);
    assert.equal(await reader.acknowledge(taskId, '0'.repeat(64)), false);
    assert.equal(await reader.acknowledge(taskId, proposal.review.patch_sha256), true);
    assert.equal(await reader.acknowledge(taskId, proposal.review.patch_sha256), true);
    assert.equal(await reader.next(), null);
    assert.equal((await reader.read(taskId)).patch, patch);
    const origin = await fetch(url + '/v1/next', { headers: { origin: 'https://example.invalid',
      authorization: 'Bearer ' + readerToken } });
    assert.equal(origin.status, 403);
  } finally {
    await new Promise(resolve => server.close(resolve));
    rmSync(directory, { recursive: true, force: true });
  }
});

test('broker requires separate credentials and loopback transport', () => {
  assert.throws(() => createRuArtifactBroker({ directory: '/missing', writerToken: 'a'.repeat(64), readerToken: 'a'.repeat(64) }));
  for (const url of ['https://example.org/', 'http://localhost:1234/', 'http://127.0.0.1:1234/path'])
    assert.throws(() => createRuArtifactClient({ url, token: 'a'.repeat(64) }));
});
