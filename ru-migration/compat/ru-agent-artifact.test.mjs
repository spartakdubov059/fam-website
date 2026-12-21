import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveRuAgentArtifact, readRuAgentArtifact } from './ru-agent-artifact.mjs';
import { createRuQaBridge } from './ru-agent-qa-bridge.mjs';

test('private handoff rejects replacement, tampering and unsafe paths', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ru-agent-artifact-test-'));
  const taskId = randomUUID(), claimToken = randomUUID(), patch = 'diff --git a/x b/x\n';
  const proposal = { patch, review: { patch_sha256: createHash('sha256').update(patch).digest('hex'),
    paths: ['ru-migration/app/web/hero-carousel.js'] } };
  const args = { directory, taskId, claimToken, revision: 'a'.repeat(40), proposal };
  try {
    assert.equal(saveRuAgentArtifact(args), true);
    assert.equal(saveRuAgentArtifact(args), false);
    assert.equal(readRuAgentArtifact({ directory, taskId }).patch, patch);
    assert.equal(readRuAgentArtifact({ directory, taskId: '../x' }), null);
    const path = join(directory, taskId + '.json');
    const data = JSON.parse(readFileSync(path, 'utf8'));
    data.patch += 'tampered';
    writeFileSync(path, JSON.stringify(data));
    assert.equal(readRuAgentArtifact({ directory, taskId }), null);
    chmodSync(directory, 0o755);
    assert.equal(saveRuAgentArtifact({ ...args, taskId: randomUUID() }), false);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('handoff rejects symlink artifacts', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ru-agent-artifact-test-'));
  const taskId = randomUUID();
  try {
    writeFileSync(join(directory, 'other'), '{}', { mode: 0o600 });
    symlinkSync(join(directory, 'other'), join(directory, taskId + '.json'));
    assert.equal(readRuAgentArtifact({ directory, taskId }), null);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('QA bridge requires protected transport and explicit endpoint', () => {
  const token = 'a'.repeat(64);
  for (const url of ['http://example.org/api/v1/internal/coder-task',
    'https://example.org/other', 'https://user@example.org/api/v1/internal/coder-task',
    'https://example.org/api/v1/internal/coder-task?x=1'])
    assert.throws(() => createRuQaBridge({ url, token }));
  assert.equal(typeof createRuQaBridge({ url: 'http://127.0.0.1:1234/api/v1/internal/coder-task', token }), 'function');
});

test('handoff rejects hard-linked artifacts', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ru-agent-hardlink-test-'));
  const taskId = randomUUID(), patch = 'synthetic';
  try {
    assert.equal(saveRuAgentArtifact({ directory, taskId, claimToken: randomUUID(), revision: 'a'.repeat(40),
      proposal: { patch, review: { patch_sha256: createHash('sha256').update(patch).digest('hex'),
        paths: ['ru-migration/app/web/hero-carousel.js'] } } }), true);
    linkSync(join(directory, taskId + '.json'), join(directory, 'linked'));
    assert.equal(readRuAgentArtifact({ directory, taskId }), null);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
