import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuPrCheckVerifier, REQUIRED_RU_WORKFLOWS } from '../services/ru-pr-check-evidence.mjs';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const sha = 'a'.repeat(40);
const pr = { number: 167, state: 'open', head: { sha, ref: 'codex/fam-ru-test',
  repo: { full_name: 'spartakdubov059/fam-website' } } };
const definitions = [
  ['Installed SDK & Sharp smoke test', 'fam-ru-sdk-compat.yml', '24086c8aabb7c2ac909707c3c91a13566ab721e9'],
  ['local-ydb', 'fam-ru-ydb-local.yml', 'cb3c09607673db38b987b7468a2d9e52e91715bc'],
  ['Russian content safety tests', 'moderation-regression.yml', '59a6d0eba2153b31fd4416d71014286452b1aa54'],
  ['Изолированные тесты штаба FAM RU', 'fam-ru-agent-governance.yml', 'c21d784757ac9f59b5f1b0bbc964160042cb1c1c'],
];
function fixture(change = () => {}) {
  const checks = definitions.map(([name], i) => ({ name, head_sha: sha, check_suite: { id: i + 1 },
    app: { slug: 'github-actions' }, status: 'completed', conclusion: 'success' }));
  const runs = definitions.map(([, file], i) => ({ path: '.github/workflows/' + file,
    head_sha: sha, event: 'pull_request', status: 'completed', conclusion: 'success', check_suite_id: i + 1 }));
  const files = definitions.map(([, file, blob]) => ({ path: '.github/workflows/' + file, type: 'file', sha: blob }));
  const state = { checks, runs, files, pr, calls: [] };
  change(state);
  let prReads = 0;
  const verify = createRuPrCheckVerifier({ fetchImpl: async (url, options) => {
    state.calls.push({ url, options });
    let body;
    if (url.endsWith('/pulls/167')) body = ++prReads === 1 ? state.pr : (state.finalPr ?? state.pr);
    else if (url.includes('/check-runs?')) body = { total_count: state.checkCount ?? checks.length, check_runs: checks };
    else if (url.includes('/actions/runs?')) body = { total_count: state.runCount ?? runs.length, workflow_runs: runs };
    else if (url.includes('/contents/')) body = files.find(f => url.includes('/contents/' + f.path + '?'));
    else throw new Error('unexpected URL');
    return { ok: true, text: async () => JSON.stringify(body) };
  } });
  return { verify, state };
}
test('requires exact head, pinned workflows and matching successful suites', async () => {
  const { verify, state } = fixture();
  const result = await verify({ number: 167, sha });
  assert.equal(result.ok, true);
  assert.equal(result.codeReview, 'not_verified');
  assert.equal(state.calls.length, 8);
  assert.ok(state.calls.every(c => c.options.redirect === 'error'));
});
test('rejects spoofed suites, changed workflows, other events and incomplete lists', async () => {
  for (const change of [
    s => { s.checks[0].check_suite.id = 99; },
    s => { s.files[0].sha = 'b'.repeat(40); },
    s => { s.runs[0].path = '.github/workflows/other.yml'; },
    s => { s.runs[0].event = 'workflow_dispatch'; },
    s => { s.checks[0].app.slug = 'other'; },
    s => { s.runs.push({ ...s.runs[0] }); },
    s => { s.checkCount = 101; },
    s => { s.runCount = 101; },
    s => { s.finalPr = { ...s.pr, head: { ...s.pr.head, sha: 'b'.repeat(40) } }; },
  ]) assert.equal((await fixture(change).verify({ number: 167, sha })).ok, false);
});
test('rejects other branches and invalid references', async () => {
  const other = fixture(s => { s.pr = { ...pr, head: { ...pr.head, ref: 'main' } }; });
  assert.equal((await other.verify({ number: 167, sha })).ok, false);
  const { verify, state } = fixture();
  await assert.rejects(verify({ number: 167, sha: '../main' }));
  assert.equal(state.calls.length, 0);
});


test('reviewed workflow pins match the repository Git blobs', () => {
  assert.deepEqual(REQUIRED_RU_WORKFLOWS.map(({ name, file, blob }) => [name, file, blob]), definitions);
  for (const { file, blob } of REQUIRED_RU_WORKFLOWS) {
    const bytes = readFileSync(new URL('../../../../.github/workflows/' + file, import.meta.url));
    const actual = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
    assert.equal(actual, blob, file + ' requires explicit workflow review');
  }
});
