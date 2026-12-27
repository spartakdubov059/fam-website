import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeOptionalLocalModeration } from '../services/optional-local-moderation.mjs';

test('disabled moderation never loads a model', async () => {
  let loaded = false;
  assert.deepEqual(await initializeOptionalLocalModeration({ load: async () => { loaded = true; } }),
    { advisor: null, status: 'disabled' });
  assert.equal(loaded, false);
});

test('missing or invalid local model leaves manual review available', async () => {
  for (const load of [async () => { throw Error('private'); },
    async () => ({ createLocalModerationAdvisor: async () => ({}) })]) {
    assert.deepEqual(await initializeOptionalLocalModeration({ enabled: true, load }),
      { advisor: null, status: 'unavailable_manual_review' });
  }
});

test('a valid local advisor is returned without deciding publication', async () => {
  const advisor = { advise: async () => ({ scores: {} }) };
  assert.deepEqual(await initializeOptionalLocalModeration({ enabled: true,
    load: async () => ({ createLocalModerationAdvisor: async () => advisor }) }),
  { advisor, status: 'available' });
});
