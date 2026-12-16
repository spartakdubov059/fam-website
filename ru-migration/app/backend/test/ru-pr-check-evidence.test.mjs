import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuPrCheckVerifier } from '../services/ru-pr-check-evidence.mjs';

const sha = 'a'.repeat(40);
const pr = { number: 167, state: 'open', head: { sha, ref: 'codex/fam-ru-test',
  repo: { full_name: 'spartakdubov059/fam-website' } } };
const checks = ['Installed SDK & Sharp smoke test', 'local-ydb', 'Russian content safety tests',
  'Изолированные тесты штаба FAM RU'].map(name => ({ name, head_sha: sha,
  app: { slug: 'github-actions' }, status: 'completed', conclusion: 'success' }));
function fixture(responses) {
  const calls = [];
  const verify = createRuPrCheckVerifier({ fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, text: async () => JSON.stringify(responses.shift()) };
  } });
  return { verify, calls };
}
test('requires exact head, trusted checks and a second head read', async () => {
  const { verify, calls } = fixture([pr, { total_count: 4, check_runs: checks }, pr]);
  const result = await verify({ number: 167, sha });
  assert.equal(result.ok, true);
  assert.equal(result.codeReview, 'not_verified');
  assert.equal(calls.length, 3);
  assert.ok(calls.every(c => c.options.redirect === 'error'));
});
test('rejects changed head, untrusted checks and partial lists', async () => {
  const moved = { ...pr, head: { ...pr.head, sha: 'b'.repeat(40) } };
  assert.equal((await fixture([pr, { total_count: 4, check_runs: checks }, moved]).verify({ number: 167, sha })).ok, false);
  const spoof = checks.map(c => ({ ...c, app: { slug: 'other' } }));
  assert.equal((await fixture([pr, { total_count: 4, check_runs: spoof }, pr]).verify({ number: 167, sha })).ok, false);
  assert.equal((await fixture([pr, { total_count: 101, check_runs: checks }]).verify({ number: 167, sha })).ok, false);
});
test('rejects other branches and invalid references before making requests', async () => {
  const other = { ...pr, head: { ...pr.head, ref: 'main' } };
  assert.equal((await fixture([other]).verify({ number: 167, sha })).ok, false);
  const { verify, calls } = fixture([]);
  await assert.rejects(verify({ number: 167, sha: '../main' }));
  assert.equal(calls.length, 0);
});
