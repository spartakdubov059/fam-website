import test from 'node:test';
import assert from 'node:assert/strict';
import { observePullRequest, githubReader } from '../../scripts/fam-sdlc-github.mjs';

const sha = 'a'.repeat(40), base = 'b'.repeat(40), merge = 'c'.repeat(40), blob = 'd'.repeat(40);
const user = id => ({ id, login: 'user' + id, type: 'User' });
const repo = { full_name: 'spartakdubov059/fam-website', default_branch: 'main', owner: user(1) };
const pr = { number: 12, user: user(2), base: { ref: 'main', sha: base, repo }, head: { sha, repo }, commits: 1,
  updated_at: '2026-12-18T00:00:00Z', merged: true, merge_commit_sha: merge };
const paths = ['.github/workflows/moderation-regression.yml', '.github/workflows/fam-sdlc-observe.yml'];
const runs = ['Russian content safety tests', 'observe'].map((name, i) => ({
  id: 20+i, name, head_sha: sha, app: { slug: 'github-actions' }, check_suite: { id: 30+i }, status: 'completed', conclusion: 'success'
}));
const workflows = paths.map((path, i) => ({ path, head_sha: sha, check_suite_id: 30+i, event: 'pull_request', conclusion: 'success' }));
const review = id => ({ id: 40+id, user: user(id), state: 'APPROVED', commit_id: sha, submitted_at: '2026-12-18T01:00:00Z' });

function fixture(change = () => {}) {
  const d = structuredClone({ pr, repo, runs, workflows, commits: [{ sha, author: user(2), committer: user(2) }],
    reviews: [review(1), review(3)], comments: [], files: {}, permissions: { user3: { permission: 'write', user: user(3) } },
    deployments: [{ id: 50, sha: merge, environment: 'production', created_at: '2026-12-18T01:00:00Z' }], statuses: [{ id: 51, state: 'success', created_at: '2026-12-18T02:00:00Z' }],
    post: [], postRuns: [] });
  change(d);
  let prReads = 0;
  return async path => {
    const p = path.split('?')[0];
    let data;
    if (p === '') data = d.repo;
    else if (p === '/git/ref/heads/main') data = { ref: 'refs/heads/main', object: { type: 'commit', sha: base } };
    else if (p === '/pulls/12') { prReads++; data = prReads > 1 && d.finalPr ? d.finalPr : d.pr; }
    else if (p === '/pulls/12/commits') data = d.commits;
    else if (p === '/pulls/12/files') data = d.filesChanged || [
      { filename: 'scripts/fam-sdlc-github.mjs', status: 'modified' }, { filename: 'tests/agent-integration/fam-sdlc-github.test.mjs', status: 'modified' }
    ];
    else if (p === '/pulls/12/reviews') data = d.reviews;
    else if (p === '/issues/12/comments') data = d.comments;
    else if (p === '/commits/' + sha + '/check-runs') data = { check_runs: d.runs };
    else if (p === '/commits/' + merge + '/check-runs') data = { check_runs: d.post };
    else if (p === '/actions/runs') data = { workflow_runs: path.includes(merge) ? d.postRuns : d.workflows };
    else if (p.startsWith('/contents/')) data = { type: 'file', sha: d.files[path] || blob };
    else if (p.startsWith('/collaborators/')) data = d.permissions[p.split('/')[2]];
    else if (p === '/deployments') data = d.deployments;
    else if (p === '/deployments/50/statuses') data = d.statuses;
    else throw new Error('github_http_404');
    return { data, next: false };
  };
}

test('verified GitHub snapshot can confirm candidate', async () => {
  assert.equal((await observePullRequest(12, 'candidate', fixture())).decision, 'candidate_confirmed');
});
test('stale, spoofed, failed and ambiguous checks do not count', async () => {
  for (const change of [
    d => { d.runs[0].head_sha = base; },
    d => { d.runs[0].app.slug = 'other'; },
    d => { d.runs[0].conclusion = 'failure'; },
    d => { d.runs.push({ ...d.runs[0], id: 99 }); },
    d => { d.workflows[0].path = '.github/workflows/fake.yml'; },
    d => { d.files['/contents/' + paths[0] + '?ref=' + sha] = base; }
  ]) assert.equal((await observePullRequest(12, 'candidate', fixture(change))).decision, 'not_confirmed');
});
test('authors, stale approvals and untrusted reviewers cannot approve', async () => {
  for (const change of [
    d => { d.reviews[1] = review(2); },
    d => { d.commits[0].author = user(3); },
    d => { d.reviews[1].commit_id = base; },
    d => { d.reviews[1].state = 'CHANGES_REQUESTED'; },
    d => { d.permissions.user3.permission = 'read'; },
    d => { d.reviews[0] = review(2); }
  ]) assert.equal((await observePullRequest(12, 'candidate', fixture(change))).decision, 'not_confirmed');
});
test('owner can explicitly authorize their PR without supplying independent review', async () => {
  const command = body => ({ id: 70, user: user(1), body, updated_at: '2026-12-18T03:00:00Z' });
  const change = d => { d.pr.user = user(1); d.reviews = [review(3)]; d.comments = [command('/approve ' + sha)]; };
  assert.equal((await observePullRequest(12, 'candidate', fixture(change))).decision, 'candidate_confirmed');
  assert.equal((await observePullRequest(12, 'candidate', fixture(d => { change(d); d.reviews = []; }))).decision, 'not_confirmed');
  assert.equal((await observePullRequest(12, 'candidate', fixture(d => { change(d); d.comments = [command('/revoke ' + sha)]; }))).decision, 'not_confirmed');
});
test('missing resources, changed heads and incomplete author data fail closed', async () => {
  const absent = async () => { throw new Error('github_http_404'); };
  assert.equal((await observePullRequest(12, 'candidate', absent)).decision, 'not_confirmed');
  for (const change of [
    d => { d.commits[0].author = null; },
    d => { d.finalPr = { ...d.pr, head: { sha: base } }; },
    d => { d.pr.commits = 2; }
  ]) assert.equal((await observePullRequest(12, 'candidate', fixture(change))).decision, 'not_confirmed');
});
test('a successful individual test or merged PR is not a release', async () => {
  const result = await observePullRequest(12, 'released', fixture());
  assert.equal(result.decision, 'not_confirmed');
  assert.ok(result.missing.includes('postrelease_verification'));
  const released = await observePullRequest(12, 'released', fixture(d => {
    d.post = [{ id: 80, name: 'postrelease-verification', app: { slug: 'github-actions' }, head_sha: merge,
      status: 'completed', conclusion: 'success', check_suite: { id: 81 } }];
    d.postRuns = [{ check_suite_id: 81, head_sha: merge, event: 'push', path: '.github/workflows/postrelease-verification.yml', conclusion: 'success' }];
  }));
  assert.equal(released.decision, 'release_confirmed');
});
test('reader never follows report URLs or redirects', async () => {
  let options;
  const read = githubReader(async (_url, opts) => { options = opts; return { ok: false, status: 404 }; }, 'test');
  await assert.rejects(read('https://example.org'), /invalid_path/);
  await assert.rejects(read('/../other'), /invalid_path/);
  await assert.rejects(read('/pulls/999'), /github_http_404/);
  assert.equal(options.redirect, 'error');
});
